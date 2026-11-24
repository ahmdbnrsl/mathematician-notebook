//! Pure scheduling model shared by admission tests and the opt-in native Python CLI.
use std::collections::BTreeMap;

// Provisional model bounds. They confer no native resource grant.
pub(super) const MAX_REQUESTS: usize = 64;
pub(super) const MAX_INPUTS: usize = 16;
const MAX_RESERVED: usize = 2;
const BUDGET_UNITS: u64 = 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Language {
    Python,
    Lean,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Trigger {
    Manual,
    Open,
    Import,
    Sync,
    Collaboration,
    Edit,
    DependencyChange,
    AutomaticRetry,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Input<'a> {
    pub cell: &'a str,
    pub revision: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Cell<'a> {
    pub owner: &'a str,
    pub notebook: &'a str,
    pub cell: &'a str,
    pub revision: u64,
    pub sha256: &'a str,
    pub language: Language,
    pub dependency_sha256: [u8; 32],
    /// Complete, strictly ID-sorted input set within the same notebook.
    pub inputs: &'a [Input<'a>],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Intent<'a> {
    pub request: &'a str,
    pub host: &'a str,
    pub target: Cell<'a>,
    pub trigger: Trigger,
    pub units: u64,
}

/// Hypothetical host observations, supplied separately from the scheduling request.
/// No constructor authenticates a person or establishes physical consent.
pub(super) struct Context<'a, C = Cell<'a>> {
    pub host: &'a str,
    pub authenticated_owner: Option<&'a str>,
    pub reviewed_manual_intent: Option<Intent<'a>>,
    pub current: C,
    pub available: Option<Language>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Denial {
    InvalidId,
    InvalidRevision,
    InvalidDigest,
    InvalidInputs,
    WrongTarget,
    WrongHost,
    #[cfg(all(windows, feature = "notebook-host"))]
    Snapshot(binding::SnapshotError),
    Stale,
    Automatic,
    Unauthenticated,
    NoConsent,
    Unavailable,
    Budget,
    Busy,
    Duplicate,
    Capacity,
    Unknown,
    WrongState,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum State<'a> {
    Prepared(Intent<'a>),
    Reserved(Intent<'a>),
    Rejected(Denial),
    Cancelled,
    Stale(Denial),
}

fn valid_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

impl Cell<'_> {
    fn validate(&self) -> Result<(), Denial> {
        if ![self.owner, self.notebook, self.cell]
            .into_iter()
            .all(valid_id)
        {
            return Err(Denial::InvalidId);
        }
        if self.revision == 0 {
            return Err(Denial::InvalidRevision);
        }
        if self.sha256.len() != 64
            || !self
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        {
            return Err(Denial::InvalidDigest);
        }
        if self.inputs.len() > MAX_INPUTS
            || self.inputs.iter().any(|input| {
                !valid_id(input.cell) || input.cell == self.cell || input.revision == 0
            })
            || self.inputs.windows(2).any(|w| w[0].cell >= w[1].cell)
        {
            return Err(Denial::InvalidInputs);
        }
        Ok(())
    }
    fn same_target(&self, other: &Self) -> bool {
        (self.owner, self.notebook, self.cell) == (other.owner, other.notebook, other.cell)
    }
}

// Only the verified book exposes the byte-backed verifier to HOST-04A callers.
pub(super) trait Current {
    fn verify(&self, intent: Intent<'_>) -> Result<(), Denial>;
}
impl Current for Cell<'_> {
    fn verify(&self, intent: Intent<'_>) -> Result<(), Denial> {
        self.validate()?;
        if !self.same_target(&intent.target) {
            return Err(Denial::WrongTarget);
        }
        if *self != intent.target {
            return Err(Denial::Stale);
        }
        Ok(())
    }
}
#[cfg(all(windows, feature = "notebook-host"))]
#[path = "execution_binding.rs"]
pub(super) mod binding;

#[derive(Default)]
pub(super) struct Admission<'a> {
    entries: BTreeMap<&'a str, State<'a>>,
}

impl<'a> Admission<'a> {
    pub fn state(&self, request: &str) -> Option<State<'a>> {
        self.entries.get(request).copied()
    }

