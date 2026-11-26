use crate::{
    download::{DownloadError, DownloadSpec, download_pinned_archive, parse_and_validate_url},
    extract::{
        ArchiveFormat, ExtractError, ExtractionLimits, extract_verified_archive,
        validate_entry_path,
    },
    fs_safety::{ProvisionMutex, check_path_length_budget, random_hex, sha256_bytes},
    manifest::{
        ProvisioningPhase, RUNTIME_MARKER_FILE, RuntimeKind, load_provisioning_manifest,
        verify_installed_app_bundle,
    },
    transaction::{
        ProvisionOptions, TestDownloadOverride, inspect_runtime, provision_runtime,
        uninstall_managed_runtime,
    },
};
use flate2::{Compression, write::GzEncoder};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::PathBuf,
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};
use tar::{Builder, EntryType, Header};

fn make_temp_dir(label: &str) -> PathBuf {
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap_or_else(|_| std::env::temp_dir());
    let clean_base = PathBuf::from(
        base.to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&base.to_string_lossy()),
    );
    let dir = clean_base.join(format!("sp-{label}-{}", random_hex(3).unwrap()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn make_tar_gz(entries: &[(&str, EntryType, &[u8], Option<&str>)]) -> Vec<u8> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    {
        let mut builder = Builder::new(&mut enc);
        for &(path, kind, data, link_target) in entries {
            let mut header = Header::new_gnu();
            header.set_entry_type(kind);
            header.set_size(if kind == EntryType::Regular {
                data.len() as u64
            } else {
                0
            });
            header.set_mode(0o644);
            if let Some(target) = link_target {
                builder.append_link(&mut header, path, target).unwrap();
            } else {
                let raw_path = path.as_bytes();
                let mut padded = [0u8; 100];
                let n = raw_path.len().min(100);
                padded[..n].copy_from_slice(&raw_path[..n]);
                header.as_gnu_mut().unwrap().name = padded;
                header.set_cksum();
                if kind == EntryType::Regular {
                    builder.append(&header, data).unwrap();
                } else {
                    builder.append(&header, std::io::empty()).unwrap();
                }
            }
        }
        builder.finish().unwrap();
    }
    enc.finish().unwrap()
}

fn start_single_http_server(
    body: Vec<u8>,
    chunk_delay_ms: u64,
    redirect_to: Option<String>,
) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut stream = loop {
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if std::time::Instant::now() >= deadline {
                        return;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                Err(_) => return,
            }
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
        let mut req_buf = [0u8; 2048];
        let _ = stream.read(&mut req_buf);
        if let Some(loc) = redirect_to {
            let resp = format!(
                "HTTP/1.1 302 Found\r\nLocation: {loc}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(resp.as_bytes());
            return;
        }
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n",
            body.len()
        );
        if stream.write_all(header.as_bytes()).is_err() {
            return;
        }
        for chunk in body.chunks(8192) {
            if stream.write_all(chunk).is_err() {
                return;
            }
            let _ = stream.flush();
            if chunk_delay_ms > 0 {
                thread::sleep(Duration::from_millis(chunk_delay_ms));
            }
        }
    });
    (
        format!("http://127.0.0.1:{}/archive.tar.gz", addr.port()),
        handle,
    )
}

#[test]
fn embedded_manifest_matches_pinned_python_and_lean_identities() {
    let m = load_provisioning_manifest().expect("embedded provisioning manifest must load");
    assert_eq!(m.version, 1);
    assert_eq!(m.python.version, "3.13.18");
    assert_eq!(m.python.build_or_commit, "20261026");
    assert_eq!(m.python.archive_bytes, 22_023_022);
    assert_eq!(
        m.python.archive_sha256,
        "7369f7a35f261222a6ac8b3a87c1c88eeebee8af945d85346202591a64038dd3"
    );
    assert_eq!(m.lean.version, "4.35.0");
    assert_eq!(
        m.lean.build_or_commit,
        "eb6cafb7290e8bd5f2937522d8d804f58f02bafc"
    );
    assert_eq!(m.lean.archive_bytes, 622_724_192);
    assert_eq!(
        m.lean.archive_sha256,
        "893fde3f52b48c647e3edcf33844cbb61f8ef70fcd88e0536bfc83f29844081e"
    );
}

