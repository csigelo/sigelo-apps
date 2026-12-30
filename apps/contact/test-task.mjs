#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Tasks between agents (task.mjs, sigelo-task/0): the messages checked, the moves each side may make, the operator's limits
// (a month's count, a task's steps), the same proposal twice never two tasks, the label kept to the task handler; then, on a
// loopback relay, a home group holding a task for a member that is away: handed to it once when it is back, its moves back
// through the group. Prints "ALL PASS (n)".
//   node test-task.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import * as T from './task.mjs';
import * as W from './home-wire.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.stack}`; } };
const dir = mkdtempSync(join(tmpdir(), 'sigelo-task-'));
const T0 = 1_798_000_000;   // 2026-12-24 UTC
const P = 'did:sigelo:proposer', X = 'did:sigelo:executor';

// ================================================================ messages
{
  const c = { v: T.TASK_V, typ: 'proposed', id: '0123456789abcdef', iat: T0, title: 'Sum the invoices', text: 'all of December\nplease', steps: 5, extra: 1 };
  const m = T.checkMessage(c);
  ok(m.title === 'Sum the invoices' && m.steps === 5 && m.extra === undefined, 'a proposal checks; unknown fields dropped', JSON.stringify(m));
  ok(checkOf(() => T.checkMessage({ ...c, typ: 'done' })) === 'task_message', 'an unknown typ: task_message');
  ok(checkOf(() => T.checkMessage({ ...c, id: 'XYZ' })) === 'task_message', 'a malformed id: task_message');
  ok(checkOf(() => T.checkMessage({ ...c, title: 'two\nlines' })) === 'task_message', 'a title with a line break: task_message');
  ok(checkOf(() => T.checkMessage({ ...c, title: '  ' })) === 'task_message', 'an empty title: task_message');
  ok(checkOf(() => T.checkMessage({ ...c, text: 'x'.repeat(T.TEXT_MAX + 1) })) === 'task_message', 'a text past TEXT_MAX: task_message');
  ok(checkOf(() => T.checkMessage({ ...c, text: 'a‮b' })) === 'task_message', 'a direction override in the text: task_message');
  ok(checkOf(() => T.checkMessage({ ...c, steps: 0 })) === 'task_message' && checkOf(() => T.checkMessage({ ...c, steps: T.STEPS_MAX + 1 })) === 'task_message', 'steps 0 or past STEPS_MAX: task_message');
  ok(checkOf(() => T.checkMessage({ v: T.TASK_V, typ: 'completed', id: c.id, iat: T0, result: 'r'.repeat(T.RESULT_MAX + 1) })) === 'task_message', 'a result past RESULT_MAX: task_message');
  ok(T.monthOf(T0) === '2026-12' && T.monthOf(T0 + 10 * 86400) === '2027-01', 'the calendar month (UTC) of a time');
  ok(T.tasksPath('/x/agent.local.json') === '/x/agent.local.tasks.json', 'the file beside the identity');
}

