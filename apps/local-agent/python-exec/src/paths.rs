//! Deterministic runtime and staging path resolution.
//!
//! Enforces an explicit build boundary between distributed release binaries and
//! developer checkout builds:
//! - With `--features release-layout` (mandatory for distributed release staging):
//!   `CARGO_MANIFEST_DIR` and `%USERPROFILE%\.elan` are NOT compiled in. The binary
//!   unconditionally resolves exclusively under `%LOCALAPPDATA%\Sigmath\` with
//!   fixed-drive, non-reparse, and canonical containment checks. It can never
//!   downgrade to developer mode.
//! - Without `release-layout` (developer checkout builds & `cargo test`): preserves
//!   the developer layout only when `current_exe()` resides inside `<agent_dir>/target`,
//!   and still defaults to `RuntimeMode::Release` if relocated elsewhere.
use crate::python_spike::check_path;
use std::{
    fs, io,
    os::windows::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, LocalFree},
    Security::{
        Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1},
        SECURITY_ATTRIBUTES,
    },
    Storage::FileSystem::{CreateDirectoryW, FILE_ATTRIBUTE_REPARSE_POINT},
};

pub(crate) const LEAN_TOOLCHAIN_DIR: &str = "leanprover--lean4---v4.35.0";
const PRIVATE_SDDL: &str = "D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)";

#[cfg(feature = "release-layout")]
#[used]
static RELEASE_LAYOUT_BUILD_MARKER: &[u8] = b"SIGMATH_RELEASE_LAYOUT_VERIFIED_V1";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RuntimeMode {
    Release,
    #[cfg(not(feature = "release-layout"))]
    DeveloperCheckout,
}

fn invalid(msg: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg)
}

#[cfg(not(feature = "release-layout"))]
pub(crate) fn agent_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .into()
}

#[cfg(not(feature = "release-layout"))]
pub(crate) fn mode_for(exe_path: &Path, dev_target: Option<&Path>) -> RuntimeMode {
    let Some(target) = dev_target else {
        return RuntimeMode::Release;
    };
    let (Ok(canon_exe), Ok(canon_target)) = (exe_path.canonicalize(), target.canonicalize()) else {
        return RuntimeMode::Release;
    };
    if canon_exe.starts_with(&canon_target) {
        RuntimeMode::DeveloperCheckout
    } else {
        RuntimeMode::Release
    }
}

#[cfg(feature = "release-layout")]
pub(crate) fn runtime_mode() -> RuntimeMode {
    RuntimeMode::Release
}

#[cfg(not(feature = "release-layout"))]
pub(crate) fn runtime_mode() -> RuntimeMode {
    let Ok(exe) = std::env::current_exe() else {
        return RuntimeMode::Release;
    };
    let dev_target = agent_dir().join("target");
    mode_for(&exe, Some(&dev_target))
}

fn validated_dir(path: &Path) -> io::Result<()> {
    check_path(path)?;
    let meta = fs::symlink_metadata(path)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_dir() {
        return Err(invalid("expected plain directory"));
    }
    Ok(())
}

pub(crate) fn release_root_from(local_app_data: &Path) -> io::Result<PathBuf> {
    validated_dir(local_app_data)?;
    Ok(local_app_data.join("Sigmath"))
}

fn release_root() -> io::Result<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "LOCALAPPDATA unavailable"))?;
    release_root_from(&base)
}

pub(crate) fn python_runtimes_root() -> io::Result<PathBuf> {
    match runtime_mode() {
        RuntimeMode::Release => Ok(release_root()?.join("runtimes").join("python")),
        #[cfg(not(feature = "release-layout"))]
        RuntimeMode::DeveloperCheckout => Ok(agent_dir().join("target/python-managed")),
    }
}

pub(crate) fn lean_runtimes_root() -> io::Result<PathBuf> {
    match runtime_mode() {
        RuntimeMode::Release => Ok(release_root()?.join("runtimes").join("lean")),
        #[cfg(not(feature = "release-layout"))]
        RuntimeMode::DeveloperCheckout => {
            let profile = std::env::var_os("USERPROFILE")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "profile missing"))?;
            Ok(profile.join(".elan").join("toolchains"))
        }
    }
}

pub(crate) fn work_parent() -> io::Result<PathBuf> {
    match runtime_mode() {
        RuntimeMode::Release => Ok(release_root()?.join("work")),
        #[cfg(not(feature = "release-layout"))]
        RuntimeMode::DeveloperCheckout => Ok(agent_dir().join("target")),
    }
}

pub(crate) fn cli_inputs_dir() -> io::Result<PathBuf> {
    match runtime_mode() {
        RuntimeMode::Release => Ok(release_root()?.join("manual-python-input")),
        #[cfg(not(feature = "release-layout"))]
        RuntimeMode::DeveloperCheckout => Ok(agent_dir().join("target/manual-python-input")),
    }
}

pub(crate) fn cli_work_dir() -> io::Result<PathBuf> {
    match runtime_mode() {
        RuntimeMode::Release => Ok(release_root()?.join("manual-python-work")),
        #[cfg(not(feature = "release-layout"))]
        RuntimeMode::DeveloperCheckout => Ok(agent_dir().join("target/manual-python-work")),
    }
}

fn create_private_dir_if_missing(dir: &Path, private_sddl: bool) -> io::Result<()> {
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
    if private_sddl {
        let sddl: Vec<u16> = PRIVATE_SDDL.encode_utf16().chain(Some(0)).collect();
        // SAFETY: wide buffers stay alive through the synchronous Win32 calls;
        // ConvertStringSecurityDescriptorToSecurityDescriptorW allocates `sd` freed by LocalFree.
        unsafe {
            let mut sd = std::ptr::null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                std::ptr::null_mut(),
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            let attr = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd,
                bInheritHandle: 0,
            };
            let ok = CreateDirectoryW(wide.as_ptr(), &attr);
            let err = io::Error::last_os_error();
            LocalFree(sd);
            if ok == 0 && err.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
                return Err(err);
            }
        }
    } else {
        match fs::create_dir(dir) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    validated_dir(dir)
}

pub(crate) fn ensure_release_work_parent(local_app_data: &Path) -> io::Result<PathBuf> {
    let root = release_root_from(local_app_data)?;
    create_private_dir_if_missing(&root, false)?;
    let work = root.join("work");
    create_private_dir_if_missing(&work, true)?;
    let canon_base = local_app_data.canonicalize()?;
    let canon_work = work.canonicalize()?;
    if !canon_work.starts_with(&canon_base) {
        return Err(invalid("work directory escaped LOCALAPPDATA"));
    }
    Ok(work)
}

pub(crate) fn ensure_work_parent() -> io::Result<PathBuf> {
    match runtime_mode() {
        RuntimeMode::Release => {
            let base = std::env::var_os("LOCALAPPDATA")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| {
                    io::Error::new(io::ErrorKind::NotFound, "LOCALAPPDATA unavailable")
                })?;
            ensure_release_work_parent(&base)
        }
        #[cfg(not(feature = "release-layout"))]
        RuntimeMode::DeveloperCheckout => {
            let dir = agent_dir().join("target");
            validated_dir(&dir)?;
            Ok(dir)
        }
    }
}
