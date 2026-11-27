/**
 * Typed release metadata catalog, release eligibility policy, and strict
 * fail-closed public download gate.
 *
 * Security & truthfulness invariants:
 * - Public installer downloads are DISABLED by default (`status: 'unavailable'`).
 * - Three concepts are strictly separated:
 *   1. Structurally valid artifact metadata (`validateReleaseArtifactMetadata`).
 *   2. Verified release eligibility (`evaluatePublicReleaseEligibility`): requires
 *      affirmative clean-VM verification (`cleanVmVerified === true`) AND
 *      Authenticode signing (`signingStatus === 'signed'`). Unsigned public
 *      distribution is disabled under the current release policy.
 *   3. Explicit owner publication authorization (`SIGMATH_PUBLIC_RELEASE_APPROVED=true`).
 * - Operator-provided environment metadata is NOT independent cryptographic or
 *   acceptance proof; operators must complete and verify every gate externally
 *   before setting release variables (see `apps/server/docs/PUBLIC-RELEASE-RUNBOOK.md`).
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

export type ReleaseSigningStatus = 'signed' | 'unsigned_preview';

/**
 * Structurally validated artifact metadata. May truthfully represent an unsigned
 * or non-clean-VM internal candidate; structural validity alone never grants
 * public release eligibility.
 */
export interface ReleaseArtifactMetadata {
  readonly version: string;
  readonly publishedAt: string;
  readonly commitSha: string;
  readonly filename: string;
  readonly downloadUrl: string;
  readonly sizeBytes: number;
  readonly sizeDisplay: string;
  readonly sha256: string;
  readonly signingStatus: ReleaseSigningStatus;
  readonly cleanVmVerified: boolean;
  readonly notesUrl: string | null;
}

/**
 * Narrowed metadata type for an installer that has passed structural validation,
 * public release eligibility (signed + clean-VM verified), and explicit owner
 * publication authorization.
 */
export interface ApprovedPublicRelease extends ReleaseArtifactMetadata {
  readonly signingStatus: 'signed';
  readonly cleanVmVerified: true;
}

export type ArtifactMetadataValidationResult =
  | {
      readonly ok: true;
      readonly metadata: ReleaseArtifactMetadata;
    }
  | {
      readonly ok: false;
      readonly errors: readonly string[];
    };

export type ReleaseEligibilityResult =
  | {
      readonly eligible: true;
      readonly release: ApprovedPublicRelease;
    }
  | {
      readonly eligible: false;
      readonly reasons: readonly string[];
    };

export type PublicReleaseResolution =
  | {
      readonly status: 'available';
      readonly release: ApprovedPublicRelease;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: 'not_authorized' | 'invalid_metadata' | 'not_eligible';
      readonly summary: string;
      readonly validationErrors: readonly string[];
      readonly eligibilityErrors: readonly string[];
    };

