// SPDX-License-Identifier: AGPL-3.0-only
// Home-relay groups, the wire: contract sigelo-group/2 (GROUPS.md).
// Pure: no network, no file, no clock (every `now` is a parameter). What is here:
//
//   the entry      the bytes one PUBLISH to a group's g/ topic carries: a relay-read head
//                  (version, kind 0x03, flags, keep slot, epoch, credential signature), a sealed
//                  header (sender hint, counter) and the sealed {body, sig, chain?}
//   the door       a joiner's request to a link's d/ topic (kind 0x04) and the admin's answer on the
//                  joiner's i/ topic (kind 0x05): X-Wing to a public key, then XChaCha20-Poly1305
//   the keys       epoch secret E → member write key W, header key HK, sender chain starts; admin
//                  vault V → admin write key AW, the vault key; letter keys L (one per member)
//   the letters    E' sealed to each member at a renewal: symmetric under L, or X-Wing to its gkey
//   the boxes      vault, welcome, history: X-Wing to one member's gkey
//   the bodies     every sigelo-group/2 body as a closed table (an object has exactly its keys)
//   the rules      who may sign which body (authorize), the agent-allowed flag on a role grant
//   the invite     the signed invite, its long form and its GRP- short code
//
// Additional data: the header's is bytes 0-7 ‖ topic, the body's bytes 0-7 ‖ 72-147 ‖ topic. Not the
// credential signature (bytes 8-71): it covers the sealed bytes, so they cannot cover it; the signature
// and the seals both bind bytes 0-7 and the topic.
//
// Order: sign, then encrypt. A body is signed by its sender's identity key over "sigelo\n" ‖ JCS(body)
// (SPEC §3, detached), the {body, sig, chain?} is JCS-encoded, padded and sealed. A reader opens,
// strict-parses (duplicate keys refused), checks that the bytes are the JCS of what they parse to,
// checks the table, then the signature under the sender's chain: offline, with the sigelo library.
// The relay reads bytes 0-71 of an entry and nothing else.
//
// Refusals, by check: group_entry (a layout, a flag, a size), group_key (a seal that does not open:
// wrong key or altered bytes), group_message (a body or object not as its table says), group_text (a
// name or text out of its bounds), group_sig (a signature, a chain, a DID that does not match),
// group_role (a signer without the role for this body), group_member (a signer or target not in the
// group), group_epoch (a body under another epoch than its entry), group_stale (iat out of its
// window; an invite past exp), group_code (not a GRP- code).
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { canonicalize, did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { pad, unpad } from './envelope.mjs';
import { fail, signAs, step } from './kdf.mjs';
import { checkPhoto } from './photo.mjs';
import { normaliseShort, formatShort } from './short.mjs';
import { checkVoice } from './voice.mjs';
import { linkFor } from './domains.mjs';

export const GROUP2_V = 'sigelo-group/2', HOME_V = 'sigelo-home/0';
// ---------------------------------------------------------------- the entry
export const VERSION = 0x02, KIND_ENTRY = 0x03, KIND_DOOR = 0x04, KIND_ANSWER = 0x05;
export const FLAG = Object.freeze({ admin: 1, keep: 2, letters: 4 });
export const HEAD = 72, HEADER_NONCE = 72, SEALED_HEADER = 96, BODY_NONCE = 124, BODY = 148, NONCE = 24, TAG = 16;
export const KEEP_STATE = [1, 8], KEEP_AVATAR = 9, KEEP_MAX = 32;
export const MAX_ENTRY = 1 << 20, MAX_DOOR = 16 * 1024, MAX_ANSWER = 16 * 1024;
export const XWING_PUB = 1216, XWING_CT = 1120;
export const EPOCH_MAX = 0xffffffff;
// Times (G1's window: 5 minutes ahead, 91 days back); invites and links live 1 hour to 366 days.
export const SKEW = 300, DAY = 86400, OLDEST = 91 * DAY, LINK_MIN = 3600, LINK_MAX = 366 * DAY, LINK_TTL = 7 * DAY;
export const LINK_CAP = 50, LINK_CAP_MAX = 500, CHAIN_MAX = 64, WINDOW = 64;
// Sizes of the content bodies.
export const NAME_MAX = 40, MEMBER_NAME_MAX = 64, TEXT_MAX = 8000, ABOUT_MAX = 500, REASON_MAX = 200;
export const QUESTION_MAX = 300, OPTION_MAX = 100, OPTIONS = [2, 10], EMOJI_BYTES = 32, BRAKE = 20, BRAKE_MAX = 10000;
// The most a capped member (a moderator, an admin that is an agent) kicks (bans too) and deletes a UTC day: settings.mod's bounds.
export const MOD_KICKS = 20, MOD_DELETES = 200;
export const BLOB_PART = 256 * 1024, BLOB_PARTS = 32, FILE_IN_LOG = 8 * 1024 * 1024, FILE_MAX = 16 * 2 ** 30, CHUNK = 1 << 20;
export const LIST_MAX = 2000, BARRED_MAX = 10000, PINS_MAX = 50, LINKS_MAX = 16, GRANTS_MAX = 64, STATE_PARTS = 8, LETTER_PARTS = 64;

// ---------------------------------------------------------------- roles
export const ROLES = ['owner', 'admin', 'moderator', 'member'];
const RANK = { owner: 3, admin: 2, moderator: 1, member: 0 };
// The agent-allowed flag. A `role` body carries `agent`: true when the member it names is an agent.
// Which roles an agent may hold, and who may grant them, is this table, read by every member, not
// the wire: any agent may be moderator (granted by an admin); only the owner's own agents may be
// admin, so an agent-flagged admin grant is valid only when the owner signs it (the owner vouches
// that the agent is its own). Other operators' agents: moderator at most. null would refuse a role.
export const AGENT_ROLES = Object.freeze({ moderator: 'admin', admin: 'owner', member: 'admin' });

// ---------------------------------------------------------------- bytes
export const hex = (b) => bytesToHex(b);
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
const u = (s) => utf8ToBytes(s);
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
export const b64u = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
/** Unpadded base64url → bytes, or null. Strict: re-encoding must give the same text. */
export function unb64u(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  let b;
  try { const t = atob(s.replace(/-/g, '+').replace(/_/g, '/')); b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i); } catch { return null; }
  return b64u(b) === s ? b : null;
}
const bytesOf = (s, len, check, what) => { const b = unb64u(s); if (b === null || (len !== undefined && b.length !== len)) fail(check, `${what}: expected ${len} bytes as unpadded base64url`); return b; };
const need32 = (b, what) => { if (!(b instanceof Uint8Array) || b.length !== 32) fail('group_key', `${what} must be 32 bytes`); return b; };
const gidBytes = (gid) => { if (typeof gid !== 'string' || !GID.test(gid)) fail('group_message', 'gid: 16 bytes, hex'); return hexToBytes(gid); };
const kdf = (ikm, gid, info, len = 32) => hkdf(sha256, ikm, gidBytes(gid), typeof info === 'string' ? u(info) : info, len);

// ---------------------------------------------------------------- identifiers
const GID = /^[0-9a-f]{32}$/, MID = /^[0-9a-f]{16}$/, HEX64 = /^[0-9a-f]{64}$/, DID = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{20,60}$/;
const HOST = /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/, DOOR = /^d\/[0-9a-f]{32}$/, REPLY = /^i\/[0-9a-f]{32}$/, TOPIC = /^g\/[0-9a-f]{32}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const TEXT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/;
// One emoji, by its structure (u flag only, so every engine the app runs on reads it alike): a flag
// pair, a keycap, or a pictograph with its variation selector, skin tone, tag sequence and ZWJ joins.
const EMOJI = /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;

/** gid: the first 16 bytes of SHA-256("sigelo-group/2 gid\n" ‖ creator's original DID ‖ "\n" ‖ nonce), hex. */
export function gidOf(creator, nonce) {
  if (typeof creator !== 'string' || !DID.test(creator)) fail('group_message', 'creator: a did:sigelo');
  if (typeof nonce !== 'string' || !GID.test(nonce)) fail('group_message', 'nonce: 16 bytes, hex');
  return hex(sha256(u(`sigelo-group/2 gid\n${creator}\n${nonce}`)).slice(0, 16));
}
/** The group's log at its home relay: "g/" + the first 16 bytes of SHA-256("sigelo-home/0 topic\n" ‖ gid bytes), hex. */
export const topicOf = (gid) => 'g/' + hex(sha256(concatBytes(u('sigelo-home/0 topic\n'), gidBytes(gid))).slice(0, 16));
export const newNonce = (rng = randomBytes) => hex(rng(16));
export const newMid = (rng = randomBytes) => hex(rng(8));
export const newLinkId = (rng = randomBytes) => hex(rng(8));
export const newDoor = (rng = randomBytes) => 'd/' + hex(rng(16));
export const newReply = (rng = randomBytes) => 'i/' + hex(rng(16));

