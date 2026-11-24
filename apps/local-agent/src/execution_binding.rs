//! Pure HOST-04A model used by admission tests and the opt-in native Python CLI.
use super::{
    Admission, Cell, Context, Current, Denial, Input, Intent, Language, MAX_INPUTS, State, valid_id,
};
use std::collections::{BTreeMap, BTreeSet};
#[path = "sha256.rs"]
pub(crate) mod sha256;

pub(crate) const MAX_NODES: usize = 64;
pub(crate) const MAX_EDGES: usize = 256;
pub(crate) const MAX_CELL_BYTES: usize = 256 * 1024;
pub(crate) const MAX_CLOSURE_BYTES: usize = 1024 * 1024;
type Digest = [u8; 32];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum SnapshotError {
    Limit,
    DuplicateCell,
    DuplicateEdge,
    DuplicateInput,
    MissingTarget,
    MissingInput,
    Cycle,
    UnsupportedLanguage,
    InvalidText,
    HashUnavailable,
}
impl From<SnapshotError> for Denial {
    fn from(value: SnapshotError) -> Self {
        Denial::Snapshot(value)
    }
}

// Source buffers are deliberately neither Debug nor serializable.
#[derive(Clone, Copy)]
pub(crate) struct Source<'a> {
    pub id: &'a str,
    pub language: &'a str,
    pub revision: u64,
    pub bytes: &'a [u8],
}
#[derive(Clone, Copy)]
pub(crate) enum EdgeKind {
    Data { required_revision: u64 },
    Reference,
}
#[derive(Clone, Copy)]
pub(crate) struct Edge<'a> {
    pub id: &'a str,
    pub parent: &'a str,
    pub child: &'a str,
    pub kind: EdgeKind,
}
#[derive(Clone, Copy)]
pub(crate) struct Notebook<'a> {
    pub host: &'a str,
    pub owner: &'a str,
    pub notebook: &'a str,
    pub cells: &'a [Source<'a>],
    pub edges: &'a [Edge<'a>],
}

pub(crate) struct BoundCell<'a> {
    owner: &'a str,
    notebook: &'a str,
    cell: &'a str,
    revision: u64,
    language: Language,
    source_sha256: String,
    dependency_sha256: Digest,
    inputs: Vec<Input<'a>>,
}
impl BoundCell<'_> {
    pub fn cell(&self) -> Cell<'_> {
        Cell {
            owner: self.owner,
            notebook: self.notebook,
            cell: self.cell,
            revision: self.revision,
            language: self.language,
            sha256: &self.source_sha256,
            dependency_sha256: self.dependency_sha256,
            inputs: &self.inputs,
        }
    }
}
fn hash(bytes: &[u8]) -> Result<Digest, Denial> {
    sha256::digest(bytes).map_err(|_| SnapshotError::HashUnavailable.into())
}
fn language(tag: &str) -> Result<Language, Denial> {
    match tag {
        "python" => Ok(Language::Python),
        "lean" => Ok(Language::Lean),
        _ => Err(SnapshotError::UnsupportedLanguage.into()),
    }
}
// All strings written here are validated 1..=64 byte ASCII IDs.
fn write_id(bytes: &mut Vec<u8>, id: &str) {
    bytes.push(u8::try_from(id.len()).expect("validated ID length"));
    bytes.extend_from_slice(id.as_bytes());
}

