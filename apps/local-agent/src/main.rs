use notebook_local_agent::Agent;
use std::io::{self, BufRead, Write};

// Diagnostic bootstrap is restricted to inherited Windows pipes: never a
// terminal or regular file. stdout is then IPC, NOT the application's log sink.
#[cfg(windows)]
fn diagnostic_pipes() -> bool {
    use std::os::windows::io::AsRawHandle;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileType(handle: *mut std::ffi::c_void) -> u32;
    }
    // SAFETY: both handles are borrowed live standard-stream handles. This API
    // only inspects their type; it neither takes ownership nor writes to them.
    unsafe {
        GetFileType(io::stdout().as_raw_handle()) == 3
            && GetFileType(io::stdin().as_raw_handle()) == 3
    }
}

#[cfg(not(windows))]
fn diagnostic_pipes() -> bool {
    false
}

#[tokio::main]
async fn main() {
    if run().await.is_err() {
        // Never echo arguments, headers, capability, raw IO errors or bodies.
        eprintln!("agent_failed: check port, arguments, entropy, or diagnostic pipes");
        std::process::exit(1);
    }
}

async fn run() -> io::Result<()> {
    let mut port = 0;
    let mut diagnostic = false;
    let mut arguments = std::env::args().skip(1);
    while let Some(argument) = arguments.next() {
        match argument.as_str() {
            "--port" => {
                port = arguments
                    .next()
                    .and_then(|value| value.parse().ok())
                    .ok_or_else(|| io::Error::other("invalid port"))?
            }
            "--diagnostic-pipe" => diagnostic = true,
            _ => return Err(io::Error::other("unknown argument")),
        }
    }
    if diagnostic && !diagnostic_pipes() {
        return Err(io::Error::other("diagnostic mode requires inherited pipes"));
    }
    let agent = Agent::bind(port).await?;
    let address = agent.address()?;
    let diagnostics = agent.diagnostics();
    let (stop, stopped) = tokio::sync::oneshot::channel();
    if diagnostic {
        // Only the opt-in parent harness receives these in-memory IPC frames.
        // Neither the service nor its supplied harness persists this stream.
        writeln!(io::stdout(), "{}", address.port())?;
        writeln!(io::stdout(), "{}", diagnostics.capability())?;
        io::stdout().flush()?;
        std::thread::spawn(move || {
            for line in io::stdin().lock().lines() {
                match line.as_deref() {
                    Ok("count") => {
                        if writeln!(io::stdout(), "{}", diagnostics.invocations()).is_err()
                            || io::stdout().flush().is_err()
                        {
                            break;
                        }
                    }
                    Ok("stop") | Err(_) => break,
                    _ => {}
                }
            }
            let _ = stop.send(());
        });
    } else {
        eprintln!("diagnostic_service_ready http://{address}");
        tokio::spawn(async move {
            let _ = tokio::signal::ctrl_c().await;
            let _ = stop.send(());
        });
    }
    agent
        .serve(async {
            let _ = stopped.await;
        })
        .await?;
    eprintln!("diagnostic_service_stopped");
    Ok(())
}
