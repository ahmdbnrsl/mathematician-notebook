//! Fixed trusted cell only. No public DTO-to-record constructor or launch endpoint.
use super::{Completion, Environment, Error, Id, Lifecycle, Provenance, Request, id};
use crate::{
    lean_spike::{Status, mathlib::proof},
    subprocess::{Reason, Supervisor},
};
use std::time::Duration;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Cell {
    key: &'static str,
    revision: Id,
    environment: Environment,
}
impl Cell {
    fn fixed() -> Result<Self, Error> {
        Ok(Self {
            key: "spike-square",
            revision: id()?,
            environment: Environment::fixed_proof(),
        })
    }
    // Same trusted source, new revision generation; arbitrary edits are unsupported.
    fn revise(&mut self) -> Result<(), Error> {
        self.revision = id()?;
        Ok(())
    }
    fn current(&self, record: &Record) -> bool {
        self == &record.cell
    }
}
struct Binding<'a> {
    cell: Cell,
    request: Request,
    lifecycle: &'a Lifecycle,
    committed: bool,
}
impl<'a> Binding<'a> {
    fn admit(cell: &Cell, lifecycle: &'a Lifecycle) -> Result<Self, Error> {
        if cell.key != "spike-square" || cell.environment != Environment::fixed_proof() {
            return Err(Error::Identity);
        }
        let request = lifecycle.admit(&cell.environment, cell.environment.fixture)?;
        Ok(Self {
            cell: cell.clone(),
            request,
            lifecycle,
            committed: false,
        })
    }
    fn finish(
        &mut self,
        current: &Cell,
        request: &Request,
        completion: Completion,
        cleanup: bool,
    ) -> Result<Provenance, Error> {
        if self.committed || current != &self.cell || request != &self.request {
            return Err(Error::Identity);
        }
        let p = self
            .lifecycle
            .complete(request, &current.environment, completion, cleanup)?;
        self.committed = true;
        Ok(p)
    }
}
impl Drop for Binding<'_> {
    fn drop(&mut self) {
        if !self.committed {
            let _ = self.lifecycle.close();
        }
    }
}
// Non-Clone and private: no constructor accepting a ProofRun, Result or Outcome.
struct BoundRun<'a> {
    binding: Binding<'a>,
    run: proof::ProofRun,
    finished: bool,
}
struct Record {
    cell: Cell,
    provenance: Provenance,
    checked: proof::Checked,
}
impl<'a> BoundRun<'a> {
    fn start(
        cell: &Cell,
        lifecycle: &'a Lifecycle,
        supervisor: &mut Supervisor,
    ) -> Result<Self, &'static str> {
        let binding = Binding::admit(cell, lifecycle).map_err(|_| "cell admission")?;
        // Existing start revalidates and uses the unchanged one-use guard and
        // native capacity/readback/creation checks; model Ready grants nothing.
        let run = proof::start(supervisor)?;
        Ok(Self {
            binding,
            run,
            finished: false,
        })
    }
    fn cancel(&self) -> bool {
        self.run.cancel()
    }
    // Ownership prevents another completion, even when observation times out.
    fn complete(mut self, current: &Cell, timeout: Duration) -> Result<Record, &'static str> {
        let checked = self
            .run
            .wait_checked(timeout)
            .ok_or("completion pending; cancellation requested on drop")?;
        let result = checked.view();
        consistent(result)?;
        let cleanup = result.outcome.cleanup_confirmed && result.outcome.pipes_closed;
        let completion = completion(result);
        let request = self.binding.request.clone();
        let provenance = self
            .binding
            .finish(current, &request, completion, cleanup)
            .map_err(|_| "stale or foreign completion")?;
        self.finished = true;
        Ok(Record {
            cell: self.binding.cell.clone(),
            provenance,
            checked,
        })
    }
}
impl Drop for BoundRun<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.run.cancel();
        }
    }
}
// Consistency only, NOT a verifier or authority constructor. Mathematical status
// still comes exclusively from the existing adapter's private classifier.
fn consistent(r: &proof::Result) -> Result<(), &'static str> {
    if r.version != 1
        || r.fixture_sha256 != proof::HASH
        || r.theorem != "spike_square"
        || r.statement != proof::STATEMENT
    {
        return Err("proof identity");
    }
    if r.status == Status::IdentityConfirmed {
        return Err("not a proof status");
    }
    if r.status == Status::Verified {
        if !r.outcome.cleanup_confirmed
            || !r.outcome.pipes_closed
            || r.outcome.exit_code != Some(0)
            || r.outcome.reason != Reason::Exited
        {
            return Err("unconfirmed verified completion");
        }
        let axioms = r.axioms.as_ref().ok_or("missing audit")?;
        for (i, a) in axioms.iter().enumerate() {
            if !["propext", "Classical.choice", "Quot.sound"].contains(&a.as_str())
                || axioms[..i].contains(a)
            {
                return Err("invalid audit");
            }
        }
    } else if r.axioms.is_some() {
        return Err("axioms on unverified result");
    }
    Ok(())
}
fn completion(r: &proof::Result) -> Completion {
    match r.status {
        Status::Cancelled => Completion::Cancelled,
        Status::Timeout => Completion::TimedOut,
        Status::ResourceLimit => Completion::ResourceLimit,
        Status::ToolchainError | Status::ExecutionFailed | Status::CleanupFailed => {
            Completion::SupervisorFailed
        }
        _ => match r.outcome.exit_code {
            Some(exit_code) => Completion::Completed { exit_code },
            None => Completion::SupervisorFailed,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::subprocess::Outcome;
    fn ready() -> Lifecycle {
        let l = Lifecycle::new(Environment::fixed_proof()).unwrap();
        let v = l.begin_validation().unwrap();
        l.finish_validation(&v, true).unwrap();
        l
    }
    // Informational synthetic DTO only: cannot construct Checked or Record.
    fn dto(status: Status) -> proof::Result {
        proof::Result {
            version: 1,
            status,
            theorem: "spike_square",
            statement: proof::STATEMENT,
            fixture_sha256: proof::HASH,
            axioms: (status == Status::Verified).then(|| vec!["propext".into()]),
            outcome: Outcome {
                reason: Reason::Exited,
                exit_code: Some(0),
                cleanup_confirmed: true,
                pipes_closed: true,
                setup_error: None,
                user_cpu_ticks: Some(1),
                peak_job_memory: Some(1),
                limits: None,
                stdout: vec![],
                stderr: vec![],
            },
        }
    }
    #[test]
    fn fixed_binding_and_single_commit() {
        let c = Cell::fixed().unwrap();
        let l = ready();
        let mut b = Binding::admit(&c, &l).unwrap();
        assert_eq!(b.cell, c);
        assert_eq!(b.request.fixture, c.environment.fixture);
        let request = b.request.clone();
        let p = b
            .finish(&c, &request, Completion::Completed { exit_code: 0 }, true)
            .unwrap();
        assert_eq!(p.request, request);
        assert_eq!(p.request.environment, c.environment);
        assert!(
            b.finish(&c, &request, Completion::Completed { exit_code: 0 }, true)
                .is_err()
        );
    }
    #[test]
    fn stale_foreign_and_changed_identity() {
        for mode in 0..6 {
            let c = Cell::fixed().unwrap();
            let l = ready();
            let mut b = Binding::admit(&c, &l).unwrap();
            let mut current = c.clone();
            let mut r = b.request.clone();
            match mode {
                0 => current.revise().unwrap(),
                1 => current.key = "foreign",
                2 => current.environment.fixture[0] ^= 1,
                3 => current.environment.toolchain.push('x'),
                4 => current.environment.resource_profile.push('x'),
                _ => r.id = id().unwrap(),
            }
            assert!(
                b.finish(&current, &r, Completion::Completed { exit_code: 0 }, true)
                    .is_err()
            );
            drop(b);
            assert_eq!(l.stage(), Ok(super::super::Stage::Closed));
        }
    }
    #[test]
    fn invalid_creation_and_abandonment_close() {
        let mut c = Cell::fixed().unwrap();
        let l = ready();
        c.environment.fixture[0] ^= 1;
        assert!(Binding::admit(&c, &l).is_err());
        let c = Cell::fixed().unwrap();
        let b = Binding::admit(&c, &l).unwrap();
        drop(b);
        assert_eq!(l.stage(), Ok(super::super::Stage::Closed));
    }
    #[test]
    fn failure_statuses_are_preserved_not_verified() {
        for s in [
            Status::Rejected,
            Status::IncompleteOrUntrusted,
            Status::ProtocolError,
            Status::ToolchainError,
            Status::ExecutionFailed,
            Status::Timeout,
            Status::Cancelled,
            Status::ResourceLimit,
            Status::CleanupFailed,
        ] {
            let r = dto(s);
            assert!(consistent(&r).is_ok());
            assert_eq!(r.status, s);
            assert!(r.axioms.is_none());
            let expected = match s {
                Status::Timeout => Completion::TimedOut,
                Status::Cancelled => Completion::Cancelled,
                Status::ResourceLimit => Completion::ResourceLimit,
                Status::ToolchainError | Status::ExecutionFailed | Status::CleanupFailed => {
                    Completion::SupervisorFailed
                }
                _ => Completion::Completed { exit_code: 0 },
            };
            assert_eq!(completion(&r), expected);
        }
    }
    #[test]
    fn synthetic_consistency_checks_are_not_certificates() {
        // Even passing this check gives (), never Checked or Record.
        assert_eq!(consistent(&dto(Status::Verified)), Ok(()));
        for mode in 0..8 {
            let mut r = dto(Status::Verified);
            match mode {
                0 => r.axioms = None,
                1 => r.axioms = Some(vec!["sorryAx".into()]),
                2 => r.axioms = Some(vec!["propext".into(); 2]),
                3 => r.outcome.cleanup_confirmed = false,
                4 => r.outcome.pipes_closed = false,
                5 => r.outcome.exit_code = Some(1),
                6 => r.fixture_sha256 = "wrong",
                _ => r.outcome.reason = Reason::SpawnFailed,
            }
            assert!(consistent(&r).is_err());
        }
    }
}
