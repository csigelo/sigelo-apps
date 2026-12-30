<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# sigelo for Android

The page of `sigelo-agent ui` as an Android app: a WebView around [apps/web](../web/README.md) and a
small bridge in Java for what a page cannot do. No AndroidX, no dependency but the platform; minSdk 28
(Android 9), targetSdk 36. No action bar: the page's own top bar is the
top, the status and navigation bars take its background (Android 15+: edge to edge, the page padded clear of
the bars, the cutout and the keyboard); Reload is in Settings → About. Back is predictive from Android 13: the
system's (its animation to the home screen) only where the page would leave the app, the page's everywhere else
(docs/PLAY.md "Predictive back").

## The first run

The mock's screens (`apps/web/welcome.mjs`, shared with the GTK phone app), one decision each; Back goes
one screen back (one history entry per screen; the system Back follows it and leaves the app only from the
first screen). The form, this phone or a computer, is set only when a path commits.

- **Create my identity:** Name this phone, then Keep it safe. *Write down 25 words:* drawn on the phone
  (the system's randomness, a canonical Monero seed), shown once, numbered 1 to 25; that screen blocks
  screenshots (`FLAG_SECURE`), ignores Back and has one way on, "I wrote them down"; copy on the test
  network only (marked sensitive, emptied after 60 s). Three words asked back by number; wrong goes back
  to the words. *Set a password:* the words are kept on the phone under it, never shown (Settings →
  Backup and recovery shows them after the screen lock and the password). Either way the identity and K_1
  are made as a restore makes them, sealed under the FULL key, this phone holding the seat. Then Lock (the
  screen lock once) and You're set (the four words).
- **I have an invite code:** the code first, then the name and Keep it safe; the app pairs with it once open.
- **Restore from 25 words:** one screen: the words checked as you type (count, word list, checksum;
  pasting allowed, the clipboard cleared after it, screenshots blocked), the month they were made, and
  "Is this identity already in use on another device?" (main or spare). Sealed under the FULL key; the
  words are kept nowhere. A spare waits until "Make this phone the main one".
- **Use my computer instead:** the phone drives a computer's `sigelo-agent ui --remote`: scan its QR or
  type its code, compare four words. The phone holds no account key, only that computer's control.
- **Advanced:** import the SAFE file `sigelo-agent device scan` wrote for this phone.

The relay is configurable: relay.sigelo.ai by default, set when importing and under Me (codes
name it; a 12-character code always names its own relay).

## Profiles

Up to 8 profiles, each an identity (or a computer's page) with its own storage and keystore keys.
An install of before becomes Profile 1 as it is (nothing resealed). With more
than one, the app starts on a picker (name, four words, what it holds), then the lock. Me → Profiles:
switch (the lock once; the new profile asks nothing more), rename, add (its first run, with "Back to my
profiles"), remove: a profile holding an identity needs "I have the 25 words" ticked and its name typed,
then the lock; its storage and its keystore keys are erased (a computer keeps the pairing until revoked
there: `ui --revoke-control <name>`). Only the profile in use connects. The menu's former form switch,
which erased everything, is gone.

A remote profile holds up to 8 computers, one in use. Me → Connect → Computers: switch (the lock
once), add (the pairing screens: code or scan), forget (the lock; its control key goes from this phone; revoke it on
the computer: `ui --revoke-control <name>`). A computer serving another identity is refused `other_operator`. Each
computer's text or control identity is sealed under the profile's keys, a blob naming that computer (version 2,
`<profile>:<computer>`); the first keeps its blob of before.

## What the keystore holds

Three AES-256-GCM keys per profile made in AndroidKeyStore, which never leave it (Profile 1: the names
below, blobs of version 1 as before; profile `<id>`: `sigelo-<id>-identity`, `-identity-full`, `-control`, blobs of
version 2 naming it, the AAD naming kind and profile, so no blob opens in another profile):

| Key | Seals |
|---|---|
| `sigelo-identity` | the SAFE identity file |
| `sigelo-identity-full` | the FULL identity file and, after a restore from seed, the keeper root and the kept words (kind `words`, already encrypted under the words password), each its own AAD; usable 5 minutes after you confirm the screen lock (no screen lock, no FULL) |
| `sigelo-control` | a computer's `SIGELO:UI:` text |

## The lock

With a screen lock set, the app asks it at each start and at a return after 1, 5, 15 or 60 minutes away
(Settings → Lock; 1 by default), or at neither when the lock is off. The page stays hidden until it is
confirmed; not confirmed, the app goes to the background, locked. Turning it off or lengthening it asks the
screen lock first. Whether it is on or off, the screen lock is asked before the 25 words are shown, at a
profile switch and before a payment above the pay limit (not again within a minute of the last
confirmation, except that payment). The FULL key's 5 minutes stay the inner guard.

The prompt is the platform's BiometricPrompt (Android 10 and later): the screen lock, or a fingerprint or face the phone
counts as strong, which is what the FULL key takes (a weak one opens no keystore key). Where it cannot ask (Android 9,
nothing it accepts), the older confirm screen. Another app's call (a phone call, another voice app) changes nothing:
the lock asks as usual and the whole app works during it. A Sigelo call never opens the locked app by itself: while it
rings or lasts, the page shows the call screen and a locked screen under it ("Sigelo is locked", who the call is with,
ringing or how long, **Unlock**, **Back to the call**); the other screens and the tab bar are refused, Back goes to the
home screen. The lock does not pop up over the call by itself; a tap on Unlock asks it at once, the call untouched, and
then the whole app shows with the call bar. Not confirmed, or closed by the phone, the screen says so with Try again;
otherwise the lock is asked once the call ends. Over the lock screen for a ring, the same holds while the phone stays
locked, whether the app lock is on or off; Unlock then asks the phone to unlock first. A start whose lock was not confirmed leaves the page waiting, not broken: its card says so with Try again, and
it tries again by itself when the app is back in front (apps/web/boot.mjs).

## Notifications

A new message, a group's message or a payment request: a system notification with the sender's, the
group's or the agent's name and a generic line ("New message"); the message's text only with Settings → "Show message
text in notifications" (off by default). On the lock screen only "sigelo" and "New message". One channel, "Messages and payment requests". A tap opens that
chat, group or request. Android 13 and later ask the permission when the page first asks. The channel turned off in
Android's settings counts as notifications off (the page's card, Settings → Notifications' row; nothing is dropped in silence);
set to silent there, the row says "Notifications are silent" and its tap opens that channel's own page.

While the app is minimised its page runs on, hidden: Chromium runs a hidden page's timers once a minute after five
minutes, so the relay session's keepalive is 240 s on the phone (carrier.mjs keepaliveOf; 60 s came late and the relay
dropped the session every few minutes). Relay data of more than a ping holds a 10 s partial wake lock (SigeloBridge
holdForData), so under Doze the page opens the message and posts its notification before the phone sleeps again.

### The page's lifecycle

What the shell tells the page, and what the page does with it:

| Moment | Shell (MainActivity, SigeloBridge) | Page |
|---|---|---|
| onResume | `web.onResume()` (visible again), then `{ev:"foreground", on:true}` | the chat on the screen is read now (read mark, seen receipt) and its notification removed; the list of what is unread goes to the shell (`notify {keep}`) |
| onPause (Home, Back, another app, the small window) | `{ev:"foreground", on:false}` first, then `web.onPause()` (not in picture in picture: the video plays) | nothing on its screen counts as seen: a message for the open chat raises its notification and is not read until the app is back |
| a new page (start, reload) | `{ev:"foreground", on}` at once on its port | the same rule from the first look |
| the end of Doze, a new default network | `{ev:"nudge", probe:true}` | the carrier checks a session it believes up (a SUBSCRIBE answered within 5 s, carrier.mjs `WAKE_PROBE_MS`), else cuts it and dials again |
| a push wake | a 30 s partial wake lock (UnifiedPush.hold), then `{ev:"wake"}` | the same check, and the login at once; the message's notification follows its arrival |
| the 15 min alarm (Stay connected) | `{ev:"nudge"}` | a relay that is down is tried, with the backoff |
| the app locked during a Sigelo ring or call (never another app's call), or the app over the lock screen for a ring | `{ev:"call-only", on}` at each change and to each new port; Back goes to the home screen; `{op:"unlock", app:true}` (the Unlock tap) asks the lock at once and ends it once confirmed | only the call screen and the locked call screen (Unlock, Back to the call); every other screen, the tab bar, a notification's tap refused (`data-call-only`) |

The page counts as seen only when it is visible (`document.hidden` false), in front (the last `foreground` said true, or
none said) and unlocked. A notification is removed when its chat is opened, and when what it told is read anywhere: a chat
unread at the last look and not now (read here, in a chat opened before, or on another device), and, at the first look and
each return to the front, every one of ours not in the unread list (`notify {keep, before}`: chat: and group: tags only,
posted before the state the page judged by; pay: never), with "New activity" when nothing is unread.

The sealed files are in the app's private storage, with the contacts, ratchets and history. The seed
is opened at start and lives in the app's memory while it runs. Nothing is in a backup or moved to a
new phone. THREAT-MODEL §3.12 says what this does not defend.

## Stay connected

*Since v0.1.21 no longer a choice in Settings: Built in push (below) keeps the process instead; this service
still runs the push app's wake window.* Stay connected (off by default; one setting for the phone): the app keeps
its relay connection while minimised, so messages arrive and a call can ring. StayConnected.java is a
foreground service of type `specialUse` that owns no socket: the connection is the page's (the carrier
in the WebView, its TLS stream in SigeloBridge), and the service keeps that process at foreground
priority. It starts as the app leaves the screen (onPause) and shows one silent notification,
"sigelo · connected" (channel "Connection", low importance); a tap opens the app. Back on the first
screen minimises the app instead of closing it. Removed from the recent apps, the page ends and the
service with it (`stopWithTask`); it is not started at boot, since without the page there is nothing
to keep. No wake lock. An inexact alarm every 15 minutes (`setAndAllowWhileIdle`), the end of Doze and a new default network
send the page `{ev:"nudge"}`: the carrier dials at once, past its backoff, when it is down.

Asks: turning the switch on asks what is missing, one at a time, each after one line why: notifications,
then the battery exemption (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`); never at a start. A refusal
is never final: Settings shows a row that says what it costs, and its tap asks again, or once Android
stops asking (two refusals), opens the app's page in the system's settings. Notifications denied, the
service runs all the same; Android 13+ then shows its notice only in the quick settings' list of
active apps. Not yet measured on a phone: the battery cost, Doze, vendor task killers.

## Push (Built in, or UnifiedPush)

Settings → Notifications chooses the push mode for the phone: Built in (the default), Push app, or Off. Stay
connected (above) is no longer a choice: Built in keeps the process the same way, and a phone that had it on
starts in Built in (Push → Push app, Off stays Off).

**Built in** (PushClient.java, Ntfy.java): the app holds one HTTPS stream itself, the ntfy JSON
stream of its own topic on `push.sigelo.ai` (`up` + 12 random `[A-Za-z0-9]`, the length ntfy takes as UnifiedPush),
in a foreground service of type `specialUse` that survives a swipe-away (`stopWithTask` false, `START_STICKY`, a 1 s
restart alarm at `onTaskRemoved`) and starts at boot and after an update (`PushClient$Boot`, `RECEIVE_BOOT_COMPLETED`).
One notification, "Sigelo · ready for messages" (the Connection channel, low importance). The endpoint
`https://push.sigelo.ai/<topic>?up=1` goes to the page and the relay only after the stream's first `open` (ntfy
refuses a publish with no subscriber, 507). A message that opens to the wake is handled as below, with a 30 s wake
lock; `since` the last message id, so wakes sent while offline come at the next connect (12 h cache). Reconnects:
5, 10, 15, 20, 30, 45, 60, 120 s (the ntfy app's table), at once on a new network; 90 s read timeout. Choosing Built
in asks for notifications, then once for the battery exemption, each after one line why; with Built in the
mode, the first run asks for the exemption once too (refused: Settings' row only). Force-stopped: nothing
until the app is opened again.

**Push app** hands the connection to the user's UnifiedPush app (a "distributor": ntfy from F-Droid,
NextPush, Sunup, Conversations), which holds one for all its apps; ntfy users without a server of their own
set it to `push.sigelo.ai` (relay/deploy/ntfy/README.md). UnifiedPush.java is the connector, written against
the spec (AND_3) without the library (no Kotlin, no Tink, no AndroidX): it finds the distributors (receivers
of `org.unifiedpush.android.distributor.REGISTER`, the manifest's `<queries>`), registers with a random
token, takes NEW_ENDPOINT, REGISTRATION_FAILED, UNREGISTERED, TEMP_UNAVAILABLE and MESSAGE only when they name
that token, acknowledges each message, and offers RAISE_TO_FOREGROUND (UnifiedPush$Raise). WebPush.java opens
RFC 8291 messages with platform crypto; its P-256 key and auth secret are sealed under the keystore key
`sigelo-push` (no user authentication: a wake opens while the phone is locked) and erased when push is
turned off. The page gives the endpoint and keys to its carrier, which registers them at its relay
(`sigelo-push/0`); the relay sends a 32-byte encrypted wake when mail waits and no session is open.

A wake that opens to the relay's 32 bytes: with the page alive (minimised, its process kept), StayConnected
runs for 60 s (the wake window) and the page's carrier logs in at once and fetches; its own notifications
follow, with names. With no page (swiped away, or not opened since the phone started), one notification,
"sigelo · New activity", no name, no count; a tap opens the app, which fetches. A call rings only once the
app is open. No push app installed: Settings says so, with what to install, and offers Built in. Not
yet measured on a phone: the delay of a wake, a distributor's own battery cost.

Choices left open by the push design: the wake's 32 bytes are `"sigelo-push/0 wake"` and zeros, compared after
opening; the relay always sends VAPID (RFC 8292) and the connector gives no VAPID key at REGISTER (optional in AND_3);
the registration rides the MQTT session (`$sigelo/push`, offered by GET /challenge), sealed at rest under a key file
beside the relay's database, 90 days; one wake per gap, a later one at least 5 s after the last (held, not dropped), and one more 15
minutes after it while the phone stays away (its "New activity" dismissed, or the wake lost); a reader whose connection closes with
mail still queued for it (written to a dead socket) is woken at that close.
One registration per phone, given to the relay of each profile that runs: an inactive profile's mail wakes the
phone, which fetches for the active profile only (as without push). Departure from the design: Stay connected keeps
the process, not the WebView, so a wake with no page alive cannot open the identity and fetch in the background; it
shows "New activity" and the app fetches when opened. With Built in, the receiver (below) now fetches in the background.

### The receiver (Receiver.java, apps/web/receiver.mjs)

With Built in, Chromium's freeze of a hidden page (a minute after Home, design/push.md §7) is answered by a second page:
20 s after the activity leaves the screen, the push service's process makes a WebView that is never attached to a window
(Chromium never freezes it) and loads `index.html?receiver=1`, the carrier alone. The activity's page logs out first (its
router stopped, its writes committed, its identity's bytes handed over for a key under the screen lock); the receiver logs in
as this device, notifies each message with its sender's name and its text (or Photo, Voice message, File; a chat's quiet or
off level and "Alert me about" honoured; tag `chat:<did>` or `chat:<did>#<topic>`), and rings a call through CallService with
the caller's name, keeping the ring in storage. Back in the app, the receiver logs out within 5 s (else it is destroyed), the
activity's page reads its storage anew and logs in, its Line picks up a kept ring within the caller's 45 s. The ring is
full screen on a locked phone (USE_FULL_SCREEN_INTENT; refused on Android 14+: a heads-up) with Answer (the page accepts the
call as soon as it rings there, no second tap) and Decline (`end declined` to the caller). One login per device
at a time: the identity's Web Lock, held by whichever page writes, and the handoff's state machine (`receiver` op,
`{ev:"handoff"}` events; design/push.md §8 has the sequence). A call or a stuck page keeps the activity's page (it is parked
after 15 s if stuck). Not with Push app or Off; a FULL identity after a reboot waits for the app to be opened once.
Settings → Notifications → Check shows the receiver, its last handoff and message, and tests it.

## The bridge (SigeloBridge.java)

The page sees one object, `SigeloShell` (`info()`, `connect()`), and gets a message port for this
origin only. Over it, `sigelo-bridge/0` (listed in `apps/web/platform-android.mjs`):

- `https`: an HTTP request; `https://` to any host, `http://` only to a private IPv4 address (a
  computer on the LAN, every call sealed in the page). No Origin, no cookie, no redirect followed.
- `tls`: a TLS stream (the system's certificate authorities, the host name checked). MQTT on 8883
  is the stream itself; on 443 the page frames WebSocket over it (`apps/web/ws-over-stream.mjs`).
  The relay refuses requests from web pages; these are not.
- `seal`, `open`: the keystore above (kinds `identity`, `keeper`, `words`, `control`; `profile`, p1 when none). `forget-profile`:
  a profile's three keys deleted (its removal). `mode`: the active profile's form; `wiped`: an older version's switch.
- `secure`: `FLAG_SECURE` on the window while a secret screen is up (the list: `apps/agent/UI-API.md` "Secret screens";
  no screenshot, no recents thumbnail; from API 33 `setRecentsScreenshotEnabled(false)` too), off after; with `door` (a new identity's words) the system Back does nothing meanwhile.
  `clip-clear`: the clipboard emptied after the 25 words were pasted. `share`: the system's share
  sheet with a ready-to-send message (a code, until when, the instructions link). `clip-copy`: stagenet words on
  the clipboard, marked sensitive (no preview), emptied by the shell after 60 s.
- `unlock` (the screen lock; `force` skips the minute's window), `lock` (the lock's settings, kept by the shell),
  `notify` (show, cancel, ask the permission); the shell's event `{ev:"open", tag}` when a notification is tapped.
- Big files (`BigFiles.java`): `big-pick` (the system's document picker, the read grant
  kept), `big-photo` (the system's camera into the app's private files, `files/photos`, through `PhotoProvider`, not exported; CAMERA asked
  at the first photo; location tags removed unless kept), `big-hash`, `big-stat`, `big-picture` (decoded at most 2048 px long;
  over 100 megapixels by its header, or out of memory, refused `picture_large`, never a crash); the page reads a file by range
  at `/.big/<doc>` (409 once it changed); `big-write` / `big-flush` / `big-digest` / `big-drop` a partial in
  private storage; `big-keep` keeps a file received, whole and checked, as the app's own (`files/photos`, a doc: the
  chat's copy, never Downloads); `big-land` (only the operator's Save to Downloads, Save to gallery or a backup) moves a
  partial into Downloads, or with `gallery` (a photo or a video) into Pictures or Movies (MediaStore, pending until whole;
  Android 9 asks the storage permission); `big-open`; `big-awake` keeps the screen on while a transfer moves; `big-forget` lets a doc go (a file
  kept here deleted, a picked file's read grant released). At a start, files left in the old `cache/photos` move to
  `files/photos`, a copy kept to open or share a received file is deleted after a day, a file no doc names after an hour.
- Picture in picture (the page's video player; the manifest's `supportsPictureInPicture`, `configChanges` keeping the page across the
  resize): `pip` says while a video may go small (ready, no call live or ringing) and its size, `pip-rect` where its picture sits.
  Home shrinks the app to the video's aspect from that rect (`onUserLeaveHint`; Android 12+ `setAutoEnterEnabled` while it
  plays, seamless resize off); never with a call's audio on or the lock up. One action, Pause or Play: an immutable broadcast to
  this package, received unexported, told to the page as `{ev:"pip-action"}`; `{ev:"pip", on}` in and out; dismissed: `close`.
  The WebView is not paused in the small window; back to full screen after the lock's minutes asks the screen lock.
- Music and voice messages (`MediaPlayback.java`; the page's player, apps/agent/UI-API.md "Music"): `media {state, kind, title,
  artist?, duration?, position?}` at each change (playing, paused, stopped; music or voice; never the chat's name). The shell
  holds a `MediaSession` (headset and Bluetooth buttons, the lock screen), a media-style notification (channel "Music and
  voice messages", low importance: Previous, Play or Pause, Next, Stop; a voice message: Play or Pause, Stop; off the lock
  screen's text: "Sigelo" and Music or Voice message), the audio focus, and a foreground service of type `mediaPlayback` only
  while it plays, so it plays on minimised with push off; paused, the notification stays (swiped away: stop); stopped, a
  reload or the app closed: all gone. Its buttons, the session's, a headset unplugged and the focus come back as
  `{ev:"media-action", action, position?}` (play, pause, previous, next, stop, seek); the page runs its Media Session handlers.
  Focus: lost → pause; lost for a while (a call) → pause, then play again; a duck: Android ducks music, a voice message pauses.
  A call takes precedence: its own focus (CallService, unchanged) pauses the player, and none is asked here while the audio
  mode is not normal. If the WebView holds a focus of its own for the same sound, the shell gives its own back once and
  leaves focus to it. Platform classes only (`android.media.session`, `Notification.MediaStyle`), no AndroidX.
- Share into sigelo (0.1.20): a share target (`ACTION_SEND`: text, pictures, any file; no new permission). The shell holds one share,
  the latest winning, and tells the page `{ev:"share"}` (behind the lock); `share-take` makes a file a doc of the profile, sent as a
  picked one is; `share-drop`. A `file://` or this app's own URI is refused.

The page comes from the APK at `https://appassets.androidplatform.net/` (served by the app, never
fetched); nothing else loads, links open in the browser. JavaScript on, file access off, mixed content
never. The camera: asked at the first scan, for this origin and video only. A file input opens the
system picker. Permissions: INTERNET, CAMERA, RECORD_AUDIO (asked at the first voice message or call), POST_NOTIFICATIONS,
and WRITE_EXTERNAL_STORAGE on Android 9 only (Downloads; later versions need none); without a prompt, Stay connected's
FOREGROUND_SERVICE, FOREGROUND_SERVICE_SPECIAL_USE and REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, and a call's
FOREGROUND_SERVICE_MICROPHONE (the microphone kept with the screen locked), MODIFY_AUDIO_SETTINGS (earpiece, speaker, a headset),
WAKE_LOCK (the proximity screen-off at the ear), VIBRATE (the ring), ACCESS_NETWORK_STATE (Wi-Fi to mobile data
restarts the call's path), music's FOREGROUND_SERVICE_MEDIA_PLAYBACK (Android 14+; its media notification needs no
POST_NOTIFICATIONS on 13+) and, on Android 9 to 11 only, BLUETOOTH (a call on a Bluetooth headset; 12+ needs no
Bluetooth permission). One provider, not exported: the photo a camera app writes.

## Build (on CI)

`.github/workflows/android.yml` (ubuntu-24.04, JDK 21 as F-Droid's build server, the image's Android SDK) runs on pushes and
pull requests touching `apps/` and its sources, and by hand (Actions, android, Run workflow). It runs
the page's tests, copies the page in, checks the project, then builds:

- `sigelo-<commit>-release-unsigned.apk`: for the operator to sign offline (release/apk-ceremony.md);
- `sigelo-<commit>-debug.apk`: signed with a key made in that run and thrown away;
- `SHA256SUMS`.

The artifact `sigelo-android` holds them for 30 days. No secret is used. Gradle 8.11.1 comes from the
wrapper, pinned by the distribution's SHA-256; the wrapper jar is Gradle's (validated in the run);
the Android Gradle Plugin is pinned to 8.9.3 (the first for API 36 is 8.9.1).

F-Droid: not submitted yet; [FDROID.md](FDROID.md) has the readiness, the draft recipe and the
store listing (`app/fastlane/`, its icon drawn by `icon.mjs`).

On a computer with JDK 21 and the Android SDK, the same (another JDK major gives other bytes):

```
cd ts && npm ci && npx tsc && cd ../apps/contact && npm ci && cd ../..
node apps/android/assets.mjs              # the page into app/src/main/assets/web/
cd apps/android && ./gradlew assembleDebug
```

## Install the debug APK

Download the artifact, check the APK against `SHA256SUMS` and the run's log, then
`adb install sigelo-<commit>-debug.apk`, or open the file on the phone (allow installs from that app
when Android asks). A debug APK says nothing about who built it: use it to try the app. Each run's
key differs, so a newer debug APK installs only after the older one is uninstalled (which erases
what it held).

## Checks here (no SDK)

```
node apps/android/check.mjs     # → ALL PASS (n)
node apps/android/assets.mjs --check
node apps/web/test-shell.mjs    # the page side over a fake shell in Node
```

`node apps/android/test-push.mjs` runs WebPush.java's RFC 8291 vectors and Ntfy.java's tests (topic, endpoint, the stream's lines, the wake as ntfy carries it, the retry table) on a desktop JDK (`SIGELO_JDK` or `JAVA_HOME`; SKIP without one).

`check.mjs`: the manifest and resources (well-formed, fourteen permissions (storage up to Android 9), one provider not exported, the push receivers and services, no backup, references, the
icon as `assets/brand/app-icon.svg`), Gradle (versions, no dependency), the wrapper by SHA-256, the Java (the
bridge's operations as the page sends them, the WebView's settings, every asset type served, the lock,
notifications and their open event), the version (build.gradle's = `apps/agent/package.json`'s, shipped as
`vendor/package.json`), the F-Droid recipe's steps walked over the tree, the
workflow (actions pinned by SHA, no secret; strict YAML where PyYAML is). With
`SIGELO_ANDROID_JAR=<a platform's android.jar>` and a JDK, it also compiles the Java against it
(platform 35 clean; 28, the minSdk, only behind SDK_INT checks). Where `java` runs a source file (JDK 11+), it
runs the bridge's own keystore methods (seal, open, aliases, forget-profile) on the profiles' cases with a software
key store. Resources link, lint runs and the
app runs only where the SDK is: on CI, and on a phone.
