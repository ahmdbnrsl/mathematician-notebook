use super::{Limits, OUTPUT_LIMIT, Outcome, Reason, Scenario, State};
use std::{
    io,
    mem::{size_of, zeroed},
    os::windows::ffi::OsStrExt,
    ptr::{null, null_mut},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

static PROCESS_CREATION: Mutex<()> = Mutex::new(());
#[cfg(feature = "runtime-ipc-spike")]
#[path = "ipc.rs"]
mod ipc;

// Diagnostic admission snapshot only: retain 2 GiB for concurrent host activity.
// This is not a reservation or a guarantee against subsequent host pressure.
#[cfg(feature = "mathlib-memory-probe")]
pub(super) fn sufficient_probe_capacity(physical_available: u64, commit_available: u64) -> bool {
    const REQUIRED: u64 = 7 * 1024 * 1024 * 1024;
    physical_available >= REQUIRED && commit_available >= REQUIRED
}

#[cfg(feature = "mathlib-memory-probe")]
pub(super) fn probe_capacity() -> io::Result<(u64, u64)> {
    use windows_sys::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    let mut info = PERFORMANCE_INFORMATION::default();
    let size = size_of::<PERFORMANCE_INFORMATION>() as u32;
    info.cb = size;
    // SAFETY: correctly sized writable structure remains live throughout the call.
    check(unsafe { GetPerformanceInfo(&mut info, size) })?;
    if info.PageSize == 0 || info.PhysicalAvailable > info.PhysicalTotal {
        return Err(io::Error::other("invalid capacity counters"));
    }
    let bytes = |pages: usize| {
        (pages as u64)
            .checked_mul(info.PageSize as u64)
            .ok_or_else(|| io::Error::other("capacity counter overflow"))
    };
    let commit_pages = info
        .CommitLimit
        .checked_sub(info.CommitTotal)
        .ok_or_else(|| io::Error::other("invalid commit counters"))?;
    Ok((bytes(info.PhysicalAvailable)?, bytes(commit_pages)?))
}

/// Coordinate *all* process creation in this diagnostic parent. Win32 requires
/// HANDLE_LIST entries to be inheritable during CreateProcess; an unrelated
/// broad-inheritance spawn must not race that short window. Drop this guard
/// immediately after creation, not after waiting for the child.
pub fn process_creation_guard() -> std::sync::MutexGuard<'static, ()> {
    PROCESS_CREATION.lock().unwrap_or_else(|e| e.into_inner())
}
use windows_sys::Win32::{
    Foundation::*,
    Security::SECURITY_ATTRIBUTES,
    Storage::FileSystem::{ReadFile, WriteFile},
    System::{JobObjects::*, Pipes::*, Threading::*},
};

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn same_child_object(process: HANDLE, child_value: HANDLE, expected: HANDLE) -> io::Result<bool> {
    // SAFETY: process/expected remain owned by the caller. Duplicate only into
    // this parent, non-inheritable; never give the child a job/event handle.
    unsafe {
        let mut copied = null_mut();
        if DuplicateHandle(
            process,
            child_value,
            GetCurrentProcess(),
            &mut copied,
            0,
            0,
            DUPLICATE_SAME_ACCESS,
        ) == 0
        {
            return if GetLastError() == ERROR_INVALID_HANDLE {
                Ok(false)
            } else {
                Err(io::Error::last_os_error())
            };
        }
        let copied = Handle(copied);
        Ok(CompareObjectHandles(copied.0, expected) != 0)
    }
}
fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}
fn pipe() -> io::Result<(Handle, Handle)> {
    unsafe {
        let mut a = null_mut();
        let mut b = null_mut();
        let sa = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: null_mut(),
            bInheritHandle: 1,
        };
        check(CreatePipe(&mut a, &mut b, &sa, 4096))?;
        Ok((Handle(a), Handle(b)))
    }
}
struct Child {
    #[cfg(feature = "runtime-ipc-spike")]
    resumed_at: Instant,
    #[cfg(feature = "runtime-ipc-spike")]
    ipc: Option<ipc::Link>,
    process_id: u32,
    job: Handle,
    process: Handle,
    input: Option<Handle>,
    out: Handle,
    err: Handle,
    limits: Limits,
}
struct Attributes(Vec<usize>);
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.0.as_mut_ptr().cast());
        }
    }
}
impl Child {
    fn spawn(
        scenario: Scenario,
        memory: super::MemoryPolicy,
        cpu_ticks: i64,
        created: &mut bool,
        #[cfg(feature = "runtime-ipc-spike")] mut session: Option<
            &mut crate::runtime_coordinator::native::Session,
        >,
    ) -> io::Result<Self> {
        // Declared first, so temporary inheritable handles drop before unlocking.
        let _creation = process_creation_guard();
        // SAFETY: owned handles stay alive through each call; API structures are
        // initialized and sizes match their buffers. Only the three stdio handles
        // enter the explicit inheritance list. No breakaway flags are enabled.
        unsafe {
            let job = Handle(CreateJobObjectW(null(), null()));
            if job.0.is_null() {
                return Err(io::Error::last_os_error());
            }
            let mut flags = 0;
            check(GetHandleInformation(job.0, &mut flags))?;
            if flags & HANDLE_FLAG_INHERIT != 0 {
                return Err(io::Error::other("inheritable job"));
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                | JOB_OBJECT_LIMIT_JOB_MEMORY
                | JOB_OBJECT_LIMIT_JOB_TIME;
            limits.BasicLimitInformation.ActiveProcessLimit = 3;
            limits.BasicLimitInformation.PerJobUserTimeLimit = cpu_ticks;
            limits.JobMemoryLimit = memory
                .bytes(scenario)
                .ok_or_else(|| io::Error::other("invalid memory policy for worker"))?;
            check(SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                if matches!(scenario, Scenario::RejectLimits) {
                    0
                } else {
                    size_of_val(&limits) as u32
                },
            ))?;
            let mut actual: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            check(QueryInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&mut actual as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&actual) as u32,
                null_mut(),
            ))?;
            if actual.BasicLimitInformation.LimitFlags != limits.BasicLimitInformation.LimitFlags
                || actual.JobMemoryLimit != limits.JobMemoryLimit
                || actual.BasicLimitInformation.ActiveProcessLimit != 3
                || actual.BasicLimitInformation.PerJobUserTimeLimit != cpu_ticks
            {
                return Err(io::Error::other("job limits mismatch"));
            }
            #[cfg(feature = "runtime-ipc-spike")]
            if let Some(session) = session.as_mut() {
                session.observed_limits = Some(Limits {
                    processes: actual.BasicLimitInformation.ActiveProcessLimit,
                    memory: actual.JobMemoryLimit,
                    cpu_ticks: actual.BasicLimitInformation.PerJobUserTimeLimit,
                    kill_on_close: actual.BasicLimitInformation.LimitFlags
                        & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                        != 0,
                });
                if session.row.number() == 19 {
                    return Err(io::Error::other("fixed readback comparison rejection"));
                }
            }
            let (input, write_input) = pipe()?;
            let (out, write_out) = pipe()?;
            let (err, write_err) = pipe()?;
            #[cfg(feature = "runtime-ipc-spike")]
            let control = if session.is_some() {
                let pair = pipe()?;
                check(SetHandleInformation(pair.0.0, HANDLE_FLAG_INHERIT, 0))?;
                Some(pair)
            } else {
                None
            };
            // Deliberately inheritable unrelated handle: whitelist test must
            // exclude it even though inheritance is enabled for child stdio.
            let sentinel = Handle(CreateEventW(null(), 1, 0, null()));
            if sentinel.0.is_null() {
                return Err(io::Error::last_os_error());
            }
            check(SetHandleInformation(
                sentinel.0,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            ))?;
            for h in [&write_input, &out, &err] {
                check(SetHandleInformation(h.0, HANDLE_FLAG_INHERIT, 0))?;
            }
            let mut bytes = 0;
            InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes);
            let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            check(InitializeProcThreadAttributeList(
                storage.as_mut_ptr().cast(),
                2,
                0,
                &mut bytes,
            ))?;
            let mut attrs = Attributes(storage);
            let list = attrs.0.as_mut_ptr().cast();
            #[allow(unused_mut)]
            let mut handles = vec![input.0, write_out.0, write_err.0];
            #[cfg(feature = "runtime-ipc-spike")]
            if let Some((_, writer)) = &control {
                handles = ipc::inherited([input.0, write_out.0, write_err.0], writer.0)?;
            }
            let jobs = [job.0];
            check(UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr().cast(),
                size_of_val(handles.as_slice()),
                null_mut(),
                null(),
            ))?;
            check(UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                jobs.as_ptr().cast(),
                size_of_val(&jobs),
                null_mut(),
                null(),
            ))?;
            let mut startup: STARTUPINFOEXW = zeroed();
            startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            startup.lpAttributeList = list;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = input.0;
            startup.StartupInfo.hStdOutput = write_out.0;
            startup.StartupInfo.hStdError = write_err.0;
            let current = std::env::current_exe()?;
            let mut directory = current
                .parent()
                .ok_or_else(|| io::Error::other("directory"))?;
            if directory.file_name().is_some_and(|n| n == "deps") {
                directory = directory
                    .parent()
                    .ok_or_else(|| io::Error::other("directory"))?;
            }
            let native_launch = || -> io::Result<super::LaunchSpec> {
                let executable = directory.join("spike-worker.exe").canonicalize()?;
                Ok(super::LaunchSpec {
                    lean_path: None,
                    cwd: executable.parent().unwrap().to_path_buf(),
                    executable,
                    arguments: vec![scenario.argument().into()],
                })
            };
            let launch = match scenario {
                #[cfg(feature = "runtime-ipc-spike")]
                Scenario::Ipc => {
                    let session = session
                        .as_ref()
                        .ok_or_else(|| io::Error::other("IPC permit absent"))?;
                    let mut launch = session.launch()?;
                    launch.arguments.push(
                        (control
                            .as_ref()
                            .ok_or_else(|| io::Error::other("IPC pipe absent"))?
                            .1
                            .0 as usize)
                            .to_string(),
                    );
                    launch
                }
                #[cfg(feature = "mathlib-spike")]
                Scenario::MathlibImport => crate::lean_spike::mathlib::launch()?,
                #[cfg(feature = "mathlib-proof-spike")]
                Scenario::MathlibProof => crate::lean_spike::mathlib::proof::launch()?,
                #[cfg(feature = "python-spike")]
                Scenario::Python(fixture) => crate::python_spike::launch(fixture)?,
                #[cfg(feature = "lean-spike")]
                Scenario::Lean(fixture) => crate::lean_spike::launch(fixture)?,
                _ => native_launch()?,
            };
            let executable = launch.executable;
            let app = wide(executable.as_os_str());
            let mut cmd = wide(std::ffi::OsStr::new(&format!(
                "\"{}\" {}",
                executable.display(),
                launch
                    .arguments
                    .iter()
                    .map(|a| format!("\"{}\"", a))
                    .collect::<Vec<_>>()
                    .join(" ")
            )));
            let cwd = wide(launch.cwd.as_os_str());
            let system_env = wide(std::ffi::OsStr::new(&format!(
                "SystemRoot={}\0",
                std::env::var("SystemRoot").map_err(|_| io::Error::other("SystemRoot missing"))?
            )));
            let mut env = Vec::new();
            if let Some(path) = launch.lean_path {
                let mut entry = std::ffi::OsString::from("LEAN_PATH=");
                entry.push(path);
                env.extend(wide(&entry));
            }
            env.extend(system_env);
            #[cfg(feature = "mathlib-memory-probe")]
            if matches!(memory, super::MemoryPolicy::MathlibProbe5120) {
                let (physical, commit) = probe_capacity()?;
                println!(
                    "capacity_available_physical_bytes={physical}; capacity_available_commit_bytes={commit}; required_each_bytes=7516192768"
                );
                if !sufficient_probe_capacity(physical, commit) {
                    return Err(io::Error::other(
                        "insufficient host capacity for 5 GiB probe",
                    ));
                }
            }
            let mut info: PROCESS_INFORMATION = zeroed();
            check(CreateProcessW(
                app.as_ptr(),
                cmd.as_mut_ptr(),
                null(),
                null(),
                1,
                EXTENDED_STARTUPINFO_PRESENT
                    | CREATE_SUSPENDED
                    | CREATE_NO_WINDOW
                    | CREATE_UNICODE_ENVIRONMENT,
                env.as_mut_ptr().cast(),
                cwd.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            ))?;
            *created = true;
            let process = Handle(info.hProcess);
            let primary = Handle(info.hThread);
            // Creation-time assignment closes the pre-assignment orphan window.
            let mut member = 0;
            check(IsProcessInJob(process.0, job.0, &mut member))?;
            if member == 0 {
                return Err(io::Error::other("not in job"));
            }
            #[cfg(feature = "runtime-ipc-spike")]
            if let Some(session) = session.as_ref() {
                // Four positive endpoint controls; compare kernel objects before resume.
                for handle in &handles {
                    if !same_child_object(process.0, *handle, *handle)? {
                        return Err(io::Error::other("IPC inheritance mismatch"));
                    }
                }
                for handle in [
                    job.0,
                    sentinel.0,
                    write_input.0,
                    out.0,
                    err.0,
                    control.as_ref().unwrap().0.0,
                ] {
                    if same_child_object(process.0, handle, handle)? {
                        return Err(io::Error::other("IPC unintended inheritance"));
                    }
                }
                if session.row.number() == 15 {
                    use std::io::Write;
                    println!("ready {}", info.dwProcessId);
                    std::io::stdout().flush()?;
                    thread::sleep(Duration::from_secs(5));
                    return Err(io::Error::other("suspended observer checkpoint expired"));
                }
            }
            if matches!(scenario, Scenario::Inheritance) {
                // Check before resuming: numeric handle values are process-local
                // and can identify unrelated objects in a child. Compare objects,
                // with positive stdio controls, rather than requiring invalidity.
                for handle in [&input, &write_out, &write_err] {
                    if !same_child_object(process.0, handle.0, handle.0)? {
                        return Err(io::Error::other("stdio inheritance mismatch"));
                    }
                }
                for handle in [&job, &sentinel] {
                    if same_child_object(process.0, handle.0, handle.0)? {
                        return Err(io::Error::other("unexpected handle inheritance"));
                    }
                }
            }
            if matches!(scenario, Scenario::HoldSuspended) {
                use std::io::Write;
                println!("ready {}", info.dwProcessId);
                std::io::stdout().flush()?;
                // Fixed disposable-supervisor checkpoint, never used by HTTP.
                // External test kills the supervisor before the worker resumes.
                thread::sleep(Duration::from_secs(5));
                return Err(io::Error::other("suspended checkpoint expired"));
            }
            #[cfg(feature = "runtime-ipc-spike")]
            let resumed_at = Instant::now();
            if ResumeThread(primary.0) == u32::MAX {
                return Err(io::Error::last_os_error());
            }
            if matches!(scenario, Scenario::Inheritance) {
                let message = "handles_clean\n";
                let mut written = 0;
                check(WriteFile(
                    write_input.0,
                    message.as_ptr(),
                    message.len() as u32,
                    &mut written,
                    null_mut(),
                ))?;
                if written as usize != message.len() {
                    return Err(io::Error::other("short handshake"));
                }
            }
            #[allow(unused_mut)]
            let mut input_owner = Some(write_input);
            #[cfg(feature = "runtime-ipc-spike")]
            let ipc = match control {
                Some((control, child_writer)) => {
                    drop(child_writer);
                    Some(ipc::Link {
                        control,
                        writer: ipc::Writer::start(input_owner.take().unwrap())?,
                    })
                }
                None => None,
            };
            Ok(Self {
                #[cfg(feature = "runtime-ipc-spike")]
                resumed_at,
                #[cfg(feature = "runtime-ipc-spike")]
                ipc,
                process_id: info.dwProcessId,
                job,
                process,
                input: input_owner,
                out,
                err,
                limits: Limits {
                    processes: 3,
                    memory: actual.JobMemoryLimit,
                    cpu_ticks: actual.BasicLimitInformation.PerJobUserTimeLimit,
                    kill_on_close: true,
                },
            })
        }
    }
    fn accounting(&self) -> io::Result<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION> {
        unsafe {
            let mut a: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = zeroed();
            check(QueryInformationJobObject(
                self.job.0,
                JobObjectBasicAccountingInformation,
                (&mut a as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of_val(&a) as u32,
                null_mut(),
            ))?;
            Ok(a)
        }
    }
    fn peak_memory(&self) -> io::Result<usize> {
        // SAFETY: job is owned and the output buffer matches the queried class.
        unsafe {
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            check(QueryInformationJobObject(
                self.job.0,
                JobObjectExtendedLimitInformation,
                (&mut info as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&info) as u32,
                null_mut(),
            ))?;
            Ok(info.PeakJobMemoryUsed)
        }
    }
    fn exit(&self) -> Option<u32> {
        unsafe {
            if WaitForSingleObject(self.process.0, 0) != WAIT_OBJECT_0 {
                return None;
            }
            let mut code = 0;
            if GetExitCodeProcess(self.process.0, &mut code) == 0 {
                None
            } else {
                Some(code)
            }
        }
    }
}
fn drain(handle: &Handle, bytes: &mut Vec<u8>) -> io::Result<bool> {
    unsafe {
        let mut available = 0;
        if PeekNamedPipe(
            handle.0,
            null_mut(),
            0,
            null_mut(),
            &mut available,
            null_mut(),
        ) == 0
        {
            if GetLastError() == ERROR_BROKEN_PIPE {
                return Ok(false);
            }
            return Err(io::Error::last_os_error());
        }
        if available == 0 {
            return Ok(false);
        }
        let mut chunk = [0u8; 4096];
        let mut read = 0;
        check(ReadFile(
            handle.0,
            chunk.as_mut_ptr(),
            available.min(4096),
            &mut read,
            null_mut(),
        ))?;
        let keep = (OUTPUT_LIMIT - bytes.len()).min(read as usize);
        bytes.extend_from_slice(&chunk[..keep]);
        Ok(keep < read as usize)
    }
}
pub(super) fn execute(
    scenario: Scenario,
    memory: super::MemoryPolicy,
    deadline: Duration,
    cpu_ticks: i64,
    state: &Arc<Mutex<State>>,
) -> Outcome {
    #[cfg(feature = "mathlib-proof-spike")]
    let spawn_timing = super::timing::Span::new(
        "spawn_including_revalidation",
        matches!(scenario, Scenario::MathlibProof),
    );
    let mut created = false;
    let spawned = {
        #[cfg(feature = "runtime-ipc-spike")]
        let mut locked = state.lock().unwrap();
        Child::spawn(
            scenario,
            memory,
            cpu_ticks,
            &mut created,
            #[cfg(feature = "runtime-ipc-spike")]
            locked.ipc.as_mut(),
        )
    };
    let mut child = match spawned {
        Ok(c) => c,
        Err(error) => {
            return Outcome {
                reason: Reason::SpawnFailed,
                exit_code: None,
                cleanup_confirmed: !created,
                pipes_closed: !created,
                setup_error: error.raw_os_error(),
                user_cpu_ticks: None,
                peak_job_memory: None,
                limits: {
                    #[cfg(feature = "runtime-ipc-spike")]
                    {
                        state
                            .lock()
                            .unwrap()
                            .ipc
                            .as_ref()
                            .and_then(|s| s.observed_limits.clone())
                    }
                    #[cfg(not(feature = "runtime-ipc-spike"))]
                    {
                        None
                    }
                },
                stdout: vec![],
                stderr: vec![],
            };
        }
    };
    #[cfg(feature = "mathlib-proof-spike")]
    drop(spawn_timing);
    #[cfg(feature = "mathlib-proof-spike")]
    let execution_timing = super::timing::Span::new(
        "child_poll_until_exit_or_stop",
        matches!(scenario, Scenario::MathlibProof),
    );
    state.lock().unwrap().process_id = Some(child.process_id);
    let start = Instant::now();
    #[cfg(feature = "runtime-ipc-spike")]
    let start = if child.ipc.is_some() {
        child.resumed_at
    } else {
        start
    };
    #[cfg(feature = "mathlib-memory-probe")]
    let mut observations = 0;
    let mut cancelling = None;
    let mut reason = Reason::Exited;
    #[cfg(feature = "runtime-ipc-spike")]
    let mut control_pause: Option<Instant> = None;
    loop {
        let mut s = state.lock().unwrap();
        let reads = (
            drain(&child.out, &mut s.stdout),
            drain(&child.err, &mut s.stderr),
        );
        if reads.0.is_err() || reads.1.is_err() {
            reason = Reason::IoFailed;
            break;
        }
        if reads.0.unwrap() || reads.1.unwrap() {
            reason = Reason::OutputLimit;
            break;
        }
        #[cfg(feature = "runtime-ipc-spike")]
        if let (Some(link), Some(session)) = (child.ipc.as_mut(), s.ipc.as_mut()) {
            if control_pause.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) {
                match link.drain() {
                    Ok(bytes) => session.receive_at(&bytes, start.elapsed()),
                    Err(_) => session.io_failed(),
                }
                if pipe_closed(&link.control) {
                    session.eof();
                }
            }
            if session.row.number() == 13 && session.running() && control_pause.is_none() {
                control_pause = Some(Instant::now());
            }
            session.handshake_deadline(start.elapsed());
            if link.writer.failed() {
                session.io_failed();
            }
            if let Some(bytes) = session.take_outgoing()
                && !link.writer.send(bytes)
            {
                session.io_failed();
            }
            if session.stop {
                s.cancel = true;
            }
        }
        if s.cancel && cancelling.is_none() {
            #[cfg(feature = "runtime-ipc-spike")]
            {
                if let Some(session) = s.ipc.as_mut()
                    && !session.stop
                {
                    session.cancel();
                }
                if let Some(link) = child.ipc.as_mut() {
                    link.writer.close();
                }
            }
            child.input.take();
            cancelling = Some(Instant::now());
        }
        if s.close_input {
            #[cfg(feature = "runtime-ipc-spike")]
            if let Some(link) = child.ipc.as_mut() {
                link.writer.close();
            }
            child.input.take();
        }
        if child.exit().is_some() {
            if cancelling.is_some() {
                reason = Reason::Cancelled;
            }
            break;
        }
        if cancelling.is_some_and(|t| t.elapsed() >= Duration::from_millis(250)) {
            reason = Reason::Cancelled;
            break;
        }
        #[cfg(feature = "mathlib-memory-probe")]
        if deadline == Duration::from_secs(60)
            && observations < 12
            && start.elapsed() >= Duration::from_secs((observations + 1) * 5)
        {
            println!(
                "job_progress elapsed_ms={} peak_job_bytes={:?} user_cpu_ticks={:?}",
                start.elapsed().as_millis(),
                child.peak_memory().ok(),
                child.accounting().ok().map(|a| a.TotalUserTime)
            );
            observations += 1;
        }
        if start.elapsed() >= deadline {
            reason = Reason::TimedOut;
            break;
        }
        drop(s);
        thread::sleep(Duration::from_millis(2));
    }
    #[cfg(feature = "mathlib-proof-spike")]
    drop(execution_timing);
    #[cfg(feature = "mathlib-proof-spike")]
    let _cleanup_timing = super::timing::Span::new(
        "cleanup_and_pipe_drain",
        matches!(scenario, Scenario::MathlibProof),
    );
    // Retain handles before termination; job accounting can reach zero before
    // process objects become signaled. A numeric PID alone is not evidence.
    #[repr(C)]
    struct Pids {
        assigned: u32,
        count: u32,
        // Windows may report auxiliary processes beyond the worker count.
        // Fixed headroom, never an unbounded allocation; overflow fails closed.
        ids: [usize; 16],
    }
    let watches = unsafe {
        let mut pids = Pids {
            assigned: 0,
            count: 0,
            ids: [0; 16],
        };
        if QueryInformationJobObject(
            child.job.0,
            JobObjectBasicProcessIdList,
            (&mut pids as *mut Pids).cast(),
            if matches!(scenario, Scenario::UnconfirmedCleanup) || {
                #[cfg(feature = "runtime-ipc-spike")]
                {
                    state
                        .lock()
                        .unwrap()
                        .ipc
                        .as_ref()
                        .is_some_and(|s| s.row.number() == 18)
                }
                #[cfg(not(feature = "runtime-ipc-spike"))]
                {
                    false
                }
            } {
                0
            } else {
                size_of_val(&pids) as u32
            },
            null_mut(),
        ) == 0
            || pids.count as usize > pids.ids.len()
        {
            None
        } else {
            let mut watches = Vec::new();
            let mut valid = true;
            for pid in &pids.ids[..(pids.count as usize).min(16)] {
                match ProcessWatch::open(*pid as u32) {
                    Ok(w) => watches.push(w),
                    Err(_) => {
                        valid = false;
                    }
                }
            }
            valid.then_some(watches)
        }
    };
    // Even an exited root can leave descendants holding output pipes.
    unsafe {
        TerminateJobObject(child.job.0, 0xE0000001);
    }
    child.input.take();
    #[cfg(feature = "runtime-ipc-spike")]
    if let Some(link) = child.ipc.as_mut() {
        link.writer.close();
    }
    let cleanup = Instant::now();
    let confirmed = loop {
        #[cfg(feature = "runtime-ipc-spike")]
        let writer_settled = child.ipc.as_mut().is_none_or(|link| link.writer.settled());
        #[cfg(not(feature = "runtime-ipc-spike"))]
        let writer_settled = true;
        if child.accounting().is_ok_and(|a| a.ActiveProcesses == 0)
            && writer_settled
            && child.exit().is_some()
            && watches
                .as_ref()
                .is_some_and(|w| w.iter().all(ProcessWatch::exited))
        {
            break true;
        }
        if cleanup.elapsed() > Duration::from_secs(2) {
            break false;
        }
        thread::sleep(Duration::from_millis(2));
    };
    let mut s = state.lock().unwrap();
    // Finite kernel pipe buffers; stop once no additional bytes are available.
    #[cfg(feature = "runtime-ipc-spike")]
    if child
        .ipc
        .as_ref()
        .is_some_and(|link| link.writer.write_failed)
        && reason == Reason::Exited
    {
        reason = Reason::IoFailed;
    }
    for _ in 0..64 {
        #[cfg(feature = "runtime-ipc-spike")]
        if let (Some(link), Some(session)) = (child.ipc.as_ref(), s.ipc.as_mut()) {
            match link.drain() {
                Ok(bytes) => session.receive_at(&bytes, start.elapsed()),
                Err(_) => session.io_failed(),
            }
        }
        let a = drain(&child.out, &mut s.stdout);
        let b = drain(&child.err, &mut s.stderr);
        if a.is_err() || b.is_err() {
            reason = Reason::IoFailed;
        }
        if matches!(a, Ok(true)) || matches!(b, Ok(true)) {
            reason = Reason::OutputLimit;
        }
        if pipe_closed(&child.out) && pipe_closed(&child.err) && {
            #[cfg(feature = "runtime-ipc-spike")]
            {
                child
                    .ipc
                    .as_ref()
                    .is_none_or(|link| pipe_closed(&link.control))
            }
            #[cfg(not(feature = "runtime-ipc-spike"))]
            {
                true
            }
        } {
            break;
        }
    }
    let pipes_closed = pipe_closed(&child.out) && pipe_closed(&child.err) && {
        #[cfg(feature = "runtime-ipc-spike")]
        {
            child
                .ipc
                .as_ref()
                .is_none_or(|link| pipe_closed(&link.control))
        }
        #[cfg(not(feature = "runtime-ipc-spike"))]
        {
            true
        }
    };
    let confirmed = confirmed && pipes_closed;
    if !confirmed {
        reason = Reason::CleanupFailed;
    }
    Outcome {
        reason,
        exit_code: child.exit(),
        cleanup_confirmed: confirmed,
        pipes_closed,
        setup_error: None,
        user_cpu_ticks: child.accounting().ok().map(|a| a.TotalUserTime),
        peak_job_memory: child.peak_memory().ok(),
        limits: Some(child.limits.clone()),
        stdout: s.stdout.clone(),
        stderr: s.stderr.clone(),
    }
}

