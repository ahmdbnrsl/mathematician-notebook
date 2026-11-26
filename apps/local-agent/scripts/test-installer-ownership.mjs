// Explicit live Windows regression. Uses the installed-product harness's real-account
// admission and marked disposable directory. A failure leaves the directory for inspection.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertCleanUserEnvironment, createIsolatedRunRoot, safeCleanupRunRoot,
} from '../../web/scripts/live-installer-acceptance.mjs';

const [setup, parent] = process.argv.slice(2);
assert(process.platform === 'win32' && path.isAbsolute(setup) && path.isAbsolute(parent));
assertCleanUserEnvironment();
const run = createIsolatedRunRoot(parent);
const app = path.join(run.runRoot, 'App');
const local = path.join(run.runRoot, 'Local');
fs.mkdirSync(app);
fs.mkdirSync(local);
console.log('Disposable installation:', run.runRoot);
function invoke(exe, extra = []) {
  const child = spawnSync(exe, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ...extra], {
    env: { ...process.env, LOCALAPPDATA: local }, windowsHide: true, timeout: 60_000,
  });
  if (child.error) throw child.error;
  assert(Number.isInteger(child.status));
  return child.status;
}
const install = () => invoke(setup, [`/DIR=${app}`]);
const manifest = path.join(app, 'release-manifest.json');
const unknown = path.join(app, 'keep.txt');
fs.writeFileSync(unknown, 'preserve');
for (const fake of ['"Sigmath Notebook" "x86_64-pc-windows-msvc"', '{}', '{"artifacts":[]}']) {
  fs.writeFileSync(manifest, fake);
  assert.notEqual(install(), 0);
  assert.equal(fs.readFileSync(manifest, 'utf8'), fake);
  assert.equal(fs.readFileSync(unknown, 'utf8'), 'preserve');
}
fs.unlinkSync(manifest);
fs.unlinkSync(unknown);
assert.equal(install(), 0);
fs.writeFileSync(unknown, 'preserve');
const inventory = JSON.parse(fs.readFileSync(manifest));
const asset = inventory.artifacts.find(entry => entry.path.startsWith('notebook-web/assets/'));
assert(asset);
for (const rel of ['sigmath-host-manager.exe', asset.path]) {
  const installed = path.join(app, rel);
  const saved = path.join(run.runRoot, 'original');
  fs.renameSync(installed, saved);
  fs.writeFileSync(installed, 'unrelated');
  assert.notEqual(install(), 0);
  assert.equal(fs.readFileSync(installed, 'utf8'), 'unrelated');
  fs.unlinkSync(installed);
  fs.renameSync(saved, installed);
}
const junction = path.join(app, 'notebook-web', 'foreign');
fs.symlinkSync(local, junction, 'junction');
assert.notEqual(install(), 0);
fs.unlinkSync(junction);
const notice = path.join(app, 'THIRD-PARTY-NOTICES.txt');
const original = fs.readFileSync(notice);
fs.writeFileSync(notice, 'damaged');
assert.equal(install(), 0);
assert.deepEqual(fs.readFileSync(notice), original);
assert.equal(invoke(path.join(app, 'unins000.exe')), 0);
assert.equal(fs.readFileSync(unknown, 'utf8'), 'preserve');
assertCleanUserEnvironment();
const cleanup = safeCleanupRunRoot({runRoot: run.runRoot, expectedRunId: run.runId, expectedParentDir: run.parentDir});
assert.equal(cleanup.ok, true, cleanup.error);
console.log('Installer ownership regressions passed.');
