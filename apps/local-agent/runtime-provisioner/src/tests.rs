use crate::{
    download::{DownloadError, DownloadSpec, download_pinned_archive, parse_and_validate_url},
    extract::{
        ArchiveFormat, ExtractError, ExtractionLimits, extract_verified_archive,
        validate_entry_path,
    },
    fs_safety::{ProvisionMutex, check_path_length_budget, random_hex, sha256_bytes},
    journal::{JournalLoad, TxPhase},
    lifecycle_lock::{LifecycleGuard, LockError, canonical_lock_key, canonical_path_string},
    manifest::{
        EmbeddedSiblingPayload, ProvisioningPhase, RUNTIME_MARKER_FILE, ReleaseArtifactEntry,
        RuntimeKind, load_provisioning_manifest, verify_installed_app_bundle,
        verify_installed_app_bundle_with_embedded,
    },
    ownership::{OwnershipAudit, audit_runtime_ownership},
    transaction::{
        ProvisionOptions, TestDownloadOverride, expected_pin_string, inspect_runtime,
        provision_runtime, uninstall_managed_runtime_with_app_dir,
    },
};
use flate2::{Compression, write::GzEncoder};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    net::TcpListener,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tar::{Builder, EntryType, Header};

thread_local! {
    pub(crate) static FIXTURE_PIN: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

fn set_fixture_pin(bytes: &[u8]) {
    FIXTURE_PIN.replace(Some(sha256_bytes(bytes).unwrap()));
}

fn load_journal(parent: &Path, kind: RuntimeKind, pin: &str) -> JournalLoad {
    let work = parent.parent().unwrap().parent().unwrap().join("work");
    let target = parent.join("cpython-3.13.18-windows-x86_64-none");
    FIXTURE_PIN.with(|sha| {
        crate::journal::load_journal(
            parent,
            kind,
            pin,
            &target,
            &work,
            sha.borrow().as_ref().unwrap(),
        )
    })
}

thread_local! {
    static OCCUPY_ROLLBACK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
pub(crate) fn on_backup_renamed(target: &Path) {
    if OCCUPY_ROLLBACK.replace(false) {
        fs::create_dir(target).unwrap();
        fs::write(target.join("unrelated"), b"keep").unwrap();
    }
}

#[test]
fn failed_journal_replace_and_failed_rollback_keep_original_identity() {
    for obstruct_rollback in [false, true] {
        let root = make_temp_dir("rename-error");
        let app = root.join("app");
        fs::create_dir(&app).unwrap();
        let kind = RuntimeKind::Python;
        let entries = &[(
            "python/hello.txt",
            EntryType::Regular,
            b"original".as_slice(),
            None,
        )];
        assert_eq!(
            install_mock_python_v3(&root, &app, entries, false).phase,
            ProvisioningPhase::Ready
        );
        let parent = crate::manifest::runtime_parent_dir(&root, kind);
        let target = parent.join("cpython-3.13.18-windows-x86_64-none");
        let marker = fs::read(target.join(RUNTIME_MARKER_FILE)).unwrap();
        let archive = make_tar_gz(entries);
        let (url, server) = start_single_http_server(archive.clone(), 0, None);
        let options = ProvisionOptions {
            local_app_data: root.clone(),
            app_dir: Some(app.clone()),
            kind,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(default_override(url, &archive)),
        };
        let journal = crate::journal::TransactionJournal::journal_path(&parent);
        let mut held = None;
        OCCUPY_ROLLBACK.set(obstruct_rollback);
        let res = provision_runtime(&options, &AtomicBool::new(false), |event| {
            if !obstruct_rollback && event.phase == ProvisioningPhase::Installing {
                held = Some(
                    OpenOptions::new()
                        .read(true)
                        .share_mode(1)
                        .open(&journal)
                        .unwrap(),
                );
            }
        });
        server.join().unwrap();
        drop(held);
        assert_eq!(res.phase, ProvisioningPhase::RecoveryRequired);
        let j: crate::journal::TransactionJournal =
            serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
        assert_eq!(
            fs::read(j.backup_path(&parent).join(RUNTIME_MARKER_FILE)).unwrap(),
            marker
        );
        if obstruct_rollback {
            assert_eq!(res.action, "rollback_failed");
            assert_eq!(fs::read(target.join("unrelated")).unwrap(), b"keep");
        } else {
            assert_eq!(j.phase, TxPhase::StagingVerified);
            assert_eq!(
                install_mock_python_v3(&root, &app, entries, true).phase,
                ProvisioningPhase::Ready
            );
        }
        fs::remove_dir_all(root).unwrap();
    }
}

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

fn make_minimal_pe_x64() -> Vec<u8> {
    let mut buf = vec![0u8; 128];
    buf[0] = b'M';
    buf[1] = b'Z';
    buf[60..64].copy_from_slice(&64u32.to_le_bytes());
    buf[64..70].copy_from_slice(b"PE\0\0\x64\x86");
    buf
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
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut stream = loop {
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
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

fn default_override(url: String, tar_bytes: &[u8]) -> TestDownloadOverride {
    TestDownloadOverride {
        url,
        expected_bytes: tar_bytes.len() as u64,
        expected_sha256: sha256_bytes(tar_bytes).unwrap(),
        strip_prefix: None,
        skip_runtime_content_verify: true,
        fail_before_promote: false,
        simulate_crash_after_backup: false,
        simulate_crash_after_promote_before_backup_delete: false,
        halt_at_phase: None,
        ready_signal_file: None,
    }
}

fn install_mock_python_v3(
    tmp: &Path,
    app_dir: &Path,
    entries: &[(&str, EntryType, &[u8], Option<&str>)],
    recover: bool,
) -> crate::transaction::ProvisionResult {
    let tar_bytes = make_tar_gz(entries);
    set_fixture_pin(&tar_bytes);
    let (url, h) = start_single_http_server(tar_bytes.clone(), 0, None);
    let cancel = AtomicBool::new(false);
    let res = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.to_path_buf(),
            app_dir: Some(app_dir.to_path_buf()),
            kind: RuntimeKind::Python,
            consent: true,
            recover,
            skip_active_host_check: true,
            test_override: Some(default_override(url, &tar_bytes)),
        },
        &cancel,
        |_| {},
    );
    h.join().unwrap();
    res
}

#[test]
fn inconsistent_journal_is_rejected_before_sentinel_mutation() {
    use crate::journal::{TransactionJournal, write_journal_atomic};
    let root = make_temp_dir("invalid-journal");
    let kind = RuntimeKind::Python;
    let pins = load_provisioning_manifest().unwrap();
    let pin = &pins.python;
    let parent = crate::manifest::runtime_parent_dir(&root, kind);
    let target = parent.join(&pin.install_subdir);
    let work = root.join("Sigmath").join("work");
    fs::create_dir_all(&target).unwrap();
    fs::create_dir_all(&work).unwrap();
    let app = root.join("app");
    fs::create_dir(&app).unwrap();
    let pin_id = expected_pin_string(kind, &pin.install_subdir, &pin.build_or_commit);
    let mut journal =
        TransactionJournal::new(kind, &pin_id, &pin.archive_sha256, &parent, &target, &work)
            .unwrap();
    journal.download_dir = work
        .join(format!("prov-python-{}", journal.tx_id))
        .display()
        .to_string();
    let sentinel = target.join("user-note.txt");
    fs::write(&sentinel, b"preserve").unwrap();
    let mut cases = Vec::new();
    for (field, value) in [
        ("parent_dir", root.display().to_string()),
        ("target_dir", work.display().to_string()),
        ("archive_sha256", "0".repeat(64)),
        ("staging_dir_name", ".st-python-bad".into()),
        ("backup_dir_name", ".bk-python-bad".into()),
        ("backup_dir_name", journal.staging_dir_name.clone()),
        ("staging_dir_name", pin.install_subdir.clone()),
        ("download_dir", target.display().to_string()),
        ("staging_inventory_id", "f".repeat(32)),
        ("backup_inventory_id", "invalid".into()),
        ("phase", "backup_moved".into()),
        ("phase", "promoted".into()),
    ] {
        let mut bad = serde_json::to_value(&journal).unwrap();
        bad[field] = value.into();
        cases.push(bad);
    }
    for bad in cases {
        let bad = serde_json::from_value(bad).unwrap();
        write_journal_atomic(&parent, &bad).unwrap();
        let res = provision_runtime(
            &ProvisionOptions {
                local_app_data: root.clone(),
                app_dir: Some(app.clone()),
                kind,
                consent: true,
                recover: true,
                skip_active_host_check: true,
                test_override: None,
            },
            &AtomicBool::new(false),
            |_| {},
        );
        assert_eq!(res.action, "corrupt_journal");
        assert_eq!(fs::read(&sentinel).unwrap(), b"preserve");
        assert!(TransactionJournal::journal_path(&parent).exists());
    }
    fs::remove_dir_all(root).unwrap();
}

fn wait_for_file(path: &Path, timeout: Duration) {
    let start = Instant::now();
    while !path.exists() {
        assert!(
            start.elapsed() < timeout,
            "timed out waiting for child signal file {}",
            path.display()
        );
        thread::sleep(Duration::from_millis(20));
    }
}

fn spawn_lock_holder_child(
    mode: &str,
    app_dir: &Path,
    local_app_data: &Path,
    ready_file: &Path,
) -> Child {
    let exe = std::env::current_exe().expect("test binary path");
    Command::new(exe)
        .args(["--exact", "tests::p0c_lock_holder_helper", "--ignored"])
        .env("SIGMATH_TEST_LOCK_MODE", mode)
        .env("SIGMATH_TEST_APP_DIR", app_dir)
        .env("SIGMATH_TEST_LOCAL_APP_DATA", local_app_data)
        .env("SIGMATH_TEST_READY_FILE", ready_file)
        .spawn()
        .expect("spawn real lock holder child")
}

#[test]
#[ignore]
fn p0c_lock_holder_helper() {
    let mode = std::env::var("SIGMATH_TEST_LOCK_MODE").expect("lock mode");
    let app_dir = PathBuf::from(std::env::var("SIGMATH_TEST_APP_DIR").expect("app dir"));
    let local_app_data =
        PathBuf::from(std::env::var("SIGMATH_TEST_LOCAL_APP_DATA").expect("local app data"));
    let ready_file = PathBuf::from(std::env::var("SIGMATH_TEST_READY_FILE").expect("ready file"));

    let _guard = match mode.as_str() {
        "host_manager_idle" => LifecycleGuard::for_host_manager_idle(&app_dir, &local_app_data),
        "active_host" => LifecycleGuard::for_active_host(&app_dir, &local_app_data),
        "runtime_mutation" => LifecycleGuard::for_runtime_mutation(&app_dir, &local_app_data),
        "app_mutation" => LifecycleGuard::for_app_mutation(&app_dir, &local_app_data),
        other => panic!("unknown lock mode {other}"),
    }
    .expect("child helper must acquire requested lock");

    fs::write(&ready_file, format!("locked:{mode}\n")).expect("write ready signal");
    // Hold lock indefinitely until parent calls TerminateProcess (`child.kill()`).
    thread::sleep(Duration::from_secs(60));
}

#[test]
#[ignore]
fn p0b_real_crash_child_helper() {
    let local_app_data =
        PathBuf::from(std::env::var("SIGMATH_TEST_LOCAL_APP_DATA").expect("local app data"));
    let app_dir = PathBuf::from(std::env::var("SIGMATH_TEST_APP_DIR").expect("app dir"));
    let url = std::env::var("SIGMATH_TEST_URL").expect("url");
    let expected_bytes: u64 = std::env::var("SIGMATH_TEST_BYTES")
        .expect("bytes")
        .parse()
        .unwrap();
    let expected_sha256 = std::env::var("SIGMATH_TEST_SHA256").expect("sha256");
    let recover = std::env::var("SIGMATH_TEST_RECOVER").unwrap_or_default() == "1";
    let ready_file = PathBuf::from(std::env::var("SIGMATH_TEST_READY_FILE").expect("ready file"));
    let halt_at_phase = match std::env::var("SIGMATH_TEST_HALT_PHASE")
        .expect("halt phase")
        .as_str()
    {
        "download_started" => Some(TxPhase::DownloadStarted),
        "archive_verified" => Some(TxPhase::ArchiveVerified),
        "extraction_started" => Some(TxPhase::ExtractionStarted),
        "staging_verified" => Some(TxPhase::StagingVerified),
        "backup_moved" => Some(TxPhase::BackupMoved),
        "promoted" => Some(TxPhase::Promoted),
        "backup_renamed" | "stage_renamed" | "backup_restored" | "before_cleanup"
        | "partial_cleanup" => None,
        other => panic!("unknown halt phase {other}"),
    };

    let cancel = AtomicBool::new(false);
    let _ = provision_runtime(
        &ProvisionOptions {
            local_app_data,
            app_dir: Some(app_dir),
            kind: RuntimeKind::Python,
            consent: true,
            recover,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url,
                expected_bytes,
                expected_sha256,
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
                halt_at_phase,
                ready_signal_file: Some(ready_file),
            }),
        },
        &cancel,
        |_| {},
    );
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
    assert!(matches!(
        parse_and_validate_url("http://github.com/a.tar.zst", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
    assert!(matches!(
        parse_and_validate_url("https://evil.example.com/a.tar.zst", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
    assert!(matches!(
        parse_and_validate_url(
            "https://github.com@evil.example.com/a.tar.zst",
            &allowed,
            false
        ),
        Err(DownloadError::Policy(_))
    ));
    assert!(matches!(
        parse_and_validate_url("https://github.com:8443/a.tar.zst", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
    assert!(matches!(
        parse_and_validate_url("https://github.com/a.tar.zst#frag", &allowed, false),
        Err(DownloadError::Policy(_))
    ));
}

#[test]
fn archive_path_validator_and_extractor_reject_unsafe_entries_links_duplicates_and_bombs() {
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
    assert!(!bad_dest.exists());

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
    assert!(!cancel_dest.exists());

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
    assert!(ProvisionMutex::acquire(&tmp).is_err());
    drop(_first);
    let _third = ProvisionMutex::acquire(&tmp).expect("lock released cleanly");
    let _ = fs::remove_dir_all(&tmp);
}

/// P0-A comprehensive regression suite covering ALL 9 required recursive ownership cases.
#[test]
fn p0a_recursive_ownership_preserves_unowned_nested_modified_legacy_fabricated_and_reparse_data() {
    let tmp = make_temp_dir("p0a-own");
    let app_dir = tmp.join("app");
    fs::create_dir_all(&app_dir).unwrap();
    let py_parent = tmp.join("Sigmath").join("runtimes").join("python");
    let py_target = py_parent.join("cpython-3.13.18-windows-x86_64-none");
    let pin_id = expected_pin_string(
        RuntimeKind::Python,
        "cpython-3.13.18-windows-x86_64-none",
        "20261026",
    );
    let cancel = AtomicBool::new(false);

    // Install clean v3-owned mock runtime with nested directories.
    let v1_entries: &[(&str, EntryType, &[u8], Option<&str>)] = &[
        ("python/Lib/", EntryType::Directory, b"", None),
        ("python/Lib/encodings/", EntryType::Directory, b"", None),
        (
            "python/Lib/encodings/__init__.py",
            EntryType::Regular,
            b"# enc v1\n",
            None,
        ),
        (
            "python/Lib/site.py",
            EntryType::Regular,
            b"# site v1\n",
            None,
        ),
        ("python/hello.txt", EntryType::Regular, b"v1", None),
    ];
    let r1 = install_mock_python_v3(&tmp, &app_dir, v1_entries, false);
    assert_eq!(r1.phase, ProvisioningPhase::Ready);
    assert!(matches!(
        audit_runtime_ownership(&py_target, RuntimeKind::Python, &pin_id, None, true),
        OwnershipAudit::OwnedComplete {
            ref modified_owned_files,
            ref missing_owned_files,
            ..
        } if modified_owned_files.is_empty() && missing_owned_files.is_empty()
    ));

    // Case 1: Unexpected top-level user file -> refused in repair AND uninstall; preserved!
    let top_user = py_target.join("research_notes.txt");
    fs::write(&top_user, b"top-secret-proof").unwrap();
    let rep_top = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(rep_top.action, "refused_unowned_content");
    assert_eq!(fs::read_to_string(&top_user).unwrap(), "top-secret-proof");
    assert!(
        uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true)
            .is_err()
    );
    assert!(top_user.exists());
    fs::remove_file(&top_user).unwrap();

    // Case 2: Unexpected DEEPLY NESTED user file inside Lib/encodings/ -> refused & preserved!
    let nested_user = py_target.join("Lib").join("encodings").join("my_custom.py");
    fs::write(&nested_user, b"nested-user-code").unwrap();
    let st_nested = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st_nested.phase, ProvisioningPhase::Failed);
    assert_eq!(st_nested.ownership_status, "unowned_content");
    let rep_nested = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(rep_nested.action, "refused_unowned_content");
    assert!(rep_nested.detail.contains("my_custom.py"));
    assert_eq!(
        fs::read_to_string(&nested_user).unwrap(),
        "nested-user-code"
    );
    assert!(
        uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true)
            .is_err()
    );
    assert!(nested_user.exists());
    fs::remove_file(&nested_user).unwrap();

    // Case 3: Unknown directory nested inside known `Lib/` directory -> refused & preserved!
    let unknown_dir = py_target.join("Lib").join("user_pkg");
    fs::create_dir_all(&unknown_dir).unwrap();
    let unknown_dir_file = unknown_dir.join("module.py");
    fs::write(&unknown_dir_file, b"keep-pkg").unwrap();
    let rep_dir = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(rep_dir.action, "refused_unowned_content");
    assert!(unknown_dir_file.exists());
    assert!(
        uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true)
            .is_err()
    );
    assert!(unknown_dir_file.exists());
    fs::remove_dir_all(&unknown_dir).unwrap();

    // Case 4: Modified owned runtime file (`Lib/site.py`) -> detected by v3 SHA-256 audit;
    //         refused on uninstall (preserving user edit!), refused on repair without `recover`,
    //         and eligible ONLY for explicitly authorized `recover: true` repair!
    let site_py = py_target.join("Lib").join("site.py");
    fs::write(&site_py, b"# USER MODIFIED SITE\n").unwrap();
    match audit_runtime_ownership(&py_target, RuntimeKind::Python, &pin_id, None, true) {
        OwnershipAudit::OwnedComplete {
            modified_owned_files,
            ..
        } => {
            assert_eq!(modified_owned_files, vec!["Lib/site.py".to_owned()]);
        }
        other => panic!("expected OwnedComplete with modified file, got {other:?}"),
    }
    let uninst_mod =
        uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true);
    assert!(
        uninst_mod.is_err(),
        "uninstall must preserve modified owned files"
    );
    assert!(uninst_mod.unwrap_err().contains("modified"));
    assert_eq!(
        fs::read_to_string(&site_py).unwrap(),
        "# USER MODIFIED SITE\n"
    );
    // Repair without explicit `recover: true` refuses:
    let no_rec = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: false,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(no_rec.phase, ProvisioningPhase::RecoveryRequired);
    assert_eq!(
        fs::read_to_string(&site_py).unwrap(),
        "# USER MODIFIED SITE\n"
    );
    // Explicit authorized repair (`recover: true`) replaces cleanly when ZERO unowned files exist!
    let r_repaired = install_mock_python_v3(&tmp, &app_dir, v1_entries, true);
    assert_eq!(r_repaired.phase, ProvisioningPhase::Ready);
    assert_eq!(fs::read_to_string(&site_py).unwrap(), "# site v1\n");

    // Case 5: Nested reparse point / junction inside `Lib/` -> refused & external target preserved!
    let external_secret = tmp.join("external-user-folder");
    fs::create_dir_all(&external_secret).unwrap();
    fs::write(external_secret.join("precious.txt"), b"never-delete").unwrap();
    let nested_junc = py_target.join("Lib").join("evil_link");
    let mk = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&nested_junc)
        .arg(&external_secret)
        .output()
        .unwrap();
    assert!(mk.status.success());
    assert_eq!(
        inspect_runtime(&tmp, RuntimeKind::Python).ownership_status,
        "unsafe_object"
    );
    let rep_junc = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(rep_junc.action, "refused_reparse");
    assert!(
        uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true)
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(external_secret.join("precious.txt")).unwrap(),
        "never-delete"
    );
    fs::remove_dir(&nested_junc).unwrap();

    // Case 6: Failed replacement preserves previous installation intact!
    let v2_tar = make_tar_gz(v1_entries);
    let (url_fail, h_fail) = start_single_http_server(v2_tar.clone(), 0, None);
    let mut ov_fail = default_override(url_fail, &v2_tar);
    ov_fail.fail_before_promote = true;
    let r_fail = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(ov_fail),
        },
        &cancel,
        |_| {},
    );
    h_fail.join().unwrap();
    assert_eq!(r_fail.phase, ProvisioningPhase::Failed);
    assert_eq!(r_fail.action, "rolled_back");
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v1"
    );

    // Case 7: Legacy v1 and v2 markers -> conservatively refused for destructive repair/uninstall
    //         (NEVER silently migrated by declaring current files owned!).
    let orig_marker_bytes = fs::read(py_target.join(RUNTIME_MARKER_FILE)).unwrap();
    for (legacy_ver, mgr) in [
        (1u32, "sigmath-stage-windows-release"),
        (2u32, "sigmath-runtime-provisioner"),
    ] {
        let legacy_json = serde_json::json!({
            "version": legacy_ver,
            "managed_by": mgr,
            "kind": "python",
            "pin": pin_id,
            "top_level_entries": ["Lib", "hello.txt", RUNTIME_MARKER_FILE]
        });
        fs::write(
            py_target.join(RUNTIME_MARKER_FILE),
            serde_json::to_string_pretty(&legacy_json).unwrap(),
        )
        .unwrap();
        assert_eq!(
            inspect_runtime(&tmp, RuntimeKind::Python).ownership_status,
            "legacy_ambiguous"
        );
        let rep_leg = provision_runtime(
            &ProvisionOptions {
                local_app_data: tmp.clone(),
                app_dir: Some(app_dir.clone()),
                kind: RuntimeKind::Python,
                consent: true,
                recover: true,
                skip_active_host_check: true,
                test_override: None,
            },
            &cancel,
            |_| {},
        );
        assert_eq!(rep_leg.action, "refused_legacy_marker");
        let uninst_leg =
            uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true);
        assert!(uninst_leg.is_err());
        assert!(uninst_leg.unwrap_err().contains("legacy"));
        assert!(py_target.join("hello.txt").exists());
    }

    // Case 8: Invalid / fabricated v3 marker (bad inventory_id / traversal path) -> refused!
    let fake_v3 = serde_json::json!({
        "version": 3,
        "managed_by": "sigmath-runtime-provisioner",
        "inventory_id": "not-32-hex",
        "kind": "python",
        "pin": pin_id,
        "archive_sha256": "0".repeat(64),
        "installed_at": "unix:1",
        "directories": ["../escape"],
        "files": [{ "path": "hello.txt", "size": 2, "sha256": "0".repeat(64) }]
    });
    fs::write(
        py_target.join(RUNTIME_MARKER_FILE),
        serde_json::to_string_pretty(&fake_v3).unwrap(),
    )
    .unwrap();
    let rep_fake = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(rep_fake.action, "refused_unmanaged");
    assert!(
        uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true)
            .is_err()
    );

    // Case 9: Restore genuine v3 marker -> explicit uninstall succeeds cleanly while preserving
    //         sibling user files under Sigmath/!
    fs::write(py_target.join(RUNTIME_MARKER_FILE), &orig_marker_bytes).unwrap();
    let user_sibling = tmp.join("Sigmath").join("user-notebook-export.json");
    fs::write(&user_sibling, b"{\"cells\":[]}").unwrap();
    uninstall_managed_runtime_with_app_dir(&tmp, &app_dir, RuntimeKind::Python, true, true)
        .expect("clean v3 uninstall should succeed");
    assert!(!py_target.exists());
    assert!(user_sibling.exists());

    let _ = fs::remove_dir_all(&tmp);
}

