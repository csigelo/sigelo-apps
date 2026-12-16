#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// relay/test/listings.mjs — the market's pointers and ask lane (listings.mjs) on a relay of its own:
// POST, renew, caps (free 20, Pro 200), DELETE, erasure, GET gated by the publisher's live session
// and its hours, the brakes, no identifier in an answer or the log; the k/ lane: who subscribes, who
// publishes, sizes, the 60 s life, the per-account brake, proof of work, delivery to the holder
// only. Prints "ALL PASS (n)".
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'mqtt';
import { startRelay } from '../server.mjs';
import { accountOf, clientIdOf, openDb } from '../db.mjs';
import { market as marketOf, ASKS, ASK_BYTES, ASK_REPLY_BYTES, ASK_TTL, FETCHES, FRAME_BYTES, FREE_ROWS, LISTING_TTL, PRO_ROWS, WRITES } from '../listings.mjs';
import { clientId, identity, password } from './fixtures.mjs';

let n = 0, failed = 0;
const ok = (cond, what) => { n++; if (cond) console.log(`ok ${what}`); else { failed++; console.log(`FAIL ${what}`); } };
setTimeout(() => { console.log(`FAIL the run did not finish in 120 s (${n} checks so far)`); process.exit(1); }, 120000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(10); } return cond(); };

const DAY = 86400;
const dir = mkdtempSync(join(tmpdir(), 'sigelo-listings-'));
let now = Date.parse('2026-11-13T10:00:00Z') / 1000;
const alice = identity('alice'), bob = identity('bob'), carol = identity('carol'), dave = identity('dave'), erin = identity('erin');
const pro = new Set([accountOf(erin.original)]);
// Proof of work, stubbed (allowance.mjs sender): dave has proven none.
const unproven = new Set([accountOf(dave.original)]);
const policy = { sender: ({ sender }) => (unproven.has(sender) ? { code: 'pow', detail: 'prove work first' } : null) };
const REPLY = 600 * 1024;
const lines = [];
const cfg = { host: 'relay.test', db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 1000, verifyBudget: 1e6, clock: () => now, diskUsed: () => 0.1, log: (l) => lines.push(l),
  policy, market: { pro: (account) => pro.has(account), replyBytes: REPLY } };
let relay = await startRelay(cfg);
const base = () => `http://127.0.0.1:${relay.ports.http}`;
const realIp = (ip) => (ip ? { 'x-real-ip': ip } : {});
const catOf = (code) => createHash('sha256').update(`sigelo-listing/0${code}`).digest('hex');
const askTopic = () => `k/${randomBytes(16).toString('hex')}`;

let net = 0;
const nextIp = () => `10.${Math.floor(++net / 256)}.${net % 256}.7`;
const login = async (id, ip) => {
  const { challenge } = await (await fetch(`${base()}/challenge?did=${encodeURIComponent(id.did)}`, { headers: realIp(ip) })).json();
  return { username: id.did, client_id: clientId(id), password: password(id, challenge) };
};
const call = async (method, path, id, fields = {}, ip = nextIp()) => {
  const res = await fetch(`${base()}${path}`, { method, headers: realIp(ip), body: JSON.stringify({ ...(id ? await login(id, ip) : {}), ...fields }) });
  return { status: res.status, json: await res.json() };
};
const listing = (fields = {}) => ({ v: 'sigelo-listing/0', cat: catOf('unspsc:50201706'), kind: 'offer', ask: askTopic(), hours: null, exp: now + 7 * DAY, ...fields });
const post = (id, fields, ip) => call('POST', '/listings', id, listing(fields), ip);
const get = async (cat, ip = '203.0.113.9') => { const res = await fetch(`${base()}/listings/${cat}`, { headers: realIp(ip) }); return { status: res.status, text: await res.clone().text(), json: await res.json() }; };
const mqtt = async (id) => {
  const { challenge } = await (await fetch(`${base()}/challenge?did=${encodeURIComponent(id.did)}`)).json();
  return new Promise((resolve, reject) => {
    const c = connect({ host: '127.0.0.1', port: relay.ports.tcp, protocolVersion: 4, clean: false, clientId: clientId(id), username: id.did, password: password(id, challenge), reconnectPeriod: 0, connectTimeout: 5000 });
    c.box = [];
    c.on('message', (t, p, packet) => c.box.push({ t, p, qos: packet.qos }));
    c.once('connect', () => resolve(c));
    c.once('error', reject);
  });
};
const subscribe = (c, t) => new Promise((resolve) => c.subscribe(t, { qos: 1 }, (e, g) => resolve(e ? 'error' : g[0].qos)));
const unsubscribe = (c, t) => new Promise((resolve) => c.unsubscribe(t, () => resolve()));
const publish = (c, t, p) => new Promise((resolve) => c.publish(t, p, { qos: 1 }, () => resolve()));
const notices = (c) => c.box.filter((m) => m.t === '$sigelo/notice').map((m) => JSON.parse(m.p).code);
const got = (c, t) => c.box.filter((m) => m.t === t);
const end = (c) => new Promise((resolve) => c.end(false, {}, resolve));
// Publish, then the notice codes it drew.
const send = async (c, t, p) => { const before = c.box.length; await publish(c, t, p); await sleep(40); return c.box.slice(before).filter((m) => m.t === '$sigelo/notice').map((m) => JSON.parse(m.p).code); };
const rowsOf = (id) => relay.db.raw.prepare('SELECT * FROM listings WHERE account = ?').all(accountOf(id.original));