// ---------------------------------------------------------------- the key schedule
// HKDF-SHA256, salt = the gid's 16 bytes, 32 bytes out. An epoch number in a label is its 4 bytes,
// big-endian; a DID is its UTF-8 text; a link id its 8 bytes.
const writeKey = (seed) => ({ seed, pub: ed25519.getPublicKey(seed) });
/** The epoch's keys from its secret E: the member write key W (Ed25519) and the header key HK. */
export function epochKeys(E, gid) {
  need32(E, 'E');
  return { W: writeKey(kdf(E, gid, 'sigelo-group/2 write')), HK: kdf(E, gid, 'sigelo-group/2 header') };
}
/** The admin write key AW of an epoch, from the admin vault V. */
export const adminKey = (V, gid, epoch) => writeKey(kdf(need32(V, 'V'), gid, concatBytes(u('sigelo-group/2 admin write\n'), u32(epochNumber(epoch)))));
/** The key that seals the door seeds and each member's letter key for admins (the add body's vault, the link's box). */
export const vaultKey = (V, gid) => kdf(need32(V, 'V'), gid, 'sigelo-group/2 vault');
/** A sender's chain start in an epoch: CK0 = HKDF(E, "sigelo-group/2 chain\n" ‖ its original DID). */
export const chainStart = (E, gid, did) => kdf(need32(E, 'E'), gid, `sigelo-group/2 chain\n${checkDid(did)}`);
/** The key a mid-epoch joiner's chain start is sealed under in its add body: HKDF(HK, "sigelo-group/2 add"). */
export const addKey = (HK, gid) => kdf(need32(HK, 'HK'), gid, 'sigelo-group/2 add');
/** The hook for group calls (later): HKDF(E, "sigelo-group/2 call\n" ‖ call id, 32 hex). */
export function callKey(E, gid, id) {
  if (typeof id !== 'string' || !GID.test(id)) fail('group_message', 'call id: 16 bytes, hex');
  return kdf(need32(E, 'E'), gid, `sigelo-group/2 call\n${id}`);
}
/** The sender hint in a sealed header: the first 8 bytes of HMAC-SHA256(HK, the sender's original DID). */
export const senderHint = (HK, did) => hmac(sha256, need32(HK, 'HK'), u(checkDid(did))).slice(0, 8);
/** The message key at counter n from a chain start (kdf.mjs step: HMAC(CK, 1), next HMAC(CK, 2)). ck0 is kept. */
export function messageKey(ck0, n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > EPOCH_MAX) fail('group_entry', 'n: 0 to 2^32-1');
  let ck = need32(ck0, 'a chain key').slice();
  for (let i = 0; ; i++) { const { mk, next } = step(ck); if (i === n) { next.fill(0); return mk; } mk.fill(0); ck = next; }
}
/** A chain moved on by k steps: {ck} for counter n + k. ck is kept. */
export function chainAt(ck0, k) {
  let ck = need32(ck0, 'a chain key').slice();
  for (let i = 0; i < k; i++) { const { mk, next } = step(ck); mk.fill(0); ck = next; }
  return ck;
}
// Letter keys: hint and box key for epoch e+1, then the step once the relay switched.
export const letterHint = (L, next) => hex(hmac(sha256, need32(L, 'L'), concatBytes(u('sigelo-group/2 hint\n'), u32(epochNumber(next)))).slice(0, 8));
const letterBoxKey = (L, gid, next) => kdf(need32(L, 'L'), gid, concatBytes(u('sigelo-group/2 letter\n'), u32(epochNumber(next))));
/** L ← HKDF(L, "sigelo-group/2 next"); the caller deletes the old one. */
export const nextLetterKey = (L, gid) => kdf(need32(L, 'L'), gid, 'sigelo-group/2 next');
function epochNumber(e) { if (!Number.isSafeInteger(e) || e < 1 || e > EPOCH_MAX) fail('group_epoch', 'an epoch is 1 to 2^32-1'); return e; }
function checkDid(d) { if (typeof d !== 'string' || !DID.test(d)) fail('group_message', 'not a did:sigelo'); return d; }

// ---------------------------------------------------------------- seals
// box = nonce (24) ‖ XChaCha20-Poly1305(key, plaintext, aad) + tag (16).
export function seal(key, pt, aad = new Uint8Array(0), rng = randomBytes) {
  const nonce = rng(NONCE);
  return concatBytes(nonce, xchacha20poly1305(key, nonce, aad).encrypt(pt));
}
export function unseal(key, box, aad = new Uint8Array(0), what = 'a box') {
  if (!(box instanceof Uint8Array) || box.length < NONCE + TAG) fail('group_key', `${what} is shorter than a nonce and a tag`);
  try { return xchacha20poly1305(key, box.subarray(0, NONCE), aad).decrypt(box.subarray(NONCE)); } catch { fail('group_key', `${what} does not open: another key, or altered`); }
}
// X-Wing seals to one member's gkey: {kem (1,120 bytes), box}, box key = HKDF(shared, gid, label).
// label names the purpose and the epoch, so a box cannot be taken for another one.
const kemLabel = (purpose, epoch) => concatBytes(u(`sigelo-group/2 ${purpose}\n`), u32(epochNumber(epoch)));
export function kemSeal(pub, gid, purpose, epoch, pt, rng = randomBytes) {
  if (!(pub instanceof Uint8Array) || pub.length !== XWING_PUB) fail('group_key', 'a gkey is an X-Wing public key, 1,216 bytes');
  const { cipherText, sharedSecret } = xwing.encapsulate(pub, rng(64));
  return { kem: cipherText, box: seal(kdf(sharedSecret, gid, kemLabel(purpose, epoch)), pt, new Uint8Array(0), rng) };
}
export function kemOpen(secretKey, gid, purpose, epoch, kem, box) {
  if (!(kem instanceof Uint8Array) || kem.length !== XWING_CT) fail('group_key', 'an X-Wing ciphertext is 1,120 bytes');
  let ss;
  try { ss = xwing.decapsulate(kem, secretKey); } catch { fail('group_key', `the ${purpose} box: the X-Wing ciphertext does not decapsulate`); }
  return unseal(kdf(ss, gid, kemLabel(purpose, epoch)), box, new Uint8Array(0), `the ${purpose} box`);
}
/** A member box key pair (gkey) or a door key pair from a 32-byte seed. */
export const boxKey = (seed) => xwing.keygen(need32(seed, 'a seed'));

// ---------------------------------------------------------------- letters
/** A symmetric letter to a member holding L: {hint, box}; box opens to E' (32) [‖ V (32) for an admin]. */
export function letter(L, gid, next, secret, rng = randomBytes) {
  if (!(secret instanceof Uint8Array) || (secret.length !== 32 && secret.length !== 64)) fail('group_key', 'a letter carries E\' (32 bytes), or E\' and V (64)');
  return { hint: letterHint(L, next), box: b64u(seal(letterBoxKey(L, gid, next), secret, new Uint8Array(0), rng)) };
}
/** A KEM letter to a member's gkey: {hint, kem, box}; box opens to a fresh L (32) ‖ E' (32) [‖ V (32)]. hint under its current L. */
export function kemLetter(L, gkey, gid, next, secret, rng = randomBytes) {
  if (!(secret instanceof Uint8Array) || (secret.length !== 64 && secret.length !== 96)) fail('group_key', 'a KEM letter carries a fresh L and E\' (64 bytes), or L, E\' and V (96)');
  const { kem, box } = kemSeal(gkey, gid, 'kem letter', next, secret, rng);
  return { hint: letterHint(L, next), kem: b64u(kem), box: b64u(box) };
}
/** This member's letter among an epoch body's: → {E, V?, L?} (L when a KEM letter gave a fresh one), or null. */
export function openLetter(letters, L, gid, next, gkeySecret = null) {
  const hint = letterHint(L, next), mine = letters.filter((x) => x.hint === hint);
  if (mine.length === 0) return null;
  if (mine.length > 1) fail('group_message', 'two letters with one hint');
  const x = mine[0];
  if (x.kem === undefined) {
    const s = unseal(letterBoxKey(L, gid, next), bytesOf(x.box, undefined, 'group_message', 'box'), new Uint8Array(0), 'a letter');
    return { E: s.slice(0, 32), V: s.length === 64 ? s.slice(32) : null };
  }
  if (gkeySecret === null) fail('group_key', 'a KEM letter needs this member\'s gkey');
  const s = kemOpen(gkeySecret, gid, 'kem letter', next, bytesOf(x.kem, XWING_CT, 'group_message', 'kem'), bytesOf(x.box, undefined, 'group_message', 'box'));
  if (s.length !== 64 && s.length !== 96) fail('group_key', 'a KEM letter that does not hold L and E\'');
  return { L: s.slice(0, 32), E: s.slice(32, 64), V: s.length === 96 ? s.slice(64) : null };
}

// ---------------------------------------------------------------- canonical JSON in a seal
const enc = (x) => u(canonicalize(x));
/** Bytes that must be the JCS of one JSON value: strict parse (duplicate keys refused), then re-encoded and compared. */
export function decodeJcs(bytes, what) {
  let x;
  try { x = parseBytes(bytes); } catch (e) { fail('group_message', `${what} does not parse as JSON: ${e.message}`); }
  if (canonicalize(x) !== new TextDecoder().decode(bytes)) fail('group_message', `${what} is not in canonical form (JCS)`);
  return x;
}

// ---------------------------------------------------------------- the entry bytes
/** The bytes the credential signature covers: "sigelo-home/0 entry\n" ‖ topic ‖ bytes 0-7 ‖ SHA-256(bytes 72 to the end). */
export const credentialInput = (bytes, topic) => concatBytes(u('sigelo-home/0 entry\n'), u(checkTopic(topic)), bytes.subarray(0, 8), sha256(bytes.subarray(HEAD)));
function checkTopic(t) { if (typeof t !== 'string' || !TOPIC.test(t)) fail('group_entry', 'topic: g/ and 32 hex'); return t; }

