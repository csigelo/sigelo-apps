// SPDX-License-Identifier: AGPL-3.0-only
// The self-contained app's start (app.mjs calls it with the page's globals; test-shell.mjs with fakes).
// Profiles first (profiles.mjs): the registry (migrated from a single-profile
// install at the first start), the dropped profiles erased, then the active one: at a start with more
// than one, the picker (welcome.mjs pickProfile) and the lock. Then that profile alone: its platform
// (platform-web.mjs, the Android app's platform-android.mjs), its identity (sealed in its storage), the
// router (router.mjs), or the remote form (shell.mjs) for a computer's page. No identity yet: its first
// run (welcome.mjs, the work in setup.mjs): create, restore from the 25 words, connect to an agent
// elsewhere; an import of a device file under Advanced. Then a reload.
//
//   const app = boot(env)   env: { shell (SigeloShell) | null, target? (where its port arrives), box (the first run's element), main (ui.js's),
//                           mqtt, indexedDB?, storage (localStorage), session (sessionStorage), reload(), seal?, download? (a tab's
//                           save of a file: (name, bytes) → name; by default an <a download>) }
//   app.local               what ui.js reads as globalThis.sigeloLocal: { call, onChange, mode, share, unlock, secure, profiles, computers, words,
//                           lock, notify, openSettings, onOpen, shared, reload, bars, powEngine }
//   app.ready               → the backend (rejects while there is none: the first run, the connect view; waits while the
//                           screen lock was not confirmed at the start: see local.retry)
//
// local.profiles (ui.js: the Profiles sheet, Settings → Profiles): list() → { active, limit, profiles }; use(id) the switch: the lock
// once (the shell's unlock), the active id kept, a reload; rename(id, name); add(path?) a new profile, its
// first run (the lock too: it leaves the profile open now), at path's step: create, join (an invite code first, kept for
// local.joinCode() once the identity is made), restore, computer; remove(id, { name, words }) a words profile
// needs words: true ("I have the 25 words") and its name typed, a remote one its name, one not set up
// yet nothing; then the lock, the drop, the wipe (the active one: after the reload). Refusals throw an
// Error with { check, status }. A words profile whose words are kept behind a password (words.mjs) needs
// that password too ({ password }). { name, forgot: true } (the lock screen's "Forgot the password? Start over"): the profile in use
// only, its name typed, no words tick and no words password (refused profile_forgot for another one); the screen lock still asked.
// local.words (ui.js Settings → Backup and recovery): words.mjs wordsApi over the active profile; local.secure(on): FLAG_SECURE.
// local.backup (ui.js Settings → Backup and recovery → Back up this profile; backup.mjs): status() → { kind, can, kept };
// make({ password, repeat }) the lock, then the words password (kept: through the page's gate; none kept: a new one for
// this file, given twice), the file written: the Android app into Downloads (the shell's big-write and big-land), a tab
// downloads it → { name, where, size }. A remote profile: nothing to back up (backup_remote); its computer holds it.
// The first run's "Restore from a backup" (setup.mjs restoreBackup) refuses an identity another profile here holds.
// local.computers (ui.js Me → Devices and computers, a remote profile in the Android app): list() → { active,
// limit, computers, profile }; use(id) the switch (the lock once, a reload), add() the pairing screens after a reload,
// forget(id) its control key gone here (the lock), → { revoke }: what to run on the computer, which keeps it until then.
// local.retry() (ui.js's card "The screen lock was not confirmed", Try again): a start that stopped at an unconfirmed screen lock
// (the identity's key, the shell's prompt cancelled or taken away) tries again → true once the identity opened, false when the
// lock was refused again; nothing to retry: false. Meanwhile every call answers check cancelled at once, never a dead page:
// the start waits, and tries again by itself when the activity is back in front after it left ({ev:"foreground"} false then true).
// local.unlock(opts): the shell's screen lock (none: at once); { force: true } asks it even within a minute of the last (a payment
// above the pay limit); { app: true } the app lock itself at the person's Unlock on the locked call screen (call-only ends once confirmed).
// local.lock (the Android app only; else undefined): { kind: 'screen', get() → { on, after (minutes), secure (the phone has a screen
// lock) }, set({ on?, after? }) → the same } (after 1, 5, 15 or 60, else refused check lock): the shell's lock at a start and at a
// return after `after` minutes away; off, the page's own asks (the 25 words, a switch, a payment above the limit) still ask.
// local.notify (the Android app only; else undefined): notify({ tag, title, text }) a system notification shown as given (the page
// gives a name and a generic line, never a message's text; tag chat:… | group:… | pay:…), notify({ tag, cancel: true }) removes it,
// notify({ ask: true }) → { granted, blocked } asks the permission (blocked: Android asks no more: openSettings() instead). local.onOpen(fn): fn(tag) when one of them is tapped (a start by the tap:
// once the bridge is connected); without the shell nothing. local.notifyKeep({ keep, before }) (the Android app only): the chat: and
// group: notifications not in keep, posted before `before`, removed; "New activity" too when keep is empty, unless another
// profile here registered push (its wake may be that one's). local.foreground() → true | false (the shell's {ev:"foreground"}:
// the activity resumed or not) | null (no shell, or not said yet); local.onForeground(fn): fn(on) at each change.
// local.callOnly() → true while only the call screen may show (the shell's {ev:"call-only"}: the app locked during our own ring or call (never another app's), the
// app over the lock screen for a ring), else false; local.onCallOnly(fn): fn(on) at each change (the Android app only).
// local.reload() (ui.js Settings → About, "Reload the app"): the shell loads the page again from its start; a tab, env.reload().
// local.stay (the Android app only; else undefined): Stay connected, the shell's switch for the phone (not per profile; no longer in Settings, Built in push keeps the process):
// get() → { on, exempt, asked, notify, notifyAsked, notifyBlocked, notifyQuiet, maker, makerOwn, makerDone }, set({ on }), battery(yes), notifications(yes),
// makerPage() (the maker's own page, else the app's info page), makerDone() (platform-android.mjs stay).
// The shell's nudge ({ev:"nudge"}: its alarm, the end of Doze, a new network) reaches the running carrier's wake({ probe }) (probe:
// the end of Doze, a new network: a session believed up is checked too); a push wake ({ev:"wake"}), the activity back in front
// ({ev:"foreground", on: true}) and the page's thaw (resume) its resume() (a session believed up pinged: no answer in 3 s, cut
// and dialled at once).
// local.push (the Android app only; else undefined): Settings → Notifications, the shell's push for the phone (not per profile; Built
// in or the push app): get() → { mode, on, state, reason, distributors, distributor, endpoint, p256dh, auth, relay } (relay: the
// carrier's pushStatus()), set({ mode, distributor }) the same; onChange(fn) at the push app's answers and Built in's changes. The endpoint and keys go to the active profile's
// carrier (setPush), which registers them at its relay (sigelo-push/0); a computer's page and a tab: none.
// local.shared (the Android app only; else undefined): share into sigelo (another app's ACTION_SEND, held by the shell): on(fn)
// fn({ text } | { name, type, size } | { error: { check, message } }) at each share (one at a start: once the bridge is connected; a
// second replaces the first); take() → { text } | { doc, name, size, mtime, url, type } for the profile in use (a doc POST
// /api/transfers/send takes), gone from the shell then; drop() Cancel.
// local.onNetwork(fn) (the Android app only): fn() at each change or loss of the default network (MainActivity; CallService while a
// call lasts): ui.js's network signal, with the browser's online, offline and connection change.
// local.onRoute(fn) (the Android app only): fn({ current, available, held }) at each change of a call's audio route or focus (CallService).
// local.bars (the Android app only; else undefined): bars("#rrggbb") the system bars in the page's background (no action bar).
// local.pip (the Android app only; else undefined): picture in picture for ui.js's player: set({ on, playing, w, h, enter }) → { supported },
// rect({ x, y, w, h }) where the picture sits, onEvent(fn) fn({ ev: 'pip', on } | { ev: 'pip-action', action: 'play' | 'pause' | 'close' }).
// local.media (the Android app only; else undefined): ui.js's music and voice messages to Android's media notification, session
// and focus (MediaPlayback): set({ state, kind, title, artist, duration, position }) at each change, set({ state: 'stopped' });
// onAction(fn) fn({ action, position? }) for the shell's {ev:"media-action"} (play | pause | previous | next | stop | seek).
// local.powEngine() (ui.js Settings → About): the proof of work's engine, 'wasm' | 'js' (both in a Worker) | null (none here).
// local.saveFile(name, bytes) (ui.js: a received file's "Save to Downloads"): as the backup's file, the Android app's Downloads
// (MediaStore, no storage permission from Android 10), a tab's download → { name, where: 'Downloads' | 'download' }; local.saves: which.
// local.saveGallery(name, bytes) (the Android app only; else undefined): a photo or a video into the gallery (MediaStore Pictures
// or Movies, big-land gallery) → { name, where: 'gallery' }; the operator's tap only, nothing else puts a file there.
// local.openFile(name, bytes) (the Android app only; else undefined): a received file in the system's viewer (big-keep, big-open).
// local.copy(text) (the Android app only; else undefined): a message's text on the system clipboard (ui.js Copy, where the
// WebView refuses navigator.clipboard), plain (copy).
// local.shareOut({ text } | { name, bytes }) (the Android app only; else undefined): a message out of the app (ui.js Share…), the
// system's share sheet: a text as it is, a file kept beside the photos as openFile keeps one, then shared (share-out).
// The receiver (the Android app; design/push.md §8, receiver.mjs, Receiver.java): while the activity is away, a second page the
// push service holds takes the session. {ev:"handoff", to:"receiver"}: this page logs out (router.stop), commits everything,
// closes its storage and hands over (op receiver {start, profile, identity}), unless a call is live (receiver {start: false});
// from then every local.call waits. {ev:"handoff", to:"main"}: the receiver is gone; this profile's storage is read again (what
// the receiver's carrier kept), a new router logs in, the calls waiting go to it, ui.js's change listeners with them. Before
// its first login this page asks the receiver to go (receiver {stop}); once logged in, it names its profile (receiver {allow}).
// local.receiver (the Android app only): get() → the state (receiverState), test() the next receiver's login shows a notification.
import { did as didOf, parseBytes } from 'sigelo';
import { loadIdentity, memoryFiles, openDb, webPlatform } from './platform-web.mjs';
import { MEDIA_ACTIONS, RELAY_BASE, TAG, androidPlatform, bigFiles, connectBridge, keystoreSealer, profileBridge, pushState, routeState, watchBack } from './platform-android.mjs';
import { makeRouter, standbyOf } from './router.mjs';
import { addComputerView, remoteBackend, wipeIfAsked } from './shell.mjs';
import { LIMIT as COMPUTERS_MAX, REVOKE, openComputers } from './computers.mjs';
import { keeperOf, seatOf } from './seed.mjs';
import { firstRun, pickProfile } from './welcome.mjs';
import { setupApi } from './setup.mjs';
import { LIMIT, dbName, deleteDb, openRegistry, prefixed, runWipes } from './profiles.mjs';
import { guard, kept, openKept, wordsApi } from './words.mjs';
import { makeBackup } from './backup.mjs';
import { checkPassword } from './vendor/contact/words-lock.mjs';

