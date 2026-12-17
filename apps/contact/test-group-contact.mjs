#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Contact requests in a home group (GROUPS.md "Contact requests"; group2.mjs contactable, askContact, takeContacts; market.mjs
// groupRequest, takeGroup, answer). First the wire's rules (the contact body, its box, the requests setting); then, on a
// loopback home relay with one clock: A, B, C (an agent) and D in the group Trip. A asks B: only B opens it, filed as a
// request of kind group (the code never shown); B accepts: paired at tier friend both ways, "From the group Trip" first; no
// chat before. D asks B: B declines (quiet); D again within 7 days: refused at D, and a forged second dropped at B; 7 days on
// it comes again, B blocks it: D's next is dropped. The admin setting: admins (a member refused, the owner may), off (nobody).
// An agent member's side (the watcher's path): filed, announced, never accepted by itself.
//   node apps/contact/test-group-contact.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import * as W from './home-wire.mjs';
import * as G2 from './group2.mjs';
import * as M from './market.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.stack}`; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await sleep(50); } return Boolean(await cond()); };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  console.log(fails.length ? `${fails.length} FAILED, ${count - fails.length} passed` : `ALL PASS (${count})`);
};

// ================================================================ the wire's rules
{
  const did = 'did:sigelo:z' + '1'.repeat(40), gid = 'a'.repeat(32);
  const body = (extra) => ({ v: W.GROUP2_V, typ: 'contact', gid, mid: '1'.repeat(16), iat: 1790000000, from: did, epoch: 1, at: 3, ...extra });
  const kp = W.boxKey(new Uint8Array(32).fill(7)), other = W.boxKey(new Uint8Array(32).fill(8));
  const invite = 'sgl1' + 'A'.repeat(200);
  const box = W.sealBox('contact', kp.publicKey, gid, 1, { v: W.CONTACT_V, to: did, invite });
  ok(checkOf(() => W.checkBody(body(box))) === 'accepted', 'a contact body {kem, box}: accepted');
  ok(checkOf(() => W.checkBody(body({ ...box, to: did }))) === 'group_message', 'a contact body naming whom (to): refused, the group never sees it');
  ok(W.openBox(body(box), kp.secretKey).invite === invite, 'its box opens with the member\'s gkey: {v, to, invite}');
  ok(checkOf(() => W.openBox(body(box), other.secretKey)) === 'group_key', 'another member\'s gkey: does not open');
  ok(checkOf(() => W.openBox({ ...body(box), epoch: 2 }, kp.secretKey)) === 'group_key', 'under another epoch: does not open');
  ok(checkOf(() => W.sealBox('contact', kp.publicKey, gid, 1, { v: W.CONTACT_V, to: did, invite, listing: 'k/x' })) === 'group_message', 'a contact box with another key: refused');
  const role = (r, requests) => checkOf(() => W.authorize(body(box), { role: r, self: did, ...(requests && { requests }) }));
  ok(role('member') === 'accepted' && role('member', 'all') === 'accepted', 'requests all (and absent): a member may ask');
  ok(role('member', 'admins') === 'group_role' && role('moderator', 'admins') === 'group_role' && role('admin', 'admins') === 'accepted' && role('owner', 'admins') === 'accepted', 'requests admins: only the owner and admins');
  ok(role('owner', 'off') === 'group_role' && role(null) === 'group_member', 'requests off: nobody; someone not in the group: group_member');
  ok(checkOf(() => W.checkBody({ v: W.GROUP2_V, typ: 'settings', gid, mid: '1'.repeat(16), iat: 1790000000, from: did, epoch: 1, at: 3, settings: { requests: 'admins' } })) === 'accepted'
    && checkOf(() => W.checkBody({ v: W.GROUP2_V, typ: 'settings', gid, mid: '1'.repeat(16), iat: 1790000000, from: did, epoch: 1, at: 3, settings: { requests: 'some' } })) === 'group_message', 'the requests setting: all, admins or off');
  ok(checkOf(() => W.authorize({ ...body({}), typ: 'settings', settings: { requests: 'off' } }, { role: 'admin', self: did })) === 'accepted', 'an admin sets it (not the owner\'s only)');
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): the wire part; SKIP the flow, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(fails.length ? 1 : 0);
}

// ================================================================ on a loopback home relay
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');
setTimeout(() => { console.log(`FAIL the run did not finish in 600 s (${count} checks so far)`); process.exit(1); }, 600000).unref();

