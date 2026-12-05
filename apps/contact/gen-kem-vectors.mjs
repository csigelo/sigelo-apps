// SPDX-License-Identifier: AGPL-3.0-only
// Writes fixtures/kem-vectors.json: known answers for the KEM every contact key uses (X-Wing =
// ML-KEM-768 + X25519, @noble/post-quantum `ml_kem768_x25519`) and for its ML-KEM-768 half
// (FIPS 203). design/pq-kex.md §4, §6 P1. test-kem-vectors.mjs pins noble to this file byte for byte.
//
//   node apps/contact/gen-kem-vectors.mjs [hpke-pq.json]   write the file
//   node apps/contact/gen-kem-vectors.mjs --check [hpke-pq.json]   exit 1 if the committed file differs
//
// Two parts:
//  - `third_party`: the X-Wing (kem_id 0x647a, MLKEM768-X25519) and ML-KEM-768 (kem_id 0x0041)
//    entries of draft-ietf-hpke-pq's test vectors as Go 1.27.1 ships them,
//    $GOROOT/src/crypto/hpke/testdata/hpke-pq.json, refused unless its SHA-256 is HPKE_PQ_SHA256.
//    Nothing is downloaded. Go's own test (crypto/hpke TestVectors) checks the same file. In those
//    vectors skRm is the KEM seed (X-Wing: 32 bytes; ML-KEM: d || z, 64 bytes), ikmE the
//    encapsulation randomness (X-Wing: 64 bytes, ML-KEM coins then the X25519 ephemeral; ML-KEM:
//    the 32-byte m of FIPS 203 Encaps_internal), enc the ciphertext, shared_secret the KEM output.
//  - `derived`: more seeds (00..1f and SHA-512("sigelo-kem-vectors/0 <label>") cuts), computed with
//    noble. The ML-KEM-768 public key and every ML-KEM decapsulation (also of a tampered
//    ciphertext, FIPS 203 implicit rejection) are recomputed here with node:crypto (OpenSSL) and
//    the file is not written unless they agree. The X-Wing values and the derandomized ML-KEM
//    ciphertexts are checked against Go's crypto/hpke and crypto/mlkem by crosscheck/run.sh
//    (section xwing); node:crypto has neither.
// Output: JSON.stringify(out, null, 2) + "\n".
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, decapsulate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'fixtures', 'kem-vectors.json');
export const HPKE_PQ_SHA256 = '963d5c3130d42d150ab0c70379c37b025effe0fa16efc9a15a9b5600a4981c95';
const NOBLE = JSON.parse(readFileSync(join(HERE, 'node_modules', '@noble', 'post-quantum', 'package.json'), 'utf8')).version;

const args = process.argv.slice(2), check = args.includes('--check');
const src = args.find((a) => a !== '--check') ?? join(execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim(), 'src', 'crypto', 'hpke', 'testdata', 'hpke-pq.json');
const raw = readFileSync(src);
const sha = createHash('sha256').update(raw).digest('hex');
if (sha !== HPKE_PQ_SHA256) throw new Error(`${src}: SHA-256 ${sha}, expected ${HPKE_PQ_SHA256} (Go 1.27.1's copy)`);

const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
const cut = (label, n) => createHash('sha512').update(`sigelo-kem-vectors/0 ${label}`).digest().subarray(0, n);
const tamper = (ct) => { const t = Uint8Array.from(ct); t[0] ^= 1; return t; }; // byte 0: inside the ML-KEM ciphertext

const third_party = { xwing: [], ml_kem_768: [] };
for (const v of JSON.parse(raw.toString('utf8'))) {
  const e = { kdf_id: v.kdf_id, aead_id: v.aead_id, seed: v.skRm, pk: v.pkRm, rand: v.ikmE, ct: v.enc, ss: v.shared_secret };
  if (v.kem_id === 0x647a) third_party.xwing.push(e);
  if (v.kem_id === 0x0041) third_party.ml_kem_768.push(e);
}

