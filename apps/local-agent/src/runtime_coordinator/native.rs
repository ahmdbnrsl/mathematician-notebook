//! Private bridge. No native launch is part of the unit tests in this module.
#[path = "n01_claim.rs"]
mod claim;
#[path = "fixture.rs"]
pub(crate) mod fixture;
#[path = "identity.rs"]
mod identity;
#[cfg(feature = "n01-observer")]
#[path = "../subprocess/n01_observer.rs"]
pub(crate) mod observer;
use super::*;
use crate::subprocess::{Outcome as NativeOutcome, Reason, Supervisor};
pub(crate) use fixture::Row;
use std::{
    io,
    time::{Duration, Instant},
};

pub(crate) struct Session {
    verified: Option<identity::Verified>,
    coordinator: Coordinator,
    owner: String,
    execution: String,
    outgoing: Option<Vec<u8>>,
    pub(crate) row: Row,
    pub(crate) control_evidence: Vec<u8>,
    pub(crate) raw_exit: Option<u32>,
    pub(crate) final_status: Option<String>,
    pub(crate) observed_limits: Option<crate::subprocess::Limits>,
    pub(crate) stop: bool,
    eof_incomplete: bool,
}
impl Session {
    fn from_parts(
        row: Row,
        digests: Digests,
        verified: Option<identity::Verified>,
    ) -> io::Result<Self> {
        let mut coordinator = Coordinator::new().map_err(|_| identity::refused())?;
        let owner = format!("{:032x}", coordinator.instance);
        let init = coordinator
            .admit(&owner, &format!("{:032x}", coordinator.instance), digests)
            .map_err(|_| identity::refused())?;
        let execution = init.execution_id.clone();
        Ok(Self {
            verified,
            coordinator,
            owner,
            execution,
            outgoing: Some(codec::encode(&init).map_err(|_| identity::refused())?),
            row,
            control_evidence: Vec::new(),
            raw_exit: None,
            final_status: None,
            observed_limits: None,
            stop: false,
            eof_incomplete: false,
        })
    }
    fn prepare(row: Row) -> io::Result<Self> {
        let verified = identity::prepare(row)?;
        Self::from_parts(
            row,
            Digests {
                environment_digest: verified.manifest_hash.clone(),
                worker_digest: verified.worker_hash.clone(),
            },
            Some(verified),
        )
    }
    pub(crate) fn launch(&self) -> io::Result<crate::subprocess::LaunchSpec> {
        let v = self.verified.as_ref().ok_or_else(identity::refused)?;
        v.recheck()?;
        Ok(crate::subprocess::LaunchSpec {
            lean_path: None,
            executable: v.executable.clone(),
            cwd: v.cwd.clone(),
            arguments: vec![self.row.mode().into()],
        })
    }
    pub(crate) fn take_outgoing(&mut self) -> Option<Vec<u8>> {
        self.outgoing.take()
    }
    pub(crate) fn receive_at(&mut self, bytes: &[u8], elapsed: Duration) {
        self.handshake_deadline(elapsed);
        if self.stop {
            let keep = (codec::TOTAL_LIMIT - self.control_evidence.len()).min(bytes.len());
            self.control_evidence.extend_from_slice(&bytes[..keep]);
            return;
        }
        self.receive(bytes);
    }
    pub(crate) fn receive(&mut self, bytes: &[u8]) {
        let keep = (codec::TOTAL_LIMIT - self.control_evidence.len()).min(bytes.len());
        self.control_evidence.extend_from_slice(&bytes[..keep]);
        let mut tail = bytes;
        while !tail.is_empty() {
            match self.coordinator.receive_control(tail) {
                Ok(used) if used > 0 => tail = &tail[used..],
                _ => {
                    self.stop = true;
                    return;
                }
            }
            if self.coordinator.state == State::Idle {
                if !tail.is_empty() {
                    // A response already buffered with ready predates host dispatch.
                    self.coordinator.protocol_failed();
                    self.stop = true;
                    return;
                }
                match self
                    .coordinator
                    .execute(&self.owner, &self.execution)
                    .and_then(|m| codec::encode(&m))
                {
                    Ok(bytes) if self.outgoing.is_none() => self.outgoing = Some(bytes),
                    _ => self.fail(Outcome::IoFailed),
                }
            }
        }
    }
    fn fail(&mut self, outcome: Outcome) {
        if let Some(a) = self
            .coordinator
            .active
            .as_mut()
            .filter(|a| a.terminal.is_none())
        {
            if a.pending.is_none() || a.pending == Some(Outcome::Success) {
                a.pending = Some(outcome);
            }
            self.coordinator.state = State::Stopping;
            self.stop = true;
        }
    }
    pub(crate) fn handshake_deadline(&mut self, elapsed: Duration) {
        if elapsed >= Duration::from_secs(2) && self.coordinator.state == State::Starting {
            self.fail(Outcome::TimedOut);
        }
    }
    pub(crate) fn cancel(&mut self) {
        if let Ok(Some(message)) =
            self.coordinator
                .cancel(&self.owner, &self.execution, CancelReason::User)
            && self.outgoing.is_none()
        {
            self.outgoing = codec::encode(&message).ok();
        }
        self.stop = true;
    }
    pub(crate) fn io_failed(&mut self) {
        self.fail(Outcome::IoFailed);
    }
    pub(crate) fn shutdown(&mut self) {
        if let Ok(Some(message)) = self.coordinator.shutdown()
            && self.outgoing.is_none()
        {
            self.outgoing = codec::encode(&message).ok();
        }
        self.stop = true;
    }
    pub(crate) fn eof(&mut self) {
        if matches!(
            self.coordinator.state,
            State::Starting | State::Idle | State::Running
        ) {
            self.eof_incomplete = true;
            self.stop = true;
        }
    }
    pub(crate) fn running(&self) -> bool {
        self.coordinator.state == State::Running
    }
    pub(crate) fn finish(&mut self, outcome: &NativeOutcome) {
        self.raw_exit = outcome.exit_code;
        if self.eof_incomplete && outcome.exit_code == Some(0) {
            self.coordinator.protocol_failed();
        }
        match outcome.reason {
            Reason::TimedOut => self.fail(Outcome::TimedOut),
            Reason::OutputLimit => self.fail(Outcome::OutputLimit),
            Reason::IoFailed => self.fail(Outcome::IoFailed),
            Reason::SpawnFailed => {
                self.fail(Outcome::StartupFailure);
            }
            Reason::Cancelled if !self.stop => {
                // Internal termination of protocol/timeout failures is not user cancellation.
                self.cancel();
            }
            _ => {}
        }
        // Preserve the raw Windows code separately; signed conversion preserves bits.
        let status = self.coordinator.exited(ExitEvidence {
            code: outcome
                .exit_code
                .map(|n| i32::from_ne_bytes(n.to_ne_bytes())),
            tree_gone: outcome.cleanup_confirmed,
            pipes_closed: outcome.pipes_closed,
        });
        self.final_status = Some(format!("{status:?}"));
    }
}

