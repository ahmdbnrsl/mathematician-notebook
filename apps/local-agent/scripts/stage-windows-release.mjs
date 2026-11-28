#!/usr/bin/env node
/**
 * RELEASE-01A / RELEASE-01A-R1 — Reproducible, Transactional Windows x64 Release Staging Script.
 *
 * Produces a clean, relocatable `Sigmath/` directory strictly outside the repository:
 *   Sigmath/
 *     sigmath-host-manager.exe
 *     notebook-local-agent.exe
 *     sigmath-python-host.exe   (built with `--features execution-transport,release-layout`)
 *     notebook-web/
 *       manifest.json
 *       index.html
 *       assets/
 *       brand/
 *       fonts/
 *     release-manifest.json
 *
 * Safety & transactional invariants:
 * - Refuses output or runtime paths inside the Git repository checkout.
 * - Refuses symlinks, junctions, and Windows reparse points on ancestors, inputs, and targets.
 * - Runtime staging NEVER deletes an existing destination before staging & verifying replacement:
 *   * Reuses an existing valid pinned runtime in place (zero delete/re-copy).
 *   * Refuses unknown/unmanaged non-empty destinations unconditionally.
 *   * Refuses damaged managed destinations unless `--recover-managed-runtimes` is passed.
 *   * Stages into a fresh sibling `.staging-*` directory, verifies all pinned SHA-256 hashes,
 *     sizes, companion files, and Windows x64 PE headers before atomic promotion with rollback.
 * - Application bundle `--force-replace` requires exact owned-inventory verification (every file
 *   and directory in the existing target must belong to its `release-manifest.json`; zero unknown
 *   or user files permitted) and promotes via atomic swap with rollback.
 *
 * Usage:
 *   node apps/local-agent/scripts/stage-windows-release.mjs --out "D:\Path\To\Stage Root"
 *   node apps/local-agent/scripts/stage-windows-release.mjs --out "D:\Path\To\Stage Root" --skip-build
 *   node apps/local-agent/scripts/stage-windows-release.mjs --out "D:\Path\To\Stage Root" --stage-runtimes-into "D:\Path\To\LocalAppData"
 *   node apps/local-agent/scripts/stage-windows-release.mjs --out "D:\Path\To\Stage Root" --force-replace --recover-managed-runtimes
 */

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { releaseRoots, encodedFlags, assertPathHygiene } from './release-paths.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const AGENT_DIR = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(AGENT_DIR, '..', '..');

export const RUNTIME_MARKER_FILE = '.sigmath-managed-runtime.json';
export const LEAN_TOOLCHAIN_DIR = 'leanprover--lean4---v4.35.0';
const PYTHON_REQUIRED_COMPANIONS = [
  'python3.dll',
  'vcruntime140.dll',
  'vcruntime140_1.dll',
  'Lib/encodings/__init__.py',
];

