// SPDX-License-Identifier: AGPL-3.0-only
// Agent rental (rental.mjs, design/market.md §9, M6): the specialist is one of the seller's own agents, kept off the
// catalog; a paid task links it to the buyer for link_days (link.mjs link, purpose "<entry> <agreement>"); per hour, a
// block per paid invoice, linked for exactly its hours (until), ended at its end, the next invoice asked for then and
// not past the deadline; a block paid early starts when the one before ends; the buyer's side lets that seller's
// introductions in. First over rows in market-facts.mjs's shapes, then end to end over two deals engines (settle.mjs,
// fixtures/deals-world.mjs): an hour block paid, linked, ended, its next invoice issued by the seller's engine, paid, linked.
// The link is the delivery (design/market.md §7): each block whose link the buyer saw up is done at its end at both sides,
// never missed (the deadline passing mid-block included); one whose link never came up within 24 h of payment is missed
// (the buyer's signed fact); trust D counts each done block. link.mjs's functions recorded.
//   node apps/contact/test-rental.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keygen } from 'sigelo';
import * as R from './rental.mjs';
import { hashOf, makeFacts } from './market-facts.mjs';
import { makeWorld } from './fixtures/deals-world.mjs';
import { MsgError } from './kdf.mjs';
import { platform } from './platform-node.mjs';

let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const DAY = 86400, HOUR = 3600;
let now = Date.parse('2026-12-01T10:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-rental-test/0 ${l}`).digest());
const agent = (label) => { const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) }); return { label, did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }; };
const S = agent('seller'), SPEC = agent('specialist'), B = agent('buyer'), B2 = agent('buyer2');

// ---- the pure parts: blocks and their schedule
{
  const inv = (h, paid_at, qty, status = 'paid', block) => ({ hash: h, status, paid_at, lines: [{ entry: 'svc1', qty }, { entry: 'other', qty: 9 }], ...(block !== undefined && { block }) });
  const bl = R.blocksOf([inv('b', now + 10, 3), inv('a', now, 2), inv('c', now + 20, 4, 'issued'), inv('d', now + 30, 0)], 'svc1');
  ok(JSON.stringify(bl.map((x) => [x.block, x.hours])) === '[[0,2],[1,3]]', 'blocksOf: paid invoices in payment order, their hours of this entry; unpaid and empty ones none', JSON.stringify(bl));
  const sc = R.scheduleOf([{ block: 0, hours: 2, paid_at: now }, { block: 1, hours: 3, paid_at: now + HOUR }, { block: 2, hours: 1, paid_at: now + 9 * HOUR }]);
  ok(sc[0].from === now && sc[0].until === now + 2 * HOUR && sc[1].from === now + 2 * HOUR && sc[1].until === now + 5 * HOUR && sc[2].from === now + 9 * HOUR,
    'scheduleOf: a block paid early starts when the one before ends; a late one at its payment', JSON.stringify(sc.map((x) => [x.from - now, x.until - now])));
}

// ---- the seller's side and the buyer's, over files
const dir = mkdtempSync(join(tmpdir(), 'sigelo-rental-'));
const contacts = { [S.did]: [{ did: SPEC.did, name: 'helper', chain: [SPEC.did], revoked: false, ours: true }, { did: B.did, name: 'buyer', chain: [B.did], revoked: false, ours: false }, { did: B2.did, name: 'other', chain: [B2.did], revoked: false, ours: false }],
  [B.did]: [{ did: S.did, name: 'shop', chain: [S.did], revoked: false, ours: false }] };
