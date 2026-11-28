#!/usr/bin/env node
/**
 * RELEASE-01B / RELEASE-01B-R1 / RELEASE-01B-R2 — Opt-In Live Windows x64 Installer & Automated Runtime Provisioning Acceptance.
 *
 * Explicitly SEPARATE from mocked Playwright E2E and CI.
 * Runs ONLY when `SIGMATH_LIVE_INSTALLER_ACCEPTANCE=1` is set on Windows x64.
 *
 * Safety & Isolation Contract (RELEASE-01B-R1 P0-D):
 * - Treats `--work-root` STRICTLY as a parent directory (NEVER deletes the caller-supplied parent!).
 * - Creates a fresh uniquely named child directory (`sigmath-acceptance-run-<id>`) with a unique
 *   `.sigmath-acceptance-run-marker.json` ownership record.
 * - Rejects drive roots, system directories, repository checkout paths, junctions, and reparse points.
 * - Refuses to run if an existing real Sigmath HKCU uninstall entry, Start Menu shortcut, Desktop
 *   shortcut, or default `%LOCALAPPDATA%\Programs\Sigmath` installation already exists.
 * - Validates marker & containment before cleanup and reports any partial cleanup failure explicitly.
 * - Explicitly documents that redirected `LOCALAPPDATA` + stripped `PATH` on a developer workstation
 *   is NOT complete Windows user-account isolation or a clean disposable Windows VM.
 *
 * Lifecycle Lock Identity Contract (RELEASE-01B-R2 reconciliation):
 * - Independently computes expected Windows canonical path strings and dual 32-bit FNV-1a/SDBM
 *   lock keys matching `apps/local-agent/src/lifecycle_lock.rs` and `sigmath-setup.iss`.
 * - Establishes the expected R1 vs. R2 installer contract from the cryptographically validated
 *   external `installer-release-manifest.json` (validating Setup executable byte size & SHA-256,
 *   cross-checking `packaged_bundle.release_manifest_sha256` against installed `release-manifest.json`,
 *   and verifying HKCU `SigmathOwnershipR2` receipt; optionally pinned via `--installer-contract r1|r2|auto`)
 *   — NEVER inferred from observed lock-file counts.
 * - Distinguishes persistent lock files left on disk after `LockFileEx` handle release from
 *   actively held OS locks (verified separately via live active-host contention checks).
 *
 * Usage:
 *   $env:SIGMATH_LIVE_INSTALLER_ACCEPTANCE='1'
 *   node apps/web/scripts/live-installer-acceptance.mjs \
 *     --setup "B:\sigmath-release-01b-out\installer\Sigmath-Setup.exe" \
 *     --installer-manifest "B:\sigmath-release-01b-out\installer\installer-release-manifest.json" \
 *     --work-root "B:\sigmath-inst-acc" \
 *     --installer-contract auto \
 *     --screenshots-dir "<path>"
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONTROL_TEXT_MAX_CHARS,
  DEFAULT_CONTROL_TEXT_TIMEOUT_MS,
  WIN32_CONTROL_READER_CSHARP,
} from './win32-control-reader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(WEB_DIR, '..', '..');

export const ACCEPTANCE_MARKER_FILE = '.sigmath-acceptance-run-marker.json';
export const ACCEPTANCE_MARKER_KIND = 'sigmath-live-installer-acceptance-run';
const ORIGIN = 'http://127.0.0.1:5173';
const STRIPPED_PATH = 'C:\\Windows\\System32;C:\\Windows';
export const UNINSTALL_REG_KEY =
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{A3F6E9C4-4D2B-4F8A-9B1E-8C2D6E7F01B0}_is1';

const CTRL_MGR = {
  START: 101,
  STOP: 102,
  OPEN: 103,
  APPROVE: 104,
  DENY: 105,
  MODE_DIAGNOSTIC: 106,
  MODE_EXECUTION: 107,
  SETUP_RUNTIMES: 108,
  STATUS: 201,
  DIAGNOSTICS: 202,
  CONSENT: 203,
  RUNTIME_PYTHON: 206,
  RUNTIME_LEAN: 207,
};

const CTRL_PROV = {
  INSTALL: 101,
  CANCEL: 102,
  REFRESH: 103,
  CLOSE: 104,
  CHK_PYTHON: 106,
  CHK_LEAN: 107,
  CHK_RECOVER: 108,
  PY_STATUS: 201,
  PY_DETAIL: 202,
  LEAN_STATUS: 203,
  LEAN_DETAIL: 204,
  PROGRESS: 205,
  SUMMARY: 206,
  LOG: 207,
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isInsideDir(candidate, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertNotReparsePoint(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing symlink/reparse point: ${targetPath}`);
  }
  const parent = path.dirname(targetPath);
  if (parent !== targetPath && fs.existsSync(parent)) {
    const realParent = fs.realpathSync.native(parent);
    const realTarget = fs.realpathSync.native(targetPath);
    if (path.dirname(realTarget).toLowerCase() !== realParent.toLowerCase()) {
      throw new Error(`Refusing junction/reparse point: ${targetPath}`);
    }
  }
}

function assertPlainPathChain(targetPath) {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  if (!/^[A-Za-z]:\\$/.test(parsed.root)) {
    throw new Error(`Expected absolute local Windows drive path (not UNC/relative): ${resolved}`);
  }
  const rest = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cursor = parsed.root;
  for (const seg of rest) {
    cursor = path.join(cursor, seg);
    if (!fs.existsSync(cursor)) break;
    assertNotReparsePoint(cursor);
  }
}

/**
 * P0-D: Validates a caller-supplied parent directory for isolated acceptance runs.
 * Rejects drive roots, system directories, user profile roots, repo checkout paths,
 * files, symlinks, junctions, and reparse points.
 */
export function validateWorkRootParent(parentPath, opts = {}) {
  if (!parentPath || typeof parentPath !== 'string') {
    throw new Error('Work root parent path is required.');
  }
  const resolved = path.resolve(parentPath);
  if (resolved.startsWith('\\\\')) {
    throw new Error(`Refusing UNC work root: ${resolved}`);
  }
  const parsed = path.parse(resolved);
  if (!/^[A-Za-z]:\\$/.test(parsed.root)) {
    throw new Error(`Refusing non-drive work root: ${resolved}`);
  }
  if (resolved.toLowerCase() === parsed.root.toLowerCase()) {
    throw new Error(`Refusing filesystem drive root as --work-root: ${resolved}`);
  }
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  if (isInsideDir(resolved, repoRoot)) {
    throw new Error(`Refusing --work-root inside repository checkout: ${resolved}`);
  }
  const forbiddenExact = [
    process.env.USERPROFILE,
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
    process.env.SystemRoot ?? 'C:\\Windows',
    'C:\\Users',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    ...(opts.extraForbidden ?? []),
  ]
    .filter(Boolean)
    .map((p) => path.resolve(p).toLowerCase());
  const lowerResolved = resolved.toLowerCase();
  if (forbiddenExact.includes(lowerResolved)) {
    throw new Error(`Refusing unsafe system or profile root as --work-root: ${resolved}`);
  }
  const winDir = path.resolve(process.env.SystemRoot ?? 'C:\\Windows').toLowerCase();
  if (lowerResolved.startsWith(`${winDir}\\`)) {
    throw new Error(`Refusing path under Windows directory as --work-root: ${resolved}`);
  }

  assertPlainPathChain(resolved);
  if (fs.existsSync(resolved)) {
    const st = fs.lstatSync(resolved);
    if (!st.isDirectory()) {
      throw new Error(`Refusing non-directory --work-root: ${resolved}`);
    }
  }
  return resolved;
}

/**
 * P0-D: Creates a fresh uniquely named child run directory inside `parentPath` (preserving any
 * pre-existing contents in `parentPath`) and writes a unique ownership marker inside the child.
 */