function fail(message) {
  throw new Error(message);
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath) {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    while (true) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (read === 0) break;
      hash.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function verifyPeX64(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const dos = Buffer.alloc(64);
    if (fs.readSync(fd, dos, 0, 64, 0) !== 64 || dos[0] !== 0x4d || dos[1] !== 0x5a) {
      fail(`Not a valid PE binary: ${filePath}`);
    }
    const peOffset = dos.readUInt32LE(60);
    const sig = Buffer.alloc(6);
    if (
      fs.readSync(fd, sig, 0, 6, peOffset) !== 6 ||
      sig[0] !== 0x50 ||
      sig[1] !== 0x45 ||
      sig[2] !== 0x00 ||
      sig[3] !== 0x00 ||
      sig[4] !== 0x64 ||
      sig[5] !== 0x86
    ) {
      fail(`Binary is not Windows x64 PE: ${filePath}`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function assertNotReparsePoint(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    fail(`Refusing symlink/reparse point: ${targetPath}`);
  }
  const parent = path.dirname(targetPath);
  if (parent !== targetPath && fs.existsSync(parent)) {
    const realParent = fs.realpathSync.native(parent);
    const realTarget = fs.realpathSync.native(targetPath);
    if (path.dirname(realTarget).toLowerCase() !== realParent.toLowerCase()) {
      fail(`Refusing junction/reparse point: ${targetPath}`);
    }
  }
}

export function assertCleanPathChain(targetPath) {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  if (!/^[A-Za-z]:\\$/.test(parsed.root)) {
    fail(`Expected absolute Windows drive path: ${resolved}`);
  }
  const rest = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cursor = parsed.root;
  for (const part of rest) {
    cursor = path.join(cursor, part);
    if (!fs.existsSync(cursor)) break;
    assertNotReparsePoint(cursor);
  }
}

export function isInsideDir(candidate, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function assertOutsideRepo(targetPath, label, repoRoot = REPO_ROOT) {
  const resolved = path.resolve(targetPath);
  if (isInsideDir(resolved, repoRoot)) {
    fail(`${label} must be strictly outside the repository checkout: ${resolved}`);
  }
}

function safeRemoveContainedDir(dirPath, expectedParent) {
  if (!fs.existsSync(dirPath)) return;
  assertNotReparsePoint(dirPath);
  const realParent = fs.realpathSync.native(expectedParent);
  const realDir = fs.realpathSync.native(dirPath);
  if (path.dirname(realDir).toLowerCase() !== realParent.toLowerCase()) {
    fail(`Refusing unsafe cleanup outside parent directory: ${dirPath}`);
  }
  fs.rmSync(dirPath, { recursive: true, force: true });
}

function copyTreeNoSymlinks(srcDir, destDir) {
  assertNotReparsePoint(srcDir);
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    assertNotReparsePoint(srcPath);
    if (entry.isDirectory()) {
      copyTreeNoSymlinks(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    } else {
      fail(`Unsupported filesystem entry while copying: ${srcPath}`);
    }
  }
}

function assertContainedRegularFile(rootDir, relPath) {
  const realRoot = fs.realpathSync.native(rootDir);
  const full = path.join(rootDir, relPath);
  assertCleanPathChain(full);
  if (!fs.existsSync(full)) {
    fail(`Missing required runtime file: ${relPath}`);
  }
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail(`Expected plain regular file for ${relPath}`);
  }
  const realFile = fs.realpathSync.native(full);
  if (!isInsideDir(realFile, realRoot)) {
    fail(`Runtime file escaped root containment: ${relPath}`);
  }
  return { full, stat };
}

export function verifyPythonRuntimeDir(runtimeDir, pythonManifest) {
  assertCleanPathChain(runtimeDir);
  if (!fs.existsSync(runtimeDir) || !fs.lstatSync(runtimeDir).isDirectory()) {
    fail(`Python runtime directory missing: ${runtimeDir}`);
  }
  const buildEntry = assertContainedRegularFile(runtimeDir, 'BUILD');
  const buildText = fs.readFileSync(buildEntry.full, 'utf8').trim();
  if (buildText !== pythonManifest.build) {
    fail(`Python BUILD mismatch: expected ${pythonManifest.build}, got ${buildText}`);
  }
  for (const [rel, expectedHash] of Object.entries(pythonManifest.installed_files)) {
    const { full } = assertContainedRegularFile(runtimeDir, rel);
    const actualHash = sha256File(full);
    if (actualHash !== expectedHash) {
      fail(`Python hash mismatch for ${rel}`);
    }
  }
  for (const companion of PYTHON_REQUIRED_COMPANIONS) {
    assertContainedRegularFile(runtimeDir, companion);
  }
  verifyPeX64(path.join(runtimeDir, 'python.exe'));
}

export function verifyLeanRuntimeDir(runtimeDir, leanManifest) {
  assertCleanPathChain(runtimeDir);
  if (!fs.existsSync(runtimeDir) || !fs.lstatSync(runtimeDir).isDirectory()) {
    fail(`Lean runtime directory missing: ${runtimeDir}`);
  }
  if (
    leanManifest.commit !== 'eb6cafb7290e8bd5f2937522d8d804f58f02bafc' ||
    leanManifest.target !== 'x86_64-w64-windows-gnu'
  ) {
    fail('Unexpected Lean manifest identity');
  }
  for (const item of leanManifest.runtime_files) {
    const { full, stat } = assertContainedRegularFile(runtimeDir, item.path);
    if (stat.size !== item.size) {
      fail(`Lean file size mismatch for ${item.path}`);
    }
    const actualHash = sha256File(full);
    if (actualHash !== item.sha256) {
      fail(`Lean hash mismatch for ${item.path}`);
    }
  }
  verifyPeX64(path.join(runtimeDir, 'bin', 'lean.exe'));
}

function isManagedRuntimeDirectory(dirPath, expectedKind, expectedPin) {
  const markerPath = path.join(dirPath, RUNTIME_MARKER_FILE);
  if (!fs.existsSync(markerPath)) return false;
  try {
    assertNotReparsePoint(markerPath);
    const stat = fs.lstatSync(markerPath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 4096) return false;
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    return (
      marker &&
      marker.version === 1 &&
      marker.managed_by === 'sigmath-stage-windows-release' &&
      marker.kind === expectedKind &&
      marker.pin === expectedPin
    );
  } catch {
    return false;
  }
}

/**
 * Transactional single-runtime installer:
 * 1. Reuses an existing verified pinned runtime without modifying or deleting it.
 * 2. Refuses unknown/unmanaged non-empty directories.
 * 3. Refuses damaged managed directories unless `allowRecoverManaged` is true.
 * 4. Stages into a fresh sibling `.staging-*` dir and verifies every file before promotion.
 * 5. Promotes atomically with backup + rollback on failure.
 */
export function stageTransactionalRuntime({
  kind,
  pin,
  parentDir,
  targetName,
  srcDir,
  verifyDir,
  allowRecoverManaged = false,
  hooks = {},
}) {
  assertCleanPathChain(parentDir);
  fs.mkdirSync(parentDir, { recursive: true });
  assertCleanPathChain(parentDir);

  // Refuse if an interrupted backup remnant exists so prior state is never silently clobbered.
  const backupPrefix = `.backup-${targetName}-`;
  const remnants = fs.readdirSync(parentDir).filter((name) => name.startsWith(backupPrefix));
  if (remnants.length > 0) {
    fail(
      `Interrupted runtime recovery backup exists in ${parentDir} (${remnants.join(', ')}); inspect before retrying.`,
    );
  }

  const destDir = path.join(parentDir, targetName);
  let existingNeedsSwap = false;

  if (fs.existsSync(destDir)) {
    assertNotReparsePoint(destDir);
    const stat = fs.lstatSync(destDir);
    if (!stat.isDirectory()) {
      fail(`Refusing non-directory runtime destination: ${destDir}`);
    }
    const entries = fs.readdirSync(destDir);
    if (entries.length > 0) {
      // Check whether the existing directory is ALREADY a valid verified pinned runtime.
      let alreadyValid = false;
      try {
        verifyDir(destDir);
        alreadyValid = true;
      } catch {
        alreadyValid = false;
      }
      if (alreadyValid) {
        return { status: 'reused', path: destDir };
      }

      // Existing non-empty directory failed verification.
      const owned = isManagedRuntimeDirectory(destDir, kind, pin);
      if (!owned) {
        fail(
          `Refusing to modify unknown or unmanaged non-empty runtime directory: ${destDir}`,
        );
      }
      if (!allowRecoverManaged) {
        fail(
          `Existing managed ${kind} runtime failed verification at ${destDir}; pass --recover-managed-runtimes for transactional replacement.`,
        );
      }
      existingNeedsSwap = true;
    } else {
      existingNeedsSwap = true;
    }
  }

  // Verify source BEFORE staging anything into parentDir.
  if (!fs.existsSync(srcDir)) {
    fail(`Source ${kind} runtime missing at ${srcDir}`);
  }
  assertCleanPathChain(srcDir);
  verifyDir(srcDir);

  const token = randomBytes(6).toString('hex');
  const stageDir = path.join(parentDir, `.staging-${targetName}-${token}`);
  const backupDir = path.join(parentDir, `.backup-${targetName}-${token}`);

  try {
    copyTreeNoSymlinks(srcDir, stageDir);
    hooks.afterCopyStage?.(stageDir);
    verifyDir(stageDir);
    fs.writeFileSync(
      path.join(stageDir, RUNTIME_MARKER_FILE),
      `${JSON.stringify(
        {
          version: 1,
          managed_by: 'sigmath-stage-windows-release',
          kind,
          pin,
          staged_at: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    hooks.afterVerifyStage?.(stageDir);

    if (existingNeedsSwap) {
      fs.renameSync(destDir, backupDir);
      try {
        hooks.beforePromoteRename?.(stageDir, destDir, backupDir);
        fs.renameSync(stageDir, destDir);
      } catch (promoteErr) {
        if (!fs.existsSync(destDir) && fs.existsSync(backupDir)) {
          fs.renameSync(backupDir, destDir);
        }
        throw promoteErr;
      }
      safeRemoveContainedDir(backupDir, parentDir);
      return { status: 'recovered', path: destDir };
    }

    hooks.beforePromoteRename?.(stageDir, destDir, null);
    fs.renameSync(stageDir, destDir);
    return { status: 'installed', path: destDir };
  } finally {
    if (fs.existsSync(stageDir)) {
      safeRemoveContainedDir(stageDir, parentDir);
    }
  }
}

function walkPlainFiles(rootDir, currentDir = rootDir, prefix = '') {
  assertNotReparsePoint(currentDir);
  const files = [];
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    assertNotReparsePoint(full);
    if (entry.isDirectory()) {
      files.push(...walkPlainFiles(rootDir, full, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    } else {
      fail(`Unsupported entry inside target directory: ${rel}`);
    }
  }
  return files;
}

/**
 * Verifies that an existing `Sigmath/` target directory contains ONLY the exact
 * owned files declared in its `release-manifest.json` (plus `release-manifest.json`),
 * with zero unknown/user files and zero symlinks/junctions.
 * Never treats the mere presence of `release-manifest.json` as permission to delete.
 */
export function assertStrictOwnedAppBundle(targetDir) {
  assertNotReparsePoint(targetDir);
  const manifestPath = path.join(targetDir, 'release-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    fail(`Missing release-manifest.json in existing target: ${targetDir}`);
  }
  assertNotReparsePoint(manifestPath);
  const stat = fs.lstatSync(manifestPath);
  if (!stat.isFile() || stat.size > 512 * 1024) {
    fail(`Invalid release-manifest.json in existing target: ${targetDir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    manifest.version !== 1 ||
    manifest.product !== 'Sigmath Notebook' ||
    manifest.target !== 'x86_64-pc-windows-msvc' ||
    !Array.isArray(manifest.artifacts) ||
    manifest.artifacts.length === 0
  ) {
    fail(`Unrecognized release-manifest.json structure in ${targetDir}`);
  }
  const declared = new Set(['release-manifest.json']);
  for (const item of manifest.artifacts) {
    if (!item || typeof item.path !== 'string' || item.path.includes('..') || path.isAbsolute(item.path)) {
      fail(`Invalid artifact path in existing release-manifest.json: ${item?.path}`);
    }
    declared.add(item.path.replace(/\\/g, '/'));
  }

  const actualFiles = walkPlainFiles(targetDir);
  const unknown = actualFiles.filter((rel) => !declared.has(rel));
  if (unknown.length > 0) {
    fail(
      `Refusing --force-replace: target contains unowned or unknown files (${unknown.slice(0, 5).join(', ')}).`,
    );
  }
}

function collectBundleInventory(webDir) {
  const names = [];
  for (const entry of fs.readdirSync(webDir, { withFileTypes: true })) {
    const full = path.join(webDir, entry.name);
    assertNotReparsePoint(full);
    if (entry.isDirectory()) {
      if (!['assets', 'fonts', 'brand'].includes(entry.name)) {
        fail(`Unexpected directory in notebook-web: ${entry.name}`);
      }
      for (const child of fs.readdirSync(full, { withFileTypes: true })) {
        const childFull = path.join(full, child.name);
        assertNotReparsePoint(childFull);
        if (!child.isFile()) {
          fail(`Unexpected nested entry in notebook-web: ${entry.name}/${child.name}`);
        }
        names.push(`${entry.name}/${child.name}`);
      }
    } else if (entry.isFile()) {
      names.push(entry.name);
    } else {
      fail(`Unsupported entry in notebook-web: ${entry.name}`);
    }
  }
  return names.sort();
}

function verifyAndCopyNotebookWeb(srcWebDir, destWebDir) {
  assertNotReparsePoint(srcWebDir);
  const manifestPath = path.join(srcWebDir, 'manifest.json');
  const manifestRaw = fs.readFileSync(manifestPath);
  const manifest = JSON.parse(manifestRaw.toString('utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    fail('Invalid notebook-web/manifest.json');
  }
  const actualInventory = collectBundleInventory(srcWebDir);
  const expectedInventory = ['manifest.json', ...manifest.files.map((f) => f.path)].sort();
  if (JSON.stringify(actualInventory) !== JSON.stringify(expectedInventory)) {
    fail('notebook-web inventory does not match manifest.json');
  }

  fs.mkdirSync(destWebDir, { recursive: true });
  const stagedEntries = [];
  for (const entry of manifest.files) {
    const srcFile = path.join(srcWebDir, entry.path);
    const bytes = fs.readFileSync(srcFile);
    if (bytes.length !== entry.bytes || sha256Buffer(bytes) !== entry.sha256) {
      fail(`notebook-web asset mismatch: ${entry.path}`);
    }
    const destFile = path.join(destWebDir, entry.path);
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fs.writeFileSync(destFile, bytes);
    stagedEntries.push({
      path: `notebook-web/${entry.path}`,
      bytes: bytes.length,
      sha256: entry.sha256,
    });
  }
  fs.writeFileSync(path.join(destWebDir, 'manifest.json'), manifestRaw);
  stagedEntries.push({
    path: 'notebook-web/manifest.json',
    bytes: manifestRaw.length,
    sha256: sha256Buffer(manifestRaw),
  });
  return stagedEntries;
}

export const RELEASE_LAYOUT_MARKER = Buffer.from('SIGMATH_RELEASE_LAYOUT_VERIFIED_V1', 'ascii');
export const FORBIDDEN_DEV_MARKERS = [
  Buffer.from('target/python-managed', 'ascii'),
  Buffer.from('.elan', 'ascii'),
];
export const FORBIDDEN_TEST_PROVISIONER_MARKER = Buffer.from(
  'SIGMATH_TEST_LOCAL_HTTP_BUILD_FORBIDDEN_IN_RELEASE',
  'ascii',
);

export function assertProductionBinaryProfile(exeName, exePath) {
  verifyPeX64(exePath);
  const bytes = fs.readFileSync(exePath);
  assertPathHygiene(bytes, releaseRoots(REPO_ROOT));
  if (exeName === 'sigmath-python-host.exe') {
    if (!bytes.includes(RELEASE_LAYOUT_MARKER)) {
      fail(
        `Refusing to stage ${exeName}: binary is missing release-layout build marker (must be compiled with --features execution-transport,release-layout).`,
      );
    }
    for (const marker of FORBIDDEN_DEV_MARKERS) {
      if (bytes.includes(marker)) {
        fail(
          `Refusing to stage ${exeName}: binary contains forbidden developer path marker '${marker.toString('ascii')}'.`,
        );
      }
    }
  }
  if (exeName === 'sigmath-runtime-provisioner.exe') {
    if (bytes.includes(FORBIDDEN_TEST_PROVISIONER_MARKER)) {
      fail(
        `Refusing to stage ${exeName}: binary was compiled with test-only feature 'test-local-http'.`,
      );
    }
  }
}

export function stageAppBundle({
  outDir,
  executables,
  extraFiles = [],
  srcWebDir,
  pythonManifest,
  leanManifest,
  provisioningManifest = null,
  gitCommit,
  gitDirty,
  forceReplace = false,
  enforceReleaseProfile = false,
  repoRoot = REPO_ROOT,
  hooks = {},
}) {
  assertOutsideRepo(outDir, '--out', repoRoot);
  assertCleanPathChain(outDir);
  fs.mkdirSync(outDir, { recursive: true });
  assertCleanPathChain(outDir);

  const prevRemnants = fs.readdirSync(outDir).filter((n) => n.startsWith('Sigmath-previous-'));
  if (prevRemnants.length > 0) {
    fail(
      `Interrupted app bundle backup exists in ${outDir} (${prevRemnants.join(', ')}); inspect before retrying.`,
    );
  }

  const destination = path.join(outDir, 'Sigmath');
  let existingNeedsSwap = false;

  if (fs.existsSync(destination)) {
    assertNotReparsePoint(destination);
    if (!fs.lstatSync(destination).isDirectory()) {
      fail(`Refusing non-directory destination: ${destination}`);
    }
    const entries = fs.readdirSync(destination);
    if (entries.length > 0) {
      if (!forceReplace) {
        fail(
          `Refusing to overwrite non-empty target directory: ${destination}. ` +
            'Use an empty directory or pass --force-replace on an owned Sigmath release directory.',
        );
      }
      assertStrictOwnedAppBundle(destination);
      existingNeedsSwap = true;
    } else {
      existingNeedsSwap = true;
    }
  }

  for (const exe of executables) {
    if (!fs.existsSync(exe.src)) {
      fail(`Missing built executable: ${exe.src}`);
    }
    assertNotReparsePoint(exe.src);
    if (enforceReleaseProfile) {
      assertProductionBinaryProfile(exe.name, exe.src);
    } else {
      verifyPeX64(exe.src);
    }
  }
  for (const extra of extraFiles) {
    if (!fs.existsSync(extra.src)) {
      fail(`Missing required release support file: ${extra.src}`);
    }
    assertNotReparsePoint(extra.src);
    if (!fs.lstatSync(extra.src).isFile()) {
      fail(`Expected plain file for release support asset: ${extra.src}`);
    }
  }
  if (!fs.existsSync(srcWebDir)) {
    fail(`Missing packaged notebook-web bundle: ${srcWebDir}`);
  }

  const token = randomBytes(6).toString('hex');
  const stageDir = path.join(outDir, `Sigmath-stage-${token}`);
  const backupDir = path.join(outDir, `Sigmath-previous-${token}`);
  fs.mkdirSync(stageDir);

  try {
    const artifacts = [];
    for (const exe of executables) {
      const dest = path.join(stageDir, exe.name);
      fs.copyFileSync(exe.src, dest);
      if (enforceReleaseProfile) {
        assertProductionBinaryProfile(exe.name, dest);
      } else {
        verifyPeX64(dest);
      }
      const stat = fs.lstatSync(dest);
      artifacts.push({
        path: exe.name,
        bytes: stat.size,
        sha256: sha256File(dest),
      });
    }

    for (const extra of extraFiles) {
      const dest = path.join(stageDir, extra.name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(extra.src, dest);
      const stat = fs.lstatSync(dest);
      artifacts.push({
        path: extra.name.replace(/\\/g, '/'),
        bytes: stat.size,
        sha256: sha256File(dest),
      });
    }

    const webEntries = verifyAndCopyNotebookWeb(srcWebDir, path.join(stageDir, 'notebook-web'));
    artifacts.push(...webEntries);
    artifacts.sort((a, b) => a.path.localeCompare(b.path));

    for (const item of artifacts) {
      if (/spike-|n01|mathlib/i.test(item.path)) {
        fail(`Forbidden artifact detected in release layout: ${item.path}`);
      }
    }

    const releaseManifest = {
      version: 1,
      product: 'Sigmath Notebook',
      product_version: '0.1.0-preview.1',
      milestone: 'RELEASE-01B-R1',
      target: 'x86_64-pc-windows-msvc',
      release_layout_verified: enforceReleaseProfile,
      signing_status: 'unsigned-prototype',
      git_commit: gitCommit,
      git_dirty: gitDirty,
      built_at: new Date().toISOString(),
      install_layout: {
        app_root: '%LOCALAPPDATA%\\Programs\\Sigmath',
        runtime_root: '%LOCALAPPDATA%\\Sigmath\\runtimes',
        work_root: '%LOCALAPPDATA%\\Sigmath\\work',
      },
      runtime_pins: {
        python: {
          key: pythonManifest.key,
          version: pythonManifest.version,
          build: pythonManifest.build,
          archive_url: provisioningManifest?.python?.archive_url ?? pythonManifest.url ?? null,
          archive_bytes: provisioningManifest?.python?.archive_bytes ?? null,
          archive_sha256: pythonManifest.sha256,
          release_path: `%LOCALAPPDATA%\\Sigmath\\runtimes\\python\\${pythonManifest.key}`,
        },
        lean: {
          toolchain: leanManifest.toolchain,
          commit: leanManifest.commit,
          target: leanManifest.target,
          archive_url: provisioningManifest?.lean?.archive_url ?? null,
          archive_bytes: provisioningManifest?.lean?.archive_bytes ?? null,
          archive_sha256: provisioningManifest?.lean?.archive_sha256 ?? null,
          release_path: `%LOCALAPPDATA%\\Sigmath\\runtimes\\lean\\${LEAN_TOOLCHAIN_DIR}`,
        },
        work_path: '%LOCALAPPDATA%\\Sigmath\\work',
      },
      artifacts,
    };

    const manifestText = `${JSON.stringify(releaseManifest, null, 2)}\n`;
    fs.writeFileSync(path.join(stageDir, 'release-manifest.json'), manifestText);
    hooks.afterStageBundle?.(stageDir);

    if (existingNeedsSwap) {
      fs.renameSync(destination, backupDir);
      try {
        hooks.beforePromoteRename?.(stageDir, destination, backupDir);
        fs.renameSync(stageDir, destination);
      } catch (promoteErr) {
        if (!fs.existsSync(destination) && fs.existsSync(backupDir)) {
          fs.renameSync(backupDir, destination);
        }
        throw promoteErr;
      }
      safeRemoveContainedDir(backupDir, outDir);
    } else {
      hooks.beforePromoteRename?.(stageDir, destination, null);
      fs.renameSync(stageDir, destination);
    }

    return {
      staged_dir: destination,
      artifact_count: artifacts.length,
      executables: artifacts.filter((a) => a.path.endsWith('.exe')),
      notebook_web_manifest: artifacts.find((a) => a.path === 'notebook-web/manifest.json'),
      release_manifest_sha256: sha256Buffer(Buffer.from(manifestText, 'utf8')),
    };
  } finally {
    if (fs.existsSync(stageDir)) {
      safeRemoveContainedDir(stageDir, outDir);
    }
  }
}

export function stageVerifiedRuntimes(
  localAppDataDir,
  {
    agentDir = AGENT_DIR,
    repoRoot = REPO_ROOT,
    userProfile = process.env.USERPROFILE,
    srcPythonDir = null,
    srcLeanDir = null,
    allowRecoverManaged = false,
    hooks = {},
  } = {},
) {
  assertOutsideRepo(localAppDataDir, '--stage-runtimes-into', repoRoot);
  assertCleanPathChain(localAppDataDir);
  fs.mkdirSync(localAppDataDir, { recursive: true });
  assertCleanPathChain(localAppDataDir);

  const pythonManifest = JSON.parse(
    fs.readFileSync(path.join(agentDir, 'python-spike-manifest.json'), 'utf8'),
  );
  const leanManifest = JSON.parse(
    fs.readFileSync(path.join(agentDir, 'lean-spike-manifest.json'), 'utf8'),
  );

  const resolvedSrcPython =
    srcPythonDir ?? path.join(agentDir, 'target', 'python-managed', pythonManifest.key);
  const pyResult = stageTransactionalRuntime({
    kind: 'python',
    pin: `${pythonManifest.key}@${pythonManifest.build}`,
    parentDir: path.join(localAppDataDir, 'Sigmath', 'runtimes', 'python'),
    targetName: pythonManifest.key,
    srcDir: resolvedSrcPython,
    verifyDir: (dir) => verifyPythonRuntimeDir(dir, pythonManifest),
    allowRecoverManaged,
    hooks: hooks.python ?? {},
  });

  if (!srcLeanDir && !userProfile) {
    fail('USERPROFILE missing for Lean staging');
  }
  const resolvedSrcLean =
    srcLeanDir ?? path.join(userProfile, '.elan', 'toolchains', LEAN_TOOLCHAIN_DIR);
  const leanResult = stageTransactionalRuntime({
    kind: 'lean',
    pin: `${leanManifest.toolchain}@${leanManifest.commit}`,
    parentDir: path.join(localAppDataDir, 'Sigmath', 'runtimes', 'lean'),
    targetName: LEAN_TOOLCHAIN_DIR,
    srcDir: resolvedSrcLean,
    verifyDir: (dir) => verifyLeanRuntimeDir(dir, leanManifest),
    allowRecoverManaged,
    hooks: hooks.lean ?? {},
  });

  return { python: pyResult, lean: leanResult, pythonManifest, leanManifest };
}

function parseArgs(argv) {
  const options = {
    out: null,
    skipBuild: false,
    forceReplace: false,
    recoverManagedRuntimes: false,
    stageRuntimesInto: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      options.out = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--skip-build') {
      options.skipBuild = true;
    } else if (arg === '--force-replace') {
      options.forceReplace = true;
    } else if (arg === '--recover-managed-runtimes') {
      options.recoverManagedRuntimes = true;
    } else if (arg === '--stage-runtimes-into' && argv[i + 1]) {
      options.stageRuntimesInto = path.resolve(argv[i + 1]);
      i += 1;
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  if (!options.out) {
    fail('Missing required --out <directory> outside the repository.');
  }
  return options;
}

function runCommand(command, args, opts = {}) {
  console.log(`> ${command} ${args.join(' ')}`);
  execFileSync(command, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_BUILD_JOBS: '2',
      ...(command === 'cargo' ? { CARGO_ENCODED_RUSTFLAGS: encodedFlags(releaseRoots(REPO_ROOT)) } : {}),
      ...(opts.extraEnv ?? {}),
    },
  });
}

/**
 * Computes the expected sibling payload manifest (all sibling application artifacts OTHER than
 * `sigmath-runtime-provisioner.exe` itself, avoiding self-referential executable hashing) so
 * `sigmath-runtime-provisioner.exe` embeds a compile-time build-bound inventory via `build.rs`.
 */
export function buildExpectedSiblingPayloadManifest({
  agentDir = AGENT_DIR,
  repoRoot = REPO_ROOT,
  gitCommit = 'unknown',
} = {}) {
  const siblings = [];
  const siblingExes = [
    {
      path: 'sigmath-host-manager.exe',
      src: path.join(agentDir, 'target', 'release', 'sigmath-host-manager.exe'),
    },
    {
      path: 'notebook-local-agent.exe',
      src: path.join(agentDir, 'target', 'release', 'notebook-local-agent.exe'),
    },
    {
      path: 'sigmath-python-host.exe',
      src: path.join(agentDir, 'target', 'transport', 'release', 'sigmath-python-host.exe'),
    },
  ];
  for (const item of siblingExes) {
    assertProductionBinaryProfile(item.path, item.src);
    const stat = fs.lstatSync(item.src);
    siblings.push({
      path: item.path,
      bytes: stat.size,
      sha256: sha256File(item.src),
    });
  }

  const extras = [
    {
      path: 'runtime-provisioning-manifest.json',
      src: path.join(agentDir, 'runtime-provisioning-manifest.json'),
    },
    {
      path: 'THIRD-PARTY-NOTICES.txt',
      src: path.join(agentDir, 'THIRD-PARTY-NOTICES.txt'),
    },
    {
      path: 'sigmath.ico',
      src: path.join(repoRoot, 'apps', 'web', 'public', 'brand', 'favicon.ico'),
    },
  ];
  for (const extra of extras) {
    assertNotReparsePoint(extra.src);
    const stat = fs.lstatSync(extra.src);
    siblings.push({
      path: extra.path,
      bytes: stat.size,
      sha256: sha256File(extra.src),
    });
  }

  const srcWebDir = path.join(agentDir, 'target', 'release', 'notebook-web');
  assertNotReparsePoint(srcWebDir);
  const webManifestPath = path.join(srcWebDir, 'manifest.json');
  const webManifestRaw = fs.readFileSync(webManifestPath);
  const webManifest = JSON.parse(webManifestRaw.toString('utf8'));
  if (webManifest.version !== 1 || !Array.isArray(webManifest.files) || webManifest.files.length === 0) {
    fail('Invalid notebook-web/manifest.json when generating build-bound sibling payload');
  }
  for (const entry of webManifest.files) {
    const full = path.join(srcWebDir, entry.path);
    const bytes = fs.readFileSync(full);
    if (bytes.length !== entry.bytes || sha256Buffer(bytes) !== entry.sha256) {
      fail(`notebook-web asset mismatch during sibling manifest build: ${entry.path}`);
    }
    siblings.push({
      path: `notebook-web/${entry.path}`,
      bytes: bytes.length,
      sha256: entry.sha256,
    });
  }
  siblings.push({
    path: 'notebook-web/manifest.json',
    bytes: webManifestRaw.length,
    sha256: sha256Buffer(webManifestRaw),
  });
  siblings.sort((a, b) => a.path.localeCompare(b.path));

  const payload = {
    version: 1,
    product: 'Sigmath Notebook',
    target: 'x86_64-pc-windows-msvc',
    git_commit: gitCommit,
    siblings,
  };
  const outPath = path.join(agentDir, 'target', 'release', 'expected-sibling-payload.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  return { path: outPath, payload };
}

export function buildReleaseArtifacts() {
  const webDir = path.join(REPO_ROOT, 'apps', 'web');
  runCommand(
    process.execPath,
    [path.join(webDir, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'],
    { cwd: webDir },
  );
  runCommand(
    process.execPath,
    [path.join(webDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    { cwd: webDir },
  );
  runCommand(process.execPath, [path.join(AGENT_DIR, 'scripts', 'package-notebook.mjs')]);
  runCommand('cargo', [
    'build',
    '--manifest-path',
    'apps/local-agent/host-manager/Cargo.toml',
    '--locked',
    '--offline',
    '--release',
    '--target-dir',
    'apps/local-agent/target',
  ]);
  runCommand('cargo', [
    'build',
    '--manifest-path',
    'apps/local-agent/Cargo.toml',
    '--locked',
    '--offline',
    '--release',
    '--features',
    'notebook-host',
    '--bin',
    'notebook-local-agent',
  ]);
  // Distributed release binary ALWAYS builds with explicit `release-layout` feature
  // so CARGO_MANIFEST_DIR and developer Elan paths are excluded at compile time.
  runCommand('cargo', [
    'build',
    '--manifest-path',
    'apps/local-agent/execution-host/Cargo.toml',
    '--locked',
    '--offline',
    '--release',
    '--features',
    'execution-transport,release-layout',
    '--target-dir',
    'apps/local-agent/target/transport',
  ]);

  let gitCommit = 'unknown';
  try {
    gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
  } catch {
    // Allow non-git snapshot builds.
  }

  // Build-bound sibling inventory (all 87 non-provisioner artifacts) embedded into the provisioner
  // at compile time so `verify_installed_app_bundle` does not trust a mutable on-disk manifest alone.
  const siblingManifest = buildExpectedSiblingPayloadManifest({ gitCommit });

  // Standalone native runtime provisioner ALWAYS builds WITHOUT `test-local-http` and WITH
  // `SIGMATH_EXPECTED_PAYLOAD_MANIFEST` bound to the freshly compiled sibling artifacts.
  runCommand(
    'cargo',
    [
      'build',
      '--manifest-path',
      'apps/local-agent/runtime-provisioner/Cargo.toml',
      '--locked',
      '--offline',
      '--release',
      '--target-dir',
      'apps/local-agent/target',
    ],
    {
      extraEnv: {
        SIGMATH_EXPECTED_PAYLOAD_MANIFEST: siblingManifest.path,
      },
    },
  );
}

function main() {
  if (process.platform !== 'win32') {
    fail('RELEASE-01B Windows staging script requires Windows x64.');
  }
  const options = parseArgs(process.argv.slice(2));
  assertOutsideRepo(options.out, '--out');

  if (!options.skipBuild) {
    buildReleaseArtifacts();
  }

  const pythonManifest = JSON.parse(
    fs.readFileSync(path.join(AGENT_DIR, 'python-spike-manifest.json'), 'utf8'),
  );
  const leanManifest = JSON.parse(
    fs.readFileSync(path.join(AGENT_DIR, 'lean-spike-manifest.json'), 'utf8'),
  );
  const provisioningManifest = JSON.parse(
    fs.readFileSync(path.join(AGENT_DIR, 'runtime-provisioning-manifest.json'), 'utf8'),
  );
  let gitCommit = 'unknown';
  let gitDirty = false;
  try {
    gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    gitDirty =
      execFileSync('git', ['status', '--porcelain'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      }).trim().length > 0;
  } catch {
    // Allow staging from a clean non-git exported build snapshot.
  }

  const summary = stageAppBundle({
    outDir: options.out,
    executables: [
      {
        name: 'sigmath-host-manager.exe',
        src: path.join(AGENT_DIR, 'target', 'release', 'sigmath-host-manager.exe'),
      },
      {
        name: 'sigmath-runtime-provisioner.exe',
        src: path.join(AGENT_DIR, 'target', 'release', 'sigmath-runtime-provisioner.exe'),
      },
      {
        name: 'notebook-local-agent.exe',
        src: path.join(AGENT_DIR, 'target', 'release', 'notebook-local-agent.exe'),
      },
      {
        name: 'sigmath-python-host.exe',
        src: path.join(AGENT_DIR, 'target', 'transport', 'release', 'sigmath-python-host.exe'),
      },
    ],
    extraFiles: [
      {
        name: 'runtime-provisioning-manifest.json',
        src: path.join(AGENT_DIR, 'runtime-provisioning-manifest.json'),
      },
      {
        name: 'THIRD-PARTY-NOTICES.txt',
        src: path.join(AGENT_DIR, 'THIRD-PARTY-NOTICES.txt'),
      },
      {
        name: 'sigmath.ico',
        src: path.join(REPO_ROOT, 'apps', 'web', 'public', 'brand', 'favicon.ico'),
      },
    ],
    srcWebDir: path.join(AGENT_DIR, 'target', 'release', 'notebook-web'),
    pythonManifest,
    leanManifest,
    provisioningManifest,
    gitCommit,
    gitDirty,
    forceReplace: options.forceReplace,
    enforceReleaseProfile: true,
  });

  console.log(JSON.stringify(summary, null, 2));

  if (options.stageRuntimesInto) {
    const rt = stageVerifiedRuntimes(options.stageRuntimesInto, {
      allowRecoverManaged: options.recoverManagedRuntimes,
    });
    console.log(
      `Runtime staging complete: Python=${rt.python.status} (${rt.python.path}), ` +
        `Lean=${rt.lean.status} (${rt.lean.path}).`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
