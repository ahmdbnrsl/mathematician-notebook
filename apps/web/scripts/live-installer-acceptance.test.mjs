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
  canonicalLockKey,
  canonicalPathString,
  createIsolatedRunRoot,
  expectedAppLockFilename,
  expectedRuntimeLockFilename,
  loadAndValidateInstallerManifest,
  resolveInstallerLockContract,
  safeCleanupRunRoot,
  sha256File,
  validateWorkRootParent,
  verifyInstalledBundleManifestHash,
  verifyLifecycleLockFiles,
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

test('R2-LOCK.1: canonicalPathString & canonicalLockKey normalize case, slashes, trailing slash, verbatim prefix, drive root, and non-existent leaves consistently', () => {
  const tmp = makeTempDir('lock-canon');
  try {
    const appDir = path.join(tmp, 'Local', 'Programs', 'Sigmath');
    fs.mkdirSync(appDir, { recursive: true });

    const baseKey = canonicalLockKey(appDir);
    assert.match(baseKey, /^[0-9a-f]{16}$/);

    // Mixed case, forward slashes, trailing slashes, and \\?\ verbatim prefix must derive the exact same key!
    assert.equal(canonicalLockKey(appDir.toUpperCase()), baseKey);
    assert.equal(canonicalLockKey(appDir.replace(/\\/g, '/')), baseKey);
    assert.equal(canonicalLockKey(`${appDir}\\\\`), baseKey);
    assert.equal(canonicalLockKey(`\\\\?\\${appDir}`), baseKey);
    assert.equal(
      canonicalPathString(appDir.toUpperCase()),
      canonicalPathString(`\\\\?\\${appDir.replace(/\\/g, '/')}/`),
    );

    // Non-existent leaf under existing ancestor normalizes cleanly and matches across case/slash aliases
    const futureLeaf = path.join(tmp, 'FutureDir', 'SigmathApp');
    assert.equal(
      canonicalLockKey(futureLeaf),
      canonicalLockKey(`\\\\?\\${futureLeaf.toUpperCase().replace(/\\/g, '/')}\\`),
    );

    // Drive root retains trailing slash (`c:\`)
    assert.equal(canonicalPathString('C:\\'), 'c:\\');
    assert.equal(canonicalPathString('\\\\?\\C:/'), 'c:\\');

    // Windows 8.3 short alias normalization (when available on NTFS host)
    if (process.platform === 'win32' && fs.existsSync('C:\\PROGRA~1') && fs.existsSync('C:\\Program Files')) {
      assert.equal(canonicalPathString('C:\\PROGRA~1'), canonicalPathString('C:\\Program Files'));
      assert.equal(canonicalLockKey('C:\\PROGRA~1'), canonicalLockKey('C:\\Program Files'));
    }

    // Independent bit-for-bit reference check for dual 32-bit FNV-1a + SDBM on "c:\\sigmath"
    let refH1 = 0x811c9dc5n;
    let refH2 = 0x9e3779b9n;
    for (const byte of Buffer.from('c:\\sigmath', 'utf8')) {
      const b = BigInt(byte);
      refH1 = ((refH1 ^ b) * 0x01000193n) & 0xffffffffn;
      refH2 = (refH2 * 65599n + b) & 0xffffffffn;
    }
    const expectedVec = `${refH1.toString(16).padStart(8, '0')}${refH2.toString(16).padStart(8, '0')}`;
    assert.equal(canonicalLockKey('C:\\Sigmath\\'), expectedVec);
    assert.equal(expectedAppLockFilename('C:/SIGMATH'), `app-${expectedVec}.lock`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R2-LOCK.2: resolveInstallerLockContract handles actual R2 metadata (external R2 + installed bundle R1 + R2 receipt), R1 compatibility, and fails closed on mismatch', () => {
  // Real R2 build pipeline combination: build-windows-installer.mjs emits milestone RELEASE-01B-R2,
  // stage-windows-release.mjs emits installed release-manifest.json milestone RELEASE-01B-R1,
  // and R2 Setup writes HKCU SigmathOwnershipR2!
  const r2ActualAuto = resolveInstallerLockContract({
    requestedContract: 'auto',
    installerManifestMilestone: 'RELEASE-01B-R2',
    installedBundleMilestone: 'RELEASE-01B-R1',
    hasOwnershipR2Receipt: true,
    installedManifestHashVerified: true,
  });
  assert.equal(r2ActualAuto.contract, 'r2');
  assert.equal(r2ActualAuto.expectConflictAppLock, true);

  // Also accepts future R2 builds if stage-windows-release.mjs updates bundle milestone to RELEASE-01B-R2
  const r2BothAuto = resolveInstallerLockContract({
    requestedContract: 'auto',
    installerManifestMilestone: 'RELEASE-01B-R2',
    installedBundleMilestone: 'RELEASE-01B-R2',
    hasOwnershipR2Receipt: true,
    installedManifestHashVerified: true,
  });
  assert.equal(r2BothAuto.contract, 'r2');

  // Real R1 build pipeline combination: both external and bundle manifests are RELEASE-01B-R1, no R2 receipt
  const r1Auto = resolveInstallerLockContract({
    requestedContract: 'auto',
    installerManifestMilestone: 'RELEASE-01B-R1',
    installedBundleMilestone: 'RELEASE-01B-R1',
    hasOwnershipR2Receipt: false,
    installedManifestHashVerified: true,
  });
  assert.equal(r1Auto.contract, 'r1');
  assert.equal(r1Auto.expectConflictAppLock, false);

  // Explicit pins succeed only when authoritative metadata matches
  assert.equal(
    resolveInstallerLockContract({
      requestedContract: 'r2',
      installerManifestMilestone: 'RELEASE-01B-R2',
      installedBundleMilestone: 'RELEASE-01B-R1',
      hasOwnershipR2Receipt: true,
      installedManifestHashVerified: true,
    }).contract,
    'r2',
  );
  assert.equal(
    resolveInstallerLockContract({
      requestedContract: 'r1',
      installerManifestMilestone: 'RELEASE-01B-R1',
      installedBundleMilestone: 'RELEASE-01B-R1',
      hasOwnershipR2Receipt: false,
      installedManifestHashVerified: true,
    }).contract,
    'r1',
  );

  // Fail-closed rejections: unverified bundle hash, receipt disagreement, cross-contract pin, invalid arg
  assert.throws(
    () =>
      resolveInstallerLockContract({
        requestedContract: 'auto',
        installerManifestMilestone: 'RELEASE-01B-R2',
        installedBundleMilestone: 'RELEASE-01B-R1',
        hasOwnershipR2Receipt: true,
        installedManifestHashVerified: false,
      }),
    /SHA-256 has not been verified/i,
  );
  assert.throws(
    () =>
      resolveInstallerLockContract({
        requestedContract: 'auto',
        installerManifestMilestone: 'RELEASE-01B-R2',
        installedBundleMilestone: 'RELEASE-01B-R1',
        hasOwnershipR2Receipt: false,
        installedManifestHashVerified: true,
      }),
    /fail-closed/i,
  );
  assert.throws(
    () =>
      resolveInstallerLockContract({
        requestedContract: 'auto',
        installerManifestMilestone: 'RELEASE-01B-R1',
        installedBundleMilestone: 'RELEASE-01B-R1',
        hasOwnershipR2Receipt: true,
        installedManifestHashVerified: true,
      }),
    /fail-closed/i,
  );
  assert.throws(
    () =>
      resolveInstallerLockContract({
        requestedContract: 'r2',
        installerManifestMilestone: 'RELEASE-01B-R1',
        installedBundleMilestone: 'RELEASE-01B-R1',
        hasOwnershipR2Receipt: false,
        installedManifestHashVerified: true,
      }),
    /contract mismatch/i,
  );
  assert.throws(
    () =>
      resolveInstallerLockContract({
        requestedContract: 'r1',
        installerManifestMilestone: 'RELEASE-01B-R2',
        installedBundleMilestone: 'RELEASE-01B-R1',
        hasOwnershipR2Receipt: true,
        installedManifestHashVerified: true,
      }),
    /contract mismatch/i,
  );
  assert.throws(
    () =>
      resolveInstallerLockContract({
        requestedContract: 'invalid',
        installerManifestMilestone: 'RELEASE-01B-R2',
        installedBundleMilestone: 'RELEASE-01B-R1',
        hasOwnershipR2Receipt: true,
        installedManifestHashVerified: true,
      }),
    /Invalid --installer-contract/i,
  );
});

test('R2-LOCK.5: loadAndValidateInstallerManifest & verifyInstalledBundleManifestHash enforce cryptographic binding and validate actual retained R2/R1 artifacts when present', () => {
  const tmp = makeTempDir('manifest-binding');
  try {
    const instDir = path.join(tmp, 'installer');
    const appDir = path.join(tmp, 'app');
    fs.mkdirSync(instDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });

    const setupPath = path.join(instDir, 'Sigmath-Setup.exe');
    const manifestPath = path.join(instDir, 'installer-release-manifest.json');
    const installedBundleManifestPath = path.join(appDir, 'release-manifest.json');

    fs.writeFileSync(setupPath, Buffer.from('mock-r2-setup-payload-bytes', 'utf8'));
    const bundleContent = `${JSON.stringify(
      {
        version: 1,
        product: 'Sigmath Notebook',
        product_version: '0.1.0-preview.1',
        milestone: 'RELEASE-01B-R1',
        target: 'x86_64-pc-windows-msvc',
      },
      null,
      2,
    )}\n`;
    fs.writeFileSync(installedBundleManifestPath, bundleContent, 'utf8');

    const setupBytes = fs.lstatSync(setupPath).size;
    const setupSha = sha256File(setupPath);
    const bundleSha = sha256File(installedBundleManifestPath);

    const validR2InstallerManifest = {
      version: 1,
      product: 'Sigmath Notebook',
      product_version: '0.1.0-preview.1',
      milestone: 'RELEASE-01B-R2',
      target: 'x86_64-pc-windows-msvc',
      installer: {
        filename: 'Sigmath-Setup.exe',
        bytes: setupBytes,
        sha256: setupSha,
      },
      packaged_bundle: {
        artifact_count: 88,
        release_manifest_sha256: bundleSha,
      },
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(validR2InstallerManifest, null, 2)}\n`, 'utf8');

    // Valid cryptographic binding + actual R2 (external R2 + installed bundle R1 + R2 receipt)
    const loaded = loadAndValidateInstallerManifest({ setupPath });
    assert.equal(loaded.milestone, 'RELEASE-01B-R2');
    assert.equal(loaded.installerBytes, setupBytes);
    assert.equal(loaded.installerSha256, setupSha);
    assert.equal(loaded.packagedReleaseManifestSha256, bundleSha);

    const verifiedBundle = verifyInstalledBundleManifestHash({
      installedManifestPath: installedBundleManifestPath,
      expectedSha256: loaded.packagedReleaseManifestSha256,
    });
    assert.equal(verifiedBundle.milestone, 'RELEASE-01B-R1');
    assert.equal(verifiedBundle.sha256, bundleSha);

    const resolved = resolveInstallerLockContract({
      requestedContract: 'auto',
      installerManifestMilestone: loaded.milestone,
      installedBundleMilestone: verifiedBundle.milestone,
      hasOwnershipR2Receipt: true,
      installedManifestHashVerified: true,
    });
    assert.equal(resolved.contract, 'r2');

    // Rejects Setup byte-size mismatch
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        ...validR2InstallerManifest,
        installer: { ...validR2InstallerManifest.installer, bytes: setupBytes + 1 },
      }),
    );
    assert.throws(() => loadAndValidateInstallerManifest({ setupPath }), /byte size mismatch/i);

    // Rejects Setup SHA-256 mismatch
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        ...validR2InstallerManifest,
        installer: { ...validR2InstallerManifest.installer, sha256: '0'.repeat(64) },
      }),
    );
    assert.throws(() => loadAndValidateInstallerManifest({ setupPath }), /SHA-256 mismatch/i);

    // Rejects installed bundle release-manifest.json hash mismatch
    assert.throws(
      () =>
        verifyInstalledBundleManifestHash({
          installedManifestPath: installedBundleManifestPath,
          expectedSha256: 'f'.repeat(64),
        }),
      /release-manifest\.json SHA-256 mismatch/i,
    );

    // Rejects missing external installer-release-manifest.json
    fs.unlinkSync(manifestPath);
    assert.throws(() => loadAndValidateInstallerManifest({ setupPath }), /Installer build manifest missing/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Real retained artifact cross-check (read-only) when present on this workstation:
  const retainedR2Setup = 'F:\\sigmath-r2-release-1126\\installer\\Sigmath-Setup.exe';
  const retainedR2StagedManifest = 'F:\\sigmath-r2-release-1126\\staged\\Sigmath\\release-manifest.json';
  if (fs.existsSync(retainedR2Setup) && fs.existsSync(retainedR2StagedManifest)) {
    const r2Loaded = loadAndValidateInstallerManifest({ setupPath: retainedR2Setup });
    assert.equal(r2Loaded.milestone, 'RELEASE-01B-R2');
    const r2Bundle = verifyInstalledBundleManifestHash({
      installedManifestPath: retainedR2StagedManifest,
      expectedSha256: r2Loaded.packagedReleaseManifestSha256,
    });
    assert.equal(r2Bundle.milestone, 'RELEASE-01B-R1');
    const r2Contract = resolveInstallerLockContract({
      requestedContract: 'auto',
      installerManifestMilestone: r2Loaded.milestone,
      installedBundleMilestone: r2Bundle.milestone,
      hasOwnershipR2Receipt: true,
      installedManifestHashVerified: true,
    });
    assert.equal(r2Contract.contract, 'r2');
  }

  const retainedR1Setup = 'B:\\sigmath-release-01b-out\\installer\\Sigmath-Setup.exe';
  const retainedR1StagedManifest = 'B:\\sigmath-release-01b-out\\staged\\Sigmath\\release-manifest.json';
  if (fs.existsSync(retainedR1Setup) && fs.existsSync(retainedR1StagedManifest)) {
    const r1Loaded = loadAndValidateInstallerManifest({ setupPath: retainedR1Setup });
    assert.equal(r1Loaded.milestone, 'RELEASE-01B-R1');
    const r1Bundle = verifyInstalledBundleManifestHash({
      installedManifestPath: retainedR1StagedManifest,
      expectedSha256: r1Loaded.packagedReleaseManifestSha256,
    });
    assert.equal(r1Bundle.milestone, 'RELEASE-01B-R1');
    const r1Contract = resolveInstallerLockContract({
      requestedContract: 'auto',
      installerManifestMilestone: r1Loaded.milestone,
      installedBundleMilestone: r1Bundle.milestone,
      hasOwnershipR2Receipt: false,
      installedManifestHashVerified: true,
    });
    assert.equal(r1Contract.contract, 'r1');
  }
});

test('R2-LOCK.3: verifyLifecycleLockFiles accepts exact R2 and R1 persistent lock sets without deleting lock files', () => {
  const tmp = makeTempDir('lock-valid');
  try {
    const localAppData = path.join(tmp, 'Local');
    const locksDir = path.join(localAppData, 'Sigmath', 'locks');
    const appDir = path.join(localAppData, 'Programs', 'Sigmath');
    const conflictDir = path.join(tmp, 'ConflictUnmanaged');
    fs.mkdirSync(locksDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(conflictDir, { recursive: true });

    const appLock = expectedAppLockFilename(appDir);
    const conflictLock = expectedAppLockFilename(conflictDir);
    const rtLock = expectedRuntimeLockFilename(localAppData);

    // R1 valid set (appDir + runtimeLock only)
    fs.writeFileSync(path.join(locksDir, appLock), '');
    fs.writeFileSync(path.join(locksDir, rtLock), '');
    const r1Proof = verifyLifecycleLockFiles({
      locksDir,
      appDir,
      conflictDir,
      localAppData,
      contract: 'r1',
    });
    assert.equal(r1Proof.contract, 'r1');
    assert.deepEqual(r1Proof.observedAppLocks, [appLock]);
    assert.deepEqual(r1Proof.observedRuntimeLocks, [rtLock]);
    assert.equal(r1Proof.expectedConflictDirLock, null);
    assert.ok(fs.existsSync(path.join(locksDir, appLock)), 'Must never delete AppLock file');
    assert.ok(fs.existsSync(path.join(locksDir, rtLock)), 'Must never delete RuntimeLock file');

    // R2 valid set (conflictDir + appDir + single runtimeLock)
    fs.writeFileSync(path.join(locksDir, conflictLock), '');
    const r2Proof = verifyLifecycleLockFiles({
      locksDir,
      appDir,
      conflictDir,
      localAppData,
      contract: 'r2',
    });
    assert.equal(r2Proof.contract, 'r2');
    assert.deepEqual(r2Proof.observedAppLocks, [appLock, conflictLock].sort());
    assert.deepEqual(r2Proof.observedRuntimeLocks, [rtLock]);
    assert.equal(r2Proof.expectedConflictDirLock, conflictLock);
    assert.ok(fs.existsSync(path.join(locksDir, conflictLock)), 'Must never delete conflict AppLock file');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R2-LOCK.4: verifyLifecycleLockFiles rejects wrong AppLock identity, missing AppLock, unexpected additional AppLock, missing/wrong RuntimeLock, and stray files', () => {
  const tmp = makeTempDir('lock-negative');
  try {
    const localAppData = path.join(tmp, 'Local');
    const locksDir = path.join(localAppData, 'Sigmath', 'locks');
    const appDir = path.join(localAppData, 'Programs', 'Sigmath');
    const conflictDir = path.join(tmp, 'ConflictUnmanaged');
    fs.mkdirSync(locksDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(conflictDir, { recursive: true });

    const appLock = expectedAppLockFilename(appDir);
    const conflictLock = expectedAppLockFilename(conflictDir);
    const rtLock = expectedRuntimeLockFilename(localAppData);
    const wrongAppLock = 'app-00000000deadbeef.lock';
    const wrongRtLock = 'runtime-00000000deadbeef.lock';

    const resetLocks = (files) => {
      for (const entry of fs.readdirSync(locksDir)) {
        fs.rmSync(path.join(locksDir, entry), { recursive: true, force: true });
      }
      for (const f of files) {
        fs.writeFileSync(path.join(locksDir, f), '');
      }
    };

    // 1. R2 missing conflictDir AppLock (only 1 AppLock present) -> MUST fail
    resetLocks([appLock, rtLock]);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r2' }),
      /AppLock identity mismatch.*missing:/i,
    );

    // 2. R1 unexpectedly containing conflictDir AppLock (2 AppLocks present) -> MUST fail
    resetLocks([appLock, conflictLock, rtLock]);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r1' }),
      /AppLock identity mismatch.*unexpected:/i,
    );

    // 3. Wrong AppLock identity (right count = 2 for R2, wrong hash for conflictDir) -> MUST fail!
    resetLocks([appLock, wrongAppLock, rtLock]);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r2' }),
      /AppLock identity mismatch/i,
    );

    // 4. Unexpected additional 3rd AppLock (e.g., cancelled wizard leak) -> MUST fail!
    resetLocks([appLock, conflictLock, wrongAppLock, rtLock]);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r2' }),
      /AppLock identity mismatch.*unexpected:/i,
    );

    // 5. Missing RuntimeLock -> MUST fail!
    resetLocks([appLock, conflictLock]);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r2' }),
      /RuntimeLock identity mismatch.*missing:/i,
    );

    // 6. Wrong RuntimeLock identity -> MUST fail!
    resetLocks([appLock, conflictLock, wrongRtLock]);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r2' }),
      /RuntimeLock identity mismatch/i,
    );

    // 7. Duplicate RuntimeLock -> MUST fail!
    resetLocks([appLock, conflictLock, rtLock, wrongRtLock]);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r2' }),
      /RuntimeLock identity mismatch.*unexpected:/i,
    );

    // 8. Unexpected stray file in locksDir -> MUST fail!
    resetLocks([appLock, conflictLock, rtLock, 'stray-file.txt']);
    assert.throws(
      () => verifyLifecycleLockFiles({ locksDir, appDir, conflictDir, localAppData, contract: 'r2' }),
      /Unexpected entries in lifecycle locks directory/i,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
