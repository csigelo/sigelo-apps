// SPDX-License-Identifier: AGPL-3.0-only
// Storage on this device (design/storage.md; apps/agent/UI-API.md "Storage"): what a chat's media weighs here, freeing it
// (the bytes go, the message stays as a stub), deleting messages at three scopes (this device, all my devices, everywhere),
// the auto-rules (keep media N days, a size limit; per-chat exceptions) and the "Delete for both" consent between the two
// sides of a 1:1 chat. Pure: no network, no files; page.mjs drives it.
//
// Two chat-layer labels, inside the end-to-end envelope like every message (never a protocol object):
//   BOTH_LABEL  { do: "propose" | "accept" | "decline" | "off" }                  the consent handshake
//               { do: "delete", msgs: [{ h, by, at }] }  (1 to DEL_MAX)            messages deleted for both
//               { do: "clear", upto, last? }                                       the chat cleared for both: the sender's own
//                                                                                  messages up to upto (its clock), mine up to
//                                                                                  last, the newest of mine it had (none: none)
//   AGAIN_LABEL { do: "ask", sha256, name? }  { do: "none", sha256 }               "Get again": a file asked for, not sent
// A message across the two sides (they share no id): h, the reply quote's hash of it (carrier.mjs quoteHash of its text, or of
// its label and sha256 for a photo, a voice message or a file); by "s" (the sender of this body wrote it) or "r" (its
// receiver did); at, its time as the author's side keeps it (unix seconds). Matched among that chat's messages of that author
// by h, the nearest in time within MATCH_S.
import { quoteHash, quoteHashes, quoteKey } from './carrier.mjs';

export const BOTH_LABEL = 'sigelo-both/0', AGAIN_LABEL = 'sigelo-again/0';
export const DEL_MAX = 40, MATCH_S = 30 * 86400, CLEAR_SKEW = 600;
export const KEEP_DAYS = Object.freeze([0, 7, 30, 90, 365]), CAP_GB = Object.freeze([0, 2, 5, 10, 20]), GB = 1e9;
export const MEDIA = Object.freeze(['photos', 'videos', 'voice', 'music', 'gifs', 'files', 'camera', 'other']);
export const BOTH_STATES = Object.freeze(['off', 'mine', 'theirs', 'on']);
const PIC = /\.(png|jpe?g|webp|heic|gif)$/i, VIDEO = /\.(mp4|m4v|webm|mov|mkv|3gp)$/i, AUDIO = /\.(mp3|m4a|ogg|opus|flac|wav|aac)$/i;
const GIF = /\.gif\.(mp4|webm)$/i, CAMERA = /^(IMG|PXL|DSC|VID)_\d{8}_\d{6}/;
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const int = (n, lo = 0) => Number.isSafeInteger(n) && n >= lo;
const only = (o, keys) => Object.keys(o).every((k) => keys.includes(k));

/** A chat message's media kind for the totals (MEDIA), or null (none). */
export function mediaKind(r) {
  if (r?.voice) return 'voice';
  const m = r?.photo ?? r?.file;
  if (!m) return null;
  const n = String(m.name ?? '');
  if (r.photo) return CAMERA.test(n) ? 'camera' : 'photos';
  if (GIF.test(n)) return 'gifs';
  if (CAMERA.test(n)) return 'camera';
  if (PIC.test(n)) return 'photos';
  if (VIDEO.test(n)) return 'videos';
  if (AUDIO.test(n)) return 'music';
  return 'files';
}
export const emptyMedia = () => Object.fromEntries(MEDIA.map((k) => [k, 0]));

/** A record as a quote names it (carrier.mjs quoteKey): a photo, a voice message or a file by its sha256, else its text. */
export const quoteOf = (r) => { const kind = r.photo ? 'photo' : r.voice ? 'voice' : r.file ? 'file' : null; return { kind, sha256: kind ? r[kind].sha256 : undefined, text: r.text }; };
/** What a reply would quote of a record (carrier.mjs quoteKey). */
export const quoted = (r) => quoteKey(quoteOf(r));
/** A record's time as its author's side keeps it. */
export const timeOf = (r) => (r.kind === 'in' && int(r.iat) ? r.iat : r.at ?? 0);
/** A record as the other side (or another device of mine) finds it: { h, by: s (mine) | r (theirs), at }. */
export const descOf = (r) => ({ h: quoteHash(quoted(r)), by: r.kind === 'out' ? 's' : 'r', at: timeOf(r) });
const DESC = (d) => isObj(d) && only(d, ['h', 'by', 'at']) && typeof d.h === 'string' && /^[0-9a-f]{16}$/.test(d.h) && (d.by === 's' || d.by === 'r') && int(d.at);

