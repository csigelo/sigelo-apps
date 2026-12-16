// SPDX-License-Identifier: AGPL-3.0-only
// Video sales (design/video-sale.md slice 3; settle.mjs, delivery.mjs) with engines in memory (fixtures/deals-world.mjs), no
// relay. Unlock: each buyer gets their own copy sealed under a fresh key, before payment (the default) or after it (their
// pick); the key goes at payment, the buyer's app opens the copy and checks SHA-256 against the agreement; a copy past the
// file lane goes as a transfer. Re-download paid only: Download again re-seals a paid file for 30 days after payment; unpaid,
// later, or asked by the seller: refused.
//   node apps/contact/test-sale.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keygen } from 'sigelo';
import * as V from './delivery.mjs';
import { makeWorld } from './fixtures/deals-world.mjs';

let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let now = Date.parse('2026-12-01T10:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-sale-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
const sha = (b) => createHash('sha256').update(b).digest('hex');

const dir = mkdtempSync(join(tmpdir(), 'sigelo-sale-'));
try {
  const W = makeWorld({ dir, clock: () => now });
  const film = new Uint8Array(300_000).map((_, i) => (i * 13 + 7) & 255), big = new Uint8Array(V.FILE_LANE_MAX + 4096).map((_, i) => (i * 5 + 1) & 255);
  const clip = { sha256: 'c'.repeat(64), size: 1_000_000, type: 'video/mp4' };
  const entries = [
    { id: 'film1', kind: 'offer', cat: 'unspsc:55111500', title: 'Course, 2 h', gross: '2900', vat_rate: 19, unit: 'piece', settle: ['prepay'], media: clip, format: 'video', digital: { sha256: sha(film), size: film.length, type: 'video/mp4', name: 'course.mp4', preview_sha256: clip.sha256 } },
    { id: 'film2', kind: 'offer', cat: 'unspsc:55111500', title: 'Course, long', gross: '4900', vat_rate: 19, unit: 'piece', settle: ['prepay'], format: 'video', digital: { sha256: sha(big), size: big.length, type: 'video/mp4', name: 'long.mp4' } }];
  const seller = agent('sam'), b1 = agent('bea'), b2 = agent('bo');
  const S = W.add(seller, { entries, assets: new Map([[sha(film), film], [sha(big), big]]) }), B1 = W.add(b1), B2 = W.add(b2);
  const recOf = (id) => Object.values(S.D.read().invoices).filter((r) => r.order === id).at(-1);
  const buy = async (B, who, entry = 'film1', ahead = true) => { const o = await B.D.order({ to: seller.did, lines: [{ entry, qty: 1 }], settle: 'prepay', draft: false, ahead }); await W.pump(); await B.D.sign(o.id); await W.pump(); return o.id; };
  const pay = async (id) => { await S.D.paid(recOf(id).invoice.id, { method: 'transfer', ref: `SEPA ${id}` }); await W.pump(); };
  const fileAt = (B, h) => B.D.read().files?.[h];

  // ---- unlock: a locked copy before payment, its own per buyer; the key at payment opens it
  const o1 = await buy(B1, b1), o2 = await buy(B2, b2);
  const v1 = B1.D.view(o1), v2 = B2.D.view(o2), sealed1 = v1.copy?.sealed_sha256, sealed2 = v2.copy?.sealed_sha256;
  ok(v1.state === 'invoiced' && sealed1 && fileAt(B1, sealed1) && !v1.delivered && v1.release === null, 'unlock: before payment the buyer holds a locked copy (sent ahead, said on the card), nothing open', JSON.stringify(v1.copy));
  ok(sealed1 !== sealed2 && sealed1 !== sha(film) && sha(readFileSync(fileAt(B1, sealed1).path)) === sealed1 && sha(readFileSync(fileAt(B1, sealed1).path)) !== sha(film), 'unlock: each buyer their own copy (another key, other bytes), never the plain file before payment');
  ok(!JSON.stringify(B1.D.read()).includes(S.D.read().deals[o1].release.key), 'unlock: the key stays at the seller until paid');
  await pay(o1);
  const u1 = B1.D.view(o1);
  ok(u1.state === 'done' && u1.delivered?.sha256 === sha(film) && existsSync(u1.delivered.path) && sha(readFileSync(u1.delivered.path)) === sha(film) && S.D.view(o1).state === 'done',
    'unlock: Mark paid sends the key; the buyer opens the copy, SHA-256 as the agreement, done at both sides', JSON.stringify([u1.state, u1.delivered]));
  ok(B2.D.view(o2).state === 'invoiced' && !B2.D.view(o2).delivered, 'unlock: another buyer\'s copy stays locked until they pay');
  ok(u1.release?.key === undefined && u1.again === null, 'the buyer\'s view never shows a key');
  // After payment, as picked: nothing ahead; at payment its own sealed copy and the key.
  const o3 = await buy(B2, b2, 'film1', false);
  ok(!B2.D.view(o3).copy && Object.keys(B2.D.read().files ?? {}).length === 1, 'unlock: "after payment" picked: nothing sent before');
  await pay(o3);
  ok(B2.D.view(o3).state === 'done' && sha(readFileSync(B2.D.view(o3).delivered.path)) === sha(film), 'unlock: paid, its own sealed copy and the key together; opened, matches');
  // Past the file lane: the copy goes as a transfer.
  const o4 = await buy(B1, b1, 'film2');
  ok(B1.D.view(o4).copy?.size > V.FILE_LANE_MAX, 'unlock: a copy over 8 MiB goes ahead as a transfer');
  await pay(o4);
  ok(B1.D.view(o4).state === 'done' && sha(readFileSync(B1.D.view(o4).delivered.path)) === sha(big), 'unlock: the big copy opened at payment, matches');

  // ---- re-download paid only
  ok(await failure(() => B2.D.again(o2)) === 'market_state', 're-download paid only: an unpaid order cannot ask');
  const n2 = Object.keys(B2.D.read().files ?? {}).length;
  await S.D.take({ from: b2.did, name: 'bo', label: 'sigelo-order/0', content: { typ: 'again', id: o2 } }); await W.pump();
  ok(Object.keys(B2.D.read().files ?? {}).length === n2 && B2.D.view(o2).again?.refused === 'not paid', 're-download paid only: asked anyway, the seller sends nothing and says why', JSON.stringify(B2.D.view(o2).again));
  ok(await failure(() => S.D.again(o1)) === 'market_state', 're-download: the seller does not ask');
  now += 10 * DAY;
  await B1.D.again(o1); await W.pump();
  const g = B1.D.view(o1).again, reseal = S.D.read().deals[o1].agains?.[0]?.sealed_sha256;
  ok(g?.done && reseal && reseal !== sealed1 && sha(readFileSync(g.path)) === sha(film), 're-download: 10 days after payment, a new sealed copy (a new key) opened and matching', JSON.stringify(g));
  await B1.D.again(o1); await W.pump();
  ok(S.D.read().deals[o1].agains.length === 2, 're-download: again, as often as asked within the 30 days');
  now += 21 * DAY;
  ok(await failure(() => B1.D.again(o1)) === 'market_state', 're-download paid only: more than 30 days after payment, refused here');
  await S.D.take({ from: b1.did, name: 'bea', label: 'sigelo-order/0', content: { typ: 'again', id: o1 } }); await W.pump();
  ok(S.D.read().deals[o1].agains.length === 2 && /30 days/.test(B1.D.view(o1).again?.refused ?? ''), 're-download paid only: and at the seller', JSON.stringify(B1.D.view(o1).again));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
