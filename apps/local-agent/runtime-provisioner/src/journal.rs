//! Durable per-runtime transaction journal & crash-recovery identity (RELEASE-01B-R1 P0-B).
//!
//! Security & durability contract:
//! - Replaces prefix-only remnant deletion with explicit transaction-owned directory identities.
//! - A directory matching `.st-*` / `.bk-*` / `.staging-*` / `.backup-*` is NEVER deleted unless
//!   its exact name is recorded in a valid `.sigmath-tx-journal.json` for the current managed root.
//! - Uses `File::sync_all()` (`FlushFileBuffers`) + `MoveFileExW(MOVEFILE_REPLACE_EXISTING |
//!   MOVEFILE_WRITE_THROUGH)` for atomic journal transitions on NTFS.
//!   NOTE: This provides deterministic crash safety against process termination/panic; it does NOT
//!   claim power-loss durability on storage devices with volatile write-back caching.
use crate::{
    fs_safety::{check_plain_chain, random_hex, wide},
    manifest::RuntimeKind,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
};

pub const JOURNAL_SCHEMA_VERSION: u32 = 1;
pub const JOURNAL_FILENAME: &str = ".sigmath-tx-journal.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TxPhase {
    DownloadStarted,
    ArchiveVerified,
    ExtractionStarted,
    StagingVerified,
    BackupMoved,
    Promoted,
    BackupCleanupPending,
    Completed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TransactionJournal {
    pub schema_version: u32,
    pub tx_id: String,
    pub kind: RuntimeKind,
    pub pin: String,
    pub archive_sha256: String,
    pub parent_dir: String,
    pub target_dir: String,
    pub download_dir: String,
    pub staging_dir_name: String,
    pub backup_dir_name: String,
    pub phase: TxPhase,
    pub staging_inventory_id: Option<String>,
    pub backup_inventory_id: Option<String>,
    pub cleanup_error: Option<String>,
    pub updated_at: String,
}

impl TransactionJournal {
    pub fn new(
        kind: RuntimeKind,
        pin: &str,
        archive_sha256: &str,
        parent_dir: &Path,
        target_dir: &Path,
        work_root: &Path,
    ) -> io::Result<Self> {
        let tx_id = random_hex(4)?;
        let kind_s = kind.as_str();
        Ok(Self {
            schema_version: JOURNAL_SCHEMA_VERSION,
            tx_id: tx_id.clone(),
            kind,
            pin: pin.to_owned(),
            archive_sha256: archive_sha256.to_ascii_lowercase(),
            parent_dir: parent_dir.display().to_string(),
            target_dir: target_dir.display().to_string(),
            download_dir: work_root
                .join(format!("prov-{kind_s}-{tx_id}"))
                .display()
                .to_string(),
            staging_dir_name: format!(".st-{kind_s}-{tx_id}"),
            backup_dir_name: format!(".bk-{kind_s}-{tx_id}"),
            phase: TxPhase::DownloadStarted,
            staging_inventory_id: None,
            backup_inventory_id: None,
            cleanup_error: None,
            updated_at: now_unix_string(),
        })
    }

    pub fn journal_path(parent_dir: &Path) -> PathBuf {
        parent_dir.join(JOURNAL_FILENAME)
    }

    pub fn staging_path(&self, parent_dir: &Path) -> PathBuf {
        parent_dir.join(&self.staging_dir_name)
    }

    pub fn backup_path(&self, parent_dir: &Path) -> PathBuf {
        parent_dir.join(&self.backup_dir_name)
    }

    pub fn set_phase(&mut self, phase: TxPhase, parent_dir: &Path) -> io::Result<()> {
        let mut next = self.clone();
        next.phase = phase;
        next.updated_at = now_unix_string();
        write_journal_atomic(parent_dir, &next)?;
        *self = next;
        Ok(())
    }

    pub fn set_cleanup_error(&mut self, err: String, parent_dir: &Path) -> io::Result<()> {
        self.cleanup_error = Some(err);
        self.updated_at = now_unix_string();
        write_journal_atomic(parent_dir, self)
    }
}

fn now_unix_string() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

fn lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Atomically persists the transaction journal (`sync_all` + `MoveFileExW(REPLACE_EXISTING | WRITE_THROUGH)`).
pub fn write_journal_atomic(parent_dir: &Path, journal: &TransactionJournal) -> io::Result<()> {
    check_plain_chain(parent_dir)?;
    let dest = TransactionJournal::journal_path(parent_dir);
    if fs::symlink_metadata(&dest)
        .is_ok_and(|m| m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Refusing reparse point at transaction journal path",
        ));
    }
    let tmp_name = format!(".sigmath-tx-journal.tmp.{}", random_hex(4)?);
    let tmp = parent_dir.join(tmp_name);
    let bytes = serde_json::to_vec_pretty(journal)
        .map_err(|e| io::Error::other(format!("serialize transaction journal: {e}")))?;
    {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(&bytes)?;
        f.write_all(b"\n")?;
        f.sync_all()?;
    }
    let src_w = wide(&tmp);
    let dst_w = wide(&dest);
    // SAFETY: NUL-terminated UTF-16 paths; synchronous Win32 atomic file replacement.
    let ok = unsafe {
        MoveFileExW(
            src_w.as_ptr(),
            dst_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok == 0 {
        let err = io::Error::last_os_error();
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

pub fn remove_journal_if_present(parent_dir: &Path) -> io::Result<()> {
    let path = TransactionJournal::journal_path(parent_dir);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) => {
            if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !m.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Refusing to remove non-plain journal file",
                ));
            }
            fs::remove_file(&path)
        }
    }
}

