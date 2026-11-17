//! Private one-shot N01 witness. Only the probe supervises the inner worker.
use super::{
    claim::{self, Ledger},
    identity::{self, Verified, refused},
};
use crate::runtime_coordinator::codec::{Completion, Decoder, Kind, Payload};
use serde::Deserialize;
use std::{
    fs::{File, OpenOptions},
    io::{self, Read},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::{null, null_mut},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    System::{JobObjects::*, Pipes::CreatePipe, Threading::*},
};

const DEADLINE: u64 = 15000;
const GRACE: u64 = 3000;
const STDOUT: usize = 1 << 20;
const STDERR: usize = 1 << 16;
const TICK: Duration = Duration::from_millis(2);
const ARMED: u64 = 0;
const RESUMING: u64 = 1;
const DONE: u64 = 2;
const STOP: u64 = 3; // All greater values encode the first stop time in milliseconds.
struct Clock {
    start: Instant,
    state: AtomicU64,
}
impl Clock {
    fn ms(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }
    fn stop_at(&self, ms: u64) {
        self.state
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |s| {
                (s < DONE).then_some(STOP + ms.min(DEADLINE))
            })
            .ok();
    }
    fn active_at(&self, ms: u64) -> io::Result<()> {
        if ms >= DEADLINE {
            self.stop_at(ms)
        }
        if self.state.load(Ordering::SeqCst) >= DONE {
            Err(refused())
        } else {
            Ok(())
        }
    }
    fn resume_at(&self, ms: u64) -> io::Result<()> {
        self.active_at(ms)?;
        self.state
            .compare_exchange(ARMED, RESUMING, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| refused())?;
        Ok(())
    }
    fn success(&self, ms: u64) -> io::Result<()> {
        self.active_at(ms)?;
        self.state
            .compare_exchange(RESUMING, DONE, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| refused())?;
        Ok(())
    }
}
fn check(value: i32) -> io::Result<()> {
    if value == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}
