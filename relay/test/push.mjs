#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// relay/test/push.mjs — UnifiedPush wakes (push.mjs, sigelo-push/0):
// RFC 8291's own example (Appendix A) byte for byte, the sigelo wake under the same keys (the
// vector apps/android/test/WebPushTest.java opens), VAPID, the address guard, the POST guard against
// fake endpoints over HTTPS on loopback (a redirect, a big reply, a slow one, a private address),
// then the relay on loopback with a fake distributor: register over the session, one wake per gap
// for a reader not connected, none while it is, a second one REWAKE_MS later while it stays away, the gap, a 410
// forgetting, a 500 retried, unregister, refusals by name, the endpoint sealed at rest, a wake when a reader's connection
// closes with mail still queued for it (written to a dead socket), the 90 days, a delivery to a connected session that
// no PUBACK follows in UNACKED_MS (pings or not; the rewake, the drop's wake deduped, none acknowledged in time or
// without an endpoint), silent envelopes (stored and delivered, never a wake: away, unacknowledged or at a close; never
// raising a wake's kind), and a test wake (Settings → Notifications → Check: one a minute, past the dedupe). Prints "ALL PASS (n)".
//   node relay/test/push.mjs
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify as cryptoVerify } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'mqtt';
import { startRelay } from '../server.mjs';
import { ACK_GAP_MS, FAIL_DROP, GAP_MS, HOST_IN_FLIGHT, IN_FLIGHT, KEEP_DAYS, KIND_CODE, POST_MS, PUSH_TOPIC, PUSH_V, REPLY_MAX, REWAKE_MS, RS, TEST_EVERY_MS, TTL, WAKE, encrypt, isTest, kindOf, wakeV1, parseRegistration, post, publicAddress, pushKeys, vapid, pushWakes, relayTag } from '../push.mjs';
import { accountOf, openDb } from '../db.mjs';
import { clientId, identity, password, selfSigned } from './fixtures.mjs';

let n = 0, failed = 0;
const ok = (cond, what) => { n++; if (cond) console.log(`ok ${what}`); else { failed++; console.log(`FAIL ${what}`); } };
setTimeout(() => { console.log(`FAIL the run did not finish in 120 s (${n} checks so far)`); process.exit(1); }, 120000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(10); } return cond(); };
const b = (s) => Buffer.from(s, 'base64url');

// ---- RFC 8291 Appendix A (also §5): the example's keys, salt and message
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};
// The sigelo wake under the same keys and salt: pinned here, opened by apps/android/test/WebPushTest.java.
const WAKE_BODY = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_WltxQDr23ZlTPu6FJ-lJe9mCE1ds1aqnlkxh84dqQK5ZvIRol0qJAL4Pvsj2TZUMR';
const asKey = () => { const e = createECDH('prime256v1'); e.setPrivateKey(b(RFC.asPrivate)); return e; };

// What the phone does (WebPush.java's steps): the header, the shared secret, the keys, the record.
function decrypt(body, uaPrivate, auth) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const u = createECDH('prime256v1');
  u.setPrivateKey(uaPrivate);
  const uaPublic = u.getPublicKey(), secret = u.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync('sha256', secret, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const rec = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = rec.length - 1;
  while (end >= 0 && rec[end] === 0) end--;
  if (rec[end] !== 2) throw new Error('not the last record');
  return { rs, plaintext: rec.subarray(0, end) };
}

{
  const body = encrypt(Buffer.from(RFC.plaintext), b(RFC.uaPublic), b(RFC.auth), { salt: b(RFC.salt), ecdh: asKey() });
  ok(asKey().getPublicKey().toString('base64url') === RFC.asPublic && body.toString('base64url') === RFC.body, 'RFC 8291 Appendix A: the example body, byte for byte (aes128gcm, rs 4096, one record)');
  const d = decrypt(b(RFC.body), b(RFC.uaPrivate), b(RFC.auth));
  ok(d.plaintext.toString() === RFC.plaintext && d.rs === RS, 'RFC 8291 Appendix A: the example opens under the user agent\'s key');
  ok(WAKE.length === 32 && WAKE.subarray(0, 18).toString() === 'sigelo-push/0 wake' && WAKE.subarray(18).every((x) => x === 0), 'WAKE: 32 bytes, "sigelo-push/0 wake" then zeros: the same for every cause');
  const w = encrypt(WAKE, b(RFC.uaPublic), b(RFC.auth), { salt: b(RFC.salt), ecdh: asKey() });
  ok(w.toString('base64url') === WAKE_BODY && w.length === 86 + 33 + 16, `the wake under the RFC's keys and salt: the pinned vector, ${w.length} bytes`);
  const r1 = encrypt(WAKE, b(RFC.uaPublic), b(RFC.auth)), r2 = encrypt(WAKE, b(RFC.uaPublic), b(RFC.auth));
  ok(!r1.equals(r2) && decrypt(r1, b(RFC.uaPrivate), b(RFC.auth)).plaintext.equals(WAKE), 'a wake: a fresh salt and sender key each time, opens to WAKE');
  let bad = null;
  try { decrypt(r1, b(RFC.uaPrivate), randomBytes(16)); } catch (e) { bad = e; }
  ok(bad !== null, 'a wake does not open under another auth secret');
}

// ---- VAPID (RFC 8292)
{
  const dir = mkdtempSync(join(tmpdir(), 'sigelo-push-keys-'));
  const file = join(dir, 'push.key'), k1 = pushKeys(file), k2 = pushKeys(file);
  ok(existsSync(file) && (statSync(file).mode & 0o777) === 0o600 && k1.seal.equals(k2.seal), 'the key file: made once, 0600, read back the same');
  const h = vapid(k1.vapid, 'https://push.example.org/upAbc?up=1', 'relay.test', 1800000000);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h);
  const head = m && JSON.parse(b(m[1])), claims = m && JSON.parse(b(m[2])), pub = m && b(m[4]);
  const key = m && createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  ok(m && head.alg === 'ES256' && claims.aud === 'https://push.example.org' && claims.exp === 1800000000 + 12 * 3600 && claims.sub === 'https://relay.test' && pub.length === 65
    && cryptoVerify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, b(m[3])),
  'VAPID: "vapid t=<ES256 JWT>, k=<the key>", aud the endpoint\'s origin, 12 hours, sub the relay; the signature verifies under k');
}

