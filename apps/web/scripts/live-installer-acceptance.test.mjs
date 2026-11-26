/**
 * RELEASE-01B-R1 (P0-D) — Safe Acceptance Harness Isolation Negative Regression Suite.
 *
 * Covers ALL 6 required P0-D safety cases purely against disposable temp directories:
 * 1. Pre-populated custom `--work-root` parent directory (preserved 100% untouched!).
 * 2. Missing / invalid / mismatched `.sigmath-acceptance-run-marker.json` (cleanup refused!).
 * 3. Unsafe roots (drive roots, system dirs, repo checkout, junctions / reparse points).
 * 4. Existing HKCU uninstall registration conflict refusal.
 * 5. Existing Start Menu / Desktop shortcut conflict refusal.
 * 6. Interrupted / partial cleanup failure reported explicitly instead of swallowed.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ACCEPTANCE_MARKER_FILE,
  REPO_ROOT,
  assertCleanUserEnvironment,
  createIsolatedRunRoot,
  safeCleanupRunRoot,
  validateWorkRootParent,
} from './live-installer-acceptance.mjs';

function makeTempDir(label) {
  const base = fs.realpathSync.native(os.tmpdir());
  const dir = path.join(base, `sigmath-p0d-${label}-${randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('P0-D.1: pre-populated custom --work-root is treated as parent dir and never deleted', () => {
  const parent = makeTempDir('prepop');
  try {
    const existingUserFile = path.join(parent, 'important-user-data.txt');
    const existingSubdir = path.join(parent, 'other-project');
    fs.mkdirSync(existingSubdir);
    fs.writeFileSync(existingUserFile, 'keep-forever', 'utf8');
    fs.writeFileSync(path.join(existingSubdir, 'doc.md'), '# Keep', 'utf8');

    const run = createIsolatedRunRoot(parent);
    assert.notEqual(run.runRoot.toLowerCase(), parent.toLowerCase());
    assert.equal(path.dirname(run.runRoot).toLowerCase(), fs.realpathSync.native(parent).toLowerCase());
    assert.ok(fs.existsSync(run.markerPath));

    const cleanup = safeCleanupRunRoot({
      runRoot: run.runRoot,
      expectedRunId: run.runId,
      expectedParentDir: run.parentDir,
    });
    assert.equal(cleanup.ok, true);
    assert.equal(cleanup.removed, true);
    assert.ok(!fs.existsSync(run.runRoot));
    // Caller-supplied parent directory and ALL preexisting files survive completely intact!
    assert.ok(fs.existsSync(parent));
    assert.equal(fs.readFileSync(existingUserFile, 'utf8'), 'keep-forever');
    assert.equal(fs.readFileSync(path.join(existingSubdir, 'doc.md'), 'utf8'), '# Keep');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('P0-D.2: missing, invalid, or mismatched ownership marker refuses cleanup and deletes nothing', () => {
  const parent = makeTempDir('bad-marker');
  try {
    // 2a. Missing marker
    const noMarkerDir = path.join(parent, 'unmarked-dir');
    fs.mkdirSync(noMarkerDir);
    fs.writeFileSync(path.join(noMarkerDir, 'keep.txt'), 'safe');
    assert.throws(
      () =>
        safeCleanupRunRoot({
          runRoot: noMarkerDir,
          expectedRunId: 'deadbeef1234',
          expectedParentDir: parent,
        }),
      /missing ownership marker/i,
    );
    assert.equal(fs.readFileSync(path.join(noMarkerDir, 'keep.txt'), 'utf8'), 'safe');

    // 2b. Mismatched run_id in marker
    const run = createIsolatedRunRoot(parent);
    fs.writeFileSync(path.join(run.runRoot, 'payload.txt'), 'keep');
    assert.throws(
      () =>
        safeCleanupRunRoot({
          runRoot: run.runRoot,
          expectedRunId: '000000000000',
          expectedParentDir: run.parentDir,
        }),
      /identity mismatch/i,
    );
    assert.equal(fs.readFileSync(path.join(run.runRoot, 'payload.txt'), 'utf8'), 'keep');

    // 2c. Malformed marker JSON
    fs.writeFileSync(path.join(run.runRoot, ACCEPTANCE_MARKER_FILE), '{corrupt');
    assert.throws(
      () =>
        safeCleanupRunRoot({
          runRoot: run.runRoot,
          expectedRunId: run.runId,
          expectedParentDir: run.parentDir,
        }),
      /malformed ownership marker/i,
    );
    assert.ok(fs.existsSync(path.join(run.runRoot, 'payload.txt')));

    // 2d. Refuses when runRoot == expectedParentDir
    assert.throws(
      () =>
        safeCleanupRunRoot({
          runRoot: parent,
          expectedRunId: run.runId,
          expectedParentDir: parent,
        }),
      /must never equal caller-supplied parent/i,
    );
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('P0-D.3: rejects unsafe drive roots, system dirs, repo checkout, and Windows junctions', () => {
  assert.throws(() => validateWorkRootParent('C:\\'), /drive root/i);
  assert.throws(() => validateWorkRootParent('B:\\'), /drive root/i);
  assert.throws(() => validateWorkRootParent('C:\\Windows'), /system or profile root/i);
  assert.throws(() => validateWorkRootParent('C:\\Windows\\Temp\\x'), /Windows directory/i);
  assert.throws(
    () => validateWorkRootParent(path.join(REPO_ROOT, 'apps', 'web', 'tmp-acc')),
    /inside repository checkout/i,
  );
  if (process.env.USERPROFILE) {
    assert.throws(
      () => validateWorkRootParent(process.env.USERPROFILE),
      /system or profile root/i,
    );
  }

  if (process.platform === 'win32') {
    const tmp = makeTempDir('junc');
    const target = path.join(tmp, 'real-target');
    const link = path.join(tmp, 'junc-root');
    fs.mkdirSync(target);
    execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', link, target], { stdio: 'ignore' });
    try {
      assert.throws(() => validateWorkRootParent(link), /junction|reparse|symlink/i);
    } finally {
      fs.rmdirSync(link);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('P0-D.4: refuses acceptance when existing HKCU uninstall registration exists', () => {
  const tmp = makeTempDir('reg-conflict');
  try {
    assert.throws(
      () =>
        assertCleanUserEnvironment({
          uninstallKeyExists: () => true,
          startMenuDir: path.join(tmp, 'absent-start'),
          desktopShortcut: path.join(tmp, 'absent.lnk'),
          defaultInstallDir: path.join(tmp, 'absent-app'),
        }),
      /Existing HKCU uninstall registration found/i,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P0-D.5: refuses acceptance when existing Start Menu shortcut, Desktop shortcut, or real install exists', () => {
  const tmp = makeTempDir('shell-conflict');
  try {
    const fakeStartMenu = path.join(tmp, 'StartMenuSigmath');
    const fakeDesktop = path.join(tmp, 'Sigmath Notebook.lnk');
    const fakeApp = path.join(tmp, 'ProgramsSigmath');
    fs.mkdirSync(fakeStartMenu);
    fs.writeFileSync(fakeDesktop, 'lnk');
    fs.mkdirSync(fakeApp);
    fs.writeFileSync(path.join(fakeApp, 'sigmath-host-manager.exe'), 'exe');

    // Start Menu conflict
    assert.throws(
      () =>
        assertCleanUserEnvironment({
          uninstallKeyExists: () => false,
          startMenuDir: fakeStartMenu,
          desktopShortcut: path.join(tmp, 'no.lnk'),
          defaultInstallDir: path.join(tmp, 'no-app'),
        }),
      /Existing Start Menu folder/i,
    );

    // Desktop shortcut conflict
    assert.throws(
      () =>
        assertCleanUserEnvironment({
          uninstallKeyExists: () => false,
          startMenuDir: path.join(tmp, 'no-start'),
          desktopShortcut: fakeDesktop,
          defaultInstallDir: path.join(tmp, 'no-app'),
        }),
      /Existing Desktop shortcut/i,
    );

    // Default install conflict
    assert.throws(
      () =>
        assertCleanUserEnvironment({
          uninstallKeyExists: () => false,
          startMenuDir: path.join(tmp, 'no-start'),
          desktopShortcut: path.join(tmp, 'no.lnk'),
          defaultInstallDir: fakeApp,
        }),
      /Existing Sigmath installation directory/i,
    );

    // Clean environment passes!
    assert.doesNotThrow(() =>
      assertCleanUserEnvironment({
        uninstallKeyExists: () => false,
        startMenuDir: path.join(tmp, 'no-start'),
        desktopShortcut: path.join(tmp, 'no.lnk'),
        defaultInstallDir: path.join(tmp, 'no-app'),
      }),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P0-D.6: partial or interrupted cleanup failure is explicitly reported instead of swallowed', () => {
  const parent = makeTempDir('partial-cleanup');
  try {
    const run = createIsolatedRunRoot(parent);
    fs.writeFileSync(path.join(run.runRoot, 'locked-file.dat'), 'busy');

    const report = safeCleanupRunRoot({
      runRoot: run.runRoot,
      expectedRunId: run.runId,
      expectedParentDir: run.parentDir,
      rmImpl: () => {
        throw new Error('EBUSY: resource busy or locked');
      },
    });
    assert.equal(report.ok, false);
    assert.equal(report.removed, false);
    assert.match(report.error, /EBUSY/i);
    assert.ok(report.remainingEntries.includes('locked-file.dat'));
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