    fn assess(
        &self,
        intent: Intent<'a>,
        context: &Context<'_, impl Current>,
    ) -> Result<(), Denial> {
        intent.target.validate()?;
        if !valid_id(intent.host) {
            return Err(Denial::InvalidId);
        }
        if context.host != intent.host {
            return Err(Denial::WrongHost);
        }
        if intent.trigger != Trigger::Manual {
            return Err(Denial::Automatic);
        }
        if context.authenticated_owner != Some(intent.target.owner) {
            return Err(Denial::Unauthenticated);
        }
        context.current.verify(intent)?;
        if context.reviewed_manual_intent != Some(intent) {
            return Err(Denial::NoConsent);
        }
        if context.available != Some(intent.target.language) {
            return Err(Denial::Unavailable);
        }
        let mut total = intent.units;
        let mut count = 0;
        for entry in self.entries.values() {
            if let State::Reserved(active) = entry {
                total = total.checked_add(active.units).ok_or(Denial::Budget)?;
                count += 1;
                if intent.target.same_target(&active.target) {
                    return Err(Denial::Busy);
                }
            }
        }
        if intent.units == 0 || total > BUDGET_UNITS {
            return Err(Denial::Budget);
        }
        if count >= MAX_RESERVED {
            return Err(Denial::Busy);
        }
        Ok(())
    }

    pub fn prepare(
        &mut self,
        intent: Intent<'a>,
        context: &Context<'_, impl Current>,
    ) -> Result<(), Denial> {
        if !valid_id(intent.request) {
            return Err(Denial::InvalidId);
        }
        if self.entries.contains_key(intent.request) {
            return Err(Denial::Duplicate);
        }
        if self.entries.len() == MAX_REQUESTS {
            return Err(Denial::Capacity);
        }
        let result = self.assess(intent, context);
        self.entries.insert(
            intent.request,
            match result {
                Ok(()) => State::Prepared(intent),
                Err(reason) => State::Rejected(reason),
            },
        );
        result
    }
    pub fn reserve(
        &mut self,
        request: &str,
        context: &Context<'_, impl Current>,
    ) -> Result<(), Denial> {
        let state = self.state(request).ok_or(Denial::Unknown)?;
        let State::Prepared(intent) = state else {
            return Err(Denial::WrongState);
        };
        // A foreign principal cannot retire the owner's prepared intent.
        if context.host != intent.host {
            return Err(Denial::WrongHost);
        }
        if context.authenticated_owner != Some(intent.target.owner) {
            return Err(Denial::Unauthenticated);
        }
        let result = self.assess(intent, context);
        self.entries.insert(
            intent.request,
            match result {
                Ok(()) => State::Reserved(intent),
                Err(Denial::Stale) => State::Stale(Denial::Stale),
                Err(reason) => State::Rejected(reason),
            },
        );
        result
    }
    pub fn cancel(&mut self, request: &str, owner: Option<&str>) -> Result<(), Denial> {
        let state = self.entries.get_mut(request).ok_or(Denial::Unknown)?;
        let (State::Prepared(intent) | State::Reserved(intent)) = state else {
            return Err(Denial::WrongState);
        };
        if owner != Some(intent.target.owner) {
            return Err(Denial::Unauthenticated);
        }
        *state = State::Cancelled;
        Ok(())
    }

    /// A trusted snapshot update can invalidate work but never schedule it.
    pub fn changed(&mut self, current: Cell<'_>) -> Result<(), Denial> {
        current.validate()?;
        for state in self.entries.values_mut() {
            if let State::Prepared(intent) | State::Reserved(intent) = state
                && intent.target.same_target(&current)
                && intent.target != current
            {
                *state = State::Stale(Denial::Stale);
            }
        }
        Ok(())
    }
}