#[test]
fn url_policy_enforces_pinned_https_and_rejects_untrusted_hosts_and_downgrades() {
    let allowed = [
        "releases.astral.sh",
        "github.com",
        "release-assets.githubusercontent.com",
    ];
    assert!(
        parse_and_validate_url(
            "https://github.com/leanprover/lean4/releases/download/v4.35.0/a.tar.zst",
            &allowed,
            false
        )
        .is_ok()
    );
    // Reject HTTP in production
    assert!(matches!(
        parse_and_validate_url("http://github.com/a.tar.zst", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
    // Reject arbitrary mirror host
    assert!(matches!(
        parse_and_validate_url("https://evil.example.com/a.tar.zst", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
    // Reject userinfo spoof
    assert!(matches!(
        parse_and_validate_url(
            "https://github.com@evil.example.com/a.tar.zst",
            &allowed,
            false
        ),
        Err(DownloadError::Policy(_))
    ));
    // Reject non-443 HTTPS port
    assert!(matches!(
        parse_and_validate_url("https://github.com:8443/a.tar.zst", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
    // Reject fragment
    assert!(matches!(
        parse_and_validate_url("https://github.com/a.tar.zst#frag", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
}

#[test]
fn archive_path_validator_and_extractor_reject_unsafe_entries_links_duplicates_and_bombs() {
    // Path validation rejections
    for bad in [
        "/python/a.txt",
        "\\python\\a.txt",
        "python\\a.txt",
        "../python/a.txt",
        "python/../escape.txt",
        "python/./dot.txt",
        "python/dir//empty.txt",
        "python/C:/drive.txt",
        "python/file.txt:ads",
        "python/CON.txt",
        "python/sub/NUL",
        "python/COM1.dll",
        "python/trailing. ",
        "python/trailing.",
        "other-prefix/a.txt",
    ] {
        assert!(
            validate_entry_path(bad.as_bytes(), "python").is_err(),
            "expected unsafe path '{bad}' to be rejected"
        );
    }
    assert!(validate_entry_path(b"python/", "python").unwrap().is_none());
    assert_eq!(
        validate_entry_path(b"python/Lib/os.py", "python")
            .unwrap()
            .unwrap()
            .1,
        "lib/os.py"
    );

    let tmp = make_temp_dir("extract-neg");
    let limits = ExtractionLimits {
        strip_prefix: "python".into(),
        max_entries: 16,
        max_expanded_bytes: 1024,
        max_single_file_bytes: 512,
    };
    let cancel = AtomicBool::new(false);

    // 1. Symlink rejected
    let sym_tar = make_tar_gz(&[(
        "python/badlink",
        EntryType::Symlink,
        b"",
        Some("C:\\Windows"),
    )]);
    let sym_path = tmp.join("sym.tar.gz");
    fs::write(&sym_path, &sym_tar).unwrap();
    let res = extract_verified_archive(
        &sym_path,
        ArchiveFormat::TarGz,
        &tmp.join("out1"),
        &limits,
        &cancel,
        |_, _| {},
    );
    assert!(matches!(res, Err(ExtractError::UnsafeEntry(_))));

    // 2. Hardlink rejected
    let hlink_tar = make_tar_gz(&[(
        "python/hardlink",
        EntryType::Link,
        b"",
        Some("python/a.txt"),
    )]);
    let hlink_path = tmp.join("hlink.tar.gz");
    fs::write(&hlink_path, &hlink_tar).unwrap();
    let res = extract_verified_archive(
        &hlink_path,
        ArchiveFormat::TarGz,
        &tmp.join("out2"),
        &limits,
        &cancel,
        |_, _| {},
    );
    assert!(matches!(res, Err(ExtractError::UnsafeEntry(_))));

    // 3. Case-insensitive duplicate path rejected
    let dup_tar = make_tar_gz(&[
        ("python/Lib/Foo.py", EntryType::Regular, b"one", None),
        ("python/lib/foo.py", EntryType::Regular, b"two", None),
    ]);
    let dup_path = tmp.join("dup.tar.gz");
    fs::write(&dup_path, &dup_tar).unwrap();
    let res = extract_verified_archive(
        &dup_path,
        ArchiveFormat::TarGz,
        &tmp.join("out3"),
        &limits,
        &cancel,
        |_, _| {},
    );
    assert!(matches!(res, Err(ExtractError::UnsafeEntry(_))));

    // 4. Expanded size limit exceeded (decompression bomb guard)
    let big_data = vec![b'A'; 600];
    let big_tar = make_tar_gz(&[
        ("python/a.bin", EntryType::Regular, &big_data[..400], None),
        ("python/b.bin", EntryType::Regular, &big_data[..400], None),
        ("python/c.bin", EntryType::Regular, &big_data[..400], None),
    ]);
    let big_path = tmp.join("big.tar.gz");
    fs::write(&big_path, &big_tar).unwrap();
    let res = extract_verified_archive(
        &big_path,
        ArchiveFormat::TarGz,
        &tmp.join("out4"),
        &limits,
        &cancel,
        |_, _| {},
    );
    assert!(matches!(res, Err(ExtractError::LimitExceeded(_))));

    // 5. Path traversal entry inside TAR rejected
    let trav_tar = make_tar_gz(&[("python/../escape.txt", EntryType::Regular, b"x", None)]);
    let trav_path = tmp.join("trav.tar.gz");
    fs::write(&trav_path, &trav_tar).unwrap();
    let res = extract_verified_archive(
        &trav_path,
        ArchiveFormat::TarGz,
        &tmp.join("out5"),
        &limits,
        &cancel,
        |_, _| {},
    );
    assert!(matches!(res, Err(ExtractError::UnsafeEntry(_))));

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn winhttp_download_verifies_hash_rejects_corruption_and_supports_midstream_cancel() {
    let tmp = make_temp_dir("dl-tests");

    // 1. Successful verified download + progress callback
    let payload = vec![0x5Au8; 64 * 1024];
    let good_hash = sha256_bytes(&payload).unwrap();
    let (url, h) = start_single_http_server(payload.clone(), 0, None);
    let dest = tmp.join("good.bin");
    let cancel = AtomicBool::new(false);
    let mut progress_calls = 0usize;
    let res = download_pinned_archive(
        &DownloadSpec {
            url: &url,
            allowed_hosts: &[],
            expected_bytes: payload.len() as u64,
            expected_sha256: &good_hash,
            allow_loopback_http: true,
        },
        &dest,
        &cancel,
        |_, _| progress_calls += 1,
    );
    h.join().unwrap();
    let info = res.expect("valid download should succeed");
    assert_eq!(info.bytes, payload.len() as u64);
    assert_eq!(info.sha256, good_hash);
    assert!(progress_calls >= 2);
    assert!(dest.exists());

    // 2. Corrupted download hash mismatch deletes partial file
    let (url_bad, h_bad) = start_single_http_server(payload.clone(), 0, None);
    let bad_dest = tmp.join("bad.bin");
    let res_bad = download_pinned_archive(
        &DownloadSpec {
            url: &url_bad,
            allowed_hosts: &[],
            expected_bytes: payload.len() as u64,
            expected_sha256: &"0".repeat(64),
            allow_loopback_http: true,
        },
        &bad_dest,
        &cancel,
        |_, _| {},
    );
    h_bad.join().unwrap();
    assert!(matches!(res_bad, Err(DownloadError::HashMismatch { .. })));
    assert!(
        !bad_dest.exists(),
        "corrupted download file must be removed"
    );

    // 3. Mid-stream cancel deletes partial file cleanly
    let slow_payload = vec![0x42u8; 256 * 1024];
    let slow_hash = sha256_bytes(&slow_payload).unwrap();
    let (url_cancel, h_cancel) = start_single_http_server(slow_payload.clone(), 15, None);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_dest = tmp.join("cancelled.bin");
    let res_cancel = download_pinned_archive(
        &DownloadSpec {
            url: &url_cancel,
            allowed_hosts: &[],
            expected_bytes: slow_payload.len() as u64,
            expected_sha256: &slow_hash,
            allow_loopback_http: true,
        },
        &cancel_dest,
        &cancel_flag,
        |done, _| {
            if done >= 8192 {
                cancel_flag.store(true, Ordering::Relaxed);
            }
        },
    );
    let _ = h_cancel.join();
    assert!(matches!(res_cancel, Err(DownloadError::Cancelled)));
    assert!(
        !cancel_dest.exists(),
        "cancelled download file must be removed"
    );

    // 4. Redirect to untrusted host rejected
    let (url_redir, h_redir) = start_single_http_server(
        Vec::new(),
        0,
        Some("https://evil.example.com/payload.tar.gz".into()),
    );
    let redir_dest = tmp.join("redir.bin");
    let res_redir = download_pinned_archive(
        &DownloadSpec {
            url: &url_redir,
            allowed_hosts: &["github.com"],
            expected_bytes: 16,
            expected_sha256: &"0".repeat(64),
            allow_loopback_http: true,
        },
        &redir_dest,
        &AtomicBool::new(false),
        |_, _| {},
    );
    h_redir.join().unwrap();
    assert!(matches!(res_redir, Err(DownloadError::Policy(_))));

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn lean_path_length_preflight_fails_before_download_and_concurrency_mutex_blocks_overlap() {
    let long_base = PathBuf::from(format!(
        "C:\\{}\\Sigmath\\runtimes\\lean\\leanprover--lean4---v4.35.0",
        "a".repeat(130)
    ));
    let err = check_path_length_budget(&long_base, 96, "Lean 4.35.0").unwrap_err();
    assert!(err.contains("too long"));
    assert!(err.contains("248"));

    let short_base = PathBuf::from(
        "C:\\Users\\Alice\\AppData\\Local\\Sigmath\\runtimes\\lean\\leanprover--lean4---v4.35.0",
    );
    assert!(check_path_length_budget(&short_base, 96, "Lean 4.35.0").is_ok());

    let tmp = make_temp_dir("mutex");
    let _first = ProvisionMutex::acquire(&tmp).expect("first lock acquire");
    let second = ProvisionMutex::acquire(&tmp);
    assert!(second.is_err(), "concurrent lock must fail closed");
    drop(_first);
    let _third = ProvisionMutex::acquire(&tmp).expect("lock released cleanly");
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn transactional_consent_unmanaged_junction_rollback_crash_remnants_and_verified_uninstall() {
    let tmp = make_temp_dir("tx-full");
    let cancel = AtomicBool::new(false);
    let py_parent = tmp.join("Sigmath").join("runtimes").join("python");
    let py_target = py_parent.join("cpython-3.13.18-windows-x86_64-none");

    // 1. Fresh state is NotInstalled, and missing consent is rejected.
    let st0 = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st0.phase, ProvisioningPhase::NotInstalled);
    let no_consent = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: false,
            recover: false,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(no_consent.phase, ProvisioningPhase::Failed);
    assert_eq!(no_consent.action, "consent_required");

    // 2. Unknown / unmanaged non-empty directory is refused unconditionally and untouched.
    fs::create_dir_all(&py_target).unwrap();
    fs::write(py_target.join("my-user-data.txt"), b"keep-intact").unwrap();
    let st_unmanaged = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st_unmanaged.phase, ProvisioningPhase::Failed);
    let res_unmanaged = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(res_unmanaged.phase, ProvisioningPhase::Failed);
    assert_eq!(res_unmanaged.action, "refused_unmanaged");
    assert_eq!(
        fs::read_to_string(py_target.join("my-user-data.txt")).unwrap(),
        "keep-intact"
    );
    // Uninstall also refuses unmanaged directory.
    assert!(uninstall_managed_runtime(&tmp, RuntimeKind::Python, true, true).is_err());
    fs::remove_dir_all(&py_target).unwrap();

    // 3. Windows junction destination is refused.
    let decoy = tmp.join("decoy");
    fs::create_dir_all(&decoy).unwrap();
    let mk = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&py_target)
        .arg(&decoy)
        .output()
        .unwrap();
    assert!(mk.status.success());
    let st_j = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st_j.phase, ProvisioningPhase::Failed);
    fs::remove_dir(&py_target).unwrap();

    // 4. Abandoned `.st-python-*` staging remnant is cleaned safely before install,
    //    and simulated install succeeds via loopback test override.
    let abandoned_st = py_parent.join(".st-python-deadbeef");
    fs::create_dir_all(&abandoned_st).unwrap();
    fs::write(abandoned_st.join("partial.tmp"), b"half").unwrap();

    let good_tar = make_tar_gz(&[("python/hello.txt", EntryType::Regular, b"v1-runtime", None)]);
    let good_sha = sha256_bytes(&good_tar).unwrap();
    let (url1, h1) = start_single_http_server(good_tar.clone(), 0, None);
    let r1 = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: false,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: url1,
                expected_bytes: good_tar.len() as u64,
                expected_sha256: good_sha.clone(),
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
            }),
        },
        &cancel,
        |_| {},
    );
    h1.join().unwrap();
    assert_eq!(r1.phase, ProvisioningPhase::Ready);
    assert_eq!(r1.action, "installed");
    assert!(
        !abandoned_st.exists(),
        "abandoned staging remnant should be cleaned"
    );
    assert!(py_target.join(RUNTIME_MARKER_FILE).exists());

    // 5. Managed runtime that fails verification -> RecoveryRequired without `recover: true`.
    let st_damaged = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st_damaged.phase, ProvisioningPhase::RecoveryRequired);
    assert!(st_damaged.managed_marker_present);

    // 6. Simulated promotion failure during recovery rolls back original directory intact!
    let v2_tar = make_tar_gz(&[("python/hello.txt", EntryType::Regular, b"v2-runtime", None)]);
    let v2_sha = sha256_bytes(&v2_tar).unwrap();
    let (url_rb, h_rb) = start_single_http_server(v2_tar.clone(), 0, None);
    let r_rb = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: url_rb,
                expected_bytes: v2_tar.len() as u64,
                expected_sha256: v2_sha.clone(),
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: true,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
            }),
        },
        &cancel,
        |_| {},
    );
    h_rb.join().unwrap();
    assert_eq!(r_rb.phase, ProvisioningPhase::Failed);
    assert_eq!(r_rb.action, "rolled_back");
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v1-runtime"
    );

    // 7. Simulated abrupt process crash BETWEEN backup rename and promote rename:
    //    leaves `.bk-python-*` and `.st-python-*` with missing `target` -> detected as RecoveryRequired!
    let (url_c1, h_c1) = start_single_http_server(v2_tar.clone(), 0, None);
    let r_c1 = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: url_c1,
                expected_bytes: v2_tar.len() as u64,
                expected_sha256: v2_sha.clone(),
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: true,
                simulate_crash_after_promote_before_backup_delete: false,
            }),
        },
        &cancel,
        |_| {},
    );
    h_c1.join().unwrap();
    assert_eq!(r_c1.action, "simulated_crash_after_backup");
    assert!(!py_target.exists());
    let st_crash = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st_crash.phase, ProvisioningPhase::RecoveryRequired);
    assert_eq!(st_crash.backup_remnants.len(), 1);
    assert_eq!(st_crash.staging_remnants.len(), 1);

    // Recovering from that interrupted crash cleans `.st-*`, installs v2 cleanly, and removes `.bk-*`.
    let (url_rec, h_rec) = start_single_http_server(v2_tar.clone(), 0, None);
    let r_rec = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: url_rec,
                expected_bytes: v2_tar.len() as u64,
                expected_sha256: v2_sha.clone(),
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
            }),
        },
        &cancel,
        |_| {},
    );
    h_rec.join().unwrap();
    assert_eq!(r_rec.phase, ProvisioningPhase::Ready);
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v2-runtime"
    );
    let st_after_rec = inspect_runtime(&tmp, RuntimeKind::Python);
    assert!(st_after_rec.backup_remnants.is_empty());
    assert!(st_after_rec.staging_remnants.is_empty());

    // 8. Verified managed runtime uninstall refuses if an unexpected user file was placed inside,
    //    and succeeds cleanly once removed while preserving sibling directories in Sigmath/.
    let user_sibling = tmp.join("Sigmath").join("user-backup.json");
    fs::write(&user_sibling, b"{}").unwrap();
    let stray = py_target.join("stray-user-note.txt");
    fs::write(&stray, b"do not delete").unwrap();
    assert!(uninstall_managed_runtime(&tmp, RuntimeKind::Python, true, true).is_err());
    assert!(stray.exists());
    fs::remove_file(&stray).unwrap();

    // Missing confirm refused
    assert!(uninstall_managed_runtime(&tmp, RuntimeKind::Python, false, true).is_err());
    // Confirmed verified uninstall succeeds and preserves sibling files!
    uninstall_managed_runtime(&tmp, RuntimeKind::Python, true, true).expect("clean uninstall");
    assert!(!py_target.exists());
    assert!(
        user_sibling.exists(),
        "must never delete sibling user files under Sigmath/"
    );

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn app_bundle_verifier_checks_manifest_hashes_and_rejects_tampering() {
    let tmp = make_temp_dir("app-verify");
    let file_bytes = b"<!doctype html><title>Sigmath</title>";
    fs::create_dir_all(tmp.join("notebook-web")).unwrap();
    fs::write(tmp.join("notebook-web").join("index.html"), file_bytes).unwrap();
    let sha = sha256_bytes(file_bytes).unwrap();
    let manifest = serde_json::json!({
        "version": 1,
        "product": "Sigmath Notebook",
        "target": "x86_64-pc-windows-msvc",
        "artifacts": [
            {
                "path": "notebook-web/index.html",
                "bytes": file_bytes.len(),
                "sha256": sha
            }
        ]
    });
    fs::write(
        tmp.join("release-manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let ok = verify_installed_app_bundle(&tmp).expect("valid app bundle should verify");
    assert_eq!(ok.verified_artifacts, 1);

    // Tamper the file -> verification MUST fail!
    fs::write(tmp.join("notebook-web").join("index.html"), b"tampered").unwrap();
    assert!(verify_installed_app_bundle(&tmp).is_err());

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn crash_after_promote_before_backup_delete_is_surfaced_and_cleaned_on_recovery() {
    let tmp = make_temp_dir("crash-post-promote");
    let cancel = AtomicBool::new(false);
    let py_parent = tmp.join("Sigmath").join("runtimes").join("python");
    let py_target = py_parent.join("cpython-3.13.18-windows-x86_64-none");

    // Seed initial managed runtime v1
    let v1_tar = make_tar_gz(&[("python/hello.txt", EntryType::Regular, b"v1", None)]);
    let v1_sha = sha256_bytes(&v1_tar).unwrap();
    let (url1, h1) = start_single_http_server(v1_tar.clone(), 0, None);
    let r1 = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: false,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: url1,
                expected_bytes: v1_tar.len() as u64,
                expected_sha256: v1_sha,
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
            }),
        },
        &cancel,
        |_| {},
    );
    h1.join().unwrap();
    assert_eq!(r1.phase, ProvisioningPhase::Ready);

    // Trigger recovery that crashes AFTER promote rename BEFORE `.bk-*` deletion.
    let v2_tar = make_tar_gz(&[("python/hello.txt", EntryType::Regular, b"v2", None)]);
    let v2_sha = sha256_bytes(&v2_tar).unwrap();
    let (url2, h2) = start_single_http_server(v2_tar.clone(), 0, None);
    let r2 = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: url2,
                expected_bytes: v2_tar.len() as u64,
                expected_sha256: v2_sha.clone(),
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: true,
            }),
        },
        &cancel,
        |_| {},
    );
    h2.join().unwrap();
    assert_eq!(r2.action, "simulated_crash_after_promote");
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v2"
    );

    // Inspection detects the interrupted `.bk-*` remnant and requires explicit recovery.
    let st = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st.phase, ProvisioningPhase::RecoveryRequired);
    assert_eq!(st.backup_remnants.len(), 1);

    // Without `recover: true`, provision refuses safely without deleting `.bk-*`.
    let blocked = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: false,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(blocked.phase, ProvisioningPhase::RecoveryRequired);
    assert_eq!(
        inspect_runtime(&tmp, RuntimeKind::Python)
            .backup_remnants
            .len(),
        1
    );

    // Explicit recovery cleans the interrupted backup remnant deterministically.
    let (url3, h3) = start_single_http_server(v2_tar.clone(), 0, None);
    let recovered = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: url3,
                expected_bytes: v2_tar.len() as u64,
                expected_sha256: v2_sha,
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
            }),
        },
        &cancel,
        |_| {},
    );
    h3.join().unwrap();
    assert_eq!(recovered.phase, ProvisioningPhase::Ready);
    assert!(
        inspect_runtime(&tmp, RuntimeKind::Python)
            .backup_remnants
            .is_empty()
    );

    let _ = fs::remove_dir_all(&tmp);
}
