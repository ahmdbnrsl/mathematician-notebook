use super::service::{HostMode, Observation, OwnedHost, protocol};
use crate::lifecycle_lock::{LifecycleGuard, LockError};
use std::{
    ffi::OsStr,
    fs, io,
    mem::{size_of, size_of_val, zeroed},
    os::windows::{
        ffi::OsStrExt,
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::SECURITY_ATTRIBUTES,
    System::{JobObjects::*, Threading::*},
};

pub struct Host {
    pub consent: crate::consent::Client,
    child: OwnedHandle,
    job: Option<OwnedHandle>,
    ready: OwnedHandle,
    stop: OwnedHandle,
    _lifecycle: LifecycleGuard,
}

fn current_app_and_local_app_data() -> Result<(PathBuf, PathBuf), &'static str> {
    let dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_owned()))
        .ok_or("Manager installation unavailable.")?;
    if !is_plain_regular(&dir, true) {
        return Err("Manager installation unavailable.");
    }
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .ok_or("LOCALAPPDATA environment variable unavailable for lifecycle synchronization.")?;
    Ok((dir, local_app_data))
}

pub fn acquire_manager_lock() -> Result<LifecycleGuard, &'static str> {
    let (dir, local_app_data) = current_app_and_local_app_data()?;
    LifecycleGuard::for_host_manager_idle(&dir, &local_app_data).map_err(|err| match err {
        LockError::Busy(_) => {
            "Sigmath installation, repair, or uninstall is currently in progress. Wait for setup to finish before starting Host Manager."
        }
        LockError::System(_) => {
            "Could not establish Sigmath Host Manager lifecycle synchronization lock."
        }
    })
}
pub fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

fn checked(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
// SAFETY: called solely with newly created kernel handles whose failure sentinel is NULL.
unsafe fn own(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_null() {
        Err(io::Error::last_os_error())
    } else {
        Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
    }
}

// Aligned backing storage outlives all uses of the Win32 attribute list.
struct Attributes(Vec<usize>);
impl Attributes {
    fn new() -> io::Result<Self> {
        let mut len = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut len) };
        if len == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; len.div_ceil(size_of::<usize>())];
        checked(unsafe {
            InitializeProcThreadAttributeList(storage.as_mut_ptr().cast(), 2, 0, &mut len)
        })?;
        Ok(Self(storage))
    }
    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }
    fn add(&mut self, kind: u32, list: &[HANDLE]) -> io::Result<()> {
        checked(unsafe {
            UpdateProcThreadAttribute(
                self.ptr(),
                0,
                kind as usize,
                list.as_ptr().cast(),
                size_of_val(list),
                null_mut(),
                null(),
            )
        })
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.ptr()) }
    }
}

fn pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let (mut read, mut write) = (null_mut(), null_mut());
    checked(unsafe {
        windows_sys::Win32::System::Pipes::CreatePipe(&mut read, &mut write, null(), 4096)
    })?;
    // CreatePipe returns two distinct owned handles on success.
    unsafe { Ok((own(read)?, own(write)?)) }
}
fn is_plain_regular(path: &Path, directory: bool) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    meta.file_attributes() & 0x400 == 0
        && meta.is_dir() == directory
        && (directory || meta.is_file())
}

fn plain_chain_file(base: &Path, parts: &[&str]) -> bool {
    if !is_plain_regular(base, true) {
        return false;
    }
    let mut cursor = base.to_path_buf();
    for (idx, part) in parts.iter().enumerate() {
        cursor.push(part);
        let is_last = idx + 1 == parts.len();
        if !is_plain_regular(&cursor, !is_last) {
            return false;
        }
    }
    true
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum RuntimePresence {
    DisabledDiagnostic,
    NotFound,
    PresentUnverified,
}

impl RuntimePresence {
    pub fn label(self) -> &'static str {
        match self {
            Self::DisabledDiagnostic => "Disabled in diagnostic mode",
            Self::NotFound => "Not found in LocalAppData",
            Self::PresentUnverified => "Present — validation pending",
        }
    }
}

