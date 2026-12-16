// SPDX-License-Identifier: AGPL-3.0-only
// The market's catalog (design/market.md §2): the file a seller's app serves and nobody else stores, contract
// sigelo-catalog/0. Checks only, no I/O (market.mjs reads and writes it).
//
//   { v: "sigelo-catalog/0", did (the seller's original DID), rev (one more at each change), iat, lang (BCP 47),
//     ask ("k/" + 32 hex: the ask topic that serves it), kem (the seller's X-Wing public key for contact requests,
//     base64url), seller: { name, country (ISO 3166 alpha-2), vat_id?, currency (ISO 4217) }, hours: null | [[h1, h2], …]
//     (UTC), entries: [entry] }                                                                            ≤ 256 KB as JCS
//   entry { id, kind: offer | want, cat: "unspsc:<8 digits>", title, gross (offer) | gross_max? (want): cents as a
//     string, gross, vat_rate (percent, at most one decimal: a whole number 19, else a decimal string "25.5": JCS
//     takes no fractions), unit: piece | kg | hour | task | month, qty?, settle?: [prepay |
//     on_delivery | escrow | invoice_net], badge?: { was: cents } | { from: true }, text? (≤ 2,000 characters, the
//     chat's markdown subset: shown as text, never HTML), cover? (a sigelo-photo/0 preview ≤ 24 KB, inline),
//     gallery?: ≤ 8 { sha256, size, type } (≤ 512 KB each), media? { sha256, size, type } (≤ 2 MB), stickers?: ≤ 4
//     (≤ 32 KB), access?: sales | specialist and link_days? (hour and task units), i18n?: { <lang>: { title?, text? } }
//     (≤ 5 languages, ≤ 2,000 characters each), digital? (an offer's deliverable, design §7) { sha256, size, type
//     (any media type), name, preview_sha256? (a gallery picture's or the clip's hash: what the listing shows of it) },
//     vis?: public | contacts | private (who sees it; absent: the catalog's `visibility`), exclude?: a want's words its
//     daily match leaves out (≤ 16, ≤ 40 characters each: the seller's own file only, never served),
//     format?: session | video | stream (an offer's kind, design/video-sale.md §1, §2b): "session" a paid video session, unit task,
//     with session { minutes (5 to 480), window_days (1 to 90: how long after payment it can be held), refund: "pro_rata"
//     (unused minutes back when the seller ends early or does not call within the window; nothing when the seller rang
//     twice unanswered) }, no digital file; "video" a video sold as a file: its digital file a video/* type, each buyer
//     their own sealed copy (settle.mjs); "stream" a seat at a live stream, unit task, with stream { minutes, window_days,
//     viewers (2 to 6: the most seats sold), refund: "pro_rata" }, the price a viewer's; all paid before (settle prepay or escrow) }
//   visibility?: the catalog's default for entries without `vis`, public when absent (the seller's own file only).
// Visibility (viewFor): public entries are pointed at the relay and served to any asker; contacts entries are never pointed,
// served only to a paired, unblocked contact; private ones never leave the device. A served view leaves `visibility` out,
// and keeps `vis` only as "contacts" (a public entry has none: the M1 form); a want's `exclude` never leaves the device.
// Assets other than the cover are fetched by hash (market.mjs), ≤ 16 MB per catalog. A digital file is never served
// by the catalog ask, only named (hash, size, type, name); ≤ 64 MB of them per catalog, apart from the 16 MB. Amounts
// are gross, never net.
// Signed as a sigelo-statement/0 (statement.mjs) whose text is STATEMENT_PREFIX + hex SHA-256 of the catalog's JCS.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize } from 'sigelo';
import { MsgError } from './kdf.mjs';
import { checkPhoto } from './photo.mjs';
import { checkCode } from './unspsc.mjs';

