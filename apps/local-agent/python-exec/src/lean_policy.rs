//! Lean-only policy adapter. The Windows implementation performs exactly the same
//! job assignment, limit readback, pipe draining and process-object settlement.
use super::{LaunchSpec, Limits, OUTPUT_LIMIT, Outcome, Reason, Run, Scenario, State, Supervisor};
use std::{
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
// This second instantiation supplies the private Lean-only policy type. The pinned
// original resolves its policy through super::MemoryPolicy at compile time.
#[allow(dead_code, clippy::duplicate_mod)]
#[path = "../../src/subprocess/windows.rs"]
mod windows;
pub(crate) const MIB: usize = 512;
pub(crate) const WALL: u64 = 10;
pub(crate) const CPU: i64 = 5;
#[derive(Clone, Copy)]
struct MemoryPolicy;
impl MemoryPolicy {
    fn bytes(self, s: Scenario) -> Option<usize> {
        matches!(s, Scenario::Lean(_)).then_some(MIB * 1024 * 1024)
    }
}
impl Supervisor {
    // Used only with a fresh, per-reservation supervisor. Retain the owner/join
    // handle in its ordinary shutdown list, including on early return.
    pub(crate) fn start_reviewed_lean(
        &mut self,
        unit: crate::manual::ReservedUnit,
    ) -> Result<Run, &'static str> {
        if self.closed || !self.tasks.is_empty() {
            return Err("supervisor unavailable");
        }
        let state = Arc::new(Mutex::new(State::default()));
        let shared = state.clone();
        let task = thread::Builder::new()
            .name("lean-supervisor".into())
            .spawn(move || {
                // Also serialize with the original backend's inheritance window.
                // Global admission already permits only one active host request.
                let _creation_guard = super::diagnostics::process_creation_guard();
                let mut outcome = windows::execute(
                    Scenario::Lean(unit),
                    MemoryPolicy,
                    Duration::from_secs(WALL),
                    CPU * 10_000_000,
                    &shared,
                );
                let mut s = shared.lock().unwrap();
                if s.cancel && outcome.reason == Reason::Exited {
                    outcome.reason = Reason::Cancelled
                }
                s.outcome = Some(outcome);
            })
            .map_err(|_| "supervisor unavailable")?;
        self.tasks.push((state.clone(), task));
        Ok(Run { state })
    }
}
