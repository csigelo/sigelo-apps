// SPDX-License-Identifier: AGPL-3.0-only
// The desktop app's platform (apps/desktop, Tauri 2): what its window lends the page of `sigelo-agent ui --app`.
// The page stays the computer's own (HTTP to its sidecar, as in a browser tab); the shell adds what a tab lacks:
// system notifications and their tap, the clipboard, a file into Downloads or opened in the system's viewer, links
// opened in the browser, the tray's line (online, unread) and the badge, the system's locale.
//
// Not a module the page imports: the shell injects this file into its window before the page's scripts run (main.rs
// init_script: each line's leading `export ` dropped, then install(globalThis)), so it holds no import. Tests import it.
//
//   globalThis.sigeloDesktop (ui.js DESK): { kind: 'tauri', notify, onOpen, open, copy, saveFile, saves, openFile,
//                                           openExternal, status, locale }
//
// The bridge: one command, `bridge`, {op, …} → {ok, …} | {ok: false, check, message}, the GTK app's shape
// (apps/gtk/sigelo-app.js). Allowed only from the page's own origin, http://127.0.0.1:<port> (capabilities/page.json).
//   → {op:"notify", tag, title, text}   a system notification: title (the name) and text (a generic line) as given,
//                                       at most 100 characters each, never a message's text; tag chat:|group:|pay: +
//                                       [A-Za-z0-9:._-]{1,200}, a topic's + #<6 of a-z2-7>; its tap shows the window and opens the tag (open)
//   → {op:"notify", tag, cancel:true}   that tag's notification withdrawn (where the system lets an app: Linux)
//   → {op:"copy", text}                 text on the clipboard, plain (1 to COPY_MAX characters)
//   → {op:"save", name, data}           the bytes (base64) into Downloads, under a free name ← {name, where:"Downloads"}
//   → {op:"open-file", name, data}      the bytes into the app's cache, opened in the system's viewer
//   → {op:"open", url}                  an http(s) or mailto link in the system's browser or mail app
//   → {op:"status", online, unread, webrtc}  the tray's line and the badge; webrtc: this window can call
//   → {op:"locale"}                     ← {locale}: the system's, e.g. "pt-BR"
// The shell runs `globalThis.sigeloDesktop.open("<tag>")` when a notification is tapped.

export const NOTE_TAG = /^(chat|group|pay):[A-Za-z0-9:._-]{1,200}(#[a-z2-7]{6})?$/;
export const COPY_MAX = 100000;
export const FILE_MAX = 64 * 2 ** 20;   // ui.js SAVE_MAX: larger files stay where the agent saved them
const NOTE_KEYS = new Set(['tag', 'title', 'text', 'cancel']);
const LINE_BAD = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const line = (s, min) => typeof s === 'string' && s.length >= min && s.length <= 100 && !LINE_BAD.test(s);
const refused = (check, message) => Object.assign(new Error(message), { check });

/** A notification as the page asks it: {tag, title, text} or {tag, cancel: true}, nothing else (the GTK app's rule). */
export function noteOk(o) {
  if (o === null || typeof o !== 'object' || Object.keys(o).some((k) => !NOTE_KEYS.has(k)) || typeof o.tag !== 'string' || !NOTE_TAG.test(o.tag)) return false;
  if (o.cancel !== undefined) return o.cancel === true && o.title === undefined && o.text === undefined;
  return line(o.title, 1) && line(o.text ?? '', 0);
}

/** An address the system opens, never this window: http(s) or mailto, not the page's own origin. */
export function externalOk(url, origin) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol === 'mailto:') return true;
  return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin !== origin && !u.username && !u.password;
}

/** A file's name as the page gives it: 1 to 255 characters, no path, no control character. */
export const nameOk = (name) => typeof name === 'string' && name.length >= 1 && name.length <= 255 && !/[\\/\p{Cc}]/u.test(name) && name !== '.' && name !== '..';

/** A name the system's opener would run, not show (Windows, macOS, Linux; a trailing dot or space is dropped by Windows), or
 *  hands to a program that runs what it holds (a disk image mounted, a remote desktop, a macro document, a web page or SVG in a
 *  browser from a local path): such a file is never opened from here, only saved (the shell writes it to its cache, where no
 *  download mark makes the system ask). */