/**
 * Seal one entry. content = {body, sig, chain?} (signed already: sign, then encrypt). write = the
 * epoch's W, or AW with flags.admin; hint and n from the sender's chain; mk = messageKey(ck0, n).
 */
export function sealEntry({ topic, epoch, flags = 0, slot = 0, write, HK, hint, n, mk, content }, rng = randomBytes) {
  checkTopic(topic); epochNumber(epoch); checkFlags(flags, slot);
  checkContent(content);
  checkEntryBody(flags, slot, content.body);
  if (content.body.epoch !== epoch) fail('group_epoch', `a body of epoch ${content.body.epoch} in an entry of epoch ${epoch}`);
  const head = new Uint8Array(HEAD);
  head[0] = VERSION; head[1] = KIND_ENTRY; head[2] = flags; head[3] = slot; head.set(u32(epoch), 4);
  const t = u(topic), hn = rng(NONCE);
  const h8 = head.subarray(0, 8), header = xchacha20poly1305(need32(HK, 'HK'), hn, concatBytes(h8, t)).encrypt(concatBytes(hint, u32(n)));
  const bn = rng(NONCE), pt = pad(enc(content));
  const out = concatBytes(head, hn, header, bn, xchacha20poly1305(need32(mk, 'mk'), bn, concatBytes(h8, hn, header, bn, t)).encrypt(pt));
  if (out.length > MAX_ENTRY) fail('group_entry', `a ${out.length}-byte entry, at most ${MAX_ENTRY}`);
  out.set(ed25519.sign(credentialInput(out, topic), write.seed), 8);
  return out;
}
function checkFlags(flags, slot) {
  if (!Number.isInteger(flags) || flags < 0 || flags > 7) fail('group_entry', 'flags: bits 0 to 2 only (admin credential, keep, letters part)');
  if ((flags & FLAG.keep) ? !(slot >= 1 && slot <= KEEP_MAX) : slot !== 0) fail('group_entry', `keep slot: 1 to ${KEEP_MAX} with the keep flag, else 0`);
  if ((flags & FLAG.letters) && !(flags & FLAG.admin)) fail('group_entry', 'a letters part goes under the admin credential');
  if ((flags & FLAG.keep) && !(flags & FLAG.admin)) fail('group_entry', 'a kept entry goes under the admin credential');
  if ((flags & FLAG.keep) && (flags & FLAG.letters)) fail('group_entry', 'a letters part is never kept');
}
/** Structure only, as the relay reads it: → {flags, slot, epoch, sig}. Nothing is authenticated here. */
export function parseEntry(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < BODY + 256 + TAG) fail('group_entry', 'shorter than a head, a header and one padded block');
  if (bytes.length > MAX_ENTRY) fail('group_entry', `${bytes.length} bytes, at most ${MAX_ENTRY}`);
  if (bytes[0] !== VERSION) fail('group_entry', `version byte ${bytes[0]}, this reader knows ${VERSION}`);
  if (bytes[1] !== KIND_ENTRY) fail('group_entry', `kind ${bytes[1]}, a log entry is ${KIND_ENTRY}`);
  if ((bytes.length - BODY - TAG) % 256 !== 0) fail('group_entry', `${bytes.length} bytes is not a head, a header and a padded body`);
  checkFlags(bytes[2], bytes[3]);
  const epoch = new DataView(bytes.buffer, bytes.byteOffset + 4, 4).getUint32(0);
  if (epoch < 1) fail('group_entry', 'epoch 0: an entry is under epoch 1 or later');
  return { flags: bytes[2], slot: bytes[3], epoch, sig: bytes.subarray(8, HEAD) };
}
/** The relay's check (and anyone's): the credential signature under the epoch's write key, or its admin key with flag bit 0. */
export function credentialOk(bytes, topic, { write, admin }) {
  const { flags, sig } = parseEntry(bytes);
  const pub = flags & FLAG.admin ? admin : write;
  try { return ed25519.verify(sig, credentialInput(bytes, topic), pub); } catch { return false; }
}
/** A member's first step: the sealed header under HK → {hint (8 bytes), n}. */
export function openHeader(bytes, topic, HK) {
  parseEntry(bytes);
  const t = u(checkTopic(topic));
  let p;
  try { p = xchacha20poly1305(need32(HK, 'HK'), bytes.subarray(HEADER_NONCE, SEALED_HEADER), concatBytes(bytes.subarray(0, 8), t)).decrypt(bytes.subarray(SEALED_HEADER, BODY_NONCE)); } catch { fail('group_key', 'the header does not open under this epoch\'s header key'); }
  return { hint: p.slice(0, 8), n: new DataView(p.buffer, p.byteOffset + 8, 4).getUint32(0) };
}
/** The second: the body under the sender's message key at n → {body, sig, chain?}, checked (table, epoch, flags). Not the signature: verifyContent. */
export function openEntry(bytes, topic, mk) {
  const { flags, slot, epoch } = parseEntry(bytes);
  const t = u(checkTopic(topic));
  let pt;
  try { pt = xchacha20poly1305(need32(mk, 'mk'), bytes.subarray(BODY_NONCE, BODY), concatBytes(bytes.subarray(0, 8), bytes.subarray(HEAD, BODY), t)).decrypt(bytes.subarray(BODY)); } catch { fail('group_key', 'the body does not open under this message key'); }
  let text;
  try { text = unpad(pt); } catch { fail('group_entry', 'the body is not padded 0x80 then zeros to a multiple of 256'); }
  const content = checkContent(decodeJcs(text, 'the body'));
  checkEntryBody(flags, slot, content.body);
  if (content.body.epoch !== epoch) fail('group_epoch', `a body of epoch ${content.body.epoch} in an entry of epoch ${epoch}`);
  return content;
}
// What the flags say about the body inside: letters part ⇔ an epoch body; keep slots 1-8 a state,
// 9 the avatar's one blob part, 10-32 nothing yet (refused).
function checkEntryBody(flags, slot, body) {
  if (body.typ === 'join' || body.typ === 'answer') fail('group_entry', `a ${body.typ} goes through a door or a reply topic, never the log`);
  if (Boolean(flags & FLAG.letters) !== (body.typ === 'epoch')) fail('group_entry', 'the letters-part flag is set for an epoch body and only for one');
  if (flags & FLAG.keep) {
    if (slot >= KEEP_STATE[0] && slot <= KEEP_STATE[1]) { if (body.typ !== 'state' || body.part !== slot) fail('group_entry', `keep slot ${slot} holds state part ${slot}`); }
    else if (slot === KEEP_AVATAR) { if (body.typ !== 'blob' || body.parts !== 1) fail('group_entry', 'keep slot 9 holds the avatar: one blob part'); }
    else fail('group_entry', `keep slot ${slot} is not in use (state 1-8, avatar 9)`);
  } else if (body.typ === 'state') fail('group_entry', 'a state part is kept (keep flag, slot = its part)');
}

