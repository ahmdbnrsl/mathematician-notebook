//! Pinned HTTPS downloader powered by Windows native WinHTTP + Schannel TLS.
//!
//! Security boundaries:
//! - Production builds permit ONLY `https://` URLs whose hostname is in the embedded
//!   runtime manifest's exact host allowlist.
//! - Automatic redirects are disabled; redirects are validated hop-by-hop (max 5 hops,
//!   HTTPS-only, strict allowlisted hosts, no userinfo/downgrades).
//! - Standard Windows Schannel TLS certificate validation is never relaxed.
//! - Streams into a fresh private `CREATE_NEW` file while computing CNG SHA-256,
//!   enforcing exact size limits, timeouts, and responsive cancellation.
use crate::fs_safety::{Sha256Hasher, wide};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
    ptr::{null, null_mut},
    sync::atomic::{AtomicBool, Ordering},
};
use windows_sys::Win32::Networking::WinHttp::{
    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_ADDREQ_FLAG_ADD, WINHTTP_FLAG_SECURE,
    WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
    WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_LOCATION, WINHTTP_QUERY_STATUS_CODE,
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
    WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    WinHttpSetOption, WinHttpSetTimeouts,
};

const MAX_REDIRECTS: usize = 5;
const CONNECT_TIMEOUT_MS: i32 = 15_000;
const RESOLVE_TIMEOUT_MS: i32 = 15_000;
const SEND_TIMEOUT_MS: i32 = 30_000;
const RECEIVE_TIMEOUT_MS: i32 = 60_000;
const USER_AGENT: &str = "Sigmath-Runtime-Provisioner/0.1";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DownloadError {
    Cancelled,
    Policy(String),
    Network(String),
    SizeMismatch { expected: u64, actual: u64 },
    HashMismatch { expected: String, actual: String },
    Io(String),
}

impl std::fmt::Display for DownloadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => write!(f, "Download cancelled by user."),
            Self::Policy(msg) => write!(f, "Download policy rejected request: {msg}"),
            Self::Network(msg) => write!(f, "Download network error: {msg}"),
            Self::SizeMismatch { expected, actual } => write!(
                f,
                "Downloaded archive size mismatch: expected {expected} bytes, got {actual} bytes."
            ),
            Self::HashMismatch { expected, actual } => write!(
                f,
                "Downloaded archive SHA-256 verification failed (expected {expected}, got {actual})."
            ),
            Self::Io(msg) => write!(f, "Download file I/O error: {msg}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedUrl {
    pub https: bool,
    pub host: String,
    pub port: u16,
    pub path_and_query: String,
}

/// Strictly parses a pinned download URL.
/// Rejects userinfo (`@`), fragments (`#`), control chars, non-HTTPS (unless `allow_loopback_http`),
/// and any host outside `allowed_hosts`.
pub fn parse_and_validate_url(
    raw: &str,
    allowed_hosts: &[&str],
    allow_loopback_http: bool,
) -> Result<ParsedUrl, DownloadError> {
    if raw.is_empty() || raw.len() > 4096 || raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err(DownloadError::Policy("malformed or overlong URL".into()));
    }
    if raw.contains('#') {
        return Err(DownloadError::Policy(
            "URL fragments are not permitted".into(),
        ));
    }
    let (https, rest) = if let Some(r) = raw.strip_prefix("https://") {
        (true, r)
    } else if allow_loopback_http && raw.starts_with("http://") {
        (false, raw.strip_prefix("http://").unwrap())
    } else {
        return Err(DownloadError::Policy(
            "only pinned HTTPS URLs are allowed".into(),
        ));
    };

    let (authority, path_and_query) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return Err(DownloadError::Policy("invalid URL authority".into()));
    }
    let (host, port) = if let Some((h, p)) = authority.rsplit_once(':') {
        let port: u16 = p
            .parse()
            .map_err(|_| DownloadError::Policy("invalid URL port".into()))?;
        (h, port)
    } else {
        (authority, if https { 443 } else { 80 })
    };
    if host.is_empty()
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
    {
        return Err(DownloadError::Policy("invalid URL hostname".into()));
    }
    let host_lower = host.to_ascii_lowercase();
    if https {
        if !allowed_hosts
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(&host_lower))
        {
            return Err(DownloadError::Policy(format!(
                "host '{host_lower}' is not in the pinned HTTPS allowlist"
            )));
        }
        if port != 443 {
            return Err(DownloadError::Policy(
                "pinned HTTPS downloads require standard port 443".into(),
            ));
        }
    } else {
        // Test-only loopback guard: ONLY 127.0.0.1 is permitted even when test-local-http is on.
        if host_lower != "127.0.0.1" {
            return Err(DownloadError::Policy(
                "HTTP test override is strictly restricted to 127.0.0.1".into(),
            ));
        }
    }

    Ok(ParsedUrl {
        https,
        host: host_lower,
        port,
        path_and_query: path_and_query.to_owned(),
    })
}

