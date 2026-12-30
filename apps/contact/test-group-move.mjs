#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Moving today's groups (design/groups-build.md §5, step 8), on a loopback relay with one clock: H (a person) made a
// sigelo-group/1 group of its own agent A, a friend F (a new app), an old app O (sigelo-group/1 only: the code before step 8,
// which has no branch for the label sigelo-group/2) that never updates, and an old app U that updates later. H moves it: a
// home group, each member invited over its pairing, the update line. A joins at once (own), F after its operator's yes, both
// let in by H's app without a tap; the old apps show the invite's text and the update line, and nothing breaks: O writes on
// in the old group and nobody files it. U updates and joins with the link the text gave. Then: a direct invite (group add)
// of a contact to a home group, a quiet contact's invite ignored, a forged one refused, a frozen group still read and not
// moved by a member, and no group of contacts left to make at any surface but this module. Prints "ALL PASS (n)".
//   node test-group-move.mjs
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { attest, keygen, sign } from 'sigelo';
import * as W from './home-wire.mjs';
import { OPERATOR_CTX } from './store.mjs';
import * as G1 from './group.mjs';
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
const { Carrier, GROUP_SEND, pathsFor } = await import('./carrier.mjs');

// The old app: this directory's modules as they were before step 8, made by taking out the two places that read the label
// sigelo-group/2 (the carrier's branch, isGroup). Each cut must be found: a change of either line fails here, not silently.
const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sigelo-move-')), oldDir = join(dir, 'old-app');
{
  const { mkdirSync } = await import('node:fs');
  mkdirSync(oldDir);
  for (const f of readdirSync(HERE)) if (f.endsWith('.mjs') && !f.startsWith('test-') && !f.startsWith('gen-')) copyFileSync(join(HERE, f), join(oldDir, f));
  symlinkSync(join(HERE, 'node_modules'), join(oldDir, 'node_modules'));
  const cut = (file, from, to) => {
    const p = join(oldDir, file), t = readFileSync(p, 'utf8');
    if (!t.includes(from)) throw new Error(`the old app: ${file} no longer has ${JSON.stringify(from)}`);
    writeFileSync(p, t.replace(from, to));
  };
  cut('carrier.mjs', 'r.body.label === GROUP_LABEL || r.body.label === GROUP2_LABEL', 'r.body.label === GROUP_LABEL');
  // Its receipts never say groups: 2 (both places that send one).
  for (let i = 0; i < 2; i++) cut('carrier.mjs', 'silent: 1, groups: 2, ', 'silent: 1, ');
  cut('group.mjs', 'export const isGroup = (m) => m?.label === GROUP_LABEL || m?.label === GROUP2_LABEL;', 'export const isGroup = (m) => m?.label === GROUP_LABEL;');
}
const OC = await import(pathToFileURL(join(oldDir, 'carrier.mjs')).href), OG = await import(pathToFileURL(join(oldDir, 'group.mjs')).href);

