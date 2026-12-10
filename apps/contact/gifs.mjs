// SPDX-License-Identifier: AGPL-3.0-only
// apps/contact/gifs.mjs — GIFs in the page (design/gifs.md; UI-API.md "GIFs"): search through this identity's own relay
// (relay/gifs.mjs, never the provider from this device), a GIF sent as an ordinary file message, Recent and Favourites kept
// on this device.
//
// Opt-in: data.settings.gif_search (Settings → Privacy, default off). Off, search and anything the relay would fetch
// refuse 409 gifs_opt_in; Recent and Favourites still send, from the bytes kept here. On the wire a GIF is a file whose
// name ends in .gif.mp4 (or .gif.webm): a receiver of before sees a video file, this page a looping bubble (isGifName).
// Kept: data.gifs {recent, fav}, each [{id, title, w, h, size, type, sha256, at}], newest first (RECENT_MAX, FAV_MAX);
// the loop and its still as the page's pictures (store.writePicture: "gif-<id>", "gis-<id>"), gone with the last list
// that names them.
//
//   GET  /api/gifs                       → {search, recent, favourites}
//   GET  /api/gifs/search?q=&pos=&limit= → {results: [{id, title, w, h, preview}], next}
//   GET  /api/gifs/still?id=             → {id, type, data}   the tile's picture (kept, else through the relay)
//   GET  /api/gifs/file?id= | ?sha256=   → {id, name, type, data}   a kept loop's bytes
//   POST /api/gifs/send {to | group, id, title?, w?, h?} → {name, sha256, size, gif}   sent, and first in Recent
//   POST /api/gifs/favourite {id, on, title?, w?, h?}    → the lists
//   POST /api/gifs/remove {id}           → the lists (from Recent and Favourites, its bytes dropped)
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

export const GIF_MAX = 8 * 2 ** 20, STILL_MAX = 512 * 1024, RECENT_MAX = 24, FAV_MAX = 100, LIMIT_MAX = 50;
const ID_RE = /^[A-Za-z0-9]{1,40}$/;
const LOOP_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
const STILL_TYPES = new Set(['image/gif', 'image/png', 'image/jpeg', 'image/webp']);
/** A file name that says GIF: the loop hint on the wire (….gif.mp4, ….gif.webm). */
export const isGifName = (n) => /\.gif\.(mp4|webm)$/i.test(String(n ?? ''));
/** The file name a GIF goes as: its title's words (a-z, 0-9, at most 40), its id, .gif.<ext>. */
export const gifName = (title, id, ext = 'mp4') => `${String(title ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'gif'}-${id}.gif.${ext}`;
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
    if (r.status === 404) refuse(404, 'gifs_unknown', 'this GIF is gone at the provider');
    refuse(502, 'gifs_upstream', typeof r.body?.detail === 'string' ? r.body.detail : `the relay answered ${r.status}`);
  };
  async function loopBytes(id) {
    const kept = loopKept(id);
    if (kept) return { bytes: kept, type: entry(id)?.type ?? 'video/mp4' };
    gate();
    const r = await carrier.relayBytes(`/gifs/${id}`, GIF_MAX);
    if (r.status !== 200) relayFail(r, 'pictures');
    if (!LOOP_TYPES[r.type]) refuse(502, 'gifs_upstream', `the relay sent ${r.type || 'something'}, not a video`);
    if (!r.bytes.length) refuse(502, 'gifs_upstream', 'the relay sent nothing');
    return { bytes: r.bytes, type: r.type };
  }
  async function stillBytes(id) {
    const kept = stillKept(id);
    if (kept) return { bytes: kept, type: 'image/' + (kept[0] === 0x89 ? 'png' : kept[0] === 0xff ? 'jpeg' : kept[0] === 0x52 ? 'webp' : 'gif') };
    gate();
    const r = await carrier.relayBytes(`/gifs/${id}/still`, STILL_MAX);
    if (r.status !== 200) relayFail(r, 'pictures');
    if (!STILL_TYPES.has(r.type)) refuse(502, 'gifs_upstream', 'the relay sent no picture');
    return { bytes: r.bytes, type: r.type };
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
      const r = await carrier.relayHttp('GET', `/gifs?${p}`);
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
      const to = b['to'], group = b['group'];
      if ((to === undefined) === (group === undefined)) refuse(400, 'body', 'to: a contact\'s DID, or group: a group\'s gid');
      const { bytes, type } = await loopBytes(id), name = gifName(meta.title, id, LOOP_TYPES[type]);
      let sent;
      if (group !== undefined && isHome(group)) {
        const upload = bytesToHex(randomBytes(8)), file = routes['POST /api/groups/file'] ?? refuse(404, 'route', 'no groups here');
        for (let off = 0; off < bytes.length; off += 128 * 1024) {
          sent = await file({ group, upload, name, type, size: bytes.length, offset: off, data: b64(bytes.subarray(off, off + 128 * 1024)) });
        }
      } else {
        const send = routes['POST /api/transfers/send'];
        if (!send || !rec) refuse(409, 'transfer_fwd', 'this app sends no file it did not pick');
        const r = bytesToHex(randomBytes(16));
        await rec.write(r, 0, bytes);
        sent = await send({ ...(group !== undefined ? { group } : { to }), rec: r, name });
      }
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
    'POST /api/gifs/remove': (b) => serial(async () => {
      const id = idOf(b['id']);
      G.recent = G.recent.filter((x) => x.id !== id); G.fav = G.fav.filter((x) => x.id !== id);
      drop(id); tidy(); saveData(); changed();
      return lists();
    }),
  };
}
