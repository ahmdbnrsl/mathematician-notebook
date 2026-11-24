//! One review window per CLI process. Only a click on this window's Run
//! control approves. Closing or pressing Cancel while running requests cleanup.
use std::{
    io,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled, SetFocus},
        WindowsAndMessaging::*,
    },
};
const RUN: i32 = 101;
const CANCEL: i32 = 102;
// GWLP_USERDATA is a decision latch. Posted wake-up messages carry no authority.
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}
unsafe extern "system" fn procedure(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match m {
            WM_COMMAND => {
                let id = (w & 0xffff) as i32;
                if w >> 16 == 0
                    && matches!(id, RUN | CANCEL)
                    && l != 0
                    && GetDlgItem(h, id) == l as HWND
                    && IsWindowEnabled(l as HWND) != 0
                    && GetWindowLongPtrW(h, GWLP_USERDATA) != CANCEL as isize
                {
                    SetWindowLongPtrW(h, GWLP_USERDATA, id as isize);
                    PostMessageW(h, WM_NULL, 0, 0);
                }
                0
            }
            WM_CLOSE => {
                SetWindowLongPtrW(h, GWLP_USERDATA, CANCEL as isize);
                PostMessageW(h, WM_NULL, 0, 0);
                0
            }
            _ => DefWindowProcW(h, m, w, l),
        }
    }
}
pub(super) struct Window {
    h: HWND,
}
impl Drop for Window {
    fn drop(&mut self) {
        unsafe {
            DestroyWindow(self.h);
        }
    }
}
impl Window {
    pub fn new(title: &str, metadata: &str, source: &[u8]) -> io::Result<Self> {
        let mut shown = String::new();
        for c in std::str::from_utf8(source)
            .map_err(io::Error::other)?
            .chars()
        {
            if c == '\n' {
                shown.push_str("\\n\r\n")
            } else {
                shown.extend(c.escape_default())
            }
        }
        unsafe {
            let module = GetModuleHandleW(null());
            let class = wide("SigmathManualPythonReview");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(procedure),
                hInstance: module,
                hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                hbrBackground: 16usize as _,
                lpszClassName: class.as_ptr(),
                ..Default::default()
            };
            if RegisterClassW(&wc) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(io::Error::last_os_error());
            }
            let h = CreateWindowExW(
                0,
                class.as_ptr(),
                wide(title).as_ptr(),
                WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                745,
                480,
                null_mut(),
                null_mut(),
                module,
                null(),
            );
            if h.is_null() {
                return Err(io::Error::last_os_error());
            }
            let window = Self { h };
            for (kind, id, label, style, x, y, width, height) in [
                ("STATIC", 201, metadata, 0, 12, 10, 700, 85),
                (
                    "STATIC",
                    202,
                    "Exact UTF-8 source (escaped for review)",
                    0,
                    12,
                    99,
                    700,
                    24,
                ),
                (
                    "EDIT",
                    203,
                    shown.as_str(),
                    ES_READONLY as u32
                        | ES_MULTILINE as u32
                        | ES_AUTOHSCROLL as u32
                        | WS_VSCROLL
                        | WS_HSCROLL
                        | WS_BORDER
                        | WS_TABSTOP,
                    12,
                    126,
                    695,
                    248,
                ),
                (
                    "BUTTON",
                    RUN,
                    "Run reviewed source",
                    WS_TABSTOP,
                    12,
                    390,
                    190,
                    36,
                ),
                ("BUTTON", CANCEL, "Cancel", WS_TABSTOP, 214, 390, 115, 36),
            ] {
                let child = CreateWindowExW(
                    0,
                    wide(kind).as_ptr(),
                    wide(label).as_ptr(),
                    WS_CHILD | WS_VISIBLE | style,
                    x,
                    y,
                    width,
                    height,
                    h,
                    id as HMENU,
                    module,
                    null(),
                );
                if child.is_null()
                    || (id == 203
                        && GetWindowTextLengthW(child) as usize != shown.encode_utf16().count())
                {
                    return Err(io::Error::last_os_error());
                }
            }
            ShowWindow(h, SW_SHOW);
            SetFocus(GetDlgItem(h, CANCEL));
            Ok(window)
        }
    }
    fn dispatch(&self, msg: &MSG) {
        unsafe {
            if IsDialogMessageW(self.h, msg) == 0 {
                TranslateMessage(msg);
                DispatchMessageW(msg);
            }
        }
    }
    pub fn confirm(&mut self, mut live: impl FnMut() -> bool) -> bool {
        unsafe {
            let mut msg = MSG::default();
            while live() {
                if PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) == 0 {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    continue;
                }
                if msg.message == WM_QUIT {
                    return false;
                }
                self.dispatch(&msg);
                let decision = GetWindowLongPtrW(self.h, GWLP_USERDATA);
                if decision != 0 {
                    if decision != RUN as isize {
                        return false;
                    }
                    EnableWindow(GetDlgItem(self.h, RUN), 0);
                    SetDlgItemTextW(
                        self.h,
                        202,
                        wide("Running reviewed source. Cancel stops the process tree.").as_ptr(),
                    );
                    return true;
                }
            }
            false
        }
    }
    pub fn cancelled(&self) -> bool {
        unsafe {
            let mut msg = MSG::default();
            for _ in 0..64 {
                if PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) == 0 {
                    break;
                }
                if msg.message == WM_QUIT {
                    return true;
                }
                self.dispatch(&msg);
            }
            GetWindowLongPtrW(self.h, GWLP_USERDATA) == CANCEL as isize
        }
    }
}
