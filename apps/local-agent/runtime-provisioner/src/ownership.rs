//! Strict recursive runtime ownership inventory and preflight auditing (RELEASE-01B-R1 P0-A).
//!
//! Core safety invariants:
//! - Ownership inventories (`version: 3`) are derived STRICTLY from verified archive extraction,
//!   never by scanning arbitrary preexisting destination directories.
//! - Every destructive operation (repair, replacement, backup deletion, recovery swap, explicit
//!   managed runtime uninstall) must pass recursive ownership preflight at EVERY directory depth.
//! - Unexpected files, unexpected nested directories, reparse points/symlinks/junctions, and
//!   legacy v1/v2 markers lacking recursive inventories are NEVER silently deleted.
//! - Distinguishes runtime content integrity (can the toolchain execute safely?) from
//!   installation ownership (does every single file/dir in this tree belong solely to Sigmath?).
use crate::{
    fs_safety::{check_plain_chain, random_hex, sha256_file},
    manifest::{RUNTIME_MARKER_FILE, RuntimeKind},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    os::windows::fs::MetadataExt,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

pub const OWNERSHIP_SCHEMA_VERSION: u32 = 3;
const MAX_OWNERSHIP_MARKER_BYTES: u64 = 16 * 1024 * 1024;
const MAX_WALK_ENTRIES: usize = 65_536;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnedFileRecord {
    /// Normalized lowercase forward-slash relative path (e.g., `"lib/encodings/__init__.py"`).
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OwnershipInventoryV3 {
    pub version: u32,
    pub managed_by: String,
    pub inventory_id: String,
    pub kind: String,
    pub pin: String,
    pub archive_sha256: String,
    pub installed_at: String,
    /// Sorted normalized lowercase relative paths of all owned directories.
    pub directories: Vec<String>,
    /// Sorted normalized lowercase relative file records derived from verified extraction.
    pub files: Vec<OwnedFileRecord>,
}

#[derive(Debug, Deserialize)]
struct MarkerProbe {
    version: Option<u32>,
    managed_by: Option<String>,
    kind: Option<String>,
    pin: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OwnershipAudit {
    /// Target directory does not exist or is completely empty.
    NotPresentOrEmpty,
    /// Valid v3 recursive inventory verified across every depth: ZERO unexpected files,
    /// ZERO unexpected directories, and ZERO reparse points exist anywhere in the tree.
    OwnedComplete {
        inventory_id: String,
        /// Owned files whose size or SHA-256 differs from the verified extraction record.
        modified_owned_files: Vec<String>,
        /// Owned files that are missing on disk.
        missing_owned_files: Vec<String>,
    },
    /// Valid v3 marker present, but recursive walk detected unexpected user files or folders.
    UnownedContentFound { unexpected_paths: Vec<String> },
    /// Legacy v1 or v2 marker (from RELEASE-01A / initial RELEASE-01B) lacks a verified
    /// recursive file inventory. Safe to reuse if cryptographically valid, NEVER silently deleted.
    LegacyMarkerAmbiguous { version: u32, managed_by: String },
    /// Reparse point, symlink, junction, or unsupported filesystem object encountered at any depth.
    UnsafeFilesystemObject { path: String, reason: String },
    /// Missing, malformed, pin-mismatched, archive-mismatched, or fabricated marker.
    UnmanagedOrInvalidMarker { reason: String },
}

fn is_valid_relative_key(rel: &str) -> bool {
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.ends_with('/')
        || rel.contains('\\')
        || rel.contains(':')
        || rel.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return false;
    }
    if rel == RUNTIME_MARKER_FILE {
        return false;
    }
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return false;
        }
    }
    true
}