// ---- the address guard and the registration's shape
{
  const pub = ['1.1.1.1', '9.9.9.9', '2606:4700::1111'], priv = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1', '64:ff9b::a00:1', '2001:db8::1', '::127.0.0.1', '::a00:1', '::ffff:0:7f00:1', '3fff::1'];
  ok(pub.every(publicAddress) && !priv.some(publicAddress) && !publicAddress('example.org'), `publicAddress: public ones pass; loopback, private, link-local (the metadata address), CGNAT, IPv4-compatible, mapped, SIIT, NAT64, multicast and documentation do not`);
  const good = { v: PUSH_V, endpoint: 'https://push.example.org/upAbc?up=1', p256dh: RFC.uaPublic, auth: RFC.auth };
  const reg = (o) => parseRegistration(Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)));
  const g = reg(good);
  ok(g.endpoint === good.endpoint && g.p256dh.length === 65 && g.auth.length === 16, 'a registration: {v, endpoint, p256dh, auth} decoded');
  const refusals = [
    ['not JSON', '{'], ['another version', { ...good, v: 'sigelo-push/1' }], ['a field more', { ...good, more: 1 }], ['http', { ...good, endpoint: 'http://push.example.org/x' }],
    ['a user in the URL', { ...good, endpoint: 'https://a:b@push.example.org/x' }], ['loopback', { ...good, endpoint: 'https://127.0.0.1/x' }], ['localhost', { ...good, endpoint: 'https://localhost:8080/x' }],
    ['the metadata address', { ...good, endpoint: 'https://169.254.169.254/latest' }], ['an IPv6 ULA', { ...good, endpoint: 'https://[fd00::1]/x' }], ['too long', { ...good, endpoint: `https://push.example.org/${'a'.repeat(1100)}` }],
    ['a short key', { ...good, p256dh: RFC.auth }], ['a key off the curve', { ...good, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url') }],
    ['a long auth', { ...good, auth: RFC.uaPrivate }], ['base64 with padding', { ...good, auth: 'BTBZMqHH6r4Tts7J_aSIgg==' }],
  ];
  const bad = refusals.filter(([, o]) => !reg(o).why).map(([w]) => w);
  ok(bad.length === 0, `a registration refused, each with why: ${refusals.map(([w]) => w).join(', ')} (taken: ${bad})`);
}

// ---- the POST guard, against fake endpoints on loopback
const cert = selfSigned('localhost');
const hits = [];
let answer = (req, res) => { res.writeHead(201); res.end(); };
const fake = createServer({ cert: cert.cert, key: cert.key }, (req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => { hits.push({ url: req.url, headers: req.headers, body: Buffer.concat(parts) }); answer(req, res); });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const port = fake.address().port, url = (p = '/upTest') => `https://localhost:${port}${p}`;
const T = { anyAddress: true, ca: cert.cert };
{
  hits.length = 0;
  ok(await post(url(), Buffer.from('x'), {}, T) === 201 && hits.length === 1 && hits[0].body.toString() === 'x', 'post: one POST to an https endpoint, its status');
  const code = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.code; } };
  ok(await code(() => post(url(), Buffer.from('x'), {}, { ca: cert.cert })) === 'ENOTPUBLIC', 'post: a name that resolves to loopback (localhost) is refused before any connection');
  ok(await code(() => post(`https://127.0.0.1:${port}/x`, Buffer.from('x'), {}, { ca: cert.cert })) === 'ENOTPUBLIC' && hits.length === 1, 'post: a loopback IP literal is refused; nothing reached the endpoint');
  ok(await code(() => post(`http://localhost:${port}/x`, Buffer.from('x'), {}, T)) === 'ENOTHTTPS', 'post: http:// refused');
  answer = (req, res) => { res.writeHead(301, { Location: url('/elsewhere') }); res.end(); };
  hits.length = 0;
  ok(await post(url(), Buffer.from('x'), {}, T) === 301 && hits.length === 1, 'post: a redirect is a status, never followed');
  answer = (req, res) => { res.writeHead(200); res.write(Buffer.alloc(REPLY_MAX * 4)); setTimeout(() => res.end(), 2000); };
  const t0 = Date.now(), big = await post(url(), Buffer.from('x'), {}, T);
  ok(big === 200 && Date.now() - t0 < 1500, `post: a reply past ${REPLY_MAX} bytes is cut there, not read on (${Date.now() - t0} ms)`);
  answer = () => {};   // never answers
  const t1 = Date.now(), slow = await code(() => post(url(), Buffer.from('x'), {}, T));
  ok(slow === 'ETIMEDOUT' && Date.now() - t1 >= POST_MS - 100 && Date.now() - t1 < POST_MS + 1500, `post: no answer in ${POST_MS} ms: given up (${Date.now() - t1} ms)`);
  answer = (req, res) => { res.writeHead(201); res.end(); };
}

// ---- the relay with a fake distributor
const dir = mkdtempSync(join(tmpdir(), 'sigelo-relay-push-'));
let now = Date.parse('2026-11-24T00:00:00Z') / 1000, ms = 1e9;
const lines = [];
const cfg = { host: 'relay.test', db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 1000, verifyBudget: 1e6, clock: () => now, diskUsed: () => 0.1, log: (l) => lines.push(l),
  push: { ...T, now: () => ms } };
