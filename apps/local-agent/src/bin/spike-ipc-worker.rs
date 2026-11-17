// Same codec source, not a second schema. No library public execution interface.
#[cfg(windows)]
#[path = "../runtime_coordinator/codec.rs"]
#[allow(dead_code)]
mod codec;
#[cfg(windows)]
#[path = "../runtime_coordinator/worker.rs"]
mod worker;
#[cfg(windows)]
fn main() {
    if worker::run().is_err() {
        std::process::exit(64);
    }
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
