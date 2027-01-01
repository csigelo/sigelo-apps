// SPDX-License-Identifier: AGPL-3.0-only
// Presence (carrier.mjs "Presence", THREAT-MODEL §2.17): the store part first (off by default,
// allow and deny, own agents always, kept through a re-pair); then, with the relay checkout beside
// apps/contact/ (SIGELO_RELAY_DIR, else ../../relay), on a loopback relay: a started carrier's marker is
// read by an allowed contact and by its own agents, never by a denied one; a stop and a cut
// connection are the relay's offline with its time; a reconnection is online again; a deny clears
// what the contact sees.
//   node apps/contact/test-presence.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { attest, keygen, verify } from 'sigelo';
import { Contacts, OPERATOR_CTX } from './store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(25); } return cond(); };

const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let now = Date.parse('2026-11-02T12:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-presence-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
const operate = (op, a, days = 90, iat = now - 60) => {
  a.bundle.attestations.push(attest({ secret: op.secret, iss: op.did, sub: a.did, iat, exp: iat + days * DAY, ctx: OPERATOR_CTX, admission: 'invite', admission_by: op.did, claims: { relay: 'relay.test' } }));
  if (!a.bundle.issuers.some((g) => g === op.genesis)) a.bundle.issuers.push(op.genesis);
};
const chainOnly = (a) => ({ ...a.bundle, attestations: [], issuers: [] });

// ================================================================ the store
{
  const dir = mkdtempSync(join(tmpdir(), 'sigelo-presence-store-'));
  try {
    const H = agent('store human'), A = agent('store agent'), F = agent('store friend');
    const hs = new Contacts(join(dir, 'h.json'), H.did, { mine: () => ({ chain: [H.did], operators: [] }) });
    const key = (n) => n.toString(16).padStart(64, '0');
    hs.admit(chainOnly(F), verify(chainOnly(F), now), 'friend', { relay: 'relay.test', pair_key: key(1) }, now);
    operate(H, A);
    hs.admit(A.bundle, verify(A.bundle, now), 'agent', { relay: 'relay.test', pair_key: key(2) }, now);
    const c = () => hs.load().s.contacts;
    ok(hs.presenceOf(c()[F.did], now) === 'deny' && hs.presenceOf(c()[A.did], now) === 'own', 'presence: a contact sees nothing by default (deny); an own agent always (own)');
    ok(JSON.stringify(hs.setPresence('friend', true, now)) === JSON.stringify({ did: F.did, name: 'friend', presence: 'allow' }) && c()[F.did].presence === true, 'setPresence allow by name → {did, name, presence: allow}, kept in the record');
    hs.admit(chainOnly(F), verify(chainOnly(F), now), 'friend', { relay: 'relay.test', pair_key: key(3) }, now);
    ok(hs.presenceOf(c()[F.did], now) === 'allow', 'a re-pair keeps the choice');
    ok(hs.setPresence(F.did, false, now).presence === 'deny' && c()[F.did].presence === undefined, 'setPresence deny by DID: off again');
    ok(checkOf(() => hs.setPresence('agent', false, now)) === 'presence_own' && hs.setPresence('agent', true, now).presence === 'own', 'deny on an own agent: presence_own (own agents always see each other)');
    ok(checkOf(() => hs.setPresence('nobody', true, now)) === 'not_contact' && checkOf(() => hs.setPresence('friend', 'yes', now)) === 'presence', 'no such contact: not_contact; allow not a boolean: presence');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ================================================================ the page's one switch, "Can call me and see me online"
// (page.mjs over a stand-in carrier): POST /api/calls/allow sets the calls and the presence together; once a profile, a
// contact whose calls were on already gets presence on too (an own agent's presence is never touched).
{
  const { makePage } = await import('./page.mjs');
  const EVE = 'did:sigelo:zEve000001', ME = 'did:sigelo:zMe0000001', ANA = 'did:sigelo:zAna000001', BO = 'did:sigelo:zBo0000001', CY = 'did:sigelo:zCy0000001', OWN = 'did:sigelo:zOwn000001';
  const persons = { [ANA]: { did: ANA, name: 'ana', presence: 'deny' }, [BO]: { did: BO, name: 'bo', presence: 'deny' }, [CY]: { did: CY, name: 'cy', presence: 'allow' }, [OWN]: { did: OWN, name: 'own', presence: 'own' }, [EVE]: { did: EVE, name: 'eve', presence: 'deny', blocked: true } };
  for (const c of Object.values(persons)) Object.assign(c, { chain: [c.did], revoked: false, pair: 'p', seen_upto: null, seen_topics: {}, tier: 'friend' });
  const set = [];
  const real = {
    relay: 'relay.test', filesDir: 'cs/files',
    contacts: () => ({ contacts: Object.values(persons), invites: [], answers: [], failed: [], renewing: [], publics: [] }),
    platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
    inbox: async () => ({ messages: [], events: [], dropped: {} }),
    setBlocked: (d, on) => { persons[d].blocked = on; return { did: d, blocked: on }; },
    setPresence: (d, allow) => { const c = persons[d]; if (!allow && c.presence === 'own') throw Object.assign(new Error('own'), { check: 'presence_own' }); if (c.presence !== 'own') c.presence = allow ? 'allow' : 'deny'; set.push([c.name, allow]); return { did: d, name: c.name, presence: c.presence }; },
  };
  const evq = [];
  real.inbox = async () => ({ messages: [], events: evq.splice(0), dropped: {} });
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
  // Before: ana's calls on (presence off), bo's off, own's on (an own agent: its presence is always on).
  const data = { t: JSON.stringify({ calls: { [ANA]: true, [BO]: false, [OWN]: true, [EVE]: true } }) }, hist = { t: '' };
  const page = makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'cs.links.json', codeKind: () => 'invite', unlogged: /^sigelo-device\//,
    store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
    hooks: { me: () => ({ did: ME, original: ME, chain: [ME] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true } });
  const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
  try { await page.start(); } catch {}
  ok(persons[EVE].presence === 'deny' && !set.some(([n]) => n === 'eve'), `the migration skips a blocked contact whose calls were on: eve sees nothing (${JSON.stringify(set)})`);
  ok(persons[ANA].presence === 'allow' && persons[BO].presence === 'deny' && persons[CY].presence === 'allow' && JSON.parse(data.t).settings?.call_presence === 1 && !set.some(([n]) => n === 'own'),
    `the switch's migration, once: ana's calls on, so she sees me online now; bo (calls off) and cy (presence alone) as they were; an own agent untouched (${JSON.stringify(set)})`);
  const note0 = (await call('GET', '/api/state')).body.presence_note;
  ok(JSON.stringify(note0) === JSON.stringify([{ did: ANA, name: 'ana' }]), `the migration said once: who sees me online now (ana, not cy who did already) (${JSON.stringify(note0)})`);
  const nr = await call('POST', '/api/presence/note', {});
  ok(nr.status === 200 && (await call('GET', '/api/state')).body.presence_note === null && JSON.parse(data.t).settings?.call_presence_note === undefined, 'POST /api/presence/note: the notice read, gone for good');
  set.length = 0;
  try { await page.start(); } catch {}
  ok(set.length === 0 && (await call('GET', '/api/state')).body.presence_note === null, 'the migration runs once a profile (its mark kept), its notice not again');
  // "Show when I'm online to new people": presence alone; the person's calls stay off (the switch's line says that state).
  const DEE = 'did:sigelo:zDee000001';
  persons[DEE] = { did: DEE, name: 'dee', presence: 'deny', chain: [DEE], revoked: false, pair: 'p', seen_upto: null, seen_topics: {}, tier: 'friend' };
  await call('POST', '/api/settings', { new_presence: true });
  evq.push({ type: 'paired', did: DEE, name: 'dee' });
  await page.drain(); await page.serial(async () => {});
  const sd = (await call('GET', '/api/state')).body, dee = [...sd.groups.contacts, ...sd.groups.mine].find((c) => c.did === DEE);
  ok(persons[DEE].presence === 'allow' && dee?.can_call === false && dee.presence === 'allow', `new_presence: a new person sees me online, their calls off (${JSON.stringify(dee && [dee.can_call, dee.presence])})`);
  const on = await call('POST', '/api/calls/allow', { contact: BO, on: true });
  ok(on.status === 200 && on.body.can_call === true && persons[BO].presence === 'allow', `switched on for bo: his calls ring here and he sees me online (${JSON.stringify(on.body)})`);
  const off = await call('POST', '/api/calls/allow', { contact: ANA, on: false });
  ok(off.status === 200 && off.body.can_call === false && persons[ANA].presence === 'deny', `switched off for ana: neither (${JSON.stringify(off.body)})`);
  const blk = await call('POST', '/api/block', { contact: BO, on: true });
  const sb0 = (await call('GET', '/api/state')).body, boC = [...sb0.groups.contacts, ...sb0.groups.mine].find((c) => c.did === BO);
  ok(blk.status === 200 && persons[BO].presence === 'deny' && boC?.can_call === false && JSON.parse(data.t).calls[BO] === undefined, `blocked: bo's calls off and he no longer sees me online (${JSON.stringify(boC && [boC.can_call, boC.presence])})`);
  await call('POST', '/api/block', { contact: BO, on: false });
  ok(persons[BO].presence === 'deny' && boC?.can_call === false, 'unblocked: both stay off until switched on by hand');
  await call('POST', '/api/calls/allow', { contact: BO, on: true });
  const dflt = await call('POST', '/api/calls/allow', { contact: BO, on: null });
  ok(dflt.status === 200 && dflt.body.can_call === false && dflt.body.set === false && persons[BO].presence === 'deny', 'the default again (null) for bo: off, both');
  const own = await call('POST', '/api/calls/allow', { contact: OWN, on: false });
  ok(own.status === 200 && persons[OWN].presence === 'own', 'off for an own agent: its presence stays (own agents always see each other)');
  const st = (await call('GET', '/api/state')).body, cOf = (d) => [...st.groups.contacts, ...st.groups.mine].find((c) => c.did === d);
  ok(cOf(ANA)?.can_call === false && cOf(ANA)?.presence === 'deny' && cOf(CY)?.can_call === false && cOf(CY)?.presence === 'allow', 'GET /api/state: each contact\'s can_call and presence, as the switch reads them');
  try { await page.halt?.(); } catch {}
}

// ================================================================ the switch on a standby: the seat's state, read from its records
// (contact/<DID> presence, which the seat's switch sets with the calls), never this device's unsynced data.calls; the route is
// the seat's (409 standby).
{
  const { makePage } = await import('./page.mjs');
  const { makeStandby } = await import('./standby.mjs');
  const SY = await import('./sync.mjs');
  const ME = agent('sb pad').did, OP = agent('sb seat').did, ANA = agent('sb ana').did, BO = agent('sb bo').did;
  const real = {
    relay: 'relay.test', filesDir: 'sb/files',
    contacts: () => ({ contacts: [], invites: [], answers: [], failed: [], renewing: [], publics: [] }),
    platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
    inbox: async () => ({ messages: [], events: [], dropped: {} }), takeDevices: () => [], takeCalls: () => [], send: async () => ({ status: 'sent', id: 'm1' }),
  };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
  const st = SY.emptyStore(OP), T = Math.floor(Date.now() / 1000);
  SY.merge(st, [{ k: `contact/${ANA}`, t: T, by: OP, val: { name: 'ana', tier: 'friend', did: ANA, presence: 'allow' } },
    { k: `contact/${BO}`, t: T, by: OP, val: { name: 'bo', tier: 'friend', did: BO, presence: 'deny' } }], { now: T });
  let text = JSON.stringify(st);
  // This device's own data says the opposite (an old local copy): never shown.
  const data = { t: JSON.stringify({ calls: { [BO]: true } }) }, hist = { t: '' };
  const page = makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'sb.links.json', codeKind: () => 'invite', unlogged: /^sigelo-device\//,
    store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
    hooks: { me: () => ({ did: ME, original: ME, chain: [ME] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true,
      standby: (raw) => makeStandby({ carrier: raw, self: () => ME, operator: () => OP, records: { read: () => text, write: (x) => { text = x; } }, seat: () => ({ name: 'phone A' }) }) } });
  const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
  try { await page.start(); } catch {}
  const s0 = (await call('GET', '/api/state')).body, cOf = (d) => [...(s0.groups?.contacts ?? []), ...(s0.groups?.mine ?? [])].find((c) => c.did === d);
  ok(s0.standby?.seat === 'phone A' && cOf(ANA)?.can_call === true && cOf(BO)?.can_call === false,
    `a standby: each switch as the seat has it (ana on, bo off), not this device's own data (${JSON.stringify([cOf(ANA)?.can_call, cOf(BO)?.can_call])})`);
  const r = await call('POST', '/api/calls/allow', { contact: ANA, on: false });
  ok(r.status === 409 && r.body.error?.check === 'standby' && /^Do this on phone A/.test(r.body.error.message), `a standby's switch: refused, "Do this on phone A" (${JSON.stringify(r)})`);
  try { await page.halt?.(); } catch {}
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs'))) {
  report();
  console.log(`ALL PASS (${count}): the store part; SKIP the rest, no relay checkout beside apps/contact/ (the relay is its own AGPL package): set SIGELO_RELAY_DIR`);
  process.exit(0);
}

// ================================================================ on a loopback relay
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor, presenceTopic } = await import('./carrier.mjs');
setTimeout(() => { console.log(`FAIL the run did not finish in 300 s (${count} checks so far)`); process.exit(1); }, 300000).unref();

const HOST = 'relay.test';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-presence-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1,
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const events = {};
const make = (a) => {
  events[a.label] = [];
  return new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(join(dir, `${a.label}.local.json`)), relay: HOST, endpoints,
    clock: () => now, onEvent: (e) => events[a.label].push(e), keep: true, backoff: [100, 400], retentionDays: 7 });
};
const of = (c, did) => c.contacts().contacts.find((x) => x.did === did);
async function pair(ci, ca, name, back) {
  const inv = await ci.invite({ name });
  await ca.accept(inv.code, { name: back, wait: 0.3 });
  await ci.inbox(); await ca.inbox(); await ci.inbox();
}
const rounds = async (...cs) => { for (let i = 0; i < 4; i++) for (const c of cs) { now += 5; await c.inbox(); } };
// The relay's session of identity a, by its client id (carrier.mjs clientIdOf).
const sessionOf = (a) => relay.broker.clients['s' + createHash('sha256').update(a.did).digest('hex').slice(0, 24)];
try {
  const H = agent('human'), A = agent('atlas'), B = agent('beacon'), F = agent('friend');
  operate(H, A); operate(H, B);
  const ca = make(A), cb = make(B), cf = make(F);
  await pair(ca, cb, 'beacon', 'atlas');
  await rounds(ca, cb);
  await pair(ca, cf, 'friend', 'atlas');
  await rounds(ca, cf);
  ok(of(ca, B.did).tier === 'own' && of(cb, A.did).tier === 'own' && of(ca, F.did).tier === 'friend', 'set-up: atlas and beacon are own to each other (one operator), friend is friend');
  ok(of(ca, B.did).presence === 'own' && of(ca, F.did).presence === 'deny' && of(ca, F.did).online === null, 'contacts(): presence own for an own agent, deny for a friend by default; online null while nothing is read');

  // A short session (inbox) is never online: no will, no marker; and it reads none (it would forget it
  // at once, and each subscribe draws on the relay's brake).
  const subscribed = [];
  relay.broker.on('subscribe', (subs) => { for (const x of subs) subscribed.push(x.topic); });
  now += 5; await ca.inbox(); await cb.inbox();
  ok(relay.presence.size === 0, 'presence: CLI-style sessions (not started) publish no marker');
  ok(!subscribed.some((t) => t.startsWith('p/')), `presence: CLI-style sessions subscribe to no presence topic (${subscribed.filter((t) => t.startsWith('p/')).length})`);

  const at0 = now;
  await ca.start(); await cb.start(); await cf.start();
  ok(await until(() => of(ca, B.did).online === true && of(cb, A.did).online === true), 'presence: two own agents, started, see each other online');
  ok(subscribed.filter((t) => t.startsWith('p/')).length >= 3, 'presence: a started carrier subscribes to its contacts\' markers');
  ok(of(ca, B.did).online_since === at0 && of(ca, B.did).last_seen === null, `online_since: when the writer connected (${of(ca, B.did).online_since})`);
  await sleep(300);
  ok(of(ca, F.did).online === null && of(cf, A.did).online === null, 'presence: neither atlas nor friend allowed the other: each reads nothing of the other (null), both started');
  ok(events.atlas.some((e) => e.type === 'presence' && e.did === B.did && e.online === true), 'a presence event says so (onEvent; never kept for inbox)');
  // The denied reader learns nothing: no marker toward it exists at the relay.
  const fK = Buffer.from(JSON.parse((await import('node:fs')).readFileSync(pathsFor(join(dir, 'friend.local.json')).store, 'utf8')).contacts[A.did].pair_key, 'hex');
  ok(!relay.presence.held([presenceTopic(fK, F.did, A.did)]).length, 'presence: no marker from friend toward atlas is held at the relay');

  // friend allows atlas: atlas sees friend.
  cf.setPresence('atlas', true);
  ok(await until(() => of(ca, F.did).online === true), 'presence: friend allows atlas (setPresence): atlas sees friend online at once (a started carrier applies it)');
  ok(of(cf, A.did).presence === 'allow', 'contacts(): presence allow');

  // A clean stop: the relay's offline, with its time.
  now += 60;
  const stopAt = now;
  await cb.stop();
  ok(await until(() => of(ca, B.did).online === false) && of(ca, B.did).last_seen === stopAt, `presence: beacon stops: atlas reads offline, last seen at the relay's time (${of(ca, B.did).last_seen})`);
  ok(events.atlas.some((e) => e.type === 'presence' && e.did === B.did && e.online === false && e.last_seen === stopAt), 'the event carries last_seen');

  // Reconnect: online again.
  now += 60;
  await cb.start();
  ok(await until(() => of(ca, B.did).online === true && of(ca, B.did).online_since === now), 'presence: beacon starts again: online, since the new connection');

  // A cut (no DISCONNECT): the will. The carrier reconnects by itself (backoff), online again.
  now += 60;
  const cutAt = now;
  sessionOf(B).conn.destroy();
  ok(await until(() => events.atlas.some((e) => e.type === 'presence' && e.did === B.did && e.online === false && e.last_seen === cutAt)), 'presence: beacon\'s connection cut: the relay\'s will says offline at the cut');
  ok(await until(() => of(ca, B.did).online === true), 'presence: beacon reconnects with backoff: online again');

  // friend denies atlas: the marker is cleared, atlas knows nothing (null), not "offline".
  cf.setPresence('atlas', false);
  ok(await until(() => of(ca, F.did).online === null), 'presence: friend denies atlas: cleared at once, atlas reads nothing (online null, no last seen)');
  ok(of(ca, F.did).last_seen === null, 'and no last seen either');
  // Nor after friend leaves: nothing toward atlas to mark offline.
  await cf.stop();
  await sleep(300);
  ok(of(ca, F.did).online === null && of(ca, F.did).last_seen === null, 'presence: a denied contact\'s stop tells atlas nothing');

  // The reader's own connection drops: what it read is forgotten (null), not left "online".
  await ca.stop();
  ok(of(ca, B.did).online === null, 'presence: once the reader is offline, it reports nothing it cannot know (null)');
  now += 30;
  const goneAt = now;
  await cb.stop();
  // The reader comes back hours after its own agent went: the relay's held offline gives the time it went, not now.
  now += 3 * 3600;
  await ca.start();
  ok(await until(() => of(ca, B.did).online === false) && of(ca, B.did).last_seen === goneAt && of(ca, B.did).online_since === null,
    `presence: a reader started after its agent went offline reads offline with the time it went (${of(ca, B.did).last_seen} = ${goneAt}), not the time it looked`);
  await ca.stop();
} finally {
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
}
report();
console.log(`ALL PASS (${count})`);
