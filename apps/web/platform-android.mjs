// SPDX-License-Identifier: AGPL-3.0-only
// The Android app's platform: platform-web.mjs (files in IndexedDB, the
// flush rule, the owner lock, the proof of work) with the network and the key of the shell
// (apps/android, SigeloBridge.java) instead of the page's. The relay refuses a page's requests (an
// Origin header, CORS); the shell's are native, so it is reached as from a Node agent.
//
//   const bridge = await connectBridge()              the shell: SigeloShell (a @JavascriptInterface) + a WebMessagePort
//   const p = await androidPlatform({ bridge, mqtt }) → the platform: fetch and mqtt through the shell,
//                                                       transports ['mqtts', 'wss'], sealer (AndroidKeyStore)
//
// The bridge (sigelo-bridge/0). SigeloShell.info() → {"v":"sigelo-shell/0","mode":"self"|"remote"|null,
// "wipe":bool,"version":…}; SigeloShell.connect() → the shell posts the message "sigelo-bridge/0" to
// this origin with one port. Over the port, JSON text both ways, bytes as base64:
//   → {op:"https", id, method, url, type?, body?}  ← {id, status, headers:{date, content-length, retry-after, content-type}, body}
//   → {op:"tls", id, host, port}                   ← {id, stream}; then ← {s, data} … ← {s, end:true, error?}
//   → {op:"write", id, s, data}                    ← {id} once written;   → {op:"close", s}
//   → {op:"seal", id, kind, full?, profile?, computer?, data} ← {id, data}   kind "identity" | "keeper" | "words" | "control" (AES-256-GCM, AndroidKeyStore;
//                                                                 keeper: K_j of a restore from seed, words: the kept words (words.mjs),
//                                                                 both under the FULL key); profile
//                                                                 (profiles.mjs, "p1" when absent): p1 under the three aliases of before,
//                                                                 blob version 1; another under its own aliases, version 2 naming it;
//                                                                 computer (computers.mjs, "c1" when absent): another computer's blob
//                                                                 is version 2 naming profile and computer, under the profile's aliases
//   → {op:"open", id, kind, profile?, computer?, data} ← {id, data} a blob of another profile or computer refused (sealed)
//   → {op:"forget-profile", id, profile}           ← {id}         that profile's keystore aliases deleted (its blobs never open again)
//   → {op:"mode", id, mode}                        ← {id, mode}   the active profile's form, once its first run commits ("self" | "remote")
//   → {op:"wiped", id}                             ← {id}         the page has cleared its storage after a switch
//   → {op:"secure", id, on, door?}                 ← {id}         FLAG_SECURE on the window (no screenshot, no recents
//                                                                 thumbnail) while a seed screen is up; door: the system
//                                                                 Back swallowed too (a new identity's words, create.mjs)
//   → {op:"page", id, frozen?, woke?, blocked?, ring?, relays?} ← {id}     the page's own state (SigeloBridge.page): ring this device rings for
//                                                 calls; relays the https bases where a wake the shell showed is answered; frozen its document's freeze
//                                                 (true) or resume (false) event (Chromium freezes a hidden page after about a
//                                                 minute: a push wake then shows the shell's "New activity" at once); woke:true it
//                                                 took a push wake (else that notification after SigeloBridge.WAKE_ACK_MS); blocked:true
//                                                 (with woke) it brought only a blocked contact's envelope: nothing shown. Else refused "page"
//   → {op:"notify-check", id, test?, relay?}     ← {id, now, sdk, maker, permission, enabled, channel, sound, vibrate, exempt,
//                                                 restricted, mode, state, distributor, service, streamAt, wakeAt, wakePath, wakeTo,
//                                                 frozenAt, frozenN, testDue, testFired, testShown, relayDue, relayFired, relayShown, receiver,
//                                                 receiverUp, receiverAt, handoffAt, handoffHow, receiverTook, receiverWhy,
//                                                 receiverTestDue, receiverTestFired, receiverTestShown}
//                                                 Settings → Notifications → Check (NotifyCheck.java); test:true a notification
//                                                 from the shell in about 30 s (an alarm); relay:true the next push wake within
//                                                 that window shows one too. Times in ms (0: never). Else refused "notify-check"
//   → {op:"receiver", id, …}                     the receiver and its handoff (Receiver.java, receiver.mjs; design/push.md §8): the
//                                                 activity's page: {allow: profile | null} the profile a receiver may run for (its page
//                                                 logged in as that one; null: none, a computer's page or a standby), {start: true,
//                                                 profile, identity?, gen?} it logged out and committed everything (after {ev:"handoff",
//                                                 to:"receiver", gen}), the receiver may start (identity: the bytes of its identity file, for
//                                                 a key sealed under the screen lock; gen: that handoff's, an older one refused), {start:
//                                                 false, gen?} it keeps the session (a call),
//                                                 {stop: true} ← once no receiver runs (released, or destroyed after Receiver.TAKE_MS),
//                                                 {test: true} the next receiver's login shows a notification, {} ← the state (as
//                                                 notify-check's receiver*); the receiver's page: {hello: true} ← {profile, identity?,
//                                                 since}, {up, why?} logged in (or refused why: locked, identity, busy, restore, profile),
//                                                 {down: true} its connection lost (up again: {up: true}),
//                                                 {took: true} it showed a message or rang, {released: true} it logged out and committed
//                                                 (after {ev:"handoff", to:"main"}). Else refused "receiver"
//   → {op:"back", id, root}                       ← {id}         would Back leave the app from here (ui.js sigeloBackRoot; watchBack,
//                                                                 at each change of the page): true lets the system's predictive Back
//                                                                 (its animation to the home screen) take over; false, the page's
//   → {op:"bars", id, colour}                      ← {id}         the system bars (and the window behind the page) in the page's
//                                                                 background, "#rrggbb": dark icons on a light one (no action bar)
//   → {op:"reload", id}                            ← {id}         the page loaded again from its start (Settings → About)
//   → {op:"clip-clear", id}                        ← {id}         the clipboard cleared (after the words were pasted)
//   → {op:"clip-copy", id, text, clear}            ← {id}         text on the clipboard marked sensitive (no preview), cleared
//                                                                 by the shell after `clear` seconds (stagenet words only)
//   → {op:"copy", id, text}                        ← {id}         a message's text on the clipboard (ui.js Copy where the WebView
//                                                                 refuses its own): plain, not sensitive, kept; 1 to SHARE_OUT_MAX
//   → {op:"share", id, text}                       ← {id}         the system's share sheet with a ready-to-send message
//                                                                 (a pairing or enrol code and its instructions link)
//   → {op:"unlock", id, force?}                    ← {id}         the screen lock confirmed, before a screen that shows or
//                                                                 spends the identity (not asked again within a minute of
//                                                                 the last unless force: a payment above the pay limit; no
//                                                                 screen lock set: at once), else cancelled. app: the locked
//                                                                 call screen's Unlock (the person's tap): the app lock asked now,
//                                                                 during our call too; confirmed, call-only ends; else cancelled,
//                                                                 or lock_closed (the system closed the prompt: Try again)
//   → {op:"lock", id, on?, after?}                 ← {id, on, after, secure}  the app lock's settings, kept by the shell: on (default
//                                                                 true) the screen lock at a start and at a return after `after`
//                                                                 minutes away (1, 5, 15 or 60; default 1); secure: the phone has a
//                                                                 screen lock. A weaker setting (off, or longer) asks the screen lock
//                                                                 first (cancelled). Anything else refused (check "lock")
//   → {op:"notify", id, tag, title, text}          ← {id}         a system notification: title and text exactly as given (a name and a
//                                                                 generic line: never a message's text), one channel "messages_high", the lock
//                                                                 screen's version without them ("sigelo", "New message"); tag
//                                                                 chat:… | group:… | pay:… (TAG) names it and comes back in "open";
//                                                                 refused "notify" (a bad tag, title or text) or "notify_permission"
//   → {op:"notify", id, tag, cancel:true}          ← {id}         that tag's notification removed
//   → {op:"notify", id, ask:true}                  ← {id, granted, blocked} POST_NOTIFICATIONS asked when not granted (Android 13+);
//                                                                 blocked: Android no longer asks (open-settings instead)
//   → {op:"notify", id, wake:true}                 ← {id}         the push wake's one "New activity" (no name, no count): a wake
//                                                                 that may be another profile's (boot.mjs); refused "notify_permission"
//   → {op:"notify", id, keep:[tags], before, activity?} ← {id, cancelled} the message notifications that are read now removed: each
//                                                                 of ours tagged chat:… or group:… not in keep (≤ KEEP_MAX: what is still
//                                                                 unread) posted before `before` (ms since the epoch: when the page read the
//                                                                 state it judged by); pay:… never. activity and keep empty: "New activity" too
//   → {op:"open-settings", id}                     ← {id}         this app's page in the system settings
//   → {op:"big-pick", id, profile, images?, gallery?, stills?, gif?, multiple?} | {op:"big-photo", id, profile, keepLocation}  ← {id, doc, name, size, mtime, url} | {id, cancelled:true}
//                                                 (multiple: ← {id, docs: [{doc, name, size, mtime, url}, …]}, several chosen at once)
//                                                 the system's picker (the read grant kept) or camera (the location tags removed unless kept;
//                                                 CAMERA asked at the first); doc: 32 hex, this profile's; refused no_camera (no app
//                                                 answers the camera intent: the page offers the picker), camera_permission
//   → {op:"big-hash"|"big-stat", id, profile, doc} ← {id, name, size, mtime, sha256, hashes (base64)} | {id, size, mtime}
//   → {op:"big-picture", id, profile, doc, side?}  ← {id, type, data, w, h, format}  a picture decoded by the shell (HEIC too,
//                                                 upright by its EXIF, on white), a JPEG at most side (1024) px long; refused picture_format,
//                                                 picture_large (over 100 megapixels by its header, or out of memory)
//   GET ORIGIN/.big/<doc>?size=&mtime=&profile=&from=a&to=b (≤ 1 MiB; no Range header) ← 200 those bytes, 409 when size or mtime moved (fetch, no base64)
//   → {op:"big-write", id, profile, part, offset, data} | big-flush | big-digest | big-drop {part} | big-free ← {id} | {id, sha256} | {id, free}
//   → {op:"big-land", id, profile, part, name, gallery?} ← {id, uri, name}  the partial moved into Downloads (Save to Downloads, a
//                                                 backup), or (gallery: a photo or a video, Save to gallery) into Pictures or Movies
//                                                 (MediaStore; Android 9: the storage permission asked at the first); the operator's
//                                                 tap only, never a file received; refused "land" with why (no permission, no room)
//   → {op:"big-open", id, uri | doc, name}        ← {id}         a file kept here (doc: sent or received) or one an app of before
//                                                 put in Downloads (uri), in the system's viewer
//   → {op:"big-awake", id, on}                    ← {id}         FLAG_KEEP_SCREEN_ON while a transfer moves
//   → {op:"stay", id, on?, battery?, notifications?, maker?, makerDone?} ← {id, on, exempt, asked, notify, notifyAsked, notifyBlocked, notifyQuiet,
//                                                 maker, makerOwn, makerDone}  Stay connected
//                                                 (StayConnected.java): on kept for the phone (default true; not per profile), the foreground
//                                                 service follows; battery true: the system's prompt, each tap; notifications true: the system's
//                                                 prompt while Android still shows it, else (notifyBlocked) the app's notification settings, or
//                                                 the messages channel's own page when that channel is what is off or silent (notifyQuiet);
//                                                 false only remembers the page's why was declined; exempt: battery optimisation off for the
//                                                 app; notify: notifications allowed (the permission, the app's switch, the channel not off).
//                                                 maker: one of MAKERS (Build.MANUFACTURER; Redmi and POCO as xiaomi), else "": a maker
//                                                 that stops apps beyond Android's rules; maker true opens its own page (makerOwn: one
//                                                 resolves here), else the app's info page; makerDone kept for the install.
//                                                 Anything but booleans refused "stay"
//   → {op:"push", id, mode?, distributor?}        ← {id, mode, on, state, reason, distributors: [{id, name}], distributor, endpoint, p256dh, auth}
//                                                 Push for the phone (not per profile): mode builtin (the default:
//                                                 PushClient.java's own stream to push.sigelo.ai), app (UnifiedPush.java: the distributor named,
//                                                 installed, else refused "push", else the one kept, else the only one; a distributor alone
//                                                 means app) or off (both ended, the keys erased); state off | none (no distributor) | pick
//                                                 (several, none chosen) | registering | ok (endpoint, p256dh, auth given) | failed (reason) |
//                                                 unregistered | unavailable (Built in: reconnecting). Anything else refused "push"
//   → {op:"big-keep", id, profile, part, name, temp?} ← as big-pick   a partial kept as a file of the app's (files/photos): a file received,
//                                                 whole and checked (transfer-web.mjs land), or a voice message's recording kept to send;
//                                                 temp: a copy only to open or share a received file, deleted at a start a day later
//   → {op:"big-forget", id, profile, doc}         ← {id, gone}   a doc let go (Cancel or × on the compose screen, its transfer or chat
//                                                 removed): a file kept here (a photo taken, a shared-in copy) deleted, a picked file's read
//                                                 grant released (the picked file itself untouched); an unknown doc: gone false
//   → {op:"big-url", id, profile, uri}            ← as big-pick   a file an app of before put in Downloads, as a doc the page fetches
//                                                 whole (a voice message played)
//   → {op:"mic", id, profile}                     ← {id, granted:true}  RECORD_AUDIO asked at the first; refused "mic_permission"
//                                                 (a refusal remembered: no second dialog, refused at once until allowed in Settings)
//   → {op:"app-settings", id}                     ← {id}         the app's page in the system settings (to allow the microphone)
//   → {op:"call", id, on, name?}                  ← {id}         a voice call's audio (CallService.java): on, the
//                                                 foreground service of type microphone with its ongoing-call notification (name, timer,
//                                                 Hang up), audio mode IN_COMMUNICATION, voice-call focus, the route (a Bluetooth headset, else
//                                                 a wired one, else the earpiece), the proximity screen-off lock (earpiece only); off, all of it
//                                                 undone. Hang up in the notification: the event {ev:"hangup"}
//   → {op:"call-speaker", id, on}                 ← {id}         the loudspeaker on or off (the route a call starts on) during a call
//   → {op:"call-route", id, to?}                  ← {id, current, available, held}  the call's audio to earpiece | speaker | bluetooth |
//                                                 wired (ROUTES; refused "call_route" when not there, "call_state" with no call); no to: the
//                                                 state only. held: another call (GSM, another VoIP app) took the voice focus. Every change
//                                                 (a headset connected or gone, the focus lost or back): the event {ev:"route", current,
//                                                 available, held}
//   → {op:"call-ringback", id, on}               ← {id, sound}  the caller's ringback while the far end rings (CallService): the
//                                                 voice-call stream on the call's route (a Bluetooth headset: once its SCO link is up, at
//                                                 most 3 s later); off stops it. sound false: no call audio, another call holds the focus,
//                                                 or the tone refused (the screen says no sound)
//   → {op:"call-ring", id, on, name?, call?}      ← {id, busy}   an incoming call while the app runs (in front, or kept by Stay connected): the
//                                                 ringtone and vibration as the ringer mode allows (silent: none), and a heads-up notification
//                                                 ("Incoming call", the caller's name; its tap opens the app); off: both stop. Closed app: B1/push.
//                                                 busy: another app holds a call (its audio mode): nothing rang
//   → {op:"share-take", id, profile}              ← {id, text} | {id, doc, name, size, mtime, url, type}  the share held by the shell
//                                                 (another app's ACTION_SEND), gone from it then: a text, or a file as a doc of this profile
//                                                 (sent as a picked one is, its limits too); nothing held: refused "share"
//   → {op:"share-drop", id}                       ← {id}         the share held dropped (the page's Cancel)
//   → {op:"share-out", id, text} | {op:"share-out", id, profile, doc, name}  ← {id}  a message out of the app (ui.js Share…): the
//                                                 system's share sheet (ACTION_SEND through the chooser) with its text (EXTRA_TEXT,
//                                                 1 to SHARE_OUT_MAX characters) or a file this profile kept (big-keep): its
//                                                 PhotoProvider URI as EXTRA_STREAM, its type by the name's extension, read granted
//                                                 to the app chosen only; refused "share" (a bad text or name, an unknown doc)
//   → {op:"pip", id, on, playing?, w?, h?, enter?}  ← {id, supported}  picture in picture (MainActivity.pip): on while a video is
//                                                 ready in the player (ui.js) and no call is live or ringing; playing (its play or pause
//                                                 action, and auto-enter on Android 12+ only while it plays), w and h the video's size (the
//                                                 window's aspect, 1:2.39 to 2.39:1); enter: small now (the player's button). off: never small.
//                                                 supported false: no picture in picture on this phone (the page hides its button)
//   → {op:"pip-rect", id, x, y, w, h}             ← {id}         where the video's picture sits in the page (CSS px): the window's
//                                                 source rect hint, so the shrink starts from the picture
//   → {op:"media", id, state, kind?, title?, artist?, duration?, position?}  ← {id}  the page's music or voice message now
//                                                 (MediaPlayback): state playing | paused | stopped; not stopped: kind music | voice,
//                                                 title 1 to MEDIA_TEXT_MAX characters (never the chat's name), artist up to as many,
//                                                 duration and position in seconds, 0 to MEDIA_SECONDS_MAX. The media notification,
//                                                 the session (headset, lock screen), the focus, the mediaPlayback service while it
//                                                 plays; stopped: all gone. Else refused "media"
//   any ← {id, error:{check, message}}
// Events, the shell's own (no id; never an answer): ← {ev:"open", tag} one of our notifications tapped (the app running: at
// once; started by the tap: kept by the shell until the page's port is open, then posted once); ← {ev:"nudge"} Stay
// connected's alarm (at most every 15 minutes) or the end of Doze: the carrier dials at once, past its backoff, when down;
// ← {ev:"nudge", probe:true} the end of Doze or a new default network: a session believed up is checked as well (carrier.mjs
// wake probe: no answer within WAKE_PROBE_MS, cut and dialled again); ← {ev:"network"} the default network changed or went
// (MainActivity, CallService during a call): ui.js's network signal (the relay session pinged, a call's ICE restarted, a
// paused transfer offered again); never kept for a later listener; ← {ev:"foreground", on} the activity resumed (on) or
// paused (MainActivity onResume/onPause, and at once to each new port): on false nothing on the page's screen is seen (ui.js);
// ← {ev:"call-only", on} only the call screen reachable (the app locked during our own ring or call, never another app's, or the app over the lock
// screen for a ring; MainActivity callOnlySync, and to each new port while on): ui.js refuses every other screen;
// ← {ev:"wake"} a push wake (mail waits at the relay): the session checked, else a login at once; ← {ev:"push", …as the op answers} the
// distributor's answer (a new endpoint, a failure, unregistered);
// ← {ev:"call-action", action, id} a ring's Answer (the activity opened by it: the page accepts call id once it rings there) or
// Decline (the page that rang it declines it; the receiver's sends `end declined`), from the ring's notification (CallService);
// ← {ev:"handoff", to, gen?} the receiver's handoff (Receiver.java): to "receiver" (the activity's page, its activity away a while: log out,
// commit, op receiver {start, gen}: gen the handoff's generation, a start for an older one refused) or "main" (the receiver's page: log out, commit, op receiver {released}; the activity's page: the
// receiver is gone, log in again from storage);
// ← {ev:"pip", on} the app went into the small window (on) or out of it (the page shows the video alone while on);
// ← {ev:"pip-action", action} the small window's play, pause or close (close: the window dismissed; playback ends);
// ← {ev:"media-action", action, position?} the media notification's, a headset's or the lock screen's button, or the audio
// focus (lost: pause; back after a call: play): play | pause | previous | next | stop | seek (position, seconds); never kept for later;
// ← {ev:"share", text} | {ev:"share", name, type, size} | {ev:"share", error:{check, message}} something shared into sigelo from
// another app (MainActivity's ACTION_SEND: at once, and to each new page while held; one at a time, the latest wins), or why the
// shell refused it (a file:// or the app's own URI, a text too long). Kept here until a listener is set (bridge.onEvent).
// https: https:// to any host; http:// only to a private IPv4 address (a computer's `ui --remote`
// on the LAN, sealed in the page). tls: certificate and host name checked by the system's trust
// store. Nothing is sent but what the request names: no Origin, no cookie, no redirect followed.
// While a restore from seed holds the network (platform-web.mjs holdNetwork), https and tls refuse here
// before anything reaches the shell.
import { MsgError, fail } from './vendor/contact/kdf.mjs';
import { checkNetwork, webPlatform, workerPow } from './platform-web.mjs';
import { streamSocket, wsOverStream } from './ws-over-stream.mjs';

