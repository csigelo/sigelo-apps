// SPDX-License-Identifier: AGPL-3.0-only
// The `local` backend of the page: apps/agent/UI-API.md's route table in the
// page, over a carrier running in it on the browser platform (platform-web.mjs). The routes are
// apps/contact/page.mjs's, the ones `sigelo-agent ui` serves, so every answer is the same JSON; what this
// app has not (an agents' directory, devices to add, a seat) answers as an empty list or a refusal.
//
//   const r = makeRouter({ platform, identity, mode, options })
//   await r.start()                    one owner per identity (navigator.locks), the session, the first drain
//   await r.call(method, path, body)   → { status, body }: the route's JSON, as the HTTP backend answers it
//   r.onChange(fn)                     fn() after anything that changes /api/state (events pushed; the same `since`)
//   r.mode()                           { kind: 'safe' | 'full', worker?, standby? }: the page's banner
//   await r.stop()
//
// seat: after a restore from seed (seed.mjs seatOf): { info() → {holder, epoch, here} | null, take(now),
// here() → this device {name, did, worker} | null, restored() → {on, keeper, seat} | null }. info().here false: the seat is on another device: start()
// takes the owner lock but never logs in (writes refused 409 seat_elsewhere, the page's banner), until
// POST /api/seat/take {confirm: true, password?} signs the list naming this device (seat take --force semantics;
// password: the words password, needed when the words are kept, words.mjs).
// identity(): the identity file as sigelo-agent writes it ({ secret, genesis, rotations,
// attestations, issuers }), read at every operation. Its files live under the name `app/me.local.json`
// in the platform's files (contacts, carrier state, history, the page's data, links).
// The relay new codes name: options.relay or the platform's env.relay when given (fixed, as SIGELO_RELAY
// is for `sigelo-agent ui`), else the page's setting (GET/POST /api/settings, in the page's data),
// else relay.sigelo.ai. presetRelay(files, host): the first-start form's choice, before any router.
// Big files: where the platform has a shell that holds them (platform.big: the
// Android app's bridge), the page runs the transfer engine itself, the bytes in the shell, the direct path
// on the WebView's RTCPeerConnection (none: no transfer); /api/transfers* as `sigelo-agent ui` serves them,
// a file named by the doc the system's picker or camera gave. No Tor here.
// A restore from a backup file (backup.mjs) leaves a mark: start() then begins every session afresh, before anything is sent.
// computer: { name(), call(method, path, body?) → { status, body } }, a computer of this operator paired to this profile:
// the keeper's routes go there, a limit signed here (apps/contact/page.mjs "Keeper"). Not given by boot.mjs yet.
// keeper: { load() → bytes | null, save(bytes) } (seed.mjs keeperOf: the sealed keeper of a restore or a create):
// the Agents list and their enrolment (apps/contact/page.mjs); without one (an imported SAFE or FULL file) the
// list is empty and enrolling refuses `keeper`.
// standby: { operator() → the operator's original DID, seat() → { name, order? } | null }: this identity is a device of the
// operator's list, reading through the seat (multi-device M2, apps/contact/standby.mjs): the chats are the seat's mirror,
// sends go through it, edits are records (app/me.local.records.json). Given by the app once it is a listed device
// (standbyOf below; seat() null: the list names no holder, the seat is free).
// The seat's states (multi-device M3, GET /api/seat: page.mjs seatView): here, standby (reading through <A>, or a spare
// restored from seed that only knows of it), free, taking. POST /api/seat/take {confirm: true, again?: true, password?}:
// when the seat was heard of in the last hour (recent), a second confirm (again: true) is needed, else 409 seat_recent.
// A device that is not the operator (SAFE): the lists the seat pushes (from the operator that attested this identity) are
// checked under the operator's key (its contact's current key) and kept (app/me.local.devices.json); onStandby() once one makes this app a standby (boot.mjs reloads).
import { did as didOf } from 'sigelo';
import { Carrier, DEFAULT_RELAY, UNLOGGED, pathsFor } from './vendor/contact/carrier.mjs';
import { checkRelay } from './vendor/contact/invite.mjs';
import { enrolPath } from './vendor/contact/enrol.mjs';
import * as G from './vendor/contact/group.mjs';
import * as G2 from './vendor/contact/group2.mjs';
import * as L from './vendor/contact/link.mjs';
import { makePage, refuse } from './vendor/contact/page.mjs';
import { makeStandby } from './vendor/contact/standby.mjs';
import { codeKind } from './vendor/contact/short.mjs';
import { Engine as TransferEngine } from './vendor/contact/transfer-engine.mjs';
import { webIo, webTransfers } from './vendor/contact/transfer-web.mjs';
import * as rtcWeb from './vendor/contact/rtc-web.mjs';
import { freshAfterRestore } from './backup.mjs';
import { acceptList } from './vendor/contact/device.mjs';

