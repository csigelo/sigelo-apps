// SPDX-License-Identifier: AGPL-3.0-only
// Transfers, the part every host shares (apps/agent/TRANSFER.md): the
// records, the consent and the accept rule, the verbs and the Engine, with the disk, the file sent and
// Tor behind `io`. Node: transfer-node.mjs (fs, a tor daemon). The phone: transfer-web.mjs (the bridge
// holds the bytes; no Tor). The protocol is transfer.mjs's; the carrier is carrier.mjs's, in both.
//
//   const io = { lock(fn), read() → text | null, write(text),                          the records file, under its lock
//     have: { read(id) → bytes | null, write(id, bits) }, list: { read(id, side), write(id, side, bytes), drop(id, side) },
//     part: { open(id) → { write(bytes, pos), flush(), close() }, drop(id), sha256(id) → hex, exists?(id) },
//     free() → bytes free (sync; null: not known yet, nothing accepted until it is), land(r, c) → the place it was saved (a path, a content URI),
//     prepare({ path | doc }) → { file, name, size, mtimeMs, hashes, whole }, source(r) → { read(i), close() },
//     changed(r) → true when the file sent is not the one hashed (size or modification time moved),
//     tor: null | { caps(), serve(engine, side, r, a), connect(engine, side, r, x, a), close(a) },
//     flushEach: chunks between flushes (Node 8; the phone 1: the bitmap saved after every chunk) }
//
// The records file: { v, out: { id: sender's record }, in: { id: receiver's record }, direct: { DID: true|false|"relay" },
// auto: { DID: MB (0: always ask) }, settings: { tor, prefer, auto_mb, keep_location, keep_metadata, route }, keys: { id: the manifest's
// key (sigelo-transfer/1, 64 hex) }, xfer: { DID: true }, xfer_to: { DID: true } }. keys stay out of every record listed
// or returned; a record says sealed: true instead. xfer: the pin, the contacts whose /1 manifest came here; xfer_to: those
// whose transfer_downgrade end came. Both never cleared.
//
// sigelo-transfer/1 (transfer.mjs): a manifest carries a key, its frames sealed, to a contact known to take /1 (its
// receipts said xfer: 1, the carrier's xfer_peer; or xfer, xfer_to); to any other, /0 as before (an older app refuses the
// unknown member). Only a pinned contact's manifest without key is refused: the record failed, reason transfer_downgrade
// (DOWNGRADE), the sender told `end transfer_downgrade`. A receipt never pins: it may come before the manifest of a
// sender that has not seen this side's receipt yet, and that /0 manifest is taken (2026-12-05). The refused sender's
// record fails, said; it notes xfer_to, so the file sent again goes sealed.
//
// The route (how a contact's files go, the app's Settings → Privacy): "direct" (the direct lane, the contact sees this
// device's addresses), "relay" (the direct lane only through the relay's TURN, as "Always relay my media" for that
// contact alone: the contact sees the relay's address) or "tor" (no direct lane: Tor, else the relay lane up to 8 MiB).
// Per contact: direct[DID] (true: direct, "relay", false: tor); else own agents and contacts direct; else settings.route,
// the default for everyone; none set (the CLI's start): asked (direct_ask), as before.
//
// The accept rule: a file lands without a question up to the size set
// (settings.auto_mb, default 25 MB; per contact auto[DID]) from own agents and own contacts (tier own,
// ours) and from friends whose four words were compared (compared(did), the page's), when the disk has
// room; larger, or from anyone else (words not compared, a public-code joiner, quiet), it is asked. The
// direct switch picks the lane, not the yes: off, it comes over Tor or the relay lane.
//
// The relay lane (0.1.19): a file of at most RELAY_MAX (8 MiB, send-file's) to an own agent or contact, or to a friend
// whose words were compared, that cannot go direct (no path, no Tor: the end no_path) or whose channel dropped and did
// not come back within fallbackMs (20 s), goes over sigelo-file/0 instead, once, without a question (Engine.relay): the
// receiver is told `end relay` first (its record: relayed, the partial dropped) and, where a page runs, its record is
// done once the file comes (Engine.superseded). Larger, or to anyone else: as before; the page offers Retry (retry) or,
// up to 8 MiB, Send over the relay. A channel that moves no byte for stallMs (30 s) counts as dropped; a receiver's
// record active with nothing for STALE_S (10 minutes) is listed as interrupted, and resume takes it again.
//
// Roaming (a Wi-Fi joined or left, mobile data, the network lost and back): a receiver's transfer whose channel drops is
// paused (interrupted, reason drop, `paused` its start), never failed for it: a fresh connection is offered through the
// relay once the relay session is up (carrier.connected), at once on the page's network signal (network()) or the relay
// coming back, else after retryMs doubling up to RETRY_MAX_MS; only the chunks missing are asked (the bitmap: a chunk
// counts once it is checked and flushed). A re-offer whose path fails while paused stays paused. After pauseMs (10 minutes)
// with no channel open it stops (reason no_network): the partial kept, resume goes on from it. network() also drops at
// once a channel that heard no frame for NET_STALL_MS after the signal (the old path is dead), and gives a sender's drop
// a fresh fallbackMs before the relay lane (the receiver's new offer comes first).
//
// "Always relay my media" (UI-API.md "Settings"): policy() "relay" (the page's setting) or env
// SIGELO_ICE_POLICY=relay: the direct lane only through the relay's TURN (iceTransportPolicy relay, relayed candidates
// only in the SDP: rtc-web.mjs, apps/transfer/rtc.mjs); with no TURN to be had the direct lane is left out at once
// (RELAY_ONLY, reason relay_only on the receiver's record) and the file goes over Tor or the relay lane as without one.
// A record's `relayed` (true | false) says whether the direct lane's selected candidate pair was relayed (getStats, as
// the call screen's "Via relay").
import { concatBytes } from '@noble/hashes/utils.js';
import { TRANSFER_SEND } from './carrier.mjs';
import { FILE_LABEL, MAX_FILE, safeName, sha256Hex } from './file.mjs';
import { MsgError, fail } from './kdf.mjs';
import { RELAY_ONLY } from './call.mjs';
import { refusal, refusalLine } from './metadata.mjs';
import { ALBUM } from './photo.mjs';
import {
  ANSWER_WAIT, AUTO_MB, CHUNK, DAY, GATHER_MS, ICE_MS, MANIFEST_TTL, MAX_SIZE, Have, Pull, Serve, TRANSFER_LABEL, WAIT_ALL, WAIT_CONTACT,
  acceptRule, channelLabel, checkMessage, listOf, manifest, newKey, noPath, pathOrder, sealedChannel, torRoles,
} from './transfer.mjs';

export const FILE_V = 'sigelo-transfers/1';
export { TRANSFER_LABEL };
export { RELAY_ONLY };
const KEPT = 30 * DAY, RETRY_MS = 5000, STUN_PORT = 3478;
// How far past MANIFEST_TTL a manifest's expiry may lie (the two clocks apart): a later one is cut to it (T-2).
const EXP_SKEW = 600;
export const FREE_MARGIN = 64 * CHUNK;
export const RELAY_MAX = MAX_FILE, FALLBACK_MS = 20_000, STALL_MS = 30_000, STALE_S = 600;
/** Roaming: a drop paused at most PAUSE_MS without a channel; a channel silent NET_STALL_MS after a network change is dead; retries spaced up to RETRY_MAX_MS. */
export const PAUSE_MS = 600_000, NET_STALL_MS = 5000, RETRY_MAX_MS = 60_000;
/** A transfer paused PAUSE_MS without any path: what its record says. */
export const NO_NETWORK = 'no connection for 10 minutes: resume it to go on from what came';
export const STATES_LIVE_IN = ['accepted', 'offering', 'active'], STATES_LIVE_OUT = ['active', 'relaying'];
const ENDED = ['done', 'declined', 'cancelled', 'failed', 'expired', 'relayed'];
/** Over for good: nothing reads the file again but a retry (which starts from the operator's file: a record's orig). */
export const OVER = (r) => ['done', 'declined', 'cancelled', 'expired', 'relayed'].includes(r.state) || (r.state === 'failed' && !['no_path', 'cancelled', 'ice_timeout', 'tor', 'land'].includes(r.reason));
const nowS = (carrier) => (carrier?.clock ? carrier.clock() : Math.floor(Date.now() / 1000));
const later = (f) => setTimeout(f, 0);
/** A pinned contact's manifest without key: what the receiver's record says. */
export const DOWNGRADE = 'Refused: this file came without the transfer encryption their app used before; ask them to update Sigelo.';
/** Does contact c (a contacts() entry) take sigelo-transfer/1: its receipts said so, or it showed it here. The sender's choice. */
export const xferOf = (s, c) => c?.xfer_peer === true || s.xfer?.[c?.did] === true || s.xfer_to?.[c?.did] === true;
/** Is did pinned: its /1 manifest came here. The receiver's rule (a receipt alone never pins). */
export const pinnedOf = (s, did) => s.xfer?.[did] === true;
const mark = (s, k, did) => { s[k] ??= {}; s[k][did] = true; };

// ---------------------------------------------------------------- the records

/** Load, purge, change (fn), save, under the file's lock. → fn's result. */
export function state(io, now, fn = () => undefined) {
  return io.lock(() => {
    let s = { v: FILE_V, out: {}, in: {}, direct: {}, auto: {}, settings: {} };
    const text = io.read();
    if (text !== null) {
      try { s = JSON.parse(text); } catch (e) { fail('transfer_file', `the transfers file does not parse (${e.message}): delete it to drop the transfers in progress`); }
      if (s?.v !== FILE_V || typeof s.out !== 'object' || typeof s.in !== 'object') fail('transfer_file', `the transfers file is not a ${FILE_V} file`);
      s.direct ??= {}; s.settings ??= {}; s.auto ??= {};
    }
    const before = JSON.stringify(s);
    for (const side of ['out', 'in']) for (const [k, r] of Object.entries(s[side])) if (ENDED.includes(r.state) && r.at + KEPT < now) delete s[side][k];
    if (s.keys) for (const k of Object.keys(s.keys)) if (!s.out[k] && !s.in[k]) delete s.keys[k];
    const out = fn(s);
    // A cleaned copy (metadata removed, io.clean: transfer-node.mjs) let go once every record sending it is over for good.
    io.settle?.(s);
    if (JSON.stringify(s) !== before) io.write(JSON.stringify(s, null, 2));
    return out;
  });
}

