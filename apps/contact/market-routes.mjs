// SPDX-License-Identifier: AGPL-3.0-only
// The page's market routes (apps/agent/UI-API.md "Market"; market.mjs over the page's carrier). No UI here: the routes
// the app's Market tab, editor and search build on. Refusals by check: a field or a code wrong → 400; an entry or a
// request unknown → 404; the rest (setup missing, the notice, the relay's refusals) → 409.
import { centsOf, checkHours, DIGITAL_MAX } from './catalog.mjs';
import { coverOf } from './market.mjs';
import * as U from './unspsc.mjs';
import { vatOf } from './vat.mjs';
import { EU, vatIdOf } from './vatid.mjs';

const BAD = new Set(['body', 'market_catalog', 'market_cat', 'market_price', 'market_hours', 'market_asset', 'market_cover', 'market_search', 'market_answer', 'market_listing', 'market_settle', 'market_entry', 'market_match', 'market_hidden']);
const UNKNOWN = new Set(['market_entry_unknown', 'market_request_unknown']);
const SETUP_KEYS = ['name', 'country', 'vat_id', 'currency', 'hours', 'lang', 'monero', 'stripe_link', 'stripe_key', 'coin', 'bank'];
// A plain loop into one preallocated array: Uint8Array.from over atob allocated ~40 bytes per byte (a 64 MiB file
// needs the browser too, so no Buffer; Uint8Array.fromBase64 is not in Node 24).
const unb64 = (t) => { const b = atob(t), out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; };
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };

/** M: makeMarket's; serial, refuse, changed: the page's. → { 'METHOD /api/market/…': route }. */
export function marketRoutes({ M, serial, refuse, changed }) {
  const call = async (fn) => {
    try { const r = await fn(); changed(); return r; } catch (e) {
      if (e.check !== undefined && e.status === undefined) e.status = BAD.has(e.check) ? 400 : UNKNOWN.has(e.check) ? 404 : 409;
      throw e;
    }
  };
  const w = (fn) => (b, q) => serial(() => call(() => fn(b, q)));
  const r = (fn) => (b, q) => call(() => fn(b, q));
  const str = (b, k) => (typeof b[k] === 'string' && b[k] !== '' ? b[k] : refuse(400, 'body', `${k}: a string`));
  // An entry as the editor sends it: gross in cents ("1890"), or price as typed ("18.90"); the same for a want's max.
  const entryOf = (b) => {
    const { price, price_max: pm, ...e } = b;
    if (price !== undefined) e.gross = centsOf(price);
    if (pm !== undefined) e.gross_max = centsOf(pm);
    return e;
  };
  const view = () => {
    const c = M.catalog();
    // vat_std: the seller's country's standard rate (vat.mjs), the editor's default; null: none known, the seller types it.
    const setup = M.settings();
    // visibility: the catalog's default for a new entry (public when none is set: a listing exists to be found).
    return { catalog: c?.catalog ?? null, setup, vat_std: vatOf(setup?.country), visibility: c?.catalog?.visibility ?? 'public', ...M.status() };
  };
  const bytesOf = (b, max) => {
    if (typeof b['data'] !== 'string' || b['data'].length > Math.ceil(max / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b['data'])) refuse(400, 'market_asset', `data: base64 of at most ${max >= 1024 * 1024 ? `${max / 1024 / 1024} MB` : `${max / 1024} KB`}`);
    return unb64(b['data']);
  };
  return {
    'GET /api/market/catalog': r(() => view()),
    // The seller's setup (market setup): the fields given replace those kept; the catalog follows (name, country, hours, lang).
    // visibility: the catalog's default for entries without their own `vis` (public, contacts, private).
    'PUT /api/market/catalog': w((b) => {
      const { visibility, ...rest } = b;
      for (const k of Object.keys(rest)) if (!SETUP_KEYS.includes(k)) refuse(400, 'body', `${k}: not a setting (${SETUP_KEYS.join(', ')}, visibility)`);
      const kept = M.market().setup ?? {};
      if (rest['hours'] !== undefined && rest['hours'] !== null) checkHours(rest['hours']);
      if (Object.keys(rest).length) M.setup({ ...kept, ...rest });
      if (visibility !== undefined) M.setCatalog({ visibility });
      return view();
    }),
    'POST /api/market/entries': w((b) => M.addEntry(entryOf(b))),
    'PUT /api/market/entries/:id': w((b, q) => M.updateEntry(q.get('id'), entryOf(b))),
    'DELETE /api/market/entries/:id': w((_, q) => M.removeEntry(q.get('id'))),
    // A public code for one listing (design/video-sale.md slice 4): made once (Pro at the relay), kept; Stop revokes it.
    // A pairing by it gets that listing's card in the new chat (the page's paired event, settle.mjs offer).
    'GET /api/market/codes': r(() => ({ codes: M.listingCodes() })),
    'POST /api/market/entries/:id/code': w((b, q) => M.listingCode(q.get('id'), { ...(Number.isSafeInteger(b['cap']) && { cap: b['cap'] }) })),
    'DELETE /api/market/entries/:id/code': w((_, q) => M.stopListingCode(q.get('id'))),
    // A picture or clip for an entry, kept by its hash (then named in the entry's gallery, media or stickers); cover: true
    // makes the inline cover instead (≤ 24 KB, kept in the entry itself), answered for the entry's `cover`; digital: true
    // keeps a digital file of any type (≤ 64 MB a catalog), named in the entry's `digital`, never served by the ask.
    'POST /api/market/assets': w((b) => {
      if (b['cover'] === true) return { cover: coverOf(bytesOf(b, 24 * 1024), typeof b['name'] === 'string' ? b['name'] : 'cover') };
      if (b['digital'] === true) return M.putAsset(bytesOf(b, DIGITAL_MAX), str(b, 'type'), { digital: true });
      return M.putAsset(bytesOf(b, 2 * 1024 * 1024), str(b, 'type'));
    }),
    // digital: a file for sale (its bytes are what a buyer pays for): a remote control of the read or chat scope gets 403
    // for it (sigelo-agent-remote.ts remoteCall); pictures and clips, and other sellers' fetched assets, are never digital.
    'GET /api/market/assets': r((_, q) => {
      const h = q.get('sha256') ?? '', x = M.asset(h);
      if (!x) refuse(404, 'market_asset', 'no such asset here: fetch it first (POST /api/market/fetch)');
      return { sha256: h, size: x.length, ...(M.market?.()?.assets?.[h]?.digital === true && { digital: true }), data: b64(x) };
    }),
    // A seller's catalog afresh (listing: its ask topic), or its assets by hash (want), checked and kept.
    'POST /api/market/fetch': w((b) => M.fetch(str(b, 'listing'), { ...(b['want'] !== undefined && { want: Array.isArray(b['want']) ? b['want'] : refuse(400, 'body', 'want: [sha256]') }) })),
    'POST /api/market/publish': w((b) => M.publish({ notice: b['notice'] === true })),
    'POST /api/market/unpublish': w(() => M.unpublish()),
    // Synchronous, at most 20 s: the sellers that answered by then.
    'GET /api/market/search': r((_, q) => M.search({ q: q.get('q') ?? '', ...(q.get('cat') ? { cat: q.get('cat') } : {}), kind: q.get('kind') || 'offer' })),
    'POST /api/market/request': w((b) => M.request({ listing: str(b, 'listing'), entry: str(b, 'entry'), ...(b['gross'] !== undefined && { gross: String(b['gross']) }), ...(b['settle'] !== undefined && { settle: b['settle'] }) })),
    'GET /api/market/requests': r((_, q) => (q.get('sent') === '1' ? { sent: M.sent() } : { requests: M.requests() })),
    'POST /api/market/requests/answer': w((b) => M.answer(str(b, 'id'), str(b, 'answer'))),
    // The daily match (design/market.md §4): the cards and the day's scan; Dismiss for good; Check now (the brake holds).
    'GET /api/market/matches': r(() => M.matches()),
    'POST /api/market/matches/dismiss': w((b) => M.dismiss(typeof b['key'] === 'string' ? b['key'] : { did: str(b, 'did'), entry: str(b, 'entry'), rev: str(b, 'rev') })),
    'POST /api/market/matches/scan': r(() => M.scanNow()),
    // Hidden (MARKET.md "Hidden"): a listing ({did, entry}) or a seller ({did}) out of the cards and Search until undone.
    'GET /api/market/hidden': r(() => M.hidden()),
    'POST /api/market/hidden': w((b) => M.hide({ did: b['did'], ...(b['entry'] !== undefined && { entry: b['entry'] }) })),
    'DELETE /api/market/hidden': w((b, q) => M.unhide({ did: b['did'] ?? q.get('did'), ...((b['entry'] ?? q.get('entry')) && { entry: b['entry'] ?? q.get('entry') }) })),
    // A VAT number checked on this device (vatid.mjs: format and check digit; nobody asked): { id, country, valid, eu, why? }.
    'GET /api/market/vat-id': r((_, q) => { const x = vatIdOf(q.get('id') ?? ''); return { ...x, eu: EU.includes(x.country) }; }),
    'GET /api/market/notice': r(() => M.notice()),
    'POST /api/market/notice/ack': w(() => M.ackNotice()),
    'GET /api/market/taxonomy': r((_, q) => {
      // under: the code (its label) and the labelled codes one level below it (Not my criteria narrows a want to one of them).
      if (q.get('under')) { const c = U.checkCode(q.get('under')); return { code: { code: c, label: U.labelOf(c), level: U.levelOf(c) }, codes: U.narrower(c), note: U.NOTE }; }
      const t = q.get('q') ?? '';
      return { codes: t.trim() === '' ? U.SEGMENTS.map((s) => ({ code: `unspsc:${s.segment}000000`, label: s.label, level: 'segment' })) : U.search(t), note: U.NOTE };
    }),
  };
}