// ---------------------------------------------------------------- the door and the answer
const doorLabel = (link) => concatBytes(u('sigelo-group/2 door\n'), hexToBytes(link));
const answerLabel = (link) => concatBytes(u('sigelo-group/2 answer\n'), hexToBytes(link));
// 0x02 ‖ kind ‖ link id (8) ‖ X-Wing ciphertext (1,120) ‖ nonce (24) ‖ sealed padded JCS + tag.
// The additional data is the bytes before the nonce ‖ the topic it is published to.
function sealTo(kind, label, max, { pub, gid, link, topic, content }, rng) {
  if (typeof link !== 'string' || !MID.test(link)) fail('group_message', 'link: 8 bytes, hex');
  if (!(pub instanceof Uint8Array) || pub.length !== XWING_PUB) fail('group_key', 'an X-Wing public key is 1,216 bytes');
  const { cipherText, sharedSecret } = xwing.encapsulate(pub, rng(64));
  const head = concatBytes(Uint8Array.of(VERSION, kind), hexToBytes(link), cipherText), nonce = rng(NONCE);
  const out = concatBytes(head, nonce, xchacha20poly1305(kdf(sharedSecret, gid, label(link)), nonce, concatBytes(head, u(topic))).encrypt(pad(enc(content))));
  if (out.length > max) fail('group_entry', `a ${out.length}-byte request, at most ${max}`);
  return out;
}
function openFrom(kind, label, max, what, bytes, { secretKey, gid, topic }) {
  const H = 2 + 8 + XWING_CT;
  if (!(bytes instanceof Uint8Array) || bytes.length < H + NONCE + 256 + TAG || bytes.length > max) fail('group_entry', `${what}: ${bytes?.length} bytes, ${H + NONCE + 256 + TAG} to ${max}`);
  if (bytes[0] !== VERSION || bytes[1] !== kind) fail('group_entry', `${what}: version ${bytes[0]} kind ${bytes[1]}, expected ${VERSION} and ${kind}`);
  if ((bytes.length - H - NONCE - TAG) % 256 !== 0) fail('group_entry', `${what}: not a padded body`);
  const link = hex(bytes.subarray(2, 10));
  let ss;
  try { ss = xwing.decapsulate(bytes.subarray(10, H), secretKey); } catch { fail('group_key', `${what}: the X-Wing ciphertext does not decapsulate`); }
  let pt;
  try { pt = xchacha20poly1305(kdf(ss, gid, label(link)), bytes.subarray(H, H + NONCE), concatBytes(bytes.subarray(0, H), u(topic))).decrypt(bytes.subarray(H + NONCE)); } catch { fail('group_key', `${what} does not open under this key`); }
  let text;
  try { text = unpad(pt); } catch { fail('group_entry', `${what}: not padded 0x80 then zeros`); }
  return { link, content: decodeJcs(text, what) };
}
/** A joiner's door request: its signed join, sealed to the link's door key, published to the link's d/ topic. */
export function sealDoor({ doorKey, gid, door, content }, rng = randomBytes) {
  if (typeof door !== 'string' || !DOOR.test(door)) fail('group_message', 'door: d/ and 32 hex');
  checkJoin(content, gid);
  return sealTo(KIND_DOOR, doorLabel, MAX_DOOR, { pub: doorKey, gid, link: content.body.link, topic: door, content }, rng);
}
/** An admin opens a door request (the door key's secret half) → {link, content: {body: join, sig}}; the link id outside must be the one signed inside. */
export function openDoor(bytes, { doorSecret, gid, door }) {
  const r = openFrom(KIND_DOOR, doorLabel, MAX_DOOR, 'a door request', bytes, { secretKey: doorSecret, gid, topic: door });
  checkJoin(r.content, gid);
  if (r.content.body.link !== r.link) fail('group_message', 'a door request whose join names another link');
  return r;
}
function checkJoin(content, gid) {
  if (!isObject(content) || !exactKeys(content, ['body', 'sig'])) fail('group_message', 'a door request holds {body, sig}');
  checkContent(content);
  if (content.body.typ !== 'join') fail('group_message', 'a door request holds a join');
  if (content.body.gid !== gid) fail('group_message', 'a join for another group');
}
/** The admin's answer on the joiner's reply topic: its signed answer and chain, sealed to the joiner's gkey. */
export function sealAnswer({ gkey, gid, link, reply, content }, rng = randomBytes) {
  if (typeof reply !== 'string' || !REPLY.test(reply)) fail('group_message', 'reply: i/ and 32 hex');
  checkContent(content);
  if (content.body.typ !== 'answer' || content.chain === undefined) fail('group_message', 'an answer holds {body: answer, sig, chain}');
  return sealTo(KIND_ANSWER, answerLabel, MAX_ANSWER, { pub: gkey, gid, link, topic: reply, content }, rng);
}
export function openAnswer(bytes, { gkeySecret, gid, reply }) {
  const r = openFrom(KIND_ANSWER, answerLabel, MAX_ANSWER, 'an answer', bytes, { secretKey: gkeySecret, gid, topic: reply });
  checkContent(r.content);
  if (r.content.body.typ !== 'answer' || r.content.chain === undefined || r.content.body.gid !== gid) fail('group_message', 'an answer holds {body: answer for this group, sig, chain}');
  return r;
}

// ---------------------------------------------------------------- the bodies
// A field is [test, what it must be, check]: the check a failure names (group_message, or
// group_text for a name or a text). The refusal: `not a sigelo-group/2 <typ>: <field> must be <what>`.
const exactKeys = (x, keys) => Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
const len = (s) => [...s].length;
const an = (w) => (/^[aeiou]/.test(w) ? 'an ' : 'a ') + w;
const F = {};
const def = (name, test, what, check = 'group_message') => { F[name] = [test, what, check]; };
def('did', (x) => typeof x === 'string' && DID.test(x), 'a did:sigelo');
def('gid', (x) => typeof x === 'string' && GID.test(x), '16 bytes, hex');
def('hex8', (x) => typeof x === 'string' && MID.test(x), '8 bytes, hex');
def('hex16', (x) => typeof x === 'string' && GID.test(x), '16 bytes, hex');
def('sha256', (x) => typeof x === 'string' && HEX64.test(x), 'a SHA-256, 64 hex');
def('time', (x) => Number.isSafeInteger(x) && x >= 0, 'unix seconds');
def('epoch', (x) => Number.isSafeInteger(x) && x >= 1 && x <= EPOCH_MAX, 'an epoch, 1 to 2^32-1');
def('zero', (x) => x === 0, '0 (a join is under no epoch)');
def('seq', (x) => Number.isSafeInteger(x) && x >= 0, 'a seq, a whole number from 0');
def('seq1', (x) => Number.isSafeInteger(x) && x >= 1, 'a seq, a whole number from 1');
def('n', (x) => Number.isSafeInteger(x) && x >= 0 && x <= EPOCH_MAX, 'a counter, 0 to 2^32-1');
def('host', (x) => typeof x === 'string' && HOST.test(x), 'a host name, lower case, with an optional :port');
def('door', (x) => typeof x === 'string' && DOOR.test(x), 'd/ and 32 hex');
def('reply', (x) => typeof x === 'string' && REPLY.test(x), 'i/ and 32 hex');
def('topic', (x) => typeof x === 'string' && TOPIC.test(x), 'g/ and 32 hex');
def('bool', (x) => typeof x === 'boolean', 'true or false');
def('kind', (x) => x === 'human' || x === 'agent', 'human or agent');
def('role', (x) => ROLES.includes(x), 'owner, admin, moderator or member');
def('modCaps', (x) => isObject(x) && exactKeys(x, ['kicks', 'deletes']) && Number.isSafeInteger(x.kicks) && x.kicks >= 0 && x.kicks <= MOD_KICKS
  && Number.isSafeInteger(x.deletes) && x.deletes >= 0 && x.deletes <= MOD_DELETES, `{kicks: 0 to ${MOD_KICKS}, deletes: 0 to ${MOD_DELETES}}, a UTC day`);
def('grant', (x) => x === 'admin' || x === 'moderator' || x === 'member', 'admin, moderator or member');
def('approve', (x) => x === 'auto' || x === 'admin', 'auto or admin');
def('requests', (x) => x === 'all' || x === 'admins' || x === 'off', 'all, admins or off');
def('gkey', (x) => unb64u(x)?.length === XWING_PUB, 'an X-Wing public key, 1,216 bytes, unpadded base64url');
def('kem', (x) => unb64u(x)?.length === XWING_CT, 'an X-Wing ciphertext, 1,120 bytes, unpadded base64url');
def('key32', (x) => unb64u(x)?.length === 32, '32 bytes, unpadded base64url');
def('sealed32', (x) => unb64u(x)?.length === NONCE + 32 + TAG, '32 bytes sealed (72), unpadded base64url');
def('box', (x) => { const b = unb64u(x); return b !== null && b.length >= NONCE + TAG && b.length <= MAX_ENTRY; }, 'a nonce and a sealed box, unpadded base64url');
def('data', (x) => { const b = unb64u(x); return b !== null && b.length >= 1 && b.length <= BLOB_PART; }, `1 to ${BLOB_PART} bytes, unpadded base64url`);
def('mime', (x) => typeof x === 'string' && MIME.test(x), 'a media type, lower case');
def('name', (x) => typeof x === 'string' && x.trim() === x && x !== '' && len(x) <= NAME_MAX && !CONTROL.test(x), `1 to ${NAME_MAX} characters, trimmed, no control or bidi characters`, 'group_text');
def('memberName', (x) => typeof x === 'string' && x.trim() === x && x !== '' && len(x) <= MEMBER_NAME_MAX && !CONTROL.test(x), `1 to ${MEMBER_NAME_MAX} characters, trimmed, no control or bidi characters`, 'group_text');
def('fileName', (x) => typeof x === 'string' && x !== '' && len(x) <= 255 && !CONTROL.test(x) && !/[/\\]/.test(x), '1 to 255 characters, no control characters, no / or \\', 'group_text');
// A task's content (task.mjs checks its fields): an object of at most TASK_BYTES as JSON.
export const TASK_BYTES = 24 * 1024;
def('taskContent', (x) => isObject(x) && typeof x.typ === 'string' && new TextEncoder().encode(JSON.stringify(x)).length <= TASK_BYTES, `a task object (task.mjs) of at most ${TASK_BYTES} bytes as JSON`);
def('text', (x) => typeof x === 'string' && x.trim() !== '' && len(x) <= TEXT_MAX && !TEXT_CONTROL.test(x), `1 to ${TEXT_MAX} characters, no control characters but tab and new line`, 'group_text');
def('about', (x) => typeof x === 'string' && len(x) <= ABOUT_MAX && !TEXT_CONTROL.test(x), `0 to ${ABOUT_MAX} characters, no control characters but tab and new line`, 'group_text');
def('reason', (x) => typeof x === 'string' && x.trim() !== '' && len(x) <= REASON_MAX && !TEXT_CONTROL.test(x), `1 to ${REASON_MAX} characters`, 'group_text');
def('question', (x) => typeof x === 'string' && x.trim() !== '' && len(x) <= QUESTION_MAX && !CONTROL.test(x), `1 to ${QUESTION_MAX} characters, no control or bidi characters`, 'group_text');
def('options', (x) => Array.isArray(x) && x.length >= OPTIONS[0] && x.length <= OPTIONS[1] && x.every((o) => typeof o === 'string' && o.trim() !== '' && len(o) <= OPTION_MAX && !CONTROL.test(o)) && new Set(x).size === x.length, `${OPTIONS[0]} to ${OPTIONS[1]} distinct options of 1 to ${OPTION_MAX} characters`, 'group_text');
def('emoji', (x) => typeof x === 'string' && u(x).length <= EMOJI_BYTES && EMOJI.test(x), `one emoji, at most ${EMOJI_BYTES} bytes`);
def('choices', (x) => Array.isArray(x) && x.length <= OPTIONS[1] && x.every((c, i) => Number.isSafeInteger(c) && c >= 0 && c < OPTIONS[1] && (i === 0 || c > x[i - 1])), 'option indexes 0 to 9, ascending, each once (empty withdraws)');
def('mids', (x) => Array.isArray(x) && x.length >= 1 && x.length <= BLOB_PARTS && x.every((m) => typeof m === 'string' && MID.test(m)) && new Set(x).size === x.length, `1 to ${BLOB_PARTS} distinct mids`);
def('mentions', (x) => Array.isArray(x) && x.length >= 1 && x.length <= LIST_MAX && x.every((d) => typeof d === 'string' && DID.test(d)) && new Set(x).size === x.length, `1 to ${LIST_MAX} distinct DIDs`);
def('chain', (x) => isObject(x) && exactKeys(x, ['genesis', 'rotations']) && isObject(x.genesis) && Array.isArray(x.rotations) && x.rotations.length <= CHAIN_MAX && x.rotations.every(isObject), `{genesis, rotations} (at most ${CHAIN_MAX})`);
def('signed', (x) => isObject(x) && exactKeys(x, ['body', 'sig']) && isObject(x.body) && typeof x.sig === 'string' && x.sig.length <= 200, '{body, sig}');
def('photo', (x) => { try { checkPhoto(x); return true; } catch { return false; } }, 'a photo preview (photo.mjs)');
def('voice', (x) => { try { checkVoice(x); return true; } catch { return false; } }, 'a voice message\'s fields (voice.mjs)');
def('avatar', (x) => x === null || (isObject(x) && exactKeys(x, ['sha256', 'type', 'w', 'h']) && HEX64.test(x.sha256) && ['image/jpeg', 'image/png', 'image/webp'].includes(x.type) && [x.w, x.h].every((d) => Number.isSafeInteger(d) && d >= 1 && d <= 1024)), 'null or {sha256, type (image/jpeg, image/png, image/webp), w, h (1 to 1024)}');
def('brake', (x) => x === 'off' || (Number.isSafeInteger(x) && x >= 1 && x <= BRAKE_MAX), `"off" or 1 to ${BRAKE_MAX}`);
def('join', (x) => x === 'request' || x === 'open', 'request or open');
def('history', (x) => x === 'always' || x === 'request' || x === 'never', 'always, request or never');
def('cap', (x) => Number.isSafeInteger(x) && x >= 1 && x <= LINK_CAP_MAX, `1 to ${LINK_CAP_MAX} requests a day`);
def('members', (x) => Number.isSafeInteger(x) && x >= 1, 'a whole number from 1');
def('part', (x) => Number.isSafeInteger(x) && x >= 1 && x <= LETTER_PARTS, `1 to ${LETTER_PARTS}`);
def('statePart', (x) => Number.isSafeInteger(x) && x >= 1 && x <= STATE_PARTS, `1 to ${STATE_PARTS}`);
def('blobPart', (x) => Number.isSafeInteger(x) && x >= 1 && x <= BLOB_PARTS, `1 to ${BLOB_PARTS}`);
def('next', (x) => Number.isSafeInteger(x) && x >= 2 && x <= EPOCH_MAX, 'an epoch, 2 to 2^32-1');