/// Constructs a v3 ownership inventory strictly from verified extraction outputs (plus
/// explicitly authorized provisioner-written files such as Python's verified `BUILD` file).
pub fn build_inventory_from_extraction(
    kind: RuntimeKind,
    pin: &str,
    archive_sha256: &str,
    directories: BTreeSet<String>,
    mut files: Vec<OwnedFileRecord>,
) -> io::Result<OwnershipInventoryV3> {
    files.sort_by(|a, b| a.path.cmp(&b.path));
    // Ensure every parent directory of every owned file is also registered in `directories`.
    let mut dirs = directories;
    for rec in &files {
        let mut cursor = rec.path.as_str();
        while let Some((parent, _)) = cursor.rsplit_once('/') {
            dirs.insert(parent.to_owned());
            cursor = parent;
        }
    }
    let epoch_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Ok(OwnershipInventoryV3 {
        version: OWNERSHIP_SCHEMA_VERSION,
        managed_by: "sigmath-runtime-provisioner".to_owned(),
        inventory_id: random_hex(16)?,
        kind: kind.as_str().to_owned(),
        pin: pin.to_owned(),
        archive_sha256: archive_sha256.to_ascii_lowercase(),
        installed_at: format!("unix:{epoch_secs}"),
        directories: dirs.into_iter().collect(),
        files,
    })
}

pub fn write_ownership_inventory(dir: &Path, inv: &OwnershipInventoryV3) -> io::Result<()> {
    let bytes = serde_json::to_vec(inv)
        .map_err(|e| io::Error::other(format!("serialize ownership inventory: {e}")))?;
    let path = dir.join(RUNTIME_MARKER_FILE);
    let mut f = fs::File::create(&path)?;
    io::Write::write_all(&mut f, &bytes)?;
    f.sync_all()
}

type ValidatedInventoryIndex = (BTreeSet<String>, BTreeMap<String, (u64, String)>);

fn validate_v3_structure(
    inv: &OwnershipInventoryV3,
    expected_kind: RuntimeKind,
    expected_pin: &str,
    expected_archive_sha256: Option<&str>,
) -> Result<ValidatedInventoryIndex, String> {
    if inv.version != OWNERSHIP_SCHEMA_VERSION {
        return Err(format!(
            "unexpected ownership schema version {}",
            inv.version
        ));
    }
    if inv.managed_by != "sigmath-runtime-provisioner" {
        return Err(format!("unexpected managed_by '{}'", inv.managed_by));
    }
    if inv.inventory_id.len() != 32 || !inv.inventory_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid ownership inventory_id".into());
    }
    if inv.kind != expected_kind.as_str() {
        return Err(format!(
            "ownership kind mismatch: expected {}, got {}",
            expected_kind.as_str(),
            inv.kind
        ));
    }
    if inv.pin != expected_pin {
        return Err(format!(
            "ownership pin mismatch: expected {expected_pin}, got {}",
            inv.pin
        ));
    }
    if inv.archive_sha256.len() != 64 || !inv.archive_sha256.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("invalid archive_sha256 in ownership inventory".into());
    }
    if let Some(expected_sha) = expected_archive_sha256
        && !inv.archive_sha256.eq_ignore_ascii_case(expected_sha)
    {
        return Err(format!(
            "ownership archive_sha256 mismatch: expected {expected_sha}, got {}",
            inv.archive_sha256
        ));
    }
    if inv.files.is_empty() {
        return Err("ownership file inventory is empty".into());
    }

    let mut dir_set = BTreeSet::new();
    for d in &inv.directories {
        let lower = d.to_ascii_lowercase();
        if lower != *d || !is_valid_relative_key(&lower) {
            return Err(format!(
                "unsafe directory entry in ownership inventory: '{d}'"
            ));
        }
        if !dir_set.insert(lower) {
            return Err(format!(
                "duplicate directory entry in ownership inventory: '{d}'"
            ));
        }
    }

    let mut file_map = BTreeMap::new();
    for rec in &inv.files {
        let lower = rec.path.to_ascii_lowercase();
        if lower != rec.path || !is_valid_relative_key(&lower) {
            return Err(format!(
                "unsafe file entry in ownership inventory: '{}'",
                rec.path
            ));
        }
        if rec.sha256.len() != 64 || !rec.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!(
                "invalid file sha256 in ownership inventory for '{}'",
                rec.path
            ));
        }
        if dir_set.contains(&lower) {
            return Err(format!(
                "file/directory conflict in ownership inventory: '{}'",
                rec.path
            ));
        }
        if file_map
            .insert(lower, (rec.size, rec.sha256.to_ascii_lowercase()))
            .is_some()
        {
            return Err(format!(
                "duplicate file entry in ownership inventory: '{}'",
                rec.path
            ));
        }
    }
    Ok((dir_set, file_map))
}

