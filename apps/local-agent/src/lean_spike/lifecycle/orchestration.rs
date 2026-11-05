//! Private coordination contract. Only cfg(test) implements Effects; no live backend.
use super::*;

struct Authorization {
    environment: Environment,
}
struct Report {
    request: Request,
    current: Environment,
    completion: Completion,
    cleanup: Option<bool>,
}
struct SpawnFailure {
    cleanup: Option<bool>,
}
#[derive(Debug, PartialEq, Eq)]
enum Failure {
    Validation,
    Capacity,
    Authorization,
    Lifecycle,
    Consumption,
    Provenance,
}
// No caller-supplied valid/Verified flags; facts come from these trusted boundaries.
trait Effects {
    fn validate(&self, expected: &Environment) -> Result<Environment, Failure>;
    fn capacity(&self, environment: &Environment) -> Result<(), Failure>;
    fn inspect(&self, environment: &Environment) -> Result<Authorization, Failure>;
    fn consume(&self, authorization: Authorization, request: &Request) -> Result<(), Failure>;
    fn launch(&self, request: &Request) -> Result<Report, SpawnFailure>;
}
fn invalidate_ready(l: &Lifecycle) {
    if let Ok(mut s) = l.lock() {
        if s.stage == Stage::Ready {
            s.stage = Stage::Invalidated;
        }
    }
}
// A panic/error beyond admission must not leave a reusable environment.
struct Pending<'a> {
    lifecycle: &'a Lifecycle,
    finished: bool,
}
impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.lifecycle.close();
        }
    }
}
fn accept(l: &Lifecycle, expected: &Request, report: Report) -> Result<Provenance, Failure> {
    if report.request != *expected || report.current != expected.environment {
        let _ = l.close();
        return Err(Failure::Provenance);
    }
    l.complete(
        &report.request,
        &report.current,
        report.completion,
        report.cleanup == Some(true),
    )
    .inspect_err(|_| {
        let _ = l.close();
    })
    .map_err(|_| Failure::Provenance)
}
fn execute(l: &Lifecycle, effects: &impl Effects) -> Result<Provenance, Failure> {
    let expected = {
        let s = l.lock().map_err(|_| Failure::Lifecycle)?;
        if s.stage != Stage::Ready {
            return Err(Failure::Lifecycle);
        }
        s.environment.clone()
    };
    let validated = effects
        .validate(&expected)
        .inspect_err(|_| invalidate_ready(l))?;
    if validated != expected {
        invalidate_ready(l);
        return Err(Failure::Validation);
    }
    effects.capacity(&validated)?;
    let authorization = effects.inspect(&validated)?;
    if authorization.environment != validated {
        return Err(Failure::Authorization);
    }
    let request = l
        .admit(&validated, validated.fixture)
        .map_err(|_| Failure::Lifecycle)?;
    let mut pending = Pending {
        lifecycle: l,
        finished: false,
    };
    effects.consume(authorization, &request)?;
    let report = effects.launch(&request).unwrap_or_else(|error| Report {
        request: request.clone(),
        current: request.environment.clone(),
        completion: Completion::SupervisorFailed,
        cleanup: error.cleanup,
    });
    let result = accept(l, &request, report)?;
    pending.finished = true;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc, Barrier,
        atomic::{AtomicBool, AtomicUsize},
    };
    #[derive(Clone, Copy)]
    enum Mode {
        Good,
        Invalid,
        Identity,
        Capacity,
        Missing,
        Mismatch,
        Rejected,
        Consumed,
        ConsumeRace,
        Spawn,
        Foreign,
        StaleRun,
        StaleEnvironment,
    }
    struct Fake {
        mode: Mode,
        spent: AtomicBool,
        consumptions: AtomicUsize,
        launches: AtomicUsize,
        events: Mutex<Vec<&'static str>>,
        end: Completion,
        cleanup: Option<bool>,
        inspect_barrier: Option<Arc<Barrier>>,
        launch_gate: Option<(Arc<Barrier>, Arc<Barrier>)>,
        change_before_admission: Option<Arc<Lifecycle>>,
    }
    impl Fake {
        fn new(mode: Mode) -> Self {
            Self {
                mode,
                spent: AtomicBool::new(matches!(mode, Mode::Consumed)),
                consumptions: AtomicUsize::new(0),
                launches: AtomicUsize::new(0),
                events: Mutex::new(vec![]),
                end: Completion::Completed { exit_code: 0 },
                cleanup: Some(true),
                inspect_barrier: None,
                launch_gate: None,
                change_before_admission: None,
            }
        }
        fn event(&self, e: &'static str) {
            self.events.lock().unwrap().push(e);
        }
        fn counts(&self) -> (usize, usize) {
            (
                self.consumptions.load(Ordering::SeqCst),
                self.launches.load(Ordering::SeqCst),
            )
        }
    }
    impl Effects for Fake {
        fn validate(&self, e: &Environment) -> Result<Environment, Failure> {
            self.event("validate");
            if matches!(self.mode, Mode::Invalid) {
                return Err(Failure::Validation);
            }
            let mut e = e.clone();
            if matches!(self.mode, Mode::Identity) {
                e.fixture = [9; 32];
            }
            Ok(e)
        }
        fn capacity(&self, _: &Environment) -> Result<(), Failure> {
            self.event("capacity");
            if let Some(l) = &self.change_before_admission {
                let mut e = Environment::fixed_proof();
                e.candidate_manifest = [9; 32];
                l.observe_environment(e).unwrap();
            }
            if matches!(self.mode, Mode::Capacity) {
                Err(Failure::Capacity)
            } else {
                Ok(())
            }
        }
        fn inspect(&self, e: &Environment) -> Result<Authorization, Failure> {
            self.event("inspect");
            if matches!(self.mode, Mode::Missing | Mode::Rejected | Mode::Consumed) {
                return Err(Failure::Authorization);
            }
            let mut e = e.clone();
            if matches!(self.mode, Mode::Mismatch) {
                e.resource_profile = "foreign".into();
            }
            if let Some(b) = &self.inspect_barrier {
                b.wait();
            }
            Ok(Authorization { environment: e })
        }
        fn consume(&self, a: Authorization, r: &Request) -> Result<(), Failure> {
            self.event("consume");
            assert_eq!(a.environment, r.environment);
            if matches!(self.mode, Mode::ConsumeRace) {
                self.spent.store(true, Ordering::SeqCst);
            }
            if self
                .spent
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_err()
            {
                return Err(Failure::Consumption);
            }
            self.consumptions.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        fn launch(&self, r: &Request) -> Result<Report, SpawnFailure> {
            self.event("launch");
            self.launches.fetch_add(1, Ordering::SeqCst);
            assert!(self.spent.load(Ordering::SeqCst));
            if let Some((entered, release)) = &self.launch_gate {
                entered.wait();
                release.wait();
            }
            if matches!(self.mode, Mode::Spawn) {
                return Err(SpawnFailure {
                    cleanup: self.cleanup,
                });
            }
            let mut request = r.clone();
            let mut current = r.environment.clone();
            match self.mode {
                Mode::Foreign => request.fixture = [9; 32],
                Mode::StaleRun => request.id = id().unwrap(),
                Mode::StaleEnvironment => current.candidate_manifest = [9; 32],
                _ => {}
            }
            Ok(Report {
                request,
                current,
                completion: self.end,
                cleanup: self.cleanup,
            })
        }
    }
    fn ready() -> Lifecycle {
        let l = Lifecycle::new(Environment::fixed_proof()).unwrap();
        let v = l.begin_validation().unwrap();
        l.finish_validation(&v, true).unwrap();
        l
    }
    fn reuse(l: &Lifecycle) -> bool {
        let e = Environment::fixed_proof();
        l.admit(&e, e.fixture).is_ok()
    }
    #[test]
    fn prerequisites_never_consume_or_launch() {
        for mode in [
            Mode::Invalid,
            Mode::Identity,
            Mode::Capacity,
            Mode::Missing,
            Mode::Mismatch,
            Mode::Rejected,
            Mode::Consumed,
        ] {
            let l = ready();
            let f = Fake::new(mode);
            assert!(execute(&l, &f).is_err());
            assert_eq!(f.counts(), (0, 0));
            let invalid = matches!(mode, Mode::Invalid | Mode::Identity);
            assert_eq!(
                l.stage().unwrap(),
                if invalid {
                    Stage::Invalidated
                } else {
                    Stage::Ready
                }
            );
            assert_eq!(reuse(&l), !invalid);
        }
    }
    #[test]
    fn lifecycle_and_changed_identity_prevent_commit() {
        for stage in [
            Stage::Unvalidated,
            Stage::Validating,
            Stage::Busy,
            Stage::Invalidated,
            Stage::Closed,
        ] {
            let l = ready();
            l.lock().unwrap().stage = stage;
            let f = Fake::new(Mode::Good);
            assert!(execute(&l, &f).is_err());
            assert_eq!(f.counts(), (0, 0));
            assert_eq!(l.stage(), Ok(stage));
            assert!(!reuse(&l));
        }
        let l = Arc::new(ready());
        let mut f = Fake::new(Mode::Good);
        f.change_before_admission = Some(l.clone());
        assert!(execute(&l, &f).is_err());
        assert_eq!(f.counts(), (0, 0));
        assert_eq!(l.stage(), Ok(Stage::Invalidated));
        assert!(!reuse(&l));
    }
    #[test]
    fn ordering_normal_and_failed_exit_provenance() {
        for exit_code in [0, 1] {
            let l = ready();
            let mut f = Fake::new(Mode::Good);
            f.end = Completion::Completed { exit_code };
            let p = execute(&l, &f).unwrap();
            assert_eq!(f.counts(), (1, 1));
            assert_eq!(
                *f.events.lock().unwrap(),
                ["validate", "capacity", "inspect", "consume", "launch"]
            );
            assert_eq!(p.request.environment, Environment::fixed_proof());
            assert_eq!(p.request.fixture, Environment::fixed_proof().fixture);
            assert_eq!(p.completion, f.end);
            assert!(p.cleanup_confirmed);
            assert_eq!(l.stage(), Ok(Stage::Ready));
            let duplicate = Report {
                request: p.request.clone(),
                current: p.request.environment.clone(),
                completion: f.end,
                cleanup: Some(true),
            };
            assert!(accept(&l, &p.request, duplicate).is_err());
            assert_eq!(f.counts(), (1, 1));
            assert_eq!(l.stage(), Ok(Stage::Closed));
            assert!(!reuse(&l));
        }
    }
    #[test]
    fn outcomes_cleanup_and_recovery() {
        for end in [
            Completion::Cancelled,
            Completion::TimedOut,
            Completion::ResourceLimit,
            Completion::Crashed,
            Completion::SupervisorFailed,
        ] {
            for cleanup in [Some(true), Some(false), None] {
                let l = ready();
                let mut f = Fake::new(Mode::Good);
                f.end = end;
                f.cleanup = cleanup;
                let p = execute(&l, &f).unwrap();
                assert_eq!(f.counts(), (1, 1));
                assert_eq!(p.completion, end);
                assert_eq!(p.cleanup_confirmed, cleanup == Some(true));
                assert_eq!(p.request.environment, Environment::fixed_proof());
                let closed = cleanup != Some(true)
                    || matches!(end, Completion::Crashed | Completion::SupervisorFailed);
                assert_eq!(
                    l.stage(),
                    Ok(if closed {
                        Stage::Closed
                    } else {
                        Stage::Invalidated
                    })
                );
                assert!(!reuse(&l));
            }
        }
        for cleanup in [None, Some(false)] {
            let l = ready();
            let mut f = Fake::new(Mode::Good);
            f.cleanup = cleanup;
            let p = execute(&l, &f).unwrap();
            assert!(!p.cleanup_confirmed);
            assert_eq!(f.counts(), (1, 1));
            assert_eq!(l.stage(), Ok(Stage::Closed));
            assert!(!reuse(&l));
        }
    }
    #[test]
    fn consumed_approval_is_not_refunded_on_spawn_failure() {
        let l = ready();
        let f = Fake::new(Mode::Spawn);
        let p = execute(&l, &f).unwrap();
        assert_eq!(p.completion, Completion::SupervisorFailed);
        assert_eq!(f.counts(), (1, 1));
        assert_eq!(l.stage(), Ok(Stage::Closed));
        assert!(!reuse(&l));
        assert!(execute(&ready(), &f).is_err());
        assert_eq!(f.counts(), (1, 1));
        assert!(f.spent.load(Ordering::SeqCst));
        let l = ready();
        let f = Fake::new(Mode::ConsumeRace);
        assert_eq!(execute(&l, &f), Err(Failure::Consumption));
        assert_eq!(f.counts(), (0, 0));
        assert_eq!(l.stage(), Ok(Stage::Closed));
        assert!(!reuse(&l));
    }
    #[test]
    fn inconsistent_reports_close_without_provenance() {
        for mode in [Mode::Foreign, Mode::StaleRun, Mode::StaleEnvironment] {
            let l = ready();
            let f = Fake::new(mode);
            assert_eq!(execute(&l, &f), Err(Failure::Provenance));
            assert_eq!(f.counts(), (1, 1));
            assert_eq!(l.stage(), Ok(Stage::Closed));
            assert!(!reuse(&l));
        }
    }
    #[test]
    fn concurrent_requests_one_ready_environment() {
        let l = Arc::new(ready());
        let mut f = Fake::new(Mode::Good);
        f.inspect_barrier = Some(Arc::new(Barrier::new(2)));
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        f.launch_gate = Some((entered.clone(), release.clone()));
        let f = Arc::new(f);
        let (tx, rx) = std::sync::mpsc::channel();
        let workers: Vec<_> = (0..2)
            .map(|_| {
                let l = l.clone();
                let f = f.clone();
                let tx = tx.clone();
                std::thread::spawn(move || tx.send(execute(&l, &*f)).unwrap())
            })
            .collect();
        entered.wait();
        assert!(rx.recv().unwrap().is_err());
        assert_eq!(l.stage(), Ok(Stage::Busy));
        release.wait();
        assert!(rx.recv().unwrap().is_ok());
        for w in workers {
            w.join().unwrap();
        }
        assert_eq!(f.counts(), (1, 1));
        assert_eq!(l.stage(), Ok(Stage::Ready));
        assert!(reuse(&l));
    }
    #[test]
    fn concurrent_consumption_one_authorization() {
        let mut f = Fake::new(Mode::Good);
        f.inspect_barrier = Some(Arc::new(Barrier::new(2)));
        let f = Arc::new(f);
        let workers: Vec<_> = (0..2)
            .map(|_| {
                let f = f.clone();
                std::thread::spawn(move || {
                    let l = ready();
                    let result = execute(&l, &*f);
                    (result, l.stage().unwrap())
                })
            })
            .collect();
        let results: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|(r, _)| r.is_ok()).count(), 1);
        assert_eq!(f.counts(), (1, 1));
        for (r, s) in results {
            assert_eq!(
                s,
                if r.is_ok() {
                    Stage::Ready
                } else {
                    Stage::Closed
                }
            );
        }
    }
}
