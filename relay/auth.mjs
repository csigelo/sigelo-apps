// SPDX-License-Identifier: AGPL-3.0-only
// relay/auth.mjs — login with a sigelo identity (relay/deploy/README.md "The protocol in one screen").
//
//   GET  /challenge?did=<current DID>   → { challenge: {v:"sigelo-relay/0", typ:"relay-login", did,
//                 relay: the relay host, nonce}, pow_bits: what a new identity proves with this
//                 nonce (policy.powBits, M4: pow.mjs, which counts it as waiting until a login
//                 spends it, policy.powSpent; 0 without it), pow: {v: 1, alg: "argon2id", m, t,
//                 p}, the function it is proved with (policy.powParams; absent without it),
//                 push: "sigelo-push/0" and push_wake: 1 (push.mjs: kinds, POST /push/ack), turn: "sigelo-turn/0" (turn.mjs), home: "sigelo-home/0"
//                 (home.mjs: groups may live here) and, with push, home_seen: 1 (home.mjs "Acknowledged rows"), each only where taken }
//                 &enrol=<code hash>: a live enrolment code under it states the base (park.mjs
//                 enrolGrace; charged as a lookup). A proof of the dropped SHA-256 kind: client_old.
//   MQTT CONNECT  username = current DID, client id = "s" + 24 hex of SHA-256(original DID),
//                 clean session off, password = JCS of {v:"sigelo-relay/0", nonce, sig, bundle?, pow?},
//                 sig over that login body ("sigelo\n" ‖ JCS, SPEC §3), did = the username
//   POST /check   {username, client_id, password, clean?} → {ok: true} | {ok: false, check, detail}
//   GET  /stats   the relay's counts, no identifier (stats.mjs)
//   POST /park, GET /park/<hash>, DELETE /park/<hash>   short invite codes (park.mjs), when a parking is given;
//                 POST /park/<hash> {login, paused?, cap?} sets a public code's (sigelo-public/0)
//   GET  /group/<name>  a supergroup's name card (home.mjs card): {card, slot, chain, issuer} | 404;
//   GET  /groups[?after=<name>]  the listed public ones, [{name, about}], 100 a page by name; both on the public-code brake (park.mjs)
//   POST /licence a Pro licence file → {ok: true, operator, exp, chain, claims} | {ok: false, check, detail}
//                 (policy.licence, M4: operator.mjs)
//   POST /gift    {username, client_id, password, code_hash}: a gift code redeemed by the operator
//                 identity → {ok: true, exp, months} | {ok: false, check, detail} (policy.gift: gifts.mjs)
//   POST /listings, DELETE /listings, GET /listings/<cat>   the market's pointers (listings.mjs), when a market is given
//   POST /gifs/session {login fields} → a ticket; GET /gifs?q=…&t=, GET /gifs/<id>?t=, GET /gifs/<id>/still?t=   GIF search
//                 through the relay (gifs.mjs), when given: a login first, as /park's; 503 gifs_off without a key
//
// MQTT 3.1.1 can only say "bad user name or password", so the outcome of every CONNECT is kept for
// 5 minutes under a hash of its credentials: POST /check with the same credentials names the
// failing check. Credentials never used in a CONNECT are checked there and then, which spends the
// nonce exactly as a CONNECT would (single use).
//
// Checks, in order (accept/node/sigelo-pair.mjs's order where they overlap): rate (before any
// work), password (shape), challenge_unknown (single use), challenge_expired, bundle (the caps
// first, then on the bundle as sent: a genesis with the username's DID), sig (under that key),
// retired_recovery (a recovery rotation sent, signed by a recovery key the chain kept here has
// retired: retiredBy), bundle (SPEC §9 over the bundle with the rotations this relay keeps merged in: it must resolve
// to the username, and pass through a DID of another identity's chain here, its original
// included, only by a recovery rotation from it), client_id, closed (a closed relay: closed.mjs), pow,
// relay_full (disk), then the session caps (rate per network, relay_full in all: seat). A login
// without a bundle fails bundle unless its signature verifies under a key cached from an earlier
// login and its identity is stored here (a new one is stored with its chain). As in
// pairing, the signature is checked before
// the rotations already seen, so no answer before it depends on what the relay keeps. "password"
// (the shape) is not in the protocol's list of check names: it is pairing's "card" check, for the container. A
// relay failure is no check: CONNACK 3, and POST /check answers 503. No crypto for identities
// here: every signature check is the sigelo library.
// Loopback HTTP behind nginx, with world/server.mjs's body limit and timeouts.
import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { canonicalize, commitmentOf, did as didOf, keygen, parseBytes, verify, verifySig } from 'sigelo';
import { accountOf, clientIdOf, hashHex } from './db.mjs';
import { CANCEL_FIELDS, PARK_FIELDS, ParkError, SET_FIELDS, SET_OPTIONAL } from './park.mjs';
import { GIFT_FIELDS } from './gifts.mjs';
import { NOTICE } from './mailbox.mjs';
import { CLIENT_OLD } from './pow.mjs';
import { PUSH_V } from './push.mjs';
import { TURN_V } from './turn.mjs';
import { HOME_V } from './home.mjs';

export const V = 'sigelo-relay/0';
// The body a login signs: a type of its own, never a SPEC §5.2 challenge. An agent's general-purpose
// challenge signer (sigelo-agent's signChallenge, the MCP tool sigelo_sign_challenge) signs typ
// "challenge" for any ctx and nonce, so a world that passed this relay's challenge on as its own
// would get back the agent's relay login. "relay-login" is signed by no such signer and fits no
// bundle slot (SPEC §3.1), as apps/contact/invite.mjs's TYP_ANSWER and TYP_REPLY. `relay` = this relay's
// host: no replay at another relay.
export const TYP_LOGIN = 'relay-login';
export const loginBody = (did, relay, nonce) => ({ v: V, typ: TYP_LOGIN, did, relay, nonce });
export const TTL = 300, MAX_ITEMS = 64, MAX_BODY = 256 * 1024, WINDOW = 60, ACK_BODY = 64;
export const DID_RE = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{40,50}$/;
export const CHECKS = ['rate', 'password', 'challenge_unknown', 'challenge_expired', 'bundle', 'sig', 'retired_recovery', 'client_id', 'closed', 'pow', 'relay_full', 'client_old'];
// Operator attestations: the only attestations the relay reads (M4), at most this many.
export const OPERATOR_CTX = 'sigelo-relay/operator', MAX_OPERATOR = 4;
// Signature checks bundles may cost per address prefix and minute: one bundle at its largest (64
// sent + 64 kept rotations, 4 attestations) fits, and 256 checks are ~1.3 s of the one thread.
// Issuers cost no signature check, only a point decode each in verify(), and at most 4 reach it.
export const VERIFY_BUDGET = 4 * MAX_ITEMS;
// Sessions connected at once, per address prefix and in all. A login costs no work and an idle
// session ~124 KB over TLS (deploy/README.md), so without a cap the sessions of one network, or of
// many, grew until the process ran out of memory and every client was dropped. 16,000 sessions are
// ~2 GB, under the unit's MemoryMax=3G; past either cap a CONNECT is refused (rate, relay_full)
// after every other check (seat), and a CONNECT taking over its identity's own session is never
// refused by them.
export const MAX_SESSIONS = 16000, MAX_PER_PREFIX = 1000;
// A session of an identity that has proven no work (nothing is stored for it: allowance.mjs keep)
// can claim and send nothing; it exists to be told "pow" and log in again with a proof. It is
// closed after this many seconds, and an identity that has proven work takes the seat of the
// oldest such session when a cap is reached: else free sessions held the caps for as long as they
// liked, and one network locked every agent of its /24 out, a few networks the whole relay.
export const UNPROVEN_SECONDS = 60;
// CONNACK return codes (MQTT 3.1.1 §3.2.2.3), so a client learns something before POST /check.
const RETURN_CODE = { rate: 3, relay_full: 3, internal: 3, client_id: 2, pow: 5, client_old: 5 };
// The current-DID cache holds this many identities; an evicted one sends its bundle again.
const CACHE = 100000;
// Used challenges kept until they expire. Logins cost an Ed25519 check each, so 5 minutes of them
// stay far below this; reaching it refuses logins rather than forgetting a used nonce.
const SPENT_MAX = 200000, OUTCOMES = 2048;
const PASSWORD_KEYS = new Set(['v', 'nonce', 'sig', 'bundle', 'pow']);
const NONCE_RE = /^[A-Za-z0-9_-]{43}$/;   // 32 bytes, base64url without padding
// A key nobody holds. A login without a bundle checks its signature against it when the relay does
// not know the DID, so "unknown" and "known, wrong signature" cost the same and read the same: POST
// /check must not tell an outsider which DIDs log in here.
const NOBODY = keygen({ seed: new Uint8Array(32), recovery: 'sha256:' + '0'.repeat(64) }).key;

