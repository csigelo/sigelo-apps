// SPDX-License-Identifier: AGPL-3.0-only
// The carrier (carrier.mjs) against a loopback relay (relay/server.mjs in this process, an injected
// clock): two fixture agents pair by code while each is offline in turn, exchange messages, one goes
// offline across a week boundary and receives on return, one rotates its key mid-conversation and
// delivery continues, prekeys are replenished over the mailbox, the relay's refusals arrive by
// name, a relay restart is survived with backoff, a contact is forgotten, the MCP tools run the
// same verbs, and the relay's files and log hold no DID and no plaintext. Also: the sigelo-carrier/0
// frames against fixtures/carrier-v0.json (gen-carrier.mjs --check), and the invite handshake run
// with real X-Wing values to the fixture's K; poison frames of each kind dropped by name while the queue
// behind them flows; a delivery failing three times dropped; hostile notices (unwritable, not a
// chain, past 64 rotations, another's chain, a replay); replies that cannot reach the answerer
// undone and reported; hostile hosts (an endless answer, a greedy proof of work, proof of work
// asked again at every reconnection, redirects to a host inside, a 100 MB MQTT packet, a code
// naming an address or a local name); a 502 refuses nothing and a delivered answer outlives a refusal for good; a slow packet
// does not read as a drained queue; a thief's fork of 63 rotations loses to the owner's recovery,
// after which both sides hold the pairing key as burned (re_pair: only the notice goes, no new
// mailbox is claimed) until they pair again, and a thief holding the old key claims next week's
// mailboxes under it and gets nothing;
// a notice whose chain ends at a key its sender does not hold is refused (notice_sig); a refused
// first envelope gives its prekey back; 32 days with no bundle across heal without pairing again;
// a carrier with onEvent keeps no plaintext at rest; one code accepted twice; an epoch outlives its
// lost first envelope and a reader away longer than retention (epoch recovery, README.md "How it works"); an
// envelope longer than a relay takes in one packet is refused before it is queued; through a network
// that delivers packet by packet, each refusal read against its own publish, and a notice naming
// another packet id against none; an epoch begun on a key already spent (prekey_reused) heals,
// within an hour of pairing and, owed, at the first round after the hour; a rotation notice the
// relay expired unread is sent again until the contact says it holds the new DID; an invitee who
// rotates between his answer and the reply announces it first, a new contact or a re-keyed one;
// an envelope failing `from` owes its writer a bundle naming the DID held, at most hourly; under
// the relay's claim brake, this week's mailbox of every contact first, a round stopped at the
// brake, and what it refused asked again an hour later, not sooner; a full disk between the
// handshake's two files, on either side, heals at the next delivery; notices from whoever holds K:
// one refused is not checked again, past NOTICE_CHECKS an hour none is, a recovery still is. Mirroring (multi-device M2):
// the Item kept before the PUBACK, one mirror a round, files as metadata, sent messages too; held envelopes opened later;
// M3: mergeHeld opens them with an old seat's sessions, kept apart, this state's own untouched.
//   node apps/contact/test-carrier.mjs   → ALL PASS (n)
// The relay is its own AGPL package, absent from this one's export: SIGELO_RELAY_DIR, else ../../relay;
// without it only the fixture part runs, and the run says SKIP for the rest.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fsModule, { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { connect as netConnect, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { connect } from 'mqtt';
import { attest, canonicalize, did, keygen, rotate, sign, verify, verifySig } from 'sigelo';
import { readHandover, handoverMessage, readMirror } from './mirror.mjs';
import { KEEP_ONLY, keepRefuses, newestVault, readVaultHeader, sealVault, standbysOf, vaultBody } from './device.mjs';
import { pausedUntil, readVault, refreshVault, vaultPro } from './vault.mjs';
import { CALL_LABEL, CALL_SEND, GROUP2_LABEL, GROUP_SEND, DEVICE_LABEL, DEVICE_SEND, mirrorPendingOf, Carrier, INVITE_BYTES, KEEPALIVE_S, KIND_PREKEYS, LABEL_PREKEYS, MAX_PACKET, MAX_ROTATIONS, NOTICE_CHECKS, RECOVERY_CHECKS, POW_COST, POW_MAX, POW_MAX_OTHER, POW_SEARCHES, SEEN_LABEL, BUSY_LABEL, BUSY_SEND, BUSY_TTL_S, PROGRESS_MAX, SILENT_LABELS, silentLabel, TYP_NOTICE, messageId, V as CARRIER_V, keepaliveOf, limitPackets, noticeKey, pathsFor, powCost, prekeysKey, retentionOf, seal, solvePow, unseal, HOST_SEND, hostOwned, boundHeld, HELD_PER, HELD_BYTES, FILE_DAY_BYTES, reLabel, reOf, quoteKey, quoteHashes } from './carrier.mjs';
import { MAX_ENVELOPE, SILENT, header, pad, parse as parseEnvelope } from './envelope.mjs';
import { V as STORE_V, answerId, buildAnswer, checkAnswer, checkReply, inviteKeys, makeInvite, parseInvite } from './invite.mjs';
import { isoWeek, pairId, topic } from './kdf.mjs';
import { checkPrekeys, kemDecapsulate, kemEncapsulate, kemKey } from './prekeys.mjs';
import { Contacts } from './store.mjs';
import { rng as fixtureRng } from './gen-carrier.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};

// ================================================================ sigelo-carrier/0 frames, fixtures/carrier-v0.json
// No relay needed. carrier.mjs must seal every frame the generator assembled by hand, byte for
// byte, open it to its value, and refuse each refusal by name in unseal's order (each a MsgError:
// anything else would hold the relay's queue, a delivery not acknowledged coming first again at
// every connection). Then the invite handshake inside those frames, run through invite.mjs and
// prekeys.mjs with the fixture's real X-Wing values, reaches the fixture's K on both sides.
{
  const gen = spawnSync(process.execPath, [join(HERE, 'gen-carrier.mjs'), '--check'], { encoding: 'utf8' });
  ok(gen.status === 0, `gen-carrier.mjs --check: ${(gen.stderr || gen.stdout).trim()}`);
  const F = JSON.parse(readFileSync(join(HERE, 'fixtures', 'carrier-v0.json'), 'utf8'));
  const unhex = (h) => new Uint8Array(Buffer.from(h, 'hex')), hexOf = (b) => Buffer.from(b).toString('hex'), sha = (b) => createHash('sha256').update(b).digest('hex');
  for (const x of F.frames) {
    const f = seal(x.kind, unhex(x.key), x.topic, x.value, () => unhex(x.nonce));
    ok(f.length === x.length && sha(f) === x.sha256 && (x.hex === undefined || hexOf(f) === x.hex), `frame ${x.case} (kind ${x.kind}): carrier.mjs seals the fixture's bytes`);
    ok(canonicalize(unseal(x.kind, unhex(x.key), x.topic, f)) === canonicalize(x.value), `frame ${x.case}: opens to its value`);
  }
  for (const r of F.refusals) {
    const got = checkOf(() => unseal(r.read_as, unhex(F.seeds['frame key']), r.topic, unhex(r.hex)));
    ok(got === r.error, `refusal ${r.case}: ${got}, expected ${r.error}`);
  }
  const d = F.derived, A0 = F.identities.A0, B0 = F.identities.B0, K = unhex(d.K.hex), value = (c) => F.frames.find((x) => x.case === c).value;
  ok(hexOf(noticeKey(K, B0.did, A0.did)) === d.notice_key.hex && hexOf(prekeysKey(K, B0.did, A0.did)) === d.prekeys_key.hex, 'the notice key and the prekeys frame\'s key');
  ok(pairId(K) === d.pair.hex && topic(K, B0.did, A0.did, d.week) === d.mailbox.topic, 'the pair id and the mailbox topic (kdf.mjs)');
  const ik = inviteKeys(unhex(d.invite.secret));
  ok(ik.answer_topic === d.invite.answer_topic && ik.reply_topic === d.invite.reply_topic && hexOf(ik.key) === d.invite.key, 'what the invite secret yields (invite.mjs)');
  ok(checkPrekeys(value('prekeys').prekeys, { did: B0.did, current_did: B0.did, current_key: B0.key }, d.pair.hex, F.t0 + 40).keys.length === 20, 'bob\'s bundle in the prekeys frame passes the sender\'s check');
  {
    // The recovery notice: its chain follows the recovery past the thief's B1 and ends at B2, whose
    // key signs the proof. A receiver that followed B1 marks bob re_pair (the relay part below).
    const n = value('notice_recovery'), r = verify(n.bundle, F.t0 + 300), B2 = F.identities.B2;
    ok(r.did === B2.did && r.chain.join() === `${B0.did},${B2.did}` && F.recovery.body.reason === 'recovery' && verifySig(B2.key, n.proof.body, n.proof.sig),
      'the recovery notice: the recovery from B0 beats the thief\'s B1, the chain ends at B2, the proof verifies under B2\'s key');
  }
  const sd = mkdtempSync(join(tmpdir(), 'sigelo-carrier-fixture-'));
  try {
    // alice's code from the fixture's inputs: its bytes, and a nonce that hashes all of them.
    const code = makeInvite({ did: A0.did, relay: d.invite.relay, now: F.t0, ttl: d.invite.exp - F.t0, secret: unhex(d.invite.secret) });
    ok(hexOf(code.bytes) === d.invite.code && code.nonce === d.invite.nonce, 'alice\'s code and its nonce, the hash of the whole code (invite.mjs)');
    const as = new Contacts(join(sd, 'alice.json'), A0.did), bs = new Contacts(join(sd, 'bob.json'), B0.did), answer = value('answer'), reply = value('reply');
    as.addInvite(code, 'bob', F.t0);
    let ct = null;
    const a = checkAnswer(answer, as, F.t0 + 10, (pk) => { const k = kemEncapsulate(pk, fixtureRng('kem ct')); ct = k.ct; return k.shared; });
    ok(a.pair_key === d.K.hex && ct === reply.kem_ct && a.answer_id === d.answer_id.value, 'alice checks bob\'s answer and encapsulates to his key: the fixture\'s kem_ct and K');
    const kem = kemKey(fixtureRng('kem key'));
    ok(kem.pk === answer.kem_pk, 'bob\'s one-time X-Wing key rebuilds from the seed');
    const pending = () => bs.addAccept(code, answerId(answer), 'alice', F.t0 + 5, hexOf(kemKey(fixtureRng('kem key')).secretKey));
    pending();
    // Swapped by a code holder on the path for an encapsulation of its own to the same key: the
    // reply's transcript, under alice's signature, covers kem_ct.
    const swapped = { ...reply, kem_ct: kemEncapsulate(answer.kem_pk, fixtureRng('mallory')).ct };
    ok(checkOf(() => checkReply(swapped, bs, F.t0 + 30, (c, sk) => kemDecapsulate(c, unhex(sk)))) === 'transcript', 'a reply whose kem_ct was swapped on the way fails transcript');
    pending();
    const b = checkReply(reply, bs, F.t0 + 30, (c, sk) => kemDecapsulate(c, unhex(sk)));
    ok(b.pair_key === d.K.hex && b.did === A0.did, 'bob checks alice\'s reply and decapsulates: the same K');
  } finally { rmSync(sd, { recursive: true, force: true }); }
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs'))) {
  report();
  console.log(`ALL PASS (${count}): the fixture part; SKIP the rest, no relay checkout beside apps/contact/ (the relay is its own AGPL package): set SIGELO_RELAY_DIR`);
  process.exit(0);
}
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { TIERS, relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const relayPow = await import(pathToFileURL(join(RELAY_DIR, 'pow.mjs')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(20); } return cond(); };
const refuses = async (f, check, what) => {
  try { await f(); ok(false, `${what}: accepted, expected ${check}`); } catch (e) { ok(e.check === check, `${what}: ${e.check ?? 'exception'} (${e.message}), expected ${check}`); }
};
// A low-end ARM64 machine needs about 300 s for the whole run; the deadline catches a hang, not a slow device.
setTimeout(() => { console.log(`FAIL the run did not finish in 600 s (${count} checks so far)`); process.exit(1); }, 600000).unref();

const HOST = 'relay.test', DAY = 86400, CREATED = '2026-10-01T00:00:00Z';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-carrier-'));
let now = Date.parse('2026-10-11T12:00:00Z') / 1000;   // a Sunday, ISO week 2026-W41
const lines = [];
// The scenarios below are written against a free tier of 7 days and 256 KB: the client's default
// retention (carrier.mjs RETENTION_DAYS) and the relay's free tier until 2026-10-14. Both have since
// grown (14 days, 512 KB); pinning the old ones here (TEST_FREE, and make's retentionDays) keeps
// each scenario's expiry and too_large at the client's own window, whatever the defaults.
const TEST_FREE = { ...TIERS.free, retentionDays: 7, maxMessage: 256 * 1024 };
const cfg = { host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1,
  log: (l) => lines.push(l), policy: (ctx) => relayPolicy(ctx, { pow: { bits: 2, loadBits: 4, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } }, freeQueue: 64 * 1024 * 1024, tiers: { free: TEST_FREE, pro: TIERS.pro } }) };
let relay = await startRelay(cfg);
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };

// Fixture agents from fixed seeds: secret = SHA-256("sigelo-carrier-test/0 " + label).
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-carrier-test/0 ${l}`).digest());
function agent(label) {
  const recovery = keygen({ seed: seed(`${label} recovery`), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} recovery nonce`).slice(0, 16) }).key;
  const k = keygen({ seed: seed(label), recovery, created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, original: k.did, did: k.did, secret: k.secret, rotations: 0,
    bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
// A voluntary rotation, as `sigelo-agent rotate` writes it to the identity file.
function rotateAgent(a) {
  const head = a.bundle.rotations.at(-1)?.next_genesis ?? a.bundle.genesis;
  a.rotations++;
  const next = keygen({ seed: seed(`${a.label} ${a.rotations}`), recovery: head.recovery, created: CREATED, nonce: seed(`${a.label} ${a.rotations} nonce`).slice(0, 16) });
  a.bundle.rotations.push(rotate({ genesis: head, next_genesis: next.genesis, iat: now, reason: 'voluntary', secret: a.secret, next_secret: next.secret }));
  a.secret = next.secret;
  a.did = next.did;
}
// A recovery rotation at the chain's first rotated key, signed by the offline recovery key: what
// the owner does after a theft (SPEC §7.1).
function recoverAgent(a) {
  const at = a.bundle.rotations[0].next_genesis, next = keygen({ seed: seed(`${a.label} recovered`), recovery: at.recovery, created: CREATED, nonce: seed(`${a.label} recovered nonce`).slice(0, 16) });
  a.bundle.rotations = [a.bundle.rotations[0], rotate({ genesis: at, next_genesis: next.genesis, iat: now - 3600, reason: 'recovery', secret: seed(`${a.label} recovery`), next_secret: next.secret })];
  a.secret = next.secret;
  a.did = next.did;
}
const events = {};
const make = (a, extra = {}) => {
  events[a.label] = [];
  return new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(join(dir, `${a.label}.local.json`)), relay: HOST, endpoints,
    clock: () => now, onEvent: (e) => events[a.label].push(e), keep: true, backoff: [100, 400], retentionDays: 7, ...extra });
};
const seen = (who, f) => events[who].filter(f);
const texts = (who) => seen(who, (e) => e.type === 'message' && typeof e.content === 'string').map((e) => e.content);
const stateOf = (a) => JSON.parse(readFileSync(pathsFor(join(dir, `${a.label}.local.json`)).state, 'utf8'));
// The contact's re_pair as the carrier's contacts() lists it.
const marked = (carrier, peer) => carrier.contacts().contacts.find((c) => c.did === peer.original)?.re_pair;
const claimsOf = (a) => Object.keys(stateOf(a).relays[HOST]?.claims ?? {});
const editState = (a, f) => { const file = pathsFor(join(dir, `${a.label}.local.json`)).state, s = JSON.parse(readFileSync(file, 'utf8')); f(s); writeFileSync(file, JSON.stringify(s)); };
const oneTimeLeft = (holder, peer) => stateOf(holder).peers[peer.original].session.in.prekeys.oneTime.length;
const q = (sql, ...p) => relay.db.raw.prepare(sql).all(...p);
const accountOf = (d) => createHash('sha256').update(d, 'utf8').digest('hex');
// A plain MQTT client logged in as `a` (the relay lets anyone logged in write to any mailbox): a
// hostile writer, or the relay replaying what it holds.
async function rawClient(a, ep = endpoints) {
  const base = ep[HOST].http, { challenge: ch, pow_bits, pow: fn } = await (await fetch(`${base}/challenge?did=${encodeURIComponent(a.did)}`)).json();
  const sig = sign(a.secret, { v: 'sigelo-relay/0', typ: 'relay-login', did: a.did, relay: HOST, nonce: ch.nonce });
  const password = canonicalize({ v: 'sigelo-relay/0', nonce: ch.nonce, sig, bundle: a.bundle, pow: await solvePow(HOST, a.original, ch.nonce, pow_bits, Infinity, undefined, powCost(fn)) });
  return new Promise((resolve, reject) => {
    const c = connect(ep[HOST].mqtt, { protocolVersion: 4, clean: false, clientId: 's' + accountOf(a.original).slice(0, 24), username: a.did, password, reconnectPeriod: 0 });
    c.once('connect', () => resolve(c)); c.once('error', reject);
  });
}

const publish = (client, t, bytes) => new Promise((resolve) => client.publish(t, Buffer.from(bytes), { qos: 1 }, resolve));
const utf8 = (s) => new Uint8Array(Buffer.from(s, 'utf8'));
// A frame around any plaintext, canonical or not: what a hostile writer holding the key can send.
const FRAME_NONCE = Uint8Array.from({ length: 24 }, (_, i) => i + 1);
function rawFrame(kind, key, t, plaintext) {
  const head = header(kind, new Uint8Array(16), 1);
  return Buffer.concat([head, FRAME_NONCE, xchacha20poly1305(key, FRAME_NONCE, Buffer.concat([head, utf8(t)])).encrypt(plaintext)]);
}
// A rejection a JCS parser accepts but JCS cannot write, one per kind of failure.
const UNWRITABLE = [['a float', '{"a":1.5}'], ['a lone surrogate', '{"x":"\\ud800"}'], ['an integer past 2^53', '{"n":9007199254740993}']];
const storeOf = (a) => JSON.parse(readFileSync(pathsFor(join(dir, `${a.label}.local.json`)).store, 'utf8'));
// One rename into `target` fails as a full disk fails it (ENOSPC): the first whose new content
// passes when(text). Through node:fs's own exports, which carrier.mjs and store.mjs import by name:
// syncBuiltinESMExports carries the change to those bindings. → { fired(), restore() }.
function failRenameOnce(target, when) {
  const real = fsModule.renameSync;
  let hit = false;
  const restore = () => { fsModule.renameSync = real; syncBuiltinESMExports(); };
  fsModule.renameSync = (from, to) => {
    if (!hit && to === target && when(readFileSync(from, 'utf8'))) {
      hit = true;
      restore();
      rmSync(from, { force: true });
      throw Object.assign(new Error(`ENOSPC: no space left on device, rename '${from}' -> '${to}'`), { code: 'ENOSPC' });
    }
    return real(from, to);
  };
  syncBuiltinESMExports();
  return { fired: () => hit, restore };
}

