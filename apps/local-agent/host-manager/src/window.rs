use crate::{
    consent::Snapshot,
    consent_wire::{Kind, public_code},
    process::{Host, launch_provisioner, runtime_overview, wide},
    service::{HostMode, Service, Status, URL},
};
use std::{
    collections::VecDeque,
    mem::zeroed,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Controls::BST_CHECKED,
        HiDpi::*,
        Input::KeyboardAndMouse::{EnableWindow, SetFocus},
        Shell::ShellExecuteW,
        WindowsAndMessaging::*,
    },
};

const START: i32 = 101;
const STOP: i32 = 102;
const OPEN: i32 = 103;
const APPROVE: i32 = 104;
const DENY: i32 = 105;
const MODE_DIAGNOSTIC: i32 = 106;
const MODE_EXECUTION: i32 = 107;
const SETUP_RUNTIMES: i32 = 108;
const CONSENT: i32 = 203;
const MODE_NOTICE: i32 = 204;
const CONSENT_SCOPE: i32 = 205;
const RUNTIME_PYTHON: i32 = 206;
const RUNTIME_LEAN: i32 = 207;
const RUNTIME_MATHLIB: i32 = 208;
const ACTION: u32 = WM_APP + 1;
const CLOSE: u32 = WM_APP + 2;
const BRAND: usize = 200;
const STATUS: usize = 201;
const DIAGNOSTICS: usize = 202;
#[path = "../../src/native_brand.rs"]
mod native_brand;

// Post intents to the UI loop. No mutable Rust state is borrowed across a
// reentrant Windows callback, including UI Automation and synchronous sends.
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_COMMAND => {
                if w >> 16 == 0 {
                    let id = (w & 0xffff) as i32;
                    let generation = if matches!(id, APPROVE | DENY) {
                        let button = GetDlgItem(hwnd, id);
                        if l == 0 || l as HWND != button {
                            return 0;
                        }
                        GetWindowLongPtrW(hwnd, GWLP_USERDATA)
                    } else {
                        0
                    };
                    PostMessageW(hwnd, ACTION, id as usize, generation);
                }
                0
            }
            WM_CLOSE => {
                PostMessageW(hwnd, CLOSE, 0, 0);
                0
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                0
            }
            WM_NOTIFY if l != 0 => native_brand::primary_draw(l, START as usize),
            WM_ERASEBKGND => native_brand::surface(
                hwnd,
                w as HDC,
                612,
                &[(86, 275), (281, 409), (416, 530), (534, 676)],
            ),
            WM_CTLCOLORBTN | WM_CTLCOLORSTATIC => native_brand::label_color(
                w as HDC,
                matches!(GetDlgCtrlID(l as HWND) as usize, BRAND | 211),
            ),
            _ => DefWindowProcW(hwnd, msg, w, l),
        }
    }
}

