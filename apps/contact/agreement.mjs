// SPDX-License-Identifier: AGPL-3.0-only
// Agreements, their states and the signed facts of the market (design/market.md §2 "Agreement", §7): pure code, no I/O.
//
//   agreement  { body: { v: "sigelo-agreement/0", listing, entry, seller, buyer, gross, vat_rate, currency,
//                deliverable: { sha256, size, preview_sha256? } | { kind: "result" } | { kind: "session", minutes,
//                window_days, refund: "pro_rata" } (a paid video session, design/video-sale.md) | { kind: "stream", minutes, window_days, viewers,
//                refund: "pro_rata" } (a seat at a live stream to 2 to 6 viewers, design/video-sale.md §2b), deadline, settle: { kind, provider?,
//                tx?, days? }, iat }, sigs: { seller, buyer? } }   seller and buyer: original DIDs; each sig over
//                "sigelo\n" ‖ JCS(body) (SPEC §3) by that party's current key; the invoice names sha256(JCS(body)).
//   receipt    { body: { v: "sigelo-receipt/0", did, order, invoice, agreement, method, ref, total_gross, currency, iat },
//                sig, bundle }   the seller's own word that it was paid: what a missed fact carries as its proof.
//   fact       { body: { v: "sigelo-fact/0", kind: "missed", did, agreement, proof, iat }, sig, bundle }   signed by the
//                buyer; proof: the seller's receipt, or the buyer's payment reference { method, ref, tx_proof? }.
// A signed object carries its signer's chain (genesis and rotations only); it is checked offline (SPEC §9): the chain, its
// current DID the signer, that chain's original DID the party named.
//
// States (§7). A deal is an order; it has an agreement where something is delivered by the app (a digital file, a
// service's result) or held by an escrow; goods without one start at "ordered":
//   prepay       draft → signed → invoiced → paid → released → delivered → done        goods: ordered → invoiced → paid → shipped → delivered → done
//   on_delivery  draft → signed → invoiced → shipped → delivered → paid → done        goods: ordered → invoiced → shipped → delivered → paid → done
//   escrow       draft → signed → funded → released → delivered → done                (an agreement always)
//   invoice_net  draft → signed → released → delivered → invoiced → paid → done        goods: ordered → shipped → delivered → invoiced → paid → done
// and from the side: expired (invoiced and unpaid, or on_delivery unshipped, at the deadline), missed (paid and not
// released at the deadline; a file that does not match), disputed (escrow, any state after funded, ended by the provider).
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, did as didOf, verify, verifySig } from 'sigelo';
import { fail, signAs } from './kdf.mjs';
import { chainOnly } from './statement.mjs';

export const AGREEMENT_V = 'sigelo-agreement/0', RECEIPT_V = 'sigelo-receipt/0', FACT_V = 'sigelo-fact/0';
export const KINDS = ['prepay', 'on_delivery', 'escrow', 'invoice_net'];
export const CHAINS = Object.freeze({
  prepay: ['draft', 'signed', 'invoiced', 'paid', 'released', 'delivered', 'done'],
  on_delivery: ['draft', 'signed', 'invoiced', 'shipped', 'delivered', 'paid', 'done'],
  escrow: ['draft', 'signed', 'funded', 'released', 'delivered', 'done'],
  invoice_net: ['draft', 'signed', 'released', 'delivered', 'invoiced', 'paid', 'done'],
});
export const GOODS = Object.freeze({
  prepay: ['ordered', 'invoiced', 'paid', 'shipped', 'delivered', 'done'],
  on_delivery: ['ordered', 'invoiced', 'shipped', 'delivered', 'paid', 'done'],
  invoice_net: ['ordered', 'shipped', 'delivered', 'invoiced', 'paid', 'done'],
});
export const SIDE = ['expired', 'missed', 'disputed'];
export const ENDED = new Set(['done', ...SIDE]);
export const DAYS_MIN = 7, DAYS_MAX = 60, SILENCE_S = 7 * 86400;
const DAY = 86400;
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const DID = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{20,80}$/, HEX64 = /^[0-9a-f]{64}$/;

