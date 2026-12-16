// SPDX-License-Identifier: AGPL-3.0-only
// relay/gifs.mjs — GIF search for the apps (design/gifs.md), through the relay so the search provider never sees the phone.
//
//   GET /gifs?q=<words>&pos=<next>&limit=<1..50>
//        → {ok: true, results: [{id, title, url, preview, w, h}], next: <pos> | null}
//          url and preview are paths on this relay (/gifs/<id>, /gifs/<id>/still): the provider's own
//          addresses never leave it, so the app fetches nothing from the provider.
//   GET /gifs/<id>        the loop (MP4), streamed, at most GIF_MAX bytes
//   GET /gifs/<id>/still  its still (preview), at most STILL_MAX bytes
//   GET /gifs/status      → {configured: true | false}: whether this relay has a key (the app shows its search switch only
//                         then); nothing else said, no brake charged, never 503
//   Refusals: 503 gifs_off (no RELAY_TENOR_KEY), 429 rate (Retry-After), 400 gifs_query, 404 gifs_unknown,
//   502 gifs_upstream (the provider failed or sent too much).
//
// The provider is Tenor's public v2 API, called with the relay operator's key (RELAY_TENOR_KEY). Each call
// is the relay's own: the query words, the operator's key and client_key "sigelo-relay", nothing else. No
// header of the client is passed on (no address, X-Real-IP, user agent, language, cookie or referrer);
// the provider's response headers are not passed back (no Set-Cookie, no tracing): the relay writes its
// own. Answers are cached CACHE_SECONDS per query (search) and per id (stills), so the same words from
// many phones reach the provider once. Braked per /24 or /48 (SEARCHES, MEDIA) and relay-wide
// (SEARCHES_ALL, the provider's quota). Searches are counted per UTC day for the operator's /stats
// (stats.mjs gif_queries); a query's words are never logged or kept past the cache.
export const TENOR = 'https://tenor.googleapis.com/v2';
export const GIF_MAX = 8 * 1024 * 1024, STILL_MAX = 512 * 1024, ANSWER_MAX = 1024 * 1024, CACHE_SECONDS = 600, UPSTREAM_MS = 8000;
export const SEARCHES = { n: 30, window: 60 }, MEDIA = { n: 300, window: 60 }, SEARCHES_ALL = { n: 600, window: 60 };
export const LIMIT_DEFAULT = 24, LIMIT_MAX = 50, Q_MAX = 100;
const ID_RE = /^[A-Za-z0-9]{1,40}$/, POS_RE = /^[\x21-\x7e]{1,128}$/;
const MEDIA_FILTER = 'tinymp4,mp4,tinygifpreview,nanogifpreview,gifpreview';
const TYPES = new Set(['video/mp4', 'video/webm', 'image/gif', 'image/png', 'image/jpeg', 'image/webp']);
const KEEP_MEDIA = 20000, STILLS_BYTES = 16 * 1024 * 1024;

class GifError extends Error {
  constructor(status, check, detail, retryAfter) { super(detail); this.status = status; this.check = check; this.detail = detail; this.retryAfter = retryAfter; }
}
const fail = (status, check, detail, retryAfter) => { throw new GifError(status, check, detail, retryAfter); };

// A Tenor result → the app's row and what the relay keeps of it (the provider's addresses), or null without a loop small enough.
function readResult(x) {
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !ID_RE.test(x.id)) return null;
  const f = x.media_formats && typeof x.media_formats === 'object' ? x.media_formats : {};
  const usable = (m, max) => m && typeof m.url === 'string' && /^https?:\/\//.test(m.url) && !(Number(m.size) > max) ? m : null;
  const loop = usable(f.tinymp4, GIF_MAX) ?? usable(f.mp4, GIF_MAX);
  if (!loop) return null;
  const still = usable(f.tinygifpreview, STILL_MAX) ?? usable(f.nanogifpreview, STILL_MAX) ?? usable(f.gifpreview, STILL_MAX);
  const dims = Array.isArray(loop.dims) ? loop.dims : [];
  const side = (v) => (Number.isSafeInteger(v) && v > 0 && v <= 10000 ? v : null);
  const title = String(x.title || x.content_description || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100);
  return {
    row: { id: x.id, title, url: `/gifs/${x.id}`, preview: still ? `/gifs/${x.id}/still` : null, w: side(dims[0]), h: side(dims[1]) },
    keep: { loop: loop.url, still: still?.url ?? null },
  };
}

/**
 * key: the operator's Tenor key, or null (every route answers 503 gifs_off); clock() → Unix seconds; stats: stats.mjs's
 * (count 'gif_queries'); upstream: the API's base (tests: a fake); fetch: the transport (tests); mediaHosts(url) → whether a
 * media address the provider gave may be fetched (default: https on tenor.com or the upstream's own origin).
 * → { on, http(req, res, url, { send, prefix }), sweep(now) }.
 */
