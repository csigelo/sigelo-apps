#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Home groups end to end (group2.mjs over carrier.mjs home(), sigelo-group/2 on sigelo-home/0), on two
// loopback relays with one clock: A (own relay R1) makes a group homed at R1 and a link; B (own relay
// R2) joins by the GRP code, approved at once (auto); C (own relay R1) joins by the long invite, approved
// by A; they chat; reactions, an edit, a poll and votes, a pin; A makes its agent B admin (ruling 15)
// and B, an admin, may not make another agent admin; A kicks C: the renewal (epoch 2) reaches A and B,
// not C, whose open ends; a forged sender is refused by name; D joins under history "always" and reads
// the old messages; an admin made after a link reads its requests, and made member again reads none. Prints "ALL PASS (n)".
//   node test-home.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) { console.log('ALL PASS (0): SKIP, no relay checkout beside apps/contact/ (SIGELO_RELAY_DIR)'); process.exit(0); }
setTimeout(() => { console.log(`FAIL the run did not finish in 900 s (${count} checks so far)`); process.exit(1); }, 900000).unref();
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');

const CREATED = '2026-10-01T00:00:00Z';
let now = Math.floor(Date.now() / 1000);
setInterval(() => { now = Math.floor(Date.now() / 1000); }, 200).unref();
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-home-test/0 ${l}`).digest());
const dir = mkdtempSync(join(tmpdir(), 'sigelo-home-'));
const policy = (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } });
const R = {};
for (const host of ['relay.test', 'relay2.test']) R[host] = await startRelay({ host, db: join(dir, `${host}.db`), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {}, policy,
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
const endpoints = Object.fromEntries(Object.entries(R).map(([h, r]) => [h, { mqtt: `mqtt://127.0.0.1:${r.ports.tcp}`, http: `http://127.0.0.1:${r.ports.http}` }]));
function agent(label, relay) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  const a = { label, did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(join(dir, `${label}.local.json`)), relay, endpoints, shortRelay: 'relay.test', clock: () => now, keep: true, backoff: [100, 400] });
  a.o = { carrier: a.c, file: G2.groups2Path(join(dir, `${label}.local.json`)) };
  return a;
}
const A = agent('a', 'relay.test'), B = agent('b', 'relay2.test'), C = agent('c', 'relay.test'), D = agent('d', 'relay2.test'), E = agent('e', 'relay2.test'), F = agent('f', 'relay.test');
const texts = (r) => r.items.map((i) => i.content);

