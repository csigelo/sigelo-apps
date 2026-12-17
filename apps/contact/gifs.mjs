// SPDX-License-Identifier: AGPL-3.0-only
// apps/contact/gifs.mjs — GIFs in the page (design/gifs.md; UI-API.md "GIFs"): search through this identity's own relay
// (relay/gifs.mjs, never the provider from this device), a GIF sent as an ordinary file message, Recent and Favourites kept
// on this device.
//
// The relay wants a login first (POST /gifs/session with the login fields, carrier.relayHttp): its ticket, kept in memory
// until its end, goes as ?t= on every search, loop and still; a 401 gifs_login (a relay restarted) logs in once more.
// Opt-in: data.settings.gif_search (Settings → Privacy, default off). Off, search and anything the relay would fetch
// refuse 409 gifs_opt_in; Recent and Favourites still send, from the bytes kept here. On the wire a GIF is a file whose
// name ends in .gif.mp4 (or .gif.webm; a GIF file .gif), named by what its bytes are (loopType), never by the relay's
// content type: a receiver of before sees a video file, this page a looping bubble (isGifName).
// Kept: data.gifs {recent, fav}, each [{id, title, w, h, size, type, sha256, at}], newest first (RECENT_MAX, FAV_MAX);
// the loop and its still as the page's pictures (store.writePicture: "gif-<id>", "gis-<id>"), gone with the last list
// that names them.
//
//   GET  /api/gifs                       → {search, recent, favourites}
//   GET  /api/gifs/search?q=&pos=&limit= → {results: [{id, title, w, h, preview}], next}
//   GET  /api/gifs/still?id=             → {id, type, data}   the tile's picture (kept, else through the relay)
//   GET  /api/gifs/file?id= | ?sha256=   → {id, name, type, data}   a kept loop's bytes
//   POST /api/gifs/send {to | group, id, title?, w?, h?, topic?} → {name, sha256, size, gif}   sent, and first in Recent
//                                        (topic: a contact's topic, as POST /api/transfers/send takes it: UI-API.md "Topics")
//   POST /api/gifs/favourite {id, on, title?, w?, h?}    → the lists
//   POST /api/gifs/remove {id}           → the lists (from Recent and Favourites, its bytes dropped)
//   GET  /api/gifs/status                → {configured: true | false | null}: whether the relay has GIF search (GET
//                                        /gifs/status; null: it could not say), kept 10 minutes
//   (POST /api/gifs/send takes caption too: the text sent with it, photo.mjs checkCaption)
//
// Stickers (a picture saved from a chat, long-press → Save as sticker): kept on this device only, never synced, sent as a
// picture file (as a GIF is): data.stickers [{id, name, type, size, sha256, at}], newest first (STICKERS_MAX), the bytes as
// the page's pictures ("stk-<id>").
//   GET  /api/stickers                   → {stickers}
//   GET  /api/stickers/file?id=          → {id, name, type, data}
//   POST /api/stickers/save {name, type, data} → {sticker, stickers}   a picture (PNG, JPEG, WebP or GIF, at most STICKER_MAX),
//                                        its metadata removed (metadata.mjs) before it is kept
//   POST /api/stickers/remove {id}       → {stickers}
//   POST /api/stickers/send {to | group, id, topic?, caption?} → as /api/gifs/send
import { sha256 } from '@noble/hashes/sha2.js';
import { checkCaption } from './photo.mjs';
import { cleanBytes } from './metadata.mjs';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

export const GIF_MAX = 8 * 2 ** 20, STILL_MAX = 512 * 1024, RECENT_MAX = 24, FAV_MAX = 100, LIMIT_MAX = 50, STICKER_MAX = 1024 * 1024, STICKERS_MAX = 100;
const STICKER_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const STICKER_ID = /^[0-9a-f]{16}$/, STATUS_S = 600;
/** A picture's kind by its first bytes (PNG, JPEG, WebP, GIF), or null. */
export const pictureType = (b) => (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? 'image/png'
  : b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg'
  : b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP' ? 'image/webp'
  : b.length > 6 && /^GIF8[79]a$/.test(String.fromCharCode(...b.subarray(0, 6))) ? 'image/gif' : null);
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const ID_RE = /^[A-Za-z0-9]{1,40}$/;
const LOOP_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/gif': 'gif' };
/** A loop's kind by its first bytes (MP4: an ftyp box first; WebM: an EBML header; a GIF), or null: never by a header. */
export const loopType = (b) => (b.length > 12 && String.fromCharCode(...b.subarray(4, 8)) === 'ftyp' ? 'video/mp4'
  : b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 ? 'video/webm'
  : pictureType(b) === 'image/gif' ? 'image/gif' : null);
