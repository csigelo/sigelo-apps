// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Person;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.net.ConnectivityManager;
import android.net.Network;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.media.ToneGenerator;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * A voice call's audio (apps/contact/call.mjs; the page's side apps/web/platform-android.mjs
 * callAudio). The media itself is the WebView's own RTCPeerConnection: this class only holds what Android needs around it.
 * Five bridge operations (SigeloBridge "call", "call-speaker", "call-route", "call-ring", "call-ringback"), all on the main thread:
 *
 *   call {on, name}   on: this service in the foreground, type microphone, started while the activity is on the screen (the
 *          page asks at Call or Accept, a tap), so the microphone stays allowed with the screen locked or another app in
 *          front (Android 11+ allows background capture only so); its ongoing-call notification (Android 12+: CallStyle,
 *          the name, a timer, Hang up; before: the same as an ordinary ongoing notification); audio mode IN_COMMUNICATION,
 *          voice-call focus, the route: a Bluetooth headset if one is there, else a wired one, else the earpiece (never the
 *          earpiece over a headset); the proximity lock blanks the screen at the ear (the earpiece only). off: all of it
 *          undone, stopped.
 *   call-speaker {on}  the loudspeaker, or the route a call starts on again (call-route's older half).
 *   call-route {to?}  the call's audio to earpiece, speaker, bluetooth or wired (refused "call_route" when that one is not
 *          there); no to: as it is. → {current, available, held}. Android 12+: setCommunicationDevice over
 *          getAvailableCommunicationDevices (no Bluetooth permission: AudioManager's devices, not the Bluetooth stack's);
 *          before: startBluetoothSco / setBluetoothScoOn (BLUETOOTH, install-time, maxSdkVersion 30) and the speakerphone
 *          (a wired headset there takes the earpiece's place, so no earpiece is offered beside it). A headset that
 *          connects during a call takes it; the route in use that goes (switched off, unplugged, its SCO link down)
 *          gives way to the next of bluetooth, wired, earpiece. Every change → {ev:"route", current, available, held}.
 *          held: the voice focus lost to another call (a GSM call, another VoIP app): the page pauses its microphone and
 *          the far end's sound until the focus comes back (then the mode and the route are set again), or until a
 *          call-route asks it again (refused by Android while that other call lasts).
 *   call-ring {on, name, call?}  a call coming while the app runs, or to the receiver (Receiver.java): the default ringtone
 *          and a repeating vibration as the ringer mode allows (silent: neither; vibrate: the vibration only), and a heads-up
 *          notification (channel "calls", the caller's name; the lock screen's version says only "Incoming call"), whose
 *          tap opens the app on the call screen. off: both stop (by themselves after 75 s, a page that never said off). With the
 *          call's id (call, 32 hex): a full-screen intent (USE_FULL_SCREEN_INTENT: the locked phone shows the app's call screen;
 *          in use, or the permission refused on Android 14+, Android shows the heads-up instead) and two actions: Answer opens
 *          the activity, whose page takes the call and accepts it on arrival ({ev:"call-action", action:"answer", id}), Decline
 *          comes back here (ACTION_DECLINE) and goes to the page that rang ({ev:"call-action", action:"decline", id}: the
 *          receiver's sends `end declined`). → {busy}: another app holds a call (the audio mode IN_CALL,
 *          IN_COMMUNICATION, call screening or a redirect, and no call of ours): nothing rings, and the page answers the
 *          caller busy and keeps a "Missed call" (call.mjs Line).
 *   call-ringback {on}  the caller's ringback while the far end rings (call.mjs Line, from "Ringing…" to the answer or the
 *          end): ToneGenerator's ringback on the voice-call stream, so on the call's own route; on a Bluetooth headset only
 *          once its SCO link is up (the communication device on Android 12+, the SCO state before), at the latest BACK_WAIT_MS
 *          after. → false: no tone can sound (no call audio, another call holds the focus, the tone refused): the page says so.
 *          off, or the call's audio off: it stops.
 *
 * Roaming: while a call lasts, the default network is watched (registerDefaultNetworkCallback,
 * ACCESS_NETWORK_STATE, no prompt); a change (Wi-Fi to mobile data, a new network) goes to the page as {ev:"network"}, and
 * the caller's page restarts ICE at once instead of waiting for the old path to time out.
 *
 * Hang up in the notification comes back here (ACTION_HANGUP) and goes to the page as {ev:"hangup"}: its Line ends the
 * call as the page's Hang up does. Nothing is recorded.
 */