#[derive(Debug)]
pub enum JournalLoad {
    Absent,
    Valid(Box<TransactionJournal>),
    Corrupt(String),
}

pub fn load_journal(
    parent_dir: &Path,
    expected_kind: RuntimeKind,
    expected_pin: &str,
    target: &Path,
    work: &Path,
    archive: &str,
) -> JournalLoad {
    let path = TransactionJournal::journal_path(parent_dir);
    let meta = match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return JournalLoad::Absent,
        Err(e) => return JournalLoad::Corrupt(format!("cannot inspect journal: {e}")),
        Ok(m) => m,
    };
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_file() {
        return JournalLoad::Corrupt("journal path is a reparse point or non-file".into());
    }
    if meta.len() > 64 * 1024 {
        return JournalLoad::Corrupt("journal exceeds 64 KiB limit".into());
    }
    let raw = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => return JournalLoad::Corrupt(format!("read journal failed: {e}")),
    };
    let parsed: TransactionJournal = match serde_json::from_str(&raw) {
        Ok(j) => j,
        Err(e) => return JournalLoad::Corrupt(format!("parse journal JSON failed: {e}")),
    };
    let kind = expected_kind.as_str();
    let id = &parsed.tx_id;
    let download = work.join(format!("prov-{kind}-{id}"));
    let verified_stage = !matches!(
        parsed.phase,
        TxPhase::DownloadStarted | TxPhase::ArchiveVerified | TxPhase::ExtractionStarted
    );
    if parsed.schema_version != JOURNAL_SCHEMA_VERSION
        || parsed.kind != expected_kind
        || parsed.pin != expected_pin
        || parsed.archive_sha256 != archive
        || !lower_hex(id, 8)
        || !lower_hex(archive, 64)
        || parsed.parent_dir != parent_dir.to_string_lossy()
        || parsed.target_dir != target.to_string_lossy()
        || parsed.download_dir != download.to_string_lossy()
        || parsed.staging_dir_name != format!(".st-{kind}-{id}")
        || parsed.backup_dir_name != format!(".bk-{kind}-{id}")
        || verified_stage != parsed.staging_inventory_id.is_some()
        || parsed
            .staging_inventory_id
            .iter()
            .chain(&parsed.backup_inventory_id)
            .any(|v| !lower_hex(v, 32))
        || (parsed.backup_inventory_id.is_some()
            && parsed.backup_inventory_id == parsed.staging_inventory_id)
        || (parsed.phase == TxPhase::BackupMoved && parsed.backup_inventory_id.is_none())
    {
        return JournalLoad::Corrupt(
            "transaction identity or phase inconsistent with managed runtime".into(),
        );
    }
    for dir in [
        target,
        &download,
        &parsed.staging_path(parent_dir),
        &parsed.backup_path(parent_dir),
    ] {
        if let Err(e) = check_plain_chain(dir) {
            return JournalLoad::Corrupt(format!("unsafe transaction path: {e}"));
        }
    }
    JournalLoad::Valid(Box::new(parsed))
}

/// Lists any sibling directory/entry inside `parent_dir` other than `expected_target_name`,
/// the journal file itself, and any exact journaled staging/backup names.
/// Unjournaled entries matching `.st-*`, `.bk-*`, `.staging-*`, `.backup-*` are NEVER auto-deleted.
pub fn find_unjournaled_remnants(
    parent_dir: &Path,
    expected_target_name: &str,
    journal: Option<&TransactionJournal>,
) -> Vec<String> {
    let Ok(rd) = fs::read_dir(parent_dir) else {
        return Vec::new();
    };
    let mut unknown = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.eq_ignore_ascii_case(expected_target_name)
            || name.eq_ignore_ascii_case(JOURNAL_FILENAME)
            || name.starts_with(".sigmath-tx-journal.tmp.")
        {
            continue;
        }
        if let Some(j) = journal
            && (name.eq_ignore_ascii_case(&j.staging_dir_name)
                || name.eq_ignore_ascii_case(&j.backup_dir_name))
        {
            continue;
        }
        if name.starts_with(".st-")
            || name.starts_with(".bk-")
            || name.starts_with(".staging-")
            || name.starts_with(".backup-")
        {
            unknown.push(name);
        }
    }
    unknown.sort();
    unknown
}