// ---- POST /listings ----
const coffee = catOf('unspsc:50201706'), nails = catOf('unspsc:31161500');
const A = askTopic();
let r = await post(alice, { ask: A, hours: [[8, 20]] });
const endOfDay = Math.ceil((now + 7 * DAY) / DAY) * DAY, today = Math.floor(now / DAY) * DAY;
ok(r.status === 200 && r.json.ok === true && r.json.exp === endOfDay && r.json.since === today && r.json.rows === 1 && r.json.cap === FREE_ROWS && FREE_ROWS === 20 && PRO_ROWS === 200,
  `POST /listings: kept to the end of its UTC day, since the day first posted, free cap 20 (${JSON.stringify(r.json)})`);
const row = rowsOf(alice)[0];
ok(rowsOf(alice).length === 1 && row.cat_hash === coffee && row.kind === 'offer' && row.ask_topic === A && row.hours === '[[8,20]]' && Object.keys(row).sort().join() === 'account,ask_topic,cat_hash,exp,hours,kind,since',
  'table listings: {cat_hash, kind, account, ask_topic, hours, since, exp}, the account a hash');
now += 3600;
r = await post(alice, { ask: A, hours: [[8, 20]], exp: now + 20 * DAY });
ok(r.json.ok && r.json.since === today && r.json.rows === 1 && r.json.exp === Math.ceil((now + 20 * DAY) / DAY) * DAY && rowsOf(alice).length === 1, 'posting the same (cat, kind) again renews it: one row, since kept, exp moved');
r = await post(alice, { ask: A, kind: 'want', cat: nails, hours: null });
ok(r.json.ok && r.json.rows === 2, 'a want beside the offer: a second row');

const bad = async (fields, what) => { const x = await post(alice, fields); ok(x.status === 200 && x.json.ok === false && x.json.check === 'listing_bad', `refused listing_bad: ${what} (${x.json.detail})`); };
await bad({ v: 'sigelo-listing/1' }, 'another v');
await bad({ cat: 'ab'.repeat(31) }, 'a short cat');
await bad({ kind: 'sell' }, 'a kind not offer, want or profile');
await bad({ ask: 'm/' + 'a'.repeat(32) }, 'an ask topic not k/');
await bad({ hours: [[8, 8]] }, 'hours h1 = h2');
await bad({ hours: [[8, 25]] }, 'an hour past 24');
await bad({ hours: [] }, 'no ranges');
await bad({ hours: Array(9).fill([1, 2]) }, 'more than 8 ranges');
await bad({ exp: now + LISTING_TTL + 400 }, 'exp past 30 days');
await bad({ exp: now - 1 }, 'exp past');
r = await post(bob, { ask: A, cat: catOf('unspsc:10101501') });
ok(r.json.ok === false && r.json.check === 'listing_bad' && /another identity/.test(r.json.detail), 'another identity\'s ask topic: listing_bad');
r = await call('POST', '/listings', alice, { ...listing(), extra: 1 });
ok(r.status === 400, 'an unknown field: 400');
r = await call('POST', '/listings', null, { username: alice.did, client_id: clientId(alice), password: '{}', ...listing() });
ok(r.json.ok === false && r.json.check === 'password', `a bad login: its check (${r.json.check})`);

