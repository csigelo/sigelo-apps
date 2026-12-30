// SPDX-License-Identifier: AGPL-3.0-only
// The receiver: the Android app's second page (design/push.md §8), loaded by PushClient's service (Receiver.java) in a
// WebView that is never attached to a window, so Chromium never freezes it. It runs while the activity's page is away
// and has handed over: the carrier alone (carrier.mjs), logged in as this device, receiving, opening and keeping what
// comes in the carrier's own state file, the file the activity's carrier reads; page.mjs's work (the history, groups,
// topics) is the activity's page's, at its next login, as after any time offline. Never ui.js, never page.mjs or the router.
// Exactly one of the two pages is logged in and writes at a time: the shell's handoff (Receiver.java) orders them, and the
// identity's Web Lock (platform-web.mjs lockOwner, `sigelo-owner <did>`) is held by whichever writes.
//
//   await bootReceiver({ shell, target, mqtt, indexedDB?, locks?, pow? })   app.mjs, the page at index.html?receiver=1
//
// What it does, over the bridge (platform-android.mjs, op `receiver`):
//   hello                    → { profile, identity?, since }: the profile the activity's page last ran; its identity's bytes
//                              as that page handed them (once; none: opened here, a FULL key needs the screen lock: refused,
//                              why "locked"); since: when the activity left the screen (ms)
//   login                    the Web Lock, the carrier at the relay the page's settings name, then { up: true } (or { up:
//                              false, why }: the shell destroys this page and the push path's "New message" stays); the
//                              connection lost later { down: true }, back { up: true } (Check says Connecting… meanwhile)
//   a message                its notification (noteOf: the contact's name, the topic's, the text when "Show message text in
//                              notifications" is on (else "New message"), "Photo", "Voice message", "File"; the chat's and the topic's level, the contact's quiet tier, "Alert me about"), one per
//                              chat, tag chat:<did> or chat:<did>#<topic> as ui.js tags them; then { took: true }
//   a home group's row       its notification (homeNote: the group's name; "New message from <name>", the count when several,
//                              or with "Show message text in notifications" on "<name>: <text>"; the group's level, a quiet
//                              contact, "Alert me about"), one per group, tag group:<gid> as ui.js tags it. The receiver keeps a
//                              session at the home relays of the page's home groups (carrier.setHomes, group2.mjs homes over
//                              GROUPS2), opens them and syncs at each `home` the carrier says (group2.mjs sync, take: false:
//                              the items stay for the activity's page, which takes them at its next sync)
//   a pairwise group's       "New activity" (notify wake): its messages are the activity's page's to open
//   a call                   ring (ringOf): the shell's ring (call-ring, the caller's name; CallService), "Ringing…" to a
//                              contact shown presence, and the ring kept in RING_FILE; its end stops it ("Missed call" in
//                              the chat's notification, as for a ring answered busy here). The activity's page
//                              feeds the kept ring to its Line at its next login (router.mjs takeRing): within the caller's
//                              window it rings there and is answered, later it is a "Missed call"; one not rung here (past its
//                              window, "Can call me and see me online" or "Ring this device" off) is kept with an end: a "Missed call" there too
//   {ev:"call-action"}       the ring's Decline: `end declined` to the caller, kept with the ring
//   {ev:"wake"}              the session probed (carrier.resume: pinged, cut and dialled at once with no answer in 3 s); answered page {woke} with the next notification or ring, else
//                              once the fetch for it is done (connected, nothing more delivered for SETTLE_MS, the look done)
//                              whatever it notified (a muted chat, "Alert me about: nobody"); nothing came at all (a relay
//                              it keeps no session with, a home relay a group joined since names): "New activity" first;
//                              nothing but a blocked contact's envelope (dropped): no notification, page {woke, blocked}
//   {ev:"nudge", probe?}     the end of Doze, a new network, Stay connected's alarm: the carrier dials at once (probe: a session
//                              believed up checked too), as boot.mjs does for the activity's page
//   {ev:"network"}           the default network changed, lost or back (MainActivity, CallService): the session pinged at once
//                              whatever it heard last, cut and dialled with no answer in 3 s (carrier.resume network)
//   {ev:"handoff", to:"main"} the carrier stopped, everything written committed, the lock let go, then { released: true }
// One timer of its own, a wake's settling (SETTLE_MS); else the carrier's keepalive and backoff.
import { did as didOf, parseBytes } from 'sigelo';
import { CALL_LABEL, CALL_SEND, Carrier, DEFAULT_RELAY, FWD_LABEL, QUOTE_LABELS, RE_LABEL, messageId, pathsFor } from './vendor/contact/carrier.mjs';
import * as G2 from './vendor/contact/group2.mjs';
import { androidPlatform, connectBridge, profileBridge, unb64 } from './platform-android.mjs';
import { loadIdentity } from './platform-web.mjs';

