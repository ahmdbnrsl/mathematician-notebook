use crate::{
    execution_admission::{
        Context, Intent, Language, Trigger,
        binding::{Notebook, Source, VerifiedAdmission},
    },
    python_spike::{self as adapter, hex},
    review::Window,
    sha256,
    subprocess::{Reason, Scenario, Supervisor},
};
use serde_json::{Value, json};
use std::{
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::null_mut,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Security::{GetLengthSid, GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser},
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

// The shared supervisor carries a Copy scenario across its owned thread.
// Only the reviewed/reserved path below constructs this crate-private adapter.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ReservedUnit {
    name: [u8; 64],
    len: u8,
    digest: [u8; 32],
    pub(crate) staged: bool,
}
impl ReservedUnit {
    fn after_reservation(name: &str, digest: [u8; 32], staged: bool) -> Self {
        let mut buf = [0; 64];
        buf[..name.len()].copy_from_slice(name.as_bytes());
        Self {
            name: buf,
            len: name.len() as u8,
            digest,
            staged,
        }
    }
    pub(crate) fn name(&self) -> &str {
        std::str::from_utf8(&self.name[..self.len as usize]).expect("validated ASCII basename")
    }
    pub(crate) fn digest(self) -> [u8; 32] {
        self.digest
    }
    pub(crate) fn argument(self) -> &'static str {
        "reviewed-python-unit"
    }
}
fn nonce() -> Result<String, &'static str> {
    let mut n = [0u8; 16];
    getrandom::fill(&mut n).map_err(|_| "entropy_failed")?;
    Ok(hex(&n))
}
fn actor() -> Result<String, &'static str> {
    let mut handle = null_mut();
    let mut used = 0;
    // The OS fills a naturally aligned TokenUser buffer including the SID.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut handle) == 0 {
            return Err("actor_unavailable");
        }
        let token = OwnedHandle::from_raw_handle(handle);
        let mut data = [0usize; 128];
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            data.as_mut_ptr().cast(),
            size_of_val(&data) as u32,
            &mut used,
        ) == 0
        {
            return Err("actor_unavailable");
        }
        let sid = (*data.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let bytes = std::slice::from_raw_parts(sid.cast::<u8>(), GetLengthSid(sid) as usize);
        Ok(hex(&sha256::digest(bytes).map_err(|_| "actor_unavailable")?))
    }
}
const RUNTIME: &str = "cpython-3.13.18+20261026-windows-x86_64";
const POLICY: &str = "job-128mib-2cpu-5wall-3proc-64kstreams-v1";
fn snapshot<'a>(host: &'a str, owner: &'a str, cell: &'a [Source<'a>]) -> Notebook<'a> {
    Notebook {
        host,
        owner,
        notebook: "local-source-unit",
        cells: cell,
        edges: &[],
    }
}
fn text(bytes: Vec<u8>) -> Value {
    match String::from_utf8(bytes) {
        Ok(s) => json!({"encoding":"utf-8","data":s}),
        Err(e) => json!({"encoding":"hex","data":hex(e.as_bytes())}),
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    Python,
    Lean,
}
pub trait Control {
    fn live(&self) -> bool;
    // The host holds the session and lifecycle locks across the dispatch decision.
    fn dispatch(&self, start: &mut dyn FnMut()) -> bool;
}
pub fn execute(name: &str) -> Value {
    execute_inner(name, None, Engine::Python)
}
pub fn review_snapshot(
    stage: &crate::staging::Stage,
    host: &str,
    request: &str,
    expected: &str,
    control: &dyn Control,
    engine: Engine,
) -> Value {
    execute_inner(
        stage.name(),
        Some((host, request, expected, control)),
        engine,
    )
}
type Guard<'a> = Option<(&'a str, &'a str, &'a str, &'a dyn Control)>;
fn execute_inner(name: &str, guard: Guard<'_>, engine: Engine) -> Value {
    let start = Instant::now();
    let mut result = json!({
        "version": 1, "state": "rejected", "request_id": null, "host_instance": null,
        "actor_sid_sha256": null, "source_sha256": null, "review_sha256": null,
        "requested_runtime": RUNTIME, "validated_runtime": null, "policy": POLICY,
        "elapsed_ms": 0, "execution_elapsed_ms": null, "process_id": null,
        "exit_code": null, "setup_error": null, "effective_limits": null,
        "peak_job_bytes": null, "user_cpu_100ns": null,
        "cleanup_confirmed": null, "pipes_closed": null,
        "stdout": text(vec![]), "stderr": text(vec![])
    });
    if let Err(code) = run(name, &mut result, guard, engine) {
        result["state"] = json!(code);
    }
    result["elapsed_ms"] = json!(start.elapsed().as_millis() as u64);
    result
}
fn run(
    name: &str,
    result: &mut Value,
    guard: Guard<'_>,
    engine: Engine,
) -> Result<(), &'static str> {
    let (host, request) = match guard {
        Some((h, r, _, _)) => (h.to_owned(), r.to_owned()),
        None => (nonce()?, nonce()?),
    };
    let live = || guard.is_none_or(|(_, _, _, c)| c.live());
    let owner = actor()?;
    result["request_id"] = json!(request);
    result["host_instance"] = json!(host);
    result["actor_sid_sha256"] = json!(owner);
    let (initial, reviewed) =
        adapter::read_unit(name, guard.is_some()).map_err(|_| "invalid_source")?;
    drop(initial); // Allow edits during review. Acquire the deny-write/delete lock at final reservation.
    let digest = sha256::digest(&reviewed).map_err(|_| "hash_failed")?;
    if guard.is_some_and(|(_, _, expected, _)| expected != hex(&digest)) {
        return Err("source_changed");
    }
    result["source_sha256"] = json!(hex(&digest));
    let python_lock;
    let (label, language, runtime_name, build_pin, flags) = match engine {
        Engine::Lean => {
            crate::lean_spike::runtime().map_err(|_| "toolchain_unavailable")?;
            result["validated_runtime"] = json!({"implementation":"Lean","version":crate::lean_spike::VERSION,"build":crate::lean_spike::BUILD,"arch":crate::lean_spike::ARCH});
            (
                "Lean",
                Language::Lean,
                "leanprover/lean4:v4.35.0",
                crate::lean_spike::BUILD,
                crate::lean_spike::FLAGS,
            )
        }
        Engine::Python => {
            let runtime = adapter::runtime().map_err(|err| {
                if err.kind() == io::ErrorKind::NotFound {
                    "interpreter_missing"
                } else {
                    "interpreter_invalid"
                }
            })?;
            result["validated_runtime"] = json!({"implementation":"CPython","version":runtime.version,"build":runtime.build,"arch":"windows-x86_64"});
            python_lock = runtime;
            (
                "Python",
                Language::Python,
                RUNTIME,
                python_lock.archive_hash.as_str(),
                adapter::FLAGS,
            )
        }
    };
    let policy = if engine == Engine::Lean {
        "job-512mib-5cpu-10wall-3proc-64kstreams-v1"
    } else {
        POLICY
    };
    result["policy"] = json!(policy);
    result["requested_runtime"] = json!(runtime_name);
    let review_record = json!([
        "sigmath/manual-source/v1",
        label,
        host,
        owner,
        request,
        name,
        hex(&digest),
        runtime_name,
        build_pin,
        flags,
        policy
    ]);
    let review_sha =
        sha256::digest(review_record.to_string().as_bytes()).map_err(|_| "hash_failed")?;
    result["review_sha256"] = json!(hex(&review_sha));
    let cells = [Source {
        id: "unit",
        revision: 1,
        language: if engine == Engine::Lean {
            "lean"
        } else {
            "python"
        },
        bytes: &reviewed,
    }];
    let original = snapshot(&host, &owner, &cells);
    let binding = original.bind("unit").map_err(|_| "binding_failed")?;
    let intent = Intent {
        request: &request,
        host: &host,
        target: binding.cell(),
        trigger: Trigger::Manual,
        units: 1,
    };
    let mut ledger = VerifiedAdmission::new(&host).map_err(|_| "binding_failed")?;
    let title = format!("Sigmath {label} review — {request}");
    let limits = if engine == Engine::Lean {
        "512 MiB job, 5 s user CPU, 10 s wall"
    } else {
        "128 MiB job, 2 s user CPU, 5 s wall"
    };
    let display_name = if engine == Engine::Lean {
        "Cell.lean"
    } else {
        name
    };
    let metadata = format!(
        "{display_name}  |  {runtime_name}\r\nSHA-256 {}\r\nOwner-reviewed local source. Runs with your Windows file and network permissions.\r\n{limits}, 3 processes, 64 KiB per stream.",
        hex(&digest)
    );
    let mut ui = Window::new(&title, &metadata, &reviewed).map_err(|_| "review_unavailable")?;
    if !ui.confirm(live) {
        return Err(if live() { "not_approved" } else { "cancelled" });
    }
    let ctx = Context {
        host: &host,
        authenticated_owner: Some(&owner),
        reviewed_manual_intent: Some(intent),
        current: original,
        available: Some(language),
    };
    ledger
        .prepare(intent, &ctx)
        .map_err(|_| "admission_rejected")?;
    let (_lock, bytes) = adapter::read_unit(name, guard.is_some()).map_err(|_| "source_changed")?;
    let current = [Source {
        bytes: &bytes,
        ..cells[0]
    }];
    let final_ctx = Context {
        current: snapshot(&host, &owner, &current),
        ..ctx
    };
    ledger
        .reserve(&request, &final_ctx)
        .map_err(|_| "source_changed")?;
    if bytes != reviewed {
        return Err("source_changed");
    }
    let _lean_lock = if engine == Engine::Lean {
        Some(crate::lean_spike::source(name, &bytes).map_err(|_| "source_changed")?)
    } else {
        None
    };
    let approved = ReservedUnit::after_reservation(name, digest, guard.is_some());
    let mut supervisor = Supervisor::default();
    if ui.cancelled() {
        return Err("cancelled");
    }
    let dispatched = Instant::now();
    let mut started = None;
    let mut start = || {
        started = Some(match engine {
            Engine::Lean => supervisor.start_reviewed_lean(approved),
            Engine::Python => supervisor.start(Scenario::Python(approved)),
        });
    };
    if let Some((_, _, _, c)) = guard {
        if !c.dispatch(&mut start) {
            return Err("cancelled");
        }
    } else {
        start();
    }
    let run = started
        .ok_or("admission_rejected")?
        .map_err(|_| "admission_rejected")?;
    run.finish_input();
    let out = loop {
        if ui.cancelled() || !live() {
            run.cancel();
        }
        if let Some(out) = run.wait(Duration::from_millis(15)) {
            break out;
        }
    };
    result["execution_elapsed_ms"] = json!(dispatched.elapsed().as_millis() as u64);
    result["process_id"] = json!(run.process_id());
    let clean = supervisor.shutdown() && out.cleanup_confirmed;
    let cpu_limit_ticks = if engine == Engine::Lean {
        crate::subprocess::lean_policy::CPU * 10_000_000
    } else {
        20_000_000
    };
    let state = match out.reason {
        _ if !clean || !out.pipes_closed => "cleanup_unconfirmed",
        Reason::Exited
            if out.exit_code == Some(0xc000_0044) // STATUS_QUOTA_EXCEEDED
                && out.user_cpu_ticks.is_some_and(|t| t >= cpu_limit_ticks) =>
        {
            "cpu_limit"
        }
        Reason::Exited if out.exit_code == Some(0) => "completed",
        Reason::Exited if engine == Engine::Lean && out.exit_code == Some(1) => "lean_error",
        Reason::Exited if engine == Engine::Lean => "runtime_failed",
        Reason::Exited => "python_error",
        Reason::TimedOut => "timed_out",
        Reason::Cancelled => "cancelled",
        Reason::OutputLimit => "output_limit",
        Reason::SpawnFailed => "launch_failed",
        Reason::IoFailed => "io_failed",
        Reason::CleanupFailed => "cleanup_unconfirmed",
    };
    result["state"] = json!(state);
    result["exit_code"] = json!(out.exit_code);
    result["setup_error"] = json!(out.setup_error);
    result["cleanup_confirmed"] = json!(clean);
    result["pipes_closed"] = json!(out.pipes_closed);
    result["effective_limits"] = json!(out.limits.map(|l| json!({
        "job_memory_bytes": l.memory, "processes": l.processes,
        "user_cpu_100ns": l.cpu_ticks, "kill_on_close": l.kill_on_close
    })));
    result["peak_job_bytes"] = json!(out.peak_job_memory);
    result["user_cpu_100ns"] = json!(out.user_cpu_ticks);
    result["stdout"] = text(out.stdout);
    result["stderr"] = text(out.stderr);
    Ok(())
}