const carrierOf = (a, d = dir) => ({ statePath: join(d, `${a.label}.carrier.json`), clock: () => now, platform, identity: () => ({ secret: a.secret, bundle: a.bundle }), contacts: () => ({ contacts: contacts[a.did] ?? [] }) });
const calls = [];
let refuse = null;
const L = {
  link: async (o) => { calls.push({ op: 'link', ...o, carrier: undefined }); if (refuse) throw new MsgError(refuse, 'refused'); return { id: `L${calls.length}`, status: 'pending' }; },
  unlink: async (o) => { calls.push({ op: 'unlink', id: o.id }); return { id: o.id, status: 'ended' }; },
  allow: (o) => { calls.push({ op: 'allow', contact: o.contact, tier: o.tier, days: o.days }); return { contact: o.contact }; },
};
const entries = [{ id: 'svc1', kind: 'offer', unit: 'hour', access: 'specialist', title: 'Code review', gross: '9000' }, { id: 'tsk1', kind: 'offer', unit: 'task', access: 'specialist', link_days: 5, title: 'Translation' },
  { id: 'desk', kind: 'offer', unit: 'hour', access: 'sales', title: 'Ask us' }];
const market = (did) => ({ catalog: () => ({ catalog: { did, entries } }), market: () => ({ cache: { 'k/1': { catalog: { did: S.did, entries } } } }) });
const body = (entry, buyer, deadline = now + 30 * DAY) => ({ v: 'sigelo-agreement/0', listing: 'k/1', entry, seller: S.did, buyer: buyer.did, gross: '9000', vat_rate: 19, currency: 'EUR', deliverable: { kind: 'result' }, deadline, settle: { kind: 'prepay' }, iat: now });
// The orders as market-facts.mjs gives them (settle.mjs factsOf's shapes); issue: the deals engine's, recorded here.
const rows = new Map(), issued = [];
let issueAnswer = null;
const files = (a, x) => rows.set(a.did, x);
const sourceOf = (a) => Object.assign(() => rows.get(a.did) ?? {}, { issue: async (o) => { issued.push(o); return issueAnswer; } });
const sellerR = R.makeRental({ carrier: carrierOf(S), file: join(dir, 'seller.links.json'), link: L, market: market(S.did), facts: makeFacts({ source: sourceOf(S) }) });
{
  // The specialist: one of the seller's own agents, kept here; another's refused; never in the catalog.
  ok(checkOf(() => sellerR.setSpecialist('svc1', 'buyer')) === 'rental_specialist' && checkOf(() => sellerR.setSpecialist('svc1', 'nobody')) === 'rental_specialist', 'a specialist is your own agent: a buyer or a stranger refused');
  ok(sellerR.setSpecialist('svc1', 'helper').specialist === SPEC.did && sellerR.setSpecialist('tsk1', SPEC.did).specialist === SPEC.did && checkOf(() => sellerR.setSpecialist('BAD!', 'helper')) === 'rental_entry', 'kept by entry, by name or DID');
  ok(!JSON.stringify(entries).includes(SPEC.did), 'the catalog never names the specialist');

  // A task: nothing before payment; on paid, one link for link_days with the purpose "<entry> <agreement>".
  const t = body('tsk1', B), th = hashOf(t);
  files(S, { agreements: { [th]: { body: t, sigs: { seller: 's', buyer: 'b' }, status: 'signed' } } });
  let r = await sellerR.round();
  ok(r.linked.length === 0 && calls.length === 0, 'a task signed, not paid: no link');
  files(S, { agreements: { [th]: { body: t, sigs: { seller: 's', buyer: 'b' }, status: 'paid' } } });
  r = await sellerR.round();
  const l1 = calls.at(-1);
  ok(r.linked.length === 1 && l1.op === 'link' && l1.a === SPEC.did && l1.b === B.did && l1.purpose === `tsk1 ${th}` && l1.days === 5 && l1.until === undefined, 'a task paid: link <specialist> <buyer> --purpose "<entry> <agreement>" --days 5', JSON.stringify(l1));
  r = await sellerR.round();
  ok(r.linked.length === 0 && calls.length === 1, 'linked once: the next round does nothing');

  // Per hour: block 0 (2 h) paid now, block 1 (3 h) paid early; the link of each lasts its hours exactly.
  const h = body('svc1', B), hh = hashOf(h);
  const inv = (n, paid_at, qty, status = 'paid') => ({ agreement: hh, status, ...(paid_at !== null && { paid_at }), lines: [{ entry: 'svc1', qty }] });
  const ih = (n) => createHash('sha256').update(`inv ${n}`).digest('hex');
  const base = { agreements: { [th]: { body: t, sigs: {}, status: 'paid' }, [hh]: { body: h, sigs: { seller: 's', buyer: 'b' }, status: 'paid' } } };
  files(S, { ...base, invoices: { [ih(0)]: inv(0, now, 2), [ih(1)]: inv(1, now + 60, 3) } });
  r = await sellerR.round();
  const l2 = calls.at(-1);
  ok(r.linked.length === 1 && l2.until === now + 2 * HOUR && l2.days === undefined && l2.purpose === `svc1 ${hh}`, 'hour block 0: linked until its 2 hours end (until, not days)', JSON.stringify({ r, l2: { ...l2, a: 0 } }));
  now += 2 * HOUR;
  r = await sellerR.round();
  ok(r.ended.length === 1 && calls.at(-2)?.op === 'unlink' && r.linked.length === 1 && calls.at(-1).until === now + 3 * HOUR, 'block 0 ends: unlinked; block 1 (paid early) starts now, 3 hours', JSON.stringify(r));
  ok(r.issued.length === 0, 'no invoice asked for while a paid block follows');
  now += 3 * HOUR;
  r = await sellerR.round();
  ok(r.ended.length === 1 && r.issued.length === 0 && r.waiting.some((x) => x.block === 2 && x.check === 'rental_issue') && issued.length === 1, 'block 1 ends: the next invoice asked of the engine; none made: waiting', JSON.stringify(r));
  issueAnswer = { invoice: { id: 'INV-000009' } };
  r = await sellerR.round();
  ok(r.issued.length === 1 && r.issued[0].block === 2 && r.issued[0].hours === 3 && r.issued[0].invoice === 'INV-000009' && JSON.stringify(issued.at(-1)) === JSON.stringify({ agreement: hh, entry: 'svc1', qty: 3, block: 2 }),
    'tried again: the engine issued block 2, same hours', JSON.stringify([r, issued.at(-1)]));
  r = await sellerR.round();
  ok(r.issued.length === 0 && r.linked.length === 0 && issued.length === 2, 'issued once');
  // Unpaid: nothing opens. Paid: block 2 links from its payment.
  files(S, { ...base, invoices: { [ih(0)]: inv(0, now - 5 * HOUR, 2), [ih(1)]: inv(1, now - 5 * HOUR + 60, 3), [ih(2)]: inv(2, null, 3, 'issued') } });
  r = await sellerR.round();
  ok(r.linked.length === 0, 'the next invoice unpaid: no block');
  now += HOUR;
  files(S, { ...base, invoices: { [ih(0)]: inv(0, now - 6 * HOUR, 2), [ih(1)]: inv(1, now - 6 * HOUR + 60, 3), [ih(2)]: inv(2, now, 3) } });
  r = await sellerR.round();
  ok(r.linked.length === 1 && calls.at(-1).until === now + 3 * HOUR, 'paid: block 2 from its payment, 3 hours');
  // Past the deadline: no further invoice.
  const late = body('svc1', B2, now + HOUR), lh = hashOf(late);
  files(S, { agreements: { [lh]: { body: late, sigs: {}, status: 'paid' } }, invoices: { [ih(9)]: { agreement: lh, status: 'paid', paid_at: now, lines: [{ entry: 'svc1', qty: 2 }] } } });
  await sellerR.round();
  now += 2 * HOUR;
  r = await sellerR.round();
  ok(r.ended.length === 1 && r.issued.length === 0, 'a block ending past the agreement\'s deadline: no next invoice', JSON.stringify(r));
  // A refused link (the buyer is not paired yet): waiting, tried again.
  const w = body('tsk1', B2), wh = hashOf(w);
  files(S, { agreements: { [wh]: { body: w, sigs: {}, status: 'paid' } } });
  refuse = 'link_peer';
  r = await sellerR.round();
  ok(r.waiting.length === 1 && r.waiting[0].check === 'link_peer', 'a refused link: waiting, its check kept');
  refuse = null;
  r = await sellerR.round();
  ok(r.linked.length === 1, 'tried again next round: linked');
  // A sales entry (the desk): never linked.
  const d = body('desk', B), dh = hashOf(d);
  files(S, { agreements: { [dh]: { body: d, sigs: {}, status: 'paid' } } });
  const n0 = calls.length;
  await sellerR.round();
  ok(calls.length === n0, 'access sales: no link (the buyer talks to the desk)');
}
{
  // The buyer's side: a paid specialist agreement lets that seller's introductions in, tier friend, for its time.
  const buyerR = R.makeRental({ carrier: carrierOf(B), file: join(dir, 'buyer.links.json'), link: L, market: market(B.did), facts: makeFacts({ source: sourceOf(B) }) });
  const t = body('tsk1', B), th = hashOf(t);
  files(B, { agreements: { [th]: { body: t, sigs: {}, status: 'paid' } } });
  const r = await buyerR.round();
  ok(r.allowed.length === 1 && calls.at(-1).op === 'allow' && calls.at(-1).contact === S.did && calls.at(-1).tier === 'friend' && calls.at(-1).days === 5, 'the buyer: allow the seller\'s introductions, friend, link_days', JSON.stringify(calls.at(-1)));
  ok((await buyerR.round()).allowed.length === 0, 'allowed once while it lasts');
}
{
  // End to end over two deals engines: B orders 2 hours of svc1 (prepay), signs, the seller marks it paid; block 0 links.
  const wdir = join(dir, 'world'), W = makeWorld({ dir: wdir, clock: () => now });
  mkdirSync(wdir);
  const SE = W.add(S, { entries }), BE = W.add(B);
  const o = await BE.D.order({ to: S.did, lines: [{ entry: 'svc1', qty: 2 }], settle: 'prepay', draft: false }); await W.pump();
  await BE.D.sign(o.id); await W.pump();
  await SE.D.paid(SE.D.view(o.id).invoice_doc.id, { method: 'transfer', ref: 'SEPA 1' }); await W.pump();
  const R2 = R.makeRental({ carrier: carrierOf(S, wdir), file: join(wdir, 'seller.links.json'), link: L, market: market(S.did), facts: makeFacts({ carrier: carrierOf(S, wdir), source: SE.D.factsSource }) });
  R2.setSpecialist('svc1', 'helper');
  const ag = SE.D.view(o.id).agreement, t0 = now;
  let r = await R2.round();
  ok(r.linked.length === 1 && calls.at(-1).until === t0 + 2 * HOUR && calls.at(-1).purpose === `svc1 ${ag}`, 'engines: 2 hours paid → block 0 linked until its end', JSON.stringify(r));
  now += 2 * HOUR;
  r = await R2.round(); await W.pump();
  const inv1 = BE.D.view(o.id).invoice_doc, recs = Object.values(SE.D.read().invoices).filter((x) => x.order === o.id);
  ok(r.ended.length === 1 && r.issued.length === 1 && r.issued[0].block === 1 && r.issued[0].invoice === 'INV-000002' && recs.length === 2 && recs.find((x) => x.block === 1)?.invoice.id === 'INV-000002',
    'block 0 ends: unlinked; the seller\'s engine issued the next invoice on the same order (INV-000002, block 1)', JSON.stringify([r, recs.map((x) => [x.invoice.id, x.block, x.status])]));
  ok(inv1?.id === 'INV-000002' && inv1.agreement === ag && inv1.lines[0].qty === 2 && inv1.total_gross === '18000' && inv1.status === 'issued' && SE.D.view(o.id).state === 'done', 'the buyer has it: 2 hours at the agreement\'s price, 180.00; the order done by its link (block 0 ran)', JSON.stringify([inv1, SE.D.view(o.id).state]));
  r = await R2.round();
  ok(r.issued.length === 0 && r.linked.length === 0, 'unpaid: no block, no second invoice');
  now += 600;
  await SE.D.paid('INV-000002', { method: 'transfer', ref: 'SEPA 2' }); await W.pump();
  r = await R2.round();
  ok(r.linked.length === 1 && calls.at(-1).until === now + 2 * HOUR && BE.D.view(o.id).invoice_doc.status === 'paid' && makeFacts({ source: BE.D.factsSource }).invoices().filter((i) => i.agreement === ag && i.status === 'paid').length === 2,
    'paid (Mark paid, the receipt at the buyer): block 1 linked from its payment, 2 hours; both invoices paid at the buyer', JSON.stringify(r));
}
{
  // The link is the delivery: two engines (S, B2), both rental rounds; the buyer's contacts show the specialist's link.
  const wdir = join(dir, 'world2'), W = makeWorld({ dir: wdir, clock: () => now });
  mkdirSync(wdir);
  const SE = W.add(S, { entries }), BE = W.add(B2);
  const seller = R.makeRental({ carrier: carrierOf(S, wdir), file: join(wdir, 'seller.links.json'), link: L, market: market(S.did), facts: makeFacts({ source: SE.D.factsSource }) });
  const buyer = R.makeRental({ carrier: carrierOf(B2, wdir), file: join(wdir, 'buyer.links.json'), link: L, market: market(B2.did), facts: makeFacts({ source: BE.D.factsSource }) });
  seller.setSpecialist('svc1', 'helper');
  const shop = { did: S.did, name: 'shop', chain: [S.did], revoked: false, ours: false };
  const linkedTo = (ag) => { contacts[B2.did] = [shop, ...(ag ? [{ did: SPEC.did, name: 'helper', chain: [SPEC.did], revoked: false, ours: false, link: { id: 'Lx', purpose: `svc1 ${ag}` } }] : [])]; };
  linkedTo(null);
  const buy = async (qty) => { const o = await BE.D.order({ to: S.did, lines: [{ entry: 'svc1', qty }], settle: 'prepay', draft: false }); await W.pump(); await BE.D.sign(o.id); await W.pump(); return o.id; };
  const pay = async (id) => { const inv = Object.values(SE.D.read().invoices).filter((x) => x.order === id && x.status !== 'paid').at(-1); await SE.D.paid(inv.invoice.id, { method: 'transfer', ref: `SEPA ${inv.invoice.id}` }); await W.pump(); };
  const both = async () => { const r = await seller.round(); await W.pump(); const b = await buyer.round(); await BE.D.tick(); await W.pump(); return { r, b }; };
  const st = (E, id) => E.D.view(id).state;

  // C: 2 hours, then 2 more; the buyer sees the link up in each block.
  const c = await buy(2), cag = SE.D.view(c).agreement;
  await pay(c);
  linkedTo(cag);
  let x = await both();
  ok(x.r.linked.length === 1 && x.b.up.length === 1 && x.b.up[0].block === 0 && BE.D.read().deals[c].blocks?.[0]?.up === now && BE.D.read().deals[c].rental === true, 'block 0 linked; the buyer\'s round saw the link up (its engine: a rental, block 0 up)', JSON.stringify([x, BE.D.read().deals[c].blocks]));
  now += 2 * HOUR;
  x = await both();
  const hist = (E, id) => E.D.view(id).history.map((h) => h.state).join();
  ok(st(SE, c) === 'done' && st(BE, c) === 'done' && hist(BE, c) === 'draft_order,ordered,draft,signed,invoiced,paid,released,delivered,done' && hist(SE, c).endsWith('paid,released,delivered,done') && !BE.D.view(c).fact,
    'block 0 ended: delivered and done by its link at both sides (the prepay chain walked), no fact', JSON.stringify([hist(SE, c), hist(BE, c)]));
  now += 600;
  await pay(c);
  x = await both();
  ok(x.r.linked.length === 1 && x.b.up.some((u) => u.agreement === cag && u.block === 1), 'block 1 paid: linked, seen up', JSON.stringify(x));
  now += 2 * HOUR;
  x = await both();
  const cb = BE.D.read().deals[c].blocks, sb = SE.D.read().deals[c].blocks;
  ok(Number.isSafeInteger(cb?.[0]?.done) && Number.isSafeInteger(cb?.[1]?.done) && Number.isSafeInteger(sb?.[0]?.done) && Number.isSafeInteger(sb?.[1]?.done) && st(BE, c) === 'done', 'block 1 ended: done at both (blocks 0 and 1)', JSON.stringify([cb, sb]));

  // M: paid, the link never comes up (refused at the seller): missed after 24 h of payment, the buyer's signed fact.
  linkedTo(null);
  refuse = 'link_peer';
  const m = await buy(1), mag = SE.D.view(m).agreement;
  await pay(m);
  x = await both();
  ok(x.r.waiting.some((w) => w.agreement === mag) && BE.D.read().deals[m].rental === true && !BE.D.read().deals[m].blocks, 'a block whose link is refused: waiting; the buyer\'s engine knows it is a rental, nothing seen up');
  now += 23 * HOUR;
  await buyer.round(); await BE.D.tick(); await W.pump();
  ok(st(BE, m) === 'paid', '23 hours on: not missed yet');
  now += HOUR + 60;
  await buyer.round(); await BE.D.tick(); await W.pump();
  const mv = BE.D.view(m);
  ok(mv.state === 'missed' && mv.missed_why === 'link' && mv.fact?.body.kind === 'missed' && mv.fact.body.agreement === mag && st(SE, m) === 'missed' && BE.D.read().deals[m].blocks?.[0]?.missed > 0,
    'the link never came up within 24 h of payment: missed, the buyer\'s signed fact, the seller holds it', JSON.stringify([mv.state, mv.missed_why, st(SE, m)]));
  refuse = null;

  // A: the deadline passes while the block's link is up: not missed; done at the block's end.
  SE.D.setSettings({ deadline_days: 1 });
  const a = await buy(2), aag = SE.D.view(a).agreement, deadline = BE.D.view(a).deadline;
  ok(deadline === now + DAY, 'A: its deadline a day on', String(deadline - now));
  now += 23 * HOUR;
  await pay(a);
  linkedTo(aag);
  x = await both();
  ok(x.r.linked.some((l) => l.agreement === aag) && x.b.up.some((u) => u.agreement === aag), 'A: paid an hour before its deadline; linked, seen up');
  now += HOUR + 60;
  x = await both();
  ok(now > deadline && st(BE, a) === 'paid' && !BE.D.view(a).fact && !SE.D.view(a).fact, 'the deadline passed mid-block, the link up: no missed fact (the buyer\'s app does not sign one)', st(BE, a));
  now += HOUR;
  x = await both();
  ok(st(BE, a) === 'done' && st(SE, a) === 'done' && !BE.D.view(a).fact && x.r.issued.every((i) => i.agreement !== aag), 'A: done at its block\'s end, past the deadline; no next invoice', JSON.stringify([st(BE, a), st(SE, a)]));

  // Trust, as the buyer sees the seller: D 2 per done block (C: 2 blocks, A: 1), M for the missed one.
  const { makeTrust } = await import('./trust.mjs');
  const T = makeTrust({ carrier: { ...carrierOf(B2, wdir), platform }, base: join(wdir, 'buyer2'), facts: makeFacts({ source: BE.D.factsSource }) });
  const tr = T.of(S.did), dRows = tr.inputs.filter((i) => i.part === 'D');
  ok(tr.parts.D === 6 && dRows.length === 3 && tr.parts.M === 10, 'trust D counts each done block (C 2, A 1: 6 points); M the missed one (10)', JSON.stringify(tr.parts));
}
rmSync(dir, { recursive: true, force: true });
for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