/// P0-B tests: unjournaled prefix refusal + explicit cleanup failure surfacing + simulated crashes.
#[test]
fn p0b_refuses_unjournaled_prefixes_and_surfaces_locked_backup_cleanup_failure() {
    let tmp = make_temp_dir("p0b-jrn");
    let app_dir = tmp.join("app");
    fs::create_dir_all(&app_dir).unwrap();
    let py_parent = tmp.join("Sigmath").join("runtimes").join("python");
    let py_target = py_parent.join("cpython-3.13.18-windows-x86_64-none");
    let pin_id = expected_pin_string(
        RuntimeKind::Python,
        "cpython-3.13.18-windows-x86_64-none",
        "20261026",
    );
    let cancel = AtomicBool::new(false);

    // 1. Unjournaled `.st-python-*` and `.bk-python-*` directories MUST NEVER be auto-deleted by prefix!
    let rogue_st = py_parent.join(".st-python-deadbeef");
    let rogue_bk = py_parent.join(".bk-python-cafebabe");
    fs::create_dir_all(&rogue_st).unwrap();
    fs::create_dir_all(&rogue_bk).unwrap();
    fs::write(rogue_st.join("user-precious.txt"), b"keep-st").unwrap();
    fs::write(rogue_bk.join("user-precious.txt"), b"keep-bk").unwrap();

    let st_rogue = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st_rogue.phase, ProvisioningPhase::RecoveryRequired);
    assert_eq!(st_rogue.ownership_status, "unjournaled_remnant");
    assert_eq!(st_rogue.unjournaled_remnants.len(), 2);

    let res_rogue = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: None,
        },
        &cancel,
        |_| {},
    );
    assert_eq!(res_rogue.phase, ProvisioningPhase::RecoveryRequired);
    assert_eq!(res_rogue.action, "refused_unjournaled_remnant");
    assert_eq!(
        fs::read_to_string(rogue_st.join("user-precious.txt")).unwrap(),
        "keep-st"
    );
    assert_eq!(
        fs::read_to_string(rogue_bk.join("user-precious.txt")).unwrap(),
        "keep-bk"
    );
    fs::remove_dir_all(&rogue_st).unwrap();
    fs::remove_dir_all(&rogue_bk).unwrap();

    // 2. Seed v1 cleanly, then simulate crash AFTER promote BEFORE backup deletion.
    let v1_entries: &[(&str, EntryType, &[u8], Option<&str>)] =
        &[("python/hello.txt", EntryType::Regular, b"v2", None)];
    assert_eq!(
        install_mock_python_v3(&tmp, &app_dir, v1_entries, false).phase,
        ProvisioningPhase::Ready
    );

    let v2_tar = make_tar_gz(&[("python/hello.txt", EntryType::Regular, b"v2", None)]);
    let (url_sim, h_sim) = start_single_http_server(v2_tar.clone(), 0, None);
    let mut ov_sim = default_override(url_sim, &v2_tar);
    ov_sim.simulate_crash_after_promote_before_backup_delete = true;
    let r_sim = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(ov_sim),
        },
        &cancel,
        |_| {},
    );
    h_sim.join().unwrap();
    assert_eq!(r_sim.action, "simulated_crash_after_promote");
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v2"
    );

    let JournalLoad::Valid(j_promoted) = load_journal(&py_parent, RuntimeKind::Python, &pin_id)
    else {
        panic!("expected valid Promoted journal after simulated crash");
    };
    assert_eq!(j_promoted.phase, TxPhase::Promoted);
    let bk_path = j_promoted.backup_path(&py_parent);
    assert!(bk_path.exists());

    // 3. Hold an exclusive open Windows handle on a file inside `bk_path` (`share_mode(0)`)
    //    so backup deletion genuinely fails -> MUST surface `cleanup_pending` (NEVER claim Ready)!
    let locked_handle = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(bk_path.join("hello.txt"))
        .expect("lock backup file exclusively");

    let r_locked_cleanup = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: String::new(),
                expected_bytes: 0,
                expected_sha256: sha256_bytes(&v2_tar).unwrap(),
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
                halt_at_phase: None,
                ready_signal_file: None,
            }),
        },
        &cancel,
        |_| {},
    );
    assert_eq!(r_locked_cleanup.phase, ProvisioningPhase::RecoveryRequired);
    assert_eq!(r_locked_cleanup.action, "cleanup_pending");
    let JournalLoad::Valid(j_pending) = load_journal(&py_parent, RuntimeKind::Python, &pin_id)
    else {
        panic!("expected BackupCleanupPending journal");
    };
    assert_eq!(j_pending.phase, TxPhase::BackupCleanupPending);
    assert!(j_pending.cleanup_error.is_some());

    // Release the file handle -> rerun explicit recovery -> cleans backup & removes journal cleanly!
    drop(locked_handle);
    let r_clean = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: true,
            skip_active_host_check: true,
            test_override: Some(TestDownloadOverride {
                url: String::new(),
                expected_bytes: 0,
                expected_sha256: sha256_bytes(&v2_tar).unwrap(),
                strip_prefix: None,
                skip_runtime_content_verify: true,
                fail_before_promote: false,
                simulate_crash_after_backup: false,
                simulate_crash_after_promote_before_backup_delete: false,
                halt_at_phase: None,
                ready_signal_file: None,
            }),
        },
        &cancel,
        |_| {},
    );
    assert_eq!(r_clean.phase, ProvisioningPhase::Ready);
    assert_eq!(r_clean.action, "recovered_cleanup");
    assert!(!bk_path.exists());
    assert!(matches!(
        load_journal(&py_parent, RuntimeKind::Python, &pin_id),
        JournalLoad::Absent
    ));

    let _ = fs::remove_dir_all(&tmp);
}

