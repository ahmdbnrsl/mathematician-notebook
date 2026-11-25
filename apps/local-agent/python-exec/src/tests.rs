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

#[test]
fn release_path_resolution_separates_checkout_and_rejects_junctions() {
    use crate::{lean_spike, paths};
    let dev_target = paths::agent_dir().join("target");
    let current = std::env::current_exe().unwrap();
    assert_eq!(
        paths::mode_for(&current, Some(&dev_target)),
        paths::RuntimeMode::DeveloperCheckout
    );
    assert_eq!(paths::mode_for(&current, None), paths::RuntimeMode::Release);

    // Relocated directory with spaces outside target/ must resolve to Release mode.
    let temp_root = std::env::temp_dir().join(format!("Sigmath Release Test {}", unique()));
    let relocated_dir = temp_root.join("Sigmath App");
    let local_app = temp_root.join("Local App Data");
    fs::create_dir_all(&relocated_dir).unwrap();
    fs::create_dir_all(&local_app).unwrap();
    let relocated_exe = relocated_dir.join("sigmath-python-host.exe");
    fs::write(&relocated_exe, b"stub").unwrap();
    assert_eq!(
        paths::mode_for(&relocated_exe, Some(&dev_target)),
        paths::RuntimeMode::Release
    );

    // ensure_release_work_parent creates Sigmath\work safely inside LocalAppData with spaces.
    let work = paths::ensure_release_work_parent(&local_app).unwrap();
    assert_eq!(work, local_app.join("Sigmath").join("work"));
    assert!(work.is_dir());

    // Missing or tampered Lean toolchain under release root fails closed.
    let lean_root = local_app.join("Sigmath").join("runtimes").join("lean");
    fs::create_dir_all(&lean_root).unwrap();
    assert!(lean_spike::runtime_at(&lean_root).is_err());
    let fake_tc = lean_root.join(paths::LEAN_TOOLCHAIN_DIR).join("bin");
    fs::create_dir_all(&fake_tc).unwrap();
    fs::write(fake_tc.join("lean.exe"), b"not-a-real-lean-binary").unwrap();
    assert!(lean_spike::runtime_at(&lean_root).is_err());

    // Junction at Sigmath\work must be rejected.
    let decoy = temp_root.join("decoy");
    fs::create_dir_all(&decoy).unwrap();
    fs::remove_dir(&work).unwrap();
    let status = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&work)
        .arg(&decoy)
        .output()
        .unwrap();
    assert!(status.status.success(), "test junction creation failed");
    let rejected = paths::ensure_release_work_parent(&local_app).is_err();
    fs::remove_dir(&work).unwrap();
    assert!(rejected);

    // Junction at Lean toolchain root must be rejected.
    let lean_link_parent = temp_root.join("lean-junction-root");
    fs::create_dir_all(&lean_link_parent).unwrap();
    let lean_link = lean_link_parent.join(paths::LEAN_TOOLCHAIN_DIR);
    let status = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&lean_link)
        .arg(&decoy)
        .output()
        .unwrap();
    assert!(status.status.success(), "lean junction creation failed");
    let lean_rejected = lean_spike::runtime_at(&lean_link_parent).is_err();
    fs::remove_dir(&lean_link).unwrap();
    assert!(lean_rejected);

    fs::remove_dir_all(&temp_root).unwrap();
}

