//! Opt-in trusted-machine browser bootstrap. No execution or notebook data APIs.
use crate::*;
use std::{collections::VecDeque, sync::Mutex, time::Instant};
mod assets;
mod consent_wire;
mod execution;
mod native_consent;
use consent_wire::Kind;
mod windows;
const PAIR_TTL: Duration = Duration::from_secs(60);
const SESSION_TTL: Duration = Duration::from_secs(600);
struct Pending {
    id: String,
    secret: Capability,
    deadline: Instant,
    approved: bool,
    calls: u8,
    wrong: u8,
}
struct Session {
    id: String,
    secret: Capability,
    deadline: Instant,
}
#[derive(Default)]
struct Pairing {
    pending: Option<Pending>,
    session: Option<Session>,
    starts: VecDeque<Instant>,
    last: Option<(Kind, String)>,
    native: Option<native_consent::Link>,
    lost: bool,
}
impl Pairing {
    fn retire(&mut self, kind: Kind) {
        if let Some(p) = self.pending.take() {
            self.last = Some((kind, p.id));
        }
    }
    fn channel_lost(&mut self) {
        self.retire(Kind::Rejected);
        self.session = None;
        self.lost = true;
    }
    fn expire(&mut self, now: Instant) {
        if self.native.as_ref().is_some_and(|link| !link.live()) {
            self.channel_lost();
        }
        if self.pending.as_ref().is_some_and(|p| now >= p.deadline) {
            self.retire(Kind::Expired);
        }
        if self.session.as_ref().is_some_and(|s| now >= s.deadline) {
            self.session = None;
        }
        while self
            .starts
            .front()
            .is_some_and(|t| now.duration_since(*t) >= PAIR_TTL)
        {
            self.starts.pop_front();
        }
    }
    fn start(&mut self, secret: String, now: Instant) -> Result<String, &'static str> {
        self.expire(now);
        if self.lost {
            return Err("agent_stopping");
        }
        if self.starts.len() >= 3 {
            return Err("rate_limited");
        }
        self.starts.push_back(now);
        if self.pending.is_some() {
            return Err("pair_busy");
        }
        let id = Capability::generate().map_err(|_| "internal_error")?.0[..32].to_string();
        if id == "00000000000000000000000000000000" {
            return Err("internal_error");
        }
        self.last = None;
        self.pending = Some(Pending {
            id: id.clone(),
            secret: Capability(secret),
            deadline: now + PAIR_TTL,
            approved: false,
            calls: 0,
            wrong: 0,
        });
        Ok(id)
    }
    fn claim(
        &mut self,
        id: &str,
        secret: &str,
        now: Instant,
    ) -> Result<Option<(String, String)>, &'static str> {
        self.expire(now);
        if self
            .last
            .as_ref()
            .is_some_and(|(state, code)| *state == Kind::Denied && code == id)
        {
            return Err("pair_denied");
        }
        let p = self.pending.as_mut().ok_or("pair_expired")?;
        p.calls += 1;
        if p.calls > 30 {
            self.retire(Kind::Rejected);
            return Err("rate_limited");
        }
        if p.id != id || !p.secret.matches(secret.as_bytes()) {
            p.wrong += 1;
            if p.wrong >= 10 {
                self.retire(Kind::Rejected);
            }
            return Err("unauthorized");
        }
        if !p.approved {
            return Ok(None);
        }
        let secret = Capability::generate().map_err(|_| "internal_error")?;
        let id = Capability::generate().map_err(|_| "internal_error")?.0;
        let result = (id.clone(), secret.0.clone());
        self.session = Some(Session {
            id,
            secret,
            deadline: now + SESSION_TTL,
        });
        self.retire(Kind::Claimed);
        Ok(Some(result))
    }
    fn authorized(&mut self, token: &[u8], now: Instant) -> Option<String> {
        self.expire(now);
        self.session
            .as_ref()
            .filter(|s| s.secret.matches(token))
            .map(|s| s.id.clone())
    }
    fn decide(&mut self, id: &str, approve: bool, now: Instant) -> bool {
        self.expire(now);
        let Some(p) = &mut self.pending else {
            return false;
        };
        if p.id != id || p.approved {
            return false;
        }
        if approve {
            p.approved = true;
        } else {
            self.retire(Kind::Denied);
        }
        true
    }
    fn command(&mut self, line: &str, now: Instant) -> bool {
        self.expire(now);
        if line == "revoke" {
            self.session = None;
            return true;
        }
        for (prefix, approve) in [("approve ", true), ("deny ", false)] {
            if let Some(id) = line.strip_prefix(prefix) {
                return self.decide(id, approve, now);
            }
        }
        false
    }
}
pub struct NotebookHost {
    pairing: Arc<Mutex<Pairing>>,
    execution: execution::Transport,
    assets: assets::Assets,
}
impl NotebookHost {
    pub fn python_review_enabled(&self) -> bool {
        execution::route("/host/execution/capabilities")
    }
    pub fn command(&self, line: &str) -> bool {
        self.pairing
            .lock()
            .is_ok_and(|mut p| p.command(line, Instant::now()))
    }
    pub(crate) fn clear(&self) {
        if let Ok(mut p) = self.pairing.lock() {
            *p = Pairing::default();
        }
        self.execution.settle();
    }
    pub(crate) fn expire(&self) {
        if let Ok(mut p) = self.pairing.lock() {
            p.expire(Instant::now());
        }
    }
}
impl Agent {
    pub async fn bind_notebook() -> io::Result<Self> {
        let root = std::env::current_exe()?
            .parent()
            .ok_or_else(|| io::Error::other("bundle unavailable"))?
            .join("notebook-web");
        let assets = assets::Assets::load(&root).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "notebook bundle unavailable or invalid",
            )
        })?;
        let listener = windows::bind(5173)?;
        Self::from_listener(
            listener,
            Some(Arc::new(NotebookHost {
                pairing: Arc::default(),
                execution: Default::default(),
                assets,
            })),
        )
    }
    pub fn notebook_host(&self) -> Option<Arc<NotebookHost>> {
        self.state.notebook.clone()
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    version: u8,
    claim_secret: String,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Claim {
    version: u8,
    request_id: String,
    claim_secret: String,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Revoke {
    version: u8,
}
#[derive(serde::Serialize)]
struct ErrorBody {
    version: u8,
    code: &'static str,
}
#[derive(serde::Serialize)]
struct Started {
    version: u8,
    request_id: String,
    expires_in_ms: u32,
}
#[derive(serde::Serialize)]
struct Waiting {
    version: u8,
    state: &'static str,
}
#[derive(serde::Serialize)]
struct Claimed {
    version: u8,
    session_id: String,
    capability: String,
    expires_in_ms: u32,
}
fn json(status: StatusCode, value: impl serde::Serialize) -> Response<Full<Bytes>> {
    match serde_json::to_vec(&value) {
        Ok(bytes) if bytes.len() <= 512 => response(status, bytes, "application/json"),
        _ => response(
            StatusCode::INTERNAL_SERVER_ERROR,
            b"{\"version\":1,\"code\":\"internal_error\"}".as_slice(),
            "application/json",
        ),
    }
}
fn failure(code: &'static str) -> Response<Full<Bytes>> {
    let status = match code {
        "forbidden_origin" => StatusCode::FORBIDDEN,
        "unauthorized" | "pairing_required" => StatusCode::UNAUTHORIZED,
        "pair_busy" => StatusCode::CONFLICT,
        "rate_limited" => StatusCode::TOO_MANY_REQUESTS,
        "pair_expired" | "pair_denied" => StatusCode::GONE,
        "agent_stopping" => StatusCode::SERVICE_UNAVAILABLE,
        "internal_error" => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::BAD_REQUEST,
    };
    json(status, ErrorBody { version: 1, code })
}
fn hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
pub(crate) async fn handle(
    mut request: Request<Incoming>,
    state: &State,
    host: &NotebookHost,
) -> Response<Full<Bytes>> {
    if request.method() == Method::GET {
        return host.assets.get(request.uri().path());
    }
    let path = request.uri().path().to_string();
    let exec = execution::route(&path);
    if request.method() != Method::POST
        || !exec
            && !matches!(
                path.as_str(),
                "/probe" | "/host/pair/start" | "/host/pair/claim" | "/host/session/revoke"
            )
    {
        return failure("invalid_request");
    }
    if !exact_header(request.headers(), "origin", &state.origin) {
        return failure("forbidden_origin");
    }
    let probe = path == "/probe";
    if !probe && !exact_header(request.headers(), "sec-fetch-site", "same-origin") {
        return failure("forbidden_origin");
    }
    if !exact_header(
        request.headers(),
        "content-type",
        if probe {
            "text/plain"
        } else {
            "application/json"
        },
    ) || request.headers().contains_key("content-encoding")
    {
        return failure("invalid_request");
    }
    let token = one_header(request.headers(), "x-session-capability")
        .map(|v| v.as_bytes().to_vec())
        .unwrap_or_default();
    if exec || probe || path == "/host/session/revoke" {
        let Ok(mut p) = host.pairing.lock() else {
            return failure("internal_error");
        };
        if p.authorized(&token, Instant::now()).is_none() {
            return failure("unauthorized");
        }
    }
    let limit = if exec && path.ends_with("/prepare") {
        50_176
    } else {
        1024
    };
    if request
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
        .is_some_and(|n| n > limit as u64)
    {
        return failure("invalid_request");
    }
    let mut body = Vec::new();
    while let Some(frame) = request.body_mut().frame().await {
        let Ok(frame) = frame else {
            return failure("invalid_request");
        };
        let Ok(data) = frame.into_data() else {
            return failure("invalid_request");
        };
        if data.len() > limit - body.len() {
            return failure("invalid_request");
        }
        body.extend_from_slice(&data);
    }
    let Ok(mut p) = host.pairing.lock() else {
        return failure("internal_error");
    };
    let now = Instant::now();
    if state.stopping.load(Ordering::SeqCst) {
        return failure("agent_stopping");
    }
    if exec {
        let Some(owner) = p.authorized(&token, now) else {
            return failure("unauthorized");
        };
        return host
            .execution
            .handle(&path, &body, &state.session_id[..32], &owner, &host.pairing);
    }
    match path.as_str() {
        "/host/pair/start" => {
            let Ok(input) = serde_json::from_slice::<Start>(&body) else {
                return failure("invalid_request");
            };
            if input.version != 1 || !hex(&input.claim_secret, 64) {
                return failure("invalid_request");
            }
            match p.start(input.claim_secret, now) {
                Ok(id) => {
                    eprintln!("pairing_request http://127.0.0.1:5173 {id}");
                    json(
                        StatusCode::OK,
                        Started {
                            version: 1,
                            request_id: id,
                            expires_in_ms: 60000,
                        },
                    )
                }
                Err(code) => failure(code),
            }
        }
        "/host/pair/claim" => {
            let Ok(input) = serde_json::from_slice::<Claim>(&body) else {
                return failure("invalid_request");
            };
            if input.version != 1 || !hex(&input.claim_secret, 64) || !hex(&input.request_id, 32) {
                return failure("invalid_request");
            }
            match p.claim(&input.request_id, &input.claim_secret, now) {
                Ok(Some((session_id, capability))) => json(
                    StatusCode::OK,
                    Claimed {
                        version: 1,
                        session_id,
                        capability,
                        expires_in_ms: 600000,
                    },
                ),
                Ok(None) => json(
                    StatusCode::ACCEPTED,
                    Waiting {
                        version: 1,
                        state: "pending",
                    },
                ),
                Err(code) => failure(code),
            }
        }
        "/host/session/revoke" => {
            if !serde_json::from_slice::<Revoke>(&body).is_ok_and(|v| v.version == 1) {
                return failure("invalid_request");
            }
            if p.authorized(&token, now).is_none() {
                return failure("unauthorized");
            }
            p.session = None;
            response(StatusCode::NO_CONTENT, Bytes::new(), "application/json")
        }
        "/probe" => {
            let Some(id) = p.authorized(&token, now) else {
                return failure("unauthorized");
            };
            if body == b"status" {
                state.status_invocations.fetch_add(1, Ordering::SeqCst);
                json(
                    StatusCode::OK,
                    StatusReport {
                        protocol_version: 1,
                        agent_version: env!("CARGO_PKG_VERSION").into(),
                        session_id: id,
                        lifecycle: ServingState::Running,
                        capabilities: [DiagnosticOperation::Probe, DiagnosticOperation::Status],
                    },
                )
            } else if body == b"probe" {
                state.invocations.fetch_add(1, Ordering::SeqCst);
                response(StatusCode::OK, "probe_ok", "text/plain; charset=utf-8")
            } else {
                failure("invalid_request")
            }
        }
        _ => failure("invalid_request"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn consent_single_use_rotation_expiry_and_revoke() {
        let now = Instant::now();
        let mut p = Pairing::default();
        let secret = "a".repeat(64);
        let id = p.start(secret.clone(), now).unwrap();
        assert!(p.claim(&id, &secret, now).unwrap().is_none());
        assert!(!p.command("approve wrong", now));
        assert!(p.command(&format!("approve {id}"), now));
        let (_, token) = p.claim(&id, &secret, now).unwrap().unwrap();
        assert!(p.claim(&id, &secret, now).is_err());
        assert!(p.authorized(token.as_bytes(), now).is_some());
        let next = p.start(secret.clone(), now).unwrap();
        p.command(&format!("approve {next}"), now);
        let (_, new) = p.claim(&next, &secret, now).unwrap().unwrap();
        assert!(p.authorized(token.as_bytes(), now).is_none());
        assert!(p.authorized(new.as_bytes(), now + SESSION_TTL).is_none());
        let id = p.start(secret.clone(), now + SESSION_TTL).unwrap();
        p.command(&format!("approve {id}"), now + SESSION_TTL);
        let (_, token) = p.claim(&id, &secret, now + SESSION_TTL).unwrap().unwrap();
        p.command("revoke", now + SESSION_TTL);
        assert!(p.authorized(token.as_bytes(), now + SESSION_TTL).is_none());
    }
    #[test]
    fn pending_limits_and_wrong_secrets_fail_closed() {
        let now = Instant::now();
        let mut p = Pairing::default();
        let secret = "a".repeat(64);
        let id = p.start(secret.clone(), now).unwrap();
        assert_eq!(p.start(secret.clone(), now).unwrap_err(), "pair_busy");
        assert_eq!(p.start(secret.clone(), now).unwrap_err(), "pair_busy");
        assert_eq!(p.start(secret.clone(), now).unwrap_err(), "rate_limited");
        for _ in 0..10 {
            assert_eq!(
                p.claim(&id, &"b".repeat(64), now).unwrap_err(),
                "unauthorized"
            );
        }
        assert!(p.pending.is_none());
        let id = p.start(secret.clone(), now + PAIR_TTL).unwrap();
        for _ in 0..30 {
            assert!(p.claim(&id, &secret, now + PAIR_TTL).unwrap().is_none());
        }
        assert_eq!(
            p.claim(&id, &secret, now + PAIR_TTL).unwrap_err(),
            "rate_limited"
        );
        assert!(p.pending.is_none());
    }
    #[test]
    fn pending_expiry_denial_and_strict_input() {
        let now = Instant::now();
        let mut p = Pairing::default();
        let secret = "a".repeat(64);
        let id = p.start(secret.clone(), now).unwrap();
        assert!(!p.command(&format!("approve {id}"), now + PAIR_TTL));
        assert!(p.pending.is_none());
        let id = p.start(secret, now + PAIR_TTL).unwrap();
        assert!(p.command(&format!("deny {id}"), now + PAIR_TTL));
        assert!(p.pending.is_none());
        for text in [
            "{}",
            "{\"version\":1,\"version\":1,\"claim_secret\":\"a\"}",
            "{\"version\":1,\"claim_secret\":\"a\",\"extra\":1}",
            "{\"version\":-1,\"claim_secret\":\"a\"}",
        ] {
            assert!(serde_json::from_str::<Start>(text).is_err());
        }
        assert!(!hex(&"A".repeat(64), 64));
        assert!(!hex("a", 64));
    }
    #[test]
    fn concurrent_claim_has_exactly_one_winner() {
        let now = Instant::now();
        let mut p = Pairing::default();
        let secret = "a".repeat(64);
        let id = p.start(secret.clone(), now).unwrap();
        p.command(&format!("approve {id}"), now);
        let p = Arc::new(Mutex::new(p));
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let tasks: Vec<_> = (0..2)
            .map(|_| {
                let p = p.clone();
                let barrier = barrier.clone();
                let id = id.clone();
                let secret = secret.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    p.lock()
                        .unwrap()
                        .claim(&id, &secret, now)
                        .is_ok_and(|v| v.is_some())
                })
            })
            .collect();
        barrier.wait();
        assert_eq!(
            tasks
                .into_iter()
                .filter(|t| t.thread().id() != std::thread::current().id())
                .map(|t| usize::from(t.join().unwrap()))
                .sum::<usize>(),
            1
        );
    }
    #[tokio::test]
    async fn exclusive_listener_rejects_reuse_and_ordinary_bind() {
        use std::os::windows::io::AsRawSocket;
        use windows_sys::Win32::Networking::WinSock::*;
        let listener = windows::bind(0).unwrap();
        let addr = listener.local_addr().unwrap();
        assert!(TcpListener::bind(addr).await.is_err());
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        let on = 1i32;
        // SAFETY: borrowed live socket and synchronous valid option buffer.
        assert_eq!(
            unsafe {
                setsockopt(
                    socket.as_raw_socket() as usize,
                    SOL_SOCKET,
                    SO_REUSEADDR,
                    (&on as *const i32).cast(),
                    4,
                )
            },
            0
        );
        assert!(socket.bind(addr).is_err());
        drop(listener);
    }
    #[test]
    fn cng_hash_known_bytes() {
        assert_eq!(
            assets::hex(&windows::digest(b"abc").unwrap()),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}

#[cfg(test)]
mod http_tests;