fn pipe_closed(handle: &Handle) -> bool {
    // SAFETY: handle owns a pipe read end and no output pointers are supplied.
    unsafe {
        PeekNamedPipe(handle.0, null_mut(), 0, null_mut(), null_mut(), null_mut()) == 0
            && GetLastError() == ERROR_BROKEN_PIPE
    }
}

/// Holds a process handle so tests do not confuse PID reuse with survival.
pub struct ProcessWatch(Handle);

/// Diagnostic-only enclosing job; call only in a disposable supervisor process.
pub fn enclosing_job(incompatible: bool) -> io::Result<impl Drop> {
    // SAFETY: all pointers refer to initialized structures of the advertised size.
    unsafe {
        let job = Handle(CreateJobObjectW(null(), null()));
        if job.0.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        limits.BasicLimitInformation.ActiveProcessLimit = if incompatible { 1 } else { 4 };
        check(SetInformationJobObject(
            job.0,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of_val(&limits) as u32,
        ))?;
        check(AssignProcessToJobObject(job.0, GetCurrentProcess()))?;
        Ok(job)
    }
}
impl ProcessWatch {
    pub fn open(pid: u32) -> io::Result<Self> {
        unsafe {
            let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if h.is_null() {
                Err(io::Error::last_os_error())
            } else {
                Ok(Self(Handle(h)))
            }
        }
    }
    pub fn exited(&self) -> bool {
        unsafe { WaitForSingleObject(self.0.0, 0) == WAIT_OBJECT_0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "mathlib-memory-probe")]
    #[test]
    fn capacity_requires_physical_and_commit_headroom_independently() {
        let required = 7 * 1024 * 1024 * 1024;
        assert!(!sufficient_probe_capacity(0, required));
        assert!(!sufficient_probe_capacity(required, 0));
        assert!(!sufficient_probe_capacity(required - 1, required * 2));
        assert!(!sufficient_probe_capacity(required * 2, required - 1));
        assert!(sufficient_probe_capacity(required, required));
    }
    #[cfg(feature = "mathlib-memory-probe")]
    #[test]
    fn native_capacity_query_without_process_launch() {
        let (physical, commit) = probe_capacity().expect("Windows aggregate capacity query");
        println!("physical_available_bytes={physical}; commit_available_bytes={commit}");
        // Query success does not assert capacity approval or launch any worker.
    }
    #[test]
    fn valid_handle_number_does_not_imply_same_object() {
        // A deterministic regression for the former invalid-number heuristic.
        unsafe {
            let first = Handle(CreateEventW(null(), 1, 0, null()));
            let second = Handle(CreateEventW(null(), 1, 0, null()));
            assert!(!first.0.is_null() && !second.0.is_null());
            assert!(same_child_object(GetCurrentProcess(), first.0, first.0).unwrap());
            assert!(!same_child_object(GetCurrentProcess(), first.0, second.0).unwrap());
        }
    }
}
