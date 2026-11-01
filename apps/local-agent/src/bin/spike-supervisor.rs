#[cfg(windows)]
fn main() {
    use notebook_local_agent::subprocess::*;
    use std::{io::Write, time::Duration};
    let mode = std::env::args().nth(1).unwrap_or_default();
    let mut supervisor = Supervisor::default();
    if mode == "enclosed" || mode == "incompatible" {
        let _enclosing = enclosing_job(mode == "incompatible").unwrap();
        let run = supervisor.start(Scenario::Emit).unwrap();
        let result = run.wait(Duration::from_secs(5)).unwrap();
        if mode == "incompatible" {
            assert_eq!(result.reason, Reason::SpawnFailed);
        } else {
            assert_eq!(result.exit_code, Some(0));
            assert!(result.cleanup_confirmed);
        }
        return;
    }
    if mode == "hold-tree" {
        let run = supervisor.start(Scenario::Tree).unwrap();
        let start = std::time::Instant::now();
        loop {
            let bytes = run.output();
            if bytes.iter().filter(|&&b| b == b'\n').count() == 3 {
                std::io::stdout().write_all(&bytes).unwrap();
                std::io::stdout().flush().unwrap();
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(5));
        }
        loop {
            std::thread::sleep(Duration::from_secs(1));
        }
    }
    if mode != "smoke" {
        std::process::exit(64);
    }
    for scenario in [
        Scenario::Emit,
        Scenario::Fail,
        Scenario::Flood,
        Scenario::RootExit,
        Scenario::Memory,
        Scenario::ProcessLimit,
        Scenario::Cpu,
    ] {
        let run = supervisor.start(scenario).unwrap();
        let result = run.wait(Duration::from_secs(20)).unwrap();
        assert!(result.cleanup_confirmed);
        println!(
            "{scenario:?}: {:?}, exit {:?}, cleanup confirmed",
            result.reason, result.exit_code
        );
    }
    assert!(supervisor.shutdown());
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
