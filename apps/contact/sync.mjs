// SPDX-License-Identifier: AGPL-3.0-only
// Own-device state sync, contract sigelo-device/1 (multi-device §2, "Records"): what a person sees and
// edits (contacts, groups, own agents, chat settings, read marks, tags) as records, the same on every device
// of the signed list, SAFE included. No keys ever: a record's value is an allowlist of fields per kind, and a
// string that looks like a key or a secret is refused (sync_key); session material moves only in the sealed
// snapshot (device.mjs SGS1), to FULL devices. Pure: no network, no files; sigelo-agent's `device sync`
// and the page drive it (apps/agent/sigelo-agent-device.ts).
//
// Carried end to end on the device channel (operator DID at the seat ↔ each device DID, a sigelo-msg/0
// envelope labelled sigelo-device/1, JCS JSON), the seat in the middle:
//   sync       device ↔ seat   { v, typ: "sync", seq, ack, records: [Record] }    at most SYNC_MAX bytes (JCS)
//   state-ask  device → seat   { v, typ: "state-ask", since }                    since 0: everything
//   state      seat → device   { v, typ: "state", seq, since, sha256, size, data? | file? }
//              data: base64 of deflate-raw(JCS({ seq, since, records })), inline when the deflated bytes are at
//              most STATE_INLINE_MAX, else those bytes as a sigelo-file/0 file of that sha256 (`file`: its name)
// seq: the sender's own counter (one per device; the seat's for what it forwards), ack: the highest seq of
// the receiver's the sender took. A sync with no records is an ack: it does not move seq.
//
// Record = { k, t, by, del?, val }    at most RECORD_MAX bytes (JCS)
//   k    contact/<original DID> | group/<id> | agent/<i> | setting/<name> | read/<original DID>[/<topic>] | tag/<original DID> | storage/…
//        | topic/<original DID>/<topic> | archive/<original DID>[/<topic>] | block/<original DID>
//        | pin/<chat> | pins/<chat>   (chat: <original DID>[/<topic>], or group/<gid>) | pic/me | pic/<original DID>
//   t    unix seconds of the edit; by: the editing device's DID; del: true, a deletion (val null), kept TOMBSTONE_S
//   val  contact: { name, kind, tier, presence, did, words, ours, kin, relay, paired } (a device's edit: name and tier only)
//        group: { name, kind: 1 | 2, members, admins, home? }   agent: { name, did, n, j, tier, placed }
//        setting: { value }   (relay, relays, seen, new_tier, new_presence, alerts, people, restore_age, market; never relay_media,
//        the look, the lock, Stay connected, the wallet)   read: { upto }   tag: { tags }
//   topics (design/topics.md §2; the seat's alone, like agent and group: a standby asks the seat, mirror.mjs topic-ask)
//        topic/<DID>/<id>: { name, icon, by: me | them, at, state: open | closed | deleted, keep? } (the topic as the seat's page
//        keeps it; at: when made)   read/<DID>/<id>: { upto } (a topic's read mark, any device edits it, as General's)
//        archive/<DID>[/<id>]: { at } (a chat in the Archive since at; gone: back in Chats). An older device refuses these
//        keys (readKey), so the seat sends them only to a device whose sync or state-ask said topics: 1 (topicsOnly,
//        forwardFor, stateBody).
//   blocks (the seat's alone, like topics; store.mjs blocked) block/<DID>: { at } (a contact blocked since at; gone: not
//        blocked). The seat's carrier drops what a blocked contact sends, so no standby ever gets it; the record only tells a
//        standby's page to show "Blocked". An older device refuses the key, so the seat sends it only to a device whose sync
//        or state-ask said blocks: 1 (blocksOnly, as topicsOnly).
//   pins (any device edits them, as read marks and tags; this person's own, never told to the other side)
//        pin/<chat>: { at } (the chat pinned to the top of the Chats list since at; gone: not pinned; the chat with yourself,
//        Saved messages, is pin/<own original DID>)   pins/<chat>: { msgs: [{ h, by, at }] } (a contact's chat or a topic:
//        its pinned messages in pin order, each as storage.mjs descOf names it, at most PINS_MAX) or { mids: [mid] } (a group's
//        chat, group/<gid>: its messages by their mid). An older device refuses these keys (readKey), so the seat sends them only
//        to a device whose sync or state-ask said pins: 1 (pinsOnly, as topicsOnly); the other way, a device sends its own pin
//        edits only to a seat whose sync said pins: 1 (forwardFor, ackFor; store.seat_pins), an older seat refusing the whole
//        sync for one such key: until then they wait, pending, and its read marks and names go without them.
//   market (the seat's alone, like agent and group; its own files: foldSection below)
//        market/seller: the setup less its keys { name, country, vat_id?, currency, hours, lang, monero, stripe_link?, coin?,
//        bank?, address?, contact?, visibility? }   market/entry/<id>: a catalog entry as catalog.mjs checks it (asset hashes as
//        "sha256:<hex>"; at most MARKET_ENTRY_MAX bytes, a cover's data inline)   market/hide/<did>[/<entry>]: { title?, name,
//        words, at }   market/dismiss/<did>/<entry>/<rev>: {}. Never the Stripe key, the X-Wing seed, the ask topic, the
//        cache, asks, requests, cards or the deals file (<identity>.deals.json): what the seat's market keeps for itself.
//   pictures (UI-API.md "Pictures"; the seat's, but a device edits pic/me: it goes to the seat, which sends it to the contacts)
//        pic/me, pic/<original DID>: { type: image/jpeg | image/webp, data: base64 of at most PICTURE_MAX bytes, rev, local? }
//        (my own picture; a contact's as the seat shows it: local, one set on that device for them, else theirs; rev:
//        pictureRev of the bytes, the page's). At most PIC_RECORD_MAX bytes a record; a sync carrying them at most
//        PICS_SYNC_MAX (only pictures in it: chunk). Never in a state (a phone takes only an inline one): after a state the
//        seat sends a knowing device the picture records since (pictureSyncs: syncs at its current seq), and a state since 0
//        leaves a device's picture records where they are (takeState). An older device refuses the key, so the seat sends them
//        only to a device whose sync or state-ask said pictures: 1 (picsOnly, as pinsOnly); a device sends pic/me only to a
//        seat whose sync said pictures: 1 (seat_pictures), until then it waits, pending.
//   storage (design/storage.md; any device edits it, each applies it to its own files)
//        storage/rules: { days, cap } (keep media N days, 0 forever; the size limit in GB, 0 none)
//        storage/chat/<original DID>: { keep?: "forever", days?, both? } (a chat's exception; both: the Delete for both
//        consent as the seat says it, off | mine | theirs | on, never taken from a standby)
//        storage/group/<gid>: { keep?: "forever", days? } (a group chat's exception, as a chat's)
//        storage/free/<12 hex>: { chat: <DID> | "all", upto, msgs, only?, own?, at }, or { group: <gid>, upto, msgs: false, at }
//        (a group's media only: a group's messages are never deleted for others) ("on all my devices": media of that chat
//        (all: every chat) at or before upto (the seat's times) freed on every device, msgs: the messages too; own: my own
//        messages only up to own (a clear for both: those the contact had; 0 none); only: [{ h, by, at }], at most
//        STORAGE_ONLY_MAX, those messages alone (storage.mjs findMsg)). Each device applies a free once (its own mark);
//        done: [doneTag(device DID)], at most STORAGE_DONE_MAX, the standbys that applied it with their bytes gone (the seat keeps the
//        union of every device's edit): when every one did, Get again skips asking my devices (design/storage.md §6).
// Merge, per k, last writer wins: the higher t; at the same t the device earlier in the signed list
// (`order`, its device DIDs in list order; a DID not in it after all of them); at the same t and device,
// the record whose JCS sorts higher (a rule of this module: one answer everywhere). A t more than SKEW
// ahead of `now` is refused (sync_time): a wrong clock may not win every later edit.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, parse } from 'sigelo';
import { DEVICE_V, deflateRaw, inflateRaw } from './device.mjs';
import { fail } from './kdf.mjs';
import { seatOnly } from './mirror.mjs';

