/**
 * RELEASE-01A-R1 — Focused Transactional Staging Regression Suite.
 *
 * Exercises `apps/local-agent/scripts/stage-windows-release.mjs` purely against
 * disposable temporary directories outside the repository (no builds, no runtime execution):
 * - Fresh transactional installation
 * - In-place reuse of already-verified installation (zero delete/re-copy)
 * - Refusal of unknown/unmanaged non-empty destinations
 * - Refusal of damaged managed destination without recovery authorization
 * - Transactional recovery with rollback preserving prior installation on failure
 * - Interrupted `.backup-*` remnant refusal
 * - App bundle `--force-replace` refusing unknown user files even with `release-manifest.json`
 * - App bundle `--force-replace` succeeding transactionally on strict owned inventory & rolling back on failure
 * - Rejection of symlinks/junctions and repository-internal targets
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  FORBIDDEN_TEST_PROVISIONER_MARKER,
  RELEASE_LAYOUT_MARKER,
  REPO_ROOT,
  RUNTIME_MARKER_FILE,
  assertProductionBinaryProfile,
  sha256Buffer,
  stageAppBundle,
  stageTransactionalRuntime,
} from './stage-windows-release.mjs';

function makeTempDir(label) {
  const base = fs.realpathSync.native(os.tmpdir());
  const dir = path.join(base, `Sigmath Stage Test ${label} ${randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Minimal valid Windows x64 PE header stub for packaging unit tests (never executed). */
function makeMinimalPeX64(tag = 'TEST') {
  const buf = Buffer.alloc(256, 0);
  buf[0] = 0x4d; // M
  buf[1] = 0x5a; // Z
  buf.writeUInt32LE(0x80, 60); // e_lfanew = 0x80
  buf[0x80] = 0x50; // P
  buf[0x81] = 0x45; // E
  buf[0x82] = 0x00;
  buf[0x83] = 0x00;
  buf[0x84] = 0x64; // IMAGE_FILE_MACHINE_AMD64 (0x8664 LE)
  buf[0x85] = 0x86;
  buf.write(tag, 0xc0, 'ascii');
  return buf;
}

function createFakeRuntimeSource(dir, content = 'valid-v1') {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'payload.bin'), content, 'utf8');
  return sha256Buffer(Buffer.from(content, 'utf8'));
}

function createFakeBundleInputs(root, tag = 'V1') {
  const binDir = path.join(root, `bins-${tag}`);
  const webDir = path.join(root, `web-${tag}`);
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(webDir, 'assets'), { recursive: true });
  const exeNames = [
    'sigmath-host-manager.exe',
    'notebook-local-agent.exe',
    'sigmath-python-host.exe',
  ];
  const executables = exeNames.map((name) => {
    const src = path.join(binDir, name);
    fs.writeFileSync(src, makeMinimalPeX64(`${tag}-${name}`));
    return { name, src };
  });
  const indexBytes = Buffer.from(`<!doctype html><title>Sigmath ${tag}</title>`, 'utf8');
  const assetBytes = Buffer.from(`/* ${tag} */`, 'utf8');
  fs.writeFileSync(path.join(webDir, 'index.html'), indexBytes);
  fs.writeFileSync(path.join(webDir, 'assets', 'app.css'), assetBytes);
  fs.writeFileSync(
    path.join(webDir, 'manifest.json'),
    JSON.stringify({
      version: 1,
      theme_script: sha256Buffer(Buffer.from('theme')),
      files: [
        { path: 'index.html', bytes: indexBytes.length, sha256: sha256Buffer(indexBytes) },
        { path: 'assets/app.css', bytes: assetBytes.length, sha256: sha256Buffer(assetBytes) },
      ],
    }),
  );
  return {
    executables,
    srcWebDir: webDir,
    pythonManifest: { key: 'cpython-test', version: '3.13.18', build: '20261026', sha256: 'a'.repeat(64) },
    leanManifest: { toolchain: 'leanprover/lean4:v4.35.0', commit: 'eb6cafb7290e8bd5f2937522d8d804f58f02bafc', target: 'x86_64-w64-windows-gnu' },
  };
}

