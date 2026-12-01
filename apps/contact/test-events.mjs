#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The event history of a home group (group2.mjs events, eventsOf; design/groups-build.md "Built: event history"), on a
// loopback relay: A (owner) makes links; B joins at once, C after A's approval, D refused; A sets the about and renames;
// C made moderator; B edits twice; C deletes B's message, B its own; A pins and unpins; A kicks B (a renewal); E joins and
// is banned, then unbanned; A unlinks; C leaves; D joins, made admin, takes the group over and ends it. Then: every kind
// derived, newest first; the owner and admins see all, a moderator kicks, bans, deletes and pins, a member group_role;
// since and limit; no deleted text kept; the pure part over a made-up file (moved, kind, name, a kept text, older acts).
// Prints "ALL PASS (n)".
//   node test-events.mjs
import { createHash } from 'node:crypto';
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
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.stack}`; } };

// ---- the pure part: eventsOf over a made-up group record
const M = { owner: 'did:sigelo:zOwner', admin: 'did:sigelo:zAdmin', mod: 'did:sigelo:zMod', mem: 'did:sigelo:zMem', gone: 'did:sigelo:zGone' };
const made = () => ({ gid: 'f'.repeat(32), name: 'made', status: 'member',
  roster: { [M.owner]: { name: 'olga', role: 'owner', kind: 'human' }, [M.admin]: { name: 'adam', role: 'admin', kind: 'human' }, [M.mod]: { name: 'modbot', role: 'moderator', kind: 'agent' }, [M.mem]: { name: 'mia', role: 'member', kind: 'human' } },
  history: [{ mid: 'a1', from: M.mem, iat: 90, deleted: true, text: 'kept by an older file' }, { mid: 'a2', from: M.mem, iat: 95, deleted: true }],
  events: [
    { seq: 1, at: 100, by: M.owner, by_name: 'owner', kind: 'created', detail: { name: 'made' } },
    { seq: 4, at: 110, by: M.mem, by_name: 'mia', kind: 'kind', target: M.mem, target_name: 'mia', detail: { from: 'agent', to: 'human' } },
    { seq: 5, at: 111, by: M.mem, by_name: 'mi', kind: 'name', detail: { from: 'mi', to: 'mia' } },
    { seq: 7, at: 120, by: M.mod, by_name: 'modbot', kind: 'deleted', target: M.mem, target_name: 'mia', detail: { re: 'a1', own: false, sent: 90 } },
    { seq: 9, at: 130, by: M.owner, by_name: 'olga', kind: 'moved', detail: { home: 'relay2.test' } },
    { seq: 9, at: 129, by: M.owner, by_name: 'olga', kind: 'refused', target: M.gone, target_name: 'gus', detail: { ask: 'join', local: true } }],
  // Read before the event history was built: acts only (kick, a delete of another's, pin).
  acts: [{ typ: 'kick', seq: 3, by: M.admin, by_name: 'adam', iat: 105, member: M.gone, name: 'gus', bar: true }, { typ: 'delete', seq: 7, by: M.mod, by_name: 'modbot', iat: 120, re: 'a1', author: M.mem },
    { typ: 'delete', seq: 8, by: M.admin, by_name: 'adam', iat: 125, re: 'a2', author: M.mem }, { typ: 'pin', seq: 6, by: M.mod, by_name: 'modbot', iat: 115, re: 'a1', on: true }] });
{
  const o = G2.eventsOf(made(), M.owner), kinds = o.events.map((e) => e.kind);
  ok(o.full && o.role === 'owner' && JSON.stringify(kinds) === JSON.stringify(['moved', 'refused', 'deleted', 'deleted', 'pinned', 'name', 'kind', 'banned', 'created']),
    'pure: the owner sees every kind, newest first by seq then time; an older file\'s acts fill in (ban, delete, pin), one event a seq', JSON.stringify(kinds));
  ok(o.events.find((e) => e.seq === 7).detail.text === 'kept by an older file' && o.events.find((e) => e.seq === 8).detail.text === undefined && o.events.find((e) => e.seq === 1).by.name === 'olga',
    'pure: a deleted message\'s text only when the file still holds it; names as the roster says now', JSON.stringify(o.events));
  const a = G2.eventsOf(made(), M.admin);
  ok(a.full && a.events.length === 9, 'pure: an admin sees the same', JSON.stringify(a));
  const m = G2.eventsOf(made(), M.mod);
  ok(!m.full && JSON.stringify(m.events.map((e) => e.kind)) === JSON.stringify(['deleted', 'deleted', 'pinned', 'banned']) && m.events.every((e) => e.detail.text === undefined),
    'pure: a moderator sees kicks, bans, deletes, pins only, never a text', JSON.stringify(m.events));
  ok(await failure(() => G2.eventsOf(made(), M.mem)) === 'group_role' && await failure(() => G2.eventsOf(made(), M.gone)) === 'group_role'
    && await failure(() => G2.eventsOf({ ...made(), status: 'removed' }, M.owner)) === 'group_role', 'pure: a member, a stranger, and an owner removed: group_role');
  ok(G2.eventsOf({ ...made(), status: 'closed' }, M.owner).events.length === 9, 'pure: a group that ended stays readable to its owner');
  const l = G2.eventsOf(made(), M.owner, { limit: 2 }), s = G2.eventsOf(made(), M.owner, { since: 120 });
  ok(l.events.length === 2 && l.more === 7 && l.events[0].kind === 'moved' && JSON.stringify(s.events.map((e) => e.at)) === JSON.stringify([130, 129, 125, 120]) && s.more === 0,
    'pure: limit (more says what is left), since (at or after)', JSON.stringify([l, s.events]));
  ok(await failure(() => G2.eventsOf(made(), M.owner, { limit: 0 })) === 'group_events' && await failure(() => G2.eventsOf(made(), M.owner, { limit: 501 })) === 'group_events'
    && await failure(() => G2.eventsOf(made(), M.owner, { since: -1 })) === 'group_events', 'pure: limit 1 to 500, since unix seconds: group_events');
}

// ---- the live part
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  console.log(fails.length ? `${fails.length} FAILED` : `ALL PASS (${count}): the live part SKIPs, no relay checkout beside apps/contact/ (SIGELO_RELAY_DIR)`);
  process.exit(fails.length ? 1 : 0);
}
setTimeout(() => { console.log(`FAIL the run did not finish in 900 s (${count} checks so far)`); process.exit(1); }, 900000).unref();
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');
const CREATED = '2026-10-01T00:00:00Z';
let now = Math.floor(Date.now() / 1000);
setInterval(() => { now = Math.floor(Date.now() / 1000); }, 200).unref();
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-events-test/0 ${l}`).digest());
const dir = mkdtempSync(join(tmpdir(), 'sigelo-events-'));
const policy = (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } });
const R = await startRelay({ host: 'relay.test', db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {}, policy,
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
const endpoints = { 'relay.test': { mqtt: `mqtt://127.0.0.1:${R.ports.tcp}`, http: `http://127.0.0.1:${R.ports.http}` } };
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  const a = { label, did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(join(dir, `${label}.local.json`)), relay: 'relay.test', endpoints, shortRelay: 'relay.test', clock: () => now, keep: true, backoff: [100, 400] });
  a.o = { carrier: a.c, file: G2.groups2Path(join(dir, `${label}.local.json`)) };
  return a;
}
const A = agent('a'), B = agent('b'), C = agent('c'), D = agent('d'), E = agent('e');
const ev = (X, x = {}) => G2.events({ ...X.o, group: gid, ...x });
let gid;
try {
  gid = (await G2.create({ ...A.o, name: 'crew', kind: 'human', selfName: 'alice' })).group.gid;
  const l1 = await G2.link({ ...A.o, group: gid, approve: 'auto' });
  await G2.join({ ...B.o, code: l1.code, name: 'bot', kind: 'agent' });
  await G2.sync(A.o); await G2.sync(B.o);
  const l2 = await G2.link({ ...A.o, group: gid, approve: 'admin' });
  await G2.join({ ...C.o, code: l2.code, name: 'carl', kind: 'agent' });
  await G2.join({ ...D.o, code: l2.code, name: 'dan', kind: 'human' });
  await G2.sync(A.o);
  const rq = await G2.requests({ ...A.o, group: gid }), rc = rq.find((x) => x.name === 'carl'), rd = rq.find((x) => x.name === 'dan');
  await G2.approve({ ...A.o, group: gid, id: rc.id });
  await G2.refuse({ ...A.o, group: gid, id: rd.id });
  await G2.sync(C.o);
  await G2.set({ ...A.o, group: gid, key: 'about', value: 'the crew' });
  await G2.set({ ...A.o, group: gid, key: 'name', value: 'crew2' });
  await G2.role({ ...A.o, group: gid, member: 'carl', role: 'moderator' });
  ok(await failure(() => ev(B)) === 'group_role', 'B (a member) asks for the event history: group_role');
  const m1 = await G2.send({ ...B.o, group: gid, text: 'secret typo' });
  await G2.edit({ ...B.o, group: gid, re: m1.mid, text: 'secret typo 2' });
  await G2.edit({ ...B.o, group: gid, re: m1.mid, text: 'secret typo 3' });
  const m2 = await G2.send({ ...B.o, group: gid, text: 'my own oops' });
  await G2.remove({ ...B.o, group: gid, re: m2.mid });
  const m3 = await G2.send({ ...A.o, group: gid, text: 'pin me' });
  await G2.remove({ ...C.o, group: gid, re: m1.mid });
  await G2.pin({ ...A.o, group: gid, re: m3.mid });
  await G2.pin({ ...A.o, group: gid, re: m3.mid, on: false });
  await G2.kick({ ...A.o, group: gid, member: 'bot', reason: 'spam' });
  await G2.join({ ...E.o, code: l1.code, name: 'eve', kind: 'human' });
  await G2.sync(A.o); await G2.sync(E.o);
  await G2.kick({ ...A.o, group: gid, member: 'eve', bar: true });
  await G2.unbar({ ...A.o, group: gid, member: E.did });
  await G2.unlink({ ...A.o, group: gid, id: l2.id });
  await G2.sync(C.o);
  const mc = ev(C);
  ok(!mc.full && mc.role === 'moderator' && mc.events.length > 0 && mc.events.every((e) => G2.MOD_EVENTS.has(e.kind)) && ['deleted', 'pinned', 'unpinned', 'kicked', 'banned'].every((k) => mc.events.some((e) => e.kind === k)),
    'C (a moderator) sees kicks, bans, deletes and pins, nothing else', JSON.stringify(mc.events.map((e) => e.kind)));
  await G2.leave({ ...C.o, group: gid });
  G2.drop({ ...D.o, group: gid });   // refused: no body says so, D cancels and joins through the other link
  await G2.join({ ...D.o, code: l1.code, name: 'dan', kind: 'human' });
  await G2.sync(A.o); await G2.sync(D.o);
  await new Promise((r) => setTimeout(r, 10500));   // the relay: one switch per 10 s (the kick's renewal, then the role's)
  await G2.role({ ...A.o, group: gid, member: 'dan', role: 'admin' });
  await G2.sync(D.o);
  await G2.handover({ ...A.o, group: gid, member: 'dan' });
  await G2.sync(D.o);
  await G2.end({ ...D.o, group: gid });
  await G2.sync(A.o);

  const all = ev(A), kinds = new Set(all.events.map((e) => e.kind)), find = (k, f = () => true) => all.events.find((e) => e.kind === k && f(e));
  const want = ['created', 'link', 'joined', 'refused', 'settings', 'renamed', 'role', 'edited', 'deleted', 'pinned', 'unpinned', 'kicked', 'renewal', 'banned', 'unbanned', 'unlink', 'left', 'handover', 'ended'];
  ok(all.full && all.role === 'admin' && want.every((k) => kinds.has(k)), `A (an admin after the handover) sees every kind: ${want.join(', ')}`, JSON.stringify([...kinds]));
  ok(all.events.every((e, i, l) => i === 0 || l[i - 1].seq > e.seq || (l[i - 1].seq === e.seq && l[i - 1].at >= e.at)) && all.events[0].kind === 'ended' && all.events.at(-1).kind === 'created',
    'newest first: the end on top, the create last', JSON.stringify(all.events.map((e) => [e.seq, e.kind])));
  const jb = find('joined', (e) => e.target.did === B.did), jc = find('joined', (e) => e.target.did === C.did);
  ok(jb.detail.approve === 'auto' && jb.detail.link === l1.id && jc.detail.approve === 'admin' && jc.by.did === A.did && jb.target.name === 'bot',
    'joins: through which link, approved at once (auto) or by an admin, by whom', JSON.stringify([jb, jc]));
  const rf = find('refused');
  ok(rf.target.did === D.did && rf.target.name === 'dan' && rf.detail.local === true && rf.detail.link === l2.id && rf.by.did === A.did, 'a refusal: A\'s own, kept locally (no body says it)', JSON.stringify(rf));
  ok(find('settings').detail.changed.about === 'the crew' && find('renamed').detail.from === 'crew' && find('renamed').detail.to === 'crew2', 'settings: what changed; a rename from and to', JSON.stringify([find('settings'), find('renamed')]));
  const ro = find('role', (e) => e.target.did === C.did), rd2 = find('role', (e) => e.target.did === D.did);
  ok(ro.detail.from === 'member' && ro.detail.to === 'moderator' && rd2.detail.to === 'admin', 'roles: from and to', JSON.stringify([ro, rd2]));
  const eds = all.events.filter((e) => e.kind === 'edited');
  ok(eds.length === 2 && eds[0].detail.count === 2 && eds[1].detail.count === 1 && eds.every((e) => e.detail.re === m1.mid && e.detail.text === undefined && e.target.did === B.did), 'edits: a count, never the text', JSON.stringify(eds));
  const dm = find('deleted', (e) => e.detail.re === m1.mid), dn = find('deleted', (e) => e.detail.re === m2.mid);
  ok(dm.by.did === C.did && dm.target.did === B.did && dm.detail.own === false && dm.detail.sent > 0 && dn.detail.own === true && dn.by.did === B.did,
    'deletes: who wrote it, who deleted it (a moderator; its own), when it was sent', JSON.stringify([dm, dn]));
  ok(!JSON.stringify(all).includes('secret typo') && !readFileSync(A.o.file, 'utf8').includes('secret typo'), 'the deleted text is in neither the history nor the file (not kept)');
  const kb = find('kicked'), be = find('banned'), ue = find('unbanned');
  ok(kb.target.did === B.did && kb.detail.reason === 'spam' && kb.detail.role === 'member' && be.target.did === E.did && ue.target.did === E.did && ue.target.name === 'eve',
    'a kick with its reason, a ban, an unban (the name it had)', JSON.stringify([kb, be, ue]));
  ok(all.events.some((e) => e.kind === 'renewal' && e.detail.epoch >= 2 && typeof e.detail.full === 'boolean'), 'renewals: the epoch, full or not', JSON.stringify(all.events.filter((e) => e.kind === 'renewal')));
  ok(find('link', (e) => e.detail.id === l2.id).detail.approve === 'admin' && find('unlink').detail.id === l2.id && find('left').by.did === C.did && find('handover').target.did === D.did && find('ended').by.did === D.did,
    'links made and ended, C left, the handover to D, D ended it', JSON.stringify(all.events.filter((e) => ['link', 'unlink', 'left', 'handover', 'ended'].includes(e.kind))));
  ok(!kinds.has('kind') && !kinds.has('name'), 'the owner\'s and joiners\' own first entries (name, kind) make no event');
  const lim = ev(A, { limit: 3 }), since = ev(A, { since: all.events[4].at });
  ok(lim.events.length === 3 && lim.more === all.events.length - 3 && JSON.stringify(lim.events) === JSON.stringify(all.events.slice(0, 3)) && since.events.every((e) => e.at >= all.events[4].at) && since.events.length >= 5,
    'limit and since over the live file', JSON.stringify([lim.more, since.events.length]));
  const dv = ev(D);
  ok(dv.role === 'owner' && dv.events.some((e) => e.kind === 'created') && dv.events.some((e) => e.kind === 'joined' && e.target.did === B.did) && !dv.events.some((e) => e.kind === 'edited'),
    'D (owner now, joined late) sees the roster from the start (roster rows come with the welcome), not the messages before it', JSON.stringify(dv.events.map((e) => e.kind)));
  ok(await failure(() => ev(B)) === 'group_role' && await failure(() => ev(C)) === 'group_role', 'B (kicked) and C (left): group_role');
} finally {
  await R.close?.();
}
for (const f of fails) console.log('FAIL ' + f);
console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
