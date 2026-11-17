//! Local byte identity and one-use audit gate. Not signed provenance or owner auth.
use super::fixture::Row;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
pub(super) const SOURCES: &[&str] = &[
    "Cargo.toml",
    "Cargo.lock",
    "src/lib.rs",
    "tests/fixtures/diagnostic.html",
    "tests/fixtures/diagnostic.js",
    "tests/fixtures/diagnostic.css",
    "src/subprocess/mod.rs",
    "src/subprocess/windows.rs",
    "src/subprocess/ipc.rs",
    "src/runtime_coordinator/mod.rs",
    "src/runtime_coordinator/codec.rs",
    "src/runtime_coordinator/native.rs",
    "src/runtime_coordinator/identity.rs",
    "src/runtime_coordinator/n01_claim.rs",
    "src/runtime_coordinator/fixture.rs",
    "src/runtime_coordinator/worker.rs",
    "src/bin/spike-ipc-worker.rs",
    "src/bin/spike-ipc-probe.rs",
    "scripts/record-ipc-build.mjs",
];
pub(super) const BUILD_REL: &str = "target/host02c/build/x86_64-pc-windows-msvc/release";
pub(super) fn refused() -> io::Error {
    io::Error::other("fixed IPC identity/approval refused")
}
pub(super) fn digest(bytes: &[u8]) -> io::Result<String> {
    use windows_sys::Win32::Security::Cryptography::{BCRYPT_SHA256_ALG_HANDLE, BCryptHash};
    let mut hash = [0u8; 32];
    let len = u32::try_from(bytes.len()).map_err(|_| refused())?;
    // SAFETY: bounded live buffers; system pseudo-handle needs no closing.
    if unsafe {
        BCryptHash(
            BCRYPT_SHA256_ALG_HANDLE,
            std::ptr::null(),
            0,
            bytes.as_ptr(),
            len,
            hash.as_mut_ptr(),
            32,
        )
    } < 0
    {
        return Err(refused());
    }
    Ok(hash.iter().map(|b| format!("{b:02x}")).collect())
}
pub(super) fn plain(path: &Path) -> io::Result<()> {
    let mut cursor = PathBuf::new();
    for part in path.components() {
        cursor.push(part);
        if matches!(part, std::path::Component::Normal(_))
            && fs::symlink_metadata(&cursor)?.file_attributes() & 0x400 != 0
        {
            return Err(refused());
        }
    }
    Ok(())
}
pub(super) fn read(path: &Path, max: usize) -> io::Result<Vec<u8>> {
    plain(path)?;
    let file = fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(refused());
    }
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max {
        return Err(refused());
    }
    Ok(bytes)
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    pub path: String,
    pub bytes: usize,
    pub sha256: String,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Manifest {
    pub version: u32,
    pub worker: String,
    pub revision: String,
    pub rustc: String,
    pub cargo: String,
    pub target: String,
    pub profile: String,
    pub features: String,
    pub command: String,
    pub os: String,
    pub sources: Vec<Entry>,
    pub artifacts: Vec<Entry>,
}
fn pe_x64(bytes: &[u8]) -> bool {
    if bytes.len() < 64 || &bytes[..2] != b"MZ" {
        return false;
    }
    let offset = u32::from_le_bytes(bytes[60..64].try_into().unwrap()) as usize;
    let Some(header) = bytes.get(offset..offset.saturating_add(26)) else {
        return false;
    };
    &header[..4] == b"PE\0\0" && header[4..6] == [0x64, 0x86] && header[24..26] == [0x0b, 0x02]
}
pub(super) fn verify_entry(root: &Path, entry: &Entry, expected: &str, pe: bool) -> io::Result<()> {
    if entry.path != expected {
        return Err(refused());
    }
    let bytes = read(
        &root.join(expected),
        if pe {
            16 * 1024 * 1024
        } else {
            2 * 1024 * 1024
        },
    )?;
    if entry.bytes != bytes.len() || entry.sha256 != digest(&bytes)? || (pe && !pe_x64(&bytes)) {
        return Err(refused());
    }
    Ok(())
}
pub(super) struct Verified {
    pub revision: String,
    pub probe_hash: String,
    pub row: Row,
    pub manifest_hash: String,
    pub worker_hash: String,
    pub executable: PathBuf,
    pub cwd: PathBuf,
    root: PathBuf,
}
impl Verified {
    pub(crate) fn recheck(&self) -> io::Result<()> {
        let again = verify_at(&self.root, self.row)?;
        if again.manifest_hash != self.manifest_hash || again.worker_hash != self.worker_hash {
            return Err(refused());
        }
        Ok(())
    }
}
fn verify_at(root: &Path, row: Row) -> io::Result<Verified> {
    let bytes = read(&root.join("target/host02c/proposed-manifest.json"), 32768)?;
    let m: Manifest = serde_json::from_slice(&bytes).map_err(|_| refused())?;
    if m.version != 1
        || m.worker != "host-02c-rust-ipc-v1"
        || m.target != "x86_64-pc-windows-msvc"
        || m.profile != "release"
        || m.features != "runtime-ipc-spike"
        || !super::super::codec::hex(&m.revision, 40)
        || m.rustc.is_empty()
        || m.cargo.is_empty()
        || m.command.is_empty()
        || m.os.is_empty()
        || m.sources.len() != SOURCES.len()
        || m.artifacts.len() != 2
    {
        return Err(refused());
    }
    for (entry, name) in m.sources.iter().zip(SOURCES) {
        verify_entry(root, entry, name, false)?;
    }
    for (entry, name) in m
        .artifacts
        .iter()
        .zip(["spike-ipc-worker.exe", "spike-ipc-probe.exe"])
    {
        verify_entry(root, entry, &format!("{BUILD_REL}/{name}"), true)?;
    }
    let cwd = root.join(BUILD_REL).canonicalize()?;
    let mut executables = Vec::new();
    for entry in fs::read_dir(&cwd)? {
        let entry = entry?;
        if entry
            .path()
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        {
            executables.push(entry.file_name());
        }
    }
    executables.sort();
    if executables
        != [
            std::ffi::OsString::from("spike-ipc-probe.exe"),
            std::ffi::OsString::from("spike-ipc-worker.exe"),
        ]
    {
        return Err(refused());
    }
    Ok(Verified {
        revision: m.revision,
        probe_hash: m.artifacts[1].sha256.clone(),
        row,
        manifest_hash: digest(&bytes)?,
        worker_hash: m.artifacts[0].sha256.clone(),
        executable: cwd.join("spike-ipc-worker.exe"),
        cwd,
        root: root.into(),
    })
}
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Approval {
    version: u32,
    proposal: String,
    decision: String,
    manifest_sha256: String,
    attempts: u32,
    memory: usize,
    cpu_ticks: i64,
    wall_ms: u32,
    processes: u32,
    stream_bytes: usize,
    frame_bytes: usize,
    control_bytes: usize,
    records: u16,
    depth: u8,
}
impl Approval {
    fn matches(&self, row: Row, hash: &str) -> bool {
        self.version == 1
            && self.proposal == format!("D-H02C-{}", row.id())
            && self.decision == "owner-approved-one-attempt"
            && self.manifest_sha256 == hash
            && super::super::codec::hex(hash, 64)
            && self.attempts == 1
            && self.memory == 128 * 1024 * 1024
            && self.cpu_ticks == 20_000_000
            && self.wall_ms == 5000
            && self.processes == 3
            && self.stream_bytes == 65536
            && self.frame_bytes == 4096
            && self.control_bytes == 16384
            && self.records == 32
            && self.depth == 8
    }
}
pub(super) fn check_receipt(directory: &Path, row: Row, hash: &str) -> io::Result<()> {
    let bytes = read(&directory.join(format!("{}.json", row.id())), 4096)?;
    let approval: Approval = serde_json::from_slice(&bytes).map_err(|_| refused())?;
    if !approval.matches(row, hash) {
        return Err(refused());
    }
    plain(directory)
}
fn consume_at(directory: &Path, row: Row, hash: &str) -> io::Result<()> {
    check_receipt(directory, row, hash)?;
    // Never removed/refunded, including interruption or failed child creation.
    let mut consumed = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(directory.join(format!("{}.consumed", row.id())))?;
    consumed.write_all(hash.as_bytes())?;
    consumed.sync_all()?;
    Ok(())
}
pub(super) fn prepare(row: Row) -> io::Result<Verified> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let verified = verify_at(root, row)?;
    if std::env::current_exe()?.canonicalize()? != verified.cwd.join("spike-ipc-probe.exe") {
        return Err(refused());
    }
    if row.number() == 1 {
        super::claim::check_probe(&verified)?;
    }
    consume_at(
        &root.join("target/host02c/approvals"),
        row,
        &verified.manifest_hash,
    )?;
    Ok(verified)
}