/// P0-B REAL child-process termination (`TerminateProcess` via `child.kill()`) crash recovery tests:
/// Exercises genuine abrupt termination BEFORE extraction, DURING extraction, AFTER backup rename,
/// and AFTER promotion!
#[test]
fn p0b_real_terminate_process_crash_recovery_across_all_phases() {
    let tmp = make_temp_dir("p0b-kill");
    let app_dir = tmp.join("app");
    fs::create_dir_all(&app_dir).unwrap();
    let py_parent = tmp.join("Sigmath").join("runtimes").join("python");
    let py_target = py_parent.join("cpython-3.13.18-windows-x86_64-none");
    let pin_id = expected_pin_string(
        RuntimeKind::Python,
        "cpython-3.13.18-windows-x86_64-none",
        "20261026",
    );
    let exe = std::env::current_exe().expect("test binary path");

    let run_real_kill_at = |phase_name: &str, tar_bytes: &[u8], recover: bool, sig_name: &str| {
        let (url, h) = start_single_http_server(tar_bytes.to_vec(), 0, None);
        let ready_file = tmp.join(sig_name);
        let _ = fs::remove_file(&ready_file);
        let mut child = Command::new(&exe)
            .args(["--exact", "tests::p0b_real_crash_child_helper", "--ignored"])
            .env("SIGMATH_TEST_LOCAL_APP_DATA", &tmp)
            .env("SIGMATH_TEST_APP_DIR", &app_dir)
            .env("SIGMATH_TEST_URL", &url)
            .env("SIGMATH_TEST_BYTES", tar_bytes.len().to_string())
            .env("SIGMATH_TEST_SHA256", sha256_bytes(tar_bytes).unwrap())
            .env("SIGMATH_TEST_RECOVER", if recover { "1" } else { "0" })
            .env("SIGMATH_TEST_HALT_PHASE", phase_name)
            .env("SIGMATH_TEST_READY_FILE", &ready_file)
            .spawn()
            .expect("spawn crash child");
        wait_for_file(&ready_file, Duration::from_secs(10));
        // Real Win32 TerminateProcess!
        child.kill().expect("TerminateProcess on child");
        let status = child.wait().expect("reap terminated child");
        assert!(!status.success(), "terminated child must not exit 0");
        let _ = h.join();
    };

    let v1_entries: &[(&str, EntryType, &[u8], Option<&str>)] =
        &[("python/hello.txt", EntryType::Regular, b"v1-real", None)];
    let v1_tar = make_tar_gz(v1_entries);
    let v2_entries: &[(&str, EntryType, &[u8], Option<&str>)] =
        &[("python/hello.txt", EntryType::Regular, b"v1-real", None)];
    let v2_tar = make_tar_gz(v2_entries);
    set_fixture_pin(&v1_tar);

    // 1. REAL TerminateProcess BEFORE extraction (`archive_verified`).
    run_real_kill_at("archive_verified", &v1_tar, false, "sig-archive.ready");
    let JournalLoad::Valid(j1) = load_journal(&py_parent, RuntimeKind::Python, &pin_id) else {
        panic!("expected ArchiveVerified journal after real TerminateProcess");
    };
    assert_eq!(j1.phase, TxPhase::ArchiveVerified);
    assert!(PathBuf::from(&j1.download_dir).exists());
    // Next install cleanly reconciles journaled download dir & completes v1!
    let r1 = install_mock_python_v3(&tmp, &app_dir, v1_entries, false);
    assert_eq!(r1.phase, ProvisioningPhase::Ready);
    assert!(!PathBuf::from(&j1.download_dir).exists());
    // Damage an owned file so its bytes distinguish the previous installation from its repair.
    fs::write(py_target.join("hello.txt"), "previous").unwrap();
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "previous"
    );

    // 2. REAL TerminateProcess DURING extraction (`extraction_started`) while v1 exists!
    run_real_kill_at("extraction_started", &v2_tar, true, "sig-extract.ready");
    let JournalLoad::Valid(j2) = load_journal(&py_parent, RuntimeKind::Python, &pin_id) else {
        panic!("expected ExtractionStarted journal after real TerminateProcess");
    };
    assert_eq!(j2.phase, TxPhase::ExtractionStarted);
    assert!(j2.staging_path(&py_parent).exists());
    // Previous v1 installation was NEVER touched!
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "previous"
    );
    // Reconcile & complete v2 cleanly.
    let r2 = install_mock_python_v3(&tmp, &app_dir, v2_entries, true);
    assert_eq!(r2.phase, ProvisioningPhase::Ready);
    assert!(!j2.staging_path(&py_parent).exists());
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v1-real"
    );

    // 3. REAL TerminateProcess AFTER backup rename (`backup_moved`) BEFORE promote!
    run_real_kill_at("backup_moved", &v1_tar, true, "sig-backup.ready");
    let JournalLoad::Valid(j3) = load_journal(&py_parent, RuntimeKind::Python, &pin_id) else {
        panic!("expected BackupMoved journal after real TerminateProcess");
    };
    assert_eq!(j3.phase, TxPhase::BackupMoved);
    assert!(!py_target.exists());
    assert!(j3.backup_path(&py_parent).exists());
    assert!(j3.staging_path(&py_parent).exists());
    // Without `recover: true`, refuses cleanly:
    let st3 = inspect_runtime(&tmp, RuntimeKind::Python);
    assert_eq!(st3.phase, ProvisioningPhase::RecoveryRequired);
    // Explicit `recover: true` cleans staging, installs v1, and removes carried backup cleanly!
    let r3 = install_mock_python_v3(&tmp, &app_dir, v1_entries, true);
    assert_eq!(r3.phase, ProvisioningPhase::Ready);
    assert!(!j3.backup_path(&py_parent).exists());
    assert!(!j3.staging_path(&py_parent).exists());
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v1-real"
    );

    // 4. REAL TerminateProcess AFTER promotion (`promoted`) BEFORE backup deletion!
    run_real_kill_at("promoted", &v2_tar, true, "sig-promoted.ready");
    let JournalLoad::Valid(j4) = load_journal(&py_parent, RuntimeKind::Python, &pin_id) else {
        panic!("expected Promoted journal after real TerminateProcess");
    };
    assert_eq!(j4.phase, TxPhase::Promoted);
    assert_eq!(
        fs::read_to_string(py_target.join("hello.txt")).unwrap(),
        "v1-real"
    );
    assert!(j4.backup_path(&py_parent).exists());
    // Explicit recovery cleans the leftover backup without needing another download!
    let recover_promoted = || {
        provision_runtime(
            &ProvisionOptions {
                local_app_data: tmp.clone(),
                app_dir: Some(app_dir.clone()),
                kind: RuntimeKind::Python,
                consent: true,
                recover: true,
                skip_active_host_check: true,
                test_override: Some(TestDownloadOverride {
                    url: String::new(),
                    expected_bytes: 0,
                    expected_sha256: sha256_bytes(&v2_tar).unwrap(),
                    strip_prefix: None,
                    skip_runtime_content_verify: true,
                    fail_before_promote: false,
                    simulate_crash_after_backup: false,
                    simulate_crash_after_promote_before_backup_delete: false,
                    halt_at_phase: None,
                    ready_signal_file: None,
                }),
            },
            &AtomicBool::new(false),
            |_| {},
        )
    };
    let saved = fs::read(py_target.join("hello.txt")).unwrap();
    fs::write(py_target.join("hello.txt"), b"corruption").unwrap();
    assert_eq!(
        recover_promoted().phase,
        ProvisioningPhase::RecoveryRequired
    );
    assert!(j4.backup_path(&py_parent).join("hello.txt").is_file());
    fs::write(py_target.join("hello.txt"), saved).unwrap();
    let r4 = recover_promoted();
    assert_eq!(r4.phase, ProvisioningPhase::Ready);
    assert_eq!(r4.action, "recovered_cleanup");
    assert!(!j4.backup_path(&py_parent).exists());
    assert!(matches!(
        load_journal(&py_parent, RuntimeKind::Python, &pin_id),
        JournalLoad::Absent
    ));

    // Abrupt termination in the gap between each rename and the next journal write.
    run_real_kill_at("backup_renamed", &v1_tar, true, "after-first.ready");
    let JournalLoad::Valid(first) = load_journal(&py_parent, RuntimeKind::Python, &pin_id) else {
        panic!("missing intent")
    };
    assert_eq!(first.phase, TxPhase::StagingVerified);
    assert!(!py_target.exists());
    let original = fs::read(first.backup_path(&py_parent).join(RUNTIME_MARKER_FILE)).unwrap();
    run_real_kill_at("backup_restored", &v1_tar, true, "after-restore.ready");
    assert_eq!(
        fs::read(py_target.join(RUNTIME_MARKER_FILE)).unwrap(),
        original
    );
    assert_eq!(
        install_mock_python_v3(&tmp, &app_dir, v1_entries, true).phase,
        ProvisioningPhase::Ready
    );

    for window in ["stage_renamed", "before_cleanup", "partial_cleanup"] {
        run_real_kill_at(window, &v1_tar, true, "window.ready");
        let JournalLoad::Valid(interrupted) =
            load_journal(&py_parent, RuntimeKind::Python, &pin_id)
        else {
            panic!("lost journal at {window}")
        };
        assert_eq!(
            interrupted.phase,
            if window == "stage_renamed" {
                TxPhase::BackupMoved
            } else {
                TxPhase::BackupCleanupPending
            }
        );
        let backup = interrupted.backup_path(&py_parent);
        assert!(backup.join(RUNTIME_MARKER_FILE).is_file());
        assert_eq!(
            backup.join("hello.txt").exists(),
            window != "partial_cleanup"
        );
        assert_eq!(recover_promoted().phase, ProvisioningPhase::Ready);
        assert!(!backup.exists());
    }

    let _ = fs::remove_dir_all(&tmp);
}