#[test]
fn nested_job_object_supports_child_resource_limits_and_recursive_kill_on_close() {
    use std::{
        mem::{size_of, size_of_val, zeroed},
        os::windows::{
            ffi::OsStrExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
        },
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::System::{JobObjects::*, Threading::*};

    // Reproduce the exact manager-to-host-to-runtime nested Job hierarchy:
    // 1. Parent Job with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE only (no breakaway).
    // 2. Child Job with stricter resource limits (KILL_ON_JOB_CLOSE | ACTIVE_PROCESS |
    //    JOB_MEMORY | JOB_TIME) assigned to a real Windows child process.
    // 3. Verify both Job memberships, limit readback, and recursive kill when parent Job closes.
    unsafe {
        let parent_raw = CreateJobObjectW(null(), null());
        assert!(!parent_raw.is_null());
        let parent_job = OwnedHandle::from_raw_handle(parent_raw);
        let mut parent_limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        parent_limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        assert_ne!(
            SetInformationJobObject(
                parent_job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&parent_limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&parent_limits) as u32,
            ),
            0
        );

        let child_raw = CreateJobObjectW(null(), null());
        assert!(!child_raw.is_null());
        let child_job = OwnedHandle::from_raw_handle(child_raw);
        let mut child_limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        child_limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_JOB_MEMORY
            | JOB_OBJECT_LIMIT_JOB_TIME;
        child_limits.BasicLimitInformation.ActiveProcessLimit = 3;
        child_limits.BasicLimitInformation.PerJobUserTimeLimit = 20_000_000;
        child_limits.JobMemoryLimit = 128 * 1024 * 1024;
        assert_ne!(
            SetInformationJobObject(
                child_job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&child_limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&child_limits) as u32,
            ),
            0
        );

        // Assign a suspended benign Windows executable to BOTH parent_job and child_job
        // via PROC_THREAD_ATTRIBUTE_JOB_LIST (Windows nested Job hierarchy without breakaway).
        let mut bytes = 0usize;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut bytes);
        assert!(bytes > 0);
        let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        assert_ne!(
            InitializeProcThreadAttributeList(storage.as_mut_ptr().cast(), 1, 0, &mut bytes),
            0
        );
        let jobs = [parent_job.as_raw_handle(), child_job.as_raw_handle()];
        assert_ne!(
            UpdateProcThreadAttribute(
                storage.as_mut_ptr().cast(),
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                jobs.as_ptr().cast(),
                size_of_val(&jobs),
                null_mut(),
                null(),
            ),
            0
        );

        let mut startup: STARTUPINFOEXW = zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.lpAttributeList = storage.as_mut_ptr().cast();
        let sys_root = std::env::var("SystemRoot").unwrap();
        let exe = format!("{sys_root}\\System32\\cmd.exe");
        let app: Vec<u16> = std::ffi::OsStr::new(&exe)
            .encode_wide()
            .chain(Some(0))
            .collect();
        let mut cmd: Vec<u16> = std::ffi::OsStr::new("cmd.exe /c exit 0")
            .encode_wide()
            .chain(Some(0))
            .collect();
        let mut pi: PROCESS_INFORMATION = zeroed();
        let created = CreateProcessW(
            app.as_ptr(),
            cmd.as_mut_ptr(),
            null(),
            null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW,
            null(),
            null(),
            &startup.StartupInfo,
            &mut pi,
        );
        DeleteProcThreadAttributeList(storage.as_mut_ptr().cast());
        assert_ne!(created, 0, "nested job CreateProcessW failed");
        let process = OwnedHandle::from_raw_handle(pi.hProcess);
        let _thread = OwnedHandle::from_raw_handle(pi.hThread);

        let mut in_parent = 0;
        let mut in_child = 0;
        assert_ne!(
            IsProcessInJob(
                process.as_raw_handle(),
                parent_job.as_raw_handle(),
                &mut in_parent
            ),
            0
        );
        assert_ne!(
            IsProcessInJob(
                process.as_raw_handle(),
                child_job.as_raw_handle(),
                &mut in_child
            ),
            0
        );
        assert_ne!(in_parent, 0);
        assert_ne!(in_child, 0);

        // Verify child Job readback preserved every resource limit.
        let mut actual: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        assert_ne!(
            QueryInformationJobObject(
                child_job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&mut actual as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&actual) as u32,
                null_mut(),
            ),
            0
        );
        assert_eq!(actual.JobMemoryLimit, 128 * 1024 * 1024);
        assert_eq!(actual.BasicLimitInformation.ActiveProcessLimit, 3);
        assert_eq!(actual.BasicLimitInformation.PerJobUserTimeLimit, 20_000_000);

        // Closing parent_job (while child_job is STILL open!) must terminate the process.
        drop(parent_job);
        assert_eq!(
            WaitForSingleObject(process.as_raw_handle(), 3000),
            WAIT_OBJECT_0
        );
        drop(child_job);
    }
}
