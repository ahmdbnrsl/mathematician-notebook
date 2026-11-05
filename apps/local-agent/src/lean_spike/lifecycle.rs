//! In-memory admission/provenance contract. No validation cache or process API.
//! Completion is execution metadata, never a mathematical Verified result.
mod cell;
mod orchestration;
mod preflight;
use std::sync::{
    Mutex, MutexGuard,
    atomic::{AtomicU64, Ordering},
};

#[derive(Clone, Debug, PartialEq, Eq)]
struct Environment {
    toolchain: String,
    dependency_manifest: [u8; 32],
    runtime_manifest: [u8; 32],
    candidate_manifest: [u8; 32],
    fixture: [u8; 32],
    resource_profile: String,
}
impl Environment {
    // References to retained evidence only: no disk reads, validation or approval.
    fn fixed_proof() -> Self {
        fn fingerprint(hex: &str) -> [u8; 32] {
            assert_eq!(hex.len(), 64);
            std::array::from_fn(|i| {
                u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).expect("fixed fingerprint")
            })
        }
        Self {
            toolchain: format!("{}@{}", super::TOOLCHAIN, super::COMMIT),
            dependency_manifest: fingerprint(
                "0f059d47bfe8672e4d4e7907bfa32532e7d6107678e226ced732dff3877751f0",
            ),
            runtime_manifest: fingerprint(
                "42590b9cef70fda0ed3951887fd5f0e82a0e575b3f32ff1fdb5aa80fcd6438cc",
            ),
            candidate_manifest: fingerprint(
                "fa33544bb5fd4415ceecdc493b8ecea1a1c9131a5633876843781fe9206e3df2",
            ),
            fixture: fingerprint(super::mathlib::proof::HASH),
            resource_profile: "D-03B-PROOF-001:5GiB/30CPU/60wall/3proc/65536stream/7GiBadmission"
                .into(),
        }
    }
    fn valid(&self) -> bool {
        !self.toolchain.is_empty()
            && !self.resource_profile.is_empty()
            && [
                self.dependency_manifest,
                self.runtime_manifest,
                self.candidate_manifest,
                self.fixture,
            ]
            .iter()
            .all(|v| *v != [0; 32])
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Id(u64);
static NEXT: AtomicU64 = AtomicU64::new(1);
fn id() -> Result<Id, Error> {
    NEXT.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
        .map(Id)
        .map_err(|_| Error::Exhausted)
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    Unvalidated,
    Validating,
    Ready,
    Busy,
    Invalidated,
    Closed,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Validation {
    id: Id,
    environment: Environment,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Request {
    id: Id,
    environment: Environment,
    fixture: [u8; 32],
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Completion {
    Completed { exit_code: u32 },
    Cancelled,
    TimedOut,
    ResourceLimit,
    Crashed,
    SupervisorFailed,
}
#[derive(Debug, PartialEq, Eq)]
struct Provenance {
    request: Request,
    completion: Completion,
    cleanup_confirmed: bool,
}
#[derive(Debug, PartialEq, Eq)]
enum Error {
    IllegalTransition,
    Identity,
    Poisoned,
    Exhausted,
}
struct Inner {
    environment: Environment,
    stage: Stage,
    validation: Option<Validation>,
    active: Option<Request>,
}
struct Lifecycle(Mutex<Inner>);
impl Lifecycle {
    fn new(environment: Environment) -> Result<Self, Error> {
        if !environment.valid() {
            return Err(Error::Identity);
        }
        Ok(Self(Mutex::new(Inner {
            environment,
            stage: Stage::Unvalidated,
            validation: None,
            active: None,
        })))
    }
    fn lock(&self) -> Result<MutexGuard<'_, Inner>, Error> {
        self.0.lock().map_err(|_| Error::Poisoned)
    }
    fn stage(&self) -> Result<Stage, Error> {
        Ok(self.lock()?.stage)
    }
    // The caller performs full validation outside the lock; this ticket is not evidence itself.
    fn begin_validation(&self) -> Result<Validation, Error> {
        let mut s = self.lock()?;
        if !matches!(s.stage, Stage::Unvalidated | Stage::Invalidated) || s.active.is_some() {
            return Err(Error::IllegalTransition);
        }
        let ticket = Validation {
            id: id()?,
            environment: s.environment.clone(),
        };
        s.validation = Some(ticket.clone());
        s.stage = Stage::Validating;
        Ok(ticket)
    }
    fn finish_validation(&self, ticket: &Validation, success: bool) -> Result<(), Error> {
        let mut s = self.lock()?;
        if s.stage != Stage::Validating {
            return Err(Error::IllegalTransition);
        }
        if s.validation.as_ref() != Some(ticket) || ticket.environment != s.environment {
            return Err(Error::Identity);
        }
        s.validation = None;
        s.stage = if success {
            Stage::Ready
        } else {
            Stage::Invalidated
        };
        Ok(())
    }
    fn observe_environment(&self, environment: Environment) -> Result<(), Error> {
        let mut s = self.lock()?;
        if s.stage == Stage::Closed {
            return Err(Error::IllegalTransition);
        }
        if !environment.valid() {
            s.stage = Stage::Invalidated;
            s.validation = None;
            return Err(Error::Identity);
        }
        if environment != s.environment {
            s.environment = environment;
            s.validation = None;
            s.stage = Stage::Invalidated;
        }
        Ok(())
    }
    fn admit(&self, environment: &Environment, fixture: [u8; 32]) -> Result<Request, Error> {
        let mut s = self.lock()?;
        if s.stage != Stage::Ready {
            return Err(Error::IllegalTransition);
        }
        if environment != &s.environment || fixture != s.environment.fixture {
            s.stage = Stage::Invalidated;
            return Err(Error::Identity);
        }
        let request = Request {
            id: id()?,
            environment: s.environment.clone(),
            fixture,
        };
        s.active = Some(request.clone());
        s.stage = Stage::Busy;
        Ok(request)
    }
    // Only trusted orchestration may report observed execution/cleanup, never notebook input.
    fn complete(
        &self,
        request: &Request,
        current: &Environment,
        completion: Completion,
        cleanup_confirmed: bool,
    ) -> Result<Provenance, Error> {
        let mut s = self.lock()?;
        if !matches!(s.stage, Stage::Busy | Stage::Invalidated) {
            return Err(Error::IllegalTransition);
        }
        if s.active.as_ref() != Some(request) {
            return Err(Error::Identity);
        }
        if current != &s.environment {
            s.stage = Stage::Invalidated;
            return Err(Error::Identity);
        }
        let continuous = s.stage == Stage::Busy && request.environment == s.environment;
        s.active = None;
        s.stage = if !cleanup_confirmed
            || matches!(
                completion,
                Completion::Crashed | Completion::SupervisorFailed
            ) {
            Stage::Closed
        } else if continuous && matches!(completion, Completion::Completed { .. }) {
            Stage::Ready
        } else {
            Stage::Invalidated
        };
        Ok(Provenance {
            request: request.clone(),
            completion,
            cleanup_confirmed,
        })
    }
    // Bookkeeping only: closing this object does not terminate an OS process.
    fn close(&self) -> Result<(), Error> {
        let mut s = self.lock()?;
        s.stage = Stage::Closed;
        s.validation = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};
    fn env() -> Environment {
        Environment {
            toolchain: super::super::TOOLCHAIN.into(),
            dependency_manifest: [1; 32],
            runtime_manifest: [2; 32],
            candidate_manifest: [3; 32],
            fixture: [4; 32],
            resource_profile: "D-03B-PROOF-001".into(),
        }
    }
    fn ready(l: &Lifecycle) {
        let v = l.begin_validation().unwrap();
        l.finish_validation(&v, true).unwrap();
    }
    #[test]
    fn fixed_evidence_is_not_validation_or_execution_permission() {
        let e = Environment::fixed_proof();
        assert!(e.valid());
        let l = Lifecycle::new(e.clone()).unwrap();
        assert_eq!(l.stage(), Ok(Stage::Unvalidated));
        assert!(l.admit(&e, e.fixture).is_err());
        ready(&l);
        assert!(l.admit(&e, [0; 32]).is_err());
        assert_eq!(l.stage(), Ok(Stage::Invalidated));
        l.close().unwrap();
        assert!(l.begin_validation().is_err());
    }
    #[test]
    fn transitions_and_provenance() {
        let e = env();
        let l = Lifecycle::new(e.clone()).unwrap();
        assert_eq!(l.stage(), Ok(Stage::Unvalidated));
        assert!(l.admit(&e, e.fixture).is_err());
        let v = l.begin_validation().unwrap();
        assert!(l.begin_validation().is_err());
        assert!(l.admit(&e, e.fixture).is_err());
        l.finish_validation(&v, false).unwrap();
        assert_eq!(l.stage(), Ok(Stage::Invalidated));
        ready(&l);
        let r = l.admit(&e, e.fixture).unwrap();
        assert!(l.admit(&e, e.fixture).is_err());
        let p = l
            .complete(&r, &e, Completion::Completed { exit_code: 0 }, true)
            .unwrap();
        assert_eq!(p.request, r);
        assert_eq!(p.request.fixture, e.fixture);
        assert_eq!(p.completion, Completion::Completed { exit_code: 0 });
        assert_eq!(l.stage(), Ok(Stage::Ready));
        assert!(
            l.complete(&r, &e, Completion::Completed { exit_code: 0 }, true)
                .is_err()
        );
        let r2 = l.admit(&e, e.fixture).unwrap();
        assert_ne!(r.id, r2.id);
        assert!(
            l.complete(&r, &e, Completion::Completed { exit_code: 0 }, true)
                .is_err()
        );
        // Even normal nonzero exit is only execution metadata, never proof Verified.
        l.complete(&r2, &e, Completion::Completed { exit_code: 1 }, true)
            .unwrap();
    }
    #[test]
    fn stale_validation_and_environment_changes() {
        let e = env();
        let l = Lifecycle::new(e.clone()).unwrap();
        let stale = l.begin_validation().unwrap();
        let mut changed = e.clone();
        changed.candidate_manifest = [9; 32];
        l.observe_environment(changed.clone()).unwrap();
        assert!(l.finish_validation(&stale, true).is_err());
        assert!(l.admit(&e, e.fixture).is_err());
        let v = l.begin_validation().unwrap();
        let mut wrong = v.clone();
        wrong.environment = e.clone();
        assert!(l.finish_validation(&wrong, true).is_err());
        l.finish_validation(&v, true).unwrap();
        l.observe_environment(e.clone()).unwrap();
        assert_eq!(l.stage(), Ok(Stage::Invalidated));
        ready(&l);
        let r = l.admit(&e, e.fixture).unwrap();
        l.observe_environment(changed.clone()).unwrap();
        assert!(l.begin_validation().is_err());
        let p = l
            .complete(&r, &changed, Completion::Completed { exit_code: 0 }, true)
            .unwrap();
        assert_eq!(p.request.environment, e);
        assert_eq!(l.stage(), Ok(Stage::Invalidated));
        ready(&l);
    }
    #[test]
    fn foreign_missing_and_inconsistent_identities() {
        let e = env();
        let mut missing = e.clone();
        missing.fixture = [0; 32];
        assert!(Lifecycle::new(missing).is_err());
        let a = Lifecycle::new(e.clone()).unwrap();
        let b = Lifecycle::new(e.clone()).unwrap();
        ready(&a);
        ready(&b);
        let r = a.admit(&e, e.fixture).unwrap();
        let other = b.admit(&e, e.fixture).unwrap();
        assert_ne!(r.id, other.id);
        assert!(
            a.complete(&other, &e, Completion::Completed { exit_code: 0 }, true)
                .is_err()
        );
        let mut wrong = r.clone();
        wrong.fixture = [8; 32];
        assert!(
            a.complete(&wrong, &e, Completion::Completed { exit_code: 0 }, true)
                .is_err()
        );
        let mut foreign = e.clone();
        foreign.resource_profile = "other".into();
        assert!(
            a.complete(&r, &foreign, Completion::Completed { exit_code: 0 }, true)
                .is_err()
        );
        assert_eq!(a.stage(), Ok(Stage::Invalidated));
        a.complete(&r, &e, Completion::Completed { exit_code: 0 }, true)
            .unwrap();
        assert!(a.admit(&foreign, e.fixture).is_err());
        assert_eq!(a.stage(), Ok(Stage::Invalidated));
    }
    #[test]
    fn faults_and_terminal_closure() {
        for (end, clean) in [
            (Completion::Cancelled, false),
            (Completion::Crashed, true),
            (Completion::SupervisorFailed, true),
        ] {
            let e = env();
            let l = Lifecycle::new(e.clone()).unwrap();
            ready(&l);
            let r = l.admit(&e, e.fixture).unwrap();
            l.complete(&r, &e, end, clean).unwrap();
            assert_eq!(l.stage(), Ok(Stage::Closed));
            assert!(l.admit(&e, e.fixture).is_err());
            assert!(l.begin_validation().is_err());
            assert!(l.observe_environment(e).is_err());
            l.close().unwrap();
        }
        for end in [
            Completion::Cancelled,
            Completion::TimedOut,
            Completion::ResourceLimit,
        ] {
            let e = env();
            let l = Lifecycle::new(e.clone()).unwrap();
            ready(&l);
            let r = l.admit(&e, e.fixture).unwrap();
            l.complete(&r, &e, end, true).unwrap();
            assert_eq!(l.stage(), Ok(Stage::Invalidated));
            ready(&l);
        }
    }
    #[test]
    fn concurrent_admission_exactly_one_winner() {
        let e = env();
        let l = Arc::new(Lifecycle::new(e.clone()).unwrap());
        ready(&l);
        let barrier = Arc::new(Barrier::new(8));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let l = l.clone();
                let b = barrier.clone();
                let e = e.clone();
                std::thread::spawn(move || {
                    b.wait();
                    l.admit(&e, e.fixture).is_ok()
                })
            })
            .collect();
        assert_eq!(
            threads
                .into_iter()
                .filter_map(|t| t.join().ok())
                .filter(|v| *v)
                .count(),
            1
        );
    }
    #[test]
    fn poisoned_lock_fails_closed() {
        let l = Arc::new(Lifecycle::new(env()).unwrap());
        let other = l.clone();
        assert!(
            std::thread::spawn(move || {
                let _lock = other.0.lock().unwrap();
                panic!("synthetic failure")
            })
            .join()
            .is_err()
        );
        assert_eq!(l.stage(), Err(Error::Poisoned));
        assert!(l.admit(&env(), env().fixture).is_err());
    }
}
