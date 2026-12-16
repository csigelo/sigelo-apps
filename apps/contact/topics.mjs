// SPDX-License-Identifier: AGPL-3.0-only
// Topics (design/topics.md; apps/agent/UI-API.md "Topics"): several chats with one contact. The wire is sigelo/0 as it is:
// the envelope's body is exact (envelope.mjs BODY), so a chat message names its topic on its free-text label, and the
// topics themselves travel as one chat-layer body. Pure: no network, no files; the carrier splits labels (topicOf), the
// page keeps the topics (page.mjs), the host routes sessions by them.
//
// The label suffix. A chat message in a topic: <label>#<id>, the id 6 characters of a-z2-7 made by the topic's creator.
//   plain text  "#k7f3q2"                  (a text's label is "" in General: the suffix alone)
//   a reply     "re/<h>/s#k7f3q2"          a forward "forwarded#k7f3q2"
//   a photo     "sigelo-photo/0#k7f3q2"    (voice, a signed statement, a hosted agent's approval and question: the same)
// Only these labels take one (TOPIC_BASE): free text and the chat's own media labels; a carrier's or a verb's label never
// does, so a suffix cannot route a control body past the carrier's own checks. No label holds "#" otherwise. General: no
// suffix. The receiver's carrier splits it off at receipt (topicOf): the base label goes on to every check, the item
// carries `topic`.
//
// The card (TOPIC_LABEL, inside the end-to-end envelope like every message):
//   { do: "new", id, name, icon, at, folder?, model?, effort? }   made by the sender (at: when, unix seconds); to my hosted
//                                            agent also the topic session's folder, model and effort (the New topic sheet)
//   { do: "set", id, name?, icon? }          renamed (at least one)
//   { do: "close" | "open", id }             closed (read-only for both) or reopened; either side
//   { do: "delete", id }                     gone on the sender's side; the receiver's copy is closed with a line
//   { do: "propose", id, name, icon, folder? } an agent asks its operator for a topic (Create or No)
//   { do: "decline", id, why }               refused: cap (too many), bad (unreadable), no (the operator said no)
// name: 1 to TOPIC_NAME_MAX characters, cleaned as a contact's name (trimmed, control and bidi characters out); icon: one
// emoji, or "" (the page draws #). Unknown members are ignored; a card of no known shape is dropped (cardOf → null).
//
// Older apps. Each side says `topics: 1` in its seen receipts (carrier.mjs "Seen receipts"), kept as the contact's
// topic_peer. A suffix or a card goes only to a topic_peer; to others every message goes as General (labelFor).

