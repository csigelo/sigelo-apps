// SPDX-License-Identifier: AGPL-3.0-only
// Orders, invoices, agreements, payment and release between two contacts (design/market.md §2, §6, §7, M3 and M4;
// apps/agent/MARKET.md "Orders, invoices, delivery"; UI-API.md "Market: orders and invoices"). One engine per identity,
// run by whatever holds its session: the page (the app) or the watcher (the computer's sidecar, `sigelo-agent watch`,
// the host). It never holds money: it names where to pay (the seller's own Monero subaddress, Stripe link, coin address,
// bank account, escrow provider), and moves when a payment is proven or the seller says so.
//
//   const D = makeDeals({ carrier, market, base?, clock?, providers?, fetch?, onLine?, onEvent?, sendBig? })
//   await D.take(m)              a contact's message with a deal label (DEAL_LABELS), or a file (type 'file'): its step
//   await D.order({ to, lines: [{ entry, qty, title?, gross?, vat_rate? }], settle, listing?, buyer? }) → the buyer's draft;
//   await D.confirm(id)          … sent (the seller's sidecar answers its invoice, or its agreement first)
//   await D.invoice(order, { dryRun })   the seller issues (again) by hand; D.paid(invoice, { method, ref }) Mark paid;
//   await D.requote(order)       the buyer: a Monero quote past its 15 minutes, a new price asked (the seller's engine answers it)
//   await D.offer(to, entry)     the seller: a listing's card into a chat (a pairing by its public code, Send to a chat)
//   D.listings({ peer })         the buyer: the cards sellers sent here, newest first
//   await D.refund(order, { amount?, used_s?, pay })   the buyer: a refund invoice to the seller (design/video-sale.md §3): a
//                                new invoice from the buyer, paid by the seller; a session's default the unused minutes, pro rata
//   await D.refunded(order, { method, ref })   the seller: Mark refunded (the network fee is the seller's)
//   await D.extend(order, minutes?)   the seller: "Add 15 min" on a paid session, a new order of the same listing priced pro rata
//                                (addPrice), its agreement to the buyer (who keeps it beside the session's, to sign and pay)
//   D.held(order), await D.sessionMissed(order)   session.mjs: a session or stream held (closed); the buyer's missed fact at
//                                its window's end unused
//   await D.again(order)         the buyer: Download again, a paid file within AGAIN_S of payment (the seller's engine re-seals it)
//   await D.claim(invoice, { method, ref, proof? })   the buyer says how it paid (a Monero txid and tx proof are checked)
//   await D.sign(order)          the buyer signs the seller's agreement (Signed by both)
//   await D.deliver(order, file) the seller sends a service's result, or a file by hand; D.ship(order, { carrier, tracking });
//   await D.received(order), D.accept(order)   the buyer: the parcel came; the result is accepted
//   await D.tick()               polls (Stripe 30 s, escrow 60 s, Monero), deadlines (expired, missed), services' 7 days, overdue
//   await D.stripeHook(raw, sigHeader), D.escrowHook(raw)   a provider's webhook (UI-API.md "Payment webhooks")
//   D.orders({ since, peer }), D.invoices({ since }), D.agreements({ since }), D.view(order), D.ubl(invoice)
//   D.settings(), D.setSettings(patch), D.webhooks(), D.addWebhook({ url, events }), D.removeWebhook(id)
//   D.factsSource()              the trust score's and rental's reader (factsOf below); D.factsSource.issue(o) an hour block's invoice;
//                                D.factsSource.block(o) an hour block's link: ran (the seller), up now (the buyer) (rentalBlock)
//
// Wire (labels; the content, a JSON object, inside the end-to-end envelope like any message):
//   sigelo-order/0      { typ: "order", id (16 hex), lines: [{ entry, qty }], settle, listing, buyer: { name, address?, country?, vat_id?, peppol? }, ahead? }
//                       ahead: a video file's locked copy now (true, the default) or after payment (false): the buyer's pick
//                       address: { street?, zip?, city? } (EN 16931 BT-50, BT-53, BT-52), or one line (older orders); country: ISO 3166 alpha-2
//                       { typ: "paid", id, invoice (nonce), method, ref, proof? }          the buyer's claim
//                       { typ: "received", id, sha256? } · { typ: "accepted", id, signed }  the buyer: it came; accepted (signed)
//                       { typ: "requote", id }            the buyer: the quote's 15 minutes ran out; a new invoice, priced now
//                       { typ: "again", id }              the buyer: Download again (a paid file, within 30 days of payment)
//                       { typ: "refund", id, invoice }    the buyer: a refund invoice (sigelo-invoice/0, the buyer the payee)
//                       { typ: "refund_withdrawn", id, invoice (its nonce) }   the buyer: the refund asked, withdrawn unanswered
//                       { typ: "listing", entry, seller: { name, country, currency }, ask }   the seller: one listing's card
//                                                         (an entry as its catalog serves it, catalog.mjs checkEntry), Book or Buy
//                       { typ: "status", id, state, … }   the seller: refused {why}, paid {receipt}, shipped {carrier, tracking},
//                                                         released {mode, sha256, key?, sealed?}, funded, done, disputed,
//                                                         ahead {sealed, size} (a locked copy on its way; no state),
//                                                         again {key, sealed, sha256} | again {refused: why} (Download again),
//                                                         refunded {method, ref} (Mark refunded)
//   sigelo-invoice/0    the invoice (invoice.mjs)
//   sigelo-agreement/0  { id, body, sigs, bundles }  the seller's draft, then the buyer's countersigned copy (agreement.mjs)
//   sigelo-fact/0       { id, fact }  the buyer's missed fact (agreement.mjs)
// The state file <base>.deals.json (0600): deals by order id, invoices by nonce, the settings (keys included), the
// accounting webhooks and what is owed to them, sequence numbers for ?since=.
import { hmac } from '@noble/hashes/hmac.js';
import { md5 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { MsgError } from './kdf.mjs';
import { chainOnly } from './statement.mjs';
import * as A from './agreement.mjs';
import * as I from './invoice.mjs';
import * as V from './delivery.mjs';
import * as C from './catalog.mjs';
import { reverseCharge, vatIdOf, EU } from './vatid.mjs';

export const ORDER_LABEL = 'sigelo-order/0', INVOICE_LABEL = 'sigelo-invoice/0', AGREEMENT_LABEL = 'sigelo-agreement/0', FACT_LABEL = 'sigelo-fact/0';
export const DEAL_LABELS = new Set([ORDER_LABEL, INVOICE_LABEL, AGREEMENT_LABEL, FACT_LABEL]);
export const DEALS_V = 'sigelo-deals/0';
// A Monero quote holds QUOTE_S (the §6.3 invoice's exp; design/video-sale.md §3); the optional rate fetch runs hourly.
export const QUOTE_S = 15 * 60, RATE_POLL_S = 3600;
/**
 * The price of 1 XMR from one public exchange, Kraken (its public Ticker, no account, no key): GET
 * https://api.kraken.com/0/public/Ticker?pair=XMR<EUR|USD>, the last trade's price (result.<pair>.c[0]). The request carries
 * nothing of the seller's: no header, no body, no cookie; Kraken sees the network address it comes from. Off unless the
 * seller turns it on (xmr_rate_fetch); the rate typed by hand stays the fallback.
 */
export const RATE_EXCHANGE = { name: 'Kraken', currencies: ['EUR', 'USD'], url: (cur) => `https://api.kraken.com/0/public/Ticker?pair=XMR${cur}` };
/** The exchange's answer → cents per XMR (a string), or throws rate. */
export async function fetchRate(fetchFn, currency) {
  if (!RATE_EXCHANGE.currencies.includes(currency)) throw new MsgError('rate', `${RATE_EXCHANGE.name} lists Monero against ${RATE_EXCHANGE.currencies.join(' and ')} only, not ${currency}`);
  const r = await fetchFn(RATE_EXCHANGE.url(currency), { method: 'GET', redirect: 'error', signal: AbortSignal.timeout?.(15000) });
  if (!r.ok) throw new MsgError('rate', `${RATE_EXCHANGE.name}: HTTP ${r.status}`);
  const j = await r.json(), x = isObj(j?.result) ? Object.values(j.result)[0] : null, p = Array.isArray(x?.c) ? String(x.c[0]) : '';
  const m = /^([0-9]{1,10})(?:\.([0-9]+))?$/.exec(p);
  if (!m || (Array.isArray(j.error) && j.error.length)) throw new MsgError('rate', `${RATE_EXCHANGE.name}: no price in its answer`);
  const cents = BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0').slice(0, 2));
  if (cents < 1n) throw new MsgError('rate', `${RATE_EXCHANGE.name}: a price of zero`);
  return String(cents);
}
// Download again (design/video-sale.md §2): a paid file, re-sealed by the seller, for 30 days after payment, at most
// AGAIN_PER_DAY a day (each is a new sealed copy of the whole file), none once a refund was asked.
export const AGAIN_S = 30 * 86400, AGAIN_PER_DAY = 3;
// A Monero payment counts once it has XMR_CONFIRMATIONS and no unlock time (a transaction in the pool, or locked, can still
// vanish or never be spendable), and only when it was seen within its quote (QUOTE_S) and QUOTE_GRACE_S more: a later one
// was priced at an old rate, and the seller decides (Mark paid, or ask the difference). New prices: at most REQUOTE_MAX an
// order; the poll watches the current quote and the REQUOTE_WATCH before it.
export const DIFF_NOTE = / was paid [0-9.]+ XMR after its price expired; this invoice asks the rest in Monero/;
export const XMR_CONFIRMATIONS = 10, QUOTE_GRACE_S = 5 * 60, REQUOTE_MAX = 10, REQUOTE_WATCH = 2;
/**
 * A Monero payment as the seller's wallet reports it (moneroRpc seen or check, a stub's fixture): { transfers: [{ txid,
 * amount, confirmations, unlock_time, locked, timestamp, pool }] }, or one transfer's fields on the answer itself. → { received
 * (atomic, all of them, the pool's too), counted (those with XMR_CONFIRMATIONS, out of the pool, unlock_time 0, not locked),
 * confirmations (the fewest), txid, at (the earliest time the wallet gives, or null), list: [{ txid, amount, at }] (each
 * transfer, its own time or null) }; amounts as BigInt.
 */
export function xmrOf(v) {
  const ts = Array.isArray(v?.transfers) ? v.transfers : v?.good ? [{ txid: v.txid ?? null, amount: v.received, confirmations: v.confirmations, unlock_time: v.unlock_time, locked: v.locked, timestamp: v.timestamp, pool: v.in_pool === true || v.pool === true }] : [];
  let received = 0n, counted = 0n, confirmations = null, at = null, txid = null;
  const list = [];
  for (const t of ts) {
    const a = /^[0-9]{1,20}$/.test(String(t?.amount ?? '')) ? BigInt(String(t.amount)) : 0n;
    if (a === 0n) continue;
    const c = Number.isSafeInteger(t.confirmations) && t.confirmations > 0 ? t.confirmations : 0;
    received += a;
    confirmations = confirmations === null ? c : Math.min(confirmations, c);
    txid ??= typeof t.txid === 'string' ? t.txid : null;
    if (t.pool !== true && c >= XMR_CONFIRMATIONS && (t.unlock_time === 0 || t.unlock_time === '0') && t.locked !== true) counted += a;
    const ta = Number.isSafeInteger(t.timestamp) && t.timestamp > 0 ? t.timestamp : null;
    if (ta !== null) at = at === null ? ta : Math.min(at, ta);
    list.push({ txid: typeof t.txid === 'string' ? t.txid.toLowerCase() : null, amount: a, at: ta });
  }
  return { received, counted, confirmations: confirmations ?? 0, txid, at, list };
}
/**
 * When an invoice's Monero payment was made, for its quote (xmrSeen): each transfer at the wallet's own time; one the wallet
 * gives no time for (a tx proof's answer) at the buyer's claim only when the claim names that very transaction, else when
 * this side first saw it (first). The buyer's word never moves a transfer the wallet timed, nor any other transfer. The
 * payment is made when the transfers, in time order, reach the amount asked; short of it, at the last one. → unix seconds.
 */
export function xmrPaidAt(list, amount, { claim = null, first }) {
  const ref = typeof claim?.ref === 'string' ? claim.ref.toLowerCase() : null;
  const ts = list.map((t) => ({ a: t.amount, at: t.at ?? (ref && t.txid === ref && Number.isSafeInteger(claim.at) ? Math.min(claim.at, first) : first) })).sort((x, y) => x.at - y.at);
  let sum = 0n, at = first;
  for (const t of ts) { sum += t.a; at = t.at; if (sum >= amount) break; }
  return at;
}
/**
 * A session's unused minutes as money (design/video-sale.md §2 refund rule): gross × unused seconds / all its seconds, in
 * cents, rounded half up; used_s the connected seconds (0: nothing held, all of it back). → cents as a string.
 */
export function unusedRefund(gross, minutes, usedS = 0) {
  const all = BigInt(minutes) * 60n, used = BigInt(Math.max(0, Math.min(Number(usedS) | 0, minutes * 60)));
  return String((2n * BigInt(gross) * (all - used) + all) / (2n * all));
}
/** Minutes added to a paid session (its seller's "Add 15 min"): the listing's gross × added ÷ its minutes, in cents, rounded half up. */
export const ADD_MINUTES = 15;
/** A live stream's seat (design/video-sale.md §2b): held by a paid order, or by an unpaid one younger than SEAT_HOLD_S; an
 *  older unpaid order stays (it may still be paid) but holds no seat. One open unpaid order a buyer a listing. */
export const SEAT_HOLD_S = 30 * 60;
const ENDED = ['refused', 'expired', 'missed', 'done', 'disputed'];
// The buyer's states a seller's refusal may end: the order sent, or the seller's agreement not yet signed by the buyer.
const REFUSABLE = new Set(['ordered', 'draft']);
const holdSince = (x) => x.ag?.body?.iat ?? x.at;
/** A stream order's seat: 'paid' (held), 'held' (unpaid, within SEAT_HOLD_S), 'lapsed' (unpaid, older), or null (ended). */
export function seatOf(x, t) {
  if (x.held || ENDED.includes(x.state)) return null;
  if (A.gateOf(x)?.open) return 'paid';
  return t - holdSince(x) < SEAT_HOLD_S ? 'held' : 'lapsed';
}
export function addPrice(gross, minutes, added = ADD_MINUTES) {
  const all = BigInt(minutes);
  return String((2n * BigInt(gross) * BigInt(added) + all) / (2n * all));
}
export const DAY = 86400, STRIPE_POLL_S = 30, ESCROW_POLL_S = 60, MONERO_POLL_S = 60, OVERDUE_S = 14 * DAY, STRIPE_TOLERANCE_S = 300, HOOK_TRIES = 5;
export const EVENTS = ['invoice.issued', 'invoice.paid', 'agreement.signed', 'delivery.done', 'delivery.missed', 'credit_note.issued'];
// Stripe's amounts are in the currency's smallest unit (docs.stripe.com/currencies): none for these zero-decimal ones, a
// thousandth for these three-decimal ones; the catalog's are hundredths everywhere. → hundredths, or null (not whole).
export const STRIPE_ZERO = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
export const STRIPE_THREE = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND']);
export const stripeCents = (n, cur) => (!Number.isSafeInteger(n) || n < 0 ? null : STRIPE_ZERO.has(cur) ? BigInt(n) * 100n : STRIPE_THREE.has(cur) ? BigInt(n) / 10n : BigInt(n));
export const ESCROW_CURRENCIES = { 'escrow.com': ['USD', 'EUR', 'GBP', 'AUD', 'CAD'], trustap: ['USD', 'EUR', 'GBP'], kleros: [] };
const SETTINGS = ['xmr_rate', 'xmr_rate_fetch', 'stripe_whsec', 'public_url', 'escrow', 'deadline_days', 'net_days', 'ahead', 'peppol', 'auto', 'dry_run', 'address', 'contact'];
const PARTS = (o, keys) => isObj(o) && Object.keys(o).length > 0 && Object.keys(o).every((k) => keys.includes(k) && typeof o[k] === 'string' && o[k] !== '' && o[k].length <= 120 && !/[\u0000-\u001f]/.test(o[k]));
const fail = (check, why) => { throw new MsgError(check, why); };
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const hex = bytesToHex;
const oneLine = (t, n = 120) => String(t ?? '').replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, n);
const money = (c, cur) => `${I.amountOf(c)} ${cur}`;
const invNo = (n) => `INV-${String(n).padStart(6, '0')}`;
/** Atomic units (10^-12 XMR) → "0.0123" (up to 12 decimals, trailing zeros dropped). */
const xmrText = (a) => { const s = String(a).padStart(13, '0'), f = s.slice(-12).replace(/0+$/, ''); return `${s.slice(0, -12)}${f ? `.${f}` : ''}`; };
/** "0.0123" (xmrText's) → atomic units, or null. */
const xmrAtomic = (t) => { const m = /^([0-9]{1,8})(?:\.([0-9]{1,12}))?$/.exec(String(t)); return m ? BigInt(m[1]) * 10n ** 12n + BigInt((m[2] ?? '').padEnd(12, '0')) : null; };
/** The XMR paid late before a difference invoice (atomic, 0n for any other): the seller's record, else its note's figure. */
const lessOf = (r) => {
  if (r?.less !== undefined && /^[0-9]{1,20}$/.test(String(r.less))) return BigInt(r.less);
  const m = / was paid ([0-9.]+) XMR after its price expired/.exec(r?.invoice?.note ?? '');
  return (m && xmrAtomic(m[1])) ?? 0n;
};
const SERVICE_UNITS = new Set(['hour', 'task']);
const COUNTRY = /^[A-Z]{2}$/;
/**
 * A buyer's VAT number (design/video-sale.md §3): optional; an EU one (its prefix an EU state's, EL for Greece) must pass its
 * format and check digit (vatid.mjs), kept as normalised; another prefix only its shape. → the number, or null (refused).
 */
const vatOk = (v) => {
  if (typeof v !== 'string') return null;
  const x = vatIdOf(v), p = x.id.slice(0, 2);
  if (EU.includes(p === 'EL' ? 'GR' : p) || p === 'GR') return x.valid ? x.id : null;
  return /^[A-Z]{2}[A-Z0-9]{2,13}$/.test(x.id) ? x.id : null;
};
/**
 * The card Stripe reports for a Checkout Session (its payment_intent expanded, with latest_charge; or an older API's
 * charges): → { brand, last4, network?, network_ref? } for the invoice's BG-18, or null when it does not say.
 */
export function cardOf(o) {
  const pi = isObj(o?.payment_intent) ? o.payment_intent : isObj(o) && o.object === 'payment_intent' ? o : null;
  const ch = isObj(pi?.latest_charge) ? pi.latest_charge : pi?.charges?.data?.[0];
  const c = ch?.payment_method_details?.card;
  if (!isObj(c) || typeof c.last4 !== 'string' || !/^[0-9]{4}$/.test(c.last4) || typeof c.brand !== 'string' || !/^[a-z_]{2,30}$/.test(c.brand)) return null;
  return { brand: c.brand, last4: c.last4, ...(typeof c.network === 'string' && /^[a-z_]{2,30}$/.test(c.network) && { network: c.network }),
    ...(typeof c.network_transaction_id === 'string' && /^[\x21-\x7e]{1,100}$/.test(c.network_transaction_id) && { network_ref: c.network_transaction_id }) };
}