/**
 * The record of chat `did` a descriptor names, or null. flip: the descriptor came from the contact (their "s" is my "in");
 * from a device of mine it is as written. Among that author's messages with that hash, the nearest in time within MATCH_S.
 */
export function findMsg(recs, did, d, { flip = false } = {}) {
  if (!DESC(d)) return null;
  const kind = (d.by === 's') !== flip ? 'out' : 'in';
  let best = null, gap = Infinity;
  for (const r of recs) {
    if (r.kind !== kind || r.did !== did) continue;
    const g = Math.abs(timeOf(r) - d.at);
    if (g > MATCH_S || g >= gap || !quoteHashes(quoteOf(r)).includes(d.h)) continue;
    best = r; gap = g;
  }
  return best;
}

/** A chat's line of Delete for both or Get again (each side writes its own words: never matched across). */
const isLine = (r) => Boolean(r.both || r.again);
/** The newest message of the contact's in chat did (not a line of ours), as a clear names it (descOf), or null. */
export function lastIn(recs, did) {
  for (let i = recs.length - 1; i >= 0; i--) { const r = recs[i]; if (r.kind === 'in' && r.did === did && !isLine(r)) return descOf(r); }
  return null;
}
/**
 * What a clear from the contact takes of chat did (v: bothOf's clear): theirs written up to v.upto (their clock, the
 * time they tapped); mine up to the newest of mine they had (v.last: matched, else by its time, mine too), none without it,
 * so nothing they never saw goes. → (record) → boolean.
 */
// Unmatched (the one they named is gone here), by time: never past the time they tapped (upto, their clock, CLEAR_SKEW s
// of skew), and never one still queued here: they cannot have had it (a made-up `last` far ahead took them all).
export function clearPick(recs, did, v) {
  const m = v.last ? findMsg(recs, did, v.last, { flip: true }) : null, until = v.last ? Math.min(v.last.at, v.upto + CLEAR_SKEW) : -Infinity;
  return (r) => r.did === did && (r.kind === 'in' ? timeOf(r) <= v.upto : r.kind === 'out' && (m ? r.n <= m.n : v.last ? r.status !== 'queued' && (r.at ?? 0) <= until : false));
}

/**
 * The free records (sync.mjs storage/free values) that pass a clear for both on to my other devices: what it took (gone, of
 * chat did) by this seat's times (at, kept on every device) up to just before the first message of that side the clear kept
 * (one written earlier that came later is kept here: a device must keep it too), and each taken one past that named by
 * descOf (only, at most max a record). → [val] (none when nothing went).
 */
export function clearFrees(recs, did, gone, now, max = DEL_MAX) {
  if (!gone.length) return [];
  const set = new Set(gone);
  const cut = (k) => {
    const kept = recs.reduce((a, r) => (r.did === did && r.kind === k && !set.has(r) ? Math.min(a, r.at ?? 0) : a), Infinity);
    return gone.reduce((a, r) => (r.kind === k && (r.at ?? 0) < kept ? Math.max(a, r.at ?? 0) : a), 0);
  };
  const upto = cut('in'), own = cut('out'), rest = gone.filter((r) => (r.at ?? 0) > (r.kind === 'out' ? own : upto)), out = [];
  if (upto > 0 || own > 0) out.push({ chat: did, upto: Math.max(1, upto), own, msgs: true, at: now });
  for (let i = 0; i < rest.length; i += max) out.push({ chat: did, upto: now, msgs: true, only: rest.slice(i, i + max).map(descOf), at: now });
  return out;
}

/** A BOTH_LABEL body from the contact, checked field by field (nothing else kept), or null. Never trusted beyond its shape. */
export function bothOf(c) {
  if (!isObj(c) || typeof c.do !== 'string') return null;
  if (['propose', 'accept', 'decline', 'off'].includes(c.do)) return only(c, ['do']) ? { do: c.do } : null;
  if (c.do === 'delete') return only(c, ['do', 'msgs']) && Array.isArray(c.msgs) && c.msgs.length >= 1 && c.msgs.length <= DEL_MAX && c.msgs.every(DESC) ? { do: 'delete', msgs: c.msgs.map((d) => ({ h: d.h, by: d.by, at: d.at })) } : null;
  if (c.do === 'clear') return only(c, ['do', 'upto', 'last']) && int(c.upto, 1) && (c.last === undefined || (DESC(c.last) && c.last.by === 'r')) ? { do: 'clear', upto: c.upto, ...(c.last !== undefined && { last: { h: c.last.h, by: c.last.by, at: c.last.at } }) } : null;
  return null;
}
/** An AGAIN_LABEL body from the contact, checked, or null. */
export function againOf(c) {
  if (!isObj(c) || (c.do !== 'ask' && c.do !== 'none') || typeof c.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(c.sha256)) return null;
  if (c.do === 'none') return only(c, ['do', 'sha256']) ? { do: 'none', sha256: c.sha256 } : null;
  if (!only(c, ['do', 'sha256', 'name']) || (c.name !== undefined && (typeof c.name !== 'string' || c.name.length > 200))) return null;
  return { do: 'ask', sha256: c.sha256, ...(c.name !== undefined && { name: c.name.replace(/[\u0000-\u001f\u007f]/g, '') }) };
}