export const BRIDGE = 'sigelo-bridge/0';
/** The longest text share-out takes (SigeloBridge.SHARE_OUT_MAX): a message's whole text, well under a binder transaction. */
export const SHARE_OUT_MAX = 100_000;
/** The makers the shell names in "stay" (StayConnected.maker): anything else is read as none. */
export const MAKERS = Object.freeze(['samsung', 'xiaomi', 'huawei', 'honor', 'oppo', 'oneplus', 'realme', 'vivo']);
export const OPS = Object.freeze(['https', 'tls', 'write', 'close', 'seal', 'open', 'mode', 'wiped', 'secure', 'bars', 'reload', 'open-settings', 'clip-clear', 'clip-copy', 'copy', 'share', 'unlock', 'forget-profile', 'lock', 'notify', 'stay', 'push',
  'big-pick', 'big-photo', 'big-hash', 'big-stat', 'big-write', 'big-flush', 'big-digest', 'big-drop', 'big-free', 'big-land', 'big-open', 'big-awake',
  'big-keep', 'big-url', 'big-forget', 'big-picture', 'mic', 'app-settings', 'share-take', 'share-drop', 'share-out', 'call', 'call-speaker', 'call-route', 'call-ring', 'call-ringback', 'back', 'pip', 'pip-rect', 'media', 'page', 'notify-check', 'receiver', 'keyboard-private']);
