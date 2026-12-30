// SPDX-License-Identifier: AGPL-3.0-only
// The trust score (design/market.md §8, slice M5; apps/agent/MARKET.md "Trust"). Computed on the viewer's device from
// signed objects it checks offline, never asserted by the one it is about, never in the verifier (CLAUDE.md invariant 8):
//
//   score = max(0, min(100, A + C + P + D + F + T − M))
//   A identity age, as known: 2 per 30 days, cap 20      C catalog age, as known: 1 per 30 days, cap 10
//   P counterparties with a signed agreement: 1 each, 3 if the first is older than 180 days, cap 25
//   D agreements done: 2 each, cap 20                   F feedback bound to a paid invoice: 1 each, cap 10
//     (an hour rental: each block done, settle.mjs blocks)
//   T feedback from the viewer's contacts or theirs: 5 each, cap 15
//   M missed deliveries: 10 each, 5 under escrow (the provider refunds)
// Who vouches: your own orders and feedback count in full. Anyone else's word counts once
// per person and part (P 1 or 3, D 2, F 1, T 5, M 10 or 5): a contact of yours who signed it, or the contact who answered
// with it (theirs). What only the seller serves, signed by identities none of your contacts vouch for, is shown at 0: such
// identities cost nothing to make offline. A served agreement's age starts when this device first saw it. A missed fact
// counts with the seller's signed receipt for that agreement (a payment made), or under escrow from the buyer who answered.
// Whole numbers only (no floats, CLAUDE.md invariant 3): A = min(20, ⌊2·days/30⌋), C = min(10, ⌊days/30⌋).
//
// Ages: a genesis's `created` is self-asserted (SPEC §4), so it never counts. "Known" is since this device first saw the
// identity (a catalog, a request, a pairing) or its catalog, or since two of the viewer's contacts say they did (their
// answers to an ask, over the pairing: the later of the two earliest); the earliest wins. One contact alone backdates nothing.
//
// Objects (each { body, sig, bundle }, sig over "sigelo\n" ‖ JCS(body) by the key of body.did, bundle its chain only):
//   feedback  { v: "sigelo-feedback/0", typ: "feedback", did, invoice: <hash>, agreement?: <hash>, to: <original DID>, text ≤ 280, iat }
//             by the buyer, once a paid invoice; one per invoice; sent to the seller over the pairing (FEEDBACK_LABEL).
//   facts     by an agreement's buyer (settle.mjs): sigelo-fact/0 missed; sigelo-accepted/0, a service's result accepted.
// The seller serves the feedback it holds with its catalog (market.mjs answer `trust`, below), and the agreements those
// buyers' feedback names, with their accepted signatures: a buyer's feedback is their consent to show that order; other
// agreements stay private. A seller
// can omit, never alter: a contact's word comes from the contact itself.
//
// The two-hop ask (FEEDBACK_ASK_LABEL), over the pairing, to the viewer's contacts that are not quiet (at most ASK_TO):
//   ask     { typ: "ask", id, about }                about = hex SHA-256("sigelo-feedback-ask/0\n" ‖ DID): a contact that
//           never met that DID learns nothing of whom you look at.
//   answer  { typ: "answer", id, about, feedback: [≤ 16], facts: [{ fact, agreement } ≤ 8], seen?, catalog_seen? }
//           the feedback and missed facts it signed itself about that DID, and those its own contacts signed and answered
//           it (two hops, never three); seen: when it first saw that DID. Answers are kept a day (ASK_S); an ask again then.
//
//   const T = makeTrust({ carrier, base?, clock?, facts?, onEvent?, send? })   facts: market-facts.mjs's (makeFacts); send: carrier.send's
//                                  options for feedback ({ local: true } beside a watcher)
//   T.of(did) → { did, score, known, parts: {A, C, P, D, F, T, M}, inputs: [row], asked }   (row: { part, points, … })
//   T.took(did, evidence)          a checked catalog answer's `trust`, kept (its age seen now)
//   T.saw(did, what)               what: "identity" | "catalog": first sight kept
//   T.serve() → { v, feedback, agreements, facts } for a catalog answer
//   await T.give({ invoice, text }) → feedback signed and sent to the seller (refused: feedback_*)
//   T.open(seller?) → the paid invoices where this identity is the buyer, each with its feedback or null
//   await T.ask(did) → { asked: n }    the two-hop ask, at most once a day per DID
//   await T.handle() → { feedback, answered, answers, dropped }   the messages the carrier kept (takeTrust)
// Files: <base>.trust.json (0600): { v, seen: { did: { identity, catalog } }, got: { invoice: feedback }, mine: { invoice: feedback },
//   served: { did: { at, evidence } }, answers: { about: { at, from: { contact: { at, feedback, facts, seen, catalog_seen } } } },
//   pending: { id: { about, did, to, at } }, answered: { "<contact> <about>": at } }
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { FEEDBACK_ASK_LABEL, FEEDBACK_LABEL, TRUST_SEND } from './carrier.mjs';
import { MsgError, signAs } from './kdf.mjs';
import { chainOnly } from './statement.mjs';
import { ACCEPTED_V, AGREEMENT_V, FACT_V, SIGNED, doneOf, hashOf, makeFacts, paidOf } from './market-facts.mjs';
import { checkReceipt } from './agreement.mjs';

