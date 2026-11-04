#[cfg(windows)]
fn main() {
    use notebook_local_agent::{lean_spike::mathlib, subprocess::Supervisor};
    use std::time::{Duration, Instant};
    let arguments: Vec<_> = std::env::args().skip(1).collect();
    let probe = cfg!(feature = "mathlib-memory-probe") && arguments == ["probe-512"];
    let large_probe = cfg!(feature = "mathlib-memory-probe") && arguments == ["probe-5120"];
    let wall_probe = cfg!(feature = "mathlib-memory-probe") && arguments == ["probe-5120-60s"];
    let cpu_probe = cfg!(feature = "mathlib-memory-probe") && arguments == ["D-03B-CPU-001"];
    if !arguments.is_empty() && !probe && !large_probe && !wall_probe && !cpu_probe {
        std::process::exit(64);
    }
    let preflight = Instant::now();
    if let Err(error) = mathlib::preflight() {
        eprintln!("preflight failed: {error}");
        std::process::exit(2);
    }
    println!(
        "preflight passed; elapsed_ms={}",
        preflight.elapsed().as_millis()
    );
    let mut supervisor = Supervisor::default();
    let started = Instant::now();
    let run = if cpu_probe {
        #[cfg(feature = "mathlib-memory-probe")]
        {
            mathlib::start_cpu_probe(&mut supervisor).unwrap_or_else(|error| {
                eprintln!("approved diagnostic refused: {error}");
                std::process::exit(2)
            })
        }
        #[cfg(not(feature = "mathlib-memory-probe"))]
        {
            unreachable!()
        }
    } else if wall_probe {
        #[cfg(feature = "mathlib-memory-probe")]
        {
            mathlib::start_wall_probe(&mut supervisor).unwrap()
        }
        #[cfg(not(feature = "mathlib-memory-probe"))]
        {
            unreachable!()
        }
    } else if large_probe {
        #[cfg(feature = "mathlib-memory-probe")]
        {
            mathlib::start_large_memory_probe(&mut supervisor).unwrap()
        }
        #[cfg(not(feature = "mathlib-memory-probe"))]
        {
            unreachable!()
        }
    } else if probe {
        #[cfg(feature = "mathlib-memory-probe")]
        {
            mathlib::start_memory_probe(&mut supervisor).unwrap()
        }
        #[cfg(not(feature = "mathlib-memory-probe"))]
        {
            unreachable!()
        }
    } else {
        mathlib::start(&mut supervisor).unwrap()
    };
    println!(
        "configured_memory_bytes={}; cpu_ticks={}; wall_ms={}; processes=3; output_bytes_per_stream=65536",
        if large_probe || wall_probe || cpu_probe {
            5_368_709_120u64
        } else if probe {
            512 * 1024 * 1024u64
        } else {
            128 * 1024 * 1024
        },
        if cpu_probe { 300_000_000 } else { 20_000_000 },
        if wall_probe || cpu_probe { 60000 } else { 5000 }
    );
    let mut created = None;
    let result = loop {
        if created.is_none() && run.process_id().is_some() {
            created = Some(Instant::now());
        }
        if let Some(result) = run.wait(Duration::from_millis(5)) {
            break result;
        }
        // Outer diagnostic wait includes artifact revalidation and cleanup; it
        // does not replace the supervisor's execution-only deadline.
        if started.elapsed() > Duration::from_secs(if wall_probe || cpu_probe { 180 } else { 60 }) {
            run.cancel();
            panic!("bounded adapter deadline");
        }
    };
    println!("{result:#?}");
    println!(
        "wall_ms_from_creation_observed={:?}; total_ms_including_revalidation={}",
        created.map(|t| t.elapsed().as_millis()),
        started.elapsed().as_millis()
    );
    println!(
        "stdout={:?}; stderr={:?}",
        String::from_utf8_lossy(&result.outcome.stdout),
        String::from_utf8_lossy(&result.outcome.stderr)
    );
    assert!(supervisor.shutdown());
    if result.status != mathlib::Status::Imported {
        std::process::exit(1);
    }
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
