//! Transactional runtime installation, reuse, journaled crash recovery, strict recursive
//! ownership enforcement, shared lifecycle synchronization, and verified managed uninstall.
//!
//! Design invariants (RELEASE-01B + RELEASE-01B-R1):
//! - P0-A: Every destructive operation (repair, replacement, backup deletion, recovery swap,
//!   explicit managed runtime uninstall) requires a verified recursive v3 ownership inventory
//!   derived strictly from verified archive extraction, with zero unexpected files/dirs and zero
//!   reparse points at every depth. Legacy v1/v2 markers are never silently migrated or deleted.
//! - P0-B: Every transaction is anchored by a durable `.sigmath-tx-journal.json` recording random
//!   `tx_id`, exact staging/backup names, ownership inventory IDs, and explicit `TxPhase` states.
//!   Directories matching `.st-*`/`.bk-*`/`.staging-*`/`.backup-*` are NEVER auto-deleted solely
//!   by prefix. Cleanup failures are surfaced explicitly as `RecoveryRequired` (`cleanup_pending`),
//!   never swallowed.
//! - P0-C: Acquires ordered shared Windows `LifecycleGuard::for_runtime_mutation` (`AppLock(Shared)`
//!   -> `RuntimeLock(Exclusive)`) throughout the entire protected transaction, plus secondary
//!   Toolhelp active-process check.
use crate::{
    download::{DownloadError, DownloadSpec, download_pinned_archive},
    extract::{ArchiveFormat, ExtractError, ExtractionLimits, extract_verified_archive},
    fs_safety::{
        assert_no_active_host_or_runtime, check_free_disk_space, check_path_length_budget,
        check_plain_chain, create_private_dir, ensure_plain_dir_chain, safe_remove_contained_dir,
        sha256_bytes,
    },
    journal::{
        JournalLoad, TransactionJournal, TxPhase, find_unjournaled_remnants, load_journal,
        remove_journal_if_present, write_journal_atomic,
    },
    lifecycle_lock::LifecycleGuard,
    manifest::{
        ProvisioningPhase, RuntimeKind, load_python_spike_manifest, runtime_parent_dir,
        verify_lean_dir, verify_python_dir, verify_runtime_dir,
    },
    ownership::{
        OwnedFileRecord, OwnershipAudit, audit_runtime_ownership, build_inventory_from_extraction,
        write_ownership_inventory,
    },
};
use serde::Serialize;
use std::{
    fs, io,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

#[cfg(not(test))]
use crate::manifest::load_provisioning_manifest;
#[cfg(test)]
fn load_provisioning_manifest() -> io::Result<crate::manifest::ProvisioningManifest> {
    let mut pin = crate::manifest::load_provisioning_manifest()?;
    crate::tests::FIXTURE_PIN.with(|sha| {
        if let Some(expected) = sha.borrow().as_ref() {
            pin.python.archive_sha256.clone_from(expected);
        }
    });
    Ok(pin)
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeInspection {
    pub kind: RuntimeKind,
    pub display_name: String,
    pub phase: ProvisioningPhase,
    pub status_label: String,
    pub detail: String,
    pub target_dir: String,
    pub path_length_ok: bool,
    pub staging_remnants: Vec<String>,
    pub backup_remnants: Vec<String>,
    pub unjournaled_remnants: Vec<String>,
    pub managed_marker_present: bool,
    pub ownership_status: String,
    pub active_tx_phase: Option<TxPhase>,
    pub recovery_required: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProgressEvent {
    pub kind: RuntimeKind,
    pub phase: ProvisioningPhase,
    pub percent: u8,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProvisionResult {
    pub kind: RuntimeKind,
    pub phase: ProvisioningPhase,
    pub action: String,
    pub target_dir: String,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct ProvisionOptions {
    pub local_app_data: PathBuf,
    pub app_dir: Option<PathBuf>,
    pub kind: RuntimeKind,
    pub consent: bool,
    pub recover: bool,
    pub skip_active_host_check: bool,
    #[cfg(any(test, feature = "test-local-http"))]
    pub test_override: Option<TestDownloadOverride>,
}

impl ProvisionOptions {
    pub fn new(local_app_data: PathBuf, kind: RuntimeKind, consent: bool, recover: bool) -> Self {
        Self {
            local_app_data,
            app_dir: None,
            kind,
            consent,
            recover,
            skip_active_host_check: false,
            #[cfg(any(test, feature = "test-local-http"))]
            test_override: None,
        }
    }
}

#[cfg(any(test, feature = "test-local-http"))]
#[derive(Debug, Clone)]
pub struct TestDownloadOverride {
    pub url: String,
    pub expected_bytes: u64,
    pub expected_sha256: String,
    pub strip_prefix: Option<String>,
    pub skip_runtime_content_verify: bool,
    pub fail_before_promote: bool,
    pub simulate_crash_after_backup: bool,
    pub simulate_crash_after_promote_before_backup_delete: bool,
    /// Optional real-process-termination synchronization point for child-process crash tests:
    /// when the transaction reaches `halt_at_phase`, writes `ready_signal_file` and blocks
    /// until the parent test calls `TerminateProcess` (`child.kill()`).
    pub halt_at_phase: Option<TxPhase>,
    pub ready_signal_file: Option<PathBuf>,
}

fn default_app_dir() -> Result<PathBuf, String> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .ok_or_else(|| {
            "Cannot determine Sigmath application directory for lifecycle locking.".into()
        })
}

fn resolve_app_dir(explicit: Option<&Path>) -> Result<PathBuf, String> {
    match explicit {
        Some(p) => Ok(p.to_path_buf()),
        None => default_app_dir(),
    }
}

pub fn expected_pin_string(
    kind: RuntimeKind,
    version_or_tc: &str,
    build_or_commit: &str,
) -> String {
    match kind {
        RuntimeKind::Python => format!("{version_or_tc}@{build_or_commit}"),
        RuntimeKind::Lean => format!("leanprover/lean4:v{version_or_tc}@{build_or_commit}"),
    }
}

fn format_path_preview(paths: &[String]) -> String {
    let preview: Vec<&str> = paths.iter().take(3).map(String::as_str).collect();
    if paths.len() > 3 {
        format!("{} (+{} more)", preview.join(", "), paths.len() - 3)
    } else {
        preview.join(", ")
    }
}

#[cfg(any(test, feature = "test-local-http"))]
fn maybe_halt_for_real_termination(ov: Option<&TestDownloadOverride>, phase: TxPhase) {
    if let Some(ov) = ov
        && ov.halt_at_phase == Some(phase)
        && let Some(ref signal_path) = ov.ready_signal_file
    {
        let _ = fs::write(signal_path, format!("{phase:?}\n"));
        loop {
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
    }
}

fn clean_work_download_dir(work_root: &Path, dl_dir: &Path) -> Result<(), String> {
    check_plain_chain(dl_dir).map_err(|e| e.to_string())?;
    match fs::read_dir(dl_dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(|e| e.to_string())?;
                let name = entry.file_name();
                if !matches!(name.to_str(), Some("runtime.tar.gz" | "runtime.tar.zst"))
                    || !entry.file_type().map_err(|e| e.to_string())?.is_file()
                {
                    return Err("Unexpected private download content; inspect manually".into());
                }
            }
        }
    }
    safe_remove_contained_dir(dl_dir, work_root)
        .map_err(|e| format!("cleanup download dir {}: {e}", dl_dir.display()))
}

#[cfg(test)]
pub(crate) fn halt_window(label: &str) {
    if std::env::var("SIGMATH_TEST_HALT_PHASE").as_deref() == Ok(label) {
        fs::write(std::env::var_os("SIGMATH_TEST_READY_FILE").unwrap(), label).unwrap();
        loop {
            std::thread::park();
        }
    }
}

fn verify_backup_owned_for_deletion(
    backup_dir: &Path,
    kind: RuntimeKind,
    pin_id: &str,
    archive: &str,
    expected_inventory_id: Option<&str>,
) -> Result<(), String> {
    match audit_runtime_ownership(backup_dir, kind, pin_id, Some(archive), false) {
        OwnershipAudit::NotPresentOrEmpty if expected_inventory_id.is_none() => Ok(()),
        OwnershipAudit::NotPresentOrEmpty => Err("backup inventory missing".into()),
        OwnershipAudit::OwnedComplete { inventory_id, .. } => {
            if Some(inventory_id.as_str()) != expected_inventory_id {
                return Err("backup inventory identity mismatch".into());
            }
            Ok(())
        }
        OwnershipAudit::UnownedContentFound { unexpected_paths } => Err(format!(
            "backup contains unowned files/directories ({}); refusing deletion",
            format_path_preview(&unexpected_paths)
        )),
        OwnershipAudit::LegacyMarkerAmbiguous {
            version,
            managed_by,
        } => Err(format!(
            "backup uses legacy v{version} marker ({managed_by}) without recursive inventory; refusing deletion"
        )),
        OwnershipAudit::UnsafeFilesystemObject { path, reason } => Err(format!(
            "unsafe filesystem object in backup ({path}): {reason}"
        )),
        OwnershipAudit::UnmanagedOrInvalidMarker { reason } => Err(format!(
            "backup lacks valid v3 ownership inventory: {reason}"
        )),
    }
}

/// Inspects the truthful cryptographically verified state and ownership status of a runtime
/// WITHOUT any network activity. NEVER labels a runtime `Ready` merely because an executable exists.
pub fn inspect_runtime(local_app_data: &Path, kind: RuntimeKind) -> RuntimeInspection {
    let manifest = match load_provisioning_manifest() {
        Ok(m) => m,
        Err(e) => {
            return RuntimeInspection {
                kind,
                display_name: kind.display_name().to_owned(),
                phase: ProvisioningPhase::Failed,
                status_label: ProvisioningPhase::Failed.label().to_owned(),
                detail: format!("Embedded manifest error: {e}"),
                target_dir: String::new(),
                path_length_ok: false,
                staging_remnants: Vec::new(),
                backup_remnants: Vec::new(),
                unjournaled_remnants: Vec::new(),
                managed_marker_present: false,
                ownership_status: "manifest_error".into(),
                active_tx_phase: None,
                recovery_required: false,
            };
        }
    };
    let pin = manifest.pin(kind);
    let parent = runtime_parent_dir(local_app_data, kind);
    let target = parent.join(&pin.install_subdir);
    let pin_id = expected_pin_string(
        kind,
        match kind {
            RuntimeKind::Python => &pin.install_subdir,
            RuntimeKind::Lean => &pin.version,
        },
        &pin.build_or_commit,
    );
    let path_check =
        check_path_length_budget(&target, pin.max_relative_path_chars, &pin.display_name);
    let path_length_ok = path_check.is_ok();

    if let Err(e) = check_plain_chain(local_app_data) {
        return RuntimeInspection {
            kind,
            display_name: pin.display_name.clone(),
            phase: ProvisioningPhase::Failed,
            status_label: ProvisioningPhase::Failed.label().to_owned(),
            detail: format!("Unsafe LOCALAPPDATA path: {e}"),
            target_dir: target.display().to_string(),
            path_length_ok,
            staging_remnants: Vec::new(),
            backup_remnants: Vec::new(),
            unjournaled_remnants: Vec::new(),
            managed_marker_present: false,
            ownership_status: "unsafe_object".into(),
            active_tx_phase: None,
            recovery_required: false,
        };
    }

    let journal_load = load_journal(
        &parent,
        kind,
        &pin_id,
        &target,
        &local_app_data.join("Sigmath").join("work"),
        &pin.archive_sha256,
    );
    let active_journal = match &journal_load {
        JournalLoad::Valid(j) => Some(j.as_ref()),
        _ => None,
    };
    let unjournaled_remnants =
        find_unjournaled_remnants(&parent, &pin.install_subdir, active_journal);

    let mut staging_remnants = Vec::new();
    let mut backup_remnants = Vec::new();
    if let Some(j) = active_journal {
        if j.staging_path(&parent).exists() {
            staging_remnants.push(j.staging_dir_name.clone());
        }
        if j.backup_path(&parent).exists() {
            backup_remnants.push(j.backup_dir_name.clone());
        }
    }

    if let JournalLoad::Corrupt(err) = journal_load {
        return RuntimeInspection {
            kind,
            display_name: pin.display_name.clone(),
            phase: ProvisioningPhase::RecoveryRequired,
            status_label: ProvisioningPhase::RecoveryRequired.label().to_owned(),
            detail: format!(
                "Corrupt transaction journal in {} ({err}); inspect directory manually before retrying.",
                parent.display()
            ),
            target_dir: target.display().to_string(),
            path_length_ok,
            staging_remnants,
            backup_remnants,
            unjournaled_remnants,
            managed_marker_present: false,
            ownership_status: "corrupt_journal".into(),
            active_tx_phase: None,
            recovery_required: true,
        };
    }

    if !unjournaled_remnants.is_empty() {
        return RuntimeInspection {
            kind,
            display_name: pin.display_name.clone(),
            phase: ProvisioningPhase::RecoveryRequired,
            status_label: ProvisioningPhase::RecoveryRequired.label().to_owned(),
            detail: format!(
                "Unjournaled staging/backup directories found ({}); refusing automatic deletion. Inspect or move them manually.",
                unjournaled_remnants.join(", ")
            ),
            target_dir: target.display().to_string(),
            path_length_ok,
            staging_remnants,
            backup_remnants,
            unjournaled_remnants,
            managed_marker_present: false,
            ownership_status: "unjournaled_remnant".into(),
            active_tx_phase: active_journal.map(|j| j.phase),
            recovery_required: true,
        };
    }

    if let Some(j) = active_journal
        && j.phase != TxPhase::Completed
    {
        let cleanup_note = j
            .cleanup_error
            .as_ref()
            .map(|e| format!(" Last cleanup error: {e}"))
            .unwrap_or_default();
        return RuntimeInspection {
            kind,
            display_name: pin.display_name.clone(),
            phase: ProvisioningPhase::RecoveryRequired,
            status_label: ProvisioningPhase::RecoveryRequired.label().to_owned(),
            detail: format!(
                "Interrupted transaction {} at phase {:?}.{cleanup_note} Enable explicit Recovery to reconcile safely.",
                j.tx_id, j.phase
            ),
            target_dir: target.display().to_string(),
            path_length_ok,
            staging_remnants,
            backup_remnants,
            unjournaled_remnants,
            managed_marker_present: false,
            ownership_status: "interrupted_transaction".into(),
            active_tx_phase: Some(j.phase),
            recovery_required: true,
        };
    }

    // No active journal and no unjournaled remnants: inspect target content integrity + recursive ownership.
    let audit = audit_runtime_ownership(&target, kind, &pin_id, Some(&pin.archive_sha256), false);
    match audit {
        OwnershipAudit::NotPresentOrEmpty => {
            if let Err(path_err) = path_check {
                return RuntimeInspection {
                    kind,
                    display_name: pin.display_name.clone(),
                    phase: ProvisioningPhase::Failed,
                    status_label: ProvisioningPhase::Failed.label().to_owned(),
                    detail: path_err,
                    target_dir: target.display().to_string(),
                    path_length_ok: false,
                    staging_remnants,
                    backup_remnants,
                    unjournaled_remnants,
                    managed_marker_present: false,
                    ownership_status: "not_present".into(),
                    active_tx_phase: None,
                    recovery_required: false,
                };
            }
            RuntimeInspection {
                kind,
                display_name: pin.display_name.clone(),
                phase: ProvisioningPhase::NotInstalled,
                status_label: ProvisioningPhase::NotInstalled.label().to_owned(),
                detail: "Not installed in LocalAppData.".into(),
                target_dir: target.display().to_string(),
                path_length_ok: true,
                staging_remnants,
                backup_remnants,
                unjournaled_remnants,
                managed_marker_present: false,
                ownership_status: "not_present".into(),
                active_tx_phase: None,
                recovery_required: false,
            }
        }
        OwnershipAudit::UnsafeFilesystemObject { path, reason } => RuntimeInspection {
            kind,
            display_name: pin.display_name.clone(),
            phase: ProvisioningPhase::Failed,
            status_label: ProvisioningPhase::Failed.label().to_owned(),
            detail: format!("Unsafe filesystem object at {path}: {reason}; refused for safety."),
            target_dir: target.display().to_string(),
            path_length_ok,
            staging_remnants,
            backup_remnants,
            unjournaled_remnants,
            managed_marker_present: false,
            ownership_status: "unsafe_object".into(),
            active_tx_phase: None,
            recovery_required: false,
        },
        other_audit => {
            let (managed_marker_present, ownership_status) = match &other_audit {
                OwnershipAudit::OwnedComplete { .. } => (true, "owned_v3".to_owned()),
                OwnershipAudit::UnownedContentFound { .. } => (true, "unowned_content".to_owned()),
                OwnershipAudit::LegacyMarkerAmbiguous { .. } => {
                    (true, "legacy_ambiguous".to_owned())
                }
                OwnershipAudit::UnmanagedOrInvalidMarker { .. } => (false, "unmanaged".to_owned()),
                _ => (false, "unknown".to_owned()),
            };

            match verify_runtime_dir(kind, &target) {
                Ok(()) => {
                    if let Err(path_err) = path_check {
                        return RuntimeInspection {
                            kind,
                            display_name: pin.display_name.clone(),
                            phase: ProvisioningPhase::Failed,
                            status_label: ProvisioningPhase::Failed.label().to_owned(),
                            detail: path_err,
                            target_dir: target.display().to_string(),
                            path_length_ok: false,
                            staging_remnants,
                            backup_remnants,
                            unjournaled_remnants,
                            managed_marker_present,
                            ownership_status,
                            active_tx_phase: None,
                            recovery_required: false,
                        };
                    }
                    let ownership_note = match &other_audit {
                        OwnershipAudit::OwnedComplete { .. } => String::new(),
                        OwnershipAudit::LegacyMarkerAmbiguous { version, .. } => format!(
                            " (legacy v{version} marker: reusable, destructive auto-removal disabled)"
                        ),
                        OwnershipAudit::UnownedContentFound { unexpected_paths } => format!(
                            " (contains unowned files such as {}; destructive repair/uninstall disabled)",
                            format_path_preview(unexpected_paths)
                        ),
                        OwnershipAudit::UnmanagedOrInvalidMarker { .. } => {
                            " (unmanaged directory: reusable, destructive removal disabled)".into()
                        }
                        _ => String::new(),
                    };
                    RuntimeInspection {
                        kind,
                        display_name: pin.display_name.clone(),
                        phase: ProvisioningPhase::Ready,
                        status_label: ProvisioningPhase::Ready.label().to_owned(),
                        detail: format!(
                            "Verified {} ({}).{ownership_note}",
                            pin.display_name,
                            &pin.build_or_commit[..pin.build_or_commit.len().min(12)]
                        ),
                        target_dir: target.display().to_string(),
                        path_length_ok: true,
                        staging_remnants,
                        backup_remnants,
                        unjournaled_remnants,
                        managed_marker_present,
                        ownership_status,
                        active_tx_phase: None,
                        recovery_required: false,
                    }
                }
                Err(verify_err) => match other_audit {
                    OwnershipAudit::OwnedComplete { .. } => RuntimeInspection {
                        kind,
                        display_name: pin.display_name.clone(),
                        phase: ProvisioningPhase::RecoveryRequired,
                        status_label: ProvisioningPhase::RecoveryRequired.label().to_owned(),
                        detail: format!(
                            "Verified-ownership managed runtime failed content check ({verify_err}). Enable explicit Recovery to repair transactionally."
                        ),
                        target_dir: target.display().to_string(),
                        path_length_ok,
                        staging_remnants,
                        backup_remnants,
                        unjournaled_remnants,
                        managed_marker_present: true,
                        ownership_status,
                        active_tx_phase: None,
                        recovery_required: true,
                    },
                    OwnershipAudit::UnownedContentFound { unexpected_paths } => RuntimeInspection {
                        kind,
                        display_name: pin.display_name.clone(),
                        phase: ProvisioningPhase::Failed,
                        status_label: ProvisioningPhase::Failed.label().to_owned(),
                        detail: format!(
                            "Runtime directory contains unowned user files ({}); refusing automatic replacement to preserve your data.",
                            format_path_preview(&unexpected_paths)
                        ),
                        target_dir: target.display().to_string(),
                        path_length_ok,
                        staging_remnants,
                        backup_remnants,
                        unjournaled_remnants,
                        managed_marker_present: true,
                        ownership_status,
                        active_tx_phase: None,
                        recovery_required: false,
                    },
                    OwnershipAudit::LegacyMarkerAmbiguous {
                        version,
                        managed_by,
                    } => RuntimeInspection {
                        kind,
                        display_name: pin.display_name.clone(),
                        phase: ProvisioningPhase::Failed,
                        status_label: ProvisioningPhase::Failed.label().to_owned(),
                        detail: format!(
                            "Damaged runtime uses legacy v{version} marker ({managed_by}) without a recursive file inventory; refusing automatic deletion. Inspect or move {} manually.",
                            target.display()
                        ),
                        target_dir: target.display().to_string(),
                        path_length_ok,
                        staging_remnants,
                        backup_remnants,
                        unjournaled_remnants,
                        managed_marker_present: true,
                        ownership_status,
                        active_tx_phase: None,
                        recovery_required: false,
                    },
                    OwnershipAudit::UnmanagedOrInvalidMarker { reason } => RuntimeInspection {
                        kind,
                        display_name: pin.display_name.clone(),
                        phase: ProvisioningPhase::Failed,
                        status_label: ProvisioningPhase::Failed.label().to_owned(),
                        detail: format!(
                            "Unmanaged or unknown non-empty directory at {} ({reason}); refused to protect existing files.",
                            target.display()
                        ),
                        target_dir: target.display().to_string(),
                        path_length_ok,
                        staging_remnants,
                        backup_remnants,
                        unjournaled_remnants,
                        managed_marker_present: false,
                        ownership_status,
                        active_tx_phase: None,
                        recovery_required: false,
                    },
                    OwnershipAudit::NotPresentOrEmpty
                    | OwnershipAudit::UnsafeFilesystemObject { .. } => unreachable!(),
                },
            }
        }
    }
}

/// Provisions (or verifies & reuses, or recovers) a single pinned runtime transactionally.
pub fn provision_runtime(
    opts: &ProvisionOptions,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(ProgressEvent),
) -> ProvisionResult {
    let emit = |cb: &mut dyn FnMut(ProgressEvent),
                phase: ProvisioningPhase,
                percent: u8,
                detail: String| {
        cb(ProgressEvent {
            kind: opts.kind,
            phase,
            percent,
            detail,
        });
    };

    let manifest = match load_provisioning_manifest() {
        Ok(m) => m,
        Err(e) => {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "failed".into(),
                target_dir: String::new(),
                detail: format!("Embedded manifest invalid: {e}"),
            };
        }
    };
    let pin = manifest.pin(opts.kind);
    let parent = runtime_parent_dir(&opts.local_app_data, opts.kind);
    let target = parent.join(&pin.install_subdir);
    let target_str = target.display().to_string();
    let pin_id = expected_pin_string(
        opts.kind,
        match opts.kind {
            RuntimeKind::Python => &pin.install_subdir,
            RuntimeKind::Lean => &pin.version,
        },
        &pin.build_or_commit,
    );

    if !opts.consent {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "consent_required".into(),
            target_dir: target_str,
            detail: "Explicit user consent is required before downloading or modifying runtimes."
                .into(),
        };
    }

    if let Err(e) = check_plain_chain(&opts.local_app_data) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "failed".into(),
            target_dir: target_str,
            detail: format!("Unsafe LOCALAPPDATA path: {e}"),
        };
    }

    // 1. Acquire ordered shared Windows lifecycle lock (`AppLock(Shared)` -> `RuntimeLock(Exclusive)`).
    let app_dir = match resolve_app_dir(opts.app_dir.as_deref()) {
        Ok(d) => d,
        Err(msg) => {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "locked".into(),
                target_dir: target_str,
                detail: msg,
            };
        }
    };
    let _lifecycle = match LifecycleGuard::for_runtime_mutation(&app_dir, &opts.local_app_data) {
        Ok(guard) => guard,
        Err(err) => {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "locked".into(),
                target_dir: target_str,
                detail: err.to_string(),
            };
        }
    };

    // 2. Secondary defensive process snapshot check (never primary mutual exclusion; never kills).
    if !opts.skip_active_host_check
        && let Err(msg) = assert_no_active_host_or_runtime(&opts.local_app_data)
    {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "host_active".into(),
            target_dir: target_str,
            detail: msg,
        };
    }

    // 3. Enforce Windows path-length safety (critical for Lean 4.35.0) BEFORE downloading anything.
    if let Err(msg) =
        check_path_length_budget(&target, pin.max_relative_path_chars, &pin.display_name)
    {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "path_too_long".into(),
            target_dir: target_str,
            detail: msg,
        };
    }

    if let Err(e) = ensure_plain_dir_chain(&parent) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "failed".into(),
            target_dir: target_str,
            detail: format!("Cannot prepare runtime parent directory: {e}"),
        };
    }

    let work_root = opts.local_app_data.join("Sigmath").join("work");

    let (
        dl_url,
        dl_expected_bytes,
        dl_expected_sha256,
        allow_http,
        strip_prefix,
        skip_content_verify,
        fail_before_promote,
        crash_after_backup,
        crash_after_promote,
    ) = {
        #[cfg(any(test, feature = "test-local-http"))]
        {
            if let Some(ref ov) = opts.test_override {
                (
                    ov.url.as_str(),
                    ov.expected_bytes,
                    ov.expected_sha256.as_str(),
                    true,
                    ov.strip_prefix
                        .clone()
                        .unwrap_or_else(|| pin.strip_prefix.clone()),
                    ov.skip_runtime_content_verify,
                    ov.fail_before_promote,
                    ov.simulate_crash_after_backup,
                    ov.simulate_crash_after_promote_before_backup_delete,
                )
            } else {
                (
                    pin.archive_url.as_str(),
                    pin.archive_bytes,
                    pin.archive_sha256.as_str(),
                    false,
                    pin.strip_prefix.clone(),
                    false,
                    false,
                    false,
                    false,
                )
            }
        }
        #[cfg(not(any(test, feature = "test-local-http")))]
        {
            (
                pin.archive_url.as_str(),
                pin.archive_bytes,
                pin.archive_sha256.as_str(),
                false,
                pin.strip_prefix.clone(),
                false,
                false,
                false,
                false,
            )
        }
    };

    // 4. Load transaction journal and REFUSE any unjournaled prefix-matching sibling directories!
    let existing_journal = match load_journal(
        &parent,
        opts.kind,
        &pin_id,
        &target,
        &work_root,
        dl_expected_sha256,
    ) {
        JournalLoad::Absent => None,
        JournalLoad::Valid(j) => Some(*j),
        JournalLoad::Corrupt(err) => {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "corrupt_journal".into(),
                target_dir: target_str,
                detail: format!(
                    "Corrupt transaction journal detected ({err}); refusing automatic mutation."
                ),
            };
        }
    };

    let unjournaled =
        find_unjournaled_remnants(&parent, &pin.install_subdir, existing_journal.as_ref());
    if !unjournaled.is_empty() {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::RecoveryRequired,
            action: "refused_unjournaled_remnant".into(),
            target_dir: target_str,
            detail: format!(
                "Refusing to delete unjournaled sibling directories ({}); inspect or move them manually before provisioning.",
                unjournaled.join(", ")
            ),
        };
    }

    // 5. Reconcile any interrupted journaled transaction deterministically before starting a new one.
    let recovery_error = |detail: String| ProvisionResult {
        kind: opts.kind,
        phase: ProvisioningPhase::RecoveryRequired,
        action: "cleanup_pending".into(),
        target_dir: target_str.clone(),
        detail,
    };
    let verify_promoted = |journal: &TransactionJournal| -> Result<(), String> {
        match audit_runtime_ownership(&target, opts.kind, &pin_id, Some(dl_expected_sha256), true) {
            OwnershipAudit::OwnedComplete {
                inventory_id,
                modified_owned_files,
                missing_owned_files,
                ..
            } if Some(&inventory_id) == journal.staging_inventory_id.as_ref()
                && modified_owned_files.is_empty()
                && missing_owned_files.is_empty() => {}
            _ => {
                return Err(
                    "Promoted target failed its recorded inventory; preserving backup".into(),
                );
            }
        }
        if !skip_content_verify {
            verify_runtime_dir(opts.kind, &target)?;
        }
        Ok(())
    };
    if let Some(mut j) = existing_journal {
        let stage = j.staging_path(&parent);
        let backup = j.backup_path(&parent);
        let download = work_root.join(format!("prov-{}-{}", opts.kind.as_str(), j.tx_id));
        let mut reconcile = || -> Result<bool, String> {
            let exists = |path: &Path| path.try_exists().map_err(|e| e.to_string());
            let (t, s, b) = (exists(&target)?, exists(&stage)?, exists(&backup)?);
            // StagingVerified records intent before either rename. Identify the installed
            // generation independently before removing the only other recoverable copy.
            let early = matches!(
                j.phase,
                TxPhase::DownloadStarted | TxPhase::ArchiveVerified | TxPhase::ExtractionStarted
            );
            if (j.phase == TxPhase::Completed && (b || s))
                || (b && j.backup_inventory_id.is_none())
                || (s && matches!(j.phase, TxPhase::DownloadStarted | TxPhase::ArchiveVerified))
            {
                return Err("Unexpected directory for transaction phase".into());
            }
            let promoted = matches!(
                j.phase,
                TxPhase::Promoted | TxPhase::BackupCleanupPending | TxPhase::Completed
            ) || (!early && t && !s && (b || j.backup_inventory_id.is_none()));
            if promoted {
                if !opts.recover || !t || s {
                    return Err(
                        "Promoted topology requires explicit recovery and an intact target".into(),
                    );
                }
                verify_promoted(&j)?;
                if b {
                    // A crash after unlinking the marker can leave just an empty directory.
                    // remove_dir can only succeed on an empty directory.
                    if j.phase == TxPhase::BackupCleanupPending
                        && fs::read_dir(&backup)
                            .map_err(|e| e.to_string())?
                            .next()
                            .is_none()
                    {
                        fs::remove_dir(&backup).map_err(|e| e.to_string())?;
                    } else {
                        verify_backup_owned_for_deletion(
                            &backup,
                            opts.kind,
                            &pin_id,
                            dl_expected_sha256,
                            j.backup_inventory_id.as_deref(),
                        )?;
                        j.set_phase(TxPhase::BackupCleanupPending, &parent)
                            .map_err(|e| e.to_string())?;
                        safe_remove_contained_dir(&backup, &parent).map_err(|e| e.to_string())?;
                    }
                }
            } else if b {
                if early || !opts.recover || t {
                    return Err("Ambiguous backup topology; inspect manually".into());
                }
                verify_backup_owned_for_deletion(
                    &backup,
                    opts.kind,
                    &pin_id,
                    dl_expected_sha256,
                    j.backup_inventory_id.as_deref(),
                )?;
                // Restore the prior generation before retiring its journal. The same
                // inventory identifies the restored target if this recovery is interrupted.
                fs::rename(&backup, &target).map_err(|e| format!("backup restore failed: {e}"))?;
                #[cfg(test)]
                halt_window("backup_restored");
            } else if let Some(expected) = &j.backup_inventory_id {
                if !t {
                    return Err("Original runtime and backup both missing".into());
                }
                verify_backup_owned_for_deletion(
                    &target,
                    opts.kind,
                    &pin_id,
                    dl_expected_sha256,
                    Some(expected),
                )?;
            } else if t
                && fs::read_dir(&target)
                    .map_err(|e| e.to_string())?
                    .next()
                    .is_some()
            {
                return Err("Unexpected pre-promotion target".into());
            }
            if s && j.staging_inventory_id.is_some() {
                verify_backup_owned_for_deletion(
                    &stage,
                    opts.kind,
                    &pin_id,
                    dl_expected_sha256,
                    j.staging_inventory_id.as_deref(),
                )?;
            }
            if s {
                safe_remove_contained_dir(&stage, &parent).map_err(|e| e.to_string())?;
            }
            clean_work_download_dir(&work_root, &download)?;
            remove_journal_if_present(&parent).map_err(|e| e.to_string())?;
            Ok(promoted)
        };
        match reconcile() {
            Ok(true) => {
                return ProvisionResult {
                    kind: opts.kind,
                    phase: ProvisioningPhase::Ready,
                    action: "recovered_cleanup".into(),
                    target_dir: target_str,
                    detail: "Verified promoted runtime and completed pending cleanup.".into(),
                };
            }
            Ok(false) => {}
            Err(e) => {
                let _ = j.set_cleanup_error(e.clone(), &parent);
                return recovery_error(e);
            }
        }
    }

    // 6. Inspect existing `target`: reuse cryptographically valid installs; enforce STRICT recursive
    //    v3 ownership preflight BEFORE any destructive replacement!
    let mut existing_needs_swap = false;
    let mut existing_inventory_id: Option<String> = None;

    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
            || !meta.is_dir()
        {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "refused_reparse".into(),
                target_dir: target_str,
                detail: "Refusing symlink, junction, or non-directory at runtime target.".into(),
            };
        }
        let is_empty = fs::read_dir(&target)
            .map(|mut rd| rd.next().is_none())
            .unwrap_or(false);
        if !is_empty {
            if verify_runtime_dir(opts.kind, &target).is_ok() {
                emit(
                    &mut on_progress,
                    ProvisioningPhase::Ready,
                    100,
                    format!("Reused already-verified {}.", pin.display_name),
                );
                return ProvisionResult {
                    kind: opts.kind,
                    phase: ProvisioningPhase::Ready,
                    action: "reused".into(),
                    target_dir: target_str,
                    detail: format!(
                        "Already installed and cryptographically verified ({}).",
                        pin.display_name
                    ),
                };
            }
            // Existing non-empty directory failed verification. Complete FULL recursive ownership audit!
            match audit_runtime_ownership(
                &target,
                opts.kind,
                &pin_id,
                Some(dl_expected_sha256),
                true,
            ) {
                OwnershipAudit::NotPresentOrEmpty => {
                    existing_needs_swap = true;
                }
                OwnershipAudit::UnsafeFilesystemObject { path, reason } => {
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "refused_reparse".into(),
                        target_dir: target_str,
                        detail: format!(
                            "Refusing unsafe filesystem object inside target ({path}): {reason}."
                        ),
                    };
                }
                OwnershipAudit::UnownedContentFound { unexpected_paths } => {
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "refused_unowned_content".into(),
                        target_dir: target_str,
                        detail: format!(
                            "Refusing replacement: unowned user files/directories found inside runtime directory ({}). Your files were preserved.",
                            format_path_preview(&unexpected_paths)
                        ),
                    };
                }
                OwnershipAudit::LegacyMarkerAmbiguous {
                    version,
                    managed_by,
                } => {
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "refused_legacy_marker".into(),
                        target_dir: target_str.clone(),
                        detail: format!(
                            "Refusing destructive replacement of legacy v{version} runtime ({managed_by}) at {target_str}: no verified recursive ownership inventory exists. Move or remove it manually after inspecting."
                        ),
                    };
                }
                OwnershipAudit::UnmanagedOrInvalidMarker { reason } => {
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "refused_unmanaged".into(),
                        target_dir: target_str.clone(),
                        detail: format!(
                            "Refusing to modify unknown or unmanaged non-empty directory at {target_str} ({reason})."
                        ),
                    };
                }
                OwnershipAudit::OwnedComplete { inventory_id, .. } => {
                    if !opts.recover {
                        return ProvisionResult {
                            kind: opts.kind,
                            phase: ProvisioningPhase::RecoveryRequired,
                            action: "recovery_required".into(),
                            target_dir: target_str,
                            detail: format!(
                                "Existing managed {} installation failed verification (zero unowned files detected). Enable explicit Recovery to replace it transactionally.",
                                pin.display_name
                            ),
                        };
                    }
                    existing_needs_swap = true;
                    existing_inventory_id = Some(inventory_id);
                }
            }
        } else if let Err(e) = fs::remove_dir(&target) {
            return recovery_error(format!("Cannot remove empty runtime destination: {e}"));
        }
    }

    // 7. Preflight free disk space BEFORE downloading or allocating staging directories.
    let required_free = {
        #[cfg(any(test, feature = "test-local-http"))]
        {
            if opts.test_override.is_some() {
                64 * 1024 * 1024
            } else {
                pin.required_free_bytes
            }
        }
        #[cfg(not(any(test, feature = "test-local-http")))]
        {
            pin.required_free_bytes
        }
    };
    if let Err(e) = check_free_disk_space(&parent, required_free) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "disk_full".into(),
            target_dir: target_str,
            detail: e.to_string(),
        };
    }
    if let Err(e) = check_free_disk_space(
        &work_root,
        pin.archive_bytes.saturating_add(32 * 1024 * 1024),
    ) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "disk_full".into(),
            target_dir: target_str,
            detail: e.to_string(),
        };
    }

    // 9. Create private download dir + persist durable transaction journal (`DownloadStarted`).
    if let Err(e) = create_private_dir(&work_root) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "failed".into(),
            target_dir: target_str,
            detail: format!("Cannot prepare private work root: {e}"),
        };
    }
    let mut journal = match TransactionJournal::new(
        opts.kind,
        &pin_id,
        dl_expected_sha256,
        &parent,
        &target,
        &work_root,
    ) {
        Ok(j) => j,
        Err(e) => {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "failed".into(),
                target_dir: target_str,
                detail: format!("Cannot initialize transaction journal: {e}"),
            };
        }
    };
    let dl_dir = work_root.join(format!("prov-{}-{}", opts.kind.as_str(), journal.tx_id));
    journal.backup_inventory_id = existing_inventory_id.clone();

    for path in [
        &dl_dir,
        &journal.staging_path(&parent),
        &journal.backup_path(&parent),
    ] {
        if !matches!(fs::symlink_metadata(path), Err(ref err) if err.kind() == io::ErrorKind::NotFound)
        {
            return recovery_error(format!(
                "Transaction path is occupied or inaccessible: {}",
                path.display()
            ));
        }
    }
    if let Err(e) = write_journal_atomic(&parent, &journal) {
        return recovery_error(format!("Cannot persist initial transaction journal: {e}"));
    }
    if let Err(e) = create_private_dir(&dl_dir) {
        return recovery_error(format!("Cannot create private download directory: {e}"));
    }

    #[cfg(any(test, feature = "test-local-http"))]
    maybe_halt_for_real_termination(opts.test_override.as_ref(), TxPhase::DownloadStarted);

    let archive_ext = if pin.archive_format == "tar.zst" {
        "tar.zst"
    } else {
        "tar.gz"
    };
    let archive_file = dl_dir.join(format!("runtime.{archive_ext}"));
    let stage_dir = journal.staging_path(&parent);
    let backup_dir = journal.backup_path(&parent);

    // Helper for clean abort before swap: cleans dl_dir & stage_dir and surfaces ANY cleanup error!
    let abort_before_swap = |journal: &mut TransactionJournal,
                             phase: ProvisioningPhase,
                             action: &str,
                             detail: String|
     -> ProvisionResult {
        let mut errs = Vec::new();
        if stage_dir.exists()
            && let Err(e) = safe_remove_contained_dir(&stage_dir, &parent)
        {
            errs.push(format!("staging cleanup: {e}"));
        }
        if let Err(e) = clean_work_download_dir(&work_root, &dl_dir) {
            errs.push(e);
        }
        if !errs.is_empty() {
            let joined = errs.join("; ");
            let _ = journal.set_cleanup_error(joined.clone(), &parent);
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "cleanup_pending".into(),
                target_dir: target_str.clone(),
                detail: format!("{detail} Additionally, cleanup failed ({joined})."),
            };
        }
        if let Err(e) = remove_journal_if_present(&parent) {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "cleanup_pending".into(),
                target_dir: target_str.clone(),
                detail: format!("{detail} Additionally, removing journal failed: {e}"),
            };
        }
        ProvisionResult {
            kind: opts.kind,
            phase,
            action: action.into(),
            target_dir: target_str.clone(),
            detail,
        }
    };

    // 10. Phase: Downloading
    let allowed_host_refs: Vec<&str> = pin.allowed_hosts.iter().map(String::as_str).collect();
    let dl_spec = DownloadSpec {
        url: dl_url,
        allowed_hosts: &allowed_host_refs,
        expected_bytes: dl_expected_bytes,
        expected_sha256: dl_expected_sha256,
        allow_loopback_http: allow_http,
    };

    emit(
        &mut on_progress,
        ProvisioningPhase::Downloading,
        0,
        format!("Downloading {}...", pin.display_name),
    );

    let mut last_pct: u8 = 0;
    let dl_res = download_pinned_archive(&dl_spec, &archive_file, cancel, |done, total| {
        let pct = done
            .saturating_mul(55)
            .checked_div(total)
            .unwrap_or(0)
            .min(55) as u8;
        if pct != last_pct || done == total {
            last_pct = pct;
            let done_mb = done as f64 / (1024.0 * 1024.0);
            let total_mb = total as f64 / (1024.0 * 1024.0);
            emit(
                &mut on_progress,
                ProvisioningPhase::Downloading,
                pct,
                format!("Downloading ({done_mb:.1} / {total_mb:.1} MiB)..."),
            );
        }
    });

    let dl_info = match dl_res {
        Ok(info) => info,
        Err(DownloadError::Cancelled) => {
            emit(
                &mut on_progress,
                ProvisioningPhase::Cancelled,
                0,
                "Download cancelled. Existing runtimes were not modified.".into(),
            );
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Cancelled,
                "cancelled",
                "Download cancelled safely; existing installations preserved.".into(),
            );
        }
        Err(err) => {
            emit(
                &mut on_progress,
                ProvisioningPhase::Failed,
                0,
                err.to_string(),
            );
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Failed,
                "download_failed",
                err.to_string(),
            );
        }
    };

    // 11. Phase: ArchiveVerified
    if let Err(e) = journal.set_phase(TxPhase::ArchiveVerified, &parent) {
        return abort_before_swap(
            &mut journal,
            ProvisioningPhase::Failed,
            "journal_failed",
            format!("Failed to persist ArchiveVerified journal state: {e}"),
        );
    }

    emit(
        &mut on_progress,
        ProvisioningPhase::Verifying,
        60,
        format!(
            "Archive verified ({} bytes, SHA-256 {}...).",
            dl_info.bytes,
            &dl_info.sha256[..12]
        ),
    );

    #[cfg(any(test, feature = "test-local-http"))]
    maybe_halt_for_real_termination(opts.test_override.as_ref(), TxPhase::ArchiveVerified);

    if cancel.load(Ordering::Relaxed) {
        return abort_before_swap(
            &mut journal,
            ProvisioningPhase::Cancelled,
            "cancelled",
            "Provisioning cancelled before extraction.".into(),
        );
    }

    // 12. Phase: ExtractionStarted -> Bounded streaming extraction + per-file SHA-256 capture.
    if let Err(e) = journal.set_phase(TxPhase::ExtractionStarted, &parent) {
        return abort_before_swap(
            &mut journal,
            ProvisioningPhase::Failed,
            "journal_failed",
            format!("Failed to persist ExtractionStarted journal state: {e}"),
        );
    }

    let format = if pin.archive_format == "tar.zst" {
        ArchiveFormat::TarZst
    } else {
        ArchiveFormat::TarGz
    };
    let limits = ExtractionLimits {
        strip_prefix,
        max_entries: pin.max_entries,
        max_expanded_bytes: pin.max_expanded_bytes,
        max_single_file_bytes: pin.max_single_file_bytes,
    };

    emit(
        &mut on_progress,
        ProvisioningPhase::Extracting,
        62,
        format!(
            "Extracting {} into journaled staging folder...",
            pin.display_name
        ),
    );

    let extract_res = extract_verified_archive(
        &archive_file,
        format,
        &stage_dir,
        &limits,
        cancel,
        |files, bytes| {
            let pct =
                62 + ((bytes.saturating_mul(25)) / pin.max_expanded_bytes.max(1)).min(25) as u8;
            let mb = bytes as f64 / (1024.0 * 1024.0);
            emit(
                &mut on_progress,
                ProvisioningPhase::Extracting,
                pct,
                format!("Extracting ({files} files, {mb:.1} MiB)..."),
            );
        },
    );

    #[cfg(any(test, feature = "test-local-http"))]
    maybe_halt_for_real_termination(opts.test_override.as_ref(), TxPhase::ExtractionStarted);

    let mut extract_report = match extract_res {
        Ok(rep) => rep,
        Err(ExtractError::Cancelled) => {
            emit(
                &mut on_progress,
                ProvisioningPhase::Cancelled,
                0,
                "Extraction cancelled. Staged files cleaned; existing runtime preserved.".into(),
            );
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Cancelled,
                "cancelled",
                "Extraction cancelled safely; existing installations preserved.".into(),
            );
        }
        Err(err) => {
            emit(
                &mut on_progress,
                ProvisioningPhase::Failed,
                0,
                err.to_string(),
            );
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Failed,
                "extract_failed",
                err.to_string(),
            );
        }
    };

    // Drop the downloaded archive immediately after extraction to minimize peak disk usage.
    let _ = fs::remove_file(&archive_file);

    // 13. Full cryptographic verification of extracted files BEFORE promotion.
    emit(
        &mut on_progress,
        ProvisioningPhase::Verifying,
        90,
        format!(
            "Verifying extracted {} binaries and manifest hashes...",
            pin.display_name
        ),
    );

    if !skip_content_verify {
        match opts.kind {
            RuntimeKind::Python => {
                if let Err(err) = verify_python_dir(&stage_dir, false) {
                    emit(&mut on_progress, ProvisioningPhase::Failed, 0, err.clone());
                    return abort_before_swap(
                        &mut journal,
                        ProvisioningPhase::Failed,
                        "verify_failed",
                        err,
                    );
                }
                let py_manifest = match load_python_spike_manifest() {
                    Ok(m) => m,
                    Err(e) => {
                        return abort_before_swap(
                            &mut journal,
                            ProvisioningPhase::Failed,
                            "verify_failed",
                            e.to_string(),
                        );
                    }
                };
                let build_content = format!("{}\n", py_manifest.build);
                let build_bytes = build_content.as_bytes();
                if let Err(e) = fs::write(stage_dir.join("BUILD"), build_bytes) {
                    return abort_before_swap(
                        &mut journal,
                        ProvisioningPhase::Failed,
                        "verify_failed",
                        format!("Failed to write Python BUILD marker: {e}"),
                    );
                }
                let build_sha = match sha256_bytes(build_bytes) {
                    Ok(s) => s,
                    Err(e) => {
                        return abort_before_swap(
                            &mut journal,
                            ProvisioningPhase::Failed,
                            "verify_failed",
                            format!("Failed to hash Python BUILD marker: {e}"),
                        );
                    }
                };
                // Record verified provisioner-written BUILD file explicitly in the v3 inventory!
                extract_report.owned_files.retain(|f| f.path != "build");
                extract_report.owned_files.push(OwnedFileRecord {
                    path: "build".to_owned(),
                    size: build_bytes.len() as u64,
                    sha256: build_sha,
                });
                if let Err(err) = verify_python_dir(&stage_dir, true) {
                    emit(&mut on_progress, ProvisioningPhase::Failed, 0, err.clone());
                    return abort_before_swap(
                        &mut journal,
                        ProvisioningPhase::Failed,
                        "verify_failed",
                        err,
                    );
                }
            }
            RuntimeKind::Lean => {
                if let Err(err) = verify_lean_dir(&stage_dir) {
                    emit(&mut on_progress, ProvisioningPhase::Failed, 0, err.clone());
                    return abort_before_swap(
                        &mut journal,
                        ProvisioningPhase::Failed,
                        "verify_failed",
                        err,
                    );
                }
            }
        }
    }

    // Build and persist strict recursive v3 ownership inventory strictly from verified extraction!
    let ownership_inv = match build_inventory_from_extraction(
        opts.kind,
        &pin_id,
        &dl_info.sha256,
        extract_report.owned_directories,
        extract_report.owned_files,
    ) {
        Ok(inv) => inv,
        Err(e) => {
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Failed,
                "marker_failed",
                format!("Failed to construct v3 ownership inventory: {e}"),
            );
        }
    };
    if let Err(e) = write_ownership_inventory(&stage_dir, &ownership_inv) {
        return abort_before_swap(
            &mut journal,
            ProvisioningPhase::Failed,
            "marker_failed",
            format!("Failed to write v3 ownership inventory: {e}"),
        );
    }

    journal.staging_inventory_id = Some(ownership_inv.inventory_id.clone());
    if let Err(e) = journal.set_phase(TxPhase::StagingVerified, &parent) {
        return abort_before_swap(
            &mut journal,
            ProvisioningPhase::Failed,
            "journal_failed",
            format!("Failed to persist StagingVerified journal state: {e}"),
        );
    }

    #[cfg(any(test, feature = "test-local-http"))]
    maybe_halt_for_real_termination(opts.test_override.as_ref(), TxPhase::StagingVerified);

    if cancel.load(Ordering::Relaxed) {
        return abort_before_swap(
            &mut journal,
            ProvisioningPhase::Cancelled,
            "cancelled",
            "Provisioning cancelled before final installation swap.".into(),
        );
    }

    // 14. Phase: Atomic promotion with durable journal transitions + explicit cleanup error surfacing.
    emit(
        &mut on_progress,
        ProvisioningPhase::Installing,
        95,
        format!(
            "Installing verified {} into LocalAppData...",
            pin.display_name
        ),
    );

    if existing_needs_swap {
        if let Err(e) = fs::rename(&target, &backup_dir) {
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Failed,
                "swap_failed",
                format!("Could not move existing managed runtime aside for swap: {e}"),
            );
        }
        #[cfg(test)]
        {
            halt_window("backup_renamed");
            crate::tests::on_backup_renamed(&target);
        }
        if let Err(e) = journal.set_phase(TxPhase::BackupMoved, &parent) {
            return recovery_error(format!(
                "Original moved to backup; journal update failed: {e}"
            ));
        }

        #[cfg(any(test, feature = "test-local-http"))]
        maybe_halt_for_real_termination(opts.test_override.as_ref(), TxPhase::BackupMoved);

        if crash_after_backup {
            // Test-only simulated crash: leave journal in BackupMoved + both backup & staging dirs.
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "simulated_crash_after_backup".into(),
                target_dir: target_str,
                detail: "Simulated abrupt termination between backup rename and promote rename."
                    .into(),
            };
        }

        let promote_res = if fail_before_promote {
            Err(io::Error::other("simulated promotion fault"))
        } else {
            fs::rename(&stage_dir, &target)
        };
        if let Err(e) = promote_res {
            let rollback = fs::rename(&backup_dir, &target);
            match rollback {
                Ok(()) => {
                    let detail = format!(
                        "Promotion failed ({e}); previous managed runtime was restored intact."
                    );
                    emit(
                        &mut on_progress,
                        ProvisioningPhase::Failed,
                        0,
                        detail.clone(),
                    );
                    return abort_before_swap(
                        &mut journal,
                        ProvisioningPhase::Failed,
                        "rolled_back",
                        detail,
                    );
                }
                Err(rb_err) => {
                    let detail = format!(
                        "Promotion failed ({e}) and rollback failed ({rb_err}); backup preserved at {}.",
                        backup_dir.display()
                    );
                    emit(
                        &mut on_progress,
                        ProvisioningPhase::RecoveryRequired,
                        0,
                        detail.clone(),
                    );
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::RecoveryRequired,
                        action: "rollback_failed".into(),
                        target_dir: target_str,
                        detail,
                    };
                }
            }
        }

        #[cfg(test)]
        halt_window("stage_renamed");
        if let Err(e) = journal.set_phase(TxPhase::Promoted, &parent) {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "cleanup_pending".into(),
                target_dir: target_str,
                detail: format!(
                    "New runtime promoted, but journal update failed ({e}); backup {} preserved.",
                    journal.backup_dir_name
                ),
            };
        }

        #[cfg(any(test, feature = "test-local-http"))]
        maybe_halt_for_real_termination(opts.test_override.as_ref(), TxPhase::Promoted);

        if crash_after_promote {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "simulated_crash_after_promote".into(),
                target_dir: target_str,
                detail: "Simulated abrupt termination after promotion before backup deletion."
                    .into(),
            };
        }

        if let Err(e) = verify_promoted(&journal) {
            return recovery_error(e);
        }
        if let Err(e) = journal.set_phase(TxPhase::BackupCleanupPending, &parent) {
            return recovery_error(e.to_string());
        }

        // Verify backup ownership before deletion & surface ANY cleanup failure explicitly!
        if let Err(own_err) = verify_backup_owned_for_deletion(
            &backup_dir,
            opts.kind,
            &pin_id,
            dl_expected_sha256,
            journal.backup_inventory_id.as_deref(),
        ) {
            let _ = journal.set_cleanup_error(own_err.clone(), &parent);
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "cleanup_pending".into(),
                target_dir: target_str,
                detail: format!(
                    "New runtime promoted, but backup {} failed recursive ownership verification ({own_err}); backup preserved.",
                    journal.backup_dir_name
                ),
            };
        }
        #[cfg(test)]
        halt_window("before_cleanup");
        if let Err(e) = safe_remove_contained_dir(&backup_dir, &parent) {
            let err_msg = format!("backup cleanup failed: {e}");
            let _ = journal.set_cleanup_error(err_msg.clone(), &parent);
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "cleanup_pending".into(),
                target_dir: target_str,
                detail: format!(
                    "New runtime promoted, but backup cleanup failed ({e}). Close locking handles and rerun Recovery."
                ),
            };
        }
    } else {
        if fail_before_promote {
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Failed,
                "promote_failed",
                "Simulated promotion fault before initial installation.".into(),
            );
        }
        if let Err(e) = fs::rename(&stage_dir, &target) {
            return abort_before_swap(
                &mut journal,
                ProvisioningPhase::Failed,
                "promote_failed",
                format!("Failed to promote verified runtime directory: {e}"),
            );
        }
        #[cfg(test)]
        halt_window("stage_renamed");
        if let Err(e) = journal.set_phase(TxPhase::Promoted, &parent) {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "cleanup_pending".into(),
                target_dir: target_str,
                detail: format!("New runtime promoted, but journal update failed: {e}"),
            };
        }
        #[cfg(any(test, feature = "test-local-http"))]
        maybe_halt_for_real_termination(opts.test_override.as_ref(), TxPhase::Promoted);
    }

    // Clean private temporary download directory; NEVER swallow cleanup errors!
    if let Err(err) = clean_work_download_dir(&work_root, &dl_dir) {
        let _ = journal.set_cleanup_error(err.clone(), &parent);
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::RecoveryRequired,
            action: "cleanup_pending".into(),
            target_dir: target_str,
            detail: format!("Runtime installed, but temporary download cleanup failed ({err})."),
        };
    }

    if let Err(e) = journal.set_phase(TxPhase::Completed, &parent) {
        return recovery_error(e.to_string());
    }
    if let Err(e) = remove_journal_if_present(&parent) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::RecoveryRequired,
            action: "cleanup_pending".into(),
            target_dir: target_str,
            detail: format!("Runtime installed, but removing completed journal failed ({e})."),
        };
    }

    let action = if existing_needs_swap || opts.recover {
        "recovered"
    } else {
        "installed"
    };
    let final_detail = format!(
        "Installed and verified {} ({} files).",
        pin.display_name, extract_report.files_extracted
    );
    emit(
        &mut on_progress,
        ProvisioningPhase::Ready,
        100,
        final_detail.clone(),
    );
    ProvisionResult {
        kind: opts.kind,
        phase: ProvisioningPhase::Ready,
        action: action.into(),
        target_dir: target_str,
        detail: final_detail,
    }
}