const PUSH_STATES = new Set(['off', 'none', 'pick', 'registering', 'ok', 'failed', 'unregistered', 'unavailable']);
export const PUSH_MODES = Object.freeze(['builtin', 'app', 'off']);
const WAKE_TO = new Set(['page', 'receiver', 'unanswered', 'frozen', 'none']);
/** What the receiver's page may ask (SigeloBridge.RECEIVER_OPS): its network, its key, its notifications and ring, its state. */
export const RECEIVER_OPS = Object.freeze(['https', 'tls', 'write', 'close', 'seal', 'open', 'notify', 'call-ring', 'page', 'receiver']);
/** The receiver's states (Receiver.java) and how its last handoff went. */
export const RECEIVER_STATES = Object.freeze(['off', 'main', 'giving', 'running', 'taking']);
// timeout: the activity's page did not hand over within GIVE_MS (parked); unreleased: the receiver did not let go within TAKE_MS.
export const HANDOFF_HOW = Object.freeze(['released', 'timeout', 'unreleased', 'declined', 'failed', 'service']);
/** Why a receiver did not log in (receiver.mjs): its key needs the screen lock, no identity, another page holds it, a restore's first start, no profile. */
export const RECEIVER_WHY = Object.freeze(['locked', 'identity', 'busy', 'restore', 'profile']);
const PROFILE = /^p[1-9][0-9]{0,2}$/;
/** A relay's HTTP base for push answers (SigeloBridge.RELAY_BASE). */
export const RELAY_BASE = /^https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?$/;
/** The shell's notify-check answer → the Check screen's facts, each of its type (unknown parts dropped; a time 0: never). */
export function checkState(r = {}) {
  const ms = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0), yes = (v) => v === true;
  return {
    now: ms(r.now) || Date.now(), sdk: Number.isSafeInteger(r.sdk) ? r.sdk : 0, maker: MAKERS.includes(r.maker) ? r.maker : null,
    permission: yes(r.permission), enabled: yes(r.enabled), channel: Number.isInteger(r.channel) && r.channel >= -1 && r.channel <= 5 ? r.channel : -1,
    sound: yes(r.sound), vibrate: yes(r.vibrate), exempt: yes(r.exempt), restricted: yes(r.restricted),
    mode: PUSH_MODES.includes(r.mode) ? r.mode : 'off', state: PUSH_STATES.has(r.state) ? r.state : 'off', distributor: typeof r.distributor === 'string' ? r.distributor.slice(0, 100) : '',
    service: yes(r.service), streamAt: ms(r.streamAt), wakeAt: ms(r.wakeAt), wakePath: PUSH_MODES.includes(r.wakePath) ? r.wakePath : null, wakeTo: WAKE_TO.has(r.wakeTo) ? r.wakeTo : null,
    frozenAt: ms(r.frozenAt), frozenN: Number.isSafeInteger(r.frozenN) && r.frozenN > 0 ? r.frozenN : 0,
    testDue: ms(r.testDue), testFired: ms(r.testFired), testShown: yes(r.testShown), relayDue: ms(r.relayDue), relayFired: ms(r.relayFired), relayShown: yes(r.relayShown),
    // A call's ring may fill a locked screen (USE_FULL_SCREEN_INTENT); a shell that does not say: taken as allowed.
    fullScreen: r.fullScreen !== false,
    ...receiverState(r),
  };
}
/** The receiver's part of the shell's answers (op receiver {}, notify-check) → { receiver, receiverUp, receiverAt, handoffAt, handoffHow, receiverTook, receiverWhy, receiverTestDue, receiverTestFired, receiverTestShown, receiverProfile }. */
export function receiverState(r = {}) {
  const ms = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
  return {
    receiver: RECEIVER_STATES.includes(r.receiver) ? r.receiver : 'off', receiverUp: r.receiverUp === true, receiverAt: ms(r.receiverAt),
    handoffAt: ms(r.handoffAt), handoffHow: HANDOFF_HOW.includes(r.handoffHow) ? r.handoffHow : null, receiverTook: ms(r.receiverTook),
    receiverWhy: RECEIVER_WHY.includes(r.receiverWhy) ? r.receiverWhy : null, receiverTestDue: ms(r.receiverTestDue), receiverTestFired: ms(r.receiverTestFired),
    receiverTestShown: r.receiverTestShown === true,
    // A profile here may run one (op receiver {allow}); a shell that does not say: taken as yes.
    receiverProfile: r.receiverProfile !== false,
  };
}
/** The shell's push answer or event → { mode, on, state, reason, distributors, distributor, endpoint, p256dh, auth } (unknown parts dropped). */
export function pushState(r = {}) {
  const str = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);
  const ok = r.state === 'ok';
  const mode = PUSH_MODES.includes(r.mode) ? r.mode : 'off';
  return {
    mode, on: mode !== 'off', state: PUSH_STATES.has(r.state) ? r.state : 'off', reason: typeof r.reason === 'string' ? r.reason.slice(0, 200) : null,
    distributors: Array.isArray(r.distributors) ? r.distributors.filter((d) => str(d?.id, /^[A-Za-z0-9._]{1,200}$/)).slice(0, 16).map((d) => ({ id: d.id, name: typeof d.name === 'string' && d.name ? d.name.slice(0, 60) : d.id })) : [],
    distributor: str(r.distributor, /^[A-Za-z0-9._]{1,200}$/),
    endpoint: ok ? str(r.endpoint, /^https:\/\/.{1,1016}$/) : null, p256dh: ok ? str(r.p256dh, /^[A-Za-z0-9_-]{87}$/) : null, auth: ok ? str(r.auth, /^[A-Za-z0-9_-]{22}$/) : null,
  };
}
/**
 * Predictive Back (MainActivity.syncBack): the shell told whether Back would leave the app from here, at once and after each
 * change of the page (a microtask after the mutations; told only when the answer changes). root: sigeloBackRoot, false when
 * absent or throwing (the page keeps Back). → { tell, stop }, or null without a document or a MutationObserver.
 */
