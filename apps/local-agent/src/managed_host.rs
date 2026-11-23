use crate::manager_protocol::MANAGED;
use std::{
    ffi::OsString,
    fs::File,
    io,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{
        FILETIME, GetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation,
        WAIT_TIMEOUT,
    },
    System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId},
    System::Threading::*,
};

// The process retains the two inherited events until exit. Do not adopt an arbitrary
// argv value as an OwnedHandle. Invalid handles must fail closed on an actual OS call.
pub struct Events {
    ready: usize,
    stop: usize,
    pub pipes: Option<(File, File)>,
    _manager: OwnedHandle,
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
        let input = handle()?;
        let output = handle()?;
        let mut handles = [ready, stop, input, output];
        handles.sort_unstable();
        if handles.windows(2).any(|p| p[0] == p[1]) || args.next().is_some() {
            return Err(invalid());
        }
        let peer = pipe_creator(input as HANDLE)?;
        if peer != pipe_creator(output as HANDLE)? {
            return Err(invalid());
        }
        let manager = verified_manager(peer)?;
        for h in handles {
            if unsafe { SetHandleInformation(h as HANDLE, HANDLE_FLAG_INHERIT, 0) } == 0 {
                return Err(invalid());
            }
        }
        // Distinct inherited pipe handles, OS-verified above. Adopt each once.
        let pipes = Some(unsafe {
            (
                File::from_raw_handle(input as HANDLE),
                File::from_raw_handle(output as HANDLE),
            )
        });
        Ok(Some(Self {
            ready,
            stop,
            pipes,
            _manager: manager,
        }))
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

fn pipe_creator(handle: HANDLE) -> io::Result<u32> {
    let (mut client, mut server, mut flags) = (0, 0, 0);
    // Both endpoints of each anonymous pipe were created by the manager.
    if unsafe { GetHandleInformation(handle, &mut flags) } == 0
        || flags & HANDLE_FLAG_INHERIT == 0
        || unsafe { GetNamedPipeClientProcessId(handle, &mut client) } == 0
        || unsafe { GetNamedPipeServerProcessId(handle, &mut server) } == 0
        || client == 0
        || client != server
    {
        return Err(io::Error::other("invalid manager pipe"));
    }
    Ok(client)
}
fn created(handle: HANDLE) -> io::Result<u64> {
    let [mut start, mut end, mut kernel, mut user] = [FILETIME::default(); 4];
    if unsafe { GetProcessTimes(handle, &mut start, &mut end, &mut kernel, &mut user) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((u64::from(start.dwHighDateTime) << 32) | u64::from(start.dwLowDateTime))
}
fn verified_manager(pid: u32) -> io::Result<OwnedHandle> {
    let raw = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    let manager = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut path = vec![0u16; 32768];
    let mut len = path.len() as u32;
    let invalid = || io::Error::other("invalid manager identity");
    if unsafe { QueryFullProcessImageNameW(raw, 0, path.as_mut_ptr(), &mut len) } == 0
        || unsafe { WaitForSingleObject(manager.as_raw_handle(), 0) } != WAIT_TIMEOUT
        || created(raw)? >= created(unsafe { GetCurrentProcess() })?
    {
        return Err(invalid());
    }
    let expected = std::env::current_exe()?
        .with_file_name("sigmath-host-manager.exe")
        .canonicalize()?;
    let actual =
        std::path::PathBuf::from(OsString::from_wide(&path[..len as usize])).canonicalize()?;
    if actual != expected {
        return Err(invalid());
    }
    Ok(manager)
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unrelated_process_cannot_pose_as_manager() {
        assert!(verified_manager(unsafe { GetCurrentProcessId() }).is_err());
    }
    #[test]
    fn reject_missing_extra_and_alias_handles() {
        for args in [
            "--managed-events 1 2",
            "--managed-events 1 2 3 2",
            "--managed-events 1 2 3 4 5",
            "--managed-events 1 2 0 4",
        ] {
            assert!(Events::parse(args.split_whitespace().map(str::to_owned)).is_err());
        }
    }
}
