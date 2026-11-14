import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {agentRoot, verifyTrustedInputs} from './check-trusted-inputs.mjs';

function isolated(t) {
  const parent = path.join(agentRoot, 'target');
  fs.mkdirSync(parent, {recursive: true});
  const root = fs.mkdtempSync(path.join(parent, 'trusted-input-test-'));
  // Only selected repository inputs; never copy ignored installations/receipts.
  for (const name of ['lean-spike-manifest.json', 'mathlib-import-manifest.json',
    'src/lean_spike/lifecycle.rs', 'src/lean_spike/mathlib/proof.rs', 'src/subprocess/approval.rs',
    'tests/fixtures/lean', 'tests/fixtures/mathlib', 'tests/fixtures/mathlib-proof']) {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    fs.cpSync(path.join(agentRoot, name), path.join(root, name), {recursive: true});
  }
  t.after(() => {
    // mkdtemp-owned directory; verify absolute containment before recursive delete.
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(parent));
    fs.rmSync(root, {recursive: true});
  });
  return root;
}

test('all fourteen checked-in identities and existing Rust pin references match', () => {
  assert.equal(verifyTrustedInputs().length, 14);
});

test('proof, import and core fixture content tampering is rejected', t => {
  const root = isolated(t);
  for (const name of ['mathlib-proof/Square.lean', 'mathlib/Import.lean', 'lean/Valid.lean']) {
    const file = path.join(root, 'tests/fixtures', name);
    const original = fs.readFileSync(file);
    const changed = Buffer.from(original); changed[0] ^= 1;
    fs.writeFileSync(file, changed);
    assert.throws(() => verifyTrustedInputs(root), /identity mismatch/);
    fs.writeFileSync(file, original);
  }
});

test('untrusted newline variants never become accepted alternatives', t => {
  const root = isolated(t);
  for (const name of ['tests/fixtures/mathlib-proof/Square.lean', 'tests/fixtures/mathlib/Import.lean',
    'tests/fixtures/lean/Valid.lean', 'lean-spike-manifest.json', 'mathlib-import-manifest.json']) {
    const file = path.join(root, name), original = fs.readFileSync(file);
    for (const ending of ['\n', '\r\n']) {
      const changed = Buffer.from(original.toString().replace(/\r?\n/g, ending));
      if (changed.equals(original)) continue;
      fs.writeFileSync(file, changed);
      assert.throws(() => verifyTrustedInputs(root), /identity mismatch/);
    }
    fs.writeFileSync(file, original);
  }
});

test('missing, malformed, substituted and oversized manifests fail closed', t => {
  const root = isolated(t);
  for (const name of ['lean-spike-manifest.json', 'mathlib-import-manifest.json']) {
    const file = path.join(root, name), original = fs.readFileSync(file);
    fs.unlinkSync(file);
    assert.throws(() => verifyTrustedInputs(root), /ENOENT/);
    for (const changed of ['{', '{}', '{"version":1,"fixtures":[]}', Buffer.alloc(128 * 1024 + 1)]) {
      fs.writeFileSync(file, changed);
      assert.throws(() => verifyTrustedInputs(root), /identity mismatch|Unexpected trusted input/);
    }
    fs.writeFileSync(file, original);
  }
});

test('pin-reference drift is rejected without rewriting Rust consumers', t => {
  const root = isolated(t), file = path.join(root, 'src/lean_spike/lifecycle.rs');
  const source = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, source.replace('42590b9cef70fda0ed3951887fd5f0e82a0e575b3f32ff1fdb5aa80fcd6438cc', '0'.repeat(64)));
  assert.throws(() => verifyTrustedInputs(root), /pin reference mismatch/);
});

function checkout(t, autocrlf, withAttributes) {
  const seed = isolated(t), output = isolated(t);
  // Empty separate directory for checkout-index, without deleting any source.
  const destination = path.join(output, 'checkout');
  fs.mkdirSync(destination);
  const empty = path.join(output, 'empty-attributes'); fs.writeFileSync(empty, '');
  if (withAttributes) fs.copyFileSync(path.join(agentRoot, '.gitattributes'), path.join(seed, '.gitattributes'));
  const git = (...args) => execFileSync('git', ['-C', seed,
    '-c', `core.autocrlf=${autocrlf}`, '-c', `core.attributesFile=${empty}`,
    '-c', 'core.safecrlf=false', ...args], {
    env: {...process.env, GIT_ATTR_NOSYSTEM: '1'}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  // No commit/branch/worktree registration, hooks, remote or real repository index.
  git('init', '--quiet', '--template=');
  git('add', '--all');
  if (withAttributes) git('diff', '--cached', '--check', '--', 'lean-spike-manifest.json', 'mathlib-import-manifest.json');
  git('checkout-index', '--all', `--prefix=${destination.replaceAll('\\', '/')}/`);
  return {git, destination};
}

for (const mode of ['true', 'false', 'input']) {
  test(`clean Git index and checkout preserve identities with core.autocrlf=${mode}`, t => {
    const {git, destination} = checkout(t, mode, true);
    const actual = verifyTrustedInputs(destination);
    assert.deepEqual(actual, verifyTrustedInputs());
    for (const file of actual) {
      assert.deepEqual(git('show', `:${file.path}`), fs.readFileSync(path.join(destination, file.path)));
    }
  });
}

test('matrix detects the original missing-attributes conversion defect', t => {
  const {destination} = checkout(t, 'true', false);
  assert.throws(() => verifyTrustedInputs(destination), /identity mismatch/);
});
