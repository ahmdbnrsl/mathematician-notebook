use notebook_local_agent::Agent;
use std::io::{self, BufRead, Write};
#[cfg(all(windows, feature = "notebook-host"))]
mod lifecycle_lock;
#[cfg(all(windows, feature = "notebook-host"))]
mod managed_host;
#[cfg(all(windows, feature = "notebook-host"))]
mod manager_protocol;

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
    #[cfg(all(windows, feature = "notebook-host"))]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--notebook-host")) {
        let events = managed_host::Events::parse(std::env::args().skip(2))?;
        return run_notebook(events).await;
    }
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

#[cfg(all(windows, feature = "notebook-host"))]
async fn run_notebook(mut events: Option<managed_host::Events>) -> io::Result<()> {
    use std::io::{IsTerminal, Read};
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        if events.is_some() {
            std::process::exit(manager_protocol::CONSOLE_ERROR as i32);
        }
        return Err(io::Error::other("interactive console required"));
    }
    let app_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .ok_or_else(|| io::Error::other("host application directory unavailable"))?;
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .ok_or_else(|| io::Error::other("LOCALAPPDATA unavailable for lifecycle locking"))?;
    let _lifecycle =
        match lifecycle_lock::LifecycleGuard::for_active_host(&app_dir, &local_app_data) {
            Ok(guard) => guard,
            Err(err) => {
                if events.is_some() {
                    std::process::exit(manager_protocol::LOCK_BUSY_ERROR as i32);
                }
                eprintln!("notebook_host_busy: {err}");
                return Err(io::Error::other("lifecycle lock busy"));
            }
        };
    let agent = Agent::bind_notebook().await.inspect_err(|err| {
        if events.is_some() {
            match err.kind() {
                io::ErrorKind::InvalidData => {
                    std::process::exit(manager_protocol::BUNDLE_ERROR as i32)
                }
                // With SO_EXCLUSIVEADDRUSE Winsock can return either WSAEACCES or WSAEADDRINUSE.
                _ if matches!(err.raw_os_error(), Some(10013 | 10048)) => {
                    std::process::exit(manager_protocol::PORT_ERROR as i32)
                }
                _ => {}
            }
        }
    })?;
    let host = agent
        .notebook_host()
        .ok_or_else(|| io::Error::other("host unavailable"))?;
    let (stop, stopped) = tokio::sync::oneshot::channel();
    let mut channel = events
        .as_mut()
        .and_then(|e| e.pipes.take())
        .map(|(input, output)| host.native_channel(input, output))
        .transpose()?;
    eprintln!("notebook_host_ready http://127.0.0.1:5173");
    if host.python_review_enabled() {
        eprintln!(
            "Experimental Python and Lean host. Compare the browser origin/code, then approve <code> or deny <code>. Every source check or run requires separate Windows review. revoke and stop are also available."
        );
    } else {
        eprintln!(
            "Trusted local machine prototype. Compare browser origin/code, then approve <code> or deny <code>. revoke and stop are also available. No mathematical runtime readiness."
        );
    }
    std::thread::spawn(move || {
        let mut line = Vec::new();
        let mut overflow = false;
        for byte in io::stdin().lock().bytes() {
            let Ok(byte) = byte else {
                break;
            };
            if byte == b'\n' {
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                if !overflow {
                    if let Ok(command) = std::str::from_utf8(&line) {
                        if command == "stop" {
                            break;
                        }
                        eprintln!(
                            "{}",
                            if host.command(command) {
                                "console_command_accepted"
                            } else {
                                "console_command_rejected"
                            }
                        );
                    }
                } else {
                    eprintln!("console_command_rejected");
                }
                line.clear();
                overflow = false;
            } else if line.len() < 128 {
                line.push(byte);
            } else {
                overflow = true;
            }
        }
        let _ = stop.send(());
    });
    if let Some(ref events) = events {
        events.ready()?;
    }
    let mut channel_failed = false;
    let disconnected = async {
        match channel.as_mut() {
            Some(rx) => {
                let _ = rx.await;
            }
            None => std::future::pending().await,
        }
    };
    agent
        .serve(async {
            tokio::select! {
                _ = stopped => {},
                _ = tokio::signal::ctrl_c() => {},
                _ = managed_host::stop(events.as_ref()) => {},
                _ = disconnected => { channel_failed=true; }
            }
        })
        .await?;
    if channel_failed {
        return Err(io::Error::other("managed consent disconnected"));
    }
    eprintln!("notebook_host_stopped");
    Ok(())
}
