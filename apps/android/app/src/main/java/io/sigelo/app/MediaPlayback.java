// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import java.util.Arrays;
import java.util.List;

/**
 * The page's music and voice messages to Android (apps/agent/ui.js "MUSIC"; the page's side apps/web/platform-android.mjs
 * media, boot.mjs local.media). The sound itself is the WebView's own <audio>: this class holds what Android needs around
 * it, on the platform's own classes (android.media.session.MediaSession, Notification.MediaStyle; no AndroidX). One bridge
 * operation (SigeloBridge "media"), one event, all on the main thread:
 *
 *   media {state, kind, title, artist?, duration?, position?}   playing: a MediaSession (title and artist, the length, the
 *          position; never the chat's name), active, so a headset's or a Bluetooth device's buttons and the lock screen reach
 *          it; a media-style notification (channel "media", low importance: no sound) with Previous, Pause, Next and Stop
 *          (a voice message: Pause and Stop); this service in the foreground, type mediaPlayback, so playback lives on with
 *          the app minimised and push off; the audio focus asked (USAGE_MEDIA), a headset unplugged (AUDIO_BECOMING_NOISY)
 *          pauses. paused: the notification stays with Play, the foreground let go (DETACH: the notification kept, Android
 *          may end the service), the focus given back unless a transient loss paused it. stopped: all of it gone.
 *   {ev:"media-action", action, position?}   to the page (SigeloBridge.mediaAction): play | pause | previous | next | stop |
 *          seek (position in seconds), from the notification's buttons, the session (headset, lock screen, a watch, a car),
 *          the focus and the headset unplugged. The page runs the same handlers its navigator.mediaSession has.
 *
 * Audio focus: lost (another player started) → pause; lost for a while (a call, a navigation prompt that asks it) → pause,
 * then play again when it comes back, if it was playing; a duck: music is ducked by Android itself (API 26+), a voice message
 * pauses (setWillPauseWhenDucked). A call takes precedence: CallService asks AUDIOFOCUS_GAIN_TRANSIENT for its
 * USAGE_VOICE_COMMUNICATION, which pauses this; while the audio mode is not normal (a call of ours or another app's) no focus
 * is asked here at all, so a Play during a call never takes the call's focus (CallService would hold the call).
 * The WebView may hold a focus of its own for the same <audio> (Chromium's media session; not known on every version): two
 * holders in one app would pause each other. So a loss within SETTLE_MS of our own ask while playing, or a pause of the page
 * within SETTLE_MS of it with no action of ours, is read as the WebView's own focus: ours is given back, never asked again
 * while this process lives (the WebView pauses, ducks and resumes by itself), and a pause it caused is played again once.
 */
public final class MediaPlayback extends Service {
    static final String CHANNEL = "media", ACTION = "io.sigelo.app.MEDIA", EXTRA_ACTION = "action";
    static final String PLAYING = "playing", PAUSED = "paused", STOPPED = "stopped", MUSIC = "music", VOICE = "voice";
    static final List<String> STATES = Arrays.asList(PLAYING, PAUSED, STOPPED);
    static final List<String> KINDS = Arrays.asList(MUSIC, VOICE);
    static final List<String> ACTIONS = Arrays.asList("play", "pause", "previous", "next", "stop", "seek");
    /** A title or an artist at most this long (platform-android.mjs MEDIA_TEXT_MAX). */
    static final int TEXT_MAX = 200;
    /** A length or a position at most this many seconds (platform-android.mjs MEDIA_SECONDS_MAX): a week. */
    static final double SECONDS_MAX = 604_800;
    /** Apart from StayConnected's 1, the call's 2, PushClient's 3 and the ring's 4. */
    private static final int NOTE = 5;
    /** How soon after our own focus ask a loss or a pause is read as the WebView's own focus (see above). */
    private static final long SETTLE_MS = 1_500L;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static Context appContext;
    private static MediaPlayback self;          // the running service, onStartCommand to onDestroy
    private static boolean fgAsked;              // startForegroundService called: startForeground owed
    private static MediaSession session;
    private static String state = STOPPED, kind = MUSIC, title = "", artist = "";
    private static long durationMs = -1, positionMs;
    private static AudioFocusRequest focus;
    private static String focusKind;
    private static boolean hasFocus, resumeOnGain, webFocus;
    private static long askedAt = -1, actedAt = -1;
    private static BroadcastReceiver noisy;

    // ---------------------------------------------------------------- the bridge's operation

