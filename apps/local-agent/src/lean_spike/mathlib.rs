#[cfg(feature = "mathlib-proof-spike")]
pub mod proof;
// One trusted import, using retained A.5b receipts. No caller inputs.
use super::{FileIdentity, Fixture, windows};
use crate::subprocess::{LaunchSpec, Outcome, Reason, Run, Scenario, Supervisor};
use serde::Deserialize;
use std::{
    collections::HashSet,
    io,
    path::{Path, PathBuf},
    time::Duration,
};

const PINS: &str = include_str!("../../mathlib-import-manifest.json");
const SOURCE: &[u8] = b"import Mathlib.Tactic.Ring.Basic\n";
const PACKAGES: [&str; 8] = [
    "aesop",
    "batteries",
    "importGraph",
    "LeanSearchClient",
    "mathlib",
    "plausible",
    "proofwidgets",
    "Qq",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pins {
    version: u32,
    files: Vec<FileIdentity>,
}
// The complete receipt bytes are fingerprinted before this projection is parsed.
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Receipt {
    files: Vec<Member>,
    archive_keys: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "PascalCase")]
struct Member {
    path: String,
    bytes: u64,
    sha256: String,
}

fn contained(root: &Path, relative: &str) -> io::Result<PathBuf> {
    if Path::new(relative)
        .components()
        .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(io::Error::other("unexpected library path"));
    }
    let path = root.join(relative).canonicalize()?;
    if !path.starts_with(root) || path.as_os_str().to_string_lossy().contains(';') {
        return Err(io::Error::other("library containment"));
    }
    Ok(path)
}

fn candidate(root: &Path, pins: &Pins) -> io::Result<Vec<PathBuf>> {
    if pins.version != 1 || pins.files.len() != 55 {
        return Err(io::Error::other("pin schema"));
    }
    let candidate = contained(root, "a5b/candidate")?;
    let mut files = HashSet::new();
    let mut keys = HashSet::new();
    let mut oleans = 0;
    for id in &pins.files {
        let path = windows::verify_file(root, id)?;
        if !id.path.starts_with("a5b/batches/") {
            continue;
        }
        let receipt: Receipt =
            serde_json::from_slice(&std::fs::read(path)?).map_err(io::Error::other)?;
        for key in receipt.archive_keys {
            if !keys.insert(key) {
                return Err(io::Error::other("duplicate archive"));
            }
        }
        for file in receipt.files {
            if !files.insert(file.path.to_ascii_lowercase()) {
                return Err(io::Error::other("duplicate artifact"));
            }
            contained(&candidate, &file.path)?;
            oleans += usize::from(file.path.ends_with(".olean"));
            windows::verify_file(
                &candidate,
                &FileIdentity {
                    path: file.path,
                    size: file.bytes,
                    sha256: file.sha256,
                },
            )?;
        }
    }
    if files.len() != 10635 || keys.len() != 709 || oleans != 709 {
        return Err(io::Error::other("incomplete candidate"));
    }
    // Reject extra files, including any unpinned modules that could shadow imports.
    fn inventory(root: &Path, at: &Path, files: &mut HashSet<String>) -> io::Result<()> {
        use std::os::windows::fs::MetadataExt;
        for entry in std::fs::read_dir(at)? {
            let entry = entry?;
            let path = entry.path();
            if std::fs::symlink_metadata(&path)?.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("unexpected reparse artifact"));
            }
            if entry.file_type()?.is_dir() {
                inventory(root, &path, files)?;
            } else {
                let relative = path
                    .strip_prefix(root)
                    .map_err(io::Error::other)?
                    .to_string_lossy()
                    .replace('\\', "/")
                    .to_ascii_lowercase();
                if !files.remove(&relative) {
                    return Err(io::Error::other("unexpected artifact"));
                }
            }
        }
        Ok(())
    }
    inventory(&candidate, &candidate, &mut files)?;
    if !files.is_empty() {
        return Err(io::Error::other("missing artifact"));
    }
    PACKAGES
        .iter()
        .map(|p| {
            contained(
                &candidate,
                &format!(".lake/packages/{p}/.lake/build/lib/lean"),
            )
        })
        .collect()
}

