//! SPIKE-08A: a diagnostic boundary, not a notebook execution service.

#[cfg(all(windows, feature = "lean-spike"))]
pub mod lean_spike;

#[cfg(all(windows, feature = "python-spike"))]
pub mod python_spike;
#[cfg(all(windows, feature = "subprocess-spike"))]
pub mod subprocess;

use std::{
    convert::Infallible,
    future::Future,
    io,
    net::{Ipv4Addr, SocketAddr},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use http_body_util::{BodyExt, Full};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header::{HeaderMap, HeaderValue},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use tokio::{net::TcpListener, sync::Semaphore, task::JoinSet, time::timeout};

pub const MAX_BODY_BYTES: usize = 1024;
pub const MAX_CONNECTIONS: usize = 8;
pub const CONNECTION_TIMEOUT: Duration = Duration::from_secs(5);
pub const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);

// Deliberately has no Debug implementation. Never put this in errors or logs.
struct Capability(String);

impl Capability {
    fn generate() -> io::Result<Self> {
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| io::Error::other("session entropy unavailable"))?;
        let mut encoded = String::with_capacity(64);
        const HEX: &[u8; 16] = b"0123456789abcdef";
        for byte in bytes {
            encoded.push(HEX[usize::from(byte >> 4)] as char);
            encoded.push(HEX[usize::from(byte & 15)] as char);
        }
        Ok(Self(encoded))
    }

    fn matches(&self, candidate: &[u8]) -> bool {
        // Fixed-length full comparison; no prefix-dependent early exit.
        if candidate.len() != self.0.len() {
            return false;
        }
        candidate
            .iter()
            .zip(self.0.bytes())
            .fold(0, |diff, (a, b)| diff | (a ^ b))
            == 0
    }
}

struct State {
    host: String,
    origin: String,
    capability: Capability,
    invocations: AtomicUsize,
    active: AtomicUsize,
}

/// In-process diagnostic observer. It is never available over HTTP.
#[derive(Clone)]
pub struct Diagnostics(Arc<State>);

impl Diagnostics {
    pub fn invocations(&self) -> usize {
        self.0.invocations.load(Ordering::SeqCst)
    }

    pub fn active_connections(&self) -> usize {
        self.0.active.load(Ordering::SeqCst)
    }

    /// Explicit in-memory handoff for test/diagnostic harnesses only.
    /// The caller must not log, persist, or place this value in a URL/argument.
    pub fn capability(&self) -> &str {
        &self.0.capability.0
    }
}

pub struct Agent {
    listener: TcpListener,
    state: Arc<State>,
}

impl Agent {
    /// A port is the only binding option: arbitrary interfaces are impossible.
    pub async fn bind(port: u16) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let host = listener.local_addr()?.to_string();
        let state = Arc::new(State {
            origin: format!("http://{host}"),
            host,
            capability: Capability::generate()?,
            invocations: AtomicUsize::new(0),
            active: AtomicUsize::new(0),
        });
        Ok(Self { listener, state })
    }

    pub fn address(&self) -> io::Result<SocketAddr> {
        self.listener.local_addr()
    }

    pub fn diagnostics(&self) -> Diagnostics {
        Diagnostics(Arc::clone(&self.state))
    }

    pub async fn serve(self, shutdown: impl Future<Output = ()>) -> io::Result<()> {
        let permits = Arc::new(Semaphore::new(MAX_CONNECTIONS));
        let mut tasks = JoinSet::new();
        tokio::pin!(shutdown);
        let result = loop {
            tokio::select! {
                biased;
                () = &mut shutdown => break Ok(()),
                Some(_) = tasks.join_next(), if !tasks.is_empty() => {},
                accepted = self.listener.accept() => {
                    let (socket, _) = match accepted {
                        Ok(pair) => pair,
                        Err(error) => break Err(error),
                    };
                    // Reject excess connections immediately, without allocating tasks.
                    let Ok(permit) = Arc::clone(&permits).try_acquire_owned() else {
                        drop(socket);
                        continue;
                    };
                    self.state.active.fetch_add(1, Ordering::SeqCst);
                    let active = ActiveConnection(Arc::clone(&self.state));
                    let state = Arc::clone(&self.state);
                    tasks.spawn(async move {
                        let _permit = permit;
                        let _active = active;
                        let service = service_fn(move |request| handle(request, Arc::clone(&state)));
                        let mut http = http1::Builder::new();
                        http.keep_alive(false).max_headers(32).max_buf_size(8192);
                        // Covers headers, streamed body, response, idle/slow clients.
                        // Dropping the connection on expiry releases its socket/permit.
                        let _ = timeout(CONNECTION_TIMEOUT,
                            http.serve_connection(TokioIo::new(socket), service)).await;
                    });
                }
            }
        };
        drop(self.listener); // Stop accepting before draining existing requests.
        if timeout(SHUTDOWN_TIMEOUT, async {
            while tasks.join_next().await.is_some() {}
        })
        .await
        .is_err()
        {
            tasks.abort_all();
            while tasks.join_next().await.is_some() {}
        }
        result
    }
}

struct ActiveConnection(Arc<State>);

