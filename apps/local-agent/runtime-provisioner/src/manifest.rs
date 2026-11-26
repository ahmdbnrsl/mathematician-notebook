//! Embedded pinned runtime provisioning manifest, build-bound sibling payload inventory,
//! and cryptographic runtime/bundle verifiers.
//!
//! Security boundary:
//! - Both `python-spike-manifest.json` and N01-protected `lean-spike-manifest.json` remain
//!   unmodified and are embedded read-only at compile time.
//! - `runtime-provisioning-manifest.json` is ALSO embedded at compile time so tampering with
//!   files on disk can never redirect download URLs, widen allowed hosts, or relax SHA-256 pins.
//! - Production builds embed an expected sibling payload inventory (`EMBEDDED_SIBLING_PAYLOAD_JSON`)
//!   covering all sibling application files (excluding `sigmath-runtime-provisioner.exe` itself to
//!   avoid self-referential hashing). This detects tampering even if `release-manifest.json` is
//!   modified on disk, while remaining clearly distinguished from Authenticode publisher signing.
use crate::fs_safety::{check_plain_chain, sha256_file, verify_pe_x64};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

pub const PROVISIONING_MANIFEST_JSON: &str =
    include_str!("../../runtime-provisioning-manifest.json");
pub const PYTHON_SPIKE_MANIFEST_JSON: &str = include_str!("../../python-spike-manifest.json");
pub const LEAN_SPIKE_MANIFEST_JSON: &str = include_str!("../../lean-spike-manifest.json");
pub const EMBEDDED_SIBLING_PAYLOAD_JSON: &str =
    include_str!(concat!(env!("OUT_DIR"), "/embedded_sibling_payload.json"));

pub const RUNTIME_MARKER_FILE: &str = ".sigmath-managed-runtime.json";

const PYTHON_REQUIRED_COMPANIONS: &[&str] = &[
    "python3.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
    "Lib/encodings/__init__.py",
];

pub const MANDATORY_APP_ARTIFACTS: &[&str] = &[
    "sigmath-host-manager.exe",
    "sigmath-runtime-provisioner.exe",
    "notebook-local-agent.exe",
    "sigmath-python-host.exe",
    "runtime-provisioning-manifest.json",
    "third-party-notices.txt",
    "sigmath.ico",
    "notebook-web/manifest.json",
    "notebook-web/index.html",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeKind {
    Python,
    Lean,
}

impl RuntimeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Python => "python",
            Self::Lean => "lean",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Python => "Python 3.13.18+20261026",
            Self::Lean => "Lean 4.35.0 (core)",
        }
    }
}

/// Exact user-facing provisioning states required by RELEASE-01B / RELEASE-01B-R1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProvisioningPhase {
    NotInstalled,
    Downloading,
    Verifying,
    Extracting,
    Installing,
    Ready,
    Cancelled,
    Failed,
    RecoveryRequired,
}