export interface MilestoneHistoryEntry {
  readonly id: string;
  readonly label: string;
  readonly date: string;
  readonly distributionState:
    | 'pending'
    | 'in_progress'
    | 'internal_verified'
    | 'internal_prototype_only'
    | 'public_available';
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
    id: 'pending-final-integrated-release',
    label: 'Pending Final Integrated Windows Installer & Complete Acceptance',
    date: 'Pending',
    distributionState: 'pending',
    distributionLabel: 'Not yet built · download closed',
    summary:
      'Public Windows x64 download remains closed until a fresh integrated installer is built from the reviewed codebase and passes full end-to-end verification and signing policy.',
    highlights: [
      'Will package the reconciled R2 distribution-safety runtime, PLATFORM-01 GUI-first notebook web bundle, and reviewed native presentation updates together.',
      'Requires full installed-product acceptance (fresh-HTTPS provisioning, repair, and uninstall/reinstall continuity) against that exact final installer binary.',
    ],
    caveats: [
      'No final release date, installer filename hash, or final byte size is claimed until the integrated installer is built and independently verified.',
      'Clean disposable Windows VM acceptance, machine-level offline verification, Authenticode signing, and explicit owner publication authorization remain open gates.',
      'macOS and Linux desktop installers remain unimplemented; cloud document synchronization remains disabled by default.',
    ],
  },
  {
    id: 'release-01c-native',
    label: 'RELEASE-01C-NATIVE — Native Windows Presentation Refinement',
    date: 'In progress',
    distributionState: 'in_progress',
    distributionLabel: 'In progress · unmerged',
    summary:
      'Native desktop presentation work for Sigmath Host Manager and Sigmath Runtime Provisioner maintained independently by the native subsystem owner.',
    highlights: [
      'Preserves existing Host Manager controls, Runtime Provisioner workflows, and reconciled installer acceptance contracts.',
    ],
    caveats: [
      'Not yet merged to main; not claimed complete while independent native review and higher-DPI verification remain pending.',
      'Does not produce a published public installer on its own.',
    ],
  },
  {
    id: 'release-integration-01',
    label: 'RELEASE-INTEGRATION-01 — Branch Reconciliation & Acceptance Harness Parity',
    date: '2026-11-27',
    distributionState: 'internal_verified',
    distributionLabel: 'Merged to main · internal verification',
    summary:
      'Reconciled native R2 distribution safety, PLATFORM-01 product web/docs, and the corrected installer acceptance harness onto main while keeping public downloads and cloud document synchronization disabled.',
    highlights: [
      'Reconciled installer acceptance harness with independent Windows canonical lock-key verification, cryptographic external installer-manifest binding, and explicit R1/R2 contract checks (11/11 harness unit tests passing).',
      'Passed bounded partial pre-provisioning live verification (6/6 checks, zero runtime downloads) on a retained pre-PLATFORM-01 internal R2 candidate.',
      'Passed integrated regression gates across server (54/54), web (283/283), Playwright E2E (107/107), UI Lab (16/16), and protected N01 input checks (14/14 + 9/9).',
    ],
    caveats: [
      'Partial pre-provisioning verification (6/6) exercised a retained pre-PLATFORM-01 R2 candidate and is distinct from Astra’s relocated R2 candidate and from final end-to-end installed acceptance.',
      'Cloud document synchronization remains explicitly disabled by default.',
    ],
  },
  {
    id: 'platform-01',
    label: 'PLATFORM-01 — Product Platform, Documentation & GUI-First Onboarding',
    date: '2026-11-26',
    distributionState: 'internal_verified',
    distributionLabel: 'Merged to main · download gated',
    summary:
      'Delivered the public Sigmath Notebook product website, 13-route implementation-driven documentation center, fail-closed download catalog, and GUI-first local notebook onboarding.',
    highlights: [
      'Documentation grounded in audited Python (128 MiB / 2 s CPU / 5 s wall) and core Lean 4 (512 MiB / 5 s CPU / 10 s wall) limits, dependencies, lossless Backup v2/v3, local agent pairing, and security boundaries.',
      'Notebook web frontend reconciled to Sigmath Host Manager and Sigmath Runtime Provisioner with a non-blocking Research Home getting-started card and offline Help & About dialog.',
      'Preserved optional Google cloud account APIs with cloud document synchronization disabled by default.',
    ],
    caveats: [
      'Requires a fresh native Windows bundle rebuild so the installed desktop package carries the updated web frontend.',
      'Does not authorize or expose a public installer download on its own.',
    ],
  },
  {
    id: 'release-01b-r2',
    label: 'RELEASE-01B-R2 — Native Distribution Safety Hardening',
    date: '2026-11-27',
    distributionState: 'internal_verified',
    distributionLabel: 'Merged to main · internal candidate',
    summary:
      'Hardened native recovery journal identity verification, process-interruption rollback, and pre-copy installer ownership enforcement under shared Windows lifecycle locks.',
    highlights: [
      'Passed 22/22 relocated Windows x64 live acceptance checks on a retained internal R2 candidate, including owner-approved CPython 3.13.18 and Lean 4.35.0 execution, cancellation, Job limits, restart, and notebook continuity.',
      'Verified native Rust unit, interruption, and ownership regressions across Host Manager, Runtime Provisioner, and execution host profiles.',
    ],
    caveats: [
      'Installed-product acceptance on Astra’s retained R2 candidate stopped before runtime provisioning on the legacy lock-count assertion prior to harness reconciliation; full installed-product acceptance awaits the final integrated installer.',
      'Unsigned internal candidate; clean disposable Windows VM verification and Authenticode signing remain open release gates.',
    ],
  },
  {
    id: 'release-01b-r1',
    label: '0.1.0-preview.1 (RELEASE-01B-R1) — Historical Internal Windows Prototype',
    date: '2026-11-26',
    distributionState: 'internal_prototype_only',
    distributionLabel: 'Historical internal prototype · unsigned',
    summary:
      'Initial per-user Windows x64 Inno Setup internal prototype (~4.5 MiB core payload) with standalone native Rust Runtime Provisioner and Host Manager.',
    highlights: [
      'Demonstrated per-user installation without administrator privileges while preserving browser IndexedDB notebooks and local runtimes across repair and uninstall/reinstall.',
      'Verified real HTTPS provisioning with SHA-256 checks, recursive ownership inventory, transactional recovery journal, and cross-process Windows locking on development hardware.',
    ],
    caveats: [
      'Historical unsigned prototype binary (signing status: unsigned_preview / Authenticode: NotSigned; clean Windows VM verification: false).',
      'Superseded by RELEASE-01B-R2 hardening; never eligible or authorized for public download.',
    ],
  },
]);

