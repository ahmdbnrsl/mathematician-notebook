//! Shared Windows-native lifecycle synchronization contract (RELEASE-01B-R1 P0-C).
//!
//! Coordinates Host Manager, notebook/execution hosts (`notebook-local-agent.exe`,
//! `sigmath-python-host.exe`), Runtime Provisioner (`sigmath-runtime-provisioner.exe`),
//! and Inno Setup (`Sigmath-Setup.exe` / `unins000.exe`) without any background daemon.
//!
//! Lock hierarchy (strictly enforced to prevent deadlocks):
//!   1. `AppLock`     — `%LOCALAPPDATA%\Sigmath\locks\app-<key(app_dir)>.lock`
//!   2. `RuntimeLock` — `%LOCALAPPDATA%\Sigmath\locks\runtime-<key(local_app_data\Sigmath)>.lock`
//!
//! Synchronization semantics (Windows NT kernel `LockFileEx`, `LOCKFILE_FAIL_IMMEDIATELY`):
//!   - Host Manager (idle):            `AppLock(Shared)`
//!   - Active Host (Manager + Child):  `AppLock(Shared)` -> `RuntimeLock(Shared)`
//!   - Runtime Provisioner (mutation): `AppLock(Shared)` -> `RuntimeLock(Exclusive)`
//!   - Installer / Uninstaller:        `AppLock(Exclusive)` -> `RuntimeLock(Exclusive)`
//!
//! Crash recovery:
//!   - All handles are created non-inheritable (`lpSecurityAttributes = null`).
//!   - On abrupt termination (`TerminateProcess` / crash), the Windows NT kernel
//!     immediately closes the file handle and releases the byte-range lock.
//!
//! Canonicalization:
//!   - Prevents path aliases (8.3 short paths, mixed case, trailing slashes, `\\?\`)
//!     from bypassing mutual exclusion.
//!   - Uses overflow-free dual 32-bit FNV-1a + SDBM key matching Inno Setup Pascal Script
//!     bit-for-bit.
#![allow(dead_code)]

use std::{
    ffi::{OsStr, c_void},
    fs, io,
    mem::zeroed,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::{null, null_mut},
};

const DRIVE_FIXED: u32 = 3;
const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
const FILE_SHARE_READ: u32 = 0x0000_0001;
const FILE_SHARE_WRITE: u32 = 0x0000_0002;
const FILE_SHARE_DELETE: u32 = 0x0000_0004;
const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const OPEN_ALWAYS: u32 = 4;
const LOCKFILE_FAIL_IMMEDIATELY: u32 = 0x0000_0001;
const LOCKFILE_EXCLUSIVE_LOCK: u32 = 0x0000_0002;
const ERROR_LOCK_VIOLATION: i32 = 33;
const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

#[repr(C)]
struct Overlapped {
    internal: usize,
    internal_high: usize,
    offset: u32,
    offset_high: u32,
    h_event: *mut c_void,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateFileW(
        lp_file_name: *const u16,
        dw_desired_access: u32,
        dw_share_mode: u32,
        lp_security_attributes: *const c_void,
        dw_creation_disposition: u32,
        dw_flags_and_attributes: u32,
        h_template_file: *mut c_void,
    ) -> *mut c_void;
    fn LockFileEx(
        h_file: *mut c_void,
        dw_flags: u32,
        dw_reserved: u32,
        n_number_of_bytes_to_lock_low: u32,
        n_number_of_bytes_to_lock_high: u32,
        lp_overlapped: *mut Overlapped,
    ) -> i32;
    fn UnlockFileEx(
        h_file: *mut c_void,
        dw_reserved: u32,
        n_number_of_bytes_to_unlock_low: u32,
        n_number_of_bytes_to_unlock_high: u32,
        lp_overlapped: *mut Overlapped,
    ) -> i32;
    fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
    fn GetFullPathNameW(
        lp_file_name: *const u16,
        n_buffer_length: u32,
        lp_buffer: *mut u16,
        lp_file_part: *mut *mut u16,
    ) -> u32;
    fn GetLongPathNameW(
        lpsz_short_path: *const u16,
        lpsz_long_path: *mut u16,
        cch_buffer: u32,
    ) -> u32;
}

fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(Some(0)).collect()
}

