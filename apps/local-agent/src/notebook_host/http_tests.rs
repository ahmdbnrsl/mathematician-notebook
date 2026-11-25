//! In-process HTTP tests use the real router and exclusive listener; no test route.
use super::*;
use std::{fs, path::PathBuf};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::oneshot,
};

struct Bundle(PathBuf);
impl Bundle {
    fn new() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("host-test-{}", Capability::generate().unwrap().0));
        fs::create_dir_all(&root).unwrap();
        let html = include_bytes!("../../../web/index.html");
        fs::write(root.join("index.html"), html).unwrap();
        let theme = std::str::from_utf8(html)
            .unwrap()
            .split("<script>")
            .nth(1)
            .unwrap()
            .split("</script>")
            .next()
            .unwrap();
        let manifest = serde_json::json!({"version":1,"theme_script":assets::hex(&windows::digest(theme.as_bytes()).unwrap()),"files":[{"path":"index.html","bytes":html.len(),"sha256":assets::hex(&windows::digest(html).unwrap())}]});
        fs::write(root.join("manifest.json"), manifest.to_string()).unwrap();
        Self(root)
    }
}
impl Drop for Bundle {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
struct Running {
    host: Arc<NotebookHost>,
    address: std::net::SocketAddr,
    diagnostics: Diagnostics,
    stop: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<io::Result<()>>,
}
impl Running {
    async fn new() -> Self {
        let bundle = Bundle::new();
        let host = Arc::new(NotebookHost {
            pairing: Arc::default(),
            execution: Default::default(),
            assets: assets::Assets::load(&bundle.0).unwrap(),
        });
        let agent = Agent::from_listener(windows::bind(0).unwrap(), Some(host.clone())).unwrap();
        let address = agent.address().unwrap();
        let diagnostics = agent.diagnostics();
        let (stop, stopped) = oneshot::channel();
        let task = tokio::spawn(agent.serve(async {
            let _ = stopped.await;
        }));
        Self {
            host,
            address,
            diagnostics,
            stop,
            task,
        }
    }
    fn request(&self, path: &str, body: &str, token: &str) -> String {
        format!(
            "POST {path} HTTP/1.1\r\nHost: {}\r\nOrigin: http://{}\r\nSec-Fetch-Site: same-origin\r\nContent-Type: {}\r\nX-Session-Capability: {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            self.address,
            self.address,
            if path == "/probe" {
                "text/plain"
            } else {
                "application/json"
            },
            body.len()
        )
    }
    async fn exchange(&self, request: &str) -> String {
        timeout(Duration::from_secs(7), async {
            let mut socket = TcpStream::connect(self.address).await.unwrap();
            socket.write_all(request.as_bytes()).await.unwrap();
            let mut output = Vec::new();
            socket.read_to_end(&mut output).await.unwrap();
            String::from_utf8(output).unwrap()
        })
        .await
        .unwrap()
    }
    async fn post(&self, path: &str, body: &str, token: &str) -> String {
        self.exchange(&self.request(path, body, token)).await
    }
    async fn pair(&self) -> (String, String, String) {
        let secret = "a".repeat(64);
        let result = self
            .post(
                "/host/pair/start",
                &serde_json::json!({"version":1,"claim_secret":secret}).to_string(),
                "",
            )
            .await;
        assert!(result.starts_with("HTTP/1.1 200"));
        let id = body(&result)["request_id"].as_str().unwrap().to_owned();
        let claim =
            serde_json::json!({"version":1,"request_id":id,"claim_secret":secret}).to_string();
        assert!(
            self.post("/host/pair/claim", &claim, "")
                .await
                .starts_with("HTTP/1.1 202")
        );
        assert!(self.host.command(&format!("approve {id}")));
        let result = self.post("/host/pair/claim", &claim, "").await;
        assert!(result.starts_with("HTTP/1.1 200"));
        let value = body(&result);
        (
            claim,
            value["capability"].as_str().unwrap().into(),
            value["session_id"].as_str().unwrap().into(),
        )
    }
    async fn stop(self) {
        self.stop.send(()).unwrap();
        timeout(Duration::from_secs(4), self.task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(self.diagnostics.active_connections(), 0);
        assert!(TcpStream::connect(self.address).await.is_err());
        assert!(self.host.pairing.lock().unwrap().session.is_none());
    }
}
#[tokio::test]
async fn broken_native_pipe_fences_active_session_and_pending_approval() {
    for close_commands in [true, false] {
        half_close(close_commands).await;
    }
}
async fn half_close(close_commands: bool) {
    use super::consent_wire::{Frame, Kind};
    use std::{fs::File, os::windows::io::OwnedHandle};
    let r = Running::new().await;
    let (commands, writer) = std::io::pipe().unwrap();
    let (mut reader, replies) = std::io::pipe().unwrap();
    let lost = r
        .host
        .native_channel(
            File::from(OwnedHandle::from(commands)),
            File::from(OwnedHandle::from(replies)),
        )
        .unwrap();
    let hello = Frame::read(&mut reader).unwrap();
    assert_eq!(hello.kind, Kind::Hello);
    let (_, token, _) = r.pair().await;
    let secret = "c".repeat(64);
    let start = r
        .post(
            "/host/pair/start",
            &serde_json::json!({"version":1,"claim_secret":secret}).to_string(),
            "",
        )
        .await;
    let id = body(&start)["request_id"].as_str().unwrap().to_owned();
    assert!(r.host.command(&format!("approve {id}")));
    let mut writer = Some(writer);
    let mut reader = Some(reader);
    if close_commands {
        drop(writer.take())
    } else {
        drop(reader.take())
    }
    let claim = serde_json::json!({"version":1,"request_id":id,"claim_secret":secret}).to_string();
    assert!(
        r.post("/host/pair/claim", &claim, "")
            .await
            .starts_with("HTTP/1.1 410")
    );
    assert!(
        r.post("/probe", "status", &token)
            .await
            .starts_with("HTTP/1.1 401")
    );
    // The real manager polls continuously. A lost reply pipe also fences HTTP
    // immediately, even if no command follows. The heartbeat bounds shutdown.
    timeout(Duration::from_secs(7), lost)
        .await
        .unwrap()
        .unwrap();
    assert!(r.host.pairing.lock().unwrap().lost);
    r.stop().await;
}
fn body(r: &str) -> serde_json::Value {
    serde_json::from_str(r.split_once("\r\n\r\n").unwrap().1).unwrap()
}
#[tokio::test]
async fn browser_routes_reject_host_origin_metadata_schema_and_body_attacks() {
    let r = Running::new().await;
    let request = r.request(
        "/host/pair/start",
        &serde_json::json!({"version":1,"claim_secret":"a".repeat(64)}).to_string(),
        "",
    );
    for bad in [
        request.replace(&format!("Host: {}", r.address), "Host: attacker.invalid"),
        request.replace(
            &format!("Host: {}", r.address),
            &format!("Host: localhost:{}", r.address.port()),
        ),
        request.replace(&format!("Origin: http://{}\r\n", r.address), ""),
        request.replace(&format!("Origin: http://{}", r.address), "Origin: null"),
        request.replace(
            &format!("Origin: http://{}", r.address),
            "Origin: https://hostile.invalid",
        ),
        request.replace(
            &format!("Origin: http://{}", r.address),
            &format!(
                "Origin: http://{}\r\nOrigin: http://{}",
                r.address, r.address
            ),
        ),
        request.replace("Sec-Fetch-Site: same-origin\r\n", ""),
        request.replace("Sec-Fetch-Site: same-origin", "Sec-Fetch-Site: cross-site"),
        request.replace("POST /host/pair/start", "OPTIONS /host/pair/start"),
        request.replace("/host/pair/start", "/host/pair/start?token=x"),
        request.replace("application/json", "text/plain"),
        request.replace("Content-Type:", "Content-Encoding: gzip\r\nContent-Type:"),
    ] {
        let result = r.exchange(&bad).await;
        assert!(!result.starts_with("HTTP/1.1 200"));
        assert!(!result.to_lowercase().contains("access-control-allow"));
        assert!(r.host.pairing.lock().unwrap().pending.is_none());
    }
    for input in [
        "{}".to_owned(),
        "{".into(),
        "{\"version\":1,\"version\":1,\"claim_secret\":\"a\"}".into(),
        serde_json::json!({"version":2,"claim_secret":"a".repeat(64)}).to_string(),
        serde_json::json!({"version":1,"claim_secret":"A".repeat(64)}).to_string(),
        serde_json::json!({"version":1,"claim_secret":"a".repeat(64),"extra":0}).to_string(),
        "x".repeat(1025),
    ] {
        assert!(
            r.post("/host/pair/start", &input, "")
                .await
                .starts_with("HTTP/1.1 400")
        );
        assert!(r.host.pairing.lock().unwrap().pending.is_none());
    }
    assert_eq!(r.diagnostics.status_invocations(), 0);
    assert_eq!(r.diagnostics.invocations(), 0);
    r.stop().await;
}
#[tokio::test]
async fn actual_pair_claim_rotation_revoke_and_shutdown() {
    let r = Running::new().await;
    let (claim, token, id) = r.pair().await;
    assert!(
        r.post("/host/pair/claim", &claim, "")
            .await
            .starts_with("HTTP/1.1 410")
    );
    for secret in ["", "forged"] {
        assert!(
            r.post("/probe", "status", secret)
                .await
                .starts_with("HTTP/1.1 401")
        );
    }
    assert!(
        r.exchange(&r.request("/probe", "status", &token).replace(
            "X-Session-Capability:",
            &format!("X-Session-Capability: {token}\r\nX-Session-Capability:")
        ))
        .await
        .starts_with("HTTP/1.1 401")
    );
    assert_eq!(r.diagnostics.status_invocations(), 0);
    let status = r.post("/probe", "status", &token).await;
    assert_eq!(body(&status)["session_id"], id);
    assert!(!status.contains(&token));
    let (_, new, _) = r.pair().await;
    assert!(
        r.post("/probe", "status", &token)
            .await
            .starts_with("HTTP/1.1 401")
    );
    assert!(
        r.post("/host/session/revoke", "{\"version\":1}", &new)
            .await
            .starts_with("HTTP/1.1 204")
    );
    assert!(
        r.post("/probe", "status", &new)
            .await
            .starts_with("HTTP/1.1 401")
    );
    r.stop().await;
    let fresh = Running::new().await;
    assert!(
        fresh
            .post("/probe", "status", &new)
            .await
            .starts_with("HTTP/1.1 401")
    );
    fresh.stop().await;
}
#[tokio::test]
async fn exact_static_allowlist_and_csp() {
    let r = Running::new().await;
    for path in ["/", "/index.html"] {
        let output = r
            .exchange(&format!(
                "GET {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
                r.address
            ))
            .await;
        assert!(output.starts_with("HTTP/1.1 200"));
        assert!(output.contains("script-src 'self' 'sha256-"));
        assert!(output.contains("img-src http://127.0.0.1:5173/brand/;"));
        assert!(output.contains("x-content-type-options: nosniff"));
        assert!(output.contains("cache-control: no-store"));
    }
    for path in [
        "/manifest.json",
        "/missing",
        "/../Cargo.toml",
        "/%2e%2e/Cargo.toml",
        "/assets/../../Cargo.toml",
        "/index.html?token=x",
    ] {
        let output = r
            .exchange(&format!(
                "GET {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
                r.address
            ))
            .await;
        assert!(!output.starts_with("HTTP/1.1 200"));
    }
    r.stop().await;
}
#[test]
fn canonical_shell_id_length_is_bounded() {
    for length in [1, 128, 129] {
        let id = "a".repeat(length);
        for suffix in ["", "/settings"] {
            assert_eq!(
                assets::notebook_shell(&format!("/notebooks/{id}{suffix}")),
                length <= 128
            );
        }
    }
}

#[tokio::test]
async fn canonical_navigations_serve_only_the_verified_public_index() {
    let host = Running::new().await;
    let request = |method: &str, path: &str| {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
            host.address
        )
    };
    let index = host.exchange(&request("GET", "/index.html")).await;
    let (headers, html) = index.split_once("\r\n\r\n").unwrap();
    let policy = headers
        .lines()
        .find(|line| line.starts_with("content-security-policy:"))
        .unwrap();
    for path in [
        "/library",
        "/settings",
        "/notebooks/a_B-9",
        "/notebooks/a_B-9/settings",
    ] {
        let page = host.exchange(&request("GET", path)).await;
        assert!(page.starts_with("HTTP/1.1 200"));
        assert!(page.contains(policy));
        assert_eq!(page.split_once("\r\n\r\n").unwrap().1, html);
        assert!(
            !host
                .exchange(&request("POST", path))
                .await
                .starts_with("HTTP/1.1 200")
        );
    }
    for path in [
        "/unknown",
        "/library/",
        "/Settings",
        "/notebooks/",
        "/notebooks//settings",
        "/notebooks/a/",
        "/notebooks/a/history",
        "/notebooks/a/settings/",
        "/notebooks/a/settings/more",
        "/notebooks/%61",
        "/notebooks/a%2Fb",
        "/notebooks/a.b",
        "/notebooks/a?view=edit",
        "/host/session",
        "/assets/missing.js",
    ] {
        assert!(
            !host
                .exchange(&request("GET", path))
                .await
                .starts_with("HTTP/1.1 200"),
            "{path}"
        );
    }
    host.stop().await;
}

#[test]
fn brand_inventory_allows_only_reviewed_names_and_verified_bytes() {
    let bundle = Bundle::new();
    let brand = bundle.0.join("brand");
    fs::create_dir(&brand).unwrap();
    let manifest = bundle.0.join("manifest.json");
    let mut records: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    let bytes = b"test image bytes";
    for (name, allowed) in [
        ("sigmath-mark.webp", true),
        ("other.webp", false),
        ("payload.js", false),
    ] {
        let path = brand.join(name);
        fs::write(&path, bytes).unwrap();
        records["files"].as_array_mut().unwrap().push(serde_json::json!({
            "path":format!("brand/{name}"),"bytes":bytes.len(),"sha256":assets::hex(&windows::digest(bytes).unwrap())
        }));
        fs::write(&manifest, records.to_string()).unwrap();
        assert_eq!(assets::Assets::load(&bundle.0).is_ok(), allowed);
        fs::write(&path, b"tampered").unwrap();
        assert!(assets::Assets::load(&bundle.0).is_err());
        fs::remove_file(path).unwrap();
        records["files"].as_array_mut().unwrap().pop();
    }
}
#[test]
fn bundle_tampering_missing_extra_hash_and_limits_fail_closed() {
    let b = Bundle::new();
    assert!(assets::Assets::load(&b.0).is_ok());
    let html = fs::read(b.0.join("index.html")).unwrap();
    fs::write(b.0.join("index.html"), b"changed").unwrap();
    assert!(assets::Assets::load(&b.0).is_err());
    fs::write(b.0.join("index.html"), &html).unwrap();
    fs::write(b.0.join("extra.js"), b"extra").unwrap();
    assert!(assets::Assets::load(&b.0).is_err());
    fs::remove_file(b.0.join("extra.js")).unwrap();
    fs::write(b.0.join("index.html"), vec![0; 2 * 1024 * 1024 + 1]).unwrap();
    assert!(assets::Assets::load(&b.0).is_err());
    fs::remove_file(b.0.join("index.html")).unwrap();
    assert!(assets::Assets::load(&b.0).is_err());
}

#[tokio::test]
async fn simultaneous_start_claim_and_shutdown_drain() {
    let r = Running::new().await;
    let input = serde_json::json!({"version":1,"claim_secret":"a".repeat(64)}).to_string();
    let (a, b) = tokio::join!(
        r.post("/host/pair/start", &input, ""),
        r.post("/host/pair/start", &input, "")
    );
    assert_eq!(
        [&a, &b]
            .iter()
            .filter(|v| v.starts_with("HTTP/1.1 200"))
            .count(),
        1
    );
    assert_eq!(
        [&a, &b]
            .iter()
            .filter(|v| v.starts_with("HTTP/1.1 409"))
            .count(),
        1
    );
    let id = body(if a.starts_with("HTTP/1.1 200") {
        &a
    } else {
        &b
    })["request_id"]
        .as_str()
        .unwrap()
        .to_owned();
    r.host.command(&format!("approve {id}"));
    let claim =
        serde_json::json!({"version":1,"request_id":id,"claim_secret":"a".repeat(64)}).to_string();
    let (a, b) = tokio::join!(
        r.post("/host/pair/claim", &claim, ""),
        r.post("/host/pair/claim", &claim, "")
    );
    assert_eq!(
        [&a, &b]
            .iter()
            .filter(|v| v.starts_with("HTTP/1.1 200"))
            .count(),
        1
    );
    let token = body(if a.starts_with("HTTP/1.1 200") {
        &a
    } else {
        &b
    })["capability"]
        .as_str()
        .unwrap()
        .to_owned();
    let request = r.request("/probe", "status", &token);
    let headers = request.split_once("\r\n\r\n").unwrap().0;
    let mut socket = TcpStream::connect(r.address).await.unwrap();
    socket
        .write_all(format!("{headers}\r\n\r\ns").as_bytes())
        .await
        .unwrap();
    timeout(Duration::from_secs(2), async {
        while r.diagnostics.active_connections() != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    r.stop.send(()).unwrap();
    timeout(Duration::from_secs(2), async {
        while !r.diagnostics.0.stopping.load(Ordering::SeqCst) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    socket.write_all(b"tatus").await.unwrap();
    let mut output = String::new();
    socket.read_to_string(&mut output).await.unwrap();
    assert!(output.starts_with("HTTP/1.1 503"));
    r.task.await.unwrap().unwrap();
    assert_eq!(r.diagnostics.status_invocations(), 0);
    assert_eq!(r.diagnostics.active_connections(), 0);
    assert!(TcpStream::connect(r.address).await.is_err());
}
#[test]
fn bundle_junction_is_rejected() {
    // Junction creation needs no symlink privilege. The link is removed directly,
    // never recursively; both targets are unique test-owned directories.
    let b = Bundle::new();
    let parent = Bundle::new();
    let link = parent.0.join("assets");
    let status = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&link)
        .arg(&b.0)
        .output()
        .unwrap();
    assert!(status.status.success(), "test junction creation failed");
    let rejected = assets::Assets::load(&parent.0).is_err();
    fs::remove_dir(&link).unwrap();
    assert!(rejected);
    assert!(b.0.join("index.html").is_file());
}
#[test]
fn bundle_manifest_and_unapproved_script_are_rejected() {
    let b = Bundle::new();
    let original = fs::read(b.0.join("manifest.json")).unwrap();
    for path in [
        "../index.html",
        "C:/index.html",
        "assets/../index.html",
        "assets/a.js.map",
    ] {
        let mut m: serde_json::Value = serde_json::from_slice(&original).unwrap();
        m["files"][0]["path"] = path.into();
        fs::write(b.0.join("manifest.json"), m.to_string()).unwrap();
        assert!(assets::Assets::load(&b.0).is_err());
    }
    let mut m: serde_json::Value = serde_json::from_slice(&original).unwrap();
    let mut html = fs::read(b.0.join("index.html")).unwrap();
    html.extend_from_slice(b"<script>alert(1)</script>");
    m["files"][0]["bytes"] = html.len().into();
    m["files"][0]["sha256"] = assets::hex(&windows::digest(&html).unwrap()).into();
    fs::write(b.0.join("index.html"), &html).unwrap();
    fs::write(b.0.join("manifest.json"), m.to_string()).unwrap();
    assert!(assets::Assets::load(&b.0).is_err());
}

#[tokio::test]
async fn execution_routes_follow_the_selected_artifact() {
    let r = Running::new().await;
    let (_, token, _) = r.pair().await;
    for path in [
        "/host/execution/capabilities",
        "/host/execution/python/prepare",
        "/host/execution/python/status",
        "/host/execution/python/cancel",
        "/host/execution/lean/capabilities",
        "/host/execution/lean/prepare",
        "/host/execution/lean/status",
        "/host/execution/lean/cancel",
    ] {
        #[allow(unexpected_cfgs)]
        let experimental = env!("CARGO_PKG_NAME") == "sigmath-python-execution-host"
            && cfg!(feature = "execution-transport");
        assert_eq!(execution::route(path), experimental);
        let code = if experimental {
            "HTTP/1.1 401"
        } else {
            "HTTP/1.1 400"
        };
        assert!(r.post(path, "{}", "").await.starts_with(code));
        if !experimental {
            assert!(
                r.post(path, r#"{"version":1}"#, &token)
                    .await
                    .starts_with("HTTP/1.1 400")
            );
        }
    }
    r.stop().await;
}

#[allow(unexpected_cfgs)]
mod transport_tests {
    #[cfg(feature = "execution-transport")]
    use super::*;
    #[cfg(feature = "execution-transport")]
    mod lean_http_tests {
        include!("../../execution-host/src/lean_http_tests.rs");
    }
}