export const RECORDS_V = 'sigelo-records/1';
export const RECORD_MAX = 4 * 1024, SYNC_MAX = 64 * 1024, STATE_INLINE_MAX = 192 * 1024, STATE_PLAIN_MAX = 16 * 1024 * 1024;
export const TOMBSTONE_S = 90 * 86400, SKEW = 300;
export const KINDS = Object.freeze(['contact', 'group', 'agent', 'setting', 'read', 'tag', 'market', 'storage', 'topic', 'archive', 'block', 'pin', 'pins', 'pic']);
// Topics (design/topics.md §2): a topic's key, a read mark's or an archive mark's subject (General: the DID alone).
const TOPIC_KEY = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}\/[a-z2-7]{6}$/, CHAT_KEY = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}(\/[a-z2-7]{6})?$/;
export const TOPIC_FIELDS = Object.freeze(['name', 'icon', 'by', 'at', 'state', 'keep']), TOPIC_STATES = Object.freeze(['open', 'closed', 'deleted']);
/** Whether a record key is one only a device that knows topics takes (topic/…, archive/…, a topic's read mark). */
export const topicsOnly = (k) => typeof k === 'string' && (k.startsWith('topic/') || k.startsWith('archive/') || /^read\/[^/]+\/[a-z2-7]{6}$/.test(k));
/** Whether the seat's store says device did knows topics (its sync or state-ask said topics: 1). */
export const knowsTopics = (store, did) => store?.topics?.[did] === 1;
/** Whether a record key is one only a device that knows blocks takes (block/…). */
export const blocksOnly = (k) => typeof k === 'string' && k.startsWith('block/');
/** Whether the seat's store says device did knows blocks (its sync or state-ask said blocks: 1). */
export const knowsBlocks = (store, did) => store?.blocks?.[did] === 1;
/** Whether a record key is one only a device that knows pins takes (pin/…, pins/…). */
export const pinsOnly = (k) => typeof k === 'string' && (k.startsWith('pin/') || k.startsWith('pins/'));
/** Whether the seat's store says device did knows pins (its sync or state-ask said pins: 1). */
export const knowsPins = (store, did) => store?.pins?.[did] === 1;
/** Whether a record key is a picture's (pic/me, pic/<DID>): only a device that knows pictures takes it. */
export const picsOnly = (k) => typeof k === 'string' && k.startsWith('pic/');
/** Whether the seat's store says device did knows pictures (its sync or state-ask said pictures: 1). */
export const knowsPictures = (store, did) => store?.pictures?.[did] === 1;
/** A picture record a device may not edit: a contact's (pic/<DID>); pic/me, my own, any device edits. */
export const picSeatOnly = (k) => picsOnly(k) && k !== 'pic/me';
const forDevice = (records, store, did) => (did === undefined ? records
  : records.filter((r) => (knowsTopics(store, did) || !topicsOnly(r.k)) && (knowsBlocks(store, did) || !blocksOnly(r.k)) && (knowsPins(store, did) || !pinsOnly(r.k)) && (knowsPictures(store, did) || !picsOnly(r.k))));
// Pictures (UI-API.md "Pictures"): at most PICTURE_MAX bytes each (page.mjs takes no larger), its record at most PIC_RECORD_MAX
// bytes (JCS; the base64 and its fields), a sync carrying pictures at most PICS_SYNC_MAX bytes in all (two of the largest).
export const PICTURE_MAX = 64 * 1024, PIC_RECORD_MAX = 96 * 1024, PICS_SYNC_MAX = 192 * 1024;
export const PICTURE_TYPES = Object.freeze(['image/jpeg', 'image/webp']);
const PIC_B64_MAX = Math.ceil(PICTURE_MAX / 3) * 4;
/** A picture's rev, as the page names it (a change mark, FNV-1a of its base64 and its length; not a check of anything). */
export function pictureRev(data, n) {
  let x = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) { x ^= data.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
  return `${x.toString(36)}${n.toString(36)}`;
}
/** A picture's file name among the page's (store.readPicture): me; l-… or t-… and 16 hex of its subject's SHA-256. */
export const pictureFile = (key) => (key === 'me' ? 'me' : `${key[0]}-${bytesToHex(sha256(utf8ToBytes(key.slice(2)))).slice(0, 16)}`);
/** The bytes base64 text of canonical form stands for (its length less the padding). */
const b64Size = (t) => (t.length / 4) * 3 - (t.endsWith('==') ? 2 : t.endsWith('=') ? 1 : 0);
/**
 * The pictures of the page's data (data.pics: me, l:<DID>, t:<DID>; a group's stay on their device) → { me?, <DID>?: { type,
 * data, local? } }, a contact's as it shows: the local one, else theirs. read(key) → its bytes as base64, or null.
 */
export function picturesOf(pics, read) {
  const out = {};
  if (!isObject(pics)) return out;
  const one = (key, local) => {
    const p = pics[key];
    if (!isObject(p) || !PICTURE_TYPES.includes(p.type)) return null;
    let data = null;
    try { data = read(key); } catch {}
    return typeof data === 'string' && data !== '' ? { type: p.type, data, ...(local && { local: true }) } : null;
  };
  const me = one('me', false);
  if (me) out.me = me;
  const dids = new Set(Object.keys(pics).map((k) => /^[lt]:(did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128})$/.exec(k)?.[1]).filter(Boolean));
  for (const d of [...dids].sort()) { const v = one(`l:${d}`, true) ?? one(`t:${d}`, false); if (v) out[d] = v; }
  return out;
}
// Pins: a chat's subject (a contact's chat key, or group/<gid>), at most PINS_MAX messages pinned in one chat.
export const PINS_MAX = 50;
const PIN_ID = (id) => CHAT_KEY.test(id) || /^group\/[A-Za-z0-9_.-]{1,128}$/.test(id);
const MID = /^[A-Za-z0-9_.:-]{1,128}$/;
/** A page's chat id (a chat key: did or did#topic; a group's gid) → its pin record's subject (did[/topic] | group/<gid>). */
export const pinSubject = (chat) => (String(chat).startsWith('did:') ? String(chat).replace('#', '/') : `group/${chat}`);
/** A pin record's subject → the page's chat id. */
export const pinChat = (id) => (id.startsWith('group/') ? id.slice(6) : id.replace('/', '#'));
// A storage record (design/storage.md): its forms and fields.
const STORAGE_ID = /^(rules|chat\/did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}|group\/[0-9a-f]{32}|free\/[0-9a-f]{12})$/;
export const STORAGE_RULES = Object.freeze(['days', 'cap']), STORAGE_CHAT = Object.freeze(['keep', 'days', 'both']), STORAGE_FREE = Object.freeze(['chat', 'group', 'upto', 'msgs', 'only', 'own', 'at', 'done']), STORAGE_GROUP = Object.freeze(['keep', 'days']);
// done: one tag per device (doneTag), as many as a device list holds (device.mjs: 64), so a record stays far under RECORD_MAX.
export const STORAGE_ONLY_MAX = 40, STORAGE_DONE_MAX = 64;
/** A device's tag in a free record's done: the first 8 hex of the SHA-256 of its DID (no DIDs repeated in a 4 KB record). */
export const doneTag = (did) => bytesToHex(sha256(utf8ToBytes(String(did)))).slice(0, 8);
// A market entry's record may carry its cover inline (catalog.mjs: a preview of at most 24 KB, base64).
export const MARKET_ENTRY_MAX = 40 * 1024;
export const MARKET_SELLER = Object.freeze(['name', 'country', 'vat_id', 'currency', 'hours', 'lang', 'monero', 'stripe_link', 'coin', 'bank', 'address', 'contact', 'visibility']);
// catalog.mjs ENTRY_KEYS (test-sync checks they agree).
export const MARKET_ENTRY = Object.freeze(['id', 'kind', 'cat', 'title', 'gross', 'gross_max', 'vat_rate', 'unit', 'qty', 'settle', 'badge', 'text', 'cover', 'gallery', 'media', 'stickers', 'access', 'link_days', 'i18n', 'digital', 'vis', 'exclude', 'format', 'session', 'stream']);
const MARKET_ID = /^(seller|entry\/[a-z0-9]{4,12}|hide\/did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}(\/[a-z0-9]{4,12})?|dismiss\/did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}\/[a-z0-9]{4,12}\/[0-9a-f]{12})$/;
export const SETTINGS = Object.freeze(['relay', 'relays', 'seen', 'new_tier', 'new_presence', 'alerts', 'people', 'restore_age', 'market']);
// How far back a new device of the list gets the seat's history at its join (multi-device M4, "restore age"): the
// setting restore_age, a week when unset; all: everything the seat holds.
export const RESTORE_AGES = Object.freeze({ day: 86400, week: 7 * 86400, month: 30 * 86400, all: null });
export const RESTORE_AGE_DEFAULT = 'week';
/** The restore age's seconds (null: everything) for a setting's value; anything else: the default's. */
export const restoreAgeOf = (v) => (Object.hasOwn(RESTORE_AGES, v) ? RESTORE_AGES[v] : RESTORE_AGES[RESTORE_AGE_DEFAULT]);
/** The Items a new device gets at its join: those of the seat's history (Items, any order) within the restore age, oldest first. */
export const joinItems = (items, { age, now }) => items.filter((it) => age === null || it.at >= now - age).sort((a, b) => a.at - b.at);
// Settings that stay on their device (design multi-device §2): never a record.
export const LOCAL_SETTINGS = Object.freeze(['relay_media', 'ring_calls', 'look', 'lock', 'stay', 'wallet', 'prices', 'currency']);
const FIELDS = Object.freeze({
  contact: ['name', 'kind', 'tier', 'presence', 'did', 'words', 'ours', 'kin', 'relay', 'paired'],
  group: ['name', 'kind', 'members', 'admins', 'home'],
  agent: ['name', 'did', 'n', 'j', 'tier', 'placed'],
  setting: ['value'],
  read: ['upto'],
  tag: ['tags'],
  topic: TOPIC_FIELDS,
  archive: ['at'],
  block: ['at'],
  pin: ['at'],
  pins: ['msgs', 'mids'],
  pic: ['type', 'data', 'rev', 'local'],
});