/** The live contact named (DID or name), or not_contact. */
export function contactOf(carrier, who) {
  const cs = carrier.contacts().contacts.filter((c) => !c.revoked);
  const hit = typeof who === 'string' && who.startsWith('did:sigelo:') ? cs.filter((c) => c.did === who || c.chain?.includes(who)) : cs.filter((c) => c.name === who);
  if (hit.length === 0) fail('not_contact', `${JSON.stringify(who)} is not a contact`);
  if (hit.length > 1) fail('name', `${hit.length} contacts are named ${JSON.stringify(who)}: use the DID`);
  return hit[0];
}
const own = (c) => c.tier === 'own' || c.ours === true;
export const ROUTES = ['direct', 'relay', 'tor'];
const routeOfDirect = (v) => (v === true ? 'direct' : v === 'relay' ? 'relay' : v === false ? 'tor' : null);
const directOfRoute = (r) => (r === 'direct' ? true : r === 'relay' ? 'relay' : r === 'tor' ? false : undefined);
const routeDefault = (s) => (ROUTES.includes(s.settings?.route) ? s.settings.route : null);
/** How this contact's files go: "direct", "relay" or "tor"; null: not asked yet (no choice for them, no default). */
export const routeFor = (s, c) => (Object.hasOwn(s.direct, c.did) ? routeOfDirect(s.direct[c.did]) : own(c) ? 'direct' : routeDefault(s));
/** May this contact learn this agent's addresses (direct)? true (direct, or through the relay's TURN), false, or null: not asked yet (never for own). */
export const directFor = (s, c) => { const r = routeFor(s, c); return r === null ? null : r !== 'tor'; };
const decideDirect = (s, c, direct) => {
  if (direct === true || direct === false) { s.direct[c.did] = direct; return direct; }
  const d = directFor(s, c);
  if (d === null) fail('direct_ask', `direct shows ${c.name} this device's public and local addresses; say once whether it may (direct on or off for ${c.name}); off: Tor only`);
  return d;
};
/** How far a contact is known (the accept rule): own, compared (a friend whose words were compared), or other. */
export function trustOf(c, compared = () => false) {
  if (own(c)) return 'own';
  if (c.tier === 'quiet' || (c.via !== undefined && c.via !== null)) return 'other';
  return compared(c.did) ? 'compared' : 'other';
}
export const autoDefault = (s) => (Number.isFinite(s.settings.auto_mb) && s.settings.auto_mb >= 0 ? s.settings.auto_mb : AUTO_MB);
const settingsOf = (s) => ({ tor: s.settings.tor !== false, prefer: s.settings.prefer === 'private' ? 'private' : 'fast', auto_mb: autoDefault(s), keep_location: s.settings.keep_location === true, keep_metadata: s.settings.keep_metadata === true, route: routeDefault(s) });
const sendMsg = (carrier, to, content, local) => carrier.send(to, content, { label: TRANSFER_LABEL, internal: TRANSFER_SEND, local });

// ---------------------------------------------------------------- the verbs

/** The sender: the file hashed (io.prepare), its manifest sent. group: the gid of a group's fan-out (kept here only). */
export async function send({ carrier, io, to, path, doc, via = 'auto', direct, local = false, group = null, keepMetadata }) {
  if (via !== 'auto' && via !== 'tor') fail('usage', 'via: auto or tor');
  const c = contactOf(carrier, to);
  state(io, nowS(carrier), (s) => decideDirect(s, c, direct));
  const f = await prepare({ io, path, doc, keepMetadata });
  const r = await sendTo({ carrier, io, to: c.did, f, via, direct, local, group });
  return f.meta ? { ...r, metadata: f.meta } : r;
}
/**
 * The file sent, hashed once: → { file, name, size, mtimeMs, hashes, whole, meta? } (sendTo, fanOut take it).
 * keepMetadata (true, false; absent: the setting keep_metadata, off by default): false has the io clean a copy first
 * (metadata.mjs: location, camera, dates, authors out, on this device, before anything is encrypted) and send that one; meta
 * then says what was found ({ kind, state, found, partial }). An io without clean sends the file as it is. A file removal
 * could not clean (metadata.mjs refusal: damaged, too large, an encrypted PDF, not the kind its name says) is refused,
 * check metadata (its meta beside): it goes only kept. kept: true on what goes as it is by choice (a retry keeps it so).
 * keepHow: the words that keep it, for the refusal's line.
 */
export async function prepare({ io, path, doc, name, keepMetadata, keepHow, again = false }) {
  if (keepMetadata !== undefined && typeof keepMetadata !== 'boolean') fail('usage', 'keep_metadata: true or false');
  const keep = keepMetadata ?? state(io, Math.floor(Date.now() / 1000), (s) => s.settings.keep_metadata === true);
  const f = await io.prepare({ path, doc, ...(name !== undefined && { name }), clean: !keep, ...(again && { again: true }) });
  if (keep) return { ...f, kept: true };
  const label = name ?? f.name ?? String(path ?? doc ?? '').split('/').pop();
  const no = f.meta ? refusal(f.meta, label) : null;
  if (no) throw Object.assign(new MsgError('metadata', refusalLine(label, no.why, keepHow)), { message: refusalLine(label, no.why, keepHow), metadata: f.meta });
  return f;
}
/** A file prepared, offered to one contact (the direct switch settled first). */
export async function sendTo({ carrier, io, to, f, via = 'auto', direct, local = false, group = null, topic = null, caption = null, album = null }) {
  if (via !== 'auto' && via !== 'tor') fail('usage', 'via: auto or tor');
  const c = contactOf(carrier, to), now = nowS(carrier);
  state(io, now, (s) => decideDirect(s, c, direct));
  return sendPrepared({ carrier, io, c, f, via, local, group, now, topic, caption, album });
}
/**
 * A group's file: one transfer per member this side is paired with, the file hashed once
 * (f); members reached only through the creator are listed unpaired (they get the preview alone).
 * members: [{ did, name, contact }] (the others; contact: paired here). Before anything is sent, a member
 * whose direct switch is not set and no direct given: direct_ask naming them. → { sent, unpaired, failed }.
 */
export async function fanOut({ carrier, io, members, f, direct, via = 'auto', local = false, group }) {
  const paired = [], unpaired = [];
  for (const m of members) {
    let c = null;
    if (m.contact) { try { c = contactOf(carrier, m.did); } catch {} }
    (c ? paired : unpaired).push(c ? { did: c.did, name: c.name, c } : { did: m.did, name: m.name });
  }
  if (direct !== true && direct !== false) {
    const ask = state(io, nowS(carrier), (s) => paired.filter((p) => directFor(s, p.c) === null).map((p) => p.name));
    if (ask.length) fail('direct_ask', `direct shows ${ask.join(', ')} this device's public and local addresses; say once whether they may (direct on or off); off: Tor only`);
  }
  const sent = [], failed = [];
  for (const p of paired) {
    try { const r = await sendTo({ carrier, io, to: p.did, f, via, direct: direct ?? undefined, local, group }); sent.push({ did: p.did, name: p.name, id: r.id }); }
    catch (e) { failed.push({ did: p.did, name: p.name, check: e.check ?? 'send', detail: e.message }); }
  }
  return { sent, unpaired: unpaired.map(({ did, name }) => ({ did, name })), failed };
}
/** A file hashed once, offered to contact c (a group's members share one f). topic: the chat topic it goes in (its manifest
 *  names it only to a contact whose app knows topics, topic_peer; the receiver files its bubble there). caption: the text sent
 *  with it (transfer.mjs manifest), named only to a contact whose receipts said caption: 1 (caption_peer); → captioned: it went.
 *  album: the id of the album it goes in (photo.mjs ALBUM), named only to a contact whose receipts said album: 1 (album_peer). */
export async function sendPrepared({ carrier, io, c, f, via = 'auto', local = false, group = null, now = nowS(carrier), topic = null, caption = null, album = null }) {
  if (f.size > MAX_SIZE) fail('transfer_too_large', `${f.size} bytes: at most ${MAX_SIZE} (16 GiB) a file`);
  const key = state(io, now, (s) => (xferOf(s, c) ? newKey() : null)), tp = typeof topic === 'string' && /^[a-z2-7]{6}$/.test(topic) && c.topic_peer === true && !group ? topic : null;
  const cap = typeof caption === 'string' && caption !== '' && c.caption_peer === true && !group ? caption : null;
  const alb = typeof album === 'string' && ALBUM.test(album) && c.album_peer === true && !group ? album : null;
  const m = manifest({ name: safeName(f.name), size: f.size, sha256: f.whole, hashes: f.hashes, now, key, topic: tp, caption: cap, album: alb });
  io.list.write(m.id, 'out', f.hashes);
  const rec = { id: m.id, to: c.did, contact: c.name, file: f.file, name: m.name, size: m.size, mtimeMs: f.mtimeMs, sha256: m.sha256, chunks: m.chunks, list: m.list, exp: m.exp, via, state: 'offered', attempt: 0, at: now, sent: 0, ...(group && { group }), ...(key && { sealed: true }), ...(tp && { topic: tp }), ...(cap && { caption: cap }), ...(alb && { album: alb }), ...(f.orig && { orig: f.orig }), ...(f.kept && { kept: true }) };
  state(io, now, (s) => { s.out[m.id] = rec; if (key) { s.keys ??= {}; s.keys[m.id] = key; } });
  try { await sendMsg(carrier, c.did, m, local); } catch (e) {
    state(io, now, (s) => { s.out[m.id].state = 'failed'; s.out[m.id].reason = e.check ?? 'send'; s.out[m.id].detail = e.message; });
    throw e;
  }
  return rec;
}

