// SPDX-License-Identifier: AGPL-3.0-only
// The handover, contract sigelo-handover/1 (design/did-reuse.md; apps/agent/ENROL.md "Retire, reuse"): a worker the
// operator retires while it still runs gives its carrier state (contacts, sessions, prekeys, what waits in its inbox,
// the attestations it holds, its inbox log) to its operator, end to end, and stops acting as its DID. The operator
// keeps it sealed until the same DID is placed again (Reuse): the new copy gets it inside the enrolment grant
// (enrol.mjs identityMessage `handover`) and starts with the old one's contacts. A label between own identities, as
// sigelo-device/1 is: no protocol object changes (SPEC §7 rotations and the §9 verifier see what they always saw).
//
// Messages (label HANDOVER_LABEL, sent only with carrier.mjs HANDOVER_SEND; the carrier keeps them apart, takeHandovers):
//   operator → worker   { v, typ: "ask", id, worker, original }                 id: 16 random bytes, hex
//   worker → operator   { v, typ: "snapshot", id, snapshot: { body, sig } }     the snapshot, signed by the worker's key
//   worker → operator   { v, typ: "refused", id, worker, check, detail }        no snapshot (too large, not its operator…)
// The snapshot body:
//   { v, typ: "snapshot", id, worker, original, signer, iat, data }
//   data = base64(deflate-raw(JCS(files))), files = { contacts, carrier, attestations, log? }: the texts of the contact
//   store, the carrier state and the inbox log as they were at the handover, and JSON { attestations, issuers, bindings }
//   of the identity file without its operator attestation. sig = the signer's signature over body (SPEC §3 domain
//   prefix, kdf.mjs signAs): signer is the worker's current DID; a key of the chain of worker i only.
//
// Who checks what:
//   the worker answers only an ask from its operator (a contact holding the DID that issued its operator attestation)
//     for its own original DID and worker index; then carrier.handOver: the files read, the outboxes to other contacts
//     emptied, the state marked handed_over, the snapshot sent; only a send the relay holds counts (else nothing changed).
//   the operator keeps only a snapshot for an ask it made (same id, worker, original), from the contact holding that
//     worker's original DID, signed by a key of worker i's chain (derived here from K); sealed at rest (below).
//   the new worker (enrol.mjs checkIdentity) takes the snapshot only inside a grant it takes (from the operator it
//     enrolled with), for the grant's worker index and original DID, signed by a key of the granted chain, no newer than
//     the clock allows and no older than KEEP_S; its contact store and carrier state must be those of that original DID
//     (self), every attestation one about it (sub): anything else refuses the snapshot, never the identity.
//
// Kept (the operator, x.handover.json beside its identity, 0600, under its own lock):
//   { v, workers: { "<i>": { id, original, n, asked, exp, sealed?, at?, refused? } } }
//   sealed = base64(SGH1 ‖ nonce(24) ‖ XChaCha20-Poly1305(key, nonce, aad = the 28 bytes before ‖ "worker <i>").encrypt(JCS({ body, sig })))
//   key = HKDF-SHA256(K_j, salt "sigelo-handover/1", info "worker <i>", 32): whoever opens it could derive worker i's key
//   anyway. An ask waits ASK_S (7 days); a snapshot is kept KEEP_S (90 days) and goes at the placement that used it,
//   at Revoke, or at a new ask.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, did as didOf, parse, verifySig } from 'sigelo';
import { HANDOVER_LABEL, HANDOVER_SEND, V as CARRIER_V } from './carrier.mjs';
import { V as STORE_V } from './invite.mjs';
import { MsgError, checkNow, fail, signAs } from './kdf.mjs';
import { OPERATOR_CTX } from './store.mjs';
import { platform as nodePlatform } from './platform-node.mjs';

export const HANDOVER_V = 'sigelo-handover/1';
export { HANDOVER_LABEL };
export const DAY = 86400, ASK_S = 7 * DAY, KEEP_S = 90 * DAY, SKEW = 300;
// The snapshot's data, base64: inside one message, the grant beside it (envelope.mjs MAX_ENVELOPE is 1 MiB).
export const DATA_MAX = 640 * 1024;
// What the data may inflate to (the inbox log alone is up to 4 MiB).
const PLAIN_MAX = 16 * 1024 * 1024;
const SEAL_MAGIC = 'SGH1', SEAL_HEAD = 28;
const ID = /^[0-9a-f]{32}$/, CHECK = /^[a-z][a-z0-9_]{0,39}$/;
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const builtin = (name) => { try { return globalThis.process?.getBuiltinModule?.(name) ?? null; } catch { return null; } };
const zlib = builtin('node:zlib');
const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
const goodDid = (d) => typeof d === 'string' && /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]+$/.test(d);
const goodIndex = (i) => Number.isSafeInteger(i) && i >= 0;
const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 300);