/** The states of a deal: its kind's chain, with an agreement or as goods. */
export function chainOf(kind, withAgreement) {
  // An escrow order before its agreement came (the buyer's side): the escrow chain all the same.
  const c = withAgreement || kind === 'escrow' ? CHAINS[kind] : GOODS[kind];
  if (!c) fail('market_settle', withAgreement ? `settle: one of ${KINDS.join(', ')}` : 'escrow needs an agreement: a digital file or a service');
  return c;
}
/** Whether a deal in `state` may go to `to`: the next state of its chain, or a side state where §7 allows it. */
export function canStep(kind, withAgreement, state, to) {
  const c = chainOf(kind, withAgreement), i = c.indexOf(state);
  if (ENDED.has(state)) return false;
  if (to === 'disputed') return kind === 'escrow' && i >= c.indexOf('funded');
  // Expired: nothing paid yet at the deadline (an invoice_net's invoice comes after delivery: overdue, never expired).
  if (to === 'expired') return ['draft', 'ordered', 'signed'].includes(state) || (state === 'invoiced' && kind !== 'invoice_net');
  // Missed: paid (or funded) and nothing released at the deadline; or released and the file did not match.
  if (to === 'missed') return withAgreement && ((state === 'paid' && kind === 'prepay') || (state === 'funded' && kind === 'escrow') || state === 'released');
  return i >= 0 && c[i + 1] === to;
}
/** The deal moved to `to` (canStep or throws market_state): its state and history. */
export function step(deal, to, at) {
  if (!canStep(deal.settle, deal.agreement !== null, deal.state, to)) fail('market_state', `${deal.state} → ${to}: not a step of ${deal.settle}${deal.agreement !== null ? '' : ' (goods)'}`);
  deal.state = to;
  deal.history.push({ state: to, at });
  return deal;
}

/**
 * The session gate (design/video-sale.md §6): whether a paid video session may be held. Open once its order is paid, by any
 * way the market settles: on the seller's side settle.mjs markPaid (Mark paid by hand, a Monero txid with its tx proof
 * checked, the keeper's Monero poll, a Stripe webhook or its 30 s poll) and escrowEvent funded (an escrow provider's
 * webhook or its 60 s poll); on the buyer's side the seller's signed receipt (status paid) or status funded. Each moves
 * the deal to paid (funded under escrow); the gate reads the state, so every one of them opens it and nothing else does.
 * Closed again by missed, disputed or expired. → null (not a session nor a stream), else { kind: "session" | "stream", open, minutes, viewers? (a stream),
 * window_days, refund, paid_at, until } (until: the window's end, unix seconds; null before payment).
 */
export function gateOf(deal) {
  const dv = deal?.ag?.body?.deliverable;
  if (dv?.kind !== 'session' && dv?.kind !== 'stream') return null;
  const c = CHAINS[deal.settle], i = c ? c.indexOf(deal.state) : -1, p = c ? c.indexOf(deal.settle === 'escrow' ? 'funded' : 'paid') : -1;
  const open = i >= 0 && p >= 0 && i >= p;
  const paidAt = deal.paid?.at ?? deal.history?.find((h) => h.state === 'paid' || h.state === 'funded')?.at ?? null;
  return { kind: dv.kind, open, minutes: dv.minutes, ...(dv.kind === 'stream' && { viewers: dv.viewers }), window_days: dv.window_days, refund: dv.refund, paid_at: open ? paidAt : null, until: open && paidAt !== null ? paidAt + dv.window_days * DAY : null };
}

export const hashOf = (body) => bytesToHex(sha256(utf8ToBytes(canonicalize(body))));

