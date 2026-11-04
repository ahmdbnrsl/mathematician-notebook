#[cfg(windows)]
fn main() {
    use notebook_local_agent::{
        lean_spike::{Status, mathlib::proof},
        subprocess::Supervisor,
    };
    use std::time::{Duration, Instant};
    if std::env::args().skip(1).collect::<Vec<_>>() != ["D-03B-PROOF-001"] {
        std::process::exit(64);
    }
    let mut supervisor = Supervisor::default();
    let started = Instant::now();
    let run = proof::start(&mut supervisor).unwrap_or_else(|e| {
        eprintln!("proof refused: {e}");
        std::process::exit(2)
    });
    let result = loop {
        if let Some(r) = run.wait(Duration::from_millis(5)) {
            break r;
        }
        if started.elapsed() > Duration::from_secs(180) {
            run.cancel();
            panic!("outer proof watchdog");
        }
    };
    println!(
        "{result:#?}\ntotal_ms_including_validation={}",
        started.elapsed().as_millis()
    );
    println!(
        "stdout={:?}; stderr={:?}",
        String::from_utf8_lossy(&result.outcome.stdout),
        String::from_utf8_lossy(&result.outcome.stderr)
    );
    assert!(supervisor.shutdown());
    if result.status != Status::Verified {
        std::process::exit(1);
    }
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