/** router.mjs IDENTITY, its page data (page.mjs readData), backup.mjs FRESH, profiles.mjs dbName: the same names (test-web checks). */
export const IDENTITY = 'app/me.local.json', DATA_FILE = 'app/me.local.ui.json', FRESH = 'app/backup-restored.json';
export const dbName = (id) => (id === 'p1' ? 'sigelo' : `sigelo-${id}`);
/** A ring the receiver took, for the activity's page's Line: the ring and, once it came, its end (or a busy here). */
export const RING_FILE = 'app/me.local.ring.json';
/** The inbox ids a receiver notified (or left out), kept across its starts, so a new start notifies only what is new: { v: 1,
 *  ids }, pruned to what the inbox still holds (the activity's page takes the inbox at its login). */
export const SHOWN_FILE = 'app/me.local.receiver.json';
/** The page's home groups file (router.mjs groups2File, group2.mjs groups2Path of IDENTITY). */
export const GROUPS2 = 'app/me.local.groups2.json';
/** The longest line a notification takes (platform-android.mjs NOTE_MAX). */
const NOTE = 100;
/** A wake's fetch counts as done once connected and nothing more came for this long (above carrier.mjs QUIET, 400 ms). */
export const SETTLE_MS = 1000;
const ID = /^[0-9a-f]{32}$/, TOPIC = /^[a-z2-7]{6}$/;
const TEXT_LABELS = new Set(['', 'reply', FWD_LABEL, 'sigelo-statement/0']);
const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
const clip = (s) => { let o = ''; for (const ch of String(s ?? '').replace(/\s+/g, ' ').trim()) { if (o.length + ch.length > NOTE) break; o += ch; } return o; };
const utf8 = (s) => new TextEncoder().encode(s);
const readJson = (files, name) => { try { const b = files.read(name); return b === null ? null : JSON.parse(new TextDecoder().decode(b)); } catch { return null; } };

/** A message's line: its text (text: true, "Show message text in notifications"; else "New message"), or what it is (a photo, a
 *  voice message, a file); null for what no chat shows (cards, marks, a deal's step). */
export function bodyOf(m, { text = true } = {}) {
  if (m?.type === 'file') return t('File');
  const l = m?.label ?? '';
  if (l === QUOTE_LABELS.photo) return t('Photo');
  if (l === QUOTE_LABELS.voice) return t('Voice message');
  if (l === 'sigelo-approval/0' || l === 'sigelo-question/0') return t('New message');
  if (!(TEXT_LABELS.has(l) || RE_LABEL.test(l))) return null;
  const s = text && typeof m.content === 'string' ? clip(m.content) : '';
  return s === '' ? t('New message') : s;
}

/** A chat's level as page.mjs keeps it: a topic's own (topicLevel: true on, false quiet, "off"), else its contact's (levelOf: absent on, "off", else quiet). */
export function levelOf(data, did, topic = null) {
  const own = topic ? data?.notify?.[`${did}#${topic}`] : undefined;
  if (own !== undefined) return own === 'off' ? 'off' : own === false ? 'quiet' : 'on';
  const v = data?.notify?.[did];
  return v === undefined ? 'on' : v === 'off' ? 'off' : 'quiet';
}

/** "Alert me about" (page.mjs alertsOf): all, people, none. */
export const alertsOf = (data) => (['all', 'people', 'none'].includes(data?.settings?.alerts) ? data.settings.alerts : data?.settings?.notify === false ? 'none' : 'all');

/** An agent as the chat list would take it, from what is here (page.mjs kindOf without the roster): the human's word, the contact's, mine. */
const agentOf = (data, c) => { const k = data?.kind?.[c.did]; return k ? k !== 'person' : c.kind_peer === 'agent' || c.kind_peer === 'desk' || c.ours === true; };