// ================================================================ the two sides, the limits
{
  const fp = join(dir, 'p.tasks.json'), fx = join(dir, 'x.tasks.json');
  const L0 = T.limits({ file: fx, now: T0 });
  ok(L0.month === 0 && L0.steps === 20 && L0.used === 0, 'the defaults: no task a month, 20 steps a task', JSON.stringify(L0));
  const { rec: p1, content: c1 } = T.propose({ file: fp, now: T0, peer: X, name: 'worker', title: 'Sum the invoices', text: 'December', steps: 5 });
  ok(p1.state === 'proposed' && p1.role === 'from' && c1.typ === 'proposed' && /^[0-9a-f]{16}$/.test(c1.id), 'the proposer files it proposed', JSON.stringify(p1));
  const r0 = T.receive({ file: fx, now: T0, peer: P, name: 'boss', tier: 'own', content: c1 });
  ok(r0.event === 'refused' && r0.check === 'task_cap' && r0.reply.typ === 'failed' && r0.reply.check === 'task_cap', 'month 0: refused by code, task_cap, a failed reply', JSON.stringify(r0));
  ok(T.receive({ file: fp, now: T0 + 1, peer: X, name: 'worker', tier: 'own', content: r0.reply }).rec.state === 'failed', 'the proposer reads it failed');
  ok(T.receive({ file: fx, now: T0 + 2, peer: P, name: 'boss', tier: 'own', content: c1 }).event === 'dup', 'the same proposal again: dup, never a second task');
  ok(checkOf(() => T.limits({ file: fx, now: T0, month: -1 })) === 'task_limit' && checkOf(() => T.limits({ file: fx, now: T0, steps: 0 })) === 'task_steps', 'limits out of range refused');
  T.limits({ file: fx, now: T0, month: 2, steps: 10, contact: 2 });
  const ask = (steps, tier = 'own', now = T0 + 10) => T.receive({ file: fx, now, peer: P, name: 'boss', tier, content: T.propose({ file: fp, now, peer: X, name: 'worker', title: 'one more', ...(steps && { steps }) }).content });
  const big = ask(11);
  ok(big.event === 'refused' && big.check === 'task_steps', 'more steps than the limit: task_steps', JSON.stringify(big));
  const quiet = ask(undefined, 'quiet'), stranger = ask(undefined, 'member');
  ok(quiet.check === 'task_tier' && stranger.check === 'task_tier', 'from a quiet contact or a group member who is no contact: task_tier');
  const a1 = ask(4), a2 = ask(undefined), a3 = ask(undefined);
  ok(a1.event === 'new' && a1.rec.state === 'accepted' && a1.reply.typ === 'accepted' && a1.reply.steps === 4, 'within the limits: accepted by code, the steps granted', JSON.stringify(a1));
  ok(a2.event === 'new' && a2.rec.steps === 10, 'no steps asked: the limit granted', JSON.stringify(a2.rec));
  ok(a3.event === 'refused' && a3.check === 'task_cap' && T.limits({ file: fx, now: T0 + 10 }).used === 2, 'the third in a month of 2: task_cap; 2 counted', JSON.stringify(a3));
  const next = ask(undefined, 'own', T0 + 10 * 86400);
  ok(next.event === 'new', 'the next calendar month: counted afresh', JSON.stringify(next));
  // The executor's moves, the proposer's.
  const id = a1.rec.id;
  T.receive({ file: fp, now: T0 + 11, peer: X, name: 'worker', tier: 'own', content: a1.reply });
  const w = T.moveTask({ file: fx, now: T0 + 12, id, to: 'working' });
  ok(w.content.typ === 'working' && w.to === P, 'the executor moves it to working: the content for the proposer');
  ok(T.receive({ file: fp, now: T0 + 12, peer: X, name: 'worker', tier: 'own', content: w.content }).rec.state === 'working', 'the proposer reads working');
  ok(checkOf(() => T.moveTask({ file: fp, now: T0 + 13, id, to: 'completed' })) === 'task_state', 'the proposer cannot complete it');
  ok(checkOf(() => T.moveTask({ file: fx, now: T0 + 13, id, to: 'cancelled' })) === 'task_state', 'the executor cannot cancel it');
  ok(checkOf(() => T.moveTask({ file: fx, now: T0 + 13, id, to: 'accepted' })) === 'task_state', 'working never goes back to accepted');
  const back = T.receive({ file: fp, now: T0 + 13, peer: X, name: 'worker', tier: 'own', content: { v: T.TASK_V, typ: 'cancelled', id, iat: T0 + 13 } });
  ok(back.event === 'ignored', 'a cancel from the executor\'s side: ignored (the wrong side)', JSON.stringify(back));
  const done = T.moveTask({ file: fx, now: T0 + 14, id, to: 'completed', result: 'total 1234 EUR' });
  const got = T.receive({ file: fp, now: T0 + 14, peer: X, name: 'worker', tier: 'own', content: done.content });
  ok(got.event === 'moved' && got.rec.state === 'completed' && got.rec.result === 'total 1234 EUR' && got.rec.trail.map((x) => x.state).join(',') === 'proposed,accepted,working,completed', 'completed: the result attached, the trail kept', JSON.stringify(got.rec));
  ok(T.receive({ file: fp, now: T0 + 15, peer: X, name: 'worker', tier: 'own', content: { v: T.TASK_V, typ: 'failed', id, iat: T0 + 15 } }).event === 'ignored', 'a final task never moves again');
  ok(T.line(got.rec).startsWith(`task ${id.slice(0, 8)} for worker "one more": completed: total 1234 EUR`), 'its one line', T.line(got.rec));
  // The proposer cancels one accepted.
  const id2 = a2.rec.id;
  T.receive({ file: fp, now: T0 + 16, peer: X, name: 'worker', tier: 'own', content: a2.reply });
  const cx = T.moveTask({ file: fp, now: T0 + 16, id: id2, to: 'cancelled', reason: 'not needed' });
  const cr = T.receive({ file: fx, now: T0 + 16, peer: P, name: 'boss', tier: 'own', content: cx.content });
  ok(cr.event === 'moved' && cr.rec.state === 'cancelled' && cr.rec.reason === 'not needed', 'the proposer cancels: the executor reads cancelled', JSON.stringify(cr));
  ok(checkOf(() => T.moveTask({ file: fx, now: T0 + 17, id: id2, to: 'completed' })) === 'task_state', 'a cancelled task cannot be completed');
  ok(T.receive({ file: fx, now: T0 + 400 * 86400, peer: P, name: 'boss', tier: 'own', content: { ...c1, iat: T0 } }).check === 'task_stale', 'a proposal months old: task_stale');
  ok(checkOf(() => T.find({ file: fx, now: T0, id: 'zzzz' })) === 'task_unknown', 'an unknown id: task_unknown');
}