export const RUNS = /\.(exe|com|bat|cmd|scr|pif|cpl|msi|msp|msc|lnk|url|hta|jar|js|jse|vbs|vbe|wsf|wsh|ws|ps1|psm1|psd1|ps1xml|reg|inf|scf|chm|appx|appxbundle|msix|appref-ms|settingcontent-ms|library-ms|searchconnector-ms|application|gadget|diagcab|xll|website|command|tool|terminal|app|pkg|mpkg|workflow|scpt|scptd|applescript|fileloc|webloc|inetloc|desktop|sh|bash|zsh|csh|ksh|fish|run|bin|appimage|py|pyw|pl|rb|php|deb|rpm|flatpakref|snap|rdp|iso|img|vhd|vhdx|docm|xlsm|pptm|html|htm|xhtml|svg|mht|mhtml|dmg|jnlp|one|appinstaller|search-ms)$/i;
export const runs = (name) => RUNS.test(String(name).replace(/[.\s]+$/, ''));

/** Bytes as base64, in chunks (a 64 MiB file through one String.fromCharCode would overflow the stack). */
export function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * The page's desktop object over invoke (Tauri's __TAURI_INTERNALS__.invoke). Each op is checked here as the shell
 * checks it again (core/src/lib.rs); a refusal throws an Error with its check. o: { origin } the page's own origin.
 */
export function tauriDesktop(invoke, { origin = globalThis.location?.origin ?? '' } = {}) {
  const ask = async (op, m = {}) => {
    let r;
    try { r = await invoke('bridge', { msg: { op, ...m } }); } catch (e) { throw refused('shell', `The app did not answer (${String(e?.message ?? e)}).`); }
    if (!r?.ok) throw refused(r?.check ?? 'shell', r?.message ?? `${op}: refused`);
    return r;
  };
  const opens = new Set();
  let last = null;
  return {
    kind: 'tauri',
    async notify(o) {
      if (!noteOk(o)) throw refused('notify', 'Not a notification.');
      await ask('notify', o.cancel ? { tag: o.tag, cancel: true } : { tag: o.tag, title: o.title, text: o.text ?? '' });
      return { ok: true };
    },
    onOpen(fn) { if (typeof fn === 'function') opens.add(fn); },
    /** The shell's tap: the tag checked again, then every onOpen listener. */
    open(tag) {
      if (typeof tag !== 'string' || !NOTE_TAG.test(tag)) return false;
      for (const fn of opens) { try { fn(tag); } catch {} }
      return true;
    },
    async copy(text) {
      const t = String(text);
      if (t.length < 1 || t.length > COPY_MAX) throw refused('copy', 'Nothing to copy, or too long.');
      await ask('copy', { text: t });
    },
    saves: 'Downloads',
    async saveFile(name, bytes) {
      if (!nameOk(name) || !(bytes instanceof Uint8Array) || bytes.length > FILE_MAX) throw refused('save', 'This file cannot be saved here.');
      const r = await ask('save', { name, data: b64(bytes) });
      return { name: r.name, where: 'Downloads' };
    },
    async openFile(name, bytes) {
      if (!nameOk(name) || !(bytes instanceof Uint8Array) || bytes.length > FILE_MAX) throw refused('open', 'This file cannot be opened here.');
      if (runs(name)) throw refused('open', 'This file is a program or script: it is not opened from here. Save it, and run it yourself only if you trust who sent it.');
      await ask('open-file', { name, data: b64(bytes) });
    },
    async openExternal(url) {
      if (!externalOk(url, origin)) throw refused('open', 'Only a web or mail link opens outside the app.');
      await ask('open', { url: String(url) });
    },
    /** The tray's line and the badge: told when one of them changed. */
    async status({ online, unread }) {
      const s = { online: online === true, unread: Number.isSafeInteger(unread) && unread > 0 ? Math.min(unread, 9999) : 0, webrtc: typeof globalThis.RTCPeerConnection === 'function' };
      const key = JSON.stringify(s);
      if (key === last) return;
      last = key;
      try { await ask('status', s); } catch { last = null; }
    },
    async locale() { return (await ask('locale')).locale; },
  };
}

/** In the shell's window, on the page's own origin (http://127.0.0.1:<port>): sigeloDesktop. Tauri's IPC is looked up at
 *  each call, not here: its own script may run after this one. */
export function install(g) {
  const loc = g.location;
  if (loc?.protocol !== 'http:' || loc.hostname !== '127.0.0.1' || g.sigeloDesktop) return null;
  const d = tauriDesktop((cmd, args) => g.__TAURI_INTERNALS__.invoke(cmd, args), { origin: loc.origin });
  Object.defineProperty(g, 'sigeloDesktop', { value: Object.freeze(d), enumerable: false, configurable: false, writable: false });
  return d;
}
