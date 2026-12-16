// SPDX-License-Identifier: AGPL-3.0-only
// relay/listings.mjs — the market's pointers and its ask lane (contract sigelo-listing/0 and
// sigelo-catalog-ask/0). A pointer says that an account answers asks about one category; the
// catalog itself stays on the publisher's device, and the relay never sees a title, price or text.
//
//   POST   /listings        {username, client_id, password, v: "sigelo-listing/0", cat, kind, ask, hours, exp}:
//                           the login fields of POST /check (auth.mjs: a fresh GET /challenge nonce,
//                           spent here), then one pointer → {ok: true, exp, since, rows, cap}
//                           | {ok: false, check, detail}: listing_bad, listing_cap, pow, a login check
//                           | 429 {ok: false, check: "rate", detail}
//   DELETE /listings        {username, client_id, password, cat, kind?} | {…, all: true} → {ok: true, removed}; all: the
//                           offer and want rows, never the profile's
//   GET    /listings/<cat>  → {ok: true, listings: [{ask, kind, since}]} | 400 listing_bad | 429 rate
//
//   cat    64 lowercase hex: SHA-256("sigelo-listing/0" ‖ the category code, e.g. "unspsc:50201706"), or for a
//          profile SHA-256("sigelo-profile/0" ‖ the original DID) (design/profile.md §3): a "profile" row only
//          under the poster's own (its login's original DID), else listing_bad; the hash of a DID is public, and
//          a row under another's would take its profile lookups
//   kind   "offer", "want" or "profile"; one row per (account, cat, kind): a second POST replaces the first
//   ask    "k/" + 32 lowercase hex: the publisher's ask topic (below); one account's only
//   hours  [[h1, h2], …], at most HOURS_MAX ranges of UTC hours, h1 0..23, h2 1..24, h1 ≠ h2 (h1 > h2
//          wraps past midnight), or null: always
//   exp    Unix seconds, at most LISTING_TTL (30 days) from now; kept to the end of that UTC day.
//          Renewed by posting again.
//
// A free account keeps FREE_ROWS live rows, one drawing on a Pro licence PRO_ROWS (allowance.mjs
// pool). Only an identity that has proven its work posts (allowance.mjs keep). GET answers the rows
// of a category whose ask topic is held now by its own account's session (a live session,
// subscribed to it: the lane below) and whose hours hold the current UTC hour, at most LISTED_MAX,
// drawn at random from those at each GET (in the order of their ask topics, as before 0.1.27, a few
// dozen identities with ask topics sorting first kept every other row of a category out for good). It names no account, DID or client id: `since` is the start of
// the UTC day the row was first posted. Table listings, WITHOUT ROWID, times by the UTC day (db.mjs
// header), rebuilt in key order by the sweep; an erasure drops an account's rows (db.mjs ERASED).
//
// Brakes, per /24 or /48 (auth.mjs prefixOf): WRITES POSTs and DELETEs per 10 minutes, counted
// before the body or the login; FETCHES GETs per 10 minutes, and FETCHES_ALL relay-wide with a fair
// share (park.mjs fairCeiling).
//
// The ask lane, k/<32 hex>, memory only (nothing of it reaches the database or the log; /stats
// counts asks):
//   - an ask topic is one a live listing row names. Only that row's account subscribes (granted
//     QoS 0; another identity: ask_taken). A publish to it is an ask (sigelo-catalog-ask/0, opaque,
//     at most ASK_BYTES): from a session whose identity has proven work (pow), ASKS per account per
//     10 minutes (ask_rate), only while its publisher's session holds the topic (else no_reader).
//   - any other k/ topic is a reply topic: the first identity to subscribe holds it (granted QoS 0;
//     another: ask_taken), past proof of work, at most REPLY_PER_ACCOUNT at once (ask_full), for
//     ASK_TTL seconds, renewed by each ask its holder sends. Only an account that one of its holder's
//     asks reached in the last ASK_TTL seconds publishes to it (else ask_unasked): frames of at
//     most FRAME_BYTES, ASK_REPLY_BYTES per ask in all (ask_budget).
//   A delivery goes only to the session holding the topic now. Unsubscribing, or the session's end,
//   frees it. Refusals reach the client on $sigelo/notice (mailbox.mjs).
import { createHash, randomInt } from 'node:crypto';
import { DAY, dayOf } from './db.mjs';
import { fairCeiling } from './park.mjs';

