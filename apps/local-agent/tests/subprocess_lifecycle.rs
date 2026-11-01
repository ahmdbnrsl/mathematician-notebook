#![cfg(all(windows, feature = "subprocess-spike"))]
use notebook_local_agent::subprocess::diagnostics::{ProcessWatch, process_creation_guard};
use notebook_local_agent::subprocess::*;
use std::{
    io::{BufRead, BufReader},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

// Failure paths also terminate disposable harnesses, closing their job handles.
struct ChildGuard(std::process::Child);
impl std::ops::Deref for ChildGuard {
    type Target = std::process::Child;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl std::ops::DerefMut for ChildGuard {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}
impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn ready(run: &Run, n: usize) -> Vec<ProcessWatch> {
    let start = Instant::now();
    loop {
        let bytes = run.output();
        let text = String::from_utf8_lossy(&bytes);
        let pids: Vec<u32> = text
            .lines()
            .filter_map(|l| l.strip_prefix("ready ")?.parse().ok())
            .collect();
        if pids.len() == n {
            return pids
                .into_iter()
                .map(|p| ProcessWatch::open(p).unwrap())
                .collect();
        }
        assert!(
            start.elapsed() < Duration::from_secs(3),
            "readiness timed out"
        );
        thread::sleep(Duration::from_millis(5));
    }
}
fn done(run: &Run) -> Outcome {
    let o = run
        .wait(Duration::from_secs(20))
        .expect("completion deadline");
    assert!(o.cleanup_confirmed, "cleanup unconfirmed: {:?}", o.reason);
    assert!(o.pipes_closed, "pipe writers survived cleanup");
    o
}
#[test]
fn streams_exit_and_limits() {
    let mut s = Supervisor::default();
    for (mode, code) in [(Scenario::Emit, 0), (Scenario::Fail, 7)] {
        let r = s.start(mode).unwrap();
        let o = done(&r);
        assert_eq!(o.reason, Reason::Exited);
        assert_eq!(o.exit_code, Some(code));
        assert_eq!(o.stdout, b"out\xff\n");
        assert_eq!(o.stderr, b"err\n");
        let l = o.limits.unwrap();
        assert_eq!(l.processes, 3);
        assert_eq!(l.memory, 128 * 1024 * 1024);
        assert_eq!(l.cpu_ticks, 20_000_000);
        assert!(l.kill_on_close);
        assert!(!r.cancel());
        assert_eq!(done(&r).reason, Reason::Exited);
    }
}
#[test]
fn cancellation_is_idempotent_and_tree_is_gone() {
    let mut s = Supervisor::default();
    let r = s.start(Scenario::Tree).unwrap();
    let watches = ready(&r, 3);
    let start = Instant::now();
    assert!(r.cancel());
    r.cancel();
    assert_eq!(done(&r).reason, Reason::Cancelled);
    assert!(start.elapsed() < Duration::from_secs(3));
    assert!(watches.iter().all(ProcessWatch::exited));
    assert!(!r.cancel());
}
#[test]
fn cooperative_and_stubborn_shutdown() {
    for mode in [Scenario::Cooperative, Scenario::Stubborn] {
        let mut s = Supervisor::default();
        let r = s.start(mode).unwrap();
        let watches = ready(&r, 1);
        assert!(s.shutdown());
        let result = done(&r);
        assert_eq!(result.reason, Reason::Cancelled);
        assert_eq!(
            result.exit_code,
            Some(if matches!(mode, Scenario::Cooperative) {
                0
            } else {
                0xE0000001
            })
        );
        assert!(watches[0].exited());
        assert!(s.start(Scenario::Emit).is_err());
    }
}
#[test]
fn timeout_and_capacity_recovery() {
    let mut s = Supervisor::default();
    let a = s.start(Scenario::Stubborn).unwrap();
    let b = s.start(Scenario::Cooperative).unwrap();
    ready(&a, 1);
    ready(&b, 1);
    assert!(s.start(Scenario::Emit).is_err());
    b.cancel();
    assert_eq!(done(&b).reason, Reason::Cancelled);
    assert_eq!(done(&a).reason, Reason::TimedOut);
    let r = s.start(Scenario::Emit).unwrap();
    assert_eq!(done(&r).exit_code, Some(0));
}
#[test]
fn bounded_dual_stream_flood() {
    let mut s = Supervisor::default();
    let r = s.start(Scenario::Flood).unwrap();
    let o = done(&r);
    assert_eq!(o.reason, Reason::OutputLimit);
    assert!(o.stdout.len() <= OUTPUT_LIMIT);
    assert!(o.stderr.len() <= OUTPUT_LIMIT);
}
#[test]
fn root_exit_does_not_wait_forever_on_descendant_pipes() {
    let mut s = Supervisor::default();
    let r = s.start(Scenario::RootExit).unwrap();
    let watches = ready(&r, 3);
    r.finish_input();
    let o = done(&r);
    assert_eq!(o.reason, Reason::Exited);
    assert_eq!(o.exit_code, Some(0));
    assert!(watches.iter().all(ProcessWatch::exited));
}
#[test]
fn actual_memory_process_and_cpu_limits() {
    let mut s = Supervisor::default();
    for (mode, expected) in [
        (Scenario::Memory, Some(23)),
        (Scenario::ProcessLimit, Some(25)),
        (Scenario::Cpu, None),
    ] {
        let r = s.start(mode).unwrap();
        let o = done(&r);
        assert_eq!(o.reason, Reason::Exited);
        if let Some(code) = expected {
            assert_eq!(o.exit_code, Some(code));
        } else {
            assert_ne!(o.exit_code, Some(0));
            assert!(o.user_cpu_ticks.unwrap() >= 20_000_000);
        }
    }
}
#[test]
fn kill_on_close_when_supervisor_is_killed() {
    killed_supervisor("hold-tree", 3);
    killed_supervisor("hold-suspended", 1);
}
fn killed_supervisor(mode: &str, count: usize) {
    let creation = process_creation_guard();
    let child = Command::new(env!("CARGO_BIN_EXE_spike-supervisor"))
        .arg(mode)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    drop(creation);
    let mut child = ChildGuard(child);
    let pipe = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let reader = thread::spawn(move || {
        let pids: Vec<u32> = BufReader::new(pipe)
            .lines()
            .take(count)
            .map(|l| l.unwrap().strip_prefix("ready ").unwrap().parse().unwrap())
            .collect();
        let _ = tx.send(pids);
    });
    let result = rx.recv_timeout(Duration::from_secs(4));
    let watches = result.as_ref().map(|pids| {
        assert_eq!(pids.len(), count, "missing worker readiness");
        pids.iter()
            .map(|&p| ProcessWatch::open(p).unwrap())
            .collect::<Vec<_>>()
    });
    child.kill().unwrap();
    child.wait().unwrap();
    reader.join().unwrap();
    let watches = watches.unwrap();
    let start = Instant::now();
    while !watches.iter().all(ProcessWatch::exited) {
        assert!(start.elapsed() < Duration::from_secs(3));
        thread::sleep(Duration::from_millis(5));
    }
}
#[test]
fn enclosing_jobs() {
    for mode in ["enclosed", "incompatible"] {
        let creation = process_creation_guard();
        let child = Command::new(env!("CARGO_BIN_EXE_spike-supervisor"))
            .arg(mode)
            .spawn()
            .unwrap();
        drop(creation);
        let mut child = ChildGuard(child);
        let start = Instant::now();
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                assert!(status.success());
                break;
            }
            if start.elapsed() > Duration::from_secs(10) {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("enclosing job deadline");
            }
            thread::sleep(Duration::from_millis(5));
        }
    }
}

