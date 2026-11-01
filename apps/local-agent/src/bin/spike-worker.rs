#[cfg(windows)]
// These fixtures intentionally leave descendants for Job Object cleanup tests.
#[allow(clippy::zombie_processes)]
fn main() {
    use std::{
        io::{Read, Write},
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        thread,
        time::Duration,
    };
    let mode = std::env::args().nth(1).unwrap_or_default();
    if std::env::args().count() != 2 {
        std::process::exit(64);
    }
    let child = |mode: &str| {
        Command::new(std::env::current_exe().unwrap())
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
            .arg(mode)
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .spawn()
    };
    match mode.as_str() {
        "inheritance" => {
            use std::io::BufRead;
            use windows_sys::Win32::Foundation::{GetHandleInformation, HANDLE};
            let mut line = String::new();
            std::io::stdin().lock().read_line(&mut line).unwrap();
            let handles: Vec<usize> = line
                .split_whitespace()
                .map(|h| h.parse().unwrap())
                .collect();
            assert_eq!(handles.len(), 2);
            for handle in handles {
                let mut flags = 0;
                // SAFETY: querying a potentially invalid handle is supported;
                // never close it or perform an operation on an unknown object.
                assert_eq!(
                    unsafe { GetHandleInformation(handle as HANDLE, &mut flags) },
                    0
                );
            }
            assert!(std::env::vars_os().all(|(k, _)| k.eq_ignore_ascii_case("SystemRoot")));
            println!("inheritance_clean");
        }
        "emit" | "fail" => {
            std::io::stdout().write_all(b"out\xff\n").unwrap();
            std::io::stderr().write_all(b"err\n").unwrap();
            std::process::exit(if mode == "fail" { 7 } else { 0 });
        }
        "cooperative" => {
            println!("ready {}", std::process::id());
            std::io::stdout().flush().unwrap();
            let mut b = [0];
            let _ = std::io::stdin().read(&mut b);
        }
        "stubborn" | "leaf" => {
            println!("ready {}", std::process::id());
            std::io::stdout().flush().unwrap();
            loop {
                thread::sleep(Duration::from_secs(1));
            }
        }
        "tree" | "root-exit" | "branch" => {
            println!("ready {}", std::process::id());
            std::io::stdout().flush().unwrap();
            let mut descendant = if mode == "root-exit" {
                Command::new(std::env::current_exe().unwrap())
                    .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
                    .arg("branch")
                    .stdin(Stdio::inherit())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::inherit())
                    .spawn()
                    .unwrap()
            } else {
                child(if mode == "branch" { "leaf" } else { "branch" }).unwrap()
            };
            if mode == "root-exit" {
                use std::io::BufRead;
                let mut reader = std::io::BufReader::new(descendant.stdout.take().unwrap());
                for _ in 0..2 {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    print!("{line}");
                }
                std::io::stdout().flush().unwrap();
                // Wait for explicit supervisor EOF so the observer
                // can retain descendant handles before we exit.
                let _ = std::io::stdin().read(&mut [0]);
                return;
            }
            loop {
                thread::sleep(Duration::from_secs(1));
            }
        }
        "flood" => {
            let t = thread::spawn(|| {
                let _ = std::io::stderr().write_all(&[b'e'; 131072]);
            });
            let _ = std::io::stdout().write_all(&[b'o'; 131072]);
            let _ = t.join();
        }
        "cpu" => {
            let mut n = 1u64;
            loop {
                n = std::hint::black_box(n.wrapping_mul(13).wrapping_add(1));
            }
        }
        "memory" => {
            use windows_sys::Win32::System::Memory::*;
            // SAFETY: anonymous committed allocations; no dereference, release
            // the small successful allocation before probing the job limit.
            unsafe {
                let small = VirtualAlloc(
                    std::ptr::null(),
                    1024 * 1024,
                    MEM_COMMIT | MEM_RESERVE,
                    PAGE_READWRITE,
                );
                assert!(!small.is_null());
                assert_ne!(VirtualFree(small, 0, MEM_RELEASE), 0);
                let p = VirtualAlloc(
                    std::ptr::null(),
                    192 * 1024 * 1024,
                    MEM_COMMIT | MEM_RESERVE,
                    PAGE_READWRITE,
                );
                std::process::exit(if p.is_null() { 23 } else { 24 });
            }
        }
        "process-limit" => {
            let mut children = vec![];
            for _ in 0..3 {
                match child("leaf") {
                    Ok(c) => children.push(c),
                    Err(_) => {
                        println!("process_limit_refused");
                        std::process::exit(25);
                    }
                }
            }
            std::process::exit(26);
        }
        _ => std::process::exit(64),
    }
}
#[cfg(not(windows))]
fn main() {
    std::process::exit(64);
}
