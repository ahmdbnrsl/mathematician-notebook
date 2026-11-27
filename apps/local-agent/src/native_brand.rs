use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    UI::{Accessibility::*, WindowsAndMessaging::*},
};

const STONE: u32 = 0xf0f4f6;
const PAPER: u32 = 0xffffff;
const LINE: u32 = 0xd8e1e5;
const INK: u32 = 0x171a1c;
const TERRA: u32 = 0x324a9c;

unsafe fn system_palette() -> bool {
    unsafe {
        let mut contrast = HIGHCONTRASTW {
            cbSize: size_of::<HIGHCONTRASTW>() as u32,
            ..Default::default()
        };
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            contrast.cbSize,
            (&mut contrast as *mut HIGHCONTRASTW).cast(),
            0,
        ) == 0
            || contrast.dwFlags & HCF_HIGHCONTRASTON != 0
    }
}
unsafe fn brush(dc: HDC, color: u32) -> HBRUSH {
    unsafe {
        SetDCBrushColor(dc, color);
        GetStockObject(DC_BRUSH)
    }
}
pub(super) unsafe fn label_color(dc: HDC, header: bool) -> LRESULT {
    unsafe {
        let (ink, bg) = if system_palette() {
            (GetSysColor(COLOR_WINDOWTEXT), GetSysColor(COLOR_WINDOW))
        } else if header {
            (TERRA, STONE)
        } else {
            (INK, PAPER)
        };
        SetTextColor(dc, ink);
        SetBkColor(dc, bg);
        brush(dc, bg) as LRESULT
    }
}
pub(super) unsafe fn surface(hwnd: HWND, dc: HDC, width: i32, cards: &[(i32, i32)]) -> LRESULT {
    unsafe {
        let mut rect = RECT::default();
        GetClientRect(hwnd, &mut rect);
        let px = |v: i32| (v * rect.right + width / 2) / width;
        let system = system_palette();
        FillRect(
            dc,
            &rect,
            brush(
                dc,
                if system {
                    GetSysColor(COLOR_WINDOW)
                } else {
                    STONE
                },
            ),
        );
        for &(top, bottom) in cards {
            let card = RECT {
                left: px(14),
                top: px(top),
                right: rect.right - px(14),
                bottom: px(bottom),
            };
            FillRect(
                dc,
                &card,
                brush(
                    dc,
                    if system {
                        GetSysColor(COLOR_WINDOW)
                    } else {
                        PAPER
                    },
                ),
            );
            FrameRect(
                dc,
                &card,
                brush(
                    dc,
                    if system {
                        GetSysColor(COLOR_WINDOWTEXT)
                    } else {
                        LINE
                    },
                ),
            );
        }
        let icon = SendMessageW(hwnd, WM_GETICON, ICON_BIG as usize, 0) as HICON;
        if !icon.is_null() {
            DrawIconEx(
                dc,
                px(22),
                px(17),
                icon,
                px(52),
                px(52),
                0,
                std::ptr::null_mut(),
                DI_NORMAL,
            );
        }
        1
    }
}
/// The approved ICO includes a 48-pixel frame. Decode its directory entry so
/// packaged and standalone tools share the same icon without a runtime path.
pub(super) unsafe fn window_icon(hwnd: HWND) -> HICON {
    let ico = include_bytes!("../../web/public/brand/favicon.ico");
    for entry in ico[6..]
        .as_chunks::<16>()
        .0
        .iter()
        .take(u16::from_le_bytes([ico[4], ico[5]]) as usize)
    {
        if entry[0] != 48 {
            continue;
        }
        let start = u32::from_le_bytes(entry[12..16].try_into().unwrap()) as usize;
        let len = u32::from_le_bytes(entry[8..12].try_into().unwrap()) as usize;
        if let Some(image) = ico.get(start..start.saturating_add(len)) {
            unsafe {
                let icon = CreateIconFromResourceEx(
                    image.as_ptr(),
                    len as u32,
                    1,
                    0x30000,
                    48,
                    48,
                    LR_DEFAULTCOLOR,
                );
                SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as LPARAM);
                SendMessageW(hwnd, WM_SETICON, ICON_SMALL as usize, icon as LPARAM);
                return icon;
            }
        }
    }
    std::ptr::null_mut()
}

/// Constrain the entire fixed control grid to the desktop work area, including room for chrome.
pub(super) unsafe fn layout_scale(width: i32, height: i32, dpi_scale: f64) -> f64 {
    unsafe {
        let mut work = RECT::default();
        if SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut work as *mut RECT).cast(), 0) == 0 {
            return dpi_scale;
        }
        dpi_scale
            .min((work.right - work.left - 24) as f64 / width as f64)
            .min((work.bottom - work.top - 56) as f64 / height as f64)
            .max(0.5)
    }
}

fn realized_face(dc: HDC, font: HFONT) -> String {
    unsafe {
        let old = SelectObject(dc, font);
        let mut face = [0u16; 64];
        let n = GetTextFaceW(dc, face.len() as i32, face.as_mut_ptr());
        SelectObject(dc, old);
        if n <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&face[..face.iter().position(|v| *v == 0).unwrap_or(face.len())])
    }
}