const SETTINGS = 'app/settings.json', PUSHED = 'push-registered', PICKED = 'sigelo-picked', FROM = 'sigelo-from', ADD = 'sigelo-add', JOIN = 'sigelo-join';
const PATHS = new Set(['create', 'join', 'restore', 'computer', 'backup']);
const refuse = (status, check, message) => { throw Object.assign(new Error(message), { status, check }); };

export function boot({ shell = null, target, box = null, main = null, mqtt, indexedDB = globalThis.indexedDB, storage = globalThis.localStorage, session = null, reload, seal = './vendor/icon.svg', pow, locks, download = pageDownload, doc = globalThis.document } = {}) {
  let router = null, raw = null, bridge = null, prof = null, own = null, ownDid = null, regOk, regNo, profOk;
  // The receiver's handoff: away while it holds the session ({ p: resolved once this page logged in again }); the identity's bytes
  // this page opened (handed to it: a FULL key opens only within the screen lock's window); the router of a self profile made
  // again from storage (routerOf); ui.js's change listeners, given to each router.
  let away = null, idBytes = null, routerOf = null, declined = false, started = false;   // started: the router logged in (not starting)
  const changes = new Set();   // own: the active profile's platform, once it holds an identity
  const profP = new Promise((y) => { profOk = y; });
  const regP = new Promise((y, n) => { regOk = y; regNo = n; });
  regP.catch(() => {});
  const sess = { get: (k) => { try { return session?.getItem(k) ?? null; } catch { return null; } }, set: (k, v) => { try { session?.setItem(k, v); } catch {} } };
  const extra = { ...(indexedDB && { indexedDB }), ...(pow && { pow }), ...(locks && { locks }) };
  // The shell's bridge, connected once (lock, notify and onOpen wait for it); none without the shell.
  const rawP = shell ? connectBridge({ shell, ...(target && { target }) }) : Promise.resolve(null);
  rawP.catch(() => {});
  const shellOf = async () => raw ?? (await rawP);
  // Predictive Back: the shell told, at each change of the page, whether Back would leave the app (platform-android.mjs watchBack).
  rawP.then((r) => { if (r) watchBack(r); }, () => {});
  // The keyboard's learning: off while a password or words field has the focus (a password field, or one marked data-secret: a
  // revealed password, the 25 words), on again after (the shell's keyboard-private: IME_FLAG_NO_PERSONALIZED_LEARNING).
  if (shell && typeof doc?.addEventListener === 'function') {
    let kp = false;
    const secretField = (e) => !!e && ((e.tagName === 'INPUT' && e.type === 'password') || (typeof e.hasAttribute === 'function' && e.hasAttribute('data-secret')));
    const look = () => {
      const on = secretField(doc.activeElement);
      if (on === kp) return;
      kp = on;
      rawP.then((r) => r?.keyboardPrivate?.(on)).catch(() => {});
    };
    doc.addEventListener('focusin', look, true);
    doc.addEventListener('focusout', () => setTimeout(look, 0), true);
  }
  // Stay connected's nudge: the running carrier dials at once (past a backoff's wait) each relay that is down; probe (the end
  // of Doze, a new default network): a session it believes up is checked too, its socket may have died without a word.
  rawP.then((r) => r?.onEvent((m) => { try { router?.carrier?.wake?.({ now: true, ...(m?.probe === true && { probe: true }) }); } catch {} }, 'nudge'), () => {});
  // The carrier back in front (carrier.mjs resume): a session believed up pinged, cut and dialled at once with no answer in 3 s.
  const resumeCarrier = () => { try { const c = router?.carrier; if (typeof c?.resume === 'function') c.resume(); else c?.wake?.({ now: true, probe: true }); } catch {} };
  // The activity in front or not ({ev:"foreground", on}, MainActivity onResume/onPause): what ui.js takes as "seen".
  let front = null;
  const fronts = new Set();
  // Back in front: the session checked at once (resumeCarrier), before the page's read marks go out on a socket that may be dead.
  // A start held by an unconfirmed lock (stuckOn): tried again at a return to the front after the app left with it (armed), never
  // at the return the prompt itself caused (its answer comes before it).
  // Only the call screen ({ev:"call-only", on}, MainActivity callOnlySync): ui.js refuses every other screen meanwhile.
  let callOnly = false;
  const callOnlys = new Set();
  rawP.then((r) => r?.onEvent((m) => {
    callOnly = m.on === true;
    for (const f of callOnlys) { try { f(callOnly); } catch {} }
  }, 'call-only'), () => {});
  rawP.then((r) => r?.onEvent((m) => {
    front = m.on === true;
    if (!front && startErr) armed = true;
    if (front && armed && startErr) { armed = false; void retry(); }
    if (front) resumeCarrier();
    for (const f of fronts) { try { f(front); } catch {} }
  }, 'foreground'), () => {});
  // A push wake (UnifiedPush): mail waits at the relay; the carrier logs in at once, past any backoff. The wake does not say
  // whose: when another profile here registered push too, or none runs here (a computer's, the picker), it may be one that
  // runs only when active, so the shell's one "New activity" as well (a wake per profile: ROADMAP).
  let regNow = null;
  regP.then((r) => { regNow = r; }, () => {});
  const wakeElsewhere = () => typeof router?.carrier?.wake !== 'function'
    || Boolean(regNow?.list().some((p) => p.id !== prof?.id && prefixed(storage, p.id)?.getItem(PUSHED) === '1'));
  // The relay woke the phone because it saw no session for it (or one that took no delivery): one the carrier believes up is
  // checked first (probe), the reconnect is at once; the message's own notification follows its arrival.
  // Taken: said to the shell first (op page {woke}), else it shows its own "New activity" after SigeloBridge.WAKE_ACK_MS.
  rawP.then((r) => r?.onEvent(() => {
    if (away) return;   // the receiver holds the session (its page answers); this one would take a wake it cannot fetch for
    try { void r.page({ woke: true }).catch(() => {}); } catch {}
    resumeCarrier();
    try { if (wakeElsewhere()) void r.notify({ wake: true }).catch(() => {}); } catch {}
  }, 'wake'), () => {});
  // Chromium freezes a hidden page that plays nothing about a minute after it was hidden (timers, storage, the port's messages
  // wait until it shows again; design/push.md 2026-12-13): the shell told at the document's freeze and resume, so a push wake
  // that comes meanwhile shows the shell's own "New activity" at once instead of waiting for a page that cannot run.
  rawP.then((r) => {
    const d = globalThis.document;
    if (!r || typeof d?.addEventListener !== 'function') return;
    d.addEventListener('freeze', () => { try { void r.page({ frozen: true }).catch(() => {}); } catch {} });
    // Back from a freeze: the shell told, and a session the carrier believes up checked at once (frozen for minutes, its socket
    // may be gone: the relay stopped hearing its pings).
    d.addEventListener('resume', () => { try { void r.page({ frozen: false }).catch(() => {}); } catch {} resumeCarrier(); });
  }, () => {});
  // Push (Built in or UnifiedPush): the shell's endpoint and keys to this profile's carrier, which registers them at its
  // relay at every login (carrier.mjs setPush, sigelo-push/0); removed there (null) once push is off or the endpoint is gone,
  // if this profile registered one (PUSHED in its storage). A computer's page (a remote profile) has no carrier here: nothing.
  let pushStore = null;
  const applyPush = (st) => {
    const c = router?.carrier;
    if (typeof c?.setPush !== 'function' || !pushStore) return;
    try {
      // wake: the relay's kinds and the shell's answer (this shell reads both); the shell told where to answer.
      if (st.on && st.state === 'ok' && st.endpoint && st.p256dh && st.auth) {
        c.setPush({ endpoint: st.endpoint, p256dh: st.p256dh, auth: st.auth, wake: true }); pushStore.setItem(PUSHED, '1');
        const relays = (c.pushRelays?.() ?? []).filter((u) => RELAY_BASE.test(u)).slice(0, 8);
        void raw?.page({ relays }).catch(() => {});
      }
      else if (pushStore.getItem(PUSHED) === '1' && st.state !== 'registering' && st.state !== 'unavailable') { c.setPush(null); pushStore.removeItem(PUSHED); }
    } catch {}
  };
  rawP.then((r) => r?.onEvent((m) => applyPush(pushState(m)), 'push'), () => {});
  // A call's notification's Hang up (CallService): the live call ends as the page's Hang up would.
  rawP.then((r) => r?.onEvent(() => { try { void router?.page?.line?.hangup?.()?.catch(() => {}); } catch {} }, 'hangup'), () => {});
  // The receiver's handoff (design/push.md §8): to it after the activity was away a while, back once it is gone.
  // Each handoff to the receiver carries its generation (Receiver.java gen): the start or decline that answers it names it, and
  // the shell takes only the one that answers the handoff it still waits for (one the activity's return ended meanwhile: refused).
  let handGen;
  rawP.then((r) => r?.onEvent((m) => {
    if (m.to === 'receiver' && Number.isSafeInteger(m.gen)) handGen = m.gen;
    void (m.to === 'receiver' ? giveAway() : m.to === 'main' ? comeBack() : null);
  }, 'handoff'), () => {});
  /** Whether this page may hand over now: a self profile logged in, no call live or ringing here, not a standby the seat keeps out. */
  const giveable = () => Boolean(started && router && routerOf && own && !router.page?.live?.seatGone && !router.page?.line?.current?.());
  const genOf = () => (handGen === undefined ? {} : { gen: handGen });
  /** The start for the handoff now (its generation), only while this page is still away for it (no return begun meanwhile). */
  const handOver = async (a) => {
    await a.giving;
    if (away !== a || a.coming || (a.sent && a.sentGen === handGen)) return;
    a.sent = true; a.sentGen = handGen;
    try { await raw.receiver({ start: true, profile: prof.id, ...genOf(), ...(idBytes && { identity: idBytes }) }); } catch {}
  };
  async function giveAway() {
    // A return still logging in (comeBack): this handoff once it is done, over the router it made.
    while (away?.coming) await away.p;
    if (!raw) return;
    // Away already, its start sent for an older handoff (a stale generation the shell refused): the start again, for this one.
    if (away) { await handOver(away); return; }
    if (!giveable()) { declined = Boolean(routerOf); void raw.receiver({ start: false, ...genOf() }).catch(() => {}); return; }
    declined = false;
    let done;
    const a = { p: new Promise((y) => { done = y; }) };
    a.done = done;
    away = a;
    const was = router, store = own;
    router = null; started = false;
    // Everything this page wrote committed, then its database closed: a write still in flight after this fails instead of landing
    // over the receiver's (platform-web.mjs memoryFiles: a failed commit rejects its flush, nothing is written). A return
    // meanwhile (comeBack) waits for this before it reads the storage anew.
    a.giving = (async () => {
      try { await was.stop(); } catch {}
      try { await store.flush(); } catch {}
      try { store.db?.close?.(); } catch {}
    })();
    await handOver(a);
  }
  /** The receiver gone (or never started): this profile's storage read again, a new router logged in, the calls that waited answered. */
  async function comeBack() {
    const a = away;
    if (!a || a.coming) return;
    a.coming = true;
    try {
      // The handoff it ends may still be logging out and committing: storage read anew only after that (else a lost update).
      await a.giving;
      try { await raw.receiver({ stop: true }); } catch {}
      const p = await androidPlatform({ bridge, mqtt, name: dbName(prof.id), ...extra });
      own = p;
      const rt = routerOf(p);
      for (const f of changes) rt.onChange(f);
      router = rt;
      try { await rt.start(); started = true; } catch (e) { a.error = e; }
      if (pushStore) void raw.push().then(applyPush, () => {});
    } catch (e) { a.error = e; } finally {
      away = null;
      a.done();
      for (const f of changes) { try { f(); } catch {} }
    }
  }

  /** p1 before profiles: an identity sealed in `sigelo` → words; the shell's form remote → remote; else nothing yet. */
  async function migrate() {
    if (raw?.info.mode === 'remote') return { kind: 'remote' };
    const db = await openDb(indexedDB, dbName('p1')), f = (await memoryFiles(db)).files;
    const has = ['identity.keystore', 'identity.sealed'].some((n) => f.read(n) !== null);
    try { db.close?.(); } catch {}
    return { kind: has ? 'words' : null };
  }
  const stopNow = async () => { try { await router?.stop?.(); } catch {} };
  /** What this profile's page says of itself (GET /api/me): its original DID and four words, kept in the list. */
  const learn = (kind) => {
    void Promise.resolve(router.call('GET', '/api/me')).then(async (r) => {
      if (r?.status === 200) await (await regP).set(prof.id, { kind, did: r.body.original ?? r.body.did, words: r.body.words ?? null });
    }).catch(() => {});
  };
  const hideMain = (on) => { if (main) main.hidden = on; };
  // The start held at the identity's key because the screen lock was not confirmed (the shell's check cancelled): startErr while
  // it waits; again() lets it try once more; stuck settles at each refusal (calls during a try answer then, not at the next success).
  const STUCK = Symbol('stuck');
  let startErr = null, again = null, armed = false, stuckNow, stuck = null, tried = null;
  const newStuck = () => { stuck = new Promise((y) => { stuckNow = y; }); };
  newStuck();
  const stuckOn = (e) => { startErr = e; armed = false; const y = stuckNow; newStuck(); y(STUCK); tried?.(false); tried = null; };
  async function retry() {
    if (!startErr || !again) return false;
    const go = again;
    again = null; startErr = null;
    const done = new Promise((y) => { tried = y; });
    go();
    return done;
  }
  /** The identity opened, with the screen lock where its key needs it; not confirmed: the start waits (stuckOn) for a retry. */
  async function openIdentity(platform) {
    for (;;) {
      try { const id = await loadIdentity(platform); tried?.(true); tried = null; return id; } catch (e) {
        if (!shell || e?.check !== 'cancelled') throw e;
        stuckOn(e);
        await new Promise((y) => { again = y; });
      }
    }
  }

  const ready = (async () => {
    if (shell) { raw = await rawP; await wipeIfAsked(raw, { indexedDB, storage }); }
    let reg;
    try { reg = await openRegistry({ indexedDB, migrate }); } catch (e) { regNo(e); throw e; }
    regOk(reg);
    await runWipes(reg, { indexedDB, storage, bridge: raw });
    if (!reg.active()) await reg.add();
    // More than one: the picker, then the lock (at a start the shell's own lock was just confirmed: not asked twice).
    if (reg.list().length > 1 && sess.get(PICKED) !== reg.active().id) {
      hideMain(true);
      for (;;) {
        const id = await pickProfile(box, { profiles: reg.list(), active: reg.active().id, seal });
        try { await raw?.unlock(); await reg.use(id); break; } catch {}
      }
      if (box) box.hidden = true;
      hideMain(false);
    }
    prof = reg.active();
    profOk(prof);
    sess.set(PICKED, prof.id);
    bridge = raw && profileBridge(raw, prof.id);
    const store = prefixed(storage, prof.id), name = dbName(prof.id);
    if (bridge && prof.kind === 'remote') {
      // Its computer in use (computers.mjs); none yet, one being added, or one that does not open: the pairing screens.
      const o = { storage: store, mqtt, name, expect: prof.did, ...extra };
      try { router = await remoteBackend(bridge, o); } catch (e) {
        if (e.check === 'connect') { hideMain(true); addComputerView(box, bridge, { ...o, reload, seal, broken: e.broken ? e : null }); }
        throw e;
      }
      learn('remote');
      void raw.receiver({ allow: null }).catch(() => {});
      return router;
    }
    const platform = bridge ? await androidPlatform({ bridge, mqtt, name, ...extra }) : await webPlatform({ mqtt, name, ...extra });
    const id = await openIdentity(platform);
    if (id === null) {
      setup(platform, store, name, reg);
      refuse(403, 'identity', 'This app holds no identity yet.');
    }
    const identity = parseBytes(id);
    idBytes = bridge ? id : null;
    own = platform;
    try { ownDid = didOf(identity.genesis); } catch {}
    // The name told to a new contact once paired (carrier.mjs "Names"): this profile's, unless it is still the default "Profile N".
    const selfName = () => { const n = reg.list().find((x) => x.id === prof.id)?.name ?? null; return n && !/^Profile \d+$/.test(n) ? n : null; };
    // This profile's router over a platform (at the start; again after the receiver's handoff, over its storage read anew).
    routerOf = (p) => {
      const s = p.files.read(SETTINGS), settings = s === null ? {} : JSON.parse(new TextDecoder().decode(s));
      // A device of the operator's list (multi-device M3): a standby reading through the seat; when the first list naming it
      // comes, the app starts again as one.
      const standby = standbyOf(p, () => identity);
      return makeRouter({ platform: p, identity: () => identity, mode: settings.mode ?? { kind: 'safe' }, seat: seatOf(p, () => identity), keeper: keeperOf(p), options: { selfName },
        words: { guard: (password) => guard(p, password) }, ...(standby && { standby }), onStandby: () => { void stopNow().finally(() => reload()); } });
    };
    router = routerOf(platform);
    // The receiver (design/push.md §8) gone before this page logs in: one login per device at a time.
    if (raw) { try { await raw.receiver({ stop: true }); } catch {} }
    await router.start();
    started = true;
    // This profile is the one a receiver may run for (not a standby: the seat keeps it out).
    if (raw) void raw.receiver({ allow: router.page?.live?.seatGone ? null : prof.id }).catch(() => {});
    globalThis.addEventListener?.('pagehide', () => { void router?.stop(); });
    // A handoff declined for a call: offered again once the call ended while the activity is still away.
    const offerAgain = () => { if (declined && front === false && !away && giveable()) void giveAway(); };
    changes.add(offerAgain);
    router.onChange(offerAgain);
    if (bridge) { pushStore = store; void raw.push().then(applyPush, () => {}); }
    learn('words');
    return router;
  })();
  ready.catch(() => {});

  // ---- no identity yet: the first run, alone on the screen (ui.js's page hidden until there is one)
  function setup(platform, store, name, reg) {
    if (!box) return;
    hideMain(true);
    const more = reg.list().some((p) => p.id !== prof.id);
    const leave = more ? { label: 'Back to my profiles', run: () => profiles.remove(prof.id, {}).catch(() => {}) } : undefined;
    // Added by one of the Add sheet's ways: its first run opens at that step; Join keeps the code for the page (joinCode).
    const path = sess.get(ADD);
    sess.set(ADD, '');
    const others = () => reg.list().filter((p) => p.id !== prof.id).map((p) => p.did).filter(Boolean);
    const rename = async (n) => { try { await reg.rename(prof.id, n); } catch {} };
    const api = { ...setupApi(platform, { bridge, mqtt, storage: store, reload, profile: { name, kind: (k) => reg.set(prof.id, { kind: k }), leave, others, rename } }), join: (code) => sess.set(JOIN, code) };
    const fr = firstRun(box, api);
    if (PATHS.has(path)) fr.start(path);
  }

  /** fn(profile id's store of kept words): the active one's platform, else its database opened (its keystore aliases) and closed again. */
  async function withProfile(id, fn) {
    if (id === prof?.id && own) return fn(own);
    const db = await openDb(indexedDB, dbName(id)), f = await memoryFiles(db);
    try { return await fn({ files: f.files, flush: f.flush, db, ...(raw && { sealer: keystoreSealer(profileBridge(raw, id)) }) }); } finally { try { db.close?.(); } catch {} }
  }

  const profiles = Object.freeze({
    list: async () => (await regP).full(),
    /** The switch: the lock once, the active id kept, a reload (the new profile starts; its keys within the lock's window). */
    async use(id) {
      const reg = await regP;
      if (!reg.byId(id)) refuse(404, 'profile', `no profile ${JSON.stringify(id)}`);
      if (id === reg.active()?.id) return { active: id };
      await raw?.unlock();
      await reg.use(id);
      sess.set(PICKED, id);
      await stopNow();
      reload();
      return { active: id, reload: true };
    },
    async rename(id, name) { const reg = await regP; await reg.rename(id, name); return reg.full(); },
    /** A new profile and its first run, at path's step when given (create, join, restore, computer: the Add sheet); at the limit, refused profile_limit. */
    async add(path) {
      const reg = await regP, from = reg.active()?.id ?? null;
      if (reg.list().length >= LIMIT) refuse(400, 'profile_limit', `At most ${LIMIT} profiles on this phone: remove one first.`);
      if (path !== undefined && !PATHS.has(path)) refuse(400, 'profile_path', 'path: create, join, restore or computer');
      await raw?.unlock();
      const p = await reg.add();
      sess.set(PICKED, p.id);
      sess.set(ADD, path ?? '');
      if (from) sess.set(FROM, from);
      await stopNow();
      reload();
      return { active: p.id, reload: true };
    },
    async remove(id, { name, words, password, forgot = false } = {}) {
      const reg = await regP, p = reg.byId(id) ?? refuse(404, 'profile', `no profile ${JSON.stringify(id)}`);
      const active = reg.active()?.id === id;
      // Forgot the words password (ui.js's lock screen, "Start over"): the profile in use only, "I have the 25 words" ticked, its
      // name typed and the screen lock (the Android app); only the password is not asked (it is the one forgotten).
      if (forgot === true && !active) refuse(400, 'profile_forgot', 'Only the profile in use starts over from its lock screen.');
      if (p.kind === 'words' && words !== true) refuse(400, 'profile_words', 'Tick "I have the 25 words": only they bring this identity back.');
      if (p.kind !== null && String(name ?? '').trim() !== p.name) refuse(400, 'profile_name', `Type the profile's name, ${p.name}, to remove it.`);
      if (p.kind !== null) await raw?.unlock();
      // Its words kept behind a password (words.mjs): that password too, unless it is the password that was forgotten.
      if (p.kind === 'words' && forgot !== true) await withProfile(id, (q) => guard(q, password));
      await reg.drop(id);
      // An added profile left before its first run: back to the one it was added from (the lock was asked at add).
      const from = sess.get(FROM);
      if (active && p.kind === null && from && reg.byId(from)) await reg.use(from);
      if (!active) { await runWipes(reg, { indexedDB, storage, bridge: raw }); return reg.full(); }
      if (reg.active()) sess.set(PICKED, reg.active().id);
      await stopNow();
      reload();
      return { reload: true };
    },
  });

  // ---- Me → Computers: a remote profile's computers, the one in use marked
  const computersOf = async () => {
    const p = await profP;
    if (p.kind !== 'remote' || !raw) refuse(409, 'not_remote', 'This profile holds an identity here, not computers.');
    return openComputers(prefixed(storage, p.id));
  };
  const computers = Object.freeze({
    async list() { const c = await computersOf(), p = (await regP).byId(prof.id) ?? prof; return { ...c.full(), profile: { id: p.id, name: p.name, did: p.did, words: p.words } }; },
    /** The switch: the lock once, that computer in use, a reload (its page). */
    async use(id) {
      const c = await computersOf();
      if (!c.byId(id)) refuse(404, 'computer', `no computer ${JSON.stringify(id)}`);
      if (id === c.active()?.id && !c.adding) return { active: id };
      await raw.unlock();
      c.use(id);
      await stopNow();
      reload();
      return { active: id, reload: true };
    },
    /** The pairing screens (code or scan) after a reload; Cancel there returns to the one in use. */
    async add() {
      const c = await computersOf();
      if (c.list().length >= COMPUTERS_MAX) refuse(400, 'computer_limit', `At most ${COMPUTERS_MAX} computers in a profile: forget one first.`);
      await raw.unlock();
      c.setAdding(true);
      await stopNow();
      reload();
      return { reload: true };
    },
    /** Its control key gone from this phone (the lock first); the computer keeps the control until revoked there (revoke). */
    async forget(id) {
      const c = await computersOf();
      if (!c.byId(id)) refuse(404, 'computer', `no computer ${JSON.stringify(id)}`);
      await raw.unlock();
      const r = c.forget(id, dbName(prof.id));
      // One shape on both paths: the list as it is now, the reminder, whether the page reloads.
      if (r.active) { await stopNow(); reload(); return { ...c.full(), revoke: REVOKE, reload: true }; }
      for (const db of c.wipes()) if (await deleteDb(indexedDB, db)) c.wiped(db);
      return { ...c.full(), revoke: REVOKE, reload: false };
    },
  });

  // ---- Settings → Backup and recovery → Back up this profile (backup.mjs): the file, written where the owner takes it from
  /** The file out of the app: the Android app's Downloads (written in parts by the shell, then moved there), a tab's download. */
  async function saveFile(name, bytes, { gallery = false } = {}) {
    if (!raw) return { name: (await download(name, bytes)) ?? name, where: 'download' };
    const big = bigFiles(raw, { profile: prof.id }), part = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
    try {
      for (let at = 0; at < bytes.length; at += 512 * 1024) await big.write(part, at, bytes.subarray(at, at + 512 * 1024));
      await big.flush(part);
      return { name: (await big.land(part, name, { gallery })).name, where: gallery ? 'gallery' : 'Downloads' };
    } catch (e) { try { await big.drop(part); } catch {} throw e; }
  }
  /** A received file in the system's viewer (the bubble's Open): kept beside the photos as a voice message is (big-keep, temp:
   *  deleted at a start a day later), then big-open with a read grant. The cache file takes the name's extension (its MIME
   *  type), "file" when it has none we serve. */
  async function openFile(name, bytes) {
    if (!bytes.length) throw Object.assign(new Error(`${name} is empty: nothing to open`), { check: 'file' });
    const big = bigFiles(await shellOf(), { profile: prof.id }), part = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
    try {
      for (let at = 0; at < bytes.length; at += 512 * 1024) await big.write(part, at, bytes.subarray(at, at + 512 * 1024));
      await big.flush(part);
      const d = await big.keep(part, /\.[a-z0-9]{1,10}$/i.test(name) ? name : 'file', { temp: true });
      await big.open(d.doc, name);
      return { opened: name };
    } catch (e) { try { await big.drop(part); } catch {} throw e; }
  }
  /** A message out of the app (ui.js Share…): a text, or a file's bytes kept as openFile keeps them, then the share sheet. */
  async function shareOut(x) {
    const sh = await shellOf();
    if (typeof x?.text === 'string') return sh.shareOut(x.text);
    const name = String(x?.name ?? ''), bytes = x?.bytes;
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw Object.assign(new Error(`${name} is empty: nothing to share`), { check: 'file' });
    const big = bigFiles(sh, { profile: prof.id }), part = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      for (let at = 0; at < bytes.length; at += 512 * 1024) await big.write(part, at, bytes.subarray(at, at + 512 * 1024));
      await big.flush(part);
      const d = await big.keep(part, /\.[a-z0-9]{1,10}$/i.test(name) ? name : 'file', { temp: true });
      await big.share(d.doc, name);
    } catch (e) { try { await big.drop(part); } catch {} throw e; }
  }
  const backup = Object.freeze({
    async status() { const p = await profP; return { kind: p.kind, can: own !== null, kept: own !== null && kept(own) }; },
    async make({ password, repeat } = {}) {
      const p = await profP;
      if (p.kind === 'remote') refuse(409, 'backup_remote', 'Nothing to back up here: your computer holds this profile.');
      if (!own) refuse(409, 'backup_none', 'Nothing to back up: this profile holds no identity yet.');
      await raw?.unlock();
      // Its words kept: their password, through the page's gate (a wrong one waits); none kept: a password for this file.
      if (kept(own)) await openKept(own, password); else checkPassword(password, repeat);
      const r = await makeBackup(own, password, { profile: (await regP).byId(p.id) ?? p });
      try { const s = await saveFile(r.name, r.bytes); return { ...s, size: r.bytes.length }; } finally { r.bytes.fill(0); }
    },
  });

  const local = Object.freeze({
    // tm: the performance trace's { wait, run, net } (router.mjs call), filled by the page.
    async call(method, path, body, tm) {
      let r;
      const said = (e) => ({ status: e.status ?? 503, body: { error: { check: e.check ?? 'start', message: e.message } } });
      if (startErr) return said(startErr);
      try { r = await Promise.race([ready, stuck]); } catch (e) { return said(e); }
      if (r === STUCK) return said(startErr ?? { check: 'cancelled', message: 'the screen lock was not confirmed' });
      // The receiver holds the session: answered once this page logged in again (nothing read from, or written to, storage meanwhile).
      while (away) await away.p;
      return (router ?? r).call(method, path, body, tm);
    },
    // The router now (a new one after the receiver's handoff takes every listener given so far: comeBack).
    onChange(fn) { if (typeof fn !== 'function') return; changes.add(fn); ready.then((r) => { if (!away) (router ?? r).onChange(fn); }, () => {}); },
    mode: () => router?.mode() ?? null,
    // A ready-to-send message through the Android share sheet; without the shell, ui.js copies it.
    async share(text) { if (!raw) throw new Error('no share sheet'); await raw.share(text); },
    // The screen lock before a screen that shows or spends the identity (ui.js: a screen declared guard); a page has none.
    // force: asked even within a minute of the last confirmation (a payment above the pay limit).
    // app: the app lock itself, now (ui.js's locked call screen, the person's Unlock): during our call too (MainActivity.unlockApp).
    async unlock({ force = false, app = false } = {}) { if (shell) await (await shellOf()).unlock(app === true ? { app: true } : { force: force === true }); },
    // The start again after "The screen lock was not confirmed" (its card's Try again): true once the identity opened.
    retry: shell ? () => retry() : undefined,
    // The app lock's settings (Settings → Lock), the shell's; a page has none.
    lock: shell ? Object.freeze({ kind: 'screen', get: async () => (await shellOf()).lockGet(), set: async (o) => (await shellOf()).lockSet(o ?? {}) }) : undefined,
    // System notifications (the sender's or group's name only); a page has none.
    notify: shell ? async (o) => (await shellOf()).notify(o ?? {}) : undefined,
    // The read ones removed: every message notification not in keep (posted before `before`); "New activity" too when nothing
    // is unread, unless another profile here registered push (the wake may be that one's).
    notifyKeep: shell ? async ({ keep, before } = {}) => (await shellOf()).notify({ keep, before, activity: !(regNow?.list().some((p) => p.id !== prof?.id && prefixed(storage, p.id)?.getItem(PUSHED) === '1')) }) : undefined,
    // The activity in front (true), not (false), or not said (null: no shell, or before its first word); fn(on) at each change.
    foreground: () => front,
    onForeground(fn) { if (shell && typeof fn === 'function') fronts.add(fn); },
    callOnly: () => callOnly,
    onCallOnly(fn) { if (shell && typeof fn === 'function') callOnlys.add(fn); },
    // This app's page in the system settings: a permission Android no longer asks for (the Android app only).
    openSettings: shell ? async () => (await shellOf()).openSettings() : undefined,
    // fn(tag) when one of our notifications is tapped.
    onOpen(fn) {
      if (!shell || typeof fn !== 'function') return;
      rawP.then((r) => r.onEvent((m) => { if (m.ev === 'open' && typeof m.tag === 'string' && TAG.test(m.tag)) fn(m.tag); }), () => {});
    },
    // Share into sigelo (ui.js "share-to"): what another app shared, told once the bridge is up; taken for the profile in use.
    shared: shell ? Object.freeze({
      on(fn) {
        if (typeof fn !== 'function') return;
        rawP.then((r) => r.onEvent((m) => {
          if (m.error && typeof m.error === 'object') fn({ error: { check: String(m.error.check ?? 'share'), message: String(m.error.message ?? 'not shared') } });
          else if (typeof m.text === 'string') fn({ text: m.text });
          else if (typeof m.name === 'string') fn({ name: m.name, type: String(m.type ?? ''), size: Number(m.size) });
        }, 'share'), () => {});
      },
      take: async () => (await shellOf()).shareTake((await profP).id),
      drop: async () => (await shellOf()).shareDrop(),
    }) : undefined,
    // A ring's Answer or Decline in its notification (the shell's {ev:"call-action"}): fn({ action: 'answer' | 'decline', id }).
    onCallAction(fn) {
      if (!shell || typeof fn !== 'function') return;
      rawP.then((r) => r.onEvent((m) => { if ((m.action === 'answer' || m.action === 'decline') && typeof m.id === 'string' && /^[0-9a-f]{32}$/.test(m.id)) { try { fn({ action: m.action, id: m.id }); } catch {} } }, 'call-action'), () => {});
    },
    // The shell saw the default network change or go ({ev:"network"}: Wi-Fi to mobile data, lost and back): ui.js's network signal.
    onNetwork(fn) { if (!shell || typeof fn !== 'function') return; rawP.then((r) => r.onEvent(() => { try { fn(); } catch {} }, 'network'), () => {}); },
    // A call: fn({ current, available, held }) when its audio route changes ({ev:"route"}: a headset connected or gone, the
    // voice focus lost to another call or back).
    onRoute(fn) { if (!shell || typeof fn !== 'function') return; rawP.then((r) => r.onEvent((m) => { try { fn(routeState(m)); } catch {} }, 'route'), () => {}); },
    // Settings → About's "Reload the app": the shell loads the page again from its start; a tab reloads itself.
    async reload() { if (shell) await (await shellOf()).reload(); else reload?.(); },
    // Settings → About's "Proof of work": 'wasm' | 'js' (in a Worker) | null (no search here); undefined: no platform here (a computer's page).
    async powEngine() { const f = own?.pow?.engine; return typeof f === 'function' ? f() : undefined; },
    // Stay connected (Settings): the shell's switch and its two asks; a page has none.
    stay: shell ? Object.freeze({ get: async () => (await shellOf()).stay(), set: async ({ on } = {}) => (await shellOf()).stay({ on }),
      battery: async (yes) => (await shellOf()).stay({ battery: yes === true }), notifications: async (yes) => (await shellOf()).stay({ notifications: yes === true }),
      makerPage: async () => (await shellOf()).stay({ maker: true }), makerDone: async () => (await shellOf()).stay({ makerDone: true }) }) : undefined,
    // "Ring this device for calls" (ui.js, GET /api/settings ring_calls) told to the shell: a call's wake rings there only then.
    ringHere: shell ? async (on) => (await shellOf()).page({ ring: on === true }) : undefined,
    // Settings → Notifications → Check (the Android app): what the phone does while sigelo is away (checkState), a notification
    // from the shell in about 30 s (test), and one test wake asked of this profile's relay, shown when it comes (relayTest:
    // the carrier first, so a refusal says why before anything waits). A page has none.
    notifyCheck: shell ? Object.freeze({
      get: async () => (await shellOf()).notifyCheck(),
      test: async () => (await shellOf()).notifyCheck({ test: true }),
      // Android 14+: the page that allows full-screen calls (special app access).
      fullScreen: async () => (await shellOf()).notifyCheck({ fullScreen: true }),
      relayTest: async () => {
        const c = router?.carrier;
        if (typeof c?.pushTest !== 'function') throw Object.assign(new Error('no relay connection on this page'), { check: 'not_connected' });
        await c.pushTest();
        return (await shellOf()).notifyCheck({ relay: true });
      },
    }) : undefined,
    // The receiver (Settings → Notifications → Check): its state, and a test (its next login shows a notification). A page has none.
    receiver: shell ? Object.freeze({ get: async () => (await shellOf()).receiver({}), test: async () => (await shellOf()).receiver({ test: true }) }) : undefined,
    // Push (Settings → Notifications): the shell's push state (Built in or the push app), for the phone, with this profile's
    // relay's side (carrier pushStatus); set({ mode, distributor }) through the shell, then to the carrier. A page has none.
    push: shell ? Object.freeze({
      get: async () => ({ ...(await (await shellOf()).push()), relay: router?.carrier?.pushStatus?.() ?? null }),
      set: async ({ mode, distributor } = {}) => {
        const st = await (await shellOf()).push({ ...(mode !== undefined && { mode }), ...(distributor !== undefined && { distributor }) });
        applyPush(st);
        return { ...st, relay: router?.carrier?.pushStatus?.() ?? null };
      },
      onChange(fn) { if (typeof fn === 'function') rawP.then((r) => r?.onEvent(() => fn(), 'push'), () => {}); },
    }) : undefined,
    // The system bars in the page's background ("#rrggbb", ui.js at each change of the look); a page has none.
    bars: shell ? async (colour) => (await shellOf()).bars(colour) : undefined,
    // Picture in picture (ui.js's player): the shell told while a video may go small; its window's events. A page has none.
    pip: shell ? Object.freeze({
      set: async (o) => (await shellOf()).pip(o ?? {}),
      rect: async (r) => (await shellOf()).pipRect(r ?? {}),
      onEvent(fn) {
        if (typeof fn !== 'function') return;
        const pass = (m) => { try { fn(m.ev === 'pip' ? { ev: 'pip', on: m.on === true } : { ev: 'pip-action', action: ['play', 'pause', 'close'].includes(m.action) ? m.action : 'none' }); } catch {} };
        rawP.then((r) => { r?.onEvent(pass, 'pip'); r?.onEvent(pass, 'pip-action'); }, () => {});
      },
    }) : undefined,
    // Music and voice messages (ui.js MUSIC): the shell's media notification, session and focus; its buttons back as actions. A page has none.
    media: shell ? Object.freeze({
      set: async (o) => (await shellOf()).media(o ?? {}),
      onAction(fn) {
        if (typeof fn !== 'function') return;
        const pass = (m) => {
          if (!MEDIA_ACTIONS.includes(m.action)) return;
          const x = { action: m.action };
          if (m.action === 'seek') { if (typeof m.position !== 'number' || !Number.isFinite(m.position) || m.position < 0) return; x.position = m.position; }
          try { fn(x); } catch {}
        };
        rawP.then((r) => { r?.onEvent(pass, 'media-action'); }, () => {});
      },
    }) : undefined,
    // FLAG_SECURE while the kept words are on the screen (ui.js Settings → Backup and recovery → Show my 25 words).
    async secure(on) { if (raw) await raw.secure(on); },
    profiles,
    computers,
    // The code a profile added by "Join from an invite code" was made for: once, then gone (ui.js opens Enter their code with it).
    joinCode() { const c = sess.get(JOIN); if (!c) return null; sess.set(JOIN, ''); return c; },
    backup,
    // A received file out of the app: where the backup goes, by the same path.
    saveFile: async (name, bytes) => saveFile(String(name), bytes),
    saves: shell ? 'Downloads' : 'download',
    // Save to gallery (a photo or a video, sent or received): the Android app's Pictures or Movies; elsewhere none (the download).
    saveGallery: shell ? async (name, bytes) => saveFile(String(name), bytes, { gallery: true }) : undefined,
    // The bubble's Open: the Android app's system viewer; elsewhere none (ui.js opens the bytes in a tab).
    openFile: shell ? async (name, bytes) => openFile(String(name), bytes) : undefined,
    // The message sheet's Share…: the Android app's share sheet; elsewhere none (ui.js: the page's, else Copy or the download).
    shareOut: shell ? async (x) => shareOut(x) : undefined,
    // Copy where the WebView refuses its own clipboard: the shell's (ui.js tries navigator.clipboard first).
    copy: shell ? async (text) => (await shellOf()).copy(String(text)) : undefined,
    words: wordsApi(() => own, { unlock: async () => { if (raw) await raw.unlock(); }, withProfile, original: () => ownDid }),
  });
  return { ready, local, registry: regP };
}

/** A tab's download of a file: an object URL on an <a download>, gone once clicked. */
function pageDownload(name, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })), a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return name;
}