// ---- Orders, invoices, agreements (UI-API.md "Market: orders and invoices"; settle.mjs over the page's carrier). An id in the
// path: an order's (16 hex; an agreement's routes take its order's id or its SHA-256), an invoice's number (INV-…) or nonce,
// a webhook's. Refusals: a field wrong → 400; an order, invoice or webhook unknown → 404; a step out of turn and the rest → 409.
const DEAL_BAD = new Set(['body', 'market_order', 'market_settle', 'file_too_large']);
const DEAL_UNKNOWN = new Set(['market_order_unknown', 'market_invoice_unknown', 'market_webhook_unknown', 'market_entry_unknown']);
/** D: makeDeals's; serial, refuse, changed: the page's. → { 'METHOD /api/market/…': route }. */
export function dealRoutes({ D, serial, refuse, changed }) {
  const call = async (fn) => {
    try { const r = await fn(); changed(); return r; } catch (e) {
      if (e.check !== undefined && e.status === undefined) e.status = DEAL_BAD.has(e.check) ? 400 : DEAL_UNKNOWN.has(e.check) ? 404 : 409;
      throw e;
    }
  };
  const w = (fn) => (b, q) => serial(() => call(() => fn(b ?? {}, q)));
  const r = (fn) => (b, q) => call(() => fn(b ?? {}, q));
  const since = (q) => { const n = Number(q.get('since') ?? 0); return Number.isSafeInteger(n) && n >= 0 ? n : refuse(400, 'body', 'since: a sequence number (the last answer\'s seq)'); };
  // An agreement by its order's id or its hash.
  const orderOf = (x) => (/^[0-9a-f]{64}$/.test(x) ? D.agreements().agreements.find((a) => a.hash === x)?.id ?? refuse(404, 'market_order_unknown', 'no agreement by that hash') : x);
  return {
    'GET /api/market/orders': r((_, q) => D.orders({ since: since(q), ...(q.get('contact') && { peer: q.get('contact') }) })),
    // The buyer's draft (Confirm order sends it): lines as the entry showed them; the seller's invoice is what counts.
    'POST /api/market/orders': w((b) => D.order({ to: typeof b['contact'] === 'string' ? b['contact'] : refuse(400, 'body', 'contact: the seller (a contact)'), lines: b['lines'], settle: b['settle'] ?? 'prepay',
      ...(typeof b['listing'] === 'string' && { listing: b['listing'] }), ...(b['buyer'] !== undefined && { buyer: b['buyer'] }), ...(b['ahead'] === false && { ahead: false }) })),
    'POST /api/market/orders/:id/confirm': w((_, q) => D.confirm(q.get('id'))),
    // vat: the seller's word on a buyer's VAT number held (reverse | charge); difference: the rest asked after a payment to an expired price.
    'POST /api/market/orders/:id/invoice': w((b, q) => D.invoice(q.get('id'), { dryRun: b['dry_run'] === true, ...(b['vat'] !== undefined && { vat: b['vat'] }), ...(b['difference'] === true && { difference: true }) })),
    'POST /api/market/orders/:id/shipped': w((b, q) => D.ship(q.get('id'), { ...(b['carrier'] !== undefined && { carrier: b['carrier'] }), ...(b['tracking'] !== undefined && { tracking: b['tracking'] }) })),
    'POST /api/market/orders/:id/received': w((_, q) => D.received(q.get('id'))),
    // The buyer: a Monero quote past its 15 minutes; the seller's app answers with a new invoice at its rate now.
    'POST /api/market/orders/:id/requote': w((_, q) => D.requote(q.get('id'))),
    // The buyer: Download again, a paid file within 30 days of payment (the seller's device re-seals it; both online).
    'POST /api/market/orders/:id/again': w((_, q) => D.again(q.get('id'))),
    // A refund (design/video-sale.md §3): the buyer's refund invoice ({ amount?, used_s?, pay }); the seller's Mark refunded.
    'POST /api/market/orders/:id/refund': w((b, q) => D.refund(q.get('id'), { ...(b['amount'] !== undefined && { amount: String(b['amount']) }), ...(Number.isSafeInteger(b['used_s']) && { used_s: b['used_s'] }), pay: b['pay'] })),
    'POST /api/market/orders/:id/refunded': w((b, q) => D.refunded(q.get('id'), { method: b['method'], ref: b['ref'] })),
    // The seller declines a refund asked ({ why }): sent to the buyer, the request closed at both sides.
    'POST /api/market/orders/:id/decline': w((b, q) => D.declineRefund(q.get('id'), { why: b['why'] })),
    // The buyer withdraws a refund it asked, while the seller has not answered: closed at both sides.
    'POST /api/market/orders/:id/withdraw': w((_, q) => D.withdrawRefund(q.get('id'))),
    // The seller: one listing's card into a contact's chat (Book, Buy or Order on it there).
    'POST /api/market/listings/:id/send': w((b, q) => D.offer(typeof b['contact'] === 'string' ? b['contact'] : refuse(400, 'body', 'contact: a contact\'s DID'), q.get('id'))),
    'GET /api/market/invoices': r((_, q) => D.invoices({ since: since(q) })),
    // Peppol BIS Billing 3.0 UBL: the page's listener answers it as application/xml (raw).
    'GET /api/market/invoices/:id.xml': r((_, q) => ({ raw: true, type: 'application/xml', body: D.ubl(q.get('id')) })),
    'POST /api/market/invoices/:id/paid': w((b, q) => D.paid(q.get('id'), { method: b['method'], ref: b['ref'] })),
    'POST /api/market/invoices/:id/claim': w((b, q) => D.claim(q.get('id'), { method: b['method'], ref: b['ref'], ...(b['proof'] !== undefined && { proof: b['proof'] }) })),
    'GET /api/market/agreements': r((_, q) => D.agreements({ since: since(q) })),
    'POST /api/market/agreements/:id/sign': w((_, q) => D.sign(orderOf(q.get('id')))),
    'POST /api/market/agreements/:id/accept': w((_, q) => D.accept(orderOf(q.get('id')))),
    // A service's result, or a file by hand: base64 of at most 8 MiB (the file lane).
    'POST /api/market/agreements/:id/deliver': w((b, q) => {
      if (typeof b['name'] !== 'string' || b['name'] === '' || b['name'].length > 200) refuse(400, 'body', 'name: the file\'s name');
      if (typeof b['data'] !== 'string' || b['data'].length > Math.ceil((8 * 1024 * 1024) / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b['data'])) refuse(400, 'body', 'data: base64 of at most 8 MB');
      return D.deliver(orderOf(q.get('id')), { bytes: unb64(b['data']), name: b['name'] });
    }),
    'GET /api/market/pay': r(() => D.settings()),
    'PUT /api/market/pay': w((b) => D.setSettings(b)),
    'GET /api/market/webhooks': r(() => ({ webhooks: D.webhooks() })),
    'POST /api/market/webhooks': w((b) => D.addWebhook({ url: b['url'], events: b['events'] })),
    'DELETE /api/market/webhooks/:id': w((_, q) => D.removeWebhook(q.get('id'))),
  };
}