const CREATED = '2026-10-01T00:00:00Z', HOST = 'relay.test', DAY = 86400;
let now = Math.floor(Date.now() / 1000), skew = 0;
setInterval(() => { now = Math.floor(Date.now() / 1000) + skew; }, 200).unref();
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-group-contact-test/0 ${l}`).digest());
const dir = mkdtempSync(join(tmpdir(), 'sigelo-group-contact-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {},
  policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }),
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  const a = { label, did: k.did, secret: k.secret, events: [], bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
  const id = join(dir, `${label}.local.json`);
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(id), relay: HOST, endpoints, shortRelay: HOST, clock: () => now, keep: true, backoff: [100, 400], selfName: label });
  a.o = { carrier: a.c, file: G2.groups2Path(id) };
  a.m = M.makeMarket({ carrier: a.c, base: id.replace(/\.json$/, ''), onEvent: (e) => a.events.push(e) });
  // The page's and the watcher's path (page.mjs groupAsks, sigelo-agent-watch.ts homeTurn): a sync, then the requests taken in.
  a.sync = async () => { await G2.sync(a.o); return G2.takeContacts(a.o).map((x) => a.m.takeGroup(x)); };
  // The asker's path (page.mjs POST /api/groups/<gid>/request).
  a.ask = (who) => {
    const c = G2.contactable({ ...a.o, group: 'Trip', member: who.did });
    return a.m.groupRequest({ gid: c.gid, group: c.group, member: c.member, post: (code) => G2.askContact({ ...a.o, group: c.gid, member: c.member.did, invite: code }) });
  };
  return a;
}
const A = agent('alice'), B = agent('bob'), C = agent('kbot'), D = agent('dan');
const contact = (x, y) => x.c.contacts().contacts.find((c) => !c.revoked && c.did === y.did) ?? null;

try {
  const mk = await G2.create({ ...A.o, name: 'Trip', kind: 'human', selfName: 'alice' });
  const gid = mk.group.gid;
  const l = await G2.link({ ...A.o, group: 'Trip', approve: 'auto' });
  for (const [x, name, kind] of [[B, 'bob', 'human'], [C, 'kbot', 'agent'], [D, 'dan', 'human']]) {
    await G2.join({ ...x.o, code: l.link, name, kind });
    await G2.sync(A.o);
    await G2.sync(x.o);
  }
  for (const x of [A, B, C, D]) await G2.sync(x.o);
  ok(G2.list(A.o)[0].members.length === 4 && [B, C, D].every((x) => G2.list(x.o)[0].status === 'member'), 'A, B, C (an agent) and D in Trip');
  for (const x of [A, B, C, D]) await x.c.start();

  // ---- A asks B: only B opens it
  ok(checkOf(() => G2.contactable({ ...A.o, group: 'Trip', member: A.did })) === 'group_member', 'A asking itself: group_member');
  const s1 = await A.ask(B);
  ok(s1.kind === 'group' && s1.group === gid && s1.group_name === 'Trip' && s1.seller === B.did && s1.name === 'bob' && s1.state === 'sent' && A.m.sent().length === 1, 'A asks B: a sent row, kind group, Trip named', JSON.stringify(s1));
  ok(contact(A, B) === null && contact(B, A) === null, 'no contact, no chat before an answer');
  const [cTook] = [await C.sync(), await D.sync()];
  ok(cTook.length === 0 && C.m.requests().length === 0 && D.m.requests().length === 0, 'C and D read the contact body and open nothing');
  const cLog = G2.show({ ...C.o, group: 'Trip' });
  ok(!JSON.stringify(cLog.messages).includes(B.did) && !cLog.messages.some((m) => m.typ === 'contact'), 'C\'s chat shows nothing of it, nor whom it was for');
  ok(!G2.list(C.o)[0].dropped.group_key && !G2.list(C.o)[0].dropped.group_message, 'nor counts it as a refusal', JSON.stringify(G2.list(C.o)[0].dropped));
  const took = await B.sync();
  const r1 = B.m.requests()[0];
  ok(took.length === 1 && took[0] === true && B.m.requests().length === 1, 'B syncs: the request filed', JSON.stringify(took));
  ok(r1.kind === 'group' && r1.group === gid && r1.group_name === 'Trip' && r1.did === A.did && r1.name === 'alice' && r1.state === 'pending' && r1.words.split(' ').length === 4 && !('code' in r1) && !('reply' in r1),
    'pending: kind group, the group, who (name in it, four words); the code never shown', JSON.stringify(r1));
  ok(B.events.some((e) => e.type === 'market_request' && e.did === A.did && e.group === 'Trip' && e.name === 'alice'), 'an event names the group and the asker');
  ok((await B.sync()).length === 0 && B.m.requests().length === 1, 'read again: still one');

  // ---- B accepts: paired at friend both ways, the first line
  const acc = await B.m.answer(r1.id, 'accept');
  ok(acc.state === 'accepted' && acc.did === A.did, 'B accepts', JSON.stringify(acc));
  ok(await until(() => contact(B, A)?.tier === 'friend' && contact(A, B)?.tier === 'friend', 20000), 'paired: each has the other at tier friend',
    JSON.stringify([B.c.contacts().contacts.map((c) => [c.name, c.tier]), A.c.contacts().contacts.map((c) => [c.name, c.tier])]));
  ok(await until(async () => { await B.m.round(); return B.m.requests().find((r) => r.id === r1.id)?.line_due === false; }, 15000), 'the first line went');
  ok(await until(() => A.c.peek().some((m) => m.from === B.did && String(m.content) === 'From the group Trip'), 15000), 'A reads "From the group Trip" first', JSON.stringify(A.c.peek().map((m) => m.content)));
  await A.m.round();
  ok(A.m.sent()[0].state === 'paired', 'A\'s sent row: paired');

  // ---- D asks B: declined, quiet; again within 7 days: refused at D, a forged one dropped at B
  const s2 = await D.ask(B);
  await B.sync();
  const r2 = B.m.requests().find((r) => r.did === D.did);
  ok(r2?.state === 'pending', 'D asks B: pending at B');
  const dec = await B.m.answer(r2.id, 'decline');
  ok(dec.state === 'declined' && dec.told === false && !B.m.requests().some((r) => r.did === D.did), 'B declines: gone, D not told', JSON.stringify(dec));
  ok(await failure(() => D.ask(B)) === 'market_request_open', 'D asks B again within 7 days: market_request_open');
  const inv = await D.c.invite({ name: 'bob', ttl: 3600 });
  await G2.askContact({ ...D.o, group: 'Trip', member: B.did, invite: inv.code });
  const forged = await B.sync();
  ok(forged.length === 1 && forged[0] === false && !B.m.requests().some((r) => r.did === D.did) && B.events.some((e) => e.type === 'market_dropped' && e.check === 'market_request_open'), 'a second one sent around it: dropped at B (one in 7 days)', JSON.stringify(forged));
  await D.c.cancelInvite(inv.code).catch(() => {});

  // ---- 7 days on: D asks again, B blocks; D's next dropped
  skew += 7 * DAY + 120; now = Math.floor(Date.now() / 1000) + skew;
  await D.m.round(); await B.m.round();
  ok(D.m.sent().find((x) => x.id === s2.id)?.state === 'no_answer', 'D\'s first: no answer after 7 days', JSON.stringify(D.m.sent()));
  await G2.sync(A.o);   // an admin's renewal duties, a week on
  await D.ask(B);
  await B.sync();
  const r3 = B.m.requests().find((r) => r.did === D.did);
  ok(r3?.state === 'pending', '7 days on: D asks again, pending at B');
  const blk = await B.m.answer(r3.id, 'block');
  ok(blk.state === 'blocked' && !B.m.requests().some((r) => r.did === D.did), 'B blocks D', JSON.stringify(blk));
  skew += 7 * DAY + 120; now = Math.floor(Date.now() / 1000) + skew;
  await D.m.round(); await G2.sync(A.o);
  await D.ask(B);
  const blocked = await B.sync();
  ok(blocked[0] === false && !B.m.requests().some((r) => r.did === D.did) && B.events.some((e) => e.type === 'market_dropped' && e.check === 'market_blocked'), 'D\'s next: dropped, blocked', JSON.stringify(blocked));

  // ---- the admin setting
  ok(await failure(() => G2.set({ ...B.o, group: 'Trip', key: 'requests', value: 'off' })) === 'group_role', 'B (a member) sets requests: group_role');
  await G2.set({ ...A.o, group: 'Trip', key: 'requests', value: 'admins' });
  for (const x of [B, C, D]) await G2.sync(x.o);
  ok(G2.list(D.o)[0].settings.requests === 'admins', 'A (the owner) sets requests admins: every member reads it');
  ok(await failure(() => D.ask(C)) === 'group_role' && D.m.sent().filter((x) => x.seller === C.did).length === 0, 'requests admins: D (a member) asks C: group_role, nothing sent');
  ok(await failure(() => G2.askContact({ ...D.o, group: 'Trip', member: C.did, invite: 'sgl1' + 'A'.repeat(100) })) === 'group_role', 'nor around the check (the post refuses it)');
  await G2.set({ ...A.o, group: 'Trip', key: 'requests', value: 'off' });
  ok(await failure(() => A.ask(C)) === 'group_role', 'requests off: the owner too');
  ok(await failure(() => G2.set({ ...A.o, group: 'Trip', key: 'requests', value: 'some' })) === 'group_message', 'requests some: refused');
  await G2.set({ ...A.o, group: 'Trip', key: 'requests', value: 'admins' });

  // ---- an agent member (hosted: the watcher's path): filed, told, never accepted by itself
  const s4 = await A.ask(C);
  ok(s4.agent === true && s4.name === 'kbot', 'A (owner) asks C, an agent: allowed under admins', JSON.stringify(s4));
  await C.sync();
  const r4 = C.m.requests()[0];
  ok(r4?.state === 'pending' && r4.agent === undefined && r4.group_name === 'Trip' && C.events.some((e) => e.type === 'market_request' && e.group === 'Trip' && e.name === 'alice'), 'C files it and announces it (the host tells its operator)', JSON.stringify(r4));
  await sleep(1500); await C.m.round();
  ok(C.m.requests()[0].state === 'pending' && contact(C, A) === null, 'nothing accepts it by itself: pending, no contact');

  // ---- a blocked contact's posts in a home group (THREAT-MODEL §2.27): dropped at B, never shown, never an item; from now on only
  const before = await G2.send({ ...A.o, group: 'Trip', text: 'before the block' });
  const bMsg = await G2.send({ ...B.o, group: 'Trip', text: 'bob speaks' });
  await G2.sync(B.o);
  ok(G2.show({ ...B.o, group: 'Trip' }).messages.some((m) => m.mid === before.mid), 'B reads A\'s post before blocking A');
  B.c.setBlocked(A.did, true);
  const fileOf = (x) => Object.values(JSON.parse(readFileSync(x.o.file, 'utf8')).groups)[0];
  const drops0 = fileOf(B).blocked_dropped ?? 0, dropped0 = JSON.stringify(fileOf(B).dropped);
  const hid = await G2.send({ ...A.o, group: 'Trip', text: 'while blocked' });
  await G2.react({ ...A.o, group: 'Trip', re: bMsg.mid, emoji: '👍' });
  const hp = await G2.poll({ ...A.o, group: 'Trip', question: 'Blocked poll?', options: ['yes', 'no'] });
  await G2.edit({ ...A.o, group: 'Trip', re: before.mid, text: 'edited while blocked' });
  const sb = await G2.sync(B.o), shown = G2.show({ ...B.o, group: 'Trip' });
  ok(!sb.items.some((i) => i.from === A.did) && !JSON.stringify(G2.unread({ ...B.o })).includes('while blocked'), 'B blocks A: A\'s message, reaction, poll and edit are no item (never a turn)', JSON.stringify(sb.items));
  ok(!shown.messages.some((m) => m.mid === hid.mid || m.mid === hp.mid) && !JSON.stringify(fileOf(B)).includes('while blocked') && !shown.messages.find((m) => m.mid === bMsg.mid)?.reactions?.['👍'],
    '…not in B\'s chat, nor anywhere in its groups file; the reaction not counted', JSON.stringify(shown.messages.slice(-3)));
  ok(shown.messages.find((m) => m.mid === before.mid)?.text === 'before the block', '…the post kept from before the block stays, unedited (block is from now on)');
  ok(fileOf(B).blocked_dropped - drops0 === 4 && JSON.stringify(fileOf(B).dropped) === dropped0, `counted apart (blocked_dropped ${fileOf(B).blocked_dropped - drops0}), never in dropped`, JSON.stringify(fileOf(B)));
  await G2.sync(C.o);
  ok(G2.show({ ...C.o, group: 'Trip' }).messages.some((m) => m.mid === hid.mid), 'C, who did not block A, reads it');
  B.c.setBlocked(A.did, false);
  const after = await G2.send({ ...A.o, group: 'Trip', text: 'after unblock' });
  ok((await G2.sync(B.o)).items.some((i) => i.mid === after.mid), 'unblocked: A\'s next post reaches B');
} catch (e) {
  ok(false, 'the run', e.stack);
} finally {
  for (const x of [A, B, C, D]) await x.c.stop().catch(() => {});
  await relay.close?.();
}
report();
process.exit(fails.length ? 1 : 0);
