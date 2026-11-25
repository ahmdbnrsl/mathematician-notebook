//! Closed core Lean launch hook in the reviewed-source host.
use crate::{
    manual::ReservedUnit,
    paths,
    python_spike::{MAX_SOURCE, check_path, check_system_root, locked_bytes},
    sha256, staging,
    subprocess::LaunchSpec,
};
use serde::Deserialize;
use std::{
    fs::File,
    io::{self, Write},
    path::{Path, PathBuf},
};
#[allow(dead_code)]
#[path = "../../src/lean_spike/windows.rs"]
mod windows;
pub(crate) type Fixture = ReservedUnit;
pub(crate) const VERSION: &str = "4.35.0";
pub(crate) const BUILD: &str = "eb6cafb7290e8bd5f2937522d8d804f58f02bafc";
pub(crate) const ARCH: &str = "x86_64-w64-windows-gnu";
pub(crate) const FLAGS: &[&str] = &["--trust=0", "--threads=1", "--json"];
#[derive(Deserialize)]
struct FileIdentity {
    path: String,
    size: u64,
    sha256: String,
}
#[derive(Deserialize)]
struct Manifest {
    commit: String,
    target: String,
    runtime_files: Vec<FileIdentity>,
}
pub(crate) fn verify_pe_x64(path: &Path) -> io::Result<()> {
    windows::verify_pe(path)
}
pub(crate) fn runtime_at(managed_parent: &Path) -> io::Result<PathBuf> {
    let m: Manifest = serde_json::from_str(include_str!("../../lean-spike-manifest.json"))?;
    if m.commit != BUILD || m.target != ARCH {
        return Err(io::Error::other("toolchain identity"));
    }
    check_path(managed_parent)?;
    let root = managed_parent.join(paths::LEAN_TOOLCHAIN_DIR);
    check_path(&root)?;
    let canon_managed = managed_parent.canonicalize()?;
    let canon_root = root.canonicalize()?;
    if !canon_root.starts_with(&canon_managed) {
        return Err(io::Error::other("toolchain containment"));
    }
    for item in &m.runtime_files {
        let candidate = root.join(&item.path);
        check_path(&candidate)?;
        windows::verify_file(&canon_root, item)?;
    }
    let exe = canon_root.join("bin/lean.exe");
    windows::verify_pe(&exe)?;
    Ok(exe)
}
pub(crate) fn runtime() -> io::Result<PathBuf> {
    let managed = paths::lean_runtimes_root()?;
    runtime_at(&managed)
}
pub fn available() -> bool {
    runtime().is_ok()
}
pub(crate) fn source(name: &str, bytes: &[u8]) -> io::Result<File> {
    let path = staging::root(name)?.join("Cell.lean");
    File::create_new(&path)?.write_all(bytes)?;
    let (lock, current) = locked_bytes(&path, MAX_SOURCE)?;
    if current != bytes {
        return Err(io::Error::other("changed source"));
    }
    Ok(lock)
}
pub(crate) fn launch(unit: Fixture) -> io::Result<LaunchSpec> {
    check_system_root()?;
    let cwd = staging::root(unit.name())?;
    let path = cwd.join("Cell.lean");
    let (_lock, bytes) = locked_bytes(&path, MAX_SOURCE)?;
    if sha256::digest(&bytes)? != unit.digest() {
        return Err(io::Error::other("changed source"));
    }
    let mut arguments: Vec<_> = FLAGS.iter().map(|s| s.to_string()).collect();
    arguments.push("Cell.lean".to_owned());
    Ok(LaunchSpec {
        executable: runtime()?,
        cwd,
        arguments,
        lean_path: None,
    })
}
