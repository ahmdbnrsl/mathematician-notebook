use crate::manager_protocol::MANAGED;
use std::{io, time::Duration};
use windows_sys::Win32::{
    Foundation::{HANDLE, WAIT_TIMEOUT},
    System::Threading::{SetEvent, WaitForSingleObject},
};

// The process retains the two inherited events until exit. Do not adopt an arbitrary
// argv value as an OwnedHandle. Invalid handles must fail closed on an actual OS call.
pub struct Events {
    ready: usize,
    stop: usize,
}

impl Events {
    pub fn parse(mut args: impl Iterator<Item = String>) -> io::Result<Option<Self>> {
        let invalid = || io::Error::other("invalid managed launch");
        let Some(mode) = args.next() else {
            return Ok(None);
        };
        if mode != MANAGED {
            return Err(invalid());
        }
        let mut handle = || {
            args.next()
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|v| *v > 0 && *v <= isize::MAX as usize)
                .ok_or_else(invalid)
        };
        let ready = handle()?;
        let stop = handle()?;
        if ready == stop || args.next().is_some() {
            return Err(invalid());
        }
        Ok(Some(Self { ready, stop }))
    }

    pub fn ready(&self) -> io::Result<()> {
        // SAFETY: scalar handle lookup only; no Rust pointer is dereferenced.
        if unsafe { SetEvent(self.ready as HANDLE) } == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
}

pub async fn stop(events: Option<&Events>) {
    let Some(events) = events else {
        return std::future::pending().await;
    };
    // A signalled event requests the same bounded drain as console Stop. Invalid
    // handles also shut down. No blocking task remains to hold up runtime teardown.
    while unsafe { WaitForSingleObject(events.stop as HANDLE, 0) } == WAIT_TIMEOUT {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}
