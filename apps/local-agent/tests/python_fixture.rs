#![cfg(all(windows, feature = "python-spike"))]
use notebook_local_agent::{
    python_spike::{Fixture, result},
    subprocess::{Reason, Run, Scenario, Supervisor, diagnostics::ProcessWatch},
};
use std::time::{Duration, Instant};
fn ready(run: &Run, count: usize) -> Vec<ProcessWatch> {
    let start = Instant::now();
    loop {
        if let Some(o) = run.wait(Duration::ZERO) { panic!("worker ended before readiness: {:?}, {:?}, {}", o.reason, o.exit_code, String::from_utf8_lossy(&o.stderr)); }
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
        assert!(
            start.elapsed() < Duration::from_secs(3),
            "Python readiness deadline: {}", String::from_utf8_lossy(&bytes)
        );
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
