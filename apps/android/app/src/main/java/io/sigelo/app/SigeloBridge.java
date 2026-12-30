// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.PowerManager;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.security.keystore.UserNotAuthenticatedException;
import android.service.notification.StatusBarNotification;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.MalformedURLException;
import java.net.Proxy;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * What the page asks of the phone (apps/android/README.md), protocol sigelo-bridge/0, the page's
 * side in apps/web/platform-android.mjs (its header lists the messages; test-shell.mjs runs the same
 * protocol in Node). The page sees one object, SigeloShell: info() and connect(); connect() posts a
 * WebMessagePort to this origin only, and every request goes over it as JSON text, bytes as base64.
 *
 *   https  an HTTP request: https:// to any host, http:// only to a private IPv4 address (a computer's
 *          `ui --remote` on the LAN, sealed in the page). No proxy, no redirect followed, no cookie,
 *          no Origin; the body read up to 1 MiB.
 *   tls    a TLS stream to host:port (the relay's MQTT on 8883, its WebSocket on 443): the system's
 *          certificate authorities, the host name checked; then data both ways until either closes.
 *   seal / open   AES-256-GCM under a key made in AndroidKeyStore that never leaves it: the identity
 *          (SAFE; FULL under a key that needs the screen lock, valid 5 minutes), the keeper root of a
 *          restore from seed (under the FULL key, its own AAD), the kept words (kind "words": the 25 words
 *          already encrypted under the words password, apps/web/words.mjs; the FULL key, its own AAD) or a
 *          computer's text. Per profile
 *          (apps/web/profiles.mjs): p1 under the three aliases of before, blob
 *          version 1 as before (nothing resealed at the upgrade); another profile under its own three
 *          aliases, blob version 2 naming it, the AAD naming kind and profile: no blob opens elsewhere.
 *          Several computers in a profile: one blob each under the profile's aliases,
 *          the first as above, another version 2 naming profile and computer, its AAD too.
 *   forget-profile  a profile's three aliases deleted (its removal: whatever copy of its blobs is left
 *          never opens again).
 *   mode / wiped  the active profile's form, set once its first run commits (it turns the app lock on);
 *          wiped: the page cleared its storage after a switch of an older version (wipe).
 *   secure        FLAG_SECURE on the window while a secret screen is up (the list: UI-API.md "Secret
 *          screens"; no screenshot, no recents thumbnail, no screen recording); off again after. door: while on, the system
 *          Back does nothing (a new identity's words: the review screen's one button is the only way on).
 *   back          root: would Back leave the app from here (the page says so at each change); true lets the system's
 *          predictive Back take over (its animation to the home screen), false keeps it the page's (MainActivity.syncBack).
 *   clip-clear    the system clipboard emptied (the page asks after the words were pasted).
 *   share         the system's share sheet (ACTION_SEND, text/plain) with a message the page wrote: a code and how to use it.
 *   bars          the status and navigation bars (and the window behind the page) in the page's background,
 *          #rrggbb: dark icons on a light colour, light ones on a dark colour (MainActivity.bars; no action bar).
 *   reload        the page loaded again from its start (MainActivity.reload): Settings → About's "Reload the app".
 *   clip-copy     text on the clipboard marked sensitive (no preview; stagenet words only), emptied
 *          after `clear` seconds (1 to 300) unless something else was copied since.
 *   copy          a message's text on the clipboard as the user copied it (the page's Copy where the WebView refuses its own
 *          clipboard): plain, not marked sensitive, never emptied; 1 to SHARE_OUT_MAX characters, else refused "clip".
 *   unlock        the screen lock, before a screen that shows or spends the identity (MainActivity.unlock:
 *          not again within a minute of the last confirmation unless force, a payment above the pay limit;
 *          none set on the phone: ok). The prompt waits while a call is live or the app is in the small window, then
 *          answers ok or cancelled as before.
 *   lock          the app lock's settings, kept here (SharedPreferences "lock_on", default true; "lock_after",
 *          minutes, 1, 5, 15 or 60, default 1): MainActivity asks the screen lock at a start and at a return
 *          after that long away, or not at all when off. A weaker setting asks the screen lock first. The
 *          answer names them and secure (the phone has a screen lock).
 *   notify        a system notification on one channel ("messages_high", channel()): the title and text the page gives (a name
 *          and a generic line; a message's text only with "Show message text in notifications" on), the lock screen's public version only "sigelo" and
 *          "New message"; the tag (chat:, group: or pay:, TAG) is its notification tag and id, and comes back
 *          when it is tapped. cancel: removed. ask: POST_NOTIFICATIONS asked (Android 13+) → granted. wake: the push
 *          wake's "New activity" (UnifiedPush.newActivity), for a wake the page cannot tell is its own profile's.
 *          Not allowed: refused "notify_permission".
 *   big-pick, big-photo, big-hash, big-stat, big-write, big-flush, big-digest, big-drop, big-free, big-land, big-open,
 *   big-awake, big-forget   big files (BigFiles: the system's picker and camera, ranges read from the file itself, partials
 *          written at offsets, Downloads; a doc let go, its file of ours deleted). Every one names its profile.
 *   stay          Stay connected (StayConnected): {on?, battery?, notifications?} → {on, exempt, asked, notify, notifyAsked,
 *          notifyBlocked, notifyQuiet}; on kept for the phone (default true), the foreground service follows; battery and notifications
 *          ask the system at each tap while Android still shows its prompt, then open the app's page in its settings (the messages
 *          channel's own page when that channel is off or silent: notifyQuiet). Its event, no id: {ev:"nudge"} (its alarm, the end of Doze): the page's carrier
 *          reconnects when down.
 *   push          Push (UnifiedPush.java, PushClient.java): {mode?: builtin | app | off, distributor?} → {mode, on,
 *          state (off | none | pick | registering | ok | failed | unregistered | unavailable), reason, distributors: [{id,
 *          name}], distributor, endpoint, p256dh, auth}; builtin is PushClient's stream to push.sigelo.ai, app the user's
 *          push app; anything else refused "push". Its events, no id: {ev:"push", …the same} when the push app or PushClient
 *          says something new, {ev:"wake"} at a push wake: the page's carrier logs in at once (carrier.wake({now: true})).
 *   page          the page's own state: {frozen?: boolean} its document's freeze or resume (Chromium freezes a hidden page after
 *          a minute, five before M143: a push wake then shows here at once), {woke?: true} it took a push wake (else shown
 *          here after WAKE_ACK_MS; with {blocked: true}: only a blocked contact's envelope came, nothing shown), {ring?: boolean} this device rings for calls, {relays?: [https bases]} where a wake shown
 *          here is answered (UnifiedPush.answer). Refused "page".
 *   notify-check  Settings → Notifications → Check (NotifyCheck): {test?: true, relay?: true} → what Android and the push paths say,
 *          the last wake and where it went, the page's freezes, the tests (a native notification in 30 s; the relay's test wake).
 *   big-keep, big-url, mic, app-settings   voice messages (BigFiles): a recording kept as a file to send, a landed one
 *          to play, RECORD_AUDIO asked at the first (refused mic_permission, remembered), the app's settings page.
 *   call, call-speaker, call-ring   a voice call's audio (CallService: the foreground service of type microphone and its
 *          ongoing-call notification, audio mode, focus, earpiece or speaker, the proximity lock; the ring of a call coming
 *          while the app runs); {on, name?}, booleans only, a name of 1 to NOTE_MAX characters. Its event, no id:
 *          {ev:"hangup"} (the notification's Hang up): the page ends the live call; {ev:"network"} (the default network changed
 *          during a call): the caller restarts ICE. {ev:"network"} also from MainActivity at every change or loss of the
 *          default network (and to the receiver's page): the page pings its relay session and goes on with paused transfers.
 *   The shell's own event, no id: {ev:"open", tag} when one of our notifications is tapped (MainActivity
 *          onNewIntent; at a start by the tap, kept until the page's port is open, then posted once).
 *   pip, pip-rect   picture in picture for the page's player (MainActivity.pip): {on, playing?, w?, h?, enter?} → {supported}: on
 *          while a video is ready there and no call is live or ringing (playing: its action and Android 12+'s auto-enter; w and h
 *          its size, 1 to PIP_MAX; enter: small now); {x, y, w, h} the picture's rect in CSS px. Refused "pip" (a size out of
 *          range). Its events, no id: {ev:"pip", on} into or out of the small window; {ev:"pip-action", action} its Play or
 *          Pause (play | pause), or close when it was dismissed.
 *   media         music or a voice message playing in the page (MediaPlayback): {state: playing | paused | stopped, kind: music |
 *          voice, title (1 to MediaPlayback.TEXT_MAX characters), artist?, duration?, position? (seconds, 0 to SECONDS_MAX)};
 *          stopped needs nothing else. The session (headset, lock screen), the media notification, the focus and the
 *          foreground service of type mediaPlayback while it plays. Refused "media". Its event, no id: {ev:"media-action",
 *          action, position?} (play | pause | previous | next | stop | seek): the page runs its own Media Session handlers.
 *   share-take, share-drop   share into sigelo (MainActivity's ACTION_SEND, shared below): one share held here, a second
 *          replacing it, told to the page as {ev:"share", text} or {ev:"share", name, type, size} (at once, and again to each
 *          new port while it is held), or {ev:"share", error:{check, message}} when refused here (a file:// or this app's own
 *          URI, a text over SHARE_TEXT_MAX, a file unreadable, over HeldShare.MAX or without room for its copy). A file is told once
 *          its copy (HeldShare, made as the intent arrived) is whole. share-take {profile} → {text} | as big-pick plus type
 *          (the copy a doc of that profile, BigFiles.held: sent as a photo taken is); the share is gone from here then.
 *          share-drop: gone, its copy deleted (the page's Cancel). Nothing shared: refused "share".
 *   receiver    the receiver and its handoff (Receiver.java; design/push.md §8): the activity's page {allow}, {start, profile,
 *          identity?, gen?}, {stop} (answered once no receiver runs), {test}, {} (the state); the receiver's page {hello}, {up, why?},
 *          {down}, {took}, {released}. Its event, no id: {ev:"handoff", to: "receiver" | "main", gen?} (gen: to "receiver" only, the
 *          handoff's generation; a start naming another is refused as stale). Refused "receiver".
 *   The receiver's page (Receiver.java) has a bridge of its own, made with no activity: only RECEIVER_OPS reach it (the network,
 *          the keystore without the screen lock, notifications, the ring, page, receiver); anything else is refused "receiver".
 *   share-out   the reverse (the page's Share… on a message): {text} (1 to SHARE_OUT_MAX characters) or {profile, doc, name}
 *          (a file big-keep kept) through the system's share sheet; a file as its PhotoProvider URI, read granted to the app
 *          chosen only. Refused "share" (a bad text, a doc not kept here), "file" (unknown doc), "open" (no app takes it).
 */
public final class SigeloBridge {
    static final String SHELL = "sigelo-shell/0", PORT_MESSAGE = "sigelo-bridge/0";
    private static final String KEYSTORE = "AndroidKeyStore", CLIP_LABEL = "sigelo stagenet words", COPY_LABEL = "sigelo";
    // Aliases by the byte that starts a sealed blob after its version: 0 SAFE identity, 1 FULL identity, 2 a computer's text.
    // Profile p1 keeps these; profile <id> has "sigelo-<id>" + the suffix of the same index.
    private static final String[] ALIASES = {"sigelo-identity", "sigelo-identity-full", "sigelo-control"};
    private static final String[] SUFFIXES = {"-identity", "-identity-full", "-control"};
    private static final String P1 = "p1";
    private static final Pattern PROFILE = Pattern.compile("^p[1-9][0-9]{0,2}$");
    private static final String C1 = "c1";
    private static final Pattern COMPUTER = Pattern.compile("^c[1-9][0-9]{0,2}$");
    private static final int HTTP_MAX = 1 << 20, CHUNK = 16384, TIMEOUT_MS = 20000, MAX_STREAMS = 16, AUTH_SECONDS = 300;
    private static final Pattern IPV4 = Pattern.compile("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$");
    private static final Pattern HOSTNAME = Pattern.compile("^[A-Za-z0-9.-]{1,253}$");
    /** A relay's HTTP base the page names for push answers (page {relays}): https, a host name, a port at most. */
    static final Pattern RELAY_BASE = Pattern.compile("^https://[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?$");
    /** The page's background for the system bars: #rrggbb, opaque. */
    private static final Pattern COLOUR = Pattern.compile("^#[0-9a-fA-F]{6}$");
    /** A notification's tag: what it is about (a chat, a group, a payment request), given back when it is tapped. */
    static final Pattern TAG = Pattern.compile("^(chat|group|pay):[A-Za-z0-9:._-]{1,200}(#[a-z2-7]{6})?$");
    /**
     * The messages channel: high importance, so a message shows over another app and sounds as the phone allows. A new id
     * because Android never raises a channel's importance once made; the first one ("messages", default importance) is
     * left as its user set it: not made again, not deleted.
     */
    static final String CHANNEL = "messages_high", OPEN = "io.sigelo.app.OPEN", EXTRA_OPEN = "open", EXTRA_OPEN_KEY = "open_key";

    /**
     * This install's word in its notifications' tap intents (OPEN): MainActivity is exported (the launcher's), so any app may
     * send OPEN with a tag; only a tap on our own notification carries this key (no other app reads a PendingIntent's extras).
     * Kept in the app's preferences: a notification outlives the process.
     */
    static synchronized String openKey(Context c) {
        SharedPreferences p = c.getSharedPreferences("sigelo", Context.MODE_PRIVATE);
        String k = p.getString("open_key", null);
        if (k == null) {
            byte[] b = new byte[16];
            new java.security.SecureRandom().nextBytes(b);
            StringBuilder h = new StringBuilder();
            for (byte x : b) h.append(String.format(java.util.Locale.ROOT, "%02x", x));
            k = h.toString();
            p.edit().putString("open_key", k).apply();
        }
        return k;
    }
    private static final int NOTE_MAX = 100;
    /** notify {keep}: at most this many tags kept (the page's chats and groups with something unread). */
    static final int KEEP_MAX = 2000;
    /** The largest side a picture in picture size or rect may name (platform-android.mjs PIP_MAX). */
    private static final int PIP_MAX = 16384;
    /** The app lock's choices: minutes away before the screen lock is asked again at a return. */
    static final int[] LOCK_AFTER = {1, 5, 15, 60};

    /** The activity whose page this is; null: the receiver's page (Receiver.java), which has no window. */
    private final MainActivity activity;
    private final Context ctx;
    /** The receiver's page: only RECEIVER_OPS. */
    final boolean receiver;
    /** What the receiver's page may ask (Receiver.java): the relay's network, its key, its notifications and ring, its state. */
    static final List<String> RECEIVER_OPS = Collections.unmodifiableList(Arrays.asList("https", "tls", "write", "close", "seal", "open", "notify", "call-ring", "page", "receiver"));
    private final WebView web;
    private final SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();
    private final Map<Integer, Conn> streams = new ConcurrentHashMap<>();
    private final AtomicInteger nextStream = new AtomicInteger();
    /**
     * Relay data arriving while the phone sleeps (Doze: the packet woke it, nothing keeps it awake): the CPU held RELAY_WAKE_MS
     * so the page opens the message and posts its notification before the phone sleeps again. Only for a read of more than
     * RELAY_WAKE_MIN bytes: a PINGRESP, PUBACK or SUBACK (a few bytes) holds nothing. Timed, never counted: each burst moves
     * the end; honoured under Doze while a foreground service (Built in push) keeps this process.
     */
    private static final long RELAY_WAKE_MS = 10_000L;
    private static final int RELAY_WAKE_MIN = 32;
    private PowerManager.WakeLock relayLock;   // made at the first burst (holdForData, any thread)
    final BigFiles big;
    private WebMessagePort port;   // the main thread's: the page's current port
    private String pendingOpen;    // the main thread's: a tapped notification's tag waiting for the page's port
    private JSONObject pendingCall; // the main thread's: a ring's Answer waiting for the page's port ({ev:"call-action"})
    /** The main thread's: the activity resumed (MainActivity onResume to onPause), told to the page as {ev:"foreground", on}. */
    private boolean front;
    /**
     * A push wake the page must answer (op "page" {woke: true}) within WAKE_ACK_MS, else the native "New activity" shows. Chromium
     * freezes a hidden page that plays no sound about a minute after it was hidden (blink PageSchedulerImpl, kStopInBackground,
     * on by default on Android): timers, storage and the port's messages all wait until it is shown again, so the page neither
     * fetches nor notifies. design/push.md "2026-12-13 investigation".
     */
    static final long WAKE_ACK_MS = 5_000L;
    private final Runnable wakeUntaken;
    /**
     * The main thread's: the wakes the page was told of and has not answered yet (wakeUntaken shows one, answers each), at most
     * TOLD_MAX. Kept each: a second wake (the relay's test, Check) before the answer replaced the first, whose token was never
     * answered (design/push.md §7.6).
     */
    private final List<WebPush.Wake> told = new ArrayList<>();
    private static final int TOLD_MAX = 8;
    /** The main thread's: the page said it is frozen (its document's freeze event; op "page" {frozen}), and not resumed since. */
    private boolean frozen;
    /** The main thread's: a share waiting for the page (text, or a file copied when it arrived), its event, the latest share's number. */
    private String shareText;
    private HeldShare shareFile;
    private JSONObject shareEv;
    private int shareSeq;
    /** A shared text at most this long: the page's limit for a message (apps/contact/page.mjs TEXT_MAX). */
    static final int SHARE_TEXT_MAX = 100_000;
    /** A text shared out at most this long (platform-android.mjs SHARE_OUT_MAX): a message's whole text. */
    static final int SHARE_OUT_MAX = 100_000;

    SigeloBridge(MainActivity activity, WebView web) {
        this(activity, activity, web);
    }

    /** The receiver's page's (Receiver.java): no activity, no big files, never StayConnected.page. */
    SigeloBridge(Context c, WebView web) {
        this(null, c.getApplicationContext(), web);
    }

    private SigeloBridge(MainActivity activity, Context ctx, WebView web) {
        this.activity = activity;
        this.ctx = ctx;
        this.receiver = activity == null;
        this.web = web;
        this.prefs = ctx.getSharedPreferences("sigelo", Context.MODE_PRIVATE);
        this.big = activity == null ? null : new BigFiles(activity, prefs);
        this.wakeUntaken = () -> {
            if (told.isEmpty()) return;
            List<WebPush.Wake> all = new ArrayList<>(told);
            told.clear();
            // One notification, by the most telling kind (a call, then a message, then the latest); every token answered.
            WebPush.Wake show = all.get(all.size() - 1);
            for (WebPush.Wake w : all) if (rank(w.kind) > rank(show.kind)) show = w;
            UnifiedPush.untaken(ctx, show);
            for (WebPush.Wake w : all) if (w != show) UnifiedPush.answer(ctx, w);
        };
        if (activity != null) StayConnected.page = this;
    }

    /** A refusal the page reads as {check, message}. */
    static final class Refused extends Exception {
        private static final long serialVersionUID = 1L;
        final String check;

        Refused(String check, String message) {
            super(message);
            this.check = check;
        }
    }

    // ---------------------------------------------------------------- what the page sees

    Object shell() {
        return new Shell();
    }

    /** SigeloShell: two methods, called on the WebView's bridge thread. */
    public final class Shell {
        @JavascriptInterface
        public String info() {
            JSONObject o = new JSONObject();
            try {
                String mode = mode();
                o.put("v", SHELL).put("mode", mode == null ? JSONObject.NULL : mode).put("wipe", prefs.getBoolean("wipe", false)).put("version", version());
            } catch (JSONException e) {
                return "{}";
            }
            return o.toString();
        }

        @JavascriptInterface
        public void connect() {
            main.post(SigeloBridge.this::openPort);
        }
    }

    private String version() {
        try {
            return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    /** A new port for the page now shown (a load or a reload): the old one and its streams end. */
    private void openPort() {
        String url = web.getUrl();
        if (url == null || !MainActivity.ours(Uri.parse(url))) return;
        // A page before this one (a reload): its call ended with it, so its ring and the call's audio stop too (the receiver's
        // page has neither). A ring the receiver's page rang is not this page's: it sounds on.
        if (port != null && activity != null) {
            try {
                if (!CallService.ringingForReceiver()) CallService.ring(activity, false, null);
                CallService.call(activity, false, null);
            } catch (Refused e) {
                // nothing on
            }
            MediaPlayback.stop(activity);   // its <audio> ended with it
        }
        closePort();
        WebMessagePort[] ch = web.createWebMessageChannel();
        final WebMessagePort mine = ch[0];
        port = mine;
        frozen = false;   // a page loaded now runs
        mine.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override
            public void onMessage(WebMessagePort p, WebMessage m) {
                if (mine == port && m != null && m.getData() != null) handle(mine, m.getData());
            }
        }, main);
        web.postWebMessage(new WebMessage(PORT_MESSAGE, new WebMessagePort[] {ch[1]}), Uri.parse(MainActivity.ORIGIN));
        // Where the app stands now (in front or not): each page hears it first, then at each change (foreground).
        postFront(mine);
        // The call alone (MainActivity callOnly): a page loaded meanwhile hears it before anything else, then at each change.
        if (callOnly) postCallOnly(mine);
        // A ring's Answer that opened the app: to the page once its port is open, once.
        if (pendingCall != null) {
            post(mine, pendingCall);
            pendingCall = null;
        }
        // A start by a tap on a notification: its tag once the page's port is open, once.
        if (pendingOpen != null) {
            String tag = pendingOpen;
            pendingOpen = null;
            postOpen(mine, tag);
        }
        // A share still held (a start by it, or a reload before the page took it): told to this page too; a refusal once.
        if (shareEv != null) {
            post(mine, shareEv);
            if (shareText == null && shareFile == null) shareEv = null;
        }
    }

    // ---------------------------------------------------------------- share into sigelo (MainActivity, main thread)

    /**
     * A share (ACTION_SEND) from another app. A file: its copy (HeldShare, started by MainActivity the moment the intent
     * arrived; the intent no longer carries the URI), told to the page once whole, as {ev:"share", name, type, size}, or its
     * refusal (not another app's content URI, unreadable, too large, no room). Else the text (EXTRA_TEXT, else the subject:
     * a link from a browser). One at a time: the latest share wins, even over one still being copied (that copy deleted).
     */
    void shared(Intent i, HeldShare held) {
        try {
            if (held != null) {
                final int seq = ++shareSeq;
                held.whenDone(main, () -> {
                    JSONObject ev;
                    try {
                        ev = held.check() != null ? refusedShare(held.check(), held.message())
                            : new JSONObject().put("ev", "share").put("name", held.name()).put("type", held.type()).put("size", held.size());
                    } catch (JSONException e) {
                        ev = refusedShare("share", HeldShare.UNREADABLE);
                    }
                    holdShare(seq, null, ev.has("error") ? null : held, ev);
                    if (ev.has("error")) held.drop();
                });
                return;
            }
            CharSequence t = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (t == null || t.toString().trim().isEmpty()) t = i.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
            if (t == null || t.toString().trim().isEmpty()) return;   // nothing in it: the share before stays
            final int seq = ++shareSeq;
            String text = t.toString();
            if (text.length() > SHARE_TEXT_MAX) holdShare(seq, null, null, refusedShare("share", "the text is too long for a message (at most " + SHARE_TEXT_MAX + " characters)"));
            else holdShare(seq, text, null, new JSONObject().put("ev", "share").put("text", text));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    private static JSONObject refusedShare(String check, String message) {
        try {
            return new JSONObject().put("ev", "share").put("error", new JSONObject().put("check", check).put("message", message));
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The share held (or its refusal), unless a later one came meanwhile (then its copy deleted); told to the page now when its port is open. */
    private void holdShare(int seq, String text, HeldShare file, JSONObject ev) {
        if (seq != shareSeq) {
            if (file != null) file.drop();
            return;
        }
        if (shareFile != null && shareFile != file) shareFile.drop();
        shareText = text;
        shareFile = file;
        shareEv = ev;
        if (port != null) {
            post(port, ev);
            if (text == null && file == null) shareEv = null;
        }
    }

    /** The share held dropped (the page's Cancel): a file's copy deleted. */
    private void dropShare() {
        if (shareFile != null) shareFile.drop();
        shareText = null;
        shareFile = null;
        shareEv = null;
    }

    /** share-take: the held share for the page's profile (a file: its copy a doc of that profile, BigFiles.held); gone from here. */
    private void shareTake(WebMessagePort to, int id, JSONObject m) {
        String text = shareText;
        HeldShare f = shareFile;
        if (text == null && f == null) {
            fail(to, id, "share", "nothing shared");
            return;
        }
        final String profile;
        try {
            profile = BigFiles.profileOf(m);
        } catch (Refused e) {
            fail(to, id, e.check, e.getMessage());
            return;
        }
        shareText = null;
        shareFile = null;
        shareEv = null;
        if (text != null) answer(to, id, () -> ok(id).put("text", text));
        else answer(to, id, () -> big.held(profile, f).put("type", f.type()).put("id", id));
    }

    /**
     * A ring's Answer or Decline (MainActivity, CallService, Receiver; main thread): {ev:"call-action", action, id} to the page now,
     * or (Answer: the activity opened by it) once its port is open. The page accepts or declines that call.
     */
    void callAction(String action, String id) {
        if (!CallService.callId(id) || (!"answer".equals(action) && !"decline".equals(action))) return;
        JSONObject ev;
        try {
            ev = new JSONObject().put("ev", "call-action").put("action", action).put("id", id);
        } catch (JSONException e) {
            return;
        }
        if (port != null) post(port, ev);
        else if ("answer".equals(action)) pendingCall = ev;
    }

    /** A notification of ours tapped (MainActivity, main thread): to the page now, or once its port is open. */
    void opened(String tag) {
        if (tag == null || !TAG.matcher(tag).matches()) return;
        if (port != null) postOpen(port, tag);
        else pendingOpen = tag;
    }

    private void postOpen(WebMessagePort to, String tag) {
        try {
            post(to, new JSONObject().put("ev", "open").put("tag", tag));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    private void closePort() {
        for (Conn c : streams.values()) c.close();
        streams.clear();
        if (port != null) port.close();
        port = null;
    }

    /** The app ends: every stream closed, no thread left; a call's audio and ring with it (its page is gone); the relay data's wake lock let go. */
    void close() {
        synchronized (this) {
            if (relayLock != null && relayLock.isHeld()) relayLock.release();
            relayLock = null;
        }
        // The receiver's page: only a ring of its own (the activity's page's call, if one, is not its). The activity's page: its
        // own ring and call; a ring the receiver rang sounds on (the app swiped away while it rings: the call still rings).
        if (activity == null) {
            if (CallService.ringingForReceiver()) CallService.ring(ctx, false, null);
        } else {
            try {
                if (!CallService.ringingForReceiver()) CallService.ring(activity, false, null);
                CallService.call(activity, false, null);
            } catch (Refused e) {
                // nothing on
            }
            MediaPlayback.stop(activity);
            // The page is gone (the activity ended, or its renderer did): a share it held goes with it, its copy deleted now
            // rather than by the next cold start's sweep.
            dropShare();
        }
        if (StayConnected.page == this) StayConnected.page = null;
        closePort();
        if (big != null) big.close();
        io.shutdownNow();
    }

    /**
     * The receiver's handoff (Receiver, main thread): {ev:"handoff", to} to this page, to "receiver" (the activity's page: log out,
     * commit, op receiver {start}) or "main" (the receiver's: log out, commit, op receiver {released}; the activity's: log in
     * again). → false: no page to tell.
     */
    boolean handoff(String to) {
        return handoff(to, -1);
    }

    /** As handoff(to), with the handoff's generation (gen ≥ 0: Receiver.gen, named again by the op receiver {start} that answers it). */
    boolean handoff(String to, int gen) {
        if (port == null) return false;
        try {
            JSONObject o = new JSONObject().put("ev", "handoff").put("to", to);
            if (gen >= 0) o.put("gen", gen);
            post(port, o);
        } catch (JSONException e) {
            return false;
        }
        return true;
    }

    /** The page parked (Receiver: no handover within Receiver.GIVE_MS): its port and streams closed, its relay sessions with them. */
    void park() {
        closePort();
    }

    /** One message to the page, in order, on the main thread; dropped once that page is gone. */
    private void post(WebMessagePort to, JSONObject o) {
        final String text = o.toString();
        main.post(() -> {
            if (to == port && to != null) to.postMessage(new WebMessage(text));
        });
    }

    private static JSONObject ok(int id) {
        try {
            return new JSONObject().put("id", id);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private void fail(WebMessagePort to, int id, String check, String message) {
        try {
            post(to, new JSONObject().put("id", id).put("error", new JSONObject().put("check", check).put("message", message == null ? check : message)));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    private interface Work {
        JSONObject run() throws Exception;
    }

    /** Off the main thread (no network there: Android refuses it); nothing once the app is ending. */
    private void spawn(Runnable r) {
        try {
            io.execute(r);
        } catch (RejectedExecutionException e) {
            // the bridge is closed
        }
    }

    /** Work off the main thread, its answer (or its refusal) posted back. */
    private void answer(WebMessagePort to, int id, Work w) {
        spawn(() -> {
            try {
                post(to, w.run());
            } catch (Refused e) {
                fail(to, id, e.check, e.getMessage());
            } catch (Exception e) {
                fail(to, id, "connect", String.valueOf(e.getMessage()));
            }
        });
    }

    // ---------------------------------------------------------------- the messages (main thread)

    private void handle(WebMessagePort to, String data) {
        final JSONObject m;
        try {
            m = new JSONObject(data);
        } catch (JSONException e) {
            return;
        }
        final String op = m.optString("op");
        final int id = m.optInt("id", -1);
        if (receiver && !RECEIVER_OPS.contains(op)) {
            fail(to, id, "receiver", op + ": not in the receiver's page");
            return;
        }
        switch (op) {
            case "https":
                answer(to, id, () -> https(m).put("id", id));
                break;
            case "tls":
                openTls(to, id, m);
                break;
            case "write": {
                Conn c = streams.get(m.optInt("s", -1));
                byte[] bytes;
                try {
                    bytes = Base64.decode(m.optString("data"), Base64.NO_WRAP);
                } catch (IllegalArgumentException e) {
                    fail(to, id, "stream", "not base64");
                    break;
                }
                if (c == null) fail(to, id, "stream", "no such stream (closed)");
                else c.write(id, bytes);
                break;
            }
            case "close": {
                Conn c = streams.remove(m.optInt("s", -1));
                if (c != null) c.close();
                break;
            }
            case "seal":
            case "open":
                keystore(to, id, m, op.equals("seal"), false);
                break;
            case "forget-profile":
                answer(to, id, () -> {
                    forgetProfile(profileOf(m));
                    big.forget(profileOf(m));
                    return ok(id);
                });
                break;
            case "mode":
                setMode(to, id, m.optString("mode"));
                break;
            case "wiped":
                prefs.edit().putBoolean("wipe", false).apply();
                post(to, ok(id));
                break;
            case "secure": {
                boolean on = m.optBoolean("on", false);
                activity.secure(on);   // FLAG_SECURE, held off while the lock hides the page (MainActivity.secure)
                activity.door(on && m.optBoolean("door", false));
                post(to, ok(id));
                break;
            }
            case "keyboard-private":
                // A password or words field has the focus (boot.mjs): the keyboard told not to learn what is typed, until off.
                activity.keyboardPrivate(m.optBoolean("on", false));
                post(to, ok(id));
                break;
            case "clip-clear": {
                ClipboardManager cm = activity.getSystemService(ClipboardManager.class);
                if (cm != null) cm.clearPrimaryClip();
                post(to, ok(id));
                break;
            }
            case "clip-copy": {
                ClipboardManager cm = activity.getSystemService(ClipboardManager.class);
                if (cm == null) {
                    fail(to, id, "clip", "no clipboard");
                    break;
                }
                ClipData clip = ClipData.newPlainText(CLIP_LABEL, m.optString("text"));
                PersistableBundle extras = new PersistableBundle();
                extras.putBoolean("android.content.extra.IS_SENSITIVE", true);   // ClipDescription.EXTRA_IS_SENSITIVE (API 33): no preview
                clip.getDescription().setExtras(extras);
                cm.setPrimaryClip(clip);
                int clear = Math.max(1, Math.min(300, m.optInt("clear", 60)));
                main.postDelayed(() -> {
                    // Ours still, or unreadable (the app in the background): emptied. Another app's copy since: kept.
                    ClipDescription d = cm.getPrimaryClipDescription();
                    if (d == null || CLIP_LABEL.contentEquals(d.getLabel() == null ? "" : d.getLabel())) cm.clearPrimaryClip();
                }, clear * 1000L);
                post(to, ok(id));
                break;
            }
            case "copy": {
                // Copy on a message (the WebView's own clipboard refused): plain text, its own label (clip-copy's emptying
                // never takes it), no sensitive flag: the system's preview shows it as any copy.
                String text = m.optString("text");
                ClipboardManager cm = activity.getSystemService(ClipboardManager.class);
                if (text.isEmpty() || text.length() > SHARE_OUT_MAX) {
                    fail(to, id, "clip", "a text of 1 to " + SHARE_OUT_MAX + " characters");
                    break;
                }
                if (cm == null) {
                    fail(to, id, "clip", "no clipboard");
                    break;
                }
                cm.setPrimaryClip(ClipData.newPlainText(COPY_LABEL, text));
                post(to, ok(id));
                break;
            }
            case "share": {
                // A ready-to-send message (a code and its instructions link) through the system's share sheet.
                String text = m.optString("text");
                if (text.isEmpty() || text.length() > 2000) {
                    fail(to, id, "share", "a message of 1 to 2000 characters");
                    break;
                }
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
                activity.startActivity(Intent.createChooser(send, null));
                post(to, ok(id));
                break;
            }
            case "bars": {
                String c = m.optString("colour");
                if (!COLOUR.matcher(c).matches()) {
                    fail(to, id, "bars", "a colour #rrggbb");
                    break;
                }
                activity.bars(0xFF000000 | Integer.parseInt(c.substring(1), 16));
                post(to, ok(id));
                break;
            }
            case "open-settings":
                // This app's page in the system settings: a permission Android no longer asks for is switched on there.
                post(to, ok(id));
                main.post(activity::openSettings);
                break;
            case "reload":
                // Answered first: the reload ends this page and its port (a new one for the page loaded).
                post(to, ok(id));
                main.post(activity::reload);
                break;
            case "unlock":
                // app: the locked call screen's Unlock (a person's tap; MainActivity.unlockApp): the app lock now, during our call too.
                if (m.optBoolean("app", false)) {
                    activity.unlockApp(() -> post(to, ok(id)), () -> fail(to, id, "cancelled", "the screen lock was not confirmed"),
                            () -> fail(to, id, "lock_closed", "the screen lock was closed before an answer"));
                    break;
                }
                activity.unlock(() -> post(to, ok(id)), () -> fail(to, id, "cancelled", "the screen lock was not confirmed"), m.optBoolean("force", false));
                break;
            case "lock":
                lock(to, id, m);
                break;
            case "notify":
                notification(to, id, m);
                break;
            case "stay":
                try {
                    StayConnected.op(activity, m, o -> {
                        try {
                            post(to, o.put("id", id));
                        } catch (JSONException e) {
                            fail(to, id, "stay", "no answer");
                        }
                    });
                } catch (Refused e) {
                    fail(to, id, e.check, e.getMessage());
                } catch (JSONException e) {
                    fail(to, id, "stay", "no answer");
                }
                break;
            case "push":
                try {
                    post(to, UnifiedPush.op(activity, m).put("id", id));
                } catch (Refused e) {
                    fail(to, id, e.check, e.getMessage());
                } catch (JSONException e) {
                    fail(to, id, "push", "no answer");
                }
                break;
            case "big-pick":
            case "big-photo":
            case "big-land":
            case "big-open":
            case "mic":
                bigAsync(to, id, m, op);
                break;
            case "big-keep":
                answer(to, id, () -> big.keep(m).put("id", id));
                break;
            case "big-url":
                answer(to, id, () -> big.url(m).put("id", id));
                break;
            case "big-hash":
                answer(to, id, () -> big.hash(m).put("id", id));
                break;
            case "big-stat":
                answer(to, id, () -> big.stat(m).put("id", id));
                break;
            case "big-picture":
                answer(to, id, () -> big.picture(m).put("id", id));
                break;
            case "big-write":
                answer(to, id, () -> big.write(m).put("id", id));
                break;
            case "big-flush":
                answer(to, id, () -> big.flush(m).put("id", id));
                break;
            case "big-digest":
                answer(to, id, () -> big.sha(m).put("id", id));
                break;
            case "big-drop":
                answer(to, id, () -> big.drop(m).put("id", id));
                break;
            case "big-forget":
                answer(to, id, () -> big.forgetDoc(m).put("id", id));
                break;
            case "big-free":
                answer(to, id, () -> big.free(m).put("id", id));
                break;
            case "big-awake":
                big.awake(m.optBoolean("on", false));
                post(to, ok(id));
                break;
            case "share-take":
                shareTake(to, id, m);
                break;
            case "share-drop":
                dropShare();
                post(to, ok(id));
                break;
            case "share-out":
                shareOut(to, id, m);
                break;
            case "call":
            case "call-speaker":
            case "call-route":
            case "call-ring":
            case "call-ringback":
                callOp(to, id, m, op);
                break;
            case "page":
                page(to, id, m);
                break;
            case "receiver":
                Receiver.op(ctx, this, m, new Receiver.Answer() {
                    @Override
                    public void ok(JSONObject o) {
                        try {
                            post(to, o.put("id", id));
                        } catch (JSONException e) {
                            fail(to, id, "receiver", "no answer");
                        }
                    }

                    @Override
                    public void no(String why) {
                        fail(to, id, "receiver", why);
                    }
                });
                break;
            case "notify-check":
                try {
                    post(to, NotifyCheck.op(activity, m).put("id", id));
                } catch (Refused e) {
                    fail(to, id, e.check, e.getMessage());
                } catch (JSONException e) {
                    fail(to, id, "notify-check", "no answer");
                }
                break;
            case "back":
                // Would Back leave the app from here (boot.mjs watchBack, ui.js sigeloBackRoot): only then the system's
                // predictive Back (MainActivity.syncBack). A boolean only; anything else is read as false (the page keeps Back).
                activity.backRoot(Boolean.TRUE.equals(m.opt("root")));
                post(to, ok(id));
                break;
            case "pip": {
                boolean on = Boolean.TRUE.equals(m.opt("on"));
                int w = m.optInt("w", 16), h = m.optInt("h", 9);
                if (on && (w < 1 || h < 1 || w > PIP_MAX || h > PIP_MAX)) {
                    fail(to, id, "pip", "w, h: 1 to " + PIP_MAX);
                    break;
                }
                try {
                    post(to, ok(id).put("supported", activity.pip(on, Boolean.TRUE.equals(m.opt("playing")), w, h, Boolean.TRUE.equals(m.opt("enter")))));
                } catch (JSONException e) {
                    fail(to, id, "pip", "no answer");
                }
                break;
            }
            case "pip-rect": {
                int x = m.optInt("x", 0), y = m.optInt("y", 0), w = m.optInt("w", 0), h = m.optInt("h", 0);
                if (w < 1 || h < 1 || w > PIP_MAX || h > PIP_MAX || Math.abs(x) > PIP_MAX || Math.abs(y) > PIP_MAX) {
                    fail(to, id, "pip", "a rect of whole pixels");
                    break;
                }
                activity.pipRect(x, y, w, h);
                post(to, ok(id));
                break;
            }
            case "media":
                media(to, id, m);
                break;
            case "app-settings":
                try {
                    big.appSettings();
                    post(to, ok(id));
                } catch (android.content.ActivityNotFoundException e) {
                    fail(to, id, "open", "no settings page for the app on this phone");
                }
                break;
            default:
                fail(to, id, "op", "no operation " + op);
        }
    }

    /**
     * A message out of the app (the page's Share…): its text (EXTRA_TEXT), or a file this profile kept (big-keep) as a stream
     * the app chosen may read (BigFiles.shareIntent), through the system's share sheet.
     */
    private void shareOut(WebMessagePort to, int id, JSONObject m) {
        Intent send;
        if (m.has("text")) {
            String text = m.optString("text");
            if (text.isEmpty() || text.length() > SHARE_OUT_MAX) {
                fail(to, id, "share", "a text of 1 to " + SHARE_OUT_MAX + " characters");
                return;
            }
            send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
        } else {
            try {
                send = big.shareIntent(m);
            } catch (Refused e) {
                fail(to, id, e.check, e.getMessage());
                return;
            }
        }
        try {
            activity.startActivity(Intent.createChooser(send, null));
            post(to, ok(id));
        } catch (android.content.ActivityNotFoundException e) {
            fail(to, id, "open", "no app on this phone takes it");
        }
    }

    // ---------------------------------------------------------------- big files (BigFiles)

    /** The big-file asks that wait for another activity or a permission: the answer posted when it comes. */
    private void bigAsync(WebMessagePort to, int id, JSONObject m, String op) {
        BigFiles.Reply r = new BigFiles.Reply() {
            @Override
            public void ok(JSONObject o) {
                try {
                    post(to, o.put("id", id));
                } catch (JSONException e) {
                    fail(to, id, "big", "unreadable");
                }
            }

            @Override
            public void no(String check, String message) {
                fail(to, id, check, message);
            }
        };
        try {
            if (op.equals("big-pick")) big.pick(m, r);
            else if (op.equals("big-photo")) big.photo(m, r);
            else if (op.equals("big-land")) big.land(m, r, this::spawn);
            else if (op.equals("mic")) big.mic(m, r);
            else big.openFile(m, r);
        } catch (Refused e) {
            fail(to, id, e.check, e.getMessage());
        }
    }

    /** MainActivity's: a pick or a photo came back. */
    boolean bigResult(int req, int code, Intent data) {
        return big.result(req, code, data, this::spawn);
    }

    // ---------------------------------------------------------------- the app lock's settings

    boolean lockOn() {
        return prefs.getBoolean("lock_on", true);
    }

    /** Minutes away before the screen lock is asked again at a return (one of LOCK_AFTER; 1 when none is set). */
    int lockAfter() {
        int a = prefs.getInt("lock_after", 1);
        for (int x : LOCK_AFTER) if (x == a) return a;
        return 1;
    }

    private void lock(WebMessagePort to, int id, JSONObject m) {
        boolean on = lockOn();
        int after = lockAfter();
        if (m.has("on")) {
            Object v = m.opt("on");
            if (!(v instanceof Boolean)) {
                fail(to, id, "lock", "on: true or false");
                return;
            }
            on = (Boolean) v;
        }
        if (m.has("after")) {
            Object v = m.opt("after");
            int a = v instanceof Integer ? (Integer) v : -1;
            boolean known = false;
            for (int x : LOCK_AFTER) known |= x == a;
            if (!known) {
                fail(to, id, "lock", "after: 1, 5, 15 or 60 minutes");
                return;
            }
            after = a;
        }
        final boolean on1 = on;
        final int after1 = after;
        Runnable save = () -> {
            prefs.edit().putBoolean("lock_on", on1).putInt("lock_after", after1).apply();
            activity.runOnUiThread(activity::lockChanged);   // the recents snapshot follows the lock at once
            KeyguardManager km = activity.getSystemService(KeyguardManager.class);
            try {
                post(to, ok(id).put("on", on1).put("after", after1).put("secure", km != null && km.isDeviceSecure()));
            } catch (JSONException e) {
                fail(to, id, "lock", "no answer");
            }
        };
        // Weaker (off, or longer away): the screen lock first.
        boolean weaker = (lockOn() && !on1) || after1 > lockAfter();
        if (weaker) activity.unlock(save, () -> fail(to, id, "cancelled", "the screen lock was not confirmed"), false);
        else save.run();
    }

    // ---------------------------------------------------------------- calls (CallService)

    /**
     * call, call-speaker, call-ring, call-ringback: {on} a boolean, name (on only) 1 to NOTE_MAX characters; else refused "call".
     * call-ring answers {busy} (another app's call: nothing rang); call-ringback {sound} (false: no tone can sound). call-route: {to?} one of CallService.ROUTES → {current,
     * available, held}; anything else refused "call".
     */
    private void callOp(WebMessagePort to, int id, JSONObject m, String op) {
        if (op.equals("call-route")) {
            Object t = m.opt("to");
            if (t != null && !CallService.ROUTES.contains(t)) {
                fail(to, id, "call", "to: earpiece, speaker, bluetooth or wired");
                return;
            }
            try {
                post(to, CallService.route(activity, (String) t).put("id", id));
            } catch (Refused e) {
                fail(to, id, e.check, e.getMessage());
            } catch (JSONException | RuntimeException e) {
                fail(to, id, "call", String.valueOf(e.getMessage()));
            }
            return;
        }
        Object v = m.opt("on");
        if (!(v instanceof Boolean)) {
            fail(to, id, "call", "on: true or false");
            return;
        }
        boolean on = (Boolean) v;
        String name = m.has("name") ? line(m, "name") : null;
        if (m.has("name") && name == null) {
            fail(to, id, "call", "name: 1 to " + NOTE_MAX + " characters");
            return;
        }
        Object call = m.opt("call");
        if (m.has("call") && !(call instanceof String && CallService.callId((String) call))) {
            fail(to, id, "call", "call: the call's id, 32 hex");
            return;
        }
        try {
            JSONObject r = ok(id);
            if (op.equals("call")) CallService.call(activity, on, name);
            else if (op.equals("call-speaker")) CallService.speaker(activity, on);
            else if (op.equals("call-ringback")) r.put("sound", CallService.ringback(activity, on));
            else r.put("busy", CallService.ring(ctx, on, name, call instanceof String ? (String) call : null, receiver));
            post(to, r);
        } catch (Refused e) {
            fail(to, id, e.check, e.getMessage());
        } catch (JSONException e) {
            fail(to, id, "call", "no answer");
        } catch (RuntimeException e) {
            // Android refused the foreground service or the audio route (started from the background, say): said, not thrown.
            fail(to, id, "call", String.valueOf(e.getMessage()));
        }
    }

    /**
     * The default network changed or went (MainActivity always, CallService during a call, Receiver for its page; main
     * thread): {ev:"network"}; the page checks its relay session, a live call restarts ICE, a paused transfer goes on.
     */
    void network() {
        if (port == null) return;
        try {
            post(port, new JSONObject().put("ev", "network"));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    /** The call's audio route or its focus changed (CallService, main thread): {ev:"route", current, available, held}. */
    void route(JSONObject state) {
        if (port == null) return;
        try {
            post(port, state.put("ev", "route"));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    /**
     * media: the page's player now (MediaPlayback.update). state one of MediaPlayback.STATES; not stopped: kind one of KINDS, title
     * 1 to TEXT_MAX characters, artist a string up to TEXT_MAX (none: ""), duration and position numbers 0 to SECONDS_MAX (none: -1).
     * Anything else refused "media".
     */
    private void media(WebMessagePort to, int id, JSONObject m) {
        Object st = m.opt("state"), k = m.opt("kind"), t = m.opt("title"), a = m.opt("artist");
        if (!(st instanceof String) || !MediaPlayback.STATES.contains(st)) {
            fail(to, id, "media", "state: playing, paused or stopped");
            return;
        }
        if (MediaPlayback.STOPPED.equals(st)) {
            MediaPlayback.stop(activity);
            post(to, ok(id));
            return;
        }
        double d = seconds(m, "duration"), p = seconds(m, "position");
        if (!(k instanceof String) || !MediaPlayback.KINDS.contains(k) || !(t instanceof String) || ((String) t).isEmpty() || ((String) t).length() > MediaPlayback.TEXT_MAX
                || (a != null && !(a instanceof String)) || (a instanceof String && ((String) a).length() > MediaPlayback.TEXT_MAX) || Double.isNaN(d) || Double.isNaN(p)) {
            fail(to, id, "media", "kind: music or voice; title: 1 to " + MediaPlayback.TEXT_MAX + " characters; artist: up to as many; duration, position: 0 to " + (long) MediaPlayback.SECONDS_MAX + " s");
            return;
        }
        try {
            MediaPlayback.update(activity, (String) st, (String) k, (String) t, a == null ? "" : (String) a, d, p);
            post(to, ok(id));
        } catch (RuntimeException e) {
            fail(to, id, "media", String.valueOf(e.getMessage()));
        }
    }

    /** A length or a position in seconds: absent → -1; a number 0 to SECONDS_MAX → it; anything else → NaN (refused). */
    private static double seconds(JSONObject m, String k) {
        if (!m.has(k)) return -1;
        Object v = m.opt(k);
        if (!(v instanceof Number)) return Double.NaN;
        double x = ((Number) v).doubleValue();
        return x >= 0 && x <= MediaPlayback.SECONDS_MAX ? x : Double.NaN;
    }

    /** A media button, the notification's or the focus (MediaPlayback, main thread): {ev:"media-action", action, position?}. */
    void mediaAction(String action, double position) {
        if (port == null) return;
        try {
            JSONObject o = new JSONObject().put("ev", "media-action").put("action", action);
            if (position >= 0) o.put("position", position);
            post(port, o);
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    /** The call notification's Hang up (CallService, main thread): {ev:"hangup"} to the page, whose Line ends the call. */
    void hangup() {
        if (port == null) return;
        try {
            post(port, new JSONObject().put("ev", "hangup"));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    /** Into or out of the small window (MainActivity, main thread): {ev:"pip", on}; the page shows the video alone while on. */
    void pipChanged(boolean on) {
        if (port == null) return;
        try {
            post(port, new JSONObject().put("ev", "pip").put("on", on));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    /** The small window's Play or Pause, or its close (MainActivity, main thread): {ev:"pip-action", action} to the page's player. */
    void pipAction(String action) {
        if (port == null) return;
        try {
            post(port, new JSONObject().put("ev", "pip-action").put("action", action));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    // ---------------------------------------------------------------- notifications

    /**
     * The activity in front or not (MainActivity onResume: true, onPause: false; main thread): {ev:"foreground", on} to the
     * page. The page's own visibility follows the WebView's onPause/onResume, but not in the small window (the video plays
     * on there): this is what says "seen" for its notifications (ui.js) and its read marks.
     */
    void foreground(boolean on) {
        front = on;
        if (port != null) postFront(port);
    }

    /** Only the call's screen reachable (MainActivity callOnlySync; main thread): {ev:"call-only", on} to the page (ui.js data-call-only). */
    private boolean callOnly;

    void callOnly(boolean on) {
        callOnly = on;
        if (port != null) postCallOnly(port);
    }

    private void postCallOnly(WebMessagePort to) {
        try {
            post(to, new JSONObject().put("ev", "call-only").put("on", callOnly));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    private void postFront(WebMessagePort to) {
        try {
            post(to, new JSONObject().put("ev", "foreground").put("on", front));
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    /**
     * StayConnected's alarm, the end of Doze, a new default network (main thread): {ev:"nudge"} to the page, whose carrier
     * dials at once, past its backoff, when down. probe (the end of Doze, a new network): {ev:"nudge", probe:true}, a session
     * the page believes up is checked too (its socket may have died without a word: a NAT that forgot it, the old network).
     */
    void nudge(boolean probe) {
        if (port == null) return;
        try {
            JSONObject o = new JSONObject().put("ev", "nudge");
            post(port, probe ? o.put("probe", true) : o);
        } catch (JSONException e) {
            // nothing to say it with
        }
    }

    /**
     * A push wake (UnifiedPush, main thread): {ev:"wake"} to the page, whose carrier logs in at once. → false: no page to tell, or
     * the page is frozen (it gets the wake when it runs again): the caller shows "New activity" now. True: the page must answer
     * within WAKE_ACK_MS (op "page" {woke: true}), else "New activity" all the same (a page frozen without saying so).
     */
    boolean wake(WebPush.Wake w) {
        if (port == null) return false;
        try {
            post(port, new JSONObject().put("ev", "wake"));
        } catch (JSONException e) {
            return false;
        }
        if (frozen) return false;
        if (told.size() >= TOLD_MAX) told.remove(0);
        told.add(w);
        main.removeCallbacks(wakeUntaken);
        main.postDelayed(wakeUntaken, WAKE_ACK_MS);
        return true;
    }

    /** A wake's kind by what its notification says: a call's ring, "New message", "New activity". */
    private static int rank(char kind) {
        return kind == 'c' ? 2 : kind == 'm' ? 1 : 0;
    }

    /**
     * page {frozen?: boolean, woke?: true, blocked?: true} (main thread): the page's own state. frozen: its document's freeze (true)
     * or resume (false) event; woke: it took a push wake (the fallback "New activity" is not needed); blocked (with woke): that
     * wake brought only a blocked contact's envelope, nothing to show. Anything else refused "page".
     */
    private void page(WebMessagePort to, int id, JSONObject m) {
        Object f = m.opt("frozen"), r = m.opt("ring");
        JSONArray relays = m.has("relays") ? m.optJSONArray("relays") : null;
        boolean relaysOk = !m.has("relays") || (relays != null && relays.length() <= UnifiedPush.RELAYS_MAX);
        for (int i = 0; relaysOk && relays != null && i < relays.length(); i++) {
            Object u = relays.opt(i);
            relaysOk = u instanceof String && RELAY_BASE.matcher((String) u).matches();
        }
        boolean blockedOk = !m.has("blocked") || (Boolean.TRUE.equals(m.opt("blocked")) && m.has("woke"));
        if ((m.has("frozen") && !(f instanceof Boolean)) || (m.has("woke") && !Boolean.TRUE.equals(m.opt("woke"))) || (m.has("ring") && !(r instanceof Boolean)) || !relaysOk || !blockedOk) {
            fail(to, id, "page", "frozen, ring: true or false; woke: true; blocked: true, with woke; relays: up to " + UnifiedPush.RELAYS_MAX + " https:// bases");
            return;
        }
        if (r instanceof Boolean) prefs.edit().putBoolean(UnifiedPush.RING, (Boolean) r).apply();
        if (relays != null) prefs.edit().putString(UnifiedPush.RELAYS, relays.toString()).apply();
        if (f instanceof Boolean) {
            frozen = (Boolean) f;
            NotifyCheck.frozen(ctx, frozen);
        }
        if (m.has("woke")) {
            told.clear();
            main.removeCallbacks(wakeUntaken);
            NotifyCheck.wakeTo(ctx, receiver ? "receiver" : "page");
        }
        post(to, ok(id));
    }

    /** The push app's answer or PushClient's new state (UnifiedPush.tell, main thread): {ev:"push", …the state} to the page. */
    void pushChanged(JSONObject state) throws JSONException {
        if (port != null) post(port, state.put("ev", "push"));
    }

    /**
     * CHANNEL made once, at its first use: a user's own importance, sound or silence for it is theirs from then on (made
     * again, Android would keep those anyway; it is not made again). → its id.
     */
    static String channel(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, c.getString(R.string.notify_channel), NotificationManager.IMPORTANCE_HIGH));
        }
        return CHANNEL;
    }

    /** The messages channel's importance as its user left it (NotificationManager.IMPORTANCE_*), or -1 before it is made. */
    static int channelImportance(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel ch = nm == null ? null : nm.getNotificationChannel(CHANNEL);
        return ch == null ? -1 : ch.getImportance();
    }

    /** The messages channel turned off in the system's settings: a notification on it is dropped without a word. */
    static boolean channelOff(Context c) {
        return channelImportance(c) == NotificationManager.IMPORTANCE_NONE;
    }

    /** Notifications reach the user (MainActivity.notificationsAllowed, for any context): the permission, the app's switch, the messages channel not off. */
    static boolean notificationsAllowed(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        boolean granted = Build.VERSION.SDK_INT < 33 || c.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
        return granted && nm != null && nm.areNotificationsEnabled() && !channelOff(c);
    }

    /** A string field of 1 to NOTE_MAX characters, else null. */
    private static String line(JSONObject m, String k) {
        Object v = m.opt(k);
        return v instanceof String && !((String) v).isEmpty() && ((String) v).length() <= NOTE_MAX ? (String) v : null;
    }

    private void notification(WebMessagePort to, int id, JSONObject m) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) {
            fail(to, id, "notify", "no notifications on this phone");
            return;
        }
        if (m.optBoolean("ask", false) && activity == null) {
            fail(to, id, "receiver", "ask: only from the activity's page");
            return;
        }
        if (m.optBoolean("ask", false)) {
            activity.askNotifications(granted -> {
                try {
                    post(to, ok(id).put("granted", granted).put("blocked", !granted && activity.notificationsBlocked()));
                } catch (JSONException e) {
                    fail(to, id, "notify", "no answer");
                }
            });
            return;
        }
        if (m.optBoolean("wake", false)) {
            if (UnifiedPush.newActivity(ctx)) post(to, ok(id));
            else fail(to, id, "notify_permission", "notifications are not allowed for this app");
            return;
        }
        if (m.has("keep")) {
            keep(to, id, nm, m);
            return;
        }
        Object t = m.opt("tag");
        if (!(t instanceof String) || !TAG.matcher((String) t).matches()) {
            fail(to, id, "notify", "tag: chat:, group: or pay: and up to 200 letters, digits or : . _ -");
            return;
        }
        String tag = (String) t;
        if (m.optBoolean("cancel", false)) {
            nm.cancel(tag, tag.hashCode());
            post(to, ok(id));
            return;
        }
        String title = line(m, "title"), text = line(m, "text");
        if (title == null || text == null) {
            fail(to, id, "notify", "title and text: 1 to " + NOTE_MAX + " characters");
            return;
        }
        if (!notificationsAllowed(ctx)) {
            fail(to, id, "notify_permission", "notifications are not allowed for this app");
            return;
        }
        channel(ctx);
        // The lock screen's version: no name, no line of the page's.
        Notification shown = new Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(ctx.getString(R.string.app_name))
                .setContentText(ctx.getString(R.string.notify_public))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .build();
        // The tag as the Intent's data too: two tags whose hashCode is the same (the request code) would otherwise be one
        // PendingIntent (extras do not tell Intents apart), the older notification opening the newer chat.
        Intent open = new Intent(ctx, MainActivity.class).setAction(OPEN).setData(Uri.fromParts("sigelo", tag, null)).putExtra(EXTRA_OPEN, tag).putExtra(EXTRA_OPEN_KEY, openKey(ctx))
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(ctx, tag.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(title)
                .setContentText(text)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(shown)
                .setAutoCancel(true)
                .setContentIntent(tap)
                .build();
        nm.notify(tag, tag.hashCode(), n);
        post(to, ok(id));
    }

    /**
     * notify {keep:[tags], before, activity?} (main thread): the page's message notifications that are read now removed. Each of
     * ours with a chat: or group: tag that is not in keep and was posted before `before` (ms since the epoch: when the page read
     * the state it judged by; one posted since, a missed call say, is not judged by it) is cancelled; pay: tags are never
     * touched. activity true and keep empty: the push wake's "New activity" too (nothing unread). → {id, cancelled}.
     */
    private void keep(WebMessagePort to, int id, NotificationManager nm, JSONObject m) {
        JSONArray keep = m.optJSONArray("keep");
        Object b = m.opt("before");
        if (keep == null || keep.length() > KEEP_MAX || !(b instanceof Number)) {
            fail(to, id, "notify", "keep: up to " + KEEP_MAX + " tags; before: a time in ms");
            return;
        }
        Set<String> kept = new HashSet<>();
        for (int i = 0; i < keep.length(); i++) {
            Object x = keep.opt(i);
            if (!(x instanceof String) || !TAG.matcher((String) x).matches()) {
                fail(to, id, "notify", "keep: chat:, group: or pay: tags");
                return;
            }
            kept.add((String) x);
        }
        long before = ((Number) b).longValue();
        boolean activity = Boolean.TRUE.equals(m.opt("activity"));
        int n = 0;
        StatusBarNotification[] up;
        try {
            up = nm.getActiveNotifications();
        } catch (RuntimeException e) {
            up = new StatusBarNotification[0];
        }
        for (StatusBarNotification s : up) {
            String tag = s.getTag();
            if (tag == null || s.getPostTime() >= before) continue;
            boolean message = (tag.startsWith("chat:") || tag.startsWith("group:")) && TAG.matcher(tag).matches() && !kept.contains(tag);
            if (message || (activity && kept.isEmpty() && UnifiedPush.WAKE_TAG.equals(tag))) {
                nm.cancel(tag, s.getId());
                n++;
            }
        }
        try {
            post(to, ok(id).put("cancelled", n));
        } catch (JSONException e) {
            fail(to, id, "notify", "no answer");
        }
    }

    // ---------------------------------------------------------------- https

    /** A private IPv4 address (or this phone's loopback): where a computer's `ui --remote` listens. */
    static boolean lan(String host) {
        Matcher m = IPV4.matcher(host);
        if (!m.matches()) return false;
        int[] b = new int[4];
        for (int i = 0; i < 4; i++) {
            b[i] = Integer.parseInt(m.group(i + 1));
            if (b[i] > 255) return false;
        }
        return b[0] == 10 || b[0] == 127 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254);
    }

    private JSONObject https(JSONObject m) throws Exception {
        URL url;
        try {
            url = new URL(m.getString("url"));
        } catch (MalformedURLException e) {
            throw new Refused("connect", "not a URL");
        }
        String proto = url.getProtocol(), method = m.optString("method", "GET");
        boolean allowed = "https".equals(proto) || ("http".equals(proto) && lan(url.getHost()));
        if (!allowed || url.getUserInfo() != null) throw new Refused("connect", proto + "://" + url.getHost() + ": https, or http to an address of this network only");
        if (!method.equals("GET") && !method.equals("POST")) throw new Refused("connect", "GET or POST only");
        HttpURLConnection c = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
        try {
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(TIMEOUT_MS);
            c.setReadTimeout(TIMEOUT_MS);
            c.setRequestMethod(method);
            c.setRequestProperty("User-Agent", "sigelo-app");
            c.setRequestProperty("Accept-Encoding", "identity");
            if (m.has("body")) {
                byte[] body = Base64.decode(m.getString("body"), Base64.NO_WRAP);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(body.length);
                c.setRequestProperty("Content-Type", m.optString("type", "text/plain;charset=UTF-8"));
                try (OutputStream out = c.getOutputStream()) {
                    out.write(body);
                }
            }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            byte[] body = in == null ? new byte[0] : readUpTo(in, HTTP_MAX);
            JSONObject h = new JSONObject();
            for (String k : new String[] {"date", "content-length", "retry-after", "content-type"}) {
                String v = c.getHeaderField(k);
                if (v != null) h.put(k, v);
            }
            return new JSONObject().put("status", status).put("headers", h).put("body", Base64.encodeToString(body, Base64.NO_WRAP));
        } finally {
            c.disconnect();
        }
    }

    private static byte[] readUpTo(InputStream in, int max) throws IOException, Refused {
        try (InputStream s = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[CHUNK];
            for (int n; (n = s.read(b)) >= 0; ) {
                out.write(b, 0, n);
                if (out.size() > max) throw new Refused("connect", "an answer over " + max + " bytes");
            }
            return out.toByteArray();
        }
    }

    // ---------------------------------------------------------------- tls streams

    /** Connects, answers {id, stream}, and only then starts reading: the page knows the stream before its first bytes. */
    private void openTls(WebMessagePort to, int id, JSONObject m) {
        spawn(() -> {
            Conn c;
            try {
                c = connectTls(to, m);
            } catch (Refused e) {
                fail(to, id, e.check, e.getMessage());
                return;
            } catch (Exception e) {
                fail(to, id, "connect", String.valueOf(e.getMessage()));
                return;
            }
            try {
                post(to, ok(id).put("stream", c.id));
            } catch (JSONException e) {
                c.close();
                return;
            }
            c.startReading();
        });
    }

    private Conn connectTls(WebMessagePort to, JSONObject m) throws Exception {
        String host = m.optString("host");
        int p = m.optInt("port", -1);
        if (p < 1 || p > 65535 || !HOSTNAME.matcher(host).matches()) throw new Refused("connect", "a host name and a port");
        if (streams.size() >= MAX_STREAMS) throw new Refused("connect", "too many streams open");
        Socket raw = new Socket(Proxy.NO_PROXY);
        SSLSocket s = null;
        try {
            raw.setTcpNoDelay(true);
            raw.connect(new InetSocketAddress(host, p), TIMEOUT_MS);
            s = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(raw, host, p, true);
            SSLParameters sp = s.getSSLParameters();
            sp.setEndpointIdentificationAlgorithm("HTTPS");
            if (!IPV4.matcher(host).matches()) sp.setServerNames(Collections.singletonList(new SNIHostName(host)));
            s.setSSLParameters(sp);
            s.setSoTimeout(TIMEOUT_MS);
            s.startHandshake();
            // An SSLSocket does not check the name by itself on every version: checked here, as Android's documentation asks.
            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, s.getSession())) throw new SSLPeerUnverifiedException("the certificate does not name " + host);
            s.setSoTimeout(0);   // from here MQTT's keepalive notices a dead connection
        } catch (Exception e) {
            try {
                if (s != null) s.close();
                else raw.close();
            } catch (IOException x) {
                // closing
            }
            throw e;
        }
        Conn c = new Conn(nextStream.incrementAndGet(), s, to);
        streams.put(c.id, c);
        return c;
    }

    /** More than a ping came from the relay: the CPU held RELAY_WAKE_MS for the page (above). */
    private synchronized void holdForData() {
        PowerManager.WakeLock w = relayLock;
        if (w == null) {
            PowerManager pm = ctx.getSystemService(PowerManager.class);
            if (pm == null) return;
            w = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sigelo:relay");
            w.setReferenceCounted(false);
            relayLock = w;
        }
        w.acquire(RELAY_WAKE_MS);
    }

    /** One TLS stream: a reader thread posting what arrives, one writer thread so writes keep their order. */
    private final class Conn {
        final int id;
        final SSLSocket s;
        final WebMessagePort to;
        final ExecutorService out = Executors.newSingleThreadExecutor();
        volatile boolean closed;

        Conn(int id, SSLSocket s, WebMessagePort to) {
            this.id = id;
            this.s = s;
            this.to = to;
        }

        void startReading() {
            spawn(() -> {
                String error = null;
                byte[] b = new byte[CHUNK];
                try {
                    InputStream in = s.getInputStream();
                    for (int n; (n = in.read(b)) >= 0; ) {
                        if (n > RELAY_WAKE_MIN) holdForData();
                        if (n > 0) post(to, new JSONObject().put("s", id).put("data", Base64.encodeToString(b, 0, n, Base64.NO_WRAP)));
                    }
                } catch (IOException | JSONException e) {
                    if (!closed) error = String.valueOf(e.getMessage());
                }
                streams.remove(id);
                close();
                try {
                    JSONObject end = new JSONObject().put("s", id).put("end", true);
                    if (error != null) end.put("error", error);
                    post(to, end);
                } catch (JSONException e) {
                    // the page sees no end; its MQTT keepalive will
                }
            });
        }

        void write(int reqId, byte[] data) {
            try {
                out.execute(() -> {
                    try {
                        OutputStream o = s.getOutputStream();
                        o.write(data);
                        o.flush();
                        post(to, ok(reqId));
                    } catch (IOException | RuntimeException e) {
                        fail(to, reqId, "stream", String.valueOf(e.getMessage()));
                        close();
                    }
                });
            } catch (RuntimeException e) {   // the writer is shut down: the stream closed
                fail(to, reqId, "stream", "the stream is closed");
            }
        }

        /** Closed on a thread of its own: closing TLS writes (close_notify), which the main thread may not. */
        void close() {
            if (closed) return;
            closed = true;
            out.shutdown();
            new Thread(() -> {
                try {
                    s.close();
                } catch (IOException e) {
                    // closing
                }
            }, "sigelo-close").start();
        }
    }

    // ---------------------------------------------------------------- the keystore

    /**
     * p1 (or none given): the kind alone, as before profiles; another profile: the kind and the profile; a computer
     * other than a profile's first: the kind, the profile and the computer.
     */
    private static byte[] aad(String kind, String profile, String computer) {
        String who = C1.equals(computer) ? (P1.equals(profile) ? "" : " " + profile) : " " + profile + " " + computer;
        return ("sigelo-app " + kind + "/0" + who).getBytes(StandardCharsets.UTF_8);
    }

    /** The request's profile: "p1" when it names none (a page of before profiles). */
    static String profileOf(JSONObject m) throws Refused {
        String p = m.optString("profile", P1);
        if (!PROFILE.matcher(p).matches()) throw new Refused("profile", "a profile id: p1, p2, ...");
        return p;
    }

    /** The request's computer of its profile: "c1" when it names none (the first, or a page of before P2). */
    static String computerOf(JSONObject m) throws Refused {
        String c = m.optString("computer", C1);
        if (!COMPUTER.matcher(c).matches()) throw new Refused("computer", "a computer id: c1, c2, ...");
        return c;
    }

    static String alias(String profile, int a) {
        return P1.equals(profile) ? ALIASES[a] : "sigelo-" + profile + SUFFIXES[a];
    }

    @SuppressWarnings("deprecation")   // setUserAuthenticationValidityDurationSeconds: API 28 and 29 only
    private static SecretKey key(String profile, int a, boolean make) throws GeneralSecurityException, IOException {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        Key k = ks.getKey(alias(profile, a), null);
        if (k instanceof SecretKey) return (SecretKey) k;
        if (!make) return null;
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(alias(profile, a), KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true);
        if (a == 1) {
            b.setUserAuthenticationRequired(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) b.setUserAuthenticationParameters(AUTH_SECONDS, KeyProperties.AUTH_DEVICE_CREDENTIAL | KeyProperties.AUTH_BIOMETRIC_STRONG);
            else b.setUserAuthenticationValidityDurationSeconds(AUTH_SECONDS);
        }
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        g.init(b.build());
        return g.generateKey();
    }

    private static void deleteKey(String alias) {
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            ks.deleteEntry(alias);
        } catch (GeneralSecurityException | IOException e) {
            // gone already, or no keystore: nothing to erase
        }
    }

    /** A profile's removal: its three aliases deleted, so its blobs never open again (crypto-erase). */
    static void forgetProfile(String profile) {
        for (int a = 0; a < ALIASES.length; a++) deleteKey(alias(profile, a));
    }

    /**
     * p1: [1][alias][IV 12][ciphertext ‖ tag 16], as before profiles. Another profile: [2][alias][n][its id, n
     * bytes][IV 12][ciphertext ‖ tag 16]. A computer other than the first (P2: one blob per computer under the
     * profile's aliases): version 2, the n bytes "<profile>:<computer>". The AAD names the kind (and the profile,
     * and the computer), so one kind's blob never opens as another's, nor one profile's or computer's in another.
     */
    static byte[] seal(String kind, boolean full, String profile, String computer, byte[] plain) throws GeneralSecurityException, IOException, Refused {
        int a = "identity".equals(kind) ? (full ? 1 : 0) : "keeper".equals(kind) || "words".equals(kind) ? 1 : "control".equals(kind) ? 2 : -1;
        if (a < 0) throw new Refused("kind", "identity, keeper, words or control");
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key(profile, a, true));
        c.updateAAD(aad(kind, profile, computer));
        byte[] ct = c.doFinal(plain), iv = c.getIV();
        if (iv == null || iv.length != 12) throw new GeneralSecurityException("an IV of " + (iv == null ? 0 : iv.length) + " bytes");
        String owner = C1.equals(computer) ? (P1.equals(profile) ? "" : profile) : profile + ":" + computer;
        byte[] name = owner.getBytes(StandardCharsets.US_ASCII);
        int at = name.length == 0 ? 2 : 3 + name.length;
        byte[] out = new byte[at + 12 + ct.length];
        out[0] = (byte) (name.length == 0 ? 1 : 2);
        out[1] = (byte) a;
        if (name.length > 0) {
            out[2] = (byte) name.length;
            System.arraycopy(name, 0, out, 3, name.length);
        }
        System.arraycopy(iv, 0, out, at, 12);
        System.arraycopy(ct, 0, out, at + 12, ct.length);
        return out;
    }

    static byte[] open(String kind, String profile, String computer, byte[] blob) throws GeneralSecurityException, IOException, Refused {
        if (blob.length < 2) throw new Refused("sealed", "not sealed by this app");
        int at;   // where the IV starts
        if (blob[0] == 1) {
            if (!P1.equals(profile)) throw new Refused("sealed", "sealed for another profile");
            if (!C1.equals(computer)) throw new Refused("sealed", "sealed for another computer");
            at = 2;
        } else if (blob[0] == 2) {
            int n = blob.length > 2 ? blob[2] : -1;
            if (n < 2 || n > 9 || blob.length < 3 + n) throw new Refused("sealed", "not sealed by this app");
            String owner = new String(blob, 3, n, StandardCharsets.US_ASCII);
            String want = C1.equals(computer) ? profile : profile + ":" + computer;
            if (!owner.equals(profile) && !owner.startsWith(profile + ":")) throw new Refused("sealed", "sealed for another profile");
            if ((P1.equals(profile) && C1.equals(computer)) || !owner.equals(want)) throw new Refused("sealed", "sealed for another computer");
            at = 3 + n;
        } else {
            throw new Refused("sealed", "not sealed by this app");
        }
        if (blob.length < at + 12 + 16) throw new Refused("sealed", "not sealed by this app");
        int a = blob[1];
        boolean fits = "identity".equals(kind) ? (a == 0 || a == 1) : "keeper".equals(kind) || "words".equals(kind) ? a == 1 : "control".equals(kind) && a == 2;
        if (!fits) throw new Refused("sealed", "sealed as something else");
        SecretKey k = key(profile, a, false);
        if (k == null) throw new Refused("sealed", "its key is gone from this phone's keystore");
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(128, blob, at, 12));
        c.updateAAD(aad(kind, profile, computer));
        return c.doFinal(blob, at + 12, blob.length - at - 12);
    }

    private void keystore(WebMessagePort to, int id, JSONObject m, boolean sealing, boolean retried) {
        spawn(() -> {
            try {
                String kind = m.optString("kind"), profile = profileOf(m), computer = computerOf(m);
                byte[] data = Base64.decode(m.optString("data"), Base64.NO_WRAP);
                byte[] out = sealing ? seal(kind, m.optBoolean("full", false), profile, computer, data) : open(kind, profile, computer, data);
                post(to, ok(id).put("data", Base64.encodeToString(out, Base64.NO_WRAP)));
            } catch (UserNotAuthenticatedException e) {
                // The FULL key: the screen lock first, then once more.
                if (retried) {
                    fail(to, id, "cancelled", "the screen lock was not confirmed");
                    return;
                }
                // The receiver's page has no window to ask it in: refused, and the push path's notification stays.
                if (activity == null) fail(to, id, "locked", "the key needs the screen lock, which the receiver cannot ask");
                else main.post(() -> activity.confirmCredential(() -> keystore(to, id, m, sealing, true),
                        () -> fail(to, id, "cancelled", "the screen lock was not confirmed")));
            } catch (KeyPermanentlyInvalidatedException e) {
                fail(to, id, "sealed", "the key was invalidated (the screen lock was removed or changed): import the identity again, or restore it from your 25 words");
            } catch (Refused e) {
                fail(to, id, e.check, e.getMessage());
            } catch (IllegalStateException e) {
                // A key that needs the screen lock, on a phone without one.
                fail(to, id, "locked", "set a screen lock (PIN, pattern or password) first: a FULL identity is sealed under it");
            } catch (GeneralSecurityException | IOException | JSONException | RuntimeException e) {
                fail(to, id, "sealed", String.valueOf(e.getMessage()));
            }
        });
    }

    // ---------------------------------------------------------------- the form

    String mode() {
        return prefs.getString("mode", null);
    }

    /**
     * The page sets the form when a profile's first run commits; each profile has its own (the page's
     * registry), so a change is no refusal. Set at all: the app lock is on.
     */
    private void setMode(WebMessagePort to, int id, String want) {
        if (!"self".equals(want) && !"remote".equals(want)) {
            fail(to, id, "mode", "self or remote");
            return;
        }
        if (!want.equals(mode())) prefs.edit().putString("mode", want).commit();
        activity.modeChanged();
        try {
            post(to, ok(id).put("mode", want));
        } catch (JSONException e) {
            // unreachable: a string
        }
    }
}
