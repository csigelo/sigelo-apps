// SPDX-License-Identifier: AGPL-3.0-only
// Regenerates fixtures/vault-v1.json, byte for byte: the parked copy of multi-device M4 (device.mjs "the vault", SGV1).
//   node apps/contact/gen-vault.mjs           write the file
//   node apps/contact/gen-vault.mjs --check   exit 1 if the committed file differs
// Independent of device.mjs on purpose: R_j, the topic, the header and the sealed part are worked out here (node:crypto's
// HKDF, the AEAD of @noble/ciphers), so the fixture checks device.mjs (test-device.mjs) instead of echoing it. K_j, the
// operator and the nonce come from fixed labels. deflate-raw's bytes are zlib's and may change with it: the committed
// `deflated` is kept while it inflates to the body, so the part stays the same bytes on any zlib.
import { createHash, hkdfSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { canonicalize, did, keygen, sign } from 'sigelo';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'vault-v1.json');
const sha = (s) => createHash('sha256').update(s).digest();
const seed = (l) => new Uint8Array(sha(`sigelo-device/1 vault ${l}`));
const idOf = (l) => keygen({ seed: seed(l), recovery: 'sha256:' + sha(`recovery ${l}`).toString('hex'), created: '1970-01-01T00:00:00Z', nonce: seed(`nonce ${l}`).subarray(0, 16) });
const op = idOf('operator'), OP = did(op.genesis), A = did(idOf('device A').genesis), B = did(idOf('device B').genesis), P = did(idOf('contact P').genesis);
const T = 1792000000, J = 1, SEQ = 3;
const K = seed('K_1'), nonce = seed('nonce part 0').subarray(0, 24);

// The list, signed as device.mjs signList signs it: "sigelo\n" ‖ JCS of the body with typ device-list (sigelo's sign).
const devices = [
  { name: 'main', worker: 0, did: A, rank: 'full', added: T - 86400, by: OP, seen: T },
  { name: 'drawer', worker: 1, did: B, rank: 'safe', added: T - 3600, by: OP, role: 'keep', mirror: false, seen: T - 600 },
];
const seat = { holder: A, epoch: 2, iat: T - 7200 };
const listBody = { v: 'sigelo-devices/1', typ: 'device-list', operator: OP, seq: 5, iat: T, devices, seat };
const list = { v: 'sigelo-devices/1', operator: OP, seq: 5, iat: T, devices, seat, sig: sign(op.secret, listBody) };
const records = [{ k: `contact/${P}`, t: T - 60, by: A, val: { name: 'Pat', kind: 'person', tier: 'friend', presence: 'deny', did: P, words: 'apple brave cloud dune', ours: false, kin: null, relay: 'relay.sigelo.ai', paired: true } }];
const body = { v: 'sigelo-device/1', typ: 'vault', operator: OP, j: J, seq: SEQ, iat: T, devices: list, records, snapshot: Buffer.from('SGS1 stands here: the sealed snapshot, base64').toString('base64') };
const jcs = canonicalize(body);

const R = new Uint8Array(hkdfSync('sha256', K, Buffer.from('sigelo-device/1'), Buffer.from('vault key'), 32));
const topic = 'm/' + Buffer.from(hkdfSync('sha256', R, Buffer.alloc(0), Buffer.from('sigelo-device/1 vault topic'), 16)).toString('hex');
const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const pinDeflate = (text, prev) => {
  const p = Buffer.from(prev ?? '', 'hex');
  try { if (inflateRawSync(p).toString('utf8') === text) return p; } catch {}
  return deflateRawSync(Buffer.from(text, 'utf8'), { level: 9 });
};
const deflated = pinDeflate(jcs, old.deflated);
const head = Buffer.concat([Buffer.from('SGV1'), Buffer.from([J]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(SEQ)); return b; })(), Buffer.from([0, 1]), Buffer.from(nonce)]);
const part = Buffer.concat([head, Buffer.from(xchacha20poly1305(R, nonce, head).encrypt(deflated))]);

const out = {
  v: 'sigelo-device/1', note: 'gen-vault.mjs; test-device.mjs checks device.mjs against it',
  vault_i: 2 ** 31 - 1, head_bytes: head.length, part_max: 240 * 1024, parts_max: 32,
  K: Buffer.from(K).toString('hex'), R: Buffer.from(R).toString('hex'), topic, operator: OP, operator_key: op.genesis.key,
  body, jcs_sha256: sha(jcs).toString('hex'), deflated: deflated.toString('hex'), nonce: Buffer.from(nonce).toString('hex'),
  header: head.toString('hex'), parts: [part.toString('hex')],
};
const json = JSON.stringify(out, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== json) { console.error(`${OUT} differs from what gen-vault.mjs makes`); process.exit(1); }
  console.log(`ok ${OUT}`);
} else {
  writeFileSync(OUT, json);
  console.log(`wrote ${OUT}`);
}