export const FEEDBACK_V = 'sigelo-feedback/0', FEEDBACK_ASK_V = 'sigelo-feedback-ask/0', TRUST_V = 'sigelo-trust/0', FILE_V = 'sigelo-trust-file/0';
export { FEEDBACK_ASK_LABEL, FEEDBACK_LABEL };
export const DAY = 86400, TEXT_MAX = 280, ASK_S = DAY, ASK_TO = 32, OLD_S = 180 * DAY, SKEW = 300;
// What a catalog answer serves and an ask's answer carries, at most.
export const SERVE_MAX = 32, ANSWER_FEEDBACK = 16, ANSWER_FACTS = 8;
// Kept by the seller per sender (feedback), and the first sights of served agreements this device keeps.
export const GOT_PER_SENDER = 64, AGSEEN_MAX = 4096;
// The design's weights and caps (design/market.md §8), one place.
export const W = { A: { per: 2, days: 30, cap: 20 }, C: { per: 1, days: 30, cap: 10 }, P: { one: 1, old: 3, cap: 25 }, D: { each: 2, cap: 20 }, F: { each: 1, cap: 10 }, T: { each: 5, cap: 15 }, M: { each: 10, escrow: 5 } };
/** The inputs screen's sentence (design/market.md §8 "Faking", in one line). */
export const HARD_PARTS = 'Age and your contacts\' word are the hard parts; counted orders can be bought.';
const fail = (check, why) => { throw new MsgError(check, why); };
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const HEX = /^[0-9a-f]{64}$/, DID = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{20,60}$/, ID = /^[0-9a-f]{16}$/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const keysOf = (o) => (isObj(o) ? Object.keys(o).sort().join() : '');
/** The ask's blinded subject: a contact that never met the DID cannot tell whom it is about. */
export const aboutOf = (did) => bytesToHex(sha256(utf8ToBytes(`${FEEDBACK_ASK_V}\n${did}`)));

// ---------------------------------------------------------------- signed objects

/**
 * A body signed by the key of `did`, checked offline against the chain in `bundle` (SPEC §9): → the signer's chain
 * (original first), or null. The DID may be any in the chain (signed before a rotation).
 */
export function signerOf(bundle, did, body, sig, now) {
  if (typeof did !== 'string' || typeof sig !== 'string' || !isObj(bundle)) return null;
  let r;
  try { r = verify(bundle, now); } catch { return null; }
  const g = [bundle.genesis, ...(bundle.rotations ?? []).map((x) => x.next_genesis)].find((x) => { try { return didOf(x) === did; } catch { return false; } });
  if (!g || !r.chain.includes(did)) return null;
  try { return verifySig(g.key, body, sig) ? r.chain : null; } catch { return null; }
}
const blob = (id, body) => ({ body, sig: signAs(id, body), bundle: chainOnly(id.bundle) });