/// P0-C REAL multi-process concurrency suite covering ALL 7 required concurrency interactions,
/// canonical path-alias equivalence, idle Host Manager compatibility, and OS kernel lock recovery
/// after TerminateProcess!
#[test]
fn p0c_real_multiprocess_lifecycle_synchronization_and_canonical_path_aliases() {
    let tmp = make_temp_dir("p0c-mp");
    let app_dir = tmp.join("Sigmath App");
    fs::create_dir_all(&app_dir).unwrap();

    // 0. Canonical path-alias equivalence: mixed case, forward slashes, trailing backslash, `\\?\`
    let alias_upper = PathBuf::from(app_dir.to_string_lossy().to_ascii_uppercase() + "\\");
    let alias_fwd = PathBuf::from(app_dir.to_string_lossy().replace('\\', "/") + "/");
    let alias_verb = PathBuf::from(format!(r"\\?\{}", app_dir.display()));
    let k0 = canonical_lock_key(&app_dir);
    assert_eq!(k0.len(), 16);
    assert_eq!(canonical_lock_key(&alias_upper), k0);
    assert_eq!(canonical_lock_key(&alias_fwd), k0);
    assert_eq!(canonical_lock_key(&alias_verb), k0);
    assert_eq!(
        canonical_path_string(&alias_upper),
        canonical_path_string(&app_dir)
    );

    // 1. Provisioning started before host startup -> host startup BLOCKED!
    let r1 = tmp.join("r1.ready");
    let mut c1 = spawn_lock_holder_child("runtime_mutation", &app_dir, &tmp, &r1);
    wait_for_file(&r1, Duration::from_secs(5));
    assert!(matches!(
        LifecycleGuard::for_active_host(&alias_upper, &tmp),
        Err(LockError::Busy(_))
    ));
    // 3. Two simultaneous provisioners -> second provisioner BLOCKED!
    assert!(matches!(
        LifecycleGuard::for_runtime_mutation(&alias_fwd, &tmp),
        Err(LockError::Busy(_))
    ));
    let prov_blocked = provision_runtime(
        &ProvisionOptions {
            local_app_data: tmp.clone(),
            app_dir: Some(app_dir.clone()),
            kind: RuntimeKind::Python,
            consent: true,
            recover: false,
            skip_active_host_check: true,
            test_override: None,
        },
        &AtomicBool::new(false),
        |_| {},
    );
    assert_eq!(prov_blocked.action, "locked");
    // 4. Installer attempting mutation during provisioning -> BLOCKED!
    assert!(matches!(
        LifecycleGuard::for_app_mutation(&app_dir, &tmp),
        Err(LockError::Busy(_))
    ));
    // Idle Host Manager (`AppLock(Shared)`) is still allowed alongside active provisioner!
    let mgr_idle = LifecycleGuard::for_host_manager_idle(&app_dir, &tmp)
        .expect("idle Host Manager shares AppLock with provisioner");
    drop(mgr_idle);
    // 7. TerminateProcess (`child.kill()`) immediately releases kernel locks!
    c1.kill().unwrap();
    let _ = c1.wait();
    let recovered_host = LifecycleGuard::for_active_host(&app_dir, &tmp)
        .expect("kernel must immediately release lock after TerminateProcess");
    drop(recovered_host);

    // 2. Host running before provisioning -> provisioner BLOCKED!
    // 6. Uninstaller attempting mutation during execution -> BLOCKED!
    let r2 = tmp.join("r2.ready");
    let mut c2 = spawn_lock_holder_child("active_host", &app_dir, &tmp, &r2);
    wait_for_file(&r2, Duration::from_secs(5));
    assert!(matches!(
        LifecycleGuard::for_runtime_mutation(&app_dir, &tmp),
        Err(LockError::Busy(_))
    ));
    assert!(matches!(
        LifecycleGuard::for_app_mutation(&app_dir, &tmp),
        Err(LockError::Busy(_))
    ));
    c2.kill().unwrap();
    let _ = c2.wait();

    // 5. Provisioner attempting mutation during application repair (`app_mutation`) -> BLOCKED!
    let r3 = tmp.join("r3.ready");
    let mut c3 = spawn_lock_holder_child("app_mutation", &app_dir, &tmp, &r3);
    wait_for_file(&r3, Duration::from_secs(5));
    assert!(matches!(
        LifecycleGuard::for_runtime_mutation(&app_dir, &tmp),
        Err(LockError::Busy(_))
    ));
    assert!(matches!(
        LifecycleGuard::for_host_manager_idle(&app_dir, &tmp),
        Err(LockError::Busy(_))
    ));
    assert!(matches!(
        LifecycleGuard::for_active_host(&app_dir, &tmp),
        Err(LockError::Busy(_))
    ));
    c3.kill().unwrap();
    let _ = c3.wait();

    // After termination, exclusive lock is immediately re-acquirable.
    let final_guard =
        LifecycleGuard::for_app_mutation(&app_dir, &tmp).expect("lock released cleanly");
    drop(final_guard);

    let _ = fs::remove_dir_all(&tmp);
}

