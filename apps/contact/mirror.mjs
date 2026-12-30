// SPDX-License-Identifier: AGPL-3.0-only
// Mirroring and replies between own devices (multi-device M2, design §3), contract sigelo-device/1: the seat (the one
// device that logs in as the operator) passes every message it receives or sends to each standby as an Item; a standby
// keeps them in its own history (never in inbox.log) and replies through the seat. Pure: shapes, sizes and checks only;
// carrier.mjs builds the Items in its inbox lock (setMirror), standby.mjs is a standby page's side, sigelo-agent's
// device rounds are the seat's (apps/agent/sigelo-agent-device.ts).
//
//   mirror    seat → device   { v, typ: "mirror", seq, items: [Item] }        at most MIRROR_MAX bytes (JCS); seq: the seat's
//                                                                              counter of mirrors to that device
//   send      device → seat   { v, typ: "send", rid, to, label?, content, topic? }   the seat sends content to contact `to` as the
//                                                                              operator; topic: in that topic (the seat adds the
//                                                                              label's suffix when their app knows topics)
//   sent      seat → device   { v, typ: "sent", rid, status, id?, check?, topic? }   status sent | queued | refused (check: why);
//                                                                              topic: the send's, echoed
//   topic-ask device → seat   { v, typ: "topic-ask", rid, do, contact, topic?, name?, icon?, on? }   a topic made (new: name,
//                                                                              icon), renamed (set), closed (close), reopened
//                                                                              (open) or a chat archived (archive: on; topic
//                                                                              absent: General) on a standby: done at the seat
//                                                                              as its own routes do (design/topics.md §2)
//   topic-done seat → device  { v, typ: "topic-done", rid, status, topic?, check?, say? }   done | refused (check, say: why)
//   fetch     device → seat   { v, typ: "fetch", file }                       file: a file Item's id; the seat sends its bytes as
//                                                                              sigelo-file/0
//   handover  old seat → new  { v, typ: "handover", items: [Item] }          what the old seat took and never passed on (§1)
//   group-send device → seat  { v, typ: "group-send", rid, group, text?, re?, mentions?, file?, part?, parts?, data? }
//                                                                              a standby's post in a home group (agent seats): the
//                                                                              seat posts it as the operator and answers `sent` (id:
//                                                                              the post's mid); a file { name, type, size, sha256 } in
//                                                                              parts of GROUP_PART bytes (data: base64url), put together
//                                                                              at the seat; at most GROUP_FILE_MAX
//   file-ask  seat → device   { v, typ: "file-ask", sha256, name? }          Get again among my devices (design/storage.md §6):
//             device → seat   { …, ask? }                                    the seat asks its standbys for a freed file; a
//                                                                              standby asks the seat to find one (here or on them);
//                                                                              ask: a contact's original DID, the standby's contact
//                                                                              step relayed (the seat sends the request to it)
//   file-have device → seat   { v, typ: "file-have", sha256, have }          the answer: have true, the bytes follow as
//             seat → device   { …, asked?, silent?, contact? }                sigelo-file/0 (one file up to FILE_ASK_MAX, else
//                                                                              pieces: pieceName); the seat's verdict to an asking
//                                                                              standby: asked, how many devices it asked; silent,
//                                                                              how many did not answer; contact, the relayed
//                                                                              contact step: asked (sent), none (no copy came)
//
// Item = { id, dir: "in" | "out", contact, group?, label, iat, at, content?, file?: { id, name, size, sha256, caption? }, cut?, rid?, topic? }
//   topic: the chat's topic (topics.mjs); on the wire (mirror, handover) it rides on the label as the chat's suffix does
//   (<label>#<id>, wireItem), so an older standby takes the Item (its label a tag) and a newer one splits it (checkItem).
//   id: the carrier's message id (in) or outbox id (out); contact: the contact's original DID; iat: the sender's time;
//   at: when the seat took or sent it; content: the message (absent for a file: its metadata only, `fetch` on a tap);
//   cut: true when the content was larger than ITEM_MAX and left out (the seat's history has it whole); rid: an out Item
//   the seat sent for a standby's send, its request id (that standby files it as its own message, not a second one).
//   handover may carry snapshot (base64 of the old seat's sealed SGS1, its sessions) or, larger, snapshot_sha256 (those bytes
//   sent before as a sigelo-file/0 file): the new seat opens what it holds with them (M3, carrier.mjs mergeHeld).
// Records a device may not edit (the seat's alone): agent/* (the enrolment registry) and group/* (keys and rosters live
// in the group files), market/*, topic/* and archive/* (a standby asks the seat: topic-ask): a sync carrying one is refused
// sync_seat_only. So is a contact's picture (pic/<DID>, sync.mjs picSeatOnly); my own (pic/me) any device sets.
import { canonicalize } from 'sigelo';
import { fail } from './kdf.mjs';
import { checkCaption } from './photo.mjs';

