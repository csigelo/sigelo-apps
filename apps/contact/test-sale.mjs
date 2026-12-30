// SPDX-License-Identifier: AGPL-3.0-only
// Video sales (design/video-sale.md slice 3; settle.mjs, delivery.mjs) with engines in memory (fixtures/deals-world.mjs), no
// relay. Unlock: each buyer gets their own copy sealed under a fresh key, before payment (the default) or after it (their
// pick); the key goes at payment, the buyer's app opens the copy and checks SHA-256 against the agreement; a copy past the
// file lane goes as a transfer. Re-download paid only: Download again re-seals a paid file for 30 days after payment; unpaid,
// later, or asked by the seller: refused. A live stream's seats: held by a paid order or an unpaid one younger than
// SEAT_HOLD_S; an older unpaid order holds none (its card says so); one open unpaid order a buyer a listing.
//   node apps/contact/test-sale.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keygen } from 'sigelo';
import * as V from './delivery.mjs';
import * as S_ from './settle.mjs';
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
  ok(S.D.read().deals[o1].agains.length === 2, 're-download: again within the 30 days');
  await B1.D.again(o1); await W.pump(); await B1.D.again(o1); await W.pump();
  ok(S.D.read().deals[o1].agains.length === 3 && /at most 3 a day/.test(B1.D.view(o1).again?.refused ?? ''), 're-download: at most 3 a day (the 4th refused by the seller)', JSON.stringify(B1.D.view(o1).again));
  now += DAY + 1;
  await B1.D.again(o1); await W.pump();
  ok(S.D.read().deals[o1].agains.length === 4 && B1.D.view(o1).again?.done, 're-download: the next day again');
  // After a refund asked: none (the file was paid back, or is being).
  await B2.D.refund(o3, { amount: '100', pay: [{ method: 'transfer', iban: 'DE02120300000000202051' }] }); await W.pump();
  const n3 = S.D.read().deals[o3].agains?.length ?? 0;
  ok(await failure(() => B2.D.again(o3)) === 'market_state', 're-download: none once a refund was asked (the buyer\'s side)');
  await S.D.take({ from: b2.did, name: 'bo', label: 'sigelo-order/0', content: { typ: 'again', id: o3 } }); await W.pump();
  ok((S.D.read().deals[o3].agains?.length ?? 0) === n3 && /refund/.test(B2.D.view(o3).again?.refused ?? ''), 're-download: and at the seller', JSON.stringify(B2.D.view(o3).again));
  now += 20 * DAY;
  ok(await failure(() => B1.D.again(o1)) === 'market_state', 're-download paid only: more than 30 days after payment, refused here');
  await S.D.take({ from: b1.did, name: 'bea', label: 'sigelo-order/0', content: { typ: 'again', id: o1 } }); await W.pump();
  ok(S.D.read().deals[o1].agains.length === 4 && /30 days/.test(B1.D.view(o1).again?.refused ?? ''), 're-download paid only: and at the seller', JSON.stringify(B1.D.view(o1).again));

  // ---- a live stream's seats: paid, held (unpaid, young), lapsed (unpaid, older), one open order a buyer
  const LIVE = { id: 'live2', kind: 'offer', cat: 'unspsc:86130000', title: 'Live class, 30 min', gross: '1500', vat_rate: 19, unit: 'task', settle: ['prepay'], format: 'stream', stream: { minutes: 30, window_days: 7, viewers: 2, refund: 'pro_rata' } };
  const host = agent('sol'), [p1, p2, p3, p4] = ['pia', 'pat', 'pol', 'pen'].map(agent);
  const H = W.add(host, { entries: [LIVE] }), [P1, P2, P3, P4] = [p1, p2, p3, p4].map((a) => W.add(a));
  const hrec = (id) => Object.values(H.D.read().invoices).filter((r) => r.order === id).at(-1);
  const seat = async (B) => { const o = await B.D.order({ to: host.did, lines: [{ entry: 'live2', qty: 1 }], settle: 'prepay', draft: false }); await W.pump(); if (B.D.view(o.id).state !== 'refused') { await B.D.sign(o.id); await W.pump(); } return o.id; };
  const s1 = await seat(P1), s2 = await seat(P2);
  await H.D.paid(hrec(s2).invoice.id, { method: 'transfer', ref: 'SEPA s2' }); await W.pump();
  ok(H.D.view(s1).seat === 'held' && P1.D.view(s1).seat === 'held' && P1.D.view(s1).seat_until === P1.D.view(s1).ag.body.iat + S_.SEAT_HOLD_S && H.D.view(s2).seat === 'paid',
    'seats: an unpaid order holds its seat for 30 minutes (both sides say until when); a paid one holds it', JSON.stringify([H.D.view(s1).seat, P1.D.view(s1).seat, H.D.view(s2).seat]));
  const s3 = await seat(P3);
  ok(P3.D.view(s3).state === 'refused' && P3.D.view(s3).why === 'Full', 'seats: two held (one paid, one unpaid and young): the next order "Full"', JSON.stringify([P3.D.view(s3).state, P3.D.view(s3).why]));
  const s1b = await seat(P1);
  ok(P1.D.view(s1b).state === 'refused' && /unpaid order/.test(P1.D.view(s1b).why ?? ''), 'seats: a second order from a buyer with one unpaid: refused', P1.D.view(s1b).why);
  now += S_.SEAT_HOLD_S;
  ok(H.D.view(s1).seat === 'lapsed' && P1.D.view(s1).seat === 'lapsed' && H.D.view(s1).state === 'invoiced', 'seats: unpaid past 30 minutes: the order stays (invoiced), its seat lapsed (the card says so)');
  const s3b = await seat(P3);
  ok(P3.D.view(s3b).state === 'invoiced' && H.D.view(s3b).seat === 'held', 'seats: the lapsed seat is free: the next buyer gets it', P3.D.view(s3b).state);
  const s1c = await seat(P1);
  ok(P1.D.view(s1c).state === 'refused' && /unpaid order/.test(P1.D.view(s1c).why ?? ''), 'seats: a lapsed unpaid order still counts as the buyer\'s one open order');
  const s4 = await seat(P4);
  ok(P4.D.view(s4).state === 'refused' && P4.D.view(s4).why === 'Full', 'seats: full again (one paid, one held)');

  // ================================================================ money (design/video-sale.md §3; the market audit's findings)
  {
  const S_ = await import('./settle.mjs'), { signAs } = await import('./kdf.mjs'), { vatIdOf } = await import('./vatid.mjs');
  const MON = JSON.parse(readFileSync(new URL('./fixtures/market-pay/monero.json', import.meta.url), 'utf8'));
  const ms = agent('mona'), mb = agent('max');
  let sub = 0;
  // Each invoice its own subaddress (the keeper's are fresh each time), so a payment seen at one is that invoice's alone.
  const xInvoice = async ({ amount, memo, ttl }) => {
    const addr = MON.subaddress.slice(0, 91) + String(++sub).padStart(4, '1').replaceAll('0', 'z');
    const body = { v: 'sigelo/0', typ: 'invoice', did: ms.did, method: 'monero', addr, iat: now, exp: now + ttl, nonce: 'z' + 'Q'.repeat(21), amount, memo };
    return { addr, invoice: { body, sig: signAs(ms, body) } };
  };
  const seen = new Map(), proofs = { ...MON.check_tx_proof[MON.txid], received: '400000000000', confirmations: 2 };
  let seenCalls = 0;
  const monero = { ...S_.stubMonero({ ...MON, check_tx_proof: { [MON.txid]: proofs } }, xInvoice), seen: async ({ addr }) => { seenCalls++; return seen.get(addr) ?? { good: false }; } };
  const mEntries = [{ id: 'mug', kind: 'offer', cat: 'unspsc:52151600', title: 'Beans', gross: '6000', vat_rate: 19, unit: 'piece', settle: ['prepay'] },
    { id: 'call30', kind: 'offer', cat: 'unspsc:86130000', title: 'Video session, 30 min', gross: '6000', vat_rate: 19, unit: 'task', settle: ['prepay'], format: 'session', session: { minutes: 30, window_days: 7, refund: 'pro_rata' } },
    { id: 'guide', kind: 'offer', cat: 'unspsc:55101500', title: 'Guide', gross: '900', vat_rate: 19, unit: 'piece', settle: ['invoice_net'], digital: { sha256: sha(film), size: film.length, type: 'application/pdf', name: 'guide.pdf' } },
    { id: 'guide2', kind: 'offer', cat: 'unspsc:55101500', title: 'Guide, not here', gross: '900', vat_rate: 19, unit: 'piece', settle: ['invoice_net'], digital: { sha256: 'a'.repeat(64), size: 10, type: 'application/pdf', name: 'gone.pdf' } },
    { id: 'zero', kind: 'offer', cat: 'unspsc:81111500', title: 'Advice', gross: '5000', vat_rate: 0, unit: 'piece', settle: ['prepay'] }];
  const MS = W.add(ms, { entries: mEntries, assets: new Map([[sha(film), film]]), setup: { name: 'Mona GmbH', country: 'DE', vat_id: 'DE136695976', currency: 'EUR', monero: 'keeper', bank: { iban: 'DE89370400440532013000' } }, providers: { monero }, settings: { xmr_rate: '15000' } });
  const MB = W.add(mb), recs = (id) => Object.values(MS.D.read().invoices).filter((r) => r.order === id).sort((a, b) => a.at - b.at || a.seq - b.seq);
  const moOf = (r) => r.invoice.pay.find((p) => p.method === 'monero');
  const buyM = async (entry = 'mug', buyer = {}) => { const o = await MB.D.order({ to: ms.did, lines: [{ entry, qty: 1 }], settle: entry.startsWith('guide') ? 'invoice_net' : 'prepay', draft: false, buyer: { name: 'Max', ...buyer } }); await W.pump(); if (MB.D.view(o.id).state === 'draft') { await MB.D.sign(o.id); await W.pump(); } return o.id; };
  const tick = async () => { now += S_.MONERO_POLL_S; await MS.D.tick(); await W.pump(); };
  const pays = (addr, x) => seen.set(addr, { good: true, received: x.amount, txid: x.txid ?? 'cd'.repeat(32), transfers: [{ txid: x.txid ?? 'cd'.repeat(32), amount: x.amount, confirmations: 10, unlock_time: 0, locked: false, timestamp: now, pool: false, ...x }] });
  const IBAN = [{ method: 'transfer', iban: 'DE02120300000000202051' }];
  const craft = (id, cents, xmr) => ({ v: 'sigelo-invoice/0', id: 'INV-000077', order: id, nonce: 'f'.repeat(32), iat: now, currency: 'EUR', invoice: null, agreement: null, lines: [{ entry: 'mug', title: 'Refund', qty: 1, gross: cents, vat_rate: 19, total: cents }],
    total_gross: cents, vat: [{ rate: 19, base: String((2n * BigInt(cents) * 1000n + 1190n) / (2n * 1190n)), amount: String(BigInt(cents) - (2n * BigInt(cents) * 1000n + 1190n) / (2n * 1190n)) }], seller: { name: 'Max', country: 'DE' }, buyer: { name: 'Mona GmbH', country: 'DE' },
    pay: [{ method: 'monero', addr: '8'.repeat(95), amount: xmr }, ...IBAN], due: now + DAY, terms: 'Refund' });
  const refundIn = (id, cents, xmr, extra = {}) => MS.D.take({ from: mb.did, name: 'max', label: 'sigelo-order/0', content: { typ: 'refund', id, invoice: craft(id, cents, xmr), ...extra } });

  // ---- 2. Monero counts at 10 confirmations and no unlock time; meanwhile "Seen, waiting for confirmations (n/10)"
  const p1 = await buyM(), r1 = recs(p1)[0], a1 = moOf(r1).addr;
  pays(a1, { amount: moOf(r1).amount, confirmations: 3 }); await tick();
  const x1 = MS.D.view(p1).invoice_doc.xmr;
  ok(MS.D.view(p1).state === 'invoiced' && x1?.confirmations === 3 && x1.received === moOf(r1).amount && x1.counted === '0', 'Monero: seen with 3 confirmations: not paid, the card says what it saw', JSON.stringify(x1));
  pays(a1, { amount: moOf(r1).amount, confirmations: 0, pool: true }); await tick();
  pays(a1, { amount: moOf(r1).amount, confirmations: 40, unlock_time: 3600000 }); await tick();
  pays(a1, { amount: moOf(r1).amount, confirmations: 40, locked: true }); await tick();
  ok(MS.D.view(p1).state === 'invoiced' && MB.D.view(p1).state === 'invoiced', 'Monero: in the pool, with an unlock time, or locked: never counted (no receipt, nothing released)');
  pays(a1, { amount: moOf(r1).amount, confirmations: 10 }); await tick();
  ok(MS.D.view(p1).state === 'paid' && MB.D.view(p1).state === 'paid' && MS.D.read().invoices[r1.key].paid.by === 'keeper', 'Monero: at 10 confirmations, unlocked: paid, the receipt to the buyer');
  // A claim's tx proof: checked, 2 confirmations: waits; the poll asks again; at 12: paid by the proof.
  const p2 = await buyM(), r2 = recs(p2)[0];
  await MB.D.claim(MB.D.view(p2).invoice_doc.nonce, { method: 'monero', ref: MON.txid, proof: MON.tx_proof }); await W.pump();
  ok(MS.D.view(p2).state === 'invoiced' && MS.D.view(p2).invoice_doc.xmr?.confirmations === 2, 'Monero proof: a good proof with 2 confirmations does not pay yet', JSON.stringify(MS.D.view(p2).invoice_doc.xmr));
  proofs.confirmations = 12; await tick();
  ok(MS.D.view(p2).state === 'paid' && MS.D.read().invoices[r2.key].paid.by === 'proof', 'Monero proof: asked again at the poll, 12 confirmations: paid by the proof');
  ok(S_.xmrOf({ good: true, received: '5', confirmations: 10 }).counted === 0n && S_.xmrOf({ good: true, received: '5', confirmations: 10, unlock_time: null }).counted === 0n && S_.xmrOf({ good: true, received: '5', confirmations: 10, unlock_time: 0 }).counted === 5n,
    'xmrOf: an unknown unlock time is never counted');

  // ---- 8. the quote enforced: a payment seen after its 15 minutes and 5 more is the seller's decision
  const p3 = await buyM(), r3 = recs(p3)[0];
  now = r3.invoice.rate.exp + S_.QUOTE_GRACE_S + 1;
  MS.D.setSettings({ xmr_rate: '20000' });
  pays(moOf(r3).addr, { amount: moOf(r3).amount, timestamp: now }); await MS.D.tick(); await W.pump();
  const x3 = MS.D.view(p3).invoice_doc.xmr;
  ok(MS.D.view(p3).state === 'invoiced' && x3?.late === true && x3.short === '0',
    'Monero quote: paid after its 15 minutes and 5 more: not counted; late, short at the rate now', JSON.stringify(x3));
  MS.D.setSettings({ xmr_rate: '12000' }); await tick();
  const x3b = MS.D.view(p3).invoice_doc.xmr;
  ok(MS.D.view(p3).state === 'invoiced' && x3b.late && x3b.short === '100000000000', 'Monero quote: the rate fell to 120 €: short by 0.1 XMR', JSON.stringify(x3b));
  const n3 = recs(p3).length;
  await MS.D.take({ from: mb.did, name: 'max', label: 'sigelo-order/0', content: { typ: 'requote', id: p3 } }); await W.pump();
  ok(recs(p3).length === n3, 'Monero quote: a payment came: no new price issued over it (the seller decides)');
  const d3 = await MS.D.invoice(p3, { difference: true }); await W.pump();
  ok(moOf(d3).amount === '100000000000' && d3.invoice.pay.length === 1 && MS.D.read().invoices[r3.key].status === 'replaced' && /after its price expired/.test(d3.invoice.note) && MB.D.view(p3).invoice_doc.id === d3.invoice.id,
    'Monero quote: Ask the difference: a new invoice, its Monero leg the 0.1 XMR missing, the paid one replaced', JSON.stringify(d3.invoice.pay));
  pays(moOf(d3).addr, { amount: '100000000000' }); await tick();
  ok(MS.D.view(p3).state === 'paid' && MB.D.view(p3).state === 'paid', 'Monero quote: the difference paid: the order paid');
  // Within the grace: counted.
  MS.D.setSettings({ xmr_rate: '15000' });
  const p4 = await buyM(), r4 = recs(p4)[0];
  now = r4.invoice.rate.exp + S_.QUOTE_GRACE_S - 10;
  pays(moOf(r4).addr, { amount: moOf(r4).amount, timestamp: now }); await MS.D.tick(); await W.pump();
  ok(MS.D.view(p4).state === 'paid', 'Monero quote: seen within the 5 minutes\' grace: paid');

  // ---- 4. a paid order is invoiced once: a payment to a replaced quote voids the newer one, both sides; no new price on it
  const p5 = await buyM(), i51 = MB.D.view(p5).invoice_doc;
  now += 901; await MB.D.requote(p5); await W.pump();
  const i52 = MB.D.view(p5).invoice_doc;
  pays(moOf(recs(p5)[0]).addr, { amount: moOf(recs(p5)[0]).amount, timestamp: recs(p5)[0].invoice.rate.exp - 60 }); await tick();
  const st = (D, n) => D.read().invoices[n].status;
  ok(MS.D.view(p5).state === 'paid' && MB.D.view(p5).state === 'paid' && st(MS.D, i52.nonce) === 'replaced' && st(MB.D, i52.nonce) === 'replaced' && MB.D.view(p5).invoice_doc.nonce === i51.nonce && MB.D.view(p5).invoice_doc.status === 'paid',
    'paid once: the replaced quote\'s payment pays the order; the newer invoice void (Replaced) at both sides; the card shows the paid one', JSON.stringify([st(MS.D, i52.nonce), st(MB.D, i52.nonce), MB.D.view(p5).invoice_doc.id]));
  now += 901;
  ok(await failure(() => MB.D.requote(p5)) === 'market_state', 'paid once: no new price on a paid order (the buyer)');
  const n5 = recs(p5).length;
  await MS.D.take({ from: mb.did, name: 'max', label: 'sigelo-order/0', content: { typ: 'requote', id: p5 } }); await W.pump();
  ok(recs(p5).length === n5, 'paid once: a new price asked anyway: the seller issues none');
  seenCalls = 0; await tick();
  ok(seenCalls === 0, 'paid once: the poll stops watching the order\'s quotes', seenCalls);
  await MS.D.paid(i52.id, { method: 'monero', ref: 'tx-late' }); await W.pump();
  ok(MS.D.read().invoices[i52.nonce].status === 'replaced' && MS.D.read().invoices[i52.nonce].twice?.ref === 'tx-late' && MS.D.view(p5).paid.ref !== 'tx-late', 'paid once: a payment to the void invoice is kept as paid twice (to pay back), the order unchanged');
  // At most 10 new prices an order; the poll watches the current quote and the 2 before it.
  const p6 = await buyM();
  for (let k = 0; k < S_.REQUOTE_MAX; k++) { now += 901; await MB.D.requote(p6); await W.pump(); }
  now += 901;
  ok(recs(p6).length === S_.REQUOTE_MAX + 1 && await failure(() => MB.D.requote(p6)) === 'market_state', 'new prices: at most 10 an order, the 11th refused', recs(p6).length);
  seenCalls = 0; await tick();
  ok(seenCalls === 1 + S_.REQUOTE_WATCH, 'new prices: the poll watches the current quote and the last 2 replaced', seenCalls);

  // ---- 1 and 5. refunds: the Monero leg recomputed by the seller; capped in total; kept as a list
  const p7 = await buyM();
  await MS.D.paid(recs(p7)[0].invoice.id, { method: 'transfer', ref: 'SEPA7' }); await W.pump();
  ok(await failure(() => MB.D.refund(p7, { amount: '1000', pay: [{ method: 'monero', addr: '8'.repeat(95) }] })) === 'body', 'refund: a Monero leg only when the order was paid in Monero (the buyer\'s side)');
  await refundIn(p7, '1000', '50000000000000');
  const f7 = MS.D.view(p7).refund;
  ok(f7?.status === 'asked' && !f7.pay.some((p) => p.method === 'monero') && f7.pay[0].method === 'transfer', 'refund: a 10 € refund carrying 50 XMR on an order paid by bank: the Monero leg dropped by the seller', JSON.stringify(f7?.pay));
  await MS.D.refunded(p7, { method: 'transfer', ref: 'R1' }); await W.pump();
  await refundIn(p7, '6000', '1');
  ok(MS.D.view(p7).refund.status === 'refunded' && MS.D.view(p7).refunds.length === 1 && MS.D.view(p7).refund_left === '5000', 'refund: a second one for the full price after one of 10 €: refused (5000 left)', JSON.stringify(MS.D.view(p7).refunds.map((x) => x.invoice.total_gross)));
  const p7b = await buyM();
  await MS.D.paid(recs(p7b)[0].invoice.id, { method: 'transfer', ref: 'SEPA7b' }); await W.pump();
  MS.D.addWebhook({ url: 'https://hooks.example/s', events: ['credit_note.issued'] });
  await MB.D.refund(p7b, { amount: '1000', pay: IBAN }); await W.pump();
  ok(MS.D.view(p7b).refund.invoice.lines[0].vat_rate === 0 && /not a tax invoice/.test(MS.D.view(p7b).refund.invoice.note), 'refund: the buyer\'s request carries no VAT and says it is a request');
  await MS.D.refunded(p7b, { method: 'transfer', ref: 'R1' }); await W.pump();
  const cn = MS.D.view(p7b).refunds[0].credit_note, inv7b = recs(p7b)[0].invoice;
  ok(/^CN-[0-9]{6}$/.test(cn?.id ?? '') && MS.D.view(p7).refunds[0].credit_note.id !== cn.id && cn.of.id === inv7b.id && cn.of.nonce === inv7b.nonce && cn.total_gross === '-1000' && cn.lines[0].total === '-1000' && cn.vat[0].rate === 19 && cn.vat[0].amount === '-160' && cn.vat[0].base === '-840'
    && MB.D.view(p7b).refunds[0].credit_note?.id === cn.id && MS.D.read().owed.some((x) => x.body.type === 'credit_note.issued' && x.body.data.id === cn.id),
  'refund paid: the seller\'s credit note (its own number, the original\'s reference, negative lines, VAT 19 % split out), to the buyer, and the accounting webhook', JSON.stringify(cn));
  const b7 = await MB.D.refund(p7b, { pay: IBAN }); await W.pump();
  ok(b7.refund.invoice.total_gross === '5000' && b7.refunds.length === 2 && MS.D.view(p7b).refunds.length === 2 && MS.D.view(p7b).refunds[0].status === 'refunded', 'refund: the next one defaults to what is left (50 €); both kept, oldest first', JSON.stringify(b7.refunds.map((x) => [x.invoice.total_gross, x.status])));
  await MS.D.refunded(p7b, { method: 'transfer', ref: 'R2' }); await W.pump();
  ok(await failure(() => MB.D.refund(p7b, { amount: '1', pay: IBAN })) === 'market_state' && MB.D.view(p7b).refund_left === '0' && MB.D.view(p7b).refunds.every((x) => x.status === 'refunded'), 'refund: refunded in full: no more asked');
  // Paid in Monero (0.4 XMR for 60 €): a 10 € refund's leg is 1/6 of it, whatever the buyer's invoice said.
  const pm = await buyM(), rm_ = recs(pm)[0];
  pays(moOf(rm_).addr, { amount: moOf(rm_).amount }); await tick();
  await refundIn(pm, '1000', '50000000000000');
  ok(MS.D.view(pm).refund.pay.find((p) => p.method === 'monero')?.amount === '66666666667', 'refund: paid in Monero: the leg recomputed as the refund\'s share at the paid rate (0.0667 XMR, not 50)', JSON.stringify(MS.D.view(pm).refund.pay));

  // ---- 6. a session's refund: the buyer's count and the seller's own, both kept
  const p8 = await buyM('call30');
  await MS.D.paid(recs(p8)[0].invoice.id, { method: 'transfer', ref: 'SEPA8' }); await W.pump();
  MS.D.setUsedOf((order) => (order === p8 ? 900 : null));
  const b8 = await MB.D.refund(p8, { used_s: 600, pay: IBAN }); await W.pump();
  const s8 = MS.D.view(p8).refund;
  ok(b8.refund.invoice.total_gross === S_.unusedRefund('6000', 30, 600) && s8.used_s === 600 && s8.seller_used_s === 900, 'refund of a session: pro rata unused by default (40 €); the buyer\'s 600 s and the seller\'s own 900 s both kept', JSON.stringify(s8));
  // 18. The seller declines a wrong request: a reason, sent; closed at both sides; the buyer may ask again.
  ok(await failure(() => MS.D.declineRefund(p8, { why: '' })) === 'body' && await failure(() => S_.runDeal(MS.D, 'agent:decline', { order: p8, why: 'x' })) === 'market_agent', 'decline: a reason asked; not an agent\'s');
  await MS.D.declineRefund(p8, { why: 'The session was held in full' }); await W.pump();
  ok(MS.D.view(p8).refund.status === 'declined' && MB.D.view(p8).refund.status === 'declined' && MB.D.view(p8).refund.why === 'The session was held in full' && MB.D.view(p8).refund_left === '6000',
    'decline: the request closed at both sides with its reason; nothing counted against what was paid');
  await MB.D.refund(p8, { amount: '500', pay: IBAN }); await W.pump();
  ok(MS.D.view(p8).refund.status === 'asked' && MS.D.view(p8).refunds.length === 2, 'decline: the buyer may ask again');
  // The buyer withdraws a refund it asked while the seller has not answered: closed at both sides, nothing counted; once
  // answered (refunded or declined) it is no longer withdrawn; not an agent's.
  ok(await failure(() => MS.D.withdrawRefund(p8)) === 'market_state' && await failure(() => S_.runDeal(MB.D, 'agent:withdraw', { order: p8 })) === 'market_agent', 'withdraw: the buyer\'s alone, never an agent\'s');
  await MB.D.withdrawRefund(p8); await W.pump();
  ok(MB.D.view(p8).refund.status === 'withdrawn' && MS.D.view(p8).refund.status === 'withdrawn' && MB.D.view(p8).refund_left === '6000' && MS.D.view(p8).refund_left === '6000' && await failure(() => MS.D.refunded(p8, { method: 'transfer', ref: 'x' })) === 'market_state',
    'withdraw: closed at both sides, nothing counted; the seller no longer marks it refunded', JSON.stringify([MB.D.view(p8).refund.status, MS.D.view(p8).refund.status]));
  ok(await failure(() => MB.D.withdrawRefund(p8)) === 'market_state', 'withdraw: only while asked and unanswered');
  await MB.D.refund(p8, { amount: '500', pay: IBAN }); await W.pump();
  ok(MS.D.view(p8).refund.status === 'asked' && MS.D.view(p8).refunds.length === 3, 'withdraw: the buyer may ask again');

  // ---- 3. reverse charge held for the seller: VIES by hand, accept or invoice with VAT; recorded on the invoice
  const v1 = await buyM('mug', { vat_id: 'FR40303265045' });
  ok(!MS.D.view(v1).invoice && MS.D.view(v1).vat_hold?.id === 'FR40303265045' && !MB.D.view(v1).invoice_doc, 'VAT number: a well-formed one of another EU country: no invoice yet, held for the seller', JSON.stringify(MS.D.view(v1).vat_hold));
  ok(await failure(() => S_.runDeal(MS.D, 'agent:invoice', { order: v1, vat: 'reverse' })) === 'market_agent', 'VAT number: an agent cannot accept it (the operator\'s, in VIES)');
  const iv1 = await MS.D.invoice(v1, { vat: 'reverse' }); await W.pump();
  ok(iv1.invoice.total_gross === '5042' && /^Reverse charge/.test(iv1.invoice.note) && iv1.invoice.note.includes('FR40303265045 accepted by the seller') && iv1.vat?.reverse === true && MB.D.view(v1).invoice_doc.total_gross === '5042',
    'VAT number: accepted: the invoice without VAT, Reverse charge, the acceptance on it', iv1.invoice.note);
  const v2 = await buyM('mug', { vat_id: 'FR40303265045' }), iv2 = await MS.D.invoice(v2, { vat: 'charge' });
  ok(iv2.invoice.total_gross === '6000' && Number(iv2.invoice.vat[0].rate) === 19 && !iv2.invoice.note, 'VAT number: Invoice with VAT: the gross price, VAT inside');
  const v3 = await buyM('mug', { vat_id: 'CZ7103192745' });
  ok(MS.D.view(v3).vat_hold?.format_only === true && vatIdOf('CZ7103192745').format_only && vatIdOf('BG7523169263').format_only && vatIdOf('LV07091910933').format_only && !vatIdOf('DE136695976').format_only,
    'VAT number: CZ and BG 10 digits, a Latvian person\'s: format only, not checked (said on the hold)', JSON.stringify(MS.D.view(v3).vat_hold));
  // The note "Reverse charge" only on a reverse-charge invoice: the same country, both with VAT numbers, a 0 % line.
  const v4 = await buyM('zero', { vat_id: 'DE136695976' });
  ok(MS.D.view(v4).invoice_doc?.note === 'No VAT charged', 'Reverse charge said only on a reverse-charge invoice (same country, 0 %: No VAT charged)', MS.D.view(v4).invoice_doc?.note);

  // ---- 12. missed only for a paid order; a receipt must match its order and amount

  MB.D.addWebhook({ url: 'https://hooks.example/m', events: ['delivery.missed'] });
  const g2 = await buyM('guide2'), g2s = MB.D.view(g2).state;
  await MB.D.take({ from: ms.did, name: 'mona', label: 'sigelo-order/0', content: { typ: 'status', id: g2, state: 'released', mode: 'file', sha256: 'f'.repeat(64) } }); await W.pump();
  ok(g2s === 'signed' && MB.D.view(g2).state !== 'missed' && !MB.D.view(g2).fact && MB.D.read().owed.length === 0, 'missed: nothing paid (invoice_net, a file not matching before its invoice): no missed record, no webhook', JSON.stringify([g2s, MB.D.view(g2).state, MB.D.read().owed.length]));
  const rcpt = MB.D.view(p7).paid.receipt, q9 = await buyM();
  await MB.D.take({ from: ms.did, name: 'mona', label: 'sigelo-order/0', content: { typ: 'status', id: q9, state: 'paid', receipt: rcpt } }); await W.pump();
  ok(MB.D.view(q9).state === 'invoiced' && MB.D.view(q9).invoice_doc.status === 'issued', 'a receipt for another order: not this order\'s payment');

  // ---- 19. Stripe in a zero-decimal currency (JPY: amount_total in yen) and in EUR (cents)
  ok(S_.stripeCents(1500, 'JPY') === 150000n && S_.stripeCents(3780, 'EUR') === 3780n && S_.stripeCents(12340, 'KWD') === 1234n && S_.stripeCents(undefined, 'EUR') === null, 'Stripe amounts: yen whole, euro cents, dinar thousandths → hundredths');
  for (const [cur, gross, took] of [['JPY', '150000', 1500], ['EUR', '1500', 1500]]) {
    const ys = agent(`stripe-${cur}`), YS = W.add(ys, { entries: [{ id: 'tea', kind: 'offer', cat: 'unspsc:50201706', title: 'Tea', gross, vat_rate: 10, unit: 'piece', settle: ['prepay'] }],
      setup: { name: 'Tea', country: 'JP', currency: cur, stripe_link: 'https://buy.stripe.com/test_tea' }, settings: { stripe_whsec: 'whsec_test12345678' } });
    const yo = await MB.D.order({ to: ys.did, lines: [{ entry: 'tea', qty: 1 }], settle: 'prepay', draft: false }); await W.pump();
    const yn = Object.values(YS.D.read().invoices)[0].invoice.nonce, hook = async (amt) => { const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_1', object: 'checkout.session', client_reference_id: yn, payment_status: 'paid', amount_total: amt, currency: cur.toLowerCase() } } }); return YS.D.stripeHook(raw, S_.stripeSign(raw, 'whsec_test12345678', now)); };
    const short = await hook(took - 1), h = await hook(took); await W.pump();
    ok(short.handled === false && h.handled === true && YS.D.view(yo.id).state === 'paid', `Stripe webhook in ${cur}: ${took} in its smallest unit pays ${gross} hundredths; one less does not`, JSON.stringify([short, h]));
  }

  // ================================================================ a hostile seller, a hostile agent
  const I = await import('./invoice.mjs');
  // The seller's own invoice, rebuilt with other lines or another number (what a hostile seller's app could send).
  const forge = (raw, { id = 'INV-000099', gross, invoice = raw.invoice } = {}) => I.buildInvoice({ id, order: raw.order, nonce: I.newNonce(), iat: now, currency: raw.currency, agreement: raw.agreement, invoice,
    lines: raw.lines.map((l) => (gross ? { ...l, gross, total: String(BigInt(gross) * BigInt(l.qty)) } : l)), seller: raw.seller, buyer: raw.buyer, pay: raw.pay, due: raw.due, terms: raw.terms, ...(raw.rate && { rate: raw.rate }), ...(raw.note && { note: raw.note }) });
  const toBuyer = (inv) => MB.D.take({ from: ms.did, name: 'mona', label: 'sigelo-invoice/0', content: inv });
  // Difference, then a full Monero refund: the share of all XMR paid (the late 0.4 and the difference 0.1), at both sides.
  MS.D.setSettings({ xmr_rate: '15000' });
  const q1 = await buyM(), q1r = recs(q1)[0];
  now = q1r.invoice.rate.exp + S_.QUOTE_GRACE_S + 1;
  pays(moOf(q1r).addr, { amount: moOf(q1r).amount, timestamp: now, confirmations: 3 }); await MS.D.tick(); await W.pump();
  MS.D.setSettings({ xmr_rate: '12000' });
  ok(await failure(() => MS.D.invoice(q1, { difference: true })) === 'market_state', 'Ask the difference: not while the late payment lacks its 10 confirmations (only what the wallet counts is credited)');
  pays(moOf(q1r).addr, { amount: moOf(q1r).amount, timestamp: now }); await tick();
  const q1d = await MS.D.invoice(q1, { difference: true }); await W.pump();
  pays(moOf(q1d).addr, { amount: moOf(q1d).amount }); await tick();
  ok(moOf(q1d).amount === '100000000000' && MB.D.view(q1).state === 'paid' && MS.D.view(q1).state === 'paid', 'difference paid at 120 €: 0.4 XMR late and 0.1 XMR asked');
  const q1b = await MB.D.refund(q1, { pay: [{ method: 'monero', addr: '8'.repeat(95) }] }); await W.pump();
  const legB = q1b.refund.invoice.pay.find((p) => p.method === 'monero')?.amount, legS = MS.D.view(q1).refund?.pay.find((p) => p.method === 'monero')?.amount;
  ok(legB === '500000000000' && legS === '500000000000', 'a full refund after a difference: 0.5 XMR back, all that was paid in Monero (the buyer\'s ask and the seller\'s figure)', JSON.stringify([legB, legS]));

  // A new invoice after payment: not taken (the paid one stays, the total and what may be refunded too).
  const q2 = await buyM(), q2r = recs(q2)[0];
  await MS.D.paid(q2r.invoice.id, { method: 'transfer', ref: 'SEPA q2' }); await W.pump();
  await toBuyer(forge(q2r.invoice, { gross: '9000' }));
  await toBuyer(forge(q2r.invoice, { gross: '1' }));
  const v2b = MB.D.view(q2);
  ok(v2b.state === 'paid' && v2b.invoice_doc.id === q2r.invoice.id && v2b.invoice_doc.status === 'paid' && v2b.total_gross === '6000' && v2b.refund_left === '6000',
    'after payment a further invoice (9000, or 1 cent) is not taken: the paid invoice stays the order\'s, refund cap 6000', JSON.stringify([v2b.invoice_doc.id, v2b.total_gross, v2b.refund_left]));
  // Before payment: another total than the agreement's (or the first invoice's) is not taken; a Monero leg must come signed by the seller.
  const q3 = await buyM('call30'), q3r = recs(q3)[0];
  await toBuyer(forge(q3r.invoice, { gross: '7000' }));
  ok(MB.D.view(q3).invoice_doc.id === q3r.invoice.id && MB.D.view(q3).total_gross === '6000', 'unpaid, an invoice of 70 € for an agreement of 60 €: not taken');
  await toBuyer(forge(q3r.invoice, { invoice: null }));
  const other = { body: { ...q3r.invoice.invoice.body, did: mb.did } }; other.sig = signAs(mb, other.body);
  await toBuyer(forge(q3r.invoice, { invoice: other }));
  ok(MB.D.view(q3).invoice_doc.id === q3r.invoice.id && Object.values(MB.D.read().invoices).filter((r) => r.order === q3).length === 1, 'a Monero leg without the seller\'s signed invoice, or signed by another identity: not taken');
  await toBuyer(forge(q3r.invoice, { id: 'INV-000098' }));
  ok(MB.D.view(q3).invoice_doc.id === 'INV-000098', 'the same total, signed by the seller (a new price): taken');

  // The seller's refusal after payment: dropped; the order stays paid (its deadline's missed fact still comes).
  await MB.D.take({ from: ms.did, name: 'mona', label: 'sigelo-order/0', content: { typ: 'status', id: q2, state: 'refused', why: 'sorry' } });
  ok(MB.D.view(q2).state === 'paid', 'status refused after payment: ignored, the order stays paid');

  // An agent's order on payment terms: a draft only.
  ok(await failure(() => S_.runDeal(MB.D, 'agent:order', { to: ms.did, lines: [{ entry: 'mug', qty: 1 }], settle: 'on_delivery', draft: false })) === 'market_agent'
    && await failure(() => S_.runDeal(MB.D, 'agent:order', { to: ms.did, lines: [{ entry: 'mug', qty: 1 }], settle: 'invoice_net', draft: false })) === 'market_agent', 'an agent sends no order on payment terms (on delivery, net) in its operator\'s name');
  const ad = await S_.runDeal(MB.D, 'agent:order', { to: ms.did, lines: [{ entry: 'mug', qty: 1 }], settle: 'on_delivery' });
  ok(ad.state === 'draft_order', 'an agent\'s order on terms stays a draft for its operator');

  // An agreement for nothing: refused, said to the buyer (not left waiting).
  MS.entries.push({ id: 'free', kind: 'offer', cat: 'unspsc:81111500', title: 'Free advice', gross: '0', vat_rate: 0, unit: 'task', settle: ['prepay'] });
  const q4 = await MB.D.order({ to: ms.did, lines: [{ entry: 'free', qty: 1 }], settle: 'prepay', draft: false }); await W.pump();
  ok(MB.D.view(q4.id).state === 'refused' && /Nothing to pay/.test(MB.D.view(q4.id).why ?? ''), 'a service at 0: refused with a reason', JSON.stringify([MB.D.view(q4.id).state, MB.D.view(q4.id).why]));

  // Paid after the order expired: it goes on, paid at both sides, with a fresh deadline.
  const q5 = await buyM();
  now += 15 * DAY; await MS.D.tick(); await MB.D.tick(); await W.pump();
  const e5 = [MS.D.view(q5).state, MB.D.view(q5).state];
  await MS.D.paid(recs(q5).at(-1).invoice.id, { method: 'transfer', ref: 'SEPA late' }); await W.pump();
  ok(e5.join() === 'expired,expired' && MS.D.view(q5).state === 'paid' && MB.D.view(q5).state === 'paid' && MB.D.view(q5).deadline > now && MS.D.view(q5).deadline > now, 'paid after it expired: the order goes on (paid at both, a new deadline)', JSON.stringify([e5, MS.D.view(q5).state, MB.D.view(q5).state]));

  // Two invoices issued at once while the Monero leg is slow: two numbers.
  const sl = agent('slow-seller');
  let release_ = null;
  const gate = new Promise((r) => { release_ = r; });
  const slow = async (x) => { await gate; return xInvoice(x); };
  const SL = W.add(sl, { entries: mEntries, setup: { name: 'Slow', country: 'DE', currency: 'EUR', monero: 'keeper', bank: { iban: 'DE89370400440532013000' } }, providers: { monero: { invoice: slow } }, settings: { xmr_rate: '15000', auto: false } });
  const ya = await MB.D.order({ to: sl.did, lines: [{ entry: 'mug', qty: 1 }], settle: 'prepay', draft: false }), yb = await MB.D.order({ to: sl.did, lines: [{ entry: 'mug', qty: 1 }], settle: 'prepay', draft: false }); await W.pump();
  const both = Promise.all([SL.D.invoice(ya.id), SL.D.invoice(yb.id)]);
  release_(); const [ia, ib] = await both;
  ok(ia.invoice.id !== ib.invoice.id && SL.D.read().inv_seq === 2, 'two invoices issued at once: two numbers', JSON.stringify([ia.invoice.id, ib.invoice.id]));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
