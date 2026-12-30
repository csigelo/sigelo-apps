// SPDX-License-Identifier: AGPL-3.0-only
// Paid video sessions (design/video-sale.md; settle.mjs, agreement.mjs gateOf) with two engines in memory
// (fixtures/deals-world.mjs), no relay. The gate: a session's order opens it once paid, by every way the market settles
// (Mark paid by hand, a Monero txid with its tx proof, the keeper's Monero poll, a Stripe webhook, an escrow provider's
// hook), never before and never by the buyer's own claim; its agreement carries the minutes, the window and the refund rule.
// Refund unused: the buyer's refund invoice for the unused minutes, pro rata (or in Monero the same share of the XMR paid),
// paid by the seller (Mark refunded); one open at a time, none before payment, never more than was paid.
// The live session (session.mjs, sigelo-session/0): ready once paid, the seller's start and the 60 s ring tie, the timer
// strip's seconds (connected only, paused while reconnecting), the soft end (nothing hangs up), a drop and Call again, the
// counts each way (used) and the host's own when a page never says, Add 15 min (a new order of the same listing, signed and
// paid by the buyer, the same session's minutes), close, "Let <name> call you" for the window, the missed fact at the
// window's end unused (none after two unanswered rings).
//   node apps/contact/test-session.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keygen } from 'sigelo';
import * as A from './agreement.mjs';
import * as S_ from './settle.mjs';
import { signAs } from './kdf.mjs';
import { makeWorld } from './fixtures/deals-world.mjs';
import * as SS from './session.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const fixture = (n) => JSON.parse(readFileSync(join(HERE, 'fixtures', 'market-pay', `${n}.json`), 'utf8'));
const fill = (o, k, v) => JSON.parse(JSON.stringify(o).replaceAll(`{${k}}`, v));
const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let now = Date.parse('2026-12-01T10:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-session-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}

const dir = mkdtempSync(join(tmpdir(), 'sigelo-session-'));
try {
  const W = makeWorld({ dir, clock: () => now });
  const MON = fixture('monero'), STR = fixture('stripe'), ESC = fixture('escrow');
  const seller = agent('ana'), buyer = agent('ben');
  const moneroInvoice = async ({ amount, memo, ttl }) => {
    const body = { v: 'sigelo/0', typ: 'invoice', did: seller.did, method: 'monero', addr: MON.subaddress, iat: now, exp: now + ttl, nonce: 'z' + 'Q'.repeat(21), amount, memo };
    return { addr: MON.subaddress, invoice: { body, sig: signAs(seller, body) } };
  };
  const seen = new Map();
  // The wallet as recorded, its proof received set to 0.4 XMR (60.00 € at 150.00 € the XMR).
  const monero = { ...S_.stubMonero({ ...MON, check_tx_proof: { [MON.txid]: { ...MON.check_tx_proof[MON.txid], received: '400000000000' } } }, moneroInvoice), seen: async ({ addr }) => seen.get(addr) ?? { good: false } };
  const escrow = S_.stubEscrow(ESC);
  const SESSION = { id: 'call30', kind: 'offer', cat: 'unspsc:86130000', title: 'Video session, 30 min', gross: '6000', vat_rate: 19, unit: 'task', settle: ['prepay', 'escrow'], format: 'session', session: { minutes: 30, window_days: 7, refund: 'pro_rata' } };
  const setup = { name: 'Ana', country: 'DE', currency: 'EUR', monero: 'keeper', bank: { iban: 'DE89370400440532013000' }, stripe_link: 'https://buy.stripe.com/test_abc123' };
  const SW = W.add(seller, { entries: [SESSION], setup, providers: { monero, escrow }, settings: { xmr_rate: '15000', stripe_whsec: 'whsec_test12345678', escrow: { provider: 'escrow.com', key: 'k' } } });
  const BW = W.add(buyer);
  const recOf = (id) => Object.values(SW.D.read().invoices).filter((r) => r.order === id).at(-1);
  const book = async (settle = 'prepay') => { const o = await BW.D.order({ to: seller.did, lines: [{ entry: 'call30', qty: 1 }], settle, draft: false }); await W.pump(); await BW.D.sign(o.id); await W.pump(); return o.id; };

  // ---- the agreement: minutes, window and refund rule signed by both; the gate shut before payment
  const o1 = await book();
  const ag = SW.D.view(o1).ag.body;
  ok(JSON.stringify(ag.deliverable) === '{"kind":"session","minutes":30,"window_days":7,"refund":"pro_rata"}' && SW.D.view(o1).ag.sigs.buyer && A.checkAgreement(SW.D.view(o1).ag, now).both,
    'session: the agreement names the minutes, the window and the refund rule, signed by both', JSON.stringify(ag.deliverable));
  ok(SW.D.view(o1).gate?.kind === 'session' && SW.D.view(o1).gate.open === false && BW.D.view(o1).gate.open === false && SW.D.view(o1).state === 'invoiced', 'gate: shut while invoiced (both sides)');
  ok(await BW.D.order({ to: seller.did, lines: [{ entry: 'call30', qty: 2 }], settle: 'prepay', draft: false }).then(async (x) => { await W.pump(); return BW.D.view(x.id).state; }) === 'refused', 'session: two at once refused (one session an order)');
  // The buyer's own claim opens nothing.
  await BW.D.claim(BW.D.view(o1).invoice, { method: 'transfer', ref: 'my word' }); await W.pump();
  ok(SW.D.view(o1).gate.open === false && BW.D.view(o1).gate.open === false, 'gate: the buyer saying it paid opens nothing');
  // ---- each way the market settles opens it
  await SW.D.paid(recOf(o1).invoice.id, { method: 'transfer', ref: 'SEPA 1' }); await W.pump();
  const g1 = SW.D.view(o1).gate, gb1 = BW.D.view(o1).gate;
  ok(g1.open && gb1.open && g1.until === g1.paid_at + 7 * DAY && gb1.minutes === 30 && SW.D.view(o1).state === 'paid', 'gate: Mark paid (by hand) opens it at both sides; until = paid + 7 days', JSON.stringify([g1, gb1]));
  ok(await failure(() => SW.D.deliver(o1, { bytes: new Uint8Array([1]), name: 'x' })) === 'market_state', 'session: nothing delivered as a file');
  now += 30 * DAY; await BW.D.tick(); await W.pump();
  ok(BW.D.view(o1).state === 'paid' && !BW.D.view(o1).fact, 'session: past the deadline, no automatic missed fact (the session slice decides)');
  now -= 30 * DAY;

  const o2 = await book();
  const mo2 = recOf(o2).invoice.pay.find((p) => p.method === 'monero');
  await BW.D.claim(BW.D.view(o2).invoice, { method: 'monero', ref: MON.txid, proof: MON.tx_proof }); await W.pump();
  ok(mo2 && SW.D.view(o2).gate.open && BW.D.view(o2).gate.open && SW.D.read().invoices[recOf(o2).key].paid.by === 'proof', 'gate: a Monero txid with its tx proof opens it');

  const o3 = await book();
  seen.set(recOf(o3).invoice.pay.find((p) => p.method === 'monero').addr, { good: true, received: '999999999999', txid: 'ab'.repeat(32), confirmations: 10, unlock_time: 0 });
  now += 120; await SW.D.tick(); await W.pump();
  ok(SW.D.view(o3).gate.open && BW.D.view(o3).gate.open && SW.D.read().invoices[recOf(o3).key].paid.by === 'keeper', 'gate: the keeper\'s Monero poll opens it');
  seen.clear();

  const o4 = await book();
  const ev = fill(STR.event_completed, 'nonce', recOf(o4).invoice.nonce);
  ev.data.object.amount_total = 6000;
  const raw = JSON.stringify(ev), hk = await SW.D.stripeHook(raw, S_.stripeSign(raw, 'whsec_test12345678', now)); await W.pump();
  ok(hk.handled && SW.D.view(o4).gate.open && BW.D.view(o4).gate.open, 'gate: a Stripe webhook opens it', JSON.stringify(hk));

  const o5 = await book('escrow');
  const tx = SW.D.view(o5).escrow?.tx;
  ok(tx && SW.D.view(o5).gate.open === false, 'escrow: a transaction opened, the gate still shut');
  // The hook is unsigned: a hint only; the provider is asked, and the order steps to what it answers.
  const forged = await SW.D.escrowHook(JSON.stringify({ event: 'payment_received', tx })); await W.pump();
  ok(forged.handled === false && SW.D.view(o5).state === 'signed' && !SW.D.view(o5).gate.open, 'gate: an escrow hook the provider does not confirm (not funded there) opens nothing', JSON.stringify(forged));
  escrow.set(tx, 'payment_received');
  await SW.D.escrowHook(JSON.stringify({ event: 'payment_received', tx })); await W.pump();
  ok(SW.D.view(o5).state === 'funded' && SW.D.view(o5).gate.open && BW.D.view(o5).gate.open, 'gate: an escrow provider\'s hook (funded), confirmed by the provider, opens it');
  escrow.set(tx, 'dispute');
  await SW.D.escrowHook(JSON.stringify({ event: 'dispute', tx })); await W.pump();
  ok(SW.D.view(o5).gate.open === false, 'gate: shut again when disputed');
  ok(A.gateOf({ settle: 'prepay', state: 'paid', ag: { body: { deliverable: { kind: 'result' } } } }) === null && A.gateOf(null) === null, 'gateOf: null for anything but a session');

  // ---- refund unused: the buyer's refund invoice for the unused minutes, the seller pays and marks it
  ok(S_.unusedRefund('6000', 30, 180) === '5400' && S_.unusedRefund('6000', 30, 0) === '6000' && S_.unusedRefund('6000', 30, 1800) === '0' && S_.unusedRefund('6000', 30, 99999) === '0' && S_.unusedRefund('999', 7, 1) === '997',
    'refund unused: gross × unused seconds ÷ all seconds, in cents, rounded half up');
  const IBAN = 'DE02120300000000202051';
  const rf = await BW.D.refund(o1, { used_s: 180, pay: [{ method: 'transfer', iban: IBAN }] }); await W.pump();
  const ri = rf.refund.invoice, at = SW.D.view(o1).refund;
  ok(ri.total_gross === '5400' && ri.lines[0].title === 'Refund: Video session, 30 min' && ri.seller.name === 'ben' && ri.buyer.name === 'Ana' && ri.pay[0].iban === IBAN && /1620 s unused of 1800 s/.test(ri.note) && at?.status === 'asked' && at.invoice.nonce === ri.nonce,
    'refund unused: 3 of 30 minutes held: a refund invoice of 54.00 € from the buyer, at the seller as asked', JSON.stringify(ri));
  ok(SW.D.view(o1).state === 'paid' && SW.D.view(o1).gate.open, 'refund unused: the order and its gate as they were');
  ok(await failure(() => BW.D.refund(o1, { pay: [{ method: 'transfer', iban: IBAN }] })) === 'market_state', 'refund: one open at a time');
  ok(await failure(() => SW.D.refunded(o1, { method: 'transfer' })) === 'body' && await failure(() => BW.D.refunded(o1, { method: 'transfer', ref: 'x' })) === 'market_state', 'Mark refunded: a reference needed; the buyer cannot mark it');
  await SW.D.refunded(o1, { method: 'transfer', ref: 'SEPA back 1' }); await W.pump();
  ok(SW.D.view(o1).refund.status === 'refunded' && BW.D.view(o1).refund.status === 'refunded' && BW.D.view(o1).refund.ref === 'SEPA back 1', 'Mark refunded: refunded at both sides, with its reference');
  const rm = await BW.D.refund(o2, { used_s: 900, pay: [{ method: 'monero', addr: MON.subaddress }] }); await W.pump();
  ok(rm.refund.invoice.total_gross === '3000' && rm.refund.invoice.pay[0].amount === '200000000000' && SW.D.view(o2).refund.status === 'asked', 'refund unused: in Monero, the same share of the XMR paid (half: 0.2 XMR); its network fee the seller\'s', JSON.stringify(rm.refund.invoice.pay));
  const o6 = await book();
  ok(await failure(() => BW.D.refund(o6, { pay: [{ method: 'transfer', iban: IBAN }] })) === 'market_state', 'refund: nothing to refund before payment');
  ok(await failure(() => BW.D.refund(o3, { amount: '6001', pay: [{ method: 'transfer', iban: IBAN }] })) === 'body', 'refund: never more than was paid');

  // ================================================================ the live session (session.mjs)
  const ID32 = (n) => n.toString(16).padStart(32, '0');
  const lines = { s: [], b: [] }, sw = new Map();
  const calls = { on: (d) => sw.get(d), set: (d, v) => { if (v === null) sw.delete(d); else sw.set(d, v); } };
  const SSe = SS.makeSessions({ carrier: SW.carrier, deals: SW.D, clock: () => now, onLine: (l) => lines.s.push(l) });
  const BSe = SS.makeSessions({ carrier: BW.carrier, deals: BW.D, clock: () => now, onLine: (l) => lines.b.push(l), calls });
  SW.engines = { [SS.SESSION_LABEL]: SSe }; BW.engines = { [SS.SESSION_LABEL]: BSe };
  const sent = () => W.queue.filter((q) => q.m.label === SS.SESSION_LABEL).map((q) => q.m.content);
  const checkS = (x) => { try { SS.checkSession(x); return 'accepted'; } catch (e) { return e.check; } };
  ok(SS.SESSION_LABEL === 'sigelo-session/0' && SS.TYPS.join() === 'ready,start,used,close' && SS.CLOSES.join() === 'done,refund,expired', 'session: the label sigelo-session/0, four typs, three close reasons');
  ok(checkS({ typ: 'ready', order: 'a'.repeat(16), session: 'b'.repeat(16), minutes: 30, until: 1800000000 }) === 'accepted' && checkS({ typ: 'used', session: 'b'.repeat(16), call: ID32(1), connected_s: 60 }) === 'accepted'
    && [{ typ: 'ready', order: 'a'.repeat(16), session: 'b'.repeat(16), minutes: 30, until: 1800000000, x: 1 }, { typ: 'start', session: 'B'.repeat(16), left_s: 5 }, { typ: 'used', session: 'b'.repeat(16), call: 'c', connected_s: 1 },
      { typ: 'close', session: 'b'.repeat(16), used_s: 1, reason: 'bored' }, { typ: 'hangup', session: 'b'.repeat(16) }, { typ: 'start', session: 'b'.repeat(16), left_s: -1 }].every((x) => checkS(x) === 'session_message'),
    'session: messages checked exactly (an extra member, capitals, a short call id, an unknown reason or typ, a negative count: refused)');
  // ---- paid → ready
  const s1 = await book();
  await SW.D.paid(recOf(s1).invoice.id, { method: 'transfer', ref: 'SEPA s1' }); await W.pump();
  await SSe.tick(); await W.pump();
  const ss = () => SSe.list({ order: s1 }).sessions[0], bs = () => BSe.list({ order: s1 }).sessions[0];
  ok(ss()?.state === 'ready' && bs()?.session === ss().session && bs().minutes === 30 && bs().until === SW.D.view(s1).gate.until && bs().left_s === 1800 && lines.b.some((l) => l.kind === 'session' && l.id === s1 && l.text === 'Session ready · 30 min'),
    'ready: once paid, the seller\'s engine says ready (order, session, minutes, until = the gate\'s); the buyer keeps it, a chat line "Session ready · 30 min"', JSON.stringify(bs()));
  await SSe.tick(); await W.pump();
  ok(SSe.list().sessions.filter((x) => x.order === s1).length === 1 && !sent().length, 'ready: once per order');
  const s6 = await book();
  ok(SSe.list({ order: s6 }).sessions.length === 0 && (await SSe.tick(), await W.pump(), SSe.list({ order: s6 }).sessions.length === 0), 'ready: none for an order not paid (the gate shut)');
  // A ready the buyer has no paid order for: dropped.
  W.queue.push({ to: buyer.did, m: { from: seller.did, name: 'ana', label: SS.SESSION_LABEL, content: { typ: 'ready', order: s6, session: 'f'.repeat(16), minutes: 30, until: now + DAY } } }); await W.pump();
  ok(!BSe.list().sessions.some((x) => x.session === 'f'.repeat(16)), 'ready for an unpaid order: dropped by the buyer');
  // ---- Let Ana call you: the switch on for the window, then as it was
  ok(bs().can_call === false || bs().can_call === null, 'the buyer\'s calls switch for the seller: off (the default)');
  ok(BSe.letCall(bs().session).can_call === true && sw.get(seller.did) === true && bs().let?.until === bs().until, 'Let Ana call you: the switch on until the window ends');
  ok(await failure(() => SSe.letCall(ss().session)) === 'session_state', 'Let … call you: the buyer\'s only');
  // ---- start and the 60 s ring tie
  ok(await failure(() => BSe.start(s1)) === 'session_state', 'Start session: the seller\'s only (the buyer is rung)');
  const st = await SSe.start(s1);
  const stMsg = sent().at(-1);
  ok(st.did === buyer.did && st.left_s === 1800 && stMsg?.typ === 'start' && stMsg.left_s === 1800 && stMsg.session === st.session, 'Start session: start {session, left_s} goes; → the buyer\'s DID for the ordinary Call', JSON.stringify(stMsg));
  await W.pump();
  ok(bs().tie === true && bs().started?.left_s === 1800, 'the buyer: start kept, a ring of the seller tied for 60 s');
  const c1 = ID32(1);
  ok(SSe.callSeen({ id: c1, did: buyer.did, dir: 'out', state: 'calling' }) === ss().session && BSe.callSeen({ id: 'e'.repeat(32), did: seller.did, dir: 'out', state: 'calling' }) === null, 'tie: the seller\'s outgoing call to the buyer; a call the other way is not the buyer\'s');
  now += 30;
  ok(BSe.callSeen({ id: c1, did: seller.did, dir: 'in', state: 'incoming' }) === bs().session && bs().live?.call === c1 && bs().live.base_s === 1800 && bs().tie === false, 'tie: the seller\'s ring 30 s after start, tied to the session at the buyer; the strip starts from 30:00');
  ok(BSe.callSeen({ id: ID32(99), did: seller.did, dir: 'in', state: 'incoming' }) === null, 'tie: one ring a start (the next one is a plain call)');
  // ---- the timer strip: connected seconds only, paused while reconnecting
  const m = new SS.Meter();
  const reads = [[{ id: c1, state: 'connecting', secs: 0 }, false], [{ id: c1, state: 'active', secs: 0 }, false], [{ id: c1, state: 'active', secs: 60 }, false], [{ id: c1, state: 'active', secs: 90 }, true], [{ id: c1, state: 'active', secs: 120 }, true], [{ id: c1, state: 'active', secs: 180 }, false]];
  const counted = reads.map(([v, p]) => m.read(v, p));
  ok(counted.join() === '0,0,60,60,60,120', `the strip's seconds: connected only; the 60 s spent reconnecting not counted (${counted})`);
  ok(new SS.Meter().read({ id: c1, state: 'active', secs: 500 }) === 0 && m.read({ id: ID32(2), state: 'active', secs: 9 }) === 0, 'the strip: the first reading is the start; a new call starts again at zero');
  const so = (l) => SS.stripOf(l);
  ok(so(1680).text === '28:00' && so(1680).phase === 'run' && so(300).phase === 'notice' && so(301).phase === 'run' && so(0).phase === 'up' && so(-20).text === '0:00' && so(-20).phase === 'up',
    'the strip: m:ss left; the notice at 5 minutes left; "Time is up" at zero, never below');
  ok(!Object.keys(SSe).some((k) => /^(hang|end|cut|stop)/i.test(k)) && !/sigelo-call\/0|\/api\/calls\/end/.test(readFileSync(join(HERE, 'session.mjs'), 'utf8')), 'soft end: the session engine has no way to end a call (it never names the call label nor its end route)');
  // ---- a drop at 3 minutes, the counts, Call again
  SSe.callEnded({ did: buyer.did, dir: 'out', text: 'Connection lost · 3:00', call: { id: c1, state: 'lost', secs: 180 } });
  BSe.callEnded({ did: seller.did, dir: 'in', text: 'Connection lost · 3:00', call: { id: c1, state: 'lost', secs: 181 } });
  ok(ss().last?.state === 'lost' && ss().left_s === 1620 && lines.s.at(-1)?.text === '27:00 left', 'a drop at 3:00: the seller\'s card "27:00 left" (its line), the call ended lost', JSON.stringify([ss(), lines.s.at(-1)]));
  await SSe.used({ session: ss().session, call: c1, connected_s: 120 }); await BSe.used({ session: bs().session, call: c1, connected_s: 121 }); await W.pump();
  ok(ss().used_s === 120 && ss().their_s === 121 && bs().used_s === 121 && bs().their_s === 120 && ss().left_s === 1680, 'used: each side\'s own count (the page\'s, reconnecting left out), each keeps the other\'s', JSON.stringify([ss().used_s, ss().their_s, bs().used_s, bs().their_s]));
  ok(await failure(() => SSe.used({ session: ss().session, call: ID32(7), connected_s: 3 })) === 'session_unknown' && await failure(() => SSe.used({ session: ss().session, call: c1, connected_s: -3 })) === 'body', 'used: only for a tied call, whole seconds');
  const st2 = await SSe.start(s1); await W.pump();
  ok(st2.left_s === 1680 && bs().started.left_s === 1680, 'Call again: start with 28:00 left; the buyer\'s strip starts there');
  const c2 = ID32(2);
  SSe.callSeen({ id: c2, did: buyer.did, dir: 'out' }); BSe.callSeen({ id: c2, did: seller.did, dir: 'in' });
  // A page closed mid-call: the host's own count (the Line's) after a minute.
  SSe.callEnded({ did: buyer.did, call: { id: c2, state: 'done', secs: 1500 } }); BSe.callEnded({ did: seller.did, call: { id: c2, state: 'done', secs: 1500 } });
  now += SS.REPORT_S; await SSe.tick(); await BSe.tick(); await W.pump();
  ok(ss().used_s === 1620 && bs().their_s === 1620 && ss().left_s === 180, 'a page that never posted its count: the host\'s own after a minute, told to the other', JSON.stringify(ss()));
  // ---- Add 15 min: a new order of the same listing, the buyer signs and pays, the same session gets its minutes
  ok(ss().add?.minutes === 15 && ss().add.gross === '3000' && ss().add.currency === 'EUR', 'Add 15 min: offered at 30.00 € (60.00 € × 15 ÷ 30)', JSON.stringify(ss().add));
  const ad = await SSe.add(ss().session); await W.pump();
  const bad_ = BW.D.view(ad.id);
  ok(ad.role === 'seller' && ad.ag.body.entry === 'call30' && ad.ag.body.deliverable.minutes === 15 && ad.total_gross === '3000' && ad.add_of === s1 && bad_.role === 'buyer' && bad_.state === 'draft' && bad_.add_of === s1 && bad_.lines[0].title === 'Video session, 30 min · +15 min',
    'Add 15 min: a new order of the same listing (15 min, 30.00 €) at the seller; the buyer keeps its agreement to sign', JSON.stringify([ad.ag?.body, bad_.lines]));
  await BW.D.sign(ad.id); await W.pump();
  await SW.D.paid(recOf(ad.id).invoice.id, { method: 'transfer', ref: 'SEPA add' }); await W.pump();
  await SSe.tick(); await W.pump();
  ok(ss().minutes === 45 && ss().orders.includes(ad.id) && bs().minutes === 45 && bs().session === ss().session && ss().left_s === 1080 && SSe.list({ order: ad.id }).sessions[0]?.session === ss().session,
    'Add 15 min paid: ready again for the same session, 45 min in all (18:00 left)', JSON.stringify([ss().minutes, bs().minutes, ss().left_s]));
  // A stranger's agreement for an add-on: only beside a paid session of that seller.
  ok(await failure(() => BSe.add(bs().session)) === 'session_state', 'Add 15 min: the seller\'s only');
  // ---- close
  ok(await failure(() => BSe.close(bs().session)) === 'session_state', 'close: the seller\'s only');
  await SSe.close(ss().session, 'done'); await W.pump();
  ok(ss().state === 'closed' && bs().state === 'closed' && bs().closed?.reason === 'done' && bs().closed.used_s === 1620 && SW.D.view(s1).held && sw.get(seller.did) === undefined,
    'close done: both closed, the seller\'s count named; the order held; the buyer\'s switch back as it was (off)', JSON.stringify([bs().closed, sw.get(seller.did)]));
  ok(await failure(() => SSe.start(s1)) === 'session_state', 'Start session: none after close');
  // ---- the window ends unused: the seller's close expired, the buyer's missed fact
  const s8 = await book();
  await SW.D.paid(recOf(s8).invoice.id, { method: 'transfer', ref: 'SEPA s8' }); await W.pump(); await SSe.tick(); await W.pump();
  const s9 = await book();
  await SW.D.paid(recOf(s9).invoice.id, { method: 'transfer', ref: 'SEPA s9' }); await W.pump(); await SSe.tick(); await W.pump();
  // s9: the seller rang twice, unanswered.
  for (const n of [11, 12]) {
    await SSe.start(s9); await W.pump();
    const x = BSe.list({ order: s9 }).sessions[0];
    BSe.callSeen({ id: ID32(n), did: seller.did, dir: 'in' }); now += SS.RING_MIN_S; BSe.callEnded({ did: seller.did, call: { id: ID32(n), state: 'missed', secs: 0 } });
    ok(BSe.list({ order: s9 }).sessions[0].rang === n - 10 && x.session, `an unanswered ring of the seller counted (${n - 10})`);
  }
  now += 8 * DAY;
  await BSe.tick(); await W.pump(); await SSe.tick(); await W.pump();
  const b8 = BSe.list({ order: s8 }).sessions[0], b9 = BSe.list({ order: s9 }).sessions[0];
  ok(b8.state === 'missed' && BW.D.view(s8).state === 'missed' && BW.D.view(s8).fact?.body.kind === 'missed' && SW.D.view(s8).state === 'missed', 'the window ended unused: the buyer\'s missed fact (signed, with the payment\'s proof), at the seller too', JSON.stringify([b8.state, BW.D.view(s8).state]));
  ok(b9.state === 'closed' && BW.D.view(s9).state === 'paid' && !BW.D.view(s9).fact, 'the seller rang twice unanswered: no missed fact');
  ok(SSe.list({ order: s8 }).sessions[0].state === 'closed' && SSe.list({ order: s8 }).sessions[0].closed.reason === 'expired' && SSe.list({ order: s9 }).sessions[0].closed.reason === 'expired', 'the seller\'s engine closes it expired at the window\'s end');
  ok(await failure(() => SSe.start(s8)) === 'session_state', 'Start session: none after the window');

  // ================================================================ the missed fact cannot be suppressed by the seller
  const paidS = async (ref) => { const o = await book(); await SW.D.paid(recOf(o).invoice.id, { method: 'transfer', ref }); await W.pump(); await SSe.tick(); await W.pump(); return o; };
  const sOf = (E, o) => E.list({ order: o }).sessions[0];
  const fromSeller = (content) => { W.queue.push({ to: buyer.did, m: { from: seller.did, name: 'ana', label: SS.SESSION_LABEL, content } }); return W.pump(); };
  const q1 = await paidS('SEPA q1'), q2 = await paidS('SEPA q2'), q3 = await paidS('SEPA q3'), q4 = await paidS('SEPA q4'), q5 = await paidS('SEPA q5'), q6 = await paidS('SEPA q6');
  // q1: close done with nothing held, at once.
  await SSe.close(sOf(SSe, q1).session, 'done'); await W.pump();
  ok(sOf(BSe, q1).state === 'closed' && sOf(BSe, q1).closed.used_s === 0, 'a close done with 0 s held: the buyer\'s session ends (closed)');
  // q2: one used with a made-up call id and 1 s.
  await fromSeller({ typ: 'used', session: sOf(SSe, q2).session, call: ID32(4242), connected_s: 1 });
  ok(sOf(BSe, q2).their_s === 0 && Object.keys(BSe.read().sessions[sOf(BSe, q2).session].calls).length === 0, 'a used for a call not tied here: dropped (nothing added, nothing counted)');
  // q3: two rings of a second each (the seller hung up at once).
  for (const n of [31, 32]) { await SSe.start(q3); await W.pump(); BSe.callSeen({ id: ID32(n), did: seller.did, dir: 'in' }); now += 1; BSe.callEnded({ did: seller.did, call: { id: ID32(n), state: 'missed', secs: 0 } }); }
  ok(sOf(BSe, q3).rang === 0, 'two 1-second rings: none counted as a ring the buyer could have answered', sOf(BSe, q3).rang);
  // q4: rings that count: one of RING_MIN_S, one declined at once.
  await SSe.start(q4); await W.pump(); BSe.callSeen({ id: ID32(41), did: seller.did, dir: 'in' }); now += SS.RING_MIN_S - 1; BSe.callEnded({ did: seller.did, call: { id: ID32(41), state: 'no_answer', secs: 0 } });
  ok(sOf(BSe, q4).rang === 0, `a ring of ${SS.RING_MIN_S - 1} s: not counted`);
  await SSe.start(q4); await W.pump(); BSe.callSeen({ id: ID32(42), did: seller.did, dir: 'in' }); now += SS.RING_MIN_S; BSe.callEnded({ did: seller.did, call: { id: ID32(42), state: 'no_answer', secs: 0 } });
  await SSe.start(q4); await W.pump(); BSe.callSeen({ id: ID32(43), did: seller.did, dir: 'in' }); BSe.callEnded({ did: seller.did, call: { id: ID32(43), state: 'declined', secs: 0 } });
  ok(sOf(BSe, q4).rang === 2, `a ring of ${SS.RING_MIN_S} s and one declined: both counted`, sOf(BSe, q4).rang);
  // q5: held honestly, all 30 minutes; the seller closes done.
  now += SS.TIE_S + 1; await SSe.start(q5); await W.pump();
  SSe.callSeen({ id: ID32(51), did: buyer.did, dir: 'out' }); BSe.callSeen({ id: ID32(51), did: seller.did, dir: 'in' });
  SSe.callEnded({ did: buyer.did, call: { id: ID32(51), state: 'done', secs: 1800 } }); BSe.callEnded({ did: seller.did, call: { id: ID32(51), state: 'done', secs: 1800 } });
  await SSe.used({ session: sOf(SSe, q5).session, call: ID32(51), connected_s: 1800 }); await BSe.used({ session: sOf(BSe, q5).session, call: ID32(51), connected_s: 1800 }); await W.pump();
  await SSe.close(sOf(SSe, q5).session, 'done'); await W.pump();
  ok(sOf(BSe, q5).used_s === 1800 && sOf(BSe, q5).their_s === 1800, 'held in full: both counts 30:00');
  // q6: the seller's engine runs first at the window's end (close expired before the buyer's tick).
  now += 8 * DAY;
  await SSe.tick(); await W.pump();
  ok(sOf(BSe, q6).state === 'closed' && sOf(BSe, q6).closed.reason === 'expired', 'the seller\'s close expired came first');
  await BSe.tick(); await W.pump();
  const fact = (o) => BW.D.view(o).state === 'missed' && BW.D.view(o).fact?.body.kind === 'missed';
  for (const [o, why] of [[q1, 'close done with 0 s'], [q2, 'a made-up used'], [q3, 'two 1-second rings'], [q6, 'the seller\'s close expired first']]) {
    ok(fact(o) && sOf(BSe, o).state === 'missed', `missed fact signed despite ${why}`, JSON.stringify([BW.D.view(o).state, sOf(BSe, o).state]));
  }
  ok(!fact(q4) && BW.D.view(q4).state === 'paid' && sOf(BSe, q4).state === 'closed', 'two rings the buyer could have answered: no missed fact');
  ok(!fact(q5) && BW.D.view(q5).state === 'paid' && sOf(BSe, q5).state === 'closed', 'held in full: no missed fact');
  await BSe.tick(); await W.pump();
  ok([q1, q2, q3, q6].every((o) => W.queue.length === 0 && sOf(BSe, o).state === 'missed'), 'judged once: the next tick signs nothing again');
  // ---- the counts: a peer's used never adds an entry; ties stop at CALLS_MAX
  const q7 = await paidS('SEPA q7');
  for (let i = 0; i < 40; i++) await fromSeller({ typ: 'used', session: sOf(SSe, q7).session, call: ID32(7000 + i), connected_s: 5 });
  ok(Object.keys(BSe.read().sessions[sOf(BSe, q7).session].calls).length === 0, 'forty used with new call ids: the buyer\'s file grows by none');
  for (let i = 0; i < 40; i++) { await SSe.start(q7); SSe.callSeen({ id: ID32(8000 + i), did: buyer.did, dir: 'out' }); SSe.callEnded({ did: buyer.did, call: { id: ID32(8000 + i), state: 'no_answer', secs: 0 } }); }
  await W.pump();
  ok(Object.keys(SSe.read().sessions[sOf(SSe, q7).session].calls).length === SS.CALLS_MAX, `forty calls tied: ${SS.CALLS_MAX} kept a session`, Object.keys(SSe.read().sessions[sOf(SSe, q7).session].calls).length);
  // ---- a remote control (chat scope) counts for the buyer only
  const SR = SS.sessionRoutes({ S: SSe }), BR = SS.sessionRoutes({ S: BSe });
  ok(await failure(() => SR['POST /api/sessions/used']({ session: sOf(SSe, q5).session, call: ID32(51), connected_s: 0, as: 'buyer' })) === 'scope' && sOf(SSe, q5).used_s === 1800,
    'a remote control\'s used on the seller\'s side: refused (403 scope), the seller\'s count unchanged');
  ok((await BR['POST /api/sessions/used']({ session: sOf(BSe, q5).session, call: ID32(51), connected_s: 1800, as: 'buyer' })).used_s === 1800 && await failure(() => BR['POST /api/sessions/used']({ session: sOf(BSe, q5).session, call: ID32(51), connected_s: 1, as: 'seller' })) === 'body',
    'the buyer\'s side: a remote control\'s used taken; as only "buyer"');
  await W.pump();
  // ---- Start session refused once the order is refunded
  const q8 = await paidS('SEPA q8');
  await BW.D.refund(q8, { used_s: 0, pay: [{ method: 'transfer', iban: IBAN }] }); await W.pump(); await SW.D.refunded(q8, { method: 'transfer', ref: 'SEPA back q8' }); await W.pump();
  ok(await failure(() => SSe.start(q8)) === 'session_order', 'Start session: refused once the order was refunded');
  // ---- a host restarted mid-call: the live mark cleared, the page's count still taken
  const q9 = await paidS('SEPA q9');
  await SSe.start(q9); await W.pump(); SSe.callSeen({ id: ID32(91), did: buyer.did, dir: 'out' });
  ok(SSe.live()?.order === q9, 'a call live on the seller\'s host');
  const SSr = SS.makeSessions({ carrier: SW.carrier, deals: SW.D, clock: () => now });
  ok(SSr.live() === null && sOf(SSr, q9).last?.state === 'lost', 'restarted: no stale live call (it ended, lost)', JSON.stringify(sOf(SSr, q9).last));
  await SSr.used({ session: sOf(SSr, q9).session, call: ID32(91), connected_s: 240 });
  ok(sOf(SSr, q9).used_s === 240, 'restarted: the page\'s count for that call still taken');
  await SSr.start(q9);
  ok(SSr.callSeen({ id: ID32(92), did: buyer.did, dir: 'out' }) === sOf(SSr, q9).session && SSr.live()?.live?.call === ID32(92), 'restarted: the next call ties and shows its strip');
  SW.engines = { [SS.SESSION_LABEL]: SSe }; await W.pump();
  // ---- an added order paid after the session closed: the session open again with its minutes
  const q10 = await paidS('SEPA q10');
  const ad2 = await SSe.add(sOf(SSe, q10).session); await W.pump(); await BW.D.sign(ad2.id); await W.pump();
  await SSe.close(sOf(SSe, q10).session, 'done'); await W.pump();
  await SW.D.paid(recOf(ad2.id).invoice.id, { method: 'transfer', ref: 'SEPA add2' }); await W.pump(); await SSe.tick(); await W.pump();
  ok(sOf(SSe, q10).state === 'ready' && sOf(SSe, q10).minutes === 45 && sOf(BSe, q10).state === 'ready' && sOf(BSe, q10).minutes === 45 && sOf(BSe, q10).closed === null,
    'Add 15 min paid after close: the session open again at both sides, 45 min (paid time usable)', JSON.stringify([sOf(SSe, q10).state, sOf(BSe, q10).state, sOf(BSe, q10).minutes]));
  ok((await SSe.start(q10)).left_s === 2700, 'reopened: Start session with 45:00 left');
  for (const f of fails) console.log('FAIL ' + f);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