// ---- caps ----
const bobAsk = askTopic();
for (let i = 0; i < FREE_ROWS; i++) r = await post(bob, { ask: bobAsk, cat: catOf(`unspsc:1000${i}`) });
ok(r.json.ok && r.json.rows === FREE_ROWS, `bob posts ${FREE_ROWS} rows`);
r = await post(bob, { ask: bobAsk, cat: catOf('unspsc:99999999') });
ok(r.json.ok === false && r.json.check === 'listing_cap' && /Pro: 200/.test(r.json.detail), `the 21st: listing_cap (${r.json.detail})`);
r = await post(bob, { ask: bobAsk, cat: catOf('unspsc:10000') });
ok(r.json.ok === true, 'at the cap, renewing a row still works');
const erinAsk = askTopic();
for (let i = 0; i < FREE_ROWS + 1; i++) r = await post(erin, { ask: erinAsk, cat: catOf(`unspsc:2000${i}`) });
ok(r.json.ok && r.json.rows === FREE_ROWS + 1 && r.json.cap === PRO_ROWS, `a Pro identity: past 20, cap 200 (${r.json.rows}/${r.json.cap})`);

// ---- DELETE /listings ----
r = await call('DELETE', '/listings', bob, { cat: catOf('unspsc:10000') });
ok(r.json.ok && r.json.removed === 1 && rowsOf(bob).length === FREE_ROWS - 1, 'DELETE {cat}: that row');
r = await call('DELETE', '/listings', bob, { cat: catOf('unspsc:10001'), kind: 'want' });
ok(r.json.ok && r.json.removed === 0, 'DELETE {cat, kind}: only that kind (none here)');
// A profile's pointer (design/profile.md §3): kind "profile" on SHA-256("sigelo-profile/0" ‖ DID), counted with the rest.
const bobProfile = createHash('sha256').update(`sigelo-profile/0${bob.original}`).digest('hex');
r = await post(bob, { ask: bobAsk, cat: bobProfile, kind: 'profile', hours: null });
ok(r.json.ok && r.json.rows === FREE_ROWS && rowsOf(bob).some((x) => x.kind === 'profile' && x.cat_hash === bobProfile && x.ask_topic === bobAsk), 'POST kind "profile": a row beside the offers, the same ask topic');
const notBobs = createHash('sha256').update(`sigelo-profile/0${alice.original}`).digest('hex');
r = await post(bob, { ask: bobAsk, cat: notBobs, kind: 'profile', hours: null });
ok(r.json.ok === false && r.json.check === 'listing_bad' && !rowsOf(bob).some((x) => x.cat_hash === notBobs), `a profile row under another identity's DID hash (public): listing_bad, nothing stored, its lookups stay its own (${r.json.detail})`);
r = await post(bob, { ask: bobAsk, cat: catOf('unspsc:10000') });
ok(r.json.ok === false && r.json.check === 'listing_cap', 'a profile row counts against the 20 like any row');
r = await call('DELETE', '/listings', bob, { all: true });
ok(r.json.ok && r.json.removed === FREE_ROWS - 1 && rowsOf(bob).length === 1 && rowsOf(bob)[0].kind === 'profile', 'DELETE {all: true}: every offer and want row of the identity, never its profile row');
r = await call('DELETE', '/listings', bob, { cat: bobProfile, kind: 'profile' });
ok(r.json.ok && r.json.removed === 1 && rowsOf(bob).length === 0, 'DELETE {cat, kind: "profile"}: the profile row');
r = await call('DELETE', '/listings', bob, { all: false });
ok(r.status === 400, 'DELETE {all: false}: 400');
r = await call('DELETE', '/listings', bob, { cat: coffee });
ok(r.json.ok && r.json.removed === 0 && rowsOf(alice).length === 2, 'another identity\'s rows are not its to delete');