/** An agreement's body, checked (shape and values): → it, or throws market_agreement. */
export function checkBody(b) {
  const keys = ['v', 'listing', 'entry', 'seller', 'buyer', 'gross', 'vat_rate', 'currency', 'deliverable', 'deadline', 'settle', 'iat'];
  if (!isObj(b) || b.v !== AGREEMENT_V || Object.keys(b).length !== keys.length || !keys.every((k) => Object.hasOwn(b, k))) fail('market_agreement', `body: {${keys.join(', ')}}`);
  if (typeof b.listing !== 'string' || b.listing.length > 64 || typeof b.entry !== 'string' || b.entry.length > 40) fail('market_agreement', 'listing, entry');
  if (!DID.test(b.seller) || !DID.test(b.buyer) || b.seller === b.buyer) fail('market_agreement', 'seller, buyer: two DIDs');
  if (!/^[1-9][0-9]{0,13}$/.test(b.gross) || !/^[A-Z]{3}$/.test(b.currency) || !(typeof b.vat_rate === 'number' || typeof b.vat_rate === 'string')) fail('market_agreement', 'gross, vat_rate, currency');
  const d = b.deliverable;
  const file = isObj(d) && Object.keys(d).every((k) => ['sha256', 'size', 'preview_sha256'].includes(k)) && HEX64.test(d.sha256) && Number.isSafeInteger(d.size) && d.size > 0 && (d.preview_sha256 === undefined || HEX64.test(d.preview_sha256));
  const result = isObj(d) && Object.keys(d).length === 1 && d.kind === 'result';
  const session = isObj(d) && Object.keys(d).sort().join() === 'kind,minutes,refund,window_days' && d.kind === 'session' && Number.isSafeInteger(d.minutes) && d.minutes >= 1 && d.minutes <= 480
    && Number.isSafeInteger(d.window_days) && d.window_days >= 1 && d.window_days <= 90 && d.refund === 'pro_rata';
  const stream = isObj(d) && Object.keys(d).sort().join() === 'kind,minutes,refund,viewers,window_days' && d.kind === 'stream' && Number.isSafeInteger(d.minutes) && d.minutes >= 1 && d.minutes <= 480
    && Number.isSafeInteger(d.window_days) && d.window_days >= 1 && d.window_days <= 90 && Number.isSafeInteger(d.viewers) && d.viewers >= 2 && d.viewers <= 6 && d.refund === 'pro_rata';
  if (!file && !result && !session && !stream) fail('market_agreement', 'deliverable: { sha256, size, preview_sha256? }, { kind: "result" }, { kind: "session", minutes, window_days, refund } or { kind: "stream", minutes, window_days, viewers, refund }');
  if (!Number.isSafeInteger(b.deadline) || !Number.isSafeInteger(b.iat) || b.deadline <= b.iat) fail('market_agreement', 'deadline after iat');
  const s = b.settle;
  if (!isObj(s) || !KINDS.includes(s.kind) || !Object.keys(s).every((k) => ['kind', 'provider', 'tx', 'days'].includes(k))) fail('market_agreement', `settle: { kind: ${KINDS.join(' | ')}, provider?, tx?, days? }`);
  if (s.kind === 'invoice_net' && !(Number.isSafeInteger(s.days) && s.days >= DAYS_MIN && s.days <= DAYS_MAX)) fail('market_agreement', `settle.days: ${DAYS_MIN} to ${DAYS_MAX} for invoice_net`);
  if (s.kind === 'escrow' && !(typeof s.provider === 'string' && s.provider.length <= 40)) fail('market_agreement', 'settle.provider for escrow');
  return b;
}

/** A signed object { body, sig, bundle } by identity id (the carrier's: { sign | secret, bundle }). */
export const signed = (id, body) => ({ body, sig: signAs(id, body), bundle: chainOnly(id.bundle) });

/**
 * A signature by the party whose original DID is `original`, checked against the chain it came with (SPEC §9, offline):
 * → { did (current), original }, or throws market_sig.
 */
export function checkSig(bundle, body, sig, original, now) {
  if (!isObj(bundle) || (bundle.bindings?.length ?? 0) + (bundle.attestations?.length ?? 0) + (bundle.issuers?.length ?? 0) > 0) fail('market_sig', 'bundle: the chain only');
  let r;
  try { r = verify(bundle, now); } catch (e) { fail('market_sig', `the chain does not verify (${e.message})`); }
  if (original !== undefined && r.chain[0] !== original) fail('market_sig', 'signed by another identity than the party named');
  const g = [bundle.genesis, ...(bundle.rotations ?? []).map((x) => x.next_genesis)].find((x) => { try { return didOf(x) === r.did; } catch { return false; } });
  if (!g || typeof sig !== 'string' || !verifySig(g.key, body, sig)) fail('market_sig', 'the signature does not verify under the current key');
  return { did: r.did, original: r.chain[0] };
}

