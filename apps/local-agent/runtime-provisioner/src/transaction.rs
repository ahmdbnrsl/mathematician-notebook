//! Transactional runtime installation, reuse, crash-remnant recovery, and verified managed uninstall.
//!
//! Design invariants:
//! - Never modifies or deletes an existing destination before staging & cryptographically verifying
//!   its replacement.
//! - Reuses already-verified pinned installations immediately (zero download, zero disk mutation).
//! - Refuses unknown or unmanaged non-empty directories unconditionally.
//! - Treats `.sigmath-managed-runtime.json` strictly as installation bookkeeping, NEVER as
//!   cryptographic authorization to delete arbitrary files.
//! - Deterministic crash recovery across abandoned `.st-*` (staging) and `.bk-*` (backup) sibling
//!   directories, with explicit user recovery required whenever a `.bk-*` backup or damaged managed
//!   runtime exists.
//! - Enforces cross-process mutex and active Sigmath host/runtime refusal before any disk mutation.
use crate::{
    download::{DownloadError, DownloadSpec, download_pinned_archive},
    extract::{ArchiveFormat, ExtractError, ExtractionLimits, extract_verified_archive},
    fs_safety::{
        ProvisionMutex, assert_no_active_host_or_runtime, check_free_disk_space,
        check_path_length_budget, check_plain_chain, create_private_dir, ensure_plain_dir_chain,
        is_reparse_point, random_hex, safe_remove_contained_dir,
    },
    manifest::{
        ProvisioningPhase, RUNTIME_MARKER_FILE, RuntimeKind, load_provisioning_manifest,
        load_python_spike_manifest, runtime_parent_dir, verify_lean_dir, verify_python_dir,
        verify_runtime_dir,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs, io,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedRuntimeMarker {
    pub version: u32,
    pub managed_by: String,
    pub kind: String,
    pub pin: String,
    #[serde(default)]
    pub archive_sha256: Option<String>,
    #[serde(default)]
    pub files_extracted: Option<usize>,
    #[serde(default)]
    pub top_level_entries: Option<Vec<String>>,
    #[serde(default)]
    pub staged_at: Option<String>,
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
    pub managed_marker_present: bool,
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
}

fn staging_prefix(kind: RuntimeKind) -> String {
    format!(".st-{}-", kind.as_str())
}

fn backup_prefix(kind: RuntimeKind) -> String {
    format!(".bk-{}-", kind.as_str())
}

fn legacy_backup_prefix(install_subdir: &str) -> String {
    format!(".backup-{install_subdir}-")
}

fn legacy_staging_prefix(install_subdir: &str) -> String {
    format!(".staging-{install_subdir}-")
}

fn expected_pin_string(kind: RuntimeKind, version_or_tc: &str, build_or_commit: &str) -> String {
    match kind {
        RuntimeKind::Python => format!("{version_or_tc}@{build_or_commit}"),
        RuntimeKind::Lean => format!("leanprover/lean4:v{version_or_tc}@{build_or_commit}"),
    }
}

fn read_managed_marker(
    dir: &Path,
    kind: RuntimeKind,
    expected_pin: &str,
) -> Option<ManagedRuntimeMarker> {
    let marker_path = dir.join(RUNTIME_MARKER_FILE);
    let meta = fs::symlink_metadata(&marker_path).ok()?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !meta.is_file()
        || meta.len() > 64 * 1024
    {
        return None;
    }
    let raw = fs::read_to_string(&marker_path).ok()?;
    let marker: ManagedRuntimeMarker = serde_json::from_str(&raw).ok()?;
    let known_manager = marker.managed_by == "sigmath-runtime-provisioner"
        || marker.managed_by == "sigmath-stage-windows-release";
    if (marker.version == 1 || marker.version == 2)
        && known_manager
        && marker.kind == kind.as_str()
        && marker.pin == expected_pin
    {
        Some(marker)
    } else {
        None
    }
}

fn list_remnants(
    parent: &Path,
    kind: RuntimeKind,
    install_subdir: &str,
) -> (Vec<String>, Vec<String>) {
    let mut staging = Vec::new();
    let mut backup = Vec::new();
    let Ok(rd) = fs::read_dir(parent) else {
        return (staging, backup);
    };
    let st_a = staging_prefix(kind);
    let st_b = legacy_staging_prefix(install_subdir);
    let bk_a = backup_prefix(kind);
    let bk_b = legacy_backup_prefix(install_subdir);
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&st_a) || name.starts_with(&st_b) {
            staging.push(name);
        } else if name.starts_with(&bk_a) || name.starts_with(&bk_b) {
            backup.push(name);
        }
    }
    staging.sort();
    backup.sort();
    (staging, backup)
}

