/**
 * Typed release metadata catalog and strict fail-closed public download gate.
 *
 * Security & truthfulness invariants:
 * - Public installer downloads are DISABLED by default (`status: 'unavailable'`).
 * - Neither historical internal prototype installers nor unverified native branches
 *   may automatically activate a public download.
 * - Activating a public download requires explicit owner authorization
 *   (`SIGMATH_PUBLIC_RELEASE_APPROVED=true`) PLUS a complete, strictly validated
 *   metadata record (allowlisted HTTPS host, exact filename, 64-hex SHA-256,
 *   positive integer byte length, commit SHA, version, and publication date).
 * - Runtime download figures match `apps/local-agent/runtime-provisioning-manifest.json`.
 */

export interface RuntimeProvisioningSpec {
  readonly id: 'python' | 'lean';
  readonly displayName: string;
  readonly version: string;
  readonly archiveFilename: string;
  readonly archiveBytes: number;
  readonly archiveSizeDisplay: string;
  readonly approxDiskDisplay: string;
  readonly expandedCapBytes: number;
  readonly requiredFreeBytes: number;
  readonly requiredFreeDisplay: string;
  readonly upstreamSource: string;
  readonly verificationMethod: string;
  readonly optionalNote: string;
}

export interface PlatformSupportRow {
  readonly platform: string;
  readonly architecture: string;
  readonly status: 'pending_release' | 'available' | 'unavailable';
  readonly statusLabel: string;
  readonly notes: string;
}

export interface ApprovedPublicRelease {
  readonly version: string;
  readonly publishedAt: string;
  readonly commitSha: string;
  readonly filename: string;
  readonly downloadUrl: string;
  readonly sizeBytes: number;
  readonly sizeDisplay: string;
  readonly sha256: string;
  readonly signingStatus: 'signed' | 'unsigned_preview';
  readonly cleanVmVerified: boolean;
  readonly notesUrl: string | null;
}

export type PublicReleaseResolution =
  | {
      readonly status: 'available';
      readonly release: ApprovedPublicRelease;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: 'not_authorized' | 'invalid_metadata';
      readonly summary: string;
      readonly validationErrors: readonly string[];
    };

export interface MilestoneHistoryEntry {
  readonly id: string;
  readonly label: string;
  readonly date: string;
  readonly distributionState: 'internal_prototype_only' | 'in_progress' | 'public_available';
  readonly distributionLabel: string;
  readonly summary: string;
  readonly highlights: readonly string[];
  readonly caveats: readonly string[];
}

export const CORE_APP_APPROX_SIZE = '~4.5 MiB';

/**
 * Authoritative runtime figures sourced from `apps/local-agent/runtime-provisioning-manifest.json`.
 */
export const OPTIONAL_RUNTIME_SPECS: readonly RuntimeProvisioningSpec[] = Object.freeze([
  {
    id: 'python',
    displayName: 'Python 3 (CPython standalone)',
    version: '3.13.18+20261026 (Windows x64)',
    archiveFilename: 'cpython-3.13.18+20261026-x86_64-pc-windows-msvc-install_only_stripped.tar.gz',
    archiveBytes: 22_023_022,
    archiveSizeDisplay: '21.0 MiB (22,023,022 B)',
    approxDiskDisplay: '~60 MiB on disk',
    expandedCapBytes: 134_217_728,
    requiredFreeBytes: 209_715_200,
    requiredFreeDisplay: '200 MiB free space required',
    upstreamSource: 'Astral python-build-standalone (pinned GitHub release)',
    verificationMethod: 'Pinned archive SHA-256 verified before extraction + pinned python.exe SHA-256 and PE x64 header check.',
    optionalNote: 'Optional. Only required if you want to run Python 3 cells locally.',
  },
  {
    id: 'lean',
    displayName: 'Lean 4 Core Toolchain',
    version: '4.35.0 core (commit eb6cafb7290e, Windows x64)',
    archiveFilename: 'lean-4.35.0-windows.tar.zst',
    archiveBytes: 622_724_192,
    archiveSizeDisplay: '593.9 MiB (622,724,192 B)',
    approxDiskDisplay: '~3.2 GiB on disk',
    expandedCapBytes: 4_294_967_296,
    requiredFreeBytes: 4_617_089_843,
    requiredFreeDisplay: '4.30 GiB free space required',
    upstreamSource: 'leanprover/lean4 v4.35.0 official GitHub release',
    verificationMethod: 'Pinned archive SHA-256 verified before extraction + 23 pinned toolchain file SHA-256 hashes + PE x64 check. Note: upstream Lean releases do not publish detached GPG/Sigstore signatures.',
    optionalNote: 'Optional. Core Lean 4 only — Mathlib and Lean Infoview are not included. Requires Windows install path keeping deepest runtime paths <= 248 chars.',
  },
]);