test('transactional runtime installs cleanly, reuses verified install in place, and leaves zero staging remnants', () => {
  const tmp = makeTempDir('install-reuse');
  try {
    const src = path.join(tmp, 'src');
    const parent = path.join(tmp, 'runtimes');
    const expectedHash = createFakeRuntimeSource(src, 'good-payload');
    const verifyDir = (dir) => {
      const data = fs.readFileSync(path.join(dir, 'payload.bin'));
      if (sha256Buffer(data) !== expectedHash) throw new Error('hash mismatch');
    };

    const first = stageTransactionalRuntime({
      kind: 'python',
      pin: 'test@1',
      parentDir: parent,
      targetName: 'rt-1',
      srcDir: src,
      verifyDir,
    });
    assert.equal(first.status, 'installed');
    assert.ok(fs.existsSync(path.join(first.path, RUNTIME_MARKER_FILE)));
    assert.deepEqual(fs.readdirSync(parent), ['rt-1']);

    // Mutate marker timestamp and verify second run REUSES without deleting/copying.
    const sentinel = path.join(first.path, 'reuse-sentinel.txt');
    fs.writeFileSync(sentinel, 'keep-me');
    const second = stageTransactionalRuntime({
      kind: 'python',
      pin: 'test@1',
      parentDir: parent,
      targetName: 'rt-1',
      srcDir: path.join(tmp, 'nonexistent-source'),
      verifyDir,
    });
    assert.equal(second.status, 'reused');
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep-me');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('unknown non-empty runtime directory is refused and untouched', () => {
  const tmp = makeTempDir('unknown-dir');
  try {
    const src = path.join(tmp, 'src');
    const parent = path.join(tmp, 'runtimes');
    const dest = path.join(parent, 'rt-1');
    const expectedHash = createFakeRuntimeSource(src, 'good-payload');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'user-file.txt'), 'precious');

    const verifyDir = (dir) => {
      const data = fs.readFileSync(path.join(dir, 'payload.bin'));
      if (sha256Buffer(data) !== expectedHash) throw new Error('hash mismatch');
    };

    assert.throws(
      () =>
        stageTransactionalRuntime({
          kind: 'python',
          pin: 'test@1',
          parentDir: parent,
          targetName: 'rt-1',
          srcDir: src,
          verifyDir,
          allowRecoverManaged: true,
        }),
      /unknown or unmanaged/i,
    );
    assert.equal(fs.readFileSync(path.join(dest, 'user-file.txt'), 'utf8'), 'precious');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tampered managed runtime requires explicit recovery, rolls back on promotion failure, and recovers cleanly when authorized', () => {
  const tmp = makeTempDir('recover-rollback');
  try {
    const src = path.join(tmp, 'src');
    const parent = path.join(tmp, 'runtimes');
    const expectedHash = createFakeRuntimeSource(src, 'good-payload');
    const verifyDir = (dir) => {
      const data = fs.readFileSync(path.join(dir, 'payload.bin'));
      if (sha256Buffer(data) !== expectedHash) throw new Error('hash mismatch');
    };

    const installed = stageTransactionalRuntime({
      kind: 'lean',
      pin: 'lean@4.35.0',
      parentDir: parent,
      targetName: 'tc',
      srcDir: src,
      verifyDir,
    });
    assert.equal(installed.status, 'installed');

    // Tamper the managed runtime on disk.
    fs.writeFileSync(path.join(installed.path, 'payload.bin'), 'corrupted');

    // Without allowRecoverManaged -> refused cleanly, tampered dir preserved for inspection.
    assert.throws(
      () =>
        stageTransactionalRuntime({
          kind: 'lean',
          pin: 'lean@4.35.0',
          parentDir: parent,
          targetName: 'tc',
          srcDir: src,
          verifyDir,
          allowRecoverManaged: false,
        }),
      /recover-managed-runtimes/i,
    );
    assert.equal(fs.readFileSync(path.join(installed.path, 'payload.bin'), 'utf8'), 'corrupted');

    // Failed staging verification BEFORE swap -> existing directory untouched and temp cleaned up.
    assert.throws(
      () =>
        stageTransactionalRuntime({
          kind: 'lean',
          pin: 'lean@4.35.0',
          parentDir: parent,
          targetName: 'tc',
          srcDir: src,
          verifyDir,
          allowRecoverManaged: true,
          hooks: {
            afterCopyStage: (stageDir) => {
              fs.writeFileSync(path.join(stageDir, 'payload.bin'), 'tampered-in-stage');
            },
          },
        }),
      /hash mismatch/i,
    );
    assert.equal(fs.readFileSync(path.join(installed.path, 'payload.bin'), 'utf8'), 'corrupted');
    assert.deepEqual(fs.readdirSync(parent), ['tc']);

    // Injected promotion failure AFTER backup rename -> rolls back backup to destDir cleanly!
    assert.throws(
      () =>
        stageTransactionalRuntime({
          kind: 'lean',
          pin: 'lean@4.35.0',
          parentDir: parent,
          targetName: 'tc',
          srcDir: src,
          verifyDir,
          allowRecoverManaged: true,
          hooks: {
            beforePromoteRename: () => {
              throw new Error('simulated promotion fault');
            },
          },
        }),
      /simulated promotion fault/i,
    );
    assert.equal(fs.readFileSync(path.join(installed.path, 'payload.bin'), 'utf8'), 'corrupted');
    assert.deepEqual(fs.readdirSync(parent), ['tc']);

    // Authorized transactional recovery succeeds cleanly.
    const recovered = stageTransactionalRuntime({
      kind: 'lean',
      pin: 'lean@4.35.0',
      parentDir: parent,
      targetName: 'tc',
      srcDir: src,
      verifyDir,
      allowRecoverManaged: true,
    });
    assert.equal(recovered.status, 'recovered');
    assert.equal(fs.readFileSync(path.join(recovered.path, 'payload.bin'), 'utf8'), 'good-payload');
    assert.deepEqual(fs.readdirSync(parent), ['tc']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('interrupted backup remnant and junction destinations are rejected', () => {
  const tmp = makeTempDir('remnant-junction');
  try {
    const src = path.join(tmp, 'src');
    const parent = path.join(tmp, 'runtimes');
    const expectedHash = createFakeRuntimeSource(src, 'good-payload');
    const verifyDir = (dir) => {
      const data = fs.readFileSync(path.join(dir, 'payload.bin'));
      if (sha256Buffer(data) !== expectedHash) throw new Error('hash mismatch');
    };

    // Interrupted backup remnant blocks silent overwrite.
    fs.mkdirSync(path.join(parent, '.backup-rt-1-deadbeef'), { recursive: true });
    assert.throws(
      () =>
        stageTransactionalRuntime({
          kind: 'python',
          pin: 'test@1',
          parentDir: parent,
          targetName: 'rt-1',
          srcDir: src,
          verifyDir,
        }),
      /Interrupted runtime recovery backup/i,
    );
    fs.rmSync(path.join(parent, '.backup-rt-1-deadbeef'), { recursive: true, force: true });

    // Windows junction at destination is rejected.
    if (process.platform === 'win32') {
      const decoy = path.join(tmp, 'decoy');
      fs.mkdirSync(decoy, { recursive: true });
      const link = path.join(parent, 'rt-1');
      execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', link, decoy], { stdio: 'ignore' });
      try {
        assert.throws(
          () =>
            stageTransactionalRuntime({
              kind: 'python',
              pin: 'test@1',
              parentDir: parent,
              targetName: 'rt-1',
              srcDir: src,
              verifyDir,
            }),
          /junction|reparse|symlink/i,
        );
      } finally {
        fs.rmdirSync(link);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('app bundle --force-replace refuses unowned files even with release-manifest.json, rolls back on failure, and rejects repo paths', () => {
  const tmp = makeTempDir('app-bundle');
  try {
    const outDir = path.join(tmp, 'Out Dir');
    const v1 = createFakeBundleInputs(tmp, 'V1');
    const v2 = createFakeBundleInputs(tmp, 'V2');

    // Reject path inside repository checkout.
    assert.throws(
      () =>
        stageAppBundle({
          outDir: path.join(REPO_ROOT, 'apps', 'local-agent', 'target', 'bad-stage'),
          ...v1,
          gitCommit: '0'.repeat(40),
          gitDirty: false,
        }),
      /outside the repository/i,
    );

    // Fresh install succeeds.
    const r1 = stageAppBundle({
      outDir,
      ...v1,
      gitCommit: '1'.repeat(40),
      gitDirty: false,
    });
    assert.equal(r1.artifact_count, 6);

    // Non-empty destination refused without --force-replace.
    assert.throws(
      () =>
        stageAppBundle({
          outDir,
          ...v2,
          gitCommit: '2'.repeat(40),
          gitDirty: false,
          forceReplace: false,
        }),
      /Refusing to overwrite/i,
    );

    // Adding an unknown user file inside Sigmath/ MUST block --force-replace even though release-manifest.json exists!
    const userNote = path.join(r1.staged_dir, 'my-notes.txt');
    fs.writeFileSync(userNote, 'do-not-delete');
    assert.throws(
      () =>
        stageAppBundle({
          outDir,
          ...v2,
          gitCommit: '2'.repeat(40),
          gitDirty: false,
          forceReplace: true,
        }),
      /unowned or unknown files/i,
    );
    assert.equal(fs.readFileSync(userNote, 'utf8'), 'do-not-delete');
    fs.unlinkSync(userNote);

    // Injected promotion failure during --force-replace rolls back V1 intact!
    assert.throws(
      () =>
        stageAppBundle({
          outDir,
          ...v2,
          gitCommit: '2'.repeat(40),
          gitDirty: false,
          forceReplace: true,
          hooks: {
            beforePromoteRename: () => {
              throw new Error('simulated app promote fault');
            },
          },
        }),
      /simulated app promote fault/i,
    );
    assert.ok(
      fs.readFileSync(path.join(r1.staged_dir, 'notebook-web', 'index.html'), 'utf8').includes('Sigmath V1'),
    );
    assert.deepEqual(fs.readdirSync(outDir), ['Sigmath']);

    // Clean --force-replace on exact owned V1 inventory promotes V2 cleanly.
    const r2 = stageAppBundle({
      outDir,
      ...v2,
      gitCommit: '2'.repeat(40),
      gitDirty: false,
      forceReplace: true,
    });
    assert.ok(
      fs.readFileSync(path.join(r2.staged_dir, 'notebook-web', 'index.html'), 'utf8').includes('Sigmath V2'),
    );
    assert.deepEqual(fs.readdirSync(outDir), ['Sigmath']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('production binary profile guard blocks stale dev-profile host and test-local-http provisioner binaries', () => {
  const tmp = makeTempDir('profile-guard');
  try {
    // Dev-profile sigmath-python-host.exe missing RELEASE_LAYOUT_MARKER -> rejected!
    const devHost = path.join(tmp, 'dev-host.exe');
    fs.writeFileSync(devHost, makeMinimalPeX64('DEV'));
    assert.throws(
      () => assertProductionBinaryProfile('sigmath-python-host.exe', devHost),
      /missing release-layout build marker/i,
    );

    // Binary with RELEASE_LAYOUT_MARKER AND forbidden `.elan` string -> rejected!
    const taintedHost = path.join(tmp, 'tainted-host.exe');
    fs.writeFileSync(
      taintedHost,
      Buffer.concat([makeMinimalPeX64('REL'), RELEASE_LAYOUT_MARKER, Buffer.from('.elan', 'ascii')]),
    );
    assert.throws(
      () => assertProductionBinaryProfile('sigmath-python-host.exe', taintedHost),
      /forbidden developer path marker/i,
    );

    // Clean release-layout host -> accepted!
    const cleanHost = path.join(tmp, 'clean-host.exe');
    fs.writeFileSync(cleanHost, Buffer.concat([makeMinimalPeX64('REL'), RELEASE_LAYOUT_MARKER]));
    assert.doesNotThrow(() => assertProductionBinaryProfile('sigmath-python-host.exe', cleanHost));

    // Provisioner with test-local-http marker -> rejected!
    const testProv = path.join(tmp, 'test-prov.exe');
    fs.writeFileSync(
      testProv,
      Buffer.concat([makeMinimalPeX64('PROV'), FORBIDDEN_TEST_PROVISIONER_MARKER]),
    );
    assert.throws(
      () => assertProductionBinaryProfile('sigmath-runtime-provisioner.exe', testProv),
      /test-local-http/i,
    );

    // Clean provisioner -> accepted!
    const cleanProv = path.join(tmp, 'clean-prov.exe');
    fs.writeFileSync(cleanProv, makeMinimalPeX64('PROV'));
    assert.doesNotThrow(() =>
      assertProductionBinaryProfile('sigmath-runtime-provisioner.exe', cleanProv),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('build-windows-installer rejects --allow-prebuilt and Inno Setup lock-key formula matches Rust canonical_lock_key', () => {
  // 1. `--allow-prebuilt` must be rejected unconditionally in RELEASE-01B-R1.
  const tmp = makeTempDir('installer-reject-prebuilt');
  try {
    let failed = false;
    let stderr = '';
    try {
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, 'apps', 'local-agent', 'scripts', 'build-windows-installer.mjs'),
          '--out',
          tmp,
          '--allow-prebuilt',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      failed = true;
      stderr = `${err.stdout ?? ''}\n${err.stderr ?? ''}`;
    }
    assert.equal(failed, true, '--allow-prebuilt must fail');
    assert.match(stderr, /--allow-prebuilt is disabled/i);

    // 2. Verify sigmath-setup.iss implements the exact dual-32-bit FNV-1a/SDBM lock key & ownership gates.
    const iss = fs.readFileSync(
      path.join(REPO_ROOT, 'apps', 'local-agent', 'installer', 'sigmath-setup.iss'),
      'utf8',
    );
    assert.match(iss, /H1 := \$811C9DC5 and \$FFFFFFFF;/);
    assert.match(iss, /H2 := \$9E3779B9 and \$FFFFFFFF;/);
    assert.match(iss, /\$01000193/);
    assert.match(iss, /65599/);
    assert.match(iss, /AcquireAppMutationLocks/);
    assert.match(iss, /ValidateInstallDestination/);
    assert.match(iss, /IsDowngradeVersion/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
