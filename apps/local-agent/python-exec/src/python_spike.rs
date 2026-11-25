//! The pinned supervisor calls this crate-private adapter for Scenario::Python.
//! Only a reservation in manual.rs can lead to start; this binary has no fixed-worker CLI.
use crate::{sha256, subprocess::LaunchSpec};
use std::{
    collections::BTreeMap,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Component, Path, PathBuf, Prefix},
};
use windows_sys::Win32::{
    Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, GetDriveTypeW,
    },
    System::SystemInformation::GetSystemWindowsDirectoryW,
};

pub(crate) const MAX_SOURCE: usize = 8192;
pub(crate) const FLAGS: &[&str] = &["-I", "-S", "-B", "-u", "-X", "utf8"];
pub(crate) fn agent_dir() -> PathBuf {
    crate::paths::agent_dir()
}
pub(crate) fn inputs() -> PathBuf {
    agent_dir().join("target/manual-python-input")
}
pub(crate) use crate::manual::ReservedUnit as Fixture;
fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid local input")
}
pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
pub(crate) fn valid_name(name: &str) -> io::Result<()> {
    let stem = name.strip_suffix(".py").ok_or_else(invalid)?;
    let device = stem.to_ascii_uppercase();
    if stem.is_empty()
        || name.len() > 64
        || !stem
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        || matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (device.len() == 4
            && (device.starts_with("LPT") || device.starts_with("COM"))
            && device.as_bytes()[3].is_ascii_digit())
    {
        return Err(invalid());
    }
    Ok(())
}
// Fixed drive roots only. Refuse junctions and symlinks before descending.
pub(crate) fn check_path(path: &Path) -> io::Result<()> {
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(invalid());
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return Err(invalid());
    };
    if components.next() != Some(Component::RootDir) {
        return Err(invalid());
    }
    let root = format!("{}:\\", char::from(letter));
    let wide: Vec<u16> = OsStr::new(&root).encode_wide().chain(Some(0)).collect();
    if unsafe { GetDriveTypeW(wide.as_ptr()) } != 3 {
        return Err(invalid());
    }
    let mut current = PathBuf::from(root);
    for part in components {
        let Component::Normal(name) = part else {
            return Err(invalid());
        };
        current.push(name);
        if fs::symlink_metadata(&current)?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(invalid());
        }
    }
    Ok(())
}
fn shared_bytes(path: &Path, max: usize, share: u32) -> io::Result<(File, Vec<u8>)> {
    check_path(path)?;
    let f = OpenOptions::new()
        .read(true)
        .share_mode(share)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let m = f.metadata()?;
    if !m.is_file()
        || m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || m.len() > max as u64
    {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    (&f).take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max {
        return Err(invalid());
    }
    Ok((f, bytes))
}
pub(crate) fn locked_bytes(path: &Path, max: usize) -> io::Result<(File, Vec<u8>)> {
    shared_bytes(path, max, FILE_SHARE_READ)
}
pub(crate) fn unit_path(name: &str, staged: bool) -> io::Result<PathBuf> {
    if staged {
        Ok(crate::staging::root(name)?.join("source.py"))
    } else {
        Ok(inputs().join(name))
    }
}
#[cfg(test)]
pub(crate) fn source(name: &str) -> io::Result<(File, Vec<u8>)> {
    read_unit(name, false)
}
pub(crate) fn read_unit(name: &str, staged: bool) -> io::Result<(File, Vec<u8>)> {
    valid_name(name)?;
    let (file, bytes) = shared_bytes(
        &unit_path(name, staged)?,
        MAX_SOURCE,
        if staged {
            FILE_SHARE_READ
                | windows_sys::Win32::Storage::FileSystem::FILE_SHARE_DELETE
                | windows_sys::Win32::Storage::FileSystem::FILE_SHARE_WRITE
        } else {
            FILE_SHARE_READ
        },
    )?;
    std::str::from_utf8(&bytes).map_err(|_| invalid())?;
    Ok((file, bytes))
}
#[derive(serde::Deserialize)]
struct Manifest {
    key: String,
    version: String,
    build: String,
    sha256: String,
    installed_files: BTreeMap<String, String>,
}
pub(crate) const MANIFEST: &str = include_str!("../../python-spike-manifest.json");
pub(crate) struct Runtime {
    executable: PathBuf,
    _locks: Vec<File>,
    pub(crate) version: String,
    pub(crate) build: String,
    pub(crate) archive_hash: String,
}
pub(crate) fn runtime() -> io::Result<Runtime> {
    let root = crate::paths::python_runtimes_root()?;
    installation(&root)
}
pub(super) fn installation(root: &Path) -> io::Result<Runtime> {
    let m: Manifest = serde_json::from_str(MANIFEST)?;
    let dir = root.join(&m.key);
    let (_, build) = locked_bytes(&dir.join("BUILD"), 64)?;
    let canon_root = root.canonicalize()?;
    let canon_dir = dir.canonicalize()?;
    if !canon_dir.starts_with(&canon_root) {
        return Err(invalid());
    }
    if std::str::from_utf8(&build).ok().map(str::trim) != Some(m.build.as_str()) {
        return Err(invalid());
    }
    let mut locks = Vec::new();
    for (name, expected) in &m.installed_files {
        let candidate = dir.join(name);
        let (f, data) = locked_bytes(&candidate, 16 * 1024 * 1024)?;
        if !candidate.canonicalize()?.starts_with(&canon_dir) {
            return Err(invalid());
        }
        if hex(&sha256::digest(&data)?) != *expected {
            return Err(invalid());
        }
        locks.push(f);
    }
    for required in [
        "python3.dll",
        "vcruntime140.dll",
        "vcruntime140_1.dll",
        "Lib/encodings/__init__.py",
    ] {
        let p = dir.join(required);
        check_path(&p)?;
        if !p.canonicalize()?.starts_with(&canon_dir) || !p.is_file() {
            return Err(invalid());
        }
    }
    let executable = dir.join("python.exe");
    crate::lean_spike::verify_pe_x64(&executable).map_err(|_| invalid())?;
    Ok(Runtime {
        executable,
        _locks: locks,
        version: m.version,
        build: m.build,
        archive_hash: m.sha256,
    })
}
pub(crate) fn check_system_root() -> io::Result<()> {
    let mut wide = [0u16; 32768];
    let n = unsafe { GetSystemWindowsDirectoryW(wide.as_mut_ptr(), wide.len() as u32) } as usize;
    if n == 0 || n >= wide.len() {
        return Err(invalid());
    }
    let actual = String::from_utf16(&wide[..n]).map_err(|_| invalid())?;
    if !std::env::var("SystemRoot").is_ok_and(|s| s.eq_ignore_ascii_case(&actual)) {
        return Err(invalid());
    }
    Ok(())
}
pub(crate) fn launch(f: Fixture) -> io::Result<LaunchSpec> {
    let name = f.name();
    let (_f, bytes) = read_unit(name, f.staged)?;
    if sha256::digest(&bytes)? != f.digest() {
        return Err(invalid());
    }
    check_system_root()?;
    let interpreter = runtime()?;
    let path = unit_path(name, f.staged)?;
    // Keep native module lookup out of the submitted-file directory.
    let cwd = if f.staged {
        crate::staging::root(name)?.join("work")
    } else {
        agent_dir().join("target/manual-python-work")
    };
    check_path(cwd.parent().ok_or_else(invalid)?)?;
    match fs::create_dir(&cwd) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    check_path(&cwd)?;
    if fs::read_dir(&cwd)?.next().is_some() {
        return Err(io::Error::other("working directory must be empty"));
    }
    let mut arguments: Vec<String> = FLAGS.iter().map(|s| s.to_string()).collect();
    arguments.extend([
        "-c".into(),
        include_str!("bootstrap.py").into(),
        path.to_str().ok_or_else(invalid)?.into(),
        hex(&f.digest()),
        if f.staged { "stage" } else { "file" }.into(),
    ]);
    // The inherited supervisor quotes each argument. Its fixed bootstrap and
    // validated data arguments must fit that quoting convention exactly.
    if arguments
        .iter()
        .any(|v| v.contains(['"', '\0']) || v.ends_with('\\'))
    {
        return Err(invalid());
    }
    Ok(LaunchSpec {
        executable: interpreter.executable,
        cwd,
        arguments,
        lean_path: None,
    })
}
