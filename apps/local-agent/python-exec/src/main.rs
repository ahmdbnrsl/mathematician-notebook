#[cfg(windows)]
#[allow(dead_code)] // HOST-02D also models automatic triggers and multi-cell notifications.
#[path = "../../src/execution_admission.rs"]
mod execution_admission;
#[cfg(windows)]
mod manual;
#[cfg(windows)]
mod python_spike;
#[cfg(windows)]
mod review;
#[cfg(windows)]
use execution_admission::binding::sha256;
#[cfg(windows)]
#[allow(dead_code, unused_imports)] // Other closed diagnostic scenarios are never selected here.
#[path = "../../src/subprocess/mod.rs"]
mod subprocess;

#[cfg(windows)]
fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--review")) {
        eprintln!("Usage: sigmath-python-run --review NAME.py");
        std::process::exit(2);
    }
    let Some(name) = args
        .next()
        .and_then(|s| s.into_string().ok())
        .filter(|_| args.next().is_none())
    else {
        eprintln!("Expected one local source name");
        std::process::exit(2);
    };
    let result = manual::execute(&name);
    let ok = result["state"] == "completed";
    // ASCII JSON keeps output data (including terminal controls and bidi) inert.
    let json = result.to_string();
    use std::fmt::Write;
    let mut line = String::with_capacity(json.len());
    for c in json.chars() {
        if c.is_ascii() && !c.is_ascii_control() {
            line.push(c);
        } else {
            for u in c.encode_utf16(&mut [0; 2]) {
                write!(line, "\\u{u:04x}").expect("writing to String");
            }
        }
    }
    println!("{line}");
    if !ok {
        std::process::exit(1)
    }
}
#[cfg(all(windows, test))]
mod tests;
#[cfg(not(windows))]
fn main() {
    eprintln!("Windows x64 required.");
    std::process::exit(2)
}
