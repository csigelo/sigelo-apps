// SPDX-License-Identifier: AGPL-3.0-only
// relay/push.mjs — UnifiedPush wakes, sigelo-push/0 (relay/deploy/README.md "Push (ntfy)"): the relay is the
// push "application server" of a phone whose app is not connected.
//
// Register: a session publishes (QoS 1) to $sigelo/push the JSON
//   {"v": "sigelo-push/0", "endpoint": <https URL>, "p256dh": <base64url, 65 bytes>, "auth": <base64url, 16 bytes>}
// (the endpoint its UnifiedPush distributor gave it, a capability URL, and its RFC 8291 keys), or an
// empty payload to unregister. One registration per identity (account): a new one replaces the last.
// A refusal comes on $sigelo/notice as {code: "push", detail}; the publish is never delivered to
// anyone. GET /challenge says `push: "sigelo-push/0"` when this relay takes it, so a client never
// sends the topic to a relay that would close its session for it.
//
// Wake: a message stored for an account whose session is not connected (mailbox.mjs) → one POST to
// its endpoint: RFC 8291 (aes128gcm, RFC 8188) encrypting WAKE, 32 bytes that are the same for every
// cause: no account, no sender, no kind, no count. VAPID (RFC 8292) names this relay. At most one
// until the account next logs in (connected), or until REWAKE_MS have passed with the account still
// away (its first wake dismissed or lost: a message stored then wakes it again; before 2026-12-05 a
// dismissed "New activity" meant silence until the app was opened), at least GAP_MS apart (a later
// one waits, never dropped), at most IN_FLIGHT POSTs at once and QUEUE waiting relay-wide (past
// that: dropped and logged), at most HOST_IN_FLIGHT of them to one endpoint host (the rest wait for
// that host's next free slot). A 404 or 410 deletes the registration (the distributor forgot it);
// any other failure (a 5xx, a timeout) lets a later message try again after a backoff of its own,
// GAP_MS doubling with each failure in a row up to FAIL_MAX_MS, and FAIL_DROP failures in a row delete
// the registration (the app registers again at its next login): an endpoint that answers 503 to every
// POST was tried each GAP_MS, and a few dozen such accounts held every POST slot. The reader's connection closing with
// messages still queued for it wakes it too (mailbox.mjs gone: they were written to a socket that
// was dead, and nothing else would have).
//
// Unacknowledged: a session counts as connected until its keepalive runs out (1.5 × its keepalive,
// minutes for a phone), and a phone frozen in Doze can keep its socket (and even its pings) alive
// without running the app. So a QoS 1 delivery to a connected session that no PUBACK follows in
// UNACKED_MS (RELAY_PUSH_UNACKED_MS; 0 = off) wakes the account as if it were away (wake: the same
// dedupe and REWAKE_MS). One timer per account, started by a delivery when none runs; any PUBACK
// stops it (restarted from then while deliveries are still unacknowledged); a ping does not; the
// session's end drops it (gone wakes then). A timer that fired starts again only with the next
// delivery. Counted (stats.mjs): wakes sent, and wakes this rule asked for; nothing else.
//
// Test (the app's Settings → Notifications → Check): the session publishes {"v": "sigelo-push/0", "test": true} to
// $sigelo/push; TEST_MS later one wake goes to its registered endpoint, the same WAKE as any other, past the dedupe above
// (no message waits; the phone shows that a push came). One a minute per account (TEST_EVERY_MS); no registration, or
// sooner: refused {code: "push", detail}. A relay before this refuses the shape the same way (want exactly …).
//
// Kinds and the device's answer (2026-12-13, design/push.md §7): a registration that adds "wake": 1
// (sent only to a relay whose GET /challenge says push_wake: 1) gets the second layout of the 32
// bytes: the label, 0x01, a kind (m: a chat envelope, a message or a call's signal alike; o: anything
// else; c: a call, kept for a sender that marks one, never derived here today), then a 12-byte token.
// The kind is what the relay sees anyway: the topic (m/, i/, a home group) and the envelope's clear kind
// byte, never content. The phone that showed its own notification for a wake sends the token back,
// POST /push/ack (body: the token, base64url): from then that account may be woken again ACK_GAP_MS
// after the last wake instead of REWAKE_MS. Without an answer the 15 minutes stay. A token is good
// once, for the account's latest wake only; a test's token is kept beside it (answering a test never
// spends the real wake's). The token's first 4 bytes are the relay's tag (relayTag: SHA-256 of
// "sigelo-push/0 relay" ‖ the host), so the phone answers only the relay that woke it.
//
// Silent (kindOf 'silent'): a chat envelope whose kind byte's low 7 bits are 0x40 (byte 1 is 0x40, or
// 0xc0 with the epoch's key agreement; apps/contact/envelope.mjs SILENT) is a message with nothing to
// read: a seen receipt, a busy mark, a hosted agent's progress line or settings (carrier.mjs "Silent
// envelopes"). Stored and delivered as any other; it never wakes: wake() ignores it, it is never noted
// (a silent one waiting never raises a wake's kind), a delivery of one starts no unacknowledged timer,
// and a connection closing with only silent ones queued wakes nothing (db queuedLoud). A relay before
// this reads 0x40 as other and wakes as for an invite's answer; the message kind is unchanged.
//
// The POST: https only, to a public address (every address the name resolves to, an IP literal
// too: no loopback, private, link-local, CGNAT, multicast, documentation or translation range), no
// redirect followed, at most REPLY_MAX bytes of the reply read, POST_MS in all: no SSRF.
//
// At rest (db.mjs's rules): the table push, keyed by account, holds the day of the last
// registration and the registration sealed (ChaCha20-Poly1305 under the key file's `seal`, the
// account as additional data). The key file (RELAY_PUSH_KEY, default push.key beside the
// database, 0600, made at the first start) also holds the VAPID key. A copy of the database alone
// names no endpoint. A row goes 90 days after its last registration (KEEP_DAYS) or with its account.
import { createCipheriv, createDecipheriv, createECDH, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { DAY, dayOf } from './db.mjs';

export const PUSH_TOPIC = '$sigelo/push', PUSH_V = 'sigelo-push/0';
// What every wake carries: the label, then zeros, 32 bytes. The phone opens it under its keys
// (RFC 8291) and wants exactly this.
export const WAKE = Buffer.concat([Buffer.from(`${PUSH_V} wake`, 'utf8'), Buffer.alloc(32 - Buffer.byteLength(`${PUSH_V} wake`))]);
/** The kinds a wake names (the second layout), each a byte, and their order when several wait. */
export const KIND_CODE = Object.freeze({ message: 0x6d, call: 0x63, other: 0x6f });
const RANK = { other: 0, message: 1, call: 2 };
/** The second layout: the label, 0x01, the kind's byte, the 12-byte token. */
export function wakeV1(kind, token) {
  const w = Buffer.from(WAKE);
  w[18] = 1; w[19] = KIND_CODE[kind] ?? KIND_CODE.other;
  Buffer.from(token).copy(w, 20, 0, 12);
  return w;
}
/** The first 4 bytes of every token this relay sends: SHA-256("sigelo-push/0 relay" ‖ its host, as GET /challenge's
 *  challenge names it). The phone answers a wake at the relay whose tag it carries, not at every relay it knows. */
export const relayTag = (host) => createHash('sha256').update(`${PUSH_V} relay${host}`).digest().subarray(0, 4);
/** The kind byte's low 7 bits of a silent chat envelope (the header's "Silent"): never a wake. */
export const SILENT_KIND = 0x40;
/** What the relay sees of a stored publish: a chat envelope on a mailbox (apps/contact/envelope.mjs: version 0x01, kind 0
 *  in the low 7 bits) is a message; one flagged silent (0x40 there) silent; anything else (an invite's answer, a reply)
 *  other. Never the content. */
export function kindOf(topic, payload) {
  const b = payload ? Buffer.from(payload) : null;
  if (!(typeof topic === 'string' && topic.startsWith('m/') && b && b.length > 1 && b[0] === 0x01)) return 'other';
  const k = b[1] & 0x7f;
  return k === 0 ? 'message' : k === SILENT_KIND ? 'silent' : 'other';
}
export const RS = 4096, TTL = 86400, POST_MS = 5000, REPLY_MAX = 4096, URL_MAX = 1024, KEEP_DAYS = 90, GAP_MS = 5000, REWAKE_MS = 15 * 60_000, UNACKED_MS = 20_000, TEST_MS = 30_000, TEST_EVERY_MS = 60_000, ACK_GAP_MS = 60_000, TOKEN_KEEP_MS = DAY * 1000, IN_FLIGHT = 32, QUEUE = 4096, VAPID_HOURS = 12;
export const HOST_IN_FLIGHT = 8, FAIL_DROP = 10, FAIL_MAX_MS = 3600_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS push (
  account TEXT PRIMARY KEY,   -- hex SHA-256 of the original DID (db.mjs accountOf)
  day     INTEGER NOT NULL,   -- the start of the UTC day of the last registration (db.mjs dayOf)
  sealed  BLOB NOT NULL       -- nonce ‖ ChaCha20-Poly1305(JSON {endpoint, p256dh, auth}) ‖ tag, AAD the account
) STRICT, WITHOUT ROWID;`;

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => (typeof s === 'string' && /^[A-Za-z0-9_-]*$/.test(s) ? Buffer.from(s, 'base64url') : null);

// ---------------------------------------------------------------- RFC 8291 and RFC 8292

/**
 * RFC 8291 §3.4 with RFC 8188 aes128gcm, one record: plaintext for the user agent's p256dh (65
 * bytes, uncompressed P-256) and auth (16 bytes). salt and the sender's ECDH key (createECDH
 * 'prime256v1' with its keys set) are random unless given (the test vectors). → the body.
 */
export function encrypt(plaintext, p256dh, auth, { salt = randomBytes(16), ecdh = null } = {}) {
  const e = ecdh ?? createECDH('prime256v1');
  if (!ecdh) e.generateKeys();
  const asPublic = e.getPublicKey(), secret = e.computeSecret(p256dh);
  const ikm = Buffer.from(hkdfSync('sha256', secret, auth, Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  // The one record is the last: its delimiter 0x02, no padding.
  const ct = Buffer.concat([c.update(Buffer.concat([plaintext, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(RS);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

/** A VAPID (RFC 8292) Authorization header for endpoint's origin: an ES256 JWT, sub the relay's https URL. */
export function vapid(key, endpoint, host, now) {
  const jwk = key.export({ format: 'jwk' }), k = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
  const part = (o) => b64u(Buffer.from(JSON.stringify(o)));
  const input = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: now + VAPID_HOURS * 3600, sub: `https://${host}` })}`;
  const sig = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${input}.${b64u(sig)}, k=${k}`;
}

// ---------------------------------------------------------------- where a POST may go

// One list per family: a list holding ::ffff:0:0/96 matches every IPv4 address checked against it.
const BLOCKED4 = new BlockList(), BLOCKED6 = new BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], // reserved ranges
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED4.addSubnet(a, n, 'ipv4'); // reserved ranges
for (const [a, n] of [['::', 96], ['::ffff:0:0', 96], ['::ffff:0:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['3fff::', 20], ['5f00::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) BLOCKED6.addSubnet(a, n, 'ipv6');

/** Is this IP address one a wake may go to? (Not loopback, private, link-local, CGNAT, multicast, documentation, IPv4-compatible, mapped or translated.) */
export function publicAddress(ip) {
  const v = isIP(ip);
  if (v === 0) return false;
  return v === 4 ? !BLOCKED4.check(ip, 'ipv4') : !BLOCKED6.check(ip, 'ipv6');
}

// dns.lookup, refusing a name any of whose addresses is not public (a name that resolves to a
// public and a private address could be dialled at the private one).
const guardedLookup = (hostname, options, cb) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (addrs.length === 0 || !addrs.every((a) => publicAddress(a.address))) return cb(Object.assign(new Error('the endpoint resolves to an address that is not public'), { code: 'ENOTPUBLIC' }));
    if (options?.all) cb(null, addrs); else cb(null, addrs[0].address, addrs[0].family);
  });
};

/**
 * One POST: url (https), body, headers. → the status, or throws (the network, a refused address,
 * the deadline). The reply is read to REPLY_MAX bytes and dropped; a redirect is a status like
 * any other, never followed. anyAddress, ca: for tests on loopback.
 */
export function post(url, body, headers, { anyAddress = false, ca } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') return reject(Object.assign(new Error('https only'), { code: 'ENOTHTTPS' }));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!anyAddress && isIP(host) && !publicAddress(host)) return reject(Object.assign(new Error('not a public address'), { code: 'ENOTPUBLIC' }));
    let done = false;
    const end = (f, v) => { if (!done) { done = true; clearTimeout(timer); f(v); } };
    const req = request(u, { method: 'POST', headers: { ...headers, 'Content-Length': body.length }, agent: false, ...(anyAddress ? {} : { lookup: guardedLookup }), ...(ca && { ca }) }, (res) => {
      let n = 0;
      res.on('data', (d) => { n += d.length; if (n > REPLY_MAX) { res.destroy(); end(resolve, res.statusCode); } });
      res.on('end', () => end(resolve, res.statusCode));
      res.on('error', () => end(resolve, res.statusCode));
    });
    const timer = setTimeout(() => { req.destroy(); end(reject, Object.assign(new Error('no answer in time'), { code: 'ETIMEDOUT' })); }, POST_MS);
    req.on('error', (e) => end(reject, e));
    req.end(body);
  });
}

// ---------------------------------------------------------------- registrations

/** A registration's JSON payload → { endpoint, p256dh, auth } (decoded), or { why }. */
export function parseRegistration(bytes, { anyAddress = false } = {}) {
  let v;
  try { v = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return { why: `not JSON: want {"v": "${PUSH_V}", "endpoint", "p256dh", "auth"}` }; }
  const keys = v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().join() : '';
  if ((keys !== 'auth,endpoint,p256dh,v' && !(keys === 'auth,endpoint,p256dh,v,wake' && v.wake === 1)) || v.v !== PUSH_V) return { why: `want exactly {"v": "${PUSH_V}", "endpoint", "p256dh", "auth"}, and "wake": 1 for kinds` };
  if (typeof v.endpoint !== 'string' || v.endpoint.length > URL_MAX) return { why: `endpoint: an https URL of at most ${URL_MAX} characters` };
  let u;
  try { u = new URL(v.endpoint); } catch { return { why: 'endpoint: not a URL' }; }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash) return { why: 'endpoint: https only, no user, no fragment' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!anyAddress && (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && !publicAddress(host)))) return { why: 'endpoint: not a public address' };
  const p256dh = unb64u(v.p256dh), auth = unb64u(v.auth);
  if (!p256dh || p256dh.length !== 65 || p256dh[0] !== 4) return { why: 'p256dh: base64url of an uncompressed P-256 point (65 bytes)' };
  try { const e = createECDH('prime256v1'); e.generateKeys(); e.computeSecret(p256dh); } catch { return { why: 'p256dh: not a point on P-256' }; }
  if (!auth || auth.length !== 16) return { why: 'auth: base64url of 16 bytes' };
  return { endpoint: v.endpoint, p256dh, auth, wake: v.wake === 1 };
}

/** A test's payload (bytes): exactly {"v": PUSH_V, "test": true}. */
export function isTest(bytes) {
  try { const v = JSON.parse(Buffer.from(bytes).toString('utf8')); return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === 'test,v' && v.v === PUSH_V && v.test === true; } catch { return false; }
}

/** The key file: { seal (32 bytes), vapid (a P-256 private KeyObject) }, made at the first start (0600). */
export function pushKeys(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    text = JSON.stringify({ v: 'sigelo-relay-push/0', seal: b64u(randomBytes(32)), vapid: privateKey.export({ format: 'jwk' }) });
    try { writeFileSync(file, text, { mode: 0o600, flag: 'wx' }); } catch (e2) { if (e2.code !== 'EEXIST') throw e2; text = readFileSync(file, 'utf8'); }
  }
  const k = JSON.parse(text), seal = unb64u(k.seal);
  if (k.v !== 'sigelo-relay-push/0' || !seal || seal.length !== 32) throw new Error(`${file}: not a sigelo-relay-push/0 key file`);
  return { seal, vapid: createPrivateKey({ key: k.vapid, format: 'jwk' }) };
}

/**
 * db: db.mjs; host: the relay's name (VAPID's sub); clock() → unix seconds; log(line); keyFile;
 * online(account) → is its session connected now; send(url, body, headers) → status (post, by
 * default; tests: anyAddress, ca); now(): milliseconds, for the gap; unackedMs: UNACKED_MS (0: off); testMs: TEST_MS;
 * stats: stats.mjs's (count 'wakes', 'unacked'), or null.
 * → { register, wake, connected, delivered, acked, ended, tidy, ack, has, close, pending }.
 */
export function pushWakes({ db, host, clock, log = () => {}, keyFile, anyAddress = false, ca, send = null, now = () => Date.now(), unackedMs = UNACKED_MS, testMs = TEST_MS, stats = null }) {
  if (!Number.isSafeInteger(unackedMs) || unackedMs < 0) throw new Error('unackedMs: whole milliseconds, 0 = off');
  const keys = pushKeys(keyFile);
  db.rebuild(SCHEMA, ['push']);
  db.keepSorted(SCHEMA, ['push']);
  const q = (sql) => db.raw.prepare(sql);
  const s = {
    get: q('SELECT day, sealed FROM push WHERE account = ?'),
    set: q('INSERT INTO push (account, day, sealed) VALUES (?, ?, ?) ON CONFLICT (account) DO UPDATE SET day = excluded.day, sealed = excluded.sealed'),
    del: q('DELETE FROM push WHERE account = ?'),
    old: q('DELETE FROM push WHERE day < ?'),
    orphans: q('DELETE FROM push WHERE account NOT IN (SELECT account FROM accounts)'),
  };
  const sealReg = (account, reg) => {
    const nonce = randomBytes(12), c = createCipheriv('chacha20-poly1305', keys.seal, nonce, { authTagLength: 16 });
    c.setAAD(Buffer.from(account, 'utf8'));
    const ct = Buffer.concat([c.update(JSON.stringify({ endpoint: reg.endpoint, p256dh: b64u(reg.p256dh), auth: b64u(reg.auth), ...(reg.wake && { wake: 1 }) }), 'utf8'), c.final()]);
    return Buffer.concat([nonce, ct, c.getAuthTag()]);
  };
  // A row that does not open (another key file, an altered row) is no registration.
  const openReg = (account, blob) => {
    try {
      const b = Buffer.from(blob), d = createDecipheriv('chacha20-poly1305', keys.seal, b.subarray(0, 12), { authTagLength: 16 });
      d.setAAD(Buffer.from(account, 'utf8'));
      d.setAuthTag(b.subarray(b.length - 16));
      const v = JSON.parse(Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8'));
      return { endpoint: v.endpoint, p256dh: unb64u(v.p256dh), auth: unb64u(v.auth), wake: v.wake === 1 };
    } catch { return null; }
  };
  const doPost = send ?? ((url, body, headers) => post(url, body, headers, { anyAddress, ca }));

  const woken = new Set();     // accounts woken since their last login: no second wake until then, or until REWAKE_MS
  const asked = new Map();     // account → ms of the last wake that went through (the REWAKE_MS gate)
  const last = new Map();      // account → ms of its last POST (the gap)
  const timers = new Map();    // account → the timer of a wake waiting for the gap
  const queue = [];            // accounts waiting for a POST slot
  const unacked = new Map();   // account → { client, ids: packet ids written and not acknowledged, timer } (the header)
  const tested = new Map();    // account → ms of its last test (TEST_EVERY_MS)
  const testing = new Set();   // accounts whose queued wake is a test (kind other; what waits is kept)
  const kinds = new Map();     // account → the highest kind waiting since its last wake (RANK)
  const tokens = new Map();    // token (base64url) → { account, at }: the latest wake's, good once
  const tokenOf = new Map();   // account → { wake, test }: its latest wake's token, and its latest test's
  const tag = relayTag(host);
  const answered = new Set();  // accounts whose latest wake the phone answered (ack): ACK_GAP_MS, not REWAKE_MS
  const testTimers = new Set();
  const fails = new Map();     // account → { n: failures in a row, until: ms before which no wake goes }
  const hostFlight = new Map();// endpoint host → POSTs in flight to it
  const held = new Map();      // endpoint host → accounts waiting for one of its HOST_IN_FLIGHT slots
  const holding = new Set();   // the accounts in held
  let inFlight = 0, closed = false;

  // A registration (payload: bytes) for the account → null when kept (or removed), else { code: "push", detail }.
  // Written only when it changed or its day did: at most once a day per account for the same endpoint.
  function register(account, payload, t = clock()) {
    if (payload.length > 0 && isTest(payload)) return test(account);
    if (payload.length === 0) {
      if (s.get.get(account) !== undefined) db.settle(() => s.del.run(account));
      woken.delete(account);
      return null;
    }
    const reg = parseRegistration(payload, { anyAddress });
    if (reg.why) return { code: 'push', detail: reg.why };
    const row = s.get.get(account), had = row ? openReg(account, row.sealed) : null;
    const same = had && had.endpoint === reg.endpoint && had.p256dh.equals(reg.p256dh) && had.auth.equals(reg.auth) && had.wake === reg.wake;
    if (!same || row.day !== dayOf(t)) db.settle(() => s.set.run(account, dayOf(t), sealReg(account, reg)));
    if (!same) fails.delete(account);
    return null;
  }

  async function fire(account) {
    timers.delete(account);
    if (closed) return;
    const row = s.get.get(account), reg = row ? openReg(account, row.sealed) : null;
    if (!reg) { woken.delete(account); return; }
    const hostOf = new URL(reg.endpoint).host;
    if ((hostFlight.get(hostOf) ?? 0) >= HOST_IN_FLIGHT) {
      if (holding.size >= QUEUE) { woken.delete(account); log('push dropped queue_full'); return; }
      let h = held.get(hostOf);
      if (!h) { h = []; held.set(hostOf, h); }
      h.push(account); holding.add(account);
      return;
    }
    last.set(account, now());
    // The kind: a test's is other (what waits keeps its own); else the highest waiting, then forgotten.
    let kind = 'other';
    const isTestWake = testing.delete(account);
    if (!isTestWake) { kind = kinds.get(account) ?? 'other'; kinds.delete(account); }
    let plain = WAKE;
    if (reg.wake) {
      // The relay's tag, then 8 random bytes. A test's token is kept beside the wake's, never in its place.
      const token = Buffer.concat([tag, randomBytes(8)]), t64 = b64u(token), slot = isTestWake ? 'test' : 'wake';
      let mine = tokenOf.get(account);
      if (!mine) { mine = {}; tokenOf.set(account, mine); }
      if (mine[slot]) tokens.delete(mine[slot]);
      mine[slot] = t64;
      tokens.set(t64, { account, at: now(), slot });
      plain = wakeV1(kind, token);
    }
    inFlight++;
    hostFlight.set(hostOf, (hostFlight.get(hostOf) ?? 0) + 1);
    let status = null, why = null;
    try {
      status = await doPost(reg.endpoint, encrypt(plain, reg.p256dh, reg.auth), {
        'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: String(TTL), Urgency: 'high', Authorization: vapid(keys.vapid, reg.endpoint, host, clock()),
      });
    } catch (e) { why = e.code ?? e.name; }
    inFlight--;
    const left = hostFlight.get(hostOf) - 1;
    if (left > 0) hostFlight.set(hostOf, left); else hostFlight.delete(hostOf);
    // The answer's bookkeeping writes to the database: an error there (disk full, a bug) is logged
    // and the queue goes on, never an unhandled rejection that ends the relay.
    if (!closed) try {
      if (status === 404 || status === 410) {
        // Gone at the distributor: the registration with it (its sealed copy still being this one).
        const now2 = s.get.get(account);
        if (now2 && Buffer.from(now2.sealed).equals(Buffer.from(row.sealed))) db.settle(() => s.del.run(account));
        woken.delete(account);
        fails.delete(account);
        log(`push gone ${status}`);
      } else if (status === null || status < 200 || status > 299) {
        woken.delete(account);   // a later message tries again, after the backoff
        const n = (fails.get(account)?.n ?? 0) + 1;
        if (n >= FAIL_DROP) {
          const now2 = s.get.get(account);
          if (now2 && Buffer.from(now2.sealed).equals(Buffer.from(row.sealed))) db.settle(() => s.del.run(account));
          fails.delete(account);
          log(`push dropped failing ${why ?? status}`);
        } else {
          fails.set(account, { n, until: now() + Math.min(GAP_MS * 2 ** (n - 1), FAIL_MAX_MS) });
          log(`push failed ${why ?? status}`);
        }
      } else { fails.delete(account); stats?.count('wakes'); }
    } catch (e) { woken.delete(account); log(`push bug ${e.name}`); }
    const h = held.get(hostOf);
    if (h) {
      const a = h.shift();
      if (h.length === 0) held.delete(hostOf);
      holding.delete(a);
      if (!closed) queue.unshift(a);
    }
    next();
  }
  const next = () => {
    while (!closed && inFlight < IN_FLIGHT && queue.length > 0) start(queue.shift());
  };
  // fire is async and nobody awaits it: what it throws before its request (a database read) is
  // logged here, never an unhandled rejection that ends the process.
  const start = (account) => { fire(account).catch((e) => { woken.delete(account); log(`push bug ${e.name}`); }); };
  const enqueue = (account) => {
    if (inFlight < IN_FLIGHT && queue.length === 0) return void start(account);
    if (queue.length >= QUEUE) { woken.delete(account); log('push dropped queue_full'); return; }
    queue.push(account);
  };

  // A test (Settings → Notifications → Check): one wake testMs from now, past the dedupe. → null, or the refusal.
  function test(account) {
    if (closed || s.get.get(account) === undefined) return { code: 'push', detail: 'no push registration here: nothing to test' };
    if (now() - (tested.get(account) ?? -Infinity) < TEST_EVERY_MS) return { code: 'push', detail: 'one push test a minute' };
    tested.set(account, now());
    const tm = setTimeout(() => { testTimers.delete(tm); if (!closed) { testing.add(account); enqueue(account); } }, testMs);
    testTimers.add(tm);
    return null;
  }

  // A message was stored for the account, whose session is not connected (or its connection just
  // closed with messages queued). Woken already: again only REWAKE_MS after that wake, the account
  // still away; a wake waiting for the gap or a slot is one.
  // → true when a wake was asked for now.
  // kind: what was stored (kindOf), noted even when no wake goes now: the next one names the highest waiting.
  function wake(account, kind = null) {
    // A silent message (kindOf): stored and delivered, never a wake, never noted.
    if (kind === 'silent' || closed || s.get.get(account) === undefined) return false;
    note(account, kind);
    const f = fails.get(account);
    if (f && now() < f.until) return false;   // its endpoint failed: not before the backoff ends
    const again = answered.has(account) ? ACK_GAP_MS : REWAKE_MS;
    if (woken.has(account) && (timers.has(account) || queue.includes(account) || holding.has(account) || now() - (asked.get(account) ?? -Infinity) < again)) return false;
    answered.delete(account);
    woken.add(account);
    asked.set(account, now());
    const wait = (last.get(account) ?? -Infinity) + GAP_MS - now();
    if (wait > 0) { timers.set(account, setTimeout(() => { timers.delete(account); enqueue(account); }, wait)); return true; }
    enqueue(account);
    return true;
  }

  const note = (account, kind) => { if (kind && RANK[kind] !== undefined && RANK[kind] > (RANK[kinds.get(account)] ?? -1)) kinds.set(account, kind); };

  function forgetToken(t64, e) {
    tokens.delete(t64);
    const mine = tokenOf.get(e.account);
    if (mine?.[e.slot] === t64) { delete mine[e.slot]; if (!mine.wake && !mine.test) tokenOf.delete(e.account); }
  }
  // The device's answer (POST /push/ack): it showed its own notification for its latest wake. → true when the token was that.
  function ack(t64) {
    const e = typeof t64 === 'string' ? tokens.get(t64) : undefined;
    if (!e || closed) return false;
    forgetToken(t64, e);
    if (e.slot === 'wake' && woken.has(e.account)) answered.add(e.account);
    return true;
  }

  // Unacknowledged deliveries (the header). client: the Aedes client (a later connection of the
  // account replaces the entry; an earlier one's events are ignored), id: the packet id.
  const arm = (account, u) => {
    u.timer = setTimeout(() => {
      u.timer = null;
      if (closed || unacked.get(account) !== u) return;
      if (wake(account, u.kind)) { stats?.count('unacked'); log('push wake unacked'); }
    }, unackedMs);
  };
  const drop = (account) => { const u = unacked.get(account); if (u) { clearTimeout(u.timer); unacked.delete(account); } };
  // A QoS 1 delivery written (or about to be) to the account's connected session. Only for an account
  // with a registration (none: nothing would be woken); its kind is the entry's own, named by the
  // wake only if the timer fires: a delivery acknowledged at once leaves nothing behind.
  function delivered(account, client, id, kind = null) {
    // A silent one: no timer (a phone frozen with its socket up is not woken for a progress line).
    if (kind === 'silent' || closed || unackedMs === 0 || !account || s.get.get(account) === undefined) return;
    let u = unacked.get(account);
    if (!u || u.client !== client) { drop(account); u = { client, ids: new Set(), timer: null, kind: null }; unacked.set(account, u); }
    if (kind && RANK[kind] !== undefined && RANK[kind] > (RANK[u.kind] ?? -1)) u.kind = kind;
    u.ids.add(id);
    if (u.timer === null) arm(account, u);
  }
  // A PUBACK (puback true): the app runs; the timer stops, and starts again for what is still out.
  // A delivery not written after all (puback false): no longer waited for; nothing else changes.
  function acked(account, client, id, puback = true) {
    const u = unacked.get(account);
    if (!u || u.client !== client) return;
    u.ids.delete(id);
    if (u.ids.size === 0) return drop(account);
    if (puback) { clearTimeout(u.timer); arm(account, u); }
  }
  // The session ended (mailbox.mjs gone wakes for what it left queued).
  function ended(account, client) { if (unacked.get(account)?.client === client) drop(account); }

  // The account logged in: its app is awake; the next gap may wake it again.
  function connected(account) {
    drop(account);
    woken.delete(account);
    asked.delete(account);
    answered.delete(account);
    kinds.delete(account);
    const mine = tokenOf.get(account);
    if (mine) { for (const t64 of Object.values(mine)) tokens.delete(t64); tokenOf.delete(account); }
    clearTimeout(timers.get(account));
    timers.delete(account);
  }

  // The sweep's transaction (mailbox.mjs tidy): registrations not renewed in KEEP_DAYS, and those whose account went.
  function tidy(t) {
    s.old.run(dayOf(t) - KEEP_DAYS * DAY);
    s.orphans.run();
    for (const [a, at] of last) if (at < now() - GAP_MS) last.delete(a);
    for (const [a, at] of asked) if (at < now() - REWAKE_MS) asked.delete(a);
    for (const [a, at] of tested) if (at < now() - TEST_EVERY_MS) tested.delete(a);
    for (const [t64, e] of tokens) if (e.at < now() - TOKEN_KEEP_MS) forgetToken(t64, e);
    for (const [a, f] of fails) if (f.until < now() - DAY * 1000) fails.delete(a);
  }

  return {
    register, wake, connected, delivered, acked, ended, tidy, ack, unackedMs,
    has: (account) => s.get.get(account) !== undefined,
    pending: () => ({ inFlight, queued: queue.length, waiting: timers.size, woken: woken.size, unacked: unacked.size, held: holding.size, failing: fails.size }),
    vapidPublic: () => { const j = keys.vapid.export({ format: 'jwk' }); return b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')])); },
    close() { closed = true; for (const t of timers.values()) clearTimeout(t); timers.clear(); for (const t of testTimers) clearTimeout(t); testTimers.clear(); for (const a of [...unacked.keys()]) drop(a); queue.length = 0; held.clear(); holding.clear(); },
  };
}