export const INTERNAL_MILESTONE_HISTORY: readonly MilestoneHistoryEntry[] = Object.freeze([
  {
    id: 'platform-01',
    label: 'PLATFORM-01 — Product Platform, Docs & GUI-First Onboarding',
    date: '2026-11-26',
    distributionState: 'in_progress',
    distributionLabel: 'Platform & web milestone',
    summary:
      'Establishes the public product website, implementation-driven documentation center, fail-closed download center, and GUI-first local notebook onboarding.',
    highlights: [
      'Complete documentation covering installation, all four cell types, dependencies, backup v2/v3, local agent pairing, cloud boundaries, and limitations.',
      'Fail-closed download and release catalog requiring explicit owner authorization and verified artifact metadata.',
      'Notebook frontend updated to guide users through Sigmath Host Manager and Sigmath Runtime Provisioner.',
    ],
    caveats: [
      'Does not publish or distribute a public installer binary on its own.',
      'Requires native distribution hardening verification and explicit release activation before public download opens.',
    ],
  },
  {
    id: 'release-01b-r2',
    label: 'RELEASE-01B-R2 — Native Distribution Safety Hardening',
    date: '2026-11-26',
    distributionState: 'in_progress',
    distributionLabel: 'In native verification',
    summary:
      'Ongoing native Rust and installer distribution hardening maintained independently in the local-agent subsystem.',
    highlights: [
      'Maintained directly by the permanent native subsystem owner prior to final public installer authorization.',
    ],
    caveats: [
      'Not yet published as a public download.',
      'Clean disposable Windows VM verification and Authenticode signing remain tracked release gates.',
    ],
  },
  {
    id: 'release-01b-r1',
    label: '0.1.0-preview.1 (RELEASE-01B-R1) — Internal Windows Prototype',
    date: '2026-11-26',
    distributionState: 'internal_prototype_only',
    distributionLabel: 'Internal prototype · not for public download',
    summary:
      'First per-user Windows x64 Inno Setup prototype (~4.5 MiB core payload) with standalone native Rust Runtime Provisioner and Host Manager.',
    highlights: [
      'Per-user installation without administrator privileges; keeps browser IndexedDB notebooks and runtimes intact across upgrades and uninstalls.',
      'Real HTTPS provisioning with SHA-256 verification, recursive ownership inventory, transactional recovery journal, and cross-process Windows locking.',
      'Verified offline four-cell execution (Markdown + LaTeX, Cartesian 2D Plot, CPython 3.13.18, core Lean 4.35.0) on development Windows x64 hardware.',
    ],
    caveats: [
      'Unsigned prototype binary (Authenticode: NotSigned).',
      'Not verified on a clean disposable Windows VM yet; not authorized for public download.',
    ],
  },
]);

const SHA256_REGEX = /^[a-f0-9]{64}$/;
const COMMIT_REGEX = /^[a-f0-9]{40}$/;
const VERSION_REGEX = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SAFE_FILENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{1,120}\.exe$/;