#[cfg(feature = "n01-observer")]
pub(super) fn observer_inputs() -> io::Result<Verified> {
    verify_at(
        Path::new(env!("CARGO_MANIFEST_DIR")),
        Row::parse("N01").ok_or_else(refused)?,
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identity_hash_pe_and_closed_row_validation() {
        assert_eq!(
            digest(b"abc").unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        for invalid in ["N00", "N20", "N1", "N01 extra", "n01", "../N01"] {
            assert!(Row::parse(invalid).is_none());
        }
        for n in 1..=19 {
            assert!(Row::parse(&format!("N{n:02}")).is_some());
        }
        assert!(!pe_x64(b"MZ"));
        let mut pe = vec![0u8; 128];
        pe[..2].copy_from_slice(b"MZ");
        pe[60] = 64;
        pe[64..68].copy_from_slice(b"PE\0\0");
        pe[68..70].copy_from_slice(&[0x64, 0x86]);
        pe[88..90].copy_from_slice(&[0xb, 2]);
        assert!(pe_x64(&pe));
        pe[68] = 0;
        assert!(!pe_x64(&pe));
    }
    #[test]
    fn approval_schema_and_profile_are_exact() {
        let a = Approval {
            version: 1,
            proposal: "D-H02C-N01".into(),
            decision: "owner-approved-one-attempt".into(),
            manifest_sha256: "a".repeat(64),
            attempts: 1,
            memory: 128 * 1024 * 1024,
            cpu_ticks: 20_000_000,
            wall_ms: 5000,
            processes: 3,
            stream_bytes: 65536,
            frame_bytes: 4096,
            control_bytes: 16384,
            records: 32,
            depth: 8,
        };
        let row = Row::parse("N01").unwrap();
        assert!(a.matches(row, &"a".repeat(64)));
        assert!(!a.matches(row, &"b".repeat(64)));
        let mut value = serde_json::to_value(&a).unwrap();
        for field in [
            "memory",
            "cpu_ticks",
            "wall_ms",
            "processes",
            "stream_bytes",
            "frame_bytes",
            "control_bytes",
            "records",
            "depth",
            "attempts",
            "version",
        ] {
            let old = value[field].clone();
            value[field] = 0.into();
            let changed: Approval = serde_json::from_value(value.clone()).unwrap();
            assert!(!changed.matches(row, &"a".repeat(64)));
            value[field] = old;
        }
        let mut extra = value.clone();
        extra["extra"] = true.into();
        assert!(serde_json::from_value::<Approval>(extra).is_err());
        let duplicate = serde_json::to_string(&a).unwrap().replacen(
            "\"version\":1",
            "\"version\":1,\"version\":1",
            1,
        );
        assert!(serde_json::from_str::<Approval>(&duplicate).is_err());
    }
    #[test]
    fn missing_mismatched_consumed_receipts_never_grant_a_permit() {
        let mut random = [0; 8];
        getrandom::fill(&mut random).unwrap();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("ipc-guard-test-{}", u64::from_le_bytes(random)));
        fs::create_dir(&dir).unwrap();
        let row = Row::parse("N01").unwrap();
        let hash = "a".repeat(64);
        assert!(consume_at(&dir, row, &hash).is_err());
        let data = format!(
            r#"{{"version":1,"proposal":"D-H02C-N01","decision":"owner-approved-one-attempt","manifest_sha256":"{hash}","attempts":1,"memory":134217728,"cpu_ticks":20000000,"wall_ms":5000,"processes":3,"stream_bytes":65536,"frame_bytes":4096,"control_bytes":16384,"records":32,"depth":8}}"#
        );
        fs::write(dir.join("N01.json"), data).unwrap();
        assert!(consume_at(&dir, row, &"b".repeat(64)).is_err());
        assert!(!dir.join("N01.consumed").exists());
        consume_at(&dir, row, &hash).unwrap();
        assert!(consume_at(&dir, row, &hash).is_err());
        fs::remove_file(dir.join("N01.json")).unwrap();
        fs::remove_file(dir.join("N01.consumed")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn simultaneous_consumption_has_only_one_winner() {
        let mut random = [0; 8];
        getrandom::fill(&mut random).unwrap();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("ipc-race-test-{}", u64::from_le_bytes(random)));
        fs::create_dir(&dir).unwrap();
        let row = Row::parse("N01").unwrap();
        let hash = "a".repeat(64);
        let a = Approval {
            version: 1,
            proposal: "D-H02C-N01".into(),
            decision: "owner-approved-one-attempt".into(),
            manifest_sha256: hash.clone(),
            attempts: 1,
            memory: 128 * 1024 * 1024,
            cpu_ticks: 20_000_000,
            wall_ms: 5000,
            processes: 3,
            stream_bytes: 65536,
            frame_bytes: 4096,
            control_bytes: 16384,
            records: 32,
            depth: 8,
        };
        fs::write(dir.join("N01.json"), serde_json::to_vec(&a).unwrap()).unwrap();
        let barrier = std::sync::Barrier::new(2);
        let winners = std::thread::scope(|scope| {
            let first = scope.spawn(|| {
                barrier.wait();
                consume_at(&dir, row, &hash).is_ok()
            });
            let second = scope.spawn(|| {
                barrier.wait();
                consume_at(&dir, row, &hash).is_ok()
            });
            usize::from(first.join().unwrap()) + usize::from(second.join().unwrap())
        });
        assert_eq!(winners, 1);
        fs::remove_file(dir.join("N01.json")).unwrap();
        fs::remove_file(dir.join("N01.consumed")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn input_bytes_and_paths_fail_closed_on_tampering() {
        let mut random = [0; 8];
        getrandom::fill(&mut random).unwrap();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("ipc-identity-test-{}", u64::from_le_bytes(random)));
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("input"), b"trusted").unwrap();
        let mut entry = Entry {
            path: "input".into(),
            bytes: 7,
            sha256: digest(b"trusted").unwrap(),
        };
        verify_entry(&dir, &entry, "input", false).unwrap();
        fs::write(dir.join("input"), b"changed").unwrap();
        assert!(verify_entry(&dir, &entry, "input", false).is_err());
        entry.path = "../input".into();
        assert!(verify_entry(&dir, &entry, "input", false).is_err());
        fs::remove_file(dir.join("input")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
