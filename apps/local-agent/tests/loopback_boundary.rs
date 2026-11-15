use notebook_local_agent::{
    Agent, CONNECTION_TIMEOUT, Diagnostics, MAX_CONNECTIONS, SHUTDOWN_TIMEOUT,
};
use std::{io, net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::oneshot,
    task::JoinHandle,
    time::{Instant, timeout},
};

#[cfg(all(windows, feature = "subprocess-spike"))]
#[tokio::test]
async fn authorization_stays_intact_during_diagnostic_run() {
    use notebook_local_agent::subprocess::{Reason, Scenario, Supervisor};
    let server = Running::start().await;
    server
        .rejected(&server.request().replace("/probe", "/python"), 404)
        .await;
    server
        .rejected(&server.request().replace("/probe", "/lean"), 404)
        .await;
    let mut supervisor = Supervisor::default();
    let run = supervisor.start(Scenario::Stubborn).unwrap();
    let started = Instant::now();
    while run.output().is_empty() {
        assert!(started.elapsed() < Duration::from_secs(3));
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    server
        .rejected(
            &server.request().replace(
                &format!("Origin: http://{}", server.address),
                "Origin: https://hostile.invalid",
            ),
            403,
        )
        .await;
    server
        .rejected(
            &server
                .request()
                .replace(server.diagnostics.capability(), "wrong"),
            401,
        )
        .await;
    server
        .rejected(&server.request().replace("/probe", "/execute"), 404)
        .await;
    assert!(
        server
            .exchange(&server.request())
            .await
            .starts_with("HTTP/1.1 200")
    );
    assert_eq!(server.diagnostics.invocations(), 1);
    run.cancel();
    assert!(supervisor.shutdown());
    assert_eq!(run.wait(Duration::ZERO).unwrap().reason, Reason::Cancelled);
    server.stop().await;
}

struct Running {
    address: SocketAddr,
    diagnostics: Diagnostics,
    stop: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<io::Result<()>>>,
}

impl Running {
    async fn start() -> Self {
        let agent = Agent::bind(0).await.unwrap();
        let address = agent.address().unwrap();
        let diagnostics = agent.diagnostics();
        let (stop, stopped) = oneshot::channel();
        let task = tokio::spawn(agent.serve(async {
            let _ = stopped.await;
        }));
        Self {
            address,
            diagnostics,
            stop: Some(stop),
            task: Some(task),
        }
    }

    fn headers(&self) -> String {
        format!(
            "Host: {}\r\nOrigin: http://{}\r\nX-Session-Capability: {}\r\nContent-Type: text/plain\r\n",
            self.address,
            self.address,
            self.diagnostics.capability()
        )
    }

    fn request(&self) -> String {
        format!(
            "POST /probe HTTP/1.1\r\n{}Content-Length: 5\r\n\r\nprobe",
            self.headers()
        )
    }

    async fn exchange(&self, request: &str) -> String {
        let mut socket = TcpStream::connect(self.address).await.unwrap();
        socket.write_all(request.as_bytes()).await.unwrap();
        read_closed(&mut socket).await
    }

    async fn rejected(&self, request: &str, status: u16) {
        let response = self.exchange(request).await;
        assert!(
            response.starts_with(&format!("HTTP/1.1 {status}")),
            "unexpected rejection status"
        );
        assert!(
            !response.contains(self.diagnostics.capability()),
            "secret in response"
        );
        assert!(
            !response
                .to_lowercase()
                .contains("access-control-allow-origin")
        );
        assert_eq!(self.diagnostics.invocations(), 0);
        assert_eq!(self.diagnostics.status_invocations(), 0);
    }

    async fn stop(mut self) {
        let _ = self.stop.take().unwrap().send(());
        timeout(
            SHUTDOWN_TIMEOUT + Duration::from_secs(2),
            self.task.take().unwrap(),
        )
        .await
        .unwrap()
        .unwrap()
        .unwrap();
        assert_eq!(self.diagnostics.active_connections(), 0);
        assert!(TcpStream::connect(self.address).await.is_err());
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        // Failure paths also release listeners and child connection tasks.
        self.stop.take();
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

async fn read_closed(socket: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    let result = timeout(
        CONNECTION_TIMEOUT + Duration::from_secs(3),
        socket.read_to_end(&mut bytes),
    )
    .await;
    // Windows can report reset instead of EOF when rejecting an unread body.
    match result.unwrap() {
        Ok(_) => {}
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionAborted
            ) => {}
        Err(error) => panic!("unexpected socket error: {:?}", error.kind()),
    }
    String::from_utf8(bytes).unwrap()
}

async fn active(server: &Running, count: usize) {
    timeout(Duration::from_secs(2), async {
        while server.diagnostics.active_connections() != count {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn authorized_probe_and_public_fixture_are_distinct() {
    let server = Running::start().await;
    assert_eq!(server.address.ip(), std::net::Ipv4Addr::LOCALHOST);
    assert_ne!(server.address.port(), 0);
    let fixture = server
        .exchange(&format!(
            "GET / HTTP/1.1\r\nHost: {}\r\n\r\n",
            server.address
        ))
        .await;
    assert!(fixture.starts_with("HTTP/1.1 200"));
    assert!(fixture.contains("diagnostic only"));
    assert!(!fixture.contains(server.diagnostics.capability()));
    assert_eq!(server.diagnostics.invocations(), 0);
    let result = server.exchange(&server.request()).await;
    assert!(result.starts_with("HTTP/1.1 200"));
    assert!(result.ends_with("probe_ok"));
    assert_eq!(server.diagnostics.invocations(), 1);
    // IPv4 binding must not silently expose an IPv6 listener.
    assert!(
        TcpStream::connect((std::net::Ipv6Addr::LOCALHOST, server.address.port()))
            .await
            .is_err()
    );
    server.stop().await;
}

#[tokio::test]
async fn missing_wrong_and_duplicate_capabilities_do_not_invoke() {
    let server = Running::start().await;
    let header = format!(
        "X-Session-Capability: {}\r\n",
        server.diagnostics.capability()
    );
    for replacement in [
        String::new(),
        "X-Session-Capability: wrong\r\n".into(),
        format!("{header}{header}"),
    ] {
        server
            .rejected(&server.request().replace(&header, &replacement), 401)
            .await;
    }
    server.stop().await;
}

#[tokio::test]
async fn all_unapproved_origin_forms_do_not_invoke_even_with_valid_capability() {
    let server = Running::start().await;
    let origin = format!("Origin: http://{}\r\n", server.address);
    let alternatives = [
        String::new(),
        "Origin: null\r\n".into(),
        "Origin: \r\n".into(),
        "Origin: https://attacker.invalid\r\n".into(),
        format!("Origin: http://localhost:{}\r\n", server.address.port()),
        format!("Origin: https://{}\r\n", server.address),
        "Origin: http://127.0.0.1:0\r\n".into(),
        format!("Origin: http://{}/\r\n", server.address),
        format!("Origin: http://user@{}\r\n", server.address),
        format!("Origin: http://{}.attacker.invalid\r\n", server.address),
        format!(
            "Origin: http://{} https://attacker.invalid\r\n",
            server.address
        ),
        format!("{origin}{origin}"),
        "Origin: not-a-url\r\n".into(),
    ];
    for alternative in alternatives {
        server
            .rejected(&server.request().replace(&origin, &alternative), 403)
            .await;
    }
    server.stop().await;
}

#[tokio::test]
async fn host_rebinding_and_proxy_tricks_do_not_invoke() {
    let server = Running::start().await;
    let host = format!("Host: {}\r\n", server.address);
    for alternative in [
        String::new(),
        "Host: attacker.invalid\r\n".into(),
        format!(
            "Host: rebinding.attacker.invalid:{}\r\n",
            server.address.port()
        ),
        format!("Host: localhost:{}\r\n", server.address.port()),
        "Host: 127.0.0.1:0\r\n".into(),
        format!(
            "Host: 127.0.0.1:{}@attacker.invalid\r\n",
            server.address.port()
        ),
        format!(
            "Host: attacker.invalid\r\nX-Forwarded-Host: {}\r\n",
            server.address
        ),
    ] {
        server
            .rejected(&server.request().replace(&host, &alternative), 403)
            .await;
    }
    // HTTP parser is allowed to reject duplicate Host before our policy does.
    let duplicate = server
        .exchange(&server.request().replace(&host, &format!("{host}{host}")))
        .await;
    assert!(duplicate.starts_with("HTTP/1.1 400") || duplicate.starts_with("HTTP/1.1 403"));
    assert_eq!(server.diagnostics.invocations(), 0);
    server
        .rejected(
            &server
                .request()
                .replace("/probe HTTP", "http://attacker.invalid/probe HTTP"),
            403,
        )
        .await;
    server
        .rejected(
            &server
                .request()
                .replace("/probe HTTP", "/probe?token=not-a-secret HTTP"),
            403,
        )
        .await;
    server.stop().await;
}

#[tokio::test]
async fn cors_preflight_simple_form_and_unsupported_methods_do_not_invoke() {
    let server = Running::start().await;
    let preflight = format!(
        "OPTIONS /probe HTTP/1.1\r\nHost: {}\r\nOrigin: https://attacker.invalid\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: x-session-capability\r\n\r\n",
        server.address
    );
    server.rejected(&preflight, 405).await;
    let form = format!(
        "POST /probe HTTP/1.1\r\nHost: {}\r\nOrigin: https://attacker.invalid\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 5\r\n\r\nx=yes",
        server.address
    );
    server.rejected(&form, 403).await;
    server
        .rejected(&server.request().replacen("POST", "GET", 1), 405)
        .await;
    server
        .rejected(
            &server.request().replace("/probe HTTP", "/execute HTTP"),
            404,
        )
        .await;
    server.stop().await;
}

#[tokio::test]
async fn oversize_fixed_and_chunked_bodies_do_not_invoke() {
    let server = Running::start().await;
    // Reject a declared oversized body without waiting for it to arrive.
    server
        .rejected(
            &format!(
                "POST /probe HTTP/1.1\r\n{}Content-Length: 1025\r\n\r\n",
                server.headers()
            ),
            413,
        )
        .await;
    server.rejected(&format!("POST /probe HTTP/1.1\r\n{}Transfer-Encoding: chunked\r\n\r\n401\r\n{}\r\n0\r\n\r\n", server.headers(), "x".repeat(1025)), 413).await;
    // Multiple individually-small chunks must also obey the aggregate limit.
    server.rejected(&format!("POST /probe HTTP/1.1\r\n{}Transfer-Encoding: chunked\r\n\r\n200\r\n{}\r\n201\r\n{}\r\n0\r\n\r\n", server.headers(), "x".repeat(512), "x".repeat(513)), 413).await;
    server.stop().await;
}

#[tokio::test]
async fn invalid_bodies_encodings_and_trailers_do_not_invoke() {
    let server = Running::start().await;
    server
        .rejected(
            &server.request().replace("\r\n\r\nprobe", "\r\n\r\nwrong"),
            400,
        )
        .await;
    server
        .rejected(
            &server.request().replace("text/plain", "application/json"),
            415,
        )
        .await;
    server
        .rejected(
            &server.request().replace(
                "Content-Length: 5",
                "Content-Encoding: gzip\r\nContent-Length: 5",
            ),
            415,
        )
        .await;
    server.rejected(&format!("POST /probe HTTP/1.1\r\n{}Transfer-Encoding: chunked\r\n\r\n5\r\nprobe\r\n0\r\nX-Trailer: ignored\r\n\r\n", server.headers()), 400).await;
    server.stop().await;
}

#[tokio::test]
async fn malformed_http_and_header_limits_do_not_invoke() {
    let server = Running::start().await;
    for request in [
        server
            .request()
            .replace("Content-Length: 5", "Content-Length: nope"),
        server.request().replace("Origin:", "Invalid Header:"),
        server.request().replace(
            "Content-Length: 5",
            "Content-Length: 5\r\nContent-Length: 6",
        ),
        server.request().replace(
            "Content-Length: 5",
            &format!("X-Large: {}\r\nContent-Length: 5", "x".repeat(9000)),
        ),
        server.request().replace(
            "Content-Length: 5",
            &format!("{}Content-Length: 5", "X-A: a\r\n".repeat(40)),
        ),
    ] {
        let response = server.exchange(&request).await;
        assert!(response.is_empty() || response.starts_with("HTTP/1.1 4"));
        assert_eq!(server.diagnostics.invocations(), 0);
    }
    server.stop().await;
}

#[tokio::test]
async fn previous_session_capability_fails_with_new_host_and_origin() {
    let first = Running::start().await;
    let old_capability = first.diagnostics.capability().to_owned();
    first.stop().await;
    let second = Running::start().await;
    assert!(old_capability != second.diagnostics.capability());
    second
        .rejected(
            &second
                .request()
                .replace(second.diagnostics.capability(), &old_capability),
            401,
        )
        .await;
    assert!(
        second
            .exchange(&second.request())
            .await
            .starts_with("HTTP/1.1 200")
    );
    assert_eq!(second.diagnostics.invocations(), 1);
    second.stop().await;
}

#[tokio::test]
async fn idle_headers_and_slow_body_expire_without_invoking() {
    let server = Running::start().await;
    let mut idle = TcpStream::connect(server.address).await.unwrap();
    let mut headers = TcpStream::connect(server.address).await.unwrap();
    headers
        .write_all(b"POST /probe HTTP/1.1\r\nHost:")
        .await
        .unwrap();
    let mut body = TcpStream::connect(server.address).await.unwrap();
    body.write_all(
        format!(
            "POST /probe HTTP/1.1\r\n{}Content-Length: 5\r\n\r\np",
            server.headers()
        )
        .as_bytes(),
    )
    .await
    .unwrap();
    active(&server, 3).await;
    let start = Instant::now();
    let (idle_result, headers_result, body_result) = tokio::join!(
        read_closed(&mut idle),
        read_closed(&mut headers),
        read_closed(&mut body)
    );
    assert!(
        !idle_result.contains("200 OK")
            && !headers_result.contains("200 OK")
            && !body_result.contains("200 OK")
    );
    assert!(start.elapsed() < CONNECTION_TIMEOUT + Duration::from_secs(2));
    assert_eq!(server.diagnostics.invocations(), 0);
    active(&server, 0).await;
    assert!(
        server
            .exchange(&server.request())
            .await
            .starts_with("HTTP/1.1 200")
    );
    server.stop().await;
}

#[tokio::test]
async fn concurrency_is_bounded_and_recovers() {
    let server = Running::start().await;
    let mut held = Vec::new();
    for _ in 0..MAX_CONNECTIONS {
        held.push(TcpStream::connect(server.address).await.unwrap());
    }
    active(&server, MAX_CONNECTIONS).await;
    let mut excess = TcpStream::connect(server.address).await.unwrap();
    assert!(
        timeout(Duration::from_secs(1), read_closed(&mut excess))
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(server.diagnostics.active_connections(), MAX_CONNECTIONS);
    assert_eq!(server.diagnostics.invocations(), 0);
    drop(held);
    active(&server, 0).await;
    assert!(
        server
            .exchange(&server.request())
            .await
            .starts_with("HTTP/1.1 200")
    );
    server.stop().await;
}

#[tokio::test]
async fn graceful_shutdown_drains_a_valid_request_and_releases_port() {
    let mut server = Running::start().await;
    let mut socket = TcpStream::connect(server.address).await.unwrap();
    socket
        .write_all(
            format!(
                "POST /probe HTTP/1.1\r\n{}Content-Length: 5\r\n\r\np",
                server.headers()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    active(&server, 1).await;
    let _ = server.stop.take().unwrap().send(());
    socket.write_all(b"robe").await.unwrap();
    assert!(read_closed(&mut socket).await.starts_with("HTTP/1.1 200"));
    server.task.take().unwrap().await.unwrap().unwrap();
    assert_eq!(server.diagnostics.invocations(), 1);
    assert_eq!(server.diagnostics.active_connections(), 0);
    assert!(TcpStream::connect(server.address).await.is_err());
    let rebound = Agent::bind(server.address.port()).await.unwrap();
    assert_eq!(rebound.address().unwrap(), server.address);
}

#[tokio::test]
async fn shutdown_bounds_drain_of_stalled_clients() {
    let mut server = Running::start().await;
    let mut socket = TcpStream::connect(server.address).await.unwrap();
    active(&server, 1).await;
    let observer = server.diagnostics.clone();
    let start = Instant::now();
    let _ = server.stop.take().unwrap().send(());
    timeout(
        SHUTDOWN_TIMEOUT + Duration::from_secs(1),
        server.task.take().unwrap(),
    )
    .await
    .unwrap()
    .unwrap()
    .unwrap();
    assert!(start.elapsed() < SHUTDOWN_TIMEOUT + Duration::from_secs(1));
    assert!(read_closed(&mut socket).await.is_empty());
    assert_eq!(observer.invocations(), 0);
    assert_eq!(observer.active_connections(), 0);
    assert!(TcpStream::connect(server.address).await.is_err());
}

#[tokio::test]
async fn occupied_port_fails_without_fallback() {
    let server = Running::start().await;
    assert!(Agent::bind(server.address.port()).await.is_err());
    server.stop().await;
}

#[test]
fn diagnostic_export_refuses_non_pipe_output() {
    // NUL is a character device, not a pipe; no capability may be written.
    #[cfg(all(windows, feature = "subprocess-spike"))]
    let creation = notebook_local_agent::subprocess::diagnostics::process_creation_guard();
    let child = std::process::Command::new(env!("CARGO_BIN_EXE_notebook-local-agent"))
        .arg("--diagnostic-pipe")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    #[cfg(all(windows, feature = "subprocess-spike"))]
    drop(creation);
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .starts_with("agent_failed:")
    );
}

#[tokio::test]
async fn status_is_bounded_repeatable_and_restart_scoped() {
    let server = Running::start().await;
    let request = server
        .request()
        .replace("Content-Length: 5", "Content-Length: 6")
        .replace("\r\n\r\nprobe", "\r\n\r\nstatus");
    let mut first = String::new();
    for _ in 0..64 {
        let response = server.exchange(&request).await;
        assert!(response.starts_with("HTTP/1.1 200"));
        assert!(!response.contains(server.diagnostics.capability()));
        assert!(response.contains("cache-control: no-store"));
        let body = response.split("\r\n\r\n").nth(1).unwrap();
        assert!(body.len() <= notebook_local_agent::MAX_STATUS_BYTES);
        let json: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(json.as_object().unwrap().len(), 5);
        assert_eq!(json["protocol_version"], 1);
        assert_eq!(json["agent_version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(json["lifecycle"], "running");
        assert_eq!(json["capabilities"], serde_json::json!(["probe", "status"]));
        let id = json["session_id"].as_str().unwrap();
        assert_eq!(id.len(), 64);
        assert!(id.bytes().all(|b| b.is_ascii_hexdigit()));
        if first.is_empty() {
            first = body.to_owned();
        } else {
            assert_eq!(body, first);
        }
        active(&server, 0).await;
    }
    assert_eq!(server.diagnostics.invocations(), 0);
    assert_eq!(server.diagnostics.status_invocations(), 64);
    let old = server.diagnostics.capability().to_owned();
    server.stop().await;
    let next = Running::start().await;
    let request = next
        .request()
        .replace("Content-Length: 5", "Content-Length: 6")
        .replace("\r\n\r\nprobe", "\r\n\r\nstatus");
    next.rejected(&request.replace(next.diagnostics.capability(), &old), 401)
        .await;
    assert_eq!(next.diagnostics.status_invocations(), 0);
    let response = next.exchange(&request).await;
    assert_ne!(response.split("\r\n\r\n").nth(1).unwrap(), first);
    next.stop().await;
}

#[tokio::test]
async fn status_rejects_unauthorized_and_malformed_requests_without_invocation() {
    let server = Running::start().await;
    let other = Running::start().await;
    let request = server
        .request()
        .replace("Content-Length: 5", "Content-Length: 6")
        .replace("\r\n\r\nprobe", "\r\n\r\nstatus");
    let origin = format!("Origin: http://{}\r\n", server.address);
    let host = format!("Host: {}\r\n", server.address);
    let capability = format!(
        "X-Session-Capability: {}\r\n",
        server.diagnostics.capability()
    );
    for value in [
        "".to_string(),
        "Origin: null\r\n".into(),
        "Origin: invalid\r\n".into(),
        "Origin: https://attacker.invalid\r\n".into(),
        format!("Origin: http://localhost:{}\r\n", server.address.port()),
        format!("{origin}{origin}"),
    ] {
        server
            .rejected(&request.replace(&origin, &value), 403)
            .await;
    }
    for value in [
        "",
        "Host: hostile.invalid\r\n",
        "Host: rebinding.invalid\r\n",
        "Host: 127.0.0.1:0\r\n",
    ] {
        server.rejected(&request.replace(&host, value), 403).await;
    }
    for value in [
        String::new(),
        "X-Session-Capability: forged\r\n".into(),
        format!("{capability}{capability}"),
        format!(
            "X-Session-Capability: {}\r\n",
            other.diagnostics.capability()
        ),
    ] {
        server
            .rejected(&request.replace(&capability, &value), 401)
            .await;
    }
    server
        .rejected(&request.replace("/probe HTTP", "/probe?status HTTP"), 403)
        .await;
    server.rejected(&request.replace("POST", "GET"), 405).await;
    server
        .rejected(&request.replace("POST", "OPTIONS"), 405)
        .await;
    server
        .rejected(&request.replace("text/plain", "application/json"), 415)
        .await;
    server
        .rejected(
            &request.replace("Content-Length: 6", "Content-Length: 1025"),
            413,
        )
        .await;
    server
        .rejected(&request.replace("\r\n\r\nstatus", "\r\n\r\nSTATUS"), 400)
        .await;
    assert_eq!(server.diagnostics.status_invocations(), 0);
    other.stop().await;
    server.stop().await;
}

#[tokio::test]
async fn status_during_shutdown_does_not_claim_running() {
    let mut server = Running::start().await;
    let mut socket = TcpStream::connect(server.address).await.unwrap();
    socket
        .write_all(
            format!(
                "POST /probe HTTP/1.1\r\n{}Content-Length: 6\r\n\r\ns",
                server.headers()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    active(&server, 1).await;
    server.stop.take().unwrap().send(()).unwrap();
    timeout(Duration::from_secs(1), async {
        while !server.diagnostics.is_stopping() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    socket.write_all(b"tatus").await.unwrap();
    assert!(read_closed(&mut socket).await.starts_with("HTTP/1.1 503"));
    server.task.take().unwrap().await.unwrap().unwrap();
    assert_eq!(server.diagnostics.status_invocations(), 0);
    assert_eq!(server.diagnostics.active_connections(), 0);
    assert!(TcpStream::connect(server.address).await.is_err());
}