// node:crypto ML-KEM-768 from a d || z seed: RFC 9935 PKCS#8, seed-only form.
const PKCS8 = Buffer.from('3054020100300b060960864801650304040204428040', 'hex');
const nodePriv = (seed) => createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' });
const nodePub = (seed) => Buffer.from(createPublicKey(nodePriv(seed)).export({ format: 'jwk' }).pub, 'base64url');
const agree = (what, a, b) => { if (hex(a) !== hex(b)) throw new Error(`noble and node:crypto disagree on ${what}`); };

const seeds32 = [['00..1f', Uint8Array.from({ length: 32 }, (_, i) => i)], ...['a', 'b', 'c'].map((l) => [l, cut(`xwing seed ${l}`, 32)])];
const xw = seeds32.map(([label, seed], i) => {
  const rand = i === 0 ? Uint8Array.from({ length: 64 }, (_, k) => 0x20 + k) : cut(`xwing eseed ${label}`, 64);
  const { publicKey, secretKey } = xwing.keygen(seed);
  const { cipherText, sharedSecret } = xwing.encapsulate(publicKey, rand);
  const bad = tamper(cipherText);
  return { label, seed: hex(seed), pk: hex(publicKey), rand: hex(rand), ct: hex(cipherText), ss: hex(sharedSecret), ct_tampered: hex(bad), ss_tampered: hex(xwing.decapsulate(bad, secretKey)) };
});
const seeds64 = [['00..3f', Uint8Array.from({ length: 64 }, (_, i) => i)], ...['a', 'b', 'c'].map((l) => [l, cut(`ml-kem-768 seed ${l}`, 64)])];
const ml = seeds64.map(([label, seed], i) => {
  const m = i === 0 ? Uint8Array.from({ length: 32 }, (_, k) => 0x40 + k) : cut(`ml-kem-768 m ${label}`, 32);
  const { publicKey, secretKey } = ml_kem768.keygen(seed);
  agree(`the public key of ${label}`, publicKey, nodePub(seed));
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey, m);
  agree(`decapsulation of ${label}`, sharedSecret, decapsulate(nodePriv(seed), cipherText));
  const bad = tamper(cipherText), rej = ml_kem768.decapsulate(bad, secretKey);
  agree(`implicit rejection of ${label}`, rej, decapsulate(nodePriv(seed), bad));
  return { label, seed: hex(seed), pk: hex(publicKey), rand: hex(m), ct: hex(cipherText), ss: hex(sharedSecret), ct_tampered: hex(bad), ss_tampered: hex(rej) };
});

const out = {
  v: 'sigelo-kem-vectors/0',
  source: {
    third_party: 'draft-ietf-hpke-pq test vectors, the copy Go 1.27.1 ships as src/crypto/hpke/testdata/hpke-pq.json (the draft revision is not recorded in that file)',
    sha256: HPKE_PQ_SHA256,
    fields: 'seed = skRm (X-Wing 32 B; ML-KEM d || z 64 B), pk = pkRm, rand = ikmE (X-Wing 64 B eseed; ML-KEM 32 B m), ct = enc, ss = shared_secret',
    derived: `@noble/post-quantum ${NOBLE}; ML-KEM pk and every ML-KEM decapsulation equal node:crypto (OpenSSL 3.5, generated on Node 24.18.1); X-Wing and ML-KEM ciphertexts checked against Go crypto/hpke and crypto/mlkem by crosscheck/run.sh (section xwing)`,
  },
  third_party,
  derived: { xwing: xw, ml_kem_768: ml },
};
const text = JSON.stringify(out, null, 2) + '\n';
if (check) {
  if (readFileSync(OUT, 'utf8') !== text) { console.log(`FAIL ${OUT} differs from what gen-kem-vectors.mjs makes`); process.exit(1); }
  console.log('ok   fixtures/kem-vectors.json');
} else { writeFileSync(OUT, text); console.log(`wrote ${OUT}`); }