export function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(2)} MiB`;
  return `${(mib / 1024).toFixed(2)} GiB`;
}

function parseAllowedHosts(raw: string | undefined): readonly string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0 && !entry.includes('/') && !entry.includes(':'));
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

function validateDownloadUrl(
  rawUrl: string | undefined,
  allowedHosts: readonly string[],
  expectedFilename: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: false, error: 'Missing SIGMATH_PUBLIC_RELEASE_URL.' };
  }
  const trimmed = rawUrl.trim();
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('file:')) {
    return { ok: false, error: 'Local filesystem paths and file:// URLs are forbidden for public releases.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'SIGMATH_PUBLIC_RELEASE_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Public release URL must use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Public release URL must not embed credentials.' };
  }
  if (isLoopbackHost(parsed.hostname)) {
    return { ok: false, error: 'Public release URL must not target loopback hosts.' };
  }
  if (allowedHosts.length === 0) {
    return {
      ok: false,
      error: 'SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS must explicitly allowlist the download host.',
    };
  }
  if (!allowedHosts.includes(parsed.hostname.toLowerCase())) {
    return {
      ok: false,
      error: `Download host "${parsed.hostname}" is not in SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS.`,
    };
  }
  if (!parsed.pathname.endsWith(`/${expectedFilename}`)) {
    return {
      ok: false,
      error: `Download URL path must end with "/${expectedFilename}".`,
    };
  }
  return { ok: true, url: parsed.toString() };
}

function validateOptionalNotesUrl(
  rawUrl: string | undefined,
  allowedHosts: readonly string[],
): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    if (isLoopbackHost(parsed.hostname)) return null;
    if (allowedHosts.length > 0 && !allowedHosts.includes(parsed.hostname.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Resolves the active public Windows installer release strictly fail-closed.
 */
export function resolvePublicReleaseState(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PublicReleaseResolution {
  const approvedFlag = env.SIGMATH_PUBLIC_RELEASE_APPROVED?.trim().toLowerCase();
  if (approvedFlag !== 'true') {
    return Object.freeze({
      status: 'unavailable',
      reason: 'not_authorized',
      summary:
        'No public Windows installer download is published yet. The installer remains held back pending final native distribution hardening, clean Windows VM verification, and explicit owner release authorization.',
      validationErrors: Object.freeze([]),
    });
  }

  const errors: string[] = [];

  const version = env.SIGMATH_PUBLIC_RELEASE_VERSION?.trim() ?? '';
  if (!VERSION_REGEX.test(version)) {
    errors.push('SIGMATH_PUBLIC_RELEASE_VERSION must be a valid semantic version (e.g. 0.1.0-preview.2).');
  }

  const publishedAt = env.SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT?.trim() ?? '';
  if (!publishedAt || Number.isNaN(Date.parse(publishedAt))) {
    errors.push('SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT must be a valid ISO-8601 date or timestamp.');
  }

  const commitSha = (env.SIGMATH_PUBLIC_RELEASE_COMMIT?.trim() ?? '').toLowerCase();
  if (!COMMIT_REGEX.test(commitSha)) {
    errors.push('SIGMATH_PUBLIC_RELEASE_COMMIT must be a 40-character lowercase hexadecimal Git SHA.');
  }

  const filename = env.SIGMATH_PUBLIC_RELEASE_FILENAME?.trim() || 'Sigmath-Setup.exe';
  if (!SAFE_FILENAME_REGEX.test(filename)) {
    errors.push('SIGMATH_PUBLIC_RELEASE_FILENAME must be a safe Windows .exe filename.');
  }

  const allowedHosts = parseAllowedHosts(env.SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS);
  const urlValidation = validateDownloadUrl(env.SIGMATH_PUBLIC_RELEASE_URL, allowedHosts, filename);
  if (!urlValidation.ok) {
    errors.push(urlValidation.error);
  }

  const sha256 = (env.SIGMATH_PUBLIC_RELEASE_SHA256?.trim() ?? '').toLowerCase();
  if (!SHA256_REGEX.test(sha256)) {
    errors.push('SIGMATH_PUBLIC_RELEASE_SHA256 must be a 64-character hexadecimal SHA-256 digest.');
  }

  const rawSize = env.SIGMATH_PUBLIC_RELEASE_SIZE_BYTES?.trim() ?? '';
  const sizeBytes = /^\d+$/.test(rawSize) ? Number.parseInt(rawSize, 10) : Number.NaN;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    errors.push('SIGMATH_PUBLIC_RELEASE_SIZE_BYTES must be a positive integer byte count.');
  }

  const rawSigning = env.SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS?.trim().toLowerCase();
  if (rawSigning !== 'signed' && rawSigning !== 'unsigned_preview') {
    errors.push('SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS must be "signed" or "unsigned_preview".');
  }

  const rawCleanVm = env.SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED?.trim().toLowerCase();
  if (rawCleanVm !== 'true' && rawCleanVm !== 'false') {
    errors.push('SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED must be "true" or "false".');
  }

  if (errors.length > 0 || !urlValidation.ok || (rawSigning !== 'signed' && rawSigning !== 'unsigned_preview')) {
    return Object.freeze({
      status: 'unavailable',
      reason: 'invalid_metadata',
      summary:
        'Public release metadata failed strict schema validation, so downloads remain safely disabled until complete verified metadata is configured.',
      validationErrors: Object.freeze(errors),
    });
  }

  const notesUrl = validateOptionalNotesUrl(env.SIGMATH_PUBLIC_RELEASE_NOTES_URL, allowedHosts);

  return Object.freeze({
    status: 'available',
    release: Object.freeze({
      version,
      publishedAt,
      commitSha,
      filename,
      downloadUrl: urlValidation.url,
      sizeBytes,
      sizeDisplay: `${formatBytesHuman(sizeBytes)} (${sizeBytes.toLocaleString('en-US')} B)`,
      sha256,
      signingStatus: rawSigning,
      cleanVmVerified: rawCleanVm === 'true',
      notesUrl,
    }),
  });
}

export function buildPlatformSupportMatrix(
  releaseState: PublicReleaseResolution,
): readonly PlatformSupportRow[] {
  return Object.freeze([
    {
      platform: 'Windows 10 / 11',
      architecture: 'x64 (64-bit)',
      status: releaseState.status === 'available' ? 'available' : 'pending_release',
      statusLabel:
        releaseState.status === 'available'
          ? `Preview ${releaseState.release.version}`
          : 'Pending public authorization',
      notes:
        releaseState.status === 'available'
          ? 'Per-user installer with Host Manager and optional Runtime Provisioner for Python 3 and core Lean 4.'
          : 'Per-user Windows x64 installer (~4.5 MiB core) built and verified internally; public download opens once native release gates and owner approval complete.',
    },
    {
      platform: 'macOS',
      architecture: 'Apple Silicon / Intel',
      status: 'unavailable',
      statusLabel: 'Not available (planned)',
      notes: 'Native desktop launcher and local runtime supervision are not implemented for macOS yet.',
    },
    {
      platform: 'Linux',
      architecture: 'x64 / arm64',
      status: 'unavailable',
      statusLabel: 'Not available (planned)',
      notes: 'Native desktop launcher and local runtime supervision are not implemented for Linux yet.',
    },
  ]);
}
