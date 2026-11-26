//! Bounded pure-Rust TAR extractor for `.tar.gz` (Python) and `.tar.zst` (Lean).
//!
//! Security invariants:
//! - Never calls `tar::Archive::unpack` or uses unvalidated archive paths as destinations.
//! - Rejects absolute paths, drive prefixes, UNC paths, traversal (`..` / `.`), backslashes,
//!   NTFS alternate data streams (`:`), Windows reserved device names, trailing spaces/dots,
//!   symlinks, hardlinks, device/FIFO/sparse entries, reparse points, duplicate/conflicting
//!   case-insensitive paths, entry-count overflow, and uncompressed byte-size overflow
//!   (enforced on actual decompressed bytes, defeating header spoofing and zip/tar bombs).
use crate::{
    fs_safety::{Sha256Hasher, check_plain_chain, ensure_plain_dir_chain},
    ownership::OwnedFileRecord,
};
use flate2::read::GzDecoder;
use ruzstd::decoding::StreamingDecoder;
use std::{
    collections::{BTreeSet, HashSet},
    fs::{File, OpenOptions},
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tar::{Archive, EntryType};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveFormat {
    TarGz,
    TarZst,
}

#[derive(Debug, Clone)]
pub struct ExtractionLimits {
    /// Required single top-level directory prefix to strip (e.g., `"python"` or `"lean-4.35.0-windows"`).
    pub strip_prefix: String,
    pub max_entries: usize,
    pub max_expanded_bytes: u64,
    pub max_single_file_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct ExtractionReport {
    pub files_extracted: usize,
    pub directories_created: usize,
    pub total_bytes: u64,
    pub owned_directories: BTreeSet<String>,
    pub owned_files: Vec<OwnedFileRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExtractError {
    Cancelled,
    UnsafeEntry(String),
    LimitExceeded(String),
    Io(String),
}

impl std::fmt::Display for ExtractError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => write!(f, "Extraction cancelled by user."),
            Self::UnsafeEntry(msg) => write!(f, "Unsafe archive entry rejected: {msg}"),
            Self::LimitExceeded(msg) => write!(f, "Archive extraction limit exceeded: {msg}"),
            Self::Io(msg) => write!(f, "Archive extraction I/O error: {msg}"),
        }
    }
}

fn is_windows_reserved_name(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or(component);
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    if upper.len() == 4
        && (upper.starts_with("COM") || upper.starts_with("LPT"))
        && upper.as_bytes()[3].is_ascii_digit()
        && upper.as_bytes()[3] != b'0'
    {
        return true;
    }
    false
}

/// Validates a raw TAR entry path and strips the mandatory top-level prefix.
/// Returns:
/// - `Ok(None)` if the entry is the exact top-level prefix directory itself (`"python/"` or `"python"`).
/// - `Ok(Some((relative_path, lowercase_key)))` for a validated relative path inside the prefix.
/// - `Err(ExtractError::UnsafeEntry(_))` on any unsafe path construct.
pub fn validate_entry_path(
    raw_bytes: &[u8],
    strip_prefix: &str,
) -> Result<Option<(PathBuf, String)>, ExtractError> {
    if raw_bytes.is_empty() || raw_bytes.contains(&0) {
        return Err(ExtractError::UnsafeEntry(
            "empty or NUL-containing path".into(),
        ));
    }
    let raw = std::str::from_utf8(raw_bytes)
        .map_err(|_| ExtractError::UnsafeEntry("non-UTF-8 archive entry path".into()))?;
    if raw.starts_with('/') || raw.starts_with('\\') || raw.contains('\\') {
        return Err(ExtractError::UnsafeEntry(format!(
            "absolute or backslash path '{raw}'"
        )));
    }
    let trimmed = raw.trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(ExtractError::UnsafeEntry(format!(
            "root directory entry '{raw}'"
        )));
    }
    // Reject double slashes `//` or leading `./` tricks.
    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.is_empty() || parts[0] != strip_prefix {
        return Err(ExtractError::UnsafeEntry(format!(
            "entry '{raw}' escapes expected top-level prefix '{strip_prefix}/'"
        )));
    }
    if parts.len() == 1 {
        return Ok(None);
    }

    let mut rel = PathBuf::new();
    let mut lower_parts = Vec::with_capacity(parts.len() - 1);
    for &seg in &parts[1..] {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(ExtractError::UnsafeEntry(format!(
                "path traversal or empty component in '{raw}'"
            )));
        }
        if seg.contains(':')
            || seg
                .bytes()
                .any(|b| b < 0x20 || matches!(b, b'<' | b'>' | b'"' | b'|' | b'?' | b'*'))
        {
            return Err(ExtractError::UnsafeEntry(format!(
                "illegal Windows path character or stream separator in '{raw}'"
            )));
        }
        if seg.ends_with(' ') || seg.ends_with('.') {
            return Err(ExtractError::UnsafeEntry(format!(
                "trailing space or dot in Windows path component '{raw}'"
            )));
        }
        if is_windows_reserved_name(seg) {
            return Err(ExtractError::UnsafeEntry(format!(
                "Windows reserved device name in '{raw}'"
            )));
        }
        rel.push(seg);
        lower_parts.push(seg.to_ascii_lowercase());
    }
    Ok(Some((rel, lower_parts.join("/"))))
}

