//! Observation only: no Permit, LaunchSpec, Supervisor or execution method escapes.
use super::{Environment, Lifecycle, Stage};
use std::io;

#[derive(Debug, PartialEq, Eq)]
enum ValidationFailure {
    InvalidOrChanged,
    Io(io::ErrorKind),
}
#[derive(Debug, PartialEq, Eq)]
struct Observation {
    environment: Result<Environment, ValidationFailure>,
    capacity: Result<(u64, u64, bool), io::ErrorKind>,
    approval: Result<(), io::ErrorKind>,
    lifecycle_eligible: bool,
}
// No consumption or launch capability in this boundary.
trait Checks {
    fn validate(&self) -> Result<Environment, ValidationFailure>;
    fn capacity(&self) -> io::Result<(u64, u64, bool)>;
    fn approval(&self) -> io::Result<()>;
}
struct Native;
impl Checks for Native {
    fn validate(&self) -> Result<Environment, ValidationFailure> {
        // Existing preparation validates pinned runtime, candidate, manifest,
        // fixed source and search paths; it does not spawn a child.
        super::super::mathlib::proof::launch().map_err(|e| match e.kind() {
            io::ErrorKind::Other | io::ErrorKind::InvalidData | io::ErrorKind::NotFound => {
                ValidationFailure::InvalidOrChanged
            }
            kind => ValidationFailure::Io(kind),
        })?;
        Ok(Environment::fixed_proof())
    }
    fn capacity(&self) -> io::Result<(u64, u64, bool)> {
        crate::subprocess::proof_preflight_capacity()
    }
    fn approval(&self) -> io::Result<()> {
        crate::subprocess::inspect_proof_approval()
    }
}
fn inspect(lifecycle: &Lifecycle) -> Observation {
    observe(lifecycle, &Native)
}
fn eligible(lifecycle: &Lifecycle, identity: &Environment) -> bool {
    lifecycle
        .lock()
        .is_ok_and(|s| s.stage == Stage::Ready && s.environment == *identity)
}
fn observe(lifecycle: &Lifecycle, checks: &impl Checks) -> Observation {
    let first = checks.validate();
    let capacity = checks.capacity().map_err(|e| e.kind());
    let approval = checks.approval().map_err(|e| e.kind());
    // Revalidation is not a retry: a failed first pass never becomes valid.
    // A second complete check detects persistent changes between stages, but
    // cannot prevent replacement after inspection or change-and-restore races.
    let environment = first.and_then(|identity| {
        let final_identity = checks.validate()?;
        if identity != Environment::fixed_proof() || identity != final_identity {
            Err(ValidationFailure::InvalidOrChanged)
        } else {
            Ok(identity)
        }
    });
    let lifecycle_eligible = environment.as_ref().is_ok_and(|e| eligible(lifecycle, e));
    Observation {
        environment,
        capacity,
        approval,
        lifecycle_eligible,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    struct Fake {
        calls: Cell<usize>,
        first: bool,
        changed: bool,
        io_failure: bool,
        physical: u64,
        commit: u64,
        approval: bool,
    }
    const REQUIRED: u64 = 7 * 1024 * 1024 * 1024;
    impl Default for Fake {
        fn default() -> Self {
            Self {
                calls: Cell::new(0),
                first: true,
                changed: false,
                io_failure: false,
                physical: REQUIRED,
                commit: REQUIRED,
                approval: true,
            }
        }
    }
    impl Checks for Fake {
        fn validate(&self) -> Result<Environment, ValidationFailure> {
            let n = self.calls.get();
            self.calls.set(n + 1);
            if self.io_failure {
                return Err(ValidationFailure::Io(io::ErrorKind::PermissionDenied));
            }
            if !self.first {
                return Err(ValidationFailure::InvalidOrChanged);
            }
            let mut e = Environment::fixed_proof();
            if self.changed && n > 0 {
                e.fixture[0] ^= 1;
            }
            Ok(e)
        }
        fn capacity(&self) -> io::Result<(u64, u64, bool)> {
            Ok((
                self.physical,
                self.commit,
                self.physical >= REQUIRED && self.commit >= REQUIRED,
            ))
        }
        fn approval(&self) -> io::Result<()> {
            if self.approval {
                Ok(())
            } else {
                Err(io::Error::other("denied"))
            }
        }
    }
    fn ready() -> Lifecycle {
        let e = Environment::fixed_proof();
        let l = Lifecycle::new(e.clone()).unwrap();
        let ticket = l.begin_validation().unwrap();
        l.finish_validation(&ticket, true).unwrap();
        l
    }
    #[test]
    fn observations_never_admit_and_do_not_cache() {
        let l = ready();
        let f = Fake::default();
        let a = observe(&l, &f);
        assert!(a.environment.is_ok() && a.lifecycle_eligible);
        assert_eq!(a.approval, Ok(()));
        assert_eq!(l.stage(), Ok(Stage::Ready));
        let f = Fake {
            changed: true,
            ..Fake::default()
        };
        assert_eq!(
            observe(&l, &f).environment,
            Err(ValidationFailure::InvalidOrChanged)
        );
        assert_eq!(f.calls.get(), 2);
        assert_eq!(l.stage(), Ok(Stage::Ready));
        // Observation is not an admission token; changing lifecycle still denies.
        l.close().unwrap();
        assert!(!observe(&l, &Fake::default()).lifecycle_eligible);
    }
    #[test]
    fn failures_and_independent_capacity_denials() {
        let l = ready();
        for io_failure in [false, true] {
            let f = Fake {
                first: false,
                io_failure,
                ..Fake::default()
            };
            let o = observe(&l, &f);
            assert!(o.environment.is_err());
            assert!(!o.lifecycle_eligible);
            assert_eq!(f.calls.get(), 1); // no retry
        }
        for (physical, commit) in [(REQUIRED - 1, REQUIRED), (REQUIRED, REQUIRED - 1)] {
            let f = Fake {
                physical,
                commit,
                approval: false,
                ..Fake::default()
            };
            let o = observe(&l, &f);
            assert_eq!(o.capacity, Ok((physical, commit, false)));
            assert!(o.approval.is_err());
        }
    }
    #[test]
    fn concurrent_observers_do_not_admit() {
        let l = std::sync::Arc::new(ready());
        let threads: Vec<_> = (0..4)
            .map(|_| {
                let l = l.clone();
                std::thread::spawn(move || observe(&l, &Fake::default()))
            })
            .collect();
        for t in threads {
            assert!(t.join().unwrap().lifecycle_eligible);
        }
        assert_eq!(l.stage(), Ok(Stage::Ready));
    }
    #[test]
    #[ignore = "explicit read-only retained environment inspection; no child launch"]
    fn retained_native_observation() {
        let o = inspect(&ready());
        eprintln!("{o:?}");
        assert!(o.environment.is_ok());
        assert!(o.capacity.is_ok());
        assert!(
            o.approval.is_err(),
            "historical approval must remain denied"
        );
    }
}
