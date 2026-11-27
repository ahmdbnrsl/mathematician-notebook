//! Native Win32 GUI for `sigmath-runtime-provisioner.exe`.
//!
//! Security & UX invariants:
//! - Never initiates downloads automatically on open; requires explicit user click on
//!   `Install / Repair Selected`.
//! - Allows installing Python and Lean independently, or closing without installing either.
//! - Surfaces exact required status transitions (`Not installed`, `Downloading`, `Verifying`,
//!   `Extracting`, `Installing`, `Ready`, `Cancelled`, `Failed`, `Recovery required`).
//! - Never launches a Sigmath host or approves code execution.
use crate::{
    fs_safety::wide,
    manifest::{ProvisioningPhase, RuntimeKind},
    transaction::{
        ProgressEvent, ProvisionOptions, ProvisionResult, inspect_runtime, provision_runtime,
    },
};
use std::{
    collections::VecDeque,
    mem::zeroed,
    path::PathBuf,
    ptr::{null, null_mut},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Controls::{BST_CHECKED, PBM_SETPOS, PBM_SETRANGE32, PROGRESS_CLASSW},
        HiDpi::GetDpiForSystem,
        Input::KeyboardAndMouse::{EnableWindow, SetFocus},
        WindowsAndMessaging::*,
    },
};

pub const CTRL_INSTALL: i32 = 101;
pub const CTRL_CANCEL: i32 = 102;
pub const CTRL_REFRESH: i32 = 103;
pub const CTRL_CLOSE: i32 = 104;
pub const CTRL_CHK_PYTHON: i32 = 106;
pub const CTRL_CHK_LEAN: i32 = 107;
pub const CTRL_CHK_RECOVER: i32 = 108;

pub const CTRL_PY_STATUS: i32 = 201;
pub const CTRL_PY_DETAIL: i32 = 202;
pub const CTRL_LEAN_STATUS: i32 = 203;
pub const CTRL_LEAN_DETAIL: i32 = 204;
pub const CTRL_PROGRESS: i32 = 205;
pub const CTRL_SUMMARY: i32 = 206;
pub const CTRL_LOG: i32 = 207;

const BRAND: usize = 200;
const ACTION: u32 = WM_APP + 1;
const WORKER_UPDATE: u32 = WM_APP + 2;
const CLOSE_REQ: u32 = WM_APP + 3;

#[path = "../../src/native_brand.rs"]
mod native_brand;

enum WorkerMsg {
    Progress(ProgressEvent),
    Finished(Vec<ProvisionResult>),
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_COMMAND => {
                if w >> 16 == 0 {
                    let id = (w & 0xffff) as i32;
                    PostMessageW(hwnd, ACTION, id as usize, 0);
                }
                0
            }
            WM_CLOSE => {
                PostMessageW(hwnd, CLOSE_REQ, 0, 0);
                0
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                0
            }
            WM_NOTIFY if l != 0 => native_brand::primary_draw(l, CTRL_INSTALL as usize),
            WM_ERASEBKGND => native_brand::surface(
                hwnd,
                w as HDC,
                668,
                &[(82, 128), (134, 236), (240, 340), (344, 497), (502, 642)],
            ),
            WM_CTLCOLORBTN | WM_CTLCOLORSTATIC => native_brand::label_color(
                w as HDC,
                matches!(GetDlgCtrlID(l as HWND) as usize, BRAND | 211),
            ),
            _ => DefWindowProcW(hwnd, msg, w, l),
        }
    }
}