export const LISTING_V = 'sigelo-listing/0', ASK_V = 'sigelo-catalog-ask/0';
export const ASK = /^k\/[0-9a-f]{32}$/, CAT_RE = /^[0-9a-f]{64}$/;
export const LISTING_TTL = 30 * DAY, LISTING_SKEW = 300, FREE_ROWS = 20, PRO_ROWS = 200, HOURS_MAX = 8, LISTED_MAX = 100;
export const WRITES = { n: 60, window: 600 }, FETCHES = { n: 120, window: 600 }, FETCHES_ALL = { n: 12000, window: 600 };
export const ASK_BYTES = 4096, FRAME_BYTES = 256 * 1024, ASK_REPLY_BYTES = 16 * 1024 * 1024, ASK_TTL = 60;
export const ASKS = { n: 10, window: 600 }, REPLY_PER_ACCOUNT = 16, LANE_MAX = 100000;
export const LOGIN_FIELDS = ['username', 'client_id', 'password'];
export const LISTING_FIELDS = [...LOGIN_FIELDS, 'v', 'cat', 'kind', 'ask', 'hours', 'exp'];
const KINDS = ['offer', 'want', 'profile'];
/** A profile's category: hex SHA-256("sigelo-profile/0" ‖ the original DID). */
export const profileCat = (original) => createHash('sha256').update(`sigelo-profile/0${original}`).digest('hex');
const SCHEMA = `
CREATE TABLE IF NOT EXISTS listings (
  cat_hash  TEXT NOT NULL,      -- hex SHA-256("sigelo-listing/0" ‖ the category code)
  kind      TEXT NOT NULL,      -- offer | want | profile
  account   TEXT NOT NULL,      -- the publisher's account (auth.mjs)
  ask_topic TEXT NOT NULL,      -- k/<32 hex>
  hours     TEXT,               -- JSON [[h1, h2], …] of UTC hours; NULL: always
  since     INTEGER NOT NULL,   -- the start of the UTC day it was first posted
  exp       INTEGER NOT NULL,   -- the end of the UTC day it ends on
  PRIMARY KEY (cat_hash, kind, account)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS listings_account ON listings (account);
CREATE INDEX IF NOT EXISTS listings_ask ON listings (ask_topic);
`;

export class ListingError extends Error { constructor(check, why) { super(`${check}: ${why}`); this.check = check; this.detail = why; } }
const fail = (check, why) => { throw new ListingError(check, why); };
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Whether `hours` (the parsed column: null or [[h1, h2], …]) holds UTC hour h. */
export function inHours(hours, h) {
  if (hours === null) return true;
  return hours.some(([a, b]) => (a < b ? h >= a && h < b : h >= a || h < b));
}

