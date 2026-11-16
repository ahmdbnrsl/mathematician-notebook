//! HOST-02B: private, synchronous model; no processes, sockets, clocks or credentials.
//! OS evidence is supplied synthetically. Never call this a cleanup proof.
mod codec;
#[cfg(all(windows, feature = "runtime-ipc-spike"))]
pub(crate) mod native;
use codec::{
    Cancel, CancelReason, Completion, Digests, Error, Fixture, FixtureName, Identity, Kind,
    Message, Payload, Result, hex,
};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Ready,
    Starting,
    Idle,
    Running,
    Stopping,
    Completed,
    Stopped,
    Failed,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Success,
    Cancelled,
    WorkerFailure,
    StartupFailure,
    Crashed,
    ProtocolFailure,
    CleanupFailed,
    #[cfg(feature = "runtime-ipc-spike")]
    TimedOut,
    #[cfg(feature = "runtime-ipc-spike")]
    OutputLimit,
    #[cfg(feature = "runtime-ipc-spike")]
    IoFailed,
}
#[derive(Debug, Clone, Copy)]
struct ExitEvidence {
    code: Option<i32>,
    tree_gone: bool,
    pipes_closed: bool,
}
#[derive(Debug)]
struct Active {
    control: codec::Decoder,
    owner: String,
    ids: Identity,
    digests: Digests,
    rx: u16,
    tx: u16,
    result: Option<Completion>,
    pending: Option<Outcome>,
    terminal: Option<Outcome>,
}
struct Coordinator {
    instance: u64,
    next: u64,
    state: State,
    active: Option<Active>,
    seen: BTreeSet<(String, String)>,
    closed: bool,
    quarantined: bool,
}
impl Coordinator {
    fn new() -> Result<Self> {
        let mut bytes = [0; 8];
        getrandom::fill(&mut bytes).map_err(|_| Error::Invalid)?;
        Ok(Self::with_instance(u64::from_be_bytes(bytes)))
    }
    fn with_instance(instance: u64) -> Self {
        Self {
            instance,
            next: 1,
            state: State::Ready,
            active: None,
            seen: BTreeSet::new(),
            closed: false,
            quarantined: false,
        }
    }
    fn admit(&mut self, owner: &str, request: &str, digests: Digests) -> Result<Message> {
        if self.closed || self.quarantined {
            return Err(Error::Closed);
        }
        if !hex(owner, 32)
            || !hex(request, 32)
            || !hex(&digests.environment_digest, 64)
            || !hex(&digests.worker_digest, 64)
        {
            return Err(Error::Invalid);
        }
        let key = (owner.to_owned(), request.to_owned());
        if self.seen.contains(&key) {
            return Err(Error::Duplicate);
        }
        if self.active.is_some() {
            return Err(Error::Busy);
        }
        // Never evict consumed request identities in this coordinator lifetime.
        if self.seen.len() >= 64 {
            return Err(Error::Limit);
        }
        let next = self.next.checked_add(2).ok_or(Error::Limit)?;
        let ids = Identity {
            request_id: request.into(),
            execution_id: format!("{:016x}{:016x}", self.instance, self.next),
            kernel_id: format!("{:016x}{:016x}", self.instance, self.next + 1),
        };
        let init = Message::new(&ids, 0, Kind::Init, Payload::Digests(digests.clone()));
        self.seen.insert(key);
        self.next = next;
        self.state = State::Starting;
        self.active = Some(Active {
            control: codec::Decoder::default(),
            owner: owner.into(),
            ids,
            digests,
            rx: 0,
            tx: 1,
            result: None,
            pending: None,
            terminal: None,
        });
        Ok(init)
    }
    fn owned(&mut self, owner: &str, execution: &str) -> Result<&mut Active> {
        let a = self.active.as_mut().ok_or(Error::Order)?;
        if a.owner != owner || a.ids.execution_id != execution {
            return Err(Error::Owner);
        }
        Ok(a)
    }
    fn execute(&mut self, owner: &str, execution: &str) -> Result<Message> {
        self.owned(owner, execution)?;
        if self.state != State::Idle || self.closed {
            return Err(Error::Order);
        }
        let a = self.active.as_mut().unwrap();
        let message = Message::new(
            &a.ids,
            a.tx,
            Kind::Execute,
            Payload::Fixture(Fixture {
                fixture: FixtureName::SumSquares,
            }),
        );
        a.tx += 1;
        self.state = State::Running;
        Ok(message)
    }
    fn receive(&mut self, message: Message) -> Result<()> {
        let result = self.receive_inner(message);
        if result.is_err() {
            self.protocol_failed();
        }
        result
    }
    fn protocol_failed(&mut self) {
        if let Some(a) = self.active.as_mut().filter(|a| a.terminal.is_none()) {
            if a.pending != Some(Outcome::Cancelled) {
                a.pending = Some(Outcome::ProtocolFailure);
            }
            self.state = State::Stopping;
        }
    }
    /// Synthetic control input only. One decoder per admission prevents resetting
    /// stream budgets between chunks. The caller processes the unconsumed suffix.
    fn receive_control(&mut self, bytes: &[u8]) -> Result<usize> {
        let a = self.active.as_mut().ok_or(Error::Order)?;
        if a.terminal.is_some() {
            return Err(Error::Order);
        }
        match a.control.consume_control(bytes) {
            Ok((used, message)) => {
                if let Some(message) = message {
                    self.receive(message)?;
                }
                Ok(used)
            }
            Err(error) => {
                self.protocol_failed();
                Err(error)
            }
        }
    }
    fn receive_inner(&mut self, m: Message) -> Result<()> {
        m.validate()?;
        let a = self.active.as_mut().ok_or(Error::Order)?;
        if m.identity() != a.ids {
            return Err(Error::Identity);
        }
        if a.terminal.is_some() || m.seq != a.rx {
            return Err(Error::Order);
        }
        match (self.state, m.kind, m.payload) {
            (State::Starting, Kind::Ready, Payload::Digests(d)) if d == a.digests => {
                self.state = State::Idle
            }
            (State::Running, Kind::Result, Payload::Scalar(s))
                if a.result.is_none() && s.value == "385" =>
            {
                a.result = Some(Completion::Success)
            }
            (State::Running, Kind::Exception, Payload::Exception(_)) if a.result.is_none() => {
                a.result = Some(Completion::Error)
            }
            (State::Running, Kind::Complete, Payload::Complete(c))
                if a.result == Some(c.outcome) =>
            {
                a.pending = Some(if c.outcome == Completion::Success {
                    Outcome::Success
                } else {
                    Outcome::WorkerFailure
                });
                self.state = State::Stopping;
            }
            _ => return Err(Error::Order),
        }
        a.rx += 1;
        Ok(())
    }
    fn cancel(
        &mut self,
        owner: &str,
        execution: &str,
        reason: CancelReason,
    ) -> Result<Option<Message>> {
        let a = self.owned(owner, execution)?;
        // Cancellation may win against provisional success, never conceal a
        // failure already recorded while cleanup is pending.
        if a.terminal.is_some() || a.pending.is_some_and(|o| o != Outcome::Success) {
            return Ok(None);
        }
        let m = Message::new(
            &a.ids,
            a.tx,
            Kind::Cancel,
            Payload::Cancel(Cancel { reason }),
        );
        a.tx += 1;
        a.pending = Some(Outcome::Cancelled);
        self.state = State::Stopping;
        Ok(Some(m))
    }
    fn startup_failed(&mut self) -> Result<()> {
        if self.state != State::Starting {
            return Err(Error::Order);
        }
        self.active.as_mut().unwrap().pending = Some(Outcome::StartupFailure);
        self.state = State::Stopping;
        Ok(())
    }
    /// Only a future trusted adapter could supply OS evidence. A worker complete
    /// frame cannot call this method or set these flags over the codec.
    fn exited(&mut self, evidence: ExitEvidence) -> Result<Outcome> {
        let a = self.active.as_mut().ok_or(Error::Order)?;
        if a.terminal.is_some() {
            return Err(Error::Order);
        }
        // A truncated or previously poisoned control stream cannot commit success.
        if evidence.pipes_closed && a.control.finish().is_err() {
            self.protocol_failed();
        }
        let a = self.active.as_mut().unwrap();
        let outcome = if !evidence.tree_gone
            || !evidence.pipes_closed
            || (evidence.code.is_none() && a.pending != Some(Outcome::StartupFailure))
        {
            self.quarantined = true;
            Outcome::CleanupFailed
        } else {
            match a.pending {
                Some(Outcome::Success) if evidence.code == Some(0) => Outcome::Success,
                Some(Outcome::Success) | None => Outcome::Crashed,
                Some(other) => other,
            }
        };
        a.terminal = Some(outcome);
        self.state = match outcome {
            Outcome::Success => State::Completed,
            Outcome::Cancelled => State::Stopped,
            _ => State::Failed,
        };
        Ok(outcome)
    }
    fn acknowledge(&mut self, owner: &str, execution: &str) -> Result<Outcome> {
        let outcome = self.owned(owner, execution)?.terminal.ok_or(Error::Order)?;
        if self.quarantined {
            return Err(Error::Closed);
        }
        self.active = None;
        self.state = if self.closed {
            State::Stopped
        } else {
            State::Ready
        };
        Ok(outcome)
    }
    fn shutdown(&mut self) -> Result<Option<Message>> {
        self.closed = true;
        let Some(a) = self.active.as_ref() else {
            self.state = State::Stopped;
            return Ok(None);
        };
        let (owner, execution) = (a.owner.clone(), a.ids.execution_id.clone());
        self.cancel(&owner, &execution, CancelReason::Shutdown)
    }
}
#[cfg(test)]
mod tests;
