use super::*;
use std::{collections::BTreeMap, fs, os::windows::fs::MetadataExt, path::Path};
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u8,
    theme_script: String,
    files: Vec<Entry>,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: String,
    bytes: usize,
    sha256: String,
}
pub(super) struct Assets {
    files: BTreeMap<String, (Bytes, &'static str)>,
    csp: HeaderValue,
}
// Mirrors the canonical URLs emitted by apps/web's formatAppRoute. The ID is
// only a syntax check for a public HTML navigation. Never use it in a file path.
pub(super) fn notebook_shell(path: &str) -> bool {
    if matches!(path, "/" | "/library" | "/settings") {
        return true;
    }
    let Some(rest) = path.strip_prefix("/notebooks/") else {
        return false;
    };
    let id = rest.strip_suffix("/settings").unwrap_or(rest);
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}
fn invalid() -> io::Error {
    io::Error::other("invalid notebook bundle")
}
fn regular(path: &Path, directory: bool) -> io::Result<fs::Metadata> {
    let m = fs::symlink_metadata(path)?;
    if m.file_attributes() & 0x400 != 0 || m.is_dir() != directory || (!directory && !m.is_file()) {
        return Err(invalid());
    }
    Ok(m)
}
fn read(path: &Path, limit: usize) -> io::Result<Vec<u8>> {
    use std::io::Read;
    if regular(path, false)?.len() > limit as u64 {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(invalid());
    }
    Ok(bytes)
}
fn mime(path: &str) -> Option<&'static str> {
    if path.starts_with("brand/") {
        return match path {
            "brand/favicon.ico" => Some("image/x-icon"),
            "brand/sigmath-mark.webp" => Some("image/webp"),
            "brand/sigmath-icon-32.png"
            | "brand/sigmath-icon-48.png"
            | "brand/sigmath-icon-180.png"
            | "brand/sigmath-icon-192.png"
            | "brand/sigmath-icon-512.png" => Some("image/png"),
            _ => None,
        };
    }
    Some(match path.rsplit('.').next()? {
        "html" if path == "index.html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "md" if path == "fonts/README.md" => "text/plain; charset=utf-8",
        "txt" if path.starts_with("fonts/") && path.ends_with("-LICENSE.txt") => {
            "text/plain; charset=utf-8"
        }
        _ => return None,
    })
}
fn inventory(root: &Path) -> io::Result<Vec<String>> {
    regular(root, true)?;
    let mut names = Vec::new();
    for e in fs::read_dir(root)? {
        let e = e?;
        let n = e.file_name().into_string().map_err(|_| invalid())?;
        if matches!(n.as_str(), "assets" | "fonts" | "brand") {
            regular(&e.path(), true)?;
            for a in fs::read_dir(e.path())? {
                let a = a?;
                regular(&a.path(), false)?;
                names.push(format!(
                    "{n}/{}",
                    a.file_name().into_string().map_err(|_| invalid())?
                ));
                if names.len() > 256 {
                    return Err(invalid());
                }
            }
        } else {
            regular(&e.path(), false)?;
            names.push(n);
        }
        if names.len() > 256 {
            return Err(invalid());
        }
    }
    names.sort();
    Ok(names)
}
pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn base64(bytes: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::new();
    for c in bytes.chunks(3) {
        let n = ((c[0] as u32) << 16)
            | ((c.get(1).copied().unwrap_or(0) as u32) << 8)
            | c.get(2).copied().unwrap_or(0) as u32;
        s.push(A[((n >> 18) & 63) as usize] as char);
        s.push(A[((n >> 12) & 63) as usize] as char);
        s.push(if c.len() > 1 {
            A[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        s.push(if c.len() > 2 {
            A[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    s
}
impl Assets {
    pub(super) fn load(root: &Path) -> io::Result<Self> {
        let inventory = inventory(root)?;
        let manifest: Manifest = serde_json::from_slice(&read(&root.join("manifest.json"), 65536)?)
            .map_err(|_| invalid())?;
        if manifest.version != 1 || manifest.files.is_empty() || manifest.files.len() > 255 {
            return Err(invalid());
        }
        let mut names = vec!["manifest.json".to_string()];
        let mut files = BTreeMap::new();
        let mut total = 0;
        for e in manifest.files {
            if e.path.len() > 200
                || e.path.contains("..")
                || !e
                    .path
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_./".contains(&b))
                || !(e.path == "index.html"
                    || (e.path.starts_with("assets/")
                        || e.path.starts_with("fonts/")
                        || e.path.starts_with("brand/"))
                        && e.path.matches('/').count() == 1)
            {
                return Err(invalid());
            }
            let kind = mime(&e.path).ok_or_else(invalid)?;
            let bytes = read(&root.join(&e.path), 2 * 1024 * 1024)?;
            total += bytes.len();
            if total > 16 * 1024 * 1024
                || bytes.len() != e.bytes
                || hex(&windows::digest(&bytes)?) != e.sha256
            {
                return Err(invalid());
            }
            names.push(e.path.clone());
            if files
                .insert(format!("/{}", e.path), (Bytes::from(bytes), kind))
                .is_some()
            {
                return Err(invalid());
            }
        }
        names.sort();
        if names != inventory {
            return Err(invalid());
        }
        let html = std::str::from_utf8(&files.get("/index.html").ok_or_else(invalid)?.0)
            .map_err(|_| invalid())?;
        // Vite preserves the one exact trusted inline theme initializer.
        let theme = include_str!("../../../web/index.html")
            .split("<script>")
            .nth(1)
            .and_then(|s| s.split("</script>").next())
            .ok_or_else(invalid)?;
        if html.matches("<script>").count() != 1
            || !html.contains(&format!("<script>{theme}</script>"))
            || manifest.theme_script != hex(&windows::digest(theme.as_bytes())?)
        {
            return Err(invalid());
        }
        // Reject any other inline script (external Vite modules have src=).
        for part in html.split("<script").skip(1) {
            let (tag, body) = part.split_once('>').ok_or_else(invalid)?;
            if tag.is_empty() {
                continue;
            }
            if !tag.contains(" src=\"") || !body.starts_with("</script>") {
                return Err(invalid());
            }
        }
        let hash = base64(&windows::digest(theme.as_bytes())?);
        let csp=HeaderValue::from_str(&format!("default-src 'none'; script-src 'self' 'sha256-{hash}'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src http://127.0.0.1:5173/brand/; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")).map_err(|_|invalid())?;
        Ok(Self { files, csp })
    }
    pub(super) fn get(&self, path: &str) -> Response<Full<Bytes>> {
        match self.files.get(if notebook_shell(path) {
            "/index.html"
        } else {
            path
        }) {
            Some((bytes, mime)) => {
                let mut r = response(StatusCode::OK, bytes.clone(), mime);
                r.headers_mut()
                    .insert("content-security-policy", self.csp.clone());
                r
            }
            None => error(StatusCode::NOT_FOUND, "not_found"),
        }
    }
}
