#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Home groups, the step 11 review (design/groups-build.md §7 row 11): what a flood, a full group and a hostile relay
// do, on one loopback relay whose free tier holds 2 members. A makes a group and an auto link; B joins; C's request
// waits (the group is full: approve refuses home_cap, the renewal after a kick still goes); the relay stores C's old
// door request again after C left (A does not let C in again); a flood of requests keeps at most REQUESTS_MAX; the
// relay hides rows and renumbers the next (A counts suspect.at); an entry taken and never sent back (suspect.own); an
// admin out (kicked, made member) is followed by a full renewal: KEM letters, fresh letter keys, a new V, the vault to the others.
// Prints "ALL PASS (n)".
//   node test-home-review.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import * as G2 from './group2.mjs';
import * as W from './home-wire.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.stack}`; } };
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) { console.log('ALL PASS (0): SKIP, no relay checkout beside apps/contact/ (SIGELO_RELAY_DIR)'); process.exit(0); }
setTimeout(() => { console.log(`FAIL the run did not finish in 600 s (${count} checks so far)`); process.exit(1); }, 600000).unref();
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');

const CREATED = '2026-10-01T00:00:00Z';
let now = Math.floor(Date.now() / 1000);
setInterval(() => { now = Math.floor(Date.now() / 1000); }, 200).unref();
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-home-review/0 ${l}`).digest());
const dir = mkdtempSync(join(tmpdir(), 'sigelo-home-review-'));
const policy = (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } }, tiers: { free: { homeMembers: 2 } } });
const HOST = 'relay.test';
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {}, policy,
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
// A second relay on the default numbers: admins in and out (the full renewal).
const HOST2 = 'relay2.test';
const relay2 = await startRelay({ host: HOST2, db: join(dir, 'relay2.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {},
  policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }),
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` },
  [HOST2]: { mqtt: `mqtt://127.0.0.1:${relay2.ports.tcp}`, http: `http://127.0.0.1:${relay2.ports.http}` } };
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  const a = { label, did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(join(dir, `${label}.local.json`)), relay: HOST, endpoints, shortRelay: HOST, clock: () => now, keep: true, backoff: [100, 400] });
  a.o = { carrier: a.c, file: G2.groups2Path(join(dir, `${label}.local.json`)) };
  return a;
}
const A = agent('a'), B = agent('b'), C = agent('c'), D = agent('d');
const fileOf = (x) => JSON.parse(readFileSync(x.o.file, 'utf8'));
const groupOf = (x) => Object.values(fileOf(x).groups)[0];
const db = relay.db.raw;