pub fn inspect_runtime_overview(
    mode: HostMode,
    local_app_data: Option<&Path>,
) -> (RuntimePresence, RuntimePresence, &'static str) {
    if mode == HostMode::Diagnostic {
        return (
            RuntimePresence::DisabledDiagnostic,
            RuntimePresence::DisabledDiagnostic,
            "Not configured",
        );
    }
    let python = local_app_data.is_some_and(|base| {
        plain_chain_file(
            base,
            &[
                "Sigmath",
                "runtimes",
                "python",
                "cpython-3.13.18-windows-x86_64-none",
                "python.exe",
            ],
        )
    });
    let lean = local_app_data.is_some_and(|base| {
        plain_chain_file(
            base,
            &[
                "Sigmath",
                "runtimes",
                "lean",
                "leanprover--lean4---v4.35.0",
                "bin",
                "lean.exe",
            ],
        )
    });
    (
        if python {
            RuntimePresence::PresentUnverified
        } else {
            RuntimePresence::NotFound
        },
        if lean {
            RuntimePresence::PresentUnverified
        } else {
            RuntimePresence::NotFound
        },
        "Not configured",
    )
}

pub const PROVISIONER_EXE: &str = "sigmath-runtime-provisioner.exe";

pub fn resolve_sibling_provisioner(dir: &Path) -> Result<PathBuf, &'static str> {
    if !is_plain_regular(dir, true) {
        return Err("Manager installation unavailable.");
    }
    let exe = dir.join(PROVISIONER_EXE);
    if !is_plain_regular(&exe, false) {
        return Err("Runtime provisioner executable missing from the manager folder.");
    }
    Ok(exe)
}

pub fn launch_provisioner() -> Result<(), &'static str> {
    let dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_owned()))
        .ok_or("Manager installation unavailable.")?;
    let exe = resolve_sibling_provisioner(&dir)?;
    let mut cmd = wide(PROVISIONER_EXE);
    let mut startup: STARTUPINFOW = unsafe { zeroed() };
    startup.cb = size_of_val(&startup) as u32;
    let mut pi: PROCESS_INFORMATION = unsafe { zeroed() };
    // SAFETY: wide buffers stay alive through synchronous CreateProcessW; bInheritHandles=0
    // ensures zero host-manager pipe/event/job handles leak to the standalone provisioner UI.
    unsafe {
        checked(CreateProcessW(
            wide(&exe).as_ptr(),
            cmd.as_mut_ptr(),
            null(),
            null(),
            0,
            0,
            null(),
            wide(&dir).as_ptr(),
            &startup,
            &mut pi,
        ))
        .map_err(|_| "Could not launch the Sigmath Runtime Provisioner.")?;
        drop(own(pi.hProcess));
        drop(own(pi.hThread));
    }
    Ok(())
}

pub fn runtime_overview(mode: HostMode) -> (&'static str, &'static str, &'static str) {
    let local = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let (py, lean, mathlib) = inspect_runtime_overview(mode, local.as_deref());
    (py.label(), lean.label(), mathlib)
}

