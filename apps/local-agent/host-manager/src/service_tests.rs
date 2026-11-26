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
        (
            protocol::LOCK_BUSY_ERROR,
            "runtime provisioning or application setup",
        ),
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
#[test]
fn runtime_overview_distinguishes_diagnostic_missing_unverified_and_junctions() {
    use crate::process::{RuntimePresence, inspect_runtime_overview};
    use std::{fs, process::Command};

    let root = std::env::temp_dir().join(format!("sigmath-mgr-overview-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();

    // Diagnostic mode always reports disabled regardless of files on disk.
    assert_eq!(
        inspect_runtime_overview(HostMode::Diagnostic, Some(&root)),
        (
            RuntimePresence::DisabledDiagnostic,
            RuntimePresence::DisabledDiagnostic,
            "Not configured",
        )
    );
    assert_eq!(
        RuntimePresence::DisabledDiagnostic.label(),
        "Disabled in diagnostic mode"
    );

    // Experimental mode with empty/missing LocalAppData reports NotFound independently.
    assert_eq!(
        inspect_runtime_overview(HostMode::ExperimentalExecution, None),
        (
            RuntimePresence::NotFound,
            RuntimePresence::NotFound,
            "Not configured",
        )
    );
    assert_eq!(
        inspect_runtime_overview(HostMode::ExperimentalExecution, Some(&root)),
        (
            RuntimePresence::NotFound,
            RuntimePresence::NotFound,
            "Not configured",
        )
    );

    // Independent Python presence: reports PresentUnverified (never claims host-verified!).
    let py_dir = root
        .join("Sigmath")
        .join("runtimes")
        .join("python")
        .join("cpython-3.13.18-windows-x86_64-none");
    fs::create_dir_all(&py_dir).unwrap();
    fs::write(py_dir.join("python.exe"), b"stub").unwrap();
    let (py, lean, mathlib) =
        inspect_runtime_overview(HostMode::ExperimentalExecution, Some(&root));
    assert_eq!(py, RuntimePresence::PresentUnverified);
    assert_eq!(lean, RuntimePresence::NotFound);
    assert_eq!(mathlib, "Not configured");
    assert_eq!(py.label(), "Present — validation pending");
    assert!(!py.label().to_ascii_lowercase().contains("verified"));

    // Independent Lean presence alongside Python.
    let lean_dir = root
        .join("Sigmath")
        .join("runtimes")
        .join("lean")
        .join("leanprover--lean4---v4.35.0")
        .join("bin");
    fs::create_dir_all(&lean_dir).unwrap();
    fs::write(lean_dir.join("lean.exe"), b"stub").unwrap();
    assert_eq!(
        inspect_runtime_overview(HostMode::ExperimentalExecution, Some(&root)),
        (
            RuntimePresence::PresentUnverified,
            RuntimePresence::PresentUnverified,
            "Not configured",
        )
    );

    // Diagnostic mode STILL reports disabled even when both executables exist.
    assert_eq!(
        inspect_runtime_overview(HostMode::Diagnostic, Some(&root)),
        (
            RuntimePresence::DisabledDiagnostic,
            RuntimePresence::DisabledDiagnostic,
            "Not configured",
        )
    );

    // Junctioned runtime directory must never be reported present.
    let decoy = root.join("decoy-lean");
    fs::create_dir_all(decoy.join("bin")).unwrap();
    fs::write(decoy.join("bin").join("lean.exe"), b"stub").unwrap();
    let tc_dir = root
        .join("Sigmath")
        .join("runtimes")
        .join("lean")
        .join("leanprover--lean4---v4.35.0");
    fs::remove_dir_all(&tc_dir).unwrap();
    let mk = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&tc_dir)
        .arg(&decoy)
        .output()
        .unwrap();
    assert!(mk.status.success(), "test junction creation failed");
    let (py_j, lean_j, _) = inspect_runtime_overview(HostMode::ExperimentalExecution, Some(&root));
    assert_eq!(py_j, RuntimePresence::PresentUnverified);
    assert_eq!(lean_j, RuntimePresence::NotFound);
    fs::remove_dir(&tc_dir).unwrap();
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn sibling_provisioner_resolution_accepts_plain_exe_and_rejects_missing_or_junction() {
    use crate::process::{PROVISIONER_EXE, resolve_sibling_provisioner};
    use std::{fs, process::Command};

    assert_eq!(PROVISIONER_EXE, "sigmath-runtime-provisioner.exe");
    let root = std::env::temp_dir().join(format!("sigmath-mgr-prov-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();

    // Missing executable -> Err
    assert!(resolve_sibling_provisioner(&root).is_err());

    // Plain sibling executable -> Ok
    let exe = root.join(PROVISIONER_EXE);
    fs::write(&exe, b"stub").unwrap();
    assert_eq!(resolve_sibling_provisioner(&root).unwrap(), exe);

    // Junctioned manager directory -> Err
    let link = std::env::temp_dir().join(format!("sigmath-mgr-prov-link-{}", std::process::id()));
    let _ = fs::remove_dir(&link);
    let mk = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&link)
        .arg(&root)
        .output()
        .unwrap();
    assert!(mk.status.success());
    assert!(resolve_sibling_provisioner(&link).is_err());
    fs::remove_dir(&link).unwrap();
    fs::remove_dir_all(&root).unwrap();
}