// The settings: every key in create and state, one or more in a settings body.
export const SETTINGS = ['name', 'about', 'avatar', 'channel', 'join', 'history', 'agents', 'brake'];
// Optional settings: never required in create or state; absent = the default. mod: the daily caps of a member that is
// capped (a moderator, an admin that is an agent), each member's own software counting its own acts (group2.mjs).
// requests: who may send a member a contact request in the group (a contact body): all (absent), admins, off.
export const OPTIONAL_SETTINGS = ['mod', 'requests'];
const SETTING_FIELD = { name: 'name', about: 'about', avatar: 'avatar', channel: 'bool', join: 'join', history: 'history', agents: 'bool', brake: 'brake', mod: 'modCaps', requests: 'requests' };
export const DEFAULTS = Object.freeze({ about: '', avatar: null, channel: false, join: 'request', history: 'request', agents: true, brake: BRAKE });
/** Owner-only settings: history for new members, the agent-allowed flag, the moderators' daily caps. */
export const OWNER_SETTINGS = ['history', 'agents', 'mod'];

// Every log body begins with these.
export const BASE = ['v', 'typ', 'gid', 'mid', 'iat', 'from', 'epoch', 'at'];
const BASE_FIELD = { gid: 'gid', mid: 'hex8', iat: 'time', from: 'did', epoch: 'epoch', at: 'seq' };
// typ → [required fields, optional fields]; each field → its F entry. Closed: nothing else.
const R = (o) => o, O = (o) => o;
export const BODIES = Object.freeze({
  // shape and membership
  create: [R({ name: 'name', nonce: 'hex16', home: 'host', settings: 'settings' }), O({})],
  join: [R({ name: 'memberName', kind: 'kind', gkey: 'gkey', chain: 'chain', link: 'hex8', reply: 'reply' }), O({})],
  add: [R({ member: 'newMember', request: 'signed', vault: 'sealed32', ck: 'sealed32' }), O({})],
  leave: [R({}), O({})],
  kick: [R({ member: 'did', bar: 'bool' }), O({ reason: 'reason' })],
  unbar: [R({ member: 'did' }), O({})],
  role: [R({ member: 'did', role: 'grant', agent: 'bool' }), O({})],
  kind: [R({ member: 'did', kind: 'kind' }), O({})],
  profile: [R({}), O({ name: 'memberName', gkey: 'gkey', chain: 'chain' })],
  handover: [R({ to: 'did' }), O({})],
  settings: [R({ settings: 'someSettings' }), O({})],
  link: [R({ id: 'hex8', door: 'door', door_key: 'gkey', exp: 'time', cap: 'cap', approve: 'approve', box: 'sealed32' }), O({})],
  unlink: [R({ id: 'hex8' }), O({})],
  state: [R({ part: 'statePart', parts: 'statePart', upto: 'seq1', members: 'records', settings: 'settings', pins: 'pins', barred: 'barred', links: 'links', grants: 'grants', cap: 'members' }), O({})],
  moved: [R({ home: 'host', topic: 'topic' }), O({})],
  end: [R({}), O({})],
  // keys
  epoch: [R({ next: 'next', part: 'part', parts: 'part', letters: 'letters' }), O({})],
  vault: [R({ to: 'did', kem: 'kem', box: 'box' }), O({})],
  welcome: [R({ to: 'did', kem: 'kem', box: 'box' }), O({})],
  history: [R({ to: 'did', kem: 'kem', box: 'box' }), O({})],
  // A contact request to one member (its box sealed to that member's gkey; no `to`: the group sees who asks, not whom).
  contact: [R({ kem: 'kem', box: 'box' }), O({})],
  history_ask: [R({}), O({})],
  answer: [R({ to: 'did', link: 'hex8', write: 'key32', hk: 'key32', start: 'seq1', welcome: 'seq1', mk: 'key32' }), O({})],
  // content
  msg: [R({}), O({ text: 'text', re: 'hex8', mentions: 'mentions', photo: 'photo', voice: 'voice', file: 'file' })],
  edit: [R({ re: 'hex8', text: 'text' }), O({})],
  delete: [R({ re: 'hex8' }), O({})],
  react: [R({ re: 'hex8', emoji: 'emoji', on: 'bool' }), O({})],
  pin: [R({ re: 'hex8', on: 'bool' }), O({})],
  poll: [R({ question: 'question', options: 'options', multi: 'bool' }), O({ closes: 'time' })],
  vote: [R({ re: 'hex8', choices: 'choices' }), O({})],
  poll_end: [R({ re: 'hex8' }), O({})],
  blob: [R({ sha256: 'sha256', type: 'mime', part: 'blobPart', parts: 'blobPart', data: 'data' }), O({})],
  // A task for one member (task.mjs, sigelo-task/0): the group's log holds it until that member reads it (a backlog for one
  // away); every member can read it, only `to` acts on it. Its content is task.mjs's to check; here its size.
  task: [R({ to: 'did', task: 'taskContent' }), O({})],
});
export const TYPS = Object.freeze(Object.keys(BODIES));
// Reserved, refused until group calls are built: call.
export const RESERVED = ['call'];