// A listing's fields (the header), before any login: → { cat, kind, ask, hours, exp }, or throws listing_bad.
function readListing(body, now) {
  if (body.v !== LISTING_V) fail('listing_bad', `v: want "${LISTING_V}"`);
  if (typeof body.cat !== 'string' || !CAT_RE.test(body.cat)) fail('listing_bad', 'cat: 64 lowercase hex digits, SHA-256("sigelo-listing/0" ‖ the category code)');
  if (!KINDS.includes(body.kind)) fail('listing_bad', 'kind: "offer", "want" or "profile"');
  if (typeof body.ask !== 'string' || !ASK.test(body.ask)) fail('listing_bad', 'ask: "k/" and 32 lowercase hex digits, your ask topic');
  const h = body.hours;
  if (h !== null) {
    const hour = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
    if (!Array.isArray(h) || h.length < 1 || h.length > HOURS_MAX || !h.every((r) => Array.isArray(r) && r.length === 2 && hour(r[0], 0, 23) && hour(r[1], 1, 24) && r[0] !== r[1])) {
      fail('listing_bad', `hours: null, or 1 to ${HOURS_MAX} ranges [h1, h2] of UTC hours, h1 0 to 23, h2 1 to 24, h1 ≠ h2`);
    }
  }
  if (!Number.isSafeInteger(body.exp) || body.exp <= now || body.exp > now + LISTING_TTL + LISTING_SKEW) fail('listing_bad', `exp: Unix seconds, within ${LISTING_TTL / DAY} days from now (post again to renew)`);
  return { cat: body.cat, kind: body.kind, ask: body.ask, hours: h === null ? null : JSON.stringify(h), exp: body.exp };
}

/**
 * db: db.mjs; clock() → Unix seconds; pro(account, now): whether it draws on a Pro licence;
 * policy: allowance.mjs's (sender: proof of work); stats: stats.mjs's (count 'asks').
 * Limits are overridable for tests. → { http, lane, sweep, count }.
 */