export function makeDeals({ carrier, market, base = carrier.statePath.replace(/(\.carrier)?\.json$/, ''), clock = carrier.clock, providers = {}, fetch: fetchFn = globalThis.fetch?.bind(globalThis), onLine = () => {}, onEvent = () => {}, sendBig = null, usedOf: usedOf0 = null }) {
  // usedOf(order) → this side's connected seconds of a paid session (the session engine's count, session.mjs list), or
  // null: read when a refund of a session comes, kept beside the buyer's count. Set later by the host (setUsedOf).
  let usedOf = usedOf0;
  const F = carrier.platform.files;
  const path = `${base}.deals.json`;
  const now = () => clock();
  const emit = (e) => { try { onEvent(e); } catch {} };
  const fresh = () => ({ v: DEALS_V, seq: 0, inv_seq: 0, settings: {}, deals: {}, invoices: {}, hooks: [], owed: [], overdue: {}, polled: {} });
  const read = () => { const b = F.read(path); if (b === null) return fresh(); try { return { ...fresh(), ...parseBytes(b) }; } catch { return fail('market_file', `${path} is not JSON: restore it, or remove it to start again`); } };
  const locked = (fn) => carrier.platform.transact(path, () => { const s = read(); const r = fn(s); F.write(path, utf8ToBytes(JSON.stringify(s))); return r; }, 'sigelo deals');
  const bump = (s, o) => { s.seq += 1; o.seq = s.seq; return o; };
  const me = () => { const id = carrier.identity(), r = verify(chainOnly(id.bundle), now()); return { id, did: r.did, original: r.chain[0] }; };
  const setup = () => market.market().setup ?? null;
  const send = async (to, content, label) => {
    try { return await carrier.send(to, content, { label }); } catch (e) { emit({ type: 'deal_send_failed', to, label, check: e.check ?? 'send', detail: e.message }); return { status: 'refused', code: e.check }; }
  };
  const nameOf = (did) => carrier.contacts().contacts.find((c) => c.did === did && !c.revoked)?.name ?? null;
  const line = (did, dir, kind, id, text) => { try { onLine({ did, name: nameOf(did), dir, kind, id, text }); } catch {} };
  const dealOf = (s, id) => { const d = s.deals[id]; if (!d) fail('market_order_unknown', `no order ${id} here`); return d; };
  const invoiceKey = (s, x) => (s.invoices[x] ? x : Object.values(s.invoices).find((v) => v.role === 'seller' && v.invoice.id === x)?.invoice.nonce ?? fail('market_invoice_unknown', `no invoice ${x} here`));
  // ---- hour rentals (rental.mjs; design/market.md §7): a service's result sold by the hour, access specialist. Its link is
  // the delivery: a paid block whose link was up is delivered and done at the block's end; one whose link never came up
  // within A.UP_S of its payment is missed. The deadline's missed does not apply to it.
  const hourOf = (d) => Boolean(d?.ag && d.ag.body.deliverable.kind === 'result' && d.lines?.[0]?.unit === 'hour');
  const accessOf = (d) => {
    const es = d.role === 'seller' ? market.catalog()?.catalog?.entries : Object.values(market.market?.()?.cache ?? {}).find((x) => x?.catalog?.did === d.peer)?.catalog?.entries;
    return (Array.isArray(es) ? es : []).find((e) => e?.id === d.ag.body.entry)?.access ?? null;
  };
  const rentalOf = (d) => hourOf(d) && (d.rental === true || accessOf(d) === 'specialist');
  /** An hour order's blocks, scheduled (A.blocksOf, A.scheduleOf) from its paid invoices as this side knows them. */
  const planOf = (s, d) => A.scheduleOf(A.blocksOf(Object.values(s.invoices).filter((r) => r.order === d.id).map((r) => ({ hash: r.key, status: r.status, paid_at: r.paid?.at, lines: r.invoice.lines, block: r.block })), d.ag.body.entry));

  // ---- settings (UI-API.md PUT /api/market/pay): those the M1 setup does not hold
  function settings() {
    const s = read().settings, { stripe_whsec: w, escrow, ...rest } = s;
    const { hook_secret: _h, ...shown } = rest, u = hookUrl(s);
    return { ...shown, stripe_whsec: Boolean(w), escrow: escrow ? { provider: escrow.provider, key: Boolean(escrow.key) } : null, hook_urls: u ? { stripe: `${u}/stripe`, escrow: `${u}/escrow` } : null };
  }
  const hookUrl = (st) => (st.public_url && st.hook_secret ? `${st.public_url.replace(/\/+$/, '')}/hooks/market/${st.hook_secret}` : null);
  function setSettings(p) {
    if (!isObj(p)) fail('body', 'an object');
    for (const k of Object.keys(p)) if (!SETTINGS.includes(k)) fail('body', `${k}: not a payment setting (${SETTINGS.join(', ')})`);
    const ok = (k, test, why) => { if (p[k] !== undefined && p[k] !== null && !test(p[k])) fail('body', `${k}: ${why}`); };
    ok('xmr_rate', (x) => typeof x === 'string' && /^[1-9][0-9]{0,12}$/.test(x), 'the price of 1 XMR in the catalog\'s currency, in cents ("15000" for 150.00)');
    ok('stripe_whsec', (x) => typeof x === 'string' && /^whsec_[A-Za-z0-9]{8,200}$/.test(x), 'a Stripe webhook signing secret, whsec_…');
    ok('public_url', (x) => typeof x === 'string' && /^https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?(\/[\w./-]{0,200})?$/.test(x), 'https://… (your tunnel or reverse proxy to this computer)');
    ok('escrow', (x) => isObj(x) && Object.hasOwn(ESCROW_CURRENCIES, x.provider) && (x.key === undefined || (typeof x.key === 'string' && x.key.length <= 400)), `{ provider: ${Object.keys(ESCROW_CURRENCIES).join(' | ')}, key? }`);
    ok('deadline_days', (x) => Number.isSafeInteger(x) && x >= 1 && x <= 365, '1 to 365');
    ok('net_days', (x) => Number.isSafeInteger(x) && x >= A.DAYS_MIN && x <= A.DAYS_MAX, `${A.DAYS_MIN} to ${A.DAYS_MAX}`);
    ok('peppol', (x) => typeof x === 'string' && I.PEPPOL.test(x), '"<EAS scheme>:<id>", e.g. 0088:4000001000005');
    for (const k of ['ahead', 'auto', 'dry_run', 'xmr_rate_fetch']) ok(k, (x) => typeof x === 'boolean', 'true or false');
    if (p.xmr_rate_fetch === true && !RATE_EXCHANGE.currencies.includes(setup()?.currency)) fail('body', `xmr_rate_fetch: ${RATE_EXCHANGE.name} lists Monero against ${RATE_EXCHANGE.currencies.join(' and ')} only; type the rate for ${setup()?.currency ?? 'your currency'}`);
    // On the invoice (EN 16931 BT-35 to BT-38, BT-40, BG-6): the seller's postal address (its country, 2 letters, over the
    // setup's on the invoice) and contact.
    ok('address', (x) => PARTS(x, ['street', 'city', 'zip', 'country']) && (x.country === undefined || COUNTRY.test(x.country)), '{ street?, city?, zip?, country? (2 capital letters) }');
    ok('contact', (x) => PARTS(x, ['name', 'phone', 'email']), '{ name?, phone?, email? }');
    locked((s) => {
      for (const [k, v] of Object.entries(p)) if (v === null) delete s.settings[k]; else s.settings[k] = v;
      // A rate typed by hand: the seller's, read now (the quote names it); removed, its marks go too.
      if (p.xmr_rate !== undefined) { if (p.xmr_rate === null) { delete s.settings.xmr_rate_at; delete s.settings.xmr_rate_source; } else { s.settings.xmr_rate_at = now(); s.settings.xmr_rate_source = 'seller'; } }
      if (p.xmr_rate_fetch === true) s.polled.rate = 0;
      s.settings.hook_secret ??= hex(randomBytes(16));
    });
    return settings();
  }

  // ---- accounting webhooks (UI-API.md POST /api/market/webhooks): POST JSON, signed like Stripe's (t, v1 = HMAC-SHA256)
  const webhooks = () => read().hooks.map(({ secret: _s, ...h }) => h);
  function addWebhook({ url, events }) {
    let u;
    try { u = new URL(url); } catch { fail('body', 'url: https://…, or http:// on this computer'); }
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))) fail('body', 'url: https://…, or http:// on this computer (127.0.0.1, localhost)');
    if (!Array.isArray(events) || events.length === 0 || !events.every((e) => EVENTS.includes(e))) fail('body', `events: some of ${EVENTS.join(', ')}`);
    const h = { id: hex(randomBytes(8)), url: u.href, events: [...new Set(events)], secret: hex(randomBytes(24)), at: now() };
    locked((s) => { if (s.hooks.length >= 10) fail('market_webhooks', 'at most 10 webhooks'); s.hooks.push(h); });
    return h;   // the secret: in this answer, then never shown
  }
  const removeWebhook = (id) => locked((s) => { const n = s.hooks.length; s.hooks = s.hooks.filter((h) => h.id !== id); s.owed = s.owed.filter((o) => o.hook !== id); if (s.hooks.length === n) fail('market_webhook_unknown', `no webhook ${id}`); return { removed: id }; });
  /** One event for every webhook that asked for it: queued, then sent (tick sends again what failed, HOOK_TRIES in all). */
  function notify(s, type, data) {
    for (const h of s.hooks) if (h.events.includes(type)) s.owed.push({ hook: h.id, body: { id: hex(randomBytes(8)), type, at: now(), data }, tries: 0, next: 0 });
  }
  async function deliverHooks() {
    if (!fetchFn) return;
    const s = read(), due = s.owed.filter((o) => o.next <= now());
    if (!due.length) return;
    const results = [];
    for (const o of due) {
      const h = s.hooks.find((x) => x.id === o.hook);
      if (!h) { results.push([o.body.id, true]); continue; }
      const raw = JSON.stringify(o.body), t = now();
      let good = false;
      try {
        const r = await fetchFn(h.url, { method: 'POST', headers: { 'content-type': 'application/json', 'sigelo-signature': `t=${t},v1=${hex(hmac(sha256, utf8ToBytes(h.secret), utf8ToBytes(`${t}.${raw}`)))}` }, body: raw, signal: AbortSignal.timeout?.(10000) });
        good = r.ok;
      } catch {}
      results.push([o.body.id, good]);
    }
    locked((x) => {
      for (const [id, good] of results) {
        const o = x.owed.find((y) => y.body.id === id);
        if (!o) continue;
        if (good || ++o.tries >= HOOK_TRIES) x.owed = x.owed.filter((y) => y !== o); else o.next = now() + 60 * 2 ** o.tries;
      }
    });
  }
  // A step's events: the history line for this side, the accounting webhook, the page's change.
  const changed = (d) => emit({ type: 'deal', id: d.id, state: d.state });

  // ---- the buyer: a draft, then the order sent
  async function order({ to, lines, settle = 'prepay', listing = null, buyer = null, draft = true, ahead = true }) {
    if (typeof to !== 'string' || !nameOf(to)) fail('market_order', 'to: a contact (the seller), paired first by a contact request');
    if (!A.KINDS.includes(settle)) fail('market_settle', `settle: one of ${A.KINDS.join(', ')}`);
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > I.LINES_MAX) fail('market_order', `lines: 1 to ${I.LINES_MAX}`);
    const ls = lines.map((l) => {
      if (!isObj(l) || typeof l.entry !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(l.entry) || !Number.isSafeInteger(l.qty) || l.qty < 1 || l.qty > I.QTY_MAX) fail('market_order', `a line: { entry, qty 1 to ${I.QTY_MAX} }`);
      // What the buyer saw (its fetched catalog): shown on the draft; the seller's invoice is what counts.
      return { entry: l.entry, qty: l.qty, title: oneLine(l.title ?? l.entry, 200), ...(typeof l.gross === 'string' && /^[0-9]{1,14}$/.test(l.gross) && { gross: l.gross, total: String(BigInt(l.gross) * BigInt(l.qty)) }), ...(l.vat_rate !== undefined && { vat_rate: l.vat_rate }) };
    });
    const b = buyer ?? {};
    if (!isObj(b) || (b.name !== undefined && (typeof b.name !== 'string' || b.name.length > 120)) || (b.address !== undefined && !(typeof b.address === 'string' && b.address.length <= 300) && !PARTS(b.address, ['street', 'city', 'zip'])) || (b.country !== undefined && !COUNTRY.test(b.country)) || (b.vat_id !== undefined && !vatOk(b.vat_id)) || (b.peppol !== undefined && (typeof b.peppol !== 'string' || !I.PEPPOL.test(b.peppol)))) fail('market_order', 'buyer: { name?, address?: { street?, zip?, city? } or a line, country? (2 letters), vat_id? (an EU number passes its check digit), peppol? } (peppol: "<EAS scheme>:<id>", e.g. 0088:4000001000005)');
    const id = hex(randomBytes(8)), t = now();
    const total = ls.every((l) => l.total !== undefined) ? String(ls.reduce((a, l) => a + BigInt(l.total), 0n)) : null;
    const d = { id, role: 'buyer', peer: to, listing: typeof listing === 'string' ? listing.slice(0, 64) : null, lines: ls, settle, ahead: ahead !== false, currency: typeof lines[0].currency === 'string' ? lines[0].currency : null, total_gross: total,
      buyer: { ...(b.name && { name: oneLine(b.name, 120) }), ...(b.address && { address: typeof b.address === 'string' ? oneLine(b.address, 300) : b.address }), ...(b.country && { country: b.country }), ...(b.vat_id && { vat_id: vatOk(b.vat_id) }), ...(b.peppol && { peppol: b.peppol }) },
      state: 'draft_order', history: [{ state: 'draft_order', at: t }], at: t, agreement: null, ag: null, invoice: null, deadline: null, paid: null, claim: null, shipped: null, release: null, delivered: null, fact: null, escrow: null };
    locked((s) => { bump(s, d); s.deals[id] = d; });
    line(to, 'out', 'order', id, `Order: ${ls.map((l) => `${l.qty} × ${l.title}`).join(', ')}${total ? ` · ${money(total, d.currency ?? '')}` : ''}`);
    changed(d);
    return draft ? view(id) : confirm(id);
  }
  async function confirm(id) {
    const d = locked((s) => {
      const x = dealOf(s, id);
      if (x.role !== 'buyer' || x.state !== 'draft_order') fail('market_state', 'only a draft order of yours is confirmed, once');
      x.state = 'ordered'; x.history.push({ state: 'ordered', at: now() });
      return bump(s, x);
    });
    await send(d.peer, { typ: 'order', id: d.id, lines: d.lines.map((l) => ({ entry: l.entry, qty: l.qty })), settle: d.settle, listing: d.listing, buyer: d.buyer, ...(d.ahead === false && { ahead: false }) }, ORDER_LABEL);
    changed(d);
    return view(id);
  }

  // ---- the seller: an order in, priced from the catalog; an agreement where the app delivers, else the invoice
  // add: { of, minutes } the seller's own "Add 15 min" on a paid session (extend below): the same listing, its minutes and price
  // pro rata, the agreement sent to the buyer to sign as any other.
  async function onOrder(m, o, add = null) {
    const s0 = read();
    if (s0.deals[o.id]) return;   // the same order again (a resend): once
    const c = market.catalog()?.catalog, refuse = (why) => send(m.from, { typ: 'status', id: o.id, state: 'refused', why }, ORDER_LABEL);
    if (!/^[0-9a-f]{16}$/.test(String(o.id))) return;
    if (!c) return refuse('No catalog here any more.');
    let lines;
    try { lines = I.priceLines(c, o.lines); } catch (e) { return refuse(e.message.replace(/^[a-z_]+: /, '')); }
    if (!A.KINDS.includes(o.settle)) return refuse('Unknown way to pay.');
    const entries = lines.map((l) => c.entries.find((e) => e.id === l.entry));
    if (!entries.every((e) => (e.settle ?? ['prepay']).includes(o.settle))) return refuse('This listing is not sold that way: pick another way to pay.');
    if (o.settle === 'invoice_net' && s0.overdue[m.from]) return refuse('Pay first here: an earlier invoice is overdue.');
    if (isObj(o.buyer) && o.buyer.vat_id !== undefined && !vatOk(o.buyer.vat_id)) return refuse('The VAT number does not check: correct it, or leave it out.');
    // A video session (catalog.mjs format session) or a live stream (format stream): an agreement whose deliverable names its
    // minutes, window and refund rule (a stream's, its most viewers too).
    const digital = entries.find((e) => e.digital), session = entries.find((e) => e.format === 'session' || e.format === 'stream'), service = entries.find((e) => SERVICE_UNITS.has(e.unit));
    const withAg = Boolean(digital || session || service || o.settle === 'escrow');
    if (withAg && lines.length > 1) return refuse('Order a file or a service on its own: one line.');
    if ((session || entries[0].format === 'video') && lines[0].qty !== 1) return refuse('One video session or video file an order.');
    // A live stream: its most viewers (2 to 6) paid or held (unpaid, younger than SEAT_HOLD_S); the next one is refused,
    // "Full". One open unpaid order a buyer: a second is refused while the first is neither paid nor ended.
    if (session?.format === 'stream' && !add) {
      const t0 = now(), of = Object.values(s0.deals).filter((x) => x.role === 'seller' && x.lines?.[0]?.entry === session.id);
      if (of.some((x) => x.peer === m.from && ['held', 'lapsed'].includes(seatOf(x, t0)))) return refuse('You have an unpaid order for this already: pay it or let it expire first.');
      if (of.filter((x) => ['paid', 'held'].includes(seatOf(x, t0))).length >= session.stream.viewers) return refuse('Full');
    }
    if (add) {
      if (session?.format !== 'session' || !Number.isSafeInteger(add.minutes) || add.minutes < 1) return;
      const g = addPrice(lines[0].gross, session.session.minutes, add.minutes);
      lines = [{ ...lines[0], title: `${lines[0].title} · +${add.minutes} min`, gross: g, total: g }];
    }
    if (o.settle === 'escrow') {
      const p = s0.settings.escrow?.provider;
      if (!p || !providers.escrow) return refuse('This seller has no escrow service set up.');
      if (!ESCROW_CURRENCIES[p]?.includes(c.seller.currency)) return refuse(`The escrow service does not take ${c.seller.currency}.`);
    }
    const b = isObj(o.buyer) ? { name: oneLine(o.buyer.name ?? m.name, 120) || 'Buyer', ...(typeof o.buyer.address === 'string' && { address: oneLine(o.buyer.address, 300) }), ...(PARTS(o.buyer.address, ['street', 'city', 'zip']) && { address: o.buyer.address }), ...(typeof o.buyer.country === 'string' && COUNTRY.test(o.buyer.country) && { country: o.buyer.country }), ...(vatOk(o.buyer.vat_id) && { vat_id: vatOk(o.buyer.vat_id) }), ...(typeof o.buyer.peppol === 'string' && I.PEPPOL.test(o.buyer.peppol) && { peppol: o.buyer.peppol }) } : { name: oneLine(m.name, 120) };
    const t = now(), days = s0.settings.deadline_days ?? 14;
    // A video file: each buyer its own sealed copy (a fresh key per order), now or after payment as the buyer picked.
    const video = entries[0].format === 'video' && Boolean(digital);
    const d = { id: o.id, role: 'seller', peer: m.from, listing: typeof o.listing === 'string' ? o.listing.slice(0, 64) : c.ask ?? null, lines, settle: o.settle, currency: c.seller.currency, ...(video && { video: true, ahead: o.ahead !== false }), ...(add && { add_of: add.of }),
      total_gross: String(lines.reduce((a, l) => a + BigInt(l.total), 0n)), buyer: b, state: withAg ? 'draft' : 'ordered', history: [{ state: withAg ? 'draft' : 'ordered', at: t }], at: t,
      agreement: null, ag: null, invoice: null, deadline: A.deadlineOf(t, days), paid: null, claim: null, shipped: null, release: null, delivered: null, fact: null, escrow: null };
    // A total the invoice cannot carry (past 14 digits of cents), or an agreement for nothing: refused, said to the buyer.
    if (!/^(0|[1-9][0-9]{0,13})$/.test(d.total_gross)) return refuse('The total is too large for one invoice: order less.');
    if (withAg && d.total_gross === '0') return refuse('Nothing to pay: a file or a service is agreed for a price.');
    if (withAg) {
      const e = digital ?? session ?? service, who = me();
      let body;
      try {
        body = A.checkBody({ v: A.AGREEMENT_V, listing: d.listing ?? '', entry: e.id, seller: who.original, buyer: m.from, gross: d.total_gross, vat_rate: e.vat_rate ?? 0, currency: d.currency,
        deliverable: digital ? { sha256: e.digital.sha256, size: e.digital.size, ...(e.digital.preview_sha256 && { preview_sha256: e.digital.preview_sha256 }) } : session?.format === 'stream' ? { kind: 'stream', ...session.stream } : session ? { kind: 'session', ...session.session, ...(add && { minutes: add.minutes }) } : { kind: 'result' },
        deadline: d.deadline, settle: { kind: o.settle, ...(o.settle === 'escrow' && { provider: s0.settings.escrow.provider }), ...(o.settle === 'invoice_net' && { days: s0.settings.net_days ?? 14 }) }, iat: t });
      } catch (e) { return refuse(`This listing cannot be agreed as it is (${e.message.replace(/^[a-z_]+: /, '')}): ask the seller.`); }
      const sg = A.signed(who.id, body);
      d.ag = { body, sigs: { seller: sg.sig }, bundles: { seller: sg.bundle } };
      d.agreement = A.hashOf(body);
    }
    locked((s) => { bump(s, d); s.deals[d.id] = d; });
    line(m.from, add ? 'out' : 'in', 'order', d.id, `${add ? 'Added' : 'Order'}: ${lines.map((l) => `${l.qty} × ${l.title}`).join(', ')} · ${money(d.total_gross, d.currency)}`);
    changed(d);
    if (withAg) {
      await send(d.peer, { id: d.id, ...d.ag }, AGREEMENT_LABEL);
      line(d.peer, 'out', 'agreement', d.id, `Agreement: ${d.lines[0].title} · ${money(d.total_gross, d.currency)}, signed by you`);
      return;
    }
    if (s0.settings.auto === false) return;
    if (o.settle === 'prepay' || o.settle === 'on_delivery') await issue(d.id);
  }

  // ---- the seller's invoice: from the deal's lines; pay methods from the setup
  // dry: no Monero subaddress minted (a dry run sends nothing and spends no index).
  // less: XMR (atomic) paid already to an expired quote (the difference asked): the Monero leg alone, that much less.
  async function payMethods(d, inv, dry = false, less = null) {
    const su = setup() ?? {}, st = read().settings, pay = [];
    let monero = null, rate;
    if (less !== null && !(su.monero === 'keeper' && providers.monero && st.xmr_rate && !dry)) fail('market_pay', 'the difference is asked in Monero: the keeper and a rate first (PUT /api/market/pay xmr_rate)');
    if (d.settle === 'escrow') pay.push({ method: 'escrow', provider: d.escrow.provider, tx: d.escrow.tx, url: d.escrow.url });
    else if (d.settle === 'on_delivery') pay.push({ method: 'cod' });
    else {
      if (su.monero === 'keeper' && providers.monero && st.xmr_rate && !dry) {
        // Ceiling: the seller is never paid less than the gross at its own rate.
        const full = (BigInt(d.total_gross) * 10n ** 12n + BigInt(st.xmr_rate) - 1n) / BigInt(st.xmr_rate);
        if (less !== null && full <= BigInt(less)) fail('market_state', 'what was paid covers the price at the rate now: Mark paid');
        const amount = String(less === null ? full : full - BigInt(less));
        // The quote: the §6.3 invoice holds QUOTE_S, the rate beside it (cents, typed or read, when); then a new price.
        monero = await providers.monero.invoice({ amount, memo: `${inv.id} ${inv.nonce}`, ttl: QUOTE_S });
        pay.push({ method: 'monero', addr: monero.addr, amount });
        rate = { cents: st.xmr_rate, source: st.xmr_rate_source ?? 'seller', at: st.xmr_rate_at ?? now(), exp: now() + QUOTE_S };
      }
      if (less !== null) return { pay, invoice: monero?.invoice ?? null, rate };
      if (su.stripe_link) pay.push({ method: 'stripe', url: `${su.stripe_link}${su.stripe_link.includes('?') ? '&' : '?'}client_reference_id=${inv.nonce}` });
      if (su.coin) pay.push({ method: 'coin', chain: su.coin.chain, addr: su.coin.addr });
      if (su.bank) pay.push({ method: 'transfer', iban: su.bank.iban.replace(/\s/g, ''), ...(su.bank.bic && { bic: su.bank.bic }) });
    }
    if (!pay.length) fail('market_pay', 'no way to be paid is set up: market setup --stripe-link, --coin, --iban, or Monero through the keeper with a rate (PUT /api/market/pay xmr_rate)');
    return { pay, invoice: monero?.invoice ?? null, rate };
  }
  // vat: the seller's word on a buyer's VAT number that would remove the VAT (reverse charge): 'reverse' (checked in VIES,
  // accepted) or 'charge' (invoiced with VAT); kept on the order. difference: after a payment to an expired quote, a new
  // invoice whose Monero leg asks the rest at the rate now (the paid one replaced; both payments together pay the order).
  async function issue(id, { dryRun = false, block = null, qty = null, again = false, vat = null, difference = false } = {}) {
    if (vat !== null && vat !== 'reverse' && vat !== 'charge') fail('body', 'vat: "reverse" (the number checked in VIES, accepted) or "charge" (invoice with VAT)');
    if (vat !== null && !dryRun) locked((s) => { const y = dealOf(s, id); if (y.role !== 'seller' || !y.vat_hold) fail('market_state', 'no VAT number waits for your word on this order'); y.vat_decision = { reverse: vat === 'reverse', id: y.vat_hold.id, at: now(), by: 'seller' }; delete y.vat_hold; bump(s, y); });
    let s0 = read(), less = null;
    if (difference) {
      const d1 = dealOf(s0, id), r1 = d1.invoice ? s0.invoices[d1.invoice] : null;
      if (d1.role !== 'seller' || !r1?.xmr?.late || r1.status !== 'issued') fail('market_state', 'the difference is asked of a payment to an expired price');
      // Only what the wallet counts (10 confirmations, out of the pool, unlocked): a payment still in the pool or locked may vanish.
      if (!/^[1-9][0-9]{0,19}$/.test(String(r1.xmr.counted ?? '')) || r1.xmr.counted !== r1.xmr.received) fail('market_state', `the late payment counts once it has its ${XMR_CONFIRMATIONS} confirmations and is unlocked: ask the difference then`);
      less = r1.xmr.counted;
      again = true;
    }
    const d0 = dealOf(s0, id);
    // A block (issueBlock): the same order, its one line for qty hours at the agreement's unit price.
    const d = block === null ? d0 : { ...d0, lines: [{ ...d0.lines[0], qty, total: String(BigInt(d0.lines[0].gross) * BigInt(qty)) }] };
    if (block !== null) d.total_gross = d.lines[0].total;
    if (d.role !== 'seller') fail('market_state', 'only the seller invoices');
    const c = market.catalog()?.catalog, su = setup();
    if (!c || !su) fail('market_setup', 'set up the market first');
    const k = d.settle, withAg = d.agreement !== null;
    const allowed = withAg ? { prepay: 'signed', on_delivery: 'signed', escrow: 'signed', invoice_net: 'delivered' }[k] : { prepay: 'ordered', on_delivery: 'ordered', invoice_net: 'delivered' }[k];
    // again: a new price for an unpaid invoice whose quote ran out (requote); the order stays invoiced.
    if (d.invoice && !dryRun && block === null && !again) fail('market_state', `invoiced already (${s0.invoices[d.invoice]?.invoice.id})`);
    if (d.state !== allowed && !dryRun && block === null && !again) fail('market_state', `${d.state}: an invoice goes at ${allowed}`);
    const t = now(), nonce = I.newNonce();
    const due = k === 'invoice_net' ? t + (d.ag?.body.settle.days ?? s0.settings.net_days ?? 14) * DAY : k === 'on_delivery' ? null : Math.min(d.deadline, t + 7 * DAY);
    // Reverse charge (vatid.mjs): the seller in the EU with a VAT number, the buyer's valid and of another EU country, and
    // the seller's acceptance (a well-formed number proves nothing about who holds it: the seller checks it in VIES): each
    // line at its price less the VAT inside it, rate 0, the invoice marked so. Without that word yet, held (vat_hold, the
    // order's card asks it); a dry run shows it without VAT. Otherwise the gross price (one everywhere).
    const rc0 = reverseCharge({ seller: su.country, sellerVat: su.vat_id, buyerVat: d.buyer?.vat_id }), dec = d0.vat_decision ?? null;
    if (rc0 && !dec && !dryRun) {
      const v = vatIdOf(d.buyer.vat_id), hold = { id: v.id, country: v.country, ...(v.format_only && { format_only: true }), at: now() };
      const x = locked((s) => { const y = s.deals[id]; if (y.vat_hold?.id === hold.id) return null; y.vat_hold = hold; return bump(s, y); });
      if (x) { line(x.peer, 'out', 'invoice', id, `Business buyer: ${hold.id}${hold.format_only ? ' (format only, not checked)' : ''}, check it in VIES and accept, or invoice with VAT`); changed(x); }
      return { held: 'vat', vat_hold: read().deals[id].vat_hold };
    }
    const rc = rc0 && (dryRun ? dec?.reverse !== false : dec.reverse === true);
    const rcLines = rc ? d.lines.map((l) => { const r = BigInt(I.tenths(l.vat_rate)), unit = (2n * BigInt(l.gross) * 1000n + 1000n + r) / (2n * (1000n + r)); return { ...l, gross: String(unit), vat_rate: 0, total: String(unit * BigInt(l.qty)) }; }) : d.lines;
    const dp = rc ? { ...d, lines: rcLines, total_gross: String(rcLines.reduce((a, l) => a + BigInt(l.total), 0n)) } : d;
    const zero = dp.lines.every((l) => I.tenths(l.vat_rate) === 0);
    // The number: reserved under the lock before anything is awaited (two issues at once never share one); given back when
    // no way to be paid comes and nothing took a later one.
    const seqNo = dryRun ? read().inv_seq + 1 : locked((s) => { s.inv_seq += 1; return s.inv_seq; }), number = invNo(seqNo);
    const draft = { id: number, nonce, due };
    let pm;
    try { pm = await payMethods(dp, draft, dryRun, less); } catch (e) { if (!dryRun) locked((s) => { if (s.inv_seq === seqNo) s.inv_seq -= 1; }); throw e; }
    const { pay, invoice, rate } = pm;
    // The note: reverse charge (and the seller's acceptance of the number, on the invoice itself), no VAT, or the difference.
    const rcNote = rc ? `Reverse charge: VAT to be accounted for by the buyer. Buyer's VAT number ${d.buyer.vat_id} accepted by the seller${vatIdOf(d.buyer.vat_id).format_only ? ' (format only, not checked here)' : ''}` : null;
    const r1 = less !== null ? s0.invoices[d0.invoice] : null, diffNote = r1 ? `${r1.invoice.id} was paid ${xmrText(less)} XMR after its price expired; this invoice asks the rest in Monero` : null;
    const note = [rcNote ?? (zero ? 'No VAT charged' : null), diffNote].filter(Boolean).join('. ') || undefined;
    const inv = I.buildInvoice({ id: number, order: d.id, nonce, iat: t, currency: d.currency, lines: dp.lines.map(({ entry, title, cat, unit, qty, gross, vat_rate, total }) => ({ entry, title, cat, unit, qty, gross, vat_rate, total })),
      seller: { name: su.name, country: su.country, currency: su.currency, ...(su.vat_id && { vat_id: su.vat_id }), ...(s0.settings.address && { address: s0.settings.address }), ...(s0.settings.contact && { contact: s0.settings.contact }) }, buyer: d.buyer, pay, due,
      terms: I.termsOf(k, d.ag?.body.settle.days ?? s0.settings.net_days ?? 14), agreement: d.agreement, invoice, rate, ...(note && { note }) });
    if (dryRun) return { dry_run: true, invoice: inv };
    const rec = locked((s) => {
      const x = dealOf(s, id);
      const r = bump(s, { key: nonce, role: 'seller', peer: x.peer, order: x.id, invoice: inv, status: 'issued', paid: null, at: t, ...(block !== null && { block }), ...(rc && { vat: x.vat_decision }), ...(less !== null && { less, of: x.invoice }) });
      s.invoices[nonce] = r;
      // The earlier quote: replaced (a payment to it within its quote still counts: the poll keeps the last REQUOTE_WATCH).
      if (again && x.invoice && s.invoices[x.invoice]) { s.invoices[x.invoice].status = 'replaced'; s.invoices[x.invoice].replaced_by = nonce; bump(s, s.invoices[x.invoice]); }
      x.invoice = nonce;
      if (A.canStep(x.settle, x.agreement !== null, x.state, 'invoiced')) A.step(x, 'invoiced', t);
      bump(s, x);
      notify(s, 'invoice.issued', inv);
      return r;
    });
    await send(d.peer, inv, INVOICE_LABEL);
    line(d.peer, 'out', 'invoice', d.id, `Invoice ${inv.id}: ${money(inv.total_gross, inv.currency)}`);
    changed(d);
    void deliverHooks();
    return rec;
  }

  // ---- a refund (design/video-sale.md §3): sigelo holds no money, so a refund is a new payment: the buyer's app sends a
  // signed-for invoice (sigelo-invoice/0 with the buyer as the payee, one line "Refund: <title>"), the seller pays it and
  // marks it (Mark refunded). Up to what was paid; a session's default its unused minutes, pro rata. A Monero leg asks the
  // same share of the XMR paid; the network fee of a refund is the seller's. Nothing changes the order's state.
  const paidNow = (d) => { const c = A.chainOf(d.settle, d.agreement !== null), i = c.indexOf(d.state), k = c.indexOf(d.settle === 'escrow' ? 'funded' : 'paid'); return Boolean(d.paid) || (i >= 0 && k >= 0 && i >= k); };
  // The refunds of an order, oldest first (each { invoice, status: asked | refunded, at, pay?, used_s?, seller_used_s?, … });
  // an older file's one refund too. Asked and refunded together never pass what was paid.
  const refundsOf = (d) => (Array.isArray(d?.refunds) ? d.refunds : d?.refund ? [d.refund] : []);
  const refundedSum = (d) => refundsOf(d).filter((x) => x.status !== 'declined' && x.status !== 'withdrawn').reduce((a, x) => a + BigInt(x.invoice.total_gross), 0n);
  const withRefund = (y, x) => { y.refunds = [...refundsOf(y), x]; delete y.refund; };
  const lastRefundTo = (y, patch) => { const rs = refundsOf(y).map((x) => ({ ...x })); Object.assign(rs.at(-1), patch); y.refunds = rs; delete y.refund; };
  // A Monero leg of a refund: the refund's share of all the XMR the order was paid with (a difference invoice's leg and the
  // late payment before it, r.less here, its note's figure at the buyer), at the rate it was paid at, rounded up; none when
  // the order was not paid in Monero.
  const xmrShare = (d, r0, cents) => {
    const inv0 = r0.invoice, mo0 = inv0.pay.find((p) => p.method === 'monero');
    if (!mo0 || d.paid?.method !== 'monero') return null;
    const all = BigInt(mo0.amount) + lessOf(r0);
    return String((all * BigInt(cents) + BigInt(inv0.total_gross) - 1n) / BigInt(inv0.total_gross));
  };
  async function refund(id, { amount, used_s: usedS, pay } = {}) {
    const s0 = read(), d = dealOf(s0, id), r = d.invoice ? s0.invoices[d.invoice] : null;
    if (d.role !== 'buyer' || !r || !paidNow(d)) fail('market_state', 'a refund is asked by the buyer of a paid order');
    if (refundsOf(d).some((x) => x.status === 'asked')) fail('market_state', 'a refund is open already');
    if (usedS !== undefined && (!Number.isSafeInteger(usedS) || usedS < 0)) fail('body', 'used_s: the seconds held, a whole number');
    const inv0 = r.invoice, total = BigInt(inv0.total_gross), dv = d.ag?.body.deliverable, left = total - refundedSum(d), sess = dv?.kind === 'session' || dv?.kind === 'stream';
    if (left <= 0n) fail('market_state', `refunded in full already (${inv0.total_gross})`);
    const unused = sess ? unusedRefund(inv0.total_gross, dv.minutes, usedS ?? 0) : null;
    const cents = amount !== undefined ? String(amount) : String(unused !== null && BigInt(unused) < left ? BigInt(unused) : left);
    if (!/^[1-9][0-9]{0,13}$/.test(cents) || BigInt(cents) > left) fail('body', `amount: cents, 1 to ${left} (what was paid${left < total ? ', less the refunds before' : ''})`);
    if (!Array.isArray(pay) || pay.length === 0 || pay.length > 2) fail('body', 'pay: where the seller pays it: [{ method: "monero", addr }] and/or [{ method: "transfer", iban, bic? }]');
    const xmr = xmrShare(d, r, cents);
    const legs = pay.map((p) => {
      if (isObj(p) && p.method === 'monero' && typeof p.addr === 'string') {
        if (xmr === null) fail('body', 'pay: Monero only when the order was paid in Monero');
        return { method: 'monero', addr: p.addr, amount: xmr };
      }
      if (isObj(p) && p.method === 'transfer' && typeof p.iban === 'string') return { method: 'transfer', iban: p.iban.replace(/\s/g, '').toUpperCase(), ...(typeof p.bic === 'string' && p.bic && { bic: p.bic.toUpperCase() }) };
      return fail('body', 'pay: { method: "monero", addr } or { method: "transfer", iban, bic? }');
    });
    const l0 = inv0.lines[0], t = now();
    // Built under the lock: its number the next of the sequence, never one another issue took meanwhile.
    const build = (no) => I.buildInvoice({ id: invNo(no), order: d.id, iat: t, currency: inv0.currency,
      // A request, not a tax invoice (no VAT split out: a private buyer charges none): the seller's credit note is the document.
      lines: [{ entry: l0.entry, title: oneLine(`Refund: ${l0.title}`, 200), cat: l0.cat, unit: l0.unit, qty: 1, gross: cents, vat_rate: 0, total: cents }],
      seller: { name: oneLine(d.buyer?.name || inv0.buyer?.name || 'Buyer', 120), country: d.buyer?.country ?? inv0.buyer?.country ?? inv0.seller.country, ...(d.buyer?.vat_id && { vat_id: d.buyer.vat_id }) },
      buyer: { name: inv0.seller.name, ...(inv0.seller.vat_id && { vat_id: inv0.seller.vat_id }), country: inv0.seller.country }, pay: legs, due: t + 14 * DAY,
      terms: 'Refund request, payable on receipt', note: `Refund request for ${inv0.id}, not a tax invoice: the seller's credit note is${sess && (amount === undefined || usedS !== undefined) ? `: ${Math.max(0, dv.minutes * 60 - (usedS ?? 0))} s unused of ${dv.minutes * 60} s` : ''}` });
    // used_s: the buyer's count of a session's seconds, sent beside the invoice (the seller's card shows its own beside it).
    let inv;
    const x = locked((s) => { s.inv_seq += 1; inv = build(s.inv_seq); const y = s.deals[id]; withRefund(y, { invoice: inv, status: 'asked', at: t, ...(sess && usedS !== undefined && { used_s: usedS }) }); return bump(s, y); });
    await send(x.peer, { typ: 'refund', id, invoice: inv, ...(sess && usedS !== undefined && { used_s: usedS }) }, ORDER_LABEL);
    line(x.peer, 'out', 'refund', id, `Refund asked: ${money(cents, inv.currency)}`);
    changed(x);
    return view(id);
  }
  // The seller's side: the buyer's invoice checked against the order (its total with the refunds before at most what was
  // paid); its Monero leg recomputed here (xmrShare: the buyer's figure is never taken), dropped when the order was not
  // paid in Monero; a session's two counts kept (the buyer's used_s, this side's from the session engine, usedOf).
  async function onRefund(m, o) {
    const s0 = read(), d = s0.deals[o.id], r = d?.invoice ? s0.invoices[d.invoice] : null;
    if (!d || d.role !== 'seller' || d.peer !== m.from || !r || !paidNow(d) || refundsOf(d).some((x) => x.status === 'asked')) return;
    try { I.checkInvoice(o.invoice); } catch (e) { emit({ type: 'market_dropped', check: 'market_invoice', detail: e.message }); return; }
    if (o.invoice.order !== d.id || o.invoice.currency !== r.invoice.currency || BigInt(o.invoice.total_gross) + refundedSum(d) > BigInt(r.invoice.total_gross)) return;
    const xmr = xmrShare(d, r, o.invoice.total_gross);
    const pay = o.invoice.pay.flatMap((p) => (p.method !== 'monero' ? [p] : xmr === null ? [] : [{ ...p, amount: xmr }]));
    const dv = d.ag?.body.deliverable, sess = dv?.kind === 'session' || dv?.kind === 'stream';
    let mine = null;
    if (sess && usedOf) { try { const u = usedOf(d.id); mine = Number.isSafeInteger(u) ? u : null; } catch {} }
    const x = locked((s) => { const y = s.deals[o.id]; withRefund(y, { invoice: o.invoice, pay, status: 'asked', at: now(), ...(sess && Number.isSafeInteger(o.used_s) && o.used_s >= 0 && { used_s: o.used_s }), ...(mine !== null && { seller_used_s: mine }) }); return bump(s, y); });
    line(m.from, 'in', 'refund', o.id, `Refund asked: ${money(o.invoice.total_gross, o.invoice.currency)}`);
    changed(x);
  }
  async function refunded(id, { method, ref } = {}) {
    const d0 = dealOf(read(), id);
    if (d0.role !== 'seller' || refundsOf(d0).at(-1)?.status !== 'asked') fail('market_state', 'only an asked refund of yours is marked refunded');
    if (typeof method !== 'string' || !/^[a-z_]{2,20}$/.test(method) || typeof ref !== 'string' || ref.trim() === '' || ref.length > 200) fail('body', '{ method, ref }: how it was paid and its reference');
    // The credit note against the order's paid invoice (invoice.mjs buildCreditNote): its own sequence, kept with the
    // refund, sent to the buyer, and the accounting webhook's credit_note.issued.
    const x = locked((s) => {
      const y = s.deals[id], r = s.invoices[y.invoice], last = refundsOf(y).at(-1);
      s.cn_seq = (s.cn_seq ?? 0) + 1;
      const cn = I.buildCreditNote({ id: `CN-${String(s.cn_seq).padStart(6, '0')}`, of: r.invoice, cents: last.invoice.total_gross, iat: now(), refund: { method, ref: ref.trim() } });
      lastRefundTo(y, { status: 'refunded', method, ref: ref.trim(), refunded_at: now(), credit_note: cn });
      notify(s, 'credit_note.issued', cn);
      return bump(s, y);
    });
    const cn = refundsOf(x).at(-1).credit_note;
    await send(x.peer, { typ: 'status', id, state: 'refunded', method, ref: ref.trim(), credit_note: cn }, ORDER_LABEL);
    line(x.peer, 'out', 'refund', id, `Refunded · ${method} ${oneLine(ref, 60)} · credit note ${cn.id}`);
    changed(x);
    void deliverHooks();
    return view(id);
  }
  /** The seller declines a refund asked (a short reason, sent): the request closed at both sides, nothing paid. */
  async function declineRefund(id, { why } = {}) {
    const d0 = dealOf(read(), id);
    if (d0.role !== 'seller' || refundsOf(d0).at(-1)?.status !== 'asked') fail('market_state', 'only an asked refund of yours is declined');
    if (typeof why !== 'string' || why.trim() === '' || why.length > 200) fail('body', 'why: the reason, 1 to 200 characters');
    const x = locked((s) => { const y = s.deals[id]; lastRefundTo(y, { status: 'declined', why: oneLine(why.trim(), 200), declined_at: now() }); return bump(s, y); });
    await send(x.peer, { typ: 'status', id, state: 'refund_declined', why: oneLine(why.trim(), 200) }, ORDER_LABEL);
    line(x.peer, 'out', 'refund', id, `Refund declined: ${oneLine(why, 120)}`);
    changed(x);
    return view(id);
  }

  /** The buyer withdraws a refund it asked, while the seller has not answered: closed at both sides, nothing paid. */
  async function withdrawRefund(id) {
    const d0 = dealOf(read(), id), last = refundsOf(d0).at(-1);
    if (d0.role !== 'buyer' || last?.status !== 'asked') fail('market_state', 'only a refund you asked, not answered yet, is withdrawn');
    const x = locked((s) => { const y = s.deals[id]; lastRefundTo(y, { status: 'withdrawn', withdrawn_at: now() }); return bump(s, y); });
    await send(x.peer, { typ: 'refund_withdrawn', id, invoice: last.invoice.nonce }, ORDER_LABEL);
    line(x.peer, 'out', 'refund', id, `Refund withdrawn: ${money(last.invoice.total_gross, last.invoice.currency)}`);
    changed(x);
    return view(id);
  }
  async function onRefundWithdrawn(m, o) {
    const d = read().deals[o.id], last = refundsOf(d).at(-1);
    if (!d || d.role !== 'seller' || d.peer !== m.from || last?.status !== 'asked' || last.invoice.nonce !== o.invoice) return;
    const x = locked((s) => { const y = s.deals[o.id]; lastRefundTo(y, { status: 'withdrawn', withdrawn_at: now() }); return bump(s, y); });
    line(m.from, 'in', 'refund', o.id, `Refund withdrawn: ${money(last.invoice.total_gross, last.invoice.currency)}`);
    changed(x);
  }

  // ---- a listing's card in a chat (design/video-sale.md slice 4): the seller sends one entry as its catalog serves it (never
  // an Only me one), the buyer keeps the newest per (seller, entry) and its chat shows Book, Buy or Order on it.
  async function offer(to, entryId) {
    if (typeof to !== 'string' || !nameOf(to)) fail('market_order', 'to: a contact');
    const cat = market.catalog()?.catalog, e = cat?.entries?.find((x) => x.id === entryId);
    if (!e) fail('market_entry_unknown', `no entry ${entryId}`);
    if (e.kind !== 'offer' || C.visOf(e, cat) === 'private') fail('market_entry', 'a card is for an offer others may see (not Only me)');
    const { vis: _v, exclude: _x, ...shown } = e, su = setup() ?? {};
    await send(to, { typ: 'listing', entry: shown, seller: { name: oneLine(su.name ?? cat.seller?.name ?? '', 80), country: su.country ?? cat.seller?.country ?? 'ZZ', currency: cat.seller?.currency ?? su.currency ?? 'EUR' }, ask: cat.ask ?? null }, ORDER_LABEL);
    line(to, 'out', 'listing', e.id, `Listing: ${oneLine(e.title, 120)} · ${money(e.gross, cat.seller?.currency ?? su.currency ?? '')}`);
    return { sent: e.id, to };
  }
  async function onListing(m, o) {
    let e;
    try { e = C.checkEntry(o.entry); } catch (x) { emit({ type: 'market_dropped', check: 'market_listing', detail: x.message }); return; }
    if (e.kind !== 'offer' || !isObj(o.seller) || !/^[A-Z]{3}$/.test(String(o.seller.currency)) || (o.ask !== null && !/^k\/[0-9a-f]{32}$/.test(String(o.ask)))) return;
    const seller = { name: oneLine(o.seller.name, 80), country: /^[A-Z]{2}$/.test(String(o.seller.country)) ? o.seller.country : 'ZZ', currency: o.seller.currency };
    locked((s) => { s.listings ??= {}; s.listings[`${m.from} ${e.id}`] = { did: m.from, entry: e, seller, ask: o.ask ?? null, at: now() }; s.seq += 1; s.listings[`${m.from} ${e.id}`].seq = s.seq; });
    line(m.from, 'in', 'listing', e.id, `Listing: ${oneLine(e.title, 120)} · ${money(e.gross, seller.currency)}`);
    emit({ type: 'deal', id: null, state: 'listing' });
  }
  const listings = ({ peer } = {}) => Object.values(read().listings ?? {}).filter((x) => peer === undefined || x.did === peer).sort((a, b) => b.at - a.at);

  // ---- a new price (design/video-sale.md §3): the buyer asks once the quote's 15 minutes ran out; the seller's engine
  // issues the order's invoice again at its rate now (a new nonce, subaddress and number), the earlier one replaced.
  const quoteOver = (inv) => Boolean(inv?.rate) && now() >= inv.rate.exp;
  // An order paid by any of its invoices gets no new price; nor one past REQUOTE_MAX of them (both sides check).
  const anyPaid = (s, d) => paidNow(d) || Object.values(s.invoices).some((v) => v.order === d.id && v.status === 'paid');
  const requotes = (s, d) => Object.values(s.invoices).filter((v) => v.order === d.id && v.role === d.role && v.status === 'replaced' && v.block === undefined).length;
  async function requote(id) {
    const s0 = read(), d = dealOf(s0, id), r = d.invoice ? s0.invoices[d.invoice] : null;
    if (d.role !== 'buyer' || !r || r.status !== 'issued' || anyPaid(s0, d)) fail('market_state', 'only an unpaid invoice of yours gets a new price');
    if (requotes(s0, d) >= REQUOTE_MAX) fail('market_state', `at most ${REQUOTE_MAX} new prices an order: pay another way, or order again`);
    if (!quoteOver(r.invoice)) fail('market_state', `the price holds until ${new Date(r.invoice.rate?.exp * 1000 || 0).toISOString()}: pay it, or wait`);
    await send(d.peer, { typ: 'requote', id }, ORDER_LABEL);
    line(d.peer, 'out', 'invoice', id, 'New price asked');
    return view(id);
  }
  async function onRequote(m, o) {
    const s0 = read(), d = s0.deals[o.id], r = d?.invoice ? s0.invoices[d.invoice] : null;
    if (!d || d.role !== 'seller' || d.peer !== m.from || !r || r.status !== 'issued' || !quoteOver(r.invoice) || anyPaid(s0, d) || r.xmr || requotes(s0, d) >= REQUOTE_MAX) return;
    if (A.ENDED.has(d.state) || d.state === 'refused') return;
    await issue(d.id, { again: true });
  }

  // ---- paid: the seller marks it (Mark paid, a proof checked, a webhook, a poll); a signed receipt goes to the buyer
  // The same order's other invoices (of the same hour block, or none): when one is paid, the rest are void ("Replaced").
  const siblings = (s, r) => Object.values(s.invoices).filter((v) => v.order === r.order && v.key !== r.key && v.role === r.role && (v.block ?? null) === (r.block ?? null));
  const voidSiblings = (s, r) => { for (const v of siblings(s, r)) if (v.status === 'issued' || v.status === 'replaced') { v.status = 'replaced'; v.replaced_by ??= r.key; bump(s, v); } };
  // Paid after the order expired (a late transfer, a Monero payment the poll counted, Mark paid): the order goes on from where
  // it stood, with a deadline as long as its first, so the goods still come or the buyer's missed fact does.
  function reopen(y, at) {
    if (y.state !== 'expired') return;
    const was = y.history.filter((h) => h.state !== 'expired').at(-1)?.state ?? (y.agreement !== null ? 'signed' : 'ordered');
    const span = Number.isSafeInteger(y.deadline) ? y.deadline - (y.ag?.body.iat ?? y.at ?? at) : 14 * DAY;
    y.state = was; y.history.push({ state: was, at, reopened: 'paid' });
    y.deadline = at + Math.max(DAY, span);
  }
  async function markPaid(key, { method, ref, by, card = null, over = null }) {
    const s0 = read(), r0 = s0.invoices[key];
    if (!r0 || r0.role !== 'seller') fail('market_invoice_unknown', 'no invoice of yours by that id');
    if (r0.status === 'paid') return r0;
    const who = me(), d0 = s0.deals[r0.order];
    // A payment to an invoice of an order another invoice paid already (a replaced quote, a second card payment): kept on it
    // as paid twice, the order unchanged, said once: the seller pays it back.
    const twin = siblings(s0, r0).find((v) => v.status === 'paid');
    if (twin) {
      if (r0.twice) return r0;
      const x = locked((s) => { const r = s.invoices[key]; r.twice = { method, ref, at: now(), by, paid_by: twin.key }; bump(s, r); return s.deals[r.order] ? bump(s, s.deals[r.order]) : null; });
      line(r0.peer, 'out', 'invoice', r0.order, `Paid twice: ${r0.invoice.id} (replaced by ${twin.invoice.id}, paid) · ${method} ${oneLine(ref, 60)} · pay it back`);
      if (x) changed(x);
      return read().invoices[key];
    }
    const rb = A.receiptBody({ did: who.original, order: r0.order, invoice: r0.invoice.id, agreement: d0?.agreement ?? null, method, ref, total_gross: r0.invoice.total_gross, currency: r0.invoice.currency, iat: now() });
    const receipt = A.signed(who.id, rb);
    const d = locked((s) => {
      const r = s.invoices[key], x = s.deals[r.order];
      r.status = 'paid'; r.paid = { method, ref, at: now(), by, ...(card && { card }) }; delete r.replaced_by; bump(s, r);
      // More than the invoice asked (Monero, the transfers summed): kept as over, its value at the quote's rate; the seller pays it back.
      if (over !== null && over !== '0') r.over = { xmr: over, gross: r.invoice.rate ? String((BigInt(over) * BigInt(r.invoice.rate.cents) + 5n * 10n ** 11n) / 10n ** 12n) : null };
      voidSiblings(s, r);
      notify(s, 'invoice.paid', { ...r.invoice, paid: r.paid });
      if (!x) return null;
      if (r.block === undefined) x.invoice = key;
      reopen(x, now());
      x.paid = { method, ref, at: now(), receipt };
      if (A.canStep(x.settle, x.agreement !== null, x.state, 'paid')) A.step(x, 'paid', now());
      if (x.state === 'paid' && (x.settle === 'on_delivery' || x.settle === 'invoice_net')) A.step(x, 'done', now());
      return bump(s, x);
    });
    if (d) {
      await send(d.peer, { typ: 'status', id: d.id, state: 'paid', receipt }, ORDER_LABEL);
      line(d.peer, 'out', 'invoice', d.id, `Paid · ${method}${ref ? ` ${oneLine(ref, 60)}` : ''}`);
      const ov = read().invoices[key]?.over;
      if (ov) line(d.peer, 'out', 'invoice', d.id, `Paid ${xmrText(ov.xmr)} XMR more than asked · pay it back`);
      changed(d);
      // A block's invoice paid (rental.mjs) moves no state: nothing done or released again.
      if (d.state !== d0?.state && d.state === 'done') await notifyDone(d);
      else if (d.state !== d0?.state && d.state === 'paid' && d.agreement && d.ag.body.deliverable.sha256) await release(d.id);
    }
    void deliverHooks();
    return read().invoices[key];
  }
  const paid = (x, { method, ref }) => {
    if (typeof method !== 'string' || !/^[a-z_]{2,20}$/.test(method)) fail('body', 'method: monero, stripe, coin, cod, escrow, transfer or cash');
    if (typeof ref !== 'string' || ref.trim() === '' || ref.length > 200) fail('body', 'ref: the payment\'s reference (a transfer\'s, a carrier\'s remittance, a txid), 1 to 200 characters');
    return markPaid(invoiceKey(read(), x), { method, ref: ref.trim(), by: 'hand' });
  };

  // ---- the buyer's claim: how it paid; a Monero payment is checked at once (tx proof, else the keeper sees it at the poll)
  async function claim(x, { method, ref, proof }) {
    const s0 = read(), key = invoiceKey(s0, x), r = s0.invoices[key];
    if (r.role !== 'buyer') fail('market_state', 'the buyer says it paid; the seller marks it paid');
    if (typeof method !== 'string' || !I.METHODS.includes(method) || typeof ref !== 'string' || ref === '' || ref.length > 200 || (proof !== undefined && (typeof proof !== 'string' || proof.length > 4000))) fail('body', '{ method, ref, proof? }');
    locked((s) => { const d = s.deals[r.order]; if (d) { d.claim = { method, ref, at: now(), invoice: key, ...(proof && { proof }) }; bump(s, d); } bump(s, s.invoices[key]); });
    await send(r.peer, { typ: 'paid', id: r.order, invoice: r.invoice.nonce, method, ref, ...(proof && { proof }) }, ORDER_LABEL);
    line(r.peer, 'out', 'invoice', r.order, `Paid by ${method}: ${oneLine(ref, 80)}`);
    return view(r.order);
  }
  async function onClaim(m, o) {
    const s0 = read(), r = s0.invoices[o.invoice];
    if (!r || r.role !== 'seller' || r.peer !== m.from || r.status === 'paid') return;
    const c = { method: oneLine(o.method, 20), ref: oneLine(o.ref, 200), at: now(), invoice: r.key, ...(typeof o.proof === 'string' && { proof: o.proof.slice(0, 4000) }) };
    // check: what this side could check of it (the seller's card says it): unchecked (a transfer, cash: the seller looks), none
    // (Monero, and no wallet connection here to see it), waiting (the wallet watches the invoice's address), seen (the wallet
    // sees that very transaction), failed { detail } (the proof did not check, or the wallet saw other transactions).
    const p = providers.monero, xm = c.method === 'monero', check = !xm ? 'unchecked' : !(p?.seen || (p?.check && c.proof)) ? 'none' : 'waiting';
    locked((s) => { const d = s.deals[r.order]; if (d) { d.claim = { ...c, check: { state: check, at: now() } }; bump(s, d); } });
    line(m.from, 'in', 'invoice', r.order, `They paid by ${c.method}: ${c.ref}`);
    if (xm && c.proof) await proofCheck(r.key);
  }
  /** The claim's check (onClaim) moved on, when the claim is this invoice's; said on the card. */
  function claimChecked(key, state, detail) {
    const s = read(), r = s.invoices[key], c = r ? s.deals[r.order]?.claim : null;
    if (!c || c.invoice !== key || (c.check?.state === state && c.check?.detail === detail)) return;
    const x = locked((s1) => { const d = s1.deals[r.order]; d.claim = { ...d.claim, check: { state, ...(detail && { detail: oneLine(detail, 200) }), at: now() } }; return bump(s1, d); });
    changed(x);
  }
  /** A Monero claim's tx proof (check_tx_proof): counted as xmrSeen says; the poll asks again until it counts. */
  async function proofCheck(key) {
    const s = read(), r = s.invoices[key], d = r ? s.deals[r.order] : null, c = d?.claim, mo = r?.invoice.pay.find((p) => p.method === 'monero');
    if (!r || !mo || !providers.monero?.check || c?.method !== 'monero' || !c.proof || c.invoice !== key) return;
    try {
      const v = await providers.monero.check({ addr: mo.addr, txid: c.ref, proof: c.proof, message: r.invoice.nonce });
      if (v?.good) await xmrSeen(key, { ...v, txid: c.ref }, c, 'proof');
      else claimChecked(key, 'failed', 'the proof does not check for this transaction and this invoice\'s address');
    } catch (e) { claimChecked(key, 'failed', e.message); emit({ type: 'deal_check_failed', id: r.order, detail: e.message }); }
  }
  /**
   * A Monero payment seen at an invoice's subaddress (the keeper's poll, or a claim's proof; claim: the buyer's, when it is
   * this invoice's): paid once XMR_CONFIRMATIONS of it count (xmrOf) and it was made within the quote and QUOTE_GRACE_S
   * (xmrPaidAt: the wallet's own times; the claim's only for the transaction it names, when the wallet gives none); until
   * then kept on the invoice's record as xmr { txid, received, counted, confirmations, seen_at, first_at, late?, short? } for
   * the card ("Seen, waiting for confirmations (n/10)"). Made later: late, short (at the rate now, what is missing): the
   * seller's word (Mark paid, or the difference asked). More than asked: paid, the rest kept as over (the seller pays it back).
   */
  async function xmrSeen(key, v, claim, by) {
    const s = read(), r = s.invoices[key], mo = r?.invoice.pay.find((p) => p.method === 'monero');
    if (!r || !mo || r.status === 'paid' || r.twice) return;
    const x = xmrOf(v);
    if (x.received === 0n) return;
    const c = claim?.invoice === key && claim.method === 'monero' ? claim : null;
    if (c) {
      const ref = String(c.ref).toLowerCase();
      if (x.list.some((y) => y.txid === ref)) claimChecked(key, 'seen');
      else claimChecked(key, 'failed', 'your wallet saw other transactions at this invoice\'s address, not this one');
    }
    const t = now(), first = r.xmr?.first_at ?? t, seenAt = xmrPaidAt(x.list, BigInt(mo.amount), { claim: c, first }), exp = r.invoice.rate?.exp;
    const late = Number.isSafeInteger(exp) && seenAt > exp + QUOTE_GRACE_S;
    if (!late && x.counted >= BigInt(mo.amount)) { await markPaid(key, { method: 'monero', ref: String(x.txid ?? 'monero'), by, over: x.counted > BigInt(mo.amount) ? String(x.counted - BigInt(mo.amount)) : null }); return; }
    const rate = s.settings.xmr_rate, want = late && rate ? (BigInt(r.invoice.total_gross) * 10n ** 12n + BigInt(rate) - 1n) / BigInt(rate) : null;
    const xmr = { txid: x.txid, received: String(x.received), counted: String(x.counted), confirmations: x.confirmations, seen_at: seenAt, first_at: first, ...(late && { late: true, short: want === null ? null : String(want > x.received ? want - x.received : 0n) }) };
    if (JSON.stringify(xmr) === JSON.stringify(r.xmr)) return;
    const said = r.xmr ? (late && !r.xmr.late) : true;
    const d = locked((s1) => { const y = s1.invoices[key]; y.xmr = xmr; bump(s1, y); return s1.deals[y.order] ? bump(s1, s1.deals[y.order]) : null; });
    if (said) line(r.peer, 'out', 'invoice', r.order, late ? `Paid to an expired price${xmr.short && xmr.short !== '0' ? `: short by ${xmrText(xmr.short)} XMR` : ''}` : `Seen, waiting for confirmations (${Math.min(x.confirmations, XMR_CONFIRMATIONS)}/${XMR_CONFIRMATIONS})`);
    if (d) changed(d);
  }

  // ---- signing (the buyer), and what follows (the seller)
  async function sign(id) {
    const s0 = read(), d = dealOf(s0, id);
    if (d.role !== 'buyer' || d.state !== 'draft' || !d.ag) fail('market_state', 'only an agreement the seller signed waits for your signature');
    const who = me(), sg = A.signed(who.id, d.ag.body);
    A.checkSig(sg.bundle, d.ag.body, sg.sig, d.ag.body.buyer, now());
    const x = locked((s) => { const y = dealOf(s, id); y.ag.sigs.buyer = sg.sig; y.ag.bundles.buyer = sg.bundle; A.step(y, 'signed', now()); notify(s, 'agreement.signed', { id: y.id, agreement: y.agreement, ...y.ag }); return bump(s, y); });
    await send(x.peer, { id: x.id, ...x.ag }, AGREEMENT_LABEL);
    line(x.peer, 'out', 'agreement', x.id, 'Signed by both');
    changed(x);
    void deliverHooks();
    return view(id);
  }
  async function onAgreement(m, o) {
    if (!isObj(o) || typeof o.id !== 'string') return;
    let ck;
    try { ck = A.checkAgreement(o, now()); } catch (e) { emit({ type: 'market_dropped', check: e.check ?? 'market_agreement', detail: e.message }); return; }
    const s0 = read(), d = s0.deals[o.id];
    if (o.body.seller === m.from && !ck.both) {
      const who = me();
      if (o.body.buyer !== who.original) return;
      // Minutes added by the seller to a paid session of mine (its "Add 15 min"): a new order of the same listing, kept here as
      // mine to sign and pay, or not; only beside a paid session of that seller and listing.
      const of = !d && o.body.deliverable.kind === 'session' ? Object.values(s0.deals).filter((x) => x.role === 'buyer' && x.peer === m.from && x.ag?.body.entry === o.body.entry && !x.held && A.gateOf(x)?.open).sort((x, y) => (y.seq ?? 0) - (x.seq ?? 0))[0] ?? null : null;
      if (of && /^[0-9a-f]{16}$/.test(o.id)) {
        const t = now(), l0 = of.lines[0] ?? { title: o.body.entry };
        locked((s) => { const y = { id: o.id, role: 'buyer', peer: m.from, listing: o.body.listing || null, lines: [{ entry: o.body.entry, qty: 1, title: oneLine(`${l0.title} · +${o.body.deliverable.minutes} min`, 200), gross: o.body.gross, total: o.body.gross, vat_rate: o.body.vat_rate }], settle: o.body.settle.kind, ahead: true, currency: o.body.currency, total_gross: o.body.gross,
          buyer: of.buyer, state: 'ordered', history: [{ state: 'ordered', at: t }], at: t, agreement: null, ag: null, invoice: null, deadline: null, paid: null, claim: null, shipped: null, release: null, delivered: null, fact: null, escrow: null, add_of: of.id };
        bump(s, y); s.deals[o.id] = y; });
        return onAgreement(m, o);
      }
      // The buyer's side: the seller's draft for an order of mine.
      if (!d || d.role !== 'buyer' || d.peer !== m.from || d.ag) return;
      locked((s) => { const y = s.deals[o.id]; y.ag = { body: o.body, sigs: { seller: o.sigs.seller }, bundles: { seller: o.bundles.seller } }; y.agreement = ck.hash; y.deadline = o.body.deadline; y.currency = o.body.currency; y.total_gross = o.body.gross; y.state = 'draft'; y.history.push({ state: 'draft', at: now() }); bump(s, y); });
      line(m.from, 'in', 'agreement', o.id, `Agreement: ${d.lines[0]?.title ?? o.body.entry} · ${money(o.body.gross, o.body.currency)}`);
      changed(d);
      return;
    }
    if (o.body.buyer === m.from && ck.both) {
      // The seller's side: countersigned, the same bytes as the draft.
      if (!d || d.role !== 'seller' || d.peer !== m.from || d.state !== 'draft' || ck.hash !== d.agreement) return;
      const x = locked((s) => { const y = s.deals[o.id]; y.ag.sigs.buyer = o.sigs.buyer; y.ag.bundles.buyer = o.bundles.buyer; A.step(y, 'signed', now()); notify(s, 'agreement.signed', { id: y.id, agreement: y.agreement, ...y.ag }); return bump(s, y); });
      line(m.from, 'in', 'agreement', o.id, 'Signed by both');
      changed(x);
      void deliverHooks();
      await afterSigned(x.id);
    }
  }
  async function afterSigned(id) {
    const s0 = read(), d = s0.deals[id], k = d.settle;
    if ((s0.settings.ahead === true || (d.video && d.ahead)) && d.ag.body.deliverable.sha256) await sendAhead(id);
    if (k === 'prepay' || k === 'on_delivery') { if (s0.settings.auto !== false) await issue(id); return; }
    if (k === 'invoice_net') { await release(id); return; }
    if (k === 'escrow') {
      const p = s0.settings.escrow.provider;
      const tx = await providers.escrow.open({ id, provider: p, key: s0.settings.escrow.key ?? null, amount: d.total_gross, currency: d.currency, title: d.lines[0].title, seller: d.ag.body.seller, buyer: d.ag.body.buyer, agreement: d.agreement });
      if (!tx || typeof tx.tx !== 'string' || !/^https:\/\//.test(String(tx.url))) fail('market_escrow', 'the escrow service gave no transaction');
      locked((s) => { const y = s.deals[id]; y.escrow = { provider: p, tx: tx.tx, url: tx.url, status: 'pending', polled: 0 }; bump(s, y); });
      await issue(id);
    }
  }

  // ---- release: the file (or its key) once paid, funded, or at signing for invoice_net
  async function sendAhead(id) {
    const d = read().deals[id], dv = d.ag.body.deliverable, bytes = market.asset(dv.sha256);
    if (!bytes) return;
    const name = digitalName(d);
    const sl = V.seal(bytes);
    // Past the file lane: a transfer where there is one (a video), else nothing ahead (the file goes at payment).
    if (sl.sealed.length > V.FILE_LANE_MAX && !(d.video && sendBig)) return;
    if (sl.sealed.length > V.FILE_LANE_MAX) await sendBig(d.peer, { bytes: sl.sealed, name: `${name}${V.SEALED_EXT}` }); else await carrier.sendFile(d.peer, { bytes: sl.sealed, name: `${name}${V.SEALED_EXT}` });
    locked((s) => { const y = s.deals[id]; y.release = { mode: 'key', key: sl.key, sealed_sha256: sl.sealed_sha256, ahead_at: now(), at: null }; bump(s, y); });
    if (d.video) await send(d.peer, { typ: 'status', id, state: 'ahead', sealed: sl.sealed_sha256, size: sl.sealed.length }, ORDER_LABEL);
    line(d.peer, 'out', 'delivery', id, `Sent ahead, sealed: ${name}`);
  }
  const digitalName = (d) => {
    const e = market.catalog()?.catalog?.entries?.find((x) => x.id === d.ag.body.entry);
    return String(e?.digital?.name ?? `${d.ag.body.entry}.bin`);
  };
  async function release(id) {
    const s0 = read(), d = s0.deals[id];
    if (!d || d.role !== 'seller' || !d.agreement) return null;
    const dv = d.ag.body.deliverable;
    if (!dv.sha256) return null;   // a service: its result goes by hand (deliver)
    if (!A.canStep(d.settle, true, d.state, 'released')) return null;
    let rel;
    // A video file picked "after payment": its own sealed copy goes now, the key with the release.
    if (d.video && d.release?.mode !== 'key') { await sendAhead(id); if (read().deals[id].release?.mode !== 'key') return null; return release(id); }
    if (d.release?.mode === 'key') {
      rel = { mode: 'key', key: d.release.key, sealed_sha256: d.release.sealed_sha256 };
    } else {
      const bytes = market.asset(dv.sha256);
      if (!bytes) { emit({ type: 'deal_release_failed', id, detail: 'the file is not here (its entry was removed?)' }); line(d.peer, 'out', 'delivery', id, 'Release failed: the file is not on this device'); return null; }
      const name = digitalName(d);
      if (V.laneOf(bytes.length) === 'file') await carrier.sendFile(d.peer, { bytes, name });
      else if (sendBig) await sendBig(d.peer, { bytes, name });
      else { line(d.peer, 'out', 'delivery', id, 'Release waits: the file is over 8 MiB, send it as a transfer'); return null; }
      rel = { mode: 'file' };
    }
    const x = locked((s) => { const y = s.deals[id]; y.release = { ...(y.release ?? {}), ...rel, sha256: dv.sha256, at: now() }; A.step(y, 'released', now()); return bump(s, y); });
    await send(x.peer, { typ: 'status', id, state: 'released', mode: rel.mode, sha256: dv.sha256, ...(rel.mode === 'key' && { key: rel.key, sealed: rel.sealed_sha256 }) }, ORDER_LABEL);
    line(x.peer, 'out', 'delivery', id, rel.mode === 'key' ? 'Released: the key to the file sent ahead' : `Released: ${digitalName(x)}`);
    changed(x);
    return view(id);
  }
  /** The seller sends a service's result (or any deliverable by hand): a file of at most 8 MiB here. */
  async function deliver(id, file) {
    const d = dealOf(read(), id);
    if (d.role !== 'seller' || !d.agreement) fail('market_state', 'only the seller delivers on an agreement');
    if (d.ag.body.deliverable.kind === 'session' || d.ag.body.deliverable.kind === 'stream') fail('market_state', 'a video session is held in a call, not delivered as a file');
    const bytes = file?.bytes ?? (typeof file === 'string' && carrier.platform.openPath ? carrier.platform.openPath(file, { base, files: carrier.filesDir, log: carrier.logPath }).bytes : null);
    const name = file?.name ?? (typeof file === 'string' ? file.split(/[\\/]/).pop() : null);
    if (!(bytes instanceof Uint8Array) || !name) fail('body', 'a file: { bytes, name }, or a path');
    const sha = V.shaOf(bytes), dv = d.ag.body.deliverable;
    if (dv.sha256 && dv.sha256 !== sha) fail('market_delivery', 'not the file the agreement names (its SHA-256 differs)');
    if (!A.canStep(d.settle, true, d.state, 'released')) fail('market_state', `${d.state}: not yet (paid first${d.settle === 'invoice_net' ? ', or signed for invoice_net' : ''})`);
    if (bytes.length > V.FILE_LANE_MAX) { if (!sendBig) fail('file_too_large', 'over 8 MiB: send it as a transfer'); await sendBig(d.peer, { bytes, name }); } else await carrier.sendFile(d.peer, { bytes, name });
    const x = locked((s) => { const y = s.deals[id]; y.release = { mode: 'file', sha256: sha, at: now() }; A.step(y, 'released', now()); return bump(s, y); });
    await send(x.peer, { typ: 'status', id, state: 'released', mode: 'file', sha256: sha }, ORDER_LABEL);
    line(x.peer, 'out', 'delivery', id, `Delivered: ${oneLine(name, 80)}`);
    changed(x);
    return view(id);
  }

  // ---- goods: shipped (the seller), received (the buyer)
  async function ship(id, { carrier: by, tracking } = {}) {
    if ((by !== undefined && (typeof by !== 'string' || by.length > 40)) || (tracking !== undefined && (typeof tracking !== 'string' || tracking.length > 80))) fail('body', '{ carrier?, tracking? }');
    const x = locked((s) => { const y = dealOf(s, id); if (y.role !== 'seller') fail('market_state', 'only the seller ships'); A.step(y, 'shipped', now()); y.shipped = { carrier: by ?? null, tracking: tracking ?? null, at: now() }; return bump(s, y); });
    await send(x.peer, { typ: 'status', id, state: 'shipped', carrier: by ?? null, tracking: tracking ?? null }, ORDER_LABEL);
    line(x.peer, 'out', 'delivery', id, `Shipped${by ? ` · ${oneLine(by, 40)}` : ''}${tracking ? ` ${oneLine(tracking, 80)}` : ''}`);
    changed(x);
    return view(id);
  }
  async function received(id) {
    const x = locked((s) => { const y = dealOf(s, id); if (y.role !== 'buyer') fail('market_state', 'the buyer says it came'); A.step(y, 'delivered', now()); y.delivered = { at: now(), match: true }; afterDelivered(s, y); return bump(s, y); });
    await send(x.peer, { typ: 'received', id }, ORDER_LABEL);
    line(x.peer, 'out', 'delivery', id, 'Received');
    changed(x);
    if (x.state === 'done') await notifyDone(x);
    return view(id);
  }
  /** After delivered: a file bought before (prepay) is done; the rest waits (payment, the provider, acceptance). */
  function afterDelivered(s, y) {
    const file = y.agreement === null || Boolean(y.ag?.body.deliverable.sha256);
    if (y.settle === 'prepay' && file) A.step(y, 'done', now());
  }
  async function notifyDone(d) {
    locked((s) => notify(s, 'delivery.done', summary(s.deals[d.id])));
    void deliverHooks();
  }
  /** A service's result accepted by the buyer: signed (the accepted signature of §7), done. */
  async function accept(id) {
    const d0 = dealOf(read(), id);
    if (d0.role !== 'buyer' || d0.ag?.body.deliverable.kind !== 'result' || d0.state !== 'delivered') fail('market_state', 'only a delivered result is accepted');
    const who = me(), sg = A.signed(who.id, { v: 'sigelo-accepted/0', did: who.original, agreement: d0.agreement, sha256: d0.delivered?.sha256 ?? null, iat: now() });
    const x = locked((s) => { const y = dealOf(s, id); y.accepted = sg; A.step(y, 'done', now()); return bump(s, y); });
    await send(x.peer, { typ: 'accepted', id, signed: sg }, ORDER_LABEL);
    line(x.peer, 'out', 'delivery', id, 'Accepted');
    changed(x);
    await notifyDone(x);
    return view(id);
  }

  // ---- the buyer's side of the seller's statuses, and files
  async function onStatus(m, o) {
    const s0 = read(), d = s0.deals[o.id];
    if (!d || d.role !== 'buyer' || d.peer !== m.from) return;
    const at = now();
    switch (o.state) {
      case 'refused':
        // A refusal answers an order (onOrder): before anything is signed by the buyer or paid. Later it is dropped: a paid
        // order keeps its deadline and its missed fact.
        if (!REFUSABLE.has(d.state)) { emit({ type: 'market_dropped', check: 'market_state', detail: `a refusal of order ${d.id} at ${d.state}` }); return; }
        locked((s) => { const y = s.deals[o.id]; y.state = 'refused'; y.history.push({ state: 'refused', at }); y.why = oneLine(o.why, 200); bump(s, y); });
        line(m.from, 'in', 'order', o.id, `Refused: ${oneLine(o.why, 200)}`);
        break;
      case 'paid': {
        let rb;
        try { rb = A.checkReceipt(o.receipt, m.from, at); } catch { return; }
        // The receipt names this order, and one of its invoices with that invoice's amount and currency: else not ours.
        const r0 = Object.values(s0.invoices).find((v) => v.order === d.id && v.role === 'buyer' && v.invoice.id === rb.invoice);
        if (!r0 || rb.order !== d.id || rb.total_gross !== r0.invoice.total_gross || rb.currency !== r0.invoice.currency) { emit({ type: 'market_dropped', check: 'market_receipt', detail: `a receipt for ${String(rb.invoice)} does not match order ${d.id}` }); return; }
        const x = locked((s) => {
          const y = s.deals[o.id], r = s.invoices[r0.key];
          reopen(y, at);
          y.paid = { method: rb.method, ref: rb.ref, at, receipt: o.receipt };
          if (A.canStep(y.settle, y.agreement !== null, y.state, 'paid')) A.step(y, 'paid', at);
          if (y.state === 'paid' && (y.settle === 'on_delivery' || y.settle === 'invoice_net')) A.step(y, 'done', at);
          r.status = 'paid'; r.paid = { method: rb.method, ref: rb.ref, at, by: 'seller' }; delete r.replaced_by; bump(s, r); notify(s, 'invoice.paid', { ...r.invoice, paid: r.paid });
          // The order's other open invoices (a newer quote, an older one): void, "Replaced"; the paid one is the order's.
          voidSiblings(s, r);
          if (r.block === undefined) y.invoice = r.key;
          return bump(s, y);
        });
        line(m.from, 'in', 'invoice', o.id, `Paid · confirmed by ${nameOf(m.from) ?? 'the seller'}`);
        if (x.state === 'done' && d.state !== 'done') await notifyDone(x);
        break;
      }
      case 'shipped':
        locked((s) => { const y = s.deals[o.id]; if (A.canStep(y.settle, y.agreement !== null, y.state, 'shipped')) A.step(y, 'shipped', at); y.shipped = { carrier: o.carrier ? oneLine(o.carrier, 40) : null, tracking: o.tracking ? oneLine(o.tracking, 80) : null, at }; bump(s, y); });
        line(m.from, 'in', 'delivery', o.id, `Shipped${o.carrier ? ` · ${oneLine(o.carrier, 40)}` : ''}${o.tracking ? ` ${oneLine(o.tracking, 80)}` : ''}`);
        break;
      case 'released': {
        if (!d.ag) return;
        const want = d.ag.body.deliverable.sha256;
        locked((s) => {
          const y = s.deals[o.id];
          if (y.state === 'paid' || y.state === 'funded' || (y.settle === 'invoice_net' && y.state === 'signed')) A.step(y, 'released', at);
          y.release = { ...(y.release ?? {}), mode: o.mode === 'key' ? 'key' : 'file', sha256: String(o.sha256), at, ...(o.mode === 'key' && V.KEY_HEX.test(String(o.key)) && { key: o.key, sealed_sha256: String(o.sealed) }) };
          bump(s, y);
        });
        if (want && o.sha256 !== want) { await missed(o.id, 'mismatch'); return; }
        if (o.mode === 'key') await openAhead(o.id);
        else await matchFiles(o.id);
        break;
      }
      case 'ahead':
        // A video file's own locked copy on its way (or here): said on the card; it opens at the release's key.
        if (!d.ag || typeof o.sealed !== 'string' || !/^[0-9a-f]{64}$/.test(o.sealed)) return;
        locked((s) => { const y = s.deals[o.id]; y.copy = { sealed_sha256: o.sealed, size: Number.isSafeInteger(o.size) ? o.size : null, at }; bump(s, y); });
        line(m.from, 'in', 'delivery', o.id, 'Locked copy on its way · unlocks on payment');
        break;
      case 'again': {
        if (!d.ag) return;
        if (typeof o.refused === 'string') {
          locked((s) => { const y = s.deals[o.id]; y.again = { refused: oneLine(o.refused, 200), at }; bump(s, y); });
          line(m.from, 'in', 'delivery', o.id, `Download again refused: ${oneLine(o.refused, 200)}`);
          break;
        }
        if (!V.KEY_HEX.test(String(o.key)) || !/^[0-9a-f]{64}$/.test(String(o.sealed)) || o.sha256 !== d.ag.body.deliverable.sha256) return;
        locked((s) => { const y = s.deals[o.id]; y.again = { ...(y.again ?? {}), key: o.key, sealed_sha256: o.sealed, at, done: null }; bump(s, y); });
        await openAgain(o.id);
        break;
      }
      case 'refunded':
        // Paid while a withdrawal crossed it: refunded all the same (the money came).
        if (!['asked', 'withdrawn'].includes(refundsOf(d).at(-1)?.status)) return;
        locked((s) => { const y = s.deals[o.id]; lastRefundTo(y, { status: 'refunded', method: oneLine(o.method, 20), ref: oneLine(o.ref, 200), refunded_at: at, ...(isObj(o.credit_note) && o.credit_note.v === I.CREDIT_V && /^CN-[0-9]{6,9}$/.test(String(o.credit_note.id)) && o.credit_note.order === o.id && { credit_note: o.credit_note }) }); bump(s, y); });
        line(m.from, 'in', 'refund', o.id, `Refunded · ${oneLine(o.method, 20)} ${oneLine(o.ref, 60)}`);
        break;
      case 'refund_declined':
        if (refundsOf(d).at(-1)?.status !== 'asked') return;
        locked((s) => { const y = s.deals[o.id]; lastRefundTo(y, { status: 'declined', why: oneLine(o.why, 200), declined_at: at }); bump(s, y); });
        line(m.from, 'in', 'refund', o.id, `Refund declined: ${oneLine(o.why, 120)}`);
        break;
      case 'funded': case 'disputed': case 'done': {
        const x = locked((s) => { const y = s.deals[o.id]; if (A.canStep(y.settle, y.agreement !== null, y.state, o.state)) A.step(y, o.state, at); if (y.escrow) y.escrow.status = o.state; return bump(s, y); });
        line(m.from, 'in', 'order', o.id, o.state === 'funded' ? 'Paid into escrow' : o.state === 'disputed' ? 'Disputed at the escrow service' : 'Done');
        if (x.state === 'done') await notifyDone(x);
        break;
      }
      default: return;
    }
    changed(read().deals[o.id]);
  }
  // Files from a seller, kept by hash until a release names them (either may come first).
  async function onFile(m) {
    if (typeof m.sha256 !== 'string' || typeof m.path !== 'string') return false;
    // A Download again's copy may come to an order that is done.
    const s0 = read(), mine = Object.values(s0.deals).filter((d) => d.role === 'buyer' && d.peer === m.from && d.ag && (!A.ENDED.has(d.state) || (d.again && !d.again.done && !d.again.refused)));
    if (!mine.length) return false;
    locked((s) => { s.files ??= {}; s.files[m.sha256] = { path: m.path, from: m.from, at: now() }; });
    for (const d of mine) {
      if (d.again?.key && !d.again.done) await openAgain(d.id);
      else if (d.release?.mode === 'key' && d.release.key) await openAhead(d.id);
      else await matchFiles(d.id);
    }
    return true;
  }
  async function openAhead(id) {
    const s0 = read(), d = s0.deals[id], rel = d.release;
    if (!rel?.key || !rel.sealed_sha256 || d.delivered) return;
    const f = s0.files?.[rel.sealed_sha256];
    if (!f) return;
    const sealed = F.read(f.path);
    if (!sealed) return;
    let plain;
    try { plain = V.open(sealed, rel.key); } catch { await missed(id, 'mismatch'); return; }
    if (!V.matches(d.ag.body.deliverable, plain)) { await missed(id, 'mismatch'); return; }
    const out = f.path.endsWith(V.SEALED_EXT) ? f.path.slice(0, -V.SEALED_EXT.length) : `${f.path}.open`;
    F.write(out, plain);
    await delivered(id, { sha256: V.shaOf(plain), path: out });
  }
  /** Download again: the new sealed copy opened with its key, checked against the agreement, kept beside the first. */
  async function openAgain(id) {
    const s0 = read(), d = s0.deals[id], g = d?.again;
    if (!g?.key || g.done) return;
    const f = s0.files?.[g.sealed_sha256], sealed = f ? F.read(f.path) : null;
    if (!sealed) return;
    let plain;
    try { plain = V.open(sealed, g.key); } catch { plain = null; }
    if (!plain || !V.matches(d.ag.body.deliverable, plain)) { locked((s) => { s.deals[id].again = { refused: 'the copy does not match the agreement', at: now() }; bump(s, s.deals[id]); }); return; }
    const out = f.path.endsWith(V.SEALED_EXT) ? f.path.slice(0, -V.SEALED_EXT.length) : `${f.path}.open`;
    F.write(out, plain);
    const x = locked((s) => { const y = s.deals[id]; y.again = { ...y.again, done: now(), path: out }; y.delivered = { ...(y.delivered ?? {}), path: out }; return bump(s, y); });
    line(x.peer, 'in', 'delivery', id, 'Downloaded again, matches the agreement');
    changed(x);
  }
  // ---- Download again (design/video-sale.md §2): the buyer asks; the seller's device re-seals a paid file under a fresh key
  // and sends it with the key, within AGAIN_S of payment, both online. Unpaid, or later: refused.
  const paidAtOf = (d) => d.paid?.at ?? d.history?.find((h) => h.state === 'paid' || h.state === 'funded')?.at ?? null;
  const againWhy = (d) => {
    if (!d?.ag?.body.deliverable.sha256) return 'not a file';
    const p = paidAtOf(d);
    const c = A.chainOf(d.settle, true), i = c.indexOf(d.state), k = c.indexOf(d.settle === 'escrow' ? 'funded' : 'paid');
    if (p === null || !(d.paid || (i >= 0 && k >= 0 && i >= k))) return 'not paid';
    if (now() - p > AGAIN_S) return 'more than 30 days after payment';
    if (d.state === 'missed' || d.state === 'disputed') return d.state;
    if (refundsOf(d).some((x) => x.status !== 'declined' && x.status !== 'withdrawn')) return 'a refund was asked';
    return null;
  };
  async function again(id) {
    const d = dealOf(read(), id), why = d.role === 'buyer' ? againWhy(d) : 'only the buyer asks';
    if (why) fail('market_state', `Download again: ${why}`);
    locked((s) => { const y = s.deals[id]; y.again = { asked: now() }; bump(s, y); });
    await send(d.peer, { typ: 'again', id }, ORDER_LABEL);
    line(d.peer, 'out', 'delivery', id, 'Download again asked');
    return view(id);
  }
  async function onAgain(m, o) {
    const d = read().deals[o.id];
    if (!d || d.role !== 'seller' || d.peer !== m.from) return;
    const why = againWhy(d) ?? ((d.agains ?? []).filter((x) => x.at > now() - DAY).length >= AGAIN_PER_DAY ? `at most ${AGAIN_PER_DAY} a day: ask again tomorrow` : null);
    const bytes = why ? null : market.asset(d.ag.body.deliverable.sha256);
    if (why || !bytes) { await send(d.peer, { typ: 'status', id: d.id, state: 'again', refused: why ?? 'the file is no longer on the seller\'s device' }, ORDER_LABEL); return; }
    const sl = V.seal(bytes), name = `${digitalName(d)}${V.SEALED_EXT}`;
    if (sl.sealed.length > V.FILE_LANE_MAX) { if (!sendBig) { await send(d.peer, { typ: 'status', id: d.id, state: 'again', refused: 'over 8 MiB and no transfer here' }, ORDER_LABEL); return; } await sendBig(d.peer, { bytes: sl.sealed, name }); } else await carrier.sendFile(d.peer, { bytes: sl.sealed, name });
    locked((s) => { const y = s.deals[d.id]; (y.agains ??= []).push({ at: now(), sealed_sha256: sl.sealed_sha256 }); bump(s, y); });
    await send(d.peer, { typ: 'status', id: d.id, state: 'again', key: sl.key, sealed: sl.sealed_sha256, sha256: d.ag.body.deliverable.sha256 }, ORDER_LABEL);
    line(d.peer, 'out', 'delivery', d.id, `Sent again, sealed: ${digitalName(d)}`);
  }
  async function matchFiles(id) {
    const s0 = read(), d = s0.deals[id];
    if (!d.ag || d.delivered || d.state !== 'released') return;
    const want = d.ag.body.deliverable.sha256 ?? d.release?.sha256;
    const f = want && s0.files?.[want];
    if (f) await delivered(id, { sha256: want, path: f.path });
  }
  async function delivered(id, { sha256: sha, path: p }) {
    const x = locked((s) => { const y = s.deals[id]; if (y.state !== 'released') return null; A.step(y, 'delivered', now()); y.delivered = { at: now(), sha256: sha, path: p, match: true }; afterDelivered(s, y); return bump(s, y); });
    if (!x) return;
    await send(x.peer, { typ: 'received', id, sha256: sha }, ORDER_LABEL);
    line(x.peer, 'in', 'delivery', id, x.ag.body.deliverable.sha256 ? 'File received, matches the agreement' : 'Result received');
    changed(x);
    if (x.state === 'done') await notifyDone(x);
  }
  /** Missed (§7): the buyer's app signs the fact over the agreement and its proof of payment; sent; kept. */
  // ---- a paid session's added minutes (the seller's "Add 15 min", design/video-sale.md §2): a new order of the same listing for
  // this buyer, priced pro rata (addPrice), its agreement sent to the buyer to sign and pay as any other (onOrder's add).
  async function extend(id, minutes = ADD_MINUTES) {
    const s0 = read(), d = dealOf(s0, id);
    if (d.role !== 'seller' || d.ag?.body.deliverable.kind !== 'session' || !A.gateOf(d)?.open) fail('market_state', 'minutes are added by the seller of a paid video session');
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 120) fail('body', 'minutes: 1 to 120');
    const nid = hex(randomBytes(8)), of = d.add_of ?? d.id;
    await onOrder({ from: d.peer, name: d.buyer?.name ?? nameOf(d.peer) }, { id: nid, lines: [{ entry: d.ag.body.entry, qty: 1 }], settle: d.settle, listing: d.listing, buyer: d.buyer }, { of, minutes });
    if (!read().deals[nid]) fail('market_entry_unknown', 'the listing is gone from the catalog: list it again to add time');
    return view(nid);
  }
  /** A paid session or stream held (its close, sent by the seller's session engine; session.mjs): no longer counted as open. */
  function held(id) {
    const x = locked((s) => { const y = dealOf(s, id); if (!A.gateOf(y)) fail('market_state', 'only a session or a stream is held'); y.held = now(); return bump(s, y); });
    changed(x);
    return view(id);
  }
  async function missed(id, why) {
    const s0 = read(), d = s0.deals[id];
    if (!d || d.role !== 'buyer' || !d.agreement || !A.canStep(d.settle, true, d.state, 'missed')) return;
    const who = me(), proof = d.paid?.receipt ?? (d.claim ? { method: d.claim.method, ref: d.claim.ref, ...(d.claim.proof && { tx_proof: d.claim.proof }) } : d.escrow ? { method: 'escrow', provider: d.escrow.provider, tx: d.escrow.tx } : null);
    // Missed is a paid order's (§7): with nothing paid (an invoice_net file before its invoice) nothing is recorded or sent.
    if (!proof) { if (why === 'mismatch') line(d.peer, 'in', 'delivery', id, 'The file does not match the agreement: do not pay for it'); return; }
    const fact = A.signed(who.id, A.missedBody({ did: who.original, agreement: d.agreement, proof, iat: now() }));
    const x = locked((s) => { const y = s.deals[id]; A.step(y, 'missed', now()); y.fact = fact; y.missed_why = why; notify(s, 'delivery.missed', { ...summary(y), why }); return bump(s, y); });
    if (fact) await send(x.peer, { id, fact }, FACT_LABEL);
    line(x.peer, 'in', 'delivery', id, why === 'session' ? 'Not held within its window · recorded' : why === 'mismatch' ? 'The file does not match the agreement · recorded' : why === 'link' ? 'The link did not come up within 24 hours · recorded' : 'Not delivered by the deadline · recorded');
    changed(x);
    void deliverHooks();
  }
  async function onFact(m, o) {
    const d = read().deals[o?.id];
    if (!d || d.role !== 'seller' || d.peer !== m.from) return;
    let body;
    try { body = A.checkFact(o.fact, m.from, now()); } catch { return; }
    if (body.agreement !== d.agreement) return;
    const x = locked((s) => { const y = s.deals[o.id]; if (A.canStep(y.settle, true, y.state, 'missed')) A.step(y, 'missed', now()); y.fact = o.fact; notify(s, 'delivery.missed', summary(y)); return bump(s, y); });
    line(m.from, 'in', 'delivery', o.id, 'Not delivered by the deadline · recorded by the buyer');
    changed(x);
    void deliverHooks();
  }
  async function onReceived(m, o) {
    const d = read().deals[o.id];
    if (!d || d.role !== 'seller' || d.peer !== m.from) return;
    const x = locked((s) => {
      const y = s.deals[o.id];
      if (!A.canStep(y.settle, y.agreement !== null, y.state, 'delivered')) return null;
      A.step(y, 'delivered', now()); y.delivered = { at: now(), ...(typeof o.sha256 === 'string' && { sha256: o.sha256 }), match: true }; afterDelivered(s, y);
      return bump(s, y);
    });
    if (!x) return;
    line(m.from, 'in', 'delivery', o.id, x.ag?.body.deliverable.sha256 ? 'They received the file; it matches' : 'They received it');
    changed(x);
    if (x.state === 'done') await notifyDone(x);
    // Escrow: the provider paid out before the buyer said it came; done now.
    if (x.escrow?.disbursed && x.state === 'delivered') await escrowEvent('payment_disbursed', x.escrow.tx);
    // invoice_net: the invoice goes once delivered, with its due date.
    if (x.settle === 'invoice_net' && x.state === 'delivered' && read().settings.auto !== false) await issue(x.id);
  }
  async function onAccepted(m, o) {
    const d = read().deals[o.id];
    if (!d || d.role !== 'seller' || d.peer !== m.from || d.state !== 'delivered') return;
    try { const b = A.checkSig(o.signed?.bundle, o.signed?.body, o.signed?.sig, m.from, now()); void b; } catch { return; }
    if (o.signed.body.agreement !== d.agreement) return;
    const x = locked((s) => { const y = s.deals[o.id]; y.accepted = o.signed; A.step(y, 'done', now()); return bump(s, y); });
    line(m.from, 'in', 'delivery', o.id, 'Accepted by the buyer');
    changed(x);
    await notifyDone(x);
  }
  // What the buyer expects an invoice of this order to total: the agreement's gross; else the first invoice taken (a new
  // price asks the same); else the buyer's own priced lines (what its catalog showed); null: nothing to hold it to.
  const expectedOf = (d) => {
    if (d.ag) return BigInt(d.ag.body.gross);
    if (d.invoice && /^[0-9]{1,14}$/.test(String(d.total_gross))) return BigInt(d.total_gross);
    return Array.isArray(d.lines) && d.lines.length && d.lines.every((l) => /^[0-9]{1,14}$/.test(String(l.total ?? ''))) ? d.lines.reduce((a, l) => a + BigInt(l.total), 0n) : null;
  };
  /**
   * Why the buyer does not take this invoice, or null. Never on an order that ended or was paid (an hour agreement's next block
   * aside: one line, the agreement's entry at its unit price); never at another total than expectedOf (reverse charge: the VAT
   * inside taken out, at most 27 %, the highest EU rate). A difference invoice totals the price and asks the rest in Monero.
   */
  function invoiceRefusal(s, d, inv) {
    const ended = `the order is ${d.state === 'draft_order' ? 'not sent' : d.state}`;
    if (d.state === 'refused' || d.state === 'draft_order') return ended;
    const unsigned = moneroUnsigned(d.peer, inv);
    if (unsigned) return unsigned;
    const ln = inv.lines;
    // An hour agreement runs on in blocks after its first is done (settle.mjs blocks), until missed, disputed or expired.
    if (hourOf(d) && d.invoice) {
      if (A.SIDE.includes(d.state)) return ended;
      const unit = String(d.lines[0].gross);
      return ln.length === 1 && ln[0].entry === d.ag.body.entry && String(ln[0].gross) === unit && BigInt(ln[0].total) === BigInt(unit) * BigInt(ln[0].qty) ? null : 'not a block of the hours agreed, at their price';
    }
    if (A.ENDED.has(d.state)) return ended;
    if (anyPaid(s, d)) return 'the order is paid already';
    const want = expectedOf(d), got = BigInt(inv.total_gross);
    if (want === null || got === want) return null;
    const rc = /^Reverse charge/.test(inv.note ?? '') && Boolean(d.buyer?.vat_id) && ln.every((l) => I.tenths(l.vat_rate) === 0);
    if (rc && got < want && got * 1270n >= want * 1000n) return null;
    return `its total ${money(inv.total_gross, inv.currency)} is not the ${money(String(want), inv.currency)} ordered`;
  }
  /**
   * A Monero leg is paid to what the seller's key signed (SPEC §6.3): the signed invoice must come with it, signed by the
   * seller's current key as this side holds its chain (carrier.chainOf; checkInvoice already matched address and amount).
   * → why not, or null.
   */
  function moneroUnsigned(seller, inv) {
    if (!inv.pay.some((p) => p.method === 'monero')) return null;
    if (inv.invoice === null) return 'its Monero leg comes without the seller\'s signed invoice';
    if (typeof carrier.chainOf !== 'function') return null;
    const ch = carrier.chainOf(seller), b = inv.invoice.body;
    if (!ch) return 'the seller\'s keys are not known here';
    let r;
    try { r = verify({ v: 'sigelo/0', typ: 'bundle', genesis: ch.genesis, rotations: ch.rotations ?? [], bindings: [], attestations: [], issuers: [] }, now()); } catch { return 'the seller\'s chain does not verify'; }
    const g = [ch.genesis, ...(ch.rotations ?? []).map((x) => x.next_genesis)].find((x) => { try { return didOf(x) === b.did; } catch { return false; } });
    if (b.did !== r.did || !g) return 'its Monero invoice is not signed by the seller\'s current key';
    try { if (verifySig(g.key, b, inv.invoice.sig)) return null; } catch {}
    return 'its Monero invoice\'s signature does not verify';
  }
  // The buyer's side of an invoice.
  async function onInvoice(m, inv) {
    try { I.checkInvoice(inv); } catch (e) { emit({ type: 'market_dropped', check: 'market_invoice', detail: e.message }); return; }
    const s0 = read(), d = s0.deals[inv.order];
    if (!d || d.role !== 'buyer' || d.peer !== m.from || s0.invoices[inv.nonce]) return;
    if (d.agreement !== inv.agreement) return;
    const why = invoiceRefusal(s0, d, inv);
    if (why) {
      emit({ type: 'market_dropped', check: 'market_invoice', detail: `${inv.id} for order ${d.id}: ${why}` });
      line(m.from, 'in', 'invoice', inv.order, `Invoice ${oneLine(inv.id, 40)} not taken: ${why}`);
      return;
    }
    const x = locked((s) => {
      const y = s.deals[inv.order];
      s.invoices[inv.nonce] = bump(s, { key: inv.nonce, role: 'buyer', peer: m.from, order: y.id, invoice: inv, status: 'issued', paid: null, at: now() });
      // A new price for the same order: the earlier quote replaced. A claim stays the earlier invoice's (an older one, without
      // its invoice, named now): the new invoice is not told paid (its Pay shows; the claim stays the record of what was said).
      if (y.claim && !y.claim.invoice && y.invoice) y.claim = { ...y.claim, invoice: y.invoice };
      if (y.invoice && s.invoices[y.invoice]?.status === 'issued') { s.invoices[y.invoice].status = 'replaced'; s.invoices[y.invoice].replaced_by = inv.nonce; bump(s, s.invoices[y.invoice]); }
      y.invoice = inv.nonce; y.currency = inv.currency; y.total_gross = inv.total_gross; y.lines = inv.lines;
      y.deadline ??= inv.due;
      if (A.canStep(y.settle, y.agreement !== null, y.state, 'invoiced')) A.step(y, 'invoiced', now());
      notify(s, 'invoice.issued', inv);
      return bump(s, y);
    });
    line(m.from, 'in', 'invoice', inv.order, `Invoice ${inv.id}: ${money(inv.total_gross, inv.currency)}`);
    changed(x);
    void deliverHooks();
  }

  /** A message of a contact: a deal label (its step), or a file (a delivery, maybe). → whether it was a deal's. */
  async function take(m) {
    if (!isObj(m)) return false;
    if (m.type === 'file') return onFile(m);
    if (!DEAL_LABELS.has(m.label) || !isObj(m.content)) return false;
    const o = m.content;
    try {
      if (m.label === INVOICE_LABEL) await onInvoice(m, o);
      else if (m.label === AGREEMENT_LABEL) await onAgreement(m, o);
      else if (m.label === FACT_LABEL) await onFact(m, o);
      else if (o.typ === 'order') await onOrder(m, o);
      else if (o.typ === 'paid') await onClaim(m, o);
      else if (o.typ === 'status') await onStatus(m, o);
      else if (o.typ === 'received') await onReceived(m, o);
      else if (o.typ === 'accepted') await onAccepted(m, o);
      else if (o.typ === 'requote') await onRequote(m, o);
      else if (o.typ === 'again') await onAgain(m, o);
      else if (o.typ === 'listing') await onListing(m, o);
      else if (o.typ === 'refund') await onRefund(m, o);
      else if (o.typ === 'refund_withdrawn') await onRefundWithdrawn(m, o);
    } catch (e) { emit({ type: 'market_dropped', check: e.check ?? 'deal', detail: e.message }); }
    return true;
  }

  // ---- providers' webhooks: Stripe (Stripe-Signature, t and v1 over "t.raw" with whsec), an escrow service's
  /** A Stripe event (the raw body as received, its Stripe-Signature header) → { status, handled }. */
  async function stripeHook(raw, header) {
    const st = read().settings;
    if (!st.stripe_whsec) return { status: 400, handled: false, why: 'no webhook secret set (PUT /api/market/pay stripe_whsec)' };
    if (!stripeSigOk(raw, header, st.stripe_whsec, now())) return { status: 400, handled: false, why: 'Stripe-Signature does not verify' };
    let ev;
    try { ev = JSON.parse(raw); } catch { return { status: 400, handled: false, why: 'not JSON' }; }
    return { status: 200, handled: await stripeSession(ev.type, ev.data?.object) };
  }
  async function stripeSession(type, o) {
    if (!isObj(o) || !(type === 'checkout.session.async_payment_succeeded' || (type === 'checkout.session.completed' && o.payment_status === 'paid'))) return false;
    const s = read(), r = s.invoices[o.client_reference_id];
    if (!r || r.role !== 'seller' || r.status === 'paid' || !r.invoice.pay.some((p) => p.method === 'stripe')) return false;
    // The amount Stripe took, in its smallest unit (cents for EUR), against the gross: a link of another price, another
    // currency, or a session that names no amount does not pay this (both must match; a mismatch waits for Mark paid).
    const took = stripeCents(o.amount_total, r.invoice.currency);
    if (took === null || String(o.currency ?? '').toUpperCase() !== r.invoice.currency || took < BigInt(r.invoice.total_gross)) return false;
    // The card (BG-18 on the UBL): from the session where it came expanded (the poll asks so), else asked of Stripe by its
    // payment_intent with the key (a webhook's session names it only); unknown: left out.
    let card = cardOf(o);
    const key = market.market().setup?.stripe_key;
    if (!card && typeof o.payment_intent === 'string' && key && providers.stripe?.card) { try { card = cardOf(await providers.stripe.card({ key, payment_intent: o.payment_intent })); } catch { card = null; } }
    await markPaid(r.key, { method: 'stripe', ref: String(o.id ?? 'stripe'), by: 'stripe', card });
    return true;
  }
  /**
   * An escrow service's webhook { event, tx }: unsigned, so a hint only. The provider is asked for that transaction's state
   * (the 60 s poll's call) and the order steps only to what it answers; without a provider to ask, refused.
   */
  async function escrowHook(raw) {
    let ev;
    try { ev = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return { status: 400, handled: false }; }
    const tx = typeof ev?.tx === 'string' || Number.isSafeInteger(ev?.tx) ? String(ev.tx) : null;
    if (!tx || !Object.values(read().deals).some((x) => x.role === 'seller' && x.escrow?.tx === tx)) return { status: 200, handled: false };
    if (!providers.escrow?.status) return { status: 400, handled: false, why: 'no escrow provider here to confirm the event' };
    let state;
    try { state = await providers.escrow.status({ tx, key: read().settings.escrow?.key ?? null }); } catch (e) { emit({ type: 'deal_poll_failed', provider: 'escrow', detail: e.message }); return { status: 503, handled: false }; }
    return { status: 200, handled: state ? await escrowEvent(state, tx) : false };
  }
  async function escrowEvent(event, tx) {
    const d = Object.values(read().deals).find((x) => x.role === 'seller' && x.escrow?.tx === tx);
    if (!d) return false;
    const map = { payment_received: 'funded', funded: 'funded', payment_disbursed: 'done', disbursed: 'done', dispute: 'disputed', disputed: 'disputed' };
    const to = map[event];
    if (!to) return false;
    if (to === 'done' && d.state !== 'delivered') { locked((s) => { s.deals[d.id].escrow.disbursed = true; bump(s, s.deals[d.id]); }); return true; }
    if (!A.canStep('escrow', true, d.state, to)) return false;
    const x = locked((s) => { const y = s.deals[d.id]; A.step(y, to, now()); y.escrow.status = to; if (to === 'funded') { y.paid = { method: 'escrow', ref: tx, at: now() }; const r = s.invoices[y.invoice]; if (r) { r.status = 'paid'; r.paid = { method: 'escrow', ref: tx, at: now(), by: 'escrow' }; bump(s, r); notify(s, 'invoice.paid', { ...r.invoice, paid: r.paid }); } } return bump(s, y); });
    await send(x.peer, { typ: 'status', id: x.id, state: to }, ORDER_LABEL);
    line(x.peer, 'out', 'order', x.id, to === 'funded' ? 'Paid into escrow' : to === 'disputed' ? 'Disputed at the escrow service' : 'Done');
    changed(x);
    if (to === 'funded') await release(x.id);
    if (to === 'done') await notifyDone(x);
    void deliverHooks();
    return true;
  }

  /**
   * The page's listener's /hooks/market/<secret>/<stripe|escrow> (UI-API.md "Payment webhooks"): the secret in the path
   * (PUT /api/market/pay makes it; the hook_url names it), then the provider's own check. → [status, text].
   */
  async function hook(tail, raw, headers = {}) {
    const m = /^([0-9a-f]{32})\/(stripe|escrow)$/.exec(String(tail)), sec = read().settings.hook_secret;
    if (!m || typeof sec !== 'string' || m[1].length !== sec.length || [...m[1]].reduce((a, c, i) => a | (c.charCodeAt(0) ^ sec.charCodeAt(i)), 0) !== 0) return [404, 'not found'];
    const r = m[2] === 'stripe' ? await stripeHook(raw, headers['stripe-signature']) : await escrowHook(raw);
    return [r.status, r.status === 200 ? (r.handled ? 'ok' : 'ignored') : 'refused'];
  }

  // ---- the clock: polls and deadlines
  async function tick() {
    const s0 = read(), t = now(), st = s0.settings;
    // Stripe: with the key and no webhook (no public URL or secret), the sessions every 30 s.
    const key = market.market().setup?.stripe_key;
    const stripeOpen = Object.values(s0.invoices).some((r) => r.role === 'seller' && r.status === 'issued' && r.invoice.pay.some((p) => p.method === 'stripe'));
    if (stripeOpen && key && providers.stripe && !(st.public_url && st.stripe_whsec) && t - (s0.polled.stripe ?? 0) >= STRIPE_POLL_S) {
      locked((s) => { s.polled.stripe = t; });
      try { for (const x of await providers.stripe.sessions({ key, since: (s0.polled.stripe ?? t - 7 * DAY) - 3600 })) await stripeSession(x.payment_status === 'paid' ? 'checkout.session.completed' : 'none', x); } catch (e) { emit({ type: 'deal_poll_failed', provider: 'stripe', detail: e.message }); }
    }
    // The rate (xmr_rate_fetch, off by default): Kraken's public price, hourly; a failed read keeps the rate there was.
    if (st.xmr_rate_fetch === true && fetchFn && t - (s0.polled.rate ?? 0) >= RATE_POLL_S) {
      locked((s) => { s.polled.rate = t; });
      try {
        const cents = await fetchRate(fetchFn, setup()?.currency);
        locked((s) => { s.settings.xmr_rate = cents; s.settings.xmr_rate_at = t; s.settings.xmr_rate_source = 'kraken'; });
        emit({ type: 'deal_rate', cents });
      } catch (e) { emit({ type: 'deal_poll_failed', provider: 'rate', detail: e.message }); }
    }
    // Monero: an unpaid invoice's subaddress, as the keeper sees it (the --tx-notify path), every minute; the last
    // REQUOTE_WATCH replaced quotes of an unpaid order too (a payment sent within its quote still pays the order; xmrSeen
    // counts it at XMR_CONFIRMATIONS). A claim's tx proof asked again while it waits for its confirmations.
    if ((providers.monero?.seen || providers.monero?.check) && t - (s0.polled.monero ?? 0) >= MONERO_POLL_S) {
      locked((s) => { s.polled.monero = t; });
      for (const r of moneroWatch(s0)) {
        const mo = r.invoice.pay.find((p) => p.method === 'monero'), c = s0.deals[r.order]?.claim;
        try {
          const v = providers.monero.seen ? await providers.monero.seen({ addr: mo.addr, amount: mo.amount }) : null;
          if (v?.good) await xmrSeen(r.key, v, c?.invoice === r.key ? c : null, 'keeper');
          else if (c?.invoice === r.key && c.proof) await proofCheck(r.key);
        } catch {}
      }
    }
    // Escrow: the provider's state of each open transaction, every 60 s (no webhook needed).
    for (const d of Object.values(s0.deals)) {
      if (d.role !== 'seller' || !d.escrow || A.ENDED.has(d.state) || !providers.escrow?.status || t - (d.escrow.polled ?? 0) < ESCROW_POLL_S) continue;
      locked((s) => { s.deals[d.id].escrow.polled = t; });
      try { const ev = await providers.escrow.status({ tx: d.escrow.tx, key: st.escrow?.key ?? null }); if (ev) await escrowEvent(ev, d.escrow.tx); } catch (e) { emit({ type: 'deal_poll_failed', provider: 'escrow', detail: e.message }); }
    }
    // Hour rentals (the buyer): each paid block done at its end once its link was seen up; missed when it never came up within a day.
    for (const d of Object.values(read().deals)) {
      if (d.role !== 'buyer' || !rentalOf(d) || ['refused', 'draft', 'expired', 'missed', 'disputed'].includes(d.state)) continue;
      const s1 = read();
      for (const p of planOf(s1, d)) {
        const b = s1.deals[d.id].blocks?.[p.block] ?? {};
        if (b.done || b.missed) continue;
        if (b.up && t >= p.until) await blockDone(d.id, p);
        else if (!b.up && t > p.paid_at + A.UP_S) { await blockMissed(d.id, p); break; }
      }
    }
    for (const d of Object.values(read().deals)) {
      if (A.ENDED.has(d.state) || d.state === 'refused' || d.state === 'draft_order') continue;
      // Expired: nothing paid by the deadline.
      if (d.deadline !== null && t > d.deadline && A.canStep(d.settle, d.agreement !== null, d.state, 'expired')) {
        const x = locked((s) => { const y = s.deals[d.id]; A.step(y, 'expired', t); return bump(s, y); });
        line(x.peer, x.role === 'buyer' ? 'in' : 'out', 'order', x.id, 'Expired: not paid by the deadline');
        changed(x);
        continue;
      }
      // Missed: the buyer paid (or funded) and nothing came by the deadline.
      // A paid video session: held by call within its window (design/video-sale.md slice 5); no deadline's missed meanwhile.
      if (d.role === 'buyer' && d.deadline !== null && t > d.deadline && (d.state === 'paid' || d.state === 'funded') && !rentalOf(d) && !A.gateOf(d)) { await missed(d.id, 'deadline'); continue; }
      // A service's result: done after 7 days of silence.
      if (d.state === 'delivered' && d.ag?.body.deliverable.kind === 'result' && t - (d.delivered?.at ?? t) >= A.SILENCE_S) {
        const x = locked((s) => { const y = s.deals[d.id]; A.step(y, 'done', t); y.silent = true; return bump(s, y); });
        line(x.peer, x.role === 'buyer' ? 'out' : 'in', 'delivery', x.id, 'Done: 7 days without an answer');
        changed(x);
        await notifyDone(x);
      }
    }
    // invoice_net: 14 days past due and unpaid, that DID pays first from now on (a local mark, no signed fact).
    locked((s) => {
      for (const r of Object.values(s.invoices)) if (r.role === 'seller' && r.status === 'issued' && r.invoice.due !== null && s.deals[r.order]?.settle === 'invoice_net' && t > r.invoice.due + OVERDUE_S && !s.overdue[r.peer]) s.overdue[r.peer] = { invoice: r.invoice.id, at: t };
    });
    await deliverHooks();
  }

  /** The seller's invoices the Monero poll watches: issued ones, and the last REQUOTE_WATCH replaced quotes of an unpaid order. */
  function moneroWatch(s) {
    const mo = (r) => r.role === 'seller' && !r.twice && r.invoice.pay.some((p) => p.method === 'monero');
    const out = Object.values(s.invoices).filter((r) => mo(r) && r.status === 'issued');
    for (const d of Object.values(s.deals)) {
      if (d.role !== 'seller' || anyPaid(s, d)) continue;
      out.push(...Object.values(s.invoices).filter((r) => r.order === d.id && mo(r) && r.status === 'replaced' && r.block === undefined).sort((a, b) => b.at - a.at).slice(0, REQUOTE_WATCH));
    }
    return out;
  }
  // ---- reads
  // An invoice asking the difference (issue difference: its note says so, its one leg Monero): { gross } its Monero leg at
  // the quote's rate, in cents (the order's total stays total_gross).
  const differenceOf = (inv) => {
    const mo = inv.pay.length === 1 && inv.pay[0].method === 'monero' ? inv.pay[0] : null;
    if (!mo || !inv.rate || !DIFF_NOTE.test(inv.note ?? '')) return null;
    const g = (BigInt(mo.amount) * BigInt(inv.rate.cents) + 5n * 10n ** 11n) / 10n ** 12n;
    return { gross: String(g < BigInt(inv.total_gross) ? (g > 0n ? g : 1n) : BigInt(inv.total_gross)) };
  };
  const summary = (d) => ({ id: d.id, role: d.role, peer: d.peer, settle: d.settle, state: d.state, total_gross: d.total_gross, currency: d.currency, agreement: d.agreement, invoice: d.invoice, deadline: d.deadline, seq: d.seq });
  function view(id) {
    const s = read(), d = dealOf(s, id), r = d.invoice ? s.invoices[d.invoice] : null;
    const { release: rel, refund: _r, ...rest } = d, refunds = refundsOf(d);
    // refund: the newest (refunds: all, oldest first); refund_left: what may still be asked (what was paid less them).
    return { ...rest, again: d.again ? { ...d.again, key: undefined } : null, release: rel ? { ...rel, key: d.role === 'seller' ? rel.key : undefined } : null, name: nameOf(d.peer), chain: A.chainOf(d.settle, d.agreement !== null), gate: A.gateOf(d),
      refund: refunds.at(-1) ?? null, refunds, refund_left: r && paidNow(d) ? String(BigInt(r.invoice.total_gross) - refundedSum(d) > 0n ? BigInt(r.invoice.total_gross) - refundedSum(d) : 0n) : null,
      // xmr: a Monero payment seen and not yet counted (the seller's); twice: paid again after another invoice paid the order.
      // difference: an invoice asking the rest of a payment made to an expired price (its gross at the quote's rate); over: paid more than asked.
      invoice_doc: r ? { ...r.invoice, status: r.status, paid: r.paid, ...(r.xmr && { xmr: r.xmr }), ...(r.twice && { twice: r.twice }), ...(r.vat && { vat: r.vat }), ...(r.over && { over: r.over }), ...(differenceOf(r.invoice) && { difference: differenceOf(r.invoice) }) } : null, overdue: Boolean(s.overdue[d.peer]),
      // A video file's locked copy (the buyer): here once its bytes came; Download again open while againWhy says nothing.
      ...(d.copy && { copy: { ...d.copy, here: Boolean(s.files?.[d.copy.sealed_sha256]) } }),
      // A live stream's seat: paid, held until (unpaid), or lapsed (unpaid past SEAT_HOLD_S: no seat kept; paying may find it full).
      ...(d.ag?.body.deliverable.kind === 'stream' && { seat: seatOf(d, now()), seat_until: holdSince(d) + SEAT_HOLD_S }), ...(d.role === 'buyer' && d.ag?.body.deliverable.sha256 && { again_until: againWhy(d) === null ? paidAtOf(d) + AGAIN_S : null }) };
  }
  const since = (n) => (x) => (x.seq ?? 0) > (Number.isSafeInteger(n) ? n : 0);
  function orders({ since: n = 0, peer } = {}) {
    const s = read(), list = Object.values(s.deals).filter(since(n)).filter((d) => peer === undefined || d.peer === peer).sort((a, b) => a.seq - b.seq);
    return { orders: list.map((d) => view(d.id)), seq: s.seq, ...(peer !== undefined && { listings: listings({ peer }) }) };
  }
  function invoices({ since: n = 0 } = {}) {
    const s = read();
    return { invoices: Object.values(s.invoices).filter(since(n)).sort((a, b) => a.seq - b.seq).map((r) => ({ ...r.invoice, role: r.role, peer: r.peer, status: r.status, paid: r.paid, ...(r.replaced_by && { replaced_by: s.invoices[r.replaced_by]?.invoice.id ?? null }), ...(r.xmr && { xmr: r.xmr }), ...(r.twice && { twice: r.twice }), ...(r.over && { over: r.over }), seq: r.seq })), seq: s.seq };
  }
  function agreements({ since: n = 0 } = {}) {
    const s = read();
    return { agreements: Object.values(s.deals).filter((d) => d.ag && since(n)(d)).sort((a, b) => a.seq - b.seq).map((d) => ({ id: d.id, hash: d.agreement, role: d.role, peer: d.peer, state: d.state, signed_by_both: Boolean(d.ag.sigs.buyer), ...d.ag, seq: d.seq, fact: d.fact ?? null })), seq: s.seq };
  }
  function ubl(x) {
    const s = read(), r = s.invoices[invoiceKey(s, x)];
    // The seller's Peppol ID from its settings; the buyer's from the order (on the invoice, buyer.peppol).
    return I.ublOf(r.invoice, { endpoints: r.role === 'seller' ? { seller: s.settings.peppol } : {}, paid: r.paid?.method ?? null, card: r.paid?.card ?? null });
  }
  /**
   * The trust score's and rental's reader (market-facts.mjs makeFacts({ source })): factsOf this file. Its issue(): the next
   * invoice of an hour block (rental.mjs), issued like any invoice of the agreement's order.
   */
  const factsSource = Object.assign(() => factsOf(read(), me().original), { issue: (o) => issueBlock(o), block: (o) => rentalBlock(o) });
  /**
   * An hour block's link (rental.mjs round): the seller's side, { agreement, block, ran: true } at the block's end (the link
   * ran): the block delivered and done; the buyer's side, { agreement, up } each round: the order is a rental, and when up,
   * the block running now was seen up (tick then makes it done at its end, never missed). → { rental, block, up? } or null.
   */
  async function rentalBlock({ agreement, block = null, ran = false, up = false } = {}) {
    const s0 = read(), d0 = Object.values(s0.deals).find((x) => x.agreement === agreement && x.ag);
    if (!d0 || !hourOf(d0) || ['refused', 'draft', 'expired', 'missed', 'disputed'].includes(d0.state)) return null;
    const t = now(), plan = planOf(s0, d0);
    if (d0.role === 'seller') {
      const p = ran === true && plan.find((x) => x.block === block);
      if (!p || t < p.until || d0.blocks?.[p.block]?.done) return null;
      await blockDone(d0.id, p);
      return { rental: true, block: p.block, done: true };
    }
    const cur = plan.find((p) => p.from <= t && t < p.until) ?? plan.filter((p) => p.from <= t).at(-1) ?? null, seen = up === true && cur !== null;
    if (d0.rental === true && (!seen || d0.blocks?.[cur.block]?.up)) return { rental: true, block: cur?.block ?? null };
    locked((s) => { const y = s.deals[d0.id]; y.rental = true; if (seen) { y.blocks ??= {}; (y.blocks[cur.block] ??= {}).up = t; } bump(s, y); });
    return { rental: true, block: cur?.block ?? null, ...(seen && { up: true }) };
  }
  /** A block delivered by its link: kept; the order's chain walked to done (escrow to delivered: the provider pays out). */
  async function blockDone(id, p) {
    const t = now(), was = read().deals[id]?.state;
    const x = locked((s) => {
      const y = s.deals[id], b = ((y.blocks ??= {})[p.block] ??= {});
      if (b.done || b.missed) return null;
      Object.assign(b, { done: t, from: p.from, until: p.until, hours: p.hours });
      for (const to of ['released', 'delivered', 'done']) if (!(to === 'done' && y.settle === 'escrow') && A.canStep(y.settle, true, y.state, to)) { A.step(y, to, t); if (to === 'delivered') y.delivered = { at: t, match: true }; }
      return bump(s, y);
    });
    if (!x) return;
    line(x.peer, x.role === 'buyer' ? 'in' : 'out', 'delivery', id, `Done: ${p.hours} h, the link ran (block ${p.block + 1})`);
    changed(x);
    if (x.state === 'done' && was !== 'done') await notifyDone(x);
  }
  /** A block whose link never came up (the buyer): missed; the order's state too while it can be (else the fact alone). */
  async function blockMissed(id, p) {
    const t = now(), d = read().deals[id];
    locked((s) => { ((s.deals[id].blocks ??= {})[p.block] ??= {}).missed = t; });
    if (A.canStep(d.settle, true, d.state, 'missed')) { await missed(id, 'link'); return; }
    const who = me(), proof = d.paid?.receipt ?? (d.claim ? { method: d.claim.method, ref: d.claim.ref } : null);
    if (!proof) return;
    const fact = A.signed(who.id, A.missedBody({ did: who.original, agreement: d.agreement, proof, iat: t }));
    const x = locked((s) => { const y = s.deals[id]; y.blocks[p.block].fact = fact; notify(s, 'delivery.missed', { ...summary(y), why: 'link', block: p.block }); return bump(s, y); });
    await send(x.peer, { id, fact }, FACT_LABEL);
    line(x.peer, 'in', 'delivery', id, `The link did not come up within 24 hours · recorded (block ${p.block + 1})`);
    changed(x);
    void deliverHooks();
  }
  /**
   * An hour agreement's next block (rental.mjs, the block rule): an invoice for qty hours of the agreement's entry at the
   * agreement's price, on the same order, sent like any invoice; its record keeps the block number. → the invoice's record.
   */
  async function issueBlock({ agreement, entry, qty, block }) {
    const d = Object.values(read().deals).find((x) => x.role === 'seller' && x.agreement === agreement);
    if (!d) fail('market_order_unknown', 'no agreement of yours by that hash');
    if (d.ag.body.entry !== entry || d.lines[0]?.unit !== 'hour' || !Number.isSafeInteger(qty) || qty < 1 || qty > I.QTY_MAX || !Number.isSafeInteger(block) || block < 1) fail('market_order', 'a block: an hour entry of the agreement, qty and block whole numbers');
    if (['refused', 'draft', 'expired', 'missed', 'disputed'].includes(d.state)) fail('market_state', `${d.state}: no further block`);
    return issue(d.id, { block, qty });
  }
  return {
    factsSource, path, settings, setSettings, setUsedOf: (fn) => { usedOf = typeof fn === 'function' ? fn : null; }, webhooks, addWebhook, removeWebhook, order, confirm, take, invoice: issue, requote, again, offer, listings, refund, refunded, paid, claim, sign, deliver, ship, received, accept, release, tick,
    declineRefund, withdrawRefund, extend, held, sessionMissed: (id) => missed(id, 'session'),
    stripeHook, escrowHook, hook, orders, invoices, agreements, view, ubl, read, hookSecret: () => read().settings.hook_secret ?? null,
  };
}

