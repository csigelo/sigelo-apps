// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.regex.Pattern;

/**
 * A file shared into sigelo (ACTION_SEND's EXTRA_STREAM), copied into this app's cache (cache/share/) from the moment its
 * intent arrives (MainActivity: onCreate, onNewIntent, and a second instance before it hands over and finishes), while the
 * read grant Android attached to that activity holds. 0.1.22 and 0.1.23 read the URI later, at the page's share-take, after
 * the grant had ended with the activity that received it (a second instance hands over and finishes): "The grant to read it
 * is gone", then "Nothing shared".
 *
 * The URI is read here only (take, then copy on this class's own thread): its type, name and size asked, its stream opened
 * (an open descriptor reads on after the grant ends; `opened` runs then, and only then may a second instance finish), and
 * copied whole into cache/share/. take removes EXTRA_STREAM and the ClipData from the intent at once, so nothing after it
 * can reach the URI. The page reads the copy (BigFiles.held: it becomes a doc beside the photos, sent as a photo taken is);
 * a copy dropped (the page's Cancel, a later share replacing it, the page never taking it) is deleted. At most MAX bytes,
 * and never closer than SPARE to a full phone: else refused with a plain sentence, the partial copy deleted.
 */
final class HeldShare {
    /** A shared file at most this: a transfer's own limit (BigFiles.hash, apps/contact/transfer.mjs MAX_SIZE: 16 GiB). */
    static final long MAX = 16L << 30;
    /** Room left free on the phone beside the copy. */
    static final long SPARE = 64L << 20;
    static final String TOO_LARGE = "this file is too large to share into Sigelo (at most 16 GiB)";
    static final String NO_ROOM = "not enough free space on this phone to take this file";
    static final String UNREADABLE = "the shared file cannot be read";
    static final String NOT_OURS = "this file cannot be shared into Sigelo";
    private static final Pattern EXT = Pattern.compile("^\\.[a-z0-9]{1,10}$");
    /** One copy at a time, off the main thread; a share dropped meanwhile stops its copy at the next block. */
    private static final ExecutorService COPY = Executors.newSingleThreadExecutor();
    private static final SecureRandom RNG = new SecureRandom();
    /** Leftovers (a process ended during a copy, a share never taken before the app closed) older than this are deleted. */
    private static final long STALE_MS = 24L * 3600 * 1000;

    /** cache/share/<32 hex>: whole once done; part: the copy while it runs. */
    private final File file, part;
    private String name = "file", type = "application/octet-stream";
    private long size = -1;
    private String check, message;   // a refusal: the copy failed, too large, no room, not another app's file
    private boolean done, dropped, claimed;
    private Runnable onDone;
    private Handler onDoneOn;