pub fn extract_verified_archive(
    archive_path: &Path,
    format: ArchiveFormat,
    dest_dir: &Path,
    limits: &ExtractionLimits,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(usize, u64),
) -> Result<ExtractionReport, ExtractError> {
    ensure_plain_dir_chain(dest_dir)
        .map_err(|e| ExtractError::Io(format!("prepare extraction root: {e}")))?;
    let canon_dest = dest_dir
        .canonicalize()
        .map_err(|e| ExtractError::Io(format!("canonicalize extraction root: {e}")))?;

    let file = File::open(archive_path)
        .map_err(|e| ExtractError::Io(format!("open verified archive: {e}")))?;
    let reader = BufReader::with_capacity(256 * 1024, file);

    match format {
        ArchiveFormat::TarGz => {
            let dec = GzDecoder::new(reader);
            extract_tar(dec, dest_dir, &canon_dest, limits, cancel, &mut on_progress)
        }
        ArchiveFormat::TarZst => {
            let dec = StreamingDecoder::new(reader)
                .map_err(|e| ExtractError::Io(format!("init zstd decoder: {e}")))?;
            extract_tar(dec, dest_dir, &canon_dest, limits, cancel, &mut on_progress)
        }
    }
}

fn extract_tar<R: Read>(
    reader: R,
    dest_dir: &Path,
    canon_dest: &Path,
    limits: &ExtractionLimits,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(usize, u64),
) -> Result<ExtractionReport, ExtractError> {
    let mut archive = Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| ExtractError::Io(format!("read tar entries: {e}")))?;

    let mut seen_files: HashSet<String> = HashSet::new();
    let mut seen_dirs: HashSet<String> = HashSet::new();
    let mut owned_directories: BTreeSet<String> = BTreeSet::new();
    let mut owned_files: Vec<OwnedFileRecord> = Vec::new();
    let mut entry_count: usize = 0;
    let mut files_extracted: usize = 0;
    let mut directories_created: usize = 0;
    let mut total_bytes: u64 = 0;
    let mut copy_buf = vec![0u8; 65536];

    for item in entries {
        if cancel.load(Ordering::Relaxed) {
            return Err(ExtractError::Cancelled);
        }
        entry_count += 1;
        if entry_count > limits.max_entries {
            return Err(ExtractError::LimitExceeded(format!(
                "archive exceeds maximum {} entries",
                limits.max_entries
            )));
        }

        let mut entry = item.map_err(|e| ExtractError::Io(format!("corrupt tar entry: {e}")))?;
        let entry_type = entry.header().entry_type();
        // Accept ONLY plain regular files and plain directories.
        // Reject symlinks, hardlinks, FIFOs, device nodes, sparse files, etc.
        match entry_type {
            EntryType::Regular | EntryType::Directory => {}
            other => {
                let raw_name = String::from_utf8_lossy(&entry.path_bytes()).into_owned();
                return Err(ExtractError::UnsafeEntry(format!(
                    "disallowed tar entry type {other:?} for '{raw_name}'"
                )));
            }
        }

        let raw_bytes = entry.path_bytes().into_owned();
        let Some((rel_path, lower_key)) = validate_entry_path(&raw_bytes, &limits.strip_prefix)?
        else {
            if entry_type != EntryType::Directory {
                return Err(ExtractError::UnsafeEntry(
                    "top-level prefix entry must be a directory".into(),
                ));
            }
            continue;
        };

        let target_path = dest_dir.join(&rel_path);

        if entry_type == EntryType::Directory {
            if seen_files.contains(&lower_key) {
                return Err(ExtractError::UnsafeEntry(format!(
                    "conflicting directory/file path '{lower_key}'"
                )));
            }
            if seen_dirs.insert(lower_key.clone()) {
                ensure_plain_dir_chain(&target_path).map_err(|e| {
                    ExtractError::Io(format!("create dir {}: {e}", rel_path.display()))
                })?;
                owned_directories.insert(lower_key.clone());
                let mut cursor = lower_key.as_str();
                while let Some((anc, _)) = cursor.rsplit_once('/') {
                    owned_directories.insert(anc.to_owned());
                    cursor = anc;
                }
                directories_created += 1;
            }
            continue;
        }

        // Regular file: reject duplicates and directory conflicts.
        if seen_dirs.contains(&lower_key) || !seen_files.insert(lower_key.clone()) {
            return Err(ExtractError::UnsafeEntry(format!(
                "duplicate or conflicting path '{lower_key}'"
            )));
        }
        // Also ensure no ancestor prefix of this file is already registered as a file.
        if let Some(parent_key) = lower_key.rsplit_once('/').map(|(p, _)| p) {
            let mut prefix_check = parent_key;
            loop {
                if seen_files.contains(prefix_check) {
                    return Err(ExtractError::UnsafeEntry(format!(
                        "file '{lower_key}' conflicts with existing file '{prefix_check}'"
                    )));
                }
                match prefix_check.rsplit_once('/') {
                    Some((next, _)) => prefix_check = next,
                    None => break,
                }
            }
        }

        let declared_size = entry
            .header()
            .size()
            .map_err(|e| ExtractError::Io(format!("read tar entry size: {e}")))?;
        if declared_size > limits.max_single_file_bytes {
            return Err(ExtractError::LimitExceeded(format!(
                "file '{}' size ({declared_size} B) exceeds single-file cap ({} B)",
                rel_path.display(),
                limits.max_single_file_bytes
            )));
        }
        if total_bytes.saturating_add(declared_size) > limits.max_expanded_bytes {
            return Err(ExtractError::LimitExceeded(format!(
                "uncompressed archive exceeds cap of {} bytes",
                limits.max_expanded_bytes
            )));
        }

        if let Some(parent) = target_path.parent() {
            ensure_plain_dir_chain(parent)
                .map_err(|e| ExtractError::Io(format!("create parent dir: {e}")))?;
            let canon_parent = parent
                .canonicalize()
                .map_err(|e| ExtractError::Io(format!("canonicalize parent dir: {e}")))?;
            if !canon_parent.starts_with(canon_dest) {
                return Err(ExtractError::UnsafeEntry(format!(
                    "resolved parent escaped staging root for '{}'",
                    rel_path.display()
                )));
            }
        }
        check_plain_chain(&target_path)
            .map_err(|e| ExtractError::UnsafeEntry(format!("unsafe destination chain: {e}")))?;

        let mut out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target_path)
            .map_err(|e| ExtractError::Io(format!("create file {}: {e}", rel_path.display())))?;
        let mut hasher = Sha256Hasher::new()
            .map_err(|e| ExtractError::Io(format!("init sha256 hasher: {e}")))?;

        let mut written_for_file: u64 = 0;
        loop {
            if cancel.load(Ordering::Relaxed) {
                drop(out);
                return Err(ExtractError::Cancelled);
            }
            let n = entry
                .read(&mut copy_buf)
                .map_err(|e| ExtractError::Io(format!("decompress {}: {e}", rel_path.display())))?;
            if n == 0 {
                break;
            }
            written_for_file = written_for_file.saturating_add(n as u64);
            if written_for_file > limits.max_single_file_bytes {
                return Err(ExtractError::LimitExceeded(format!(
                    "actual decompressed file '{}' exceeded single-file cap",
                    rel_path.display()
                )));
            }
            total_bytes = total_bytes.saturating_add(n as u64);
            if total_bytes > limits.max_expanded_bytes {
                return Err(ExtractError::LimitExceeded(format!(
                    "actual decompressed archive exceeded {} bytes",
                    limits.max_expanded_bytes
                )));
            }
            hasher
                .update(&copy_buf[..n])
                .map_err(|e| ExtractError::Io(format!("hash {}: {e}", rel_path.display())))?;
            out.write_all(&copy_buf[..n])
                .map_err(|e| ExtractError::Io(format!("write {}: {e}", rel_path.display())))?;
        }
        out.flush()
            .map_err(|e| ExtractError::Io(format!("flush {}: {e}", rel_path.display())))?;
        let file_sha256 = hasher
            .finalize_hex()
            .map_err(|e| ExtractError::Io(format!("finalize hash {}: {e}", rel_path.display())))?;
        let mut cursor = lower_key.as_str();
        while let Some((anc, _)) = cursor.rsplit_once('/') {
            owned_directories.insert(anc.to_owned());
            cursor = anc;
        }
        owned_files.push(OwnedFileRecord {
            path: lower_key,
            size: written_for_file,
            sha256: file_sha256,
        });
        files_extracted += 1;
        if files_extracted.is_multiple_of(32) || files_extracted == 1 {
            on_progress(files_extracted, total_bytes);
        }
    }

    on_progress(files_extracted, total_bytes);
    Ok(ExtractionReport {
        files_extracted,
        directories_created,
        total_bytes,
        owned_directories,
        owned_files,
    })
}