/**
 * The orders of a deals file (its parsed <base>.deals.json; original: this identity's original DID) in the shape the trust
 * score and rental read (market-facts.mjs): agreements, invoices and facts keyed by SHA-256 of their JCS.
 *   agreements  { body, sigs, bundles, status, order, at, paid_at?, accepted?, blocks? }   status: the deal's state (§7's words);
 *               accepted: the buyer's signed sigelo-accepted/0 (a service's result accepted), not a sigelo-fact/0;
 *               blocks: an hour rental's [{ block, up?, done?, missed? }] (unix seconds), each done block counted in trust D
 *   invoices    { agreement, status, state, order, iat, title, lines: [{ entry, qty }], seller, buyer, paid_at?, block? }
 *               status: "paid", "expired" (its order expired unpaid) or "invoiced"; state: its order's (goods have no
 *               agreement: their invoices are their orders)
 *   facts       { body, sig, bundle }   the buyer's missed facts
 */
export function factsOf(s, original) {
  const agreements = {}, invoices = {}, facts = {};
  for (const d of Object.values(s?.deals ?? {})) {
    const blocks = isObj(d.blocks) ? Object.entries(d.blocks).map(([n, b]) => ({ block: Number(n), ...Object.fromEntries(['up', 'done', 'missed'].filter((k) => Number.isSafeInteger(b?.[k])).map((k) => [k, b[k]])) })).sort((a, b) => a.block - b.block) : null;
    if (d.ag) agreements[d.agreement] = { body: d.ag.body, sigs: d.ag.sigs, status: d.state, bundles: d.ag.bundles, order: d.id, at: d.at, ...(Number.isSafeInteger(d.paid?.at) && { paid_at: d.paid.at }), ...(d.accepted && { accepted: d.accepted }), ...(blocks && { blocks }) };
    for (const x of [d.fact, ...Object.values(isObj(d.blocks) ? d.blocks : {}).map((b) => b?.fact)]) if (x) facts[A.hashOf(x.body)] = { body: x.body, sig: x.sig, bundle: x.bundle };
  }
  for (const r of Object.values(s?.invoices ?? {})) {
    const d = s.deals?.[r.order], who = d ? (d.role === 'seller' ? { seller: original, buyer: d.peer } : { seller: d.peer, buyer: original }) : {};
    const status = r.status === 'paid' ? 'paid' : d?.state === 'expired' ? 'expired' : 'invoiced';
    invoices[A.hashOf(r.invoice)] = { agreement: r.invoice.agreement, status, state: d?.state ?? null, order: r.order, iat: r.invoice.iat, title: r.invoice.lines[0]?.title ?? null,
      lines: r.invoice.lines.map((l) => ({ entry: l.entry, qty: l.qty })), ...who, ...(Number.isSafeInteger(r.paid?.at) && { paid_at: r.paid.at }), ...(Number.isSafeInteger(r.block) && { block: r.block }) };
  }
  return { agreements, invoices, facts };
}