// Nested closed objects, each a field of F.
const nested = (name, keys, opt, what) => def(name, (x) => { try { checkObject(x, keys, opt, name); return true; } catch { return false; } }, what);
function checkObject(x, need, may, where) {
  if (!isObject(x)) throw new Error(where);
  const all = { ...need, ...may };
  if (!Object.keys(need).every((k) => Object.hasOwn(x, k)) || !Object.keys(x).every((k) => Object.hasOwn(all, k))) throw new Error(where);
  for (const [k, f] of Object.entries(all)) if (Object.hasOwn(x, k) && !F[f][0](x[k])) throw new Error(where);
}
const objFields = (keys) => Object.fromEntries(keys.map((k) => [k, SETTING_FIELD[k]]));
nested('settings', objFields(SETTINGS), {}, 'settings');
def('someSettings', (x) => isObject(x) && Object.keys(x).length >= 1 && Object.keys(x).every((k) => SETTINGS.includes(k)) && Object.entries(x).every(([k, v]) => F[SETTING_FIELD[k]][0](v)), `one or more of ${SETTINGS.join(', ')}, each as GROUPS.md says`);
F.settings[1] = `{${SETTINGS.join(', ')}}, each as GROUPS.md says`;
nested('newMember', { did: 'did', current: 'did', name: 'memberName', kind: 'kind' }, {}, '{did, current, name, kind}');
nested('record', { did: 'did', current: 'did', name: 'memberName', kind: 'kind', role: 'role', gkey: 'gkey', chain: 'chain', since: 'seq1' }, {}, 'a member record');
def('records', (x) => Array.isArray(x) && x.length >= 1 && x.length <= LIST_MAX && x.every(F.record[0]) && new Set(x.map((m) => m.did)).size === x.length, `1 to ${LIST_MAX} member records {did, current, name, kind, role, gkey, chain, since}, each DID once`);
def('pins', (x) => Array.isArray(x) && x.length <= PINS_MAX && x.every((m) => typeof m === 'string' && MID.test(m)) && new Set(x).size === x.length, `0 to ${PINS_MAX} distinct mids`);
def('barred', (x) => Array.isArray(x) && x.length <= BARRED_MAX && x.every(F.did[0]) && new Set(x).size === x.length, `0 to ${BARRED_MAX} distinct DIDs`);
nested('linkRecord', { id: 'hex8', exp: 'time', approve: 'approve' }, {}, '{id, exp, approve}');
def('links', (x) => Array.isArray(x) && x.length <= LINKS_MAX && x.every(F.linkRecord[0]), `0 to ${LINKS_MAX} {id, exp, approve}`);
def('grants', (x) => Array.isArray(x) && x.length >= 1 && x.length <= GRANTS_MAX && x.every(F.signed[0]), `1 to ${GRANTS_MAX} signed bodies (create, handovers, role grants)`);
nested('symLetter', { hint: 'hex8', box: 'box' }, {}, '{hint, box}');
nested('kemLetter', { hint: 'hex8', kem: 'kem', box: 'box' }, {}, '{hint, kem, box}');
def('letters', (x) => Array.isArray(x) && x.length >= 1 && x.length <= LIST_MAX && x.every((l) => F.symLetter[0](l) || F.kemLetter[0](l)) && new Set(x.map((l) => l.hint)).size === x.length, `1 to ${LIST_MAX} letters {hint, box} or {hint, kem, box}, each hint once`);
// A file: up to 8 MiB its parts are blob entries in the log; past it the bytes go direct on
// request (a transfer manifest's fields, with group calls' code later).
nested('logFile', { name: 'fileName', size: 'members', sha256: 'sha256', type: 'mime', parts: 'mids' }, {}, 'a file in the log');
nested('directFile', { name: 'fileName', size: 'members', sha256: 'sha256', type: 'mime', id: 'hex16', chunk: 'members', chunks: 'members', list: 'sha256' }, {}, 'a file sent direct');
def('file', (x) => (F.logFile[0](x) && x.size <= FILE_IN_LOG && x.parts.length === Math.ceil(x.size / BLOB_PART))
  || (F.directFile[0](x) && x.size > FILE_IN_LOG && x.size <= FILE_MAX && x.chunk === CHUNK && x.chunks === Math.ceil(x.size / CHUNK)),
`{name, size (1 to ${FILE_IN_LOG}), sha256, type, parts (one mid per ${BLOB_PART} bytes)} or {name, size (past ${FILE_IN_LOG}), sha256, type, id, chunk (${CHUNK}), chunks, list}`);

/** A body as its table says, plus the rules between its fields. → the body. Not the signature, not the role. */
export function checkBody(b) {
  const no = (why, check = 'group_message') => fail(check, `not a ${GROUP2_V} body: ${why}`);
  if (!isObject(b) || b.v !== GROUP2_V) no(`v must be "${GROUP2_V}"`);
  if (RESERVED.includes(b.typ)) no(`typ ${b.typ} is reserved`);
  if (!Object.hasOwn(BODIES, b.typ)) no(`typ must be one of ${TYPS.join(', ')}`);
  const [need, may] = BODIES[b.typ], fields = { ...BASE_FIELD, ...(b.typ === 'join' ? { epoch: 'zero', at: 'zero' } : {}), ...need, ...may };
  const missing = [...BASE, ...Object.keys(need)].filter((k) => !Object.hasOwn(b, k)), extra = Object.keys(b).filter((k) => k !== 'v' && k !== 'typ' && !Object.hasOwn(fields, k));
  if (missing.length || extra.length) no(`a ${b.typ} is {${[...BASE, ...Object.keys(need)].join(', ')}${Object.keys(may).map((k) => `, ${k}?`).join('')}}${missing.length ? `; missing ${missing.join(', ')}` : ''}${extra.length ? `; not allowed ${extra.join(', ')}` : ''}`);
  for (const [k, f] of Object.entries(fields)) {
    if (!Object.hasOwn(b, k)) continue;
    if (f === 'settings' || f === 'someSettings') { checkSettings(b[k], f === 'settings', b.typ); continue; }
    const [test, what, check] = F[f];
    if (!test(b[k])) fail(check, `not a ${GROUP2_V} ${b.typ}: ${k} must be ${what}`);
  }
  const rule = (cond, why, check = 'group_message') => { if (!cond) fail(check, `not a ${GROUP2_V} ${b.typ}: ${why}`); };
  switch (b.typ) {
    case 'create':
      rule(b.epoch === 1 && b.at === 0, 'a create is epoch 1, at 0');
      rule(b.settings.name === b.name, 'settings.name is the name');
      break;
    case 'msg': rule(['text', 'photo', 'voice', 'file'].some((k) => Object.hasOwn(b, k)), 'at least one of text, photo, voice, file'); break;
    case 'profile': rule(['name', 'gkey', 'chain'].some((k) => Object.hasOwn(b, k)), 'at least one of name, gkey, chain'); break;
    case 'link': rule(b.exp - b.iat >= LINK_MIN && b.exp - b.iat <= LINK_MAX, 'exp is 1 hour to 366 days after iat'); break;
    case 'state': rule(b.part <= b.parts, 'part is at most parts'); break;
    case 'epoch':
      rule(b.next === b.epoch + 1, 'next is epoch + 1');
      rule(b.part <= b.parts, 'part is at most parts');
      break;
    case 'blob':
      rule(b.part <= b.parts, 'part is at most parts');
      rule(b.part === b.parts || unb64u(b.data).length === BLOB_PART, `every part but the last is ${BLOB_PART} bytes`);
      break;
    case 'poll': rule(!Object.hasOwn(b, 'closes') || b.closes > b.iat, 'closes is after iat'); break;
    case 'moved': rule(b.topic === topicOf(b.gid), 'topic is the gid\'s (the group keeps its gid at its new home)'); break;
    case 'add': {
      let j;
      try { j = checkContent(b.request).body; } catch (e) { rule(false, `request: ${e.message}`); }
      rule(j.typ === 'join' && j.gid === b.gid, 'request is a join for this group');
      rule(j.from === b.member.current && j.name === b.member.name && j.kind === b.member.kind, 'member is the request\'s current DID, name and kind');
      break;
    }
  }
  return b;
}
// Settings, key by key: all eight in create and state, one or more in a settings body.
function checkSettings(x, full, typ) {
  const no = (why, check = 'group_message') => fail(check, `not a ${GROUP2_V} ${typ}: settings${why}`);
  if (!isObject(x)) no(' must be an object');
  const keys = Object.keys(x), extra = keys.filter((k) => !SETTINGS.includes(k) && !OPTIONAL_SETTINGS.includes(k)), missing = full ? SETTINGS.filter((k) => !Object.hasOwn(x, k)) : [];
  if (extra.length) no(` may hold only ${[...SETTINGS, ...OPTIONAL_SETTINGS].join(', ')}; not allowed ${extra.join(', ')}`);
  if (missing.length) no(` must hold every setting; missing ${missing.join(', ')}`);
  if (keys.length === 0) no(' must hold one or more settings');
  for (const k of [...SETTINGS, ...OPTIONAL_SETTINGS]) if (Object.hasOwn(x, k) && !F[SETTING_FIELD[k]][0](x[k])) no(`.${k} must be ${F[SETTING_FIELD[k]][1]}`, F[SETTING_FIELD[k]][2]);
}
/** {body, sig, chain?}: one body, its sender's detached signature, its chain after a rotation. */
export function checkContent(x) {
  if (!isObject(x) || !Object.hasOwn(x, 'body') || !Object.hasOwn(x, 'sig') || !Object.keys(x).every((k) => k === 'body' || k === 'sig' || k === 'chain')) fail('group_message', `not a ${GROUP2_V} content: {body, sig, chain?}`);
  if (typeof x.sig !== 'string' || x.sig.length < 1 || x.sig.length > 200) fail('group_message', `not a ${GROUP2_V} content: sig must be a multibase signature`);
  if (x.chain !== undefined && !F.chain[0](x.chain)) fail('group_message', `not a ${GROUP2_V} content: chain must be ${F.chain[1]}`);
  checkBody(x.body);
  return x;
}

/** iat within its window: at most SKEW ahead of now, at most OLDEST behind. */
export function checkFresh(body, now) {
  if (!Number.isSafeInteger(now) || now < 0) fail('time', 'now must be Unix seconds');
  if (body.iat > now + SKEW) fail('group_stale', `iat is ${body.iat - now} s ahead of now, at most ${SKEW}`);
  if (body.iat + OLDEST < now) fail('group_stale', `iat is more than ${OLDEST / DAY} days old`);
  return body;
}