impl Drop for ActiveConnection {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::SeqCst);
    }
}

fn one_header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a HeaderValue> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?;
    values.next().is_none().then_some(value)
}

fn exact_header(headers: &HeaderMap, name: &str, expected: &str) -> bool {
    one_header(headers, name).is_some_and(|value| value.as_bytes() == expected.as_bytes())
}

fn response(
    status: StatusCode,
    body: &'static str,
    content_type: &'static str,
) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::new(Bytes::from_static(body.as_bytes())));
    *response.status_mut() = status;
    for (name, value) in [
        ("content-type", content_type),
        ("cache-control", "no-store"),
        ("referrer-policy", "no-referrer"),
        ("x-content-type-options", "nosniff"),
        (
            "content-security-policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        ),
    ] {
        response
            .headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    response
}

fn error(status: StatusCode, code: &'static str) -> Response<Full<Bytes>> {
    response(status, code, "text/plain; charset=utf-8")
}

async fn handle(
    mut request: Request<Incoming>,
    state: Arc<State>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    // No reverse proxy, absolute-form target, query or forwarded-host support.
    if request.uri().authority().is_some()
        || request.uri().query().is_some()
        || !exact_header(request.headers(), "host", &state.host)
    {
        return Ok(error(StatusCode::FORBIDDEN, "invalid_host_or_target"));
    }

    // Public, immutable diagnostic assets contain no secrets and no operations.
    // A same-origin GET navigation normally has no Origin header.
    if request.method() == Method::GET {
        let asset = match request.uri().path() {
            "/" => Some((
                include_str!("../tests/fixtures/diagnostic.html"),
                "text/html; charset=utf-8",
            )),
            "/diagnostic.js" => Some((
                include_str!("../tests/fixtures/diagnostic.js"),
                "text/javascript; charset=utf-8",
            )),
            "/diagnostic.css" => Some((
                include_str!("../tests/fixtures/diagnostic.css"),
                "text/css; charset=utf-8",
            )),
            _ => None,
        };
        if let Some((body, content_type)) = asset {
            return Ok(response(StatusCode::OK, body, content_type));
        }
    }
    if request.uri().path() != "/probe" {
        return Ok(error(StatusCode::NOT_FOUND, "not_found"));
    }
    if request.method() != Method::POST {
        return Ok(error(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed"));
    }
    if !exact_header(request.headers(), "origin", &state.origin) {
        return Ok(error(StatusCode::FORBIDDEN, "invalid_origin"));
    }
    if !one_header(request.headers(), "x-session-capability")
        .is_some_and(|value| state.capability.matches(value.as_bytes()))
    {
        return Ok(error(StatusCode::UNAUTHORIZED, "invalid_capability"));
    }
    if !exact_header(request.headers(), "content-type", "text/plain") {
        return Ok(error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_content_type",
        ));
    }
    if request.headers().contains_key("content-encoding") {
        return Ok(error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "encoding_not_supported",
        ));
    }
    if request
        .headers()
        .get("content-length")
        .and_then(|value| value.to_str().ok()?.parse::<u64>().ok())
        .is_some_and(|length| length > MAX_BODY_BYTES as u64)
    {
        return Ok(error(StatusCode::PAYLOAD_TOO_LARGE, "body_too_large"));
    }
    let mut body = Vec::new();
    while let Some(frame) = request.body_mut().frame().await {
        let Ok(frame) = frame else {
            return Ok(error(StatusCode::BAD_REQUEST, "invalid_body"));
        };
        let Ok(data) = frame.into_data() else {
            return Ok(error(StatusCode::BAD_REQUEST, "trailers_not_supported"));
        };
        if data.len() > MAX_BODY_BYTES - body.len() {
            return Ok(error(StatusCode::PAYLOAD_TOO_LARGE, "body_too_large"));
        }
        body.extend_from_slice(&data);
    }
    if body != b"probe" {
        return Ok(error(StatusCode::BAD_REQUEST, "invalid_probe_body"));
    }
    // This is the entire protected operation. All checks above precede it.
    state.invocations.fetch_add(1, Ordering::SeqCst);
    Ok(response(
        StatusCode::OK,
        "probe_ok",
        "text/plain; charset=utf-8",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capability_format_and_matching() {
        let capability = Capability::generate().unwrap();
        assert_eq!(capability.0.len(), 64);
        assert!(capability.0.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert!(capability.matches(capability.0.as_bytes()));
        assert!(!capability.matches(b""));
        assert!(!capability.matches(&[b'z'; 64]));
        assert!(!capability.matches(Capability::generate().unwrap().0.as_bytes()));
    }

    #[test]
    fn duplicate_and_noncanonical_headers_rejected() {
        let mut headers = HeaderMap::new();
        headers.insert("origin", HeaderValue::from_static("http://127.0.0.1:1234"));
        assert!(exact_header(&headers, "origin", "http://127.0.0.1:1234"));
        assert!(!exact_header(&headers, "origin", "http://127.0.0.1:1235"));
        headers.append("origin", HeaderValue::from_static("http://127.0.0.1:1234"));
        assert!(!exact_header(&headers, "origin", "http://127.0.0.1:1234"));
    }
}
