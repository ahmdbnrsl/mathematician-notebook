#!/usr/bin/env node
/**
 * RELEASE-01A — Reproducible Windows x64 Release Staging Script for Sigmath Notebook.
 *
 * Produces a clean, relocatable `Sigmath/` directory strictly outside the repository:
 *   Sigmath/
 *     sigmath-host-manager.exe
 *     notebook-local-agent.exe
 *     sigmath-python-host.exe
 *     notebook-web/
 *       manifest.json
 *       index.html
 *       assets/
 *       brand/
 *       fonts/
 *     release-manifest.json
 *
 * Security & safety invariants:
 * - Refuses output paths inside the repository checkout.
 * - Refuses symlinks, junctions, and Windows reparse points on inputs and targets.
 * - Refuses to overwrite unknown non-empty target directories.
 * - Reuses `apps/local-agent/scripts/package-notebook.mjs` and independently verifies
 *   every packaged web asset by byte length, SHA-256, and exact inventory.
 * - Verifies Windows x64 PE headers on all three staged executables.
 * - Never embeds developer secrets, user notebooks, or N01 artifacts.
 *
 * Usage:
 *   node apps/local-agent/scripts/stage-windows-release.mjs --out "D:\Path\To\Stage Root"
 *   node apps/local-agent/scripts/stage-windows-release.mjs --out "D:\Path\To\Stage Root" --skip-build
 *   node apps/local-agent/scripts/stage-windows-release.mjs --out "D:\Path\To\Stage Root" --stage-runtimes-into "D:\Path\To\Disposable LocalAppData"
 */

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AGENT_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(AGENT_DIR, '..', '..');