const recIn = (s, id) => s.in[id] ?? fail('transfer_unknown', `no transfer ${id} offered here`);
/** Either side's record: → { side, r }. */
const either = (s, id) => (s.in[id] ? { side: 'in', r: s.in[id] } : s.out[id] ? { side: 'out', r: s.out[id] } : fail('transfer_unknown', `no transfer ${id}`));
const haveOf = (io, r) => { const b = io.have.read(r.id); try { return new Have(r.chunks, b ?? undefined); } catch { return new Have(r.chunks); } };
/** Free disk for a record (in s), or disk_full. */
const room = (io, r, promised = 0) => {
  const need = r.size - haveOf(io, r).bytes(r.size), free = io.free();
  // Not known yet (a page's first answer still to come): nothing is taken on trust (T-12); an accept says so.
  if (free === null || free === undefined || Number.isNaN(free)) fail('disk_unknown', `the free space here is not known yet: accept ${r.name} again in a moment`);
  if (free < need + promised + FREE_MARGIN) fail('disk_full', `${r.name} needs ${need} bytes more here, ${free} are free${promised ? ` (${promised} promised to files accepted before)` : ''}`);
};

/** The receiver's yes to a manifest (or a resume of one that stopped): free disk checked, the direct switch settled. */
export function accept({ carrier, io, id, direct, via }) {
  const now = nowS(carrier);
  return state(io, now, (s) => {
    const r = recIn(s, id);
    if (!['asked', 'interrupted', 'failed'].includes(r.state) || (r.state === 'failed' && !['no_path', 'cancelled', 'ice_timeout', 'tor', 'land'].includes(r.reason))) fail('transfer_state', `transfer ${id} is ${r.state}${r.reason ? ` (${r.reason})` : ''}`);
    if (r.exp <= now) fail('transfer_expired', `the offer of ${r.name} expired`);
    const c = contactOf(carrier, r.from);
    decideDirect(s, c, direct);
    room(io, r);
    if (via === 'tor' || via === 'auto') r.via = via;
    r.state = 'accepted'; r.auto = 0; r.at = now; delete r.reason; delete r.detail;
    return { ...r };
  });
}
/**
 * The receiver's resume: accept's, and also a transfer that is accepted, offering or active but stuck (the channel
 * went and nothing came back, 0.1.19: it answered "is active (drop)" and did nothing): offered again (restart: the
 * engine drops what it holds of it first); only the chunks missing are asked.
 */
export function resume({ carrier, io, id, direct, via }) {
  const now = nowS(carrier);
  const live = state(io, now, (s) => STATES_LIVE_IN.includes(recIn(s, id).state));
  if (!live) return accept({ carrier, io, id, direct, via });
  return state(io, now, (s) => {
    const r = recIn(s, id);
    if (r.exp <= now) fail('transfer_expired', `the offer of ${r.name} expired`);
    decideDirect(s, contactOf(carrier, r.from), direct);
    if (via === 'tor' || via === 'auto') r.via = via;
    Object.assign(r, { state: 'accepted', restart: true, auto: 0, at: now });
    delete r.reason; delete r.detail; delete r.retryAt;
    return { ...r };
  });
}
/** Stuck: active with no byte for STALE_S (an offer unanswered lapses on its own, ANSWER_WAIT). */
const stale = (r, now) => r.state === 'active' && now - Math.max(r.last ?? 0, r.offerAt ?? 0, r.at ?? 0) > STALE_S;
const staleDetail = () => `nothing came for over ${STALE_S / 60} minutes: resume it`;
/**
 * The sender's Retry: the transfer ended here or there (failed, expired, a drop), so the file is offered afresh: the
 * old one cancelled (the receiver told), the file read again (it must still be there), a new manifest. → the new record.
 */
export async function retry({ carrier, io, id, local = false, engine = null }) {
  const now = nowS(carrier);
  const r = state(io, now, (s) => {
    const x = s.out[id] ?? fail('transfer_unknown', `no transfer ${id} sent from here`);
    if (['done', 'relaying', 'cancelled', 'declined'].includes(x.state)) fail('transfer_state', `transfer ${id} is ${x.state}`);
    return { ...x };
  });
  // A cleaned copy: cleaned again from the operator's file (orig), the copy itself may be gone. The file itself (nothing
  // was found in it, or it was kept): kept by choice, read again as it is; else it must be the file offered (a change could
  // have brought metadata in), and is cleaned again (refused as prepare refuses).
  let f;
  // again: a file sent from here before (its folder was allowed then), so the work-folder rule is not asked again.
  if (r.orig) f = await prepare({ io, path: r.orig, doc: r.orig, keepMetadata: false, again: true });
  else if (r.kept) f = { ...(await io.prepare({ path: r.file, doc: r.file, again: true })), kept: true };
  else {
    if (await io.changed(r)) fail('file_changed', `${r.name} changed or went since it was offered: send it again`);
    f = await prepare({ io, path: r.file, doc: r.file, keepMetadata: false, again: true });
  }
  engine?.drop(id, 'cancelled');
  state(io, now, (s) => { if (s.out[id]) Object.assign(s.out[id], { state: 'cancelled', at: now, retried: true }); });
  await sendMsg(carrier, r.to, { typ: 'end', id, reason: 'cancelled' }, local).catch(() => {});
  const c = contactOf(carrier, r.to);
  return sendPrepared({ carrier, io, c, f, via: r.via ?? 'auto', local, group: r.group ?? null, now });
}
/** The receiver's no: the sender is told declined; nothing was written. */
export async function decline({ carrier, io, id, local = false }) {
  const now = nowS(carrier);
  const r = state(io, now, (s) => {
    const x = recIn(s, id);
    if (x.state !== 'asked') fail('transfer_state', `transfer ${id} is ${x.state}`);
    x.state = 'declined'; x.at = now;
    return { ...x };
  });
  await sendMsg(carrier, r.from, { typ: 'end', id, reason: 'declined' }, local).catch(() => {});
  return r;
}
/** Either side stops a transfer: the other is told cancelled; the receiver's partials go. */
export async function cancel({ carrier, io, id, local = false, engine = null }) {
  const now = nowS(carrier);
  const { side, r } = state(io, now, (s) => {
    const x = either(s, id);
    if (['done', 'declined', 'cancelled', 'expired'].includes(x.r.state)) fail('transfer_state', `transfer ${id} is ${x.r.state}`);
    x.r.state = 'cancelled'; x.r.at = now;
    return { side: x.side, r: { ...x.r } };
  });
  engine?.drop(id, 'cancelled');
  if (side === 'in') dropPartial(io, id);
  await sendMsg(carrier, side === 'in' ? r.from : r.to, { typ: 'end', id, reason: 'cancelled' }, local).catch(() => {});
  return r;
}
/** A finished, failed or unwanted record and its partials gone here. One not over yet (an offer still out, a file asked
 *  here) is ended there too (cancelled, declined), so it is not offered again nor sent over the relay lane (T-11). */
export function forget({ carrier, io, id, engine = null, local = false }) {
  const now = nowS(carrier);
  const { r, side } = state(io, now, (s) => {
    const x = either(s, id);
    if (x.side === 'in' && STATES_LIVE_IN.includes(x.r.state)) fail('transfer_state', `transfer ${id} is ${x.r.state}: cancel it first`);
    delete s[x.side][id];
    return x;
  });
  engine?.drop(id, 'cancelled');
  dropPartial(io, id);
  io.list.drop(id, 'out');
  const open = side === 'out' ? !['done', 'declined', 'cancelled', 'expired', 'relayed'].includes(r.state) : ['asked', 'interrupted'].includes(r.state);
  if (open) void sendMsg(carrier, side === 'in' ? r.from : r.to, { typ: 'end', id, reason: side === 'in' ? 'declined' : 'cancelled' }, local).catch(() => {});
  return r;
}
export function dropPartial(io, id) { io.part.drop(id); io.have.write(id, null); io.list.drop(id, 'in'); }

/** Both sides' records, newest first, with what the engine of this process knows live. */
export function list({ carrier, io, engine = null }) {
  const now = nowS(carrier);
  return state(io, now, (s) => {
    const live = (r) => ({ ...r, ...(engine?.progress(r.id) ?? {}) });
    const sort = (a, b) => b.at - a.at;
    return {
      out: Object.values(s.out).map((r) => { const { file: _f, ...x } = live(r); return x; }).sort(sort),
      in: Object.values(s.in).map((r) => (stale(r, now) && !engine?.attempts.get(r.id)?.channel ? { ...live(r), state: 'interrupted', reason: 'stalled', detail: staleDetail(r) } : live(r))).sort(sort),
      // direct: true|false for older pages ("relay" reads true: the direct lane, through TURN); route: each one's route.
      direct: Object.fromEntries(Object.entries(s.direct).map(([k, v]) => [k, v !== false])),
      route: Object.fromEntries(Object.entries(s.direct).map(([k, v]) => [k, routeOfDirect(v)])),
      auto: { ...s.auto },
      settings: settingsOf(s),
    };
  });
}
export function setDirect({ carrier, io, contact, on }) {
  if (typeof on !== 'boolean') fail('usage', 'on: true or false');
  const c = contactOf(carrier, contact);
  return state(io, nowS(carrier), (s) => { s.direct[c.did] = on; return { did: c.did, name: c.name, direct: on }; });
}
/** A contact's route ("direct", "relay", "tor"), or null: back to the default (own: direct; else settings.route). */
export function setRoute({ carrier, io, contact, route }) {
  if (route !== null && !ROUTES.includes(route)) fail('usage', 'route: direct, relay, tor or null (the default)');
  const c = contactOf(carrier, contact);
  return state(io, nowS(carrier), (s) => {
    if (route === null) delete s.direct[c.did]; else s.direct[c.did] = directOfRoute(route);
    return { did: c.did, name: c.name, route, uses: routeFor(s, c) };
  });
}
const mbOk = (x) => Number.isFinite(x) && x >= 0 && x <= MAX_SIZE / 1e6;
/** A contact's own size for the accept rule: MB (0: always ask), or null: the default. */
export function setAuto({ carrier, io, contact, mb }) {
  if (mb !== null && !mbOk(mb)) fail('usage', 'mb: 0 (always ask) to 17179, or null (the default)');
  const c = contactOf(carrier, contact);
  return state(io, nowS(carrier), (s) => {
    if (mb === null) delete s.auto[c.did]; else s.auto[c.did] = mb;
    return { did: c.did, name: c.name, auto_mb: mb };
  });
}
/** The settings, patched: { tor: true|false, prefer: 'fast'|'private', auto_mb: MB (0: always ask), keep_location: camera photos keep their location tags (default false: removed),
 *  keep_metadata: files sent keep their metadata (default false: removed, metadata.mjs),
 *  route: 'direct'|'relay'|'tor' (how files go for everyone without a choice of their own), null: none (asked) }. */