/** A buyer's feedback, signed by identity id ({ sign | secret, bundle }) at now. */
export function signFeedback(id, { invoice, agreement, to, text }, now) {
  const body = { v: FEEDBACK_V, typ: 'feedback', did: verify(chainOnly(id.bundle), now).did, invoice, ...(agreement ? { agreement } : {}), to, text: checkText(text), iat: now };
  checkFeedbackBody(body);
  return blob(id, body);
}
export function checkText(t) {
  if (typeof t !== 'string' || t.trim() === '' || [...t.trim()].length > TEXT_MAX || CONTROL.test(t)) fail('feedback_text', `feedback is 1 to ${TEXT_MAX} characters, no control or bidi characters`);
  return t.trim();
}
function checkFeedbackBody(b) {
  const keys = keysOf(b);
  if (keys !== 'did,iat,invoice,text,to,typ,v' && keys !== 'agreement,did,iat,invoice,text,to,typ,v') fail('feedback_format', 'not a sigelo-feedback/0 body');
  if (b.v !== FEEDBACK_V || b.typ !== 'feedback' || !HEX.test(b.invoice) || (b.agreement !== undefined && !HEX.test(b.agreement)) || !DID.test(b.to) || !DID.test(b.did) || !Number.isSafeInteger(b.iat) || b.iat < 0) fail('feedback_format', 'not a sigelo-feedback/0 body');
  checkText(b.text);
}
/** Feedback as it came: → { invoice, agreement, to, text, iat, by (the signer's original DID) }, or throws feedback_*. */
export function checkFeedback(x, now) {
  if (keysOf(x) !== 'body,bundle,sig') fail('feedback_format', 'feedback is { body, sig, bundle }');
  checkFeedbackBody(x.body);
  if (x.body.iat > now + SKEW) fail('feedback_time', 'feedback dated in the future');
  const chain = signerOf(x.bundle, x.body.did, x.body, x.sig, now);
  if (!chain) fail('feedback_sig', 'feedback not signed by the identity it names');
  if (chain.includes(x.body.to)) fail('feedback_self', 'feedback about oneself');
  return { invoice: x.body.invoice, agreement: x.body.agreement ?? null, to: x.body.to, text: x.body.text, iat: x.body.iat, by: chain[0] };
}
/** An agreement served to another device: both signatures checked against the bundles it carries. → { hash, seller, buyer, iat, escrow } (originals), or null. */
export function checkAgreement(a, now) {
  if (!isObj(a) || !isObj(a.body) || a.body.v !== AGREEMENT_V || !isObj(a.sigs) || !isObj(a.bundles) || !Number.isSafeInteger(a.body.iat)) return null;
  const s = signerOf(a.bundles.seller, a.body.seller, a.body, a.sigs.seller, now), b = signerOf(a.bundles.buyer, a.body.buyer, a.body, a.sigs.buyer, now);
  if (!s || !b || s[0] === b[0]) return null;
  return { hash: hashOf(a.body), seller: s[0], buyer: b[0], iat: a.body.iat, escrow: a.body.settle?.kind === 'escrow' };
}
/** A fact about a checked agreement, signed by its buyer: a sigelo-fact/0 missed, a sigelo-accepted/0. → "missed", "accepted", or null. */
export function checkFact(f, ag, now) {
  if (!isObj(f) || !isObj(f.body) || f.body.agreement !== ag.hash) return null;
  const kind = f.body.v === ACCEPTED_V ? 'accepted' : f.body.v === FACT_V && f.body.kind === 'missed' ? 'missed' : null;
  if (!kind) return null;
  const chain = signerOf(f.bundle, f.body.did ?? ag.buyer, f.body, f.sig, now);
  return chain && chain[0] === ag.buyer ? kind : null;
}
/**
 * What a missed fact's proof shows was paid: "receipt" (the agreement's seller signed a receipt naming that agreement),
 * "escrow" (an escrow agreement, the buyer's word that it funded it), or null (the buyer's own word of a payment: not
 * counted, nothing was seen paid).
 */
export function proofOf(f, ag, now) {
  const p = f?.body?.proof;
  if (isObj(p) && isObj(p.body)) { try { return checkReceipt(p, ag.seller, now).agreement === ag.hash ? 'receipt' : null; } catch { return null; } }
  return ag.escrow && isObj(p) && p.method === 'escrow' ? 'escrow' : null;
}

// ---------------------------------------------------------------- the formula

/**
 * The score from what is known about one identity (pure; the unit tests' fixtures go straight in):
 *   { now, seen: { identity, catalog } (unix seconds, the earliest sight; null: none),
 *     agreements: [{ hash, counterparty, iat, done, source, order? (goods: hash its first invoice's) }], feedback: [{ invoice, by, iat, text, hop (0 none, 1 a contact, 2 theirs), source }],
 *     missed: [{ agreement, escrow, source }] }
 * → { score, known, parts: { A, C, P, D, F, T, M }, inputs: [{ part, points, … }] }. Each object counts once: an
 * agreement by its hash, feedback by its invoice, a counterparty by its DID (its first agreement's age).
 */
