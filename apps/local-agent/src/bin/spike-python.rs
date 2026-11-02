#[cfg(windows)]
fn main() {
    use notebook_local_agent::{
        python_spike::{Fixture, result},
        subprocess::{Scenario, Supervisor},
    };
    use std::time::{Duration, Instant};
    let arguments: Vec<_> = std::env::args().collect();
    if arguments.len() != 2 || !matches!(arguments[1].as_str(), "smoke" | "hold-tree") {
        std::process::exit(64);
    }
    let mut supervisor = Supervisor::default();
    if arguments[1] == "hold-tree" {
        use std::io::Write;
        let run = supervisor.start(Scenario::Python(Fixture::Tree)).unwrap();
        let start = Instant::now();
        loop {
            let bytes = run.output();
            if bytes.iter().filter(|&&b| b == b'\n').count() == 2 {
                std::io::stdout().write_all(&bytes).unwrap();
                std::io::stdout().flush().unwrap();
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(5));
        }
        let _ = run.wait(Duration::from_secs(8));
        return;
    }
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
