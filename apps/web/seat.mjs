// SPDX-License-Identifier: AGPL-3.0-only
// The app as the seat (multi-device, design/multi-device.md): what `sigelo-agent ui` does at the seat on a computer
// (apps/agent/sigelo-agent-device.ts deviceRound), here over the page's carrier and the profile's files, run by the page
// after each drain (page.mjs hooks.deviceRound): no timer of its own, so it runs where the carrier's round runs (the
// foreground service and the 240 s keepalive keep it alive; relay data holds the CPU, the shell's holdForData).
//
//   const s = makeSeat({ platform, identity, page, here, roster, openKeeper, readerCarrier, groups })
//   await s.round()        the device messages a drain left (sync, state-ask, send, fetch, handover, wiped; a call is the
//                          page's Line's), then: the mirror set to the live paired standbys (the carrier mirrors every
//                          inbox Item in the inbox lock: carrier.mjs), the records folded and forwarded, held envelopes
//                          tried again, renewals due (devices, and agents enrolled elsewhere), the list's seen stamped, the snapshot to FULL standbys, the sealed copy
//   await s.prime(k)       the keys a round needs from the keeper root, derived once while it is open (k: the opened keeper
//                          JSON): the snapshot key, R_j and its topic, V_j's identity; K itself is never kept
//   s.vaultView(), await s.vaultSet({ on } | { refresh: true }, { online })   GET and POST /api/devices/vault at the seat
//   s.notes                the round's last words (as the CLI says them), newest last
//   await s.pairDevice()   this device's own identity (worker here, derived at prime) paired with you, as `device seat init`
//                          pairs a computer's: where a FULL standby that takes the seat by force sends the newer list
//
// Keys: the keeper is sealed under the screen lock's key on Android, so a round never opens it (that would ask for the lock
// with nobody there). The router primes at its start (the lock just confirmed) and at the switch or Refresh (a tap); a
// round without them leaves the snapshot and the copy for later, and the roster for the agent records as they stand.
// The seat moving away (design §1, as the computer's): a FULL standby's seat-ask is answered as `device seat give` does (the
// snapshot of the list at epoch + 1 to it, the list to every device; the round returns { gave }, the page stops logging in
// as you). A take by force elsewhere: the round reads this device's own inbox (its identity derived at prime; on the first
// round after it, then every CHECK_S, only while another live FULL device is listed); a newer list naming another holder
// is taken, what the carrier took as the seat and never passed on goes there as `handover` with its sessions (sealed under
// the snapshot key, kept since prime), and the round returns { gave }. Both need the keys: without them, the next unlock.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { did as didOf, sign as signWith } from 'sigelo';
import { DEVICE_LABEL, DEVICE_SEND, pathsFor } from './vendor/contact/carrier.mjs';
import { DEVICE_DAYS, INLINE_MAX, KEEP_ONLY, acceptList, keepRefuses, nextSeat, standbysOf, VAULT_DAYS, VAULT_I, openSnapshotUnder, readMessage, readVaultHeader, sealSnapshotUnder, sealVaultUnder, signList, snapshotBody, snapshotKey, stampSeen,
  vaultBody, vaultKey, vaultTopicOf } from './vendor/contact/device.mjs';
import { enrolPath, operatorAttestation, workerIdentity } from './vendor/contact/enrol.mjs';
import { handoverMessage, itemOf, mirrorMessages, readFetch, readHandover, readMirror, readSend, sentMessage } from './vendor/contact/mirror.mjs';
import { itemRecord } from './vendor/contact/standby.mjs';
import * as SY from './vendor/contact/sync.mjs';
import { VAULT_NEEDS_PRO, VAULT_SAYS, VAULT_SWITCH, pausedUntil, probeVault, readVault, readerIdentity, refreshDue, refreshVault, vaultPro } from './vendor/contact/vault.mjs';

const BASE = 'app/me.local';
export const LIST = `${BASE}.devices.json`, RECORDS = `${BASE}.records.json`, VAULT = `${BASE}.vault.json`, ROUND = `${BASE}.seat-round.json`, READER = `${BASE}.vault-reader.json`;
// This device's own identity's files (its pairing with you, its sessions): never the operator's.
export const DEVICE = `${BASE}.device.json`;
// WORKER_RENEW_BEFORE: an agent enrolled on another computer (90 days of vouching), as apps/agent/sigelo-agent-device.ts renewWorkers.
const WORKER_RENEW_BEFORE = 30 * 86400;
const HOUR = 3600, SEEN_EVERY = 6 * HOUR, RENEW_BEFORE = 7 * 86400, VAULT_RETRY = 600, HELD_FILE_S = 7 * 86400;
// Seconds between two reads of this device's own inbox while it holds the seat (a take by force elsewhere); a handover's
// sessions inline beside its Items up to HANDOVER_MAX bytes (the CLI's), else as a file first.
export const CHECK_S = 600;
const HANDOVER_MAX = 192 * 1024;
const nowS = () => Math.floor(Date.now() / 1000);
const te = new TextEncoder(), td = new TextDecoder();
const unhex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const b64 = (b) => { let t = ''; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(t); };
const unb64 = (s) => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
const headOf = (s) => (s.rotations ?? []).at(-1)?.next_genesis ?? s.genesis;
const live = (l) => l.devices.filter((d) => d.revoked === undefined);
const fail = (status, check, message) => { throw Object.assign(new Error(message), { status, check }); };