// ---------------------------------------------------------------- the messages

export const askMessage = ({ id, worker, original }) => ({ v: HANDOVER_V, typ: 'ask', id, worker, original });
export const refusedMessage = ({ id, worker, check, detail }) => ({ v: HANDOVER_V, typ: 'refused', id, worker, check, detail: clean(detail) });
/** A handover message's content, checked for its shape: { typ, id, … }, or null for anything else. */
export function readMessage(c) {
  if (!isObject(c) || c.v !== HANDOVER_V || typeof c.id !== 'string' || !ID.test(c.id)) return null;
  if (c.typ === 'ask' && goodIndex(c.worker) && goodDid(c.original) && Object.keys(c).length === 5) return { typ: 'ask', id: c.id, worker: c.worker, original: c.original };
  if (c.typ === 'refused' && goodIndex(c.worker) && typeof c.check === 'string' && CHECK.test(c.check) && typeof c.detail === 'string') return { typ: 'refused', id: c.id, worker: c.worker, check: c.check, detail: clean(c.detail) };
  if (c.typ === 'snapshot' && isObject(c.snapshot)) return { typ: 'snapshot', id: c.id, snapshot: c.snapshot };
  return null;
}

// ---------------------------------------------------------------- the snapshot

/** The snapshot's shape (no signature check): its body, or a MsgError handover_snapshot. */
function shapeOf(s) {
  if (!isObject(s) || Object.keys(s).sort().join() !== 'body,sig' || typeof s.sig !== 'string' || !isObject(s.body)) fail('handover_snapshot', 'a snapshot is exactly { body, sig }');
  const b = s.body, keys = ['data', 'iat', 'id', 'original', 'signer', 'typ', 'v', 'worker'];
  if (Object.keys(b).sort().join() !== keys.join()) fail('handover_snapshot', `a snapshot body is exactly {${keys.join(', ')}}`);
  if (b.v !== HANDOVER_V || b.typ !== 'snapshot' || !ID.test(String(b.id)) || !goodIndex(b.worker) || !goodDid(b.original) || !goodDid(b.signer) || !Number.isSafeInteger(b.iat) || typeof b.data !== 'string') fail('handover_snapshot', `not a ${HANDOVER_V} snapshot`);
  if (b.data.length > DATA_MAX) fail('handover_too_large', `the snapshot is ${b.data.length} bytes of base64, more than ${DATA_MAX}`);
  return b;
}

/**
 * The checks every holder of a snapshot makes (the operator at its arrival, the new worker in its grant): for worker
 * `worker` and DID `original`, signed by the key of one of `geneses` (worker i's chain, as the checker derives or holds
 * it), iat not in the future, not older than KEEP_S. id: when given, the ask it answers. → the body.
 */
export function checkSnapshot(s, { worker, original, geneses, now, id }) {
  checkNow(now);
  const b = shapeOf(s);
  if (id !== undefined && b.id !== id) fail('handover_id', 'a snapshot for another handover than the one asked: not taken');
  if (b.worker !== worker) fail('handover_index', `a snapshot of worker ${b.worker}, not of worker ${worker}: not taken`);
  if (b.original !== original) fail('handover_did', `a snapshot of ${b.original}, not of ${original}: not taken`);
  const g = (geneses ?? []).find((x) => didOf(x) === b.signer);
  if (!g) fail('handover_signer', `signed by ${b.signer}, no key of worker ${worker}'s chain: not taken`);
  if (!verifySig(g.key, b, s.sig)) fail('handover_sig', 'the snapshot\'s signature does not verify: not taken');
  if (b.iat > now + SKEW) fail('handover_time', 'the snapshot is dated in the future: check both clocks (date -u)');
  if (b.iat < now - KEEP_S) fail('handover_stale', `the snapshot is more than ${KEEP_S / DAY} days old: not taken`);
  return b;
}