export function score({ now, seen = {}, agreements = [], feedback = [], missed = [] }) {
  // voucher: undefined or "yours" counts in full; another's (a DID) once per part; null (nobody you know) 0.
  const once = new Set(), counts = (part, v) => {
    if (v === undefined || v === 'yours') return true;
    if (v === null || once.has(`${part} ${v}`)) return false;
    once.add(`${part} ${v}`); return true;
  };
  const vouch = (x) => (x.voucher !== undefined && { voucher: x.voucher });
  const inputs = [], days = (t) => (Number.isSafeInteger(t) && t <= now ? Math.floor((now - t) / DAY) : null);
  const ia = days(seen.identity), ic = days(seen.catalog);
  const A = ia === null ? 0 : Math.min(W.A.cap, Math.floor((W.A.per * ia) / W.A.days)), C = ic === null ? 0 : Math.min(W.C.cap, Math.floor((W.C.per * ic) / W.C.days));
  if (ia !== null) inputs.push({ part: 'A', points: A, days: ia, since: seen.identity, by: seen.identity_by ?? null });
  if (ic !== null) inputs.push({ part: 'C', points: C, days: ic, since: seen.catalog, by: seen.catalog_by ?? null });
  const ags = new Map();
  for (const a of agreements) if (!ags.has(a.hash)) ags.set(a.hash, a);
  const firstWith = new Map();
  for (const a of ags.values()) if (!firstWith.has(a.counterparty) || firstWith.get(a.counterparty).iat > a.iat) firstWith.set(a.counterparty, a);
  let P = 0;
  for (const a of firstWith.values()) { const p = !counts('P', a.voucher) ? 0 : now - a.iat > OLD_S ? W.P.old : W.P.one; P += p; inputs.push({ part: 'P', points: p, counterparty: a.counterparty, agreement: a.hash, iat: a.iat, source: a.source, ...vouch(a), ...(a.order && { order: a.order }) }); }
  P = Math.min(W.P.cap, P);
  let D = 0;
  for (const a of ags.values()) if (a.done) { const p = counts('D', a.voucher) ? W.D.each : 0; D += p; inputs.push({ part: 'D', points: p, agreement: a.hash, source: a.source, ...vouch(a), ...(a.order && { order: a.order }) }); }
  D = Math.min(W.D.cap, D);
  const fb = new Map();
  for (const f of feedback) { const was = fb.get(f.invoice); if (!was || (f.hop > 0 && (was.hop === 0 || f.hop < was.hop))) fb.set(f.invoice, f); }
  let F = 0, T = 0;
  for (const f of fb.values()) {
    const pf = counts('F', f.voucher) ? W.F.each : 0;
    F += pf;
    inputs.push({ part: 'F', points: pf, invoice: f.invoice, by: f.by, iat: f.iat, text: f.text, source: f.source, ...vouch(f) });
    if (f.hop > 0) { const pt = counts('T', f.voucher) ? W.T.each : 0; T += pt; inputs.push({ part: 'T', points: pt, invoice: f.invoice, by: f.by, hop: f.hop, text: f.text, source: f.source, ...vouch(f) }); }
  }
  F = Math.min(W.F.cap, F); T = Math.min(W.T.cap, T);
  const ms = new Map();
  for (const m of missed) if (!ms.has(m.agreement)) ms.set(m.agreement, m);
  let M = 0;
  // One missed fact per buyer (its voucher: the buyer), yours in full.
  for (const m of ms.values()) { const p = !counts('M', m.voucher) ? 0 : m.escrow ? W.M.escrow : W.M.each; M += p; inputs.push({ part: 'M', points: p ? -p : 0, agreement: m.agreement, escrow: m.escrow, source: m.source, ...vouch(m) }); }
  const parts = { A, C, P, D, F, T, M };
  const total = Math.max(0, Math.min(100, A + C + P + D + F + T - M));
  return { score: total, known: inputs.some((r) => r.points !== 0), parts, inputs };
}

// ---------------------------------------------------------------- the store, the asks