fn expand_win32_path(path: &Path) -> PathBuf {
    let w = wide(path);
    let mut full_buf = vec![0u16; 32768];
    // SAFETY: valid NUL-terminated UTF-16 input and sized output buffer.
    let full_len = unsafe {
        GetFullPathNameW(
            w.as_ptr(),
            full_buf.len() as u32,
            full_buf.as_mut_ptr(),
            null_mut(),
        )
    } as usize;
    let full_path = if full_len > 0 && full_len < full_buf.len() {
        PathBuf::from(std::ffi::OsString::from_wide(&full_buf[..full_len]))
    } else {
        path.to_path_buf()
    };

    // Resolve nearest existing ancestor via canonicalize() + GetLongPathNameW to defeat 8.3 short aliases.
    let mut existing = full_path.clone();
    let mut suffix_parts: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else {
            break;
        };
        suffix_parts.push(name.to_os_string());
        if !existing.pop() {
            break;
        }
    }
    let mut resolved = if existing.exists() {
        existing.canonicalize().unwrap_or(existing)
    } else {
        full_path
    };
    for part in suffix_parts.into_iter().rev() {
        resolved.push(part);
    }

    let rw = wide(&resolved);
    let mut long_buf = vec![0u16; 32768];
    // SAFETY: valid NUL-terminated UTF-16 input and sized output buffer.
    let long_len =
        unsafe { GetLongPathNameW(rw.as_ptr(), long_buf.as_mut_ptr(), long_buf.len() as u32) }
            as usize;
    if long_len > 0 && long_len < long_buf.len() {
        PathBuf::from(std::ffi::OsString::from_wide(&long_buf[..long_len]))
    } else {
        resolved
    }
}

/// Canonicalizes a Windows path for lock keying:
/// - Expands relative paths and 8.3 short names.
/// - Strips `\\?\` verbatim prefix.
/// - Normalizes `/` to `\` and strips trailing `\` (except drive root `c:\`).
/// - Lowercases ASCII characters consistently with Windows NTFS path case-insensitivity.
pub fn canonical_path_string(path: &Path) -> String {
    let expanded = expand_win32_path(path);
    let raw = expanded.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let mut norm = stripped.replace('/', "\\");
    while norm.len() > 3 && norm.ends_with('\\') {
        norm.pop();
    }
    norm.to_ascii_lowercase()
}

/// Deterministic 64-bit key (dual 32-bit FNV-1a + SDBM) with overflow-free intermediate
/// arithmetic (`< 2^56`), replicated bit-for-bit in `sigmath-setup.iss` Pascal Script.
pub fn canonical_lock_key(path: &Path) -> String {
    let norm = canonical_path_string(path);
    let mut h1: u64 = 0x811c_9dc5;
    let mut h2: u64 = 0x9e37_79b9;
    for b in norm.as_bytes() {
        h1 ^= *b as u64;
        h1 = (h1.wrapping_mul(0x0100_0193)) & 0xFFFF_FFFF;
        h2 = (h2.wrapping_mul(65_599).wrapping_add(*b as u64)) & 0xFFFF_FFFF;
    }
    format!("{h1:08x}{h2:08x}")
}

