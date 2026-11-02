#[cfg(windows)]
fn main() {
    use notebook_local_agent::subprocess::diagnostics::enclosing_job;
    use notebook_local_agent::subprocess::*;
    use std::{io::Write, time::Duration};
    let mode = std::env::args().nth(1).unwrap_or_default();
    if std::env::args().count() != 2 {
        std::process::exit(64);
    }
    let mut supervisor = Supervisor::default();
    if mode == "inheritance" {
        let run = supervisor.start(Scenario::Inheritance).unwrap();
        let result = run.wait(Duration::from_secs(8)).unwrap();
        assert!(result.cleanup_confirmed);
        assert_eq!(
            result.exit_code,
            Some(0),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_eq!(result.stdout, b"inheritance_clean\n");
        return;
    }
    if mode == "hold-suspended" {
        let run = supervisor.start(Scenario::HoldSuspended).unwrap();
        let _ = run.wait(Duration::from_secs(10));
        std::process::exit(65);
    }
    if mode == "enclosed" || mode == "incompatible" {
        let _enclosing = enclosing_job(mode == "incompatible").unwrap();
        let run = supervisor.start(Scenario::Emit).unwrap();
        let result = run.wait(Duration::from_secs(5)).unwrap();
        if mode == "incompatible" {
            assert_eq!(result.reason, Reason::SpawnFailed);
            assert!(result.exit_code.is_none());
            assert!(result.stdout.is_empty() && result.stderr.is_empty());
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
        Scenario::Inheritance,
    ] {
        let run = supervisor.start(scenario).unwrap();
        if matches!(scenario, Scenario::RootExit) {
            let start = std::time::Instant::now();
            while run.output().iter().filter(|&&b| b == b'\n').count() != 3 {
                assert!(start.elapsed() < Duration::from_secs(3));
                std::thread::sleep(Duration::from_millis(5));
            }
            run.finish_input();
        }
        let result = run.wait(Duration::from_secs(20)).unwrap();
        assert!(result.cleanup_confirmed);
        let expected = match scenario {
            Scenario::Fail => Some(7),
            Scenario::Memory => Some(23),
            Scenario::ProcessLimit => Some(25),
            Scenario::Flood | Scenario::Cpu => None,
            _ => Some(0),
        };
        assert_eq!(
            result.reason,
            if matches!(scenario, Scenario::Flood) {
                Reason::OutputLimit
            } else {
                Reason::Exited
            }
        );
        if let Some(expected) = expected {
            assert_eq!(result.exit_code, Some(expected));
        }
        if matches!(scenario, Scenario::Cpu) {
            assert_ne!(result.exit_code, Some(0));
        }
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
