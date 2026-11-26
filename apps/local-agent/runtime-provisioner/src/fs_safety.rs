//! Windows filesystem safety, CNG SHA-256, PE x64 validation, disk/path preflight,
//! cross-process provisioning mutex, and active-host detection (read-only; never kills processes).
use std::{
    ffi::OsStr,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    mem::{size_of, zeroed},
    os::windows::{
        ffi::OsStrExt,
        fs::MetadataExt,
        io::{FromRawHandle, OwnedHandle},
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, INVALID_HANDLE_VALUE, LocalFree},
    Security::{
        Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
        Cryptography::{
            BCRYPT_ALG_HANDLE, BCRYPT_HASH_HANDLE, BCRYPT_SHA256_ALGORITHM,
            BCryptCloseAlgorithmProvider, BCryptCreateHash, BCryptDestroyHash, BCryptFinishHash,
            BCryptHashData, BCryptOpenAlgorithmProvider,
        },
        SECURITY_ATTRIBUTES,
    },
    Storage::FileSystem::{
        CreateDirectoryW, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT,
        GetDiskFreeSpaceExW, GetDriveTypeW, SetFileAttributesW,
    },
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        Threading::{
            CreateMutexW, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW, ReleaseMutex,
        },
    },
};

const PRIVATE_SDDL: &str = "D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)";
const DRIVE_FIXED: u32 = 3;
/// Conservative Windows MAX_PATH ceiling leaving room below 260 characters for `lean.exe`
/// (`x86_64-w64-windows-gnu`) which resolves `.olean` paths via non-extended Win32 APIs.
pub const MAX_SAFE_WIN32_PATH_CHARS: usize = 248;

pub fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

pub fn random_hex(bytes_len: usize) -> io::Result<String> {
    let mut buf = vec![0u8; bytes_len];
    getrandom::fill(&mut buf).map_err(|_| io::Error::other("OS random generation failed"))?;
    Ok(hex(&buf))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn cng_check(status: i32) -> io::Result<()> {
    if status < 0 {
        Err(io::Error::other("Windows CNG SHA-256 operation failed"))
    } else {
        Ok(())
    }
}

/// Streaming Windows CNG SHA-256 hasher (zero third-party crypto dependency).
pub struct Sha256Hasher {
    provider: BCRYPT_ALG_HANDLE,
    hash: BCRYPT_HASH_HANDLE,
}

impl Sha256Hasher {
    pub fn new() -> io::Result<Self> {
        // SAFETY: CNG allocates opaque handles released in Drop (`hash` before `provider`).
        unsafe {
            let mut provider = null_mut();
            cng_check(BCryptOpenAlgorithmProvider(
                &mut provider,
                BCRYPT_SHA256_ALGORITHM,
                null(),
                0,
            ))?;
            let mut hash = null_mut();
            let res = BCryptCreateHash(provider, &mut hash, null_mut(), 0, null(), 0, 0);
            if res < 0 {
                BCryptCloseAlgorithmProvider(provider, 0);
                return Err(io::Error::other("Windows CNG CreateHash failed"));
            }
            Ok(Self { provider, hash })
        }
    }

    pub fn update(&mut self, data: &[u8]) -> io::Result<()> {
        if data.is_empty() {
            return Ok(());
        }
        // SAFETY: `self.hash` is valid and `data` stays alive through the synchronous call.
        for chunk in data.chunks(u32::MAX as usize) {
            unsafe {
                cng_check(BCryptHashData(
                    self.hash,
                    chunk.as_ptr(),
                    chunk.len() as u32,
                    0,
                ))?;
            }
        }
        Ok(())
    }

    pub fn finalize_hex(self) -> io::Result<String> {
        let mut out = [0u8; 32];
        // SAFETY: `out` is 32 bytes matching SHA-256 output; `self` drops immediately after.
        unsafe {
            cng_check(BCryptFinishHash(
                self.hash,
                out.as_mut_ptr(),
                out.len() as u32,
                0,
            ))?;
        }
        Ok(hex(&out))
    }
}

impl Drop for Sha256Hasher {
    fn drop(&mut self) {
        // SAFETY: `hash` is always destroyed before closing its `provider`.
        unsafe {
            BCryptDestroyHash(self.hash);
            BCryptCloseAlgorithmProvider(self.provider, 0);
        }
    }
}

pub fn sha256_bytes(data: &[u8]) -> io::Result<String> {
    let mut hasher = Sha256Hasher::new()?;
    hasher.update(data)?;
    hasher.finalize_hex()
}

pub fn sha256_file(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256Hasher::new()?;
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n])?;
    }
    hasher.finalize_hex()
}

