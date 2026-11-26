use std::time::{Duration, Instant};

#[path = "../../src/manager_protocol.rs"]
pub mod protocol;

pub const URL: &str = "http://127.0.0.1:5173";
const START_LIMIT: Duration = Duration::from_secs(12);
const STOP_LIMIT: Duration = Duration::from_secs(5);

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum HostMode {
    Diagnostic,
    ExperimentalExecution,
}

impl HostMode {
    pub fn executable(self) -> &'static str {
        match self {
            Self::Diagnostic => "notebook-local-agent.exe",
            Self::ExperimentalExecution => "sigmath-python-host.exe",
        }
    }
}

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Status {
    Stopped,
    Starting,
    Running,
    Stopping,
    Error,
}

pub enum Observation {
    Starting,
    Ready,
    Exited(u32),
}

// The only implementation owns the child process handle from CreateProcessW.
// Poll and stop never perform process discovery or open a PID.
pub trait OwnedHost {
    fn observe(&self) -> Result<Observation, ()>;
    fn signal_stop(&self) -> Result<(), ()>;
    fn close_job(&mut self);
}

pub struct Service<H> {
    pub status: Status,
    pub selected_mode: HostMode,
    pub active_mode: Option<HostMode>,
    child: Option<H>,
    deadline: Option<Instant>,
    pub message: &'static str,
}

impl<H: OwnedHost> Service<H> {
    pub fn new() -> Self {
        Self {
            status: Status::Stopped,
            selected_mode: HostMode::Diagnostic,
            active_mode: None,
            child: None,
            deadline: None,
            message: "Ready to start the notebook host (Diagnostic only).",
        }
    }
    pub fn select_mode(&mut self, mode: HostMode) -> bool {
        if self.owns_child() {
            return false;
        }
        if self.selected_mode != mode {
            self.selected_mode = mode;
            self.message = match mode {
                HostMode::Diagnostic => "Selected Diagnostic only mode (execution disabled).",
                HostMode::ExperimentalExecution => {
                    "Selected Experimental execution mode (opt-in Python/Lean, per-run review)."
                }
            };
        }
        true
    }
    pub fn running(&mut self) -> Option<&mut H> {
        if self.status == Status::Running {
            self.child.as_mut()
        } else {
            None
        }
    }
    pub fn owns_child(&self) -> bool {
        self.child.is_some()
    }
    pub fn start(&mut self, now: Instant, spawn: impl FnOnce(HostMode) -> Result<H, &'static str>) {
        if self.owns_child() {
            return;
        }
        let mode = self.selected_mode;
        match spawn(mode) {
            Ok(child) => {
                self.child = Some(child);
                self.active_mode = Some(mode);
                self.status = Status::Starting;
                self.deadline = Some(now + START_LIMIT);
                self.message = match mode {
                    HostMode::Diagnostic => {
                        "Starting diagnostic host. Waiting for bundle validation and exclusive bind."
                    }
                    HostMode::ExperimentalExecution => {
                        "Starting experimental execution host. Waiting for bundle validation and exclusive bind."
                    }
                };
            }
            Err(reason) => {
                self.active_mode = None;
                self.error(reason);
            }
        }
    }
    fn error(&mut self, reason: &'static str) {
        self.status = Status::Error;
        self.deadline = None;
        self.message = reason;
    }
    fn force(&mut self, reason: &'static str) {
        if let Some(child) = &mut self.child {
            child.close_job();
        }
        self.error(reason);
    }
    pub fn stop(&mut self, now: Instant) {
        if !matches!(self.status, Status::Starting | Status::Running) {
            return;
        }
        let Some(child) = &self.child else { return };
        if child.signal_stop().is_err() {
            return self.force("Stop signal failed. Closing the owned service job.");
        }
        self.status = Status::Stopping;
        self.message = "Waiting for the owned host to drain and exit.";
        self.deadline = Some(now + STOP_LIMIT);
    }
    pub fn poll(&mut self, now: Instant) {
        let Some(child) = &self.child else { return };
        match child.observe() {
            Err(()) => {
                self.force("Process observation failed. Owned job closed; exit unconfirmed.")
            }
            Ok(Observation::Exited(code)) => {
                self.child = None;
                self.active_mode = None;
                self.deadline = None;
                if self.status == Status::Error {
                    return;
                }
                if code == 0 && matches!(self.status, Status::Stopping | Status::Running) {
                    self.status = Status::Stopped;
                    self.message = "Owned notebook host exited normally.";
                } else {
                    self.error(match code {
                        protocol::BUNDLE_ERROR => {
                            "Notebook bundle missing or invalid. Repackage notebook-web."
                        }
                        protocol::PORT_ERROR => {
                            "Port 5173 is occupied or unavailable for exclusive use."
                        }
                        protocol::CONSOLE_ERROR => "A real interactive host console is required.",
                        protocol::LOCK_BUSY_ERROR => {
                            "Cannot start host while runtime provisioning or application setup is in progress."
                        }
                        _ => "Host exited unexpectedly. Check its installation and restart.",
                    });
                }
            }
            Ok(_) if self.deadline.is_some_and(|deadline| now >= deadline) => {
                self.force(if self.status == Status::Starting {
                    "Startup timed out. Owned service job closed."
                } else {
                    "Graceful stop timed out. Owned service job closed."
                });
            }
            Ok(Observation::Ready) if self.status == Status::Starting => {
                self.status = Status::Running;
                self.deadline = None;
                self.message = match self.active_mode {
                    Some(HostMode::ExperimentalExecution) => {
                        "Experimental execution host verified notebook-web and bound 127.0.0.1:5173."
                    }
                    _ => "Diagnostic host verified notebook-web and bound 127.0.0.1:5173.",
                };
            }
            Ok(_) => {}
        }
    }
    pub fn open_url(&mut self, now: Instant) -> Option<&'static str> {
        self.poll(now);
        (self.status == Status::Running).then_some(URL)
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
