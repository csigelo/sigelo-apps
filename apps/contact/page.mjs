// SPDX-License-Identifier: AGPL-3.0-only
// The page's routes over one carrier (apps/agent/UI-API.md), shared by `sigelo-agent ui`
// (apps/agent/sigelo-agent-ui.ts: HTTP on 127.0.0.1) and the self-contained app (apps/web/router.mjs:
// in the page). One route table, one JSON: what is the same everywhere is here; what one host has
// and the other has not (the agents' directory, devices, the seat, the HTTP and LAN listeners)
// comes in as hooks or as routes the host adds.
//
//   const p = makePage({ makeCarrier, link, codeKind, unlogged, store, hooks, relayFixed })
//   p.carrier                        the carrier makeCarrier(onEvent, { relay? }) built (keep: true); relay: the setting, when one is kept
//   p.routes                         { 'METHOD /api/…': (body, query: URLSearchParams) → value | Promise }, the host adds its own
//   await p.dispatch(method, url, b) → [status, JSON value]: the route's answer, or { error: { check, message, long? } }
//   await p.start(), await p.halt()  timers, the carrier's session, the first drain; halt: timers off, links done (then carrier.stop())
//   p.serial(fn), p.refuse(status, check, message), p.contactOf(did), p.cleanName(v, what), p.record(r), p.seen(did),
//   p.data, p.saveData(), p.live, p.recs, p.onChange(fn)       for the host's own routes and its banners
//   p.line                           the calls' Line (call.mjs): the host's Hang up from outside the page (a notification)
//
// store: the page's two files, the host's way: readHistory() → text | null, append(line) (a JSON
// line and "\n"), clearHistory(), readData() → text | null, writeData(text). The history is every
// message and pairing event the carrier's inbox() hands over; data is the page's own (tags, words
// checked, read marks, the host's controls). hooks: me() → { did, original, chain }, meInfo() →
// { identity_file, recovery, key, erase, restored? } (restored: the app's restore from seed, { on, keeper, seat, created? }), agents() → the agents' directory as the state shows it
// ([] where there is none), seat() → the seat or null, deviceRound() → { gave? } after each drain
// (or none), note(line), defer(fn) (setImmediate on Node), every(fn, ms) → a timer, hidden({ did, name })
// → true for what the page never shows nor names (the computer's relay controls: their contacts, their
// pairing, their codes waiting; apps/agent/UI-API.md "Remote"), controls: { pending() → [{name, scope, words}],
// confirm(name, match) → whether one was pending } (relay controls whose four words wait: the
// Controls card; routes in no remote scope, so never asked over the relay or the LAN).
//
// Multi-device M2 (design/multi-device §3). hooks.standby(carrier) → standby.mjs's makeStandby over that carrier (a device
// identity's): the page is a standby's. Its contacts are the seat's records, its chats the seat's mirror (history records
// with `mid`), POST /api/send goes through the seat (status `waiting` until the seat answers `sent`; state's `standby`:
// { seat, waiting } for "Waiting for <seat>"), a rename, a tier, a tag and a read mark are record edits (the seat sends
// the seen receipt), POST /api/files/fetch asks the seat for a mirrored file's bytes; every other write is refused 409
// standby. At the seat: p.applyBack(writeBack) writes a standby's edits into the contact store and the page's data
// (data.read_at: the newest shown message's iat per contact, the read record's value), p.fileLines(lines) files the
// device rounds' history lines (messages sent for a standby, a handover's Items), each once.
//
// Groups (apps/agent/GROUPS.md): groups: group.mjs (the module) and groupsFile
// (groupsPath of the identity). Each drain hands the carrier's group messages to group.mjs handle(), here
// in code: without it the page never takes a roster, carries a copy on or files a message. The page's
// own marks in data: gread (gid → the newest item shown: {mid, at}), gfwd (gid → the mids of my forwards there, the newest
// 200: a group's body has no room for the mark, so only this page says "Forwarded"), gkept (gid → mid → {doc, name, size,
// sha256, kind}: the copy the app keeps of a photo, voice message or file I sent there, as a contact chat's message names its
// doc; it goes with the group), gnotices (a stranger added, the creator gone, a refusal: until dismissed). /api/groups/* (UI-API.md "Groups").
// Home groups (design/groups-build.md step 5): groups2: group2.mjs and groups2File (groups2Path of the identity). The
// carrier stays at their home relays (setHomes: push registered there too) and says `home` when it connects there or a
// row comes; the page then syncs them (group2.mjs sync, one at a time; a join waiting: every 5 s). Step 6: GET /api/groups
// lists them beside the groups (v: 2), the chat reads the groups file's history, and the shared routes (create without
// members, join by a code, any route naming a home group's gid) go to group2.mjs (UI-API.md "Home groups").
//
// Agents (ENROL.md, the app's main list): hooks.keeper, where the host has the operator's keeper root:
// { read() → the keeper file as JSON (workers, …) | null, root(k) → { K, recovery } (K zeroed after use),
// update(fn) → fn(keeper) applied and kept }. enrolFile: the pending enrolments (enrol.mjs enrolPath). The
// page issues a one-time code for worker i on its own session (enrol.mjs issue, the operator side of
// `sigelo-agent enrol --name`, which refuses busy beside a page), takes the requests that come through
// it (kept apart from the devices'), answers them with the worker's identity and files the worker
// when it pairs (complete). Worker indices are allocated at the seat only (DEVICES.md): a page whose
// seat is on another device refuses seat_elsewhere. No four words to tap: a worker that pairs as the DID
// derived from K (enrol.mjs `verified`) is words-checked here at once; the words stay to see, and the
// optional switch (`confirm_words`) holds the key until "They match" (POST /api/agents/enrol-words).
//
// Keeper (UI-API.md "Keeper"): hooks.computer, where this profile is paired to a computer that runs the keeper:
// { name() → its name, call(method, path, body?) → { status, body } }. /api/keeper* go there; a limit is a
// policy-change signed here with this identity (the computer relays it, POST /api/keeper/policy). None: elsewhere.
//
// Transfers (apps/agent/TRANSFER.md): hooks.transfers, where the host moves big
// files ({ lib, identity, make(carrier, onEvent, { compared }) → its Engine; lib: transfer-node.mjs on a
// computer (a file by its path), transfer-web.mjs's in the phone app (a file picked: doc), which also gives
// pick(), photo({ keepLocation }), open(saved) and url(doc) }): the page owns the session, so its engine
// answers offers and moves the bytes; the /api/transfers* routes; none without the hook (404 route).
// compared(did): the contact's four words were compared here (the accept rule). A photo (PHOTO_LABEL,
// photo.mjs): its preview goes as one message (a group's: the msg's photo) beside the manifest; the chat
// shows it at once, then the full file by the transfer whose manifest has its sha256. A voice message (VOICE_LABEL,
// voice.mjs) goes the same way, its fields as the message and the recording as the file, where the host records
// (hooks.transfers.rec: write(rec, offset, bytes), keep(rec, name) → { doc } | { path }, read(saved) → bytes).
// hooks.transfers.discard(doc), on a phone: a doc let go (a file kept for it deleted, a picked one's grant released), at
// the compose screen's Cancel or × and when a sent file's transfer, its chat or its contact goes, never while a transfer
// sends from it. hooks.dropFiles (the app): a chat deleted or cleared, or its contact forgotten, takes its transfers and the
// files received into this identity's own files (filesDir) with it; a computer keeps both.
//
// Calls (UI-API.md "Calls", call.mjs): one Line over this carrier, always; the media is the page's (ui.js's
// Phone), which reaches it by /api/calls*. hooks.calls, where the host has a shell: { alert({on, id, did, name}) the ring
// (the phone app: ringtone, vibration, a heads-up; the seam the push build wires to a full-screen ring; it may answer
// { busy }: another app's call, the Line answers busy), audio({on, id, name}) the call's audio mode (CallService),
// ringback({on, id}) the caller's ringback on the call's route (→ { sound: false }: none can sound there),
// speaker(on), route(to?) the audio output (→ { current, available, held }), missed({did, name}) a missed call's
// notification at once (tag chat:<did>, as the page's poll raises it, which then replaces it: a page started by a push
// wake tells nothing at its first look), mic(), micSettings() }. "Can call me" (decision 2026-11-17):
// data.calls[did] true, else off (2026-11-27, the Owner: calls are switched on per contact, by hand; no default for all,
// and an old data.settings.calls is ignored).
// Multi-device calls (design/multi-device §3, call.mjs "own devices"): at the seat the Line is given its standbys
// (carrier.mirrorTo()) and takes their `call` device messages at each drain after a `device` event: a ring goes on to each
// standby whose page is live, the first answer wins. A standby's Line sends through the seat (deviceCall) and hears from it
// (the seat's `call` messages, kept apart from its device round); its page's poll says the page is live (pageBeacon: at the
// first poll, again every PAGE_LEASE_MS, false PAGE_MS after the last). Its TURN is its own session's. No standby: none of it.
// "Ring this device for calls" (Settings → Notifications): data.settings.ring_calls, this device's only (never a record),
// default on. Off: the Line's rings() is false (nothing sounds or shows here; the seat still passes the ring to its
// standbys) and a standby sends no page beacon (false at once if one was on), so the seat rings it no more.
// A call's chat line is a history record { kind: in | out, label CALL_LABEL, text "Call · 3:12" | "Missed call" | …,
// call: { id, state, secs } }; only a missed one counts as unread (a call taken or made here was seen).
// "Always relay my media" (UI-API.md "Settings"): data.settings.relay_media, per profile (default
// off); SIGELO_ICE_POLICY=relay in the host's environment says the same. On: GET /api/calls/turn answers policy
// "relay" and the transfer engine is given it (relayMedia): every WebRTC lane only through the relay's TURN.
//
// Proof of work: what the human starts here (the page's start, a code, an
// answer, "Try now") passes the carrier's `started: 'user'`; past the day's three the route answers
// 409 pow_confirm, and the same call with `pow_confirmed: true` goes on. The carrier's automatic
// retries stay capped: state's me.pow_capped {relay, next} says when the next one is.
//
// Seen receipts (UI-API.md "Seen receipts", carrier.mjs's header): a message of mine is `seen` once the contact's
// newest receipt (contacts' seen_upto) is at or after the time I sent it. A contact's messages shown (GET /api/messages)
// send one receipt, the newest iat shown, unless data.settings.seen is false: to a contact that sent one (it reads
// them), or a first one to a contact not known to (an earlier version takes it as a message once, then hears no more;
// never to my own agents, which read none);
// the first receipt from a contact is answered once (a 0 when receipts are off), so both sides know. data.seen: each
// contact's {sent, told}. Chat defaults (data.settings): new_tier and new_presence, given to a contact at its pairing.
// Alerts (Settings → Notifications, "Alert me about", 2026-11-27): data.settings.alerts all | people | none, read by the
// page's notifications and its banner alike; an older data.settings.notify maps (false → none, else all). A chat's
// Notifications: data.notify (a contact DID or gid → false: Quiet, no alert, its count kept grey; "off": Off, no alert
// and no count, its messages still received; none: On). A person is normal or quiet: quiet is an agent's tier (trust); a
// person on quiet before is Quiet and filed friend, once (settlePeople, data.settings.people).
//
// The Wallet settings (UI-API.md "Wallet"): per profile, in data.settings: wallet (the
// switch, default off), prices (a local price, opt-in, default off) and currency (one of CURRENCIES). Read in state's
// me.wallet by every form of the page. This page holds no wallet: GET /api/wallet answers where: "none", its other
// wallet routes 409 wallet_none ("This phone has no wallet yet"); `sigelo-agent ui` answers them with the computer's.
// The Market switch (Settings → Market): data.settings.market, default off, read in state's me.market; unlike the
// wallet's a synced setting (sync.mjs SETTINGS): on or off on one device of the list, on or off on all of them.
//
// Pictures (UI-API.md "Pictures"): store.readPicture(name) → bytes | null and
// store.writePicture(name, bytes | null), the host's (beside the page's data, 0600, on a computer; the profile's storage
// on the phone). data.pics: key → {type, rev, at} for 'me' (this identity's own), 'l:<did or gid>' (a local one for a
// contact or a group: wins) and 't:<did>' (the one a contact sent). Mine travels as one more body inside the
// end-to-end envelope (label PICTURE_LABEL: {type, data} or {remove: true}), never to the relay in the clear, and only to
// a contact known to read it: its seen receipt came (seen_peer) or its own picture did (data.pic_peer). An earlier
// version never gets one; data.pic_sent: what each contact has. A received one is checked (JPEG or WebP, at most
// PICTURE_MAX bytes), kept as t:<did>, never in the history.
//
// Signed statements (UI-API.md "Signed statements"): a text signed with this identity's key, portable: the text, a line
// naming the signer's four words, and `sigelo-statement/0 <base64url of JCS {body, sig, bundle}>`; body {v, typ:
// "statement", did (the signing key's DID), iat, text}, sig over "sigelo\n" ‖ JCS(body) (SPEC §3), bundle the chain only
// (genesis and rotations: no attestation, binding or issuer travels with it). Checked offline against that bundle
// (SPEC §9): the chain, the DID in it, the signature. In a chat: a message labelled STATEMENT_LABEL whose text is the
// portable form (an earlier version shows the text as it is). No protocol object: a chat-layer body.
//
// A hosted agent's approval and question (apps/agent sigelo-agent-host.ts "Approvals"): APPROVAL_LABEL {code, tool,
// summary, exp, text}, QUESTION_LABEL {question, options?, text}; checked (promptOf), kept as `approval` / `question`
// beside a one-line text; the page's buttons answer with a reply's text (`yes CODE`, an option). Malformed: shown as data.
//
// A hosted agent's settings (UI-API.md "Agent settings"; sigelo-agent-host.ts): HOST_CAPS_LABEL {fields: [{key, value,
// options: [{value, label}], off?, next?, run?}], note?, idle?, version?}, sent only to a page whose receipts said host: true (carrier.mjs
// host_peer); checked (capsOf: keys model, effort, permissionMode, progress; another key (an ACP agent's own option) only with its
// `label`, else dropped; `now`: a change applies at once; `agent` {state starting|ready|failed, why?, name?, version?,
// since}: whether an ACP agent runs (agentOf; malformed: dropped, the rest kept); commands [{name, args?, help}], the chat
// commands it takes, a malformed row dropped), kept as data.host[did], never in the
// history; the contact's `host`. POST /api/host/set sends HOST_SET_LABEL {key, value} (a choice it offered) and marks it
// next until the agent says again. POST /api/host/ask sends HOST_SET_LABEL {ask: "caps"}: the host sends its caps again (the
// agent page's Ask again). A rename of an own agent that sent its caps (POST /api/rename, /api/agents/rename) also sends
// HOST_SET_LABEL {name}: the host says that name in its own lines and keeps it (hostName). A HOST_SET_LABEL that reaches a
// page: dropped (a page hosts nothing).
// The Session card (2026-11-28): the caps' `session` {folder, home, root, started, resumed, login: {state, account?, here},
// waits?, info?} (sessionOf; info: the session's facts, read-only rows (infoOf); malformed: dropped, the fields kept). POST /api/host/dirs, /api/host/session, /api/host/login send
// HOST_DIRS_LABEL {path, into?, id}, HOST_SESSION_LABEL {do, path?}, HOST_LOGIN_LABEL {do, code?}; the agent's answers on the
// same labels are kept beside its caps (host.dirs, host.session_ev, host.login_ev; checked by dirsOf, sessionEvOf,
// loginEvOf), never in the history; the code a person pastes is sent, never kept. One pasted in the chat instead: the
// agent's code_sent carries redact, the first 16 hex of the code's SHA-256 (spaces out); my newest message to it with that
// code becomes "(login code, used)" (redacted: login_code), and the history file is written again without it (redactCode).
//
// The public invite (UI-API.md "Public code"): a public code (sigelo-public/0, carrier.mjs invitePublic), PUB-…
// with the four words and a link, for 1, 6 or 12 months, Pro only, kept in the contact store; each use a request to
// approve (/api/public/approve, /refuse) unless open; Pause and the cap: /api/public/set; Stop for good (Revoke for
// all): /api/invite/cancel {id}. An earlier version's 7-day long code (data.public) runs out as an ordinary invite.
//
// Codes that renew themselves (UI-API.md "Renewing codes"): POST /api/invite renew, a short person code that the
// carrier replaces with a fresh one once it is used (store.mjs renew, in the contact store). Its id here is "r" + the
// series id, the same after a restart; state's pending invite is the current code, `renew: true`, `used` the codes
// used. Cancel (/api/invite/cancel, an id or a short code) cancels at the relay too (carrier.mjs cancelInvite) and
// ends the series.
//
// The relay setting (UI-API.md "Settings"): the relay new codes name, kept in data.settings.relay.
// Precedence: relayFixed (the host's environment: SIGELO_RELAY, or a relay the host was given) wins,
// then the setting, then relay.sigelo.ai. The carrier is made with the setting; a change applies at
// once to new codes (invite names it) and becomes the carrier's own relay at the next start. Codes
// to accept never read it: a 12-character code names its relay by its tag, an 8-character one is
// relay.sigelo.ai's (the carrier's relayForShort).
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { CALL_LABEL, CALL_SEND, DEFAULT_RELAY, DEVICE_LABEL, DEVICE_SEND, FWD_LABEL, KINDS, POW_COST, POW_EVAL_MS, RE_LABEL, quoteHash, reLabel } from './carrier.mjs';
import { Line, PAGE_LEASE_MS, PAGE_MS, callRoutes, deviceCall, pageBeacon, policyOf, readDeviceCall, stunOf } from './call.mjs';
import { signAs } from './kdf.mjs';
import * as E from './enrol.mjs';
import * as HO from './handover.mjs';
import { checkRelay } from './invite.mjs';
import { didWords, numbersOf } from './short.mjs';
import { linkFor } from './domains.mjs';
import { SIGNED_LINE, STATEMENT_LABEL, STATEMENT_MAX, checkStatement, signStatement } from './statement.mjs';
import { makeMarket } from './market.mjs';
import { makeFacts } from './market-facts.mjs';
import { makeTrust, trustRoutes } from './trust.mjs';
import { makeRental, rentalRoutes, wrapEntries } from './rental.mjs';
import { dealRoutes, marketRoutes } from './market-routes.mjs';
import { DEAL_LABELS, makeDeals, runDeal } from './settle.mjs';
import { MARK_LABEL as PROFILE_MARK, makeProfile } from './profile.mjs';
import { profileRoutes } from './profile-routes.mjs';
import { FILE_LABEL } from './file.mjs';
import { gifRoutes } from './gifs.mjs';
import { PHOTO_LABEL, checkPhoto } from './photo.mjs';
import { VOICE_LABEL, VOICE_SIZE_MAX, checkVoice } from './voice.mjs';
import { itemRecord } from './standby.mjs';
import { FILE_ASK_MAX, FILE_TYPS, checkItem, fileAsk, fileHave, itemOf, readFileAsk, readFileHave } from './mirror.mjs';
import { RESTORE_AGES, RESTORE_AGE_DEFAULT, SETTINGS as SYNCED_SETTINGS, STORAGE_DONE_MAX, doneTag } from './sync.mjs';
import { AGAIN_LABEL, BOTH_LABEL, DEL_MAX, againOf, bothOf, bothStep, clearPick, descOf, emptyMedia, findMsg, keepOf, lastIn, mediaKind, rulesOf, sweepPlan } from './storage.mjs';

// The tiers a new contact may be given at its pairing (Settings → Chats: new people's messages).
const TIER_NEW = new Set(['own', 'friend', 'quiet']);
export const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'RON', 'JPY', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'BRL', 'INR'];

const DAY = 86400, TAG_MAX = 20, NAME_MAX = 64, TEXT_MAX = 100_000;
// An agent's name: a contact name and, placed here, a file name (sigelo.<name>.local.json), as `enrol --name` takes it.
const AGENT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const goodRelay = (h) => { try { checkRelay(h); return true; } catch { return false; } };
const nowS = () => Math.floor(Date.now() / 1000);
// A seat heard of within this many seconds: taking it from there needs a second confirm (multi-device M3, decision G).
export const SEAT_RECENT_S = 3600;
/** The limits a policy-change sets (apps/keeper/policychange.ts SETTABLE). */
const KEEPER_FIELDS = ['per_tx_max', 'per_period_max', 'period_seconds', 'rate_per_minute', 'approval_above', 'max_delegates', 'allow', 'paused'];
const hexOf = (n) => bytesToHex(randomBytes(n));
// A short change mark of a string (FNV-1a, 32 bits): not a check of anything, only "something changed".
const hashOf = (t) => { let x = 0x811c9dc5; for (let i = 0; i < t.length; i++) { x ^= t.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; } return x.toString(36); };
export const refuse = (status, check, message) => { throw Object.assign(new Error(message), { check, status }); };

// ---- pictures and signed statements (the header's)
export const PICTURE_LABEL = 'sigelo-picture/0', PICTURE_MAX = 64 * 1024;
// What a reply quotes (carrier.mjs "Replies"): a message's text; a photo, a voice message or a file by its label and
// sha256, which both sides hold alike (their texts differ: a file received names where it was saved).
const quotedText = (r) => { const md = r.photo ?? r.voice ?? r.file; return md && typeof md.sha256 === 'string' && md.sha256 !== '' ? `${r.photo ? PHOTO_LABEL : r.voice ? VOICE_LABEL : FILE_LABEL} ${md.sha256}` : r.text; };
const mediaOf = (r) => (r.photo ? { kind: 'photo', name: r.photo.name } : r.voice ? { kind: 'voice', name: r.voice.name } : r.file ? { kind: 'file', name: r.file.name } : null);
export { STATEMENT_LABEL, STATEMENT_MAX, signStatement, checkStatement };
const PICTURE_TYPES = new Set(['image/jpeg', 'image/webp']);
/** A received file the page reads whole to save it (GET /api/files/data): at most this. */
export const FILE_DATA_MAX = 64 * 2 ** 20;
// A file received that the phone app keeps (transfer-web.mjs DOC): a record's `saved` names its doc, never a path or a URI.
const DOC_SAVED = 'doc:';

// A chat's browser (UI-API.md "Browse"): its media, files, voice messages, links and a home group's pins, by kind.
export const BROWSE_TABS = ['media', 'files', 'voice', 'links', 'pinned'];
// The newest this many a look (Load older: the next ones); media tiles carry their preview (up to 64 KB each): fewer.
export const BROWSE_PAGE = { media: 60, files: 500, voice: 500, links: 500, pinned: 500 };
const PIC_EXT = /\.(png|jpe?g|gif|webp)$/i, VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|3gp)$/i;
/** The http and https addresses in a text, as the chat makes them tappable (trailing punctuation off), each once. */
export function linksIn(t) {
  const out = [];
  for (const m of String(t ?? '').matchAll(/\bhttps?:\/\/[^\s<>"'`]+/g)) {
    const u = m[0].replace(/[.,;:!?)\]}'"»]+$/, '');
    let host = null;
    try { const x = new URL(u); if (x.protocol === 'https:' || x.protocol === 'http:') host = x.hostname; } catch {}
    if (host && !out.some((l) => l.url === u)) out.push({ url: u, host });
  }
  return out;
}
/** A file's tab by its name (a picture or a video: media). */
export const fileTab = (name) => (PIC_EXT.test(String(name)) || VIDEO_EXT.test(String(name)) ? 'media' : 'files');
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
/** A picture as it comes (POST /api/picture, a contact's body): its bytes, or a refusal (400 picture). */
export function pictureBytes(type, data) {
  if (!PICTURE_TYPES.has(type)) refuse(400, 'picture', 'type: image/jpeg or image/webp');
  if (typeof data !== 'string' || data.length > Math.ceil(PICTURE_MAX / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) refuse(400, 'picture', `data: base64 of at most ${PICTURE_MAX / 1024} KB`);
  const b = unb64(data);
  if (b.length === 0 || b.length > PICTURE_MAX) refuse(400, 'picture', `a picture of at most ${PICTURE_MAX / 1024} KB (256 pixels is plenty)`);
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, webp = b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP';
  if ((type === 'image/jpeg' && !jpeg) || (type === 'image/webp' && !webp)) refuse(400, 'picture', `not a ${type === 'image/jpeg' ? 'JPEG' : 'WebP'} picture`);
  return b;
}
export const APPROVAL_LABEL = 'sigelo-approval/0', QUESTION_LABEL = 'sigelo-question/0';
/** A received approval or question's content: {key, value, text} (value checked, text its one line), or null (not one, or malformed). */
export function promptOf(label, c) {
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return null;
  const str = (v, max) => typeof v === 'string' && v.length <= max, one = (v) => v.replace(/\s+/g, ' ').trim();
  if (label === APPROVAL_LABEL) {
    if (!str(c.code, 4) || !/^[A-Za-z0-9]{4}$/.test(c.code) || !str(c.tool, 200) || !str(c.summary, 1000) || !Number.isSafeInteger(c.exp)) return null;
    const value = { code: c.code.toUpperCase(), tool: one(c.tool), summary: one(c.summary), exp: c.exp };
    return { key: 'approval', value, text: `approval ${value.code}: ${value.tool}: ${value.summary} (yes ${value.code} / no ${value.code})` };
  }
  if (label === QUESTION_LABEL) {
    if (!str(c.question, 4000) || (c.options !== undefined && (!Array.isArray(c.options) || c.options.length > 20 || !c.options.every((o) => str(o, 200) && o.trim() !== '')))) return null;
    const value = { question: c.question, ...(c.options?.length && { options: c.options }) };
    return { key: 'question', value, text: `question: ${c.question}${value.options ? `\n${value.options.map((o, i) => `  ${i + 1}) ${o}`).join('\n')}` : ''}` };
  }
  return null;
}
export const HOST_CAPS_LABEL = 'sigelo-host-caps/0', HOST_SET_LABEL = 'sigelo-host-set/0', PROGRESS_LABEL = 'progress';
export const HOST_DIRS_LABEL = 'sigelo-host-dirs/0', HOST_SESSION_LABEL = 'sigelo-host-session/0', HOST_LOGIN_LABEL = 'sigelo-host-login/0';
// Inline queries (UI-API.md "Inline queries"; sigelo-agent-host.ts inlineDesk): POST /api/inline sends INLINE_LABEL {id, query, chat} to an own
// agent whose caps said inline: true and waits INLINE_MS for {id, rows, error?} on the same label: never in the history, never notified.
export const INLINE_LABEL = 'sigelo-inline/0', INLINE_MS = 30_000, INLINE_ROWS = 8, INLINE_ROW_MAX = 200, INLINE_QUERY_MAX = 500, INLINE_ERRORS = ['down', 'failed', 'timeout', 'replaced'];
const HOST_KEYS = new Set(['model', 'effort', 'permissionMode', 'progress']), HOST_KEY = /^[A-Za-z_][\w.:-]{0,39}$/;
const LOGIN_STATES = new Set(['signed_in', 'signed_out', 'unknown', 'signing_in']);
const isStr = (v, max) => typeof v === 'string' && v.length <= max;
const isObj = (c) => typeof c === 'object' && c !== null && !Array.isArray(c);
/** The caps' session (the Session card) → it, or null (malformed). */
export function sessionOf(s) {
  if (!isObj(s) || !isStr(s.folder, 4096) || !isStr(s.home, 4096) || !isStr(s.root, 4096) || !Number.isSafeInteger(s.started) || s.started < 0 || typeof s.resumed !== 'boolean') return null;
  const l = s.login;
  if (!isObj(l) || !LOGIN_STATES.has(l.state) || typeof l.here !== 'boolean' || (l.account !== undefined && !isStr(l.account, 120)) || (s.waits !== undefined && s.waits !== 'new' && s.waits !== 'folder')) return null;
  const info = s.info === undefined ? null : infoOf(s.info);
  return { folder: s.folder, home: s.home, root: s.root, started: s.started, resumed: s.resumed, login: { state: l.state, ...(l.account !== undefined && { account: l.account }), here: l.here }, ...(s.waits !== undefined && { waits: s.waits }),
    ...(info !== null && { info }) };
}
/** The session's facts (the caps' session.info, host claude): [{key, label, value, items?, off}], read-only rows; a malformed row
 *  dropped, at most 16; not an array: null. */
export function infoOf(l) {
  if (!Array.isArray(l)) return null;
  return l.filter((r) => isObj(r) && isStr(r.key, 40) && HOST_KEY.test(r.key) && r.key !== '__proto__' && isStr(r.label, 80) && isStr(r.value, 200) && isStr(r.off, 120)
    && (r.items === undefined || (Array.isArray(r.items) && r.items.length <= 100 && r.items.every((x) => isStr(x, 80))))).slice(0, 16)
    .map((r) => ({ key: r.key, label: r.label, value: r.value, ...(r.items !== undefined && { items: [...r.items] }), off: r.off }));
}
/** A folder listing (HOST_DIRS_LABEL from the agent) → it, or null. */
export function dirsOf(c) {
  if (!isObj(c) || (c.id !== undefined && !(isStr(c.id, 32) && /^[\w-]+$/.test(c.id))) || !isStr(c.root, 4096)) return null;
  const id = c.id !== undefined ? { id: c.id } : {};
  if (c.error !== undefined) return isStr(c.error, 40) && isStr(c.detail, 200) ? { ...id, root: c.root, error: c.error, detail: c.detail } : null;
  if (!isStr(c.path, 4096) || !isStr(c.parent, 4096) || !Array.isArray(c.dirs) || c.dirs.length > 200 || !c.dirs.every((d) => isStr(d, 255) && d !== '' && !/[\\/]/.test(d))
    || !Number.isSafeInteger(c.hidden) || c.hidden < 0 || !Number.isSafeInteger(c.more) || c.more < 0) return null;
  return { ...id, path: c.path, parent: c.parent, root: c.root, dirs: [...c.dirs], hidden: c.hidden, more: c.more };
}
/** A session event (HOST_SESSION_LABEL from the agent: new, waiting, set, refused) → it, or null. */
export function sessionEvOf(c) {
  if (!isObj(c) || !['new', 'waiting', 'set', 'refused'].includes(c.event) || (c.why !== undefined && !isStr(c.why, 16)) || (c.folder !== undefined && !isStr(c.folder, 4096))
    || (c.started !== undefined && !(Number.isSafeInteger(c.started) && c.started >= 0)) || (c.reason !== undefined && !isStr(c.reason, 40)) || (c.detail !== undefined && !isStr(c.detail, 200))) return null;
  return Object.fromEntries(['event', 'why', 'folder', 'started', 'reason', 'detail'].filter((k) => c[k] !== undefined).map((k) => [k, c[k]]));
}
/** A login event (HOST_LOGIN_LABEL from the agent: link {url}, code_sent {redact?}, bad_code, done {account?}, failed {reason}, cancelled) → it, or null. */
export function loginEvOf(c) {
  if (!isObj(c) || !['link', 'code_sent', 'bad_code', 'done', 'failed', 'cancelled'].includes(c.state) || (c.state === 'link' && !(isStr(c.url, 4096) && /^https:\/\/\S+$/.test(c.url)))
    || (c.account !== undefined && !isStr(c.account, 120)) || (c.reason !== undefined && !isStr(c.reason, 200)) || (c.redact !== undefined && !(typeof c.redact === 'string' && /^[0-9a-f]{16}$/.test(c.redact)))) return null;
  return Object.fromEntries(['state', 'url', 'account', 'reason', 'redact'].filter((k) => c[k] !== undefined && (k !== 'url' || c.state === 'link') && (k !== 'redact' || c.state === 'code_sent')).map((k) => [k, c[k]]));
}
/** A pasted login code's mark (sigelo-agent-host.ts codeMark): the first 16 hex of the SHA-256 of the text, spaces out. */
export const loginCodeMark = (text) => bytesToHex(sha256(utf8ToBytes(String(text).replace(/\s+/g, '')))).slice(0, 16);
/** What a pasted login code's message reads once the agent used it. */
export const LOGIN_CODE_USED = '(login code, used)';
/** The login code the sign-in page shows (sigelo-agent-host.ts LOGIN_CODE), spaces taken out. */
export const HOST_LOGIN_CODE = /^[A-Za-z0-9._~-]{8,1000}#[A-Za-z0-9._~-]{8,1000}$/;
/** The caps' agent (host acp: whether it runs) → it, or null (malformed). */
export function agentOf(a) {
  if (!isObj(a) || !['starting', 'ready', 'failed'].includes(a.state) || !Number.isSafeInteger(a.since) || a.since < 0 || (a.why !== undefined && !isStr(a.why, 200))
    || (a.name !== undefined && !isStr(a.name, 80)) || (a.version !== undefined && !isStr(a.version, 40))) return null;
  return Object.fromEntries(['state', 'why', 'name', 'version', 'since'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
}
/** A hosted agent's settings as it announced them → {fields, note?} (a key not known here dropped), or null (malformed). */
export function capsOf(c) {
  if (typeof c !== 'object' || c === null || Array.isArray(c) || !Array.isArray(c.fields) || c.fields.length > 16) return null;
  const str = (v, max) => typeof v === 'string' && v.length <= max, fields = [];
  for (const f of c.fields) {
    if (typeof f !== 'object' || f === null || !str(f.key, 40) || !str(f.value, 200) || !Array.isArray(f.options) || f.options.length > 100
      || !f.options.every((o) => typeof o === 'object' && o !== null && str(o.value, 200) && str(o.label, 80))
      || (f.off !== undefined && !str(f.off, 120)) || (f.next !== undefined && !str(f.next, 200)) || (f.label !== undefined && !(str(f.label, 80) && f.label.trim() !== ''))
      || (f.run !== undefined && !str(f.run, 200))) return null;
    // A key not known here: kept with its label (an ACP agent's own option), else dropped.
    if (!(HOST_KEYS.has(f.key) || (f.label !== undefined && HOST_KEY.test(f.key) && f.key !== '__proto__')) || fields.some((x) => x.key === f.key)) continue;
    fields.push({ key: f.key, ...(f.label !== undefined && { label: f.label }), value: f.value, options: f.options.map((o) => ({ value: o.value, label: o.label })), ...(f.off !== undefined && { off: f.off }), ...(f.next !== undefined && { next: f.next }), ...(f.run !== undefined && { run: f.run }) });
  }
  if (c.note !== undefined && !str(c.note, 120)) return null;
  const version = str(c.version, 40) && /^[\w.+-]+$/.test(c.version) ? c.version : null;
  if (c.commands !== undefined && (!Array.isArray(c.commands) || c.commands.length > 32)) return null;
  const commands = (c.commands ?? []).filter((x) => typeof x === 'object' && x !== null && typeof x.name === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(x.name) && str(x.help, 120)
    && (x.args === undefined || str(x.args, 40))).map((x) => ({ name: x.name, ...(x.args !== undefined && { args: x.args }), help: x.help }));
  const session = c.session === undefined ? null : sessionOf(c.session), agent = c.agent === undefined ? null : agentOf(c.agent);
  return { fields, ...(c.note !== undefined && { note: c.note }), ...(c.now === true && { now: true }), ...(c.idle === true && { idle: true }), ...(c.inline === true && { inline: true }), ...(version !== null && { version }), ...(agent !== null && { agent }), ...(commands.length > 0 && { commands }), ...(session !== null && { session }) };
}
// ---- search (UI-API.md "Search"): a substring of the texts this device holds, case and accents folded. Each code point is
// folded alone (NFD, marks dropped, lower case) so that a hit in the folded text maps back to the text as written: at[i]
// is where the folded character i came from (at[f.length]: the end).
/** t folded for search → { f, at }. */
export function foldMap(t) {
  let f = '';
  const at = [];
  for (let i = 0; i < t.length;) {
    const cp = t.codePointAt(i), x = String.fromCodePoint(cp).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    for (let k = 0; k < x.length; k++) at.push(i);
    f += x; i += cp > 0xffff ? 2 : 1;
  }
  at.push(t.length);
  return { f, at };
}
export const SNIPPET_MAX = 120;
/**
 * The first hit of want (folded already) in t → { snippet, mark: [from, to] } or null: at most SNIPPET_MAX characters
 * around the hit (… where cut, line breaks as spaces), mark the hit's place in the snippet (cut at its end if long).
 */
export function matchIn(t, want) {
  const { f, at } = foldMap(t), i = f.indexOf(want);
  if (i < 0 || want === '') return null;
  const s = at[i], e = at[i + want.length];
  let from = Math.max(0, Math.min(s - 40, t.length - (SNIPPET_MAX - 1)));
  if (/[\udc00-\udfff]/.test(t[from] ?? '')) from++;
  let to = Math.min(t.length, from + SNIPPET_MAX - (from > 0 ? 1 : 0));
  if (to < t.length) to--;
  if (/[\ud800-\udbff]/.test(t[to - 1] ?? '')) to--;
  const pre = from > 0 ? '…' : '', body = t.slice(from, to).replace(/[\r\n\t]/g, ' ');
  return { snippet: pre + body + (to < t.length ? '…' : ''), mark: [s - from + pre.length, Math.min(e, to) - from + pre.length] };
}

/** The route key for a request: the path itself, or a pattern with :id (:gid) for the routes that name one in the path. */
export function routeKey(method, pathname) {
  const m = /^\/api\/market\/entries\/([a-z0-9]{4,12})$/.exec(pathname);
  if (m) return { key: `${method} /api/market/entries/:id`, id: m[1] };
  // Orders, invoices, agreements, webhooks (dealRoutes): an id, then .xml or a verb.
  const d = /^\/api\/market\/(orders|invoices|agreements|webhooks)\/([A-Za-z0-9-]{4,64})(\.xml|\/[a-z]{2,12})?$/.exec(pathname);
  const dk = d ? { key: `${method} /api/market/${d[1]}/:id${d[3] ?? ''}`, id: d[2] } : null;
  if (dk) return dk;
  const g = /^\/api\/groups\/([0-9a-f]{32})\/request$/.exec(pathname);
  return g ? { key: `${method} /api/groups/:gid/request`, id: g[1] } : { key: `${method} ${pathname}` };
}

export function makePage({ makeCarrier, link: L, linksFile, groups: G = null, groupsFile = null, groups2: G2 = null, groups2File = null, enrolFile = null, codeKind, unlogged, store, hooks = {}, relayFixed = null }) {
  const defer = hooks.defer ?? ((f) => setTimeout(f, 0));
  const every = hooks.every ?? ((f, ms) => { const t = setInterval(f, ms); t.unref?.(); return t; });
  const watchers = new Set();
  const changed = () => { for (const f of watchers) { try { f(); } catch {} } };
  // What the page never shows: the host's (relay controls), and an enrolment's temporary pairing (its code's
  // invite, the temporary DID): the worker shows in Agents, then as itself once it has paired.
  const hidden = (x) => { try { return enrolHidden(x) || hooks.hidden?.(x) === true; } catch { return false; } };

  // ---- history: every message and pairing event, one JSON line each; status lines fold into their message
  const recs = [], outById = new Map();
  // The browser's index (GET /api/browse): per contact, its records by tab, oldest first ({r, url?, host?}). Built at the
  // first look at that chat by one pass over the history, then each new record of it added here; cleared with the history.
  const bidx = new Map();
  const browseAdd = (r) => {
    const x = bidx.get(r.did);
    if (!x || (r.kind !== 'in' && r.kind !== 'out') || r.call) return;
    if (r.photo) x.media.push({ r });
    else if (r.voice) x.voice.push({ r });
    else if (r.file) x[fileTab(r.file.name)].push({ r });
    else {
      // A signed statement by its text, never its signature line.
      const t = typeof r.text === 'string' ? (r.label === STATEMENT_LABEL ? r.text.replace(/(?:^|\n)sigelo-statement\/0\s[\s\S]*$/, '') : r.text) : '';
      for (const l of linksIn(t)) x.links.push({ r, ...l });
    }
  };
  let seq = 0;
  const fold = (r) => {
    seq = Math.max(seq, r.n);
    // A standby's file fetched from the seat (multi-device M2): where it was saved, beside its message.
    if (r.kind === 'saved') { const m = recs.find((x) => x.n === r.ref); if (m) { m.saved = r.saved; delete m.freed; } return; }
    if (r.kind !== 'status') { recs.push(r); if (r.kind === 'out' && r.id) outById.set(r.id, r); if (bidx.size) browseAdd(r); return; }
    const m = r.id ? outById.get(r.id) : undefined;
    if (m) Object.assign(m, { status: r.status, code: r.code, detail: r.detail, n: r.n, ...(r.mid !== undefined && { mid: r.mid }) });
  };
  const had = store.readHistory();
  if (had !== null) for (const l of had.split('\n')) { try { if (l) fold(JSON.parse(l)); } catch {} }
  const record = (r) => {
    const full = { n: seq + 1, at: nowS(), ...r };
    store.append(JSON.stringify(full) + '\n');
    fold(full);
    changed();
    return full;
  };
  /** My newest text to did (of the last 50) that is the login code marked so: its text replaced (a new n, so the chat draws it
   *  again), the history written again without the code; → whether one was found. */
  const redactCode = (did, mark) => {
    const r = recs.filter((x) => x.kind === 'out' && x.did === did && typeof x.text === 'string' && x.redacted === undefined).slice(-50).reverse().find((x) => loginCodeMark(x.text) === mark);
    if (!r) return false;
    r.text = LOGIN_CODE_USED; r.redacted = 'login_code'; r.n = seq + 1; seq = r.n;
    store.clearHistory();
    for (const x of recs) store.append(JSON.stringify(x) + '\n');
    bidx.delete(did);
    changed();
    return true;
  };
  let data;
  try { data = JSON.parse(store.readData() ?? 'null') ?? {}; } catch { data = {}; }
  for (const k of ['tags', 'checked', 'read', 'read_at', 'controls', 'settings', 'gread', 'gfwd', 'gkept', 'seen', 'notify', 'kind', 'pics', 'pic_sent', 'pic_peer', 'host', 'orphans', 'both']) data[k] ??= {};
  data.gnotices ??= [];
  delete data.waiting;   // kept by an earlier page; the carrier says it now (contacts: prekeys, waiting)
  const saveData = () => store.writeData(JSON.stringify(data));
  // Read marks a standby moved while no page ran here (multi-device M2: the seat wrote read_at only): the counter catches up.
  for (const [d, upto] of Object.entries(data.read_at)) {
    let n = data.read[d] ?? 0;
    for (const r of recs) if (r.kind === 'in' && r.did === d && Number.isSafeInteger(r.iat) && r.iat <= upto) n = Math.max(n, r.n);
    if (n !== (data.read[d] ?? 0)) data.read[d] = n;
  }

  // ---- live status, not kept
  const live = { online: new Set(), pow: null, powDone: null, error: null, seatGone: null, powCapped: null, powConfirm: null, taking: false };
  // The last login's failure and the day's cap, kept (data.offline) so that the "Not connected" card says why after a restart
  // too; gone once connected. A cap whose next try has passed is not brought back.
  if (typeof data.offline?.error === 'string') live.error = data.offline.error;
  if (Number.isSafeInteger(data.offline?.pow_capped?.next) && data.offline.pow_capped.next > nowS()) live.powCapped = { relay: String(data.offline.pow_capped.relay), next: data.offline.pow_capped.next };
  const keepOffline = () => {
    const was = JSON.stringify(data.offline ?? null), now = live.error === null && live.powCapped === null ? null : { error: live.error, pow_capped: live.powCapped };
    if (JSON.stringify(now) === was) return;
    if (now === null) delete data.offline; else data.offline = now;
    try { saveData(); } catch {}
  };
  // A call the human made: past the day's searches it asks (pow_confirm) unless they said go on.
  const startedBy = (b) => (b?.['pow_confirmed'] === true ? 'confirmed' : 'user');
  // Writes, one at a time. Once the seat went to another device, every write is refused.
  let chain = Promise.resolve();
  const gone = (fn) => () => (live.seatGone !== null ? refuse(409, 'seat_elsewhere', `the seat went to ${live.seatGone}: this page no longer logs in as you`) : fn());
  const serial = (f0) => { const fn = gone(f0); const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
  const invites = new Map();
  // Inline queries waiting for their answer: id → {did, done(content | null)} (the route's, POST /api/inline).
  const inlineWait = new Map();
  // An earlier version's public invite (the header's): an ordinary long invite now, until it runs out.
  if (data.public?.id) { invites.set(data.public.id, { ...data.public }); delete data.public; }
  let devices = null;
  // Enrolments this page issued (agents, below): id (the code's nonce) → { id, worker, name, short, code, exp, relay, tier,
  // state: code | words | sending | enrolled | expired | failed, words, temp, did, original, check?, detail? }.
  const enrolling = new Map();
  let agentHeld = [];
  // What the carrier's inbox() hands over, as every client takes it: messages and the events it
  // keeps (pairings, failures, rotations), into the history. Taken at once after any event, and
  // every minute for what no event announced.
  let draining = null, again = false, drainedOnline = 0;   // drainedOnline: when a drain last ended while connected (ms)
  function take(b) {
    // A linked contact's messages carry the link (id, purpose): data, shown beside them.
    for (const m of (L.labelled ? L.labelled(carrier, b.messages) : b.messages)) {
      // Enrolment and device messages carry keys or codes: never in the history (the device rounds take them).
      if (typeof m['label'] === 'string' && unlogged.test(m['label'])) { if (!holdAgent(m)) devices?.hold(m); continue; }
      // The seat: a file another device of mine sent for a Get again (never a chat line; a late second copy dropped).
      if (m['type'] === 'file' && deviceFile(m)) continue;
      if (hidden({ did: m['from'], name: m['name'] })) continue;
      // An order, an invoice, an agreement, a fact (settle.mjs): its step runs in turn; its chat line is the engine's (onLine).
      if (DL && DEAL_LABELS.has(m['label'])) { const x = m; void serial(() => DL.take(x)).catch(() => {}); continue; }
      // A contact's own picture (the header's "Pictures"): kept apart, never in the history.
      if (m['label'] === PICTURE_LABEL) { takePicture(m); continue; }
      // A contact's profile mark (profile.mjs): their new story's ring in the chat list, never a chat line.
      if (m['label'] === PROFILE_MARK) { PF?.takeMark(m); continue; }
      // A hosted agent's settings (the header's): kept apart, never in the history; a setting sent here, dropped.
      if (m['label'] === HOST_CAPS_LABEL) {
        const h = capsOf(m['content']), was = data.host[String(m['from'])];
        // The Session card's answers stay beside the caps that replace these.
        if (h) { data.host[String(m['from'])] = { ...h, at: nowS(), ...Object.fromEntries(['dirs', 'dirs_ask', 'session_ev', 'login_ev'].filter((k) => was?.[k] !== undefined).map((k) => [k, was[k]])) }; saveData(); changed(); }
        continue;
      }
      if (m['label'] === HOST_SET_LABEL) continue;
      // An inline query's answer: to the route that waits for it (from the agent it asked), never in the history; else dropped.
      if (m['label'] === INLINE_LABEL) { const c = m['content'], w = isObj(c) ? inlineWait.get(String(c.id)) : undefined; if (w && w.did === m['from']) w.done(c); continue; }
      // The Session card's answers (the header's): beside the agent's caps (none: dropped), never in the history.
      if (m['label'] === HOST_DIRS_LABEL || m['label'] === HOST_SESSION_LABEL || m['label'] === HOST_LOGIN_LABEL) {
        const h = data.host[String(m['from'])], l = m['label'];
        const v = l === HOST_DIRS_LABEL ? dirsOf(m['content']) : l === HOST_SESSION_LABEL ? sessionEvOf(m['content']) : loginEvOf(m['content']);
        // The code pasted in the chat, used: my message of it no longer holds it (the header's "The Session card").
        if (l === HOST_LOGIN_LABEL && v?.redact !== undefined) redactCode(String(m['from']), v.redact);
        if (!h || !v) continue;
        if (l === HOST_DIRS_LABEL) h.dirs = { ...v, at: nowS() };
        else if (l === HOST_SESSION_LABEL) {
          h.session_ev = { ...v, at: nowS() };
          if (h.session && (v.event === 'new' || v.event === 'set')) { if (v.folder !== undefined) h.session.folder = v.folder; if (v.started !== undefined) h.session.started = v.started; h.session.resumed = false; delete h.session.waits; }
          if (h.session && v.event === 'refused') delete h.session.waits;
        } else {
          h.login_ev = { ...v, at: nowS() };
          if (h.session && v.state === 'done') h.session.login = { state: 'signed_in', ...(v.account !== undefined && { account: v.account }), here: true };
        }
        saveData(); changed();
        continue;
      }
      // Delete for both and Get again (storage.mjs, design/storage.md): checked, applied only as the consent allows.
      if (m['label'] === BOTH_LABEL) { takeBoth(m); continue; }
      if (m['label'] === AGAIN_LABEL) { takeAgain(m); continue; }
      // A photo's preview (photo.mjs): into the chat at once, the full file by its transfer.
      if (m['label'] === PHOTO_LABEL) {
        let ph = null;
        try { ph = checkPhoto(m['content']); } catch (e) { record({ kind: 'event', type: 'dropped', did: m['from'], name: m['name'], code: 'photo', detail: e.message }); continue; }
        record({ kind: 'in', did: m['from'], name: m['name'], text: 'Photo', label: PHOTO_LABEL, photo: ph, ...(Number.isSafeInteger(m['iat']) && { iat: m['iat'] }) });
        continue;
      }
      // A voice message (voice.mjs): its bubble at once, the recording by its transfer.
      if (m['label'] === VOICE_LABEL) {
        let vo = null;
        try { vo = checkVoice(m['content']); } catch (e) { record({ kind: 'event', type: 'dropped', did: m['from'], name: m['name'], code: 'voice', detail: e.message }); continue; }
        record({ kind: 'in', did: m['from'], name: m['name'], text: 'Voice message', label: VOICE_LABEL, voice: vo, ...(Number.isSafeInteger(m['iat']) && { iat: m['iat'] }) });
        continue;
      }
      const link = m['link'] ? { link: m['link'] } : {};
      // iat: the sender's time of it, what a seen receipt names (Seen receipts, above).
      const iat = Number.isSafeInteger(m['iat']) ? { iat: m['iat'] } : {};
      // A file I asked for again (Get again): back into its own message, no new one.
      if (m['type'] === 'file' && restoreFile(m)) continue;
      if (m['type'] === 'file') {
        // (0.1.19) The lane it came by, for the bubble: a transfer's (direct, tor), else the relay (sigelo-file/0), which also
        // ends a transfer of the same file from them that is still open here (Engine.superseded: no ghost left active).
        const lane = m['transfer'] ? (m['via'] ?? null) : 'relay';
        if (!m['transfer']) { try { transfers?.engine.superseded?.(m); } catch {} }
        // A file a deal waits for (a release): checked against its agreement (settle.mjs); the bubble shows all the same.
        if (DL) { const x = m; void serial(() => DL.take(x)).catch(() => {}); }
        record({ kind: 'in', did: m['from'], name: m['contact'], label: m['label'], text: `file ${String(m['name'])} (${String(m['size'])} bytes), saved at ${String(m['path'])}`,
          file: { name: String(m['name']), size: Number(m['size']), sha256: String(m['sha256'] ?? ''), via: lane, transfer: m['transfer'] ?? null },
          ...(typeof m['path'] === 'string' && { saved: m['path'] }), ...iat, ...link });   // saved: where GET /api/files/data reads it, never parsed from the text
      }
      else {
        // A hosted agent's approval or question (promptOf): its fields beside a one-line text, which a reply quotes.
        const pr = promptOf(m['label'], m['content']);
        record({ kind: 'in', did: m['from'], name: m['name'], text: pr ? pr.text : m['content'], label: m['label'], ...(pr && { [pr.key]: pr.value }), ...iat, ...link });
      }
    }
    const named = new Set();
    for (const e of b.events) {
      const d = e['did'] ?? e['from'] ?? e['peer'];
      if (hidden({ did: d, name: e['name'] })) continue;
      switch (e.type) {
        case 'paired': {
          // A renewing code stays current (its next code shows in its place): never "paired" itself.
          const inv = e['renew'] ? invites.get(`r${String(e['renew'])}`) : [...invites.values()].find((x) => x.name === e['name'] && !x.paired && !x.renew);
          if (inv && d && !inv.renew) inv.paired = d;
          record({ kind: 'event', type: 'paired', did: d, name: e['name'] });
          if (d) newContact(d, inv);
          break;
        }
        // A refusal of one of my messages (it has an id) is its status, from onEvent.
        case 'refused': if (e['id'] === undefined) record({ kind: 'event', type: 'refused', did: d, name: e['name'], code: e['code'], detail: e['detail'] }); break;
        // A pairing request to a public code of mine (carrier.mjs #onPublic): its words, to approve or refuse.
        case 'public_request':
          record({ kind: 'event', type: 'public_request', did: d, name: e['name'], detail: `a new chat asks to start by your public code (${String(e['words'])})` });
          break;
        case 'pairing_failed': case 're_pair': case 'rotated': case 'dropped':
          if (e.type === 'dropped') named.add(String(e['check']));
          record({ kind: 'event', type: e.type, did: d, name: e['name'], code: e['code'] ?? e['check'], detail: e['detail'] });
          break;
      }
    }
    for (const [check, n] of Object.entries(b.dropped)) if (!named.has(check)) record({ kind: 'event', type: 'dropped', code: check, detail: `${n} dropped` });
  }
  function drain() {
    if (draining) { again = true; return draining; }
    draining = (async () => {
      try {
        do { again = false; const t0 = Date.now(), up = live.online.size > 0; take(await carrier.inbox({ local: true })); callRound(); await groupRound(); if (up && live.online.size > 0) drainedOnline = t0; } while (again);
        // Device messages: wiped answers, a standby asking for the seat (it goes, and this page stops logging in as you).
        if (live.seatGone === null && hooks.deviceRound) {
          const r = await hooks.deviceRound();
          if (r?.gave !== undefined) { live.seatGone = r.gave; await carrier.stop(); }
        }
      } catch (err) { live.error = `inbox: ${err.message}`; }
      finally { draining = null; }
      if (live.seatGone === null && devices?.busy()) void serial(() => devices.round()).catch((err) => { live.error = `devices: ${err.message}`; });
      if (live.seatGone === null && agentsBusy()) void serial(() => agentRound()).catch((err) => { live.error = `agents: ${err.message}`; });
    })();
    return draining;
  }
  // Inside the carrier's lock for some events: the inbox waits for it to be released.
  const soon = () => { defer(() => void drain()); };
  // Links: one round at a time (link.mjs handle): the messages the carrier kept apart, then the rounds.
  let linking = Promise.resolve(null);
  const linkRound = (wait = 5) => {
    linking = linking.then(async () => {
      try { return await L.handle({ carrier, file: linksFile, wait }); } catch (err) { live.error = `links: ${err.message}`; return null; }
      finally { await marketRound(); }
    });
    return linking;
  };
  let devDue = true;   // the seat: device messages that may hold a standby's call (a `device` event, the start)
  const onEvent = (e) => {
    if (e.type === 'device') devDue = true;
    if (e.type === 'handover') defer(() => void serial(() => handoverRound()).catch((err) => { live.error = `handover: ${err.message}`; }));
    if (e.type === 'transfer') defer(() => void transfers?.engine.kick());
    if (e.type === 'call') { defer(callRound); return; }
    if (e.type === 'link' || e.type === 'paired') defer(() => void linkRound());
    if (e.type === 'paired') defer(() => void MK?.round().catch(() => {}));   // a market request accepted: its entry line goes now
    if (e.type === 'trust') defer(() => void TR?.handle().then(changed, () => {}));   // feedback, or a contact's ask or answer (trust.mjs)
    if (e.type === 'market_request') TR?.saw(e.did);
    try {
      const d = e['did'] ?? e['from'] ?? e['peer'];
      switch (e.type) {
        case 'sent': case 'queued': case 'refused': {
          if (e['control'] !== undefined || e['receipt'] === true) break;
          // Before send returns, its own result says the same: only later ones are recorded.
          const st = e.type, i = e['id'];
          if (i && outById.has(i)) { record({ kind: 'status', id: i, status: st, code: e['code'], detail: e['detail'] }); break; }
          // A message queued by a send that failed has no id here: the oldest such one to this peer.
          const orphan = recs.find((r) => r.kind === 'out' && !r.id && r.did === d && r.status === 'queued');
          if (orphan && i && st === 'sent') { orphan.id = i; outById.set(i, orphan); record({ kind: 'status', id: i, status: st }); break; }
          if (st === 'refused' && !i) soon();
          break;
        }
        case 'pow': live.pow = { bits: Number(e['bits']), m: Number(e['m'] ?? POW_COST.m), t: Number(e['t'] ?? POW_COST.t), since: Date.now() }; break;
        case 'pow_done': live.pow = null; live.powDone = Number(e['ms']); break;
        case 'connected':
          live.online.add(String(e['relay'])); live.error = null; void checkClock();
          if (live.powCapped?.relay === e['relay']) live.powCapped = null;
          if (live.powConfirm?.relay === e['relay']) live.powConfirm = null;
          keepOffline();
          break;
        case 'disconnected': live.online.delete(String(e['relay'])); break;
        case 'error':
          // A detail that names itself ("proof of work: …", the platform's) is said as it is.
          live.error = /^proof of work: /.test(String(e['detail'])) ? String(e['detail']) : `${e['check']}: ${e['detail']}`;
          // The day's searches spent: when the next automatic try is, and "Try now" (POST /api/pow/try).
          if (e['check'] === 'pow' && Number.isSafeInteger(e['next'])) live.powCapped = { relay: String(e['relay']), next: e['next'] };
          if (e['check'] === 'pow_confirm') live.powConfirm = { relay: String(e['relay']), detail: String(e['detail']).replace(/^pow_confirm: /, '') };
          keepOffline();
          break;
        case 'home': defer(homeRound); break;
        case 'notice': case 'presence': case 'group_tier': case 'busy': break;   // presence, the group tier, a busy mark: the state says it, nothing to take
        case 'seen': defer(() => { receipt(String(e['from']), true); picturesDue(); }); break;
        // A new contact told its name (carrier.mjs "Names"): my groups that list it under the made-up one are sent again.
        case 'named': if (G && groupsFile) defer(() => serial(() => G.refreshNames({ carrier, file: groupsFile, did: String(e['did']) })).catch(() => {})); break;   // the contact's receipt: contacts() has it; answered once; it reads pictures
        default: soon();
      }
    } catch (err) { live.error = `history: ${err.message}`; }
    changed();
  };
  const kept = () => (typeof data.settings.relay === 'string' && goodRelay(data.settings.relay) ? data.settings.relay : null);
  // Standby (multi-device M2, hooks.standby: standby.mjs's makeStandby over this carrier, a device identity's): the
  // contacts are the seat's records, the chats its mirror, a send goes through the seat (it waits for it: "Waiting for
  // <seat>"), a rename, a tag or a read mark is an edit of a record. The page's carrier is then a view of the device's.
  const raw = makeCarrier(onEvent, kept() !== null ? { relay: kept() } : {});
  const sb = hooks.standby ? hooks.standby(raw) : null;
  let sbRest = [];
  const sbCalls = [];   // a standby: the seat's `call` messages, for the Line (never the host's device round)
  const seatName = () => sb?.seat()?.name ?? 'your main device';
  const recordVal = (k) => { const r = sb.records().records[k]; return r && r.del !== true ? r.val : null; };
  const sbTags = (d) => recordVal(`tag/${d}`)?.tags ?? data.tags[d];
  const sbOver = sb && {
    contacts: () => ({ contacts: sb.contacts(), invites: [], answers: [], failed: [], renewing: [], publics: [] }),
    sendAll: async (to, texts, o = {}) => {
      const c = sb.contacts().find((x) => x.did === to || x.name === to) ?? refuse(404, 'not_contact', `${String(to)} is not a contact`), out = [];
      for (const t of texts) { const r = await sb.send({ to: c.did, label: o.label ?? '', content: t }); out.push({ status: 'waiting', id: r.rid, to: c.did, name: c.name }); }
      return out;
    },
    rename: async (who, name) => { const v = recordVal(`contact/${who}`) ?? refuse(404, 'not_contact', `${String(who)} is not a contact`); await sb.edit(`contact/${who}`, { ...v, name }); return { did: who, name }; },
    setTier: async (who, tier) => { const v = recordVal(`contact/${who}`) ?? refuse(404, 'not_contact', `${String(who)} is not a contact`); await sb.edit(`contact/${who}`, { ...v, tier }); return { did: who, name: v.name, tier }; },
    // A read mark moved here: the read record; the seat sends the seen receipt (§3 "Read state").
    seen: async (to, upto) => { if (upto > (recordVal(`read/${to}`)?.upto ?? 0)) await sb.edit(`read/${to}`, { upto }); return { status: 'sent' }; },
    observe: () => null,
    inbox: async (o) => {
      const b = await raw.inbox(o), msgs = raw.takeDevices(), r = sb.take(msgs);
      // The seat seen (multi-device M3, "Last seen"): any message of its own here.
      if (msgs.some((m) => m?.from === sb.operator())) { data.seat_seen = nowS(); saveData(); }
      const isCall = (m) => m?.content?.typ === 'call', isFile = (m) => m?.from === sb.operator() && FILE_TYPS.includes(m?.content?.typ);
      sbCalls.push(...r.rest.filter(isCall));
      for (const m of r.rest.filter(isFile)) fileIn(m);   // Get again among my devices
      sbRest = [...sbRest, ...r.rest.filter((m) => !isCall(m) && !isFile(m))].slice(-64);   // for the host's device round (none in the app: the newest kept)
      if (r.stateTaken) { try { await sb.takeState(r.stateTaken); } catch {} }
      mirrorIn(r.items); sentIn(r.sent);
      // A file the seat sent for a tap (fetch): beside the mirrored message it belongs to, never a message of its own.
      const op = sb.operator?.() ?? null, keep = [];
      for (const m of b.messages) {
        // A file the seat found among my devices for a Get again of mine: into its freed message.
        const ga = m['type'] === 'file' && m['from'] === op ? ST.asked[String(m['sha256'] ?? '')] : undefined;
        if (ga && OPEN.has(ga.state) && restoreFile({ ...m, from: ga.did })) continue;
        const at = m['type'] === 'file' && m['from'] === op ? recs.find((x) => x.fetch !== undefined && x.file?.sha256 === m['sha256'] && !x.saved) : undefined;
        if (at) record({ kind: 'saved', ref: at.n, saved: m['path'] }); else keep.push(m);
      }
      if (r.records) { settingsIn(); storageIn(); changed(); }
      return { ...b, messages: keep };
    },
    takeDevices: () => { const x = sbRest; sbRest = []; return x; },
    // The device's own carrier, for the host's device round (its operator is a contact there, not a record).
    raw,
  };
  // The market (UI-API.md "Market", market.mjs): over the identity's own carrier; a standby has none (the seat sells); a carrier
  // without a state file (a page over a fake, in tests) has none either.
  // matcher: the daily match (wants meet haves) runs in this page's rounds while the Market switch is on.
  const MK = sb || typeof raw?.statePath !== 'string' ? null : makeMarket({ carrier: raw, matcher: () => data.settings.market === true, onEvent: (e) => { if (e.type === 'market_request' || e.type === 'market_refused' || e.type === 'market_matches') changed(); } });
  // The profile (UI-API.md "Profile", profile.mjs): served on the market's ask topic, beside the catalog.
  const PF = MK ? makeProfile({ carrier: raw, market: MK, onEvent: (e) => { if (e.type === 'profile_mark') changed(); } }) : null;
  MK?.extend(PF.lane);
  // With each link round: feedback and asks the carrier kept, then a paid service's link, a block's end, the next invoice.
  async function marketRound() {
    try { await TR?.handle(); } catch (err) { live.error = `trust: ${err.message}`; }
    try { const r = await RN?.round(); if (r && (r.linked.length || r.ended.length || r.issued.length)) changed(); } catch (err) { live.error = `rental: ${err.message}`; }
  }
  // Orders, invoices, agreements, release (UI-API.md "Market: orders and invoices", settle.mjs): over the same carrier; each
  // step a line in the chat that the page shows as a card (the record's `deal`: {kind, id}). dealProviders: the host's
  // Monero, Stripe and escrow (a computer's page); none: cards and coins by hand, Mark paid.
  const DL = MK ? makeDeals({ carrier: raw, market: MK, providers: hooks.dealProviders?.() ?? {}, sendBig: hooks.sendBig ?? null,
    onLine: (l) => { if (l.did) record({ kind: l.dir, did: l.did, ...(l.name && { name: l.name }), text: l.text, label: l.kind === 'invoice' ? 'sigelo-invoice/0' : l.kind === 'agreement' ? 'sigelo-agreement/0' : 'sigelo-order/0', deal: { kind: l.kind, id: l.id }, ...(l.dir === 'out' && { status: 'sent' }) }); },
    onEvent: (e) => { if (e.type === 'deal') changed(); } }) : null;
  if (DL) { MK.deals = DL; MK.runDeal = (op, o) => runDeal(DL, op, o); }
  // The trust score and rental (trust.mjs, rental.mjs): the orders as the deals engine keeps them (its factsSource, through
  // market-facts.mjs), an hour block's next invoice issued by it; beside the market, the seat's.
  const FX = DL ? makeFacts({ carrier: raw, source: DL.factsSource }) : null;
  const TR = MK ? makeTrust({ carrier: raw, facts: FX, onEvent: (e) => { if (e.type === 'feedback' || e.type === 'trust_answer') changed(); } }) : null, RN = MK ? makeRental({ carrier: raw, file: linksFile, link: L, market: MK, facts: FX }) : null;
  MK?.trustWith(TR);
  const carrier = sb ? new Proxy(raw, { get: (t, p) => (p in sbOver ? sbOver[p] : ((v) => (typeof v === 'function' ? v.bind(t) : v))(Reflect.get(t, p, t))) }) : raw;
  // A standby's chat settings as the records give them (multi-device M3, §2): the synced ones only, never relay_media, look,
  // lock, Stay connected or the wallet's; nor the relay, which keeps this device's own connection where it is.
  function settingsIn() {
    let moved = false;
    for (const n of SYNCED_SETTINGS) {
      const r = sb.records().records[`setting/${n}`];
      if (!r || n === 'relay' || n === 'relays') continue;
      const v = r.del === true || !r.val ? undefined : r.val.value;
      if (JSON.stringify(v) === JSON.stringify(data.settings[n])) continue;
      if (v === undefined) delete data.settings[n]; else data.settings[n] = v;
      moved = true;
    }
    if (moved) saveData();
  }
  // The seat as this page sees it (multi-device M3, GET /api/seat): here (this device sends and receives as you), standby
  // (another one does; reads: whether this one reads through it), free (a list names no holder), taking (a take under way),
  // none (an agent of the operator's, no device of its list).
  // seen: when the seat was last heard of (a standby's: its messages, or its presence), recent: within SEAT_RECENT_S (a take
  // then needs a second confirm, decision G); take: "here" (POST /api/seat/take), "terminal" (sigelo-agent device seat take)
  // or null (this device cannot hold it: SAFE).
  function seatView() {
    const st = hooks.seat?.() ?? null, t = nowS(), take = hooks.seatTake?.() ?? null;
    let seen = null;
    if (sb) {
      const op = sb.operator(), c = (() => { try { return raw.contacts().contacts.find((x) => x.did === op) ?? null; } catch { return null; } })();
      seen = Math.max(data.seat_seen ?? 0, c?.online ? t : c?.last_seen ?? 0) || null;
    } else if (Number.isSafeInteger(st?.seen)) seen = st.seen;
    const out = (state, holder, extra = {}) => ({ state, holder, epoch: st?.epoch ?? null, seen, recent: seen !== null && t - seen < SEAT_RECENT_S, take, ...extra });
    if (live.taking) return out('taking', st?.holder ?? null, { reads: false });
    // An agent of the operator's, not a device of its list: no seat here or there to speak of.
    if (!sb && hooks.agentOnly?.()) return out('none', null, { reads: false, take: null });
    if (sb) return sb.seat() ? out('standby', sb.seat().name, { reads: true }) : out('free', null, { reads: false });
    if (live.seatGone !== null) return out('standby', live.seatGone, { reads: false });
    if (st && st.here === false) return out('standby', st.holder, { reads: false });
    return out('here', st?.holder ?? null, { reads: false, take: null });
  }
  // A standby's group chats (multi-device M3): the mirrored group messages in its history (kind group), named by the group
  // records; read here, written on the seat.
  function sbGroups() {
    const by = new Map();
    for (const r of recs) if (r.kind === 'group' && typeof r.gid === 'string') { const l = by.get(r.gid) ?? []; l.push(r); by.set(r.gid, l); }
    for (const [k, r] of Object.entries(sb.records().records)) if (k.startsWith('group/') && r.del !== true && r.val && !by.has(k.slice(6))) by.set(k.slice(6), []);
    const names = new Map(sb.contacts().map((c) => [c.did, c.name]));
    return [...by.entries()].map(([g, items]) => {
      const v = recordVal(`group/${g}`) ?? {}, last = items.at(-1), m = data.gread[g];
      const unread = items.filter((i) => i.dir !== 'out' && (!m || i.n > (m.n ?? 0))).length;
      return { gid: g, name: typeof v.name === 'string' ? v.name : 'A group', v: 1, status: 'member', standby: true, mine: false, ver: 0, run: 0, brake: 'off',
        members: (Array.isArray(v.members) ? v.members : []).map((d) => ({ did: d, name: names.get(d) ?? d.slice(-8), role: (v.admins ?? []).includes(d) ? 'admin' : 'member', kind: null })),
        unread, quiet: false, notify: false, notifications: 'off', picture: null,
        last: last ? { name: last.dir === 'out' ? null : last.name ?? names.get(last.did) ?? null, role: null, text: String(last.text ?? '').slice(0, 200), at: last.at, mine: last.dir === 'out' } : null };
    });
  }
  // Mirrored Items into the history (once each): a send of mine the seat made (rid) marks that message sent.
  function mirrorIn(items) {
    const names = new Map(sb ? sb.contacts().map((c) => [c.did, c.name]) : []);
    for (const it of items) {
      if (recs.some((r) => r.mid === it.id)) continue;
      const mine = it.rid !== undefined ? outById.get(it.rid) : undefined;
      if (mine) { if (mine.status !== 'sent') record({ kind: 'status', id: it.rid, status: 'sent', mid: it.id }); else mine.mid = it.id; continue; }
      // The seat's Delete for both and Get again lines: as the seat wrote them (it passes on only the lines it wrote, mirrorLine;
      // a delete's count is its list's length), answered there.
      if (it.label === BOTH_LABEL || it.label === AGAIN_LABEL) {
        const v = it.label === BOTH_LABEL ? bothOf(it.content) : againOf(it.content);
        if (v && (it.label === BOTH_LABEL || v.do === 'ask')) record({ ...itemRecord(it, names.get(it.contact) ?? null), ...(it.label === BOTH_LABEL ? bothLine(v, it.dir === 'out' ? 'out' : 'in', v.do === 'delete' ? v.msgs.length : undefined) : againLine(v)) });
        continue;
      }
      record(itemRecord(it, names.get(it.contact) ?? null));
    }
  }
  // The seat's answers to my sends: sent, queued there, or refused (why).
  function sentIn(sent) {
    for (const x of sent) {
      const m = outById.get(x.rid);
      if (!m || (m.status === 'sent' && x.status === 'sent')) continue;
      record({ kind: 'status', id: x.rid, status: x.status, code: x.check ?? null, detail: x.status === 'refused' ? `${seatName()} could not send it${x.check ? ` (${x.check})` : ''}` : null, ...(x.id !== undefined && { mid: x.id }) });
    }
  }
  // Home groups: the carrier's sessions at their home relays, and a sync at each `home` it says (the header's "Home groups").
  let homing = null, homeAgain = false;
  function homeRound() {
    if (!G2 || !groups2File) return;
    if (homing) { homeAgain = true; return; }
    homing = (async () => {
      // The items are taken (the page reads the chat from the groups file's history, step 6): nothing piles up in the file.
      do { homeAgain = false; try { await serial(async () => { await G2.sync({ carrier, file: groups2File, take: true }); groupAsks(); }); } catch (err) { live.error = `home groups: ${err.message}`; } } while (homeAgain);
      homing = null;
      changed();
    })();
  }
  // Contact requests a sync opened (GROUPS.md "Contact requests"): into the requests (market.mjs takeGroup), the one inbox.
  // A standby has no market: the seat takes them.
  function groupAsks() { if (MK && G2 && groups2File) for (const x of G2.takeContacts({ carrier, file: groups2File })) MK.takeGroup(x); }
  if (G2 && groups2File && typeof carrier.setHomes === 'function') carrier.setHomes(() => G2.homes({ carrier, file: groups2File }));
  // The engine's events: a file offered, done, failed (into the history as events; the view reads GET /api/transfers).
  const onTransfer = (e) => {
    if (e.what === 'asked') againAccept(e);
    if (['asked', 'done', 'failed', 'declined', 'cancelled'].includes(e.what)) {
      try { record({ kind: 'event', type: 'transfer', what: e.what, id: e.id, did: e.from ?? null, name: e.contact ?? null, code: e.reason ?? null, detail: e.what === 'asked' ? `${e.name} (${e.size} bytes)` : e.path ?? null }); } catch {}
    }
    changed();
  };
  // The accept rule's "words compared": the pairing's words as the human checked them here (Chats → the four words).
  const compared = (did) => { const x = carrier.contacts().contacts.find((c) => c.did === did); return Boolean(x && x.pair !== null && x.pair !== undefined && data.checked?.[did] === x.pair); };
  // "Always relay my media" (the header's): the setting, or SIGELO_ICE_POLICY=relay where the host has an environment.
  const relayMedia = () => policyOf(data.settings.relay_media === true, globalThis.process?.env?.SIGELO_ICE_POLICY);
  const transfers = hooks.transfers ? { lib: hooks.transfers.lib, engine: hooks.transfers.make(carrier, onTransfer, { compared, policy: relayMedia }) } : null;
  // A doc let go (hooks.transfers.discard): never while a transfer still sends from it. → true when the host let it go.
  // Nor while a group's message keeps it (data.gkept: its entry goes first, with the message or the group).
  const letGo = async (doc) => {
    if (!transfers || typeof hooks.transfers.discard !== 'function' || typeof doc !== 'string' || doc === '') return false;
    if (transfers.engine.st((s) => Object.values(s.out).some((r) => r.file === doc))) return false;
    if (Object.values(data.gkept).some((g) => Object.values(g).some((k) => k.doc === doc))) return false;
    if (Object.values(data.orphans).some((o) => o.doc === doc)) return false;   // a deleted chat's file kept (its entry goes first)
    try { return (await hooks.transfers.discard(doc)) === true; } catch { return false; }
  };
  // A file received, deleted where the host says so (hooks.dropFiles): one the phone app kept (doc:, the direct lane: let go
  // by the shell) or one in this identity's files (the relay lane); never a path outside them, never one in Downloads
  // (content:, put there by an app of before or by the operator's Save to Downloads).
  const dropReceived = async (path) => {
    const base = `${carrier.filesDir}/`;
    if (hooks.dropFiles !== true || typeof path !== 'string') return;
    if (path.startsWith(DOC_SAVED)) { await letGo(path.slice(DOC_SAVED.length)); return; }
    if (!path.startsWith(base) || path.slice(base.length).split('/').some((x) => x === '' || x === '.' || x === '..')) return;
    try { carrier.platform.files.remove(path); } catch {}
  };
  // A chat's files (deleted, cleared, its contact forgotten; did null: every chat), where the host says so (hooks.dropFiles:
  // the app; a computer's transfers and files stay): its transfers stopped and removed, the file kept to send each let go, a
  // file received into this identity's files deleted. groups: a group's transfers with that contact too (forgotten).
  // files false (the sheet's "Also delete its files" unticked): the transfers go, the files stay (keepFiles, first).
  async function dropChatFiles(did, { groups = false, files = true } = {}) {
    if (!transfers || hooks.dropFiles !== true) return;
    const identity = hooks.transfers.identity, X = transfers.lib, engine = transfers.engine, L = X.list({ carrier, identity });
    const ours = (r, who) => (did === null || who === did) && (groups || !r.group);
    for (const r of [...L.out.filter((x) => ours(x, x.to)), ...L.in.filter((x) => ours(x, x.from))]) {
      try { await X.cancel({ carrier, identity, id: r.id, engine }); } catch {}   // ended already: nothing to stop
      let f;
      try { f = X.forget({ carrier, identity, id: r.id, engine }); } catch { continue; }
      if (!files) continue;
      await letGo(f?.file);
      await dropReceived(f?.saved);
    }
  }
  // A group of contacts' files (left): its transfers stopped and removed, what each received let go, then the copies the
  // app kept of what I sent there (data.gkept). Home groups keep theirs in the group's log (group2.mjs drop).
  async function dropGroupFiles(gid, { files = true } = {}) {
    if (!transfers || hooks.dropFiles !== true) return;
    const identity = hooks.transfers.identity, X = transfers.lib, engine = transfers.engine, L = X.list({ carrier, identity });
    for (const r of [...L.out, ...L.in].filter((x) => x.group === gid)) {
      try { await X.cancel({ carrier, identity, id: r.id, engine }); } catch {}
      let f;
      try { f = X.forget({ carrier, identity, id: r.id, engine }); } catch { continue; }
      if (files) await dropReceived(f?.saved);
    }
    const kept = Object.values(data.gkept[gid] ?? {});
    if (data.gkept[gid]) { delete data.gkept[gid]; saveData(); }
    if (files) for (const k of kept) await letGo(k.doc);
  }
  // ---- Files of a deleted chat (UI-API.md "Files of a deleted chat"). keptFiles: what deleting a chat deletes here, each
  // file once (a contact's did, null: every chat; groups: its group transfers too, as forget; gid: a group of contacts'),
  // as the sheet's "Also delete its files" counts it. Unticked, keepFiles lists them in data.orphans (id → {name, size,
  // chat, dir, at, doc | path}) before the chat goes: Files shows them, opens, saves and deletes them there.
  const docKept = (doc, gkept = false) => (transfers && typeof hooks.transfers.discard === 'function' && typeof doc === 'string' && doc !== ''
    && (gkept || !Object.values(data.gkept).some((g) => Object.values(g).some((k) => k.doc === doc))) && !Object.values(data.orphans).some((o) => o.doc === doc) ? { doc } : null);
  const savedKept = (saved) => {
    if (typeof saved !== 'string') return null;
    if (saved.startsWith(DOC_SAVED)) return docKept(saved.slice(DOC_SAVED.length));
    const base = `${carrier.filesDir}/`;
    return saved.startsWith(base) && !saved.slice(base.length).split('/').some((x) => x === '' || x === '.' || x === '..') && !Object.values(data.orphans).some((o) => o.path === saved) ? { path: saved } : null;
  };
  function keptFiles({ did = null, gid = null, groups = false }) {
    if (hooks.dropFiles !== true) return [];
    const seen = new Map(), add = (w, f) => { const k = w && (w.doc !== undefined ? `d:${w.doc}` : `p:${w.path}`); if (k && !seen.has(k)) seen.set(k, { ...f, size: Number(f.size) || 0, ...w }); };
    const L = transfers ? transfers.lib.list({ carrier, identity: hooks.transfers.identity }) : { in: [], out: [] };
    if (gid !== null) {
      const chat = (G && groupsFile && carrier.platform.files.read(groupsFile) !== null ? G.list({ carrier, file: groupsFile }).find((g) => g.gid === gid)?.name : null) ?? null;
      for (const [mid, k] of Object.entries(data.gkept[gid] ?? {})) add(docKept(k.doc, true), { name: k.name, size: k.size, chat, dir: 'out', at: L.out.find((r) => r.group === gid && r.sha256 === k.sha256)?.at ?? 0, mid });
      for (const r of L.in) if (r.group === gid && r.state === 'done') add(savedKept(r.saved), { name: r.name, size: r.size, chat, dir: 'in', at: r.at ?? 0 });
      return [...seen.values()].map(({ mid: _m, ...f }) => f);
    }
    const names = new Map(carrier.contacts().contacts.map((c) => [c.did, c.name])), ours = (r, who) => (did === null || who === did) && (groups || !r.group);
    for (const r of recs) {
      const m = (r.kind === 'in' || r.kind === 'out') && (did === null || r.did === did) ? r.file ?? r.photo ?? r.voice : null;
      if (!m) continue;
      const f = { name: m.name, size: m.size, chat: names.get(r.did) ?? r.name ?? null, dir: r.kind, at: r.at ?? 0 };
      if (r.kind === 'out') add(docKept(r.doc), f); else if (r.file) add(savedKept(r.saved), f);
    }
    for (const r of L.out) if (ours(r, r.to)) add(docKept(transfers.engine.st((s) => s.out[r.id]?.file ?? null)), { name: r.name, size: r.size, chat: r.contact ?? null, dir: 'out', at: r.at ?? 0 });
    for (const r of L.in) if (ours(r, r.from) && r.state === 'done') add(savedKept(r.saved), { name: r.name, size: r.size, chat: r.contact ?? null, dir: 'in', at: r.at ?? 0 });
    return [...seen.values()];
  }
  const keepFiles = (list) => { if (!list.length) return; for (const f of list) data.orphans[hexOf(8)] = { ...f, gone: nowS() }; saveData(); };
  // The body's files: true (the default, as an older page sends nothing) or false.
  const filesOf = (b) => (b['files'] === undefined ? true : typeof b['files'] === 'boolean' ? b['files'] : refuse(400, 'body', 'files: true (its files go too) or false (they stay, under Files)'));
  // ---- calls (the header's): the Line, its messages taken from the carrier at each `call` event and each drain.
  data.calls ??= {};
  const liveContact = (d) => carrier.contacts().contacts.find((c) => c.did === d && !c.revoked) ?? null;
  const canCall = (c) => data.calls[c.did] === true;
  const ringCalls = () => data.settings.ring_calls !== false;
  // Calls are between people: a contact this page takes for an agent (its kind, as the chat list
  // shows it: the human's choice, else my agent, a worker, a group's agent) is never rung from here and never rings here.
  const personOf = (c) => {
    const agent = (hooks.agents?.() ?? []).find((a) => a.did !== undefined && c.chain?.includes(a.did));
    return kindOf(c, agent?.mine ?? null, rosterAgents()).kind === 'person';
  };
  const CH = hooks.calls ?? {};
  // A standby's Line talks to the contact through the seat; the seat decides who may ring and who hears "Ringing…".
  const toSeat = (content) => raw.send(sb.operator(), content, { label: DEVICE_LABEL, internal: DEVICE_SEND });
  const line = new Line({
    send: sb ? (to, content) => toSeat(deviceCall(to, content)) : (to, content) => carrier.send(to, content, { label: CALL_LABEL, internal: CALL_SEND, local: false }),
    contact: liveContact, allowed: sb ? () => true : canCall, person: personOf,
    refused: ({ did, check }) => record({ kind: 'event', type: 'dropped', did, name: liveContact(did)?.name ?? null, code: check, detail: 'a call from an agent: refused (calls are between people)' }),
    shares: sb ? () => true : (c) => c.presence === 'allow' || c.presence === 'own', me: sb ? () => sb.operator() : () => hooks.me().original,
    line: ({ did, dir, text, call }) => { record({ kind: dir, did, name: liveContact(did)?.name ?? null, text, label: CALL_LABEL, call }); if (call?.state === 'missed') missedNote(did); },
    alert: (x) => { try { return CH.alert?.(x); } catch { return undefined; } },
    audio: (x) => { try { void Promise.resolve(CH.audio?.(x)).catch(() => {}); } catch {} },
    // The caller's ringback, where the host plays it (the phone app: on the call's route); a refusal: no sound there.
    ringback: (x) => { if (typeof CH.ringback !== 'function') return undefined; try { return Promise.resolve(CH.ringback(x)).catch(() => ({ sound: false })); } catch { return { sound: false }; } },
    changed: () => changed(),
    rings: ringCalls,
    // The seat's standbys (multi-device): rung too while their page is live.
    devices: sb ? null : { list: () => (typeof carrier.mirrorTo === 'function' ? carrier.mirrorTo() : []), send: (d, content) => carrier.send(d, content, { label: DEVICE_LABEL, internal: DEVICE_SEND }) },
  });
  // A missed call told at once (CH.missed), not only by the page's poll: as the poll would (alerts for people, the chat
  // not muted, not a quiet contact); the poll's own notification has the same tag (chat:<did>) and replaces it.
  function missedNote(did) {
    const c = liveContact(did);
    if (typeof CH.missed !== 'function' || !c || alertsOf() === 'none' || !notifyOf(did) || c.tier === 'quiet') return;
    try { void Promise.resolve(CH.missed({ did, name: c.name })).catch(() => {}); } catch {}
  }
  const callRound = () => {
    try {
      for (const m of carrier.takeCalls()) line.receive(m);
      if (sb) {
        // A standby: the seat's word for a call (the contact's message passed on, or another of my devices took it).
        const op = sb.operator();
        for (const m of sbCalls.splice(0)) {
          const x = m?.from === op ? readDeviceCall(m.content) : null;
          if (!x || x.page !== undefined) continue;
          if (x.elsewhere) line.elsewhere(x.msg.id, x.msg.reason); else line.receive({ from: x.contact, content: x.msg });
        }
      } else if (devDue) {
        // The seat with standbys: their call messages (a page beacon, a ring, an answer, …) before the device round. Only
        // the standbys' (mirrorTo): a backup-only device's are left to the device round, which refuses them.
        devDue = false;
        const to = typeof carrier.mirrorTo === 'function' ? carrier.mirrorTo() : [];
        // Get again among my devices (file-ask, file-have): the page's too, never the device round's.
        if (to.length > 0) for (const m of carrier.takeDevices((x) => (x?.content?.typ === 'call' || FILE_TYPS.includes(x?.content?.typ)) && to.includes(x?.from))) { if (m.content.typ === 'call') line.device(m); else fileIn(m); }
      }
    } catch (err) { live.error = `calls: ${err.message}`; }
  };
  // A standby's page that can take a call says so to the seat (the ring goes on to it only then).
  let beacon = { on: false, at: -Infinity };
  const pageSay = (on) => { beacon = { on, at: Date.now() }; void toSeat(pageBeacon(on)).catch(() => {}); };
  const pagePolled = () => { if (ringCalls() && (!beacon.on || Date.now() - beacon.at >= PAGE_LEASE_MS)) pageSay(true); };
  const pageGone = () => { if (beacon.on && Date.now() - line.pageAt > line.o.pageMs) pageSay(false); };
  // The relay new codes name, as the precedence says.
  const newCodes = () => relayFixed ?? kept() ?? DEFAULT_RELAY;
  // added: the relays taken here by name (Settings → Relay → Another relay), newest first, so that one stays in the list once another is in use.
  const ADDED_MAX = 5;
  const added = () => (Array.isArray(data.settings.relays) ? data.settings.relays.filter((x) => typeof x === 'string' && goodRelay(x)) : []);
  const settings = () => ({ relay: kept() ?? DEFAULT_RELAY, default: DEFAULT_RELAY, fixed: relayFixed, in_use: carrier.relay, added: added() });
  async function checkClock() { try { await carrier.checkClock(); } catch {} }
  const seen = (d) => { let at = null; for (const r of recs) if (r.did === d && (r.kind === 'in' || r.kind === 'event')) at = r.at; return at; };
  // ---- seen receipts and the chat defaults (the header's)
  const receiptsOn = () => data.settings.seen !== false;
  // The newest of a contact's messages shown (their iat), 0 when none.
  const shownUpto = (d) => { let t = 0; const read = data.read[d] ?? 0; for (const r of recs) if (r.kind === 'in' && r.did === d && r.n <= read && Number.isSafeInteger(r.iat) && r.iat > t) t = r.iat; return t; };
  // A receipt to contact d when one is due; answer: the contact's first receipt came (say that this side reads them too).
  function receipt(d, answer = false) {
    try {
      const x = carrier.contacts().contacts.find((c) => c.did === d && !c.revoked);
      // My own agents read none (no app shows them ticks): only once one sent a receipt.
      if (!x || hidden(x) || (x.ours && !x.seen_peer)) return;
      const s = (data.seen[d] ??= { sent: 0, told: false }), upto = receiptsOn() ? shownUpto(d) : 0;
      const due = receiptsOn() && upto > s.sent && (x.seen_peer || !s.told);
      if (!due && !(answer && !s.told)) return;
      if (receiptsOn()) s.sent = Math.max(s.sent, upto);
      s.told = true; saveData();
      // fold: true: this app folds a hosted agent's progress lines (ui.js progressRuns): its host sends them live.
      void serial(() => carrier.seen(d, upto, { fold: true })).catch(() => {});
    } catch {}
  }
  // A contact's read mark to n (never back): its messages up to n read; the seen receipt when one is due. A standby's read
  // mark is a record (multi-device §3): the seat sends the receipt once any device moves it.
  function readTo(d, n) {
    const read = data.read[d] ?? 0;
    if (read < n) { data.read[d] = n; data.read_at[d] = Math.max(data.read_at[d] ?? 0, shownUpto(d)); saveData(); }
    if (sb) { const up = shownUpto(d); if (up > 0) void serial(() => carrier.seen(d, up, { fold: true })).catch(() => {}); } else receipt(d);
    return read < n;
  }
  // A message of mine: seen once the contact's newest receipt is at or after when it went (at: taken before the send).
  const statusOf = (r, upto) => (r.kind === 'out' && r.status === 'sent' && Number.isSafeInteger(upto) && r.at <= upto ? 'seen' : r.status ?? null);
  // A contact just paired: the chat defaults (a tier the human did not choose at accept, presence), and a group code's group.
  function newContact(d, inv) {
    try {
      const x = carrier.contacts().contacts.find((c) => c.did === d && !c.revoked);
      // An introduced contact (link.mjs) keeps the tier its introduction gave; my own agents theirs.
      if (!x || x.link) return;
      const t = data.settings.new_tier;
      if (TIER_NEW.has(t) && t !== x.tier && !x.ours && x.tier_by !== 'owner') carrier.setTier(d, t);
      if (data.settings.new_presence === true && x.presence === 'deny') carrier.setPresence(d, true);
    } catch {}
    if (inv?.group && G && groupsFile) {
      const gid = inv.group;
      defer(() => void serial(() => G.add({ carrier, file: groupsFile, group: gid, members: [d], humans: [d] })).then(() => changed(), (err) => { gnote({ type: 'group', why: 'refused', check: err.check ?? 'group', count: 1 }); saveData(); changed(); }));
    }
  }
  // A chat's notifications: on (none kept), quiet (false: the older Mute), off ("off").
  const notifyOf = (chat) => data.notify[chat] === undefined;
  const levelOf = (chat) => (data.notify[chat] === 'off' ? 'off' : data.notify[chat] === undefined ? 'on' : 'quiet');
  const ALERTS = ['all', 'people', 'none'];
  const alertsOf = () => (ALERTS.includes(data.settings.alerts) ? data.settings.alerts : data.settings.notify === false ? 'none' : 'all');
  // The public invite as the state shows it (carrier.mjs publicView): the first public code of mine, or null.
  const publicInvite = (c) => c.publics?.[0] ?? null;
  const walletSet = () => ({ wallet: data.settings.wallet === true, prices: data.settings.prices === true, currency: CURRENCIES.includes(data.settings.currency) ? data.settings.currency : null });
  // notify: alerts not none, for a page from before "Alert me about".
  const settingsAll = () => ({ ...settings(), seen_receipts: receiptsOn(), alerts: alertsOf(), notify: alertsOf() !== 'none',
    new_tier: TIER_NEW.has(data.settings.new_tier) ? data.settings.new_tier : 'friend', new_presence: data.settings.new_presence === true,
    relay_media: relayMedia() === 'relay', ring_calls: ringCalls(), ring_alone: !sb && (typeof carrier.mirrorTo !== 'function' || carrier.mirrorTo().length === 0), restore_age: Object.hasOwn(RESTORE_AGES, data.settings.restore_age) ? data.settings.restore_age : RESTORE_AGE_DEFAULT, ...walletSet(), market: data.settings.market === true, gif_search: data.settings.gif_search === true });

  // ---- pictures (the header's): mine to the contacts that read them, theirs kept, a local one beside
  const picFile = (key) => (key === 'me' ? 'me' : `${key[0]}-${bytesToHex(sha256(utf8ToBytes(key.slice(2)))).slice(0, 16)}`);
  const picRev = (key) => data.pics[key]?.rev ?? null;
  const picOf = (id) => (id === 'me' ? 'me' : data.pics[`l:${id}`] ? `l:${id}` : data.pics[`t:${id}`] ? `t:${id}` : null);
  const picSave = (key, type, bytes) => {
    store.writePicture(picFile(key), bytes);
    data.pics[key] = { type, rev: `${hashOf(b64(bytes))}${bytes.length.toString(36)}`, at: nowS() };
  };
  const picDrop = (key) => { if (!data.pics[key]) return false; store.writePicture(picFile(key), null); delete data.pics[key]; return true; };
  // Mine to each contact known to read pictures that does not have this one (or its removal) yet: one body each.
  let picturing = false;
  function picturesDue() {
    if (picturing || !store.writePicture || live.seatGone !== null) return;
    const rev = picRev('me') ?? '';
    const due = carrier.contacts().contacts.filter((x) => !x.revoked && !hidden(x) && (x.seen_peer || data.pic_peer[x.did]) && (data.pic_sent[x.did] ?? '') !== rev);
    if (!due.length) return;
    picturing = true;
    const bytes = rev ? store.readPicture(picFile('me')) : null;
    const content = bytes ? { type: data.pics.me.type, data: b64(bytes) } : { remove: true };
    void serial(async () => {
      for (const x of due) {
        try { const [r] = await carrier.sendAll(x.did, [content], { label: PICTURE_LABEL }); if (r.status !== 'refused') data.pic_sent[x.did] = rev; } catch (e) { if (/queued/.test(e.message)) data.pic_sent[x.did] = rev; }
      }
      saveData();
    }).catch(() => {}).finally(() => { picturing = false; if ((picRev('me') ?? '') !== rev) picturesDue(); });
  }
  // A contact's picture (or its removal): checked, kept as t:<did>; it reads pictures, so mine goes too.
  function takePicture(m) {
    const d = String(m['from']), v = m['content'];
    try {
      if (v?.remove === true) picDrop(`t:${d}`);
      else picSave(`t:${d}`, v?.type, pictureBytes(v?.type, v?.data));
      data.pic_peer[d] = true; saveData();
      defer(() => picturesDue());
    } catch (e) { record({ kind: 'event', type: 'dropped', did: d, name: m['name'], code: 'picture', detail: e.message }); }
  }

  let timers = [], homeTicks = 0;
  async function start() {
    void checkClock();
    timers = [every(() => void checkClock(), 600_000), every(() => void drain().then(() => linkRound()), 60_000),
      // Deals: the Stripe poll, escrow, deadlines (settle.mjs tick), every 30 s.
      ...(DL ? [every(() => void serial(() => DL.tick()).catch(() => {}), 30_000)] : []),
      // A join of mine waiting: its answer comes on a reply topic no row announces, so the home is read again: every 5 s for
      // the first 2 minutes of the newest join, then every minute for an hour, then every 10 minutes (a refused one waits on).
      every(() => {
        if (!G2 || !groups2File) return;
        const js = homeList().filter((g) => g.status === 'joining');
        if (!js.length) return;
        const age = nowS() - Math.max(...js.map((g) => g.joining?.at ?? 0)), step = age < 120 ? 1 : age < 3600 ? 12 : 120;
        if (++homeTicks % step === 0) homeRound();
      }, 5000), ...(sb ? [every(pageGone, PAGE_MS)] : []),
      // The auto-rules (Settings → Storage): swept every hour, and once after the first drain.
      every(() => void serial(() => sweep()).catch(() => {}), 3_600_000)];
    // The enrolments from before this start (the pending file): their requests held, a failed identity sent again.
    try { await look(); } catch {}
    await settlePeople();
    await carrier.start({ started: 'user' });
    // A published catalog is answered while this page runs (asks, contact requests), its rows renewed each round.
    try { MK?.attach(); void MK?.round().catch(() => {}); } catch (err) { live.error = `market: ${err.message}`; }
    // A standby: its edits not acked yet, and every record asked for when it has none (sync.mjs).
    if (sb) { try { await sb.push(); } catch (err) { live.error = `standby: ${err.message}`; } }
    await drain();
    // Leftovers of enrolments (a temporary pairing kept after its worker joined, an earlier version's): gone at load.
    void serial(() => tidyEnrol()).catch(() => {});
    void linkRound();
    picturesDue();
    void transfers?.engine.kick();
    void serial(() => sweep()).catch(() => {});
  }
  // A person is normal or muted (the header's): one on quiet from before is muted and filed friend, once a profile. Its kind
  // as the chat list takes it (the human's, the contact's word, my agent, a worker, a group's agent): an agent keeps quiet.
  async function settlePeople() {
    if (data.settings.people === 1 || sb) return;
    try {
      if (K) await workers().catch(() => null);
      const local = hooks.agents?.() ?? [], roles = rosterAgents();
      for (const x of carrier.contacts().contacts) {
        if (x.revoked || x.tier !== 'quiet') continue;
        const agent = local.find((a) => a.did !== undefined && x.chain.includes(a.did));
        if (kindOf(x, agent?.mine ?? null, roles).kind !== 'person') continue;
        data.notify[x.did] = false;
        carrier.setTier(x.did, 'friend');
      }
      data.settings.people = 1; saveData();
    } catch {}
  }
  async function halt() {
    for (const t of timers) clearInterval(t);
    await linking.catch(() => {});
    await transfers?.engine.close().catch(() => {});
    line.close();
  }


  // ---- agents: the operator's workers (keeper `workers`), enrolled by a one-time code from this page
  const K = hooks.keeper ?? null;
  // The computer this profile is paired to, for the keeper (UI-API.md "Computers"): { name() → its name,
  // call(method, path, body?) → { status, body } } (its page over the control, scope all), or none.
  const PC = hooks.computer ?? null;
  const viaPc = async (method, path, body) => {
    let r;
    try { r = await PC.call(method, path, body); } catch (e) { return refuse(409, 'keeper_computer', `${PC.name()} isn't answering (${e?.message ?? 'no answer'}). Its keeper is set there.`); }
    if (r.status !== 200) return refuse(r.status, r.body?.error?.check ?? 'keeper_computer', r.body?.error?.message ?? `${PC.name()} answered ${r.status}`);
    return r.body;
  };
  const pend = (fn) => E.pending(enrolFile, nowS(), fn, carrier.platform);
  // Retire, reuse (design/did-reuse.md; handover.mjs): the snapshots retiring workers handed over, sealed under K, beside the
  // enrolments (x.enrol.json → x.handover.json). handoverRound takes what came (an event `handover`, and at each workers()).
  const hoFile = enrolFile ? enrolFile.replace(/\.enrol\.json$/, '.handover.json') : null;
  const hstate = (i) => (hoFile ? HO.stateOf(hoFile, i, nowS(), carrier.platform) : { state: 'none', entry: null });
  async function handoverRound() {
    if (!hoFile || !K) return;
    const k = hooks.seat?.()?.here !== false ? await K.read() : null;
    if (!k) return;
    // K is opened only when something came (taken after: a keeper that does not open leaves them waiting).
    if (!carrier.handoversWaiting()) return;
    const root = await K.root(k);
    let r;
    try {
      const msgs = carrier.takeHandovers();
      r = HO.take({ carrier, file: hoFile, K: root.K, msgs, geneses: (i, n) => { const w = E.workerChain(root.K, i, n, root.recovery); return [w.genesis, ...w.rotations.map((x) => x.next_genesis)]; } });
    } finally { root.K.fill(0); }
    for (const x of r.dropped) record({ kind: 'event', type: 'dropped', did: x.from, code: x.check, detail: x.detail });
    if (r.ready.length || r.refused.length || r.dropped.length) changed();
  }
  const LIVE = new Set(['code', 'words', 'sending']);
  // The pending file's enrolments as look() last read them (alive, not done): id → { temp, i, name, needs_send }. They outlive
  // the page (a restart forgets `enrolling`): a request from their temporary DID is still answered, and an identity whose
  // send failed (needs_send, enrol.mjs) still goes again, at agentRound.
  let issuedLive = new Map();
  const needsSend = () => [...issuedLive.values()].some((f) => f.needs_send);
  function enrolHidden(x) {
    for (const e of enrolling.values()) {
      if (x.did !== undefined && x.did !== null && (x.did === e.temp || (LIVE.has(e.state) && carrier.answeredBy(e.id) === x.did))) return true;
      if (x.name === `${e.name} (enrolling)` && LIVE.has(e.state)) return true;
    }
    // After a restart (0.1.16: the temporary identity showed in Chats with a chat and Pay): the pending file's enrolments.
    for (const [id, f] of issuedLive) {
      if (x.did !== undefined && x.did !== null && (x.did === f.temp || carrier.answeredBy(id) === x.did)) return true;
      if (x.name === `${f.name ?? `worker ${f.i}`} (enrolling)`) return true;
    }
    return false;
  }
  // A temporary pairing no live enrolment holds any more (its enrolment placed, cancelled, run out or pruned after its day,
  // or left by an earlier version): a contact "<name> (enrolling)" whose name is a roster worker's. It showed in Chats as
  // "k (enrolling) · Compare four words" after k had joined. → true while an enrolment still uses it.
  const TEMP_NAME = /^(.+) \(enrolling\)$/;
  function tempInUse(did) {
    for (const e of enrolling.values()) if (LIVE.has(e.state) && (e.temp === did || carrier.answeredBy(e.id) === did)) return true;
    for (const [id, f] of issuedLive) if (f.temp === did || carrier.answeredBy(id) === did) return true;
    return false;
  }
  /**
   * The enrolments' leftovers, at load and after each round: a stale temporary contact forgotten; a worker of this keeper
   * paired as its own derived DID marked words-checked (settle's `verified`, no tap), so no compare is offered for it.
   */
  async function tidyEnrol() {
    const k = K && hooks.seat?.()?.here !== false ? await K.read() : null;
    if (!k) return { forgot: [], checked: 0 };
    const roster = Object.entries(k.workers), names = new Set(roster.flatMap(([i, w]) => [w.name, `worker ${i}`]));
    const cs = carrier.contacts().contacts, forgot = [];
    for (const c of cs) {
      const m = c.revoked ? null : TEMP_NAME.exec(c.name ?? '');
      if (!m || !names.has(m[1]) || tempInUse(c.did)) continue;
      try { await carrier.forget(c.did); forgot.push(c.did); } catch {}
    }
    let checked = 0;
    for (const [, w] of roster) {
      if (w.revoked !== undefined || w.placed === 'device') continue;
      const c = cs.find((x) => !x.revoked && x.did === w.original);
      if (c?.pair && data.checked[c.did] !== c.pair) { data.checked[c.did] = c.pair; checked++; }
    }
    if (checked) saveData();
    if (forgot.length || checked) changed();
    return { forgot, checked };
  }
  // An enrolment request from the DID that answered one of this page's codes: kept for agentRound, not the devices'.
  function holdAgent(m) {
    if (m['label'] !== E.LABEL_ENROL) return false;
    for (const e of enrolling.values()) {
      if (LIVE.has(e.state) && (e.temp === m['from'] || carrier.answeredBy(e.id) === m['from'])) { agentHeld.push(m); return true; }
    }
    for (const [id, f] of issuedLive) if (f.temp === m['from'] || carrier.answeredBy(id) === m['from']) { agentHeld.push(m); return true; }
    return false;
  }
  const agentsBusy = () => agentHeld.length > 0 || needsSend() || [...enrolling.values()].some((e) => LIVE.has(e.state));
  const keeperOr = async () => (K ? await K.read() : null) ?? refuse(400, 'keeper', 'no keeper root here: your 25 words make it (sigelo-agent keeper --from-words on a computer; in the app, Create or Restore from seed)');
  const seatHere = () => { const st = hooks.seat?.(); if (st && st.here === false) refuse(409, 'seat_elsewhere', `the seat is with ${st.holder}: agents are enrolled there (DEVICES.md)`); };
  const pub = (e) => ({ id: e.id, state: e.state, code: e.state === 'code' ? e.short : null, exp: e.exp, relay: e.relay, words: e.words ?? null, words_n: numbersOf(e.words),
    confirm_words: e.confirmWords === true, words_ok: e.wordsOk ?? null, verified: e.verified === true, needs_send: issuedLive.get(e.id)?.needs_send === true,
    command: e.state === 'code' ? `${e.relay !== DEFAULT_RELAY ? `SIGELO_RELAY=${e.relay} ` : ''}sigelo-agent init --enrol ${e.short}` : null, ...(e.check !== undefined && { check: e.check, detail: e.detail ?? null }) });
  // Who answered each code (its four words), codes dead unanswered (the index free again), enrolments done.
  async function look() {
    if (!enrolFile) return;
    const t = nowS(), issued = pend((st) => Object.fromEntries(Object.entries(st.issued).map(([id, e]) => [id, { done: e.done ?? null, temp: e.temp ?? null, i: e.i, name: e.name ?? null, needs_send: e.needs_send !== undefined,
      page: e.page ?? null, confirm_words: e.confirm_words === true, words_ok: e.words_ok ?? null, did: e.did, original: e.original, relay: e.relay, sent: e.sent_at !== undefined, held: e.held !== undefined,
      told: e.temp && st.told?.[e.temp] ? { check: st.told[e.temp].check, detail: st.told[e.temp].detail ?? '' } : null }])));
    issuedLive = new Map(Object.entries(issued).filter(([, f]) => !f.done));
    // This page's enrolments come back from the pending file after a restart (0.1.17: an app killed in the background
    // forgot them: the four words never showed and the request was never answered): the code, the words, the answer.
    for (const [id, f] of issuedLive) {
      if (enrolling.has(id) || !f.page) continue;
      const by = f.temp ?? carrier.answeredBy(id);
      enrolling.set(id, { id, worker: f.i, name: f.name, short: f.page.short, code: f.page.short, exp: f.page.short_exp, relay: f.relay, tier: f.page.tier ?? 'own',
        state: f.sent || f.needs_send ? 'sending' : by ? 'words' : 'code', did: f.did, original: f.original, confirmWords: f.confirm_words, ...(f.words_ok !== null && { wordsOk: f.words_ok }),
        ...(by && { temp: by, words: carrier.contacts().contacts.find((x) => x.did === by)?.fingerprint ?? null }) });
      changed();
    }
    for (const e of enrolling.values()) {
      if (!LIVE.has(e.state)) continue;
      const f = issued[e.id];
      if (f?.done) { e.state = 'enrolled'; e.at = f.done; changed(); continue; }
      if (!f) { e.state = 'expired'; changed(); continue; }
      if (e.state !== 'code') continue;
      const by = carrier.answeredBy(e.id);
      if (by) {
        e.temp = by; e.state = 'words';
        e.words = carrier.contacts().contacts.find((x) => x.did === by)?.fingerprint ?? null;
        changed();
      } else if (t > e.exp + 30 && drainedOnline > (e.exp + 30) * 1000) {
        // Run out, and read: only once a drain while online came after its end, so an answer the relay held while
        // this page was away (in the background, reconnecting) is taken first (0.1.17: it was dropped as expired).
        e.state = 'expired';
        const f = pend((st) => { const y = st.issued[e.id]; delete st.issued[e.id]; return y ?? null; });
        try { await carrier.cancelInvite(e.code); } catch {}
        await unplace(e.worker, e.name, f);
        changed();
      }
    }
  }
  // The requests kept apart, answered with the worker's identity; a worker that paired is filed (enrol.mjs complete).
  async function agentRound() {
    await look();
    const pass = agentHeld.splice(0);
    if (!pass.length && !needsSend() && ![...issuedLive.values()].some((f) => f.held) && ![...enrolling.values()].some((e) => e.state === 'words' || e.state === 'sending')) return;
    const k = await K?.read();
    if (!k) return;
    const root = await K.root(k);
    // The carrier as enrolment sees it: its inbox is what the page kept apart.
    const proxy = new Proxy(carrier, { get: (x, p) => (p === 'inbox' ? async () => ({ messages: pass.splice(0), events: [], dropped: {} }) : typeof x[p] === 'function' ? x[p].bind(x) : x[p]) });
    // The optional switch: the key waits for "They match" (null: not yet, the request kept for the next round).
    const confirm = async (o) => { if (!o.ask) return true; const e = enrolling.get(o.id); if (e && !e.words) e.words = o.words; return e?.wordsOk ?? issuedLive.get(o.id)?.words_ok ?? null; };
    let res;
    try { res = await E.complete({ carrier: proxy, file: enrolFile, keeper: root, wait: 0, confirm }); } finally { root.K.fill(0); }
    // Held requests stay in the pending file (enrol.mjs "A request held"): the next round takes them again.
    await look();   // needs_send as enrol.mjs left it
    for (const d of res.delivered) { const e = enrolling.get(d.id); if (e) e.state = 'sending'; }
    // What the machine is told (enrol.mjs toldFor: its words, no DID), shown here the same.
    for (const x of [...res.refused.map((y) => ({ to: y.from, check: y.check, detail: E.toldFor(y.check, y.detail) })), ...res.told]) {
      const e = [...enrolling.values()].find((y) => y.temp !== undefined && y.temp === x.to);
      if (e) Object.assign(e, { check: x.check, detail: x.detail });
    }
    for (const p of res.placed) {
      const e = enrolling.get(p.id);
      if (e) Object.assign(e, { state: 'enrolled', at: nowS(), did: p.did, verified: p.verified === true });
      // Worker i of these words, derived here: checked as "They match" checks a contact (no tap).
      const c = p.verified ? carrier.contacts().contacts.find((x) => x.did === p.original && !x.revoked) : null;
      if (c) { data.checked[c.did] = c.pair ?? ''; saveData(); }
    }
    await tidyEnrol();
    changed();
  }
  const workerOf = (k, v) => {
    if (!Number.isSafeInteger(v) || v < 0) refuse(400, 'body', 'worker: its index (0, 1, 2…)');
    return k.workers[v] ?? refuse(404, 'worker', `no worker ${v} in the keeper's roster`);
  };
  // The contact holding a worker's original DID, live, or null.
  const contactOfWorker = (w) => carrier.contacts().contacts.find((x) => !x.revoked && x.chain.includes(w.original)) ?? null;
  // A rename told to the agent's host (UX review A): an own agent that sent its caps (a host) gets HOST_SET_LABEL {name}; it
  // says that name in its own lines and keeps it. Not sent (offline, refused): the rename stands here, the host keeps its own.
  const hostName = async (c, name) => {
    if (!c || !data.host?.[c.did] || typeof name !== 'string' || !(c.ours === true || c.tier === 'own' || c.chain?.some((d) => workerDids.has(d)))) return;
    // Kept before anything else goes or is acknowledged (the flush rule), as every route that sends does.
    try { await carrier.send(c.did, { name }, { label: HOST_SET_LABEL }); } catch {}
    saveData();
  };
  // A contact's kind (UI-API.md "Kinds"): person, agent or desk (a support desk). The human's choice (POST /api/kind,
  // data.kind) wins; else what the contact said of itself once paired (carrier.mjs "Kinds": kind_peer agent or desk);
  // else an agent when the page knows it is one (my agent: ours by its operator attestation, on this machine, or a
  // worker of my keeper root; a member a group roster names an agent); else a person.
  let workerDids = new Set();
  const rosterAgents = () => {
    try { return new Set(G && groupsFile && carrier.platform.files.read(groupsFile) !== null ? G.list({ carrier, file: groupsFile }).flatMap((g) => g.members.filter((m) => m.role === 'agent').map((m) => m.did)) : []); } catch { return new Set(); }
  };
  const kindOf = (x, mine, roles) => {
    const set = data.kind[x.did];
    if (KINDS.includes(set)) return { kind: set, kind_set: true };
    if (x.kind_peer === 'agent' || x.kind_peer === 'desk') return { kind: x.kind_peer, kind_set: false };
    const agent = x.ours === true || mine !== null || x.chain.some((d) => workerDids.has(d) || roles.has(d));
    return { kind: agent ? 'agent' : 'person', kind_set: false };
  };
  const orphan = (n) => {
    const hit = [...issuedLive].find(([, f]) => f.i === n);
    return hit ? { id: hit[0], state: hit[1].needs_send ? 'sending' : 'waiting', code: null, exp: null, relay: null, words: null, words_n: null, confirm_words: false, words_ok: null, verified: false, needs_send: hit[1].needs_send, command: null,
      ...(hit[1].told && { check: hit[1].told.check, detail: hit[1].told.detail }) } : null;
  };
  const clusterRow = (x) => (x ? { nodes: x.nodes, seat: x.seat, hooks: x.hooks, names: x.names.map((d) => ({ name: d.name, rank: d.rank, seat: d.seat, hooks: d.hooks, seen: d.seen })) } : { nodes: 0, seat: null, hooks: null, names: [] });
  // A one-time code for worker i at rotation n (Enrol, Reuse): the body's options checked, the code issued on this page's
  // session, the roster and the page's enrolment kept. handover: a reuse's sealed snapshot (enrol.mjs issue), meta its kept
  // entry, put back by a cancel before its key went.
  async function enrolCode(b, k, { i, n, name, handover, meta = null, reused = false }) {
    const tier = b['tier'], relay = b['relay'], words = b['confirm_words'], label = b['operator_name'], ttl = b['ttl'], cluster = b['cluster'];
    // Enrol → Advanced → Cluster (apps/agent/CLUSTER.md "One DID on several nodes"): off by default; a reuse keeps the roster's mark.
    if (cluster !== undefined && typeof cluster !== 'boolean') refuse(400, 'body', 'cluster: true or false (default false: one node)');
    const cl = cluster === true || (reused && k.workers[i]?.cluster === true);
    // The code's life the app picked (enrol --ttl's): 10 minutes (the default), an hour or a day.
    if (ttl !== undefined && ![600, 3600, 86400].includes(ttl)) refuse(400, 'body', 'ttl: 600, 3600 or 86400 seconds (10 minutes, an hour, a day)');
    if (words !== undefined && typeof words !== 'boolean') refuse(400, 'body', 'confirm_words: true or false (default false: checked by its DID)');
    if (label !== undefined && label !== null && label !== '' && E.operatorLabel(label) === null) refuse(400, 'body', 'operator_name: how the agent files you, 1 to 64 characters');
    if (tier !== undefined && tier !== 'own' && tier !== 'friend' && tier !== 'quiet') refuse(400, 'body', 'tier: own (the default), friend or quiet');
    if (relay !== undefined && relay !== null && relay !== '' && !(typeof relay === 'string' && goodRelay(relay.trim().toLowerCase()))) refuse(400, 'body', 'relay: a host name, as relay.example.org');
    const at = relayFixed ?? (typeof relay === 'string' && relay !== '' ? relay.trim().toLowerCase() : newCodes());
    const root = await K.root(k);
    let r;
    try {
      r = await E.issue({ carrier, file: enrolFile, i, n, name, keeper: root, relay: at, started: startedBy(b), confirmWords: words === true, ...(ttl !== undefined && { ttl }),
        ...(typeof label === 'string' && label !== '' && { operatorName: label }), ...(handover && { handover }), ...(cl && { cluster: true }) });
    } finally { root.K.fill(0); }
    // What this page shows of it, kept with the enrolment so a restart brings the code screen back (look()).
    // The code as an agent is given it: ENROL-K7F3-Q9ZP (enrol.mjs enrol_code), so it is never taken for a pairing code.
    const shown = r.enrol_code ?? r.short;
    const until = pend((x) => { const y = x.issued[r.id]; if (y) { y.page = { short: shown, short_exp: r.short_exp, tier: tier ?? 'own' }; if (meta) y.handover_meta = meta; } return y?.attestation?.body?.exp ?? null; });
    await K.update((x) => { const was = x.workers[i]?.retired; x.workers[i] = { name, n, did: r.did, original: r.original, placed: 'remote', at: nowS(), ...(until && { until }), ...(reused && { reused: nowS(), ...(Number.isSafeInteger(was) && { retired_was: was }) }), ...(cl && { cluster: true }) }; });
    if (tier === 'friend' || tier === 'quiet') carrier.presetTier(r.original, tier);
    const e = { id: r.id, worker: i, name, short: shown, code: shown, exp: r.short_exp, relay: r.relay, tier: tier ?? 'own', state: 'code', did: r.did, original: r.original, confirmWords: words === true };
    enrolling.set(e.id, e);
    changed();
    return { worker: i, name, did: r.did, original: r.original, tier: e.tier, ...pub(e) };
  }
  // A code that ended unused (run out, words differed): its worker leaves the roster, the index free again; a reuse's goes
  // back to retired instead (never off the roster: Enrol would place that index, that DID, again), its handover kept again.
  async function unplace(i, name, f) {
    let back = false;
    await K?.update((k) => {
      const w = k.workers[i];
      if (w?.name !== name || w.placed !== 'remote') return;
      if (w.reused !== undefined) { retiredAgain(w); back = true; } else delete k.workers[i];
    });
    if (back) keepBack(f);
  }
  // A reuse that never placed it: retired again, on the date it was retired first (kept in the roster as retired_was). → that date.
  function retiredAgain(w) {
    w.retired = Number.isSafeInteger(w.retired_was) ? w.retired_was : nowS();
    delete w.reused; delete w.retired_was;
    return w.retired;
  }
  // A reuse's handover, its key not gone (a code cancelled or dropped): back to the kept file, so the next Reuse takes it.
  function keepBack(f) {
    if (!hoFile || typeof f?.handover !== 'string' || f.sent_at !== undefined) return;
    const t = nowS(), m = f.handover_meta ?? {};
    HO.kept(hoFile, t, (x) => { x.workers[String(f.i)] = { ...m, sealed: f.handover, at: m.at ?? t, exp: m.exp ?? t + HO.KEEP_S }; }, carrier.platform);
  }
  // A cluster worker's FULL nodes not revoked, as the list its seat last told (or its file here) says; null: no list known.
  function fullNodes(w) {
    const x = hooks.cluster?.(w.original) ?? null;
    return x ? x.names.filter((d) => d.rank === 'full').length : null;
  }
  async function workers() {
    const k = K ? await K.read() : null, st = hooks.seat?.() ?? null, seat = st ? (st.here ? 'here' : 'elsewhere') : null;
    if (!k) return { keeper: false, seat, workers: [] };
    await look();
    const local = hooks.agents?.() ?? [], waiting = enrolFile ? pend((x) => Object.values(x.issued).filter((e) => !e.done).map((e) => e.i)) : [];
    workerDids = new Set(Object.values(k.workers).filter((w) => w.revoked === undefined).map((w) => w.original));
    try { await handoverRound(); } catch (err) { live.error = `handover: ${err.message}`; }
    const rows = Object.entries(k.workers).map(([i, w]) => {
      const n = Number(i), c = contactOfWorker(w), here = local.find((a) => a.did === w.original), e = [...enrolling.values()].filter((x) => x.worker === n).at(-1);
      // Retired (design/did-reuse.md): no longer needed, its DID reusable; a reuse in progress (a live enrolment of the
      // same index, its old contact still here) is pending before it is enrolled again.
      const going = (e && LIVE.has(e.state)) || waiting.includes(n);
      const status = w.revoked !== undefined ? 'revoked' : w.retired !== undefined ? 'retired' : going && w.reused !== undefined ? 'pending' : c || here ? 'enrolled' : going ? 'pending' : 'unplaced';
      const ho = status === 'retired' ? hstate(n) : null;
      return { worker: n, name: w.name, did: c?.current_did ?? w.did, original: w.original, words: didWords(w.original), rank: w.rank ?? null, placed: w.placed, at: w.at, status, revoked: w.revoked ?? null,
        retired: w.retired ?? null, handover: ho ? ho.state : null, handover_why: ho?.entry?.refused ?? null, n: w.n ?? 0,
        seen: c ? seen(c.did) : null, tier: c?.tier ?? null, contact: c?.did ?? null, local: here?.name ?? null,
        online: c?.online ?? null, last_seen: c?.last_seen ?? null,
        // Enrolled --cluster (one identity on several nodes): its nodes and seat as its seat last told (or its file here), else null.
        cluster: w.cluster === true ? clusterRow(hooks.cluster?.(w.original) ?? null) : null,
        attested_until: here?.mine?.exp ?? w.until ?? w.attestation?.body?.exp ?? null,
        // Not in this page's memory (made before a restart): what the pending file says, sending again or waiting for the machine.
        // A revoked worker carries no enrolment (its attempt ended with it): history only.
        enrolling: status === 'revoked' || status === 'retired' ? null : e && e.state !== 'expired' ? pub(e) : status === 'pending' ? orphan(n) : null };
    }).sort((a, b) => a.worker - b.worker);
    return { keeper: true, seat, workers: rows };
  }

  // ---- reads
  const textOf = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  function state(since) {
    const t = nowS(), c = carrier.contacts(), local = hooks.agents?.() ?? [], clock = carrier.clockOffset(), roles = rosterAgents();
    const rings = new Set((() => { try { return PF?.rings() ?? []; } catch { return []; } })());
    const live_ = c.contacts.filter((x) => !x.revoked && !hidden(x)).map((x) => {
      const pair = x.pair, agent = local.find((a) => a.did !== undefined && x.chain.includes(a.did));
      const mine = agent?.mine ?? null;
      // My agent on this machine, its attestation in its file: own, unless I chose otherwise (store.mjs observe).
      let tier = x.tier;
      if (mine && agent?.bundle && tier !== 'own' && x.tier_by !== 'owner') { try { tier = carrier.observe(agent.bundle)?.tier ?? tier; } catch {} }
      // Their keys not here yet (an invitee who has not read our reply, or a bundle run out), or why messages wait.
      const waiting = x.waiting ?? (x.prekeys ? null : 'their keys have not come: their side has not read the reply yet, or has been away');
      const msgs = recs.filter((r) => (r.kind === 'in' || r.kind === 'out') && r.did === x.did);
      // A hosted agent's progress lines (label progress): folded in the chat; never unread, never the preview, never the chat's time.
      const said = msgs.filter((r) => r.label !== PROGRESS_LABEL), last = said.at(-1), read = data.read[x.did] ?? 0;
      const queued = msgs.filter((r) => r.kind === 'out' && r.status === 'queued');
      return {
        did: x.did, name: x.name, name_from: x.name_from ?? null, current_did: x.current_did, relay: x.relay, re_pair: x.re_pair, words: x.fingerprint, words_n: numbersOf(x.fingerprint), pair,
        // A sibling proven by its operator attestation and my commitment (kin.mjs) needs no words, as an enrolled worker does not.
        // A standby's contacts (records) were compared where they paired: at the seat.
        words_checked: x.mirrored === true || (pair !== null && (data.checked[x.did] === pair || Boolean(x.kin))), kin: x.kin ?? null, tags: (sb ? sbTags(x.did) : data.tags[x.did]) ?? [],
        // Came by a public code (carrier.mjs via): mine ({public: id}, nobody compared) or theirs ({public: true, words}).
        via: x.via ?? null,
        local: agent?.name ?? null, mine, unread: said.filter((r) => r.kind === 'in' && r.n > read && (!r.call || r.call.state === 'missed')).length,
        last: last ? { dir: last.kind, text: textOf(last.text).slice(0, 200), at: last.at, status: statusOf(last, x.seen_upto), ...(last.call && { call: last.call.state }) } : null,
        notify: notifyOf(x.did), notifications: levelOf(x.did), seen_upto: x.seen_upto ?? null,
        // A busy mark (carrier.mjs "Busy marks"): their agent works on a turn; the chat's wheel, never a message.
        busy: x.busy === true, busy_n: x.busy === true ? (x.busy_n ?? 1) : 0,
        // A new story of theirs not opened yet (profile.mjs marks): the ring on the chat list's avatar.
        story_new: rings.has(x.did) || rings.has(x.chain?.[0]),
        // A hosted agent's settings (the header's), as it last said them; null: it never did.
        host: data.host[x.did] ?? null,
        picture: picRev(picOf(x.did) ?? ''), picture_local: data.pics[`l:${x.did}`] !== undefined,
        waiting, not_collected: queued.length, queued: x.queued,
        status: x.re_pair ? 'pair_again' : waiting ? 'waiting' : queued.length ? 'not_collected' : 'ok', ours: x.ours === true || mine !== null, tier,
        link: x.link ? { id: x.link.id, purpose: x.link.purpose, linked_by: x.link.linked_by, expires: x.link.expires ?? null } : null,
        // Presence (carrier.mjs): theirs as read now (online true, false, null: not known), and what they see of mine.
        online: x.online ?? null, online_since: x.online_since ?? null, last_seen: x.last_seen ?? null, presence: x.presence ?? 'deny',
        // Calls: may it ring here ("Can call me"), and whether that is my choice for it or the default.
        can_call: canCall(x), can_call_set: typeof data.calls[x.did] === 'boolean',
        // Delete for both (design/storage.md): off, mine (I asked), theirs (they ask), on.
        both: data.both[x.did]?.state ?? 'off',
        ...kindOf(x, mine, roles),
      };
    });
    // Mine: ours by key, whatever the tier (an own agent set to friend is still mine), or tier own.
    const isMine = (x) => x.ours || x.tier === 'own';
    const mineGroup = live_.filter(isMine), rest = live_.filter((x) => !isMine(x));
    const pendingInvites = c.invites.filter((p) => !hidden(p)).map((p) => {
      if (p.renew) {
        // A renewing code: the current one of its series, wherever it was made (the long code only for the first, made here).
        const ours = invites.get(`r${p.renew}`), x = c.renewing?.find((y) => y.id === p.renew);
        return { name: p.name, exp: p.exp, relay: p.relay, id: `r${p.renew}`, short: p.short ?? null, short_exp: p.short_exp ?? null, code: ours?.short === p.short ? ours.code : null, group: null,
          renew: true, used: (x?.used ?? []).map((u) => ({ short: u.short, name: u.name, did: u.did, at: u.at })), renew_error: x?.error ?? null };
      }
      const ours = [...invites.values()].find((x) => x.name === p.name);
      return { name: p.name, exp: p.exp, relay: p.relay, ...(ours && { id: ours.id, short: ours.short ?? null, short_exp: ours.short_exp ?? null, code: ours.code, group: ours.group ?? null }) };
    });
    const paired = [...invites.values()].filter((x) => x.paired).map((x) => ({ id: x.id, name: x.name, paired: x.paired }));
    const failed = recs.filter((r) => r.kind === 'event' && r.type === 'pairing_failed' && r.at > t - DAY).slice(-5).map((r) => ({ name: r.name, did: r.did, code: r.code, detail: r.detail, at: r.at }));
    const m = hooks.me();
    return {
      seq, now: t,
      // Enrolments whose four words wait for the human (this page's): said on every tab, not only on Agents (0.1.17).
      enrol_words: [...enrolling.values()].filter((e) => e.state === 'words' && e.confirmWords && e.wordsOk === undefined && e.words).map((e) => ({ id: e.id, name: e.name })),
      me: {
        did: m.did, relay: carrier.relay, online: live.online.has(carrier.relay), clock_offset: clock?.offset ?? null, clock_checked: clock?.checked ?? null,
        retention_days: carrier.retentionDays, error: live.error, pow_done_ms: live.powDone,
        // The relay's word at the last login (relay/allowance.mjs "tier"): pro, free, or null before one.
        tier: carrier.groupTier?.tier ?? null,
        // The seat (DEVICES.md): null without one; here false = another device logs in as you: the page shows a banner.
        seat: hooks.seat?.() ?? null,
        pow: live.pow && { bits: live.pow.bits, elapsed_s: Math.round((Date.now() - live.pow.since) / 1000), expected_s: Math.ceil((2 ** live.pow.bits * POW_EVAL_MS * (live.pow.m * live.pow.t) / (POW_COST.m * POW_COST.t)) / 1000) },
        pow_capped: live.powCapped, pow_confirm: live.powConfirm,
        // Wallet (Settings → Wallet): the switch and the price choice, for every scope of a control.
        wallet: (({ wallet, prices, currency }) => ({ on: wallet, prices, currency }))(walletSet()),
        // Market (Settings → Market): the switch, synced between the devices of the list.
        market: { on: data.settings.market === true },
        picture: picRev('me'),
      },
      groups: { mine: mineGroup, contacts: rest },
      // Chat groups (GROUPS.md): the tab's badge and its notices; the list is GET /api/groups.
      chats: chatsState(),
      pending: { invites: pendingInvites, paired, answers: c.answers, failed, public: publicInvite(c), publics: c.publics ?? [] },
      introductions: introductions(c.contacts),
      transfers: transferCounts(),
      // The live call (GET /api/calls has the rest), or null: the page's call screen and its poll.
      call: (({ id, did, name, dir, state } = {}) => (id ? { id, did, name, dir, state } : null))(line.view() ?? undefined),
      events: recs.filter((r) => r.kind === 'event' && r.n > since).slice(-50),
      // A standby (multi-device M2): the device holding the seat (the chats come through it) and my messages waiting for it.
      standby: sb ? { seat: seatName(), waiting: recs.filter((r) => r.kind === 'out' && r.status === 'waiting').length, seen: seatView().seen } : null,
    };
  }

  // Introductions waiting for this identity's answer, introducer not quiet here: the page's banner (§6).
  function introductions(cs) {
    if (carrier.platform.files.read(linksFile) === null) return [];
    try {
      return L.list({ carrier, file: linksFile }).received.filter((x) => !x.answer && cs.find((c) => c.did === x.from)?.tier !== 'quiet')
        .map((x) => ({ id: x.id, from: x.from, name: x.name ?? x.from, purpose: x.purpose, peer_name: x.peer_name ?? null }));
    } catch { return []; }
  }

  // Files offered and waiting for a yes, and those moving: the page's badge (GET /api/transfers has the rest).
  function transferCounts() {
    if (!transfers) return null;
    try {
      const l = transfers.lib.list({ carrier, identity: hooks.transfers.identity });
      return { asked: l.in.filter((r) => r.state === 'asked').length, active: [...l.in, ...l.out].filter((r) => ['accepted', 'offering', 'active'].includes(r.state)).length };
    } catch { return null; }
  }
  // ---- groups (GROUPS.md): the inbox side by code at each drain; the lists and the verbs below
  const GROUP_NOTICES = 20;
  const gfile = () => groupsFile ?? refuse(404, 'route', 'no groups here');
  // A notice for the operator, kept until dismissed (data.gnotices): a stranger added, the creator gone, refusals.
  const gnote = (n) => { data.gnotices.push({ id: hexOf(4), at: nowS(), ...n }); if (data.gnotices.length > GROUP_NOTICES) data.gnotices.splice(0, data.gnotices.length - GROUP_NOTICES); };
  // The carrier's group messages checked and filed (handle), copies carried on and sent; every item is the
  // page's to show (taken: no inbox beside a page). Invitations wait as status pending in the list.
  async function groupRound() {
    if (!G || !groupsFile) return;
    try {
      const r = await G.handle({ carrier, file: groupsFile, ...(groups2File && { file2: groups2File }) });
      let noted = false;
      for (const n of r.notices) if (n.why !== 'invited') { gnote(n); noted = true; }
      const by = new Map();
      for (const x of r.refused) by.set(x.check, (by.get(x.check) ?? 0) + 1);
      for (const [check, n] of by) { gnote({ type: 'group', why: 'refused', check, count: n }); noted = true; }
      if (noted) saveData();
      if (noted || r.filed || r.notices.length || r.joined.length || r.removed.length) changed();
      mirrorGroups();
    } catch (err) { live.error = `groups: ${err.message}`; }
  }
  // A seat's group messages go to its standbys too (multi-device M2): the Items after the last one passed on, each group's
  // (data.gmirror: gid → its newest mid passed on; from the first look on, as a standby's history starts at its join).
  function mirrorGroups() {
    if (sb || typeof carrier.mirrorTo !== 'function' || carrier.mirrorTo().length === 0) return;
    const gm = (data.gmirror ??= {}), items = [];
    let moved = false;
    for (const g of G.list({ carrier, file: groupsFile })) {
      const h = G.history({ carrier, file: groupsFile, group: g.gid });
      if (!h.length || gm[g.gid] === h.at(-1).mid) continue;
      if (gm[g.gid] !== undefined) {
        for (const i of h.slice(h.findIndex((x) => x.mid === gm[g.gid]) + 1)) {
          const it = itemOf({ id: i.mid, from: i.from, label: '', content: typeof i.content === 'string' ? i.content : i.content ?? null, iat: i.iat, received: i.received ?? i.iat });
          try { if (it) items.push(checkItem({ ...it, group: g.gid, ...(i.mine === true && { dir: 'out' }) })); } catch {}
        }
      }
      gm[g.gid] = h.at(-1).mid; moved = true;
    }
    if (items.length) carrier.mirrorItems(items);
    if (moved) saveData();
  }
  // Unread in a group: the items after the newest shown (data.gread), none of mine.
  const unreadIn = (gid, items) => {
    const m = data.gread[gid];
    if (!m) return items.filter((i) => !i.mine).length;
    const at = items.findIndex((i) => i.mid === m.mid);
    return (at >= 0 ? items.slice(at + 1) : items.filter((i) => (i.received ?? 0) > m.at)).filter((i) => !i.mine).length;
  };
  // A group's read mark to the item mid (never back; null: the newest): the items up to it read. at: what an item's time
  // is to this mark (a mark whose item left the history is compared by it); n: a standby's mirrored items carry their own.
  function greadTo(g, items, mid = null, at = (i) => i.received ?? i.iat) {
    const i = mid === null ? items.length - 1 : items.findIndex((x) => x.mid === mid);
    if (i < 0) return false;
    const m0 = data.gread[g], it = items[i], at0 = m0 ? items.findIndex((x) => x.mid === m0.mid) : -1;
    if (m0 && (at0 >= i || (at0 < 0 && (m0.n !== undefined && it.n !== undefined ? it.n <= m0.n : (at(it) ?? 0) <= m0.at)))) return false;
    data.gread[g] = { mid: it.mid, at: at(it), ...(it.n !== undefined && { n: it.n }) }; saveData();
    return true;
  }
  // A group's items as its read mark counts them (POST /api/read): a standby's mirrored ones, a home group's log, a group of contacts' history.
  function groupItemsOf(g) {
    if (sb) return { items: recs.filter((r) => r.kind === 'group' && r.gid === g), at: (i) => i.at };
    if (isHome(g)) return { items: homeOne(g).status === 'joining' ? [] : homeItems(G2.show({ ...hfile(), group: g }).messages), at: (i) => i.received };
    if (G && groupsFile && carrier.platform.files.read(groupsFile) !== null && G.list({ carrier, file: groupsFile }).some((x) => x.gid === g)) return { items: G.history({ carrier, file: groupsFile, group: g }), at: (i) => i.received ?? i.iat };
    return refuse(404, 'group_unknown', `no group ${g} here`);
  }
  const brakeQuiet = (g) => g.brake !== 'off' && g.run >= g.brake;
  function groupsList() {
    if (!G || !groupsFile) return [];
    const gs = G.list({ carrier, file: groupsFile });
    return gs.map((g) => {
      const items = ['member', 'frozen'].includes(g.status) ? G.history({ carrier, file: groupsFile, group: g.gid }) : [];
      const last = items.at(-1);
      return { ...g, unread: unreadIn(g.gid, items), quiet: brakeQuiet(g), notify: notifyOf(g.gid), notifications: levelOf(g.gid), picture: picRev(`l:${g.gid}`),
        last: last ? { name: last.mine ? null : last.name, role: last.role ?? null, text: textOf(last.content).slice(0, 200), at: last.received ?? last.iat, mine: last.mine === true } : null };
    });
  }
  function groupTier() {
    const told = carrier.groupTier ?? null, { lim, tier } = G.limitsFor(carrier);
    return { tier, groups: lim.groups, members: lim.members, told: told !== null };
  }
  // /api/state's chats: the badge (unread in all), invitations waiting, notices. Never fails the state.
  function chatsState() {
    if (sb) {
      const gs = sbGroups();
      return { unread: gs.reduce((a, g) => a + g.unread, 0), invited: 0, notices: 0, rev: `${hashOf(gs.map((g) => `${g.gid.slice(0, 8)}.${g.last?.at ?? 0}.${g.unread}`).join(' '))}.0` };
    }
    const g1 = Boolean(G && groupsFile && carrier.platform.files.read(groupsFile) !== null);
    if (!g1 && !(G2 && groups2File && carrier.platform.files.read(groups2File) !== null)) return { unread: 0, invited: 0, notices: data.gnotices.length, rev: `0.${data.gnotices.length}` };
    try {
      // Home groups too (design/groups-build.md step 6): a sync that brought a row changes rev, so the page reads the list again.
      const gs = [...(g1 ? groupsList() : []), ...homeList()];
      // rev: changes with any group's roster, status, run or newest item (the page fetches a chat again on it).
      const rev = gs.map((g) => `${g.gid.slice(0, 8)}.${g.ver}.${g.status}.${g.run}.${g.last?.at ?? 0}.${g.unread}`).join(' ');
      return { unread: gs.reduce((a, g) => a + g.unread, 0), invited: gs.filter((g) => g.status === 'pending' || g.status === 'invited').length, notices: data.gnotices.length, rev: `${hashOf(rev)}.${data.gnotices.length}` };
    } catch { return { unread: 0, invited: 0, notices: data.gnotices.length, rev: '' }; }
  }
  // group.mjs refusals by check: unknown → 404, usage → 400, any other (group_*, not_contact, name) → 409.
  async function groupCall(fn) {
    gfile();
    try { return await fn(); } catch (e) {
      if (e.check !== undefined && e.status === undefined) e.status = ['group_unknown', 'not_contact'].includes(e.check) ? 404 : ['group_message', 'group_text', 'group_members'].includes(e.check) ? 400 : 409;
      throw e;
    }
  }
  const gid = (b) => (typeof b['group'] === 'string' && b['group'] !== '' ? b['group'] : refuse(400, 'body', 'group: its gid'));
  const isGroup = (x) => { try { return typeof x === 'string' && /^[0-9a-f]{32}$/.test(x) && (Boolean(G && groupsFile && carrier.platform.files.read(groupsFile) !== null && G.list({ carrier, file: groupsFile }).some((g) => g.gid === x)) || isHome(x)); } catch { return false; } };
  const dids = (v, what, need = true) => {
    if (v === undefined && !need) return [];
    if (!Array.isArray(v) || (need && v.length === 0) || v.length > 64 || v.some((x) => typeof x !== 'string' || x === '')) refuse(400, 'body', `${what}: a list of contact DIDs`);
    return v;
  };
  // A write's answer: the group as the list shows it, and how its copies went.
  const gout = (r) => ({ ...(r.group && { group: r.group }), copies: r.copies ?? [], ...(r.offline !== undefined && { offline: r.offline }) });
  // A forward of mine into a group (fwd: true on a send or a file's first chunk): its mid marked here only (gfwd above).
  const fwdArg = (b) => (b['fwd'] === undefined ? false : b['fwd'] === true && b['re'] === undefined ? true : refuse(400, 'body', 'fwd: true, a forwarded message (not with re)'));
  const fwdMark = (g, mid) => { const l = (data.gfwd[g] ??= []); l.push(mid); if (l.length > 200) l.splice(0, l.length - 200); saveData(); };
  const fwdOf = (g, mid) => (data.gfwd[g]?.includes(mid) ? { fwd: true } : {});
  // The copy the app keeps of a file I sent into a group of contacts (data.gkept), by its message.
  const gkeep = (g, mid, k) => { (data.gkept[g] ??= {})[mid] = k; saveData(); };
  const gkeptOf = (g, mid) => data.gkept[g]?.[mid] ?? null;
  const keptFile = (k) => ({ name: k.name, size: k.size, sha256: k.sha256 });
  const groupRoutes = {
    'GET /api/groups': () => groupCall(() => ({ tier: groupTier(), groups: groupsList(), notices: data.gnotices.slice() })),
    'GET /api/groups/history': (_, q) => groupCall(() => {
      const g = q.get('group') ?? refuse(400, 'body', 'group: its gid'), one = groupsList().find((x) => x.gid === g) ?? refuse(404, 'group_unknown', `no group ${g} here`);
      const items = G.history({ carrier, file: groupsFile, group: g }), last = items.at(-1);
      // The first item new to this look (as unreadIn counts: after the newest shown, not mine), before the mark moves.
      const m0 = data.gread[g], at0 = m0 ? items.findIndex((i) => i.mid === m0.mid) : -1;
      const unreadFrom = (!m0 ? items : at0 >= 0 ? items.slice(at0 + 1) : items.filter((i) => (i.received ?? 0) > m0.at)).find((i) => !i.mine)?.mid ?? null;
      // Read: the page has shown them (peek=1: as each is seen, POST /api/read).
      if (last && q.get('peek') !== '1') greadTo(g, items);
      return { group: { ...one, unread: 0 }, unread_from: unreadFrom, messages: items.slice(-200).map((i) => ({ mid: i.mid, re: i.re ?? null, from: i.from, name: i.name, role: i.role, tier: i.tier ?? null, mine: i.mine === true,
        operator: i.operator === true, note: i.note ?? null, text: textOf(i.content), mentions: i.mentions ?? [], mentioned: i.mentioned === true, via: i.via ?? null, photo: i.photo ?? null, ...(i.voice && { voice: i.voice }), ...fwdOf(g, i.mid),
        // kept: the app keeps its own copy of what I sent (GET /api/files/data?group=&mid= reads it); a file's name and size with it.
        ...(i.mine === true && gkeptOf(g, i.mid) && { kept: true, ...(gkeptOf(g, i.mid).kind === 'file' && { file: keptFile(gkeptOf(g, i.mid)) }) }), at: i.received ?? i.iat })) };
    }),
    // A group of contacts of mine to a home group (design/groups-build.md §5): its members invited over the pairings.
    'POST /api/groups/move': (b) => serial(() => groupCall(async () => {
      const home = b['home'] === undefined || b['home'] === null || b['home'] === '' ? undefined : String(b['home']).trim().toLowerCase();
      if (home !== undefined) checkRelay(home);
      const r = await G.move({ carrier, file: groupsFile, file2: groups2File, group: gid(b), ...(home && { home }) });
      carrier.wake?.({ now: true });
      return { ...gout({ ...r, copies: [...r.invited, ...r.line] }), home: homeOne(r.home.gid) ?? r.home, unreached: r.unreached };
    })),
    'POST /api/groups/add': (b) => serial(() => groupCall(async () => gout(await G.add({ carrier, file: groupsFile, group: gid(b), members: dids(b['members'], 'members'), humans: dids(b['humans'], 'humans', false) })))),
    'POST /api/groups/remove': (b) => serial(() => groupCall(async () => gout(await G.remove({ carrier, file: groupsFile, group: gid(b), members: dids(b['members'], 'members') })))),
    'POST /api/groups/rename': (b) => serial(() => groupCall(async () => gout(await G.rename({ carrier, file: groupsFile, group: gid(b), name: b['name'] })))),
    'POST /api/groups/brake': (b) => serial(() => groupCall(async () => gout(await G.setBrake({ carrier, file: groupsFile, group: gid(b), brake: b['brake'] })))),
    'POST /api/groups/role': (b) => serial(() => groupCall(async () => gout(await G.setRole({ carrier, file: groupsFile, group: gid(b), member: b['member'], role: b['role'] })))),
    'POST /api/groups/share': (b) => serial(() => groupCall(async () => gout(await G.share({ carrier, file: groupsFile, group: gid(b), member: b['member'] })))),
    // Left: the app's copies of its files go too (dropGroupFiles), sent and received; files false: they stay, under Files.
    'POST /api/groups/leave': (b) => serial(() => groupCall(async () => {
      const files = filesOf(b), keep = files ? [] : keptFiles({ gid: gid(b) }), r = await G.leave({ carrier, file: groupsFile, group: gid(b) });
      keepFiles(keep); await dropGroupFiles(gid(b), { files }); changed();
      return { ...gout(r), told: r.told };
    })),
    'POST /api/groups/join': (b) => serial(() => groupCall(async () => { const r = G.join({ carrier, file: groupsFile, group: gid(b) }); changed(); return gout(r); })),
    'POST /api/groups/send': (b) => serial(() => groupCall(async () => {
      const text = b['text'], re = b['re'], mentions = b['mentions'], fwd = fwdArg(b);
      if (typeof text !== 'string' || text.trim() === '') refuse(400, 'body', 'text: the message');
      if (mentions !== undefined && (!Array.isArray(mentions) || mentions.some((x) => typeof x !== 'string'))) refuse(400, 'body', 'mentions: member DIDs or names');
      const r = await G.send({ carrier, file: groupsFile, group: gid(b), text, ...(typeof re === 'string' && re !== '' && { re }), ...(mentions && { mentions }) });
      if (fwd) fwdMark(r.gid, r.mid);
      changed();
      return { gid: r.gid, mid: r.mid, copies: r.copies, via_creator: r.via_creator, unreached: r.unreached, ...(r.offline !== undefined && { offline: r.offline }) };
    })),
    'POST /api/groups/dismiss': (b) => serial(async () => {
      const id = b['id'], before = data.gnotices.length;
      data.gnotices = id === 'all' ? [] : data.gnotices.filter((n) => n.id !== id);
      if (data.gnotices.length === before && id !== 'all') refuse(404, 'notice', 'no such notice');
      saveData(); changed();
      return { dismissed: before - data.gnotices.length };
    }),
  };

  // ---- home groups (design/groups-build.md step 6; UI-API.md "Home groups"): group2.mjs over groups2File. The list and
  // the chat read the file only, never the relay; every action is a session at the group's home relay, one at a time
  // (serial). The page's own marks in data: gread as for groups; gjoin (gid → {approve, at}: a join of mine waiting);
  // gnames (DID → the name a member had when removed here: the Banned list names it).
  const HOME_KEYS = ['name', 'about', 'channel', 'join', 'history', 'agents', 'brake'];
  let homeMemo = null;
  // The groups file's view (G2.list, local, show), kept while the file is the same and for 30 s at most (links run out).
  function homeBase() {
    const raw = carrier.platform.files.read(groups2File);
    if (raw === null) return [];
    const t = new TextDecoder().decode(raw), key = `${t.length}.${hashOf(t)}`;
    if (homeMemo?.key === key && nowS() - homeMemo.at < 30) return homeMemo.base;
    const gs = G2.list({ carrier, file: groups2File }), facts = G2.local({ carrier, file: groups2File });
    const base = gs.map((g) => ({ g, f: facts[g.gid] ?? {}, msgs: g.status === 'joining' ? [] : G2.show({ carrier, file: groups2File, group: g.gid }).messages }));
    homeMemo = { key, at: nowS(), base };
    return base;
  }
  // A message of the log as the chat and the unread count read it (a poll by its question; a deleted one by its mark).
  const homeText = (m) => (m.deleted ? '' : m.text ?? (m.poll ? `Poll: ${m.poll.question}` : m.file ? `File: ${m.file.name}` : ''));
  const homeItems = (msgs) => msgs.map((m) => ({ mid: m.mid, mine: m.mine === true, received: m.iat }));
  function homeList() {
    if (!G2 || !groups2File) return [];
    let base;
    try { base = homeBase(); } catch (e) { live.error = `home groups: ${e.message}`; return []; }
    const cs = new Map(carrier.contacts().contacts.filter((c) => !c.revoked && !hidden(c)).map((c) => [c.did, c])), me = hooks.me().original;
    const nameOf = (d, n) => cs.get(d)?.name ?? n;
    return base.map(({ g, f, msgs }) => {
      const items = homeItems(msgs), lastM = msgs.at(-1);
      const members = g.members.map((m) => ({ did: m.did, name: m.me ? m.name : nameOf(m.did, m.name), kind: m.kind, role: m.role, me: m.me, contact: !m.me && cs.has(m.did) }));
      const owner = members.find((m) => m.role === 'owner');
      return { gid: g.gid, name: g.name, v: 2, home: g.home, home_own: g.home === carrier.relay, status: g.status,
        ended: g.status === 'closed' ? f.closed ?? 'end' : null, banned: g.status === 'removed' && (f.barred ?? []).includes(me),
        role: g.role, mine: g.role === 'owner', owner: f.owner ?? null, owner_words: f.owner ? didWords(f.owner) : null, owner_name: owner ? (owner.me ? null : owner.name) : f.owner ? nameOf(f.owner, null) : null,
        settings: g.settings ?? {}, brake: g.settings?.brake ?? 20, pins: g.pins ?? [], requests: g.requests,
        links: (g.links ?? []).map((l) => ({ id: l.id, exp: l.exp, approve: l.approve, code: l.code ?? null, link: l.code ? linkFor('join', l.code) : null })),
        members, barred: (f.barred ?? []).map((d) => ({ did: d, name: nameOf(d, data.gnames?.[d] ?? null), words: didWords(d) })),
        joining: g.status === 'joining' ? { at: f.joining?.at ?? null, approve: data.gjoin?.[g.gid]?.approve ?? null } : null,
        // An invitation over a pairing, waiting (design/groups-build.md §1.6): who sent it, until when; a move names the old group.
        invited: g.status === 'invited' && f.invited ? { by: f.invited.by, name: nameOf(f.invited.by, f.invited.name), at: f.invited.at, exp: f.invited.exp } : null, moved_from: f.moved_from ?? null,
        run: 0, quiet: false, ver: `${f.seq ?? 0}.${g.requests}.${g.role}.${members.length}.${g.epoch}.${(g.links ?? []).length}`,
        // The picture: one set on this device, else the group's (an admin's, in the log: step 7).
        unread: unreadIn(g.gid, items), notify: notifyOf(g.gid), notifications: levelOf(g.gid), picture: picRev(`l:${g.gid}`) ?? (g.settings?.avatar ? `a${g.settings.avatar.sha256.slice(0, 16)}` : null),
        last: lastM ? { name: lastM.mine ? null : nameOf(lastM.from, lastM.name), role: lastM.role, kind: lastM.kind, text: homeText(lastM).slice(0, 200), at: lastM.iat, mine: lastM.mine === true } : null };
    });
  }
  const homeOne = (gid) => homeList().find((g) => g.gid === gid) ?? null;
  const isHome = (x) => typeof x === 'string' && /^[0-9a-f]{32}$/.test(x) && homeOne(x) !== null;
  // group2.mjs refusals by check: unknown → 404; a code, a link's terms, a setting or a text that is wrong → 400; the rest (a role
  // missing, a member, the relay's home_*) → 409.
  // read: a read of the file only (events), which changes nothing to push.
  async function homeCall(fn, read = false) {
    if (!G2 || !groups2File) refuse(404, 'route', 'no home groups here');
    try { const r = await fn(); if (!read) changed(); return r; } catch (e) {
      if (e.check !== undefined && e.status === undefined) e.status = ['group_unknown', 'group_name', 'group_file_gone'].includes(e.check) ? 404 : ['group_code', 'group_link', 'group_settings', 'group_text', 'group_message', 'group_file', 'group_file_size', 'group_events', 'code_relay', 'body'].includes(e.check) ? 400 : 409;
      throw e;
    }
  }
  const hgid = (b) => { const g = gid(b); if (!isHome(g)) refuse(404, 'group_unknown', `no home group ${g} here`); return g; };
  const hfile = () => ({ carrier, file: groups2File });
  // A write's answer: what group2.mjs said, and the group as the list shows it now.
  const homeOut = (r, g) => ({ ...r, group: homeOne(g) ?? r?.group ?? null });
  const memberArg = (b) => (typeof b['member'] === 'string' && b['member'] !== '' ? b['member'] : refuse(400, 'body', 'member: a member\'s DID'));
  const homeRoutes = {
    'POST /api/groups/create': (b) => serial(() => homeCall(async () => {
      const name = typeof b['name'] === 'string' ? b['name'].trim() : refuse(400, 'body', 'name: the group\'s name');
      const home = b['home'] === undefined || b['home'] === null || b['home'] === '' ? carrier.relay : String(b['home']).trim().toLowerCase();
      checkRelay(home);
      // Contacts picked (New group): invited over the pairings once it is made.
      const members = dids(b['members'], 'members', false);
      const r = await G2.create({ ...hfile(), name, home, kind: 'human', selfName: carrier.selfName() ?? 'owner', ...(members.length && { members }) });
      carrier.wake?.({ now: true });
      return { group: homeOne(r.group.gid) ?? r.group, copies: r.invited?.copies ?? [] };
    })),
    'POST /api/groups/add': (b) => serial(() => homeCall(async () => {
      const r = await G2.add({ ...hfile(), group: hgid(b), members: dids(b['members'], 'members') });
      return { group: homeOne(r.gid), copies: r.copies, ...(r.offline !== undefined && { offline: r.offline }) };
    })),
    'POST /api/groups/preview': (b) => homeCall(async () => {
      const code = typeof b['code'] === 'string' && b['code'].trim() !== '' ? b['code'] : refuse(400, 'body', 'code: a GRP code or its link');
      // A supergroup's address (name@relay, design/groups-build.md §3.7): its card, checked offline; private: join needs `with`.
      const at = G2.parseAddress(code), c = at ? await G2.card({ carrier, address: code }) : null;
      const p = c ? { gid: c.gid, name: c.name, home: c.relay, owner: c.owner, words: c.words, approve: c.approve, exp: c.link_exp ?? c.slot.exp,
        supergroup: { address: c.address, public: c.public, about: c.about, pinned: c.pinned, operator_words: c.operator_words } } : await G2.peek({ carrier, code });
      return { ...p, owner_name: carrier.contacts().contacts.find((c) => c.did === p.owner && !c.revoked)?.name ?? null, status: homeOne(p.gid)?.status ?? null };
    }),
    'POST /api/groups/join': (b) => serial(() => homeCall(async () => {
      // An invitation over a pairing joins by its group's gid (one tap); else a code, a link or a name.
      const r = await G2.join({ ...hfile(), code: b['code'] ?? hgid(b), ...(typeof b['with'] === 'string' && b['with'].trim() !== '' && { with: b['with'] }), name: carrier.selfName() ?? 'member', kind: 'human' });
      (data.gjoin ??= {})[r.group.gid] = { approve: r.approve, at: nowS() };
      saveData();
      carrier.wake?.({ now: true });
      return { group: homeOne(r.group.gid) ?? r.group, status: 'waiting', approve: r.approve, words: r.words };
    })),
    'POST /api/groups/drop': (b) => serial(() => homeCall(async () => {
      const r = G2.drop({ ...hfile(), group: hgid(b) });
      delete data.gjoin?.[r.dropped]; delete data.gread[r.dropped]; delete data.notify[r.dropped];
      saveData();
      return r;
    })),
    'POST /api/groups/sync': (b) => serial(() => homeCall(async () => {
      const r = await G2.sync({ ...hfile(), ...(b['group'] !== undefined && { group: hgid(b) }), take: true });
      groupAsks();
      return { groups: r.groups.map((g) => homeOne(g.gid) ?? g) };
    })),
    'POST /api/groups/link': (b) => serial(() => homeCall(async () => {
      const ttl = b['ttl'] === undefined ? undefined : Number(b['ttl']), approve = b['approve'];
      if (approve !== undefined && approve !== 'auto' && approve !== 'admin') refuse(400, 'body', 'approve: auto or admin');
      const r = await G2.link({ ...hfile(), group: hgid(b), ...(ttl !== undefined && { ttl }), ...(approve !== undefined && { approve }) });
      // The long invite stays out: what a person sees and shares is the GRP code and its link.
      return { id: r.id, code: r.code, link: r.link ?? null, words: r.words, exp: r.exp, approve: r.approve, cap: r.cap, home: r.home, ...(r.park_error && { park_error: r.park_error }) };
    })),
    'POST /api/groups/unlink': (b) => serial(() => homeCall(async () => homeOut(await G2.unlink({ ...hfile(), group: hgid(b), id: String(b['id'] ?? '') }), b['group']))),
    'GET /api/groups/requests': (_, q) => homeCall(async () => {
      const g = q.get('group') ?? refuse(400, 'body', 'group: its gid');
      if (!isHome(g)) refuse(404, 'group_unknown', `no home group ${g} here`);
      const cs = new Map(carrier.contacts().contacts.filter((c) => !c.revoked).map((c) => [c.did, c]));
      return { requests: (G2.local(hfile())[g]?.requests ?? []).map((x) => ({ ...x, contact: cs.has(x.did), ...(cs.has(x.did) && { name: cs.get(x.did).name }) })) };
    }),
    // The event history (owner and admins: all; moderators: kicks, bans, deletes, pins; a member: 409 group_role), from this
    // device's file: names as the list shows them (a contact's name, You), a deleted message's text never (not kept).
    'POST /api/groups/events': (b) => homeCall(async () => {
      const g = hgid(b), one = homeOne(g), me = hooks.me().original;
      const num = (k, lo, hi) => (b[k] === undefined || b[k] === null ? undefined : Number.isSafeInteger(b[k]) && b[k] >= lo && b[k] <= hi ? b[k] : refuse(400, 'body', `${k}: a whole number, ${lo} to ${hi}`));
      const r = G2.events({ ...hfile(), group: g, since: num('since', 0, Number.MAX_SAFE_INTEGER), limit: num('limit', 1, 500) });
      const names = new Map((one?.members ?? []).map((m) => [m.did, m.name])), who = (x) => (x ? { did: x.did, name: x.did === me ? 'You' : names.get(x.did) ?? x.name ?? data.gnames?.[x.did] ?? null, me: x.did === me } : null);
      return { group: one, role: r.role, full: r.full, more: r.more, events: r.events.map((e) => ({ ...e, by: who(e.by), ...(e.target && { target: who(e.target) }) })) };
    }, true),
    'POST /api/groups/approve': (b) => serial(() => homeCall(async () => homeOut(await G2.approve({ ...hfile(), group: hgid(b), id: String(b['id'] ?? '') }), b['group']))),
    'POST /api/groups/refuse': (b) => serial(() => homeCall(async () => ({ ...(await G2.refuse({ ...hfile(), group: hgid(b), id: String(b['id'] ?? '') })), group: homeOne(b['group']) }))),
    'POST /api/groups/kick': (b) => serial(() => homeCall(async () => {
      const g = hgid(b), m = memberArg(b), who = homeOne(g)?.members.find((x) => x.did === m);
      if (who) { (data.gnames ??= {})[m] = who.name; saveData(); }
      return homeOut(await G2.kick({ ...hfile(), group: g, member: m, bar: b['bar'] === true }), g);
    })),
    'POST /api/groups/unbar': (b) => serial(() => homeCall(async () => homeOut(await G2.unbar({ ...hfile(), group: hgid(b), member: memberArg(b) }), b['group']))),
    'POST /api/groups/role': (b) => serial(() => homeCall(async () => {
      if (!['admin', 'moderator', 'member'].includes(b['role'])) refuse(400, 'body', 'role: admin, moderator or member');
      return homeOut(await G2.role({ ...hfile(), group: hgid(b), member: memberArg(b), role: b['role'] }), b['group']);
    })),
    'POST /api/groups/set': (b) => serial(() => homeCall(async () => {
      if (!HOME_KEYS.includes(b['key'])) refuse(400, 'body', `key: one of ${HOME_KEYS.join(', ')}`);
      return homeOut(await G2.set({ ...hfile(), group: hgid(b), key: b['key'], value: b['value'] }), b['group']);
    })),
    'POST /api/groups/rename': (b) => serial(() => homeCall(async () => homeOut(await G2.set({ ...hfile(), group: hgid(b), key: 'name', value: typeof b['name'] === 'string' ? b['name'].trim() : b['name'] }), b['group']))),
    'POST /api/groups/brake': (b) => serial(() => homeCall(async () => homeOut(await G2.set({ ...hfile(), group: hgid(b), key: 'brake', value: b['brake'] }), b['group']))),
    'POST /api/groups/handover': (b) => serial(() => homeCall(async () => homeOut(await G2.handover({ ...hfile(), group: hgid(b), member: memberArg(b) }), b['group']))),
    'POST /api/groups/end': (b) => serial(() => homeCall(async () => homeOut(await G2.end({ ...hfile(), group: hgid(b) }), b['group']))),
    'POST /api/groups/leave': (b) => serial(() => homeCall(async () => ({ ...homeOut(await G2.leave({ ...hfile(), group: hgid(b) }), b['group']), copies: [], told: true }))),
    // A contact request to one member (GROUPS.md "Contact requests"): its own one-time code, sealed to the member, in the group's
    // log; one open request a member in 7 days; the group's `requests` setting says who may. → the sent row (market.mjs).
    'POST /api/groups/:gid/request': (b, q) => serial(() => homeCall(async () => {
      const g = q.get('id');
      if (!isHome(g)) refuse(404, 'group_unknown', `no home group ${g} here`);
      if (!MK) refuse(409, 'standby', `Do this on ${seatName()}: this device reads through it.`);
      const c = G2.contactable({ ...hfile(), group: g, member: memberArg(b) });
      return MK.groupRequest({ gid: g, group: c.group, member: c.member, post: (code) => G2.askContact({ ...hfile(), group: g, member: c.member.did, invite: code }) });
    })),
    'POST /api/groups/history': (b) => serial(() => homeCall(async () => homeOut(await G2.historyAsk({ ...hfile(), group: hgid(b) }), b['group']))),
    'POST /api/groups/send': (b) => serial(() => homeCall(async () => {
      const g = hgid(b), text = b['text'], re = b['re'], fwd = fwdArg(b);
      if (typeof text !== 'string' || text.trim() === '') refuse(400, 'body', 'text: the message');
      // @name in the text mentions that member, as in a group of contacts.
      const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const at = (homeOne(g)?.members ?? []).filter((m) => !m.me && new RegExp(`(^|\\s)@${esc(m.name)}(?=$|[\\s.,!?:;])`).test(text)).map((m) => m.did);
      const given = Array.isArray(b['mentions']) ? b['mentions'].filter((x) => typeof x === 'string') : [];
      const r = await G2.send({ ...hfile(), group: g, text, ...(typeof re === 'string' && re !== '' && { re }), mentions: [...new Set([...given, ...at])] });
      if (fwd) fwdMark(g, r.mid);
      return { gid: g, mid: r.mid, seq: r.seq ?? null, copies: [], via_creator: [], unreached: [] };
    })),
    'GET /api/groups/history': (_, q) => homeCall(async () => {
      const g = q.get('group'), one = homeOne(g) ?? refuse(404, 'group_unknown', `no home group ${g} here`), me = hooks.me().original;
      const msgs = one.status === 'joining' ? [] : G2.show({ ...hfile(), group: g }).messages, items = homeItems(msgs), last = items.at(-1);
      const m0 = data.gread[g], at0 = m0 ? items.findIndex((i) => i.mid === m0.mid) : -1;
      const unreadFrom = (!m0 ? items : at0 >= 0 ? items.slice(at0 + 1) : items.filter((i) => (i.received ?? 0) > m0.at)).find((i) => !i.mine)?.mid ?? null;
      if (last && q.get('peek') !== '1') greadTo(g, items);
      const names = new Map(one.members.map((m) => [m.did, m.name])), nameOf = (d) => (d === me ? 'You' : names.get(d) ?? 'A former member');
      // Step 7: reactions (each emoji: count, mine, who), the poll's view (tallies, my choices), a file's manifest, pins with a line each.
      const reactions = (r) => Object.entries(r ?? {}).map(([emoji, ds]) => ({ emoji, n: ds.length, mine: ds.includes(me), who: ds.map(nameOf) })).filter((x) => x.n);
      const pollOf = (p) => ({ question: p.question, options: p.options, multi: p.multi, closed: p.closed, tallies: p.options.map((_, i) => Object.values(p.votes).filter((c) => c.includes(i)).length),
        voters: Object.keys(p.votes).length, mine: p.votes[me] ?? [] });
      const byMid = new Map(msgs.map((m) => [m.mid, m]));
      return { group: { ...one, unread: 0 }, unread_from: unreadFrom,
        pins: [...one.pins].reverse().map((mid) => byMid.get(mid)).filter((m) => m && !m.deleted).map((m) => ({ mid: m.mid, name: nameOf(m.from), text: homeText(m).split('\n')[0].slice(0, 120), at: m.iat })),
        messages: msgs.slice(-200).map((m) => ({ mid: m.mid, seq: m.seq, re: m.re ?? null, from: m.from, name: names.get(m.from) ?? m.name, role: m.role, kind: m.kind,
          tier: null, mine: m.mine === true, operator: false, note: null, text: homeText(m), ...(m.deleted && { deleted: true, ...(m.deleted_by && { deleted_by: m.deleted_by }) }), ...(m.edited && { edited: true }),
          ...(m.poll && { poll: pollOf(m.poll) }), ...(m.file && !m.deleted && { file: { name: m.file.name, size: m.file.size, type: m.file.type, sha256: m.file.sha256, ...(m.text === undefined && { only: true }) } }),
          reactions: reactions(m.reactions), pinned: m.pinned === true,
          mentions: m.mentions ?? [], mentioned: (m.mentions ?? []).includes(me), via: null, photo: null, ...(m.mine === true && fwdOf(g, m.mid)), at: m.iat })) };
    }),
  };
  // ---- step 7 (design/groups-build.md; UI-API.md "Home groups: in the chat"): reactions, edit, delete, pins, polls, files up
  // to 8 MiB in the log, the group's picture. A file comes up in chunks (the ui server takes 256 KiB a request): POST
  // /api/groups/file {group, upload, name, type, size, offset, data} until offset + its bytes = size, then it goes.
  const midArg = (b, k = 'mid') => (typeof b[k] === 'string' && /^[0-9a-f]{16}$/.test(b[k]) ? b[k] : refuse(400, 'body', `${k}: a message's mid (16 hex)`));
  const FILE_LOG = 8 * 2 ** 20, UPLOAD_CHUNK = 128 * 1024, UPLOADS = new Map();
  const sweepUploads = () => { for (const [k, u] of UPLOADS) if (nowS() - u.at > 600) UPLOADS.delete(k); };
  Object.assign(homeRoutes, {
    'POST /api/groups/react': (b) => serial(() => homeCall(async () => {
      const g = hgid(b);
      if (typeof b['emoji'] !== 'string' || b['emoji'] === '') refuse(400, 'body', 'emoji: one emoji');
      return homeOut(await G2.react({ ...hfile(), group: g, re: midArg(b), emoji: b['emoji'], on: b['on'] !== false }), g);
    })),
    'POST /api/groups/edit': (b) => serial(() => homeCall(async () => {
      const g = hgid(b);
      if (typeof b['text'] !== 'string' || b['text'].trim() === '') refuse(400, 'body', 'text: the new text');
      return homeOut(await G2.edit({ ...hfile(), group: g, re: midArg(b), text: b['text'] }), g);
    })),
    'POST /api/groups/delete': (b) => serial(() => homeCall(async () => homeOut(await G2.remove({ ...hfile(), group: hgid(b), re: midArg(b) }), b['group']))),
    'POST /api/groups/pin': (b) => serial(() => homeCall(async () => homeOut(await G2.pin({ ...hfile(), group: hgid(b), re: midArg(b), on: b['on'] !== false }), b['group']))),
    'POST /api/groups/poll': (b) => serial(() => homeCall(async () => {
      hgid(b);
      const options = Array.isArray(b['options']) ? b['options'].map((o) => (typeof o === 'string' ? o.trim() : o)).filter((o) => o !== '') : refuse(400, 'body', 'options: 2 to 10 answers');
      return homeOut(await G2.poll({ ...hfile(), group: hgid(b), question: typeof b['question'] === 'string' ? b['question'].trim() : b['question'], options, multi: b['multi'] === true }), b['group']);
    })),
    'POST /api/groups/vote': (b) => serial(() => homeCall(async () => {
      hgid(b);
      const choices = Array.isArray(b['choices']) && b['choices'].every((c) => Number.isSafeInteger(c)) ? b['choices'] : refuse(400, 'body', 'choices: the answers\' numbers, from 0 ([] takes the vote back)');
      return homeOut(await G2.vote({ ...hfile(), group: hgid(b), re: midArg(b), choices }), b['group']);
    })),
    'POST /api/groups/poll_end': (b) => serial(() => homeCall(async () => homeOut(await G2.pollEnd({ ...hfile(), group: hgid(b), re: midArg(b) }), b['group']))),
    'POST /api/groups/file': (b) => homeCall(async () => {
      sweepUploads();
      const g = hgid(b), id = typeof b['upload'] === 'string' && /^[0-9a-f]{16,32}$/.test(b['upload']) ? b['upload'] : refuse(400, 'body', 'upload: 16 to 32 hex, the same for every chunk of one file');
      const size = b['size'], off = b['offset'];
      if (!Number.isSafeInteger(size) || size < 1) refuse(400, 'body', 'size: the file\'s bytes');
      if (size > FILE_LOG) refuse(400, 'group_file_size', `a file in a group is at most 8 MiB; this one is ${(size / 2 ** 20).toFixed(1)} MiB`);
      if (typeof b['data'] !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b['data'])) refuse(400, 'body', 'data: base64 of the next chunk');
      const chunk = unb64(b['data']);
      if (chunk.length === 0 || chunk.length > UPLOAD_CHUNK) refuse(400, 'body', `data: a chunk of 1 to ${UPLOAD_CHUNK / 1024} KiB`);
      let u = UPLOADS.get(id);
      if (off === 0) {
        if (!u && UPLOADS.size >= 4) refuse(409, 'busy', 'four files are coming up already: wait for one');
        const name = typeof b['name'] === 'string' ? b['name'] : refuse(400, 'body', 'name: the file\'s name');
        u = { group: g, name, type: typeof b['type'] === 'string' && b['type'] !== '' ? b['type'].toLowerCase() : 'application/octet-stream', bytes: new Uint8Array(size), got: 0, at: nowS(),
          text: typeof b['text'] === 'string' && b['text'].trim() !== '' ? b['text'] : undefined, re: typeof b['re'] === 'string' && b['re'] !== '' ? b['re'] : undefined, fwd: fwdArg(b) };
        UPLOADS.set(id, u);
      }
      if (!u || u.group !== g || off !== u.got || u.bytes.length !== size || u.got + chunk.length > size) { UPLOADS.delete(id); refuse(409, 'upload', 'not the next chunk of this upload: start again from offset 0'); }
      u.bytes.set(chunk, u.got); u.got += chunk.length; u.at = nowS();
      if (u.got < size) return { upload: id, got: u.got, size };
      UPLOADS.delete(id);
      const r = await serial(() => G2.sendFile({ ...hfile(), group: g, name: u.name, type: u.type, bytes: u.bytes, text: u.text, re: u.re }));
      if (u.fwd) fwdMark(g, r.mid);
      return { upload: id, got: size, size, gid: g, mid: r.mid, seq: r.seq ?? null };
    }),
    'GET /api/groups/file': (_, q) => homeCall(async () => {
      const g = q.get('group');
      if (!isHome(g)) refuse(404, 'group_unknown', `no home group ${g} here`);
      const f = G2.fileOf({ ...hfile(), group: g, mid: midArg({ mid: q.get('mid') }) });
      return { name: f.name, type: f.type, size: f.size, sha256: f.sha256, data: b64(f.bytes) };
    }),
    // The group's picture for everyone (an admin): a picture as POST /api/picture takes one, w and h its pixels; remove: none.
    'POST /api/groups/avatar': (b) => serial(() => homeCall(async () => {
      const g = hgid(b);
      if (b['remove'] === true) return homeOut(await G2.avatar({ ...hfile(), group: g, bytes: null }), g);
      const bytes = pictureBytes(b['type'], b['data']), side = (k) => (Number.isSafeInteger(b[k]) && b[k] >= 1 && b[k] <= 1024 ? b[k] : refuse(400, 'body', `${k}: the picture's pixels, 1 to 1024`));
      return homeOut(await G2.avatar({ ...hfile(), group: g, type: b['type'], bytes, w: side('w'), h: side('h') }), g);
    })),
  });
  // Which side a shared route takes: create with no members, join by a code, and a group that is a home group go to group2.mjs.
  const homeAsked = (key, b, q) => {
    if (key === 'POST /api/groups/create') return true;   // step 8: every new group is a home group
    if (key === 'POST /api/groups/join') return b['code'] !== undefined || isHome(b['group']);
    if (key === 'GET /api/groups/history' || key === 'GET /api/groups/file') return isHome(q.get('group'));
    return isHome(b['group']);
  };

  // ---- writes
  const contactOf = (d) => {
    if (typeof d !== 'string') refuse(400, 'body', 'contact: a DID');
    return carrier.contacts().contacts.find((x) => !x.revoked && x.did === d && !hidden(x)) ?? refuse(404, 'not_contact', `${String(d)} is not a contact`);
  };
  // The agent's caps with the Session card (its session), else refused: it has not said it takes these.
  const hostSession = (c) => { const h = data.host[c.did]; if (!h?.session) refuse(409, 'host_none', 'This agent has not said it takes these (an older host?)'); return h; };
  const cleanName = (v, what) => {
    if (typeof v !== 'string' || v.trim() === '' || [...v.trim()].length > NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(v)) refuse(400, 'body', `${what}: 1 to ${NAME_MAX} characters, no controls`);
    return v.trim();
  };
  // link.mjs refusals by check: unknown → 404, a bad tier or usage → 400, any other (link_*) → 409.
  async function linkCall(fn) {
    try { return await fn(); } catch (e) {
      if (e.check !== undefined && e.status === undefined) e.status = ['not_contact', 'link_unknown'].includes(e.check) ? 404 : ['tier', 'usage'].includes(e.check) ? 400 : 409;
      throw e;
    }
  }
  async function forget(c, files = true) {
    if (!files) keepFiles(keptFiles({ did: c.did, groups: true }));
    await dropChatFiles(c.did, { groups: true, files });
    if (files) for (const x of recs) if (x.did === c.did && x.kind === 'in' && x.file) await dropReceived(x.saved); else if (x.did === c.did && x.kind === 'out' && x.doc) await letGo(x.doc);
    const r = await carrier.forget(c.did);
    delete data.tags[c.did]; delete data.checked[c.did]; delete data.kind[c.did];
    if (store.writePicture) { picDrop(`l:${c.did}`); picDrop(`t:${c.did}`); }
    delete data.pic_sent[c.did]; delete data.pic_peer[c.did]; saveData();
    return { forgotten: c.did, offline: r.offline ?? null };
  }
  // Who signed a statement, as this page knows them: me, a contact (its chain holds the signing key), or nobody known.
  function signerOf(v) {
    const m = hooks.me();
    if (v.original === m.original && m.chain.includes(v.did)) return { kind: 'me', did: m.original, name: null, words_checked: true };
    const c = carrier.contacts().contacts.find((x) => !x.revoked && !hidden(x) && x.did === v.original && x.chain.includes(v.did));
    return c ? { kind: 'contact', did: c.did, name: c.name, words_checked: c.pair !== null && (data.checked[c.did] === c.pair || Boolean(c.kin)) } : { kind: 'unknown', did: v.original, name: null, words_checked: false };
  }
  const checked = (v) => (v.valid ? { ...v, words: didWords(v.original), by: signerOf(v) } : v);
  // A statement in a chat (the bubble's "Signed by … · check"): checked once per message, kept for the page's life.
  const statements = new Map();
  function statementOf(r) {
    let v = statements.get(r.n);
    if (!v) { v = checkStatement(textOf(r.text), nowS()); statements.set(r.n, v); }
    const w = checked(v);
    return w.valid ? { valid: true, by: w.by, words: w.words, text: w.text, iat: w.iat } : { valid: false, check: w.check };
  }
  // POST /api/invite {public: true, months?, cap?, open?, name?}: a public code (the header's), Pro only (public_pro → 402).
  async function publicRoute(b) {
    const months = b['months'] ?? 6, cap = b['cap'] ?? 50;
    if (![1, 6, 12].includes(months)) refuse(400, 'body', 'months: 1, 6 or 12');
    if (!Number.isSafeInteger(cap) || cap < 1 || cap > 500) refuse(400, 'body', 'cap: new chats a day, 1 to 500');
    if (b['open'] !== undefined && typeof b['open'] !== 'boolean') refuse(400, 'body', 'open: true (let anyone in) or false (approve each, the default)');
    if (b['long'] !== undefined || b['group'] !== undefined || b['renew'] !== undefined || b['ttl'] !== undefined) refuse(400, 'body', 'public: with months, cap, open and name only');
    const name = b['name'] === undefined || b['name'] === '' ? undefined : cleanName(b['name'], 'name'), at = newCodes();
    const r = await carrier.invitePublic({ ...(name !== undefined && { name }), ttl: months === 12 ? 366 * DAY : months * 30 * DAY, cap, open: b['open'] === true, ...(at !== carrier.relay && { relay: at }), started: startedBy(b) })
      .catch((e) => { if (e.check === 'public_pro') e.status = 402; return Promise.reject(e); });
    changed();
    return { ...r, public: true };
  }
  // GET /api/search (UI-API.md "Search"): the contacts' histories (texts and signed messages; photos, voice and files are
  // not text) and the groups' (G.history, as GET /api/groups/history reads it), newest first. A read of what is here only:
  // no carrier call, no read mark, no receipt.
  const searchText = (r) => (r.label === STATEMENT_LABEL ? textOf(r.text).replace(/(?:^|\n)sigelo-statement\/0\s[\s\S]*$/, '').replace(SIGNED_LINE, '') : textOf(r.text));
  function search(q) {
    const want = foldMap(String(q.get('q') ?? '').trim()).f;
    if ([...want].length < 2) refuse(400, 'query', 'q: at least 2 characters');
    const lim = q.get('limit') === null ? 50 : Number(q.get('limit'));
    if (!Number.isSafeInteger(lim) || lim < 1 || lim > 200) refuse(400, 'body', 'limit: 1 to 200');
    const one = q.get('contact'), grp = q.get('group'), hits = [];
    if (one !== null && grp !== null) refuse(400, 'body', 'contact or group, not both');
    const hit = (base, t) => { const m = matchIn(t, want); if (m) hits.push({ ...base, text: t.slice(0, 1000), ...m }); };
    if (grp === null) {
      const by = new Map((one !== null ? [contactOf(one)] : carrier.contacts().contacts.filter((x) => !x.revoked && !hidden(x))).map((c) => [c.did, c]));
      for (const r of recs) {
        if ((r.kind !== 'in' && r.kind !== 'out') || !by.has(r.did) || r.photo || r.voice || r.file || [PHOTO_LABEL, VOICE_LABEL, FILE_LABEL].includes(r.label)) continue;
        hit({ chat: r.did, kind: 'contact', name: by.get(r.did).name, n: r.n, dir: r.kind, at: r.at }, searchText(r));
      }
    }
    if (one === null) {
      const gs = G && groupsFile && carrier.platform.files.read(groupsFile) !== null ? G.list({ carrier, file: groupsFile }).filter((g) => grp === null || g.gid === grp) : [];
      if (grp !== null && !gs.length && !isHome(grp)) refuse(404, 'group_unknown', `no group ${grp} here`);
      for (const g of gs) {
        let items = [];
        try { items = G.history({ carrier, file: groupsFile, group: g.gid }); } catch {}
        for (const i of items) if (!i.photo && !i.voice) hit({ chat: g.gid, kind: 'group', name: g.name, n: i.mid, dir: i.mine ? 'out' : 'in', at: i.received ?? i.iat }, textOf(i.content));
      }
      // Home groups' chats (the groups file's history).
      const hs = homeList().filter((g) => g.status !== 'joining' && (grp === null || g.gid === grp));
      for (const g of hs) {
        let msgs = [];
        try { msgs = G2.show({ carrier, file: groups2File, group: g.gid }).messages; } catch {}
        for (const m of msgs) if (typeof m.text === 'string' && !m.deleted) hit({ chat: g.gid, kind: 'group', name: g.name, n: m.mid, dir: m.mine ? 'out' : 'in', at: m.iat }, m.text);
      }
    }
    return { hits: hits.reverse().sort((a, b) => b.at - a.at).slice(0, lim) };
  }
  // GET /api/browse (UI-API.md "Browse"): one chat's media, files, voice messages, links (and a home group's pins), newest
  // first, a page at a time; the counts of every tab. A read of what is here only: no carrier call, no read mark, no
  // receipt, nothing fetched (a link is its text). A contact's from its index (bidx: one pass over the history at its first
  // look, then kept up to date); a group's from its history as GET /api/groups/history reads it.
  function browseLists(one, grp) {
    if (one !== null) {
      const d = contactOf(one).did;
      if (!bidx.has(d)) { bidx.set(d, { media: [], files: [], voice: [], links: [] }); for (const r of recs) if (r.did === d) browseAdd(r); }
      return { chat: d, kind: 'contact', lists: bidx.get(d) };
    }
    const L = { media: [], files: [], voice: [], links: [] }, links = (base, t) => { for (const l of linksIn(t)) L.links.push({ ...base, url: l.url, host: l.host }); };
    if (sb) {
      if (!sbGroups().some((x) => x.gid === grp)) refuse(404, 'group_unknown', `no group ${grp} here`);
      for (const r of recs) if (r.kind === 'group' && r.gid === grp) links({ mid: r.mid, dir: r.dir === 'out' ? 'out' : 'in', name: r.name ?? null, at: r.at }, r.text);
      return { chat: grp, kind: 'group', lists: L };
    }
    if (isHome(grp)) {
      const g = homeOne(grp), msgs = g.status === 'joining' ? [] : G2.show({ carrier, file: groups2File, group: grp }).messages, byMid = new Map(msgs.map((m) => [m.mid, m]));
      for (const m of msgs) {
        if (m.deleted) continue;
        const base = { mid: m.mid, dir: m.mine ? 'out' : 'in', name: m.mine ? null : g.members.find((x) => x.did === m.from)?.name ?? m.name ?? null, at: m.iat };
        if (m.file) L[fileTab(m.file.name)].push({ ...base, file: { name: m.file.name, size: m.file.size, type: m.file.type, sha256: m.file.sha256 } });
        if (typeof m.text === 'string') links(base, m.text);
      }
      L.pinned = (g.pins ?? []).map((mid) => byMid.get(mid)).filter((m) => m && !m.deleted)
        .map((m) => ({ mid: m.mid, dir: m.mine ? 'out' : 'in', name: m.mine ? null : g.members.find((x) => x.did === m.from)?.name ?? m.name ?? null, at: m.iat, text: homeText(m).split('\n')[0].slice(0, 120) }));
      return { chat: grp, kind: 'group', lists: L };
    }
    if (!(G && groupsFile && carrier.platform.files.read(groupsFile) !== null && G.list({ carrier, file: groupsFile }).some((g) => g.gid === grp))) refuse(404, 'group_unknown', `no group ${grp} here`);
    // A message of mine whose copy the app keeps (data.gkept): kept, a file in Files; a file received in the group (its
    // transfer, done here): in Files by its transfer (GET /api/files/data?id=).
    for (const i of G.history({ carrier, file: groupsFile, group: grp })) {
      const k = i.mine ? gkeptOf(grp, i.mid) : null, base = { mid: i.mid, dir: i.mine ? 'out' : 'in', from: i.from ?? null, name: i.mine ? null : i.name ?? null, at: i.received ?? i.iat, ...(k && { kept: true }) };
      if (i.photo) L.media.push({ ...base, photo: i.photo });
      else if (i.voice) L.voice.push({ ...base, voice: i.voice });
      else if (k?.kind === 'file') L.files.push({ ...base, file: keptFile(k) });
      else links(base, textOf(i.content));
    }
    if (transfers) {
      const names = new Map(G.list({ carrier, file: groupsFile }).find((g) => g.gid === grp)?.members?.map((m) => [m.did, m.name]) ?? []);
      for (const r of transfers.lib.list({ carrier, identity: hooks.transfers.identity }).in) {
        if (r.group !== grp || r.state !== 'done' || L.media.some((e) => e.photo?.sha256 === r.sha256) || L.voice.some((e) => e.voice?.sha256 === r.sha256)) continue;
        L.files.push({ mid: null, dir: 'in', from: r.from, name: names.get(r.from) ?? null, at: r.at ?? 0, file: { name: r.name, size: r.size, sha256: r.sha256, transfer: r.id } });
      }
      L.files.sort((a, b) => a.at - b.at);
    }
    return { chat: grp, kind: 'group', lists: L };
  }
  function browse(q) {
    const tab = q.get('tab') ?? 'media', one = q.get('contact'), grp = q.get('group');
    if (!BROWSE_TABS.includes(tab)) refuse(400, 'body', `tab: one of ${BROWSE_TABS.join(', ')}`);
    if ((one === null) === (grp === null)) refuse(400, 'body', 'contact or group: one of them');
    const max = BROWSE_PAGE[tab], lim = q.get('limit') === null ? max : Number(q.get('limit')), before = q.get('before') === null ? null : Number(q.get('before'));
    if (!Number.isSafeInteger(lim) || lim < 1 || lim > max) refuse(400, 'body', `limit: 1 to ${max}`);
    if (before !== null && (!Number.isSafeInteger(before) || before < 0)) refuse(400, 'body', 'before: the older value a look gave');
    const { chat, kind, lists } = browseLists(one, grp), all = lists[tab] ?? [], end = before === null ? all.length : Math.min(before, all.length), start = Math.max(0, end - lim);
    // A contact's record as GET /api/messages shows it (a file: where it was saved, in its text).
    const out = (e) => {
      if (!e.r) return e;
      const r = e.r;
      return { n: r.n, dir: r.kind, at: r.at, ...(e.url ? { url: e.url, host: e.host } : { text: textOf(r.fetch !== undefined && typeof r.saved === 'string' ? `${r.text}, saved at ${r.saved}` : r.text) }),
        ...(r.fetch !== undefined && typeof r.saved !== 'string' && { fetch: true }), ...(r.photo && { photo: r.photo }), ...(r.voice && { voice: r.voice }), ...(r.file && { file: r.file }),
        ...(r.kind === 'out' && typeof r.doc === 'string' && { kept: true }) };
    };
    // Files: the sha256 of this chat's photos and voice messages, whose full files are transfers too (the tab leaves them out).
    const skip = tab !== 'files' ? null : [...new Set([...lists.media, ...lists.voice].map((e) => (e.r ?? e).photo?.sha256 ?? (e.r ?? e).voice?.sha256).filter(Boolean))];
    return { chat, kind, tab, counts: Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.length])), items: all.slice(start, end).reverse().map(out), older: start > 0 ? start : null, ...(skip && { skip }) };
  }
  const routes = {
    'GET /api/state': async (_, q) => { if (draining) await draining; return state(Number(q.get('since') ?? 0) || 0); },
    'GET /api/me': () => {
      const m = hooks.me(), i = hooks.meInfo();
      return { did: m.did, original: m.original, words: didWords(m.original), chain: m.chain, identity_file: i.identity_file, recovery: i.recovery, key: i.key, relay: carrier.relay, retention_days: carrier.retentionDays, erase: i.erase,
        ...(i.restored && { restored: i.restored }) };
    },
    // Pictures (the header's): of=me (mine), a contact's DID or a group's gid (the one shown: a local one, else theirs).
    'GET /api/picture': (_, q) => {
      const of = q.get('of') ?? '';
      if (of !== 'me' && !isGroup(of)) contactOf(of);
      const key = picOf(of), bytes = key && data.pics[key] ? store.readPicture?.(picFile(key)) ?? null : null;
      // A home group's own picture (its admins', in the log: design/groups-build.md step 7) when none is set on this device.
      if (!bytes && G2 && groups2File && isHome(of)) {
        const a = G2.avatarOf({ carrier, file: groups2File, group: of });
        if (a) return { of, type: a.type, data: b64(a.bytes), rev: `a${a.sha256.slice(0, 16)}`, local: false };
      }
      if (!bytes) refuse(404, 'picture_none', 'no picture: the initial or the mark shows');
      return { of, type: data.pics[key].type, data: b64(bytes), rev: data.pics[key].rev, local: key.startsWith('l:') };
    },
    'POST /api/picture': (b) => serial(async () => {
      if (!store.writePicture) refuse(404, 'route', 'no pictures here');
      const of = b['of'];
      if (typeof of !== 'string' || of === '') refuse(400, 'body', 'of: me, a contact\'s DID or a group\'s gid');
      const id = of === 'me' ? 'me' : isGroup(of) ? of : contactOf(of).did, key = id === 'me' ? 'me' : `l:${id}`;
      if (b['remove'] === true) picDrop(key);
      else picSave(key, b['type'], pictureBytes(b['type'], b['data']));
      saveData();
      if (id === 'me') picturesDue();
      changed();
      const now_ = picOf(id);
      return { of: id, picture: now_ ? picRev(now_) : null, local: now_?.startsWith('l:') ?? false };
    }),
    // Signed statements (the header's): sign a text with this identity's key; check one, offline.
    'POST /api/statement/sign': (b) => serial(async () => {
      const statement = signStatement(carrier.identity(), b['text'], nowS());
      return { statement, ...checked(checkStatement(statement, nowS())) };
    }),
    'POST /api/statement/check': async (b) => {
      if (typeof b['statement'] !== 'string' || b['statement'].length > 4 * TEXT_MAX) refuse(400, 'body', 'statement: the signed text, as it was shared');
      return checked(checkStatement(b['statement'], nowS()));
    },
    // How old this identity is (Me → How old this identity is): what this identity's own bundle shows of its age, checked (SPEC §9): the day its
    // genesis names (its own word) and each attestation a world signed, with when.
    'GET /api/attestations': () => {
      const bundle = carrier.identity().bundle, r = verify(bundle, nowS());
      const list = Object.entries(r.attestations ?? {}).flatMap(([iss, bodies]) => bodies.map((x) => ({ iss, ctx: x.ctx, iat: x.iat, exp: x.exp, admission: x.admission, claims: x.claims ?? {} })));
      return { created: bundle.genesis.created ?? null, attestations: list.sort((a, c) => a.iat - c.iat), rejected: r.rejected?.attestations ?? 0 };
    },
    'POST /api/invite': (b) => serial(async () => {
      if (b['public'] === true) return publicRoute(b);
      const pub = false, ttl = b['ttl'];
      const name = b['name'] === undefined || b['name'] === '' ? `${pub ? 'public' : 'contact'}-${hexOf(2)}` : cleanName(b['name'], 'name');
      const at = newCodes(), group = b['group'];
      // A long code's life (the public invite): an hour to 7 days; the short code lives 10 minutes whatever.
      if (ttl !== undefined && (b['long'] !== true || !Number.isSafeInteger(ttl) || ttl < 3600 || ttl > 7 * DAY)) refuse(400, 'body', 'ttl: with long, 3600 to 604800 seconds (an hour to 7 days)');
      if (b['public'] !== undefined && b['public'] !== false) refuse(400, 'body', 'public: true or false');
      // A person code that renews itself: short, for one person at a time (no long, public or group code).
      const renew = b['renew'] === true;
      if (b['renew'] !== undefined && (typeof b['renew'] !== 'boolean' || (renew && (b['long'] === true || pub || group !== undefined)))) refuse(400, 'body', 'renew: true, a short person code (not long, public or a group code)');
      // A group code (Add people): whoever pairs through it is added to that group of mine, as a person.
      if (group !== undefined) {
        const g = typeof group === 'string' && G && groupsFile ? G.list({ carrier, file: groupsFile }).find((x) => x.gid === group) : null;
        if (!g) refuse(404, 'group_unknown', `no group ${String(group)} here`);
        if (!g.mine || g.status !== 'member') refuse(409, 'group_creator', `only ${g.creator_name ?? 'its creator'} adds people to ${g.name}`);
      }
      // Unnamed: the made-up name gives way to the one the contact tells once paired (carrier.mjs "Names").
      const r = await carrier.invite({ name, named: !(b['name'] === undefined || b['name'] === ''), short: b['long'] !== true, ...(ttl !== undefined && { ttl }), ...(at !== carrier.relay && { relay: at }), ...(renew && { renew: true }), started: startedBy(b) });
      const inv = { id: r.renew ? `r${r.renew}` : hexOf(6), name, code: r.code, exp: r.exp, ...(r.short !== undefined && { short: r.short, short_exp: r.short_exp }), ...(group !== undefined && { group }), ...(pub && { public: true }), ...(r.renew && { renew: true }) };
      invites.set(inv.id, inv);
      changed();
      return { ...inv, relay: r.relay };
    }),
    'POST /api/invite/cancel': (b) => serial(async () => {
      // By its short code (a code this page did not make: the CLI's, a renewal), at the carrier and the relay.
      if (b['id'] === undefined && typeof b['code'] === 'string' && b['code'].trim() !== '') {
        const r = await carrier.cancelInvite(b['code'].trim()).catch((e) => (e.check === 'challenge_unknown' ? refuse(404, 'invite', 'no such invite') : Promise.reject(e)));
        for (const x of [...invites.values()]) if (x.short === r.short || (r.name !== null && x.name === r.name)) invites.delete(x.id);
        changed();
        return { cancelled: true, ...(r.unparked !== undefined && { unparked: r.unparked }), ...(r.detail && { detail: r.detail }) };
      }
      const id = String(b['id']);
      // A renewing code: its series' current code, wherever it was made; cancelling it ends the series.
      if (id.startsWith('r')) {
        const cur = carrier.contacts().invites.find((x) => `r${x.renew}` === id);
        invites.delete(id);
        if (!cur) refuse(404, 'invite', 'no such invite');
        const r = cur.short ? await carrier.cancelInvite(cur.short) : { unparked: undefined };
        changed();
        return { cancelled: true, ...(r.unparked !== undefined && { unparked: r.unparked }), ...(r.detail && { detail: r.detail }) };
      }
      // A public code of mine (its id): Revoke for all.
      if (carrier.publics().some((x) => x.id === id)) {
        const r = await carrier.cancelInvite(id);
        changed();
        return { cancelled: true, public: true, unparked: r.unparked, ...(r.detail && { detail: r.detail }) };
      }
      const inv = invites.get(id) ?? refuse(404, 'invite', 'no such invite');
      let r = {};
      try { r = await carrier.cancelInvite(inv.code); } catch (e) { if (!inv.public) throw e; }
      invites.delete(inv.id);
      changed();
      return { cancelled: true, ...(r.unparked !== undefined && { unparked: r.unparked }), ...(r.detail && { detail: r.detail }) };
    }),
    // A public code's requests and settings (UI-API.md "Public code").
    'POST /api/public/approve': (b) => serial(async () => {
      if (typeof b['id'] !== 'string') refuse(400, 'body', 'id: a request\'s id (pending.public.requests[].id)');
      const r = await carrier.approvePublic(b['id'], { started: startedBy(b) }).catch((e) => (e.check === 'challenge_unknown' ? refuse(404, 'request', e.message) : Promise.reject(e)));
      changed();
      return r;
    }),
    'POST /api/public/refuse': (b) => serial(async () => {
      if (typeof b['id'] !== 'string') refuse(400, 'body', 'id: a request\'s id');
      try { const r = carrier.refusePublic(b['id']); changed(); return r; } catch (e) { if (e.check === 'challenge_unknown') refuse(404, 'request', e.message); throw e; }
    }),
    'POST /api/public/set': (b) => serial(async () => {
      const id = b['id'] ?? carrier.publics()[0]?.id;
      if (typeof id !== 'string') refuse(404, 'public', 'no public code here');
      if (b['paused'] !== undefined && typeof b['paused'] !== 'boolean') refuse(400, 'body', 'paused: true or false');
      if (b['cap'] !== undefined && (!Number.isSafeInteger(b['cap']) || b['cap'] < 1 || b['cap'] > 500)) refuse(400, 'body', 'cap: new chats a day, 1 to 500');
      if (b['paused'] === undefined && b['cap'] === undefined) refuse(400, 'body', 'paused and/or cap');
      const r = await carrier.setPublic(id, { ...(b['paused'] !== undefined && { paused: b['paused'] }), ...(b['cap'] !== undefined && { cap: b['cap'] }) }, { started: startedBy(b) })
        .catch((e) => (e.check === 'challenge_unknown' ? refuse(404, 'public', e.message) : Promise.reject(e)));
      changed();
      return r;
    }),
    'POST /api/accept': (b) => serial(async () => {
      if (typeof b['code'] !== 'string' || b['code'].trim() === '') refuse(400, 'body', 'code: the short code (K7F3-Q9ZP) or the long one (sgl1…)');
      const text = b['code'], code = codeKind(text) === 'short' ? text : text.replace(/\s+/g, '');
      const name = b['name'] === undefined || b['name'] === '' ? undefined : cleanName(b['name'], 'name');
      // friend or quiet, the human's choice; own is detected, never asked (store.mjs tiers).
      const tier = b['tier'];
      if (tier !== undefined && tier !== 'friend' && tier !== 'quiet') refuse(400, 'body', 'tier: friend or quiet');
      // words: a public code's four words, as its page printed them (checked on the reply).
      if (b['words'] !== undefined && (typeof b['words'] !== 'string' || b['words'].trim() === '')) refuse(400, 'body', 'words: the four words beside a public code');
      const words = typeof b['words'] === 'string' ? b['words'] : undefined;
      const r = await carrier.accept(code, { ...(name !== undefined && { name }), wait: 10, ...(tier !== undefined && { tier }), ...(words !== undefined && { words }), started: startedBy(b) });
      const now = r.contact ? carrier.contacts().contacts.find((x) => x.did === r.contact.did) : undefined;
      return r.contact ? { status: r.status, contact: { ...r.contact, pair: now?.pair ?? null, tier: now?.tier ?? null } }
        : { ...r, exp: carrier.contacts().answers.find((x) => x.did === r.did)?.exp ?? null };
    }),
    'POST /api/words': (b) => serial(async () => {
      const c = contactOf(b['contact']);
      if (b['match'] === true) { data.checked[c.did] = c.pair ?? ''; saveData(); return { checked: true }; }
      if (b['match'] !== false) refuse(400, 'body', 'match: true or false');
      return forget(c);
    }),
    'POST /api/rename': (b) => serial(async () => {
      // A name another live contact holds is refused (409 name_taken): `send <name>` would refuse both.
      const c = contactOf(b['contact']), r = await carrier.rename(c.did, cleanName(b['name'], 'name'));
      await hostName(c, r?.name ?? b['name']);
      return r;
    }),
    'POST /api/tier': (b) => serial(async () => {
      const c = contactOf(b['contact']), tier = b['tier'];
      if (tier !== 'own' && tier !== 'friend' && tier !== 'quiet') refuse(400, 'body', 'tier: own, friend or quiet');
      return carrier.setTier(c.did, tier);
    }),
    'POST /api/presence': (b) => serial(async () => {
      const c = contactOf(b['contact']), allow = b['allow'];
      if (typeof allow !== 'boolean') refuse(400, 'body', 'allow: true or false');
      try { return carrier.setPresence(c.did, allow); } catch (e) { if (e.check === 'presence_own') e.status = 409; throw e; }
    }),
    // A hosted agent's setting (the header's): one of the choices it offered; it applies it at its next turn.
    'POST /api/host/set': (b) => serial(async () => {
      const c = contactOf(b['contact']), h = data.host[c.did], key = b['key'], value = b['value'];
      if (!h) refuse(409, 'host_none', 'this contact has not said what can be set');
      const f = h.fields.find((x) => x.key === key) ?? refuse(400, 'body', `key: one of ${h.fields.map((x) => x.key).join(', ')}`);
      if (f.off !== undefined) refuse(409, 'host_off', f.off);
      if (typeof value !== 'string' || !f.options.some((o) => o.value === value)) refuse(400, 'body', 'value: one of its choices');
      const r = await carrier.send(c.did, { key, value }, { label: HOST_SET_LABEL });
      // Waiting for its next turn until the agent says again.
      if (value === f.value) delete f.next; else f.next = value;
      delete h.note;
      saveData(); changed();
      return { did: c.did, host: h, status: r.status };
    }),
    // Ask again (the agent page waiting for its settings): HOST_SET_LABEL {ask: "caps"}, which a host answers with its caps
    // (sigelo-agent-host.ts; an older host notes "Not a setting" and sends them too). My own agents only; nothing kept.
    'POST /api/host/ask': (b) => serial(async () => {
      const c = contactOf(b['contact']);
      if (!(c.ours === true || c.tier === 'own' || c.chain?.some((d) => workerDids.has(d)))) refuse(409, 'host_not_own', 'only your own agent is asked for its settings');
      const r = await carrier.send(c.did, { ask: 'caps' }, { label: HOST_SET_LABEL });
      saveData(); changed();
      return { did: c.did, status: r.status };
    }),
    // The Session card (the header's): a folder listing, a new session (or in another folder), the login; the agent answers on the
    // same label. Only to an agent whose caps carry the session.
    'POST /api/host/dirs': (b) => serial(async () => {
      const c = contactOf(b['contact']), h = hostSession(c), path = b['path'] ?? '', into = b['into'] ?? '';
      if (!isStr(path, 4096) || !isStr(into, 255) || /[\\/]/.test(into)) refuse(400, 'body', 'path: a folder of its computer; into: one folder name');
      const id = hexOf(6), r = await carrier.send(c.did, { path, ...(into !== '' && { into }), id }, { label: HOST_DIRS_LABEL });
      h.dirs_ask = { id, path, into, at: nowS() };
      saveData(); changed();
      return { did: c.did, id, status: r.status };
    }),
    'POST /api/host/session': (b) => serial(async () => {
      const c = contactOf(b['contact']), h = hostSession(c), d = b['do'];
      if (d !== 'new' && d !== 'folder') refuse(400, 'body', 'do: new or folder');
      if (d === 'folder' && !(isStr(b['path'], 4096) && b['path'] !== '')) refuse(400, 'body', 'path: a folder of its computer');
      const r = await carrier.send(c.did, d === 'folder' ? { do: d, path: b['path'] } : { do: d }, { label: HOST_SESSION_LABEL });
      delete h.session_ev;
      saveData(); changed();
      return { did: c.did, host: h, status: r.status };
    }),
    'POST /api/host/login': (b) => serial(async () => {
      const c = contactOf(b['contact']), h = hostSession(c), d = b['do'];
      if (d !== 'start' && d !== 'code' && d !== 'cancel') refuse(400, 'body', 'do: start, code or cancel');
      if (h.session.login.here === false) refuse(409, 'host_off', 'It signs in on its own computer');
      const code = d === 'code' ? String(b['code'] ?? '').replace(/\s+/g, '') : '';
      if (d === 'code' && !HOST_LOGIN_CODE.test(code)) refuse(400, 'body', 'That is not the code the sign-in page shows: one piece with a # in it');
      const r = await carrier.send(c.did, d === 'code' ? { do: d, code } : { do: d }, { label: HOST_LOGIN_LABEL });
      if (d === 'start') { delete h.login_ev; h.session.login = { ...h.session.login, state: 'signing_in' }; }
      saveData(); changed();
      return { did: c.did, host: h, status: r.status };
    }),
    // An inline query (the header's): to my own agent that takes them; the rows it answers within INLINE_MS, else timeout: true.
    'POST /api/inline': async (b) => {
      const c = contactOf(b['agent']), q = typeof b['query'] === 'string' ? b['query'].trim() : '', chat = b['chat'] ?? '';
      if (!(c.ours === true || c.tier === 'own' || c.chain?.some((d) => workerDids.has(d)))) refuse(409, 'inline_not_own', 'Only your own agent takes inline queries');
      if (data.host[c.did]?.inline !== true) refuse(409, 'inline_none', 'This agent does not take inline queries (an older host?)');
      if (q === '' || q.length > INLINE_QUERY_MAX) refuse(400, 'body', `query: 1 to ${INLINE_QUERY_MAX} characters`);
      if (!isStr(chat, NAME_MAX) || /[\u0000-\u001f\u007f-\u009f]/.test(chat)) refuse(400, 'body', `chat: the chat's name, up to ${NAME_MAX} characters, no controls`);
      const id = hexOf(6);
      const got = new Promise((done) => {
        const timer = setTimeout(() => { inlineWait.delete(id); done(null); }, hooks.inlineMs ?? INLINE_MS);
        inlineWait.set(id, { did: c.did, done: (v) => { clearTimeout(timer); inlineWait.delete(id); done(v); } });
      });
      let r;
      try { r = await serial(() => carrier.send(c.did, { id, query: q, chat }, { label: INLINE_LABEL })); } catch (e) { inlineWait.get(id)?.done(null); throw e; }
      // Not at the relay now (queued): no answer can come in time.
      if (r?.status !== 'sent') { inlineWait.get(id)?.done(null); return { rows: [], error: 'unsent' }; }
      const a = await got;
      if (a === null) return { rows: [], timeout: true };
      const rows = Array.isArray(a.rows) ? a.rows.filter((x) => typeof x === 'string' && x.trim() !== '').slice(0, INLINE_ROWS).map((x) => x.slice(0, INLINE_ROW_MAX)) : [];
      return { rows, ...(INLINE_ERRORS.includes(a.error) && { error: a.error }) };
    },
    // A contact's kind, the human's choice (Chat settings → "This is"): person, agent, desk, or null (the page decides again).
    'POST /api/kind': (b) => serial(async () => {
      const c = contactOf(b['contact']), k = b['kind'];
      if (!KINDS.includes(k) && k !== null) refuse(400, 'body', 'kind: person, agent, desk, or null (automatic)');
      if (k === null) delete data.kind[c.did]; else data.kind[c.did] = k;
      saveData(); changed();
      return { did: c.did, kind: kindOf(c, null, rosterAgents()).kind, kind_set: k !== null };
    }),
    // The keeper's settings and payment requests (UI-API.md "Keeper"): `sigelo-agent ui` answers them where the
    // keeper runs. Here, with hooks.computer (a computer of this operator paired to this profile, scope all;
    // UI-API.md "Computers"), they go to that computer, and a limit is changed by a policy-change this
    // page signs with its own identity: the computer carries it to its keeper and cannot alter it. Without one:
    // elsewhere, and the writes are refused keeper_elsewhere.
    'GET /api/keeper': async () => {
      if (!PC) return { state: 'elsewhere', via: null };
      try { return { ...(await viaPc('GET', '/api/keeper')), via: { computer: PC.name() } }; } catch (e) { return { state: 'elsewhere', via: { computer: PC.name(), error: e.message } }; }
    },
    'POST /api/keeper/agent': async (b) => {
      if (!PC) return refuse(409, 'keeper_elsewhere', 'Set this on the computer that runs the keeper.');
      const v = await viaPc('GET', '/api/keeper'), ks = Array.isArray(v.keepers) ? v.keepers : [];
      const k = ks.find((x) => x.id === b['keeper']) ?? (b['keeper'] === undefined && ks.length === 1 ? ks[0] : null) ?? refuse(404, 'keeper_unknown', `no keeper ${JSON.stringify(b['keeper'])} on ${PC.name()}`);
      if (typeof b['agent'] !== 'string') refuse(400, 'body', 'agent: its name in the keeper');
      const set = Object.fromEntries(KEEPER_FIELDS.filter((f) => b[f] !== undefined).map((f) => [f, b[f]]));
      if (Object.keys(set).length === 0) refuse(400, 'body', `one of ${KEEPER_FIELDS.join(', ')}`);
      const t = nowS(), body = { v: 'sigelo/0', typ: 'policy-change', keeper: k.did, net: k.net, agent: b['agent'], set, nonce: hexOf(16), iat: t, exp: t + 300 };
      const idn = carrier.identity();
      return viaPc('POST', '/api/keeper/policy', { keeper: k.id, change: { body, sig: signAs(idn, body), bundle: idn.bundle } });
    },
    ...Object.fromEntries(['approvers', 'approve', 'refuse', 'restart'].map((r) => [`POST /api/keeper/${r}`, (b) => (PC ? viaPc('POST', `/api/keeper/${r}`, b) : refuse(409, 'keeper_elsewhere', 'Set this on the computer that runs the keeper.'))])),
    'POST /api/keeper/policy': (b) => (PC ? viaPc('POST', '/api/keeper/policy', b) : refuse(409, 'keeper_elsewhere', 'Set this on the computer that runs the keeper.')),
    // The wallet (UI-API.md "Wallet"): none in this page; `sigelo-agent ui` answers these with the computer's.
    'GET /api/wallet': () => ({ on: data.settings.wallet === true, where: 'none' }),
    'GET /api/price': () => ({ on: false, currency: walletSet().currency }),
    ...Object.fromEntries(['GET /api/wallet/history', 'GET /api/wallet/tx', 'GET /api/wallet/services', 'GET /api/wallet/nodes', 'POST /api/wallet/sync', 'POST /api/wallet/receive', 'POST /api/wallet/label',
      'POST /api/wallet/review', 'POST /api/wallet/send', 'POST /api/wallet/service', 'POST /api/wallet/node'].map((r) => [r, () => refuse(409, 'wallet_none', 'This phone has no wallet yet: use the computer\'s page.')])),
    'POST /api/tag': (b) => serial(async () => {
      const c = contactOf(b['contact']), tags = b['tags'];
      if (!Array.isArray(tags) || tags.length > 8) refuse(400, 'body', 'tags: a list of at most 8');
      const clean = [...new Set(tags.map((x) => cleanName(x, 'tag').replace(/^#/, '')))];
      if (clean.some((x) => [...x].length > TAG_MAX)) refuse(400, 'body', `a tag has at most ${TAG_MAX} characters`);
      data.tags[c.did] = clean; saveData();
      return { tags: clean };
    }),
    'POST /api/forget': (b) => serial(async () => forget(contactOf(b['contact']), filesOf(b))),
    'POST /api/send': (b) => serial(async () => {
      const c = contactOf(b['to']), st = b['statement'];
      // A signed statement (the header's): its portable text, labelled, checked before it goes.
      if (st !== undefined && (typeof st !== 'string' || !checkStatement(st, nowS()).valid)) refuse(400, 'statement', 'statement: the portable text of a valid signed statement (POST /api/statement/check)');
      // re: the n of a message of this chat that this one answers (carrier.mjs "Replies"): its label quotes it.
      const re = b['re'];
      if (re !== undefined && (st !== undefined || !Number.isSafeInteger(re))) refuse(400, 'body', 're: the n of a message of this chat (not with a statement)');
      const quoted = re === undefined ? null : recs.find((r) => (r.kind === 'in' || r.kind === 'out') && r.did === c.did && r.n === re && typeof r.text === 'string') ?? refuse(404, 'message', 'no such message in this chat to answer');
      // fwd: a message passed on from another chat (carrier.mjs "Forwards"): labelled so, never with re or a statement.
      const fwd = b['fwd'];
      if (fwd !== undefined && (fwd !== true || st !== undefined || re !== undefined)) refuse(400, 'body', 'fwd: true, a forwarded text (not with re or a statement)');
      const text = st ?? b['text'], label = st !== undefined ? STATEMENT_LABEL : quoted ? reLabel(quotedText(quoted), quoted.kind === 'out') : fwd ? FWD_LABEL : '';
      if (typeof text !== 'string' || text.trim() === '' || text.length > TEXT_MAX) refuse(400, 'body', `text: 1 to ${TEXT_MAX} characters`);
      // at: before it is sealed, so a receipt naming its iat covers it (statusOf).
      const at = nowS(), lab = label ? { label } : {};
      let r;
      try { [r] = await carrier.sendAll(c.did, [text], { label }); } catch (e) {
        // The session failed: the message stays queued in the carrier and goes at a later connection.
        if (!/queued/.test(e.message)) throw e;
        return record({ kind: 'out', did: c.did, id: null, text, status: 'queued', code: e.check, detail: e.message, at, ...lab });
      }
      return record({ kind: 'out', did: c.did, id: r.id, text, status: r.status, code: r.code, detail: r.detail, at, ...lab });
    }),
    'GET /api/search': (_, q) => search(q),
    'GET /api/browse': (_, q) => browse(q),
    'GET /api/messages': (_, q) => {
      const x = contactOf(q.get('contact')), d = x.did, since = Number(q.get('since') ?? 0) || 0;
      againTick();   // a Get again among my devices past its time: its verdict now
      const msgs = recs.filter((r) => (r.kind === 'in' || r.kind === 'out') && r.did === d && r.n > since).slice(-200);
      // A reply's quote (carrier.mjs "Replies"): the message it names, found among this chat's by its text and author.
      const all = recs.filter((r) => (r.kind === 'in' || r.kind === 'out') && r.did === d);
      const reOf = (r) => {
        const m = RE_LABEL.exec(r.label ?? '');
        if (!m) return null;
        const kind = (r.kind === 'out') === (m[2] === 's') ? 'out' : 'in';
        const q = all.filter((x) => x.n < r.n && x.kind === kind && typeof x.text === 'string' && quoteHash(quotedText(x)) === m[1]).at(-1);
        const md = q ? mediaOf(q) : null;
        return { n: q?.n ?? null, dir: kind, text: q ? q.text.split('\n')[0].slice(0, 120) : null, ...(md && { media: md }) };
      };
      // The first message new to this look (unread as state counts it: theirs, past the read mark, a call only missed),
      // read before the mark moves: the page opens the chat there ("New messages"). null: nothing was unread.
      const read = data.read[d] ?? 0, unreadFrom = all.find((r) => r.kind === 'in' && r.n > read && r.label !== PROGRESS_LABEL && (!r.call || r.call.state === 'missed'))?.n ?? null;
      // Read: the page has shown them; a seen receipt when one is due (the header's). peek=1 (the app, "Read as seen"): the
      // mark stays; POST /api/read moves it as each message is seen on the screen.
      if (q.get('peek') !== '1') readTo(d, seq);
      // A mirrored file (multi-device M2): fetch true until its bytes came from the seat; then where they were saved, as a received one says.
      return { seq, unread_from: unreadFrom, messages: msgs.map((r) => ({ n: r.n, dir: r.kind, at: r.at, iat: r.iat ?? null, text: textOf(r.fetch !== undefined && typeof r.saved === 'string' ? `${r.text}, saved at ${r.saved}` : r.text), label: r.label ?? '', status: statusOf(r, x.seen_upto), code: r.code ?? null, detail: r.detail ?? null, link: r.link ?? null,
        ...(r.fetch !== undefined && typeof r.saved !== 'string' && { fetch: true }),
        ...(RE_LABEL.test(r.label ?? '') && { re: reOf(r) }), ...((r.label === FWD_LABEL || r.fwd === true) && { fwd: true }),
        ...(r.label === STATEMENT_LABEL && { statement: statementOf(r) }), ...(r.photo && { photo: r.photo }), ...(r.voice && { voice: r.voice }), ...(r.file && { file: r.file }), ...(r.call && { call: r.call }),
        // kept: the chat keeps its own copy of what I sent (GET /api/files/data?n= reads it: Save to gallery, Downloads).
        ...(r.kind === 'out' && typeof r.doc === 'string' && { kept: true }), ...(r.redacted && { redacted: r.redacted }),
        ...(r.approval && { approval: r.approval }), ...(r.question && { question: r.question }), ...(r.deal && { deal: r.deal }),
        // Storage (UI-API.md "Storage"): a media's bytes freed here (its stub; get_again: asked | none, a Get again under way or
        // answered), a Delete for both line, a contact's Get again request (have: this device still holds the file).
        ...(r.freed && { freed: r.freed, ...againView(r) }), ...(r.both && { both: r.both }), ...(r.again && { again: { ...r.again, have: r.again.state === 'asked' ? holds(d, r.again.sha256) : false } }) })) };
    },
    // Retry (the "Not connected" card): a relay down is dialled at once, past a backoff's wait; a session believed up checked.
    'POST /api/sync': () => serial(async () => { carrier.wake?.({ now: true, probe: true }); await carrier.sync(); return { synced: true }; }),
    'POST /api/history/clear': (b) => serial(async () => {
      // One chat (contact: its messages go, the rest stays, written again), or all of it. files false: the files stay, under Files.
      const files = filesOf(b);
      if (b['contact'] !== undefined) {
        const d = contactOf(b['contact']).did, keep = recs.filter((r) => !((r.kind === 'in' || r.kind === 'out') && r.did === d));
        // Its files with it: the transfers and what each kept, the files received here.
        if (!files) keepFiles(keptFiles({ did: d }));
        await dropChatFiles(d, { files });
        if (files) for (const r of recs) if (r.did === d && r.kind === 'in' && r.file) await dropReceived(r.saved); else if (r.did === d && r.kind === 'out' && r.doc) await letGo(r.doc);
        store.clearHistory();
        for (const r of keep) store.append(JSON.stringify(r) + '\n');
        recs.length = 0; outById.clear(); bidx.clear();
        for (const r of keep) { recs.push(r); if (r.kind === 'out' && r.id) outById.set(r.id, r); }
        changed();
        return { cleared: true, contact: d };
      }
      if (!files) keepFiles(keptFiles({ did: null }));
      await dropChatFiles(null, { files });
      if (files) for (const r of recs) if (r.kind === 'in' && r.file) await dropReceived(r.saved); else if (r.kind === 'out' && r.doc) await letGo(r.doc);
      store.clearHistory(); recs.length = 0; outById.clear(); bidx.clear(); data.read = {}; saveData();
      changed();
      return { cleared: true };
    }),
    // Notifications for one chat (a contact's DID or a group's gid): level on (the default), quiet or off; or (older) on:
    // true for on, false for quiet.
    'POST /api/notify': (b) => serial(async () => {
      const chat = b['chat'], lv = b['level'] !== undefined ? b['level'] : b['on'] === true ? 'on' : b['on'] === false ? 'quiet' : null;
      if (!['on', 'quiet', 'off'].includes(lv)) refuse(400, 'body', 'level: on, quiet or off (or on: true or false)');
      const isGroup = typeof chat === 'string' && ((G && groupsFile && G.list({ carrier, file: groupsFile }).some((g) => g.gid === chat)) || isHome(chat));
      const id = isGroup ? chat : contactOf(chat).did;
      if (lv === 'on') delete data.notify[id]; else data.notify[id] = lv === 'off' ? 'off' : false;
      saveData(); changed();
      return { chat: id, notify: lv === 'on', notifications: lv };
    }),
    // Read as seen (UI-API.md "Read as seen"): a chat's read mark moved to the message seen on the screen (a contact's: its
    // n; a group's: its mid), never back, with the seen receipt when one is due; no upto: to the newest ("Mark as read").
    'POST /api/read': (b) => serial(async () => {
      const up = b['upto'] ?? null;
      if (b['group'] !== undefined) {
        const g = gid(b), { items, at } = groupItemsOf(g);
        if (up !== null && (typeof up !== 'string' || up === '')) refuse(400, 'body', 'upto: the mid of the message seen');
        if (up !== null && !items.some((i) => i.mid === up)) refuse(404, 'message', 'no such message in this group');
        const moved = items.length > 0 && greadTo(g, items, up, at);
        if (moved) changed();
        return { chat: g, moved };
      }
      const d = contactOf(b['contact']).did;
      if (up !== null && !(Number.isSafeInteger(up) && up > 0)) refuse(400, 'body', 'upto: the n of the message seen');
      const moved = readTo(d, Math.min(up ?? seq, seq));
      if (moved) changed();
      return { chat: d, moved };
    }),
    // Settings: the relay new codes name (above). relay: a host[:port], or "" / null for relay.sigelo.ai.
    'GET /api/settings': () => settingsAll(),
    // Any of: relay, seen_receipts, new_tier, new_presence (Settings → Chats); alerts (Settings → Notifications; notify, an
    // older page's switch: true → all, false → none; ring_calls, this device's own); wallet, prices, currency (Settings → Wallet); market
    // (Settings → Market, synced); each checked before any is kept.
    'POST /api/settings': (b) => serial(async () => {
      const v = b['relay'], flags = ['seen_receipts', 'notify', 'new_presence', 'wallet', 'prices', 'relay_media', 'ring_calls', 'market', 'gif_search'].filter((k) => b[k] !== undefined), t = b['new_tier'], cur = b['currency'], al = b['alerts'], age = b['restore_age'];
      if (v === undefined && flags.length === 0 && t === undefined && cur === undefined && al === undefined && age === undefined) refuse(400, 'body', 'relay: a host[:port], or "" for the default (or seen_receipts, alerts, new_tier, new_presence, wallet, prices, currency, market, relay_media, ring_calls, restore_age, gif_search)');
      if (age !== undefined && !Object.hasOwn(RESTORE_AGES, age)) refuse(400, 'body', 'restore_age: day, week, month or all');
      for (const k of flags) if (typeof b[k] !== 'boolean') refuse(400, 'body', `${k}: true or false`);
      if (al !== undefined && !ALERTS.includes(al)) refuse(400, 'body', 'alerts: all, people or none');
      if (t !== undefined && !TIER_NEW.has(t)) refuse(400, 'body', 'new_tier: own, friend or quiet');
      if (cur !== undefined && cur !== null && !CURRENCIES.includes(cur)) refuse(400, 'body', `currency: one of ${CURRENCIES.join(', ')}`);
      if (v === undefined) {} else if (v === null || v === '' || v === DEFAULT_RELAY) delete data.settings.relay;
      else if (typeof v === 'string' && goodRelay(v.trim().toLowerCase())) {
        data.settings.relay = v.trim().toLowerCase();
        data.settings.relays = [data.settings.relay, ...added().filter((x) => x !== data.settings.relay)].slice(0, ADDED_MAX);
      }
      else refuse(400, 'body', `relay: a host name, as relay.example.org (a port after a colon if not the usual)`);
      if (b['seen_receipts'] !== undefined) data.settings.seen = b['seen_receipts'];
      if (al !== undefined || b['notify'] !== undefined) { data.settings.alerts = al ?? (b['notify'] ? 'all' : 'none'); delete data.settings.notify; }
      if (b['new_presence'] !== undefined) data.settings.new_presence = b['new_presence'];
      if (b['relay_media'] !== undefined) data.settings.relay_media = b['relay_media'];
      if (b['ring_calls'] !== undefined) {
        if (b['ring_calls']) delete data.settings.ring_calls; else data.settings.ring_calls = false;
        if (sb && !b['ring_calls'] && beacon.on) pageSay(false);   // a standby: the seat rings it no more
      }
      if (t !== undefined) data.settings.new_tier = t;
      if (age !== undefined) data.settings.restore_age = age;
      if (b['wallet'] !== undefined) data.settings.wallet = b['wallet'];
      if (b['prices'] !== undefined) data.settings.prices = b['prices'];
      if (b['market'] !== undefined) data.settings.market = b['market'];
      // GIF search through the relay (gifs.mjs): this device's choice, off by default, never synced.
      if (b['gif_search'] !== undefined) { if (b['gif_search']) data.settings.gif_search = true; else delete data.settings.gif_search; }
      if (cur !== undefined) { if (cur === null) delete data.settings.currency; else data.settings.currency = cur; }
      saveData(); changed();
      return settingsAll();
    }),
    // The signed registry's relays (sigelo.ai/relays.json, verified; fetched at most once a day): the page's picker.
    'GET /api/relays': async () => ({ relays: await carrier.registryRelays() }),
    // The relay picker's Test (UI-API.md): does this host answer as a relay, before it is used.
    'POST /api/relays/test': async (b) => {
      const v = typeof b['relay'] === 'string' ? b['relay'].trim().toLowerCase() : '';
      if (!goodRelay(v)) refuse(400, 'body', 'relay: a host name, as relay.example.org (a port after a colon if not the usual)');
      return carrier.probeRelay(v);
    },
    // Agents (ENROL.md): the keeper's workers; a one-time code for worker i (the next free); revoke; rename.
    'GET /api/agents/workers': () => workers(),
    'POST /api/agents/enrol-code': (b) => serial(async () => {
      seatHere();
      if (!enrolFile) refuse(404, 'route', 'no enrolment here');
      const name = b['name'];
      if (typeof name !== 'string' || !AGENT_NAME.test(name)) refuse(400, 'body', 'name: lowercase letters, digits, _ and -, at most 64');
      const k = await keeperOr();
      const same = Object.entries(k.workers).find(([, w]) => w.name === name && w.revoked === undefined && w.retired === undefined);
      if (same) refuse(409, 'name_taken', `${name} is worker ${same[0]} already: another name`);
      const used = Object.keys(k.workers).map(Number), i = used.length ? Math.max(...used) + 1 : 0;
      return await enrolCode(b, k, { i, n: 0, name });
    }),
    // Retire (design/did-reuse.md): the agent is no longer needed; its DID stays reusable (Reuse). Live (its contact here)
    // and handover not false: it is asked for its handover (handover.mjs), kept sealed once it comes. Its contact stays: a
    // forget is for good, and the same DID pairs again over it at the reuse.
    'POST /api/agents/retire': (b) => serial(async () => {
      seatHere();
      const k = await keeperOr(), i = b['worker'], w = workerOf(k, i), want = b['handover'];
      if (want !== undefined && typeof want !== 'boolean') refuse(400, 'body', 'handover: true (ask it for its handover, the default) or false (key only)');
      if (w.revoked !== undefined) refuse(409, 'revoked', `worker ${i} (${w.name}) is revoked: it stays so`);
      if (w.retired !== undefined) refuse(409, 'retired', `worker ${i} (${w.name}) is retired already`);
      if (w.placed === 'device') refuse(409, 'device', `${w.name} is a device: remove it under Devices`);
      const e = [...enrolling.values()].filter((x) => x.worker === i).at(-1);
      if ((e && LIVE.has(e.state)) || [...issuedLive.values()].some((f) => f.i === i)) refuse(409, 'enrolling', `${w.name} is still being enrolled: cancel that first`);
      const c = contactOfWorker(w), t = nowS();
      let handover = 'none', why = null;
      if (c && want !== false && hoFile) {
        try { await HO.ask({ carrier, file: hoFile, i, n: w.n ?? 0, original: w.original, to: c.did }); handover = 'asked'; } catch (err) { why = { check: err.check ?? 'handover', detail: err.message }; }
      } else if (hoFile) HO.drop(hoFile, i, t, carrier.platform);
      await K.update((x) => { if (x.workers[i]) x.workers[i].retired = t; });
      changed();
      return { worker: i, name: w.name, retired: t, handover, ...(why && { why }) };
    }),
    // Reuse (design/did-reuse.md): a retired worker's DID placed again by a one-time code, as enrol-code. With its handover
    // kept (ready): the same key unless rotate; without (none, asked): its next key, rotation n+1 (the old copy may still run).
    'POST /api/agents/reuse': (b) => serial(async () => {
      seatHere();
      if (!enrolFile) refuse(404, 'route', 'no enrolment here');
      const k = await keeperOr(), i = b['worker'], w = workerOf(k, i), name = b['name'] ?? w.name;
      let rotate = b['rotate'];
      if (w.revoked !== undefined) refuse(409, 'revoked', `worker ${i} (${w.name}) is revoked, and a revoked agent is never placed again`);
      if (w.retired === undefined) refuse(409, 'not_retired', `worker ${i} (${w.name}) is not retired: retire it first`);
      if (typeof name !== 'string' || !AGENT_NAME.test(name)) refuse(400, 'body', 'name: lowercase letters, digits, _ and -, at most 64');
      if (rotate !== undefined && typeof rotate !== 'boolean') refuse(400, 'body', 'rotate: true (its old copy may still run: its next key) or false');
      const same = Object.entries(k.workers).find(([j, x]) => Number(j) !== i && x.name === name && x.revoked === undefined && x.retired === undefined);
      if (same) refuse(409, 'name_taken', `${name} is worker ${same[0]} already: another name`);
      // A cluster worker (agent seats): its FULL nodes keep its key and cluster keeper, and a `seat take --force` there
      // makes one the DID again: its next key unless the list it last told shows every FULL node revoked.
      if (w.cluster === true) {
        const full = fullNodes(w);
        if (rotate === false && full !== 0) refuse(409, 'cluster_full', `${w.name} is a cluster worker${full === null ? ' whose node list is not known here' : ` with ${full} FULL node${full === 1 ? '' : 's'} not revoked`}: they hold its key, so it is reused with its next key (revoke them under its nodes first to keep this one)`);
        if (rotate === undefined) rotate = full !== 0;
      }
      const st = hstate(i), ready = st.state === 'ready' && typeof st.entry?.sealed === 'string', n = (w.n ?? 0) + (rotate === true || !ready ? 1 : 0);
      if (n > E.MAX_N) refuse(409, 'rotation', `worker ${i} has used its ${E.MAX_N} rotations: enrol a new agent`);
      const { sealed, ...meta } = ready ? st.entry : {};
      const r = await enrolCode(b, k, { i, n, name, handover: ready ? sealed : undefined, meta: ready ? meta : null, reused: true });
      if (ready) HO.drop(hoFile, i, nowS(), carrier.platform);
      return { ...r, rotated: n > (w.n ?? 0), handover: ready };
    }),
    // The optional words switch: the human's answer for an enrolment that holds its key until it.
    'POST /api/agents/enrol-words': (b) => serial(async () => {
      const e = enrolling.get(String(b['id'])) ?? refuse(404, 'enrol', 'no such enrolment on this page');
      if (typeof b['match'] !== 'boolean') refuse(400, 'body', 'match: true (the agent\'s machine shows the same four words) or false');
      if (!LIVE.has(e.state)) refuse(409, 'enrol_state', `this enrolment is ${e.state}`);
      e.wordsOk = b['match'];
      pend((x) => { if (x.issued[e.id]) x.issued[e.id].words_ok = b['match']; });
      await agentRound();
      if (!b['match']) {
        const f = pend((x) => { const y = x.issued[e.id]; delete x.issued[e.id]; return y ?? null; });
        await unplace(e.worker, e.name, f);
        if (e.temp) { try { await carrier.forget(e.temp); } catch {} }
        Object.assign(e, { state: 'failed', check: 'device_words', detail: 'The four words differed: its key was not sent, and the code is dropped. Make a new one.' });
      }
      changed();
      return pub(e);
    }),
    // "Try now": the automatic tries paused for the day; the human's goes now.
    'POST /api/pow/try': (b) => serial(async () => {
      const r = await carrier.tryNow({ confirmed: b['pow_confirmed'] === true });
      live.powCapped = null; live.powConfirm = null; keepOffline(); changed();
      return r;
    }),
    // Cancel an enrolment in any state before it is done (0.1.17: a stale "k (enrolling)" could not be removed): the
    // pending entry dropped, the temporary contact forgotten, the code withdrawn. Its worker leaves the roster (the
    // index free again), or is marked revoked once its key may have gone (sent once, or being sent).
    'POST /api/agents/cancel': (b) => serial(async () => {
      seatHere();
      if (!enrolFile) refuse(404, 'route', 'no enrolment here');
      const id = String(b['id'] ?? ''), e = enrolling.get(id);
      await look();
      const f = pend((x) => { const y = x.issued[id]; if (y) delete x.issued[id]; if (y?.temp && x.told) delete x.told[y.temp]; return y ?? null; });
      if (!f && !(e && LIVE.has(e.state))) refuse(404, 'enrol', 'no such enrolment pending here (done, expired or cancelled)');
      if (f?.done) refuse(409, 'enrol_state', 'this enrolment is done: revoke the agent instead');
      // The code withdrawn at the relay in every state: it stays parked there until the grant (a machine could fetch it again).
      const code = e?.code ?? f?.short_hash;
      if (code) { try { await carrier.cancelInvite(code, f?.relay ? { relay: f.relay } : {}); } catch {} }
      const temp = e?.temp ?? f?.temp ?? carrier.answeredBy(id);
      // The machine told first (enrol_cancelled), so its next enrol --finish is refused in one line instead of waiting.
      if (temp) { try { await E.tellCancelled(carrier, temp); } catch {} try { await carrier.forget(temp); } catch {} }
      const i = e?.worker ?? f?.i, keyWent = f?.sent_at !== undefined || f?.needs_send !== undefined || e?.state === 'sending', t = nowS();
      // A reuse's handover kept again only while its key never went; else the worker is revoked below: nothing kept for it.
      if (!keyWent) keepBack(f);
      else if (hoFile && Number.isSafeInteger(i)) HO.drop(hoFile, i, t, carrier.platform);
      let revoked = null;
      if (Number.isSafeInteger(i)) {
        await K?.update((k) => {
          const w = k.workers[i];
          if (!w || w.placed !== 'remote' || w.revoked !== undefined) return;
          // A reuse's code (its index placed before): back to retired, never off the roster (Enrol would place it again).
          if (keyWent) { w.revoked = t; revoked = t; } else if (w.reused !== undefined) retiredAgain(w); else delete k.workers[i];
        });
      }
      if (e) Object.assign(e, { state: 'failed', check: 'cancelled', detail: 'Cancelled: the code no longer works and nothing more is sent.' });
      await look();
      changed();
      return { id, worker: i ?? null, cancelled: true, revoked, forgot: temp ?? null };
    }),
    'POST /api/agents/revoke': (b) => serial(async () => {
      seatHere();
      const k = await keeperOr(), i = b['worker'], w = workerOf(k, i);
      if (w.revoked !== undefined) refuse(409, 'revoked', `worker ${i} (${w.name}) is revoked already`);
      if (w.placed === 'device') refuse(409, 'device', `${w.name} is a device: revoke it under Devices (it is told to delete its keys)`);
      const e = [...enrolling.values()].filter((x) => x.worker === i).at(-1);
      // A code nobody answered: cancelled, the index free again. Anything further: the worker may hold its key: revoked.
      // A reuse's code (its index placed before): back to retired, its handover kept again.
      if (e?.state === 'code' && w.reused !== undefined) {
        try { await carrier.cancelInvite(e.code); } catch {}
        const f = pend((x) => { const y = x.issued[e.id]; delete x.issued[e.id]; return y ?? null; });
        keepBack(f);
        let t = nowS();
        await K.update((x) => { if (x.workers[i]) t = retiredAgain(x.workers[i]); });
        e.state = 'expired';
        changed();
        return { worker: i, name: w.name, cancelled: true, revoked: null, forgot: null, retired: t };
      }
      if (e?.state === 'code') {
        try { await carrier.cancelInvite(e.code); } catch {}
        pend((x) => { delete x.issued[e.id]; });
        await K.update((x) => { delete x.workers[i]; });
        e.state = 'expired';
        changed();
        return { worker: i, name: w.name, cancelled: true, revoked: null, forgot: null };
      }
      if (e && LIVE.has(e.state)) { pend((x) => { delete x.issued[e.id]; }); e.state = 'failed'; e.check = 'revoked'; if (e.temp) { try { await carrier.forget(e.temp); } catch {} } }
      // One made before a restart (only the pending file knows it): dropped too, its temporary contact forgotten.
      for (const [id, f] of [...issuedLive].filter(([, y]) => y.i === i)) {
        pend((x) => { delete x.issued[id]; });
        const temp = f.temp ?? carrier.answeredBy(id);
        if (temp) { try { await carrier.forget(temp); } catch {} }
      }
      const c = contactOfWorker(w);
      if (c) await carrier.forget(c.did);
      const t = nowS();
      await K.update((x) => { if (x.workers[i]) { x.workers[i].revoked = t; delete x.workers[i].retired; } });
      // Compromised: a handover kept for it is let go (never placed again, never with that state).
      if (hoFile) HO.drop(hoFile, i, t, carrier.platform);
      changed();
      return { worker: i, name: w.name, cancelled: false, revoked: t, forgot: c?.did ?? null, attested_until: w.until ?? w.attestation?.body?.exp ?? null };
    }),
    'POST /api/agents/rename': (b) => serial(async () => {
      seatHere();
      const k = await keeperOr(), i = b['worker'], w = workerOf(k, i), name = b['name'];
      if (typeof name !== 'string' || !AGENT_NAME.test(name)) refuse(400, 'body', 'name: lowercase letters, digits, _ and -, at most 64');
      const same = Object.entries(k.workers).find(([j, x]) => Number(j) !== i && x.name === name && x.revoked === undefined && x.retired === undefined);
      if (same) refuse(409, 'name_taken', `${name} is worker ${same[0]} already: another name`);
      const c = contactOfWorker(w);
      if (c && c.name !== name) carrier.rename(c.did, name);
      if (c) await hostName(c, name);
      await K.update((x) => { if (x.workers[i]) x.workers[i].name = name; });
      changed();
      return { worker: i, name };
    }),
    // Links (LINKS.md). The operator's: link, unlink, the list. This identity's introductions: answer, allow.
    'GET /api/links': () => linkCall(() => {
      const r = L.list({ carrier, file: linksFile }), cs = carrier.contacts().contacts;
      return { ...r, received: r.received.map((x) => ({ ...x, quiet: cs.find((c) => c.did === x.from)?.tier === 'quiet' })) };
    }),
    'POST /api/link': (b) => serial(() => linkCall(async () => {
      const str = (k, need = false) => {
        const v = b[k];
        if (v === undefined || v === null || (v === '' && !need)) return need ? refuse(400, 'body', `${k}: required`) : undefined;
        return typeof v === 'string' ? v : refuse(400, 'body', `${k}: a string`);
      };
      const days = b['days'];
      if (days !== undefined && days !== null && !Number.isSafeInteger(days)) refuse(400, 'body', 'days: whole days, 1 to 365');
      const tierA = str('tier_a'), tierB = str('tier_b'), note_ = str('note'), relay = str('relay'), nameA = str('name_a'), nameB = str('name_b');
      const rec = await L.link({ carrier, file: linksFile, a: str('a', true), b: str('b', true), purpose: str('purpose', true), ...(tierA && { tierA }), ...(tierB && { tierB }), ...(nameA && { nameA }), ...(nameB && { nameB }),
        ...(typeof days === 'number' && { days }), ...(note_ && { note: note_ }), ...(relay && { relay }) });
      const { code: _c, steps: _s, exp: _e, ttl: _t, ...out } = rec;
      return out;
    })),
    'POST /api/unlink': (b) => serial(() => linkCall(async () => {
      if (typeof b['id'] !== 'string' || b['id'] === '') refuse(400, 'body', 'id: a link id');
      const r = await L.unlink({ carrier, file: linksFile, id: b['id'] });
      return { id: r.id, status: r.status, role: r.role, ...(r.name !== undefined && { name: r.name, forgot: r.forgot }) };
    })),
    'POST /api/links/answer': async (b) => {
      const id = b['id'], accept = b['accept'], tell = b['tell'], tier = b['tier'];
      if (typeof id !== 'string' || id === '' || typeof accept !== 'boolean') refuse(400, 'body', 'id: an introduction; accept: true or false');
      if (tell !== undefined && typeof tell !== 'boolean') refuse(400, 'body', 'tell: true or false');
      if (tier !== undefined && tier !== 'friend' && tier !== 'quiet') refuse(400, 'body', 'tier: friend or quiet (an introduced agent is never own)');
      const r = await serial(() => linkCall(async () => L.answer({ carrier, file: linksFile, id, accept, tell: tell === true, ...(typeof tier === 'string' && { tier }) })));
      if (r.status === 'refused') return r;
      // Carried out now (it needs the session): accepted (paired, filed with the link), or the refusal told.
      const h = await linkRound(10), bad = h?.refused.find((x) => x.id === r.id && x.check !== 'link_refused');
      const filed = carrier.contacts().contacts.find((c) => !c.revoked && c.link?.id === r.id && c.link.linked_by === r.from);
      return { ...r, status: filed ? 'linked' : bad ? 'failed' : accept ? r.status : 'refused', ...(bad && !filed && { check: bad.check, detail: bad.detail }) };
    },
    'POST /api/links/allow': (b) => serial(() => linkCall(async () => {
      const contact = b['contact'], allow = b['allow'], tier = b['tier'], days = b['days'];
      if (typeof contact !== 'string' || contact === '' || typeof allow !== 'boolean') refuse(400, 'body', 'contact: a DID; allow: true or false');
      if (tier !== undefined && tier !== 'friend' && tier !== 'quiet') refuse(400, 'body', 'tier: friend or quiet');
      if (days !== undefined && days !== null && !Number.isSafeInteger(days)) refuse(400, 'body', 'days: whole days');
      return allow ? L.allow({ carrier, file: linksFile, contact, ...(typeof tier === 'string' && { tier }), ...(typeof days === 'number' && { days }) })
        : L.deny({ carrier, file: linksFile, contact });
    })),
    // Relay controls paired, their four words not confirmed (the terminal's y/N, here on the page).
    'GET /api/controls': () => ({ pending: hooks.controls?.pending() ?? [] }),
    // Not serial: a refusal forgets the control's contact through serial itself.
    'POST /api/controls/confirm': async (b) => {
      const name = b['name'], match = b['match'];
      if (typeof name !== 'string' || name === '' || typeof match !== 'boolean') refuse(400, 'body', 'name: a control\'s name; match: true (the app shows the same four words) or false');
      if (!hooks.controls || !(await hooks.controls.confirm(name, match))) refuse(404, 'control_unknown', `no control ${JSON.stringify(name)} waits for its four words`);
      return { name, confirmed: match, ...(!match && { forgotten: true }) };
    },
  };
  // Transfers: the routes exist only where the host moves files (hooks.transfers).
  // Calls (UI-API.md "Calls"): the Line's routes; a person present, never an agent (agents calling: later). Every write is
  // refused once the seat went to another device (it would log in as you beside it).
  const callRouteSet = callRoutes({
    line, contactOf: (v) => { const x = contactOf(v); return liveContact(x.did) ?? refuse(404, 'not_contact', 'not a contact'); },
    callable: (c) => {
      if (!personOf(c)) return { check: 'call_agent', message: 'calls are between people: no calls to or from an agent' };
      if (c.re_pair) return { check: 'call_pairing', message: 'pair again first' };
      // A standby knows no presence (the seat has it): its ring goes through the seat and rings out if they are away.
      if (!sb && c.online !== true) return { check: 'call_offline', message: `${c.name} is not online now` };
      return true;
    },
    stun: (c) => stunOf(carrier.relay, c?.relay),
    turn: () => (globalThis.process?.env?.SIGELO_TURN === 'off' ? null : carrier.turnServer?.() ?? null),   // SIGELO_TURN=off: STUN alone (the transfer engine reads it too)
    policy: relayMedia,
    can: { speaker: typeof CH.speaker === 'function', mic: typeof CH.mic === 'function', ring: typeof CH.alert === 'function', ringback: typeof CH.ringback === 'function', route: typeof CH.route === 'function' },
    hooks: { speaker: CH.speaker, mic: CH.mic, micSettings: CH.micSettings, route: CH.route },
    allow: (c, on) => { if (on === null) delete data.calls[c.did]; else data.calls[c.did] = on; saveData(); changed(); },
    allowOf: (c) => canCall(c),
  });
  for (const [k, f] of Object.entries(callRouteSet)) routes[k] = k.startsWith('POST ') ? (b, q) => gone(() => f(b, q))() : f;
  if (MK) Object.assign(routes, marketRoutes({ M: MK, serial, refuse, changed }), trustRoutes({ T: TR, serial, refuse, changed }), rentalRoutes({ R: RN, serial, refuse, changed }));
  if (MK) wrapEntries(routes, RN);
  // A standby (the seat sells): its Market tab, shown by the synced switch, says where to go instead of 404.
  else if (sb) for (const k of Object.keys(marketRoutes({ M: null, serial, refuse, changed }))) routes[k] = () => refuse(409, 'standby', `Do this on ${seatName()}: this device reads through it.`);
  if (DL) Object.assign(routes, dealRoutes({ D: DL, serial, refuse, changed }));
  else if (sb) for (const k of Object.keys(dealRoutes({ D: null, serial, refuse, changed }))) routes[k] = () => refuse(409, 'standby', `Do this on ${seatName()}: this device reads through it.`);
  if (PF) Object.assign(routes, profileRoutes({ PF, M: MK, serial, refuse, changed }));
  if (sb) { const get = routes['GET /api/calls']; routes['GET /api/calls'] = (b, q) => { const r = get(b, q); if (q?.get?.('rtc') === '1') pagePolled(); return r; }; }
  // A file of a chat (the bubble's Save to Downloads, Save to gallery, Open, a thumbnail): its bytes, for the page to put where
  // the operator takes it from (the Android app: Downloads or the gallery through the shell's MediaStore; a tab or a
  // computer's page: a download). By its chat message (n: a file received; on the phone a photo, voice message or file sent,
  // the copy the chat keeps; a photo or voice message received, its transfer's file), its transfer (id), or a group of
  // contacts' message of mine (group, mid: the copy the app kept, data.gkept). Only this identity's received files or the
  // chat's own copy, at most FILE_DATA_MAX. On the phone a file received is the app's own (doc:). One in Downloads (an app of
  // before put it there): 409 in_downloads, unless any=1 where the host reads it back (Save to gallery). Never remote.
  routes['GET /api/files/data'] = async (_, q) => {
    let path = null, name = null, size = 0, doc = null;
    const n = q.get('n'), id = q.get('id'), any = q.get('any') === '1', grp = q.get('group'), orf = q.get('orphan');
    const tlist = () => (transfers ? transfers.lib.list({ carrier, identity: hooks.transfers.identity }) : { in: [], out: [] });
    if (orf !== null) {
      // A deleted chat's file kept (Files → From a deleted chat).
      const o = Object.hasOwn(data.orphans, orf) ? data.orphans[orf] : refuse(404, 'file_unknown', 'no file of a deleted chat by that id');
      ({ name, size } = o);
      if (o.doc !== undefined) { if (typeof hooks.transfers?.bytes !== 'function') refuse(404, 'file_unknown', `${name} is not kept on this device`); doc = o.doc; } else path = o.path;
    } else if (grp !== null) {
      const k = data.gkept[grp]?.[q.get('mid') ?? ''] ?? refuse(404, 'file_unknown', 'no copy of that group message is kept on this device');
      if (typeof hooks.transfers?.bytes !== 'function') refuse(404, 'file_unknown', `${k.name} is not kept on this device`);
      ({ name, size, doc } = k);
    } else if (n !== null) {
      const k = Number(n), r = Number.isSafeInteger(k) ? recs.find((x) => x.n === k && (x.kind === 'in' || x.kind === 'out') && (x.file || x.photo || x.voice)) : undefined;
      if (!r) refuse(404, 'file_unknown', 'no file in that message');
      const m = r.file ?? r.photo ?? r.voice;
      ({ name, size } = m);
      if (r.kind === 'out' && typeof r.doc !== 'string' && typeof r.saved === 'string') path = r.saved;   // back by Get again
      else if (r.kind === 'out') {
        if (typeof r.doc !== 'string' || typeof hooks.transfers?.bytes !== 'function') refuse(404, 'file_unknown', `${name} is not kept on this device`);
        doc = r.doc;
      } else if (r.file || typeof r.saved === 'string') path = typeof r.saved === 'string' ? r.saved : null;   // a field kept at receipt (the text holds the sender's file name)
      else {
        const t = tlist().in.find((x) => x.sha256 === m.sha256 && x.from === r.did && x.state === 'done') ?? refuse(404, 'file_unknown', `${name}: its full file has not come`);
        ({ name, size } = t); path = t.saved ?? null;
      }
    } else if (id !== null) {
      if (!transfers) refuse(404, 'transfer_unknown', 'no transfers here');
      if (!/^[0-9a-f]{32}$/.test(id)) refuse(400, 'body', 'id: a transfer id (32 hex digits)');
      const r = tlist().in.find((x) => x.id === id && x.state === 'done') ?? refuse(404, 'transfer_unknown', 'no file received by that transfer');
      ({ name, size } = r); path = r.saved ?? null;
    } else refuse(400, 'body', 'n: a chat message, id: a transfer, or orphan: a deleted chat\'s file');
    if (size > FILE_DATA_MAX) refuse(409, 'file_too_large', `${name} is over ${FILE_DATA_MAX / 2 ** 20} MiB: open it where it was saved`);
    let bytes;
    if (doc === null && typeof path === 'string' && path.startsWith(DOC_SAVED)) {
      if (typeof hooks.transfers?.bytes !== 'function') refuse(404, 'file_unknown', `${name} is not kept on this device`);
      doc = path.slice(DOC_SAVED.length);
    }
    if (doc !== null) {
      try { bytes = await hooks.transfers.bytes(doc); } catch { refuse(404, 'file_gone', `${name} is not on this device any more`); }
    } else if (typeof path === 'string' && path.startsWith('content:')) {
      if (!any || typeof hooks.transfers?.rec?.read !== 'function') refuse(409, 'in_downloads', `${name} is in Downloads already`);
      try { bytes = await hooks.transfers.rec.read(path); } catch { refuse(404, 'file_gone', `${name} is not in Downloads any more`); }
    } else {
      const base = carrier.filesDir, rel = typeof path === 'string' && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : null;
      if (rel === null || rel.startsWith('.') || rel.split('/').includes('..')) refuse(404, 'file_unknown', 'not a file received here');
      bytes = carrier.platform.files.read(path) ?? refuse(404, 'file_gone', `${name} is not here any more`);
    }
    if (bytes.length > FILE_DATA_MAX) refuse(409, 'file_too_large', `${name} is over ${FILE_DATA_MAX / 2 ** 20} MiB: open it where it was saved`);
    return { name, size: bytes.length, data: b64(bytes) };
  };
  // Files of a deleted chat (UI-API.md): kept counts what deleting a chat would delete (contact; forget=1: with its group
  // transfers; group: a group of contacts left; none: every chat); orphans lists those kept when the sheet's box was
  // unticked, each opened, saved (files/data?orphan=) or deleted here; delete {all: true} deletes every one.
  routes['GET /api/files/kept'] = (_, q) => {
    const c = q.get('contact'), g = q.get('group');
    const list = g !== null ? keptFiles({ gid: g }) : keptFiles({ did: c === null ? null : contactOf(c).did, groups: q.get('forget') === '1' });
    return { count: list.length, bytes: list.reduce((a, f) => a + f.size, 0) };
  };
  const orphansOut = () => {
    const files = Object.entries(data.orphans).map(([id, o]) => ({ id, name: o.name, size: o.size, chat: o.chat ?? null, dir: o.dir, at: o.at ?? 0,
      // open: the host opens it itself (the phone: a file the shell keeps), else the page opens its bytes.
      open: o.doc !== undefined && typeof hooks.transfers?.open === 'function' })).sort((a, b) => b.at - a.at);
    return { files, count: files.length, bytes: files.reduce((a, f) => a + f.size, 0) };
  };
  routes['GET /api/files/orphans'] = () => orphansOut();
  routes['POST /api/files/orphans/delete'] = (b) => serial(async () => {
    const all = b['all'] === true, id = b['id'];
    if (!all && (typeof id !== 'string' || !Object.hasOwn(data.orphans, id))) refuse(b['id'] === undefined ? 400 : 404, b['id'] === undefined ? 'body' : 'file_unknown', 'id: a deleted chat\'s file (GET /api/files/orphans), or all: true');
    const gone = all ? Object.entries(data.orphans) : [[id, data.orphans[id]]];
    for (const [k] of gone) delete data.orphans[k];
    saveData();
    for (const [, o] of gone) { if (o.doc !== undefined) await letGo(o.doc); else await dropReceived(o.path); }
    changed();
    return { deleted: gone.length, ...orphansOut() };
  });
  if (typeof hooks.transfers?.open === 'function') {
    routes['POST /api/files/orphans/open'] = (b) => {
      const o = typeof b['id'] === 'string' && Object.hasOwn(data.orphans, b['id']) ? data.orphans[b['id']] : refuse(404, 'file_unknown', 'no file of a deleted chat by that id');
      if (o.doc === undefined) refuse(409, 'file_bytes', `${o.name}: open it by its bytes (GET /api/files/data?orphan=)`);
      return Promise.resolve(hooks.transfers.open(o.doc, o.name)).then(() => ({ opened: b['id'] }));
    };
  }
  if (transfers) Object.assign(routes, transferRoutes({ X: transfers.lib, engine: transfers.engine, host: hooks.transfers, carrier, identity: hooks.transfers.identity, serial, contactOf, changed, record, letGo, groups: G && groupsFile ? { G, file: groupsFile, list: groupsList, fwdMark, keep: gkeep } : null }));
  if (G) Object.assign(routes, groupRoutes);
  // GIFs (gifs.mjs): search through this identity's relay, opt-in; sent as a file message; Recent and Favourites kept here.
  Object.assign(routes, gifRoutes({ carrier, data, saveData, store, refuse, serial, routes, rec: transfers ? hooks.transfers?.rec ?? null : null, isHome: (x) => G2 && groups2File ? isHome(x) : false, changed }));
  // Home groups beside them: the list adds them; a shared route goes where homeAsked says.
  if (G2 && groups2File) {
    for (const [k, f] of Object.entries(homeRoutes)) { const g1 = routes[k]; routes[k] = g1 ? (b, q) => (homeAsked(k, b, q) ? f(b, q) : g1(b, q)) : f; }
    const g1List = routes['GET /api/groups'];
    routes['GET /api/groups'] = async (b, q) => {
      const r = g1List ? await g1List(b, q) : { tier: null, groups: [], notices: data.gnotices.slice() };
      return { ...r, groups: [...r.groups, ...homeList()], home: { relay: carrier.relay } };
    };
  }
  // A standby's tap on a mirrored file (multi-device M2): the seat sends its bytes; GET /api/files/data reads them once here.
  routes['POST /api/files/fetch'] = (b) => serial(async () => {
    const d = contactOf(b['contact']).did, n = b['n'];
    const r = Number.isSafeInteger(n) ? recs.find((x) => x.n === n && x.did === d && x.file) : undefined;
    if (!r) refuse(404, 'file_unknown', 'no file in that message');
    if (typeof r.saved === 'string') return { here: true };
    if (!sb || r.fetch === undefined) refuse(409, 'file_unknown', 'not a file to ask for: it is here or nowhere');
    await sb.fetch(r.fetch);
    return { asked: true, from: seatName() };
  });
  // ---- Storage (design/storage.md; UI-API.md "Storage"). What this device holds per chat (the history's lines, the media's
  // bytes by kind), freed here or on all my devices (the bytes go, the message stays as a stub: freed), messages deleted at
  // three scopes (here; all my devices: a storage/free record of the seat sync, sync.mjs; everywhere: BOTH_LABEL to the
  // contact, only while both agreed), the auto-rules swept hourly, Get again (the seat for a standby's mirrored file, else the
  // contact, who may send it or not). data.storage: { rules: {days, cap}, chats: did → {keep?, days?}, frees: id → the free
  // records this seat projects (FREE_KEEP_S), done: id → when applied here, asked: sha256 → {did, n, at, state, …}, hunts and
  // hunted (Get again among my devices, below), last: the last sweep }. data.both: did → {state: off | mine | theirs | on, at}. The contact is never told what was freed here.
  const FREE_KEEP_S = 30 * DAY;
  data.storage = { rules: { days: 0, cap: 0 }, ...(typeof data.storage === 'object' && data.storage !== null ? data.storage : {}) };
  for (const k of ['chats', 'frees', 'done', 'asked', 'hunts', 'hunted']) if (typeof data.storage[k] !== 'object' || data.storage[k] === null) data.storage[k] = {};
  const ST = data.storage;
  const canFree = () => hooks.dropFiles === true;
  const bothState = (did) => data.both[did]?.state ?? 'off';
  const isMsg = (r) => r.kind === 'in' || r.kind === 'out';
  const tlistAll = () => (transfers ? transfers.lib.list({ carrier, identity: hooks.transfers.identity }) : { in: [], out: [] });
  const lineBytes = (r) => JSON.stringify(r).length + 1;
  const freeId = () => hexOf(6);
  const noFree = () => refuse(409, 'storage_keeps', 'This computer keeps the files where they were saved: delete them there.');
  /** The history written again from recs (a free, a delete): the folded lines, each once. */
  function rewrite() {
    store.clearHistory();
    for (const x of recs) store.append(JSON.stringify(x) + '\n');
    outById.clear();
    for (const x of recs) if (x.kind === 'out' && x.id) outById.set(x.id, x);
    bidx.clear();
    changed();
  }
  /** The bytes a message holds here beyond its line → { size, doc } | { size, saved, sha? } | null (none, or freed). */
  function heldOf(r, L) {
    if (!isMsg(r) || r.freed) return null;
    const m = r.photo ?? r.voice ?? r.file;
    if (!m) return null;
    // saved on a sent one or a photo or voice message: its bytes came back by Get again (from a device of mine or the contact).
    if (r.kind === 'out') return typeof r.doc === 'string' && r.doc !== '' ? { size: Number(m.size) || 0, doc: r.doc } : typeof r.saved === 'string' ? { size: Number(m.size) || 0, saved: r.saved } : null;
    if (r.file || typeof r.saved === 'string') return typeof r.saved === 'string' ? { size: Number(m.size) || 0, saved: r.saved } : null;
    const t = L.in.find((x) => x.sha256 === m.sha256 && x.from === r.did && x.state === 'done');
    return t && typeof t.saved === 'string' ? { size: Number(t.size) || 0, saved: t.saved } : null;
  }
  /** The media held here (a chat's, did null: every chat's), each file once: [{ r, did, at, size, kind, key, doc | saved }]. */
  function entries(did = null) {
    const L = tlistAll(), out = [], seen = new Set();
    for (const r of recs) {
      if (did !== null && r.did !== did) continue;
      const x = heldOf(r, L);
      if (!x) continue;
      const key = x.doc !== undefined ? `d:${x.doc}` : `p:${x.saved}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ r, did: r.did, at: r.at ?? 0, kind: mediaKind(r) ?? 'other', key, ...x });
    }
    return out;
  }
  // A doc a transfer still sends from, a group message or a deleted chat's file keeps: not freed (letGo's own rule).
  const docBusy = (doc) => Boolean(transfers?.engine.st((s) => Object.values(s.out).some((x) => x.file === doc)))
    || Object.values(data.gkept).some((g) => Object.values(g).some((k) => k.doc === doc)) || Object.values(data.orphans).some((o) => o.doc === doc);
  /** One entry's bytes freed (its transfer record removed too; the message keeps freed). → whether it went. No rewrite. */
  async function freeEntry(e) {
    if (e.doc !== undefined) { if (docBusy(e.doc)) return false; await letGo(e.doc); } else await dropReceived(e.saved);
    const m = e.r.photo ?? e.r.voice ?? e.r.file;
    if (transfers && e.r.kind === 'in') {
      for (const t of tlistAll().in.filter((x) => x.sha256 === m.sha256 && x.from === e.r.did && x.state === 'done')) { try { transfers.lib.forget({ carrier, identity: hooks.transfers.identity, id: t.id, engine: transfers.engine }); } catch {} }
    }
    e.r.freed = nowS(); delete e.r.doc; delete e.r.saved;
    return true;
  }
  /** Entries freed in turn, the history written once. → { files, freed (bytes) }. */
  async function freeList(list) {
    let files = 0, bytes = 0;
    for (const e of list) if (await freeEntry(e)) { files++; bytes += e.size; }
    if (files) rewrite();
    return { files, freed: bytes };
  }
  /** Messages of chat did that pick() takes: their bytes freed (where this host frees), then the lines gone. → { deleted, freed }. */
  async function dropMsgs(did, pick) {
    const gone = recs.filter((r) => isMsg(r) && r.did === did && pick(r));
    if (!gone.length) return { deleted: 0, freed: 0 };
    let bytes = 0;
    if (canFree()) { const L = tlistAll(); for (const r of gone) { const x = heldOf(r, L); if (x && await freeEntry({ r, ...x })) bytes += x.size; } }
    const set = new Set(gone), keep = recs.filter((r) => !set.has(r));
    recs.length = 0; recs.push(...keep);
    rewrite();
    return { deleted: gone.length, freed: bytes };
  }
  const chatsOf = (v) => (v.chat === 'all' ? [...new Set(recs.filter(isMsg).map((r) => r.did))] : [v.chat]);
  // A free record's time is this identity's (at: when the seat took or sent a message; a standby's copy keeps the seat's), so
  // "up to now" takes on every device what was here at that moment, whatever the contact's clock said (iat). own: my own
  // messages only up to it (a clear from the contact: those it had seen).
  const inFree = (v, r) => (r.at ?? 0) <= (r.kind === 'out' && Number.isSafeInteger(v.own) ? v.own : v.upto);
  /** A free record (mine or another device's) applied here once. → { files, freed, deleted }. */
  async function applyFree(id, v) {
    if (ST.done[id] !== undefined) return { files: 0, freed: 0, deleted: 0 };
    ST.done[id] = nowS();
    for (const [k, at] of Object.entries(ST.done)) if (at < nowS() - 4 * FREE_KEEP_S) delete ST.done[k];
    saveData();
    if (v.only) {
      const set = new Set(v.only.map((d) => findMsg(recs, v.chat, d)).filter(Boolean));
      const r = await dropMsgs(v.chat, (x) => set.has(x));
      return { files: 0, ...r };
    }
    if (v.msgs) {
      let deleted = 0, freed = 0;
      // A Delete for both line of the free's own second stays (the line saying this clear may come before its record).
      for (const d of chatsOf(v)) { const r = await dropMsgs(d, (x) => inFree(v, x) && !(x.both && (x.at ?? 0) >= v.at)); deleted += r.deleted; freed += r.freed; }
      return { files: 0, deleted, freed };
    }
    if (!canFree()) return { files: 0, freed: 0, deleted: 0 };
    return { ...(await freeList(entries(v.chat === 'all' ? null : v.chat).filter((e) => inFree(v, e.r)))), deleted: 0 };
  }
  /** "On all my devices": the free record made (the seat projects it; a standby edits it to the seat), applied here at once. */
  /** The seat's free records past FREE_KEEP_S dropped (the sync then deletes them, sync.mjs fold). → whether any went. */
  function pruneFrees() {
    let n = 0;
    for (const [k, x] of Object.entries(ST.frees)) if ((x?.at ?? 0) < nowS() - FREE_KEEP_S) { delete ST.frees[k]; n++; }
    return n > 0;
  }
  async function freeAll(v) {
    const id = freeId();
    pruneFrees();
    if (sb) { try { await sb.edit(`storage/free/${id}`, v); } catch (err) { refuse(409, 'storage_sync', `not sent to ${seatName()}: ${err.message}`); } }
    else { ST.frees[id] = v; saveData(); }
    const r = await applyFree(id, v);
    await ackFree(id);
    return { id, ...r };
  }
  /** A storage record edited where it is kept: the seat's data (projected at its round), a standby's records. */
  async function storageEdit(k, val) {
    saveData();
    if (sb) { try { await sb.edit(k, val); } catch (err) { live.error = `standby: ${err.message}`; } }
    changed();
  }
  /** The auto-rules: age, then the size limit, oldest first (storage.mjs sweepPlan). → { files, freed } | null (this host keeps files). */
  async function sweep() {
    // Hourly (and after a rule changes): old free records go too, with or without a new free (design/storage.md §4).
    if (!sb && pruneFrees()) saveData();
    if (!canFree()) return null;
    const es = entries(null), by = new Map(es.map((e) => [e.key, e]));
    const plan = sweepPlan(es.map((e) => ({ did: e.did, at: e.at, size: e.size, key: e.key })), { rules: ST.rules, chats: ST.chats, now: nowS() });
    const r = await freeList(plan.map((p) => by.get(p.key)));
    if (r.files) { ST.last = { at: nowS(), ...r }; saveData(); }
    return r;
  }
  // A standby's storage records (the seat sync): rules, exceptions and consents shown here, frees applied once.
  function storageIn() {
    if (!sb) return;
    const rs = sb.records().records;
    const rv = rs['storage/rules'];
    ST.rules = rv && rv.del !== true && rv.val ? { days: rv.val.days ?? 0, cap: rv.val.cap ?? 0 } : { days: 0, cap: 0 };
    const chats = {}, both = {}, frees = [];
    for (const [k, r] of Object.entries(rs)) {
      if (r.del === true || !r.val) continue;
      if (k.startsWith('storage/chat/')) {
        const d = k.slice(13);
        if (r.val.keep === 'forever') chats[d] = { keep: 'forever' }; else if (r.val.days) chats[d] = { days: r.val.days };
        if (r.val.both) both[d] = { state: r.val.both };
      } else if (k.startsWith('storage/free/') && ST.done[k.slice(13)] === undefined) frees.push([k.slice(13), r.val]);
    }
    ST.chats = chats; data.both = both; saveData();
    for (const [id, v] of frees) void serial(async () => { await applyFree(id, v); await ackFree(id); }).catch(() => {});
    void serial(() => sweep()).catch(() => {});
  }
  // The seat's side: a standby's storage records written back (sync.mjs writeBack; its copy of a consent never comes).
  function storageBack(w) {
    for (const [k, v] of Object.entries(w)) {
      if (k === 'storage/rules') ST.rules = v ? { days: v.days ?? 0, cap: v.cap ?? 0 } : { days: 0, cap: 0 };
      else if (k.startsWith('storage/chat/')) { const d = k.slice(13); if (v?.keep === 'forever') ST.chats[d] = { keep: 'forever' }; else if (v?.days) ST.chats[d] = { days: v.days }; else delete ST.chats[d]; }
      else if (k.startsWith('storage/free/') && v) {
        // done: the union of every device's acknowledgement (two standbys acking at once: neither lost).
        const id = k.slice(13), done = [...new Set([...(ST.frees[id]?.done ?? []), ...(v.done ?? [])])].slice(0, STORAGE_DONE_MAX);
        ST.frees[id] = { ...v, ...(done.length && { done }) };
        void serial(() => applyFree(id, v)).catch(() => {});
      }
    }
    void serial(() => sweep()).catch(() => {});
  }
  // ---- Delete for both: the consent (bothStep) and the deletes it allows. A line in both chats says each step.
  const BOTH_TEXT = { propose: ['Asks to allow Delete for both', 'You asked to allow Delete for both'], accept: ['Allowed Delete for both', 'You allowed Delete for both'],
    decline: ['Declined Delete for both', 'You declined Delete for both'], off: ['Switched off Delete for both', 'You switched off Delete for both'],
    delete: ['Deleted messages for both', 'You deleted messages for both'], clear: ['Cleared this chat for both', 'You cleared this chat for both'] };
  const bothLine = (v, dir, n) => ({ label: BOTH_LABEL, text: BOTH_TEXT[v.do][dir === 'out' ? 1 : 0], both: { do: v.do, ...(Number.isSafeInteger(n) && { n }) } });
  const againLine = (v) => ({ label: AGAIN_LABEL, text: `Asks for ${v.name ?? 'a file'} again`, again: { sha256: v.sha256, name: v.name ?? null, state: 'asked' } });
  // A seat's Delete for both and Get again lines go to its standbys as it wrote them (design/storage.md §3): the carrier passes
  // these two labels on only from here (carrier.mjs MIRROR_FILED), so a step the seat refused or that changed nothing (no line
  // here: a delete without consent or matching nothing, an accept nobody asked for, a repeated ask) shows none there either.
  // body: the line's own body (a delete: the messages it matched here, so its count). x: the message's id and iat when it came.
  function mirrorLine(did, dir, label, body, x = {}) {
    if (sb || typeof carrier.mirrorItems !== 'function' || typeof carrier.mirrorTo !== 'function' || !carrier.mirrorTo()?.length) return;
    const t = nowS(), id = typeof x.id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(x.id) ? x.id : hexOf(16);
    try { carrier.mirrorItems([checkItem({ id, dir, contact: did, label, iat: Number.isSafeInteger(x.iat) && x.iat > 0 ? x.iat : t, at: t, content: body })]); } catch {}
  }
  /** A Delete for both line here (body: what it says; a delete's n, its messages), passed on to my standbys. */
  const sayBoth = (did, body, dir, x = {}) => {
    record({ kind: dir, did, name: liveContact(did)?.name ?? null, ...bothLine(body, dir, body.do === 'delete' ? body.msgs.length : undefined), ...(dir === 'out' && { status: 'sent' }), ...(dir === 'in' && Number.isSafeInteger(x.iat) && { iat: x.iat }) });
    mirrorLine(did, dir, BOTH_LABEL, body, x);
  };
  function takeBoth(m) {
    const from = String(m['from']), v = bothOf(m['content']), x = { id: m['id'], iat: m['iat'] };
    if (!v) { record({ kind: 'event', type: 'dropped', did: from, name: m['name'], code: 'both', detail: 'a Delete for both message of no known shape' }); return; }
    if (v.do === 'delete' || v.do === 'clear') {
      // Only in a chat where both agreed, only to this chat's messages; any of them (design/storage.md).
      if (bothState(from) !== 'on') return;
      void serial(async () => {
        if (v.do === 'delete') {
          const set = new Set(v.msgs.map((d) => findMsg(recs, from, d, { flip: true })).filter(Boolean));
          const only = [...set].map(descOf);
          await dropMsgs(from, (x) => set.has(x));
          // Nothing matched: nothing deleted, no line (the chat says only what happened).
          if (!only.length) return;
          if (!sb) { ST.frees[freeId()] = { chat: from, upto: nowS(), msgs: true, only, at: nowS() }; saveData(); }   // my other devices too
          sayBoth(from, { do: 'delete', msgs: only }, 'in', x);
        } else {
          // Theirs up to the time they tapped, mine up to the newest of mine they had (storage.mjs clearPick): never one they did not see.
          const pick = clearPick(recs, from, v), gone = recs.filter((r) => isMsg(r) && pick(r));
          await dropMsgs(from, pick);
          // My other devices: the same, by this seat's times of what went (upto theirs, own mine; 1 and 0: none).
          const most = (k) => gone.filter((r) => r.kind === k).reduce((a, r) => Math.max(a, r.at ?? 0), 0);
          if (!sb && gone.length) { ST.frees[freeId()] = { chat: from, upto: Math.max(1, most('in')), own: most('out'), msgs: true, at: nowS() }; saveData(); }
          sayBoth(from, v, 'in', x);
        }
      }).catch(() => {});
      return;
    }
    const st = bothStep(bothState(from), v.do, 'them');
    if (!st) return;
    data.both[from] = { state: st.state, at: nowS() }; saveData();
    sayBoth(from, { do: v.do }, 'in', x);
  }
  // ---- Get again: a freed file asked for (the seat for a standby's mirrored one, else the contact); its answer.
  /** Where this device still holds a file of chat did with that sha256: { doc } | { path } | null. */
  function holdsOf(did, sha) {
    const L = tlistAll();
    for (const r of recs) {
      if (r.did !== did || !isMsg(r) || (r.photo ?? r.voice ?? r.file)?.sha256 !== sha) continue;
      const x = heldOf(r, L);
      if (!x) continue;
      if (x.doc !== undefined) return { doc: x.doc };
      if (x.saved.startsWith(DOC_SAVED)) return { doc: x.saved.slice(DOC_SAVED.length) };
      if (!x.saved.startsWith('content:')) return { path: x.saved };
    }
    return null;
  }
  const holds = (did, sha) => holdsOf(did, sha) !== null && transfers !== null;
  function takeAgain(m) {
    const from = String(m['from']), v = againOf(m['content']);
    if (!v) { record({ kind: 'event', type: 'dropped', did: from, name: m['name'], code: 'again', detail: 'a Get again message of no known shape' }); return; }
    if (v.do === 'none') {
      const a = ST.asked[v.sha256];
      if (a && a.did === from && a.state === 'asked') { a.state = 'none'; saveData(); changed(); }
      return;
    }
    // One open card per file: a repeated ask while one waits adds nothing.
    if (recs.some((r) => r.did === from && r.again?.sha256 === v.sha256 && r.again.state === 'asked')) return;
    record({ kind: 'in', did: from, name: m['name'], ...againLine(v), ...(Number.isSafeInteger(m['iat']) && { iat: m['iat'] }) });
    mirrorLine(from, 'in', AGAIN_LABEL, v, { id: m['id'], iat: m['iat'] });
  }
  // The offer of a file I asked for again: taken without asking (the request was mine).
  function againAccept(e) {
    if (!transfers || typeof e.id !== 'string') return;
    void serial(async () => {
      const t = tlistAll().in.find((x) => x.id === e.id), a = t ? ST.asked[t.sha256] : null;
      if (!t || !a || a.did !== t.from || a.state !== 'asked' || t.state !== 'asked') return;
      try { transfers.lib.accept({ carrier, identity: hooks.transfers.identity, id: t.id }); void transfers.engine.kick(); } catch {}
    }).catch(() => {});
  }
  /** A file that came for a Get again of mine: into its freed message (no new one). → whether it was one. */
  function restoreFile(m) {
    const sha = String(m['sha256'] ?? ''), a = ST.asked[sha], from = String(m['from']);
    if (!a || a.did !== from) return false;
    const r = recs.find((x) => x.n === a.n && x.did === from && x.freed);
    delete ST.asked[sha]; saveData();
    if (!r) return false;
    const path = typeof m['path'] === 'string' ? m['path'] : null;
    if (r.kind === 'out') { if (path?.startsWith(DOC_SAVED)) r.doc = path.slice(DOC_SAVED.length); else if (path) r.saved = path; }
    else if (path) r.saved = path;
    delete r.freed;
    rewrite();
    return true;
  }

  // ---- Get again among my devices (design/storage.md §6; mirror.mjs file-ask, file-have). My devices first; the contact
  // only when the operator taps that step (where: contact), never by itself. The seat asks its standbys (mirrorTo: never a
  // backup-only device, never the one asking) for the sha256 and the name, nothing else; a holder answers have true and
  // sends the bytes (sigelo-file/0, at most FILE_ASK_MAX), the others have false. The first bytes win; later ones are
  // dropped. No yes within ASK_MS: none, each device that did not answer counted silent; a yes whose bytes do not come
  // within COME_S: none, that device silent. A standby asks the seat (file-ask), which looks here first, then asks the
  // others and sends the bytes on, or its verdict (file-have {have: false, asked, silent}); no verdict within 2 × ASK_MS:
  // none, the seat counted silent. Skipped (the contact step at once, get_again_where: contact): no other device, or a
  // "Free on all my devices" record covers the message and every device acknowledged it (storage/free done, sync.mjs).
  // ST.asked[sha]: this device's own ask { did, n, at, ms, state: devices | devices_none | asked | none, asked?, silent?,
  // coming? }; ST.hunts[sha] (the seat): { ms, devs: { did: null | true | false }, for: [standby DIDs], yes? };
  // ST.hunted[sha]: when a hunt ended (ms), so a late second copy is dropped, not filed.
  const ASK_MS = hooks.againAskMs ?? 10_000, COME_MS = 300_000, OPEN = new Set(['devices', 'devices_none', 'asked']);
  const AGAIN_API = { devices: 'devices_asked', devices_none: 'devices_none', asked: 'asked', none: 'none' };
  const myDevices = () => { const l = sb || typeof carrier.mirrorTo !== 'function' ? null : carrier.mirrorTo(); return Array.isArray(l) ? l : []; };
  const toDevice = (d, content) => carrier.send(d, content, { label: DEVICE_LABEL, internal: DEVICE_SEND }).catch(() => {});
  /** A copy of that sha256 held here in any chat → { src: {doc} | {path}, name } | null. */
  function holdsAny(sha) {
    for (const r of recs) {
      const m = isMsg(r) ? r.photo ?? r.voice ?? r.file : null;
      if (m?.sha256 !== sha) continue;
      const src = holdsOf(r.did, sha);
      if (src) return { src, name: String(m.name ?? 'file') };
    }
    return null;
  }
  /** Its bytes, when this page can read them (a kept doc, a file in this identity's files) and they fit FILE_ASK_MAX. */
  async function heldBytes(h) {
    let b = null;
    try {
      if (h.src.doc !== undefined) b = typeof hooks.transfers?.bytes === 'function' ? await hooks.transfers.bytes(h.src.doc) : null;
      else if (typeof h.src.path === 'string' && h.src.path.startsWith(`${carrier.filesDir}/`)) b = carrier.platform.files.read(h.src.path) ?? null;
    } catch { b = null; }
    return b instanceof Uint8Array && b.length <= FILE_ASK_MAX ? b : null;
  }
  /** Whether asking my devices is pointless for this freed message (the seat: none to ask, or freed on all, all acked). */
  function allGone(r) {
    if (sb) return false;
    const devs = myDevices();
    if (!devs.length) return true;
    return Object.entries(ST.frees).some(([id, v]) => v && !v.msgs && !v.only && (v.chat === 'all' || v.chat === r.did) && inFree(v, r)
      && ST.done[id] !== undefined && devs.every((d) => Array.isArray(v.done) && v.done.includes(doneTag(d))));
  }
  const later = (ms) => { const t = setTimeout(() => void serial(async () => { if (againTick()) changed(); }).catch(() => {}), ms); t?.unref?.(); };
  /** The seat: ask my standbys for a file (own: for a stub here; asker: for a standby's). Joins a hunt under way. */
  async function huntStart(sha, name, { asker = null } = {}) {
    const h = ST.hunts[sha] ?? (ST.hunts[sha] = { ms: Date.now(), devs: {}, for: [] });
    if (asker && !h.for.includes(asker)) h.for.push(asker);
    const ask = [];
    for (const d of myDevices()) if (d !== asker && !(d in h.devs)) { h.devs[d] = null; ask.push(d); }
    saveData();
    for (const d of ask) await toDevice(d, fileAsk(sha, name));
    if (h.yes && asker) await toDevice(asker, fileHave(sha, true));
    later(ASK_MS + 50);
  }
  /** Asks past their time ended (a hunt's verdict told to the standbys that asked). → whether anything moved. */
  function againTick() {
    const t = Date.now();
    let moved = false;
    for (const [sha, h] of Object.entries(ST.hunts)) {
      const vals = Object.values(h.devs), yes = vals.includes(true);
      if (yes ? t - h.ms < COME_MS : !vals.every((v) => v === false) && t - h.ms < ASK_MS) continue;
      const asked = vals.length, silent = vals.filter((v) => v !== false).length;
      delete ST.hunts[sha]; ST.hunted[sha] = t; moved = true;
      const a = ST.asked[sha];
      if (a?.state === 'devices') Object.assign(a, { state: 'devices_none', asked, silent });
      for (const d of h.for) void toDevice(d, fileHave(sha, false, { asked, silent }));
    }
    for (const [sha, a] of Object.entries(ST.asked)) {
      if (a.state !== 'devices') continue;
      const ms = typeof a.ms === 'number' ? a.ms : (a.at ?? 0) * 1000;
      // A standby waits for the seat's verdict; the seat's own ask without a hunt (gone with a restart): none.
      if (sb ? t - ms < (a.coming ? COME_MS : 2 * ASK_MS) : ST.hunts[sha] !== undefined) continue;
      Object.assign(a, { state: 'devices_none', asked: a.asked ?? (sb ? 1 : 0), silent: sb ? 1 : 0 });
      moved = true;
    }
    for (const [sha, at] of Object.entries(ST.hunted)) if (t - at > 2 * COME_MS) { delete ST.hunted[sha]; moved = true; }
    if (moved) saveData();
    return moved;
  }
  /** A file-ask or file-have from the seat (a standby) or from a standby (the seat), checked; anything else dropped. */
  function fileIn(m) {
    const c = m?.content, from = String(m?.from ?? '');
    void serial(async () => {
      try {
        if (c?.typ === 'file-ask') {
          const x = readFileAsk(c);
          const h = holdsAny(x.sha256), bytes = h ? await heldBytes(h) : null;
          if (sb) {
            // The seat asks: my bytes or "not here"; the chat and its contact are never told.
            await toSeat(fileHave(x.sha256, bytes !== null));
            if (bytes) await raw.sendFile(sb.operator(), { bytes, name: h.name });
            return;
          }
          // A standby asks the seat: here first, then my other devices (a free all of them acknowledged: none at once).
          if (bytes) { await toDevice(from, fileHave(x.sha256, true)); await carrier.sendFile(from, { bytes, name: h.name }); return; }
          const gone = recs.some((r) => r.freed && (r.photo ?? r.voice ?? r.file)?.sha256 === x.sha256 && allGoneBut(r, from));
          if (gone) { await toDevice(from, fileHave(x.sha256, false, { asked: 0, silent: 0 })); return; }
          await huntStart(x.sha256, x.name, { asker: from });
          if (againTick()) changed();
          return;
        }
        const x = readFileHave(c), a = ST.asked[x.sha256];
        if (sb) {
          // The seat's verdict on my ask: coming (a device holds it), or none (with how many did not answer).
          if (a?.state !== 'devices') return;
          if (x.have) a.coming = true; else Object.assign(a, { state: 'devices_none', asked: x.asked ?? 0, silent: x.silent ?? 0 });
          saveData(); changed();
          if (x.have) later(COME_MS + 50);
          return;
        }
        const h = ST.hunts[x.sha256];
        if (!h || !(from in h.devs) || h.devs[from] !== null) return;   // not asked, or answered already: dropped
        h.devs[from] = x.have;
        if (x.have && !h.yes) { h.yes = from; for (const d of h.for) await toDevice(d, fileHave(x.sha256, true)); later(COME_MS + 50); }
        saveData();
        againTick(); changed();
      } catch (err) { live.error = `devices: ${err.message}`; }
    }).catch(() => {});
  }
  /** allGone for a standby's ask: that standby's own acknowledgement counts as given (it freed the file itself). */
  function allGoneBut(r, asker) {
    const devs = myDevices().filter((d) => d !== asker);
    return Object.entries(ST.frees).some(([id, v]) => v && !v.msgs && !v.only && (v.chat === 'all' || v.chat === r.did) && inFree(v, r)
      && ST.done[id] !== undefined && devs.every((d) => Array.isArray(v.done) && v.done.includes(doneTag(d))));
  }
  /** The seat: a file a standby sent for a hunt → into my stub, on to the standbys that asked; a late copy dropped. */
  function deviceFile(m) {
    if (sb) return false;
    const from = String(m['from']), sha = String(m['sha256'] ?? '');
    if (!myDevices().includes(from)) return false;
    const h = ST.hunts[sha], a = ST.asked[sha], mine = a && OPEN.has(a.state) ? a : null;
    if (!h && !mine && ST.hunted[sha] === undefined) return false;
    const path = typeof m['path'] === 'string' ? m['path'] : null;
    if (h) { delete ST.hunts[sha]; ST.hunted[sha] = Date.now(); }
    const kept = mine ? restoreFile({ ...m, from: mine.did }) : false;
    saveData();
    void serial(async () => {
      if (h?.for.length && path) {
        const bytes = (() => { try { return carrier.platform.files.read(path); } catch { return null; } })();
        if (bytes) for (const d of h.for) { try { await carrier.sendFile(d, { bytes, name: String(m['name'] ?? 'file') }); } catch {} }
      }
      if (!kept) await dropReceived(path);
    }).catch(() => {});
    changed();
    return true;
  }
  /** A standby: a free applied here with its bytes gone, acknowledged in its record (done) for the seat's skip. */
  async function ackFree(id) {
    if (!sb || !canFree()) return;
    const rec = sb.records().records[`storage/free/${id}`], v = rec && rec.del !== true ? rec.val : null, me = sb.self?.();
    if (!v || v.msgs || typeof me !== 'string' || v.done?.includes(doneTag(me)) || (v.done?.length ?? 0) >= STORAGE_DONE_MAX) return;
    try { await sb.edit(`storage/free/${id}`, { ...v, done: [...(v.done ?? []), doneTag(me)] }, { after: rec.t }); } catch {}
  }
  /** A stub's Get again as GET /api/messages says it: get_again (and, with none, how many devices did not answer). */
  function againView(r) {
    const m = r.photo ?? r.voice ?? r.file, a = m ? ST.asked[m.sha256] : null;
    if (a && a.did === r.did && a.n === r.n) return { get_again: AGAIN_API[a.state] ?? null, ...(a.state === 'devices_none' && a.silent > 0 && { get_again_silent: a.silent }) };
    return { get_again: null, ...(allGone(r) && { get_again_where: 'contact' }) };
  }

  // ---- the routes
  const chatOf = (did) => ({ did, messages: 0, media: emptyMedia(), files: 0, freed: 0, total: 0 });
  /** Every chat's (or one's) bytes here: { did → { messages, media, files, freed } }, and the whole device's. */
  function measure(only = null) {
    const L = tlistAll(), by = new Map(), all = { messages: 0, media: emptyMedia() };
    for (const r of recs) {
      all.messages += lineBytes(r);
      if (!isMsg(r) || (only !== null && r.did !== only)) continue;
      const c = by.get(r.did) ?? chatOf(r.did);
      by.set(r.did, c);
      c.messages += lineBytes(r);
      if (r.freed) c.freed++;
      const x = heldOf(r, L);
      if (x) { c.media[mediaKind(r) ?? 'other'] += x.size; c.files++; }
    }
    for (const c of by.values()) c.total = c.messages + Object.values(c.media).reduce((a, b) => a + b, 0);
    return { by, all };
  }
  const keepView = (did) => { const x = ST.chats[did]; return x?.keep === 'forever' ? 'forever' : x?.days ?? 'rules'; };
  const chatView = (c) => ({ ...c, name: liveContact(c.did)?.name ?? recs.find((r) => r.did === c.did && r.name)?.name ?? c.did.slice(-8), keep: keepView(c.did), both: bothState(c.did) });
  routes['GET /api/storage'] = () => {
    const { by, all } = measure(), L = tlistAll();
    for (const c of by.values()) for (const [k, v] of Object.entries(c.media)) all.media[k] += v;
    all.media.other += Object.values(data.orphans).reduce((a, o) => a + (Number(o.size) || 0), 0);
    const groups = Object.values(data.gkept).reduce((a, g) => a + Object.values(g).reduce((b, k) => b + (Number(k.size) || 0), 0), 0) + L.in.filter((r) => r.group && r.state === 'done').reduce((a, r) => a + (Number(r.size) || 0), 0);
    const media = Object.values(all.media).reduce((a, b) => a + b, 0);
    return { can_free: canFree(), standby: Boolean(sb), here: { total: all.messages + media + groups, messages: all.messages, media: all.media, groups },
      chats: [...by.values()].filter((c) => liveContact(c.did) || c.total > 0).map(chatView).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
      rules: { days: ST.rules.days ?? 0, cap: ST.rules.cap ?? 0 }, last: ST.last ?? null,
      both: Object.entries(data.both).filter(([, x]) => x?.state && x.state !== 'off').map(([did, x]) => ({ did, name: liveContact(did)?.name ?? did.slice(-8), state: x.state })) };
  };
  routes['GET /api/storage/chat'] = (_, q) => {
    const d = contactOf(q.get('contact')).did;
    return chatView(measure(d).by.get(d) ?? { ...chatOf(d), total: 0 });
  };
  const whereOf = (b, all3 = false) => (['here', 'all', ...(all3 ? ['everywhere'] : [])].includes(b['where']) ? b['where'] : refuse(400, 'body', `where: here, all${all3 ? ' or everywhere' : ''}`));
  routes['POST /api/storage/free'] = (b) => serial(async () => {
    const where = whereOf(b), did = b['contact'] === undefined ? null : contactOf(b['contact']).did;
    if (!canFree()) noFree();
    const v = { chat: did ?? 'all', upto: nowS(), msgs: false, at: nowS() };
    const r = where === 'all' ? await freeAll(v) : await freeList(entries(did));
    return { where, chat: did, files: r.files ?? 0, freed: r.freed ?? 0 };
  });
  routes['POST /api/storage/delete'] = (b) => serial(async () => {
    const where = whereOf(b, true), c = contactOf(b['contact']), d = c.did, ns = b['n'];
    if (ns !== undefined && (!Array.isArray(ns) || ns.length < 1 || ns.length > DEL_MAX || !ns.every((n) => Number.isSafeInteger(n)))) refuse(400, 'body', `n: 1 to ${DEL_MAX} messages of this chat (their n), or none for the whole chat`);
    const pick = ns === undefined ? null : ns.map((n) => recs.find((r) => r.n === n && r.did === d && isMsg(r)) ?? refuse(404, 'message', `no message ${n} in this chat`));
    if (where === 'everywhere') {
      if (sb) refuse(409, 'standby', `Do this on ${seatName()}: this device reads through it.`);
      if (bothState(d) !== 'on') refuse(409, 'both_off', `Delete for both is not on with ${c.name}: turn it on in Chat settings, and they agree.`);
    }
    // A clear for both names the newest of theirs I have (last): their side clears its own messages up to it, none after.
    const t = nowS(), last = where === 'everywhere' && !pick ? lastIn(recs, d) : null;
    const body = where !== 'everywhere' ? null : pick ? { do: 'delete', msgs: pick.map(descOf) } : { do: 'clear', upto: t, ...(last && { last }) };
    // Here (and on my devices) first, then the contact: a send that fails after answers its error and the delete here stands
    // (the bytes are gone: nothing to put back); a queued one goes at the next connection.
    let r;
    if (where === 'here') { const set = new Set(pick ?? []); r = await dropMsgs(d, pick ? (x) => set.has(x) : () => true); }
    else r = await freeAll(pick ? { chat: d, upto: t, msgs: true, only: pick.map(descOf), at: t } : { chat: d, upto: t, msgs: true, at: t });
    if (body) {
      try { await carrier.send(d, body, { label: BOTH_LABEL }); } catch (e) { if (!/queued/.test(e.message)) throw e; }
      sayBoth(d, body, 'out');
    }
    return { where, chat: d, deleted: r.deleted ?? 0, freed: r.freed ?? 0 };
  });
  routes['POST /api/storage/rules'] = (b) => serial(async () => {
    ST.rules = rulesOf(b, ST.rules, (m) => refuse(400, 'body', m));
    await storageEdit('storage/rules', ST.rules.days || ST.rules.cap ? { ...ST.rules } : null);
    void serial(() => sweep()).catch(() => {});
    return { rules: { ...ST.rules } };
  });
  routes['POST /api/storage/keep'] = (b) => serial(async () => {
    const d = contactOf(b['contact']).did, k = keepOf(b['keep'], (m) => refuse(400, 'body', m));
    if (k) ST.chats[d] = k; else delete ST.chats[d];
    const both = bothState(d), val = { ...(k ?? {}), ...(both !== 'off' && { both }) };
    await storageEdit(`storage/chat/${d}`, Object.keys(val).length ? val : null);
    void serial(() => sweep()).catch(() => {});
    return { chat: d, keep: keepView(d) };
  });
  routes['POST /api/storage/sweep'] = () => serial(async () => (await sweep()) ?? noFree());
  routes['POST /api/storage/both'] = (b) => serial(async () => {
    const c = contactOf(b['contact']), d = c.did, step = b['do'];
    if (!['propose', 'accept', 'decline', 'off'].includes(step)) refuse(400, 'body', 'do: propose, accept, decline or off');
    // The consent is the seat's (a standby's copy is the record's, never written back): changed there only.
    if (sb) refuse(409, 'standby', `Do this on ${seatName()}: this device reads through it.`);
    const st = bothStep(bothState(d), step, 'me');
    if (!st) refuse(409, 'both_state', `Nothing to ${step}: Delete for both is ${bothState(d)} with ${c.name}.`);
    try { await carrier.send(d, { do: st.told }, { label: BOTH_LABEL }); } catch (e) { if (!/queued/.test(e.message)) throw e; }
    data.both[d] = { state: st.state, at: nowS() }; saveData();
    sayBoth(d, { do: st.told }, 'out');
    return { contact: d, both: st.state };
  });
  routes['POST /api/storage/again'] = (b) => serial(async () => {
    const c = contactOf(b['contact']), d = c.did, n = b['n'], where = b['where'] ?? 'devices';
    if (where !== 'devices' && where !== 'contact') refuse(400, 'body', 'where: devices (my other devices first) or contact');
    const r = (Number.isSafeInteger(n) ? recs.find((x) => x.n === n && x.did === d && isMsg(x)) : undefined) ?? refuse(404, 'message', 'no such message in this chat');
    const m = r.photo ?? r.voice ?? r.file;
    if (!m || !r.freed) refuse(409, 'not_freed', 'it is on this device: nothing to get');
    const sha = m.sha256, name = typeof m.name === 'string' ? m.name.slice(0, 200) : undefined, was = ST.asked[sha];
    if (where === 'devices') {
      // My devices first (design/storage.md §6): never the contact from here.
      if (was?.state === 'devices' && was.did === d && was.n === r.n) return { state: 'devices_asked' };
      ST.asked[sha] = { did: d, n: r.n, at: nowS(), ms: Date.now(), state: 'devices' };
      if (sb) { saveData(); await toSeat(fileAsk(sha, name)).catch(() => {}); later(2 * ASK_MS + 50); changed(); return { state: 'devices_asked', from: seatName() }; }
      if (allGone(r)) Object.assign(ST.asked[sha], { state: 'devices_none', asked: 0, silent: 0 });
      else { await huntStart(sha, name); againTick(); }
      saveData(); changed();
      const a = ST.asked[sha];
      return a.state === 'devices' ? { state: 'devices_asked' } : a.state === 'devices_none' ? { state: 'devices_none', asked: a.asked ?? 0, silent: a.silent ?? 0 } : { state: AGAIN_API[a.state] ?? 'devices_asked' };
    }
    // The contact step: the operator's tap ("Ask bo"); a standby's goes through the seat's own screen.
    if (sb) refuse(409, 'standby', `Ask on ${seatName()}: this device reads through it.`);
    try { await carrier.send(d, { do: 'ask', sha256: sha, ...(name !== undefined && { name }) }, { label: AGAIN_LABEL }); } catch (e) { if (!/queued/.test(e.message)) throw e; }
    ST.asked[sha] = { did: d, n: r.n, at: nowS(), state: 'asked' }; saveData(); changed();
    return { state: 'asked', from: c.name };
  });
  routes['POST /api/storage/again/answer'] = (b) => serial(async () => {
    const c = contactOf(b['contact']), d = c.did, n = b['n'];
    const r = (Number.isSafeInteger(n) ? recs.find((x) => x.n === n && x.did === d && x.again) : undefined) ?? refuse(404, 'message', 'no Get again request by that n in this chat');
    if (sb) refuse(409, 'standby', `Answer on ${seatName()}: this device reads through it.`);
    if (typeof b['send'] !== 'boolean') refuse(400, 'body', 'send: true (send it again) or false (do not)');
    if (r.again.state !== 'asked') refuse(409, 'answered', 'answered already');
    if (b['send']) {
      const src = holdsOf(d, r.again.sha256);
      if (!src || !transfers) refuse(409, 'file_gone', 'This device has no copy of it any more.');
      const id = hooks.transfers.identity, f = await transfers.lib.prepare({ carrier, identity: id, ...src });
      await transfers.lib.sendTo({ carrier, identity: id, to: d, f });
      void transfers.engine.kick();
    } else { try { await carrier.send(d, { do: 'none', sha256: r.again.sha256 }, { label: AGAIN_LABEL }); } catch (e) { if (!/queued/.test(e.message)) throw e; } }
    r.again.state = b['send'] ? 'sent' : 'declined';
    rewrite();
    return { contact: d, n: r.n, state: r.again.state };
  });
  // A standby changes only what records carry (names, tiers, tags, read marks, chat settings) and sends through the seat:
  // anything else is done on the device that holds the seat (pairing, groups, agents, calls, pictures, …).
  // The seat (multi-device M3): its state; a take where the host can make one (the app's router), else how.
  routes['GET /api/seat'] = () => seatView();
  routes['POST /api/seat/take'] = async () => {
    const v = seatView();
    if (v.state === 'here') refuse(409, 'seat_here', 'this device holds the seat already');
    if (v.take === 'terminal') refuse(409, 'seat_terminal', `In a terminal on this computer: sigelo-agent device seat take (it asks ${v.holder ?? 'the seat'}), or --force if that one is lost.`);
    refuse(409, 'seat_cannot', 'Only a device holding your identity (FULL) takes the seat: this one reads through it.');
  };
  if (sb) {
    const ok = new Set(['POST /api/send', 'POST /api/rename', 'POST /api/tier', 'POST /api/tag', 'POST /api/notify', 'POST /api/read', 'POST /api/settings', 'POST /api/history/clear', 'POST /api/sync', 'POST /api/files/fetch', 'POST /api/seat/take', 'POST /api/files/orphans/delete', 'POST /api/files/orphans/open',
      // Storage: this device's bytes and the records of all my devices (Delete for both and answering Get again: the seat's).
      'POST /api/storage/free', 'POST /api/storage/delete', 'POST /api/storage/rules', 'POST /api/storage/keep', 'POST /api/storage/sweep', 'POST /api/storage/again',
      // Calls (multi-device): through the seat, the media here; "Can call me" is the seat's.
      ...Object.keys(callRouteSet).filter((k) => k.startsWith('POST ') && k !== 'POST /api/calls/allow')]);
    for (const k of Object.keys(routes)) if (k.startsWith('POST ') && !ok.has(k)) routes[k] = () => refuse(409, 'standby', `Do this on ${seatName()}: this device reads through it.`);
    // Settings of the records (§2) go to the seat as edits (multi-device M3); the rest stay on this device.
    const setRoute = routes['POST /api/settings'];
    routes['POST /api/settings'] = async (b) => {
      const was = Object.fromEntries(SYNCED_SETTINGS.map((n) => [n, JSON.stringify(data.settings[n] ?? null)]));
      const r = await setRoute(b);
      await serial(async () => {
        for (const n of SYNCED_SETTINGS) {
          const v = data.settings[n] ?? null;
          if (JSON.stringify(v) !== was[n]) { try { await sb.edit(`setting/${n}`, v === null ? null : { value: v }); } catch (err) { live.error = `standby: ${err.message}`; } }
        }
      });
      return r;
    };
    // Group chats (multi-device M3): read from the mirror; written on the seat.
    routes['GET /api/groups'] = () => ({ tier: null, groups: sbGroups(), notices: [] });
    routes['GET /api/groups/history'] = (_, q) => {
      const g = q.get('group') ?? refuse(400, 'body', 'group: its gid'), one = sbGroups().find((x) => x.gid === g) ?? refuse(404, 'group_unknown', `no group ${g} here`);
      const items = recs.filter((r) => r.kind === 'group' && r.gid === g), last = items.at(-1), m0 = data.gread[g];
      const unreadFrom = items.find((i) => i.dir !== 'out' && (!m0 || i.n > (m0.n ?? 0)))?.mid ?? null;
      if (last && q.get('peek') !== '1') greadTo(g, items, null, (i) => i.at);
      return { group: { ...one, unread: 0 }, unread_from: unreadFrom, messages: items.slice(-200).map((i) => ({ mid: i.mid, re: null, from: i.did, name: i.name ?? i.did.slice(-8), role: null, tier: null, mine: i.dir === 'out',
        operator: false, note: null, text: String(i.text ?? ''), mentions: [], mentioned: false, via: null, photo: null, at: i.at })) };
    };
    // A tag is a record too.
    const tagRoute = routes['POST /api/tag'];
    routes['POST /api/tag'] = async (b) => { const r = await tagRoute(b); const d = contactOf(b['contact']).did; await serial(() => sb.edit(`tag/${d}`, r.tags.length ? { tags: r.tags } : null)); return r; };
  }
  /**
   * The seat's side (multi-device M2): records a standby edited, written back here (sync.mjs writeBack: names and
   * tiers into the contact store, tags, read marks with their seen receipts, chat settings), and history lines the
   * device rounds made (messages sent for a standby, a handover's Items), each once.
   */
  function applyBack(wb) {
    for (const x of wb.contacts ?? []) {
      try {
        const c = carrier.contacts().contacts.find((y) => y.did === x.did && !y.revoked);
        if (!c) continue;
        if (x.name && x.name !== c.name) carrier.rename(c.did, x.name);
        if (x.tier && x.tier !== c.tier) carrier.setTier(c.did, x.tier);
      } catch {}
    }
    for (const [d, tags] of Object.entries(wb.tags ?? {})) { if (tags && tags.length) data.tags[d] = tags; else delete data.tags[d]; }
    for (const [k, v] of Object.entries(wb.settings ?? {})) if (SYNCED_SETTINGS.includes(k)) { if (v === null) delete data.settings[k]; else data.settings[k] = v; }
    storageBack(wb.storage ?? {});
    for (const [d, upto] of Object.entries(wb.reads ?? {})) {
      if (upto <= (data.read_at[d] ?? 0)) continue;
      data.read_at[d] = upto;
      let n = data.read[d] ?? 0;
      for (const r of recs) if (r.kind === 'in' && r.did === d && Number.isSafeInteger(r.iat) && r.iat <= upto) n = Math.max(n, r.n);
      data.read[d] = n;
      receipt(d);
    }
    saveData(); changed();
  }
  function fileLines(lines) {
    for (const l of lines ?? []) {
      if (l.kind === 'out' && l.id && outById.has(l.id)) continue;
      if (recs.some((r) => r.kind === l.kind && r.did === l.did && ((l.mid !== undefined && r.mid === l.mid) || (r.iat !== undefined && r.iat === l.iat && r.text === l.text)))) continue;
      record(l);
    }
  }
  // One handler for every listener: the route's answer as [status, JSON value].
  async function dispatch(method, url, b) {
    // A route with an id in its path (PUT and DELETE /api/market/entries/<id>): its pattern, the id as the query's `id`.
    const pat = routeKey(method, url.pathname);
    if (pat.id !== undefined) url.searchParams.set('id', pat.id);
    const route = routes[pat.key];
    if (!route) return [404, { error: { check: 'route', message: `no ${method} ${url.pathname}` } }];
    try { return [200, await route(b, url.searchParams)]; } catch (e) {
      return [e.status ?? (e.check ? 409 : 500), { error: { check: e.check ?? 'internal', message: e.message, ...(e.long !== undefined && { long: e.long }) } }];
    }
  }
  return {
    carrier, routes, dispatch, start, halt, serial, refuse, contactOf, cleanName, record, seen, data, saveData, live, recs, linkRound, drain, line, applyBack, fileLines, deals: DL,
    setDevices: (d) => { devices = d; },
    onChange: (f) => { watchers.add(f); return () => watchers.delete(f); },
  };
}

// ---- transfers (UI-API.md "Transfers"): the verbs of apps/contact/transfer-node.mjs over the page's session.
// Refusals by check: unknown → 404; usage → 400; direct_ask, disk_full, transfer_state and the rest → 409.
function transferRoutes({ X, engine, host, carrier, identity, serial, contactOf, changed, record, letGo, groups }) {
  const call = async (fn) => {
    try { const r = await fn(); changed(); return r; } catch (e) {
      if (e.check !== undefined && e.status === undefined) e.status = ['transfer_unknown', 'not_contact', 'group_unknown'].includes(e.check) ? 404 : ['usage', 'body', 'photo'].includes(e.check) ? 400 : 409;
      throw e;
    }
  };
  const idOf = (b) => (typeof b['id'] === 'string' && /^[0-9a-f]{32}$/.test(b['id']) ? b['id'] : refuse(400, 'body', 'id: a transfer id (32 hex digits)'));
  const directOf = (b) => (b['direct'] === undefined ? undefined : typeof b['direct'] === 'boolean' ? b['direct'] : refuse(400, 'body', 'direct: true or false'));
  const viaOf = (b) => (b['via'] === undefined || b['via'] === 'auto' || b['via'] === 'tor' ? b['via'] : refuse(400, 'body', 'via: auto or tor'));
  const strip = ({ file: _f, ...r }) => r;
  const docs = typeof host.pick === 'function';
  const settings = async () => ({ ...X.settings({ identity }), tor_daemon: await X.torCaps(X.torConfig()), direct_available: (await X.loadRtc()) !== null,
    pick: docs, camera: typeof host.photo === 'function', open: typeof host.open === 'function', voice: typeof host.rec?.keep === 'function', mic: typeof host.mic === 'function',
    // shot: a photo the page took itself (no camera app answered) kept here as a doc (POST /api/transfers/keep).
    shot: docs && typeof host.rec?.keep === 'function' });
  // A file to send: a path on this computer, or a doc picked on this phone (never both, each where it is).
  const sourceOf = (b) => {
    if (docs) return typeof b['doc'] === 'string' && b['doc'] !== '' ? { doc: b['doc'] } : refuse(400, 'body', 'doc: a file picked on this phone (POST /api/transfers/pick or /photo)');
    return typeof b['path'] === 'string' && b['path'] !== '' ? { path: b['path'] } : refuse(400, 'body', 'path: a file on this computer');
  };
  // A photo's preview from the page (downscaled there): {type, data, w, h}; the file's sha256, size and name are the manifest's.
  const shotOf = (b) => {
    const p = b['photo'];
    if (p === undefined) return null;
    if (typeof p !== 'object' || p === null || Array.isArray(p)) refuse(400, 'photo', 'photo: {type, data, w, h}');
    return { type: p['type'], data: p['data'], w: p['w'], h: p['h'] };
  };
  const full = (shot, f, name) => { try { return checkPhoto({ ...shot, sha256: f.whole, size: f.size, name }); } catch (e) { e.status = 400; throw e; } };
  // A voice message (voice.mjs): the recording sent in pieces first (POST /api/transfers/voice-part, rec), then send
  // {rec, voice: {name, type, duration_s, waveform?}}: the host keeps it as a file, which goes as a photo's full file does.
  const recOf = (b) => (typeof b['rec'] === 'string' && /^[0-9a-f]{32}$/.test(b['rec']) ? b['rec'] : refuse(400, 'body', 'rec: a recording id (32 hex digits)'));
  // A forwarded file's name (send {rec, name, fwd}): its bytes kept as a recording's are, under that name.
  const fileNameOf = (b) => {
    if (!host.rec) refuse(409, 'transfer_fwd', 'this app sends no file it did not pick');
    const n = b['name'];
    return typeof n === 'string' && n.trim() !== '' && n.length <= 200 && !/[\\/\u0000-\u001f]/.test(n) ? n : refuse(400, 'body', 'name: the file\'s name (1 to 200 characters, no slash)');
  };
  const voiceOf = (b) => {
    const v = b['voice'];
    if (v === undefined) return null;
    if (typeof v !== 'object' || v === null || Array.isArray(v) || b['rec'] === undefined || !host.rec) refuse(400, 'voice', 'voice: {name, type, duration_s, waveform?} with rec, where this host records');
    const x = { name: v['name'], type: v['type'], duration_s: v['duration_s'], ...(v['waveform'] !== undefined && { waveform: v['waveform'] }) };
    try { checkVoice({ ...x, sha256: '0'.repeat(64), size: 1 }); } catch (e) { e.status = 400; throw e; }
    return x;
  };
  const fullVoice = (vo, f, name) => { try { return checkVoice({ ...vo, sha256: f.whole, size: f.size, name }); } catch (e) { e.status = 400; throw e; } };
  const AUDIO = { webm: 'audio/webm', ogg: 'audio/ogg', m4a: 'audio/mp4' };
  return {
    'GET /api/transfers': () => X.list({ carrier, identity, engine }),
    'POST /api/transfers/send': (b) => serial(() => call(async () => {
      // fwd: a file passed on from another chat, its bytes written first as a recording's are (voice-part), then {rec, name}.
      const fwd = b['fwd'] === undefined ? false : b['fwd'] === true ? true : refuse(400, 'body', 'fwd: true, a forwarded file');
      const vo = voiceOf(b), fwdName = !vo && b['rec'] !== undefined ? fileNameOf(b) : null, d = directOf(b), via = viaOf(b), shot = shotOf(b);
      const src = vo ? await host.rec.keep(recOf(b), vo.name) : fwdName !== null ? await host.rec.keep(recOf(b), fwdName) : sourceOf(b);
      if (shot) { const p = { ...shot, sha256: '0'.repeat(64), size: 0, name: 'x' }; try { checkPhoto(p); } catch (e) { e.status = 400; throw e; } }
      // A group: one transfer per member paired with; the preview (or a line naming the file) as one group message.
      if (b['group'] !== undefined) {
        if (!groups) refuse(404, 'route', 'no groups here');
        const g = groups.list().find((x) => x.gid === b['group']) ?? refuse(404, 'group_unknown', `no group ${String(b['group'])} here`);
        // re: the mid of the group message it answers (a reply with a photo, a voice message or a file: its message is the reply).
        const re = b['re'] === undefined ? undefined : typeof b['re'] === 'string' && /^[0-9a-f]{16}$/.test(b['re']) ? b['re'] : refuse(400, 'body', 're: the mid of a message of this group (16 hex)');
        const f = await X.prepare({ carrier, identity, ...src });
        const fan = await X.fanOut({ carrier, identity, members: g.members.filter((m) => !m.me).map((m) => ({ did: m.did, name: m.name, contact: m.contact })), f, ...(d !== undefined && { direct: d }), ...(via && { via }), group: g.gid });
        const name = fan.sent[0] ? X.list({ carrier, identity }).out.find((r) => r.id === fan.sent[0].id)?.name ?? f.name : f.name;
        const msg = await groups.G.send({ carrier, file: groups.file, group: g.gid, text: shot ? 'Photo' : vo ? 'Voice message' : `File: ${name}`, ...(re && { re }), ...(shot && { photo: full(shot, f, name) }), ...(vo && { voice: fullVoice(vo, f, name) }) });
        if (fwd) groups.fwdMark(g.gid, msg.mid);
        // The group's own copy (the phone: the doc kept by the shell), named by its message as a contact chat's is: the group
        // shows and saves it whatever becomes of the transfers, and it goes when the group is left.
        if (typeof src.doc === 'string' && src.doc !== '') groups.keep(g.gid, msg.mid, { doc: src.doc, name, size: f.size, sha256: f.whole, kind: shot ? 'photo' : vo ? 'voice' : 'file' });
        void engine.kick();
        return { group: g.gid, mid: msg.mid, sha256: f.whole, name, size: f.size, sent: fan.sent, unpaired: fan.unpaired, failed: fan.failed };
      }
      const c = contactOf(b['to']);
      const f = await X.prepare({ carrier, identity, ...src });
      // The chat's own copy (the phone: the doc kept by the shell): named by its message, so the chat shows and saves it
      // whatever becomes of the transfer, and it goes with the chat.
      const kept = typeof src.doc === 'string' && src.doc !== '' ? { doc: src.doc } : {};
      const r = await X.sendTo({ carrier, identity, to: c.did, f, ...(via && { via }), ...(d !== undefined && { direct: d }) });
      void engine.kick();
      if (shot) {
        // The preview beside the manifest: one more end-to-end message, into this chat at once.
        const ph = full(shot, f, r.name), at = Math.floor(Date.now() / 1000);
        let x = null;
        try { [x] = await carrier.sendAll(c.did, [ph], { label: PHOTO_LABEL }); } catch (e) { if (!/queued/.test(e.message)) throw e; }
        record({ kind: 'out', did: c.did, id: x?.id ?? null, text: 'Photo', label: PHOTO_LABEL, photo: ph, status: x?.status ?? 'queued', code: x?.code, detail: x?.detail, at, ...kept });
      }
      if (!shot && !vo) {
        // (0.1.19) Any other file: its own bubble in this chat (name, size; the lane and state from its transfer), kept in the history.
        record({ kind: 'out', did: c.did, id: null, text: `File: ${r.name}`, label: FILE_LABEL, file: { name: r.name, size: r.size, sha256: r.sha256, via: null, transfer: r.id }, status: 'sent', at: Math.floor(Date.now() / 1000), ...(fwd && { fwd: true }), ...kept });
      }
      if (vo) {
        // The voice message beside the manifest, as a photo's preview goes.
        const v = fullVoice(vo, f, r.name), at = Math.floor(Date.now() / 1000);
        let x = null;
        try { [x] = await carrier.sendAll(c.did, [v], { label: VOICE_LABEL }); } catch (e) { if (!/queued/.test(e.message)) throw e; }
        record({ kind: 'out', did: c.did, id: x?.id ?? null, text: 'Voice message', label: VOICE_LABEL, voice: v, status: x?.status ?? 'queued', code: x?.code, detail: x?.detail, at, ...kept });
      }
      return strip(r);
    })),
    // From the phone itself: a file picked (the system's picker), a photo taken (the system's camera), a file that landed opened.
    // images: the picker shows pictures only (the composer's Photo). multiple: several at once → { docs: [...] },
    // each then sent as its own transfer (POST /api/transfers/send per doc, in order).
    ...(docs && { 'POST /api/transfers/pick': (b) => serial(async () => {
      const multiple = b?.['multiple'] === true, x = await host.pick({ images: b?.['images'] === true, ...(multiple && { multiple: true }) });
      if (!multiple || x === null || x === undefined) return x ?? { cancelled: true };
      const list = Array.isArray(x) ? x : [x];
      return list.length ? { docs: list } : { cancelled: true };
    }) }),
    // The microphone asked of the shell before the page records (Android: RECORD_AUDIO at the first); none elsewhere.
    // Refused once, never asked again (the shell remembers): mic-settings opens the app's settings page instead.
    ...(typeof host.mic === 'function' && { 'POST /api/transfers/mic': async () => ({ granted: await host.mic() }) }),
    ...(typeof host.micSettings === 'function' && { 'POST /api/transfers/mic-settings': async () => { await host.micSettings(); return { opened: true }; } }),
    ...(typeof host.photo === 'function' && { 'POST /api/transfers/photo': () => serial(async () => (await host.photo({ keepLocation: X.settings({ identity }).keep_location })) ?? { cancelled: true }) }),
    // A recording's pieces (at most 128 KiB each, in order): into the host's file for it, kept until send names it.
    ...(host.rec && { 'POST /api/transfers/voice-part': (b) => serial(async () => {
      const rec = recOf(b), off = b['offset'], data = b['data'];
      if (!Number.isSafeInteger(off) || off < 0 || off > VOICE_SIZE_MAX) refuse(400, 'body', 'offset: bytes from the start');
      if (typeof data !== 'string' || data === '' || data.length > Math.ceil((128 * 1024) / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) refuse(400, 'body', 'data: base64 of 1 byte to 128 KiB');
      const bytes = unb64(data);
      if (off + bytes.length > VOICE_SIZE_MAX) refuse(400, 'voice', `a voice message is at most ${VOICE_SIZE_MAX / 2 ** 20} MiB`);
      await host.rec.write(rec, off, bytes);
      return { rec, size: off + bytes.length };
    }) }),
    // A photo the page took itself (no camera app answered: its own viewfinder, a JPEG with no location in it), written with
    // voice-part as a recording is, kept as a doc of this phone → { doc, name, size, mtime, url }: then sent as a photo taken is.
    ...(docs && host.rec && { 'POST /api/transfers/keep': (b) => serial(async () => {
      const rec = recOf(b), name = b['name'];
      if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}\.jpg$/.test(name)) refuse(400, 'body', 'name: a photo\'s name (letters, digits, _ and -, then .jpg)');
      return call(() => host.rec.keep(rec, name));
    }) }),
    // A voice message's recording that landed here, to play: {id, type, data (base64)}.
    ...(host.rec && { 'GET /api/transfers/audio': (_, q) => call(async () => {
      const id = idOf({ id: q.get('id') }), r = X.list({ carrier, identity }).in.find((x) => x.id === id) ?? refuse(404, 'transfer_unknown', 'no such file here');
      if (r.state !== 'done' || !r.saved) refuse(409, 'transfer_state', `${r.name} has not landed yet`);
      if (r.size > VOICE_SIZE_MAX) refuse(409, 'voice', 'too large for a voice message');
      const bytes = await host.rec.read(r.saved);
      return { id, type: AUDIO[/\.([a-z0-9]+)$/i.exec(r.name)?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream', data: b64(bytes) };
    }) }),
    ...(typeof host.open === 'function' && { 'POST /api/transfers/open': (b) => call(async () => {
      const id = idOf(b), L = X.list({ carrier, identity });
      // (0.1.19) A file I sent: the one picked (the record keeps it; the list leaves it out).
      if (L.out.some((x) => x.id === id)) {
        const f = engine.st((s) => (s.out[id] ? { ...s.out[id] } : null));
        if (!f?.file) refuse(409, 'transfer_state', 'that file is not on this device any more');
        await host.open(f.file, f.name);
        return { opened: id };
      }
      const r = L.in.find((x) => x.id === id) ?? refuse(404, 'transfer_unknown', 'no such file here');
      if (r.state !== 'done' || !r.saved) refuse(409, 'transfer_state', `${r.name} has not landed yet`);
      await host.open(r.saved, r.name);
      return { opened: r.id };
    }) }),
    'POST /api/transfers/auto': (b) => serial(() => call(async () => {
      const mb = b['mb'];
      if (mb !== null && (typeof mb !== 'number' || !Number.isFinite(mb))) refuse(400, 'body', 'mb: a size in MB (0: always ask), or null: the default');
      return X.setAuto({ carrier, identity, contact: contactOf(b['contact']).did, mb });
    })),
    'POST /api/transfers/accept': (b) => serial(() => call(async () => {
      const d = directOf(b), via = viaOf(b), r = X.accept({ carrier, identity, id: idOf(b), ...(via && { via }), ...(d !== undefined && { direct: d }) });
      void engine.kick();
      return r;
    })),
    'POST /api/transfers/resume': (b) => serial(() => call(async () => { const r = (X.resume ?? X.accept)({ carrier, identity, id: idOf(b), ...(directOf(b) !== undefined && { direct: directOf(b) }) }); void engine.kick(); return r; })),
    // (0.1.19) The sender's choices on a file that did not go: over the relay lane (at most 8 MiB), or offered afresh.
    'POST /api/transfers/relay': (b) => serial(() => call(async () => strip(await engine.relay(idOf(b), { manual: true })))),
    'POST /api/transfers/retry': (b) => serial(() => call(async () => { const r = strip(await X.retry({ carrier, identity, id: idOf(b), engine })); void engine.kick(); return r; })),
    'POST /api/transfers/decline': (b) => serial(() => call(async () => X.decline({ carrier, identity, id: idOf(b) }))),
    'POST /api/transfers/cancel': (b) => serial(() => call(async () => strip(await X.cancel({ carrier, identity, id: idOf(b), engine })))),
    // A record removed (Files: Remove): the file it sent stays the chat's copy (its message names it; it goes with the chat).
    'POST /api/transfers/forget': (b) => serial(() => call(async () => strip(X.forget({ carrier, identity, id: idOf(b), engine })))),
    // The compose screen's Cancel or ×: the docs it held and did not send, let go (the phone: a photo taken or a shared-in
    // copy deleted from the app's cache, a picked file's read grant released). A doc a transfer sends from is kept.
    ...(typeof host.discard === 'function' && { 'POST /api/transfers/discard': (b) => serial(async () => {
      const ds = b['docs'];
      if (!Array.isArray(ds) || ds.length > 16 || !ds.every((d) => typeof d === 'string' && /^[0-9a-z]{1,64}$/.test(d))) refuse(400, 'body', 'docs: the docs picked or taken and not sent (at most 16)');
      let n = 0;
      for (const d of ds) if (await letGo(d)) n++;
      return { discarded: n };
    }) }),
    'POST /api/transfers/direct': (b) => serial(() => call(async () => {
      // A contact's route (Settings → Privacy's choice, per contact): direct, relay, tor, or null (the default again).
      if (b['route'] !== undefined) {
        if (b['route'] !== null && !['direct', 'relay', 'tor'].includes(b['route'])) refuse(400, 'body', 'route: direct, relay, tor or null (the default)');
        return X.setRoute({ carrier, identity, contact: contactOf(b['contact']).did, route: b['route'] });
      }
      if (typeof b['on'] !== 'boolean') refuse(400, 'body', 'on: true or false (or route)');
      return X.setDirect({ carrier, identity, contact: contactOf(b['contact']).did, on: b['on'] });
    })),
    'GET /api/transfers/settings': () => settings(),
    'POST /api/transfers/settings': (b) => serial(() => call(async () => {
      const patch = {};
      if (b['tor'] !== undefined) { if (typeof b['tor'] !== 'boolean') refuse(400, 'body', 'tor: true or false'); patch.tor = b['tor']; }
      if (b['prefer'] !== undefined) { if (b['prefer'] !== 'fast' && b['prefer'] !== 'private') refuse(400, 'body', 'prefer: fast or private'); patch.prefer = b['prefer']; }
      if (b['auto_mb'] !== undefined) { if (typeof b['auto_mb'] !== 'number' || !Number.isFinite(b['auto_mb']) || b['auto_mb'] < 0) refuse(400, 'body', 'auto_mb: a size in MB, 0: always ask'); patch.auto_mb = b['auto_mb']; }
      if (b['keep_location'] !== undefined) { if (typeof b['keep_location'] !== 'boolean') refuse(400, 'body', 'keep_location: true or false'); patch.keep_location = b['keep_location']; }
      if (b['route'] !== undefined) { if (b['route'] !== null && !['direct', 'relay', 'tor'].includes(b['route'])) refuse(400, 'body', 'route: direct, relay, tor or null'); patch.route = b['route']; }
      X.settings({ identity, patch });
      return settings();
    })),
  };
}