// ---- pow: an identity with no proof of work posts nothing (allowance.mjs keep) ----
cfg.policy.keep = ({ account }) => !unproven.has(account);
r = await post(dave, {});
ok(r.json.ok === false && r.json.check === 'pow', `a new identity without proof of work: pow (${r.json.detail})`);

// ---- GET: live session, hours ----
r = await get(coffee);
ok(r.status === 200 && r.json.ok === true && r.json.listings.length === 0, 'GET /listings/<cat>: none while the publisher holds no session');
const ac = await mqtt(alice);
ok(await subscribe(ac, A) !== 'error', 'the publisher subscribes to its ask topic');
r = await get(coffee);
ok(r.json.listings.length === 1 && r.json.listings[0].ask === A && r.json.listings[0].kind === 'offer' && r.json.listings[0].since === today && Object.keys(r.json.listings[0]).sort().join() === 'ask,kind,since',
  `online, inside its hours (10:00 UTC in 8-20): [{ask, kind, since}] (${JSON.stringify(r.json.listings)})`);
ok((await get(nails)).json.listings.length === 1, 'hours null: always');
const aliceProfile = createHash('sha256').update(`sigelo-profile/0${alice.original}`).digest('hex');
await post(alice, { ask: A, cat: aliceProfile, kind: 'profile', hours: null });
r = await get(aliceProfile);
ok(r.json.listings.length === 1 && r.json.listings[0].ask === A && r.json.listings[0].kind === 'profile', 'a profile row: GET by the DID\'s hash answers its ask topic while the session holds it');
await call('DELETE', '/listings', alice, { cat: aliceProfile, kind: 'profile' });
const leak = [alice, bob, carol, erin].flatMap((id) => [id.did, id.original, accountOf(id.original), clientIdOf(id.original)]);
ok(!leak.some((x) => r.text.includes(x)), 'GET names no DID, account or client id');
now = Date.parse('2026-11-13T21:00:00Z') / 1000;
ok((await get(coffee)).json.listings.length === 0, '21:00 UTC, outside 8-20: not listed');
await post(alice, { ask: A, hours: [[20, 9]] });
ok((await get(coffee)).json.listings.length === 1, 'hours [20, 9] wrap past midnight: listed at 21:00');
now = Date.parse('2026-11-13T10:00:00Z') / 1000 + 3600;
await post(alice, { ask: A, hours: [[8, 20]] });
r = await get('xyz');
ok(r.status === 400 && r.json.check === 'listing_bad', 'GET of a malformed hash: 400 listing_bad');

// ---- the ask lane ----
const bc = await mqtt(bob), cc = await mqtt(carol), R = askTopic(), C = askTopic();
ok(await subscribe(bc, R) !== 'error', 'a searcher holds a reply topic');
ok(await subscribe(cc, A) === 'error' || notices(cc).includes('ask_taken'), 'another identity subscribing to the ask topic: refused');
ok(await until(() => notices(cc).includes('ask_taken')), 'its notice: ask_taken');
await subscribe(cc, R);
ok(await until(() => notices(cc).filter((x) => x === 'ask_taken').length === 2), 'another identity subscribing to a held reply topic: ask_taken');
const ask = randomBytes(ASK_BYTES);
ok((await send(bc, A, ask)).length === 0 && await until(() => got(ac, A).some((m) => m.p.equals(ask))), 'an ask of 4 KB reaches the publisher\'s session');
ok(got(ac, A).every((m) => m.qos === 0), 'delivered at QoS 0: nothing of the lane is queued or acknowledged');
ok((await send(bc, A, randomBytes(ASK_BYTES + 1))).includes('too_large'), 'an ask over 4 KB: too_large');
const frame = randomBytes(FRAME_BYTES);
ok((await send(ac, R, frame)).length === 0 && await until(() => got(bc, R).some((m) => m.p.equals(frame))), 'the answer, a frame of 256 KB, reaches the reply topic\'s holder');
ok((await send(ac, R, randomBytes(FRAME_BYTES + 1))).includes('too_large'), 'a frame over 256 KB: too_large');
ok((await send(ac, R, randomBytes(FRAME_BYTES))).length === 0, 'a second frame, inside the answer\'s budget');
ok((await send(ac, R, randomBytes(FRAME_BYTES))).includes('ask_budget') && ASK_REPLY_BYTES === 16 * 1024 * 1024, `past the bytes per ask (16 MB; ${REPLY} here): ask_budget`);
ok((await send(cc, R, randomBytes(100))).includes('ask_unasked'), 'one the searcher did not ask: ask_unasked');
ok((await send(cc, askTopic(), randomBytes(100))).includes('no_reader'), 'a k/ topic nobody holds: no_reader');
const before = got(bc, R).length;
await sleep(50);
ok(got(cc, R).length === 0 && got(bc, R).length === before, 'nobody else got the answer');