/// P1-A tests: mandatory artifact completeness, duplicate/unsafe path rejection,
/// build-bound sibling verification defeating simultaneous manifest+file tampering.
#[test]
fn p1a_app_bundle_verifier_enforces_mandatory_set_unique_paths_and_build_bound_siblings() {
    let tmp = make_temp_dir("p1a-bundle");
    fs::create_dir_all(tmp.join("notebook-web")).unwrap();
    let pe = make_minimal_pe_x64();

    let files: Vec<(&str, Vec<u8>)> = vec![
        ("sigmath-host-manager.exe", pe.clone()),
        ("sigmath-runtime-provisioner.exe", pe.clone()),
        ("notebook-local-agent.exe", pe.clone()),
        ("sigmath-python-host.exe", pe),
        ("runtime-provisioning-manifest.json", b"{}".to_vec()),
        ("THIRD-PARTY-NOTICES.txt", b"notices".to_vec()),
        ("sigmath.ico", b"ico".to_vec()),
        ("notebook-web/manifest.json", b"{}".to_vec()),
        ("notebook-web/index.html", b"<!doctype html>".to_vec()),
    ];

    let mut entries = Vec::new();
    let mut siblings = Vec::new();
    for (rel, data) in &files {
        let p = tmp.join(rel);
        fs::write(&p, data).unwrap();
        let entry = ReleaseArtifactEntry {
            path: (*rel).to_owned(),
            bytes: data.len() as u64,
            sha256: sha256_bytes(data).unwrap(),
        };
        if *rel != "sigmath-runtime-provisioner.exe" {
            siblings.push(entry.clone());
        }
        entries.push(entry);
    }

    let write_manifest = |arts: &[ReleaseArtifactEntry]| {
        let m = serde_json::json!({
            "version": 1,
            "product": "Sigmath Notebook",
            "target": "x86_64-pc-windows-msvc",
            "artifacts": arts,
        });
        fs::write(
            tmp.join("release-manifest.json"),
            serde_json::to_string_pretty(&m).unwrap(),
        )
        .unwrap();
    };

    write_manifest(&entries);
    let embedded = EmbeddedSiblingPayload {
        version: 1,
        product: "Sigmath Notebook".into(),
        target: "x86_64-pc-windows-msvc".into(),
        git_commit: "330ccb26b921ea0697e8cee17acb2b57e1567676".into(),
        siblings,
    };

    // 1. Valid bundle passes BOTH manifest-only and build-bound verification.
    let ok_manifest = verify_installed_app_bundle(&tmp).expect("manifest-only ok");
    assert_eq!(ok_manifest.verified_artifacts, 9);
    assert!(!ok_manifest.build_bound_siblings_verified);
    assert!(ok_manifest.verification_scope.contains("NOT Authenticode"));

    let ok_bound = verify_installed_app_bundle_with_embedded(&tmp, Some(&embedded))
        .expect("build-bound verification ok");
    assert!(ok_bound.build_bound_siblings_verified);
    assert_eq!(
        ok_bound.embedded_git_commit.as_deref(),
        Some("330ccb26b921ea0697e8cee17acb2b57e1567676")
    );

    // 2. Missing mandatory file rejected even if omitted from release-manifest.json!
    let incomplete: Vec<_> = entries
        .iter()
        .filter(|e| e.path != "sigmath-python-host.exe")
        .cloned()
        .collect();
    write_manifest(&incomplete);
    let err_inc = verify_installed_app_bundle(&tmp).unwrap_err();
    assert!(err_inc.contains("mandatory artifact"));

    // 3. Duplicate case-aliased path rejected!
    let mut dup = entries.clone();
    dup.push(ReleaseArtifactEntry {
        path: "SIGMATH.ICO".into(),
        bytes: 3,
        sha256: sha256_bytes(b"ico").unwrap(),
    });
    write_manifest(&dup);
    assert!(
        verify_installed_app_bundle(&tmp)
            .unwrap_err()
            .contains("Duplicate")
    );

    // 4. Unsafe path alias (`\` or `..` or `:ads`) rejected!
    let mut bad_path = entries.clone();
    bad_path[6].path = "sub\\..\\sigmath.ico".into();
    write_manifest(&bad_path);
    assert!(
        verify_installed_app_bundle(&tmp)
            .unwrap_err()
            .contains("Unsafe path")
    );

    // 5. Simultaneous tampering of BOTH sibling file AND release-manifest.json is CAUGHT
    //    by compile-time build-bound sibling payload inventory!
    fs::write(tmp.join("notebook-web/index.html"), b"evil-html").unwrap();
    let mut tampered = entries.clone();
    tampered[8].bytes = 9;
    tampered[8].sha256 = sha256_bytes(b"evil-html").unwrap();
    write_manifest(&tampered);
    let err_bound = verify_installed_app_bundle_with_embedded(&tmp, Some(&embedded)).unwrap_err();
    assert!(err_bound.contains("Build-bound sibling integrity mismatch"));

    let _ = fs::remove_dir_all(&tmp);
}
