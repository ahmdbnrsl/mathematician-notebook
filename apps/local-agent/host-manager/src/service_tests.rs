use super::*;
use std::{cell::Cell, rc::Rc};

#[derive(Default)]
struct Evidence {
    ready: Cell<bool>,
    exit: Cell<Option<u32>>,
    stops: Cell<u32>,
    closed: Cell<bool>,
}
impl OwnedHost for Rc<Evidence> {
    fn observe(&self) -> Result<Observation, ()> {
        Ok(match self.exit.get() {
            Some(code) => Observation::Exited(code),
            None if self.ready.get() => Observation::Ready,
            None => Observation::Starting,
        })
    }
    fn signal_stop(&self) -> Result<(), ()> {
        self.stops.set(self.stops.get() + 1);
        Ok(())
    }
    fn close_job(&mut self) {
        self.closed.set(true);
    }
}
fn starting() -> (Service<Rc<Evidence>>, Rc<Evidence>, Instant) {
    let mut service = Service::new();
    let child = Rc::new(Evidence::default());
    let now = Instant::now();
    service.start(now, |_| Ok(child.clone()));
    (service, child, now)
}
#[test]
fn launch_failure_owns_nothing() {
    let mut service: Service<Rc<Evidence>> = Service::new();
    let now = Instant::now();
    assert_eq!(service.status, Status::Stopped);
    assert_eq!(service.selected_mode, HostMode::Diagnostic);
    assert_eq!(service.active_mode, None);
    service.start(now, |_| Err("Missing host"));
    assert_eq!(service.status, Status::Error);
    assert!(!service.owns_child());
    assert_eq!(service.active_mode, None);
    assert_eq!(service.open_url(now), None);
}
#[test]
fn only_the_owned_ready_child_enables_the_fixed_url() {
    let (mut service, child, now) = starting();
    let unrelated = Evidence::default();
    unrelated.ready.set(true);
    assert_eq!(service.open_url(now), None);
    child.ready.set(true);
    assert_eq!(service.open_url(now), Some("http://127.0.0.1:5173"));
    service.stop(now);
    assert_eq!(service.open_url(now), None);
    assert_eq!(unrelated.stops.get(), 0);
}
#[test]
fn repeated_actions_and_stop_while_starting() {
    let (mut service, child, now) = starting();
    service.start(now, |_| panic!("duplicate start"));
    service.stop(now);
    service.stop(now);
    service.start(now, |_| panic!("restarted before exit"));
    assert_eq!(child.stops.get(), 1);
    child.ready.set(true);
    service.poll(now);
    assert_eq!(service.status, Status::Stopping);
    child.exit.set(Some(0));
    service.poll(now);
    assert_eq!(service.status, Status::Stopped);
    service.start(now, |_| Ok(Rc::default()));
    assert_eq!(service.status, Status::Starting);
}
#[test]
fn startup_errors_return_only_fixed_diagnostics() {
    for (code, expected) in [
        (protocol::BUNDLE_ERROR, "bundle missing or invalid"),
        (protocol::PORT_ERROR, "Port 5173"),
        (protocol::CONSOLE_ERROR, "interactive"),
        (u32::MAX, "unexpectedly"),
    ] {
        let (mut service, child, now) = starting();
        child.exit.set(Some(code));
        service.poll(now);
        assert_eq!(service.status, Status::Error);
        assert!(service.message.contains(expected));
        assert!(!service.owns_child());
    }
}
#[test]
fn crash_after_ready_revokes_open_immediately() {
    let (mut service, child, now) = starting();
    child.ready.set(true);
    assert!(service.open_url(now).is_some());
    child.exit.set(Some(101));
    assert_eq!(service.open_url(now), None);
    assert_eq!(service.status, Status::Error);
}
#[test]
fn timeout_retains_process_ownership_until_exit_observed() {
    for stop in [false, true] {
        let (mut service, child, now) = starting();
        if stop {
            service.stop(now)
        }
        service.poll(now + START_LIMIT);
        assert_eq!(service.status, Status::Error);
        assert!(child.closed.get() && service.owns_child());
        service.start(now, |_| panic!("lost ownership"));
        assert!(!service.select_mode(HostMode::ExperimentalExecution));
        child.exit.set(Some(0));
        service.poll(now);
        assert!(!service.owns_child());
        assert_eq!(service.status, Status::Error);
        assert!(service.select_mode(HostMode::ExperimentalExecution));
    }
}
#[test]
fn mutually_exclusive_modes_default_to_diagnostic_and_require_clean_stop_to_switch() {
    let mut service: Service<Rc<Evidence>> = Service::new();
    let now = Instant::now();
    assert_eq!(service.selected_mode, HostMode::Diagnostic);
    assert_eq!(
        HostMode::Diagnostic.executable(),
        "notebook-local-agent.exe"
    );
    assert_eq!(
        HostMode::ExperimentalExecution.executable(),
        "sigmath-python-host.exe"
    );

    let diag = Rc::new(Evidence::default());
    let mut launched = Vec::new();
    service.start(now, |mode| {
        launched.push(mode);
        Ok(diag.clone())
    });
    assert_eq!(launched, vec![HostMode::Diagnostic]);
    assert_eq!(service.active_mode, Some(HostMode::Diagnostic));
    // Cannot switch mode while starting or running.
    assert!(!service.select_mode(HostMode::ExperimentalExecution));
    diag.ready.set(true);
    service.poll(now);
    assert_eq!(service.status, Status::Running);
    assert!(!service.select_mode(HostMode::ExperimentalExecution));

    // Must complete stop/exit before switching.
    service.stop(now);
    assert_eq!(service.status, Status::Stopping);
    assert!(!service.select_mode(HostMode::ExperimentalExecution));
    diag.exit.set(Some(0));
    service.poll(now);
    assert_eq!(service.status, Status::Stopped);
    assert_eq!(service.active_mode, None);

    // Now switching to ExperimentalExecution succeeds and launches the opt-in binary.
    assert!(service.select_mode(HostMode::ExperimentalExecution));
    assert_eq!(service.selected_mode, HostMode::ExperimentalExecution);
    let exec = Rc::new(Evidence::default());
    service.start(now, |mode| {
        launched.push(mode);
        Ok(exec.clone())
    });
    assert_eq!(
        launched,
        vec![HostMode::Diagnostic, HostMode::ExperimentalExecution]
    );
    assert_eq!(service.active_mode, Some(HostMode::ExperimentalExecution));
    exec.ready.set(true);
    service.poll(now);
    assert_eq!(service.status, Status::Running);
    assert_eq!(service.open_url(now), Some("http://127.0.0.1:5173"));
    assert!(service.message.contains("Experimental execution"));

    // Switching back requires clean stop again.
    assert!(!service.select_mode(HostMode::Diagnostic));
    service.stop(now);
    exec.exit.set(Some(0));
    service.poll(now);
    assert_eq!(service.status, Status::Stopped);
    assert!(service.select_mode(HostMode::Diagnostic));
    assert_eq!(service.selected_mode, HostMode::Diagnostic);
}
