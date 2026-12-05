// SPDX-License-Identifier: AGPL-3.0-only
// Regenerates fixtures/sync-v1.json, byte for byte: own-device records on sigelo-device/1 (sync.mjs header).
//   node apps/contact/gen-sync.mjs           write the file
//   node apps/contact/gen-sync.mjs --check   exit 1 if the committed file differs
// Independent of sync.mjs on purpose: the records, the last-writer-wins answers, the sync message and the
// state's bytes are worked out here, so the fixture checks sync.mjs (test-device.mjs) instead of echoing it.
// Three device DIDs from fixed seeds (A and B in the list in that order, C not in it). deflate-raw's bytes are
// zlib's and may change with it: the committed `deflated` is kept while it inflates to the body, so the
// state stays the same bytes on any zlib.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { canonicalize, did, keygen } from 'sigelo';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'sync-v1.json');
const sha = (s) => createHash('sha256').update(s).digest();
const seed = (l) => new Uint8Array(sha(`sigelo-device/1 sync ${l}`));
const didOf = (l) => did(keygen({ seed: seed(l), recovery: 'sha256:' + sha(`recovery ${l}`).toString('hex'), created: '1970-01-01T00:00:00Z', nonce: seed(`nonce ${l}`).subarray(0, 16) }).genesis);
const A = didOf('device A'), B = didOf('device B'), C = didOf('device C'), P = didOf('contact P'), Q = didOf('contact Q');
const order = [A, B];
const T = 1792000000;

const records = [
  { k: `contact/${P}`, t: T, by: A, val: { name: 'Pat', kind: 'person', tier: 'friend', presence: 'deny', did: P, words: 'apple brave cloud dune', ours: false, kin: null, relay: 'relay.sigelo.ai', paired: true } },
  { k: `read/${P}`, t: T + 5, by: B, val: { upto: 42 } },
  { k: `tag/${P}`, t: T + 6, by: A, val: { tags: ['work'] } },
  { k: 'setting/new_tier', t: T + 7, by: A, val: { value: 'quiet' } },
  { k: 'agent/3', t: T + 8, by: A, val: { name: 'scribe', did: Q, n: 0, j: 1, tier: 'own', placed: 'remote' } },
  { k: 'group/g1', t: T + 9, by: B, val: { name: 'Family', kind: 2, members: [P, Q], admins: [P], home: 'relay.sigelo.ai' } },
  { k: `contact/${Q}`, t: T + 10, by: B, del: true, val: null },
];

// Last writer wins, worked out here: higher t; the same t, the device earlier in the list (one not in it
// after all); the same t and device, the higher JCS (code unit order).
const rank = (d) => { const i = order.indexOf(d); return i < 0 ? order.length : i; };
const winner = (a, b) => (a.t !== b.t ? (a.t > b.t ? 'a' : 'b') : rank(a.by) !== rank(b.by) ? (rank(a.by) < rank(b.by) ? 'a' : 'b') : canonicalize(a) > canonicalize(b) ? 'a' : 'b');
const k = 'setting/alerts', v = (x) => ({ value: x });
const pairs = [
  ['the higher t wins', { k, t: T + 1, by: B, val: v('none') }, { k, t: T, by: A, val: v('all') }],
  ['the same t: the device earlier in the list wins', { k, t: T, by: B, val: v('none') }, { k, t: T, by: A, val: v('all') }],
  ['the same t: a listed device wins over one not in the list', { k, t: T, by: C, val: v('none') }, { k, t: T, by: B, val: v('all') }],
  ['the same t and device: the higher JCS wins', { k, t: T, by: A, val: v('all') }, { k, t: T, by: A, val: v('people') }],
  ['a deletion wins like any edit, by t', { k, t: T + 2, by: B, del: true, val: null }, { k, t: T + 1, by: A, val: v('all') }],
  ['a deletion at the same t loses to the earlier device', { k, t: T, by: B, del: true, val: null }, { k, t: T, by: A, val: v('all') }],
];
const merge = pairs.map(([why, a, b]) => ({ why, a, b, winner: winner(a, b) }));

const sync = { v: 'sigelo-device/1', typ: 'sync', seq: 7, ack: 3, records: records.slice(0, 3) };
const syncJcs = canonicalize(sync);
const stateAsk = { v: 'sigelo-device/1', typ: 'state-ask', since: 0 };

const body = { seq: 12, since: 0, records: [...records].sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0)) };
const jcs = canonicalize(body);
const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const pinDeflate = (text, prev) => {
  const p = Buffer.from(prev ?? '', 'hex');
  try { if (inflateRawSync(p).toString('utf8') === text) return p; } catch {}
  return deflateRawSync(Buffer.from(text, 'utf8'), { level: 9 });
};
const deflated = pinDeflate(jcs, old.state?.deflated);
const state = { v: 'sigelo-device/1', typ: 'state', seq: body.seq, since: 0, sha256: sha(deflated).toString('hex'), size: deflated.length, data: deflated.toString('base64') };

const out = {
  v: 'sigelo-device/1', note: 'gen-sync.mjs; test-device.mjs checks sync.mjs against it', now: T + 60,
  caps: { record: 4096, sync: 65536, state_inline: 196608, tombstone_days: 90, skew: 300 },
  devices: { A, B, C }, order, records, merge,
  sync: { message: sync, jcs: syncJcs, bytes: Buffer.byteLength(syncJcs) },
  state_ask: { message: stateAsk, jcs: canonicalize(stateAsk) },
  state: { body, jcs_sha256: sha(jcs).toString('hex'), deflated: deflated.toString('hex'), message: state, jcs: canonicalize(state) },
};
const json = JSON.stringify(out, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== json) { console.error(`${OUT} differs from what gen-sync.mjs makes`); process.exit(1); }
  console.log(`ok ${OUT}`);
} else {
  writeFileSync(OUT, json);
  console.log(`wrote ${OUT}`);
}