const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const DID = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}$/;
const GROUP_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const bytesOf = (x) => utf8ToBytes(canonicalize(x)).length;
const int = (n, lo = 0) => Number.isSafeInteger(n) && n >= lo;

// ---------------------------------------------------------------- no keys

// What a key or a secret looks like as text: 64 or more hex digits (a seed, a root, a pair key), a
// multibase base58 key (z…, 40 or more characters, outside a DID), or a PEM block. A field name that
// names one (key, secret, seed, root, priv) is refused as well, at any depth.
const KEYISH = [/^[0-9a-fA-F]{64,}$/, /^z[1-9A-HJ-NP-Za-km-z]{40,}$/, /-----BEGIN /];
const KEY_FIELD = /key|secret|seed|root|priv|mnemonic|words_secret/i;
/** Whether a string looks like key material (and is not a DID). */
export const looksLikeKey = (s) => typeof s === 'string' && !s.startsWith('did:') && KEYISH.some((re) => re.test(s));
// A value of a record: null, booleans, whole or finite numbers, strings (at most 1,024 characters), arrays
// (at most 1,000) and objects (depth 4) of those; no key material anywhere.
function checkValue(v, where, depth = 0, max = 1024) {
  if (v === null || typeof v === 'boolean') return;
  if (typeof v === 'number') { if (!Number.isFinite(v)) fail('sync_record', `${where}: a finite number`); return; }
  if (typeof v === 'string') {
    if (v.length > max) fail('sync_record', `${where}: at most ${max.toLocaleString('en')} characters`);
    if (looksLikeKey(v)) fail('sync_key', `${where}: looks like a key or a secret: records carry none`);
    return;
  }
  if (depth >= 4) fail('sync_record', `${where}: nested too deep`);
  if (Array.isArray(v)) {
    if (v.length > 1000) fail('sync_record', `${where}: at most 1,000 entries`);
    v.forEach((x, i) => checkValue(x, `${where}[${i}]`, depth + 1, max));
    return;
  }
  if (!isObject(v)) fail('sync_record', `${where}: not JSON`);
  for (const [k, x] of Object.entries(v)) {
    if (KEY_FIELD.test(k)) fail('sync_key', `${where}.${k}: a field named like a key: records carry none`);
    checkValue(x, `${where}.${k}`, depth + 1, max);
  }
}

// ---------------------------------------------------------------- records

/** The kind and subject of a record key: { kind, id }; sync_record when it is none of KINDS' forms. */
export function readKey(k) {
  if (typeof k !== 'string' || k.length > 200) fail('sync_record', 'k: a record key');
  const at = k.indexOf('/'), kind = k.slice(0, at), id = k.slice(at + 1);
  if (at < 1 || !KINDS.includes(kind)) fail('sync_record', `k ${JSON.stringify(k)}: ${KINDS.map((x) => `${x}/…`).join(', ')}`);
  const good = kind === 'group' ? GROUP_ID.test(id) : kind === 'agent' ? /^(0|[1-9]\d{0,8})$/.test(id) : kind === 'setting' ? SETTINGS.includes(id) : kind === 'market' ? MARKET_ID.test(id) : kind === 'storage' ? STORAGE_ID.test(id) : kind === 'topic' ? TOPIC_KEY.test(id) : kind === 'read' || kind === 'archive' ? CHAT_KEY.test(id) : kind === 'pin' || kind === 'pins' ? PIN_ID(id) : kind === 'pic' ? id === 'me' || DID.test(id) : DID.test(id);
  if (!good) fail('sync_record', `k ${JSON.stringify(k)}: ${kind === 'setting' ? `a setting of ${SETTINGS.join(', ')}` : kind === 'agent' ? 'agent/<worker index>' : kind === 'group' ? 'group/<id>' : kind === 'market' ? 'market/seller, market/entry/<id>, market/hide/<did>[/<entry>], market/dismiss/<did>/<entry>/<rev>' : kind === 'storage' ? 'storage/rules, storage/chat/<DID>, storage/free/<12 hex>' : kind === 'topic' ? 'topic/<original DID>/<topic id>' : kind === 'read' || kind === 'archive' ? `${kind}/<original DID>[/<topic id>]` : kind === 'pin' || kind === 'pins' ? `${kind}/<original DID>[/<topic id>] or ${kind}/group/<id>` : kind === 'pic' ? 'pic/me or pic/<original DID>' : `${kind}/<original DID>`}`);
  return { kind, id };
}