fn check_fixed_plain_chain(path: &Path) -> io::Result<()> {
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Lock path requires absolute fixed Windows drive",
        ));
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Lock path requires local disk drive",
        ));
    };
    if components.next() != Some(Component::RootDir) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Lock path missing drive root",
        ));
    }
    let root = format!("{}:\\", char::from(letter));
    let rw = wide(&root);
    // SAFETY: NUL-terminated drive root string.
    if unsafe { GetDriveTypeW(rw.as_ptr()) } != DRIVE_FIXED {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Lock path requires fixed local drive",
        ));
    }
    let mut cursor = PathBuf::from(root);
    for part in components {
        let Component::Normal(name) = part else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Lock path contains disallowed segment",
            ));
        };
        cursor.push(name);
        match fs::symlink_metadata(&cursor) {
            Ok(meta) => {
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        format!("Refusing reparse point on lock path: {}", cursor.display()),
                    ));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn ensure_locks_dir(local_app_data: &Path) -> Result<PathBuf, LockError> {
    check_fixed_plain_chain(local_app_data).map_err(|e| LockError::System(e.to_string()))?;
    let sigmath_dir = local_app_data.join("Sigmath");
    let locks_dir = sigmath_dir.join("locks");
    for dir in [&sigmath_dir, &locks_dir] {
        match fs::symlink_metadata(dir) {
            Ok(meta) => {
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
                    return Err(LockError::System(format!(
                        "Refusing non-plain lock directory: {}",
                        dir.display()
                    )));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if let Err(ce) = fs::create_dir(dir)
                    && ce.kind() != io::ErrorKind::AlreadyExists
                {
                    return Err(LockError::System(format!(
                        "Could not create lock directory {}: {ce}",
                        dir.display()
                    )));
                }
                let meta = fs::symlink_metadata(dir)
                    .map_err(|e| LockError::System(format!("Inspect lock directory: {e}")))?;
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
                    return Err(LockError::System(format!(
                        "Refusing reparse lock directory: {}",
                        dir.display()
                    )));
                }
            }
            Err(e) => {
                return Err(LockError::System(format!(
                    "Cannot access lock directory {}: {e}",
                    dir.display()
                )));
            }
        }
    }
    Ok(locks_dir)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockMode {
    Shared,
    Exclusive,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LockError {
    Busy(String),
    System(String),
}

impl std::fmt::Display for LockError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Busy(msg) => write!(f, "{msg}"),
            Self::System(msg) => write!(f, "Lifecycle synchronization unavailable: {msg}"),
        }
    }
}

struct FileLock {
    handle: OwnedHandle,
}

impl FileLock {
    fn try_acquire(lock_file: &Path, mode: LockMode, busy_msg: &str) -> Result<Self, LockError> {
        check_fixed_plain_chain(lock_file).map_err(|e| LockError::System(e.to_string()))?;
        let w = wide(lock_file);
        // SAFETY: `w` is NUL-terminated UTF-16; `lpSecurityAttributes = null` guarantees non-inheritable handle.
        let raw = unsafe {
            CreateFileW(
                w.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                null(),
                OPEN_ALWAYS,
                FILE_ATTRIBUTE_NORMAL,
                null_mut(),
            )
        };
        if raw == INVALID_HANDLE_VALUE || raw.is_null() {
            return Err(LockError::System(format!(
                "Open lock file {} failed: {}",
                lock_file.display(),
                io::Error::last_os_error()
            )));
        }
        // SAFETY: `raw` is a newly created valid file handle owned exclusively here.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        if let Ok(meta) = fs::symlink_metadata(lock_file)
            && (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_file())
        {
            return Err(LockError::System(format!(
                "Refusing reparse or non-file lock object: {}",
                lock_file.display()
            )));
        }

        let flags = match mode {
            LockMode::Shared => LOCKFILE_FAIL_IMMEDIATELY,
            LockMode::Exclusive => LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
        };
        let mut overlapped: Overlapped = unsafe { zeroed() };
        // SAFETY: synchronous non-blocking LockFileEx on valid owned handle; overlapped stays live during call.
        let ok = unsafe { LockFileEx(handle.as_raw_handle(), flags, 0, 1, 0, &mut overlapped) };
        if ok == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_LOCK_VIOLATION) {
                return Err(LockError::Busy(busy_msg.to_owned()));
            }
            return Err(LockError::System(format!(
                "LockFileEx({}) failed: {err}",
                lock_file.display()
            )));
        }
        Ok(Self { handle })
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        let mut overlapped: Overlapped = unsafe { zeroed() };
        // SAFETY: unlocks the 1-byte range acquired in `try_acquire` before `OwnedHandle` closes.
        unsafe {
            let _ = UnlockFileEx(self.handle.as_raw_handle(), 0, 1, 0, &mut overlapped);
        }
    }
}

/// Ordered multi-level lifecycle synchronization guard.
/// Field declaration order guarantees Rust drops `_runtime_lock` BEFORE `_app_lock`
/// (exact reverse of acquisition order `AppLock -> RuntimeLock`).
pub struct LifecycleGuard {
    _runtime_lock: Option<FileLock>,
    _app_lock: FileLock,
}

