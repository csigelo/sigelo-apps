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
// The snapshot body, inline (packed at most DATA_MAX of base64):
//   { v, typ: "snapshot", id, worker, original, signer, iat, data }
//   data = base64(deflate-raw(JCS(files))), files = { contacts, carrier, attestations, log?, spool?, host? }: the texts of
//   the contact store, the carrier state and the inbox log as they were at the handover, JSON { attestations, issuers,
//   bindings } of the identity file without its operator attestation; spool: { "<name>.json": text } the messages its
//   watch or host spooled and nobody took yet; host: { session?, settings?, folder?, linked?, transcript? } the host's
//   own files beside its spool (the conversation's id and what it ran with, the app's settings, the work folder, the link
//   notices told) and the conversation's transcript when it is at most TRANSCRIPT_MAX (sigelo-agent-handover.ts reads
//   them). sig = the signer's signature over body (SPEC §3 domain prefix, kdf.mjs signAs): signer is the worker's current
//   DID; a key of the chain of worker i only.
// Larger, in parts (sigelo-file/0 files, each at most PART_MAX, all at most TOTAL_MAX):
//   { v, typ: "snapshot", id, worker, original, signer, iat, key, size, sha256, parts: [{ sha256, size }] }
//   whole = nonce(24) ‖ XChaCha20-Poly1305(key, nonce, aad "sigelo-handover/1 parts\n<id>\n<worker>").encrypt(deflate-raw(JCS(files)))
//   cut into parts in order; key: 32 random bytes, base64, known only inside the signed body (which travels end to end
//   and is kept sealed under K): the parts are ciphertext wherever they lie (the relay, a files folder, the kept parts).
//   Each part goes as a file before the message that names it (carrier.handOver withParts; enrol.mjs sendIdentity); the
//   reader finds each by its hash, checks every part's and the whole's hash and size, then opens it (filesOf).
//   Past TOTAL_MAX: the transcript left out, then the inbox log; still past it, refused (handover_too_large).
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
//   { v, workers: { "<i>": { id, original, n, asked, exp, sealed?, at?, refused?, parts?, waiting? } }, held?: { "<sha256>": exp } }
//   parts: the hashes of a large snapshot's parts, kept as they came (ciphertext) in x.handover.parts/<sha256>; a part
//   is deleted once no entry names it and no hold keeps it (held: a Reuse moved its entry into a pending enrolment,
//   which sends them: kept HOLD_S more). waiting: a large snapshot sealed whose parts had not all come; taken at a later
//   take once they have (it waits as the ask does).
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
import { OPERATOR_CTX, operatorsOfBundle } from './store.mjs';
import { MAX_FILE } from './file.mjs';
import { platform as nodePlatform } from './platform-node.mjs';

