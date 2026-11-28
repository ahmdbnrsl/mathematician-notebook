import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPathHygiene, encodedFlags } from './release-paths.mjs';
import { parseSignature, inspectAuthenticode } from './build-windows-installer.mjs';

const roots = [['C:/Build Machine', '/build/repo']];
test('prefix scan covers mixed separators, case, spaces and unaligned wide text', () => {
  for (const encoding of ['utf8','utf16le']) {
    const path = Buffer.from('c:\\BUILD machine/src/main.rs', encoding);
    for (const pad of [0,1]) assert.throws(() => assertPathHygiene(Buffer.concat([Buffer.alloc(pad),path]),roots));
    assert.doesNotThrow(() => assertPathHygiene(Buffer.from('/build/repo/src/main.rs',encoding),roots));
  }
});
test('encoded flags take precedence and preserve argument boundaries', () => {
  assert.equal(encodedFlags(roots,{RUSTFLAGS:'-C opt-level=2'}).split('\x1f')[0],'-C');
  assert.equal(encodedFlags(roots,{RUSTFLAGS:'ignored',CARGO_ENCODED_RUSTFLAGS:'-Lwith space'}).split('\x1f')[0],'-Lwith space');
});
test('accepts explicit unsigned and synthetic signed metadata', () => {
  for(const value of [{status:'NotSigned',signer:null},{status:'Valid',signer:'Synthetic publisher'}])
    assert.deepEqual(parseSignature(JSON.stringify(value)),value);
});
test('rejects invalid metadata', () => {
  for(const raw of ['', 'null','{}','{"status":"","signer":null}','{"status":"other","signer":null}','{"status":"Valid","signer":null}'])
    assert.throws(()=>parseSignature(raw));
});
test('inspection failure propagates', {skip:process.platform !== 'win32'}, () => {
  assert.throws(()=>inspectAuthenticode('?:/missing.exe'));
});