// The 60 s life.
now += ASK_TTL + 1;
ok((await send(ac, R, randomBytes(100))).includes('no_reader') && ASK_TTL === 60, '61 s after the ask: the reply topic is gone (no_reader)');
ok(await subscribe(cc, R) !== 'error', 'and free: another identity may hold it now');
ok((await send(cc, A, randomBytes(100))).length === 0, 'carol asks alice');
const toCarol = randomBytes(300);
ok((await send(ac, R, toCarol)).length === 0 && await until(() => got(cc, R).some((m) => m.p.equals(toCarol))), 'alice answers carol on R');
await sleep(50);
ok(!got(bc, R).some((m) => m.p.equals(toCarol)), 'bob, still subscribed to R in the broker, gets nothing: delivery to the holder only');

// The per-account brake: 10 asks per 10 minutes.
await subscribe(bc, C);
now = Math.ceil(now / ASKS.window) * ASKS.window + 1;
let sent = 0;
for (let i = 0; i < ASKS.n; i++) if ((await send(bc, A, randomBytes(64))).length === 0) sent++;
ok(sent === ASKS.n && ASKS.n === 10 && ASKS.window === 600, '10 asks in a window');
ok((await send(bc, A, randomBytes(64))).includes('ask_rate'), 'the 11th: ask_rate');
ok((await send(cc, A, randomBytes(64))).length === 0, 'another identity still asks');
now += ASKS.window;
ok((await send(bc, A, randomBytes(64))).length === 0, 'the next window: asks again');

// Proof of work.
const dc = await mqtt(dave);
await subscribe(dc, askTopic());
ok(await until(() => notices(dc).includes('pow')), 'no proof of work: no reply topic (pow)');
ok((await send(dc, A, randomBytes(64))).includes('pow'), 'no proof of work: no ask (pow)');
await end(dc);

// Unsubscribe and session end free the ask topic; the listing hides.
await unsubscribe(ac, A);
await sleep(50);
ok((await get(coffee)).json.listings.length === 0, 'the publisher unsubscribed: not listed');
ok((await send(bc, A, randomBytes(64))).includes('no_reader'), 'an ask then: no_reader');
await subscribe(ac, A);
ok((await get(coffee)).json.listings.length === 1, 'subscribed again: listed');
await end(ac);
await sleep(100);
ok((await get(coffee)).json.listings.length === 0 && (await send(bc, A, randomBytes(64))).includes('no_reader'), 'the session ended: not listed, asks no_reader');

// A reply topic held, then listed by its holder: an ask topic.
const P = askTopic();
await subscribe(cc, P);
r = await post(carol, { ask: P, cat: catOf('unspsc:44444444') });
ok(r.json.ok, 'carol lists with a topic she holds as a reply topic');
ok((await get(catOf('unspsc:44444444'))).json.listings.length === 1, 'listed at once: it is her ask topic now');
r = await post(bob, { ask: C, cat: catOf('unspsc:55555555') });
ok(r.json.ok === true, 'bob lists with his own reply topic');