pub(crate) fn launch() -> io::Result<LaunchSpec> {
    #[cfg(feature = "mathlib-proof-spike")]
    let runtime_timing =
        crate::subprocess::timing::Span::new("runtime_validation_and_base_environment", true);
    let (mut spec, _) = super::prepare(Fixture::Identity)?;
    #[cfg(feature = "mathlib-proof-spike")]
    drop(runtime_timing);
    let repository = PathBuf::from(env!("CARGO_MANIFEST_DIR")).canonicalize()?;
    let root = contained(&repository, "target/mathlib-managed")?;
    let pins: Pins = serde_json::from_str(PINS).map_err(io::Error::other)?;
    #[cfg(feature = "mathlib-proof-spike")]
    let candidate_timing = crate::subprocess::timing::Span::new("candidate_validation", true);
    let mut paths = candidate(&root, &pins)?;
    #[cfg(feature = "mathlib-proof-spike")]
    drop(candidate_timing);
    #[cfg(feature = "mathlib-proof-spike")]
    let _environment_timing =
        crate::subprocess::timing::Span::new("library_paths_and_import_environment", true);
    let core = contained(&windows::toolchain()?, "lib/lean")?;
    if !core.join("Init.olean").is_file() {
        return Err(io::Error::other("missing Lean core"));
    }
    paths.push(core);
    spec.lean_path = Some(std::env::join_paths(paths).map_err(io::Error::other)?);
    spec.cwd = contained(&repository, "tests/fixtures/mathlib")?;
    let source = contained(&spec.cwd, "Import.lean")?;
    if std::fs::read(&source)? != SOURCE {
        return Err(io::Error::other("import fixture identity"));
    }
    // No current-directory module fallback: the fixed cwd contains only this source.
    if std::fs::read_dir(&spec.cwd)?.count() != 1 {
        return Err(io::Error::other("unexpected fixture directory content"));
    }
    spec.arguments = vec![
        "--trust=0".into(),
        "--threads=1".into(),
        "--json".into(),
        source
            .to_str()
            .ok_or_else(|| io::Error::other("source encoding"))?
            .into(),
    ];
    Ok(spec)
}

