import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

export function releaseRoots(repo, env = process.env) {
  const home = os.homedir();
  return [
    [home, '/build/home'],
    [env.CARGO_HOME || path.join(home, '.cargo'), '/build/cargo'],
    [env.RUSTUP_HOME || path.join(home, '.rustup'), '/build/rustup'],
    [repo, '/build/sigmath'],
    [path.join(repo, 'apps/local-agent/target'), '/build/generated'],
    [env.TEMP || os.tmpdir(), '/build/temp'],
  ].map(([root, replacement]) => [path.resolve(root), replacement]);
}

export function encodedFlags(roots, env = process.env) {
  const flags = env.CARGO_ENCODED_RUSTFLAGS !== undefined
    ? (env.CARGO_ENCODED_RUSTFLAGS ? env.CARGO_ENCODED_RUSTFLAGS.split('\x1f') : [])
    : (env.RUSTFLAGS || '').split(/ +/).filter(Boolean);
  for (const [root, replacement] of [...roots].sort((a,b) => a[0].length-b[0].length)) {
    for (const variant of new Set([root, root.toLowerCase(), root.replaceAll('\\','/'), fs.existsSync(root) ? fs.realpathSync.native(root) : root])) {
      flags.push('--remap-path-prefix=' + variant + '=' + replacement);
    }
  }
  return flags.join('\x1f');
}

export function assertPathHygiene(bytes, roots) {
  const prefixes = roots.map(([root]) => root.replaceAll('\\','/').toLowerCase());
  for (const [encoding, offset] of [['utf8',0],['utf16le',0],['utf16le',1]]) {
    const text = bytes.subarray(offset).toString(encoding).replaceAll('\\','/').toLowerCase();
    if (prefixes.some(prefix => text.includes(prefix))) throw new Error('Embedded build-machine path (' + encoding + ')');
  }
}
