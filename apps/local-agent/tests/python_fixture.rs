#![cfg(all(windows, feature = "python-spike"))]
use notebook_local_agent::{
    python_spike::{Fixture, result},
    subprocess::{Reason, Run, Scenario, Supervisor, diagnostics::ProcessWatch},
};
use std::time::{Duration, Instant};
fn ready(run: &Run, count: usize) -> Vec<ProcessWatch> {
    let start = Instant::now();
    loop {
        if let Some(o) = run.wait(Duration::ZERO) {
            panic!(
                "worker ended before readiness: {:?}, {:?}, {}",
                o.reason,
                o.exit_code,
                String::from_utf8_lossy(&o.stderr)
            );
        }
        let bytes = run.output();
        let pids: Vec<_> = bytes
            .split(|&b| b == b'\n')
            .filter_map(|line| {
                serde_json::from_slice::<serde_json::Value>(line)
                    .ok()?
                    .get("pid")?
                    .as_u64()
            })
            .collect();
        if pids.len() == count {
            return pids
                .into_iter()
                .map(|p| ProcessWatch::open(p as u32).unwrap())
                .collect();
        }
        if start.elapsed() >= Duration::from_secs(3) {
            run.cancel();
            let o = run.wait(Duration::from_secs(3)).unwrap();
            panic!(
                "Python readiness deadline: stdout={} stderr={}",
                String::from_utf8_lossy(&bytes),
                String::from_utf8_lossy(&o.stderr)
            );
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}
#[test]
fn offline_identity_and_repeatable_math() {
    let mut s = Supervisor::default();
    for mode in [
        Fixture::Identity,
        Fixture::Math,
        Fixture::Math,
        Fixture::Math,
    ] {
        let o = s
            .start(Scenario::Python(mode))
            .unwrap()
            .wait(Duration::from_secs(8))
            .unwrap();
        assert_eq!(
            result(&o, matches!(mode, Fixture::Identity)),
            Ok(if matches!(mode, Fixture::Identity) {
                None
            } else {
                Some(385)
            })
        );
        assert!(o.stderr.is_empty());
    }
}
#[test]
fn python_failures_are_not_results() {
    let mut s = Supervisor::default();
    for mode in [
        Fixture::Malformed,
        Fixture::Failure,
        Fixture::Flood,
        Fixture::Sleep,
    ] {
        let o = s
            .start(Scenario::Python(mode))
            .unwrap()
            .wait(Duration::from_secs(8))
            .unwrap();
        assert!(o.cleanup_confirmed && o.pipes_closed);
        assert!(result(&o, false).is_err());
        assert!(o.stdout.len() <= 65536 && o.stderr.len() <= 65536);
        match mode {
            Fixture::Sleep => assert_eq!(o.reason, Reason::TimedOut),
            Fixture::Flood => assert_eq!(o.reason, Reason::OutputLimit),
            Fixture::Failure => assert_eq!(o.exit_code, Some(7)),
            _ => {}
        }
    }
    assert_eq!(
        result(
            &s.start(Scenario::Python(Fixture::Math))
                .unwrap()
                .wait(Duration::from_secs(8))
                .unwrap(),
            false
        ),
        Ok(Some(385))
    );
}

#[test]
fn failed_start_and_admission_recover() {
    let mut s = Supervisor::default();
    let o = s
        .start(Scenario::Python(Fixture::MissingInterpreter))
        .unwrap()
        .wait(Duration::from_secs(8))
        .unwrap();
    assert_eq!(o.reason, Reason::SpawnFailed);
    assert!(o.cleanup_confirmed && o.stdout.is_empty());
    let a = s.start(Scenario::Python(Fixture::Cooperative)).unwrap();
    let b = s.start(Scenario::Python(Fixture::Sleep)).unwrap();
    ready(&a, 1);
    ready(&b, 1);
    assert!(s.start(Scenario::Python(Fixture::Math)).is_err());
    a.cancel();
    b.cancel();
    assert!(a.wait(Duration::from_secs(3)).unwrap().cleanup_confirmed);
    assert!(b.wait(Duration::from_secs(3)).unwrap().cleanup_confirmed);
    assert_eq!(
        result(
            &s.start(Scenario::Python(Fixture::Math))
                .unwrap()
                .wait(Duration::from_secs(8))
                .unwrap(),
            false
        ),
        Ok(Some(385))
    );
}

#[test]
fn killed_supervisor_cleans_python_tree_and_environment_is_not_inherited() {
    use notebook_local_agent::subprocess::diagnostics::process_creation_guard;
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
    let creation = process_creation_guard();
    let mut child = Child(
        Command::new(env!("CARGO_BIN_EXE_spike-python"))
            .arg("hold-tree")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .env("SPIKE_CAPABILITY", "nonsecret-canary")
            .env("CLOUD_SECRET", "nonsecret-canary")
            .env("PYTHONPATH", "untrusted-path")
            .env("PYTHONHOME", "untrusted-home")
            .spawn()
            .unwrap(),
    );
    drop(creation);
    let output = child.0.stdout.take().unwrap();
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    let reader = std::thread::spawn(move || {
        let pids: Vec<_> = BufReader::new(output)
            .lines()
            .take(2)
            .map(|l| {
                serde_json::from_str::<serde_json::Value>(&l.unwrap()).unwrap()["pid"]
                    .as_u64()
                    .unwrap() as u32
            })
            .collect();
        let _ = send.send(pids);
    });
    let received = receive.recv_timeout(Duration::from_secs(4));
    if received.is_err() {
        let _ = child.0.kill();
        let _ = child.0.wait();
    }
    let pids = received.unwrap();
    assert_eq!(pids.len(), 2);
    let watches: Vec<_> = pids
        .into_iter()
        .map(|p| ProcessWatch::open(p).unwrap())
        .collect();
    child.0.kill().unwrap();
    child.0.wait().unwrap();
    reader.join().unwrap();
    let start = Instant::now();
    while !watches.iter().all(ProcessWatch::exited) {
        assert!(start.elapsed() < Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(5));
    }
}
#[test]
fn python_cancel_and_descendants() {
    for mode in [Fixture::Cooperative, Fixture::Tree, Fixture::RootExit] {
        let mut s = Supervisor::default();
        let run = s.start(Scenario::Python(mode)).unwrap();
        let watches = ready(
            &run,
            if matches!(mode, Fixture::Cooperative) {
                1
            } else {
                2
            },
        );
        if matches!(mode, Fixture::RootExit) {
            run.finish_input();
        } else {
            assert!(run.cancel());
            run.cancel();
        }
        let o = run.wait(Duration::from_secs(5)).unwrap();
        assert!(o.cleanup_confirmed && o.pipes_closed);
        assert!(watches.iter().all(ProcessWatch::exited));
        assert_eq!(
            o.reason,
            if matches!(mode, Fixture::RootExit) {
                Reason::Exited
            } else {
                Reason::Cancelled
            }
        );
        assert!(!run.cancel());
    }
}
