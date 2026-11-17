//! Windows-only transport owned by the existing supervisor. No process creation.
use super::{Handle, check};
use std::{
    fs::File,
    io::{self, Write},
    mem::ManuallyDrop,
    os::windows::io::FromRawHandle,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
    },
    thread::{self, JoinHandle},
};
use windows_sys::Win32::{
    Foundation::*, Storage::FileSystem::ReadFile, System::Pipes::PeekNamedPipe,
};
pub(super) struct Writer {
    sender: Option<SyncSender<Vec<u8>>>,
    stop: Arc<AtomicBool>,
    task: Option<JoinHandle<io::Result<()>>>,
    joined: Option<bool>,
    pub(super) write_failed: bool,
}
impl Writer {
    pub(super) fn start(handle: Handle) -> io::Result<Self> {
        // File owns and closes the handle on the writer thread, never on the poller.
        let handle = ManuallyDrop::new(handle);
        let file = unsafe { File::from_raw_handle(handle.0) };
        Self::with_writer(file)
    }
    fn with_writer(mut file: impl Write + Send + 'static) -> io::Result<Self> {
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(1);
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = stop.clone();
        let task = thread::Builder::new()
            .name("fixed-ipc-writer".into())
            .spawn(move || {
                while let Ok(bytes) = rx.recv() {
                    if stopping.load(Ordering::Acquire) {
                        break;
                    }
                    if bytes.len() > 4100 {
                        return Err(io::Error::other("control write bound"));
                    }
                    file.write_all(&bytes)?;
                }
                Ok(())
            })?;
        Ok(Self {
            sender: Some(tx),
            stop,
            task: Some(task),
            joined: None,
            write_failed: false,
        })
    }
    pub(super) fn send(&self, bytes: Vec<u8>) -> bool {
        bytes.len() <= 4100
            && self
                .sender
                .as_ref()
                .is_some_and(|s| s.try_send(bytes).is_ok())
    }
    pub(super) fn close(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.sender.take();
    }
    pub(super) fn settled(&mut self) -> bool {
        if self.task.as_ref().is_some_and(|t| t.is_finished()) {
            // A failed write is retained; cancellation may close the peer first.
            match self.task.take().unwrap().join() {
                Ok(result) => {
                    self.write_failed = result.is_err();
                    self.joined = Some(true);
                }
                Err(_) => {
                    self.write_failed = true;
                    self.joined = Some(false);
                }
            }
        }
        self.joined == Some(true)
    }
    pub(super) fn failed(&self) -> bool {
        self.task.as_ref().is_some_and(|t| t.is_finished()) && self.sender.is_some()
    }
}
impl Drop for Writer {
    fn drop(&mut self) {
        self.close();
        // Never join a potentially blocked WriteFile indefinitely. If unsettled,
        // supervisor must quarantine; the fixed probe terminates on that result.
        // Drop is not evidence of cancellation, handle closure, or worker cleanup.
        if self.task.as_ref().is_some_and(|t| t.is_finished()) {
            let _ = self.task.take().unwrap().join();
        }
    }
}
pub(super) struct Link {
    pub control: Handle,
    pub writer: Writer,
}
pub(super) fn inherited(stdio: [HANDLE; 3], control: HANDLE) -> io::Result<Vec<HANDLE>> {
    let handles = vec![stdio[0], stdio[1], stdio[2], control];
    if handles
        .iter()
        .any(|h| h.is_null() || *h == INVALID_HANDLE_VALUE)
        || handles
            .iter()
            .enumerate()
            .any(|(i, h)| handles[..i].contains(h))
    {
        return Err(io::Error::other("invalid fixed IPC handle list"));
    }
    Ok(handles)
}
impl Link {
    pub(super) fn drain(&self) -> io::Result<Vec<u8>> {
        unsafe {
            let mut available = 0;
            if PeekNamedPipe(
                self.control.0,
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut available,
                std::ptr::null_mut(),
            ) == 0
            {
                return if GetLastError() == ERROR_BROKEN_PIPE {
                    Ok(Vec::new())
                } else {
                    Err(io::Error::last_os_error())
                };
            }
            if available == 0 {
                return Ok(Vec::new());
            }
            let mut bytes = [0u8; 4096];
            let mut read = 0;
            check(ReadFile(
                self.control.0,
                bytes.as_mut_ptr(),
                available.min(4096),
                &mut read,
                std::ptr::null_mut(),
            ))?;
            Ok(bytes[..read as usize].to_vec())
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handle_policy_has_exactly_four_distinct_endpoints() {
        let handles = [1usize as HANDLE, 2usize as HANDLE, 3usize as HANDLE];
        assert_eq!(
            inherited(handles, 4usize as HANDLE).unwrap(),
            [handles[0], handles[1], handles[2], 4usize as HANDLE]
        );
        assert!(inherited(handles, handles[0]).is_err());
        assert!(inherited(handles, std::ptr::null_mut()).is_err());
        assert!(inherited(handles, INVALID_HANDLE_VALUE).is_err());
    }
    #[test]
    fn synthetic_writer_has_one_queue_slot_and_a_bounded_frame() {
        // Channels synchronize deterministic backpressure; no OS pipe or worker.
        struct Sink {
            entered: SyncSender<()>,
            release: mpsc::Receiver<()>,
        }
        impl Write for Sink {
            fn write(&mut self, b: &[u8]) -> io::Result<usize> {
                self.entered.send(()).unwrap();
                self.release.recv().unwrap();
                Ok(b.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let (entered, wait) = mpsc::sync_channel(1);
        let (release, rx) = mpsc::sync_channel(1);
        let mut writer = Writer::with_writer(Sink {
            entered,
            release: rx,
        })
        .unwrap();
        assert!(!writer.send(vec![0; 4101]));
        assert!(writer.send(vec![1; 4100]));
        wait.recv_timeout(std::time::Duration::from_secs(1))
            .unwrap();
        assert!(writer.send(vec![2]));
        assert!(!writer.send(vec![3]));
        writer.close();
        release.send(()).unwrap();
        let end = std::time::Instant::now() + std::time::Duration::from_secs(1);
        while !writer.settled() {
            assert!(std::time::Instant::now() < end);
            thread::yield_now();
        }
    }
}
