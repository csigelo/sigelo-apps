#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Supergroups end to end (design/groups-build.md §3.7, step 9): two loopback relays with one clock; the
// operator of relay.test signs slots (relay/home.mjs `slot issue`) and loads them (`slot <file>`). A (own
// relay relay.test) names its group "community", public and listed; B, a stranger on relay2.test, finds it
// on GET /groups, checks its card offline (pinned to the operator the registry names), joins by its address
// and chats. A names a second group "inner", private: not listed, its card shows the name, about and owner
// only; C (relay2.test) cannot join it by name alone, nor with another group's code, but joins with an
// admin's code. D asks for A's name: home_name. A one-day slot ends: its card is gone, a saved one fails
// offline (group_slot), its name is refused (home_slot). Prints "ALL PASS (n)".
//   node test-super.mjs
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import * as G2 from './group2.mjs';
import { didWords, relayTag } from './short.mjs';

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

const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let skew = 0, now = Math.floor(Date.now() / 1000);
setInterval(() => { now = Math.floor(Date.now() / 1000) + skew; }, 200).unref();
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-super-test/0 ${l}`).digest());
const ident = (label) => keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
const dir = mkdtempSync(join(tmpdir(), 'sigelo-super-'));
const OP = ident('relay operator');
const policy = (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } });
const R = {};
for (const host of ['relay.test', 'relay2.test']) R[host] = await startRelay({ host, db: join(dir, `${host}.db`), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1, log: () => {}, policy,
  ...(host === 'relay.test' && { operator: OP.did }),
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 }, publicFetches: { n: 1000, window: 600 }, pro: () => true } });
const endpoints = Object.fromEntries(Object.entries(R).map(([h, r]) => [h, { mqtt: `mqtt://127.0.0.1:${r.ports.tcp}`, http: `http://127.0.0.1:${r.ports.http}` }]));
function agent(label, relay) {
  const k = ident(label);
  const a = { label, did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(join(dir, `${label}.local.json`)), relay, endpoints, shortRelay: 'relay.test', clock: () => now, keep: true, backoff: [100, 400], registry: false });
  a.o = { carrier: a.c, file: G2.groups2Path(join(dir, `${label}.local.json`)) };
  return a;
}
const A = agent('a', 'relay.test'), B = agent('b', 'relay2.test'), C = agent('c', 'relay2.test'), D = agent('d', 'relay.test');
// The operator's verb (relay/home.mjs): issue on its machine, load beside the running relay.
const opFile = join(dir, 'operator.local.json');
writeFileSync(opFile, JSON.stringify({ secret: Buffer.from(OP.secret).toString('hex'), genesis: OP.genesis, rotations: [] }));
const HOME = join(RELAY_DIR, 'home.mjs');
function sell(owner, name, ...more) {
  const issued = spawnSync(process.execPath, [HOME, 'slot', 'issue', opFile, owner, name, '--members', '50', '--storage-mb', '20', '--retention-days', '30', '--relay', 'relay.test', ...more], { encoding: 'utf8' });
  const file = join(dir, `slot-${name}.json`);
  writeFileSync(file, issued.stdout);
  const loaded = spawnSync(process.execPath, [HOME, 'slot', file], { env: { ...process.env, RELAY_DB: join(dir, 'relay.test.db'), RELAY_HOST: 'relay.test', RELAY_OPERATOR_DID: OP.did }, encoding: 'utf8' });
  return { status: issued.status === 0 && loaded.status === 0, out: `${issued.stderr.trim()} | ${loaded.stdout.trim()}${loaded.stderr.trim()}` };
}
const texts = (r) => r.items.map((i) => i.content);
const httpOf = (h) => endpoints[h].http;

