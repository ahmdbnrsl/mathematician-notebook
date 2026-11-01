#![cfg(all(windows, feature = "subprocess-spike"))]
use notebook_local_agent::subprocess::*;
use std::{
    io::{BufRead, BufReader},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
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
        assert_eq!(done(&r).reason, Reason::Cancelled);
        assert!(watches[0].exited());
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
    let o = done(&r);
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
        }
    }
}
#[test]
fn kill_on_close_when_supervisor_is_killed() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_spike-supervisor"))
        .arg("hold-tree")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let pipe = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let reader = thread::spawn(move || {
        let pids: Vec<u32> = BufReader::new(pipe)
            .lines()
            .take(3)
            .map(|l| l.unwrap().strip_prefix("ready ").unwrap().parse().unwrap())
            .collect();
        let _ = tx.send(pids);
    });
    let result = rx.recv_timeout(Duration::from_secs(4));
    let watches = result.as_ref().map(|pids| {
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
        let output = Command::new(env!("CARGO_BIN_EXE_spike-supervisor"))
            .arg(mode)
            .output()
            .unwrap();
        assert!(output.status.success(), "enclosing job scenario failed");
    }
}