pub(crate) fn probe() -> io::Result<()> {
    let start = Instant::now();
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 2 {
        return Err(identity::refused());
    }
    let row = Row::parse(&args[1]).ok_or_else(identity::refused)?;
    // Artifact/source validation and durable one-use consumption precede all setup.
    let session = Session::prepare(row)?;
    if start.elapsed() >= Duration::from_secs(15) {
        return Err(io::Error::other(
            "preflight watchdog exceeded; consumed attempt not retried",
        ));
    }
    let _enclosing = if matches!(row.number(), 16 | 17) {
        Some(crate::subprocess::diagnostics::enclosing_job(
            row.number() == 17,
        )?)
    } else {
        None
    };
    let mut supervisor = Supervisor::default();
    let run = supervisor
        .start_ipc(session)
        .map_err(|_| identity::refused())?;
    let mut acted = false;
    let mut watches = Vec::new();
    loop {
        // Watchdog is diagnostic process lifetime protection, not a Job limit.
        if start.elapsed() > Duration::from_secs(15) {
            eprintln!("IPC diagnostic watchdog: cleanup unconfirmed");
            std::process::exit(70);
        }
        let output = run.output();
        let leaves: Vec<u32> = String::from_utf8_lossy(&output)
            .lines()
            .filter_map(|line| line.strip_prefix("leaf_ready ")?.parse().ok())
            .take(3)
            .collect();
        if !acted {
            match row.number() {
                8 | 18 if run.ipc_running() => {
                    run.cancel();
                    acted = true;
                }
                9 | 11 | 14 if leaves.len() == 2 => {
                    for pid in run.process_id().into_iter().chain(leaves) {
                        watches.push(crate::subprocess::diagnostics::ProcessWatch::open(pid)?);
                        println!("ready {pid}");
                    }
                    use std::io::Write;
                    io::stdout().flush()?;
                    if row.number() == 9 {
                        run.cancel();
                    } else if row.number() == 11 {
                        run.finish_input();
                    }
                    acted = true;
                }
                _ => {}
            }
        }
        if let Some(outcome) = run.wait(Duration::from_millis(5)) {
            let status = run.ipc_report();
            println!(
                "{}",
                serde_json::json!({"row":row.id(),"outcome":format!("{:?}",outcome.reason),"exit":outcome.exit_code,"cleanup_confirmed":outcome.cleanup_confirmed,"pipes_closed":outcome.pipes_closed,"user_cpu_ticks":outcome.user_cpu_ticks,"peak_job_memory":outcome.peak_job_memory,"elapsed_ms":start.elapsed().as_millis(),"status":status,"stdout":outcome.stdout,"stderr":outcome.stderr,"setup_error":outcome.setup_error,"limits":outcome.limits.map(|l|serde_json::json!({"memory":l.memory,"cpu_ticks":l.cpu_ticks,"processes":l.processes,"kill_on_close":l.kill_on_close}))})
            );
            let clean = supervisor.shutdown() && watches.iter().all(|p| p.exited());
            if !clean || !outcome.cleanup_confirmed {
                return Err(io::Error::other("IPC cleanup unconfirmed; no retry"));
            }
            let (status, control) = status.ok_or_else(identity::refused)?;
            if !expected(row, outcome.reason, outcome.exit_code, &status) {
                return Err(io::Error::other("fixed row outcome mismatch"));
            }
            if matches!(row.number(), 1 | 16) {
                let size = control
                    .get(..4)
                    .and_then(|b| <[u8; 4]>::try_from(b).ok())
                    .map(u32::from_be_bytes)
                    .ok_or_else(identity::refused)? as usize;
                let expected = control.get(4 + size..).ok_or_else(identity::refused)?;
                if outcome.stdout != expected || outcome.stderr != expected {
                    return Err(io::Error::other(
                        "stdout/control separation evidence mismatch",
                    ));
                }
            }
            return Ok(());
        }
    }
}
fn expected(row: Row, reason: Reason, exit: Option<u32>, status: &str) -> bool {
    match row.number() {
        1 | 11 | 16 => status == "Ok(Success)" && exit == Some(0) && reason == Reason::Exited,
        2 => status == "Ok(WorkerFailure)" && exit == Some(7),
        3 | 4 => status == "Ok(TimedOut)",
        5..=7 | 13 => status == "Ok(ProtocolFailure)",
        8 | 9 => status == "Ok(Cancelled)",
        10 => status == "Ok(Crashed)" && exit == Some(17),
        12 => status == "Ok(OutputLimit)" && reason == Reason::OutputLimit,
        17 | 19 => {
            status == "Ok(StartupFailure)" && reason == Reason::SpawnFailed && exit.is_none()
        }
        // These require external observation or deliberately uncertain cleanup.
        14 | 15 | 18 => false,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn expired_ready_and_result_before_dispatch_never_emit_execute() {
        for expired in [true, false] {
            let mut s = synthetic();
            s.take_outgoing();
            let messages = messages(&s);
            let mut bytes = codec::encode(&messages[0]).unwrap();
            if !expired {
                bytes.extend(codec::encode(&messages[1]).unwrap());
            }
            s.receive_at(&bytes, Duration::from_secs(if expired { 2 } else { 0 }));
            assert!(s.stop && s.take_outgoing().is_none());
            s.finish(&native(Reason::Cancelled, Some(1), true));
            assert_eq!(
                s.final_status.as_deref(),
                Some(if expired {
                    "Ok(TimedOut)"
                } else {
                    "Ok(ProtocolFailure)"
                })
            );
        }
    }
    #[test]
    fn public_dispatch_and_unverified_session_cannot_launch() {
        let mut supervisor = Supervisor::default();
        assert!(supervisor.start(crate::subprocess::Scenario::Ipc).is_err());
        assert!(synthetic().launch().is_err());
        assert!(supervisor.shutdown());
    }
    #[test]
    fn eof_crash_shutdown_and_row_acceptance_are_distinct() {
        let mut s = synthetic();
        s.eof();
        s.finish(&native(Reason::Cancelled, Some(17), true));
        assert_eq!(s.final_status.as_deref(), Some("Ok(Crashed)"));
        let mut s = synthetic();
        s.eof();
        s.finish(&native(Reason::Exited, Some(0), true));
        assert_eq!(s.final_status.as_deref(), Some("Ok(ProtocolFailure)"));
        let mut s = synthetic();
        s.take_outgoing();
        s.shutdown();
        assert!(s.coordinator.closed);
        s.finish(&native(Reason::Cancelled, Some(1), true));
        assert_eq!(s.final_status.as_deref(), Some("Ok(Cancelled)"));
        for row in ["N14", "N15", "N18"] {
            assert!(!expected(
                Row::parse(row).unwrap(),
                Reason::Exited,
                Some(0),
                "Ok(Success)"
            ));
        }
        assert!(!expected(
            Row::parse("N01").unwrap(),
            Reason::Cancelled,
            Some(0),
            "Ok(Success)"
        ));
    }
    fn synthetic() -> Session {
        Session::from_parts(
            Row::parse("N01").unwrap(),
            Digests {
                environment_digest: "a".repeat(64),
                worker_digest: "b".repeat(64),
            },
            None,
        )
        .unwrap()
    }
    fn native(reason: Reason, exit: Option<u32>, clean: bool) -> NativeOutcome {
        NativeOutcome {
            reason,
            exit_code: exit,
            cleanup_confirmed: clean,
            pipes_closed: clean,
            setup_error: None,
            user_cpu_ticks: None,
            peak_job_memory: None,
            limits: None,
            stdout: vec![],
            stderr: vec![],
        }
    }
    fn messages(s: &Session) -> Vec<Message> {
        let a = s.coordinator.active.as_ref().unwrap();
        vec![
            Message::new(&a.ids, 0, Kind::Ready, Payload::Digests(a.digests.clone())),
            Message::new(
                &a.ids,
                1,
                Kind::Result,
                Payload::Scalar(codec::Scalar {
                    r#type: "integer".into(),
                    value: "385".into(),
                }),
            ),
            Message::new(
                &a.ids,
                2,
                Kind::Complete,
                Payload::Complete(codec::Complete {
                    outcome: Completion::Success,
                }),
            ),
        ]
    }
    #[test]
    fn synthetic_transport_owns_identity_and_needs_native_cleanup() {
        let mut s = synthetic();
        assert!(s.launch().is_err());
        assert!(s.take_outgoing().is_some());
        for m in messages(&s) {
            for b in codec::encode(&m).unwrap() {
                s.receive(&[b]);
            }
            s.take_outgoing();
        }
        assert_eq!(s.coordinator.state, State::Stopping);
        s.finish(&native(Reason::Exited, Some(0), true));
        assert_eq!(s.final_status.as_deref(), Some("Ok(Success)"));
        s.cancel();
        assert_eq!(s.coordinator.state, State::Completed);
    }
    #[test]
    fn raw_windows_status_and_cleanup_are_not_fabricated() {
        let mut s = synthetic();
        s.take_outgoing();
        for m in messages(&s) {
            s.receive(&codec::encode(&m).unwrap());
            s.take_outgoing();
        }
        s.finish(&native(Reason::Exited, Some(0xc0000005), true));
        assert_eq!(s.raw_exit, Some(0xc0000005));
        assert_eq!(s.final_status.as_deref(), Some("Ok(Crashed)"));
        let mut s = synthetic();
        s.finish(&native(Reason::SpawnFailed, None, false));
        assert_eq!(s.final_status.as_deref(), Some("Ok(CleanupFailed)"));
        assert!(s.coordinator.quarantined);
    }
    #[test]
    fn timeout_protocol_and_cancel_keep_distinct_precedence() {
        let mut s = synthetic();
        s.handshake_deadline(Duration::from_millis(1999));
        assert!(!s.stop);
        s.handshake_deadline(Duration::from_secs(2));
        assert!(s.stop);
        s.finish(&native(Reason::Cancelled, Some(1), true));
        assert_eq!(s.final_status.as_deref(), Some("Ok(TimedOut)"));
        let mut s = synthetic();
        s.receive(&[0, 0, 0, 1, b'{']);
        s.finish(&native(Reason::Cancelled, Some(1), true));
        assert_eq!(s.final_status.as_deref(), Some("Ok(ProtocolFailure)"));
        let mut s = synthetic();
        s.cancel();
        s.cancel();
        s.finish(&native(Reason::Cancelled, Some(1), true));
        assert_eq!(s.final_status.as_deref(), Some("Ok(Cancelled)"));
    }
}