pub fn verify_pe_x64(path: &Path) -> io::Result<()> {
    let mut file = File::open(path)?;
    let mut dos = [0u8; 64];
    file.read_exact(&mut dos)?;
    if &dos[..2] != b"MZ" {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Not a valid PE binary: {}", path.display()),
        ));
    }
    let pe_offset = u32::from_le_bytes(dos[60..64].try_into().unwrap()) as u64;
    file.seek(SeekFrom::Start(pe_offset))?;
    let mut sig = [0u8; 6];
    file.read_exact(&mut sig)?;
    if sig != *b"PE\0\0\x64\x86" {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Binary is not Windows x64 PE: {}", path.display()),
        ));
    }
    Ok(())
}

/// Validates that `path` is an absolute fixed-drive Windows path with zero traversal
/// segments and zero reparse points/symlinks/junctions on any existing ancestor or leaf.
pub fn check_plain_chain(path: &Path) -> io::Result<()> {
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("Expected absolute Windows drive path: {}", path.display()),
        ));
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "Unsupported path prefix (fixed drive required): {}",
                path.display()
            ),
        ));
    };
    if components.next() != Some(Component::RootDir) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("Missing drive root directory: {}", path.display()),
        ));
    }
    let root = format!("{}:\\", char::from(letter));
    let root_wide = wide(&root);
    // SAFETY: `root_wide` is NUL-terminated UTF-16.
    if unsafe { GetDriveTypeW(root_wide.as_ptr()) } != DRIVE_FIXED {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("Sigmath runtimes require a local fixed drive: {root}"),
        ));
    }
    let mut cursor = PathBuf::from(root);
    for part in components {
        let Component::Normal(name) = part else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("Path contains disallowed segment: {}", path.display()),
            ));
        };
        cursor.push(name);
        match fs::symlink_metadata(&cursor) {
            Ok(meta) => {
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        format!(
                            "Refusing symlink/junction/reparse point: {}",
                            cursor.display()
                        ),
                    ));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

pub fn is_reparse_point(path: &Path) -> io::Result<bool> {
    let meta = fs::symlink_metadata(path)?;
    Ok(meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
}

pub fn ensure_plain_dir_chain(path: &Path) -> io::Result<()> {
    check_plain_chain(path)?;
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Missing drive prefix",
        ));
    };
    let Some(Component::RootDir) = components.next() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Missing root dir",
        ));
    };
    let mut cursor = PathBuf::new();
    cursor.push(prefix.as_os_str());
    cursor.push(Path::new("\\"));
    for part in components {
        let Component::Normal(name) = part else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid path segment",
            ));
        };
        cursor.push(name);
        match fs::symlink_metadata(&cursor) {
            Ok(meta) => {
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        format!("Expected plain directory: {}", cursor.display()),
                    ));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                fs::create_dir(&cursor)?;
            }
            Err(e) => return Err(e),
        }
    }
    check_plain_chain(path)
}

/// Creates a directory with a private owner+SYSTEM-only Windows DACL (`PRIVATE_SDDL`).
pub fn create_private_dir(dir: &Path) -> io::Result<()> {
    check_plain_chain(dir)?;
    if let Some(parent) = dir.parent() {
        ensure_plain_dir_chain(parent)?;
    }
    let wide_dir = wide(dir);
    let sddl = wide(PRIVATE_SDDL);
    // SAFETY: wide buffers stay alive through the synchronous Win32 calls;
    // `sd` allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW is freed by LocalFree.
    unsafe {
        let mut sd = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let attr = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        let ok = CreateDirectoryW(wide_dir.as_ptr(), &attr);
        let err = io::Error::last_os_error();
        LocalFree(sd);
        if ok == 0 && err.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
            return Err(err);
        }
    }
    check_plain_chain(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Expected plain private directory: {}", dir.display()),
        ));
    }
    Ok(())
}