/**
 * The consent's next state at a step. who: "me" (this side did it) or "them" (the contact's message). → { state, told }:
 * told, the line both chats show; null when the step changes nothing (an accept nobody asked for: ignored).
 */
export function bothStep(state, step, who) {
  const s = BOTH_STATES.includes(state) ? state : 'off';
  if (who === 'me') {
    if (step === 'propose') return s === 'off' ? { state: 'mine', told: 'propose' } : s === 'theirs' ? { state: 'on', told: 'accept' } : null;
    if (step === 'accept') return s === 'theirs' ? { state: 'on', told: 'accept' } : null;
    if (step === 'decline') return s === 'theirs' ? { state: 'off', told: 'decline' } : null;
    if (step === 'off') return s !== 'off' ? { state: 'off', told: 'off' } : null;
    return null;
  }
  // Theirs: a proposal crossing mine is an accept on both sides; an accept or decline only answers mine.
  if (step === 'propose') return s === 'off' ? { state: 'theirs', told: 'propose' } : s === 'mine' ? { state: 'on', told: 'accept' } : null;
  if (step === 'accept') return s === 'mine' ? { state: 'on', told: 'accept' } : null;
  if (step === 'decline') return s === 'mine' ? { state: 'off', told: 'decline' } : null;
  if (step === 'off') return s !== 'off' ? { state: 'off', told: 'off' } : null;
  return null;
}

/** The auto-rules checked: { days ∈ KEEP_DAYS, cap ∈ CAP_GB } (0: off), or a throw (400 body) by fail(message). */
export function rulesOf(b, was, fail) {
  const out = { days: was?.days ?? 0, cap: was?.cap ?? 0 };
  if (b.days !== undefined) { if (!KEEP_DAYS.includes(b.days)) fail(`days: one of ${KEEP_DAYS.join(', ')} (0: keep media forever)`); out.days = b.days; }
  if (b.cap !== undefined) { if (!CAP_GB.includes(b.cap)) fail(`cap: one of ${CAP_GB.join(', ')} GB (0: no limit)`); out.cap = b.cap; }
  return out;
}
/** A chat's exception: "rules" (none), "forever", or a number of days of KEEP_DAYS (not 0). → { keep?, days? } | null (none). */
export function keepOf(v, fail) {
  if (v === 'rules' || v === null) return null;
  if (v === 'forever') return { keep: 'forever' };
  if (KEEP_DAYS.includes(v) && v > 0) return { days: v };
  return fail(`keep: rules, forever or one of ${KEEP_DAYS.filter((x) => x).join(', ')} days`);
}

/**
 * The sweep: which held media go, oldest first (the same time: the larger first). entries: [{ did, at, size, key }];
 * rules { days, cap }; chats: did → { keep?, days? }. A chat kept forever is never swept. Age first (a chat's own days
 * over the rule's), then the size limit over what is left. → the entries to free, in that order.
 */
export function sweepPlan(entries, { rules = {}, chats = {}, now }) {
  const order = (a, b) => a.at - b.at || b.size - a.size || String(a.key).localeCompare(String(b.key));
  const free = [], left = [];
  for (const e of [...entries].sort(order)) {
    const x = chats[e.did] ?? {};
    if (x.keep === 'forever') { left.push({ ...e, kept: true }); continue; }
    const days = int(x.days, 1) ? x.days : int(rules.days, 1) ? rules.days : 0;
    if (days && e.at < now - days * 86400) free.push(e); else left.push(e);
  }
  if (int(rules.cap, 1)) {
    let total = left.reduce((a, e) => a + e.size, 0);
    for (const e of left) {
      if (total <= rules.cap * GB) break;
      if (e.kept) continue;
      free.push(e); total -= e.size;
    }
  }
  return free.map(({ kept: _k, ...e }) => e);
}