struct Window {
    hwnd: HWND,
    scale: f64,
    icon: HICON,
    fonts: Vec<HFONT>,
    local_app_data: PathBuf,
    busy: bool,
    cancel: Arc<AtomicBool>,
    inbox: Arc<Mutex<VecDeque<WorkerMsg>>>,
    log: VecDeque<String>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Drop for Window {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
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

impl Window {
    fn new(local_app_data: PathBuf) -> Result<Self, ()> {
        unsafe {
            SetProcessDPIAware();
            let scale = native_brand::layout_scale(668, 650, GetDpiForSystem() as f64 / 96.0);
            let instance = GetModuleHandleW(null());
            let class = wide("SigmathRuntimeProvisionerWindow");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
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
                right: (668.0 * scale) as i32,
                bottom: (650.0 * scale) as i32,
            };
            if AdjustWindowRect(&mut rect, style, 0) == 0 {
                return Err(());
            }
            let hwnd = CreateWindowExW(
                0,
                class.as_ptr(),
                wide("Sigmath Notebook — Runtime Provisioner").as_ptr(),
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
            let mut win = Self {
                hwnd,
                scale,
                icon: native_brand::window_icon(hwnd),
                fonts: Vec::new(),
                local_app_data,
                busy: false,
                cancel: Arc::new(AtomicBool::new(false)),
                inbox: Arc::new(Mutex::new(VecDeque::new())),
                log: VecDeque::new(),
                worker: None,
            };
            for (size, weight) in [(15, 400), (26, 600), (17, 600), (14, 400), (13, 400)] {
                let font = native_brand::font(win.px(size), weight, size >= 26, size == 13);
                if font.is_null() {
                    return Err(());
                }
                win.fonts.push(font);
            }

            win.label(BRAND, "Sigmath Notebook", [86, 14, 520, 38], 1)?;
            win.label(
                211,
                "Runtime Provisioner   ·   Windows x64",
                [87, 53, 550, 24],
                0,
            )?;
            win.label(
                0,
                "Select the runtimes you need for local execution. Review your selection, then choose Install / Repair Selected to download from the pinned sources.",
                [26, 86, 616, 40],
                3,
            )?;

            // Python row
            win.control(
                "BUTTON",
                CTRL_CHK_PYTHON as usize,
                "Python 3.13.18+20261026     ·     21 MiB download     ·     200 MiB free required",
                [26, 140, 616, 26],
                0,
                BS_AUTOCHECKBOX as u32 | WS_TABSTOP,
            )?;
            win.label(
                CTRL_PY_STATUS as usize,
                "Not installed",
                [46, 170, 240, 24],
                2,
            )?;
            win.detail(CTRL_PY_DETAIL as usize, [46, 192, 596, 42])?;

            // Lean row
            win.control(
                "BUTTON",
                CTRL_CHK_LEAN as usize,
                "Lean 4.35.0 core     ·     594 MiB download     ·     4.3 GiB free required",
                [26, 244, 616, 26],
                0,
                BS_AUTOCHECKBOX as u32 | WS_TABSTOP,
            )?;
            win.label(
                CTRL_LEAN_STATUS as usize,
                "Not installed",
                [46, 274, 240, 24],
                2,
            )?;
            win.detail(CTRL_LEAN_DETAIL as usize, [46, 296, 596, 42])?;

            // Explicit recovery checkbox (unchecked by default)
            win.control(
                "BUTTON",
                CTRL_CHK_RECOVER as usize,
                "Recovery: allow repair of damaged managed runtimes or interrupted backups",
                [26, 350, 594, 24],
                3,
                BS_AUTOCHECKBOX as u32 | WS_TABSTOP,
            )?;

            // Progress bar & phase summary
            let pb_rect = [26, 390, 594, 22].map(|v| win.px(v));
            let pb = CreateWindowExW(
                0,
                PROGRESS_CLASSW,
                wide("").as_ptr(),
                WS_CHILD | WS_VISIBLE,
                pb_rect[0],
                pb_rect[1],
                pb_rect[2],
                pb_rect[3],
                win.hwnd,
                CTRL_PROGRESS as usize as HMENU,
                instance,
                null(),
            );
            if pb.is_null() {
                return Err(());
            }
            SendMessageW(pb, PBM_SETRANGE32, 0, 100);
            SendMessageW(pb, PBM_SETPOS, 0, 0);

            win.label(
                CTRL_SUMMARY as usize,
                "Ready — choose Python and/or Lean, or close to use Markdown & Plot only.",
                [26, 414, 616, 40],
                0,
            )?;

            // Action buttons
            for (id, text, x, w, disabled) in [
                (CTRL_INSTALL, "Install / Repair Selected", 26, 200, false),
                (CTRL_CANCEL, "Cancel", 238, 100, true),
                (CTRL_REFRESH, "Refresh", 350, 100, false),
                (CTRL_CLOSE, "Close", 520, 100, false),
            ] {
                let mut st = WS_TABSTOP
                    | if id == CTRL_INSTALL {
                        BS_DEFPUSHBUTTON as u32
                    } else {
                        0
                    };
                if disabled {
                    st |= WS_DISABLED;
                }
                win.control("BUTTON", id as usize, text, [x, 456, w, 34], 0, st)?;
            }

            win.label(0, "Provisioning log", [26, 506, 400, 24], 2)?;
            win.detail(CTRL_LOG as usize, [26, 534, 616, 98])?;

            // Default Python checked (21 MiB) and Lean unchecked (594 MiB) so user opts in explicitly.
            SendMessageW(
                GetDlgItem(win.hwnd, CTRL_CHK_PYTHON),
                BM_SETCHECK,
                BST_CHECKED as usize,
                0,
            );
            Ok(win)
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

    fn detail(&self, id: usize, bounds: [i32; 4]) -> Result<(), ()> {
        self.control(
            "EDIT",
            id,
            "",
            bounds,
            if id == CTRL_LOG as usize { 4 } else { 3 },
            WS_TABSTOP | WS_VSCROLL | (ES_READONLY | ES_MULTILINE | ES_AUTOVSCROLL) as u32,
        )
    }
    fn label(&self, id: usize, text: &str, b: [i32; 4], font: usize) -> Result<(), ()> {
        // SS_NOPREFIX (0x0080) renders literal '&' instead of mnemonic underlines.
        self.control("STATIC", id, text, b, font, 0x0080)
    }

    fn is_checked(&self, id: i32) -> bool {
        unsafe {
            SendMessageW(GetDlgItem(self.hwnd, id), BM_GETCHECK, 0, 0) == BST_CHECKED as isize
        }
    }

    fn set_text(&self, id: i32, text: &str) {
        unsafe {
            SetDlgItemTextW(self.hwnd, id, wide(text).as_ptr());
        }
    }

    fn set_progress(&self, percent: u8) {
        unsafe {
            SendMessageW(
                GetDlgItem(self.hwnd, CTRL_PROGRESS),
                PBM_SETPOS,
                percent.min(100) as usize,
                0,
            );
        }
    }

    fn log_line(&mut self, text: impl Into<String>) {
        if self.log.len() >= 4 {
            self.log.pop_front();
        }
        self.log.push_back(text.into());
        let joined = self.log.make_contiguous().join("\r\n");
        self.set_text(CTRL_LOG, &joined);
    }

    fn update_buttons(&self) {
        unsafe {
            for (id, enabled) in [
                (CTRL_INSTALL, !self.busy),
                (CTRL_CANCEL, self.busy),
                (CTRL_REFRESH, !self.busy),
                (CTRL_CHK_PYTHON, !self.busy),
                (CTRL_CHK_LEAN, !self.busy),
                (CTRL_CHK_RECOVER, !self.busy),
                (CTRL_CLOSE, true),
            ] {
                EnableWindow(GetDlgItem(self.hwnd, id), i32::from(enabled));
            }
        }
    }

    fn refresh_status(&mut self) {
        let py = inspect_runtime(&self.local_app_data, RuntimeKind::Python);
        let lean = inspect_runtime(&self.local_app_data, RuntimeKind::Lean);
        self.set_text(CTRL_PY_STATUS, &py.status_label);
        self.set_text(CTRL_PY_DETAIL, &py.detail);
        self.set_text(CTRL_LEAN_STATUS, &lean.status_label);
        self.set_text(CTRL_LEAN_DETAIL, &lean.detail);
        self.log_line(format!(
            "Checked runtimes under {}\\Sigmath\\runtimes (Python: {}, Lean: {}).",
            self.local_app_data.display(),
            py.status_label,
            lean.status_label
        ));
    }

    fn start_provisioning(&mut self) {
        if self.busy {
            return;
        }
        let mut selected = Vec::new();
        if self.is_checked(CTRL_CHK_PYTHON) {
            selected.push(RuntimeKind::Python);
        }
        if self.is_checked(CTRL_CHK_LEAN) {
            selected.push(RuntimeKind::Lean);
        }
        if selected.is_empty() {
            self.set_text(
                CTRL_SUMMARY,
                "Select Python and/or Lean first, or click Close to continue without local runtimes.",
            );
            return;
        }
        let recover = self.is_checked(CTRL_CHK_RECOVER);
        self.busy = true;
        self.cancel.store(false, Ordering::Relaxed);
        self.update_buttons();
        self.set_progress(0);
        self.set_text(
            CTRL_SUMMARY,
            "Provisioning selected runtimes over pinned HTTPS...",
        );
        self.log_line(format!(
            "User consented to provision: {} (recovery={recover}).",
            selected
                .iter()
                .map(|k| k.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ));

        let local_app_data = self.local_app_data.clone();
        let cancel = self.cancel.clone();
        let inbox = self.inbox.clone();
        let hwnd_raw = self.hwnd as usize;

        self.worker = Some(thread::spawn(move || {
            let mut results = Vec::new();
            for kind in selected {
                if cancel.load(Ordering::Relaxed) {
                    results.push(ProvisionResult {
                        kind,
                        phase: ProvisioningPhase::Cancelled,
                        action: "cancelled".into(),
                        target_dir: String::new(),
                        detail: "Cancelled before starting.".into(),
                    });
                    continue;
                }
                let opts = ProvisionOptions::new(local_app_data.clone(), kind, true, recover);
                let inbox_cb = inbox.clone();
                let res = provision_runtime(&opts, &cancel, move |ev| {
                    if let Ok(mut q) = inbox_cb.lock() {
                        q.push_back(WorkerMsg::Progress(ev));
                    }
                    unsafe {
                        PostMessageW(hwnd_raw as HWND, WORKER_UPDATE, 0, 0);
                    }
                });
                results.push(res);
            }
            if let Ok(mut q) = inbox.lock() {
                q.push_back(WorkerMsg::Finished(results));
            }
            unsafe {
                PostMessageW(hwnd_raw as HWND, WORKER_UPDATE, 0, 0);
            }
        }));
    }

    fn drain_worker_messages(&mut self) {
        let msgs: Vec<WorkerMsg> = {
            let Ok(mut q) = self.inbox.lock() else {
                return;
            };
            q.drain(..).collect()
        };
        for msg in msgs {
            match msg {
                WorkerMsg::Progress(ev) => {
                    let (st_id, dt_id) = match ev.kind {
                        RuntimeKind::Python => (CTRL_PY_STATUS, CTRL_PY_DETAIL),
                        RuntimeKind::Lean => (CTRL_LEAN_STATUS, CTRL_LEAN_DETAIL),
                    };
                    self.set_text(st_id, ev.phase.label());
                    self.set_text(dt_id, &ev.detail);
                    self.set_progress(ev.percent);
                    self.set_text(
                        CTRL_SUMMARY,
                        &format!(
                            "{}: {} — {}",
                            ev.kind.display_name(),
                            ev.phase.label(),
                            ev.detail
                        ),
                    );
                }
                WorkerMsg::Finished(results) => {
                    if let Some(h) = self.worker.take() {
                        let _ = h.join();
                    }
                    self.busy = false;
                    self.update_buttons();
                    let all_ok = results.iter().all(|r| r.phase == ProvisioningPhase::Ready);
                    let any_cancelled = results
                        .iter()
                        .any(|r| r.phase == ProvisioningPhase::Cancelled);
                    let any_recovery = results
                        .iter()
                        .any(|r| r.phase == ProvisioningPhase::RecoveryRequired);
                    self.set_progress(if all_ok { 100 } else { 0 });
                    for r in &results {
                        let (st_id, dt_id) = match r.kind {
                            RuntimeKind::Python => (CTRL_PY_STATUS, CTRL_PY_DETAIL),
                            RuntimeKind::Lean => (CTRL_LEAN_STATUS, CTRL_LEAN_DETAIL),
                        };
                        self.set_text(st_id, r.phase.label());
                        self.set_text(dt_id, &r.detail);
                        self.log_line(format!(
                            "{}: {} ({}) — {}",
                            r.kind.display_name(),
                            r.phase.label(),
                            r.action,
                            r.detail
                        ));
                    }
                    let summary = if all_ok {
                        "Provisioning complete. Open Sigmath Host Manager and select Experimental execution when ready."
                    } else if any_cancelled {
                        "Provisioning cancelled safely. Existing installations were preserved."
                    } else if any_recovery {
                        "Recovery or pending cleanup required. Inspect details above, resolve locks/remnants, enable Recovery, and retry."
                    } else {
                        "Provisioning finished with errors. Inspect details above and retry or enable Recovery."
                    };
                    self.set_text(CTRL_SUMMARY, summary);
                }
            }
        }
    }

    fn run_loop(&mut self) {
        self.refresh_status();
        self.update_buttons();
        unsafe {
            ShowWindow(self.hwnd, SW_SHOW);
            SetFocus(GetDlgItem(self.hwnd, CTRL_INSTALL));
        }
        loop {
            let mut msg: MSG = unsafe { zeroed() };
            if unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } <= 0 {
                break;
            }
            if msg.hwnd == self.hwnd && msg.message == CLOSE_REQ {
                if self.busy {
                    self.cancel.store(true, Ordering::Relaxed);
                    self.set_text(
                        CTRL_SUMMARY,
                        "Cancelling active provisioning before closing...",
                    );
                    if let Some(h) = self.worker.take() {
                        let _ = h.join();
                    }
                    self.busy = false;
                }
                break;
            } else if msg.hwnd == self.hwnd && msg.message == WORKER_UPDATE {
                self.drain_worker_messages();
            } else if msg.hwnd == self.hwnd && msg.message == ACTION {
                match msg.wParam as i32 {
                    CTRL_INSTALL => self.start_provisioning(),
                    CTRL_CANCEL => {
                        if self.busy {
                            self.cancel.store(true, Ordering::Relaxed);
                            self.set_text(
                                CTRL_SUMMARY,
                                "Cancelling... waiting for clean rollback.",
                            );
                            self.log_line("User requested cancellation.");
                        }
                    }
                    CTRL_REFRESH => {
                        if !self.busy {
                            self.refresh_status();
                        }
                    }
                    CTRL_CLOSE => unsafe {
                        PostMessageW(self.hwnd, CLOSE_REQ, 0, 0);
                    },
                    _ => {}
                }
            } else {
                unsafe {
                    if IsDialogMessageW(self.hwnd, &msg) == 0 {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            }
        }
    }
}

pub fn run(local_app_data: PathBuf) {
    match Window::new(local_app_data) {
        Ok(mut win) => win.run_loop(),
        Err(()) => unsafe {
            MessageBoxW(
                null_mut(),
                wide("Could not initialize the Sigmath Runtime Provisioner window.").as_ptr(),
                wide("Sigmath Runtime Provisioner").as_ptr(),
                MB_ICONERROR,
            );
        },
    }
}
