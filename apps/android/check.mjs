// SPDX-License-Identifier: AGPL-3.0-only
// The Android project checked without the SDK: what can be known of it on a
// machine with Node alone. The build itself runs on CI (.github/workflows/android.yml).
//   node apps/android/check.mjs     → ALL PASS (n)
// The manifest and resources (well-formed, seventeen permissions (storage on Android 9 only; the app lock's BiometricPrompt; the microphone for voice messages and calls; a call's
// foreground service, audio, proximity lock and ring vibration, Bluetooth up to Android 11 only; boot for Built in push; music's foreground service), one provider not exported, five services (Stay
// connected, Built in push, the push connector's raise, a call, music and voice messages), three receivers (the push app's, Built in push's boot, Check's test alarm), no backup, references resolve, the
// icon from assets/brand/app-icon.svg), the Gradle files (AGP pinned, minSdk 28, targetSdk 36, no
// dependency, braces balanced), the wrapper (its jar by SHA-256, the distribution pinned), the Java
// (the bridge's operations as platform-android.mjs sends them, the WebView's settings, every asset
// type served; the app lock, notifications (their channel at high importance, a channel turned off or silenced told) and their open event,
// picture in picture for the page's player (the manifest's flag, Home and auto-enter, never with a call's audio, its action and events),
// the wake lock relay data holds under Doze, the lifecycle told to the page, a push wake's lock and probe, read notifications
// removed; a doc let go deletes its file; the receiver: a never-attached WebView, its op list, its handoff's bounds), the version (one source), the F-Droid
// listing, icon and draft recipe (FDROID.md; its steps walked over this tree), the workflow (actions
// pinned by SHA, no secret, the outputs), and assets/web/ as assets.mjs writes it when it is there.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..');
const MAIN = join(HERE, 'app', 'src', 'main'), JAVA = join(MAIN, 'java', 'io', 'sigelo', 'app');
// The Gradle wrapper's jar for the version gradle-wrapper.properties names (services.gradle.org
// publishes it as gradle-<v>-wrapper.jar.sha256; CI's wrapper-validation checks it again).
const WRAPPER = { version: '8.11.1', jar: '2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046', dist: 'f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6' };
const AGP = '8.9.3';   // 8.9.1+: API 36 (developer.android.com/build/releases/about-agp); 8.9 needs Gradle 8.11.1
// The makers' own settings pages StayConnected may open (package/activity), from the AutoStarter library's list
// (github.com/judemanutd/AutoStarter, AutoStartPermissionHelper.kt); a new one is added here first, with its source.
const MAKER_PAGES = Object.freeze([
  'com.samsung.android.lool/com.samsung.android.sm.battery.ui.BatteryActivity', 'com.samsung.android.lool/com.samsung.android.sm.ui.battery.BatteryActivity',
  'com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity',
  'com.huawei.systemmanager/com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity', 'com.huawei.systemmanager/com.huawei.systemmanager.optimize.process.ProtectActivity',
  'com.coloros.safecenter/com.coloros.safecenter.permission.startup.StartupAppListActivity', 'com.coloros.safecenter/com.coloros.safecenter.startupapp.StartupAppListActivity',
  'com.oppo.safe/com.oppo.safe.permission.startup.StartupAppListActivity',
  'com.oneplus.security/com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity',
  'com.iqoo.secure/com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity', 'com.vivo.permissionmanager/com.vivo.permissionmanager.activity.BgStartUpManagerActivity',
  'com.iqoo.secure/com.iqoo.secure.ui.phoneoptimize.BgStartUpManager']);
// The APK signing certificate (release/apk-ceremony.md; public: each release.json with an APK names it).
const APK_CERT = '0e2f720cc60ca706adf97fd724e478c3601fb6ee8c35d4ed63973236f5994b21';

let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const read = (...p) => readFileSync(join(...p), 'utf8');
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const rel = (p) => relative(REPO, p).split(sep).join('/');

// ---------------------------------------------------------------- XML, strictly enough
/** A small XML reader: → { name, attrs, kids } of the root, or throws why the text is not well-formed. */
export function parseXml(text) {
  let i = 0;
  const fail = (why) => { throw new Error(`${why} at ${text.slice(0, i).split('\n').length}:${i - text.lastIndexOf('\n', i - 1)}`); };
  const skipMisc = () => {
    for (;;) {
      while (/\s/.test(text[i] ?? '')) i++;
      if (text.startsWith('<?', i)) { const e = text.indexOf('?>', i); if (e < 0) fail('an unclosed <?'); i = e + 2; continue; }
      if (text.startsWith('<!--', i)) {
        const e = text.indexOf('-->', i + 4);
        if (e < 0) fail('an unclosed comment');
        if (text.slice(i + 4, e).includes('--')) fail('"--" inside a comment');
        i = e + 3; continue;
      }
      return;
    }
  };
  const element = () => {
    if (text[i] !== '<') fail('an element expected');
    const m = /^<([A-Za-z_][\w.:-]*)/.exec(text.slice(i));
    if (!m) fail('a tag name expected');
    i += m[0].length;
    const el = { name: m[1], attrs: {}, kids: [] };
    for (;;) {
      while (/\s/.test(text[i])) i++;
      if (text.startsWith('/>', i)) { i += 2; return el; }
      if (text[i] === '>') { i++; break; }
      const a = /^([A-Za-z_][\w.:-]*)\s*=\s*("([^"<]*)"|'([^'<]*)')/.exec(text.slice(i));
      if (!a) fail(`an attribute expected in <${el.name}>`);
      if (Object.hasOwn(el.attrs, a[1])) fail(`attribute ${a[1]} twice`);
      el.attrs[a[1]] = a[3] ?? a[4];
      i += a[0].length;
    }
    for (;;) {
      const lt = text.indexOf('<', i);
      if (lt < 0) fail(`</${el.name}> missing`);
      const t = text.slice(i, lt);
      if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(t)) fail('a bare &');
      if (t.trim()) el.kids.push(t);
      i = lt;
      if (text.startsWith('<!--', i)) { skipMisc(); continue; }
      if (text.startsWith('</', i)) {
        const c = /^<\/([A-Za-z_][\w.:-]*)\s*>/.exec(text.slice(i));
        if (!c || c[1] !== el.name) fail(`</${el.name}> expected`);
        i += c[0].length;
        return el;
      }
      el.kids.push(element());
    }
  };
  skipMisc();
  const root = element();
  skipMisc();
  if (i !== text.length) fail('text after the root element');
  return root;
}
const all = (el, name) => [...(el.name === name ? [el] : []), ...el.kids.filter((k) => typeof k === 'object').flatMap((k) => all(k, name))];

// ---------------------------------------------------------------- code with strings and comments blanked
/** Java or Groovy text with comments and string/char literals blanked: braces and words outside them. */
export function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => (m.startsWith('/') ? ' ' : m[0] + ' '.repeat(Math.max(0, m.length - 2)) + m.at(-1)));
}
const balanced = (t) => { let d = 0; for (const c of t) { if ('{(['.includes(c)) d++; if ('})]'.includes(c)) d--; if (d < 0) return false; } return d === 0; };

// ================================================================ the manifest and the resources
const xmlFiles = [join(MAIN, 'AndroidManifest.xml'), ...walk(join(MAIN, 'res')).filter((f) => f.endsWith('.xml'))];
const xml = {};
for (const f of xmlFiles) {
  try { xml[rel(f)] = parseXml(read(f)); } catch (e) { xml[rel(f)] = null; ok(false, `${rel(f)}: not well-formed XML (${e.message})`); }
}
ok(Object.values(xml).every(Boolean), `XML: ${xmlFiles.length} files well-formed (no "--" in a comment, attributes quoted once, tags closed)`);
const man = xml['apps/android/app/src/main/AndroidManifest.xml'];
{
  const perms = all(man, 'uses-permission').map((p) => p.attrs['android:name']).sort();
  ok(perms.join() === 'android.permission.ACCESS_NETWORK_STATE,android.permission.BLUETOOTH,android.permission.CAMERA,android.permission.FOREGROUND_SERVICE,android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK,android.permission.FOREGROUND_SERVICE_MICROPHONE,android.permission.FOREGROUND_SERVICE_SPECIAL_USE,android.permission.INTERNET,android.permission.MODIFY_AUDIO_SETTINGS,android.permission.POST_NOTIFICATIONS,android.permission.RECEIVE_BOOT_COMPLETED,android.permission.RECORD_AUDIO,android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,android.permission.USE_BIOMETRIC,android.permission.USE_FULL_SCREEN_INTENT,android.permission.VIBRATE,android.permission.WAKE_LOCK,android.permission.WRITE_EXTERNAL_STORAGE',
    `manifest: INTERNET, CAMERA, POST_NOTIFICATIONS, RECORD_AUDIO (voice messages, calls), WRITE_EXTERNAL_STORAGE; for Stay connected FOREGROUND_SERVICE, FOREGROUND_SERVICE_SPECIAL_USE, REQUEST_IGNORE_BATTERY_OPTIMIZATIONS; for calls FOREGROUND_SERVICE_MICROPHONE, MODIFY_AUDIO_SETTINGS, WAKE_LOCK, VIBRATE, ACCESS_NETWORK_STATE, BLUETOOTH (a headset before Android 12), USE_FULL_SCREEN_INTENT (the receiver's ring on a locked phone); for Built in push RECEIVE_BOOT_COMPLETED; for the app lock USE_BIOMETRIC (the platform's BiometricPrompt); for music FOREGROUND_SERVICE_MEDIA_PLAYBACK only (no READ_PHONE_STATE, no MANAGE_OWN_CALLS, no BLUETOOTH_CONNECT) (${perms})`);
  ok(all(man, 'uses-feature').some((f) => f.attrs['android:name'] === 'android.hardware.microphone' && f.attrs['android:required'] === 'false'), 'manifest: a microphone not required (a phone without one still installs it)');
  const wes = all(man, 'uses-permission').find((p) => p.attrs['android:name'] === 'android.permission.WRITE_EXTERNAL_STORAGE');
  const blu = all(man, 'uses-permission').find((p) => p.attrs['android:name'] === 'android.permission.BLUETOOTH');
  ok(wes?.attrs['android:maxSdkVersion'] === '28' && blu?.attrs['android:maxSdkVersion'] === '30' && all(man, 'uses-permission').filter((p) => p !== wes && p !== blu).every((p) => p.attrs['android:maxSdkVersion'] === undefined),
    'manifest: the shared storage only up to Android 9 (maxSdkVersion 28: Downloads through MediaStore after, no permission); BLUETOOTH only up to Android 11 (startBluetoothSco; 12+ routes through AudioManager)');
  ok(all(man, 'uses-sdk').length === 0 && man.attrs.package === undefined, 'manifest: no uses-sdk, no package (minSdk, targetSdk and the namespace are in app/build.gradle)');
  const app = all(man, 'application')[0]?.attrs ?? {};
  ok(app['android:allowBackup'] === 'false' && app['android:dataExtractionRules'] === '@xml/data_extraction_rules' && app['android:debuggable'] === undefined && app['android:usesCleartextTraffic'] === undefined,
    'manifest: no backup, no transfer (data extraction rules), not debuggable by the manifest');
  const acts = all(man, 'activity');
  // Two filters: the launcher's, and share into sigelo (0.1.20: ACTION_SEND alone, text, pictures, any file; no SEND_MULTIPLE).
  const filters = acts.length === 1 ? all(acts[0], 'intent-filter') : [];
  const names = (f, k) => all(f, k).map((a) => a.attrs['android:name']).join();
  ok(acts.length === 1 && acts[0].attrs['android:name'] === '.MainActivity' && acts[0].attrs['android:exported'] === 'true' && filters.length === 2
    && names(filters[0], 'action') === 'android.intent.action.MAIN' && names(filters[0], 'category') === 'android.intent.category.LAUNCHER' && all(filters[0], 'data').length === 0,
  'manifest: one activity, MainActivity, exported: the launcher\'s filter and the share filter only');
  const send = filters[1] ?? { kids: [] };
  ok(names(send, 'action') === 'android.intent.action.SEND' && names(send, 'category') === 'android.intent.category.DEFAULT'
    && all(send, 'data').map((d) => Object.keys(d.attrs).join() + '=' + d.attrs['android:mimeType']).join() === 'android:mimeType=text/plain,android:mimeType=image/*,android:mimeType=*/*',
  'manifest: share into sigelo: ACTION_SEND (not SEND_MULTIPLE), category DEFAULT, mime types text/plain, image/*, */* only (no scheme, host or path)');
  // Push (UnifiedPush.java): the distributor's five connector actions and nothing else; exported, since the
  // distributor is another app. Built in push (PushClient, §6): its boot receiver, BOOT_COMPLETED and MY_PACKAGE_REPLACED only (both
  // protected: only the system sends them).
  const rc = all(man, 'receiver'), up = 'org.unifiedpush.android.connector.';
  const rcUp = rc.find((r) => r.attrs['android:name'] === '.UnifiedPush'), rcBoot = rc.find((r) => r.attrs['android:name'] === '.PushClient$Boot');
  const rcTest = rc.find((r) => r.attrs['android:name'] === '.NotifyCheck$Test');
  ok(rc.length === 3 && rcTest && rcTest.attrs['android:exported'] === 'false' && all(rcTest, 'intent-filter').length === 0 && rcUp && rcUp.attrs['android:exported'] === 'true' && all(rcUp, 'intent-filter').length === 1
    && all(rcUp, 'action').map((a) => a.attrs['android:name']).join() === ['NEW_ENDPOINT', 'REGISTRATION_FAILED', 'UNREGISTERED', 'TEMP_UNAVAILABLE', 'MESSAGE'].map((x) => up + x).join()
    && rcBoot && all(rcBoot, 'intent-filter').length === 1 && all(rcBoot, 'action').map((a) => a.attrs['android:name']).join() === 'android.intent.action.BOOT_COMPLETED,android.intent.action.MY_PACKAGE_REPLACED'
    && all(rcBoot, 'data').length === 0 && all(man, 'data').every((d) => Object.keys(d.attrs).join() === 'android:mimeType'),
  'manifest: three receivers: UnifiedPush (the five connector actions only), PushClient$Boot (BOOT_COMPLETED, MY_PACKAGE_REPLACED only) and NotifyCheck$Test (not exported, no filter: its own alarm); no URL handler (no data but mime types)');
  // Stay connected (StayConnected.java): a foreground service of type specialUse, its subtype said, not exported, ending with the task;
  // the push connector's RAISE_TO_FOREGROUND, exported, no type (it does nothing but be bound); and a call's (below).
  const svAll = all(man, 'service'), sv = svAll.filter((x) => x.attrs['android:name'] === '.StayConnected'), prop = sv.length === 1 ? all(sv[0], 'property') : [];
  const raise = svAll.filter((x) => x.attrs['android:name'] === '.UnifiedPush$Raise');
  ok(svAll.length === 5 && raise.length === 1 && raise[0].attrs['android:exported'] === 'true' && raise[0].attrs['android:foregroundServiceType'] === undefined
    && all(raise[0], 'action').map((a) => a.attrs['android:name']).join() === up + 'RAISE_TO_FOREGROUND',
  'manifest: five services: StayConnected, PushClient, CallService, MediaPlayback and UnifiedPush$Raise (RAISE_TO_FOREGROUND, exported, no foreground type)');
  const pc = svAll.find((x) => x.attrs['android:name'] === '.PushClient'), pcProp = pc ? all(pc, 'property') : [];
  ok(pc && pc.attrs['android:exported'] === 'false' && pc.attrs['android:foregroundServiceType'] === 'specialUse' && pc.attrs['android:stopWithTask'] === 'false'
    && pcProp.length === 1 && pcProp[0].attrs['android:name'] === 'android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE' && /own push server/.test(pcProp[0].attrs['android:value'] ?? '') && all(pc, 'intent-filter').length === 0,
    'manifest: PushClient (Built in push): not exported, specialUse with its subtype, not ended by a swipe-away (stopWithTask false), no intent filter');
  ok(sv.length === 1 && sv[0].attrs['android:name'] === '.StayConnected' && sv[0].attrs['android:exported'] === 'false' && sv[0].attrs['android:foregroundServiceType'] === 'specialUse'
    && sv[0].attrs['android:stopWithTask'] === 'true' && prop.length === 1 && prop[0].attrs['android:name'] === 'android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE'
    && /end-to-end messaging connection open/.test(prop[0].attrs['android:value'] ?? '') && all(sv[0], 'intent-filter').length === 0,
    'manifest: StayConnected: not exported, foregroundServiceType specialUse with its PROPERTY_SPECIAL_USE_FGS_SUBTYPE, stopWithTask, no intent filter');
  // A call (CallService.java): of type microphone, not exported, ending with the task, no filter.
  const cs = all(man, 'service').find((x) => x.attrs['android:name'] === '.CallService');
  ok(cs && cs.attrs['android:exported'] === 'false' && cs.attrs['android:foregroundServiceType'] === 'microphone' && cs.attrs['android:stopWithTask'] === 'true' && all(cs, 'intent-filter').length === 0 && all(cs, 'property').length === 0,
    'manifest: CallService: not exported, foregroundServiceType microphone, stopWithTask, no intent filter');
  const pv = all(man, 'provider');
  ok(pv.length === 1 && pv[0].attrs['android:name'] === '.PhotoProvider' && pv[0].attrs['android:authorities'] === 'io.sigelo.app.photos' && pv[0].attrs['android:exported'] === 'false'
    && pv[0].attrs['android:grantUriPermissions'] === 'true' && all(pv[0], 'grant-uri-permission').length === 0 && all(pv[0], 'meta-data').length === 0,
    'manifest: one provider, PhotoProvider (io.sigelo.app.photos), not exported, reached only through the camera intent\'s grant');
  // Android 11+ package visibility: the capture intent and a camera app's STILL_IMAGE_CAMERA declared, so an installed camera
  // app is seen too (BigFiles cameraApps: an implicit capture intent reaches the preinstalled camera only).
  // The makers' settings apps (StayConnected.makerPages) by package, so their pages resolve; no QUERY_ALL_PACKAGES.
  const qs = all(man, 'queries');
  ok(qs.length === 1 && all(qs[0], 'intent').length === 3 && all(qs[0], 'action').map((a) => a.attrs['android:name']).join() === 'android.media.action.IMAGE_CAPTURE,android.media.action.STILL_IMAGE_CAMERA,org.unifiedpush.android.distributor.REGISTER'
    && all(qs[0], 'package').map((x) => x.attrs['android:name']).sort().join() === [...new Set(MAKER_PAGES.map((c) => c.split('/')[0]))].sort().join() && all(qs[0], 'provider').length === 0
    && !all(man, 'uses-permission').some((x) => x.attrs['android:name'] === 'android.permission.QUERY_ALL_PACKAGES'),
    'manifest: <queries> names the capture intent, STILL_IMAGE_CAMERA (camera apps), UnifiedPush\'s REGISTER (the distributors) and the makers\' settings packages only (no provider, no QUERY_ALL_PACKAGES)');
  const dx = xml['apps/android/app/src/main/res/xml/data_extraction_rules.xml'];
  const domains = (k) => all(all(dx, k)[0] ?? { kids: [] }, 'exclude').map((e) => `${e.attrs.domain}:${e.attrs.path}`).sort().join();
  ok(all(dx, 'include').length === 0 && domains('cloud-backup') === 'database:.,external:.,file:.,root:.,sharedpref:.' && domains('device-transfer') === domains('cloud-backup'), 'data extraction: every domain excluded from backup and transfer');
  const nsc = xml['apps/android/app/src/main/res/xml/network_security_config.xml'];
  ok(all(nsc, 'certificates').map((c) => c.attrs.src).join() === 'system' && all(nsc, 'domain-config').length === 0 && all(nsc, 'pin-set').length === 0, 'network security: the system\'s CAs only, no user CA');
}
{
  // Every @type/name the manifest and resources name exists; every R.string the Java names too.
  const have = new Set();
  for (const f of walk(join(MAIN, 'res'))) {
    const [dir, file] = relative(join(MAIN, 'res'), f).split(sep), type = dir.split('-')[0], el = xml[rel(f)];
    if (type === 'values') for (const k of el.kids.filter((x) => typeof x === 'object')) have.add(`${k.name === 'style' ? 'style' : k.name}/${k.attrs.name}`);
    else have.add(`${type}/${file.replace(/\.xml$/, '')}`);
  }
  const refs = new Set();
  for (const f of xmlFiles) for (const m of read(f).matchAll(/"@(string|color|drawable|mipmap|xml|style)\/([\w.]+)"/g)) refs.add(`${m[1]}/${m[2]}`);
  for (const f of walk(JAVA)) for (const m of read(f).matchAll(/(?<!android\.)\bR\.(string|drawable|mipmap|xml|color)\.(\w+)/g)) refs.add(`${m[1]}/${m[2]}`);
  const missing = [...refs].filter((r) => !have.has(r));
  ok(missing.length === 0 && refs.size > 8, `resources: every reference resolves (${refs.size}; missing ${missing})`);
  {
    // No action bar: the page's own top bar; the system bars in its paper, dark icons, until the page names its background.
    const th = read(MAIN, 'res', 'values', 'themes.xml');
    const item = (n, v) => th.includes(`<item name="android:${n}">${v}</item>`);
    ok(th.includes('parent="@android:style/Theme.Material.Light.NoActionBar"') && !/ActionBar"|DarkActionBar/.test(th.replace('Light.NoActionBar"', ''))
      && ['windowBackground', 'statusBarColor', 'navigationBarColor'].every((n) => item(n, '@color/sigelo_paper')) && item('windowLightStatusBar', 'true') && item('windowLightNavigationBar', 'true')
      && th.includes('<style name="Theme.Sigelo" parent="Base.Sigelo" />'),
      'theme: the platform\'s Material without an action bar (no AndroidX), the system bars and the window in paper with dark icons');
    // Android 16 (targetSdk 36) ignores the edge-to-edge opt-out: none is left (it would differ between 15 and 16), and no
    // other values-v* theme (developer.android.com/about/versions/16/behavior-changes-16 "Edge to edge opt-out going away").
    const resDirs = readdirSync(join(MAIN, 'res'));
    ok(!resDirs.some((d) => /^values-v\d+$/.test(d)) && !xmlFiles.some((f) => read(f).includes('windowOptOutEdgeToEdgeEnforcement')),
      'edge to edge: no windowOptOutEdgeToEdgeEnforcement anywhere, no values-v* override (the opt-out is gone with targetSdk 36)');
  }
}
{
  // The icon: assets/brand/app-icon.svg (the seal) in the adaptive icon's 108 dp, the SVG's 512 square as
  // the full 108 dp (the mark sits in the 66 dp safe circle), paper behind, the same foreground as the themed layer.
  const { shapes, vector, polygons } = await import('./icon.mjs');
  const s = shapes(), vec = read(MAIN, 'res', 'drawable', 'ic_launcher_foreground.xml'), launcher = read(MAIN, 'res', 'mipmap-anydpi', 'ic_launcher.xml');
  ok(vec === vector(s) && vec.includes(`android:pathData="${s.d}"`) && vec.includes('android:fillType="evenOdd"') && vec.includes(`android:scaleX="${Math.round(s.scale * 1.5 * 1e4) / 1e4}"`),
    'icon: the foreground is app-icon.svg\'s seal path (evenodd), its transform x 1.5 in the 768 viewport (icon.mjs vector())');
  ok(read(MAIN, 'res', 'values', 'colors.xml').toUpperCase().includes(`<COLOR NAME="SIGELO_PAPER">#FF${s.paper.toUpperCase()}</COLOR>`) && launcher.includes('<background android:drawable="@color/sigelo_paper" />')
    && launcher.includes('<foreground android:drawable="@drawable/ic_launcher_foreground" />') && launcher.includes('<monochrome android:drawable="@drawable/ic_launcher_foreground" />'),
    'icon: adaptive, paper background (app-icon.svg\'s square), the seal as foreground and monochrome');
  // Inside the safe zone: every point of the mark within 33 dp of the centre (of 108), i.e. 33/108 × 512 px of the SVG.
  const far = Math.max(...polygons(s.d).flat().map(([x, y]) => Math.hypot(s.tx + x * s.scale - 256, s.ty + y * s.scale - 256)));
  ok(far <= (33 / 108) * 512, `icon: the whole mark (pixels and flying squares) inside the 66 dp safe circle (${(far / 512 * 108).toFixed(1)} dp ≤ 33 from the centre)`);
}

