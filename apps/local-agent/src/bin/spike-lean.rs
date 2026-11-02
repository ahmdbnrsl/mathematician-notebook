#[cfg(windows)]
fn main() {
    use notebook_local_agent::{
        lean_spike::{self, Fixture, Status},
        subprocess::Supervisor,
    };
    use std::time::{Duration, Instant};
    let arguments: Vec<_> = std::env::args().skip(1).collect();
    if arguments != ["smoke"] && arguments != ["hold"] {
        std::process::exit(64);
    }
    let mut supervisor = Supervisor::default();
    if arguments == ["hold"] {
        use std::io::Write;
        let run = lean_spike::start(&mut supervisor, Fixture::Hold).unwrap();
        let started = Instant::now();
        loop {
            if let Some(pid) = run.process_id() {
                println!("created {pid}");
                std::io::stdout().flush().unwrap();
                break;
            }
            assert!(started.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(5));
        }
        let _ = run.wait(Duration::from_secs(8));
        return;
    }
    for (fixture, expected) in [
        (Fixture::Identity, Status::IdentityConfirmed),
        (Fixture::Valid, Status::Verified),
        (Fixture::Invalid, Status::Rejected),
        (Fixture::Sorry, Status::IncompleteOrUntrusted),
        (Fixture::Admit, Status::IncompleteOrUntrusted),
        (Fixture::Incomplete, Status::IncompleteOrUntrusted),
        (Fixture::CustomAxiom, Status::IncompleteOrUntrusted),
        (Fixture::MissingImport, Status::Rejected),
        (Fixture::SyntaxError, Status::Rejected),
        (Fixture::Forged, Status::ProtocolError),
        (Fixture::Memory, Status::ResourceLimit),
        (Fixture::Hold, Status::Timeout),
        (Fixture::MissingToolchain, Status::ToolchainError),
    ] {
        let start = Instant::now();
        let run = lean_spike::start(&mut supervisor, fixture).unwrap();
        let result = run
            .wait(Duration::from_secs(10))
            .expect("bounded completion");
        let outcome = result.outcome.as_ref();
        println!(
            "{fixture:?}: status={:?} exit={:?} cleanup={} peak_job_bytes={:?} cpu_ticks={:?} elapsed_ms={}",
            result.status,
            outcome.and_then(|o| o.exit_code),
            outcome.is_some_and(|o| o.cleanup_confirmed && o.pipes_closed),
            outcome.and_then(|o| o.peak_job_memory),
            outcome.and_then(|o| o.user_cpu_ticks),
            start.elapsed().as_millis()
        );
        assert_eq!(result.status, expected, "{result:?}");
    }
    assert!(supervisor.shutdown());
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