export function settings({ io, patch = {}, now = Math.floor(Date.now() / 1000) }) {
  if (patch.tor !== undefined && typeof patch.tor !== 'boolean') fail('usage', 'tor: on or off');
  if (patch.prefer !== undefined && patch.prefer !== 'fast' && patch.prefer !== 'private') fail('usage', 'prefer: fast or private');
  if (patch.auto_mb !== undefined && !mbOk(patch.auto_mb)) fail('usage', 'auto_mb: 0 (always ask) to 17179');
  if (patch.keep_location !== undefined && typeof patch.keep_location !== 'boolean') fail('usage', 'keep_location: true or false');
  if (patch.keep_metadata !== undefined && typeof patch.keep_metadata !== 'boolean') fail('usage', 'keep_metadata: true or false');
  if (patch.route !== undefined && patch.route !== null && !ROUTES.includes(patch.route)) fail('usage', 'route: direct, relay, tor or null');
  return state(io, now, (s) => {
    for (const k of ['tor', 'prefer', 'auto_mb', 'keep_location', 'keep_metadata']) if (patch[k] !== undefined) s.settings[k] = patch[k];
    if (patch.route === null) delete s.settings.route; else if (patch.route !== undefined) s.settings.route = patch.route;
    return settingsOf(s);
  });
}

const hostOf = (relay) => (typeof relay === 'string' && relay ? relay.replace(/:\d+$/, '') : null);
/** The STUN servers for a transfer with contact c: env.SIGELO_STUN, else this agent's relay host and the contact's, port 3478. */
export function stunFor(carrier, c, env = {}) {
  if (env.SIGELO_STUN !== undefined) return env.SIGELO_STUN.split(',').map((x) => x.trim()).filter(Boolean).map((x) => (/:\d+$/.test(x) ? x : `${x}:${STUN_PORT}`));
  return [...new Set([hostOf(carrier.relay), hostOf(c?.relay)].filter(Boolean))].map((h) => `${h}:${STUN_PORT}`);
}

// ---------------------------------------------------------------- the engine