export const HANDOVER_V = 'sigelo-handover/1';
export { HANDOVER_LABEL };
export const DAY = 86400, ASK_S = 7 * DAY, KEEP_S = 90 * DAY, SKEW = 300, HOLD_S = DAY + 3600;
// The snapshot's data, base64: inside one message, the grant beside it (envelope.mjs MAX_ENVELOPE is 1 MiB).
export const DATA_MAX = 640 * 1024;
// Larger: in parts of at most PART_MAX (a sigelo-file/0 file's most), at most TOTAL_MAX in all (PARTS_MAX parts: as many
// files as a contact may have arriving at once, carrier.mjs FILES_OPEN).
export const PART_MAX = MAX_FILE, TOTAL_MAX = 64 * 1024 * 1024, PARTS_MAX = TOTAL_MAX / PART_MAX;
// What the data may inflate to.
const PLAIN_MAX = 512 * 1024 * 1024;
const MIB = (n) => `${(n / 1048576).toFixed(1)} MiB`;
// A spooled message's file name (watch: <msg id>.json, a group's <16 hex>.<16 hex>.json), and the host's own files.
export const SPOOL_NAME = /^[0-9A-Za-z][0-9A-Za-z._-]{0,127}\.json$/;
export const HOST_FILES = ['session', 'settings', 'folder', 'linked', 'transcript'];
const HEX64 = /^[0-9a-f]{64}$/;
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
const INLINE_KEYS = ['data', 'iat', 'id', 'original', 'signer', 'typ', 'v', 'worker'];
const PARTS_KEYS = ['iat', 'id', 'key', 'original', 'parts', 'sha256', 'signer', 'size', 'typ', 'v', 'worker'];
/** Whether a snapshot body names parts (a large one) rather than carrying its data. */
export const hasParts = (b) => isObject(b) && Array.isArray(b.parts);
function shapeOf(s) {
  if (!isObject(s) || Object.keys(s).sort().join() !== 'body,sig' || typeof s.sig !== 'string' || !isObject(s.body)) fail('handover_snapshot', 'a snapshot is exactly { body, sig }');
  const b = s.body, keys = hasParts(b) ? PARTS_KEYS : INLINE_KEYS;
  if (Object.keys(b).sort().join() !== keys.join()) fail('handover_snapshot', `a snapshot body is exactly {${keys.join(', ')}}`);
  if (b.v !== HANDOVER_V || b.typ !== 'snapshot' || !ID.test(String(b.id)) || !goodIndex(b.worker) || !goodDid(b.original) || !goodDid(b.signer) || !Number.isSafeInteger(b.iat)) fail('handover_snapshot', `not a ${HANDOVER_V} snapshot`);
  if (!hasParts(b)) {
    if (typeof b.data !== 'string') fail('handover_snapshot', `not a ${HANDOVER_V} snapshot`);
    if (b.data.length > DATA_MAX) fail('handover_too_large', `the snapshot is ${b.data.length} bytes of base64, more than ${DATA_MAX}`);
    return b;
  }
  if (b.parts.length < 1 || b.parts.length > PARTS_MAX || !b.parts.every((p) => isObject(p) && Object.keys(p).sort().join() === 'sha256,size' && HEX64.test(String(p.sha256)) && Number.isSafeInteger(p.size) && p.size > 0 && p.size <= PART_MAX)
    || !HEX64.test(String(b.sha256)) || !Number.isSafeInteger(b.size) || b.size !== b.parts.reduce((n, p) => n + p.size, 0) || typeof b.key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(b.key)) {
    fail('handover_snapshot', `a large snapshot names 1 to ${PARTS_MAX} parts { sha256, size ≤ ${PART_MAX} }, their size and sha256 in all, and its key`);
  }
  if (b.size > TOTAL_MAX) fail('handover_too_large', `the snapshot is ${MIB(b.size)} packed, more than a handover carries (${MIB(TOTAL_MAX)})`);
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
export function filesOf(b, { original, part }) {
  if (!zlib) fail('platform', 'a handover snapshot is opened by sigelo-agent (Node)');
  const packed = hasParts(b) ? wholeOf(b, part) : null;
  let f;
  try { f = parse(UTF8.decode(zlib.inflateRawSync(packed ?? unb64(b.data), { maxOutputLength: PLAIN_MAX }))); } catch (e) { fail('handover_snapshot', `the snapshot's data does not read (${e.message})`); }
  if (!isObject(f) || typeof f.contacts !== 'string' || typeof f.carrier !== 'string' || typeof f.attestations !== 'string' || (f.log !== undefined && typeof f.log !== 'string')
    || Object.keys(f).some((k) => !['contacts', 'carrier', 'attestations', 'log', 'spool', 'host'].includes(k))) fail('handover_snapshot', 'its files are exactly { contacts, carrier, attestations, log?, spool?, host? }');
  if (f.spool !== undefined && (!isObject(f.spool) || Object.entries(f.spool).some(([k, v]) => !SPOOL_NAME.test(k) || typeof v !== 'string'))) fail('handover_snapshot', 'spool: { "<name>.json": text }');
  if (f.host !== undefined && (!isObject(f.host) || Object.entries(f.host).some(([k, v]) => !HOST_FILES.includes(k) || typeof v !== 'string'))) fail('handover_snapshot', `host: { ${HOST_FILES.join('?, ')}? }, texts`);
  let store, state, at;
  try { store = JSON.parse(f.contacts); state = JSON.parse(f.carrier); at = JSON.parse(f.attestations); } catch (e) { fail('handover_snapshot', `a file of the snapshot does not parse (${e.message})`); }
  if (!isObject(store) || store.self !== original || !isObject(store.contacts)) fail('handover_smuggle', `its contacts are not those of ${original}: not taken`);
  if (!isObject(state) || state.self !== original) fail('handover_smuggle', `its carrier state is not that of ${original}: not taken`);
  if (!isObject(at) || !Array.isArray(at.attestations) || !Array.isArray(at.issuers)) fail('handover_snapshot', 'attestations: { attestations, issuers, bindings? }');
  const attestations = at.attestations.filter((a) => isObject(a?.body) && a.body.sub === original && a.body.ctx !== OPERATOR_CTX);
  return { contacts: f.contacts, carrier: f.carrier, log: f.log ?? null, attestations, issuers: at.issuers.filter(isObject), bindings: Array.isArray(at.bindings) ? at.bindings.filter(isObject) : [],
    spool: f.spool ?? {}, host: f.host ?? {} };
}

const partsAad = (id, worker) => utf8ToBytes(`${HANDOVER_V} parts\n${id}\n${worker}`);
/**
 * A large snapshot's packed data: its parts, each found by part(sha256) → bytes | null (the reader's files: a machine's
 * files received, the operator's kept parts), checked (each part's hash and size, then the whole's), opened with the
 * body's key. Missing: handover_parts; a part or the whole changed: handover_part; not opening: handover_sealed.
 */
function wholeOf(b, part) {
  if (typeof part !== 'function') fail('handover_parts', `the snapshot's ${b.parts.length} part(s) are not here`);
  const got = [];
  for (const [k, p] of b.parts.entries()) {
    const bytes = part(p.sha256);
    if (!(bytes instanceof Uint8Array)) fail('handover_parts', `part ${k + 1} of ${b.parts.length} of the snapshot has not come: not taken`);
    if (bytes.length !== p.size || bytesToHex(sha256(bytes)) !== p.sha256) fail('handover_part', `part ${k + 1} of ${b.parts.length} of the snapshot is not the one signed (its size or hash differ): not taken`);
    got.push(bytes);
  }
  const whole = new Uint8Array(b.size);
  let at = 0;
  for (const x of got) { whole.set(x, at); at += x.length; }
  if (bytesToHex(sha256(whole)) !== b.sha256) fail('handover_part', 'the snapshot\'s parts together are not the whole signed (its hash differs): not taken');
  try { return xchacha20poly1305(unb64(b.key), whole.subarray(0, 24), partsAad(b.id, b.worker)).decrypt(whole.subarray(24)); } catch { fail('handover_sealed', 'the snapshot\'s parts do not open with its key: not taken'); }
}

/**
 * The worker: the snapshot of the files given (carrier.handOver's build), signed with sign (the identity's, kdf.mjs
 * signAs). identity: the identity file's { attestations, issuers, bindings }; its operator attestation is left out (the
 * new copy gets its own). extra: { spool, host } (sigelo-agent-handover.ts localFiles). Inline when it packs to at most
 * DATA_MAX of base64, else in parts of at most partMax (PART_MAX); past TOTAL_MAX the transcript is left out, then the
 * inbox log; still past it, handover_too_large. → { body, sig }, with parts ([Uint8Array], the large one's: they go as
 * files first) and sizes (the bytes of each file before packing, and packed) beside them, not enumerable: never in the
 * message.
 */
// partMax, totalMax: smaller than PART_MAX and TOTAL_MAX for tests only.
export function makeSnapshot({ id, worker, original, signer, now, files, identity, sign, extra = {}, partMax = PART_MAX, totalMax = TOTAL_MAX }) {
  if (!zlib) fail('platform', 'a handover snapshot is made by sigelo-agent (Node)');
  if (!Number.isSafeInteger(partMax) || partMax < 1024 || partMax > PART_MAX) throw new TypeError(`partMax: 1024 to ${PART_MAX}`);
  if (!Number.isSafeInteger(totalMax) || totalMax < 1024 || totalMax > TOTAL_MAX) throw new TypeError(`totalMax: 1024 to ${TOTAL_MAX}`);
  const atts = { attestations: (identity.attestations ?? []).filter((a) => a?.body?.ctx !== OPERATOR_CTX), issuers: identity.issuers ?? [], bindings: identity.bindings ?? [] };
  // Only what a reader takes (filesOf): a spooled message by a file name of its own, the host's files by theirs.
  const only = (o, ok) => Object.fromEntries(Object.entries(isObject(o) ? o : {}).filter(([k, v]) => ok(k) && typeof v === 'string'));
  const sp = only(extra.spool, (k) => SPOOL_NAME.test(k)), hs = only(extra.host, (k) => HOST_FILES.includes(k));
  const spool = Object.keys(sp).length ? sp : null;
  const all = {
    contacts: files.store ?? JSON.stringify({ v: STORE_V, self: original, invites: {}, accepts: {}, contacts: {} }),
    carrier: files.state ?? JSON.stringify({ v: CARRIER_V, self: original, relays: {}, peers: {}, pending: [], inbox: [], events: [], dropped: {}, failing: {}, answered: {} }),
    attestations: JSON.stringify(atts),
    ...(files.log !== null && files.log !== undefined && { log: files.log }),
    ...(spool && { spool }),
    ...(Object.keys(hs).length && { host: hs }),
  };
  const len = (t) => (typeof t === 'string' ? utf8ToBytes(t).length : 0);
  const pack = (f) => new Uint8Array(zlib.deflateRawSync(utf8ToBytes(canonicalize(f)), { level: 9 }));
  let f = all, packed = pack(f);
  const left = [];
  // Too large for a handover: what can be done without goes first (the conversation's transcript, then the inbox log).
  if (packed.length + 40 > totalMax && f.host?.transcript !== undefined) { const { transcript: _t, ...h } = f.host; f = { ...f, host: h }; left.push('transcript'); packed = pack(f); }
  if (packed.length + 40 > totalMax && f.log !== undefined) { const { log: _l, ...g } = f; f = g; left.push('log'); packed = pack(f); }
  if (packed.length + 40 > totalMax) fail('handover_too_large', `this agent's state is ${MIB(packed.length)} packed, more than a handover carries (${MIB(totalMax)}): it retires key only, its contacts must pair again`);
  const sizes = { contacts: len(f.contacts), carrier: len(f.carrier), attestations: len(f.attestations), log: len(f.log), spool: spool ? Object.keys(spool).length : 0,
    spool_bytes: spool ? Object.values(spool).reduce((n, t) => n + len(t), 0) : 0, host: Object.entries(f.host ?? {}).filter(([k]) => k !== 'transcript').reduce((n, [, t]) => n + len(t), 0),
    transcript: len(f.host?.transcript), packed: packed.length, parts: 0, left };
  const head = { v: HANDOVER_V, typ: 'snapshot', id, worker, original, signer, iat: now };
  const data = b64(packed);
  const done = (body, parts, z) => Object.defineProperties({ body, sig: sign(body) }, { parts: { value: parts }, sizes: { value: z } });
  if (data.length <= DATA_MAX) return done({ ...head, data }, [], sizes);
  // In parts: sealed under a key of its own (only the signed body names it), cut, each part's hash in the body.
  const key = randomBytes(32), nonce = randomBytes(24);
  const ct = xchacha20poly1305(key, nonce, partsAad(id, worker)).encrypt(packed);
  const whole = new Uint8Array(24 + ct.length);
  whole.set(nonce); whole.set(ct, 24);
  const parts = [];
  for (let at = 0; at < whole.length; at += partMax) parts.push(whole.slice(at, at + partMax));
  if (parts.length > PARTS_MAX) fail('handover_too_large', `this agent's state is ${MIB(whole.length)} packed in ${parts.length} parts, more than a handover carries (${PARTS_MAX})`);
  const body = { ...head, key: b64(key), size: whole.length, sha256: bytesToHex(sha256(whole)), parts: parts.map((p) => ({ sha256: bytesToHex(sha256(p)), size: p.length })) };
  key.fill(0);
  return done(body, parts, { ...sizes, packed: whole.length, parts: parts.length });
}

/** The file name a part goes by (sigelo-file/0): what the receiver sees beside it. */
export const partName = (k, n) => `sigelo-handover-${k + 1}-of-${n}.sgh`;
/** A part's name as partName makes it: a carrier file between hosts, never an attachment the app shows in a chat. */
export const PART_NAME = /^sigelo-handover-[1-9]\d*-of-[1-9]\d*\.sgh$/;
/** One line of what a snapshot carries (sizes: makeSnapshot's). */
export function sizesLine(z) {
  const k = (n) => (n >= 1048576 ? MIB(n) : `${Math.max(1, Math.round(n / 1024))} KiB`);
  const bits = [`contacts and sessions ${k(z.contacts + z.carrier)}`, ...(z.log ? [`log ${k(z.log)}`] : []), ...(z.spool ? [`${z.spool} spooled message${z.spool === 1 ? '' : 's'} ${k(z.spool_bytes)}`] : []),
    ...(z.host ? [`host files ${k(z.host)}`] : []), ...(z.transcript ? [`conversation ${k(z.transcript)}`] : [])];
  return `${k(z.packed)} packed${z.parts ? ` in ${z.parts} part${z.parts === 1 ? '' : 's'}` : ''} (${bits.join(', ')})${z.left?.length ? `; left out to fit: ${z.left.join(', ')}` : ''}`;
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
 * device list's), left out of the snapshot. extra: { spool, host } or a function giving them at the handover
 * (sigelo-agent-handover.ts localFiles). A large snapshot's parts go first, as files (carrier.handOver withParts).
 * Refused: told why (typ refused), nothing changes. Other handover messages are no worker's business: dropped.
 * → { handed: { to, id } | null, refused: [{ check, detail }], sizes (makeSnapshot's, of the last one made) }.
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

export async function answer({ carrier, identity, worker = null, nodes = [], extra = {}, partMax = PART_MAX, totalMax = TOTAL_MAX }) {
  const msgs = carrier.takeHandovers(), out = { handed: null, refused: [], sizes: null };
  if (msgs.length === 0) return out;
  const id = carrier.identity(), b = id.bundle, chain = [b.genesis, ...(b.rotations ?? []).map((r) => r.next_genesis)], original = didOf(b.genesis), signer = didOf(chain.at(-1));
  // Its operators from attestations that verify (store.mjs operatorsOfBundle): a planted one names nobody.
  const operators = new Set(operatorsOfBundle(identity ? { ...b, attestations: identity.attestations ?? [], issuers: identity.issuers ?? b.issuers ?? [] } : b, Math.floor(Date.now() / 1000)).keys());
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
      // extra: a function (read at the handover, as the files are) or the files themselves.
      const more = typeof extra === 'function' ? extra() : extra;
      const r = await carrier.handOver({ to: m.from, id: x.id, withParts: true, build: (files, { now, me }) => {
        const snapshot = makeSnapshot({ id: x.id, worker: x.worker, original, signer: me.current_did ?? signer, now, files: ownFiles(files, nodes), identity: identity ?? b, sign: (body) => signAs(id, body), extra: more, partMax, totalMax });
        const { parts } = snapshot;
        out.sizes = snapshot.sizes;
        return { out: { v: HANDOVER_V, typ: 'snapshot', id: x.id, snapshot: { body: snapshot.body, sig: snapshot.sig } }, parts: parts.map((bytes, k) => ({ bytes, name: partName(k, parts.length) })) };
      } });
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
/** The kept file beside a pending enrolments file (enrol.mjs enrolPath): x.enrol.json → x.handover.json. */
export const keptOfPending = (pendingFile) => pendingFile.replace(/\.enrol\.json$/, '.handover.json');
/** Where a kept file's parts lie: x.handover.json → x.handover.parts/<sha256>. */
export const partsDir = (file) => file.replace(/\.json$/, '') + '.parts';
/** A reader of the parts kept beside kept file `file`: sha256 → bytes | null. */
export const keptPart = (file, platform = nodePlatform) => (sha) => (HEX64.test(sha) ? platform.files.read(platform.path.join(partsDir(file), sha)) : null);
/**
 * Where a file received by `carrier` with this SHA-256 lies (carrier.mjs #onFile: filesDir/<contact>/<8 hex>-<name>),
 * checked by its hash; null when none. from: only that contact's folder (its name is the contact's, so any whose files
 * start so). → path.
 */
export function receivedPath(carrier, sha) {
  const { files, path } = carrier.platform ?? nodePlatform;
  if (!HEX64.test(sha)) return null;
  for (const d of files.list(carrier.filesDir)) {
    if (d.startsWith('.')) continue;
    const dir = path.join(carrier.filesDir, d);
    for (const n of files.list(dir)) {
      if (!n.startsWith(`${sha.slice(0, 8)}-`)) continue;
      const p = path.join(dir, n), b = files.read(p);
      if (b !== null && bytesToHex(sha256(b)) === sha) return p;
    }
  }
  return null;
}
/** A reader of the files `carrier` received: sha256 → bytes | null. */
export const receivedPart = (carrier) => (sha) => { const p = receivedPath(carrier, sha); return p === null ? null : (carrier.platform ?? nodePlatform).files.read(p); };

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
    for (const [h, exp] of Object.entries(s.held ?? {})) if (!(exp > now)) delete s.held[h];
    const out = fn(s);
    if (s.held && Object.keys(s.held).length === 0) delete s.held;
    if (canonicalize(s) !== before) platform.files.write(file, utf8ToBytes(JSON.stringify(s, null, 2)));
    // A part no entry names and no hold keeps: deleted (they are ciphertext, but nothing opens them any more).
    const dir = partsDir(file), named = new Set([...Object.values(s.workers).flatMap((e) => (Array.isArray(e.parts) ? e.parts : [])), ...Object.keys(s.held ?? {})]);
    for (const n of platform.files.list(dir)) if (!named.has(n)) platform.files.remove(platform.path.join(dir, n));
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
  const platform = carrier.platform ?? nodePlatform, now = checkNow(carrier.clock()), out = { ready: [], refused: [], dropped: [], waiting: [] };
  // A large snapshot is kept once its parts are all here: found among the files received by their hashes, the whole
  // checked, moved beside the kept file (as they came: ciphertext). → true when kept, false while some are missing.
  const keep = (k, x, b) => {
    if (!hasParts(b)) {
      const sealed = seal(x.snapshot, K, Number(k));
      kept(file, now, (s) => { if (s.workers[k]?.id === x.id) { Object.assign(s.workers[k], { sealed, at: now, exp: now + KEEP_S }); delete s.workers[k].waiting; } }, platform);
      return true;
    }
    const where = b.parts.map((p) => receivedPath(carrier, p.sha256));
    if (where.some((p) => p === null)) return false;
    const bytes = where.map((p) => platform.files.read(p)), whole = sha256.create();
    for (const y of bytes) whole.update(y);
    if (bytesToHex(whole.digest()) !== b.sha256) fail('handover_part', 'the snapshot\'s parts together are not the whole signed (its hash differs): not taken');
    const sealed = seal(x.snapshot, K, Number(k)), dir = partsDir(file);
    kept(file, now, (s) => {
      if (s.workers[k]?.id !== x.id) return;
      platform.files.folder(dir);
      b.parts.forEach((p, j) => platform.files.write(platform.path.join(dir, p.sha256), bytes[j]));
      Object.assign(s.workers[k], { sealed, at: now, exp: now + KEEP_S, parts: b.parts.map((p) => p.sha256) });
      delete s.workers[k].waiting;
    }, platform);
    for (const p of where) platform.files.remove(p);
    return true;
  };
  // Those that waited for their parts: again.
  for (const [k, e] of kept(file, now, (s) => Object.entries(s.workers).filter(([, e]) => typeof e.waiting === 'string' && !e.sealed), platform)) {
    try {
      const x = { id: e.id, snapshot: open(e.waiting, K, Number(k)) };
      if (keep(k, x, x.snapshot.body)) out.ready.push(Number(k));
    } catch (err) {
      if (!(err instanceof MsgError)) throw err;
      kept(file, now, (s) => { if (s.workers[k]?.id === e.id) delete s.workers[k].waiting; }, platform);
      out.dropped.push({ from: e.original, check: err.check, detail: err.message });
    }
  }
  for (const m of msgs ?? carrier.takeHandovers()) {
    const x = readMessage(m.content);
    if (!x || x.typ === 'ask') { out.dropped.push({ from: m.from, check: 'handover_message', detail: 'not a snapshot or a refusal' }); continue; }
    // A refusal counts for a snapshot already kept too (handover_unsent: the worker went on, so that snapshot must go).
    const hit = kept(file, now, (s) => Object.entries(s.workers).find(([, e]) => e.id === x.id && (!e.sealed || (x.typ === 'refused' && x.check === 'handover_unsent'))) ?? null, platform);
    if (!hit) { out.dropped.push({ from: m.from, check: 'handover_id', detail: 'a handover nobody asked for (or one asked again since): not taken' }); continue; }
    const [k, e] = hit, i = Number(k);
    if (m.from !== e.original) { out.dropped.push({ from: m.from, check: 'handover_from', detail: `a handover for worker ${i} from ${m.name ?? m.from}, not from the worker: not taken` }); continue; }
    if (x.typ === 'refused') {
      kept(file, now, (s) => { const w = s.workers[k]; if (w?.id === x.id) { delete w.sealed; delete w.at; delete w.parts; delete w.waiting; Object.assign(w, { refused: { check: x.check, detail: x.detail }, exp: now + ASK_S }); } }, platform);
      out.refused.push({ worker: i, check: x.check, detail: x.detail });
      continue;
    }
    try {
      const b = checkSnapshot(x.snapshot, { worker: i, original: e.original, geneses: geneses(i, e.n), now, id: e.id });
      if (keep(k, x, b)) { out.ready.push(i); continue; }
      // Its parts not all here yet (they go first, so seldom): kept sealed, taken at a later take once they have come.
      const waiting = seal(x.snapshot, K, i);
      kept(file, now, (s) => { if (s.workers[k]?.id === x.id) s.workers[k].waiting = waiting; }, platform);
      out.waiting.push(i);
    } catch (err) {
      if (!(err instanceof MsgError)) throw err;
      out.dropped.push({ from: m.from, check: err.check, detail: err.message });
    }
  }
  return out;
}

/** What is kept for worker i: 'ready' (a sealed snapshot), 'asked' (waiting for it), or 'none'; with the entry. */
export function stateOf(file, i, now, platform = nodePlatform) {
  const e = kept(file, now, (s) => s.workers[String(i)] ?? null, platform);
  return { state: e?.sealed ? 'ready' : e && !e.refused ? 'asked' : 'none', entry: e };
}
/**
 * Worker i's entry let go (placed with it, revoked, no handover wanted). hold: its parts kept HOLD_S more (a Reuse moved
 * the snapshot into a pending enrolment, which sends them: enrol.mjs sendIdentity).
 */
export const drop = (file, i, now, platform = nodePlatform, hold = false) => kept(file, now, (s) => {
  const e = s.workers[String(i)];
  if (hold && Array.isArray(e?.parts)) { s.held ??= {}; for (const h of e.parts) s.held[h] = now + HOLD_S; }
  delete s.workers[String(i)];
}, platform);

// ---------------------------------------------------------------- the new worker: the files written

/**
 * The new worker writes what came (filesOf) beside its identity, before any carrier runs on it: the contact store and
 * the carrier state without the operator (it pairs again through the grant's invite) and without the old copy's nodes
 * (withoutNodes: a cluster's nodes are added again), the inbox log, and the
 * attestations it held added to the identity (the caller saves it). paths: carrier.mjs pathsFor(identity file), and
 * spool (the folder its watch or host spools to here: <identity>.spool, the host's default) and transcript(cwd) → the
 * folder the conversation's transcript goes in for that work folder, or null (none: not written). The spooled messages
 * go into spool (none written over); the host's files beside it, as sigelo-agent-host.ts names them (<name>.session.json
 * for <name>.spool …); the transcript as <transcript(cwd)>/<id>.jsonl, never over one there.
 * → { contacts: n, attestations: n, spool: n, host: [names], transcript: bool }.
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
  const out = { contacts: Object.values(store.contacts ?? {}).filter((c) => !c?.revoked).length, attestations: files.attestations.length, spool: 0, host: [], transcript: false };
  const { join } = platform.path, spool = paths.spool ?? null, host = files.host ?? {};
  if (spool !== null) {
    const names = Object.keys(files.spool ?? {}).filter((n) => SPOOL_NAME.test(n));
    if (names.length) platform.files.folder(spool);
    for (const n of names) if (platform.files.read(join(spool, n)) === null) { platform.files.write(join(spool, n), utf8ToBytes(files.spool[n])); out.spool++; }
    const beside = (k) => (/\.spool$/.test(spool) ? spool.replace(/\.spool$/, `.${k}.json`) : `${spool}.${k}.json`);
    for (const k of ['session', 'settings', 'folder', 'linked']) if (typeof host[k] === 'string') { platform.files.write(beside(k), utf8ToBytes(host[k])); out.host.push(k); }
  }
  // The conversation, where the SDK looks for it from its work folder; only when that folder's name and its id read.
  if (typeof host.transcript === 'string' && typeof host.session === 'string' && typeof paths.transcript === 'function') {
    let sx = null;
    try { sx = JSON.parse(host.session); } catch {}
    const at = typeof sx?.cwd === 'string' && sx.cwd !== '' && typeof sx.id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(sx.id) ? paths.transcript(sx.cwd) : null;
    if (at) {
      const f = join(at, `${sx.id}.jsonl`);
      if (platform.files.read(f) === null) { platform.files.folder(at); platform.files.write(f, utf8ToBytes(host.transcript)); out.transcript = true; }
    }
  }
  return out;
}