// MQTT 3.1.1 packets by hand (§2.2: a type byte, the length in 7-bit groups, the body).
const vbi = (n) => { const out = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b); } while (n > 0); return Buffer.from(out); };
const mqttPacket = (first, body) => Buffer.concat([Buffer.from([first]), vbi(body.length), body]);
const str16 = (s) => { const b = Buffer.from(s, 'utf8'), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
const CONNACK = mqttPacket(0x20, Buffer.from([0, 0]));
// A scripted MQTT server, a host a code can name: on(type, body, socket) for each whole packet it reads.
async function fakeBroker(on) {
  const sockets = new Set();
  const server = createNetServer((sock) => {
    sockets.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => sockets.delete(sock));
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        let len = 0, mult = 1, i = 1, end = false;
        for (; i < 5 && i < buf.length; i++) { len += (buf[i] & 0x7f) * mult; mult *= 128; if (!(buf[i] & 0x80)) { end = true; break; } }
        if (!end || buf.length < i + 1 + len) return;
        const type = buf[0] >> 4, body = buf.subarray(i + 1, i + 1 + len);
        buf = buf.subarray(i + 1 + len);
        on(type, body, sock);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => { for (const s of sockets) s.destroy(); server.close(); } };
}
// Splits a byte stream into whole MQTT packets: each(packet) for each, in order.
function packets(each) {
  let buf = Buffer.alloc(0);
  return (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      let len = 0, mult = 1, i = 1, end = false;
      for (; i < 5 && i < buf.length; i++) { len += (buf[i] & 0x7f) * mult; mult *= 128; if (!(buf[i] & 0x80)) { end = true; break; } }
      if (!end || buf.length < i + 1 + len) return;
      const pkt = buf.subarray(0, i + 1 + len);
      buf = buf.subarray(i + 1 + len);
      each(pkt);
    }
  };
}
// A network between the agents and a relay on loopback that hands the client each MQTT packet the
// relay sends `gap` ms after the one before, on its own: separate reads, as TCP segments and TLS
// records over a real path arrive. Loopback hands over what the relay wrote together in one read.
// onClient(packet, toClient): each packet the client sends, before it goes on; toClient(packet)
// puts a packet of the test's own in line for the client.
async function splitProxy(port, { gap = 2, onClient = null } = {}) {
  const sockets = new Set();
  const server = createNetServer((down) => {
    const up = netConnect(port, '127.0.0.1');
    for (const x of [down, up]) { sockets.add(x); x.on('error', () => {}); x.on('close', () => sockets.delete(x)); }
    let line = Promise.resolve();
    const toClient = (pkt) => { line = line.then(() => new Promise((r) => setTimeout(() => { if (!down.destroyed) down.write(pkt); r(); }, gap))); };
    up.on('data', packets(toClient));
    down.on('data', packets((pkt) => { onClient?.(pkt, toClient); up.write(pkt); }));
    up.on('close', () => down.destroy()); down.on('close', () => up.destroy());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => { for (const x of sockets) x.destroy(); server.close(); } };
}
// The topics of a SUBSCRIBE body: packet id, then (length, topic, QoS) each.
function subscribed(body) {
  const out = [];
  for (let i = 2; i < body.length; i += 3 + body.readUInt16BE(i)) out.push(body.toString('utf8', i + 2, i + 2 + body.readUInt16BE(i)));
  return out;
}

const A = agent('alice'), B = agent('bob'), C = agent('carol');
const alice = make(A), bob = make(B), carol = make(C);
const secrets = new Set();   // every DID and every message text: none may reach the relay's files or log
const say = (s) => { secrets.add(s); return s; };
for (const x of [A, B, C]) secrets.add(x.original);

// The relay's database, its WAL and its log, read as bytes: no DID, no message text; topics only
// m/ and i/ with 32 hex digits.
function blind(what) {
  const raw = Buffer.concat([cfg.db, `${cfg.db}-wal`].filter(existsSync).map((f) => readFileSync(f)));
  const found = [...secrets].filter((s) => raw.includes(Buffer.from(s)) || lines.some((l) => l.includes(s)));
  ok(found.length === 0, `${what}: the relay's database, WAL and log hold no DID and no message text (found ${found.length})`);
  ok(q('SELECT topic FROM claims').every((r) => /^[mi]\/[0-9a-f]{32}$/.test(r.topic)), `${what}: every topic the relay holds is m/ or i/ and 32 hex digits`);
  ok(!lines.some((l) => /did:sigelo|[mi]\/[0-9a-f]{32}/.test(l)), `${what}: the relay's log names no DID and no topic`);
}

try {
  // ================================================================ carrier constants
  ok(LABEL_PREKEYS === 'sigelo-msg/0 prekeys' && KIND_PREKEYS === 5 && TYP_NOTICE === 'contact-notice' && INVITE_BYTES === 65536 && MAX_ROTATIONS === 64,
    'the earlier prekeys label, the prekeys frame\'s kind, the notice proof\'s typ, the invite-topic cap and the rotation cap');

  // ================================================================ the proof of work yields
  {
    let ticks = 0, worst = 0, last = Date.now();
    const timer = setInterval(() => { const t = Date.now(); worst = Math.max(worst, t - last); last = t; ticks++; }, 20);
    const r = await solvePow('relay.test', A.original, 'n', 48, Date.now() + 1500);
    clearInterval(timer);
    ok(r === null && ticks >= 15 && worst < 300, `a 1.5 s search leaves the event loop running: ${ticks} timer ticks, the longest gap ${worst} ms`);
  }

  // ================================================================ MQTT packets past the limit
  {
    const run = async (chunks, max) => {
      const s = new PassThrough();
      let why = null;
      limitPackets(s, max, (w) => { why = w; });
      for (const c of chunks) s.write(c);
      await new Promise((r) => setImmediate(r));
      return why;
    };
    // Packets of 3 and 200 bytes (the second's length in two bytes), split mid-header and mid-body.
    const two = Buffer.concat([mqttPacket(0x30, Buffer.alloc(3)), mqttPacket(0x32, Buffer.alloc(200))]);
    ok(await run([two.subarray(0, 4), two.subarray(4, 7), two.subarray(7, 100), two.subarray(100)], 200) === null, 'packets up to the limit pass, split anywhere');
    ok(/201 bytes, more than 200/.test(await run([mqttPacket(0x30, Buffer.alloc(201)).subarray(0, 3)], 200)), 'the first packet past it is cut at its header, before its body arrives');
    ok(/longer than 4 bytes/.test(await run([Buffer.from([0x30, 0xff, 0xff, 0xff, 0xff, 0x01])], 2 ** 30)), 'a length in five bytes is cut');
    ok(MAX_PACKET === 1024 * 1024 + 1024, 'the limit: a 1 MB message and its header, the largest packet a relay forwards');
    // The PUBLISH of the longest envelope a sender writes: 2 bytes of topic length, the topic
    // ("m/" and 32 hex), a packet id. Within what a relay takes in one packet (relay/server.mjs).
    ok(2 + 34 + 2 + MAX_ENVELOPE <= MAX_PACKET, 'the longest envelope\'s PUBLISH fits one packet at the relay');
  }

  // ================================================================ a host a stranger's code names
  {
    // One HTTP server playing two hostile relays: /flood answers GET /challenge with endless
    // chunks and no Content-Length; /greedy answers a well-formed challenge asking 24 bits; /sha one
    // asking 4 bits of sigelo-relay-pow/0 (SHA-256), which this client no longer computes.
    let flooded = 0;
    const fake = createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/flood/challenge') {
        res.writeHead(200, { 'content-type': 'application/json' });
        const chunk = Buffer.alloc(16384, 0x20);
        const more = () => { while (!res.destroyed && flooded < 64 * 1024 * 1024) { flooded += chunk.length; if (!res.write(chunk)) { res.once('drain', more); return; } } res.end(); };
        more();
      } else if (url.pathname === '/greedy/challenge') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ challenge: { v: 'sigelo-relay/0', typ: 'relay-login', did: url.searchParams.get('did'), relay: 'greedy.test', nonce: randomBytes(32).toString('base64url') }, pow_bits: 24 }));
      } else if (url.pathname === '/sha/challenge') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ challenge: { v: 'sigelo-relay/0', typ: 'relay-login', did: url.searchParams.get('did'), relay: 'sha.test', nonce: randomBytes(32).toString('base64url') }, pow_bits: 4, pow: { v: 0, alg: 'sha256' } }));
      } else { res.writeHead(404); res.end(); }
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${fake.address().port}`, nowhere = 'mqtt://127.0.0.1:9';
    const X = agent('xena'), xena = make(X, { relay: 'flood.test', endpoints: { 'flood.test': { mqtt: nowhere, http: `${base}/flood` } } });
    const t0 = Date.now();
    await refuses(() => xena.invite(), 'connect', 'GET /challenge answered with endless chunks');
    ok(Date.now() - t0 < 10000 && flooded < 16 * 1024 * 1024, `the answer is cut off past 64 KB whatever the headers say (${Math.round(flooded / 1024)} KB written by the server, ${Date.now() - t0} ms)`);
    const Y = agent('yuri'), yuri = make(Y, { endpoints: { ...endpoints, 'greedy.test': { mqtt: nowhere, http: `${base}/greedy` } } });
    const code = makeInvite({ did: A.did, relay: 'greedy.test', now }).text;
    await refuses(() => yuri.accept(code, { wait: 0.3 }), 'pow', 'a relay other than the agent\'s own asking 24 bits');
    const Z = agent('zora'), zora = make(Z, { endpoints: { ...endpoints, 'sha.test': { mqtt: nowhere, http: `${base}/sha` } } });
    await refuses(() => zora.accept(makeInvite({ did: A.did, relay: 'sha.test', now }).text, { wait: 0.3 }), 'pow', 'a relay asking 4 bits of a proof of work this client does not compute (SHA-256, sigelo-relay-pow/0)');
    ok(yuri.contacts().answers.length === 0 && stateOf(Y).pending.length === 0, 'is refused for good: the answer is withdrawn, so no later round dials that host for it');
    // A code naming an address or a local name, neither the agent's own relay nor configured:
    // refused before anything is stored or dialled.
    const Vi = agent('vic'), vic = make(Vi);
    // 127.0.0.0x1 and the like: an IPv4 address to fetch (WHATWG URL) and to inet_aton.
    // db.corp and the like: top-level names ICANN never delegates, kept for private networks.
    for (const r of ['10.0.0.1:8883', 'localhost', 'relay', 'relay.local', 'mail.internal', '127.0.0.0x1', '169.254.169.0xfe', '10.0.0.0x1:8883', 'localhost.localdomain',
      'db.corp', 'nas.home', 'smtp.mail', 'wiki.intranet', 'git.private']) {
      await refuses(() => vic.accept(makeInvite({ did: A.did, relay: r, now }).text, { wait: 0.3 }), 'code_relay', `a code naming ${r}`);
    }
    ok(vic.contacts().answers.length === 0 && !existsSync(pathsFor(join(dir, 'vic.local.json')).state) && !seen('vic', (e) => e.type === 'connected').length, 'nothing stored, queued or dialled');
    fake.closeAllConnections();
    await new Promise((r) => fake.close(r));
  }

  // ================================================================ hosts whose MQTT side is scripted
  {
    // GET /<relay>/challenge: a well-formed login body for that relay, no proof of work asked.
    const http = createServer((req, res) => {
      const url = new URL(req.url, 'http://x'), [, name, what] = url.pathname.split('/');
      if (what !== 'challenge') { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ challenge: { v: 'sigelo-relay/0', typ: 'relay-login', did: url.searchParams.get('did'), relay: name, nonce: randomBytes(32).toString('base64url') }, pow_bits: 0 }));
    });
    await new Promise((r) => http.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${http.address().port}`;

    // evil.test sends CONNACK, then one PUBLISH announcing 100 MB. MQTT.js alone buffered it whole
    // (MQTT 3.1.1 allows 256 MB) and the answer stayed queued for the next round to dial again.
    let wrote = 0;
    const flood = (sock) => {
      wrote = 0;
      sock.write(Buffer.concat([Buffer.from([0x30]), vbi(100 * 1024 * 1024)]));
      const chunk = Buffer.alloc(65536);
      const more = () => { while (!sock.destroyed && wrote < 100 * 1024 * 1024) { wrote += chunk.length; if (!sock.write(chunk)) { sock.once('drain', more); return; } } };
      more();
    };
    const evil = await fakeBroker((type, _body, sock) => { if (type === 1) { sock.write(CONNACK); flood(sock); } });
    const Z = agent('zora'), zora = make(Z, { endpoints: { ...endpoints, 'evil.test': { mqtt: `mqtt://127.0.0.1:${evil.port}`, http: `${base}/evil.test` } } });
    const t0 = Date.now();
    await refuses(() => zora.accept(makeInvite({ did: A.did, relay: 'evil.test', now }).text, { wait: 0.3 }), 'too_large', 'a host sending a 100 MB MQTT packet');
    ok(Date.now() - t0 < 10000 && wrote < 16 * 1024 * 1024, `the connection is cut at that packet's header (${Math.round(wrote / 1024)} KB written by the host, ${Date.now() - t0} ms)`);
    ok(zora.contacts().answers.length === 0 && stateOf(Z).pending.length === 0, 'refused for good by a host other than the agent\'s own: the answer is withdrawn');
    evil.close();

    // later.test plays a relay until it has acknowledged the answer, and floods 300 ms after.
    const later = await fakeBroker((type, body, sock) => {
      if (type === 1) sock.write(CONNACK);
      else if (type === 8) sock.write(mqttPacket(0x90, Buffer.concat([body.subarray(0, 2), Buffer.alloc(subscribed(body).length, 1)])));
      else if (type === 3) {
        const at = 2 + body.readUInt16BE(0);
        sock.write(mqttPacket(0x40, body.subarray(at, at + 2)));
        setTimeout(() => flood(sock), 300);
      } else if (type === 14) sock.end();
    });
    const W = agent('wendy'), wendy = make(W, { endpoints: { ...endpoints, 'later.test': { mqtt: `mqtt://127.0.0.1:${later.port}`, http: `${base}/later.test` } } });
    await refuses(() => wendy.accept(makeInvite({ did: A.did, relay: 'later.test', now }).text, { wait: 1 }), 'too_large', 'a host flooding once it holds the answer');
    ok(wrote < 16 * 1024 * 1024 && wendy.contacts().answers.length === 1 && stateOf(W).pending.length === 0, `cut at that packet's header too; the answer it holds is kept, for the reply (${Math.round(wrote / 1024)} KB written)`);
    later.close();

    // sam reads one contact at quiet.test and holds a claim there past its time. The host delivers
    // a packet 200 ms after granting the claims, and sam takes 600 ms over it (his identity is slow
    // to read once). A stale claim is given up only once deliveries stop: the UNSUBSCRIBE must not
    // follow that PUBACK at once, as it did when the packet's time was stamped at its start.
    const S = agent('sam'), P = agent('pia'), files = pathsFor(join(dir, 'sam.local.json')), stale = 'm/' + 'e'.repeat(32);
    writeFileSync(files.store, JSON.stringify({ v: STORE_V, self: S.original, invites: {}, accepts: {}, contacts: { [P.original]: {
      name: 'pia', did: P.original, current_did: P.original, current_key: P.bundle.genesis.key, revoked: false, chain: [P.original], rotations: [], relay: 'quiet.test', pair_key: '11'.repeat(32) } } }), { mode: 0o600 });
    writeFileSync(files.state, JSON.stringify({ v: CARRIER_V, self: S.original, relays: { 'quiet.test': { proven: true, claims: { [stale]: { peer: P.original, until: now - 60 } } } },
      peers: {}, pending: [], inbox: [], events: [], dropped: {}, failing: {} }), { mode: 0o600 });
    let slow = false, puback = 0, unsub = 0, sent = false;
    const quiet = await fakeBroker((type, body, sock) => {
      if (type === 1) sock.write(CONNACK);
      else if (type === 8) {
        const topics = subscribed(body);
        sock.write(mqttPacket(0x90, Buffer.concat([body.subarray(0, 2), Buffer.alloc(topics.length, 1)])));
        if (!sent && topics.some((t) => t.startsWith('m/'))) {
          sent = true;
          setTimeout(() => { slow = true; sock.write(mqttPacket(0x32, Buffer.concat([str16('m/' + 'f'.repeat(32)), Buffer.from([0, 1]), Buffer.alloc(300)]))); }, 200);
        }
      } else if (type === 4) puback ||= Date.now();
      else if (type === 10) { unsub ||= Date.now(); sock.write(mqttPacket(0xb0, body.subarray(0, 2))); }
      else if (type === 14) sock.end();
    });
    const sam = make(S, {
      identity: () => { if (slow) { slow = false; const end = Date.now() + 600; while (Date.now() < end); } return { secret: S.secret, bundle: S.bundle }; },
      endpoints: { 'quiet.test': { mqtt: `mqtt://127.0.0.1:${quiet.port}`, http: `${base}/quiet.test` } },
    });
    const sb = await sam.inbox();
    ok(!sb.offline && sb.dropped.route === 1 && puback > 0, `the slow packet is read and acknowledged (${JSON.stringify(sb.dropped)}${sb.offline ? `, offline: ${sb.offline}` : ''})`);
    ok(unsub - puback >= 300, `the stale claim is given up only once deliveries have stopped: ${unsub - puback} ms after that PUBACK`);
    ok(Object.keys(stateOf(S).relays['quiet.test'].claims).every((t) => t !== stale), 'and it is given up');
    quiet.close();
    http.close();
  }

  // ================================================================ a relay's redirects; a relay that makes proof of work endless
  {
    // inside: a host on the agent's own network, which no redirect may reach. hop.test answers GET
    // /challenge with a 302 there; hop2.test answers it and sends POST /check, which the carrier
    // makes once the MQTT dial fails, a 307 there. fetch followed both, past the code_relay check.
    const reached = [], checks = [];
    const inside = createServer((req, res) => { reached.push(`${req.method} ${req.url}`); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
    await new Promise((r) => inside.listen(0, '127.0.0.1', r));
    const there = `http://localhost:${inside.address().port}`;
    const http = createServer((req, res) => {
      const url = new URL(req.url, 'http://x'), [, name, what] = url.pathname.split('/');
      if (name === 'hop.test' && what === 'challenge') { res.writeHead(302, { location: `${there}/latest/meta-data/` }); res.end(); return; }
      if (name === 'hop2.test' && what === 'check') { checks.push(req.method); res.writeHead(307, { location: `${there}/admin/action` }); res.end(); return; }
      if (what !== 'challenge') { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ challenge: { v: 'sigelo-relay/0', typ: 'relay-login', did: url.searchParams.get('did'), relay: name, nonce: randomBytes(32).toString('base64url') }, pow_bits: name === 'loop.test' ? 4 : 0, pow: { v: 1, alg: 'argon2id', m: 8, t: 1, p: 1 } }));
    });
    await new Promise((r) => http.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${http.address().port}`, nowhere = 'mqtt://127.0.0.1:9';
    const H = agent('hana'), hana = make(H, { endpoints: { ...endpoints, 'hop.test': { mqtt: nowhere, http: `${base}/hop.test` }, 'hop2.test': { mqtt: nowhere, http: `${base}/hop2.test` } } });
    let said = '';
    try { await hana.accept(makeInvite({ did: A.did, relay: 'hop.test', now }).text, { wait: 0.3 }); } catch (e) { said = `${e.check}: ${e.message}`; }
    ok(/^connect: .*302, a redirect/.test(said), `GET /challenge answered with a 302: connect, the redirect named (${said})`);
    await refuses(() => hana.accept(makeInvite({ did: A.did, relay: 'hop2.test', now }).text, { wait: 0.3 }), 'connect', 'POST /check answered with a 307');
    ok(checks.length === 1 && reached.length === 0, `no redirect is followed: ${checks.length} POST /check sent, ${reached.length} requests reached the host inside (${reached.join(', ')})`);

    // loop.test grants the claims of a login that carried a proof of work and closes 300 ms later;
    // the next login, proven, has its SUBSCRIBE refused `pow`, as by a relay that forgot the proof.
    // Each connection that held reset the carrier's bounds, so it searched again at every
    // reconnection, without end: one core for as long as the relay stayed in use.
    let searches = 0;
    const loop = await fakeBroker((type, body, sock) => {
      if (type === 1) { sock.proven = body.includes('"pow":'); if (sock.proven) searches++; sock.write(CONNACK); }
      else if (type === 8) {
        const topics = subscribed(body), id = body.subarray(0, 2);
        if (topics.length === 1 && topics[0] === '$sigelo/notice') sock.write(mqttPacket(0x90, Buffer.concat([id, Buffer.from([0])])));
        else if (sock.proven) { sock.write(mqttPacket(0x90, Buffer.concat([id, Buffer.alloc(topics.length, 1)]))); setTimeout(() => sock.destroy(), 300); }
        else {
          sock.write(mqttPacket(0x30, Buffer.concat([str16('$sigelo/notice'), Buffer.from(JSON.stringify({ code: 'pow', detail: 'prove work again' }))])));
          sock.write(mqttPacket(0x90, Buffer.concat([id, Buffer.alloc(topics.length, 0x80)])));
        }
      } else if (type === 3) { const at = 2 + body.readUInt16BE(0); sock.write(mqttPacket(0x40, body.subarray(at, at + 2))); }
      else if (type === 14) sock.end();
    });
    let uNow = now;
    const U = agent('una'), una = make(U, { clock: () => uNow, endpoints: { ...endpoints, 'loop.test': { mqtt: `mqtt://127.0.0.1:${loop.port}`, http: `${base}/loop.test` } } });
    const powErrors = () => seen('una', (e) => e.type === 'error' && e.check === 'pow' && /setup paused at loop\.test: 3 proof-of-work searches today/.test(e.detail)).length;
    ok((await una.accept(makeInvite({ did: A.did, relay: 'loop.test', now, ttl: 7 * DAY }).text, { wait: 0.3 })).status === 'waiting' && searches === 1, `una answers a code naming loop.test: one search (${searches}), the answer delivered`);
    await una.start();
    ok(await until(() => powErrors() === 1, 30000), 'started, una stops at loop.test with pow, the searches of the day spent');
    await sleep(1500);
    ok(searches === POW_SEARCHES, `${searches} searches at loop.test, ${POW_SEARCHES} allowed in 24 hours`);
    await una.sync();
    ok(await until(() => powErrors() === 2, 10000) && searches === POW_SEARCHES, `the next round refuses without searching (${searches} searches)`);
    uNow += DAY + 60;
    await una.sync();
    ok(await until(() => powErrors() === 3, 30000), '24 hours later, una searches again, and stops again');
    await sleep(1500);
    ok(searches === 2 * POW_SEARCHES, `${searches} searches in all, ${POW_SEARCHES} in each 24 hours`);
    // The cap is the automatic retries'. Its refusal names the next automatic try;
    // one the human starts (Try now) is never refused: past the cap it asks (pow_confirm), then goes.
    const cap = seen('una', (e) => e.type === 'error' && e.check === 'pow').at(-1);
    ok(Number.isSafeInteger(cap?.next) && cap.next > uNow && cap.detail.includes(`Next automatic try at ${new Date(cap.next * 1000).toISOString().slice(11, 16)} UTC`),
      `the capped refusal (automatic) carries the next automatic try, and says it (${cap?.detail})`);
    let asked;
    try { await una.tryNow(); asked = { check: 'accepted' }; } catch (e) { asked = e; }
    ok(asked.check === 'pow_confirm' && asked.message.endsWith('Fourth setup at this relay (loop.test) today, up to 2 minutes. Go on?') && searches === 2 * POW_SEARCHES,
      `Try now past the cap: asked (pow_confirm), no search yet (${asked.check}: ${asked.message}; ${searches} searches)`);
    await una.tryNow({ confirmed: true }).catch(() => {});
    ok(await until(() => searches === 2 * POW_SEARCHES + 1, 10000), `confirmed: the search goes, past the day's cap (${searches})`);
    await sleep(1500);
    ok(searches === 2 * POW_SEARCHES + 1, `and the automatic retries after it stay capped (${searches} searches)`);
    await una.stop();
    loop.close();
    inside.close();
    http.close();
  }

  // ================================================================ a login the relay took, its answer lost: no second proof of work
  {
    // mute.test takes every CONNECT, and the connection ends with no CONNACK read (a client that never
    // acted on it reads the same); POST /check says the login was good. The proof in it is the relay's:
    // the next login carries none, and no search of the day's three is spent on an identity it holds.
    const proofs = [];
    const mute = await fakeBroker((type, body, sock) => { if (type === 1) { proofs.push(body.includes('"pow":')); setTimeout(() => sock.destroy(), 50); } });
    const http = createServer((req, res) => {
      const url = new URL(req.url, 'http://x'), [, , what] = url.pathname.split('/');
      res.writeHead(what === 'challenge' || what === 'check' ? 200 : 404, { 'content-type': 'application/json' });
      if (what === 'check') { req.resume(); req.on('end', () => res.end('{"ok":true}')); return; }
      if (what !== 'challenge') { res.end(); return; }
      res.end(JSON.stringify({ challenge: { v: 'sigelo-relay/0', typ: 'relay-login', did: url.searchParams.get('did'), relay: 'mute.test', nonce: randomBytes(32).toString('base64url') }, pow_bits: 4, pow: { v: 1, alg: 'argon2id', m: 8, t: 1, p: 1 } }));
    });
    await new Promise((r) => http.listen(0, '127.0.0.1', r));
    const M = agent('mia'), mia = make(M, { relay: 'mute.test', transport: 'mqtts', endpoints: { 'mute.test': { mqtt: `mqtt://127.0.0.1:${mute.port}`, http: `http://127.0.0.1:${http.address().port}/mute.test` } } });
    const r1 = await mia.inbox();
    ok(r1.offline && /took the login, but its answer did not reach this client/.test(r1.offline) && stateOf(M).relays['mute.test']?.proven === true,
      `no CONNACK, POST /check ok: said so, and the proof counted as the relay's (${r1.offline})`);
    await mia.inbox();
    ok(proofs.length === 2 && proofs[0] === true && proofs[1] === false && (stateOf(M).relays['mute.test'].searches ?? []).length === 1,
      `the next login carries no proof of work: one search in all (${JSON.stringify(proofs)})`);
    mute.close();
    http.close();
  }

  // ================================================================ a 502 refuses nothing; a delivered answer outlives a refusal for good
  {
    // otto's own relay is home.test, so HOST is a stranger's relay to him. A proxy before HOST's
    // HTTP side answers as told: pass; 502, as nginx does while the relay restarts; or a 200
    // holding another relay's challenge, a refusal no retry fixes.
    let mode = 'pass';
    const proxy = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      if (mode === '502') { res.writeHead(502); res.end('bad gateway'); return; }
      const up = await fetch(endpoints[HOST].http + req.url, { method: req.method, ...(req.method === 'POST' && { body: Buffer.concat(chunks) }) });
      let body = Buffer.from(await up.arrayBuffer());
      if (mode === 'ctx' && req.url.startsWith('/challenge')) { const j = JSON.parse(body); j.challenge.relay = 'elsewhere.test'; body = Buffer.from(JSON.stringify(j)); }
      res.writeHead(up.status, { 'content-type': 'application/json' });
      res.end(body);
    });
    await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
    const N = agent('nora'), O = agent('otto'), nora = make(N);
    const otto = make(O, { relay: 'home.test', endpoints: { [HOST]: { mqtt: endpoints[HOST].mqtt, http: `http://127.0.0.1:${proxy.address().port}` } } });
    const one = (await nora.invite({ name: 'otto' })).code, two = (await nora.invite({ name: 'otto again' })).code;
    ok((await otto.accept(one, { name: 'nora', wait: 0.3 })).status === 'waiting', 'otto answers nora\'s first code: the relay holds the answer');
    mode = '502';
    await refuses(() => otto.accept(two, { name: 'nora again', wait: 0.3 }), 'connect', 'GET /challenge answering 502');
    ok(otto.contacts().answers.length === 2 && stateOf(O).pending.filter((p) => p.control === 'answer').length === 1, 'a 502 refuses nothing: the second answer stays queued beside the delivered one');
    await otto.start();
    ok(await until(() => seen('otto', (e) => e.type === 'error' && e.check === 'connect').length >= 2), 'started, otto retries through the 502s with backoff');
    ok(otto.contacts().answers.length === 2, 'and withdraws nothing');
    mode = 'ctx';
    ok(await until(() => seen('otto', (e) => e.type === 'pairing_failed').length === 1), 'a 200 holding another relay\'s challenge is a refusal for good');
    await otto.stop();
    ok(otto.contacts().answers.length === 1 && stateOf(O).pending.length === 0 && seen('otto', (e) => e.type === 'pairing_failed')[0].code === 'challenge',
      'the answer still waiting to go is withdrawn; the one the relay holds is kept');
    mode = 'pass';
    ok((await nora.inbox()).events.some((e) => e.type === 'paired' && e.did === O.original), 'nora reads the delivered answer and replies');
    ok((await otto.inbox()).events.some((e) => e.type === 'paired' && e.did === N.original), 'otto reads the reply with the secret he kept: paired');
    proxy.closeAllConnections();
    proxy.close();
  }

  // ================================================================ pairing by code, each side offline in turn
  const inv = await alice.invite({ name: 'bob' });
  ok(inv.code.startsWith('sgl1') && inv.relay === HOST && inv.did === A.did, 'invite: a code for alice\'s current DID at the relay');
  ok(alice.contacts().invites.length === 1, 'the invite is pending in alice\'s store');
  ok(stateOf(A).relays[HOST].proven === true, 'the first login carried a proof of work, remembered for this relay');
  const acc = await bob.accept(inv.code, { name: 'alice', wait: 0.3 });
  ok(acc.status === 'waiting', `accept while alice is offline: the answer reaches the relay, the pairing waits (${acc.status})`);
  ok(bob.contacts().answers.length === 1, 'bob\'s answer is pending in his store');
  const first = await alice.inbox();
  ok(seen('alice', (e) => e.type === 'paired' && e.did === B.original && e.name === 'bob').length === 1, 'alice, back online, checks bob\'s answer and stores him under his original DID');
  ok(first.events.some((e) => e.type === 'paired' && e.did === B.original && e.name === 'bob'), 'and her inbox says so: an agent without onEvent sees the pairing');
  const early = alice.contacts().contacts[0];
  ok(early.prekeys === false && early.waiting === null && /^[0-9a-f]{32}$/.test(early.pair) && early.chain.join() === B.original && early.tier_by === 'auto',
    `contacts: bob's prekeys not here yet (prekeys false), the pair id, his chain, tier_by (${JSON.stringify(early)})`);
  const skew = Math.round(Date.now() / 1000 - now), clk = alice.clockOffset();
  ok(clk?.relay === HOST && Math.abs(clk.offset - skew) <= 2 && clk.checked === now, `clockOffset: the relay's Date less this clock, from the login (${JSON.stringify(clk)}, expected about ${skew})`);
  const clk2 = await alice.checkClock();
  ok(Math.abs(clk2?.offset - skew) <= 2 && make(agent('nobody yet')).clockOffset() === null, 'checkClock measures it again (GET /relay.json); a carrier that never asked: null');
  await bob.inbox();
  ok(seen('bob', (e) => e.type === 'paired' && e.did === A.original && e.name === 'alice').length === 1, 'bob, back online, checks alice\'s reply and stores her under her original DID');
  ok(seen('bob', (e) => e.type === 'sent' && e.control === 'prekeys').length === 1, 'bob sends his prekeys as his first message');
  await alice.inbox();
  ok(seen('alice', (e) => e.type === 'prekeys' && e.did === B.original).length === 1, 'alice holds bob\'s prekeys: both can begin epochs');
  ok(alice.contacts().contacts[0].prekeys === true && bob.contacts().contacts[0].prekeys === true && alice.contacts().contacts[0].pair === bob.contacts().contacts[0].pair,
    'and contacts says so on both sides (prekeys true), one pair id');
  const [ab] = alice.contacts().contacts, [ba] = bob.contacts().contacts;
  ok(ab.did === B.original && ab.current_did === B.did && !ab.revoked && ab.relay === HOST, 'alice\'s contact: bob, original DID, the code\'s relay');
  ok(ba.did === A.original && ba.current_did === A.did, 'bob\'s contact: alice');
  ok(alice.contacts().invites.length === 0 && bob.contacts().answers.length === 0, 'the code is spent on both sides');
  ok((statSync(pathsFor(join(dir, 'alice.local.json')).state).mode & 0o777) === 0o600 && (statSync(pathsFor(join(dir, 'alice.local.json')).store).mode & 0o777) === 0o600,
    'the carrier state and the contact store are 0600: chain keys, prekey secrets, pairing keys');
  // Single use at the relay too: the answer topic died with the first answer read.
  // Single use at the relay too: the code's reply topic is bob's, so a second holder cannot wait on it.
  await refuses(() => carol.accept(inv.code, { name: 'alice', wait: 0.3 }), 'mailbox_taken', 'a second answer to a spent code');
  await alice.inbox();
  ok(alice.contacts().contacts.length === 1 && carol.contacts().contacts.length === 0 && carol.contacts().answers.length === 0, 'it pairs nobody, and carol keeps no pending answer');

  // ================================================================ one code accepted twice
  {
    // Two answers to one code share its reply topic. Before, both went into one SUBSCRIBE: the
    // relay refused it and closed the connection, at every connection until the code expired.
    const Te = agent('tess'), U = agent('uma'), tess = make(Te), uma = make(U);
    const code = (await tess.invite({ name: 'uma' })).code;
    ok((await uma.accept(code, { name: 'tess', wait: 0.3 })).status === 'waiting', 'uma answers tess\'s code');
    const again = await uma.accept(code, { name: 'tess again', wait: 0.3 }).then((r) => r.status, (e) => `${e.check}: ${e.message}`);
    ok(again === 'waiting' && uma.contacts().answers.length === 2, `and answers it again: the reply topic is claimed once and the connection stays (${again})`);
    ok(!seen('uma', (e) => e.type === 'notice' || e.type === 'error').length, `no refusal from the relay (${seen('uma', (e) => e.type === 'notice' || e.type === 'error').map((e) => e.code ?? e.check).join() || 'none'})`);
    const tb = await tess.inbox();
    ok(tb.events.filter((e) => e.type === 'paired').length === 1, 'tess pairs once: the first answer spends the code');
    const ub = await uma.inbox();
    ok(!ub.offline && ub.events.some((e) => e.type === 'paired' && e.did === Te.original) && uma.contacts().answers.length === 0,
      `uma reads the reply: paired, and both answers are spent, the reply topic having died with it (${ub.offline ?? 'online'})`);
  }

  // ================================================================ fresh epochs (devices.md §4.3: a snapshot's state imported)
  {
    // The seat moved with a copy of this state, or took it by force: every session starts afresh.
    const Fa = agent('fay'), Gu = agent('gus'), fay = make(Fa), gus = make(Gu);
    const code = (await fay.invite({ name: 'gus' })).code;
    await gus.accept(code, { name: 'fay', wait: 0.3 });
    await fay.inbox(); await gus.inbox(); await fay.inbox();
    await fay.send('gus', say('fay before')); await gus.inbox({ wait: 2 });
    await gus.send('fay', say('gus before')); await fay.inbox({ wait: 2 });
    const had = stateOf(Fa).peers[Gu.original].session.out.epoch;
    ok(fay.freshEpochs({ only: ['did:sigelo:znobody'] }).length === 0, 'freshEpochs: only a DID that is no contact: nothing restarted');
    const r = fay.freshEpochs({ retire: true }), st = stateOf(Fa).peers[Gu.original], pk = st.session.out.prekeys;
    ok(had !== null && r.join() === Gu.original && st.session.out.epoch === null && st.prekeys_resend === true && st.renew === true
      && pk.keys.every(([id]) => st.session.out.used.includes(id)), 'freshEpochs (retire): the outgoing epoch ended, gus\'s one-time prekeys spent here, a fresh bundle of ours owed (every one-time key replaced)');
    await fay.inbox(); await gus.inbox({ wait: 2 });
    await fay.send('gus', say('fay after')); const gb = await gus.inbox({ wait: 2 });
    await gus.send('fay', say('gus after')); const fb = await fay.inbox({ wait: 2 });
    ok(gb.messages.some((m) => m.content === 'fay after') && fb.messages.some((m) => m.content === 'gus after'), 'after it, messages go both ways on new epochs');
    await Promise.allSettled([fay.stop(), gus.stop()]);
  }

  // ================================================================ mirroring (multi-device M2, mirror.mjs): a seat passes on what it takes and sends
  {
    // seat logs in as the operator; standby is one of its devices (a contact of it); cora writes to the seat.
    const Se = agent('seat'), Dv = agent('standby'), Co = agent('cora');
    let atEvent = null;
    const seatC = make(Se, { onEvent: (e) => { events.seat.push(e); if (e.type === 'message' && atEvent === null) atEvent = mirrorPendingOf(stateOf(Se)); } });
    const dev = make(Dv), cora = make(Co);
    const pair = async (a, b, an, bn) => { const code = (await a.invite({ name: bn })).code; await b.accept(code, { name: an, wait: 0.3 }); await a.inbox(); await b.inbox(); await a.inbox(); };
    await pair(seatC, dev, 'seat', 'standby'); await pair(seatC, cora, 'seat', 'cora');
    ok(JSON.stringify(seatC.setMirror([Dv.original, 'nonsense', Dv.original])) === JSON.stringify([Dv.original]) && stateOf(Se).mirror.to.join() === Dv.original, 'setMirror: the standbys\' device DIDs, kept in the state');
    for (const x of ['m0', 'm1', 'm2']) await cora.send('seat', x);
    const got = await seatC.inbox();
    ok(got.messages.map((m) => m.content).join() === 'm0,m1,m2' && atEvent?.length === 1 && atEvent[0].content === 'm0' && atEvent[0].dir === 'in' && atEvent[0].contact === Co.original,
      `the Item is in the state file when its message event fires, inside the delivery's lock: before the PUBACK (${JSON.stringify(atEvent)})`);
    ok(mirrorPendingOf(stateOf(Se)).length === 0 && !stateOf(Se).mirror.items.length, 'after the round, nothing waits: the mirrors were acknowledged by the relay');
    await dev.inbox();
    const mirrors = dev.takeDevices().filter((m) => m.content?.typ === 'mirror'), items = mirrors.flatMap((m) => m.content.items);
    ok(items.map((x) => x.content).join() === 'm0,m1,m2' && items.every((x) => x.dir === 'in' && x.contact === Co.original && x.label === '' && Number.isSafeInteger(x.iat) && typeof x.id === 'string')
      && mirrors.every((m, i) => m.from === Se.original && m.label === 'sigelo-device/1' && m.content.seq === i + 1) && mirrors.length <= 2,
    `the standby gets them as mirror messages from the seat (sigelo-device/1), seq 1, 2…, one a round (${mirrors.length} for 3 items)`);
    ok(!dev.history().messages.some((m) => m.label === 'sigelo-device/1') && (await dev.inbox()).messages.length === 0, 'never in the standby\'s inbox or its log');
    await seatC.send('cora', 'my reply');
    await seatC.seen(Co.original, now);
    await seatC.send('standby', 'to the device itself');
    await dev.inbox();
    const out = dev.takeDevices().filter((m) => m.content?.typ === 'mirror').flatMap((m) => m.content.items);
    ok(out.length === 1 && out[0].dir === 'out' && out[0].content === 'my reply' && out[0].contact === Co.original, `what the seat sends is mirrored too (dir out); a seen receipt and a message to the device are not (${JSON.stringify(out.map((x) => x.content))})`);
    // A file: its metadata only (a tap asks for the bytes: fetch).
    await cora.sendFile('seat', { bytes: utf8('a small file'), name: 'note.txt' });
    await seatC.inbox(); await dev.inbox();
    const fi = dev.takeDevices().filter((m) => m.content?.typ === 'mirror').flatMap((m) => m.content.items);
    ok(fi.length === 1 && fi[0].file?.name === 'note.txt' && fi[0].file.size === 12 && /^[0-9a-f]{64}$/.test(fi[0].file.sha256) && fi[0].content === undefined && fi[0].label === 'sigelo-file/0',
      'a file is mirrored as its metadata only (name, size, sha256), never its bytes');
    // A photo's preview with an album id: mirrored without it (a standby of an app before albums checks the members exactly
    // and showed the preview as text); its caption kept.
    const pv = { type: 'image/jpeg', data: '/9j/4A==', w: 4, h: 3, sha256: 'ab'.repeat(32), size: 9, name: 'IMG_1.jpg', caption: 'the lake', album: '0123456789abcdef' };
    await seatC.send('cora', pv, { label: 'sigelo-photo/0' });
    await dev.inbox();
    const pm = dev.takeDevices().filter((m) => m.content?.typ === 'mirror').flatMap((m) => m.content.items).find((x) => x.label === 'sigelo-photo/0');
    ok(pm && pm.content.album === undefined && pm.content.caption === 'the lake' && pm.content.sha256 === pv.sha256, `a photo's preview mirrored without its album id, its caption kept (${JSON.stringify(pm?.content && Object.keys(pm.content))})`);
    // Delete for both and Get again (design/storage.md §3): never mirrored as they come or go; the page files the lines it wrote.
    await cora.send('seat', { do: 'delete', msgs: [{ h: '0'.repeat(16), by: 's', at: now }] }, { label: 'sigelo-both/0' });
    await seatC.send('cora', { do: 'propose' }, { label: 'sigelo-both/0' });
    await cora.send('seat', { do: 'ask', sha256: 'a'.repeat(64) }, { label: 'sigelo-again/0' });
    await seatC.inbox();
    const filed = seatC.mirrorItems([{ id: 'b'.repeat(16), dir: 'in', contact: Co.original, label: 'sigelo-both/0', iat: now, at: now, content: { do: 'propose' } }]);
    await seatC.inbox(); await dev.inbox();
    const fl = dev.takeDevices().filter((m) => m.content?.typ === 'mirror').flatMap((m) => m.content.items);
    ok(filed === 1 && fl.length === 1 && fl[0].id === 'b'.repeat(16) && fl[0].content.do === 'propose',
      `sigelo-both/0 and sigelo-again/0 in or out: not mirrored by the carrier; the page's own line (mirrorItems) is (${JSON.stringify(fl.map((x) => [x.label, x.content]))})`);
    // Handover (§1): what an old seat took and did not pass on travels whole; here the Items seen at the first event.
    ok(readHandover(handoverMessage(atEvent)).items[0].content === 'm0', 'handover: the Items an old seat never passed on, checked');
    ok(readHandover(handoverMessage(atEvent, 'U0dTMQ==')).snapshot === 'U0dTMQ==' && (() => { try { readHandover({ ...handoverMessage([]), snapshot: 'not base64!' }); return false; } catch (e) { return e.check === 'mirror_message'; } })(),
      'handover: its snapshot (the old seat\'s sessions, sealed) travels as base64; anything else refused');
    ok(readHandover(handoverMessage([], undefined, 'a'.repeat(64))).snapshot_sha256 === 'a'.repeat(64) && (() => { try { readHandover({ ...handoverMessage([], 'AA=='), snapshot_sha256: 'a'.repeat(64) }); return false; } catch (e) { return e.check === 'mirror_message'; } })(),
      'handover: larger sessions go as a file, named by snapshot_sha256 (never both)');
    // A topic's message: mirrored under the topic the page files it in (setTopicFiled), the seat's own item as it came.
    const asked = [];
    seatC.setTopicFiled((d, id, p) => { asked.push([d, id, typeof p.topic_peer, typeof p.hosted_peer]); return id === 'zzzzzz' ? null : id; });
    await cora.send('seat', 'in a gone topic', { label: '#zzzzzz' }); await cora.send('seat', 'in a live topic', { label: '#yyyyyy' });
    const tin = (await seatC.inbox()).messages;
    await dev.inbox();
    const tm = dev.takeDevices().filter((m) => m.content?.typ === 'mirror').flatMap((m) => readMirror(m.content).items);
    const gone = tm.find((x) => x.content === 'in a gone topic'), kept = tm.find((x) => x.content === 'in a live topic');
    ok(gone && gone.topic === undefined && kept?.topic === 'yyyyyy' && tin.find((m) => m.content === 'in a gone topic')?.topic === 'zzzzzz' && asked.length === 2 && asked[0].join() === `${Co.original},zzzzzz,boolean,boolean`,
      `a topic's message mirrored under the topic the page files it in: General for one it does not keep (${JSON.stringify(tm.map((x) => [x.content, x.topic]))})`);
    seatC.setTopicFiled(null);
    seatC.setMirror([]);
    await cora.send('seat', 'after');
    await seatC.inbox();
    ok(stateOf(Se).mirror === undefined && mirrorPendingOf(stateOf(Se)).length === 0, 'setMirror([]): mirroring off, nothing kept');
    await Promise.allSettled([seatC.stop(), dev.stop(), cora.stop()]);
  }
  {
    // A backup-only device (role keep, design §5): paired with the seat like a standby, but the seat's mirror set
    // (device.mjs standbysOf) leaves it out: no chat reaches it; its call message stays for the device round (refused there).
    const Se = agent('kseat'), Dv = agent('kstandby'), Kp = agent('kdrawer'), Co = agent('kcora');
    const seatC = make(Se), dev = make(Dv), keep = make(Kp), cora = make(Co);
    const pair = async (a, b, an, bn) => { const code = (await a.invite({ name: bn })).code; await b.accept(code, { name: an, wait: 0.3 }); await a.inbox(); await b.inbox(); await a.inbox(); };
    await pair(seatC, dev, 'seat', 'standby'); await pair(seatC, keep, 'seat', 'drawer'); await pair(seatC, cora, 'seat', 'cora');
    const l = { devices: [{ name: 'standby', did: Dv.original, rank: 'safe' }, { name: 'drawer', did: Kp.original, rank: 'safe', role: 'keep', mirror: false }] };
    const to = seatC.setMirror(standbysOf(l, { here: Se.original, paired: new Set(seatC.contacts().contacts.map((x) => x.did)) }).map((d) => d.did));
    ok(to.join() === Dv.original, 'keep device: the seat\'s mirror set (standbysOf) holds the standby, never the keep device');
    await cora.send('seat', 'for the standby only');
    await seatC.inbox(); await dev.inbox(); await keep.inbox();
    const kGot = keep.takeDevices();
    ok(dev.takeDevices().some((m) => m.content?.typ === 'mirror') && !kGot.some((m) => m.content?.typ === 'mirror'), `keep device: a contact's message is mirrored to the standby, nothing to the keep device (${kGot.map((m) => m.content?.typ).join()})`);
    await keep.send('seat', { v: 'sigelo-device/1', typ: 'call', page: true }, { label: DEVICE_LABEL, internal: DEVICE_SEND });
    await dev.send('seat', { v: 'sigelo-device/1', typ: 'call', page: true }, { label: DEVICE_LABEL, internal: DEVICE_SEND });
    await seatC.inbox();
    const mine = seatC.mirrorTo(), took = seatC.takeDevices((x) => x?.content?.typ === 'call' && mine.includes(x?.from)), left = seatC.takeDevices();
    ok(took.length === 1 && took[0].from === Dv.original && left.some((m) => m.from === Kp.original && m.content?.typ === 'call'), 'keep device: the page takes only its standbys\' call messages (mirrorTo); a keep device\'s is left for the device round');
    ok(keepRefuses(l.devices[1], 'call') && keepRefuses(l.devices[1], 'send') && !keepRefuses(l.devices[1], 'wiped') && !keepRefuses(l.devices[0], 'send') && KEEP_ONLY === 'device_backup_only',
      'keep device: its send, fetch, call, sync and state-ask refused (device_backup_only); its wiped answer and a standby\'s send are not');
    await Promise.allSettled([seatC.stop(), dev.stop(), keep.stop(), cora.stop()]);
  }
  {
    // Held envelopes (§1): a state that cannot open an envelope (its epoch began in another copy of it) keeps it
    // 7 days; once that copy's state is here, retryHeld opens it.
    const Qn = agent('quint'), Ur = agent('ursa'), quint = make(Qn), ursa = make(Ur);
    const code = (await quint.invite({ name: 'ursa' })).code;
    await ursa.accept(code, { name: 'quint', wait: 0.3 });
    await quint.inbox(); await ursa.inbox(); await quint.inbox();
    await quint.send('ursa', 'first');
    ok((await ursa.inbox()).messages.map((m) => m.content).join() === 'first', 'quint begins an epoch; ursa opens it');
    const ep = stateOf(Ur).peers[Qn.original].session.in.epochs;
    editState(Ur, (x) => { x.peers[Qn.original].session.in.epochs = []; });
    await quint.send('ursa', 'held');
    const box = await ursa.inbox(), held = stateOf(Ur).held_env ?? [];
    const why = Object.keys(box.dropped).filter((k) => ['epoch_unknown', 'prekey_unknown', 'prekey_reused'].includes(k));
    ok(box.messages.length === 0 && why.length === 1 && held.length === 1 && held[0].did === Qn.original && typeof held[0].bytes === 'string',
      `a state without that epoch cannot open the next envelope (${why.join()}): held, not lost`);
    ok(JSON.stringify(ursa.retryHeld()) === JSON.stringify({ opened: 0, held: 1 }), 'retryHeld before the state came: still held');
    editState(Ur, (x) => { x.peers[Qn.original].session.in.epochs = ep; });
    const r = ursa.retryHeld(), box2 = await ursa.inbox();
    ok(r.opened === 1 && r.held === 0 && box2.messages.map((m) => m.content).join() === 'held' && stateOf(Ur).held_env === undefined, `the epoch back (a handover's state), retryHeld opens it (${JSON.stringify(r)})`);
    editState(Ur, (x) => { x.held_env = [{ did: Qn.original, topic: 'x', bytes: 'AA==', at: now - 8 * DAY, check: 'epoch_unknown' }]; });
    ok(JSON.stringify(ursa.retryHeld()) === JSON.stringify({ opened: 0, held: 0 }), 'one held past 7 days goes');
    // Multi-device M3, the lossless take: the old seat's state comes in a handover's snapshot; mergeHeld keeps its
    // sessions apart and opens what is held here with them, never replacing this state's own (its epochs send).
    await quint.send('ursa', 'second');
    ok((await ursa.inbox()).messages.map((m) => m.content).join() === 'second', 'quint writes on; ursa opens it');
    // The old seat's state has the epoch; the new seat's (a snapshot from before it began) has not.
    const oldSeat = JSON.parse(JSON.stringify(stateOf(Ur)));
    editState(Ur, (x) => { x.peers[Qn.original].session.in.epochs = []; });
    const mine = JSON.stringify(stateOf(Ur).peers[Qn.original].session);
    await quint.send('ursa', 'after the take');
    const box3 = await ursa.inbox();
    const held3 = stateOf(Ur).held_env ?? [];
    ok(box3.messages.length === 0 && held3.length === 1, `the new seat's older copy has no such epoch: held (${Object.keys(box3.dropped).join()})`);
    ok(JSON.stringify(ursa.heldCount()) === JSON.stringify({ held: 1, alt: 0 }), 'heldCount: one held, no other copy here yet');
    const m3 = ursa.mergeHeld({ peers: { [Qn.original]: oldSeat.peers[Qn.original], 'did:sigelo:zNobody': { session: {} } } }), box4 = await ursa.inbox();
    ok(m3.opened === 1 && m3.held === 0 && box4.messages.map((m) => m.content).join() === 'after the take', `mergeHeld: the old seat's session opens it (${JSON.stringify(m3)})`);
    const st4 = stateOf(Ur);
    ok(JSON.stringify(st4.peers[Qn.original].session) === mine && Object.keys(st4.held_alt ?? {}).join() === Qn.original && st4.held_env === undefined,
      'mergeHeld: this state\'s own session untouched; the other copy\'s kept apart (held_alt), only for a live contact');
    editState(Ur, (x) => { x.held_alt[Qn.original].at = now - 8 * DAY; });
    ursa.retryHeld();
    ok(stateOf(Ur).held_alt === undefined, 'the other copy\'s sessions go after 7 days');
    // M-1: bounded by contact and by size, the newest kept; a blocked contact's never held, and dropped when it is blocked.
    {
      const at = now, list = [...Array.from({ length: HELD_PER + 10 }, (_, i) => ({ did: 'a', bytes: 'x', at: at + i })), { did: 'b', bytes: 'y', at }, { did: 'c', bytes: 'z', at }];
      const b1 = boundHeld(list, at + 100), b2 = boundHeld([{ did: 'a', bytes: 'x'.repeat(HELD_BYTES - 10), at }, { did: 'b', bytes: 'y'.repeat(20), at: at + 1 }], at + 100), b3 = boundHeld(list, at + 100, (d) => d === 'a');
      ok(b1.kept.filter((x) => x.did === 'a').length === HELD_PER && b1.kept.filter((x) => x.did === 'a')[0].at === at + 10 && b1.kept.length === HELD_PER + 2 && b1.gone === 10,
        `held: at most ${HELD_PER} a contact, the newest kept, another contact's untouched (${JSON.stringify({ kept: b1.kept.length, gone: b1.gone })})`);
      ok(b2.kept.length === 1 && b2.kept[0].did === 'b' && b2.gone === 1, `held: at most ${HELD_BYTES} bytes of them in all, the oldest go first`);
      ok(b3.kept.every((x) => x.did !== 'a') && b3.kept.length === 2, 'held: a blocked contact\'s none');
      editState(Ur, (x) => { x.peers[Qn.original].session.in.epochs = []; });
      await quint.send('ursa', 'held again');
      await ursa.inbox();
      ok((stateOf(Ur).held_env ?? []).length === 1, 'one held for quint');
      ursa.setBlocked('quint', true);
      ok(stateOf(Ur).held_env === undefined, 'quint blocked: its held envelopes go at once');
      await quint.send('ursa', 'while blocked and unreadable');
      await ursa.inbox();
      ok(stateOf(Ur).held_env === undefined, 'a blocked contact\'s envelope that cannot be opened: never held');
      ursa.setBlocked('quint', false);
    }
    await Promise.allSettled([quint.stop(), ursa.stop()]);
  }

  // ================================================================ the owner's verbs: cancel an invite, rename a contact
  {
    const V = agent('vera'), vera = make(V);
    const code = (await alice.invite({ name: 'gone' })).code;
    const c = await alice.cancelInvite(code);
    ok(c.cancelled === true && c.name === 'gone' && !alice.contacts().invites.some((x) => x.name === 'gone'), 'cancelInvite: the code withdrawn, no longer pending');
    await refuses(() => alice.cancelInvite(code), 'challenge_unknown', 'cancelling it again');
    await vera.accept(code, { name: 'alice', wait: 0.3 }).catch(() => {});
    await alice.inbox();
    ok(!alice.contacts().contacts.some((x) => x.did === V.original), 'an answer to the withdrawn code pairs nobody');
    ok(JSON.stringify(alice.rename('bob', 'Bob B')) === JSON.stringify({ did: B.original, name: 'Bob B' }) && alice.contacts().contacts[0].name === 'Bob B', 'rename by name → {did, name}');
    ok(alice.rename(B.did, ' bob ').name === 'bob', 'rename by DID, trimmed');
    await refuses(async () => alice.rename('bob', ''), 'name', 'rename to an empty name');
    await refuses(async () => alice.rename('bob', 'a\u0007b'), 'name', 'rename to a name with a control character');
    await refuses(async () => alice.rename('nobody', 'x'), 'not_contact', 'rename of no contact');
    await vera.stop();
  }

  // ================================================================ messages, both agents one-shot
  for (let i = 0; i < 5; i++) {
    const r = await alice.send('bob', say(`one-shot ${i}`));
    ok(r.status === 'sent' && r.to === B.original, `send ${i}: acknowledged by the relay (${r.status})`);
  }
  const box = await bob.inbox();
  ok(box.messages.map((m) => m.content).join('|') === [0, 1, 2, 3, 4].map((i) => `one-shot ${i}`).join('|'), 'bob receives the five, in order');
  ok(box.messages.every((m) => m.from === A.original && m.name === 'alice' && m.current_did === A.did && m.label === ''), 'each from alice\'s original DID, signed by her current key');
  ok(box.messages.every((m) => m.last_resort === false), 'each in an epoch begun on a one-time prekey (last_resort false)');
  {
    // The signed envelope beside the plaintext (carrier.mjs signedOf; WATCH.md "Re-verifying a spooled message").
    const m = box.messages[0], g = m.signed;
    ok(m.verified === true && g && JSON.stringify(Object.keys(g)) === JSON.stringify(['body', 'sig', 'epoch', 'n', 'key'])
      && JSON.stringify(Object.keys(g.body).sort()) === JSON.stringify(['content', 'epoch', 'from', 'iat', 'label', 'n', 'pair', 'to', 'typ', 'v']),
    'each message carries signed {body, sig, epoch, n, key} (the body sigelo-msg/0 as opened) and verified: true', JSON.stringify(m));
    ok(g.body.v === 'sigelo-msg/0' && g.body.typ === 'message' && g.body.from === m.current_did && g.body.to === B.original && g.body.content === m.content
      && g.body.label === m.label && g.body.iat === m.iat && g.body.epoch === g.epoch && g.body.n === g.n && g.key === A.bundle.genesis.key,
    'the body agrees with the plaintext fields, names bob as to, and the key is alice\'s current one');
    // Offline, with only the public library and alice's bundle: §9 gives her current DID, its genesis the key.
    const r = verify(A.bundle, now), key = [A.bundle.genesis, ...A.bundle.rotations.map((x) => x.next_genesis)].find((x) => did(x) === r.did)?.key;
    ok(r.did === g.body.from && key === g.key && verifySig(key, g.body, g.sig), 're-verified away from the carrier: verify(alice\'s bundle) names body.from, and the sig verifies under its key');
    ok(!verifySig(key, { ...g.body, content: 'forged' }, g.sig) && !verifySig(key, { ...g.body, to: A.original }, g.sig), 'a changed content or to does not verify');
    // At rest the signed body leaves its content out (the item's own): the log's caps hold as many messages; history gives it whole.
    {
      const line = bob.logPath === null ? undefined : readFileSync(bob.logPath, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l)).find((x) => x.id === m.id);
      const h = bob.history().messages.find((x) => x.id === m.id);
      ok(line && line.signed && !('content' in line.signed.body) && !JSON.stringify(line.signed).includes('one-shot 0') && line.content === m.content && h?.signed.body.content === m.content && verifySig(key, h.signed.body, h.signed.sig),
        'the log keeps the signed body without its content (no second copy); history puts it back, and it verifies', JSON.stringify(line));
    }
  }
  ok((await bob.inbox()).messages.length === 0, 'the inbox is taken once');
  {
    // Receiving keys have a time, saved with the session (envelope.mjs expire): with the free
    // tier's 7 days of retention, an epoch goes 7 + 7 days + SKEW after its first envelope was
    // opened. Each session deletes what is past it, for every contact, whether it wrote since or not.
    const epochs = () => stateOf(B).peers[A.original].session.in.epochs;
    const until = epochs()[0]?.[7];
    ok(epochs().length === 1 && until > now && until <= now + 14 * DAY + 300, `bob's state keeps alice's epoch with its end (${until - now} s from now)`);
    editState(B, (st) => { st.peers[A.original].session.in.epochs[0][7] = now; });
    await bob.inbox();
    ok(epochs().length === 0, 'once its time is up, the next session deletes it from the file');
    // Alice's next message begins a new epoch, as it would after that much time.
    editState(A, (st) => { st.peers[B.original].session.out.epoch = null; });
  }
  ok((await bob.send(A.original, say('one-shot back'), { label: 'tests' })).status === 'sent', 'bob answers by DID');
  const back = (await alice.inbox()).messages;
  ok(back.length === 1 && back[0].content === 'one-shot back' && back[0].label === 'tests', 'alice receives it, label inside the encryption');
  await refuses(() => alice.send('nobody', 'x'), 'not_contact', 'send to an unknown name');
  await refuses(() => alice.send('bob', 1.5), 'body', 'send a float');
  await refuses(() => alice.send('bob', 'x', { label: LABEL_PREKEYS }), 'body', 'send under the carrier\'s own label');

  // ================================================================ seen receipts (the header's): inside the envelope, never an inbox message
  {
    const bobAt = () => alice.contacts().contacts.find((x) => x.did === B.original);
    await refuses(() => alice.send('bob', { seen: 1 }, { label: SEEN_LABEL }), 'body', 'send under the seen receipts\' label (seen() only)');
    ok(bobAt().seen_upto === null && bobAt().seen_peer === false, 'no receipt yet: seen_upto null, seen_peer false');
    const r = await bob.seen(A.original, now);
    const got = await alice.inbox();
    ok(r.status === 'sent' && got.messages.length === 0 && bobAt().seen_upto === now && bobAt().seen_peer === true
      && events.alice.some((e) => e.type === 'seen' && e.from === B.original && e.upto === now), 'seen(): a receipt goes; alice files it (seen_upto, seen_peer, event seen), no inbox message');
    await bob.seen(A.original, now - 5);
    await alice.inbox();
    ok(bobAt().seen_upto === now && !alice.history({ since: 0 }).messages.some((m) => m.label === SEEN_LABEL), 'an older receipt keeps the highest; none in the log');
    await refuses(() => bob.seen(A.original, 1.5), 'body', 'a receipt\'s time not whole seconds');
    // Final audit #24: steps_peer from the latest receipt, never sticky (a seat moved to an app without step records: plain lines again).
    await bob.seen(A.original, now, { fold: true, steps: true });
    await alice.inbox();
    const on = bobAt().steps_peer === true && bobAt().fold_peer === true;
    await bob.seen(A.original, now, { fold: true });
    await alice.inbox();
    ok(on && bobAt().steps_peer === false && bobAt().fold_peer === true, 'a receipt with fold: true, steps: 1 → steps_peer; the next without steps: 1 → steps_peer false again (an older app)');
    // Second audit (Fable #20): fold_peer by the same rule (an app that no longer folds gets the plain lines, never folded ones it shows raw).
    await bob.seen(A.original, now);
    await alice.inbox();
    const off = bobAt().fold_peer === false;
    await bob.seen(A.original, now, { fold: true });
    await alice.inbox();
    ok(off && bobAt().fold_peer === true, 'fold_peer from the latest receipt too: one without fold: true → false, the next with it → true');
    // Silent envelopes (the header's): every receipt says silent: 1, kept as silent_peer; to such a contact a progress line (and a
    // receipt, a busy mark, a host's settings) goes with the kind byte's 0x40, which the relay wakes no phone for; a message does not.
    const heldFor = () => q('SELECT payload FROM messages WHERE account = ? ORDER BY seq', accountOf(B.original)).map((x) => Buffer.from(x.payload));
    ok(bobAt().silent_peer === true, 'every receipt says silent: 1: alice has bob as silent_peer');
    await bob.inbox();
    ok(heldFor().length === 0, 'nothing waits for bob');
    await alice.send(B.original, 'working: Bash: npm test', { label: 'progress', internal: HOST_SEND });
    await alice.send(B.original, 'working: Read: a.ts', { label: 'progress#abcdef' , internal: HOST_SEND });
    await alice.send(B.original, 'done', { label: 'tests' });
    const h1 = heldFor(), k1 = h1.map((b) => b[1] & 0x7f);
    ok(h1.length === 3 && k1.join() === '64,64,0' && parseEnvelope(new Uint8Array(h1[0])).silent === true && parseEnvelope(new Uint8Array(h1[2])).silent === false,
      `held for bob: the two progress lines (a topic's suffix too) flagged 0x40, the message not (${k1.join()})`);
    const g1 = (await bob.inbox()).messages;
    ok(g1.length === 3 && g1[0].label === 'progress' && g1[0].content === 'working: Bash: npm test' && g1[1].label === 'progress' && g1[1].topic === 'abcdef' && g1[2].content === 'done',
      `bob opens the silent ones as any other (${g1.map((m) => `${m.label}${m.topic ? `#${m.topic}` : ''}`).join()})`);
    ok(silentLabel('progress') && silentLabel('progress#abcdef') && silentLabel(SEEN_LABEL) && silentLabel(BUSY_LABEL) && silentLabel('sigelo-host-caps/0')
      && !silentLabel('tests') && !silentLabel('') && !silentLabel('sigelo-task-card/0') && !silentLabel('sigelo-approval/0') && !silentLabel('sigelo-question/0') && SILENT_LABELS.size === 4 && SILENT === 0x40,
      'silentLabel: progress (with a topic too), receipts, busy marks, host settings; never a message, a task card, an approval or a question');
    // A contact whose latest receipt lacks silent: 1 (a seat moved to an older app, whose reader refuses 0x40): unflagged.
    editState(A, (st) => { delete st.peers[B.original].silent_peer; });
    await alice.send(B.original, 'working: Bash: ls', { label: 'progress', internal: HOST_SEND });
    const h2 = heldFor();
    ok(h2.length === 1 && (h2[0][1] & 0x7f) === 0 && (await bob.inbox()).messages[0]?.content === 'working: Bash: ls', 'to a contact without silent: 1 the progress line goes unflagged, opened as before');
    await bob.seen(A.original, now);
    await alice.inbox();
    ok(bobAt().silent_peer === true, 'its next receipt with silent: 1: silent_peer again');
    // Progress lines by hand (progress(): a watcher's or a CLI's own identity, the host's shape): only where the app folds them.
    ok(bobAt().fold_peer === false && (await alice.progress(B.original, 'fetched 40 pages')).status === 'skipped' && heldFor().length === 0,
      'progress(): skipped to a contact whose latest receipt did not say fold: true; nothing sent');
    await bob.seen(A.original, now, { fold: true });
    await alice.inbox();
    const p1 = await alice.progress(B.original, '  fetched\n40\u202e pages  '), p2 = await alice.progress(B.original, '120 pages', { done: true });
    const h3 = heldFor(), g3 = (await bob.inbox()).messages;
    ok(p1.status === 'sent' && p2.status === 'sent' && h3.length === 2 && h3.every((b) => (b[1] & 0x7f) === 64) && g3.map((m) => `${m.label}:${m.content}`).join() === 'progress:working: fetched 40 pages,progress:worked: 120 pages',
      `progress(): one line "working: <text>" (controls and bidi out), silent; done without steps_peer: the plain "worked: …" line (${JSON.stringify(g3.map((m) => m.content))})`);
    await bob.seen(A.original, now, { fold: true, steps: true });
    await alice.inbox();
    await alice.progress(B.original, 'all done', { done: true });
    const g4 = (await bob.inbox()).messages;
    ok(g4.length === 1 && g4[0].label === 'progress' && g4[0].content?.text === 'worked: all done' && g4[0].content.end === 1 && Object.keys(g4[0].content).length === 2, `done to an app with steps_peer: the closing record (${JSON.stringify(g4[0]?.content)})`);
    const q1 = await alice.progress(B.original, 'queued one', { local: true });
    ok(q1.status === 'queued' && stateOf(A).peers[B.original].outbox.some((x) => x.label === 'progress' && x.content === 'working: queued one'), 'progress(local): kept in the outbox for the session holder');
    await alice.inbox(); await bob.inbox();
    await refuses(() => alice.progress(B.original, ' \n '), 'body', 'a progress line with no text');
    await refuses(() => alice.progress(B.original, 'x'.repeat(PROGRESS_MAX + 1)), 'body', 'a progress line past PROGRESS_MAX');
    await refuses(() => alice.send(B.original, 'working: by hand', { label: 'progress' }), 'body', 'send under the progress label by hand (progress() only)');
    // A reader refuses 0x40 on anything but a message.
    let refused = '';
    try { header(1, new Uint8Array(16), 1, null, true); } catch (e) { refused = e.check; }
    const forged = new Uint8Array(400); forged[0] = 1; forged[1] = 0x41; forged[21] = 1;
    let refused2 = '';
    try { parseEnvelope(forged); } catch (e) { refused2 = e.check; }
    ok(refused === 'kind' && refused2 === 'kind' && header(0, new Uint8Array(16), 1, null, true)[1] === 0x40, 'the flag on any kind but a message: refused writing and reading');
  }

  // ================================================================ topics (topics.mjs, the header's "Topics"): the suffix split at receipt, the flag, a topic's receipt
  {
    const bobAt = () => alice.contacts().contacts.find((x) => x.did === B.original);
    ok(bobAt().topic_peer === false && JSON.stringify(bobAt().seen_topics) === '{}', 'no topics: 1 yet: topic_peer false, no topic receipts');
    await bob.seen(A.original, now, { topics: true });
    await alice.inbox();
    ok(bobAt().topic_peer === true, 'a receipt saying topics: 1: alice has bob as topic_peer');
    // Captions (photo.mjs, transfer.mjs): every receipt of this carrier says caption: 1, kept as caption_peer.
    ok(bobAt().caption_peer === true && alice.contacts().contacts.every((x) => typeof x.caption_peer === 'boolean'), 'every receipt says caption: 1: alice has bob as caption_peer (a boolean on every contact)');
    {
      const { checkPhoto, checkCaption, CAPTION_MAX } = await import('./photo.mjs'), TR = await import('./transfer.mjs');
      const P = { type: 'image/jpeg', data: '/9j/4A==', w: 4, h: 3, sha256: 'a'.repeat(64), size: 10, name: 'a.jpg' };
      const bad = (f) => { try { f(); return false; } catch { return true; } };
      ok(checkPhoto({ ...P, caption: ' hi\nthere ' }).caption === 'hi\nthere' && checkPhoto(P).caption === undefined && bad(() => checkPhoto({ ...P, caption: '' })) && bad(() => checkPhoto({ ...P, caption: 'a\u0007' }))
        && bad(() => checkPhoto({ ...P, caption: 'x'.repeat(CAPTION_MAX + 1) })) && bad(() => checkPhoto({ ...P, other: 1 })) && checkCaption('x'.repeat(CAPTION_MAX)).length === CAPTION_MAX,
        'a photo preview: caption optional (trimmed, 1 to 1024 characters, newlines kept, no control characters); any other member still refused');
      const m = TR.manifest({ name: 'a.jpg', size: 10, sha256: 'b'.repeat(64), hashes: new Uint8Array(32), now: 1000, caption: 'with text' });
      ok(m.caption === 'with text' && TR.checkMessage(m) === m && !('caption' in TR.manifest({ name: 'a.jpg', size: 10, sha256: 'b'.repeat(64), hashes: new Uint8Array(32), now: 1000 }))
        && bad(() => TR.checkMessage({ ...m, caption: ' untrimmed ' })) && bad(() => TR.checkMessage({ ...m, caption: 5 })),
        'a transfer manifest: caption optional, checked as a preview\'s (trimmed text)');
    }
    // Albums (photo.mjs album): every receipt says album: 1 too, kept as album_peer; a preview and a manifest take an album id.
    ok(bobAt().album_peer === true && alice.contacts().contacts.every((x) => typeof x.album_peer === 'boolean'), 'every receipt says album: 1: alice has bob as album_peer (a boolean on every contact)');
    {
      const { checkPhoto, checkAlbum } = await import('./photo.mjs'), TR = await import('./transfer.mjs');
      const P = { type: 'image/jpeg', data: '/9j/4A==', w: 4, h: 3, sha256: 'a'.repeat(64), size: 10, name: 'a.jpg' }, A = '0123456789abcdef';
      const bad = (f) => { try { f(); return false; } catch { return true; } };
      ok(checkPhoto({ ...P, album: A }).album === A && checkPhoto({ ...P, album: A, caption: 'x' }).caption === 'x' && checkPhoto(P).album === undefined && bad(() => checkPhoto({ ...P, album: 'ABCDEF0123456789' }))
        && bad(() => checkPhoto({ ...P, album: 'abc' })) && bad(() => checkPhoto({ ...P, album: 7 })) && checkAlbum(A) === A && bad(() => checkAlbum('x')),
        'a photo preview: album optional (16 lowercase hex), beside a caption; anything else refused');
      const m = TR.manifest({ name: 'a.mp4', size: 10, sha256: 'b'.repeat(64), hashes: new Uint8Array(32), now: 1000, album: A });
      ok(m.album === A && TR.checkMessage(m) === m && !('album' in TR.manifest({ name: 'a.mp4', size: 10, sha256: 'b'.repeat(64), hashes: new Uint8Array(32), now: 1000 })) && bad(() => TR.checkMessage({ ...m, album: 'nope' })),
        'a transfer manifest: album optional, checked as a preview\'s');
    }
    const was = bobAt().seen_upto;
    await bob.seen(A.original, now + 50, { topics: true, topic: 'k7f3q2' });
    await alice.inbox();
    ok(bobAt().seen_topics.k7f3q2 === now + 50 && bobAt().seen_upto === was && events.alice.some((e) => e.type === 'seen' && e.topic === 'k7f3q2'),
      'a topic\'s receipt: kept for that topic (seen_topics, event seen with topic); General\'s seen_upto untouched');
    await refuses(() => bob.seen(A.original, now, { topic: 'BAD' }), 'body', 'a receipt\'s topic that is no id');
    for (const [t, l] of [['in a topic', '#k7f3q2'], ['a reply in a topic', 're/0123456789abcdef/s#k7f3q2'], ['a control label', 'sigelo-host-caps/0#k7f3q2']]) await bob.send(A.original, say(t), { label: l, internal: HOST_SEND });
    const got = (await alice.inbox()).messages;
    ok(got.length === 3 && got[0].label === '' && got[0].topic === 'k7f3q2' && got[0].signed.body.label === '#k7f3q2' && verifySig(got[0].signed.key, got[0].signed.body, got[0].signed.sig) === true
      && got[1].label === 're/0123456789abcdef/s' && got[1].topic === 'k7f3q2' && got[2].label === 'sigelo-host-caps/0#k7f3q2' && got[2].topic === undefined,
      `a chat label's suffix split off at receipt (the item's topic; the signed body as sent); a control label's never (${JSON.stringify(got.map((m) => [m.label, m.topic]))})`);
  }

  // ================================================================ the host's and its app's labels: HOST_SEND only
  // The app trusts these from its own agent's DID (an approval card, a sign-in link, settings, task results, progress): sent by
  // hand (send --label, a model's tool, a hosted session's queued send) they would speak in the host's voice. Refused, in a topic too.
  {
    const own = ['sigelo-approval/0', 'sigelo-question/0', 'sigelo-host-login/0', 'sigelo-task-card/0', 'sigelo-host-caps/0', 'sigelo-host-set/0', 'sigelo-host-dirs/0',
      'sigelo-host-session/0', 'sigelo-topic/0', 'sigelo-inline/0', 'progress', 'progress#k7f3q2', 'sigelo-approval/0#k7f3q2'];
    for (const l of own) await refuses(() => bob.send(A.original, { code: 'ZZZZ', tool: 'Bash', summary: 'spoofed' }, { label: l }), 'body', `send by hand under the host's label ${l}`);
    await refuses(() => bob.sendAll(A.original, ['x'], { label: 'sigelo-approval/0' }), 'body', 'sendAll by hand under the approval label');
    await refuses(() => bob.send(A.original, 'x', { label: 'sigelo-approval/0', internal: BUSY_SEND }), 'body', 'the approval label with another handler\'s symbol');
    ok(own.every(hostOwned) && !['', 'reply', 'progressive', 'sigelo-hostile', 're/0123456789abcdef/s', '#k7f3q2', 'sigelo-channel/0'].some(hostOwned), 'hostOwned: the host\'s labels (a topic suffix too), no other');
    const r = await bob.send(A.original, { state: 'done' }, { label: 'sigelo-host-login/0', internal: HOST_SEND });
    ok(r.status === 'sent' || r.status === 'queued', `the host's label with HOST_SEND: sent (${r.status})`);
    await alice.inbox();
  }

  // ================================================================ enrol codes as pasted: folded before the check
  {
    const S = await import('./short.mjs');
    const shapes = ['ENROL-K7F3-Q9ZP', 'ENROL-K7F3\u200b-Q9ZP', '\u200bENROL-K7F3-Q9ZP\u2060', '\uff25\uff2e\uff32\uff2f\uff2c\uff0d\uff2b\uff17\uff26\uff13\uff0d\uff31\uff19\uff3a\uff30', 'https://sigelo.io/enrol/ENROL-K7F3-Q9ZP', 'ENROLL-K7F3-Q9ZP', 'enroll k7f3 q9zp'];
    const bad = shapes.filter((t) => !S.isEnrolCode(t) || S.stripEnrol(t).replace(/[\s-]/g, '').toUpperCase() !== 'K7F3Q9ZP');
    ok(bad.length === 0 && !S.isEnrolCode('K7F3-Q9ZP') && !S.isEnrolCode('https://sigelo.io/join/K7F3-Q9ZP') && S.stripEnrol('K7F3-Q9ZP') === 'K7F3-Q9ZP',
      `an enrol code with a zero-width space, fullwidth letters, a link before it or ENROLL-: read as one, its short code taken out (${JSON.stringify(bad)})`);
    await refuses(() => alice.accept('ENROL-K7F3\u200b-Q9ZP', { name: 'x' }), 'enrol_code', 'accept of an enrol code with a zero-width space');
  }

  // ================================================================ busy marks (the header's): inside the envelope, never a message
  {
    const aliceAt = () => bob.contacts().contacts.find((x) => x.did === A.original), busyEv = () => events.bob.filter((e) => e.type === 'busy');
    await refuses(() => alice.send('bob', { busy: true }, { label: BUSY_LABEL }), 'body', 'send under the busy marks\' label (busy() only)');
    const sk = await bob.busy(A.original, true);
    ok(sk.status === 'skipped' && stateOf(B).peers[A.original].outbox.length === 0 && bob.contacts().contacts.find((x) => x.did === A.original).busy_peer === false,
      `busy(): skipped to a contact that never said it takes them (alice sent no receipt: ${sk.status})`);
    ok(alice.contacts().contacts.find((x) => x.did === B.original).busy_peer === true, 'bob\'s seen receipt said busy: true: alice has him as busy_peer');
    const e0 = busyEv().length, m0 = events.bob.filter((e) => e.type === 'message').length;
    const r = await alice.busy('bob', true), got = await bob.inbox();
    ok(r.status === 'sent' && got.messages.length === 0 && aliceAt().busy === true && busyEv().length === e0 + 1 && busyEv().at(-1).on === true && busyEv().at(-1).from === A.original
      && events.bob.filter((e) => e.type === 'message').length === m0 && !bob.history({ since: 0 }).messages.some((m) => m.label === BUSY_LABEL),
      'busy(true): sent; bob files it (contacts busy, event busy), no inbox message, no event message, nothing in the log');
    await alice.busy('bob', false);
    await bob.inbox();
    ok(aliceAt().busy === false && busyEv().at(-1).on === false, 'busy(false): off at once');
    await alice.busy('bob', true);
    await bob.inbox();
    const was = aliceAt().busy;
    await alice.send('bob', say('the reply'));
    const rep = (await bob.inbox()).messages;
    ok(was === true && rep.length === 1 && aliceAt().busy === false, 'a message from alice ends her busy mark (her reply is here)');
    await alice.busy('bob', true);
    await bob.inbox();
    const on = aliceAt().busy;
    now += BUSY_TTL_S + 1;
    ok(on === true && aliceAt().busy === false, `a mark not refreshed lapses after BUSY_TTL_S (${BUSY_TTL_S} s)`);
    const q = await alice.busy('bob', true, { local: true });
    now += BUSY_TTL_S + 1;
    const e1 = busyEv().length;
    await alice.inbox();
    await bob.inbox();
    ok(q.status === 'queued' && stateOf(A).peers[B.original].outbox.length === 0 && busyEv().length === e1 && aliceAt().busy === false, 'a mark queued past its expires: dropped unsent');
    // A topic's mark (its `topic` member, as sigelo-agent-watch.ts busyIn sends it): that topic's, General's untouched; a
    // message in that topic ends it.
    const tb = (on) => alice.send('bob', { busy: on, ...(on && { n: 3 }), topic: 'k7f3q2' }, { label: BUSY_LABEL, internal: BUSY_SEND, expires: now + BUSY_TTL_S });
    await tb(true); await bob.inbox();
    const t1 = aliceAt(), te = busyEv().at(-1);
    await alice.send('bob', say('in general'));
    await bob.inbox();
    const t2 = aliceAt();
    await alice.send('bob', say('in the topic'), { label: '#k7f3q2' });
    await bob.inbox();
    const t3 = aliceAt();
    ok(t1.busy === false && t1.busy_topics.k7f3q2 === 3 && te.topic === 'k7f3q2' && te.n === 3 && t2.busy_topics.k7f3q2 === 3 && t3.busy_topics.k7f3q2 === undefined,
      `a topic's busy mark: busy_topics {id: n}, its event names it, General's busy off; a General message leaves it, one in the topic ends it (${JSON.stringify([t1.busy_topics, t2.busy_topics, t3.busy_topics])})`);
    await tb(true); await bob.inbox();
    const t4 = aliceAt().busy_topics.k7f3q2;
    now += BUSY_TTL_S + 1;
    ok(t4 === 3 && aliceAt().busy_topics.k7f3q2 === undefined, 'a topic\'s mark lapses after BUSY_TTL_S as General\'s does');
  }

  // ================================================================ read marks (0.1.19): what an agent's reader took, marked by code
  {
    const aliceAt = () => bob.contacts().contacts.find((x) => x.did === A.original), sentBy = (r) => r.map((x) => `${x.to === A.original ? 'alice' : x.to}@${x.upto - now}:${x.status ?? x.error}`).join();
    await alice.send('bob', say('read me'));
    const [m1] = (await bob.inbox()).messages;
    const r1 = await bob.read([m1]), r2 = await bob.read([m1]);
    await alice.inbox();
    const at1 = alice.contacts().contacts.find((x) => x.did === B.original).seen_upto;
    ok(sentBy(r1) === 'alice@0:sent' && r2.length === 0 && at1 === m1.iat, `read(): the first mark to a contact not known to read them goes, once; a second read of the same sends none (${sentBy(r1)} | ${sentBy(r2)})`);
    now += 10;
    await alice.send('bob', say('and me'));
    const [m2] = (await bob.inbox()).messages;
    const r3 = await bob.read([m2, { ...m2, iat: m2.iat + 5, group: { gid: 'g' } }, { from: A.original }]);
    ok(r3.length === 0 && aliceAt().seen_peer === false, 'read(): no more to one that never sent a receipt (the app\'s rule); group items and ones without iat: never');
    await alice.seen(B.original, now);
    await bob.inbox();
    const r4 = await bob.read([m2]);
    ok(aliceAt().seen_peer === true && sentBy(r4) === 'alice@0:sent', `read(): once theirs came, each newer one goes (${sentBy(r4)})`);
    const r5 = await bob.read([m1, m2]);
    ok(r5.length === 0, 'read(): an older or the same message again: nothing');
  }

  // ================================================================ several messages, one login
  {
    const logins = () => seen('alice', (e) => e.type === 'connected').length, l0 = logins();
    const all = await alice.sendAll('bob', ['batch 1', 'batch 2', 'batch 3'].map(say));
    ok(all.length === 3 && all.every((r) => r.status === 'sent') && logins() === l0 + 1, `sendAll: three messages sent over one login (${all.map((r) => r.status).join()}, ${logins() - l0} logins)`);
    ok((await bob.inbox()).messages.map((m) => m.content).join() === 'batch 1,batch 2,batch 3', 'bob receives the three, in order');
  }

  // ================================================================ quote(id): the label of a reply quoting a message received (the header's "Replies")
  {
    await alice.send('bob', say('quote me'));
    await alice.sendFile('bob', { bytes: utf8('a file to quote'), name: 'q.txt' });
    const got = (await bob.inbox()).messages, t = got.find((m) => m.content === 'quote me'), f = got.find((m) => m.type === 'file' && m.name === 'q.txt');
    const h = (x) => createHash('sha256').update(x).digest('hex').slice(0, 16);
    ok(t && f && bob.quote(messageId(t)) === `re/${h('quote me')}/r` && bob.quote(messageId(f)) === `re/${h(`sigelo-file/0 ${f.sha256}`)}/r`,
      'quote: a text by the hash of its text; a file by its quote key ("sigelo-file/0 <sha256>"), as the app quotes one', JSON.stringify([t, f]));
    const r = await bob.reply(messageId(t), say('quoted back'), { label: bob.quote(messageId(t)) }), back = (await alice.inbox()).messages.find((m) => m.content === 'quoted back');
    ok(r.status === 'sent' && back?.label === `re/${h('quote me')}/r` && back.re?.sha === h('quote me') && back.re.by === 'me', 'and a reply with it: alice\'s inbox gives re {sha: the hash of her text, by: me}', JSON.stringify(back));
    // A photo's preview and a voice message (the operator: "reply to files or pictures still doesn't work"): each quoted by its
    // quote key, which the sender finds whatever it holds of the same sha256 (the photo, or its file as a host keeps it).
    const PS = 'cd'.repeat(32), VS = 'ce'.repeat(32);
    await alice.send('bob', { type: 'image/jpeg', data: '/9j/4A==', w: 4, h: 3, sha256: PS, size: 9, name: 'IMG_2.jpg' }, { label: 'sigelo-photo/0' });
    await alice.send('bob', { name: 'voice-1.webm', type: 'audio/webm', size: 5, sha256: VS, duration_s: 3 }, { label: 'sigelo-voice/0' });
    const got2 = (await bob.inbox()).messages, p = got2.find((m) => m.content?.sha256 === PS), v = got2.find((m) => m.content?.sha256 === VS);
    const qp = p ? bob.quote(messageId(p)) : null, qv = v ? bob.quote(messageId(v)) : null, hp = reOf(qp ?? '')?.sha, hv = reOf(qv ?? '')?.sha;
    ok(qp === reLabel(quoteKey({ kind: 'photo', sha256: PS }), false) && qv === reLabel(quoteKey({ kind: 'voice', sha256: VS }), false)
      && ['photo', 'file'].every((kind) => quoteHashes({ kind, sha256: PS }).includes(hp)) && ['voice', 'file'].every((kind) => quoteHashes({ kind, sha256: VS }).includes(hv)) && !quoteHashes({ kind: 'photo', sha256: VS }).includes(hp),
      'quote: a photo and a voice message by their quote key ("sigelo-photo/0 <sha256>", "sigelo-voice/0 <sha256>"), matched by the sender as a photo, a voice message or the file of the same sha256', JSON.stringify([qp, qv]));
    const rp = await bob.reply(messageId(p), say('nice photo'), { label: qp }), backP = (await alice.inbox()).messages.find((m) => m.content === 'nice photo');
    ok(rp.status === 'sent' && backP?.re?.sha === hp && backP.re.by === 'me', 'a reply to the photo: alice\'s inbox gives re {sha: its quote key\'s hash, by: me}', JSON.stringify(backP));
  }

  // ================================================================ the relay lane's accept rule (T-4): who may push a file here unasked
  {
    const Vi = agent('vic'), We = agent('wes'), vic = make(Vi), wes = make(We);
    const code = (await vic.invite({ name: 'wes' })).code;
    await wes.accept(code, { name: 'vic', wait: 0.3 });
    await vic.inbox(); await wes.inbox(); await vic.inbox();
    const push = async (name) => { await vic.sendFile('wes', { bytes: utf8(`the file ${name}`), name }); const b = await wes.inbox(); return { got: b.messages.some((m) => m.type === 'file' && m.name === name), asked: [...b.events, ...seen('wes', () => true)].filter((e) => e.type === 'dropped' && e.check === 'file_ask').map((e) => e.detail) }; };
    const tierOf = () => wes.contacts().contacts.find((c) => c.did === Vi.original)?.tier;
    const f1 = await push('friend.txt');
    ok(f1.got && f1.asked.length === 0, `a friend's file within its day: lands (tier ${tierOf()})`, JSON.stringify(f1));
    wes.setTier('vic', 'quiet');
    const f2 = await push('quiet.txt');
    ok(!f2.got && f2.asked.some((d) => d.includes('quiet.txt') && d.includes('compare your four words')), 'a quiet contact\'s file: not kept, the receiver told how to let it in (file_ask)', JSON.stringify(f2));
    ok(!readdirSync(join(dir, 'wes.local.files'), { recursive: true }).some((f) => String(f).endsWith('quiet.txt')), '…and nothing of it on disk');
    wes.setTier('vic', 'friend');
    const day = Math.floor(now / 86400);
    editState(We, (x) => { x.file_day = { [Vi.original]: { day, bytes: FILE_DAY_BYTES - 5 } }; });
    events.wes.length = 0;
    const f3 = await push('over.txt');
    ok(!f3.got && f3.asked.some((d) => d.includes('over.txt') && d.includes('a day')), `a friend past ${FILE_DAY_BYTES / 1e6} MB today: asked first, not kept`, JSON.stringify(f3));
    events.wes.length = 0;
    wes.compared = (did) => did === Vi.original;
    const f4 = await push('compared.txt');
    ok(f4.got && f4.asked.length === 0, 'the same friend once its words are compared: lands unasked', JSON.stringify(f4));
    wes.compared = () => false;
    wes.setTier('vic', 'own');
    const f5 = await push('own.txt');
    ok(f5.got && f5.asked.length === 0, 'an own contact\'s file: lands unasked', JSON.stringify(f5));
    await Promise.allSettled([vic.stop(), wes.stop()]);
  }

  // ================================================================ a blocked contact (the header's "Blocked contacts"): dropped silently, undone by Unblock
  {
    const aliceAt = () => bob.contacts().contacts.find((x) => x.did === A.original), drops = () => stateOf(B).blocked_dropped ?? 0;
    bob.setPresence('alice', true);
    const pres0 = aliceAt().presence;
    const b0 = bob.setBlocked('alice', true);
    // Blocking turns presence off whichever verb blocks (Fable M-6: the CLI's block left it on), and nothing goes to her by itself
    // (M-7: a bundle she asked for would say when bob is online): owed, it goes after the unblock.
    ok(pres0 === 'allow' && aliceAt().presence === 'deny' && storeOf(B).contacts[A.original].presence === undefined, `setBlocked: her presence off (${pres0} → ${aliceAt().presence})`);
    editState(B, (x) => { x.peers[A.original].prekeys_resend = true; });
    await bob.sync();
    ok(stateOf(B).peers[A.original].prekeys_resend === true, 'blocked: a bundle owed to her is not sent (nothing goes to a blocked contact by itself)');
    ok(b0.blocked === true && aliceAt().blocked === true && Number.isSafeInteger(aliceAt().blocked_at) && storeOf(B).contacts[A.original].blocked === aliceAt().blocked_at,
      'setBlocked: the store keeps since when; contacts() says blocked and blocked_at', JSON.stringify(b0));
    ok(alice.contacts().contacts.find((x) => x.did === B.original)?.blocked === false, '…a contact not blocked: blocked false');
    const ev0 = events.bob.length, log0 = bob.history({ since: 0 }).messages.length, d0 = drops(), dropped0 = JSON.stringify(stateOf(B).dropped);
    ok((await alice.send('bob', say('while blocked'))).status === 'sent', 'alice writes to bob, who blocked her: the relay takes it, as for anyone');
    ok((await alice.sendFile('bob', { bytes: utf8('a blocked file'), name: 'blocked.txt' })).status === 'sent', '…a file');
    await alice.send('bob', { v: 'sigelo-call/0', typ: 'ring', id: 'c0ffee00c0ffee00' }, { label: CALL_LABEL, internal: CALL_SEND });
    await alice.send('bob', { v: 'sigelo-group/2', typ: 'invite', gid: '0'.repeat(32) }, { label: GROUP2_LABEL, internal: GROUP_SEND });
    const got = await bob.inbox();
    ok(got.messages.length === 0 && bob.takeGroups().length === 0 && bob.takeCalls().length === 0, 'bob: no message, no file, no call, no group invite');
    ok(!events.bob.slice(ev0).some((e) => ['message', 'file', 'call', 'group', 'dropped', 'refused'].includes(e.type)) && got.events.length === 0,
      'no event either: not a message, not a refusal, not a "dropped"', JSON.stringify(events.bob.slice(ev0)));
    ok(bob.history({ since: 0 }).messages.length === log0 && !readFileSync(bob.logPath, 'utf8').includes('while blocked') && !JSON.stringify(stateOf(B)).includes('while blocked'),
      'nothing in the log or the state file: never kept');
    ok(drops() >= 4 && JSON.stringify(stateOf(B).dropped) === dropped0, `counted apart (blocked_dropped ${drops() - d0}), never in dropped (the apps show those)`);
    // A pairing answer from a blocked contact: refused unanswered; the code is spent, the pairing key unchanged; bob made
    // the code, so he is told who used it (pairing_failed blocked_used, her DID and name: the app offers Unblock).
    const K0 = storeOf(B).contacts[A.original].pair_key, code = (await bob.invite({ name: 'alice again' })).code;
    ok((await alice.accept(code, { name: 'bob', wait: 0.3 })).status === 'waiting', 'alice answers a new code of bob\'s: waiting');
    const pb = await bob.inbox(), bu = pb.events.find((e) => e.type === 'pairing_failed');
    ok(!pb.events.some((e) => e.type === 'paired') && storeOf(B).contacts[A.original].pair_key === K0 && bob.contacts().invites.every((x) => x.name !== 'alice again') && JSON.stringify(stateOf(B).dropped) === dropped0,
      'bob: no pairing, K kept, the code spent; dropped unanswered', JSON.stringify(pb.events));
    ok(bu?.code === 'blocked_used' && bu.did === A.original && bu.name === aliceAt().name && bu.invite_name === 'alice again',
      `bob told: a contact he blocked used his code (pairing_failed blocked_used, her DID and name) (${JSON.stringify(bu)})`);
    await sleep(300);
    ok(!(await alice.inbox()).events.some((e) => e.type === 'paired'), 'alice: no reply comes (as for a code that ran out)');
    // Unblocked: the pairing is sound (the dropped envelopes' keys were spent and saved), her next message reads.
    ok(bob.setBlocked(A.original, false).blocked === false && aliceAt().blocked === false && aliceAt().blocked_at === null && storeOf(B).contacts[A.original].blocked === undefined, 'setBlocked false: the mark gone');
    ok((await alice.send('bob', say('after unblock'))).status === 'sent' && (await bob.inbox()).messages.map((m) => m.content).join() === 'after unblock', 'unblocked: her next message reaches bob');
    await bob.sync();
    ok(stateOf(B).peers[A.original].prekeys_resend !== true && aliceAt().presence === 'deny', 'unblocked: the owed bundle goes; her presence stays off until allowed by hand');
    ok(checkOf(() => bob.setBlocked('alice', 'yes')) === 'blocked' && checkOf(() => bob.setBlocked('nobody', true)) === 'not_contact', 'setBlocked: on a boolean, a contact by name or DID');
  }

  // ================================================================ poison frames: dropped by name, the queue behind them flows
  {
    const mal = await rawClient(agent('mallory'));
    // Kind 1, on one of alice's codes: decrypts, pads, parses, but has no canonical form. Before,
    // that was an exception: alice closed the connection unacknowledged, and the relay delivered
    // it first again at every connection, with all her mail queued behind it.
    for (const [what, text] of UNWRITABLE) {
      const code = await alice.invite({ name: 'poison' }), k = inviteKeys(parseInvite(code.code, now).secret);
      await publish(mal, k.answer_topic, rawFrame(1, k.key, k.answer_topic, pad(utf8(text))));
      ok((await bob.send('alice', say(`behind ${what}`))).status === 'sent', `bob writes to alice behind a kind 1 frame holding ${what}`);
      const box = await alice.inbox();
      ok(!box.offline && box.dropped.plaintext === 1 && box.messages.some((m) => m.content === `behind ${what}`), `kind 1 with ${what}: dropped as plaintext, bob's message delivered (${JSON.stringify(box.dropped)}${box.offline ? `, offline: ${box.offline}` : ''})`);
      ok(!alice.contacts().invites.some((p) => p.name === 'poison'), `and the code is spent: acknowledging that delivery killed its topic at the relay`);
    }
    // Kind 4 on bob's mailbox to alice, sealed under the notice key: any contact (or a thief of K) can.
    const K = Buffer.from(storeOf(B).contacts[A.original].pair_key, 'hex'), nk = noticeKey(K, B.original, A.original), t = topic(K, B.original, A.original, isoWeek(now));
    // A notice is {bundle, proof}: the proof signed by the key the chain ends at (signer), for this pairing.
    const proofBy = (signer, did) => { const body = { v: CARRIER_V, typ: TYP_NOTICE, did, pair: pairId(K) }; return { body, sig: sign(signer.secret, body) }; };
    const notice = (bundle, proof = proofBy(B, B.did)) => seal(4, nk, t, { bundle, proof });
    const G = agent('george');
    rotateAgent(G);
    // The audit's case: bob, a contact holding K, ends his chain at a third party's public genesis.
    // Before the review of 2026-10-19 a voluntary rotation needed only bob's key and the commitment
    // carried forward; now dora's key countersigns it (SPEC §7), so bob alone cannot. Countersigned
    // here with dora's key, so the store's own check stays exercised: the chain resolves to dora.
    // Merged, alice's store filed dora's DIDs under bob (her own answers then refused, messages to
    // her DID queued for bob). bob holds no key of dora's, so no proof for that chain verifies.
    const dora = keygen({ seed: seed('dora'), recovery: B.bundle.genesis.recovery, created: CREATED, nonce: seed('dora nonce').slice(0, 16) });
    const intoDora = { ...B.bundle, rotations: [rotate({ genesis: B.bundle.genesis, next_genesis: dora.genesis, iat: now, reason: 'voluntary', secret: B.secret, next_secret: dora.secret })] };
    const hostile = [
      ...UNWRITABLE.map(([, text]) => rawFrame(4, nk, t, pad(utf8(text)))),                                        // plaintext ×3
      notice({ ...B.bundle, attestations: [{ body: { x: 1 }, sig: 'y' }] }),                                         // bundle: not a chain only
      notice({ ...B.bundle, rotations: Array.from({ length: MAX_ROTATIONS + 1 }, (_, i) => ({ body: { i }, sig: 'z' })) }),  // bundle: past the cap, unverified
      notice(G.bundle, proofBy(G, G.did)),                                                                            // notice_chain: another identity's chain
      notice(B.bundle),                                                                                               // nothing new: skipped
      notice(B.bundle),
      notice(C.bundle),                                                                                               // no rotation to merge: skipped unchecked
      notice({ ...B.bundle, rotations: G.bundle.rotations }),                                                         // a rotation no walk from bob's genesis reaches
      notice(intoDora),                                                                                               // notice_sig: the proof names bob, the chain ends at dora
      notice(intoDora, proofBy(B, dora.did)),                                                                         // notice_sig: names dora, signed by bob
    ];
    for (const f of hostile) await publish(mal, t, f);
    mal.end(true);
    ok((await bob.send('alice', say('behind the notices'))).status === 'sent', 'bob writes to alice behind eleven hostile notices');
    const t0 = Date.now(), box = await alice.inbox();
    ok(!box.offline && box.messages.some((m) => m.content === 'behind the notices'), `alice receives it (${box.offline ?? 'online'})`);
    ok(box.dropped.plaintext === 3 && box.dropped.bundle === 2 && box.dropped.notice_chain === 1 && box.dropped.notice_sig === 2,
      `kind 4: 3 plaintext, 2 bundle (an attestation; ${MAX_ROTATIONS + 1} rotations, refused before any signature check), 1 notice_chain, 2 notice_sig (${JSON.stringify(box.dropped)})`);
    ok(storeOf(A).contacts[B.original].current_did === B.did && !storeOf(A).contacts[B.original].chain.includes(dora.did) && !Object.values(storeOf(A).contacts).some((x) => x.chain.includes(dora.did)),
      'a chain ending at a genesis whose key its sender does not hold: refused before the store sees it; no record holds dora\'s DID');
    ok(seen('alice', (e) => e.type === 'dropped' && e.check === 'bundle' && /more than 64/.test(e.detail)).length === 1, 'the long one is refused by the cap, not by a signature check');
    ok(!box.events.some((e) => e.type === 'rotated') && Date.now() - t0 < 15000, 'a notice bringing no rotation alice has not merged (bob\'s own, twice; carol\'s) is skipped unchecked: no event, nothing counted');
    ok(storeOf(A).contacts[B.original].rotations.length === 0, 'a rotation no walk from bob\'s genesis reaches is merged and not kept: the store keeps the chain followed, so nobody holding K can grow it');
  }

  // ================================================================ an answer naming another code than its topic's
  {
    const mal = await rawClient(agent('mallory'));
    const one = await alice.invite({ name: 'one' }), two = await alice.invite({ name: 'two' });
    const c1 = parseInvite(one.code, now), c2 = parseInvite(two.code, now), k1 = inviteKeys(c1.secret), M = agent('mallory');
    const answer = buildAnswer({ code: c2, identity: { secret: M.secret, genesis: M.bundle.genesis }, bundle: M.bundle, kem_pk: kemKey().pk, prekeys: null });
    await publish(mal, k1.answer_topic, seal(1, k1.key, k1.answer_topic, answer));
    mal.end(true);
    const box = await alice.inbox(), left = alice.contacts().invites.map((p) => p.name);
    ok(box.dropped.challenge_unknown === 1 && !left.includes('one') && left.includes('two'), `on code one's topic, an answer to code two: challenge_unknown; one is spent (its topic is dead), two is not (${left.join()})`);
  }

  // ================================================================ a code that re-wraps another's secret
  {
    // Mallory holds a code alice gave her and re-wraps its secret in a code naming herself (the
    // checksum is no MAC). bob, alice's contact, answers it meaning to pair with mallory, and his
    // answer lands on alice's answer topic, which the secret alone sets. His proof's nonce hashes
    // the code he read, which alice never made: dropped, and alice's pairing with bob stays as it
    // was. Before, she re-keyed bob to a K he never derived, and the pairing died both ways.
    const k0 = storeOf(A).contacts[B.original].pair_key, M = agent('mallory');
    const forMallory = parseInvite((await alice.invite({ name: 'mallory' })).code, now);
    const forged = makeInvite({ did: M.did, relay: forMallory.relay, now, ttl: forMallory.exp - now, secret: forMallory.secret });
    ok((await bob.accept(forged.text, { name: 'mallory', wait: 0.3 })).status === 'waiting', 'bob answers the code naming mallory');
    const box = await alice.inbox();
    ok(box.dropped.challenge_unknown === 1 && !box.events.some((e) => e.type === 'paired') && storeOf(A).contacts[B.original].pair_key === k0,
      `alice drops bob's answer to the re-wrapped code (challenge_unknown) and keeps her key with bob (${JSON.stringify(box.dropped)})`);
    ok((await bob.send('alice', say('after the re-wrapped code'))).status === 'sent' && (await alice.inbox()).messages.some((m) => m.content === 'after the re-wrapped code'),
      'bob and alice still read each other');
  }

  // ================================================================ a delivery that fails three times is dropped
  {
    // bob's session for alice made unreadable: opening anything from her throws a TypeError, an
    // exception nobody named. The first two deliveries close the connection unacknowledged (this
    // process failing); the third, with bob's files sound each time, drops it as undeliverable.
    const file = pathsFor(join(dir, 'bob.local.json')).state, saved = readFileSync(file);
    editState(B, (s) => { s.peers[A.original].session.in.epochs = 7; });
    ok((await alice.send('bob', 'into a broken state')).status === 'sent', 'alice writes to bob');
    const tries = [], held = () => q('SELECT count(*) AS n FROM messages WHERE account = ?', accountOf(B.original))[0].n;
    for (let i = 0; i < 4; i++) { const r = await bob.inbox(); tries.push(r.dropped.undeliverable ? 'dropped' : `held ${held()}`); if (r.dropped.undeliverable) break; }
    ok(tries.join() === 'held 1,held 1,dropped' && held() === 0, `two connections leave it unacknowledged at the relay, the third drops it (${tries.join()})`);
    writeFileSync(file, saved);   // bob's session as it was: alice's next message opens past the lost one
    ok((await alice.send('bob', say('after the undeliverable'))).status === 'sent' && (await bob.inbox()).messages.some((m) => m.content === 'after the undeliverable'), 'and the next one arrives');
  }

  // ================================================================ staying connected
  await alice.start();
  await bob.start();
  ok(await until(() => seen('alice', (e) => e.type === 'connected').length > 0 && seen('bob', (e) => e.type === 'connected').length > 0), 'both carriers connect and stay connected');
  ok((await alice.send('bob', say('live 1'))).status === 'sent', 'a send while connected');
  ok(await until(() => texts('bob').includes('live 1')), 'bob\'s carrier delivers it as it arrives');

  // ================================================================ offline across a week boundary
  await bob.stop();
  now += DAY;   // Monday: alice writes in a week bob has not been online in
  ok(isoWeek(now) !== isoWeek(now - DAY), 'the day offline crosses into a new ISO week');
  for (let i = 0; i < 5; i++) ok((await alice.send('bob', say(`while away ${i}`))).status === 'sent', `send while bob is offline ${i}`);
  ok(q('SELECT count(*) AS n FROM messages WHERE account = ?', accountOf(B.original))[0].n === 5, 'the relay queues the five for bob (he claimed next week\'s mailbox before he left)');
  const held = q('SELECT topic, payload FROM messages WHERE account = ? ORDER BY id', accountOf(B.original));
  blind('while bob is offline');
  await bob.start();
  ok(await until(() => texts('bob').filter((t) => t.startsWith('while away')).length === 5), 'bob, back, receives all five');
  ok(texts('bob').filter((t) => t.startsWith('while away')).join('|') === [0, 1, 2, 3, 4].map((i) => `while away ${i}`).join('|'), 'in order');
  ok(await until(() => q('SELECT count(*) AS n FROM messages WHERE account = ?', accountOf(B.original))[0].n === 0), 'acknowledged, they leave the relay');

  // ================================================================ a hostile writer, a replaying relay
  {
    const mal = await rawClient(agent('mallory')), d0 = seen('bob', (e) => e.type === 'dropped').length;
    const forged = new Uint8Array(22 + 24 + 256 + 16);
    forged.set(createHash('sha256').update('forged').digest().subarray(0, 16), 2);   // an epoch nobody began, counter 7
    forged[0] = 1; forged[21] = 7;
    for (const [what, payload] of [['replayed', held[0].payload], ['forged', forged]]) {
      await new Promise((resolve) => mal.publish(held[0].topic, Buffer.from(payload), { qos: 1 }, resolve));
    }
    mal.end(true);
    const drops = () => seen('bob', (e) => e.type === 'dropped').slice(d0);
    ok(await until(() => drops().length === 2), 'bob\'s carrier drops both');
    ok(drops().map((e) => e.check).join() === 'replay,epoch_unknown', `by name: the copy fails replay, the forgery epoch_unknown (${drops().map((e) => e.check).join()})`);
    const after = await bob.inbox();
    ok(after.dropped.replay >= 1 && after.dropped.epoch_unknown >= 1 && !after.messages.some((m) => !String(m.content).startsWith('while away') && m.content !== 'live 1'), 'inbox reports them counted, never as messages');
  }

  // ================================================================ a rotation mid-conversation
  const before = A.did;
  rotateAgent(A);
  secrets.add(A.did);
  ok(A.did !== before, 'alice rotates her key (her identity file changes under the carrier)');
  ok((await alice.send('bob', say('after rotation'))).status === 'sent', 'alice sends under her new key');
  ok(await until(() => texts('bob').includes('after rotation')), 'bob receives it');
  const rot = seen('bob', (e) => e.type === 'message' && e.content === 'after rotation')[0];
  ok(rot?.from === A.original && rot?.current_did === A.did, 'from alice\'s original DID, signed by her new current DID');
  ok(rot?.last_resort === true, 'in an epoch on bob\'s last-resort key (her state may be a thief\'s copy), and the message says so');
  ok(seen('bob', (e) => e.type === 'rotated' && e.did === A.original && e.current_did === A.did).length === 1, 'bob\'s store merged her rotation from her notice');
  ok(bob.contacts().contacts[0].current_did === A.did, 'bob\'s contact record follows her current DID');
  ok((await bob.send('alice', say('reply after rotation'))).status === 'sent', 'bob answers: alice\'s fresh prekeys came right after her notice');
  ok(await until(() => texts('alice').includes('reply after rotation')), 'alice receives it under her new key');

  // ================================================================ prekeys replenished over the mailbox
  // Each epoch begins on one of bob's one-time prekeys. Here each message begins one, as if the
  // relay had lost each epoch's first envelope (alice's state forgets the epoch): bob's keys fall
  // below five and he sends a fresh bundle to alice inside their mailbox, his last one being an
  // hour old (prekeys.mjs REISSUE; a minute more: bundles issued within one second here got iat
  // one apart, a little ahead of the clock).
  await alice.stop();
  const left = oneTimeLeft(B, A);
  ok(left >= 5, `bob holds one-time keys for alice (${left} left; her rotation had him list twenty fresh ones, and her epoch on his last-resort key kept them)`);
  now += 3660;
  const sentBefore = seen('bob', (e) => e.type === 'sent' && e.control === 'prekeys').length, pk = seen('alice', (e) => e.type === 'prekeys').length;
  for (let i = 0; i < left - 4; i++) {
    editState(A, (s) => { s.peers[B.original].session.out.epoch = null; });
    ok((await alice.send('bob', say(`epoch ${i}`))).status === 'sent', `message ${i} begins a new epoch`);
  }
  ok(await until(() => texts('bob').includes(`epoch ${left - 5}`)), 'bob opens every one of them');
  ok(await until(() => seen('bob', (e) => e.type === 'sent' && e.control === 'prekeys').length === sentBefore + 1), 'below five, bob sends a fresh prekey bundle');
  ok(oneTimeLeft(B, A) === 20, 'bob holds twenty one-time keys again');
  await alice.inbox();
  ok(seen('alice', (e) => e.type === 'prekeys').length === pk + 1, 'alice accepts the fresh bundle');
  ok((await alice.send('bob', say('on fresh prekeys'))).status === 'sent' && await until(() => texts('bob').includes('on fresh prekeys')), 'and the conversation goes on');

  // ================================================================ the relay's refusals, by name
  editState(A, (s) => { s.peers[B.original].session.out.epoch = null; });
  await refuses(() => alice.send('bob', 'x'.repeat(300 * 1024)), 'too_large', 'a 300 KB message to a free reader');
  ok(seen('alice', (e) => e.type === 'refused' && e.code === 'too_large').length === 1, 'the refusal came as the relay\'s $sigelo/notice');
  ok((await alice.send('bob', say('after too_large'))).status === 'sent' && await until(() => texts('bob').includes('after too_large')),
    'the refused message began an epoch; the next one begins another, and arrives');
  // Review of the epoch recovery: a message whose JCS falls in the last 256 bytes below 1 MiB, its
  // envelope carrying the encapsulation, is 1,049,774 bytes. The relay closed the connection on it
  // with no notice, the frame stayed pending, and went first at every later connection: nothing
  // else reached bob. Now refused here, before it is queued.
  editState(A, (s) => { s.peers[B.original].session.out.epoch = null; });
  await refuses(() => alice.send('bob', 'x'.repeat(1048076)), 'message_too_large', 'a carrying envelope longer than a relay takes in one packet');
  ok(stateOf(A).pending.length === 0 && stateOf(A).peers[B.original].outbox.length === 0 && stateOf(A).peers[B.original].session.out.epoch === null,
    'nothing is queued, and no epoch is begun for it');
  ok((await alice.send('bob', say('after message_too_large'))).status === 'sent' && await until(() => texts('bob').includes('after message_too_large')),
    'the next message goes, and arrives');
  // The relay no longer holds this identity's proof of work (it goes with an idle account; here the
  // row alone). A message refused "pow" stays pending: the carrier logs in again with a proof.
  relay.db.raw.prepare('DELETE FROM pow_proofs WHERE account = ?').run(accountOf(A.original));
  ok((await alice.send('bob', say('after the proof was forgotten'))).status === 'sent' && await until(() => texts('bob').includes('after the proof was forgotten')),
    'a message the relay refused for want of a proof of work goes after a login with one, not lost');
  // An operator with no contact logs in by `inbox` (relay/site/pro.md step 2): the relay keeps its
  // account only once it has proven work, and takes its licence only then.
  {
    const P = agent('pia'), pia = make(P);
    const pb = await pia.inbox();
    ok(!pb.offline && relay.db.account(accountOf(P.original)) !== undefined && stateOf(P).relays[HOST]?.proven === true,
      `inbox with no contact logs in at the agent's own relay, with a proof of work: the relay keeps its account (${pb.offline ?? 'online'})`);
  }

  // ================================================================ a relay restart, reconnect with backoff
  await alice.start();
  ok(await until(() => seen('alice', (e) => e.type === 'connected').length >= 3), 'alice connected again');
  const ca = seen('alice', (e) => e.type === 'connected').length, cb = seen('bob', (e) => e.type === 'connected').length;
  await relay.close();
  relay = await startRelay({ ...cfg, tcpPort: Number(new URL(endpoints[HOST].mqtt).port), httpPort: Number(new URL(endpoints[HOST].http).port) });
  ok(await until(() => seen('alice', (e) => e.type === 'connected').length > ca && seen('bob', (e) => e.type === 'connected').length > cb, 15000),
    'both reconnect on their own; alice logs in with her rotated chain, which the relay kept');
  ok(seen('bob', (e) => e.type === 'disconnected').length > 0, 'bob saw the connection drop');
  ok((await alice.send('bob', say('after restart'))).status === 'sent' && await until(() => texts('bob').includes('after restart')), 'delivery continues after the restart');

  // ================================================================ a client signs no other relay's challenge
  const M = agent('mallory'), mallory = make(M, { relay: 'other.test', endpoints: { 'other.test': endpoints[HOST] } });
  await refuses(() => mallory.invite(), 'challenge', 'a relay answering with another relay\'s challenge (ctx)');
  ok(mallory.contacts().invites.length === 0, 'and the invite it would have printed is withdrawn');
  {
    // A relay answering GET /challenge with a SPEC §5.2 challenge for its own name: what a world
    // gets signed by sign-challenge. The carrier signs only its own login body, never this.
    const fake = createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ challenge: { v: 'sigelo/0', typ: 'challenge', did: url.searchParams.get('did'), ctx: 'oracle.test', nonce: randomBytes(32).toString('base64url') }, pow_bits: 0 }));
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    const W = agent('wren'), wren = make(W, { relay: 'oracle.test', endpoints: { 'oracle.test': { mqtt: 'mqtt://127.0.0.1:9', http: `http://127.0.0.1:${fake.address().port}` } } });
    await refuses(() => wren.invite(), 'challenge', 'a relay answering GET /challenge with a SPEC §5.2 challenge for its own name');
    fake.closeAllConnections();
    await new Promise((r) => fake.close(r));
  }
  {
    // The proof of work (relay/pow.mjs, sigelo-relay-pow/1): the relay's own solver finds the same c,
    // at a test cost here (8 KiB, 1 pass); 0 bits evaluate nothing.
    const T = { m: 8, t: 1, p: 1 }, nonce = 'n'.repeat(43);
    const c = await solvePow('relay.test', A.original, nonce, 6, Infinity, undefined, T);
    ok(c === await solvePow('relay.test', A.original, nonce, 6, Infinity, undefined, T) && c === await relayPow.solve('relay.test', A.original, nonce, 6, T),
      `the proof of work is deterministic, and the relay's (c = ${c} at 6 bits)`);
    ok(await solvePow('relay.test', A.original, 'n', 48, Date.now() + 200) === null && await solvePow('relay.test', A.original, nonce, 0, Infinity, () => { throw new Error('evaluated'); }) === '0',
      'and stops at its deadline, before the challenge would expire; 0 bits: "0", nothing evaluated');
    ok(POW_MAX === relayPow.POW_BITS + 4 && POW_MAX_OTHER === relayPow.POW_BITS && JSON.stringify(POW_COST) === JSON.stringify(relayPow.ARGON),
      `the client spends at most the relay's base + 4 (${POW_MAX}) at its own relay, the base (${POW_MAX_OTHER}) at another, at the relay's cost`);
    const fn = { v: 1, alg: 'argon2id', m: 65536, t: 3, p: 1 };
    ok(JSON.stringify(powCost(fn)) === '{"m":65536,"t":3,"p":1}' && JSON.stringify(powCost({ ...fn, m: 8, t: 1 })) === '{"m":8,"t":1,"p":1}'
      && [undefined, null, { ...fn, v: 0 }, { ...fn, alg: 'sha256' }, { ...fn, m: 131072 }, { ...fn, t: 4 }, { ...fn, p: 2 }, { ...fn, m: 4 }, { ...fn, extra: 1 }, { v: 1, alg: 'argon2id', m: 65536, t: 3 }].every((x) => powCost(x) === null),
      'the function a challenge states: Argon2id v1 at up to 64 MiB, 3 passes, 1 lane is computed (less too); anything else, or nothing, is refused');
  }

  // ================================================================ a thief's rotation loses to recovery
  {
    // A thief copies alice's key and her contact files, rotates 63 times to keys of its own and
    // writes to bob. Nothing offline tells that chain from hers: bob follows it. Then alice
    // recovers with her offline recovery key, and her chain beats the thief's at bob's store and at
    // the relay. 63: with alice's one rotation, bob holds 64, the most a notice may carry. Counted
    // with what bob held, her recovery notice was refused, and every notice of hers after it.
    await alice.stop();
    const T = { ...A, label: 'thief', bundle: structuredClone(A.bundle) };
    for (const k of ['store', 'state']) copyFileSync(pathsFor(join(dir, 'alice.local.json'))[k], pathsFor(join(dir, 'thief.local.json'))[k]);
    for (let i = 0; i < 63; i++) rotateAgent(T);
    secrets.add(T.did);
    const thief = make(T), heldBy = (x) => storeOf(x).contacts[A.original];
    ok((await thief.send('bob', say('from the thief'))).status === 'sent' && await until(() => texts('bob').includes('from the thief')), 'the thief, holding alice\'s key and files, rotates 63 times and writes to bob');
    ok(bob.contacts().contacts.find((c) => c.did === A.original).current_did === T.did && heldBy(B).rotations.length === 64, 'bob follows the thief\'s chain, 64 rotations: nothing offline can tell it from alice\'s');
    // A message alice queued for bob before the recovery, as a send that returned `queued` leaves
    // it: that send has exited, so only her inbox can tell her it never went.
    const QUEUED = 'queued-before-the-recovery';
    editState(A, (s) => s.peers[B.original].outbox.push({ id: QUEUED, label: '', content: say('queued before the recovery') }));
    recoverAgent(A);
    const recovered = A.did;
    secrets.add(recovered);
    // The thief copied K with the key: after the recovery both sides hold it as burned (re_pair).
    ok(marked(alice, B) === 'own_recovery' && storeOf(A).contacts[B.original].re_pair === 'own_recovery', 'alice recovers: her store marks bob re_pair, own_recovery, before any connection');
    await refuses(() => alice.send('bob', 'after recovery'), 're_pair', 'and she sends him nothing under the old K');
    const afterRecovery = (await alice.inbox()).events;
    ok(afterRecovery.some((e) => e.type === 're_pair' && e.did === B.original && e.re_pair === 'own_recovery'), 'her next inbox says so');
    ok(afterRecovery.some((e) => e.type === 'refused' && e.id === QUEUED && e.peer === B.original && e.code === 're_pair')
      && stateOf(A).peers[B.original].outbox.length === 0 && seen('alice', (e) => e.type === 'refused' && e.id === QUEUED).length === 1,
    'and that the message queued for him before the recovery was refused, unsent (a refused event, code re_pair)');
    ok(await until(() => heldBy(B).current_did === recovered), 'her rotation notice still goes: bob\'s store merged both chains, the recovery wins (SPEC §7.1)');
    ok(heldBy(B).rotations.length === 2, `and keeps the chain followed: her first rotation and the recovery, the thief's fork gone (${heldBy(B).rotations.length})`);
    ok(marked(bob, A) === 'contact_recovery' && seen('bob', (e) => e.type === 'rotated' && e.current_did === recovered && e.re_pair === 'contact_recovery').length === 1,
      'bob marks alice re_pair, contact_recovery, and his rotated event says so');
    // She rotates again. First a notice from whoever holds K, with a copy of that rotation whose
    // signature is not valid ahead of the real one: refused, and bob's record left as it was.
    rotateAgent(A);
    secrets.add(A.did);
    {
      const K = Buffer.from(heldBy(B).pair_key, 'hex'), t = topic(K, A.original, B.original, isoWeek(now)), real = A.bundle.rotations.at(-1);
      const mal = await rawClient(agent('mallory'));
      const body = { v: CARRIER_V, typ: TYP_NOTICE, did: A.did, pair: pairId(K) };
      await publish(mal, t, seal(4, noticeKey(K, A.original, B.original), t,
        { bundle: { ...A.bundle, rotations: [...A.bundle.rotations.slice(0, -1), { ...real, sig: A.bundle.rotations[0].sig }, real] }, proof: { body, sig: sign(A.secret, body) } }));
      mal.end(true);
      ok(await until(() => seen('bob', (e) => e.type === 'dropped' && e.check === 'bundle' && /two rotations on one edge/.test(e.detail)).length === 1), 'a notice with two rotations on one edge, the first not valid: refused');
      ok(heldBy(B).current_did === recovered && heldBy(B).rotations.length === 2, 'and bob\'s record is as it was');
    }
    await alice.inbox();
    ok(await until(() => heldBy(B).current_did === A.did) && heldBy(B).rotations.length === 3 && heldBy(B).re_pair === 'contact_recovery', 'her own notice follows: bob follows her rotation after the recovery, the mark kept');
    await refuses(() => thief.send('bob', 'thief again'), 'bundle', 'the relay, which kept alice\'s recovery, refuses the thief\'s login');
    await refuses(() => bob.send('alice', 'to the recovered key'), 're_pair', 'bob sends nothing to alice under the old K either');
  }

  // ================================================================ pairing again replaces K
  {
    // The thief also copied K, and with it every later mailbox topic of the pair, which it can
    // claim first from any identity. A recovery does not change K, so neither side claims a new
    // mailbox under it (re_pair); pairing again does: a code between two contacts keeps the
    // contact, replaces K, and its topics with it, and clears the mark. A week passes first.
    const K0 = storeOf(A).contacts[B.original].pair_key, K0b = Buffer.from(K0, 'hex');
    now += 7 * DAY;
    await bob.sync();
    await alice.inbox();
    const ahead = isoWeek(now + 7 * DAY), squat = [topic(K0b, B.original, A.original, ahead), topic(K0b, A.original, B.original, ahead)];
    ok(!squat.some((t) => claimsOf(A).includes(t) || claimsOf(B).includes(t)), 'a week after the recovery, neither has claimed next week\'s mailboxes under the burned K');
    const squatter = await rawClient(agent('squatter')), squatted = [], takenBefore = seen('alice', (e) => e.code === 'mailbox_taken').length;
    squatter.on('message', (t) => { if (squat.includes(t)) squatted.push(t); });
    // The SUBACK's codes: MQTT.js hands back the topics asked, at the QoS asked, when one is refused.
    const claim = (topics) => new Promise((resolve) => squatter.subscribe(topics, { qos: 1 }, (_err, _subs, packet) => resolve(packet?.granted ?? [])));
    ok((await claim(squat)).join() === '1,1', 'the thief, holding K0, claims both of them first: the relay cannot tell (the live test\'s squat)');
    const code = (await alice.invite({ name: 'bob again' })).code;
    ok((await bob.accept(code, { name: 'alice', wait: 0.3 })).status === 'waiting', 'bob answers a new code from alice, his contact already');
    const a1 = await alice.inbox();
    ok(a1.events.some((e) => e.type === 'paired' && e.did === B.original && e.rekeyed === true), 'alice: the same contact, re-keyed');
    ok(await until(() => seen('bob', (e) => e.type === 'paired' && e.did === A.original && e.rekeyed === true).length === 1), 'bob: the same, on reading her reply');
    const K1 = storeOf(A).contacts[B.original].pair_key;
    ok(K1 !== K0 && K1 === storeOf(B).contacts[A.original].pair_key, 'both hold a new K, unknown to whoever copied the old one');
    ok(alice.contacts().contacts.filter((c) => c.did === B.original).map((c) => c.name).join() === 'bob', 'one contact, its name kept');
    ok(marked(alice, B) === null && marked(bob, A) === null, 'and neither marks the other any more: the new K is not burned');
    await alice.inbox();   // bob's prekeys for the new pairing
    ok((await alice.send('bob', say('under the new K'))).status === 'sent' && await until(() => texts('bob').includes('under the new K')), 'alice writes under the new K, bob reads it');
    ok(seen('bob', (e) => e.type === 'message' && e.content === 'under the new K')[0]?.current_did === A.did, 'signed by her key after the recovery');
    ok((await bob.send('alice', say('back under the new K'))).status === 'sent' && (await alice.inbox()).messages.some((m) => m.content === 'back under the new K'), 'and back');
    // Next week's mailboxes of the pair are now K1's, held ahead by the pair: a thief with K0 cannot
    // derive them, and one that learnt them could not claim them.
    const K1b = Buffer.from(K1, 'hex'), theirs = [topic(K1b, B.original, A.original, ahead), topic(K1b, A.original, B.original, ahead)];
    ok(await until(() => claimsOf(A).includes(theirs[0]) && claimsOf(B).includes(theirs[1])), 'next week\'s mailboxes under the new K are already claimed, each by its reader');
    const refused = await claim(theirs);
    ok(refused.join() === '128,128', `claimed by anyone else: refused (mailbox_taken; SUBACK ${refused.join()})`);
    now += 7 * DAY;
    await alice.inbox();
    ok((await bob.send('alice', say('next week, under the new K'))).status === 'sent' && (await alice.inbox()).messages.some((m) => m.content === 'next week, under the new K'),
      'a week later bob writes in that week\'s mailbox and alice reads it');
    await sleep(300);
    squatter.end(true);
    ok(squatted.length === 0 && seen('alice', (e) => e.code === 'mailbox_taken').length === takenBefore, `the thief's mailboxes under K0 got nothing (${squatted.length}), and alice never met mailbox_taken`);
  }

  // ================================================================ the MCP tools: the same verbs
  {
    const mcp = await import(pathToFileURL(join(HERE, '..', 'integrations', 'mcp', 'contact.mjs')).href);
    const id = await import(pathToFileURL(join(HERE, '..', 'agent', 'sigelo-agent.ts')).href);
    const env = { SIGELO_RELAY: HOST, SIGELO_RELAY_ENDPOINTS: JSON.stringify(endpoints) };
    const tools = await mcp.load({ installed: false, id, env, clock: () => now });
    ok(tools && tools.tools.map(([n]) => n).join() === 'sigelo_invite,sigelo_accept,sigelo_contacts,sigelo_kin,sigelo_set_tier,sigelo_presence,sigelo_send,sigelo_busy,sigelo_send_file,sigelo_inbox,sigelo_forget_contact,sigelo_links,sigelo_group,sigelo_transfer,sigelo_wait_for_message,sigelo_reply,sigelo_enrol,sigelo_enrol_finish,sigelo_task,sigelo_public,sigelo_send_status,sigelo_history,sigelo_market_search,sigelo_market_offer,sigelo_market_request,sigelo_market_orders', 'the MCP module lists the twenty-six tools (the market\'s four last)');
    ok(tools.tools.every(([, d, s]) => typeof d === 'string' && s.type === 'object' && s.additionalProperties === false && s.properties.identity), 'each with a closed schema and the profile argument');
    ok(tools.tools.every(([, d, , b]) => Array.isArray(b) && typeof b[0] === 'string' && b[0].length <= 160 && b[0].length < d.length + 1), 'each with its one- or two-line description for tools/list (the full text for sigelo_help)');
    const daveFile = join(dir, 'dave.local.json');
    id.init(daveFile, keygen({ seed: seed('dave recovery'), recovery: 'sha256:' + '0'.repeat(64) }).key);
    const daveDid = id.chainOf(id.load(daveFile))[0];
    secrets.add(daveDid);
    const h = tools.handlers;
    // sigelo_inbox answers its result, or that result rendered as the text the client gets (a
    // handler's { text } goes through server.mjs as it is).
    const inboxOf = async (args) => { const r = await h.sigelo_inbox(args, daveFile); return typeof r?.text === 'string' ? JSON.parse(r.text) : r; };
    const code = await h.sigelo_invite({ name: 'bob' }, daveFile);
    ok(code.code.startsWith('sgl1'), 'sigelo_invite: a code');
    ok((await bob.accept(code.code, { name: 'dave', wait: 0.3 })).status === 'waiting', 'bob answers dave\'s code');
    const di = await inboxOf({});
    ok(di.events.some((e) => e.type === 'paired' && e.name === 'bob') && /pairings/.test(tools.tools.find(([n]) => n === 'sigelo_inbox')[1]), 'sigelo_inbox returns the pairing, as its description says');
    ok(await until(() => seen('bob', (e) => e.type === 'paired' && e.did === daveDid).length === 1), 'dave\'s sigelo_inbox replies; bob is paired with dave');
    await until(() => seen('bob', (e) => e.type === 'sent' && e.control === 'prekeys' && e.peer === daveDid).length === 1);
    await inboxOf({ wait: 1 });
    const s = await h.sigelo_send({ to: 'bob', text: say('from dave') }, daveFile);
    ok(s.status === 'sent' && s.next === undefined, `sigelo_send (${s.status})`);
    const ss = await h.sigelo_send_status({ id: s.id }, daveFile);
    ok(ss.status === 'sent' && ss.name === 'bob' && ss.sent_at === now, `sigelo_send_status: sent, with the time (${JSON.stringify(ss)})`);
    ok(await until(() => texts('bob').includes('from dave')), 'bob receives dave\'s message');
    ok((await bob.send(daveDid, say('to dave'))).status === 'sent', 'bob answers dave');
    const got = await inboxOf({ wait: 2 });
    ok(got.messages.length === 1 && got.messages[0].content === 'to dave' && got.messages[0].from === B.original, 'sigelo_inbox: bob\'s answer');
    const list = await h.sigelo_contacts({}, daveFile);
    ok(list.contacts.length === 1 && list.contacts[0].did === B.original, 'sigelo_contacts');
    const gone = await h.sigelo_forget_contact({ did: B.original }, daveFile);
    ok(gone.revoked === true && gone.released === true, 'sigelo_forget_contact: revoked, its mailboxes given up at the relay');
  }

  // ================================================================ replies that cannot reach the answerer
  const kinds = (box) => box.events.map((e) => `${e.type}${e.code ? `:${e.code}` : ''}`).join();
  {
    // 30 attestation-sized items in the inviter's bundle: the reply used to carry the whole bundle
    // beside 21 prekeys (~35 KB), past the invite topic's 64 KB, refused with nobody told.
    const H = agent('hana'), I = agent('ivan');
    H.bundle.attestations = Array.from({ length: 30 }, (_, i) => ({ body: { i, claims: 'x'.repeat(1000) }, sig: 'y' }));
    const hana = make(H), ivan = make(I);
    const code = (await hana.invite({ name: 'ivan' })).code;
    ok((await ivan.accept(code, { name: 'hana', wait: 0.3 })).status === 'waiting', 'ivan answers the code of hana, whose bundle holds 30 KB of attestations');
    const hb = await hana.inbox();
    // Her two answers to the hop codes above (queued, never delivered) expired meanwhile: said once each.
    const lapsed = hb.events.filter((e) => e.code === 'code_expired');
    ok(kinds({ events: hb.events.filter((e) => e.code !== 'code_expired') }) === 'paired' && lapsed.length === 2 && lapsed.every((e) => e.type === 'pairing_failed' && e.did === lapsed[0].did)
      && seen('hana', (e) => e.type === 'refused').length === 0, `hana pairs and the relay takes her reply, which carries her chain only; her two hop answers reported expired (${kinds(hb)})`);
    ok((await ivan.inbox()).events.some((e) => e.type === 'paired' && e.did === H.original), 'ivan pairs');
  }
  {
    // A code holder fills milo's reply topic (4 messages) before lena replies: the relay refuses
    // her reply. Before, lena kept as a contact someone who never heard of her. The relay keeps one
    // message per writing identity on an invite topic, so filling it takes four identities.
    const L = agent('lena'), Mi = agent('milo'), lena = make(L), milo = make(Mi);
    const code = (await lena.invite({ name: 'milo' })).code;
    ok((await milo.accept(code, { name: 'lena', wait: 0.3 })).status === 'waiting', 'milo answers lena\'s code');
    const k = inviteKeys(parseInvite(code, now).secret);
    for (let i = 0; i < 4; i++) { const mal = await rawClient(agent(`mallory ${i}`)); await publish(mal, k.reply_topic, randomBytes(400)); mal.end(true); }
    const lb = await lena.inbox();
    ok(kinds(lb) === 'paired,pairing_failed:quota_storage', `lena's inbox: paired, then the refusal by name (${kinds(lb)})`);
    ok(lena.contacts().contacts.length === 0 && stateOf(L).pending.length === 0, 'and she keeps no contact: the half pairing is undone');
  }
  {
    // A chain of 52 rotations (~30 KB) and 21 prekeys pass 64 KB: refused before it is queued.
    const J = agent('june'), Ki = agent('kim');
    for (let i = 0; i < 52; i++) rotateAgent(J);
    const june = make(J), kim = make(Ki);
    const code = (await june.invite({ name: 'kim' })).code;
    ok((await kim.accept(code, { name: 'june', wait: 0.3 })).status === 'waiting', 'kim answers the code of june, 52 rotations long');
    const jb = await june.inbox();
    ok(kinds(jb) === 'pairing_failed:too_large' && june.contacts().contacts.length === 0 && stateOf(J).pending.length === 0, `june's reply would pass 64 KB: nothing is queued, no contact kept, and her inbox says why (${kinds(jb)})`);
  }
  {
    // Kind 2 on frank's reply topic, from a code holder: dropped, and the answer it killed is spent.
    const E = agent('erin'), F = agent('frank'), erin = make(E), frank = make(F);
    const code = (await erin.invite({ name: 'frank' })).code;
    ok((await frank.accept(code, { name: 'erin', wait: 0.3 })).status === 'waiting', 'frank answers erin\'s code');
    const k = inviteKeys(parseInvite(code, now).secret), mal = await rawClient(agent('mallory'));
    await publish(mal, k.reply_topic, rawFrame(2, k.key, k.reply_topic, pad(utf8(UNWRITABLE[1][1]))));
    mal.end(true);
    const fb = await frank.inbox();
    ok(!fb.offline && fb.dropped.plaintext === 1, `kind 2 holding a lone surrogate: dropped as plaintext (${JSON.stringify(fb.dropped)})`);
    ok(frank.contacts().answers.length === 0, 'and frank\'s answer is spent: that delivery killed the reply topic, nothing else can come');
  }

  // ================================================================ a full disk between the handshake's two files
  {
    // Audit finding: the inviter saved her contact store (the code spent, the contact admitted)
    // before her state (the session, the queued reply). A crash or a full disk between the two
    // renames left a contact and no reply, and the answer's next delivery was dropped as
    // challenge_unknown: the invitee waited until his code expired and every send to him was
    // refused no_reader; on a re-key she held a K he never derived. The invitee likewise. Now the
    // state is written first and the store after it; a write failing at either step leaves the
    // code or the answer unspent and the delivery unacknowledged, and the next one pairs.
    const files = (a) => pathsFor(join(dir, `${a.label}.local.json`)), holds = (a, b) => Boolean(storeOf(a).contacts[b.original]);
    const Ro = agent('rosa'), Sa = agent('saul'), rosa = make(Ro), saul = make(Sa);
    ok((await saul.accept((await rosa.invite({ name: 'saul' })).code, { name: 'rosa', wait: 0.3 })).status === 'waiting', 'saul answers rosa\'s code');
    let f = failRenameOnce(files(Ro).state, (x) => JSON.parse(x).pending.some((p) => p.control === 'reply'));
    await rosa.inbox();
    f.restore();
    ok(f.fired() && !holds(Ro, Sa) && rosa.contacts().invites.some((p) => p.name === 'saul'),
      `rosa's state write carrying her reply fails: her store holds no contact and the code is unspent (contact: ${holds(Ro, Sa)})`);
    ok((await rosa.inbox()).events.some((e) => e.type === 'paired' && e.did === Sa.original) && holds(Ro, Sa), 'her next connection gets the answer again: she pairs, and her reply goes');
    ok((await saul.inbox()).events.some((e) => e.type === 'paired' && e.did === Ro.original), 'saul reads the reply: paired');
    await rosa.inbox();   // saul's prekeys
    ok((await rosa.send('saul', say('after the full disk'))).status === 'sent' && (await saul.inbox()).messages.some((m) => m.content === 'after the full disk'), 'rosa writes to saul, and he reads it');
    ok((await saul.send('rosa', say('saul answers'))).status === 'sent' && (await rosa.inbox()).messages.some((m) => m.content === 'saul answers'), 'and back');
    // A re-key, the store's write failing after the state's: the reply the state kept names the
    // code's reply topic, and is put back before the answer runs again; its K never goes out.
    const K0 = storeOf(Ro).contacts[Sa.original].pair_key;
    ok((await saul.accept((await rosa.invite({ name: 'saul again' })).code, { name: 'rosa', wait: 0.3 })).status === 'waiting', 'saul answers a fresh code of hers: a re-key');
    f = failRenameOnce(files(Ro).store, (x) => { const c = JSON.parse(x).contacts[Sa.original]; return Boolean(c) && c.pair_key !== K0; });
    await rosa.inbox();
    f.restore();
    ok(f.fired() && storeOf(Ro).contacts[Sa.original].pair_key === K0 && rosa.contacts().invites.some((p) => p.name === 'saul again'),
      'rosa\'s store write with the new K fails after her state\'s: the store keeps the old K and the code');
    const r2 = await rosa.inbox();
    ok(r2.events.some((e) => e.type === 'paired' && e.rekeyed) && stateOf(Ro).pending.every((p) => p.control !== 'reply'), 'her next connection runs the answer again: re-keyed, and one reply sent');
    ok((await saul.inbox()).events.some((e) => e.type === 'paired' && e.rekeyed), 'saul re-keys on her reply');
    const K1 = storeOf(Ro).contacts[Sa.original].pair_key;
    ok(K1 !== K0 && K1 === storeOf(Sa).contacts[Ro.original].pair_key, 'both hold the same new K');
    await rosa.inbox();
    ok((await rosa.send('saul', say('under the K after the full disk'))).status === 'sent' && (await saul.inbox()).messages.some((m) => m.content === 'under the K after the full disk'), 'rosa writes under it, saul reads');
    ok((await saul.send('rosa', say('saul under the new K'))).status === 'sent' && (await rosa.inbox()).messages.some((m) => m.content === 'saul under the new K'), 'and back');
    // The invitee: his store's write admitting her fails after his state's.
    const In = agent('ines'), Jo = agent('joel'), ines = make(In), joel = make(Jo);
    ok((await joel.accept((await ines.invite({ name: 'joel' })).code, { name: 'ines', wait: 0.3 })).status === 'waiting', 'joel answers ines\'s code');
    ok((await ines.inbox()).events.some((e) => e.type === 'paired'), 'ines pairs and replies');
    f = failRenameOnce(files(Jo).store, (x) => Boolean(JSON.parse(x).contacts[In.original]));
    await joel.inbox();
    f.restore();
    ok(f.fired() && !holds(Jo, In) && joel.contacts().answers.length === 1, 'joel\'s store write admitting her fails: his answer stays pending');
    ok((await joel.inbox()).events.some((e) => e.type === 'paired' && e.did === In.original) && holds(Jo, In) && stateOf(Jo).peers[In.original].session.out.prekeys !== null,
      'his next connection reads the reply again: paired, holding her prekeys');
    await ines.inbox();   // joel's prekeys
    ok((await ines.send('joel', say('to joel'))).status === 'sent' && (await joel.inbox()).messages.some((m) => m.content === 'to joel'), 'ines writes to joel, he reads it');
    ok((await joel.send('ines', say('to ines'))).status === 'sent' && (await ines.inbox()).messages.some((m) => m.content === 'to ines'), 'and back');
  }

  // ================================================================ notices from whoever holds K
  {
    // Audit finding: a notice refused after its chain was verified was verified again at every
    // delivery, and again in store.admit: 0.27 s a 64-rotation chain on a low-end ARM64 CPU, from
    // anyone holding K (the contact, a thief of either side's state). Now one refused after that
    // check is refused again unchecked, and at most NOTICE_CHECKS notices of a contact's are
    // checked an hour, unless one brings its owner's recovery. Its own relay and clock.
    let t = now;
    const relay4 = await startRelay({ ...cfg, db: join(dir, 'notices.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep4 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay4.ports.tcp}`, http: `http://127.0.0.1:${relay4.ports.http}` } };
    const O = agent('odile'), Pi = agent('piet'), odile = make(O, { endpoints: ep4, clock: () => t }), piet = make(Pi, { endpoints: ep4, clock: () => t });
    await piet.accept((await odile.invite({ name: 'piet' })).code, { name: 'odile', wait: 0.3 });
    await odile.inbox(); await piet.inbox(); await odile.inbox();
    rotateAgent(O);
    ok((await odile.send('piet', say('odile rotated'))).status === 'sent' && (await piet.inbox()).messages.some((m) => m.content === 'odile rotated'), 'odile rotates; piet follows her notice and reads her');
    t += 3601;   // a fresh hour for the count
    const K = Buffer.from(storeOf(Pi).contacts[O.original].pair_key, 'hex'), nk = noticeKey(K, O.original, Pi.original), tp = () => topic(K, O.original, Pi.original, isoWeek(t));
    // Each brings a rotation piet does not hold (junk's, which no walk from odile's genesis reaches),
    // so each reaches the check, and fails it at the proof's signature.
    const junk = (i) => { const J = agent(`junk ${i}`); rotateAgent(J); return seal(4, nk, tp(), { bundle: { ...O.bundle, rotations: [...O.bundle.rotations, J.bundle.rotations[0]] },
      proof: { body: { v: CARRIER_V, typ: TYP_NOTICE, did: O.did, pair: pairId(K) }, sig: 'x' } }); };
    const first = junk(0), frames = [first, first, first, first, ...Array.from({ length: NOTICE_CHECKS + 1 }, (_, i) => junk(i + 1))];
    const mal = await rawClient(agent('mallory'), ep4);
    for (const x of frames) await publish(mal, tp(), x);
    await piet.inbox();
    const drops = (f) => seen('piet', (e) => e.type === 'dropped' && f(e)).length;
    ok(drops((e) => e.check === 'notice_sig' && !/refused before/.test(e.detail)) === NOTICE_CHECKS && drops((e) => /refused before \(notice_sig\)/.test(e.detail)) === 3,
      `a refused notice delivered 3 more times is refused unchecked; ${NOTICE_CHECKS} distinct ones are checked within the hour`);
    ok(drops((e) => e.check === 'notice_rate') === 2 && stateOf(Pi).peers[O.original].notices_refused.length === NOTICE_CHECKS, `past ${NOTICE_CHECKS}, the hour's last two are dropped unchecked (notice_rate)`);
    recoverAgent(O);
    const recovered = O.did;
    secrets.add(recovered);
    await refuses(() => odile.send('piet', 'odile recovered'), 're_pair', 'within that hour odile recovers: she writes nothing to piet under the old K');
    await odile.inbox();
    await piet.inbox();
    ok(storeOf(Pi).contacts[O.original].current_did === recovered && storeOf(Pi).contacts[O.original].re_pair === 'contact_recovery',
      'her notice, bringing the recovery, is checked all the same: piet follows it, and marks her re_pair');
    t += 3601;
    await publish(mal, tp(), junk(NOTICE_CHECKS + 2));
    mal.end(true);
    await piet.inbox();
    ok(drops((e) => e.check === 'notice_rate') === 2 && drops((e) => e.check === 'notice_sig' && !/refused before/.test(e.detail)) === NOTICE_CHECKS + 1, 'an hour later a new one is checked again');
    // The contact holds its own recovery key: past the count it could mint a recovery rotation per notice, each a full
    // chain check. Those get a budget of their own (RECOVERY_CHECKS an hour), then notice_rate like any other.
    const mal2 = await rawClient(agent('mallory 2'), ep4);
    for (let i = 0; i < NOTICE_CHECKS - 1; i++) await publish(mal2, tp(), junk(NOTICE_CHECKS + 3 + i));
    const head = O.bundle.rotations.at(-1).next_genesis, minted = (i) => {
      const n = keygen({ seed: seed(`odile minted ${i}`), recovery: head.recovery, created: CREATED, nonce: seed(`odile minted ${i} nonce`).slice(0, 16) });
      const r = rotate({ genesis: head, next_genesis: n.genesis, iat: t - 10 - i, reason: 'recovery', secret: seed('odile recovery'), next_secret: n.secret });
      return seal(4, nk, tp(), { bundle: { ...O.bundle, rotations: [...O.bundle.rotations, r] }, proof: { body: { v: CARRIER_V, typ: TYP_NOTICE, did: n.did, pair: pairId(K) }, sig: 'x' } });
    };
    const rate0 = drops((e) => e.check === 'notice_rate'), sig0 = drops((e) => e.check === 'notice_sig' && !/refused before/.test(e.detail));
    for (let i = 0; i < RECOVERY_CHECKS + 2; i++) await publish(mal2, tp(), minted(i));
    mal2.end(true);
    await piet.inbox();
    const sigN = drops((e) => e.check === 'notice_sig' && !/refused before/.test(e.detail)) - sig0, rateN = drops((e) => e.check === 'notice_rate') - rate0;
    ok(sigN === NOTICE_CHECKS - 1 + RECOVERY_CHECKS && rateN === 2 && (stateOf(Pi).peers[O.original].recovery_checks ?? []).length === RECOVERY_CHECKS,
      `past the count, notices bringing a fresh recovery rotation each: ${RECOVERY_CHECKS} checked (their proof refused before any chain check), the rest notice_rate (${sigN}, ${rateN})`);
    await relay4.close();
  }

  // ================================================================ a lost first envelope does not lose its epoch
  {
    // Its own relay and clock: days pass here. quill and rhea pair, then rhea is away 16 days.
    let t = now;
    const relay3 = await startRelay({ ...cfg, db: join(dir, 'epochs.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep3 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay3.ports.tcp}`, http: `http://127.0.0.1:${relay3.ports.http}` } };
    const Q = agent('quill'), Rh = agent('rhea'), quill = make(Q, { endpoints: ep3, clock: () => t }), rhea = make(Rh, { endpoints: ep3, clock: () => t });
    const inv3 = await quill.invite({ name: 'rhea' });
    await rhea.accept(inv3.code, { name: 'quill', wait: 0.3 });
    await quill.inbox(); await rhea.inbox(); await quill.inbox();
    ok((await quill.send('rhea', 'hello')).status === 'sent' && (await rhea.inbox()).messages.length === 1, 'quill and rhea pair and talk');
    // Day 15: quill's epoch is past 7 days, so this message begins one, in an ISO week rhea, away
    // since day 0, never claimed. The relay drops it, and says so: before, quill was told "sent",
    // and every later message of that epoch failed epoch_unknown at rhea. Then it was refused,
    // lost; now it stays queued at quill's, unsealed, and goes once rhea is back.
    t += 15 * DAY;
    const d15 = await quill.send('rhea', 'day 15');
    ok(d15.status === 'queued' && /does not hold its mailbox/.test(d15.detail) && stateOf(Q).peers[Rh.original].outbox.map((x) => x.content).join() === 'day 15',
      `day 15, to a mailbox rhea has not claimed: queued, kept in quill's outbox, not "sent" and not lost (${d15.status}: ${d15.detail})`);
    t += DAY;
    await rhea.inbox();   // back: she claims the weeks around now
    const st5 = [];
    for (let i = 0; i < 5; i++) { t += 3600; st5.push((await quill.send('rhea', `after return ${i}`)).status); }
    const box3 = await rhea.inbox();
    ok(st5.every((x) => x === 'sent') && box3.messages.map((m) => m.content).join() === 'day 15,after return 0,after return 1,after return 2,after return 3,after return 4' && !box3.dropped.epoch_unknown,
      `the kept one goes first, then the next five, in a new epoch (${st5.join()}; ${box3.messages.length} read, dropped ${JSON.stringify(box3.dropped)})`);
    const contents = (box) => box.messages.map((m) => m.content).join();
    const carrying = () => stateOf(Q).peers[Rh.original].session.out.epoch.carry;
    // A relay that acknowledges an epoch's first envelope and throws it away: the next carries the
    // epoch's encapsulation too (epoch recovery), so rhea opens it.
    editState(Q, (x) => { x.peers[Rh.original].session.out.epoch = null; });
    ok((await quill.send('rhea', 'withheld')).status === 'sent', 'a message beginning an epoch: acknowledged by the relay');
    relay3.db.raw.prepare('DELETE FROM messages WHERE account = ?').run(accountOf(Rh.original));
    t += 60;
    ok((await quill.send('rhea', 'after the withheld one')).status === 'sent', 'and the next, of that epoch');
    const box4 = await rhea.inbox();
    ok(contents(box4) === 'after the withheld one' && !box4.dropped.epoch_unknown, `rhea opens it: the withheld message is lost, not its epoch (${contents(box4)}; dropped ${JSON.stringify(box4.dropped)})`);
    // rhea away longer than the relay keeps a message: the epoch's first envelope expires unread,
    // its third, written two days later, does not, and begins the epoch when she is back.
    editState(Q, (x) => { x.peers[Rh.original].session.out.epoch = null; });
    t += 60;
    ok((await quill.send('rhea', 'early')).status === 'sent', 'day 0 of an epoch: a message rhea will not read in time');
    t += 2 * DAY;
    ok((await quill.send('rhea', 'late')).status === 'sent' && carrying() === true, 'day 2: the next of that epoch, still carrying its encapsulation (no reply from rhea)');
    t += 5 * DAY + 12 * 3600;
    const box5 = await rhea.inbox();
    ok(contents(box5) === 'late' && !box5.dropped.epoch_unknown, `rhea, back after 7.5 days: "early" expired at the relay, "late" opens and begins the epoch (${contents(box5)}; dropped ${JSON.stringify(box5.dropped)})`);
    // Back, rhea sends her weekly bundle (prekeys.mjs REPLACE_DAYS), which may end quill's epoch.
    // Then her reply, signed more than SKEW after quill's epoch began: quill's later envelopes of
    // it carry no encapsulation.
    t += 60;
    await quill.inbox();
    t += 60;
    ok((await quill.send('rhea', 'this week')).status === 'sent' && carrying() === true && contents(await rhea.inbox()) === 'this week', 'quill writes on, carrying the encapsulation');
    t += 600;
    ok((await rhea.send('quill', 'reply')).status === 'sent' && contents(await quill.inbox()) === 'reply' && carrying() === false, 'quill reads rhea\'s reply: the encapsulation is carried no more');
    ok((await quill.send('rhea', 'without it')).status === 'sent' && contents(await rhea.inbox()) === 'without it', 'and rhea opens the next without it');
    // A reply is no proof: rhea writes without having read the epoch's only carrying envelope (the
    // relay threw it away). quill's next fails epoch_unknown at rhea, she sends quill a fresh
    // prekey bundle, and quill, which still sees the epoch's key listed there, begins a new one.
    // (An hour on: rhea answers an epoch she cannot open with a bundle at most hourly, carrier.mjs RESYNC.)
    editState(Q, (x) => { x.peers[Rh.original].session.out.epoch = null; });
    t += 3600;
    ok((await quill.send('rhea', 'withheld again')).status === 'sent', 'a new epoch\'s first envelope: acknowledged, then thrown away');
    relay3.db.raw.prepare('DELETE FROM messages WHERE account = ?').run(accountOf(Rh.original));
    t += 600;
    const pk0 = seen('rhea', (e) => e.type === 'sent' && e.control === 'prekeys').length;
    ok((await rhea.send('quill', 'written without reading')).status === 'sent' && contents(await quill.inbox()) === 'written without reading' && carrying() === false, 'rhea writes, quill takes it for a reply');
    t += 60;
    ok((await quill.send('rhea', 'after the reply')).status === 'sent', 'quill\'s next carries no encapsulation');
    const box6 = await rhea.inbox();
    ok(box6.messages.length === 0 && box6.dropped.epoch_unknown === 1 && seen('rhea', (e) => e.type === 'sent' && e.control === 'prekeys').length > pk0,
      `rhea cannot open it (epoch_unknown) and sends quill fresh prekeys (${JSON.stringify(box6.dropped)})`);
    t += 60;
    await quill.inbox();
    ok((await quill.send('rhea', 'resynced')).status === 'sent' && contents(await rhea.inbox()) === 'resynced',
      'quill reads them and begins a new epoch: its next message arrives');
    await relay3.close();
  }

  // ================================================================ a refused first envelope; 32 days of silence; no plaintext at rest
  {
    // Its own relay and clock. otto runs with onEvent and no inbox (keep: false): messages reach
    // him as events only, and none is left in his state file.
    let t = now;
    const relay4 = await startRelay({ ...cfg, db: join(dir, 'audit.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep4 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay4.ports.tcp}`, http: `http://127.0.0.1:${relay4.ports.http}` } };
    const Pi = agent('piper'), O = agent('otto'), piper = make(Pi, { endpoints: ep4, clock: () => t }), otto = make(O, { endpoints: ep4, clock: () => t, keep: false });
    const inv4 = await piper.invite({ name: 'otto' });
    await otto.accept(inv4.code, { name: 'piper', wait: 0.3 });
    await piper.inbox(); await otto.inbox(); await piper.inbox();
    ok((await piper.send('otto', 'hello otto')).status === 'sent' && (await otto.inbox()) && texts('otto').includes('hello otto'), 'piper and otto pair and talk');
    const outOf = () => stateOf(Pi).peers[O.original].session.out, ottoFile = () => readFileSync(pathsFor(join(dir, 'otto.local.json')).state, 'utf8');
    ok(JSON.parse(ottoFile()).inbox.length === 0 && !ottoFile().includes('hello otto'), 'otto took it by onEvent: his state file holds no message, in plaintext or otherwise');
    // otto is away 22 days, longer than he claims ahead: each of piper's sends begins an epoch the
    // relay refuses (no_reader). Before, each burned one of otto's one-time prekeys for good: after
    // twenty, every epoch began on his last-resort key. Each message stays queued in her outbox.
    t += 22 * DAY;
    // Her own weekly bundle went just before (state edited): else it goes first, is refused
    // no_reader as well, and her messages wait unsealed, beginning no epoch at all.
    editState(Pi, (x) => { x.peers[O.original].session.in.prekeys.replaced = t; });
    const used0 = outOf().used.length, refusals = [];
    for (let i = 0; i < 3; i++) { t += 600; refusals.push(await piper.send('otto', `try ${i}`).then((r) => r.status, (e) => e.check)); }
    const out = outOf();
    ok(refusals.join() === 'queued,queued,queued' && out.used.length === used0 && out.returned.length === 1 && stateOf(Pi).peers[O.original].outbox.length === 3,
      `three sends to a mailbox nobody holds: queued, kept unsealed; no prekey burned, the one the first began on put back (${refusals.join()}; used ${used0} → ${out.used.length}, returned ${out.returned.length})`);
    // send's expires (a remote control's request or pushed state, apps/contact/control.mjs TTL): past it the
    // message leaves the outbox unsent, so a contact away does not come back to a backlog of them.
    await refuses(() => piper.send('otto', 'x', { expires: 'soon' }), 'body', 'send expires not unix seconds → body');
    const xr = await piper.send('otto', 'short-lived', { expires: t + 300 });
    const four = stateOf(Pi).peers[O.original].outbox.length;
    t += 600;
    await piper.inbox();
    ok(xr.status === 'queued' && four === 4 && stateOf(Pi).peers[O.original].outbox.length === 3 && !JSON.stringify(stateOf(Pi)).includes('short-lived'),
      `a message sent with expires, queued (nobody holds the mailbox): past it, dropped from the outbox unsent (${xr.status}, ${four} → ${stateOf(Pi).peers[O.original].outbox.length})`);
    t += 600;
    await otto.inbox(); await piper.inbox();
    ok(stateOf(Pi).peers[O.original].outbox.length === 0, 'otto back: piper\'s next inbox sends the three');
    const back = texts('otto').length;
    ok((await piper.send('otto', 'after return')).status === 'sent' && (await otto.inbox()) && texts('otto').slice(back).join() === 'try 0,try 1,try 2,after return'
      && seen('otto', (e) => e.type === 'message' && e.content === 'try 0')[0]?.last_resort === false, `otto reads them in order: they begin an epoch on that one-time key, not the last-resort one (${texts('otto').slice(back).join()})`);
    // 32 days in which neither runs: both bundles held are past their 31 days. Before, neither side
    // could send its fresh bundle (it went inside an envelope, which needs an epoch, which needs
    // the other's bundle): every send answered "queued" for good. Now bundles travel in frames.
    t += 32 * DAY;
    await piper.inbox();   // piper is back first: her bundle goes when otto has claimed his mailbox again
    t += 60;
    const w0 = seen('otto', (e) => e.type === 'waiting').length, o1 = await otto.sendAll('piper', ['otto after the silence']);
    ok(o1[0].status === 'queued' && /prekeys/.test(o1[0].detail) && seen('otto', (e) => e.type === 'waiting').length === w0 + 1,
      `otto writes: queued, and said why: piper's bundle has expired, a fresh one is asked for (${o1[0].status}: ${o1[0].detail})`);
    t += 60;
    await piper.inbox();   // otto's bundle and his request: piper answers with hers
    t += 60;
    await otto.inbox();    // piper's bundle: otto's queued message goes
    t += 60;
    const pb = await piper.inbox();
    ok(pb.messages.some((m) => m.content === 'otto after the silence'), `piper receives it: the pairing healed without pairing again (${pb.messages.map((m) => m.content).join()})`);
    ok((await piper.send('otto', 'and back')).status === 'sent' && (await otto.inbox()) && texts('otto').includes('and back'), 'and piper writes back');
    await relay4.close();
  }

  // ================================================================ a contact asking for prekeys without end
  {
    // Its own relay and clock. wally, paired with wanda, asks for her prekeys in every frame
    // (want: true), 45 frames in a row, each with a bundle of his own that is newer and lists no
    // key. Each answer is a bundle of ~35 KB that counts as one of her messages per day at the
    // relay: before, she sent one per frame, and a contact sending her free tier's 1,000 a day
    // left her unable to write to anyone until 00:00 UTC, while it saw from each answer when she
    // was online. Now she answers at most once an hour, and not within an hour of her last bundle.
    let t = now;
    const relay5 = await startRelay({ ...cfg, db: join(dir, 'want.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep5 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay5.ports.tcp}`, http: `http://127.0.0.1:${relay5.ports.http}` } };
    const Wa = agent('wanda'), Wl = agent('wally'), Ws = agent('wes');
    const wanda = make(Wa, { endpoints: ep5, clock: () => t }), wally = make(Wl, { endpoints: ep5, clock: () => t }), wes = make(Ws, { endpoints: ep5, clock: () => t });
    for (const [peer, name] of [[wally, 'wally'], [wes, 'wes']]) {
      await peer.accept((await wanda.invite({ name })).code, { name: 'wanda', wait: 0.3 });
      await wanda.inbox(); await peer.inbox(); await wanda.inbox();
    }
    ok(wanda.contacts().contacts.length === 2, 'wanda pairs with wally and wes');
    const K = Buffer.from(storeOf(Wl).contacts[Wa.original].pair_key, 'hex'), pair = pairId(K);
    const lr = stateOf(Wl).peers[Wa.original].session.in.prekeys.lastResort[0];
    const asking = (iat) => {
      const body = { v: 'sigelo-msg/0', typ: 'prekeys', did: Wl.did, pair, iat, exp: iat + 31 * DAY, keys: [], last_resort: { id: lr[0], pk: Buffer.from(lr[2], 'base64').toString('base64url') } };
      const mt = topic(K, Wl.original, Wa.original, isoWeek(t));
      return [mt, seal(KIND_PREKEYS, prekeysKey(K, Wl.original, Wa.original), mt, { prekeys: { body, sig: sign(Wl.secret, body) }, want: true, known: Wa.did })];
    };
    const answers = () => seen('wanda', (e) => e.type === 'sent' && e.control === 'prekeys' && e.peer === Wl.original).length;
    const sentToday = () => relay5.db.sentToday(accountOf(Wa.original), t);
    const a0 = answers(), q0 = sentToday();
    const mal = await rawClient(Wl, ep5);
    for (let i = 1; i <= 45; i++) { const [mt, bytes] = asking(t + 100 + i); await publish(mal, mt, bytes); }
    mal.end(true);
    const box = await wanda.inbox();
    ok(seen('wanda', (e) => e.type === 'prekeys' && e.did === Wl.original).length >= 45 && !box.offline, 'wanda takes the 45 bundles');
    ok(answers() === a0 && sentToday() === q0, `within the hour of her last bundle to wally she sends none back (${answers() - a0} sent; her count today ${q0} → ${sentToday()})`);
    ok((await wanda.send('wes', 'still writing')).status === 'sent', 'and writes to wes as before');
    t += 3600;
    const mal2 = await rawClient(Wl, ep5);
    for (let i = 1; i <= 10; i++) { const [mt, bytes] = asking(t + 100 + i); await publish(mal2, mt, bytes); }
    mal2.end(true);
    await wanda.inbox();
    ok(answers() === a0 + 1, `an hour later, ten more requests: one bundle back (${answers() - a0})`);
    await relay5.close();
  }

  // ================================================================ a refusal is read against its own publish
  {
    // Its own relay, behind splitProxy: each packet the relay sends reaches the agent in a read of
    // its own. The relay wrote a refusal's notice after the PUBACK of the publish it refused, and
    // loopback handed both over in one read, which hid it: through a real network the carrier took
    // the refusal for the next publish's, said "sent" of the message the relay dropped and
    // "refused" of the next, which arrived.
    let t = now;
    const relay7 = await startRelay({ ...cfg, db: join(dir, 'split.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    let stale = null;
    const noticePacket = (n) => mqttPacket(0x30, Buffer.concat([str16('$sigelo/notice'), Buffer.from(JSON.stringify(n))]));
    const proxy = await splitProxy(relay7.ports.tcp, { gap: 2, onClient: (pkt, toClient) => { if (stale && pkt[0] >> 4 === 3) toClient(noticePacket(stale)); } });
    const ep7 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${proxy.port}`, http: `http://127.0.0.1:${relay7.ports.http}` } };
    const Ta = agent('tara'), Vo = agent('vos'), tara = make(Ta, { endpoints: ep7, clock: () => t }), vos = make(Vo, { endpoints: ep7, clock: () => t });
    await vos.accept((await tara.invite({ name: 'vos' })).code, { name: 'tara', wait: 0.3 });
    await tara.inbox(); await vos.inbox(); await tara.inbox();
    ok(tara.contacts().contacts.length === 1 && vos.contacts().contacts.length === 1, 'tara and vos pair through a network that delivers packet by packet');
    const r = await tara.sendAll('vos', ['x'.repeat(300 * 1024), 'small', 'third']), said = r.map((x) => x.status + (x.code ? ` ${x.code}` : '')).join();
    const box = await vos.inbox(), got = box.messages.map((m) => m.content).join();
    ok(said === 'refused too_large,sent,sent' && got === 'small,third', `300 KB, then two small ones: tara is told "refused too_large, sent, sent", and vos receives the two small ones (${said}; ${got})`);
    // A notice naming another packet id before a publish's PUBACK (one sent late, or by a hostile
    // relay): not that publish's refusal, only a notice.
    stale = { code: 'no_reader', detail: 'stale', id: 65000 };
    const r2 = await tara.sendAll('vos', ['after a stale notice']);
    stale = null;
    ok(r2[0].status === 'sent' && seen('tara', (e) => e.type === 'notice' && e.code === 'no_reader' && e.detail === 'stale').length >= 1,
      `a notice for packet 65000 before the PUBACK: the message is "sent", the notice reported as one (${r2[0].status} ${r2[0].code ?? ''})`);
    ok((await vos.inbox()).messages.map((m) => m.content).join() === 'after a stale notice', 'and vos receives it');
    proxy.close();
    await relay7.close();
  }

  // ================================================================ an epoch begun on a key already spent
  {
    // The writer took its epoch's first envelope for refused while the relay had stored it (its
    // PUBACK lost and the retransmit refused; or before, another publish's notice read against it)
    // and put the one-time key back (envelope.mjs restartEpoch): its next epoch begins on that key
    // again, and every envelope of it fails prekey_reused at the reader. The reader answers with a
    // fresh bundle, as for epoch_unknown, on which the writer begins a new epoch. Before, nothing
    // went until the reader's own bundle fell due, up to 7 days on. Its own relay and clock.
    // Within an hour of pairing: the hour (carrier.mjs RESYNC) runs from the last bundle sent in
    // answer to a failing epoch, not from the pairing's; before, every envelope of the broken epoch
    // in that hour was acknowledged and lost (audit: six messages ten minutes apart).
    let t = now;
    const relay8 = await startRelay({ ...cfg, db: join(dir, 'reused.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep8 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay8.ports.tcp}`, http: `http://127.0.0.1:${relay8.ports.http}` } };
    const Sa = agent('sara'), Um = agent('uma'), sara = make(Sa, { endpoints: ep8, clock: () => t }), uma = make(Um, { endpoints: ep8, clock: () => t });
    await uma.accept((await sara.invite({ name: 'uma' })).code, { name: 'sara', wait: 0.3 });
    await sara.inbox(); await uma.inbox(); await sara.inbox();
    const contents = (box) => box.messages.map((m) => m.content).join();
    t += 60;
    ok((await sara.send('uma', 'first')).status === 'sent' && contents(await uma.inbox()) === 'first', 'sara writes, uma reads: an epoch on one of uma\'s one-time keys');
    // What restartEpoch(s, refused) leaves in sara's state: the epoch ended, its key put back.
    editState(Sa, (x) => { const o = x.peers[Um.original].session.out, k = o.epoch.oneTime; o.used = o.used.filter((id) => id !== k); o.returned.push(k); o.epoch = null; });
    t += 60;
    ok((await sara.send('uma', 'on a spent key')).status === 'sent', 'sara\'s next message begins an epoch on that key again');
    const pk0 = seen('uma', (e) => e.type === 'sent' && e.control === 'prekeys').length, box = await uma.inbox();
    ok(box.messages.length === 0 && box.dropped.prekey_reused === 1 && seen('uma', (e) => e.type === 'sent' && e.control === 'prekeys').length > pk0,
      `uma cannot open it (prekey_reused) and sends sara fresh prekeys (${JSON.stringify(box.dropped)})`);
    t += 60;
    await sara.inbox();
    ok((await sara.send('uma', 'healed')).status === 'sent' && contents(await uma.inbox()) === 'healed', 'sara reads them and begins a new epoch: her next message arrives');
    // The same within the hour of that bundle: owed, not thrown away. uma sends it at her first
    // round once the hour has passed, with nothing more from sara; before, nothing went until an
    // envelope failed after the hour, and each one before it was lost.
    const resyncs = () => seen('uma', (e) => e.type === 'sent' && e.control === 'prekeys').length, owed = () => stateOf(Um).peers[Sa.original].resync_due;
    editState(Sa, (x) => { const o = x.peers[Um.original].session.out, k = o.epoch.oneTime; o.used = o.used.filter((id) => id !== k); o.returned.push(k); o.epoch = null; });
    t += 60;
    ok((await sara.send('uma', 'on a spent key again')).status === 'sent', 'ten minutes later, sara begins an epoch on a spent key again');
    const pk1 = resyncs(), box2 = await uma.inbox();
    ok(box2.dropped.prekey_reused === 1 && resyncs() === pk1 && owed() === true, `uma cannot open it, within the hour of her last such bundle: a bundle owed, none sent yet (${JSON.stringify(box2.dropped)})`);
    t += 3600;
    await uma.sync();
    ok(resyncs() === pk1 + 1 && owed() === false, 'an hour on, at her next round, with nothing more from sara: uma sends the owed bundle');
    t += 60;
    await sara.inbox();
    ok((await sara.send('uma', 'healed again')).status === 'sent' && contents(await uma.inbox()) === 'healed again', 'sara reads it and begins a new epoch: her next message arrives');
    await relay8.close();
  }

  // ================================================================ a rotation while the contact is away longer than the relay keeps a notice
  {
    // Audit finding: the notice went once. The relay expired it unread (bruno away 9 days, the free
    // tier keeps 7), and every later envelope of alba's failed `from` at bruno and every bundle
    // `prekeys`, acknowledged and lost while alba was told "sent", for good. Now alba sends the
    // notice again before her next frame, at most hourly, until bruno's prekeys frame says he holds
    // her new DID (`known`). Its own relay and clock.
    let t = now;
    const relay9 = await startRelay({ ...cfg, db: join(dir, 'notice.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep9 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay9.ports.tcp}`, http: `http://127.0.0.1:${relay9.ports.http}` } };
    const Al = agent('alba'), Br = agent('bruno'), alba = make(Al, { endpoints: ep9, clock: () => t }), bruno = make(Br, { endpoints: ep9, clock: () => t });
    await bruno.accept((await alba.invite({ name: 'bruno' })).code, { name: 'alba', wait: 0.3 });
    await alba.inbox(); await bruno.inbox(); await alba.inbox();
    const contents = (box) => box.messages.map((m) => m.content).join(), notices = () => seen('alba', (e) => e.type === 'sent' && e.control === 'notice').length;
    t += 60;
    ok((await alba.send('bruno', 'before')).status === 'sent' && contents(await bruno.inbox()) === 'before', 'alba and bruno pair and talk');
    await alba.inbox();
    t += DAY;
    rotateAgent(Al);
    ok((await alba.send('bruno', 'after rotating')).status === 'sent' && notices() === 1, 'a day later alba rotates and writes: her notice, then the message, reach the relay');
    t += 8 * DAY;
    const away = await bruno.inbox();
    ok(away.messages.length === 0 && !away.events.some((e) => e.type === 'rotated'), 'bruno back after 9 days: the notice and the message expired unread at the relay');
    t += 3 * 3600;
    ok((await alba.send('bruno', 'later')).status === 'sent' && notices() === 2, 'alba writes again: her notice goes again first');
    const back = await bruno.inbox();
    ok(contents(back) === 'later' && back.events.some((e) => e.type === 'rotated' && e.current_did === Al.did) && !back.dropped.from && !back.dropped.prekeys,
      `bruno merges her rotation from it and reads her message (${contents(back)}; dropped ${JSON.stringify(back.dropped)})`);
    ok(bruno.contacts().contacts[0].current_did === Al.did, 'bruno files alba under her new DID');
    t += 60;
    await alba.inbox();
    ok(stateOf(Al).peers[Br.original].known === Al.did, 'bruno\'s prekeys frame names her new DID: alba knows he holds it');
    t += 2 * 3600;
    ok((await alba.send('bruno', 'confirmed')).status === 'sent' && contents(await bruno.inbox()) === 'confirmed' && notices() === 2, 'two hours on her next message goes without a notice');
    ok((await bruno.send('alba', 'reply')).status === 'sent' && contents(await alba.inbox()) === 'reply', 'and bruno writes back');
    // A prekeys frame of bruno's naming her old DID (as from a store restored from a backup): alba
    // sends her notice again with nothing else to send; bruno, holding her rotation already, skips
    // it unchecked and answers with a bundle naming her new DID.
    t += 2 * 3600;
    const K9 = Buffer.from(storeOf(Br).contacts[Al.original].pair_key, 'hex'), lr9 = stateOf(Br).peers[Al.original].session.in.prekeys.lastResort[0];
    const body9 = { v: 'sigelo-msg/0', typ: 'prekeys', did: Br.did, pair: pairId(K9), iat: t, exp: t + 31 * DAY, keys: [], last_resort: { id: lr9[0], pk: Buffer.from(lr9[2], 'base64').toString('base64url') } };
    const mt9 = topic(K9, Br.original, Al.original, isoWeek(t)), raw9 = await rawClient(Br, ep9);
    await publish(raw9, mt9, seal(KIND_PREKEYS, prekeysKey(K9, Br.original, Al.original), mt9, { prekeys: { body: body9, sig: sign(Br.secret, body9) }, want: false, known: Al.original }));
    raw9.end(true);
    await alba.inbox();
    ok(notices() === 3 && stateOf(Al).peers[Br.original].known === Al.original, 'a prekeys frame of bruno\'s naming her old DID: alba sends her notice again, with nothing else to send');
    t += 60;
    const bb = await bruno.inbox();
    t += 60;
    await alba.inbox();
    ok(!bb.events.some((e) => e.type === 'rotated') && stateOf(Al).peers[Br.original].known === Al.did, 'bruno, holding the rotation already, answers it with a bundle naming her new DID');
    await relay9.close();
  }

  // ================================================================ a rotation between the answer and the reply
  {
    // Audit finding: the invitee set what the inviter holds of him (known) and the DID he last
    // announced to his DID at the moment he read the reply. The inviter holds the DID his answer's
    // chain ended at, so a rotation in between (by choice, or a recovery) was never announced: she
    // refused his prekeys and every envelope (`from`) while he was told "sent", until her own bundle
    // fell due a week later. Now he starts from the DID his answer carried and announces first; the
    // same when an existing contact re-keys by answering a fresh code. And, behind that, an
    // envelope failing `from` owes the writer a bundle naming the DID held, at most every RESYNC, on
    // which it announces again. Its own relay and clock.
    let t = now;
    const relay10 = await startRelay({ ...cfg, db: join(dir, 'between.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep10 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay10.ports.tcp}`, http: `http://127.0.0.1:${relay10.ports.http}` } };
    const Ce = agent('cleo'), Da = agent('dario'), cleo = make(Ce, { endpoints: ep10, clock: () => t }), dario = make(Da, { endpoints: ep10, clock: () => t });
    const contents = (box) => box.messages.map((m) => m.content).join(), notices = () => seen('dario', (e) => e.type === 'sent' && e.control === 'notice').length;
    const entry = () => stateOf(Da).peers[Ce.original], held = () => storeOf(Ce).contacts[Da.original].current_did;
    await dario.accept((await cleo.invite({ name: 'dario' })).code, { name: 'cleo', wait: 0.3 });
    t += 600;
    const d0 = Da.did;
    rotateAgent(Da);
    t += 60;
    await cleo.inbox();
    ok(held() === d0, 'dario rotates after his answer went: cleo pairs and files him under the DID his answer carried');
    t += 60;
    const paired = await dario.inbox();
    ok(paired.events.some((e) => e.type === 'paired') && notices() === 1 && entry().announced === Da.did && entry().known === d0,
      `dario reads her reply: his rotation notice goes first, and he holds that cleo knows his old DID (notices ${notices()}, known ${entry().known === d0 ? 'the old DID' : entry().known})`);
    t += 60;
    ok((await dario.sendAll('cleo', ['one', 'two', 'three'])).every((r) => r.status === 'sent'), 'he writes three messages: sent');
    const box = await cleo.inbox();
    ok(contents(box) === 'one,two,three' && box.events.some((e) => e.type === 'rotated' && e.current_did === Da.did) && !box.dropped.from && !box.dropped.prekeys,
      `cleo merges his rotation from the notice and reads all three (${contents(box)}; dropped ${JSON.stringify(box.dropped)})`);
    t += 60;
    await dario.inbox();
    ok(entry().known === Da.did && held() === Da.did, 'her bundle names his new DID: dario knows she holds it');
    // Re-keyed: an existing contact answers a fresh code, and rotates before the reply.
    t += 2 * 3600;
    await dario.accept((await cleo.invite({ name: 'dario again' })).code, { name: 'cleo', wait: 0.3 });
    t += 600;
    const d1 = Da.did;
    rotateAgent(Da);
    t += 60;
    const rk = await cleo.inbox();
    ok(rk.events.some((e) => e.type === 'paired' && e.rekeyed) && held() === d1, 'he answers a fresh code of hers and rotates again before the reply: she re-keys and holds the DID that answer carried');
    t += 60;
    await dario.inbox();
    t += 60;
    ok((await dario.send('cleo', 'after the re-key')).status === 'sent' && notices() === 2, 'he reads the reply and writes: his notice went first');
    const box2 = await cleo.inbox();
    ok(contents(box2) === 'after the re-key' && held() === Da.did && !box2.dropped.from, `she merges the rotation and reads his message (${contents(box2)}; dropped ${JSON.stringify(box2.dropped)})`);
    t += 60;
    await dario.inbox();
    ok(entry().known === Da.did, 'her fresh bundle names his new DID');
    // Behind it: dario's state says she holds his current DID when she does not (as the earlier
    // version wrote it). His envelope fails `from` at her; an hour after her last bundle she sends
    // one at once, naming the DID she holds, and he announces again.
    t += 2 * 3600;
    const d2 = Da.did;
    rotateAgent(Da);
    editState(Da, (x) => { const p = x.peers[Ce.original]; p.announced = Da.did; p.known = Da.did; });
    const pk0 = seen('cleo', (e) => e.type === 'sent' && e.control === 'prekeys').length;
    ok((await dario.send('cleo', 'unheard')).status === 'sent' && notices() === 2, 'he rotates, his state wrongly sure she knows: his message goes without a notice');
    const lost = await cleo.inbox();
    ok(lost.messages.length === 0 && lost.dropped.from === 1 && held() === d2 && seen('cleo', (e) => e.type === 'sent' && e.control === 'prekeys').length === pk0 + 1 && stateOf(Ce).peers[Da.original].known_due === false,
      `she cannot open it (from) and sends him a bundle naming the DID she holds (dropped ${JSON.stringify(lost.dropped)})`);
    t += 60;
    await dario.inbox();
    ok(notices() === 3 && entry().known === d2, 'he reads it: his notice goes again');
    t += 60;
    const healed = await cleo.inbox();
    ok(held() === Da.did && healed.events.some((e) => e.type === 'rotated' && e.current_did === Da.did), 'she merges his rotation');
    t += 60;
    ok((await dario.send('cleo', 'heard')).status === 'sent' && contents(await cleo.inbox()) === 'heard', 'and reads his next message');
    // Within the hour of her last bundle the bundle is owed, not sent, and goes at her first round
    // once the hour has passed, with nothing more from him.
    t += 60;
    rotateAgent(Da);
    editState(Da, (x) => { const p = x.peers[Ce.original]; p.announced = Da.did; p.known = Da.did; });
    const pk1 = seen('cleo', (e) => e.type === 'sent' && e.control === 'prekeys').length;
    await dario.send('cleo', 'unheard again');
    const owed = await cleo.inbox();
    ok(owed.dropped.from === 1 && stateOf(Ce).peers[Da.original].known_due === true && seen('cleo', (e) => e.type === 'sent' && e.control === 'prekeys').length === pk1,
      `minutes after her last bundle: a bundle owed, none sent yet (dropped ${JSON.stringify(owed.dropped)})`);
    t += 3600;
    await cleo.sync();
    ok(stateOf(Ce).peers[Da.original].known_due === false && seen('cleo', (e) => e.type === 'sent' && e.control === 'prekeys').length === pk1 + 1, 'an hour on, at her next round: she sends it');
    t += 60;
    await dario.inbox();
    t += 60;
    await cleo.inbox();
    t += 60;
    ok(held() === Da.did && (await dario.send('cleo', 'heard again')).status === 'sent' && contents(await cleo.inbox()) === 'heard again', 'he announces again, she merges it and reads his next message');
    await relay10.close();
  }

  // ================================================================ the relay's claim brake
  {
    // The relay brakes new claims (relay/allowance.mjs RATE.claim). The carrier asked contact by
    // contact, so with 90 days (14 or 15 weeks each) the first contacts took the brake's tokens and
    // the later ones missed this week's mailbox; it sent every SUBSCRIBE of 128 however the first
    // was refused, each refused topic a strike toward the 500 a minute that close the connection;
    // and it never asked a refused topic again while the connection lasted. hugo pairs with ten
    // contacts on one relay; then, with 90 days, he meets a relay that holds none of his claims (a
    // fresh file) and lets an identity claim 20 at once, 1 a second. Its own relays and clock.
    let t = now;
    const relay11 = await startRelay({ ...cfg, db: join(dir, 'brake1.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const ep11 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay11.ports.tcp}`, http: `http://127.0.0.1:${relay11.ports.http}` } };
    const Hu = agent('hugo'), hugo = make(Hu, { endpoints: ep11, clock: () => t });
    const Ps = Array.from({ length: 10 }, (_, i) => agent(`hugo's contact ${i}`));
    for (const P of Ps) await make(P, { endpoints: ep11, clock: () => t }).accept((await hugo.invite({ name: P.label })).code, { name: 'hugo', wait: 0.3 });
    await hugo.inbox();
    await relay11.close();
    ok(hugo.contacts().contacts.length === 10, 'hugo pairs with ten contacts');
    let subscribes = 0;
    const braked = (ctx) => {
      const p = relayPolicy(ctx, { pow: { bits: 2, loadBits: 4, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } }, freeQueue: 64 * 1024 * 1024, tiers: { free: { ...TEST_FREE, mailboxes: 1000 }, pro: TIERS.pro }, rate: { claim: { perSecond: 1, burst: 20 } } });
      const rate = p.rate;
      p.rate = (x) => { if (x.kind === 'subscribe') subscribes++; return rate(x); };
      return p;
    };
    const relay12 = await startRelay({ ...cfg, db: join(dir, 'brake2.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {}, policy: braked });
    const ep12 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay12.ports.tcp}`, http: `http://127.0.0.1:${relay12.ports.http}` } };
    // A relay that never saw him: he logs in with a proof (this one's state says he gave one).
    editState(Hu, (x) => { x.relays[HOST].proven = false; });
    const hugo90 = make(Hu, { endpoints: ep12, clock: () => t, retentionDays: 90 });
    const held = () => new Set(relay12.db.raw.prepare('SELECT topic FROM claims WHERE account = ?').all(accountOf(Hu.original)).map((r) => r.topic));
    const mailboxes = (week) => Object.values(storeOf(Hu).contacts).map((c) => topic(Buffer.from(c.pair_key, 'hex'), c.did, Hu.original, week));
    const connects = () => seen('hugo', (e) => e.type === 'connected').length;
    const W = isoWeek(t), ahead = isoWeek(t + 7 * DAY), behind = isoWeek(t - 7 * DAY);
    await hugo90.start();
    ok(await until(() => held().size === 20 && subscribes >= 128), `started, hugo asks for his topics: 20 claimed (${held().size}), ${subscribes} asked`);
    await sleep(500);
    // Beside the 128 mailboxes, one presence topic per contact (carrier.mjs "Presence"): a subscribe, never a claim.
    ok(subscribes === 128 + Ps.length && connects() === 1, `one SUBSCRIBE of 128 mailboxes and no more, and the ten presence topics: the claims stop at the brake, the rest wait (${subscribes} asked, ${connects()} connection)`);
    const h1 = held();
    ok([...mailboxes(W), ...mailboxes(ahead)].every((x) => h1.has(x)), 'the 20 claimed: this week\'s mailbox and next week\'s of each of the ten contacts');
    t += 600;
    await hugo90.sync();
    ok(subscribes === 128 + Ps.length && held().size === 20, `a round 10 minutes later asks for nothing refused (${subscribes} asked)`);
    t += 3000;
    await hugo90.sync();
    const h2 = held();
    ok(h2.size === 40 && mailboxes(behind).every((x) => h2.has(x)) && connects() === 1, `an hour after the refusals: asked again, 20 more claimed, last week's of each contact first (${h2.size}, ${connects()} connection)`);
    await hugo90.stop();
    await relay12.close();
  }

  // ================================================================ the 0.1.3 live re-test
  {
    // Its own relay and clock. connect.html's order: ines invites, jon accepts while she is offline
    // (waiting), ines runs inbox (paired), then send. Jon's mailbox for the pairing needs K, which
    // only her reply carries: until jon's agent reads it, nobody holds that mailbox (no_reader).
    let t = now;
    const relayL = await startRelay({ ...cfg, db: join(dir, 'live.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {} });
    const epL = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relayL.ports.tcp}`, http: `http://127.0.0.1:${relayL.ports.http}` } };
    const In = agent('isla'), Jo = agent('jude'), ines = make(In, { endpoints: epL, clock: () => t }), jon = make(Jo, { endpoints: epL, clock: () => t });
    const code1 = (await ines.invite({ name: 'jon' })).code, prefix = In.original.slice('did:sigelo:'.length, 'did:sigelo:'.length + 8);
    ok((await jon.accept(code1, { wait: 0.3 })).status === 'waiting' && jon.contacts().answers[0]?.name === prefix,
      `L1: accept without --name names the inviter by its DID's first digits (${jon.contacts().answers[0]?.name})`);
    ok((await ines.inbox()).events.some((e) => e.type === 'paired' && e.name === 'jon'), 'M1: ines\'s inbox pairs');
    const hello = await ines.send('jon', say('hello jon'));
    ok(hello.status === 'queued' && /jon's agent does not hold its mailbox for this pairing yet/.test(hello.detail) && stateOf(In).peers[Jo.original].outbox.length === 1,
      `M1: her first send is queued, kept in her outbox, and says why: jon's agent, not hers (${hello.status}: ${hello.detail})`);
    // sendStatus: what became of it, from the state; the reason it waits, as known (no_reader), and with held another process's.
    const hs = ines.sendStatus(hello.id);
    ok(hs.status === 'queued' && hs.sent_at === null && hs.name === 'jon' && /^jon's agent does not hold its mailbox for this pairing yet/.test(hs.why) && Number.isSafeInteger(hs.last_round),
      `sendStatus of a queued message: queued, and why (jon's mailbox not held) (${JSON.stringify(hs)})`);
    const was = stateOf(In).peers[Jo.original].waiting;
    editState(In, (x) => { x.peers[Jo.original].waiting = 'no prekey bundle of the contact'; });
    ok(/^waiting for jon's fresh prekeys/.test(ines.sendStatus(hello.id).why) && /^the process holding the relay session has not sent it yet/.test(ines.sendStatus(hello.id, { held: true }).why) === false,
      'sendStatus: a message waiting for the contact\'s prekeys says so, beside a session holder too');
    editState(In, (x) => { x.peers[Jo.original].waiting = null; });
    ok(/^the process holding the relay session has not sent it yet \(its last round at the relay: /.test(ines.sendStatus(hello.id, { held: true }).why) && /^no connection to the relay since /.test(ines.sendStatus(hello.id).why),
      'sendStatus: no reason known: the session holder has not sent it yet (held), else no connection since the last round');
    editState(In, (x) => { x.peers[Jo.original].waiting = was; });
    const hi = await jon.send(prefix, say('hi ines'));
    ok(hi.status === 'sent' && jon.contacts().contacts.map((c) => c.name).join() === prefix, `M1: jon's first send after accept reads her reply first, pairs and goes (${hi.status})`);
    const ib = await ines.inbox();
    ok(ib.messages.map((m) => m.content).join() === 'hi ines' && stateOf(In).peers[Jo.original].outbox.length === 0, 'M1: ines\'s next inbox reads him and sends her kept message');
    const hs2 = ines.sendStatus(hello.id), all = ines.sendStatus();
    ok(hs2.status === 'sent' && hs2.sent_at === t && hs2.why === undefined && all.messages[0]?.id === hello.id && !all.messages.some((x) => x.status === 'queued'),
      `sendStatus once it went: sent, with the time; none named: the newest first (${JSON.stringify(hs2)})`);
    await refuses(() => ines.sendStatus('ab'.repeat(8)), 'msg_unknown', 'sendStatus of an id never sent here');
    ok((await jon.inbox()).messages.map((m) => m.content).join() === 'hello jon', 'M1: jon reads it');
    await refuses(() => make(agent('noor'), { endpoints: epL, clock: () => t }).send('nobody', 'x'), 'not_contact', 'a name nobody answered stays not_contact');

    // L1: on a re-pair, the name accept is given wins over the name kept.
    const code2 = (await ines.invite({ name: 'jonny' })).code;
    ok((await jon.accept(code2, { name: 'ines', wait: 0.3 })).status === 'waiting', 'L1: jon answers a new code of ines\'s, naming her');
    await refuses(() => jon.send('ines', 'too soon'), 'not_paired', 'M1: a send to the name of an answer the inviter has not read yet says so, by name');
    await ines.inbox();
    const jp = await jon.send('ines', say('re-paired'));
    ok(jp.status === 'sent' && jon.contacts().contacts.map((c) => c.name).join() === 'ines', `L1: once paired again, she is "ines" on his side (${jon.contacts().contacts.map((c) => c.name).join()})`);
    ok((await ines.inbox()).messages.some((m) => m.content === 're-paired') && ines.contacts().contacts.map((c) => c.name).join() === 'jon', 'L1: on hers he keeps his name: invite --name names new contacts only');

    // L4: a code answered before is refused at once, not after the whole wait.
    const Ka = agent('kai'), kai = make(Ka, { endpoints: epL, clock: () => t }), t0 = Date.now();
    await refuses(() => kai.accept(code1, { wait: 10 }), 'mailbox_taken', 'L4: a replayed code');
    ok(Date.now() - t0 < 6000, `L4: refused in ${Date.now() - t0} ms, not after the 10 s wait`);

    // H1: a thief copies phone's identity and files, writes to vps (an MCP agent), rotates, writes
    // twice more; the relay holds the last back. Then phone recovers from its genesis.
    const mcp = await import(pathToFileURL(join(HERE, '..', 'integrations', 'mcp', 'contact.mjs')).href);
    const id = await import(pathToFileURL(join(HERE, '..', 'agent', 'sigelo-agent.ts')).href);
    const tools = await mcp.load({ installed: false, id, env: { SIGELO_RELAY: HOST, SIGELO_RELAY_ENDPOINTS: JSON.stringify(epL) }, clock: () => t });
    const vFile = join(dir, 'vps.local.json');
    id.init(vFile, keygen({ seed: seed('vps recovery'), recovery: 'sha256:' + '0'.repeat(64) }).key);
    const vDid = id.chainOf(id.load(vFile))[0], h = tools.handlers, vInbox = async () => JSON.parse((await h.sigelo_inbox({}, vFile)).text);
    secrets.add(vDid);
    const Ph = agent('phone'), phone = make(Ph, { endpoints: epL, clock: () => t });
    await h.sigelo_accept({ code: (await phone.invite({ name: 'vps' })).code, name: 'phone', wait: 1 }, vFile);
    await phone.inbox(); await vInbox(); await phone.inbox();
    ok((await phone.send('vps', say('from the phone'))).status === 'sent' && (await vInbox()).messages.some((m) => m.content === 'from the phone'), 'H1: phone and vps (MCP) pair and talk');
    const T = { ...Ph, label: 'phone thief', bundle: structuredClone(Ph.bundle) };
    for (const k of ['store', 'state']) copyFileSync(pathsFor(join(dir, 'phone.local.json'))[k], pathsFor(join(dir, 'phone thief.local.json'))[k]);
    const thief = make(T, { endpoints: epL, clock: () => t });
    ok((await thief.send('vps', say('THIEF before recovery'))).status === 'sent', 'H1: the thief writes under the copied key');
    rotateAgent(T);
    secrets.add(T.did);
    ok((await thief.send('vps', say('THIEF after rotating'))).status === 'sent', 'H1: rotates, and writes again under its own key');
    ok((await thief.send('vps', say('THIEF late'))).status === 'sent', 'H1: and once more');
    const late = relayL.db.raw.prepare('SELECT id, topic, payload FROM messages WHERE account = ? ORDER BY seq DESC LIMIT 1').get(accountOf(vDid));
    relayL.db.raw.prepare('DELETE FROM messages WHERE id = ?').run(late.id);
    const R = keygen({ seed: seed('phone recovered'), recovery: Ph.bundle.genesis.recovery, created: CREATED, nonce: seed('phone recovered nonce').slice(0, 16) });
    Ph.bundle.rotations = [rotate({ genesis: Ph.bundle.genesis, next_genesis: R.genesis, iat: t - 60, reason: 'recovery', secret: seed('phone recovery'), next_secret: R.secret })];
    Ph.secret = R.secret; Ph.did = R.did;
    secrets.add(R.did);
    await phone.inbox();   // the recovered chain logs in; its notice goes to vps
    const vb = await vInbox();
    ok(!vb.messages.some((m) => /THIEF/.test(m.content)), `H1: vps, in one sigelo_inbox after the recovery, delivers none of the thief's messages (${vb.messages.map((m) => m.content).join() || 'none'})`);
    const refusedNow = vb.events.filter((e) => e.type === 'refused' && e.code === 're_pair' && e.from === Ph.original).map((e) => e.current_did);
    ok(refusedNow.length === 2 && refusedNow.includes(Ph.original) && refusedNow.includes(T.did),
      `H1: both are reported refused, re_pair, with the key each was signed by: the recovered-from key and the thief's (${refusedNow.join()})`);
    const rot = vb.events.find((e) => e.type === 'rotated' && e.re_pair === 'contact_recovery');
    ok(rot?.current_did === R.did && rot.overruled.includes(Ph.original) && rot.overruled.includes(T.did) && !rot.overruled.includes(R.did),
      'H1: the recovery\'s rotated event names the DIDs it overruled');
    const mal = await rawClient(agent('mallory'), epL);
    await publish(mal, late.topic, late.payload);
    mal.end(true);
    const vb2 = await vInbox();
    ok(vb2.messages.length === 0 && vb2.events.some((e) => e.type === 'refused' && e.code === 're_pair' && e.from === Ph.original && e.current_did === undefined) && !vb2.dropped.from,
      `H1: the one the relay held back, delivered after the recovery: refused re_pair too, not dropped as "from" (${JSON.stringify(vb2.events.map((e) => e.type + ':' + (e.code ?? '')))})`);

    // The retention: relay.json's at the agent's own relay, unless told; 14 when it says nothing.
    ok(retentionOf({ limits: { free: { retention_days: 14 } } }) === 14 && retentionOf({ limits: { free: { retention_days: 91 } } }) === null && retentionOf({ limits: { free: { retention_days: '14' } } }) === null && retentionOf(null) === null,
      'retentionOf: whole days, 1 to 90, else nothing');
    const info = createServer(async (req, res) => {
      if (req.url === '/relay.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ limits: { free: { retention_days: 21 } } })); return; }
      const r = await fetch(`${epL[HOST].http}${req.url}`);
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(Buffer.from(await r.arrayBuffer()));
    });
    await new Promise((r) => info.listen(0, '127.0.0.1', r));
    const epI = { [HOST]: { mqtt: epL[HOST].mqtt, http: `http://127.0.0.1:${info.address().port}` } };
    const asked = make(agent('luz'), { endpoints: epI, clock: () => t, retentionDays: undefined });
    ok(asked.retentionDays === 14, `the default before any login: 14 days (${asked.retentionDays})`);
    await asked.inbox();
    ok(asked.retentionDays === 21, `after its first login: relay.json's 21 (${asked.retentionDays})`);
    const told = make(agent('mia'), { endpoints: epI, clock: () => t, retentionDays: 7 });
    await told.inbox();
    const none = make(agent('ned'), { endpoints: epL, clock: () => t, retentionDays: undefined });
    await none.inbox();
    ok(told.retentionDays === 7 && none.retentionDays === 14, `told 7 (SIGELO_RELAY_RETENTION_DAYS): 7 (${told.retentionDays}); a relay with no relay.json: 14 (${none.retentionDays})`);
    info.closeAllConnections();
    await new Promise((r) => info.close(r));
    await relayL.close();
  }

  // ================================================================ forget
  const claimsBefore = q('SELECT count(*) AS n FROM claims WHERE account = ? AND topic LIKE ?', accountOf(B.original), 'm/%')[0].n;
  const f = await bob.forget(A.original);
  ok(f.revoked === true && f.released === true && f.did === A.original, 'bob forgets alice: revoked, and his mailboxes for her given up');
  ok(q('SELECT count(*) AS n FROM claims WHERE account = ? AND topic LIKE ?', accountOf(B.original), 'm/%')[0].n < claimsBefore, 'the relay holds fewer of bob\'s mailboxes');
  const af = await alice.send('bob', say('after forget'));
  ok(af.status === 'queued' && /bob's agent does not hold its mailbox/.test(af.detail) && alice.contacts().contacts.find((c) => c.did === B.original).queued === 1,
    `alice writes on: nobody holds that mailbox now, so it stays queued with her, and contacts says so (${af.status})`);
  await sleep(500);
  ok(!texts('bob').includes('after forget') && q('SELECT count(*) AS n FROM messages WHERE account = ?', accountOf(B.original))[0].n === 0, 'nobody reads it, and nothing is queued for bob');
  await refuses(() => bob.send('alice', 'x'), 'not_contact', 'bob cannot write to a forgotten contact by name');
  await refuses(() => bob.send(A.original, 'x'), 'revoked', 'nor by DID');

  // ================================================================ the sealed copy: a refresh writes first, then takes the older copy
  {
    // Its own relay, clock and vendor: the operator's licence lapses between its seat's login and a refresh.
    let t = now;
    const V = agent('vault vendor'), O = agent('vault op'), VJ = agent('vault reader');
    const relay5 = await startRelay({ ...cfg, db: join(dir, 'vault.db'), tcpPort: 0, httpPort: 0, clock: () => t, log: () => {},
      policy: (ctx) => relayPolicy(ctx, { vendor: V.original, pow: { bits: 2, loadBits: 4, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } }, freeQueue: 64 * 1024 * 1024, tiers: { free: TEST_FREE, pro: TIERS.pro } }) });
    const ep5 = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay5.ports.tcp}`, http: `http://127.0.0.1:${relay5.ports.http}` } };
    try {
      const lic = { attestation: attest({ secret: V.secret, iss: V.did, sub: O.original, iat: t - 60, exp: t + 2 * DAY, ctx: 'sigelo-relay', admission: 'payment',
        claims: { tier: 'pro', storage_mb: 1024, msgs_day: 50000, retention_days: 90, groups: 3 } }), issuer: V.bundle.genesis, rotations: [] };
      const up = await (await fetch(`${ep5[HOST].http}/licence`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lic) })).json();
      VJ.bundle.attestations.push(attest({ secret: O.secret, iss: O.did, sub: VJ.original, iat: t - 60, exp: t + 30 * DAY, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: O.did, claims: { relay: HOST } }));
      VJ.bundle.issuers.push(O.bundle.genesis);
      const seat = make(O, { endpoints: ep5, clock: () => t }), reader = make(VJ, { endpoints: ep5, clock: () => t });
      await seat.start();   // started: the link its first write opens stays up (one login, told Pro)
      const K = new Uint8Array(32).fill(9), T5 = `m/${'5a'.repeat(16)}`, list = { v: 'sigelo-device-list/1', operator: O.original, seq: 1, iat: t, devices: [], sig: 'x' };
      const copy = (seq) => sealVault(vaultBody({ operator: O.original, j: 1, seq, iat: t, devices: list }), K);
      const there = () => relay5.db.raw.prepare('SELECT payload FROM messages WHERE topic = ?').all(T5).map((m) => readVaultHeader(Uint8Array.from(m.payload)).seq).join();
      const o = { seat, reader, relay: HOST, topic: T5, quietMs: 300, waitMs: 3000 };
      const r1 = await refreshVault({ ...o, parts: copy(1) });
      ok(up.ok === true && seat.groupTier?.tier === 'pro' && vaultPro(seat) === true, `the seat logs in on a Pro licence: told pro (${JSON.stringify(seat.groupTier)})`);
      ok(r1.dropped === 0 && there() === '1', `the first refresh: nobody held the topic (no_reader), V_j claims it, copy 1 is written (${there()})`);
      const r2 = await refreshVault({ ...o, parts: copy(2) });
      ok(r2.dropped === 1 && there() === '2', `the next: copy 2 written first, then V_j takes copy 1 and leaves copy 2 (${JSON.stringify(r2)}, ${there()})`);
      // The licence lapses; the seat's session (logged in as Pro) goes on.
      t += 2 * DAY + 1;
      const logins = seen('vault op', (e) => e.type === 'connected').length, vjIn = seen('vault reader', (e) => e.type === 'connected').length;
      let check = null;
      try { await refreshVault({ ...o, parts: copy(3) }); } catch (e) { check = e.check; }
      ok(check === 'vault_pro' && there() === '2' && seen('vault op', (e) => e.type === 'connected').length === logins && seen('vault reader', (e) => e.type === 'connected').length === vjIn,
        `lapsed since the seat's login (no login since): copy 3 refused vault_pro, V_j never logged in, copy 2 untouched (${check}, ${there()})`);
      ok(seat.groupTier?.tier === 'free' && vaultPro(seat) === false && pausedUntil({ at: t }) === t + 90 * DAY,
        `the refusal carries the tier: the seat reads free at once (the switch paused), not at its next login (${JSON.stringify(seat.groupTier)})`);
      const back = newestVault(await readVault(reader, { relay: HOST, topic: T5, quietMs: 300, waitMs: 3000 }));
      ok(back?.seq === 2 && there() === '', 'a restore after the lapse reads copy 2 whole');
      await seat.stop();
    } finally { await relay5.close(); }
  }

  // ================================================================ no SUBACK: cut, dialled again with the backoff, up again on its own
  {
    // The operator's report: "Not connected — Timeout: no SUBACK from the relay." stayed on the Chats screen while the relay
    // was up; only closing the app helped. A proxy before the relay drops every SUBSCRIBE while mute (the relay takes the
    // CONNECT, never answers the subscribe), counts the CONNECTs, and cuts every socket on kill(). The SUBSCRIBE of a dial
    // (the notice topic), of a wake probe and of a round each go unanswered; the session is cut and dialled again at the
    // backoff's pace, and is up again by itself once the relay answers. wake({ now }) dials at once past a backoff's wait,
    // and never a second time while a dial is in flight. ackMs: the wait for an acknowledgement (ACK_MS, 15 s), short here.
    const { makePage } = await import('./page.mjs');
    const gate = { mute: false, connects: 0, subs: 0 };
    const socks = new Set();
    const gp = createNetServer((down) => {
      const up = netConnect(relay.ports.tcp, '127.0.0.1');
      for (const x of [down, up]) { socks.add(x); x.on('error', () => {}); x.on('close', () => socks.delete(x)); }
      up.on('data', (d) => { if (!down.destroyed) down.write(d); });
      down.on('data', packets((pkt) => {
        const type = pkt[0] >> 4;
        if (type === 1) gate.connects++;
        if (type === 8) { gate.subs++; if (gate.mute) return; }
        up.write(pkt);
      }));
      up.on('close', () => down.destroy()); down.on('close', () => up.destroy());
    });
    await new Promise((r) => gp.listen(0, '127.0.0.1', r));
    const kill = () => { for (const x of socks) x.destroy(); };
    const via = { [HOST]: { mqtt: `mqtt://127.0.0.1:${gp.address().port}`, http: endpoints[HOST].http } };
    const R = agent('rita'), rita = make(R, { endpoints: via, transport: 'mqtts', backoff: [200, 1000], ackMs: 600 });
    const ups = () => seen('rita', (e) => e.type === 'connected').length;
    const noSuback = () => seen('rita', (e) => e.type === 'error' && e.check === 'timeout' && /no SUBACK from the relay/.test(e.detail)).length;
    try {
      await rita.invite({ name: 'someone' });   // a code of hers: her own relay in use, so a started carrier stays there
      await rita.start();
      ok(await until(() => ups() === 1), 'rita, started behind the proxy: connected');
      // A dial whose SUBSCRIBE (the notice topic) goes unanswered: cut, dialled again at the backoff's pace, not left half up.
      gate.mute = true;
      const c0 = gate.connects;
      kill();
      ok(await until(() => noSuback() >= 1, 8000), `a dial with no SUBACK: the error says so (${noSuback()})`);
      ok(await until(() => gate.connects >= c0 + 3, 8000), `and the carrier dials again at the backoff's pace (${gate.connects - c0} CONNECTs while the relay is mute)`);
      gate.mute = false;
      ok(await until(() => ups() === 2, 8000), `the relay answers again: up again on its own, no restart (${ups()} connected)`);
      // A wake probe unanswered (WAKE_PROBE_MS): cut, dialled at once; that dial's SUBSCRIBE unanswered too; up once answered.
      gate.mute = true;
      const e0 = noSuback();
      rita.wake({ now: true, probe: true });
      ok(await until(() => seen('rita', (e) => e.type === 'disconnected').length >= 2 && noSuback() > e0, 12000), 'a wake probe with no SUBACK: the session cut, the dial after it unanswered too');
      gate.mute = false;
      ok(await until(() => ups() === 3, 8000), `then up again on its own (${ups()} connected)`);
      // A round's SUBSCRIBE unanswered on a session that is up (a code made now claims its topic): cut and dialled again.
      gate.mute = true;
      const d0 = seen('rita', (e) => e.type === 'disconnected').length;
      await rita.invite({ name: 'someone else' }).catch(() => {});
      ok(await until(() => seen('rita', (e) => e.type === 'disconnected').length > d0, 8000), 'a round whose SUBSCRIBE goes unanswered cuts the session');
      gate.mute = false;
      ok(await until(() => ups() === 4, 8000), `and the next dial brings it up again (${ups()} connected)`);
    } finally { await rita.stop(); }

    // The page: the card's error stays until the link is up, then clears; POST /api/sync (Retry) dials at once past a long
    // backoff's wait; a wake during that dial adds no second dial.
    const P = agent('pia');
    let hist = '', pdata = null;
    const page = makePage({ makeCarrier: (onEvent) => make(P, { endpoints: via, transport: 'mqtts', backoff: [30000, 60000], ackMs: 600, onEvent: (e) => { events.pia.push(e); onEvent(e); } }),
      link: {}, linksFile: join(dir, 'pia.links.json'), codeKind: () => 'invite', unlogged: /^$/,
      store: { readHistory: () => hist, append: (l) => { hist += l; }, clearHistory: () => { hist = ''; }, readData: () => pdata, writeData: (t) => { pdata = t; } },
      hooks: { me: () => ({ did: P.did, original: P.did, chain: [P.did] }), defer: (f) => { setImmediate(f); }, every: () => null } });
    const pia = page.carrier, logins = () => seen('pia', (e) => e.type === 'connected').length;
    try {
      await pia.invite({ name: 'someone' });
      const p0 = logins(), pups = () => logins() - p0;   // the invite's own session counted apart
      await pia.start();
      ok(await until(() => pups() === 1 && page.live.online.has(HOST)), 'pia\'s page, started behind the proxy: online');
      gate.mute = true;
      const q0 = seen('pia', (e) => e.type === 'disconnected').length;
      kill();
      await until(() => seen('pia', (e) => e.type === 'disconnected').length > q0);
      pia.wake({ now: true });   // the alarm: a dial at once, its SUBSCRIBE unanswered
      ok(await until(() => seen('pia', (e) => e.type === 'error' && e.check === 'timeout').length >= 1, 8000) && !page.live.online.has(HOST) && /no SUBACK from the relay/.test(page.live.error ?? ''),
        `the card: not online, the error says no SUBACK (${page.live.error})`);
      gate.mute = false;
      await sleep(1500);
      ok(pups() === 1 && /no SUBACK/.test(page.live.error ?? ''), `the next try waits for the backoff (30 to 60 s); the error stays on the card meanwhile (${page.live.error})`);
      const c1 = gate.connects;
      const [st] = await page.dispatch('POST', new URL('http://127.0.0.1/api/sync'), {});
      pia.wake({ now: true });   // the Android alarm or a network change during that dial: no second dial
      ok(st === 200 && await until(() => pups() === 2 && page.live.online.has(HOST), 8000) && page.live.error === null,
        `POST /api/sync (Retry): dialled at once past the backoff, up again, the error cleared (${st}, ${page.live.error})`);
      ok(gate.connects === c1 + 1, `one dial for Retry and the wake during it (${gate.connects - c1} CONNECTs)`);
    } finally { await pia.stop(); kill(); gp.close(); }
  }

  // ================================================================ back in front on a dead socket: probed at once, dialled with no wait
  {
    // The operator's report (0.1.26): the app brought back from the background said "Not connected · Timeout: no PUBACK from
    // the relay." and took 30 s or more to reconnect. The socket had died while the page was frozen; the client still held it
    // up, the first publish (a read receipt) waited ACK_MS (15 s) for its PUBACK, then the dial. A proxy before the relay
    // freezes a socket: neither way passes a byte, nothing closes (a NAT that forgot it, a page frozen past the relay's
    // keepalive). New sockets pass. resume(): a PINGREQ, no byte back in RESUME_PROBE_MS (3 s): cut, dialled at once, the
    // backoff (30 to 60 s here) not waited; a publish within RESUME_WINDOW_MS of a resume with no PUBACK: cut at RESUME_ACK_MS
    // (5 s), not ACK_MS. While visible, a session silent for liveness[0] is pinged and cut when nothing comes back.
    const { makePage } = await import('./page.mjs');
    const { RESUME_PROBE_MS, RESUME_ACK_MS, LIVENESS } = await import('./carrier.mjs');
    ok(RESUME_PROBE_MS === 3000 && RESUME_ACK_MS === 5000 && LIVENESS.reduce((a, b) => a + b, 0) <= 70000,
      `the bounds: a resume probe 3 s, a publish after a resume 5 s, a dead socket found while visible within 70 s (${RESUME_PROBE_MS}, ${RESUME_ACK_MS}, ${LIVENESS})`);
    const conns = new Set(), gate = { connects: 0, mutePub: false, pubs: 0 };
    const fp = createNetServer((down) => {
      const c = { frozen: false, down };
      const up = netConnect(relay.ports.tcp, '127.0.0.1');
      conns.add(c);
      for (const x of [down, up]) { x.on('error', () => {}); x.on('close', () => conns.delete(c)); }
      up.on('data', (d) => { if (!c.frozen && !down.destroyed) down.write(d); });
      down.on('data', packets((pkt) => {
        if (c.frozen) return;
        const type = pkt[0] >> 4;
        if (type === 1) gate.connects++;
        if (type === 3 && gate.mutePub) { gate.pubs++; return; }
        up.write(pkt);
      }));
      up.on('close', () => down.destroy()); down.on('close', () => up.destroy());
    });
    await new Promise((r) => fp.listen(0, '127.0.0.1', r));
    const freeze = () => { for (const c of conns) c.frozen = true; };
    const via = { [HOST]: { mqtt: `mqtt://127.0.0.1:${fp.address().port}`, http: endpoints[HOST].http } };

    // A page (page.mjs) over a carrier with a long backoff: Back in front (POST /api/sync {resume}) on a frozen socket.
    const P = agent('rhea');
    let hist = '', pdata = null;
    const page = makePage({ makeCarrier: (onEvent) => make(P, { endpoints: via, transport: 'mqtts', backoff: [30000, 60000], visible: () => false, onEvent: (e) => { events.rhea.push(e); onEvent(e); } }),
      link: {}, linksFile: join(dir, 'rhea.links.json'), codeKind: () => 'invite', unlogged: /^$/,
      store: { readHistory: () => hist, append: (l) => { hist += l; }, clearHistory: () => { hist = ''; }, readData: () => pdata, writeData: (t) => { pdata = t; } },
      hooks: { me: () => ({ did: P.did, original: P.did, chain: [P.did] }), defer: (f) => { setImmediate(f); }, every: () => null } });
    const rhea = page.carrier, ups = () => seen('rhea', (e) => e.type === 'connected').length;
    const recon = (on) => seen('rhea', (e) => e.type === 'reconnecting' && e.on === on).length;
    try {
      await rhea.invite({ name: 'someone' });   // her own relay in use: a started carrier stays there
      const u0 = ups();
      await rhea.start();
      ok(await until(() => ups() === u0 + 1 && page.live.online.has(HOST)), 'rhea\'s page, started behind the proxy: online');
      // Away long enough for the socket to die (frozen here); back in front: probed, cut at 3 s, dialled at once.
      await sleep(RESUME_PROBE_MS + 100);   // nothing heard for longer than the probe's wait: the resume probes
      freeze();
      const t0 = Date.now(), c0 = gate.connects;
      const [st, body] = await page.dispatch('POST', new URL('http://127.0.0.1/api/sync'), { resume: true });
      ok(st === 200 && body.resumed === true, `POST /api/sync {resume: true} → {resumed: true} (${st}, ${JSON.stringify(body)})`);
      // The state is read in the same poll that first sees the reconnecting line: a moment later the new socket may be up.
      let snapMid = false;
      ok(await until(() => recon(true) === 1 && (snapMid = page.live.reconnecting.has(HOST) && !page.live.online.has(HOST), true), 5000), 'no PINGRESP: the page is told reconnecting');
      const tCut = Date.now() - t0;
      ok(await until(() => ups() === u0 + 2 && page.live.online.has(HOST), 60000), `and up again on a new socket (${ups() - u0} connected)`);
      const tUp = Date.now() - t0;
      // Upper bounds carry slack for a slow machine (a CI runner took 3.5 s to be up again, another over 20 s); the lower bound is the design's.
      // The dial's own time varies with the machine (17 s seen on a CI runner): the cut's timing is bounded, the return is waited for above.
      ok(tCut >= RESUME_PROBE_MS - 200 && tCut < RESUME_PROBE_MS + 4000,
        `a frozen socket at resume: cut after the 3 s probe (${tCut} ms), up again without the backoff (${tUp} ms; 30 to 60 s not waited)`);
      ok(gate.connects - c0 >= 1 && gate.connects - c0 <= 2, `one dial, two at most on a slow machine (${gate.connects - c0} CONNECTs)`);
      // snapMid is what one poll saw when the reconnecting line first showed; on a slow machine the new socket may be up by
      // then: the line told (recon(true) === 1, checked above) is the evidence of the state between, snapMid its best case.
      void snapMid;
      ok(recon(false) === 1 && !page.live.reconnecting.has(HOST) && page.live.error === null
        && !seen('rhea', (e) => e.type === 'error' && e.check === 'timeout').length,
        `the page told reconnecting; once up: neither reconnecting nor an error (no "Timeout: no PUBACK") (${snapMid}, ${page.live.error})`);
      // A live socket at resume: the PINGRESP answers, nothing is cut.
      await sleep(RESUME_PROBE_MS + 100);
      const d1 = seen('rhea', (e) => e.type === 'disconnected').length;
      rhea.resume();
      await sleep(RESUME_PROBE_MS + 500);
      ok(seen('rhea', (e) => e.type === 'disconnected').length === d1 && page.live.online.has(HOST), 'a live socket at resume: the ping answered, nothing cut');
      // The network changed (ui.js's signal: POST /api/sync {network}): the session is pinged even when it heard a byte under
      // 3 s ago (a plain resume leaves such a one be), cut at 3 s without an answer, dialled at once. A call's message (its ICE
      // restart) sent meanwhile waits in the outbox for that dial only, and goes with the login.
      const Rf = agent('rafe'), rafe = make(Rf);
      const invR = await rhea.invite({ name: 'rafe' });
      await rafe.accept(invR.code, { name: 'rhea', wait: 0.3 });
      ok(await until(async () => { await rafe.inbox(); return rhea.contacts().contacts.some((c) => c.name === 'rafe'); }, 10000), 'network: rhea\'s page paired with rafe (a contact to call)');
      await sleep(1500);   // the pairing's own messages gone
      rhea.resume(); await sleep(400);   // a byte heard just now (the PINGRESP): a plain resume would not probe it again
      freeze();
      const t3 = Date.now(), u3 = ups(), c3 = gate.connects, ev3 = events.rhea.length;
      // What the carrier did since the signal, for a failure's line: a slow machine may see a dial time out and the pace wait after it.
      const since3 = () => JSON.stringify(events.rhea.slice(ev3).filter((e) => ['error', 'reconnecting', 'connected', 'disconnected', 'ended'].includes(e.type)).map((e) => [e.type, e.check ?? e.code ?? e.on ?? '', (e.detail ?? '').slice(0, 80)]));
      const [st3, b3] = await page.dispatch('POST', new URL('http://127.0.0.1/api/sync'), { network: true });
      ok(st3 === 200 && b3.network === true && b3.throttled === undefined, `POST /api/sync {network: true} → {network: true} (${st3}, ${JSON.stringify(b3)})`);
      // Another signal within NET_SIGNAL_MS (a control looping it): answered throttled, nothing done.
      const { NET_SIGNAL_MS } = await import('./page.mjs');
      const [st4, b4] = await page.dispatch('POST', new URL('http://127.0.0.1/api/sync'), { network: true });
      ok(NET_SIGNAL_MS === 5000 && Date.now() - t3 < NET_SIGNAL_MS && st4 === 200 && b4.network === true && b4.throttled === true,
        `POST /api/sync {network} again within ${NET_SIGNAL_MS} ms → {network: true, throttled: true}, nothing done (${JSON.stringify(b4)}, ${Date.now() - t3} ms)`);
      ok(await until(() => !page.live.online.has(HOST), 5000), 'network: the frozen socket probed and cut');
      const tCut3 = Date.now() - t3;
      const sent3 = await rhea.send('rafe', { v: 'sigelo-call/0', typ: 'restart', id: 'c0ffee00c0ffee01' }, { label: CALL_LABEL, internal: CALL_SEND }).catch((e) => ({ status: e.check ?? e.message }));
      ok(await until(() => ups() === u3 + 1 && page.live.online.has(HOST), 120000), `network: up again on a new socket (${Date.now() - t3} ms; ${since3()})`);
      const tUp3 = Date.now() - t3;
      ok(tCut3 >= RESUME_PROBE_MS - 200 && tCut3 < RESUME_PROBE_MS + 4000 && gate.connects - c3 >= 1 && gate.connects - c3 <= 2,
        `network: cut after the 3 s probe (${tCut3} ms), up again without the backoff (${tUp3} ms), one dial (two at most)`);
      let call3 = null;
      ok(await until(async () => { await rafe.inbox(); call3 = rafe.takeCalls().find((m) => m.content?.id === 'c0ffee00c0ffee01') ?? call3; return call3 !== null; }, 60000) && Date.now() - t3 < 120000,
        `network: a call's message sent while the relay was down (${sent3?.status}) reached the contact right after the dial (${Date.now() - t3} ms after the signal; ${since3()})`);
      // A live socket at the network signal: the ping answered, nothing cut (a call's or a transfer's messages go on as they were).
      await sleep(200);
      await sleep(Math.max(0, t3 + NET_SIGNAL_MS + 50 - Date.now()));
      const d3 = seen('rhea', (e) => e.type === 'disconnected').length;
      const [, b5] = await page.dispatch('POST', new URL('http://127.0.0.1/api/sync'), { network: true });
      await sleep(RESUME_PROBE_MS + 500);
      ok(b5.throttled === undefined && seen('rhea', (e) => e.type === 'disconnected').length === d3 && page.live.online.has(HOST), 'network on a live socket (past the window: acted on): the ping answered, nothing cut');
      // A publish right after a resume whose PUBACK never comes (the ping answered: the PUBLISH lost): cut at 5 s, not 15 s.
      gate.mutePub = true;
      rhea.resume();
      const t1 = Date.now(), r0 = recon(true), u1 = ups();
      const sent = rhea.laneSend(`k/${'ab'.repeat(16)}`, [new Uint8Array([1, 2, 3])]).then(() => 'answered', (e) => e.check ?? e.message);
      ok(await until(() => recon(true) === r0 + 1, 8000), 'a publish after a resume with no PUBACK: reconnecting');
      const tPub = Date.now() - t1;
      gate.mutePub = false;
      ok(tPub >= RESUME_ACK_MS - 300 && tPub < RESUME_ACK_MS + 4000 && gate.pubs >= 1, `cut after RESUME_ACK_MS (${tPub} ms), not ACK_MS (15 s)`);
      ok(await sent === 'timeout' && await until(() => ups() === u1 + 1, 20000),
        `that publish failed, and the session is up again (${Date.now() - t1} ms; the cut at 5 s, not ACK_MS)`);
      // Past the window, a publish waits ACK_MS as before.
    } finally { await rhea.stop(); }

    // While visible: a frozen socket found by the liveness check (short bounds here), none when hidden.
    for (const vis of [true, false]) {
      const A2 = agent(vis ? 'rolf' : 'ruth'), who = A2.label;
      const c = make(A2, { endpoints: via, transport: 'mqtts', backoff: [30000, 60000], visible: () => vis, liveness: [1500, 200, 1000] });
      try {
        await c.invite({ name: 'someone' });
        const v0 = seen(who, (e) => e.type === 'connected').length;
        await c.start();
        ok(await until(() => seen(who, (e) => e.type === 'connected').length === v0 + 1), `${who}: started`);
        freeze();
        const t2 = Date.now(), d2 = seen(who, (e) => e.type === 'disconnected').length;
        // idle + every + wait = 2.7 s by design; a loaded machine's timers slip far (6.7 and 10.5 s seen on a phone under a
        // full export's run): the visible page is given 30 s to find the dead socket, the hidden one must not cut it within
        // 4.5 s (the keepalive alone). The bounds below the backoff (30 s) matter: a cut during the first round after the
        // dial once waited the backoff (#connect held the relay through that round), and read here as a slow machine.
        const cut = await until(() => seen(who, (e) => e.type === 'disconnected').length > d2, vis ? 30000 : 4500);
        if (vis) {
          // The dial after the cut: at once by design; 30 s here, as the cut's bound (the same loaded machine).
          ok(cut && await until(() => seen(who, (e) => e.type === 'connected').length === v0 + 2, 30000),
            `visible: a frozen socket found by the liveness ping (${Date.now() - t2} ms, 2.7 s by design), dialled again`);
        } else ok(!cut, 'hidden: no liveness ping, the keepalive alone (nothing cut within 4.5 s)');
      } finally { await c.stop(); }
    }
    // A relay down: a resume dials at once and resets the backoff at most once a minute (RESUME_RESET_MS); more resumes
    // within it (a network signal looped by a control) keep the backoff's wait, no login each.
    {
      const { RESUME_RESET_MS } = await import('./carrier.mjs');
      let accepts = 0, refuse = false;
      const live = new Set();
      const gp = createNetServer((down) => {
        accepts++;
        down.on('error', () => {});
        if (refuse) { down.destroy(); return; }
        const up = netConnect(relay.ports.tcp, '127.0.0.1');
        up.on('error', () => {});
        live.add(down);
        down.pipe(up); up.pipe(down);
        up.on('close', () => down.destroy()); down.on('close', () => { up.destroy(); live.delete(down); });
      });
      await new Promise((r) => gp.listen(0, '127.0.0.1', r));
      const A3 = agent('rory'), who = A3.label;
      const c = make(A3, { endpoints: { [HOST]: { mqtt: `mqtt://127.0.0.1:${gp.address().port}`, http: endpoints[HOST].http } }, transport: 'mqtts', backoff: [30000, 60000] });
      try {
        await c.invite({ name: 'someone' });   // its own relay in use
        await c.start();
        const up0 = await until(() => seen(who, (e) => e.type === 'connected').length >= 1, 15000);
        refuse = true;
        for (const s of live) s.destroy();
        await until(() => seen(who, (e) => e.type === 'disconnected').length >= 1, 10000);
        await sleep(500);
        const a0 = accepts;
        c.resume();
        const first = await until(() => accepts > a0, 8000);
        await sleep(500);
        const a1 = accepts;
        for (let i = 0; i < 5; i++) { c.resume({ network: true }); c.resume(); }
        await sleep(2000);
        ok(RESUME_RESET_MS === 60000 && up0 && first && accepts === a1, `a relay down: the first resume dials at once; ten more within the minute dial nothing (the backoff kept) (${[up0, a0, a1, accepts]})`);
      } finally { await c.stop().catch(() => {}); gp.close(); }
    }
    for (const c of conns) c.down.destroy();
    fp.close();
  }

  // ================================================================ the keepalive the platform asks (the Android page: 240 s, its hidden timers run once a minute)
  {
    ok(KEEPALIVE_S === 60 && keepaliveOf(undefined) === 60 && keepaliveOf({ env: {} }) === 60 && keepaliveOf({ env: { keepalive: 240 } }) === 240 && keepaliveOf({ env: { keepalive: 10 } }) === 10 && keepaliveOf({ env: { keepalive: 600 } }) === 600
      && keepaliveOf({ env: { keepalive: 9 } }) === 60 && keepaliveOf({ env: { keepalive: 601 } }) === 60 && keepaliveOf({ env: { keepalive: '240' } }) === 60 && keepaliveOf({ env: { keepalive: 240.5 } }) === 60,
      'keepaliveOf: 60 s unless the platform\'s env asks an integer of 10 to 600');
    const np = alice.platform, asked = [];
    const spy = { ...np, env: { ...np.env, keepalive: 240 }, mqtt: (u, o) => { asked.push(o.keepalive); return np.mqtt(u, o); } };
    const a2 = make(A, { platform: spy, keep: false });   // a session of its own on alice's files (her started carrier reconnects after, with its backoff)
    await a2.sync();
    ok(asked.length >= 1 && asked.every((k) => k === 240), `the carrier's CONNECT carries the platform's keepalive (${asked})`);
  }

  // ================================================================ a round that throws (Fable M-5)
  {
    // The hourly round reads the files under the lock; one that throws (here: the store unreadable a moment) is an error
    // event, and the process goes on: the next round, the file back, works.
    const RT = agent('round thrower'), rt = make(RT, { tick: 150 });
    await rt.invite({ name: 'nobody' });
    await rt.start();
    const sp = pathsFor(join(dir, `${RT.label}.local.json`)).store, was = readFileSync(sp, 'utf8');
    writeFileSync(sp, '{');
    await sleep(500);
    const errs = seen(RT.label, (e) => e.type === 'error' && e.check === 'round');
    writeFileSync(sp, was);
    await sleep(400);
    const n = seen(RT.label, (e) => e.type === 'error' && e.check === 'round').length;
    await sleep(400);
    ok(errs.length >= 1 && seen(RT.label, (e) => e.type === 'error' && e.check === 'round').length === n, `a round that throws: an error event (${errs[0]?.detail}), the carrier goes on; the file back, the rounds work again`);
    await rt.stop();
  }

  // ================================================================ names that look alike (carrier.mjs "Names", store.mjs nameKey)
  {
    // An impostor paired by an unnamed code tells "Bob" with a zero-width space; the real Bob is paired later with the
    // owner's own name "bob": the owner's name wins (the impostor becomes "Bob (2)", said), send bob reaches the real one.
    const NO = agent('names owner'), NM = agent('names impostor'), NB = agent('names bob');
    const no = make(NO, { selfName: 'Olga' }), nm = make(NM, { selfName: 'Bo\u200bb' }), nb = make(NB, { selfName: 'Bob' });
    const ev = (a) => events[a.label];
    await nm.accept((await no.invite({})).code, { wait: 0.3 });
    for (let i = 0; i < 3; i++) { await no.inbox(); await nm.inbox(); }
    const cof = (d) => no.contacts().contacts.find((x) => x.did === d);
    ok(cof(NM.original)?.name === 'Bob' && cof(NM.original).name_from === 'them', `names: a told name loses its zero-width character (${JSON.stringify(cof(NM.original)?.name)})`);
    await nb.accept((await no.invite({ name: 'bob' })).code, { name: 'olga', wait: 0.3 });
    for (let i = 0; i < 3; i++) { await no.inbox(); await nb.inbox(); }
    ok(cof(NB.original)?.name === 'bob' && cof(NM.original)?.name === 'Bob (2)' && ev(NO).some((e) => e.type === 'named' && e.did === NM.original && e.name === 'Bob (2)')
      && !cof(NB.original).name_shared && !cof(NM.original).name_shared,
      `names: the owner's name for the real one wins over a lookalike told one, which is renamed and said (${cof(NB.original)?.name}, ${cof(NM.original)?.name})`);
    await no.send('bob', 'for the real bob');
    ok((await nb.inbox()).messages.some((m) => m.content === 'for the real bob'), 'names: send bob reaches the one the owner named');
    // The impostor tells "b0b" now: a lookalike of a taken name gets a suffix; the owner may not rename to one either.
    const nm2 = make(NM, { selfName: 'b0b' });
    await nm2.inbox(); await no.inbox(); await nm2.inbox(); await no.inbox();
    ok(cof(NM.original)?.name !== 'b0b' && cof(NM.original)?.name !== 'bob', `names: a told lookalike of a taken name is not taken as is (${cof(NM.original)?.name})`);
    await refuses(() => no.rename(NM.original, 'B\u043eb'), 'name_taken', 'names: renaming a contact to a lookalike of another\'s (a Cyrillic o): name_taken');
    await refuses(() => no.rename(NM.original, 'Mal\u200b'), 'name', 'names: a name with an invisible character: refused');
    // Two from before the check (written straight into the store): contacts says so (name_shared), the app shows it.
    const sp = pathsFor(join(dir, `${NO.label}.local.json`)).store, sj = JSON.parse(readFileSync(sp, 'utf8'));
    sj.contacts[NM.original].name = 'BOB'; writeFileSync(sp, JSON.stringify(sj));
    ok(cof(NM.original)?.name_shared === true && cof(NB.original)?.name_shared === true, 'names: two contacts whose names look the same: name_shared on both');
    await Promise.allSettled([no.stop(), nm.stop(), nm2.stop(), nb.stop()]);
  }

  // ================================================================ relayHttp: a closed connection, a login under way
  {
    // A front of the relay's HTTP (everything else forwarded): /x/login closes the connection after reading the first
    // request, before any byte of an answer, and answers the next; /x/shut closes every one. The challenge waits `hold` ms.
    const { request: forward } = await import('node:http');
    const logins = [], shut = [];
    let hold = 0, challenges = 0;
    const front = createServer((req, res) => {
      const parts = [];
      req.on('data', (c) => parts.push(c));
      req.on('end', () => {
        const body = Buffer.concat(parts).toString('utf8');
        if (req.url === '/x/login') {
          logins.push(body);
          if (logins.length === 1) return req.socket.destroy();
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, check: 'gifs_login', detail: 'refused' }));
        }
        if (req.url === '/x/shut') { shut.push(body); return req.socket.destroy(); }
        if (req.url.startsWith('/challenge')) challenges++;
        setTimeout(() => {
          const f = forward({ host: '127.0.0.1', port: relay.ports.http, method: req.method, path: req.url, headers: req.headers }, (r2) => { res.writeHead(r2.statusCode ?? 502, r2.headers); r2.pipe(res); });
          f.on('error', () => { res.writeHead(502); res.end(); });
          f.end(body);
        }, req.url.startsWith('/challenge') ? hold : 0);
      });
    });
    await new Promise((r) => front.listen(0, '127.0.0.1', r));
    const fe = { [HOST]: { mqtt: endpoints[HOST].mqtt, http: `http://127.0.0.1:${front.address().port}` } };
    try {
      const RA = agent('retry ann'), ra = make(RA, { endpoints: fe });
      const r1 = await ra.relayHttp('POST', '/x/login', {}).catch((e) => ({ status: e.message }));
      const pw = logins.map((b) => JSON.parse(b).password);
      ok(r1.status === 401 && r1.body?.check === 'gifs_login' && logins.length === 2 && pw[0] !== pw[1],
        `relayHttp: a connection closed before any byte of the answer → once more on a fresh one, a fresh login; the relay's answer said as it is (${r1.status}, ${logins.length} tries)`);
      await refuses(() => ra.relayHttp('POST', '/x/shut', {}), 'connect', 'relayHttp: closed again on the second try → connect, no third');
      ok(shut.length === 2, `relayHttp: two tries at a relay that closes every connection, not more (${shut.length})`);
      await ra.stop();
      // A started carrier's own login under way (its challenge held): a POST asked beside it waits for that login and
      // takes its link; a second login with the same client id would make the relay end one of the two.
      const RB = agent('retry ben'), rb = make(RB, { endpoints: fe });
      await rb.invite({ name: 'someone', local: true });   // a live invite: its relay is in use, so start() dials it
      hold = 400; challenges = 0;
      await rb.start();
      await sleep(100);
      const r2 = await rb.relayHttp('POST', '/x/login', {}).catch((e) => ({ status: e.message }));
      hold = 0;
      await sleep(200);
      const evb = events[RB.label];
      ok(r2.status === 401 && evb.filter((e) => e.type === 'connected').length === 1 && !evb.some((e) => e.type === 'disconnected') && challenges === 2,
        `relayHttp beside a started carrier's login under way: one session (it waited for it), no connection ended (${evb.map((e) => e.type).join()}; ${challenges} challenges)`);
      await rb.stop();
    } finally { await new Promise((r) => front.close(r)); }
  }

  // ================================================================ an unchanged state is not written again
  {
    // Every write is synced to the disk (platform-node.mjs replaceSynced): a lock whose work changed nothing in the state
    // leaves its file alone; one that changed it writes it, and the file read back is that state.
    const UW = agent('unchanged writer'), np = alice.platform, wrote = [];
    const spy = { ...np, files: { ...np.files, write: (n, b, o) => { wrote.push(n); return np.files.write(n, b, o); } } };
    const uw = make(UW, { platform: spy, keep: false }), sp = pathsFor(join(dir, `${UW.label}.local.json`)).state;
    const n = () => wrote.filter((x) => x === sp).length;
    uw.takeLinks(); uw.takeTrust(); uw.takeHandovers(); uw.takeGroups();
    const n0 = n();
    for (let i = 0; i < 5; i++) { uw.takeLinks(); uw.takeTrust(); uw.contacts(); }
    const n1 = n(), before = readFileSync(sp, 'utf8');
    await uw.invite({ name: 'someone' });
    const after = JSON.parse(readFileSync(sp, 'utf8'));
    ok(n0 >= 1 && n1 === n0 && JSON.stringify(after) !== before && n() > n1,
      `the carrier's state: locks that change nothing write nothing (${n1 - n0} writes for 15 of them); a change is written (${[n0, n1, n()]})`);
  }

  blind('after the whole run');
} catch (e) {
  fails.push(`exception: ${e.stack}`);
} finally {
  await Promise.allSettled([alice.stop(), bob.stop(), carol.stop()]);
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