/**
 * The files of a snapshot body (the new worker, Node): inflated and checked. The contact store and the carrier state
 * must be those of `original` (their `self`): a snapshot that carries another identity's contacts is refused
 * (handover_smuggle); each attestation must be about `original` (sub), the rest dropped. → { contacts, carrier, log,
 * attestations, issuers, bindings } (contacts and carrier as text, as written).
 */
export function filesOf(b, { original }) {
  if (!zlib) fail('platform', 'a handover snapshot is opened by sigelo-agent (Node)');
  let f;
  try { f = parse(UTF8.decode(zlib.inflateRawSync(unb64(b.data), { maxOutputLength: PLAIN_MAX }))); } catch (e) { fail('handover_snapshot', `the snapshot's data does not read (${e.message})`); }
  if (!isObject(f) || typeof f.contacts !== 'string' || typeof f.carrier !== 'string' || typeof f.attestations !== 'string' || (f.log !== undefined && typeof f.log !== 'string')
    || Object.keys(f).some((k) => !['contacts', 'carrier', 'attestations', 'log'].includes(k))) fail('handover_snapshot', 'its files are exactly { contacts, carrier, attestations, log? }, texts');
  let store, state, at;
  try { store = JSON.parse(f.contacts); state = JSON.parse(f.carrier); at = JSON.parse(f.attestations); } catch (e) { fail('handover_snapshot', `a file of the snapshot does not parse (${e.message})`); }
  if (!isObject(store) || store.self !== original || !isObject(store.contacts)) fail('handover_smuggle', `its contacts are not those of ${original}: not taken`);
  if (!isObject(state) || state.self !== original) fail('handover_smuggle', `its carrier state is not that of ${original}: not taken`);
  if (!isObject(at) || !Array.isArray(at.attestations) || !Array.isArray(at.issuers)) fail('handover_snapshot', 'attestations: { attestations, issuers, bindings? }');
  const attestations = at.attestations.filter((a) => isObject(a?.body) && a.body.sub === original && a.body.ctx !== OPERATOR_CTX);
  return { contacts: f.contacts, carrier: f.carrier, log: f.log ?? null, attestations, issuers: at.issuers.filter(isObject), bindings: Array.isArray(at.bindings) ? at.bindings.filter(isObject) : [] };
}

/**
 * The worker: the snapshot of the files given (carrier.handOver's build), signed with sign (the identity's, kdf.mjs
 * signAs). identity: the identity file's { attestations, issuers, bindings }; its operator attestation is left out (the
 * new copy gets its own). The inbox log goes when it fits; never past DATA_MAX (handover_too_large). → { body, sig }.
 */
export function makeSnapshot({ id, worker, original, signer, now, files, identity, sign }) {
  if (!zlib) fail('platform', 'a handover snapshot is made by sigelo-agent (Node)');
  const atts = { attestations: (identity.attestations ?? []).filter((a) => a?.body?.ctx !== OPERATOR_CTX), issuers: identity.issuers ?? [], bindings: identity.bindings ?? [] };
  const pack = (withLog) => b64(new Uint8Array(zlib.deflateRawSync(utf8ToBytes(canonicalize({ contacts: files.store ?? JSON.stringify({ v: STORE_V, self: original, invites: {}, accepts: {}, contacts: {} }),
    carrier: files.state ?? JSON.stringify({ v: CARRIER_V, self: original, relays: {}, peers: {}, pending: [], inbox: [], events: [], dropped: {}, failing: {}, answered: {} }), attestations: JSON.stringify(atts), ...(withLog && files.log !== null && files.log !== undefined && { log: files.log }) })), { level: 9 })));
  let data = pack(true);
  if (data.length > DATA_MAX) data = pack(false);
  if (data.length > DATA_MAX) fail('handover_too_large', `this agent's state is ${data.length} bytes packed, more than a handover carries (${DATA_MAX}): its contacts must pair again`);
  const body = { v: HANDOVER_V, typ: 'snapshot', id, worker, original, signer, iat: now, data };
  return { body, sig: sign(body) };
}

/**
 * The contact store and carrier state (parsed) without this identity's own nodes (a cluster worker's, agent seats:
 * design/agent-seats.md §3, "not part of the handover"): the DIDs in `nodes` (its device list's), those it mirrors to and
 * those that sent it device messages; their contacts, sessions, presence and frames, the mirror and the device messages.
 * Changed in place. → how many contacts went.
 */
