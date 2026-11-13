//! Fixed trusted theorem only. No parser or fabricated Outcome entrypoint is public.
use crate::{
    lean_spike::{Status, diagnostics, exact_info, windows},
    subprocess::{LaunchSpec, Outcome, Reason, Run, Supervisor},
};
use std::{io, path::PathBuf, time::Duration};
pub(crate) const HASH: &str = "e427835d13ecaf7c077c49bcb437c140d8159f69ccee4fd5cdf0569452ce9adf";
const SOURCE: &[u8] = include_bytes!("../../../tests/fixtures/mathlib-proof/Square.lean");
pub(crate) const STATEMENT: &str = "(x : Nat) : (x + 1) * (x + 1) = x * x + 2 * x + 1";
fn fixture(root: &std::path::Path) -> io::Result<PathBuf> {
    let path = root.join("Square.lean").canonicalize()?;
    if std::fs::read(&path)? != SOURCE
        || windows::digest(SOURCE)? != HASH
        || std::fs::read_dir(root)?.count() != 1
    {
        return Err(io::Error::other("proof fixture identity"));
    }
    Ok(path)
}
pub(crate) fn launch() -> io::Result<LaunchSpec> {
    let _timing = crate::subprocess::timing::Span::new("proof_launch_validation_total", true);
    if windows::digest(super::PINS.as_bytes())?
        != "fa33544bb5fd4415ceecdc493b8ecea1a1c9131a5633876843781fe9206e3df2"
    {
        return Err(io::Error::other("proof environment identity"));
    }
    let mut spec = super::launch()?;
    spec.cwd = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/mathlib-proof")
        .canonicalize()?;
    spec.arguments[3] = fixture(&spec.cwd)?
        .to_str()
        .ok_or_else(|| io::Error::other("source encoding"))?
        .into();
    Ok(spec)
}
/// An informational DTO cannot be promoted into trusted completion evidence.
/// ```compile_fail
/// use notebook_local_agent::lean_spike::mathlib::proof;
/// fn forge(dto: proof::Result) { let _ = proof::Checked(dto); }
/// ```
/// ```compile_fail
/// use notebook_local_agent::lean_spike::mathlib::proof;
/// fn forge(dto: proof::Result) { let _: proof::Checked = dto.into(); }
/// ```
pub struct ProofRun {
    run: Run,
    source: String,
}
#[derive(Debug)]
pub struct Result {
    pub version: u32,
    pub status: Status,
    pub theorem: &'static str,
    pub statement: &'static str,
    pub fixture_sha256: &'static str,
    pub axioms: Option<Vec<String>>,
    pub outcome: Outcome,
}
pub fn start(supervisor: &mut Supervisor) -> std::result::Result<ProofRun, &'static str> {
    let spec = launch().map_err(|_| "proof identity failed")?;
    let run = supervisor.start_mathlib_proof()?;
    Ok(ProofRun {
        run,
        source: spec.arguments[3].clone(),
    })
}
// Only an actual owned ProofRun can issue this envelope. The public DTO remains
// informational; there is intentionally no conversion from Result to Checked.
pub(crate) struct Checked(Result);
impl Checked {
    pub(crate) fn view(&self) -> &Result {
        &self.0
    }
}
impl ProofRun {
    pub(crate) fn wait_checked(&self, timeout: Duration) -> Option<Checked> {
        self.wait(timeout).map(Checked)
    }
    pub fn cancel(&self) -> bool {
        self.run.cancel()
    }
    pub fn wait(&self, timeout: Duration) -> Option<Result> {
        let outcome = self.run.wait(timeout)?;
        let (status, axioms) = classify(&outcome, &self.source);
        Some(Result {
            version: 1,
            status,
            theorem: "spike_square",
            statement: STATEMENT,
            fixture_sha256: HASH,
            axioms,
            outcome,
        })
    }
}
fn audit(bytes: &[u8], source: &str) -> std::result::Result<Vec<String>, Status> {
    let records = diagnostics(bytes, source).map_err(|_| Status::ProtocolError)?;
    if records.iter().any(|d| d.severity == "error") {
        return Err(Status::Rejected);
    }
    if records.iter().any(|d| d.severity == "warning") {
        return Err(Status::IncompleteOrUntrusted);
    }
    if records.len() != 1 || !exact_info(&records[0], &records[0].data, 7) {
        return Err(Status::ProtocolError);
    }
    let text = &records[0].data;
    if text == "'spike_square' does not depend on any axioms" {
        return Ok(vec![]);
    }
    let set = text
        .strip_prefix("'spike_square' depends on axioms: [")
        .and_then(|t| t.strip_suffix(']'))
        .ok_or(Status::ProtocolError)?;
    let mut axioms = Vec::new();
    for name in set.split(", ") {
        if !["propext", "Classical.choice", "Quot.sound"].contains(&name) {
            return Err(Status::IncompleteOrUntrusted);
        }
        if axioms.iter().any(|a| a == name) {
            return Err(Status::ProtocolError);
        }
        axioms.push(name.to_owned());
    }
    Ok(axioms)
}
fn classify(o: &Outcome, source: &str) -> (Status, Option<Vec<String>>) {
    let fail = |s| (s, None);
    if !o.cleanup_confirmed || !o.pipes_closed || o.reason == Reason::CleanupFailed {
        return fail(Status::CleanupFailed);
    }
    match o.reason {
        Reason::Cancelled => return fail(Status::Cancelled),
        Reason::TimedOut => return fail(Status::Timeout),
        Reason::SpawnFailed => return fail(Status::ToolchainError),
        Reason::OutputLimit => return fail(Status::ResourceLimit),
        Reason::IoFailed => return fail(Status::ExecutionFailed),
        _ => {}
    }
    let Some(l) = &o.limits else {
        return fail(Status::ExecutionFailed);
    };
    if l.memory != 5_368_709_120
        || l.cpu_ticks != 300_000_000
        || l.processes != 3
        || !l.kill_on_close
    {
        return fail(Status::ExecutionFailed);
    }
    let (Some(peak), Some(cpu)) = (o.peak_job_memory, o.user_cpu_ticks) else {
        return fail(Status::ExecutionFailed);
    };
    if peak > l.memory || cpu >= l.cpu_ticks {
        return fail(Status::ResourceLimit);
    }
    if !o.stderr.is_empty() || o.stdout.len() > 65536 {
        return fail(Status::ExecutionFailed);
    }
    let audited = audit(&o.stdout, source);
    if o.exit_code != Some(0) {
        return fail(if matches!(audited, Err(Status::Rejected)) {
            Status::Rejected
        } else {
            Status::ExecutionFailed
        });
    }
    match audited {
        Ok(a) => (Status::Verified, Some(a)),
        Err(s) => fail(s),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn record(text: &str) -> Vec<u8> {
        let d = serde_json::json!({"caption":"","data":text,"endPos":{"line":7,"column":6},"fileName":"fixed","isSilent":false,"keepFullRange":false,"kind":"[anonymous]","pos":{"line":7,"column":0},"severity":"information"});
        format!("{d}\n").into_bytes()
    }
    #[test]
    fn changed_or_missing_fixture_is_rejected_without_execution() {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).unwrap();
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("proof-fixture-{random:02x?}"));
        std::fs::create_dir_all(&root).unwrap();
        assert!(fixture(&root).is_err());
        std::fs::write(root.join("Square.lean"), SOURCE).unwrap();
        assert!(fixture(&root).is_ok());
        // Git checkout repair must not normalize untrusted input at acceptance.
        let crlf = std::str::from_utf8(SOURCE).unwrap().replace('\n', "\r\n");
        std::fs::write(root.join("Square.lean"), crlf).unwrap();
        assert!(fixture(&root).is_err());
        std::fs::write(
            root.join("Square.lean"),
            b"theorem forged : True := trivial",
        )
        .unwrap();
        assert!(fixture(&root).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn strict_axiom_audit() {
        assert!(
            audit(
                &record("'spike_square' does not depend on any axioms"),
                "fixed"
            )
            .unwrap()
            .is_empty()
        );
        for set in [
            "propext",
            "Classical.choice, Quot.sound",
            "propext, Classical.choice, Quot.sound",
        ] {
            assert!(
                audit(
                    &record(&format!("'spike_square' depends on axioms: [{set}]")),
                    "fixed"
                )
                .is_ok()
            );
        }
        for set in [
            "sorryAx",
            "custom",
            "propext, custom",
            "propext, propext",
            "",
            "Quot.sound, sorryAx",
        ] {
            assert!(
                audit(
                    &record(&format!("'spike_square' depends on axioms: [{set}]")),
                    "fixed"
                )
                .is_err()
            );
        }
        let good = record("'spike_square' does not depend on any axioms");
        for bad in [
            vec![],
            vec![255, 10],
            good[..good.len() - 1].to_vec(),
            [good.clone(), good.clone()].concat(),
            record("'other' does not depend on any axioms"),
            b"{}\n".to_vec(),
        ] {
            assert!(audit(&bad, "fixed").is_err());
        }
        assert!(audit(&good, "wrong").is_err());
        for (a, b) in [
            ("information", "warning"),
            ("information", "error"),
            ("\"line\":7", "\"line\":6"),
            ("\"caption\":\"\"", "\"caption\":\"\",\"extra\":0"),
            ("\"caption\":\"\"", "\"caption\":\"\",\"caption\":\"\""),
        ] {
            assert!(
                audit(
                    String::from_utf8(good.clone())
                        .unwrap()
                        .replace(a, b)
                        .as_bytes(),
                    "fixed"
                )
                .is_err()
            );
        }
    }
    #[test]
    fn synthetic_evidence_cannot_override_process_failure() {
        let mut o = Outcome {
            reason: Reason::Exited,
            exit_code: Some(0),
            cleanup_confirmed: true,
            pipes_closed: true,
            setup_error: None,
            user_cpu_ticks: Some(1),
            peak_job_memory: Some(1),
            limits: Some(crate::subprocess::Limits {
                processes: 3,
                memory: 5_368_709_120,
                cpu_ticks: 300_000_000,
                kill_on_close: true,
            }),
            stdout: record("'spike_square' does not depend on any axioms"),
            stderr: vec![],
        };
        assert_eq!(classify(&o, "fixed").0, Status::Verified);
        for (reason, status) in [
            (Reason::Cancelled, Status::Cancelled),
            (Reason::TimedOut, Status::Timeout),
            (Reason::OutputLimit, Status::ResourceLimit),
            (Reason::SpawnFailed, Status::ToolchainError),
            (Reason::IoFailed, Status::ExecutionFailed),
            (Reason::CleanupFailed, Status::CleanupFailed),
        ] {
            let mut failed = o.clone();
            failed.reason = reason;
            assert_eq!(classify(&failed, "fixed"), (status, None));
        }
        let mut missing = o.clone();
        missing.stdout.clear();
        assert_eq!(classify(&missing, "fixed").0, Status::ProtocolError);
        o.exit_code = Some(1);
        assert_ne!(classify(&o, "fixed").0, Status::Verified);
        o.exit_code = Some(0);
        o.pipes_closed = false;
        assert_eq!(classify(&o, "fixed").0, Status::CleanupFailed);
        o.pipes_closed = true;
        o.limits.as_mut().unwrap().cpu_ticks = 20_000_000;
        assert_ne!(classify(&o, "fixed").0, Status::Verified);
    }
    #[test]
    fn fixed_identity_and_no_unguarded_start() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mathlib-proof");
        assert!(fixture(&root).is_ok());
        assert!(fixture(&root.join("missing")).is_err());
        assert!(fixture(&root.parent().unwrap().join("mathlib")).is_err());
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).unwrap();
        let temp = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("proof-identity-{nonce:02x?}"));
        std::fs::create_dir(&temp).unwrap();
        std::fs::write(
            temp.join("Square.lean"),
            b"theorem spike_square : True := by trivial\n",
        )
        .unwrap();
        assert!(fixture(&temp).is_err());
        std::fs::remove_dir_all(temp).unwrap();
        assert!(
            Supervisor::default()
                .start(crate::subprocess::Scenario::MathlibProof)
                .is_err()
        );
    }
}
