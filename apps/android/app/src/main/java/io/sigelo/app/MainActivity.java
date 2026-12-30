// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.Manifest;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Icon;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.media.AudioManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.util.Rational;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * sigelo for Android (apps/android/README.md): one WebView showing the page of apps/web, served from the
 * APK's assets at https://appassets.androidplatform.net/ (the host Android reserves for this; nothing
 * is fetched from the network), and SigeloBridge for what a page cannot do: the relay's HTTPS and
 * TLS without an Origin header, a computer on the LAN, and a key in AndroidKeyStore.
 *
 * Rules: JavaScript on; file access off; mixed content never; no other origin is ever loaded (a
 * link elsewhere opens in the browser, on a tap); the camera is granted to this origin only, for
 * video only, after Android's CAMERA permission is asked at the first scan; the microphone to this origin
 * only, for audio only (a voice message), at once once RECORD_AUDIO is granted (asked by the page first, SigeloBridge "mic");
 * the image picker for a file input. Profiles (several identities, each its own storage and keystore aliases) are the page's
 * (apps/web/profiles.mjs): removing one erases its keys (SigeloBridge forget-profile). No action bar: the page's own
 * top bar is the app's, the system bars in its background (SigeloBridge "bars"); Reload is in its Settings → About
 * (SigeloBridge "reload").
 *
 * The app lock: once a form is set and the phone has a screen lock, the screen lock is asked at a
 * start and at a return after the set minutes away (SigeloBridge "lock": 1, 5, 15 or 60; off: neither),
 * and by the page before a screen that shows or spends the identity (SigeloBridge "unlock": the 25
 * words, a profile switch, a payment above the limit; asked whether the lock is on or off; within
 * CONFIRMED_MS of the last confirmation not again, unless forced). The page is hidden until it is
 * confirmed; not confirmed, the app goes to the background, locked. The FULL key's own window in
 * AndroidKeyStore (SigeloBridge.AUTH_SECONDS) stays the inner guard. The prompt is the platform's BiometricPrompt
 * (Android 10+: the screen lock or a strong biometric, what the FULL key takes), the old confirm screen where it cannot ask
 * (Android 9, no sensor). The app lock's own ask is never raised by itself while our ring or call lasts, nor in picture in
 * picture: it waits until the app is in front, full size, with no call of ours (askIfFree). Another app's call (a phone
 * call, another app's voice call) defers nothing: the lock asks as usual and the app is whole once unlocked. A ring or a
 * call is never a way past the lock: locked (a return during our own ring or call too), the page shows only while our
 * ring or call lasts, and then only its locked call screen (callOnly: the page told, its other screens and the tab bar
 * refused; Back goes to the home screen), whose Unlock (unlockApp: the person's tap) asks the screen lock at once, the
 * call on; once the call ends the page is hidden again and the lock asked. Shown over the lock screen for a ring, the
 * call screen alone too while the phone stays locked, whatever the app lock says (Unlock then asks the phone to unlock).
 *
 * Big files (SigeloBridge "big-*", BigFiles): the system's picker and camera answer
 * here (onActivityResult, the camera's and the storage permission's results); a file the page reads is
 * served by range at ORIGIN/.big/<doc> (serve), never from anywhere else; the screen kept on while a
 * transfer moves.
 *
 * Notifications (SigeloBridge "notify"): a tap opens this activity with action io.sigelo.app.OPEN and
 * the tag; the tag goes to the page as {ev:"open", tag} (onNewIntent; a start by the tap: once the
 * page's port is open). POST_NOTIFICATIONS is asked when the page asks (Android 13+).
 *
 * Share into sigelo (the manifest's ACTION_SEND filter; SigeloBridge "share-take", "share-drop"): one text or one file
 * from another app, at a start or onNewIntent, held by the bridge for the page as {ev:"share"} (a start: once its port is open).
 * A file is copied into the cache the moment its intent arrives (HeldShare.take, first thing in onCreate and onNewIntent):
 * the read grant Android attaches to it ends with the activity that received it, and the page reads the copy only.
 * One page per process: a second MainActivity (a share Android started in the sending app's task, beside the one running)
 * hands its intent and its file's copy to the running one, brings that one's task to the front and finishes (once the file's
 * stream is open) before it makes a WebView; its page
 * would have opened the identity a second time, refused busy by the page's lock (platform-web.mjs lockOwner).
 *
 * Stay connected (StayConnected, SigeloBridge "stay"): with the switch on, the foreground service is started as the
 * app leaves the screen (onPause, still in front: allowed) and keeps this process, this WebView and its relay
 * connection alive; Back on the first screen then moves the task back instead of finishing it. Built in push
 * (PushClient, started at each start by UnifiedPush.refresh) keeps the process the same way, and Back does the same.
 *
 * Picture in picture (SigeloBridge "pip", "pip-rect"; the manifest's supportsPictureInPicture): while the page's player has a
 * video ready and no call is live or ringing (the page's word; here, no call audio either), leaving the app (Home: onUserLeaveHint,
 * or Android 12+'s auto-enter while it plays) shrinks it to a small window of the video's aspect, grown from the picture's rect
 * (setSourceRectHint), with one action, Pause or Play (a broadcast to this activity, back to the page as {ev:"pip-action"});
 * the page is told {ev:"pip", on} and shows the video alone. Out of it: the full player again (the screen lock asked as at a
 * return when away that long); its close (the window dismissed): {ev:"pip-action", action:"close"}, playback ends.
 */
public final class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST;
    static final String START = ORIGIN + "/index.html";

    private static final int REQ_FILE = 1, REQ_CAMERA = 2, REQ_AUTH = 3, REQ_NOTIFY = 4, REQ_PIP_PLAY = 5, REQ_PIP_PAUSE = 6;
    /** The small window's actions come back as this broadcast (ours only: setPackage, an immutable PendingIntent). */
    static final String PIP_ACTION = "io.sigelo.app.PIP", EXTRA_PIP = "pip", EXTRA_PIP_KEY = "pip_key";
    /** This process's word in the small window's Play and Pause intents: before Android 13 the receiver is exported, and no
     *  other app can read a PendingIntent's extras, so a broadcast without it is another app's. */
    private static final String PIP_KEY = java.util.UUID.randomUUID().toString();
    /** The widest and the tallest small window asked (Android allows 1:2.39 to 2.39:1; a little inside it). */
    private static final int PIP_LONG = 235, PIP_SHORT = 100;
    /** WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | APPEARANCE_LIGHT_NAVIGATION_BARS (API 30). */
    private static final int LIGHT_BARS = 8 | 16;
    /** The page's asks (SigeloBridge "unlock"): not asked again within this long of the last confirmation (elapsed time, ms). */
    static final long CONFIRMED_MS = 60_000;
    private static final String POST_NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS";   // Manifest.permission's, API 33
    /** The page's files by name: letters, digits and . _ @ - / only (vendor/@noble/...). */
    private static final Pattern SAFE_PATH = Pattern.compile("^/[A-Za-z0-9._@/-]{1,200}$");
    private static final Map<String, String> TYPES = new HashMap<>();
    static {
        TYPES.put("html", "text/html");
        TYPES.put("mjs", "text/javascript");
        TYPES.put("js", "text/javascript");
        TYPES.put("css", "text/css");
        TYPES.put("svg", "image/svg+xml");
        TYPES.put("json", "application/json");
        TYPES.put("png", "image/png");
    }
    /** Beside the page's own CSP (index.html): no connection anywhere but this origin (the bridge carries the network). */
    private static final Map<String, String> HEADERS;
    static {
        Map<String, String> h = new HashMap<>();
        h.put("Content-Security-Policy", "connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
        h.put("Cache-Control", "no-store");
        h.put("X-Content-Type-Options", "nosniff");
        h.put("Referrer-Policy", "no-referrer");
        HEADERS = Collections.unmodifiableMap(h);
    }

    /** The MainActivity whose page runs in this process (onCreate to onDestroy); a second one hands over to it (handOver). */
    private static WeakReference<MainActivity> running = new WeakReference<>(null);

    private WebView web;
    private SigeloBridge bridge;
    /** This one handed its intent to the running one and finished in onCreate: no page, nothing of its own to end. */
    private boolean handedOver;
    private ValueCallback<Uri[]> pendingFiles;
    private PermissionRequest pendingCamera;
    /** The screen lock's ask (one answer for every asker, merged): waiting while afterAuth is set and no prompt is up. */
    private Runnable afterAuth, authCancelled;
    /** A prompt on the screen; the app lock's own ask among the merged ones; a person's ask among them (the page's: never held by our call). */
    private boolean prompting, lockAsk, userWaits;
    private CancellationSignal authSignal;
    /** The prompt up now is the locked call screen's Unlock (unlockApp): its answers (confirmed; not; the system closed it). */
    private boolean tapping;
    private Runnable tapOk, tapNo, tapShut;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable ticker = this::tick;
    /** While an ask or a deferred lock waits in front: looked at again this often (a call's end has no callback for other apps). */
    private static final long WAIT_MS = 2_000;
    private final List<Consumer<Boolean>> pendingNotify = new ArrayList<>();
    /** elapsedRealtime: when the app left the screen (-1: it has not), when the screen lock was last confirmed (-1: never). */
    private long awayAt = -1, unlockedAt = -1, askAwayAt = -1;
    private boolean awayAsking;
    /** The page hidden until the screen lock is confirmed. */
    private boolean locked = true;
    /** The default network watched from onCreate to onDestroy (watchNetwork); the one in use, and whether its first call came. */
    private ConnectivityManager.NetworkCallback netWatch;
    private Network netLast;
    private boolean netFirst = true;

    static boolean ours(Uri u) {
        return u != null && "https".equals(u.getScheme()) && HOST.equals(u.getHost()) && u.getPort() == -1;
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // This activity is exported (the launcher's, ACTION_SEND): an intent whose extras do not read is any app's, dropped whole.
        if (sane(getIntent()) == null) setIntent(new Intent(Intent.ACTION_MAIN));
        MainActivity other = running.get();
        boolean second = other != null && other != this && !other.isFinishing() && !other.isDestroyed();
        // A shared file first of all (HeldShare): its copy started while the read grant Android gave this activity holds (it
        // ends with this activity); from here on the intent carries no URI. Not at a restart (the grant is gone by then).
        Runnable whenOpen = null;
        if (second) whenOpen = this::finish;
        HeldShare held = saved == null ? HeldShare.take(this, getIntent(), whenOpen) : null;
        // Another MainActivity runs its page here already: the intent and the copy to it, its task in front, this one gone (no
        // second page): at once, or once the shared file's stream is open (finishing sooner would end the grant first).
        if (second) {
            handedOver = true;
            other.handOver(getIntent(), held);
            if (held == null) finish();
            return;
        }
        running = new WeakReference<>(this);
        if (saved == null) HeldShare.sweep(this);
        if (saved == null) BigFiles.sweep(this);
        pipListen();
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web = new WebView(this) {
            // A password or words field has the focus (keyboardPrivate): the keyboard told not to learn from what is typed there.
            @Override
            public InputConnection onCreateInputConnection(EditorInfo out) {
                InputConnection ic = super.onCreateInputConnection(out);
                if (keyboardPrivate) out.imeOptions |= EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
                return ic;
            }
        };
        // The WebView in a frame: from Android 15 the window is edge to edge (targetSdk 36 cannot opt out on Android 16), and
        // the frame's padding keeps the page out from under the bars, the cutout and the keyboard (edgeToEdge).
        FrameLayout frame = new FrameLayout(this);
        frame.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 35) edgeToEdge(frame);
        syncBack();
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setGeolocationEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMediaPlaybackRequiresUserGesture(false);   // the camera preview of a scan
        bridge = new SigeloBridge(this, web);
        web.addJavascriptInterface(bridge.shell(), "SigeloShell");
        watchNetwork(true);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.loadUrl(START);
        // Push: Built in's service started (PushClient), or the push app registered with again (a lost registration comes back).
        UnifiedPush.refresh(this);
        // Started by a tap on one of our notifications (not a restart that brings back the same intent).
        if (saved == null) opened(getIntent());
        // Started by a share from another app (ACTION_SEND): held for the page (a restart does not bring it twice).
        if (saved == null) shared(getIntent(), held);
    }

    /**
     * Roaming: the default network watched while this activity lives (registerDefaultNetworkCallback, ACCESS_NETWORK_STATE,
     * no prompt). A new default network (Wi-Fi joined or left, mobile data) or the one in use lost → {ev:"network"} to the
     * page (SigeloBridge.network) and to the receiver's page when it runs (Receiver.network): the page debounces it (ui.js),
     * pings its relay session, restarts a live call's ICE and offers a paused transfer again. The first call is the network
     * in use at registration: not a change. CallService watches as well while a call lasts (this activity may be gone).
     */
    private void watchNetwork(boolean on) {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        if (cm == null) return;
        if (!on) {
            if (netWatch != null) { try { cm.unregisterNetworkCallback(netWatch); } catch (IllegalArgumentException e) { /* not registered */ } }
            netWatch = null;
            return;
        }
        if (netWatch != null) return;
        Handler main = new Handler(Looper.getMainLooper());
        netWatch = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network n) {
                main.post(() -> {
                    boolean changed = !netFirst && !n.equals(netLast);
                    netFirst = false;
                    netLast = n;
                    if (changed) netChanged();
                });
            }

            @Override
            public void onLost(Network n) {
                main.post(() -> {
                    if (n.equals(netLast)) netLast = null;
                    netChanged();
                });
            }
        };
        try { cm.registerDefaultNetworkCallback(netWatch); } catch (RuntimeException e) { netWatch = null; }
    }

    /** The default network changed or went (main thread): {ev:"network"} to this activity's page and the receiver's. */
    private void netChanged() {
        if (bridge != null) bridge.network();
        Receiver.network();
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (sane(i) == null) return;   // extras that do not read: another app's crafted intent, ignored (never a crash)
        HeldShare held = HeldShare.take(this, i, null);   // first: the copy while this activity's grant holds
        setIntent(i);
        opened(i);
        shared(i, held);
    }

    /**
     * A second MainActivity's intent (onCreate) and the copy of its shared file it started (held: null when none; never the
     * URI, which the intent no longer carries): as onNewIntent would bring them, then this task in front.
     */
    @SuppressWarnings("deprecation")   // RecentTaskInfo.persistentId: the task's id on API 28 (taskId from 29)
    private void handOver(Intent i, HeldShare held) {
        if (i != null && (i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            opened(i);
            shared(i, held);
        } else if (held != null) {
            held.drop();
        }
        ActivityManager am = getSystemService(ActivityManager.class);
        if (am == null) return;
        for (ActivityManager.AppTask t : am.getAppTasks()) {
            try {
                ActivityManager.RecentTaskInfo info = t.getTaskInfo();
                int id = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? info.taskId : info.persistentId;
                if (id == getTaskId()) {
                    t.moveToFront();
                    return;
                }
            } catch (RuntimeException e) {
                // a task gone meanwhile: the next
            }
        }
    }

    /**
     * An intent from outside (an exported activity or receiver), or null: every extra read once here, so a value of a class this
     * app lacks (BadParcelableException) or a broken bundle ends this intent, never the process (a live call, push, the page).
     */
    @SuppressWarnings("deprecation")   // Bundle.get(String): the one untyped read API 28 to 35 share
    static Intent sane(Intent i) {
        if (i == null) return null;
        try {
            Bundle b = i.getExtras();
            if (b != null) for (String k : b.keySet()) b.get(k);
            return i;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** A ring's intent (ACTION_RING, ACTION_ANSWER) naming the call whose ring sounds now (CallService.ringing). */
    private static boolean ringing(Intent i) {
        String id = i.getStringExtra(CallService.EXTRA_CALL);
        return CallService.callId(id) && id.equals(CallService.ringing());
    }

    /** A notification's tap: its tag (checked: this activity is the launcher's, any app can start it) to the page, once. */
    private void opened(Intent i) {
        if (i != null && CallService.ACTION_RING.equals(i.getAction())) {
            // A ring's full-screen intent (a locked phone): this activity over the lock screen, the screen on, while the ring or
            // its call lasts (CallService.active; ringOver ends it). The page takes the ring from the receiver (its handoff).
            if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
            // This activity is exported (the launcher's): only the ring sounding now, by its call's id, shows over the lock screen.
            if (!ringing(i)) return;
            if (CallService.active()) overLock(true);
            return;
        }
        if (i != null && CallService.ACTION_ANSWER.equals(i.getAction()) && bridge != null) {
            // A ring's Answer: the ring stops; the page takes the call (the receiver's handoff first) and accepts it on arrival.
            // Answered on a locked phone: the call screen over the lock screen, while the call lasts.
            if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
            // Any app may start this activity: an Answer counts only for the ring sounding now (its call's id), never another.
            if (!ringing(i)) return;
            if (CallService.active()) overLock(true);
            String id = i.getStringExtra(CallService.EXTRA_CALL);
            i.removeExtra(CallService.EXTRA_CALL);
            CallService.ring(this, false, null);
            bridge.callAction("answer", id);
            return;
        }
        if (i == null || !SigeloBridge.OPEN.equals(i.getAction()) || bridge == null) return;
        // Opened again from the recent apps, a task a tap started brings that tap's intent back: that chat was opened then.
        if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        // Any app may start this activity with OPEN: only our notifications' taps carry this install's key.
        if (!SigeloBridge.openKey(this).equals(i.getStringExtra(SigeloBridge.EXTRA_OPEN_KEY))) return;
        String tag = i.getStringExtra(SigeloBridge.EXTRA_OPEN);
        i.removeExtra(SigeloBridge.EXTRA_OPEN);
        i.removeExtra(SigeloBridge.EXTRA_OPEN_KEY);
        bridge.opened(tag);
    }

    /**
     * A share from another app (the manifest's ACTION_SEND filter): to the bridge, which holds one at a time (a second replaces
     * it) and tells the page; a file as its copy (held, HeldShare.take), never its URI. The lock is asked as at any start or
     * return (onStart): the page stays hidden until then.
     */
    private void shared(Intent i, HeldShare held) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction()) || bridge == null) {
            if (held != null) held.drop();
            return;
        }
        // Opened again from the recent apps, the task's first intent comes back with it: that share was handled then.
        if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        bridge.shared(i, held);
    }

    /** Shown over the lock screen for a ring (overLock): never otherwise. */
    private boolean overLocked;
    /** Only the call's screen reachable (callOnlySync): the page told (SigeloBridge callOnly), Back to the home screen. */
    private boolean callOnly;
    /** Locked, the page shown for our ring or call (its call screen alone): callOnlySync. */
    private boolean callShown;

    /**
     * The call alone: whenever the app is locked (the page hidden, or shown for our ring or call: its call screen only), and
     * while this activity is over the lock screen for a ring with the phone still locked (no keyguard service: taken as
     * locked). The page is told before it shows. Looked at again at each change and while in front (tick).
     */
    private void callOnlySync() {
        KeyguardManager km = getSystemService(KeyguardManager.class);
        boolean on = locked || (overLocked && (km == null || km.isKeyguardLocked()));
        if (on != callOnly) {
            callOnly = on;
            if (bridge != null) bridge.callOnly(on);
            syncBack();
        }
        boolean shown = locked && CallService.active();
        if (shown == callShown) return;
        callShown = shown;
        if (web != null && locked) web.setVisibility(shown ? View.VISIBLE : View.INVISIBLE);
    }

    /**
     * A ring's launch (ACTION_RING, ACTION_ANSWER): this activity over the lock screen and the screen turned on (API 27+; the
     * full-screen intent alone leaves it behind the lock screen); off again once no ring or call is left (ringOver), so the
     * lock screen covers the app as before.
     */
    private void overLock(boolean on) {
        if (overLocked == on) return;
        overLocked = on;
        setShowWhenLocked(on);
        setTurnScreenOn(on);
        callOnlySync();
    }

    /** CallService: no ring and no call left; the activity running, if any, back under the lock screen. */
    static void ringOver() {
        MainActivity a = running.get();
        if (a != null && !a.handedOver) a.overLock(false);
    }

    /** Set by the bridge (secure, door) while a new identity's words are on screen: Back does nothing then. Else Back is the page's. */
    private volatile boolean door;
    /** The page's word (bridge "back", boot.mjs watchBack): Back would leave the app from here. Not yet said, or a page loading: false. */
    private boolean backRoot;
    /** Android 13+: the OnBackInvokedCallback (an Object: the type is API 33) and whether it is registered now. */
    private Object backCallback;
    private boolean backRegistered;

    void door(boolean on) {
        door = on;
        syncBack();
    }

    void backRoot(boolean root) {
        backRoot = root;
        syncBack();
    }

    /**
     * Predictive Back (Android 13+, the manifest's enableOnBackInvokedCallback; targetSdk 36 on Android 16 no longer calls
     * onBackPressed). The page's callback is registered while the page has somewhere to go back to (a sheet, a screen
     * before, the call screen, a page not yet loaded or not saying), while the door is shut, and when this activity is not
     * its task's root. Only on the first screen with nothing open is it removed: Back is then the system's, which plays its
     * animation to the home screen and moves the task back (Android 12+ does not finish a launcher's root activity), what
     * leave() does. The WebView gives no preview of a screen inside the page: there Back is plain, as before.
     */
    private void syncBack() {
        if (Build.VERSION.SDK_INT < 33 || handedOver) return;
        boolean want = door || callOnly || !backRoot || !isTaskRoot();
        if (want == backRegistered) return;
        if (backCallback == null) backCallback = (OnBackInvokedCallback) this::back;
        OnBackInvokedDispatcher d = getOnBackInvokedDispatcher();
        if (want) d.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, (OnBackInvokedCallback) backCallback);
        else d.unregisterOnBackInvokedCallback((OnBackInvokedCallback) backCallback);
        backRegistered = want;
    }

    /** Android 9 to 12L: the system's Back still arrives here (from 13 the callback above, syncBack). */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        back();
    }

    private void back() {
        if (door) return;
        // The call alone (callOnly): Back never reaches the page's other screens; the app goes to the background, the call on.
        if (callOnly) { moveTaskToBack(true); return; }
        // The page decides (ui.js sigeloBack: the call screen, a sheet, the screen before; "exit" on Chats, the first
        // screen). The WebView's own history is not asked first: a reload (Reload the app, a profile switch, a standby)
        // leaves the old page's entries behind it, and Back walked into them, loading the whole app again each time.
        // A page without the hook (no answer, or not loaded): its history, one screen per entry, as before.
        final WebView w = web;
        if (w == null) { leave(); return; }
        w.evaluateJavascript("typeof sigeloBack === 'function' ? sigeloBack() : null", (r) -> {
            if (w != web || door || "\"page\"".equals(r)) return;
            if (!"\"exit\"".equals(r) && w.canGoBack()) { w.goBack(); return; }
            leave();
        });
    }

    /** Back on the first screen: the app leaves. */
    @SuppressWarnings("deprecation")
    private void leave() {
        // Stay connected or Built in push: the page (and its connection) kept, the app only minimised.
        if (StayConnected.on(this) || UnifiedPush.BUILTIN.equals(UnifiedPush.mode(this))) moveTaskToBack(true);
        else super.onBackPressed();
    }

    /**
     * Android 15+ draws the window edge to edge: the frame padded by the system bars, the display cutout and the keyboard
     * (the larger of each side), so the page sits where it sat before and the keyboard still resizes it (adjustResize no
     * longer does it here). Behind the bars the window's background shows: the page's colour (bars).
     */
    private static void edgeToEdge(View frame) {
        frame.setOnApplyWindowInsetsListener((v, in) -> {
            Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (handedOver) return;   // a second instance waiting for its shared file's stream: no page, no lock of its own
        stoppedNow = false;
        // The receiver (design/push.md §8) asked to go: this page logs in again once it is gone. A page parked meanwhile (it did
        // not hand over in time: park) loads again from its start.
        Receiver.visible(this);
        if (parked && web != null) {
            parked = false;
            web.loadUrl(START);
        }
        // Away while our own prompt was up (the confirm screen hid this activity, or Home or the screen off meanwhile): judged
        // by its answer (authDone), since onActivityResult comes after onStart; a prompt that ended unanswered: judged now.
        if (awayAt >= 0 && awayAsking && prompting) askAwayAt = awayAt;
        else if (awayAt >= 0 && bridge != null && SystemClock.elapsedRealtime() - awayAt >= bridge.lockAfter() * 60_000L) due();
        awayAt = -1;
        // Our own prompt up (the confirm screen hid this activity): its answer comes in onActivityResult.
        if (locked && !prompting) lockNow();
    }

    @Override
    protected void onStop() {
        // Always: a prompt up now (a page's ask) may be left by Home or the screen off; its time away counts unless confirmed.
        awayAt = SystemClock.elapsedRealtime();
        awayAsking = prompting;
        stoppedNow = true;
        // Away: the receiver takes the session after Receiver.DELAY_MS (not for a rotation or a resize: the same page goes on;
        // not for a second instance that handed its share over: the page on the screen is the first's, and stays).
        if (!handedOver && !isChangingConfigurations()) Receiver.hidden(this);
        if (pipLeft) pipClosed();
        super.onStop();
    }

    /** The page unloaded (Receiver: it did not hand over within Receiver.GIVE_MS): its port and relay sessions closed now. */
    private boolean parked;

    static void park() {
        MainActivity a = running.get();
        if (a == null || a.web == null || a.bridge == null) return;
        a.parked = true;
        a.bridge.park();
        a.web.loadUrl("about:blank");
    }

    /** The page hidden and the screen lock asked. Nothing to ask (the lock off, no form yet, no screen lock on this phone): open. */
    private void lockNow() {
        KeyguardManager km = getSystemService(KeyguardManager.class);
        if (bridge == null || !bridge.lockOn() || bridge.mode() == null || km == null || !km.isDeviceSecure()) {
            showPage();
            return;
        }
        locked = true;
        if (pipOn) pipApply();   // never small while the lock is up
        if (web != null) web.setVisibility(View.INVISIBLE);
        applySecure();   // the locked window shows nothing secret: screenshots of it allowed
        callShown = false;
        callOnlySync();   // the page told call-only; shown again at once for our ring or call, its call screen alone
        if (lockAsk && afterAuth != null) {   // asked already, waiting or up: not twice
            askIfFree();
            return;
        }
        lockAsk = true;
        // Not confirmed: to the background, still locked; asked again when it comes back (onStart).
        confirmCredential(this::showPage, () -> moveTaskToBack(true));
    }

    /** Away long enough: locked now, a ring or a call on or not (callOnlySync shows its call screen alone meanwhile). */
    private void due() {
        locked = true;
        callOnlySync();
    }

    /**
     * In front, full size, and no ring or call of ours unless a person asked (the page's asks, Unlock): a prompt may come up now.
     * Another app's call never holds it (its audio mode is not looked at: the app stays whole during any other call).
     */
    private boolean mayAsk() {
        return resumedNow && !isInPictureInPictureMode() && (userWaits || !CallService.active());
    }

    private void showPage() {
        locked = false;
        callShown = false;
        callOnlySync();
        applySecure();   // a secret screen under the lock: guarded again before it shows
        if (pipOn) pipApply();   // auto-enter again, now that the page shows
        if (web != null) web.setVisibility(View.VISIBLE);
    }

    /**
     * The page's ask (SigeloBridge "unlock"), on this thread: ok at once when confirmed within CONFIRMED_MS (not when
     * forced: a payment above the pay limit) or no screen lock is set. Asked whether the app lock is on or off.
     */
    void unlock(Runnable ok, Runnable no, boolean force) {
        KeyguardManager km = getSystemService(KeyguardManager.class);
        boolean recent = !force && unlockedAt >= 0 && SystemClock.elapsedRealtime() - unlockedAt < CONFIRMED_MS;
        if (recent || km == null || !km.isDeviceSecure()) ok.run();
        else {
            userWaits = true;   // a person's ask (a guarded screen, a payment): during our call too
            confirmCredential(ok, no);
        }
    }

    /**
     * The locked call screen's Unlock (SigeloBridge "unlock" with app: a person's tap, never a call's own doing): the screen
     * lock asked now, our call live or ringing, the call untouched. Over the lock screen for a ring, the system's own unlock
     * first. Confirmed: the page whole (showPage), the call bar over it, as if unlocked before the call; ok. Not confirmed
     * during our call: the locked call screen stays (no); its auto ask still waits for the call's end. The system closed the
     * prompt (shut): said by the page, with Try again. A prompt up already: this tap's answer is its answer too.
     */
    void unlockApp(Runnable ok, Runnable no, Runnable shut) {
        KeyguardManager km = getSystemService(KeyguardManager.class);
        if (overLocked && km != null && km.isKeyguardLocked()) {
            km.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                @Override
                public void onDismissSucceeded() {
                    callOnlySync();
                    unlockApp(ok, no, shut);
                }

                @Override
                public void onDismissCancelled() {
                    no.run();
                }

                @Override
                public void onDismissError() {
                    shut.run();
                }
            });
            return;
        }
        if (!locked) {
            ok.run();
            return;
        }
        if (km == null || !km.isDeviceSecure()) {
            showPage();
            ok.run();
            return;
        }
        tapOk = both(tapOk, ok);
        tapNo = both(tapNo, no);
        tapShut = both(tapShut, shut);
        tapping = true;
        if (prompting) return;   // the prompt up already (the lock's own, a page's ask): its answer is this tap's
        raise();
    }

    private static Runnable both(Runnable a, Runnable b) {
        return a == null ? b : () -> {
            a.run();
            b.run();
        };
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (handedOver) return;
        resumedNow = true;
        if (pipLeft) pipBack();
        tick();   // an ask that waited (a call, the small window, the app away) comes up now if it may
        // The lifecycle contract (apps/android/README.md): the WebView resumed (the page visible again), then the page told
        // {ev:"foreground", on:true}: its chat on the screen is seen from here, read and its notification removed.
        if (web != null) web.onResume();
        if (bridge != null) bridge.foreground(true);
        UnifiedPush.seen(this);   // a push wake's notification: the app is open, the page fetches
    }

    @Override
    protected void onPause() {
        if (handedOver) {
            super.onPause();
            return;
        }
        resumedNow = false;
        ui.removeCallbacks(ticker);
        // The page told first ({ev:"foreground", on:false}): from here nothing on its screen is seen, so a message for the chat
        // it shows raises a notification and is not marked read. Then the WebView paused (document.visibilityState "hidden"):
        // animations only, the page's JavaScript (the carrier) runs on. In the small window not paused: the video plays.
        if (bridge != null) bridge.foreground(false);
        if (web != null && !isInPictureInPictureMode()) web.onPause();
        StayConnected.follow(this, StayConnected.on(this));
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (handedOver) {
            super.onDestroy();
            return;
        }
        if (running.get() == this) running = new WeakReference<>(null);
        if (isFinishing()) StayConnected.follow(this, false);
        if (pipReceiver != null) unregisterReceiver(pipReceiver);
        pipReceiver = null;
        watchNetwork(false);
        ui.removeCallbacks(ticker);
        if (authSignal != null) authSignal.cancel();   // a prompt of this activity's: gone with it
        if (bridge != null) bridge.close();
        if (web != null) web.destroy();
        web = null;
        super.onDestroy();
    }

    // ---------------------------------------------------------------- the page's files

    /** A request of the page: a file of assets/web/ when it is ours, else an empty refusal (nothing reaches the network). */
    WebResourceResponse serve(WebResourceRequest r) {
        Uri u = r.getUrl();
        String path = u.getPath();
        // A file the page sends, by range (BigFiles: the doc a pick or a photo gave; 409 once it changed).
        if (ours(u) && "GET".equals(r.getMethod()) && path != null && path.startsWith("/.big/") && bridge != null) return bridge.big.range(u, HEADERS);
        return asset(this, r);
    }

    /** A file of assets/web/ for any page of ours (this activity's, the receiver's: Receiver.java), else an empty refusal. */
    static WebResourceResponse asset(Context c, WebResourceRequest r) {
        Uri u = r.getUrl();
        if (!ours(u)) return refuse(404, "Not Found");
        if (!"GET".equals(r.getMethod())) return refuse(405, "Method Not Allowed");
        String path = u.getPath();
        if (path != null && path.startsWith("/.big/")) return refuse(404, "Not Found");
        if (path == null || path.equals("/")) path = "/index.html";
        if (!SAFE_PATH.matcher(path).matches() || path.contains("..") || path.contains("//")) return refuse(404, "Not Found");
        int dot = path.lastIndexOf('.');
        String type = dot < 0 ? null : TYPES.get(path.substring(dot + 1).toLowerCase(Locale.ROOT));
        if (type == null) return refuse(404, "Not Found");
        InputStream in;
        try {
            in = c.getAssets().open("web" + path);
        } catch (IOException e) {
            return refuse(404, "Not Found");
        }
        String charset = type.startsWith("text/") || type.endsWith("json") || type.endsWith("xml") ? "utf-8" : null;
        return new WebResourceResponse(type, charset, 200, "OK", HEADERS, in);
    }

    private static WebResourceResponse refuse(int status, String reason) {
        return new WebResourceResponse("text/plain", "utf-8", status, reason, HEADERS, new ByteArrayInputStream(new byte[0]));
    }

    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            return serve(r);
        }

        @Override
        public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
            // A page loading (a start, Reload the app, a profile switch): Back is the page's until it says otherwise.
            if (v == web) backRoot(false);
            if (v == web) keyboardPrivate(false);   // a new page: no field has the focus yet
            // No player in a page loading: never small until it says so.
            if (v == web) pip(false, false, 16, 9, false);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (ours(u)) return false;
            String scheme = u.getScheme();
            // A link elsewhere: to the browser, when the user tapped it; never in this WebView. The page asks first (ui.js
            // linkAsk, "Open this link?"): only that sheet's Open link (and About's own two addresses) navigates here.
            if (r.isForMainFrame() && r.hasGesture() && ("https".equals(scheme) || "http".equals(scheme))) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException e) {
                    // no browser: nothing opens
                }
            }
            // A payment handed to another Monero app (ui.js pay-other: Open my Monero app), tapped: the app that takes monero: URIs.
            if (r.isForMainFrame() && r.hasGesture() && "monero".equals(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (ActivityNotFoundException e) {
                    // no Monero app: nothing opens; the page offers Copy address, Copy amount and the QR
                }
            }
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            // The page's process ended (killed for memory, or crashed): a new WebView, not a crash of the app.
            if (v == web) {
                bridge.close();
                web = null;
                v.destroy();
                recreate();
            }
            return true;
        }
    }

    // ---------------------------------------------------------------- camera, files, the screen lock

    private final class Chrome extends WebChromeClient {
        /** The page's start line ("sigelo: ready <version>", "sigelo: fatal <reason>": app.mjs, ui.js) in logcat, tag sigelo, for the
         *  emulator smoke (apps/web/smoke). true: handled, so the WebView does not copy every other console line into logcat. */
        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            if (m.message() != null && m.message().startsWith("sigelo: ")) Log.i("sigelo", m.message());
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest req) {
            String[] res = req.getResources();
            // The microphone (a voice message): audio only, our origin only, granted at once when RECORD_AUDIO is (the page
            // asked it through the bridge first, "mic": one dialog, not two); without it denied, never a second prompt.
            boolean audio = res.length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res[0]);
            if (audio && ours(req.getOrigin())) {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) req.grant(res);
                else req.deny();
                return;
            }
            boolean video = res.length == 1 && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res[0]);
            if (!video || !ours(req.getOrigin())) {
                req.deny();
                return;
            }
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                req.grant(res);
                return;
            }
            if (pendingCamera != null) pendingCamera.deny();
            pendingCamera = req;
            asking(Manifest.permission.CAMERA);
            requestPermissions(new String[] {Manifest.permission.CAMERA}, REQ_CAMERA);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest req) {
            if (pendingCamera == req) pendingCamera = null;
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(null);
            pendingFiles = cb;
            // A page's <input type=file>: multiple takes several; accept with pictures or videos only (a profile picture, a QR's
            // image) opens the gallery (BigFiles.galleryIntents), anything else the file manager.
            boolean multiple = p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
            String[] types = mimeTypes(p.getAcceptTypes());
            List<Intent> tries = new ArrayList<>();
            String media = mediaOnly(types);
            if (media != null) tries.addAll(BigFiles.galleryIntents(multiple, media.isEmpty() ? null : media));
            Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
            if (types.length == 1) {
                i.setType(types[0]);
            } else {
                i.setType("*/*");
                if (types.length > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, types);
            }
            tries.add(i);
            for (Intent x : tries) {
                try {
                    startActivityForResult(x, REQ_FILE);
                    return true;
                } catch (ActivityNotFoundException e) {
                    // the next way
                }
            }
            pendingFiles = null;
            cb.onReceiveValue(null);
            return true;
        }
    }

    /**
     * The picker's types from a file input's accept list: MIME types as they are; an extension
     * (".json") means any type, since what a document provider calls a .json file varies.
     */
    /**
     * The gallery's one type for these accept types: "image/*" or "video/*" when they are all pictures or all videos (a single
     * exact type as itself), "" when they mix the two, null when any is something else (the file manager then).
     */
    static String mediaOnly(String[] types) {
        if (types.length == 0) return null;
        boolean img = false, vid = false;
        for (String t : types) {
            if (t.startsWith("image/")) img = true;
            else if (t.startsWith("video/")) vid = true;
            else return null;
        }
        if (img && vid) return "";
        if (types.length == 1) return types[0];
        return img ? "image/*" : "video/*";
    }

    /** What a chooser returned: several (ClipData, multiple) or one (getData), null when cancelled. */
    static Uri[] chosen(int result, Intent data) {
        if (result != Activity.RESULT_OK || data == null) return null;
        List<Uri> us = new ArrayList<>();
        android.content.ClipData clip = data.getClipData();
        if (clip != null) for (int k = 0; k < clip.getItemCount(); k++) if (clip.getItemAt(k).getUri() != null) us.add(clip.getItemAt(k).getUri());
        if (us.isEmpty() && data.getData() != null) us.add(data.getData());
        return us.isEmpty() ? null : us.toArray(new Uri[0]);
    }

    static String[] mimeTypes(String[] accept) {
        List<String> out = new ArrayList<>();
        if (accept != null) {
            for (String a : accept) {
                if (a == null) continue;
                for (String t : a.split(",")) {
                    t = t.trim().toLowerCase(Locale.ROOT);
                    if (t.isEmpty()) continue;
                    if (t.startsWith(".")) return new String[0];
                    if (t.contains("/") && !out.contains(t)) out.add(t);
                }
            }
        }
        return out.toArray(new String[0]);
    }

    // ---------------------------------------------------------------- permissions: asked at the moment of need, never refused for good
    // (0.1.17): a control asks Android again while it still asks; once it stops (refused twice, or "don't ask again"), the
    // page opens this app's settings page with one line naming the switch (open-settings). Each ask is remembered here,
    // since shouldShowRequestPermissionRationale is false both before the first ask and once Android stops asking.

    /** Asking `perm` now: remembered, so a later refusal can be told from a first ask. */
    void asking(String perm) {
        getSharedPreferences("sigelo-permissions", MODE_PRIVATE).edit().putBoolean(perm, true).apply();
    }
    /** Android no longer shows the prompt for `perm`: asked before, refused, and no rationale wanted. */
    boolean blocked(String perm) {
        return checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED && getSharedPreferences("sigelo-permissions", MODE_PRIVATE).getBoolean(perm, false)
            && !shouldShowRequestPermissionRationale(perm);
    }
    /** This app's page in the system settings (Permissions, Notifications). */
    void openSettings() {
        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getPackageName(), null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
    /**
     * Notifications are refused for good: POST_NOTIFICATIONS blocked, turned off in the system's settings, or the messages
     * channel turned off there (no prompt fixes any of the three: the page opens the app's settings).
     */
    boolean notificationsBlocked() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        boolean granted = Build.VERSION.SDK_INT < 33 || checkSelfPermission(POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        return (Build.VERSION.SDK_INT >= 33 && blocked(POST_NOTIFICATIONS)) || (nm != null && !nm.areNotificationsEnabled() && granted) || (granted && SigeloBridge.channelOff(this));
    }

    /**
     * Notifications may be shown: POST_NOTIFICATIONS granted (Android 13+), not turned off in the system's settings, and the
     * messages channel not turned off there either (a channel at importance none posts nothing, silently: before 2026-12-05
     * the page took that for allowed).
     */
    boolean notificationsAllowed() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        boolean granted = Build.VERSION.SDK_INT < 33 || checkSelfPermission(POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        return granted && nm != null && nm.areNotificationsEnabled() && !SigeloBridge.channelOff(this);
    }

    /** Allowed, but the messages channel was set below default importance in the system's settings: shown with no sound and no banner. */
    boolean notificationsQuiet() {
        int i = SigeloBridge.channelImportance(this);
        return notificationsAllowed() && i >= 0 && i < NotificationManager.IMPORTANCE_DEFAULT;
    }

    /** The page's ask for notifications: POST_NOTIFICATIONS requested when not granted (Android 13+); answer(allowed), on this thread. */
    void askNotifications(Consumer<Boolean> answer) {
        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            answer.accept(notificationsAllowed());
            return;
        }
        // Android shows no prompt any more: the page opens the settings page instead.
        if (blocked(POST_NOTIFICATIONS)) {
            answer.accept(false);
            return;
        }
        pendingNotify.add(answer);
        // One request up at a time: a second ask waits for its answer.
        if (pendingNotify.size() == 1) {
            asking(POST_NOTIFICATIONS);
            requestPermissions(new String[] {POST_NOTIFICATIONS}, REQ_NOTIFY);
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] grants) {
        if (bridge != null && bridge.big.permission(req, grants)) return;
        if (req == REQ_NOTIFY) {
            List<Consumer<Boolean>> waiting = new ArrayList<>(pendingNotify);
            pendingNotify.clear();
            boolean granted = grants.length == 1 && grants[0] == PackageManager.PERMISSION_GRANTED && notificationsAllowed();
            for (Consumer<Boolean> a : waiting) a.accept(granted);
            return;
        }
        if (req != REQ_CAMERA) {
            super.onRequestPermissionsResult(req, perms, grants);
            return;
        }
        PermissionRequest p = pendingCamera;
        pendingCamera = null;
        if (p == null) return;
        if (grants.length == 1 && grants[0] == PackageManager.PERMISSION_GRANTED) p.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else p.deny();
    }

    /**
     * The screen lock, for the FULL identity's key (valid 5 minutes after): ok or no runs on this thread, once. No screen lock
     * set: no at once. A second ask while one waits or is up joins it (one answer for both). The prompt comes up only when
     * the app may ask (mayAsk); until then the ask waits (askIfFree, tick).
     */
    void confirmCredential(Runnable ok, Runnable no) {
        KeyguardManager km = getSystemService(KeyguardManager.class);
        if (km == null || !km.isDeviceSecure()) {
            no.run();
            return;
        }
        if (afterAuth != null) {
            Runnable ok0 = afterAuth, no0 = authCancelled;
            afterAuth = () -> {
                ok0.run();
                ok.run();
            };
            authCancelled = () -> {
                no0.run();
                no.run();
            };
            askIfFree();
            return;
        }
        afterAuth = ok;
        authCancelled = no;
        askIfFree();
    }

    /** The waiting ask up now if it may (mayAsk); else it waits, the reason said while a call holds it, looked at again in front. */
    private void askIfFree() {
        if (afterAuth == null || prompting) return;
        if (mayAsk()) {
            raise();
            return;
        }
        if (resumedNow) {
            ui.removeCallbacks(ticker);
            ui.postDelayed(ticker, WAIT_MS);
        }
    }

    /** The prompt up now: the platform's BiometricPrompt (Android 10+), else the confirm screen. */
    private void raise() {
        prompting = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && biometric()) return;
        credentialScreen();
    }

    /** In front: the call alone looked at again (our ring or call ended, the phone unlocked meanwhile), a waiting ask raised; again in WAIT_MS while one waits. */
    private void tick() {
        ui.removeCallbacks(ticker);
        if (!resumedNow) return;
        callOnlySync();   // our ring or call ended: the page hidden again; the phone unlocked meanwhile
        askIfFree();
        if (callOnly) ui.postDelayed(ticker, WAIT_MS);
    }

    /** The prompt's errors that end it as not confirmed (the person's no, or no answer; no negative button: the screen lock is offered); BIOMETRIC_ERROR_CANCELED is the system's. */
    private static boolean refused(int code) {
        return code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED || code == BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT;
    }

    /** What the prompt takes: the FULL key's own (AUTH_DEVICE_CREDENTIAL | AUTH_BIOMETRIC_STRONG); a weak biometric does not open it. */
    private static final int AUTHENTICATORS = BiometricManager.Authenticators.DEVICE_CREDENTIAL | BiometricManager.Authenticators.BIOMETRIC_STRONG;

    /**
     * Android 10+: the platform's BiometricPrompt, the screen lock or a strong biometric. → false: it cannot ask here (the
     * confirm screen instead). An error that says it cannot authenticate (no sensor, none enrolled, a lockout, the hardware
     * busy) falls back to the confirm screen too; the system's cancel (the app left the screen, a call came) waits for the next
     * time in front, unless the app is still there to ask (then: not confirmed, as a no).
     */
    @SuppressWarnings("deprecation")   // setDeviceCredentialAllowed: Android 10's way; setAllowedAuthenticators from Android 11
    private boolean biometric() {
        BiometricPrompt.Builder b = new BiometricPrompt.Builder(this).setTitle(getString(R.string.app_name)).setSubtitle(getString(R.string.unlock_identity));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricManager bm = getSystemService(BiometricManager.class);
            if (bm == null || bm.canAuthenticate(AUTHENTICATORS) != BiometricManager.BIOMETRIC_SUCCESS) return false;
            b.setAllowedAuthenticators(AUTHENTICATORS);
        } else {
            b.setDeviceCredentialAllowed(true);
        }
        CancellationSignal signal = new CancellationSignal();
        authSignal = signal;
        try {
            b.build().authenticate(signal, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
                    if (authSignal == signal) authDone(true);
                }

                @Override
                public void onAuthenticationError(int code, CharSequence why) {
                    if (authSignal != signal) return;
                    authSignal = null;
                    if (refused(code)) authDone(false);
                    else if (code != BiometricPrompt.BIOMETRIC_ERROR_CANCELED) credentialScreen();
                    else if (tapping) tapClosed();   // Unlock's prompt closed by the system (the call's screen, the app left): said, Try again
                    else if (mayAsk()) authDone(false);
                    else prompting = false;   // asked again once in front with no ring or call of ours (tick)
                }
            });
        } catch (RuntimeException e) {
            authSignal = null;
            return false;
        }
        return true;
    }

    /** The confirm screen (KeyguardManager's), where BiometricPrompt cannot ask: Android 9, or no way it takes. */
    @SuppressWarnings("deprecation")   // createConfirmDeviceCredentialIntent: the fallback only
    private void credentialScreen() {
        KeyguardManager km = getSystemService(KeyguardManager.class);
        Intent i = km == null ? null : km.createConfirmDeviceCredentialIntent(getString(R.string.app_name), getString(R.string.unlock_identity));
        if (i == null) {
            authDone(false);
            return;
        }
        try {
            startActivityForResult(i, REQ_AUTH);
        } catch (ActivityNotFoundException e) {
            authDone(false);
        }
    }

    /** Unlock's prompt closed by the system, not by the person: its tap told (the page says it, Try again); a waiting ask goes on waiting. */
    private void tapClosed() {
        Runnable shut = tapShut;
        tapping = prompting = false;
        tapOk = tapNo = tapShut = null;
        authSignal = null;
        if (shut != null) shut.run();
    }

    /** The one answer: every merged asker told, the next ask starts afresh. */
    private void authDone(boolean yes) {
        boolean tap = tapping;
        Runnable tOk = tapOk, tNo = tapNo;
        tapping = false;
        tapOk = tapNo = tapShut = null;
        // Unlock not confirmed while our call lasts: the locked call screen stays, the app lock's own ask waits on for its end.
        if (tap && !yes && CallService.active()) {
            prompting = false;
            authSignal = null;
            if (tNo != null) tNo.run();
            return;
        }
        Runnable ok = afterAuth, no = authCancelled;
        afterAuth = authCancelled = null;
        prompting = lockAsk = userWaits = false;
        authSignal = null;
        if (yes) unlockedAt = SystemClock.elapsedRealtime();
        long away = askAwayAt;
        askAwayAt = -1;
        if (yes && ok != null) ok.run();
        else if (!yes && no != null) no.run();
        if (tap && yes && locked) showPage();   // Unlock confirmed: the page whole, the call on
        if (yes && tOk != null) tOk.run();
        else if (!yes && tNo != null) tNo.run();
        // Not confirmed, and away that long since the prompt hid the page: the app lock now (the page hidden until a confirmed
        // unlock; a no again sends it to the background, asked again at the return).
        if (!yes && !locked && away >= 0 && bridge != null && SystemClock.elapsedRealtime() - away >= bridge.lockAfter() * 60_000L) {
            due();
            lockNow();
        }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        if (req == REQ_FILE) {
            ValueCallback<Uri[]> cb = pendingFiles;
            pendingFiles = null;
            // parseResult reads getData() alone: several chosen come as ClipData (chosen).
            if (cb != null) cb.onReceiveValue(chosen(result, data));
            return;
        }
        if (bridge != null && bridge.bigResult(req, result, data)) return;
        if (req == REQ_AUTH) {
            authDone(result == RESULT_OK);
            return;
        }
        super.onActivityResult(req, result, data);
    }

    // ---------------------------------------------------------------- the page's asks of the window

    /** Settings → About's "Reload the app" (SigeloBridge "reload"; the action bar's menu before): the page again from its start. */
    void reload() {
        if (web != null) web.loadUrl(START);
    }

    /**
     * The status and navigation bars in the page's own background (SigeloBridge "bars": its theme and colour, the
     * system's day and night), the window's too (seen while the page is hidden for the lock): dark icons on a light
     * colour, light ones on a dark colour. Android 15+: the bars are see-through (edge to edge), the window's colour shows
     * behind them and the colour setters do nothing; the icons' appearance still applies.
     */
    @SuppressWarnings("deprecation")   // the bars' colours and the light-bar flags: what API 28 to 34 share without AndroidX
    void bars(int colour) {
        Window w = getWindow();
        w.setStatusBarColor(colour);
        w.setNavigationBarColor(colour);
        w.setBackgroundDrawable(new ColorDrawable(colour));
        boolean light = Color.luminance(colour) > 0.5f;
        View d = w.getDecorView();
        int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        d.setSystemUiVisibility(light ? d.getSystemUiVisibility() | flags : d.getSystemUiVisibility() & ~flags);
        // Android 11+: the theme's light bars are the insets controller's, which the flags above do not undo alone.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && w.getInsetsController() != null) w.getInsetsController().setSystemBarsAppearance(light ? LIGHT_BARS : 0, LIGHT_BARS);
    }

    // ---------------------------------------------------------------- picture in picture (the page's player)

    /** May the app go small (the page's word), is its video playing, its size; the picture's rect in the window; elapsedRealtime it went small. */
    private boolean pipOn, pipPlaying, pipLeft;
    /** Between onResume and onPause; between onStop and onStart (out of the small window: which way it went, in any order). */
    private boolean resumedNow, stoppedNow;
    private int pipW = 16, pipH = 9;
    private Rect pipRect;
    private long pipAt = -1;
    private BroadcastReceiver pipReceiver;

    /** The small window's Play and Pause (pipAction): broadcast to this process only, then to the page as {ev:"pip-action"}. */
    private void pipListen() {
        pipReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                if (sane(i) == null || !PIP_KEY.equals(i.getStringExtra(EXTRA_PIP_KEY))) return;
                String a = i.getStringExtra(EXTRA_PIP);
                if (bridge != null && ("play".equals(a) || "pause".equals(a))) bridge.pipAction(a);
            }
        };
        IntentFilter f = new IntentFilter(PIP_ACTION);
        // Before Android 13 a runtime receiver is exported: PIP_KEY tells our own PendingIntents from another app's broadcast.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) registerReceiver(pipReceiver, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(pipReceiver, f);
    }

    /** Picture in picture on this phone (a device may leave it out, or the user turned it off for the app). */
    private boolean pipSupported() {
        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    /** A call's audio on this phone (ours, CallService's mode; or another app's, or the system's own): never small then. */
    private boolean callAudio() {
        AudioManager am = getSystemService(AudioManager.class);
        return am != null && am.getMode() != AudioManager.MODE_NORMAL;
    }

    /**
     * The page's word (SigeloBridge "pip", main thread): on while a video is ready in its player and no call is live or ringing,
     * playing or not, the video's size; enter: small now (the player's button). → false: no picture in picture here.
     */
    boolean pip(boolean on, boolean playing, int w, int h, boolean enter) {
        if (!pipSupported()) {
            pipOn = pipPlaying = false;
            return false;
        }
        pipOn = on;
        pipPlaying = on && playing;
        if (on) {
            pipW = w;
            pipH = h;
        } else {
            pipRect = null;
        }
        pipApply();
        if (on && enter) pipEnter();
        return true;
    }

    /** Where the video's picture sits in the page (CSS px; SigeloBridge "pip-rect"): in the window's pixels, the shrink's start. */
    void pipRect(int x, int y, int w, int h) {
        if (web == null) return;
        float k = getResources().getDisplayMetrics().density;   // the page's viewport is the device's width: 1 CSS px = density px
        int[] at = new int[2];
        web.getLocationInWindow(at);
        pipRect = new Rect(at[0] + Math.round(x * k), at[1] + Math.round(y * k), at[0] + Math.round((x + w) * k), at[1] + Math.round((y + h) * k));
        if (pipOn) pipApply();
    }

    /** The small window's one action: Pause while the video plays, Play while it is paused. */
    private RemoteAction pipAction(boolean playing) {
        Intent i = new Intent(PIP_ACTION).setPackage(getPackageName()).putExtra(EXTRA_PIP, playing ? "pause" : "play").putExtra(EXTRA_PIP_KEY, PIP_KEY);
        PendingIntent pi = PendingIntent.getBroadcast(this, playing ? REQ_PIP_PAUSE : REQ_PIP_PLAY, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String label = getString(playing ? R.string.pip_pause : R.string.pip_play);
        return new RemoteAction(Icon.createWithResource(this, playing ? R.drawable.ic_pip_pause : R.drawable.ic_pip_play), label, label, pi);
    }

    /** The window's parameters now: the video's aspect (kept inside Android's limits), the rect, the action; Android 12+ auto-enter while it plays. */
    private PictureInPictureParams pipParams() {
        int w = pipW, h = pipH;
        if ((long) w * PIP_SHORT > (long) h * PIP_LONG) {
            w = PIP_LONG;
            h = PIP_SHORT;
        } else if ((long) h * PIP_SHORT > (long) w * PIP_LONG) {
            w = PIP_SHORT;
            h = PIP_LONG;
        }
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder().setAspectRatio(new Rational(w, h))
                .setActions(Collections.singletonList(pipAction(pipPlaying)));
        if (pipRect != null) b.setSourceRectHint(pipRect);
        boolean auto = pipOn && pipPlaying && !locked && !callAudio();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setAutoEnterEnabled(auto).setSeamlessResizeEnabled(false);
        return b.build();
    }

    private void pipApply() {
        try {
            setPictureInPictureParams(pipParams());
        } catch (IllegalArgumentException | IllegalStateException e) {
            // refused (a size Android will not take, or the activity going): as it was
        }
    }

    /** Small now, if the page allows it and nothing forbids it (the lock up, a call's audio). */
    private void pipEnter() {
        if (!pipOn || locked || callAudio() || isInPictureInPictureMode()) return;
        try {
            enterPictureInPictureMode(pipParams());
        } catch (IllegalArgumentException | IllegalStateException e) {
            // not now (Android refused it): the app leaves as it would have
        }
    }

    /** Home (or Recents) while a video plays: small. Android 12+ goes small by itself (setAutoEnterEnabled), so not twice. */
    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT < 31 && pipPlaying) pipEnter();   // 31: Android 12, VERSION_CODES.S
    }

    @Override
    public void onPictureInPictureModeChanged(boolean in, Configuration c) {
        super.onPictureInPictureModeChanged(in, c);
        if (handedOver) return;
        if (bridge != null) bridge.pipChanged(in);
        if (in) {
            pipAt = SystemClock.elapsedRealtime();
            pipLeft = false;
        } else if (resumedNow) {
            pipBack();        // tapped back to full screen, resumed already
        } else if (stoppedNow) {
            pipClosed();      // dismissed, stopped already
        } else {
            pipLeft = true;   // the one that follows says which: onResume (full screen) or onStop (dismissed)
        }
    }

    /** The small window dismissed: playback ends ({ev:"pip-action", action:"close"}); away since it went small. */
    private void pipClosed() {
        pipLeft = false;
        if (pipAt >= 0) awayAt = awayAt >= 0 ? Math.min(awayAt, pipAt) : pipAt;
        pipAt = -1;
        if (bridge != null) bridge.pipAction("close");
    }

    /** Back to full screen from the small window: the screen lock asked as at a return, when away that long since it went small. */
    private void pipBack() {
        pipLeft = false;
        if (pipAt >= 0 && bridge != null && SystemClock.elapsedRealtime() - pipAt >= bridge.lockAfter() * 60_000L) due();
        pipAt = -1;
        if (locked && !prompting) lockNow();
    }

    /** The page's word (SigeloBridge "secure"): a secret screen is up (UI-API.md "Secret screens"). */
    private boolean secureWanted;

    void secure(boolean on) {
        secureWanted = on;
        applySecure();
    }

    /** The app lock turned on or off (SigeloBridge "lock"): the recents snapshot allowed or not from now. */
    void lockChanged() {
        applySecure();
    }

    /**
     * FLAG_SECURE while a secret screen is up and the page shows (no screenshot, no recording, a blank recents thumbnail; from API 33
     * the recents screenshot refused too); off while the lock hides the page: nothing secret is on the locked window, and people
     * show its errors when they ask for help. The recents screenshot stays refused while the page holds a secret screen.
     */
    private void applySecure() {
        if (secureWanted && !locked) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        // With the app lock on, never: the snapshot would show the last chat in the recent apps after the lock is due.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(!secureWanted && !(bridge != null && bridge.lockOn()));
    }

    /**
     * The page's word (SigeloBridge "keyboard-private", boot.mjs): a password or words field has the focus. The input connection
     * made again (restartInput) so the keyboard takes IME_FLAG_NO_PERSONALIZED_LEARNING now, and drops it once off.
     */
    private volatile boolean keyboardPrivate;

    void keyboardPrivate(boolean on) {
        if (keyboardPrivate == on) return;
        keyboardPrivate = on;
        InputMethodManager imm = getSystemService(InputMethodManager.class);
        if (imm != null && web != null) imm.restartInput(web);
    }

    void modeChanged() {
        // The first run's screens are behind it now: Back must not walk into them after the reload.
        if (web != null) web.clearHistory();
    }
}