export const CATALOG_V = 'sigelo-catalog/0', STATEMENT_PREFIX = 'sigelo-catalog/0 sha256:';
export const CATALOG_MAX = 256 * 1024, ENTRIES_MAX = 200, TEXT_MAX = 2000, TITLE_MAX = 120, LANGS_MAX = 5, ASSETS_MAX = 16 * 1024 * 1024, DIGITAL_MAX = 64 * 1024 * 1024, NAME_MAX = 120;
export const COVER_MAX = 24 * 1024, GALLERY_N = 8, GALLERY_MAX = 512 * 1024, MEDIA_MAX = 2 * 1024 * 1024, STICKERS_N = 4, STICKER_MAX = 32 * 1024;
export const VIS = ['public', 'contacts', 'private'], DEFAULT_VIS = 'public', EXCLUDE_N = 16, EXCLUDE_MAX = 40;
export const UNITS = ['piece', 'kg', 'hour', 'task', 'month'], SETTLE = ['prepay', 'on_delivery', 'escrow', 'invoice_net'], KINDS = ['offer', 'want'];
// Video offers (design/video-sale.md): a session's minutes and window, and the one refund rule; the ways both are paid (before).
export const FORMATS = ['session', 'video', 'stream'], STREAM_VIEWERS = [2, 6], SESSION_MINUTES = [5, 480], SESSION_WINDOW = [1, 90], SESSION_WINDOW_DEFAULT = 7, REFUNDS = ['pro_rata'], PAID_BEFORE = ['prepay', 'escrow'];
export const ASSET_TYPES = new Set(['image/jpeg', 'image/webp', 'image/png', 'video/mp4', 'video/webm', 'audio/ogg', 'audio/mpeg']);
const fail = (check, why) => { throw new MsgError(check, why); };
const bad = (why) => fail('market_catalog', why);
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const int = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi;
// Control characters and bidi overrides never reach a title or a name; a text keeps its line breaks.
const CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const LINE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
export const CENTS = /^(0|[1-9]\d{0,11})$/;
export const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
export const ENTRY_ID = /^[a-z0-9]{4,12}$/;
// A digital file's media type (RFC 6838 type/subtype, lowercase, no parameters).
export const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
/** A VAT rate: a number or a decimal string ("25.5", "25,5"), 0 to 99.9, at most one decimal → the number, or null. */
export function vatRateOf(x) {
  const n = typeof x === 'number' ? x : typeof x === 'string' && /^\s*\d{1,2}(?:[.,]\d)?\s*$/.test(x) ? Number(x.trim().replace(',', '.')) : NaN;
  return Number.isFinite(n) && n >= 0 && n < 100 && Math.round(n * 10) / 10 === n ? n : null;
}
/** A VAT rate in the catalog's form: a whole one a number (19), else its decimal string ("25.5"; JCS has no fractions). */
export const vatRateForm = (n) => (Number.isInteger(n) ? n : n.toFixed(1));