impl ProvisioningPhase {
    pub fn label(self) -> &'static str {
        match self {
            Self::NotInstalled => "Not installed",
            Self::Downloading => "Downloading",
            Self::Verifying => "Verifying",
            Self::Extracting => "Extracting",
            Self::Installing => "Installing",
            Self::Ready => "Ready",
            Self::Cancelled => "Cancelled",
            Self::Failed => "Failed",
            Self::RecoveryRequired => "Recovery required",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProvisioningManifest {
    pub version: u32,
    pub python: RuntimeProvisionPin,
    pub lean: RuntimeProvisionPin,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RuntimeProvisionPin {
    pub id: String,
    pub display_name: String,
    pub version: String,
    pub build_or_commit: String,
    pub target: String,
    pub install_subdir: String,
    pub archive_format: String,
    pub archive_url: String,
    pub allowed_hosts: Vec<String>,
    pub archive_bytes: u64,
    pub archive_sha256: String,
    pub strip_prefix: String,
    pub max_entries: usize,
    pub max_expanded_bytes: u64,
    pub max_single_file_bytes: u64,
    pub required_free_bytes: u64,
    pub max_relative_path_chars: usize,
    pub license: String,
    pub provenance_note: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PythonSpikeManifest {
    pub key: String,
    pub version: String,
    pub build: String,
    pub sha256: String,
    pub installed_files: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LeanFileIdentity {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LeanSpikeManifest {
    pub toolchain: String,
    pub commit: String,
    pub target: String,
    pub runtime_files: Vec<LeanFileIdentity>,
}

pub fn load_provisioning_manifest() -> io::Result<ProvisioningManifest> {
    let m: ProvisioningManifest =
        serde_json::from_str(PROVISIONING_MANIFEST_JSON).map_err(|e| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("provisioning manifest: {e}"),
            )
        })?;
    if m.version != 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsupported runtime-provisioning-manifest version",
        ));
    }
    let py = load_python_spike_manifest()?;
    if m.python.install_subdir != py.key
        || m.python.version != py.version
        || m.python.build_or_commit != py.build
        || !m.python.archive_sha256.eq_ignore_ascii_case(&py.sha256)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Python provisioning pin diverged from python-spike-manifest.json",
        ));
    }
    let lean = load_lean_spike_manifest()?;
    if m.lean.build_or_commit != lean.commit || m.lean.target != lean.target {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Lean provisioning pin diverged from lean-spike-manifest.json",
        ));
    }
    Ok(m)
}

pub fn load_python_spike_manifest() -> io::Result<PythonSpikeManifest> {
    serde_json::from_str(PYTHON_SPIKE_MANIFEST_JSON)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("python manifest: {e}")))
}

pub fn load_lean_spike_manifest() -> io::Result<LeanSpikeManifest> {
    serde_json::from_str(LEAN_SPIKE_MANIFEST_JSON)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("lean manifest: {e}")))
}

impl ProvisioningManifest {
    pub fn pin(&self, kind: RuntimeKind) -> &RuntimeProvisionPin {
        match kind {
            RuntimeKind::Python => &self.python,
            RuntimeKind::Lean => &self.lean,
        }
    }
}

pub fn runtime_parent_dir(local_app_data: &Path, kind: RuntimeKind) -> PathBuf {
    local_app_data
        .join("Sigmath")
        .join("runtimes")
        .join(kind.as_str())
}

pub fn runtime_target_dir(local_app_data: &Path, kind: RuntimeKind) -> io::Result<PathBuf> {
    let manifest = load_provisioning_manifest()?;
    Ok(runtime_parent_dir(local_app_data, kind).join(&manifest.pin(kind).install_subdir))
}

fn assert_contained_regular_file(
    root: &Path,
    canon_root: &Path,
    rel: &str,
) -> io::Result<(PathBuf, u64)> {
    let full = root.join(rel);
    check_plain_chain(&full)?;
    let meta = fs::symlink_metadata(&full)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !meta.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Expected plain regular file: {rel}"),
        ));
    }
    let canon_file = full.canonicalize()?;
    if !canon_file.starts_with(canon_root) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("File escaped runtime root containment: {rel}"),
        ));
    }
    Ok((canon_file, meta.len()))
}