/**
 * What an agent may not do alone (design/video-sale.md §5): pay, mark or decline a refund, ask one, change the payment
 * settings (the Monero rate is a price), Mark paid (it signs a receipt and releases a file: a payment counts by itself only
 * through a checked Monero proof or a provider), sign an agreement (a promise to pay), claim a payment (say how an invoice
 * was paid). Its operator does these in the app or the CLI. Calls are refused to
 * agents elsewhere (page.mjs callable); prices are the operator's in the catalog. An agent's verbs come as "agent:<verb>"
 * (the MCP tools' runOp "deal.agent:<verb>"): these are refused with market_agent here, the rest run as the operator's.
 */
export const AGENT_MAY_NOT = new Map([
  ['refund', 'a refund is your operator\'s to ask'], ['refunded', 'a refund is your operator\'s to pay and mark'], ['set', 'payment settings and the Monero rate are your operator\'s'],
  ['paid', 'Mark paid is your operator\'s: a Monero payment counts by its checked proof, the others by the provider or your operator'],
  ['sign', 'signing an agreement (a promise to pay) is your operator\'s'], ['claim', 'saying how an invoice was paid is your operator\'s'],
  ['decline', 'declining a refund is your operator\'s'], ['withdraw', 'withdrawing a refund is your operator\'s'],
]);
/** The payment terms an agent's order stays a draft on (runDeal "agent:order"). */
export const AGENT_TERMS = new Set(['on_delivery', 'invoice_net']);
/** A deal verb by name (a CLI beside a watcher asks it: market.mjs runOp "deal.<verb>"; an agent's "deal.agent:<verb>"). */
export function runDeal(D, op, o = {}) {
  if (typeof op === 'string' && op.startsWith('agent:')) {
    op = op.slice(6);
    if (AGENT_MAY_NOT.has(op)) throw new MsgError('market_agent', `not for an agent: ${AGENT_MAY_NOT.get(op)}`);
    // A buyer's VAT number accepted (no VAT on the invoice) is a tax decision: the operator's, after checking it in VIES.
    if (op === 'invoice' && o?.vat === 'reverse') throw new MsgError('market_agent', 'not for an agent: accepting a VAT number (reverse charge) is your operator\'s, checked in VIES');
    // An order on payment terms (cash on delivery, an invoice due later) is a promise to pay, like signing: a draft only, sent by the operator.
    if (op === 'order' && o?.draft === false && AGENT_TERMS.has(o?.settle)) throw new MsgError('market_agent', `not for an agent: an order on ${o.settle} terms promises to pay; leave it as a draft for your operator to send`);
  }
  switch (op) {
    case 'sessions': return { sessions: D.orders().orders.filter((x) => x.gate).map((x) => ({ id: x.id, role: x.role, peer: x.peer, name: x.name, state: x.state, gate: x.gate, refund: x.refund ? { status: x.refund.status, total_gross: x.refund.invoice.total_gross } : null, refund_left: x.refund_left })) };
    case 'orders': return D.orders(o);
    case 'order': return D.order({ ...o, draft: o.draft !== false });
    case 'invoices': return D.invoices(o);
    case 'agreements': return D.agreements(o);
    case 'invoice': return D.invoice(o.order, { dryRun: o.dry_run === true, ...(o.vat !== undefined && { vat: o.vat }), ...(o.difference === true && { difference: true }) });
    case 'requote': return D.requote(o.order);
    case 'again': return D.again(o.order);
    case 'offer': return D.offer(o.to, o.entry);
    case 'refund': return D.refund(o.order, o);
    case 'refunded': return D.refunded(o.order, o);
    case 'paid': return D.paid(o.invoice, o);
    case 'claim': return D.claim(o.invoice, o);
    case 'decline': return D.declineRefund(o.order, o);
    case 'withdraw': return D.withdrawRefund(o.order);
    case 'sign': return D.sign(o.order);
    case 'deliver': return D.deliver(o.order, o.file);
    case 'ship': return D.ship(o.order, o);
    case 'ubl': return { xml: D.ubl(o.invoice) };
    case 'settings': return D.settings();
    case 'set': return D.setSettings(o);
  }
  throw new MsgError('market_op', `no deal verb ${JSON.stringify(op)}`);
}