impl LifecycleGuard {
    pub fn app_lock_path(app_dir: &Path, local_app_data: &Path) -> Result<PathBuf, LockError> {
        let locks_dir = ensure_locks_dir(local_app_data)?;
        let key = canonical_lock_key(app_dir);
        Ok(locks_dir.join(format!("app-{key}.lock")))
    }

    pub fn runtime_lock_path(local_app_data: &Path) -> Result<PathBuf, LockError> {
        let locks_dir = ensure_locks_dir(local_app_data)?;
        let sigmath_root = local_app_data.join("Sigmath");
        let key = canonical_lock_key(&sigmath_root);
        Ok(locks_dir.join(format!("runtime-{key}.lock")))
    }

    /// Host Manager idle lock: prevents installer/uninstaller from replacing app binaries
    /// while Host Manager is open, while still allowing Runtime Provisioner to run!
    pub fn for_host_manager_idle(app_dir: &Path, local_app_data: &Path) -> Result<Self, LockError> {
        let app_path = Self::app_lock_path(app_dir, local_app_data)?;
        let app_lock = FileLock::try_acquire(
            &app_path,
            LockMode::Shared,
            "Sigmath installation, repair, or uninstall is currently in progress. Wait for setup to finish before starting Host Manager.",
        )?;
        Ok(Self {
            _runtime_lock: None,
            _app_lock: app_lock,
        })
    }

    /// Active host lock (acquired by Host Manager during child lifetime AND by each running
    /// `notebook-local-agent.exe` / `sigmath-python-host.exe`): blocks installer/uninstaller
    /// AND blocks runtime provisioning/repair/removal!
    pub fn for_active_host(app_dir: &Path, local_app_data: &Path) -> Result<Self, LockError> {
        let app_path = Self::app_lock_path(app_dir, local_app_data)?;
        let app_lock = FileLock::try_acquire(
            &app_path,
            LockMode::Shared,
            "Cannot start Sigmath host while application installation, repair, or uninstall is in progress.",
        )?;
        let rt_path = Self::runtime_lock_path(local_app_data)?;
        let rt_lock = FileLock::try_acquire(
            &rt_path,
            LockMode::Shared,
            "Cannot start Sigmath host while Python/Lean runtime provisioning, repair, or removal is in progress.",
        )?;
        Ok(Self {
            _runtime_lock: Some(rt_lock),
            _app_lock: app_lock,
        })
    }

    /// Runtime provisioner / recovery / uninstall lock: blocks concurrent provisioners,
    /// blocks host startup, and blocks installer/uninstaller mutations!
    pub fn for_runtime_mutation(app_dir: &Path, local_app_data: &Path) -> Result<Self, LockError> {
        let app_path = Self::app_lock_path(app_dir, local_app_data)?;
        let app_lock = FileLock::try_acquire(
            &app_path,
            LockMode::Shared,
            "Cannot modify runtimes while Sigmath application installation, repair, or uninstall is in progress.",
        )?;
        let rt_path = Self::runtime_lock_path(local_app_data)?;
        let rt_lock = FileLock::try_acquire(
            &rt_path,
            LockMode::Exclusive,
            "Another Sigmath runtime provisioning operation or active local host is currently running. Stop the host or wait for the other operation to finish.",
        )?;
        Ok(Self {
            _runtime_lock: Some(rt_lock),
            _app_lock: app_lock,
        })
    }

    /// Exclusive application mutation lock (Installer / Repair / Upgrade / Uninstall):
    /// blocks ALL hosts, Host Manager, and Runtime Provisioners!
    pub fn for_app_mutation(app_dir: &Path, local_app_data: &Path) -> Result<Self, LockError> {
        let app_path = Self::app_lock_path(app_dir, local_app_data)?;
        let app_lock = FileLock::try_acquire(
            &app_path,
            LockMode::Exclusive,
            "Cannot modify the Sigmath application while Host Manager, a local host, or Runtime Provisioner is active.",
        )?;
        let rt_path = Self::runtime_lock_path(local_app_data)?;
        let rt_lock = FileLock::try_acquire(
            &rt_path,
            LockMode::Exclusive,
            "Cannot modify the Sigmath application while runtime provisioning or a local host is active.",
        )?;
        Ok(Self {
            _runtime_lock: Some(rt_lock),
            _app_lock: app_lock,
        })
    }
}