struct Panel {
    hwnd: HWND,
    shown: Option<Snapshot>,
    consent_status: String,
    runtime_labels: (&'static str, &'static str, &'static str),
    generation: isize,
    scale: f64,
    icon: HICON,
    fonts: Vec<HFONT>,
    log: VecDeque<&'static str>,
}
impl Drop for Panel {
    fn drop(&mut self) {
        unsafe {
            DestroyWindow(self.hwnd);
            if !self.icon.is_null() {
                DestroyIcon(self.icon);
            }
            for f in &self.fonts {
                DeleteObject(*f);
            }
        }
    }
}
impl Panel {
    fn new() -> Result<Self, ()> {
        unsafe {
            SetProcessDPIAware();
            let scale = native_brand::layout_scale(612, 684, GetDpiForSystem() as f64 / 96.);
            let instance = GetModuleHandleW(null());
            let class = wide("SigmathNativeHostManager");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(proc),
                hInstance: instance,
                hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                hbrBackground: GetSysColorBrush(COLOR_BTNFACE),
                lpszClassName: class.as_ptr(),
                ..zeroed()
            };
            if RegisterClassW(&wc) == 0 {
                return Err(());
            }
            let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
            let mut rect = RECT {
                left: 0,
                top: 0,
                right: (612. * scale) as i32,
                bottom: (684. * scale) as i32,
            };
            if AdjustWindowRect(&mut rect, style, 0) == 0 {
                return Err(());
            }
            let hwnd = CreateWindowExW(
                0,
                class.as_ptr(),
                wide("Sigmath Notebook — Host Manager").as_ptr(),
                style,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                rect.right - rect.left,
                rect.bottom - rect.top,
                null_mut(),
                null_mut(),
                instance,
                null(),
            );
            if hwnd.is_null() {
                return Err(());
            }
            let mut panel = Self {
                hwnd,
                shown: None,
                consent_status: String::new(),
                runtime_labels: ("", "", ""),
                generation: 0,
                scale,
                icon: native_brand::window_icon(hwnd),
                fonts: Vec::new(),
                log: VecDeque::new(),
            };
            for (size, weight) in [(15, 400), (27, 600), (17, 600), (14, 400), (13, 400)] {
                let font = native_brand::font(panel.px(size), weight, size >= 26, size == 13);
                if font.is_null() {
                    return Err(());
                }
                panel.fonts.push(font);
            }
            panel.label(BRAND, "Sigmath Notebook", [86, 14, 490, 38], 1)?;
            panel.label(
                211,
                "Host Manager   ·   Local notebook services",
                [87, 53, 500, 24],
                0,
            )?;
            panel.label(0, "Notebook service", [26, 98, 290, 28], 2)?;
            panel.label(STATUS, "Stopped", [340, 98, 196, 27], 2)?;
            panel.label(0, URL, [27, 130, 490, 24], 4)?;
            panel.control(
                "BUTTON",
                MODE_DIAGNOSTIC as usize,
                "Diagnostic only (default)",
                [26, 160, 224, 24],
                0,
                BS_RADIOBUTTON as u32 | WS_GROUP | WS_TABSTOP,
            )?;
            panel.control(
                "BUTTON",
                MODE_EXECUTION as usize,
                "Experimental execution (Python / Lean)",
                [258, 160, 290, 24],
                0,
                BS_RADIOBUTTON as u32 | WS_TABSTOP,
            )?;
            panel.label(MODE_NOTICE as usize, "", [27, 188, 512, 36], 3)?;
            for (id, title, x, width) in [
                (START, "Start", 26, 92),
                (STOP, "Stop", 128, 92),
                (OPEN, "Open Notebook", 233, 155),
            ] {
                panel.control(
                    "BUTTON",
                    id as usize,
                    title,
                    [x, 234, width, 35],
                    0,
                    WS_TABSTOP
                        | if id == START {
                            BS_DEFPUSHBUTTON as u32
                        } else {
                            0
                        },
                )?;
            }
            panel.label(0, "Browser connection approval", [26, 286, 500, 26], 2)?;
            panel.label(
                CONSENT_SCOPE as usize,
                "http://127.0.0.1:5173   ·   Diagnostics only",
                [27, 313, 512, 22],
                3,
            )?;
            panel.label(CONSENT as usize, "", [27, 338, 512, 24], 0)?;
            for (id, text, x) in [(APPROVE, "Approve", 26), (DENY, "Deny", 130)] {
                panel.control(
                    "BUTTON",
                    id as usize,
                    text,
                    [x, 369, 94, 33],
                    0,
                    WS_TABSTOP | WS_DISABLED,
                )?;
            }
            panel.label(0, "Local runtimes", [26, 428, 340, 26], 2)?;
            panel.control(
                "BUTTON",
                SETUP_RUNTIMES as usize,
                "Setup Runtimes...",
                [388, 422, 196, 33],
                0,
                WS_TABSTOP,
            )?;
            for (n, (name, id)) in [
                ("Python", RUNTIME_PYTHON),
                ("Lean", RUNTIME_LEAN),
                ("Mathlib", RUNTIME_MATHLIB),
            ]
            .iter()
            .enumerate()
            {
                let x = 27 + n as i32 * 194;
                panel.label(0, name, [x, 462, 176, 24], 0)?;
                panel.label(*id as usize, "Not configured", [x, 486, 176, 38], 3)?;
            }
            panel.label(0, "Diagnostics", [26, 536, 400, 25], 2)?;
            panel.control(
                "EDIT",
                DIAGNOSTICS,
                "",
                [27, 567, 558, 96],
                4,
                WS_TABSTOP | WS_VSCROLL | (ES_READONLY | ES_MULTILINE | ES_AUTOVSCROLL) as u32,
            )?;
            if SetTimer(hwnd, 1, 100, None) == 0 {
                return Err(());
            }
            Ok(panel)
        }
    }
    fn px(&self, v: i32) -> i32 {
        (v as f64 * self.scale).round() as i32
    }
    fn control(
        &self,
        class: &str,
        id: usize,
        text: &str,
        b: [i32; 4],
        font: usize,
        style: u32,
    ) -> Result<(), ()> {
        let [x, y, w, h] = b.map(|v| self.px(v));
        unsafe {
            let hwnd = CreateWindowExW(
                0,
                wide(class).as_ptr(),
                wide(text).as_ptr(),
                WS_CHILD | WS_VISIBLE | style,
                x,
                y,
                w,
                h,
                self.hwnd,
                id as HMENU,
                GetModuleHandleW(null()),
                null(),
            );
            if hwnd.is_null() {
                return Err(());
            }
            SendMessageW(hwnd, WM_SETFONT, self.fonts[font] as usize, 1);
        }
        Ok(())
    }
    fn label(&self, id: usize, text: &str, b: [i32; 4], font: usize) -> Result<(), ()> {
        self.control("STATIC", id, text, b, font, 0)
    }
    fn entry(&mut self, text: &'static str) {
        if self.log.len() == 3 {
            self.log.pop_front();
        }
        self.log.push_back(text);
        unsafe {
            SetDlgItemTextW(
                self.hwnd,
                DIAGNOSTICS as i32,
                wide(self.log.make_contiguous().join("\r\n")).as_ptr(),
            );
        }
    }
    fn refresh_runtime_labels(&mut self, mode: HostMode) {
        let next = runtime_overview(mode);
        if self.runtime_labels != next {
            self.runtime_labels = next;
            unsafe {
                SetDlgItemTextW(self.hwnd, RUNTIME_PYTHON, wide(next.0).as_ptr());
                SetDlgItemTextW(self.hwnd, RUNTIME_LEAN, wide(next.1).as_ptr());
                SetDlgItemTextW(self.hwnd, RUNTIME_MATHLIB, wide(next.2).as_ptr());
            }
        }
    }
    fn render(&mut self, service: &Service<Host>, closing: bool) {
        let mode = service.active_mode.unwrap_or(service.selected_mode);
        let (notice, consent_scope) = match mode {
            HostMode::Diagnostic => (
                "Diagnostics only — Python and Lean execution routes stay disabled. Stop before switching modes.",
                "http://127.0.0.1:5173   ·   Diagnostics only",
            ),
            HostMode::ExperimentalExecution => (
                "Opt-in local execution — every run requires separate native review and uses your Windows permissions.",
                "http://127.0.0.1:5173   ·   Pairing only — code runs require separate review",
            ),
        };
        self.refresh_runtime_labels(mode);
        unsafe {
            SetDlgItemTextW(
                self.hwnd,
                STATUS as i32,
                wide(format!("{:?}", service.status)).as_ptr(),
            );
            SetDlgItemTextW(self.hwnd, MODE_NOTICE, wide(notice).as_ptr());
            SetDlgItemTextW(self.hwnd, CONSENT_SCOPE, wide(consent_scope).as_ptr());
            SendMessageW(
                GetDlgItem(self.hwnd, MODE_DIAGNOSTIC),
                BM_SETCHECK,
                usize::from(service.selected_mode == HostMode::Diagnostic) * BST_CHECKED as usize,
                0,
            );
            SendMessageW(
                GetDlgItem(self.hwnd, MODE_EXECUTION),
                BM_SETCHECK,
                usize::from(service.selected_mode == HostMode::ExperimentalExecution)
                    * BST_CHECKED as usize,
                0,
            );
            for (id, enabled) in [
                (MODE_DIAGNOSTIC, !service.owns_child()),
                (MODE_EXECUTION, !service.owns_child()),
                (START, !service.owns_child()),
                (SETUP_RUNTIMES, !service.owns_child()),
                (
                    STOP,
                    matches!(service.status, Status::Starting | Status::Running),
                ),
                (OPEN, service.status == Status::Running),
            ] {
                EnableWindow(GetDlgItem(self.hwnd, id), i32::from(enabled && !closing));
            }
        }
    }
    fn render_consent(&mut self, service: &mut Service<Host>, now: Instant) {
        let running = service.running();
        let snapshot = running.as_ref().and_then(|h| h.consent.snapshot());
        let enabled = running
            .as_ref()
            .zip(snapshot)
            .is_some_and(|(h, s)| h.consent.enabled(s, now));
        let identity = |s: Snapshot| (s.frame.instance, s.frame.id);
        if self.shown.map(identity) != snapshot.map(identity) {
            self.generation = self.generation.wrapping_add(1);
            unsafe {
                for id in [APPROVE, DENY] {
                    SendMessageW(GetDlgItem(self.hwnd, id), WM_CANCELMODE, 0, 0);
                }
                SetWindowLongPtrW(self.hwnd, GWLP_USERDATA, self.generation);
            }
        }
        self.shown = snapshot;
        let text = match snapshot {
            None if running.is_some() => "Consent channel unavailable".into(),
            None => if service.status == Status::Error {
                "Host error — approval unavailable"
            } else {
                "No pending request"
            }
            .into(),
            Some(s) if now.saturating_duration_since(s.sent) >= Duration::from_secs(2) => {
                "Consent channel unresponsive".into()
            }
            Some(s) => match s.frame.kind {
                Kind::Idle => "No pending request".into(),
                Kind::Pending | Kind::Approved => {
                    let left = s.remaining(now).as_millis().div_ceil(1000);
                    if left == 0 {
                        "Expired".into()
                    } else {
                        let label = if s.frame.kind == Kind::Approved {
                            "Approved"
                        } else if enabled {
                            "Pending"
                        } else {
                            "Decision sent"
                        };
                        format!("{label}   {}   {left}s", public_code(s.frame.id))
                    }
                }
                Kind::Expired => "Expired".into(),
                Kind::Claimed => "Approved — browser claimed".into(),
                Kind::Denied => "Denied".into(),
                _ => "Request rejected".into(),
            },
        };
        unsafe {
            if self.consent_status != text {
                SetDlgItemTextW(self.hwnd, CONSENT, wide(&text).as_ptr());
                self.consent_status = text;
            }
            for id in [APPROVE, DENY] {
                EnableWindow(GetDlgItem(self.hwnd, id), i32::from(enabled));
            }
        }
    }
    fn events(&mut self) {
        let mut service = Service::new();
        let mut closing = None;
        self.entry(service.message);
        self.render(&service, false);
        self.render_consent(&mut service, Instant::now());
        unsafe {
            ShowWindow(self.hwnd, SW_SHOW);
            SetFocus(GetDlgItem(self.hwnd, START));
        }
        loop {
            let mut msg: MSG = unsafe { zeroed() };
            if unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } <= 0 {
                break;
            }
            let before = (
                service.status,
                service.selected_mode,
                service.active_mode,
                service.message,
                service.owns_child(),
                closing,
            );
            let now = Instant::now();
            if msg.hwnd == self.hwnd && msg.message == CLOSE {
                closing.get_or_insert(now);
                service.stop(now);
            } else if msg.hwnd == self.hwnd && msg.message == ACTION && closing.is_none() {
                match msg.wParam as i32 {
                    MODE_DIAGNOSTIC => {
                        service.select_mode(HostMode::Diagnostic);
                    }
                    MODE_EXECUTION => {
                        service.select_mode(HostMode::ExperimentalExecution);
                    }
                    START => service.start(now, Host::start),
                    STOP => service.stop(now),
                    SETUP_RUNTIMES => {
                        if !service.owns_child() {
                            match launch_provisioner() {
                                Ok(()) => self.entry(
                                    "Opened Sigmath Runtime Provisioner. Host remains stopped during runtime setup.",
                                ),
                                Err(msg) => self.entry(msg),
                            }
                        }
                    }
                    id @ (APPROVE | DENY) => {
                        service.poll(now);
                        if msg.lParam == self.generation
                            && let Some(shown) = self.shown
                            && let Some(h) = service.running()
                        {
                            h.consent.decide(
                                shown,
                                if id == APPROVE {
                                    Kind::Approve
                                } else {
                                    Kind::Deny
                                },
                                now,
                            );
                        }
                    }
                    OPEN => {
                        if let Some(url) = service.open_url(now) {
                            let result = unsafe {
                                ShellExecuteW(
                                    self.hwnd,
                                    wide("open").as_ptr(),
                                    wide(url).as_ptr(),
                                    null(),
                                    null(),
                                    SW_SHOWNORMAL,
                                )
                            };
                            self.entry(if result as isize <= 32 {
                                "Default browser could not open the notebook."
                            } else {
                                "Sent the notebook address to the default browser."
                            });
                        }
                    }
                    _ => {}
                }
            } else if msg.hwnd == self.hwnd && msg.message == WM_TIMER {
                service.poll(now);
                self.refresh_runtime_labels(service.active_mode.unwrap_or(service.selected_mode));
            } else {
                unsafe {
                    if !native_brand::navigate(self.hwnd, &msg) {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            }
            if msg.hwnd == self.hwnd && matches!(msg.message, WM_TIMER | ACTION | CLOSE) {
                self.render_consent(&mut service, now);
            }
            if before
                != (
                    service.status,
                    service.selected_mode,
                    service.active_mode,
                    service.message,
                    service.owns_child(),
                    closing,
                )
            {
                if before.0 != service.status || before.3 != service.message {
                    self.entry(service.message);
                }
                self.render(&service, closing.is_some());
            }
            if closing.is_some_and(|t| {
                !service.owns_child() || now.duration_since(t) >= Duration::from_secs(8)
            }) {
                break;
            }
        }
    }
}
pub fn run() {
    let _manager_lock = match crate::process::acquire_manager_lock() {
        Ok(guard) => guard,
        Err(reason) => {
            unsafe {
                MessageBoxW(
                    null_mut(),
                    wide(reason).as_ptr(),
                    wide("Sigmath Host Manager").as_ptr(),
                    MB_ICONERROR,
                );
            }
            return;
        }
    };
    match Panel::new() {
        Ok(mut panel) => panel.events(),
        Err(()) => unsafe {
            MessageBoxW(
                null_mut(),
                wide("Could not initialize the Windows controls.").as_ptr(),
                wide("Sigmath Host Manager").as_ptr(),
                MB_ICONERROR,
            );
        },
    }
}