const SHA256_REGEX = /^[a-f0-9]{64}$/;
const COMMIT_REGEX = /^[a-f0-9]{40}$/;
const VERSION_REGEX = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SAFE_FILENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{1,120}\.exe$/;
const SAFE_HOSTNAME_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ISO8601_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO8601_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  const mib = kib / 1024;
  if (mib < 1024) return `${mib.toFixed(2)} MiB`;
  return `${(mib / 1024).toFixed(2)} GiB`;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === 'localhost.' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.localhost.') ||
    lower === '0.0.0.0' ||
    lower === '[::1]' ||
    lower === '::1'
  ) {
    return true;
  }
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return (
    candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
  );
}

export function isValidIso8601PublishedAt(value: string): boolean {
  const dateOnly = ISO8601_DATE_ONLY_REGEX.exec(value);
  if (dateOnly) {
    return isValidCalendarDate(
      Number.parseInt(dateOnly[1], 10),
      Number.parseInt(dateOnly[2], 10),
      Number.parseInt(dateOnly[3], 10),
    );
  }
  const ts = ISO8601_TIMESTAMP_REGEX.exec(value);
  if (!ts) return false;
  const year = Number.parseInt(ts[1], 10);
  const month = Number.parseInt(ts[2], 10);
  const day = Number.parseInt(ts[3], 10);
  const hour = Number.parseInt(ts[4], 10);
  const minute = Number.parseInt(ts[5], 10);
  const second = Number.parseInt(ts[6], 10);
  if (!isValidCalendarDate(year, month, day)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  return !Number.isNaN(Date.parse(value));
}

function parseAllowedHosts(raw: string | undefined): {
  readonly hosts: readonly string[];
  readonly invalidEntries: readonly string[];
} {
  if (!raw || !raw.trim()) {
    return { hosts: [], invalidEntries: [] };
  }
  const hosts: string[] = [];
  const invalidEntries: string[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim().toLowerCase();
    if (!entry) continue;
    if (!SAFE_HOSTNAME_REGEX.test(entry) || isLoopbackHost(entry)) {
      invalidEntries.push(entry);
      continue;
    }
    if (!hosts.includes(entry)) {
      hosts.push(entry);
    }
  }
  return { hosts, invalidEntries };
}

function hasUnsafePathSegments(rawUrl: string, pathname: string): boolean {
  if (rawUrl.includes('\\')) return true;
  if (/(?:^|\/)\.\.(?:\/|$)/.test(pathname)) return true;
  if (/%2e%2e/i.test(rawUrl) || /%2f/i.test(rawUrl) || /%5c/i.test(rawUrl)) return true;
  return false;
}

function validateDownloadUrl(
  rawUrl: string | undefined,
  allowedHosts: readonly string[],
  expectedFilename: string,
  filenameIsValid: boolean,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: false, error: 'Missing SIGMATH_PUBLIC_RELEASE_URL.' };
  }
  const trimmed = rawUrl.trim();
  if (
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('\\\\') ||
    trimmed.toLowerCase().startsWith('file:')
  ) {
    return {
      ok: false,
      error: 'Local filesystem paths and file:// URLs are forbidden for public releases.',
    };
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
  if (parsed.port !== '') {
    return { ok: false, error: 'Public release URL must use the standard HTTPS port (443).' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Public release URL must not include query parameters or fragments.' };
  }
  if (isLoopbackHost(parsed.hostname)) {
    return { ok: false, error: 'Public release URL must not target loopback hosts.' };
  }
  if (hasUnsafePathSegments(trimmed, parsed.pathname)) {
    return { ok: false, error: 'Public release URL path contains disallowed path segments.' };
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
  if (filenameIsValid && !parsed.pathname.endsWith(`/${expectedFilename}`)) {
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
): { readonly ok: true; readonly url: string | null } | { readonly ok: false; readonly error: string } {
  if (!rawUrl || !rawUrl.trim()) {
    return { ok: true, url: null };
  }
  const trimmed = rawUrl.trim();
  if (
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('\\\\') ||
    trimmed.toLowerCase().startsWith('file:')
  ) {
    return { ok: false, error: 'SIGMATH_PUBLIC_RELEASE_NOTES_URL must not be a local path or file:// URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'SIGMATH_PUBLIC_RELEASE_NOTES_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'SIGMATH_PUBLIC_RELEASE_NOTES_URL must use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'SIGMATH_PUBLIC_RELEASE_NOTES_URL must not embed credentials.' };
  }
  if (parsed.port !== '') {
    return { ok: false, error: 'SIGMATH_PUBLIC_RELEASE_NOTES_URL must use the standard HTTPS port (443).' };
  }
  if (isLoopbackHost(parsed.hostname)) {
    return { ok: false, error: 'SIGMATH_PUBLIC_RELEASE_NOTES_URL must not target loopback hosts.' };
  }
  if (allowedHosts.length === 0 || !allowedHosts.includes(parsed.hostname.toLowerCase())) {
    return {
      ok: false,
      error: 'SIGMATH_PUBLIC_RELEASE_NOTES_URL host must be listed in SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS.',
    };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Step 1: Validate structural artifact metadata only.
 * Accepts truthful `unsigned_preview` and `cleanVmVerified: false` records so
 * internal prototype metadata can be represented honestly without implying
 * public release eligibility.
 */
export function validateReleaseArtifactMetadata(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ArtifactMetadataValidationResult {
  const errors: string[] = [];

  const version = env.SIGMATH_PUBLIC_RELEASE_VERSION?.trim() ?? '';
  if (!VERSION_REGEX.test(version)) {
    errors.push('SIGMATH_PUBLIC_RELEASE_VERSION must be a valid semantic version (e.g. 0.1.0-preview.2).');
  }

  const publishedAt = env.SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT?.trim() ?? '';
  if (!publishedAt || !isValidIso8601PublishedAt(publishedAt)) {
    errors.push(
      'SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT must be a valid ISO-8601 date (YYYY-MM-DD) or UTC/offset timestamp (YYYY-MM-DDTHH:mm:ssZ).',
    );
  }

  const commitSha = (env.SIGMATH_PUBLIC_RELEASE_COMMIT?.trim() ?? '').toLowerCase();
  if (!COMMIT_REGEX.test(commitSha)) {
    errors.push('SIGMATH_PUBLIC_RELEASE_COMMIT must be a 40-character lowercase hexadecimal Git SHA.');
  }

  const filename = env.SIGMATH_PUBLIC_RELEASE_FILENAME?.trim() || 'Sigmath-Setup.exe';
  const filenameIsValid = SAFE_FILENAME_REGEX.test(filename) && !filename.includes('..');
  if (!filenameIsValid) {
    errors.push('SIGMATH_PUBLIC_RELEASE_FILENAME must be a safe Windows .exe filename.');
  }

  const { hosts: allowedHosts, invalidEntries } = parseAllowedHosts(
    env.SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS,
  );
  if (invalidEntries.length > 0) {
    errors.push(
      'SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS must contain only exact, non-loopback HTTPS hostnames (no schemes, ports, paths, or wildcards).',
    );
  }

  const urlValidation = validateDownloadUrl(
    env.SIGMATH_PUBLIC_RELEASE_URL,
    allowedHosts,
    filename,
    filenameIsValid,
  );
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

  const notesValidation = validateOptionalNotesUrl(
    env.SIGMATH_PUBLIC_RELEASE_NOTES_URL,
    allowedHosts,
  );
  if (!notesValidation.ok) {
    errors.push(notesValidation.error);
  }

  if (
    errors.length > 0 ||
    !urlValidation.ok ||
    !notesValidation.ok ||
    (rawSigning !== 'signed' && rawSigning !== 'unsigned_preview')
  ) {
    return Object.freeze({
      ok: false,
      errors: Object.freeze(errors),
    });
  }

  return Object.freeze({
    ok: true,
    metadata: Object.freeze({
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
      notesUrl: notesValidation.url,
    }),
  });
}

/**
 * Step 2: Evaluate public release eligibility against current distribution policy.
 * Structural metadata validity alone never establishes eligibility:
 * - Clean disposable Windows VM verification must be affirmatively true.
 * - Unsigned public distribution is disabled under current release policy
 *   (`signingStatus === 'signed'` required).
 */
export function evaluatePublicReleaseEligibility(
  metadata: ReleaseArtifactMetadata,
): ReleaseEligibilityResult {
  const reasons: string[] = [];

  if (!metadata.cleanVmVerified) {
    reasons.push(
      'Clean disposable Windows x64 VM verification is required before public distribution.',
    );
  }

  if (metadata.signingStatus !== 'signed') {
    reasons.push(
      'Unsigned public installer distribution is disabled under the current release policy; Authenticode signing is required.',
    );
  }

  if (reasons.length > 0 || !metadata.cleanVmVerified || metadata.signingStatus !== 'signed') {
    return Object.freeze({
      eligible: false,
      reasons: Object.freeze(reasons),
    });
  }

  return Object.freeze({
    eligible: true,
    release: Object.freeze({
      ...metadata,
      signingStatus: 'signed',
      cleanVmVerified: true,
    }),
  });
}

/**
 * Step 3: Resolve the active public Windows installer release strictly fail-closed.
 * Requires ALL three conditions:
 * 1. Explicit owner publication authorization (`SIGMATH_PUBLIC_RELEASE_APPROVED=true`).
 * 2. Structurally valid artifact metadata.
 * 3. Passing public release eligibility (`cleanVmVerified === true` and `signingStatus === 'signed'`).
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
        'No public Windows installer download is published yet. Public distribution remains closed pending final integrated installer verification, clean Windows VM testing, Authenticode signing, and explicit owner publication authorization.',
      validationErrors: Object.freeze([]),
      eligibilityErrors: Object.freeze([]),
    });
  }

  const metadataResult = validateReleaseArtifactMetadata(env);
  if (!metadataResult.ok) {
    return Object.freeze({
      status: 'unavailable',
      reason: 'invalid_metadata',
      summary:
        'Public Windows installer download is currently unavailable while release metadata verification is incomplete.',
      validationErrors: metadataResult.errors,
      eligibilityErrors: Object.freeze([]),
    });
  }

  const eligibility = evaluatePublicReleaseEligibility(metadataResult.metadata);
  if (!eligibility.eligible) {
    return Object.freeze({
      status: 'unavailable',
      reason: 'not_eligible',
      summary:
        'Public Windows installer download remains unavailable because required public release verification and signing gates are not satisfied.',
      validationErrors: Object.freeze([]),
      eligibilityErrors: eligibility.reasons,
    });
  }

  return Object.freeze({
    status: 'available',
    release: eligibility.release,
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
          : 'Pending public release',
      notes:
        releaseState.status === 'available'
          ? 'Per-user Authenticode-signed installer with Host Manager and optional Runtime Provisioner for Python 3 and core Lean 4.'
          : 'Per-user Windows x64 installer (~4.5 MiB core) verified internally; public download opens once the final integrated build passes clean Windows VM verification, Authenticode signing, and owner authorization.',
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