/**
 * The notification for an inbox message (carrier.peek's), or null: none for it. contact: carrier.contacts()'s entry for
 * its sender; data: the page's data (DATA_FILE); its settings.notify_text ("Show message text in notifications", default off) puts
 * the text in, else "New message". As ui.js notifyNew: nothing for a muted chat (quiet or off), a contact
 * on quiet, what "Alert me about" leaves out (people: no agent; nobody: nothing).
 */
export function noteOf(m, { contact, data }) {
  const did = String(m?.from ?? '');
  if (!contact || contact.revoked || contact.did !== did) return null;
  const body = bodyOf(m, { text: data?.settings?.notify_text === true });
  if (body === null) return null;
  const topic = typeof m.topic === 'string' && TOPIC.test(m.topic) && data?.topics?.[did]?.[m.topic]?.state !== 'deleted' ? m.topic : null;
  const alerts = alertsOf(data);
  if (alerts === 'none' || (alerts === 'people' && agentOf(data, contact)) || contact.tier === 'quiet' || levelOf(data, did, topic) !== 'on') return null;
  const name = contact.name || String(m.name ?? '') || 'Sigelo', tname = topic ? data?.topics?.[did]?.[topic]?.name || t('New topic') : null;
  return { tag: `chat:${did}${topic ? `#${topic}` : ''}`, title: clip(tname ? `${name} · ${tname}` : name), text: body };
}

/** What a home group's item is to a notification: a message or a poll (an edit, a reaction, a vote, a task: nothing). */
const NOTED = new Set(['msg', 'poll']);
/**
 * A home group's notification for its new items (group2.mjs sync's, one group's, oldest first), or null: none. n: how many
 * this group's notification counts now (this one's items included). As ui.js notifyNew says a group: the group's name;
 * "<name>: <text>" with "Show message text in notifications" on, else "New message from <name>" for one, the count for
 * several. None for a group at quiet or off, "Alert me about" nobody, an agent's under "people only", a quiet contact's.
 */
export function homeNote(items, { contacts = [], data, n = items.length }) {
  const alerts = alertsOf(data), gid = String(items[0]?.group?.gid ?? '');
  if (!/^[0-9a-f]{32}$/.test(gid) || alerts === 'none' || levelOf(data, gid) !== 'on') return null;
  const quiet = (i) => contacts.some((c) => !c.revoked && c.tier === 'quiet' && (c.did === i.from || c.did === i.current_did || (c.chain ?? []).includes(i.from)));
  const ok = items.filter((i) => NOTED.has(i.typ) && !i.edited && !(alerts === 'people' && (i.kind === 'agent' || i.role === 'agent')) && !quiet(i));
  if (ok.length === 0) return null;
  const last = ok.at(-1), who = String(last.name ?? ''), text = data?.settings?.notify_text === true ? clip(last.content) : '';
  const line = text && who ? clip(`${who}: ${text}`) : n === 1 && who ? clip(t('New message from {name}', { name: who })) : n > 1 ? t('{n} new messages', { n }) : t('New message');
  return { tag: `group:${gid}`, title: clip(last.group?.name || 'Sigelo'), text: line, count: ok.length };
}

/** The ring kept (RING_FILE): [{ from, content }], in the order the Line should take them: an end before its ring (a missed call). */
export function keptRing(files) {
  const k = readJson(files, RING_FILE);
  if (!k || !Array.isArray(k.calls)) return [];
  const ok = k.calls.filter((x) => typeof x?.from === 'string' && ID.test(String(x?.content?.id ?? '')) && ['ring', 'end'].includes(x.content.typ));
  return [...ok.filter((x) => x.content.typ === 'end'), ...ok.filter((x) => x.content.typ === 'ring')];
}
/** The kept ring taken (the file gone): what the activity's page's Line receives after its first drain. */
export function takeRing(files) { const l = keptRing(files); if (files.read(RING_FILE) !== null) files.remove(RING_FILE); return l; }
/** The most calls kept (a ring and its end each count). */
const KEPT_MAX = 16;
/** A call message kept, one entry per call id and kind: a ring beside the others (a second caller no longer replaces the
 *  first), an end with its ring (the first end stays: declined, busy); the oldest go past KEPT_MAX. */
function keepCall(files, from, content) {
  const k = readJson(files, RING_FILE), had = Array.isArray(k?.calls) ? k.calls : [];
  if (had.some((x) => x.content?.id === content.id && x.content?.typ === content.typ)) return;
  if (content.typ === 'end' && !had.some((x) => x.content?.typ === 'ring' && x.content.id === content.id)) return;
  files.write(RING_FILE, utf8(JSON.stringify({ v: 1, calls: [...had, { from, content }].slice(-KEPT_MAX) })));
}
/** The kept ring sounding now: one with no end kept and before its exp, or null. */
export function soundingRing(kept, nowS) {
  return kept.find((x) => x.content.typ === 'ring' && x.content.exp > nowS && !kept.some((e) => e.content.typ === 'end' && e.content.id === x.content.id)) ?? null;
}

/**
 * What a call message does here (sigelo-call/0, as call.mjs Line takes it with no page to answer): ring { ring: name } for a
 * ring that may ring here (a contact allowed to call, "Ring this device for calls" on, not past its exp); missed { missed:
 * true } for a person's ring that may not (kept with an end: the page's Line files "Missed call"); stop for the end of the
 * ring kept; null otherwise. nowS: unix seconds.
 */
export function ringOf(m, { contact, data, kept, nowS }) {
  const x = m?.content;
  if (!x || typeof x !== 'object' || !ID.test(String(x.id ?? '')) || !contact || contact.revoked || contact.did !== m.from) return null;
  // Its end stops the ring only while it sounds (no end kept for it yet: one answered busy or declined rings no more).
  if (x.typ === 'end') return kept.some((k) => k.content.typ === 'ring' && k.content.id === x.id && k.from === m.from) && !kept.some((k) => k.content.typ === 'end' && k.content.id === x.id) ? { stop: true } : null;
  if (x.typ !== 'ring' || x.attempt !== 1 || typeof x.sdp !== 'string' || !Number.isSafeInteger(x.exp) || agentOf(data, contact)) return null;
  // Past its exp, from a contact not allowed to call, or "Ring this device" off: not rung, a missed call for the page's Line.
  if (x.exp <= nowS || data?.settings?.ring_calls === false || data?.calls?.[contact.did] !== true) return { missed: true };
  return { ring: contact.name || 'Sigelo' };
}

/** The bridge's receiver op (platform-android.mjs bridge.receiver), else a plain request. */
const op = (raw, o) => (typeof raw.receiver === 'function' ? raw.receiver(o) : raw.request('receiver', o));

/**
 * The receiver's work over a connected bridge and its profile's platform: → { carrier, stop() }. raw: the bridge (the
 * page's own, not the profile's); hello: the shell's answer; platform: androidPlatform's for hello.profile.
 */
export async function runReceiver({ raw, hello, platform, now = () => Date.now(), makeCarrier = (o) => new Carrier(o), groups = G2 }) {
  const { files } = platform;
  if (files.read(FRESH) !== null) { await op(raw, { up: false, why: 'restore' }); return null; }
  let bytes = hello.identity ? unb64(hello.identity) : null;
  if (bytes === null) {
    try { bytes = await loadIdentity(platform); } catch (e) { await op(raw, { up: false, why: e.check === 'cancelled' || e.check === 'locked' ? 'locked' : 'identity' }); return null; }
  }
  if (bytes === null) { await op(raw, { up: false, why: 'identity' }); return null; }
  const s = parseBytes(bytes);
  bytes.fill(0);
  const unhex = (h) => Uint8Array.from(String(h).match(/../g), (x) => parseInt(x, 16));
  const bundle = { v: 'sigelo/0', typ: 'bundle', genesis: s.genesis, rotations: s.rotations ?? [], bindings: s.bindings ?? [], attestations: s.attestations ?? [], issuers: s.issuers ?? [] };
  let owned;
  try { owned = await platform.owner(didOf(s.genesis)); } catch { await op(raw, { up: false, why: 'busy' }); return null; }
  const data = () => readJson(files, DATA_FILE) ?? {};
  const relay = (() => { const r = data().settings?.relay; return typeof r === 'string' && /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/.test(r) ? r : undefined; })();
  const env = Object.fromEntries(Object.entries(platform.env ?? {}).filter(([k, v]) => v !== undefined && v !== null && ['relay', 'endpoints', 'retentionDays', 'shortRelay', 'registry'].includes(k)));
  // The inbox ids notified (or left out) already, by this receiver or an earlier one (SHOWN_FILE): a restart (the process
  // ended, the handoff again before the activity's page took the inbox) notified everything still kept once more.
  const shown = new Set((readJson(files, SHOWN_FILE)?.ids ?? []).filter((x) => typeof x === 'string' && x.length <= 128));
  let woke = false, upSaid = false, looking = false, again = false, stopped = false, settle = null, wakeGot = 0, wakeBlocked = 0, homing = false, homeAgain = false;
  // The home groups' items notified already (gid.mid), across starts as the inbox's ids are (SHOWN_FILE's homes).
  const homeShown = new Set((readJson(files, SHOWN_FILE)?.homes ?? []).filter((x) => typeof x === 'string' && x.length <= 80));
  const counts = new Map(), online = new Set();   // online: the relays connected now
  // visible: never (a WebView with no window reads as visible): no liveness pings here, the keepalive alone (240 s).
  const carrier = makeCarrier({ identity: () => ({ secret: unhex(s.secret), bundle }), ...pathsFor(IDENTITY), ...env, ...(relay && !env.relay && { relay }), keep: true, platform, visible: () => false,
    onEvent: (e) => {
      if (stopped) return;
      // Up at the first relay connected, down when none is (said once logged in): the shell's receiverUp follows.
      if (e.type === 'connected') { const was = online.size; online.add(e.relay); if (was === 0) { upSaid = true; void op(raw, { up: true }).catch(() => {}); } }
      else if (e.type === 'disconnected') { online.delete(e.relay); if (online.size === 0 && upSaid) void op(raw, { down: true }).catch(() => {}); }
      if (['message', 'file', 'call', 'group'].includes(e.type)) wakeGot++;
      settled();
      if (e.type === 'message' || e.type === 'file') void look();
      else if (e.type === 'call') void calls();
      else if (e.type === 'group') void groupNote();
      else if (e.type === 'home') void homeLook();
    } });
  // The home groups' relays too (the activity's page's setHomes): a session there, the groups opened, their rows live; the
  // relay counts this phone here and needs no wake for them.
  const homeFile = { carrier, file: GROUPS2 };
  if (groups && typeof carrier.setHomes === 'function') carrier.setHomes(() => (files.read(GROUPS2) === null ? [] : groups.homes(homeFile)));
  const contactOf = (did) => carrier.contacts().contacts.find((c) => c.did === did) ?? null;
  const wokeSaid = (blocked = false) => { if (!woke) return; woke = false; clearTimeout(settle); settle = null; void raw.page({ woke: true, ...(blocked && { blocked: true }) }).catch(() => {}); };
  // What the carrier dropped from blocked contacts so far (its state's blocked_dropped, carrier.mjs "Blocked contacts"): the
  // carrier says nothing of such a drop, so a wake that brought only that is told from this count rising.
  const blockedNow = () => { const n = readJson(files, carrier.statePath)?.blocked_dropped; return Number.isSafeInteger(n) ? n : 0; };
  const tookOne = () => { wokeSaid(); void op(raw, { took: true }).catch(() => {}); };
  // A wake answered whatever it brought, once its fetch is done: connected, no event for SETTLE_MS, no look running (else the
  // shell's generic "New message" after its WAKE_ACK_MS, and the relay woke this phone again a minute later). Each event
  // while a wake waits starts the wait again; a connection still down waits for its 'connected'.
  function settled() {
    if (!woke || stopped) return;
    clearTimeout(settle);
    settle = setTimeout(() => { settle = null; if (woke && !stopped && !looking && !homing && online.size > 0) void wokeDone(); }, SETTLE_MS);
  }
  // Nothing came for the wake at all: what woke the phone is not here to read (a relay this receiver keeps no session with):
  // "New activity", as for a group, unless "Alert me about" is nobody.
  // Nothing came but a blocked contact's envelope, dropped by the carrier (THREAT-MODEL §2.27): no notification at all, and
  // the shell told so (page {woke, blocked}), which swallows its own "New message" fallback.
  async function wokeDone() {
    const blocked = wakeGot === 0 && blockedNow() > wakeBlocked;
    if (wakeGot === 0 && !blocked && alertsOf(data()) !== 'none') { try { await raw.notify({ wake: true }); } catch {} }
    wokeSaid(blocked);
  }
  async function look() {
    if (looking) { again = true; return; }
    looking = true;
    let added = false;
    try {
      do {
        again = false;
        const d = data();
        for (const m of carrier.peek()) {
          const id = messageId(m);
          if (shown.has(id)) continue;
          shown.add(id); added = true;
          const n = noteOf(m, { contact: contactOf(m.from), data: d });
          if (!n) continue;
          counts.set(n.tag, (counts.get(n.tag) ?? 0) + 1);
          try { await raw.notify(n); tookOne(); } catch { /* notifications off: the activity's page says so */ }
        }
      } while (again && !stopped);
      if (added && !stopped) {
        const here = new Set(carrier.peek().map(messageId));
        for (const id of shown) if (!here.has(id)) shown.delete(id);
        files.write(SHOWN_FILE, utf8(JSON.stringify({ v: 1, ids: [...shown], homes: [...homeShown] })));
        await platform.flush();
      }
    } catch { /* kept at the next look */ } finally { looking = false; settled(); }
  }
  // A home group's `home` (connected there, a row came): its groups synced (take: false: the items stay for the activity's
  // page), then one notification per group for what is new, written to SHOWN_FILE beside the inbox's ids.
  async function homeLook() {
    if (!groups) return;
    if (homing) { homeAgain = true; return; }
    homing = true;
    try {
      do {
        homeAgain = false;
        if (files.read(GROUPS2) === null) break;
        const { items } = await groups.sync({ ...homeFile, take: false });
        if (stopped) break;
        const fresh = items.filter((i) => !homeShown.has(`${i.group?.gid}.${i.mid}`));
        if (fresh.length === 0) continue;
        wakeGot++;
        for (const i of fresh) homeShown.add(`${i.group?.gid}.${i.mid}`);
        const here = new Set(items.map((i) => `${i.group?.gid}.${i.mid}`));
        for (const k of homeShown) if (!here.has(k)) homeShown.delete(k);
        files.write(SHOWN_FILE, utf8(JSON.stringify({ v: 1, ids: [...shown], homes: [...homeShown] })));
        await platform.flush();
        const d = data(), cs = carrier.contacts().contacts, by = new Map();
        for (const i of fresh) { const g = String(i.group?.gid ?? ''); by.set(g, [...(by.get(g) ?? []), i]); }
        for (const [gid, l] of by) {
          const tag = `group:${gid}`, probe = homeNote(l, { contacts: cs, data: d });
          if (!probe) continue;
          const n = (counts.get(tag) ?? 0) + probe.count;
          counts.set(tag, n);
          const note = homeNote(l, { contacts: cs, data: d, n });
          delete note.count;
          try { await raw.notify(note); tookOne(); } catch { /* notifications off: the activity's page says so */ }
        }
      } while (homeAgain && !stopped);
    } catch { /* read again at the next `home` */ } finally { homing = false; settled(); }
  }
  async function groupNote() {
    if (alertsOf(data()) === 'none') return;
    try { await raw.notify({ wake: true }); tookOne(); } catch {}
  }
  const nowSec = () => Math.floor(now() / 1000);
  // A ring not rung here (another app's call, another ring sounding): kept with its `end busy` (a missed call for the page's
  // Line), and `end busy` to the caller when this side shows it presence (call.mjs Line's busyElsewhere does the same).
  async function busyHere(c, id) {
    keepCall(files, c.did, { typ: 'end', id, reason: 'busy' });
    await platform.flush();
    await missedNote(c);
    if (c.presence === 'allow' || c.presence === 'own') void carrier.send(c.did, { typ: 'end', id, reason: 'busy' }, { label: CALL_LABEL, internal: CALL_SEND, local: false }).catch(() => {});
  }
  // A ring that stopped (the caller's end) or was answered busy here: "Missed call" in its chat's notification, as the
  // activity's page says it (else the phone rang, stopped and showed nothing until the app opened).
  async function missedNote(c) {
    if (!c || alertsOf(data()) === 'none' || c.tier === 'quiet') return;
    const tag = `chat:${c.did}`;
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
    try { await raw.notify({ tag, title: clip(c.name || 'Sigelo'), text: t('Missed call') }); tookOne(); } catch {}
  }
  async function calls() {
    for (const m of carrier.takeCalls()) {
      const c = contactOf(m.from), d = data(), r = ringOf(m, { contact: c, data: d, kept: keptRing(files), nowS: nowSec() });
      if (!r) continue;
      // Not rung here: the ring kept with an end, so the page's Line files it as a missed call (taken from the relay, it is nowhere else).
      if (r.missed) { keepCall(files, m.from, m.content); keepCall(files, m.from, { typ: 'end', id: m.content.id, reason: 'no_answer' }); await platform.flush(); continue; }
      // A ring while another kept ring still sounds (not ended, before its exp): this one busy, never replacing it silently.
      if (r.ring && soundingRing(keptRing(files), nowSec()) !== null) { keepCall(files, m.from, m.content); await busyHere(c, m.content.id); continue; }
      keepCall(files, m.from, m.content);
      await platform.flush();
      if (r.stop) { try { await raw.request('call-ring', { on: false }); } catch {} await missedNote(c); continue; }
      let busy = false;
      // With the call's id: the shell's full-screen ring, Answer (the activity takes it) and Decline ({ev:"call-action"} here).
      try { busy = (await raw.request('call-ring', { on: true, name: clip(r.ring), call: m.content.id }))?.busy === true; } catch {}
      if (busy) { await busyHere(c, m.content.id); continue; }
      tookOne();
      // "Ringing…" says this side is online: only to a contact shown presence (call.mjs Line).
      if (c.presence === 'allow' || c.presence === 'own') void carrier.send(c.did, { typ: 'ringing', id: m.content.id }, { label: CALL_LABEL, internal: CALL_SEND, local: false }).catch(() => {});
    }
  }
  const resume = () => (typeof carrier.resume === 'function' ? carrier.resume() : carrier.wake({ now: true, probe: true }));
  // A push wake: the session probed and dialled at once; answered (page {woke}) by what it brings, or once its fetch is done
  // (settled) when it brings nothing to show here: what is muted, "Alert me about: nobody"; nothing at all: "New activity".

  raw.onEvent(() => { if (stopped) return; woke = true; wakeGot = 0; wakeBlocked = blockedNow(); try { resume(); } catch {} settled(); }, 'wake');
  // The shell's nudge (Receiver.nudge): no notification owed for it.
  raw.onEvent((m) => { if (stopped) return; try { carrier.wake({ now: true, ...(m?.probe === true && { probe: true }) }); } catch {} }, 'nudge');
  // The shell's network change (Receiver.network): no notification owed for it either.
  raw.onEvent(() => { if (stopped) return; try { if (typeof carrier.resume === 'function') carrier.resume({ network: true }); else carrier.wake({ now: true, probe: true }); } catch {} }, 'network');
  // The ring's Decline (CallService): `end declined` to the caller, as call.mjs Line's Decline sends it, kept with the ring (the
  // activity's Line then files it as a missed call); the shell stopped the ring already.
  raw.onEvent((e) => { void decline(e).catch(() => {}); }, 'call-action');
  async function decline(e) {
    if (stopped || e?.action !== 'decline') return;
    const k = keptRing(files).find((x) => x.content.typ === 'ring' && x.content.id === e.id);
    if (!k || keptRing(files).some((x) => x.content.typ === 'end' && x.content.id === e.id)) return;
    keepCall(files, k.from, { typ: 'end', id: e.id, reason: 'declined' });
    await platform.flush();
    await carrier.send(k.from, { typ: 'end', id: e.id, reason: 'declined' }, { label: CALL_LABEL, internal: CALL_SEND, local: false });
  }
  await carrier.start({ started: 'user' });
  void look();
  void calls();
  async function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(settle);
    try { await carrier.stop(); } catch {}
    try { await platform.flush(); } catch {}
    owned.release();
  }
  raw.onEvent((e) => { if (e.to === 'main') void stop().then(() => op(raw, { released: true })).catch(() => {}); }, 'handoff');
  return { carrier, stop, counts, relay: relay ?? DEFAULT_RELAY };
}

/** The receiver page's start (app.mjs at index.html?receiver=1): the bridge, hello, the profile's platform, runReceiver. */
export async function bootReceiver({ shell = globalThis.SigeloShell, target, mqtt, indexedDB, locks, pow } = {}) {
  const raw = await connectBridge({ shell, ...(target && { target }) });
  const hello = await op(raw, { hello: true });
  const profile = typeof hello?.profile === 'string' && /^p[1-9][0-9]{0,2}$/.test(hello.profile) ? hello.profile : null;
  if (!profile) { await op(raw, { up: false, why: 'profile' }); return null; }
  const platform = await androidPlatform({ bridge: profileBridge(raw, profile), mqtt, name: dbName(profile), ...(indexedDB && { indexedDB }), ...(locks && { locks }), ...(pow && { pow }) });
  return runReceiver({ raw, hello, platform });
}