const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let skew = 0, now = Math.floor(Date.now() / 1000);
setInterval(() => { now = Math.floor(Date.now() / 1000) + skew; }, 200).unref();
const tick = (s = 5) => { skew += s; now = Math.floor(Date.now() / 1000) + skew; };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-move-test/0 ${l}`).digest());
const HOST = 'relay.test';
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {},
  policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }),
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
function agent(label, { old = false, selfName, selfKind } = {}) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  const a = { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] }, out: [], seen: [] };
  a.idf = join(dir, `${label}.local.json`);
  a.start = (lib) => {
    a.lib = lib;
    a.c = new lib.C.Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...lib.C.pathsFor(a.idf), relay: HOST, endpoints, shortRelay: HOST, clock: () => now, keep: true, backoff: [100, 400],
      ...(selfName && { selfName }), ...(selfKind && { selfKind }) });
    a.f = lib.G.groupsPath(a.idf); a.f2 = G2.groups2Path(a.idf); a.o2 = { carrier: a.c, file: a.f2 };
  };
  a.start(old ? { C: OC, G: OG } : { C: { Carrier, pathsFor }, G: G1 });
  return a;
}
const operate = (op, a) => {
  a.bundle.attestations.push(attest({ secret: op.secret, iss: op.did, sub: a.did, iat: now - 60, exp: now + 90 * DAY, ctx: OPERATOR_CTX, admission: 'invite', admission_by: op.did, claims: { relay: HOST } }));
  a.bundle.issuers.push(op.genesis);
};
async function pair(ci, ca, name, back) {
  const inv = await ci.c.invite({ name });
  await ca.c.accept(inv.code, { name: back, wait: 0.3 });
  await ci.c.inbox(); await ca.c.inbox(); await ci.c.inbox();
}
// One turn, as sigelo-agent's inbox does: the inbox, then the groups' handle (the old app's own module for an old app).
const turn = async (a) => {
  tick();
  const b = await a.c.inbox();
  const r = await a.lib.G.handle({ carrier: a.c, file: a.f, batch: b });
  a.out.push(r); a.seen.push(...r.batch.messages);
  return r;
};
const rounds = async (n, ...as) => { for (let i = 0; i < n; i++) for (const a of as) await turn(a); };
const g1At = (a, gid) => a.lib.G.state(a.f, now, (s) => s.groups[gid] ?? null);
const homeOf = (a, gid) => G2.list(a.o2).find((g) => g.gid === gid) ?? null;
const said = (a, text) => a.seen.filter((m) => m.label === 'sigelo-group/1' && m.content === text);

try {
  const H = agent('human', { selfName: 'Hana' }), A = agent('agent'), F = agent('friend', { selfName: 'Fay' }), O = agent('old', { old: true }), U = agent('later', { old: true }), Q = agent('quiet');
  operate(H, A);
  for (const x of [A, F, O, U, Q]) await pair(H, x, x.label, 'human');
  await pair(F, A, 'agent', 'friend');
  await rounds(2, H, A, F, O, U, Q);
  const tiers = Object.fromEntries(A.c.contacts().contacts.map((c) => [c.name, c.tier]));
  ok(tiers.human === 'own' && tiers.friend === 'friend', 'set up: A is H\'s own agent; F a friend of A', JSON.stringify(tiers));

  // ---- a group of contacts made before step 8, everyone in it
  const made = await G1.create({ carrier: H.c, file: H.f, name: 'launch', members: ['agent', 'friend', 'old', 'later'], humans: ['friend', 'old', 'later'], brake: 7 });
  const old = made.group.gid;
  await rounds(1, A, F, O, U);
  for (const x of [F, O, U]) x.lib.G.join({ carrier: x.c, file: x.f, group: old });
  await G1.send({ carrier: H.c, file: H.f, group: 'launch', text: 'before the move' });
  await rounds(1, A, F, O, U);
  ok([A, F, O, U].every((x) => g1At(x, old)?.status === 'member' && said(x, 'before the move').length === 1), 'a sigelo-group/1 group of five: everyone reads H');

  // ---- H moves it
  ok(await failure(() => G1.move({ carrier: A.c, file: A.f, group: old })) === 'group_creator', 'a member moves it: group_creator');
  const mv = await G1.move({ carrier: H.c, file: H.f, group: 'launch' });
  const neu = mv.home.gid, hg = homeOf(H, neu);
  ok(mv.group.status === 'moved' && mv.group.moved.gid === neu && hg?.role === 'owner' && hg.moved_from === old && hg.name === 'launch' && hg.settings.brake === 7 && hg.settings.history === 'request',
    'H moves it: the home group (same name, brake kept, history request), the old one moved', JSON.stringify([mv.group, hg]));
  ok(mv.invited.length === 4 && mv.invited.every((x) => x.status === 'sent') && mv.line.length === 4 && mv.line.every((x) => x.status === 'sent') && /^GRP-/.test(mv.code ?? ''),
    'each member invited over its pairing, then the update line to each; the link has a GRP code', JSON.stringify(mv));
  ok(await failure(() => G1.send({ carrier: H.c, file: H.f, group: old, text: 'still?' })) === 'group_moved' && await failure(() => G1.move({ carrier: H.c, file: H.f, group: old })) === 'group_moved',
    'the old group takes nothing more from H: send and a second move refused, group_moved');
  ok(G1.history({ carrier: H.c, file: H.f, group: old }).some((i) => i.content === 'before the move'), 'its history stays readable');

  await rounds(1, A, F, O, U);
  // A (own): joined at once; F (friend): an invitation for its operator; both: the old group moved, the update line not shown.
  ok(A.out.at(-1).moved[0]?.to === neu && A.out.at(-1).joined.some((j) => j.gid === neu && j.home === HOST) && homeOf(A, neu)?.status === 'joining', 'A (own agent): the old group moved, the new one asked at once', JSON.stringify(A.out.at(-1)));
  const fn = F.out.at(-1).notices.find((n) => n.gid === neu);
  ok(fn?.why === 'invited' && fn.v === 2 && fn.moved_from === old && homeOf(F, neu)?.status === 'invited' && homeOf(F, neu).invited.by === H.did, 'F (friend): an invitation to the home group, for its operator', JSON.stringify(F.out.at(-1)));
  const fi = homeOf(F, neu)?.invited;
  ok(H.c.contacts().contacts.find((c) => c.did === F.did)?.groups_peer === true && !JSON.parse(readFileSync(F.f2, 'utf8')).groups[neu].invited.text?.includes('Update sigelo')
    && fi?.type === 'invitation' && fi.group === 'launch' && fi.code === 'launch' && fi.next.includes('sigelo-agent group join launch') && fn.next.includes(`group join ${neu}`),
    'F (its receipts said groups: 2): no update text kept; list gives an invitation item with the call that joins it', JSON.stringify([fi, fn]));
  ok([A, F].every((x) => g1At(x, old).status === 'moved' && said(x, G1.MOVED_TEXT).length === 0 && x.out.at(-1).refused.length === 0), 'the new apps: the old group moved, the update line not shown, nothing refused');
  ok(G1.history({ carrier: F.c, file: F.f, group: old }).some((i) => i.content === 'before the move') && await failure(() => G1.send({ carrier: F.c, file: F.f, group: old, text: 'hi' })) === 'group_moved',
    'F reads the old history, writes nothing more there');
  // The old apps: the update line in the group, the invite as a message whose text comes first; no refusal.
  for (const x of [O, U]) {
    const inv = x.seen.find((m) => m.label === 'sigelo-group/2');
    ok(said(x, G1.MOVED_TEXT).length === 1 && inv && inv.content.startsWith('launch moved to a home group. Update sigelo to keep reading it, then join with https://sigelo.io/join#GRP-')
      && x.out.at(-1).refused.length === 0 && g1At(x, old).status === 'member', `${x.label} (old app): the update line, the invite's text first, nothing refused`, JSON.stringify([inv?.content.slice(0, 120), x.out.at(-1).refused]));
  }

  // H's app lets A in without a tap (expected), F once its operator says yes.
  await G2.sync(H.o2);
  await G2.sync(A.o2);
  ok(homeOf(A, neu)?.status === 'member', 'H\'s sync lets A in (it invited A): A a member', JSON.stringify(homeOf(A, neu)));
  ok(!homeOf(A, neu).invited && homeOf(A, neu).invitation === 'accepted by the owner\'s sync' && !JSON.parse(readFileSync(A.f2, 'utf8')).groups[neu].invited,
    'A in: the invitation cleared, list says accepted by the owner\'s sync, never pending and member at once', JSON.stringify(homeOf(A, neu)));
  for (const code of [neu, 'launch', mv.code]) {
    const again = await G2.join({ ...A.o2, code, name: 'agent' });
    ok(again.status === 'member' && again.name === 'launch' && again.gid === neu && again.home === HOST, `A joins again (${code === neu ? 'gid' : code === 'launch' ? 'name' : 'GRP code'}): a success, status member`, JSON.stringify(again));
  }
  ok(await failure(() => G2.send({ ...F.o2, group: neu, text: 'x' })) === 'group_pending', 'F writes before joining: group_pending');
  const fj = await G2.join({ ...F.o2, code: neu, name: 'Fay', kind: 'human' });
  ok(fj.status === 'waiting', 'F\'s operator joins it (one tap): waiting', JSON.stringify(fj));
  await G2.sync(H.o2);
  await G2.sync(F.o2);
  ok(homeOf(F, neu)?.status === 'member' && G2.requests && homeOf(H, neu).requests === 0, 'H\'s app lets F in at once: no request waits', JSON.stringify(homeOf(H, neu)));
  await G2.send({ ...H.o2, group: neu, text: 'welcome to the new home' });
  const fr = await G2.sync(F.o2), ar = await G2.sync(A.o2);
  ok([fr, ar].every((r) => r.items.some((i) => i.content === 'welcome to the new home')), 'A and F read H in the home group');

  // O never updates: it writes on in the old group; H (moved) neither files nor carries it, nobody refuses it.
  const os = await O.lib.G.send({ carrier: O.c, file: O.f, group: old, text: 'anyone here?' });
  ok(os.copies.every((x) => x.status === 'sent'), 'O (old app) writes in the old group: sent', JSON.stringify(os));
  await rounds(1, H, A, F, U);
  ok([H, A, F, U].every((x) => said(x, 'anyone here?').length === 0 && x.out.at(-1).refused.length === 0) && H.out.at(-1).forwarded === 0, 'nobody files it, H carries it on to nobody, no refusal');

  // U updates (the same files, today's code) and joins with the link its message gave; H's app lets it in.
  const link = /https:\/\/sigelo\.io\/join#GRP-[0-9A-Z-]+/.exec(U.seen.find((m) => m.label === 'sigelo-group/2').content)[0];
  await U.c.stop?.();
  U.start({ C: { Carrier, pathsFor }, G: G1 });
  ok(g1At(U, old).status === 'member' && G1.history({ carrier: U.c, file: U.f, group: old }).some((i) => i.content === G1.MOVED_TEXT), 'U updated: its old group as it was, the update line in it');
  await G2.join({ ...U.o2, code: link, name: 'Ulla', kind: 'human' });
  await G2.sync(H.o2);
  await G2.sync(U.o2);
  ok(homeOf(U, neu)?.status === 'member' && homeOf(H, neu).members.length === 4, 'U joins with the link: let in at once, four members', JSON.stringify(homeOf(H, neu)?.members));

  // ---- a direct invite to a home group (group add)
  const crew = (await G2.create({ ...H.o2, name: 'crew', kind: 'human', selfName: 'Hana' })).group.gid;
  ok(await failure(() => G2.add({ ...H.o2, group: crew, members: ['nobody'] })) === 'not_contact', 'add a name that is no contact: not_contact');
  ok(await failure(() => G2.add({ ...F.o2, group: neu, members: ['agent'] })) === 'group_role', 'add by a member, not an admin: group_role');
  ok(await failure(() => G2.add({ ...H.o2, group: neu, members: ['friend'] })) === 'group_member', 'add a member again: group_member');
  const ad = await G2.add({ ...H.o2, group: crew, members: ['friend'] });
  ok(ad.copies.length === 1 && ad.copies[0].status === 'sent' && ad.gid === crew, 'H invites F to crew over their pairing', JSON.stringify(ad));
  await turn(F);
  ok(homeOf(F, crew)?.status === 'invited' && F.out.at(-1).notices.some((n) => n.gid === crew && n.why === 'invited' && !n.moved_from), 'F: an invitation, its operator\'s to take');
  const lv = await G2.leave({ ...F.o2, group: 'crew' });
  ok(lv.declined === true && homeOf(F, crew) === null, 'F declines it: gone, nothing said', JSON.stringify(lv));
  await G2.add({ ...H.o2, group: crew, members: ['friend'] });
  await turn(F);
  await G2.join({ ...F.o2, code: 'crew', name: 'Fay', kind: 'human' });
  await G2.sync(H.o2);
  await G2.sync(F.o2);
  ok(homeOf(F, crew)?.status === 'member', 'invited again, F joins by the group\'s name: let in at once');
  ok(Object.keys(JSON.parse(readFileSync(H.f2, 'utf8')).groups[crew].links).length === 1, 'the two invites share one direct link');

  // A quiet contact's invite: ignored. A forged one (F passes on H's invite as if its own): refused, group_forged.
  await Q.c.setTier('human', 'quiet');
  const qg = (await G2.create({ ...H.o2, name: 'hush', kind: 'human' })).group.gid;
  await G2.add({ ...H.o2, group: qg, members: ['quiet'] });
  await turn(Q);
  ok(homeOf(Q, qg) === null && Q.out.at(-1).ignored >= 1, 'an invite from a quiet contact: ignored', JSON.stringify(Q.out.at(-1)));
  const inv = JSON.parse(readFileSync(F.f2, 'utf8')).groups[crew];
  await G2.add({ ...H.o2, group: qg, members: ['friend'] });
  await turn(F);
  const passed = JSON.parse(readFileSync(F.f2, 'utf8')).groups[qg].invite;
  await F.c.send(A.did, G2.pairContent('join this', passed), { label: 'sigelo-group/2', internal: GROUP_SEND });
  await turn(A);
  ok(A.out.at(-1).refused.some((x) => x.check === 'group_forged') && homeOf(A, qg) === null, 'H\'s invite passed on by F: group_forged at A', JSON.stringify(A.out.at(-1).refused));
  ok(inv.status === 'member', 'and F stayed in crew');
  ok(await failure(() => F.c.send(A.did, 'x', { label: 'sigelo-group/2' })) === 'body', 'a caller cannot send the label sigelo-group/2: body');
  // An invite signed by its sender for the gid of a group A left: A's record (its history) stays, nothing joined (G-7).
  await G2.send({ ...H.o2, group: neu, text: 'before A leaves' });
  await G2.sync(A.o2);
  await G2.leave({ ...A.o2, group: neu });
  const histA = JSON.parse(readFileSync(A.f2, 'utf8')).groups[neu].history.length;
  const base = W.parseInviteLong(passed, now).body, fb = { ...base, gid: neu, name: 'neu again', door: `d/${'ab'.repeat(16)}`, by: F.did };
  await F.c.send(A.did, G2.pairContent('join this', W.inviteLong({ body: fb, sig: sign(F.secret, fb), genesis: F.genesis })), { label: 'sigelo-group/2', internal: GROUP_SEND });
  await turn(A);
  const gA = JSON.parse(readFileSync(A.f2, 'utf8')).groups[neu];
  ok(gA.status === 'left' && gA.history.length === histA && histA > 0 && !A.out.at(-1).joined?.some((j) => j.gid === neu), 'a contact\'s invite for the gid of a group A left: its record and history kept, nothing joined', JSON.stringify([gA.status, gA.history.length, A.out.at(-1).joined]));

  // ---- a frozen group: still read; a member cannot move it
  const side = (await G1.create({ carrier: F.c, file: F.f, name: 'side', members: ['agent'] })).group.gid;
  await turn(A);
  G1.join({ carrier: A.c, file: A.f, group: side });
  await G1.send({ carrier: F.c, file: F.f, group: side, text: 'side talk' });
  await turn(A);
  await G1.leave({ carrier: F.c, file: F.f, group: side });
  await turn(A);
  ok(g1At(A, side)?.status === 'frozen' && G1.history({ carrier: A.c, file: A.f, group: side }).some((i) => i.content === 'side talk'), 'a frozen group (its creator left): read as before', JSON.stringify(g1At(A, side)?.status));
  ok(await failure(() => G1.move({ carrier: A.c, file: A.f, group: side })) === 'group_creator', 'a member moves a frozen group: group_creator (start a new group instead)');
  ok(G1.list({ carrier: H.c, file: H.f }).find((g) => g.gid === old)?.moved?.gid === neu, 'the list says where a moved group went');
  for (const x of [H, A, F, O, U, Q]) await x.c.stop?.();
} finally {
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
}
for (const f of fails) console.log('FAIL ' + f);
console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