export function makeTrust({ carrier, base = carrier.statePath.replace(/(\.carrier)?\.json$/, ''), clock = carrier.clock, facts = makeFacts({ carrier, base }), onEvent = () => {}, send = {} }) {
  const Fs = carrier.platform.files, file = `${base}.trust.json`;
  const now = () => clock();
  const emit = (e) => { try { onEvent(e); } catch {} };
  const fresh = () => ({ v: FILE_V, seen: {}, got: {}, mine: {}, served: {}, answers: {}, pending: {}, answered: {}, agseen: {} });
  const read = () => { const b = Fs.read(file); if (b === null) return fresh(); try { return { ...fresh(), ...parseBytes(b) }; } catch { return fresh(); } };
  const locked = (fn) => carrier.platform.transact(file, () => { const s = read(); const r = fn(s); Fs.write(file, utf8ToBytes(JSON.stringify(s))); return r; }, 'sigelo trust');
  const me = () => { const id = carrier.identity(), r = verify(chainOnly(id.bundle), now()); return { id, did: r.did, chain: r.chain, original: r.chain[0] }; };
  const contacts = () => carrier.contacts().contacts.filter((c) => !c.revoked);
  const contactOf = (did) => contacts().find((c) => c.did === did || c.chain?.includes(did)) ?? null;

  function saw(did, what = 'identity', at = now()) {
    if (!DID.test(String(did))) return;
    locked((s) => { const x = (s.seen[did] ??= {}); if (!(x[what] <= at)) x[what] = at; if (what === 'catalog' && !(x.identity <= at)) x.identity = at; });
  }
  function took(did, ev) {
    if (!DID.test(String(did))) return;
    const t = now();
    locked((s) => {
      const x = (s.seen[did] ??= {});
      for (const k of ['identity', 'catalog']) if (!(x[k] <= t)) x[k] = t;
      if (isObj(ev) && ev.v === TRUST_V) {
        s.served[did] = { at: t, evidence: { feedback: (ev.feedback ?? []).slice(0, SERVE_MAX), agreements: (ev.agreements ?? []).slice(0, SERVE_MAX), facts: (ev.facts ?? []).slice(0, SERVE_MAX) } };
        // A served agreement's age is this device's: first seen now, whatever its iat says (an iat costs nothing to backdate).
        for (const a of s.served[did].evidence.agreements) if (isObj(a?.body)) { try { const h = hashOf(a.body); if (!(s.agseen[h] <= t)) s.agseen[h] = t; } catch {} }
        const ks = Object.keys(s.agseen);
        if (ks.length > AGSEEN_MAX) for (const k of ks.sort((x, y) => s.agseen[x] - s.agseen[y]).slice(0, ks.length - AGSEEN_MAX)) delete s.agseen[k];
      }
      // Kept a month at most: a seller not seen since is not served from here.
      for (const [k, v] of Object.entries(s.served)) if (v.at < t - 30 * DAY) delete s.served[k];
    });
  }

  // The local orders (market-facts.mjs) where `did` is a party: this device's own record, trusted as kept.
  function localOf(did, chainOfDid) {
    const mine = me(), inIt = (x) => x === did || chainOfDid.includes(x), mineIs = (x) => mine.chain.includes(x);
    const agreements = [], missed = [];
    for (const a of facts.agreements()) {
      const b = a.body, sub = inIt(b.seller) ? 'seller' : inIt(b.buyer) ? 'buyer' : null;
      if (!sub || !SIGNED.has(a.status) || !(mineIs(b.seller) || mineIs(b.buyer))) continue;
      // An hour rental (settle.mjs blocks): each block its link delivered counts once, as an order done.
      const blocks = Array.isArray(a.blocks) ? a.blocks.filter((x) => Number.isSafeInteger(x?.block) && Number.isSafeInteger(x.done)) : [];
      // Its age: the body's iat, never before this device's own record of the order (the other party signed the iat).
      const iat = Number.isSafeInteger(a.at) ? Math.max(b.iat, a.at) : b.iat;
      agreements.push({ hash: a.hash, counterparty: mine.original, iat, done: blocks.length > 0 || doneOf(a), source: 'yours', voucher: 'yours', status: a.status, ...(blocks.length && { block: blocks[0].block }) });
      for (const x of blocks.slice(1)) agreements.push({ hash: `${a.hash}/${x.block}`, counterparty: mine.original, iat, done: true, source: 'yours', voucher: 'yours', status: a.status, block: x.block });
      if (sub === 'seller' && a.status === 'missed') missed.push({ agreement: a.hash, escrow: b.settle?.kind === 'escrow', source: 'yours', voucher: 'yours' });
    }
    // Goods (no agreement): an order the seller invoiced is a counterparty's (P); done, or delivered and paid, counts in D.
    const goods = new Map();
    for (const i of facts.invoices()) {
      if (i.agreement || !i.seller || !i.buyer || i.state === 'refused') continue;
      const sub = inIt(i.seller) ? 'seller' : inIt(i.buyer) ? 'buyer' : null;
      if (!sub || !(mineIs(i.seller) || mineIs(i.buyer))) continue;
      const k = i.order ?? i.hash, was = goods.get(k);
      if (!was || (i.iat ?? 0) < (was.iat ?? 0)) goods.set(k, i);
    }
    for (const i of goods.values()) {
      const done = i.state === 'done' || (i.state === 'delivered' && paidOf(i));
      agreements.push({ hash: i.hash, counterparty: mine.original, iat: Number.isSafeInteger(i.iat) ? i.iat : 0, done, source: 'yours', voucher: 'yours', status: i.state ?? i.status, order: i.order ?? null });
    }
    for (const f of facts.facts()) {
      if (f.body.kind !== 'missed') continue;
      const a = facts.agreements().find((x) => x.hash === f.body.agreement);
      if (a && inIt(a.body.seller) && mineIs(a.body.buyer)) missed.push({ agreement: a.hash, escrow: a.body.settle?.kind === 'escrow', source: 'yours', voucher: 'yours' });
    }
    return { agreements, missed };
  }

  /** What is known about `did`, scored. chain: its DIDs when known (a contact's, a catalog's). */
  function of(did) {
    const s = read(), t = now(), c = contactOf(did), original = c?.did ?? did, chainOfDid = c?.chain ?? [did];
    const contactSet = new Set(contacts().map((x) => x.did));
    const seen = { identity: s.seen[original]?.identity ?? null, catalog: s.seen[original]?.catalog ?? null };
    const agreements = [], feedback = [], missed = [];
    const local = localOf(original, chainOfDid);
    agreements.push(...local.agreements); missed.push(...local.missed);
    const addFeedback = (x, source, via = null) => {
      let f;
      try { f = checkFeedback(x, t); } catch { return; }
      if (f.to !== original && !chainOfDid.includes(f.to)) return;
      // hop: 1 a contact of the viewer signed it (whoever served it), 2 it came through a contact from theirs.
      const hop = contactSet.has(f.by) ? 1 : via !== null && via !== f.by ? 2 : 0;
      // Who vouches: yours; the contact who signed it; the contact who answered with it; else nobody (shown, 0).
      const voucher = source === 'yours' ? 'yours' : hop === 1 ? f.by : hop === 2 ? via : null;
      feedback.push({ invoice: f.invoice, by: f.by, iat: f.iat, text: f.text, hop, source, voucher, ...(via && { via }) });
    };
    // Served by the subject (its catalog answer): feedback, the agreements it names, their accepted facts.
    const ev = s.served[original]?.evidence;
    if (ev) {
      for (const x of ev.feedback) addFeedback(x, 'served');
      const named = new Set(ev.feedback.map((x) => x?.body?.agreement).filter(Boolean));
      for (const a of ev.agreements) {
        const g = checkAgreement(a, t);
        if (!g || !named.has(g.hash) || (g.seller !== original && g.buyer !== original)) continue;
        const done = ev.facts.some((f) => checkFact(f, g, t) === 'accepted'), cp = g.seller === original ? g.buyer : g.seller;
        // Counted when the other party is a contact of yours (it signed the agreement); its age from this device's first sight.
        agreements.push({ hash: g.hash, counterparty: cp, iat: Math.max(g.iat, s.agseen[g.hash] ?? t), done, source: 'served', voucher: contactSet.has(cp) ? cp : null });
      }
    }
    // Mine: feedback this identity gave the subject.
    for (const x of Object.values(s.mine)) addFeedback(x, 'yours');
    // The contacts' answers (two hops): their feedback, their missed facts, their first sight.
    const ans = s.answers[aboutOf(original)];
    const said = { identity: [], catalog: [] };
    if (ans && ans.at > t - ASK_S) {
      for (const [from, a] of Object.entries(ans.from)) {
        if (!contactSet.has(from)) continue;
        for (const x of a.feedback ?? []) addFeedback(x, `contact:${from}`, from);
        for (const m of a.facts ?? []) {
          const g = checkAgreement(m?.agreement, t);
          if (!g || g.seller !== original || checkFact(m.fact, g, t) !== 'missed') continue;
          // Paid, as the seller's own receipt says; under escrow, the buyer's word only from the buyer who answered.
          const pr = proofOf(m.fact, g, t);
          if (pr === 'receipt' || (pr === 'escrow' && g.buyer === from)) missed.push({ agreement: g.hash, escrow: g.escrow, source: `contact:${from}`, voucher: g.buyer });
        }
        for (const k of ['identity', 'catalog']) {
          const v = a[k === 'identity' ? 'seen' : 'catalog_seen'];
          if (Number.isSafeInteger(v) && v <= t) said[k].push({ v, from });
        }
      }
    }
    // A contact's first sight counts once a second contact's is as old: the later of the two earliest.
    for (const k of ['identity', 'catalog']) {
      const two = said[k].sort((x, y) => x.v - y.v)[1];
      if (two && (seen[k] === null || seen[k] > two.v)) { seen[k] = two.v; seen[`${k}_by`] = two.from; }
    }
    const r = score({ now: t, seen, agreements, feedback, missed });
    const name = (d) => contacts().find((x) => x.did === d)?.name ?? null;
    for (const row of r.inputs) {
      if (row.source?.startsWith('contact:')) row.via_name = name(row.source.slice(8));
      if (row.by) row.by_name = name(row.by);
    }
    return { did: original, ...r, asked: ans ? { at: ans.at, answers: Object.keys(ans.from).length, pending: Object.values(s.pending).filter((p) => p.about === aboutOf(original)).length } : null };
  }

  // ---- the seller's side: what a catalog answer serves

  function serve() {
    const s = read(), byHash = new Map(facts.agreements().map((a) => [a.hash, a]));
    const feedback = Object.values(s.got).sort((a, b) => b.body.iat - a.body.iat).slice(0, SERVE_MAX);
    const agreements = [], fs = [];
    for (const x of feedback) {
      const a = x.body.agreement && byHash.get(x.body.agreement);
      if (!a || !isObj(a.bundles)) continue;
      agreements.push({ body: a.body, sigs: a.sigs, bundles: a.bundles });
      if (isObj(a.accepted) && a.accepted.body?.v === ACCEPTED_V) fs.push(a.accepted);
    }
    return { v: TRUST_V, feedback, agreements, facts: fs };
  }

  // ---- the buyer's side: feedback after a paid invoice

  /** The paid invoices where this identity is the buyer (seller: only that seller's), each with its feedback or null. */
  function open(seller) {
    const m = me(), s = read(), byHash = new Map(facts.agreements().map((a) => [a.hash, a]));
    return facts.invoices().map((i) => {
      const a = i.agreement ? byHash.get(i.agreement) : null, sel = i.seller ?? a?.body.seller ?? null, buy = i.buyer ?? a?.body.buyer ?? null;
      return { invoice: i.hash, agreement: i.agreement ?? null, seller: sel, buyer: buy, status: i.status, paid_at: i.paid_at ?? null, title: i.title ?? null, feedback: s.mine[i.hash] ? s.mine[i.hash].body.text : null };
    }).filter((i) => paidOf(i) && i.buyer && m.chain.includes(i.buyer) && i.seller && (!seller || i.seller === seller || contactOf(seller)?.chain?.includes(i.seller)));
  }
  async function give({ invoice, text }) {
    const inv = open().find((i) => i.invoice === invoice) ?? fail('feedback_invoice', 'no paid invoice of yours by that hash: feedback follows a paid invoice');
    if (read().mine[invoice]) fail('feedback_exists', 'you gave feedback on this invoice already: one per invoice');
    const seller = contactOf(inv.seller) ?? fail('feedback_seller', 'the seller is not one of your contacts: feedback goes over the pairing');
    const x = signFeedback(me().id, { invoice, agreement: inv.agreement, to: seller.did, text }, now());
    locked((s) => { s.mine[invoice] = x; });
    await carrier.send(seller.did, x, { label: FEEDBACK_LABEL, internal: TRUST_SEND, ...send });
    emit({ type: 'feedback_given', invoice, to: seller.did });
    return { invoice, to: seller.did, text: x.body.text, iat: x.body.iat };
  }

  // ---- the two-hop ask

  async function ask(did) {
    const original = contactOf(did)?.did ?? did, about = aboutOf(original), t = now(), s = read();
    if (s.answers[about]?.at > t - ASK_S || Object.values(s.pending).some((p) => p.about === about && p.at > t - ASK_S)) return { asked: 0, cached: true };
    const to = contacts().filter((c) => c.did !== original && c.tier !== 'quiet' && !c.re_pair).slice(0, ASK_TO);
    let n = 0;
    for (const c of to) {
      const id = bytesToHex(randomBytes(8));
      locked((x) => { x.pending[id] = { about, did: original, to: c.did, at: t }; });
      try { await carrier.send(c.did, { typ: 'ask', id, about }, { label: FEEDBACK_ASK_LABEL, internal: TRUST_SEND }); n++; } catch { locked((x) => { delete x.pending[id]; }); }
    }
    locked((x) => { x.answers[about] = { at: t, from: x.answers[about]?.at > t - ASK_S ? x.answers[about].from : {} }; });
    return { asked: n };
  }
  // What this identity answers about `about`: its own feedback and missed facts, and those its contacts answered it.
  function answerFor(s, about, asker) {
    const m = me(), feedback = [], fs = [];
    for (const x of Object.values(s.mine)) if (aboutOf(x.body.to) === about) feedback.push(x);
    const ans = s.answers[about];
    if (ans) for (const [from, a] of Object.entries(ans.from)) if (from !== asker) for (const x of a.feedback ?? []) { try { if (checkFeedback(x, now()).by === from) feedback.push(x); } catch {} }
    const byHash = new Map(facts.agreements().map((a) => [a.hash, a]));
    for (const f of facts.facts()) {
      const a = byHash.get(f.body.agreement);
      if (f.body.kind !== 'missed' || !a || !isObj(a.bundles) || aboutOf(a.body.seller) !== about || !m.chain.includes(a.body.buyer)) continue;
      fs.push({ fact: { body: f.body, sig: f.sig, bundle: f.bundle ?? chainOnly(m.id.bundle) }, agreement: { body: a.body, sigs: a.sigs, bundles: a.bundles } });
    }
    const seenOf = Object.entries(s.seen).find(([d]) => aboutOf(d) === about)?.[1];
    return { typ: 'answer', about, feedback: feedback.slice(0, ANSWER_FEEDBACK), facts: fs.slice(0, ANSWER_FACTS), ...(seenOf?.identity && { seen: seenOf.identity }), ...(seenOf?.catalog && { catalog_seen: seenOf.catalog }) };
  }
  async function handle() {
    const out = { feedback: 0, answered: 0, answers: 0, dropped: 0 }, t = now(), mine = me();
    for (const msg of carrier.takeTrust()) {
      const c = msg.content;
      try {
        if (msg.label === FEEDBACK_LABEL) {
          const f = checkFeedback(c, t);
          // The sender signed it, about this identity: else dropped.
          if (f.by !== msg.from || !mine.chain.includes(f.to)) fail('feedback_from', 'feedback not by its sender, or not about this identity');
          // One per invoice, at most GOT_PER_SENDER from one sender.
          const kept = locked((s) => { if (s.got[f.invoice] || Object.values(s.got).filter((x) => x?.body?.did === c.body.did).length >= GOT_PER_SENDER) return false; s.got[f.invoice] = c; return true; });
          if (kept) { out.feedback++; emit({ type: 'feedback', from: msg.from, invoice: f.invoice }); }
          continue;
        }
        if (!isObj(c) || !ID.test(String(c.id)) || !HEX.test(String(c.about))) fail('feedback_ask', 'not a feedback ask');
        if (c.typ === 'ask') {
          const key = `${msg.from} ${c.about}`, s = read();
          // Once an hour per contact and subject: a contact cannot use the ask to watch for changes.
          if (s.answered[key] > t - 3600) continue;
          const a = answerFor(s, c.about, msg.from);
          locked((x) => { x.answered[key] = t; for (const [k, v] of Object.entries(x.answered)) if (v < t - DAY) delete x.answered[k]; });
          await carrier.send(msg.from, { ...a, id: c.id }, { label: FEEDBACK_ASK_LABEL, internal: TRUST_SEND });
          out.answered++;
        } else if (c.typ === 'answer') {
          const kept = locked((s) => {
            const p = s.pending[c.id];
            if (!p || p.to !== msg.from || p.about !== c.about) return false;
            delete s.pending[c.id];
            const keep = (l, n) => (Array.isArray(l) ? l.slice(0, n) : []);
            const a = (s.answers[c.about] ??= { at: t, from: {} });
            a.from[msg.from] = { at: t, feedback: keep(c.feedback, ANSWER_FEEDBACK), facts: keep(c.facts, ANSWER_FACTS), ...(Number.isSafeInteger(c.seen) && { seen: c.seen }), ...(Number.isSafeInteger(c.catalog_seen) && { catalog_seen: c.catalog_seen }) };
            return p.did;
          });
          if (kept) { out.answers++; emit({ type: 'trust_answer', from: msg.from, did: kept }); }
        } else fail('feedback_ask', 'typ: ask or answer');
      } catch (e) {
        if (!(e instanceof MsgError)) throw e;
        out.dropped++;
      }
    }
    // Asks unanswered a day: forgotten.
    locked((s) => { for (const [k, p] of Object.entries(s.pending)) if (p.at < t - ASK_S) delete s.pending[k]; });
    return out;
  }
  return { of, took, saw, serve, open, give, ask, handle, file };
}

