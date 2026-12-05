// SPDX-License-Identifier: AGPL-3.0-only
// The KEM under every contact key, pinned: @noble/post-quantum's X-Wing (`ml_kem768_x25519`,
// what envelope.mjs, prekeys.mjs and home-wire.mjs import) and ML-KEM-768 reproduce
// fixtures/kem-vectors.json byte for byte: keygen from the seed, derandomized encapsulation,
// decapsulation, and decapsulation of a tampered ciphertext (FIPS 203 implicit rejection). The
// file's `third_party` part is draft-ietf-hpke-pq's vectors as Go 1.27.1 ships them; how it was
// made and checked: gen-kem-vectors.mjs. Where node:crypto has ML-KEM (Node 24.7+), the ML-KEM
// half is checked against it too. design/pq-kex.md §6 P1.
//   node apps/contact/test-kem-vectors.mjs   → ALL PASS (n)
import * as nodeCrypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const F = JSON.parse(readFileSync(join(HERE, 'fixtures', 'kem-vectors.json'), 'utf8'));
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));

// The version is part of what is pinned: a lockfile drift fails here, not in a fixture diff.
const pkg = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8'));
const installed = JSON.parse(readFileSync(join(HERE, 'node_modules', '@noble', 'post-quantum', 'package.json'), 'utf8')).version;
ok(pkg.dependencies['@noble/post-quantum'] === '0.7.1' && installed === '0.7.1', `@noble/post-quantum pinned exactly to 0.7.1 (package.json ${pkg.dependencies['@noble/post-quantum']}, installed ${installed})`);
ok(F.v === 'sigelo-kem-vectors/0' && F.source.sha256 === '963d5c3130d42d150ab0c70379c37b025effe0fa16efc9a15a9b5600a4981c95', 'fixture names its source and the source\'s SHA-256');
ok(F.third_party.xwing.length === 2 && F.third_party.ml_kem_768.length === 1 && F.derived.xwing.length === 4 && F.derived.ml_kem_768.length === 4, 'fixture holds 2 + 4 X-Wing and 1 + 4 ML-KEM-768 vectors');

const sizes = { xwing: [32, 1216, 64, 1120], ml_kem_768: [64, 1184, 32, 1088] };
for (const [name, kem] of [['xwing', xwing], ['ml_kem_768', ml_kem768]]) {
  for (const [part, list] of [['third_party', F.third_party[name]], ['derived', F.derived[name]]]) {
    list.forEach((v, i) => {
      const id = `${name} ${part}[${i}]${v.label ? ` (${v.label})` : ''}`;
      const [ls, lpk, lr, lct] = sizes[name];
      ok([v.seed, v.pk, v.rand, v.ct, v.ss].map((x) => x.length / 2).join() === [ls, lpk, lr, lct, 32].join(), `${id}: sizes seed ${ls}, pk ${lpk}, rand ${lr}, ct ${lct}, ss 32`);
      const { publicKey, secretKey } = kem.keygen(unhex(v.seed));
      ok(hex(publicKey) === v.pk, `${id}: keygen(seed) = pk`);
      const e = kem.encapsulate(unhex(v.pk), unhex(v.rand));
      ok(hex(e.cipherText) === v.ct, `${id}: encapsulate(pk, rand) = ct`);
      ok(hex(e.sharedSecret) === v.ss, `${id}: encapsulate(pk, rand) = ss`);
      ok(hex(kem.decapsulate(unhex(v.ct), secretKey)) === v.ss, `${id}: decapsulate(ct) = ss`);
      if (v.ct_tampered !== undefined) {
        const t = kem.decapsulate(unhex(v.ct_tampered), secretKey);
        ok(hex(t) === v.ss_tampered && v.ss_tampered !== v.ss, `${id}: a tampered ct decapsulates to the pinned implicit-rejection secret, not ss`);
      }
    });
  }
}

// The same ML-KEM-768 answers from OpenSSL, where Node exposes it (RFC 9935 seed-only PKCS#8).
if (typeof nodeCrypto.decapsulate !== 'function') console.log('SKIP node:crypto ML-KEM-768 (this Node has no crypto.decapsulate)');
else {
  const PKCS8 = Buffer.from('3054020100300b060960864801650304040204428040', 'hex');
  const priv = (seed) => nodeCrypto.createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed, 'hex')]), format: 'der', type: 'pkcs8' });
  for (const v of [...F.third_party.ml_kem_768, ...F.derived.ml_kem_768]) {
    const k = priv(v.seed);
    ok(Buffer.from(nodeCrypto.createPublicKey(k).export({ format: 'jwk' }).pub, 'base64url').toString('hex') === v.pk, `node:crypto ML-KEM-768 ${v.label ?? 'third party'}: pk`);
    ok(nodeCrypto.decapsulate(k, Buffer.from(v.ct, 'hex')).toString('hex') === v.ss, `node:crypto ML-KEM-768 ${v.label ?? 'third party'}: decapsulate(ct) = ss`);
    if (v.ct_tampered !== undefined) ok(nodeCrypto.decapsulate(k, Buffer.from(v.ct_tampered, 'hex')).toString('hex') === v.ss_tampered, `node:crypto ML-KEM-768 ${v.label}: implicit rejection`);
  }
}

if (fails.length) { for (const f of fails) console.log(`FAIL ${f}`); console.log(`FAIL ${fails.length} of ${count}`); process.exit(1); }
console.log(`ALL PASS (${count})`);