    /** The page's word (SigeloBridge "media", checked there): its player's state now. */
    static void update(Context c, String st, String k, String t, String a, double duration, double position) {
        Context app = c.getApplicationContext();
        appContext = app;
        if (STOPPED.equals(st)) {
            stop(app);
            return;
        }
        long now = SystemClock.elapsedRealtime();
        boolean was = PLAYING.equals(state);
        // Paused right after our own ask, and not by us: the WebView lost its own focus to ours. Ours given back for good, played again.
        boolean webPaused = PAUSED.equals(st) && was && hasFocus && !webFocus && askedAt >= 0 && now - askedAt < SETTLE_MS && (actedAt < 0 || now - actedAt >= SETTLE_MS);
        state = st;
        kind = k;
        title = t;
        artist = a == null ? "" : a;
        durationMs = duration >= 0 ? Math.round(duration * 1000) : -1;
        positionMs = position >= 0 ? Math.round(position * 1000) : 0;
        sessionOn(app);
        if (webPaused) {
            webFocus = true;
            focusOff(app);
            action("play", -1);
        } else if (PLAYING.equals(st)) focusOn(app);
        else if (!resumeOnGain) focusOff(app);
        noisyWatch(app, PLAYING.equals(st));
        show(app);
    }

    /** Everything let go: the session, the focus, the notification, the service (the page stopped, closed or reloaded). */
    static void stop(Context c) {
        Context app = c.getApplicationContext();
        state = STOPPED;
        resumeOnGain = false;
        noisyWatch(app, false);
        focusOff(app);
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        NotificationManager nm = app.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(NOTE);
        if (self != null && !fgAsked) {
            self.stopForeground(STOP_FOREGROUND_REMOVE);
            self.stopSelf();
        }
    }

    /** To the page (the session's buttons, the notification's, the focus): {ev:"media-action"}; no page: nothing can play. */
    private static void action(String a, double position) {
        actedAt = SystemClock.elapsedRealtime();
        SigeloBridge b = StayConnected.page;
        if (b != null) b.mediaAction(a, position);
        else if (appContext != null) stop(appContext);
    }

    // ---------------------------------------------------------------- the session: headset, lock screen, Bluetooth

