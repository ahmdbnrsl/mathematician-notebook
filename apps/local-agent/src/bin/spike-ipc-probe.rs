#[cfg(windows)]
fn main() {
    if let Err(error) = notebook_local_agent::fixed_ipc_probe() {
        eprintln!("fixed IPC probe refused/failed: {error}");
        std::process::exit(64);
    }
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
