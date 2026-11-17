#[cfg(feature = "mathlib-proof-spike")]
pub(crate) mod timing;
// Opt-in trusted-worker experiment. No HTTP consumer or arbitrary executable API.
#[cfg(feature = "mathlib-memory-probe")]
mod approval;
#[cfg(windows)]
mod windows;
/// Windows-only observers for diagnostic tests, never part of the portable contract.
#[cfg(windows)]
pub mod diagnostics {
    pub use super::windows::{ProcessWatch, enclosing_job, process_creation_guard};
}
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
pub const OUTPUT_LIMIT: usize = 65536;
/// Closed internal policies, never a caller-supplied resource configuration.
#[derive(Clone, Copy)]
pub(crate) enum MemoryPolicy {
    Normal,
    #[cfg(feature = "mathlib-memory-probe")]
    MathlibProbe512,
    #[cfg(feature = "mathlib-memory-probe")]
    MathlibProbe5120,
}
impl MemoryPolicy {
    fn bytes(self, _scenario: Scenario) -> Option<usize> {
        match self {
            Self::Normal => Some(128 * 1024 * 1024),
            #[cfg(feature = "mathlib-memory-probe")]
            Self::MathlibProbe512 if _scenario.is_mathlib() => Some(512 * 1024 * 1024),
            #[cfg(feature = "mathlib-memory-probe")]
            Self::MathlibProbe512 => None,
            #[cfg(feature = "mathlib-memory-probe")]
            Self::MathlibProbe5120 if _scenario.is_mathlib() => Some(5_368_709_120),
            #[cfg(feature = "mathlib-memory-probe")]
            Self::MathlibProbe5120 => None,
        }
    }
}
#[derive(Clone, Copy)]
pub(crate) enum WallPolicy {
    Normal,
    #[cfg(feature = "mathlib-memory-probe")]
    MathlibProbe60,
}
impl WallPolicy {
    fn deadline(self, scenario: Scenario, _memory: MemoryPolicy) -> Option<Duration> {
        match self {
            // Preserve the existing fixed Rust CPU-limit diagnostic's tolerance.
            Self::Normal => Some(Duration::from_secs(if matches!(scenario, Scenario::Cpu) {
                15
            } else {
                5
            })),
            #[cfg(feature = "mathlib-memory-probe")]
            Self::MathlibProbe60
                if scenario.is_mathlib() && matches!(_memory, MemoryPolicy::MathlibProbe5120) =>
            {
                Some(Duration::from_secs(60))
            }
            #[cfg(feature = "mathlib-memory-probe")]
            Self::MathlibProbe60 => None,
        }
    }
}
enum CpuPolicy {
    Normal,
    #[cfg(feature = "mathlib-memory-probe")]
    Approved(approval::Permit),
}
impl CpuPolicy {
    fn ticks(&self, _scenario: Scenario, _memory: MemoryPolicy, _wall: WallPolicy) -> Option<i64> {
        match self {
            Self::Normal => Some(20_000_000),
            #[cfg(feature = "mathlib-memory-probe")]
            Self::Approved(permit)
                if permit.matches(_scenario)
                    && matches!(_memory, MemoryPolicy::MathlibProbe5120)
                    && matches!(_wall, WallPolicy::MathlibProbe60) =>
            {
                Some(300_000_000)
            }
            #[cfg(feature = "mathlib-memory-probe")]
            Self::Approved(_) => None,
        }
    }
}
pub(crate) struct LaunchSpec {
    pub lean_path: Option<std::ffi::OsString>,
    pub executable: std::path::PathBuf,
    pub cwd: std::path::PathBuf,
    pub arguments: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Limits {
    pub processes: u32,
    /// Aggregate committed virtual memory, not resident memory.
    pub memory: usize,
    /// Aggregate user CPU time in 100 ns units, not CPU percentage.
    pub cpu_ticks: i64,
    pub kill_on_close: bool,
}

#[derive(Clone, Copy, Debug)]
pub enum Scenario {
    #[cfg(feature = "runtime-ipc-spike")]
    #[doc(hidden)]
    Ipc,
    #[cfg(feature = "mathlib-spike")]
    MathlibImport,
    #[cfg(feature = "mathlib-proof-spike")]
    MathlibProof,
    #[cfg(feature = "lean-spike")]
    Lean(crate::lean_spike::Fixture),
    #[cfg(feature = "python-spike")]
    Python(crate::python_spike::Fixture),
    Emit,
    Fail,
    Cooperative,
    Stubborn,
    Flood,
    Tree,
    RootExit,
    Memory,
    ProcessLimit,
    Cpu,
    Inheritance,
    RejectLimits,
    HoldSuspended,
    UnconfirmedCleanup,
}
impl Scenario {
    #[cfg(feature = "mathlib-memory-probe")]
    fn is_mathlib(self) -> bool {
        match self {
            #[cfg(feature = "mathlib-spike")]
            Self::MathlibImport => true,
            #[cfg(feature = "mathlib-proof-spike")]
            Self::MathlibProof => true,
            _ => false,
        }
    }
    pub(crate) fn argument(self) -> &'static str {
        match self {
            #[cfg(feature = "runtime-ipc-spike")]
            Self::Ipc => "ipc-private",
            #[cfg(feature = "mathlib-spike")]
            Self::MathlibImport => "mathlib-import",
            #[cfg(feature = "mathlib-proof-spike")]
            Self::MathlibProof => "mathlib-proof",
            #[cfg(feature = "lean-spike")]
            Self::Lean(_) => "lean",
            #[cfg(feature = "python-spike")]
            Self::Python(fixture) => fixture.argument(),
            Self::Emit => "emit",
            Self::Fail => "fail",
            Self::Cooperative => "cooperative",
            Self::Stubborn => "stubborn",
            Self::Flood => "flood",
            Self::Tree => "tree",
            Self::RootExit => "root-exit",
            Self::Memory => "memory",
            Self::ProcessLimit => "process-limit",
            Self::Cpu => "cpu",
            Self::Inheritance => "inheritance",
            Self::RejectLimits | Self::HoldSuspended => "emit",
            Self::UnconfirmedCleanup => "stubborn",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Exited,
    Cancelled,
    TimedOut,
    OutputLimit,
    SpawnFailed,
    IoFailed,
    CleanupFailed,
}
#[derive(Clone, Debug)]
pub struct Outcome {
    pub reason: Reason,
    pub exit_code: Option<u32>,
    pub cleanup_confirmed: bool,
    pub pipes_closed: bool,
    /// Sanitized OS error number for setup failures; no paths or environment data.
    pub setup_error: Option<i32>,
    pub user_cpu_ticks: Option<i64>,
    /// Windows Job Object peak committed memory, queried after termination.
    pub peak_job_memory: Option<usize>,
    pub limits: Option<Limits>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}
#[derive(Default)]
pub(crate) struct State {
    #[cfg(feature = "runtime-ipc-spike")]
    pub(crate) ipc: Option<crate::runtime_coordinator::native::Session>,
    pub process_id: Option<u32>,
    pub cancel: bool,
    pub close_input: bool,
    pub outcome: Option<Outcome>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}
pub struct Run {
    state: Arc<Mutex<State>>,
}
impl Run {
    #[cfg(feature = "runtime-ipc-spike")]
    pub(crate) fn ipc_running(&self) -> bool {
        self.state
            .lock()
            .unwrap()
            .ipc
            .as_ref()
            .is_some_and(|s| s.running())
    }
    #[cfg(feature = "runtime-ipc-spike")]
    pub(crate) fn ipc_report(&self) -> Option<(String, Vec<u8>)> {
        let s = self.state.lock().unwrap();
        let ipc = s.ipc.as_ref()?;
        Some((ipc.final_status.clone()?, ipc.control_evidence.clone()))
    }
    /// Creation-time job assignment and ResumeThread succeeded. This is process
    /// readiness only, not a runtime/proof handshake or proof-success evidence.
    pub fn process_id(&self) -> Option<u32> {
        self.state.lock().unwrap().process_id
    }
    /// Diagnostic EOF handshake, independent of cancellation; sends no user bytes.
    pub fn finish_input(&self) {
        self.state.lock().unwrap().close_input = true;
    }
    pub fn cancel(&self) -> bool {
        let mut s = self.state.lock().unwrap();
        if s.outcome.is_some() {
            return false;
        }
        #[cfg(feature = "runtime-ipc-spike")]
        if let Some(ipc) = s.ipc.as_mut() {
            ipc.cancel();
        }
        s.cancel = true;
        true
    }
    pub fn output(&self) -> Vec<u8> {
        self.state.lock().unwrap().stdout.clone()
    }
    pub fn wait(&self, deadline: Duration) -> Option<Outcome> {
        let start = Instant::now();
        loop {
            if let Some(r) = self.state.lock().unwrap().outcome.clone() {
                return Some(r);
            }
            if start.elapsed() >= deadline {
                return None;
            }
            thread::sleep(Duration::from_millis(5));
        }
    }
}
impl Drop for Run {
    fn drop(&mut self) {
        self.cancel();
    }
}
#[derive(Default)]
pub struct Supervisor {
    closed: bool,
    active: Arc<AtomicUsize>,
    poisoned: Arc<std::sync::atomic::AtomicBool>,
    tasks: Vec<(Arc<Mutex<State>>, thread::JoinHandle<()>)>,
}
impl Supervisor {
    pub fn start(&mut self, scenario: Scenario) -> Result<Run, &'static str> {
        self.start_internal(
            scenario,
            MemoryPolicy::Normal,
            WallPolicy::Normal,
            CpuPolicy::Normal,
        )
    }
    #[cfg(feature = "mathlib-memory-probe")]
    pub(crate) fn start_mathlib_memory_probe(&mut self) -> Result<Run, &'static str> {
        self.start_internal(
            Scenario::MathlibImport,
            MemoryPolicy::MathlibProbe512,
            WallPolicy::Normal,
            CpuPolicy::Normal,
        )
    }
    #[cfg(feature = "mathlib-memory-probe")]
    pub(crate) fn start_mathlib_large_memory_probe(&mut self) -> Result<Run, &'static str> {
        self.start_internal(
            Scenario::MathlibImport,
            MemoryPolicy::MathlibProbe5120,
            WallPolicy::Normal,
            CpuPolicy::Normal,
        )
    }
    #[cfg(feature = "mathlib-memory-probe")]
    pub(crate) fn start_mathlib_wall_probe(&mut self) -> Result<Run, &'static str> {
        self.start_internal(
            Scenario::MathlibImport,
            MemoryPolicy::MathlibProbe5120,
            WallPolicy::MathlibProbe60,
            CpuPolicy::Normal,
        )
    }
    #[cfg(feature = "mathlib-memory-probe")]
    pub(crate) fn start_mathlib_cpu_probe(&mut self) -> Result<Run, &'static str> {
        let permit = approval::consume().map_err(|_| "approval absent, mismatched or consumed")?;
        self.start_internal(
            Scenario::MathlibImport,
            MemoryPolicy::MathlibProbe5120,
            WallPolicy::MathlibProbe60,
            CpuPolicy::Approved(permit),
        )
    }
    #[cfg(feature = "mathlib-proof-spike")]
    pub(crate) fn start_mathlib_proof(&mut self) -> Result<Run, &'static str> {
        let permit = approval::consume_proof()
            .map_err(|_| "proof approval absent, mismatched or consumed")?;
        self.start_internal(
            Scenario::MathlibProof,
            MemoryPolicy::MathlibProbe5120,
            WallPolicy::MathlibProbe60,
            CpuPolicy::Approved(permit),
        )
    }
    fn start_internal(
        &mut self,
        scenario: Scenario,
        memory: MemoryPolicy,
        wall: WallPolicy,
        cpu: CpuPolicy,
    ) -> Result<Run, &'static str> {
        #[cfg(feature = "runtime-ipc-spike")]
        if matches!(scenario, Scenario::Ipc) {
            return Err("IPC requires private reviewed permit");
        }
        self.start_prepared(
            scenario,
            memory,
            wall,
            cpu,
            #[cfg(feature = "runtime-ipc-spike")]
            None,
        )
    }
    #[cfg(feature = "runtime-ipc-spike")]
    pub(crate) fn start_ipc(
        &mut self,
        session: crate::runtime_coordinator::native::Session,
    ) -> Result<Run, &'static str> {
        if self.active.load(Ordering::SeqCst) != 0 {
            return Err("IPC single active owner");
        }
        self.start_prepared(
            Scenario::Ipc,
            MemoryPolicy::Normal,
            WallPolicy::Normal,
            CpuPolicy::Normal,
            Some(session),
        )
    }
    fn start_prepared(
        &mut self,
        scenario: Scenario,
        memory: MemoryPolicy,
        wall: WallPolicy,
        cpu: CpuPolicy,
        #[cfg(feature = "runtime-ipc-spike")] ipc: Option<
            crate::runtime_coordinator::native::Session,
        >,
    ) -> Result<Run, &'static str> {
        #[cfg(feature = "mathlib-proof-spike")]
        if matches!(scenario, Scenario::MathlibProof)
            && !matches!(&cpu, CpuPolicy::Approved(p) if p.matches(scenario))
        {
            return Err("proof requires its own approval");
        }
        let cpu_ticks = cpu
            .ticks(scenario, memory, wall)
            .ok_or("invalid CPU policy")?;
        let deadline = wall
            .deadline(scenario, memory)
            .ok_or("invalid diagnostic wall policy")?;
        let mut pending = Vec::new();
        for (state, task) in self.tasks.drain(..) {
            if task.is_finished() {
                if task.join().is_err() {
                    self.poisoned.store(true, Ordering::SeqCst);
                }
            } else {
                pending.push((state, task));
            }
        }
        self.tasks = pending;
        if self.closed {
            return Err("supervisor closed");
        }
        if self.poisoned.load(Ordering::SeqCst) {
            return Err("cleanup unconfirmed");
        }
        if self.active.load(Ordering::SeqCst) >= 2 {
            return Err("busy");
        }
        self.active.fetch_add(1, Ordering::SeqCst);
        let state = Arc::new(Mutex::new(State::default()));
        #[cfg(feature = "runtime-ipc-spike")]
        {
            state.lock().unwrap().ipc = ipc;
        }
        let shared = state.clone();
        let active = self.active.clone();
        let poisoned = self.poisoned.clone();
        let task = thread::Builder::new()
            .name("diagnostic-supervisor".into())
            .spawn(move || {
                let outcome = windows::execute(scenario, memory, deadline, cpu_ticks, &shared);
                if !outcome.cleanup_confirmed {
                    poisoned.store(true, Ordering::SeqCst);
                }
                let mut s = shared.lock().unwrap();
                let mut outcome = outcome;
                if s.cancel && outcome.reason == Reason::Exited {
                    outcome.reason = Reason::Cancelled;
                }
                #[cfg(feature = "runtime-ipc-spike")]
                if let Some(ipc) = s.ipc.as_mut() {
                    ipc.finish(&outcome);
                }
                s.outcome = Some(outcome);
                active.fetch_sub(1, Ordering::SeqCst);
            })
            .map_err(|_| {
                self.active.fetch_sub(1, Ordering::SeqCst);
                "supervision thread unavailable"
            })?;
        self.tasks.push((state.clone(), task));
        Ok(Run { state })
    }
    pub fn shutdown(&mut self) -> bool {
        self.closed = true;
        for (s, _) in &self.tasks {
            let mut s = s.lock().unwrap();
            if s.outcome.is_none() {
                #[cfg(feature = "runtime-ipc-spike")]
                if let Some(ipc) = s.ipc.as_mut() {
                    ipc.shutdown();
                }
                s.cancel = true;
            }
        }
        for (_, t) in self.tasks.drain(..) {
            if t.join().is_err() {
                self.poisoned.store(true, Ordering::SeqCst);
            }
        }
        !self.poisoned.load(Ordering::SeqCst)
    }
}
impl Drop for Supervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(all(test, feature = "mathlib-memory-probe"))]
mod memory_policy_tests {
    use super::*;
    #[test]
    fn wall_policy_is_restricted_and_preserves_existing_deadlines() {
        for scenario in [
            Scenario::Emit,
            Scenario::Lean(crate::lean_spike::Fixture::Hold),
            Scenario::MathlibImport,
        ] {
            assert_eq!(
                WallPolicy::Normal.deadline(scenario, MemoryPolicy::Normal),
                Some(Duration::from_secs(5))
            );
            assert_eq!(
                WallPolicy::MathlibProbe60.deadline(scenario, MemoryPolicy::Normal),
                None
            );
        }
        for scenario in [
            Scenario::Emit,
            Scenario::Lean(crate::lean_spike::Fixture::Hold),
        ] {
            assert_eq!(
                WallPolicy::MathlibProbe60.deadline(scenario, MemoryPolicy::MathlibProbe5120),
                None
            );
        }
        #[cfg(feature = "python-spike")]
        {
            let python = Scenario::Python(crate::python_spike::Fixture::Math);
            assert_eq!(
                WallPolicy::Normal.deadline(python, MemoryPolicy::Normal),
                Some(Duration::from_secs(5))
            );
            assert_eq!(
                WallPolicy::MathlibProbe60.deadline(python, MemoryPolicy::MathlibProbe5120),
                None
            );
        }
        assert_eq!(
            WallPolicy::Normal.deadline(Scenario::Cpu, MemoryPolicy::Normal),
            Some(Duration::from_secs(15))
        );
        for memory in [
            MemoryPolicy::MathlibProbe512,
            MemoryPolicy::MathlibProbe5120,
        ] {
            assert_eq!(
                WallPolicy::Normal.deadline(Scenario::MathlibImport, memory),
                Some(Duration::from_secs(5))
            );
        }
        assert_eq!(
            WallPolicy::MathlibProbe60
                .deadline(Scenario::MathlibImport, MemoryPolicy::MathlibProbe512),
            None
        );
        assert_eq!(
            WallPolicy::MathlibProbe60
                .deadline(Scenario::MathlibImport, MemoryPolicy::MathlibProbe5120),
            Some(Duration::from_secs(60))
        );
    }
    #[test]
    fn probe_is_fixed_and_cannot_change_other_workers_or_normal_import() {
        for scenario in [
            Scenario::Emit,
            Scenario::Memory,
            Scenario::Lean(crate::lean_spike::Fixture::Memory),
        ] {
            assert_eq!(
                MemoryPolicy::Normal.bytes(scenario),
                Some(128 * 1024 * 1024)
            );
            assert_eq!(MemoryPolicy::MathlibProbe512.bytes(scenario), None);
            assert_eq!(MemoryPolicy::MathlibProbe5120.bytes(scenario), None);
        }
        #[cfg(feature = "python-spike")]
        assert_eq!(
            MemoryPolicy::MathlibProbe512
                .bytes(Scenario::Python(crate::python_spike::Fixture::Math)),
            None
        );
        #[cfg(feature = "python-spike")]
        assert_eq!(
            MemoryPolicy::MathlibProbe5120
                .bytes(Scenario::Python(crate::python_spike::Fixture::Math)),
            None
        );
        assert_eq!(
            MemoryPolicy::Normal.bytes(Scenario::MathlibImport),
            Some(128 * 1024 * 1024)
        );
        assert_eq!(
            MemoryPolicy::MathlibProbe512.bytes(Scenario::MathlibImport),
            Some(512 * 1024 * 1024)
        );
        assert_eq!(
            MemoryPolicy::MathlibProbe5120.bytes(Scenario::MathlibImport),
            Some(5_368_709_120)
        );
    }
}

// Read-only fixed-proof observations; never returns a Permit or takes a Supervisor.
#[cfg(all(windows, feature = "mathlib-proof-spike"))]
pub(crate) fn proof_preflight_capacity() -> std::io::Result<(u64, u64, bool)> {
    let (physical, commit) = windows::probe_capacity()?;
    Ok((
        physical,
        commit,
        windows::sufficient_probe_capacity(physical, commit),
    ))
}
#[cfg(feature = "mathlib-proof-spike")]
pub(crate) fn inspect_proof_approval() -> std::io::Result<()> {
    approval::inspect_proof()
}
