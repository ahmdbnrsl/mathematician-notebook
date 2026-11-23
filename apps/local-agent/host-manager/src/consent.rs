use crate::consent_wire::*;
use std::{
    fs::File,
    io,
    sync::{
        Arc, Mutex,
        mpsc::{self, RecvTimeoutError, SyncSender},
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
pub struct Snapshot {
    pub frame: Frame,
    pub sent: Instant,
}
impl Snapshot {
    pub fn remaining(self, now: Instant) -> Duration {
        Duration::from_millis(self.frame.ms.into())
            .saturating_sub(now.saturating_duration_since(self.sent))
    }
    pub fn actionable(self, now: Instant) -> bool {
        self.frame.kind == Kind::Pending
            && !self.remaining(now).is_zero()
            && now.saturating_duration_since(self.sent) < Duration::from_secs(2)
    }
}
pub struct Client {
    decisions: SyncSender<(Snapshot, Kind)>,
    latest: Arc<Mutex<Option<Snapshot>>>,
    submitted: Option<(Id, Id)>,
}
impl Client {
    pub fn start(mut input: File, mut output: File) -> io::Result<Self> {
        let (decisions, rx) = mpsc::sync_channel::<(Snapshot, Kind)>(1);
        let latest = Arc::new(Mutex::new(None));
        let state = latest.clone();
        thread::Builder::new()
            .name("owned-host-consent".into())
            .spawn(move || {
                let mut exchange = || -> io::Result<()> {
                    let hello = Frame::read(&mut input)?;
                    if hello.kind != Kind::Hello {
                        return Err(invalid());
                    }
                    for seq in 1..=u64::MAX {
                        let (kind, id) = match rx.recv_timeout(Duration::from_millis(120)) {
                            Ok((s, k))
                                if s.frame.instance == hello.instance
                                    && s.actionable(Instant::now()) =>
                            {
                                (k, s.frame.id)
                            }
                            Ok(_) | Err(RecvTimeoutError::Timeout) => (Kind::Poll, NONE),
                            Err(RecvTimeoutError::Disconnected) => return Ok(()),
                        };
                        let cmd = Frame {
                            kind,
                            id,
                            seq,
                            instance: hello.instance,
                            ms: 0,
                        };
                        cmd.command(hello.instance, seq)?;
                        let sent = Instant::now();
                        cmd.write(&mut output)?;
                        let frame = Frame::read(&mut input)?;
                        frame.reply_to(cmd)?;
                        *state.lock().map_err(|_| invalid())? = Some(Snapshot { frame, sent });
                    }
                    Err(invalid())
                };
                let _ = exchange();
                if let Ok(mut state) = state.lock() {
                    *state = None;
                }
            })?;
        Ok(Self {
            decisions,
            latest,
            submitted: None,
        })
    }
    pub fn snapshot(&self) -> Option<Snapshot> {
        *self.latest.try_lock().ok()?
    }
    pub fn enabled(&self, s: Snapshot, now: Instant) -> bool {
        s.actionable(now) && self.submitted != Some((s.frame.instance, s.frame.id))
    }
    pub fn decide(&mut self, shown: Snapshot, kind: Kind, now: Instant) {
        if let Some(s) = self.snapshot()
            && s.frame.instance == shown.frame.instance
            && s.frame.id == shown.frame.id
            && self.enabled(s, now)
            && shown.actionable(now)
            && self.decisions.try_send((s, kind)).is_ok()
        {
            self.submitted = Some((s.frame.instance, s.frame.id));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pending() -> Snapshot {
        Snapshot {
            frame: Frame {
                kind: Kind::Pending,
                instance: [1; 16],
                id: [2; 16],
                ms: 1000,
                seq: 1,
            },
            sent: Instant::now(),
        }
    }
    #[test]
    fn queue_only_one_decision_for_the_displayed_live_request() {
        let s = pending();
        let (tx, rx) = mpsc::sync_channel(1);
        let mut c = Client {
            decisions: tx,
            latest: Arc::new(Mutex::new(Some(s))),
            submitted: None,
        };
        for (instance, id) in [([7; 16], s.frame.id), (s.frame.instance, [9; 16])] {
            let stale = Snapshot {
                frame: Frame {
                    instance,
                    id,
                    ..s.frame
                },
                ..s
            };
            c.decide(stale, Kind::Approve, s.sent);
            assert!(rx.try_recv().is_err());
        }
        c.decide(s, Kind::Approve, s.sent + Duration::from_secs(1));
        assert!(rx.try_recv().is_err());
        c.decide(s, Kind::Deny, s.sent);
        assert_eq!(rx.try_recv().unwrap().1, Kind::Deny);
        c.decide(s, Kind::Approve, s.sent);
        assert!(rx.try_recv().is_err());
    }
}