// ================================================================ the month's count by proposer, and what counts
{
  const fx = join(dir, 'x2.tasks.json'), Q = 'did:sigelo:other', R = 'did:sigelo:third';
  const ask = (peer, now = T0 + 10, steps) => T.receive({ file: fx, now, peer, name: peer.slice(11), tier: 'friend', content: T.propose({ file: join(dir, 'p2.tasks.json'), now, peer: X, name: 'worker', title: 'one', ...(steps && { steps }) }).content });
  T.limits({ file: fx, now: T0, month: 4 });
  const L = T.limits({ file: fx, now: T0 });
  ok(L.contact === null && L.per_contact === 2, 'no number a contact: half the month\'s (4 → 2)', JSON.stringify(L));
  ok(T.limits({ file: fx, now: T0, month: 5 }).per_contact === 3 && T.limits({ file: fx, now: T0, month: 1 }).per_contact === 1, 'half rounded up: 5 → 3, 1 → 1');
  T.limits({ file: fx, now: T0, month: 4 });
  const p1 = ask(P), p2 = ask(P), p3 = ask(P);
  ok(p1.event === 'new' && p2.event === 'new' && p3.event === 'refused' && p3.check === 'task_contact_cap' && p3.reply.check === 'task_contact_cap', 'one contact: its half (2) accepted, the third refused task_contact_cap', JSON.stringify(p3));
  const q1 = ask(Q);
  ok(q1.event === 'new', 'another contact still has its share', JSON.stringify(q1));
  const big = ask(Q, T0 + 10, 50);
  ok(big.check === 'task_steps' && T.limits({ file: fx, now: T0 + 10 }).used_by[Q] === 1, 'a refused proposal counts for no one (total nor its proposer)', JSON.stringify(T.limits({ file: fx, now: T0 + 10 })));
  // The proposer cancels an accepted task: still counted (work may have happened).
  T.receive({ file: fx, now: T0 + 11, peer: Q, name: 'other', tier: 'friend', content: { v: T.TASK_V, typ: 'cancelled', id: q1.rec.id, iat: T0 + 11 } });
  const L2 = T.limits({ file: fx, now: T0 + 11 });
  ok(L2.used === 3 && L2.used_by[P] === 2 && L2.used_by[Q] === 1, 'a task cancelled after it was accepted keeps counting, in total and for its proposer', JSON.stringify(L2));
  const q2 = ask(Q), r1 = ask(R);
  ok(q2.event === 'new' && r1.event === 'refused' && r1.check === 'task_cap', 'the month\'s total (4) reached: refused task_cap whoever asks', JSON.stringify([q2.event, r1.check]));
  T.limits({ file: fx, now: T0, month: 10, contact: 3 });
  ok(ask(P).event === 'new' && ask(P).check === 'task_contact_cap', 'the operator\'s number a contact (3) in force of half', JSON.stringify(T.limits({ file: fx, now: T0 })));
  ok(T.limits({ file: fx, now: T0, contact: null }).per_contact === 5, 'none again: half', JSON.stringify(T.limits({ file: fx, now: T0 })));
  ok(checkOf(() => T.limits({ file: fx, now: T0, contact: -1 })) === 'task_limit', 'a contact number out of range: task_limit');
  ok(ask(P, T0 + 10 * 86400).event === 'new', 'the next month: each contact counted afresh');
}