    private HeldShare(File dir) {
        byte[] b = new byte[16];
        RNG.nextBytes(b);
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x & 255));
        this.file = new File(dir, s.toString());
        this.part = new File(dir, s + ".part");
    }

    static File dir(Context c) {
        File d = new File(c.getCacheDir(), "share");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    /** Copies left from before (older than STALE_MS): deleted (MainActivity, the first instance's start). */
    static void sweep(Context c) {
        File[] old = dir(c).listFiles();
        if (old == null) return;
        long now = System.currentTimeMillis();
        for (File f : old) {
            //noinspection ResultOfMethodCallIgnored
            if (now - f.lastModified() > STALE_MS) f.delete();
        }
    }

    /**
     * The intent's shared file, its copy started (main thread, the moment the intent arrives): null when it carries no stream
     * (a text, or not ACTION_SEND, or brought back from the recent apps). `opened` (may be null) runs on the main thread once
     * the stream is open or refused: a second instance finishes then, not before (its finish ends the grant).
     */
    @SuppressWarnings("deprecation")   // getParcelableExtra(String): the one form API 28 to 35 share
    static HeldShare take(Activity a, Intent i, Runnable opened) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction()) || (i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null;
        Object stream = i.getParcelableExtra(Intent.EXTRA_STREAM);
        if (!(stream instanceof Uri)) return null;
        final Uri u = (Uri) stream;
        // From here on the intent carries no URI: the bridge, a hand-over, a restart see the copy only.
        i.removeExtra(Intent.EXTRA_STREAM);
        i.setClipData(null);
        final Context app = a.getApplicationContext();
        final String given = i.getType();
        final Handler main = new Handler(Looper.getMainLooper());
        final HeldShare h = new HeldShare(dir(app));
        if (!foreign(app, u)) {
            h.finish(-1, "share", NOT_OURS);
            if (opened != null) main.post(opened);
            return h;
        }
        try {
            COPY.execute(() -> h.copy(app, u, given, main, opened));
        } catch (RejectedExecutionException e) {
            h.finish(-1, "share", UNREADABLE);
            if (opened != null) main.post(opened);
        }
        return h;
    }

    /**
     * A content URI another app gave: not this app's own (its package's authorities, PhotoProvider), never a file. This
     * process may read those and the sending app may not: a hostile app sharing them would have the page send private files.
     */
    static boolean foreign(Context c, Uri u) {
        String a = u.getAuthority(), pkg = c.getPackageName();
        // "0@io.sigelo.app.photos": the resolver drops a user id before the "@" and opens our own provider; any "@" is refused,
        // and the rest compared without regard to case.
        if (!"content".equals(u.getScheme()) || a == null || a.isEmpty() || a.indexOf('@') >= 0) return false;
        String l = a.toLowerCase(java.util.Locale.ROOT), p = pkg.toLowerCase(java.util.Locale.ROOT);
        return !l.equals(PhotoProvider.AUTHORITY.toLowerCase(java.util.Locale.ROOT)) && !l.equals(p) && !l.startsWith(p + ".");
    }


    /** On COPY: the type, name and size asked, the stream opened (then `opened`), copied whole into part, then file. */
    private void copy(Context app, Uri u, String given, Handler main, Runnable opened) {
        ParcelFileDescriptor pfd = null;
        long said = -1;
        try {
            ContentResolver cr = app.getContentResolver();
            String t = given;
            if (t == null || t.indexOf('*') >= 0) {
                try {
                    t = cr.getType(u);
                } catch (RuntimeException e) {
                    t = null;
                }
            }
            String n = null;
            try (Cursor c = cr.query(u, new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME), si = c.getColumnIndex(OpenableColumns.SIZE);
                    if (ni >= 0 && !c.isNull(ni)) n = c.getString(ni);
                    if (si >= 0 && !c.isNull(si)) said = c.getLong(si);
                }
            } catch (RuntimeException e) {
                // no name or size from the provider: the generic name, the size the copy finds
            }
            synchronized (this) {
                if (n != null) name = BigFiles.clean(n);
                if (t != null) type = t;
            }
            if (said > MAX) {
                finish(-1, "share", TOO_LARGE);
                return;
            }
            if (said >= 0 && part.getParentFile() != null && part.getParentFile().getUsableSpace() < said + SPARE) {
                finish(-1, "share", NO_ROOM);
                return;
            }
            try {
                pfd = cr.openFileDescriptor(u, "r");
            } catch (IOException | RuntimeException e) {
                pfd = null;
            }
            if (pfd == null) {
                finish(-1, "share", UNREADABLE);
                return;
            }
        } finally {
            if (opened != null) main.post(opened);
        }
        long got = 0, nextRoom = 16L << 20;
        String why = UNREADABLE;
        try (InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pfd); OutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[64 << 10];
            for (int k; (k = in.read(buf)) >= 0; ) {
                if (isDropped()) throw new IOException("dropped");
                got += k;
                if (got > MAX) {
                    why = TOO_LARGE;
                    throw new IOException("too large");
                }
                if (got >= nextRoom) {
                    nextRoom = got + (16L << 20);
                    if (part.getParentFile() != null && part.getParentFile().getUsableSpace() < SPARE) {
                        why = NO_ROOM;
                        throw new IOException("no room");
                    }
                }
                out.write(buf, 0, k);
            }
        } catch (IOException | RuntimeException e) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            finish(-1, "share", why);
            return;
        }
        if (!part.renameTo(file)) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            finish(-1, "share", UNREADABLE);
            return;
        }
        finish(got, null, null);
    }

    /** The copy ended (whole, or refused): its waiter told on the main thread; a copy dropped meanwhile deleted. */
    private void finish(long n, String chk, String msg) {
        Runnable r;
        Handler on;
        boolean gone;
        synchronized (this) {
            size = n;
            check = chk;
            message = msg;
            done = true;
            gone = dropped;
            r = onDone;
            on = onDoneOn;
            onDone = null;
        }
        if (gone || chk != null) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
        if (r != null && !gone) on.post(r);
    }

    /** r on `on`'s thread once the copy has ended (at once when it has). */
    void whenDone(Handler on, Runnable r) {
        boolean now;
        synchronized (this) {
            now = done;
            if (!now) {
                onDone = r;
                onDoneOn = on;
            }
        }
        if (now) on.post(r);
    }

    synchronized boolean isDropped() {
        return dropped;
    }

    synchronized String name() {
        return name;
    }

    synchronized String type() {
        return type;
    }

    synchronized long size() {
        return size;
    }

    /** The refusal's check, or null when the copy is whole (or still running). */
    synchronized String check() {
        return check;
    }

    synchronized String message() {
        return message;
    }

    /** The name's extension ("" or ".jpg"...), checked: BigFiles.held names the doc's file with it (PhotoProvider's types). */
    synchronized String ext() {
        int dot = name.lastIndexOf('.');
        String e = dot < 0 ? "" : name.substring(dot).toLowerCase(Locale.ROOT);
        return EXT.matcher(e).matches() ? e : "";
    }

    /** The whole copy, now the taker's (BigFiles.held moves it): refused when it is not whole, was dropped or taken already. */
    File claim() throws SigeloBridge.Refused {
        synchronized (this) {
            if (!done || dropped || claimed) throw new SigeloBridge.Refused("share", "nothing shared");
            if (check != null) throw new SigeloBridge.Refused(check, message);
            claimed = true;
        }
        if (!file.isFile()) throw new SigeloBridge.Refused("share", UNREADABLE);
        return file;
    }

    /** Dropped (Cancel, replaced, never taken): the copy deleted, or stopped and deleted when it is still running. */
    void drop() {
        boolean now;
        synchronized (this) {
            if (claimed || dropped) return;
            dropped = true;
            onDone = null;
            now = done;
        }
        if (now) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }
}
