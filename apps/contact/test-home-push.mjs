#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Home groups wake phones (design/groups-build.md step 5): two loopback relays with push on and a fake
// distributor (relay/push.mjs's send). A (own relay R1) owns a group homed at R1; B and K (own relay R2)
// join. The started carriers of B and K name their home relays (setHomes, group2.mjs homes): they log in at
// R1 too, register push there, and a row coming live says `home`, on which the driver syncs, as the app
// does. Stopped, B and K are woken by R1 when A writes, a relay neither sits at otherwise; A kicks K (the
// renewal, the forget): the next row wakes B, never K. Prints "ALL PASS (n)".
//   node test-home-push.mjs
import { createECDH, createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import * as G2 from './group2.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) { console.log('ALL PASS (0): SKIP, no relay checkout beside apps/contact/ (SIGELO_RELAY_DIR)'); process.exit(0); }
setTimeout(() => { console.log(`FAIL the run did not finish in 300 s (${count} checks so far)`); process.exit(1); }, 300000).unref();
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { GAP_MS, REWAKE_MS } = await import(pathToFileURL(join(RELAY_DIR, 'push.mjs')).href);
const { platform: nodePlatform } = await import('./platform-node.mjs');
const { Carrier, pathsFor } = await import('./carrier.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(20); } return cond(); };

const CREATED = '2026-10-01T00:00:00Z';
let now = Math.floor(Date.now() / 1000), pms = 1e9;
setInterval(() => { now = Math.floor(Date.now() / 1000); }, 200).unref();
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-home-push-test/0 ${l}`).digest());
const dir = mkdtempSync(join(tmpdir(), 'sigelo-home-push-'));
// A home row a connected session never acknowledges wakes it this long after (relay/push.mjs unackedMs; 20 s by default).
const UNACKED = 1500;
const policy = (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } });
// Every wake POST, by relay and endpoint path (push.mjs's send: no network).
const posts = [];
const R = {};
for (const host of ['relay.test', 'relay2.test']) {
  R[host] = await startRelay({ host, db: join(dir, `${host}.db`), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {}, policy,
    push: { now: () => pms, unackedMs: UNACKED, send: async (url) => { posts.push({ relay: host, to: new URL(url).pathname.slice(1) }); return 201; } },
    park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
}
const endpoints = Object.fromEntries(Object.entries(R).map(([h, r]) => [h, { mqtt: `mqtt://127.0.0.1:${r.ports.tcp}`, http: `http://127.0.0.1:${r.ports.http}` }]));
const ua = createECDH('prime256v1');
ua.generateKeys();
const pushOf = (name) => ({ endpoint: `https://push.example/${name}`, p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.from(seed(`${name} auth`).subarray(0, 16)).toString('base64url') });

// The app's side of `home` (apps/contact/page.mjs homeRound): one sync at a time, once more when another came meanwhile.
function agent(label, relay) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  const a = { label, did: k.did, account: createHash('sha256').update(k.did).digest('hex'), events: [], synced: 0, items: [] };
  let busy = null, again = false;
  const onEvent = (e) => {
    a.events.push(e);
    if (e.type !== 'home') return;
    if (busy) { again = true; return; }
    busy = (async () => {
      do { again = false; try { const r = await G2.sync({ ...a.o, take: true }); a.items.push(...r.items); a.synced++; } catch (err) { a.error = err; } } while (again);
      busy = null;
    })();
  };
  // The MQTT clients this carrier dials (a frozen page is one whose socket is read no more: freeze).
  a.clients = [];
  const platform = { ...nodePlatform, mqtt: (url, o) => { const c = nodePlatform.mqtt(url, o); a.clients.push({ url, c }); return c; } };
  a.freeze = (on) => { for (const { url, c } of a.clients) if (url.endsWith(`:${R['relay.test'].ports.tcp}`) && c.connected) { if (on) c.stream.pause(); else c.stream.resume(); } };
  a.c = new Carrier({ platform, identity: () => ({ secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }), ...pathsFor(join(dir, `${label}.local.json`)),
    relay, endpoints, shortRelay: 'relay.test', clock: () => now, keep: true, backoff: [100, 400], onEvent });
  a.o = { carrier: a.c, file: G2.groups2Path(join(dir, `${label}.local.json`)) };
  a.idle = async () => { for (let i = 0; i < 400 && busy; i++) await sleep(25); };
  return a;
}
const A = agent('a', 'relay.test'), B = agent('b', 'relay2.test'), K = agent('k', 'relay2.test');
const texts = (a) => a.items.map((i) => i.content);
const woken = (who) => posts.filter((p) => p.relay === 'relay.test' && p.to === who).length;
const phone = (a) => { a.c.setPush(pushOf(a.label)); a.c.setHomes(() => G2.homes(a.o)); };
const r1 = R['relay.test'];

try {
  // The group, and two joiners whose own relay is R2.
  await G2.create({ ...A.o, name: 'crew', kind: 'human', selfName: 'alice' });
  const l = await G2.link({ ...A.o, group: 'crew', approve: 'auto' });
  await G2.join({ ...B.o, code: l.code, name: 'bob', kind: 'human' });
  await G2.join({ ...K.o, code: l.code, name: 'kim', kind: 'human' });
  await G2.sync(A.o);
  await G2.sync(B.o); await G2.sync(K.o);
  ok(G2.list(B.o)[0]?.status === 'member' && G2.list(K.o)[0]?.status === 'member' && G2.list(A.o)[0].members.length === 3, 'A (R1) owns crew homed at R1; B and K (own relay R2) joined by link');
  ok(JSON.stringify(G2.homes(B.o)) === '["relay.test"]' && G2.homes({ ...B.o, file: join(dir, 'none.groups2.json') }).length === 0, 'group2 homes(): the home relays of the live groups (none without a file)');

  // The phone: a started carrier with push and its homes. It logs in at R2 (its own) and R1 (the home), registers at both.
  phone(B); phone(K);
  await B.c.start(); await K.c.start();
  ok(await until(() => r1.push.has(B.account) && r1.push.has(K.account)), 'started with push and homes: B and K register their endpoint at R1, the home relay');
  ok(B.events.some((e) => e.type === 'push' && e.home === true && e.relay === 'relay.test' && e.state === 'registered') && B.c.pushStatus().relay === 'relay2.test',
    'the event says push registered at the home (home: true); pushStatus() stays the own relay\'s (R2: no contact there, not in use)', JSON.stringify(B.c.pushStatus()));
  ok(await until(() => B.synced > 0 && K.synced > 0) && B.events.some((e) => e.type === 'home' && e.relay === 'relay.test' && e.topic === undefined), 'connected at the home: the carrier says home {relay}; the app syncs (the groups opened on that session)');
  await B.idle(); await K.idle();

  // Connected: a row comes live, says home {relay, topic}, the app syncs; no wake.
  posts.length = 0;
  await G2.send({ ...A.o, group: 'crew', text: 'while you are here' });
  ok(await until(() => texts(B).includes('while you are here') && texts(K).includes('while you are here')), 'A writes while B and K are connected: the row comes live, the app syncs, both read it', JSON.stringify([texts(B), B.error?.message]));
  ok(B.events.some((e) => e.type === 'home' && e.relay === 'relay.test' && /^g\/[0-9a-f]{32}$/.test(e.topic ?? '')), 'the live row: home {relay, topic} (no home() open)');
  await sleep(300);
  ok(posts.length === 0, 'connected, the group open: no wake');

  // Frozen (the Android page in the background, its WebView no longer run, its socket still up at the relay): the relay
  // took it for here and sent the row into it, QoS 0, and woke nobody; nothing told the member until the app was opened.
  // Now the open asked for acknowledgements (GET /challenge home_seen): no `seen` for the row in UNACKED ms wakes it,
  // once (push.mjs's dedupe); K, connected and reading, acknowledges and is not woken.
  await B.idle(); await K.idle();
  posts.length = 0; pms += GAP_MS * 2;
  B.freeze(true);
  await G2.send({ ...A.o, group: 'crew', text: 'while frozen' });
  ok(await until(() => woken('b') === 1, UNACKED + 6000), `B's page frozen with its session up: the row it never acknowledged wakes its phone (${JSON.stringify(posts)})`);
  await G2.send({ ...A.o, group: 'crew', text: 'frozen, second' });
  await sleep(UNACKED + 800);
  ok(woken('b') === 1 && woken('k') === 0, `a second row: no second wake for B (one until it logs in again); K reads them live and is never woken (${JSON.stringify(posts)})`);
  const s2 = B.synced;
  B.freeze(false);
  ok(await until(() => B.synced > s2 && texts(B).includes('while frozen') && texts(B).includes('frozen, second')), 'thawed: the rows held in the socket come, the app syncs and reads both', JSON.stringify(texts(B)));
  await B.idle(); await K.idle();
  posts.length = 0; pms += REWAKE_MS + GAP_MS;

  // Stopped (the phone asleep, its connection gone): A writes; R1 wakes both, a relay neither sits at otherwise.
  await B.idle(); await K.idle();
  await B.c.stop(); await K.c.stop();
  await sleep(100);
  await G2.send({ ...A.o, group: 'crew', text: 'wake up' });
  ok(await until(() => woken('b') === 1 && woken('k') === 1), `B and K stopped, A writes: R1 POSTs a wake to each phone's endpoint (${JSON.stringify(posts)})`);
  ok(posts.every((p) => p.relay === 'relay.test') && !posts.some((p) => p.to === 'a'), 'the wakes come from the home relay R1, none for the writer');

  // The phone wakes: logs in (R1 resets its one wake), reads, sleeps again.
  for (const x of [B, K]) { const s1 = x.synced; await x.c.start(); await until(() => x.synced > s1 && texts(x).includes('wake up')); await x.idle(); await x.c.stop(); }
  ok(texts(B).includes('wake up') && texts(K).includes('wake up'), 'woken, B and K log in at R1 and read the row');
  pms += GAP_MS * 2;

  // A kicks K: the renewal, then the forget. The next row wakes B, never K.
  await G2.kick({ ...A.o, group: 'crew', member: 'kim' });
  const st = G2.list(A.o)[0];
  const topic = Object.values(JSON.parse(readFileSync(A.o.file, 'utf8')).groups)[0].topic;
  ok(st.members.length === 2 && st.epoch === 2 && !r1.home.wakeList(topic).includes(K.account) && r1.home.wakeList(topic).includes(B.account),
    'A kicks K: epoch 2, two members, the account of K off the wake list of R1 (forget)', JSON.stringify(st));
  // The kick's rows woke B and K (K was still on the list): both log in at R1 again, so the next row may wake them.
  const s0 = B.synced;
  await B.c.start(); await until(() => B.synced > s0); await B.idle(); await B.c.stop();
  await K.c.home('relay.test', async () => {});
  await sleep(100);
  pms += GAP_MS * 2;
  posts.length = 0;
  await G2.send({ ...A.o, group: 'crew', text: 'after the kick' });
  ok(await until(() => woken('b') === 1), 'after the kick A writes: B is woken', JSON.stringify(posts));
  await sleep(500);
  ok(woken('k') === 0, 'the kicked K is not woken', JSON.stringify(posts));

  // Push off: null removes the registration at the home too.
  B.c.setPush(null);
  await B.c.start();
  ok(await until(() => !r1.push.has(B.account)), 'setPush(null): removed at the home relay at the next login');
  await B.idle(); await B.c.stop();
} finally {
  for (const x of [B, K]) { try { await x.c.stop(); } catch {} }
  for (const r of Object.values(R)) await r.close?.();
}
for (const f of fails) console.log('FAIL ' + f);
console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
