use super::{NotebookHost, Pairing, consent_wire::*};
use std::{
    fs::File,
    io,
    os::windows::io::AsRawHandle,
    ptr::null_mut,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Storage::FileSystem::WriteFile,
    System::Pipes::{PIPE_NOWAIT, PeekNamedPipe, SetNamedPipeHandleState},
};

pub(super) struct Link {
    input: File,
    output: File,
}
impl Link {
    fn new(input: &File, output: &File) -> io::Result<Self> {
        // Synchronous anonymous byte pipe. Refuse a backed-up reply instead of
        // waiting with a pipe handle busy during a pairing-lock liveness check.
        if unsafe {
            SetNamedPipeHandleState(
                output.as_raw_handle(),
                &PIPE_NOWAIT,
                std::ptr::null(),
                std::ptr::null(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            input: input.try_clone()?,
            output: output.try_clone()?,
        })
    }
    pub(super) fn live(&self) -> bool {
        let mut written = 0;
        // Windows reports a closed reader on a zero-byte write to this byte
        // pipe. A successful check adds no bytes to the framed reply stream.
        available(&self.input).is_ok()
            && unsafe {
                WriteFile(
                    self.output.as_raw_handle(),
                    [].as_ptr(),
                    0,
                    &mut written,
                    null_mut(),
                )
            } != 0
    }
}

// Only the consent thread reads. It waits for a whole frame before performing
// a synchronous read, so a liveness check inside the pairing lock cannot queue
// behind a blocking read of an empty pipe.
pub(super) fn available(input: &File) -> io::Result<u32> {
    let mut count = 0;
    if unsafe {
        PeekNamedPipe(
            input.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            &mut count,
            null_mut(),
        )
    } == 0
    {
        Err(io::Error::last_os_error())
    } else {
        Ok(count)
    }
}

fn request_id(code: &str) -> io::Result<Id> {
    let mut id = NONE;
    for (out, pair) in id.iter_mut().zip(code.as_bytes().as_chunks::<2>().0) {
        *out = u8::from_str_radix(std::str::from_utf8(pair).map_err(|_| invalid())?, 16)
            .map_err(|_| invalid())?;
    }
    if id == NONE || public_code(id) != code {
        return Err(invalid());
    }
    Ok(id)
}

impl Pairing {
    fn exchange(&mut self, cmd: Frame, instance: Id, seq: u64, now: Instant) -> io::Result<Frame> {
        cmd.command(instance, seq)?;
        self.expire(now);
        if self.lost {
            return Err(invalid());
        }
        if cmd.kind != Kind::Poll
            && !self.decide(&public_code(cmd.id), cmd.kind == Kind::Approve, now)
        {
            return Ok(Frame {
                kind: Kind::Rejected,
                ..cmd
            });
        }
        let (kind, id, ms) = if let Some(p) = &self.pending {
            (
                if p.approved {
                    Kind::Approved
                } else {
                    Kind::Pending
                },
                request_id(&p.id)?,
                (p.deadline - now).as_millis().max(1) as u32,
            )
        } else if let Some((kind, id)) = &self.last {
            (*kind, request_id(id)?, 0)
        } else {
            (Kind::Idle, NONE, 0)
        };
        let result = Frame {
            kind,
            id,
            ms,
            ..cmd
        };
        result.reply_to(cmd)?;
        Ok(result)
    }
}
impl NotebookHost {
    /// Binary-only adapter for the validated inherited control handles.
    pub fn native_channel(
        self: &Arc<Self>,
        mut input: File,
        mut output: File,
    ) -> io::Result<tokio::sync::oneshot::Receiver<()>> {
        let link = Link::new(&input, &output)?;
        let mut instance = NONE;
        getrandom::fill(&mut instance).map_err(|_| invalid())?;
        Frame {
            kind: Kind::Hello,
            instance,
            id: NONE,
            ms: 0,
            seq: 0,
        }
        .write(&mut output)?;
        {
            let mut p = self.pairing.lock().map_err(|_| invalid())?;
            if p.native.is_some() || p.lost {
                return Err(invalid());
            }
            p.native = Some(link);
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let host = self.clone();
        thread::Builder::new()
            .name("native-consent".into())
            .spawn(move || {
                let mut run = || -> io::Result<()> {
                    for seq in 1..=u64::MAX {
                        let start = Instant::now();
                        loop {
                            let count = available(&input)?;
                            if count == WIRE_BYTES {
                                break;
                            }
                            if count > WIRE_BYTES || start.elapsed() >= Duration::from_secs(5) {
                                return Err(invalid());
                            }
                            thread::sleep(Duration::from_millis(20));
                        }
                        let cmd = Frame::read(&mut input)?;
                        let reply = host.pairing.lock().map_err(|_| invalid())?.exchange(
                            cmd,
                            instance,
                            seq,
                            Instant::now(),
                        )?;
                        reply.write(&mut output)?;
                    }
                    Err(invalid())
                };
                let _ = run();
                if let Ok(mut p) = host.pairing.lock() {
                    p.channel_lost();
                }
                let _ = tx.send(());
            })?;
        Ok(rx)
    }
}

#[cfg(test)]
mod tests {
    use super::super::PAIR_TTL;
    use super::*;
    const INSTANCE: Id = [1; 16];
    fn decision(id: &str, kind: Kind) -> Frame {
        Frame {
            seq: 1,
            kind,
            instance: INSTANCE,
            id: request_id(id).unwrap(),
            ms: 0,
        }
    }
    #[test]
    fn consent_requires_current_epoch_request_and_secret() {
        let now = Instant::now();
        let mut p = Pairing::default();
        let secret = "a".repeat(64);
        let id = p.start(secret.clone(), now).unwrap();
        let cmd = decision(&id, Kind::Approve);
        assert!(p.exchange(cmd, [2; 16], 1, now).is_err());
        assert!(p.exchange(cmd, INSTANCE, 2, now).is_err());
        assert_eq!(
            p.exchange(Frame { id: [9; 16], ..cmd }, INSTANCE, 1, now)
                .unwrap()
                .kind,
            Kind::Rejected
        );
        assert!(p.claim(&id, &secret, now).unwrap().is_none());
        assert_eq!(
            p.exchange(cmd, INSTANCE, 1, now).unwrap().kind,
            Kind::Approved
        );
        assert!(p.session.is_none());
        assert!(p.claim(&id, "wrong", now).is_err());
        assert_eq!(
            p.exchange(Frame { seq: 2, ..cmd }, INSTANCE, 2, now)
                .unwrap()
                .kind,
            Kind::Rejected
        );
        assert!(!p.command(&format!("deny {id}"), now));
        assert!(p.claim(&id, &secret, now).unwrap().is_some());
        assert!(p.claim(&id, &secret, now).is_err());
        assert_eq!(p.last.unwrap().0, Kind::Claimed);
    }
    #[test]
    fn abandoned_approval_expires_and_cannot_target_replacement_or_restart() {
        let now = Instant::now();
        let mut p = Pairing::default();
        let id = p.start("a".repeat(64), now).unwrap();
        let old = decision(&id, Kind::Approve);
        p.exchange(old, INSTANCE, 1, now).unwrap();
        let later = now + PAIR_TTL;
        assert_eq!(
            p.exchange(Frame { seq: 2, ..old }, INSTANCE, 2, later)
                .unwrap()
                .kind,
            Kind::Rejected
        );
        assert_eq!(p.last.as_ref().unwrap().0, Kind::Expired);
        let new = p.start("b".repeat(64), later).unwrap();
        assert_eq!(
            p.exchange(Frame { seq: 3, ..old }, INSTANCE, 3, later)
                .unwrap()
                .kind,
            Kind::Rejected
        );
        assert!(p.exchange(old, [3; 16], 1, later).is_err());
        assert!(p.claim(&new, &"b".repeat(64), later).unwrap().is_none());
        assert_eq!(
            p.exchange(
                Frame {
                    seq: 4,
                    ..decision(&new, Kind::Deny)
                },
                INSTANCE,
                4,
                later
            )
            .unwrap()
            .kind,
            Kind::Denied
        );
        assert_eq!(
            p.claim(&new, &"b".repeat(64), later).unwrap_err(),
            "pair_denied"
        );
        assert!(!p.command(&format!("approve {new}"), later));
    }
}
