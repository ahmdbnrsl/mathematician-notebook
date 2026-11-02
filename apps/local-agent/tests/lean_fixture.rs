#![cfg(all(windows, feature = "lean-spike"))]
use notebook_local_agent::{
    lean_spike::{self, Fixture, LeanRun, ProofResult, Status},
    subprocess::{
        Supervisor,
        diagnostics::{ProcessWatch, process_creation_guard},
    },
};
use std::time::{Duration, Instant};
fn done(run: &LeanRun) -> ProofResult {
    let result = run
        .wait(Duration::from_secs(10))
        .expect("bounded completion");
    if let Some(o) = &result.outcome {
        assert!(o.cleanup_confirmed && o.pipes_closed, "{result:?}");
        assert!(o.stdout.len() <= 65536 && o.stderr.len() <= 65536);
    }
    result
}
fn created(run: &LeanRun) -> ProcessWatch {
    let started = Instant::now();
    loop {
        if let Some(pid) = run.process_id() {
            let watch = ProcessWatch::open(pid).unwrap();
            assert!(!watch.exited());
            return watch;
        }
        assert!(
            run.wait(Duration::ZERO).is_none(),
            "ended before creation handshake"
        );
        assert!(started.elapsed() < Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(5));
    }
}
#[test]
fn offline_proofs_have_distinct_results_and_unchanged_limits() {
    let mut supervisor = Supervisor::default();
    for (fixture, expected) in [
        (Fixture::Identity, Status::IdentityConfirmed),
        (Fixture::Valid, Status::Verified),
        (Fixture::Valid, Status::Verified),
        (Fixture::Invalid, Status::Rejected),
        (Fixture::Sorry, Status::IncompleteOrUntrusted),
        (Fixture::Admit, Status::IncompleteOrUntrusted),
        (Fixture::Incomplete, Status::IncompleteOrUntrusted),
        (Fixture::CustomAxiom, Status::IncompleteOrUntrusted),
        (Fixture::MissingImport, Status::Rejected),
        (Fixture::SyntaxError, Status::Rejected),
        (Fixture::Forged, Status::ProtocolError),
    ] {
        let run = lean_spike::start(&mut supervisor, fixture).unwrap();
        let result = done(&run);
        assert_eq!(result.status, expected, "{result:?}");
        assert_eq!(result.version, 1);
        assert_eq!(result.proof.is_some(), expected == Status::Verified);
        if let Some(proof) = &result.proof {
            assert_eq!(proof.theorem, "spike_add");
            assert_eq!(proof.statement, "(2 : Nat) + 3 = 5");
            assert!(proof.transitive_axioms.is_empty());
        }
        assert_eq!(result.toolchain, lean_spike::TOOLCHAIN);
        let o = result.outcome.unwrap();
        let limits = o.limits.unwrap();
        assert_eq!(limits.memory, 128 * 1024 * 1024);
        assert_eq!(limits.cpu_ticks, 20_000_000);
        assert_eq!(limits.processes, 3);
        assert!(limits.kill_on_close);
        assert!(o.peak_job_memory.unwrap() < limits.memory);
        assert!(o.user_cpu_ticks.unwrap() < limits.cpu_ticks);
        assert!(!run.cancel());
    }
    assert!(supervisor.shutdown());
}
#[test]
fn lean_timeout_cancel_admission_and_shutdown_confirm_cleanup() {
    let mut supervisor = Supervisor::default();
    let a = lean_spike::start(&mut supervisor, Fixture::Hold).unwrap();
    let b = lean_spike::start(&mut supervisor, Fixture::Hold).unwrap();
    let wa = created(&a);
    let wb = created(&b);
    assert!(lean_spike::start(&mut supervisor, Fixture::Valid).is_err());
    assert!(a.cancel());
    a.cancel();
    assert_eq!(done(&a).status, Status::Cancelled);
    assert!(wa.exited());
    assert!(!a.cancel());
    assert_eq!(done(&b).status, Status::Timeout);
    assert!(wb.exited());
    let c = lean_spike::start(&mut supervisor, Fixture::Hold).unwrap();
    let wc = created(&c);
    assert!(supervisor.shutdown());
    assert_eq!(done(&c).status, Status::Cancelled);
    assert!(wc.exited());
    assert!(lean_spike::start(&mut supervisor, Fixture::Valid).is_err());
}
#[test]
fn lean_memory_and_startup_failures_recover_without_weakening_limits() {
    let mut supervisor = Supervisor::default();
    let missing = done(&lean_spike::start(&mut supervisor, Fixture::MissingToolchain).unwrap());
    assert_eq!(missing.status, Status::ToolchainError);
    assert_eq!(missing.outcome.unwrap().exit_code, None);
    let memory = done(&lean_spike::start(&mut supervisor, Fixture::Memory).unwrap());
    assert_eq!(memory.status, Status::ResourceLimit, "{memory:?}");
    assert_ne!(memory.outcome.unwrap().exit_code, Some(0));
    assert_eq!(
        done(&lean_spike::start(&mut supervisor, Fixture::Valid).unwrap()).status,
        Status::Verified
    );
}
#[test]
fn supervisor_death_terminates_lean_with_hostile_parent_environment() {
    use std::{
        io::{BufRead, BufReader},
        process::{Command, Stdio},
    };
    struct Child(std::process::Child);
    impl Drop for Child {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let guard = process_creation_guard();
    let mut child = Child(
        Command::new(env!("CARGO_BIN_EXE_spike-lean"))
            .arg("hold")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .env("LEAN_PATH", "deliberately-absent")
            .env("LEAN_SYSROOT", "deliberately-absent")
            .env("CLOUD_SECRET", "nonsecret-canary")
            .spawn()
            .unwrap(),
    );
    drop(guard);
    let stdout = child.0.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let reader = std::thread::spawn(move || {
        let line = BufReader::new(stdout).lines().next().unwrap().unwrap();
        let _ = tx.send(
            line.strip_prefix("created ")
                .unwrap()
                .parse::<u32>()
                .unwrap(),
        );
    });
    let received = rx.recv_timeout(Duration::from_secs(4));
    if received.is_err() {
        let _ = child.0.kill();
        let _ = child.0.wait();
    }
    let watch = ProcessWatch::open(received.unwrap()).unwrap();
    assert!(!watch.exited());
    child.0.kill().unwrap();
    child.0.wait().unwrap();
    reader.join().unwrap();
    let started = Instant::now();
    while !watch.exited() {
        assert!(started.elapsed() < Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(5));
    }
}