const str = (x, max, what, { line = true, empty = false } = {}) => {
  if (typeof x !== 'string' || (!empty && x.trim() === '') || [...x].length > max) bad(`${what}: ${empty ? 0 : 1} to ${max} characters`);
  if ((line ? LINE : CTRL).test(x)) bad(`${what}: no control or direction characters`);
  return x;
};
const cents = (x, what) => { if (typeof x !== 'string' || !CENTS.test(x)) bad(`${what}: cents as a string of digits, gross (e.g. "1890" for 18.90)`); return x; };
// A text in the chat's markdown subset: plain characters, line breaks kept; HTML is shown as text, never parsed.
const text = (x, what) => str(x, TEXT_MAX, what, { line: false });
function asset(x, max, what) {
  if (!isObj(x) || Object.keys(x).sort().join() !== 'sha256,size,type') bad(`${what}: { sha256, size, type }`);
  if (typeof x.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(x.sha256)) bad(`${what}.sha256: 64 lowercase hex digits`);
  if (!int(x.size, 1, max)) bad(`${what}.size: 1 to ${max} bytes`);
  if (!ASSET_TYPES.has(x.type)) bad(`${what}.type: one of ${[...ASSET_TYPES].join(', ')}`);
  return { sha256: x.sha256, size: x.size, type: x.type };
}
/** A hours value: null (always) or 1 to 8 ranges [h1, h2] of UTC hours (relay/listings.mjs). */
export function checkHours(h) {
  if (h === null) return null;
  const hour = (x, lo, hi) => int(x, lo, hi);
  if (!Array.isArray(h) || h.length < 1 || h.length > 8 || !h.every((r) => Array.isArray(r) && r.length === 2 && hour(r[0], 0, 23) && hour(r[1], 1, 24) && r[0] !== r[1])) {
    fail('market_hours', 'hours: null (always), or 1 to 8 ranges [h1, h2] of UTC hours, h1 0 to 23, h2 1 to 24, h1 ≠ h2');
  }
  return h.map((r) => [r[0], r[1]]);
}
/** "8-20,22-2" → [[8, 20], [22, 2]]; "always" → null. */
export function parseHours(t) {
  if (t === null || t === 'always' || t === '') return null;
  return checkHours(String(t).split(',').map((r) => { const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(r); return m ? [Number(m[1]), Number(m[2])] : null; }));
}
export function checkSeller(s) {
  if (!isObj(s) || !Object.keys(s).every((k) => ['name', 'country', 'vat_id', 'currency'].includes(k))) bad('seller: { name, country, vat_id?, currency }');
  str(s.name, 80, 'seller.name');
  if (typeof s.country !== 'string' || !/^[A-Z]{2}$/.test(s.country)) bad('seller.country: two capital letters (ISO 3166, e.g. DE)');
  if (typeof s.currency !== 'string' || !/^[A-Z]{3}$/.test(s.currency)) bad('seller.currency: three capital letters (ISO 4217, e.g. EUR)');
  if (s.vat_id !== undefined && (typeof s.vat_id !== 'string' || !/^[A-Z]{2}[0-9A-Za-z+*.]{2,13}$/.test(s.vat_id))) bad('seller.vat_id: a VAT number, its country prefix first (e.g. DE123456789)');
  return { name: s.name, country: s.country, ...(s.vat_id !== undefined && { vat_id: s.vat_id }), currency: s.currency };
}
export const ENTRY_KEYS = ['id', 'kind', 'cat', 'title', 'gross', 'gross_max', 'vat_rate', 'unit', 'qty', 'settle', 'badge', 'text', 'cover', 'gallery', 'media', 'stickers', 'access', 'link_days', 'i18n', 'digital', 'vis', 'exclude', 'format', 'session', 'stream'];
/** One entry, checked → it with its keys in order (absent optional ones left out), or throws market_catalog. */
export function checkEntry(e) {
  if (!isObj(e)) bad('an entry is an object');
  for (const k of Object.keys(e)) if (!ENTRY_KEYS.includes(k)) bad(`entry: no field ${JSON.stringify(k)} (${ENTRY_KEYS.join(', ')})`);
  if (typeof e.id !== 'string' || !ENTRY_ID.test(e.id)) bad('entry.id: 4 to 12 lowercase letters and digits');
  if (!KINDS.includes(e.kind)) bad('entry.kind: offer or want');
  let cat;
  try { cat = checkCode(e.cat); } catch (x) { bad(`entry.cat: ${x.message.replace(/^market_cat: /, '')}`); }
  const o = { id: e.id, kind: e.kind, cat, title: str(e.title, TITLE_MAX, 'entry.title') };
  if (e.kind === 'offer') {
    o.gross = cents(e.gross, 'entry.gross');
    if (e.gross_max !== undefined) bad('entry.gross_max: a want\'s, not an offer\'s');
  } else {
    if (e.gross !== undefined) bad('entry.gross: an offer\'s; a want names gross_max');
    if (e.gross_max !== undefined) o.gross_max = cents(e.gross_max, 'entry.gross_max');
  }
  if (e.vat_rate !== undefined || e.kind === 'offer') { const v = vatRateOf(e.vat_rate); if (v === null) bad('entry.vat_rate: the VAT rate in percent, 0 to 99.9, at most one decimal (19, 25.5), inside the gross price'); o.vat_rate = vatRateForm(v); }
  if (!UNITS.includes(e.unit)) bad(`entry.unit: ${UNITS.join(', ')}`);
  o.unit = e.unit;
  if (e.qty !== undefined) { if (!int(e.qty, 1, 1e9)) bad('entry.qty: a whole number, 1 or more'); o.qty = e.qty; }
  if (e.settle !== undefined) {
    if (!Array.isArray(e.settle) || e.settle.length === 0 || new Set(e.settle).size !== e.settle.length || !e.settle.every((x) => SETTLE.includes(x))) bad(`entry.settle: some of ${SETTLE.join(', ')}, each once`);
    o.settle = [...e.settle];
  }
  if (e.badge !== undefined) {
    const b = e.badge;
    if (isObj(b) && Object.keys(b).join() === 'was') o.badge = { was: cents(b.was, 'entry.badge.was') };
    else if (isObj(b) && Object.keys(b).join() === 'from' && b.from === true) o.badge = { from: true };
    else bad('entry.badge: { was: cents } or { from: true }');
    if (o.badge.was !== undefined && (e.kind !== 'offer' || BigInt(o.badge.was) <= BigInt(o.gross))) bad('entry.badge.was: an offer\'s earlier gross price, above its gross');
  }
  if (e.text !== undefined) o.text = text(e.text, 'entry.text');
  if (e.cover !== undefined) {
    let c;
    try { c = checkPhoto(e.cover); } catch (x) { bad(`entry.cover: ${x.message.replace(/^photo: /, '')}`); }
    if (Math.floor((c.data.length * 3) / 4) - (c.data.endsWith('==') ? 2 : c.data.endsWith('=') ? 1 : 0) > COVER_MAX) bad(`entry.cover: a preview of at most ${COVER_MAX / 1024} KB`);
    o.cover = c;
  }
  if (e.gallery !== undefined) {
    if (!Array.isArray(e.gallery) || e.gallery.length > GALLERY_N) bad(`entry.gallery: at most ${GALLERY_N} images`);
    o.gallery = e.gallery.map((x, i) => asset(x, GALLERY_MAX, `entry.gallery[${i}]`));
    if (o.gallery.some((x) => !x.type.startsWith('image/'))) bad('entry.gallery: images only');
  }
  if (e.media !== undefined) o.media = asset(e.media, MEDIA_MAX, 'entry.media');
  if (e.stickers !== undefined) {
    if (!Array.isArray(e.stickers) || e.stickers.length > STICKERS_N) bad(`entry.stickers: at most ${STICKERS_N}`);
    o.stickers = e.stickers.map((x, i) => asset(x, STICKER_MAX, `entry.stickers[${i}]`));
  }
  if (e.access !== undefined) {
    if (!['sales', 'specialist'].includes(e.access) || !['hour', 'task'].includes(e.unit)) bad('entry.access: sales or specialist, on an hour or task entry');
    o.access = e.access;
  }
  if (e.link_days !== undefined) { if (o.access !== 'specialist' || !int(e.link_days, 1, 365)) bad('entry.link_days: 1 to 365, with access specialist'); o.link_days = e.link_days; }
  if (e.i18n !== undefined) {
    if (!isObj(e.i18n) || Object.keys(e.i18n).length > LANGS_MAX) bad(`entry.i18n: { <lang>: { title?, text? } }, at most ${LANGS_MAX} languages`);
    o.i18n = {};
    for (const [l, v] of Object.entries(e.i18n)) {
      if (!LANG.test(l)) bad(`entry.i18n: ${JSON.stringify(l)} is not a language tag (BCP 47, e.g. de)`);
      if (!isObj(v) || Object.keys(v).length === 0 || !Object.keys(v).every((k) => k === 'title' || k === 'text')) bad(`entry.i18n.${l}: { title?, text? }`);
      o.i18n[l] = { ...(v.title !== undefined && { title: str(v.title, TITLE_MAX, `entry.i18n.${l}.title`) }), ...(v.text !== undefined && { text: text(v.text, `entry.i18n.${l}.text`) }) };
    }
  }
  if (e.digital !== undefined) o.digital = digital(e.digital, o);
  if (e.vis !== undefined) { if (!VIS.includes(e.vis)) bad(`entry.vis: ${VIS.join(', ')}`); o.vis = e.vis; }
  if (e.exclude !== undefined) {
    if (o.kind !== 'want') bad('entry.exclude: a want\'s, not an offer\'s');
    if (!Array.isArray(e.exclude) || e.exclude.length < 1 || e.exclude.length > EXCLUDE_N) bad(`entry.exclude: 1 to ${EXCLUDE_N} words`);
    o.exclude = e.exclude.map((w, i) => { str(w, EXCLUDE_MAX, `entry.exclude[${i}]`); if (w.trim() !== w) bad(`entry.exclude[${i}]: no spaces around it`); return w; });
    if (new Set(o.exclude.map((w) => w.toLowerCase())).size !== o.exclude.length) bad('entry.exclude: each word once');
  }
  if (e.format !== undefined || e.session !== undefined || e.stream !== undefined) format(e, o);
  return o;
}
// A video offer's kind (design/video-sale.md §1, §2b): a session (minutes, window, refund rule), a video file (a video/* digital)
// or a seat at a live stream (minutes, window, most viewers, refund rule).
function format(e, o) {
  if (!FORMATS.includes(e.format)) bad(`entry.format: ${FORMATS.join(' or ')}`);
  if (o.kind !== 'offer') bad('entry.format: an offer\'s, not a want\'s');
  if ((o.settle ?? ['prepay']).some((x) => !PAID_BEFORE.includes(x))) bad(`entry.settle: a video ${e.format} is paid before: ${PAID_BEFORE.join(' or ')}`);
  o.format = e.format;
  if (e.format !== 'stream' && e.stream !== undefined) bad('entry.stream: a live stream\'s only');
  if (e.format === 'stream') {
    const y = e.stream;
    if (e.session !== undefined) bad('entry.session: a video session\'s, not a live stream\'s');
    if (!isObj(y) || Object.keys(y).sort().join() !== 'minutes,refund,viewers,window_days') bad('entry.stream: { minutes, window_days, viewers, refund }');
    if (!int(y.minutes, ...SESSION_MINUTES)) bad(`entry.stream.minutes: ${SESSION_MINUTES[0]} to ${SESSION_MINUTES[1]}`);
    if (!int(y.window_days, ...SESSION_WINDOW)) bad(`entry.stream.window_days: ${SESSION_WINDOW[0]} to ${SESSION_WINDOW[1]}`);
    if (!int(y.viewers, ...STREAM_VIEWERS)) bad(`entry.stream.viewers: ${STREAM_VIEWERS[0]} to ${STREAM_VIEWERS[1]}`);
    if (!REFUNDS.includes(y.refund)) bad(`entry.stream.refund: ${REFUNDS.join(', ')}`);
    if (o.unit !== 'task' || o.digital || o.access) bad('entry: a live stream is unit task, with no digital file and no specialist link');
    o.stream = { minutes: y.minutes, window_days: y.window_days, viewers: y.viewers, refund: y.refund };
    return;
  }
  if (e.format === 'video') {
    if (e.session !== undefined) bad('entry.session: a video session\'s, not a video file\'s');
    if (!o.digital || !o.digital.type.startsWith('video/')) bad('entry.digital: a video file (a video/* type) for format video');
    return;
  }
  const x = e.session;
  if (!isObj(x) || Object.keys(x).sort().join() !== 'minutes,refund,window_days') bad('entry.session: { minutes, window_days, refund }');
  if (!int(x.minutes, ...SESSION_MINUTES)) bad(`entry.session.minutes: ${SESSION_MINUTES[0]} to ${SESSION_MINUTES[1]}`);
  if (!int(x.window_days, ...SESSION_WINDOW)) bad(`entry.session.window_days: ${SESSION_WINDOW[0]} to ${SESSION_WINDOW[1]}`);
  if (!REFUNDS.includes(x.refund)) bad(`entry.session.refund: ${REFUNDS.join(', ')}`);
  if (o.unit !== 'task' || o.digital || o.access) bad('entry: a video session is unit task, with no digital file and no specialist link');
  o.session = { minutes: x.minutes, window_days: x.window_days, refund: x.refund };
}
/** Who sees an entry: its own vis, else the catalog's default, else public. */
export const visOf = (e, c) => e.vis ?? c?.visibility ?? DEFAULT_VIS;
/**
 * The catalog an asker gets: aud 'public' (anyone) or 'contacts' (a paired, unblocked contact); published: whether the public
 * entries are up (publish, not unpublish). Public entries go to both while published; contacts entries to contacts always;
 * private ones never. `visibility` left out; `vis` kept only as "contacts". → a catalog (checkCatalog holds), or null when empty.
 */
