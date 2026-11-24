use super::{manual, python_spike as adapter, sha256};
use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    System::Threading::{GetCurrentProcess, GetCurrentThreadId, GetProcessHandleCount},
    UI::WindowsAndMessaging::*,
};

fn unique() -> String {
    let mut n = [0; 16];
    getrandom::fill(&mut n).unwrap();
    adapter::hex(&n)
}
#[test]
fn only_bounded_local_source_names_and_utf8_are_accepted() {
    for s in [
        "../x.py",
        "con.py",
        "LPT1.py",
        "a.py:alternate",
        "C:\\abc.py",
        "--run",
        "a b.py",
        &"x".repeat(65),
    ] {
        assert!(adapter::valid_name(s).is_err())
    }
    fs::create_dir_all(adapter::inputs()).unwrap();
    let name = format!("qa-{}.py", unique());
    let path = adapter::inputs().join(&name);
    let mut f = fs::File::create_new(&path).unwrap();
    f.write_all(&[255]).unwrap();
    drop(f);
    assert!(adapter::source(&name).is_err());
    fs::write(&path, vec![b'a'; adapter::MAX_SOURCE + 1]).unwrap();
    assert!(adapter::source(&name).is_err());
    fs::write(&path, vec![b'a'; adapter::MAX_SOURCE]).unwrap();
    let (locked, bytes) = adapter::source(&name).unwrap();
    assert_eq!(bytes.len(), adapter::MAX_SOURCE);
    assert!(fs::OpenOptions::new().write(true).open(&path).is_err());
    drop(locked);
    fs::remove_file(path).unwrap();
}
#[test]
fn missing_or_mismatched_installation_never_returns_a_launchable_runtime() {
    let root = adapter::agent_dir().join("target").join(unique());
    assert!(matches!(adapter::installation(&root),Err(e) if e.kind()==io::ErrorKind::NotFound));
    let dir = root.join("cpython-3.13.18-windows-x86_64-none");
    fs::create_dir_all(&dir).unwrap();
    let build = dir.join("BUILD");
    fs::write(&build, b"incorrect").unwrap();
    assert!(matches!(adapter::installation(&root),Err(e) if e.kind()==io::ErrorKind::InvalidData));
    fs::write(&build, b"20261026").unwrap();
    let image = dir.join("python.exe");
    fs::write(&image, b"wrong image").unwrap();
    assert!(matches!(adapter::installation(&root),Err(e) if e.kind()==io::ErrorKind::InvalidData));
    fs::remove_file(image).unwrap();
    fs::remove_file(build).unwrap();
    fs::remove_dir(dir).unwrap();
    fs::remove_dir(root).unwrap();
}
fn handles() -> u32 {
    let mut count = 0;
    assert_ne!(
        unsafe { GetProcessHandleCount(GetCurrentProcess(), &mut count) },
        0
    );
    count
}
struct Match {
    name: String,
    sha: String,
    clicked: bool,
}
unsafe extern "system" fn click_owned(window: HWND, context: LPARAM) -> i32 {
    // EnumThreadWindows selects only this test's own GUI thread. Match the
    // fresh basename and hash before clicking. Never approve another window.
    let probe = unsafe { &mut *(context as *mut Match) };
    let mut text = [0u16; 1024];
    let n = unsafe { GetDlgItemTextW(window, 201, text.as_mut_ptr(), 1024) };
    let label = String::from_utf16_lossy(&text[..n as usize]);
    if label.starts_with(&probe.name) && label.contains(&probe.sha) {
        let run = unsafe { GetDlgItem(window, 101) };
        if !run.is_null() {
            probe.clicked = unsafe { PostMessageW(run, BM_CLICK, 0, 0) } != 0;
        }
    }
    i32::from(!probe.clicked)
}
fn repeated(name: &str, sha: &str) {
    let thread_id = unsafe { GetCurrentThreadId() };
    let mut m = Match {
        name: name.into(),
        sha: sha.into(),
        clicked: false,
    };
    let click = thread::spawn(move || {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(8) {
            unsafe {
                EnumThreadWindows(
                    thread_id,
                    Some(click_owned),
                    (&mut m as *mut Match) as isize,
                );
            }
            if m.clicked {
                return;
            }
            thread::sleep(Duration::from_millis(15));
        }
        unsafe {
            PostThreadMessageW(thread_id, WM_QUIT, 0, 0);
        }
        panic!("owned review was unavailable")
    });
    let r = manual::execute(name);
    click.join().unwrap();
    assert_eq!(r["state"], "completed");
    assert_eq!(r["cleanup_confirmed"], true);
    assert_eq!(r["stdout"]["data"].as_str().unwrap().trim_end(), "30");
}
#[test]
fn repeated_native_approvals_release_process_and_pipe_handles() {
    const SOURCE: &[u8] = b"print(10 + 20)";
    let name = format!("qa-{}.py", unique());
    fs::create_dir_all(adapter::inputs()).unwrap();
    let path: PathBuf = adapter::inputs().join(&name);
    fs::File::create_new(&path)
        .unwrap()
        .write_all(SOURCE)
        .unwrap();
    let sha = adapter::hex(&sha256::digest(SOURCE).unwrap());
    repeated(&name, &sha);
    let before = handles();
    for _ in 0..6 {
        repeated(&name, &sha);
    }
    let after = handles();
    println!("stopped CLI-process handles before={before} after={after} (six more approved runs)");
    fs::remove_file(path).unwrap();
    assert!(after <= before + 1);
}