// A user font-substitution entry can map Segoe UI to a serif font. Check the
// realized face in this process before choosing the native sans-serif fallback.
pub(super) fn font(height: i32, weight: i32, editorial: bool, technical: bool) -> HFONT {
    let faces: &[&str] = if editorial {
        &["Georgia", "Times New Roman"]
    } else if technical {
        &["Consolas", "Courier New"]
    } else {
        &["Tahoma", "Segoe UI", "Arial"]
    };
    unsafe {
        let dc = CreateCompatibleDC(std::ptr::null_mut());
        for (i, &name) in faces.iter().enumerate() {
            let family: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
            let f = CreateFontW(
                -height,
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                CLEARTYPE_QUALITY as u32,
                0,
                family.as_ptr(),
            );
            if f.is_null() {
                continue;
            }
            if i + 1 == faces.len()
                || (!dc.is_null() && realized_face(dc, f).eq_ignore_ascii_case(name))
            {
                if !dc.is_null() {
                    DeleteDC(dc);
                }
                return f;
            }
            DeleteObject(f);
        }
        if !dc.is_null() {
            DeleteDC(dc);
        }
        std::ptr::null_mut()
    }
}

// Common Controls v6 supplies focus, hot and pressed notifications while the
// pushbutton itself retains its keyboard, accessibility and command behavior.
pub(super) unsafe fn primary_draw(l: LPARAM, primary: usize) -> LRESULT {
    use windows_sys::Win32::UI::Controls::*;
    unsafe {
        let header = &*(l as *const NMHDR);
        if header.code != NM_CUSTOMDRAW || header.idFrom != primary || system_palette() {
            return 0;
        }
        let draw = &*(l as *const NMCUSTOMDRAW);
        if draw.dwDrawStage != CDDS_PREPAINT
            || draw.uItemState & CDIS_DISABLED != 0
            || windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled(header.hwndFrom)
                == 0
        {
            return 0;
        }
        let bg = if draw.uItemState & CDIS_SELECTED != 0 {
            0x24366f
        } else if draw.uItemState & CDIS_HOT != 0 {
            0x2b4086
        } else {
            TERRA
        };
        let dc = draw.hdc;
        let saved = SaveDC(dc);
        if saved == 0 {
            return 0;
        }
        FillRect(dc, &draw.rc, brush(dc, bg));
        let mut label = [0u16; 64];
        let len = GetWindowTextW(header.hwndFrom, label.as_mut_ptr(), 64);
        let font = SendMessageW(header.hwndFrom, WM_GETFONT, 0, 0);
        SelectObject(dc, font as HGDIOBJ);
        SetTextColor(dc, PAPER);
        SetBkMode(dc, TRANSPARENT as i32);
        let mut rect = draw.rc;
        DrawTextW(
            dc,
            label.as_ptr(),
            len,
            &mut rect,
            DT_SINGLELINE | DT_VCENTER | DT_CENTER,
        );
        if draw.uItemState & CDIS_FOCUS != 0 {
            InflateRect(&mut rect, -3, -3);
            DrawFocusRect(dc, &rect);
        }
        RestoreDC(dc, saved);
        CDRF_SKIPDEFAULT as LRESULT
    }
}

// Standard multiline edits can claim Tab even when read-only. Navigate the
// native tab chain explicitly so diagnostics never trap keyboard users.
pub(super) unsafe fn navigate(hwnd: HWND, msg: &MSG) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, SetFocus, VK_SHIFT, VK_TAB,
    };
    unsafe {
        if msg.message == WM_KEYDOWN
            && msg.wParam == VK_TAB as usize
            && IsChild(hwnd, msg.hwnd) != 0
        {
            let previous = GetKeyState(VK_SHIFT as i32) < 0;
            let next = GetNextDlgTabItem(hwnd, msg.hwnd, previous.into());
            if !next.is_null() {
                SendMessageW(
                    hwnd,
                    WM_CHANGEUISTATE,
                    UIS_CLEAR as usize | ((UISF_HIDEFOCUS as usize) << 16),
                    0,
                );
                SetFocus(next);
                return true;
            }
        }
        IsDialogMessageW(hwnd, msg) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_font_roles_resolve() {
        unsafe {
            let dc = CreateCompatibleDC(std::ptr::null_mut());
            for (editorial, technical, allowed) in [
                (true, false, &["Georgia", "Times New Roman"][..]),
                (false, false, &["Tahoma", "Segoe UI", "Arial"][..]),
                (false, true, &["Consolas", "Courier New"][..]),
            ] {
                let f = font(15, 400, editorial, technical);
                let actual = realized_face(dc, f);
                DeleteObject(f);
                println!("Native font: {actual}");
                assert!(allowed.contains(&actual.as_str()));
            }
            DeleteDC(dc);
        }
    }
}