export function watchBack(bridge, { doc = globalThis.document, Observer = globalThis.MutationObserver, root = () => globalThis.sigeloBackRoot?.() === true } = {}) {
  if (!bridge || !doc || typeof Observer !== 'function') return null;
  let told = null, queued = false;
  const tell = () => {
    queued = false;
    let r = false;
    try { r = root() === true; } catch {}
    if (r === told) return;
    told = r;
    bridge.request('back', { root: r }).catch(() => {});
  };
  const o = new Observer(() => { if (!queued) { queued = true; queueMicrotask(tell); } });
  o.observe(doc.documentElement ?? doc, { subtree: true, childList: true, attributes: true });
  tell();
  return { tell, stop: () => o.disconnect() };
}
/** A notification's tag (SigeloBridge.TAG): what it is about, given back when it is tapped. */
export const TAG = /^(chat|group|pay):[A-Za-z0-9:._-]{1,200}(#[a-z2-7]{6})?$/;
/** The app lock's choices of minutes away (SigeloBridge.LOCK_AFTER). */
export const LOCK_AFTER = Object.freeze([1, 5, 15, 60]);
export const NOTE_MAX = 100;
/** notify {keep}: at most this many tags (SigeloBridge.KEEP_MAX). */
export const KEEP_MAX = 2000;
/** The largest side a picture in picture size or rect may name (SigeloBridge.PIP_MAX). */
export const PIP_MAX = 16384;
/** A track's title or artist at most this long (MediaPlayback.TEXT_MAX); the page cuts a longer one. */
export const MEDIA_TEXT_MAX = 200;
/** A length or a position at most this many seconds (MediaPlayback.SECONDS_MAX): a week. */
export const MEDIA_SECONDS_MAX = 604_800;
export const MEDIA_STATES = Object.freeze(['playing', 'paused', 'stopped']);
export const MEDIA_ACTIONS = Object.freeze(['play', 'pause', 'previous', 'next', 'stop', 'seek']);
const line = (v, what) => { if (typeof v !== 'string' || v.length === 0 || v.length > NOTE_MAX) throw new MsgError('notify', `${what}: 1 to ${NOTE_MAX} characters`); return v; };
const tagOf = (t) => { if (typeof t !== 'string' || !TAG.test(t)) throw new MsgError('notify', 'tag: chat:, group: or pay: and up to 200 letters, digits or : . _ -'); return t; };
export const b64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => { const t = atob(s), o = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o; };

/**
 * The shell's bridge: → { info, request(op, fields), https(url, init), tls(host, port), seal, open }.
 * shell: SigeloShell (the @JavascriptInterface object); target: where the port's message arrives (window).
 */
export function connectBridge({ shell = globalThis.SigeloShell, target = globalThis, timeout = 10000 } = {}) {
  if (!shell || typeof shell.info !== 'function' || typeof shell.connect !== 'function') return Promise.reject(new TypeError('connectBridge: not in the Android app (no SigeloShell)'));
  const info = JSON.parse(shell.info());
  if (info?.v !== 'sigelo-shell/0') return Promise.reject(new TypeError(`connectBridge: shell ${info?.v}, not sigelo-shell/0`));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { target.removeEventListener('message', got); reject(new Error('the app\'s bridge did not answer')); }, timeout);
    const got = (e) => {
      if (e.data !== BRIDGE || e.ports?.length !== 1) return;
      clearTimeout(timer); target.removeEventListener('message', got);
      resolve(makeBridge(info, e.ports[0]));
    };
    target.addEventListener('message', got);
    shell.connect();
  });
}