export const TOPIC_LABEL = 'sigelo-topic/0';
export const TOPIC_ID = /^[a-z2-7]{6}$/;
export const TOPIC_NAME_MAX = 48, TOPIC_ICON_MAX = 32, TOPIC_FOLDER_MAX = 1024;
// Per contact: at most TOPICS_OPEN_MAX open topics they made, TOPICS_DAY_MAX new ones a day (design/topics.md §6).
export const TOPICS_OPEN_MAX = 20, TOPICS_DAY_MAX = 10;
export const CARD_DOS = Object.freeze(['new', 'set', 'close', 'open', 'delete', 'propose', 'decline']);
export const DECLINE_WHY = Object.freeze(['cap', 'bad', 'no']);
// The labels a suffix may follow: free text (no sigelo- prefix) and the chat's own media and prompts.
export const TOPIC_BASE = /^(?!sigelo-)|^sigelo-(photo|voice|statement|approval|question)\/0$/;
const SUFFIX = /^([^#]*)#([a-z2-7]{6})$/;
const ALPHA = 'abcdefghijklmnopqrstuvwxyz234567';
const NAME_BAD = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const fail = (m) => { throw Object.assign(new Error(m), { check: 'topic' }); };

/** A received label read: { label: the base, topic: the id | null }. A suffix on a label that takes none stays in the label. */
export function topicOf(label) {
  if (typeof label !== 'string') return { label, topic: null };
  const m = SUFFIX.exec(label);
  return m && TOPIC_BASE.test(m[1]) ? { label: m[1], topic: m[2] } : { label, topic: null };
}
/** The label a message in topic `topic` goes with (null: General, the label as it is); throws on a bad id or a base that takes none. */
export function withTopic(label, topic) {
  if (topic === null || topic === undefined) return label;
  if (typeof topic !== 'string' || !TOPIC_ID.test(topic)) fail('topic: 6 characters of a-z2-7');
  if (typeof label !== 'string' || label.includes('#') || !TOPIC_BASE.test(label)) fail(`the label ${JSON.stringify(label)} takes no topic`);
  return `${label}#${topic}`;
}
/** The label for a contact: the suffix only to one whose app knows topics (topic_peer); to others General. */
export const labelFor = (label, topic, peer) => (peer === true ? withTopic(label, topic) : label);
/** A new topic id: 6 characters of a-z2-7. rand(n) → n random bytes (default: the platform's). */
export function newTopicId(rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  const b = rand(6);
  return Array.from(b.subarray(0, 6), (x) => ALPHA[x & 31]).join('');
}
/** A chat's key: the contact's DID (General) or "<did>#<id>". */
export const chatKey = (did, topic) => (topic ? `${did}#${topic}` : did);
/** A chat key read back: { did, topic | null }. */
export function keyOf(key) {
  const s = String(key), i = s.lastIndexOf('#');
  return i > 0 && TOPIC_ID.test(s.slice(i + 1)) ? { did: s.slice(0, i), topic: s.slice(i + 1) } : { did: s, topic: null };
}
/** A topic's name for display: trimmed, control and bidi characters out, at most TOPIC_NAME_MAX characters; else null. */
export function topicName(v) {
  if (typeof v !== 'string') return null;
  const t = [...v.replace(NAME_BAD, '').trim()].slice(0, TOPIC_NAME_MAX).join('').trim();
  return t === '' ? null : t;
}
/** A topic's icon: "" (none) or one emoji (one grapheme with a pictograph or a flag); else null. */
export function topicIcon(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > TOPIC_ICON_MAX || CONTROL.test(v)) return null;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(v)) return null;
  const seg = typeof Intl?.Segmenter === 'function' ? [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(v)].length : [...v].length;
  return seg === 1 ? v : null;
}
// A hosted session's model or effort as the New topic sheet names it (its caps' option values).
export const SETTING = /^[A-Za-z0-9._-]{1,64}$/;
export const folderOf = (v) => (typeof v === 'string' && v !== '' && v.length <= TOPIC_FOLDER_MAX && !/[\u0000-\u001f\u007f]/.test(v) ? v : null);

/** A card as it came, checked field by field (unknown members ignored) → the card, or null (no known shape). */
export function cardOf(c) {
  if (!isObj(c) || !CARD_DOS.includes(c.do) || typeof c.id !== 'string' || !TOPIC_ID.test(c.id)) return null;
  const id = c.id;
  switch (c.do) {
    case 'new': case 'propose': {
      const name = topicName(c.name), icon = topicIcon(c.icon);
      if (name === null || icon === null) return null;
      const folder = c.folder === undefined ? undefined : folderOf(c.folder);
      if (c.do === 'new') {
        const set = (k) => (c[k] === undefined ? undefined : typeof c[k] === 'string' && SETTING.test(c[k]) ? c[k] : null), model = set('model'), effort = set('effort');
        if (!Number.isSafeInteger(c.at) || c.at < 0 || folder === null || model === null || effort === null) return null;
        return { do: 'new', id, name, icon, at: c.at, ...(folder !== undefined && { folder }), ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) };
      }
      return folder === null ? null : { do: 'propose', id, name, icon, ...(folder !== undefined && { folder }) };
    }
    case 'set': {
      const name = c.name === undefined ? undefined : topicName(c.name), icon = c.icon === undefined ? undefined : topicIcon(c.icon);
      if (name === null || icon === null || (name === undefined && icon === undefined)) return null;
      return { do: 'set', id, ...(name !== undefined && { name }), ...(icon !== undefined && { icon }) };
    }
    case 'decline': return DECLINE_WHY.includes(c.why) ? { do: 'decline', id, why: c.why } : null;
    default: return { do: c.do, id };
  }
}
/** A card to send, checked as a receiver checks it → the card; a throw (check topic) when it would be dropped there. */
export function makeCard(fields) {
  const c = cardOf(fields);
  if (c === null) fail(`not a card: ${JSON.stringify(fields).slice(0, 200)}`);
  return c;
}