export const IDENTITY = 'app/me.local.json';
const unhex = (s) => {
  if (typeof s !== 'string' || !/^[0-9a-f]{64}$/.test(s)) refuse(409, 'identity', 'this app holds no usable key (secret: 32 bytes as hex)');
  return Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16));
};
const bundleOf = (s) => ({ v: 'sigelo/0', typ: 'bundle', genesis: s.genesis, rotations: s.rotations ?? [], bindings: s.bindings ?? [], attestations: s.attestations ?? [], issuers: s.issuers ?? [] });
const headOf = (s) => (s.rotations ?? []).at(-1)?.next_genesis ?? s.genesis;
const utf8 = (s) => new TextEncoder().encode(s);
const text = (b) => (b === null ? null : new TextDecoder().decode(b));

const DATA_FILE = `${IDENTITY.replace(/\.json$/, '')}.ui.json`, RECORDS_FILE = `${IDENTITY.replace(/\.json$/, '')}.records.json`;
// The signed device list (seed.mjs LIST): the seat's, or as the seat pushed it to this device (multi-device M3).
export const LIST = `${IDENTITY.replace(/\.json$/, '')}.devices.json`;
const readList = (files) => { try { const b = files.read(LIST); return b === null ? null : JSON.parse(new TextDecoder().decode(b)); } catch { return null; } };
/** The first-start form's relay into the page's data (what POST /api/settings keeps); relay.sigelo.ai or empty: none kept. */
export function presetRelay(files, host) {
  const raw = files.read(DATA_FILE);
  let d = {};
  try { d = raw === null ? {} : JSON.parse(new TextDecoder().decode(raw)) ?? {}; } catch {}
  const h = String(host ?? '').trim().toLowerCase();
  d.settings = { ...(d.settings ?? {}) };
  if (h === '' || h === DEFAULT_RELAY) delete d.settings.relay;
  else { checkRelay(h); d.settings.relay = h; }
  files.write(DATA_FILE, utf8(JSON.stringify(d)));
}

/**
 * A device of the operator's list (multi-device M3): this identity is not the operator, the list kept here (router.mjs
 * listRound: checked under the operator's key as it came) names it a live device, and the seat is not this one. → the
 * router's `standby` { operator, seat } (seat() → { name, order } of the holder, or null: the list names none, the seat is
 * free), or null: start as before.
 */
/** The operators that attested this identity (sigelo-relay/operator, as device scan and enrol write them): whose lists it takes. */
const operatorsOf = (s) => new Set((s?.attestations ?? []).filter((a) => a?.body?.ctx === 'sigelo-relay/operator' && typeof a.body.iss === 'string').map((a) => a.body.iss));
export function standbyOf(platform, identity) {
  const l = readList(platform.files);
  let me;
  try { me = didOf(identity().genesis); } catch { return null; }
  if (!l || typeof l.operator !== 'string' || l.operator === me || !operatorsOf(identity()).has(l.operator) || !Array.isArray(l.devices)) return null;
  if (!l.devices.some((d) => d?.did === me && d.revoked === undefined) || l.seat?.holder === me) return null;
  const list = () => readList(platform.files) ?? l;
  return {
    operator: () => list().operator,
    seat: () => { const x = list(), d = x.seat && x.devices.find((e) => e.did === x.seat.holder && e.revoked === undefined); return d ? { name: d.name, order: x.devices.map((e) => e.did) } : null; },
  };
}

export const FULL_IMPORT = 'an operator identity (FULL) with no signed device list naming this app the seat would log in as you beside the device that holds it (the two lose each other\'s messages): refused. Restore from your 25 words here instead (the seat here or on another device), or import the SAFE file sigelo-agent device scan wrote for this app';
const DEVICES_HERE = 'devices are added, scanned and revoked on the operator\'s computer (sigelo-agent ui), not in this app';