/** A market record's fields by its key: the seller, an entry, a hide, a dismiss. */
const marketFields = (k) => (k === 'market/seller' ? MARKET_SELLER : k.startsWith('market/entry/') ? MARKET_ENTRY : k.startsWith('market/hide/') ? ['title', 'name', 'words', 'at'] : []);
const storageFields = (k) => (k === 'storage/rules' ? STORAGE_RULES : k.startsWith('storage/chat/') ? STORAGE_CHAT : k.startsWith('storage/group/') ? STORAGE_GROUP : STORAGE_FREE);
const DAYS = [7, 30, 90, 365], CAPS = [2, 5, 10, 20];
/** A storage record's values (the fields' names are checked already). */
function checkStorage(k, val) {
  const bad = (m) => fail('sync_record', `${k}: ${m}`), has = (f) => val[f] !== undefined;
  if (k === 'storage/rules') {
    if (has('days') && !(val.days === 0 || DAYS.includes(val.days))) bad('days, 0 or one of 7, 30, 90, 365');
    if (has('cap') && !(val.cap === 0 || CAPS.includes(val.cap))) bad('cap, 0 or one of 2, 5, 10, 20 (GB)');
  } else if (k.startsWith('storage/chat/')) {
    if (has('keep') && val.keep !== 'forever') bad('keep, "forever"');
    if (has('days') && !DAYS.includes(val.days)) bad('days, one of 7, 30, 90, 365');
    if (has('keep') && has('days')) bad('keep or days, not both');
    if (has('both') && !['off', 'mine', 'theirs', 'on'].includes(val.both)) bad('both, off, mine, theirs or on');
  } else if (k.startsWith('storage/group/')) {
    if (has('keep') && val.keep !== 'forever') bad('keep, "forever"');
    if (has('days') && !DAYS.includes(val.days)) bad('days, one of 7, 30, 90, 365');
    if (has('keep') && has('days')) bad('keep or days, not both');
  } else if (has('group')) {
    // A group's media freed on all my devices: bytes only (its messages stay, for me and for the others).
    if (typeof val.group !== 'string' || !/^[0-9a-f]{32}$/.test(val.group) || has('chat')) bad('group, a group id (32 hex), without chat');
    for (const f of ['upto', 'at']) if (!int(val[f], 1)) bad(`${f}, unix seconds`);
    if (val.msgs !== false || has('only') || has('own')) bad('a group\'s free: msgs false, no only or own');
  } else {
    if (!(val.chat === 'all' || (typeof val.chat === 'string' && DID.test(val.chat)))) bad('chat, a DID or "all"');
    for (const f of ['upto', 'at']) if (!int(val[f], 1)) bad(`${f}, unix seconds`);
    if (typeof val.msgs !== 'boolean') bad('msgs, true or false');
    if (has('own') && !(int(val.own) && val.msgs === true && !has('only'))) bad('own, unix seconds (0: none), with msgs true and no only');
    if (has('only')) {
      const ok = Array.isArray(val.only) && val.only.length >= 1 && val.only.length <= STORAGE_ONLY_MAX && val.chat !== 'all' && val.msgs === true
        && val.only.every((d) => isObject(d) && Object.keys(d).every((x) => ['h', 'by', 'at'].includes(x)) && typeof d.h === 'string' && /^[0-9a-f]{16}$/.test(d.h) && (d.by === 's' || d.by === 'r') && int(d.at));
      if (!ok) bad(`only, 1 to ${STORAGE_ONLY_MAX} messages { h, by, at } of one chat, with msgs true`);
    }
  }
  if (k.startsWith('storage/free/') && has('done') && !(Array.isArray(val.done) && val.done.length <= STORAGE_DONE_MAX && val.done.every((d) => typeof d === 'string' && /^[0-9a-f]{8}$/.test(d)) && new Set(val.done).size === val.done.length)) bad(`done, at most ${STORAGE_DONE_MAX} device tags (doneTag, 8 hex), each once`);
}
function checkVal(kind, val, k) {
  if (!isObject(val)) fail('sync_record', `${k}: val, an object`);
  const fields = kind === 'market' ? marketFields(k) : kind === 'storage' ? storageFields(k) : FIELDS[kind];
  const extra = Object.keys(val).filter((f) => !fields.includes(f));
  if (extra.length) fail(KEY_FIELD.test(extra[0]) ? 'sync_key' : 'sync_record', `${k}: no field ${JSON.stringify(extra[0])} in a ${kind} record (${fields.join(', ') || 'none'})`);
  // A picture's bytes are base64 (no text to look for keys in): its own checks.
  if (kind === 'pic') { checkPic(k, val); return; }
  checkValue(val, k, 0, k.startsWith('market/entry/') ? MARKET_ENTRY_MAX : 1024);
  const str = (f, max = 200) => { if (val[f] !== undefined && val[f] !== null && (typeof val[f] !== 'string' || val[f].length > max)) fail('sync_record', `${k}: ${f}, text of at most ${max} characters`); };
  const did = (f) => { if (val[f] !== undefined && val[f] !== null && (typeof val[f] !== 'string' || !DID.test(val[f]))) fail('sync_record', `${k}: ${f}, a DID`); };
  const dids = (f) => { if (val[f] !== undefined && (!Array.isArray(val[f]) || val[f].length > 1000 || val[f].some((x) => typeof x !== 'string' || !DID.test(x)))) fail('sync_record', `${k}: ${f}, DIDs`); };
  if (kind === 'contact') { str('name'); str('kind', 20); str('tier', 20); str('words'); str('relay'); did('did'); }
  else if (kind === 'group') { str('name'); str('home'); dids('members'); dids('admins'); if (val.kind !== undefined && val.kind !== 1 && val.kind !== 2) fail('sync_record', `${k}: kind 1 or 2`); }
  else if (kind === 'agent') { str('name'); did('did'); str('tier', 20); str('placed', 20); for (const f of ['n', 'j']) if (val[f] !== undefined && !int(val[f])) fail('sync_record', `${k}: ${f}, a whole number`); }
  else if (kind === 'read') { if (!int(val.upto)) fail('sync_record', `${k}: upto, a whole number`); }
  else if (kind === 'tag') { if (!Array.isArray(val.tags) || val.tags.length > 64 || val.tags.some((x) => typeof x !== 'string' || x.length > 64)) fail('sync_record', `${k}: tags, at most 64 texts`); }
  else if (kind === 'setting' && !('value' in val)) fail('sync_record', `${k}: value`);
  else if (kind === 'market' && k.startsWith('market/entry/') && val.id !== k.slice(13)) fail('sync_record', `${k}: id, the entry's own`);
  else if (kind === 'storage') checkStorage(k, val);
  else if (kind === 'topic') {
    if (typeof val.name !== 'string' || val.name.trim() === '' || [...val.name].length > 48) fail('sync_record', `${k}: name, 1 to 48 characters`);
    if (typeof val.icon !== 'string' || val.icon.length > 32) fail('sync_record', `${k}: icon, one emoji or ""`);
    if (val.by !== 'me' && val.by !== 'them') fail('sync_record', `${k}: by, me or them`);
    if (!int(val.at)) fail('sync_record', `${k}: at, unix seconds`);
    if (!TOPIC_STATES.includes(val.state)) fail('sync_record', `${k}: state, ${TOPIC_STATES.join(', ')}`);
    if (val.keep !== undefined && val.keep !== true) fail('sync_record', `${k}: keep, true or absent`);
  } else if ((kind === 'archive' || kind === 'block' || kind === 'pin') && !int(val.at)) fail('sync_record', `${k}: at, unix seconds`);
  else if (kind === 'pins') {
    const group = k.startsWith('pins/group/'), list = group ? val.mids : val.msgs;
    if ((group ? val.msgs : val.mids) !== undefined || !Array.isArray(list) || list.length < 1 || list.length > PINS_MAX) fail('sync_record', `${k}: ${group ? 'mids' : 'msgs'}, 1 to ${PINS_MAX} messages`);
    const good = group ? list.every((m) => typeof m === 'string' && MID.test(m))
      : list.every((d) => isObject(d) && Object.keys(d).every((x) => ['h', 'by', 'at'].includes(x)) && typeof d.h === 'string' && /^[0-9a-f]{16}$/.test(d.h) && (d.by === 's' || d.by === 'r') && int(d.at));
    if (!good || new Set(list.map((x) => canonicalize(x))).size !== list.length) fail('sync_record', `${k}: ${group ? 'mids: message ids' : 'msgs: { h, by, at } each'}, each once`);
  }
}

/** A picture record's value: its type, its bytes (canonical base64, 1 to PICTURE_MAX, a JPEG's or a WebP's first bytes), its rev. */
function checkPic(k, val) {
  const bad = (m) => fail('sync_record', `${k}: ${m}`);
  if (!PICTURE_TYPES.includes(val.type)) bad('type, image/jpeg or image/webp');
  const d = val.data;
  if (typeof d !== 'string' || d.length === 0 || d.length % 4 !== 0 || d.length > PIC_B64_MAX || !/^[A-Za-z0-9+/]+={0,2}$/.test(d)) bad(`data, base64 of at most ${PICTURE_MAX / 1024} KB`);
  const n = b64Size(d), head = unb64(d.slice(0, 24));
  if (n < 1 || n > PICTURE_MAX || !head) bad(`data, a picture of at most ${PICTURE_MAX / 1024} KB`);
  const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff, webp = head.length >= 12 && String.fromCharCode(...head.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...head.subarray(8, 12)) === 'WEBP';
  if (!(val.type === 'image/jpeg' ? jpeg : webp)) bad(`data, not a ${val.type === 'image/jpeg' ? 'JPEG' : 'WebP'} picture`);
  if (val.rev !== pictureRev(d, n)) bad('rev, the picture\'s own (pictureRev)');
  if (val.local !== undefined && (val.local !== true || k === 'pic/me')) bad('local, true on a contact\'s picture only');
}

/**
 * A record checked: its key, t, by, del, its value's fields for its kind (no key material), at most
 * RECORD_MAX bytes; t at most SKEW ahead of `now` when now is given. → the record as it goes on the wire
 * (only k, t, by, del?, val).
 */
export function checkRecord(r, { now } = {}) {
  if (!isObject(r)) fail('sync_record', 'a record: an object');
  const extra = Object.keys(r).filter((f) => !['k', 't', 'by', 'del', 'val'].includes(f));
  if (extra.length) fail('sync_record', `a record: no field ${JSON.stringify(extra[0])} (k, t, by, del, val)`);
  const { kind } = readKey(r.k);
  if (!int(r.t, 1)) fail('sync_record', `${r.k}: t, unix seconds`);
  if (now !== undefined && r.t > now + SKEW) fail('sync_time', `${r.k}: t ${r.t} is ahead of this clock (${now}): check the editing device's clock`);
  if (typeof r.by !== 'string' || !DID.test(r.by)) fail('sync_record', `${r.k}: by, the editing device's DID`);
  if (r.del !== undefined && r.del !== true) fail('sync_record', `${r.k}: del, true or absent`);
  if (r.del === true) { if (r.val !== null) fail('sync_record', `${r.k}: a deletion carries val null`); }
  else checkVal(kind, r.val, r.k);
  const w = { k: r.k, t: r.t, by: r.by, ...(r.del === true && { del: true }), val: r.del === true ? null : r.val };
  const n = bytesOf(w), max = r.k.startsWith('market/entry/') ? MARKET_ENTRY_MAX : picsOnly(r.k) ? PIC_RECORD_MAX : RECORD_MAX;
  if (n > max) fail('sync_record_size', `${r.k}: ${n} bytes, at most ${max}`);
  return w;
}
/** The wire form of a stored record (the local stamp `s` dropped). */
export const wire = (r) => ({ k: r.k, t: r.t, by: r.by, ...(r.del === true && { del: true }), val: r.del === true ? null : r.val });

/** Whether record a wins over b (b may be absent): higher t; then the device earlier in `order`; then the higher JCS. */
export function wins(a, b, order = []) {
  if (!b) return true;
  if (a.t !== b.t) return a.t > b.t;
  const rank = (d) => { const i = order.indexOf(d); return i < 0 ? order.length : i; };
  const ra = rank(a.by), rb = rank(b.by);
  if (ra !== rb) return ra < rb;
  const ja = canonicalize(wire(a)), jb = canonicalize(wire(b));
  return ja > jb;
}

// ---------------------------------------------------------------- the store (one per identity file, 0600)

/**
 * A device's records as kept beside its identity (x.json → x.records.json), and the seat's beside the operator's:
 *   { v, operator, seq, ack, peer, records: { k: Record & { s } }, base, peers, pending }
 * seq: this side's counter (syncs sent; at the seat, forwards); ack: (device) the highest of its seqs the seat
 * took; peer: (device) the highest seat seq taken; s: (seat) the seat seq at which the record last changed;
 * base: (seat) k → SHA-256 of the value its own files last gave (fold); peers: (seat) device DID → the highest
 * seq taken from it; pending: (device) k → the seq it went in (0: not yet), until the seat acks it.
 */
export const emptyStore = (operator) => ({ v: RECORDS_V, operator, seq: 0, ack: 0, peer: 0, records: {}, base: {}, peers: {}, pending: {} });
/** A store read back (JSON text or object), its shape checked; a missing field takes its empty value. */
export function readStore(x, { operator } = {}) {
  const s = typeof x === 'string' ? JSON.parse(x) : x;
  if (!isObject(s) || s.v !== RECORDS_V) fail('sync_store', `not a ${RECORDS_V} store`);
  if (operator !== undefined && s.operator !== operator) fail('sync_store', `the records of ${s.operator}, not of ${operator}`);
  const out = { ...emptyStore(s.operator), ...s };
  for (const f of ['seq', 'ack', 'peer']) if (!int(out[f])) fail('sync_store', `${f}: a whole number`);
  for (const f of ['records', 'base', 'peers', 'pending']) if (!isObject(out[f])) fail('sync_store', `${f}: an object`);
  return out;
}

/**
 * Deletions older than TOMBSTONE_S dropped. → how many. What they leave behind (low-water marks, kept in the store): `low`,
 * the newest t of a deletion dropped, at or below which seatTake takes no device edit for a key it holds nothing of (an edit
 * older than a deletion no longer kept would bring the deleted value back: sync_stale); `low_s`, the newest seat seq among them, before which a
 * device's state-ask is answered with everything (stateBody: it may still hold what those deletions removed).
 */
export function prune(store, now) {
  let n = 0;
  for (const [k, r] of Object.entries(store.records)) {
    if (r.del !== true || r.t >= now - TOMBSTONE_S) continue;
    if (!int(store.low) || r.t > store.low) store.low = r.t;
    if (int(r.s) && (!int(store.low_s) || r.s > store.low_s)) store.low_s = r.s;
    delete store.records[k]; delete store.pending[k]; n++;
  }
  return n;
}

/** Records merged into the store, last writer wins (each checked first: one bad record refuses the lot). → those that won, stored. */
export function merge(store, records, { order = [], now, s } = {}) {
  if (!Array.isArray(records)) fail('sync_message', 'records: a list');
  const rs = records.map((r) => checkRecord(r, { now })), won = [];
  for (const r of rs) {
    const cur = store.records[r.k];
    if (cur && canonicalize(wire(cur)) === canonicalize(r)) continue;
    if (!wins(r, cur, order)) continue;
    store.records[r.k] = { ...r, ...(s !== undefined && { s }) };
    won.push(r);
  }
  return won;
}

/** A local edit on a device: the record by this device at `now`, merged; when it won, pending until the seat acks. → the record, or null (a newer one stands). */
export function edit(store, k, val, { by, now, order = [] }) {
  const r = val === null ? { k, t: now, by, del: true, val: null } : { k, t: now, by, val };
  const won = merge(store, [r], { order, now });
  if (!won.length) return null;
  store.pending[k] = 0;
  return won[0];
}

// ---------------------------------------------------------------- the device side

/**
 * The syncs a device sends: its pending records (those still its own edits), in messages of at most
 * SYNC_MAX bytes, each with the next seq. Re-sends what was sent and not acked yet. → [message].
 */
export function outgoing(store, { by, topics = false, blocks = false, pins = false, pictures = false }) {
  const recs = [];
  for (const k of Object.keys(store.pending).sort()) {
    const r = store.records[k];
    if (!r || r.by !== by || seatOnly(k) || picSeatOnly(k)) { delete store.pending[k]; continue; }   // a newer edit from elsewhere stands (or the seat's alone): nothing to send
    // A pin record only to a seat that said pins: 1 (seat_pins): an older seat refuses the whole sync for one key it does
    // not know (read marks and names with it). It waits, pending, until the seat says it.
    if (pinsOnly(k) && store.seat_pins !== 1) continue;
    // My picture (pic/me) the same: only to a seat that said pictures: 1 (seat_pictures).
    if (picsOnly(k) && store.seat_pictures !== 1) continue;
    recs.push(wire(r));
  }
  // topics: this device knows topics (its app), said in every sync: the seat sends it the topics' records from then on.
  // blocks: the same for the block records; pins for the pin records.
  const msgs = chunk(recs).map((records) => ({ v: DEVICE_V, typ: 'sync', seq: ++store.seq, ack: store.peer, records, ...(topics && { topics: 1 }), ...(blocks && { blocks: 1 }), ...(pins && { pins: 1 }), ...(pictures && { pictures: 1 }) }));
  for (const m of msgs) for (const r of m.records) store.pending[r.k] = m.seq;
  return msgs;
}

/**
 * Records cut into lists whose sync message stays within max bytes (JCS); the pictures' apart, in lists of their own within
 * PICS_SYNC_MAX (a sync without one stays within SYNC_MAX, as an older device reads it).
 */
