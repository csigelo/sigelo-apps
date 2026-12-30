// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.ConsoleMessage;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The receiver (design/push.md §8): while the activity is away, a second page takes the relay session, in a WebView made here
 * and never attached to a window. Chromium freezes a hidden page a minute after it was hidden; a WebView never attached counts as
 * visible (android_webview BrowserViewRenderer::IsClientVisible, !was_attached_) and is never frozen. It runs only while Built in
 * push's service runs (PushClient), in this process, so it shares the activity's storage, keys and Web Locks. Its page is
 * index.html?receiver=1 (apps/web/receiver.mjs): the carrier alone; its bridge (SigeloBridge made with no activity) answers
 * RECEIVER_OPS only.
 *
 * The handoff, on the main thread; the two pages are its parties, exactly one logged in at a time:
 *   MAIN     the activity's page holds the session (or none runs). The activity stopped (MainActivity.onStop) and
 *            DELAY_MS gone by → GIVING: {ev:"handoff", to:"receiver"} to it (no page there: the receiver at once).
 *   GIVING   waiting for it: op receiver {start: true, profile, identity?, gen} (gen: this handoff's; another's starts nothing) → RUNNING (the identity's bytes held until the
 *            receiver's hello, then zeroed); {start: false} (a call) → MAIN; nothing within GIVE_MS → the page parked
 *            (MainActivity.park: its port and sessions closed, the page unloaded, loaded again at the activity's return) →
 *            RUNNING. The activity back meanwhile → MAIN, and that page told {ev:"handoff", to:"main"}.
 *   RUNNING  the receiver's page loads, says hello, logs in ({up: true}) or cannot ({up: false, why}: destroyed → MAIN); its
 *            connection lost later {down: true}, back {up: true}.
 *            The activity back (onStart), or its page asking {stop: true} → TAKING.
 *   TAKING   {ev:"handoff", to:"main"} to the receiver; {released: true}, or TAKE_MS → destroyed → MAIN, and the activity's
 *            page told {ev:"handoff", to:"main"} (its {stop} asks answered).
 * The service stopped (push mode changed, Android ended it) destroys the receiver at once. A push wake while RUNNING goes to the
 * receiver's page (SigeloBridge.wake: its WAKE_ACK_MS, then "New message" here); one while none runs and no activity's page is
 * there starts it and waits for its login up to BOOT_MS (else shown here, UnifiedPush.shown).
 *
 * SharedPreferences "sigelo": receiver_profile (the profile the activity's page last allowed: op receiver {allow}; none: no
 * receiver), receiver_* the facts Check shows (NotifyCheck.state).
 */
final class Receiver {
    static final int MAIN = 0, GIVING = 1, RUNNING = 2, TAKING = 3;
    private static final String[] NAMES = {"main", "giving", "running", "taking"};
    /** The activity away this long before the handoff (a short switch keeps its page; Chromium freezes it after 60 s). */
    static final long DELAY_MS = 20_000L;
    /** The activity's page has this long to log out and commit; the receiver this long to release. */
    static final long GIVE_MS = 15_000L, TAKE_MS = 5_000L;
    /** A wake waits this long for a receiver started for it to log in; the CPU held that long and BOOT_HOLD_MS more (its fallback not deferred past a suspend). */
    static final long BOOT_MS = 30_000L, BOOT_HOLD_MS = 5_000L;
    static final String PROFILE = "receiver_profile", UP_AT = "receiver_up_at", HAND_AT = "receiver_hand_at", HAND_HOW = "receiver_hand_how",
            TOOK = "receiver_took", WHY = "receiver_why", TEST_DUE = "receiver_test_due", TEST_FIRED = "receiver_test_fired",
            TEST_SHOWN = "receiver_test_shown";
    /** A receiver that failed while away is tried again after DELAY_MS, twice as late at each failure in a row, at most this. */
    static final long RETRY_MAX_MS = 30 * 60_000L;
    /** A test of the receiver counts for this long after its tap (the user leaves the app; DELAY_MS later it logs in). */
    static final long TEST_MS = 10 * 60_000L;
    private static final List<String> WHYS = Arrays.asList("locked", "identity", "busy", "restore", "profile");

    /** What a bridge's op receiver answers through (SigeloBridge). */
    interface Answer {
        void ok(JSONObject o);

        void no(String why);
    }

    private static final Handler MAIN_THREAD = new Handler(Looper.getMainLooper());
    private static Context app;
    private static int state = MAIN;
    /** The activity on the screen (MainActivity onStart to onStop). */
    private static boolean shown;
    private static long hiddenAt;
    private static WebView view;
    private static SigeloBridge page;
    /** up: its page connected now ({up: true}, until {down: true}); loggedIn: it logged in once (a wake goes to its page). */
    private static boolean up, loggedIn;
    private static byte[] identity;
    private static String profile;
    private static WebPush.Wake pendingWake;
    /**
     * The handoff's generation: one more at each handoff to the receiver (give) and at each return of the activity (visible). The
     * activity's page names it in its op receiver {start}; one naming another answers a handoff that ended meanwhile (the activity
     * back, maybe gone again) and starts nothing: that page logs in again (a late start must not start a receiver while the
     * activity's new router is logged in).
     */
    private static int gen;
    /** Receivers failed in a row while away (gone "failed"): the next try's delay. Reset at a login and at the activity's return. */
    private static int fails;
    private static final List<Answer> stops = new ArrayList<>();

    private static final Runnable GIVE = Receiver::give;
    private static final Runnable GIVE_OVER = () -> {
        if (state != GIVING) return;
        MainActivity.park();
        start("timeout");
    };
    // The receiver did not release within TAKE_MS on the activity's return: its own word ("unreleased"), not the activity's
    // page late to hand over ("timeout", GIVE_OVER).
    private static final Runnable TAKE_OVER = () -> {
        if (state == TAKING) gone("unreleased");
    };
    private static final Runnable BOOT_OVER = () -> {
        WebPush.Wake w = pendingWake;
        pendingWake = null;
        if (w != null && app != null) UnifiedPush.shown(app, w);
    };

    private Receiver() {
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("sigelo", Context.MODE_PRIVATE);
    }

    /** A receiver may run: Built in push's service runs here and the activity's page named a profile. */
    private static boolean allowed(Context c) {
        return PushClient.alive && UnifiedPush.BUILTIN.equals(UnifiedPush.mode(c)) && prefs(c).getString(PROFILE, null) != null;
    }

    // ---------------------------------------------------------------- the activity and the service (main thread)

    /** MainActivity.onStart: the activity's page holds the session again (the receiver asked to go first). */
    static void visible(Context c) {
        app = c.getApplicationContext();
        shown = true;
        gen++;
        fails = 0;
        MAIN_THREAD.removeCallbacks(GIVE);
        if (state == GIVING) {
            MAIN_THREAD.removeCallbacks(GIVE_OVER);
            state = MAIN;
        }
        if (state == RUNNING) take();
        // MAIN: the activity's page logs in again if it handed over (a receiver that failed, a handoff the page finished late);
        // a page that holds the session takes this as nothing.
        SigeloBridge m = StayConnected.page;
        if (state == MAIN && m != null) m.handoff("main");
    }

    /** MainActivity.onStop (not a change of configuration): the handoff after DELAY_MS, unless the activity is back by then. */
    static void hidden(Context c) {
        app = c.getApplicationContext();
        shown = false;
        hiddenAt = System.currentTimeMillis();
        MAIN_THREAD.removeCallbacks(GIVE);
        if (state == MAIN && allowed(app)) MAIN_THREAD.postDelayed(GIVE, DELAY_MS);
    }

    /** PushClient.onCreate (a boot, an update, a restart after a swipe-away): with no activity on the screen, the receiver after DELAY_MS. */
    static void serviceUp(Context c) {
        app = c.getApplicationContext();
        if (!shown && state == MAIN) {
            MAIN_THREAD.removeCallbacks(GIVE);
            MAIN_THREAD.postDelayed(GIVE, DELAY_MS);
        }
    }

    /** PushClient.onDestroy: the receiver ends with the service. */
    static void serviceGone() {
        MAIN_THREAD.removeCallbacks(GIVE);
        if (state == GIVING) {
            MAIN_THREAD.removeCallbacks(GIVE_OVER);
            state = MAIN;
            SigeloBridge m = StayConnected.page;
            if (m != null) m.handoff("main");
        } else if (state == RUNNING || state == TAKING) {
            gone("service");
        }
    }

    private static void give() {
        if (shown || state != MAIN || app == null || !allowed(app)) return;
        SigeloBridge m = StayConnected.page;
        gen++;
        if (m != null && m.handoff("receiver", gen)) {
            state = GIVING;
            MAIN_THREAD.postDelayed(GIVE_OVER, GIVE_MS);
        } else {
            start("released");   // no activity's page: nothing holds the session
        }
    }

    /** The receiver's page made and loaded: never attached to a window (no addView), destroyed in gone(). */
    @SuppressLint("SetJavaScriptEnabled")
    private static void start(String how) {
        MAIN_THREAD.removeCallbacks(GIVE_OVER);
        if (view != null) return;
        state = RUNNING;
        up = false;
        loggedIn = false;
        String p = profile != null ? profile : prefs(app).getString(PROFILE, null);
        profile = p;
        note(how, null);
        WebView w = new WebView(app);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setGeolocationEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        SigeloBridge b = new SigeloBridge(app, w);
        w.addJavascriptInterface(b.shell(), "SigeloShell");
        w.setWebViewClient(new Client());
        // Its console never in logcat (the WebView copies every line there unless a client handles it).
        w.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                return true;
            }
        });
        view = w;
        page = b;
        w.loadUrl(MainActivity.START + "?receiver=1");
    }

    /** RUNNING → TAKING: the receiver asked to log out; destroyed after TAKE_MS whatever it says. */
    private static void take() {
        if (state != RUNNING) return;
        state = TAKING;
        if (page != null && page.handoff("main")) MAIN_THREAD.postDelayed(TAKE_OVER, TAKE_MS);
        else gone("released");
    }

    /** The receiver's page destroyed (its sessions, its ring, its WebView); MAIN; the activity's page told and its stop asks answered. */
    private static void gone(String how) {
        MAIN_THREAD.removeCallbacks(TAKE_OVER);
        MAIN_THREAD.removeCallbacks(BOOT_OVER);
        // The activity on the screen takes over (a ring's launch, a tap): a ring this page rang sounds on as the activity's until
        // its page rings the kept ring again (CallService.ringHandedOver), not cut while the session changes hands.
        if (shown) CallService.ringHandedOver();
        if (page != null) page.close();
        if (view != null) view.destroy();
        page = null;
        view = null;
        up = false;
        loggedIn = false;
        if (identity != null) Arrays.fill(identity, (byte) 0);
        identity = null;
        profile = null;
        state = MAIN;
        if (app != null) note(how, null);
        WebPush.Wake w = pendingWake;
        pendingWake = null;
        if (w != null && app != null) UnifiedPush.shown(app, w);
        List<Answer> waiting = new ArrayList<>(stops);
        stops.clear();
        for (Answer a : waiting) {
            try {
                a.ok(state(app));
            } catch (JSONException e) {
                a.no("no answer");
            }
        }
        SigeloBridge m = StayConnected.page;
        // The activity's page logs in again: on the screen, or (the service ended: no receiver until it is back) behind it, where
        // it handed over and would otherwise hold no session until the next onStart.
        if ((shown || "service".equals(how)) && m != null) m.handoff("main");
        else if ("failed".equals(how) && !shown && app != null) {
            // A receiver that could not log in ({up: false}) or whose renderer died while away: nobody held the session until
            // the app was opened. The activity's page (behind, not parked) logs in again meanwhile, and the receiver is tried
            // again after DELAY_MS, twice as late at each failure in a row (a screen lock still closed fails until it opens).
            if (m != null) m.handoff("main");
            if (allowed(app)) {
                MAIN_THREAD.removeCallbacks(GIVE);
                MAIN_THREAD.postDelayed(GIVE, Math.min(RETRY_MAX_MS, DELAY_MS << Math.min(fails, 7)));
                fails++;
            }
        } else if (!shown && app != null && allowed(app) && !"service".equals(how)) MAIN_THREAD.postDelayed(GIVE, DELAY_MS);
    }

    /**
     * A push wake (UnifiedPush.wake): → true when the receiver takes it (it runs: its page told, SigeloBridge.wake's answer or
     * "New message" here; it starts: held for its login), false when the activity's page or the notification here should.
     */
    static boolean wake(Context c, WebPush.Wake w) {
        app = c.getApplicationContext();
        // Logged in once: its page takes the wake even while its connection is down (it dials at once).
        if (state == RUNNING && page != null && loggedIn) return page.wake(w);
        if (state == RUNNING) {
            // A wake held already (the receiver not logged in yet): its notification now, not dropped unshown.
            WebPush.Wake old = pendingWake;
            if (old != null) UnifiedPush.shown(app, old);
            pendingWake = w;
            UnifiedPush.hold(app, BOOT_MS + BOOT_HOLD_MS);
            MAIN_THREAD.removeCallbacks(BOOT_OVER);
            MAIN_THREAD.postDelayed(BOOT_OVER, BOOT_MS);
            return true;
        }
        if (state == MAIN && !shown && StayConnected.page == null && allowed(app)) {
            MAIN_THREAD.removeCallbacks(GIVE);
            start("released");
            pendingWake = w;
            UnifiedPush.hold(app, BOOT_MS + BOOT_HOLD_MS);
            MAIN_THREAD.postDelayed(BOOT_OVER, BOOT_MS);
            return true;
        }
        return false;
    }

    /**
     * The end of Doze, a new default network, Stay connected's alarm (PushClient, StayConnected; main thread): the receiver's page
     * nudged as the activity's is (SigeloBridge.nudge), its carrier dials at once (probe: a session believed up checked too).
     */
    static void nudge(boolean probe) {
        if (state == RUNNING && page != null) page.nudge(probe);
    }

    /** The default network changed or went (MainActivity, main thread): {ev:"network"} to the receiver's page, when it runs. */
    static void network() {
        if (state == RUNNING && page != null) page.network();
    }

    /** A ring's Decline (CallService) for the ring the receiver's page rang: to that page, which ends the call. */
    static void callAction(String action, String id) {
        if (page != null) page.callAction(action, id);
    }

    // ---------------------------------------------------------------- op receiver (SigeloBridge, main thread)

    static void op(Context c, SigeloBridge from, JSONObject m, Answer a) {
        app = c.getApplicationContext();
        try {
            if (from.receiver) fromReceiver(from, m, a);
            else fromMain(m, a);
        } catch (JSONException e) {
            a.no("no answer");
        }
    }

    private static void fromMain(JSONObject m, Answer a) throws JSONException {
        if (m.has("allow")) {
            Object p = m.opt("allow");
            if (p != JSONObject.NULL && !(p instanceof String && ((String) p).matches("^p[1-9][0-9]{0,2}$"))) {
                a.no("allow: a profile id or null");
                return;
            }
            if (p == JSONObject.NULL) prefs(app).edit().remove(PROFILE).apply();
            else prefs(app).edit().putString(PROFILE, (String) p).apply();
            a.ok(state(app));
        } else if (m.has("start")) {
            Object v = m.opt("start");
            if (!(v instanceof Boolean)) {
                a.no("start: true or false");
                return;
            }
            // The handoff it answers (gen): only the one still waited for counts.
            boolean current = m.optInt("gen", -1) == gen;
            if (!(Boolean) v) {
                if (current && state == GIVING) {
                    MAIN_THREAD.removeCallbacks(GIVE_OVER);
                    state = MAIN;
                    note("declined", null);
                }
                a.ok(state(app));
                return;
            }
            String p = m.optString("profile", "");
            if (!p.matches("^p[1-9][0-9]{0,2}$")) {
                a.no("profile: a profile id");
                return;
            }
            byte[] id = null;
            if (m.has("identity")) {
                try {
                    id = Base64.decode(m.optString("identity"), Base64.NO_WRAP);
                } catch (IllegalArgumentException e) {
                    a.no("identity: base64");
                    return;
                }
            }
            a.ok(state(app));
            // GIVING: the handoff answered. MAIN while away: a handoff declined for a call, offered again (boot.mjs offerAgain),
            // the same generation (the activity not back since).
            if (current && (state == GIVING || (state == MAIN && !shown)) && allowed(app)) {
                identity = id;
                profile = p;
                start("released");
            } else {
                if (id != null) Arrays.fill(id, (byte) 0);
                // Logged out, but the activity is back (or no receiver may run, or the handoff it answers is over): it logs in
                // again. A newer handoff waited for (GIVING, another gen) stays: that page answers it too.
                if (current && state == GIVING) {
                    MAIN_THREAD.removeCallbacks(GIVE_OVER);
                    state = MAIN;
                }
                SigeloBridge main = StayConnected.page;
                if (state == MAIN && main != null) main.handoff("main");
            }
        } else if (m.optBoolean("stop", false)) {
            if (state == MAIN || state == GIVING) {
                if (state == GIVING) {   // a page made anew (a reload) asks: the one asked to give is gone
                    MAIN_THREAD.removeCallbacks(GIVE_OVER);
                    state = MAIN;
                }
                a.ok(state(app));
                return;
            }
            stops.add(a);
            take();
        } else if (m.optBoolean("test", false)) {
            prefs(app).edit().putLong(TEST_DUE, System.currentTimeMillis() + TEST_MS).remove(TEST_FIRED).remove(TEST_SHOWN).apply();
            a.ok(state(app));
        } else if (m.has("stop") || m.has("test") || m.has("hello") || m.has("up") || m.has("down") || m.has("took") || m.has("released")) {
            a.no("allow, start, stop, test or nothing");
        } else {   // {}: the state
            a.ok(state(app));
        }
    }

    private static void fromReceiver(SigeloBridge from, JSONObject m, Answer a) throws JSONException {
        if (from != page) {   // a receiver's page destroyed already
            a.no("this receiver has ended");
            return;
        }
        if (m.optBoolean("hello", false)) {
            JSONObject o = new JSONObject().put("profile", profile == null ? JSONObject.NULL : profile).put("since", hiddenAt);
            if (identity != null) {
                o.put("identity", Base64.encodeToString(identity, Base64.NO_WRAP));
                Arrays.fill(identity, (byte) 0);
                identity = null;
            }
            a.ok(o);
        } else if (m.has("up")) {
            boolean on = m.optBoolean("up", false);
            String why = m.optString("why", "");
            if (!on && !WHYS.contains(why)) {
                a.no("why: " + WHYS);
                return;
            }
            a.ok(new JSONObject());
            if (!on) {
                note("failed", why);
                gone("failed");
                return;
            }
            up = true;
            loggedIn = true;
            fails = 0;
            long now = System.currentTimeMillis();
            SharedPreferences p = prefs(app);
            p.edit().putLong(UP_AT, now).remove(WHY).apply();
            long due = p.getLong(TEST_DUE, 0);
            if (due > 0 && now <= due) {
                // Recorded as show() returns: notifications off, the test fired but showed nothing (Check says so).
                boolean shownOk = NotifyCheck.show(app, app.getString(R.string.check_receiver));
                p.edit().remove(TEST_DUE).putLong(TEST_FIRED, now).putBoolean(TEST_SHOWN, shownOk).apply();
            }
            WebPush.Wake w = pendingWake;
            pendingWake = null;
            MAIN_THREAD.removeCallbacks(BOOT_OVER);
            if (w != null && !page.wake(w)) UnifiedPush.shown(app, w);
        } else if (m.optBoolean("down", false)) {
            // Its connection lost (the carrier dials again with its backoff): Check says Connecting… until {up: true} again.
            up = false;
            a.ok(new JSONObject());
        } else if (m.optBoolean("took", false)) {
            prefs(app).edit().putLong(TOOK, System.currentTimeMillis()).apply();
            a.ok(new JSONObject());
        } else if (m.optBoolean("released", false)) {
            a.ok(new JSONObject());
            if (state == TAKING) gone("released");
        } else {
            a.no("hello, up, down, took or released");
        }
    }

    /** The last handoff (how: released, timeout, unreleased, declined, failed, service) and, for a failed one, why. */
    private static void note(String how, String why) {
        SharedPreferences.Editor e = prefs(app).edit().putLong(HAND_AT, System.currentTimeMillis()).putString(HAND_HOW, how);
        if (why != null) e.putString(WHY, why);
        e.apply();
    }

    /** The receiver's facts (op receiver {}, NotifyCheck.state): receiver (off | main | giving | running | taking), receiverUp, … */
    static JSONObject state(Context c) throws JSONException {
        return put(new JSONObject(), c);
    }

    static JSONObject put(JSONObject o, Context c) throws JSONException {
        SharedPreferences p = prefs(c);
        boolean on = PushClient.alive && UnifiedPush.BUILTIN.equals(UnifiedPush.mode(c)) && p.getString(PROFILE, null) != null;
        return o.put("receiver", on || state != MAIN ? NAMES[state] : "off")
                .put("receiverUp", state == RUNNING && up)
                .put("receiverAt", p.getLong(UP_AT, 0))
                .put("handoffAt", p.getLong(HAND_AT, 0))
                .put("handoffHow", p.getString(HAND_HOW, ""))
                .put("receiverTook", p.getLong(TOOK, 0))
                .put("receiverWhy", p.getString(WHY, ""))
                .put("receiverTestDue", p.getLong(TEST_DUE, 0))
                .put("receiverTestFired", p.getLong(TEST_FIRED, 0))
                .put("receiverTestShown", p.getBoolean(TEST_SHOWN, false))
                // Built in runs but no profile named one (a computer's page, a standby, none opened yet): "off" for that reason.
                .put("receiverProfile", p.getString(PROFILE, null) != null);
    }

    /** The receiver's WebView: the APK's page only (MainActivity.asset), no navigation, a renderer gone ends the receiver. */
    private static final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            return MainActivity.asset(app, r);   // this thread is not the main one: no call on the WebView here
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return true;   // nowhere else, not even a link
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            // The renderer ended (killed for memory, or crashed): this receiver ends; the push path's notification covers until
            // the activity's page logs in again. The activity's own page, sharing the renderer, recreates itself (MainActivity).
            MAIN_THREAD.post(() -> {
                if (v == view) gone("failed");
            });
            return true;
        }
    }
}