export function makeSeat({ platform, identity, page, here, roster = () => null, openKeeper, readerCarrier, groups = [], checkS = CHECK_S }) {
  const { files } = platform;
  const readJ = (name) => { const b = files.read(name); if (b === null) return null; try { return JSON.parse(td.decode(b)); } catch { return null; } };
  const writeJ = (name, x) => files.write(name, te.encode(JSON.stringify(x)));
  const notes = [];
  const said = (s) => { notes.push(s); if (notes.length > 40) notes.shift(); };
  const me = () => identity(), operator = () => didOf(me().genesis);
  const car = () => page().carrier;
  const list = () => readJ(LIST);
  const holds = (l = list()) => { const h = here(); return Boolean(l?.seat && h && l.seat.holder === h.did); };
  const paired = () => new Set(car().contacts().contacts.filter((x) => !x.revoked).map((x) => x.did));
  const toDevice = (to, content) => car().send(to, content, { label: DEVICE_LABEL, internal: DEVICE_SEND });
  const local = () => readJ(ROUND) ?? { v: 'sigelo-seat-round/1' };
  const setLocal = (fn) => { const x = local(); fn(x); writeJ(ROUND, x); return x; };
  const sha = (b) => bytesToHex(sha256(b));
  // The keys a round needs (prime): never K itself.
  let keys = null, keptRoster = null, checked = 0;
  const rosterNow = () => roster() ?? keptRoster;

  /** The keeper opened (by the caller, the lock confirmed): the round's keys derived, the roster kept without its root. */
  function prime(k) {
    const K = unhex(k.root_hex);
    try {
      drop();
      const R = vaultKey(K), h = here();
      // This device's own identity (worker here, rotation 0): read for a newer list, the handover sent from it.
      const dv = h && Number.isSafeInteger(h.worker) ? workerIdentity({ K, i: h.worker, n: 0, recovery: k.recovery }) : null;
      keys = { j: k.keeper, snap: snapshotKey(K), R, topic: vaultTopicOf(R), reader: readerIdentity({ K, recovery: k.recovery }), device: dv && didOf(dv.genesis) === h.did ? dv : null };
      checked = 0;
      const { root_hex: _, ...rest } = k;
      keptRoster = rest;
    } finally { K.fill(0); }
  }
  function drop() { if (keys) { keys.snap.fill(0); keys.R.fill(0); keys = null; } }
  async function primeNow() { if (keys) return; const k = await openKeeper(); if (k) prime(k); }

  // ---- the signed list: stamped (seen) and pushed, as the CLI's bumpList and pushList
  function bump(fn) {
    const cur = list(), s = me(), secret = unhex(s.secret);
    try {
      const next = signList({ operator: cur.operator, seq: cur.seq + 1, iat: nowS(), devices: fn(cur.devices), ...(cur.seat && { seat: cur.seat }) }, (b) => signWith(secret, b));
      writeJ(LIST, next);
      return next;
    } finally { secret.fill(0); }
  }
  async function pushList(l, typ = 'list') {
    const p = paired();
    let n = 0;
    for (const d of live(l)) {
      if (d.did === here()?.did || !p.has(d.did)) continue;
      try { await toDevice(d.did, { v: 'sigelo-device/1', typ, devices: l }); n++; } catch (e) { said(`device list ${l.seq}: not sent to ${d.name} (${e.message})`); }
    }
    return n;
  }
  /** The holder's seen and each device's last word, every `every` seconds: what a restore offers by. */
  async function stampList(every) {
    const l = list(), h = here(), t = nowS();
    if (!holds(l)) return l;
    const mine = l.devices.find((d) => d.did === h.did);
    if (mine?.seen !== undefined && t - mine.seen < every) return l;
    const seen = {};
    for (const x of car().contacts().contacts) { if (x.online) seen[x.did] = t; else if (Number.isSafeInteger(x.last_seen)) seen[x.did] = x.last_seen; }
    const next = bump((ds) => stampSeen(ds, { holder: h.did, seen, now: t }));
    await pushList(next);
    return next;
  }

  // ---- records (sync.mjs), as the CLI's seatRecords
  const store = () => { const t = files.read(RECORDS); return t === null ? SY.emptyStore(operator()) : SY.readStore(td.decode(t), { operator: operator() }); };
  function withRecords(fn) {
    const had = files.read(RECORDS) !== null, st = store(), was = had ? JSON.stringify(st) : null, r = fn(st), now = JSON.stringify(st);
    if (now !== was) files.write(RECORDS, te.encode(now));
    return r;
  }
  function projection(l, st) {
    const c = car(), groupsNow = [];
    for (const g of groups) { try { groupsNow.push(...g.mod.list({ carrier: c, file: g.file }).map((x) => ({ ...x, v: g.v }))); } catch {} }
    const k = rosterNow(), proj = SY.project({ contacts: c.contacts().contacts, data: page().data, roster: k?.workers ?? {}, j: k?.keeper ?? null, groups: groupsNow, skip: l?.devices.map((d) => d.did) ?? [], self: operator(),
      pictures: page().pictures?.() ?? {} });
    // The roster not opened since the start: the agent records stand as they are (never deleted for want of it).
    if (!k) for (const [key, r] of Object.entries(st.records)) if (key.startsWith('agent/') && r.del !== true && r.val) proj.set(key, r.val);
    return proj;
  }
  async function sendState(to, body) {
    const p = await SY.packState(body);
    if (p.route === 'file') {
      const r = await car().sendFile(to, { bytes: p.bytes, name: p.message.file });
      if (r.status === 'refused') fail(409, 'sync_state', `the state file was refused: ${JSON.stringify(r)}`);
    }
    await toDevice(to, p.message);
  }
  /** The history of the restore age as Items, for a device that asked for everything (a new one). */
  function joined() {
    const age = SY.restoreAgeOf(page().data.settings?.restore_age), t = nowS(), items = [];
    for (const l of page().recs) {
      if ((l.kind !== 'in' && l.kind !== 'out') || typeof l.did !== 'string' || typeof l.text !== 'string' || l.photo || l.voice || l.file) continue;
      const tp = typeof l.topic === 'string' ? { topic: l.topic } : {};   // a topic's line: its Item says so (mirror.mjs)
      const it = itemOf(l.kind === 'out' ? { out: true, id: String(l.id ?? `o${l.n}`), to: l.did, label: l.label ?? '', content: l.text, at: l.at, ...tp }
        : { id: String(l.mid ?? `i${l.n}`), from: l.did, label: l.label ?? '', content: l.text, iat: l.iat ?? l.at, received: l.at, ...tp });
      if (it) items.push(it);
    }
    const have = new Set(items.map((x) => `${x.dir}:${x.id}`));
    try {
      for (const m of car().history({ since: age === null ? 0 : t - age }).messages) {
        const it = itemOf(m);
        if (it && !have.has(`${it.dir}:${it.id}`)) { items.push(it); have.add(`${it.dir}:${it.id}`); }
      }
    } catch {}
    return SY.joinItems(items, { age, now: t });
  }
  async function records(msgs, { full = false } = {}) {
    const none = { took: 0, sent: 0, states: 0 }, l = list(), h = here();
    if (!holds(l)) return none;
    const p = paired(), targets = standbysOf(l, { here: h.did, paired: p });
    // The mirror (multi-device M2): every live paired standby but those marked mirror: false (keep devices are no standbys).
    const want = [...new Set(targets.filter((d) => d.mirror !== false).map((d) => d.did))].sort();
    if (car().mirrorTo().join() !== want.join()) car().setMirror(want);
    if (!targets.length) return none;
    const by = h.did, order = l.devices.map((d) => d.did), t = nowS(), fromDevices = [];
    let took = 0;
    const plan = withRecords((st) => {
      SY.prune(st, t);
      const proj = projection(l, st), changed = [], acks = new Set(), asks = new Map();
      for (const m of msgs) {
        try {
          if (m.content.typ === 'sync') {
            const w = SY.seatTake(st, m.content, { from: m.from, order, now: t });
            changed.push(...w); fromDevices.push(...w); took += w.length; acks.add(m.from);
            for (const r of w.refused) said(`records from ${m.name ?? m.from}: ${r.k} refused (${r.check})`);
          } else asks.set(m.from, Math.min(asks.get(m.from) ?? Infinity, SY.seatAsk(st, m.content, { from: m.from })));
        } catch (e) { said(`records from ${m.name ?? m.from}: ${e.message}`); }
      }
      changed.push(...SY.fold(st, proj, { by, now: t, order }));
      const fwd = changed.length ? SY.forward(st, changed) : null;
      return targets.map((d) => ({
        d,
        msgs: fwd ? fwd.messages.map((x) => SY.forwardFor(st, x, d.did)) : acks.has(d.did) ? [SY.ackFor(st, d.did)] : [],
        // The topics' records only to a device that said it knows topics (sync.mjs topicsOnly).
        state: full ? SY.stateBody(st, 0, d.did) : asks.has(d.did) ? SY.stateBody(st, asks.get(d.did), d.did) : null,
      })).map((x) => ({ ...x, pics: x.state ? SY.pictureSyncs(st, x.state.since, x.d.did) : [] }));
    });
    let sent = 0, states = 0;
    const history = plan.some((x) => x.state?.since === 0 && !full) ? joined() : [];
    for (const x of plan) {
      try {
        for (const m of x.msgs) { await toDevice(x.d.did, m); sent++; }
        if (x.state) { await sendState(x.d.did, x.state); states++; }
        // The pictures since (never in a state): to a device that said pictures: 1, after it.
        for (const m of x.pics) { await toDevice(x.d.did, m); sent++; }
        if (x.state?.since === 0 && !full && history.length && x.d.mirror !== false) for (const m of mirrorMessages(history, 0)) await toDevice(x.d.did, m);
      } catch (e) { said(`records to ${x.d.name}: not sent (${e.message}); it asks again after the gap`); }
    }
    // A standby's edits written back here (names, tiers, tags, read marks with their seen receipts, settings).
    if (fromDevices.length) page().applyBack(SY.writeBack(fromDevices, { self: by }));
    return { took, sent, states };
  }

  // ---- a standby's send, fetch; an old seat's handover (as the CLI's seatAct)
  const answer = (d, rid, status, o = {}) => toDevice(d.did, sentMessage({ rid, status, ...o }));
  async function act(d, x, l) {
    if (x.typ === 'send') {
      let m;
      try { m = readSend(x); } catch (e) {
        if (typeof x.rid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(x.rid)) await answer(d, x.rid, 'refused', { check: e.check ?? 'send_message' });
        throw e;
      }
      // Saved messages (the chat with yourself, page.mjs savedFrom): kept here and mirrored to every standby, never sent.
      if (m.to === operator() && typeof page().savedFrom === 'function') {
        const r = m.topic === undefined ? page().savedFrom({ rid: m.rid, content: m.content, label: m.label ?? '', via: d.name }) : { status: 'refused', check: 'topic' };
        await answer(d, m.rid, r.status, { ...(r.id !== undefined && { id: r.id }), ...(r.check !== undefined && { check: r.check }) });
        said(`a Saved message kept for ${d.name} (${r.status})`);
        return;
      }
      const devices = new Set(l.devices.map((e) => e.did)), ct = car().contacts().contacts.find((y) => !y.revoked && y.did === m.to && !devices.has(y.did));
      if (!ct) { await answer(d, m.rid, 'refused', { check: 'not_contact' }); fail(409, 'not_contact', `${d.name} sends to ${m.to}, not a contact of yours`); }
      // In a topic (design/topics.md §2): open here, its card first where due, the suffix to an app that knows topics (page.mjs topicSend).
      const tp = m.topic === undefined ? null : { topic: m.topic };
      let label = m.label ?? '';
      if (tp) {
        try { label = (await page().serial(() => page().topicSend(ct.did, m.topic))).label(label); } catch (e) {
          await answer(d, m.rid, 'refused', { check: e.check ?? 'topic', ...tp });
          fail(409, e.check ?? 'topic', `${d.name} sends in topic ${m.topic}: ${e.message}`);
        }
      }
      let r;
      try { r = await car().send(ct.did, m.content, { label, rid: m.rid }); } catch (e) {
        r = /queued/.test(e.message) ? { status: 'queued' } : { status: 'refused', code: e.check ?? 'send' };
      }
      const status = r.status === 'sent' || r.status === 'queued' ? r.status : 'refused';
      await answer(d, m.rid, status, { ...(r.id !== undefined && { id: r.id }), ...(r.code !== undefined && { check: r.code }), ...tp });
      page().fileLines([{ kind: 'out', did: ct.did, name: ct.name, id: r.id ?? null, text: m.content, label: m.label ?? '', status, ...(r.code !== undefined && { code: r.code }), via: d.name, ...tp }]);
      said(`a message to ${ct.name} sent as you for ${d.name} (${status})`);
      return;
    }
    if (x.typ === 'fetch') {
      const m = readFetch(x), it = car().history().messages.find((y) => y.type === 'file' && y.id === m.file && typeof y.path === 'string');
      const bytes = it ? files.read(it.path) : null;
      if (bytes === null) fail(404, 'file_unknown', `${d.name} asks for a file that is not here (${m.file})`);
      await car().sendFile(d.did, { bytes, name: String(it.name ?? 'file') });
      said(`${String(it.name)} sent to ${d.name} (it asked)`);
      return;
    }
    if (d.rank !== 'full') fail(409, 'device_seat', `a handover from ${d.name}, not a FULL device: ignored`);
    // Only after a seat move, from the one device that held it before: the first FULL device to hand over at this epoch,
    // within HELD_FILE_S of the move (its messages and sessions may come in two or three parts); any other, or later, ignored.
    const ep = l?.seat?.epoch ?? 0, hoAt = local().ho_from;
    if (d.did === here()?.did || !(nowS() - (l?.seat?.iat ?? 0) <= HELD_FILE_S)) fail(409, 'device_handover', `a handover from ${d.name}, not after a seat move: ignored`);
    if (hoAt?.epoch === ep && hoAt.did !== d.did) fail(409, 'device_handover', `a handover from ${d.name}: ${hoAt.name ?? 'another device'} handed over at this move already: ignored`);
    if (hoAt?.epoch !== ep) setLocal((y) => { y.ho_from = { epoch: ep, did: d.did, name: d.name }; });
    const m = readHandover(x), names = new Map(car().contacts().contacts.map((y) => [y.did, y.name]));
    if (m.items.length) {
      page().fileLines(m.items.map((it) => itemRecord(it, names.get(it.contact) ?? null)));
      car().mirrorItems(m.items);
      said(`${d.name} handed over ${m.items.length} message(s) it took as the seat`);
    }
    if (typeof m.snapshot === 'string') sessions(d, unb64(m.snapshot));
    else if (typeof m.snapshot_sha256 === 'string') { setLocal((y) => { (y.handover ??= {})[m.snapshot_sha256] = nowS(); }); handoverFiles(); }
  }
  /** An old seat's sealed sessions opened with the snapshot key and kept apart (carrier.mjs mergeHeld). */
  function sessions(d, bytes) {
    if (!keys) { said(`${d.name} handed over its sessions: kept for when the keys are open here`); return false; }
    const b = openSnapshotUnder(bytes, keys.snap, { operator: operator() }), r = car().mergeHeld(JSON.parse(b.files.carrier));
    said(`${d.name} handed over its sessions: ${r.opened} message(s) held here opened${r.held ? `, ${r.held} still held` : ''}`);
    return true;
  }
  /** Sessions handed over as a file: once it is here (and the keys), merged; the file removed; waited for 7 days. */
  function handoverFiles() {
    const wait = local().handover ?? {}, t = nowS();
    if (!Object.keys(wait).length) return;
    const got = car().history().messages.filter((y) => y.type === 'file' && typeof y.path === 'string');
    for (const [h, at] of Object.entries(wait)) {
      if (at < t - HELD_FILE_S) { delete wait[h]; continue; }
      const f = got.find((y) => y.sha256 === h);
      const bytes = f ? files.read(f.path) : null;
      if (bytes === null || !keys) continue;
      try { sessions({ name: 'the old seat' }, bytes); } catch (e) { said(`handover: ${e.message}`); }
      files.remove(f.path);
      delete wait[h];
    }
    setLocal((y) => { if (Object.keys(wait).length) y.handover = wait; else delete y.handover; });
  }

  // ---- renewals: each live device's attestation, 14 days, renewed a week before it ends (signed with the identity here)
  async function renewDue() {
    const l = list(), t = nowS(), s = me(), p = paired(), k = rosterNow(), loc = local(), done = [];
    for (const d of live(l)) {
      if (d.did === here()?.did || !p.has(d.did)) continue;
      const w = k?.workers?.[d.worker], exp = loc.renewed?.[d.did] ?? w?.until ?? w?.attestation?.body?.exp ?? d.added + DEVICE_DAYS * 86400;
      if (exp - t >= RENEW_BEFORE) continue;
      const secret = unhex(s.secret);
      let attestation;
      try { attestation = operatorAttestation({ secret, iss: didOf(headOf(s)), sub: d.did, relay: car().relay, now: t, days: DEVICE_DAYS }); } finally { secret.fill(0); }
      try { await toDevice(d.did, { v: 'sigelo-device/1', typ: 'renew', attestation, issuer: headOf(s) }); } catch (e) { said(`renewal of ${d.name}: not sent (${e.message})`); continue; }
      setLocal((y) => { (y.renewed ??= {})[d.did] = attestation.body.exp; });
      done.push(d.name);
    }
    if (done.length) said(`renewed: ${done.join(', ')}`);
    try { const w = await renewWorkers(); if (w.length) said(`vouching renewed: ${w.join(', ')}`); } catch (e) { said(`renewals: ${e.message}`); }
  }
  // ---- agents enrolled on other computers (roster placed remote): their vouching (90 days) renewed WORKER_RENEW_BEFORE ahead,
  // as the CLI's renewWorkers: unless its switch is off (renew: false); only: that one now (Renew now). Kept in the round's file.
  async function renewWorkers(only) {
    const k = rosterNow(), t = nowS(), s = me(), loc = local(), done = [];
    const cs = car().contacts().contacts.filter((x) => !x.revoked);
    for (const [i, w] of Object.entries(k?.workers ?? {})) {
      if (w.placed !== 'remote' || w.revoked !== undefined || w.retired !== undefined) continue;
      if (only !== undefined ? Number(i) !== only : w.renew === false) continue;
      const exp = loc.renewed?.[w.original] ?? w.until ?? w.attestation?.body?.exp ?? w.at + 90 * 86400;
      if (only === undefined && exp - t >= WORKER_RENEW_BEFORE) continue;
      const ct = cs.find((x) => x.did === w.original || x.chain?.includes(w.original));
      if (!ct) { if (only !== undefined) fail(409, 'renew_unpaired', `${w.name} is not paired here: it renews once it is`); continue; }
      const secret = unhex(s.secret);
      let attestation;
      try { attestation = operatorAttestation({ secret, iss: didOf(headOf(s)), sub: w.original, relay: w.attestation?.body?.claims?.relay ?? car().relay, now: t }); } finally { secret.fill(0); }
      try { await toDevice(ct.did, { v: 'sigelo-device/1', typ: 'renew', attestation, issuer: headOf(s) }); } catch (e) { if (only !== undefined) throw e; said(`renewal of ${w.name}: not sent (${e.message})`); continue; }
      setLocal((y) => { (y.renewed ??= {})[w.original] = attestation.body.exp; });
      done.push(w.name);
    }
    return done;
  }
  /** The renewed end of an agent's vouching this seat sent (its original DID), or null. */
  const renewedOf = (original) => local().renewed?.[original] ?? null;

  // ---- the snapshot: the operator's files sealed under the snapshot key (device.mjs SNAP_FILES, as the CLI's buildSnapshot)
  function snapshotOf(l) {
    const p = pathsFor(`${BASE}.json`), where = { carrier: p.state, contacts: p.store, ui: `${BASE}.ui.json`, enrol: enrolPath(`${BASE}.json`), records: RECORDS, groups: `${BASE}.groups.json`, groups2: `${BASE}.groups2.json` };
    const texts = {};
    for (const [k, f] of Object.entries(where)) { const b = files.read(f); if (b !== null) texts[k] = td.decode(b); }
    texts.carrier ??= '{}'; texts.contacts ??= '{}'; texts.devices = JSON.stringify(l);
    const r = rosterNow();
    if (r?.workers) texts.roster = JSON.stringify(r.workers);
    const body = snapshotBody({ operator: l.operator, epoch: l.seat?.epoch ?? 1, seq: l.seq, iat: nowS(), files: texts });
    return { bytes: sealSnapshotUnder(body, keys.snap), body };
  }
  async function sendSnapshot(to, bytes, body) {
    const meta = { v: 'sigelo-device/1', typ: 'snapshot', epoch: body.epoch, seq: body.seq, sha256: sha(bytes), size: bytes.length };
    if (bytes.length <= INLINE_MAX) { await toDevice(to, { ...meta, data: b64(bytes) }); return; }
    const name = `sigelo-snapshot-${body.epoch}-${body.seq}.sgs`, r = await car().sendFile(to, { bytes, name });
    if (r.status === 'refused') fail(409, 'device_snapshot', `the snapshot file was refused: ${JSON.stringify(r)}`);
    await toDevice(to, { ...meta, file: name });
  }
  /** To every FULL standby when it changed and an hour has passed: what a forced take there starts from. */
  async function pushSnapshots() {
    const l = list(), h = here(), t = nowS(), loc = local();
    if (!keys || (loc.sent && t - loc.sent.at < HOUR)) return 0;
    const p = paired(), to = live(l).filter((d) => d.rank === 'full' && d.did !== h.did && p.has(d.did));
    if (!to.length) return 0;
    const { bytes, body } = snapshotOf(l), sum = sha(te.encode(JSON.stringify([body.epoch, body.seq, body.files])));
    if (loc.sent?.sha256 === sum) return 0;
    let n = 0;
    for (const d of to) { try { await sendSnapshot(d.did, bytes, body); n++; } catch (e) { said(`snapshot to ${d.name}: not sent (${e.message})`); } }
    setLocal((y) => { y.sent = { sha256: sum, at: t }; });
    if (n) said(`snapshot sent to ${n} standby device(s)`);
    return n;
  }

  // ---- the sealed copy at the relay (multi-device M4, vault.mjs), as the CLI's vaultRound
  const vaultLocal = () => readJ(VAULT) ?? { v: 'sigelo-vault-local/1' };
  const setVault = (fn) => { const x = vaultLocal(); fn(x); writeJ(VAULT, x); return x; };
  /** V_j's identity attested anew (30 days) by the identity here, on a carrier of its own; its files gone after. */
  async function asReader(fn) {
    const s = me(), t = nowS(), secret = unhex(s.secret), relay = car().relay;
    let attestation;
    try { attestation = operatorAttestation({ secret, iss: didOf(headOf(s)), sub: didOf(keys.reader.genesis), relay, now: t, days: VAULT_DAYS }); } finally { secret.fill(0); }
    const id = { ...keys.reader, attestations: [attestation], issuers: [headOf(s)] }, c = readerCarrier(id, READER, relay);
    try { return await fn(c, relay); } finally {
      await c.stop().catch(() => {});
      const p = pathsFor(READER);
      for (const f of [p.store, p.state, `${p.state}.lock`, p.log].filter(Boolean)) files.remove(f);
    }
  }
  const vaultHash = (l, recs) => sha(te.encode(JSON.stringify([l.devices.map(({ seen: _s, ...d }) => d), l.seat ?? null, recs])));
  function wireRecords(l) {
    const t = nowS();
    return withRecords((st) => {
      SY.prune(st, t);
      SY.fold(st, projection(l, st), { by: here()?.did ?? operator(), now: t, order: l.devices.map((d) => d.did) });
      // No picture in the copy: it stays small (a restore from it shows initials until the pictures come again).
      return Object.values(st.records).filter((r) => !SY.picsOnly(r.k)).map((r) => SY.wire(r));
    });
  }
  let vaulting = null;
  async function vaultRound(force = false) {
    // The seat moved here (an epoch after the first, not yet seen by the copy here): the copies at the relay read, none
    // taken; one there turns the switch on (unless turned off here) and sets the counter past it (vault.mjs probeVault), once per epoch.
    const e0 = list()?.seat?.epoch;
    if (holds() && keys && e0 > 1 && vaultLocal().epoch !== e0) {
      try {
        const top = await asReader((reader, relay) => probeVault(reader, { relay, topic: keys.topic, R: keys.R }));
        setVault((x) => { x.epoch = e0; if (top > 0) { x.on ??= true; x.seq = Math.max(x.seq ?? 0, top); delete x.at; delete x.hash; } });
      } catch { /* not read (offline, the relay): again at the next round */ }
    }
    const st = vaultLocal(), t = nowS();
    if (!st.on || st.pending || !holds()) return null;
    // Not on a Pro licence (the relay's word at the last login): no refresh, so the copy written before stays.
    if (vaultPro(car()) === false) return null;
    if (!force && Number.isSafeInteger(st.at) && t - st.at < HOUR) return null;
    if (!force && Number.isSafeInteger(st.tried) && t - st.tried < VAULT_RETRY) return null;
    if (!keys) { if (!st.waits) setVault((x) => { x.waits = true; }); return null; }
    const recs = wireRecords(list()), hash = vaultHash(list(), recs);
    if (!force && !refreshDue(st, { now: t, hash })) return null;
    if (vaulting) return vaulting;
    vaulting = (async () => {
      setVault((x) => { x.tried = t; delete x.waits; });
      try {
        const l = (await stampList(HOUR)) ?? list(), seq = (st.seq ?? 0) + 1, { bytes } = snapshotOf(l);
        const parts = sealVaultUnder(vaultBody({ operator: l.operator, j: keys.j, seq, iat: t, devices: l, records: recs, snapshot: b64(bytes) }), keys.R);
        const { dropped } = await asReader((reader, relay) => refreshVault({ seat: car(), reader, relay, topic: keys.topic, parts }));
        const p = paired();
        let keep = 0;
        for (const d of live(l).filter((x) => x.role === 'keep' && p.has(x.did))) {
          try { for (const part of parts) await sendPart(d.did, part, readVaultHeader(part)); keep++; } catch (e) { said(`the copy to ${d.name}: not sent (${e.message})`); }
        }
        const size = parts.reduce((a, x) => a + x.length, 0);
        setVault((x) => { Object.assign(x, { seq, at: t, hash, size, parts: parts.length }, l.seat && { epoch: l.seat.epoch }); delete x.error; delete x.tried; });
        said(`the sealed copy at the relay refreshed (copy ${seq}, ${size} bytes)`);
        return { seq, size, parts: parts.length, dropped, keep };
      } catch (e) {
        setVault((x) => { x.error = String(e.message).slice(0, 200); });
        throw e;
      }
    })();
    try { return await vaulting; } finally { vaulting = null; }
  }
  async function sendPart(to, part, h) {
    const meta = { v: 'sigelo-device/1', typ: 'vault', j: h.j, seq: h.seq, topic: keys.topic, part: h.part, parts: h.parts, sha256: sha(part), size: part.length };
    if (part.length <= INLINE_MAX) { await toDevice(to, { ...meta, data: b64(part) }); return; }
    const name = `sigelo-vault-${h.seq}-${h.part}.sgv`, r = await car().sendFile(to, { bytes: part, name });
    if (r.status === 'refused') fail(409, 'device_vault', `the part was refused: ${JSON.stringify(r)}`);
    await toDevice(to, { ...meta, file: name });
  }
  const vaultView = () => {
    const x = vaultLocal();
    const pro = vaultPro(page()?.carrier), paused = pro === false && x.on === true ? pausedUntil(x) : null;
    return { on: x.on === true, seq: x.seq ?? null, at: x.at ?? null, size: x.size ?? null, parts: x.parts ?? null, error: x.error ?? null, label: VAULT_SWITCH, says: VAULT_SAYS, here: true,
      pro, ...(pro === false && { needs: VAULT_NEEDS_PRO }), paused };
  };
  /** POST /api/devices/vault at the seat: on (written now), off (taken off the relay: V_j reads it away), refresh. */
  async function vaultSet(b, { online }) {
    if ((b.on !== undefined && typeof b.on !== 'boolean') || (b.refresh !== undefined && b.refresh !== true) || (b.on === undefined && b.refresh === undefined)) fail(400, 'body', 'on: true or false; or refresh: true');
    if (b.on === false) {
      setVault((x) => { x.on = false; for (const k of ['at', 'hash', 'size', 'parts', 'error', 'tried', 'waits', 'pending']) delete x[k]; });
      let dropped = 0;
      if (online()) { await primeNow(); if (keys) dropped = (await asReader((reader, relay) => readVault(reader, { relay, topic: keys.topic, quietMs: 800, waitMs: 5000 }))).length; }
      return { ...vaultView(), dropped };
    }
    if (vaultPro(car()) === false) fail(409, 'vault_pro', VAULT_NEEDS_PRO);
    if (b.on === true) setVault((x) => { x.on = true; delete x.pending; });
    if (!vaultLocal().on) fail(409, 'vault_off', 'the copy is off: turn it on first');
    if (!online()) fail(409, 'offline', 'not connected to the relay: the copy is written at the next round');
    await primeNow();
    if (!keys) fail(409, 'keeper', 'the keys did not open here (the screen lock was not confirmed)');
    const r = await vaultRound(true);
    return { ...vaultView(), ...(r && { dropped: r.dropped, keep: r.keep }) };
  }

  // ---- the seat moving away (design §1): given on a seat-ask, or taken by force elsewhere (this device's own inbox)
  const opKeys = () => { const s = me(); return [s.genesis.key, ...(s.rotations ?? []).map((x) => x.next_genesis.key)]; };
  /** Another live FULL device in the list: only then can the seat move. */
  const others = (l) => Boolean(l) && live(l).some((d) => d.rank === 'full' && d.did !== here()?.did);
  /** This device's own identity attested anew (DEVICE_DAYS) by the identity here, on a carrier of its own (its files kept). */
  async function asDevice(fn) {
    const s = me(), t = nowS(), secret = unhex(s.secret), relay = car().relay;
    let attestation;
    try { attestation = operatorAttestation({ secret, iss: didOf(headOf(s)), sub: here().did, relay, now: t, days: DEVICE_DAYS }); } finally { secret.fill(0); }
    const c = readerCarrier({ ...keys.device, attestations: [attestation], issuers: [headOf(s)] }, DEVICE, relay);
    try { return await fn(c); } finally { await c.stop().catch(() => {}); }
  }
  /** Not from a round (the pairing waits for your carrier to answer): this device paired with you, once. → whether it is. */
  async function pairDevice() {
    const h = here(), l = list();
    if (!keys?.device || !h || !holds(l) || !others(l)) return false;
    if (paired().has(h.did)) return true;
    car().presetTier(h.did, 'own');
    const inv = await car().invite({ name: h.name, short: false });
    // Connected, or the answer delivered (your carrier added it; its reply completes the pairing at this device's next read).
    const r = await asDevice((c) => c.accept(inv.code, { name: 'operator', wait: 10 })), ok = r?.status === 'connected' || paired().has(h.did);
    if (ok) said(`this device (${h.name}) is paired with you: a take by force elsewhere reaches it`);
    return ok;
  }
  /** A FULL standby's seat-ask, as `device seat give`: the snapshot of the list at epoch + 1 to it, then the list to all. */
  async function give(d) {
    const cur = list(), s = me(), t = nowS(), secret = unhex(s.secret);
    let next;
    try { next = signList({ operator: cur.operator, seq: cur.seq + 1, iat: t, devices: cur.devices, seat: nextSeat(cur.seat, d.did, t) }, (b) => signWith(secret, b)); } finally { secret.fill(0); }
    const { bytes, body } = snapshotOf(next);
    await sendSnapshot(d.did, bytes, body);
    writeJ(LIST, next);
    await pushList(next, 'seat');
    said(`the seat went to ${d.name} (it asked; epoch ${next.seat.epoch}): this device no longer logs in as you`);
    return d.name;
  }
  /** The carrier's sessions only (no inbox, no log), sealed under the snapshot key: the handover's, as the CLI's. */
  function sessionsSealed(next) {
    let peers = {};
    try { peers = JSON.parse(td.decode(files.read(pathsFor(`${BASE}.json`).state) ?? te.encode('{}'))).peers ?? {}; } catch {}
    const only = Object.fromEntries(Object.entries(peers).filter(([, e]) => e?.session).map(([d, e]) => [d, { session: e.session }]));
    if (!Object.keys(only).length) return null;
    const body = snapshotBody({ operator: operator(), epoch: Math.max(1, (next.seat?.epoch ?? 2) - 1), seq: next.seq, iat: nowS(), files: { carrier: JSON.stringify({ peers: only }), contacts: '{}', devices: JSON.stringify(next) } });
    return sealSnapshotUnder(body, keys.snap);
  }
  /**
   * This device's own inbox, while it holds the seat: a newer list from you naming another holder (a take by force) taken,
   * the handover sent to the new seat; what another seat mirrored here meanwhile filed. → the new holder's name, or null.
   */
  async function checkDevice() {
    const l = list(), h = here(), t = nowS();
    if (!keys?.device || !h || !holds(l) || !others(l) || !paired().has(h.did) || (checked && t - checked < checkS)) return null;
    checked = t;
    return asDevice(async (c) => {
      const b = await c.inbox({ wait: 0 }), op = operator();
      if (b.offline !== undefined) return null;
      let next = null;
      const items = [];
      for (const m of c.takeDevices()) {
        if (m.from !== op) continue;
        const x = m.content;
        try {
          if (x?.typ === 'list' || x?.typ === 'seat' || x?.typ === 'wipe') next = acceptList(next ?? list(), x.devices, { keys: opKeys() });
          else if (x?.typ === 'mirror') items.push(...readMirror(x).items);
        } catch { /* stale, a replay, or not yours: the list here stands */ }
      }
      if (items.length) {
        const names = new Map(car().contacts().contacts.map((y) => [y.did, y.name]));
        page().fileLines(items.map((it) => itemRecord(it, names.get(it.contact) ?? null)));
        said(`${items.length} message(s) another seat passed on to this device filed`);
      }
      if (!next || next.seat?.holder === h.did) { if (next) writeJ(LIST, next); return null; }
      // The seat moved: what this carrier took and never passed on, with its sessions, to the new seat (as the operator's DID).
      const pending = car().mirrorPending(), sealed = sessionsSealed(next), send = (content) => c.send(op, content, { label: DEVICE_LABEL, internal: DEVICE_SEND });
      try {
        const inline = sealed && sealed.length <= HANDOVER_MAX ? b64(sealed) : null;
        if (inline !== null && JSON.stringify(pending).length + inline.length <= HANDOVER_MAX) await send(handoverMessage(pending, inline));
        else {
          if (pending.length) await send(handoverMessage(pending));
          if (inline !== null) await send(handoverMessage([], inline));
          else if (sealed) {
            const r = await c.sendFile(op, { bytes: sealed, name: `sigelo-handover-${next.seat.epoch}.sgs` });
            if (r.status === 'refused') fail(409, 'device_handover', `the sessions file was refused: ${JSON.stringify(r)}`);
            await send(handoverMessage([], undefined, sha(sealed)));
          }
        }
        said(`${pending.length} message(s) this device took as the seat handed over to the new seat${sealed ? ', with its sessions' : ''}`);
      } catch (e) { said(`handover: not sent (${e.message})`); }
      writeJ(LIST, next);
      const holder = next.devices.find((d) => d.did === next.seat.holder)?.name ?? next.seat.holder;
      said(`the seat moved to ${holder} (epoch ${next.seat.epoch}): this device no longer logs in as you`);
      return holder;
    });
  }

  // ---- the round
  async function round() {
    const c = car(), msgs = c.takeDevices();
    const l = list();
    if (!holds(l)) return {};
    const recs = [];
    for (const m of msgs) {
      const d = l.devices.find((x) => x.did === m.from);
      try {
        const x = readMessage(m.content);
        if (!d) fail(409, 'device_from', `a device message from ${m.name} (${m.from}), not a device of your list: ignored`);
        if (keepRefuses(d, x.typ)) {
          if (x.typ === 'send' && typeof x.rid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(x.rid)) await answer(d, x.rid, 'refused', { check: KEEP_ONLY });
          fail(409, KEEP_ONLY, `${x.typ}${x.typ === 'call' && x.page !== undefined ? ' {page}' : ''} from ${d.name}, a backup-only device: refused`);
        }
        if (x.typ === 'call') continue;   // the page's Line took those (a standby's ring answer, its page beacon)
        if (x.typ === 'file-ask' || x.typ === 'file-have') continue;   // Get again among my devices: the page's (design/storage.md §6)
        if (x.typ === 'topic-ask') continue;   // a standby's topic step: the page's (design/topics.md §2)
        if (x.typ === 'sync' || x.typ === 'state-ask') {
          if (d.revoked !== undefined) fail(409, 'device_revoked', `${x.typ} from ${d.name}, revoked: ignored`);
          recs.push(m);
          continue;
        }
        if (x.typ === 'send' || x.typ === 'fetch' || x.typ === 'handover') {
          if (d.revoked !== undefined) fail(409, 'device_revoked', `${x.typ} from ${d.name}, revoked: ignored`);
          await act(d, x, l);
          continue;
        }
        if (x.typ === 'wiped') {
          if (d.revoked === undefined) fail(409, 'device_wipe', `${d.name} says it wiped itself, but it is not revoked: ignored`);
          await c.forget(m.from);
          said(`${d.name} wiped its keys and is forgotten`);
          continue;
        }
        if (x.typ === 'seat-ask') {
          if (d.revoked !== undefined || d.rank !== 'full') fail(409, 'device_seat', `${d.name} asks for the seat, but it is not a live FULL device: ignored`);
          if (!keys) { said(`${d.name} asks for the seat: it goes once your keys are open here (open the app); or take it there by force`); continue; }
          return { gave: await give(d) };
        }
        fail(409, 'device_message', `${x.typ} from ${d.name}: not for the seat`);
      } catch (e) { said(`device: ${e.message}`); }
    }
    try { const gone = await checkDevice(); if (gone !== null) return { gave: gone }; } catch (e) { said(`this device's inbox: ${e.message}`); }
    try { handoverFiles(); } catch (e) { said(`handover: ${e.message}`); }
    try { const hc = c.heldCount(); if (hc.held && hc.alt) { const o = c.retryHeld(); if (o.opened) said(`${o.opened} held message(s) opened`); } } catch {}
    try { await records(recs); } catch (e) { said(`records: ${e.message}`); }
    try { await renewDue(); } catch (e) { said(`renewals: ${e.message}`); }
    try { await stampList(SEEN_EVERY); } catch (e) { said(`device list: ${e.message}`); }
    try { await pushSnapshots(); } catch (e) { said(`snapshot: ${e.message}`); }
    try { await vaultRound(); } catch (e) { said(`the sealed copy: ${e.message}`); }
    return {};
  }

  return { round, prime, primeNow, drop, records, vaultRound, vaultView, vaultSet, pairDevice, notes, holds, keys: () => keys !== null,
    renewWorker: async (i) => (await renewWorkers(i)).length > 0, renewedOf };
}