/** Stripe's webhook signature (docs.stripe.com/webhooks "verify manually"): t=<unix>,v1=<hex HMAC-SHA256(secret, t.raw)>. */
export function stripeSigOk(raw, header, secret, nowS, tolerance = STRIPE_TOLERANCE_S) {
  const parts = String(header ?? '').split(',').map((p) => p.trim().split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]), v1 = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!Number.isSafeInteger(t) || Math.abs(nowS - t) > tolerance || !v1.length) return false;
  const want = hex(hmac(sha256, utf8ToBytes(secret), utf8ToBytes(`${t}.${raw}`)));
  return v1.some((v) => v.length === want.length && [...v].reduce((a, c, i) => a | (c.charCodeAt(0) ^ want.charCodeAt(i)), 0) === 0);
}
/** A Stripe-Signature header for a body (the tests', and the dry run's). */
export const stripeSign = (raw, secret, t) => `t=${t},v1=${hex(hmac(sha256, utf8ToBytes(secret), utf8ToBytes(`${t}.${raw}`)))}`;

// ---------------------------------------------------------------- providers: the interfaces, stubs over fixtures, live clients
// Nothing here was called against a live service from this tree: the live clients follow the providers' documentation
// (design/market.md sources 3 to 6, 10), the stubs answer from fixtures in that documented shape (fixtures/market-pay/).