export const DEVICE_V = 'sigelo-device/1';
export const MIRROR_MAX = 192 * 1024, ITEM_MAX = 96 * 1024, TEXT_MAX = 100_000, MIRROR_ITEMS = 1000;
/** The labels a standby may send through the seat: a plain message, a reply's quote (re/…), a signed statement. */
// reply: a cluster node's `sigelo-agent reply` through the seat (agent seats, apps/agent/CLUSTER.md).
export const SEND_LABEL = /^(|reply|re\/[0-9a-f]{16}\/[sr]|sigelo-statement\/0)$/;
export const SEAT_ONLY = Object.freeze(['agent', 'group', 'market', 'topic', 'archive', 'block']);
// A topic id (topics.mjs TOPIC_ID); an Item's label with its topic's suffix on the wire (no label holds # otherwise).
const TOPIC = /^[a-z2-7]{6}$/, ITEM_SUFFIX = /^([^#]*)#([a-z2-7]{6})$/;
const DID = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{8,128}$/;
const RID = /^[A-Za-z0-9_-]{8,64}$/, ID = /^[A-Za-z0-9_.:-]{1,128}$/, HEX64 = /^[0-9a-f]{64}$/;
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const int = (n, lo = 0) => Number.isSafeInteger(n) && n >= lo;
const enc = new TextEncoder();
const bytesOf = (x) => enc.encode(canonicalize(x)).length;

/** Whether a record key is the seat's alone (agent/*, group/*, market/*, topic/*, archive/*, block/*). */
export const seatOnly = (k) => typeof k === 'string' && SEAT_ONLY.includes(k.slice(0, k.indexOf('/')));

// A file's caption (photo.mjs checkCaption) kept on its Item; one that does not check is left out (the file still goes).
// An older standby rebuilds the file without it.
const capOf = (c) => { if (c === undefined) return {}; try { return { caption: checkCaption(c) }; } catch { return {}; } };

/** An Item checked (its fields, its size; content larger than ITEM_MAX is cut). → the Item as it goes. */
export function checkItem(x) {
  if (!isObject(x)) fail('mirror_item', 'an item: an object');
  const extra = Object.keys(x).filter((k) => !['id', 'dir', 'contact', 'group', 'label', 'iat', 'at', 'content', 'file', 'cut', 'rid', 'topic'].includes(k));
  if (extra.length) fail('mirror_item', `an item: no field ${JSON.stringify(extra[0])}`);
  if (typeof x.id !== 'string' || !ID.test(x.id)) fail('mirror_item', 'id: a message id');
  if (x.dir !== 'in' && x.dir !== 'out') fail('mirror_item', 'dir: in or out');
  if (typeof x.contact !== 'string' || !DID.test(x.contact)) fail('mirror_item', 'contact: an original DID');
  if (x.group !== undefined && (typeof x.group !== 'string' || !ID.test(x.group))) fail('mirror_item', 'group: a group id');
  if (typeof x.label !== 'string' || x.label.length > 128) fail('mirror_item', 'label: text of at most 128 characters');
  if (!int(x.iat) || !int(x.at)) fail('mirror_item', 'iat, at: unix seconds');
  if (x.cut !== undefined && x.cut !== true) fail('mirror_item', 'cut: true or absent');
  if (x.rid !== undefined && (x.dir !== 'out' || typeof x.rid !== 'string' || !RID.test(x.rid))) fail('mirror_item', 'rid: a standby\'s request id, on an out item');
  if (x.topic !== undefined && x.topic !== null && (typeof x.topic !== 'string' || !TOPIC.test(x.topic))) fail('mirror_item', 'topic: a topic id');
  // The topic as the wire carries it (the label's suffix), or as a field; a group's message has none.
  const sx = x.group === undefined ? ITEM_SUFFIX.exec(x.label) : null, topic = x.group !== undefined ? null : x.topic ?? (sx ? sx[2] : null), label = sx ? sx[1] : x.label;
  if (x.file !== undefined) {
    const f = x.file;
    if (!isObject(f) || typeof f.id !== 'string' || !ID.test(f.id) || typeof f.name !== 'string' || f.name === '' || f.name.length > 255 || !int(f.size) || typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) fail('mirror_item', 'file: {id, name, size, sha256}');
    if (x.content !== undefined) fail('mirror_item', 'a file item carries its metadata only');
  }
  const out = { id: x.id, dir: x.dir, contact: x.contact, ...(x.group !== undefined && { group: x.group }), label, iat: x.iat, at: x.at,
    ...(x.content !== undefined && { content: x.content }), ...(x.file !== undefined && { file: { id: x.file.id, name: x.file.name, size: x.file.size, sha256: x.file.sha256, ...capOf(x.file.caption) } }), ...(x.cut === true && { cut: true }), ...(x.rid !== undefined && { rid: x.rid }), ...(topic && { topic }) };
  if (out.content !== undefined && bytesOf(out) > ITEM_MAX) { delete out.content; out.cut = true; }
  return out;
}
/** An Item as it goes in a mirror or a handover: its topic as the label's suffix (no topic field: an older standby takes it). */
export function wireItem(it) {
  if (!isObject(it) || typeof it.topic !== 'string') return it;
  const { topic, ...rest } = it;
  return { ...rest, label: `${rest.label}#${topic}` };
}

/**
 * The Item of what a carrier took or sent: an inbox message ({ id, from, label, content, iat, received }), a file item
 * ({ type: "file", id, from, label, name, size, sha256, caption?, iat, received }) or an outgoing one ({ out: true, id, to, label,
 * content, at }). → the Item (checked), or null when it is none of those.
 */
export function itemOf(m) {
  if (!isObject(m)) return null;
  try {
    // topic: the inbox item's (the carrier split it off), a page line's, or an out message's label suffix (checkItem splits it).
    const tp = typeof m.topic === 'string' && TOPIC.test(m.topic) ? { topic: m.topic } : {};
    if (m.out === true) return checkItem({ id: m.id, dir: 'out', contact: m.to, label: m.label ?? '', iat: m.at, at: m.at, ...(m.file ? { file: m.file } : { content: m.content }), ...(typeof m.rid === 'string' && { rid: m.rid }), ...tp });
    if (m.type === 'file') return checkItem({ id: m.id, dir: 'in', contact: m.from, label: m.label ?? '', iat: int(m.iat) ? m.iat : m.received, at: m.received, file: { id: m.id, name: m.name, size: m.size, sha256: m.sha256, ...(m.caption !== undefined && { caption: m.caption }) }, ...tp });
    return checkItem({ id: m.id, dir: 'in', contact: m.from, label: m.label ?? '', iat: int(m.iat) ? m.iat : m.received, at: m.received, content: m.content, ...tp });
  } catch { return null; }
}

/** Items cut into mirror messages of at most max bytes (JCS), seqs from seq0 + 1 (each Item as the wire has it: wireItem). → [message]. */
export function mirrorMessages(items, seq0 = 0, max = MIRROR_MAX) {
  const head = bytesOf({ v: DEVICE_V, typ: 'mirror', seq: Number.MAX_SAFE_INTEGER, items: [] });
  const out = [];
  let cur = [], size = head, seq = seq0;
  for (const it0 of items) {
    const it = wireItem(it0);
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

/** A standby's message to send through the seat (topic: in that topic; none: General). */
export function sendMessage({ rid, to, label = '', content, topic = null }) {
  return readSend({ v: DEVICE_V, typ: 'send', rid, to, ...(label !== '' && { label }), content, ...(topic !== null && topic !== undefined && { topic }) });
}
/** A send checked: rid, to (an original DID), a label a standby may send (SEND_LABEL), text content of 1 to TEXT_MAX characters, topic?. */
export function readSend(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'send') fail('send_message', 'not a send');
  if (Object.keys(m).some((k) => !['v', 'typ', 'rid', 'to', 'label', 'content', 'topic'].includes(k))) fail('send_message', 'send: {rid, to, label?, content, topic?}');
  if (m.topic !== undefined && (typeof m.topic !== 'string' || !TOPIC.test(m.topic))) fail('send_message', 'topic: a topic id (6 characters of a-z2-7)');
  if (typeof m.rid !== 'string' || !RID.test(m.rid)) fail('send_message', 'rid: 8 to 64 of A-Z a-z 0-9 _ -');
  if (typeof m.to !== 'string' || !DID.test(m.to)) fail('send_message', 'to: a contact\'s original DID');
  if (m.label !== undefined && (typeof m.label !== 'string' || !SEND_LABEL.test(m.label) || m.label === '')) fail('send_label', 'label: a reply (re/…) or a signed statement; a standby sends nothing else through the seat');
  if (typeof m.content !== 'string' || m.content.trim() === '' || m.content.length > TEXT_MAX) fail('send_message', `content: text of 1 to ${TEXT_MAX} characters`);
  return m;
}
/** The seat's answer to a send. */
export const sentMessage = ({ rid, status, id, check, topic }) => readSent({ v: DEVICE_V, typ: 'sent', rid, status, ...(typeof id === 'string' && { id }), ...(typeof check === 'string' && { check }), ...(typeof topic === 'string' && { topic }) });
export function readSent(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'sent' || typeof m.rid !== 'string' || !RID.test(m.rid) || !['sent', 'queued', 'refused'].includes(m.status)) fail('send_message', 'sent: rid, status sent | queued | refused');
  if (m.id !== undefined && (typeof m.id !== 'string' || !ID.test(m.id))) fail('send_message', 'sent: id, a message id');
  if (m.check !== undefined && (typeof m.check !== 'string' || m.check.length > 64)) fail('send_message', 'sent: check, a refusal\'s code');
  if (m.topic !== undefined && (typeof m.topic !== 'string' || !TOPIC.test(m.topic))) fail('send_message', 'sent: topic, a topic id');
  return m;
}
// A standby's topic step through the seat (design/topics.md §2): the seat does it as its own routes do and says how it went.
export const TOPIC_DOS = Object.freeze(['new', 'set', 'close', 'open', 'archive']), TOPIC_SAY_MAX = 200;
/** A topic step asked of the seat: { rid, do, contact, topic?, name?, icon?, on? }. */
export const topicAsk = (x) => readTopicAsk({ v: DEVICE_V, typ: 'topic-ask', ...x });
export function readTopicAsk(m) {
  const bad = (w) => fail('topic_ask', `topic-ask: ${w}`);
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'topic-ask' || Object.keys(m).some((k) => !['v', 'typ', 'rid', 'do', 'contact', 'topic', 'name', 'icon', 'on'].includes(k))) bad('{rid, do, contact, topic?, name?, icon?, on?}');
  if (typeof m.rid !== 'string' || !RID.test(m.rid)) bad('rid: 8 to 64 of A-Z a-z 0-9 _ -');
  if (!TOPIC_DOS.includes(m.do)) bad(`do: ${TOPIC_DOS.join(', ')}`);
  if (typeof m.contact !== 'string' || !DID.test(m.contact)) bad('contact: an original DID');
  if (m.topic !== undefined && (typeof m.topic !== 'string' || !TOPIC.test(m.topic))) bad('topic: a topic id');
  if ((m.do === 'new') === (m.topic !== undefined) && m.do !== 'archive') bad(m.do === 'new' ? 'new: no topic (the seat makes its id)' : `${m.do}: its topic`);
  for (const f of ['name', 'icon']) if (m[f] !== undefined && (typeof m[f] !== 'string' || m[f].length > 200)) bad(`${f}: text`);
  if (m.do === 'new' && typeof m.name !== 'string') bad('new: a name');
  if ((m.do === 'archive') !== (typeof m.on === 'boolean')) bad('on: true or false, with archive only');
  return m;
}
/** The seat's answer to a topic-ask: done (topic: the topic's id) or refused (check, say: the seat's words). */
export const topicDone = ({ rid, status, topic, check, say }) => readTopicDone({ v: DEVICE_V, typ: 'topic-done', rid, status, ...(typeof topic === 'string' && { topic }), ...(typeof check === 'string' && { check: check.slice(0, 64) }), ...(typeof say === 'string' && { say: say.slice(0, TOPIC_SAY_MAX) }) });
export function readTopicDone(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'topic-done' || typeof m.rid !== 'string' || !RID.test(m.rid) || !['done', 'refused'].includes(m.status)) fail('topic_ask', 'topic-done: rid, status done | refused');
  if (m.topic !== undefined && (typeof m.topic !== 'string' || !TOPIC.test(m.topic))) fail('topic_ask', 'topic-done: topic, a topic id');
  if (m.check !== undefined && (typeof m.check !== 'string' || m.check.length > 64)) fail('topic_ask', 'topic-done: check, a refusal\'s code');
  if (m.say !== undefined && (typeof m.say !== 'string' || m.say.length > TOPIC_SAY_MAX)) fail('topic_ask', `topic-done: say, at most ${TOPIC_SAY_MAX} characters`);
  return m;
}
// A standby's post in a home group through the seat (agent seats, apps/agent/GROUPS.md "On a standby node"). An older seat
// refuses the typ (device_message) and never answers: the standby's post stays "waiting".
export const GROUP_PART = 96 * 1024, GROUP_FILE_MAX = 8 * 1024 * 1024, GROUP_PARTS = Math.ceil(GROUP_FILE_MAX / GROUP_PART), MENTIONS_MAX = 50;
const B64U = /^[A-Za-z0-9_-]*$/, MIME = /^[A-Za-z0-9!#$&^_.+-]{1,64}\/[A-Za-z0-9!#$&^_.+-]{1,64}$/;
/** One group-send message (a text post, or one part of a file post). */
export const groupSendMessage = (x) => readGroupSend({ v: DEVICE_V, typ: 'group-send', ...x });
export function readGroupSend(m) {
  const bad = (w) => fail('group_send', `group-send: ${w}`);
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'group-send' || Object.keys(m).some((k) => !['v', 'typ', 'rid', 'group', 'text', 're', 'mentions', 'file', 'part', 'parts', 'data'].includes(k))) bad('{rid, group, text?, re?, mentions?, file?, part?, parts?, data?}');
  if (typeof m.rid !== 'string' || !RID.test(m.rid)) bad('rid: 8 to 64 of A-Z a-z 0-9 _ -');
  if (typeof m.group !== 'string' || !ID.test(m.group)) bad('group: a group id');
  if (m.text !== undefined && (typeof m.text !== 'string' || m.text.length > TEXT_MAX || (m.file === undefined && m.text.trim() === ''))) bad(`text: 1 to ${TEXT_MAX} characters`);
  if (m.re !== undefined && (typeof m.re !== 'string' || !ID.test(m.re))) bad('re: a message id');
  if (m.mentions !== undefined && (!Array.isArray(m.mentions) || m.mentions.length > MENTIONS_MAX || m.mentions.some((x) => typeof x !== 'string' || x === '' || x.length > 200))) bad(`mentions: at most ${MENTIONS_MAX} names or DIDs`);
  if (m.file === undefined) {
    if (m.text === undefined) bad('a text or a file');
    if (m.part !== undefined || m.parts !== undefined || m.data !== undefined) bad('part, parts, data go with a file');
    return m;
  }
  const f = m.file;
  if (m.mentions !== undefined) bad('mentions go with a text, not a file');
  if (!isObject(f) || Object.keys(f).some((k) => !['name', 'type', 'size', 'sha256'].includes(k)) || typeof f.name !== 'string' || f.name === '' || f.name.length > 255 || /[\u0000-\u001f\u007f/\\]/.test(f.name)
    || typeof f.type !== 'string' || !MIME.test(f.type) || !int(f.size, 1) || f.size > GROUP_FILE_MAX || typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) bad(`file: {name, type, size (1 to ${GROUP_FILE_MAX}), sha256}`);
  const parts = Math.ceil(f.size / GROUP_PART), want = (p) => Math.min(GROUP_PART, f.size - p * GROUP_PART);
  if (m.parts !== parts || !int(m.part) || m.part >= parts) bad(`part, parts: ${parts} part(s) of ${GROUP_PART} bytes`);
  if (typeof m.data !== 'string' || !B64U.test(m.data) || m.data.length !== Math.ceil((want(m.part) * 4) / 3)) bad(`data: part ${m.part}'s ${want(m.part)} bytes, base64url`);
  return m;
}
/** A standby's tap on a mirrored file: the seat sends its bytes. */
export const fetchMessage = (file) => readFetch({ v: DEVICE_V, typ: 'fetch', file });
export function readFetch(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'fetch' || typeof m.file !== 'string' || !ID.test(m.file)) fail('send_message', 'fetch: file, a file item\'s id');
  return m;
}
// Get again among my devices: one sigelo-file/0 file of at most FILE_ASK_MAX (carrier.mjs sendFile's cap); larger, the bytes
// go as pieces of that size, each a sigelo-file/0 file named pieceName (its whole file's sha256, its place, how many), at most
// PIECES_MAX of them (1 GiB): the receiver puts them together and checks the whole sha256, so a piece needs no hash of its own.
export const FILE_ASK_MAX = 8 * 1024 * 1024, PIECES_MAX = 128, FILE_TYPS = Object.freeze(['file-ask', 'file-have']);
/** A piece's file name: again.<the whole file's sha256>.<i>of<n> (1-based). */
export const pieceName = (sha256, i, n) => `again.${sha256}.${i}of${n}`;
/** A piece's name read → { sha256, i, n } | null (not a piece, or out of range). */
export function pieceOf(name) {
  const x = /^again\.([0-9a-f]{64})\.([1-9]\d{0,2})of([1-9]\d{0,2})$/.exec(typeof name === 'string' ? name : '');
  if (!x) return null;
  const i = Number(x[2]), n = Number(x[3]);
  return n >= 2 && n <= PIECES_MAX && i <= n ? { sha256: x[1], i, n } : null;
}
/** The pieces bytes go as: one [bytes] up to FILE_ASK_MAX, else slices of FILE_ASK_MAX (a throw past PIECES_MAX). */
export function piecesOf(bytes) {
  if (bytes.length <= FILE_ASK_MAX) return [bytes];
  const n = Math.ceil(bytes.length / FILE_ASK_MAX);
  if (n > PIECES_MAX) fail('file_too_large', `${bytes.length} bytes: at most ${PIECES_MAX * FILE_ASK_MAX} come back from another device`);
  return Array.from({ length: n }, (_, i) => bytes.subarray(i * FILE_ASK_MAX, (i + 1) * FILE_ASK_MAX));
}
/** A file asked of my devices (or of the seat): its sha256 and name only, nothing else of the chat; ask: a standby's contact step. */
export const fileAsk = (sha256, name, { ask } = {}) => readFileAsk({ v: DEVICE_V, typ: 'file-ask', sha256, ...(typeof name === 'string' && name !== '' && { name: name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200) }), ...(typeof ask === 'string' && { ask }) });
export function readFileAsk(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'file-ask' || Object.keys(m).some((k) => !['v', 'typ', 'sha256', 'name', 'ask'].includes(k))) fail('file_ask', 'file-ask: {sha256, name?, ask?}');
  if (typeof m.sha256 !== 'string' || !HEX64.test(m.sha256)) fail('file_ask', 'file-ask: sha256, 64 hex digits');
  if (m.name !== undefined && (typeof m.name !== 'string' || m.name.length > 200)) fail('file_ask', 'file-ask: name, at most 200 characters');
  if (m.ask !== undefined && (typeof m.ask !== 'string' || !DID.test(m.ask))) fail('file_ask', 'file-ask: ask, a contact\'s original DID');
  return m;
}
/** A device's answer (have: the bytes follow), or the seat's verdict to a standby that asked (asked, silent: counts; contact: the relayed contact step). */
export const fileHave = (sha256, have, { asked, silent, contact } = {}) => readFileHave({ v: DEVICE_V, typ: 'file-have', sha256, have, ...(int(asked) && { asked }), ...(int(silent) && { silent }), ...(typeof contact === 'string' && { contact }) });
export function readFileHave(m) {
  if (!isObject(m) || m.v !== DEVICE_V || m.typ !== 'file-have' || Object.keys(m).some((k) => !['v', 'typ', 'sha256', 'have', 'asked', 'silent', 'contact'].includes(k))) fail('file_ask', 'file-have: {sha256, have, asked?, silent?, contact?}');
  if (typeof m.sha256 !== 'string' || !HEX64.test(m.sha256) || typeof m.have !== 'boolean') fail('file_ask', 'file-have: sha256, have true or false');
  for (const k of ['asked', 'silent']) if (m[k] !== undefined && (!int(m[k]) || m[k] > 64)) fail('file_ask', `file-have: ${k}, 0 to 64`);
  if (m.contact !== undefined && !['asked', 'none'].includes(m.contact)) fail('file_ask', 'file-have: contact, asked or none');
  return m;
}
/** What an old seat took and never passed on, to the new seat (design §1). */
// snapshot: base64 inline; or, larger, snapshot_sha256: the sealed bytes sent before as a sigelo-file/0 file (multi-device M3).
export function handoverMessage(items, snapshot, sha256) {
  // The Items in their wire form (wireItem: a topic as the label's suffix), checked as the new seat reads them.
  const m = { v: DEVICE_V, typ: 'handover', items: items.map((it) => wireItem(checkItem(it))), ...(typeof snapshot === 'string' && { snapshot }), ...(typeof sha256 === 'string' && { snapshot_sha256: sha256 }) };
  readHandover(m);
  return m;
}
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