export function withoutNodes(store, state, nodes = []) {
  const ns = new Set([...nodes, ...(state?.mirror?.to ?? []), ...(Array.isArray(state?.devices) ? state.devices.flatMap((m) => [m?.from, m?.current_did]) : [])].filter((d) => typeof d === 'string'));
  let n = 0;
  for (const [d, c] of Object.entries(store?.contacts ?? {})) if (ns.has(d) || (c?.chain ?? []).some((x) => ns.has(x))) { ns.add(d); delete store.contacts[d]; n++; }
  if (isObject(state)) {
    for (const d of ns) { if (state.peers) delete state.peers[d]; if (state.presence) delete state.presence[d]; }
    if (Array.isArray(state.pending)) state.pending = state.pending.filter((p) => !ns.has(p?.peer));
    delete state.mirror;
    delete state.devices;
  }
  return n;
}

/**
 * The worker: each ask taken from the carrier (takeHandovers) answered. Only from its operator (operators: the DIDs
 * that issued its operator attestations; the asking contact holds one in its chain), for its own original DID and,
 * when known, its worker index: then carrier.handOver, and this copy stops. nodes: a cluster worker's node DIDs (its
 * device list's), left out of the snapshot. Refused: told why (typ refused), nothing
 * changes. Other handover messages are no worker's business: dropped. → { handed: { to, id } | null, refused: [{ check, detail }] }.
 */
// The files as they go in a snapshot: without the nodes (withoutNodes); a file that does not parse goes as it is.
function ownFiles(files, nodes) {
  if (files.store === null || files.state === null) return files;
  try {
    const store = JSON.parse(files.store), state = JSON.parse(files.state);
    withoutNodes(store, state, nodes);
    return { ...files, store: JSON.stringify(store), state: JSON.stringify(state) };
  } catch { return files; }
}

export async function answer({ carrier, identity, worker = null, nodes = [] }) {
  const msgs = carrier.takeHandovers(), out = { handed: null, refused: [] };
  if (msgs.length === 0) return out;
  const id = carrier.identity(), b = id.bundle, chain = [b.genesis, ...(b.rotations ?? []).map((r) => r.next_genesis)], original = didOf(b.genesis), signer = didOf(chain.at(-1));
  const operators = new Set((identity?.attestations ?? b.attestations ?? []).filter((a) => a?.body?.ctx === OPERATOR_CTX).map((a) => a.body.iss));
  const cs = carrier.contacts().contacts;
  for (const m of msgs) {
    const x = readMessage(m.content);
    if (!x || x.typ !== 'ask' || out.handed) continue;
    const c = cs.find((y) => y.did === m.from && !y.revoked);
    if (!c || !c.chain.some((d) => operators.has(d))) { out.refused.push({ check: 'handover_from', detail: `an ask from ${m.name ?? m.from}, not this agent's operator: ignored` }); continue; }
    const no = async (check, detail) => {
      out.refused.push({ check, detail });
      try { await carrier.send(m.from, refusedMessage({ id: x.id, worker: x.worker, check, detail }), { label: HANDOVER_LABEL, internal: HANDOVER_SEND }); } catch {}
    };
    if (x.original !== original) { await no('handover_did', `this agent is ${original}, not ${x.original}`); continue; }
    if (worker !== null && x.worker !== worker) { await no('handover_index', `this agent is worker ${worker}, not worker ${x.worker}`); continue; }
    try {
      const r = await carrier.handOver({ to: m.from, id: x.id, build: (files, { now, me }) => ({ v: HANDOVER_V, typ: 'snapshot', id: x.id,
        snapshot: makeSnapshot({ id: x.id, worker: x.worker, original, signer: me.current_did ?? signer, now, files: ownFiles(files, nodes), identity: identity ?? b, sign: (body) => signAs(id, body) }) }) });
      out.handed = { to: r.to, id: x.id };
    } catch (e) {
      // The key's holder refused to sign the snapshot (a key agent: KEYS.md): told as key_agent, never left "asked".
      if (!(e instanceof MsgError)) {
        if (typeof e?.check !== 'string') throw e;
        await no('key_agent', `the key's holder did not sign the snapshot (${e.message}): its contacts must pair again, or let it sign sigelo-handover/1 snapshots`);
        continue;
      }
      // Unsent: the operator told so too (queued: it goes at the next connection), so a snapshot the relay took after all
      // without saying so (no acknowledgement) is let go there and never placed beside this live copy (take).
      await no(e.check, e.message.replace(/^[a-z_]+: /, ''));
    }
  }
  return out;
}

// ---------------------------------------------------------------- the operator: asks, and what it keeps

