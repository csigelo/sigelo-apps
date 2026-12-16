// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Settings → Notifications → Check (SigeloBridge "notify-check"): what this phone does with a message while sigelo is not on the
 * screen, read from Android and from what the push paths noted here, and two tests the user runs with the app left.
 *
 * notify-check {} → the state: Android's (sdk, maker, permission, enabled, channel: the messages channel's importance, -1 before it
 * is made; sound, vibrate), the battery exemption (exempt), "background restricted" (restricted: Android stops the app's services),
 * the push mode, state and push app (mode, state, distributor), Built in's service (service: running in this process; streamAt:
 * its last line from push.sigelo.ai, a keepalive every 45 s), the last push wake (wakeAt, wakePath: builtin | app, wakeTo: page
 * (the page took it) | receiver (the receiver's page took it: Receiver.java) | unanswered (told, no answer: "New activity" shown) | frozen (the page frozen: "New activity" at once) |
 * none (no page: the same)), the page's freezes (frozenAt, frozenN), and the tests (testDue, testFired, testShown, relayDue,
 * relayFired, relayShown: what show() returned, a notification refused is not "shown"), the receiver (Receiver.put: receiver, receiverUp, receiverAt, handoffAt, handoffHow, receiverTook, receiverWhy,
 * receiverTestDue, receiverTestFired, receiverTestShown), times in ms since the epoch (0: never), now.
 * fullScreen: a call's ring may show the app's call screen on a locked phone (USE_FULL_SCREEN_INTENT; Android 14+ may refuse it:
 * a heads-up with Answer and Decline then); {fullScreen: true} opens Android's page that grants it (14+).
 * {test: true}: a notification posted from here in about TEST_MS by an alarm (setAndAllowWhileIdle: no exact-alarm permission),
 * the app expected left by then; {relay: true}: the next push wake within RELAY_WINDOW_MS of TEST_MS from now shows its own
 * notification as well (the page has asked the relay for a test wake: carrier.mjs pushTest). Anything else refused "notify-check".
 *
 * Nothing here leaves the phone. SharedPreferences "sigelo": check_* below.
 */
public final class NotifyCheck {
    static final String TEST_DUE = "check_test_due", TEST_FIRED = "check_test_fired", TEST_SHOWN = "check_test_shown", RELAY_DUE = "check_relay_due",
            RELAY_FIRED = "check_relay_fired", RELAY_SHOWN = "check_relay_shown", WAKE_AT = "check_wake_at", WAKE_PATH = "check_wake_path", WAKE_TO = "check_wake_to",
            FROZEN_AT = "check_frozen_at", FROZEN_N = "check_frozen_n";
    /** A test fires this long after its tap (the relay's: relay/push.mjs TEST_MS). */
    static final long TEST_MS = 30_000L;
    /** The relay's test wake counts from 20 s before it is due to this long after (a late push still says it came). */
    static final long RELAY_EARLY_MS = 20_000L, RELAY_WINDOW_MS = 10 * 60_000L;
    static final String TAG = "check";
    private static final String TEST = "io.sigelo.app.CHECK_TEST";
    private static final String POST_NOTIFICATIONS = "android.permission.POST_NOTIFICATIONS";   // Manifest.permission's, API 33

    private NotifyCheck() {
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("sigelo", Context.MODE_PRIVATE);
    }

    /** A push wake arrived (UnifiedPush.wake, main thread): when and by which path; a relay test due now shows its notification. */
    static void wake(Context c, String path) {
        long now = System.currentTimeMillis();
        SharedPreferences p = prefs(c);
        p.edit().putLong(WAKE_AT, now).putString(WAKE_PATH, path).remove(WAKE_TO).apply();
        long due = p.getLong(RELAY_DUE, 0);
        if (due > 0 && now >= due - RELAY_EARLY_MS && now <= due + RELAY_WINDOW_MS) {
            // Recorded as show() returns (notifications off: fired, not shown), as the alarm's test is.
            boolean shown = show(c, c.getString(R.string.check_relay));
            p.edit().remove(RELAY_DUE).putLong(RELAY_FIRED, now).putBoolean(RELAY_SHOWN, shown).apply();
        }
    }

    /** Where the last wake went: page, receiver, unanswered, frozen or none (see the class). */
    static void wakeTo(Context c, String to) {
        prefs(c).edit().putString(WAKE_TO, to).apply();
    }

    /** The page said it is frozen (true) or runs again (false): the time and count of freezes kept. */
    static void frozen(Context c, boolean on) {
        if (!on) return;
        SharedPreferences p = prefs(c);
        p.edit().putLong(FROZEN_AT, System.currentTimeMillis()).putInt(FROZEN_N, p.getInt(FROZEN_N, 0) + 1).apply();
    }