/// Inspects the truthful cryptographically verified state of a runtime WITHOUT any network activity.
/// NEVER labels a runtime `Ready` merely because an executable exists.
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
                managed_marker_present: false,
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
            managed_marker_present: false,
            recovery_required: false,
        };
    }

    let (staging_remnants, backup_remnants) = list_remnants(&parent, kind, &pin.install_subdir);

    // Check target existence & reparse safety.
    let target_meta = fs::symlink_metadata(&target);
    match target_meta {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if !backup_remnants.is_empty() {
                return RuntimeInspection {
                    kind,
                    display_name: pin.display_name.clone(),
                    phase: ProvisioningPhase::RecoveryRequired,
                    status_label: ProvisioningPhase::RecoveryRequired.label().to_owned(),
                    detail: format!(
                        "Interrupted installation backup exists ({}); use explicit Recovery to restore or reinstall safely.",
                        backup_remnants.join(", ")
                    ),
                    target_dir: target.display().to_string(),
                    path_length_ok,
                    staging_remnants,
                    backup_remnants,
                    managed_marker_present: false,
                    recovery_required: true,
                };
            }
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
                    managed_marker_present: false,
                    recovery_required: false,
                };
            }
            let detail = if !staging_remnants.is_empty() {
                format!(
                    "Not installed (abandoned staging dir {} will be cleaned on install).",
                    staging_remnants.join(", ")
                )
            } else {
                "Not installed in LocalAppData.".to_owned()
            };
            RuntimeInspection {
                kind,
                display_name: pin.display_name.clone(),
                phase: ProvisioningPhase::NotInstalled,
                status_label: ProvisioningPhase::NotInstalled.label().to_owned(),
                detail,
                target_dir: target.display().to_string(),
                path_length_ok: true,
                staging_remnants,
                backup_remnants,
                managed_marker_present: false,
                recovery_required: false,
            }
        }
        Err(e) => RuntimeInspection {
            kind,
            display_name: pin.display_name.clone(),
            phase: ProvisioningPhase::Failed,
            status_label: ProvisioningPhase::Failed.label().to_owned(),
            detail: format!("Cannot inspect runtime path: {e}"),
            target_dir: target.display().to_string(),
            path_length_ok,
            staging_remnants,
            backup_remnants,
            managed_marker_present: false,
            recovery_required: false,
        },
        Ok(meta) => {
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
                return RuntimeInspection {
                    kind,
                    display_name: pin.display_name.clone(),
                    phase: ProvisioningPhase::Failed,
                    status_label: ProvisioningPhase::Failed.label().to_owned(),
                    detail:
                        "Destination is a symlink, junction, or non-directory; refused for safety."
                            .into(),
                    target_dir: target.display().to_string(),
                    path_length_ok,
                    staging_remnants,
                    backup_remnants,
                    managed_marker_present: false,
                    recovery_required: false,
                };
            }

            let is_empty = fs::read_dir(&target)
                .map(|mut rd| rd.next().is_none())
                .unwrap_or(false);
            if is_empty && backup_remnants.is_empty() {
                return RuntimeInspection {
                    kind,
                    display_name: pin.display_name.clone(),
                    phase: ProvisioningPhase::NotInstalled,
                    status_label: ProvisioningPhase::NotInstalled.label().to_owned(),
                    detail: "Not installed (empty target directory).".into(),
                    target_dir: target.display().to_string(),
                    path_length_ok,
                    staging_remnants,
                    backup_remnants,
                    managed_marker_present: false,
                    recovery_required: false,
                };
            }

            let marker = read_managed_marker(&target, kind, &pin_id);
            let managed_marker_present = marker.is_some();

            match verify_runtime_dir(kind, &target) {
                Ok(()) => {
                    if !backup_remnants.is_empty() {
                        RuntimeInspection {
                            kind,
                            display_name: pin.display_name.clone(),
                            phase: ProvisioningPhase::RecoveryRequired,
                            status_label: ProvisioningPhase::RecoveryRequired.label().to_owned(),
                            detail: format!(
                                "Runtime verified, but interrupted backup remnant exists ({}); run Recovery to clean safely.",
                                backup_remnants.join(", ")
                            ),
                            target_dir: target.display().to_string(),
                            path_length_ok,
                            staging_remnants,
                            backup_remnants,
                            managed_marker_present,
                            recovery_required: true,
                        }
                    } else if let Err(path_err) = path_check {
                        RuntimeInspection {
                            kind,
                            display_name: pin.display_name.clone(),
                            phase: ProvisioningPhase::Failed,
                            status_label: ProvisioningPhase::Failed.label().to_owned(),
                            detail: path_err,
                            target_dir: target.display().to_string(),
                            path_length_ok: false,
                            staging_remnants,
                            backup_remnants,
                            managed_marker_present,
                            recovery_required: false,
                        }
                    } else {
                        RuntimeInspection {
                            kind,
                            display_name: pin.display_name.clone(),
                            phase: ProvisioningPhase::Ready,
                            status_label: ProvisioningPhase::Ready.label().to_owned(),
                            detail: format!(
                                "Verified {} ({}).",
                                pin.display_name,
                                &pin.build_or_commit[..pin.build_or_commit.len().min(12)]
                            ),
                            target_dir: target.display().to_string(),
                            path_length_ok: true,
                            staging_remnants,
                            backup_remnants,
                            managed_marker_present,
                            recovery_required: false,
                        }
                    }
                }
                Err(verify_err) => {
                    if managed_marker_present {
                        RuntimeInspection {
                            kind,
                            display_name: pin.display_name.clone(),
                            phase: ProvisioningPhase::RecoveryRequired,
                            status_label: ProvisioningPhase::RecoveryRequired.label().to_owned(),
                            detail: format!(
                                "Managed runtime failed verification ({verify_err}). Enable explicit Recovery to repair transactionally."
                            ),
                            target_dir: target.display().to_string(),
                            path_length_ok,
                            staging_remnants,
                            backup_remnants,
                            managed_marker_present: true,
                            recovery_required: true,
                        }
                    } else {
                        RuntimeInspection {
                            kind,
                            display_name: pin.display_name.clone(),
                            phase: ProvisioningPhase::Failed,
                            status_label: ProvisioningPhase::Failed.label().to_owned(),
                            detail: format!(
                                "Unmanaged or unknown non-empty directory at {}; refused to protect existing files.",
                                target.display()
                            ),
                            target_dir: target.display().to_string(),
                            path_length_ok,
                            staging_remnants,
                            backup_remnants,
                            managed_marker_present: false,
                            recovery_required: false,
                        }
                    }
                }
            }
        }
    }
}