/** The kept file beside an identity file: x.json → x.handover.json. */
export const keptPath = (identityFile) => identityFile.replace(/\.json$/, '') + '.handover.json';

/** Load, purge what ran out, change (fn), save: under the file's lock (platform: the carrier's). → fn's result. */
export function kept(file, now, fn = () => undefined, platform = nodePlatform) {
  checkNow(now);
  return platform.transact(file, () => {
    let s = { v: HANDOVER_V, workers: {} };
    const raw = platform.files.read(file);
    if (raw !== null) {
      try { s = JSON.parse(new TextDecoder().decode(raw)); } catch (e) { fail('handover_file', `${file} does not parse (${e.message}): delete it to drop the kept handovers`); }
      if (s?.v !== HANDOVER_V || !isObject(s.workers)) fail('handover_file', `${file} is not a ${HANDOVER_V} file: delete it to drop the kept handovers`);
    }
    const before = canonicalize(s);
    for (const [i, e] of Object.entries(s.workers)) if (!(e.exp > now)) delete s.workers[i];
    const out = fn(s);
    if (canonicalize(s) !== before) platform.files.write(file, utf8ToBytes(JSON.stringify(s, null, 2)));
    return out;
  }, 'sigelo');
}

const sealKey = (K, i) => {
  if (!(K instanceof Uint8Array) || K.length !== 32) fail('keeper', 'the keeper root: 32 bytes');
  return hkdf(sha256, K, utf8ToBytes(HANDOVER_V), utf8ToBytes(`worker ${i}`), 32);
};
/** A snapshot sealed at rest under K for worker i (the header's "Kept"). → base64. */
export function seal(snapshot, K, i, nonce = randomBytes(24)) {
  const key = sealKey(K, i), h = new Uint8Array(SEAL_HEAD);
  try {
    h.set(utf8ToBytes(SEAL_MAGIC), 0); h.set(nonce, 4);
    const aad = new Uint8Array([...h, ...utf8ToBytes(`worker ${i}`)]);
    const ct = xchacha20poly1305(key, nonce, aad).encrypt(utf8ToBytes(canonicalize(snapshot)));
    const out = new Uint8Array(SEAL_HEAD + ct.length);
    out.set(h); out.set(ct, SEAL_HEAD);
    return b64(out);
  } finally { key.fill(0); }
}
/** A sealed snapshot opened with K for worker i: → { body, sig }. handover_sealed: not this keeper's, or another worker's. */
export function open(sealed, K, i) {
  let c;
  try { c = unb64(sealed); } catch { fail('handover_sealed', 'not base64'); }
  if (c.length < SEAL_HEAD + 16 || new TextDecoder().decode(c.subarray(0, 4)) !== SEAL_MAGIC) fail('handover_sealed', `not a ${SEAL_MAGIC} sealed snapshot`);
  const key = sealKey(K, i);
  try {
    const aad = new Uint8Array([...c.subarray(0, SEAL_HEAD), ...utf8ToBytes(`worker ${i}`)]);
    let plain;
    try { plain = xchacha20poly1305(key, c.slice(4, SEAL_HEAD), aad).decrypt(c.subarray(SEAL_HEAD)); } catch { fail('handover_sealed', `this keeper root does not open it for worker ${i} (another keeper or worker, or changed)`); }
    return parse(UTF8.decode(plain));
  } finally { key.fill(0); }
}

/**
 * The operator asks worker i (its live contact `to`) for its handover: kept as the one ask of worker i (a snapshot kept
 * for it before is let go: a new one replaces it). → { id, status } (the send's), or throws the send's refusal.
 */
export async function ask({ carrier, file, i, n, original, to }) {
  const now = checkNow(carrier.clock()), id = bytesToHex(randomBytes(16)), platform = carrier.platform ?? nodePlatform;
  const r = await carrier.send(to, askMessage({ id, worker: i, original }), { label: HANDOVER_LABEL, internal: HANDOVER_SEND });
  kept(file, now, (s) => { s.workers[String(i)] = { id, original, n, asked: now, exp: now + ASK_S }; }, platform);
  return { id, status: r.status };
}

/**
 * The operator: the handover messages taken from the carrier (or msgs), each matched with its ask. A snapshot is
 * checked (checkSnapshot, against worker i's chain from geneses(i, n)) and sealed under K; a refusal kept with its
 * reason. Anything else (no ask, another id, another sender) is dropped and counted. → { ready: [i], refused: [{ worker,
 * check, detail }], dropped: [{ from, check, detail }] }.
 */