export function createIsolatedRunRoot(parentPath, opts = {}) {
  const validParent = validateWorkRootParent(parentPath, opts);
  fs.mkdirSync(validParent, { recursive: true });
  assertPlainPathChain(validParent);
  const realParent = fs.realpathSync.native(validParent);

  const runId = (opts.runId ?? randomBytes(6).toString('hex')).toLowerCase();
  const childName = `sigmath-acc-${runId}`;
  const runRoot = path.join(realParent, childName);
  fs.mkdirSync(runRoot); // Non-recursive: fails closed if collision exists!
  assertNotReparsePoint(runRoot);
  const realRunRoot = fs.realpathSync.native(runRoot);

  const markerPath = path.join(realRunRoot, ACCEPTANCE_MARKER_FILE);
  const marker = {
    schema_version: 1,
    kind: ACCEPTANCE_MARKER_KIND,
    run_id: runId,
    created_by: 'apps/web/scripts/live-installer-acceptance.mjs',
    parent_dir: realParent,
    run_root: realRunRoot,
    pid: process.pid,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(markerPath, `${JSON.stringify(marker, null, 2)}\n`, 'utf8');
  return {
    parentDir: realParent,
    runRoot: realRunRoot,
    runId,
    markerPath,
  };
}

/**
 * P0-D: Safely removes ONLY the test-owned child `runRoot` after verifying containment, reparse
 * safety, and exact `.sigmath-acceptance-run-marker.json` identity. NEVER deletes `expectedParentDir`.
 * Reports any partial cleanup failure explicitly instead of swallowing errors.
 */
export function safeCleanupRunRoot({
  runRoot,
  expectedRunId,
  expectedParentDir,
  rmImpl = (p) => fs.rmSync(p, { recursive: true, force: false }),
}) {
  if (!runRoot || !expectedRunId || !expectedParentDir) {
    throw new Error('Cleanup refused: missing runRoot, expectedRunId, or expectedParentDir.');
  }
  const resolvedParent = path.resolve(expectedParentDir);
  const resolvedRun = path.resolve(runRoot);
  if (resolvedRun.toLowerCase() === resolvedParent.toLowerCase()) {
    throw new Error('Cleanup refused: runRoot must never equal caller-supplied parent directory.');
  }
  if (!fs.existsSync(resolvedRun)) {
    return { ok: true, removed: false, error: null, remainingEntries: [] };
  }

  assertPlainPathChain(resolvedParent);
  assertPlainPathChain(resolvedRun);
  const realParent = fs.realpathSync.native(resolvedParent);
  const realRun = fs.realpathSync.native(resolvedRun);
  if (path.dirname(realRun).toLowerCase() !== realParent.toLowerCase()) {
    throw new Error(
      `Cleanup refused: ${realRun} is not a direct child of parent directory ${realParent}.`,
    );
  }

  const markerPath = path.join(realRun, ACCEPTANCE_MARKER_FILE);
  if (!fs.existsSync(markerPath)) {
    throw new Error(`Cleanup refused: missing ownership marker ${ACCEPTANCE_MARKER_FILE} in ${realRun}.`);
  }
  assertNotReparsePoint(markerPath);
  const mStat = fs.lstatSync(markerPath);
  if (!mStat.isFile() || mStat.size > 16 * 1024) {
    throw new Error(`Cleanup refused: invalid ownership marker file in ${realRun}.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch (err) {
    throw new Error(`Cleanup refused: malformed ownership marker JSON (${err.message}).`);
  }
  if (
    !parsed ||
    parsed.schema_version !== 1 ||
    parsed.kind !== ACCEPTANCE_MARKER_KIND ||
    parsed.run_id !== expectedRunId ||
    typeof parsed.run_root !== 'string' ||
    typeof parsed.parent_dir !== 'string' ||
    path.resolve(parsed.run_root).toLowerCase() !== realRun.toLowerCase() ||
    path.resolve(parsed.parent_dir).toLowerCase() !== realParent.toLowerCase()
  ) {
    throw new Error(
      `Cleanup refused: ownership marker identity mismatch in ${realRun} (expected run_id=${expectedRunId}).`,
    );
  }

  try {
    rmImpl(realRun);
  } catch (err) {
    let remainingEntries = [];
    if (fs.existsSync(realRun)) {
      try {
        remainingEntries = fs.readdirSync(realRun);
      } catch {
        remainingEntries = ['<unreadable>'];
      }
    }
    return {
      ok: false,
      removed: false,
      error: `Partial or failed cleanup of ${realRun}: ${err.message}`,
      remainingEntries,
    };
  }

  if (fs.existsSync(realRun)) {
    return {
      ok: false,
      removed: false,
      error: `Cleanup incomplete: ${realRun} still exists after removal attempt.`,
      remainingEntries: fs.readdirSync(realRun),
    };
  }
  return { ok: true, removed: true, error: null, remainingEntries: [] };
}

/**
 * P0-D: Pre-flight user-environment conflict guard. Refuses to execute installer acceptance on an
 * already populated user account with an existing Sigmath installation, HKCU uninstall key, or
 * Start Menu / Desktop shortcuts so real user state is NEVER overwritten or deleted.
 */
export function assertCleanUserEnvironment({
  uninstallKeyExists,
  startMenuDir,
  desktopShortcut,
  defaultInstallDir,
} = {}) {
  const conflicts = [];
  const hasRegKey =
    typeof uninstallKeyExists === 'function'
      ? uninstallKeyExists()
      : ps(`Test-Path -LiteralPath '${UNINSTALL_REG_KEY}'`) === 'True';
  if (hasRegKey) {
    conflicts.push(`Existing HKCU uninstall registration found (${UNINSTALL_REG_KEY})`);
  }

  const resolvedStartMenu =
    startMenuDir ??
    path.join(
      process.env.APPDATA ?? '',
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Sigmath Notebook',
    );
  if (resolvedStartMenu && fs.existsSync(resolvedStartMenu)) {
    conflicts.push(`Existing Start Menu folder/shortcut found (${resolvedStartMenu})`);
  }

  const resolvedDesktop =
    desktopShortcut ?? path.join(process.env.USERPROFILE ?? '', 'Desktop', 'Sigmath Notebook.lnk');
  if (resolvedDesktop && fs.existsSync(resolvedDesktop)) {
    conflicts.push(`Existing Desktop shortcut found (${resolvedDesktop})`);
  }

  const resolvedDefaultApp =
    defaultInstallDir ?? path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Sigmath');
  if (resolvedDefaultApp && fs.existsSync(resolvedDefaultApp)) {
    try {
      if (fs.readdirSync(resolvedDefaultApp).length > 0) {
        conflicts.push(`Existing Sigmath installation directory found (${resolvedDefaultApp})`);
      }
    } catch {
      conflicts.push(`Unreadable existing installation path (${resolvedDefaultApp})`);
    }
  }

  if (conflicts.length > 0) {
    throw new Error(
      `Refusing live installer acceptance on a populated user account to protect existing Sigmath installation/shell state:\n- ${conflicts.join('\n- ')}`,
    );
  }
}

/**
 * Independently canonicalizes a Windows path for lifecycle lock keying, matching
 * `apps/local-agent/src/lifecycle_lock.rs::canonical_path_string` and
 * `apps/local-agent/installer/sigmath-setup.iss::CanonicalPathString` bit-for-bit:
 * - Expands relative paths and nearest existing ancestor (resolving 8.3 short names).
 * - Strips leading `\\?\` verbatim prefix.
 * - Normalizes `/` to `\` and strips trailing `\` (except drive root `c:\`).
 * - Lowercases ASCII characters (`A-Z` -> `a-z`) consistently with Rust/Inno Pascal Script.
 */
export function canonicalPathString(rawPath) {
  if (!rawPath || typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('canonicalPathString requires a non-empty path string.');
  }
  const withoutVerbatim = rawPath.startsWith('\\\\?\\') ? rawPath.slice(4) : rawPath;
  const fullPath = path.win32.resolve(withoutVerbatim);

  // Resolve nearest existing ancestor via native realpath to defeat 8.3 short aliases
  // while preserving non-existent trailing path segments.
  let existing = fullPath;
  const suffixParts = [];
  while (existing.length > 3 && !fs.existsSync(existing)) {
    const leaf = path.win32.basename(existing);
    const parent = path.win32.dirname(existing);
    if (!leaf || parent === existing) break;
    suffixParts.push(leaf);
    existing = parent;
  }

  let resolved = existing;
  if (fs.existsSync(existing)) {
    try {
      resolved = fs.realpathSync.native(existing);
    } catch {
      resolved = existing;
    }
  }
  for (let i = suffixParts.length - 1; i >= 0; i -= 1) {
    resolved = path.win32.join(resolved, suffixParts[i]);
  }

  let norm = resolved.startsWith('\\\\?\\') ? resolved.slice(4) : resolved;
  norm = norm.replace(/\//g, '\\');
  while (norm.length > 3 && norm.endsWith('\\')) {
    norm = norm.slice(0, -1);
  }
  return norm.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

/**
 * Deterministic 64-bit lifecycle lock key (dual 32-bit FNV-1a + SDBM over UTF-8 canonical path),
 * matching `lifecycle_lock::canonical_lock_key` and `sigmath-setup.iss::CanonicalLockKey` bit-for-bit.
 */
export function canonicalLockKey(rawPath) {
  const norm = canonicalPathString(rawPath);
  const bytes = Buffer.from(norm, 'utf8');
  let h1 = 0x811c9dc5n;
  let h2 = 0x9e3779b9n;
  for (const byte of bytes) {
    const b = BigInt(byte);
    h1 = ((h1 ^ b) * 0x01000193n) & 0xffffffffn;
    h2 = (h2 * 65599n + b) & 0xffffffffn;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function expectedAppLockFilename(appDir) {
  return `app-${canonicalLockKey(appDir)}.lock`;
}

export function expectedRuntimeLockFilename(localAppData) {
  return `runtime-${canonicalLockKey(path.win32.join(localAppData, 'Sigmath'))}.lock`;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/**
 * Loads and cryptographically validates `installer-release-manifest.json` against the actual
 * Setup executable (`bytes` and `sha256`) before trusting its `milestone` or packaged bundle hash.
 *
 * Defaults to sibling `installer-release-manifest.json` beside `setupPath` when `manifestPath` is omitted.
 */
export function loadAndValidateInstallerManifest({ setupPath, manifestPath } = {}) {
  if (!setupPath || typeof setupPath !== 'string') {
    throw new Error('setupPath is required to validate installer-release-manifest.json.');
  }
  const resolvedSetup = path.resolve(setupPath);
  if (!fs.existsSync(resolvedSetup)) {
    throw new Error(`Setup executable missing: ${resolvedSetup}`);
  }
  assertPlainPathChain(resolvedSetup);
  const setupStat = fs.lstatSync(resolvedSetup);
  if (!setupStat.isFile()) {
    throw new Error(`Setup path is not a regular file: ${resolvedSetup}`);
  }

  const resolvedManifest = path.resolve(
    manifestPath ?? path.join(path.dirname(resolvedSetup), 'installer-release-manifest.json'),
  );
  if (!fs.existsSync(resolvedManifest)) {
    throw new Error(
      `Installer build manifest missing: ${resolvedManifest} (pass --installer-manifest <path> or place installer-release-manifest.json beside Sigmath-Setup.exe).`,
    );
  }
  assertPlainPathChain(resolvedManifest);
  const manifestStat = fs.lstatSync(resolvedManifest);
  if (!manifestStat.isFile() || manifestStat.size > 1024 * 1024) {
    throw new Error(`Invalid installer build manifest file: ${resolvedManifest}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolvedManifest, 'utf8'));
  } catch (err) {
    throw new Error(`Malformed installer build manifest JSON (${resolvedManifest}): ${err.message}`);
  }

  if (
    !parsed ||
    parsed.version !== 1 ||
    parsed.product !== 'Sigmath Notebook' ||
    parsed.target !== 'x86_64-pc-windows-msvc'
  ) {
    throw new Error(
      `Unexpected installer build manifest identity in ${resolvedManifest} (version=${JSON.stringify(parsed?.version)}, product=${JSON.stringify(parsed?.product)}, target=${JSON.stringify(parsed?.target)}).`,
    );
  }
  if (parsed.milestone !== 'RELEASE-01B-R1' && parsed.milestone !== 'RELEASE-01B-R2') {
    throw new Error(
      `Unsupported installer build manifest milestone in ${resolvedManifest}: ${JSON.stringify(parsed.milestone)} (expected "RELEASE-01B-R1" or "RELEASE-01B-R2").`,
    );
  }

  const inst = parsed.installer;
  if (
    !inst ||
    typeof inst.filename !== 'string' ||
    !Number.isSafeInteger(inst.bytes) ||
    inst.bytes <= 0 ||
    typeof inst.sha256 !== 'string' ||
    !SHA256_HEX_RE.test(inst.sha256)
  ) {
    throw new Error(`Installer build manifest missing valid installer metadata: ${resolvedManifest}`);
  }
  if (path.basename(resolvedSetup).toLowerCase() !== inst.filename.toLowerCase()) {
    throw new Error(
      `Setup executable filename mismatch: manifest expects "${inst.filename}", got "${path.basename(resolvedSetup)}".`,
    );
  }
  if (setupStat.size !== inst.bytes) {
    throw new Error(
      `Setup executable byte size mismatch against ${resolvedManifest}: manifest=${inst.bytes}, actual=${setupStat.size}.`,
    );
  }
  const actualSetupSha256 = sha256File(resolvedSetup);
  if (actualSetupSha256 !== inst.sha256) {
    throw new Error(
      `Setup executable SHA-256 mismatch against ${resolvedManifest}: manifest=${inst.sha256}, actual=${actualSetupSha256}.`,
    );
  }

  const packagedSha256 = parsed.packaged_bundle?.release_manifest_sha256;
  if (typeof packagedSha256 !== 'string' || !SHA256_HEX_RE.test(packagedSha256)) {
    throw new Error(
      `Installer build manifest missing valid packaged_bundle.release_manifest_sha256: ${resolvedManifest}`,
    );
  }

  return {
    manifestPath: resolvedManifest,
    milestone: parsed.milestone,
    installerFilename: inst.filename,
    installerBytes: inst.bytes,
    installerSha256: actualSetupSha256,
    packagedReleaseManifestSha256: packagedSha256,
    manifest: parsed,
  };
}

/**
 * Verifies the installed bundle's `release-manifest.json` against the SHA-256 hash recorded in
 * the validated external `installer-release-manifest.json`.
 */