function makeBridge(info, port) {
  let next = 1;
  const waiting = new Map(), streams = new Map(), listeners = new Set(), early = [];
  // An event with no listener yet, kept for the first (16 at most): never a nudge, a wake, a network change or a media button (they
  // say "now"); foreground is a state, only its latest kept.
  const keepEarly = (m) => {
    if (m.ev === 'nudge' || m.ev === 'wake' || m.ev === 'network' || m.ev === 'media-action') return;
    // A handoff is a state: only its latest kept (a page that sets its listener late still hears where it stands).
    if (m.ev === 'handoff') { const i = early.findIndex((x) => x.ev === 'handoff'); if (i >= 0) early.splice(i, 1); }
    if (m.ev === 'foreground') { const i = early.findIndex((x) => x.ev === 'foreground'); if (i >= 0) early.splice(i, 1); }
    if (m.ev === 'call-only') { const i = early.findIndex((x) => x.ev === 'call-only'); if (i >= 0) early.splice(i, 1); }
    if (early.length < 16) early.push(m);
  };
  port.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (typeof m?.s === 'number') { streams.get(m.s)?.got(m); return; }
    // The shell's own events go to their listeners (kept until there is one), never to a request waiting.
    // A listener may take one kind only (onEvent(fn, ev)); a nudge is never kept (it says "now").
    if (typeof m?.ev === 'string') {
      const to = [...listeners].filter((l) => l.ev === undefined || l.ev === m.ev);
      if (to.length) for (const l of to) { try { l.fn(m); } catch {} } else keepEarly(m);
      return;
    }
    const w = waiting.get(m?.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.no(new MsgError(String(m.error.check ?? 'bridge'), String(m.error.message ?? 'the app refused')));
    else w.ok(m);
  };
  port.start?.();
  const request = (op, fields = {}) => new Promise((ok, no) => {
    const id = next++;
    waiting.set(id, { ok, no });
    port.postMessage(JSON.stringify({ op, id, ...fields }));
  });
  /** A duplex stream of the shell's (see ws-over-stream.mjs): data read before ondata is set waits. */
  function stream(s) {
    const early = [];
    let ondata = null, ended = null;
    const st = {
      write: (bytes) => request('write', { s, data: b64(bytes) }).then(() => {}),
      close: () => { if (streams.delete(s)) port.postMessage(JSON.stringify({ op: 'close', s })); },
      get ondata() { return ondata; },
      set ondata(f) { ondata = f; while (early.length && ondata) ondata(early.shift()); },
      onclose: null,
      got(m) {
        if (m.data !== undefined) { const b = unb64(m.data); if (ondata) ondata(b); else early.push(b); }
        if (m.end && ended === null) { ended = m.error ? new Error(m.error) : true; streams.delete(s); st.onclose?.(ended === true ? null : ended); }
      },
    };
    streams.set(s, st);
    return st;
  }
  return Object.freeze({
    info, request, port,
    async https(url, { method = 'GET', body, type } = {}) {
      checkNetwork();
      const b = body === undefined ? undefined : typeof body === 'string' ? new TextEncoder().encode(body) : body;
      const r = await request('https', { method, url, ...(b !== undefined && { body: b64(b), type: type ?? 'text/plain;charset=UTF-8' }) });
      return { status: r.status, headers: r.headers ?? {}, body: unb64(r.body ?? '') };
    },
    async tls(host, port) { checkNetwork(); const r = await request('tls', { host, port }); return stream(r.stream); },
    async seal(bytes, { kind, full = false, profile = 'p1', computer }) { return unb64((await request('seal', { kind, full, profile, ...(computer && computer !== 'c1' && { computer }), data: b64(bytes) })).data); },
    async open(bytes, { kind, profile = 'p1', computer }) { return unb64((await request('open', { kind, profile, ...(computer && computer !== 'c1' && { computer }), data: b64(bytes) })).data); },
    /** A profile's keystore aliases deleted (profiles.mjs runWipes). */
    async forgetProfile(profile) { await request('forget-profile', { profile }); },
    /** FLAG_SECURE on (a seed screen is up) or off; door: the system Back does nothing while on. */
    async secure(on, { door = false } = {}) { await request('secure', { on: on === true, door: on === true && door === true }); },
    /** The keyboard told not to learn (MainActivity: IME_FLAG_NO_PERSONALIZED_LEARNING) while on: a password or words field has the focus. */
    async keyboardPrivate(on) { await request('keyboard-private', { on: on === true }); },
    /** The system bars in the page's background ("#rrggbb"); anything else refused (check "bars"), here and in the shell. */
    async bars(colour) {
      if (typeof colour !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(colour)) throw new MsgError('bars', 'a colour #rrggbb');
      await request('bars', { colour });
    },
    /** The page loaded again from its start by the shell (Settings → About's "Reload the app"). */
    async reload() { await request('reload'); },
    /** The system clipboard emptied. */
    async clipClear() { await request('clip-clear'); },
    /** Text on the clipboard, marked sensitive, emptied by the shell after `clear` seconds (1 to 300). */
    async clipCopy(text, { clear = 60 } = {}) { await request('clip-copy', { text: String(text), clear }); },
    /** A message's text on the clipboard (copy): plain, kept; 1 to SHARE_OUT_MAX characters, else refused "clip". */
    async copy(text) {
      const t = String(text);
      if (t === '' || t.length > SHARE_OUT_MAX) throw new MsgError('clip', `a text of 1 to ${SHARE_OUT_MAX} characters`);
      await request('copy', { text: t });
    },
    async share(text) { await request('share', { text: String(text) }); },
    /** A message's text out of the app (ui.js Share…): the system's share sheet; 1 to SHARE_OUT_MAX characters, else refused "share". */
    async shareOut(text) {
      const t = String(text);
      if (t === '' || t.length > SHARE_OUT_MAX) throw new MsgError('share', `a text of 1 to ${SHARE_OUT_MAX} characters`);
      await request('share-out', { text: t });
    },
    /** The screen lock (MainActivity.unlock): resolves once confirmed; refused `cancelled`. force: asked even if confirmed a moment ago. */
    async unlock({ force = false, app = false } = {}) { await request('unlock', app === true ? { app: true } : force === true ? { force: true } : {}); },
    /** The app lock's settings → { on, after (minutes), secure (the phone has a screen lock) }. */
    async lockGet() { const r = await request('lock'); return { on: r.on === true, after: Number(r.after), secure: r.secure === true }; },
    /** Change them (on: boolean, after: 1, 5, 15 or 60) → as lockGet. Anything else refused (check "lock"), here and in the shell. */
    async lockSet({ on, after } = {}) {
      if (on !== undefined && typeof on !== 'boolean') throw new MsgError('lock', 'on: true or false');
      if (after !== undefined && !LOCK_AFTER.includes(after)) throw new MsgError('lock', `after: ${LOCK_AFTER.join(', ')} minutes`);
      const r = await request('lock', { ...(on !== undefined && { on }), ...(after !== undefined && { after }) });
      return { on: r.on === true, after: Number(r.after), secure: r.secure === true };
    },
    /**
     * A system notification ({ tag, title, text }: shown as given), its removal ({ tag, cancel: true }), the permission
     * asked ({ ask: true } → { granted }) or the push wake's "New activity" ({ wake: true }). Checked here before the shell sees it: a bad tag, title or text refused "notify".
     * { keep: [tags], before, activity }: the chat: and group: notifications not in keep, posted before `before`, removed (and
     * "New activity" with activity true when keep is empty) → { cancelled }.
     */
    async notify({ tag, title, text, cancel = false, ask = false, wake = false, keep, before, activity = false } = {}) {
      if (ask === true) { const r = await request('notify', { ask: true }); return { granted: r.granted === true, blocked: r.blocked === true }; }
      if (keep !== undefined) {
        if (!Array.isArray(keep) || keep.length > KEEP_MAX) throw new MsgError('notify', `keep: up to ${KEEP_MAX} tags`);
        if (!Number.isSafeInteger(before) || before < 0) throw new MsgError('notify', 'before: a time in ms');
        const r = await request('notify', { keep: [...new Set(keep.map(tagOf))], before, activity: activity === true });
        return { cancelled: Number(r.cancelled) || 0 };
      }
      if (wake === true) { await request('notify', { wake: true }); return {}; }
      if (cancel === true) { await request('notify', { tag: tagOf(tag), cancel: true }); return {}; }
      await request('notify', { tag: tagOf(tag), title: line(title, 'title'), text: line(text, 'text') });
      return {};
    },
    /** Settings → Notifications → Check: the shell's view (checkState); { test: true } a notification from the shell in about 30 s, { relay: true } the relay's test wake shown. */
    async notifyCheck({ test, relay, fullScreen } = {}) {
      const x = {};
      if (fullScreen !== undefined) { if (fullScreen !== true) throw new MsgError('notify-check', 'fullScreen: true'); x.fullScreen = true; }
      if (test !== undefined) { if (test !== true) throw new MsgError('notify-check', 'test: true'); x.test = true; }
      if (relay !== undefined) { if (relay !== true) throw new MsgError('notify-check', 'relay: true'); x.relay = true; }
      return checkState(await request('notify-check', x));
    },
    /** The page's own state to the shell: { frozen } at its document's freeze or resume, { woke: true } once it took a push wake, { ring } this
     *  device rings for calls ({ woke, blocked: true }: it brought nothing but a blocked contact's envelope, nothing to show), { relays } the https bases a wake shown by the shell is answered at (POST /push/ack). Else refused "page". */
    async page({ frozen, woke, blocked, ring, relays } = {}) {
      const x = {};
      if (frozen !== undefined) { if (typeof frozen !== 'boolean') throw new MsgError('page', 'frozen: true or false'); x.frozen = frozen; }
      if (woke !== undefined) { if (woke !== true) throw new MsgError('page', 'woke: true'); x.woke = true; }
      if (blocked !== undefined) { if (blocked !== true || woke !== true) throw new MsgError('page', 'blocked: true, with woke'); x.blocked = true; }
      if (ring !== undefined) { if (typeof ring !== 'boolean') throw new MsgError('page', 'ring: true or false'); x.ring = ring; }
      if (relays !== undefined) {
        if (!Array.isArray(relays) || relays.length > 8 || !relays.every((u) => typeof u === 'string' && RELAY_BASE.test(u))) throw new MsgError('page', 'relays: up to 8 https:// bases');
        x.relays = [...relays];
      }
      await request('page', x);
      return {};
    },
    /**
     * The receiver and its handoff (op receiver; design/push.md §8). The activity's page: { allow: profile | null }, { start: true,
     * profile, identity? (bytes), gen? }, { start: false, gen? } (gen: the generation of the handoff it answers), { stop: true } (resolves once no receiver runs), { test: true }, {} (the state);
     * the receiver's: { hello: true } → { profile, identity (base64) | null, since }, { up, why? }, { down: true }, { took: true }, { released: true }.
     * One kind of ask at a time; anything else refused "receiver". → receiverState, or hello's answer.
     */
    async receiver(o = {}) {
      const keys = Object.keys(o).filter((k) => o[k] !== undefined), bad = (why) => { throw new MsgError('receiver', why); };
      const x = {};
      if (keys.length > 1 && !(keys.every((k) => ['start', 'profile', 'identity', 'gen'].includes(k)) || keys.every((k) => ['up', 'why'].includes(k)))) bad('one ask at a time');
      if (o.allow !== undefined) { if (o.allow !== null && !(typeof o.allow === 'string' && PROFILE.test(o.allow))) bad('allow: a profile id or null'); x.allow = o.allow; }
      if (o.start !== undefined) {
        if (typeof o.start !== 'boolean') bad('start: true or false');
        x.start = o.start;
        if (o.start) {
          if (typeof o.profile !== 'string' || !PROFILE.test(o.profile)) bad('profile: a profile id');
          x.profile = o.profile;
          if (o.identity !== undefined && o.identity !== null) { if (!(o.identity instanceof Uint8Array) || o.identity.length === 0 || o.identity.length > 65536) bad('identity: the identity file\'s bytes'); x.identity = b64(o.identity); }
        } else if (o.profile !== undefined || o.identity !== undefined) bad('start false: nothing but its gen');
        if (o.gen !== undefined) { if (!Number.isSafeInteger(o.gen) || o.gen < 0) bad('gen: the handoff\'s generation'); x.gen = o.gen; }
      } else if (o.profile !== undefined || o.identity !== undefined || o.gen !== undefined) bad('profile, identity, gen: with start');
      for (const k of ['stop', 'test', 'hello', 'took', 'released', 'down']) if (o[k] !== undefined) { if (o[k] !== true) bad(`${k}: true`); x[k] = true; }
      if (o.up !== undefined) {
        if (typeof o.up !== 'boolean') bad('up: true or false');
        if (o.up === false && !RECEIVER_WHY.includes(o.why)) bad(`why: ${RECEIVER_WHY.join(', ')}`);
        if (o.up === true && o.why !== undefined) bad('why: only when not up');
        x.up = o.up; if (o.up === false) x.why = o.why;
      } else if (o.why !== undefined) bad('why: with up false');
      const r = await request('receiver', x);
      if (x.hello) return { profile: typeof r.profile === 'string' && PROFILE.test(r.profile) ? r.profile : null, identity: typeof r.identity === 'string' && r.identity !== '' ? r.identity : null, since: Number.isSafeInteger(r.since) && r.since > 0 ? r.since : 0 };
      return receiverState(r);
    },
    /**
     * Stay connected → { on, exempt, asked, notify, notifyAsked, notifyBlocked, notifyQuiet, maker (MAKERS or null), makerOwn, makerDone }:
     * { maker: true } opens the maker's page (else the app's info page), { makerDone: true } keeps Done; { on } the switch; { battery } / { notifications }:
     * true asks the system (notifyBlocked: Android no longer shows the prompt, its settings page opens; notifyQuiet: allowed, but the
     * messages channel is silent in Android, that channel's page opens), false remembers a declined why. Non-booleans refused "stay".
     */
    async stay(o = {}) {
      const x = {};
      for (const k of ['on', 'battery', 'notifications', 'maker', 'makerDone']) if (o[k] !== undefined) { if (typeof o[k] !== 'boolean') throw new MsgError('stay', `${k}: true or false`); x[k] = o[k]; }
      const r = await request('stay', x);
      return { on: r.on === true, exempt: r.exempt === true, asked: r.asked === true, notify: r.notify === true, notifyAsked: r.notifyAsked === true, notifyBlocked: r.notifyBlocked === true, notifyQuiet: r.notifyQuiet === true,
        maker: MAKERS.includes(r.maker) ? r.maker : null, makerOwn: r.makerOwn === true, makerDone: r.makerDone === true };
    },
    /** Push (Built in or the push app) → the shell's state (pushState); { mode, distributor } as the op takes them. Anything else refused "push". */
    async push(o = {}) {
      const x = {};
      if (o.mode !== undefined) { if (!PUSH_MODES.includes(o.mode)) throw new MsgError('push', 'mode: builtin, app or off'); x.mode = o.mode; }
      if (o.distributor !== undefined) { if (typeof o.distributor !== 'string' || !/^[A-Za-z0-9._]{1,200}$/.test(o.distributor)) throw new MsgError('push', 'distributor: a package name'); x.distributor = o.distributor; }
      return pushState(await request('push', x));
    },
    /** This app's page in the system settings, where a permission Android no longer asks for is switched on. */
    async openSettings() { await request('open-settings', {}); },
    /** The share the shell holds, for this profile → { text } | { doc, name, size, mtime, url, type }; gone from the shell then. */
    async shareTake(profile = 'p1') {
      const x = await request('share-take', { profile });
      return typeof x.text === 'string' ? { text: x.text } : { doc: String(x.doc), name: String(x.name), size: Number(x.size), mtime: Number(x.mtime), url: String(x.url), type: String(x.type ?? '') };
    },
    /** The share the shell holds dropped (Cancel). */
    async shareDrop() { await request('share-drop'); },
    /**
     * Picture in picture (MainActivity.pip): { on, playing, w, h, enter } while a video is ready in the player, { on: false }
     * when not (closed, a call). → { supported }. Checked here first: booleans, a size of 1 to PIP_MAX each side; else refused "pip".
     */
    async pip(o = {}) {
      if (typeof o.on !== 'boolean') throw new MsgError('pip', 'on: true or false');
      const x = { on: o.on };
      if (o.on) {
        for (const k of ['playing', 'enter']) if (o[k] !== undefined) { if (typeof o[k] !== 'boolean') throw new MsgError('pip', `${k}: true or false`); x[k] = o[k]; }
        for (const k of ['w', 'h']) { if (!Number.isInteger(o[k]) || o[k] < 1 || o[k] > PIP_MAX) throw new MsgError('pip', `${k}: 1 to ${PIP_MAX}`); x[k] = o[k]; }
      }
      const r = await request('pip', x);
      return { supported: r.supported === true };
    },
    /** Where the video's picture sits (CSS px, whole numbers): the small window grows out of it. Else refused "pip". */
    async pipRect(o = {}) {
      const x = {};
      for (const k of ['x', 'y', 'w', 'h']) { if (!Number.isInteger(o[k]) || Math.abs(o[k]) > PIP_MAX || ((k === 'w' || k === 'h') && o[k] < 1)) throw new MsgError('pip', `${k}: a whole number of pixels`); x[k] = o[k]; }
      await request('pip-rect', x);
    },
    /**
     * The page's music or voice message now (MediaPlayback): { state, kind, title, artist, duration, position }, { state: 'stopped' }.
     * Checked here first; else refused "media".
     */
    async media(o = {}) {
      if (!MEDIA_STATES.includes(o.state)) throw new MsgError('media', 'state: playing, paused or stopped');
      const x = { state: o.state };
      if (o.state !== 'stopped') {
        if (o.kind !== 'music' && o.kind !== 'voice') throw new MsgError('media', 'kind: music or voice');
        if (typeof o.title !== 'string' || o.title === '' || o.title.length > MEDIA_TEXT_MAX) throw new MsgError('media', `title: 1 to ${MEDIA_TEXT_MAX} characters`);
        if (o.artist !== undefined && (typeof o.artist !== 'string' || o.artist.length > MEDIA_TEXT_MAX)) throw new MsgError('media', `artist: up to ${MEDIA_TEXT_MAX} characters`);
        Object.assign(x, { kind: o.kind, title: o.title, artist: o.artist ?? '' });
        for (const k of ['duration', 'position']) {
          if (o[k] === undefined) continue;
          if (typeof o[k] !== 'number' || !Number.isFinite(o[k]) || o[k] < 0 || o[k] > MEDIA_SECONDS_MAX) throw new MsgError('media', `${k}: 0 to ${MEDIA_SECONDS_MAX} s`);
          x[k] = o[k];
        }
      }
      await request('media', x);
    },
    /** fn(event) for the shell's events ({ ev: "open", tag }, { ev: "nudge", probe? }, { ev: "foreground", on }, { ev: "share", … }), or those of kind ev only; those it takes that came before it, at once. → stop(). */
    onEvent(fn, ev) {
      const l = { fn, ev };
      listeners.add(l);
      for (const m of early.filter((x) => ev === undefined || x.ev === ev)) { early.splice(early.indexOf(m), 1); try { fn(m); } catch {} }
      return () => listeners.delete(l);
    },
  });
}

