// SPDX-License-Identifier: AGPL-3.0-only
package io.sigelo.app;

import android.Manifest;
import android.annotation.TargetApi;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.media.ExifInterface;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceResponse;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * Big files for the page (the page's side: apps/web/platform-android.mjs "big-*",
 * apps/contact/transfer-web.mjs). The page never holds a file whole: it names one by a doc (a token this
 * class keeps, per profile) and reads it by byte range; it writes what it receives into a partial here
 * at offsets, then has the partial kept as a file of the app's own (big-keep). Only the operator's Save to Downloads or
 * Save to gallery (big-land) puts a file into Downloads, Pictures or Movies.
 *
 *   big-pick   the system's document picker, the file manager (ACTION_OPEN_DOCUMENT; images: pictures only; gif: GIFs only), or with
 *              gallery the gallery for photos and videos (galleryIntent: the system's photo picker where it has one,
 *              else ACTION_GET_CONTENT for image/* and video/*, which the gallery apps answer); the read grant kept (a resume after a
 *              restart still reads it) → {doc, name, size, mtime} | {cancelled}; multiple: several may be chosen (EXTRA_ALLOW_MULTIPLE,
 *              at most PICK_MAX) → {docs: [{doc, name, size, mtime}, …], picked: how many were chosen} | {cancelled}
 *   big-photo  a camera app (ACTION_IMAGE_CAPTURE, explicit per app; several: the system's chooser) into this app's private files
 *              through PhotoProvider; CAMERA asked at the first (declared for the scan, Android refuses the intent until it
 *              is granted); the location tags removed unless keepLocation → {doc, name, size, mtime} | {cancelled};
 *              refused no_camera when no camera app can take it (none, or only ones whose own camera permission is off):
 *              the page takes the photo itself (getUserMedia, big-keep), else offers the picker
 *   big-hash   each 1 MiB chunk's SHA-256 and the whole file's, here (the page would take minutes) → {name, size, mtime, sha256, hashes}
 *   big-stat   {size, mtime}: the sender checks the file is still the one hashed
 *   big-picture a doc decoded here (ImageDecoder: HEIC too, upright by its EXIF), at most side px long, on white, as a JPEG
 *              → {type, data (base64), w, h, format}: the Me screen's picture; refused picture_format (the file's type) when Android reads none,
 *              picture_large over 100 megapixels (its header) or out of memory
 *   a range    GET ORIGIN/.big/<doc>?size=&mtime=&from=&to= (MainActivity.serve → range): those bytes (≤ 1 MiB),
 *              409 when size or mtime moved, 404 for any other doc. No base64: the page fetch()es them. No from/to:
 *              the whole file, up to 64 MiB (a photo the page downscales for its preview).
 *   big-write  bytes at an offset of <part>.part in this profile's private storage; big-flush: on disk (fsync)
 *   big-digest the partial read back whole (SHA-256); big-drop: gone; big-free: bytes free here
 *   big-land   (Save to Downloads, Save to gallery, a backup) the partial moved into Downloads, or with gallery (a photo or a video) into Pictures or Movies (MediaStore, IS_PENDING until the copy is whole, a 1 MiB
 *              buffer; Android 9: the public folder, WRITE_EXTERNAL_STORAGE asked at the first) → {uri, name};
 *              refused "land" with why (no permission, no room): the page says it, the partial kept
 *   big-open   a file kept here (doc: sent or received), or one an app of before put in Downloads (uri), opened by the system's viewer (ACTION_VIEW, a read grant)
 *   big-awake  FLAG_KEEP_SCREEN_ON while a transfer moves
 *   big-keep   a partial kept as a file in files/photos beside the photos, under its name → {doc, name, size, mtime, url}: a
 *              file received, whole and checked (apps/contact/transfer-web.mjs land), or a recording the page wrote (a voice
 *              message, apps/contact/voice-web.mjs), sent as a photo is;
 *              temp: a copy made only to open or share a received file, deleted at a start STALE_MS later (sweep)
 *   big-forget a doc let go (the compose screen's Cancel or ×, a sent file's transfer removed, its chat deleted): a file
 *              kept here deleted, a picked file's read grant released (the file itself untouched) → {gone}
 *   big-url    a file an app of before put in Downloads (a content URI of the media store) as a doc the page reads → {doc, name, size, mtime, url}:
 *              a voice message played in the page (read back by range)
 *   held       a file shared into sigelo from another app (SigeloBridge share-take), copied when its intent arrived (HeldShare),
 *              as a doc of the profile: → as big-pick
 *   mic        RECORD_AUDIO asked at a tap on Voice (before the page's getUserMedia, the only dialog: MainActivity grants
 *              the WebView's own ask once the permission exists) → {granted: true}; refused mic_permission (the next tap
 *              asks again); once Android no longer shows the dialog (refused twice, "don't ask again") mic_blocked at
 *              once: the page opens the app's settings page instead. A refusal is never final.
 *   app-settings  the app's page in the system settings (ACTION_APPLICATION_DETAILS_SETTINGS), where it is allowed
 * part: a transfer id (32 hex). doc: 32 hex. profile: as the keystore's (p1, p2…).
 */
final class BigFiles {
    static final int CHUNK = 1 << 20;
    static final int REQ_PICK = 5, REQ_PHOTO = 6, REQ_CAMERA_PHOTO = 7, REQ_STORAGE = 8, REQ_MIC = 9;
    private static final Pattern HEX32 = Pattern.compile("^[0-9a-f]{32}$");
    private static final Pattern PROFILE = Pattern.compile("^p[1-9][0-9]{0,2}$");
    private static final Pattern SAFE_NAME = Pattern.compile("[\\\\/:*?\"<>|\\x00-\\x1f]");
    private static final int NAME_MAX = 200;
    /** Files in one pick (multiple): the page sends at most 8 at once; a few more kept from a long selection are dropped there. */
    static final int PICK_MAX = 16;
    /** A file read whole by the page (no from/to: a photo it downscales for the preview): at most this. */
    private static final long PREVIEW_MAX = 64L << 20;
    /** from= and to= of a range: decimal, short enough for a long. */
    private static final Pattern OFFSET = Pattern.compile("^\\d{1,15}$");

    /** An answer to the page, or a refusal (SigeloBridge.Refused), from any thread. */
    interface Reply {
        void ok(JSONObject o);

        void no(String check, String message);
    }

    private final MainActivity activity;
    private final SharedPreferences prefs;
    private final SecureRandom rng = new SecureRandom();
    private final Map<String, RandomAccessFile> open = new ConcurrentHashMap<>();
    private Reply pendingPick, pendingPhoto, pendingStorage, pendingMic;   // the main thread's
    private String pendingPickProfile, pendingPhotoProfile, pendingPhotoDoc;
    private boolean pendingKeepLocation, pendingPickMultiple;
    private Runnable afterStorage;

    BigFiles(MainActivity activity, SharedPreferences prefs) {
        this.activity = activity;
        this.prefs = prefs;
    }

    static String profileOf(JSONObject m) throws SigeloBridge.Refused {
        String p = m.optString("profile", "p1");
        if (!PROFILE.matcher(p).matches()) throw new SigeloBridge.Refused("profile", "not a profile id");
        return p;
    }

    private static String hex32(JSONObject m, String key) throws SigeloBridge.Refused {
        String v = m.optString(key);
        if (!HEX32.matcher(v).matches()) throw new SigeloBridge.Refused("big", key + ": 32 hex digits");
        return v;
    }

    private String newToken() {
        byte[] b = new byte[16];
        rng.nextBytes(b);
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x & 255));
        return s.toString();
    }

    // ---------------------------------------------------------------- docs: what the page may read

    /** A doc kept: "u:<content uri>" (picked) or "f:<file in files/photos>" (taken), per profile. */
    private void keepDoc(String profile, String doc, String where) {
        prefs.edit().putString("doc." + profile + "." + doc, where).apply();
    }

    private String docOf(String profile, String doc) throws SigeloBridge.Refused {
        String w = HEX32.matcher(doc).matches() ? prefs.getString("doc." + profile + "." + doc, null) : null;
        if (w == null) throw new SigeloBridge.Refused("file", "no such file here (pick it again)");
        return w;
    }

    /**
     * The files kept here (a photo taken, a shared-in copy, a recording, the chat's copy of each sent): files/photos, the app's
     * private storage, which Android never clears on its own (cache/photos before: its files moved here at a start, sweep).
     */
    static File photos(Context a) {
        File d = new File(a.getFilesDir(), "photos");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    /** Where kept files were before (the cache: Android may clear it when space runs low). */
    static File oldPhotos(Context a) {
        return new File(a.getCacheDir(), "photos");
    }

    private long[] statOf(String where) throws SigeloBridge.Refused {
        if (where.startsWith("f:")) {
            File f = new File(photos(activity), where.substring(2));
            if (!f.isFile()) throw new SigeloBridge.Refused("file_changed", "the photo is gone");
            return new long[] {f.length(), f.lastModified()};
        }
        Uri u = Uri.parse(where.substring(2));
        try (Cursor c = activity.getContentResolver().query(u, null, null, null, null)) {
            if (c == null || !c.moveToFirst()) throw new SigeloBridge.Refused("file_changed", "the file is gone");
            // The time: the document's (ms), else the media store's DATE_MODIFIED (s), so a resume still sees an edit.
            int si = c.getColumnIndex(OpenableColumns.SIZE), mi = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
            int di = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED);
            long size = si >= 0 && !c.isNull(si) ? c.getLong(si) : -1;
            long mtime = mi >= 0 && !c.isNull(mi) ? c.getLong(mi) : di >= 0 && !c.isNull(di) ? c.getLong(di) * 1000 : 0;
            if (size < 0) throw new SigeloBridge.Refused("file", "the provider does not say the file's size");
            return new long[] {size, mtime};
        } catch (SecurityException e) {
            throw new SigeloBridge.Refused("file_changed", "the grant to read it is gone (pick it again)");
        }
    }

    private String nameOf(String where) {
        if (where.startsWith("f:")) return prefs.getString("name." + where.substring(2), where.substring(2));
        try (Cursor c = activity.getContentResolver().query(Uri.parse(where.substring(2)), new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return clean(c.getString(0));
        } catch (RuntimeException e) {
            // no name: the generic one
        }
        return "file";
    }

    static String clean(String name) {
        String n = SAFE_NAME.matcher(name == null ? "" : name).replaceAll("_").trim();
        if (n.isEmpty() || n.equals(".") || n.equals("..")) n = "file";
        return n.length() > NAME_MAX ? n.substring(n.length() - NAME_MAX) : n;
    }

    /** The file opened for reading (a content URI through its descriptor, so it can seek). */
    private FileInputStream open(String where) throws IOException {
        if (where.startsWith("f:")) return new FileInputStream(new File(photos(activity), where.substring(2)));
        ParcelFileDescriptor pfd = activity.getContentResolver().openFileDescriptor(Uri.parse(where.substring(2)), "r");
        if (pfd == null) throw new IOException("the provider gave no file");
        return new ParcelFileDescriptor.AutoCloseInputStream(pfd);
    }

    /**
     * The file opened at offset for reading: seeked, and only when the channel says it is there; else (a provider's
     * pipe cannot seek) opened again and read up to the offset (bounded: the file ends).
     */
    private InputStream openAt(String where, long offset) throws IOException {
        FileInputStream in = open(where);
        try {
            if (offset == 0) return in;
            try {
                if (in.getChannel().position(offset).position() == offset) return in;
            } catch (IOException e) {
                // no seek: read up to it below
            }
            in.close();
            in = open(where);
            byte[] buf = new byte[64 << 10];
            long left = offset;
            while (left > 0) {
                int k = in.read(buf, 0, (int) Math.min(buf.length, left));
                if (k < 0) throw new IOException("the file ends before the offset");
                left -= k;
            }
            return in;
        } catch (IOException | RuntimeException e) {
            in.close();
            throw e;
        }
    }

    private JSONObject describe(String profile, String doc, String where) throws SigeloBridge.Refused, JSONException {
        long[] st = statOf(where);
        return new JSONObject().put("doc", doc).put("name", nameOf(where)).put("size", st[0]).put("mtime", st[1])
            .put("url", MainActivity.ORIGIN + "/.big/" + doc + "?size=" + st[0] + "&mtime=" + st[1] + "&profile=" + profile);
    }

    // ---------------------------------------------------------------- pick and photo (main thread)

    /** The GIF pick's types: GIFs, and the videos messengers save them as. */
    static final String[] GIF_TYPES = {"image/gif", "video/mp4", "video/webm"};

    void pick(JSONObject m, Reply r) throws SigeloBridge.Refused {
        String profile = profileOf(m);
        if (pendingPick != null) pendingPick.no("cancelled", "another pick");
        pendingPick = r;
        pendingPickProfile = profile;
        pendingPickMultiple = m.optBoolean("multiple", false);
        // gallery: the gallery, photos and videos (the composer's "Photos and videos"); images: pictures only in the file
        // manager (an older page's Photo). gif: GIFs, and the MP4 and WebM that messengers save GIFs as (sent as a file).
        // Anything else: the file manager, any file (the composer's "Files").
        // stills: the gallery's photos alone, no videos (a profile picture).
        boolean gif = m.optBoolean("gif", false), gallery = m.optBoolean("gallery", false) && !gif, stills = gallery && m.optBoolean("stills", false);
        List<Intent> tries = new ArrayList<>();
        if (gallery) tries.addAll(galleryIntents(pendingPickMultiple, stills ? "image/*" : null));
        Intent doc = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(gif ? "*/*" : gallery || m.optBoolean("images", false) ? "image/*" : "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, pendingPickMultiple)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        if (gif) doc.putExtra(Intent.EXTRA_MIME_TYPES, GIF_TYPES);
        if (gallery && !stills) doc.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, MEDIA_TYPES);
        tries.add(doc);
        // The first that some app answers: the photo picker, a gallery app, then the file manager.
        for (Intent i : tries) {
            try {
                activity.startActivityForResult(i, REQ_PICK);
                return;
            } catch (ActivityNotFoundException e) {
                // the next way
            }
        }
        pendingPick = null;
        r.no("pick", "no file picker on this phone");
    }

    /** The gallery pick's types: photos and videos. */
    static final String[] MEDIA_TYPES = {"image/*", "video/*"};

    /** The system's photo picker (MediaStore.ACTION_PICK_IMAGES): Android 13 and later, and 11 or 12 with its system update. */
    static boolean photoPicker() {
        if (Build.VERSION.SDK_INT >= 33) return true;
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && android.os.ext.SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R) >= 2;
    }

    /**
     * The ways into the gallery for photos and videos, in order: the system's photo picker (no type: both; several:
     * up to PICK_MAX, or the picker's own limit when lower), then ACTION_GET_CONTENT for image/* and video/* (every gallery app
     * answers it). typeOf: null, else the one type the picker shows (a page's input accept="image/*").
     */
    static List<Intent> galleryIntents(boolean multiple, String typeOf) {
        List<Intent> out = new ArrayList<>();
        if (photoPicker()) {
            Intent p = new Intent(MediaStore.ACTION_PICK_IMAGES);
            if (typeOf != null) p.setType(typeOf);
            if (multiple) p.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.max(2, Math.min(PICK_MAX, MediaStore.getPickImagesMaxLimit())));
            out.add(p);
        }
        Intent g = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        if (typeOf != null) g.setType(typeOf);
        else g.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, MEDIA_TYPES);
        out.add(g);
        return out;
    }

    static List<Intent> galleryIntents(boolean multiple) { return galleryIntents(multiple, null); }

    void photo(JSONObject m, Reply r) throws SigeloBridge.Refused {
        String profile = profileOf(m);
        // No camera app that can take it (0.1.16: the stock camera disabled, the tap did nothing; 0.1.23: the stock camera's own
        // permissions off, it opened only to say so): said before CAMERA is asked; the page takes the photo itself then.
        if (cameraApps().isEmpty()) throw new SigeloBridge.Refused("no_camera", NO_CAMERA);
        if (pendingPhoto != null) pendingPhoto.no("cancelled", "another photo");
        pendingPhoto = r;
        pendingPhotoProfile = profile;
        pendingKeepLocation = m.optBoolean("keepLocation", false);
        // CAMERA is declared (the scan): Android refuses ACTION_IMAGE_CAPTURE until it is granted. Asked here at the first.
        if (activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            // Android shows no prompt any more (refused twice, "don't ask again"): the page opens the settings page.
            if (activity.blocked(Manifest.permission.CAMERA)) {
                pendingPhoto = null;
                r.no("camera_blocked", "the camera is off for Sigelo: switch on Camera in its Permissions");
                return;
            }
            activity.asking(Manifest.permission.CAMERA);
            activity.requestPermissions(new String[] {Manifest.permission.CAMERA}, REQ_CAMERA_PHOTO);
            return;
        }
        shoot();
    }

    private void shoot() {
        Reply r = pendingPhoto;
        if (r == null) return;
        List<ComponentName> apps = cameraApps();
        if (apps.isEmpty()) {
            pendingPhoto = null;
            r.no("no_camera", NO_CAMERA);
            return;
        }
        String doc = newToken();
        File f = new File(photos(activity), doc + ".jpg");
        Uri out = PhotoProvider.uriOf(f.getName());
        // One app: straight to it. Several: the system's chooser offers each (an explicit intent per app: the person's own
        // camera app too, which an implicit capture intent no longer reaches on Android 11+).
        Intent[] each = new Intent[apps.size()];
        for (int k = 0; k < each.length; k++) each[k] = capture(out).setComponent(apps.get(k));
        Intent go = each[0];
        if (each.length > 1) {
            go = Intent.createChooser(each[0], "Take the photo with").putExtra(Intent.EXTRA_INITIAL_INTENTS, Arrays.copyOfRange(each, 1, each.length))
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        pendingPhotoDoc = doc;
        try {
            activity.startActivityForResult(go, REQ_PHOTO);
        } catch (ActivityNotFoundException | SecurityException e) {
            pendingPhoto = null;
            r.no("no_camera", NO_CAMERA);
        }
    }

    private static final String NO_CAMERA = "no camera app can take the photo";

    /** The capture intent: the photo into this app's private files (files/photos) through PhotoProvider, the one URI granted (write and read). */
    private static Intent capture(Uri out) {
        Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, out)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        i.setClipData(ClipData.newRawUri("", out));
        return i;
    }

    /**
     * The camera apps that can take the photo, each by its activity (an explicit intent per app). Android 11+ lets an
     * implicit ACTION_IMAGE_CAPTURE reach the preinstalled camera only, so an installed camera app is found by its
     * STILL_IMAGE_CAMERA launcher as well (both in the manifest's <queries>), then asked for ACTION_IMAGE_CAPTURE by package.
     * Left out: an app whose own CAMERA permission is off (0.1.23: the stock Camera, its permissions revoked, opened only to
     * say "allow Camera, Nearby devices in Settings" and nothing was taken), and this app.
     */
    private List<ComponentName> cameraApps() {
        PackageManager pm = activity.getPackageManager();
        Set<String> pkgs = new LinkedHashSet<>();
        for (String action : new String[] {MediaStore.ACTION_IMAGE_CAPTURE, MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA}) {
            for (ResolveInfo ri : pm.queryIntentActivities(new Intent(action), 0)) {
                if (ri.activityInfo != null) pkgs.add(ri.activityInfo.packageName);
            }
        }
        List<ComponentName> out = new ArrayList<>();
        for (String p : pkgs) {
            if (p.equals(activity.getPackageName()) || pm.checkPermission(Manifest.permission.CAMERA, p) != PackageManager.PERMISSION_GRANTED) continue;
            for (ResolveInfo ri : pm.queryIntentActivities(new Intent(MediaStore.ACTION_IMAGE_CAPTURE).setPackage(p), 0)) {
                if (ri.activityInfo != null && ri.activityInfo.exported) {
                    out.add(new ComponentName(ri.activityInfo.packageName, ri.activityInfo.name));
                    break;
                }
            }
        }
        return out;
    }

    /** The microphone for a voice message: RECORD_AUDIO asked at the first, its answer to the page. */
    void mic(JSONObject m, Reply r) {
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            r.ok(granted());
            return;
        }
        // Asked before and no rationale: Android shows no dialog any more (refused twice, or "don't ask again").
        if (prefs.getBoolean("mic.asked", false) && !activity.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
            r.no("mic_blocked", MIC_BLOCKED);
            return;
        }
        prefs.edit().putBoolean("mic.asked", true).apply();
        if (pendingMic != null) pendingMic.no("cancelled", "another ask for the microphone");
        pendingMic = r;
        activity.requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQ_MIC);
    }

    private static final String MIC_OFF = "the microphone is off for Sigelo: tap Voice again to allow it";
    private static final String MIC_BLOCKED = "Android no longer asks: switch on Permissions → Microphone in the app's settings";

    /** The app's page in the system settings: a refused permission is allowed there. */
    void appSettings() {
        Intent i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.getPackageName(), null));
        activity.startActivity(i);
    }

    private static JSONObject granted() {
        try {
            return new JSONObject().put("granted", true);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** MainActivity.onRequestPermissionsResult for ours: true when it was ours. */
    boolean permission(int req, int[] grants) {
        boolean granted = grants.length == 1 && grants[0] == PackageManager.PERMISSION_GRANTED;
        if (req == REQ_MIC) {
            Reply r = pendingMic;
            pendingMic = null;
            if (r != null && granted) r.ok(granted());
            else if (r != null) r.no("mic_permission", MIC_OFF);
            return true;
        }
        if (req == REQ_CAMERA_PHOTO) {
            if (granted) shoot();
            else if (pendingPhoto != null) {
                Reply r = pendingPhoto;
                pendingPhoto = null;
                if (activity.blocked(Manifest.permission.CAMERA)) r.no("camera_blocked", "the camera is off for Sigelo: switch on Camera in its Permissions");
                else r.no("camera_permission", "the camera is not allowed for Sigelo: tap Camera again to allow it");
            }
            return true;
        }
        if (req == REQ_STORAGE) {
            Runnable go = afterStorage;
            Reply r = pendingStorage;
            afterStorage = null;
            pendingStorage = null;
            if (granted && go != null) go.run();
            else if (r != null) r.no("land", "no permission to write to Downloads (Settings → Apps → Sigelo → Permissions → Files)");
            return true;
        }
        return false;
    }

    /** MainActivity.onActivityResult for ours (a pick, a photo): true when it was ours. */
    boolean result(int req, int code, Intent data, java.util.concurrent.Executor io) {
        if (req == REQ_PICK) {
            Reply r = pendingPick;
            String profile = pendingPickProfile;
            boolean multiple = pendingPickMultiple;
            pendingPick = null;
            if (r == null) return true;
            // One file: getData(); several (EXTRA_ALLOW_MULTIPLE): the ClipData's items, in the order chosen.
            java.util.List<Uri> us = new java.util.ArrayList<>();
            android.content.ClipData clip = data == null ? null : data.getClipData();
            if (clip != null) for (int k = 0; k < clip.getItemCount() && us.size() < PICK_MAX; k++) if (clip.getItemAt(k).getUri() != null) us.add(clip.getItemAt(k).getUri());
            if (us.isEmpty() && data != null && data.getData() != null) us.add(data.getData());
            final int picked = Math.max(us.size(), clip == null ? 0 : clip.getItemCount());
            if (code != Activity.RESULT_OK || us.isEmpty()) {
                r.ok(cancelled());
                return true;
            }
            String[] docs = new String[us.size()];
            for (int k = 0; k < us.size(); k++) {
                try {
                    activity.getContentResolver().takePersistableUriPermission(us.get(k), Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (SecurityException e) {
                    // not persistable: it reads until the app restarts
                }
                docs[k] = newToken();
                keepDoc(profile, docs[k], "u:" + us.get(k));
            }
            io.execute(() -> {
                try {
                    if (!multiple) {
                        r.ok(describe(profile, docs[0], "u:" + us.get(0)));
                        return;
                    }
                    org.json.JSONArray a = new org.json.JSONArray();
                    for (int k = 0; k < docs.length; k++) a.put(describe(profile, docs[k], "u:" + us.get(k)));
                    // picked: how many were chosen (the docs stop at PICK_MAX), so the page can say how many were not sent.
                    r.ok(new JSONObject().put("docs", a).put("picked", picked));
                } catch (SigeloBridge.Refused e) {
                    r.no(e.check, e.getMessage());
                } catch (JSONException e) {
                    r.no("pick", "unreadable");
                }
            });
            return true;
        }
        if (req == REQ_PHOTO) {
            Reply r = pendingPhoto;
            String profile = pendingPhotoProfile, doc = pendingPhotoDoc;
            boolean keep = pendingKeepLocation;
            pendingPhoto = null;
            if (r == null || doc == null) return true;
            File f = new File(photos(activity), doc + ".jpg");
            if (code != Activity.RESULT_OK || !f.isFile() || f.length() == 0) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
                r.ok(cancelled());
                return true;
            }
            io.execute(() -> {
                try {
                    if (!keep) stripLocation(f);
                    String name = "IMG_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT).format(new Date()) + ".jpg";
                    prefs.edit().putString("name." + f.getName(), name).apply();
                    keepDoc(profile, doc, "f:" + f.getName());
                    r.ok(describe(profile, doc, "f:" + f.getName()));
                } catch (IOException e) {
                    r.no("photo", "the photo could not be read: " + e.getMessage());
                } catch (SigeloBridge.Refused e) {
                    r.no(e.check, e.getMessage());
                } catch (JSONException e) {
                    r.no("photo", "unreadable");
                }
            });
            return true;
        }
        return false;
    }

    private static JSONObject cancelled() {
        try {
            return new JSONObject().put("cancelled", true);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The location a camera app wrote into the photo, removed (android.media.ExifInterface: the platform's, no dependency). */
    static void stripLocation(File f) throws IOException {
        ExifInterface x = new ExifInterface(f.getAbsolutePath());
        String[] tags = {ExifInterface.TAG_GPS_LATITUDE, ExifInterface.TAG_GPS_LATITUDE_REF, ExifInterface.TAG_GPS_LONGITUDE, ExifInterface.TAG_GPS_LONGITUDE_REF,
            ExifInterface.TAG_GPS_ALTITUDE, ExifInterface.TAG_GPS_ALTITUDE_REF, ExifInterface.TAG_GPS_TIMESTAMP, ExifInterface.TAG_GPS_DATESTAMP,
            ExifInterface.TAG_GPS_PROCESSING_METHOD, ExifInterface.TAG_GPS_SPEED, ExifInterface.TAG_GPS_SPEED_REF, ExifInterface.TAG_GPS_IMG_DIRECTION,
            ExifInterface.TAG_GPS_IMG_DIRECTION_REF, ExifInterface.TAG_GPS_DEST_LATITUDE, ExifInterface.TAG_GPS_DEST_LONGITUDE, ExifInterface.TAG_GPS_AREA_INFORMATION,
            ExifInterface.TAG_GPS_VERSION_ID, ExifInterface.TAG_GPS_MAP_DATUM, ExifInterface.TAG_GPS_SATELLITES, ExifInterface.TAG_GPS_STATUS, ExifInterface.TAG_GPS_MEASURE_MODE,
            ExifInterface.TAG_GPS_DOP, ExifInterface.TAG_GPS_TRACK, ExifInterface.TAG_GPS_TRACK_REF, ExifInterface.TAG_GPS_DIFFERENTIAL};
        boolean any = false;
        for (String t : tags) {
            if (x.getAttribute(t) != null) {
                x.setAttribute(t, null);
                any = true;
            }
        }
        if (any) x.saveAttributes();
    }

    // ---------------------------------------------------------------- the file sent (off the main thread)

    JSONObject hash(JSONObject m) throws Exception {
        String where = docOf(profileOf(m), hex32(m, "doc"));
        long[] st = statOf(where);
        long size = st[0];
        int n = (int) ((size + CHUNK - 1) / CHUNK);
        if (size > 16L * 1024 * 1024 * 1024) throw new SigeloBridge.Refused("transfer_too_large", "at most 16 GiB a file");
        byte[] hashes = new byte[n * 32], buf = new byte[CHUNK];
        MessageDigest whole = sha256();
        try (InputStream in = openAt(where, 0)) {
            for (int i = 0; i < n; i++) {
                int len = (int) Math.min(CHUNK, size - (long) i * CHUNK), got = 0;
                while (got < len) {
                    int k = in.read(buf, got, len - got);
                    if (k < 0) throw new SigeloBridge.Refused("file_changed", "the file is shorter than it says");
                    got += k;
                }
                MessageDigest d = sha256();
                d.update(buf, 0, len);
                System.arraycopy(d.digest(), 0, hashes, i * 32, 32);
                whole.update(buf, 0, len);
            }
        }
        long[] after = statOf(where);
        if (after[0] != st[0] || after[1] != st[1]) throw new SigeloBridge.Refused("file_changed", "the file changed while it was read: send it again");
        return new JSONObject().put("name", nameOf(where)).put("size", size).put("mtime", st[1]).put("sha256", hexOf(whole.digest())).put("hashes", Base64.encodeToString(hashes, Base64.NO_WRAP));
    }

    /** A partial written into <part>.part (a file received, a recording), kept as a file of the app's (a doc), under its name. */
    JSONObject keep(JSONObject m) throws Exception {
        String profile = profileOf(m);
        File f = partOf(m);
        String name = clean(m.optString("name"));
        synchronized (this) {
            release(f);
        }
        if (!f.isFile() || f.length() == 0) throw new SigeloBridge.Refused("voice", "nothing written for this part");
        // The file's own name: the doc and an extension PhotoProvider serves (a received file's may be anything: none then).
        int dot = name.lastIndexOf('.');
        String ext = dot > 0 ? name.substring(dot).toLowerCase(Locale.ROOT) : "";
        String doc = newToken(), file = doc + (ext.matches("\\.[a-z0-9]{1,10}") ? ext : "");
        File to = new File(photos(activity), file);
        if (!f.renameTo(to)) {
            try (InputStream in = new FileInputStream(f); OutputStream out = new FileOutputStream(to)) {
                copy(in, out);
            }
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        SharedPreferences.Editor e = prefs.edit().putString("name." + file, name);
        if (m.optBoolean("temp", false)) e.putLong("tmp." + file, System.currentTimeMillis());
        e.apply();
        keepDoc(profile, doc, "f:" + file);
        return describe(profile, doc, "f:" + file);
    }

    /**
     * A file shared into sigelo (SigeloBridge share-take) as a doc of this profile: the copy HeldShare made when the intent
     * arrived (never the sending app's URI, whose grant ends with the activity that received it), moved beside the photos and
     * sent as a photo taken is (big-hash, ranges). → as big-pick
     */
    JSONObject held(String profile, HeldShare h) throws SigeloBridge.Refused, JSONException {
        File from = h.claim();
        String doc = newToken(), file = doc + h.ext();
        File to = new File(photos(activity), file);
        if (!from.renameTo(to)) {
            //noinspection ResultOfMethodCallIgnored
            from.delete();
            throw new SigeloBridge.Refused("share", HeldShare.UNREADABLE);
        }
        prefs.edit().putString("name." + file, h.name()).apply();
        keepDoc(profile, doc, "f:" + file);
        return describe(profile, doc, "f:" + file);
    }

    /** A file that landed (the media store's content URI) as a doc the page reads by its URL: one doc per URI. */
    JSONObject url(JSONObject m) throws Exception {
        String profile = profileOf(m), s = m.optString("uri");
        if (!s.startsWith("content://media/")) throw new SigeloBridge.Refused("big", "uri: a file that landed in Downloads");
        String doc = hexOf(sha256().digest(("uri\n" + s).getBytes(java.nio.charset.StandardCharsets.UTF_8))).substring(0, 32);
        keepDoc(profile, doc, "u:" + s);
        return describe(profile, doc, "u:" + s);
    }

    JSONObject stat(JSONObject m) throws Exception {
        long[] st = statOf(docOf(profileOf(m), hex32(m, "doc")));
        return new JSONObject().put("size", st[0]).put("mtime", st[1]);
    }

    /** The longest side big-picture gives (side's default) and the most it may be asked for. */
    static final int PICTURE_SIDE = 1024, PICTURE_SIDE_MAX = 2048;
    /** The most pixels big-picture reads (its header's size, before any decode): 100 megapixels, a phone's largest photo. */
    static final long PICTURE_PIXELS_MAX = 100_000_000L;

    /** Thrown from the header callback: the picture is over PICTURE_PIXELS_MAX, never decoded. */
    private static final class PictureTooLarge extends RuntimeException {
        private static final long serialVersionUID = 1L;
    }

    /**
     * A picked or taken picture decoded here and given back small (the Me screen's picture, PICTURE_SIDE on its longer side,
     * at most side): Android's ImageDecoder reads what the WebView cannot (HEIC and HEIF, a photo too large for the page to
     * decode) and turns it upright by its EXIF orientation; laid on white (a JPEG has no transparency) → {type: image/jpeg,
     * data (base64), w, h, format (the file's type, as its provider says)}. Not a picture Android reads: refused
     * picture_format with its type. Over PICTURE_PIXELS_MAX by its header, or out of memory while read: refused
     * picture_large, the bitmaps freed (an OutOfMemoryError is an Error, which answer()'s catch would not take).
     */
    JSONObject picture(JSONObject m) throws Exception {
        String where = docOf(profileOf(m), hex32(m, "doc"));
        int side = m.optInt("side", PICTURE_SIDE);
        if (side < 16 || side > PICTURE_SIDE_MAX) throw new SigeloBridge.Refused("big", "side: 16 to " + PICTURE_SIDE_MAX);
        String format = typeOfDoc(where);
        android.graphics.ImageDecoder.Source src = where.startsWith("f:")
            ? android.graphics.ImageDecoder.createSource(new File(photos(activity), where.substring(2)))
            : android.graphics.ImageDecoder.createSource(activity.getContentResolver(), Uri.parse(where.substring(2)));
        String tooLarge = "more than " + PICTURE_PIXELS_MAX / 1_000_000 + " megapixels";
        android.graphics.Bitmap bm = null, out = null;
        java.io.ByteArrayOutputStream jpeg = new java.io.ByteArrayOutputStream();
        int w, h;
        try {
            bm = android.graphics.ImageDecoder.decodeBitmap(src, (dec, info, s) -> {
                int iw = info.getSize().getWidth(), ih = info.getSize().getHeight(), longer = Math.max(iw, ih);
                if ((long) iw * ih > PICTURE_PIXELS_MAX) throw new PictureTooLarge();
                if (longer > side) dec.setTargetSize(Math.max(1, Math.round(iw * (float) side / longer)), Math.max(1, Math.round(ih * (float) side / longer)));
                dec.setAllocator(android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE);
            });
            out = android.graphics.Bitmap.createBitmap(bm.getWidth(), bm.getHeight(), android.graphics.Bitmap.Config.ARGB_8888);
            android.graphics.Canvas c = new android.graphics.Canvas(out);
            c.drawColor(0xFFFFFFFF);
            c.drawBitmap(bm, 0, 0, null);
            out.compress(android.graphics.Bitmap.CompressFormat.JPEG, 90, jpeg);
            w = out.getWidth();
            h = out.getHeight();
        } catch (PictureTooLarge e) {
            throw new SigeloBridge.Refused("picture_large", tooLarge);
        } catch (android.graphics.ImageDecoder.DecodeException | IllegalArgumentException e) {
            throw new SigeloBridge.Refused("picture_format", format == null ? "not a picture this phone reads" : format);
        } catch (Throwable e) {
            // OutOfMemoryError (a picture the decoder could not scale down) and any other Error: refused, not a crash.
            // The bitmaps freed first, whatever was thrown.
            if (bm != null) bm.recycle();
            if (out != null) out.recycle();
            bm = null;
            out = null;
            if (e instanceof Exception) throw (Exception) e;   // a file gone, a provider refusing: as before
            throw new SigeloBridge.Refused("picture_large", tooLarge);
        } finally {
            if (bm != null) bm.recycle();
            if (out != null) out.recycle();
        }
        return new JSONObject().put("type", "image/jpeg").put("data", Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)).put("w", w).put("h", h)
            .put("format", format == null ? JSONObject.NULL : format);
    }

    /** A doc's MIME type: its provider's for a picked one, by its name for a file kept here; null when none is known. */
    private String typeOfDoc(String where) {
        if (where.startsWith("f:")) {
            String n = where.substring(2), ext = n.lastIndexOf('.') >= 0 ? n.substring(n.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT) : "";
            return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        }
        try {
            return activity.getContentResolver().getType(Uri.parse(where.substring(2)));
        } catch (RuntimeException e) {
            return null;
        }
    }

    /**
     * GET ORIGIN/.big/<doc>?size=&mtime=&profile=&from=&to=: bytes from..to (at most 1 MiB); without from and to the
     * whole file (a preview, at most PREVIEW_MAX); or a refusal. The range is in the query, never read from a Range
     * header: the WebView applies a request's Range to the stream returned here once more (Chromium
     * android_stream_reader_url_loader.cc ParseRange, input_stream_reader.cc Seek: bounds against the stream's
     * length, then a skip), so a body already sliced for "Range: bytes=1048576-..." failed every chunk after the
     * first. A Range an element sends itself (a video) is left to the WebView, over the whole file.
     */
    WebResourceResponse range(Uri u, Map<String, String> base) {
        String path = u.getPath() == null ? "" : u.getPath(), doc = path.substring("/.big/".length());
        String where;
        long[] st;
        try {
            String profile = u.getQueryParameter("profile");
            where = docOf(profile == null ? "p1" : profileChecked(profile), doc);
            st = statOf(where);
        } catch (SigeloBridge.Refused e) {
            return empty(e.check.equals("file_changed") ? 409 : 404, e.check.equals("file_changed") ? "Conflict" : "Not Found", base);
        }
        if (!String.valueOf(st[0]).equals(u.getQueryParameter("size")) || !String.valueOf(st[1]).equals(u.getQueryParameter("mtime"))) return empty(409, "Conflict", base);
        long from = 0, to = st[0] - 1;
        String f = u.getQueryParameter("from"), t = u.getQueryParameter("to");
        if (f != null || t != null) {
            if (f == null || t == null || !OFFSET.matcher(f).matches() || !OFFSET.matcher(t).matches()) return empty(416, "Range Not Satisfiable", base);
            from = Long.parseLong(f);
            to = Math.min(Long.parseLong(t), st[0] - 1);
            if (from > to || to - from + 1 > CHUNK) return empty(416, "Range Not Satisfiable", base);
        } else if (st[0] > PREVIEW_MAX) {
            // Whole only for a picture the page shows or downscales (the preview); a bigger file goes by range.
            return empty(416, "Range Not Satisfiable", base);
        }
        byte[] out = new byte[(int) (to - from + 1)];
        try (InputStream in = openAt(where, from)) {
            int got = 0;
            while (got < out.length) {
                int k = in.read(out, got, out.length - got);
                if (k < 0) return empty(409, "Conflict", base);
                got += k;
            }
        } catch (IOException e) {
            return empty(409, "Conflict", base);
        }
        Map<String, String> h = new HashMap<>(base);
        h.put("Content-Length", String.valueOf(out.length));
        String type = where.startsWith("f:") ? "image/jpeg" : "application/octet-stream";
        return new WebResourceResponse(type, null, 200, "OK", h, new ByteArrayInputStream(out));
    }

    private static String profileChecked(String p) throws SigeloBridge.Refused {
        if (!PROFILE.matcher(p).matches()) throw new SigeloBridge.Refused("profile", "not a profile id");
        return p;
    }

    private static WebResourceResponse empty(int status, String reason, Map<String, String> base) {
        return new WebResourceResponse("text/plain", "utf-8", status, reason, base, new ByteArrayInputStream(new byte[0]));
    }

    // ---------------------------------------------------------------- the file received (off the main thread)

    private File partDir(String profile) {
        File d = new File(new File(activity.getNoBackupFilesDir(), "transfer"), profile);
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    private File partOf(JSONObject m) throws SigeloBridge.Refused {
        return new File(partDir(profileOf(m)), hex32(m, "part") + ".part");
    }

    private RandomAccessFile raf(File f) throws IOException {
        RandomAccessFile x = open.get(f.getPath());
        if (x == null) {
            x = new RandomAccessFile(f, "rw");
            open.put(f.getPath(), x);
        }
        return x;
    }

    private void release(File f) {
        RandomAccessFile x = open.remove(f.getPath());
        if (x != null) {
            try {
                x.close();
            } catch (IOException e) {
                // gone already
            }
        }
    }

    JSONObject write(JSONObject m) throws Exception {
        File f = partOf(m);
        long offset = m.optLong("offset", -1);
        if (offset < 0) throw new SigeloBridge.Refused("big", "offset: bytes");
        byte[] b;
        try {
            b = Base64.decode(m.optString("data"), Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            throw new SigeloBridge.Refused("big", "data: base64");
        }
        if (b.length > CHUNK) throw new SigeloBridge.Refused("big", "at most 1 MiB a write");
        synchronized (this) {
            RandomAccessFile x = raf(f);
            x.seek(offset);
            x.write(b);
        }
        return new JSONObject();
    }

    JSONObject flush(JSONObject m) throws Exception {
        File f = partOf(m);
        synchronized (this) {
            RandomAccessFile x = open.get(f.getPath());
            if (x != null) x.getFD().sync();
        }
        return new JSONObject();
    }

    JSONObject sha(JSONObject m) throws Exception {
        File f = partOf(m);
        synchronized (this) {
            release(f);
        }
        MessageDigest d = sha256();
        byte[] buf = new byte[CHUNK];
        try (InputStream in = new FileInputStream(f)) {
            for (int k; (k = in.read(buf)) > 0; ) d.update(buf, 0, k);
        } catch (IOException e) {
            if (!f.exists()) return new JSONObject().put("sha256", hexOf(sha256().digest()));
            throw e;
        }
        return new JSONObject().put("sha256", hexOf(d.digest()));
    }

    JSONObject drop(JSONObject m) throws Exception {
        File f = partOf(m);
        synchronized (this) {
            release(f);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
        return new JSONObject();
    }

    JSONObject free(JSONObject m) throws Exception {
        return new JSONObject().put("free", partDir(profileOf(m)).getUsableSpace());
    }

    /** The partial into Downloads, under its name (or name (2), …), its URI given back; the partial gone. */
    void land(JSONObject m, Reply r, java.util.concurrent.Executor io) throws SigeloBridge.Refused {
        File f = partOf(m);
        String name = clean(m.optString("name"));
        // gallery (Save to gallery): a photo into Pictures, a video into Movies, through the media store's own collections.
        boolean gallery = m.optBoolean("gallery", false);
        String t = typeOf(name);
        if (gallery && !t.startsWith("image/") && !t.startsWith("video/")) throw new SigeloBridge.Refused("land", "only a photo or a video goes to the gallery");
        if (Build.VERSION.SDK_INT >= 29) {
            io.execute(() -> landQ(f, name, gallery, r));
            return;
        }
        // Android 9: the public folder needs WRITE_EXTERNAL_STORAGE (declared for API 28 only), asked at the first.
        Runnable go = () -> io.execute(() -> landLegacy(f, name, gallery, r));
        if (activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
            go.run();
            return;
        }
        if (pendingStorage != null) pendingStorage.no("land", "another save waits for the permission");
        pendingStorage = r;
        afterStorage = go;
        activity.requestPermissions(new String[] {Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
    }

    private static String typeOf(String name) {
        int dot = name.lastIndexOf('.');
        String t = dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
        return t == null ? "application/octet-stream" : t;
    }

    @TargetApi(29)
    private void landQ(File f, String name, boolean gallery, Reply r) {
        synchronized (this) {
            release(f);
        }
        ContentResolver cr = activity.getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, typeOf(name));
        boolean video = typeOf(name).startsWith("video/");
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, !gallery ? Environment.DIRECTORY_DOWNLOADS : video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES);
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri u;
        try {
            u = cr.insert(!gallery ? MediaStore.Downloads.EXTERNAL_CONTENT_URI : video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
        } catch (RuntimeException e) {
            r.no("land", "Downloads refused the file: " + e.getMessage());
            return;
        }
        if (u == null) {
            r.no("land", "Downloads refused the file");
            return;
        }
        try (InputStream in = new FileInputStream(f); OutputStream out = cr.openOutputStream(u)) {
            if (out == null) throw new IOException("no stream into Downloads");
            copy(in, out);
        } catch (IOException | RuntimeException e) {
            cr.delete(u, null, null);
            r.no("land", "the copy into Downloads failed (" + e.getMessage() + "): is the phone full?");
            return;
        }
        v.clear();
        v.put(MediaStore.MediaColumns.IS_PENDING, 0);
        cr.update(u, v, null, null);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
        landed(r, u, name);
    }

    private void landLegacy(File f, String name, boolean gallery, Reply r) {
        synchronized (this) {
            release(f);
        }
        String where = !gallery ? Environment.DIRECTORY_DOWNLOADS : typeOf(name).startsWith("video/") ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES;
        @SuppressWarnings("deprecation")
        File dir = Environment.getExternalStoragePublicDirectory(where);
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File to = new File(dir, name);
        int dot = name.lastIndexOf('.');
        for (int i = 2; to.exists() && i < 1000; i++) to = new File(dir, dot > 0 ? name.substring(0, dot) + " (" + i + ")" + name.substring(dot) : name + " (" + i + ")");
        File target = to;
        try (InputStream in = new FileInputStream(f); OutputStream out = new FileOutputStream(target)) {
            copy(in, out);
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            target.delete();
            r.no("land", "the copy into Downloads failed (" + e.getMessage() + "): is the phone full?");
            return;
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
        MediaScannerConnection.scanFile(activity, new String[] {target.getAbsolutePath()}, new String[] {typeOf(name)}, (p, u) -> {
            if (u == null) r.no("land", "saved in Downloads as " + target.getName() + ", but the media store did not list it");
            else landed(r, u, target.getName());
        });
    }

    private static void landed(Reply r, Uri u, String name) {
        try {
            r.ok(new JSONObject().put("uri", u.toString()).put("name", name));
        } catch (JSONException e) {
            r.no("land", "unreadable");
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[CHUNK];
        for (int k; (k = in.read(buf)) > 0; ) out.write(buf, 0, k);
        out.flush();
    }

    /**
     * A file that landed (a content URI of the media store), in the system's viewer; or, with doc (0.1.19: the sender's
     * own bubble), a file this phone sent: the one picked (its URI, the read grant kept) or taken (the photos provider).
     */
    void openFile(JSONObject m, Reply r) throws SigeloBridge.Refused {
        Uri u;
        if (m.has("doc")) {
            String where = docOf(profileOf(m), hex32(m, "doc"));
            u = where.startsWith("f:") ? PhotoProvider.uriOf(where.substring(2)) : Uri.parse(where.substring(2));
        } else {
            String s = m.optString("uri");
            if (!s.startsWith("content://media/")) {
                r.no("big", "uri: a file that landed in Downloads");
                return;
            }
            u = Uri.parse(s);
        }
        Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(u, typeOf(clean(m.optString("name")))).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            activity.startActivity(Intent.createChooser(i, null));
            r.ok(new JSONObject());
        } catch (ActivityNotFoundException e) {
            r.no("open", "no app on this phone opens it");
        }
    }

    /**
     * share-out of a kept file (big-keep: beside the photos): its PhotoProvider URI as the stream, its type by the name's
     * extension, read granted to the app chosen only (the chooser carries the grant of its ClipData). Nothing else is shared.
     */
    Intent shareIntent(JSONObject m) throws SigeloBridge.Refused {
        String where = docOf(profileOf(m), hex32(m, "doc"));
        if (!where.startsWith("f:")) throw new SigeloBridge.Refused("share", "only a file kept here is shared");
        String name = clean(m.optString("name"));
        Uri u = PhotoProvider.uriOf(where.substring(2));
        Intent i = new Intent(Intent.ACTION_SEND).setType(typeOf(name)).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        i.setClipData(ClipData.newRawUri(name, u));
        return i;
    }

    void awake(boolean on) {
        if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    /** A profile removed (forget-profile): its partials and the docs it may read, gone. */
    void forget(String profile) {
        synchronized (this) {
            for (String p : open.keySet()) if (p.startsWith(partDir(profile).getPath())) release(new File(p));
        }
        File[] fs = partDir(profile).listFiles();
        if (fs != null) for (File f : fs) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        List<String> keys = new ArrayList<>();
        for (String k : prefs.getAll().keySet()) if (k.startsWith("doc." + profile + ".")) keys.add(k);
        letGo(keys);
    }

    // ---------------------------------------------------------------- letting go (big-forget, forget-profile, sweep)

    /** A file kept to open or share a received one (big-keep temp): deleted at a start after this. */
    static final long STALE_MS = 24L * 3600 * 1000;
    /** A file in files/photos no doc names (a capture whose answer never came): deleted at a start after this. */
    static final long ORPHAN_MS = 3600L * 1000;

    /**
     * big-forget: a doc let go (the compose screen's Cancel or ×, a sent file's transfer removed, its chat deleted or its
     * contact forgotten). A file kept here (f:: a photo taken, a shared-in copy, a recording) deleted with its name; a picked
     * file's read grant released (the file is the operator's own, untouched); either only once no other doc names it. An
     * unknown doc: nothing to do. → {gone}
     */
    JSONObject forgetDoc(JSONObject m) throws Exception {
        String key = "doc." + profileOf(m) + "." + hex32(m, "doc");
        boolean had = prefs.getString(key, null) != null;
        if (had) letGo(java.util.Collections.singletonList(key));
        return new JSONObject().put("gone", had);
    }

    /** These doc keys removed; what each named let go once no other doc names it. */
    private void letGo(List<String> keys) {
        Map<String, ?> all = prefs.getAll();
        Set<String> dropping = new HashSet<>(keys), still = new HashSet<>();
        for (Map.Entry<String, ?> x : all.entrySet()) if (x.getKey().startsWith("doc.") && !dropping.contains(x.getKey()) && x.getValue() instanceof String) still.add((String) x.getValue());
        SharedPreferences.Editor e = prefs.edit();
        for (String k : keys) {
            Object w = all.get(k);
            e.remove(k);
            if (w instanceof String && still.add((String) w)) letGoOf(activity, e, (String) w);
        }
        e.apply();
    }

    /** What a doc named, let go: a file of ours (files/photos) deleted with its name, a picked file's persisted read grant released. */
    private static void letGoOf(Context c, SharedPreferences.Editor e, String where) {
        if (where.startsWith("f:")) {
            String f = where.substring(2);
            if (f.length() < 32 || !HEX32.matcher(f.substring(0, 32)).matches() || f.indexOf('/') >= 0) return;
            //noinspection ResultOfMethodCallIgnored
            new File(photos(c), f).delete();
            e.remove("name." + f).remove("tmp." + f);
        } else if (where.startsWith("u:")) {
            try {
                c.getContentResolver().releasePersistableUriPermission(Uri.parse(where.substring(2)), Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (SecurityException | IllegalArgumentException x) {
                // no persisted grant (a landed file's, or one never persisted): nothing to release
            }
        }
    }

    /**
     * At a start (MainActivity, the first instance): a copy kept to open or share a received file (big-keep temp) older than
     * STALE_MS, with its docs, and a file in files/photos no doc names older than ORPHAN_MS, deleted.
     */
    static void sweep(Context c) {
        File[] was = oldPhotos(c).listFiles();
        if (was != null) for (File f : was) {
            //noinspection ResultOfMethodCallIgnored
            if (!f.renameTo(new File(photos(c), f.getName()))) f.delete();
        }
        SharedPreferences p = c.getSharedPreferences("sigelo", Context.MODE_PRIVATE);
        Map<String, ?> all = p.getAll();
        long now = System.currentTimeMillis();
        Set<String> stale = new HashSet<>(), named = new HashSet<>();
        for (Map.Entry<String, ?> x : all.entrySet()) {
            if (x.getKey().startsWith("tmp.") && x.getValue() instanceof Long && now - (Long) x.getValue() > STALE_MS) stale.add("f:" + x.getKey().substring(4));
        }
        SharedPreferences.Editor e = p.edit();
        for (Map.Entry<String, ?> x : all.entrySet()) {
            if (!x.getKey().startsWith("doc.") || !(x.getValue() instanceof String)) continue;
            if (stale.contains(x.getValue())) e.remove(x.getKey());
            else named.add((String) x.getValue());
        }
        for (String w : stale) letGoOf(c, e, w);
        File[] fs = photos(c).listFiles();
        if (fs != null) for (File f : fs) {
            if (named.contains("f:" + f.getName()) || now - f.lastModified() <= ORPHAN_MS) continue;
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            e.remove("name." + f.getName()).remove("tmp." + f.getName());
        }
        e.apply();
    }

    /** Every partial closed (the app ends). */
    void close() {
        synchronized (this) {
            for (String p : open.keySet()) release(new File(p));
        }
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String hexOf(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x & 255));
        return s.toString();
    }
}
