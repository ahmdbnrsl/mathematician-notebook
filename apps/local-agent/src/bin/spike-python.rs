#[cfg(windows)]
fn main() {
    use notebook_local_agent::{
        python_spike::{Fixture, result},
        subprocess::{Scenario, Supervisor},
    };
    use std::time::{Duration, Instant};
    assert_eq!(
        std::env::args()
            .collect::<Vec<_>>()
            .get(1)
            .map(String::as_str),
        Some("smoke")
    );
    let mut supervisor = Supervisor::default();
    for fixture in [Fixture::Identity, Fixture::Math] {
        let start = Instant::now();
        let run = supervisor.start(Scenario::Python(fixture)).unwrap();
        let outcome = run.wait(Duration::from_secs(10)).unwrap();
        println!(
            "{fixture:?}: reason={:?} exit={:?} cleanup={} elapsed_ms={} cpu_ticks={:?}",
            outcome.reason,
            outcome.exit_code,
            outcome.cleanup_confirmed,
            start.elapsed().as_millis(),
            outcome.user_cpu_ticks
        );
        assert!(result(&outcome, matches!(fixture, Fixture::Identity)).is_ok());
    }
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