/**
 * Big files through the shell (SigeloBridge "big-*", BigFiles.java): platform.big as
 * apps/contact/transfer-web.mjs takes it. The page never holds a file whole: a doc names one the system's
 * picker or camera gave, read by range from the app's origin (fetch, no base64); what is received is written
 * at offsets into a partial in the shell, then kept there as a file of the app's own (keep): it reaches Downloads or the
 * gallery only by the operator's Save to Downloads or Save to gallery (land). Every call names this profile.
 */
export function bigFiles(bridge, { profile = bridge.profile ?? 'p1', fetch: get = globalThis.fetch?.bind(globalThis), origin = globalThis.location?.origin ?? 'https://appassets.androidplatform.net' } = {}) {
  const req = (op, x = {}) => bridge.request(op, { profile, ...x });
  const HEX = /^[0-9a-f]{32}$/;
  const id = (v, what) => { if (typeof v !== 'string' || !HEX.test(v)) throw new MsgError('big', `${what}: 32 hex digits`); return v; };
  const desc = (x) => (x.cancelled ? null : { doc: id(x.doc, 'doc'), name: String(x.name), size: Number(x.size), mtime: Number(x.mtime), url: String(x.url) });
  return Object.freeze({
    profile,
    /** The system's document picker (the file manager) → { doc, name, size, mtime, url } | null (cancelled); images: pictures
     *  only; gallery: the gallery for photos and videos instead (an older shell: pictures in the file manager); with stills
     *  photos alone (a profile picture). multiple: several may be chosen → [{ doc, … }, …] | null (an older shell answers one: a list of one). */
    async pick({ images = false, gif = false, multiple = false, gallery = false, stills = false } = {}) {
      const x = await req('big-pick', { ...(images === true && { images: true }), ...(gallery === true && { gallery: true }), ...(gallery === true && stills === true && { stills: true }), ...(gif === true && { gif: true }), ...(multiple === true && { multiple: true }) });
      if (multiple !== true) return desc(x);
      if (x.cancelled) return null;
      return Array.isArray(x.docs) ? x.docs.map(desc).filter(Boolean) : [desc(x)];
    },
    /** The system's camera → as pick; keepLocation false: the location tags removed in the shell. */
    async photo({ keepLocation = false } = {}) { return desc(await req('big-photo', { keepLocation: keepLocation === true })); },
    async hash(doc) { const x = await req('big-hash', { doc: id(doc, 'doc') }); return { name: String(x.name), size: Number(x.size), mtime: Number(x.mtime), sha256: String(x.sha256), hashes: unb64(x.hashes) }; },
    async stat(doc) { const x = await req('big-stat', { doc: id(doc, 'doc') }); return { size: Number(x.size), mtime: Number(x.mtime) }; },
    /** A picked or taken picture decoded by the shell (HEIC too, upright, on white), at most side px long → { type, data, w, h, format };
     *  refused picture_format (format: the file's type) when the phone reads none, picture_large over 100 megapixels. */
    async picture(doc, { side } = {}) {
      const x = await req('big-picture', { doc: id(doc, 'doc'), ...(Number.isSafeInteger(side) && { side }) });
      return { type: String(x.type), data: String(x.data), w: Number(x.w), h: Number(x.h), format: typeof x.format === 'string' ? x.format : null };
    },
    /** length bytes at offset, read by the shell from the file itself; file_changed when its size or time moved. */
    async read(doc, offset, length, { size, mtime }) {
      if (length === 0) return new Uint8Array(0);
      // The range in the query, no Range header: the WebView would apply it again to the bytes the shell returns
      // (BigFiles.range), and every chunk after the first failed.
      const r = await get(`${origin}/.big/${id(doc, 'doc')}?size=${size}&mtime=${mtime}&profile=${profile}&from=${offset}&to=${offset + length - 1}`, { cache: 'no-store' });
      if (r.status === 409) throw new MsgError('file_changed', 'the file changed since it was offered: send it again');
      if (r.status !== 206 && r.status !== 200) throw new MsgError('file', `the app could not read the file (${r.status})`);
      const b = new Uint8Array(await r.arrayBuffer());
      if (b.length !== length) throw new MsgError('file_changed', 'the file is shorter than it was');
      return b;
    },
    async write(part, offset, bytes) { await req('big-write', { part: id(part, 'part'), offset, data: b64(bytes) }); },
    async flush(part) { await req('big-flush', { part: id(part, 'part') }); },
    async sha256(part) { return String((await req('big-digest', { part: id(part, 'part') })).sha256); },
    async drop(part) { await req('big-drop', { part: id(part, 'part') }); },
    async free() { return Number((await req('big-free')).free); },
    /** The partial moved into Downloads, or (gallery) Pictures or Movies → { uri, name }: the operator's Save to Downloads, Save
     *  to gallery or a backup only (boot.mjs saveFile), never a file received; refused `land` with why (no permission, no room). */
    async land(part, name, { gallery = false } = {}) { const x = await req('big-land', { part: id(part, 'part'), name: String(name), ...(gallery === true && { gallery: true }) }); return { uri: String(x.uri), name: String(x.name) }; },
    // (0.1.19) A doc (32 hex: a file this phone sent) opens where it is; anything else is a landed file's URI.
    async open(uri, name) { await req('big-open', { ...(/^[0-9a-f]{32}$/.test(String(uri)) ? { doc: String(uri) } : { uri: String(uri) }), name: String(name ?? '') }); },
    async awake(on) { await req('big-awake', { on: on === true }); },
    // Voice messages (apps/contact/voice-web.mjs): the recording written as a partial (write), kept as a file to send.
    /** The partial <part> kept as a file under name → { doc, name, size, mtime, url }: sent as a photo is. */
    async keep(part, name, { temp = false } = {}) { return desc(await req('big-keep', { part: id(part, 'part'), name: String(name), ...(temp === true && { temp: true }) })); },
    /** A doc let go: a file kept here deleted, a picked one's read grant released → true when it was one. */
    async forget(doc) { return (await req('big-forget', { doc: id(doc, 'doc') })).gone === true; },
    /** A kept file (keep's doc) out of the app through the system's share sheet, read granted to the app chosen (share-out). */
    async share(doc, name) { await req('share-out', { doc: id(doc, 'doc'), name: String(name ?? '') }); },
    /** A file that landed (its content URI) as a doc the page reads → { doc, name, size, mtime, url }. */
    async url(uri) { return desc(await req('big-url', { uri: String(uri) })); },
    /** RECORD_AUDIO asked at the first voice message → true; refused mic_permission. */
    async mic() { return (await req('mic')).granted === true; },
    /** The app's page in the system settings (a refused permission is allowed there). */
    async appSettings() { await bridge.request('app-settings', {}); },
  });
}

