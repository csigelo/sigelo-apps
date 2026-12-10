// SPDX-License-Identifier: AGPL-3.0-only
// Mirroring and replies between own devices (multi-device M2, design §3), contract sigelo-device/1: the seat (the one
// device that logs in as the operator) passes every message it receives or sends to each standby as an Item; a standby
// keeps them in its own history (never in inbox.log) and replies through the seat. Pure: shapes, sizes and checks only;
// carrier.mjs builds the Items in its inbox lock (setMirror), standby.mjs is a standby page's side, sigelo-agent's
// device rounds are the seat's (apps/agent/sigelo-agent-device.ts).
//
//   mirror    seat → device   { v, typ: "mirror", seq, items: [Item] }        at most MIRROR_MAX bytes (JCS); seq: the seat's
//                                                                              counter of mirrors to that device
//   send      device → seat   { v, typ: "send", rid, to, label?, content }   the seat sends content to contact `to` as the operator
//   sent      seat → device   { v, typ: "sent", rid, status, id?, check? }   status sent | queued | refused (check: why)
//   fetch     device → seat   { v, typ: "fetch", file }                       file: a file Item's id; the seat sends its bytes as
//                                                                              sigelo-file/0
//   handover  old seat → new  { v, typ: "handover", items: [Item] }          what the old seat took and never passed on (§1)
//   file-ask  seat → device   { v, typ: "file-ask", sha256, name? }          Get again among my devices (design/storage.md §6):
//             device → seat                                                  the seat asks its standbys for a freed file; a
//                                                                              standby asks the seat to find one (here or on them)
//   file-have device → seat   { v, typ: "file-have", sha256, have }          the answer: have true, the bytes follow as
//             seat → device   { …, asked?, silent? }                          sigelo-file/0 (at most FILE_ASK_MAX); the seat's
//                                                                              verdict to an asking standby: asked, how many
//                                                                              devices it asked; silent, how many did not answer
//
// Item = { id, dir: "in" | "out", contact, group?, label, iat, at, content?, file?: { id, name, size, sha256 }, cut?, rid? }
//   id: the carrier's message id (in) or outbox id (out); contact: the contact's original DID; iat: the sender's time;
//   at: when the seat took or sent it; content: the message (absent for a file: its metadata only, `fetch` on a tap);
//   cut: true when the content was larger than ITEM_MAX and left out (the seat's history has it whole); rid: an out Item
//   the seat sent for a standby's send, its request id (that standby files it as its own message, not a second one).
//   handover may carry snapshot (base64 of the old seat's sealed SGS1, its sessions) or, larger, snapshot_sha256 (those bytes
//   sent before as a sigelo-file/0 file): the new seat opens what it holds with them (M3, carrier.mjs mergeHeld).
// Records a device may not edit (the seat's alone): agent/* (the enrolment registry) and group/* (keys and rosters live
// in the group files): a sync carrying one is refused sync_seat_only.
import { canonicalize } from 'sigelo';
import { fail } from './kdf.mjs';

export const DEVICE_V = 'sigelo-device/1';
export const MIRROR_MAX = 192 * 1024, ITEM_MAX = 96 * 1024, TEXT_MAX = 100_000, MIRROR_ITEMS = 1000;
/** The labels a standby may send through the seat: a plain message, a reply's quote (re/…), a signed statement. */
// reply: a cluster node's `sigelo-agent reply` through the seat (agent seats, apps/agent/CLUSTER.md).
export const SEND_LABEL = /^(|reply|re\/[0-9a-f]{16}\/[sr]|sigelo-statement\/0)$/;
export const SEAT_ONLY = Object.freeze(['agent', 'group', 'market']);
const DID = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}$/;
const RID = /^[A-Za-z0-9_-]{8,64}$/, ID = /^[A-Za-z0-9_.:-]{1,128}$/, HEX64 = /^[0-9a-f]{64}$/;
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const int = (n, lo = 0) => Number.isSafeInteger(n) && n >= lo;
const enc = new TextEncoder();
const bytesOf = (x) => enc.encode(canonicalize(x)).length;

/** Whether a record key is the seat's alone (agent/*, group/*, market/*). */
export const seatOnly = (k) => typeof k === 'string' && SEAT_ONLY.includes(k.slice(0, k.indexOf('/')));

/** An Item checked (its fields, its size; content larger than ITEM_MAX is cut). → the Item as it goes. */
export function checkItem(x) {
  if (!isObject(x)) fail('mirror_item', 'an item: an object');
  const extra = Object.keys(x).filter((k) => !['id', 'dir', 'contact', 'group', 'label', 'iat', 'at', 'content', 'file', 'cut', 'rid'].includes(k));
  if (extra.length) fail('mirror_item', `an item: no field ${JSON.stringify(extra[0])}`);
  if (typeof x.id !== 'string' || !ID.test(x.id)) fail('mirror_item', 'id: a message id');
  if (x.dir !== 'in' && x.dir !== 'out') fail('mirror_item', 'dir: in or out');
  if (typeof x.contact !== 'string' || !DID.test(x.contact)) fail('mirror_item', 'contact: an original DID');
  if (x.group !== undefined && (typeof x.group !== 'string' || !ID.test(x.group))) fail('mirror_item', 'group: a group id');
  if (typeof x.label !== 'string' || x.label.length > 128) fail('mirror_item', 'label: text of at most 128 characters');
  if (!int(x.iat) || !int(x.at)) fail('mirror_item', 'iat, at: unix seconds');
  if (x.cut !== undefined && x.cut !== true) fail('mirror_item', 'cut: true or absent');
  if (x.rid !== undefined && (x.dir !== 'out' || typeof x.rid !== 'string' || !RID.test(x.rid))) fail('mirror_item', 'rid: a standby\'s request id, on an out item');
  if (x.file !== undefined) {
    const f = x.file;
    if (!isObject(f) || typeof f.id !== 'string' || !ID.test(f.id) || typeof f.name !== 'string' || f.name === '' || f.name.length > 255 || !int(f.size) || typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) fail('mirror_item', 'file: {id, name, size, sha256}');
    if (x.content !== undefined) fail('mirror_item', 'a file item carries its metadata only');
  }
  const out = { id: x.id, dir: x.dir, contact: x.contact, ...(x.group !== undefined && { group: x.group }), label: x.label, iat: x.iat, at: x.at,
    ...(x.content !== undefined && { content: x.content }), ...(x.file !== undefined && { file: { id: x.file.id, name: x.file.name, size: x.file.size, sha256: x.file.sha256 } }), ...(x.cut === true && { cut: true }), ...(x.rid !== undefined && { rid: x.rid }) };
  if (out.content !== undefined && bytesOf(out) > ITEM_MAX) { delete out.content; out.cut = true; }
  return out;
}

/**
 * The Item of what a carrier took or sent: an inbox message ({ id, from, label, content, iat, received }), a file item
 * ({ type: "file", id, from, label, name, size, sha256, iat, received }) or an outgoing one ({ out: true, id, to, label,
 * content, at }). → the Item (checked), or null when it is none of those.
 */
export function itemOf(m) {
  if (!isObject(m)) return null;
  try {
    if (m.out === true) return checkItem({ id: m.id, dir: 'out', contact: m.to, label: m.label ?? '', iat: m.at, at: m.at, ...(m.file ? { file: m.file } : { content: m.content }), ...(typeof m.rid === 'string' && { rid: m.rid }) });
    if (m.type === 'file') return checkItem({ id: m.id, dir: 'in', contact: m.from, label: m.label ?? '', iat: int(m.iat) ? m.iat : m.received, at: m.received, file: { id: m.id, name: m.name, size: m.size, sha256: m.sha256 } });
    return checkItem({ id: m.id, dir: 'in', contact: m.from, label: m.label ?? '', iat: int(m.iat) ? m.iat : m.received, at: m.received, content: m.content });
  } catch { return null; }
}

/** Items cut into mirror messages of at most max bytes (JCS), seqs from seq0 + 1. → [message]. */
export function mirrorMessages(items, seq0 = 0, max = MIRROR_MAX) {
  const head = bytesOf({ v: DEVICE_V, typ: 'mirror', seq: Number.MAX_SAFE_INTEGER, items: [] });
  const out = [];
  let cur = [], size = head, seq = seq0;
  for (const it of items) {
    const n = bytesOf(it) + 1;
    if (size + n > max && cur.length) { out.push({ v: DEVICE_V, typ: 'mirror', seq: ++seq, items: cur }); cur = []; size = head; }
    cur.push(it); size += n;
  }
  if (cur.length) out.push({ v: DEVICE_V, typ: 'mirror', seq: ++seq, items: cur });
  return out;
}

/** A mirror message checked: seq, every Item, the size. → the message. */
export function readMirror(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'mirror' || !int(m.seq, 1) || !Array.isArray(m.items) || m.items.length > MIRROR_ITEMS) fail('mirror_message', 'mirror: seq, items');
  if (bytesOf(m) > MIRROR_MAX) fail('mirror_size', `a mirror larger than ${MIRROR_MAX} bytes`);
  return { ...m, items: m.items.map(checkItem) };
}

