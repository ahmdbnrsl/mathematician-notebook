// Repository verification only. No process, runtime, provisioning or approval API.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const agentRoot = fileURLToPath(new URL('../', import.meta.url));
// Existing approved identities, not newly accepted alternatives. Consumers below
// must continue to contain the same pins; this tool never edits their authority.
const pins = [
  ['lean-spike-manifest.json', 5950, '42590b9cef70fda0ed3951887fd5f0e82a0e575b3f32ff1fdb5aa80fcd6438cc',
    ['src/lean_spike/lifecycle.rs']],
  ['mathlib-import-manifest.json', 9010, 'fa33544bb5fd4415ceecdc493b8ecea1a1c9131a5633876843781fe9206e3df2',
    ['src/lean_spike/lifecycle.rs', 'src/lean_spike/mathlib/proof.rs', 'src/subprocess/approval.rs']],
  ['tests/fixtures/mathlib-proof/Square.lean', 151, 'e427835d13ecaf7c077c49bcb437c140d8159f69ccee4fd5cdf0569452ce9adf',
    ['src/lean_spike/mathlib/proof.rs']],
  ['tests/fixtures/mathlib/Import.lean', 33, '39b6ad78052da6f6d1c03ad54506c91a82596465dde4e4bfecdf51b084d75f36',
    ['src/subprocess/approval.rs']],
];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyTrustedInputs(root = agentRoot) {
  root = fs.realpathSync(root);
  const read = name => {
    const file = path.join(root, name);
    const relative = path.relative(root, fs.realpathSync(file));
    const stat = fs.lstatSync(file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !stat.isFile() || stat.size > 128 * 1024) {
      throw Error(`Unexpected trusted input: ${name}`);
    }
    return fs.readFileSync(file);
  };
  const evidence = [];
  const check = (name, size, hash) => {
    const bytes = read(name);
    if (bytes.length !== size || sha256(bytes) !== hash) throw Error(`Trusted byte identity mismatch: ${name}`);
    evidence.push({path: name, bytes: size, sha256: hash});
    return bytes;
  };
  for (const [name, size, hash, consumers] of pins) {
    check(name, size, hash);
    for (const consumer of consumers) {
      if (!read(consumer).toString('utf8').includes(`"${hash}"`)) {
        throw Error(`Trusted pin reference mismatch: ${consumer}`);
      }
    }
  }
  // Parse only after the complete exact manifest has passed its pinned identity.
  const manifest = JSON.parse(read('lean-spike-manifest.json'));
  for (const fixture of manifest.fixtures) {
    check(`tests/fixtures/lean/${fixture.path}`, fixture.size, fixture.sha256);
  }
  return evidence;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length > 3) throw Error('Usage: node check-trusted-inputs.mjs [local-agent-directory]');
    console.log(JSON.stringify({verified: verifyTrustedInputs(process.argv[2] ?? agentRoot)}, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
