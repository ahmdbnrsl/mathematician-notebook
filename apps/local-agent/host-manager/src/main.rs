#![cfg_attr(windows, windows_subsystem = "windows")]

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