export function chunk(records, max = SYNC_MAX) {
  return [...cut(records.filter((r) => !picsOnly(r.k)), max), ...cut(records.filter((r) => picsOnly(r.k)), Math.max(max, PICS_SYNC_MAX))];
}
function cut(records, max) {
  const head = bytesOf({ v: DEVICE_V, typ: 'sync', seq: Number.MAX_SAFE_INTEGER, ack: Number.MAX_SAFE_INTEGER, records: [] });
  const out = [];
  let cur = [], size = head;
  for (const r of records) {
    const n = bytesOf(r) + 1;
    if (head + n > max) fail('sync_record_size', `${r.k}: too large for one sync`);
    if (size + n > max && cur.length) { out.push(cur); cur = []; size = head; }
    cur.push(r); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * A sync message's shape and size checked (records each checked at merge): within PICS_SYNC_MAX when it holds pictures
 * alone (chunk keeps them apart), else within SYNC_MAX, a picture among them or not. → the message.
 */
export function readSync(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'sync') fail('sync_message', `not a ${DEVICE_V} sync`);
  if (!int(m.seq) || !int(m.ack) || !Array.isArray(m.records)) fail('sync_message', 'sync: seq, ack, records');
  const n = bytesOf(m), max = m.records.length && m.records.every((r) => isObject(r) && picsOnly(r.k)) ? PICS_SYNC_MAX : SYNC_MAX;
  if (n > max) fail('sync_size', `a sync of ${n} bytes, at most ${max}: send several`);
  return m;
}

/**
 * The device takes a sync from the seat: the records merged, its own acked edits no longer pending, the
 * seat's seq noted. A gap (the seat's seq jumped past the next one): → gap, the seq to ask a state since.
 * → { won, gap: null | since }.
 */
export function takeSync(store, m, { order = [], now }) {
  readSync(m);
  const won = merge(store, m.records, { order, now });
  if (m.ack > store.ack) store.ack = Math.min(m.ack, store.seq);
  for (const [k, q] of Object.entries(store.pending)) if (q > 0 && q <= store.ack) delete store.pending[k];
  // pins: 1, the seat takes pin records (forwardFor, ackFor say it): this device's pins go from now on.
  if (m.pins === 1) store.seat_pins = 1;
  // pictures: 1, the seat takes pic/me from here and sends the pictures (pictureSyncs): this device's picture goes from now on.
  if (m.pictures === 1) store.seat_pictures = 1;
  let gap = null;
  if (m.records.length && m.seq > store.peer + 1) gap = store.peer;
  if (m.seq > store.peer) store.peer = m.seq;
  return { won, gap };
}

// ---------------------------------------------------------------- the seat side

/**
 * The seat takes a sync from device `from` (a live device of the list: the caller checks): every record's
 * `by` must be `from` (a device sends its own edits only); of a contact record only its name and tier, the rest kept as
 * the seat's copy has it. → the records that won (refused: [{ k, check }]).
 */
export function seatTake(store, m, { from, order = [], now }) {
  readSync(m);
  noteTopics(store, m, from);
  for (const r of m.records) if (!isObject(r) || r.by !== from) fail('sync_by', `a record by ${isObject(r) ? r.by : '?'} from ${from}: a device sends its own edits only`);
  // agent/* and group/* are the seat's alone (multi-device M2): refused one by one, the rest taken.
  for (const r of m.records) checkRecord(r, { now });   // every one checked first: a key anywhere refuses the lot
  // The seat's relay (setting/relay, setting/relays) is the seat's connection: a device's edit of it is refused, as a
  // device's page keeps its own connection where it is (page.mjs settingsIn).
  // A contact's picture (pic/<DID>) is the seat's to say too; my own (pic/me) any device sets.
  const refused = m.records.filter((r) => seatOnly(r.k) || SEAT_SETTINGS.has(r.k) || picSeatOnly(r.k)).map((r) => ({ k: r.k, check: 'sync_seat_only' }));
  // A contact record: a device says its name and tier only; the rest (did, words, kind, ours, presence, relay, …) is the
  // seat's copy, never a device's (a fake fingerprint, a kind that silences calls). A contact the seat has no copy of, or a
  // deletion: the seat's alone.
  const takes = [];
  for (const r of m.records.filter((x) => !seatOnly(x.k) && !SEAT_SETTINGS.has(x.k) && !picSeatOnly(x.k))) {
    // An edit at or below the low-water mark for a key the seat holds nothing of: it may be older than a deletion pruned
    // since (prune), so it would bring the deleted value back (a device away for months): refused.
    if (!store.records[r.k] && int(store.low) && r.t <= store.low) { refused.push({ k: r.k, check: 'sync_stale' }); continue; }
    if (!r.k.startsWith('contact/')) { takes.push(r); continue; }
    const cur = store.records[r.k];
    if (r.del === true || !cur || cur.del === true || !isObject(cur.val)) { refused.push({ k: r.k, check: 'sync_seat_only' }); continue; }
    takes.push({ ...r, val: { ...cur.val, ...(r.val.name !== undefined && { name: r.val.name }), ...(r.val.tier !== undefined && { tier: r.val.tier }) } });
  }
  const won = merge(store, takes, { order, now });
  if (m.seq > (store.peers[from] ?? 0)) store.peers[from] = m.seq;
  return Object.assign(won, { refused });
}

const SEAT_SETTINGS = new Set(['setting/relay', 'setting/relays']);
/** A device's word that it knows topics (topics: 1 in its sync or state-ask), kept in the seat's store (topics: { did: 1 }). */
function noteTopics(store, m, from) {
  if (m?.topics === 1 && typeof from === 'string' && store.topics?.[from] !== 1) (store.topics = isObject(store.topics) ? store.topics : {})[from] = 1;
  // blocks: 1, the same for the block records (blocksOnly), kept as blocks: { did: 1 }.
  if (m?.blocks === 1 && typeof from === 'string' && store.blocks?.[from] !== 1) (store.blocks = isObject(store.blocks) ? store.blocks : {})[from] = 1;
  // pins: 1, the same for the pin records (pinsOnly), kept as pins: { did: 1 }.
  if (m?.pins === 1 && typeof from === 'string' && store.pins?.[from] !== 1) (store.pins = isObject(store.pins) ? store.pins : {})[from] = 1;
  // pictures: 1, the same for the picture records (picsOnly), kept as pictures: { did: 1 }.
  if (m?.pictures === 1 && typeof from === 'string' && store.pictures?.[from] !== 1) (store.pictures = isObject(store.pictures) ? store.pictures : {})[from] = 1;
}
/** The seat takes a state-ask from device `from`: its since, and its word on topics noted. → since. */
export function seatAsk(store, m, { from }) {
  const since = readStateAsk(m);
  noteTopics(store, m, from);
  return since;
}

/** A device's own edit (edit), refused sync_seat_only for agent/* and group/*: those change at the seat only. */
export function deviceEdit(store, k, val, o) {
  if (seatOnly(k)) fail('sync_seat_only', `${k}: changed at the seat only (agents, groups and the market are its files)`);
  if (picSeatOnly(k)) fail('sync_seat_only', `${k}: a contact's picture changes at the seat only (pic/me: your own, from any device)`);
  return edit(store, k, val, o);
}

/**
 * What the seat writes back into its own files for records that won and are not its own edits (by ≠ self): a
 * contact's name and tier (the contact store), tags, read marks, settings and storage records (the page's data), my picture
 * (pictures: { me: { type, data } | null }). The rest
 * (kind, presence, words, a chat's Delete for both consent, …) are the seat's to say. → { contacts: [{ did, name?, tier? }],
 * tags: { did: [..] | null }, reads: { did: upto }, settings: { name: value | null }, storage: { k: val | null } }.
 */
export function writeBack(won, { self }) {
  const out = { contacts: [], tags: {}, reads: {}, settings: {}, storage: {}, pinned: {}, pins: {}, pictures: {} };
  for (const r of won) {
    if (!isObject(r) || r.by === self || seatOnly(r.k)) continue;
    let kind, id;
    try { ({ kind, id } = readKey(r.k)); } catch { continue; }
    const v = r.del === true ? null : r.val;
    if (kind === 'contact' && v) out.contacts.push({ did: id, ...(typeof v.name === 'string' && v.name.trim() !== '' && { name: v.name }), ...(TIERS.has(v.tier) && { tier: v.tier }) });
    else if (kind === 'tag') out.tags[id] = v && Array.isArray(v.tags) ? v.tags.slice() : null;
    // A topic's read mark: under its chat key (did#id, topics.mjs chatKey).
    else if (kind === 'read' && v && int(v.upto)) out.reads[id.replace('/', '#')] = v.upto;
    else if (kind === 'setting') out.settings[id] = v ? v.value : null;
    // A chat's consent (both) is the seat's to say: a standby's copy of it is never taken.
    else if (kind === 'storage') out.storage[r.k] = v && r.k.startsWith('storage/chat/') ? Object.fromEntries(Object.entries(v).filter(([f]) => f !== 'both')) : v;
    // Pins: under the page's chat id (did, did#id, a gid); null: unpinned, or no message pinned there any more.
    else if (kind === 'pin') out.pinned[pinChat(id)] = v && int(v.at) ? v.at : null;
    else if (kind === 'pins') out.pins[pinChat(id)] = v ? (v.mids ?? v.msgs).slice() : null;
    // My picture set (or removed: null) on a standby: the seat keeps it and sends it to the contacts. A contact's: never here.
    else if (kind === 'pic' && id === 'me') out.pictures.me = v ? { type: v.type, data: v.data } : null;
  }
  return out;
}

/**
 * The seat's own edits: what its files give now (`proj`, k → val, from project()) against what they gave
 * last time (base). A changed value is an edit by `by` at `now`; a key gone, a deletion. A device's newer
 * edit stays until the seat's files change that value again. → the records that won.
 */
export function fold(store, proj, { by, now, order = [] }) {
  const edits = [];
  for (const [k, val] of proj) {
    // A picture by its rev (its bytes hashed every round would cost a phone 64 KB each).
    const h = bytesToHex(sha256(utf8ToBytes(canonicalize(picsOnly(k) && isObject(val) ? { type: val.type, rev: val.rev, local: val.local === true } : val))));
    if (store.base[k] === h) continue;
    store.base[k] = h;
    const cur = store.records[k];
    if (cur && cur.del !== true && canonicalize(cur.val) === canonicalize(val)) continue;
    edits.push({ k, t: now, by, val });
  }
  for (const k of Object.keys(store.base)) {
    if (proj.has(k)) continue;
    delete store.base[k];
    const cur = store.records[k];
    if (cur && cur.del !== true) edits.push({ k, t: now, by, del: true, val: null });
  }
  return merge(store, edits, { order, now });
}

/**
 * A section the seat keeps in files of its own (the market's: market/…), which do not move with the seat: what those files
 * give now (`proj`, k → val, keys under `prefix`) against `mark` (k → the hash of the value those files last gave or took,
 * kept with them). A value changed there, or one no record has, is an edit by `by` at `now`; a key gone from them, a
 * deletion. Then every record of the section whose value the files do not hold is theirs to take: a new seat's empty
 * files get everything, an old seat's stale ones what changed since. → { won, apply: [record], mark } (the mark to keep
 * once applied: each record's hash, a deletion's "del").
 */
export function foldSection(store, proj, mark, { prefix, by, now, order = [] }) {
  const H = (v) => bytesToHex(sha256(utf8ToBytes(canonicalize(v)))), hashOf = (r) => (r.del === true ? 'del' : H(r.val));
  const mine = (k) => k.startsWith(prefix), had = isObject(mark) ? mark : {}, edits = [], kept = new Set();
  for (const [k, val] of proj) {
    if (!mine(k)) continue;
    const cur = store.records[k], h = H(val);
    if (had[k] === h && cur) continue;
    if (cur && cur.del !== true && canonicalize(cur.val) === canonicalize(val)) continue;
    // A value this module refuses (a key-like string, too large) stays off the records, and here as it is.
    try { checkRecord({ k, t: now, by, val }, { now }); } catch { kept.add(k); continue; }
    edits.push({ k, t: now, by, val });
  }
  for (const [k, h] of Object.entries(had)) {
    if (!mine(k) || proj.has(k) || h === 'del') continue;
    const cur = store.records[k];
    if (cur && cur.del !== true) edits.push({ k, t: now, by, del: true, val: null });
  }
  const won = merge(store, edits, { order, now }), apply = [], next = {};
  for (const k of Object.keys(store.records).filter(mine).sort()) {
    const r = store.records[k], h = hashOf(r), here = proj.has(k) ? H(proj.get(k)) : 'del';
    if (kept.has(k)) continue;
    if (h !== here) apply.push(wire(r));
    next[k] = h;
  }
  return { won, apply, mark: next };
}

/**
 * What the seat forwards after a round: the records that changed, stamped with the next seq (several
 * messages when larger than SYNC_MAX). → { seq, messages: [{ seq, records }] } (the caller adds each
 * device's ack: forwardFor).
 */
export function forward(store, changed) {
  const last = new Map();
  for (const r of changed) last.set(r.k, r);
  const parts = chunk([...last.values()].map(wire));
  const messages = parts.map((records) => {
    const seq = ++store.seq;
    for (const r of records) if (store.records[r.k]) store.records[r.k].s = seq;
    return { seq, records };
  });
  return { seq: store.seq, messages };
}
/** One forwarded part as device `did` gets it: with its ack (the highest seq of its the seat took); the topics' records only
 *  to a device that knows topics (a part with none left still goes, empty: its seq leaves no gap). */
//  pins: 1 says this seat takes pin records (a device sends its own only to a seat that said so: outgoing).
//  pictures: 1, the same for pic/me (and the picture records come: pictureSyncs).
export const forwardFor = (store, part, did) => ({ v: DEVICE_V, typ: 'sync', seq: part.seq, ack: store.peers[did] ?? 0, records: forDevice(part.records, store, did), pins: 1, pictures: 1 });
/** An ack alone for device `did` (no records: seq stays the seat's current). */
export const ackFor = (store, did) => ({ v: DEVICE_V, typ: 'sync', seq: store.seq, ack: store.peers[did] ?? 0, records: [], pins: 1, pictures: 1 });

// ---------------------------------------------------------------- state

/** A state-ask checked. → since. */
export function readStateAsk(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'state-ask' || !int(m.since)) fail('sync_message', 'state-ask: since, a whole number');
  return m.since;
}
/** A state-ask (topics: this device knows topics, said to the seat). */
export const stateAsk = (since, { topics = false, blocks = false, pins = false, pictures = false } = {}) => ({ v: DEVICE_V, typ: 'state-ask', since, ...(topics && { topics: 1 }), ...(blocks && { blocks: 1 }), ...(pins && { pins: 1 }), ...(pictures && { pictures: 1 }) });