#[test]
fn limit_setup_failure_is_closed_and_recoverable() {
    let mut s = Supervisor::default();
    let result = done(&s.start(Scenario::RejectLimits).unwrap());
    assert_eq!(result.reason, Reason::SpawnFailed);
    assert!(result.exit_code.is_none());
    assert!(result.setup_error.is_some());
    assert!(result.stdout.is_empty() && result.stderr.is_empty());
    assert_eq!(done(&s.start(Scenario::Emit).unwrap()).exit_code, Some(0));
}

#[test]
fn handle_and_environment_inheritance() {
    // Set canaries only in a disposable supervisor, never mutate test runner env.
    let creation = process_creation_guard();
    let child = Command::new(env!("CARGO_BIN_EXE_spike-supervisor"))
        .arg("inheritance")
        .env("SPIKE_SESSION_CAPABILITY", "nonsecret-test-canary")
        .env("SPIKE_CLOUD_CREDENTIAL", "nonsecret-test-canary")
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    drop(creation);
    let mut child = ChildGuard(child);
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(status.success());
            break;
        }
        if start.elapsed() > Duration::from_secs(30) {
            child.kill().unwrap();
            child.wait().unwrap();
            panic!("inheritance deadline");
        }
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn unconfirmed_cleanup_prevents_new_runs() {
    let mut s = Supervisor::default();
    let run = s.start(Scenario::UnconfirmedCleanup).unwrap();
    let watches = ready(&run, 1);
    run.cancel();
    let result = run.wait(Duration::from_secs(5)).unwrap();
    assert_eq!(result.reason, Reason::CleanupFailed);
    assert!(!result.cleanup_confirmed);
    // Independent observer confirms fixture teardown, but the supervisor's
    // deliberately failed query must never be promoted to confirmed cleanup.
    assert!(watches.iter().all(ProcessWatch::exited));
    assert!(s.start(Scenario::Emit).is_err());
    assert!(!s.shutdown());
    assert!(!run.cancel());
    assert_eq!(
        run.wait(Duration::ZERO).unwrap().reason,
        Reason::CleanupFailed
    );
}

#[test]
fn diagnostic_cli_rejects_unknown_and_extra_arguments() {
    for binary in [
        env!("CARGO_BIN_EXE_spike-supervisor"),
        env!("CARGO_BIN_EXE_spike-worker"),
    ] {
        for args in [vec!["unknown; echo forbidden"], vec!["emit", "unexpected"]] {
            let _creation = process_creation_guard();
            let status = Command::new(binary).args(args).status().unwrap();
            assert_eq!(status.code(), Some(64));
        }
    }
}
