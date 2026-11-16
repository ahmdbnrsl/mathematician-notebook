//! Provisional python-exec/1 fixed-fixture subset. Never parses user stdout/stderr.
use serde::{Deserialize, Serialize};

pub(super) const FRAME_LIMIT: usize = 4096;
pub(super) const TOTAL_LIMIT: usize = 16384;
pub(super) const RECORD_LIMIT: u16 = 32;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Error {
    Invalid,
    Limit,
    Truncated,
    Closed,
    Order,
    Identity,
    Busy,
    Duplicate,
    Owner,
}
pub(super) type Result<T> = std::result::Result<T, Error>;
pub(super) fn hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Identity {
    pub request_id: String,
    pub execution_id: String,
    pub kernel_id: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Init,
    Ready,
    Execute,
    Result,
    Exception,
    Complete,
    Cancel,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Digests {
    pub environment_digest: String,
    pub worker_digest: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Fixture {
    pub fixture: FixtureName,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum FixtureName {
    SumSquares,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Scalar {
    pub r#type: String,
    pub value: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Exception {
    pub name: String,
    pub message: String,
    pub traceback: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Completion {
    Success,
    Error,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Complete {
    pub outcome: Completion,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum CancelReason {
    User,
    Shutdown,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Cancel {
    pub reason: CancelReason,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub(super) enum Payload {
    Digests(Digests),
    Fixture(Fixture),
    Scalar(Scalar),
    Exception(Exception),
    Complete(Complete),
    Cancel(Cancel),
}
// Keep envelope fields explicit: deny_unknown_fields and duplicate-field rejection
// apply to the envelope and every typed payload (no serde_json::Value normalization).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Message {
    pub protocol: String,
    pub kind: Kind,
    pub request_id: String,
    pub execution_id: String,
    pub kernel_id: String,
    pub seq: u16,
    pub payload: Payload,
}
impl Message {
    pub fn new(ids: &Identity, seq: u16, kind: Kind, payload: Payload) -> Self {
        Self {
            protocol: "python-exec/1".into(),
            kind,
            request_id: ids.request_id.clone(),
            execution_id: ids.execution_id.clone(),
            kernel_id: ids.kernel_id.clone(),
            seq,
            payload,
        }
    }
    pub fn identity(&self) -> Identity {
        Identity {
            request_id: self.request_id.clone(),
            execution_id: self.execution_id.clone(),
            kernel_id: self.kernel_id.clone(),
        }
    }
    pub fn validate(&self) -> Result<()> {
        if self.protocol != "python-exec/1"
            || !hex(&self.request_id, 32)
            || !hex(&self.execution_id, 32)
            || !hex(&self.kernel_id, 32)
            || self.seq >= RECORD_LIMIT
        {
            return Err(Error::Invalid);
        }
        let valid = match (&self.kind, &self.payload) {
            (Kind::Init | Kind::Ready, Payload::Digests(d)) => {
                hex(&d.environment_digest, 64) && hex(&d.worker_digest, 64)
            }
            (Kind::Execute, Payload::Fixture(_))
            | (Kind::Complete, Payload::Complete(_))
            | (Kind::Cancel, Payload::Cancel(_)) => true,
            (Kind::Result, Payload::Scalar(s)) => {
                s.r#type == "integer"
                    && s.value
                        .parse::<i64>()
                        .is_ok_and(|v| v.to_string() == s.value)
            }
            (Kind::Exception, Payload::Exception(e)) => {
                !e.name.is_empty()
                    && e.name.len() <= 128
                    && e.message.len() <= 512
                    && e.traceback.len() <= 1024
            }
            _ => false,
        };
        if valid { Ok(()) } else { Err(Error::Invalid) }
    }
}
fn depth_ok(bytes: &[u8]) -> bool {
    let (mut depth, mut quoted, mut escaped) = (0u8, false, false);
    for &b in bytes {
        if quoted {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                quoted = false;
            }
        } else {
            match b {
                b'"' => quoted = true,
                b'{' | b'[' => {
                    depth += 1;
                    if depth > 8 {
                        return false;
                    }
                }
                b'}' | b']' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
    }
    true // serde validates syntax, balancing, UTF-8 and trailing bytes.
}
pub(super) fn encode(message: &Message) -> Result<Vec<u8>> {
    message.validate()?;
    let body = serde_json::to_vec(message).map_err(|_| Error::Invalid)?;
    if body.len() > FRAME_LIMIT {
        return Err(Error::Limit);
    }
    let mut bytes = Vec::with_capacity(body.len() + 4);
    bytes.extend_from_slice(&(body.len() as u32).to_be_bytes());
    bytes.extend(body);
    Ok(bytes)
}
/// One fixed buffer, no output queue. Caller advances by consumed bytes and handles
/// each frame before feeding the remainder. Caps include headers and span the stream.
#[derive(Debug)]
pub(super) struct Decoder {
    header: [u8; 4],
    header_used: usize,
    body: Box<[u8; FRAME_LIMIT]>,
    used: usize,
    length: usize,
    total: usize,
    records: u16,
    closed: bool,
}
impl Default for Decoder {
    fn default() -> Self {
        Self {
            header: [0; 4],
            header_used: 0,
            body: Box::new([0; FRAME_LIMIT]),
            used: 0,
            length: 0,
            total: 0,
            records: 0,
            closed: false,
        }
    }
}
impl Decoder {
    pub fn consume_control(&mut self, input: &[u8]) -> Result<(usize, Option<Message>)> {
        if self.closed {
            return Err(Error::Closed);
        }
        let result = self.consume(input);
        if result.is_err() {
            self.closed = true;
        }
        result
    }
    fn consume(&mut self, input: &[u8]) -> Result<(usize, Option<Message>)> {
        for (i, &b) in input.iter().enumerate() {
            if self.total >= TOTAL_LIMIT || self.records >= RECORD_LIMIT {
                return Err(Error::Limit);
            }
            self.total += 1;
            if self.header_used < 4 {
                self.header[self.header_used] = b;
                self.header_used += 1;
                if self.header_used == 4 {
                    self.length = u32::from_be_bytes(self.header) as usize;
                    if self.length == 0
                        || self.length > FRAME_LIMIT
                        || self.length > TOTAL_LIMIT - self.total
                    {
                        return Err(Error::Limit);
                    }
                }
                continue;
            }
            self.body[self.used] = b;
            self.used += 1;
            if self.used == self.length {
                let bytes = &self.body[..self.length];
                if !depth_ok(bytes) {
                    return Err(Error::Invalid);
                }
                let message: Message = serde_json::from_slice(bytes).map_err(|_| Error::Invalid)?;
                message.validate()?;
                self.records += 1;
                self.header_used = 0;
                self.used = 0;
                self.length = 0;
                return Ok((i + 1, Some(message)));
            }
        }
        Ok((input.len(), None))
    }
    pub fn finish(&mut self) -> Result<()> {
        if self.closed {
            return Err(Error::Closed);
        }
        self.closed = true;
        if self.header_used != 0 || self.used != 0 {
            Err(Error::Truncated)
        } else {
            Ok(())
        }
    }
}