/** A file name that says GIF: the loop hint on the wire (….gif.mp4, ….gif.webm). */
export const isGifName = (n) => /\.gif\.(mp4|webm)$/i.test(String(n ?? ''));
/** The file name a GIF goes as: its title's words (a-z, 0-9, at most 40), its id, .gif.<ext> (a GIF file: .gif). */
export const gifName = (title, id, ext = 'mp4') => `${String(title ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'gif'}-${id}.gif${ext === 'gif' ? '' : `.${ext}`}`;
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };
const side = (v) => (Number.isSafeInteger(v) && v > 0 && v <= 10000 ? v : null);
const titleOf = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100) : '');

/**
 * carrier: relayHttp, relayBytes (carrier.mjs); data, saveData: the page's data; store: readPicture, writePicture (may
 * lack them: nothing kept); refuse: page.mjs's; serial: the page's one-at-a-time; routes: the page's (transfers/send, groups
 * file), read at the call; rec: the host's recording files (write, keep), or null; isHome(gid); changed().
 */
export function gifRoutes({ carrier, data, saveData, store, refuse, serial, routes, rec = null, isHome = () => false, changed = () => {} }) {
  data.gifs = data.gifs && typeof data.gifs === 'object' ? data.gifs : {};
  const G = data.gifs;
  G.recent = Array.isArray(G.recent) ? G.recent : [];
  G.fav = Array.isArray(G.fav) ? G.fav : [];
  data.stickers = Array.isArray(data.stickers) ? data.stickers : [];
  const ST = () => data.stickers;
  const stickerFile = (id) => `stk-${id}`;
  const stickersOut = () => ({ stickers: ST().map((x) => ({ id: x.id, name: x.name, type: x.type, size: x.size, sha256: x.sha256, at: x.at })) });
  const captionOf = (v) => { if (v === undefined || v === null || v === '') return null; try { return checkCaption(v); } catch (e) { e.status = 400; throw e; } };
  let status = null, statusAt = 0;   // GET /gifs/status's answer once it said true or false, kept STATUS_S seconds
  let ticket = null;                 // { t, until (ms) }: the relay's GIF ticket (POST /gifs/session)
  // Bytes as a file message to a contact or a group (the transfers route, a home group's log), as a GIF goes.
  // keep: a GIF from the relay's search goes as it is (keep_metadata); a sticker follows the setting (cleaned at its save too).
  async function sendBytes({ to, group, topic, caption }, bytes, name, type, keep = false) {
    if (group !== undefined && isHome(group)) {
      const upload = bytesToHex(randomBytes(8)), file = routes['POST /api/groups/file'] ?? refuse(404, 'route', 'no groups here');
      let sent;
      for (let off = 0; off < bytes.length; off += 128 * 1024) {
        sent = await file({ group, upload, name, type, size: bytes.length, offset: off, data: b64(bytes.subarray(off, off + 128 * 1024)), ...(off === 0 && caption && { text: caption }), ...(off === 0 && keep && { keep_metadata: true }) });
      }
      return sent;
    }
    const send = routes['POST /api/transfers/send'];
    if (!send || !rec) refuse(409, 'transfer_fwd', 'this app sends no file it did not pick');
    const r = bytesToHex(randomBytes(16));
    await rec.write(r, 0, bytes);
    return send({ ...(group !== undefined ? { group } : { to, ...(topic !== undefined && { topic }) }), rec: r, name, ...(caption && { caption }), ...(keep && { keep_metadata: true }) });
  }
  const on = () => data.settings?.gif_search === true;
  const gate = () => { if (!on()) refuse(409, 'gifs_opt_in', 'GIF search is off: turn it on in Settings → Privacy'); };
  const idOf = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : refuse(400, 'body', 'id: a GIF\'s id (letters and digits)'));
  const keeps = typeof store?.writePicture === 'function' && typeof store?.readPicture === 'function';
  const loopFile = (id) => `gif-${id}`, stillFile = (id) => `gis-${id}`;
  const entry = (id) => G.recent.find((x) => x.id === id) ?? G.fav.find((x) => x.id === id) ?? null;
  const loopKept = (id) => (keeps ? store.readPicture(loopFile(id)) : null);
  const stillKept = (id) => (keeps ? store.readPicture(stillFile(id)) : null);
  const out = (x) => ({ id: x.id, title: x.title, w: x.w, h: x.h, size: x.size, type: x.type, sha256: x.sha256, fav: G.fav.some((f) => f.id === x.id) });
  const lists = () => ({ search: on(), recent: G.recent.map(out), favourites: G.fav.map(out) });
  // A list's entries past its cap go; bytes no list names go too.
  const tidy = () => {
    G.recent = G.recent.slice(0, RECENT_MAX); G.fav = G.fav.slice(0, FAV_MAX);
    if (!keeps) return;
    for (const id of G.dropped ?? []) if (!entry(id)) { store.writePicture(loopFile(id), null); store.writePicture(stillFile(id), null); }
    delete G.dropped;
  };
  const drop = (id) => { G.dropped = [...(G.dropped ?? []), id]; };

  // The relay's refusal, said as the page says it.
  const relayFail = (r, what) => {
    const c = r.body?.check;
    if (r.status === 503 || c === 'gifs_off') refuse(503, 'gifs_off', 'GIF search is off on this relay');
    if (r.status === 429) refuse(429, 'rate', `too many GIF ${what} from this network: wait ${r.retryAfter ?? 60} s`);
    if (r.status === 404) refuse(404, 'gifs_unknown', 'this GIF is not from a recent search: search again');
    refuse(502, 'gifs_upstream', typeof r.body?.detail === 'string' ? r.body.detail : `the relay answered ${r.status}`);
  };
  // A call at the relay with this device's ticket (asked when none is live); once more with a new one on 401 gifs_login.
  async function withTicket(call) {
    for (let i = 0; ; i++) {
      if (!ticket || ticket.until <= Date.now()) {
        // A login that fails, however it fails (refused, unreachable, an odd answer), is said as gifs_login: never an empty answer.
        let s;
        try { s = await carrier.relayHttp('POST', '/gifs/session', {}); } catch (e) {
          refuse(502, 'gifs_login', `could not log in at the relay for GIF search: ${e?.message ?? e}`);
        }
        if (s.status === 503 || s.body?.check === 'gifs_off') relayFail(s, 'searches');
        if (s.status === 429) relayFail(s, 'logins');
        if (s.status !== 200 || s.body?.ok !== true || typeof s.body.ticket !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(s.body.ticket)) {
          refuse(502, 'gifs_login', `the relay did not take this identity's login for GIF search${typeof s.body?.detail === 'string' ? `: ${s.body.detail}` : ` (it answered ${s.status})`}`);
        }
        const ttl = Number.isSafeInteger(s.body.ttl) && s.body.ttl > 60 ? s.body.ttl : 60;
        ticket = { t: s.body.ticket, until: Date.now() + (ttl - 30) * 1000 };
      }
      const r = await call(encodeURIComponent(ticket.t));
      if (r.status === 401 && r.body?.check === 'gifs_login' && i === 0) { ticket = null; continue; }
      return r;
    }
  }
  async function loopBytes(id) {
    const kept = loopKept(id);
    if (kept) return { bytes: kept, type: loopType(kept) ?? entry(id)?.type ?? 'video/mp4' };
    gate();
    const r = await withTicket((t) => carrier.relayBytes(`/gifs/${id}?t=${t}`, GIF_MAX));
    if (r.status !== 200) relayFail(r, 'pictures');
    // What the bytes are, never what the header says: an MP4, a WebM or a GIF, else refused.
    const type = loopType(r.bytes);
    if (!type) refuse(502, 'gifs_upstream', 'the relay sent something that is not an MP4, WebM or GIF loop');
    return { bytes: r.bytes, type };
  }
  async function stillBytes(id) {
    const kept = stillKept(id);
    if (kept) return { bytes: kept, type: pictureType(kept) ?? 'image/gif' };
    gate();
    const r = await withTicket((t) => carrier.relayBytes(`/gifs/${id}/still?t=${t}`, STILL_MAX));
    if (r.status !== 200) relayFail(r, 'pictures');
    const type = pictureType(r.bytes);
    if (!type) refuse(502, 'gifs_upstream', 'the relay sent no PNG, JPEG, WebP or GIF picture');
    return { bytes: r.bytes, type };
  }
  // A GIF first in a list, its bytes kept (its still too, when it comes).
  // Its still, fetched before the lists are written (never inside serial: a network wait would hold the page).
  const stillFor = async (id) => (keeps && !stillKept(id) && on() ? stillBytes(id).then((s) => s.bytes, () => null) : null);
  function remember(list, id, meta, bytes, type, still) {
    const was = entry(id);
    const x = { id, title: titleOf(meta.title) || was?.title || '', w: side(meta.w) ?? was?.w ?? null, h: side(meta.h) ?? was?.h ?? null, size: bytes.length, type, sha256: bytesToHex(sha256(bytes)), at: Math.floor(Date.now() / 1000) };
    if (keeps) {
      store.writePicture(loopFile(id), bytes);
      if (still) store.writePicture(stillFile(id), still);
    }
    const L = list === 'fav' ? G.fav : G.recent;
    const i = L.findIndex((y) => y.id === id);
    if (i >= 0) L.splice(i, 1);
    L.unshift(x);
    for (const y of (list === 'fav' ? G.fav : G.recent).slice(list === 'fav' ? FAV_MAX : RECENT_MAX)) drop(y.id);
    tidy(); saveData(); changed();
    return x;
  }

  return {
    'GET /api/gifs': () => lists(),
    'GET /api/gifs/search': async (_, q) => {
      gate();
      const words = (q.get('q') ?? '').replace(/\s+/g, ' ').trim(), pos = q.get('pos') ?? '', lim = Number(q.get('limit') ?? 24);
      if (words === '' || words.length > 100) refuse(400, 'body', 'q: 1 to 100 characters');
      if (!Number.isSafeInteger(lim) || lim < 1 || lim > LIMIT_MAX) refuse(400, 'body', `limit: 1 to ${LIMIT_MAX}`);
      const p = new URLSearchParams({ q: words, limit: String(lim), ...(pos !== '' && { pos }) });
      const r = await withTicket((t) => carrier.relayHttp('GET', `/gifs?${p}&t=${t}`));
      if (r.status !== 200 || r.body?.ok !== true || !Array.isArray(r.body.results)) relayFail(r, 'searches');
      const results = r.body.results.filter((x) => x && typeof x.id === 'string' && ID_RE.test(x.id))
        .map((x) => ({ id: x.id, title: titleOf(x.title), w: side(x.w), h: side(x.h), preview: typeof x.preview === 'string' }));
      return { results, next: typeof r.body.next === 'string' && r.body.next !== '' ? r.body.next : null };
    },
    'GET /api/gifs/still': async (_, q) => {
      const id = idOf(q.get('id')), s = await stillBytes(id);
      return { id, type: s.type, data: b64(s.bytes) };
    },
    'GET /api/gifs/file': (_, q) => {
      const sha = q.get('sha256'), x = sha ? [...G.recent, ...G.fav].find((y) => y.sha256 === sha) : entry(idOf(q.get('id')));
      const bytes = x ? loopKept(x.id) : null;
      if (!x || !bytes) refuse(404, 'gifs_unknown', 'no such GIF kept here');
      return { id: x.id, name: gifName(x.title, x.id, LOOP_TYPES[x.type] ?? 'mp4'), type: x.type, data: b64(bytes) };
    },
    // Sent as a file message (UI-API.md "Transfers": the bytes as a recording's, then send {rec, name}), into a home
    // group's log as any file of it; then first in Recent.
    'POST /api/gifs/send': async (b) => {
      const id = idOf(b['id']), meta = { title: b['title'] ?? entry(id)?.title, w: b['w'], h: b['h'] };
      const to = b['to'], group = b['group'], topic = b['topic'];
      if ((to === undefined) === (group === undefined)) refuse(400, 'body', 'to: a contact\'s DID, or group: a group\'s gid');
      if (topic !== undefined && group !== undefined) refuse(400, 'body', 'topic: a contact\'s topic (groups have none)');
      const caption = captionOf(b['caption']);
      const { bytes, type } = await loopBytes(id), name = gifName(meta.title, id, LOOP_TYPES[type]);
      // In a topic as a picked file is: the transfers route checks it and files the bubble there (its manifest names it).
      const sent = await sendBytes({ to, group, topic, caption }, bytes, name, type, true);
      const still = await stillFor(id), x = await serial(async () => remember('recent', id, meta, bytes, type, still));
      return { name, sha256: x.sha256, size: bytes.length, gif: out(x), ...(sent?.mid !== undefined && { mid: sent.mid }) };
    },
    'POST /api/gifs/favourite': async (b) => {
      const id = idOf(b['id']);
      if (typeof b['on'] !== 'boolean') refuse(400, 'body', 'on: true or false');
      if (!b['on']) {
        return serial(async () => { G.fav = G.fav.filter((x) => x.id !== id); drop(id); tidy(); saveData(); changed(); return lists(); });
      }
      const { bytes, type } = await loopBytes(id);
      const still = await stillFor(id);
      await serial(async () => remember('fav', id, { title: b['title'] ?? entry(id)?.title, w: b['w'], h: b['h'] }, bytes, type, still));
      return lists();
    },
    'GET /api/gifs/status': async () => {
      if (status !== null && Date.now() / 1000 - statusAt < STATUS_S) return { configured: status };
      let r = null;
      try { r = await carrier.relayHttp('GET', '/gifs/status'); } catch { return { configured: null }; }
      // An older relay: no status route; without a key every /gifs path answers 503 gifs_off.
      if (r.status === 200 && typeof r.body?.configured === 'boolean') status = r.body.configured;
      else if (r.status === 503) status = false;
      statusAt = Date.now() / 1000;
      return { configured: status };
    },
    'GET /api/stickers': () => stickersOut(),
    'GET /api/stickers/file': (_, q) => {
      const id = q.get('id') ?? '', x = ST().find((y) => y.id === id), bytes = x && keeps ? store.readPicture(stickerFile(x.id)) : null;
      if (!x || !bytes) refuse(404, 'sticker_unknown', 'no such sticker here');
      return { id: x.id, name: x.name, type: x.type, data: b64(bytes) };
    },
    'POST /api/stickers/save': (b) => serial(async () => {
      if (!keeps) refuse(409, 'sticker_store', 'this app keeps no pictures');
      const d64 = b['data'];
      if (typeof d64 !== 'string' || d64 === '' || d64.length > Math.ceil(STICKER_MAX / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(d64)) refuse(400, 'body', `data: base64 of a picture of at most ${STICKER_MAX / 1024} KB`);
      const raw = unb64(d64), type = pictureType(raw);
      if (!type || raw.length > STICKER_MAX) refuse(400, 'body', `data: a PNG, JPEG, WebP or GIF picture of at most ${STICKER_MAX / 1024} KB`);
      // A sticker is always kept clean (metadata.mjs): a picture received from one contact keeps no one's location or camera
      // when it goes to another. One that cannot be cleaned is refused.
      const c = await cleanBytes(raw, { name: `x.${STICKER_TYPES[type]}` });
      if (c.state === 'cannot' || c.state === 'too_large') refuse(400, 'metadata', 'this picture is damaged: its metadata could not be removed, so it is not kept as a sticker');
      const bytes = c.bytes;
      const sha = bytesToHex(sha256(bytes)), had = ST().find((y) => y.sha256 === sha);
      const stem = String(b['name'] ?? '').replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'sticker';
      const x = had ?? { id: bytesToHex(randomBytes(8)), name: `${stem}.${STICKER_TYPES[type]}`, type, size: bytes.length, sha256: sha, at: Math.floor(Date.now() / 1000) };
      if (!had) store.writePicture(stickerFile(x.id), bytes);
      data.stickers = [x, ...ST().filter((y) => y !== x)];
      for (const y of ST().slice(STICKERS_MAX)) store.writePicture(stickerFile(y.id), null);
      data.stickers = ST().slice(0, STICKERS_MAX);
      saveData(); changed();
      return { sticker: stickersOut().stickers[0], ...stickersOut() };
    }),
    'POST /api/stickers/remove': (b) => serial(async () => {
      const id = typeof b['id'] === 'string' && STICKER_ID.test(b['id']) ? b['id'] : refuse(400, 'body', 'id: a sticker\'s id (16 hex digits)');
      if (ST().some((y) => y.id === id) && keeps) store.writePicture(stickerFile(id), null);
      data.stickers = ST().filter((y) => y.id !== id); saveData(); changed();
      return stickersOut();
    }),
    'POST /api/stickers/send': async (b) => {
      const id = b['id'], to = b['to'], group = b['group'], topic = b['topic'];
      if ((to === undefined) === (group === undefined)) refuse(400, 'body', 'to: a contact\'s DID, or group: a group\'s gid');
      if (topic !== undefined && group !== undefined) refuse(400, 'body', 'topic: a contact\'s topic (groups have none)');
      const x = typeof id === 'string' ? ST().find((y) => y.id === id) : null, bytes = x && keeps ? store.readPicture(stickerFile(x.id)) : null;
      if (!x || !bytes) refuse(404, 'sticker_unknown', 'no such sticker here');
      const caption = captionOf(b['caption']);
      const sent = await sendBytes({ to, group, topic, caption }, bytes, x.name, x.type);
      await serial(async () => { data.stickers = [x, ...ST().filter((y) => y !== x)]; saveData(); changed(); });
      return { name: x.name, sha256: x.sha256, size: x.size, ...(sent?.mid !== undefined && { mid: sent.mid }) };
    },
    'POST /api/gifs/remove': (b) => serial(async () => {
      const id = idOf(b['id']);
      G.recent = G.recent.filter((x) => x.id !== id); G.fav = G.fav.filter((x) => x.id !== id);
      drop(id); tidy(); saveData(); changed();
      return lists();
    }),
  };
}