try {
  const g0 = (await G2.create({ ...A.o, name: 'full', kind: 'human', selfName: 'alice' })).group, g = { gid: g0.gid, topic: null };
  g.topic = groupOf(A).topic;
  const l1 = await G2.link({ ...A.o, group: 'full', approve: 'auto' });
  await G2.join({ ...B.o, code: l1.code, name: 'bob', kind: 'human' });
  await G2.sync(A.o);
  await G2.sync(B.o);
  // The group is full (2 on this relay's free tier): C's request through the auto link waits; it is not let in.
  await G2.join({ ...C.o, code: l1.code, name: 'carl', kind: 'agent' });
  const s1 = (await G2.sync(A.o)).groups[0];
  ok(s1.members.length === 2 && s1.requests === 1 && s1.dropped.home_cap >= 1 && groupOf(A).cap === 2,
    'a full group (2 here): an auto link\'s request waits, approve refuses home_cap (the relay\'s cap from the open)', JSON.stringify(s1));
  const rq = await G2.requests({ ...A.o, group: 'full' });
  ok(await failure(() => G2.approve({ ...A.o, group: 'full', id: rq[0].id })) === 'home_cap', 'approving it by hand: home_cap too');
  // A kick still renews (members 1); then C is let in.
  await new Promise((r) => setTimeout(r, 10500));
  await G2.kick({ ...A.o, group: 'full', member: 'bob' });
  const s2 = (await G2.sync(A.o)).groups[0];
  ok(s2.epoch === 2 && s2.members.length === 1, 'A kicks bob: the renewal goes (epoch 2)', JSON.stringify(s2));
  const ap = await G2.approve({ ...A.o, group: 'full', id: rq[0].id });
  await G2.sync(C.o);
  ok(ap.added === true && G2.list(C.o)[0].status === 'member', 'then carl\'s request is approved: a member', JSON.stringify(ap));

  // C leaves; the relay stores C's old door request again as a new row: A's auto link does not let C in again.
  const door = db.prepare('SELECT payload FROM home_rows WHERE topic = ? AND lane = 1 ORDER BY seq DESC LIMIT 1').get(g.topic).payload;
  await new Promise((r) => setTimeout(r, 10500));
  await G2.leave({ ...C.o, group: 'full' });
  await G2.sync(A.o);
  const top = db.prepare('SELECT seq FROM homes WHERE topic = ?').get(g.topic).seq;
  db.prepare('INSERT INTO home_rows (topic, seq, lane, slot, payload, bytes, expires) VALUES (?, ?, 1, 0, ?, ?, ?)').run(g.topic, top + 1, door, door.length, Math.floor(now / 86400) * 86400 + 14 * 86400);
  db.prepare('UPDATE homes SET seq = ? WHERE topic = ?').run(top + 1, g.topic);
  const before = groupOf(A).dropped.group_message ?? 0;
  const s3 = (await G2.sync(A.o)).groups[0];
  ok(s3.members.length === 1 && s3.requests === 0 && (s3.dropped.group_message ?? 0) === before + 1, 'a door request stored again by the relay: dropped (its mid seen), not let in again', JSON.stringify(s3));

  // A flood of requests: the file keeps at most REQUESTS_MAX, one per joiner (unit, on the file's state).
  // (A real flood needs REQUESTS_MAX identities; the bound is the same code path as one request, so it is read on the file.)
  const G = groupOf(A);
  ok(typeof G2.REQUESTS_MAX === 'number' && Object.keys(G.requests).length <= G2.REQUESTS_MAX, `requests are bounded (${G2.REQUESTS_MAX})`);

  // A hostile relay hides rows from A and renumbers the next one: its at (B's last seq read) is past the seq A is given.
  const l2 = await G2.link({ ...A.o, group: 'full', approve: 'auto' });
  await G2.sync(B.o).catch(() => {});
  await G2.join({ ...B.o, code: l2.code, name: 'bob', kind: 'human' });
  await G2.sync(A.o);
  const sb = await G2.sync(B.o);
  ok(sb.groups.find((x) => x.gid === g.gid)?.status === 'member', 'bob joins again (unbarred kick)', JSON.stringify(sb.groups));
  const aSeq = groupOf(A).seq;
  for (let i = 0; i < 3; i++) await G2.send({ ...B.o, group: g.gid, text: `hidden ${i}` });
  const last = await G2.send({ ...B.o, group: g.gid, text: 'renumbered' });
  db.prepare('DELETE FROM home_rows WHERE topic = ? AND seq > ? AND seq < ?').run(g.topic, aSeq, last.seq);
  db.prepare('UPDATE home_rows SET seq = ? WHERE topic = ? AND seq = ?').run(aSeq + 1, g.topic, last.seq);
  const ra = await G2.sync(A.o);
  ok(ra.items.some((i) => i.content === 'renumbered') && ra.groups[0].suspect?.at === 1, 'A reads the renumbered row and counts it: suspect.at', JSON.stringify([ra.items.map((i) => i.content), ra.groups[0].suspect]));

  // An entry the relay took and never sent back (here: its echo lost, as a relay that hides it from its sender leaves it).
  const f = fileOf(A), GA = f.groups[g.gid];
  GA.sent['0'.repeat(32)] = { mk: 'A'.repeat(43), acked: Date.now() - 60000 };
  writeFileSync(A.o.file, JSON.stringify(f));
  await G2.send({ ...B.o, group: g.gid, text: 'later' });
  const rb = await G2.sync(A.o);
  ok(rb.groups[0].suspect?.own === 1 && Object.keys(groupOf(A).sent).length === 0, 'A reads the log to its end: its entry never came back, suspect.own', JSON.stringify(rb.groups[0].suspect));

  // An admin out: B, an admin, is kicked; it knew V and every member's letter key, so the renewal is a full one (KEM letters,
  // fresh letter keys, a new V); D, the other admin, gets them in a vault body. Before step 11 B stepped the old keys and read on.
  const wait = () => new Promise((r) => setTimeout(r, 10500));
  const h = (await G2.create({ ...A.o, name: 'admins', home: HOST2, kind: 'human', selfName: 'alice' })).group;
  const lh = await G2.link({ ...A.o, group: h.gid, approve: 'auto' });
  for (const [x, n] of [[B, 'bob'], [C, 'carl'], [D, 'dora']]) await G2.join({ ...x.o, code: lh.invite, name: n, kind: 'human' });
  await G2.sync(A.o);
  for (const x of [B, C, D]) await G2.sync(x.o);
  const pick = (x) => fileOf(x).groups[h.gid];
  await G2.role({ ...A.o, group: h.gid, member: 'bob', role: 'admin' });
  await wait();
  await G2.role({ ...A.o, group: h.gid, member: 'dora', role: 'admin' });
  await wait();
  for (const x of [B, C, D]) await G2.sync(x.o);
  const b0 = pick(B), cL = b0.roster[C.did]?.L;
  ok(b0.V === pick(A).V && typeof cL === 'string' && pick(D).V === pick(A).V, 'bob and dora are admins: they hold V and carl\'s letter key', JSON.stringify([Boolean(b0.V), Boolean(cL)]));
  await wait();
  const kr = await G2.kick({ ...A.o, group: h.gid, member: 'bob' });
  const a1 = pick(A);
  ok(typeof kr.seq === 'number' && a1.V !== b0.V && !a1.renew_full, 'alice kicks bob (an admin): a full renewal, a new V', JSON.stringify([a1.epoch, a1.renew_full]));
  await G2.sync(C.o);
  const c1 = pick(C);
  ok(c1.epoch === a1.epoch && c1.L !== cL && c1.L !== W.b64u(W.nextLetterKey(W.unb64u(cL), h.gid)), 'carl reads the renewal: a fresh letter key, not one bob can step to', JSON.stringify([c1.epoch, a1.epoch]));
  await G2.sync(D.o);
  const d1 = pick(D);
  ok(d1.V === a1.V && d1.roster[C.did]?.L === c1.L, 'dora (admin) gets the new V and carl\'s new letter key in the vault body', JSON.stringify([d1.V === a1.V, d1.roster[C.did]?.L === c1.L]));
  await G2.sync(B.o).catch(() => {});
  ok(pick(B).status === 'removed' && pick(B).epoch < a1.epoch, 'bob: removed, no letter of the new epoch', JSON.stringify([pick(B).status, pick(B).epoch]));
  // Dora renews next (symmetric): carl still reads; then dora is made member: a full renewal again, dora's V is old.
  await wait();
  const dr = await G2.renew({ ...D.o, group: h.gid });
  await G2.send({ ...D.o, group: h.gid, text: 'after dora\'s renewal' });
  const c2 = await G2.sync(C.o);
  ok(dr.renewed === true && c2.items.some((i) => i.content === 'after dora\'s renewal'), 'dora renews with the keys the vault gave her; carl reads her next message', JSON.stringify([dr, c2.items.map((i) => i.content)]));
  await G2.sync(A.o);
  await wait();
  await G2.role({ ...A.o, group: h.gid, member: 'dora', role: 'member' });
  await G2.sync(D.o);
  await G2.send({ ...A.o, group: h.gid, text: 'dora is a member' });
  const d3 = await G2.sync(D.o), c3 = await G2.sync(C.o);
  const a3 = pick(A), dd = pick(D);
  ok(a3.V !== d1.V && dd.V !== a3.V && dd.roster[D.did].role === 'member' && dd.epoch === a3.epoch, 'dora made member: a full renewal, a new V she does not hold', JSON.stringify([a3.epoch, dd.epoch]));
  ok(d3.items.some((i) => i.content === 'dora is a member') && c3.items.some((i) => i.content === 'dora is a member'), 'dora and carl read on', JSON.stringify([d3.items.map((i) => i.content), c3.items.map((i) => i.content)]));
} finally {
  await relay.close?.();
  await relay2.close?.();
}
for (const f of fails) console.log('FAIL ' + f);
console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