export function market({ db, clock, pro = () => false, policy = {}, stats = null, freeRows = FREE_ROWS, proRows = PRO_ROWS, listedMax = LISTED_MAX,
  writes = WRITES, fetches = FETCHES, fetchesAll = FETCHES_ALL, asks = ASKS, askTtl = ASK_TTL, replyBytes = ASK_REPLY_BYTES }) {
  db.rebuild(SCHEMA, ['listings']);
  db.keepSorted(SCHEMA, ['listings']);
  const p = (sql) => db.raw.prepare(sql);
  const q = {
    get: p('SELECT since FROM listings WHERE cat_hash = ? AND kind = ? AND account = ?'),
    put: p('INSERT OR REPLACE INTO listings (cat_hash, kind, account, ask_topic, hours, since, exp) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    mine: p('SELECT count(*) AS n FROM listings WHERE account = ? AND exp > ? AND NOT (cat_hash = ? AND kind = ?)'),
    askOther: p('SELECT 1 AS x FROM listings WHERE ask_topic = ? AND account <> ? AND exp > ? LIMIT 1'),
    askOwner: p('SELECT account FROM listings WHERE ask_topic = ? AND exp > ? LIMIT 1'),
    byCat: p('SELECT kind, account, ask_topic, hours, since FROM listings WHERE cat_hash = ? AND exp > ? ORDER BY ask_topic'),
    dropOne: p('DELETE FROM listings WHERE account = ? AND cat_hash = ?'),
    dropKind: p('DELETE FROM listings WHERE account = ? AND cat_hash = ? AND kind = ?'),
    // all: the market's rows; a profile's row goes by its own DELETE {cat, kind: "profile"} (or lapses).
    dropAll: p("DELETE FROM listings WHERE account = ? AND kind <> 'profile'"),
    expired: p('DELETE FROM listings WHERE exp <= ?'),
    live: p('SELECT count(*) AS n FROM listings WHERE exp > ?'),
  };

  // ---- brakes: fixed windows per prefix (park.mjs charge's shape) ----
  const rates = new Map();   // kind + prefix → { window, n }
  const all = fairCeiling(fetchesAll);
  const rated = (w, window, now, why) => { throw Object.assign(new ListingError('rate', why), { retryAfter: Math.max(1, Math.ceil((w + 1) * window - now)) }); };
  function charge(kind, prefix, now) {
    const rule = kind === 'write' ? writes : fetches, w = Math.floor(now / rule.window), k = `${kind} ${prefix}`;
    let r = rates.get(k);
    if (!r || r.window !== w) {
      if (rates.size > 100000) for (const [key, x] of rates) if (x.window !== Math.floor(now / (key.startsWith('write') ? writes : fetches).window)) rates.delete(key);
      r = { window: w, n: 0 };
      rates.set(k, r);
    }
    if (++r.n > rule.n) rated(w, rule.window, now, kind === 'write' ? `more than ${rule.n} listing changes from this network in ${rule.window / 60} minutes: wait` : `more than ${rule.n} listing lookups from this network in ${rule.window / 60} minutes: wait`);
    if (kind !== 'fetch') return;
    const o = all(prefix, now);
    if (o !== undefined) rated(o.w, o.window, now, `more listing lookups on this relay than it serves in ${o.window / 60} minutes: wait`);
  }

  // ---- the lane (the header) ----
  const holders = new Map();    // topic → { client, account, kind: 'ask' | 'reply', exp }
  const byClient = new Map();   // Aedes client → Set of the k/ topics it holds
  const replies = new Map();    // account → reply topics it holds
  const askCount = new Map();   // account → { window, n }
  const grants = new Map();     // answerer account + ' ' + asker account → { exp, left }
  const ownerOf = (topic, now) => q.askOwner.get(topic, now)?.account;
  const liveHolder = (topic, now) => {
    const h = holders.get(topic);
    return h !== undefined && (h.kind === 'ask' || h.exp > now) ? h : undefined;
  };
  function release(topic) {
    const h = holders.get(topic);
    if (!h) return;
    holders.delete(topic);
    const s = byClient.get(h.client);
    s?.delete(topic);
    if (s?.size === 0) byClient.delete(h.client);
    if (h.kind === 'reply') { const n = (replies.get(h.account) ?? 1) - 1; if (n > 0) replies.set(h.account, n); else replies.delete(h.account); }
  }
  function hold(topic, client, account, kind, now) {
    release(topic);
    holders.set(topic, { client, account, kind, exp: now + askTtl });
    let s = byClient.get(client);
    if (!s) { s = new Set(); byClient.set(client, s); }
    s.add(topic);
    if (kind === 'reply') replies.set(account, (replies.get(account) ?? 0) + 1);
  }

  const lane = {
    // A SUBSCRIBE to a k/ topic by client (session: auth.mjs's), after the subscribe brake. → null
    // (granted, QoS 0) or { code, detail }.
    subscribe(client, session, topic) {
      const now = clock(), owner = ownerOf(topic, now);
      if (owner !== undefined) {
        if (owner !== session.account) return { code: 'ask_taken', detail: 'this ask topic belongs to another identity\'s listing' };
        hold(topic, client, owner, 'ask', now);
        return null;
      }
      const h = liveHolder(topic, now);
      if (h && h.account !== session.account) return { code: 'ask_taken', detail: 'another identity holds this reply topic' };
      const pw = policy.sender?.({ sender: session.account, now });
      if (pw) return pw;
      if (!h || h.kind !== 'reply') {
        if ((replies.get(session.account) ?? 0) >= REPLY_PER_ACCOUNT) return { code: 'ask_full', detail: `this identity holds ${REPLY_PER_ACCOUNT} reply topics, the most there are: unsubscribe one` };
        if (holders.size >= LANE_MAX) return { code: 'ask_full', detail: 'this relay holds no more ask topics now: try again shortly' };
      }
      hold(topic, client, session.account, 'reply', now);
      return null;
    },
    // A PUBLISH to a k/ topic. → null (routed by the broker to the holder) or { code, detail }.
    publish(client, session, packet) {
      const topic = packet.topic, size = packet.payload.length, now = clock(), owner = ownerOf(topic, now);
      if (owner !== undefined) {
        if (size > ASK_BYTES) return { code: 'too_large', detail: `an ask is at most ${ASK_BYTES} bytes` };
        const pw = policy.sender?.({ sender: session.account, now });
        if (pw) return pw;
        const h = holders.get(topic);
        if (!h || h.kind !== 'ask' || h.account !== owner) return { code: 'no_reader', detail: 'the publisher is not online now: ask again later' };
        const w = Math.floor(now / asks.window);
        let c = askCount.get(session.account);
        if (!c || c.window !== w) { c = { window: w, n: 0 }; askCount.set(session.account, c); }
        if (c.n >= asks.n) return { code: 'ask_rate', detail: `${asks.n} asks per identity in ${asks.window / 60} minutes, the most: wait` };
        c.n++;
        grants.set(`${owner} ${session.account}`, { exp: now + askTtl, left: replyBytes });
        for (const t of byClient.get(client) ?? []) { const r = holders.get(t); if (r.kind === 'reply' && r.account === session.account) r.exp = now + askTtl; }
        stats?.count('asks');
        return null;
      }
      const h = liveHolder(topic, now);
      if (!h || h.kind !== 'reply') return { code: 'no_reader', detail: 'nobody holds this reply topic now' };
      if (size > FRAME_BYTES) return { code: 'too_large', detail: `an answer frame is at most ${FRAME_BYTES} bytes` };
      const pw = policy.sender?.({ sender: session.account, now });
      if (pw) return pw;
      const g = grants.get(`${session.account} ${h.account}`);
      if (!g || g.exp <= now) return { code: 'ask_unasked', detail: `no ask from this reader reached you in the last ${askTtl} s` };
      if (size > g.left) return { code: 'ask_budget', detail: `an answer is at most ${replyBytes} bytes per ask` };
      g.left -= size;
      return null;
    },
    // Every delivery of a k/ publish: only to the session holding the topic now. → packet or null.
    forward(client, packet) {
      const h = liveHolder(packet.topic, clock());
      return h && h.client === client ? packet : null;
    },
    unsubscribe(client, topics) { for (const t of topics) if (ASK.test(t) && holders.get(t)?.client === client) release(t); },
    // The session of client ended: its topics are free.
    gone(client) { for (const t of [...(byClient.get(client) ?? [])]) release(t); },
    // GET /listings: whether account's session holds this ask topic now.
    answering: (topic, account) => { const h = holders.get(topic); return h !== undefined && h.kind === 'ask' && h.account === account; },
  };

  // ---- HTTP (auth.mjs passes its helpers: send, body, login, prefix) ----
  async function http(req, url, { send, body: readBody, login, prefix }) {
    const now = clock();
    const refuse = (e) => {
      if (!(e instanceof ListingError)) throw e;
      return send(e.check === 'rate' ? 429 : 200, { ok: false, check: e.check, detail: e.detail }, e.retryAfter);
    };
    if (req.method === 'GET' && url.pathname.startsWith('/listings/')) {
      try { charge('fetch', prefix, now); } catch (e) { return refuse(e); }
      const cat = url.pathname.slice('/listings/'.length);
      if (!CAT_RE.test(cat)) return send(400, { ok: false, check: 'listing_bad', detail: 'want GET /listings/<64 lowercase hex>' });
      const hour = new Date(now * 1000).getUTCHours(), out = [];
      for (const r of q.byCat.all(cat, now)) {
        if (lane.answering(r.ask_topic, r.account) && inHours(r.hours === null ? null : JSON.parse(r.hours), hour)) out.push({ ask: r.ask_topic, kind: r.kind, since: r.since });
      }
      // A random listedMax of them (Fisher-Yates, the first listedMax places only).
      for (let i = 0; i < Math.min(listedMax, out.length - 1); i++) {
        const j = i + randomInt(out.length - i);
        [out[i], out[j]] = [out[j], out[i]];
      }
      return send(200, { ok: true, listings: out.slice(0, listedMax) });
    }
    if (url.pathname !== '/listings' || (req.method !== 'POST' && req.method !== 'DELETE')) return send(405, { error: `no ${req.method} ${url.pathname}: POST /listings, DELETE /listings, GET /listings/<cat>` });
    try { charge('write', prefix, now); } catch (e) { return refuse(e); }
    const b = await readBody();
    if (!isObject(b) || !LOGIN_FIELDS.every((k) => typeof b[k] === 'string')) return send(400, { error: `want {${LOGIN_FIELDS.join(', ')}, …}: POST /check's login fields, then the listing` });
    if (req.method === 'POST') {
      const keys = Object.keys(b);
      if (keys.length !== LISTING_FIELDS.length || !LISTING_FIELDS.every((k) => Object.hasOwn(b, k))) return send(400, { error: `want {${LISTING_FIELDS.join(', ')}}` });
      let l;
      try { l = readListing(b, now); } catch (e) { return refuse(e); }
      const o = await login(b);
      if (!o.ok) return send(200, { ok: false, check: o.check, detail: o.detail });
      if (!o.session.durable) return send(200, { ok: false, check: 'pow', detail: 'a new identity lists after its first login with proof of work: run inbox, then publish again' });
      const account = o.session.account, t = clock();
      try {
        if (l.kind === 'profile' && l.cat !== profileCat(o.session.original)) fail('listing_bad', 'cat: a profile row goes under SHA-256("sigelo-profile/0" ‖ your own original DID) only');
        const h = liveHolder(l.ask, t);
        if (q.askOther.get(l.ask, account, t) || (h && h.account !== account)) fail('listing_bad', 'ask: another identity uses this topic; make a new one');
        const cap = pro(account, t) ? proRows : freeRows, have = q.mine.get(account, t, l.cat, l.kind).n;
        if (have >= cap) fail('listing_cap', `this identity keeps ${cap} listings on this relay, its most${cap === freeRows ? ` (Pro: ${proRows})` : ''}: remove one first`);
        const since = q.get.get(l.cat, l.kind, account)?.since ?? dayOf(t);
        const exp = Math.ceil(Math.min(l.exp, t + LISTING_TTL) / DAY) * DAY;
        db.settle(() => db.tx(() => q.put.run(l.cat, l.kind, account, l.ask, l.hours, since, exp)));
        // Held already as a reply topic by this account's session: an ask topic from now on.
        if (h && h.kind === 'reply') hold(l.ask, h.client, account, 'ask', t);
        return send(200, { ok: true, exp, since, rows: have + 1, cap });
      } catch (e) { return refuse(e); }
    }
    // DELETE
    const extra = Object.keys(b).filter((k) => !LOGIN_FIELDS.includes(k)).sort().join();
    const one = (extra === 'cat' || extra === 'cat,kind') && typeof b.cat === 'string' && CAT_RE.test(b.cat) && (b.kind === undefined || KINDS.includes(b.kind));
    if (!one && !(extra === 'all' && b.all === true)) return send(400, { error: `want {${LOGIN_FIELDS.join(', ')}, cat, kind?} or {…, all: true}` });
    const o = await login(b);
    if (!o.ok) return send(200, { ok: false, check: o.check, detail: o.detail });
    const account = o.session.account;
    const r = db.settle(() => db.tx(() => (b.all === true ? q.dropAll.run(account) : b.kind === undefined ? q.dropOne.run(account, b.cat) : q.dropKind.run(account, b.cat, b.kind))));
    return send(200, { ok: true, removed: Number(r.changes) });
  }

  // Each minute (server.mjs): expired rows, reply topics, grants and ask windows go.
  function sweep(now = clock()) {
    const n = Number(db.tx(() => q.expired.run(now)).changes);
    for (const [t, h] of holders) if (h.kind === 'reply' && h.exp <= now) release(t);
    for (const [k, g] of grants) if (g.exp <= now) grants.delete(k);
    for (const [a, c] of askCount) if (c.window !== Math.floor(now / asks.window)) askCount.delete(a);
    for (const [k, r] of rates) if (r.window !== Math.floor(now / (k.startsWith('write') ? writes : fetches).window)) rates.delete(k);
    return n;
  }
  const count = (now = clock()) => Number(q.live.get(now).n);
  return { http, lane, sweep, count };
}