/// RAII cleanup guard for private temp download dirs and uncommitted sibling staging dirs.
struct ScopedDirCleanup {
    dir: Option<PathBuf>,
    parent: PathBuf,
}

impl ScopedDirCleanup {
    fn new(dir: PathBuf, parent: PathBuf) -> Self {
        Self {
            dir: Some(dir),
            parent,
        }
    }
    fn disarm(&mut self) {
        self.dir = None;
    }
}

impl Drop for ScopedDirCleanup {
    fn drop(&mut self) {
        if let Some(ref d) = self.dir {
            let _ = safe_remove_contained_dir(d, &self.parent);
        }
    }
}

fn collect_top_level_entries(dir: &Path) -> io::Result<Vec<String>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    names.sort();
    Ok(names)
}

fn write_managed_marker(
    dir: &Path,
    kind: RuntimeKind,
    pin_id: &str,
    archive_sha256: &str,
    files_extracted: usize,
) -> io::Result<()> {
    let mut top = collect_top_level_entries(dir)?;
    if !top.iter().any(|x| x == RUNTIME_MARKER_FILE) {
        top.push(RUNTIME_MARKER_FILE.to_owned());
        top.sort();
    }
    let epoch_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let marker = ManagedRuntimeMarker {
        version: 2,
        managed_by: "sigmath-runtime-provisioner".to_owned(),
        kind: kind.as_str().to_owned(),
        pin: pin_id.to_owned(),
        archive_sha256: Some(archive_sha256.to_owned()),
        files_extracted: Some(files_extracted),
        top_level_entries: Some(top),
        staged_at: Some(format!("unix:{epoch_secs}")),
    };
    let json = serde_json::to_string_pretty(&marker)
        .map_err(|e| io::Error::other(format!("serialize marker: {e}")))?;
    fs::write(dir.join(RUNTIME_MARKER_FILE), format!("{json}\n"))
}