public final class CallService extends Service {
    static final String CHANNEL_CALL = "call", CHANNEL_RING = "calls", ACTION_HANGUP = "io.sigelo.app.HANGUP", EXTRA_NAME = "name";
    /** The ring's actions (a call's id in EXTRA_CALL): Answer opens MainActivity, Decline comes back to this service. */
    static final String ACTION_ANSWER = "io.sigelo.app.ANSWER", ACTION_DECLINE = "io.sigelo.app.DECLINE", EXTRA_CALL = "call";
    /** The ring's full-screen intent: MainActivity over the lock screen, the screen on (MainActivity.overLock), until the ring and its call are over. */
    static final String ACTION_RING = "io.sigelo.app.RING";
    private static final java.util.regex.Pattern CALL_ID = java.util.regex.Pattern.compile("^[0-9a-f]{32}$");
    /** The ring sounding now: its call's id (null: none, or a page that gave none) and whether the receiver's page rang it. */
    private static String ringId;
    private static boolean ringByReceiver;
    /** Ids apart from StayConnected's 1 and PushClient's 3: a ring on PushClient's id took its foreground notification, which no cancel removes. */
    private static final int NOTE_CALL = 2, NOTE_RING = 4;
    private static final long[] BUZZ = {0, 800, 1200};
    /** A ring lives at most this long (call.mjs EXP_S, 60 s, and a margin): stopped here even if the page never says off. */
    private static final long RING_MAX_MS = 75_000L;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Context appContext;
    private static final Runnable RING_OVER = () -> ring(appContext, false, null);
    /**
     * No ring and no call left SETTLE_MS after a ring or call ended (a ring stops before its answered call's audio is on: an
     * Answer's handoff takes 1 to 5 s): MainActivity back under the lock screen.
     */
    private static final long SETTLE_MS = 10_000L;
    private static final Runnable SETTLED = () -> {
        if (!CallService.on && CallService.ringId == null) MainActivity.ringOver();   // qualified: on is declared below
    };

    private static AudioFocusRequest focus;
    private static PowerManager.WakeLock proximity;
    private static Ringtone tone;
    private static Vibrator buzz;
    /** The caller's ringback: the tone, and whether it waits for a Bluetooth headset's link. */
    private static ToneGenerator back;
    private static boolean backWaits;
    private static final long BACK_WAIT_MS = 3_000L;
    private static final Runnable BACK_ANYWAY = () -> backStart(true);
    private static boolean on, held, scoAsked, scoUp;
    /** The routes a call can take, in the order the page shows them; a call starts on the first of PREFERRED there. */
    static final String EARPIECE = "earpiece", SPEAKER = "speaker", BLUETOOTH = "bluetooth", WIRED = "wired";
    static final List<String> ROUTES = Arrays.asList(EARPIECE, SPEAKER, BLUETOOTH, WIRED);
    private static final String[] PREFERRED = {BLUETOOTH, WIRED, EARPIECE, SPEAKER};
    private static String routeNow;                       // the route asked or chosen; null between calls
    private static List<String> seen = new ArrayList<>(); // the routes there at the last look: a headset new to it takes the call
    private static Object deviceWatch;                    // AudioManager.OnCommunicationDeviceChangedListener (Android 12+)
    private static AudioDeviceCallback plugWatch;
    private static BroadcastReceiver scoWatch;            // before Android 12: the SCO link's state
    private static int modeBefore = AudioManager.MODE_NORMAL;
    private static ConnectivityManager.NetworkCallback watch;
    private static Network lastNet;

    // ---------------------------------------------------------------- the bridge's operations