/** A standby's message to send through the seat. */
export function sendMessage({ rid, to, label = '', content }) {
  return readSend({ v: DEVICE_V, typ: 'send', rid, to, ...(label !== '' && { label }), content });
}
/** A send checked: rid, to (an original DID), a label a standby may send (SEND_LABEL), text content of 1 to TEXT_MAX characters. */
export function readSend(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'send') fail('send_message', 'not a send');
  if (Object.keys(m).some((k) => !['v', 'typ', 'rid', 'to', 'label', 'content'].includes(k))) fail('send_message', 'send: {rid, to, label?, content}');
  if (typeof m.rid !== 'string' || !RID.test(m.rid)) fail('send_message', 'rid: 8 to 64 of A-Z a-z 0-9 _ -');
  if (typeof m.to !== 'string' || !DID.test(m.to)) fail('send_message', 'to: a contact\'s original DID');
  if (m.label !== undefined && (typeof m.label !== 'string' || !SEND_LABEL.test(m.label) || m.label === '')) fail('send_label', 'label: a reply (re/…) or a signed statement; a standby sends nothing else through the seat');
  if (typeof m.content !== 'string' || m.content.trim() === '' || m.content.length > TEXT_MAX) fail('send_message', `content: text of 1 to ${TEXT_MAX} characters`);
  return m;
}
/** The seat's answer to a send. */
export const sentMessage = ({ rid, status, id, check }) => readSent({ v: DEVICE_V, typ: 'sent', rid, status, ...(typeof id === 'string' && { id }), ...(typeof check === 'string' && { check }) });
export function readSent(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'sent' || typeof m.rid !== 'string' || !RID.test(m.rid) || !['sent', 'queued', 'refused'].includes(m.status)) fail('send_message', 'sent: rid, status sent | queued | refused');
  if (m.id !== undefined && (typeof m.id !== 'string' || !ID.test(m.id))) fail('send_message', 'sent: id, a message id');
  if (m.check !== undefined && (typeof m.check !== 'string' || m.check.length > 64)) fail('send_message', 'sent: check, a refusal\'s code');
  return m;
}
/** A standby's tap on a mirrored file: the seat sends its bytes. */
export const fetchMessage = (file) => readFetch({ v: DEVICE_V, typ: 'fetch', file });
export function readFetch(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'fetch' || typeof m.file !== 'string' || !ID.test(m.file)) fail('send_message', 'fetch: file, a file item\'s id');
  return m;
}
// Get again among my devices: the bytes a holder sends (carrier.mjs sendFile's cap), a name's length.
export const FILE_ASK_MAX = 8 * 1024 * 1024, FILE_TYPS = Object.freeze(['file-ask', 'file-have']);
/** A file asked of my devices (or of the seat): its sha256 and name only, nothing else of the chat. */
export const fileAsk = (sha256, name) => readFileAsk({ v: DEVICE_V, typ: 'file-ask', sha256, ...(typeof name === 'string' && name !== '' && { name: name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) }) });
export function readFileAsk(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'file-ask' || Object.keys(m).some((k) => !['v', 'typ', 'sha256', 'name'].includes(k))) fail('file_ask', 'file-ask: {sha256, name?}');
  if (typeof m.sha256 !== 'string' || !HEX64.test(m.sha256)) fail('file_ask', 'file-ask: sha256, 64 hex digits');
  if (m.name !== undefined && (typeof m.name !== 'string' || m.name.length > 200)) fail('file_ask', 'file-ask: name, at most 200 characters');
  return m;
}
/** A device's answer (have: the bytes follow), or the seat's verdict to a standby that asked (asked, silent: counts). */
export const fileHave = (sha256, have, { asked, silent } = {}) => readFileHave({ v: DEVICE_V, typ: 'file-have', sha256, have, ...(int(asked) && { asked }), ...(int(silent) && { silent }) });
export function readFileHave(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'file-have' || Object.keys(m).some((k) => !['v', 'typ', 'sha256', 'have', 'asked', 'silent'].includes(k))) fail('file_ask', 'file-have: {sha256, have, asked?, silent?}');
  if (typeof m.sha256 !== 'string' || !HEX64.test(m.sha256) || typeof m.have !== 'boolean') fail('file_ask', 'file-have: sha256, have true or false');
  for (const k of ['asked', 'silent']) if (m[k] !== undefined && (!int(m[k]) || m[k] > 64)) fail('file_ask', `file-have: ${k}, 0 to 64`);
  return m;
}
/** What an old seat took and never passed on, to the new seat (design §1). */
// snapshot: base64 inline; or, larger, snapshot_sha256: the sealed bytes sent before as a sigelo-file/0 file (multi-device M3).
export const handoverMessage = (items, snapshot, sha256) => readHandover({ v: DEVICE_V, typ: 'handover', items, ...(typeof snapshot === 'string' && { snapshot }), ...(typeof sha256 === 'string' && { snapshot_sha256: sha256 }) });
export function readHandover(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'handover' || !Array.isArray(m.items) || m.items.length > MIRROR_ITEMS) fail('mirror_message', 'handover: items');
  if (m.snapshot !== undefined && (typeof m.snapshot !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(m.snapshot))) fail('mirror_message', 'handover: snapshot, base64');
  if (m.snapshot_sha256 !== undefined && (typeof m.snapshot_sha256 !== 'string' || !HEX64.test(m.snapshot_sha256) || m.snapshot !== undefined)) fail('mirror_message', 'handover: snapshot_sha256, 64 hex digits, without snapshot');
  return { ...m, items: m.items.map(checkItem) };
}
/** A fresh request id (16 characters, base64url alphabet). */
export function rid() {
  const b = new Uint8Array(12);
  globalThis.crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
}