/** A received agreement { body, sigs, bundles: { seller?, buyer? } } checked: body, each signature present. → { hash, both }. */
export function checkAgreement(a, now) {
  if (!isObj(a) || !isObj(a.sigs) || !isObj(a.bundles)) fail('market_agreement', '{ body, sigs, bundles }');
  checkBody(a.body);
  if (typeof a.sigs.seller !== 'string') fail('market_agreement', 'the seller signs first');
  checkSig(a.bundles.seller, a.body, a.sigs.seller, a.body.seller, now);
  if (a.sigs.buyer !== undefined) checkSig(a.bundles.buyer, a.body, a.sigs.buyer, a.body.buyer, now);
  return { hash: hashOf(a.body), both: a.sigs.buyer !== undefined };
}

/** The seller's receipt of a payment (signed): what proves, later, that it was paid. */
export function receiptBody({ did, order, invoice, agreement = null, method, ref, total_gross, currency, iat }) {
  if (typeof method !== 'string' || method.length > 20 || typeof ref !== 'string' || ref === '' || ref.length > 200) fail('body', 'method and ref: words, ref at most 200');
  return { v: RECEIPT_V, did, order, invoice, agreement, method, ref, total_gross, currency, iat };
}
export function checkReceipt(r, original, now) {
  if (!isObj(r) || !isObj(r.body) || r.body.v !== RECEIPT_V) fail('market_receipt', `not a ${RECEIPT_V}`);
  checkSig(r.bundle, r.body, r.sig, original, now);
  return r.body;
}

/** The buyer's missed fact (§7): signed by the buyer over the agreement's hash and the proof of payment. */
export function missedBody({ did, agreement, proof, iat }) {
  if (!HEX64.test(agreement) || !isObj(proof)) fail('body', 'agreement: a SHA-256; proof: the receipt or the payment');
  return { v: FACT_V, kind: 'missed', did, agreement, proof, iat };
}
export function checkFact(f, original, now) {
  if (!isObj(f) || !isObj(f.body) || f.body.v !== FACT_V || f.body.kind !== 'missed' || !HEX64.test(f.body.agreement ?? '')) fail('market_fact', `not a ${FACT_V} missed`);
  checkSig(f.bundle, f.body, f.sig, original, now);
  return f.body;
}

/** A deadline in days from now, at least one. */
export const deadlineOf = (iat, days) => iat + Math.max(1, days) * DAY;

// ---- hour rentals (rental.mjs, design/market.md §7 and §9): a block is one paid invoice of the agreement; its hours the
// invoice's quantity of the entry. The link is the delivery: a block whose link was up is delivered and done at its end; a
// block whose link never came up within UP_S of its payment is missed.
export const HOUR = 3600, UP_S = DAY;
const BLOCK_PAID = new Set(['paid', 'funded', 'done']);   // market-facts.mjs PAID
/** The blocks of an hour agreement from its paid invoices: [{ block, hours, paid_at, invoice }], in block order. */
export function blocksOf(invoices, entryId) {
  const paid = invoices.filter((i) => BLOCK_PAID.has(i.status) && Number.isSafeInteger(i.paid_at)).sort((a, b) => a.paid_at - b.paid_at);
  return paid.map((i, n) => ({ block: Number.isSafeInteger(i.block) ? i.block : n, hours: (i.lines ?? []).filter((l) => l?.entry === entryId).reduce((s, l) => s + (Number.isSafeInteger(l.qty) ? l.qty : 0), 0), paid_at: i.paid_at, invoice: i.hash }))
    .filter((b) => b.hours > 0).sort((a, b) => a.block - b.block);
}
/** When each block runs: a block starts at its payment or at the end of the one before, and lasts its hours. */
export function scheduleOf(blocks) {
  let end = 0;
  return blocks.map((b) => { const from = Math.max(b.paid_at, end); end = from + b.hours * HOUR; return { ...b, from, until: end }; });
}