    /** The call's audio on (name: the contact's, as the page gives it) or off. */
    static void call(Context c, boolean want, String name) throws SigeloBridge.Refused {
        Context app = c.getApplicationContext();
        if (want) {
            if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) throw new SigeloBridge.Refused("mic_permission", "the microphone is not allowed for sigelo");
            ring(app, false, null);
            app.startForegroundService(new Intent(app, CallService.class).putExtra(EXTRA_NAME, name == null ? "" : name));
            audioOn(app);
        } else {
            audioOff(app);
            app.stopService(new Intent(app, CallService.class));
        }
    }

    /** The loudspeaker on, or off: the route a call starts on (a headset if one is there, else the earpiece). */
    static void speaker(Context c, boolean want) throws SigeloBridge.Refused {
        Context app = c.getApplicationContext();
        if (!on) throw new SigeloBridge.Refused("call_state", "no call going on");
        List<String> there = available(app.getSystemService(AudioManager.class));
        there.remove(SPEAKER);
        apply(app, want ? SPEAKER : preferred(there));
    }

    /** The call's audio to <to> (null: left as it is) → {current, available, held}; a route not there refused "call_route". */
    static JSONObject route(Context c, String to) throws SigeloBridge.Refused {
        Context app = c.getApplicationContext();
        if (!on) throw new SigeloBridge.Refused("call_state", "no call going on");
        AudioManager am = app.getSystemService(AudioManager.class);
        if (to != null) {
            if (!available(am).contains(to)) throw new SigeloBridge.Refused("call_route", to + ": not connected");
            // The focus lost for good (another app's call took it): asked again; Android refuses while that call lasts.
            if (held && am != null && focus != null && am.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                held = false;
                am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            }
            apply(app, to);
        }
        return state(app);
    }

    /** The ring here (a call coming while the app runs), or its end. → true: another app holds a call; nothing rang. */
    static boolean ring(Context c, boolean want, String name) {
        return ring(c, want, name, null, false);
    }

    /** Whether the ring sounding now is the receiver's page's (a page's close or reload stops only its own ring; main thread). */
    static boolean ringingForReceiver() {
        return ringByReceiver;
    }

    /** A ring with its call's id sounding, or a call on (MainActivity: a ring's launch shows over the lock screen only then). */
    static boolean active() {
        return on || ringId != null;
    }

    /**
     * The receiver's page gone while the activity is on the screen (Receiver.gone, a ring's launch): its ring sounds on as the
     * activity's, until that page's Line rings it again from the kept ring (router.mjs takeRing) or RING_GRACE_MS ends it.
     */
    static void ringHandedOver() {
        if (!ringByReceiver) return;
        ringByReceiver = false;
        final int n = ringN;
        MAIN.postDelayed(() -> {
            if (ringN == n && appContext != null) ring(appContext, false, null);   // not rung again, not stopped since: over
        }, RING_GRACE_MS);
    }

    /** Each ring(): one more (ringHandedOver's grace ends only the ring it handed over). */
    private static int ringN;
    private static final long RING_GRACE_MS = 15_000L;

    /** The call whose ring sounds now (its id), or null: MainActivity acts on an Answer or a full-screen launch naming it only. */
    static String ringing() {
        return ringId;
    }

    /** True when a call's id is one this ring may carry (32 hex). */
    static boolean callId(String id) {
        return id != null && CALL_ID.matcher(id).matches();
    }

    /** The ring, with its call's id when the page gave one (the full-screen intent, Answer and Decline); byReceiver: the receiver's page rang it. */
    @SuppressWarnings("deprecation")   // vibrate(effect, attributes): the one form API 28 to 35 share
    static boolean ring(Context c, boolean want, String name, String call, boolean byReceiver) {
        Context app = c.getApplicationContext();
        ringN++;
        ringId = want && callId(call) ? call : null;
        ringByReceiver = want && byReceiver;
        NotificationManager nm = app.getSystemService(NotificationManager.class);
        MAIN.removeCallbacks(RING_OVER);
        if (tone != null) { tone.stop(); tone = null; }
        if (buzz != null) { buzz.cancel(); buzz = null; }
        if (nm != null) nm.cancel(NOTE_RING);
        if (!want) {
            MAIN.removeCallbacks(SETTLED);
            MAIN.postDelayed(SETTLED, SETTLE_MS);
            return false;
        }
        appContext = app;
        AudioManager am = app.getSystemService(AudioManager.class);
        if (!on && busyElsewhere(am)) {
            // Nothing rings: no ring's id kept (an Answer or a full-screen launch naming it is not one of ours now), not the receiver's.
            ringId = null;
            ringByReceiver = false;
            return true;
        }
        MAIN.postDelayed(RING_OVER, RING_MAX_MS);
        int mode = am == null ? AudioManager.RINGER_MODE_NORMAL : am.getRingerMode();
        AudioAttributes ringing = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        if (mode == AudioManager.RINGER_MODE_NORMAL) {
            Uri u = RingtoneManager.getActualDefaultRingtoneUri(app, RingtoneManager.TYPE_RINGTONE);
            Ringtone r = u == null ? null : RingtoneManager.getRingtone(app, u);
            if (r != null) {
                r.setAudioAttributes(ringing);
                r.setLooping(true);
                r.play();
                tone = r;
            }
        }
        if (mode != AudioManager.RINGER_MODE_SILENT && app.checkSelfPermission(Manifest.permission.VIBRATE) == PackageManager.PERMISSION_GRANTED) {
            Vibrator v = Build.VERSION.SDK_INT >= 31 ? app.getSystemService(VibratorManager.class).getDefaultVibrator() : app.getSystemService(Vibrator.class);
            if (v != null && v.hasVibrator()) {
                v.vibrate(VibrationEffect.createWaveform(BUZZ, 1), ringing);
                buzz = v;
            }
        }
        if (nm == null || !nm.areNotificationsEnabled()) return false;
        NotificationChannel ch = new NotificationChannel(CHANNEL_RING, app.getString(R.string.call_ring_channel), NotificationManager.IMPORTANCE_HIGH);
        ch.setSound(null, null);   // the ringtone above, as the ringer mode allows: not the channel's
        ch.enableVibration(false);
        nm.createNotificationChannel(ch);
        Notification shown = new Notification.Builder(app, CHANNEL_RING)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(app.getString(R.string.app_name))
                .setContentText(app.getString(R.string.call_incoming))
                .setCategory(Notification.CATEGORY_CALL)
                .build();
        Notification.Builder nb = new Notification.Builder(app, CHANNEL_RING)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(name == null || name.isEmpty() ? app.getString(R.string.app_name) : name)
                .setContentText(app.getString(R.string.call_incoming))
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(shown)
                .setOngoing(true)
                .setTimeoutAfter(RING_MAX_MS)   // gone even if this process dies or sleeps through RING_OVER
                .setContentIntent(openApp(app));
        if (ringId != null) {
            // Locked: the app's call screen at once, over the lock screen (ACTION_RING: MainActivity.overLock; USE_FULL_SCREEN_INTENT;
            // refused on Android 14+: this heads-up, its actions).
            Intent full = new Intent(app, MainActivity.class).setAction(ACTION_RING).putExtra(EXTRA_CALL, ringId)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            nb.setFullScreenIntent(PendingIntent.getActivity(app, NOTE_RING * 16 + 3, full, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT), true);
            Intent answer = new Intent(app, MainActivity.class).setAction(ACTION_ANSWER).putExtra(EXTRA_CALL, ringId)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            PendingIntent a = PendingIntent.getActivity(app, NOTE_RING * 16 + 1, answer, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            PendingIntent d = PendingIntent.getService(app, NOTE_RING * 16 + 2, new Intent(app, CallService.class).setAction(ACTION_DECLINE).putExtra(EXTRA_CALL, ringId),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            nb.addAction(new Notification.Action.Builder(null, app.getString(R.string.call_decline), d).build());
            nb.addAction(new Notification.Action.Builder(null, app.getString(R.string.call_answer), a).build());
        }
        nm.notify(NOTE_RING, nb.build());
        return false;
    }

    /** The caller's ringback on (the far end rings) or off. → false: no tone can sound here; the page says so. */
    static boolean ringback(Context c, boolean want) {
        appContext = c.getApplicationContext();
        backStop();
        if (!want) return false;
        if (!on || held) return false;
        try {
            back = new ToneGenerator(AudioManager.STREAM_VOICE_CALL, 80);
        } catch (RuntimeException e) {
            back = null;   // no output for the voice-call stream here
            return false;
        }
        backWaits = true;
        if (backStart(false)) return back != null;
        MAIN.postDelayed(BACK_ANYWAY, BACK_WAIT_MS);
        return true;
    }

    /** The waiting ringback started once the route is up (anyway: after BACK_WAIT_MS). → true: it was started now, or refused. */
    private static boolean backStart(boolean anyway) {
        if (back == null || !backWaits) return false;
        if (!anyway && !routeUp()) return false;
        MAIN.removeCallbacks(BACK_ANYWAY);
        backWaits = false;
        if (!back.startTone(ToneGenerator.TONE_SUP_RINGTONE)) { back.release(); back = null; }
        return true;
    }

    private static void backStop() {
        MAIN.removeCallbacks(BACK_ANYWAY);
        backWaits = false;
        if (back != null) { back.stopTone(); back.release(); back = null; }
    }

    /** The call's route ready for sound: anything but Bluetooth at once; a Bluetooth headset once its link is up. */
    private static boolean routeUp() {
        if (!BLUETOOTH.equals(routeNow)) return true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioManager am = appContext == null ? null : appContext.getSystemService(AudioManager.class);
            AudioDeviceInfo d = am == null ? null : am.getCommunicationDevice();
            return d != null && BLUETOOTH.equals(kindOf(d.getType()));
        }
        return scoUp;
    }

    /**
     * Another app's call going on: its audio mode (a GSM call IN_CALL, a VoIP app IN_COMMUNICATION, call screening, a
     * call redirected). The mode, not TelephonyManager's call state, which needs READ_PHONE_STATE from Android 12.
     */
    private static boolean busyElsewhere(AudioManager am) {
        if (am == null) return false;
        int m = am.getMode();
        return m == AudioManager.MODE_IN_CALL || m == AudioManager.MODE_IN_COMMUNICATION || m == AudioManager.MODE_CALL_SCREENING
                || m == AudioManager.MODE_CALL_REDIRECT || m == AudioManager.MODE_COMMUNICATION_REDIRECT;
    }

    // ---------------------------------------------------------------- the audio around a call

    private static void audioOn(Context app) {
        AudioManager am = app.getSystemService(AudioManager.class);
        if (am != null) {
            if (!on) modeBefore = am.getMode();
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            if (focus == null) {
                focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                        .setOnAudioFocusChangeListener(CallService::focusChanged, MAIN)
                        .build();
                held = am.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            }
        }
        appContext = app;
        on = true;
        watchRoutes(app, true);
        // A headset there takes the call (bluetooth, else wired); the earpiece only without one; a route asked before kept.
        apply(app, routeNow != null && seen.contains(routeNow) ? routeNow : preferred(seen));
        roam(app, true);
        changed(app);
    }

    /**
     * The voice focus lost (a GSM call rang through and was taken, another VoIP app's call): held, the page pauses its
     * microphone and the far end's sound; given back: the mode and the route set again (the other call reset them).
     */
    private static void focusChanged(int change) {
        Context app = appContext;
        if (!on || app == null) return;
        boolean lost = change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT;   // a duck (a navigation prompt) is not another call
        if (!lost && change != AudioManager.AUDIOFOCUS_GAIN) return;
        if (lost == held) return;
        held = lost;
        if (lost) hold(app, false);
        else {
            AudioManager am = app.getSystemService(AudioManager.class);
            if (am != null) am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            apply(app, routeNow != null ? routeNow : preferred(available(am)));
        }
        changed(app);
    }

    // ---------------------------------------------------------------- the route: earpiece, speaker, a headset

    private static String kindOf(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE: return EARPIECE;
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER: return SPEAKER;
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
            case AudioDeviceInfo.TYPE_BLE_HEADSET: return BLUETOOTH;
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
            case AudioDeviceInfo.TYPE_USB_HEADSET: return WIRED;
            default: return null;
        }
    }

    /** The routes there now, in ROUTES' order. Before Android 12 a wired headset takes the earpiece's place: no earpiece then. */
    private static List<String> available(AudioManager am) {
        List<String> out = new ArrayList<>();
        if (am == null) return out;
        List<AudioDeviceInfo> ds = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? am.getAvailableCommunicationDevices() : Arrays.asList(am.getDevices(AudioManager.GET_DEVICES_OUTPUTS));
        List<String> kinds = new ArrayList<>();
        for (AudioDeviceInfo d : ds) kinds.add(kindOf(d.getType()));
        if (Build.VERSION.SDK_INT < 31 && kinds.contains(WIRED)) kinds.remove(EARPIECE);
        for (String r : ROUTES) if (kinds.contains(r)) out.add(r);
        return out;
    }

    private static String preferred(List<String> there) {
        for (String r : PREFERRED) if (there.contains(r)) return r;
        return EARPIECE;
    }

    /** The route the call's audio is on now (Android 12+: the communication device; before: the SCO link, the speakerphone). */
    @SuppressWarnings("deprecation")
    private static String current(AudioManager am) {
        if (am == null) return routeNow;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioDeviceInfo d = am.getCommunicationDevice();
            String k = d == null ? null : kindOf(d.getType());
            return k != null ? k : routeNow;
        }
        if (scoUp) return BLUETOOTH;
        if (am.isSpeakerphoneOn()) return SPEAKER;
        return available(am).contains(WIRED) ? WIRED : EARPIECE;
    }

    /** {current, available, held}: what call-route answers and {ev:"route"} says. */
    static JSONObject state(Context app) {
        AudioManager am = app.getSystemService(AudioManager.class);
        JSONArray there = new JSONArray();
        for (String r : available(am)) there.put(r);
        try {
            String now = on ? current(am) : null;
            return new JSONObject().put("current", now == null ? JSONObject.NULL : now).put("available", there).put("held", held);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Said to the page: {ev:"route"} (main thread). */
    private static void changed(Context app) {
        SigeloBridge b = StayConnected.page;
        if (b != null && on) b.route(state(app));
    }

    /** The call's audio to that route; the proximity lock at the earpiece only (and not while another call holds the focus). */
    @SuppressWarnings("deprecation")   // setSpeakerphoneOn, startBluetoothSco, setBluetoothScoOn: before Android 12 only
    private static void apply(Context app, String to) {
        AudioManager am = app.getSystemService(AudioManager.class);
        if (am != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                    if (to.equals(kindOf(d.getType()))) { am.setCommunicationDevice(d); break; }
                }
            } else if (BLUETOOTH.equals(to)) {
                am.setSpeakerphoneOn(false);
                if (!scoAsked) am.startBluetoothSco();   // the link comes up a moment later (scoWatch: CONNECTED)
                scoAsked = true;
                am.setBluetoothScoOn(true);
            } else {
                scoOff(am);
                am.setSpeakerphoneOn(SPEAKER.equals(to));
            }
        }
        routeNow = to;
        hold(app, EARPIECE.equals(to) && !held);
    }

    @SuppressWarnings("deprecation")
    private static void scoOff(AudioManager am) {
        if (!scoAsked) return;
        am.setBluetoothScoOn(false);
        am.stopBluetoothSco();
        scoAsked = false;
        scoUp = false;
    }

    /** A device came or went: a headset new to the call takes it; the route in use gone, the next best. */
    private static void plugged(Context app) {
        if (!on) return;
        List<String> now = available(app.getSystemService(AudioManager.class)), was = seen;
        seen = now;
        String to = null;
        for (String r : new String[] {BLUETOOTH, WIRED}) if (now.contains(r) && !was.contains(r)) { to = r; break; }
        if (to == null && routeNow != null && !now.contains(routeNow)) to = preferred(now);
        if (to != null && !held) apply(app, to);
        changed(app);
    }

    /** While a call lasts: devices added and removed, the communication device (Android 12+) or the SCO link (before). */
    private static void watchRoutes(Context app, boolean want) {
        AudioManager am = app.getSystemService(AudioManager.class);
        if (am == null) return;
        if (!want) {
            if (plugWatch != null) am.unregisterAudioDeviceCallback(plugWatch);
            plugWatch = null;
            if (deviceWatch != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) am.removeOnCommunicationDeviceChangedListener((AudioManager.OnCommunicationDeviceChangedListener) deviceWatch);
            deviceWatch = null;
            if (scoWatch != null) { try { app.unregisterReceiver(scoWatch); } catch (IllegalArgumentException e) { /* not registered */ } }
            scoWatch = null;
            return;
        }
        if (plugWatch != null) return;
        seen = available(am);
        // Its first call lists the devices there at registration: no change against seen.
        plugWatch = new AudioDeviceCallback() {
            @Override
            public void onAudioDevicesAdded(AudioDeviceInfo[] added) { plugged(app); }
            @Override
            public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) { plugged(app); }
        };
        am.registerAudioDeviceCallback(plugWatch, MAIN);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioManager.OnCommunicationDeviceChangedListener l = d -> { backStart(false); changed(app); };
            am.addOnCommunicationDeviceChangedListener(app.getMainExecutor(), l);
            deviceWatch = l;
            return;
        }
        scoWatch = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                if (isInitialStickyBroadcast()) return;   // the last state from before this call: not news
                int s = i.getIntExtra(AudioManager.EXTRA_SCO_AUDIO_STATE, AudioManager.SCO_AUDIO_STATE_ERROR);
                if (s == AudioManager.SCO_AUDIO_STATE_CONNECTED) { scoUp = true; backStart(false); }
                else if (s == AudioManager.SCO_AUDIO_STATE_DISCONNECTED) {
                    scoUp = false;
                    // The headset's link went (switched off, out of reach, or it never came up): the next best route.
                    if (on && BLUETOOTH.equals(routeNow)) {
                        List<String> there = available(app.getSystemService(AudioManager.class));
                        there.remove(BLUETOOTH);
                        apply(app, preferred(there));
                    }
                } else return;
                changed(app);
            }
        };
        app.registerReceiver(scoWatch, new IntentFilter(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED));
    }

    /** The default network watched while a call lasts: a change → {ev:"network"} to the page (main thread). */
    private static void roam(Context app, boolean want) {
        ConnectivityManager cm = app.getSystemService(ConnectivityManager.class);
        if (cm == null) return;
        if (!want) {
            if (watch != null) { try { cm.unregisterNetworkCallback(watch); } catch (IllegalArgumentException e) { /* not registered */ } }
            watch = null;
            lastNet = null;
            return;
        }
        if (watch != null) return;
        Handler main = new Handler(Looper.getMainLooper());
        watch = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network n) {
                main.post(() -> {
                    // The first call is the network in use at registration: not a change.
                    boolean changed = lastNet != null && !lastNet.equals(n);
                    lastNet = n;
                    SigeloBridge b = StayConnected.page;
                    if (changed && b != null) b.network();
                });
            }
        };
        try { cm.registerDefaultNetworkCallback(watch); } catch (RuntimeException e) { watch = null; }
    }

    @SuppressWarnings("deprecation")   // setSpeakerphoneOn: before Android 12 only
    private static void audioOff(Context app) {
        watchRoutes(app, false);
        backStop();
        AudioManager am = app.getSystemService(AudioManager.class);
        if (am != null && on) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) am.clearCommunicationDevice();
            else { scoOff(am); am.setSpeakerphoneOn(false); }
            if (focus != null) am.abandonAudioFocusRequest(focus);
            am.setMode(modeBefore);
        }
        focus = null;
        on = false;
        held = false;
        MAIN.removeCallbacks(SETTLED);
        MAIN.postDelayed(SETTLED, SETTLE_MS);
        routeNow = null;
        seen = new ArrayList<>();
        hold(app, false);
        roam(app, false);
    }

    /** The proximity wake lock: the screen off at the ear (no stray touches), back on once the phone leaves it. */
    private static void hold(Context app, boolean want) {
        PowerManager pm = app.getSystemService(PowerManager.class);
        if (want && proximity == null && pm != null && pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
            proximity = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "sigelo:call");
            proximity.setReferenceCounted(false);
            proximity.acquire(4 * 60 * 60 * 1000L);   // a bound for a call left on; let go at its end
        } else if (!want && proximity != null) {
            if (proximity.isHeld()) proximity.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY);
            proximity = null;
        }
    }

    private static PendingIntent openApp(Context app) {
        Intent i = new Intent(app, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        return PendingIntent.getActivity(app, NOTE_CALL, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    // ---------------------------------------------------------------- the service: the foreground, its notification

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_DECLINE.equals(intent.getAction())) {
            // The ring's Decline: the ring stopped, the page that rang it ends the call (the receiver's sends `end declined`).
            String id = intent.getStringExtra(EXTRA_CALL);
            boolean byReceiver = ringByReceiver;
            ring(getApplicationContext(), false, null);
            if (callId(id)) {
                if (byReceiver) Receiver.callAction("decline", id);
                else {
                    SigeloBridge b = StayConnected.page;
                    if (b != null) b.callAction("decline", id);
                }
            }
            if (!on) stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_HANGUP.equals(intent.getAction())) {
            // The notification's Hang up: the page's Line ends the call (and turns this off through "call").
            SigeloBridge b = StayConnected.page;
            if (b != null) b.hangup();
            else { audioOff(getApplicationContext()); stopSelf(); }
            return START_NOT_STICKY;
        }
        String name = intent == null ? "" : intent.getStringExtra(EXTRA_NAME);
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL_CALL, getString(R.string.call_channel), NotificationManager.IMPORTANCE_LOW);
        ch.setSound(null, null);
        if (nm != null) nm.createNotificationChannel(ch);
        PendingIntent hangUp = PendingIntent.getService(this, NOTE_CALL, new Intent(this, CallService.class).setAction(ACTION_HANGUP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String who = name == null || name.isEmpty() ? getString(R.string.app_name) : name;
        Notification.Builder b = new Notification.Builder(this, CHANNEL_CALL)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(who)
                .setContentText(getString(R.string.call_ongoing))
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(new Notification.Builder(this, CHANNEL_CALL).setSmallIcon(R.drawable.ic_launcher_foreground)
                        .setContentTitle(getString(R.string.app_name)).setContentText(getString(R.string.call_ongoing)).build())
                .setOngoing(true)
                .setUsesChronometer(true)
                .setWhen(System.currentTimeMillis())
                .setContentIntent(openApp(this));
        if (Build.VERSION.SDK_INT >= 31) b.setStyle(Notification.CallStyle.forOngoingCall(new Person.Builder().setName(who).build(), hangUp));
        else b.addAction(new Notification.Action.Builder(null, getString(R.string.call_hangup), hangUp).build());
        Notification n = b.build();
        try {
            if (Build.VERSION.SDK_INT >= 30) startForeground(NOTE_CALL, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(NOTE_CALL, n);
        } catch (RuntimeException e) {
            // Android 14+ refuses a microphone service started while the app is not in use (SecurityException,
            // ForegroundServiceStartNotAllowedException): no call audio here. The audio let go, this service stopped, the page
            // told as by the notification's Hang up (its Line ends the call); never the app's crash.
            audioOff(getApplicationContext());
            stopSelf();
            SigeloBridge page = StayConnected.page;
            if (page != null) page.hangup();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent root) {
        // The app swiped away: its page (and the call) are gone; nothing to hold.
        audioOff(getApplicationContext());
        stopSelf();
    }

    @Override
    public void onDestroy() {
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }
}