/** A call's audio routes (CallService.ROUTES), in the order the call screen shows them. */
export const ROUTES = Object.freeze(['earpiece', 'speaker', 'bluetooth', 'wired']);
/** The shell's route answer or event → { current, available, held } (unknown routes dropped). */
export const routeState = (r = {}) => ({ current: ROUTES.includes(r?.current) ? r.current : null,
  available: Array.isArray(r?.available) ? ROUTES.filter((x) => r.available.includes(x)) : [], held: r?.held === true });

/**
 * A call's audio in the shell (SigeloBridge "call", CallService.java): platform.calls as
 * apps/contact/page.mjs's hooks.calls takes it. A name is shown as given (at most NOTE_MAX characters).
 */
export function callAudio(bridge) {
  // At most NOTE_MAX UTF-16 units, as the shell counts them (a name of 64 emoji is 128): whole characters only.
  const name = (v) => { if (typeof v !== 'string' || v.length === 0) return 'Sigelo'; let s = ''; for (const ch of v) { if (s.length + ch.length > NOTE_MAX) break; s += ch; } return s; };
  return Object.freeze({
    /** The ring here: ringtone, vibration, a heads-up notification; off stops them. id (the call's, 32 hex): its full-screen intent,
     *  Answer and Decline ({ev:"call-action"}). → { busy }: another app's call, nothing rang. */
    async ring({ on, name: n, id } = {}) {
      const r = await bridge.request('call-ring', { on: on === true, ...(on === true && { name: name(n) }), ...(on === true && typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) && { call: id }) });
      return { busy: r?.busy === true };
    },
    /** The call's audio mode and its foreground service, on at Call or Accept, off at the end. */
    async audio({ on, name: n } = {}) { await bridge.request('call', { on: on === true, ...(on === true && { name: name(n) }) }); },
    async speaker(on) { await bridge.request('call-speaker', { on: on === true }); },
    /** The caller's ringback on the call's own route (a Bluetooth headset's once its link is up), or off. → { sound }: false, none can sound. */
    async ringback({ on } = {}) { const r = await bridge.request('call-ringback', { on: on === true }); return { sound: r?.sound === true }; },
    /** The call's audio to <to> (ROUTES), or the state only (no to) → { current, available, held }. */
    async route(to) {
      if (to !== undefined && to !== null && !ROUTES.includes(to)) throw new MsgError('call', `to: ${ROUTES.join(', ')}`);
      return routeState(await bridge.request('call-route', ROUTES.includes(to) ? { to } : {}));
    },
    /** A missed call's notification at once (the notify op, tag chat:<did>: the page's poll's own later one replaces it). */
    async missed({ did, name: n } = {}) {
      await bridge.request('notify', { tag: tagOf(`chat:${did}`), title: name(n), text: 'Missed call' });
    },
  });
}