struct Graph<'a> {
    cells: BTreeMap<&'a str, Source<'a>>,
    parents: BTreeMap<&'a str, BTreeMap<&'a str, (&'a str, u64)>>,
}
impl<'a> Graph<'a> {
    fn index(n: Notebook<'a>) -> Result<Self, Denial> {
        if n.cells.len() > MAX_NODES || n.edges.len() > MAX_EDGES {
            return Err(SnapshotError::Limit.into());
        }
        let mut cells = BTreeMap::new();
        for &s in n.cells {
            if !valid_id(s.id) {
                return Err(Denial::InvalidId);
            }
            if cells.insert(s.id, s).is_some() {
                return Err(SnapshotError::DuplicateCell.into());
            }
        }
        let mut ids = BTreeSet::new();
        let mut parents: BTreeMap<_, BTreeMap<_, _>> = BTreeMap::new();
        for e in n.edges {
            if ![e.id, e.child, e.parent].into_iter().all(valid_id) {
                return Err(Denial::InvalidId);
            }
            if !ids.insert(e.id) {
                return Err(SnapshotError::DuplicateEdge.into());
            }
            if let EdgeKind::Data { required_revision } = e.kind {
                let incoming = parents.entry(e.child).or_default();
                if incoming
                    .insert(e.parent, (e.id, required_revision))
                    .is_some()
                {
                    return Err(SnapshotError::DuplicateInput.into());
                }
            }
        }
        Ok(Self { cells, parents })
    }
    // At most MAX_NODES distinct frames. Shared diamond ancestors are visited once.
    fn visit(
        &self,
        id: &'a str,
        active: &mut BTreeSet<&'a str>,
        done: &mut BTreeSet<&'a str>,
    ) -> Result<(), Denial> {
        if done.contains(id) {
            return Ok(());
        }
        if !active.insert(id) {
            return Err(SnapshotError::Cycle.into());
        }
        if let Some(inputs) = self.parents.get(id) {
            if inputs.len() > MAX_INPUTS {
                return Err(SnapshotError::Limit.into());
            }
            for (&parent, &(_, required)) in inputs {
                let source = self.cells.get(parent).ok_or(SnapshotError::MissingInput)?;
                if required == 0 || source.revision == 0 {
                    return Err(Denial::InvalidRevision);
                }
                if required != source.revision {
                    return Err(Denial::Stale);
                }
                self.visit(parent, active, done)?;
            }
        }
        active.remove(id);
        done.insert(id);
        Ok(())
    }
}
impl<'a> Notebook<'a> {
    pub fn bind(&self, cell: &str) -> Result<BoundCell<'a>, Denial> {
        if ![self.host, self.owner, self.notebook, cell]
            .into_iter()
            .all(valid_id)
        {
            return Err(Denial::InvalidId);
        }
        let graph = Graph::index(*self)?;
        let root = graph.cells.get(cell).ok_or(SnapshotError::MissingTarget)?;
        let root_language = language(root.language)?;
        let mut closure = BTreeSet::new();
        graph.visit(root.id, &mut BTreeSet::new(), &mut closure)?;
        let mut canonical = b"sigmath:execution-inputs:v1\0".to_vec();
        for id in [self.host, self.owner, self.notebook, root.id] {
            write_id(&mut canonical, id);
        }
        let mut total = 0usize;
        let mut source_hash = String::new();
        let mut inputs = Vec::new();
        for id in closure {
            let s = &graph.cells[id];
            let lang = language(s.language)?;
            if s.revision == 0 {
                return Err(Denial::InvalidRevision);
            }
            total = total
                .checked_add(s.bytes.len())
                .ok_or(SnapshotError::Limit)?;
            if s.bytes.len() > MAX_CELL_BYTES || total > MAX_CLOSURE_BYTES {
                return Err(SnapshotError::Limit.into());
            }
            std::str::from_utf8(s.bytes).map_err(|_| SnapshotError::InvalidText)?;
            let digest = hash(s.bytes)?;
            if id == root.id {
                source_hash = digest.iter().map(|byte| format!("{byte:02x}")).collect();
            } else {
                canonical.push(b'N');
                write_id(&mut canonical, id);
                canonical.push(match lang {
                    Language::Python => 1,
                    Language::Lean => 2,
                });
                canonical.extend(s.revision.to_be_bytes());
                canonical.extend(digest);
            }
            if let Some(incoming) = graph.parents.get(id) {
                for (&parent, &(edge, revision)) in incoming {
                    canonical.push(b'E');
                    for key in [edge, parent, id] {
                        write_id(&mut canonical, key)
                    }
                    canonical.extend(revision.to_be_bytes());
                    if id == root.id {
                        inputs.push(Input {
                            cell: parent,
                            revision,
                        });
                    }
                }
            }
        }
        Ok(BoundCell {
            owner: self.owner,
            notebook: self.notebook,
            cell: root.id,
            revision: root.revision,
            language: root_language,
            source_sha256: source_hash,
            dependency_sha256: hash(&canonical)?,
            inputs,
        })
    }
}
impl Current for Notebook<'_> {
    fn verify(&self, intent: Intent<'_>) -> Result<(), Denial> {
        if self.host != intent.host {
            return Err(Denial::WrongHost);
        }
        if (self.owner, self.notebook) != (intent.target.owner, intent.target.notebook) {
            return Err(Denial::WrongTarget);
        }
        self.bind(intent.target.cell)?.cell().verify(intent)
    }
}

/// Construct once per trusted host instance. The inner metadata-only ledger is private.
pub(crate) struct VerifiedAdmission<'a> {
    host: &'a str,
    ledger: Admission<'a>,
}
impl<'a> VerifiedAdmission<'a> {
    pub fn new(host: &'a str) -> Result<Self, Denial> {
        if !valid_id(host) {
            return Err(Denial::InvalidId);
        }
        Ok(Self {
            host,
            ledger: Admission::default(),
        })
    }
    pub fn state(&self, id: &str) -> Option<State<'a>> {
        self.ledger.state(id)
    }
    pub fn prepare(
        &mut self,
        intent: Intent<'a>,
        facts: &Context<'_, Notebook<'_>>,
    ) -> Result<(), Denial> {
        if facts.host != self.host {
            return Err(Denial::WrongHost);
        }
        self.ledger.prepare(intent, facts)
    }
    pub fn reserve(&mut self, id: &str, facts: &Context<'_, Notebook<'_>>) -> Result<(), Denial> {
        if facts.host != self.host {
            return Err(Denial::WrongHost);
        }
        // A misrouted host observation cannot spend someone else's prepared ID.
        if let Some(State::Prepared(i)) = self.state(id) {
            if facts.authenticated_owner != Some(i.target.owner) {
                return Err(Denial::Unauthenticated);
            }
            if facts.current.host != self.host {
                return Err(Denial::WrongHost);
            }
            if (facts.current.owner, facts.current.notebook) != (i.target.owner, i.target.notebook)
            {
                return Err(Denial::WrongTarget);
            }
        }
        self.ledger.reserve(id, facts)
    }
    pub fn cancel(&mut self, id: &str, host: &str, owner: Option<&str>) -> Result<(), Denial> {
        if host != self.host {
            return Err(Denial::WrongHost);
        }
        self.ledger.cancel(id, owner)
    }
    /// Trusted full-notebook observation. Revalidate every live target in its scope.
    /// Invalid observations retire affected entries, including outstanding reservations.
    pub fn changed(&mut self, current: &Notebook<'_>) -> Result<usize, Denial> {
        if current.host != self.host {
            return Err(Denial::WrongHost);
        }
        if !valid_id(current.owner) || !valid_id(current.notebook) {
            return Err(Denial::InvalidId);
        }
        let mut invalidated = 0;
        for state in self.ledger.entries.values_mut() {
            if let State::Prepared(i) | State::Reserved(i) = *state
                && (i.target.owner, i.target.notebook) == (current.owner, current.notebook)
                && let Err(why) = current.verify(i)
            {
                *state = State::Stale(why);
                invalidated += 1;
            }
        }
        Ok(invalidated)
    }
}