/// Cryptographically verifies an extracted Python runtime directory (optionally requiring `BUILD`).
pub fn verify_python_dir(dir: &Path, require_build_file: bool) -> Result<(), String> {
    let manifest = load_python_spike_manifest().map_err(|e| e.to_string())?;
    check_plain_chain(dir).map_err(|e| e.to_string())?;
    let meta = fs::symlink_metadata(dir).map_err(|e| format!("Python directory missing: {e}"))?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err("Python runtime path is not a plain directory".into());
    }
    let canon_root = dir.canonicalize().map_err(|e| e.to_string())?;

    if require_build_file {
        let (build_path, build_len) = assert_contained_regular_file(dir, &canon_root, "BUILD")
            .map_err(|e| format!("Python BUILD marker invalid: {e}"))?;
        if build_len > 64 {
            return Err("Python BUILD marker oversized".into());
        }
        let mut build_text = String::new();
        fs::File::open(&build_path)
            .and_then(|mut f| f.read_to_string(&mut build_text))
            .map_err(|e| format!("Read Python BUILD marker: {e}"))?;
        if build_text.trim() != manifest.build {
            return Err(format!(
                "Python BUILD mismatch: expected {}, got {}",
                manifest.build,
                build_text.trim()
            ));
        }
    }

    for (rel, expected_hash) in &manifest.installed_files {
        let (file_path, _) = assert_contained_regular_file(dir, &canon_root, rel)
            .map_err(|e| format!("Python file check failed ({rel}): {e}"))?;
        let actual_hash =
            sha256_file(&file_path).map_err(|e| format!("Hash Python file ({rel}): {e}"))?;
        if !actual_hash.eq_ignore_ascii_case(expected_hash) {
            return Err(format!(
                "Python SHA-256 mismatch for {rel}: expected {expected_hash}, got {actual_hash}"
            ));
        }
    }

    for companion in PYTHON_REQUIRED_COMPANIONS {
        assert_contained_regular_file(dir, &canon_root, companion)
            .map_err(|e| format!("Python companion missing ({companion}): {e}"))?;
    }

    verify_pe_x64(&canon_root.join("python.exe"))
        .map_err(|e| format!("python.exe PE verification failed: {e}"))?;
    Ok(())
}

/// Cryptographically verifies all 23 pinned files and x64 PE header of Lean 4.35.0.
pub fn verify_lean_dir(dir: &Path) -> Result<(), String> {
    let manifest = load_lean_spike_manifest().map_err(|e| e.to_string())?;
    if manifest.commit != "eb6cafb7290e8bd5f2937522d8d804f58f02bafc"
        || manifest.target != "x86_64-w64-windows-gnu"
    {
        return Err("Unexpected embedded Lean manifest identity".into());
    }
    check_plain_chain(dir).map_err(|e| e.to_string())?;
    let meta = fs::symlink_metadata(dir).map_err(|e| format!("Lean directory missing: {e}"))?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err("Lean runtime path is not a plain directory".into());
    }
    let canon_root = dir.canonicalize().map_err(|e| e.to_string())?;

    for item in &manifest.runtime_files {
        let (file_path, actual_size) = assert_contained_regular_file(dir, &canon_root, &item.path)
            .map_err(|e| format!("Lean file check failed ({}): {e}", item.path))?;
        if actual_size != item.size {
            return Err(format!(
                "Lean size mismatch for {}: expected {} B, got {} B",
                item.path, item.size, actual_size
            ));
        }
        let actual_hash =
            sha256_file(&file_path).map_err(|e| format!("Hash Lean file ({}): {e}", item.path))?;
        if !actual_hash.eq_ignore_ascii_case(&item.sha256) {
            return Err(format!(
                "Lean SHA-256 mismatch for {}: expected {}, got {}",
                item.path, item.sha256, actual_hash
            ));
        }
    }

    verify_pe_x64(&canon_root.join("bin").join("lean.exe"))
        .map_err(|e| format!("lean.exe PE verification failed: {e}"))?;
    Ok(())
}