fn resolve_redirect(current: &ParsedUrl, location: &str) -> Result<String, DownloadError> {
    let loc = location.trim();
    if loc.starts_with("https://") || loc.starts_with("http://") {
        Ok(loc.to_owned())
    } else if loc.starts_with('/') {
        let scheme = if current.https { "https" } else { "http" };
        let default_port = if current.https { 443 } else { 80 };
        if current.port == default_port {
            Ok(format!("{scheme}://{}{loc}", current.host))
        } else {
            Ok(format!("{scheme}://{}:{}{loc}", current.host, current.port))
        }
    } else {
        Err(DownloadError::Policy(format!(
            "unsupported relative redirect location: {loc}"
        )))
    }
}

struct WinHttpHandle(*mut core::ffi::c_void);
impl Drop for WinHttpHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: valid WinHTTP HINTERNET owned exclusively by this wrapper.
            unsafe {
                WinHttpCloseHandle(self.0);
            }
        }
    }
}

fn query_header_string(request: *mut core::ffi::c_void, flag: u32) -> Option<String> {
    // SAFETY: two-step size query + UTF-16 buffer read against valid HINTERNET request.
    unsafe {
        let mut bytes: u32 = 0;
        WinHttpQueryHeaders(request, flag, null(), null_mut(), &mut bytes, null_mut());
        if bytes == 0 || bytes > 16384 {
            return None;
        }
        let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
        if WinHttpQueryHeaders(
            request,
            flag,
            null(),
            buf.as_mut_ptr().cast(),
            &mut bytes,
            null_mut(),
        ) == 0
        {
            return None;
        }
        let chars = (bytes as usize) / 2;
        let slice = &buf[..chars.min(buf.len())];
        let trimmed = slice
            .iter()
            .position(|&c| c == 0)
            .map_or(slice, |i| &slice[..i]);
        Some(String::from_utf16_lossy(trimmed))
    }
}

#[derive(Debug, Clone)]
pub struct DownloadSpec<'a> {
    pub url: &'a str,
    pub allowed_hosts: &'a [&'a str],
    pub expected_bytes: u64,
    pub expected_sha256: &'a str,
    pub allow_loopback_http: bool,
}

#[derive(Debug, Clone)]
pub struct DownloadResult {
    pub bytes: u64,
    pub sha256: String,
    pub redirects_followed: usize,
}

/// Downloads a pinned archive to `dest_file` (must not exist yet), verifying size and SHA-256.
/// Automatically deletes `dest_file` on any error or cancellation.
pub fn download_pinned_archive(
    spec: &DownloadSpec<'_>,
    dest_file: &Path,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(u64, u64),
) -> Result<DownloadResult, DownloadError> {
    let outcome = download_inner(spec, dest_file, cancel, &mut on_progress);
    if outcome.is_err() {
        let _ = fs::remove_file(dest_file);
    }
    outcome
}