try {
  // ---- a public supergroup, found by name and joined by a stranger on another relay
  const s1 = sell(A.did, 'community');
  ok(s1.status && /slot community@relay\.test/.test(s1.out), `the operator signs the slot "community" for A and loads it at relay.test (${s1.out})`);
  await G2.create({ ...A.o, name: 'Community', kind: 'human', selfName: 'alice' });
  await G2.set({ ...A.o, group: 'Community', key: 'about', value: 'The test community' });
  const nm = await G2.name({ ...A.o, group: 'Community', name: 'community', listed: true, approve: 'auto' });
  ok(nm.address === 'community@relay.test' && nm.link === 'https://sigelo.io/join#community@relay.test' && nm.public && nm.listed && nm.members === 50 && nm.approve === 'auto',
    'A names its group with the slot: community@relay.test, public, listed, 50 members, joins at once', JSON.stringify(nm));
  ok(G2.show({ ...A.o, group: 'Community' }).group.supergroup?.address === 'community@relay.test', 'show: the group says its address');
  const found = await G2.listed({ carrier: B.c, relay: 'relay.test' });
  ok(found.length === 1 && found[0].name === 'community' && found[0].about === 'The test community' && found[0].address === 'community@relay.test' && Object.keys(found[0]).sort().join() === 'about,address,name',
    'B (relay2.test) finds it on GET /groups: name and about only', JSON.stringify(found));
  // The registry names relay.test's operator: the card is pinned to it; another operator there refuses it.
  B.c.registryRelays = async () => [{ tag: relayTag('relay.test'), host: 'relay.test', did: OP.did }];
  const cd = await G2.card({ carrier: B.c, address: 'community@relay.test' });
  ok(cd.public && cd.pinned && cd.operator === OP.did && cd.words === didWords(A.did) && cd.approve === 'auto' && cd.gid && cd.invite === undefined && cd.about === 'The test community',
    'B checks the card offline: the slot by the operator the registry names (pinned), the owner\'s signature; public, joins at once', JSON.stringify(cd));
  B.c.registryRelays = async () => [{ tag: relayTag('relay.test'), host: 'relay.test', did: D.did }];
  ok(await failure(() => G2.card({ carrier: B.c, address: 'community@relay.test' })) === 'group_card', 'a registry naming another operator for relay.test: the card is refused (group_card)');
  B.c.registryRelays = async () => [];
  const loose = await G2.card({ carrier: B.c, address: 'community@relay.test' });
  ok(loose.pinned === false && loose.operator === OP.did && loose.operator_words === didWords(OP.did) && loose.registry_error === undefined, 'a relay the registry does not list: the card checks, pinned false, the operator\'s four words shown');
  B.c.registryRelays = async () => { throw new Error('registry unreachable'); };
  const unread = await G2.card({ carrier: B.c, address: 'community@relay.test' });
  ok(unread.pinned === false && unread.registry_error === 'registry unreachable', 'a registry that could not be read: pinned false, and the card says why (registry_error)', JSON.stringify(unread));
  B.c.registryRelays = async () => [];
  // The address's link on either host (design/domains.md: readers take sigelo.ai and sigelo.io).
  ok(['https://sigelo.io/join#community@relay.test', 'https://sigelo.ai/join#community@relay.test', 'https://sigelo.ai/join.html#Community@relay.test'].every((u) => JSON.stringify(G2.parseAddress(u)) === '{"name":"community","relay":"relay.test"}'),
    'an address\'s link on sigelo.io or sigelo.ai (join or join.html) → the name and relay');
  const jb = await G2.join({ ...B.o, code: 'https://sigelo.ai/join#community@relay.test', name: 'bob', kind: 'agent', operator: OP.did });
  ok(jb.status === 'waiting' && jb.supergroup === 'community@relay.test' && jb.words === didWords(A.did), 'B joins by the address\'s link (sigelo.ai): waiting', JSON.stringify(jb));
  await G2.sync(A.o);
  const sb = await G2.sync(B.o);
  ok(sb.groups[0]?.status === 'member' && sb.groups[0].members.length === 2, 'A\'s sync lets B in at once; B is a member', JSON.stringify(sb.groups[0]));
  await G2.send({ ...B.o, group: 'Community', text: 'hello from relay2' });
  ok(texts(await G2.sync(A.o)).includes('hello from relay2'), 'B writes in the supergroup, A reads it');

  // ---- a private supergroup: not listed, joined only with a code
  ok(sell(A.did, 'inner').status, 'the operator sells A a second slot, "inner"');
  await G2.create({ ...A.o, name: 'Inner', kind: 'human', selfName: 'alice' });
  await G2.set({ ...A.o, group: 'Inner', key: 'about', value: 'Ask the owner' });
  const pn = await G2.name({ ...A.o, group: 'Inner', name: 'inner', public: false, listed: true });
  ok(pn.public === false && pn.listed === false && pn.approve === undefined, 'A names "inner" private: never listed, though asked; no link made', JSON.stringify(pn));
  const after = await G2.listed({ carrier: C.c, relay: 'relay.test' });
  ok(after.map((x) => x.name).join() === 'community', 'GET /groups lists community only', JSON.stringify(after));
  const raw = await (await fetch(`${httpOf('relay.test')}/group/inner`)).json(), rawText = JSON.stringify(raw);
  ok(raw.card.body.invite === null && raw.card.body.avatar === null && raw.card.body.public === false && !/"d\/[0-9a-f]{32}"|door|alice|Inner/.test(rawText) && Object.keys(raw.card.body).sort().join() === 'about,avatar,gid,home,iat,invite,name,owner,public,typ,v',
    'the private card holds no private field: no invite, door or avatar, no member name, not the group\'s own name; name, about and owner (with the slot and chains that prove them)', rawText.slice(0, 400));
  const pc = await G2.card({ carrier: C.c, address: 'inner@relay.test', operator: OP.did });
  ok(pc.public === false && pc.about === 'Ask the owner' && pc.approve === null && pc.words === didWords(A.did), 'C checks the private card: private, its about, the owner\'s words', JSON.stringify(pc));
  ok(await failure(() => G2.join({ ...C.o, code: 'inner@relay.test', operator: OP.did })) === 'group_private', 'C joins inner by name alone: group_private (a code or link from an admin is needed)');
  const other = await G2.link({ ...A.o, group: 'Community', approve: 'admin' });
  ok(await failure(() => G2.join({ ...C.o, code: 'inner@relay.test', with: other.code, operator: OP.did })) === 'group_code', 'C joins inner with community\'s code: group_code (another group)');
  const il = await G2.link({ ...A.o, group: 'Inner', approve: 'admin' });
  const jc = await G2.join({ ...C.o, code: 'inner@relay.test', with: il.code, name: 'carl', operator: OP.did });
  ok(jc.status === 'waiting' && jc.supergroup === 'inner@relay.test' && jc.approve === 'admin', 'C joins inner by name with an admin\'s code: waiting for approval', JSON.stringify(jc));
  await G2.sync(A.o);
  const rq = await G2.requests({ ...A.o, group: 'Inner' });
  await G2.approve({ ...A.o, group: 'Inner', id: rq[0]?.id });
  const sc = await G2.sync(C.o);
  ok(sc.groups.find((g) => g.name === 'Inner')?.status === 'member', 'A approves; C is a member of inner', JSON.stringify(sc.groups));

  // ---- a name taken
  await G2.create({ ...D.o, name: 'Squatter', kind: 'human' });
  ok(await failure(() => G2.name({ ...D.o, group: 'Squatter', name: 'community' })) === 'home_name', 'D names its group "community", A\'s: home_name');
  ok(await failure(() => G2.name({ ...D.o, group: 'Squatter', name: 'nobody' })) === 'home_slot', 'D names its group without a slot: home_slot');
  ok(await failure(() => G2.name({ ...B.o, group: 'Community', name: 'community' })) === 'group_role', 'B, a member, names A\'s group: group_role (the owner only)');

  // ---- a slot expired
  const s3 = sell(A.did, 'brief', '--days', '1');
  await G2.create({ ...A.o, name: 'Brief', kind: 'human' });
  const bn = await G2.name({ ...A.o, group: 'Brief', name: 'brief' });
  const saved = await (await fetch(`${httpOf('relay.test')}/group/brief`)).json();
  ok(s3.status && bn.address === 'brief@relay.test' && saved.ok, 'a one-day slot "brief", named and served', JSON.stringify(bn));
  skew = 2 * DAY; now += skew;
  ok(await failure(() => G2.card({ carrier: B.c, address: 'brief@relay.test', operator: OP.did })) === 'group_name', 'two days on: GET /group/brief is gone (group_name)');
  let offline;
  try { G2.checkCard(saved, { name: 'brief', relay: 'relay.test', now, operator: OP.did }); offline = 'accepted'; } catch (e) { offline = e.check; }
  ok(offline === 'group_slot', `the card saved before, checked offline now: group_slot, its slot ended (${offline})`);
  ok(await failure(() => G2.name({ ...A.o, group: 'Brief', name: 'brief' })) === 'home_slot', 'A names Brief again: home_slot');
  ok((await G2.card({ carrier: B.c, address: 'community@relay.test', operator: OP.did })).public, 'community\'s slot runs on');
} catch (e) {
  ok(false, `the run threw: ${e.check ?? ''} ${e.stack}`);
} finally {
  for (const a of [A, B, C, D]) await a.c.stop?.().catch?.(() => {});
  for (const r of Object.values(R)) await r.close();
}
console.log(fails.length ? `FAILED ${fails.length} of ${count}\n${fails.join('\n')}` : `ALL PASS (${count})`);
process.exit(fails.length ? 1 : 0);