// ---- brakes ----
let last;
for (let i = 0; i < FETCHES.n; i++) last = await get(coffee, '198.51.100.30');
const over = await get(coffee, '198.51.100.30');
ok(last.status === 200 && over.status === 429 && over.json.check === 'rate' && FETCHES.n === 120, `GET: ${FETCHES.n} per network per 10 minutes, then 429 rate`);
ok((await get(coffee, '198.51.101.31')).status === 200, 'another network still looks up');
for (let i = 0; i < WRITES.n; i++) last = await fetch(`${base()}/listings`, { method: 'POST', headers: realIp('198.51.100.40'), body: '{}' });
const w = await fetch(`${base()}/listings`, { method: 'POST', headers: realIp('198.51.100.40'), body: '{}' });
ok(last.status === 400 && w.status === 429 && (await w.json()).check === 'rate', `POST and DELETE: ${WRITES.n} per network per 10 minutes, counted before the body`);

// ---- stats, log ----
const stats = await (await fetch(`${base()}/stats`)).json();
const statsPublic = await (await fetch(`${base()}/stats`, { headers: realIp('203.0.113.50') })).json();
ok(stats.market?.listings === relay.db.raw.prepare('SELECT count(*) AS n FROM listings').get().n && stats.market.asks_today > 10 && !('market' in statsPublic),
  `GET /stats, operator view: market {listings, asks_today} (${JSON.stringify(stats.market)}); not in the proxied view`);
const logged = lines.join('\n');
ok(!/k\/[0-9a-f]/.test(logged) && !leak.some((x) => logged.includes(x)), 'the log holds no ask topic, DID, account or client id');

// ---- erasure, restart, sweep ----
await end(bc); await end(cc);
relay.db.erase(accountOf(alice.original));
ok(rowsOf(alice).length === 0 && rowsOf(erin).length === FREE_ROWS + 1, 'an erasure drops the account\'s rows, nobody else\'s');
await relay.close();
relay = await startRelay(cfg);
ok(rowsOf(erin).length === FREE_ROWS + 1, 'rows survive a restart');
ok((await get(catOf('unspsc:20000'))).json.listings.length === 0, 'the lane does not: nobody holds an ask topic after a restart');
now += 40 * DAY;
relay.sweep(now);
ok(relay.db.raw.prepare('SELECT count(*) AS n FROM listings').get().n === 0, 'the sweep drops expired rows');
await relay.close();

// GET draws its rows at random from those listed (here 2 of 3): in the order of their ask topics, identities with
// topics sorting first kept the others out of a category for good.
{
  const mdb = openDb(join(dir, 'drawn.db')), t = now, m = marketOf({ db: mdb, clock: () => t, listedMax: 2 });
  const cat = catOf('unspsc:777'), asks = ['k/' + '0'.repeat(32), 'k/' + '1'.repeat(32), 'k/' + 'f'.repeat(32)];
  asks.forEach((ask, i) => { mdb.raw.prepare('INSERT INTO listings (cat_hash, kind, account, ask_topic, hours, since, exp) VALUES (?, ?, ?, ?, NULL, ?, ?)').run(cat, 'offer', `acct ${i}`, ask, t, t + DAY); m.lane.subscribe({ id: i }, { account: `acct ${i}` }, ask); });
  const seen = new Set();
  let most = 0;
  for (let i = 0; i < 30; i++) {
    let body;
    await m.http({ method: 'GET' }, new URL(`http://relay/listings/${cat}`), { send: (status, v) => { body = v; }, prefix: `203.0.113.${i}` });
    most = Math.max(most, body.listings.length);
    for (const l of body.listings) seen.add(l.ask);
  }
  ok(most === 2 && seen.size === 3 && seen.has(asks[2]), `GET answers at most its cap (2 here), drawn at random: over 30 GETs every row of the three was answered, the last-sorting one too (${seen.size})`);
  mdb.close();
}

console.log(failed ? `${failed} FAILED of ${n}` : `ALL PASS (${n})`);
process.exit(failed ? 1 : 0);