fn download_inner(
    spec: &DownloadSpec<'_>,
    dest_file: &Path,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(u64, u64),
) -> Result<DownloadResult, DownloadError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(DownloadError::Cancelled);
    }

    let allow_http = {
        #[cfg(any(test, feature = "test-local-http"))]
        {
            spec.allow_loopback_http
        }
        #[cfg(not(any(test, feature = "test-local-http")))]
        {
            let _ = spec.allow_loopback_http;
            false
        }
    };

    let ua_wide = wide(USER_AGENT);
    // SAFETY: WinHTTP session initialized once and wrapped in RAII `WinHttpHandle`.
    let session = unsafe {
        let h = WinHttpOpen(
            ua_wide.as_ptr(),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            null(),
            null(),
            0,
        );
        if h.is_null() {
            return Err(DownloadError::Network(format!(
                "WinHttpOpen failed: {}",
                io::Error::last_os_error()
            )));
        }
        WinHttpHandle(h)
    };

    unsafe {
        if WinHttpSetTimeouts(
            session.0,
            RESOLVE_TIMEOUT_MS,
            CONNECT_TIMEOUT_MS,
            SEND_TIMEOUT_MS,
            RECEIVE_TIMEOUT_MS,
        ) == 0
        {
            return Err(DownloadError::Network(format!(
                "WinHttpSetTimeouts failed: {}",
                io::Error::last_os_error()
            )));
        }
    }

    let mut current_url = spec.url.to_owned();
    let mut redirects = 0usize;

    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(DownloadError::Cancelled);
        }
        let parsed = parse_and_validate_url(&current_url, spec.allowed_hosts, allow_http)?;
        let host_w = wide(&parsed.host);
        let path_w = wide(&parsed.path_and_query);
        let verb_w = wide("GET");

        // SAFETY: handles are valid and closed via RAII wrappers in LIFO order.
        let conn = unsafe {
            let h = WinHttpConnect(session.0, host_w.as_ptr(), parsed.port, 0);
            if h.is_null() {
                return Err(DownloadError::Network(format!(
                    "WinHttpConnect({}) failed: {}",
                    parsed.host,
                    io::Error::last_os_error()
                )));
            }
            WinHttpHandle(h)
        };

        let flags = if parsed.https { WINHTTP_FLAG_SECURE } else { 0 };
        let req = unsafe {
            let h = WinHttpOpenRequest(
                conn.0,
                verb_w.as_ptr(),
                path_w.as_ptr(),
                null(),
                null(),
                null(),
                flags,
            );
            if h.is_null() {
                return Err(DownloadError::Network(format!(
                    "WinHttpOpenRequest failed: {}",
                    io::Error::last_os_error()
                )));
            }
            WinHttpHandle(h)
        };

        // Disable automatic redirects so every hop is re-validated against HTTPS + host allowlist.
        let policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        unsafe {
            if WinHttpSetOption(
                req.0,
                WINHTTP_OPTION_REDIRECT_POLICY,
                (&policy as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            ) == 0
            {
                return Err(DownloadError::Network(format!(
                    "Failed to enforce redirect policy: {}",
                    io::Error::last_os_error()
                )));
            }
            let headers = wide("Accept: application/octet-stream\r\n");
            if WinHttpSendRequest(
                req.0,
                headers.as_ptr(),
                u32::MAX,
                null(),
                0,
                0,
                WINHTTP_ADDREQ_FLAG_ADD as usize,
            ) == 0
            {
                return Err(DownloadError::Network(format!(
                    "HTTPS request failed for {}: {}",
                    parsed.host,
                    io::Error::last_os_error()
                )));
            }
            if WinHttpReceiveResponse(req.0, null_mut()) == 0 {
                return Err(DownloadError::Network(format!(
                    "No HTTP response from {}: {}",
                    parsed.host,
                    io::Error::last_os_error()
                )));
            }
        }

        let status: u16 = query_header_string(req.0, WINHTTP_QUERY_STATUS_CODE)
            .and_then(|s| s.trim().parse().ok())
            .ok_or_else(|| DownloadError::Network("Missing HTTP status code".into()))?;

        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if redirects >= MAX_REDIRECTS {
                return Err(DownloadError::Policy(format!(
                    "exceeded maximum {MAX_REDIRECTS} HTTPS redirects"
                )));
            }
            let loc = query_header_string(req.0, WINHTTP_QUERY_LOCATION).ok_or_else(|| {
                DownloadError::Policy(format!("redirect HTTP {status} missing Location header"))
            })?;
            let next_url = resolve_redirect(&parsed, &loc)?;
            // Explicitly forbid HTTPS -> HTTP downgrade even in test mode.
            if parsed.https && !next_url.starts_with("https://") {
                return Err(DownloadError::Policy(
                    "redirect attempted HTTPS-to-HTTP downgrade".into(),
                ));
            }
            current_url = next_url;
            redirects += 1;
            continue;
        }

        if status != 200 {
            return Err(DownloadError::Network(format!(
                "Server returned HTTP {status} for {}",
                parsed.host
            )));
        }

        if let Some(len_str) = query_header_string(req.0, WINHTTP_QUERY_CONTENT_LENGTH)
            && let Ok(declared) = len_str.trim().parse::<u64>()
            && declared > spec.expected_bytes
        {
            return Err(DownloadError::SizeMismatch {
                expected: spec.expected_bytes,
                actual: declared,
            });
        }

        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dest_file)
            .map_err(|e| DownloadError::Io(format!("create temp archive: {e}")))?;
        let mut hasher =
            Sha256Hasher::new().map_err(|e| DownloadError::Io(format!("CNG init: {e}")))?;
        let mut buf = vec![0u8; 65536];
        let mut downloaded: u64 = 0;
        on_progress(0, spec.expected_bytes);

        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(DownloadError::Cancelled);
            }
            let mut available: u32 = 0;
            // SAFETY: valid HINTERNET request handle.
            let avail_ok = unsafe { WinHttpQueryDataAvailable(req.0, &mut available) };
            if avail_ok == 0 {
                return Err(DownloadError::Network(format!(
                    "WinHttpQueryDataAvailable failed: {}",
                    io::Error::last_os_error()
                )));
            }
            if available == 0 {
                break;
            }
            let to_read = (available as usize).min(buf.len()) as u32;
            let mut read_now: u32 = 0;
            let read_ok =
                unsafe { WinHttpReadData(req.0, buf.as_mut_ptr().cast(), to_read, &mut read_now) };
            if read_ok == 0 {
                return Err(DownloadError::Network(format!(
                    "WinHttpReadData failed: {}",
                    io::Error::last_os_error()
                )));
            }
            if read_now == 0 {
                break;
            }
            let chunk = &buf[..read_now as usize];
            downloaded = downloaded.saturating_add(chunk.len() as u64);
            if downloaded > spec.expected_bytes {
                return Err(DownloadError::SizeMismatch {
                    expected: spec.expected_bytes,
                    actual: downloaded,
                });
            }
            file.write_all(chunk)
                .map_err(|e| DownloadError::Io(format!("write archive chunk: {e}")))?;
            hasher
                .update(chunk)
                .map_err(|e| DownloadError::Io(format!("SHA-256 update: {e}")))?;
            on_progress(downloaded, spec.expected_bytes);
        }

        file.flush()
            .map_err(|e| DownloadError::Io(format!("flush archive: {e}")))?;
        drop(file);

        if downloaded != spec.expected_bytes {
            return Err(DownloadError::SizeMismatch {
                expected: spec.expected_bytes,
                actual: downloaded,
            });
        }
        let actual_sha256 = hasher
            .finalize_hex()
            .map_err(|e| DownloadError::Io(format!("SHA-256 finalize: {e}")))?;
        if !actual_sha256.eq_ignore_ascii_case(spec.expected_sha256) {
            return Err(DownloadError::HashMismatch {
                expected: spec.expected_sha256.to_owned(),
                actual: actual_sha256,
            });
        }

        return Ok(DownloadResult {
            bytes: downloaded,
            sha256: actual_sha256,
            redirects_followed: redirects,
        });
    }
}