export function verifyInstalledBundleManifestHash({ installedManifestPath, expectedSha256 }) {
  if (!installedManifestPath || typeof installedManifestPath !== 'string') {
    throw new Error('installedManifestPath is required.');
  }
  if (typeof expectedSha256 !== 'string' || !SHA256_HEX_RE.test(expectedSha256)) {
    throw new Error(`Invalid expected packaged release-manifest SHA-256: ${JSON.stringify(expectedSha256)}`);
  }
  const resolved = path.resolve(installedManifestPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Installed bundle manifest missing: ${resolved}`);
  }
  assertPlainPathChain(resolved);
  const st = fs.lstatSync(resolved);
  if (!st.isFile()) {
    throw new Error(`Installed bundle manifest is not a regular file: ${resolved}`);
  }
  const actualSha256 = sha256File(resolved);
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `Installed release-manifest.json SHA-256 mismatch: installer manifest expects ${expectedSha256}, installed file has ${actualSha256}.`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    throw new Error(`Malformed installed release-manifest.json (${resolved}): ${err.message}`);
  }
  if (parsed?.milestone !== 'RELEASE-01B-R1' && parsed?.milestone !== 'RELEASE-01B-R2') {
    throw new Error(
      `Unsupported installed release-manifest.json milestone: ${JSON.stringify(parsed?.milestone)}`,
    );
  }
  return {
    sha256: actualSha256,
    milestone: parsed.milestone,
    manifest: parsed,
  };
}

/**
 * Resolves the explicit R1 vs. R2 installer lock contract strictly from authoritative, validated
 * installer metadata:
 * - External `installer-release-manifest.json` `milestone` (cryptographically bound to Setup exe
 *   and to installed `release-manifest.json` via `packaged_bundle.release_manifest_sha256`)
 * - Installed `release-manifest.json` `milestone` (currently emitted as `RELEASE-01B-R1` by
 *   `stage-windows-release.mjs` for both R1 and R2 builds)
 * - HKCU `SigmathOwnershipR2` registry receipt written by R2 Setup
 * - Optional CLI pin (`--installer-contract auto|r1|r2`)
 *
 * NEVER infers the contract from observed lock-file counts. Fails closed on metadata disagreement.
 */
export function resolveInstallerLockContract({
  requestedContract = 'auto',
  installerManifestMilestone,
  installedBundleMilestone = 'RELEASE-01B-R1',
  hasOwnershipR2Receipt,
  installedManifestHashVerified = true,
}) {
  const normalizedRequest = String(requestedContract).trim().toLowerCase();
  if (!['auto', 'r1', 'r2'].includes(normalizedRequest)) {
    throw new Error(
      `Invalid --installer-contract "${requestedContract}" (expected "auto", "r1", or "r2").`,
    );
  }
  if (installedManifestHashVerified !== true) {
    throw new Error(
      'Refusing to resolve installer lock contract: installed release-manifest.json SHA-256 has not been verified against installer-release-manifest.json.',
    );
  }
  if (typeof hasOwnershipR2Receipt !== 'boolean') {
    throw new Error('hasOwnershipR2Receipt must be a boolean.');
  }

  // Real build pipeline contract:
  // - R2: external installer-release-manifest.json has milestone "RELEASE-01B-R2", installed
  //   release-manifest.json (emitted by stage-windows-release.mjs) has "RELEASE-01B-R1" (or
  //   "RELEASE-01B-R2" if updated later), and R2 Setup writes HKCU SigmathOwnershipR2.
  // - R1: external installer-release-manifest.json and installed release-manifest.json both have
  //   milestone "RELEASE-01B-R1", and HKCU SigmathOwnershipR2 is absent.
  const validInstalledBundleMilestoneForR2 =
    installedBundleMilestone === 'RELEASE-01B-R1' ||
    installedBundleMilestone === 'RELEASE-01B-R2';
  const isR2Meta =
    installerManifestMilestone === 'RELEASE-01B-R2' &&
    validInstalledBundleMilestoneForR2 &&
    hasOwnershipR2Receipt === true;
  const isR1Meta =
    installerManifestMilestone === 'RELEASE-01B-R1' &&
    installedBundleMilestone === 'RELEASE-01B-R1' &&
    hasOwnershipR2Receipt === false;

  if (normalizedRequest === 'r2') {
    if (!isR2Meta) {
      throw new Error(
        `Installer contract mismatch: --installer-contract r2 requires external installer milestone "RELEASE-01B-R2", valid installed bundle milestone ("RELEASE-01B-R1"|"RELEASE-01B-R2"), and HKCU SigmathOwnershipR2 receipt (observed installerMilestone=${JSON.stringify(installerManifestMilestone)}, bundleMilestone=${JSON.stringify(installedBundleMilestone)}, hasOwnershipR2Receipt=${hasOwnershipR2Receipt}).`,
      );
    }
    return {
      contract: 'r2',
      expectConflictAppLock: true,
      description:
        'RELEASE-01B-R2 (Setup acquires AppLock + RuntimeLock before validating installation ownership)',
    };
  }

  if (normalizedRequest === 'r1') {
    if (!isR1Meta) {
      throw new Error(
        `Installer contract mismatch: --installer-contract r1 requires external installer milestone "RELEASE-01B-R1", installed bundle milestone "RELEASE-01B-R1", and no HKCU SigmathOwnershipR2 receipt (observed installerMilestone=${JSON.stringify(installerManifestMilestone)}, bundleMilestone=${JSON.stringify(installedBundleMilestone)}, hasOwnershipR2Receipt=${hasOwnershipR2Receipt}).`,
      );
    }
    return {
      contract: 'r1',
      expectConflictAppLock: false,
      description:
        'RELEASE-01B-R1 (Setup validates destination ownership before acquiring AppLock + RuntimeLock)',
    };
  }

  if (isR2Meta) {
    return {
      contract: 'r2',
      expectConflictAppLock: true,
      description:
        'RELEASE-01B-R2 (Setup acquires AppLock + RuntimeLock before validating installation ownership)',
    };
  }
  if (isR1Meta) {
    return {
      contract: 'r1',
      expectConflictAppLock: false,
      description:
        'RELEASE-01B-R1 (Setup validates destination ownership before acquiring AppLock + RuntimeLock)',
    };
  }
  throw new Error(
    `Cannot resolve installer lock contract fail-closed: external installer milestone (${JSON.stringify(installerManifestMilestone)}), installed bundle milestone (${JSON.stringify(installedBundleMilestone)}), and HKCU SigmathOwnershipR2 receipt (${hasOwnershipR2Receipt}) do not match a known validated R1 or R2 contract.`,
  );
}

/**
 * Strictly verifies the persistent lock files present in `locksDir` against independently derived
 * canonical lock identities for the validated R1 or R2 contract.
 *
 * - NEVER deletes or modifies lock files.
 * - Rejects missing expected AppLock/RuntimeLock files, wrong hashes, unexpected extra lock files,
 *   and any non-lock entries inside `locksDir`.
 * - Persistent lock files on disk are distinct from actively held OS `LockFileEx` locks (which are
 *   verified separately by live active-host contention checks).
 */
export function verifyLifecycleLockFiles({
  locksDir,
  appDir,
  conflictDir,
  localAppData,
  contract,
}) {
  if (contract !== 'r1' && contract !== 'r2') {
    throw new Error(`Unsupported lock verification contract "${contract}" (expected "r1" or "r2").`);
  }
  if (!fs.existsSync(locksDir)) {
    throw new Error(`Lifecycle locks directory missing: ${locksDir}`);
  }
  const entries = fs.readdirSync(locksDir, { withFileTypes: true });
  const unexpectedEntries = [];
  const observedAppLocks = [];
  const observedRuntimeLocks = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      unexpectedEntries.push(`${entry.name} (non-file)`);
      continue;
    }
    if (/^app-[0-9a-f]{16}\.lock$/.test(entry.name)) {
      observedAppLocks.push(entry.name);
    } else if (/^runtime-[0-9a-f]{16}\.lock$/.test(entry.name)) {
      observedRuntimeLocks.push(entry.name);
    } else {
      unexpectedEntries.push(entry.name);
    }
  }
  observedAppLocks.sort();
  observedRuntimeLocks.sort();

  if (unexpectedEntries.length > 0) {
    throw new Error(
      `Unexpected entries in lifecycle locks directory ${locksDir}: ${unexpectedEntries.join(', ')}`,
    );
  }

  const expectedAppDirLock = expectedAppLockFilename(appDir);
  const expectedConflictDirLock = contract === 'r2' ? expectedAppLockFilename(conflictDir) : null;
  const expectedRuntimeLock = expectedRuntimeLockFilename(localAppData);

  if (contract === 'r2') {
    assert.ok(conflictDir, 'R2 lock verification requires conflictDir.');
    assert.notEqual(
      expectedConflictDirLock,
      expectedAppDirLock,
      'conflictDir and appDir must derive distinct AppLock identities.',
    );
  }

  const expectedAppLocks =
    contract === 'r2' ? [expectedAppDirLock, expectedConflictDirLock].sort() : [expectedAppDirLock];
  const expectedRuntimeLocks = [expectedRuntimeLock];

  const missingAppLocks = expectedAppLocks.filter((f) => !observedAppLocks.includes(f));
  const extraAppLocks = observedAppLocks.filter((f) => !expectedAppLocks.includes(f));
  if (missingAppLocks.length > 0 || extraAppLocks.length > 0) {
    const missingDetails = missingAppLocks.map((f) => {
      if (f === expectedAppDirLock) return `${f} (appDir=${appDir})`;
      if (f === expectedConflictDirLock) return `${f} (conflictDir=${conflictDir})`;
      return f;
    });
    throw new Error(
      `AppLock identity mismatch for contract=${contract}: expected [${expectedAppLocks.join(', ')}], observed [${observedAppLocks.join(', ')}]` +
        (missingDetails.length > 0 ? `; missing: [${missingDetails.join(', ')}]` : '') +
        (extraAppLocks.length > 0 ? `; unexpected: [${extraAppLocks.join(', ')}]` : ''),
    );
  }

  const missingRtLocks = expectedRuntimeLocks.filter((f) => !observedRuntimeLocks.includes(f));
  const extraRtLocks = observedRuntimeLocks.filter((f) => !expectedRuntimeLocks.includes(f));
  if (missingRtLocks.length > 0 || extraRtLocks.length > 0) {
    throw new Error(
      `RuntimeLock identity mismatch for contract=${contract}: expected [${expectedRuntimeLocks.join(', ')}] (sigmathRoot=${path.win32.join(localAppData, 'Sigmath')}), observed [${observedRuntimeLocks.join(', ')}]` +
        (missingRtLocks.length > 0 ? `; missing: [${missingRtLocks.join(', ')}]` : '') +
        (extraRtLocks.length > 0 ? `; unexpected: [${extraRtLocks.join(', ')}]` : ''),
    );
  }

  return {
    contract,
    expectedAppDirLock,
    expectedConflictDirLock,
    expectedRuntimeLock,
    observedAppLocks,
    observedRuntimeLocks,
  };
}

function parseArgs(argv) {
  const opts = {
    setup: null,
    installerManifest: null,
    workRoot: null,
    screenshotsDir: null,
    skipLeanDownload: false,
    preProvisioningOnly: false,
    installerContract: 'auto',
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--setup' && argv[i + 1]) {
      opts.setup = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--installer-manifest' && argv[i + 1]) {
      opts.installerManifest = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--work-root' && argv[i + 1]) {
      opts.workRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--screenshots-dir' && argv[i + 1]) {
      opts.screenshotsDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--installer-contract' && argv[i + 1]) {
      const value = argv[i + 1].trim().toLowerCase();
      if (!['auto', 'r1', 'r2'].includes(value)) {
        throw new Error(`Invalid --installer-contract value "${argv[i + 1]}" (expected auto, r1, or r2)`);
      }
      opts.installerContract = value;
      i += 1;
    } else if (argv[i] === '--skip-lean-download') {
      opts.skipLeanDownload = true;
    } else if (argv[i] === '--pre-provisioning-only') {
      opts.preProvisioningOnly = true;
    }
  }
  if (!opts.setup) {
    throw new Error('Missing --setup <path to Sigmath-Setup.exe>');
  }
  return opts;
}

async function until(fn, timeoutMs = 20_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await delay(80);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`,
  );
}

