#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod consent;
#[cfg(windows)]
#[path = "../../src/notebook_host/consent_wire.rs"]
mod consent_wire;
#[cfg(windows)]
#[path = "../../src/lifecycle_lock.rs"]
mod lifecycle_lock;
#[cfg(windows)]
mod process;
#[cfg(any(windows, test))]
mod service;
#[cfg(windows)]
mod window;

#[cfg(windows)]
fn main() {
    window::run();
}
#[cfg(not(windows))]
fn main() {
    eprintln!("Sigmath Host Manager requires Windows.");
}