// ================================================================ refusals never push finished tasks out; the retention window
{
  const fx = join(dir, 'k1.tasks.json');
  T.limits({ file: fx, now: T0, month: 50 });
  const prop = (n, t = T0) => ({ v: T.TASK_V, typ: 'proposed', id: n.toString(16).padStart(16, '0'), iat: t, title: `task ${n}` });
  const mine = [];
  for (let n = 1; n <= 3; n++) {
    T.receive({ file: fx, now: T0, peer: P, name: 'boss', tier: 'own', content: prop(n) });
    mine.push(T.moveTask({ file: fx, now: T0 + n, id: prop(n).id, to: 'completed', result: `result ${n}` }).rec.id);
  }
  // 600 refused proposals (a quiet contact, fresh ids each), newer than the finished tasks.
  for (let n = 1000; n < 1600; n++) T.receive({ file: fx, now: T0 + 100 + n, peer: 'did:sigelo:quiet', name: 'q', tier: 'quiet', content: prop(n, T0 + 100) });
  const all = T.list({ file: fx, now: T0 + 2000 }), refusedN = all.filter((r) => r.check === 'task_tier').length;
  ok(mine.every((id) => all.some((r) => r.id === id && r.state === 'completed')) && refusedN === T.REFUSED_MAX && all.length === 3 + T.REFUSED_MAX,
    '600 refused proposals: every finished task and its result kept; the newest REFUSED_MAX refusals beside them', JSON.stringify([all.length, refusedN]));
  // The same proposal again inside its window (91 days from its iat) finds its record: never a second task.
  const late = T.receive({ file: fx, now: T0 + T.OLDEST - 10, peer: P, name: 'boss', tier: 'own', content: prop(1) });
  ok(T.KEPT_S > T.OLDEST + T.SKEW && late.event === 'dup', 'a resend at the end of its window: dup (a final task is kept past the window)', JSON.stringify(late));
}

// ================================================================ the label is the task handler's
{
  const { Carrier, pathsFor, TASK_LABEL } = await import('./carrier.mjs');
  const k = keygen({ seed: new Uint8Array(32).fill(7), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: new Uint8Array(16).fill(1) });
  const c = new Carrier({ identity: () => ({ secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }), ...pathsFor(join(dir, 'l.local.json')), relay: 'relay.test', endpoints: { 'relay.test': { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } } });
  let check = 'accepted';
  try { await c.send(k.did, { v: T.TASK_V, typ: 'completed', id: '0123456789abcdef', iat: T0 }, { label: TASK_LABEL }); } catch (e) { check = `${e.check}: ${e.message}`; }
  ok(check.startsWith('body') && check.includes('task handler'), 'a caller\'s send with the task label: refused (body)', check);
  ok(W.TYPS.includes('task') && checkOf(() => W.checkBody({ v: W.GROUP2_V, typ: 'task', gid: '0'.repeat(32), mid: '0'.repeat(16), iat: T0, from: k.did, epoch: 1, at: 1, to: k.did, task: { typ: 'x', pad: 'y'.repeat(W.TASK_BYTES) } })) === 'group_message', 'a group task body past TASK_BYTES: refused');
  ok(checkOf(() => W.authorize({ typ: 'task', to: k.did }, { role: 'member', self: k.did, target: { did: k.did, role: 'member', kind: 'agent' } })) === 'group_role', 'a task to oneself in a group: refused');
}