export function viewFor(c, aud, { published = true } = {}) {
  const entries = c.entries.filter((e) => { const v = visOf(e, c); return (v === 'public' && published) || (v === 'contacts' && aud === 'contacts'); })
    .map((e) => { const { vis: _v, exclude: _x, ...x } = e; return visOf(e, c) === 'contacts' ? { ...x, vis: 'contacts' } : x; });
  if (entries.length === 0) return null;
  const { visibility: _d, ...rest } = c;
  return { ...rest, entries };
}
// An offer's digital file: named, never served (assetsOf leaves it out); its preview one of the entry's served pictures or clip.
function digital(d, o) {
  const keys = ['sha256', 'size', 'type', 'name', 'preview_sha256'];
  if (!isObj(d) || !['sha256', 'size', 'type', 'name'].every((k) => k in d) || !Object.keys(d).every((k) => keys.includes(k))) bad('entry.digital: { sha256, size, type, name, preview_sha256? }');
  if (o.kind !== 'offer') bad('entry.digital: an offer\'s, not a want\'s');
  if (typeof d.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(d.sha256)) bad('entry.digital.sha256: 64 lowercase hex digits');
  if (!int(d.size, 1, DIGITAL_MAX)) bad(`entry.digital.size: 1 to ${DIGITAL_MAX} bytes`);
  if (typeof d.type !== 'string' || !MEDIA_TYPE.test(d.type)) bad('entry.digital.type: a media type, like application/pdf');
  str(d.name, NAME_MAX, 'entry.digital.name');
  if (/[/\\]/.test(d.name)) bad('entry.digital.name: a file name, no / or \\');
  const served = assetsOf(o).map((a) => a.sha256);
  if (served.includes(d.sha256)) bad('entry.digital: the file is not a picture, clip or sticker of the listing too (those are served)');
  if (d.preview_sha256 !== undefined && !(o.gallery ?? []).concat(o.media ? [o.media] : []).some((a) => a.sha256 === d.preview_sha256)) bad('entry.digital.preview_sha256: the hash of one of the entry\'s gallery pictures or its clip');
  return { sha256: d.sha256, size: d.size, type: d.type, name: d.name, ...(d.preview_sha256 !== undefined && { preview_sha256: d.preview_sha256 }) };
}
/** The assets an entry names by hash and the ask serves (gallery, media, stickers): never its digital file. */
export const assetsOf = (e) => [...(e.gallery ?? []), ...(e.media ? [e.media] : []), ...(e.stickers ?? [])];
/** The files kept beside the catalog for an entry: its assets and its digital file. */
export const keptOf = (e) => [...assetsOf(e), ...(e.digital ? [{ sha256: e.digital.sha256, size: e.digital.size, type: e.digital.type, digital: true }] : [])];
/** A whole catalog, checked (a seller's before signing, a buyer's after the statement) → it, or throws market_catalog. */
export function checkCatalog(c) {
  const keys = ['v', 'did', 'rev', 'iat', 'lang', 'ask', 'kem', 'seller', 'hours', 'entries'];
  if (!isObj(c) || Object.keys(c).filter((k) => k !== 'visibility').sort().join() !== [...keys].sort().join()) bad(`a catalog is { ${keys.join(', ')}, visibility? }`);
  if (c.visibility !== undefined && !VIS.includes(c.visibility)) bad(`visibility: ${VIS.join(', ')}`);
  if (c.v !== CATALOG_V) bad(`v: ${CATALOG_V}`);
  if (typeof c.did !== 'string' || !/^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(c.did)) bad('did: the seller\'s original DID');
  if (!int(c.rev, 1, 2 ** 32) || !int(c.iat, 0, 2 ** 40)) bad('rev, iat: whole numbers');
  if (typeof c.lang !== 'string' || !LANG.test(c.lang)) bad('lang: a language tag (BCP 47, e.g. de)');
  if (typeof c.ask !== 'string' || !/^k\/[0-9a-f]{32}$/.test(c.ask)) bad('ask: k/ and 32 hex');
  if (typeof c.kem !== 'string' || !/^[A-Za-z0-9_-]{1622}$/.test(c.kem)) bad('kem: an X-Wing public key, 1,216 bytes, base64url');
  checkSeller(c.seller);
  try { checkHours(c.hours); } catch (x) { bad(x.message.replace(/^market_hours: /, '')); }
  if (!Array.isArray(c.entries) || c.entries.length > ENTRIES_MAX) bad(`entries: at most ${ENTRIES_MAX}`);
  const ids = new Set();
  for (const e of c.entries) { checkEntry(e); if (ids.has(e.id)) bad(`entries: id ${e.id} twice`); ids.add(e.id); }
  // A digital file is served by no entry: never named as another entry's picture, clip or sticker.
  const served = new Set(c.entries.flatMap((e) => assetsOf(e).map((a) => a.sha256)));
  if (c.entries.some((e) => e.digital && served.has(e.digital.sha256))) bad('entries: a digital file named as a picture, clip or sticker');
  const dsum = [...new Map(c.entries.filter((e) => e.digital).map((e) => [e.digital.sha256, e.digital.size])).values()].reduce((n, x) => n + x, 0);
  if (dsum > DIGITAL_MAX) bad(`digital files: ${dsum} bytes, at most ${DIGITAL_MAX} a catalog`);
  if (canonicalize(c) !== canonicalize({ ...c, entries: c.entries.map(checkEntry), seller: checkSeller(c.seller) })) bad('a field out of its checked form');
  const size = utf8ToBytes(canonicalize(c)).length;
  if (size > CATALOG_MAX) bad(`${size} bytes, at most ${CATALOG_MAX}`);
  return c;
}
/** The text a catalog's statement signs: the hash of its JCS. */
export const statementText = (c) => STATEMENT_PREFIX + bytesToHex(sha256(utf8ToBytes(canonicalize(c))));
/** "1890" in EUR → "18.90 EUR" (gross; no float: the digits moved). */
export function money(c, currency) {
  const s = String(c).padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)} ${currency}`;
}
/** "18.90", "18,90", "18" → "1890"; else throws market_price. */
export function centsOf(t) {
  const m = /^\s*(\d{1,10})(?:[.,](\d{1,2}))?\s*$/.exec(String(t ?? ''));
  if (!m) fail('market_price', 'Enter a price like 18.90');
  return String(BigInt(m[1]) * 100n + BigInt((m[2] ?? '0').padEnd(2, '0')));
}