export function makeRouter({ platform, identity, mode: mode0 = { kind: 'safe' }, options = {}, seat = null, keeper = null, words = null, computer = null, standby = null, onStandby = null }) {
  const mode = { ...mode0 };
  const { files } = platform;
  const paths = pathsFor(IDENTITY), base = IDENTITY.replace(/\.json$/, '');
  const historyFile = `${base}.history.jsonl`, dataFile = DATA_FILE, linksFile = L.linksPath(IDENTITY);
  const me = () => {
    const s = identity(), chain = [didOf(s.genesis), ...(s.rotations ?? []).map((r) => didOf(r.next_genesis))];
    return { did: didOf(headOf(s)), original: chain[0], chain };
  };
  let roster = null;
  const opened = async () => { const b = await keeper.load(); if (b === null) return null; try { return JSON.parse(text(b)); } finally { b.fill(0); } };
  const strip = (k) => { if (k === null) return null; const { root_hex: _, ...rest } = k; return rest; };
  const env = Object.fromEntries(Object.entries(platform.env ?? {}).filter(([k, v]) => v !== undefined && v !== null && ['relay', 'endpoints', 'retentionDays', 'shortRelay', 'registry'].includes(k)));
  // The transfers' io, the records in this profile's files, the bytes in the shell.
  const big = platform.big ?? null, rtc = typeof globalThis.RTCPeerConnection === 'function' ? rtcWeb : null;
  const tio = big ? webIo({ files, big, base }) : null;
  const page = makePage({
    makeCarrier: (onEvent, kept) => new Carrier({
      identity: () => { const s = identity(); return { secret: unhex(s.secret), bundle: bundleOf(s) }; },
      ...paths, ...kept, ...env, ...options, keep: true, onEvent, platform,
    }),
    relayFixed: options.relay ?? env.relay ?? null,
    link: L, linksFile, enrolFile: enrolPath(IDENTITY), codeKind, unlogged: UNLOGGED,
    // Groups (GROUPS.md): handled at each drain, the file beside the identity's (app/me.local.groups.json).
    groups: G, groupsFile: G.groupsPath(IDENTITY),
    // Home groups (design/groups-build.md step 5): the carrier stays at their home relays and registers push there; the page
    // syncs them at each `home` it says (app/me.local.groups2.json).
    groups2: G2, groups2File: G2.groups2Path(IDENTITY),
    // The history and the page's data: files of the platform (IndexedDB behind them), written whole.
    store: {
      readHistory: () => text(files.read(historyFile)),
      append: (line) => { const had = files.read(historyFile); files.write(historyFile, had === null ? utf8(line) : concat(had, utf8(line))); },
      clearHistory: () => files.write(historyFile, new Uint8Array(0)),
      readData: () => text(files.read(dataFile)),
      writeData: (t) => files.write(dataFile, utf8(t)),
      // Pictures (UI-API.md "Pictures"): one file each under app/me.local.pictures/, in this profile's storage.
      readPicture: (name) => files.read(`${base}.pictures/${name}`),
      writePicture: (name, bytes) => { if (bytes === null) files.remove(`${base}.pictures/${name}`); else files.write(`${base}.pictures/${name}`, bytes); },
    },
    hooks: {
      me,
      // A standby (multi-device M2): this identity is a device of the list, reading through the seat; its records beside it.
      ...(standby && { standby: (carrier) => makeStandby({ carrier, self: () => me().original, operator: standby.operator, seat: standby.seat,
        records: { read: () => text(files.read(RECORDS_FILE)), write: (t) => files.write(RECORDS_FILE, utf8(t)) } }) }),
      ...(tio && { transfers: {
        lib: webTransfers(tio, { rtc }), identity: IDENTITY,
        // The screen kept on while a transfer moves (the shell's awake): locked, Android stops the app sooner or later.
        make: (carrier, onEvent, o) => {
          let on = false;
          const e = new TransferEngine({ carrier, io: tio, rtc: async () => rtc, maxServe: 2, compared: o?.compared, ...(o?.policy && { policy: o.policy }), onEvent: (x) => {
            onEvent(x);
            const now = e.attempts.size > 0;
            if (now !== on) { on = now; void big.awake?.(now).catch(() => {}); }
          } });
          return e;
        },
        pick: (o) => big.pick(o), photo: (o) => big.photo(o), open: (uri, name) => big.open(uri, name),
        // Voice messages: the recording in the shell (a partial, then a file sent as a photo is), RECORD_AUDIO asked
        // first; one that landed read back by range from the app's origin to play (at most 16 MiB).
        ...(big.keep && { rec: {
          write: (rec, offset, bytes) => big.write(rec, offset, bytes), keep: (rec, name) => big.keep(rec, name),
          read: async (saved) => {
            const d = await big.url(saved), out = new Uint8Array(d.size);
            for (let o = 0; o < d.size; o += 1 << 20) out.set(await big.read(d.doc, o, Math.min(1 << 20, d.size - o), { size: d.size, mtime: d.mtime }), o);
            return out;
          },
        }, mic: () => big.mic(), micSettings: () => big.appSettings() }),
      } }),
      // Calls: the shell's ring and audio mode where there is one (the Android app); the microphone as voice asks it.
      // The ring answers { busy } (another app's call: the Line answers busy, a missed call); route: the audio output;
      // missed: a missed call's notification at once (not waiting for the page's poll).
      ...(platform.calls && { calls: {
        alert: (x) => platform.calls.ring(x).catch(() => ({ busy: false })), audio: (x) => platform.calls.audio(x), speaker: (on) => platform.calls.speaker(on),
        ...(platform.calls.route && { route: (to) => platform.calls.route(to) }),
        ...(platform.calls.missed && { missed: (x) => platform.calls.missed(x) }),
        ...(big?.mic && { mic: () => big.mic(), micSettings: () => big.appSettings() }),
      } }),
      meInfo: () => ({ identity_file: IDENTITY, recovery: headOf(identity()).recovery === null ? 'none' : 'set', key: 'browser',
        erase: 'On the machine holding the recovery key, with this identity\'s file: SIGELO_IDENTITY=<file> sigelo-agent erase-request --recovery-key <your recovery.key>',
        ...(seat?.restored() && { restored: seat.restored() }) }),
      // No agents' directory; this device itself (worker i of a restore or a create) is the one agent here.
      agents: () => { const h = seat?.here?.(); return h ? [{ name: h.name, did: h.did }] : []; },
      seat: () => seat?.info() ?? null,
      // Multi-device M3: this app takes the seat itself (a FULL spare restored from seed), else it cannot (SAFE).
      seatTake: () => (seat?.info()?.here === false ? 'here' : null),
      // A device of the operator's list (not the operator): the lists the seat pushes, kept.
      ...(mode.kind !== 'full' && { deviceRound: async () => { listRound(); return {}; } }),
      ...(mode.kind !== 'full' && !standby && { agentOnly: () => true }),
      defer: (f) => { setTimeout(f, 0); },
      // The keeper sealed in the app's storage. The list reads its roster, kept here without the root after the
      // first opening; K is opened only to enrol (on Android, within the screen lock's window); a change is resealed.
      ...(computer && { computer }),
      ...(keeper && { keeper: {
        read: async () => (roster ??= strip(await opened())),
        root: async () => { const k = await opened(); return { K: unhex(k.root_hex), recovery: k.recovery }; },
        update: async (fn) => {
          const k = await opened();
          fn(k);
          const out = utf8(JSON.stringify(k));
          try { await keeper.save(out); } finally { out.fill(0); }
          roster = strip(k);
        },
      } }),
    },
  });
  const { routes, serial } = page;
  // No agents' directory here: the list is empty, and naming one is naming none.
  routes['GET /api/agents'] = () => [];
  for (const r of ['POST /api/agents/enrol', 'POST /api/agents/pair']) routes[r] = (b) => refuse(404, 'agent', `no agent ${JSON.stringify(b['agent'])} in this app`);
  routes['GET /api/devices'] = () => ({ devices: [], list: null, adding: [], joining: null });
  for (const r of ['add', 'confirm', 'words', 'scan', 'revoke', 'sync']) routes[`POST /api/devices/${r}`] = () => serial(async () => refuse(409, 'not_here', DEVICES_HERE));

  // The seat on another device (a restore from seed as a standby): taken here only when the human says
  // that device is stopped or lost; then this page starts as the operator, every session afresh.
  const pageTake = routes['POST /api/seat/take'];
  routes['POST /api/seat/take'] = async (b) => {
    const st = seat?.info();
    if (!st) return pageTake(b);
    if (st.here) refuse(409, 'seat_here', 'this device holds the seat already');
    if (b['confirm'] !== true) refuse(400, 'body', 'confirm: true: the other device is stopped or lost (two devices logging in as you lose each other\'s messages)');
    if (page.live.taking) refuse(409, 'seat_taking', 'the seat is being taken here already');
    // Decision G: heard of in the last hour, a second confirm.
    const v = await routes['GET /api/seat']();
    if (v.recent && b['again'] !== true) refuse(409, 'seat_recent', `${v.holder ?? 'Your other device'} was seen ${Math.max(1, Math.round((Math.floor(Date.now() / 1000) - v.seen) / 60))} minutes ago. Take the seat only if it is stopped or lost: confirm again (again: true).`);
    if (owned === null) refuse(409, 'start', 'the app has not started');
    // The words password, when the words are kept (words.mjs): it guards the seat too.
    await words?.guard(b['password']);
    page.live.taking = true;
    try {
      const r = await seat.take(Math.floor(Date.now() / 1000));
      page.live.seatGone = null; mode.standby = false;
      await page.start();
      return { seat: 'here', holder: r.holder, epoch: r.seat.epoch };
    } finally { page.live.taking = false; }
  };
  // The lists the seat pushes to a device of it (multi-device M3): from an operator this identity's attestations name, under
  // its contact's current key, newer than the one kept; any other device message here goes.
  const readJ = (name) => { try { return JSON.parse(text(files.read(name)) ?? 'null'); } catch { return null; } };
  function listRound() {
    const ops = operatorsOf(identity());
    let took = false;
    for (const m of page.carrier.takeDevices() ?? []) {
      const x = m?.content;
      if (!['list', 'seat', 'wipe'].includes(x?.typ) || !ops.has(m.from)) continue;
      try {
        const key = readJ(paths.store)?.contacts?.[m.from]?.current_key;
        if (typeof key !== 'string') continue;
        const next = acceptList(readList(files), x.devices, { keys: [key] });
        if (next.operator !== m.from) continue;
        files.write(LIST, utf8(JSON.stringify(next)));
        took = true;
      } catch { /* stale, a replay, or not the operator's: the one kept stands */ }
    }
    if (took) { void platform.flush?.(); if (!standby && standbyOf(platform, identity)) onStandby?.(); }
  }

  let owned = null;
  return {
    platform, carrier: page.carrier, page,
    async start() {
      const st = seat?.info();
      // FULL with no signed device list naming the seat (an imported operator file): it would log in as
      // you beside the seat, and the two lose each other's messages. Refused until the app can be enrolled
      // with device add --full (not yet possible).
      if (mode.kind === 'full' && !st) refuse(409, 'full_import', FULL_IMPORT);
      owned = await platform.owner(me().original);
      // The first start after a restore from a backup file (backup.mjs): every session afresh, the pairing keys kept.
      try { await freshAfterRestore(platform, page.carrier); } catch (e) { owned.release(); owned = null; throw e; }
      // Standby: the owner lock held, nothing sent; reads answer, writes are refused seat_elsewhere.
      if (st && st.here === false) { page.live.seatGone = st.holder; return; }
      try { await page.start(); } catch (e) { owned.release(); owned = null; throw e; }
    },
    async stop() {
      await page.halt();
      try { await page.carrier.stop(); } finally { owned?.release(); owned = null; }
    },
    /** A call as ui.js makes it: → { status, body }, body the JSON value the HTTP backend would send. */
    async call(method, path, body) {
      let url;
      try { url = new URL(path, 'http://app'); } catch { return { status: 404, body: { error: { check: 'route', message: 'not a route' } } }; }
      if (url.origin !== 'http://app' || !url.pathname.startsWith('/api/')) return { status: 404, body: { error: { check: 'route', message: `no ${method} ${url.pathname}` } } };
      if (!routes[`${method} ${url.pathname}`]) return { status: 404, body: { error: { check: 'route', message: `no ${method} ${url.pathname}` } } };
      const b = body === undefined || body === null ? {} : body;
      if (method === 'POST' && (typeof b !== 'object' || Array.isArray(b))) return { status: 400, body: { error: { check: 'body', message: 'a JSON object' } } };
      const [status, value] = await page.dispatch(method, url, method === 'POST' ? JSON.parse(JSON.stringify(b)) : {});
      // As it would arrive over HTTP: JSON, nothing shared with the router's own objects.
      return { status, body: JSON.parse(JSON.stringify(value)) };
    },
    onChange: (f) => page.onChange(f),
    mode: () => ({ ...mode }),
  };
}

function concat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }
