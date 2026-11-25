use super::*;
use serde_json::json;
use windows_sys::Win32::{Foundation::HWND, UI::WindowsAndMessaging::*};

fn approve_owned(request: &str, digest: &str) -> bool {
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let title = wide(&format!("Sigmath Lean review — {request}"));
    unsafe {
        let h: HWND = FindWindowW(wide("SigmathManualPythonReview").as_ptr(), title.as_ptr());
        let mut pid = 0;
        if h.is_null() || GetWindowThreadProcessId(h, &mut pid) == 0 || pid != std::process::id() {
            return false;
        }
        let mut text = [0u16; 1024];
        let n = GetDlgItemTextW(h, 201, text.as_mut_ptr(), 1024);
        if !String::from_utf16_lossy(&text[..n as usize]).contains(digest) {
            return false;
        }
        let button = GetDlgItem(h, 101);
        !button.is_null() && PostMessageW(button, BM_CLICK, 0, 0) != 0
    }
}
#[tokio::test]
#[ignore = "interactive Windows fixed-source Lean transport verification"]
async fn reviewed_core_lean_http() {
    let r = Running::new().await;
    let (_, token, _) = r.pair().await;
    let caps = body(
        &r.post(
            "/host/execution/lean/capabilities",
            r#"{"version":1}"#,
            &token,
        )
        .await,
    );
    assert_eq!(caps.as_object().unwrap().len(), 3);
    assert_eq!(caps["lean_available"], true);
    let epoch = &caps["host_epoch"];
    assert_eq!(
        body(
            &r.post("/host/execution/capabilities", r#"{"version":1}"#, &token)
                .await
        )["host_epoch"],
        *epoch
    );
    for (source, expected, severity) in [
        (
            "theorem modus_ponens (P Q : Prop)\n    (h₁ : P → Q) (h₂ : P) : Q := by\n  exact h₁ h₂",
            "completed",
            "",
        ),
        ("example : False := by rfl", "lean_error", "error"),
        ("example : False := by sorry", "completed", "warning"),
        (
            "axiom fixtureAssumption : False\nexample : False := fixtureAssumption",
            "completed",
            "",
        ),
    ] {
        let id = Capability::generate().unwrap().0[..32].to_owned();
        let digest = assets::hex(&windows::digest(source.as_bytes()).unwrap());
        let input = json!({"version":1,"host_epoch":epoch,"request_id":id,"source":source,"source_sha256":digest,"notebook_id":"demo","cell_id":"lean_1","notebook_revision":1});
        let key = json!({"version":1,"host_epoch":epoch,"request_id":id}).to_string();
        let initial = r
            .post("/host/execution/lean/prepare", &input.to_string(), &token)
            .await;
        assert!(initial.starts_with("HTTP/1.1 202"));
        let initial = body(&initial);
        assert_eq!(initial.as_object().unwrap().len(), 8);
        assert_eq!(initial["state"], "awaiting_review");
        for path in [
            "/host/execution/python/status",
            "/host/execution/python/cancel",
        ] {
            assert!(r.post(path, &key, &token).await.starts_with("HTTP/1.1 404"))
        }
        let mut other = input.clone();
        other["request_id"] = json!("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        assert_eq!(
            body(
                &r.post("/host/execution/python/prepare", &other.to_string(), &token)
                    .await
            )["code"],
            "busy"
        );
        let deadline = Instant::now() + Duration::from_secs(20);
        while !approve_owned(&id, &digest) {
            assert!(Instant::now() < deadline, "native review unavailable");
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        let terminal = loop {
            let v = body(&r.post("/host/execution/lean/status", &key, &token).await);
            if !matches!(v["state"].as_str(), Some("running" | "awaiting_review")) {
                break v;
            }
            assert!(Instant::now() < deadline);
            tokio::time::sleep(Duration::from_millis(25)).await;
        };
        println!("active={initial}\nterminal={terminal}");
        assert_eq!(terminal.as_object().unwrap().len(), 16);
        assert_eq!(terminal["state"], expected);
        assert_eq!(terminal["cleanup_confirmed"], true);
        assert_eq!(terminal["pipes_closed"], true);
        if !severity.is_empty() {
            assert!(
                terminal["stdout"]["data"]
                    .as_str()
                    .unwrap()
                    .lines()
                    .any(|l| serde_json::from_str::<serde_json::Value>(l)
                        .is_ok_and(|d| d["severity"] == severity))
            );
        }
        assert_eq!(
            body(&r.post("/host/execution/lean/cancel", &key, &token).await),
            terminal
        );
    }
    r.stop().await;
}