/// Checks available free disk space on the volume containing `path`.
pub fn check_free_disk_space(path: &Path, required_bytes: u64) -> io::Result<u64> {
    let mut probe = path.to_path_buf();
    while !probe.exists() {
        if !probe.pop() {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                format!(
                    "No existing ancestor for disk-space check: {}",
                    path.display()
                ),
            ));
        }
    }
    let w = wide(&probe);
    let mut free_for_caller: u64 = 0;
    let mut total: u64 = 0;
    let mut total_free: u64 = 0;
    // SAFETY: valid NUL-terminated path and aligned u64 out-pointers.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            w.as_ptr(),
            &mut free_for_caller,
            &mut total,
            &mut total_free,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    if free_for_caller < required_bytes {
        let need_mib = required_bytes.div_ceil(1024 * 1024);
        let have_mib = free_for_caller / (1024 * 1024);
        return Err(io::Error::new(
            io::ErrorKind::StorageFull,
            format!(
                "Insufficient free disk space on {}: need at least {need_mib} MiB, only {have_mib} MiB available.",
                probe.display()
            ),
        ));
    }
    Ok(free_for_caller)
}

/// Enforces Lean's Windows `MAX_PATH` constraint BEFORE downloading a single byte.
/// Never modifies global Windows long-path policy.
pub fn check_path_length_budget(
    target_dir: &Path,
    max_relative_path_chars: usize,
    runtime_label: &str,
) -> Result<(), String> {
    let base_chars = target_dir.as_os_str().encode_wide().count();
    let worst_case = base_chars
        .saturating_add(1)
        .saturating_add(max_relative_path_chars);
    if worst_case > MAX_SAFE_WIN32_PATH_CHARS {
        return Err(format!(
            "{runtime_label} installation path is too long for Windows non-long-path toolchains ({worst_case} chars > {MAX_SAFE_WIN32_PATH_CHARS}-char safe limit for '{}'). Use a shorter Windows user profile / LOCALAPPDATA path instead of modifying global Windows policy.",
            target_dir.display()
        ));
    }
    Ok(())
}

/// Safely removes a contained directory under `expected_parent`, refusing any symlink,
/// junction, reparse point, or path escape anywhere in the subtree.
pub fn safe_remove_contained_dir(dir: &Path, expected_parent: &Path) -> io::Result<()> {
    if !dir.exists() && fs::symlink_metadata(dir).is_err() {
        return Ok(());
    }
    check_plain_chain(expected_parent)?;
    check_plain_chain(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Refusing cleanup of non-plain directory: {}", dir.display()),
        ));
    }
    let canon_parent = expected_parent.canonicalize()?;
    let canon_dir = dir.canonicalize()?;
    if canon_dir.parent() != Some(canon_parent.as_path()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "Refusing cleanup outside expected parent ({} not directly under {})",
                dir.display(),
                expected_parent.display()
            ),
        ));
    }
    remove_tree_no_reparse(&canon_dir)
}

fn remove_tree_no_reparse(dir: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "Refusing to traverse reparse point during cleanup: {}",
                dir.display()
            ),
        ));
    }
    let mut deferred_marker: Option<PathBuf> = None;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let child = entry.path();
        let cmeta = fs::symlink_metadata(&child)?;
        if cmeta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("Refusing to delete reparse point: {}", child.display()),
            ));
        }
        if cmeta.is_dir() {
            remove_tree_no_reparse(&child)?;
        } else {
            if entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(".sigmath-managed-runtime.json")
            {
                deferred_marker = Some(child);
                continue;
            }
            // Clear Windows read-only attribute on extracted files before unlink (never weakens ACLs).
            let attrs = cmeta.file_attributes();
            if attrs & FILE_ATTRIBUTE_READONLY != 0 {
                let w = wide(&child);
                unsafe {
                    SetFileAttributesW(w.as_ptr(), attrs & !FILE_ATTRIBUTE_READONLY);
                }
            }
            fs::remove_file(&child)?;
            #[cfg(test)]
            if dir
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with(".bk-"))
            {
                crate::transaction::halt_window("partial_cleanup");
            }
        }
    }
    if let Some(marker) = deferred_marker {
        let mmeta = fs::symlink_metadata(&marker)?;
        let attrs = mmeta.file_attributes();
        if attrs & FILE_ATTRIBUTE_READONLY != 0 {
            let w = wide(&marker);
            unsafe {
                SetFileAttributesW(w.as_ptr(), attrs & !FILE_ATTRIBUTE_READONLY);
            }
        }
        fs::remove_file(&marker)?;
    }
    fs::remove_dir(dir)
}