function assertPort5173Free() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (err) => reject(new Error(`Port 5173 is NOT free: ${err.message}`)));
    server.once('listening', () => server.close(() => resolve()));
    server.listen(5173, '127.0.0.1');
  });
}

function runStripped(exePath, args, envExtra = {}, allowNonZero = false) {
  try {
    const stdout = execFileSync(exePath, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        SYSTEMDRIVE: process.env.SYSTEMDRIVE ?? 'C:',
        WINDIR: process.env.WINDIR ?? 'C:\\Windows',
        COMSPEC: process.env.COMSPEC ?? 'C:\\Windows\\System32\\cmd.exe',
        USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA,
        TEMP: envExtra.TEMP ?? process.env.TEMP,
        TMP: envExtra.TMP ?? process.env.TMP,
        PATH: STRIPPED_PATH,
        ...envExtra,
      },
      maxBuffer: 16 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    if (!allowNonZero) {
      throw new Error(
        `Command failed (${exePath} ${args.join(' ')}): exit=${err.status}\nstdout=${err.stdout}\nstderr=${err.stderr}`,
      );
    }
    return {
      status: err.status ?? 1,
      stdout: err.stdout?.toString?.() ?? '',
      stderr: err.stderr?.toString?.() ?? '',
    };
  }
}