    private static void sessionOn(Context app) {
        if (session == null) {
            session = new MediaSession(app, "sigelo");
            session.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() { action("play", -1); }

                @Override
                public void onPause() { action("pause", -1); }

                @Override
                public void onSkipToNext() { action("next", -1); }

                @Override
                public void onSkipToPrevious() { action("previous", -1); }

                @Override
                public void onStop() { action("stop", -1); }

                @Override
                public void onSeekTo(long ms) { action("seek", Math.max(0, ms) / 1000.0); }
            }, MAIN);
        }
        MediaMetadata.Builder m = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist);
        if (durationMs > 0) m.putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        session.setMetadata(m.build());
        long acts = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP;
        if (durationMs > 0) acts |= PlaybackState.ACTION_SEEK_TO;
        if (MUSIC.equals(kind)) acts |= PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS;
        boolean on = PLAYING.equals(state);
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(acts)
                .setState(on ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, positionMs, on ? 1f : 0f, SystemClock.elapsedRealtime())
                .build());
        session.setActive(true);
    }

    // ---------------------------------------------------------------- audio focus

    private static void focusOn(Context app) {
        if (webFocus || hasFocus) return;
        AudioManager am = app.getSystemService(AudioManager.class);
        if (am == null) return;
        if (am.getMode() != AudioManager.MODE_NORMAL) return;   // a call holds the audio: never its focus (see above)
        if (focus == null || !kind.equals(focusKind)) {
            boolean voice = VOICE.equals(kind);
            focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(voice ? AudioAttributes.CONTENT_TYPE_SPEECH : AudioAttributes.CONTENT_TYPE_MUSIC).build())
                    .setWillPauseWhenDucked(voice)
                    .setOnAudioFocusChangeListener(MediaPlayback::focusChanged, MAIN)
                    .build();
            focusKind = kind;
        }
        askedAt = SystemClock.elapsedRealtime();
        hasFocus = am.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private static void focusOff(Context app) {
        resumeOnGain = false;
        if (!hasFocus || focus == null) { hasFocus = false; return; }
        AudioManager am = app.getSystemService(AudioManager.class);
        if (am != null) am.abandonAudioFocusRequest(focus);
        hasFocus = false;
    }

    private static void focusChanged(int change) {
        Context app = appContext;
        if (app == null || STOPPED.equals(state)) return;
        boolean on = PLAYING.equals(state);
        switch (change) {
            case AudioManager.AUDIOFOCUS_LOSS:
                // Lost within SETTLE_MS of our ask while playing: the WebView asked its own for the same sound; it keeps it.
                if (on && !webFocus && askedAt >= 0 && SystemClock.elapsedRealtime() - askedAt < SETTLE_MS) {
                    webFocus = true;
                    focusOff(app);
                    return;
                }
                focusOff(app);
                if (on) action("pause", -1);
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:   // a voice message only (setWillPauseWhenDucked); music is ducked by Android
                if (on) {
                    resumeOnGain = true;
                    action("pause", -1);
                }
                break;
            case AudioManager.AUDIOFOCUS_GAIN:
                hasFocus = true;
                if (resumeOnGain) {
                    resumeOnGain = false;
                    if (PAUSED.equals(state)) action("play", -1);
                }
                break;
            default:
                break;
        }
    }

    /** A headset unplugged or a Bluetooth device gone while playing: paused, as every player does (not out of the speaker). */
    private static void noisyWatch(Context app, boolean want) {
        if (want && noisy == null) {
            noisy = new BroadcastReceiver() {
                @Override
                public void onReceive(Context c, Intent i) {
                    if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(i.getAction()) && PLAYING.equals(state)) action("pause", -1);
                }
            };
            IntentFilter f = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) app.registerReceiver(noisy, f, Context.RECEIVER_NOT_EXPORTED);
            else app.registerReceiver(noisy, f);
        } else if (!want && noisy != null) {
            try {
                app.unregisterReceiver(noisy);
            } catch (IllegalArgumentException e) {
                // not registered
            }
            noisy = null;
        }
    }

    // ---------------------------------------------------------------- the notification, the foreground

    /** The notification shown, and the service in the foreground while playing (started first if it is not running). */
    private static void show(Context app) {
        if (self != null) {
            self.post();
            return;
        }
        if (PLAYING.equals(state)) {
            try {
                fgAsked = true;
                app.startForegroundService(new Intent(app, MediaPlayback.class));
                return;
            } catch (RuntimeException e) {
                // Android refused a foreground service from the background (12+): the notification all the same, no service
                fgAsked = false;
            }
        }
        NotificationManager nm = app.getSystemService(NotificationManager.class);
        if (nm != null && session != null) nm.notify(NOTE, note(app));
    }

    /** This service's notification now: in the foreground while playing, detached (kept, dismissable) while paused. */
    private void post() {
        boolean owed = fgAsked;
        fgAsked = false;
        Notification n = note(this);
        if (PLAYING.equals(state) || owed) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTE, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                else startForeground(NOTE, n);
            } catch (RuntimeException e) {
                // refused (started from the background, Android 12+): shown below as a plain notification
            }
        }
        if (STOPPED.equals(state)) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return;
        }
        if (!PLAYING.equals(state)) stopForeground(STOP_FOREGROUND_DETACH);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NOTE, n);
    }

    private static Notification note(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, c.getString(R.string.media_channel), NotificationManager.IMPORTANCE_LOW);
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        if (nm != null) nm.createNotificationChannel(ch);
        boolean on = PLAYING.equals(state), music = MUSIC.equals(kind);
        Notification.Action play = act(c, on ? "pause" : "play", on ? R.drawable.ic_pip_pause : R.drawable.ic_pip_play, on ? R.string.media_pause : R.string.media_play);
        Notification.Action stop = act(c, "stop", R.drawable.ic_media_stop, R.string.media_stop);
        String what = c.getString(music ? R.string.media_music : R.string.media_voice);
        Notification.Builder b = new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(title.isEmpty() ? what : title)
                .setContentText(artist)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setOngoing(on)
                .setContentIntent(openApp(c))
                .setDeleteIntent(pending(c, "stop"));   // swiped away while paused: stopped
        Notification.MediaStyle style = new Notification.MediaStyle();
        if (session != null) style.setMediaSession(session.getSessionToken());
        if (music) {
            b.addAction(act(c, "previous", R.drawable.ic_media_previous, R.string.media_previous)).addAction(play)
                    .addAction(act(c, "next", R.drawable.ic_media_next, R.string.media_next)).addAction(stop);
            style.setShowActionsInCompactView(0, 1, 2);
        } else {
            b.addAction(play).addAction(stop);
            style.setShowActionsInCompactView(0, 1);
        }
        b.setStyle(style);
        // The lock screen without the title and artist ("Sigelo", Music or Voice message), the same buttons.
        Notification.Builder pub = new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(c.getString(R.string.app_name))
                .setContentText(what)
                .setShowWhen(false)
                .setStyle(new Notification.MediaStyle().setShowActionsInCompactView(0))
                .addAction(play);
        b.setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(pub.build());
        return b.build();
    }

    private static Notification.Action act(Context c, String a, int icon, int label) {
        return new Notification.Action.Builder(Icon.createWithResource(c, icon), c.getString(label), pending(c, a)).build();
    }

    /** A button's intent back to this service, ours only (explicit, immutable), one request code per action. */
    private static PendingIntent pending(Context c, String a) {
        Intent i = new Intent(c, MediaPlayback.class).setAction(ACTION).putExtra(EXTRA_ACTION, a);
        return PendingIntent.getService(c, NOTE * 16 + ACTIONS.indexOf(a), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static PendingIntent openApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        return PendingIntent.getActivity(c, NOTE, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    // ---------------------------------------------------------------- the service

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        self = this;
        appContext = getApplicationContext();
        if (intent != null && ACTION.equals(intent.getAction())) {
            String a = intent.getStringExtra(EXTRA_ACTION);
            if (fgAsked) post();
            if (STOPPED.equals(state) && session == null) {
                stopSelf();   // a button of a notification left from a page that is gone
                return START_NOT_STICKY;
            }
            if (a != null && ACTIONS.contains(a) && !"seek".equals(a)) action(a, -1);
            return START_NOT_STICKY;
        }
        post();
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent root) {
        // The app swiped away: its page (and its <audio>) are gone.
        stop(getApplicationContext());
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (self == this) self = null;
        stopForeground(STOP_FOREGROUND_DETACH);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }
}