// ---------------------------------------------------------------- the page's routes (UI-API.md "Market trust")

/** T: makeTrust's; serial, refuse, changed: the page's. → { 'METHOD /api/market/…': route }. */
export function trustRoutes({ T, serial, refuse, changed }) {
  const did = (v) => (typeof v === 'string' && DID.test(v) ? v : refuse(400, 'body', 'did: a did:sigelo:…'));
  const call = async (fn) => {
    try { const r = await fn(); return r; } catch (e) { if (e.check !== undefined && e.status === undefined) e.status = e.check === 'feedback_text' ? 400 : 409; throw e; }
  };
  return {
    // One identity's number and every input beside it; ask=1 also asks your contacts (at most once a day per identity).
    'GET /api/market/trust': (_, q) => call(async () => {
      const d = did(q.get('did'));
      if (q.get('ask') === '1') await serial(async () => { await T.ask(d); await T.handle(); });
      return { ...T.of(d), sentence: HARD_PARTS };
    }),
    // Many at once, for search cards: the number and whether anything is known; no asks.
    'POST /api/market/trust': (b) => call(() => {
      const ds = Array.isArray(b?.dids) && b.dids.length <= 50 ? b.dids.map(did) : refuse(400, 'body', 'dids: at most 50 DIDs');
      return { scores: Object.fromEntries(ds.map((d) => { const r = T.of(d); return [d, { score: r.score, known: r.known }]; })) };
    }),
    'GET /api/market/feedback': (_, q) => call(() => ({ open: T.open(q.get('seller') || undefined) })),
    'POST /api/market/feedback': (b) => serial(() => call(async () => { const r = await T.give({ invoice: typeof b?.invoice === 'string' ? b.invoice : refuse(400, 'body', 'invoice: its hash'), text: b?.text }); changed(); return r; })),
  };
}