export class LoginError extends Error { constructor(check, why) { super(`${check}: ${why}`); this.check = check; this.detail = why; } }
const fail = (check, why) => { throw new LoginError(check, why); };
// Seconds until fixed window w of `window` seconds ends: a 429's Retry-After (RFC 9110 §10.2.3).
export const retryAfter = (w, window, now) => Math.max(1, Math.ceil((w + 1) * window - now));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Address cut to /24 (IPv4, IPv4-mapped IPv6) or /48 (IPv6): all that is ever logged or counted.
export function prefixOf(address) {
  const a = String(address ?? '').replace(/%.*$/, '');
  const v4 = a.replace(/^::ffff:/i, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return v4.split('.').slice(0, 3).join('.') + '.0/24';
  if (!a.includes(':')) return 'unknown';
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return groups.slice(0, 3).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/48';
}

// MQTT over WebSocket: the path of the upgrade on the loopback HTTP port (server.mjs), and its subprotocol.
export const WS_PATH = '/mqtt', WS_PROTOCOL = 'mqtt';
// The client's address for a request on the loopback HTTP port, a WebSocket upgrade (server.mjs)
// included: X-Real-IP is believed only from loopback (nginx on this host); else the peer's own
// address. Every per-address and per-network limit counts what this returns: believed from any
// peer, a client could name a new network for every request.
export function clientAddress(req) {
  const peer = req.socket?.remoteAddress ?? '', real = req.headers['x-real-ip'];
  const loopback = /^(127\.|::1$|::ffff:127\.)/.test(peer);
  return loopback && typeof real === 'string' ? real : peer;
}
// A path with a backslash, raw or as %5c: nginx (on Linux) reads `\` as an ordinary character, so
// `/park/..\stats` matches its /park/ location, while Node's URL turns it into `/stats`. Refused
// with 400 before any parsing, so the path the relay routes is the path nginx allowed. The query is
// not looked at: a GIF search may hold a backslash (%5C) and never changes the route.
export const badPath = (u) => { const p = String(u ?? '').split('?')[0]; return p.includes('\\') || /%5c/i.test(p); };
// GET /stats's operator view (stats.mjs): a request from loopback that did not come through nginx,
// which sets X-Real-IP on everything it forwards (deploy/nginx.conf, server level).
export const operatorView = (req) => /^(127\.|::1$|::ffff:127\.)/.test(req.socket?.remoteAddress ?? '') && req.headers['x-real-ip'] === undefined;

// world/server.mjs's guard: verify() costs one Ed25519 check per rotation, attestation and binding
// (~5 ms each; a Monero proof more), on the one thread every client shares, so a bundle far larger
// than any real identity is refused before the work starts. Counted on the bundle as sent.
// Issuers are capped on their own, at the same number: verify() decodes the key of each one it
// is given (~0.4 ms), and the 980 copies of one genesis a 256 KB body holds cost ~350 ms.
const itemCount = (b) => isObject(b)
  ? (Array.isArray(b.rotations) ? b.rotations.length : 0) + (Array.isArray(b.attestations) ? b.attestations.length : 0) + (Array.isArray(b.bindings) ? b.bindings.length : 0)
  : 0;
const verifyBundle = (bundle, now) => { try { return verify(bundle, now); } catch (e) { return fail('bundle', `REJECT: ${e.message}`); } };
const edgeOf = (r) => `${r.body.id} ${r.body.next}`;
// A recovery key that was used and replaced still governs every node up to the one it was retired
// at (SPEC §7.2), so whoever holds an old copy signs a recovery from any of them, and no offline
// verifier tells it from the owner's (THREAT-MODEL §2.5a). This relay has memory: the chain it keeps
// holds the recovery rotation that retired the key. → commitment → JCS of the kept recovery rotation
// that retired it (signed by the key hashing to it, into a genesis with another commitment or
// none). Nothing new is stored: the kept chain is the memory, sealed and kept as long as it is.
const commitOrNull = (k) => { try { return commitmentOf(k); } catch { return null; } };
function retiredBy(kept) {
  const out = new Map();
  for (const r of kept) {
    const c = r.body.reason === 'recovery' ? commitOrNull(r.body.recovery_key) : null;
    if (c !== null && r.next_genesis.recovery !== c) out.set(c, canonicalize(r));
  }
  return out;
}
const jcsOrNull = (x) => { try { return canonicalize(x); } catch { return null; } };
// A DID is the SHA-256 of its genesis, so the genesis with DID d is the one whose hash is d. An
// object that does not hash (not canonical JSON) is no genesis of anything: it never matches.
const hashesTo = (g, d) => { try { return didOf(g) === d; } catch { return false; } };
// The key of DID d among the geneses a bundle carries (its own and each rotation's next), or
// undefined. Nothing is verified yet: a junk key just fails the signature check that follows.
const keyIn = (bundle, d) => [bundle.genesis, ...(Array.isArray(bundle.rotations) ? bundle.rotations.map((r) => r?.next_genesis) : [])].find((g) => hashesTo(g, d))?.key;
// The issuers verify() needs: the first genesis for each DID that a kept attestation names. An
// issuer no kept attestation names is never read, as the attestations dropped are not.
function issuersNamed(issuers, attestations) {
  const named = new Set(attestations.map((a) => a.body.iss)), out = new Map();
  if (named.size === 0) return [];
  for (const g of issuers) {
    let d;
    try { d = didOf(g); } catch { continue; }   // no hash, no DID: it can be no attestation's issuer
    if (named.has(d) && !out.has(d)) out.set(d, g);
  }
  return [...out.values()];
}

// M4: proof of work (relay/pow.mjs). A new original DID proves work at its
// first mailbox claim. policy.pow, when M4 supplies it, decides the value and its shape, given the
// bits the nonce states and the network it was issued to (newNonce); without it absence is
// accepted and a present value is only shape-checked, so a client that already sends one is not
// refused. → undefined, or what policy.pow answers when the proof needs its evaluation, { wait,
// done } (allowance.mjs): login() goes on after it.
// The dropped SHA-256 proof of a client older than the Argon2id proof (pow.mjs CLIENT_OLD): its own name, one line.
const powCheckName = (why) => (why === CLIENT_OLD ? 'client_old' : 'pow');
function checkPow(pow, ctx, policy) {
  if (!policy.pow) {
    if (pow !== undefined && (typeof pow !== 'string' || pow.length < 1 || pow.length > 128)) fail('pow', 'want a string of 1 to 128 characters');
    return undefined;
  }
  const r = policy.pow({ pow, ...ctx });
  if (typeof r === 'string') fail(powCheckName(r), r);
  if (r === null || r === undefined) return undefined;
  if (!(r.wait instanceof Promise) || typeof r.done !== 'function') throw new Error('policy.pow: want null, a refusal, or {wait, done}');
  return r;
}

// db: relay/db.mjs. host: the relay's public name, the login body's `relay` (no replay at another relay).
// clock() → unix seconds. diskFull() → true at 70 %. loginRate: CONNECTs and POST /check together
// per address prefix per minute; GET /challenge has its own count at the same number.
// verifyBudget: signature checks bundles may cost per prefix per minute. maxSessions, maxPerPrefix:
// sessions connected at once, in all and per prefix. unprovenSeconds: how long a session of an
// identity that has proven no work stays (UNPROVEN_SECONDS). policy: M4's hooks (powBits: the proof
// of work a challenge states, by the network asking; powSpent: its nonce spent by a login; pow,
// login, keep: whether a new identity's account and chain are stored), none by default (no work
// asked, all stored).
// log(line): never a DID or topic. closed: closed.mjs's, on a closed relay (null: open): a login it
// does not admit is refused `closed`, and no challenge asks proof of work.
export function auth({ db, host, clock, diskFull, loginRate, verifyBudget = VERIFY_BUDGET, maxSessions = MAX_SESSIONS, maxPerPrefix = MAX_PER_PREFIX, unprovenSeconds = UNPROVEN_SECONDS, policy = {}, log, stats = null, park = null, closed = null, push = false, pushAck = null, turn = false, home = null, market = null, gifs = null }) {
  const sessions = new WeakMap();   // Aedes client → { account, clientId, prefix }
  const prefixes = new WeakMap();   // Aedes client → address cut to /24 or /48
  const counted = new WeakMap();    // Aedes client with a session → its prefix, until its socket closes
  const live = new Map();           // prefix → sessions connected from it
  const liveIds = new Map();        // client id → the Aedes client whose session it is
  const unproven = new Map();       // Aedes client of an identity with no proof of work → { prefix, timer }, oldest first
  const ending = new WeakMap();     // Aedes client admitted to a closed relay until a time → the timer that closes it then
  const left = new WeakSet();       // Aedes client whose socket closed (detach)
  let total = 0;
  // The DID cache: current DID → account, account → { current, original, key }, for logins
  // without a bundle. Memory only. The rotations themselves are in the database (db.chainOf), so a
  // restart or an eviction costs a client one bundle, never the relay's memory of a rotation.
  const byCurrent = new Map(), byAccount = new Map();
  const outcomes = new Map();       // hash of credentials → { exp, check, detail }
  const rates = new Map();          // kind + prefix → { window, n }
  const spent = new Map();          // used nonce → its expiry

  const forget = (account) => { const e = byAccount.get(account); if (e) { byAccount.delete(account); byCurrent.delete(e.current); } };
  const remember = (account, entry) => {
    const prev = byAccount.get(account);
    if (prev) { byAccount.delete(account); if (prev.current !== entry.current) byCurrent.delete(prev.current); }
    byAccount.set(account, entry); byCurrent.set(entry.current, account);
    if (byAccount.size > CACHE) { const [old, e] = byAccount.entries().next().value; byAccount.delete(old); byCurrent.delete(e.current); }
  };

  // Per address prefix and minute, by kind: "login" (every CONNECT and every POST /check, one
  // count), "challenge", and "verify" (the signature checks bundles cost). Over the limit → rate.
  function charge(kind, prefix, now, n, limit, why) {
    const w = Math.floor(now / WINDOW), k = `${kind} ${prefix}`;
    let r = rates.get(k);
    if (!r || r.window !== w) {
      if (rates.size > 100000) for (const [p, x] of rates) if (x.window !== w) rates.delete(p);
      r = { window: w, n: 0 };
      rates.set(k, r);
    }
    r.n += n;
    if (r.n > limit) throw Object.assign(new LoginError('rate', why), { retryAfter: retryAfter(w, WINDOW, now) });
  }
  const verifyCost = (prefix, now, n) => charge('verify', prefix, now, n, verifyBudget, `bundles from this network cost more than ${verifyBudget} signature checks this minute: wait`);
  const chargeLogin = (prefix, now) => charge('login', prefix, now, 1, loginRate, `more than ${loginRate} logins a minute from this network (logins from every device behind this address count, retries included): wait a minute`);

  // The challenge nonce carries its own proof (single use, as world/server.mjs):
  // base64url of head = exp (4 bytes) ‖ pow bits (1) ‖ network (4) ‖ 7 random bytes, then the first
  // 16 bytes of HMAC-SHA256(key, "sigelo-relay/challenge\n" ‖ DID ‖ "\n" ‖ head). bits: the proof
  // of work a new identity owes with this nonce, as GET /challenge gave it (policy.powBits), so a
  // raise after the challenge refuses no client mid-search; network: a key for the /24 or /48 that
  // asked, so a proof counts against the network that was told its difficulty, not the one the
  // CONNECT came from (pow.mjs), and no address is in the nonce. Issuing one stores nothing, so no
  // flood of GET /challenge can push out anyone's pending challenge; a used one is kept in `spent`
  // until it expires. The key is new at every start: a restart voids the outstanding challenges
  // (5 minutes' worth) and the network keys with them, so neither need outlive the process.
  const macKey = randomBytes(32);
  const tagOf = (d, head) => createHmac('sha256', macKey).update(`sigelo-relay/challenge\n${d}\n`, 'utf8').update(head).digest().subarray(0, 16);
  const networkOf = (prefix) => createHmac('sha256', macKey).update(`sigelo-relay/network\n${prefix}`, 'utf8').digest().subarray(0, 4).toString('hex');
  function newNonce(d, exp, bits, network) {
    const head = Buffer.alloc(16);
    head.writeUInt32BE(exp, 0);
    head.writeUInt8(bits, 4);
    Buffer.from(network, 'hex').copy(head, 5);
    randomBytes(7).copy(head, 9);
    return Buffer.concat([head, tagOf(d, head)]).toString('base64url');
  }
  // → { exp, bits, network } of a nonce this relay issued to d, spelled as issued; else null.
  function nonceOf(nonce, d) {
    if (!NONCE_RE.test(nonce)) return null;
    const raw = Buffer.from(nonce, 'base64url');
    if (raw.length !== 32 || raw.toString('base64url') !== nonce || !timingSafeEqual(raw.subarray(16), tagOf(d, raw.subarray(0, 16)))) return null;
    return { exp: raw.readUInt32BE(0), bits: raw[4], network: raw.subarray(5, 9).toString('hex') };
  }
  // Nonces are issued, checked and forgotten by the latest clock() seen, which never goes back. A
  // spent nonce is forgotten once expired, so judged by a clock stepped back (an NTP step, a VM
  // restored) a nonce already used and forgotten was good again, its captured password with it.
  // Judged so, a fresh challenge after a step back lives longer by the step, and none is refused.
  let latest = 0;
  const nonceTime = (now) => (latest = Math.max(latest, now));
  function spend(nonce, exp, now) {
    for (const [k, e] of spent) { if (e > now) break; spent.delete(k); }   // in use order, near enough expiry order
    if (spent.size >= SPENT_MAX) for (const [k, e] of spent) if (e <= now) spent.delete(k);
    if (spent.size >= SPENT_MAX) fail('rate', 'too many logins on this relay in the last 5 minutes: try again shortly');
    spent.set(nonce, exp);
  }

  // What the relay keeps of a chain: the rotation the walk followed at each node, so what it stores
  // is bounded by the chain's length and holds no superseded rotation (a thief's 64 must not crowd
  // out the owner's recovery at the next login). A rotation whose id → next is an edge of the chain
  // was followed when it is the only one on its edge. Two on one edge can only be a copy that
  // differs (SPEC §7.3 passes over an invalid one): the first is kept, kept rotations ahead of sent
  // ones, and the walk over the kept ones alone must give the same chain.
  function chainRotations(result, rotations, genesis, prefix, now) {
    const c = result.chain, edge = new Map(c.slice(1).map((d, i) => [`${c[i]} ${d}`, i]));
    const onChain = rotations.filter((r) => edge.has(edgeOf(r)));
    const picked = [];
    for (const r of onChain) picked[edge.get(edgeOf(r))] ??= r;
    if (onChain.length === picked.length) return picked;
    verifyCost(prefix, now, picked.length);
    const again = verifyBundle({ v: 'sigelo/0', typ: 'bundle', genesis, rotations: picked, bindings: [], attestations: [], issuers: [] }, now);
    if (again.chain.join(' ') !== c.join(' ')) fail('bundle', 'two rotations on one edge of the chain, the first not valid: send each rotation once');
    return picked;
  }

  // bundle, sig, bundle, in accept/node/sigelo-pair.mjs's order: what was sent, the signature,
  // then the rotations already seen. What was sent: the caps (world/server.mjs), then a genesis
  // with the username's DID (pairing's own §9 run on the sent bundle is left out: the one below
  // covers every item sent). Then the signature under that key. Only then the rotations this relay
  // keeps for the identity are merged in: a client cannot hide a rotation the relay has seen, and
  // SPEC §7.3 decides (recovery beats voluntary), as pairing merges its store. Every answer before
  // the signature depends only on what was sent, so an outsider with someone's public genesis and
  // a junk signature learns nothing of what is kept here. SPEC §9 then runs on what the relay
  // uses: the chain, up to 4 operator attestations for this relay (M4) and their issuers. Other
  // attestations, bindings and issuers are never read, so they cost nothing.
  function resolve(bundle, username, challenge, sig, prefix, now) {
    if (itemCount(bundle) > MAX_ITEMS) fail('bundle', `more than ${MAX_ITEMS} rotations+attestations+bindings: too large to verify here`);
    if (Array.isArray(bundle.issuers) && bundle.issuers.length > MAX_ITEMS) fail('bundle', `more than ${MAX_ITEMS} issuers: too large to verify here`);
    let original;
    try { original = didOf(bundle.genesis); } catch (e) { fail('bundle', `REJECT: genesis: ${e.message}`); }
    const key = keyIn(bundle, username) ?? fail('bundle', 'no genesis in the bundle has the username\'s DID: send your current chain');
    // sig: over the login body this relay issued, under the username's key (SPEC §3 signing input).
    verifyCost(prefix, now, 1);
    if (!verifySig(key, challenge, sig)) fail('sig', 'does not verify under the username\'s key over the login body issued ({v, typ: "relay-login", did, relay, nonce})');
    const kept = db.chainOf(accountOf(original), original);   // a sealed chain that does not open throws: the relay's error
    let rotations = bundle.rotations;
    // retired_recovery, before the merge: any other recovery rotation signed by a key the kept chain
    // retired is a fork by a retired key, refused, so a thief's never replaces the owner's chain
    // here, whatever its node or iat. A relay that saw the thief's first cannot tell (the limit).
    const retired = retiredBy(kept);
    if (retired.size > 0 && Array.isArray(rotations)) {
      for (const r of rotations) {
        const c = r?.body?.reason === 'recovery' ? commitOrNull(r.body.recovery_key) : null;
        if (c === null || !retired.has(c) || jcsOrNull(r) === retired.get(c)) continue;
        verifyCost(prefix, now, 1);
        if (verifySig(r.body.recovery_key, r.body, r.sig)) fail('retired_recovery', 'a recovery rotation signed by a recovery key this identity has retired (a later recovery replaced it): a retired key recovers nothing here');
      }
    }
    if (Array.isArray(rotations) && kept.length > 0) {
      let sent;
      try { sent = new Set(rotations.map(canonicalize)); } catch (e) { fail('bundle', `REJECT: rotations: ${e.message}`); }
      rotations = [...kept.filter((x) => !sent.has(canonicalize(x))), ...rotations];
    }
    const attestations = Array.isArray(bundle.attestations)
      ? bundle.attestations.filter((a) => a?.body?.ctx === OPERATOR_CTX && a.body.claims?.relay === host).slice(0, MAX_OPERATOR)
      : bundle.attestations;
    const bindings = Array.isArray(bundle.bindings) ? [] : bundle.bindings;
    const issuers = Array.isArray(bundle.issuers) && Array.isArray(attestations) ? issuersNamed(bundle.issuers, attestations) : bundle.issuers;
    verifyCost(prefix, now, (Array.isArray(rotations) ? rotations.length : 0) + (Array.isArray(attestations) ? attestations.length : 0));
    const result = verifyBundle({ ...bundle, rotations, attestations, bindings, issuers }, now);
    // The username's genesis is the chain's last one exactly when this holds (a DID is the hash of
    // its genesis), so the key checked above is the current key.
    if (result.did !== username) fail('bundle', 'the bundle, with the rotations this relay has seen, does not resolve to the username: send your current chain');
    if (result.chain.length - 1 > MAX_ITEMS) fail('bundle', `a chain of more than ${MAX_ITEMS} rotations: too long to keep here`);
    const chain = chainRotations(result, rotations, bundle.genesis, prefix, now);
    // The rotations kept are found by the first DID alone, so a chain that passes through a DID of
    // another identity's chain here is refused, as apps/contact/store.mjs admit() refuses one reaching a
    // contact from another start. Whoever holds a key can put a genesis of its own in front of that
    // identity's (a voluntary rotation into it, carrying its recovery commitment, which is public):
    // the rotations kept for it (a recovery, SPEC §7.1) would not be merged, and the chain would
    // log in through a key the owner has recovered from. The first DID too: whoever holds a key the
    // owner rotated away from, or its current one, logged in with that key's genesis alone as an
    // original of its own, took its row, and locked the owner out for good, a recovery from the
    // head included. So a DID another identity's chain holds is taken from it only by a recovery
    // rotation from that DID (SPEC §7.1: recovery beats key): the owner of a key stolen before it
    // logged in here takes it back so, and a thief, holding no recovery key, cannot.
    const account = accountOf(original), taken = new Set();
    for (const [i, d] of result.chain.entries()) {
      const owner = db.ownerOf(hashHex(d));
      if (owner === undefined || owner === account) continue;
      if (chain[i]?.body.reason !== 'recovery') {
        fail('bundle', 'the chain runs through a key of another identity on this relay: an identity logs in from its own original genesis, and takes a key of its chain back from another only with a recovery rotation from that key');
      }
      taken.add(owner);
    }
    return { original, key, chain, result, taken };
  }

  // The whole login. prefix: the client's address cut to /24 or /48. charged: the login rate was
  // already charged (POST /check charges it before reading the body). → the session, or { wait,
  // finish } when a proof of work needs its evaluation (checkPow): finish(what wait gave) → the
  // session, the rest of the login run then (attempt). Nothing else waits.
  function login({ username, clientId, clean, password, prefix, charged = false }) {
    const now = clock();
    if (!charged) chargeLogin(prefix, now);
    // password: strict JSON (fatal UTF-8, duplicate keys refused: SPEC §3), these keys only, JCS.
    if (typeof username !== 'string' || !DID_RE.test(username)) fail('password', 'username: want your current DID, in full');
    if (!(password instanceof Uint8Array)) fail('password', 'missing');
    let p;
    try { p = parseBytes(password); } catch (e) { fail('password', `not strict JSON: ${e.message}`); }
    if (!isObject(p) || Object.keys(p).some((k) => !PASSWORD_KEYS.has(k))) fail('password', 'want exactly {v, nonce, sig, bundle?, pow?}');
    if (p.v !== V) fail('password', `v: want "${V}"`);
    if (typeof p.nonce !== 'string' || typeof p.sig !== 'string') fail('password', 'nonce and sig: want strings');
    if (p.bundle !== undefined && !isObject(p.bundle)) fail('password', 'bundle: want a bundle object');
    let jcs;
    try { jcs = canonicalize(p); } catch (e) { fail('password', `no canonical form: ${e.message}`); }
    if (Buffer.compare(Buffer.from(jcs, 'utf8'), password) !== 0) fail('password', 'not the JCS of its value (SPEC §3): send canonicalize(password)');
    // challenge_unknown: issued here to this DID and not used before; spent whatever happens next.
    const issued = nonceOf(p.nonce, username), t = nonceTime(now);
    if (issued === null || spent.has(p.nonce)) fail('challenge_unknown', 'not issued here to this DID, or already used: GET /challenge again');
    if (issued.exp <= t) fail('challenge_expired', `expired (${TTL} s): GET /challenge again`);
    // Proofs of work waiting for their evaluation at their most (pow.mjs): refused before the nonce
    // is spent, so the same CONNECT, proof and all, is good again while the nonce lives.
    if (p.pow !== undefined && !closed && policy.powBusy?.()) fail('rate', 'this relay is checking as many proofs of work as it holds: send the same login again in a few seconds (its nonce and proof stay good)');
    spend(p.nonce, issued.exp, t);
    // Spent once, here, whatever follows: the proof of work counts it as waiting no more (pow.mjs).
    // Told on every login, a known identity's too, or its challenges kept its network's new DIDs
    // at a higher difficulty until they expired.
    if (!closed) policy.powSpent?.({ network: issued.network, exp: issued.exp, now });
    const challenge = loginBody(username, host, p.nonce);
    let original, key, chain, result, taken;
    if (p.bundle === undefined) {
      const entry = byAccount.get(byCurrent.get(username));
      const good = verifySig(entry?.key ?? NOBODY, challenge, p.sig);
      // A cached key that another identity's chain holds by now (that identity logged in from its
      // own genesis, which the cached chain passed through): the bundle decides again (resolve).
      const owner = entry && good ? db.ownerOf(hashHex(username)) : undefined;
      if (!entry || !good || (owner !== undefined && owner !== accountOf(entry.original))) {
        fail('bundle', 'no login without a bundle (first login, a rotation, a relay restart, or a signature that does not verify): send your bundle');
      }
      ({ original, key } = entry);
      // An identity is stored with its chain (setChain below), and this login carries none: stored
      // without it, only its original DID was its own here (db.ownerOf), so whoever holds a key it
      // rotated away from took that DID as an original of its own and locked it out, and an
      // operator's licence followed its original key (operator.mjs). Its key is cached from a
      // login that stored nothing (no proof of work yet).
      if (db.account(accountOf(original)) === undefined) fail('bundle', 'a new identity sends its bundle with its proof of work: the relay stores its chain with its account');
    } else {
      ({ original, key, chain, result, taken } = resolve(p.bundle, username, challenge, p.sig, prefix, now));
    }
    // client_id: one persistent session per identity.
    const account = accountOf(original), want = clientIdOf(original);
    if (clientId !== want) fail('client_id', `want ${want} ("s" + 24 hex of SHA-256 of your original DID)`);
    if (clean !== false) fail('client_id', 'connect with clean session off: the relay keeps one persistent session per identity');
    // closed: admitted by its operator's attestation (closed.mjs), read again at every login with
    // a bundle; without one, as admitted at the last, while that holds: its time, and one of the
    // operator keys that signed it still current. → when the admission ends, and by which keys.
    let admitted, by = null;
    if (closed) {
      const held = p.bundle === undefined ? byAccount.get(account) : undefined;
      const a = held?.admitted > now && closed.holds(held.by ?? null) ? { exp: held.admitted, by: held.by ?? null } : closed.admit(original, result);
      if (a.why !== undefined) fail('closed', a.why);
      admitted = a.exp; by = a.by;
    }
    const pending = checkPow(p.pow, { host, account, original, nonce: p.nonce, isNew: db.account(account) === undefined, now, bits: issued.bits, network: issued.network, admitted: admitted !== undefined }, policy);
    const rest = () => finishLogin({ now, username, prefix, original, key, chain, result, taken, account, want, admitted, by });
    if (!pending) return rest();
    return { wait: pending.wait, finish: (why) => { const r = pending.done(why); if (r) fail(powCheckName(r), r); return rest(); } };
  }
  // The rest of a login, after the proof of work (login): from here on in one go, whatever waited
  // before (isNew read again: another login of this identity may have stored it meanwhile).
  function finishLogin({ now, username, prefix, original, key, chain, result, taken, account, want, admitted, by }) {
    const isNew = db.account(account) === undefined;
    if (isNew && diskFull()) fail('relay_full', 'this relay takes no new identities until disk use falls below 70 %');
    // Nothing durable for a new identity until policy.keep says so (M4: once it has proven work):
    // a login costs no work, so rows written for every fresh DID would let free identities alone
    // fill the disk for everyone. Its session, and the cache below, are memory only.
    const durable = !isNew || (policy.keep?.({ account, now }) ?? true);
    const evict = seat(want, prefix, durable);
    const refusal = policy.login?.({ account, original, current: username, result, rotations: chain, isNew, now });   // M4: operator, licence
    if (refusal) fail(refusal.check, refusal.detail);
    if (durable) {
      // A chain that held a DID this login took by recovery (resolve) loses it now (setChain): its
      // cached logins without a bundle go too, so it must send the chain the next check refuses.
      for (const other of taken ?? []) forget(other);
      // A known account's day of login is kept in memory (db.mjs); a chain is written only when it
      // changed. Most logins write nothing.
      db.tx(() => { db.touchAccount(account, now); if (chain) db.setChain(account, original, chain, result.chain); closed?.record(account, admitted); });
      // A closed relay's operator whose chain this login stored may have moved its head: the
      // sessions admitted by its old key alone end now (closed.mjs), after this login is done.
      if (chain && closed?.isOperator(account)) setImmediate(endStaleAdmissions);
    }
    remember(account, { current: username, original, key, admitted, by });
    return { account, original, current: username, clientId: want, durable, evict, admitted, by };
  }

  // The oldest session of an identity with no proof of work, from `prefix` (null: anywhere), or undefined.
  function oldestUnproven(prefix) {
    for (const [client, u] of unproven) if (prefix === null || u.prefix === prefix) return client;
    return undefined;
  }
  // The session caps, after every other check of the login. Their answer must depend on nothing an
  // outsider can ask about: they used to come first and pass a CONNECT whose client id was live, so
  // junk credentials got CONNACK 4 (bad user name or password) for a client id connected now and 3
  // (a cap) for one that was not, and the client id is public (db.mjs clientIdOf): whether any DID
  // was online, free of the login rate. Here only the identity itself gets this far, and its
  // CONNECT taking over its own live session passes. A durable identity (proven work, or no M4
  // policy) takes the seat of the oldest session of one that has proven none: from its network at
  // the per-network cap, from anywhere at the relay's. → that session, to close once this login is
  // admitted (authenticate), or null; else throws rate (per network) or relay_full (in all).
  function seat(clientId, prefix, durable) {
    if (liveIds.has(clientId)) return null;
    const perPrefix = (live.get(prefix) ?? 0) >= maxPerPrefix;
    if (!perPrefix && total < maxSessions) return null;
    const victim = durable ? oldestUnproven(perPrefix ? prefix : null) : undefined;
    if (victim) return victim;
    if (perPrefix) fail('rate', `${maxPerPrefix} sessions from this network are connected, the most this relay holds: close one, or try again later`);
    return fail('relay_full', `this relay holds ${maxSessions} sessions, its most: try again later`);
  }

  const outcomeKey = (username, clientId, password) => createHmac('sha256', macKey).update(`${username}\n${clientId}\n`).update(Buffer.from(password ?? [])).digest('hex');
  function record(key, outcome) {
    const now = clock();
    for (const [k, o] of outcomes) if (o.exp <= now || outcomes.size >= OUTCOMES) outcomes.delete(k); else break;
    outcomes.set(key, { exp: now + TTL, ...outcome });
  }
  // → { ok: true, session } or { ok: false, check, detail }. Anything but a LoginError is the
  // relay failing (a full disk, a bug): "internal", logged without its message (it may quote the
  // request). What a login writes (a new account, a proof, a changed chain or pool row) is settled:
  // no commit of it stays in the WAL in front of what this identity sends next (db.mjs's header).
  // A login whose proof of work waits for its evaluation (login's { wait, finish }) answers a promise
  // of it; every other answers at once. use(outcome), when given, runs in the same turn as the
  // login's end, so nothing else runs between its seat check and what use does with the seat.
  function attempt(fields, use = (o) => o) {
    const end = (f) => {
      let outcome;
      try { outcome = { ok: true, session: db.settle(f) }; } catch (e) {
        if (!(e instanceof LoginError)) { log(`login bug ${e.name} ${String(e.stack).split('\n')[1]?.trim()}`); outcome = { ok: false, check: 'internal', detail: 'the relay failed: try again later' }; }
        else outcome = { ok: false, check: e.check, detail: e.detail };
      }
      record(outcomeKey(fields.username, fields.clientId, fields.password), { ok: outcome.ok, check: outcome.check, detail: outcome.detail });
      if (outcome.ok) endStale(outcome.session);
      return use(outcome);
    };
    let r;
    try { r = db.settle(() => login(fields)); } catch (e) { return end(() => { throw e; }); }
    if (!r.wait) return end(() => r);
    return r.wait.then((why) => end(() => r.finish(why)), (e) => end(() => { throw e; }));
  }

  // ---- MQTT ----
  const attach = (client, prefix) => { prefixes.set(client, prefix); };
  const prefixOfClient = (client) => prefixes.get(client) ?? 'unknown';
  // The socket of `client` closed (server.mjs), or its seat was given to another (authenticate):
  // its session, if it had one, no longer counts.
  function detach(client) {
    left.add(client);
    const u = unproven.get(client);
    if (u) { clearTimeout(u.timer); unproven.delete(client); }
    clearTimeout(ending.get(client)); ending.delete(client);
    const prefix = counted.get(client);
    if (prefix === undefined) return;
    counted.delete(client);
    const n = live.get(prefix) - 1;
    if (n > 0) live.set(prefix, n); else live.delete(prefix);
    total--;
    if (liveIds.get(client.id) === client) liveIds.delete(client.id);
  }
  // A session the relay ends itself (unproven past its time, its seat given to a proven identity, a
  // closed relay's admission run out): a notice {code, detail} first, so the client can say why and
  // wait instead of logging in again at once (0.1.17: a temporary identity cut after 60 s logged in
  // 30 times a minute); the close follows the notice's write, or a second at most.
  // closed: every live session whose admission no current operator key holds any more.
  function endStaleAdmissions() {
    for (const client of [...liveIds.values()]) {
      const s = sessions.get(client);
      if (s && s.by !== undefined && !closed.holds(s.by)) endWith(client, 'session_closed', 'the operator key that admitted this identity to this closed relay was rotated away from: log in again with an attestation by the operator\'s current key');
    }
  }
  function endWith(client, code, detail) {
    const close = () => { clearTimeout(t); try { client.close(); } catch {} };
    const t = setTimeout(close, 1000);
    t.unref?.();
    try { client.publish({ topic: NOTICE, payload: Buffer.from(JSON.stringify({ code, detail })), qos: 0, retain: false }, close); } catch { close(); }
  }
  // A login under the identity's current DID (a revoke's POST /check with the next key, or any login
  // after a rotation): its live session under another DID, a key it rotated away from (a thief's,
  // say), ends now instead of reading its mailboxes and writing as it until it disconnects.
  function endStale(session) {
    const old = liveIds.get(session.clientId), was = old && sessions.get(old);
    if (!was || was.did === undefined || was.did === session.current) return;
    detach(old);
    setImmediate(() => endWith(old, 'session_rotated', 'this identity logged in with a newer key: a session under a key its chain rotated away from ends'));
  }
  function authenticate(client, username, password, cb) {
    const prefix = prefixOfClient(client);
    void attempt({ username, clientId: client.id, clean: client.clean, password, prefix }, (o) => admit(client, prefix, o, cb));
  }
  // A login's outcome o for client (authenticate). A client whose socket closed while its proof of
  // work waited (detach ran) takes no seat: counted now, it would never be uncounted.
  function admit(client, prefix, o, cb) {
    if (o.ok && left.has(client)) return cb(Object.assign(new Error('closed'), { returnCode: 3, login: true }), false);
    if (!o.ok) {
      log(`refused ${prefix} ${o.check}`);
      stats?.count('login_refused', o.check);
      return cb(Object.assign(new Error(o.check), { returnCode: RETURN_CODE[o.check] ?? 4, login: true }), false);   // login: logged once, above
    }
    // The seat this login takes (seat): that session stops counting now and is closed.
    if (o.session.evict) { const victim = o.session.evict; detach(victim); setImmediate(() => endWith(victim, 'session_seat', 'this relay is full and an identity that has proven work took this session\'s seat: prove work (a new identity\'s first login does) or try again later')); }
    // A will is published after the session ends, outside any login: the relay keeps none.
    client._will = null;
    sessions.set(client, { account: o.session.account, clientId: o.session.clientId, did: o.session.current, prefix, ...(closed && { by: o.session.by ?? null }) });
    counted.set(client, prefix); live.set(prefix, (live.get(prefix) ?? 0) + 1); total++; liveIds.set(client.id, client);
    if (!o.session.durable) {
      const timer = setTimeout(() => endWith(client, 'session_unproven', `an identity that has proven no work stays ${unprovenSeconds} s: log in with a proof of work to stay`), unprovenSeconds * 1000);
      timer.unref();
      unproven.set(client, { prefix, timer });
    }
    // A closed relay's session ends with the attestation it was admitted by (a timer holds at most
    // 2^31 - 1 ms, ~24.8 days: closed then, the client logs in again and is checked again).
    if (Number.isSafeInteger(o.session.admitted)) {
      const timer = setTimeout(() => endWith(client, 'session_closed', 'this closed relay admitted the session until its operator attestation\'s end: log in again to be checked again'), Math.min(Math.max(0, o.session.admitted - clock()) * 1000, 2 ** 31 - 1));
      timer.unref();
      ending.set(client, timer);
    }
    log(`login ${prefix}`);
    stats?.count('logins'); stats?.sessions(total);
    cb(null, true);
  }

  // ---- HTTP (loopback; nginx fronts it and sends the client's address as X-Real-IP) ----
  const httpFail = (status, error) => Object.assign(new Error(error), { status });
  const httpPrefix = (req) => prefixOf(clientAddress(req));
  function challenge(url, prefix) {
    const d = url.searchParams.get('did') ?? '';
    if (!DID_RE.test(d)) throw httpFail(400, 'did: want ?did=did:sigelo:z… (your current DID, in full)');
    const now = clock();
    // Twice the login rate: a waiting client fetches a challenge per login, and every device behind one
    // address shares the count. Logged like a refused login (stats too), so a 429 shows in the journal.
    try { charge('challenge', prefix, now, 1, loginRate * 2, `more than ${loginRate * 2} challenges a minute from this network (challenges from every device behind this address count, retries included): wait a minute`); } catch (e) { log(`refused ${prefix} challenge_rate`); stats?.count('login_refused', 'challenge_rate'); throw Object.assign(httpFail(429, e.message), { retryAfter: e.retryAfter }); }
    // pow_bits: the difficulty a new identity must meet with this nonce (M4: by the network asking
    // and what it holds unredeemed, pow.mjs, which counts this one from now on); 0 = none asked (a
    // closed relay asks none: closed.mjs). A
    // policy answering anything else is the relay's fault: 500.
    // ?enrol=<hash>: a new identity holding a live enrolment code (park.mjs enrolGrace) is asked the base.
    // Whether a hash is parked is what it answers, so it is charged as a lookup first (no free oracle).
    const eh = url.searchParams.get('enrol');
    let enrol = false;
    if (eh !== null && park && !closed) {
      try { park.charge('lookup', prefix, now); } catch (e) { throw Object.assign(httpFail(429, e.detail ?? e.message), { retryAfter: e.retryAfter }); }
      enrol = park.enrolGrace(eh, now);
    }
    const network = networkOf(prefix), exp = nonceTime(now) + TTL, bits = closed ? 0 : policy.powBits?.({ network, exp, now, ...(enrol && { enrol: true }) }) ?? 0;
    if (!Number.isInteger(bits) || bits < 0 || bits > 64) throw new Error('policy.powBits: not a whole number of bits, 0 to 64');
    // pow: the function the proof is computed with and its cost (pow.mjs), so a client refuses one it
    // does not know rather than search in vain.
    return { challenge: loginBody(d, host, newNonce(d, exp, bits, network)), pow_bits: bits, ...(!closed && policy.powParams && { pow: policy.powParams }), ...(push && { push: PUSH_V, push_wake: 1 }), ...(turn && { turn: TURN_V }), ...(home && { home: HOME_V, ...(push && { home_seen: 1 }) }) };
  }
  // prefix: the login rate is already charged to it (before the body was read).
  async function check(body, prefix) {
    const keys = Object.keys(body);
    if (typeof body.username !== 'string' || typeof body.client_id !== 'string' || typeof body.password !== 'string'
      || (body.clean !== undefined && typeof body.clean !== 'boolean') || keys.some((k) => !['username', 'client_id', 'password', 'clean'].includes(k)))
      throw httpFail(400, 'want {username, client_id, password, clean?}: the CONNECT fields, password as the string sent');
    const password = Buffer.from(body.password, 'utf8');
    const seen = outcomes.get(outcomeKey(body.username, body.client_id, password));
    const o = seen && seen.exp > clock() ? seen : await attempt({ username: body.username, clientId: body.client_id, clean: body.clean ?? false, password, prefix, charged: true });
    if (o.check === 'internal') throw httpFail(503, o.detail);
    return o.ok ? { ok: true } : { ok: false, check: o.check, detail: o.detail };
  }

  const readBody = (req, max = MAX_BODY) => new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) return reject(httpFail(413, `body over ${max} bytes`));
    const parts = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > max) { reject(httpFail(413, `body over ${max} bytes`)); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
  const http = createServer(async (req, res) => {
    // after: a refusal's Retry-After, in seconds (charge, park.charge).
    const send = (status, v, after) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': 'application/json', ...(Number.isSafeInteger(after) && after > 0 && { 'retry-after': String(after) }) });
      res.end(JSON.stringify(v) + '\n');
    };
    try {
      if (badPath(req.url)) throw httpFail(400, 'a backslash in the path: not a path this relay serves');
      const url = new URL(req.url, 'http://relay');
      const route = `${req.method} ${url.pathname}`;
      if (route === 'GET /challenge') return send(200, challenge(url, httpPrefix(req)));
      // counts only (stats.mjs); the operator's view only without X-Real-IP, which nginx always sets.
      if (route === 'GET /stats' && stats) return send(200, stats.report({ operator: operatorView(req) }));
      // A phone's answer to its latest push wake (push.mjs ack): the token, base64url, nothing else. The same answer whatever
      // it was (no oracle); a token is the relay's 4-byte tag and 64 random bits, good once.
      if (route === 'POST /push/ack' && pushAck) {
        let b = Buffer.alloc(0);
        try { b = await readBody(req, ACK_BODY); } catch { /* past ACK_BODY: no token, the same answer */ }
        const t = b.toString('utf8').trim();
        if (/^[A-Za-z0-9_-]{16}$/.test(t)) pushAck(t);
        return send(200, { ok: true });
      }
      if (route === 'POST /licence' && policy.licence) { const r = await policy.licence({ prefix: httpPrefix(req), read: async () => parseBytes(await readBody(req)) }); return send(r.status, r.body); }   // M4: operator.mjs
      if (route === 'POST /check') {
        // The login rate first: reading and strictly parsing up to 256 KB is work too (~10 ms).
        const prefix = httpPrefix(req);
        try { chargeLogin(prefix, clock()); } catch (e) { return send(200, { ok: false, check: e.check, detail: e.detail }); }
        let body;
        try { body = parseBytes(await readBody(req)); } catch (e) { if (e.status) throw e; throw httpFail(400, `body is not strict JSON: ${e.message}`); }
        if (!isObject(body)) throw httpFail(400, 'body is not a JSON object');
        return send(200, await check(body, prefix));
      }
      // Short invite codes (park.mjs). The park brake first, before the body or the login.
      if (park && route === 'POST /park') {
        const prefix = httpPrefix(req);
        try { park.charge('park', prefix, clock()); } catch (e) { return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); }
        let body;
        try { body = parseBytes(await readBody(req)); } catch (e) { if (e.status) throw e; throw httpFail(400, `body is not strict JSON: ${e.message}`); }
        // cap: a public code's (park.mjs), optional.
        if (!isObject(body) || Object.keys(body).length !== PARK_FIELDS.length + (Object.hasOwn(body, 'cap') ? 1 : 0) + (Object.hasOwn(body, 'enrol') ? 1 : 0) || !PARK_FIELDS.every((k) => Object.hasOwn(body, k))
          || typeof body.username !== 'string' || typeof body.client_id !== 'string' || typeof body.password !== 'string') {
          throw httpFail(400, `want {${PARK_FIELDS.join(', ')}}: POST /check's login fields, then what to park`);
        }
        const o = await attempt({ username: body.username, clientId: body.client_id, clean: false, password: Buffer.from(body.password, 'utf8'), prefix });
        if (o.check === 'internal') throw httpFail(503, o.detail);
        if (!o.ok) return send(200, { ok: false, check: o.check, detail: o.detail });
        // Only an identity that has proven its work (allowance.mjs keep) parks: a fresh DID costs nothing.
        if (!o.session.durable) return send(200, { ok: false, check: 'pow', detail: 'a new identity parks after its first login with proof of work: run inbox, then invite again' });
        // park_taken says whether a hash is held: charged as a lookup, its network's and the relay-wide.
        try { park.charge('lookup', prefix, clock()); } catch (e) { return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); }
        try { return send(200, { ok: true, ...park.park(body, body.username, clock(), o.session.account, (t) => db.claim(t)) }); } catch (e) { if (!(e instanceof ParkError)) throw e; return send(200, { ok: false, check: e.check, detail: e.detail }); }
      }
      // Gift codes (gifts.mjs): the brake first, before the body or the login, as /park. Neither the
      // hash nor anything of the code is logged, nor quoted in a refusal.
      if (route === 'POST /gift' && policy.gift) {
        const prefix = httpPrefix(req);
        try { policy.gift.charge(prefix, clock()); } catch (e) { if (e.check !== 'rate') throw e; return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); }
        let body;
        try { body = parseBytes(await readBody(req)); } catch (e) { if (e.status) throw e; throw httpFail(400, `body is not strict JSON: ${e.message}`); }
        if (!isObject(body) || Object.keys(body).length !== GIFT_FIELDS.length || !GIFT_FIELDS.every((k) => typeof body[k] === 'string')) {
          throw httpFail(400, `want {${GIFT_FIELDS.join(', ')}}: POST /check's login fields, then the code's hash`);
        }
        const o = await attempt({ username: body.username, clientId: body.client_id, clean: false, password: Buffer.from(body.password, 'utf8'), prefix });
        if (o.check === 'internal') throw httpFail(503, o.detail);
        if (!o.ok) return send(200, { ok: false, check: o.check, detail: o.detail });
        // An identity with no proof of work has no account here to be an operator's.
        if (!o.session.durable) return send(200, { ok: false, check: 'pow', detail: 'a new identity redeems after its first login with proof of work: run inbox, then redeem again' });
        let r;
        try { r = policy.gift.redeem({ account: o.session.account, current: body.username, code_hash: body.code_hash }, clock()); } catch (e) {
          log(`gift bug ${e.name}`);
          throw httpFail(503, 'the relay failed: try again later');
        }
        return send(200, r);
      }
      if (park && req.method === 'GET' && url.pathname.startsWith('/park/')) {
        // A public code (park.mjs): its own brake, never spent; any other hash a lookup, as before.
        const pub = park.publicOf(url.pathname.slice('/park/'.length), clock());
        if (pub !== null) {
          try { park.charge('public', httpPrefix(req), clock()); } catch (e) { return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); }
          if (pub.gone) return send(404, { ok: false, check: 'park_unknown', detail: 'this public code was revoked by its owner, or has ended' });
          if (pub.paused) return send(409, { ok: false, check: 'public_paused', detail: 'this public code is paused by its owner: try again later' });
          return send(200, { ok: true, invite: pub.invite, public: true, exp: pub.exp });
        }
        try { park.charge('lookup', httpPrefix(req), clock()); } catch (e) { return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); }
        const asked = url.pathname.slice('/park/'.length), enrol = park.isEnrol(asked, clock()), by = park.answerBy?.(asked, clock()) ?? null, invite = park.fetch(asked, clock());
        if (invite === null) return send(404, { ok: false, check: 'park_unknown', detail: 'no code parked under this hash: mistyped, used, or expired (10 minutes unless its inviter chose up to an hour; an enrolment code up to a day)' });
        // answer_by: an answer to it after that time is refused (park.mjs, late answers), one taken before completes later.
        return send(200, { ok: true, invite, ...(enrol && { enrol: true }), ...(by !== null && { answer_by: by }), ...(park.isGroup?.(asked, clock()) && { group: true }) });
      }
      // Cancel a parked code (park.mjs): reaching the hash is a lookup, charged before the body or the
      // login; then the parker's login; a miss and another's entry answer the same 404.
      if (park && req.method === 'DELETE' && url.pathname.startsWith('/park/')) {
        const prefix = httpPrefix(req);
        try { park.charge('lookup', prefix, clock()); } catch (e) { return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); }
        let body;
        try { body = parseBytes(await readBody(req)); } catch (e) { if (e.status) throw e; throw httpFail(400, `body is not strict JSON: ${e.message}`); }
        if (!isObject(body) || Object.keys(body).length !== CANCEL_FIELDS.length || !CANCEL_FIELDS.every((k) => typeof body[k] === 'string')) {
          throw httpFail(400, `want {${CANCEL_FIELDS.join(', ')}}: POST /check's login fields, the hash in the path`);
        }
        const o = await attempt({ username: body.username, clientId: body.client_id, clean: false, password: Buffer.from(body.password, 'utf8'), prefix });
        if (o.check === 'internal') throw httpFail(503, o.detail);
        if (!o.ok) return send(200, { ok: false, check: o.check, detail: o.detail });
        if (park.cancel(url.pathname.slice('/park/'.length), o.session.account, clock())) return send(200, { ok: true });
        return send(404, { ok: false, check: 'park_unknown', detail: 'no code of yours parked under this hash: mistyped, or expired' });
      }
      // A public code's settings (park.mjs set): a lookup, then the parker's login; a miss and
      // another's code answer the same 404.
      if (park && req.method === 'POST' && url.pathname.startsWith('/park/')) {
        const prefix = httpPrefix(req);
        try { park.charge('lookup', prefix, clock()); } catch (e) { return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); }
        let body;
        try { body = parseBytes(await readBody(req)); } catch (e) { if (e.status) throw e; throw httpFail(400, `body is not strict JSON: ${e.message}`); }
        const keys = isObject(body) ? Object.keys(body) : [];
        if (!isObject(body) || !SET_FIELDS.every((k) => typeof body[k] === 'string') || !keys.every((k) => SET_FIELDS.includes(k) || SET_OPTIONAL.includes(k)) || keys.length === SET_FIELDS.length) {
          throw httpFail(400, `want {${SET_FIELDS.join(', ')}, paused?, cap?}: POST /check's login fields, then at least one setting`);
        }
        const o = await attempt({ username: body.username, clientId: body.client_id, clean: false, password: Buffer.from(body.password, 'utf8'), prefix });
        if (o.check === 'internal') throw httpFail(503, o.detail);
        if (!o.ok) return send(200, { ok: false, check: o.check, detail: o.detail });
        let r;
        try { r = park.set(url.pathname.slice('/park/'.length), o.session.account, { paused: body.paused, cap: body.cap }, clock()); } catch (e) { if (!(e instanceof ParkError)) throw e; return send(200, { ok: false, check: e.check, detail: e.detail }); }
        if (r === null) return send(404, { ok: false, check: 'park_unknown', detail: 'no public code of yours under this hash: mistyped, revoked, or ended' });
        return send(200, { ok: true, ...r });
      }
      // A supergroup's name card, the listed ones (home.mjs): public by design, on the public-code brake.
      if (home && req.method === 'GET' && (url.pathname === '/groups' || url.pathname.startsWith('/group/'))) {
        if (park) { try { park.charge('public', httpPrefix(req), clock()); } catch (e) { return send(429, { ok: false, check: e.check, detail: e.detail }, e.retryAfter); } }
        if (url.pathname === '/groups') return send(200, { ok: true, groups: home.listing(clock(), url.searchParams.get('after') ?? '') });
        let asked = '';
        try { asked = decodeURIComponent(url.pathname.slice('/group/'.length)); } catch {}
        const c = home.card(asked, clock());
        if (c === null) return send(404, { ok: false, check: 'home_name', detail: 'no group has this name here, or its slot ended' });
        return send(200, { ok: true, ...c });
      }
      // The market's pointers (listings.mjs): its brakes, then the body and the login, there.
      if (market && (url.pathname === '/listings' || url.pathname.startsWith('/listings/'))) {
        const prefix = httpPrefix(req);
        return await market.http(req, url, {
          send, prefix,
          body: async () => { try { return parseBytes(await readBody(req)); } catch (e) { if (e.status) throw e; throw httpFail(400, `body is not strict JSON: ${e.message}`); } },
          login: async (b) => {
            const o = await attempt({ username: b.username, clientId: b.client_id, clean: false, password: Buffer.from(b.password, 'utf8'), prefix });
            if (o.check === 'internal') throw httpFail(503, o.detail);
            return o;
          },
        });
      }
      // GIF search (gifs.mjs): its brakes and the provider there; the answer streamed for a loop. Its ticket comes from a
      // login with POST /check's fields, as /park's (attempt): gifs.mjs reads the body only after its own brake.
      if (gifs && (url.pathname === '/gifs' || url.pathname.startsWith('/gifs/'))) {
        const prefix = httpPrefix(req);
        return await gifs.http(req, res, url, {
          send, prefix,
          body: async () => { try { return parseBytes(await readBody(req)); } catch (e) { if (e.status) throw e; throw httpFail(400, `body is not strict JSON: ${e.message}`); } },
          login: async (b) => {
            const o = await attempt({ username: b.username, clientId: b.client_id, clean: false, password: Buffer.from(b.password, 'utf8'), prefix });
            if (o.check === 'internal') throw httpFail(503, o.detail);
            return o;
          },
        });
      }
      // MQTT over WebSocket is an upgrade (server.mjs); a plain request gets here.
      if (url.pathname === WS_PATH) throw httpFail(426, 'MQTT over WebSocket: send a WebSocket upgrade with subprotocol mqtt');
      throw httpFail(['/challenge', '/check', '/park'].includes(url.pathname) || (policy.gift && url.pathname === '/gift') ? 405 : 404, `no ${req.method} ${url.pathname}: GET /challenge?did=…, POST /check${park ? ', POST /park, GET /park/<hash>, POST /park/<hash>, DELETE /park/<hash>' : ''}`);
    } catch (e) {
      if (!e.status) log(`http bug ${e.name}`);
      send(e.status ?? 500, { error: e.status ? e.message : 'internal error' }, e.retryAfter);
    }
  });
  // world/server.mjs's timeouts: a slow client must not hold a connection open.
  http.requestTimeout = 20000;
  http.headersTimeout = 10000;
  http.keepAliveTimeout = 5000;

  return { http, authenticate, attach, detach, prefixOf: prefixOfClient, sessionOf: (client) => sessions.get(client), login: attempt, sessions: () => total };
}