/// Per-`LOCALAPPDATA` named Windows mutex preventing concurrent provisioning or conflicting updates.
pub struct ProvisionMutex {
    handle: OwnedHandle,
}

impl ProvisionMutex {
    pub fn acquire(local_app_data: &Path) -> Result<Self, String> {
        let normalized = local_app_data.to_string_lossy().to_ascii_lowercase();
        let tag = sha256_bytes(normalized.as_bytes())
            .map_err(|e| format!("Could not compute lock identity: {e}"))?;
        let name = format!("Local\\SigmathRuntimeProvisioner-{}", &tag[..24]);
        let wide_name = wide(&name);
        // SAFETY: `wide_name` is NUL-terminated; returned handle is owned and checked for NULL.
        unsafe {
            let raw = CreateMutexW(null(), 1, wide_name.as_ptr());
            if raw.is_null() {
                return Err(format!(
                    "Could not acquire runtime provisioning lock: {}",
                    io::Error::last_os_error()
                ));
            }
            let err = io::Error::last_os_error();
            let owned = OwnedHandle::from_raw_handle(raw);
            if err.raw_os_error() == Some(ERROR_ALREADY_EXISTS as i32) {
                return Err(
                    "Another Sigmath runtime provisioning operation is already in progress. Wait for it to finish before retrying."
                        .to_owned(),
                );
            }
            Ok(Self { handle: owned })
        }
    }
}

impl Drop for ProvisionMutex {
    fn drop(&mut self) {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: we acquired initial ownership of the mutex in `acquire`.
        unsafe {
            ReleaseMutex(self.handle.as_raw_handle());
        }
    }
}

/// Read-only inspection of active processes. Refuses runtime mutations while a Sigmath host
/// or a runtime binary inside `<local_app_data>\Sigmath\runtimes` is running. NEVER kills any process.
pub fn assert_no_active_host_or_runtime(local_app_data: &Path) -> Result<(), String> {
    let runtimes_prefix = local_app_data
        .join("Sigmath")
        .join("runtimes")
        .canonicalize()
        .ok()
        .map(|p| strip_verbatim_prefix(&p).to_ascii_lowercase());

    // SAFETY: standard Toolhelp snapshot iteration; handles are always closed before return.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Err(format!(
                "Could not inspect running processes safely: {}",
                io::Error::last_os_error()
            ));
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let my_pid = std::process::id();
        let mut ok = Process32FirstW(snap, &mut entry);
        let mut conflict: Option<String> = None;
        while ok != 0 {
            if entry.th32ProcessID != my_pid {
                let exe_name = utf16_nul_to_string(&entry.szExeFile);
                let lower_name = exe_name.to_ascii_lowercase();
                if lower_name == "sigmath-python-host.exe"
                    || lower_name == "notebook-local-agent.exe"
                {
                    conflict = Some(format!(
                        "Active Sigmath host detected ({exe_name}, PID {}). Stop the host in Sigmath Host Manager before modifying runtimes.",
                        entry.th32ProcessID
                    ));
                    break;
                }
                if let Some(ref prefix) = runtimes_prefix
                    && (lower_name == "python.exe" || lower_name == "lean.exe")
                    && let Some(full_path) = query_process_image_path(entry.th32ProcessID)
                {
                    let lower_full = full_path.to_ascii_lowercase();
                    if lower_full.starts_with(prefix) {
                        conflict = Some(format!(
                            "Active managed runtime process detected ({exe_name}, PID {}). Stop active execution before modifying runtimes.",
                            entry.th32ProcessID
                        ));
                        break;
                    }
                }
            }
            ok = Process32NextW(snap, &mut entry);
        }
        CloseHandle(snap);
        if let Some(reason) = conflict {
            return Err(reason);
        }
    }
    Ok(())
}

fn utf16_nul_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

fn strip_verbatim_prefix(path: &Path) -> String {
    let s = path.to_string_lossy();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_owned()
}

fn query_process_image_path(pid: u32) -> Option<String> {
    // SAFETY: read-only PROCESS_QUERY_LIMITED_INFORMATION handle, closed unconditionally.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}