/**
 * Stripe over a fixture: { sessions: [checkout.session objects], payment_intents?: { id: payment_intent } }; sessions()
 * answers those created since; card() a payment_intent as recorded (null: none).
 */
export function stubStripe(fixture) {
  return { dry: true, sessions: async ({ since = 0 } = {}) => (fixture.sessions ?? []).filter((x) => (x.created ?? 0) >= since), card: async ({ payment_intent }) => fixture.payment_intents?.[payment_intent] ?? null };
}
/**
 * Stripe live: GET /v1/checkout/sessions (the key's account, newest 100 since a time, each payment_intent with its
 * latest_charge expanded: the card's brand and last 4); card(): GET /v1/payment_intents/:id with latest_charge. Not
 * exercised here.
 */
export function liveStripe({ fetch: f = globalThis.fetch }) {
  const get = async (key, path) => {
    const r = await f(`https://api.stripe.com/v1/${path}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout?.(15000) });
    if (!r.ok) throw new MsgError('stripe', `HTTP ${r.status}`);
    return r.json();
  };
  return {
    sessions: async ({ key, since }) => (await get(key, `checkout/sessions?limit=100&created[gte]=${Number(since) | 0}&expand[]=data.payment_intent.latest_charge`)).data ?? [],
    card: async ({ key, payment_intent }) => (/^pi_[A-Za-z0-9]{1,200}$/.test(String(payment_intent)) ? get(key, `payment_intents/${payment_intent}?expand[]=latest_charge`) : null),
  };
}
/** An escrow service over a fixture: open() gives the fixture's next transaction; status(tx) its scripted state. */
export function stubEscrow(fixture) {
  const st = new Map();
  let n = 0;
  return {
    dry: true,
    open: async ({ amount, currency }) => { const tx = `${fixture.tx_prefix ?? 'stub-'}${++n}`; st.set(tx, null); return { tx, url: `${fixture.url ?? 'https://www.escrow.com/transaction/'}${tx}`, amount, currency }; },
    status: async ({ tx }) => st.get(tx) ?? null,
    /** The tests' hand on it: the provider's next state for a transaction (payment_received, payment_disbursed, dispute). */
    set: (tx, ev) => st.set(tx, ev),
  };
}
/**
 * Monero over the keeper's wallet: invoice() signs a SPEC §6.3 invoice for a fresh subaddress (the agent's, injected:
 * apps/agent sigelo-agent-watch.ts); check() asks monero-wallet-rpc check_tx_proof (docs.getmonero.org wallet RPC), or
 * check_tx_key for a transaction key (64 hex digits a key, more with a payment's additional keys: what Cake Wallet and
 * Monerujo show of a payment); seen() lists incoming transfers to the subaddress (get_transfers, the keeper's
 * --tx-notify view).
 */
export const TX_KEY_RE = /^(?:[0-9a-fA-F]{64}){1,16}$/;
export function moneroRpc({ url, login = null, fetch: f = globalThis.fetch, invoice, account = 0 }) {
  let nc = 0;
  const call = async (method, params) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: '0', method, params }), u = new URL('/json_rpc', url);
    let r = await f(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    if (r.status === 401 && login) {
      const ch = r.headers.get('www-authenticate') ?? '', field = (k) => new RegExp(`${k}="?([^",]*)"?`).exec(ch)?.[1] ?? '';
      const [user, pass] = [login.slice(0, login.indexOf(':')), login.slice(login.indexOf(':') + 1)], H = (s) => hex(md5(utf8ToBytes(s)));
      const cnonce = hex(randomBytes(8)), n = String(++nc).padStart(8, '0');
      const resp = H([H(`${user}:${field('realm')}:${pass}`), field('nonce'), n, cnonce, 'auth', H('POST:/json_rpc')].join(':'));
      r = await f(u, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Digest username="${user}", realm="${field('realm')}", nonce="${field('nonce')}", uri="/json_rpc", qop=auth, nc=${n}, cnonce="${cnonce}", response="${resp}", algorithm=MD5` }, body });
    }
    const j = await r.json();
    if (j.error) throw new MsgError('monero_rpc', `${method}: ${j.error.message}`);
    return j.result;
  };
  return {
    invoice,
    check: async ({ addr, txid, proof, message }) => {
      if (!proof) return { good: false };
      // A transaction key: what it sent to this address (no message binds it: the invoice's subaddress is its own).
      const x = TX_KEY_RE.test(proof) ? await call('check_tx_key', { txid, tx_key: proof, address: addr }).then((k) => ({ ...k, good: BigInt(k.received ?? 0) > 0n }))
        : await call('check_tx_proof', { txid, address: addr, message, signature: proof });
      // check_tx_proof names no unlock time: the wallet's own record of the transfer does (unknown: null, not counted yet).
      let tr = null;
      try { tr = (await call('get_transfer_by_txid', { txid, account_index: account })).transfer ?? null; } catch {}
      return { good: x.good === true, received: String(x.received ?? 0), confirmations: x.confirmations ?? 0, in_pool: x.in_pool === true, unlock_time: tr?.unlock_time ?? null, locked: tr?.locked === true, timestamp: tr?.timestamp ?? null };
    },
    // seen: each incoming transfer with what counting needs (settle.mjs xmrOf): confirmations, unlock_time, locked,
    // timestamp; the pool's marked pool (0 confirmations, never counted).
    seen: async ({ addr }) => {
      const idx = await call('get_address_index', { address: addr });
      const x = await call('get_transfers', { in: true, pool: true, account_index: idx.index?.major ?? account, subaddr_indices: [idx.index?.minor ?? 0] });
      const one = (t, pool) => ({ txid: t.txid ?? null, amount: String(t.amount ?? 0), confirmations: pool ? 0 : t.confirmations ?? 0, unlock_time: t.unlock_time ?? null, locked: t.locked === true, timestamp: t.timestamp ?? null, pool });
      const transfers = [...(x.in ?? []).map((t) => one(t, false)), ...(x.pool ?? []).map((t) => one(t, true))];
      return { good: transfers.length > 0, received: String(transfers.reduce((a, t) => a + BigInt(t.amount), 0n)), txid: transfers[0]?.txid ?? null, transfers };
    },
  };
}
/** Monero over a fixture: answers check_tx_proof and get_transfers as recorded per txid / address. */
export function stubMonero(fixture, invoice) {
  return {
    dry: true, invoice,
    // As the wallet would: the proof (or the tx key) is the one recorded for that txid, or it does not check.
    check: async ({ txid, proof }) => { const x = fixture.check_tx_proof?.[txid]; return x && proof && (proof === fixture.tx_proof || (fixture.tx_key && proof === fixture.tx_key)) ? { good: x.good, received: String(x.received), confirmations: x.confirmations, in_pool: x.in_pool === true, unlock_time: x.unlock_time ?? 0, locked: x.locked === true, timestamp: x.timestamp ?? null } : { good: false }; },
    seen: async ({ addr }) => { const x = fixture.transfers?.[addr]; return x ? { good: true, received: String(x.amount), txid: x.txid, transfers: [{ txid: x.txid, amount: String(x.amount), confirmations: x.confirmations ?? 0, unlock_time: x.unlock_time ?? 0, locked: x.locked === true, timestamp: x.timestamp ?? null, pool: x.pool === true }] } : { good: false }; },
  };
}