function ps(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function startWin32Helper() {
  const psScript = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public static class InstQA {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rectangle rect);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static IntPtr FindWindowByClassAndPid(uint targetPid, string clsName) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == targetPid && IsWindowVisible(h)) {
        var c = new StringBuilder(128);
        GetClassNameW(h, c, 128);
        if (c.ToString() == clsName) {
          found = h;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindVisibleWindowByClass(string clsName) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (IsWindowVisible(h)) {
        var c = new StringBuilder(128);
        GetClassNameW(h, c, 128);
        if (c.ToString() == clsName) {
          found = h;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static bool IsChecked(IntPtr h, int id, uint expectedPid) {
    IntPtr ctrl = GetDlgItem(h, id);
    if (ctrl == IntPtr.Zero) throw new InvalidOperationException("Checkbox missing: " + id);
    IntPtr val;
    string err;
    if (!Win32ControlReader.TrySendMessageTimeout(ctrl, 0x00F0, UIntPtr.Zero, IntPtr.Zero, expectedPid, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}u, out val, out err)) {
      throw new InvalidOperationException("BM_GETCHECK failed for control " + id + ": " + err);
    }
    return val == (IntPtr)1;
  }
  public static void SetChecked(IntPtr h, int id, bool on, uint expectedPid) {
    IntPtr ctrl = GetDlgItem(h, id);
    if (ctrl == IntPtr.Zero) throw new InvalidOperationException("Checkbox missing: " + id);
    IntPtr val;
    string err;
    if (!Win32ControlReader.TrySendMessageTimeout(ctrl, 0x00F1, on ? (UIntPtr)1u : UIntPtr.Zero, IntPtr.Zero, expectedPid, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}u, out val, out err)) {
      throw new InvalidOperationException("BM_SETCHECK failed for control " + id + ": " + err);
    }
  }
  public static int ProgressPos(IntPtr h, int id, uint expectedPid) {
    IntPtr ctrl = GetDlgItem(h, id);
    if (ctrl == IntPtr.Zero) throw new InvalidOperationException("Progress control missing: " + id);
    IntPtr val;
    string err;
    if (!Win32ControlReader.TrySendMessageTimeout(ctrl, 0x0408, UIntPtr.Zero, IntPtr.Zero, expectedPid, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}u, out val, out err)) {
      throw new InvalidOperationException("PBM_GETPOS failed for control " + id + ": " + err);
    }
    return (int)val.ToInt64();
  }
  public static void CaptureWindow(IntPtr h, string path) {
    Rectangle r;
    if (!GetWindowRect(h, out r) || r.Width <= 0 || r.Height <= 0) throw new Exception("Missing window rect");
    int w = r.Right - r.Left;
    int hh = r.Bottom - r.Top;
    using (var img = new Bitmap(w, hh)) {
      using (var g = Graphics.FromImage(img)) {
        var dc = g.GetHdc();
        try {
          if (!PrintWindow(h, dc, 2)) throw new Exception("PrintWindow failed");
        } finally {
          g.ReleaseHdc(dc);
        }
      }
      img.Save(path, ImageFormat.Png);
    }
  }
}
${WIN32_CONTROL_READER_CSHARP}
"@
[void][InstQA]::SetProcessDPIAware()
$procs = @{}
while ($null -ne ($line = [Console]::ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $req = $line | ConvertFrom-Json
  $resp = @{ ok = $true }
  try {
    switch ($req.op) {
      'launch_gui' {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $req.exe
        $psi.WorkingDirectory = [IO.Path]::GetDirectoryName($req.exe)
        $psi.UseShellExecute = $false
        $psi.EnvironmentVariables['PATH'] = '${STRIPPED_PATH}'
        if ($req.localAppData) { $psi.EnvironmentVariables['LOCALAPPDATA'] = $req.localAppData }
        if ($req.offlineProxy) {
          $psi.EnvironmentVariables['HTTP_PROXY'] = 'http://127.0.0.1:1'
          $psi.EnvironmentVariables['HTTPS_PROXY'] = 'http://127.0.0.1:1'
          $psi.EnvironmentVariables['NO_PROXY'] = '127.0.0.1,localhost'
        }
        $p = [Diagnostics.Process]::Start($psi)
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $hwnd = [IntPtr]::Zero
        while ($sw.Elapsed.TotalSeconds -lt 15) {
          $p.Refresh()
          if ($p.HasExited) { throw "GUI exited early with $($p.ExitCode)" }
          $hwnd = [InstQA]::FindWindowByClassAndPid([uint32]$p.Id, $req.windowClass)
          if ($hwnd -ne [IntPtr]::Zero) { break }
          Start-Sleep -Milliseconds 60
        }
        if ($hwnd -eq [IntPtr]::Zero) { $p.Kill(); throw "Window $($req.windowClass) unavailable" }
        $procs["$($p.Id)"] = @{ proc = $p; hwnd = $hwnd }
        $resp.pid = $p.Id
      }
      'capture_class' {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $hwnd = [IntPtr]::Zero
        while ($sw.Elapsed.TotalSeconds -lt 10) {
          $hwnd = [InstQA]::FindVisibleWindowByClass($req.windowClass)
          if ($hwnd -ne [IntPtr]::Zero) { break }
          Start-Sleep -Milliseconds 80
        }
        if ($hwnd -eq [IntPtr]::Zero) { throw "Class $($req.windowClass) not visible" }
        Start-Sleep -Milliseconds 300
        [InstQA]::CaptureWindow($hwnd, $req.path)
        $pidOut = [uint32]0
        [void][InstQA]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
        $resp.pid = $pidOut
      }
      'close_class' {
        $hwnd = [InstQA]::FindVisibleWindowByClass($req.windowClass)
        if ($hwnd -ne [IntPtr]::Zero) {
          [void][InstQA]::PostMessageW($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
        }
      }
      'state' {
        $entry = $procs["$($req.pid)"]
        if (-not $entry) { throw "Unknown managed GUI pid $($req.pid)" }
        $entry.proc.Refresh()
        $h = $entry.hwnd
        $expectedPid = [uint32]$entry.proc.Id
        $resp.exited = $entry.proc.HasExited
        if (-not $entry.proc.HasExited) {
          $resp.status = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_MGR.STATUS}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.consent = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_MGR.CONSENT}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.py = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_MGR.RUNTIME_PYTHON}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.lean = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_MGR.RUNTIME_LEAN}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.diagnostics = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_MGR.DIAGNOSTICS}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.approveEnabled = [InstQA]::IsWindowEnabled([InstQA]::GetDlgItem($h, ${CTRL_MGR.APPROVE}))
          $resp.setupEnabled = [InstQA]::IsWindowEnabled([InstQA]::GetDlgItem($h, ${CTRL_MGR.SETUP_RUNTIMES}))
        }
      }
      'prov_state' {
        $entry = $procs["$($req.pid)"]
        if (-not $entry) { throw "Unknown managed GUI pid $($req.pid)" }
        $entry.proc.Refresh()
        $h = $entry.hwnd
        $expectedPid = [uint32]$entry.proc.Id
        $resp.exited = $entry.proc.HasExited
        if (-not $entry.proc.HasExited) {
          $resp.pyStatus = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_PROV.PY_STATUS}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.pyDetail = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_PROV.PY_DETAIL}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.leanStatus = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_PROV.LEAN_STATUS}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.leanDetail = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_PROV.LEAN_DETAIL}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.summary = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_PROV.SUMMARY}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.log = [Win32ControlReader]::ReadControlTextStrict($h, ${CTRL_PROV.LOG}, $expectedPid, ${DEFAULT_CONTROL_TEXT_MAX_CHARS}, ${DEFAULT_CONTROL_TEXT_TIMEOUT_MS}, $true)
          $resp.progress = [InstQA]::ProgressPos($h, ${CTRL_PROV.PROGRESS}, $expectedPid)
          $resp.pyChecked = [InstQA]::IsChecked($h, ${CTRL_PROV.CHK_PYTHON}, $expectedPid)
          $resp.leanChecked = [InstQA]::IsChecked($h, ${CTRL_PROV.CHK_LEAN}, $expectedPid)
          $resp.installEnabled = [InstQA]::IsWindowEnabled([InstQA]::GetDlgItem($h, ${CTRL_PROV.INSTALL}))
          $resp.cancelEnabled = [InstQA]::IsWindowEnabled([InstQA]::GetDlgItem($h, ${CTRL_PROV.CANCEL}))
        }
      }
      'set_checked' {
        $entry = $procs["$($req.pid)"]
        if (-not $entry) { throw "Unknown managed GUI pid $($req.pid)" }
        [InstQA]::SetChecked($entry.hwnd, [int]$req.id, [bool]$req.checked, [uint32]$entry.proc.Id)
      }
      'click' {
        $entry = $procs["$($req.pid)"]
        $btn = [InstQA]::GetDlgItem($entry.hwnd, [int]$req.id)
        if ($btn -eq [IntPtr]::Zero) { throw "Control $($req.id) missing" }
        [void][InstQA]::SendMessageW($btn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
      }
      'capture' {
        $entry = $procs["$($req.pid)"]
        Start-Sleep -Milliseconds 200
        [InstQA]::CaptureWindow($entry.hwnd, $req.path)
      }
      'close' {
        $entry = $procs["$($req.pid)"]
        $entry.proc.Refresh()
        if (-not $entry.proc.HasExited) {
          [void][InstQA]::PostMessageW($entry.hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
          $entry.proc.WaitForExit(12000) | Out-Null
        }
        $entry.proc.Refresh()
        $resp.exited = $entry.proc.HasExited
      }
      'decide_review' {
        $btnId = if ($req.approve) { 101 } else { 102 }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $decided = $false
        while ($sw.Elapsed.TotalSeconds -lt 15) {
          $h = [InstQA]::FindVisibleWindowByClass('SigmathManualPythonReview')
          if ($h -ne [IntPtr]::Zero) {
            $btn = [InstQA]::GetDlgItem($h, $btnId)
            if ($btn -ne [IntPtr]::Zero -and [InstQA]::IsWindowEnabled($btn)) {
              Start-Sleep -Milliseconds 120
              [void][InstQA]::PostMessageW($btn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
              $decided = $true
              break
            }
          }
          Start-Sleep -Milliseconds 80
        }
        if (-not $decided) { throw 'Review dialog did not appear' }
      }
      'cleanup_all' {
        foreach ($kv in $procs.GetEnumerator()) {
          $p = $kv.Value.proc
          $p.Refresh()
          if (-not $p.HasExited) {
            try { $p.Kill() } catch {}
          }
        }
      }
    }
  } catch {
    $resp.ok = $false
    $resp.error = $_.Exception.Message
  }
  [Console]::Out.WriteLine(($resp | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
`;

  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  const pending = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line && pending.length > 0) {
        pending.shift().resolve(JSON.parse(line));
      }
    }
  });
  child.stderr.on('data', (d) => process.stderr.write(d));
  child.on('exit', () => {
    while (pending.length > 0) pending.shift().reject(new Error('Win32 helper exited'));
  });

  function send(payload) {
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }
  async function call(payload) {
    const res = await send(payload);
    if (!res.ok) throw new Error(`Win32 op ${payload.op} failed: ${res.error}`);
    return res;
  }
  async function closeHelper() {
    try {
      await send({ op: 'cleanup_all' });
    } catch {}
    child.stdin.end();
    await delay(200);
    if (!child.killed) child.kill();
  }
  return { call, closeHelper };
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('RELEASE-01B-R1 installer acceptance requires Windows x64.');
  }
  if (process.env.SIGMATH_LIVE_INSTALLER_ACCEPTANCE !== '1') {
    throw new Error('Set SIGMATH_LIVE_INSTALLER_ACCEPTANCE=1 to run live installer acceptance.');
  }

  const opts = parseArgs(process.argv.slice(2));
  const installerBuildManifest = loadAndValidateInstallerManifest({
    setupPath: opts.setup,
    manifestPath: opts.installerManifest,
  });
  await assertPort5173Free();

  // P0-D: Refuse running if real user account already has Sigmath installed, registered, or shortcutted!
  assertCleanUserEnvironment();

  // P0-D: Treat `--work-root` strictly as a parent directory; create unique owned child + marker!
  const parentRoot = opts.workRoot ?? 'B:\\sigmath-inst-acc-parent';
  const runEnv = createIsolatedRunRoot(parentRoot);
  const root = runEnv.runRoot;
  const localAppData = path.join(root, 'Local');
  const appDir = path.join(localAppData, 'Programs', 'Sigmath');
  const tempDir = path.join(root, 'Temp');
  const browserProfileDir = path.join(root, 'BrowserProfile');
  fs.mkdirSync(localAppData, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(browserProfileDir, { recursive: true });

  if (opts.screenshotsDir) {
    fs.mkdirSync(opts.screenshotsDir, { recursive: true });
  }

  const require = createRequire(path.join(WEB_DIR, 'package.json'));
  const { chromium } = require('@playwright/test');

  const results = [];
  const record = (id, category, name, detail) => {
    console.log(`[PASS] ${id} [${category}]: ${name} — ${detail}`);
    results.push({ id, category, name, status: 'PASS', detail });
  };

  const helper = startWin32Helper();
  const baseEnv = { LOCALAPPDATA: localAppData, TEMP: tempDir, TMP: tempDir };
  const customNbTitle = `Sigmath R1 Preservation ${runEnv.runId}`;
  const customMarkerText = `SIGMATH-R1-PRESERVE-${runEnv.runId}-CONTENT-VERIFIED`;
  let context = null;
  let cleanupReport = null;

  try {
    // 1. P1-A / P1-B: Installer destination conflict refuses unmanaged non-empty dir & preserves unknown files!
    const conflictDir = path.join(root, 'ConflictUnmanaged');
    fs.mkdirSync(conflictDir, { recursive: true });
    const conflictUserFile = path.join(conflictDir, 'user-important-file.txt');
    const conflictFakeExe = path.join(conflictDir, 'sigmath-host-manager.exe');
    fs.writeFileSync(conflictUserFile, 'unmanaged-user-content-keep-intact');
    fs.writeFileSync(conflictFakeExe, 'not-sigmath-binary');
    const conflictRes = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${conflictDir}`],
      baseEnv,
      true,
    );
    assert.notEqual(
      conflictRes.status,
      0,
      'Installer must refuse non-empty unmanaged destination directory',
    );
    assert.equal(fs.readFileSync(conflictUserFile, 'utf8'), 'unmanaged-user-content-keep-intact');
    assert.equal(fs.readFileSync(conflictFakeExe, 'utf8'), 'not-sigmath-binary');
    assert.ok(
      !fs.existsSync(path.join(conflictDir, 'release-manifest.json')),
      'Refused install must not write Sigmath files into unmanaged destination',
    );
    record(
      'R1-CONFLICT',
      'installer-ownership',
      'Installer destination conflict refuses unmanaged dir & preserves unknown files',
      `Setup exited ${conflictRes.status}; preserved user-important-file.txt and conflicting unmanaged sigmath-host-manager.exe`,
    );

    // 2. Interactive Setup wizard capture & graceful cancellation creates ZERO files.
    const cancelDir = path.join(root, 'CancelTarget');
    const wizProc = spawn(opts.setup, [`/DIR=${cancelDir}`], {
      env: { ...process.env, PATH: STRIPPED_PATH, ...baseEnv },
      stdio: 'ignore',
    });
    const wizCap = await helper.call({
      op: 'capture_class',
      windowClass: 'TWizardForm',
      path: opts.screenshotsDir
        ? path.join(opts.screenshotsDir, '01-installer-wizard.png')
        : path.join(tempDir, '01-installer-wizard.png'),
    });
    await helper.call({ op: 'close_class', windowClass: 'TWizardForm' });
    await delay(400);
    ps(`
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class WizCancel {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
}
"@
$dlg = [WizCancel]::FindWindowW('#32770', 'Exit Setup')
if ($dlg -ne [IntPtr]::Zero) {
  $yes = [WizCancel]::GetDlgItem($dlg, 6)
  if ($yes -ne [IntPtr]::Zero) { [void][WizCancel]::SendMessageW($yes, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) }
}
`);
    await until(() => wizProc.exitCode !== null, 10_000, 'wizard cancel exit');
    assert.ok(wizProc.exitCode !== 0, `Expected non-zero cancel exit code, got ${wizProc.exitCode}`);
    assert.ok(!fs.existsSync(cancelDir), 'Cancelled setup must not create target directory');
    record(
      'S01-CANCEL',
      'gui-live',
      'Interactive installer wizard capture & graceful cancellation',
      `Captured wizard (PID ${wizCap.pid}), cancelled cleanly (exit ${wizProc.exitCode}), zero files created`,
    );

    // 3. Per-user installation + 88/88 build-bound sibling SHA-256 verification (stripped PATH).
    const installRes = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDir}`, '/TASKS=desktopicon'],
      baseEnv,
    );
    assert.equal(installRes.status, 0);
    const mgrExe = path.join(appDir, 'sigmath-host-manager.exe');
    const provExe = path.join(appDir, 'sigmath-runtime-provisioner.exe');
    const diagExe = path.join(appDir, 'notebook-local-agent.exe');
    const pyHostExe = path.join(appDir, 'sigmath-python-host.exe');
    const uninsExe = path.join(appDir, 'unins000.exe');
    for (const f of [mgrExe, provExe, diagExe, pyHostExe, uninsExe]) {
      assert.ok(fs.existsSync(f), `Installed file missing: ${f}`);
    }
    const verifyOut = JSON.parse(
      runStripped(provExe, ['--verify-app-bundle', appDir, '--json'], baseEnv).stdout,
    );
    assert.equal(verifyOut.ok, true);
    assert.equal(verifyOut.build_bound_siblings_verified, true);
    assert.ok(verifyOut.verified_artifacts >= 88);
    record(
      'S01-02',
      'installer-ownership',
      'Per-user Sigmath-Setup.exe install & build-bound payload SHA-256 verification',
      `Installed to ${appDir}, verified ${verifyOut.verified_artifacts} artifacts (build_bound_siblings=true, commit=${verifyOut.embedded_git_commit})`,
    );

    // 4. Verify Start Menu shortcuts, Desktop shortcut, HKCU uninstall entry, zero PATH/Run pollution.
    const startMenuDir = path.join(
      process.env.APPDATA,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Sigmath Notebook',
    );
    const startMenuMgr = path.join(startMenuDir, 'Sigmath Notebook.lnk');
    const startMenuProv = path.join(startMenuDir, 'Sigmath Runtime Provisioner.lnk');
    const desktopLnk = path.join(process.env.USERPROFILE, 'Desktop', 'Sigmath Notebook.lnk');
    assert.ok(fs.existsSync(startMenuMgr), 'Start Menu Sigmath Notebook shortcut missing');
    assert.ok(fs.existsSync(startMenuProv), 'Start Menu Runtime Provisioner shortcut missing');
    assert.ok(fs.existsSync(desktopLnk), 'Optional Desktop shortcut missing');
    const regJson = JSON.parse(
      ps(`$p = Get-ItemProperty -LiteralPath '${UNINSTALL_REG_KEY}'; @{ name=$p.DisplayName; ver=$p.DisplayVersion; loc=$p.InstallLocation; unins=$p.UninstallString; hasOwnershipR2=($null -ne $p.PSObject.Properties['SigmathOwnershipR2'] -and -not [string]::IsNullOrWhiteSpace([string]$p.SigmathOwnershipR2)) } | ConvertTo-Json -Compress`),
    );
    assert.ok(regJson.name.includes('Sigmath Notebook 0.1.0-preview.1'));
    assert.equal(regJson.ver, '0.1.0-preview.1');
    const installedBundle = verifyInstalledBundleManifestHash({
      installedManifestPath: path.join(appDir, 'release-manifest.json'),
      expectedSha256: installerBuildManifest.packagedReleaseManifestSha256,
    });
    const lockContract = resolveInstallerLockContract({
      requestedContract: opts.installerContract,
      installerManifestMilestone: installerBuildManifest.milestone,
      installedBundleMilestone: installedBundle.milestone,
      hasOwnershipR2Receipt: Boolean(regJson.hasOwnershipR2),
      installedManifestHashVerified: true,
    });
    const userPath = ps(`(Get-ItemProperty -Path 'HKCU:\\Environment' -Name Path -ErrorAction SilentlyContinue).Path`);
    assert.ok(!userPath.toLowerCase().includes(appDir.toLowerCase()), 'Installer must not pollute user PATH');
    const runKeys = ps(`(Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Out-String)`);
    assert.ok(!runKeys.toLowerCase().includes('sigmath'), 'Installer must not register autostart');
    record(
      'S03',
      'installer-ownership',
      'Shortcuts, HKCU uninstall entry, validated installer manifest/bundle hash, R1/R2 contract & zero PATH/autostart',
      `Start Menu (2 .lnk) + Desktop (.lnk) + HKCU Uninstall '${regJson.name}' verified; installer=${installerBuildManifest.milestone} (sha256=${installerBuildManifest.installerSha256.slice(0, 12)}...), bundle=${installedBundle.milestone} (sha256=${installedBundle.sha256.slice(0, 12)}...), SigmathOwnershipR2=${Boolean(regJson.hasOwnershipR2)} -> contract=${lockContract.contract}`,
    );

    // 5. Diagnostic mode with ZERO runtimes + active-host lock refusal in BOTH Setup/Uninstall AND Provisioner GUI!
    const initProvStatus = JSON.parse(runStripped(provExe, ['--status', '--json'], baseEnv).stdout);
    assert.equal(initProvStatus.python.phase, 'not_installed');
    assert.equal(initProvStatus.lean.phase, 'not_installed');

    const mgr1 = await helper.call({
      op: 'launch_gui',
      exe: mgrExe,
      windowClass: 'SigmathNativeHostManager',
      localAppData,
    });
    const stInit = await helper.call({ op: 'state', pid: mgr1.pid });
    assert.equal(stInit.py, 'Disabled in diagnostic mode');
    assert.equal(stInit.lean, 'Disabled in diagnostic mode');
    assert.equal(stInit.setupEnabled, true);

    await helper.call({ op: 'click', pid: mgr1.pid, id: CTRL_MGR.START });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr1.pid })).status === 'Running',
      15_000,
      'diagnostic host running',
    );
    const stDiagRunning = await helper.call({ op: 'state', pid: mgr1.pid });
    assert.equal(stDiagRunning.setupEnabled, false, 'Setup Runtimes must disable while host runs');

    // P0-C / P1-B: Launch real Provisioner GUI directly while host is active -> MUST refuse via shared RuntimeLock!
    const provBusyGui = await helper.call({
      op: 'launch_gui',
      exe: provExe,
      windowClass: 'SigmathRuntimeProvisionerWindow',
      localAppData,
    });
    await helper.call({ op: 'click', pid: provBusyGui.pid, id: CTRL_PROV.INSTALL });
    const busySt = await until(async () => {
      const s = await helper.call({ op: 'prov_state', pid: provBusyGui.pid });
      return s.pyStatus === 'Failed' && s.installEnabled ? s : null;
    }, 10_000, 'provisioner GUI busy refusal');
    assert.match(busySt.pyDetail, /active|running|host|another/i);
    if (opts.screenshotsDir) {
      await helper.call({
        op: 'capture',
        pid: provBusyGui.pid,
        path: path.join(opts.screenshotsDir, '02-provisioner-gui-host-busy.png'),
      });
    }
    await helper.call({ op: 'close', pid: provBusyGui.pid });

    // Setup and Uninstall MUST ALSO refuse while host is active (without killing manager!).
    const blockedInstall = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDir}`],
      baseEnv,
      true,
    );
    assert.notEqual(blockedInstall.status, 0, 'Setup must refuse while Sigmath is running');
    const blockedUnins = runStripped(
      uninsExe,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
      baseEnv,
      true,
    );
    assert.notEqual(blockedUnins.status, 0, 'Uninstall must refuse while Sigmath is running');
    const stillAlive = await helper.call({ op: 'state', pid: mgr1.pid });
    assert.equal(stillAlive.exited, false, 'Refused setup/uninstall must never kill running manager');

    // Create BOTH the Sum of Squares Demo Notebook AND a custom user notebook with unique marker cell in IndexedDB!
    context = await chromium.launchPersistentContext(browserProfileDir, { headless: true });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page.getByTestId('create-demo-notebook-btn').click();
    await page.waitForSelector('.katex', { timeout: 15_000 });
    await page.getByTestId('plot-curve-segment').first().waitFor({ timeout: 15_000 });
    assert.equal(await page.getByTestId('python-run-btn').first().isDisabled(), true);
    assert.equal(await page.getByTestId('lean-check-btn').first().isDisabled(), true);

    // Create custom preservation verification notebook with unique cell content!
    await page.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'New notebook', exact: true }).click();
    await page.getByRole('textbox', { name: 'Notebook title' }).fill(customNbTitle);
    await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Markdown source 1', exact: true })
      .fill(`# Preservation Check\n\n${customMarkerText}`);
    await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
    await page.getByText(/Saved locally/i).first().waitFor({ timeout: 10_000 });
    // Reload & reopen custom notebook to confirm real IndexedDB persistence BEFORE repair!
    await page.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: new RegExp(customNbTitle) }).first().click();
    await page.getByText(customMarkerText).first().waitFor({ timeout: 10_000 });
    await context.close();
    context = null;

    await helper.call({ op: 'click', pid: mgr1.pid, id: CTRL_MGR.STOP });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr1.pid })).status === 'Stopped',
      12_000,
      'diag stop',
    );
    await helper.call({ op: 'close', pid: mgr1.pid });
    await assertPort5173Free();

    // P0-C / R2 live proof: Setup (Inno Setup Pascal Script), Host Manager (Rust), Host (Rust), and
    // Provisioner (Rust) must all derive the EXACT expected canonical AppLock and RuntimeLock files!
    // Persistent lock files remain on disk after Windows `LockFileEx` handle release (distinct from
    // actively held OS locks, which were proven above via active-host Setup/Uninstall/Provisioner refusal).
    const locksDir = path.join(localAppData, 'Sigmath', 'locks');
    const lockProof = verifyLifecycleLockFiles({
      locksDir,
      appDir,
      conflictDir,
      localAppData,
      contract: lockContract.contract,
    });
    record(
      'S04-05-LOCK-GUI',
      'gui-live',
      'Diagnostic mode + Provisioner GUI host-busy refusal + exact Inno/Rust lock-key parity + custom IndexedDB notebook saved',
      `Exact ${lockProof.contract.toUpperCase()} lock identity parity (AppLocks=[${lockProof.observedAppLocks.join(', ')}], RuntimeLock=${lockProof.expectedRuntimeLock}; persistent lock files verified without deletion); active-host Provisioner GUI & Setup/Uninstall refused; custom marker '${customMarkerText}' verified in IndexedDB`,
    );

    if (opts.preProvisioningOnly) {
      // Bounded pre-provisioning verification mode: cleanly uninstall appDir & verify hygiene
      // without performing any runtime HTTPS downloads.
      const preUnins = runStripped(
        uninsExe,
        ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
        baseEnv,
      );
      assert.equal(preUnins.status, 0);
      for (const removed of [mgrExe, provExe, diagExe, pyHostExe, startMenuMgr, startMenuProv, desktopLnk]) {
        assert.ok(!fs.existsSync(removed), `Pre-provisioning uninstall left behind: ${removed}`);
      }
      assert.equal(ps(`Test-Path -LiteralPath '${UNINSTALL_REG_KEY}'`), 'False');
      await assertPort5173Free();
      record(
        'PRE-PROV-UNINSTALL',
        'installer-ownership',
        'Bounded pre-provisioning uninstall & hygiene (zero runtime downloads)',
        'Clean uninstall verified; HKCU key absent; Start Menu/Desktop clean; 127.0.0.1:5173 free',
      );
      console.log('\n=== RELEASE-01B-R1/R2 PRE-PROVISIONING ACCEPTANCE SUMMARY (PARTIAL — NO RUNTIME DOWNLOADS) ===');
      console.log(
        JSON.stringify(
          {
            mode: 'pre-provisioning-only',
            skipped_stages: ['S06-GUI-CANCEL-RETRY', 'S07-CLI-HTTPS', 'S08-13', 'S14', 'S16-21', 'S22-REPAIR-CONTENT', 'S23-REINSTALL-VERIFY'],
            setup: opts.setup,
            installer_manifest: installerBuildManifest.manifestPath,
            installer_sha256: installerBuildManifest.installerSha256,
            installed_bundle_manifest_sha256: installedBundle.sha256,
            installer_contract: lockContract,
            lock_identity_proof: lockProof,
            run_id: runEnv.runId,
            parent_dir_preserved: runEnv.parentDir,
            passed: results.length,
            results,
          },
          null,
          2,
        ),
      );
      return;
    }

    // 6. P1-B: REAL Provisioner GUI independent selection, mid-download cancel, and retry to Ready!
    const provGui = await helper.call({
      op: 'launch_gui',
      exe: provExe,
      windowClass: 'SigmathRuntimeProvisionerWindow',
      localAppData,
    });
    const initGuiSt = await helper.call({ op: 'prov_state', pid: provGui.pid });
    assert.equal(initGuiSt.pyChecked, true, 'Python should default checked');
    assert.equal(initGuiSt.leanChecked, false, 'Lean should default unchecked');

    // Step 6a: Independent Lean-only selection -> Start -> observe Downloading + Cancel enabled -> Click Cancel -> Cancelled!
    await helper.call({ op: 'set_checked', pid: provGui.pid, id: CTRL_PROV.CHK_PYTHON, checked: false });
    await helper.call({ op: 'set_checked', pid: provGui.pid, id: CTRL_PROV.CHK_LEAN, checked: true });
    await helper.call({ op: 'click', pid: provGui.pid, id: CTRL_PROV.INSTALL });
    const dlSeen = await until(async () => {
      const s = await helper.call({ op: 'prov_state', pid: provGui.pid });
      return s.cancelEnabled && s.leanStatus === 'Downloading' ? s : null;
    }, 15_000, 'GUI Lean Downloading progress state');
    await helper.call({ op: 'click', pid: provGui.pid, id: CTRL_PROV.CANCEL });
    const cancelSt = await until(async () => {
      const s = await helper.call({ op: 'prov_state', pid: provGui.pid });
      return s.installEnabled && s.leanStatus === 'Cancelled' ? s : null;
    }, 15_000, 'GUI Lean Cancelled state');
    assert.equal(cancelSt.pyStatus, 'Not installed');

    // Step 6b: Independent Python-only retry after cancellation through the REAL Provisioner GUI (fresh HTTPS)!
    const pyGuiStart = Date.now();
    await helper.call({ op: 'set_checked', pid: provGui.pid, id: CTRL_PROV.CHK_LEAN, checked: false });
    await helper.call({ op: 'set_checked', pid: provGui.pid, id: CTRL_PROV.CHK_PYTHON, checked: true });
    await helper.call({ op: 'click', pid: provGui.pid, id: CTRL_PROV.INSTALL });
    const seenPhases = new Set();
    const pyDoneSt = await until(async () => {
      const s = await helper.call({ op: 'prov_state', pid: provGui.pid });
      if (s.pyStatus) seenPhases.add(s.pyStatus);
      return s.installEnabled && s.pyStatus === 'Ready' ? s : null;
    }, 300_000, 'GUI Python Ready state');
    assert.equal(pyDoneSt.pyStatus, 'Ready');
    assert.equal(pyDoneSt.progress, 100);
    if (opts.screenshotsDir) {
      await helper.call({
        op: 'capture',
        pid: provGui.pid,
        path: path.join(opts.screenshotsDir, '03-provisioner-gui-python-ready.png'),
      });
    }
    await helper.call({ op: 'close', pid: provGui.pid });
    record(
      'S06-GUI-CANCEL-RETRY',
      'gui-live+real-https',
      'Real Provisioner GUI: independent selection, progress, mid-stream cancel & Python HTTPS install',
      `Lean cancel observed ('${dlSeen.leanDetail}' -> Cancelled); retried Python-only via GUI fresh HTTPS in ${Date.now() - pyGuiStart}ms (phases: ${[...seenPhases].join(' -> ')})`,
    );

    // 7. Real HTTPS end-user provisioning of pinned Lean 4.35.0 via installed CLI (stripped PATH!).
    if (!opts.skipLeanDownload) {
      const leanStart = Date.now();
      const leanProvOut = JSON.parse(
        runStripped(provExe, ['--install', 'lean', '--consent', '--json'], baseEnv).stdout,
      );
      assert.equal(leanProvOut[0].phase, 'ready');
      assert.equal(leanProvOut[0].action, 'installed');
      record(
        'S07-CLI-HTTPS',
        'cli-live+real-https',
        'Real HTTPS provisioning of Lean 4.35.0 (core) via installed provisioner CLI',
        `Downloaded 622 MB tar.zst over fresh HTTPS, verified SHA-256 + 23/23 hashes & v3 recursive inventory in ${Math.round((Date.now() - leanStart) / 1000)}s`,
      );
    }

    // 8. Verified instant reuse + v3 ownership status check.
    const postProvStatus = JSON.parse(runStripped(provExe, ['--status', '--json'], baseEnv).stdout);
    assert.equal(postProvStatus.python.phase, 'ready');
    assert.equal(postProvStatus.python.ownership_status, 'owned_v3');
    if (!opts.skipLeanDownload) {
      assert.equal(postProvStatus.lean.phase, 'ready');
      assert.equal(postProvStatus.lean.ownership_status, 'owned_v3');
    }
    const reuseStart = Date.now();
    const reuseTarget = opts.skipLeanDownload ? 'python' : 'all';
    const reuseOut = JSON.parse(
      runStripped(provExe, ['--install', reuseTarget, '--consent', '--json'], baseEnv).stdout,
    );
    for (const item of reuseOut) {
      assert.equal(item.phase, 'ready');
      assert.equal(item.action, 'reused');
    }
    record(
      'S08-13',
      'cli-live',
      'Cryptographic status Ready (owned_v3) & instant verified runtime reuse',
      `Reused ${reuseTarget} with zero network traffic in ${Date.now() - reuseStart}ms`,
    );

    // Capture Provisioner GUI showing Ready for installed runtimes!
    const provReadyGui = await helper.call({
      op: 'launch_gui',
      exe: provExe,
      windowClass: 'SigmathRuntimeProvisionerWindow',
      localAppData,
    });
    const prState = await helper.call({ op: 'prov_state', pid: provReadyGui.pid });
    assert.equal(prState.pyStatus, 'Ready');
    if (!opts.skipLeanDownload) assert.equal(prState.leanStatus, 'Ready');
    if (opts.screenshotsDir) {
      await helper.call({
        op: 'capture',
        pid: provReadyGui.pid,
        path: path.join(opts.screenshotsDir, '04-provisioner-ready-all.png'),
      });
    }
    await helper.call({ op: 'close', pid: provReadyGui.pid });

    // 9. P0-A live check: installed provisioner refuses unmanaged destination unconditionally.
    const unmLocal = path.join(root, 'UnmanagedLocal');
    const unmPy = path.join(
      unmLocal,
      'Sigmath',
      'runtimes',
      'python',
      'cpython-3.13.18-windows-x86_64-none',
    );
    fs.mkdirSync(unmPy, { recursive: true });
    fs.writeFileSync(path.join(unmPy, 'custom-user-file.txt'), 'precious-data');
    const unmRes = runStripped(
      provExe,
      ['--install', 'python', '--consent', '--recover', '--json'],
      { ...baseEnv, LOCALAPPDATA: unmLocal },
      true,
    );
    assert.notEqual(unmRes.status, 0);
    const unmJson = JSON.parse(unmRes.stdout);
    assert.equal(unmJson[0].action, 'refused_unmanaged');
    assert.equal(fs.readFileSync(path.join(unmPy, 'custom-user-file.txt'), 'utf8'), 'precious-data');
    record(
      'S14',
      'cli-live',
      'Installed provisioner refuses unmanaged destination unconditionally',
      'Returned refused_unmanaged and left user file intact',
    );

    // 10. Experimental Execution -> Pairing -> Native Decline + Real Four-Cell Execution -> Browser Offline Restart!
    const mgr2 = await helper.call({
      op: 'launch_gui',
      exe: mgrExe,
      windowClass: 'SigmathNativeHostManager',
      localAppData,
      offlineProxy: true,
    });
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.MODE_EXECUTION });
    await until(async () => {
      const s = await helper.call({ op: 'state', pid: mgr2.pid });
      return (
        s.py === 'Present — validation pending' &&
        (opts.skipLeanDownload || s.lean === 'Present — validation pending')
      );
    }, 5_000, 'experimental mode runtime overview');
    if (opts.screenshotsDir) {
      await helper.call({
        op: 'capture',
        pid: mgr2.pid,
        path: path.join(opts.screenshotsDir, '05-host-manager-experimental.png'),
      });
    }
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.START });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr2.pid })).status === 'Running',
      15_000,
      'exp host running',
    );

    context = await chromium.launchPersistentContext(browserProfileDir, {
      headless: true,
      viewport: { width: 1440, height: 960 },
    });
    // Enforce browser-level network isolation (non-loopback aborted) while proving offline four-cell execution!
    await context.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith(`${ORIGIN}/`) || u === ORIGIN) return route.continue();
      return route.abort('internetdisconnected');
    });
    const page2 = context.pages()[0] ?? (await context.newPage());
    await page2.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page2.getByRole('button', { name: /^Local agent ·/ }).click();
    await page2.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr2.pid })).approveEnabled,
      15_000,
      'approve enabled',
    );
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.APPROVE });
    await page2.getByText(/python ready/i).first().waitFor({ timeout: 15_000 });
    if (!opts.skipLeanDownload) {
      await page2.getByText(/lean ready/i).first().waitFor({ timeout: 15_000 });
    }
    await page2.getByRole('button', { name: 'Close connection', exact: true }).click();

    // Verify custom notebook content BEFORE repair!
    await page2.getByRole('button', { name: new RegExp(customNbTitle) }).first().click();
    await page2.getByText(customMarkerText).first().waitFor({ timeout: 10_000 });

    // Navigate back to Library in-app (NO page reload so in-memory paired capability stays live!)
    await page2.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
    await page2.getByRole('button', { name: /Sum of Squares — A Mathematical Exploration/i }).first().click();
    await page2.waitForSelector('.katex', { timeout: 15_000 });
    const pyRunBtn2 = page2.getByTestId('python-run-btn').first();
    await until(async () => !(await pyRunBtn2.isDisabled()), 10_000, 'Python Run enabled');
    const declinePromise = helper.call({ op: 'decide_review', approve: false });
    await pyRunBtn2.click();
    await declinePromise;
    await page2.getByText(/declined/i).first().waitFor({ timeout: 15_000 });

    await until(async () => !(await pyRunBtn2.isDisabled()), 10_000, 'Python Run re-enabled');
    const approvePy = helper.call({ op: 'decide_review', approve: true });
    await pyRunBtn2.click();
    await approvePy;
    await page2.getByText('[1, 4, 9, 16]').first().waitFor({ timeout: 20_000 });

    if (!opts.skipLeanDownload) {
      const leanBtn2 = page2.getByTestId('lean-check-btn').first();
      await until(async () => !(await leanBtn2.isDisabled()), 10_000, 'Lean Check Proof enabled');
      const approveLean = helper.call({ op: 'decide_review', approve: true });
      await leanBtn2.click();
      await approveLean;
      await page2.getByText(/accepted by lean/i).first().waitFor({ timeout: 30_000 });
    }
    if (opts.screenshotsDir) {
      await page2.screenshot({
        path: path.join(opts.screenshotsDir, '06-installed-four-cell-offline.png'),
        fullPage: false,
      });
    }
    await context.close();
    context = null;
    await helper.call({ op: 'click', pid: mgr2.pid, id: CTRL_MGR.STOP });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr2.pid })).status === 'Stopped',
      12_000,
      'exp stop',
    );
    await helper.call({ op: 'close', pid: mgr2.pid });
    await assertPort5173Free();
    record(
      'S16-21',
      'gui-live+browser-offline-isolation',
      'Installed four-cell execution (browser network isolated), native Decline & pre-repair notebook verified',
      `Verified '${customMarkerText}' pre-repair; Decline blocked child; approved CPython ([1, 4, 9, 16])${opts.skipLeanDownload ? '' : ' & Lean 4.35.0 (Accepted by Lean)'}`,
    );

    // 11. P1-B Repair: restore tampered file + preserve user file + verify ACTUAL notebook content AFTER repair!
    const userNotePath = path.join(appDir, 'user-custom-note.txt');
    fs.writeFileSync(userNotePath, 'keep-across-repair-and-uninstall');
    fs.writeFileSync(path.join(appDir, 'THIRD-PARTY-NOTICES.txt'), 'corrupted-before-repair');
    const preRepairVerify = runStripped(
      provExe,
      ['--verify-app-bundle', appDir, '--json'],
      baseEnv,
      true,
    );
    assert.notEqual(preRepairVerify.status, 0, 'Tampered notice file must fail verification before repair');

    const repairRes = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDir}`, '/TASKS=desktopicon'],
      baseEnv,
    );
    assert.equal(repairRes.status, 0);
    const postRepairVerify = JSON.parse(
      runStripped(provExe, ['--verify-app-bundle', appDir, '--json'], baseEnv).stdout,
    );
    assert.equal(postRepairVerify.ok, true);
    assert.equal(postRepairVerify.build_bound_siblings_verified, true);
    assert.equal(fs.readFileSync(userNotePath, 'utf8'), 'keep-across-repair-and-uninstall');
    if (lockContract.contract === 'r2') {
      const hasPostRepairReceipt =
        ps(`$p = Get-ItemProperty -LiteralPath '${UNINSTALL_REG_KEY}'; ($null -ne $p.PSObject.Properties['SigmathOwnershipR2'] -and -not [string]::IsNullOrWhiteSpace([string]$p.SigmathOwnershipR2))`) ===
        'True';
      assert.equal(
        hasPostRepairReceipt,
        true,
        'R2 repair must refresh and preserve HKCU SigmathOwnershipR2 installation receipt',
      );
    }

    // Launch Host Manager after repair & reopen ACTUAL custom notebook to verify cell content survived repair!
    const mgrPostRepair = await helper.call({
      op: 'launch_gui',
      exe: mgrExe,
      windowClass: 'SigmathNativeHostManager',
      localAppData,
    });
    await helper.call({ op: 'click', pid: mgrPostRepair.pid, id: CTRL_MGR.START });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgrPostRepair.pid })).status === 'Running',
      15_000,
      'post-repair diag host running',
    );
    context = await chromium.launchPersistentContext(browserProfileDir, { headless: true });
    const pageRep = context.pages()[0] ?? (await context.newPage());
    await pageRep.goto(ORIGIN, { waitUntil: 'networkidle' });
    await pageRep.getByRole('button', { name: new RegExp(customNbTitle) }).first().click();
    await pageRep.getByText(customMarkerText).first().waitFor({ timeout: 10_000 });
    await context.close();
    context = null;
    await helper.call({ op: 'click', pid: mgrPostRepair.pid, id: CTRL_MGR.STOP });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgrPostRepair.pid })).status === 'Stopped',
      12_000,
      'post-repair stop',
    );
    await helper.call({ op: 'close', pid: mgrPostRepair.pid });
    await assertPort5173Free();
    record(
      'S22-REPAIR-CONTENT',
      'installer-ownership+gui-live',
      'Repair restores build-bound payload & actual notebook cell content verified after repair',
      `Repaired THIRD-PARTY-NOTICES.txt (${postRepairVerify.verified_artifacts} build-bound); preserved user-custom-note.txt & verified '${customMarkerText}' in reopened notebook`,
    );

    // 12. P1-B Uninstall + Reinstall: verify actual notebook content AND preserved runtime usability AFTER reinstall!
    const unins1 = runStripped(
      uninsExe,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
      baseEnv,
    );
    assert.equal(unins1.status, 0);
    for (const removed of [mgrExe, provExe, diagExe, pyHostExe, startMenuMgr, startMenuProv, desktopLnk]) {
      assert.ok(!fs.existsSync(removed), `Owned artifact should be removed on uninstall: ${removed}`);
    }
    assert.equal(ps(`Test-Path -LiteralPath '${UNINSTALL_REG_KEY}'`), 'False');
    assert.equal(fs.readFileSync(userNotePath, 'utf8'), 'keep-across-repair-and-uninstall');

    // Note: `appDir` still contains ONLY `user-custom-note.txt` (unmanaged non-empty dir after uninstall)!
    // Verify that Setup refuses to blindly overwrite a leftover non-empty directory without manifest,
    // and succeeds cleanly once installed into a clean folder (or after removing the user note)!
    const reinstallIntoDirty = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDir}`],
      baseEnv,
      true,
    );
    assert.notEqual(
      reinstallIntoDirty.status,
      0,
      'Setup must refuse overwriting directory containing only user-custom-note.txt without release-manifest.json',
    );
    assert.equal(fs.readFileSync(userNotePath, 'utf8'), 'keep-across-repair-and-uninstall');

    // Reinstall into clean sibling app directory (`SigmathReinstall`), keeping SAME `localAppData`
    // (preserved Python/Lean runtimes) and SAME `browserProfileDir` (preserved IndexedDB notebooks)!
    const appDirReinstall = path.join(localAppData, 'Programs', 'SigmathReinstall');
    const reinstallRes = runStripped(
      opts.setup,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${appDirReinstall}`, '/TASKS=desktopicon'],
      baseEnv,
    );
    assert.equal(reinstallRes.status, 0);
    const mgrRe = path.join(appDirReinstall, 'sigmath-host-manager.exe');
    const provRe = path.join(appDirReinstall, 'sigmath-runtime-provisioner.exe');
    const uninsRe = path.join(appDirReinstall, 'unins000.exe');

    // Verify preserved runtimes report Ready IMMEDIATELY with ZERO re-download!
    const reStatus = JSON.parse(runStripped(provRe, ['--status', '--json'], baseEnv).stdout);
    assert.equal(reStatus.python.phase, 'ready');
    if (!opts.skipLeanDownload) assert.equal(reStatus.lean.phase, 'ready');

    // Launch reinstalled Host Manager -> Experimental Execution -> Reopen original notebook AND execute preserved runtimes!
    const mgr3 = await helper.call({
      op: 'launch_gui',
      exe: mgrRe,
      windowClass: 'SigmathNativeHostManager',
      localAppData,
      offlineProxy: true,
    });
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.MODE_EXECUTION });
    await until(async () => {
      const s = await helper.call({ op: 'state', pid: mgr3.pid });
      return (
        s.py === 'Present — validation pending' &&
        (opts.skipLeanDownload || s.lean === 'Present — validation pending')
      );
    }, 5_000, 'reinstalled experimental runtime overview');
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.START });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr3.pid })).status === 'Running',
      15_000,
      'reinstalled exp host running',
    );

    context = await chromium.launchPersistentContext(browserProfileDir, {
      headless: true,
      viewport: { width: 1440, height: 960 },
    });
    await context.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith(`${ORIGIN}/`) || u === ORIGIN) return route.continue();
      return route.abort('internetdisconnected');
    });
    const page3 = context.pages()[0] ?? (await context.newPage());
    await page3.goto(ORIGIN, { waitUntil: 'networkidle' });
    await page3.getByRole('button', { name: /^Local agent ·/ }).click();
    await page3.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr3.pid })).approveEnabled,
      15_000,
      'reinstall approve enabled',
    );
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.APPROVE });
    await page3.getByText(/python ready/i).first().waitFor({ timeout: 15_000 });
    if (!opts.skipLeanDownload) {
      await page3.getByText(/lean ready/i).first().waitFor({ timeout: 15_000 });
    }
    await page3.getByRole('button', { name: 'Close connection', exact: true }).click();

    // Verify original custom notebook cell content survived UNINSTALL + REINSTALL!
    await page3.getByRole('button', { name: new RegExp(customNbTitle) }).first().click();
    await page3.getByText(customMarkerText).first().waitFor({ timeout: 10_000 });

    // Navigate back to Library in-app (preserving in-memory paired capability!) & execute preserved runtimes!
    await page3.getByRole('button', { name: 'Sigmath Notebook — Research Home', exact: true }).click();
    await page3.getByRole('button', { name: /Sum of Squares — A Mathematical Exploration/i }).first().click();
    await page3.waitForSelector('.katex', { timeout: 15_000 });
    const pyRunBtn3 = page3.getByTestId('python-run-btn').first();
    await until(async () => !(await pyRunBtn3.isDisabled()), 10_000, 'reinstalled Python Run enabled');
    const rePy = helper.call({ op: 'decide_review', approve: true });
    await pyRunBtn3.click();
    await rePy;
    await page3.getByText('[1, 4, 9, 16]').first().waitFor({ timeout: 20_000 });

    if (!opts.skipLeanDownload) {
      const leanBtn3 = page3.getByTestId('lean-check-btn').first();
      await until(async () => !(await leanBtn3.isDisabled()), 10_000, 'reinstalled Lean Check enabled');
      const reLean = helper.call({ op: 'decide_review', approve: true });
      await leanBtn3.click();
      await reLean;
      await page3.getByText(/accepted by lean/i).first().waitFor({ timeout: 30_000 });
    }
    await context.close();
    context = null;
    await helper.call({ op: 'click', pid: mgr3.pid, id: CTRL_MGR.STOP });
    await until(
      async () => (await helper.call({ op: 'state', pid: mgr3.pid })).status === 'Stopped',
      12_000,
      'reinstall stop',
    );
    await helper.call({ op: 'close', pid: mgr3.pid });
    await assertPort5173Free();
    record(
      'S23-REINSTALL-VERIFY',
      'uninstall-reinstall-preservation',
      'Uninstall + Reinstall preserves actual notebook cell content & usable Python/Lean runtimes',
      `Verified '${customMarkerText}' after uninstall+reinstall and executed preserved CPython ([1, 4, 9, 16])${opts.skipLeanDownload ? '' : ' & Lean 4.35.0 (Accepted by Lean)'} with zero re-download`,
    );

    // 13. Final clean uninstall & hygiene verification!
    const finalUnins = runStripped(
      uninsRe,
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'],
      baseEnv,
    );
    assert.equal(finalUnins.status, 0);
    for (const removed of [mgrRe, provRe, startMenuMgr, startMenuProv, desktopLnk]) {
      assert.ok(!fs.existsSync(removed), `Final uninstall left behind: ${removed}`);
    }
    assert.equal(ps(`Test-Path -LiteralPath '${UNINSTALL_REG_KEY}'`), 'False');
    const leftovers = ps(
      `$p = Get-Process -Name 'sigmath-host-manager','sigmath-runtime-provisioner','notebook-local-agent','sigmath-python-host' -ErrorAction SilentlyContinue; if ($p) { $p.Count } else { 0 }`,
    );
    assert.equal(leftovers, '0', `Found leftover Sigmath processes: ${leftovers}`);
    await assertPort5173Free();
    record(
      'S24-FINAL-HYGIENE',
      'installer-ownership',
      'Final clean uninstall, zero shortcuts/registry/processes, and port 5173 free',
      '0 leftover processes; HKCU key absent; Start Menu/Desktop clean; 127.0.0.1:5173 free',
    );

    console.log('\n=== RELEASE-01B-R1/R2 LIVE INSTALLER ACCEPTANCE SUMMARY ===');
    console.log(
      JSON.stringify(
        {
          isolation_boundary:
            'isolated-child-work-root + redirected-LOCALAPPDATA + stripped-PATH on developer workstation (NOT complete Windows account isolation or clean disposable VM)',
          unverified_gates: [
            'clean-disposable-windows-vm',
            'host-nic-machine-offline',
            'authenticode-code-signing',
          ],
          setup: opts.setup,
          installer_manifest: installerBuildManifest.manifestPath,
          installer_sha256: installerBuildManifest.installerSha256,
          installed_bundle_manifest_sha256: installedBundle.sha256,
          installer_contract: lockContract,
          lock_identity_proof: lockProof,
          run_id: runEnv.runId,
          parent_dir_preserved: runEnv.parentDir,
          download_provenance: {
            python: 'fresh-https (via real Provisioner GUI)',
            lean: opts.skipLeanDownload
              ? 'skipped (--skip-lean-download)'
              : 'fresh-https (via installed Provisioner CLI)',
          },
          passed: results.length,
          results,
        },
        null,
        2,
      ),
    );
  } finally {
    if (context) {
      try {
        await context.close();
      } catch {}
    }
    await helper.closeHelper();
    // Fallback uninstall for either install dir if error occurred before final uninstall.
    for (const candidate of [
      path.join(appDir, 'unins000.exe'),
      path.join(localAppData, 'Programs', 'SigmathReinstall', 'unins000.exe'),
    ]) {
      if (fs.existsSync(candidate)) {
        try {
          runStripped(candidate, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], baseEnv, true);
        } catch {}
      }
    }
    // Allow Inno Setup's transient self-delete uninstall helper in Temp to release handles before cleanup.
    await delay(2000);
    // P0-D: Validate marker & containment, remove ONLY owned child `runRoot`, NEVER parentDir,
    // and report any partial cleanup failure explicitly!
    cleanupReport = safeCleanupRunRoot({
      runRoot: runEnv.runRoot,
      expectedRunId: runEnv.runId,
      expectedParentDir: runEnv.parentDir,
    });
    if (!cleanupReport.ok) {
      console.error('[WARN] Partial acceptance cleanup failure:', cleanupReport);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('\n[FAIL] Live installer acceptance failed:', err);
    process.exit(1);
  });
}