export class Engine {
  /**
   * carrier: started (it holds the session); io (above); rtc: () → the direct path's module ({ peer }) or null;
   * stun: a list, or null for stunFor(env); turn: null (ask carrier.turnServer at each attempt; env.SIGELO_TURN=off: never), false (none),
   * or a function → { urls, username, credential } | null; pro: () → whether this agent's pool is Pro; compared(did): the four
   * words of that contact were compared (the accept rule); maxServe: transfers served at once (the rest wait,
   * their offers kept); onEvent(e): {type: 'transfer', what, id, …}; fallbackMs: a drop not picked up again within it goes
   * over the relay lane (up to 8 MiB, own and compared); stallMs: a channel with no byte for so long counts as dropped;
   * policy: () → "relay" | "all" (the page's "Always relay my media"; env SIGELO_ICE_POLICY=relay says relay too);
   * pauseMs: a drop paused this long with no channel stops (no_network); netStallMs: after network(), a channel silent so long is dropped;
   * clock: () → milliseconds, what the pause, its retries and the silent-channel drop are timed by (a test's own; Date.now).
   */
  constructor({ carrier, io, rtc = async () => null, stun = null, turn = null, env = {}, pro = () => false, compared = () => false, maxServe = Infinity, onEvent = () => {}, retryMs = RETRY_MS, torConnectMs = 120_000, timer = true,
    fallbackMs = FALLBACK_MS, stallMs = STALL_MS, policy = () => 'all', pauseMs = PAUSE_MS, netStallMs = NET_STALL_MS, clock = Date.now }) {
    Object.assign(this, { carrier, io, rtcLoad: rtc, stun, turn, env, pro, compared, maxServe, onEvent, retryMs, torConnectMs, fallbackMs, stallMs, policy, pauseMs, netStallMs, ms: clock });
    this.relaying = new Set();   // ids going over the relay lane from this process (relay)
    this.attempts = new Map();   // id → { role, attempt, peer, channel, proto, onion, server, got, sent, path }
    this.held = [];              // offers waiting for a free slot (maxServe)
    this.chain = Promise.resolve(); this.again = false; this.running = false; this.closed = false;
    this.timer = timer ? setInterval(() => this.kick(), 2000) : null; this.timer?.unref?.();
    this.capsAt = 0; this.caps = null;
  }
  now() { return nowS(this.carrier); }
  st(fn) { return state(this.io, this.now(), fn); }
  emit(what, x) { try { this.onEvent({ type: 'transfer', what, ...x, at_ms: Date.now() }); } catch {} }
  async rtc() { if (this.rtcMod === undefined) this.rtcMod = await this.rtcLoad(); return this.rtcMod; }
  async torCaps() {
    const on = this.st((s) => settingsOf(s).tor);
    if (!on || !this.io.tor) return { serve: false, connect: false };
    if (!this.caps || Date.now() - this.capsAt > 60_000) { this.caps = await this.io.tor.caps(); this.capsAt = Date.now(); }
    return this.caps;
  }
  stunOf(c) { return this.stun ?? stunFor(this.carrier, c, this.env); }
  /** The TURN server for an attempt starting now (relay/turn.mjs, fresh credentials), or null: STUN alone, as before.
   *  rtc: the direct path's module; only one with TURN_OK true gets one (werift: apps/transfer/rtc.mjs, with its DTLS checks). */
  /** The ICE policy of an attempt starting now: "relay" when the setting, SIGELO_ICE_POLICY or contact c's route says so, else "all". */
  policyNow(c = null) {
    let p = null; try { p = typeof this.policy === 'function' ? this.policy() : this.policy; } catch {}
    if (p === 'relay' || this.env.SIGELO_ICE_POLICY === 'relay') return 'relay';
    return c && this.st((s) => routeFor(s, c)) === 'relay' ? 'relay' : 'all';
  }
  /** The direct lane's peer for an attempt, under the policy: { peer, turn } or { peer: null } (relay only, no TURN). */
  async #peerFor(rtc, c) {
    const policy = this.policyNow(c), turn = await this.turnOf(rtc);
    if (policy === 'relay' && turn === null) return { peer: null, turn: null };
    return { peer: await rtc.peer({ stun: this.stunOf(c), turn, gatherMs: GATHER_MS, ...(policy === 'relay' && { policy }) }), turn };
  }
  /** The channel is open: whether its selected pair is relayed, in the record (`relayed`) and the attempt. */
  async #opened(side, id, a) {
    let v = null;
    try { v = (await a.peer?.relayed?.()) ?? null; } catch {}
    a.relayed = v;
    // A channel again: a pause for the network is over (the next drop starts its own).
    this.st((s) => { const y = s[side][id]; if (y) { if (v === null) delete y.relayed; else y.relayed = v; if (side === 'in') { delete y.paused; y.auto = 0; } } });
  }
  async turnOf(rtc) {
    if (rtc?.TURN_OK !== true || this.turn === false || this.env.SIGELO_TURN === 'off') return null;
    const f = typeof this.turn === 'function' ? this.turn : () => this.carrier.turnServer?.();
    try { return (await f()) ?? null; } catch { return null; }
  }
  /** One round soon (a `transfer` event, a kick from a verb beside this process). */
  kick() {
    if (this.closed) return this.chain;
    if (this.running) { this.again = true; return this.chain; }
    this.running = true;
    this.chain = this.chain.then(async () => { do { this.again = false; await this.round(); } while (this.again && !this.closed); }).catch((e) => this.emit('error', { detail: e.message })).finally(() => { this.running = false; });
    return this.chain;
  }
  /**
   * The network changed (the page's signal) or, stall false, the relay session came back: each receiver's transfer paused
   * by a drop offers again now (its backoff reset); with stall, a channel that hears no frame within netStallMs is dropped
   * (its path went with the old network) and a sender's drop waits a fresh fallbackMs before the relay lane.
   */
  network({ stall = true } = {}) {
    if (this.closed) return this.chain;
    const t = this.ms();
    if (stall) {
      for (const a of this.attempts.values()) if (a.role === 'in' && a.channel) a.netAt = t;
      setTimeout(() => void this.kick(), this.netStallMs + 50).unref?.();
    }
    this.st((s) => {
      for (const r of Object.values(s.in)) if (r.state === 'interrupted' && r.reason === 'drop') { r.retryAt = 0; r.auto = 0; }
      if (stall) for (const r of Object.values(s.out)) if (r.state === 'offered' && r.dropAt) r.dropAt = t;
    });
    return this.kick();
  }
  /** Is the relay session up (carrier.connected; a carrier without it: taken as up). */
  up() { try { return typeof this.carrier.connected === 'function' ? this.carrier.connected() !== false : true; } catch { return true; } }
  /** Is the receiver's transfer id paused for the network (round stops it past pauseMs: no_network, never failed). */
  pausedIn(id) { return this.st((s) => Boolean(s.in[id]?.paused)); }
  live() { return this.attempts.size > 0 || this.st((s) => Object.values(s.in).some((r) => STATES_LIVE_IN.includes(r.state)) || Object.values(s.out).some((r) => STATES_LIVE_OUT.includes(r.state))); }
  /** Resolves true when nothing is live (busy: another test), false once ms passed. */
  async idle(ms = Infinity, busy = () => this.live()) {
    const until = Date.now() + ms;
    while (Date.now() < until && !this.closed) {
      await this.kick();
      if (!busy()) return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  }
  progress(id) {
    const a = this.attempts.get(id);
    if (a) return { live: a.path ?? 'connecting', got: a.got, sent: a.sent, rate: a.rate ?? null };
    return this.held.some((h) => h.r.id === id) ? { live: 'waiting', got: 0, sent: 0, rate: null } : null;
  }
  /** An attempt of this process stopped (cancel, forget). */
  drop(id, reason) { this.held = this.held.filter((h) => h.r.id !== id); const a = this.attempts.get(id); if (!a) return; this.attempts.delete(id); a.stopped = reason; try { a.proto?.stop(reason); } catch {} this.closeAttempt(a); }
  async close() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    await this.chain.catch(() => {});
    for (const [id, a] of [...this.attempts]) {
      this.attempts.delete(id);
      a.stopped = 'closed';
      try { a.proto?.stop('cancelled'); } catch {}
      this.closeAttempt(a);
      // Stopped here, not refused there: the receiver may resume it later.
      this.st((s) => { const r = s.in[id] ?? s.out[id]; if (r && r.state === 'active') r.state = s.in[id] ? 'interrupted' : 'offered'; });
    }
  }
  closeAttempt(a) {
    try { a.channel?.close(); } catch {}
    try { a.peer?.close(); } catch {}
    try { this.io.tor?.close(a); } catch {}
  }

  async round(pick) {
    // Each message on its own: one that fails in any way (a refusal, a Tor error, a bug) is said and the batch goes on, since
    // the messages were taken from the carrier and the rest would be lost (T-10).
    for (const m of this.carrier.takeTransfers(pick)) {
      try { await this.#onMessage(m); } catch (e) {
        if (e instanceof MsgError) this.emit('refused', { from: m.from, check: e.check, detail: e.message });
        else this.emit('error', { from: m.from, detail: e?.message ?? String(e) });
      }
    }
    const now = this.now(), relay = [], stopped = [], up = pick ? true : this.up();
    const todo = this.st((s) => {
      const out = [];
      for (const r of Object.values(s.in)) {
        if (r.state === 'asked' && r.exp <= now) { r.state = 'expired'; r.at = now; }
        if (r.state === 'accepted' && (!this.attempts.has(r.id) || r.restart)) { delete r.restart; out.push(r.id); }
        // Stuck for STALE_S (an attempt this process holds that moves nothing, or none): interrupted, resume says so.
        if (stale(r, now) && !this.attempts.get(r.id)?.channel) { this.drop(r.id, 'stalled'); Object.assign(r, { state: 'interrupted', reason: 'stalled', detail: staleDetail(r), last: now }); }
        if ((r.state === 'offering' || r.state === 'active') && !this.attempts.has(r.id)) { r.state = 'interrupted'; r.reason = 'drop'; r.retryAt = 0; }
        if (r.state === 'offering' && r.offerAt + ANSWER_WAIT < now) { r.state = 'interrupted'; r.reason = 'lapsed'; r.detail = 'no answer within 10 minutes: is the sender online? transfer resume'; this.drop(r.id, 'lapsed'); }
        // Paused by a drop: offered again once the relay is up and its time came; past pauseMs without a channel, stopped
        // (no_network), the partial kept for resume.
        if (r.state === 'interrupted' && r.reason === 'drop') {
          r.paused ??= this.ms();
          if (this.ms() - r.paused >= this.pauseMs) { Object.assign(r, { reason: 'no_network', detail: NO_NETWORK, last: now }); delete r.paused; delete r.retryAt; stopped.push(r.id); }
          else if (up && !this.attempts.has(r.id) && (r.retryAt ?? 0) <= this.ms()) { r.auto = (r.auto ?? 0) + 1; r.state = 'accepted'; out.push(r.id); }
        }
        if (['interrupted', 'failed', 'cancelled'].includes(r.state) && (r.last ?? r.at) + MANIFEST_TTL < now && (this.io.part.exists?.(r.id) ?? true)) { dropPartial(this.io, r.id); r.state = 'expired'; }
      }
      for (const r of Object.values(s.out)) {
        if (r.state === 'offered' && r.exp <= now) { r.state = 'expired'; r.at = now; }
        if (r.state === 'active' && !this.attempts.has(r.id)) { r.state = 'offered'; if (!pick) r.dropAt ??= Date.now(); }
        // Over the relay lane when a process went mid-way: said, the page offers it again.
        if (!pick && r.state === 'relaying' && !this.relaying.has(r.id)) Object.assign(r, { state: 'failed', reason: 'relay', detail: 'stopped while it went over the relay: send it over the relay again', at: now });
        if (!pick && r.state === 'offered' && r.dropAt && Date.now() - r.dropAt >= this.fallbackMs && !this.attempts.has(r.id)) relay.push(r.id);
      }
      return out;
    });
    for (const id of stopped) this.emit('interrupted', { id, side: 'in', reason: 'no_network' });
    if (pick) return;   // intake: no session here
    for (const id of relay) this.fallback(id);
    // A channel that moves nothing for stallMs: dropped here (not stopped: the other side is not told cancelled).
    for (const [id, a] of [...this.attempts]) {
      // After a network change: a channel that heard no frame within netStallMs rode the old path.
      if (a.netAt && (a.heard ?? 0) > a.netAt) delete a.netAt;
      const gone = a.netAt !== undefined && this.ms() - a.netAt >= this.netStallMs;
      if (!a.channel || (!gone && Date.now() - (a.moved ?? Date.now()) < this.stallMs)) continue;
      this.attempts.delete(id); a.stopped = 'stalled'; this.closeAttempt(a);
      if (a.role === 'in') this.interrupt(id, 'drop', gone ? 'the network changed: resumed with a new offer' : `nothing came for ${Math.round(this.stallMs / 1000)} s: resumed with a new offer`, gone);
      else { this.st((s) => { const r = s.out[id]; if (r?.state === 'active') Object.assign(r, { state: 'offered', dropAt: Date.now() }); }); this.emit('interrupted', { id, side: 'out' }); }
    }
    // Offers held for a free slot (maxServe), oldest first.
    while (this.held.length && this.serving() < this.maxServe) { const h = this.held.shift(); void this.#onOffer(h.r, h.x, h.m).catch((e) => this.emit('error', { id: h.r.id, detail: e.message })); }
    for (const id of todo) {
      await this.#offer(id).catch((e) => {
        // The attempt it may have left goes with it: a paused record waiting on an attempt that never runs would never retry.
        if (!this.pausedIn(id)) return this.fail('in', id, e.check ?? 'offer', e.message);
        this.drop(id, 'offer');
        this.interrupt(id, 'drop', `paused: ${e.message}`);
      });
    }
  }
  serving() { let n = 0; for (const a of this.attempts.values()) if (a.role === 'out') n++; return n; }

  fail(side, id, reason, detail) {
    this.st((s) => { const r = s[side][id]; if (r && !['done', 'cancelled', 'declined', 'relayed', 'relaying'].includes(r.state)) Object.assign(r, { state: 'failed', reason, detail, at: this.now() }); });
    this.emit('failed', { id, side, reason, detail });
  }

  async #onMessage(m) {
    const x = checkMessage(m.content), now = this.now();
    if (x.typ === 'manifest') {
      // The expiry is the sender's word: kept at most MANIFEST_TTL (and a clock's EXP_SKEW) from its arrival here.
      const exp = Math.min(x.exp, now + MANIFEST_TTL + EXP_SKEW);
      let c = null;
      try { c = contactOf(this.carrier, m.from); } catch {}
      const trust = c ? trustOf(c, this.compared) : 'other';
      const r = this.st((s) => {
        if (s.in[x.id]) return null;   // seen
        // An id this side sends under (a contact echoing it): never taken as an incoming one (its key, cancel and forget are mine).
        if (s.out[x.id]) return 'echo';
        if (x.exp <= now) return null;
        // sigelo-transfer/1: a key pins the sender (it sent /1); none, from a contact pinned so, is refused.
        if (x.key !== undefined) { mark(s, 'xfer', m.from); s.keys ??= {}; s.keys[x.id] = x.key; }
        else if (pinnedOf(s, m.from)) {
          s.in[x.id] = { id: x.id, from: m.from, contact: m.name, name: safeName(x.name), size: x.size, sha256: x.sha256, chunks: x.chunks, list: x.list, exp, state: 'failed', reason: 'transfer_downgrade', detail: DOWNGRADE, attempt: 0, at: now, got: 0 };
          return 'downgrade';
        }
        const waiting = Object.values(s.in).filter((y) => y.state === 'asked');
        if (waiting.length >= WAIT_ALL || waiting.filter((y) => y.from === m.from).length >= WAIT_CONTACT) return 'busy';
        const rec = { id: x.id, from: m.from, contact: m.name, name: safeName(x.name), size: x.size, sha256: x.sha256, chunks: x.chunks, list: x.list, exp, state: 'asked', attempt: 0, at: now, got: 0, ...(x.key !== undefined && { sealed: true }), ...(x.topic !== undefined && { topic: x.topic }), ...(x.caption !== undefined && { caption: x.caption }), ...(x.album !== undefined && { album: x.album }) };
        s.in[x.id] = rec;
        // The accept rule: a yes given by the rule, when the disk has room. Whatever the direct switch: off (or not
        // asked yet), #offer leaves direct out and the file comes over Tor, else the sender's relay lane (no_path).
        // Only when one of those lanes can carry it: direct on, or Tor on here, or within the relay lane's 8 MiB;
        // else it is asked (Accept asks the direct question), never accepted to fail no_path unseen.
        const mb = Object.hasOwn(s.auto, m.from) ? s.auto[m.from] : null;
        const lane = c && (directFor(s, c) === true || x.size <= RELAY_MAX || (settingsOf(s).tor && !!this.io.tor));
        // The rule's yeses still coming count as waiting ones do (WAIT_CONTACT a contact, WAIT_ALL in all), and the disk
        // must hold them all: a sender past the 8 a batch, or many at once, is asked.
        const live = Object.values(s.in).filter((y) => y.by === 'rule' && y.id !== rec.id && ['accepted', 'offering', 'active', 'interrupted'].includes(y.state));
        const fits = live.length < WAIT_ALL && live.filter((y) => y.from === m.from).length < WAIT_CONTACT;
        if (lane && fits && acceptRule({ size: x.size, trust, limitMb: mb, defaultMb: autoDefault(s) }) === 'auto') {
          const promised = live.reduce((t, y) => t + Math.max(0, y.size - haveOf(this.io, y).bytes(y.size)), 0);
          try { room(this.io, rec, promised); rec.state = 'accepted'; rec.auto = 0; rec.by = 'rule'; } catch {}
        }
        return { ...rec };
      });
      if (r === 'echo') fail('transfer_message', 'a manifest under the id of a transfer sent from here');
      if (r === 'busy') { await sendMsg(this.carrier, m.from, { typ: 'end', id: x.id, reason: 'busy' }, false).catch(() => {}); return; }
      if (r === 'downgrade') {
        this.emit('failed', { id: x.id, side: 'in', reason: 'transfer_downgrade', detail: DOWNGRADE });
        await sendMsg(this.carrier, m.from, { typ: 'end', id: x.id, reason: 'transfer_downgrade' }, false).catch(() => {});
        return;
      }
      if (r) this.emit(r.state === 'accepted' ? 'landing' : 'asked', { id: r.id, from: r.from, contact: r.contact, name: r.name, size: r.size });
      return;
    }
    // Any other: only from the contact the transfer is with.
    const { side, r } = this.st((s) => (s.out[x.id]?.to === m.from ? { side: 'out', r: { ...s.out[x.id] } } : s.in[x.id]?.from === m.from ? { side: 'in', r: { ...s.in[x.id] } } : { side: null, r: null }));
    if (!r) fail('transfer_unknown', `a ${x.typ} for a transfer this agent has with no such contact`);
    if (x.typ === 'end') return this.#onEnd(side, r, x);
    // Detached: ICE (30 s) and a Tor connection (up to 2 minutes) must not hold the next message.
    const bg = (p) => { void p.catch((e) => this.emit('error', { id: r.id, detail: e.message })); };
    if (side === 'out' && x.typ === 'offer') {
      // Every slot busy: the offer waits here (it lives 10 minutes there).
      if (this.serving() >= this.maxServe && !this.attempts.has(r.id)) { this.held = this.held.filter((h) => h.r.id !== r.id); this.held.push({ r, x, m }); this.emit('waiting', { id: r.id }); return; }
      return bg(this.#onOffer(r, x, m));
    }
    if (side === 'in' && x.typ === 'answer') return bg(this.#onAnswer(r, x));
    if (x.typ === 'onion') return bg(this.io.tor ? this.io.tor.connect(this, side, r, x, this.attempts.get(r.id)) : Promise.resolve());
    fail('transfer_message', `a ${x.typ} on the ${side === 'in' ? 'receiving' : 'sending'} side`);
  }

  async #onEnd(side, r, x) {
    const a = this.attempts.get(r.id);
    if (x.reason === 'try_tor') {
      if (side !== 'out' || !a || a.attempt !== x.attempt || !this.io.tor) return;
      // Detached: the control port's answers (up to 15 s a command) must not hold the next message (T-10).
      void Promise.resolve().then(() => this.io.tor.serve(this, side, r, a)).catch((e) => this.emit('error', { id: r.id, detail: e?.message ?? String(e) }));
      return;
    }
    if (x.reason === 'done' && side === 'out') {
      this.st((s) => { if (s.out[r.id]) Object.assign(s.out[r.id], { state: 'done', at: this.now(), sent: r.size }); });
      if (a) { this.attempts.delete(r.id); this.closeAttempt(a); }
      this.emit('done', { id: r.id, side, name: r.name });
      return;
    }
    if (x.reason === 'transfer_downgrade') return this.#downgraded(side, r, a);
    if (x.reason === 'relay') {
      // The sender sends it over sigelo-file/0 instead: this record stops, no ghost left active.
      if (side !== 'in') return;
      if (a) { this.attempts.delete(r.id); a.stopped = 'relay'; this.closeAttempt(a); }
      this.st((s) => { const y = s.in[r.id]; if (y && y.state !== 'done') { Object.assign(y, { state: 'relayed', at: this.now(), detail: `${y.name} comes over the relay lane (sigelo-file/0) instead` }); delete y.reason; } });
      dropPartial(this.io, r.id);
      this.emit('relayed', { id: r.id, side, name: r.name });
      return;
    }
    if (a && x.attempt !== undefined && x.attempt !== a.attempt) return;
    if (a) { this.attempts.delete(r.id); a.stopped = x.reason; try { a.proto?.stop(x.reason); } catch {} this.closeAttempt(a); }
    this.held = this.held.filter((h) => h.r.id !== r.id);
    const st = x.reason === 'declined' ? 'declined' : x.reason === 'cancelled' ? 'cancelled' : 'failed';
    this.st((s) => { const y = s[side][r.id]; if (y && !['done', 'relaying', 'relayed'].includes(y.state)) Object.assign(y, { state: st, ...(st === 'failed' && { reason: x.reason, detail: x.reason === 'no_path' ? noPath(y.contact) : `the other side ended it: ${x.reason}` }), at: this.now() }); });
    if (side === 'in' && ['cancelled', 'chunk_hash', 'file_changed'].includes(x.reason)) dropPartial(this.io, r.id);
    this.emit(st, { id: r.id, side, reason: x.reason });
    if (side === 'out' && x.reason === 'no_path') this.fallback(r.id);
  }

  /**
   * The receiver refused a manifest of ours without key (transfer_downgrade): it pinned this side (a /1 manifest of ours
   * came before), so this side lost what it knew (its records restored, say). Noted (xfer_to): sent again, it goes
   * sealed. The record failed, said.
   */
  #downgraded(side, r, a) {
    if (side !== 'out') return;
    if (a) { this.attempts.delete(r.id); this.closeAttempt(a); }
    this.st((s) => { mark(s, 'xfer_to', r.to); const y = s.out[r.id]; if (y && !['done', 'relaying'].includes(y.state)) Object.assign(y, { state: 'failed', reason: 'transfer_downgrade', detail: `${y.contact}'s app refused it: it takes only encrypted transfers from here; send it again`, at: this.now() }); });
    this.emit('failed', { id: r.id, side, reason: 'transfer_downgrade' });
  }

  // ---- the relay lane (0.1.19)
  /** May transfer id (sent from here) go over the relay lane by itself: at most 8 MiB, not yet, to own or compared. */
  relayable(r) {
    if (!r || r.size > RELAY_MAX || r.relay || ['done', 'relaying', 'cancelled', 'declined'].includes(r.state)) return false;
    let c;
    try { c = contactOf(this.carrier, r.to); } catch { return false; }
    return trustOf(c, this.compared) !== 'other';
  }
  /** The direct lane failed or dropped: over the relay lane, once, when relayable. */
  fallback(id) {
    const r = this.st((s) => (s.out[id] ? { ...s.out[id] } : null));
    if (!this.relayable(r)) return false;
    void this.relay(id).catch((e) => this.emit('error', { id, detail: e.message }));
    return true;
  }
  /**
   * Transfer id, sent from here, over sigelo-file/0 (carrier.sendFile, at most 8 MiB): the receiver told `end relay`
   * first, the file read whole and checked against the manifest's SHA-256. manual: the page's "Send over the relay"
   * (any contact, and again after a failure). → the record (done, path_used relay), or failed with reason relay.
   */
  async relay(id, { manual = false } = {}) {
    const now = this.now();
    const r = this.st((s) => {
      const x = s.out[id] ?? fail('transfer_unknown', `no transfer ${id} sent from here`);
      if (['done', 'relaying', 'cancelled', 'declined'].includes(x.state)) fail('transfer_state', `transfer ${id} is ${x.state}`);
      if (x.size > RELAY_MAX) fail('file_too_large', `${x.name} is ${x.size} bytes: the relay lane carries at most ${RELAY_MAX} (8 MiB)`);
      if (!manual && x.relay) return null;
      Object.assign(x, { state: 'relaying', relay: (x.relay ?? 0) + 1, at: now });
      delete x.reason; delete x.detail; delete x.dropAt;
      return { ...x };
    });
    if (!r) return null;
    this.relaying.add(id);
    const a = this.attempts.get(id);
    if (a) { this.attempts.delete(id); a.stopped = 'relay'; this.closeAttempt(a); }
    this.held = this.held.filter((h) => h.r.id !== id);
    try {
      await sendMsg(this.carrier, r.to, { typ: 'end', id, reason: 'relay' }, false).catch(() => {});
      if (await this.io.changed(r)) fail('file_changed', `${r.name} changed or went since it was offered: send it again`);
      const src = await this.io.source(r), parts = [];
      try { for (let i = 0; i < r.chunks; i++) parts.push(await src.read(i)); } finally { await src.close().catch(() => {}); }
      const bytes = concatBytes(...parts);
      if (sha256Hex(bytes) !== r.sha256) fail('file_changed', `${r.name} is not the file offered any more: send it again`);
      const x = await this.carrier.sendFile(r.to, { bytes, name: r.name });
      const done = this.st((s) => { const y = s.out[id]; if (y) Object.assign(y, { state: 'done', path_used: 'relay', relay_status: x.status, sent: r.size, at: this.now() }); return y ? { ...y } : null; });
      this.emit('done', { id, side: 'out', name: r.name, via: 'relay' });
      return done;
    } catch (e) {
      this.st((s) => { const y = s.out[id]; if (y && y.state === 'relaying') Object.assign(y, { state: 'failed', reason: e.check === 'file_changed' ? 'file_changed' : 'relay', detail: `over the relay: ${e.message}`, at: this.now() }); });
      this.emit('failed', { id, side: 'out', reason: 'relay', detail: e.message });
      throw e;
    } finally { this.relaying.delete(id); }
  }
  /**
   * A file that came over sigelo-file/0 (an inbox item: from, sha256, path): a transfer of the same file from the same
   * contact is done by it (it went over the relay instead), its partial and attempt dropped. → the ids superseded.
   */
  superseded(item) {
    if (!item || item.type !== 'file' || item.transfer || typeof item.sha256 !== 'string') return [];
    const ids = this.st((s) => {
      const hit = Object.values(s.in).filter((r) => r.from === item.from && r.sha256 === item.sha256 && r.state !== 'done');
      for (const r of hit) { Object.assign(r, { state: 'done', got: r.size, at: this.now(), saved: item.path ?? null, path_used: 'relay' }); delete r.reason; delete r.detail; }
      return hit.map((r) => r.id);
    });
    for (const id of ids) { this.drop(id, 'relay'); dropPartial(this.io, id); this.emit('done', { id, side: 'in', via: 'relay', path: item.path ?? null }); }
    return ids;
  }

  // ---- the receiver: an attempt is an offer
  async #offer(id) {
    const now = this.now();
    const prev = this.attempts.get(id);
    if (prev) { this.attempts.delete(id); this.closeAttempt(prev); }
    const r = this.st((s) => ({ ...s.in[id], directOk: directFor(s, contactOf(this.carrier, s.in[id].from)) === true, pro: this.pro(), prefer: settingsOf(s).prefer }));
    // Every chunk here already (it came whole, then could not be saved): saved again, no network.
    if (r.chunks > 0 && haveOf(this.io, r).done()) return this.#land(r, null);
    const c = contactOf(this.carrier, r.from), tor = await this.torCaps(), rtc = await this.rtc();
    // The paths this attempt may take, in order; Tor here means this side can play either part.
    let order = pathOrder({ pro: r.pro, prefer: r.prefer, via: r.via === 'tor' ? 'tor' : 'auto', direct: r.directOk && rtc !== null, tor: tor.serve || tor.connect });
    // Relay only and no TURN to be had: the direct lane left out at once (no host candidate gathered), the rest as ever.
    let direct = null;
    if (order[0] === 'direct') {
      direct = await this.#peerFor(rtc, c);
      if (!direct.peer) { order = order.filter((x) => x !== 'direct'); this.emit('no_direct', { id, detail: RELAY_ONLY }); }
    }
    if (order.length === 0) {
      if (direct && !direct.peer) this.fail('in', id, 'relay_only', RELAY_ONLY);
      else this.fail('in', id, 'no_path', r.directOk ? noPath(c.name) : `direct is off for ${c.name} and Tor is not on here: ${noPath(c.name)}`);
      await sendMsg(this.carrier, r.from, { typ: 'end', id, reason: 'no_path' }, false).catch(() => {});
      return;
    }
    const attempt = (r.attempt ?? 0) + 1, a = { role: 'in', attempt, order, tor, got: 0, sent: 0 };
    this.attempts.set(id, a);
    let sdp = null;
    if (order[0] === 'direct') {
      a.turn = direct.turn !== null;
      a.peer = direct.peer;
      sdp = await a.peer.offer(channelLabel(id, attempt, this.keyOf(id) !== null));
    } else direct?.peer?.close();
    this.st((s) => Object.assign(s.in[id], { state: 'offering', attempt, offerAt: this.now(), path: order[0] }));
    await sendMsg(this.carrier, r.from, { typ: 'offer', id, attempt, sdp, tor, ...(order[0] === 'tor' && { via: 'tor' }) }, false);
    this.emit('offered', { id, attempt, path: order[0] });
  }
  async #onAnswer(r, x) {
    const a = this.attempts.get(r.id);
    if (!a || a.attempt !== x.attempt || a.answered) return;
    a.answered = true; a.peerTor = x.tor;
    // Active again: the reason of an earlier drop goes (0.1.19: "active: drop" stayed for good).
    this.st((s) => { const y = s.in[r.id]; if (y) { y.state = 'active'; y.last = this.now(); delete y.reason; delete y.detail; } });
    if (a.order[0] === 'direct' && x.sdp !== null && a.peer) {
      try {
        await a.peer.accept(x.sdp);
        a.path = 'direct';
        const ch = await a.peer.open(ICE_MS);
        if (this.attempts.get(r.id) !== a) { ch.close(); return; }
        await this.#opened('in', r.id, a);
        if (this.attempts.get(r.id) !== a) { ch.close(); return; }
        return this.pull(r, a, ch);
      } catch (e) { if (this.attempts.get(r.id) !== a) return; a.peer?.close(); a.peer = null; this.emit('no_direct', { id: r.id, detail: e.message }); }
    }
    return this.#nextPath(r, a, a.order[0] === 'direct' ? 1 : 0);
  }
  // The receiver, after the direct path failed (or was not offered): Tor if both sides can, else the next attempt or no path.
  async #nextPath(r, a, k) {
    const rest = a.order.slice(k);
    const who = torRoles(a.peerTor, a.tor);
    if (rest[0] === 'tor' && who && this.io.tor) {
      a.path = 'tor';
      if (who === 'receiver') return this.io.tor.serve(this, 'in', r, a);
      await sendMsg(this.carrier, r.from, { typ: 'end', id: r.id, reason: 'try_tor', attempt: a.attempt }, false);
      return;
    }
    // Tor first (Pro private) and it cannot: direct as a new attempt.
    if (rest[0] === 'tor' && rest.includes('direct') && a.order[0] === 'tor') {
      this.st((s) => { s.in[r.id].via = 'auto'; s.in[r.id].state = 'accepted'; });
      this.attempts.delete(r.id); this.closeAttempt(a);
      return this.kick();
    }
    this.attempts.delete(r.id); this.closeAttempt(a);
    const c = contactOf(this.carrier, r.from);
    // Paused for the network: no path on this one yet, tried again (the sender told, as ever: its relay lane or a later offer).
    if (this.pausedIn(r.id)) this.interrupt(r.id, 'drop', `no path on this network yet: ${noPath(c.name, a.turn === true)}`);
    else this.fail('in', r.id, 'no_path', noPath(c.name, a.turn === true));
    await sendMsg(this.carrier, r.from, { typ: 'end', id: r.id, reason: 'no_path', attempt: a.attempt }, false).catch(() => {});
  }

  // ---- the sender: an offer is answered
  async #onOffer(r0, x, m) {
    // The record as it is now (a held offer waited).
    const r = this.st((s) => (s.out[r0.id] ? { ...s.out[r0.id] } : null));
    if (!r) return;
    // Gone over the relay lane: said again (an offer of the receiver's that crossed the end relay).
    if (r.state === 'relaying' || r.path_used === 'relay') { await sendMsg(this.carrier, m.from, { typ: 'end', id: r.id, reason: 'relay' }, false).catch(() => {}); return; }
    if (['done', 'cancelled', 'declined', 'expired'].includes(r.state)) { await sendMsg(this.carrier, m.from, { typ: 'end', id: r.id, reason: r.state === 'done' ? 'done' : 'cancelled' }, false).catch(() => {}); return; }
    if (x.attempt <= (r.attempt ?? 0)) return;
    const prev = this.attempts.get(r.id);
    if (prev) { this.attempts.delete(r.id); this.closeAttempt(prev); }
    // Read in place: the file must be the one hashed (size and modification time).
    if (await this.io.changed(r)) {
      this.fail('out', r.id, 'file_changed', `${r.name} changed or went since it was offered: send it again`);
      await sendMsg(this.carrier, m.from, { typ: 'end', id: r.id, reason: 'file_changed' }, false).catch(() => {});
      return;
    }
    const c = contactOf(this.carrier, r.to), tor = await this.torCaps(), rtc = await this.rtc();
    const directOk = this.st((s) => directFor(s, c) === true) && r.via !== 'tor' && x.via !== 'tor' && x.sdp !== null && rtc !== null;
    const a = { role: 'out', attempt: x.attempt, tor, peerTor: x.tor, got: 0, sent: 0 };
    this.attempts.set(r.id, a);
    this.st((s) => Object.assign(s.out[r.id], { state: 'active', attempt: x.attempt }));
    let sdp = null;
    if (directOk) {
      // Relay only and no TURN: no answer SDP (the receiver goes on to Tor, or ends no_path and this side takes the relay lane).
      const d = await this.#peerFor(rtc, c);
      a.turn = d.turn !== null;
      a.peer = d.peer;
      if (d.peer) sdp = await a.peer.answer(x.sdp, channelLabel(r.id, x.attempt, this.keyOf(r.id) !== null));
      else this.emit('no_direct', { id: r.id, detail: RELAY_ONLY });
    }
    await sendMsg(this.carrier, m.from, { typ: 'answer', id: r.id, attempt: x.attempt, sdp, tor }, false);
    if (!a.peer) return;   // the receiver says what comes next: try_tor, an onion, or end
    try {
      a.path = 'direct';
      const ch = await a.peer.open(ICE_MS);
      if (this.attempts.get(r.id) !== a) { ch.close(); return; }
      await this.#opened('out', r.id, a);
      if (this.attempts.get(r.id) !== a) { ch.close(); return; }
      this.serve(r, a, ch);
    } catch { if (this.attempts.get(r.id) === a) { a.peer?.close(); a.peer = null; a.path = null; } }
  }

  // ---- the bytes
  /** The manifest's key of transfer id (sigelo-transfer/1), or null (/0). */
  keyOf(id) { return this.st((s) => s.keys?.[id] ?? null); }
  /** A channel as the attempt speaks it: sealed under the manifest's key (/1), else as it is (/0). */
  wire(r, a, ch) {
    const key = this.keyOf(r.id);
    if (key === null) return ch;
    a.sealed = true;
    return sealedChannel(ch, { key, id: r.id, attempt: a.attempt, onBad: (e) => { a.badSeal = e.message; this.emit('refused', { id: r.id, check: 'transfer_seal', detail: e.message }); } });
  }
  serve(r, a, ch) {
    a.channel = ch; a.moved = Date.now();
    ch = this.wire(r, a, ch);
    this.st((s) => { if (s.out[r.id]) delete s.out[r.id].dropAt; });
    const hashes = this.io.list.read(r.id, 'out');
    let src = null;
    const t0 = Date.now();
    const read = async (i) => { src ??= await this.io.source(r); return src.read(i); };
    this.emit('active', { id: r.id, side: 'out', path: a.path });
    a.proto = new Serve({
      m: { ...r }, hashes, channel: ch, read,
      onProgress: (n) => { a.sent = n; a.moved = Date.now(); a.rate = n / 1e6 / Math.max(0.001, (Date.now() - t0) / 1000); },
      onEnd: (reason, o) => {
        void src?.close().catch(() => {});
        if (this.attempts.get(r.id) !== a) return;
        this.attempts.delete(r.id); this.closeAttempt(a);
        if (reason === 'done' && o.remote) {
          this.st((s) => { if (s.out[r.id]) Object.assign(s.out[r.id], { state: 'done', at: this.now(), sent: r.size, path_used: a.path }); });
          this.emit('done', { id: r.id, side: 'out', name: r.name, via: a.path, rate: a.rate });
        } else if (reason === 'chunk_hash' || reason === 'file_changed') {
          this.fail('out', r.id, reason, `ended: ${reason}`);
        } else {
          // A drop or a stop on the channel: the receiver resumes with a new offer; a cancel comes as an end message.
          this.st((s) => { if (s.out[r.id]?.state === 'active') Object.assign(s.out[r.id], { state: 'offered', dropAt: Date.now() }); });
          this.emit('interrupted', { id: r.id, side: 'out' });
        }
        void this.kick();   // a slot is free: a held offer goes
      },
    });
    a.proto.start();
  }
  pull(r, a, ch) {
    a.channel = ch; a.moved = Date.now();
    ch.on?.('frame', () => { a.heard = this.ms(); });   // any frame: the path lives (network: a chunk may take long)
    ch = this.wire(r, a, ch);
    const io = this.io, id = r.id;
    const have = haveOf(io, r);
    let known = io.list.read(id, 'in');
    if (known && listOf(known) !== r.list) known = null;
    a.got = have.bytes(r.size);
    const t0 = Date.now(), start = a.got;
    let saved = Date.now(), part = null;
    const opened = io.part.open(id).then((p) => { part = p; return p; });
    opened.catch(() => {});   // its failure is the attempt's (onEnd below, a write), never an unhandled rejection (T-3)
    this.emit('active', { id, side: 'in', path: a.path });
    a.proto = new Pull({
      m: { ...r, chunk: CHUNK }, have, hashes: known, channel: ch, flushEach: io.flushEach ?? 8,
      write: async (i, bytes) => { await (await opened).write(bytes, i * CHUNK); },
      flush: async () => {
        await (await opened).flush();
        // The bitmap once Pull has set the bits, after the bytes are on disk: a bit means checked and flushed.
        later(() => {
          if (!a.landed) { try { io.have.write(id, have.bits); } catch {} }
          if (Date.now() - saved > 2000) { saved = Date.now(); this.st((s) => { if (s.in[id]) Object.assign(s.in[id], { got: a.got, last: this.now() }); }); }
        });
      },
      onList: (h) => { try { io.list.write(id, 'in', h); } catch {} },
      onProgress: (n) => { a.got += n; a.moved = Date.now(); a.rate = (a.got - start) / 1e6 / Math.max(0.001, (Date.now() - t0) / 1000); },
      onEnd: (reason, o) => { void opened.then(() => this.#pulled(r, a, part, have, reason, o), (e) => this.#pulled(r, a, null, have, 'cancelled', { gone: true, error: e })).catch((e) => this.#landFailed(r, a, e)); },
    });
    a.proto.start();
  }
  async #pulled(r, a, part, have, reason, o) {
    const id = r.id, io = this.io, carrier = this.carrier;
    try { io.have.write(id, have.bits); } catch {}
    if (reason !== 'complete') {
      try { await part?.close(); } catch {}
      if (this.attempts.get(id) !== a) return;
      this.attempts.delete(id); this.closeAttempt(a);
      if (o.gone || (reason === 'cancelled' && !o.remote)) return this.interrupt(id, 'drop', a.badSeal ? 'a frame did not open under the transfer\'s key (altered on the way): resumed with a new offer' : 'the channel went: resumed with a new offer');
      if (reason === 'cancelled') { this.st((s) => { if (s.in[id]) Object.assign(s.in[id], { state: 'cancelled', at: this.now() }); }); dropPartial(io, id); return; }
      this.fail('in', id, reason, `ended: ${reason}`);
      if (reason === 'chunk_hash' || reason === 'file_changed') dropPartial(io, id);
      if (!o.remote) await sendMsg(carrier, r.from, { typ: 'end', id, reason, attempt: a.attempt }, false).catch(() => {});
      return;
    }
    // Every chunk checked and flushed: the whole file read back from disk.
    await part.flush(); await part.close();
    if ((await io.part.sha256(id)) !== r.sha256) {
      a.proto.finish('chunk_hash');
      this.attempts.delete(id); this.closeAttempt(a);
      dropPartial(io, id);
      this.fail('in', id, 'chunk_hash', 'the file read back is not the manifest\'s: dropped');
      return;
    }
    return this.#land(r, a);
  }
  // Whatever failed while the file was finished, read back or placed (a full disk, a permission, the contact forgotten
  // meanwhile): the record failed (land), the partial kept, said; never a rejection nobody handles (the process would end).
  #landFailed(r, a, e) {
    if (a && this.attempts.get(r.id) === a) { this.attempts.delete(r.id); this.closeAttempt(a); }
    this.fail('in', r.id, 'land', `${r.name} could not be finished: ${e?.message ?? e}`);
  }
  // A file read back whole: placed (io.land), one inbox item, the sender told done. Not placed (no room, no
  // permission): said in the record (failed, land), the partial kept; resume tries again without the network.
  async #land(r, a) {
    const id = r.id, io = this.io, carrier = this.carrier;
    let c, path;
    try {
      if (!a && (await io.part.sha256(id)) !== r.sha256) {
        dropPartial(io, id);
        this.fail('in', id, 'chunk_hash', 'the file read back is not the manifest\'s: dropped');
        return;
      }
      c = contactOf(carrier, r.from);
      path = await io.land(r, c);
    } catch (e) {
      if (a) { this.attempts.delete(id); this.closeAttempt(a); }
      this.fail('in', id, 'land', `${r.name} came whole but could not be saved: ${e.message}`);
      return;
    }
    if (a) a.landed = true;
    io.have.write(id, null); io.list.drop(id, 'in');
    a?.proto.finish('done');
    this.st((s) => { if (s.in[id]) Object.assign(s.in[id], { state: 'done', got: r.size, at: this.now(), saved: path, path_used: a?.path ?? s.in[id].path_used ?? null }); delete s.in[id]?.reason; delete s.in[id]?.detail; });
    if (a) { this.attempts.delete(id); setTimeout(() => this.closeAttempt(a), 2000).unref?.(); }
    carrier.deliver({ type: 'file', from: c.did, contact: c.name, current_did: c.current_did, label: FILE_LABEL, name: r.name, size: r.size, sha256: r.sha256, path, transfer: id, via: a?.path ?? null, ...(typeof r.topic === 'string' && { topic: r.topic }), ...(typeof r.caption === 'string' && { caption: r.caption }), ...(typeof r.album === 'string' && { album: r.album }) });
    await sendMsg(carrier, r.from, { typ: 'end', id, reason: 'done', ...(a && { attempt: a.attempt }) }, false).catch(() => {});
    this.emit('done', { id, side: 'in', name: r.name, path, via: a?.path ?? null, rate: a?.rate ?? null });
  }
  /** The receiver's attempt went: paused (drop: offered again after the backoff, or now), its partial kept. */
  interrupt(id, reason, detail, now = false) {
    this.st((s) => {
      const r = s.in[id];
      if (!r || !STATES_LIVE_IN.includes(r.state)) return;
      const wait = now ? 0 : Math.min(this.retryMs * 2 ** Math.max(0, (r.auto ?? 0) - 1), RETRY_MAX_MS);
      Object.assign(r, { state: 'interrupted', reason, detail, retryAt: this.ms() + wait, last: this.now(), ...(reason === 'drop' && { paused: r.paused ?? this.ms() }) });
    });
    this.emit('interrupted', { id, side: 'in', reason, detail });
  }
}

/** Without an engine (a CLI inbox, transfer list): the manifests and ends the carrier kept, filed. → the files now asked. */
export async function intake({ carrier, io, compared }) {
  const e = new Engine({ carrier, io, compared, timer: false });
  const asked = [];
  e.onEvent = (x) => { if (x.what === 'asked') asked.push(x); };
  await e.round((m) => ['manifest', 'end'].includes(m?.content?.typ) && m.content.reason !== 'try_tor');
  await e.close();
  return asked;
}
