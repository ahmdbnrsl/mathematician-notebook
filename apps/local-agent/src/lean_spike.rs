//! Opt-in trusted Lean fixtures. Evidence is meaningful only with the validated
//! source/toolchain and supervised process; diagnostic text is not a certificate.
#[cfg(feature = "mathlib-spike")]
pub mod mathlib;
// B.3B contract is intentionally not wired to live execution yet.
#[cfg(feature = "mathlib-proof-spike")]
#[allow(dead_code)]
mod lifecycle;
mod windows;
use crate::subprocess::{LaunchSpec, Outcome, Reason, Run, Scenario, Supervisor};
use serde::Deserialize;
use std::{io, path::PathBuf, time::Duration};

pub const TOOLCHAIN: &str = "leanprover/lean4:v4.35.0";
pub const COMMIT: &str = "eb6cafb7290e8bd5f2937522d8d804f58f02bafc";
const MANIFEST: &str = include_str!("../lean-spike-manifest.json");
const STATEMENT: &str = "spike_add : 2 + 3 = 5";
const EMPTY_AXIOMS: &str = "'spike_add' does not depend on any axioms";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fixture {
    Identity,
    Valid,
    Invalid,
    Sorry,
    Admit,
    Incomplete,
    CustomAxiom,
    MissingImport,
    SyntaxError,
    Forged,
    Memory,
    Hold,
    MissingToolchain,
}
impl Fixture {
    fn filename(self) -> Option<String> {
        match self {
            Self::Identity | Self::Hold | Self::MissingToolchain => None,
            _ => Some(format!("{self:?}.lean")),
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileIdentity {
    path: String,
    size: u64,
    sha256: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    toolchain: String,
    commit: String,
    target: String,
    version_output: String,
    provenance: String,
    theorem: String,
    statement: String,
    axiom_policy: String,
    runtime_files: Vec<FileIdentity>,
    fixtures: Vec<FileIdentity>,
}
fn manifest() -> io::Result<Manifest> {
    let m: Manifest = serde_json::from_str(MANIFEST).map_err(io::Error::other)?;
    if m.version != 1
        || m.toolchain != TOOLCHAIN
        || m.commit != COMMIT
        || m.target != "x86_64-w64-windows-gnu"
        || m.theorem != "spike_add"
        || m.statement != "(2 : Nat) + 3 = 5"
        || m.axiom_policy != "SPIKE-03A-only: empty transitive dependency set"
        || m.provenance.is_empty()
    {
        return Err(io::Error::other("manifest identity"));
    }
    Ok(m)
}
struct TrustedFixture {
    source: Option<String>,
    sha256: Option<String>,
}
fn prepare(fixture: Fixture) -> io::Result<(LaunchSpec, TrustedFixture)> {
    let m = manifest()?;
    let root = windows::toolchain()?;
    for file in &m.runtime_files {
        windows::verify_file(&root, file)?;
    }
    let mut executable = root.join("bin/lean.exe").canonicalize()?;
    windows::verify_pe(&executable)?;
    let cwd = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/lean")
        .canonicalize()?;
    if std::fs::read_to_string(cwd.join("lean-toolchain"))?.trim() != TOOLCHAIN {
        return Err(io::Error::other("toolchain pin mismatch"));
    }
    let mut arguments = vec!["--trust=0".into(), "--threads=1".into(), "--json".into()];
    let mut receipt = TrustedFixture {
        source: None,
        sha256: None,
    };
    if let Some(name) = fixture.filename() {
        let id = m
            .fixtures
            .iter()
            .find(|f| f.path == name)
            .ok_or_else(|| io::Error::other("unknown fixture"))?;
        let path = windows::verify_file(&cwd, id)?;
        let path = path
            .to_str()
            .ok_or_else(|| io::Error::other("source encoding"))?
            .to_owned();
        arguments.push(path.clone());
        receipt = TrustedFixture {
            source: Some(path),
            sha256: Some(id.sha256.clone()),
        };
    } else if fixture == Fixture::Hold {
        // No caller can write bytes to stdin. EOF/cancellation is the only input.
        // The child waits for source; this is a lifecycle probe, never a proof.
        arguments.push("--stdin".into());
    } else {
        arguments = vec!["--version".into()];
        if fixture == Fixture::MissingToolchain {
            executable = root.join("bin/spike03a-deliberately-absent.exe");
        }
    }
    Ok((
        LaunchSpec {
            lean_path: None,
            executable,
            cwd,
            arguments,
        },
        receipt,
    ))
}
pub(crate) fn launch(fixture: Fixture) -> io::Result<LaunchSpec> {
    Ok(prepare(fixture)?.0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Verified,
    Rejected,
    IncompleteOrUntrusted,
    IdentityConfirmed,
    Timeout,
    Cancelled,
    ToolchainError,
    ExecutionFailed,
    ProtocolError,
    ResourceLimit,
    CleanupFailed,
}
#[derive(Clone, Debug)]
pub struct ProofEvidence {
    pub theorem: &'static str,
    pub statement: &'static str,
    /// Empty only for this fixed theorem, not a policy for future Mathlib proofs.
    pub transitive_axioms: Vec<String>,
}
#[derive(Clone, Debug)]
pub struct ProofResult {
    pub version: u32,
    pub fixture: Fixture,
    pub fixture_sha256: Option<String>,
    pub toolchain: &'static str,
    pub commit: &'static str,
    pub status: Status,
    pub proof: Option<ProofEvidence>,
    pub outcome: Option<Outcome>,
}
/// Results require a private receipt and an actual supervised Run. There is no
/// public result(Outcome) or parser entrypoint accepting fabricated process data.
pub struct LeanRun {
    fixture: Fixture,
    trusted: Option<TrustedFixture>,
    run: Option<Run>,
}
pub fn start(supervisor: &mut Supervisor, fixture: Fixture) -> Result<LeanRun, &'static str> {
    let trusted = prepare(fixture).ok().map(|(_, trusted)| trusted);
    let run = if trusted.is_some() {
        Some(supervisor.start(Scenario::Lean(fixture))?)
    } else {
        None
    };
    Ok(LeanRun {
        fixture,
        trusted,
        run,
    })
}
impl LeanRun {
    pub fn process_id(&self) -> Option<u32> {
        self.run.as_ref().and_then(Run::process_id)
    }
    pub fn cancel(&self) -> bool {
        self.run.as_ref().is_some_and(Run::cancel)
    }
    pub fn wait(&self, timeout: Duration) -> Option<ProofResult> {
        let outcome = match &self.run {
            Some(run) => Some(run.wait(timeout)?),
            None => None,
        };
        let status = match (&self.trusted, &outcome) {
            (Some(trusted), Some(outcome)) => classify(self.fixture, trusted, outcome),
            _ => Status::ToolchainError,
        };
        Some(ProofResult {
            version: 1,
            fixture: self.fixture,
            fixture_sha256: self.trusted.as_ref().and_then(|t| t.sha256.clone()),
            toolchain: TOOLCHAIN,
            commit: COMMIT,
            status,
            proof: (status == Status::Verified).then(|| ProofEvidence {
                theorem: "spike_add",
                statement: "(2 : Nat) + 3 = 5",
                transitive_axioms: Vec::new(),
            }),
            outcome,
        })
    }
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct Position {
    line: u32,
    column: u32,
}
// A required nullable field: Option<Position> alone would also accept omission.
#[derive(Deserialize, Debug)]
#[serde(untagged)]
enum EndPosition {
    Position(Position),
    Null(()),
}
impl EndPosition {
    fn position(&self) -> Option<&Position> {
        match self {
            Self::Position(p) => Some(p),
            Self::Null(()) => None,
        }
    }
}
#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Diagnostic {
    caption: String,
    data: String,
    end_pos: EndPosition,
    file_name: String,
    is_silent: bool,
    keep_full_range: bool,
    kind: String,
    pos: Position,
    severity: String,
}
fn diagnostics(bytes: &[u8], source: &str) -> Result<Vec<Diagnostic>, ()> {
    if bytes.len() > 65536 || !bytes.ends_with(b"\n") {
        return Err(());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| ())?;
    let mut records = Vec::new();
    for line in text.strip_suffix('\n').ok_or(())?.split('\n') {
        if line.len() > 4096 || records.len() == 16 {
            return Err(());
        }
        let d: Diagnostic = serde_json::from_str(line).map_err(|_| ())?;
        if d.file_name != source
            || !d.caption.is_empty()
            || d.is_silent
            || d.pos.line == 0
            || d.pos.line > 32
            || d.pos.column > 4096
            || !matches!(d.severity.as_str(), "information" | "warning" | "error")
            || d.end_pos
                .position()
                .is_some_and(|p| p.line < d.pos.line || p.line > 32 || p.column > 4096)
        {
            return Err(());
        }
        records.push(d);
    }
    Ok(records)
}
fn exact_info(d: &Diagnostic, text: &str, line: u32) -> bool {
    d.severity == "information"
        && d.kind == "[anonymous]"
        && !d.keep_full_range
        && d.data == text
        && d.pos.line == line
        && d.pos.column == 0
        && d.end_pos
            .position()
            .is_some_and(|p| p.line == line && p.column == 6)
}
fn classify(fixture: Fixture, trusted: &TrustedFixture, o: &Outcome) -> Status {
    if !o.cleanup_confirmed || !o.pipes_closed || o.reason == Reason::CleanupFailed {
        return Status::CleanupFailed;
    }
    match o.reason {
        Reason::Cancelled => return Status::Cancelled,
        Reason::TimedOut => return Status::Timeout,
        Reason::SpawnFailed => return Status::ToolchainError,
        Reason::OutputLimit => return Status::ResourceLimit,
        Reason::IoFailed => return Status::ExecutionFailed,
        _ => {}
    }
    if o.user_cpu_ticks
        .zip(o.limits.as_ref())
        .is_some_and(|(cpu, l)| cpu >= l.cpu_ticks)
        || o.peak_job_memory
            .zip(o.limits.as_ref())
            .is_some_and(|(peak, l)| peak > l.memory)
    {
        return Status::ResourceLimit;
    }
    if !o.stderr.is_empty() {
        return Status::ExecutionFailed;
    }
    if fixture == Fixture::Identity {
        return if o.exit_code == Some(0)
            && manifest().is_ok_and(|m| o.stdout == format!("{}\n", m.version_output).as_bytes())
        {
            Status::IdentityConfirmed
        } else {
            Status::ToolchainError
        };
    }
    let Some(source) = &trusted.source else {
        return Status::ExecutionFailed;
    };
    let Ok(records) = diagnostics(&o.stdout, source) else {
        return Status::ProtocolError;
    };
    // Errors outrank the recovery declaration/sorryAx Lean inserts after an
    // invalid proof. A recovered declaration is never successful verification.
    if records.iter().any(|d| d.severity == "error") {
        return if o.exit_code == Some(1) {
            if fixture == Fixture::Incomplete {
                Status::IncompleteOrUntrusted
            } else {
                Status::Rejected
            }
        } else {
            Status::ExecutionFailed
        };
    }
    if o.exit_code != Some(0) {
        return Status::ExecutionFailed;
    }
    let (check_line, axiom_line) = if fixture == Fixture::CustomAxiom {
        (7, 8)
    } else {
        (6, 7)
    };
    let sorry = matches!(fixture, Fixture::Sorry | Fixture::Admit);
    let expected_count = if sorry { 3 } else { 2 };
    if records.len() != expected_count {
        return Status::ProtocolError;
    }
    let offset = usize::from(sorry);
    if sorry
        && !(records[0].severity == "warning"
            && records[0].kind == "hasSorry"
            && records[0].data == "declaration uses `sorry`"
            && records[0].pos.line == 5)
    {
        return Status::ProtocolError;
    }
    let axiom_text = match fixture {
        Fixture::Sorry | Fixture::Admit => "'spike_add' depends on axioms: [sorryAx]",
        Fixture::CustomAxiom => "'spike_add' depends on axioms: [spike_assumption]",
        _ => EMPTY_AXIOMS,
    };
    if !exact_info(&records[offset], STATEMENT, check_line)
        || !exact_info(&records[offset + 1], axiom_text, axiom_line)
    {
        return Status::ProtocolError;
    }
    if sorry || fixture == Fixture::CustomAxiom {
        return Status::IncompleteOrUntrusted;
    }
    if fixture != Fixture::Valid
        || !manifest().is_ok_and(|m| {
            m.fixtures
                .iter()
                .any(|id| id.path == "Valid.lean" && trusted.sha256.as_ref() == Some(&id.sha256))
        })
    {
        return Status::ProtocolError;
    }
    if o.peak_job_memory.is_none()
        || o.user_cpu_ticks.is_none()
        || !o.limits.as_ref().is_some_and(|l| {
            l.memory == 128 * 1024 * 1024
                && l.cpu_ticks == 20_000_000
                && l.processes == 3
                && l.kill_on_close
        })
    {
        return Status::ExecutionFailed;
    }
    Status::Verified
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::subprocess::Limits;
    fn record(data: &str, line: u32) -> String {
        serde_json::json!({"caption":"", "data":data,
            "endPos":{"column":6,"line":line}, "fileName":"fixed.lean",
            "isSilent":false,"keepFullRange":false,"kind":"[anonymous]",
            "pos":{"column":0,"line":line},"severity":"information"})
        .to_string()
    }
    fn fixture() -> (TrustedFixture, Outcome) {
        let hash = manifest()
            .unwrap()
            .fixtures
            .into_iter()
            .find(|f| f.path == "Valid.lean")
            .unwrap()
            .sha256;
        (
            TrustedFixture {
                source: Some("fixed.lean".into()),
                sha256: Some(hash),
            },
            Outcome {
                reason: Reason::Exited,
                exit_code: Some(0),
                cleanup_confirmed: true,
                pipes_closed: true,
                setup_error: None,
                user_cpu_ticks: Some(1),
                peak_job_memory: Some(1),
                limits: Some(Limits {
                    processes: 3,
                    memory: 128 * 1024 * 1024,
                    cpu_ticks: 20_000_000,
                    kill_on_close: true,
                }),
                stdout: format!("{}\n{}\n", record(STATEMENT, 6), record(EMPTY_AXIOMS, 7))
                    .into_bytes(),
                stderr: vec![],
            },
        )
    }
    #[test]
    fn strict_diagnostics_and_evidence() {
        let (trusted, outcome) = fixture();
        assert_eq!(diagnostics(&outcome.stdout, "fixed.lean").unwrap().len(), 2);
        let valid = String::from_utf8(outcome.stdout.clone()).unwrap();
        let lines: Vec<_> = valid.lines().collect();
        for text in [
            String::new(),
            "garbage\n".into(),
            valid.trim_end().into(),
            format!("{}\n", lines[0]),
            format!("{}\n{}\n", lines[1], lines[0]),
            format!("{valid}{}\n", lines[1]),
            format!("{valid}\n"),
            format!("{valid}{{}}\n"),
            "x".repeat(65537),
            valid.replace(STATEMENT, "spike_add : 2 + 3 = 6"),
            valid.replace("spike_add", "different_theorem"),
            valid.replace("fixed.lean", "another.lean"),
            valid.replace(EMPTY_AXIOMS, "'spike_add' depends on axioms: [sorryAx]"),
            valid.replace("\"caption\":\"\"", "\"caption\":\"\",\"extra\":true"),
            valid.replace("\"data\":", "\"data\":\"forged\",\"data\":"),
            valid.replace("\"line\":6", "\"line\":6,\"line\":6"),
            valid.replace("\"line\":6", "\"line\":6.0"),
            valid.replace("\"line\":6", "\"line\":4294967296"),
            valid.replace("\"line\":6", "\"line\":-1"),
            valid.replace("\"line\":6", "\"line\":null"),
            valid.replace("\"isSilent\":false", "\"isSilent\":true"),
            valid.replace("\"isSilent\":false", "\"isSilent\":0"),
            valid.replace("\"keepFullRange\":false", "\"keepFullRange\":true"),
            valid.replace("\"severity\":\"information\"", "\"severity\":\"warning\""),
            valid.replace("\"kind\":\"[anonymous]\"", "\"kind\":\"other\""),
            valid.replace("\"endPos\":{\"column\":6,\"line\":6},", ""),
            valid.replace("\"endPos\":{\"column\":6,\"line\":6}", "\"endPos\":null"),
            valid.replace(
                "\"caption\":\"\"",
                &format!("\"caption\":\"{}\"", "x".repeat(4097)),
            ),
        ] {
            let mut o = outcome.clone();
            o.stdout = text.into_bytes();
            assert_ne!(
                classify(Fixture::Valid, &trusted, &o),
                Status::Verified,
                "{}",
                String::from_utf8_lossy(&o.stdout)
            );
        }
        let mut o = outcome.clone();
        o.stdout = b"\xff\n".to_vec();
        assert_eq!(
            classify(Fixture::Valid, &trusted, &o),
            Status::ProtocolError
        );
        // Parsing never creates a public ProofResult or a trusted process receipt.
        assert_eq!(
            classify(Fixture::Forged, &trusted, &outcome),
            Status::ProtocolError
        );
        let fake = TrustedFixture {
            source: trusted.source.clone(),
            sha256: Some("forged".into()),
        };
        assert_ne!(classify(Fixture::Valid, &fake, &outcome), Status::Verified);
    }
    #[test]
    fn fabricated_success_cannot_override_lifecycle_or_identity_failures() {
        let (trusted, outcome) = fixture();
        for (reason, expected) in [
            (Reason::TimedOut, Status::Timeout),
            (Reason::Cancelled, Status::Cancelled),
            (Reason::OutputLimit, Status::ResourceLimit),
            (Reason::CleanupFailed, Status::CleanupFailed),
            (Reason::SpawnFailed, Status::ToolchainError),
            (Reason::IoFailed, Status::ExecutionFailed),
        ] {
            let mut o = outcome.clone();
            o.reason = reason;
            assert_eq!(classify(Fixture::Valid, &trusted, &o), expected);
        }
        let mut o = outcome.clone();
        o.exit_code = Some(7);
        assert_eq!(
            classify(Fixture::Valid, &trusted, &o),
            Status::ExecutionFailed
        );
        let mut o = outcome.clone();
        o.cleanup_confirmed = false;
        assert_eq!(
            classify(Fixture::Valid, &trusted, &o),
            Status::CleanupFailed
        );
        let mut o = outcome.clone();
        o.pipes_closed = false;
        assert_eq!(
            classify(Fixture::Valid, &trusted, &o),
            Status::CleanupFailed
        );
        let mut o = outcome.clone();
        o.stderr = b"unexpected".to_vec();
        assert_ne!(classify(Fixture::Valid, &trusted, &o), Status::Verified);
        let mut o = outcome.clone();
        o.limits = None;
        assert_ne!(classify(Fixture::Valid, &trusted, &o), Status::Verified);
        let mut o = outcome.clone();
        o.peak_job_memory = Some(129 * 1024 * 1024);
        assert_eq!(
            classify(Fixture::Valid, &trusted, &o),
            Status::ResourceLimit
        );
        let mut o = outcome.clone();
        o.user_cpu_ticks = Some(20_000_000);
        assert_eq!(
            classify(Fixture::Valid, &trusted, &o),
            Status::ResourceLimit
        );
        let mut o = outcome.clone();
        o.stdout = b"Lean version 4.19.0\n".to_vec();
        assert_eq!(
            classify(Fixture::Identity, &trusted, &o),
            Status::ToolchainError
        );
        let unlaunched = LeanRun {
            fixture: Fixture::Valid,
            trusted: None,
            run: None,
        };
        assert_eq!(
            unlaunched.wait(Duration::ZERO).unwrap().status,
            Status::ToolchainError
        );
    }
    #[test]
    fn fingerprints_and_pe_reject_invalid_installation_without_execution() {
        assert_eq!(
            windows::digest(&b"abc"[..]).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let target = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .canonicalize()
            .unwrap();
        let root = target.join(format!("lean-validation-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let mut id = FileIdentity {
            path: "absent".into(),
            size: 3,
            sha256: windows::digest(&b"abc"[..]).unwrap(),
        };
        assert!(windows::verify_file(&root, &id).is_err());
        id.path = "fake.exe".into();
        std::fs::write(root.join(&id.path), b"abc").unwrap();
        assert!(windows::verify_file(&root, &id).is_ok());
        assert!(windows::verify_pe(&root.join(&id.path)).is_err());
        std::fs::write(root.join(&id.path), b"abd").unwrap();
        assert!(windows::verify_file(&root, &id).is_err());
        id.path = "../../Cargo.toml".into();
        assert!(windows::verify_file(&root, &id).is_err());
        let mut pe = [0u8; 128];
        pe[..2].copy_from_slice(b"MZ");
        pe[60..64].copy_from_slice(&64u32.to_le_bytes());
        pe[64..70].copy_from_slice(b"PE\0\0\x4c\x01");
        std::fs::write(root.join("fake.exe"), pe).unwrap();
        assert!(windows::verify_pe(&root.join("fake.exe")).is_err());
        assert!(root.starts_with(&target));
        std::fs::remove_dir_all(root).unwrap();
    }
}