/** The state body since seq `since` (0: every record, deletions too): { seq, since, records }, records in key order; did: the
 *  device it goes to (the topics' records only to one that knows topics; absent: all). A since before low_s: since 0. No
 *  picture in it (a phone takes only an inline state): pictureSyncs after it. */
export function stateBody(store, since = 0, did) {
  since = sinceOf(store, since);
  const records = forDevice(Object.keys(store.records).sort().filter((k) => !picsOnly(k)).map((k) => store.records[k]).filter((r) => since === 0 || (r.s ?? 0) > since).map(wire), store, did);
  return { seq: store.seq, since, records };
}
// Asked from before a deletion pruned since (prune's low_s): everything, so the device drops what that deletion removed.
const sinceOf = (store, since) => (since > 0 && int(store.low_s) && since < store.low_s ? 0 : since);
/**
 * The picture records that go with a state since `since` to device did (none to a device that never said pictures: 1): syncs
 * at the seat's current seq (the state's: no gap, nothing counted twice), each within PICS_SYNC_MAX. → [message].
 */
export function pictureSyncs(store, since, did) {
  if (!knowsPictures(store, did)) return [];
  since = sinceOf(store, since);
  const recs = Object.keys(store.records).filter(picsOnly).sort().map((k) => store.records[k]).filter((r) => since === 0 || (r.s ?? 0) > since).map(wire);
  return chunk(recs).map((records) => ({ v: DEVICE_V, typ: 'sync', seq: store.seq, ack: store.peers[did] ?? 0, records, pins: 1, pictures: 1 }));
}

const b64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { let t; try { t = atob(s); } catch { return null; } const u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };

/**
 * A state body as it goes: deflate-raw of its JCS (deflated: those bytes when given, the fixture's), its
 * sha256 and size, and the route: 'inline' (at most STATE_INLINE_MAX deflated bytes: the message carries
 * them as data) or 'file' (a sigelo-file/0 file, the message names it). → { bytes, sha256, size, route, message }.
 */
export async function packState(body, { deflated, max = STATE_INLINE_MAX, file } = {}) {
  const bytes = deflated ?? await deflateRaw(utf8ToBytes(canonicalize(body)));
  const sha = bytesToHex(sha256(bytes)), route = bytes.length <= max ? 'inline' : 'file';
  const message = { v: DEVICE_V, typ: 'state', seq: body.seq, since: body.since, sha256: sha, size: bytes.length, ...(route === 'inline' ? { data: b64(bytes) } : { file: file ?? `sigelo-state-${body.seq}.sgr` }) };
  return { bytes, sha256: sha, size: bytes.length, route, message };
}

/** A state message's shape (data inline or a file, one of them). → the message. */
export function readState(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'state') fail('sync_message', `not a ${DEVICE_V} state`);
  if (!int(m.seq) || !int(m.since) || typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256) || !int(m.size)) fail('sync_message', 'state: seq, since, sha256, size');
  if ((typeof m.data === 'string') === (m.file !== undefined)) fail('sync_message', 'state: data inline or a file, one of them');
  if (m.file !== undefined && (typeof m.file !== 'string' || m.file.length > 200)) fail('sync_message', 'state: file, a name');
  return m;
}
/** The deflated bytes of an inline state, checked against its sha256 and size. */
export function inlineBytes(m) {
  readState(m);
  const b = typeof m.data === 'string' ? unb64(m.data) : null;
  if (!b || b64(b) !== m.data) fail('sync_state', 'state: data, canonical base64');
  return checkBytes(m, b);
}
/** Bytes that came for state message m (inline or as its file), checked: sha256 and size. → the bytes. */
export function checkBytes(m, b) {
  if (b.length !== m.size || bytesToHex(sha256(b)) !== m.sha256) fail('sync_state', 'the state does not match its sha256: not taken');
  return b;
}
/** The state body from its deflated bytes: { seq, since, records } (each record checked), seq and since as the message says. */
export async function openState(m, bytes) {
  let body;
  try { body = parse(new TextDecoder('utf-8', { fatal: true }).decode(await inflateRaw(bytes, STATE_PLAIN_MAX))); } catch (e) { fail('sync_state', `the state does not read (${e.message})`); }
  if (!isObject(body) || Object.keys(body).some((k) => !['seq', 'since', 'records'].includes(k)) || body.seq !== m.seq || body.since !== m.since || !Array.isArray(body.records)) fail('sync_state', 'state: { seq, since, records }, as its message says');
  body.records.forEach((r) => checkRecord(r));
  return body;
}

/**
 * The device takes a state: since 0 replaces every record (its own edits still pending stay where they
 * win; the pictures stay: they come apart, pictureSyncs), else the records merge. The seat's seq is noted. → how many records changed.
 */
export function takeState(store, body, { order = [], now, by }) {
  let n = 0;
  if (body.since === 0) {
    const mine = Object.keys(store.pending).map((k) => store.records[k]).filter((r) => r && r.by === by);
    const before = canonicalize(Object.keys(store.records).sort().map((k) => wire(store.records[k])));
    // The pictures never come in a state (pictureSyncs bring them): the ones here stay.
    const pics = Object.entries(store.records).filter(([k]) => picsOnly(k));
    store.records = {};
    merge(store, body.records.filter((r) => !picsOnly(r?.k)), { order, now });
    for (const [k, r] of pics) store.records[k] ??= r;
    for (const r of mine) if (wins(r, store.records[r.k], order)) store.records[r.k] = wire(r);
    for (const k of Object.keys(store.pending)) if (store.records[k]?.by !== by) delete store.pending[k];
    n = before === canonicalize(Object.keys(store.records).sort().map((k) => wire(store.records[k]))) ? 0 : body.records.length;
    store.peer = body.seq;
  } else {
    n = merge(store, body.records, { order, now }).length;
    if (body.seq > store.peer) store.peer = body.seq;
  }
  return n;
}