fn outer_job() -> io::Result<OwnedHandle> {
    unsafe {
        let h = CreateJobObjectW(null(), null());
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(h);
        let mut flags = 0;
        check(GetHandleInformation(h, &mut flags))?;
        if flags & HANDLE_FLAG_INHERIT != 0 {
            return Err(refused());
        }
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        check(SetInformationJobObject(
            h,
            JobObjectExtendedLimitInformation,
            (&limits as *const _ as *const u8).cast(),
            size_of_val(&limits) as u32,
        ))?;
        let mut actual = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        check(QueryInformationJobObject(
            h,
            JobObjectExtendedLimitInformation,
            (&mut actual as *mut _ as *mut u8).cast(),
            size_of_val(&actual) as u32,
            null_mut(),
        ))?;
        if actual.BasicLimitInformation.LimitFlags != JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE {
            return Err(refused());
        }
        Ok(job)
    }
}
fn accounting(job: &OwnedHandle) -> io::Result<(u32, u32)> {
    let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
    check(unsafe {
        QueryInformationJobObject(
            job.as_raw_handle(),
            JobObjectBasicAccountingInformation,
            (&mut info as *mut _ as *mut u8).cast(),
            size_of_val(&info) as u32,
            null_mut(),
        )
    })?;
    Ok((info.TotalProcesses, info.ActiveProcesses))
}
fn pipe() -> io::Result<(File, File)> {
    let (mut r, mut w) = (null_mut(), null_mut());
    unsafe {
        check(CreatePipe(&mut r, &mut w, null(), 4096))?;
        Ok((File::from_raw_handle(r), File::from_raw_handle(w)))
    }
}
struct Suspended {
    process: OwnedHandle,
    primary: OwnedHandle,
    pid: u32,
    out: File,
    err: File,
}
fn create(job: &OwnedHandle, cwd: &Path, clock: &Clock) -> io::Result<Suspended> {
    let (out, ow) = pipe()?;
    let (err, ew) = pipe()?;
    let input = OpenOptions::new().read(true).open(r"\\.\NUL")?;
    let executable = cwd.join("spike-ipc-probe.exe");
    let app = wide(executable.as_os_str());
    let mut cmd = wide(format!("\"{}\" N01", executable.display()).as_ref());
    let directory = wide(cwd.as_os_str());
    let env = wide(
        format!(
            "SystemRoot={}\0",
            std::env::var("SystemRoot").map_err(|_| refused())?
        )
        .as_ref(),
    );
    let _guard = crate::subprocess::diagnostics::process_creation_guard();
    // All referenced handles/attribute storage remain owned until CreateProcessW returns.
    unsafe {
        let handles = [
            input.as_raw_handle(),
            ow.as_raw_handle(),
            ew.as_raw_handle(),
        ];
        for h in handles {
            check(SetHandleInformation(
                h,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            ))?
        }
        let jobs = [job.as_raw_handle()];
        let mut bytes = 0;
        InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes);
        if bytes == 0 || bytes > 65536 {
            return Err(refused());
        }
        let mut data = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let list = data.as_mut_ptr().cast();
        check(InitializeProcThreadAttributeList(list, 2, 0, &mut bytes))?;
        struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
        impl Drop for Attributes {
            fn drop(&mut self) {
                unsafe { DeleteProcThreadAttributeList(self.0) }
            }
        }
        let _attrs = Attributes(list);
        for (key, values) in [
            (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &handles[..]),
            (PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs[..]),
        ] {
            check(UpdateProcThreadAttribute(
                list,
                0,
                key as usize,
                values.as_ptr().cast(),
                size_of_val(values),
                null_mut(),
                null(),
            ))?;
        }
        let mut si = STARTUPINFOEXW {
            lpAttributeList: list,
            ..Default::default()
        };
        si.StartupInfo.cb = size_of_val(&si) as u32;
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        [
            si.StartupInfo.hStdInput,
            si.StartupInfo.hStdOutput,
            si.StartupInfo.hStdError,
        ] = handles;
        let mut pi = PROCESS_INFORMATION::default();
        clock.active_at(clock.ms())?;
        check(CreateProcessW(
            app.as_ptr(),
            cmd.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_SUSPENDED
                | EXTENDED_STARTUPINFO_PRESENT
                | CREATE_NO_WINDOW
                | CREATE_UNICODE_ENVIRONMENT,
            env.as_ptr().cast(),
            directory.as_ptr(),
            &si.StartupInfo,
            &mut pi,
        ))?;
        Ok(Suspended {
            process: OwnedHandle::from_raw_handle(pi.hProcess),
            primary: OwnedHandle::from_raw_handle(pi.hThread),
            pid: pi.dwProcessId,
            out,
            err,
        })
    }
}
fn capture(mut r: impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut b = [0; 4096];
    let mut result = Vec::new();
    loop {
        let n = r.read(&mut b)?;
        if n == 0 {
            return Ok(result);
        }
        if result.len() + n > limit {
            return Err(io::Error::other("observer output limit"));
        }
        result.extend_from_slice(&b[..n])
    }
}
type Reader = mpsc::Receiver<io::Result<Vec<u8>>>;
fn reader(file: File, limit: usize, clock: Arc<Clock>) -> io::Result<Reader> {
    let (tx, rx) = mpsc::sync_channel(1);
    thread::Builder::new().spawn(move || {
        let result = capture(file, limit);
        if result.is_err() {
            clock.stop_at(clock.ms())
        }
        let _ = tx.send(result);
    })?;
    Ok(rx)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Limits {
    memory: u64,
    cpu_ticks: i64,
    processes: u32,
    kill_on_close: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Report {
    row: String,
    outcome: String,
    exit: u32,
    cleanup_confirmed: bool,
    pipes_closed: bool,
    user_cpu_ticks: u64,
    peak_job_memory: u64,
    elapsed_ms: u64,
    status: (String, Vec<u8>),
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    setup_error: (),
    limits: Limits,
}
fn verify_output(bytes: &[u8], manifest: &str, worker: &str) -> io::Result<Report> {
    let r: Report = serde_json::from_slice(bytes)?;
    let l = &r.limits;
    if r.row != "N01"
        || r.outcome != "Exited"
        || r.exit != 0
        || !r.cleanup_confirmed
        || !r.pipes_closed
        || r.status.0 != "Ok(Success)"
        || l.memory != 134217728
        || l.cpu_ticks != 20000000
        || l.processes != 3
        || !l.kill_on_close
        || r.peak_job_memory == 0
        || r.peak_job_memory > l.memory
        || r.user_cpu_ticks > l.cpu_ticks as u64
        || r.elapsed_ms >= DEADLINE
    {
        return Err(refused());
    }
    let () = r.setup_error;
    let mut d = Decoder::default();
    let mut tail = r.status.1.as_slice();
    let mut ids = None;
    for (seq, kind) in [Kind::Ready, Kind::Result, Kind::Complete]
        .into_iter()
        .enumerate()
    {
        let (n, msg) = d.consume_control(tail).map_err(|_| refused())?;
        let m = msg.ok_or_else(refused)?;
        tail = &tail[n..];
        if m.kind != kind || m.seq != seq as u16 || ids.as_ref().is_some_and(|i| *i != m.identity())
        {
            return Err(refused());
        }
        ids = Some(m.identity());
        match m.payload {
            Payload::Digests(v)
                if seq == 0
                    && v.environment_digest == manifest
                    && v.worker_digest == worker
                    && r.stdout == tail
                    && r.stderr == tail => {}
            Payload::Scalar(v) if seq == 1 && v.r#type == "integer" && v.value == "385" => (),
            Payload::Complete(v) if seq == 2 && v.outcome == Completion::Success => (),
            _ => return Err(refused()),
        }
    }
    if !tail.is_empty() {
        return Err(refused());
    }
    d.finish().map_err(|_| refused())?;
    Ok(r)
}

#[derive(Default)]
struct Stream {
    reader: Option<Reader>,
    data: Option<Vec<u8>>,
}
impl Stream {
    fn poll(&mut self) -> io::Result<()> {
        if let Some(rx) = &self.reader {
            match rx.try_recv() {
                Ok(r) => {
                    self.reader = None;
                    self.data = Some(r?)
                }
                Err(mpsc::TryRecvError::Empty) => (),
                Err(mpsc::TryRecvError::Disconnected) => return Err(refused()),
            }
        }
        Ok(())
    }
}
#[derive(Default)]
struct Evidence {
    process: Option<OwnedHandle>,
    pid: Option<u32>,
    creation: Option<u64>,
    exit: Option<u32>,
    out: Stream,
    err: Stream,
    counts: Option<(u32, u32)>,
    creation_settled: bool,
    stage: &'static str,
    termination_requested_ok: Option<bool>,
    capture_attempted: bool,
}
impl Evidence {
    fn poll(&mut self, job: &OwnedHandle) -> io::Result<()> {
        self.counts = None;
        self.counts = Some(accounting(job)?);
        if let Some(h) = &self.process {
            match unsafe { WaitForSingleObject(h.as_raw_handle(), 0) } {
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    check(unsafe { GetExitCodeProcess(h.as_raw_handle(), &mut code) })?;
                    self.exit = Some(code)
                }
                WAIT_TIMEOUT => (),
                _ => return Err(io::Error::last_os_error()),
            }
        }
        self.out.poll()?;
        self.err.poll()
    }
    fn settled(&self) -> bool {
        self.creation_settled
            && self.counts.is_some_and(|(_, n)| n == 0)
            && self.exit.is_some()
            && self.out.data.is_some()
            && self.err.data.is_some()
    }
    fn success(&self) -> bool {
        self.settled()
            && self.exit == Some(0)
            && self.counts == Some((2, 0))
            && self.err.data.as_ref().is_some_and(Vec::is_empty)
    }
    fn summary(&self, hash: &str, ms: u64, result: &str) -> serde_json::Value {
        serde_json::json!({
            "version":1,"claim_sha256":hash,"outcome":result,"stage":self.stage,
            "observer_pid":std::process::id(),"probe_pid":self.pid,"probe_created":self.creation,
            "probe_exit":self.exit,"elapsed_ms":ms,"outer_total_active":self.counts,
            "creation_settled":self.creation_settled,"termination_requested_ok":self.termination_requested_ok,
            "stdout_eof_bytes":self.out.data.as_ref().map(Vec::len),
            "stderr_eof_bytes":self.err.data.as_ref().map(Vec::len),"outer_cleanup_confirmed":self.settled()
        })
    }
}
fn observe(
    v: &Verified,
    ledger: &Ledger,
    job: &Arc<OwnedHandle>,
    clock: &Arc<Clock>,
    e: &mut Evidence,
) -> io::Result<()> {
    e.stage = "create";
    clock.active_at(clock.ms())?;
    // Creation may block. Its thread can hand off only a suspended process.
    let (sent, received) = mpsc::sync_channel(1);
    let (owned, cwd, timer) = (job.clone(), v.cwd.clone(), clock.clone());
    thread::Builder::new().spawn(move || {
        let _ = sent.send(create(&owned, &cwd, &timer));
    })?;
    let child = received
        .recv_timeout(Duration::from_millis(DEADLINE.saturating_sub(clock.ms())))
        .map_err(|_| refused())??;
    e.creation_settled = true;
    e.pid = Some(child.pid);
    e.process = Some(child.process);
    let process = e.process.as_ref().ok_or_else(refused)?.as_raw_handle();
    e.out.reader = Some(reader(child.out, STDOUT, clock.clone())?);
    e.err.reader = Some(reader(child.err, STDERR, clock.clone())?);
    e.stage = "check-membership-and-bind";
    let mut member = 0;
    check(unsafe { IsProcessInJob(process, job.as_raw_handle(), &mut member) })?;
    if member == 0 {
        return Err(refused());
    }
    let created = claim::creation_time(process)?;
    e.creation = Some(created);
    clock.active_at(clock.ms())?;
    ledger.bind(child.pid, created)?;
    e.stage = "resume";
    clock.resume_at(clock.ms())?;
    if unsafe { ResumeThread(child.primary.as_raw_handle()) } != 1 {
        return Err(refused());
    }
    drop(child.primary);
    e.stage = "wait-for-probe-tree-and-eofs";
    loop {
        clock.active_at(clock.ms())?;
        e.poll(job)?;
        if e.counts.is_some_and(|(total, _)| total > 2) {
            return Err(refused());
        }
        if e.settled() {
            break;
        }
        thread::sleep(TICK)
    }
    let raw = e.out.data.as_deref().ok_or_else(refused)?;
    e.stage = "retain-and-validate-report";
    e.capture_attempted = true;
    ledger.capture(raw, e.err.data.as_deref().ok_or_else(refused)?)?;
    if !e.success() {
        return Err(refused());
    }
    verify_output(raw, &v.manifest_hash, &v.worker_hash)?;
    clock.active_at(clock.ms())?;
    // A saved report/summary is evidence; the operator must also observe observer exit zero.
    ledger.record(&e.summary(
        &ledger.hash,
        clock.ms(),
        "eligible-requires-observer-zero-exit",
    ))?;
    clock.success(clock.ms())
}
fn attempt(clock: &Arc<Clock>) -> io::Result<i32> {
    if std::env::args_os().len() != 1
        || std::env::current_exe()?.canonicalize()?
            != claim::root().join(claim::OBSERVER).canonicalize()?
    {
        return Err(refused());
    }
    let v = identity::observer_inputs()?;
    let ledger = Ledger::load(&v)?;
    let job = Arc::new(outer_job()?);
    // A kernel call in this thread cannot block the deadline thread. Last handle closes on observer death.
    let (owned, timer) = (job.clone(), clock.clone());
    let (terminated, termination) = mpsc::sync_channel(1);
    thread::Builder::new().spawn(move || {
        loop {
            match timer.state.load(Ordering::SeqCst) {
                DONE => return,
                s if s >= STOP => {
                    let ok = unsafe { TerminateJobObject(owned.as_raw_handle(), 70) } != 0;
                    let _ = terminated.send(ok);
                    return;
                }
                _ => thread::sleep(TICK),
            }
        }
    })?;
    clock.active_at(clock.ms())?;
    ledger.claim(&v)?;
    let mut e = Evidence::default();
    if observe(&v, &ledger, &job, clock, &mut e).is_ok() {
        return Ok(0);
    }
    clock.stop_at(clock.ms());
    let stop = clock.state.load(Ordering::SeqCst).saturating_sub(STOP);
    // Never wait past the common stop deadline. Leave time for a bounded summary attempt.
    while clock.ms() < stop + GRACE - 100 {
        if e.termination_requested_ok.is_none() {
            e.termination_requested_ok = termination.try_recv().ok()
        }
        if e.poll(&job).is_err() || (e.settled() && e.termination_requested_ok.is_some()) {
            break;
        }
        thread::sleep(TICK);
    }
    let code = if !e.settled() {
        71
    } else if stop >= DEADLINE {
        70
    } else {
        64
    };
    let outcome = match code {
        70 => "timeout",
        71 => "cleanup-unconfirmed",
        _ => "failed",
    };
    if !e.capture_attempted
        && let (Some(out), Some(err)) = (&e.out.data, &e.err.data)
    {
        ledger.capture(out, err)?;
    }
    ledger.record(&e.summary(&ledger.hash, clock.ms(), outcome))?;
    Ok(code)
}
pub(crate) fn run() -> i32 {
    let clock = Arc::new(Clock {
        start: Instant::now(),
        state: AtomicU64::new(ARMED),
    });
    let timer = clock.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    let watchdog = thread::Builder::new().spawn(move || {
        if tx.send(()).is_err() {
            return;
        }
        loop {
            let now = timer.ms();
            if now >= DEADLINE {
                timer.stop_at(now)
            }
            let s = timer.state.load(Ordering::SeqCst);
            if s == DONE {
                return;
            }
            if s >= STOP && now >= s - STOP + GRACE {
                // Bypass CRT exit handlers, which may themselves be blocked on I/O.
                unsafe {
                    TerminateProcess(GetCurrentProcess(), 71);
                }
                std::process::exit(71)
            }
            thread::sleep(TICK);
        }
    });
    if watchdog.is_err() || rx.recv_timeout(Duration::from_millis(DEADLINE)).is_err() {
        return 71;
    }
    attempt(&clock).unwrap_or(71)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_coordinator::codec::{self, Complete, Digests, Identity, Message, Scalar};
    fn clock() -> Clock {
        Clock {
            start: Instant::now(),
            state: AtomicU64::new(ARMED),
        }
    }
    #[test]
    fn late_creation_stalled_shutdown_and_delayed_watchdog_fail() {
        for delay in [DEADLINE, DEADLINE + GRACE, DEADLINE + 60000] {
            let c = clock();
            assert!(c.resume_at(delay).is_err());
            assert!(c.success(0).is_err());
            assert_eq!(c.state.load(Ordering::SeqCst), STOP + DEADLINE)
        }
        let c = clock();
        c.resume_at(20).unwrap();
        assert!(c.resume_at(21).is_err());
        assert!(c.success(DEADLINE).is_err());
    }
    #[test]
    fn stop_is_irreversible_through_a_raced_resume() {
        for stop_first in [true, false] {
            let c = clock();
            if stop_first {
                c.stop_at(12)
            }
            let resumed = c.resume_at(12).is_ok();
            assert_ne!(resumed, stop_first);
            c.stop_at(12);
            c.stop_at(35);
            assert!(c.success(13).is_err());
            assert_eq!(c.state.load(Ordering::SeqCst), STOP + 12)
        }
        let c = clock();
        c.resume_at(4).unwrap();
        c.success(5).unwrap();
        c.stop_at(6);
        assert_eq!(c.state.load(Ordering::SeqCst), DONE);
    }
    #[test]
    fn capture_requires_eof_within_limit_and_propagates_io_errors() {
        assert_eq!(capture(&b"abcd"[..], 4).unwrap(), b"abcd");
        assert!(capture(&b"abcde"[..], 4).is_err());
        struct Broken;
        impl Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(refused())
            }
        }
        assert!(capture(Broken, 4).is_err());
    }
    #[test]
    fn tree_and_stream_evidence_cannot_be_inferred_from_a_report() {
        let complete = || Evidence {
            creation_settled: true,
            counts: Some((2, 0)),
            exit: Some(0),
            out: Stream {
                reader: None,
                data: Some(vec![1]),
            },
            err: Stream {
                reader: None,
                data: Some(vec![]),
            },
            ..Default::default()
        };
        assert!(complete().success());
        for i in 0..8 {
            let mut e = complete();
            match i {
                0 => e.creation_settled = false,
                1 => e.counts = None,
                2 => e.counts = Some((2, 1)),
                3 => e.counts = Some((3, 0)),
                4 => e.exit = None,
                5 => e.exit = Some(64),
                6 => e.out.data = None,
                _ => e.err.data = None,
            }
            assert!(!e.success());
        }
    }
    fn report() -> serde_json::Value {
        let ids = Identity {
            request_id: "1".repeat(32),
            execution_id: "2".repeat(32),
            kernel_id: "3".repeat(32),
        };
        let mut control = codec::encode(&Message::new(
            &ids,
            0,
            Kind::Ready,
            Payload::Digests(Digests {
                environment_digest: "a".repeat(64),
                worker_digest: "b".repeat(64),
            }),
        ))
        .unwrap();
        let mut suffix = codec::encode(&Message::new(
            &ids,
            1,
            Kind::Result,
            Payload::Scalar(Scalar {
                r#type: "integer".into(),
                value: "385".into(),
            }),
        ))
        .unwrap();
        suffix.extend(
            codec::encode(&Message::new(
                &ids,
                2,
                Kind::Complete,
                Payload::Complete(Complete {
                    outcome: Completion::Success,
                }),
            ))
            .unwrap(),
        );
        control.extend(&suffix);
        serde_json::json!({"row":"N01","outcome":"Exited","exit":0,"cleanup_confirmed":true,"pipes_closed":true,"user_cpu_ticks":100,"peak_job_memory":2345,"elapsed_ms":100,"status":["Ok(Success)",control],"stdout":suffix,"stderr":suffix,"setup_error":null,"limits":{"memory":134217728,"cpu_ticks":20000000,"processes":3,"kill_on_close":true}})
    }
    #[test]
    fn strict_report_requires_exact_frames_decoys_limits_cleanup_and_matching_pins() {
        let check = |v: &serde_json::Value| {
            verify_output(
                &serde_json::to_vec(v).unwrap(),
                &"a".repeat(64),
                &"b".repeat(64),
            )
            .is_ok()
        };
        assert!(check(&report()));
        for field in [
            "stdout",
            "pipes_closed",
            "cleanup_confirmed",
            "exit",
            "limits",
            "status",
            "setup_error",
            "user_cpu_ticks",
        ] {
            let mut v = report();
            v.as_object_mut().unwrap().remove(field);
            assert!(!check(&v), "{field}");
        }
        let mut v = report();
        v["limits"]["processes"] = 2.into();
        assert!(!check(&v));
        let mut v = report();
        v["status"][1].as_array_mut().unwrap().push(0.into());
        assert!(!check(&v));
        let mut v = report();
        v["stderr"] = serde_json::json!([]);
        assert!(!check(&v));
        assert!(
            verify_output(
                &serde_json::to_vec(&report()).unwrap(),
                &"c".repeat(64),
                &"b".repeat(64)
            )
            .is_err()
        );
    }
}