    /** SigeloBridge "notify-check" (main thread): {test?: true, relay?: true} → state(). */
    static JSONObject op(Context c, JSONObject m) throws SigeloBridge.Refused, JSONException {
        for (String k : new String[] {"test", "relay", "fullScreen"}) {
            if (m.has(k) && !Boolean.TRUE.equals(m.opt(k))) throw new SigeloBridge.Refused("notify-check", k + ": true");
        }
        long now = System.currentTimeMillis();
        SharedPreferences p = prefs(c);
        if (m.has("test")) {
            AlarmManager am = c.getSystemService(AlarmManager.class);
            if (am == null) throw new SigeloBridge.Refused("notify-check", "no alarms on this phone");
            p.edit().putLong(TEST_DUE, now + TEST_MS).remove(TEST_FIRED).remove(TEST_SHOWN).apply();
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + TEST_MS, alarm(c));
        }
        if (m.has("relay")) p.edit().putLong(RELAY_DUE, now + TEST_MS).remove(RELAY_FIRED).remove(RELAY_SHOWN).apply();
        // Android 14+: the page that grants full-screen calls (Settings → Special app access); before 14 it is granted at install.
        if (m.has("fullScreen") && Build.VERSION.SDK_INT >= 34) {
            try {
                c.startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + c.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (ActivityNotFoundException e) {
                throw new SigeloBridge.Refused("notify-check", "no such settings page on this phone");
            }
        }
        return state(c);
    }

    private static PendingIntent alarm(Context c) {
        return PendingIntent.getBroadcast(c, 0, new Intent(c, Test.class).setAction(TEST), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static JSONObject state(Context c) throws JSONException {
        SharedPreferences p = prefs(c);
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel ch = nm == null ? null : nm.getNotificationChannel(SigeloBridge.CHANNEL);
        PowerManager pm = c.getSystemService(PowerManager.class);
        ActivityManager am = c.getSystemService(ActivityManager.class);
        JSONObject push = UnifiedPush.state(c);
        Object dv = push.opt("distributor");
        String dist = dv instanceof String ? (String) dv : "", distName = "";
        if (!dist.isEmpty()) {
            for (int i = 0; i < push.getJSONArray("distributors").length(); i++) {
                JSONObject d = push.getJSONArray("distributors").getJSONObject(i);
                if (dist.equals(d.optString("id"))) distName = d.optString("name");
            }
        }
        JSONObject o = new JSONObject()
                .put("now", System.currentTimeMillis())
                .put("sdk", Build.VERSION.SDK_INT)
                .put("maker", StayConnected.maker())
                .put("permission", Build.VERSION.SDK_INT < 33 || c.checkSelfPermission(POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
                .put("enabled", nm != null && nm.areNotificationsEnabled())
                .put("channel", ch == null ? -1 : ch.getImportance())
                .put("sound", ch != null && ch.getSound() != null)
                .put("vibrate", ch != null && ch.shouldVibrate())
                .put("exempt", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()))
                .put("restricted", am != null && am.isBackgroundRestricted())
                .put("mode", push.optString("mode", "off"))
                .put("state", push.optString("state", "off"))
                .put("distributor", distName)
                .put("service", PushClient.alive)
                .put("streamAt", PushClient.lineAt)
                .put("wakeAt", p.getLong(WAKE_AT, 0))
                .put("wakePath", p.getString(WAKE_PATH, ""))
                .put("wakeTo", p.getString(WAKE_TO, ""))
                .put("frozenAt", p.getLong(FROZEN_AT, 0))
                .put("frozenN", p.getInt(FROZEN_N, 0))
                .put("testDue", p.getLong(TEST_DUE, 0))
                .put("testFired", p.getLong(TEST_FIRED, 0))
                .put("testShown", p.getBoolean(TEST_SHOWN, false))
                .put("relayDue", p.getLong(RELAY_DUE, 0))
                .put("relayFired", p.getLong(RELAY_FIRED, 0))
                .put("relayShown", p.getBoolean(RELAY_SHOWN, false))
                // A call's ring may fill a locked screen (USE_FULL_SCREEN_INTENT); refused (Android 14+): a heads-up with Answer, Decline.
                .put("fullScreen", Build.VERSION.SDK_INT < 34 || (nm != null && nm.canUseFullScreenIntent()));
        return Receiver.put(o, c);
    }

    /** A test's notification on the messages channel (as a message's would sound), tag "check", a tap opens the app. → shown. */
    static boolean show(Context c, String text) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        boolean allowed = nm != null && nm.areNotificationsEnabled()
                && (Build.VERSION.SDK_INT < 33 || c.checkSelfPermission(POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
                && !SigeloBridge.channelOff(c);
        if (!allowed) return false;
        Intent open = new Intent(c, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        PendingIntent tap = PendingIntent.getActivity(c, TAG.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        nm.notify(TAG, TAG.hashCode(), new Notification.Builder(c, SigeloBridge.channel(c))
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(c.getString(R.string.app_name))
                .setContentText(text)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setContentIntent(tap)
                .build());
        return true;
    }

    /** The test's alarm (not exported: only our own PendingIntent reaches it). */
    public static final class Test extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            if (!TEST.equals(i.getAction())) return;
            boolean shown = show(c, c.getString(R.string.check_test));
            prefs(c).edit().remove(TEST_DUE).putLong(TEST_FIRED, System.currentTimeMillis()).putBoolean(TEST_SHOWN, shown).apply();
        }
    }
}