// ---------------------------------------------------------------- signatures (offline, SPEC §3, §9)
/** sign then wrap: {body, sig[, chain]}; the body checked first. me as kdf.signAs takes it. */
export function signBody(me, body, chain) {
  checkBody(body);
  const out = { body, sig: signAs(me, body) };
  if (chain !== undefined) out.chain = chain;
  return out;
}
/** A chain {genesis, rotations} → {original, current, key}: SPEC §9 over it, no network. */
export function chainKey(chain, now) {
  if (!F.chain[0](chain)) fail('group_sig', `a chain is ${F.chain[1]}`);
  let r;
  try { r = verify({ v: 'sigelo/0', typ: 'bundle', genesis: chain.genesis, rotations: chain.rotations, bindings: [], attestations: [], issuers: [] }, now); } catch (e) { fail('group_sig', `the chain does not verify: ${e.message}`); }
  const g = [chain.genesis, ...chain.rotations.map((x) => x.next_genesis)].find((x) => didOf(x) === r.did);
  return { original: r.chain[0], current: r.did, key: g.key };
}
/**
 * The signature of a {body, sig} under its sender's chain: `from` is the chain's current DID and the
 * current key signed the body. → {original, current}. The member check (is that original DID in the
 * roster, with which role) is group2.mjs's; this is all the bytes alone can show.
 */
export function verifyContent(content, chain, now) {
  checkContent(content);
  const c = chainKey(chain, now);
  if (content.body.from !== c.current) fail('group_sig', `from ${content.body.from} is not the chain's current DID ${c.current}`);
  if (!verifySig(c.key, content.body, content.sig)) fail('group_sig', `the ${content.body.typ} is not signed by ${c.current}`);
  return { original: c.original, current: c.current };
}
/** A create checked whole: signature, and gid = gidOf(the creator's ORIGINAL DID, nonce). */
export function verifyCreate(content, chain, now) {
  const who = verifyContent(content, chain, now);
  if (content.body.typ !== 'create') fail('group_message', 'not a create');
  if (gidOf(who.original, content.body.nonce) !== content.body.gid) fail('group_sig', 'the gid is not the creator\'s: SHA-256("sigelo-group/2 gid\\n" ‖ original DID ‖ "\\n" ‖ nonce)');
  return who;
}
/** A join checked whole: its signature under the chain it carries. → {original, current}. */
export const verifyJoin = (content, now) => verifyContent(content, content.body.chain, now);
/** An add checked whole: the admin's signature (the caller gives its chain), the joiner's under its own, member.did its original. */
export function verifyAdd(content, adminChain, now) {
  const admin = verifyContent(content, adminChain, now), joiner = verifyJoin(content.body.request, now);
  if (content.body.member.did !== joiner.original) fail('group_sig', 'member.did is not the joiner\'s original DID');
  return { admin, joiner };
}

// ---------------------------------------------------------------- who may sign what
/**
 * The role check for a body at its seq, every member running the same rules. ctx:
 *   role      the signer's role then (owner, admin, moderator, member), null when not a member
 *   self      the signer's original DID
 *   target    for member/to bodies: {did, role, kind} of the member named (null if not in the group)
 *   author    for edit, delete, poll_end: the original DID that sent `re`; authorRole its role now (delete: the kick's ranks)
 *   channel, agents, requests   the group's settings then (requests absent: all)
 *   slot      the entry's keep slot (blob: 9 is the avatar, an admin's)
 * Throws group_member (not in the group) or group_role. Not for join (the door) or answer (reply topic).
 */
export function authorize(b, ctx) {
  const { role, self, target = null, author = null, authorRole = null, channel = false, agents = true, slot = 0, requests = 'all' } = ctx;
  const no = (why, check = 'group_role') => fail(check, `${an(b.typ)} body ${why}`);
  if (b.typ === 'create') return;
  if (b.typ === 'join' || b.typ === 'answer') no('is not a log body');
  if (!ROLES.includes(role)) no('from someone not in the group', 'group_member');
  const at = (r) => RANK[role] >= RANK[r];
  const needTarget = () => { if (!target || !ROLES.includes(target.role)) no('names someone not in the group', 'group_member'); return target; };
  switch (b.typ) {
    case 'leave': if (role === 'owner') no('by the owner: hand over or end the group first'); return;
    case 'profile': case 'history_ask': case 'react': case 'vote': return;
    case 'contact': if (requests === 'off') no('while contact requests are off here'); if (requests === 'admins' && !at('admin')) no('needs an admin here (contact requests: admins)'); return;
    case 'msg': case 'poll': if (channel && !at('admin')) no('in channel mode: only admins post'); return;
    case 'task': if (needTarget().did === self) no('to oneself'); return;
    case 'edit': if (author !== self) no('of someone else\'s message'); return;
    case 'delete':
      if (author === self) return;
      if (!at('moderator')) no('of someone else\'s message needs a moderator or admin');
      // The kick's ranks: an admin's or the owner's message goes by the owner only (the owner's by nobody else), a moderator's by an admin.
      if ((authorRole === 'owner' || authorRole === 'admin') && role !== 'owner') no(`of ${an(authorRole)}'s message needs the owner`);
      if (authorRole === 'moderator' && !at('admin')) no('of a moderator\'s message needs an admin');
      return;
    case 'pin': if (!at('moderator')) no('needs a moderator or admin'); return;
    case 'poll_end': if (author !== self && !at('admin')) no('of someone else\'s poll needs an admin'); return;
    case 'blob': if (slot === KEEP_AVATAR && !at('admin')) no('in the avatar slot needs an admin'); return;
    case 'kick': {
      const t = needTarget();
      if (t.did === self) no('of oneself: leave instead');
      if (t.role === 'owner') no('names the owner, whom nobody kicks');
      if (t.role === 'admin' && role !== 'owner') no('of an admin needs the owner');
      if (t.role === 'moderator' && !at('admin')) no('of a moderator needs an admin');
      if (!at('moderator')) no('needs a moderator or admin');
      return;
    }
    case 'role': {
      const t = needTarget();
      if (t.role === 'owner') no('cannot change the owner (handover)');
      if ((b.role === 'admin' || t.role === 'admin') && role !== 'owner') no('making or unmaking an admin needs the owner');
      if (!at('admin')) no('needs an admin');
      if (b.agent !== (t.kind === 'agent')) no(`says agent ${b.agent} of ${an(t.kind)}`);
      if (b.agent) {
        const by = AGENT_ROLES[b.role];
        if (by === null) no(`makes an agent ${b.role}: agents may not hold it`);
        if (by === 'owner' && role !== 'owner') no(`makes an agent ${b.role}: only the owner, for its own agents`);
        if (!at(by)) no(`makes an agent ${b.role}: needs ${an(by)}`);
      }
      return;
    }
    case 'add': if (!at('admin')) no('needs an admin'); if (!agents && b.member.kind === 'agent') no('of an agent: agents are not allowed here'); return;
    case 'kind': needTarget(); if (!at('admin')) no('needs an admin'); if (!agents && b.kind === 'agent') no('making a member an agent: agents are not allowed here'); return;
    case 'handover': { const t = needTarget(); if (role !== 'owner') no('needs the owner'); if (t.role !== 'admin') no('goes to an admin'); return; }
    case 'settings':
      if (!at('admin')) no('needs an admin');
      if (Object.keys(b.settings).some((k) => OWNER_SETTINGS.includes(k)) && role !== 'owner') no(`of ${OWNER_SETTINGS.join(' or ')} needs the owner`);
      return;
    case 'moved': case 'end': if (role !== 'owner') no('needs the owner'); return;
    case 'unbar': case 'link': case 'unlink': case 'state': case 'epoch': case 'vault': case 'welcome': case 'history':
      if (!at('admin')) no('needs an admin');
      if (b.typ === 'vault') { const t = needTarget(); if (!['owner', 'admin'].includes(t.role)) no('goes to an admin'); }
      return;
  }
  no('has no rule');
}
/** A vote against its poll: a choice past the options, or two choices in a one-answer poll, are refused. */
export function checkVote(vote, poll) {
  if (vote.choices.some((c) => c >= poll.options.length)) fail('group_message', `a vote for option ${Math.max(...vote.choices)} of a poll with ${poll.options.length}`);
  if (!poll.multi && vote.choices.length > 1) fail('group_message', 'two choices in a one-answer poll');
  return vote;
}

