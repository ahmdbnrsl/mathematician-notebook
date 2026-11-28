#!/usr/bin/env node
/**
 * RELEASE-01B — Repeatable Windows x64 Installer Build & Manifest Script.
 *
 * Always performs a fresh release build (including `--features execution-transport,release-layout`
 * for `sigmath-python-host.exe` and non-test release profile for `sigmath-runtime-provisioner.exe`)
 * unless `--allow-prebuilt` is explicitly supplied AND every staged binary still passes
 * `assertProductionBinaryProfile()` (blocking stale developer-profile or test-http binaries).
 *
 * Compiles `apps/local-agent/installer/sigmath-setup.iss` with pinned Inno Setup 6.7.3 (`ISCC.exe`)
 * strictly outside the repository checkout, computes SHA-256 identities, inspects Authenticode
 * signature status honestly (labeling unsigned builds as `unsigned-prototype`), and emits
 * `installer-release-manifest.json`.
 *
 * Usage:
 *   node apps/local-agent/scripts/build-windows-installer.mjs --out "B:\Sigmath Installer Output"
 *   node apps/local-agent/scripts/build-windows-installer.mjs --out "B:\Sigmath Installer Output" --iscc "B:\sigmath-tools\InnoSetup-6.7.3\ISCC.exe"
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_DIR,
  REPO_ROOT,
  assertCleanPathChain,
  assertOutsideRepo,
  assertProductionBinaryProfile,
  buildReleaseArtifacts,
  sha256File,
  stageAppBundle,
  verifyPeX64,
} from './stage-windows-release.mjs';

const __filename = fileURLToPath(import.meta.url);
const EXPECTED_INNO_VERSION = '6.7.3';
const EXPECTED_INNO_SHA256 = '9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732';

function fail(msg) {
  throw new Error(msg);
}

function parseArgs(argv) {
  const opts = {
    out: null,
    iscc: process.env.SIGMATH_ISCC_PATH ?? null,
    forceReplace: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      opts.out = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--iscc' && argv[i + 1]) {
      opts.iscc = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--force-replace') {
      opts.forceReplace = true;
    } else if (arg === '--allow-prebuilt') {
      fail(
        '--allow-prebuilt is disabled in RELEASE-01B-R1: final installer builds require a fresh release build so binary commit provenance and build-bound sibling hashes match current source.',
      );
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  if (!opts.out) {
    fail('Missing required --out <directory outside repository>.');
  }
  return opts;
}

function resolvePinnedIscc(explicitPath) {
  const candidates = [
    explicitPath,
    'B:\\sigmath-tools\\InnoSetup-6.7.3\\ISCC.exe',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe')
      : null,
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
  ].filter(Boolean);

  for (const cand of candidates) {
    if (!fs.existsSync(cand)) continue;
    let version = '';
    const unins = path.join(path.dirname(cand), 'unins000.exe');
    if (fs.existsSync(unins)) {
      version = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `(Get-Item -LiteralPath '${unins.replace(/'/g, "''")}').VersionInfo.ProductVersion`,
        ],
        { encoding: 'utf8' },
      ).trim();
    }
    if (!version.startsWith(EXPECTED_INNO_VERSION)) {
      // Fallback: inspect ISCC.exe compiler banner on empty stdin.
      try {
        execFileSync(cand, ['-'], { input: '', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (err) {
        const out = `${err.stdout ?? ''}\n${err.stderr ?? ''}`;
        const m = out.match(/Inno Setup (\d+\.\d+\.\d+)/);
        if (m) version = m[1];
      }
    }
    if (!version.startsWith(EXPECTED_INNO_VERSION)) {
      fail(
        `Found ISCC.exe at ${cand} with version '${version || 'unknown'}', expected pinned Inno Setup ${EXPECTED_INNO_VERSION}.`,
      );
    }
    return { path: cand, version };
  }
  fail(
    `Pinned Inno Setup ${EXPECTED_INNO_VERSION} (ISCC.exe) not found. Install innosetup-${EXPECTED_INNO_VERSION}.exe ` +
      `(SHA-256 ${EXPECTED_INNO_SHA256}) per-user or pass --iscc <path>.`,
  );
}

export function parseSignature(raw) {
  const value = JSON.parse(raw);
  const statuses = ['Valid','NotSigned','HashMismatch','NotTrusted','UnknownError','NotSupportedFileFormat','Incompatible'];
  if (!value || !statuses.includes(value.status) ||
      !(value.signer === null || (typeof value.signer === 'string' && value.signer.trim())) ||
      (value.status === 'Valid' && !value.signer)) throw new Error('Invalid Authenticode metadata');
  return value;
}

export function inspectAuthenticode(exePath) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$env:PSModulePath = Join-Path $PSHOME 'Modules'",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:SIGMATH_INSPECT_FILE',
    '@{ status = [string]$sig.Status; signer = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { $null } } | ConvertTo-Json -Compress',
  ].join('\n');
  return parseSignature(execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8', env: { ...process.env, SIGMATH_INSPECT_FILE: exePath },
  }));
}

function main() {
  if (process.platform !== 'win32') {
    fail('Sigmath Windows installer build requires Windows x64.');
  }
  const opts = parseArgs(process.argv.slice(2));
  assertOutsideRepo(opts.out, '--out');
  assertCleanPathChain(opts.out);
  const iscc = resolvePinnedIscc(opts.iscc);

  // Fresh release build is unconditionally mandatory for installer builds to ensure
  // binary provenance, commit identity, and build-bound sibling payload hashes match HEAD.
  buildReleaseArtifacts();

  const executables = [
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
  ];
  for (const exe of executables) {
    assertProductionBinaryProfile(exe.name, exe.src);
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
  const gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).trim();
  const gitDirty =
    execFileSync('git', ['status', '--porcelain'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim().length > 0;

  const stageParent = path.join(opts.out, 'staged');
  const stageSummary = stageAppBundle({
    outDir: stageParent,
    executables,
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
    forceReplace: opts.forceReplace,
    enforceReleaseProfile: true,
  });

  // Verify the staged bundle using the freshly compiled provisioner's build-bound sibling inventory
  // BEFORE compiling Sigmath-Setup.exe!
  const stagedProvExe = path.join(stageSummary.staged_dir, 'sigmath-runtime-provisioner.exe');
  const bundleVerifyRaw = execFileSync(
    stagedProvExe,
    ['--verify-app-bundle', stageSummary.staged_dir, '--json'],
    { encoding: 'utf8' },
  );
  const bundleVerify = JSON.parse(bundleVerifyRaw);
  if (!bundleVerify.ok || !bundleVerify.build_bound_siblings_verified) {
    fail(
      `Staged bundle failed build-bound sibling verification before ISCC compile: ${bundleVerifyRaw}`,
    );
  }

  const installerOutDir = path.join(opts.out, 'installer');
  fs.mkdirSync(installerOutDir, { recursive: true });
  // Only names from the independently verified, complete staged inventory enter Pascal code.
  const manifestPathInBundle = path.join(stageSummary.staged_dir, 'release-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPathInBundle, 'utf8'));
  const names = ['release-manifest.json', ...manifest.artifacts.map(({path: name}) => name)];
  if (names.some(name => !/^[A-Za-z0-9_.@/-]+$/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..'))) {
    fail('Unsupported path in installer inventory');
  }
  const inventoryInclude = path.join(installerOutDir, 'owned-paths.iss');
  fs.writeFileSync(inventoryInclude, names.map(name =>
    `Names.Add('${name.replaceAll('/', '\\')}');`).join('\r\n'));
  const manifestHash = sha256File(manifestPathInBundle);
  const issPath = path.join(AGENT_DIR, 'installer', 'sigmath-setup.iss');
  console.log(`> "${iscc.path}" /Q "/DStagedDir=${stageSummary.staged_dir}" "/O${installerOutDir}" "${issPath}"`);
  execFileSync(
    iscc.path,
    ['/Q', `/DInventoryInclude=${inventoryInclude}`, `/DManifestHash=${manifestHash}`, `/DStagedDir=${stageSummary.staged_dir}`, `/O${installerOutDir}`, issPath],
    { stdio: 'inherit' },
  );

  const setupExe = path.join(installerOutDir, 'Sigmath-Setup.exe');
  if (!fs.existsSync(setupExe)) {
    fail(`Expected installer output missing: ${setupExe}`);
  }
  const setupStat = fs.lstatSync(setupExe);
  const setupSha256 = sha256File(setupExe);
  const authenticode = inspectAuthenticode(setupExe);
  const signed = authenticode.status === 'Valid';

  // Confirm every staged executable is valid x64 PE (Setup itself is Inno Setup's x86/x64-compatible stub).
  for (const exe of executables) {
    verifyPeX64(path.join(stageSummary.staged_dir, exe.name));
  }

  const installerManifest = {
    version: 1,
    product: 'Sigmath Notebook',
    product_version: '0.1.0-preview.1',
    milestone: 'RELEASE-01B-R2',
    target: 'x86_64-pc-windows-msvc',
    git_commit: gitCommit,
    git_dirty: gitDirty,
    built_at: new Date().toISOString(),
    reproducibility_note:
      'Repeatable build instructions with pinned compiler and dependencies; NOT claimed bit-for-bit reproducible (timestamps and Inno Setup compression metadata vary per build).',
    build_bound_integrity: {
      verified_artifacts: bundleVerify.verified_artifacts,
      build_bound_siblings_verified: bundleVerify.build_bound_siblings_verified,
      embedded_git_commit: bundleVerify.embedded_git_commit,
      verification_scope: bundleVerify.verification_scope,
    },
    compiler: {
      name: 'Inno Setup',
      version: iscc.version,
      pinned_installer_sha256: EXPECTED_INNO_SHA256,
      license: 'Inno Setup License',
    },
    installer: {
      filename: 'Sigmath-Setup.exe',
      bytes: setupStat.size,
      sha256: setupSha256,
      signing_status: signed ? 'authenticode-signed' : 'unsigned-prototype',
      authenticode_status: authenticode.status,
      authenticode_signer: authenticode.signer,
      install_scope: 'per-user (PrivilegesRequired=lowest)',
      default_app_root: '%LOCALAPPDATA%\\Programs\\Sigmath',
      runtime_root: '%LOCALAPPDATA%\\Sigmath\\runtimes',
      work_root: '%LOCALAPPDATA%\\Sigmath\\work',
    },
    packaged_bundle: {
      artifact_count: stageSummary.artifact_count,
      release_manifest_sha256: stageSummary.release_manifest_sha256,
      executables: stageSummary.executables,
      notebook_web_manifest: stageSummary.notebook_web_manifest,
    },
    runtime_pins: {
      python: {
        id: provisioningManifest.python.id,
        version: provisioningManifest.python.version,
        build: provisioningManifest.python.build_or_commit,
        archive_url: provisioningManifest.python.archive_url,
        archive_bytes: provisioningManifest.python.archive_bytes,
        archive_sha256: provisioningManifest.python.archive_sha256,
      },
      lean: {
        id: provisioningManifest.lean.id,
        version: provisioningManifest.lean.version,
        commit: provisioningManifest.lean.build_or_commit,
        target: provisioningManifest.lean.target,
        archive_url: provisioningManifest.lean.archive_url,
        archive_bytes: provisioningManifest.lean.archive_bytes,
        archive_sha256: provisioningManifest.lean.archive_sha256,
      },
    },
  };

  const manifestPath = path.join(installerOutDir, 'installer-release-manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(installerManifest, null, 2)}\n`);
  console.log(JSON.stringify(installerManifest, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