let relay = await startRelay(cfg);
const base = () => `http://127.0.0.1:${relay.ports.http}`;
const mq = (creds) => new Promise((resolve) => {
  const c = connect({ host: '127.0.0.1', port: relay.ports.tcp, protocolVersion: 4, clean: false, reconnectPeriod: 0, connectTimeout: 5000, ...creds });
  c.box = [];
  c.on('message', (t, p) => c.box.push({ t, p }));
  c.once('connect', () => resolve(c));
  c.once('error', (e) => { c.end(true); resolve({ error: e }); });
});
const login = async (id) => {
  const ch = await (await fetch(`${base()}/challenge?did=${encodeURIComponent(id.did)}`)).json();
  return mq({ username: id.did, clientId: clientId(id), password: password(id, ch.challenge) });
};
const publish = (c, t, p) => new Promise((resolve) => c.publish(t, p, { qos: 1 }, (e) => resolve(e ?? null)));
const subscribe = (c, t) => new Promise((resolve) => c.subscribe(t, { qos: 1 }, (e, g) => resolve(e ? 128 : g[0].qos)));
const end = (c) => new Promise((resolve) => c.end(false, {}, resolve));
const notices = (c) => c.box.filter((m) => m.t === '$sigelo/notice').map((m) => JSON.parse(m.p));
const bob = identity('bob'), alice = identity('alice'), carol = identity('carol');
const ENDPOINT = url('/upBob?up=1');
const regBytes = (endpoint = ENDPOINT) => Buffer.from(JSON.stringify({ v: PUSH_V, endpoint, p256dh: RFC.uaPublic, auth: RFC.auth }));
const box = `m/${randomBytes(16).toString('hex')}`;
const wakes = () => hits.filter((h) => h.url === '/upBob?up=1');
// A chat envelope's first bytes (apps/contact/envelope.mjs): version 1, the kind byte, then filler.
const envOf = (kindByte) => Buffer.concat([Buffer.from([0x01, kindByte]), randomBytes(62)]);
const queuedFor = (id) => relay.db.raw.prepare('SELECT count(*) AS n FROM messages WHERE client_id = ?').get(clientId(id)).n;
try {
  const ch = await (await fetch(`${base()}/challenge?did=${encodeURIComponent(bob.did)}`)).json();
  ok(ch.push === PUSH_V, 'GET /challenge says push: "sigelo-push/0": a client registers only where it is taken');
  hits.length = 0;
  let B = await login(bob);
  ok(await subscribe(B, box) === 1, 'bob claims a mailbox');
  ok(await publish(B, PUSH_TOPIC, regBytes()) === null && notices(B).length === 0 && relay.db.raw.prepare('SELECT count(*) AS n FROM push').get().n === 1, 'bob registers his endpoint over his session: no notice');
  const A = await login(alice);
  await subscribe(A, PUSH_TOPIC);
  ok(await publish(A, box, randomBytes(64)) === null, 'alice writes while bob is connected');
  await sleep(200);
  ok(wakes().length === 0, 'bob connected: no wake');
  await end(B);
  await until(() => relay.broker.clients[clientId(bob)] === undefined);
  await publish(A, box, randomBytes(64));
  ok(await until(() => wakes().length === 1), 'bob gone: one POST to his endpoint');
  const w = wakes()[0];
  ok(decrypt(w.body, b(RFC.uaPrivate), b(RFC.auth)).plaintext.equals(WAKE) && w.body.length === 135, 'the wake opens under bob\'s key to WAKE: 135 bytes, nothing of the message, sender or count');
  ok(w.headers['content-encoding'] === 'aes128gcm' && w.headers.ttl === String(TTL) && w.headers.urgency === 'high' && /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/.test(w.headers.authorization)
    && w.headers['content-type'] === 'application/octet-stream', 'the POST: Content-Encoding aes128gcm, TTL, Urgency high, VAPID');
  for (let i = 0; i < 3; i++) await publish(A, box, randomBytes(64));
  await sleep(300);
  ok(wakes().length === 1, 'three more messages before bob connects: no second wake (one per gap)');
  ok(A.box.filter((m) => m.t === PUSH_TOPIC).length === 0, 'a subscriber of $sigelo/push gets nothing: a registration is never delivered');
  // Bob still away REWAKE_MS later (his "New activity" dismissed, or the wake lost): the next message wakes him again.
  ms += REWAKE_MS - 1000;
  await publish(A, box, randomBytes(64));
  await sleep(200);
  ok(wakes().length === 1, `a message ${(REWAKE_MS - 1000) / 1000} s after the wake, bob still away: not yet`);
  ms += 1000;
  await publish(A, box, randomBytes(64));
  ok(await until(() => wakes().length === 2), `a message ${REWAKE_MS / 60000} min after the wake, bob still away: woken again (not silence until the app opens)`);

  // bob's app wakes, connects, takes his mail, leaves; a ring comes 1 s later: it waits out the gap, never dropped.
  B = await login(bob);
  await sleep(100);
  await end(B);
  await until(() => relay.broker.clients[clientId(bob)] === undefined);
  ms += 1000;
  await publish(A, box, randomBytes(64));
  await sleep(200);
  ok(wakes().length === 2 && relay.push.pending().waiting === 1, `a message within ${GAP_MS} ms of the last wake: held for the gap`);
  ms += GAP_MS;
  ok(await until(() => wakes().length === 3, GAP_MS + 2000), 'then sent: the gap delays a wake, never drops it');

  // A failing distributor: the next message tries again; a 410 forgets the registration.
  B = await login(bob); await until(() => queuedFor(bob) === 0); await end(B); await until(() => relay.broker.clients[clientId(bob)] === undefined);
  ms += GAP_MS;
  answer = (req, res) => { res.writeHead(500); res.end(); };
  await publish(A, box, randomBytes(64));
  ok(await until(() => wakes().length === 4) && await until(() => lines.some((l) => l === 'push failed 500')), 'a 500: logged "push failed 500" (no endpoint, no account)');
  ms += GAP_MS;
  answer = (req, res) => { res.writeHead(410); res.end(); };
  await publish(A, box, randomBytes(64));
  ok(await until(() => wakes().length === 5) && await until(() => relay.db.raw.prepare('SELECT count(*) AS n FROM push').get().n === 0), 'after the 500 the next message wakes again; a 410: the registration is deleted');
  ms += GAP_MS;
  answer = (req, res) => { res.writeHead(201); res.end(); };
  await publish(A, box, randomBytes(64));
  await sleep(300);
  ok(wakes().length === 5, 'no registration: no wake');

  // Refusals by name; unregister.
  B = await login(bob);
  for (const bad of [Buffer.from('{'), regBytes('http://push.example.org/x'), regBytes(`https://127.0.0.1:${port}/x`)]) await publish(B, PUSH_TOPIC, bad);
  // anyAddress is on for this relay (loopback endpoints): the loopback literal is refused only without it (above).
  const ns = notices(B).filter((x) => x.code === 'push');
  ok(ns.length === 2 && ns.every((x) => typeof x.detail === 'string' && x.detail.length > 0), `a malformed registration: notice {code: "push", detail} (${ns.map((x) => x.detail).join(' / ')})`);
  ok(B.connected, 'a refused registration ends no session');
  await publish(B, PUSH_TOPIC, regBytes());
  await publish(B, PUSH_TOPIC, Buffer.alloc(0));
  ok(relay.db.raw.prepare('SELECT count(*) AS n FROM push').get().n === 0, 'an empty publish unregisters');
  await publish(B, PUSH_TOPIC, regBytes());
  await end(B); await until(() => relay.broker.clients[clientId(bob)] === undefined);

  // At rest: sealed; nothing of the endpoint or keys in the file, the WAL or the log.
  relay.db.raw.exec('PRAGMA wal_checkpoint(PASSIVE)');
  const raw = Buffer.concat([cfg.db, `${cfg.db}-wal`].filter(existsSync).map((f) => readFileSync(f)));
  const leaks = ['upBob', 'localhost', RFC.uaPublic, RFC.auth].filter((s) => raw.includes(Buffer.from(s)) || lines.some((l) => l.includes(s)))
    .concat([b(RFC.uaPublic), b(RFC.auth)].filter((x) => raw.includes(x)).map(() => 'raw key'));
  ok(leaks.length === 0, `the database, WAL and log hold no endpoint and no key, in text or bytes (${leaks})`);
  const row = relay.db.raw.prepare('SELECT day, sealed FROM push').get();
  ok(row && row.day % 86400 === 0 && row.sealed.length === 12 + 16 + Buffer.byteLength(JSON.stringify({ endpoint: ENDPOINT, p256dh: RFC.uaPublic, auth: RFC.auth })), 'one row: the day only, the registration sealed (nonce, ciphertext, tag)');

  // A restart keeps the registration (and its key file); a new process wakes bob as before.
  await relay.close();
  ms += GAP_MS;
  relay = await startRelay(cfg);
  const A2 = await login(alice);
  hits.length = 0;
  await publish(A2, box, randomBytes(64));
  ok(await until(() => wakes().length === 1) && decrypt(wakes()[0].body, b(RFC.uaPrivate), b(RFC.auth)).plaintext.equals(WAKE), 'after a restart: the registration opens under the same key file, the wake goes');

  // Bob connected, a message written to his socket and never acknowledged (a phone asleep under Doze, a network gone
  // without a FIN), then his connection closes: the store saw him online, so only the close can wake him. It does.
  hits.length = 0; ms += GAP_MS;
  B = await login(bob);
  B.handleMessage = () => {};   // never a PUBACK: the queue stays
  await publish(A2, box, randomBytes(64));
  await sleep(300);
  ok(wakes().length === 0 && queuedFor(bob) > 0, 'written to a connected bob, not acknowledged: queued, no wake');
  B.stream.destroy();
  ok(await until(() => wakes().length === 1), 'his connection closes with mail still queued: woken now, not at the next message');
  await until(() => relay.broker.clients[clientId(bob)] === undefined);
  // The same with nothing queued: no wake.
  B = await login(bob);
  await until(() => queuedFor(bob) === 0);   // the queue goes out and is acknowledged
  hits.length = 0; ms += GAP_MS;
  B.stream.destroy();
  await sleep(300);
  ok(wakes().length === 0 && queuedFor(bob) === 0, 'a connection closing with nothing queued: no wake');
  await end(A2);

  // 90 days without a registration: the sweep deletes it.
  now += (KEEP_DAYS + 1) * 86400;
  relay.sweep(now);
  ok(relay.db.raw.prepare('SELECT count(*) AS n FROM push').get().n === 0, `${KEEP_DAYS} days without a registration: the row goes at the sweep`);
  await end(A);

  // Unacknowledged: bob's session stays connected (a phone frozen in Doze: the socket open, even its
  // pings answered) while what is written to it gets no PUBACK. UNACKED_MS later his phone is woken.
  await relay.close();
  const U = 500;
  relay = await startRelay({ ...cfg, db: join(dir, 'unacked.db'), push: { ...T, now: () => ms, unackedMs: U } });
  const ub = `m/${randomBytes(16).toString('hex')}`, uc = `m/${randomBytes(16).toString('hex')}`;
  const pushStats = () => relay.stats.report({ operator: true }).push;
  hits.length = 0; ms += REWAKE_MS;
  B = await login(bob);
  await subscribe(B, ub);
  await publish(B, PUSH_TOPIC, regBytes());
  let pongs = 0;
  B.on('packetreceive', (p) => { if (p.cmd === 'pingresp') pongs++; });
  // Never a PUBACK, while the client goes on reading (a stalled handleMessage would stop it reading the PINGRESPs).
  const sendPacket = B._sendPacket.bind(B);
  B._sendPacket = (p, ...r) => (p.cmd === 'puback' ? r.find((f) => typeof f === 'function')?.() : sendPacket(p, ...r));
  const ping = setInterval(() => B.stream.write(Buffer.from([0xc0, 0])), 100);   // PINGREQ, all along
  const A3 = await login(alice);
  await publish(A3, ub, randomBytes(64));
  await sleep(U / 2);
  ok(wakes().length === 0, `written to a connected bob, no PUBACK yet (${U / 2} ms): no wake`);
  ok(await until(() => wakes().length === 1, U + 1500) && pongs >= 3, `no PUBACK in ${U} ms: one wake, though his pings went on (${pongs} answered)`);
  clearInterval(ping);
  ok(decrypt(wakes()[0].body, b(RFC.uaPrivate), b(RFC.auth)).plaintext.equals(WAKE), 'the unacknowledged wake is the same WAKE as any other');
  ok(await until(() => pushStats()?.unacked_today === 1 && pushStats().wakes_today === 1) && lines.includes('push wake unacked') && !('push' in relay.stats.publicReport()),
    `GET /stats, operator view: push {wakes_today, unacked_today} counted (${JSON.stringify(pushStats())}); logged as "push wake unacked"; not in the proxied view`);
  await publish(A3, ub, randomBytes(64));
  await sleep(U + 300);
  ok(wakes().length === 1 && pushStats().unacked_today === 1, 'another message unacknowledged within REWAKE_MS: no second wake');
  ms += REWAKE_MS;
  await publish(A3, ub, randomBytes(64));
  ok(await until(() => wakes().length === 2, U + 1500) && pushStats().unacked_today === 2, `still unacknowledged ${REWAKE_MS / 60000} min later, a new message: woken again`);
  B.stream.destroy();
  await until(() => relay.broker.clients[clientId(bob)] === undefined);
  await sleep(300);
  ok(wakes().length === 2 && queuedFor(bob) > 0 && relay.push.pending().unacked === 0, 'then his session drops with mail queued: no second wake for the same silence (the drop-time wake deduped)');
  // He comes back and acknowledges in time: no wake.
  B = await login(bob);
  await subscribe(B, ub);
  await until(() => queuedFor(bob) === 0);
  ms += GAP_MS;
  await publish(A3, ub, randomBytes(64));
  await until(() => queuedFor(bob) === 0);
  await sleep(U + 300);
  ok(wakes().length === 2 && relay.push.pending().unacked === 0, 'acknowledged in time: no wake, no timer left');
  // carol, no endpoint, never acknowledging: nothing.
  const C = await login(carol);
  await subscribe(C, uc);
  C.handleMessage = () => {};
  const before = hits.length;
  await publish(A3, uc, randomBytes(64));
  await sleep(U + 300);
  ok(hits.length === before && pushStats().unacked_today === 2 && queuedFor(carol) > 0 && relay.push.pending().unacked === 0, 'a session without a registered endpoint, unacknowledged: no POST, nothing counted, nothing kept for it');
  // A silent envelope (a progress line) to bob connected, never acknowledged (a page frozen with its socket up): no timer, no
  // wake; his session drops with only silent ones queued: none either; the next message to him away wakes him.
  await end(B); await until(() => relay.broker.clients[clientId(bob)] === undefined);
  ms += REWAKE_MS;
  B = await login(bob);
  await subscribe(B, ub);
  await until(() => queuedFor(bob) === 0);
  const sendS = B._sendPacket.bind(B);
  B._sendPacket = (p, ...r) => (p.cmd === 'puback' ? r.find((f) => typeof f === 'function')?.() : sendS(p, ...r));
  await publish(A3, ub, envOf(0x40));
  await sleep(U + 300);
  ok(wakes().length === 2 && queuedFor(bob) === 1 && relay.push.pending().unacked === 0 && pushStats().unacked_today === 2, 'a silent envelope to a connected bob, never acknowledged: no timer, no wake');
  B.stream.destroy();
  await until(() => relay.broker.clients[clientId(bob)] === undefined);
  await sleep(300);
  ok(wakes().length === 2 && queuedFor(bob) === 1, 'his connection closes with only a silent one queued: no wake');
  await publish(A3, ub, envOf(0));
  ok(await until(() => wakes().length === 3), 'then a message to him away: woken');
  await Promise.all([end(A3), end(B), end(C)]);

  // A test (the app's Settings → Notifications → Check): {v, test: true} → one wake testMs later, past the dedupe, the same
  // WAKE; one a minute; no registration: refused by name. The shape alone is a test (a field more is a bad registration).
  await relay.close();
  relay = await startRelay({ ...cfg, db: join(dir, 'test.db'), push: { ...T, now: () => ms, testMs: 300 } });
  const testBytes = Buffer.from(JSON.stringify({ v: PUSH_V, test: true }));
  ok(isTest(testBytes) && !isTest(Buffer.from(JSON.stringify({ v: PUSH_V, test: 1 }))) && !isTest(Buffer.from(JSON.stringify({ v: PUSH_V, test: true, x: 1 }))) && !isTest(regBytes()) && !isTest(Buffer.from('{')),
    'a test: exactly {v: "sigelo-push/0", test: true}');
  hits.length = 0; ms += REWAKE_MS;
  B = await login(bob);
  await publish(B, PUSH_TOPIC, regBytes());
  await publish(B, PUSH_TOPIC, testBytes);
  await sleep(100);
  ok(wakes().length === 0 && notices(B).filter((x) => x.code === 'push').length === 0, 'a test asked: taken (no notice), no wake yet');
  ok(await until(() => wakes().length === 1, 2000) && decrypt(wakes()[0].body, b(RFC.uaPrivate), b(RFC.auth)).plaintext.equals(WAKE), 'testMs later: one wake to his endpoint, the same WAKE as any other (bob connected: past the dedupe)');
  await publish(B, PUSH_TOPIC, testBytes);
  await sleep(500);
  const tn = notices(B).filter((x) => x.code === 'push');
  ok(wakes().length === 1 && tn.length === 1 && /a minute/.test(tn[0].detail), `a second test within ${TEST_EVERY_MS / 1000} s: refused by name (${tn.map((x) => x.detail)})`);
  ms += TEST_EVERY_MS;
  await publish(B, PUSH_TOPIC, testBytes);
  ok(await until(() => wakes().length === 2, 2000), 'a minute later: a test again');
  ok(await until(() => relay.db.raw.prepare('SELECT count(*) AS n FROM push').get().n === 1) && relay.push.pending().woken === 0, 'a test registers nothing and wakes no dedupe');
  const C2 = await login(carol);
  await publish(C2, PUSH_TOPIC, testBytes);
  await sleep(300);
  const cn = notices(C2).filter((x) => x.code === 'push');
  ok(cn.length === 1 && /no push registration/.test(cn[0].detail) && C2.connected, `a test without a registration: refused by name, the session kept (${cn.map((x) => x.detail)})`);
  await Promise.all([end(B), end(C2)]);

  // Kinds and the device's answer (design/push.md §7): a registration with "wake": 1 gets the second layout (the label,
  // 0x01, the kind, a 12-byte token); a chat envelope is a message, anything else other; the device's POST /push/ack
  // lets the next wake go a minute after the last instead of 15; without it the 15 minutes stay.
  await relay.close();
  relay = await startRelay({ ...cfg, db: join(dir, 'kinds.db'), push: { ...T, now: () => ms } });
  const chK = await (await fetch(`${base()}/challenge?did=${encodeURIComponent(bob.did)}`)).json();
  ok(chK.push === PUSH_V && chK.push_wake === 1, 'GET /challenge says push_wake: 1 beside push');
  const env = (kindByte) => Buffer.concat([Buffer.from([0x01, kindByte]), randomBytes(62)]);
  ok(kindOf('m/' + 'a'.repeat(32), env(0)) === 'message' && kindOf('m/' + 'a'.repeat(32), env(0x80)) === 'message' && kindOf('m/' + 'a'.repeat(32), env(1)) === 'other'
    && kindOf('i/' + 'a'.repeat(32), env(0)) === 'other' && kindOf('m/' + 'a'.repeat(32), Buffer.from([2, 0, 0])) === 'other' && kindOf('m/x', null) === 'other',
    'kindOf: a chat envelope on a mailbox (version 1, kind 0, carrying or not) is a message; an invite answer, another version, an invite topic: other');
  const v1 = wakeV1('message', Buffer.alloc(12, 7));
  // Pinned, opened by apps/android/test/WebPushTest.java: the second layout under the RFC's keys and salt.
  ok(encrypt(v1, b(RFC.uaPublic), b(RFC.auth), { salt: b(RFC.salt), ecdh: asKey() }).toString('base64url') === 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_WltxQDr23ZlTPu6FJ-lJe9mCFuNwyba7ilB975t2XLJaA0EYQQFcsuR6uHilm0ef4', 'the second layout under the RFC\'s keys and salt: the pinned vector');
  ok(v1.length === 32 && v1.subarray(0, 18).equals(WAKE.subarray(0, 18)) && v1[18] === 1 && v1[19] === KIND_CODE.message && v1.subarray(20).equals(Buffer.alloc(12, 7)) && KIND_CODE.call === 0x63 && KIND_CODE.other === 0x6f,
    'wakeV1: 32 bytes, the label, 0x01, the kind (m, c, o), the token');
  const regW = Buffer.from(JSON.stringify({ v: PUSH_V, endpoint: ENDPOINT, p256dh: RFC.uaPublic, auth: RFC.auth, wake: 1 }));
  const AA = { anyAddress: true };
  ok(parseRegistration(regW, AA).wake === true && parseRegistration(regBytes(), AA).wake === false && parseRegistration(Buffer.from(JSON.stringify({ v: PUSH_V, endpoint: ENDPOINT, p256dh: RFC.uaPublic, auth: RFC.auth, wake: 2 })), AA).why,
    'a registration: "wake": 1 or nothing; any other value refused');
  const boxK = `m/${randomBytes(16).toString('hex')}`;
  hits.length = 0; ms += REWAKE_MS;
  B = await login(bob);
  await subscribe(B, boxK);
  await publish(B, PUSH_TOPIC, regW);
  ok(notices(B).filter((x) => x.code === 'push').length === 0, 'bob registers with "wake": 1: taken');
  await end(B); await until(() => relay.broker.clients[clientId(bob)] === undefined);
  const AK = await login(alice);
  const opened = (i) => decrypt(wakes()[i].body, b(RFC.uaPrivate), b(RFC.auth)).plaintext;
  await publish(AK, boxK, env(0));
  ok(await until(() => wakes().length === 1) && opened(0).length === 32 && opened(0).subarray(0, 18).equals(WAKE.subarray(0, 18)) && opened(0)[18] === 1 && opened(0)[19] === KIND_CODE.message && wakes()[0].body.length === 135,
    'bob away, a chat envelope: one wake of the second layout, kind m, the same 135 bytes on the wire');
  const token1 = opened(0).subarray(20).toString('base64url');
  ms += ACK_GAP_MS + GAP_MS;
  await publish(AK, boxK, env(0));
  await sleep(300);
  ok(wakes().length === 1, 'a second message a minute later, no answer from the phone: no wake (the 15 minutes stay)');
  const ackPost = (body) => fetch(`${base()}/push/ack`, { method: 'POST', body });
  const r0 = await ackPost('A'.repeat(16)), r1 = await ackPost(token1);
  ok(r0.status === 200 && (await r0.json()).ok === true && r1.status === 200 && (await r1.json()).ok === true, 'POST /push/ack: the same answer for any token (no oracle)');
  await publish(AK, boxK, env(1));
  ok(await until(() => wakes().length === 2) && opened(1)[19] === KIND_CODE.message, 'answered, a minute on: the next store wakes again; its kind the highest waiting since the last (a message before the other: m)');
  const token2 = opened(1).subarray(20).toString('base64url');
  ok(token2 !== token1 && token2.length === 16, 'each wake its own token');
  await ackPost(token1);   // used: nothing
  await ackPost(token2);
  ms += GAP_MS;
  await publish(AK, boxK, env(1));
  await sleep(300);
  ok(wakes().length === 2, `answered, but within ${ACK_GAP_MS / 1000} s of the last wake: none (one a minute)`);
  ms += ACK_GAP_MS;
  await publish(AK, boxK, env(1));
  ok(await until(() => wakes().length === 3) && opened(2)[19] === KIND_CODE.other, 'then the next: an invite-kind envelope alone waits: kind o');
  await ackPost(token2);   // an old token after a newer wake: nothing
  ms += ACK_GAP_MS + GAP_MS;
  await publish(AK, boxK, env(0));
  await sleep(300);
  ok(wakes().length === 3, 'a token of an earlier wake answers nothing: the latest wake unanswered, no wake');
  B = await login(bob);
  await until(() => queuedFor(bob) === 0);
  await end(B); await until(() => relay.broker.clients[clientId(bob)] === undefined);
  ms += GAP_MS;
  await publish(AK, boxK, env(0));
  ok(await until(() => wakes().length === 4) && opened(3)[19] === KIND_CODE.message, 'bob logs in and leaves: the next message wakes him at once, kind m');
  // A message delivered to bob while connected and acknowledged at once leaves no kind behind: the next wake names only
  // what waits (before, it said m for an invite answer).
  B = await login(bob);
  await until(() => queuedFor(bob) === 0);
  await publish(AK, boxK, env(0));
  await until(() => queuedFor(bob) === 0);
  await sleep(100);
  const noEntry = relay.push.pending().unacked;
  await end(B); await until(() => relay.broker.clients[clientId(bob)] === undefined);
  ms += GAP_MS;
  await publish(AK, boxK, env(1));
  ok(await until(() => wakes().length === 5) && opened(4)[19] === KIND_CODE.other && noEntry === 0, `a message acknowledged at once, then bob away and an invite answer: the wake says o, not m (${String.fromCharCode(opened(4)?.[19])})`);
  // Silent (push.mjs "Silent"): a chat envelope whose kind byte's low 7 bits are 0x40 (a receipt, a progress line) is stored and
  // delivered, never a wake, and never raises the kind of the next one.
  ok(kindOf(boxK, env(0x40)) === 'silent' && kindOf(boxK, env(0xc0)) === 'silent' && kindOf(boxK, env(0x41)) === 'other' && kindOf('i/' + 'a'.repeat(32), env(0x40)) === 'other'
    && kindOf(boxK, Buffer.from([2, 0x40, 0])) === 'other' && !Object.hasOwn(KIND_CODE, 'silent'),
    'kindOf: 0x40 (or 0xc0, carrying) on a mailbox: silent; 0x41, an invite topic, another version: other; no wake byte for it');
  ms += REWAKE_MS;
  const q0 = queuedFor(bob);
  await publish(AK, boxK, env(0x40));
  await publish(AK, boxK, env(0xc0));
  await sleep(300);
  ok(wakes().length === 5 && queuedFor(bob) === q0 + 2, `bob away, two silent envelopes: both stored (${queuedFor(bob) - q0}), no wake`);
  await publish(AK, boxK, env(1));
  ok(await until(() => wakes().length === 6) && opened(5)[19] === KIND_CODE.other, 'then an invite answer: woken, kind o (the silent ones waiting raise nothing)');
  ms += REWAKE_MS;
  await publish(AK, boxK, env(0x40));
  await sleep(300);
  const quiet = wakes().length === 6;
  await publish(AK, boxK, env(0));
  ok(quiet && await until(() => wakes().length === 7) && opened(6)[19] === KIND_CODE.message, 'a silent one (no wake), then a message: it wakes, kind m');
  B = await login(bob);
  await until(() => queuedFor(bob) === 0);
  await sleep(100);
  const silentIn = B.box.filter((m) => m.t === boxK && (m.p[1] & 0x7f) === 0x40).length;
  ok(silentIn === 3 && queuedFor(bob) === 0, `bob logs in: the silent ones delivered as any other (${silentIn} of 3)`);
  await end(B); await until(() => relay.broker.clients[clientId(bob)] === undefined);
  await end(AK);

  // A test wake's token is kept beside the real wake's (answering the test spent the real one), and every token
  // starts with the relay's tag, so the phone answers only the relay that woke it.
  {
    const tdb = openDb(join(dir, 'tokens.db'));
    let t = 0;
    const bodies = [];
    const p = pushWakes({ db: tdb, host: 'relay.test', clock: () => now, keyFile: join(dir, 'tokens.key'), anyAddress: true, send: async (u, body) => { bodies.push(body); return 201; }, now: () => t, unackedMs: 0, testMs: 10, log: () => {} });
    const acct = 'c'.repeat(64), tokenAt = (i) => decrypt(bodies[i], b(RFC.uaPrivate), b(RFC.auth)).plaintext.subarray(20);
    p.register(acct, Buffer.from(JSON.stringify({ v: PUSH_V, endpoint: ENDPOINT, p256dh: RFC.uaPublic, auth: RFC.auth, wake: 1 })));
    p.wake(acct, 'message');
    await until(() => bodies.length === 1);
    p.register(acct, Buffer.from(JSON.stringify({ v: PUSH_V, test: true })));
    await until(() => bodies.length === 2);
    const real = tokenAt(0), test = tokenAt(1), tagOk = real.subarray(0, 4).equals(relayTag('relay.test')) && test.subarray(0, 4).equals(relayTag('relay.test')) && !relayTag('other.test').equals(relayTag('relay.test'));
    const ackTest = p.ack(test.toString('base64url')), ackReal = p.ack(real.toString('base64url'));
    t += ACK_GAP_MS + GAP_MS;
    ok(tagOk && ackTest && ackReal && p.wake(acct, 'message'), `a test after a wake: both tokens answer, the real wake's still good (the next wake a minute on); each token starts with the relay's tag ${relayTag('relay.test').toString('hex')}`);
    p.close(); tdb.close();
  }

  // A failing endpoint (a 503, a timeout) backs off on its own, GAP_MS doubling with each failure in a row, and
  // FAIL_DROP failures in a row drop the registration; one endpoint host holds at most HOST_IN_FLIGHT of the
  // IN_FLIGHT POST slots: an endpoint answering 503 was posted every GAP_MS, and 32 such accounts held every slot.
  {
    const fdb = openDb(join(dir, 'fail.db'));
    let t = 0, posts = 0;
    const regOf = (host) => { const e = createECDH('prime256v1'); e.generateKeys(); return Buffer.from(JSON.stringify({ v: PUSH_V, endpoint: `https://${host}/x`, p256dh: e.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') })); };
    const p = pushWakes({ db: fdb, host: 'relay.test', clock: () => now, keyFile: join(dir, 'fail.key'), anyAddress: true, send: async () => { posts++; return 503; }, now: () => t, unackedMs: 0, log: () => {} });
    const acct = 'f'.repeat(64);
    p.register(acct, regOf('failing.example'));
    for (; t < REWAKE_MS; t += GAP_MS) { p.wake(acct, 'message'); await new Promise((r) => setImmediate(r)); }
    await sleep(50);
    ok(posts <= 9, `an endpoint answering 503, a message every ${GAP_MS / 1000} s for ${REWAKE_MS / 60000} min: ${posts} POSTs, backing off (was ${REWAKE_MS / GAP_MS})`);
    for (t += 0; posts < FAIL_DROP && t < 4 * 3600_000; t += GAP_MS) { p.wake(acct, 'message'); await new Promise((r) => setImmediate(r)); }
    await sleep(50);
    ok(posts === FAIL_DROP && !p.has(acct), `${FAIL_DROP} failures in a row: the registration is dropped (the app registers again at its next login)`);
    p.close();
    let release = [];
    const q = pushWakes({ db: fdb, host: 'relay.test', clock: () => now, keyFile: join(dir, 'fail.key'), anyAddress: true, send: () => new Promise((r) => release.push(r)), now: () => t, unackedMs: 0, log: () => {} });
    const slow = Array.from({ length: 40 }, (_, i) => i.toString(16).padStart(64, 'a'));
    for (const a of slow) q.register(a, regOf('tarpit.example'));
    const other = 'b'.repeat(64);
    q.register(other, regOf('elsewhere.example'));
    for (const a of slow) q.wake(a, 'message');
    q.wake(other, 'message');
    await sleep(20);
    ok(release.length === HOST_IN_FLIGHT + 1 && q.pending().held === 40 - HOST_IN_FLIGHT && IN_FLIGHT > HOST_IN_FLIGHT, `40 wakes to one slow host take ${HOST_IN_FLIGHT} POST slots of ${IN_FLIGHT}; another host's wake still goes (${release.length} in flight, ${q.pending().held} waiting for the host)`);
    for (const r of release.splice(0)) r(201);
    await sleep(20);
    ok(release.length === HOST_IN_FLIGHT && q.pending().held === 40 - 2 * HOST_IN_FLIGHT, 'as the host\'s POSTs end, the next of its wakes go');
    while (release.length) { for (const r of release.splice(0)) r(201); await sleep(10); }
    q.close(); fdb.close();
  }

  // A database error inside a wake (R-9): logged, never an unhandled rejection that ends the relay;
  // the next wake still goes.
  {
    const edb = openDb(join(dir, 'err.db'));
    const unhandled = [], logged = [], onRej = (e) => unhandled.push(e);
    process.on('unhandledRejection', onRej);
    let t = 0, status = 410, posts = 0;
    const regOf = () => { const e = createECDH('prime256v1'); e.generateKeys(); return Buffer.from(JSON.stringify({ v: PUSH_V, endpoint: 'https://gone.example/x', p256dh: e.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') })); };
    const p = pushWakes({ db: edb, host: 'relay.test', clock: () => now, keyFile: join(dir, 'err.key'), anyAddress: true, send: async () => { posts++; return status; }, now: () => t, unackedMs: 0, log: (l) => logged.push(l) });
    const acct = 'e'.repeat(64), acct2 = 'd'.repeat(64);
    p.register(acct, regOf()); p.register(acct2, regOf());
    const settle = edb.settle;
    edb.settle = () => { throw new Error('disk I/O error'); };
    p.wake(acct, 'message');
    await sleep(50);
    edb.settle = settle; status = 201; t += REWAKE_MS;
    p.wake(acct2, 'message');
    await sleep(50);
    process.off('unhandledRejection', onRej);
    ok(unhandled.length === 0 && logged.includes('push bug Error') && posts === 2, `a database error after a wake's POST: logged (${logged.join('; ')}), no unhandled rejection, the next wake goes (${posts} POSTs)`);
    p.close(); edb.close();
  }

  // An identity that has proven no work registers no endpoint and asks no test (the relay would POST to any https URL it
  // names); it may unregister. POST /push/ack reads at most 64 bytes.
  await relay.close();
  relay = await startRelay({ ...cfg, db: join(dir, 'pow.db'), policy: { sender: ({ sender }) => (sender === accountOf(carol.original) ? { code: 'pow', detail: 'prove work first' } : null) }, push: { ...T, now: () => ms, testMs: 10 } });
  {
    const C = await login(carol);
    hits.length = 0;
    await publish(C, PUSH_TOPIC, regBytes());
    await publish(C, PUSH_TOPIC, Buffer.from(JSON.stringify({ v: PUSH_V, test: true })));
    await publish(C, PUSH_TOPIC, Buffer.alloc(0));
    await sleep(200);
    const codes = notices(C).map((x) => x.code);
    ok(codes.join() === 'pow,pow' && relay.db.raw.prepare('SELECT count(*) AS n FROM push').get().n === 0 && hits.length === 0, `an unproven identity: its registration and test refused pow, nothing stored or posted; its unregister taken (${codes})`);
    const big = await fetch(`${base()}/push/ack`, { method: 'POST', body: 'A'.repeat(65) });
    ok(big.status === 200 && (await big.json()).ok === true, 'POST /push/ack of 65 bytes: the same answer, nothing past 64 bytes read');
    await end(C);
  }

  // RELAY_PUSH off: GET /challenge says nothing; no table is written.
  await relay.close();
  relay = await startRelay({ ...cfg, db: join(dir, 'off.db'), push: false });
  const off = await (await fetch(`${base()}/challenge?did=${encodeURIComponent(carol.did)}`)).json();
  ok(off.push === undefined && relay.push === null, 'push off: GET /challenge has no push field');
} finally {
  await relay.close();
  fake.closeAllConnections?.();
  fake.close();
}
console.log(failed ? `${failed} FAILED, ${n - failed} passed` : `ALL PASS (${n})`);
process.exit(failed ? 1 : 0);