pub fn verify_runtime_dir(kind: RuntimeKind, dir: &Path) -> Result<(), String> {
    match kind {
        RuntimeKind::Python => verify_python_dir(dir, true),
        RuntimeKind::Lean => verify_lean_dir(dir),
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ReleaseArtifactEntry {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EmbeddedSiblingPayload {
    pub version: u32,
    pub product: String,
    pub target: String,
    pub git_commit: String,
    pub siblings: Vec<ReleaseArtifactEntry>,
}

#[derive(Debug, Deserialize)]
struct ReleaseManifestFile {
    version: u32,
    product: String,
    target: String,
    artifacts: Vec<ReleaseArtifactEntry>,
}

#[derive(Debug, Serialize)]
pub struct AppBundleVerification {
    pub app_dir: String,
    pub verified_artifacts: usize,
    pub build_bound_siblings_verified: bool,
    pub embedded_git_commit: Option<String>,
    pub verification_scope: String,
    pub ok: bool,
}

fn is_reserved_windows_component(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or(component);
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    upper.len() == 4
        && (upper.starts_with("COM") || upper.starts_with("LPT"))
        && upper.as_bytes()[3].is_ascii_digit()
        && upper.as_bytes()[3] != b'0'
}

pub fn validate_manifest_rel_path(path: &str) -> Result<String, String> {
    if path.is_empty()
        || path.starts_with('/')
        || path.ends_with('/')
        || path.contains('\\')
        || path.contains(':')
        || path
            .bytes()
            .any(|b| b < 0x20 || matches!(b, b'<' | b'>' | b'"' | b'|' | b'?' | b'*'))
    {
        return Err(format!("Unsafe path in release-manifest.json: '{path}'"));
    }
    let mut lower_parts = Vec::new();
    for seg in path.split('/') {
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.ends_with(' ')
            || seg.ends_with('.')
            || is_reserved_windows_component(seg)
        {
            return Err(format!(
                "Unsafe path segment in release-manifest.json: '{path}'"
            ));
        }
        lower_parts.push(seg.to_ascii_lowercase());
    }
    let norm = lower_parts.join("/");
    if norm == "release-manifest.json" {
        return Err("release-manifest.json cannot declare itself as an artifact".into());
    }
    Ok(norm)
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn load_embedded_sibling_payload() -> Result<Option<EmbeddedSiblingPayload>, String> {
    serde_json::from_str::<Option<EmbeddedSiblingPayload>>(EMBEDDED_SIBLING_PAYLOAD_JSON)
        .map_err(|e| format!("Corrupt compile-time embedded sibling payload: {e}"))
}

/// Verifies every artifact declared in `<app_dir>\release-manifest.json`, enforces mandatory
/// artifact completeness, rejects duplicate/unsafe path aliases, and cross-checks all sibling
/// artifacts against the compile-time build-bound payload inventory when present.
pub fn verify_installed_app_bundle(app_dir: &Path) -> Result<AppBundleVerification, String> {
    let embedded = load_embedded_sibling_payload()?;
    verify_installed_app_bundle_with_embedded(app_dir, embedded.as_ref())
}

pub fn verify_installed_app_bundle_with_embedded(
    app_dir: &Path,
    embedded: Option<&EmbeddedSiblingPayload>,
) -> Result<AppBundleVerification, String> {
    check_plain_chain(app_dir).map_err(|e| e.to_string())?;
    let canon_app = app_dir.canonicalize().map_err(|e| e.to_string())?;
    let manifest_path = app_dir.join("release-manifest.json");
    let (canon_manifest, manifest_size) =
        assert_contained_regular_file(app_dir, &canon_app, "release-manifest.json")
            .map_err(|e| format!("Missing or invalid release-manifest.json: {e}"))?;
    if manifest_size > 1024 * 1024 {
        return Err("release-manifest.json exceeds 1 MiB limit".into());
    }
    let raw = fs::read_to_string(&canon_manifest)
        .map_err(|e| format!("Read release-manifest.json: {e}"))?;
    let parsed: ReleaseManifestFile =
        serde_json::from_str(&raw).map_err(|e| format!("Parse release-manifest.json: {e}"))?;
    if parsed.version != 1
        || parsed.product != "Sigmath Notebook"
        || parsed.target != "x86_64-pc-windows-msvc"
        || parsed.artifacts.is_empty()
    {
        return Err(format!(
            "Unrecognized release-manifest.json metadata in {}",
            manifest_path.display()
        ));
    }

    let mut manifest_map: BTreeMap<String, (u64, String)> = BTreeMap::new();
    for entry in &parsed.artifacts {
        let norm_key = validate_manifest_rel_path(&entry.path)?;
        if !is_valid_sha256_hex(&entry.sha256) {
            return Err(format!(
                "Invalid SHA-256 digest in release-manifest.json for {}",
                entry.path
            ));
        }
        if manifest_map
            .insert(
                norm_key.clone(),
                (entry.bytes, entry.sha256.to_ascii_lowercase()),
            )
            .is_some()
        {
            return Err(format!(
                "Duplicate or case-aliased path in release-manifest.json: {}",
                entry.path
            ));
        }
        let (file_path, actual_size) =
            assert_contained_regular_file(app_dir, &canon_app, &entry.path)
                .map_err(|e| format!("App artifact check failed ({}): {e}", entry.path))?;
        if actual_size != entry.bytes {
            return Err(format!(
                "App artifact size mismatch for {}: expected {} B, got {} B",
                entry.path, entry.bytes, actual_size
            ));
        }
        let actual_hash = sha256_file(&file_path)
            .map_err(|e| format!("Hash app artifact ({}): {e}", entry.path))?;
        if !actual_hash.eq_ignore_ascii_case(&entry.sha256) {
            return Err(format!(
                "App artifact SHA-256 mismatch for {}: expected {}, got {}",
                entry.path, entry.sha256, actual_hash
            ));
        }
        if norm_key.ends_with(".exe") {
            verify_pe_x64(&file_path)
                .map_err(|e| format!("PE x64 check failed for {}: {e}", entry.path))?;
        }
    }

    // Require every mandatory application payload file to be present in the manifest.
    for mandatory in MANDATORY_APP_ARTIFACTS {
        if !manifest_map.contains_key(*mandatory) {
            return Err(format!(
                "Incomplete release-manifest.json: mandatory artifact '{mandatory}' is missing"
            ));
        }
    }

    // Cross-check against compile-time build-bound sibling payload inventory when embedded.
    let (build_bound_siblings_verified, embedded_git_commit, verification_scope) = if let Some(
        emb,
    ) = embedded
    {
        if emb.version != 1
            || emb.product != "Sigmath Notebook"
            || emb.target != "x86_64-pc-windows-msvc"
            || emb.siblings.is_empty()
        {
            return Err("Embedded sibling payload inventory has invalid metadata".into());
        }
        let mut expected_siblings: BTreeSet<String> = BTreeSet::new();
        for sib in &emb.siblings {
            let norm_key = validate_manifest_rel_path(&sib.path)?;
            if norm_key == "sigmath-runtime-provisioner.exe" {
                return Err(
                    "Embedded sibling inventory must not include self-referential provisioner hash"
                        .into(),
                );
            }
            if !is_valid_sha256_hex(&sib.sha256) {
                return Err(format!("Invalid embedded SHA-256 for {}", sib.path));
            }
            if !expected_siblings.insert(norm_key.clone()) {
                return Err(format!("Duplicate embedded sibling path: {}", sib.path));
            }
            let Some((m_bytes, m_sha)) = manifest_map.get(&norm_key) else {
                return Err(format!(
                    "Build-bound sibling artifact missing from release-manifest.json: {}",
                    sib.path
                ));
            };
            if *m_bytes != sib.bytes || !m_sha.eq_ignore_ascii_case(&sib.sha256) {
                return Err(format!(
                    "Build-bound sibling integrity mismatch for {} (disk/manifest diverged from compiled release build)",
                    sib.path
                ));
            }
        }
        for manifest_key in manifest_map.keys() {
            if manifest_key != "sigmath-runtime-provisioner.exe"
                && !expected_siblings.contains(manifest_key)
            {
                return Err(format!(
                    "Unexpected extra artifact in release-manifest.json not present in build-bound inventory: {manifest_key}"
                ));
            }
        }
        (
                true,
                Some(emb.git_commit.clone()),
                "Build-bound sibling SHA-256 inventory and release-manifest corruption check (NOT Authenticode publisher authentication).".to_owned(),
            )
    } else {
        (
                false,
                None,
                "Manifest-only corruption check (no compile-time sibling payload embedded; NOT Authenticode publisher authentication).".to_owned(),
            )
    };

    Ok(AppBundleVerification {
        app_dir: app_dir.display().to_string(),
        verified_artifacts: manifest_map.len(),
        build_bound_siblings_verified,
        embedded_git_commit,
        verification_scope,
        ok: true,
    })
}