export function take({ carrier, file, K, geneses, msgs }) {
  const platform = carrier.platform ?? nodePlatform, now = checkNow(carrier.clock()), out = { ready: [], refused: [], dropped: [] };
  for (const m of msgs ?? carrier.takeHandovers()) {
    const x = readMessage(m.content);
    if (!x || x.typ === 'ask') { out.dropped.push({ from: m.from, check: 'handover_message', detail: 'not a snapshot or a refusal' }); continue; }
    // A refusal counts for a snapshot already kept too (handover_unsent: the worker went on, so that snapshot must go).
    const hit = kept(file, now, (s) => Object.entries(s.workers).find(([, e]) => e.id === x.id && (!e.sealed || (x.typ === 'refused' && x.check === 'handover_unsent'))) ?? null, platform);
    if (!hit) { out.dropped.push({ from: m.from, check: 'handover_id', detail: 'a handover nobody asked for (or one asked again since): not taken' }); continue; }
    const [k, e] = hit, i = Number(k);
    if (m.from !== e.original) { out.dropped.push({ from: m.from, check: 'handover_from', detail: `a handover for worker ${i} from ${m.name ?? m.from}, not from the worker: not taken` }); continue; }
    if (x.typ === 'refused') {
      kept(file, now, (s) => { const w = s.workers[k]; if (w?.id === x.id) { delete w.sealed; delete w.at; Object.assign(w, { refused: { check: x.check, detail: x.detail }, exp: now + ASK_S }); } }, platform);
      out.refused.push({ worker: i, check: x.check, detail: x.detail });
      continue;
    }
    try {
      checkSnapshot(x.snapshot, { worker: i, original: e.original, geneses: geneses(i, e.n), now, id: e.id });
    } catch (err) {
      if (!(err instanceof MsgError)) throw err;
      out.dropped.push({ from: m.from, check: err.check, detail: err.message });
      continue;
    }
    const sealed = seal(x.snapshot, K, i);
    kept(file, now, (s) => { if (s.workers[k]?.id === x.id) Object.assign(s.workers[k], { sealed, at: now, exp: now + KEEP_S }); }, platform);
    out.ready.push(i);
  }
  return out;
}

/** What is kept for worker i: 'ready' (a sealed snapshot), 'asked' (waiting for it), or 'none'; with the entry. */
export function stateOf(file, i, now, platform = nodePlatform) {
  const e = kept(file, now, (s) => s.workers[String(i)] ?? null, platform);
  return { state: e?.sealed ? 'ready' : e && !e.refused ? 'asked' : 'none', entry: e };
}
/** Worker i's entry let go (placed with it, revoked, no handover wanted). */
export const drop = (file, i, now, platform = nodePlatform) => kept(file, now, (s) => { delete s.workers[String(i)]; }, platform);

// ---------------------------------------------------------------- the new worker: the files written

/**
 * The new worker writes what came (filesOf) beside its identity, before any carrier runs on it: the contact store and
 * the carrier state without the operator (it pairs again through the grant's invite) and without the old copy's nodes
 * (withoutNodes: a cluster's nodes are added again), the inbox log, and the
 * attestations it held added to the identity (the caller saves it). paths: carrier.mjs pathsFor(identity file).
 * → { contacts: n, attestations: n }.
 */
export function importFiles({ files, paths, operator, platform = nodePlatform }) {
  const store = JSON.parse(files.contacts), state = JSON.parse(files.carrier);
  const ops = new Set(operator ? [operator] : []);
  for (const [d, c] of Object.entries(store.contacts ?? {})) if (ops.has(d) || (c?.chain ?? []).some((x) => ops.has(x))) { ops.add(d); delete store.contacts[d]; }
  for (const d of ops) { if (state.peers) delete state.peers[d]; if (state.presence) delete state.presence[d]; }
  withoutNodes(store, state);
  delete state.handed_over;
  state.handovers = [];
  platform.files.write(paths.store, utf8ToBytes(JSON.stringify(store)));
  platform.files.write(paths.state, utf8ToBytes(JSON.stringify(state)));
  if (files.log !== null && paths.log) platform.files.write(paths.log, utf8ToBytes(files.log));
  return { contacts: Object.values(store.contacts ?? {}).filter((c) => !c?.revoked).length, attestations: files.attestations.length };
}