// ================================================================ Gradle
const settings = read(HERE, 'settings.gradle'), root = read(HERE, 'build.gradle'), app = read(HERE, 'app', 'build.gradle'), props = read(HERE, 'gradle.properties');
ok([settings, root, app].every((t) => balanced(code(t))), 'gradle: braces and brackets balanced (outside strings and comments)');
ok(new RegExp(`id 'com\\.android\\.application' version '${AGP.replace(/\./g, '\\.')}' apply false`).test(root) && (code(root).match(/\bid\b/g) ?? []).length === 1, `gradle: one plugin, the Android Gradle Plugin, pinned (${AGP})`);
ok(/include ':app'/.test(settings) && /FAIL_ON_PROJECT_REPOS/.test(settings) && !/maven\s*\{/.test(code(settings)) && !/jcenter/.test(settings), 'settings.gradle: one module; repositories google() and mavenCentral() only, none per project (F-Droid\'s scanner rejects another maven repo: CI\'s Central mirror is an init script, android.yml)');
const num = (k) => Number(new RegExp(`\\b${k}\\s+(\\d+)`).exec(app)?.[1]);
ok(num('minSdk') === 28 && num('targetSdk') === 36 && num('compileSdk') === 36, `app/build.gradle: minSdk 28, targetSdk 36, compileSdk 36 (${num('minSdk')}, ${num('targetSdk')}, ${num('compileSdk')})`);
ok(/namespace 'io\.sigelo\.app'/.test(app) && /applicationId 'io\.sigelo\.app'/.test(app), 'app/build.gradle: io.sigelo.app');
ok(!/\bdependencies\s*\{/.test(code(app)) && !/androidx|implementation|kotlin/i.test(code(app) + code(root)) && /android\.useAndroidX=false/.test(props), 'gradle: no dependency, no AndroidX, no Kotlin');
const release = /release\s*\{([^}]*)\}/.exec(code(app))?.[1] ?? '';
ok(/minifyEnabled false/.test(release) && !/signingConfig/.test(release), 'release: not minified (the bridge is called by name), no signing config (unsigned)');
ok(/storeType 'pkcs12'/.test(app) && /sigelo\.debugKeystore/.test(app) && /tasks\.named\('preBuild'\)/.test(app), 'debug: signed by a key given as properties (CI makes one per job); the build refuses an empty assets/web/');
{
  const w = read(HERE, 'gradle', 'wrapper', 'gradle-wrapper.properties');
  const jar = createHash('sha256').update(readFileSync(join(HERE, 'gradle', 'wrapper', 'gradle-wrapper.jar'))).digest('hex');
  ok(w.includes(`distributionUrl=https\\://services.gradle.org/distributions/gradle-${WRAPPER.version}-bin.zip`) && w.includes(`distributionSha256Sum=${WRAPPER.dist}`) && /validateDistributionUrl=true/.test(w),
    `wrapper: Gradle ${WRAPPER.version}, the distribution pinned by its SHA-256`);
  ok(jar === WRAPPER.jar, `wrapper: gradle-wrapper.jar is Gradle ${WRAPPER.version}'s (${jar})`);
  const gw = read(HERE, 'gradlew');
  ok(gw.startsWith('#!/bin/sh') && (statSync(join(HERE, 'gradlew')).mode & 0o111) !== 0 && gw.includes('gradle/wrapper/gradle-wrapper.jar'), 'gradlew: a POSIX script, executable, running the wrapper jar');
}

// ================================================================ Java
const java = Object.fromEntries(walk(JAVA).filter((f) => f.endsWith('.java')).map((f) => [f.slice(JAVA.length + 1), read(f)]));
ok(Object.keys(java).sort().join() === 'BigFiles.java,CallService.java,HeldShare.java,MainActivity.java,MediaPlayback.java,NotifyCheck.java,Ntfy.java,PhotoProvider.java,PushClient.java,Receiver.java,SigeloBridge.java,StayConnected.java,UnifiedPush.java,WebPush.java', `java: MainActivity, SigeloBridge, BigFiles, HeldShare, PhotoProvider, StayConnected, CallService, MediaPlayback, UnifiedPush, WebPush, PushClient, Ntfy, NotifyCheck and Receiver (${Object.keys(java)})`);
ok(Object.values(java).every((t) => balanced(code(t)) && /^package io\.sigelo\.app;$/m.test(t) && [...t.matchAll(/^import ([\w.]+);$/gm)].every((m) => /^(android|java|javax|org\.json)\./.test(m[1]))),
  'java: braces balanced, package io.sigelo.app, no import but the platform\'s (no AndroidX)');
const A = await import(pathToFileURL(join(REPO, 'apps', 'web', 'platform-android.mjs')).href).catch(() => null);
// The module needs the page's import map to load in Node; without it, its OPS line read as text.
const ops = A?.OPS ?? JSON.parse((/export const OPS = Object\.freeze\((\[[^\]]*\])\)/.exec(read(REPO, 'apps', 'web', 'platform-android.mjs'))?.[1] ?? '[]').replace(/'/g, '"'));
const cases = [...code(java['SigeloBridge.java']).matchAll(/case "\s*"/g)].length;
const caseNames = [...java['SigeloBridge.java'].matchAll(/case "([a-z-]+)":/g)].map((m) => m[1]).sort();
ok(caseNames.join() === [...ops].sort().join() && cases === ops.length, `bridge: SigeloBridge answers exactly the operations platform-android.mjs sends (${caseNames} / ${ops})`);
const pa = read(REPO, 'apps', 'web', 'platform-android.mjs');
ok(['sigelo-shell/0', 'sigelo-bridge/0'].every((s) => java['SigeloBridge.java'].includes(`"${s}"`) && pa.includes(`'${s}'`)) && /"sigelo-app " \+ kind \+ "\/0"/.test(java['SigeloBridge.java']),
  'bridge: the same protocol names on both sides (sigelo-shell/0, sigelo-bridge/0), the AAD per kind');
const ji = [...java['SigeloBridge.java'].matchAll(/@JavascriptInterface\s+public (\w+) (\w+)\(/g)].map((m) => m[2]).sort();
ok(ji.join() === 'connect,info' && (java['MainActivity.java'].match(/@JavascriptInterface/g) ?? []).length === 0 && /addJavascriptInterface\(bridge\.shell\(\), "SigeloShell"\)/.test(java['MainActivity.java']),
  `bridge: the page sees SigeloShell.info() and connect() only (${ji})`);
const ma = java['MainActivity.java'];
ok(['setJavaScriptEnabled(true)', 'setAllowFileAccess(false)', 'MIXED_CONTENT_NEVER_ALLOW', 'setGeolocationEnabled(false)', 'setSupportMultipleWindows(false)'].every((s) => ma.includes(s)) && !/setAllowUniversalAccessFromFileURLs\(true|setAllowFileAccessFromFileURLs\(true/.test(ma),
  'WebView: JavaScript on, file access off, mixed content never, no geolocation, no new windows');
ok(/static final String HOST = "appassets\.androidplatform\.net"/.test(ma) && /shouldInterceptRequest[\s\S]*?return serve\(r\)/.test(ma) && /if \(!ours\(u\)\) return refuse\(404/.test(ma),
  'WebView: the page from https://appassets.androidplatform.net/ (intercepted), anything else refused, never fetched');
ok(/RESOURCE_VIDEO_CAPTURE\.equals\(res\[0\]\)/.test(ma) && /!video \|\| !ours\(req\.getOrigin\(\)\)/.test(ma) && /requestPermissions\(new String\[\] \{Manifest\.permission\.CAMERA\}/.test(ma), 'camera: video only, our origin only, CAMERA asked at the first request');
// The microphone (voice messages): the WebView's ask granted at once for audio only, our origin only, when RECORD_AUDIO is
// granted, else denied without a prompt (the page asked through the bridge first: one dialog, not two).
ok(/boolean audio = res\.length == 1 && PermissionRequest\.RESOURCE_AUDIO_CAPTURE\.equals\(res\[0\]\);\s*if \(audio && ours\(req\.getOrigin\(\)\)\) \{\s*if \(checkSelfPermission\(Manifest\.permission\.RECORD_AUDIO\) == PackageManager\.PERMISSION_GRANTED\) req\.grant\(res\);\s*else req\.deny\(\);/.test(ma)
  && !/RECORD_AUDIO\}, REQ_/.test(ma),
  'microphone: the WebView granted audio capture only, for our origin only, once RECORD_AUDIO is; never a second prompt from the WebView');
const jbl = java['SigeloBridge.java'];
ok(/private boolean locked = true;/.test(ma) && /protected void onStart\(\) \{[\s\S]*?SystemClock\.elapsedRealtime\(\) - awayAt >= bridge\.lockAfter\(\) \* 60_000L\) due\(\);[\s\S]*?if \(locked && !prompting\) lockNow\(\);/.test(ma)
  && /private void due\(\) \{\s*locked = true;\s*callOnlySync\(\);\s*\}/.test(ma) && !/lockDue/.test(code(ma))
  && /protected void onStop\(\) \{[^}]*?\s*awayAt = SystemClock\.elapsedRealtime\(\);\s*awayAsking = prompting;/.test(ma) && !/if \(!prompting\) awayAt/.test(code(ma))
  // A-1: away while a prompt was up is judged by its answer: not confirmed and away that long → the lock, the page hidden
  && /if \(awayAt >= 0 && awayAsking && prompting\) askAwayAt = awayAt;\s*else if \(awayAt >= 0/.test(ma)
  && /private void authDone\(boolean yes\) \{[\s\S]*?long away = askAwayAt;\s*askAwayAt = -1;[\s\S]*?if \(!yes && !locked && away >= 0 && bridge != null && SystemClock\.elapsedRealtime\(\) - away >= bridge\.lockAfter\(\) \* 60_000L\) \{\s*due\(\);\s*lockNow\(\);/.test(ma) && /if \(bridge == null \|\| !bridge\.lockOn\(\) \|\| bridge\.mode\(\) == null \|\| km == null \|\| !km\.isDeviceSecure\(\)\) \{\s*showPage\(\);/.test(ma)
  && /setVisibility\(View\.INVISIBLE\)/.test(ma) && !/LOCK_AFTER_MS/.test(ma)
  && /void unlock\(Runnable ok, Runnable no, boolean force\) \{[\s\S]*?boolean recent = !force && unlockedAt >= 0 && SystemClock\.elapsedRealtime\(\) - unlockedAt < CONFIRMED_MS;/.test(ma) && /static final long CONFIRMED_MS = 60_000;/.test(ma)
  && /if \(afterAuth != null\) \{/.test(ma) && !/authCancelled\.run\(\);/.test(ma) && !/\.cancel\(\);/.test(ma.replace('if (authSignal != null) authSignal.cancel();', ''))
  && /activity\.unlock\([^;]*m\.optBoolean\("force", false\)\);/.test(jbl) && /prefs\.getBoolean\("lock_on", true\)/.test(jbl) && /prefs\.getInt\("lock_after", 1\)/.test(jbl)
  && /static final int\[\] LOCK_AFTER = \{1, 5, 15, 60\};/.test(jbl) && JSON.stringify(A?.LOCK_AFTER ?? [1, 5, 15, 60]) === '[1,5,15,60]'
  && /boolean weaker = \(lockOn\(\) && !on1\) \|\| after1 > lockAfter\(\);\s*if \(weaker\) activity\.unlock\(save,/.test(jbl) && /\.put\("secure", km != null && km\.isDeviceSecure\(\)\)/.test(jbl),
  'app lock: the screen lock at a start and at a return after the set minutes (1, 5, 15, 60; default 1), none when off (default on), the page hidden until confirmed; '
  + 'time away during a prompt counts unless it was confirmed; '
  + 'the page\'s own asks always (a minute\'s window, force skips it); a weaker setting asks the lock first; a second ask joins the prompt up, never cancels it');
// The prompt (a field report: the screen lock asked at a start during a call came back not confirmed, and the page stayed
// dead): the platform's BiometricPrompt from Android 10, taking what the FULL key takes (DEVICE_CREDENTIAL | BIOMETRIC_STRONG: a
// class 2 biometric opens no keystore key), the deprecated confirm screen only where it cannot ask; no dependency for it (the
// androidx.biometric wrapper needs a FragmentActivity and AppCompat at run time). The app lock's own ask is never raised by itself
// while our ring or call lasts, nor in picture in picture: it waits, looked at again while in front, and comes up once free.
// Another app's call holds nothing (an operator report: a phone call left the locked app a blank window, no way in).
{
  const ask = /private void askIfFree\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '', rz = /private void raise\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '', cs = /private void credentialScreen\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
  const bio = /private boolean biometric\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
  ok(/import android\.hardware\.biometrics\.BiometricPrompt;/.test(ma) && /AUTHENTICATORS = BiometricManager\.Authenticators\.DEVICE_CREDENTIAL \| BiometricManager\.Authenticators\.BIOMETRIC_STRONG;/.test(ma)
    && !/BIOMETRIC_WEAK/.test(code(ma)) && /bm\.canAuthenticate\(AUTHENTICATORS\) != BiometricManager\.BIOMETRIC_SUCCESS\) return false;/.test(bio) && /b\.setAllowedAuthenticators\(AUTHENTICATORS\);/.test(bio)
    && /b\.setDeviceCredentialAllowed\(true\);/.test(bio) && /^\s*prompting = true;\s*if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.Q && biometric\(\)\) return;\s*credentialScreen\(\);\s*$/.test(rz)
    && (code(ma).match(/createConfirmDeviceCredentialIntent/g) ?? []).length === 1 && /createConfirmDeviceCredentialIntent/.test(cs) && /startActivityForResult\(i, REQ_AUTH\)/.test(cs)
    && /else if \(code != BiometricPrompt\.BIOMETRIC_ERROR_CANCELED\) credentialScreen\(\);/.test(bio)
    && /if \(req == REQ_AUTH\) \{\s*authDone\(result == RESULT_OK\);/.test(ma)
    && read(MAIN, 'AndroidManifest.xml').includes('<uses-permission android:name="android.permission.USE_BIOMETRIC" />'),
    'app lock: the platform BiometricPrompt (Android 10+), the screen lock or a strong biometric only (what the FULL key takes, never a weak one); the deprecated confirm screen only where it cannot ask (Android 9, none it takes, its errors); USE_BIOMETRIC');
  ok(/private boolean mayAsk\(\) \{\s*return resumedNow && !isInPictureInPictureMode\(\) && \(userWaits \|\| !CallService\.active\(\)\);/.test(ma) && !/callLive/.test(code(ma))
    && !/callAudio/.test(/private boolean mayAsk\(\) \{[^}]*\}/.exec(ma)?.[0] ?? 'callAudio') && !/lock_after_call/.test(code(ma) + read(MAIN, 'res', 'values', 'strings.xml'))
    && /^\s*if \(afterAuth == null \|\| prompting\) return;\s*if \(mayAsk\(\)\) \{\s*raise\(\);\s*return;\s*\}/.test(ask) && /ui\.postDelayed\(ticker, WAIT_MS\);/.test(ask)
    && (code(ma).match(/\bcredentialScreen\(\);/g) ?? []).length === 2 && (code(ma).match(/\bbiometric\(\)/g) ?? []).length === 2 && (code(ma).match(/prompting = true;/g) ?? []).length === 1 && (code(ma).match(/\braise\(\);/g) ?? []).length === 2
    && /else \{\s*userWaits = true;[^\n]*\n\s*confirmCredential\(ok, no\);/.test(ma)
    && /protected void onResume\(\) \{[\s\S]*?tick\(\);/.test(ma) && /protected void onPause\(\) \{[\s\S]*?ui\.removeCallbacks\(ticker\);/.test(ma)
    && /void confirmCredential\(Runnable ok, Runnable no\) \{[\s\S]*?askIfFree\(\);\s*return;\s*\}\s*afterAuth = ok;\s*authCancelled = no;\s*askIfFree\(\);/.test(ma)
    && /private void tick\(\) \{\s*ui\.removeCallbacks\(ticker\);\s*if \(!resumedNow\) return;\s*callOnlySync\(\);[^\n]*\n\s*askIfFree\(\);\s*if \(callOnly\) ui\.postDelayed\(ticker, WAIT_MS\);/.test(ma),
    'app lock: its own ask never pops up by itself over our ring or call nor in picture in picture (it waits, raised once in front, full size, our call over); another app\'s call holds nothing (no audio mode looked at, no locked window text); a person\'s ask (the page\'s) comes during our call too');
  // Unlock on the locked call screen (the person's tap: SigeloBridge "unlock" with app): the prompt at once, our call live or
  // ringing; over the lock screen the system's own unlock first; confirmed, the page whole; not confirmed during the call, the
  // locked call screen stays and the auto ask still waits; the prompt closed by the system said (lock_closed), never silent.
  const ua = /void unlockApp\(Runnable ok, Runnable no, Runnable shut\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '', ad = /private void authDone\(boolean yes\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
  ok(/if \(overLocked && km != null && km\.isKeyguardLocked\(\)\) \{\s*km\.requestDismissKeyguard\(this,/.test(ua) && /public void onDismissSucceeded\(\) \{\s*callOnlySync\(\);\s*unlockApp\(ok, no, shut\);/.test(ua)
    && /tapping = true;\s*if \(prompting\) return;[^\n]*\n\s*raise\(\);\s*$/.test(ua) && !/mayAsk|CallService/.test(ua)
    && /if \(tap && !yes && CallService\.active\(\)\) \{\s*prompting = false;\s*authSignal = null;\s*if \(tNo != null\) tNo\.run\(\);\s*return;\s*\}/.test(ad) && ad.indexOf('CallService.active()') < ad.indexOf('afterAuth = authCancelled = null')
    && /if \(tap && yes && locked\) showPage\(\);/.test(ad) && /else if \(tapping\) tapClosed\(\);/.test(ma) && /if \(shut != null\) shut\.run\(\);/.test(ma)
    && /if \(m\.optBoolean\("app", false\)\) \{\s*activity\.unlockApp\(\(\) -> post\(to, ok\(id\)\), \(\) -> fail\(to, id, "cancelled", [^)]*\),\s*\(\) -> fail\(to, id, "lock_closed", /.test(jbl)
    && /request\('unlock', app === true \? \{ app: true \}/.test(pa),
    'app lock: Unlock on the locked call screen asks the screen lock at once during our ring or call (a person\'s tap; the system\'s own unlock first over the lock screen); confirmed, the page whole with the call on; refused, the locked call screen stays and the auto ask waits; a prompt the system closed answers lock_closed');
}
// The call alone (an audit: a ring or a live call left the whole app open without the app lock, even over the lock
// screen): locked, the page is told call-only and stays hidden but for our own ring or call, shown then with its call screen
// alone; over the lock screen for a ring, the same while the phone is locked; Back then goes to the home screen, never into the
// page; only showPage (the lock confirmed or nothing to ask) unlocks; a ring or a call never defers the lock.
{
  const sync = /private void callOnlySync\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '', backB = /private void back\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
  const lockN = /private void lockNow\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '', show = /private void showPage\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
  ok(/boolean on = locked \|\| \(overLocked && \(km == null \|\| km\.isKeyguardLocked\(\)\)\);/.test(sync) && /if \(bridge != null\) bridge\.callOnly\(on\);\s*syncBack\(\);/.test(sync)
    && /boolean shown = locked && CallService\.active\(\);/.test(sync) && /if \(web != null && locked\) web\.setVisibility\(shown \? View\.VISIBLE : View\.INVISIBLE\);/.test(sync)
    && sync.indexOf('bridge.callOnly(on)') < sync.indexOf('setVisibility')
    && /^\s*if \(door\) return;\s*\/\/[^\n]*\n\s*if \(callOnly\) \{ moveTaskToBack\(true\); return; \}/.test(backB) && /boolean want = door \|\| callOnly \|\| !backRoot \|\| !isTaskRoot\(\);/.test(ma)
    && /setVisibility\(View\.INVISIBLE\);\s*applySecure\(\);[^\n]*\n\s*callShown = false;\s*callOnlySync\(\);/.test(lockN) && /^\s*locked = false;\s*callShown = false;\s*callOnlySync\(\);/.test(show)
    && (code(ma).match(/\blocked = false;/g) ?? []).length === 1 && /setTurnScreenOn\(on\);\s*callOnlySync\(\);/.test(ma)
    && !/waitNote|waitSay/.test(code(ma))
    && /if \(callOnly\) postCallOnly\(mine\);/.test(jbl) && /put\("ev", "call-only"\)\.put\("on", callOnly\)/.test(jbl)
    && /if \(m\.ev === 'call-only'\) \{ const i = early\.findIndex/.test(pa),
    'the call alone: locked, the page told call-only (before it shows) and hidden but for our ring or call, its call screen alone; over the lock screen the same while it is locked; Back to the home screen; a ring or call never unlocks or defers the lock');
}
// The keyboard's learning (a password typed or revealed must not be learned): while a password or words field has the focus the
// page says keyboard-private (boot.mjs, from focusin and focusout), the WebView's input connection carries
// IME_FLAG_NO_PERSONALIZED_LEARNING and is made again (restartInput) at each change; off again at its blur and at a new page.
{
  const boot = read(REPO, 'apps', 'web', 'boot.mjs'), pa2 = read(REPO, 'apps', 'web', 'platform-android.mjs');
  const ui = read(REPO, 'apps', 'agent', 'ui.js'), wel = read(REPO, 'apps', 'web', 'welcome.mjs');
  ok(/web = new WebView\(this\) \{[\s\S]*?public InputConnection onCreateInputConnection\(EditorInfo out\) \{\s*InputConnection ic = super\.onCreateInputConnection\(out\);\s*if \(keyboardPrivate\) out\.imeOptions \|= EditorInfo\.IME_FLAG_NO_PERSONALIZED_LEARNING;\s*return ic;/.test(ma)
    && /void keyboardPrivate\(boolean on\) \{\s*if \(keyboardPrivate == on\) return;\s*keyboardPrivate = on;\s*InputMethodManager imm = getSystemService\(InputMethodManager\.class\);\s*if \(imm != null && web != null\) imm\.restartInput\(web\);/.test(ma)
    && /if \(v == web\) keyboardPrivate\(false\);/.test(ma)
    && /case "keyboard-private":\s*\/\/[^\n]*\n\s*activity\.keyboardPrivate\(m\.optBoolean\("on", false\)\);\s*post\(to, ok\(id\)\);/.test(jbl) && ops.includes('keyboard-private')
    && /async keyboardPrivate\(on\) \{ await request\('keyboard-private', \{ on: on === true \}\); \}/.test(pa2)
    && /e\.tagName === 'INPUT' && e\.type === 'password'\) \|\| \(typeof e\.hasAttribute === 'function' && e\.hasAttribute\('data-secret'\)\)/.test(boot)
    && /doc\.addEventListener\('focusin', look, true\);/.test(boot) && /doc\.addEventListener\('focusout', \(\) => setTimeout\(look, 0\), true\);/.test(boot) && /r\?\.keyboardPrivate\?\.\(on\)/.test(boot)
    && /const pwField = \(label, fresh = false\) => h\('input', \{ type: 'password',/.test(ui) && /'data-secret': '', 'aria-label': label \}\)/.test(ui) && /'data-secret': ''/.test(/export const WORDS_ATTRS = [^\n]*/.exec(wel)?.[0] ?? ''),
    'keyboard: IME_FLAG_NO_PERSONALIZED_LEARNING on the WebView\'s input connection while a password or words field has the focus (keyboard-private from boot.mjs focusin/focusout, the input restarted at each change; off at a new page); every words-password field a password field, marked data-secret');
}
// The secret screens (apps/agent/UI-API.md "Secret screens"): the bridge's secure sets and clears FLAG_SECURE, and from API 33
// refuses the recents screenshot while on; the op is the page's (platform-android.mjs OPS).
ok(/case "secure": \{[\s\S]*?activity\.secure\(on\);[\s\S]*?break;/.test(jbl)
  && /private void applySecure\(\) \{\s*if \(secureWanted && !locked\) getWindow\(\)\.addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\);\s*else getWindow\(\)\.clearFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\);\s*\/\/[^\n]*\n\s*if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.TIRAMISU\) setRecentsScreenshotEnabled\(!secureWanted && !\(bridge != null && bridge\.lockOn\(\)\)\);/.test(ma)
  && /void lockChanged\(\) \{\s*applySecure\(\);\s*\}/.test(ma) && /putInt\("lock_after", after1\)\.apply\(\);\s*activity\.runOnUiThread\(activity::lockChanged\);/.test(jbl)
  && /web\.setVisibility\(View\.INVISIBLE\);\s*applySecure\(\);/.test(ma) && /private void showPage\(\) \{[^}]*applySecure\(\);/.test(ma)
  && ops.includes('secure'), 'secret screens: secure sets and clears FLAG_SECURE (no screenshot, no recording, a blank recents thumbnail), the recents screenshot refused too from API 33 (always while the app lock is on, from the moment it is turned on); off while the lock hides the page (the locked window shows nothing secret), on again before it shows');
// Android 16 (targetSdk 36; developer.android.com/about/versions/16/behavior-changes-16). Predictive back: onBackPressed is
// no longer called there and KEYCODE_BACK no longer dispatched, so the app opts in (enableOnBackInvokedCallback) and registers
// its own callback while the page has somewhere to go back to; only on the first screen with nothing open (ui.js
// sigeloBackRoot, told by boot.mjs watchBack as bridge "back") is Back the system's, with its animation to the home screen.
{
  const appAttrs = all(man, 'application')[0]?.attrs ?? {}, act = all(man, 'activity')[0]?.attrs ?? {};
  ok(appAttrs['android:enableOnBackInvokedCallback'] === 'true' && act['android:enableOnBackInvokedCallback'] === undefined,
    'predictive back: the manifest opts in (enableOnBackInvokedCallback="true" on the application, not refused on the activity)');
  ok(all(man, 'meta-data').some((m) => m.attrs['android:name'] === 'android.webkit.WebView.MetricsOptOut' && m.attrs['android:value'] === 'true'),
    'WebView metrics: the manifest opts out (android.webkit.WebView.MetricsOptOut), so the system WebView reports no usage for this app');
  ok(/boolean want = door \|\| callOnly \|\| !backRoot \|\| !isTaskRoot\(\);/.test(ma) && /if \(Build\.VERSION\.SDK_INT < 33 \|\| handedOver\) return;/.test(ma)
    && /d\.registerOnBackInvokedCallback\(OnBackInvokedDispatcher\.PRIORITY_DEFAULT, \(OnBackInvokedCallback\) backCallback\);/.test(ma)
    && /else d\.unregisterOnBackInvokedCallback\(\(OnBackInvokedCallback\) backCallback\);/.test(ma) && /backCallback = \(OnBackInvokedCallback\) this::back;/.test(ma)
    && !/PRIORITY_OVERLAY|OnBackAnimationCallback/.test(code(ma)),
    'predictive back: the page\'s callback (Android 13+) registered unless the page says Back would leave from here, never while the door is shut, the call alone is up or the activity is not its task\'s root');
  ok(/public void onBackPressed\(\) \{\s*back\(\);\s*\}/.test(ma) && /private void back\(\) \{\s*if \(door\) return;/.test(ma)
    && /evaluateJavascript\("typeof sigeloBack === 'function' \? sigeloBack\(\) : null"/.test(ma) && !/KEYCODE_BACK|onKeyDown|onKeyUp|dispatchKeyEvent/.test(code(ma)),
    'predictive back: one Back for both paths (onBackPressed before Android 13, the callback after) that asks the page first; no key event relied on (Android 16 sends none)');
  ok(/void door\(boolean on\) \{\s*door = on;\s*syncBack\(\);/.test(ma) && /void backRoot\(boolean root\) \{\s*backRoot = root;\s*syncBack\(\);/.test(ma)
    && /public void onPageStarted\(WebView v, String url, android\.graphics\.Bitmap icon\) \{[\s\S]{0,200}?if \(v == web\) backRoot\(false\);/.test(ma)
    && /activity\.door\(on && m\.optBoolean\("door", false\)\);/.test(jbl) && /case "back":[\s\S]{0,400}?activity\.backRoot\(Boolean\.TRUE\.equals\(m\.opt\("root"\)\)\);\s*post\(to, ok\(id\)\);/.test(jbl) && ops.includes('back'),
    'predictive back: the door and the page\'s word ("back", a boolean only) re-sync the callback; a page loading has Back again until it says otherwise');
  const boot = read(REPO, 'apps', 'web', 'boot.mjs'), pa = read(REPO, 'apps', 'web', 'platform-android.mjs'), ui = read(REPO, 'apps', 'agent', 'ui.js'), wel = read(REPO, 'apps', 'web', 'welcome.mjs');
  ok(/rawP\.then\(\(r\) => \{ if \(r\) watchBack\(r\); \}/.test(boot) && /export function watchBack\(/.test(pa) && /bridge\.request\('back', \{ root: r \}\)/.test(pa)
    && /globalThis\.sigeloBackRoot = \(\) => \{/.test(ui) && /globalThis\.sigeloSetupBackRoot = \(\) => !door && !stack\.length;/.test(wel),
    'predictive back: the page tells the shell at each change (boot.mjs → watchBack → "back"), from ui.js sigeloBackRoot and the first run\'s sigeloSetupBackRoot');
  // Edge to edge (Android 15+, no opt-out from 16): the WebView in a frame padded by the bars, the cutout and the keyboard.
  ok(/FrameLayout frame = new FrameLayout\(this\);\s*frame\.addView\(web,/.test(ma) && /setContentView\(frame\);\s*if \(Build\.VERSION\.SDK_INT >= 35\) edgeToEdge\(frame\);/.test(ma)
    && /in\.getInsets\(WindowInsets\.Type\.systemBars\(\) \| WindowInsets\.Type\.displayCutout\(\) \| WindowInsets\.Type\.ime\(\)\);\s*v\.setPadding\(i\.left, i\.top, i\.right, i\.bottom\);/.test(ma)
    && !/setContentView\(web\)/.test(ma),
    'edge to edge: Android 15+ pads the page\'s frame by the system bars, the display cutout and the keyboard (adjustResize does not there); the window\'s colour behind the bars');
  // Large screens: Android 16 ignores orientation and resizability limits on sw600dp+; the app sets none, so nothing changes.
  ok(!all(man, 'activity').some((a) => ['android:screenOrientation', 'android:resizeableActivity', 'android:minAspectRatio', 'android:maxAspectRatio'].some((k) => k in a.attrs))
    && !/setRequestedOrientation|PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY/.test(Object.values(java).map(code).join('\n') + read(MAIN, 'AndroidManifest.xml')),
    'large screens: no orientation, resizability or aspect-ratio limit, and no opt-out of Android 16\'s (the page reflows; configChanges keeps it across a rotation)');
  // 16 KB pages: no native code in the APK (Java and the page only), so nothing to align.
  const nativeFiles = walk(join(HERE, 'app', 'src')).filter((f) => /\.so$|\.c$|\.cpp$|CMakeLists\.txt$|Android\.mk$/.test(f) || f.split(sep).includes('jniLibs'));
  ok(nativeFiles.length === 0 && !/externalNativeBuild|ndkVersion|abiFilters|jniLibs/.test(code(app)), `16 KB pages: no native library in the APK (no .so, no jniLibs, no NDK build) (${nativeFiles.map(rel)})`);
  // Android 16's other changes for targetSdk 36 that the app does not touch: no JobScheduler or WorkManager (the quota),
  // no scheduleAtFixedRate, no MediaStore.getVersion, no body sensors; none may arrive unnoticed (docs/PLAY.md lists them).
  ok(!/JobScheduler|JobService|JobInfo|scheduleAtFixedRate|MediaStore\.getVersion|BODY_SENSORS|elegantTextHeight|announceForAccessibility/.test(Object.values(java).map(code).join('\n') + read(MAIN, 'AndroidManifest.xml')),
    'Android 16: no jobs (JobScheduler quota), no fixed-rate schedule, no MediaStore version, no body sensors, no elegant-text or accessibility announcements in the app');
}
// Picture in picture (the page's player, ui.js "THE PLAYER"): the manifest allows it and keeps the page across the resize; the
// page says when (a video ready, no call live or ringing) and the shell checks a call's audio too; Home shrinks it (Android 12+:
// auto-enter while it plays) to the video's aspect from the picture's rect; one action, a broadcast that is ours only; the page
// told in and out ({ev:"pip"}), the window's buttons and its close ({ev:"pip-action"}); the WebView not paused in the window.
{
  const act = all(man, 'activity')[0]?.attrs ?? {}, cc = String(act['android:configChanges'] ?? '').split('|');
  ok(act['android:supportsPictureInPicture'] === 'true' && ['orientation', 'screenSize', 'screenLayout', 'smallestScreenSize'].every((k) => cc.includes(k)),
    `pip: MainActivity supportsPictureInPicture, configChanges covers the resize (orientation, screenSize, screenLayout, smallestScreenSize) (${act['android:supportsPictureInPicture']} ${cc})`);
  // The chat's place (the operator 2026-12-09: a rotation, the keyboard, the screen off and on moved it): the activity is never
  // recreated for these, so the page and its scroll live on; the page puts its place back itself (ui.js anchorSoon).
  ok(['orientation', 'screenSize', 'keyboard', 'keyboardHidden', 'navigation', 'uiMode'].every((k) => cc.includes(k)) && act['android:windowSoftInputMode'] === 'adjustResize',
    `rotation, keyboard, bars: MainActivity handles orientation, screenSize, keyboard, keyboardHidden, navigation, uiMode itself (no WebView recreated); the keyboard resizes the page (${cc} ${act['android:windowSoftInputMode']})`);
  const mc = code(ma), ui = read(REPO, 'apps', 'agent', 'ui.js'), boot = read(REPO, 'apps', 'web', 'boot.mjs'), pa = read(REPO, 'apps', 'web', 'platform-android.mjs');
  ok(/protected void onUserLeaveHint\(\) \{\s*super\.onUserLeaveHint\(\);\s*if \(Build\.VERSION\.SDK_INT < 31 && pipPlaying\) pipEnter\(\);/.test(ma)
    && /if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.S\) b\.setAutoEnterEnabled\(auto\)\.setSeamlessResizeEnabled\(false\);/.test(ma)
    && /boolean auto = pipOn && pipPlaying && !locked && !callAudio\(\);/.test(ma) && /if \(!pipOn \|\| locked \|\| callAudio\(\) \|\| isInPictureInPictureMode\(\)\) return;\s*try \{\s*enterPictureInPictureMode\(pipParams\(\)\);/.test(ma)
    && /return am != null && am\.getMode\(\) != AudioManager\.MODE_NORMAL;/.test(ma) && /setAspectRatio\(new Rational\(w, h\)\)/.test(ma) && /if \(pipRect != null\) b\.setSourceRectHint\(pipRect\);/.test(ma)
    && /PIP_LONG = 235, PIP_SHORT = 100;/.test(ma) && /hasSystemFeature\(PackageManager\.FEATURE_PICTURE_IN_PICTURE\)/.test(ma),
    'pip: Home shrinks a playing video (onUserLeaveHint before Android 12; auto-enter from 12, seamless resize off), never with the lock up or a call\'s audio on, at the video\'s aspect inside Android\'s limits, from the picture\'s rect');
  ok(/new Intent\(PIP_ACTION\)\.setPackage\(getPackageName\(\)\)\.putExtra\(EXTRA_PIP, playing \? "pause" : "play"\)/.test(ma) && /PendingIntent\.getBroadcast\([^;]*PendingIntent\.FLAG_IMMUTABLE/.test(ma)
    && /new RemoteAction\(Icon\.createWithResource\(this, playing \? R\.drawable\.ic_pip_pause : R\.drawable\.ic_pip_play\), label, label, pi\)/.test(ma)
    && /if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.TIRAMISU\) registerReceiver\(pipReceiver, f, Context\.RECEIVER_NOT_EXPORTED\);/.test(ma)
    && /if \(bridge != null && \("play"\.equals\(a\) \|\| "pause"\.equals\(a\)\)\) bridge\.pipAction\(a\);/.test(ma) && /unregisterReceiver\(pipReceiver\)/.test(mc),
    'pip: one action (Pause while it plays, Play while paused), an immutable broadcast to this package, received unexported, only play or pause passed on; let go at onDestroy');
  ok(/public void onPictureInPictureModeChanged\(boolean in, Configuration c\) \{[\s\S]*?bridge\.pipChanged\(in\);/.test(ma) && /if \(web != null && !isInPictureInPictureMode\(\)\) web\.onPause\(\);/.test(ma)
    && /private void pipClosed\(\) \{[\s\S]*?bridge\.pipAction\("close"\);/.test(ma) && /if \(pipLeft\) pipClosed\(\);/.test(ma) && /if \(pipLeft\) pipBack\(\);/.test(ma)
    && /private void pipBack\(\) \{[\s\S]*?bridge\.lockAfter\(\) \* 60_000L\) due\(\);[\s\S]*?if \(locked && !prompting\) lockNow\(\);/.test(ma),
    'pip: the page told in and out; the WebView kept running in the window; dismissed: close (playback ends); back to full screen: the screen lock as at a return when away that long');
  ok(/case "pip": \{[\s\S]*?activity\.pip\(on, Boolean\.TRUE\.equals\(m\.opt\("playing"\)\), w, h, Boolean\.TRUE\.equals\(m\.opt\("enter"\)\)\)/.test(jbl) && /case "pip-rect": \{[\s\S]*?activity\.pipRect\(x, y, w, h\);/.test(jbl)
    && /new JSONObject\(\)\.put\("ev", "pip"\)\.put\("on", on\)/.test(jbl) && /new JSONObject\(\)\.put\("ev", "pip-action"\)\.put\("action", action\)/.test(jbl)
    && ops.includes('pip') && ops.includes('pip-rect') && /export const PIP_MAX = 16384;/.test(pa) && /private static final int PIP_MAX = 16384;/.test(jbl),
    'pip: the bridge\'s pip and pip-rect (sizes checked on both sides), its events pip and pip-action');
  ok(/const on = d\.phase === 'ready' && PL\.cur === d && S\.view === 'player' && !L\.locked && !callBusy\(\);/.test(ui) && /const callBusy = \(\) => Boolean\(CALL\.phone\?\.view\?\.\(\)\?\.live\)/.test(ui)
    && /pip: shell \? Object\.freeze\(\{/.test(boot) && existsSync(join(MAIN, 'res', 'drawable', 'ic_pip_play.xml')) && existsSync(join(MAIN, 'res', 'drawable', 'ic_pip_pause.xml'))
    && !/pip|Picture/i.test(code(java['CallService.java'])),
    'pip: the page allows it only with a video ready and no call live or ringing (ui.js callBusy), through boot.mjs local.pip; the call\'s code untouched');
}
// Music and voice messages (ui.js "MUSIC"; MediaPlayback.java): the page tells the shell what plays (media), the shell holds a
// MediaSession, a media-style notification, the audio focus and a mediaPlayback foreground service only while it plays; the
// buttons, a headset's, the lock screen's and the focus come back as {ev:"media-action"}, run by the page's own Media Session
// handlers. A call keeps precedence: CallService's focus untouched, no focus asked here while the audio mode is not normal.
{
  const mp = java['MediaPlayback.java'] ?? '', mpc = code(mp), cs = java['CallService.java'], ui = read(REPO, 'apps', 'agent', 'ui.js'), boot = read(REPO, 'apps', 'web', 'boot.mjs');
  const svc = all(man, 'service').find((x) => x.attrs['android:name'] === '.MediaPlayback');
  ok(svc && svc.attrs['android:exported'] === 'false' && svc.attrs['android:foregroundServiceType'] === 'mediaPlayback' && svc.attrs['android:stopWithTask'] === 'true' && all(svc, 'intent-filter').length === 0 && all(svc, 'property').length === 0
    && all(man, 'uses-permission').some((x) => x.attrs['android:name'] === 'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK')
    && all(man, 'uses-permission').some((x) => x.attrs['android:name'] === 'android.permission.POST_NOTIFICATIONS'),
    'media: MediaPlayback in the manifest: not exported, foregroundServiceType mediaPlayback (FOREGROUND_SERVICE_MEDIA_PLAYBACK, Android 14+), stopWithTask, no intent filter; POST_NOTIFICATIONS already there');
  ok(/if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.Q\) startForeground\(NOTE, n, ServiceInfo\.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK\);\s*else startForeground\(NOTE, n\);/.test(mp)
    && /if \(!PLAYING\.equals\(state\)\) stopForeground\(STOP_FOREGROUND_DETACH\);/.test(mp) && /if \(STOPPED\.equals\(state\)\) \{\s*stopForeground\(STOP_FOREGROUND_REMOVE\);\s*stopSelf\(\);/.test(mp)
    && /app\.startForegroundService\(new Intent\(app, MediaPlayback\.class\)\);/.test(mp) && /public void onTaskRemoved\(Intent root\) \{\s*\/\/[^\n]*\n\s*stop\(getApplicationContext\(\)\);/.test(mp) && /return START_NOT_STICKY;/.test(mp) && !/START_STICKY;/.test(mp.replace(/START_NOT_STICKY/g, '')),
    'media: the foreground (type mediaPlayback from Android 10) only while playing; paused: detached (the notification kept); stopped or the task gone: removed, the service ended; never restarted by Android');
  ok(/new NotificationChannel\(CHANNEL, c\.getString\(R\.string\.media_channel\), NotificationManager\.IMPORTANCE_LOW\);\s*ch\.setSound\(null, null\);\s*ch\.enableVibration\(false\);/.test(mp) && /static final String CHANNEL = "media"/.test(mp)
    && /new Notification\.MediaStyle\(\);\s*if \(session != null\) style\.setMediaSession\(session\.getSessionToken\(\)\);/.test(mp)
    && /act\(c, "previous", R\.drawable\.ic_media_previous, R\.string\.media_previous\)\)\.addAction\(play\)\s*\.addAction\(act\(c, "next", R\.drawable\.ic_media_next, R\.string\.media_next\)\)\.addAction\(stop\);\s*style\.setShowActionsInCompactView\(0, 1, 2\);/.test(mp)
    && /b\.addAction\(play\)\.addAction\(stop\);\s*style\.setShowActionsInCompactView\(0, 1\);/.test(mp)
    && /\.setContentTitle\(title\.isEmpty\(\) \? what : title\)\s*\.setContentText\(artist\)/.test(mp) && /b\.setVisibility\(Notification\.VISIBILITY_PRIVATE\)\.setPublicVersion\(pub\.build\(\)\);/.test(mp)
    && /\.setDeleteIntent\(pending\(c, "stop"\)\)/.test(mp) && /PendingIntent\.getService\(c, NOTE \* 16 \+ ACTIONS\.indexOf\(a\), i, PendingIntent\.FLAG_IMMUTABLE \| PendingIntent\.FLAG_UPDATE_CURRENT\)/.test(mp)
    && /new Intent\(c, MediaPlayback\.class\)\.setAction\(ACTION\)/.test(mp) && !/EXTRA_NAME|getStringExtra\("name"\)|chat/.test(mpc)
    && ['ic_media_previous', 'ic_media_next', 'ic_media_stop', 'ic_pip_play', 'ic_pip_pause'].every((d) => existsSync(join(MAIN, 'res', 'drawable', d + '.xml'))),
    'media: the notification: channel "media" at low importance (no sound, no vibration), MediaStyle on the session; music: Previous, Play or Pause, Next (compact) and Stop; a voice message: Play or Pause and Stop; the title and artist only (no chat), off the lock screen (its public version "Sigelo" and Music or Voice message); swiped away: stop; its buttons explicit immutable service intents');
  ok(/new AudioFocusRequest\.Builder\(AudioManager\.AUDIOFOCUS_GAIN\)\s*\.setAudioAttributes\(new AudioAttributes\.Builder\(\)\.setUsage\(AudioAttributes\.USAGE_MEDIA\)/.test(mp) && /\.setWillPauseWhenDucked\(voice\)/.test(mp)
    && /if \(am\.getMode\(\) != AudioManager\.MODE_NORMAL\) return;/.test(mp)
    && /case AudioManager\.AUDIOFOCUS_LOSS:[\s\S]*?focusOff\(app\);\s*if \(on\) action\("pause", -1\);\s*break;/.test(mp)
    && /case AudioManager\.AUDIOFOCUS_LOSS_TRANSIENT:\s*case AudioManager\.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:[^\n]*\n\s*if \(on\) \{\s*resumeOnGain = true;\s*action\("pause", -1\);/.test(mp)
    && /case AudioManager\.AUDIOFOCUS_GAIN:\s*hasFocus = true;\s*if \(resumeOnGain\) \{\s*resumeOnGain = false;\s*if \(PAUSED\.equals\(state\)\) action\("play", -1\);/.test(mp)
    && /else if \(!resumeOnGain\) focusOff\(app\);/.test(mp) && /SETTLE_MS = 1_500L;/.test(mp) && /webFocus = true;\s*focusOff\(app\);\s*action\("play", -1\);/.test(mp),
    'media: audio focus (USAGE_MEDIA): lost → pause; lost for a while → pause, played again when it returns; a duck: Android ducks music, a voice message pauses; given back at a pause; none asked while a call holds the audio mode; the WebView\'s own focus detected once and left to it');
  ok(/new AudioFocusRequest\.Builder\(AudioManager\.AUDIOFOCUS_GAIN_TRANSIENT\)\s*\.setAudioAttributes\(new AudioAttributes\.Builder\(\)\.setUsage\(AudioAttributes\.USAGE_VOICE_COMMUNICATION\)/.test(cs) && !/MediaPlayback|media-action/.test(code(cs)),
    'media: a call takes precedence: CallService still asks AUDIOFOCUS_GAIN_TRANSIENT for its voice (which pauses the music), its code untouched by the player');
  ok(/ACTION_AUDIO_BECOMING_NOISY\.equals\(i\.getAction\(\)\) && PLAYING\.equals\(state\)\) action\("pause", -1\);/.test(mp) && /registerReceiver\(noisy, f, Context\.RECEIVER_NOT_EXPORTED\)/.test(mp) && /app\.unregisterReceiver\(noisy\);/.test(mp)
    && ['onPlay\\(\\) \\{ action\\("play"', 'onPause\\(\\) \\{ action\\("pause"', 'onSkipToNext\\(\\) \\{ action\\("next"', 'onSkipToPrevious\\(\\) \\{ action\\("previous"', 'onStop\\(\\) \\{ action\\("stop"', 'onSeekTo\\(long ms\\) \\{ action\\("seek", Math\\.max\\(0, ms\\) / 1000\\.0\\)'].every((x) => new RegExp(x).test(mp))
    && /session\.setActive\(true\);/.test(mp) && /session\.setActive\(false\);\s*session\.release\(\);/.test(mp) && /if \(MUSIC\.equals\(kind\)\) acts \|= PlaybackState\.ACTION_SKIP_TO_NEXT \| PlaybackState\.ACTION_SKIP_TO_PREVIOUS;/.test(mp),
    'media: the session\'s buttons (a headset, Bluetooth, the lock screen) to play, pause, next, previous, stop, seek (ms → s); next and previous for music only; a headset unplugged pauses; the session released at stop');
  ok(/case "media":\s*media\(to, id, m\);/.test(jbl) && /MediaPlayback\.update\(activity, \(String\) st, \(String\) k, \(String\) t, a == null \? "" : \(String\) a, d, p\);/.test(jbl)
    && /new JSONObject\(\)\.put\("ev", "media-action"\)\.put\("action", action\);\s*if \(position >= 0\) o\.put\("position", position\);/.test(jbl)
    && /CallService\.call\(activity, false, null\);\s*\} catch \(Refused e\) \{\s*\/\/ nothing on\s*\}\s*MediaPlayback\.stop\(activity\);[^\n]*\n\s*\}\s*closePort\(\);/.test(jbl)
    && /\} catch \(Refused e\) \{\s*\/\/ nothing on\s*\}\s*MediaPlayback\.stop\(activity\);\s*(\/\/[^\n]*\n\s*)*dropShare\(\);\s*\}\s*if \(StayConnected\.page == this\)/.test(jbl)
    && ops.includes('media') && /static final int TEXT_MAX = 200;/.test(mp) && /export const MEDIA_TEXT_MAX = 200;/.test(pa) && /static final double SECONDS_MAX = 604_800;/.test(mp) && /export const MEDIA_SECONDS_MAX = 604_800;/.test(pa)
    && /ACTIONS = Arrays\.asList\("play", "pause", "previous", "next", "stop", "seek"\)/.test(mp) && /MEDIA_ACTIONS = Object\.freeze\(\['play', 'pause', 'previous', 'next', 'stop', 'seek'\]\)/.test(pa)
    && /m\.ev === 'media-action'\) return;/.test(pa),
    'media: the bridge\'s media (checked on both sides: states, kinds, 200 characters, a week of seconds) and its event media-action (never kept for later); a reloaded or closed page stops it');
  ok(/media: shell \? Object\.freeze\(\{/.test(boot) && /r\?\.onEvent\(pass, 'media-action'\)/.test(boot) && /const x = LOCAL\?\.media;/.test(ui) && /x\.onAction\?\.\(\(m\) => shellAct\(m\?\.action, m\?\.position\)\)/.test(ui)
    && /for \(const k of ACTS\) \{ try \{ ms\.setActionHandler\(k, MU_ACTS\[k\]\); \} catch \{\} \}/.test(ui) && /MU_ACTS\[SHELL_ACTS\[action\]\]\(/.test(ui) && /barPaint\(\); queuePaint\(\); musicSession\(\); shellMedia\(\);/.test(ui)
    && ['media_channel', 'media_music', 'media_voice', 'media_play', 'media_pause', 'media_previous', 'media_next', 'media_stop'].every((k) => read(MAIN, 'res', 'values', 'strings.xml').includes(`<string name="${k}">`)),
    'media: ui.js tells the shell at each change (boot.mjs local.media) and runs its media-action through the handlers navigator.mediaSession has (MU_ACTS): one code path; the shell\'s strings');
  const ids = [[java['StayConnected.java'], /private static final int NOTE = (\d+);/], [java['PushClient.java'], /private static final int NOTE = (\d+);/], [cs, /NOTE_CALL = (\d+), NOTE_RING = (\d+);/], [mp, /private static final int NOTE = (\d+);/]]
    .flatMap(([t, re]) => (t.match(re) ?? []).slice(1).map(Number));
  ok(ids.length === 5 && new Set(ids).size === 5, `media: its notification on an id of its own (${ids})`);
}
{
  // Notifications: only what the page gives, its name kept off the lock screen, the tap's intent immutable and ours, the tag checked.
  const nb = /private void notification\(WebMessagePort to, int id, JSONObject m\) \{([\s\S]*?)\n    \}\n/.exec(jbl)?.[1] ?? '';
  const strings = read(MAIN, 'res', 'values', 'strings.xml');
  const tagJ = /static final Pattern TAG = Pattern\.compile\("([^"]+)"\);/.exec(jbl)?.[1]?.replace(/\\\\/g, '\\');
  ok(nb && (nb.match(/setContentTitle\(/g) ?? []).length === 2 && (nb.match(/setContentText\(/g) ?? []).length === 2 && /\.setContentTitle\(title\)\s*\.setContentText\(text\)/.test(nb)
    && /String title = line\(m, "title"\), text = line\(m, "text"\);/.test(nb) && !/setStyle|setTicker|setSubText|addAction|setLargeIcon|setContentInfo|MessagingStyle|BigTextStyle/.test(nb),
    'notify: the title and text the page gives, nothing else (no style, ticker, subtext, action)');
  ok(/\.setContentTitle\(ctx\.getString\(R\.string\.app_name\)\)\s*\.setContentText\(ctx\.getString\(R\.string\.notify_public\)\)/.test(nb) && /\.setVisibility\(Notification\.VISIBILITY_PRIVATE\)\s*\.setPublicVersion\(shown\)/.test(nb)
    && strings.includes('<string name="app_name">Sigelo</string>') && strings.includes('<string name="notify_public">New message</string>') && /<string name="notify_channel">[^<]+<\/string>/.test(strings),
    'notify: private on the lock screen, its public version "Sigelo" / "New message" (no name)');
  ok(/PendingIntent\.getActivity\(ctx, tag\.hashCode\(\), open, PendingIntent\.FLAG_IMMUTABLE \| PendingIntent\.FLAG_UPDATE_CURRENT\)/.test(nb)
    && !/FLAG_MUTABLE|getBroadcast|getService/.test(code(jbl))
    && /new Intent\(ctx, MainActivity\.class\)\.setAction\(OPEN\)\.setData\(Uri\.fromParts\("sigelo", tag, null\)\)\.putExtra\(EXTRA_OPEN, tag\)\.putExtra\(EXTRA_OPEN_KEY, openKey\(ctx\)\)\s*\.addFlags\(Intent\.FLAG_ACTIVITY_SINGLE_TOP \| Intent\.FLAG_ACTIVITY_CLEAR_TOP\)/.test(nb)
    && /\.setAutoCancel\(true\)/.test(nb) && /\.setCategory\(Notification\.CATEGORY_MESSAGE\)/.test(nb) && /nm\.notify\(tag, tag\.hashCode\(\), n\);/.test(nb) && /nm\.cancel\(tag, tag\.hashCode\(\)\);/.test(nb),
    'notify: the tap an immutable PendingIntent to MainActivity (explicit, action io.sigelo.app.OPEN, the tag, the tag as its data too: two tags of one hashCode stay two PendingIntents), auto-cancelled, category message, the tag its tag and id');
  ok(tagJ && A?.TAG ? tagJ === A.TAG.source : tagJ === '^(chat|group|pay):[A-Za-z0-9:._-]{1,200}(#[a-z2-7]{6})?$', `notify: the same tag pattern both sides (${tagJ})`);
  ok(/if \(!\(t instanceof String\) \|\| !TAG\.matcher\(\(String\) t\)\.matches\(\)\) \{\s*fail\(to, id, "notify",/.test(nb) && nb.indexOf('TAG.matcher') < nb.indexOf('nm.cancel') && nb.indexOf('notificationsAllowed(ctx)') > 0 && nb.indexOf('notificationsAllowed(ctx)') < nb.indexOf('nm.notify')
    && /fail\(to, id, "notify_permission",/.test(nb) && /void opened\(String tag\) \{\s*if \(tag == null \|\| !TAG\.matcher\(tag\)\.matches\(\)\) return;/.test(jbl) && /private static final int NOTE_MAX = 100;/.test(jbl),
    'notify: the tag checked before a notification or its removal, title and text 1 to 100 characters, refused notify_permission when not allowed; a tapped tag checked again');
  // A wake the page cannot tell is its active profile's: it asks the shell for the same "New activity" (notify {wake: true}).
  ok(/if \(m\.optBoolean\("wake", false\)\) \{\s*if \(UnifiedPush\.newActivity\(ctx\)\) post\(to, ok\(id\)\);\s*else fail\(to, id, "notify_permission",/.test(nb)
    && /static boolean newActivity\(Context c, boolean message\) \{[\s\S]*?if \(!allowed\) return false;[\s\S]*?\.setContentText\(c\.getString\(message \? R\.string\.notify_public : R\.string\.push_wake\)\)[\s\S]*?return true;\s*\}/.test(java['UnifiedPush.java'])
    && /if \(b\.wake\(w\)\) return;\s*\}\s*NotifyCheck\.wakeTo\(c, b == null \? "none" : "frozen"\);\s*shown\(c, w\);/.test(java['UnifiedPush.java']),
    'notify {wake: true}: the push wake\'s one "New activity" (UnifiedPush.newActivity, as with no page), refused notify_permission when not allowed');
  {
    // "New activity" tapped (2026-12-04): the tag chat:newest (no sender: the wake has none), the page opens the newest unread chat.
    const na = /static boolean newActivity\(Context c, boolean message\) \{([\s\S]*?)\n    \}\n/.exec(java['UnifiedPush.java'])?.[1] ?? '';
    ok(/NEWEST = "chat:newest";/.test(java['UnifiedPush.java']) && new RegExp(tagJ).test('chat:newest')
      && /new Intent\(c, MainActivity\.class\)\.setAction\(SigeloBridge\.OPEN\)\.putExtra\(SigeloBridge\.EXTRA_OPEN, NEWEST\)\.putExtra\(SigeloBridge\.EXTRA_OPEN_KEY, SigeloBridge\.openKey\(c\)\)\s*\.addFlags\(Intent\.FLAG_ACTIVITY_SINGLE_TOP \| Intent\.FLAG_ACTIVITY_CLEAR_TOP\)/.test(na)
      && /PendingIntent\.getActivity\(c, WAKE_TAG\.hashCode\(\), open, PendingIntent\.FLAG_IMMUTABLE \| PendingIntent\.FLAG_UPDATE_CURRENT\)/.test(na),
      '"New activity" tapped: the open event with the tag chat:newest (an immutable tap, as a message\'s), which the page resolves to the newest unread chat');
  }
  // The messages channel: a new id at high importance (shown over another app); the first one, "messages", left as its user set it.
  {
    const up = code(java['UnifiedPush.java']), all = Object.values(java).map(code).join('\n');
    const made = (all.match(/R\.string\.notify_channel/g) ?? []).length;
    ok(/static final String CHANNEL = "messages_high",/.test(jbl) && /static String channel\(Context c\) \{\s*NotificationManager nm = c\.getSystemService\(NotificationManager\.class\);\s*if \(nm != null && nm\.getNotificationChannel\(CHANNEL\) == null\) \{\s*nm\.createNotificationChannel\(new NotificationChannel\(CHANNEL, c\.getString\(R\.string\.notify_channel\), NotificationManager\.IMPORTANCE_HIGH\)\);/.test(jbl)
      && /channel\(ctx\);/.test(nb) && /new Notification\.Builder\(c, SigeloBridge\.channel\(c\)\)/.test(up) && /\.setCategory\(Notification\.CATEGORY_MESSAGE\)/.test(up)
      && made === 1
      && !/"messages"/.test(all) && !/new NotificationChannel\([^;]*IMPORTANCE_DEFAULT/.test(all) && !/deleteNotificationChannel/.test(all),
      `notify: messages and the "New activity" wake on channel "messages_high" (importance high, category message), made in one place, once (a user's own setting kept); "messages" never made again nor deleted`);
  }
  ok(/requestPermissions\(new String\[\] \{POST_NOTIFICATIONS\}, REQ_NOTIFY\)/.test(ma) && /if \(req == REQ_NOTIFY\) \{/.test(ma) && /if \(req != REQ_CAMERA\) \{\s*super\.onRequestPermissionsResult/.test(ma) && /Build\.VERSION\.SDK_INT < 33 \|\| checkSelfPermission\(POST_NOTIFICATIONS\)/.test(ma),
    'notify: POST_NOTIFICATIONS asked when the page asks (Android 13+), its own request code; the camera\'s path as before');
  ok(/protected void onNewIntent\(Intent i\) \{\s*super\.onNewIntent\(i\);\s*if \(sane\(i\) == null\) return;[^\n]*\n\s*HeldShare held = HeldShare\.take\(this, i, null\);[^\n]*\n\s*setIntent\(i\);\s*opened\(i\);/.test(ma) && /if \(saved == null\) opened\(getIntent\(\)\);/.test(ma) && /SigeloBridge\.OPEN\.equals\(i\.getAction\(\)\)/.test(ma)
    && /if \(port != null\) postOpen\(port, tag\);\s*else pendingOpen = tag;/.test(jbl) && /if \(pendingOpen != null\) \{\s*String tag = pendingOpen;\s*pendingOpen = null;\s*postOpen\(mine, tag\);/.test(jbl) && /put\("ev", "open"\)\.put\("tag", tag\)/.test(jbl)
    && /if \(typeof m\?\.ev === 'string'\) \{[\s\S]{0,400}?return;\n\s*\}\n\s*const w = waiting\.get\(m\?\.id\);/.test(pa),
    'open event: a tap (onNewIntent, or the start\'s intent) posts {ev:"open", tag}, kept until the page\'s port is open and posted once; the page routes ev messages to their listeners, never to a request waiting');
  {
    const op = /private void opened\(Intent i\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
    ok(/SigeloBridge\.OPEN\.equals\(i\.getAction\(\)\)[\s\S]*?if \(\(i\.getFlags\(\) & Intent\.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY\) != 0\) return;[\s\S]*?getStringExtra\(SigeloBridge\.EXTRA_OPEN\)[\s\S]*?bridge\.opened\(tag\);/.test(op)
      && /\(i\.getFlags\(\) & Intent\.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY\) == 0\) \{\s*opened\(i\);/.test(ma),
      'open event: a task a tap started, opened again from the recent apps, does not open that old chat again (FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY, as a share)');
  }
}
{
  // Share into sigelo (0.1.20): ACTION_SEND at a start or onNewIntent to the bridge; a file another app's content URI only (never
  // file://, never this app's own authorities: it would send the app's private files); one held, the latest wins; told to every new port.
  const bf = java['BigFiles.java'];
  ok(/setIntent\(i\);\s*opened\(i\);\s*shared\(i, held\);/.test(ma) && /if \(saved == null\) shared\(getIntent\(\), held\);/.test(ma) && /Intent\.ACTION_SEND\.equals\(i\.getAction\(\)\)/.test(ma)
    && /FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY\) != 0\) return;/.test(ma) && !/ACTION_SEND_MULTIPLE/.test(code(ma) + code(jbl)),
    'share: ACTION_SEND handed to the bridge at a start (not a restart, not from the recent apps) and onNewIntent; SEND_MULTIPLE nowhere');
  // The busy card's Try again (ui.js busyCard, UX review 5) reloads the page: the bridge tells a share it still holds to the new
  // page (shareEv posted to each new port), so "The photo waits here" holds; the reload is the bridge's.
  { const ui = read(REPO, 'apps', 'agent', 'ui.js');
    ok(/if \(shareEv != null\) \{\s*post\(mine, shareEv\);/.test(jbl) && /function busyCard\(\{ cancel, waits \} = \{\}\) \{[\s\S]{0,200}?LOCAL\?\.reload/.test(ui) && /case "reload":/.test(jbl)
      && ui.includes("'Still connecting…'") && !/'Loading…'/.test(ui.slice(ui.indexOf("screen('share-to'"), ui.indexOf('LOCAL?.shared?.on?.('))),
      'share, busy: Try again reloads the page (the bridge\'s reload) and the held share is told to the new page; Share to… says "Still connecting…", never "Loading…"'); }
  // UX review 10 (the page the app ships): no question in the middle of a send; how files go is Settings → Privacy's, per
  // person under More; Tor offered only where a tor daemon answers (never on the phone); the Files screen names no address.
  { const ui = read(REPO, 'apps', 'agent', 'ui.js');
    ok(!ui.includes('Direct with') && !ui.includes('Allow direct') && ui.includes("screen('set-privacy'") && /const routeChoices = \(tor\) => \[/.test(ui) && /tor \? \['tor'/.test(ui)
      && ui.includes("'POST', '/api/transfers/direct', { contact: did, route:") && !ui.includes('No tor daemon found'),
      'UX review 10: no mid-send network question; Settings → Privacy holds how files go (Tor only with a daemon), a person\'s own route on their page'); }
  // UX review 11: a person's Chat settings, the rarely used under one folded More (a long scroll on a small screen, trimmed).
  { const ui = read(REPO, 'apps', 'agent', 'ui.js'), page_ = ui.slice(ui.indexOf("screen('chat-info'"), ui.indexOf('// ---- A hosted agent\'s settings'));
    const more = page_.slice(page_.indexOf("'data-chat-more'"), page_.indexOf("more.addEventListener('toggle'"));
    ok(more.length > 0 && ["radios(t('This is')", 'autoBox(c)', "title: t('How files go')", "toggle(t('Sees when I\\'m online')", "title: t('Clear this chat')", "title: t('Delete this chat')", "btn(t('Forget {name}…', { name: c.name })"].every((x) => more.includes(x)) && !more.includes('blockRow(c)') && page_.includes('blockRow(c)')
      && page_.indexOf('notifRow(c, did)') > page_.indexOf("'data-chat-more'") && !more.includes('notifRow'),
      'UX review 11: Chat settings for a person: This is, Their files, How files go, online, Clear, Delete, Forget under More; Notifications and Block on top'); }
  // UX review 12: the chip on every tab root is the name only; the hint about switching only with two profiles or more.
  { const ui = read(REPO, 'apps', 'agent', 'ui.js'), fill = ui.slice(ui.indexOf('function fillChip()'), ui.indexOf('const TABS = '));
    ok(fill.includes("h('b', null, profileName())") && !fill.includes('wordsLine') && /PROFILES && \(S\.profiles\?\.profiles\?\.length \?\? 0\) >= 2 && CR\.others && prefs\.get\('hint-switch'\)/.test(ui),
      'UX review 12: the profile chip shows the name only; the switch hint only with two profiles or more'); }
  // Item 14: a code block's Copy goes the app's one copy path (copy() → toClipboard(): the page's clipboard, refused the shell's
  // copy op, else execCommand; none: the Select text screen), its text as is.
  { const ui = read(REPO, 'apps', 'agent', 'ui.js'), css = read(REPO, 'apps', 'agent', 'ui.css');
    ok(/class: 'copycode'[^\n]*return copy\(safeText\(body\)\);/.test(ui) && /async function toClipboard\(text\) \{\s*const tx = String\(text\);\s*try \{ await navigator\.clipboard\.writeText\(tx\); return true; \} catch \{\}\s*if \(typeof SYS\?\.copy === 'function'\)/.test(ui) && /const SYS = LOCAL \?\? DESK;/.test(ui)
      && /async function copy\(text, btn\) \{\s*if \(await toClipboard\(text\)\) toast\(t\('Copied'\)\);/.test(ui)
      && /\.msg \.codeblock \{[^}]*border: 1px solid var\(--border\)/.test(css) && !/\(\?<[!=]/.test(ui),
      'item 14: a code block bordered, its Copy through copy() (the clipboard, else the shell\'s copy op) with its text exactly; no lookbehind for older WebViews'); }
  // Copy on a message (the WebView refused navigator.clipboard): the copy op, plain text under its own label (clip-copy's
  // emptying of the stagenet words never takes it), no sensitive flag, at most SHARE_OUT_MAX.
  { const cp = /case "copy": \{([\s\S]*?)\n            \}\n/.exec(jbl)?.[1] ?? '';
    ok(ops.includes('copy') && /ClipData\.newPlainText\(COPY_LABEL, text\)/.test(cp) && !/IS_SENSITIVE|postDelayed|clearPrimaryClip/.test(cp) && /text\.length\(\) > SHARE_OUT_MAX/.test(cp)
      && /COPY_LABEL = "sigelo";/.test(jbl) && /async copy\(text\) \{/.test(pa),
      'copy: a message\'s text on the clipboard, plain, its own label, not sensitive, never emptied; at most SHARE_OUT_MAX'); }
  // One page per process (2026-12-02: a share opened a second page, refused busy by the identity's lock, "Loading…" forever):
  // a second MainActivity hands its intent to the running one, brings that task to the front and finishes before any WebView.
  const oc = /protected void onCreate\(Bundle saved\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
  const od = /protected void onDestroy\(\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
  ok(/private static WeakReference<MainActivity> running = new WeakReference<>\(null\);/.test(ma)
    && /MainActivity other = running\.get\(\);\s*boolean second = other != null && other != this && !other\.isFinishing\(\) && !other\.isDestroyed\(\);/.test(oc)
    && /if \(second\) \{\s*handedOver = true;\s*other\.handOver\(getIntent\(\), held\);\s*if \(held == null\) finish\(\);\s*return;\s*\}\s*running = new WeakReference<>\(this\);/.test(oc)
    && oc.indexOf('other.handOver') >= 0 && oc.indexOf('other.handOver') < oc.indexOf('new WebView(this)')
    && /private void handOver\(Intent i, HeldShare held\) \{[\s\S]*?opened\(i\);\s*shared\(i, held\);[\s\S]*?getAppTasks\(\)[\s\S]*?if \(id == getTaskId\(\)\) \{\s*t\.moveToFront\(\);/.test(ma)
    && ['onStart', 'onResume'].every((f) => new RegExp(`protected void ${f}\\(\\) \\{\\s*super\\.${f}\\(\\);\\s*if \\(handedOver\\) return;`).test(ma)) && /protected void onPause\(\) \{\s*if \(handedOver\) \{\s*super\.onPause\(\);\s*return;/.test(ma)
    && /^\s*if \(handedOver\) \{\s*super\.onDestroy\(\);\s*return;\s*\}\s*if \(running\.get\(\) == this\) running = new WeakReference<>\(null\);\s*if \(isFinishing\(\)\) StayConnected\.follow\(this, false\);/.test(od)
    && /android:launchMode="singleTask"/.test(read(MAIN, 'AndroidManifest.xml')),
    'share: one page per process: a second MainActivity (a share started beside the running one) hands its intent and its file\'s copy over (open, share), brings the running task to the front and finishes before a WebView (once the shared stream is open); no lock, page or Stay connected of its own meanwhile; its onDestroy ends nothing of the running one\'s');
  const hs = java['HeldShare.java'] ?? '';
  // A-2: a crafted intent (an extra of a class this app lacks) ends that intent, never the process: every exported entry
  // reads all extras once in sane() first; the small window's receiver (exported before Android 13) takes our PendingIntents only.
  const up = java['UnifiedPush.java'] ?? '';
  ok(/static Intent sane\(Intent i\) \{\s*if \(i == null\) return null;\s*try \{\s*Bundle b = i\.getExtras\(\);\s*if \(b != null\) for \(String k : b\.keySet\(\)\) b\.get\(k\);\s*return i;\s*\} catch \(RuntimeException e\) \{\s*return null;/.test(ma)
    && /super\.onCreate\(saved\);\s*\/\/[^\n]*\n\s*if \(sane\(getIntent\(\)\) == null\) setIntent\(new Intent\(Intent\.ACTION_MAIN\)\);\s*MainActivity other = running\.get\(\);/.test(ma)
    && /protected void onNewIntent\(Intent i\) \{\s*super\.onNewIntent\(i\);\s*if \(sane\(i\) == null\) return;/.test(ma)
    && /public void onReceive\(Context c, Intent i\) \{\s*\/\/[^\n]*\n\s*if \(MainActivity\.sane\(i\) == null\) return;\s*String action = i\.getAction\(\), token = i\.getStringExtra\("token"\);/.test(up)
    && /if \(sane\(i\) == null \|\| !PIP_KEY\.equals\(i\.getStringExtra\(EXTRA_PIP_KEY\)\)\) return;/.test(ma) && /putExtra\(EXTRA_PIP_KEY, PIP_KEY\)/.test(ma)
    && /PIP_KEY = java\.util\.UUID\.randomUUID\(\)\.toString\(\);/.test(ma),
    'intents: every exported entry (the activity\'s start and new intent, the push receiver) reads all extras once first and drops an intent that does not read; the small window\'s Play and Pause need this process\'s key');
  // A-5: content://0@io.sigelo.app.photos/… (the resolver drops the user id) refused: any "@", case aside
  ok(/if \(!"content"\.equals\(u\.getScheme\(\)\) \|\| a == null \|\| a\.isEmpty\(\) \|\| a\.indexOf\('@'\) >= 0\) return false;/.test(hs)
    && /return !l\.equals\(PhotoProvider\.AUTHORITY\.toLowerCase\(java\.util\.Locale\.ROOT\)\) && !l\.equals\(p\) && !l\.startsWith\(p \+ "\."\);/.test(hs)
    && /if \(!foreign\(app, u\)\) \{\s*h\.finish\(-1, "share", NOT_OURS\);/.test(hs) && /if \(seq != shareSeq\) \{\s*if \(file != null\) file\.drop\(\);\s*return;/.test(jbl)
    && /if \(shareEv != null\) \{\s*post\(mine, shareEv\);/.test(jbl) && /static final int SHARE_TEXT_MAX = 100_000;/.test(jbl) && /TEXT_MAX = 100_000/.test(read(REPO, 'apps', 'contact', 'page.mjs'))
    && /JSONObject held\(String profile, HeldShare h\)[\s\S]*?File from = h\.claim\(\);[\s\S]*?keepDoc\(profile, doc, "f:" \+ file\);\s*return describe\(profile, doc, "f:" \+ file\);/.test(bf)
    && /case "share-take":\s*shareTake\(to, id, m\);/.test(jbl) && /if \(text == null && f == null\) \{\s*fail\(to, id, "share", "nothing shared"\);/.test(jbl),
    'share: a file only another app\'s content URI (file:// and the app\'s own authorities refused, with a user id or in other case too), the latest share wins, told again to each new page; a text at most the page\'s TEXT_MAX; share-take makes the copy a doc of the profile named (as big-pick), refused "share" when nothing is held');
  // 0.1.22/0.1.23 ("The grant to read it is gone (pick it again)", then "Nothing shared"): the read grant Android attaches to a
  // shared URI ends with the activity that received it (a second instance hands over and finishes). The URI is read only
  // inside HeldShare (take, then its copy thread), started first thing where the intent arrives (MainActivity's onCreate and
  // onNewIntent), the intent emptied of it at once; nothing else in the app reads EXTRA_STREAM, and the page reads the copy.
  {
    const takes = [...code(ma).matchAll(/HeldShare\.take\(/g)].length, cOnly = (t) => code(t);
    const onc = /protected void onCreate\(Bundle saved\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '', oni = /protected void onNewIntent\(Intent i\) \{([\s\S]*?)\n    \}\n/.exec(ma)?.[1] ?? '';
    // share-out (BigFiles.shareIntent) puts a URI of ours into an outgoing intent: a write, never a read of one given.
    const others = Object.entries(java).filter(([n]) => n !== 'HeldShare.java').map(([, t]) => cOnly(t)).join('\n').replace('.putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)', '');
    const takeFn = /static HeldShare take\(Activity a, Intent i, Runnable opened\) \{([\s\S]*?)\n    \}\n/.exec(hs)?.[1] ?? '';
    const copyFn = /private void copy\(Context app, Uri u, String given, Handler main, Runnable opened\) \{([\s\S]*?)\n    \}\n/.exec(hs)?.[1] ?? '';
    const hc = cOnly(hs), fnOf = (sig) => { const i = hc.indexOf(sig), j = hc.indexOf('\n    }\n', i); return i < 0 || j < 0 ? null : hc.slice(i, j); };
    const tc = fnOf('static HeldShare take('), cc = fnOf('private void copy('), rest = tc && cc ? hc.replace(tc, '').replace(cc, '') : 'getContentResolver';
    ok(takes === 2 && /Runnable whenOpen = null;\s*if \(second\) whenOpen = this::finish;\s*HeldShare held = saved == null \? HeldShare\.take\(this, getIntent\(\), whenOpen\) : null;/.test(onc)
      && onc.indexOf('HeldShare.take(') < onc.indexOf('other.handOver') && onc.indexOf('HeldShare.take(') < onc.indexOf('new WebView(this)')
      && /^\s*super\.onNewIntent\(i\);\s*if \(sane\(i\) == null\) return;[^\n]*\n\s*HeldShare held = HeldShare\.take\(this, i, null\);/.test(oni)
      && !/EXTRA_STREAM|openFileDescriptor\(u|openInputStream\(|getParcelableExtra\(Intent\.EXTRA_STREAM/.test(others) && !/"u:" \+ u\b|shareUri/.test(others)
      && /i\.removeExtra\(Intent\.EXTRA_STREAM\);\s*i\.setClipData\(null\);/.test(takeFn) && takeFn.indexOf('removeExtra') < takeFn.indexOf('COPY.execute')
      && /cr\.openFileDescriptor\(u, "r"\)/.test(copyFn) && /finally \{\s*if \(opened != null\) main\.post\(opened\);/.test(copyFn)
      && !/getContentResolver|openFileDescriptor|EXTRA_STREAM|\.query\(/.test(rest),
      'share: the shared URI is read only where its intent arrives (HeldShare.take from MainActivity\'s onCreate, before the hand-over and any WebView, and onNewIntent; the copy thread it starts), the intent emptied of it at once; nothing else reads EXTRA_STREAM or the URI; a second instance finishes once the stream is open');
    ok(/static final long MAX = 16L << 30;/.test(hs) && /if \(said > MAX\) \{\s*finish\(-1, "share", TOO_LARGE\);/.test(hs) && /if \(got > MAX\) \{\s*why = TOO_LARGE;/.test(hs) && /getUsableSpace\(\) < said \+ SPARE/.test(hs)
      && /"this file is too large to share into Sigelo \(at most 16 GiB\)"/.test(hs) && /new File\(c\.getCacheDir\(\), "share"\)/.test(hs) && !/getExternal|Environment\.|MediaStore/.test(hs)
      && /private void dropShare\(\) \{\s*if \(shareFile != null\) shareFile\.drop\(\);/.test(jbl) && /case "share-drop":\s*dropShare\(\);/.test(jbl) && /if \(shareFile != null && shareFile != file\) shareFile\.drop\(\);/.test(jbl)
      && /if \(saved == null\) HeldShare\.sweep\(this\);/.test(ma) && /File from = h\.claim\(\);\s*String doc = newToken\(\), file = doc \+ h\.ext\(\);\s*File to = new File\(photos\(activity\), file\);/.test(bf),
      'share: the copy in the app\'s cache only (cache/share, then beside the photos once taken); at most 16 GiB and never closer than SPARE to a full phone, refused with a plain sentence; deleted on Cancel, on a later share, and stale ones at a start');
  }
}
{
  // Stay connected (StayConnected.java): the process kept, not a socket of its own; no wake lock, no exact alarm, no boot start.
  const sc = java['StayConnected.java'], scc = code(sc), strings = read(MAIN, 'res', 'values', 'strings.xml');
  ok(/startForeground\(NOTE, n, ServiceInfo\.FOREGROUND_SERVICE_TYPE_SPECIAL_USE\); else startForeground\(NOTE, n\);/.test(sc) && /return START_NOT_STICKY;/.test(sc)
    && !/WakeLock|newWakeLock|setExact|setAlarmClock|SCHEDULE_EXACT_ALARM|BOOT_COMPLETED|Socket/.test(scc),
    'stay: startForeground with type specialUse (Android 14+), not sticky; no wake lock, no exact alarm, no boot start, no socket of its own');
  ok(/am\.setAndAllowWhileIdle\(AlarmManager\.ELAPSED_REALTIME_WAKEUP, SystemClock\.elapsedRealtime\(\) \+ NUDGE_MS, alarm\(\)\)/.test(sc) && /NUDGE_MS = 15 \* 60_000L;/.test(sc) && /am\.cancel\(alarm\(\)\);/.test(sc)
    && /PendingIntent\.getService\(this, 0, new Intent\(this, StayConnected\.class\)\.setAction\(NUDGE\), PendingIntent\.FLAG_IMMUTABLE/.test(sc)
    && /ACTION_DEVICE_IDLE_MODE_CHANGED/.test(sc) && /!pm\.isDeviceIdleMode\(\)\) nudge\(true\);/.test(sc) && /NUDGE\.equals\(i\.getAction\(\)\)\) nudge\(false\);/.test(sc) && /unregisterReceiver\(idle\);/.test(sc),
    'stay: an inexact alarm every 15 minutes (setAndAllowWhileIdle, immutable, explicit), cancelled at the end; the end of Doze nudges too, with a probe of a session believed up');
  ok(/NotificationManager\.IMPORTANCE_LOW\)/.test(sc) && /\.setContentTitle\(getString\(R\.string\.stay_title\)\)/.test(sc) && !/setContentText|addAction|setStyle/.test(scc)
    && strings.includes('<string name="stay_title">Sigelo · connected</string>') && /PendingIntent\.getActivity\(this, 0, open, PendingIntent\.FLAG_IMMUTABLE/.test(sc) && /\.setOngoing\(true\)/.test(sc),
    'stay: the notification "sigelo · connected", low importance, no text, no action; a tap opens the app (immutable)');
  ok(/prefs\(c\)\.getBoolean\(ON, false\)/.test(sc) && /if \(m\.has\(k\) && !\(m\.opt\(k\) instanceof Boolean\)\) throw new SigeloBridge\.Refused\("stay",/.test(sc)
    && /!open\(a, new Intent\(Settings\.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri\.parse\("package:" \+ a\.getPackageName\(\)\)\)\)\) \{\s*open\(a, new Intent\(Settings\.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS\)\);/.test(sc)
    && /if \(!blocked\(a\)\) \{[\s\S]{0,120}?a\.askNotifications\(/.test(sc) && /&& !a\.shouldShowRequestPermissionRationale\(POST_NOTIFICATIONS\);/.test(sc) && /Settings\.ACTION_APP_NOTIFICATION_SETTINGS/.test(sc),
    'stay: the switch off by default (Built in push keeps the process now), booleans only (refused "stay"); a refusal never final: the battery prompt at each tap, POST_NOTIFICATIONS while Android shows it, then the app\'s settings page');
  ok(/StayConnected\.follow\(this, StayConnected\.on\(this\)\);\s*super\.onPause\(\);/.test(ma) && /if \(isFinishing\(\)\) StayConnected\.follow\(this, false\);/.test(ma)
    && /if \(StayConnected\.on\(this\) \|\| UnifiedPush\.BUILTIN\.equals\(UnifiedPush\.mode\(this\)\)\) moveTaskToBack\(true\);\s*else super\.onBackPressed\(\);/.test(ma) && !/StayConnected/.test(code(ma).replace(/[\s\S]*?protected void onCreate/, '').split('onBackPressed')[0]),
    'stay: started as the app leaves the screen (onPause), stopped when it finishes; Back on the first screen minimises while it or Built in push is on (the page and its connection kept)');
  // Makers that stop apps beyond Android's rules: Build.MANUFACTURER lowercased and trimmed; their pages only from MAKER_PAGES,
  // each opened only once resolveActivity finds it exported here, else the app's own info page; the web's MAKERS the same makers.
  const pairs = [...sc.matchAll(/\{"([\w.]+)", "([\w.]+)"\}/g)].map((x) => `${x[1]}/${x[2]}`);
  const makersJava = [...(sc.match(/static String maker\(\) \{[\s\S]*?\n {4}\}/)?.[0] ?? '').matchAll(/case "(\w+)":/g)].map((x) => x[1]).sort();
  const pa = read(REPO, 'apps', 'web', 'platform-android.mjs'), makersWeb = JSON.parse((pa.match(/export const MAKERS = Object\.freeze\((\[[^\]]*\])\)/)?.[1] ?? '[]').replace(/'/g, '"'));
  ok(pairs.length > 0 && pairs.every((x) => MAKER_PAGES.includes(x)) && MAKER_PAGES.every((x) => pairs.includes(x))
    && /Build\.MANUFACTURER\.trim\(\)\.toLowerCase\(Locale\.ROOT\)/.test(sc) && /ResolveInfo r = pm\.resolveActivity\(i, 0\);\s*if \(r != null && r\.activityInfo != null && r\.activityInfo\.exported\) return i;/.test(sc)
    && /Intent own = makerPage\(a, mk\);\s*if \(own != null\) \{\s*try \{\s*a\.startActivity\(own\);/.test(sc) && (sc.match(/setComponent\(/g) ?? []).length === 1
    && /open\(a, new Intent\(Settings\.ACTION_APPLICATION_DETAILS_SETTINGS, Uri\.fromParts\("package", a\.getPackageName\(\), null\)\)\);/.test(sc)
    && makersJava.join() === 'honor,huawei,oneplus,oppo,poco,realme,redmi,samsung,vivo,xiaomi' && makersWeb.join() === 'samsung,xiaomi,huawei,honor,oppo,oneplus,realme,vivo'
    && /put\("maker", mk\)\.put\("makerOwn",/.test(sc) && /putBoolean\(MAKER_DONE, m\.getBoolean\("makerDone"\)\)/.test(sc),
    `stay: the maker hint: Build.MANUFACTURER lowercased; its pages in the allowlist only (${pairs.filter((x) => !MAKER_PAGES.includes(x)).join(' ') || 'all listed'}), each guarded by resolveActivity (exported), else the app's info page; Done kept; the web's MAKERS the same`);
  ok(/StayConnected\.page = this;/.test(jbl) && /if \(StayConnected\.page == this\) StayConnected\.page = null;/.test(jbl) && /put\("ev", "nudge"\)/.test(jbl) && /case "stay":\s*try \{\s*StayConnected\.op\(activity, m,/.test(jbl),
    'stay: the bridge answers "stay" through StayConnected.op and posts {ev:"nudge"} to the page; registered while open');
  // Relay data while the phone sleeps (2026-12-05): a timed partial wake lock per read of more than a ping, so the page opens the
  // message and posts its notification under Doze; never counted, never held open, released with the bridge; no exact alarm.
  const jc = code(jbl);
  ok(/RELAY_WAKE_MS = 10_000L;/.test(jbl) && /RELAY_WAKE_MIN = 32;/.test(jbl) && /if \(n > RELAY_WAKE_MIN\) holdForData\(\);/.test(jbl)
    && /private synchronized void holdForData\(\)/.test(jbl) && /newWakeLock\(PowerManager\.PARTIAL_WAKE_LOCK, "sigelo:relay"\)/.test(jbl) && /w\.setReferenceCounted\(false\);/.test(jbl) && /w\.acquire\(RELAY_WAKE_MS\);/.test(jbl)
    && !/\.acquire\(\)/.test(jc) && (jbl.match(/newWakeLock\(/g) ?? []).length === 1 && /void close\(\) \{\s*synchronized \(this\) \{\s*if \(relayLock != null && relayLock\.isHeld\(\)\) relayLock\.release\(\);\s*relayLock = null;/.test(jbl) && !/setExact|setAlarmClock|FULL_WAKE_LOCK|SCREEN_BRIGHT/.test(jc),
    'bridge: relay data of more than a ping (32 bytes) holds a 10 s partial wake lock, timed and not counted, so a message is opened and told under Doze; one lock, released with the bridge; no bare acquire, no exact alarm');
  // The lifecycle contract (README "The page's lifecycle"): onResume resumes the WebView, then tells the page {ev:"foreground",
  // on:true}; onPause tells it on:false first, then pauses the WebView (not in the small window); each new port hears it at once.
  ok(/if \(web != null\) web\.onResume\(\);\s*if \(bridge != null\) bridge\.foreground\(true\);/.test(ma)
    && /if \(bridge != null\) bridge\.foreground\(false\);\s*if \(web != null && !isInPictureInPictureMode\(\)\) web\.onPause\(\);/.test(ma)
    && /void foreground\(boolean on\) \{\s*front = on;\s*if \(port != null\) postFront\(port\);\s*\}/.test(jbl) && /put\("ev", "foreground"\)\.put\("on", front\)/.test(jbl)
    && /web\.postWebMessage\(new WebMessage\(PORT_MESSAGE[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*postFront\(mine\);/.test(jbl)
    && /m\.ev === 'foreground'/.test(pa) && /foreground: \(\) => front,/.test(read(REPO, 'apps', 'web', 'boot.mjs'))
    && /const pageSeen = \(\) => !globalThis\.document\?\.hidden && LOCAL\?\.foreground\?\.\(\) !== false && !L\.locked && !CO\.on;/.test(read(REPO, 'apps', 'agent', 'ui.js')),
    'lifecycle: onResume → web.onResume() then {ev:"foreground", on:true}; onPause → on:false then web.onPause() (not in picture in picture); a new page hears the state at once; the page counts as seen only when visible, in front, unlocked and not the call alone');
  // A session the page believes up may be dead without a word: the end of Doze and a new default network nudge with a probe,
  // a push wake probes and dials at once; every wake (Built in's stream, the push app's broadcast) holds the CPU 30 s first.
  {
    const u = java['UnifiedPush.java'], pcj = java['PushClient.java'], boot = read(REPO, 'apps', 'web', 'boot.mjs');
    ok(/void nudge\(boolean probe\) \{[\s\S]*?post\(port, probe \? o\.put\("probe", true\) : o\);/.test(jbl)
      && /kick\(\);\s*\/\/[^\n]*\n\s*main\.post\(\(\) -> \{\s*SigeloBridge b = StayConnected\.page;\s*if \(b != null\) b\.nudge\(true\);/.test(pcj)
      && /gate\.notifyAll\(\);\s*\}\s*SigeloBridge b = StayConnected\.page;\s*if \(b != null\) b\.nudge\(true\);/.test(pcj)
      && /static void wake\(Context c, WebPush\.Wake w\) \{\s*hold\(c\);/.test(u) && /static void hold\(Context c\) \{\s*hold\(c, WAKE_LOCK_MS\);\s*\}/.test(u) && /static synchronized void hold\(Context c, long ms\) \{[\s\S]*?newWakeLock\(PowerManager\.PARTIAL_WAKE_LOCK, "sigelo:push"\);\s*wakeLock\.setReferenceCounted\(false\);\s*\}\s*wakeLock\.acquire\(ms\);/.test(u)
      && !/\.acquire\(\)/.test(code(u)) && (u.match(/newWakeLock\(/g) ?? []).length === 1
      && /wake\?\.\(\{ now: true, probe: true \}\)/.test(boot) && /wake\?\.\(\{ now: true, \.\.\.\(m\?\.probe === true && \{ probe: true \}\) \}\)/.test(boot)
      && /public void onAvailable\(Network n\) \{\s*if \(first\) \{[^}]*\}\s*later\.post\(\(\) -> nudge\(true\)\);/.test(sc) && /cm\.registerDefaultNetworkCallback\(net\);/.test(sc) && /cm\.unregisterNetworkCallback\(net\);/.test(sc),
      'wake: a nudge dials at once past the backoff; the end of Doze and a new default network (Built in push\'s stream and Stay connected alike) nudge the page with a probe; a push wake holds a 30 s partial wake lock (not counted, both push paths) and its carrier probes a session believed up, then dials at once');
  }
  // The receiver's page is nudged too (final audit #11): every nudge of the activity's page also reaches it while it runs.
  {
    const pcj = java['PushClient.java'], rj = java['Receiver.java'] ?? '', rm = read(REPO, 'apps', 'web', 'receiver.mjs');
    ok((pcj.match(/if \(b != null\) b\.nudge\(true\);\s*Receiver\.nudge\(true\);/g) ?? []).length === 2 && /if \(b != null\) b\.nudge\(probe\);\s*Receiver\.nudge\(probe\);/.test(sc)
      && /static void nudge\(boolean probe\) \{\s*if \(state == RUNNING && page != null\) page\.nudge\(probe\);/.test(rj)
      && /raw\.onEvent\(\(m\) => \{ if \(stopped\) return; try \{ carrier\.wake\(\{ now: true, \.\.\.\(m\?\.probe === true && \{ probe: true \}\) \}\); \} catch \{\} \}, 'nudge'\);/.test(rm),
      'wake: the end of Doze, a new default network and Stay connected\'s alarm nudge the receiver\'s page too while it runs; its carrier dials at once (probe: checked)');
  }
  // 2026-12-13 (design/push.md): Chromium freezes a hidden page that plays nothing about a minute after it was hidden (blink
  // PageSchedulerImpl, kStopInBackground, on by default on Android): the port's messages wait with it. A push wake to a page
  // that said it is frozen shows "New activity" at once; to a running one, it must answer (page {woke}) within WAKE_ACK_MS.
  // A wake that brought only a blocked contact's envelope (THREAT-MODEL §2.27): the receiver answers page {woke, blocked} and
  // notifies nothing; the shell takes blocked with woke only and shows no fallback for it.
  {
    const rcv = read(REPO, 'apps', 'web', 'receiver.mjs');
    ok(/boolean blockedOk = !m\.has\("blocked"\) \|\| \(Boolean\.TRUE\.equals\(m\.opt\("blocked"\)\) && m\.has\("woke"\)\);/.test(jbl) && /\|\| !relaysOk \|\| !blockedOk\) \{\s*fail\(to, id, "page",/.test(jbl)
      && /const blocked = wakeGot === 0 && blockedNow\(\) > wakeBlocked;\s*if \(wakeGot === 0 && !blocked && alertsOf\(data\(\)\) !== 'none'\) \{[^\n]*\}\s*wokeSaid\(blocked\);/.test(rcv)
      && /void raw\.page\(\{ woke: true, \.\.\.\(blocked && \{ blocked: true \}\) \}\)/.test(rcv) && /wakeBlocked = blockedNow\(\);/.test(rcv) && /readJson\(files, carrier\.statePath\)\?\.blocked_dropped/.test(rcv),
    'wake from a blocked contact: the receiver sees the carrier\'s blocked_dropped rise and answers page {woke, blocked} with no notification; the shell takes blocked only with woke, and its fallback is cleared by the answer');
  }
  {
    const u = java['UnifiedPush.java'], boot = read(REPO, 'apps', 'web', 'boot.mjs');
    ok(/static final long WAKE_ACK_MS = 5_000L;/.test(jbl) && /this\.wakeUntaken = \(\) -> \{\s*if \(told\.isEmpty\(\)\) return;\s*List<WebPush\.Wake> all = new ArrayList<>\(told\);\s*told\.clear\(\);[\s\S]{0,300}?UnifiedPush\.untaken\(ctx, show\);\s*for \(WebPush\.Wake w : all\) if \(w != show\) UnifiedPush\.answer\(ctx, w\);/.test(jbl)
      && /boolean wake\(WebPush\.Wake w\) \{\s*if \(port == null\) return false;[\s\S]*?post\(port, new JSONObject\(\)\.put\("ev", "wake"\)\);[\s\S]*?if \(frozen\) return false;\s*if \(told\.size\(\) >= TOLD_MAX\) told\.remove\(0\);\s*told\.add\(w\);\s*main\.removeCallbacks\(wakeUntaken\);\s*main\.postDelayed\(wakeUntaken, WAKE_ACK_MS\);\s*return true;/.test(jbl)
      && /case "page":\s*page\(to, id, m\);/.test(jbl) && /if \(f instanceof Boolean\) \{\s*frozen = \(Boolean\) f;[^}]*\}\s*if \(m\.has\("woke"\)\) \{\s*told\.clear\(\);\s*main\.removeCallbacks\(wakeUntaken\);/.test(jbl)
      && /port = mine;\s*frozen = false;/.test(jbl) && /static void untaken\(Context c, WebPush\.Wake w\) \{[^}]*shown\(c\.getApplicationContext\(\), w\);\s*\}/.test(u) && ops.includes('page')
      && /void r\.page\(\{ woke: true \}\)/.test(boot) && /addEventListener\('freeze', \(\) => \{ try \{ void r\.page\(\{ frozen: true \}\)/.test(boot) && /addEventListener\('resume', \(\) => \{ try \{ void r\.page\(\{ frozen: false \}\)/.test(boot)
      && /void r\.page\(\{ woke: true \}\)\.catch\(\(\) => \{\}\); \} catch \{\}\s*resumeCarrier\(\);/.test(boot)
      && /addEventListener\('resume', \(\) => \{ try \{ void r\.page\(\{ frozen: false \}\)\.catch\(\(\) => \{\}\); \} catch \{\} resumeCarrier\(\); \}\);/.test(boot),
      'wake to a frozen page: "New activity" at once (the page told its freeze and resume); to a running page: its answer (page {woke}) within 5 s, else "New activity" all the same; a new page starts unfrozen');
    // Back in front (0.1.26: "Not connected · Timeout: no PUBACK", 30 s and more): the thaw, the activity's onResume
    // ({ev:"foreground", on:true}) and a push wake each check the session at once (carrier.mjs resume: a ping, 3 s); the receiver's
    // push wake alike, and its carrier pings no more than its keepalive asks (visible: never).
    ok(/const resumeCarrier = \(\) => \{ try \{ const c = router\?\.carrier; if \(typeof c\?\.resume === 'function'\) c\.resume\(\);/.test(boot)
      && /front = m\.on === true;[^}]*?(\n[^\n]*){0,3}\s*if \(front\) resumeCarrier\(\);/.test(boot)
      && /typeof carrier\.resume === 'function' \? carrier\.resume\(\)/.test(read(REPO, 'apps', 'web', 'receiver.mjs')) && /woke = true; wakeGot = 0; wakeBlocked = blockedNow\(\); try \{ resume\(\); \}/.test(read(REPO, 'apps', 'web', 'receiver.mjs'))
      && /keep: true, platform, visible: \(\) => false,/.test(read(REPO, 'apps', 'web', 'receiver.mjs')),
      'resume: the thaw, the activity back in front and a push wake check the session at once (a ping, no answer in 3 s: dialled again with no wait); the receiver\'s push wake too, and no liveness pings there');
    // The relay's tag (relay/push.mjs relayTag): a wake's token answered at the relay whose tag it carries only; an untagged one
    // (an older relay) nowhere (design/push.md §7.6); test/WebPushTest.java runs the vectors on a JVM.
    ok(/static byte\[\] relayTag\(String host\) \{[\s\S]*?MessageDigest\.getInstance\("SHA-256"\)\.digest\(\("sigelo-push\/0 relay" \+ host\)\.getBytes\(StandardCharsets\.UTF_8\)\);\s*return Arrays\.copyOf\(d, 4\);/.test(java['WebPush.java'])
      && /return tagged;\s*\}/.test(java['WebPush.java']) && /if \(to\.isEmpty\(\)\) return;/.test(java['UnifiedPush.java']) && /final List<String> to = WebPush\.ackBases\(w\.token, bases\);/.test(java['UnifiedPush.java'])
      && /for \(String base : to\) \{/.test(java['UnifiedPush.java']) && readFileSync(join(HERE, 'test', 'WebPushTest.java'), 'utf8').includes('WebPush.ackBases('),
      'wake answer: the relay tag computed (SHA-256 of "sigelo-push/0 relay" + host, 4 bytes); a tagged token POSTed to /push/ack at its relay only, an untagged one nowhere');
    // Fable #19: a second wake before the answer (the relay's test) replaced the first, whose token went unanswered: each kept,
    // one notification by the most telling kind, every token answered (design/push.md §7.6).
    ok(/private final List<WebPush\.Wake> told = new ArrayList<>\(\);\s*private static final int TOLD_MAX = 8;/.test(jbl)
      && /private static int rank\(char kind\) \{\s*return kind == 'c' \? 2 : kind == 'm' \? 1 : 0;/.test(jbl)
      && /for \(WebPush\.Wake w : all\) if \(rank\(w\.kind\) > rank\(show\.kind\)\) show = w;/.test(jbl) && /static void answer\(Context c, WebPush\.Wake w\) \{/.test(java['UnifiedPush.java']),
      'wake: each wake told and not answered kept (8 at most): one notification (a call, else a message, else the latest), every token answered at /push/ack');
  }
  // Kinds and the answer (2026-12-13, relay/push.mjs): a wake of the second layout says its kind; with no page to take it a
  // call rings through CallService (when this device rings for calls), a message says "New message", the rest "New activity";
  // then its token goes back to the https bases the page named (POST /push/ack), off the main thread, the answer unread.
  {
    const u = java['UnifiedPush.java'], w = java['WebPush.java'];
    ok(/static Wake parse\(byte\[\] p\) \{\s*if \(p == null \|\| p\.length != 32\) return null;\s*if \(Arrays\.equals\(p, WAKE\)\) return new Wake\('o', null\);/.test(w)
      && /if \(p\[18\] != 1 \|\| \(p\[19\] != 'm' && p\[19\] != 'c' && p\[19\] != 'o'\)\) return null;\s*return new Wake\(\(char\) p\[19\], Arrays\.copyOfRange\(p, 20, 32\)\);/.test(w)
      && /if \(w\.kind == 'c' && prefs\(c\)\.getBoolean\(RING, true\)\) CallService\.ring\(c, true, null\);\s*else newActivity\(c, w\.kind == 'm'\);\s*answer\(c, w\);/.test(u)
      && /if \(w\.token == null\) return;/.test(u) && /if \(u\.startsWith\("https:\/\/"\)\) bases\.add\(u\);/.test(u) && /new URL\(base \+ "\/push\/ack"\)/.test(u) && /h\.setInstanceFollowRedirects\(false\);/.test(u)
      && /\}, "sigelo-push-ack"\)\.start\(\);/.test(u) && /static final Pattern RELAY_BASE = Pattern\.compile\("\^https:\/\/\[A-Za-z0-9\.-\]\{1,253\}\(:\[0-9\]\{1,5\}\)\?\$"\);/.test(jbl)
      && /if \(r instanceof Boolean\) prefs\.edit\(\)\.putBoolean\(UnifiedPush\.RING, \(Boolean\) r\)\.apply\(\);/.test(jbl) && /if \(relays != null\) prefs\.edit\(\)\.putString\(UnifiedPush\.RELAYS, relays\.toString\(\)\)\.apply\(\);/.test(jbl),
      'push kinds: the second layout parsed exactly (m, c, o, a 12-byte token; the first layout o, no token); unanswered, a call rings (this device ringing), a message "New message"; its token back to the page\'s https bases off the main thread');
  }
  // Settings → Notifications → Check (NotifyCheck.java, op notify-check): what Android says (permission, the messages channel's
  // importance, sound and vibration, the battery exemption, background restricted), the push paths' notes (Built in running,
  // its last line, the last wake and where it went, the page's freezes), and two tests: an alarm without an exact-alarm
  // permission posting on the messages channel, and the relay's test wake recognised in its window. Nothing leaves the phone.
  {
    const nc = java['NotifyCheck.java'] ?? '', ncc = code(nc), u = java['UnifiedPush.java'], pcj = java['PushClient.java'];
    ok(/case "notify-check":\s*try \{\s*post\(to, NotifyCheck\.op\(activity, m\)\.put\("id", id\)\);/.test(jbl) && ops.includes('notify-check')
      && /if \(m\.has\(k\) && !Boolean\.TRUE\.equals\(m\.opt\(k\)\)\) throw new SigeloBridge\.Refused\("notify-check", k \+ ": true"\);/.test(nc)
      && /am\.setAndAllowWhileIdle\(AlarmManager\.ELAPSED_REALTIME_WAKEUP, SystemClock\.elapsedRealtime\(\) \+ TEST_MS, alarm\(c\)\);/.test(nc) && !/setExact|setAlarmClock|SCHEDULE_EXACT_ALARM|USE_EXACT_ALARM/.test(ncc)
      && /static final long TEST_MS = 30_000L;/.test(nc) && /new Notification\.Builder\(c, SigeloBridge\.channel\(c\)\)/.test(nc) && /!SigeloBridge\.channelOff\(c\)/.test(nc)
      && /\.put\("channel", ch == null \? -1 : ch\.getImportance\(\)\)/.test(nc) && /\.put\("exempt", pm != null && pm\.isIgnoringBatteryOptimizations\(c\.getPackageName\(\)\)\)/.test(nc)
      && /\.put\("restricted", am != null && am\.isBackgroundRestricted\(\)\)/.test(nc) && /\.put\("service", PushClient\.alive\)/.test(nc)
      && !/HttpURLConnection|Socket|URL\(/.test(ncc)
      && /static void wake\(Context c, WebPush\.Wake w\) \{\s*hold\(c\);\s*NotifyCheck\.wake\(c, mode\(c\)\);/.test(u) && /NotifyCheck\.wakeTo\(c, b == null \? "none" : "frozen"\);\s*shown\(c, w\);/.test(u)
      && /NotifyCheck\.wakeTo\(c\.getApplicationContext\(\), "unanswered"\);/.test(u) && /NotifyCheck\.wakeTo\(ctx, receiver \? "receiver" : "page"\);/.test(jbl) && /NotifyCheck\.frozen\(ctx, frozen\);/.test(jbl)
      && /alive = true;/.test(pcj) && /alive = false;/.test(pcj) && /lineAt = System\.currentTimeMillis\(\);/.test(pcj)
      && /if \(due > 0 && now >= due - RELAY_EARLY_MS && now <= due \+ RELAY_WINDOW_MS\) \{/.test(nc) && /static final String TAG = "check";/.test(nc)
      // Audit 2 C2: the relay's test and the receiver's record what show() returned (notifications off: fired, not shown).
      && /boolean shown = show\(c, c\.getString\(R\.string\.check_relay\)\);\s*p\.edit\(\)\.remove\(RELAY_DUE\)\.putLong\(RELAY_FIRED, now\)\.putBoolean\(RELAY_SHOWN, shown\)\.apply\(\);/.test(nc)
      && /\.put\("relayShown", p\.getBoolean\(RELAY_SHOWN, false\)\)/.test(nc) && /boolean shownOk = NotifyCheck\.show\(app, app\.getString\(R\.string\.check_receiver\)\);\s*p\.edit\(\)\.remove\(TEST_DUE\)\.putLong\(TEST_FIRED, now\)\.putBoolean\(TEST_SHOWN, shownOk\)\.apply\(\);/.test(java['Receiver.java'] ?? '')
      && /\.put\("receiverTestShown", p\.getBoolean\(TEST_SHOWN, false\)\)/.test(java['Receiver.java'] ?? '') && /relayShown: yes\(r\.relayShown\)/.test(pa) && /receiverTestShown: r\.receiverTestShown === true/.test(pa),
      'notify-check: Android\'s facts (permission, channel importance, sound, vibration, battery exemption, background restricted), Built in\'s service and last line, the last wake and where it went (page, unanswered, frozen, none), the page\'s freezes; a test notification by an inexact alarm on the messages channel, the relay\'s test wake shown in its window, each test recording whether it showed; no network of its own');
  }
  // The receiver (design/push.md §8, Receiver.java, apps/web/receiver.mjs): a WebView made in the push service's process and never
  // attached to a window (Chromium never freezes it), loading the APK's page in its receiver mode, its bridge limited to
  // RECEIVER_OPS; the handoff driven by the activity's lifecycle and the service's, each wait bounded; the wake routed to it.
  {
    const rj = java['Receiver.java'] ?? '', rc = code(rj), u = java['UnifiedPush.java'], pcj = java['PushClient.java'], rm = read(REPO, 'apps', 'web', 'receiver.mjs');
    const jOps = /static final List<String> RECEIVER_OPS = Collections\.unmodifiableList\(Arrays\.asList\(([^)]*)\)\);/.exec(jbl)?.[1]?.replace(/"/g, '').split(/,\s*/) ?? [];
    const jsOps = A?.RECEIVER_OPS ?? JSON.parse((/export const RECEIVER_OPS = Object\.freeze\((\[[^\]]*\])\)/.exec(pa)?.[1] ?? '[]').replace(/'/g, '"'));
    ok(jOps.length === 10 && jOps.join() === [...jsOps].join() && jOps.every((o) => ops.includes(o)) && !jOps.some((o) => /^big-|^share|^unlock$|^secure$|^lock$|^stay$|^push$|^call$|^mode$|^wiped$|^forget-profile$/.test(o))
      && /if \(receiver && !RECEIVER_OPS\.contains\(op\)\) \{\s*fail\(to, id, "receiver",/.test(jbl) && /if \(activity != null\) StayConnected\.page = this;/.test(jbl)
      && /this\.big = activity == null \? null : new BigFiles\(activity, prefs\);/.test(jbl)
      && /if \(activity == null\) fail\(to, id, "locked",/.test(jbl) && /if \(m\.optBoolean\("ask", false\) && activity == null\) \{/.test(jbl),
      `receiver: its bridge answers RECEIVER_OPS only, the same list both sides (${jOps}); no activity: no big files, no screen lock (a FULL key refused "locked"), no permission ask, never StayConnected.page`);
    ok(/WebView w = new WebView\(app\);/.test(rj) && !/addView|setContentView|WindowManager|TYPE_APPLICATION_OVERLAY/.test(rc) && /s\.setJavaScriptEnabled\(true\);/.test(rj) && /s\.setAllowFileAccess\(false\);/.test(rj)
      && /s\.setMixedContentMode\(WebSettings\.MIXED_CONTENT_NEVER_ALLOW\);/.test(rj) && /w\.addJavascriptInterface\(b\.shell\(\), "SigeloShell"\);/.test(rj) && /w\.loadUrl\(MainActivity\.START \+ "\?receiver=1"\);/.test(rj)
      && /return MainActivity\.asset\(app, r\);/.test(rj) && /public boolean shouldOverrideUrlLoading\(WebView v, WebResourceRequest r\) \{\s*return true;/.test(rj)
      && /if \(page != null\) page\.close\(\);\s*if \(view != null\) view\.destroy\(\);/.test(rj) && /onRenderProcessGone[\s\S]*?gone\("failed"\)/.test(rj) && !/onPause\(\)|pauseTimers/.test(rc)
      && /static WebResourceResponse asset\(Context c, WebResourceRequest r\) \{[\s\S]*?if \(path != null && path\.startsWith\("\/\.big\/"\)\) return refuse\(404, "Not Found"\);/.test(ma),
      'receiver: a WebView never attached to a window (no addView, never paused), JavaScript on, no file access, the APK\'s page only (index.html?receiver=1, no navigation, no big files), destroyed with its bridge; a renderer gone ends it');
    ok(/static final long DELAY_MS = 20_000L;/.test(rj) && /static final long GIVE_MS = 15_000L, TAKE_MS = 5_000L;/.test(rj) && /static final long BOOT_MS = 30_000L, BOOT_HOLD_MS = 5_000L;/.test(rj)
      && /return PushClient\.alive && UnifiedPush\.BUILTIN\.equals\(UnifiedPush\.mode\(c\)\) && prefs\(c\)\.getString\(PROFILE, null\) != null;/.test(rj)
      && /MAIN_THREAD\.postDelayed\(GIVE_OVER, GIVE_MS\);/.test(rj) && /MainActivity\.park\(\);\s*start\("timeout"\);/.test(rj) && /MAIN_THREAD\.postDelayed\(TAKE_OVER, TAKE_MS\);/.test(rj) && /if \(state == TAKING\) gone\("unreleased"\);/.test(rj)
      && /Receiver\.visible\(this\);/.test(ma) && /if \(!handedOver && !isChangingConfigurations\(\)\) Receiver\.hidden\(this\);/.test(ma) && /a\.bridge\.park\(\);\s*a\.web\.loadUrl\("about:blank"\);/.test(ma)
      && /Receiver\.serviceUp\(this\);/.test(pcj) && /alive = false;\s*Receiver\.serviceGone\(\);/.test(pcj)
      && /NotifyCheck\.wake\(c, mode\(c\)\);\s*\/\/[^\n]*\n\s*if \(Receiver\.wake\(c, w\)\) return;\s*SigeloBridge b = StayConnected\.page;/.test(u)
      && /if \(identity != null\) \{\s*o\.put\("identity", Base64\.encodeToString\(identity, Base64\.NO_WRAP\)\);\s*Arrays\.fill\(identity, \(byte\) 0\);\s*identity = null;/.test(rj),
      'receiver: the handoff 20 s after the activity left (a rotation not counted), the activity\'s page 15 s to give (else parked), the receiver 5 s to release (else destroyed), a wake 30 s for its login; only with Built in\'s service running and a profile allowed; the identity handed once, then zeroed');
    // Final audit #28: a second wake before the login shows the first (none dropped unshown); a wake waiting for a login holds
    // the CPU past BOOT_MS (its fallback not deferred past a suspend); the service gone while hidden: the activity's page logs in.
    ok(/WebPush\.Wake old = pendingWake;\s*if \(old != null\) UnifiedPush\.shown\(app, old\);\s*pendingWake = w;\s*UnifiedPush\.hold\(app, BOOT_MS \+ BOOT_HOLD_MS\);/.test(rj)
      && (rj.match(/UnifiedPush\.hold\(app, BOOT_MS \+ BOOT_HOLD_MS\);\s*MAIN_THREAD\.(removeCallbacks|postDelayed)\(BOOT_OVER/g) ?? []).length === 2
      && /if \(\(shown \|\| "service"\.equals\(how\)\) && m != null\) m\.handoff\("main"\);/.test(rj),
      'receiver: a second wake before its login shows the first; a wake waiting for a login holds the CPU BOOT_MS and 5 s more; the service gone while away: the activity\'s page logs in again');
    // Audit 2 R2: a receiver that failed (up false, or its renderer gone) while away left nobody logged in until the app was
    // opened: the activity's page logs in again and the receiver is tried again, DELAY_MS twice as late at each failure in a row.
    ok(/else if \("failed"\.equals\(how\) && !shown && app != null\) \{[\s\S]*?if \(m != null\) m\.handoff\("main"\);\s*if \(allowed\(app\)\) \{\s*MAIN_THREAD\.removeCallbacks\(GIVE\);\s*MAIN_THREAD\.postDelayed\(GIVE, Math\.min\(RETRY_MAX_MS, DELAY_MS << Math\.min\(fails, 7\)\)\);\s*fails\+\+;/.test(rj)
      && /static final long RETRY_MAX_MS = 30 \* 60_000L;/.test(rj) && /shown = true;\s*gen\+\+;\s*fails = 0;/.test(rj) && /loggedIn = true;\s*fails = 0;/.test(rj),
      'receiver: one that failed while away (could not log in, its renderer gone): the activity\'s page logs in again, the receiver tried again after 20 s, twice as late at each failure in a row (30 min at most), from 20 s again at a login or the app\'s return');
    // Audit 2 C3: Built in running, no profile named for the receiver (a computer's page, a standby): said as its own fact.
    ok(/\.put\("receiverProfile", p\.getString\(PROFILE, null\) != null\);/.test(rj) && /receiverProfile: r\.receiverProfile !== false/.test(pa),
      'receiver: its state says whether a profile here may run one (receiverProfile), so Check tells "no profile" from "the service is off"');
    const states = /NAMES = \{([^}]*)\}/.exec(rj)?.[1]?.replace(/"/g, '').split(/,\s*/) ?? [], whys = /WHYS = Arrays\.asList\(([^)]*)\)/.exec(rj)?.[1]?.replace(/"/g, '').split(/,\s*/) ?? [];
    const hows = [...new Set([...rj.matchAll(/(?:gone|start|note)\("([a-z]+)"/g)].map((m) => m[1]))].sort();
    ok(A ? states.join() === A.RECEIVER_STATES.filter((x) => x !== 'off').join() && whys.join() === A.RECEIVER_WHY.join() && hows.every((h) => A.HANDOFF_HOW.includes(h)) : states.length === 4,
      `receiver: its states, why it did not log in, and how a handoff went, the same both sides (${states}; ${whys}; ${hows})`);
    ok(!/from '\.\/(boot|router|shell|welcome|setup)\.mjs'|vendor\/ui\.js|vendor\/contact\/page\.mjs|vendor\/contact\/call\.mjs/.test(rm)
      && [...rm.matchAll(/request\('([a-z-]+)'/g)].every((m) => jOps.includes(m[1])) && /raw\.notify\(/.test(rm) && /raw\.page\(\{ woke: true[ ,}]/.test(rm)
      && read(MAIN, 'res', 'values', 'strings.xml').includes('<string name="check_receiver">'),
      'receiver: its page loads the carrier alone (no boot.mjs, router, page.mjs, call.mjs or ui.js) and asks only what its bridge answers; its test notification\'s line');
  }
  // Read notifications removed (notify {keep}): only chat: and group: tags of ours posted before the page's state, never pay:;
  // "New activity" only when nothing is unread and the page allows it; the tag list capped alike on both sides.
  ok(/if \(m\.has\("keep"\)\) \{\s*keep\(to, id, nm, m\);\s*return;\s*\}/.test(jbl) && /nm\.getActiveNotifications\(\)/.test(jbl)
    && /if \(tag == null \|\| s\.getPostTime\(\) >= before\) continue;/.test(jbl)
    && /boolean message = \(tag\.startsWith\("chat:"\) \|\| tag\.startsWith\("group:"\)\) && TAG\.matcher\(tag\)\.matches\(\) && !kept\.contains\(tag\);/.test(jbl)
    && /if \(message \|\| \(activity && kept\.isEmpty\(\) && UnifiedPush\.WAKE_TAG\.equals\(tag\)\)\) \{\s*nm\.cancel\(tag, s\.getId\(\)\);/.test(jbl)
    && /KEEP_MAX = 2000;/.test(jbl) && /export const KEEP_MAX = 2000;/.test(pa) && /request\('notify', \{ keep: \[\.\.\.new Set\(keep\.map\(tagOf\)\)\], before, activity: activity === true \}\)/.test(pa),
    'notify {keep, before, activity}: the chat: and group: notifications not kept and posted before the page\'s state cancelled, pay: never; "New activity" only with nothing unread and activity; 2000 tags at most on both sides');
  // The messages channel turned off or silenced in Android (2026-12-05: "notifications active" and nothing heard): off counts as not allowed
  // (notify refused, the wake's "New activity" withheld, stay's notify false); silent is said (stay notifyQuiet); a tap opens that channel's own page.
  ok(/static int channelImportance\(Context c\) \{[\s\S]*?return ch == null \? -1 : ch\.getImportance\(\);/.test(jbl) && /static boolean channelOff\(Context c\) \{\s*return channelImportance\(c\) == NotificationManager\.IMPORTANCE_NONE;/.test(jbl)
    && /boolean notificationsAllowed\(\) \{[\s\S]*?&& !SigeloBridge\.channelOff\(this\);\s*\}/.test(ma) && /boolean notificationsBlocked\(\) \{[\s\S]*?\(granted && SigeloBridge\.channelOff\(this\)\);/.test(ma)
    && /boolean notificationsQuiet\(\) \{\s*int i = SigeloBridge\.channelImportance\(this\);\s*return notificationsAllowed\(\) && i >= 0 && i < NotificationManager\.IMPORTANCE_DEFAULT;/.test(ma)
    && /\.put\("notifyQuiet", a\.notificationsQuiet\(\)\)/.test(sc) && /if \(m\.has\("notifications"\) && m\.getBoolean\("notifications"\)\) \{\s*if \(!a\.notificationsAllowed\(\)\) \{\s*if \(!blocked\(a\)\) \{/.test(sc)
    && /SigeloBridge\.channelOff\(a\) \? channelSettings\(a\) : new Intent\(Settings\.ACTION_APP_NOTIFICATION_SETTINGS\)/.test(sc) && /else if \(a\.notificationsQuiet\(\)\) \{\s*open\(a, channelSettings\(a\)\);/.test(sc)
    && /new Intent\(Settings\.ACTION_CHANNEL_NOTIFICATION_SETTINGS\)\.putExtra\(Settings\.EXTRA_APP_PACKAGE, a\.getPackageName\(\)\)\.putExtra\(Settings\.EXTRA_CHANNEL_ID, SigeloBridge\.CHANNEL\)/.test(sc)
    && /&& !SigeloBridge\.channelOff\(c\);\s*if \(!allowed\) return false;/.test(java['UnifiedPush.java']) && /notifyQuiet: r\.notifyQuiet === true/.test(pa),
    'notify: the messages channel turned off in Android counts as not allowed (notify, stay, the wake\'s "New activity"); silenced, stay says notifyQuiet; the tap opens that channel\'s own settings page');
}
{
  const strings = read(MAIN, 'res', 'values', 'strings.xml');
  // Push (UnifiedPush.java, WebPush.java): the connector hand-rolled against AND_3, platform crypto only.
  const u = java['UnifiedPush.java'], uc = code(u), w = java['WebPush.java'], sc = java['StayConnected.java'];
  ok(![...w.matchAll(/^import ([\w.]+);$/gm)].some((m) => !/^(java|javax)\./.test(m[1])) && /"sigelo-push\/0 wake"/.test(w) && /Arrays\.copyOf\("sigelo-push\/0 wake"\.getBytes\(StandardCharsets\.UTF_8\), 32\)/.test(w)
    && /KeyAgreement\.getInstance\("ECDH"\)/.test(w) && /Mac\.getInstance\("HmacSHA256"\)/.test(w) && /Cipher\.getInstance\("AES\/GCM\/NoPadding"\)/.test(w) && /"WebPush: info"/.test(w)
    && /"Content-Encoding: aes128gcm"/.test(w) && /"Content-Encoding: nonce"/.test(w) && existsSync(join(HERE, 'test', 'WebPushTest.java')),
  'push: WebPush is RFC 8291 in java.* and javax.* only (no Android import: test/WebPushTest.java runs its vectors on a JVM); WAKE is relay/push.mjs\'s 32 bytes');
  ok(/if \(action == null \|\| token == null \|\| !token\.equals\(mine\)\) return;/.test(u) && uc.indexOf('!token.equals(mine)') < uc.indexOf('case NEW_ENDPOINT')
    && /e == null \|\| !e\.startsWith\("https:\/\/"\) \|\| e\.length\(\) > ENDPOINT_MAX/.test(u)
    && /new Intent\(ACK\)\.setPackage\(dist\)/.test(u) && /WebPush\.Wake w = APP\.equals\(mode\(c\)\) \? wakeOf\(c, i\.getByteArrayExtra\("bytesMessage"\)\) : null;\s*if \(w != null\) wake\(c, w\);/.test(u)
    && /return body != null && k != null && pub != null \? WebPush\.wake\(body, \(ECPrivateKey\) k\[0\], pub, \(byte\[\]\) k\[1\]\) : null;/.test(u),
  'push: every distributor broadcast must name our token first; an endpoint https only; a MESSAGE acknowledged, a wake only in mode app and when it opens to WAKE under our keys');
  ok([...uc.matchAll(/c\.sendBroadcast\(new Intent\((\w+)\)\.setPackage\((\w+)\)/g)].map((m) => m[1]).sort().join() === 'ACK,REGISTER,UNREGISTER' && (uc.match(/sendBroadcast\(/g) ?? []).length === 3
    && /PendingIntent\.getBroadcast\(c, 0, new Intent\("org\.unifiedpush\.register\.dummy_app"\), PendingIntent\.FLAG_IMMUTABLE\)/.test(u)
    && /queryBroadcastReceivers\(new Intent\(REGISTER\), 0\)/.test(u) && /UUID\.randomUUID\(\)/.test(u),
  'push: REGISTER, UNREGISTER and MESSAGE_ACK only, each explicit to the distributor\'s package; pi immutable; distributors found by REGISTER receivers; a random token');
  ok(/ALIAS = "sigelo-push"/.test(u) && /KeyGenerator\.getInstance\(KeyProperties\.KEY_ALGORITHM_AES, KEYSTORE\)/.test(u) && !/setUserAuthenticationRequired/.test(uc) && /ci\.updateAAD\(ALIAS/.test(u)
    && /putString\(KEYS, b64\(blob\)\)/.test(u) && /\.remove\(KEYS\)\.remove\(PUB\)/.test(u) && /ks\.deleteEntry\(ALIAS\)/.test(u),
  'push: the private key and auth sealed under keystore "sigelo-push" (AES-GCM, no user auth: a wake opens while locked); erased when push is turned off');
  ok(/if \(b != null\) \{\s*if \(!BUILTIN\.equals\(mode\(c\)\)\) StayConnected\.wake\(c\);\s*if \(b\.wake\(w\)\) return;\s*\}/.test(u) && /\.setContentText\(c\.getString\(message \? R\.string\.notify_public : R\.string\.push_wake\)\)/.test(u) && !/setContentText\((?!c\.getString\(message \? R\.string\.notify_public : R\.string\.push_wake\))/.test(uc)
    && strings.includes('<string name="push_wake">New activity</string>') && /nm\.cancel\(WAKE_TAG, WAKE_TAG\.hashCode\(\)\)/.test(u),
  'push: a wake with the page alive → the wake window (push app; Built in keeps the process itself) and {ev:"wake"}; else one notification "New activity" (no name, no count), cancelled when the app opens');
  ok(/static final String WAKE = "io\.sigelo\.app\.WAKE";/.test(sc) && /WAKE_MS = 60_000L;/.test(sc) && /if \(!on\(this\)\) stopSelf\(\);/.test(sc) && /later\.postDelayed\(windowOver, WAKE_MS\);/.test(sc)
    && /later\.removeCallbacks\(windowOver\);\s*AlarmManager am/.test(sc) && /c\.startForegroundService\(new Intent\(c, StayConnected\.class\)\.setAction\(WAKE\)\)/.test(sc),
  'push: the wake window is StayConnected started with WAKE, stopped after 60 s unless the switch is on');
  ok(/case "push":\s*try \{\s*post\(to, UnifiedPush\.op\(activity, m\)\.put\("id", id\)\);/.test(jbl) && /put\("ev", "wake"\)/.test(jbl) && /post\(port, state\.put\("ev", "push"\)\)/.test(jbl)
    && /UnifiedPush\.refresh\(this\);/.test(ma) && /UnifiedPush\.seen\(this\);/.test(ma)
    && /if \(m\.has\("mode"\) && !\(BUILTIN\.equals\(mo\) \|\| APP\.equals\(mo\) \|\| OFF\.equals\(mo\)\)\) throw new SigeloBridge\.Refused\("push",/.test(u),
  'push: the bridge answers "push" through UnifiedPush.op (a mode of three and a package name only, refused "push"), posts {ev:"wake"} and {ev:"push"}; started or registered again at each start');
  // Built in push (PushClient.java, Ntfy.java): the ntfy JSON stream held as the ntfy app holds it.
  const pcj = java['PushClient.java'], pcc = code(pcj), nt = java['Ntfy.java'];
  ok(![...nt.matchAll(/^import ([\w.]+);$/gm)].some((m) => !/^java\./.test(m[1])) && /BASE = "https:\/\/push\.sigelo\.ai"/.test(nt) && /Pattern\.compile\("\^up\[A-Za-z0-9\]\{12\}\$"\)/.test(nt)
    && /RETRY_S = \{5, 10, 15, 20, 30, 45, 60, 120\};/.test(nt) && /READ_MS = 90_000/.test(nt) && /return BASE \+ "\/" \+ topic \+ "\?up=1";/.test(nt) && existsSync(join(HERE, 'test', 'NtfyTest.java')),
    'push (built in): Ntfy in java.* only (test/NtfyTest.java runs it on a JVM); push.sigelo.ai; a topic "up" + 12 of [A-Za-z0-9] (ntfy\'s isUnifiedPushTopic); the ntfy app\'s retry table; endpoint ?up=1');
  ok(/startForeground\(NOTE, n, ServiceInfo\.FOREGROUND_SERVICE_TYPE_SPECIAL_USE\); else startForeground\(NOTE, n\);/.test(pcj) && /return START_STICKY;/.test(pcj)
    && /PendingIntent\.getForegroundService\(this, 0, new Intent\(this, PushClient\.class\)\.setAction\(RESTART\), PendingIntent\.FLAG_IMMUTABLE/.test(pcj) && /am\.set\(AlarmManager\.ELAPSED_REALTIME, SystemClock\.elapsedRealtime\(\) \+ 1000, again\)/.test(pcj)
    && /cm\.registerDefaultNetworkCallback\(net\)/.test(pcj) && /cm\.unregisterNetworkCallback\(net\)/.test(pcj) && !/setExact|setAlarmClock|SCHEDULE_EXACT_ALARM|WifiLock/.test(pcc)
    && /private void woken\(WebPush\.Wake w\) \{\s*UnifiedPush\.hold\(this\);[^\n]*\n\s*main\.post\(\(\) -> UnifiedPush\.wake\(this, w\)\);\s*\}/.test(pcj) && !/\.acquire\(|newWakeLock/.test(pcc) && /WAKE_LOCK_MS = 30_000L;/.test(java['UnifiedPush.java']),
    'push (built in): specialUse foreground (Android 14+), sticky, a 1 s restart alarm at a swipe-away (immutable, inexact), the default network watched; a wake lock only for 30 s at a wake (UnifiedPush.hold); no exact alarm');
  ok(/new URL\(Ntfy\.stream\(topic, prefs\(this\)\.getString\(SINCE, null\)\)\)\.openConnection\(\)/.test(pcj) && /\(HttpsURLConnection\)/.test(pcj) && /c\.setInstanceFollowRedirects\(false\);/.test(pcj)
    && /c\.setReadTimeout\(Ntfy\.READ_MS\);/.test(pcj) && /WebPush\.Wake w = body == null \? null : UnifiedPush\.wakeOf\(this, body\);\s*if \(w != null\) woken\(w\);/.test(pcj) && /if \("open"\.equals\(e\.event\)\) \{\s*opened = true;\s*ready\(\);/.test(pcj)
    && /main\.post\(\(\) -> UnifiedPush\.wake\(this, w\)\);/.test(pcj),
    'push (built in): https only, no redirect, a 90 s read timeout; ready (the endpoint given) at the stream\'s open; a wake only when a message opens to WAKE under our keys, then as a push app\'s');
  ok(/NotificationManager\.IMPORTANCE_LOW\)/.test(pcj) && /\.setContentTitle\(getString\(R\.string\.push_title\)\)/.test(pcj) && !/setContentText|addAction|setStyle/.test(pcc)
    && strings.includes('<string name="push_title">Sigelo · ready for messages</string>') && /\.setOngoing\(true\)/.test(pcj),
    'push (built in): one notification "Sigelo · ready for messages", low importance, no text, no action');
  ok(/if \(!Intent\.ACTION_BOOT_COMPLETED\.equals\(a\) && !Intent\.ACTION_MY_PACKAGE_REPLACED\.equals\(a\)\) return;\s*if \(UnifiedPush\.BUILTIN\.equals\(UnifiedPush\.mode\(c\)\)\) start\(c\);/.test(pcj)
    && /m = p\.getBoolean\(ON, false\) \? APP : p\.getBoolean\(StayConnected\.ON, true\) \? BUILTIN : OFF;/.test(u),
    'push (built in): started at boot and after an update only when the mode is Built in; the mode from before: Push → Push app, Stay connected (the old default) → Built in, else Off');
  // Voice calls (CallService.java): the call's foreground service of type microphone, its ongoing-call
  // notification, the audio mode and focus, the earpiece and the speaker, the proximity lock, the ring; nothing when closed (B1).
  const cs = java['CallService.java'], csc = code(cs);
  // Fable #28: startForeground(MICROPHONE) refused (Android 14+ from the background): audio off, stopped, the page told; no crash.
  ok(/try \{\s*if \(Build\.VERSION\.SDK_INT >= 30\) startForeground\(NOTE_CALL, n, ServiceInfo\.FOREGROUND_SERVICE_TYPE_MICROPHONE\);\s*else startForeground\(NOTE_CALL, n\);\s*\} catch \(RuntimeException e\) \{\s*(\/\/[^\n]*\n\s*)*audioOff\(getApplicationContext\(\)\);\s*stopSelf\(\);\s*SigeloBridge page = StayConnected\.page;\s*if \(page != null\) page\.hangup\(\);\s*\}/.test(cs) && /return START_NOT_STICKY;/.test(cs)
    && /if \(c\.checkSelfPermission\(Manifest\.permission\.RECORD_AUDIO\) != PackageManager\.PERMISSION_GRANTED\) throw new SigeloBridge\.Refused\("mic_permission",/.test(cs)
    && /app\.startForegroundService\(new Intent\(app, CallService\.class\)/.test(cs) && !/BOOT_COMPLETED|Socket|setExact/.test(csc),
    'call: a foreground service of type microphone (Android 11+), started only once RECORD_AUDIO is granted, not sticky; no socket, no boot start');
  ok(/b\.setStyle\(Notification\.CallStyle\.forOngoingCall\(new Person\.Builder\(\)\.setName\(who\)\.build\(\), hangUp\)\)/.test(cs) && /else b\.addAction\(new Notification\.Action\.Builder\(null, getString\(R\.string\.call_hangup\), hangUp\)\.build\(\)\);/.test(cs)
    && /PendingIntent\.getService\(this, NOTE_CALL, new Intent\(this, CallService\.class\)\.setAction\(ACTION_HANGUP\), PendingIntent\.FLAG_IMMUTABLE/.test(cs)
    && /\.setUsesChronometer\(true\)/.test(cs) && /\.setOngoing\(true\)/.test(cs) && /\.setVisibility\(Notification\.VISIBILITY_PRIVATE\)/.test(cs),
    'call: the ongoing-call notification (CallStyle on Android 12+: the name, a timer, Hang up; an action before), private on the lock screen; Hang up an immutable explicit intent to this service');
  ok(/am\.setMode\(AudioManager\.MODE_IN_COMMUNICATION\);/.test(cs) && /setUsage\(AudioAttributes\.USAGE_VOICE_COMMUNICATION\)/.test(cs) && /held = am\.requestAudioFocus\(focus\) != AudioManager\.AUDIOFOCUS_REQUEST_GRANTED;/.test(cs)
    && /am\.abandonAudioFocusRequest\(focus\);/.test(cs) && /am\.setMode\(modeBefore\);/.test(cs)
    && /on = true;\s*watchRoutes\(app, true\);[^\n]*\n[^\n]*\n\s*apply\(app, routeNow != null && seen\.contains\(routeNow\) \? routeNow : preferred\(seen\)\);/.test(cs)
    && /PREFERRED = \{BLUETOOTH, WIRED, EARPIECE, SPEAKER\}/.test(cs),
    'call: audio mode IN_COMMUNICATION and voice-communication focus while it lasts, both given back at the end; the route a Bluetooth headset, else a wired one, else the earpiece (never the earpiece over a headset)');
  ok(/case AudioDeviceInfo\.TYPE_BLUETOOTH_SCO:\s*case AudioDeviceInfo\.TYPE_BLE_HEADSET: return BLUETOOTH;/.test(cs) && /case AudioDeviceInfo\.TYPE_WIRED_HEADSET:\s*case AudioDeviceInfo\.TYPE_WIRED_HEADPHONES:\s*case AudioDeviceInfo\.TYPE_USB_HEADSET: return WIRED;/.test(cs)
    && /if \(to\.equals\(kindOf\(d\.getType\(\)\)\)\) \{ am\.setCommunicationDevice\(d\); break; \}/.test(cs) && /am\.clearCommunicationDevice\(\);/.test(cs)
    && /if \(!scoAsked\) am\.startBluetoothSco\(\);/.test(cs) && /am\.setBluetoothScoOn\(true\);/.test(cs) && /am\.stopBluetoothSco\(\);/.test(cs) && /else \{ scoOff\(am\); am\.setSpeakerphoneOn\(false\); \}/.test(cs)
    && /am\.setSpeakerphoneOn\(SPEAKER\.equals\(to\)\);/.test(cs)
    && /newWakeLock\(PowerManager\.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "sigelo:call"\)/.test(cs) && /proximity\.release\(PowerManager\.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY\)/.test(cs) && /hold\(app, EARPIECE\.equals\(to\) && !held\);/.test(cs)
    && !/PARTIAL_WAKE_LOCK|FULL_WAKE_LOCK|SCREEN_BRIGHT_WAKE_LOCK/.test(csc) && !/BLUETOOTH_CONNECT|BluetoothAdapter|BluetoothManager/.test(csc),
    'call-route: earpiece, speaker, a Bluetooth headset (SCO or LE), a wired or USB one: setCommunicationDevice on Android 12+, the SCO link and the speakerphone before (stopped at the end); the proximity lock at the earpiece only; no other wake lock; no Bluetooth stack (no BLUETOOTH_CONNECT)');
  ok(/am\.registerAudioDeviceCallback\(plugWatch, MAIN\);/.test(cs) && /am\.unregisterAudioDeviceCallback\(plugWatch\);/.test(cs)
    && /am\.addOnCommunicationDeviceChangedListener\(app\.getMainExecutor\(\), l\);/.test(cs) && /am\.removeOnCommunicationDeviceChangedListener\(/.test(cs)
    && /app\.registerReceiver\(scoWatch, new IntentFilter\(AudioManager\.ACTION_SCO_AUDIO_STATE_UPDATED\)\);/.test(cs) && /if \(isInitialStickyBroadcast\(\)\) return;/.test(cs) && /app\.unregisterReceiver\(scoWatch\);/.test(cs)
    && /private static void audioOff\(Context app\) \{\s*watchRoutes\(app, false\);/.test(cs)
    && /for \(String r : new String\[\] \{BLUETOOTH, WIRED\}\) if \(now\.contains\(r\) && !was\.contains\(r\)\)/.test(cs) && /if \(to == null && routeNow != null && !now\.contains\(routeNow\)\) to = preferred\(now\);/.test(cs),
    'call-route: while a call lasts, devices watched (a headset that connects takes the call, the route in use gone gives way to the next best), the communication device (Android 12+) or the SCO link (before) said to the page; all of it let go at the end');
  ok(/\.setOnAudioFocusChangeListener\(CallService::focusChanged, MAIN\)/.test(cs) && /boolean lost = change == AudioManager\.AUDIOFOCUS_LOSS \|\| change == AudioManager\.AUDIOFOCUS_LOSS_TRANSIENT;/.test(cs)
    && /if \(lost\) hold\(app, false\);/.test(cs) && /if \(am != null\) am\.setMode\(AudioManager\.MODE_IN_COMMUNICATION\);\s*apply\(app,/.test(cs)
    && /put\("held", held\)/.test(cs) && /if \(held && am != null && focus != null && am\.requestAudioFocus\(focus\) == AudioManager\.AUDIOFOCUS_REQUEST_GRANTED\)/.test(cs),
    'call: the voice focus lost to another call (not a duck) → held, said to the page (which pauses); back → the mode and the route again; a call-route asks it again');
  // Fable #22: the busy-elsewhere return keeps no ring's id (nor the receiver's word): nothing rings.
  ok(/if \(!on && busyElsewhere\(am\)\) \{\s*(\/\/[^\n]*\n\s*)*ringId = null;\s*ringByReceiver = false;\s*return true;\s*\}\s*MAIN\.postDelayed\(RING_OVER, RING_MAX_MS\);/.test(cs)
    && /return m == AudioManager\.MODE_IN_CALL \|\| m == AudioManager\.MODE_IN_COMMUNICATION \|\| m == AudioManager\.MODE_CALL_SCREENING/.test(cs) && !/READ_PHONE_STATE|TelephonyManager/.test(csc)
    && /else r\.put\("busy", CallService\.ring\(ctx, on, name, call instanceof String \? \(String\) call : null, receiver\)\);/.test(jbl),
    'call-ring: another app\'s call going on (its audio mode; no phone-state permission) → {busy: true}, nothing rings');
  ok(/if \(mode == AudioManager\.RINGER_MODE_NORMAL\) \{/.test(cs) && /if \(mode != AudioManager\.RINGER_MODE_SILENT && app\.checkSelfPermission\(Manifest\.permission\.VIBRATE\)/.test(cs) && /r\.setLooping\(true\);/.test(cs)
    && /setUsage\(AudioAttributes\.USAGE_NOTIFICATION_RINGTONE\)/.test(cs) && /NotificationManager\.IMPORTANCE_HIGH\)/.test(cs) && /ch\.setSound\(null, null\);/.test(cs) && /\.setCategory\(Notification\.CATEGORY_CALL\)/.test(cs)
    && /\.setPublicVersion\(shown\)/.test(cs) && (csc.match(/setFullScreenIntent\(/g) ?? []).length === 1 && /if \(ringId != null\) \{\s*(\/\/[^\n]*\n\s*)+Intent full = new Intent\(app, MainActivity\.class\)\.setAction\(ACTION_RING\)\.putExtra\(EXTRA_CALL, ringId\)[^;]*;\s*nb\.setFullScreenIntent\(PendingIntent\.getActivity\(app, NOTE_RING \* 16 \+ 3, full, PendingIntent\.FLAG_IMMUTABLE \| PendingIntent\.FLAG_UPDATE_CURRENT\), true\);/.test(cs) && /ring\(app, false, null\);\s*app\.startForegroundService/.test(cs),
    'call-ring: the ringtone in normal mode only, the vibration unless silent, a heads-up (high, category call; the lock screen without the name); a full-screen intent only with a call\'s id (the app\'s call screen when locked); stopped once the call starts');
  // Final audit #9: a full-screen intent alone leaves the activity behind the lock screen. Its launch (ACTION_RING; Answer too)
  // shows it over the lock screen with the screen on, while a ring or call lasts (CallService.active), back under 10 s after none is
  // left (SETTLED → ringOver); the receiver taken over by the activity on the screen hands its ring on instead of cutting it.
  {
    const ma = java['MainActivity.java'], rj = java['Receiver.java'] ?? '';
    ok(/static final String ACTION_RING = "io\.sigelo\.app\.RING";/.test(cs)
      && /if \(i != null && CallService\.ACTION_RING\.equals\(i\.getAction\(\)\)\) \{[\s\S]*?FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY\) != 0\) return;\s*(\/\/[^\n]*\n\s*)*if \(!ringing\(i\)\) return;\s*if \(CallService\.active\(\)\) overLock\(true\);\s*return;/.test(ma)
      // Fable #22: the activity is exported: a RING or an ANSWER counts only when it names the call whose ring sounds now.
      && /CallService\.ACTION_ANSWER\.equals\(i\.getAction\(\)\)[\s\S]{0,700}?if \(!ringing\(i\)\) return;/.test(ma)
      && /private static boolean ringing\(Intent i\) \{\s*String id = i\.getStringExtra\(CallService\.EXTRA_CALL\);\s*return CallService\.callId\(id\) && id\.equals\(CallService\.ringing\(\)\);/.test(ma)
      && /static String ringing\(\) \{\s*return ringId;/.test(cs)
      && /private void overLock\(boolean on\) \{\s*if \(overLocked == on\) return;\s*overLocked = on;\s*setShowWhenLocked\(on\);\s*setTurnScreenOn\(on\);/.test(ma)
      && (code(ma).match(/setShowWhenLocked\(/g) ?? []).length === 1 && !/showWhenLocked|turnScreenOn/.test(read(MAIN, 'AndroidManifest.xml'))
      && /if \(!CallService\.on && CallService\.ringId == null\) MainActivity\.ringOver\(\);/.test(cs) && (cs.match(/MAIN\.removeCallbacks\(SETTLED\);\s*MAIN\.postDelayed\(SETTLED, SETTLE_MS\);/g) ?? []).length === 2 && /SETTLE_MS = 10_000L;/.test(cs)
      && /static boolean active\(\) \{\s*return on \|\| ringId != null;/.test(cs)
      && /if \(shown\) CallService\.ringHandedOver\(\);\s*if \(page != null\) page\.close\(\);/.test(rj) && /if \(ringN == n && appContext != null\) ring\(appContext, false, null\);/.test(cs),
      'call-ring: its full-screen launch shows the app over the lock screen, the screen on, only while a ring or call lasts (never in the manifest); the receiver taken over keeps its ring sounding until the page rings it again (15 s at most)');
  }
  // One-tap ringing (design/push.md §8): with a call's id, Answer opens the activity (its page accepts on arrival) and Decline comes
  // back to CallService, which tells the page that rang (the receiver's: Receiver.callAction); Check says whether full-screen is allowed.
  {
    const nc = java['NotifyCheck.java'];
    ok(/static final String ACTION_ANSWER = "io\.sigelo\.app\.ANSWER", ACTION_DECLINE = "io\.sigelo\.app\.DECLINE", EXTRA_CALL = "call";/.test(cs)
      && /new Intent\(app, MainActivity\.class\)\.setAction\(ACTION_ANSWER\)\.putExtra\(EXTRA_CALL, ringId\)/.test(cs) && /PendingIntent\.getService\(app, NOTE_RING \* 16 \+ 2, new Intent\(app, CallService\.class\)\.setAction\(ACTION_DECLINE\)/.test(cs)
      && /if \(byReceiver\) Receiver\.callAction\("decline", id\);/.test(cs) && /if \(b != null\) b\.callAction\("decline", id\);/.test(cs)
      && /CallService\.ACTION_ANSWER\.equals\(i\.getAction\(\)\)[\s\S]{0,900}bridge\.callAction\("answer", id\);/.test(ma) && /if \(port != null\) post\(port, ev\);\s*else if \("answer"\.equals\(action\)\) pendingCall = ev;/.test(jbl)
      && /fail\(to, id, "call", "call: the call's id, 32 hex"\);/.test(jbl) && /\.put\("fullScreen", Build\.VERSION\.SDK_INT < 34 \|\| \(nm != null && nm\.canUseFullScreenIntent\(\)\)\)/.test(nc)
      && /Settings\.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT/.test(nc) && ['call_answer', 'call_decline'].every((k) => read(MAIN, 'res', 'values', 'strings.xml').includes(`<string name="${k}">`)),
      'call-ring with a call\'s id: Answer (the activity, the page accepts on arrival, held for a page not yet connected), Decline (back to the service, to the page that rang); Check: full-screen allowed, and the page that grants it');
  }
  ok(/case "call":\s*case "call-speaker":\s*case "call-route":\s*case "call-ring":\s*case "call-ringback":\s*callOp\(to, id, m, op\);/.test(jbl) && /if \(!\(v instanceof Boolean\)\) \{\s*fail\(to, id, "call", "on: true or false"\);/.test(jbl)
    && /if \(t != null && !CallService\.ROUTES\.contains\(t\)\) \{\s*fail\(to, id, "call", "to: earpiece, speaker, bluetooth or wired"\);/.test(jbl) && /post\(to, CallService\.route\(activity, \(String\) t\)\.put\("id", id\)\);/.test(jbl)
    && /ROUTES = Arrays\.asList\(EARPIECE, SPEAKER, BLUETOOTH, WIRED\);/.test(cs) && /EARPIECE = "earpiece", SPEAKER = "speaker", BLUETOOTH = "bluetooth", WIRED = "wired";/.test(cs)
    && /put\("ev", "hangup"\)/.test(jbl) && /post\(port, state\.put\("ev", "route"\)\);/.test(jbl) && /CallService\.ring\(activity, false, null\);\s*CallService\.call\(activity, false, null\);/.test(jbl)
    && /SigeloBridge b = StayConnected\.page;\s*if \(b != null\) b\.hangup\(\);/.test(cs) && /'call', 'call-speaker', 'call-route', 'call-ring', 'call-ringback'/.test(read(REPO, 'apps', 'web', 'platform-android.mjs'))
    && /ROUTES = Object\.freeze\(\['earpiece', 'speaker', 'bluetooth', 'wired'\]\)/.test(read(REPO, 'apps', 'web', 'platform-android.mjs')),
    'call: the bridge answers call, call-speaker, call-route, call-ring, call-ringback (booleans only; a route one of the four, the page\'s list the same; refused "call"), posts {ev:"hangup"} from the notification\'s Hang up and {ev:"route"} at a route change, and turns both off when the page goes');
  ok(/new ToneGenerator\(AudioManager\.STREAM_VOICE_CALL, 80\)/.test(cs) && /back\.startTone\(ToneGenerator\.TONE_SUP_RINGTONE\)/.test(cs) && /if \(!on \|\| held\) return false;/.test(cs)
    && /if \(!BLUETOOTH\.equals\(routeNow\)\) return true;/.test(cs) && /am\.getCommunicationDevice\(\);\s*return d != null && BLUETOOTH\.equals\(kindOf\(d\.getType\(\)\)\);/.test(cs) && /return scoUp;/.test(cs)
    && /scoUp = true; backStart\(false\);/.test(cs) && /d -> \{ backStart\(false\); changed\(app\); \}/.test(cs) && /MAIN\.postDelayed\(BACK_ANYWAY, BACK_WAIT_MS\);/.test(cs)
    && /private static void audioOff\(Context app\) \{\s*watchRoutes\(app, false\);\s*backStop\(\);/.test(cs) && /else if \(op\.equals\("call-ringback"\)\) r\.put\("sound", CallService\.ringback\(activity, on\)\);/.test(jbl),
    'call-ringback: the caller\'s ringback on the voice-call stream (the call\'s route), a Bluetooth headset\'s once its link is up (at most 3 s later), {sound: false} with no call audio, the focus held or the tone refused; stopped with the call\'s audio');
  ok(/MAIN\.removeCallbacks\(RING_OVER\);/.test(cs) && /MAIN\.postDelayed\(RING_OVER, RING_MAX_MS\);/.test(cs) && /RING_MAX_MS = 75_000L/.test(cs)
    && /if \(port != null && activity != null\) \{\s*try \{\s*if \(!CallService\.ringingForReceiver\(\)\) CallService\.ring\(activity, false, null\);\s*CallService\.call\(activity, false, null\);/.test(jbl)
    && /if \(activity == null\) \{\s*if \(CallService\.ringingForReceiver\(\)\) CallService\.ring\(ctx, false, null\);\s*\} else \{\s*try \{\s*if \(!CallService\.ringingForReceiver\(\)\) CallService\.ring\(activity, false, null\);/.test(jbl)
    && (code(jbl).match(/CallService\.ring\((activity|ctx), false, null\)/g) ?? []).length === 3 && /static boolean ringingForReceiver\(\) \{\s*return ringByReceiver;/.test(cs),
    'call-ring: stops by itself after 75 s (a ring lives 60 s); a reload or close of a page stops its own ring and its call\'s audio, never the other page\'s ring (the app swiped away while the receiver rings: it rings on)');
  // The untagged notification ids: one each. The ring once shared PushClient's 3, took its foreground notification and stayed after the call.
  const ids = [[java['StayConnected.java'], /private static final int NOTE = (\d+);/], [pcj, /private static final int NOTE = (\d+);/],
    [cs, /NOTE_CALL = (\d+), NOTE_RING = (\d+);/]].flatMap(([t, re]) => (t.match(re) ?? []).slice(1).map(Number));
  ok(ids.length === 4 && new Set(ids).size === 4 && /\.setTimeoutAfter\(RING_MAX_MS\)/.test(cs),
    `notifications: StayConnected, PushClient, the call and the ring on ids of their own (${ids}); the ring also timed out by Android after 75 s`);
  ok(['call_channel', 'call_ring_channel', 'call_incoming', 'call_ongoing', 'call_hangup'].every((k) => strings.includes(`<string name="${k}">`)) && /\.onEvent\(\(\) => \{ try \{ void router\?\.page\?\.line\?\.hangup\?\.\(\)/.test(read(REPO, 'apps', 'web', 'boot.mjs')),
    'call: its strings; the page ends the live call at {ev:"hangup"} (boot.mjs → the Line)');
  ok(/cm\.registerDefaultNetworkCallback\(watch\);/.test(cs) && /cm\.unregisterNetworkCallback\(watch\);/.test(cs) && /boolean changed = lastNet != null && !lastNet\.equals\(n\);/.test(cs)
    && /roam\(app, true\);/.test(cs) && /roam\(app, false\);/.test(cs) && /put\("ev", "network"\)/.test(jbl) && /onNetwork\(fn\)/.test(read(REPO, 'apps', 'web', 'boot.mjs')) && /LOCAL\?\.onNetwork\?\.\(netChanged\);/.test(read(REPO, 'apps', 'agent', 'ui.js')) && /try \{ CALL\.phone\?\.networkChanged\(\); \} catch \{\}/.test(read(REPO, 'apps', 'agent', 'ui.js')),
    'call: the default network watched while a call lasts; a change (not the first network) → {ev:"network"} → the page\'s network signal → its Phone restarts ICE at once');
  // Roaming: the activity watches the default network too (the page's relay session, its transfers), the receiver's page told.
  {
    const ui = read(REPO, 'apps', 'agent', 'ui.js'), pa = read(REPO, 'apps', 'web', 'platform-android.mjs'), rv = read(REPO, 'apps', 'web', 'receiver.mjs'), rj = java['Receiver.java'] ?? '';
    ok(/watchNetwork\(true\);/.test(ma) && /watchNetwork\(false\);/.test(ma) && /cm\.registerDefaultNetworkCallback\(netWatch\);/.test(ma) && /cm\.unregisterNetworkCallback\(netWatch\);/.test(ma)
      && /public void onAvailable\(Network n\) \{[\s\S]{0,200}boolean changed = !netFirst && !n\.equals\(netLast\);/.test(ma) && /public void onLost\(Network n\) \{[\s\S]{0,160}netChanged\(\);/.test(ma)
      && /private void netChanged\(\) \{\s*if \(bridge != null\) bridge\.network\(\);\s*Receiver\.network\(\);/.test(ma)
      && /onDestroy\(\) \{[\s\S]{0,400}watchNetwork\(false\);/.test(ma) && /onCreate\(Bundle saved\) \{[\s\S]{0,4000}watchNetwork\(true\);/.test(ma),
      'roaming: MainActivity watches the default network from onCreate to onDestroy: a new one (not the first) or the one in use lost → network() to its page and the receiver\'s');
    ok(/static void network\(\) \{\s*if \(state == RUNNING && page != null\) page\.network\(\);/.test(rj) && /void network\(\) \{\s*if \(port == null\) return;\s*try \{\s*post\(port, new JSONObject\(\)\.put\("ev", "network"\)\);/.test(jbl)
      && /\}, 'network'\);/.test(rv) && /carrier\.resume\(\{ network: true \}\)/.test(rv) && /m\.ev === 'network'/.test(pa),
      'roaming: {ev:"network"} to the receiver\'s page while it runs (its carrier pings its session at once); never kept for a late listener');
    ok(/for \(const ev of \['online', 'offline'\]\) globalThis\.addEventListener\?\.\(ev, netChanged\);/.test(ui) && /navigator\?\.connection\?\.addEventListener\?\.\('change', netConn\);/.test(ui)
      && /backend\.call\('POST', '\/api\/sync', \{ network: true \}\)/.test(ui) && /roam\(app, true\);/.test(cs),
      'roaming: one debounced page signal from the shell\'s {ev:"network"}, the browser\'s online, offline and connection change (its type or effectiveType only); CallService still watches during a call (the activity may be gone)');
  }
}
ok(!/onCreateOptionsMenu|onOptionsItemSelected|M_RELOAD|android\.view\.Menu|getActionBar/.test(code(ma)) && /void reload\(\) \{\s*if \(web != null\) web\.loadUrl\(START\);/.test(ma)
  && /case "reload":\s*\/\/[^\n]*\n\s*post\(to, ok\(id\)\);\s*main\.post\(activity::reload\);/.test(jbl)
  && /if \(!COLOUR\.matcher\(c\)\.matches\(\)\) \{\s*fail\(to, id, "bars",/.test(jbl) && /Pattern\.compile\("\^#\[0-9a-fA-F\]\{6\}\$"\)/.test(jbl)
  && /w\.setStatusBarColor\(colour\);\s*w\.setNavigationBarColor\(colour\);/.test(ma) && /SYSTEM_UI_FLAG_LIGHT_STATUS_BAR \| View\.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR/.test(ma)
  && /if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.R && w\.getInsetsController\(\) != null\) w\.getInsetsController\(\)\.setSystemBarsAppearance\(light \? LIGHT_BARS : 0, LIGHT_BARS\);/.test(ma),
  'no action bar: no menu; Reload is the page\'s (bridge "reload": answered, then the start loaded); the system bars in the page\'s background (bridge "bars", #rrggbb checked), the icons light or dark to match, Android 11+ through the insets controller too');
ok(/onShowFileChooser/.test(ma) && /ACTION_GET_CONTENT/.test(ma) && /boolean multiple = p\.getMode\(\) == FileChooserParams\.MODE_OPEN_MULTIPLE;/.test(ma) && /putExtra\(Intent\.EXTRA_ALLOW_MULTIPLE, multiple\)/.test(ma)
  && /if \(media != null\) tries\.addAll\(BigFiles\.galleryIntents\(multiple, media\.isEmpty\(\) \? null : media\)\);/.test(ma) && /if \(cb != null\) cb\.onReceiveValue\(chosen\(result, data\)\);/.test(ma) && /data\.getClipData\(\)/.test(ma),
  'files: a file input opens the system picker; multiple takes several (ClipData read: parseResult reads one); pictures or videos only (accept image/*): the gallery');
{
  // Big files: BigFiles and PhotoProvider.
  const bf = java['BigFiles.java'], pp = java['PhotoProvider.java'];
  ok(/path\.startsWith\("\/\.big\/"\) && bridge != null\) return bridge\.big\.range\(u, HEADERS\);/.test(ma) && ma.indexOf('bridge.big.range') < ma.indexOf('SAFE_PATH.matcher(path)')
    && /if \(!String\.valueOf\(st\[0\]\)\.equals\(u\.getQueryParameter\("size"\)\) \|\| !String\.valueOf\(st\[1\]\)\.equals\(u\.getQueryParameter\("mtime"\)\)\) return empty\(409/.test(bf)
    && /to - from \+ 1 > CHUNK\) return empty\(416/.test(bf) && /u\.getQueryParameter\(\"from\"\)/.test(bf) && !/\"range\"\.equalsIgnoreCase/.test(bf) && /docOf\(profile == null \? "p1" : profileChecked\(profile\), doc\)/.test(bf),
    'big files: a range of a doc this profile picked or took, at most 1 MiB, 409 once its size or time moved; before the page\'s own files');
  ok(/COLUMN_LAST_MODIFIED\)/.test(bf) && /c\.getLong\(di\) \* 1000/.test(bf) && /MediaStore\.MediaColumns\.DATE_MODIFIED/.test(bf),
    'big files: a doc\'s time is its last-modified, else the media store\'s DATE_MODIFIED (an edit seen on a resume: file_changed)');
  ok(/MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/.test(bf) && /IS_PENDING, 1\)/.test(bf) && /IS_PENDING, 0\)/.test(bf) && /static final int CHUNK = 1 << 20;/.test(bf) && /byte\[\] buf = new byte\[CHUNK\];\s*for \(int k; \(k = in\.read\(buf\)\) > 0; \) out\.write\(buf, 0, k\);/.test(bf)
    && /getNoBackupFilesDir\(\), "transfer"\), profile\)/.test(bf) && /r\.no\("land", "the copy into Downloads failed/.test(bf) && /Manifest\.permission\.WRITE_EXTERNAL_STORAGE\}, REQ_STORAGE/.test(bf),
    'big files: partials in private no-backup storage per profile; landed in Downloads through MediaStore, pending until whole, a 1 MiB buffer; Android 9 asks the storage permission; a failure said (land)');
  ok(/MediaStore\.ACTION_IMAGE_CAPTURE\)\.putExtra\(MediaStore\.EXTRA_OUTPUT, out\)/.test(bf) && /PhotoProvider\.uriOf\(f\.getName\(\)\)/.test(bf) && /requestPermissions\(new String\[\] \{Manifest\.permission\.CAMERA\}, REQ_CAMERA_PHOTO\)/.test(bf)
    && /if \(!keep\) stripLocation\(f\);/.test(bf) && /import android\.media\.ExifInterface;/.test(bf) && /TAG_GPS_LATITUDE/.test(bf) && /x\.saveAttributes\(\)/.test(bf)
    && /takePersistableUriPermission\(us\.get\(k\), Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/.test(bf) && /ACTION_OPEN_DOCUMENT/.test(bf),
    'big files: the system camera into the app\'s private files through PhotoProvider, CAMERA asked at the first photo, location tags removed unless kept (the platform\'s ExifInterface); the picker\'s read grant kept');
  ok(/if \(cameraApps\(\)\.isEmpty\(\)\) throw new SigeloBridge\.Refused\("no_camera", NO_CAMERA\);/.test(bf)
    && bf.indexOf('if (cameraApps().isEmpty())') < bf.indexOf('requestPermissions(new String[] {Manifest.permission.CAMERA}, REQ_CAMERA_PHOTO)') && /r\.no\("no_camera", NO_CAMERA\);/.test(bf) && !/no_camera_app/.test(bf),
    'big files: no camera app that can take the photo → refused no_camera before CAMERA is asked (and if the start still finds none)');
  // 0.1.23 (the stock Camera's own permissions revoked, another camera app installed: the stock one opened, said "allow Camera,
  // Nearby devices in Settings" and nothing was taken). Every camera app is found (an implicit capture intent reaches the
  // preinstalled one only on Android 11+: STILL_IMAGE_CAMERA too, then the capture activity by package), one whose own CAMERA is
  // off left out, each launched explicitly; several: the system's chooser; a refusal to start → no_camera (the page's own camera).
  { const cams = /private List<ComponentName> cameraApps\(\) \{([\s\S]*?)\n    \}\n/.exec(bf)?.[1] ?? '', sh = /private void shoot\(\) \{([\s\S]*?)\n    \}\n/.exec(bf)?.[1] ?? '';
    ok(/new String\[\] \{MediaStore\.ACTION_IMAGE_CAPTURE, MediaStore\.INTENT_ACTION_STILL_IMAGE_CAMERA\}/.test(cams) && /pm\.checkPermission\(Manifest\.permission\.CAMERA, p\) != PackageManager\.PERMISSION_GRANTED\) continue;/.test(cams)
      && /p\.equals\(activity\.getPackageName\(\)\)/.test(cams) && /new Intent\(MediaStore\.ACTION_IMAGE_CAPTURE\)\.setPackage\(p\)/.test(cams) && /ri\.activityInfo\.exported/.test(cams)
      && /each\[k\] = capture\(out\)\.setComponent\(apps\.get\(k\)\);/.test(sh) && /Intent\.createChooser\(each\[0\], "Take the photo with"\)\.putExtra\(Intent\.EXTRA_INITIAL_INTENTS, Arrays\.copyOfRange\(each, 1, each\.length\)\)/.test(sh)
      && /catch \(ActivityNotFoundException \| SecurityException e\) \{\s*pendingPhoto = null;\s*r\.no\("no_camera", NO_CAMERA\);/.test(sh) && !/resolveActivity\(/.test(code(bf))
      && /putExtra\(MediaStore\.EXTRA_OUTPUT, out\)\s*\.addFlags\(Intent\.FLAG_GRANT_WRITE_URI_PERMISSION \| Intent\.FLAG_GRANT_READ_URI_PERMISSION\);\s*i\.setClipData\(ClipData\.newRawUri\("", out\)\);/.test(bf),
      'camera: every camera app found (capture intent and STILL_IMAGE_CAMERA, then capture by package), one whose own CAMERA is off left out, this app never; each launched explicitly into PhotoProvider (one URI granted); several: the system\'s chooser; a refused start: no_camera'); }
  // The page's side: no_camera → its own viewfinder (getUserMedia, which MainActivity grants this origin), the frame kept through
  // voice-part and POST /api/transfers/keep as a doc, sent as a photo; else the plain line and the picker.
  { const ui = read(REPO, 'apps', 'agent', 'ui.js'), pg = read(REPO, 'apps', 'contact', 'page.mjs');
    ok(/if \(S\.transferSettings\?\.shot && typeof navigator\.mediaDevices\?\.getUserMedia === 'function'\) return shootHere\(target, who\);/.test(ui) && ui.includes("const NO_CAMERA_APP = t.k('No camera app answered. Pick a photo instead.');")
      && /backend\.call\('POST', '\/api\/transfers\/keep', \{ rec, name \}\)/.test(ui) && /'POST \/api\/transfers\/keep': \(b\) => serial\(/.test(pg) && /shot: docs && typeof host\.rec\?\.keep === 'function'/.test(pg),
      'camera: no camera app → the page\'s own viewfinder and shutter (the photo kept as a doc through voice-part and keep, sent as a photo), else "No camera app answered. Pick a photo instead." and the picker'); }
  ok(/setType\(gif \? "\*\/\*" : gallery \|\| m\.optBoolean\("images", false\) \? "image\/\*" : "\*\/\*"\)/.test(bf) && /if \(gif\) doc\.putExtra\(Intent\.EXTRA_MIME_TYPES, GIF_TYPES\);/.test(bf)
    && /static final String\[\] GIF_TYPES = \{"image\/gif", "video\/mp4", "video\/webm"\};/.test(bf) && /boolean gif = m\.optBoolean\("gif", false\), gallery = m\.optBoolean\("gallery", false\) && !gif, stills = gallery && m\.optBoolean\("stills", false\);/.test(bf)
    && /if \(gallery && !stills\) doc\.setType\("\*\/\*"\)\.putExtra\(Intent\.EXTRA_MIME_TYPES, MEDIA_TYPES\);/.test(bf),
    'big files: the picker for GIFs (and the MP4 and WebM messengers save them as) only when the page asks gif (the GIFs tab\'s From this phone), pictures only when it asks images (the gallery\'s photos alone with stills: a profile picture), any file otherwise (the composer\'s Files: the file manager)');
  // The composer's "Photos and videos": the gallery, never the file manager first (two choices that opened the same
  // picker): the system's photo picker (ACTION_PICK_IMAGES, no type: photos and videos, several up to the picker's limit) where
  // the phone has one, else ACTION_GET_CONTENT for image/* and video/* (the gallery apps answer it), the file manager last.
  ok(/if \(gallery\) tries\.addAll\(galleryIntents\(pendingPickMultiple, stills \? "image\/\*" : null\)\);/.test(bf) && /new Intent\(MediaStore\.ACTION_PICK_IMAGES\)/.test(bf)
    && /putExtra\(MediaStore\.EXTRA_PICK_IMAGES_MAX, Math\.max\(2, Math\.min\(PICK_MAX, MediaStore\.getPickImagesMaxLimit\(\)\)\)\)/.test(bf)
    && /if \(Build\.VERSION\.SDK_INT >= 33\) return true;/.test(bf) && /SdkExtensions\.getExtensionVersion\(Build\.VERSION_CODES\.R\) >= 2/.test(bf)
    && /new Intent\(Intent\.ACTION_GET_CONTENT\)[^;]*;\s*if \(typeOf != null\) g\.setType\(typeOf\);\s*else g\.setType\("\*\/\*"\)\.putExtra\(Intent\.EXTRA_MIME_TYPES, MEDIA_TYPES\);/.test(bf)
    && /static final String\[\] MEDIA_TYPES = \{"image\/\*", "video\/\*"\};/.test(bf) && /for \(Intent i : tries\) \{\s*try \{\s*activity\.startActivityForResult\(i, REQ_PICK\);\s*return;/.test(bf),
    'big files: gallery → the system\'s photo picker (Android 13+, or 11 and 12 with its update), else a gallery app (GET_CONTENT image/* and video/*), else the file manager; the first that answers');
  // The Me screen's picture (UI-API.md "Pictures"): the doc decoded here by ImageDecoder (HEIC, a photo too large for the page;
  // upright by its EXIF), brought to side px, laid on white, a JPEG; a format Android reads neither refused picture_format with its type.
  ok(/case "big-picture":\s*answer\(to, id, \(\) -> big\.picture\(m\)\.put\("id", id\)\);/.test(read(JAVA, 'SigeloBridge.java')) && /JSONObject picture\(JSONObject m\) throws Exception \{/.test(bf)
    && /ImageDecoder\.decodeBitmap\(src, \(dec, info, s\) -> \{/.test(bf) && /dec\.setTargetSize\(/.test(bf) && /c\.drawColor\(0xFFFFFFFF\);/.test(bf)
    && /CompressFormat\.JPEG, 90/.test(bf) && /throw new SigeloBridge\.Refused\("picture_format", format == null \? "not a picture this phone reads" : format\);/.test(bf)
    && /side < 16 \|\| side > PICTURE_SIDE_MAX/.test(bf) && /PICTURE_SIDE = 1024, PICTURE_SIDE_MAX = 2048/.test(bf),
    'big files: big-picture decodes a doc with ImageDecoder (HEIC too, upright), at most side (1024, ≤ 2048) px, on white, a JPEG; refused picture_format naming its type');
  // A picture too large to read (AND-1): over 100 megapixels by its header, refused before it is decoded; an OutOfMemoryError
  // (an Error, which answer()'s catch (Exception) misses) caught around the decode alone, the bitmaps freed: picture_large, not a crash.
  {
    const pic = bf.slice(bf.indexOf('JSONObject picture(JSONObject m)'), bf.indexOf('private String typeOfDoc('));
    ok(/PICTURE_PIXELS_MAX = 100_000_000L/.test(bf) && /if \(\(long\) iw \* ih > PICTURE_PIXELS_MAX\) throw new PictureTooLarge\(\);/.test(pic)
      && pic.indexOf('throw new PictureTooLarge()') < pic.indexOf('dec.setTargetSize(')
      && /catch \(PictureTooLarge e\) \{\s*throw new SigeloBridge\.Refused\("picture_large", tooLarge\);/.test(pic)
      && /catch \(Throwable e\) \{[^}]*if \(bm != null\) bm\.recycle\(\);\s*if \(out != null\) out\.recycle\(\);[^}]*if \(e instanceof Exception\) throw \(Exception\) e;[^}]*throw new SigeloBridge\.Refused\("picture_large", tooLarge\);/.test(pic)
      && /finally \{\s*if \(bm != null\) bm\.recycle\(\);\s*if \(out != null\) out\.recycle\(\);\s*\}/.test(pic)
      && (bf.match(/catch \(Throwable/g) ?? []).length === 1,
      'big files: big-picture refuses a picture over 100 megapixels by its header (before setTargetSize, never decoded) and an out-of-memory decode (catch Throwable there alone, the bitmaps freed): picture_large');
  }
  ok(/putExtra\(Intent\.EXTRA_ALLOW_MULTIPLE, pendingPickMultiple\)/.test(bf) && /getClipData\(\)/.test(bf) && /put\("docs", a\)\.put\("picked", picked\)/.test(bf) && /PICK_MAX = 16/.test(bf),
    'big files: several picked at once when the page asks multiple (EXTRA_ALLOW_MULTIPLE, the ClipData\'s items in order, at most 16) → {docs, picked}');
  ok(/MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/.test(bf) && /RELATIVE_PATH, !gallery \? Environment\.DIRECTORY_DOWNLOADS : video \? Environment\.DIRECTORY_MOVIES : Environment\.DIRECTORY_PICTURES\)/.test(bf) && /IS_PENDING, 1/.test(bf)
    && /if \(gallery && !t\.startsWith\("image\/"\) && !t\.startsWith\("video\/"\)\) throw new SigeloBridge\.Refused\("land"/.test(bf),
    'big files: a file landed or saved (Save to Downloads) goes into Downloads, Save to gallery (a photo or a video only) into Pictures or Movies, through MediaStore, pending until whole (no storage permission from Android 10)');
  ok(/Pattern\.compile\("\^\[0-9a-f\]\{32\}\(\\\\\.\[a-z0-9\]\{1,10\}\)\?\$"\)/.test(pp) && /getPathSegments\(\)\.size\(\) != 1/.test(pp) && /return new File\(BigFiles\.photos\(getContext\(\)\), n\);/.test(pp) && /File d = new File\(a\.getFilesDir\(\), "photos"\);/.test(bf) && (pp.match(/throw new UnsupportedOperationException/g) ?? []).length === 3
    && /getMimeTypeFromExtension\(n\.substring\(dot \+ 1\)\.toLowerCase\(Locale\.ROOT\)\)/.test(pp) && /"application\/octet-stream"/.test(pp),
    'PhotoProvider: one name shape (32 hex, an optional short lowercase extension) in files/photos (private, never cleared by Android), its type by that extension; no insert, delete or update');
  ok(/String ext = dot > 0 \? name\.substring\(dot\)\.toLowerCase\(Locale\.ROOT\) : "";\s*String doc = newToken\(\), file = doc \+ \(ext\.matches\("\\\\\.\[a-z0-9\]\{1,10\}"\) \? ext : ""\);/.test(bf) && /u = where\.startsWith\("f:"\) \? PhotoProvider\.uriOf\(where\.substring\(2\)\)/.test(bf)
    && /setDataAndType\(u, typeOf\(clean\(m\.optString\("name"\)\)\)\)\.addFlags\(Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/.test(bf),
    'big files: a received file\'s Open (boot.mjs openFile): big-keep beside the photos under its extension, big-open through PhotoProvider with its type and a read grant');
  {
    // Share… on a message (share-out): a text as EXTRA_TEXT, or a file kept here (big-keep, "f:") as its PhotoProvider URI with
    // a read grant the chooser carries (ClipData); nothing picked elsewhere (a "u:" doc) goes out; the op is the page's.
    const si = /Intent shareIntent\(JSONObject m\) throws SigeloBridge\.Refused \{([\s\S]*?)\n    \}\n/.exec(bf)?.[1] ?? '';
    const so = /private void shareOut\(WebMessagePort to, int id, JSONObject m\) \{([\s\S]*?)\n    \}\n/.exec(jbl)?.[1] ?? '';
    ok(/if \(!where\.startsWith\("f:"\)\) throw new SigeloBridge\.Refused\("share"/.test(si) && /PhotoProvider\.uriOf\(where\.substring\(2\)\)/.test(si)
      && /putExtra\(Intent\.EXTRA_STREAM, u\)\.addFlags\(Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/.test(si) && /i\.setClipData\(ClipData\.newRawUri\(name, u\)\)/.test(si) && !/FLAG_GRANT_WRITE|PERSISTABLE/.test(si)
      && /text\.length\(\) > SHARE_OUT_MAX/.test(so) && /putExtra\(Intent\.EXTRA_TEXT, text\)/.test(so) && /big\.shareIntent\(m\)/.test(so) && /Intent\.createChooser\(send, null\)/.test(so)
      && /case "share-out":\s*shareOut\(to, id, m\);/.test(jbl) && ops.includes('share-out') && /static final int SHARE_OUT_MAX = 100_000;/.test(jbl) && /export const SHARE_OUT_MAX = 100_000;/.test(pa),
      'share-out: a message\'s text (EXTRA_TEXT, at most SHARE_OUT_MAX) or a file kept here (its PhotoProvider URI, read granted through the chooser\'s ClipData, never write) to the system\'s share sheet');
  }
  ok(/requestPermissions\(new String\[\] \{Manifest\.permission\.RECORD_AUDIO\}, REQ_MIC\)/.test(bf) && /shouldShowRequestPermissionRationale\(Manifest\.permission\.RECORD_AUDIO\)/.test(bf) && /r\.no\("mic_blocked", MIC_BLOCKED\)/.test(bf)
    && /r\.no\("mic_permission", MIC_OFF\)/.test(bf) && /ACTION_APPLICATION_DETAILS_SETTINGS, Uri\.fromParts\("package", activity\.getPackageName\(\), null\)/.test(bf)
    && /if \(!s\.startsWith\("content:\/\/media\/"\)\) throw new SigeloBridge\.Refused\("big", "uri: a file that landed in Downloads"\);/.test(bf),
    'voice: RECORD_AUDIO asked at a tap (mic), asked again after a refusal while Android shows its dialog, then mic_blocked; app-settings opens the app\'s settings page; big-url takes landed files only');
  {
    // Letting go (does a picture sent stay on the phone?): big-forget deletes a file kept in cache/photos (or releases a picked
    // file's grant) once no other doc names it; forget-profile lets go every doc of the profile; at a start a temp copy (Open,
    // Share… of a received file) after a day and a file no doc names after an hour are deleted. The camera writes into the
    // cache only (PhotoProvider): nothing of ours goes into MediaStore but a landing in Downloads (big-land).
    const lg = /private void letGo\(List<String> keys\) \{([\s\S]*?)\n    \}\n/.exec(bf)?.[1] ?? '', lo = /private static void letGoOf\(Context c, SharedPreferences\.Editor e, String where\) \{([\s\S]*?)\n    \}\n/.exec(bf)?.[1] ?? '';
    const sw = /static void sweep\(Context c\) \{([\s\S]*?)\n    \}\n/.exec(bf)?.[1] ?? '', fp = /void forget\(String profile\) \{([\s\S]*?)\n    \}\n/.exec(bf)?.[1] ?? '';
    ok(/case "big-forget":\s*answer\(to, id, \(\) -> big\.forgetDoc\(m\)\.put\("id", id\)\);/.test(jbl) && ops.includes('big-forget')
      && /still\.add\(\(String\) w\)\) letGoOf\(activity, e, \(String\) w\);/.test(lg) && /!dropping\.contains\(x\.getKey\(\)\)/.test(lg)
      && /new File\(photos\(c\), f\)\.delete\(\);/.test(lo) && /HEX32\.matcher\(f\.substring\(0, 32\)\)\.matches\(\) \|\| f\.indexOf\('\/'\) >= 0\) return;/.test(lo)
      && /releasePersistableUriPermission\(Uri\.parse\(where\.substring\(2\)\), Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/.test(lo)
      && /letGo\(keys\);/.test(fp) && /STALE_MS = 24L \* 3600 \* 1000;/.test(bf) && /ORPHAN_MS = 3600L \* 1000;/.test(bf)
      && /named\.contains\("f:" \+ f\.getName\(\)\) \|\| now - f\.lastModified\(\) <= ORPHAN_MS\) continue;/.test(sw) && /stale\.add\("f:"/.test(sw)
      && /if \(saved == null\) BigFiles\.sweep\(this\);/.test(ma) && /if \(m\.optBoolean\("temp", false\)\) e\.putLong\("tmp\." \+ file/.test(bf)
      && /for \(File f : was\) \{[\s\S]*?f\.renameTo\(new File\(photos\(c\), f\.getName\(\)\)\)/.test(sw)
      && (Object.values(java).map(code).join('\n').match(/MediaStore\.(Images|Video)\.\w+/g) ?? []).length === 2
      && /private void landQ\(File f, String name, boolean gallery, Reply r\) \{[\s\S]*?MediaStore\.Video\.Media\.EXTERNAL_CONTENT_URI : MediaStore\.Images\.Media\.EXTERNAL_CONTENT_URI/.test(bf),
      'letting go: big-forget deletes a kept file (32-hex name, no slash) or releases a picked file\'s grant once no other doc names it; forget-profile lets go each doc; at a start the old cache/photos moved into files/photos, a temp copy after a day and an unnamed file after an hour deleted; the gallery only through big-land gallery (Save to gallery)');
    // Nothing else writes to Downloads either: a file received is kept by the app (transfer-web.mjs land → big-keep, saved
    // doc:…); MediaStore.Downloads and the public folders appear only in big-land (landQ, landLegacy: Android 9); the page
    // sends big-land from platform-android.mjs land() alone, and calls that only from boot.mjs saveFile (the operator's Save
    // to Downloads, Save to gallery, a backup).
    // The page's JavaScript with its comments blanked (its strings kept: the op's name is one).
    const jall = Object.values(java).map(code).join('\n'), web = (f) => read(REPO, ...f.split('/')).replace(/\/\*[\s\S]*?\*\/|(^|[\s;])\/\/[^\n]*/g, (m, pre) => pre ?? ' ');
    const pages = [...readdirSync(join(REPO, 'apps', 'web')).filter((n) => n.endsWith('.mjs') && !n.startsWith('test-')).map((n) => `apps/web/${n}`),
      ...readdirSync(join(REPO, 'apps', 'contact')).filter((n) => n.endsWith('.mjs') && !n.startsWith('test-') && !n.startsWith('gen-')).map((n) => `apps/contact/${n}`), 'apps/agent/ui.js'];
    const landers = pages.filter((f) => /\bbig\.land\(|\.land\(part\b/.test(web(f))), senders = pages.filter((f) => /'big-land'/.test(web(f).replace(/export const OPS = Object\.freeze\(\[[^\]]*\]\)/, '')));
    const tw = web('apps/contact/transfer-web.mjs'), ioLand = /async land\(r\) \{([^\n]*)\}/.exec(tw)?.[1] ?? '';
    ok((jall.match(/MediaStore\.Downloads\.\w+/g) ?? []).length === 1 && (jall.match(/Environment\.DIRECTORY_DOWNLOADS/g) ?? []).length === 2 && (jall.match(/getExternalStoragePublicDirectory/g) ?? []).length === 1
      && /private void landQ\([\s\S]*?MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/.test(bf) && /private void landLegacy\([\s\S]*?Environment\.DIRECTORY_DOWNLOADS[\s\S]*?getExternalStoragePublicDirectory\(where\)/.test(bf)
      && JSON.stringify(landers) === '["apps/web/boot.mjs"]' && /async function saveFile\(name, bytes, \{ gallery = false \} = \{\}\) \{[\s\S]*?await big\.land\(part, name, \{ gallery \}\)/.test(web('apps/web/boot.mjs'))
      && JSON.stringify(senders) === '["apps/web/platform-android.mjs"]' && /big\.keep\(r\.id, r\.name\)/.test(ioLand) && !/\.land\(/.test(ioLand),
      `nothing else writes to Downloads: a file received kept by the app (webIo land → big-keep); MediaStore.Downloads and the public folders only in big-land; big-land called only by boot.mjs saveFile (the operator's Save) (${JSON.stringify([landers, senders])})`);
  }
  ok(/FLAG_KEEP_SCREEN_ON/.test(bf) && /if \(bridge != null && bridge\.big\.permission\(req, grants\)\) return;/.test(ma) && /if \(bridge != null && bridge\.bigResult\(req, result, data\)\) return;/.test(ma),
    'big files: the screen kept on while a transfer moves; the picker\'s, camera\'s and permissions\' answers routed to BigFiles');
}
ok(/r\.hasGesture\(\)/.test(ma) && /ACTION_VIEW/.test(ma) && /CATEGORY_BROWSABLE/.test(ma), 'links: elsewhere opens in the browser, on a tap');
ok(/setEndpointIdentificationAlgorithm\("HTTPS"\)/.test(java['SigeloBridge.java']) && /getDefaultHostnameVerifier\(\)\.verify\(host/.test(java['SigeloBridge.java']) && /setInstanceFollowRedirects\(false\)/.test(java['SigeloBridge.java'])
  && !/TrustManager|setHostnameVerifier|ALLOW_ALL/.test(code(java['SigeloBridge.java'])), 'network: TLS names checked twice, no custom trust, no redirect followed');
// Per profile: removing a profile deletes all three of its
// aliases (a remote profile seals its control identity under alias 0 as well as its text under alias 2); the
// menu's form switch, which erased everything, is gone.
const jb = java['SigeloBridge.java'];
const forgetBody = /static void forgetProfile\(String profile\) \{([\s\S]*?)\n    \}/.exec(jb)?.[1] ?? '';
ok(/for \(int a = 0; a < ALIASES\.length; a\+\+\) deleteKey\(alias\(profile, a\)\);/.test(forgetBody) && !/switchTo|WebStorage|M_SWITCH|M_FORGET/.test(code(jb) + code(java['MainActivity.java'])),
  'forget-profile: every alias of that profile deleted; no form switch erasing all profiles');
ok(/P1\.equals\(profile\) \? ALIASES\[a\] : "sigelo-" \+ profile \+ SUFFIXES\[a\]/.test(jb) && /\{"-identity", "-identity-full", "-control"\}/.test(jb) && /"\^p\[1-9\]\[0-9\]\{0,2\}\$"/.test(jb)
  && /m\.optString\("profile", P1\)/.test(jb), 'keystore: p1 keeps the three aliases of before; profile <id> sigelo-<id>-identity, -identity-full, -control; the profile id checked, p1 when none is named');
ok(/out\[0\] = \(byte\) \(name\.length == 0 \? 1 : 2\);/.test(jb) && /if \(!P1\.equals\(profile\)\) throw new Refused\("sealed", "sealed for another profile"\);/.test(jb)
  && /if \(!owner\.equals\(profile\) && !owner\.startsWith\(profile \+ ":"\)\) throw new Refused\("sealed", "sealed for another profile"\);/.test(jb) && /\(P1\.equals\(profile\) \? "" : " " \+ profile\)/.test(jb),
  'keystore: blob version 1 for p1 (as before), version 2 naming the profile for the others, the AAD naming it; a blob opens in its own profile only');
// Several computers in a profile, one blob each under the profile's aliases (no alias per computer).
ok(/"\^c\[1-9\]\[0-9\]\{0,2\}\$"/.test(jb) && /m\.optString\("computer", C1\)/.test(jb) && /String owner = C1\.equals\(computer\) \? \(P1\.equals\(profile\) \? "" : profile\) : profile \+ ":" \+ computer;/.test(jb)
  && /seal\(kind, m\.optBoolean\("full", false\), profile, computer, data\) : open\(kind, profile, computer, data\)/.test(jb) && /: " " \+ profile \+ " " \+ computer;/.test(jb),
  'keystore (computers): the computer id checked, c1 when none is named; another computer\'s blob version 2 naming "<profile>:<computer>", the AAD naming it; no alias per computer');
ok(!/now != null && !now\.equals\(want\)/.test(jb) && /if \(!want\.equals\(mode\(\)\)\) prefs\.edit\(\)\.putString\("mode", want\)\.commit\(\);/.test(jb), 'mode: set by each profile\'s first run (no refusal of the other form)');
ok(/setUserAuthenticationRequired\(true\)/.test(java['SigeloBridge.java']) && /BLOCK_MODE_GCM/.test(java['SigeloBridge.java']) && /setKeySize\(256\)/.test(java['SigeloBridge.java']) && /"AndroidKeyStore"/.test(java['SigeloBridge.java']),
  'keystore: AES-256-GCM in AndroidKeyStore; FULL under the screen lock');
{
  const types = [...ma.matchAll(/TYPES\.put\("(\w+)"/g)].map((m) => m[1]);
  const AS = await import(pathToFileURL(join(HERE, 'assets.mjs')).href);
  const exts = [...new Set((await AS.files()).map(([p]) => p.split('.').at(-1)))];
  ok(exts.every((x) => types.includes(x)) && (await AS.files()).every(([p]) => /^[A-Za-z0-9._@/-]{1,200}$/.test(p) && !p.includes('..')), `assets: every file of the page has a type MainActivity serves, and a name it accepts (${exts})`);
  // One source of every file: copy.mjs's walk (assets.mjs names no repository path of its own), and a graph that does not
  // resolve stops the copy.
  const asText = read(HERE, 'assets.mjs').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');
  ok(!/\bts\/|contact\/|node_modules|agent\//.test(asText) && /C\.walk\(map \?\? C\.importMap\(\)\)/.test(asText), 'assets.mjs: every source from copy.mjs\'s walk; no repository path of its own (ts/, contact/, agent/, node_modules)');
  const C = await import(pathToFileURL(join(REPO, 'apps', 'web', 'copy.mjs')).href);
  let thrown = '';
  try { await AS.files(C.importMap('<script type="importmap">{"imports":{}}</script>')); } catch (e) { thrown = e.message; }
  ok(/the page's import graph does not resolve: .*sigelo/.test(thrown), `assets.mjs: a file missing from the import graph stops it (${thrown.slice(0, 120)})`);
  // The version (one source): apps/agent/package.json, vendored as vendor/package.json (About reads it), is build.gradle's versionName.
  const agentPkg = join(REPO, 'apps', 'agent', 'package.json'), agentV = JSON.parse(read(agentPkg)).version, gradleV = /versionName '([^']+)'/.exec(read(HERE, 'app', 'build.gradle'))?.[1];
  const shipped = (await AS.files()).find(([p]) => p === 'vendor/package.json');
  ok(gradleV === agentV && shipped && C.sourceOf('vendor/package.json') === agentPkg && (!existsSync(shipped[1]) || readFileSync(shipped[1]).equals(readFileSync(agentPkg))),
    `version: app/build.gradle's versionName is apps/agent/package.json's (${gradleV} / ${agentV}); the page ships vendor/package.json from it, byte for byte`);
  // The photo editor (apps/agent/ui-photo.mjs): ui.js imports it beside itself (vendor/), so the APK carries it, as it is.
  { const pe = (await AS.files()).find(([p]) => p === 'vendor/ui-photo.mjs'), ui = read(REPO, 'apps', 'agent', 'ui.js');
    ok(pe && C.sourceOf('vendor/ui-photo.mjs') === join(REPO, 'apps', 'agent', 'ui-photo.mjs') && /lazy\(new URL\('ui-photo\.mjs', ME_URL/.test(ui),
      'photo editor: vendor/ui-photo.mjs in the page\'s files (from apps/agent/ui-photo.mjs), ui.js imports it beside itself'); }
  // The emoji data (apps/agent/ui-emoji.mjs, tools/emoji/build.mjs): ui.js imports it beside itself at the first open of a picker.
  { const em = (await AS.files()).find(([p]) => p === 'vendor/ui-emoji.mjs'), ui = read(REPO, 'apps', 'agent', 'ui.js');
    ok(em && C.sourceOf('vendor/ui-emoji.mjs') === join(REPO, 'apps', 'agent', 'ui-emoji.mjs') && /lazy\(new URL\('ui-emoji\.mjs', ME_URL/.test(ui),
      'emoji: vendor/ui-emoji.mjs in the page\'s files (from apps/agent/ui-emoji.mjs), ui.js imports it beside itself'); }
  if (existsSync(AS.OUT)) {
    let out = '';
    try { out = execFileSync(process.execPath, [join(HERE, 'assets.mjs'), '--check'], { encoding: 'utf8' }); } catch (e) { out = String(e.stdout); }
    ok(/^ok /m.test(out), `assets/web/: as assets.mjs writes it (${out.trim().split('\n').at(-1)})`);
  } else console.log('note: assets/web/ not there yet (node apps/android/assets.mjs); not compared');
}

// Where an android.jar is at hand (SIGELO_ANDROID_JAR; a JDK's javac on PATH or in JAVA_HOME): the Java
// compiled against it, with R and the lambda bootstrap stubbed (D8 desugars lambdas in a real build).
// Against platform 35 it must compile clean; against 28 (minSdk) only version-guarded calls may miss.
if (process.env.SIGELO_ANDROID_JAR) {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'javac') : 'javac';
  const t = mkdtempSync(join(tmpdir(), 'sigelo-javac-'));
  try {
    const names = [...read(MAIN, 'res', 'values', 'strings.xml').matchAll(/<string name="(\w+)"/g)].map((m) => m[1]);
    mkdirSync(join(t, 'src', 'java', 'lang', 'invoke'), { recursive: true });
    const drawables = readdirSync(join(MAIN, 'res', 'drawable')).map((f) => f.replace(/\.xml$/, ''));
    writeFileSync(join(t, 'src', 'R.java'), `package io.sigelo.app;\npublic final class R { public static final class string {\n${names.map((n, i) => `public static final int ${n} = ${0x7f0f0000 + i};`).join('\n')}\n}\npublic static final class drawable {\n${drawables.map((n, i) => `public static final int ${n} = ${0x7f080000 + i};`).join('\n')}\n} }\n`);
    writeFileSync(join(t, 'src', 'java', 'lang', 'invoke', 'LambdaMetafactory.java'), 'package java.lang.invoke;\npublic final class LambdaMetafactory { public static CallSite metafactory(MethodHandles.Lookup c, String n, MethodType t, MethodType s, MethodHandle i, MethodType r) { return null; } }\n');
    let out = '';
    try {
      out = execFileSync(javac, ['-Xlint:all', '-Xlint:-options', '-Xlint:-deprecation', '-source', '8', '-target', '8', '-bootclasspath', process.env.SIGELO_ANDROID_JAR, '-d', join(t, 'out'),
        join(t, 'src', 'R.java'), join(t, 'src', 'java', 'lang', 'invoke', 'LambdaMetafactory.java'), ...Object.keys(java).map((f) => join(JAVA, f))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { out = `${e.stdout ?? ''}${e.stderr ?? e.message}`; }
    const errors = [...out.matchAll(/^(\S+\.java):(\d+): error: (.*)$/gm)];
    const guarded = errors.every(([, f, l]) => /SDK_INT >= Build\.VERSION_CODES\.\w+\)/.test(read(f).split('\n')[Number(l) - 1]));
    ok(!/warning|error/.test(out) || (errors.length > 0 && guarded && !/warning/.test(out)), `javac against ${rel(process.env.SIGELO_ANDROID_JAR)}: ${errors.length ? `${errors.length} missing, each behind an SDK_INT check` : 'clean'} (${out.trim().split('\n').slice(0, 3).join(' | ')})`);
  } finally { rmSync(t, { recursive: true, force: true }); }
}

// ================================================================ F-Droid (FDROID.md)
// The store listing F-Droid reads from <subdir>/fastlane (subdir: apps/android/app, so its version
// check finds app/build.gradle), the icon it cannot take from our XML-only launcher icon, and the
// draft recipe for fdroiddata: what it builds is what CI builds, without the relay or the tests.
{
  const FL = join(HERE, 'app', 'fastlane', 'metadata', 'android', 'en-US');
  const txt = (f) => (existsSync(join(FL, f)) ? read(FL, f) : '');
  const len = (s) => [...s.trimEnd()].length;
  ok(len(txt('title.txt')) > 0 && len(txt('title.txt')) <= 50 && len(txt('short_description.txt')) > 0 && len(txt('short_description.txt')) <= 80
    && len(txt('full_description.txt')) > 0 && len(txt('full_description.txt')) <= 4000,
    `fastlane: title ≤ 50, short ≤ 80, full ≤ 4000 characters (${len(txt('title.txt'))}, ${len(txt('short_description.txt'))}, ${len(txt('full_description.txt'))})`);
  const logs = existsSync(join(FL, 'changelogs')) ? readdirSync(join(FL, 'changelogs')) : [];
  ok(logs.length > 0 && logs.every((f) => /^[1-9]\d*\.txt$/.test(f) && len(txt(`changelogs/${f}`)) > 0 && len(txt(`changelogs/${f}`)) <= 500), `fastlane: changelogs/<versionCode>.txt, each ≤ 500 characters (${logs})`);
  ok(!/A2A|\bTODO\b/i.test(['title.txt', 'short_description.txt', 'full_description.txt', ...logs.map((f) => `changelogs/${f}`)].map(txt).join('\n')), 'fastlane: no placeholder, no protocol jargon in the listing');
  let icon = '';
  try { icon = execFileSync(process.execPath, [join(HERE, 'icon.mjs'), '--check'], { encoding: 'utf8' }); } catch (e) { icon = String(e.stdout); }
  ok(/^ok /m.test(icon), `fastlane: images/icon.png is assets/brand/app-icon.svg as icon.mjs draws it (${icon.trim()})`);

  const yml = join(HERE, 'fdroid', 'io.sigelo.app.yml');
  let d = null, why = '';
  try {
    d = JSON.parse(execFileSync('python3', ['-c', `import sys,yaml,json
class L(yaml.SafeLoader): pass
def m(loader, node, deep=False):
    keys=[loader.construct_object(k, deep=deep) for k,_ in node.value]
    if len(keys)!=len(set(map(str,keys))): raise SystemExit('duplicate key in '+str(node.start_mark))
    return yaml.SafeLoader.construct_mapping(loader, node, deep)
L.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, m)
print(json.dumps(yaml.load(open(sys.argv[1]), Loader=L)))`, yml], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (e) { why = e.code === 'ENOENT' || /No module named/.test(String(e.stderr)) ? 'skip' : String(e.stderr || e.message); }
  if (why === 'skip') console.log('note: no python3 with PyYAML here: the F-Droid draft not parsed');
  else {
    const app = read(MAIN, '..', '..', 'build.gradle'), code = Number(/versionCode (\d+)/.exec(app)?.[1]), b = d?.Builds?.at(-1) ?? {};
    const steps = [...(b.sudo ?? []), ...(b.prebuild ?? []), ...(b.build ?? [])].join('\n');
    ok(d !== null && /applicationId 'io\.sigelo\.app'/.test(app) && d.License === 'AGPL-3.0-only' && /^GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3,/.test(read(REPO, 'relay', 'LICENSE')) && d.RepoType === 'git'
      && d.Repo === 'https://github.com/csigelo/sigelo-apps.git' && d.SourceCode === 'https://github.com/csigelo/sigelo-apps', `fdroid draft: io.sigelo.app, AGPL-3.0-only (the apps repository's LICENSE), the public apps repository (${why.trim().slice(0, 200)})`);
    // fdroiddata wants the tag's full commit hash, not the tag (its merge request checklist).
    ok(b.subdir === 'apps/android/app' && /^[0-9a-f]{40}$/.test(b.commit ?? '') && Number.isInteger(b.versionCode) && b.versionCode >= code
      && d.CurrentVersion === b.versionName && d.CurrentVersionCode === b.versionCode && logs.includes(`${b.versionCode}.txt`) && d.AuthorName === 'sigelo',
      `fdroid draft: subdir app, the tag's full commit hash, versionCode ≥ build.gradle's (${b.versionCode} ≥ ${code}), current = last build, its changelog there, AuthorName`);
    ok(d.AutoUpdateMode === 'Version' && /^Tags \^v/.test(d.UpdateCheckMode ?? '') && JSON.stringify(b.gradle) === '[true]' && !b.output && !b.scanignore && !b.scandelete && !b.srclibs,
      'fdroid draft: Tags update check, auto-update on Version; the default flavour and output; no scanignore, scandelete or srclib');
    const node = /N=node-v(\d+)\.(\d+)\.(\d+)-linux-x64\.tar\.xz/.exec(steps), wf = read(REPO, '.github', 'workflows', 'android.yml');
    ok(node && new RegExp(`nodejs\\.org/dist/v${node[1]}\\.${node[2]}\\.${node[3]}/\\$N`).test(steps) && /H=[0-9a-f]{64}\n/.test(steps) && /sha256sum -c -/.test(steps)
      && wf.includes(`node-version: '${node[1]}'`), `fdroid draft: Node pinned by SHA-256, the major CI uses (${node?.[1]})`);
    ok((b.prebuild ?? []).every((s) => /^(cd [./a-z]+|npm ci --ignore-scripts)$/.test(s)) && !/npx tsc/.test(steps) && /node apps\/android\/assets\.mjs/.test(steps)
      && !/relay|adapters|test-|curl .*(npmjs|github)|git clone/.test(steps.replace(/nodejs\.org/, '')), 'fdroid draft: prebuild only fetches (npm ci, no script; sigelo comes built from npm); build runs assets.mjs; no relay, adapter or test');
    {
      // The recipe's steps walked over this tree from the subdir (each block starts there, its commands joined):
      // each cd lands on a directory, npm ci where a package.json and its lockfile are, tsc where a tsconfig.json is,
      // assets.mjs the file it names; and every directory copy.mjs reads from (node_modules, dist) made by one of them.
      const problems = [], made = new Set();
      for (const block of [b.prebuild ?? [], b.build ?? []]) {
        let cwd = join(REPO, b.subdir ?? '');
        for (const step of block) {
          let m;
          if ((m = /^cd (\S+)$/.exec(step))) { cwd = join(cwd, m[1]); if (!existsSync(cwd) || !statSync(cwd).isDirectory()) problems.push(`${step}: ${rel(cwd)} is not a directory`); }
          else if (step === 'npm ci --ignore-scripts') { if (!['package.json', 'package-lock.json'].every((f) => existsSync(join(cwd, f)))) problems.push(`${step} in ${rel(cwd)}: no package.json and package-lock.json`); made.add(rel(join(cwd, 'node_modules'))); }
          else if (step === 'npx tsc') {
            const tc = join(cwd, 'tsconfig.json');
            if (!existsSync(tc)) problems.push(`${step} in ${rel(cwd)}: no tsconfig.json`);
            else made.add(rel(join(cwd, /"outDir"\s*:\s*"([^"]+)"/.exec(read(tc))?.[1] ?? '.')));
          } else if ((m = /^node (\S+\.mjs)$/.exec(step))) { if (join(cwd, m[1]) !== join(HERE, 'assets.mjs')) problems.push(`${step} in ${rel(cwd)}: not apps/android/assets.mjs`); }
          else problems.push(`${step}: not a step this check knows`);
        }
      }
      const froms = [...read(REPO, 'apps', 'web', 'copy.mjs').matchAll(/\['vendor\/[^']*', (?:'([^']+)'|\[('[^\]]+')\])\]/g)].flatMap((x) => x[1] ? [x[1]] : [...x[2].matchAll(/'([^']+)'/g)].map((y) => y[1]));
      const roots = [...new Set(froms.map((f) => /^(.*?\/(?:node_modules|dist))\//.exec(f)?.[1]).filter(Boolean))];
      for (const r of roots) if (!made.has(r)) problems.push(`${r}: copy.mjs reads it, no step of the recipe makes it`);
      ok(problems.length === 0 && roots.length >= 1 && froms.length >= 8,
        `fdroid draft: its prebuild and build steps walk this tree from ${b.subdir} (cd, npm ci, tsc, assets.mjs); copy.mjs's ${roots.join(', ')} each made by a step (${problems.join('; ')})`);
    }
    const mr = existsSync(join(HERE, 'fdroid', 'MR.md')) ? read(HERE, 'fdroid', 'MR.md') : '';
    ok(/^## Title\n\nNew app: sigelo$/m.test(mr) && /\/label ~"New App"/.test(mr) && /fdroid build --on-server -v -l io\.sigelo\.app/.test(mr) && !/A2A|\bTODO\b/.test(mr),
      'fdroid MR.md: "New app: sigelo", the template\'s label, the local fdroid build step; no jargon, no placeholder left but the run URL');
    // Route B (FDROID.md): F-Droid builds, then publishes our signed APK only if it matches.
    ok(d.Binaries === 'https://github.com/csigelo/sigelo-apps/releases/download/v%v/sigelo-%v.apk' && d.AllowedAPKSigningKeys === APK_CERT,
      `fdroid draft: Binaries is the release's sigelo-<v>.apk, AllowedAPKSigningKeys our certificate (${d.AllowedAPKSigningKeys})`);
    const jdk = /java-version: '(\d+)'/.exec(wf)?.[1], J = `/usr/lib/jvm/java-${jdk}-openjdk-amd64/bin`;
    ok(jdk && (b.sudo ?? []).includes(`J=${J}`) && (b.sudo ?? []).some((c) => c.includes(`openjdk-${jdk}-jdk-headless`))
      && ['java', 'javac'].every((t) => (b.sudo ?? []).includes(`update-alternatives --set ${t} $J/${t}`)) && /sourceCompatibility JavaVersion\.VERSION_17/.test(app),
      `fdroid draft: F-Droid's java and javac set to the JDK major CI builds with (${jdk}); class files for 17 on both`);
  }
}

// ================================================================ reproducible: the ceremony and the compare run
// The signed APK must be CI's unsigned one plus the signature block, nothing else moved: apksigner
// realigns stored entries unless told not to, and then F-Droid's signature copy fails (v0.1.10).
{
  const cer = read(REPO, 'release', 'apk-ceremony.md');
  ok(/apksigner sign [^`]*--alignment-preserved/.test(cer.replace(/\\\n\s*/g, ' ')) && /s\[:cd\]==u\[:cd\]/.test(cer),
    'apk-ceremony: apksigner sign --alignment-preserved, then the signed APK checked to begin with the unsigned one');
  const rp = join(REPO, '.github', 'workflows', 'android-reproduce.yml'), r = existsSync(rp) ? read(rp) : '';
  const ru = [...r.matchAll(/^\s*-?\s*uses:\s*(\S+)(.*)$/gm)];
  let y = null;
  try {
    y = JSON.parse(execFileSync('python3', ['-c', `import sys,yaml,json
d=yaml.safe_load(open(sys.argv[1]))
print(json.dumps({'on': sorted(str(k) for k in d[True]), 'jobs': {k: {'coe': v.get('continue-on-error'), 'steps': [s.get('continue-on-error') for s in v['steps']]} for k, v in d['jobs'].items()}}))`, rp], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (e) { y = e.code === 'ENOENT' || /No module named/.test(String(e.stderr)) ? 'skip' : null; }
  ok(r && ru.length >= 5 && ru.every((u) => /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(u[1]) && /# v\d/.test(u[2])) && !/\bsecrets\./.test(r)
    && /^permissions:\s*\{\}\s*$/m.test(r) && [...r.matchAll(/^\s+permissions:(.*)$/gm)].every((m) => /^\s*\{\s*contents: read\s*\}\s*$/.test(m[1])) && !/\$\{\{\s*(github\.event|inputs)\.[^}]*\}\}/.test(r.split('\n').filter((l) => !/^\s*(ref|REF|EXPECT):/.test(l)).join('\n'))
    && (y === 'skip' || (y?.on?.join() === 'workflow_dispatch' && Object.values(y.jobs).every((j) => j.coe === true && j.steps.every((c) => c === true)))),
    'android-reproduce: dispatch only, every job and step continue-on-error (a report, never a red run); actions pinned; no secret; inputs only through env');
  ok(/exit 0\s*$/.test(r.trimEnd() + '\n') && /temurin-17, temurin-21, debian-21, debian-17/.test(r) && /apksigcopier"? compare --unsigned/.test(r) && /--alignment-preserved/.test(r),
    'android-reproduce: four JDKs, the F-Droid signature copy, a verdict that always ends the run');
}

// ================================================================ the workflow
{
  const wf = read(REPO, '.github', 'workflows', 'android.yml');
  const uses = [...wf.matchAll(/^\s*-?\s*uses:\s*(\S+)(.*)$/gm)];
  ok(uses.length >= 4 && uses.every((u) => /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(u[1]) && /# v\d/.test(u[2])), `workflow: every action pinned by a commit SHA, its version in a comment (${uses.map((u) => u[1].split('@')[0])})`);
  ok(!/\bsecrets\./.test(wf) && !/pull_request_target|workflow_run/.test(wf) && /^permissions:\s*\{\}\s*$/m.test(wf) && [...wf.matchAll(/^\s+permissions:(.*)$/gm)].every((m) => /^\s*\{\s*contents: read\s*\}\s*$/.test(m[1])), 'workflow: no secret, no privileged trigger, permissions {} on top, contents: read per job');
  ok(/runs-on: ubuntu-24\.04/.test(wf) && /gradle\/actions\/wrapper-validation@/.test(wf) && /java-version: '21'/.test(wf), 'workflow: ubuntu-24.04, JDK 21 (F-Droid\'s), the wrapper validated');
  ok(/keytool -genkeypair/.test(wf) && /assembleRelease/.test(wf) && /assembleDebug/.test(wf) && /sha256sum/.test(wf) && /SHA256SUMS/.test(wf) && /actions\/upload-artifact@/.test(wf) && /apksigner"? verify/.test(wf),
    'workflow: an ephemeral debug key (keytool), the unsigned release and the debug build, their SHA-256, uploaded');
  ok(/node apps\/android\/assets\.mjs/.test(wf) && /node apps\/android\/check\.mjs/.test(wf) && /test-shell\.mjs/.test(wf), 'workflow: the page copied in, this check and the page\'s tests before the build');
  ok(!/\t/.test(wf) && !/\$\{\{\s*github\.event\./.test(wf), 'workflow: no tab; no event text in a script');
  // The emulator smoke (apps/web/smoke/emulator.sh): the debug APK on API 34 x86_64, its start read in logcat; apk waits for it.
  ok(/reactivecircus\/android-emulator-runner@[0-9a-f]{40}/.test(wf) && /api-level: 34\b/.test(wf) && /arch: x86_64/.test(wf) && /sh apps\/web\/smoke\/emulator\.sh builds\/sigelo-\*-debug\.apk 90/.test(wf)
    && existsSync(join(REPO, 'apps', 'web', 'smoke', 'emulator.sh')), 'workflow: the debug APK started on an emulator (API 34, x86_64) by apps/web/smoke/emulator.sh, up to 90 s');
  ok(/public boolean onConsoleMessage\(ConsoleMessage m\) \{\s*if \(m\.message\(\) != null && m\.message\(\)\.startsWith\("sigelo: "\)\) Log\.i\("sigelo", m\.message\(\)\);\s*return true;\s*\}/.test(ma) && (ma.match(/\bLog\.[a-z]\(/g) ?? []).length === 1
    && /w\.setWebChromeClient\(new WebChromeClient\(\) \{\s*@Override\s*public boolean onConsoleMessage\(ConsoleMessage m\) \{\s*return true;\s*\}/.test(java['Receiver.java'] ?? ''),
    'MainActivity: the page\'s "sigelo: " console lines (its start: ready or fatal) in logcat, tag sigelo; nothing else logged (both WebViews handle their console, so Chromium copies none)');
// A-8: the page gone (the activity ended or its renderer did): the share it held is dropped, its copy deleted then.
ok(/MediaPlayback\.stop\(activity\);\s*(\/\/[^\n]*\n\s*)*dropShare\(\);\s*\}\s*if \(StayConnected\.page == this\)/.test(java['SigeloBridge.java'] ?? ''),
  'share: a held share\'s copy deleted when its page closes (the activity gone, a renderer crash), not a day later');
// A-6: OPEN (a notification's tap) counts only with this install's key, which every notification of ours carries.
{ const up = java['UnifiedPush.java'] ?? '', jb = java['SigeloBridge.java'] ?? '';
  ok(/if \(!SigeloBridge\.openKey\(this\)\.equals\(i\.getStringExtra\(SigeloBridge\.EXTRA_OPEN_KEY\)\)\) return;\s*String tag = i\.getStringExtra\(SigeloBridge\.EXTRA_OPEN\);/.test(ma)
    && /putExtra\(EXTRA_OPEN, tag\)\.putExtra\(EXTRA_OPEN_KEY, openKey\(ctx\)\)/.test(jb) && /putExtra\(SigeloBridge\.EXTRA_OPEN, NEWEST\)\.putExtra\(SigeloBridge\.EXTRA_OPEN_KEY, SigeloBridge\.openKey\(c\)\)/.test(up)
    && /new java\.security\.SecureRandom\(\)\.nextBytes\(b\);/.test(jb)
    && Object.values(java).join('\n').split('.setAction(SigeloBridge.OPEN)').length + Object.values(java).join('\n').split('.setAction(OPEN)').length === 4,
    'notifications: a tap\'s OPEN carries this install\'s random key (kept in the preferences); an OPEN without it (any app may start the activity) is ignored');
}
  // A strict YAML parse where Python has PyYAML (CI's runner does): duplicate keys refused.
  let parsed = null;
  try {
    parsed = execFileSync('python3', ['-c', `import sys,yaml
class L(yaml.SafeLoader): pass
def m(loader, node, deep=False):
    keys=[loader.construct_object(k, deep=deep) for k,_ in node.value]
    if len(keys)!=len(set(map(str,keys))): raise SystemExit('duplicate key in '+str(node.start_mark))
    return yaml.SafeLoader.construct_mapping(loader, node, deep)
L.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, m)
d=yaml.load(open(sys.argv[1]), Loader=L)
import json; print(json.dumps({'jobs': list(d['jobs']), 'steps': len(d['jobs']['build']['steps']), 'builders': d['jobs']['build']['strategy']['matrix']['builder'], 'needs': d['jobs']['apk']['needs'], 'on': sorted(str(k) for k in d[True])}))`, join(REPO, '.github', 'workflows', 'android.yml')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { parsed = e.code === 'ENOENT' || /No module named/.test(String(e.stderr)) ? 'skip' : String(e.stderr || e.message); }
  if (parsed === 'skip') console.log('note: no python3 with PyYAML here: the workflow\'s YAML not parsed');
  else { let j = null; try { j = JSON.parse(parsed); } catch {} ok(j?.jobs?.join() === 'build,emulator,apk' && j.steps >= 8 && j.builders?.length === 2 && j.needs?.join() === 'build,emulator', `workflow: YAML parses strictly, build twice (matrix of 2), the debug APK started on an emulator, then apk compares (${typeof parsed === 'string' ? parsed.trim().slice(0, 200) : ''})`); }
}

// Where `java` runs a source file (JDK 11+, no Android SDK needed): SigeloBridge.java's keystore methods as they
// are in the file (aad, profileOf, alias, forgetProfile, seal, open), with a software AES key store in place of
// AndroidKeyStore, run on the profiles' cases. Its other code needs the platform: not run.
{
  const jb = java['SigeloBridge.java'];
  const grab = (a, b) => { const i = jb.indexOf(a), j = jb.indexOf(b, i); return i < 0 || j < 0 ? null : jb.slice(i, j); };
  const parts = [grab('    private static final String[] ALIASES', '    private static final int HTTP_MAX'), grab('    /**\n     * p1 (or none given)', '    @SuppressWarnings("deprecation")   // setUserAuthenticationValidityDurationSeconds'),
    grab('    /** A profile\'s removal', '    private void keystore(')];
  let probe = null;
  try { probe = execFileSync('java', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch {}
  if (!probe) console.log('note: no java here: the keystore methods not run');
  else {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const t = mkdtempSync(join(tmpdir(), 'sigelo-ks-'));
    try {
      writeFileSync(join(t, 'KS.java'), `import java.nio.charset.StandardCharsets; import java.security.*; import java.io.IOException; import java.util.*; import java.util.regex.Pattern;
import javax.crypto.*; import javax.crypto.spec.GCMParameterSpec;
public class KS {
  static final class Refused extends Exception { final String check; Refused(String c, String m) { super(m); check = c; } }
  static final class JSONObject { final Map<String, String> m = new HashMap<>(); JSONObject put(String k, String v) { m.put(k, v); return this; } String optString(String k, String f) { return m.getOrDefault(k, f); } }
  static final Map<String, SecretKey> STORE = new HashMap<>();
${parts.join('')}
  static SecretKey key(String profile, int a, boolean make) throws GeneralSecurityException { String al = alias(profile, a); if (STORE.containsKey(al)) return STORE.get(al); if (!make) return null; KeyGenerator g = KeyGenerator.getInstance("AES"); g.init(256); STORE.put(al, g.generateKey()); return STORE.get(al); }
  static void deleteKey(String alias) { STORE.remove(alias); }
  interface X { Object run() throws Exception; }
  static String t(X x) { try { Object o = x.run(); return o instanceof byte[] ? new String((byte[]) o, StandardCharsets.UTF_8) : String.valueOf(o); } catch (Refused e) { return "refused " + e.check; } catch (Exception e) { return "error " + e.getClass().getSimpleName(); } }
  public static void main(String[] a) throws Exception {
    byte[] m = "secret".getBytes(StandardCharsets.UTF_8);
    byte[] b1 = seal("identity", false, "p1", "c1", m), b2 = seal("identity", true, "p2", "c1", m), k2 = seal("keeper", true, "p2", "c1", m);
    byte[] forged = b2.clone(); forged[4] = '3';
    System.out.println(String.join("|", "v" + b1[0] + " a" + b1[1] + " " + b1.length, "v" + b2[0] + " a" + b2[1] + " " + new String(b2, 3, b2[2], StandardCharsets.US_ASCII) + " " + b2.length,
      t(() -> open("identity", "p1", "c1", b1)), t(() -> open("identity", "p2", "c1", b1)), t(() -> open("identity", "p2", "c1", b2)), t(() -> open("identity", "p1", "c1", b2)), t(() -> open("identity", "p3", "c1", b2)),
      t(() -> open("identity", "p2", "c1", k2)), t(() -> open("keeper", "p2", "c1", k2)), t(() -> open("identity", "p3", "c1", forged)), t(() -> open("identity", "p2", "c1", new byte[] {2, 0, 2, 'p', '2'})),
      t(() -> profileOf(new JSONObject())), t(() -> profileOf(new JSONObject().put("profile", "p0"))), t(() -> profileOf(new JSONObject().put("profile", "p1/x"))), t(() -> profileOf(new JSONObject().put("profile", "p999"))),
      String.valueOf(new TreeSet<>(STORE.keySet()))));
    // P2: a computer's blob under its profile's aliases, naming the computer; it opens as that computer of that profile only.
    byte[] c12 = seal("control", false, "p1", "c2", m), c22 = seal("control", false, "p2", "c2", m), c21 = seal("control", false, "p2", "c1", m);
    byte[] relabel = c22.clone(); relabel[7] = '3';
    System.out.println(String.join("|", "v" + c12[0] + " a" + c12[1] + " " + new String(c12, 3, c12[2], StandardCharsets.US_ASCII), "v" + c22[0] + " " + new String(c22, 3, c22[2], StandardCharsets.US_ASCII), "v" + c21[0] + " " + new String(c21, 3, c21[2], StandardCharsets.US_ASCII),
      t(() -> open("control", "p1", "c2", c12)), t(() -> open("control", "p1", "c1", c12)), t(() -> open("control", "p1", "c3", c12)), t(() -> open("control", "p2", "c2", c12)),
      t(() -> open("control", "p2", "c2", c22)), t(() -> open("control", "p2", "c1", c22)), t(() -> open("control", "p2", "c1", c21)), t(() -> open("control", "p2", "c2", c21)), t(() -> open("control", "p2", "c3", relabel)),
      t(() -> open("identity", "p2", "c2", c22)), t(() -> computerOf(new JSONObject())), t(() -> computerOf(new JSONObject().put("computer", "c0"))), t(() -> computerOf(new JSONObject().put("computer", "p2"))), t(() -> computerOf(new JSONObject().put("computer", "c999"))),
      String.valueOf(new TreeSet<>(STORE.keySet()))));
    forgetProfile("p2");
    System.out.println(String.join("|", String.valueOf(new TreeSet<>(STORE.keySet())), t(() -> open("identity", "p2", "c1", b2)), t(() -> open("identity", "p1", "c1", b1)), t(() -> open("control", "p2", "c2", c22)), t(() -> open("control", "p1", "c2", c12))));
    // The kept words (kind "words"): under the FULL alias, their own AAD; never opened as another kind, nor another kind as them.
    byte[] w1 = seal("words", false, "p1", "c1", m), w3 = seal("words", true, "p3", "c1", m), k3 = seal("keeper", true, "p3", "c1", m);
    System.out.println(String.join("|", "v" + w1[0] + " a" + w1[1], "v" + w3[0] + " a" + w3[1], t(() -> open("words", "p1", "c1", w1)), t(() -> open("words", "p3", "c1", w3)), t(() -> open("keeper", "p3", "c1", w3)),
      t(() -> open("identity", "p3", "c1", w3)), t(() -> open("words", "p3", "c1", k3)), t(() -> open("words", "p1", "c1", w3)), t(() -> open("words", "p2", "c1", w3)), t(() -> seal("seed", true, "p1", "c1", m))));
    forgetProfile("p3");
    System.out.println(String.join("|", String.valueOf(new TreeSet<>(STORE.keySet())), t(() -> open("words", "p3", "c1", w3)), t(() -> open("words", "p1", "c1", w1))));
  }
}
`);
      let out = '';
      try { out = execFileSync('java', [join(t, 'KS.java')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd: t }); } catch (e) { out = `${e.stdout ?? ''}${e.stderr ?? e.message}`; }
      const want = ['v1 a0 36|v2 a1 p2 39|secret|refused sealed|secret|refused sealed|refused sealed|error AEADBadTagException|secret|refused sealed|refused sealed|p1|refused profile|refused profile|p999|[sigelo-identity, sigelo-p2-identity-full]',
        'v2 a2 p1:c2|v2 p2:c2|v2 p2|secret|refused sealed|refused sealed|refused sealed|secret|refused sealed|secret|refused sealed|error AEADBadTagException|refused sealed|c1|refused computer|refused computer|c999|[sigelo-control, sigelo-identity, sigelo-p2-control, sigelo-p2-identity-full]',
        '[sigelo-control, sigelo-identity]|refused sealed|secret|refused sealed|secret',
        'v1 a1|v2 a1|secret|secret|error AEADBadTagException|error AEADBadTagException|error AEADBadTagException|refused sealed|refused sealed|refused kind',
        '[sigelo-control, sigelo-identity, sigelo-identity-full]|refused sealed|secret'];
      ok(parts.every(Boolean) && out.trim().split('\n').join('\n') === want.join('\n'),
        `keystore (SigeloBridge.java's own methods under java): p1 blob version 1 under the aliases of before; p2 version 2 naming it, its own alias; each opens in its own profile only (a relabelled header, a keeper as an identity, a short blob refused); profile ids checked; the kept words (kind words) under the FULL alias with their own AAD, never opened as a keeper or identity nor a keeper as them, an unknown kind refused, gone with forget-profile; computers (P2): another computer's blob version 2 naming profile and computer, under the profile's control alias, opening as that computer only (a relabelled owner refused by its AAD), computer ids checked; forget-profile erases p2's aliases (its computers' blobs too), p1 kept (${out.trim().split('\n').join(' / ').slice(0, 400)})`);
    } finally { rmSync(t, { recursive: true, force: true }); }
  }
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