try {
  const mk = await G2.create({ ...A.o, name: 'crew', kind: 'human', selfName: 'alice' });
  const g = mk.group;
  ok(g.home === 'relay.test' && g.role === 'owner' && g.members.length === 1 && g.members[0].name === 'alice' && g.epoch === 1, 'A creates crew at its relay: owner, one member, epoch 1', JSON.stringify(g));
  const l1 = await G2.link({ ...A.o, group: 'crew', approve: 'auto' });
  ok(/^GRP-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(l1.code) && l1.link.endsWith(l1.code) && l1.words.split(' ').length === 4, `A makes a link: ${l1.code}, ${l1.link}, the owner's four words`, JSON.stringify(l1));
  // Written with sigelo.io until the writers flip; read on sigelo.ai too (design/domains.md): B joins by the sigelo.ai form.
  const jb = await G2.join({ ...B.o, code: l1.link.replace(/^https:\/\/sigelo\.io\/join#/, 'https://sigelo.ai/join#'), name: 'bot', kind: 'agent' });
  ok(l1.link === `https://sigelo.io/join#${l1.code}` && jb.status === 'waiting' && jb.words === l1.words, 'B (own relay R2) joins by the link, as sigelo.ai/join#…: waiting, the same four words', JSON.stringify(jb));
  const sa = await G2.sync(A.o);
  ok(sa.groups[0].members.length === 2, 'A syncs: the auto link approves B at once (add, welcome, answer)', JSON.stringify(sa.groups[0]));
  const sb = await G2.sync(B.o);
  ok(sb.groups[0].status === 'member' && sb.groups[0].members.length === 2 && sb.groups[0].role === 'member', 'B syncs: the answer on its reply topic, the welcome, the roster: a member', JSON.stringify(sb.groups[0]));
  const m1 = await G2.send({ ...B.o, group: 'crew', text: 'hello from R2' });
  ok(typeof m1.seq === 'number', 'B sends through the home relay', JSON.stringify(m1));
  const ra = await G2.sync(A.o);
  ok(texts(ra).includes('hello from R2') && ra.items[0].name === 'bot' && ra.items[0].note === 'not your operator', 'A reads it, labelled', JSON.stringify(ra.items));
  await G2.send({ ...A.o, group: 'crew', text: 'hi bot' });
  const rb = await G2.sync(B.o);
  ok(texts(rb).includes('hi bot'), 'B reads A\'s reply', JSON.stringify(rb));

  // C (own relay R1) joins by the long invite of a link that needs an admin.
  const l2 = await G2.link({ ...A.o, group: 'crew', approve: 'admin', ttl: 3600, cap: 5 });
  const jc = await G2.join({ ...C.o, code: l2.invite, name: 'carl', kind: 'agent' });
  ok(jc.status === 'waiting', 'C joins by the long invite (approve: admin): waiting', JSON.stringify(jc));
  await G2.sync(A.o);
  const rq = await G2.requests({ ...A.o, group: 'crew' });
  ok(rq.length === 1 && rq[0].name === 'carl' && rq[0].agent === true && rq[0].kind === 'join', 'A: one request waiting, carl, an agent', JSON.stringify(rq));
  ok(await failure(() => G2.approve({ ...B.o, group: 'crew', id: rq[0].id })) === 'group_request', 'B (a member) has no such request to approve');
  const ap = await G2.approve({ ...A.o, group: 'crew', id: rq[0].id });
  ok(ap.added === true && ap.member.name === 'carl', 'A approves carl', JSON.stringify(ap));
  const sc = await G2.sync(C.o);
  ok(sc.groups[0].status === 'member' && sc.groups[0].members.length === 3, 'C syncs: a member of three', JSON.stringify(sc.groups[0]));
  await G2.sync(B.o);

  // Content: reactions, an edit, a delete, a poll and its votes, a pin.
  const p = await G2.send({ ...C.o, group: 'crew', text: 'typo hree' });
  await G2.edit({ ...C.o, group: 'crew', re: p.mid, text: 'typo here' });
  await G2.react({ ...B.o, group: 'crew', re: p.mid, emoji: '👍' });
  ok(await failure(() => G2.edit({ ...B.o, group: 'crew', re: p.mid, text: 'not mine' })) === 'group_role', 'B edits C\'s message: group_role');
  const pl = await G2.poll({ ...A.o, group: 'crew', question: 'Lunch?', options: ['pizza', 'soup'] });
  await G2.vote({ ...B.o, group: 'crew', re: pl.mid, choices: [1] });
  await G2.vote({ ...C.o, group: 'crew', re: pl.mid, choices: [0] });
  ok(await failure(() => G2.vote({ ...C.o, group: 'crew', re: pl.mid, choices: [0, 1] })) === 'group_message', 'two choices in a one-answer poll: group_message');
  await G2.pin({ ...A.o, group: 'crew', re: p.mid });
  ok(await failure(() => G2.pin({ ...B.o, group: 'crew', re: p.mid })) === 'group_role', 'B (a member) pins: group_role');
  const gone = await G2.send({ ...B.o, group: 'crew', text: 'oops' });
  await G2.remove({ ...B.o, group: 'crew', re: gone.mid });
  await G2.sync(A.o);
  const sh = G2.show({ ...A.o, group: 'crew' }), msg = (m) => sh.messages.find((x) => x.mid === m);
  ok(msg(p.mid)?.text === 'typo here' && msg(p.mid).edited && msg(p.mid).reactions['👍']?.length === 1 && msg(p.mid).pinned, 'A sees the edit, B\'s reaction and the pin', JSON.stringify(msg(p.mid)));
  ok(JSON.stringify(msg(pl.mid)?.poll.votes) === JSON.stringify({ [B.did]: [1], [C.did]: [0] }) && msg(gone.mid)?.deleted && msg(gone.mid).text === undefined, 'A sees both votes and the deletion', JSON.stringify(sh.messages));

  // Ruling 15: the owner makes its own agent B admin; B, an admin, may not make agent C admin.
  await G2.role({ ...A.o, group: 'crew', member: 'bot', role: 'admin' });
  const sb2 = await G2.sync(B.o);
  ok(sb2.groups[0].role === 'admin' && sb2.groups[0].epoch === 2, 'B, an agent, made admin by the owner: the vault, then epoch 2 by a letter', JSON.stringify(sb2.groups[0]));
  ok(await failure(() => G2.role({ ...B.o, group: 'crew', member: 'carl', role: 'admin' })) === 'group_role', 'B (admin) makes agent C admin: group_role (owner only)');
  await G2.role({ ...B.o, group: 'crew', member: 'carl', role: 'moderator' });
  await G2.sync(C.o);
  await G2.role({ ...B.o, group: 'crew', member: 'carl', role: 'member' });

  // Agents moderate, people administer. A model's person acts: group_person, before anything
  // connects. The caps (settings.mod) are the owner's; a capped member (B: an admin that is an agent) counts its own.
  for (const [what, f] of [['role', () => G2.role({ ...B.o, group: 'crew', member: 'carl', role: 'moderator', model: true })], ['set', () => G2.set({ ...B.o, group: 'crew', key: 'about', value: 'x', model: true })],
    ['link', () => G2.link({ ...B.o, group: 'crew', model: true })], ['unlink', () => G2.unlink({ ...B.o, group: 'crew', id: 'x', model: true })], ['handover', () => G2.handover({ ...A.o, group: 'crew', member: 'bot', model: true })],
    ['end', () => G2.end({ ...A.o, group: 'crew', model: true })], ['moderate', () => G2.moderate({ ...A.o, group: 'crew', kicks: 1, model: true })]]) ok(await failure(f) === 'group_person', `a model's ${what}: group_person`);
  ok(await failure(() => G2.moderate({ ...B.o, group: 'crew', kicks: 1 })) === 'group_role', 'B (an admin, not the owner) sets the caps: group_role');
  ok(await failure(() => G2.moderate({ ...A.o, group: 'crew', kicks: 21 })) === 'group_settings', 'caps past 20 kicks: group_settings');
  const mo = await G2.moderate({ ...A.o, group: 'crew', kicks: 0, deletes: 1 });
  ok(mo.caps.kicks === 0 && mo.caps.deletes === 1 && mo.moderate.on === true && mo.moderate.capped === false, 'A (owner) sets the caps 0 kicks, 1 delete: a settings body; the owner not capped', JSON.stringify(mo));
  const d1 = await G2.send({ ...C.o, group: 'crew', text: 'delete me' }), d2 = await G2.send({ ...C.o, group: 'crew', text: 'delete me too' });
  await G2.sync(B.o);
  const bm = G2.list(B.o)[0].moderate;
  ok(bm.capped === true && bm.kicks === 0 && bm.kicks_left === 0 && bm.deletes_left === 1, 'B (agent admin) reads the caps: capped, 0 kicks, 1 delete left', JSON.stringify(bm));
  ok(await failure(() => G2.kick({ ...B.o, group: 'crew', member: 'carl' })) === 'group_limit', 'B kicks at the cap (0): group_limit, no model flag (the CLI\'s path)');
  await G2.remove({ ...B.o, group: 'crew', re: d1.mid });
  ok(await failure(() => G2.remove({ ...B.o, group: 'crew', re: d2.mid })) === 'group_limit', 'B deletes one of carl\'s, then a second: group_limit (the owner\'s 1)');
  ok(JSON.parse(readFileSync(B.o.file, 'utf8')).mod.delete === 1, 'counted in B\'s own file');

  // A forged sender: C seals an entry under its own chain whose body says it is from B.
  {
    const { b64u: b64, unb64u, sealEntry, senderHint, signBody, newMid } = await import('./home-wire.mjs');
    const { step } = await import('./kdf.mjs');
    const file = JSON.parse(readFileSync(C.o.file, 'utf8')), Gc = Object.values(file.groups)[0], ek = Gc.epochs[Gc.epoch];
    const r = step(unb64u(Gc.mine.ck));
    const body = { v: 'sigelo-group/2', typ: 'msg', gid: Gc.gid, mid: newMid(), iat: now, from: B.did, epoch: Gc.epoch, at: Gc.seq, text: 'I am bot' };
    const content = signBody({ secret: C.secret }, body);
    const { ed25519 } = await import('@noble/curves/ed25519.js');
    const seedW = unb64u(ek.W), bytes = sealEntry({ topic: Gc.topic, epoch: Gc.epoch, write: { seed: seedW, pub: ed25519.getPublicKey(seedW) }, HK: unb64u(ek.HK), hint: senderHint(unb64u(ek.HK), C.did), n: Gc.mine.n, mk: r.mk, content });
    // The group's rate (2 a second, burst 20) may be spent by the roles and renewals above: tried again a second later, as group2.mjs post does.
    await C.c.home('relay.test', async (h) => {
      let r = await h.publish(Gc.topic, bytes);
      for (let i = 0; r?.code === 'rate' && i < 5; i++) { await new Promise((ok_) => setTimeout(ok_, 1100)); r = await h.publish(Gc.topic, bytes); }
      ok(r === null, 'the relay stores the forged entry (it holds the write key)', JSON.stringify(r));
    });
    const before = JSON.parse(readFileSync(A.o.file, 'utf8')).groups[Gc.gid].dropped.group_sig ?? 0;
    const ra2 = await G2.sync(A.o);
    ok(!texts(ra2).includes('I am bot') && JSON.parse(readFileSync(A.o.file, 'utf8')).groups[Gc.gid].dropped.group_sig === before + 1, 'A drops it, counted group_sig', JSON.stringify(ra2));
  }

  // A kicks C: the renewal (epoch 3) reaches A and B by letters, not C.
  await G2.send({ ...C.o, group: 'crew', text: 'still here' }).catch(() => {});
  await new Promise((r) => setTimeout(r, 10500));   // the relay: one switch per 10 s
  await G2.kick({ ...A.o, group: 'crew', member: 'carl', bar: true });
  const sa3 = await G2.sync(A.o), sb3 = await G2.sync(B.o), sc3 = await G2.sync(C.o).catch((e) => ({ error: e.check }));
  ok(sa3.groups[0].epoch === 3 && sb3.groups[0].epoch === 3 && sa3.groups[0].members.length === 2, 'A kicks carl (barred): epoch 3 at A and B, two members (the owner: not capped, caps 0 kicks)', JSON.stringify([sa3.groups[0], sb3.groups[0]]));
  const cs = G2.list(C.o)[0];
  ok(cs.status === 'removed' && cs.epoch === 2, 'C: removed, still at epoch 2 (no letter)', JSON.stringify(cs));
  await G2.send({ ...B.o, group: 'crew', text: 'after the kick' });
  ok(texts(await G2.sync(A.o)).includes('after the kick'), 'B writes under epoch 3; A reads it');
  ok(await failure(() => G2.send({ ...C.o, group: 'crew', text: 'let me in' })) !== 'accepted', 'C cannot send any more');
  ok(await failure(() => C.c.home('relay.test', async (h) => {
    const Gc = Object.values(JSON.parse(readFileSync(C.o.file, 'utf8')).groups)[0];
    const { ed25519 } = await import('@noble/curves/ed25519.js'), { unb64u, b64u } = await import('./home-wire.mjs');
    return h.control({ typ: 'open', topic: Gc.topic, epoch: 3, since: 0, as: 'member', proof: b64u(ed25519.sign(G2.openInput(Gc.topic, 3, h.account, Math.floor(now / 86400)), unb64u(Gc.epochs[2].W))) });
  })) === 'home_credential', 'C opens epoch 3 with its old key: home_credential');

  // History "always": D joins and reads what was said before.
  await G2.set({ ...A.o, group: 'crew', key: 'history', value: 'always' });
  ok(await failure(() => G2.set({ ...B.o, group: 'crew', key: 'history', value: 'never' })) === 'group_role', 'B (admin) sets history: group_role (the owner\'s)');
  const l3 = await G2.link({ ...B.o, group: 'crew', approve: 'auto' });
  ok(typeof l3.code === 'string', 'B, the owner\'s agent admin, makes a link', JSON.stringify(l3));
  await G2.join({ ...D.o, code: l3.code, name: 'dora', kind: 'human' });
  await G2.sync(B.o);
  const sd = await G2.sync(D.o);
  ok(sd.groups[0].status === 'member' && texts(sd).includes('hello from R2') && texts(sd).includes('after the kick'), 'D (approved by B\'s agent) reads the history before it joined', JSON.stringify([texts(sd), sd.groups[0].dropped]));

  // Leave and end.
  await new Promise((r) => setTimeout(r, 10500));
  await G2.leave({ ...D.o, group: 'crew' });
  const sa4 = await G2.sync(A.o);
  ok(sa4.groups[0].members.length === 2 && sa4.groups[0].epoch === 4, 'D leaves: A renews (epoch 4)', JSON.stringify(sa4.groups[0]));
  await G2.end({ ...A.o, group: 'crew' });
  await G2.sync(B.o);
  ok(G2.list(B.o)[0].status === 'closed', 'A ends the group: B sees it closed');

  // An admin made after a link reads its requests (design/groups-build.md §4.15): the vault carries the door seeds of the
  // open links. Made member again, after the full renewal it sees no request, and the relay refuses its old admin key.
  const groupOf = (who, name) => Object.values(JSON.parse(readFileSync(who.o.file, 'utf8')).groups).find((x) => x.name === name);
  await G2.create({ ...A.o, name: 'door', kind: 'human', selfName: 'alice' });
  const lb = await G2.link({ ...A.o, group: 'door', approve: 'auto' });
  await G2.join({ ...B.o, code: lb.code, name: 'bea', kind: 'human' });
  await G2.sync(A.o); await G2.sync(B.o);
  const lk = await G2.link({ ...A.o, group: 'door', approve: 'admin' });
  await G2.sync(B.o);
  ok(groupOf(B, 'door').links[lk.id] && !groupOf(B, 'door').links[lk.id].seed, 'B (a member) reads the link body: no door seed (it holds no V)', JSON.stringify(groupOf(B, 'door').links));
  await G2.role({ ...A.o, group: 'door', member: 'bea', role: 'admin' });
  await G2.sync(B.o);
  ok(G2.list(B.o).find((x) => x.name === 'door').role === 'admin' && groupOf(B, 'door').links[lk.id].seed === groupOf(A, 'door').links[lk.id].seed, 'A makes B admin after the link: B\'s vault brings the link\'s door seed', JSON.stringify(groupOf(B, 'door').links[lk.id]));
  await G2.join({ ...E.o, code: lk.code, name: 'eve', kind: 'human' });
  await G2.sync(B.o);
  const rqb = await G2.requests({ ...B.o, group: 'door' });
  ok(rqb.length === 1 && rqb[0].name === 'eve' && rqb[0].link === lk.id, 'E joins through the earlier link: B, the later admin, sees the request', JSON.stringify(rqb));
  const apb = await G2.approve({ ...B.o, group: 'door', id: rqb[0].id });
  const se = await G2.sync(E.o);
  ok(apb.added === true && se.groups.find((x) => x.name === 'door')?.status === 'member', 'B approves eve: E a member', JSON.stringify([apb, se.groups]));
  const oldV = groupOf(B, 'door').V;
  await new Promise((r) => setTimeout(r, 10500));   // the relay: one switch per 10 s (the role's renewal)
  await G2.role({ ...A.o, group: 'door', member: 'bea', role: 'member' });
  await G2.sync(B.o);
  const gb = groupOf(B, 'door'), ga = groupOf(A, 'door');
  ok(gb.roster[B.did].role === 'member' && gb.epoch === ga.epoch && !gb.V && !Object.values(gb.links).some((l) => l.seed), 'A makes B member: a full renewal; B forgets V and the door seeds', JSON.stringify({ epoch: [gb.epoch, ga.epoch], links: gb.links }));
  await G2.join({ ...F.o, code: lk.code, name: 'fay', kind: 'human' });
  await G2.sync(B.o); await G2.sync(A.o);
  ok((await G2.requests({ ...B.o, group: 'door' })).length === 0 && (await G2.requests({ ...A.o, group: 'door' })).some((r) => r.name === 'fay'), 'F joins through the link: A sees the request, B (member again) none', JSON.stringify(await G2.requests({ ...A.o, group: 'door' })));
  ok(await failure(() => B.c.home('relay.test', async (h) => {
    const { ed25519 } = await import('@noble/curves/ed25519.js'), W = await import('./home-wire.mjs');
    return h.control({ typ: 'open', topic: gb.topic, epoch: gb.epoch, since: 0, as: 'admin', proof: W.b64u(ed25519.sign(G2.openInput(gb.topic, gb.epoch, h.account, Math.floor(now / 86400)), W.adminKey(W.unb64u(oldV), gb.gid, gb.epoch).seed)) });
  })) === 'home_credential', 'B opens as admin with the V it kept: home_credential (no door rows after the renewal)');
  // A moderator's kick: only an admin renews the key, so the kicked member still holds it until an admin's app syncs. The
  // moderator's own app posts nothing new meanwhile ("Waiting for an admin to renew the group key."), then posts again.
  {
    const M = agent('mod', 'relay.test'), K = agent('kicked', 'relay2.test');
    await G2.create({ ...A.o, name: 'mods', kind: 'human', selfName: 'alice' });
    const lm = await G2.link({ ...A.o, group: 'mods', approve: 'auto' });
    await G2.join({ ...M.o, code: lm.code, name: 'mo', kind: 'human' }); await G2.sync(A.o); await G2.sync(M.o);
    await G2.join({ ...K.o, code: lm.code, name: 'kit', kind: 'human' }); await G2.sync(A.o); await G2.sync(K.o); await G2.sync(M.o);
    await G2.role({ ...A.o, group: 'mods', member: M.did, role: 'moderator' });
    await G2.sync(M.o); await G2.sync(K.o);
    await G2.kick({ ...M.o, group: 'mods', member: K.did });
    const mw = G2.list(M.o).find((x) => x.name === 'mods');
    const said = await G2.send({ ...M.o, group: 'mods', text: 'after the moderator kick' }).then(() => 'accepted', (e) => `${e.check} ${e.message}`);
    ok(mw.key_wait === true && said.startsWith('group_key_wait ') && said.includes(G2.KEY_WAIT) && G2.KEY_WAIT === 'Waiting for an admin to renew the group key.',
      `the moderator kicks kit: its new posts wait for an admin's renewal (${said})`, JSON.stringify(mw));
    await G2.sync(K.o).catch(() => {});
    ok(!G2.show({ ...K.o, group: 'mods' }).messages.some((x) => x.text === 'after the moderator kick'), 'the kicked member read nothing of it');
    await G2.sync(A.o); await G2.sync(M.o);
    const ma = G2.list(M.o).find((x) => x.name === 'mods'), aa = G2.list(A.o).find((x) => x.name === 'mods');
    ok(!ma.key_wait && ma.epoch === aa.epoch && aa.epoch > mw.epoch, `the owner's app syncs: it renews the key (epoch ${mw.epoch} → ${aa.epoch}); the moderator's wait ends`, JSON.stringify([ma, aa]));
    await G2.send({ ...M.o, group: 'mods', text: 'after the renewal' });
    await G2.sync(K.o).catch(() => {});
    ok(texts(await G2.sync(A.o)).includes('after the renewal') && !G2.show({ ...K.o, group: 'mods' }).messages.some((x) => x.text === 'after the renewal'), 'the moderator posts again under the new key; the owner reads it, the kicked member not');
    // A deleted message takes no edit, reaction, vote or pin: refused before it goes, and dropped on receipt (an app that
    // had not seen the delete): the removed text never comes back, its author is not told of a reaction.
    const del = await G2.send({ ...M.o, group: 'mods', text: 'gone soon' });
    await G2.sync(A.o);
    await G2.remove({ ...M.o, group: 'mods', re: del.mid });
    await G2.sync(A.o);
    const refused = [await failure(() => G2.edit({ ...A.o, group: 'mods', re: del.mid, text: 'back again' })), await failure(() => G2.react({ ...A.o, group: 'mods', re: del.mid, emoji: '👍' })),
      await failure(() => G2.pin({ ...A.o, group: 'mods', re: del.mid }))];
    ok(refused.every((x) => x === 'group_message'), `an edit, a reaction, a pin of a deleted message: refused, group_message (${refused})`);
    const fm = JSON.parse(readFileSync(M.o.file, 'utf8')), hm = Object.values(fm.groups).find((x) => x.name === 'mods').history.find((x) => x.mid === del.mid);
    delete hm.deleted; hm.text = 'gone soon'; writeFileSync(M.o.file, JSON.stringify(fm));
    await G2.edit({ ...M.o, group: 'mods', re: del.mid, text: 'the removed text again' });
    await G2.react({ ...M.o, group: 'mods', re: del.mid, emoji: '👍' });
    await G2.pin({ ...M.o, group: 'mods', re: del.mid });
    const sd = await G2.sync(A.o), ad = G2.show({ ...A.o, group: 'mods' }), it = ad.messages.find((x) => x.mid === del.mid);
    ok(it?.deleted === true && it.text === undefined && Object.keys(it.reactions ?? {}).length === 0 && !ad.group.pins.includes(del.mid) && !JSON.stringify(sd.items).includes('the removed text again'),
      'an edit, a reaction and a pin of a deleted message from an app that missed the delete: dropped on receipt', JSON.stringify([it, ad.group.pins, sd.items]));
  }
} finally {
  for (const r of Object.values(R)) await r.close?.();
}
for (const f of fails) console.log('FAIL ' + f);
console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