impl Host {
    pub fn start(mode: HostMode) -> Result<Self, &'static str> {
        let (dir, local_app_data) = current_app_and_local_app_data()?;
        let exe_name = mode.executable();
        let exe = dir.join(exe_name);
        if !is_plain_regular(&exe, false) {
            return Err(match mode {
                HostMode::Diagnostic => "Notebook host executable missing from the manager folder.",
                HostMode::ExperimentalExecution => {
                    "Experimental execution host executable missing from the manager folder."
                }
            });
        }
        let lifecycle =
            LifecycleGuard::for_active_host(&dir, &local_app_data).map_err(|err| match err {
                LockError::Busy(_) => {
                    "Cannot start host while runtime provisioning or application setup is in progress."
                }
                LockError::System(_) => {
                    "Could not establish shared lifecycle lock before starting the host."
                }
            })?;
        Self::create(&exe, exe_name, lifecycle)
            .map_err(|_| "Could not start the host with its private console and owned Windows job.")
    }

    fn create(exe: &Path, exe_name: &str, lifecycle: LifecycleGuard) -> io::Result<Self> {
        // SAFETY: all native buffers remain live until synchronous CreateProcessW
        // returns. The handle list is exact. The Job is assigned at creation,
        // including if the manager dies inside the system call.
        unsafe {
            let job = own(CreateJobObjectW(null(), null()))?;
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            checked(SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&limits) as u32,
            ))?;
            let sa = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: null_mut(),
                bInheritHandle: 1,
            };
            let ready = own(CreateEventW(&sa, 1, 0, null()))?;
            let stop = own(CreateEventW(&sa, 1, 0, null()))?;
            let (child_read, manager_write) = pipe()?;
            let (manager_read, child_write) = pipe()?;
            let events = [
                ready.as_raw_handle(),
                stop.as_raw_handle(),
                child_read.as_raw_handle(),
                child_write.as_raw_handle(),
            ];
            for pipe in &events[2..] {
                checked(SetHandleInformation(
                    *pipe,
                    HANDLE_FLAG_INHERIT,
                    HANDLE_FLAG_INHERIT,
                ))?;
            }
            let jobs = [job.as_raw_handle()];
            let mut attrs = Attributes::new()?;
            attrs.add(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &events)?;
            attrs.add(PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs)?;
            let mut startup: STARTUPINFOEXW = zeroed();
            startup.StartupInfo.cb = size_of_val(&startup) as u32;
            startup.lpAttributeList = attrs.ptr();
            // A new console supplies actual console stdio. Never inherit the GUI
            // stdio, pass STARTF_USESTDHANDLES, or capture console approvals.
            let mut cmd = wide(format!(
                "{exe_name} --notebook-host {} {} {} {} {}",
                protocol::MANAGED,
                events[0] as usize,
                events[1] as usize,
                events[2] as usize,
                events[3] as usize
            ));
            let mut pi: PROCESS_INFORMATION = zeroed();
            checked(CreateProcessW(
                wide(exe).as_ptr(),
                cmd.as_mut_ptr(),
                null(),
                null(),
                1,
                CREATE_NEW_CONSOLE | EXTENDED_STARTUPINFO_PRESENT,
                null(),
                wide(
                    exe.parent()
                        .ok_or_else(|| io::Error::other("invalid installation"))?,
                )
                .as_ptr(),
                &startup.StartupInfo,
                &mut pi,
            ))?;
            let child = own(pi.hProcess)?;
            drop(own(pi.hThread)?);
            // The single-threaded manager only needs inheritance during creation.
            // Clear it before the GUI can hand the URL to the default browser.
            for event in events {
                checked(SetHandleInformation(event, HANDLE_FLAG_INHERIT, 0))?;
            }
            drop((child_read, child_write));
            let consent = crate::consent::Client::start(manager_read.into(), manager_write.into())?;
            Ok(Self {
                consent,
                child,
                job: Some(job),
                ready,
                stop,
                _lifecycle: lifecycle,
            })
        }
    }
}
impl OwnedHost for Host {
    fn observe(&self) -> Result<Observation, ()> {
        // Observe the retained process object before accepting its readiness event.
        unsafe {
            match WaitForSingleObject(self.child.as_raw_handle(), 0) {
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    checked(GetExitCodeProcess(self.child.as_raw_handle(), &mut code))
                        .map_err(|_| ())?;
                    Ok(Observation::Exited(code))
                }
                WAIT_TIMEOUT => match WaitForSingleObject(self.ready.as_raw_handle(), 0) {
                    WAIT_OBJECT_0 => Ok(Observation::Ready),
                    WAIT_TIMEOUT => Ok(Observation::Starting),
                    _ => Err(()),
                },
                _ => Err(()),
            }
        }
    }
    fn signal_stop(&self) -> Result<(), ()> {
        checked(unsafe { SetEvent(self.stop.as_raw_handle()) }).map_err(|_| ())
    }
    fn close_job(&mut self) {
        self.job.take();
    }
}