// ---------------------------------------------------------------- boxes in bodies
// The plaintexts (JCS, closed tables): vault {V, L: {DID: key}, D?: [{id, seed}]}; welcome {L, chains: [{hint, n, ck}],
// keys: [{seq, key}], secrets: [{epoch, E}]}; history {secrets: [{epoch, E}]}; contact {v, to, invite}. All keys base64url.
nested('chainRecord', { hint: 'hex8', n: 'n', ck: 'key32' }, {}, '{hint, n, ck}');
nested('rowKey', { seq: 'seq1', key: 'key32' }, {}, '{seq, key}');
nested('secret', { epoch: 'epoch', E: 'key32' }, {}, '{epoch, E}');
const listOf = (f, max) => (x) => Array.isArray(x) && x.length <= max && x.every(F[f][0]);
def('chains', listOf('chainRecord', LIST_MAX * 2), 'chain records {hint, n, ck}');
def('rowKeys', listOf('rowKey', 100000), 'row keys {seq, key}');
def('secrets', listOf('secret', 10000), 'epoch secrets {epoch, E}');
def('letterKeys', (x) => isObject(x) && Object.keys(x).length <= 100000 && Object.entries(x).every(([d, k]) => DID.test(d) && F.key32[0](k)), 'a map of original DIDs to letter keys');
// vault's optional D: the door seeds of the links open at its sealing, so an admin made after a link reads its requests
// (§4.15); the link body's own box is sealed under the V of its moment, which a later admin may never hold.
nested('doorSeed', { id: 'hex8', seed: 'key32' }, {}, '{id, seed}');
def('doorSeeds', (x) => Array.isArray(x) && x.length >= 1 && x.length <= LINKS_MAX && x.every(F.doorSeed[0]) && new Set(x.map((d) => d.id)).size === x.length, `1 to ${LINKS_MAX} door seeds {id, seed}, each id once`);
// contact: {v: "sigelo-contact-request/0", to (the member asked, original DID), invite (the asker's one-time long code)}.
export const CONTACT_V = 'sigelo-contact-request/0';
def('contactV', (x) => x === CONTACT_V, `"${CONTACT_V}"`);
def('inviteCode', (x) => typeof x === 'string' && x.length >= 16 && x.length <= 1024 && /^[\x21-\x7e]+$/.test(x), 'a long invite code, 16 to 1,024 printable characters');
const BOX = { vault: [{ V: 'key32', L: 'letterKeys' }, { D: 'doorSeeds' }], welcome: [{ L: 'key32', chains: 'chains', keys: 'rowKeys', secrets: 'secrets' }], history: [{ secrets: 'secrets' }],
  contact: [{ v: 'contactV', to: 'did', invite: 'inviteCode' }] };
/** Seal a vault, welcome, history or contact box to a member's gkey under the body's epoch: → {kem, box}, base64url. */
export function sealBox(purpose, gkey, gid, epoch, pt, rng = randomBytes) {
  checkBoxPlain(purpose, pt);
  const r = kemSeal(gkey, gid, purpose, epoch, enc(pt), rng);
  return { kem: b64u(r.kem), box: b64u(r.box) };
}
export function openBox(body, gkeySecret) {
  const p = decodeJcs(kemOpen(gkeySecret, body.gid, body.typ, body.epoch, bytesOf(body.kem, XWING_CT, 'group_message', 'kem'), bytesOf(body.box, undefined, 'group_message', 'box')), `the ${body.typ} box`);
  return checkBoxPlain(body.typ, p);
}
function checkBoxPlain(purpose, p) {
  if (!Object.hasOwn(BOX, purpose)) fail('group_message', `no box for ${purpose}`);
  const [need, may = {}] = BOX[purpose];
  try { checkObject(p, need, may, purpose); } catch { fail('group_message', `a ${purpose} box holds {${[...Object.keys(need), ...Object.keys(may).map((k) => `${k}?`)].join(', ')}}`); }
  return p;
}
/** The letter key a member's add body seals for admins (vault key, the member's original DID as additional data). */
export const sealForAdmins = (V, gid, did, secret, rng = randomBytes) => b64u(seal(vaultKey(V, gid), need32(secret, 'a key'), u(checkDid(did)), rng));
export const openForAdmins = (V, gid, did, box) => unseal(vaultKey(V, gid), bytesOf(box, NONCE + 32 + TAG, 'group_message', 'box'), u(checkDid(did)), 'a key sealed for admins');
/** A mid-epoch joiner's chain start in its add body (addKey, its original DID as additional data). */
export const sealChainStart = (HK, gid, did, ck0, rng = randomBytes) => b64u(seal(addKey(HK, gid), need32(ck0, 'CK0'), u(checkDid(did)), rng));
export const openChainStart = (HK, gid, did, box) => unseal(addKey(HK, gid), bytesOf(box, NONCE + 32 + TAG, 'group_message', 'ck'), u(checkDid(did)), 'a chain start');
/** A link's door seed for admins (vault key, the link id as additional data). */
export const sealDoorSeed = (V, gid, link, seed, rng = randomBytes) => b64u(seal(vaultKey(V, gid), need32(seed, 'a door seed'), hexToBytes(link), rng));
export const openDoorSeed = (V, gid, link, box) => unseal(vaultKey(V, gid), bytesOf(box, NONCE + 32 + TAG, 'group_message', 'box'), hexToBytes(link), 'a door seed');

// ---------------------------------------------------------------- the invite
export const INVITE = ['v', 'typ', 'gid', 'name', 'owner', 'home', 'door', 'door_key', 'link', 'by', 'iat', 'exp', 'approve'];
const INVITE_FIELD = { gid: 'gid', name: 'name', owner: 'did', home: 'host', door: 'door', door_key: 'gkey', link: 'hex8', by: 'did', iat: 'time', exp: 'time', approve: 'approve', moved_from: 'gid' };
export const GRP_PREFIX = 'GRP', GRP_V = 'sigelo-group/2 code', LINK_BASE = linkFor('join');
/** {body, sig, genesis}: the body as INVITE says (moved_from? names a sigelo-group/1 group it replaces), signed by `by`, genesis = by's current genesis. */
export function checkInvite(inv, now) {
  const no = (why, check = 'group_message') => fail(check, `not a ${GROUP2_V} invite: ${why}`);
  if (!isObject(inv) || !exactKeys(inv, ['body', 'sig', 'genesis'])) no('{body, sig, genesis}');
  const b = inv.body;
  if (!isObject(b) || b.v !== GROUP2_V || b.typ !== 'invite') no(`v "${GROUP2_V}", typ "invite"`);
  const extra = Object.keys(b).filter((k) => !INVITE.includes(k) && k !== 'moved_from'), missing = INVITE.filter((k) => !Object.hasOwn(b, k));
  if (extra.length || missing.length) no(`a body is {${INVITE.join(', ')}, moved_from?}`);
  for (const [k, f] of Object.entries(INVITE_FIELD)) if (Object.hasOwn(b, k) && !F[f][0](b[k])) no(`${k} must be ${F[f][1]}`, F[f][2]);
  if (!(b.exp - b.iat >= LINK_MIN && b.exp - b.iat <= LINK_MAX)) no('exp is 1 hour to 366 days after iat');
  if (typeof inv.sig !== 'string' || !isObject(inv.genesis)) no('sig, genesis');
  let d;
  try { d = didOf(inv.genesis); } catch { no('genesis is not a sigelo genesis', 'group_sig'); }
  if (d !== b.by) no('genesis is not by\'s', 'group_sig');
  if (!verifySig(inv.genesis.key, b, inv.sig)) no(`not signed by ${b.by}`, 'group_sig');
  if (now !== undefined) {
    if (b.iat > now + SKEW) no('iat is in the future', 'group_stale');
    if (now >= b.exp) no('expired', 'group_stale');
  }
  return inv;
}
/** The long form: base64url of the invite's JCS. */
export const inviteLong = (inv) => b64u(enc(inv));
export function parseInviteLong(text, now) {
  const b = unb64u(typeof text === 'string' ? text.trim() : text);
  if (b === null || b.length > 8192) fail('group_message', 'not a long invite: base64url of at most 8 KiB');
  return checkInvite(decodeJcs(b, 'the invite'), now);
}
const GRP_RE = /^\s*GRP[\s\-\u2010-\u2015\u2212]*/i;
/** A GRP- code: the prefix, then a short code (8, or 12 with the home's relay tag) → the 8 or 12 characters. */
export function normaliseGroupCode(text) {
  if (typeof text !== 'string' || text.length > 80 || !GRP_RE.test(text)) fail('group_code', 'not a group code (like GRP-7Q4K-M2XD: GRP, then 8 characters of 0-9 and A-Z without I, L, O, U)');
  try { return normaliseShort(text.replace(GRP_RE, '')); } catch (e) { fail('group_code', `not a group code: ${e.message.replace(/^short_code: /, '')}`); }
}
export const isGroupCode = (text) => { try { normaliseGroupCode(text); return true; } catch { return false; } };
export const formatGroupCode = (norm) => `${GRP_PREFIX}-${formatShort(norm)}`;
/** The key a home relay parks the long invite under: hex SHA-256("sigelo-group/2 code" ‖ the normalised code); never a one-time code's. */
export const groupCodeHash = (text) => hex(sha256(concatBytes(u(GRP_V), u(normaliseGroupCode(text)))));
export const groupLink = (norm) => LINK_BASE + formatGroupCode(norm);

// ---------------------------------------------------------------- the name card (supergroups)
export const CARD = ['v', 'typ', 'name', 'home', 'gid', 'owner', 'public', 'about', 'avatar', 'invite', 'iat'];
const CARD_FIELD = { name: 'cardName', home: 'host', gid: 'gid', owner: 'did', public: 'bool', about: 'about', avatar: 'avatar', invite: 'inviteOrNull', iat: 'time' };
def('cardName', (x) => typeof x === 'string' && /^[a-z0-9-]{3,32}$/.test(x), 'a name of 3 to 32 characters a-z, 0-9, -');
def('inviteOrNull', (x) => x === null || (unb64u(x) !== null && x.length > 0), 'null or a long invite');
export function checkCard(b) {
  const no = (why, check = 'group_message') => fail(check, `not a ${GROUP2_V} card: ${why}`);
  if (!isObject(b) || b.v !== GROUP2_V || b.typ !== 'card' || !exactKeys(b, CARD)) no(`{${CARD.join(', ')}}`);
  for (const [k, f] of Object.entries(CARD_FIELD)) if (!F[f][0](b[k])) no(`${k} must be ${F[f][1]}`, F[f][2]);
  if (b.public !== (b.invite !== null)) no('a public card has an invite, a private one null');
  return b;
}