export function gifs({ key = null, clock, stats = null, log = () => {}, upstream = TENOR, fetch: get = globalThis.fetch, searches = SEARCHES, media = MEDIA, searchesAll = SEARCHES_ALL, cacheSeconds = CACHE_SECONDS, mediaHosts = null }) {
  const base = String(upstream).replace(/\/+$/, ''), origin = new URL(base).origin;
  const hostOk = mediaHosts ?? ((u) => { try { const x = new URL(u); return x.origin === origin || (x.protocol === 'https:' && (x.hostname === 'tenor.com' || x.hostname.endsWith('.tenor.com'))); } catch { return false; } });
  const found = new Map();   // query key → { at, body }
  const kept = new Map();    // id → { loop, still, at }: the provider's addresses, never sent out
  const stills = new Map();  // id → { at, type, bytes }
  let stillBytes = 0;
  const rates = new Map();   // kind + prefix → { window, n }

  // ---- brakes: fixed windows (listings.mjs charge's shape)
  function charge(kind, prefix, now) {
    const rule = kind === 'search' ? searches : kind === 'all' ? searchesAll : media, w = Math.floor(now / rule.window), k = `${kind} ${prefix}`;
    let r = rates.get(k);
    if (!r || r.window !== w) { r = { window: w, n: 0 }; rates.set(k, r); }
    if (++r.n <= rule.n) return;
    const after = Math.max(1, Math.ceil((w + 1) * rule.window - now));
    fail(429, 'rate', kind === 'all' ? `more GIF searches on this relay than it makes in ${rule.window} s: wait` : `more than ${rule.n} GIF ${kind === 'search' ? 'searches' : 'pictures'} from this network in ${rule.window} s: wait`, after);
  }

  // ---- the provider: the relay's own request, its own headers only
  const HEADERS = { accept: 'application/json, video/mp4, image/*', 'user-agent': 'sigelo-relay' };
  async function upstreamGet(url) {
    let r;
    try { r = await get(url, { headers: HEADERS, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(UPSTREAM_MS) }); } catch (e) {
      log(`gifs upstream ${e.name === 'TimeoutError' ? 'timeout' : 'unreachable'}`);
      fail(502, 'gifs_upstream', 'the GIF provider did not answer: try again');
    }
    if (!r.ok) {
      try { await r.body?.cancel(); } catch {}
      log(`gifs upstream ${r.status}`);
      fail(502, 'gifs_upstream', `the GIF provider answered ${r.status}: try again later`);
    }
    return r;
  }
  async function readAll(r, max) {
    if (Number(r.headers.get('content-length') ?? 0) > max) { try { await r.body?.cancel(); } catch {} fail(502, 'gifs_upstream', 'the GIF provider sent more than this relay passes on'); }
    const parts = [];
    let n = 0;
    for await (const c of r.body ?? []) {
      n += c.length;
      if (n > max) fail(502, 'gifs_upstream', 'the GIF provider sent more than this relay passes on');
      parts.push(c);
    }
    return Buffer.concat(parts);
  }
  const apiUrl = (path, params) => `${base}/${path}?${new URLSearchParams({ ...params, key, client_key: 'sigelo-relay', media_filter: MEDIA_FILTER, contentfilter: 'medium' })}`;
  const remember = (rows, now) => {
    for (const x of rows) {
      kept.delete(x.row.id);
      kept.set(x.row.id, { ...x.keep, at: now });
    }
    while (kept.size > KEEP_MEDIA) kept.delete(kept.keys().next().value);
  };
  async function apiJson(path, params) {
    const r = await upstreamGet(apiUrl(path, params));
    let v;
    try { v = JSON.parse((await readAll(r, ANSWER_MAX)).toString('utf8')); } catch (e) { if (e instanceof GifError) throw e; fail(502, 'gifs_upstream', 'the GIF provider sent something unreadable'); }
    return v && typeof v === 'object' ? v : {};
  }

  async function search(url, prefix, now) {
    charge('search', prefix, now);
    const q = (url.searchParams.get('q') ?? '').replace(/\s+/g, ' ').trim(), pos = url.searchParams.get('pos') ?? '', lim = url.searchParams.get('limit');
    if (q === '' || q.length > Q_MAX) fail(400, 'gifs_query', `q: 1 to ${Q_MAX} characters`);
    if (pos !== '' && !POS_RE.test(pos)) fail(400, 'gifs_query', 'pos: the next answer\'s pos, as it came');
    const limit = lim === null ? LIMIT_DEFAULT : /^\d{1,2}$/.test(lim) && Number(lim) >= 1 && Number(lim) <= LIMIT_MAX ? Number(lim) : fail(400, 'gifs_query', `limit: 1 to ${LIMIT_MAX}`);
    stats?.count('gif_queries');
    const k = `${q.toLowerCase()}\n${pos}\n${limit}`, hit = found.get(k);
    if (hit && now - hit.at < cacheSeconds) return hit.body;
    charge('all', '*', now);
    const v = await apiJson('search', { q, limit: String(limit), ...(pos !== '' && { pos }) });
    const rows = (Array.isArray(v.results) ? v.results : []).map(readResult).filter(Boolean);
    remember(rows, now);
    const next = typeof v.next === 'string' && v.next !== '' && v.next !== '0' && POS_RE.test(v.next) ? v.next : null;
    const body = { ok: true, results: rows.map((x) => x.row), next };
    found.set(k, { at: now, body });
    return body;
  }
  // The provider's addresses for an id: kept from a search, else asked (posts), so an id from an older search still works.
  async function addressOf(id, now) {
    const k = kept.get(id);
    if (k && now - k.at < cacheSeconds * 6) return k;
    charge('all', '*', now);
    const v = await apiJson('posts', { ids: id });
    const rows = (Array.isArray(v.results) ? v.results : []).map(readResult).filter((x) => x && x.row.id === id);
    if (!rows.length) fail(404, 'gifs_unknown', 'no such GIF at the provider');
    remember(rows, now);
    return kept.get(id);
  }
  const typeOf = (r, fallback) => { const t = String(r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase(); return TYPES.has(t) ? t : fallback; };

  async function http(req, res, url, { send, prefix }) {
    const now = clock();
    try {
      if (req.method !== 'GET') fail(405, 'gifs_query', `no ${req.method} ${url.pathname}: GET /gifs?q=…, GET /gifs/<id>, GET /gifs/<id>/still`);
      if (url.pathname === '/gifs/status') return send(200, { configured: Boolean(key) });
      if (!key) fail(503, 'gifs_off', 'GIF search is off on this relay');
      if (url.pathname === '/gifs') return send(200, await search(url, prefix, now));
      const m = /^\/gifs\/([A-Za-z0-9]{1,40})(\/still)?$/.exec(url.pathname);
      if (!m) fail(404, 'gifs_unknown', 'want GET /gifs/<id> or /gifs/<id>/still');
      charge('media', prefix, now);
      const id = m[1], still = m[2] !== undefined;
      if (still) {
        let s = stills.get(id);
        if (!s || now - s.at >= cacheSeconds) {
          const a = await addressOf(id, now);
          if (!a.still || !hostOk(a.still)) fail(404, 'gifs_unknown', 'this GIF has no still');
          const r = await upstreamGet(a.still), bytes = await readAll(r, STILL_MAX);
          if (s) { stills.delete(id); stillBytes -= s.bytes.length; }
          s = { at: now, type: typeOf(r, 'image/gif'), bytes };
          stills.set(id, s); stillBytes += bytes.length;
          for (const [i, x] of stills) { if (stillBytes <= STILLS_BYTES) break; stills.delete(i); stillBytes -= x.bytes.length; }
        }
        res.writeHead(200, { 'content-type': s.type, 'content-length': String(s.bytes.length), 'cache-control': 'no-store' });
        return res.end(s.bytes);
      }
      const a = await addressOf(id, now);
      if (!hostOk(a.loop)) fail(404, 'gifs_unknown', 'this GIF is not one the relay passes on');
      const r = await upstreamGet(a.loop), len = Number(r.headers.get('content-length') ?? NaN);
      if (len > GIF_MAX) { try { await r.body?.cancel(); } catch {} fail(502, 'gifs_upstream', `this GIF is over ${GIF_MAX / 2 ** 20} MiB`); }
      // Streamed: the relay holds a chunk at a time. Past GIF_MAX (a length that lied) the connection is cut.
      res.writeHead(200, { 'content-type': typeOf(r, 'video/mp4'), ...(Number.isSafeInteger(len) && { 'content-length': String(len) }), 'cache-control': 'no-store' });
      let n = 0;
      try {
        for await (const c of r.body ?? []) {
          n += c.length;
          if (n > GIF_MAX) { res.destroy(); return; }
          if (!res.write(c)) await new Promise((ok) => res.once('drain', ok));
        }
      } catch { res.destroy(); return; }
      return res.end();
    } catch (e) {
      if (!(e instanceof GifError)) throw e;
      return send(e.status, { ok: false, check: e.check, detail: e.detail }, e.retryAfter);
    }
  }

  function sweep(now = clock()) {
    for (const [k, x] of found) if (now - x.at >= cacheSeconds) found.delete(k);
    for (const [k, x] of kept) if (now - x.at >= cacheSeconds * 6) kept.delete(k);
    for (const [k, x] of stills) if (now - x.at >= cacheSeconds) { stills.delete(k); stillBytes -= x.bytes.length; }
    for (const [k, r] of rates) {
      const rule = k.startsWith('search ') ? searches : k.startsWith('all ') ? searchesAll : media;
      if (r.window !== Math.floor(now / rule.window)) rates.delete(k);
    }
  }
  return { on: Boolean(key), http, sweep, cached: () => ({ searches: found.size, ids: kept.size, stills: stills.size }) };
}
