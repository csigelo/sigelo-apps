// SPDX-License-Identifier: AGPL-3.0-only
// The page's market routes (apps/agent/UI-API.md "Market"; market.mjs over the page's carrier). No UI here: the routes
// the app's Market tab, editor and search build on. Refusals by check: a field or a code wrong → 400; an entry or a
// request unknown → 404; the rest (setup missing, the notice, the relay's refusals) → 409.
import { centsOf, checkHours, DIGITAL_MAX } from './catalog.mjs';
import { coverOf } from './market.mjs';
import * as U from './unspsc.mjs';
import { vatOf } from './vat.mjs';

const BAD = new Set(['body', 'market_catalog', 'market_cat', 'market_price', 'market_hours', 'market_asset', 'market_cover', 'market_search', 'market_answer', 'market_listing', 'market_settle', 'market_entry']);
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
    return { catalog: c?.catalog ?? null, setup, vat_std: vatOf(setup?.country), ...M.status() };
  };
  const bytesOf = (b, max) => {
    if (typeof b['data'] !== 'string' || b['data'].length > Math.ceil(max / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b['data'])) refuse(400, 'market_asset', `data: base64 of at most ${max >= 1024 * 1024 ? `${max / 1024 / 1024} MB` : `${max / 1024} KB`}`);
    return unb64(b['data']);
  };
  return {
    'GET /api/market/catalog': r(() => view()),
    // The seller's setup (market setup): the fields given replace those kept; the catalog follows (name, country, hours, lang).
    'PUT /api/market/catalog': w((b) => {
      for (const k of Object.keys(b)) if (!SETUP_KEYS.includes(k)) refuse(400, 'body', `${k}: not a setting (${SETUP_KEYS.join(', ')})`);
      const kept = M.market().setup ?? {};
      if (b['hours'] !== undefined && b['hours'] !== null) checkHours(b['hours']);
      M.setup({ ...kept, ...b });
      return view();
    }),
    'POST /api/market/entries': w((b) => M.addEntry(entryOf(b))),
    'PUT /api/market/entries/:id': w((b, q) => M.updateEntry(q.get('id'), entryOf(b))),
    'DELETE /api/market/entries/:id': w((_, q) => M.removeEntry(q.get('id'))),
    // A picture or clip for an entry, kept by its hash (then named in the entry's gallery, media or stickers); cover: true
    // makes the inline cover instead (≤ 24 KB, kept in the entry itself), answered for the entry's `cover`; digital: true
    // keeps a digital file of any type (≤ 64 MB a catalog), named in the entry's `digital`, never served by the ask.
    'POST /api/market/assets': w((b) => {
      if (b['cover'] === true) return { cover: coverOf(bytesOf(b, 24 * 1024), typeof b['name'] === 'string' ? b['name'] : 'cover') };
      if (b['digital'] === true) return M.putAsset(bytesOf(b, DIGITAL_MAX), str(b, 'type'), { digital: true });
      return M.putAsset(bytesOf(b, 2 * 1024 * 1024), str(b, 'type'));
    }),
    'GET /api/market/assets': r((_, q) => {
      const h = q.get('sha256') ?? '', x = M.asset(h);
      if (!x) refuse(404, 'market_asset', 'no such asset here: fetch it first (POST /api/market/fetch)');
      return { sha256: h, size: x.length, data: b64(x) };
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
    'GET /api/market/notice': r(() => M.notice()),
    'POST /api/market/notice/ack': w(() => M.ackNotice()),
    'GET /api/market/taxonomy': r((_, q) => {
      const t = q.get('q') ?? '';
      return { codes: t.trim() === '' ? U.SEGMENTS.map((s) => ({ code: `unspsc:${s.segment}000000`, label: s.label, level: 'segment' })) : U.search(t), note: U.NOTE };
    }),
  };
}