/// Performs a complete recursive ownership audit of `dir` at every directory depth.
///
/// When `verify_file_hashes` is `true`, computes SHA-256 for every owned file whose size matches
/// to detect content modifications to owned files as well as missing or unexpected files.
pub fn audit_runtime_ownership(
    dir: &Path,
    expected_kind: RuntimeKind,
    expected_pin: &str,
    expected_archive_sha256: Option<&str>,
    verify_file_hashes: bool,
) -> OwnershipAudit {
    match fs::symlink_metadata(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return OwnershipAudit::NotPresentOrEmpty;
        }
        Err(e) => {
            return OwnershipAudit::UnmanagedOrInvalidMarker {
                reason: format!("cannot inspect runtime directory: {e}"),
            };
        }
        Ok(meta) => {
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
                return OwnershipAudit::UnsafeFilesystemObject {
                    path: dir.display().to_string(),
                    reason: "target is a reparse point, symlink, junction, or non-directory".into(),
                };
            }
        }
    }
    if let Err(e) = check_plain_chain(dir) {
        return OwnershipAudit::UnsafeFilesystemObject {
            path: dir.display().to_string(),
            reason: e.to_string(),
        };
    }

    let is_empty = fs::read_dir(dir)
        .map(|mut rd| rd.next().is_none())
        .unwrap_or(false);
    if is_empty {
        return OwnershipAudit::NotPresentOrEmpty;
    }

    let marker_path = dir.join(RUNTIME_MARKER_FILE);
    let marker_meta = match fs::symlink_metadata(&marker_path) {
        Ok(m) => m,
        Err(_) => {
            return OwnershipAudit::UnmanagedOrInvalidMarker {
                reason: "missing .sigmath-managed-runtime.json ownership inventory".into(),
            };
        }
    };
    if marker_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !marker_meta.is_file() {
        return OwnershipAudit::UnsafeFilesystemObject {
            path: marker_path.display().to_string(),
            reason: "ownership marker is a reparse point or non-file".into(),
        };
    }
    if marker_meta.len() > MAX_OWNERSHIP_MARKER_BYTES {
        return OwnershipAudit::UnmanagedOrInvalidMarker {
            reason: "ownership marker exceeds 16 MiB safety bound".into(),
        };
    }

    let raw = match fs::read_to_string(&marker_path) {
        Ok(s) => s,
        Err(e) => {
            return OwnershipAudit::UnmanagedOrInvalidMarker {
                reason: format!("failed to read ownership marker: {e}"),
            };
        }
    };

    let probe: MarkerProbe = match serde_json::from_str(&raw) {
        Ok(p) => p,
        Err(e) => {
            return OwnershipAudit::UnmanagedOrInvalidMarker {
                reason: format!("malformed ownership marker JSON: {e}"),
            };
        }
    };

    // Conservatively detect legacy v1/v2 markers WITHOUT declaring arbitrary files owned.
    if let Some(ver @ (1 | 2)) = probe.version {
        let mgr = probe.managed_by.unwrap_or_default();
        let known_mgr =
            mgr == "sigmath-runtime-provisioner" || mgr == "sigmath-stage-windows-release";
        if known_mgr
            && probe.kind.as_deref() == Some(expected_kind.as_str())
            && probe.pin.as_deref() == Some(expected_pin)
        {
            return OwnershipAudit::LegacyMarkerAmbiguous {
                version: ver,
                managed_by: mgr,
            };
        }
        return OwnershipAudit::UnmanagedOrInvalidMarker {
            reason: "legacy marker does not match expected runtime kind/pin".into(),
        };
    }

    let inv: OwnershipInventoryV3 = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(e) => {
            return OwnershipAudit::UnmanagedOrInvalidMarker {
                reason: format!("invalid v3 ownership inventory: {e}"),
            };
        }
    };

    let (expected_dirs, expected_files) =
        match validate_v3_structure(&inv, expected_kind, expected_pin, expected_archive_sha256) {
            Ok(v) => v,
            Err(reason) => return OwnershipAudit::UnmanagedOrInvalidMarker { reason },
        };

    // Walk EVERY directory and file recursively at all depths.
    let mut unexpected_paths: Vec<String> = Vec::new();
    let mut modified_owned_files: Vec<String> = Vec::new();
    let mut seen_owned_files: BTreeSet<String> = BTreeSet::new();
    let mut visited_count: usize = 0;

    let mut stack: Vec<(std::path::PathBuf, String)> = vec![(dir.to_path_buf(), String::new())];
    while let Some((cur_dir, prefix)) = stack.pop() {
        let rd = match fs::read_dir(&cur_dir) {
            Ok(r) => r,
            Err(e) => {
                return OwnershipAudit::UnsafeFilesystemObject {
                    path: cur_dir.display().to_string(),
                    reason: format!("cannot read directory during ownership walk: {e}"),
                };
            }
        };
        for entry_res in rd {
            let entry = match entry_res {
                Ok(e) => e,
                Err(e) => {
                    return OwnershipAudit::UnsafeFilesystemObject {
                        path: cur_dir.display().to_string(),
                        reason: format!("directory entry error: {e}"),
                    };
                }
            };
            visited_count += 1;
            if visited_count > MAX_WALK_ENTRIES {
                return OwnershipAudit::UnmanagedOrInvalidMarker {
                    reason: format!(
                        "directory exceeds {MAX_WALK_ENTRIES} entries during ownership audit"
                    ),
                };
            }
            let child_path = entry.path();
            let meta = match fs::symlink_metadata(&child_path) {
                Ok(m) => m,
                Err(e) => {
                    return OwnershipAudit::UnsafeFilesystemObject {
                        path: child_path.display().to_string(),
                        reason: format!("cannot inspect entry metadata: {e}"),
                    };
                }
            };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return OwnershipAudit::UnsafeFilesystemObject {
                    path: child_path.display().to_string(),
                    reason: "reparse point, symlink, or junction detected inside runtime tree"
                        .into(),
                };
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            let rel_lower = rel.to_ascii_lowercase();

            if prefix.is_empty() && rel_lower == RUNTIME_MARKER_FILE {
                continue;
            }

            if meta.is_dir() {
                if !expected_dirs.contains(&rel_lower) {
                    unexpected_paths.push(format!("{rel}/"));
                    // Still descend to detect nested reparse points cleanly!
                }
                stack.push((child_path, rel));
            } else if meta.is_file() {
                match expected_files.get(&rel_lower) {
                    None => {
                        unexpected_paths.push(rel);
                    }
                    Some((expected_size, expected_sha)) => {
                        seen_owned_files.insert(rel_lower.clone());
                        if meta.len() != *expected_size {
                            modified_owned_files.push(rel);
                        } else if verify_file_hashes {
                            match sha256_file(&child_path) {
                                Ok(actual_sha) => {
                                    if !actual_sha.eq_ignore_ascii_case(expected_sha) {
                                        modified_owned_files.push(rel);
                                    }
                                }
                                Err(_) => {
                                    modified_owned_files.push(rel);
                                }
                            }
                        }
                    }
                }
            } else {
                return OwnershipAudit::UnsafeFilesystemObject {
                    path: child_path.display().to_string(),
                    reason: "unsupported non-file/non-directory filesystem object".into(),
                };
            }
        }
    }

    if !unexpected_paths.is_empty() {
        unexpected_paths.sort();
        return OwnershipAudit::UnownedContentFound { unexpected_paths };
    }

    let mut missing_owned_files: Vec<String> = expected_files
        .keys()
        .filter(|k| !seen_owned_files.contains(*k))
        .cloned()
        .collect();
    missing_owned_files.sort();
    modified_owned_files.sort();

    OwnershipAudit::OwnedComplete {
        inventory_id: inv.inventory_id,
        modified_owned_files,
        missing_owned_files,
    }
}