/// Read-only local checks; does not invoke Lean or Lake.
pub fn preflight() -> io::Result<()> {
    launch().map(|_| ())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Imported,
    ExecutionFailed,
    ResourceLimit,
    Timeout,
    Cancelled,
    CleanupFailed,
    EnvironmentFailed,
}
#[derive(Debug)]
pub struct ImportResult {
    pub version: u32,
    pub status: Status,
    pub outcome: Outcome,
}
pub struct ImportRun {
    run: Run,
    expected_memory: usize,
    expected_cpu: i64,
}
pub fn start(supervisor: &mut Supervisor) -> Result<ImportRun, &'static str> {
    supervisor
        .start(Scenario::MathlibImport)
        .map(|run| ImportRun {
            run,
            expected_memory: 128 * 1024 * 1024,
            expected_cpu: 20_000_000,
        })
}
/// Fixed trusted diagnostic only; no resource values, paths or source accepted.
#[cfg(feature = "mathlib-memory-probe")]
pub fn start_memory_probe(supervisor: &mut Supervisor) -> Result<ImportRun, &'static str> {
    supervisor
        .start_mathlib_memory_probe()
        .map(|run| ImportRun {
            run,
            expected_memory: 512 * 1024 * 1024,
            expected_cpu: 20_000_000,
        })
}
/// Fixed capacity-gated 5 GiB diagnostic; no numeric resource configuration.
#[cfg(feature = "mathlib-memory-probe")]
pub fn start_large_memory_probe(supervisor: &mut Supervisor) -> Result<ImportRun, &'static str> {
    supervisor
        .start_mathlib_large_memory_probe()
        .map(|run| ImportRun {
            run,
            expected_memory: 5_368_709_120,
            expected_cpu: 20_000_000,
        })
}
/// Fixed 5 GiB / 60-second diagnostic, preserving the two-second job CPU limit.
#[cfg(feature = "mathlib-memory-probe")]
pub fn start_wall_probe(supervisor: &mut Supervisor) -> Result<ImportRun, &'static str> {
    supervisor.start_mathlib_wall_probe().map(|run| ImportRun {
        run,
        expected_memory: 5_368_709_120,
        expected_cpu: 20_000_000,
    })
}
/// One owner-approved D-03B-CPU-001 attempt; replay guard is inside the supervisor path.
#[cfg(feature = "mathlib-memory-probe")]
pub fn start_cpu_probe(supervisor: &mut Supervisor) -> Result<ImportRun, &'static str> {
    if windows::digest(PINS.as_bytes()).map_err(|_| "manifest hashing")?
        != "fa33544bb5fd4415ceecdc493b8ecea1a1c9131a5633876843781fe9206e3df2"
    {
        return Err("approved manifest mismatch");
    }
    preflight().map_err(|_| "approved environment mismatch")?;
    supervisor.start_mathlib_cpu_probe().map(|run| ImportRun {
        run,
        expected_memory: 5_368_709_120,
        expected_cpu: 300_000_000,
    })
}
impl ImportRun {
    pub fn process_id(&self) -> Option<u32> {
        self.run.process_id()
    }
    pub fn cancel(&self) -> bool {
        self.run.cancel()
    }
    pub fn wait(&self, timeout: Duration) -> Option<ImportResult> {
        let outcome = self.run.wait(timeout)?;
        Some(ImportResult {
            version: 1,
            status: classify(&outcome, self.expected_memory, self.expected_cpu),
            outcome,
        })
    }
}
fn classify(o: &Outcome, expected_memory: usize, expected_cpu: i64) -> Status {
    if !o.cleanup_confirmed || !o.pipes_closed || o.reason == Reason::CleanupFailed {
        return Status::CleanupFailed;
    }
    match o.reason {
        Reason::Cancelled => return Status::Cancelled,
        Reason::TimedOut => return Status::Timeout,
        Reason::SpawnFailed => return Status::EnvironmentFailed,
        Reason::OutputLimit => return Status::ResourceLimit,
        Reason::IoFailed => return Status::ExecutionFailed,
        _ => {}
    }
    let Some(limits) = &o.limits else {
        return Status::ExecutionFailed;
    };
    let (Some(memory), Some(cpu)) = (o.peak_job_memory, o.user_cpu_ticks) else {
        return Status::ExecutionFailed;
    };
    if memory > limits.memory || cpu >= limits.cpu_ticks {
        return Status::ResourceLimit;
    }
    if limits.memory == expected_memory
        && limits.cpu_ticks == expected_cpu
        && limits.processes == 3
        && limits.kill_on_close
        && o.reason == Reason::Exited
        && o.exit_code == Some(0)
        && o.stdout.is_empty()
        && o.stderr.is_empty()
    {
        Status::Imported
    } else {
        Status::ExecutionFailed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retained_environment_has_only_fixed_candidate_and_core_paths() {
        // Read-only integration preflight. No Mathlib import is launched by tests.
        let spec = launch().expect("Gate A.5b candidate and pinned toolchain required");
        let paths: Vec<_> = std::env::split_paths(spec.lean_path.as_ref().unwrap()).collect();
        assert_eq!(paths.len(), 9);
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target/mathlib-managed/a5b/candidate")
            .canonicalize()
            .unwrap();
        for path in &paths[..8] {
            assert!(path.starts_with(&base));
        }
        assert_eq!(
            paths[8],
            windows::toolchain()
                .unwrap()
                .join("lib/lean")
                .canonicalize()
                .unwrap()
        );
        assert_eq!(&spec.arguments[..3], ["--trust=0", "--threads=1", "--json"]);
        assert_eq!(spec.arguments.len(), 4);
        assert_eq!(std::fs::read(spec.cwd.join("Import.lean")).unwrap(), SOURCE);
    }
    #[test]
    fn changed_manifest_and_missing_artifact_fail_existing_validator() {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).unwrap();
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("manifest-test-{random:02x?}"));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let original = b"{\"revision\":1}";
        let identity = FileIdentity {
            path: "manifest.json".into(),
            size: original.len() as u64,
            sha256: windows::digest(&original[..]).unwrap(),
        };
        std::fs::write(root.join(&identity.path), original).unwrap();
        assert!(windows::verify_file(&root, &identity).is_ok());
        std::fs::write(root.join(&identity.path), b"{\"revision\":2}").unwrap();
        assert!(windows::verify_file(&root, &identity).is_err());
        std::fs::remove_file(root.join(&identity.path)).unwrap();
        assert!(windows::verify_file(&root, &identity).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reject_missing_mismatched_modules_and_unexpected_paths() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .canonicalize()
            .unwrap();
        for path in ["../outside", "C:/elsewhere", "absent.olean"] {
            assert!(contained(&root, path).is_err());
        }
        let id = FileIdentity {
            path: "tests/fixtures/mathlib/Import.lean".into(),
            size: SOURCE.len() as u64,
            sha256: "0".repeat(64),
        };
        assert!(windows::verify_file(&root, &id).is_err());
        let id = FileIdentity {
            path: "tests/fixtures/mathlib/Missing.olean".into(),
            ..id
        };
        assert!(windows::verify_file(&root, &id).is_err());
        assert!(
            candidate(
                &root,
                &Pins {
                    version: 0,
                    files: vec![]
                }
            )
            .is_err()
        );
    }
    #[test]
    fn success_requires_clean_lifecycle_limits_and_silent_import() {
        let mut o = Outcome {
            reason: Reason::Exited,
            exit_code: Some(0),
            cleanup_confirmed: true,
            pipes_closed: true,
            setup_error: None,
            user_cpu_ticks: Some(1),
            peak_job_memory: Some(1),
            limits: Some(crate::subprocess::Limits {
                memory: 128 * 1024 * 1024,
                cpu_ticks: 20_000_000,
                processes: 3,
                kill_on_close: true,
            }),
            stdout: vec![],
            stderr: vec![],
        };
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 20_000_000),
            Status::Imported
        );
        // Even with the probe feature enabled, the normal result requires 128 MiB.
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 300_000_000),
            Status::ExecutionFailed
        );
        o.limits.as_mut().unwrap().cpu_ticks = 300_000_000;
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 20_000_000),
            Status::ExecutionFailed
        );
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 300_000_000),
            Status::Imported
        );
        o.limits.as_mut().unwrap().cpu_ticks = 20_000_000;
        o.limits.as_mut().unwrap().memory = 512 * 1024 * 1024;
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 20_000_000),
            Status::ExecutionFailed
        );
        assert_eq!(
            classify(&o, 512 * 1024 * 1024, 20_000_000),
            Status::Imported
        );
        assert_eq!(
            classify(&o, 5_368_709_120, 20_000_000),
            Status::ExecutionFailed
        );
        o.limits.as_mut().unwrap().memory = 5_368_709_120;
        assert_eq!(classify(&o, 5_368_709_120, 20_000_000), Status::Imported);
        assert_eq!(
            classify(&o, 512 * 1024 * 1024, 20_000_000),
            Status::ExecutionFailed
        );
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 20_000_000),
            Status::ExecutionFailed
        );
        o.limits.as_mut().unwrap().memory = 128 * 1024 * 1024;
        assert_eq!(
            classify(&o, 512 * 1024 * 1024, 20_000_000),
            Status::ExecutionFailed
        );
        o.stdout = b"{\"severity\":\"error\"}\n".to_vec();
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 20_000_000),
            Status::ExecutionFailed
        );
        o.stdout.clear();
        for (reason, status) in [
            (Reason::TimedOut, Status::Timeout),
            (Reason::Cancelled, Status::Cancelled),
            (Reason::SpawnFailed, Status::EnvironmentFailed),
            (Reason::OutputLimit, Status::ResourceLimit),
        ] {
            o.reason = reason;
            assert_eq!(classify(&o, 128 * 1024 * 1024, 20_000_000), status);
        }
        o.reason = Reason::Exited;
        o.peak_job_memory = Some(129 * 1024 * 1024);
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 20_000_000),
            Status::ResourceLimit
        );
        o.cleanup_confirmed = false;
        assert_eq!(
            classify(&o, 128 * 1024 * 1024, 20_000_000),
            Status::CleanupFailed
        );
    }
}
