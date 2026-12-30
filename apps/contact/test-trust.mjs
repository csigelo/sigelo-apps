// SPDX-License-Identifier: AGPL-3.0-only
// The trust score (trust.mjs, market-facts.mjs; design/market.md §8, M5): the formula with fixtures and every cap; the
// signed objects (feedback, a served agreement, facts) refused when forged; ages from first sight, never from a genesis's
// `created`; then, over an in-memory pairing between five identities (a seller, the viewer, two buyers, a buyer's contact):
// the orders kept by real deals engines (settle.mjs, fixtures/deals-world.mjs) and read through their factsSource;
// feedback given once per paid invoice and kept by the seller, served with its catalog; the two-hop ask (a contact's own
// feedback, and its contact's); a seller omitting feedback (the contacts' word still counts); the inputs list; "new".
//   node apps/contact/test-trust.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keygen, sign } from 'sigelo';
import * as T from './trust.mjs';
import { doneOf, hashOf, makeFacts } from './market-facts.mjs';
import * as A from './agreement.mjs';
import { factsOf, stubEscrow } from './settle.mjs';
import { makeWorld } from './fixtures/deals-world.mjs';
import { chainOnly } from './statement.mjs';
import { platform } from './platform-node.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };

const DAY = 86400;
let now = Date.parse('2026-12-01T10:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-trust-test/0 ${l}`).digest());
function agent(label, created = '2026-10-01T00:00:00Z') {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
const id = (a) => ({ secret: a.secret, bundle: a.bundle });
const hex = (n) => createHash('sha256').update(`invoice ${n}`).digest('hex');

// An agreement signed by both, with their chains (as M4 keeps it, design/market.md §2).
function agreement(seller, buyer, { iat = now - 10 * DAY, entry = 'e7k2', settle = 'prepay', status = 'done' } = {}) {
  const body = { v: 'sigelo-agreement/0', listing: 'k/' + '1'.repeat(32), entry, seller: seller.did, buyer: buyer.did, gross: '1890', vat_rate: 7, currency: 'EUR', deliverable: { kind: 'result' }, deadline: iat + 30 * DAY, settle: { kind: settle }, iat };
  return { hash: hashOf(body), body, sigs: { seller: sign(seller.secret, body), buyer: sign(buyer.secret, body) }, bundles: { seller: chainOnly(seller.bundle), buyer: chainOnly(buyer.bundle) }, status };
}
const fact = (buyer, ag, kind) => { const body = { v: 'sigelo-fact/0', kind, agreement: ag.hash, did: buyer.did, iat: now }; return { body, sig: sign(buyer.secret, body), bundle: chainOnly(buyer.bundle) }; };

// ================================================================ the formula (pure), its caps
{
  const z = T.score({ now });
  ok(z.score === 0 && z.known === false && z.inputs.length === 0, '"new": nothing known → 0, known false, no inputs');
  // The example of MARKET.md: known 400 days, catalog 95 days; 4 counterparties (one first 200 days ago); 3 done; 2 feedback,
  // one from a contact; 1 missed under escrow → 20 + 3 + 6 + 6 + 2 + 5 − 5 = 37.
  const ex = T.score({ now, seen: { identity: now - 400 * DAY, catalog: now - 95 * DAY },
    agreements: [{ hash: 'a1', counterparty: 'b1', iat: now - 200 * DAY, done: true }, { hash: 'a2', counterparty: 'b2', iat: now - 20 * DAY, done: true }, { hash: 'a3', counterparty: 'b3', iat: now - 5 * DAY, done: true }, { hash: 'a4', counterparty: 'b4', iat: now - DAY, done: false }],
    feedback: [{ invoice: 'i1', by: 'b1', iat: now, text: 'good', hop: 0 }, { invoice: 'i2', by: 'b2', iat: now, text: 'fine', hop: 1 }], missed: [{ agreement: 'a4', escrow: true }] });
  ok(ex.score === 37 && JSON.stringify(ex.parts) === JSON.stringify({ A: 20, C: 3, P: 6, D: 6, F: 2, T: 5, M: 5 }), 'the worked example: 20 + 3 + 6 + 6 + 2 + 5 − 5 = 37', JSON.stringify(ex.parts));
  // A: 2 per 30 days (whole days, floored), cap 20; C: 1 per 30 days, cap 10.
  const a = (d) => T.score({ now, seen: { identity: now - d * DAY } }).parts.A, c = (d) => T.score({ now, seen: { catalog: now - d * DAY } }).parts.C;
  ok(a(14) === 0 && a(15) === 1 && a(30) === 2 && a(299) === 19 && a(300) === 20 && a(3000) === 20, 'A: ⌊2·days/30⌋, cap 20', [a(14), a(15), a(30), a(299), a(300), a(3000)].join());
  ok(c(29) === 0 && c(30) === 1 && c(299) === 9 && c(300) === 10 && c(9000) === 10, 'C: ⌊days/30⌋, cap 10');
  ok(T.score({ now, seen: { identity: now + DAY } }).parts.A === 0, 'A: a first sight in the future counts nothing');
  // P: 1 a counterparty, 3 when its first agreement is older than 180 days; each counterparty once; cap 25.
  const P = (l) => T.score({ now, agreements: l }).parts.P;
  ok(P([{ hash: 'x', counterparty: 'b', iat: now - 180 * DAY }]) === 1 && P([{ hash: 'x', counterparty: 'b', iat: now - 181 * DAY }]) === 3, 'P: 1, or 3 past 180 days');
  ok(P([{ hash: 'x', counterparty: 'b', iat: now - DAY }, { hash: 'y', counterparty: 'b', iat: now - 200 * DAY }]) === 3, 'P: a counterparty once, by its first agreement');
  ok(P(Array.from({ length: 30 }, (_, i) => ({ hash: `h${i}`, counterparty: `b${i}`, iat: now - DAY }))) === 25 && P(Array.from({ length: 9 }, (_, i) => ({ hash: `h${i}`, counterparty: `b${i}`, iat: now - 400 * DAY }))) === 25, 'P: cap 25');
  // D: 2 each, cap 20; an agreement counted once by its hash.
  const D = (n, dup = false) => T.score({ now, agreements: Array.from({ length: n }, (_, i) => ({ hash: dup ? 'same' : `h${i}`, counterparty: 'b', iat: now, done: true })) }).parts.D;
  ok(D(3) === 6 && D(10) === 20 && D(15) === 20 && D(5, true) === 2, 'D: 2 each, cap 20, once per agreement');
  // F: 1 each (once per invoice), cap 10; T: 5 each from a contact or theirs, cap 15.
  const fb = (n, hop = 0, dup = false) => Array.from({ length: n }, (_, i) => ({ invoice: dup ? 'one' : `i${i}`, by: `b${i}`, iat: now, text: 't', hop }));
  ok(T.score({ now, feedback: fb(12) }).parts.F === 10 && T.score({ now, feedback: fb(4, 0, true) }).parts.F === 1, 'F: 1 each, cap 10, once per invoice');
  ok(T.score({ now, feedback: fb(2, 1) }).parts.T === 10 && T.score({ now, feedback: fb(5, 2) }).parts.T === 15 && T.score({ now, feedback: fb(3, 0) }).parts.T === 0, 'T: 5 each from a contact (hop 1) or theirs (hop 2), cap 15; strangers none');
  const both = T.score({ now, feedback: [{ invoice: 'i', by: 'b', iat: now, text: 't', hop: 0 }, { invoice: 'i', by: 'b', iat: now, text: 't', hop: 1 }] });
  ok(both.parts.F === 1 && both.parts.T === 5, 'one invoice served by the seller and told by a contact: F once, T once');
  // M: 10 each, 5 under escrow; the total never below 0 nor above 100.
  ok(T.score({ now, missed: [{ agreement: 'a', escrow: false }, { agreement: 'b', escrow: true }, { agreement: 'b', escrow: true }] }).parts.M === 15, 'M: 10, 5 under escrow, once per agreement');
  ok(T.score({ now, seen: { identity: now - 60 * DAY }, missed: [{ agreement: 'a', escrow: false }] }).score === 0, 'a missed delivery: never below 0');
  const max = T.score({ now, seen: { identity: now - 9999 * DAY, catalog: now - 9999 * DAY }, agreements: Array.from({ length: 20 }, (_, i) => ({ hash: `h${i}`, counterparty: `b${i}`, iat: now - 999 * DAY, done: true })), feedback: fb(20, 1) });
  ok(max.score === 100 && max.parts.A + max.parts.C + max.parts.P + max.parts.D + max.parts.F + max.parts.T === 100, 'every cap full: 20 + 10 + 25 + 20 + 10 + 15 = 100', JSON.stringify(max.parts));
  ok(ex.inputs.filter((r) => r.part === 'P').length === 4 && ex.inputs.find((r) => r.part === 'M').points === -5 && ex.inputs.every((r) => Number.isSafeInteger(r.points)), 'inputs: one row per object, M negative, whole numbers only');
  ok(T.HARD_PARTS === 'Age and your contacts\' word are the hard parts; counted orders can be bought.', 'the inputs screen\'s sentence');
}

// ================================================================ signed objects
const S = agent('seller'), V = agent('viewer'), B1 = agent('buyer1'), B2 = agent('buyer2'), K2 = agent('buyer2-contact'), X = agent('stranger');
{
  const f = T.signFeedback(id(B1), { invoice: hex(1), to: S.did, text: '  Quick and as described.  ' }, now);
  const c = T.checkFeedback(f, now);
  ok(c.by === B1.did && c.to === S.did && c.text === 'Quick and as described.' && c.invoice === hex(1) && c.agreement === null, 'feedback: signed by the buyer, checked offline', JSON.stringify(c));
  ok(checkOf(() => T.checkFeedback({ ...f, body: { ...f.body, text: 'Changed.' } }, now)) === 'feedback_sig', 'feedback: text changed after signing → feedback_sig');
  ok(checkOf(() => T.checkFeedback({ ...f, bundle: chainOnly(X.bundle) }, now)) === 'feedback_sig', 'feedback: another identity\'s bundle → feedback_sig');
  ok(checkOf(() => T.signFeedback(id(B1), { invoice: hex(1), to: S.did, text: 'x'.repeat(281) }, now)) === 'feedback_text' && checkOf(() => T.signFeedback(id(B1), { invoice: hex(1), to: S.did, text: 'bidi \u202e' }, now)) === 'feedback_text', 'feedback: ≤ 280 characters, no bidi');
  ok(checkOf(() => T.checkFeedback(T.signFeedback(id(S), { invoice: hex(1), to: S.did, text: 'I am great' }, now), now)) === 'feedback_self', 'feedback about oneself → feedback_self');
  ok(checkOf(() => T.checkFeedback({ ...f, extra: 1 }, now)) === 'feedback_format', 'feedback: another key → feedback_format');
  const ag = agreement(S, B1);
  ok(JSON.stringify(T.checkAgreement(ag, now)) === JSON.stringify({ hash: ag.hash, seller: S.did, buyer: B1.did, iat: ag.body.iat, escrow: false }), 'agreement: both signatures checked against the chains it carries');
  ok(T.checkAgreement({ ...ag, sigs: { seller: ag.sigs.seller, buyer: sign(X.secret, ag.body) } }, now) === null && T.checkAgreement({ ...ag, body: { ...ag.body, gross: '1' } }, now) === null, 'agreement: a forged buyer, or a changed body → not counted');
  ok(T.checkFact(fact(B1, ag, 'missed'), T.checkAgreement(ag, now), now) === 'missed' && T.checkFact(fact(X, ag, 'missed'), T.checkAgreement(ag, now), now) === null, 'fact: by the agreement\'s buyer only');
  ok(T.aboutOf(S.did) !== T.aboutOf(V.did) && /^[0-9a-f]{64}$/.test(T.aboutOf(S.did)), 'the ask names a hash, not the DID');
}

// ================================================================ five identities over an in-memory pairing
const dir = mkdtempSync(join(tmpdir(), 'sigelo-trust-'));
const all = [S, V, B1, B2, K2];
// Who is whose contact: V–B1 (V's contact bought from S), B1–S, B2–S, B2–K2, V–B2? no: B2 is not V's contact, K2 is B2's.
const pairs = [[V, B1], [B1, S], [B2, S], [B2, K2], [V, K2]];
const queues = new Map(all.map((a) => [a.did, []]));
const contactsOf = (a) => pairs.filter((p) => p.includes(a)).map((p) => (p[0] === a ? p[1] : p[0])).map((c) => ({ did: c.did, name: c.label, chain: [c.did], revoked: false, tier: 'friend', re_pair: null, ours: false }));
let sent = [];
function carrierOf(a) {
  return { statePath: join(dir, `${a.label}.carrier.json`), clock: () => now, platform, identity: () => id(a), contacts: () => ({ contacts: contactsOf(a) }),
    takeTrust: () => queues.get(a.did).splice(0),
    send: async (to, content, { label, internal }) => {
      if (internal === undefined) throw new Error('sent without TRUST_SEND');
      if (!contactsOf(a).some((c) => c.did === to)) throw Object.assign(new Error('not a contact'), { check: 'unknown' });
      sent.push({ from: a.label, to, label, typ: content.typ ?? 'feedback' });
      queues.get(to).push({ from: a.did, name: a.label, current_did: a.did, label, content: JSON.parse(JSON.stringify(content)), iat: now, received: now });
      return { status: 'sent' };
    } };
}
// The orders: real deals engines (settle.mjs) over an in-memory pairing (fixtures/deals-world.mjs); trust and rental read
// them through each engine's factsSource, as the page and the watcher hand it.
const esc = stubEscrow({ tx_prefix: 'esc-', url: 'https://www.escrow.com/transaction/' });
const W = makeWorld({ dir, clock: () => now });
const SVC = [{ id: 'e7k2', kind: 'offer', cat: 'unspsc:81111500', title: 'Code review', gross: '1890', vat_rate: 7, unit: 'task', settle: ['prepay', 'escrow'] },
  { id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece', settle: ['prepay', 'on_delivery'] }];
W.add(S, { entries: SVC, settings: { escrow: { provider: 'escrow.com' } }, providers: { escrow: esc } });
for (const a of [V, B1, B2, K2, X]) W.add(a);
const factsOf_ = (a) => makeFacts({ source: W.of(a).D.factsSource });
const trustOf = (a) => T.makeTrust({ carrier: carrierOf(a), facts: factsOf_(a) });
const [tS, tV, tB1, tB2, tK2] = all.map(trustOf);
const at = async (t, fn) => { const keep = now; now = t; try { return await fn(); } finally { now = keep; } };
{
  // The seller's orders: B1's accepted 200 days ago, B2's delivered lately (not accepted), X's paid; one more from B1 below.
  const o1 = await at(now - 200 * DAY, () => W.service(S, B1, 'e7k2'));
  const o2 = await at(now - 3 * DAY, () => W.service(S, B2, 'e7k2', { accept: false }));
  const o3 = await at(now - DAY, () => W.service(S, X, 'e7k2', { deliver: false }));
  const FS = factsOf_(S), ags = FS.agreements(), a1 = ags.find((a) => a.order === o1);
  ok(ags.length === 3 && FS.invoices().length === 3 && FS.invoices().every((i) => i.status === 'paid' && i.seller === S.did) && a1.status === 'done' && a1.accepted?.body.v === 'sigelo-accepted/0'
    && ags.find((a) => a.order === o2).status === 'delivered' && ags.find((a) => a.order === o3).status === 'paid', 'the adapter over the deals engine: 3 agreements (done and accepted, delivered, paid), 3 paid invoices',
  JSON.stringify(ags.map((a) => [a.status, Boolean(a.accepted)])));
  const fb_ = makeFacts({ carrier: carrierOf(S) });
  ok(JSON.stringify(fb_.agreements().map((a) => a.hash).sort()) === JSON.stringify(ags.map((a) => a.hash).sort()) && fb_.invoices().length === 3, 'without an engine: the same rows from <base>.deals.json (settle.mjs factsOf)');
  ok(makeFacts({ carrier: carrierOf(V) }).agreements().length === 0, 'the adapter: no orders, nothing');
  const fx = JSON.parse(readFileSync(join(HERE, 'fixtures', 'market-deals-v0.json'), 'utf8'));
  const Fx = makeFacts({ source: () => factsOf(fx.file, fx.did) });
  const fxA = Fx.agreements(), fxI = Fx.invoices();
  ok(fxA.length === 2 && fxA.some((a) => doneOf(a) && a.accepted?.body.v === 'sigelo-accepted/0') && fxA.some((a) => a.status === 'missed') && Fx.facts().length === 1 && Fx.facts()[0].body.kind === 'missed'
    && fxI.some((i) => i.agreement === null && i.state === 'done' && i.status === 'paid') && fxI.every((i) => i.seller === fx.did), 'the committed deals file (fixtures/market-deals-v0.json, gen-market-deals.mjs): done by acceptance, missed with its fact, goods without an agreement', JSON.stringify(fxA.map((a) => a.status)));

  // "new": the viewer has seen nothing of the seller.
  ok(tV.of(S.did).known === false && tV.of(S.did).score === 0, 'the viewer, before anything: "new"');

  // Feedback: B1 gives it once per paid invoice; the seller keeps it; a second is refused; an unpaid or foreign invoice too.
  ok(tB1.open(S.did).length === 1 && tB1.open(S.did)[0].feedback === null && tB1.open(S.did)[0].agreement === a1.hash, 'open: the paid invoice waits for feedback, naming its agreement');
  const i1 = tB1.open(S.did)[0].invoice;
  const g = await tB1.give({ invoice: i1, text: 'Roasted the day before, as promised.' });
  ok(g.to === S.did && sent.at(-1).label === T.FEEDBACK_LABEL, 'give: signed and sent to the seller over the pairing');
  ok(await failure(() => tB1.give({ invoice: i1, text: 'again' })) === 'feedback_exists', 'one per invoice: feedback_exists');
  ok(await failure(() => tB1.give({ invoice: hex(9), text: 'no' })) === 'feedback_invoice', 'an invoice that is not paid and yours: feedback_invoice');
  ok(await failure(() => tB1.give({ invoice: i1.replace(/^./, i1[0] === 'f' ? 'e' : 'f'), text: 'x' })) === 'feedback_invoice', 'any other hash: feedback_invoice');
  await tB2.give({ invoice: tB2.open(S.did)[0].invoice, text: 'Fine.' });
  const h = await tS.handle();
  ok(h.feedback === 2 && Object.keys(JSON.parse(readFileSync(tS.file, 'utf8')).got).length === 2, 'the seller keeps both', JSON.stringify(h));
  // A forged one (B2 sends feedback signed by X): dropped.
  queues.get(S.did).push({ from: B2.did, label: T.FEEDBACK_LABEL, content: T.signFeedback(id(X), { invoice: hex(7), to: S.did, text: 'fake' }, now) });
  ok((await tS.handle()).dropped === 1, 'feedback not signed by its sender: dropped');

  // Served with the catalog: the feedback, and the agreement each names (with its accepted signature).
  const ev = tS.serve();
  ok(ev.v === T.TRUST_V && ev.feedback.length === 2 && ev.agreements.length === 2 && ev.facts.length === 1 && ev.facts[0].body.v === 'sigelo-accepted/0' && !JSON.stringify(ev).includes(X.did), 'served: the feedback, the agreements it names (X\'s, unnamed, stays private), a1\'s accepted signature');
  // A second order of B1's, accepted, its feedback naming it.
  const o4 = await at(now - 2 * DAY, () => W.service(S, B1, 'e7k2'));
  await tB1.give({ invoice: tB1.open(S.did).find((i) => i.feedback === null).invoice, text: 'Second order, same quality.' });
  await tS.handle();
  const ev2 = tS.serve();
  ok(ev2.feedback.length === 3 && ev2.agreements.length === 3 && ev2.facts.length === 2 && factsOf_(S).agreements().find((a) => a.order === o4)?.status === 'done', 'served: each agreement named by its buyer\'s feedback, with its accepted signature', JSON.stringify({ f: ev2.feedback.length, a: ev2.agreements.length, x: ev2.facts.length }));
  // A forged acceptance (by the seller, or a sigelo-fact/0 "accepted" of the old assumed shape): not done.
  const g2 = T.checkAgreement(ev2.agreements[0], now), acc = ev2.facts.find((f) => f.body.agreement === g2.hash);
  ok(T.checkFact(acc, g2, now) === 'accepted' && T.checkFact({ ...acc, ...A.signed(S, acc.body) }, g2, now) === null && T.checkFact(fact(B1, { hash: g2.hash }, 'accepted'), g2, now) === null, 'accepted: the buyer\'s sigelo-accepted/0 only');

  // The viewer fetches the catalog (market.mjs: T.took): seen now, the evidence kept.
  tV.took(S.did, ev2);
  const v1 = tV.of(S.did);
  // Only what the viewer's contact B1 vouches for counts, once per part: F 1, T 5, P 1 (its age from this device's first
  // sight, not the 200 days its iat says), D 2. B2 is nobody the viewer knows: its feedback and agreement shown at 0.
  ok(v1.parts.F === 1 && v1.parts.T === 5 && v1.parts.P === 1 && v1.parts.D === 2 && v1.parts.A === 0 && v1.score === 9, 'from the served evidence: what the viewer\'s contact vouches for, once per part (F 1, T 5, P 1, D 2) → 9', JSON.stringify(v1.parts));
  ok(v1.inputs.some((r) => r.part === 'F' && r.by === B2.did && r.points === 0 && r.voucher === null) && v1.inputs.some((r) => r.part === 'P' && r.counterparty === B2.did && r.points === 0), 'served by the seller, signed by a stranger: shown, 0 points');
  ok(v1.known === true && v1.inputs.some((r) => r.part === 'T' && r.by === B1.did && r.by_name === 'buyer1' && r.hop === 1), 'inputs: the contact\'s feedback named, hop 1');
  // Goods (no agreement): B2's coffee, prepay, shipped and received: an order all the same (D, P) in B2's own record.
  const og = await W.of(B2).D.order({ to: S.did, lines: [{ entry: 'beans', qty: 1 }], settle: 'prepay', draft: false });
  await W.pump();
  await W.of(S).D.paid(W.of(S).D.view(og.id).invoice_doc.id, { method: 'transfer', ref: 'SEPA goods' }); await W.pump();
  await W.of(S).D.ship(og.id, { carrier: 'DHL' }); await W.pump(); await W.of(B2).D.received(og.id); await W.pump();
  const gi = factsOf_(B2).invoices().find((i) => i.order === og.id), mineB2 = tB2.of(S.did);
  ok(gi?.agreement === null && gi.state === 'done' && gi.status === 'paid' && mineB2.inputs.some((r) => r.part === 'D' && r.order === og.id) && mineB2.inputs.some((r) => r.part === 'D' && r.order === undefined) && mineB2.parts.D === 4,
    'goods without an agreement count by their invoice: done (D 2), beside B2\'s delivered and paid service (D 2)', JSON.stringify([gi, mineB2.parts]));

  // The two-hop ask: K2 is the viewer's contact and B2's; B2 bought from S. K2 asks first (B2 answers), then the viewer asks.
  const k = await tK2.ask(S.did);
  ok(k.asked === 2 && sent.filter((x) => x.label === T.FEEDBACK_ASK_LABEL && x.typ === 'ask').every((x) => x.from === 'buyer2-contact'), 'K2 asks its contacts (not quiet), the subject as a hash', JSON.stringify(k));
  ok(!JSON.stringify(sent.filter((x) => x.typ === 'ask')).includes(S.did), 'an ask never carries the DID');
  await tB2.handle(); await tV.handle(); await tK2.handle();
  ok(tK2.of(S.did).parts.T === 5, 'K2 counts B2\'s feedback: its contact\'s word (T 5)');
  const r = await tV.ask(S.did);
  ok(r.asked === 2, 'the viewer asks its two contacts');
  await tB1.handle(); await tK2.handle(); await tV.handle();
  const v2 = tV.of(S.did);
  ok(v2.parts.T === 10 && v2.parts.F === 2 && v2.inputs.some((x) => x.part === 'T' && x.hop === 2 && x.by === B2.did && x.via_name === 'buyer2-contact' && x.points === 5), 'two hops: B2\'s feedback through K2 counts once (theirs, hop 2): T 5 + 5, F 1 + 1', JSON.stringify(v2.parts));
  ok((await tV.ask(S.did)).cached === true, 'asked again within a day: the answers kept, no new ask');

  // A seller omitting feedback: serves none; the contacts' word stays.
  tV.took(S.did, { v: T.TRUST_V, feedback: [], agreements: [], facts: [] });
  const v3 = tV.of(S.did);
  ok(v3.parts.T === 10 && v3.parts.F === 2 && v3.parts.D === 0 && v3.parts.P === 0, 'a seller omitting feedback: what it hid from its own answer still comes from the viewer\'s contacts (F 2, T 10); its orders unproven (P 0, D 0)', JSON.stringify(v3.parts));
  // A missed delivery reported by a contact: B1's escrow order, funded, nothing by the deadline: B1's app signs missed → −5.
  W.of(S).D.setSettings({ deadline_days: 1 });
  const o5 = await at(now - 2 * DAY, async () => {
    const o = await W.of(B1).D.order({ to: S.did, lines: [{ entry: 'e7k2', qty: 1 }], settle: 'escrow', draft: false }); await W.pump();
    await W.of(B1).D.sign(o.id); await W.pump();
    const iv = W.of(B1).D.view(o.id).invoice_doc;
    await W.of(B1).D.claim(iv.nonce, { method: 'escrow', ref: iv.pay[0].tx }); await W.pump();
    esc.set(iv.pay[0].tx, 'payment_received'); now += 61; await W.of(S).D.tick(); await W.pump();
    return o.id;
  });
  W.of(S).D.setSettings({ deadline_days: 14 });
  await W.of(B1).D.tick(); await W.pump();
  ok(W.of(B1).D.view(o5).state === 'missed' && W.of(S).D.view(o5).state === 'missed' && factsOf_(B1).facts().length === 1 && factsOf_(B1).facts()[0].body.proof.method === 'escrow',
    'escrow funded, nothing by the deadline: missed at both; B1 holds its signed fact, the escrow payment its proof', JSON.stringify([W.of(B1).D.view(o5).state, W.of(S).D.view(o5).state]));
  now += DAY + 1;
  await tV.ask(S.did); await tB1.handle(); await tK2.handle(); await tV.handle();
  const v4 = tV.of(S.did);
  ok(v4.parts.M === 5 && v4.inputs.some((x) => x.part === 'M' && x.escrow === true && x.via_name === 'buyer1'), 'missed under escrow, from a contact: M 5 (the seller\'s own signature, the buyer\'s fact)', JSON.stringify(v4.parts));
  // B1's own view of S: its own missed (local, trusted as kept) counts 5.
  ok(tB1.of(S.did).parts.M === 5, 'the buyer\'s own record: missed under escrow, M 5');

  // Ages: first sight, the earliest of the viewer's and its contacts'; a backdated genesis buys nothing.
  const old = agent('old-genesis', '2001-01-01T00:00:00Z');
  ok(tV.of(old.did).parts.A === 0, 'a genesis claiming 2001: A 0 (created is self-asserted, SPEC §4)');
  now += 90 * DAY;
  const v5 = tV.of(S.did);
  ok(v5.parts.A === 6 && v5.parts.C === 3, 'ninety-odd days after first sight: A 6, C 3', JSON.stringify(v5.parts));
  ok(v5.inputs.find((x) => x.part === 'A').days >= 90, 'inputs: the age in days');
  // A request seen (market_request): the requester's age starts then.
  tS.saw(B2.did);
  ok(JSON.parse(readFileSync(tS.file, 'utf8')).seen[B2.did].identity === now, 'saw: a requester\'s first sight kept');
}
rmSync(dir, { recursive: true, force: true });

// ================================================================ what costs nothing counts nothing
{
  const d2 = mkdtempSync(join(tmpdir(), 'sigelo-trust-sybil-'));
  const seller = agent('sybil-seller'), viewer = agent('sybil-viewer'), friend = agent('sybil-friend'), friend2 = agent('sybil-friend2');
  const sent2 = [], inbox = [];
  const mk = (contacts) => T.makeTrust({ carrier: { statePath: join(d2, `v${contacts.length}-${Math.random().toString(16).slice(2)}.json`), clock: () => now, platform, identity: () => id(viewer),
    contacts: () => ({ contacts: contacts.map((c) => ({ did: c.did, name: c.label, chain: [c.did], tier: 'friend' })) }), send: async (to, content) => { sent2.push({ to, content }); }, takeTrust: () => inbox.splice(0) }, facts: { agreements: () => [], invoices: () => [], facts: () => [] } });
  // 25 identities made offline: agreements backdated 700 days, accepted, feedback on invoices never issued.
  const feedback = [], agreements = [], facts = [];
  for (let i = 0; i < 25; i++) {
    const sy = agent(`sybil${i}`), ag = agreement(seller, sy, { iat: now - 700 * DAY });
    agreements.push(ag);
    const ab = { v: 'sigelo-accepted/0', did: sy.did, agreement: ag.hash, sha256: null, iat: now };
    facts.push({ body: ab, sig: sign(sy.secret, ab), bundle: chainOnly(sy.bundle) });
    feedback.push(T.signFeedback(id(sy), { invoice: hex(`never ${i}`), agreement: ag.hash, to: seller.did, text: 'great' }, now));
  }
  const V1 = mk([]);
  V1.took(seller.did, { v: T.TRUST_V, feedback, agreements, facts });
  const r1 = V1.of(seller.did);
  ok(r1.score === 0 && r1.parts.P === 0 && r1.parts.D === 0 && r1.parts.F === 0 && r1.inputs.length >= 75 && r1.known === false, 'a seller\'s own Sybils (offline identities, backdated agreements, feedback on made-up invoices): shown, scored 0', JSON.stringify(r1.parts));
  // One of them a contact of the viewer: counted once per part, its age from first sight (P 1, not 3).
  const contactSy = agent('sybil0');
  const V2 = mk([contactSy]);
  V2.took(seller.did, { v: T.TRUST_V, feedback, agreements, facts });
  const r2 = V2.of(seller.did);
  ok(r2.parts.P === 1 && r2.parts.D === 2 && r2.parts.F === 1 && r2.parts.T === 5 && r2.score === 9, 'one of them a contact of yours: P 1 (first seen now, its iat 700 days back ignored), D 2, F 1, T 5', JSON.stringify(r2.parts));
  now += 181 * DAY;
  V2.took(seller.did, { v: T.TRUST_V, feedback, agreements, facts });
  ok(V2.of(seller.did).parts.P === 3, 'the same agreement held 181 days on this device: P 3');
  now -= 181 * DAY;

  // Missed facts: the buyer's own word of a payment counts nothing; the seller's receipt for that agreement counts, once per buyer.
  const buyer = friend;
  const answer = async (V, from, fs, extra = {}) => {
    await V.ask(seller.did);
    const ask = sent2.filter((x) => x.to === from.did && x.content.typ === 'ask').at(-1).content;
    inbox.push({ label: T.FEEDBACK_ASK_LABEL, from: from.did, content: { typ: 'answer', id: ask.id, about: ask.about, feedback: [], facts: fs, ...extra } });
    await V.handle();
  };
  const missedWith = (b, ag, proof) => { const body = A.missedBody({ did: b.did, agreement: ag.hash, proof, iat: now }); return { fact: { body, sig: sign(b.secret, body), bundle: chainOnly(b.bundle) }, agreement: { body: ag.body, sigs: ag.sigs, bundles: ag.bundles } }; };
  const ags = Array.from({ length: 8 }, (_, i) => agreement(seller, buyer, { iat: now - DAY - i }));
  const V3 = mk([buyer]);
  await answer(V3, buyer, ags.map((ag) => missedWith(buyer, ag, { method: 'transfer', ref: 'never paid' })));
  ok(V3.of(seller.did).parts.M === 0, 'eight missed facts over agreements never paid (the buyer\'s word only): M 0', JSON.stringify(V3.of(seller.did).parts));
  const receipt = (ag) => A.signed(id(seller), A.receiptBody({ did: seller.did, order: '0'.repeat(16), invoice: 'INV-000001', agreement: ag.hash, method: 'transfer', ref: 'SEPA', total_gross: ag.body.gross, currency: 'EUR', iat: now }));
  const V4 = mk([buyer]);
  await answer(V4, buyer, ags.slice(0, 3).map((ag) => missedWith(buyer, ag, receipt(ag))));
  const r4 = V4.of(seller.did);
  ok(r4.parts.M === 10 && r4.inputs.filter((x) => x.part === 'M').length === 3, 'paid (the seller\'s receipt naming each agreement): missed counts, once per buyer (M 10 of three)', JSON.stringify(r4.parts));
  const V5 = mk([buyer]);
  await answer(V5, buyer, [missedWith(buyer, ags[0], receipt(ags[1]))]);
  ok(V5.of(seller.did).parts.M === 0, 'a receipt for another agreement: not this one\'s payment, M 0');

  // Ages: one contact's word alone backdates nothing; two contacts: the later of their two dates.
  const V6 = mk([friend, friend2]);
  await V6.ask(seller.did);
  for (const [f, v] of [[friend, now - 400 * DAY]]) { const ask = sent2.filter((x) => x.to === f.did && x.content.typ === 'ask').at(-1).content; inbox.push({ label: T.FEEDBACK_ASK_LABEL, from: f.did, content: { typ: 'answer', id: ask.id, about: ask.about, feedback: [], facts: [], seen: v, catalog_seen: v } }); }
  await V6.handle();
  ok(V6.of(seller.did).parts.A === 0 && V6.of(seller.did).parts.C === 0, 'one contact says it saw them 400 days ago: A 0, C 0 (one word alone)', JSON.stringify(V6.of(seller.did).parts));
  { const ask = sent2.filter((x) => x.to === friend2.did && x.content.typ === 'ask').at(-1).content; inbox.push({ label: T.FEEDBACK_ASK_LABEL, from: friend2.did, content: { typ: 'answer', id: ask.id, about: ask.about, feedback: [], facts: [], seen: now - 60 * DAY } }); }
  await V6.handle();
  const r6 = V6.of(seller.did);
  ok(r6.parts.A === 4 && r6.parts.C === 0 && r6.inputs.find((x) => x.part === 'A').by === friend2.did, 'a second contact saw them 60 days ago: A from the later of the two (60 days: 4)', JSON.stringify(r6.parts));

  // The seller keeps at most GOT_PER_SENDER feedback of one sender.
  const St = T.makeTrust({ carrier: { statePath: join(d2, 'seller.json'), clock: () => now, platform, identity: () => id(seller), contacts: () => ({ contacts: [{ did: friend.did, name: 'f', chain: [friend.did], tier: 'friend' }] }), send: async () => {}, takeTrust: () => inbox.splice(0) }, facts: { agreements: () => [], invoices: () => [], facts: () => [] } });
  for (let i = 0; i < T.GOT_PER_SENDER + 5; i++) inbox.push({ label: T.FEEDBACK_LABEL, from: friend.did, content: T.signFeedback(id(friend), { invoice: hex(`flood ${i}`), to: seller.did, text: 'x' }, now) });
  const h2 = await St.handle();
  ok(h2.feedback === T.GOT_PER_SENDER, `the seller keeps at most ${T.GOT_PER_SENDER} feedback from one sender`, JSON.stringify(h2));
  rmSync(d2, { recursive: true, force: true });
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