// ================================================================ a home group holds the backlog of a member away
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (existsSync(join(RELAY_DIR, 'server.mjs')) && existsSync(join(RELAY_DIR, 'node_modules'))) {
  const G2 = await import('./group2.mjs');
  const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
  const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
  const { Carrier, pathsFor } = await import('./carrier.mjs');
  let now = Math.floor(Date.now() / 1000);
  const tick = setInterval(() => { now = Math.floor(Date.now() / 1000); }, 200);
  const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-task-test/0 ${l}`).digest());
  const policy = (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } });
  const R = await startRelay({ host: 'relay.test', db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {}, policy,
    park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
  const endpoints = { 'relay.test': { mqtt: `mqtt://127.0.0.1:${R.ports.tcp}`, http: `http://127.0.0.1:${R.ports.http}` } };
  const agent = (label) => {
    const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) });
    const a = { did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
    a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(join(dir, `${label}.local.json`)), relay: 'relay.test', endpoints, shortRelay: 'relay.test', clock: () => now, keep: true, backoff: [100, 400] });
    a.o = { carrier: a.c, file: G2.groups2Path(join(dir, `${label}.local.json`)) };
    a.tasks = join(dir, `${label}.local.tasks.json`);
    return a;
  };
  const A = agent('ga'), B = agent('gb');
  const tasksIn = (r) => r.items.filter((i) => i.typ === 'task');
  try {
    await G2.create({ ...A.o, name: 'crew', kind: 'agent', selfName: 'planner' });
    const l = await G2.link({ ...A.o, group: 'crew', approve: 'auto' });
    await G2.join({ ...B.o, code: l.code, name: 'coder', kind: 'agent' });
    await G2.sync(A.o); await G2.sync(B.o);
    T.limits({ file: B.tasks, now, month: 5 });
    // B is away (no sync, no session): A files two tasks for it in the group.
    const m = G2.member({ ...A.o, group: 'crew', member: 'coder' });
    ok(m.did === B.did && m.name === 'coder', 'the proposer names the member: its original DID', JSON.stringify(m));
    const p1 = T.propose({ file: A.tasks, now, peer: m.did, name: m.name, title: 'Fix the build', text: 'make test fails', group: m.gid });
    const p2 = T.propose({ file: A.tasks, now, peer: m.did, name: m.name, title: 'Write the notes', group: m.gid });
    const s1 = await G2.task({ ...A.o, group: 'crew', to: m.did, task: p1.content }), s2 = await G2.task({ ...A.o, group: 'crew', to: 'coder', task: p2.content });
    ok(typeof s1.seq === 'number' && typeof s2.seq === 'number', 'two task bodies in the log, for the member away', JSON.stringify([s1, s2]));
    ok(tasksIn(await G2.sync(A.o)).length === 0, 'the proposer\'s own sync takes none of them');
    // B is back: its sync hands both, once.
    const rb = await G2.sync(B.o), got = tasksIn(rb);
    ok(got.length === 2 && got.every((i) => i.from === A.did && i.group.gid === m.gid && i.task.typ === 'proposed') && got.map((i) => i.task.id).sort().join() === [p1.content.id, p2.content.id].sort().join(), 'back, the member reads both tasks from the group\'s log', JSON.stringify(got));
    ok(G2.show({ ...B.o, group: 'crew' }).messages.every((x) => x.typ !== 'task'), 'a task is never a chat message in the history');
    const again = await G2.sync(B.o);
    ok(tasksIn(again).length === 0, 'a second sync: none again (not duplicated)');
    const r1 = T.receive({ file: B.tasks, now, peer: got[0].from, name: got[0].name, tier: 'friend', content: got[0].task, group: got[0].group.gid });
    const r1b = T.receive({ file: B.tasks, now, peer: got[0].from, name: got[0].name, tier: 'friend', content: got[0].task, group: got[0].group.gid });
    ok(r1.event === 'new' && r1.rec.group === m.gid && r1b.event === 'dup', 'filed once: the same item handed again is dup', JSON.stringify([r1.event, r1b.event]));
    await G2.task({ ...B.o, group: 'crew', to: r1.rec.peer, task: r1.reply });
    const done = T.moveTask({ file: B.tasks, now, id: r1.rec.id, to: 'completed', result: 'green again' });
    ok(done.group === m.gid, 'its moves go back through the group', JSON.stringify(done));
    await G2.task({ ...B.o, group: 'crew', to: done.to, task: done.content });
    const back = tasksIn(await G2.sync(A.o));
    for (const i of back) T.receive({ file: A.tasks, now, peer: i.from, name: i.name, tier: 'friend', content: i.task, group: i.group.gid });
    const fin = T.find({ file: A.tasks, now, id: p1.content.id });
    ok(back.length === 2 && fin.state === 'completed' && fin.result === 'green again', 'the proposer reads accepted then completed, the result attached', JSON.stringify([back.map((i) => i.task.typ), fin]));
  } finally { clearInterval(tick); await R.close?.(); for (const a of [A, B]) await a.c.stop?.().catch(() => {}); }
} else console.log('SKIP the home group part: no relay checkout beside apps/contact/ (SIGELO_RELAY_DIR)');

for (const f of fails) console.log('FAIL ' + f);
console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
