use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop},
    window::WindowBuilder,
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder, http::Response};
const URL: &str = "http://post01a.localhost/";
fn allowed(url: &str) -> bool {
    url == URL || url == "post01a://localhost/"
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let profile =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/experimental-profile");
    let mut context = WebContext::new(Some(profile));
    let events = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("Experimental Sigmath POST-01A")
        .build(&events)?;
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("post01a".into(), |_, req| {
            let found = req.uri().path() == "/";
            let body: &[u8] = if found { include_bytes!("fixture.html") } else { b"" };
            Response::builder()
                .status(if found { 200 } else { 404 })
                .header("Content-Type", "text/html; charset=utf-8")
                .header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
                .body(body.into()).unwrap()
        })
        .with_devtools(false)
        .with_download_started_handler(|_,_| false)
        .with_navigation_handler(|url| {
            let ok = allowed(&url);
            if !ok { println!("blocked navigation"); }
            ok
        })
        .with_new_window_req_handler(|_,_| NewWindowResponse::Deny)
        .with_document_title_changed_handler(|title| println!("fixture: {title}"))
        .with_url("post01a://localhost/")
        .build(&window)?;
    events.run(move |event, _, flow| {
        let _keep = (&window, &view);
        *flow = ControlFlow::Wait;
        if matches!(
            event,
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            }
        ) {
            *flow = ControlFlow::Exit
        }
    });
}
#[test]
fn navigation() {
    assert!(allowed(URL));
    for u in [
        "https://example.invalid/",
        "http://post01a.localhost.evil/",
        "file:///C:/",
        "http://127.0.0.1:5173/",
    ] {
        assert!(!allowed(u))
    }
}