/// Checks whether a directory tree contains any reparse points or unowned top-level files
/// outside its recorded bookkeeping inventory.
fn validate_managed_dir_for_removal(
    dir: &Path,
    marker: &ManagedRuntimeMarker,
    kind: RuntimeKind,
) -> Result<(), String> {
    check_plain_chain(dir).map_err(|e| e.to_string())?;
    let expected_top: HashSet<String> = match &marker.top_level_entries {
        Some(list) if !list.is_empty() => list.iter().map(|s| s.to_ascii_lowercase()).collect(),
        _ => {
            // Fallback strict top-level inventory for v1 markers created by `stage-windows-release.mjs`.
            match kind {
                RuntimeKind::Python => [
                    "build",
                    "dlls",
                    "include",
                    "lib",
                    "libs",
                    "license.txt",
                    "python.exe",
                    "python3.dll",
                    "python313.dll",
                    "pythonw.exe",
                    "scripts",
                    "tcl",
                    "vcruntime140.dll",
                    "vcruntime140_1.dll",
                    RUNTIME_MARKER_FILE,
                ]
                .into_iter()
                .map(str::to_owned)
                .collect(),
                RuntimeKind::Lean => [
                    "bin",
                    "include",
                    "lib",
                    "license",
                    "licenses",
                    "share",
                    "src",
                    RUNTIME_MARKER_FILE,
                ]
                .into_iter()
                .map(str::to_owned)
                .collect(),
            }
        }
    };

    for entry in fs::read_dir(dir).map_err(|e| format!("read managed dir: {e}"))? {
        let entry = entry.map_err(|e| format!("read dir entry: {e}"))?;
        let child = entry.path();
        if is_reparse_point(&child).unwrap_or(true) {
            return Err(format!(
                "Refusing removal: reparse point detected inside {}",
                child.display()
            ));
        }
        let name_lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !expected_top.contains(&name_lower) {
            return Err(format!(
                "Refusing removal: unexpected user or unowned entry '{}' found inside {}.",
                entry.file_name().to_string_lossy(),
                dir.display()
            ));
        }
    }
    Ok(())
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

    // 1. Concurrency lock prevents overlapping updates.
    let _mutex = match ProvisionMutex::acquire(&opts.local_app_data) {
        Ok(m) => m,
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

    // 2. Refuse unsafe changes while a Sigmath host or managed runtime is active (never kills).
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

    // 4. Clean abandoned `.st-*` staging remnants strictly inside `parent` (incomplete uncommitted stages).
    let (staging_remnants, backup_remnants) =
        list_remnants(&parent, opts.kind, &pin.install_subdir);
    for st_name in &staging_remnants {
        let st_path = parent.join(st_name);
        if let Err(e) = safe_remove_contained_dir(&st_path, &parent) {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "recovery_required".into(),
                target_dir: target_str,
                detail: format!(
                    "Could not safely clean abandoned staging directory {st_name}: {e}"
                ),
            };
        }
    }

    // 5. Inspect `.bk-*` backup remnants from an interrupted swap transaction.
    if !backup_remnants.is_empty() {
        if !opts.recover {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "recovery_required".into(),
                target_dir: target_str,
                detail: format!(
                    "Interrupted backup remnant exists ({}); rerun with explicit Recovery enabled.",
                    backup_remnants.join(", ")
                ),
            };
        }
        // If destination is already valid & verified, safely clean the old backup remnant and reuse!
        if target.exists() && verify_runtime_dir(opts.kind, &target).is_ok() {
            for bk_name in &backup_remnants {
                let bk_path = parent.join(bk_name);
                if let Err(e) = safe_remove_contained_dir(&bk_path, &parent) {
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::RecoveryRequired,
                        action: "recovery_required".into(),
                        target_dir: target_str,
                        detail: format!("Failed to clean interrupted backup {bk_name}: {e}"),
                    };
                }
            }
            emit(
                &mut on_progress,
                ProvisioningPhase::Ready,
                100,
                "Cleaned interrupted backup remnant and verified existing runtime.".into(),
            );
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Ready,
                action: "recovered_cleanup".into(),
                target_dir: target_str,
                detail: "Verified existing runtime and cleaned interrupted backup remnant.".into(),
            };
        }
        // If destination is missing and a single backup remnant IS itself a valid verified runtime,
        // atomically restore it back to `target` without even needing a re-download!
        if !target.exists() && backup_remnants.len() == 1 {
            let bk_path = parent.join(&backup_remnants[0]);
            if verify_runtime_dir(opts.kind, &bk_path).is_ok() {
                if let Err(e) = fs::rename(&bk_path, &target) {
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::RecoveryRequired,
                        action: "recovery_required".into(),
                        target_dir: target_str,
                        detail: format!("Failed to restore verified backup remnant: {e}"),
                    };
                }
                emit(
                    &mut on_progress,
                    ProvisioningPhase::Ready,
                    100,
                    "Restored previously verified runtime from interrupted backup.".into(),
                );
                return ProvisionResult {
                    kind: opts.kind,
                    phase: ProvisioningPhase::Ready,
                    action: "restored_from_backup".into(),
                    target_dir: target_str,
                    detail: "Restored verified runtime from interrupted transaction backup.".into(),
                };
            }
        }
    }

    // 6. Inspect existing `target`: reuse valid install, refuse unmanaged dirs, require recovery for damaged managed dirs.
    let mut existing_needs_swap = false;
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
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
            let Some(_marker) = read_managed_marker(&target, opts.kind, &pin_id) else {
                return ProvisionResult {
                    kind: opts.kind,
                    phase: ProvisioningPhase::Failed,
                    action: "refused_unmanaged".into(),
                    target_dir: target_str.clone(),
                    detail: format!(
                        "Refusing to modify unknown or unmanaged non-empty directory at {target_str}."
                    ),
                };
            };
            if !opts.recover {
                return ProvisionResult {
                    kind: opts.kind,
                    phase: ProvisioningPhase::RecoveryRequired,
                    action: "recovery_required".into(),
                    target_dir: target_str,
                    detail: format!(
                        "Existing managed {} installation failed verification. Enable explicit Recovery to replace it transactionally.",
                        pin.display_name
                    ),
                };
            }
            existing_needs_swap = true;
        } else {
            existing_needs_swap = true;
        }
    }

    // 7. Preflight free disk space BEFORE downloading or allocating staging directories.
    let work_root = opts.local_app_data.join("Sigmath").join("work");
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

    // 8. Create fresh private temporary download directory under `%LOCALAPPDATA%\Sigmath\work`.
    if let Err(e) = create_private_dir(&work_root) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "failed".into(),
            target_dir: target_str,
            detail: format!("Cannot prepare private work root: {e}"),
        };
    }
    let token = match random_hex(4) {
        Ok(t) => t,
        Err(e) => {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "failed".into(),
                target_dir: target_str,
                detail: e.to_string(),
            };
        }
    };
    let dl_dir = work_root.join(format!("prov-{}-{token}", opts.kind.as_str()));
    if let Err(e) = create_private_dir(&dl_dir) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "failed".into(),
            target_dir: target_str,
            detail: format!("Cannot create private download directory: {e}"),
        };
    }
    let _dl_cleanup = ScopedDirCleanup::new(dl_dir.clone(), work_root.clone());

    let archive_ext = if pin.archive_format == "tar.zst" {
        "tar.zst"
    } else {
        "tar.gz"
    };
    let archive_file = dl_dir.join(format!("runtime.{archive_ext}"));

    // 9. Phase: Downloading (strictly pinned HTTPS in production; test loopback override ONLY in test builds).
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
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Cancelled,
                action: "cancelled".into(),
                target_dir: target_str,
                detail: "Download cancelled safely; existing installations preserved.".into(),
            };
        }
        Err(err) => {
            emit(
                &mut on_progress,
                ProvisioningPhase::Failed,
                0,
                err.to_string(),
            );
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "download_failed".into(),
                target_dir: target_str,
                detail: err.to_string(),
            };
        }
    };

    // 10. Phase: Verifying archive integrity before extraction.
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

    if cancel.load(Ordering::Relaxed) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Cancelled,
            action: "cancelled".into(),
            target_dir: target_str,
            detail: "Provisioning cancelled before extraction.".into(),
        };
    }

    // 11. Phase: Bounded extraction into compact sibling staging dir `.st-<kind>-<8hex>`.
    let stage_dir = parent.join(format!("{}{token}", staging_prefix(opts.kind)));
    let backup_dir = parent.join(format!("{}{token}", backup_prefix(opts.kind)));
    let mut stage_cleanup = ScopedDirCleanup::new(stage_dir.clone(), parent.clone());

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
            "Extracting {} into private staging folder...",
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

    let extract_report = match extract_res {
        Ok(rep) => rep,
        Err(ExtractError::Cancelled) => {
            emit(
                &mut on_progress,
                ProvisioningPhase::Cancelled,
                0,
                "Extraction cancelled. Staged files cleaned; existing runtime preserved.".into(),
            );
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Cancelled,
                action: "cancelled".into(),
                target_dir: target_str,
                detail: "Extraction cancelled safely; existing installations preserved.".into(),
            };
        }
        Err(err) => {
            emit(
                &mut on_progress,
                ProvisioningPhase::Failed,
                0,
                err.to_string(),
            );
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "extract_failed".into(),
                target_dir: target_str,
                detail: err.to_string(),
            };
        }
    };

    // Drop the downloaded archive immediately after extraction to minimize peak disk usage.
    let _ = fs::remove_file(&archive_file);

    // 12. Phase: Full cryptographic verification of extracted files BEFORE promotion.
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
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "verify_failed".into(),
                        target_dir: target_str,
                        detail: err,
                    };
                }
                // Upstream python-build-standalone `install_only_stripped` does not ship a `BUILD` file;
                // write the pinned `BUILD` identifier ONLY AFTER archive + extracted binary SHA-256 verification.
                let py_manifest = match load_python_spike_manifest() {
                    Ok(m) => m,
                    Err(e) => {
                        return ProvisionResult {
                            kind: opts.kind,
                            phase: ProvisioningPhase::Failed,
                            action: "verify_failed".into(),
                            target_dir: target_str,
                            detail: e.to_string(),
                        };
                    }
                };
                if let Err(e) =
                    fs::write(stage_dir.join("BUILD"), format!("{}\n", py_manifest.build))
                {
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "verify_failed".into(),
                        target_dir: target_str,
                        detail: format!("Failed to write Python BUILD marker: {e}"),
                    };
                }
                if let Err(err) = verify_python_dir(&stage_dir, true) {
                    emit(&mut on_progress, ProvisioningPhase::Failed, 0, err.clone());
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "verify_failed".into(),
                        target_dir: target_str,
                        detail: err,
                    };
                }
            }
            RuntimeKind::Lean => {
                if let Err(err) = verify_lean_dir(&stage_dir) {
                    emit(&mut on_progress, ProvisioningPhase::Failed, 0, err.clone());
                    return ProvisionResult {
                        kind: opts.kind,
                        phase: ProvisioningPhase::Failed,
                        action: "verify_failed".into(),
                        target_dir: target_str,
                        detail: err,
                    };
                }
            }
        }
    }

    if let Err(e) = write_managed_marker(
        &stage_dir,
        opts.kind,
        &pin_id,
        &dl_info.sha256,
        extract_report.files_extracted,
    ) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Failed,
            action: "marker_failed".into(),
            target_dir: target_str,
            detail: format!("Failed to write runtime bookkeeping marker: {e}"),
        };
    }

    if cancel.load(Ordering::Relaxed) {
        return ProvisionResult {
            kind: opts.kind,
            phase: ProvisioningPhase::Cancelled,
            action: "cancelled".into(),
            target_dir: target_str,
            detail: "Provisioning cancelled before final installation swap.".into(),
        };
    }

    // 13. Phase: Atomic promotion with backup + rollback on failure.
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
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "swap_failed".into(),
                target_dir: target_str,
                detail: format!("Could not move existing managed runtime aside for swap: {e}"),
            };
        }
        if crash_after_backup {
            // Test-only crash simulation: leave BOTH `.bk-*` and `.st-*` on disk without rollback.
            stage_cleanup.disarm();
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
            // Roll back the original directory immediately.
            let rollback = if !target.exists() && backup_dir.exists() {
                fs::rename(&backup_dir, &target)
            } else {
                Ok(())
            };
            let detail = match rollback {
                Ok(()) => {
                    format!("Promotion failed ({e}); previous managed runtime was restored intact.")
                }
                Err(rb_err) => format!(
                    "Promotion failed ({e}) and rollback failed ({rb_err}); backup preserved at {}.",
                    backup_dir.display()
                ),
            };
            emit(
                &mut on_progress,
                ProvisioningPhase::Failed,
                0,
                detail.clone(),
            );
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "rolled_back".into(),
                target_dir: target_str,
                detail,
            };
        }
        stage_cleanup.disarm();
        if crash_after_promote {
            // Test-only crash simulation: `target` promoted, `.bk-*` left behind.
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::RecoveryRequired,
                action: "simulated_crash_after_promote".into(),
                target_dir: target_str,
                detail: "Simulated abrupt termination after promotion before backup deletion."
                    .into(),
            };
        }
        let _ = safe_remove_contained_dir(&backup_dir, &parent);
    } else {
        if fail_before_promote {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "promote_failed".into(),
                target_dir: target_str,
                detail: "Simulated promotion fault before initial installation.".into(),
            };
        }
        if let Err(e) = fs::rename(&stage_dir, &target) {
            return ProvisionResult {
                kind: opts.kind,
                phase: ProvisioningPhase::Failed,
                action: "promote_failed".into(),
                target_dir: target_str,
                detail: format!("Failed to promote verified runtime directory: {e}"),
            };
        }
        stage_cleanup.disarm();
    }

    // Clean any previously interrupted backup remnants ONLY AFTER the new target is promoted.
    for old_bk in &backup_remnants {
        let _ = safe_remove_contained_dir(&parent.join(old_bk), &parent);
    }

    let action = if existing_needs_swap || !backup_remnants.is_empty() {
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

/// Explicitly removes ONLY a verified owned managed runtime directory.
/// NEVER recursively deletes `%LOCALAPPDATA%\Sigmath` or unrelated user files.
pub fn uninstall_managed_runtime(
    local_app_data: &Path,
    kind: RuntimeKind,
    confirm: bool,
    skip_active_host_check: bool,
) -> Result<String, String> {
    if !confirm {
        return Err("Explicit confirmation is required to remove a managed runtime.".into());
    }
    check_plain_chain(local_app_data).map_err(|e| e.to_string())?;
    let _mutex = ProvisionMutex::acquire(local_app_data)?;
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

    if !target.exists() && fs::symlink_metadata(&target).is_err() {
        return Ok(format!(
            "{} is not installed (nothing removed).",
            pin.display_name
        ));
    }
    let Some(marker) = read_managed_marker(&target, kind, &pin_id) else {
        return Err(format!(
            "Refusing to remove {}: directory is not a Sigmath-managed runtime.",
            target.display()
        ));
    };
    validate_managed_dir_for_removal(&target, &marker, kind)?;
    safe_remove_contained_dir(&target, &parent)
        .map_err(|e| format!("Failed to remove managed runtime safely: {e}"))?;

    // Clean only our own staging/backup remnants inside `parent` if present.
    let (staging_remnants, backup_remnants) = list_remnants(&parent, kind, &pin.install_subdir);
    for name in staging_remnants.into_iter().chain(backup_remnants) {
        let _ = safe_remove_contained_dir(&parent.join(name), &parent);
    }

    Ok(format!(
        "Removed managed {} at {}.",
        pin.display_name,
        target.display()
    ))
}