/** The bridge as profile <id> uses it: every seal and open names that profile (its aliases, its blobs only). */
export const profileBridge = (bridge, profile) => Object.freeze({
  ...bridge, profile,
  seal: (bytes, o = {}) => bridge.seal(bytes, { ...o, profile }),
  open: (bytes, o = {}) => bridge.open(bytes, { ...o, profile }),
});

/** The bridge as computer <cid> of a profile uses it (computers.mjs): its blobs name that computer too (c1: as before). */
export const computerBridge = (bridge, computer) => (computer === 'c1' ? bridge : Object.freeze({
  ...bridge, computer,
  seal: (bytes, o = {}) => bridge.seal(bytes, { ...o, computer }),
  open: (bytes, o = {}) => bridge.open(bytes, { ...o, computer }),
}));

/** The carrier's fetch (platform-node.mjs nodeFetch's shape) and remote-client.mjs's, through the shell. */
export function bridgeFetch(bridge) {
  return async (url, { method = 'GET', body, signal, headers } = {}) => {
    if (signal?.aborted) throw signal.reason;
    const type = headers?.['Content-Type'] ?? headers?.['content-type'];
    const call = bridge.https(url, { method, body, type });
    const r = await (signal ? Promise.race([call, new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason ?? new Error('aborted')), { once: true }))]) : call);
    const h = new Map(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    return {
      status: r.status, type: 'basic',
      headers: { get: (k) => h.get(String(k).toLowerCase()) ?? null },
      body: { async *[Symbol.asyncIterator]() { if (r.body.length) yield r.body; }, cancel: async () => {} },
      text: async () => new TextDecoder().decode(r.body),
    };
  };
}

/**
 * MQTT through the shell: mqtts://host[:8883] is the TLS stream itself, wss://host[:443]/path the
 * WebSocket framing over it (ws-over-stream.mjs). MQTT.js's browser build takes either as its
 * WebSocket (createWebsocket). Nothing else: no plain MQTT, no ws://. Timers native (platform-web.mjs pageMqtt says why).
 */
export function bridgeMqtt(bridge, mqttLib) {
  const connect = mqttLib?.connect ?? mqttLib?.default?.connect;
  if (typeof connect !== 'function') throw new TypeError('mqtt: MQTT.js\'s browser build (mqtt.esm.js)');
  return (url, opts) => {
    const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, '');
    const { wsOptions, ...rest } = opts;
    let createWebsocket, at;
    if (u.protocol === 'mqtts:') {
      const port = Number(u.port || 8883);
      at = `wss://${u.host.includes(':') ? u.host : `${u.host}:${port}`}/`;
      createWebsocket = () => streamSocket(bridge.tls(host, port), { url });
    } else if (u.protocol === 'wss:') {
      at = url;
      createWebsocket = (_url, protocols) => wsOverStream(bridge.tls(host, Number(u.port || 443)), { url, protocols, maxPayload: wsOptions?.maxPayload });
    } else fail('connect', `${u.protocol}// is not carried by this app: mqtts:// or wss:// only`);
    return connect(at, { ...rest, forceNativeWebSocket: true, timerVariant: 'native', createWebsocket });
  };
}

/**
 * The proof of work: the Worker's search (platform-web.mjs workerPow), and nothing else. There is no
 * search in the page's own thread: @noble's Argon2id there, 64 MiB and ~5.5 s an evaluation, starved
 * the WebView until it dropped the relay and reloaded. A Worker that cannot run here fails the search
 * at once with NO_POW (permanent: the "Not connected" card says it); pow.engine() for Settings → About.
 */
export const androidPow = (inWorker = workerPow()) => inWorker;

/** The identity (and a restored keeper) sealed by the shell: AES-256-GCM under a key in AndroidKeyStore (FULL and keeper: unlocked by the user). */
export const keystoreSealer = (bridge) => Object.freeze({
  seal: (bytes, { full = false, kind = 'identity' } = {}) => bridge.seal(bytes, { kind, full }),
  open: (bytes, { kind = 'identity' } = {}) => bridge.open(bytes, { kind }),
});

/** The platform: webPlatform's files, flush, owner and proof of work; the shell's network and key. */
export async function androidPlatform({ bridge, mqtt, name = 'sigelo', indexedDB, locks, pow = androidPow(), env = {}, bigFetch } = {}) {
  if (!bridge) throw new TypeError('androidPlatform: a bridge (connectBridge)');
  const p = await webPlatform({ name, ...(indexedDB && { indexedDB }), ...(locks && { locks }), mqtt, pow, env, fetch: () => Promise.reject(new Error('fetch: through the shell')) });
  return Object.freeze({
    files: p.files, path: p.path, flush: p.flush, transact: p.transact, owner: p.owner, pow: p.pow, db: p.db,
    fetch: bridgeFetch(bridge),
    mqtt: bridgeMqtt(bridge, mqtt),
    transports: Object.freeze(['mqtts', 'wss']),
    // keepalive 240 s (carrier.mjs keepaliveOf): a hidden WebView runs its timers once a minute, so 60 s pings came late and
    // the relay dropped the session every few minutes while the app was minimised.
    env: Object.freeze({ ...p.env, transport: 'auto', keepalive: 240 }),
    sealer: keystoreSealer(bridge),
    // Big files: the bytes in the shell, this profile's. bigFetch: how ORIGIN/.big/<doc> is read (default the page's fetch,
    // which the WebView answers from the shell; a test's fake shell passes its own).
    big: bigFiles(bridge, bigFetch ? { fetch: bigFetch } : {}),
    // Calls: the ring, the call's audio mode, the speaker.
    calls: callAudio(bridge),
    get commits() { return p.commits; },
  });
}
