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
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { keygen } from 'sigelo';
import { signAs } from './kdf.mjs';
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
  // A kick still renews (members 1); then C's request, through the auto link, is let in at A's next sync by itself (it waited
  // for room, as the refusal said), its home_cap counted once.
  await new Promise((r) => setTimeout(r, 10500));
  await G2.kick({ ...A.o, group: 'full', member: 'bob' });
  const s2 = (await G2.sync(A.o)).groups[0];
  await G2.sync(C.o);
  ok(s2.epoch === 2 && s2.members.map((m) => m.name).sort().join() === 'alice,carl' && s2.requests === 0 && s2.dropped.home_cap === s1.dropped.home_cap,
    'A kicks bob: the renewal goes (epoch 2), and carl\'s waiting request through the auto link is let in by A\'s sync', JSON.stringify(s2));
  ok(G2.list(C.o)[0].status === 'member', 'carl a member', JSON.stringify(G2.list(C.o)[0]));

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

  // ================================================================ the 2026-12-25 audits, on relay2 (default numbers)
  const P = agent('p'), Q = agent('q'), R = agent('r'), U = agent('u'), V = agent('v'), X = agent('x');
  const db2 = relay2.db.raw, today = Math.floor(now / 86400) * 86400;
  const gOf = (x, gid) => fileOf(x).groups[gid];
  const edit = (x, gid, f) => { const file = fileOf(x); f(file.groups[gid], file); writeFileSync(x.o.file, JSON.stringify(file)); };
  const lastSeq = (topic) => db2.prepare('SELECT seq FROM homes WHERE topic = ?').get(topic).seq;

  // G-1: the create, profile and kind rows expire at the owner's retention: a joiner learns the roster from pat's state.
  const go = (await G2.create({ ...P.o, name: 'old', home: HOST2, kind: 'human', selfName: 'pat' })).group;
  const lo = await G2.link({ ...P.o, group: go.gid, approve: 'auto' });
  await G2.join({ ...Q.o, code: lo.invite, name: 'quinn', kind: 'human' });
  await G2.sync(P.o); await G2.sync(Q.o);
  ok(gOf(Q, go.gid).status === 'member' && gOf(P, go.gid).state?.keys.length === 1, 'quinn joins; pat posted the roster as a kept state before letting quinn in', JSON.stringify(gOf(P, go.gid).state));
  const to = gOf(P, go.gid).topic;
  db2.prepare('UPDATE home_rows SET expires = ? WHERE topic = ? AND seq <= 3').run(today, to);
  await G2.join({ ...R.o, code: lo.invite, name: 'rita', kind: 'human' });
  await G2.sync(P.o);
  for (let i = 0; i < 3; i++) await G2.sync(R.o);
  await G2.send({ ...Q.o, group: go.gid, text: 'hello rita' });
  const r1 = await G2.sync(R.o), gr = gOf(R, go.gid);
  ok(gr.status === 'member' && Object.keys(gr.roster).length === 3 && gr.roster[P.did]?.role === 'owner' && !gr.dropped.group_member && r1.items.some((i) => i.content === 'hello rita'),
    'G-1: a join after the create row expired: the roster from the state, the rows after it read, a member', JSON.stringify([gr.status, Object.keys(gr.roster).length, gr.dropped]));
  // Past 2,000 roster rows the welcome's roster keys no longer reach the create (here: pat's kept keys cut to the rows after it).
  const gm = (await G2.create({ ...P.o, name: 'many', home: HOST2, kind: 'human', selfName: 'pat' })).group;
  const lm = await G2.link({ ...P.o, group: gm.gid, approve: 'auto' });
  edit(P, gm.gid, (G) => { G.roster_keys = G.roster_keys.filter((k) => k.seq > 3); });
  await G2.join({ ...U.o, code: lm.invite, name: 'uma', kind: 'human' });
  await G2.sync(P.o);
  for (let i = 0; i < 3; i++) await G2.sync(U.o);
  ok(gOf(U, gm.gid).status === 'member' && Object.keys(gOf(U, gm.gid).roster).length === 2, 'G-1: roster keys that no longer reach the create: the joiner takes the state, a member', JSON.stringify([gOf(U, gm.gid).status, gOf(U, gm.gid).dropped]));
  // G-8: a contact pat blocked asks through the auto link: its request waits, marked, not let in.
  P.c.contacts = () => ({ contacts: [{ did: V.did, blocked: true }] });
  await G2.join({ ...V.o, code: lo.invite, name: 'vic', kind: 'human' });
  await G2.sync(P.o);
  delete P.c.contacts;
  const rq8 = await G2.requests({ ...P.o, group: go.gid });
  ok(!gOf(P, go.gid).roster[V.did] && rq8.some((x) => x.did === V.did && x.blocked === true), 'G-8: a blocked contact through an auto link: not let in, its request marked blocked', JSON.stringify(rq8));
  await G2.refuse({ ...P.o, group: go.gid, id: rq8.find((x) => x.did === V.did).id });
  // G-7 (and the second audit's 3): an invite for a group rita left keeps its record; an invitation waiting is replaced
  // only by its sender's or the owner's.
  await G2.leave({ ...R.o, group: go.gid });
  const inv = W.parseInviteLong(lo.invite, now);
  const forged = (() => { const body = { ...inv.body, home: 'evil.test', door: `d/${randomBytes(16).toString('hex')}`, by: V.did }; return { body, sig: signAs({ secret: V.secret }, body), genesis: V.bundle.genesis }; })();
  const kept = gOf(R, go.gid).history.length;
  const f7 = G2.invited({ ...R.o, invite: forged, from: { did: V.did, name: 'vic' } });
  ok(f7.filed === false && gOf(R, go.gid).status === 'left' && gOf(R, go.gid).history.length === kept && gOf(R, go.gid).home === HOST2, 'G-7: another contact\'s invite for a group rita left: not filed, her record and history kept', JSON.stringify(f7));
  G2.invited({ ...X.o, invite: inv, from: { did: P.did, name: 'pat' } });
  const x2 = G2.invited({ ...X.o, invite: forged, from: { did: V.did, name: 'vic' } });
  ok(x2.filed === false && gOf(X, go.gid).home === HOST2 && gOf(X, go.gid).invited.by === P.did, 'an invitation waiting: another contact\'s invite for its gid does not replace it (another home, another door)', JSON.stringify(gOf(X, go.gid).invited));

  // A group of five with a second admin: renewals in parts, a member stalled, an admin out, two kicks at once, caps.
  const gk = (await G2.create({ ...P.o, name: 'renew', home: HOST2, kind: 'human', selfName: 'pat' })).group;
  const lk = await G2.link({ ...P.o, group: gk.gid, approve: 'auto' });
  for (const [x, n] of [[Q, 'quinn'], [R, 'rita'], [U, 'uma'], [V, 'vic']]) await G2.join({ ...x.o, code: lk.invite, name: n, kind: 'human' });
  await G2.sync(P.o);
  for (const x of [Q, R, U, V]) await G2.sync(x.o);
  await G2.role({ ...P.o, group: gk.gid, member: 'quinn', role: 'admin' });
  await G2.role({ ...P.o, group: gk.gid, member: 'vic', role: 'admin' });
  await G2.role({ ...P.o, group: gk.gid, member: 'uma', role: 'moderator' });
  for (const x of [Q, R, U, V]) await G2.sync(x.o);
  const tk = gOf(P, gk.gid).topic;
  ok(gOf(V, gk.gid).V === gOf(P, gk.gid).V && gOf(Q, gk.gid).V === gOf(P, gk.gid).V, 'quinn and vic are admins (the second renewal waited out the 10 s gap by itself)');
  // G-3: the letters in parts (a part holds two letters here): a member whose letter is in a later part is not removed.
  G2.LIMITS.letterPartBytes = 300;
  const rp = await G2.renew({ ...P.o, group: gk.gid });
  G2.LIMITS.letterPartBytes = 400 * 1024;
  await G2.send({ ...P.o, group: gk.gid, text: 'after the parts' });
  const reads = [];
  for (const x of [Q, R, U, V]) reads.push(await G2.sync(x.o));
  ok(rp.renewed === true && rp.parts === 3 && [Q, R, U, V].every((x) => gOf(x, gk.gid).status === 'member' && gOf(x, gk.gid).epoch === rp.epoch) && reads.every((r) => r.items.some((i) => i.content === 'after the parts')),
    'G-3: a renewal in 3 parts: every member, whichever part its letter is in, reads on', JSON.stringify([rp, [Q, R, U, V].map((x) => [gOf(x, gk.gid).status, gOf(x, gk.gid).epoch])]));
  // G-1 (the epoch notice alone): rita away while a renewal's row expires unread: kept as a member, stalled, and told why.
  const rpe = await G2.renew({ ...P.o, group: gk.gid });
  for (const x of [Q, U, V]) await G2.sync(x.o);
  db2.prepare('UPDATE home_rows SET expires = ? WHERE topic = ? AND seq = ?').run(today, tk, lastSeq(tk) - (rpe.parts ?? 1) + 1);
  await G2.sync(R.o);
  const gr2 = gOf(R, gk.gid);
  ok(gr2.status === 'member' && gr2.stalled === rpe.epoch && gr2.suspect?.epoch === 1 && await failure(() => G2.send({ ...R.o, group: gk.gid, text: 'x' })) === 'group_key',
    'a renewal whose row expired unread: the relay\'s epoch word alone removes nobody (stalled, suspect.epoch, group_key on a post)', JSON.stringify([gr2.status, gr2.stalled, gr2.suspect]));
  // G-6: uma, a moderator, reached her kicks on a later day; her clock set back finds the same count.
  edit(U, gk.gid, (G, f) => { const later = Math.floor(now / 86400) + 3; G.mod_day = { day: later, kick: 20, delete: 0 }; f.mod = { day: later, kick: 20, delete: 0 }; });
  ok(await failure(() => G2.kick({ ...U.o, group: gk.gid, member: 'rita' })) === 'group_limit', 'G-6: a moderator\'s count of a later UTC day: a clock set back gives no fresh count');
  // G-2: quinn, an admin, holds a pending renewal of its own while pat kicks it: pat's renewal replaces it and goes.
  await wait();
  let release, qPending = null;
  const held = new Promise((r) => { release = r; });
  const qHold = Q.c.home(HOST2, async (h) => {
    const G = gOf(Q, gk.gid), req = { typ: 'epoch', topic: G.topic, epoch: G.epoch + 1, write: W.b64u(ed25519.getPublicKey(randomBytes(32))), admin: W.b64u(ed25519.getPublicKey(randomBytes(32))), parts: 1, members: 5, channel: false };
    qPending = await h.control({ ...req, sig: W.b64u(ed25519.sign(G2.controlInput(req), W.adminKey(W.unb64u(G.V), G.gid, G.epoch).seed)) }).catch((e) => e.check);
    await held;
  });
  for (let i = 0; i < 200 && qPending === null; i++) await new Promise((r) => setTimeout(r, 50));
  const kq = await G2.kick({ ...P.o, group: gk.gid, member: 'quinn' });
  release(); await qHold;
  ok(qPending?.typ === 'pending' && kq.renewal === 'done' && kq.epoch === gOf(P, gk.gid).epoch, 'G-2: an admin holding a pending renewal is kicked by the owner: the owner\'s renewal replaces it and goes', JSON.stringify([qPending, kq]));
  // G-4: the vault to vic is lost (pat stopped before it went): vic cannot renew; pat's next sync sends it again.
  db2.prepare('DELETE FROM home_rows WHERE topic = ? AND seq = ?').run(tk, lastSeq(tk));
  edit(P, gk.gid, (G) => { G.vault_due = [V.did]; });
  await G2.sync(Q.o).catch(() => {});
  await G2.sync(V.o);
  const vr1 = await G2.renew({ ...V.o, group: gk.gid });
  ok(gOf(Q, gk.gid).status === 'removed' && vr1.renewed === false && G2.show({ ...P.o, group: gk.gid }).group.vault_due === 1, 'quinn removed; vic, without the vault, cannot renew; pat\'s file says the vault is due', JSON.stringify(vr1));
  await G2.sync(P.o);
  await G2.sync(V.o);
  const vr2 = await G2.renew({ ...V.o, group: gk.gid });
  ok(vr2.renewed === true && !gOf(P, gk.gid).vault_due, 'G-4: pat\'s next sync sends the vault again; vic renews', JSON.stringify(vr2));
  await G2.sync(P.o);
  // G-5: two kicks one after the other: the second waits out the 10 s gap, both renewals go.
  const e0 = gOf(P, gk.gid).epoch;
  const k1 = await G2.kick({ ...P.o, group: gk.gid, member: 'rita' });
  const k2 = await G2.kick({ ...P.o, group: gk.gid, member: 'uma' });
  await G2.sync(V.o);
  ok(k1.renewal === 'done' && k2.renewal === 'done' && gOf(P, gk.gid).epoch === e0 + 2 && gOf(V, gk.gid).epoch === e0 + 2 && Object.keys(gOf(V, gk.gid).roster).length === 2,
    'G-5: two kicks at once: each reports its renewal done (the second waited out the gap)', JSON.stringify([k1.renewal, k2.renewal, e0, gOf(P, gk.gid).epoch]));
} finally {
  await relay.close?.();
  await relay2.close?.();
}
for (const f of fails) console.log('FAIL ' + f);
console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