/// Explicitly removes ONLY a verified v3-owned managed runtime directory with zero unexpected
/// files, zero modified owned files, zero reparse points, and zero active/unjournaled remnants.
pub fn uninstall_managed_runtime(
    local_app_data: &Path,
    kind: RuntimeKind,
    confirm: bool,
    skip_active_host_check: bool,
) -> Result<String, String> {
    let app_dir = default_app_dir()?;
    uninstall_managed_runtime_with_app_dir(
        local_app_data,
        &app_dir,
        kind,
        confirm,
        skip_active_host_check,
    )
}

pub fn uninstall_managed_runtime_with_app_dir(
    local_app_data: &Path,
    app_dir: &Path,
    kind: RuntimeKind,
    confirm: bool,
    skip_active_host_check: bool,
) -> Result<String, String> {
    if !confirm {
        return Err("Explicit confirmation is required to remove a managed runtime.".into());
    }
    check_plain_chain(local_app_data).map_err(|e| e.to_string())?;
    let _lifecycle =
        LifecycleGuard::for_runtime_mutation(app_dir, local_app_data).map_err(|e| e.to_string())?;
    if !skip_active_host_check {
        assert_no_active_host_or_runtime(local_app_data)?;
    }

    let manifest = load_provisioning_manifest().map_err(|e| e.to_string())?;
    let pin = manifest.pin(kind);
    let parent = runtime_parent_dir(local_app_data, kind);
    let target = parent.join(&pin.install_subdir);
    let pin_id = expected_pin_string(
        kind,
        match kind {
            RuntimeKind::Python => &pin.install_subdir,
            RuntimeKind::Lean => &pin.version,
        },
        &pin.build_or_commit,
    );

    // Refuse uninstall if any active/corrupt journal or unjournaled remnants exist.
    match load_journal(
        &parent,
        kind,
        &pin_id,
        &target,
        &local_app_data.join("Sigmath").join("work"),
        &pin.archive_sha256,
    ) {
        JournalLoad::Absent => {}
        JournalLoad::Valid(j) => {
            return Err(format!(
                "Refusing uninstall: interrupted transaction {} ({:?}) exists. Run explicit Recovery first.",
                j.tx_id, j.phase
            ));
        }
        JournalLoad::Corrupt(err) => {
            return Err(format!(
                "Refusing uninstall: corrupt transaction journal ({err})."
            ));
        }
    }
    let unjournaled = find_unjournaled_remnants(&parent, &pin.install_subdir, None);
    if !unjournaled.is_empty() {
        return Err(format!(
            "Refusing uninstall: unjournaled sibling directories exist ({}). Inspect manually first.",
            unjournaled.join(", ")
        ));
    }

    if !target.exists() && fs::symlink_metadata(&target).is_err() {
        return Ok(format!(
            "{} is not installed (nothing removed).",
            pin.display_name
        ));
    }

    // Complete FULL recursive ownership audit with file SHA-256 verification before any deletion!
    match audit_runtime_ownership(&target, kind, &pin_id, Some(&pin.archive_sha256), true) {
        OwnershipAudit::NotPresentOrEmpty => {
            return Ok(format!(
                "{} is not installed (nothing removed).",
                pin.display_name
            ));
        }
        OwnershipAudit::OwnedComplete {
            modified_owned_files,
            ..
        } => {
            if !modified_owned_files.is_empty() {
                return Err(format!(
                    "Refusing removal: managed runtime files were modified ({}); preserving directory to protect user edits.",
                    format_path_preview(&modified_owned_files)
                ));
            }
        }
        OwnershipAudit::UnownedContentFound { unexpected_paths } => {
            return Err(format!(
                "Refusing removal: unexpected user or unowned entries found inside {} ({}).",
                target.display(),
                format_path_preview(&unexpected_paths)
            ));
        }
        OwnershipAudit::LegacyMarkerAmbiguous {
            version,
            managed_by,
        } => {
            return Err(format!(
                "Refusing removal: {} uses a legacy v{version} marker ({managed_by}) without a recursive file inventory. Inspect and remove manually.",
                target.display()
            ));
        }
        OwnershipAudit::UnsafeFilesystemObject { path, reason } => {
            return Err(format!(
                "Refusing removal: unsafe filesystem object at {path} ({reason})."
            ));
        }
        OwnershipAudit::UnmanagedOrInvalidMarker { reason } => {
            return Err(format!(
                "Refusing to remove {}: directory is not a verified v3 Sigmath-managed runtime ({reason}).",
                target.display()
            ));
        }
    }

    safe_remove_contained_dir(&target, &parent)
        .map_err(|e| format!("Failed to remove managed runtime safely: {e}"))?;

    Ok(format!(
        "Removed managed {} at {}.",
        pin.display_name,
        target.display()
    ))
}