function fail(message) {
  throw new Error(message);
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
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

function verifyPeX64(filePath) {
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

function assertNotReparsePoint(targetPath) {
  if (!fs.existsSync(targetPath)) return;
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    fail(`Refusing symlink/reparse point: ${targetPath}`);
  }
  // Double-check Windows reparse points (junctions) via realpath mismatch on resolved parent/entry.
  const parent = path.dirname(targetPath);
  if (parent !== targetPath && fs.existsSync(parent)) {
    const realParent = fs.realpathSync(parent);
    const realTarget = fs.realpathSync(targetPath);
    if (path.dirname(realTarget).toLowerCase() !== realParent.toLowerCase()) {
      fail(`Refusing junction/reparse point: ${targetPath}`);
    }
  }
}

function assertCleanPathChain(targetPath) {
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

function isInsideDir(candidate, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertOutsideRepo(targetPath, label) {
  const resolved = path.resolve(targetPath);
  if (isInsideDir(resolved, REPO_ROOT)) {
    fail(`${label} must be strictly outside the repository checkout: ${resolved}`);
  }
}

function parseArgs(argv) {
  const options = {
    out: null,
    skipBuild: false,
    forceReplace: false,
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
      ...(opts.extraEnv ?? {}),
    },
  });
}

function buildReleaseArtifacts() {
  const webDir = path.join(REPO_ROOT, 'apps', 'web');
  runCommand(process.execPath, [path.join(webDir, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'], {
    cwd: webDir,
  });
  runCommand(process.execPath, [path.join(webDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd: webDir,
  });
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
  runCommand('cargo', [
    'build',
    '--manifest-path',
    'apps/local-agent/execution-host/Cargo.toml',
    '--locked',
    '--offline',
    '--release',
    '--features',
    'execution-transport',
    '--target-dir',
    'apps/local-agent/target/transport',
  ]);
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
        if (!child.isFile()) fail(`Unexpected nested entry in notebook-web: ${entry.name}/${child.name}`);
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

function stageVerifiedRuntimes(localAppDataDir) {
  assertOutsideRepo(localAppDataDir, '--stage-runtimes-into');
  assertCleanPathChain(localAppDataDir);
  fs.mkdirSync(localAppDataDir, { recursive: true });
  assertCleanPathChain(localAppDataDir);

  const pythonManifest = JSON.parse(
    fs.readFileSync(path.join(AGENT_DIR, 'python-spike-manifest.json'), 'utf8'),
  );
  const leanManifest = JSON.parse(
    fs.readFileSync(path.join(AGENT_DIR, 'lean-spike-manifest.json'), 'utf8'),
  );

  // 1. Verify and stage pinned CPython 3.13.18+20261026
  const srcPython = path.join(AGENT_DIR, 'target', 'python-managed', pythonManifest.key);
  if (!fs.existsSync(srcPython)) {
    fail(`Developer pinned Python missing at ${srcPython}`);
  }
  const destPythonParent = path.join(localAppDataDir, 'Sigmath', 'runtimes', 'python');
  const destPython = path.join(destPythonParent, pythonManifest.key);
  fs.mkdirSync(destPythonParent, { recursive: true });
  assertCleanPathChain(destPythonParent);
  if (fs.existsSync(destPython)) {
    assertNotReparsePoint(destPython);
    fs.rmSync(destPython, { recursive: true, force: true });
  }
  copyTreeNoSymlinks(srcPython, destPython);
  const buildText = fs.readFileSync(path.join(destPython, 'BUILD'), 'utf8').trim();
  if (buildText !== pythonManifest.build) {
    fail(`Staged Python BUILD mismatch: ${buildText}`);
  }
  for (const [rel, expectedHash] of Object.entries(pythonManifest.installed_files)) {
    const file = path.join(destPython, rel);
    const actualHash = sha256File(file);
    if (actualHash !== expectedHash) {
      fail(`Staged Python hash mismatch for ${rel}`);
    }
  }
  verifyPeX64(path.join(destPython, 'python.exe'));

  // 2. Verify and stage pinned Lean 4.35.0
  const userProfile = process.env.USERPROFILE;
  if (!userProfile) fail('USERPROFILE missing for Lean staging');
  const leanDirName = 'leanprover--lean4---v4.35.0';
  const srcLean = path.join(userProfile, '.elan', 'toolchains', leanDirName);
  if (!fs.existsSync(srcLean)) {
    fail(`Developer pinned Lean 4.35.0 missing at ${srcLean}`);
  }
  const destLeanParent = path.join(localAppDataDir, 'Sigmath', 'runtimes', 'lean');
  const destLean = path.join(destLeanParent, leanDirName);
  fs.mkdirSync(destLeanParent, { recursive: true });
  assertCleanPathChain(destLeanParent);
  if (fs.existsSync(destLean)) {
    assertNotReparsePoint(destLean);
    fs.rmSync(destLean, { recursive: true, force: true });
  }
  copyTreeNoSymlinks(srcLean, destLean);
  for (const item of leanManifest.runtime_files) {
    const file = path.join(destLean, item.path);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== item.size) {
      fail(`Staged Lean file size/type mismatch for ${item.path}`);
    }
    const actualHash = sha256File(file);
    if (actualHash !== item.sha256) {
      fail(`Staged Lean hash mismatch for ${item.path}`);
    }
  }
  verifyPeX64(path.join(destLean, 'bin', 'lean.exe'));

  console.log(
    `Staged verified runtimes into ${path.join(localAppDataDir, 'Sigmath', 'runtimes')}: ` +
      `CPython ${pythonManifest.version}+${pythonManifest.build}, Lean ${leanManifest.toolchain} (${leanManifest.runtime_files.length} files verified).`,
  );
}

function main() {
  if (process.platform !== 'win32') {
    fail('RELEASE-01A Windows staging script requires Windows x64.');
  }
  const options = parseArgs(process.argv.slice(2));
  assertOutsideRepo(options.out, '--out');
  assertCleanPathChain(options.out);

  if (!options.skipBuild) {
    buildReleaseArtifacts();
  }

  fs.mkdirSync(options.out, { recursive: true });
  assertCleanPathChain(options.out);

  const destination = path.join(options.out, 'Sigmath');
  if (fs.existsSync(destination)) {
    assertNotReparsePoint(destination);
    const entries = fs.readdirSync(destination);
    if (entries.length > 0) {
      const priorManifest = path.join(destination, 'release-manifest.json');
      if (!options.forceReplace || !fs.existsSync(priorManifest)) {
        fail(
          `Refusing to overwrite non-empty target directory: ${destination}. ` +
            'Use an empty directory or pass --force-replace on an existing Sigmath release directory.',
        );
      }
    }
  }

  const executables = [
    {
      name: 'sigmath-host-manager.exe',
      src: path.join(AGENT_DIR, 'target', 'release', 'sigmath-host-manager.exe'),
    },
    {
      name: 'notebook-local-agent.exe',
      src: path.join(AGENT_DIR, 'target', 'release', 'notebook-local-agent.exe'),
    },
    {
      name: 'sigmath-python-host.exe',
      src: path.join(AGENT_DIR, 'target', 'transport', 'release', 'sigmath-python-host.exe'),
    },
  ];
  for (const exe of executables) {
    if (!fs.existsSync(exe.src)) {
      fail(`Missing built executable: ${exe.src}`);
    }
    assertNotReparsePoint(exe.src);
    verifyPeX64(exe.src);
  }

  const srcWebDir = path.join(AGENT_DIR, 'target', 'release', 'notebook-web');
  if (!fs.existsSync(srcWebDir)) {
    fail(`Missing packaged notebook-web bundle: ${srcWebDir}`);
  }

  const stageDir = path.join(options.out, `Sigmath-stage-${randomBytes(6).toString('hex')}`);
  fs.mkdirSync(stageDir);

  try {
    const artifacts = [];
    for (const exe of executables) {
      const dest = path.join(stageDir, exe.name);
      fs.copyFileSync(exe.src, dest);
      verifyPeX64(dest);
      const stat = fs.lstatSync(dest);
      artifacts.push({
        path: exe.name,
        bytes: stat.size,
        sha256: sha256File(dest),
      });
    }

    const webEntries = verifyAndCopyNotebookWeb(srcWebDir, path.join(stageDir, 'notebook-web'));
    artifacts.push(...webEntries);
    artifacts.sort((a, b) => a.path.localeCompare(b.path));

    // Confirm zero N01 / forbidden artifacts leaked into stageDir
    for (const item of artifacts) {
      if (/spike-|n01|mathlib/i.test(item.path)) {
        fail(`Forbidden artifact detected in release layout: ${item.path}`);
      }
    }

    const pythonManifest = JSON.parse(
      fs.readFileSync(path.join(AGENT_DIR, 'python-spike-manifest.json'), 'utf8'),
    );
    const leanManifest = JSON.parse(
      fs.readFileSync(path.join(AGENT_DIR, 'lean-spike-manifest.json'), 'utf8'),
    );
    const gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    const gitDirty =
      execFileSync('git', ['status', '--porcelain'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      }).trim().length > 0;

    const releaseManifest = {
      version: 1,
      product: 'Sigmath Notebook',
      milestone: 'RELEASE-01A',
      target: 'x86_64-pc-windows-msvc',
      git_commit: gitCommit,
      git_dirty: gitDirty,
      built_at: new Date().toISOString(),
      runtime_pins: {
        python: {
          key: pythonManifest.key,
          version: pythonManifest.version,
          build: pythonManifest.build,
          archive_sha256: pythonManifest.sha256,
          release_path: `%LOCALAPPDATA%\\Sigmath\\runtimes\\python\\${pythonManifest.key}`,
        },
        lean: {
          toolchain: leanManifest.toolchain,
          commit: leanManifest.commit,
          target: leanManifest.target,
          release_path: '%LOCALAPPDATA%\\Sigmath\\runtimes\\lean\\leanprover--lean4---v4.35.0',
        },
        work_path: '%LOCALAPPDATA%\\Sigmath\\work',
      },
      artifacts,
    };

    fs.writeFileSync(
      path.join(stageDir, 'release-manifest.json'),
      `${JSON.stringify(releaseManifest, null, 2)}\n`,
    );

    if (fs.existsSync(destination)) {
      fs.rmSync(destination, { recursive: true, force: true });
    }
    fs.renameSync(stageDir, destination);

    const manifestBytes = fs.readFileSync(path.join(destination, 'release-manifest.json'));
    console.log(
      JSON.stringify(
        {
          staged_dir: destination,
          artifact_count: artifacts.length,
          executables: artifacts.filter((a) => a.path.endsWith('.exe')),
          notebook_web_manifest: artifacts.find((a) => a.path === 'notebook-web/manifest.json'),
          release_manifest_sha256: sha256Buffer(manifestBytes),
        },
        null,
        2,
      ),
    );
  } finally {
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  if (options.stageRuntimesInto) {
    stageVerifiedRuntimes(options.stageRuntimesInto);
  }
}

main();