// ---------------------------------------------------------------- what the seat's files give

const TIERS = new Set(['own', 'friend', 'quiet']);
/**
 * The records of the seat's own state, k → val (no keys: only the fields of each kind):
 *   contacts  carrier.contacts().contacts (the live ones; `skip`: DIDs left out, the devices of the list)
 *   data      the page's data (x.ui.json): settings, read_at, tags, kind
 *   roster    the keeper's workers { i: { name, did, n, placed, revoked? } }, keeper j; tiers: original DID → tier
 *   groups    [{ gid, name, v?, home?, members: [{ did, role }] }] (group.mjs and group2.mjs list())
 *   pictures  picturesOf(data.pics, …): mine and each live contact's, as pic/me and pic/<DID>
 */
export function project({ contacts = [], data = {}, roster = {}, j = null, groups = [], skip = [], self = null, pictures = {} } = {}) {
  const out = new Map(), put = (k, val) => { try { readKey(k); checkVal(readKey(k).kind, val, k); out.set(k, val); } catch {} };
  const kinds = isObject(data.kind) ? data.kind : {}, tiers = new Map();
  for (const c of contacts) {
    if (!c || c.revoked || typeof c.did !== 'string' || skip.includes(c.did)) continue;
    tiers.set(c.did, c.tier ?? null);
    // Blocked (store.mjs blocked, unix seconds): the seat's word to its standbys' pages.
    if (c.blocked === true || int(c.blocked_at, 1)) put(`block/${c.did}`, { at: int(c.blocked_at, 1) ? c.blocked_at : 1 });
    put(`contact/${c.did}`, {
      name: typeof c.name === 'string' ? c.name : null, kind: typeof kinds[c.did] === 'string' ? kinds[c.did] : c.kind_peer ?? null,
      tier: TIERS.has(c.tier) ? c.tier : null, presence: c.presence ?? null, did: c.current_did ?? c.did,
      words: typeof c.fingerprint === 'string' ? c.fingerprint : null, ours: typeof c.ours === 'boolean' ? c.ours : null,
      kin: isObject(c.kin) ? { operator: c.kin.operator ?? null, exp: c.kin.exp ?? null } : null, relay: c.relay ?? null, paired: c.pair !== null && c.pair !== undefined,
    });
  }
  const settings = isObject(data.settings) ? data.settings : {};
  for (const n of SETTINGS) if (settings[n] !== undefined) put(`setting/${n}`, { value: settings[n] });
  // read_at: the page's newest shown message of each contact by its iat (unix seconds, the seen receipt's), one
  // number on every device; data.read is the page's own history counter, meaningless elsewhere.
  // A topic's read mark (read_at under did#id) as read/<DID>/<id>.
  for (const [key, upto] of Object.entries(isObject(data.read_at) ? data.read_at : {})) { const [d, t] = key.split('#'); if (tiers.has(d) && int(upto)) put(t ? `read/${d}/${t}` : `read/${d}`, { upto }); }
  // Topics (design/topics.md §2): each live or deleted topic of a contact (data.topics), and the Archive's marks (data.archived).
  for (const [d, all] of Object.entries(isObject(data.topics) ? data.topics : {})) {
    if (!tiers.has(d) || !isObject(all)) continue;
    for (const [id, x] of Object.entries(all)) {
      if (!isObject(x) || !TOPIC_STATES.includes(x.state)) continue;
      put(`topic/${d}/${id}`, { name: x.name, icon: typeof x.icon === 'string' ? x.icon : '', by: x.by === 'them' ? 'them' : 'me', at: int(x.at) ? x.at : 0, state: x.state, ...(x.keep === true && { keep: true }) });
    }
  }
  for (const [key, at] of Object.entries(isObject(data.archived) ? data.archived : {})) { const [d, t] = key.split('#'); if (tiers.has(d) && int(at)) put(t ? `archive/${d}/${t}` : `archive/${d}`, { at }); }
  for (const [d, tags] of Object.entries(isObject(data.tags) ? data.tags : {})) if (tiers.has(d) && Array.isArray(tags) && tags.length) put(`tag/${d}`, { tags });
  // Pins (data.pinned: chat id → when pinned; data.pins: chat id → its pinned messages): a contact's chat, a group's, and the
  // chat with yourself (self: the operator's original DID, Saved messages).
  const pinOk = (chat) => { const d = String(chat).split('#')[0]; return !String(chat).startsWith('did:') || tiers.has(d) || (self !== null && d === self && !String(chat).includes('#')); };
  for (const [chat, at] of Object.entries(isObject(data.pinned) ? data.pinned : {})) if (pinOk(chat) && int(at)) put(`pin/${pinSubject(chat)}`, { at });
  for (const [chat, list] of Object.entries(isObject(data.pins) ? data.pins : {})) {
    if (!pinOk(chat) || !Array.isArray(list) || !list.length) continue;
    put(`pins/${pinSubject(chat)}`, String(chat).startsWith('did:') ? { msgs: list.slice(-PINS_MAX).map((d) => ({ h: d.h, by: d.by, at: d.at })) } : { mids: list.slice(-PINS_MAX) });
  }
  // Storage (design/storage.md): the rules, each chat's and group's exception, a chat's consent, the frees of the last FREE_KEEP_S.
  const sto = isObject(data.storage) ? data.storage : {}, both = isObject(data.both) ? data.both : {};
  if (isObject(sto.rules) && (sto.rules.days || sto.rules.cap)) put('storage/rules', { days: sto.rules.days ?? 0, cap: sto.rules.cap ?? 0 });
  for (const d of new Set([...Object.keys(isObject(sto.chats) ? sto.chats : {}), ...Object.keys(both)])) {
    if (!tiers.has(d)) continue;
    const x = sto.chats?.[d] ?? {}, b = both[d]?.state;
    const val = { ...(x.keep === 'forever' && { keep: 'forever' }), ...(int(x.days, 1) && x.keep !== 'forever' && { days: x.days }), ...(typeof b === 'string' && b !== 'off' && { both: b }) };
    if (Object.keys(val).length) put(`storage/chat/${d}`, val);
  }
  for (const [g, x] of Object.entries(isObject(sto.groups) ? sto.groups : {})) {
    const val = { ...(x?.keep === 'forever' && { keep: 'forever' }), ...(int(x?.days, 1) && x.keep !== 'forever' && { days: x.days }) };
    if (/^[0-9a-f]{32}$/.test(g) && Object.keys(val).length) put(`storage/group/${g}`, val);
  }
  for (const [id, v] of Object.entries(isObject(sto.frees) ? sto.frees : {})) put(`storage/free/${id}`, v);
  // Pictures (UI-API.md "Pictures"): mine, and each live contact's as the seat shows it; one that does not check stays off.
  for (const [id, x] of Object.entries(isObject(pictures) ? pictures : {})) {
    if ((id !== 'me' && !tiers.has(id)) || !isObject(x) || typeof x.data !== 'string' || x.data.length % 4 !== 0) continue;
    put(`pic/${id}`, { type: x.type, data: x.data, rev: pictureRev(x.data, b64Size(x.data)), ...(x.local === true && id !== 'me' && { local: true }) });
  }
  for (const [i, w] of Object.entries(roster)) {
    if (!w || w.revoked !== undefined || !/^(0|[1-9]\d*)$/.test(i)) continue;
    const orig = w.original ?? w.did;
    put(`agent/${i}`, { name: w.name ?? null, did: w.did ?? null, n: int(w.n) ? w.n : 0, ...(int(j, 1) && { j }), tier: tiers.get(orig) ?? null, placed: w.placed ?? null });
  }
  for (const g of groups) {
    if (!g || typeof g.gid !== 'string') continue;
    const ms = Array.isArray(g.members) ? g.members.filter((m) => m && typeof m.did === 'string') : [];
    put(`group/${g.gid}`, { name: g.name ?? null, kind: g.v === 2 ? 2 : 1, members: ms.map((m) => m.did), admins: ms.filter((m) => ['owner', 'admin', 'creator'].includes(m.role)).map((m) => m.did), ...(typeof g.home === 'string' && { home: g.home }) });
  }
  return out;
}
