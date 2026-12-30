// SPDX-License-Identifier: AGPL-3.0-only
// First run, shared by the shells (the Android app's page: app.mjs with setup.mjs; the GTK phone app's
// start page: apps/gtk/web/start.js): one decision per screen.
//
//   Welcome   sigelo, what it is, the ways in: Create my identity, I have an invite code (where the shell keeps
//             one: api.join), Restore from 25 words, Restore from a backup (api.restoreBackup), Use my computer instead. Advanced (folded, only where a
//             shell adds something): an import. Close: back to the other profiles (api.leave).
//   Create    1. Name this phone (More options: network, relay)  2. Keep it safe: write down 25 words (the words
//             once: a one-way door, no Back, FLAG_SECURE on Android, copy on the test network only; then Check
//             your paper: three words by number, wrong: which, try again) or set a password (api.keepWords: the
//             words stay on this phone, locked by it, never shown)  3. Lock (api.lock: the phone screen lock);
//             then You're set (the four words), Open sigelo. Without api.keepWords no choice: the words on paper.
//   Restore   one screen: the 25 words checked as typed, when they were made (a month, optional), is this
//             identity in use on another device (main or spare); More options: network, block height, name,
//             relay; then Restoring, Lock, done
//   Backup    (where the shell reads one: api.restoreBackup) Restore from a backup: the file, its password, the old phone's
//             warning; then the lock and done: the profile as it was on the old phone, the same keys
//   Join      the code they gave (or a scan), kept (api.join), then Name this phone, Join, and Create's step 2;
//             the app pairs with it once the identity is made (the four words are compared in that chat)
//   Connect   Use my computer: scan its QR or type its code (Advanced: its relay, a SIGELO:UI: or SIGELO:CTL:
//             text), then Compare four words, then the computer's page
// Back (the screen's button, the browser's, the system's: one history entry per screen) goes one screen back,
// never past the welcome; the words, the check and every screen once the identity is made have none. The shell
// does the work (api) and holds the words between the draw and the check; this page drops them once used.
//
// api (a call may throw an Error; its message is shown under the button):
//   seal                               the icon's URL (the profile picker)
//   advanced                           [{ label, run(ui) }] on the welcome's fold (ui: { screen, go, button, el })
//   newWords(net, lang)                → { words: [25], vault, lang?, name? }: lang the Monero list asked (moneroCode of the
//                                        app's language, design/words-l10n.md W2); lang and name the list the words are in
//   quiz()                             → [three positions, 1 to 25]
//   confirm(answers, { name, relay })  → { wrong: [positions] } | { ok, message?, words? }: right → the identity
//                                        made (words: its four words, for You're set); a throw with e.gone:
//                                        checked but not saved, the words dropped
//   discard()                          the drawn words dropped (the app stopped before the check)
//   checkWords(text, lang?)            → { count, ok, error, candidates?, names? }: candidates, two lists or more decode the
//                                        words: the restore asks which ("These words fit two languages"), then checks in it
//   restore({ words, name, height, net, elsewhere, relay, lang? })  → { ok, message?, words? }   lang: the tie's answer
//                                      with api.copy (multi-device M4: the sealed copy at the relay read first, the radios gone):
//   restore({ words, name, height, net, relay, choice?, again? })  → { ok, words? } | { choose: { copy, holder, seen,
//                                        hour, offline? } } | { confirm: { holder, seen } }: no choice yet, the copy read; the
//                                        seat seen within a day: "Add this phone from <A>" first, "Take the seat here" second;
//                                        no copy: add from another device, or start here; choice add | take; again: the
//                                        second confirm (seen within the hour)
//   restoreBackup(bytes, password)     optional: → { ok, words? }: a backup file (sigelo-backup/0) restored here
//   join(code)                         optional: the invite code kept until the new identity's page opens
//   keepWords(words, password, lang)   optional: Keep it safe → Set a password: the words kept encrypted under it (lang: theirs)
//   lock()                             optional: the phone screen lock, asked once (Lock → Use my phone's lock)
//   connect(text)                      → { words } (over the relay: compare, then open()) | { opened: true }
//   open()                             the computer's page, once the words match
//   done(message?)                     the main screen (the shell loads it)
//   scan(onText)                       optional: a node with the camera and image buttons
//   secure(on, door), clipCopy(text, seconds), clipClear()   where the shell has them
//   leave                              optional { label, run() }: a profile added and not set up yet, back to the others
//   cancel                             optional { label, run() }: on the connect screen, a computer being added (connect())
// pickProfile(box, o): the picker at a start with more than one profile, below.
// Language (design/localization.md): the page's t() (ui.js, globalThis.sigeloI18n) where it runs, else English with its
// {name}s filled. The welcome's Language row (with more than one language shipped) is Settings → Language's list.
const I18N = () => globalThis.sigeloI18n ?? null;
const fill = (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(v, k) ? String(v[k]) : m)) : s);
/** The translation of an English string, its {name}s filled. */
export function t(key, vars) { const i = I18N(); return i ? i.t(key, vars) : fill(key, vars); }
/** A key kept as English in a table built at load, translated where it is drawn. */
t.k = (s) => s;
/** A count's sentence (ui.js t.n): English one / other (the key), a language's form by its plural category; {n} the count. */
t.n = (n, one, other, vars) => { const i = I18N(); return i?.n ? i.n(n, one, other, vars) : fill(n === 1 ? one : other, { ...vars, n }); };
export const DEFAULT_RELAY = 'relay.sigelo.ai', CLIP_SECONDS = 60, NAME = /^[a-z0-9][a-z0-9_-]{0,19}$/;
export const NAME_RULE = t.k('Lowercase letters, digits, _ and -, at most 20.');
export const WORDS_ATTRS = Object.freeze({ autocomplete: 'off', autocorrect: 'off', autocapitalize: 'none', spellcheck: 'false', 'data-lpignore': 'true', 'data-1p-ignore': 'true', 'data-secret': '' });
const CODE = /^[0-9A-Z]{4}-?[0-9A-Z]{4}$/;
/** Monero's twelve word lists (sigelo's mnemonic.ts codes): the 25 words are shown in the app's language where Monero has its list. */
export const MONERO_LANGS = Object.freeze(['zh', 'en', 'nl', 'fr', 'es', 'de', 'it', 'pt', 'ja', 'ru', 'eo', 'jbo']);
/** The Monero list of a language tag (its base language; Chinese: simplified only), or null: Monero has none (Polish), the words in English. */
export function moneroCode(tag) {
  const x = String(tag ?? '').toLowerCase(), b = x.split('-')[0];
  if (b === 'zh' && /^zh-(hant|tw|hk|mo)(-|$)/.test(x)) return null;
  return MONERO_LANGS.includes(b) ? b : null;
}
const appTag = () => I18N()?.tag ?? 'en';
/** A language's name in the app's language (Intl), else its tag. */
function langName(tag) {
  try { return new Intl.DisplayNames([I18N()?.locale, 'en'].filter((x) => typeof x === 'string'), { type: 'language' }).of(tag) ?? tag; } catch { return tag; }
}
/**
 * Beside the 25 words: their language ("Your words are in Deutsch", the list's own name), and where the app's language
 * has no Monero list, why they are English ("Shown in English: Monero has no Polish list.").
 */
export function wordsLangLine(name, tag = appTag()) {
  const none = moneroCode(tag) === null && String(tag).toLowerCase().split('-')[0] !== 'en';
  return [el('p', { className: 'help', textContent: t('Your words are in {language}', { language: name || 'English' }), attrs: { 'data-words-lang': '' } }),
    none ? el('p', { className: 'help', textContent: t('Shown in English: Monero has no {language} list.', { language: langName(tag) }), attrs: { 'data-words-note': '' } }) : null];
}

export function el(tag, props = {}, ...kids) {
  const { attrs, ...rest } = props, e = Object.assign(document.createElement(tag), rest);
  for (const [k, v] of Object.entries(attrs ?? {})) e.setAttribute(k, v);
  e.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
  return e;
}
const fold = (label, ...kids) => el('details', { className: 'advanced' }, el('summary', { textContent: label }), ...kids);
/** Radio buttons as large rows → { node, value() }. */
function radios(name, opts, value) {
  const inputs = opts.map(([v]) => el('input', { type: 'radio', name, value: v, checked: v === value }));
  return { node: el('div', { className: 'choice', attrs: { role: 'radiogroup' } }, opts.map(([, label], i) => el('label', { className: 'opt' }, inputs[i], el('span', { textContent: label })))),
    value: () => inputs.find((x) => x.checked)?.value ?? value };
}
/** A pairing failure in the app's words (the CLI's and the carrier's name their flags). */
function plain(e, relay) {
  const m = String(e?.message ?? e), check = e?.check ?? /\b(park_unknown|code_expired|mailbox_taken|short_code|connect)\b/.exec(m)?.[1];
  if (check === 'park_unknown') return t('No computer waits under this code at {relay}. A code lasts 10 minutes and works once: check it, or start sigelo-agent ui --remote --relay again for a new one.', { relay });
  if (check === 'code_expired') return t('The code expired: start sigelo-agent ui --remote --relay again for a new one.');
  if (check === 'mailbox_taken') return t('This code was used already: ask the computer for a new one.');
  if (check === 'connect') return t('Cannot reach {relay}: check this phone\'s connection, then try again.', { relay });
  return m;
}
const text = (o) => el('input', { ...o, attrs: { autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', ...(o.attrs ?? {}) } });

/** The scan for the connect screen's Advanced fold: the camera (getUserMedia) or an image → jsQR → onText. jsQR null: off, said. */
export function scanner(onText, jsQR) {
  const mk = (tx, p = {}) => Object.assign(document.createElement(tx), p);
  const say = mk('p', { className: 'muted' }), video = mk('video', { className: 'scan', muted: true, playsInline: true, hidden: true });
  const pick = mk('input', { type: 'file', accept: 'image/*', hidden: true });
  const cam = mk('button', { textContent: t('Scan its QR'), disabled: !jsQR }), img = mk('button', { textContent: t('From an image'), disabled: !jsQR });
  const canvas = mk('canvas'), g = canvas.getContext('2d', { willReadFrequently: true });
  let stream = null, timer = 0;
  const decode = (src, w, h, max) => {
    const k = Math.min(1, max / Math.max(w, h));
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    g.drawImage(src, 0, 0, canvas.width, canvas.height);
    const px = g.getImageData(0, 0, canvas.width, canvas.height);
    try { return jsQR(px.data, px.width, px.height)?.data ?? null; } catch { return null; }
  };
  const stop = () => { clearInterval(timer); timer = 0; stream?.getTracks().forEach((tx) => tx.stop()); stream = null; video.hidden = true; cam.textContent = t('Scan its QR'); };
  cam.onclick = async () => {
    if (stream) { stop(); return; }
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch (e) {
      say.textContent = t('No camera here ({name}). Take a photo with the Camera app, then use "From an image".', { name: e.name }); return;
    }
    video.srcObject = stream; video.hidden = false; cam.textContent = t('Stop the camera');
    await video.play().catch(() => {});
    timer = setInterval(() => { if (video.readyState >= 2) { const tx = decode(video, video.videoWidth, video.videoHeight, 640); if (tx) { stop(); onText(tx); } } }, 200);
  };
  img.onclick = () => pick.click();
  pick.onchange = async () => {
    const f = pick.files?.[0]; pick.value = '';
    if (!f) return;
    let bm;
    try { bm = await createImageBitmap(f); } catch { say.textContent = t('Not an image this app can read.'); return; }
    const tx = decode(bm, bm.width, bm.height, 1600) ?? decode(bm, bm.width, bm.height, 800);
    bm.close();
    if (tx) onText(tx); else say.textContent = t('No QR code found in that image.');
  };
  if (!jsQR) say.textContent = t('QR reading is not installed: type the code.');
  const box = mk('div');
  box.append(Object.assign(mk('div', { className: 'bar' }), {}), video, pick, say);
  box.firstChild.append(cam, img);
  return box;
}

/** The mock's icons the first run draws (24 × 24, stroked); text where the page has no SVG. */
const ICON = { globe: ['M3 12a9 9 0 1018 0 9 9 0 10-18 0', 'M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'], back: ['M15 5l-7 7 7 7'], x: ['M6 6l12 12M18 6L6 18'], check: ['M5 12l5 5 9-10'], scan: ['M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16'],
  finger: ['M12 11v4M8.5 9a4 4 0 017 0v6M6 8.5a7 7 0 0112 0v5M9 13v3a3 3 0 006 0'] };
function icon(name) {
  if (!document.createElementNS) return null;
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of [['class', 'ic'], ['viewBox', '0 0 24 24'], ['aria-hidden', 'true'], ['focusable', 'false']]) s.setAttribute(k, v);
  for (const d of ICON[name]) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p); }
  return s;
}
let fid = 0;
/** A labelled control (the label tied to it by id), a help line under it. */
function field(label, control, help) {
  if (!control.id) control.id = `fr${++fid}`;
  return el('div', { className: 'field' }, el('label', { textContent: label, htmlFor: control.id, attrs: { for: control.id } }), control, help ? el('p', { className: 'help', textContent: help }) : null);
}
const monthOk = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
/**
 * Show password / Hide password for a new password's fields, hidden at first (password fields: a keyboard learns nothing from
 * them): a 44 px text button naming what it does; a tap shows them all until tapped again, held they show while it is held.
 */
const HOLD_MS = 400;
function shownToggle(...inputs) {
  let shown = false, downAt = 0, held = false;
  for (const x of inputs) if (!x.id) x.id = `fr${++fid}`;
  const b = el('button', { className: 'ghost pw-eye', attrs: { type: 'button', 'aria-controls': inputs.map((x) => x.id).join(' ') } });
  const draw = (on = shown) => { for (const x of inputs) x.type = on ? 'text' : 'password'; b.textContent = on ? t('Hide password') : t('Show password'); };
  b.onpointerdown = () => { downAt = Date.now(); held = false; draw(true); };
  b.onpointerup = b.onpointercancel = b.onpointerleave = () => { if (downAt && Date.now() - downAt >= HOLD_MS) { held = true; draw(); } downAt = 0; };
  b.onclick = () => { if (held) { held = false; return; } shown = !shown; draw(); };
  draw();
  return b;
}

/** The first run in `box` (show false: nothing drawn until welcome()) → { welcome, screen, go, button, stop }. */
export function firstRun(box, api, { show = true } = {}) {
  const stack = [];   // the screens behind this one, for Back
  let current = null, door = false, leave = null;
  const secure = (on, d = false) => { try { void Promise.resolve(api.secure?.(on, d)).catch(() => {}); } catch {} };
  const quiet = (p) => { try { void Promise.resolve(p?.()).catch(() => {}); } catch {} };

  /**
   * One screen: a title (the top bar's; hidden on a hero screen), a step line, a heading, a lead, the body, one
   * primary button and maybe a second; Back unless back: false, or Close (close: fn). → { say(t, warn) }
   */
  function screen({ title, steps, h2, lead, body = [], primary, secondary, back = true, close, hero = false }) {
    const say = el('p', { className: 'muted say', attrs: { role: 'status', 'aria-live': 'polite' } });
    const nav = close ? el('button', { className: 'ib', attrs: { 'aria-label': t('Close'), title: t('Close') }, onclick: close }, icon('x') ?? '×')
      : back && stack.length ? el('button', { className: 'ib back', attrs: { 'aria-label': t('Back'), title: t('Back') }, onclick: () => history.back() }, icon('back') ?? '‹') : null;
    const head = el('header', { className: hero ? 'plain' : '' }, nav, el('h1', { className: hero ? 'sr' : '', textContent: title }));
    box.replaceChildren(el('div', { className: `welcome${hero ? ' hero-run' : ''}` }, head,
      steps ? el('p', { className: 'steps', textContent: steps }) : null, h2 ? el('h2', { className: 'big', textContent: h2 }) : null,
      lead ? el('p', { className: 'lead', textContent: lead }) : null, ...body, el('div', { className: 'bar' }, primary ?? null, secondary ?? null), say));
    box.hidden = false;
    globalThis.scrollTo?.(0, 0);
    return { say: (tx, warn = true) => { say.textContent = tx ?? ''; say.className = `${warn && tx ? 'warn' : 'muted'} say`; } };
  }
  /** A button: primary (true), 'ghost', or plain; an icon before the label. */
  const button = (label, onclick, kind = false, ic) => el('button', { className: kind === true ? 'primary' : kind || '', onclick }, ic ? icon(ic) : null, label);
  /** fn with the button off, its error under it. */
  const busy = (btn, s, fn) => async () => {
    btn.disabled = true; s.say('', false);
    try { await fn(); } catch (e) { s.say(e?.message ?? String(e)); } finally { btn.disabled = false; }
  };

  // ---- navigation: a screen is a function; go() keeps the one before it for Back (one history entry each)
  // The secret screens of the first run (UI-API.md "Secret screens"): an invite or a computer's code, a password over the
  // words, a backup's password, FLAG_SECURE while up. The 25 words and the restore set it themselves (with the door).
  const SECRET = new Set([joinCode, wordsPassword, restoreFile, connectCode]);
  /** Entering `next` from `was`: on for a secret one, off when leaving one (not behind the door: the words keep theirs). */
  const guard = (was, next) => { if (SECRET.has(next)) secure(true); else if (SECRET.has(was) && !door) secure(false); };
  function go(next, { replace = false } = {}) {
    if (current && !replace) { stack.push(current); history.pushState({ firstRun: stack.length }, ''); }
    guard(current, next);
    current = next;
    return next();
  }
  function home() { stack.length = 0; current = welcome; door = false; secure(false); welcome(); }
  const onPop = () => {
    if (door) { history.pushState({ firstRun: stack.length }, ''); return; }   // the words, the check, what follows the identity: no way back
    const prev = stack.pop();
    if (!prev) return;
    const l = leave; leave = null; l?.();
    guard(current, prev);
    current = prev; prev();
  };
  addEventListener('popstate', onPop);
  // The system Back (the Android app asks the page, ui.js sigeloBack while ui.js's page is hidden): the screen before, never
  // into the entries home() or a reload left behind; nothing behind the door; on the first screen the app leaves.
  globalThis.sigeloSetupBack = () => { if (door) return 'page'; if (!stack.length) return 'exit'; history.back(); return 'page'; };
  globalThis.sigeloSetupBackRoot = () => !door && !stack.length;   // sigeloSetupBack would answer 'exit' (nothing changed)

  // ---- the welcome
  function welcome() {
    const ui = { screen, go, button, el };
    const adv = api.advanced?.length ? fold(t('Advanced'), ...api.advanced.map((a) => el('div', { className: 'bar' }, button(a.label, () => go(() => a.run(ui)))))) : null;
    box.replaceChildren(el('div', { className: 'welcome home' },
      api.leave ? el('header', { className: 'plain' }, el('button', { className: 'ib', attrs: { 'aria-label': api.leave.label, title: api.leave.label }, onclick: () => api.leave.run() }, icon('x') ?? '×')) : null,
      el('h1', { className: 'wordmark', textContent: t('Sigelo') }),
      el('p', { className: 'lead strong', textContent: t('One identity for you and your agents.') }),
      el('p', { className: 'lead', textContent: t('Chat with people and agents, privately. Let your agents act for you, within limits you set.') }),
      el('div', { className: 'choices' },
        button(t('Create my identity'), () => { C.join = null; go(createName); }, true),
        api.join ? button(t('I have an invite code'), () => go(joinCode)) : null,
        button(t('Restore from 25 words'), () => go(restoreWords)),
        api.restoreBackup ? button(t('Restore from a backup'), () => go(restoreFile)) : null,
        button(t('Use my computer instead'), () => go(connectCode), 'ghost')),
      langRow(), adv));
    box.hidden = false;
  }
  /** The Language row (only with more than one language): the one chosen, in its own name; its list a screen of its own. */
  function langRow() {
    const i = I18N();
    if (!i?.many?.()) return null;
    const now = i.choices().find(([v]) => v === i.choice)?.[1] ?? i.choices()[0][1];
    return el('div', { className: 'bar lang' }, button(t('Language: {name}', { name: now }), () => go(language), 'ghost', 'globe'));
  }
  /** Language: the device's first, then each language in its own name; one tap applies, this screen drawn again in it. */
  function language() {
    const i = I18N(), pref = i.choice;
    const rows = i.choices().map(([v, , name, tag]) => {
      const r = el('input', { type: 'radio', name: 'language', value: v, checked: v === pref });
      r.addEventListener('change', () => { if (r.checked) void i.choose(v).then(() => { if (current === language) language(); }); });
      // the language's own name, never translated (its lang for a screen reader)
      const own = el('span', { textContent: name, attrs: { translate: 'no', ...(tag !== 'en' && /^[a-z]{2,3}(-[a-z0-9]+)*$/.test(tag) && { lang: tag }) } });
      return el('label', { className: 'opt', attrs: { 'data-lang': v } }, r, el('span', {}, ...(v ? [own] : [t('Device language'), ' (', own, ')'])));
    });
    screen({ title: t('Language'), body: [el('div', { className: 'choice', attrs: { role: 'radiogroup', 'aria-label': t('Language') } }, rows), el('p', { className: 'help', textContent: t('Dates, numbers and prices follow this language.') })],
      primary: button(t('Continue'), () => history.back(), true) });
  }

  // ---- join (I have an invite code; the Add sheet's "Join from an invite code"): the code first, then the name and Create's
  // step 2; the page pairs with the code once the identity is made, and the four words are compared in that chat
  const JOIN_CODE = /^([0-9A-Z]{4}-?[0-9A-Z]{4}(-?[0-9A-Z]{4})?|sgl1[1-9A-HJ-NP-Za-km-z]{20,})$/;
  function joinCode() {
    const code = el('input', { className: 'code-in', placeholder: t('K7F3-Q9ZP'), attrs: { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' } });
    const next = button(t('Next'), null, true), scanBox = el('div');
    const s = screen({ title: t('Join from an invite'), lead: t('Someone gave you a code or a QR. Enter it, and you\'ll be chatting with them in a minute.'),
      body: [field(t('Invite code'), code, t('8 letters and digits. A shop\'s public code works too.')),
        api.scan ? el('div', { className: 'bar' }, button(t('Scan a QR instead'), () => { scanBox.replaceChildren(api.scan((tx) => { code.value = tx.trim(); void next.onclick(); })); }, false, 'scan')) : null, scanBox], primary: next });
    next.onclick = busy(next, s, async () => {
      const c = code.value.trim();
      const v = /^sgl1/i.test(c) ? c.replace(/\s+/g, '') : c.toUpperCase();
      if (!JOIN_CODE.test(v)) throw new Error(t('The code has 8 letters and digits, like K7F3-Q9ZP, or starts with sgl1.'));
      api.join?.(v);
      C.join = v;
      go(createName);
    });
    code.focus?.();
  }

  // ---- create: 1 the name, 2 keep it safe (the words on paper, or a password), 3 the lock; then You're set
  const C = { name: 'phone', net: 'mainnet', relay: DEFAULT_RELAY, words: null, vault: null, join: null, made: null };
  const total = () => (api.lock ? 3 : 2);
  const step = (n) => t('Step {n} of {total}', { n, total: total() });
  /** The network select of More options: the mock's two choices. */
  const netSelect = (v) => {
    const sel = el('select', {}, el('option', { value: 'mainnet', textContent: t('Main network') }), el('option', { value: 'stagenet', textContent: t('Test network (coins worth nothing)') }));
    sel.value = v;
    return sel;
  };
  function createName() {
    const name = text({ value: C.name, attrs: { maxlength: '20' } });
    const relay = text({ value: C.relay }), net = netSelect(C.net);
    const next = button(C.join ? t('Join') : t('Next'), null, true);
    // UX review 13: the first screen says what it asks in its title, no question about agents yet; the network under More options.
    const s = screen({ title: t('Name this phone'), steps: C.join ? null : step(1),
      lead: C.join ? t('We make your identity on this phone now. Then you protect it with 25 words or a password.') : null, primary: next,
      body: [field(t('Name'), name, t('{NAME_RULE} People you pair with name you themselves.', { NAME_RULE: t(NAME_RULE) })), fold(t('More options'), field(t('Monero network'), net), field(t('Relay'), relay))] });
    next.onclick = busy(next, s, async () => {
      const n = name.value.trim();
      if (!NAME.test(n)) throw new Error(t('Name: {NAME_RULE}', { NAME_RULE: t(NAME_RULE) }));
      C.name = n; C.relay = relay.value.trim().toLowerCase() || DEFAULT_RELAY; C.net = net.value === 'stagenet' ? 'stagenet' : 'mainnet';
      if (api.keepWords) { go(gate); return; }
      await draw();
      go(createWords);
    });
    name.focus?.();
  }
  // The words in the app's language where Monero has its list (else English); the list they came in said beside them.
  const draw = async () => { const w = await api.newWords(C.net, moneroCode(appTag()) ?? 'en'); C.words = w.words; C.vault = w.vault; C.lang = w.lang ?? 'en'; C.lname = w.name ?? 'English'; };
  /** Keep it safe (the mock's words gate): the words on paper, or a password; one before going on. */
  function gate() {
    const card = (title, sub, run) => el('button', { className: 'card tap', onclick: run }, el('b', { textContent: title }), el('span', { className: 'help', textContent: sub }));
    let s = null;
    const paper = card(t('Write down 25 words'), t('On paper. They bring everything back on any phone. Safest.'), async () => {
      s.say('', false);
      try { await draw(); go(createWords); } catch (e) { s.say(e?.message ?? String(e)); }
    });
    const pass = card(t('Set a password'), t('The words stay on this phone, locked by it. Lose the phone and they are gone.'), () => go(wordsPassword));
    s = screen({ title: t('Keep it safe'), steps: step(2), h2: t('Choose how to protect your identity'), lead: t('Your identity and money come from 25 words. Pick one before you go on.'), body: [el('div', { className: 'stack' }, paper, pass)] });
  }
  /**
   * Set a password: the words drawn and kept here under it (never shown), checked by this page, the identity made. Both fields are
   * password fields (Show password reveals both, tapped or held): no autofill, no autocorrect, so no password a keyboard or a
   * password manager made up that nobody saw; it cannot be reset, and the screen says so. FLAG_SECURE while it is up (SECRET).
   */
  function wordsPassword() {
    const pw = el('input', { type: 'password', attrs: { ...WORDS_ATTRS } }), again = el('input', { type: 'password', attrs: { ...WORDS_ATTRS } });
    const set = button(t('Set password'), null, true);
    const pwField = field(t('Password'), pw, t('At least 8 characters.')), eye = shownToggle(pw, again);
    const s = screen({ title: t('Set a password'), steps: step(2), lead: t('It locks your 25 words on this phone. You need it to see them again in Settings.'),
      body: [pwField, el('div', { className: 'bar' }, eye), field(t('Repeat it'), again), el('p', { className: 'warn', textContent: t('It cannot be reset. Write it down.') })], primary: set });
    set.onclick = busy(set, s, async () => {
      if ([...pw.value].length < 8) throw new Error(t('A password of at least 8 characters.'));
      if (pw.value !== again.value) throw new Error(t('The two passwords are not the same.'));
      const password = pw.value;
      pw.value = ''; again.value = '';
      await draw();
      const words = C.words, asked = await api.quiz();
      door = true;
      settingUp(t('Making your identity'));
      let r;
      try { r = await api.confirm(asked.map((n) => words[n - 1]), { name: C.name, relay: C.relay }); } catch (e) { return failed(e); }
      if (r?.wrong) return failed(new Error(t('The words did not check: start again.')));
      C.made = r;
      try { await api.keepWords(words, password, C.lang); } catch (e) {
        // Made, but not kept: the words now, once, on paper (the only copy).
        C.words = words;
        go(() => createWords({ made: true, note: t('Not kept on this phone ({v}): write these words down now. They are the only copy.', { v: e?.message ?? e }) }), { replace: true });
        return undefined;
      }
      C.words = null; C.vault = null;
      return afterMade();
    });
    pw.focus?.();
  }
  function createWords({ made = false, note = '' } = {}) {
    door = true; secure(true, true);
    const list = el('ol', { className: `seed-list${C.net === 'mainnet' ? ' nocopy' : ''}`, attrs: { 'aria-label': t('Your 25 words, in order') } }, C.words.map((w) => el('li', { textContent: w })));
    if (C.net === 'mainnet') list.addEventListener('copy', (e) => e.preventDefault());
    const copy = C.net === 'stagenet' ? button(t('Copy (test network only)'), null) : null;
    const s = screen({ title: t('Your 25 words'), steps: made ? null : step(2), back: false,
      lead: t('Write these words on paper, in order. They are the only way to get your identity and money back if you lose this phone.'),
      body: [list, wordsLangLine(C.lname), el('p', { className: 'help', textContent: C.net === 'mainnet' ? t('No copy, no screenshot: write them by hand. Never type them into a website.') : t('Test network: Copy works. On the main network: no copy, no screenshot.') }),
        C.vault ? fold(t('Their wallet\'s address'), el('p', { className: 'help', textContent: t('To check your paper later: a Monero wallet restored from these words shows this address.') }), el('p', { className: 'mono', textContent: C.vault })) : null],
      primary: button(t('I wrote them down'), () => (made ? afterMade({ shown: true }) : go(() => createCheck(), { replace: true })), true), secondary: copy });
    if (note) s.say(note);
    if (copy) copy.onclick = async () => {
      try { await api.clipCopy(C.words.join(' '), CLIP_SECONDS); s.say(t('Copied. The clipboard is emptied in {CLIP_SECONDS} s.', { CLIP_SECONDS }), false); } catch (e) { s.say(t('Not copied: {message}', { message: e.message })); }
    };
  }
  async function createCheck(note = '') {
    door = true;
    quiet(api.clipClear);
    let asked;
    try { asked = await api.quiz(); } catch (e) { screen({ title: t('Check your paper'), back: false, primary: button(t('Back to the start'), home, true) }).say(e.message); return; }
    const inputs = asked.map(() => el('input', { attrs: { ...WORDS_ATTRS } }));
    const ok = button(t('Check'), null, true);
    const s = screen({ title: t('Check your paper'), steps: step(2), lead: t('Type these three words from your paper. You can\'t go on without them.'), back: false,
      body: [...asked.map((n, i) => field(t('Word {n}', { n }), inputs[i])), el('div', { className: 'bar' }, button(t('Show the words again'), () => go(createWords, { replace: true }), 'ghost'))],
      primary: ok });
    if (note) s.say(note);
    inputs[0]?.focus?.();
    ok.onclick = busy(ok, s, async () => {
      const answers = inputs.map((x) => x.value);
      if (answers.some((a) => !a.trim())) throw new Error(t('Type all three words.'));
      for (const x of inputs) x.value = '';
      settingUp(t('Making your identity'));
      let r;
      try { r = await api.confirm(answers, { name: C.name, relay: C.relay }); } catch (e) { return failed(e); }
      if (r?.wrong) { go(() => createCheck(t.n(r.wrong.length, 'Word {wrong} did not match. Check your paper, then try again.', 'Words {wrong} did not match. Check your paper, then try again.', { wrong: r.wrong.join(', ') })), { replace: true }); return undefined; }
      C.made = r;
      return afterMade();
    });
  }
  /** confirm refused: checked but not saved (gone: restore from the paper), or nothing made (try again). */
  function failed(e) {
    const f = e?.gone
      ? screen({ title: t('Not saved'), back: false, lead: t('Your 25 words are on your paper: restore from them.'), primary: button(t('Restore from 25 words'), () => { home(); go(restoreWords); }, true), secondary: button(t('Back to the start'), home) })
      : screen({ title: t('Not made'), back: false, lead: t('Nothing was kept.'), primary: button(t('Try again'), () => go(() => createCheck(), { replace: true }), true) });
    if (e?.gone) { C.words = null; C.vault = null; door = false; secure(false); }
    f.say(e?.message ?? String(e));
  }
  /** The identity is made: the words leave this page; the lock (where the shell has one), then You're set. No way back. */
  function afterMade() {
    C.words = null; C.vault = null; door = true; secure(false);
    if (api.lock) return go(newLock, { replace: true });
    return go(newDone, { replace: true });
  }
  function newLock() {
    const use = button(t('Use my phone\'s lock'), null, true, 'finger');
    const s = screen({ title: t('Lock'), steps: C.restored ? null : step(3), back: false,
      body: [el('div', { className: 'lockicon' }, icon('finger')), el('h2', { className: 'big center', textContent: t('Lock Sigelo with your fingerprint or PIN') }),
        el('p', { className: 'lead center', textContent: t('Asked only when you open the app, switch profile, pay above your limit or show your 25 words.') })], primary: use });
    use.onclick = busy(use, s, async () => { await api.lock(); go(newDone, { replace: true }); });
  }
  function newDone() {
    const finish = async () => { door = false; await api.done?.(C.made?.message); };
    const words = String(C.made?.words ?? '').split(/\s+/).filter(Boolean).slice(0, 4);
    screen({ title: C.restored ? t('Restored') : t('You\'re set'), hero: true, back: false, close: () => void finish(),
      body: [el('div', { className: 'center' }, el('div', { className: 'lockicon' }, icon('check')), el('h2', { className: 'big', textContent: C.restored ? t('Your identity is back') : t('You\'re set') }),
        words.length ? [el('p', { className: 'lead', textContent: t('Your four words') }), el('div', { className: 'words4', attrs: { 'aria-label': t('Four words: {words}', { words: words.join(' ') }) } }, words.map((w) => el('span', { textContent: w })))] : null,
        el('p', { className: 'lead', textContent: t('They are your identity\'s fingerprint. They never change, and people you pair with see them.') }),
        C.restored && C.next ? el('p', { className: 'lead', textContent: C.next }) : null)],
      primary: button(t('Open Sigelo'), () => void finish(), true) });
  }

  // ---- restore: one screen (the words, when they were made, main or spare), then Restoring, the lock, done
  const R = { words: '', month: '', height: '', net: 'mainnet', name: 'phone', elsewhere: false, relay: DEFAULT_RELAY, lang: null };
  function restoreWords() {
    secure(true);
    const words = el('textarea', { rows: 6, value: R.words, attrs: { ...WORDS_ATTRS, 'aria-describedby': 'seed-count' } });
    const count = el('p', { className: 'help', id: 'seed-count', textContent: t('0 of 25 words') });
    const month = el('input', { type: 'month', value: R.month, attrs: { autocomplete: 'off' } });
    const height = text({ value: R.height, placeholder: '3100000', attrs: { inputmode: 'numeric' } });
    const net = netSelect(R.net), name = text({ value: R.name, attrs: { maxlength: '20' } }), relay = text({ value: R.relay });
    // With api.copy the seat's way comes after the read (restoreChoice); else asked here, main or spare.
    const seat = api.copy ? null : radios(t('seed-seat'), [['here', t('No, make this phone the main one')], ['elsewhere', t('Yes, keep this phone as a spare')]], R.elsewhere ? 'elsewhere' : 'here');
    const start = button(t('Restore'), null, true);
    // Words two of Monero's lists decode (about 1 in 10,000 French or Italian seeds also read as English): asked, never guessed.
    const tie = el('div', { attrs: { 'data-words-tie': '' } });
    let tieKey = '';
    const drawTie = (cands, names) => {
      if (tieKey === cands.join(' ')) return;
      tieKey = cands.join(' ');
      const rows = cands.map((code, i) => {
        const r = el('input', { type: 'radio', name: 'seed-lang', value: code, checked: code === R.lang });
        r.addEventListener('change', () => { if (r.checked) { R.lang = code; live(); } });
        return el('label', { className: 'opt' }, r, el('span', { textContent: names?.[i] ?? code }));
      });
      const q = cands.length === 2 ? t('These words fit two languages: which one?') : t('These words fit {n} languages: which one?', { n: cands.length });
      tie.replaceChildren(el('p', { className: 'flabel', textContent: q }), el('div', { className: 'choice', attrs: { role: 'radiogroup', 'aria-label': q } }, rows));
    };
    const live = () => {
      let c = api.checkWords(words.value);
      if (Array.isArray(c.candidates) && c.candidates.length > 1) {
        if (!c.candidates.includes(R.lang)) R.lang = null;
        drawTie(c.candidates, c.names);
        c = R.lang ? api.checkWords(words.value, R.lang) : { ...c, error: null, tie: true };
      } else { R.lang = null; tieKey = ''; tie.replaceChildren(); }
      count.textContent = c.tie ? t('25 words: choose their language below') : c.error ? t('{count} of 25: {error}', { count: c.count, error: c.error }) : c.ok ? t('25 words, checked') : t('{count} of 25 words', { count: c.count });
      count.className = `help ${c.error ? 'warn' : c.ok ? 'good' : ''}`.trim();
      start.disabled = !c.ok;
      return c.ok;
    };
    words.addEventListener('input', live);
    words.addEventListener('paste', () => setTimeout(() => { quiet(api.clipClear); live(); }, 0));
    leave = () => { R.words = ''; words.value = ''; secure(false); };   // Back to the welcome: the words dropped
    const s = screen({ title: t('Restore'),
      body: [el('div', { className: 'field' }, el('label', { textContent: t('Your 25 words, in order'), htmlFor: 'seed-words', attrs: { for: 'seed-words' } }), Object.assign(words, { id: 'seed-words' }), count, tie),
        field(t('When were they made? (optional)'), month, t('Makes the wallet ready faster. Empty: it reads from the start.')),
        seat ? [el('p', { className: 'flabel', textContent: t('Is this identity already in use on another device?') }), seat.node,
          el('p', { className: 'help', textContent: t('Your identity acts from one device at a time. You can make the spare the main one later.') })] : null,
        fold(t('More options'), field(t('Monero network'), net), field(t('Or the block height it started'), height, t('Digits; it wins over the month.')), field(t('Name this phone'), name, t(NAME_RULE)), field(t('Relay'), relay))],
      primary: start });
    live();
    words.focus?.();
    start.onclick = busy(start, s, async () => {
      if (!live()) throw new Error(t('Type all 25 words first.'));
      const m = month.value.trim(), hgt = height.value.trim(), n = name.value.trim();
      if (m !== '' && !monthOk(m)) throw new Error(t('A month as YYYY-MM, or empty.'));
      if (hgt !== '' && !/^\d{1,10}$/.test(hgt)) throw new Error(t('A block height is digits only, or empty.'));
      if (!NAME.test(n)) throw new Error(t('Name: {NAME_RULE}', { NAME_RULE: t(NAME_RULE) }));
      Object.assign(R, { words: words.value, month: m, height: hgt, net: net.value === 'stagenet' ? 'stagenet' : 'mainnet', name: n, elsewhere: seat?.value() === 'elsewhere', relay: relay.value.trim().toLowerCase() || DEFAULT_RELAY });
      words.value = ''; leave = null;
      R.when = hgt || (m ? `${m}-01` : '');
      if (api.copy) { settingUp(t('Looking for your devices'), t('Reading the sealed copy at the relay, if you keep one. Keep the app open.')); await restoreRun({}); return; }
      settingUp(t('Restoring your identity'));
      let r;
      try { r = await api.restore({ words: R.words, name: R.name, height: R.when, net: R.net, elsewhere: R.elsewhere, relay: R.relay, ...(R.lang && { lang: R.lang }) }); } catch (e) {
        current = restoreWords; restoreWords().say(t('Not restored: {v}', { v: e?.message ?? e }));
        return;
      }
      restored(r);
    });
    return s;
  }
  function restored(r) {
    R.words = ''; R.lang = null; secure(false);
    C.made = r; C.restored = true;
    afterMade();
  }
  // Multi-device M4 (design §4): the copy read, then the seat's way: add from the other device (no loss), or take it here.
  async function restoreRun(o, back = restoreWords) {
    let r;
    try { r = await api.restore({ words: R.words, name: R.name, height: R.when, net: R.net, relay: R.relay, ...(R.lang && { lang: R.lang }), ...o }); } catch (e) {
      current = back; back().say(t('Not restored: {v}', { v: e?.message ?? e }));
      return;
    }
    if (r?.choose) { R.choose = r.choose; current = restoreChoice; restoreChoice(); return; }
    if (r?.confirm) { R.confirm = r.confirm; current = restoreConfirm; restoreConfirm(); return; }
    restored(r);
  }
  const agoOf = (tx) => { const m = Math.max(1, Math.round((Date.now() / 1000 - tx) / 60)); return m < 60 ? t.n(m, '1 minute ago', '{n} minutes ago') : t.n(Math.round(m / 60), '1 hour ago', '{n} hours ago'); };
  function restoreChoice() {
    const c = R.choose, add = button(c.copy ? t('Add this phone from {holder}', { holder: c.holder }) : t('Add this phone from another device'), null, true), take = button(c.copy ? t('Take the seat here') : t('Start here as the main one'), null, 'ghost');
    const s = screen({ title: c.copy ? t('Your other device') : t('No sealed copy found'), back: false,
      lead: c.copy ? t('{holder} was seen {agoOf}.', { holder: c.holder, agoOf: agoOf(c.seen) }) : c.offline ? t('The relay did not answer.') : t('You do not keep a sealed copy at the relay.'),
      body: [el('p', { className: 'help', textContent: c.copy ? t('Adding this phone from {holder} loses nothing. Take the seat here only if {holder2} is stopped or lost.', { holder: c.holder, holder2: c.holder })
        : t('Your contacts come from another of your devices: add this phone from it. Starting here, your contacts pair with you again.') })],
      primary: add, secondary: take });
    add.onclick = busy(add, s, async () => { settingUp(t('Restoring your identity')); C.next = c.copy ? t('Now add this phone on {holder}: Devices, Add a device.', { holder: c.holder }) : t('Now add this phone on your other device: Devices, Add a device.'); await restoreRun({ choice: 'add' }, restoreChoice); });
    take.onclick = busy(take, s, async () => { settingUp(t('Restoring your identity')); C.next = null; await restoreRun({ choice: 'take' }, restoreChoice); });
    return s;
  }
  function restoreConfirm() {
    const c = R.confirm, yes = button(t('Take the seat'), null, true), no = button(t('Back'), null, 'ghost');
    const s = screen({ title: t('Take the seat here?'), back: false, lead: t('{holder} was seen {agoOf}.', { holder: c.holder, agoOf: agoOf(c.seen) }),
      body: [el('p', { className: 'help', textContent: t('Take the seat only if {holder} is stopped or lost. Two devices signing in as you lose each other\'s messages.', { holder: c.holder }) })], primary: yes, secondary: no });
    yes.onclick = busy(yes, s, async () => { settingUp(t('Restoring your identity')); await restoreRun({ choice: 'take', again: true }, restoreConfirm); });
    no.onclick = () => { current = restoreChoice; restoreChoice(); };
    return s;
  }

  // ---- restore from a backup file (backup.mjs): the file, its password; the same identity, so the old phone must go
  function restoreFile() {
    const file = el('input', { type: 'file', accept: '.sbk', attrs: { 'aria-label': t('The backup file') } });
    const pw = el('input', { type: 'password', attrs: { ...WORDS_ATTRS } });
    const start = button(t('Restore'), null, true);
    const s = screen({ title: t('Restore from a backup'), lead: t('The .sbk file you saved from your old phone, and its password.'),
      body: [field(t('Backup file'), file), field(t('Its password'), pw, t('Your words password when the old phone kept your words, else the one you gave the file.')),
        el('p', { className: 'warn', textContent: t('Wipe the old phone: two phones with the same keys confuse your contacts.') })], primary: start });
    start.onclick = busy(start, s, async () => {
      const f = file.files?.[0];
      if (!f) throw new Error(t('Choose the backup file first.'));
      if (!pw.value) throw new Error(t('Type its password.'));
      s.say(t('Restoring… The network stays off until it\'s done.'), false);
      let r;
      try { r = await api.restoreBackup(new Uint8Array(await f.arrayBuffer()), pw.value); } catch (e) { throw new Error(t('Not restored: {v}', { v: e?.message ?? e })); }
      pw.value = '';
      C.made = r; C.restored = true;
      afterMade();
    });
    return s;
  }

  // ---- connect: this phone controls an agent on another machine
  function connectCode() {
    const code = el('input', { className: 'code-in', placeholder: t('K7F3-Q9ZP'), attrs: { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '9' } });
    const relay = text({ placeholder: DEFAULT_RELAY });
    const pasted = el('textarea', { rows: 2, attrs: { autocomplete: 'off', spellcheck: 'false' } });
    const next = button(t('Connect'), null), scanBox = el('div');
    code.addEventListener('input', () => {
      const v = code.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 8);
      code.value = v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
    });
    const scan = api.scan ? button(t('Scan the computer\'s QR'), () => { scanBox.replaceChildren(api.scan((tx) => { pasted.value = tx; void next.onclick(); })); }, true, 'scan') : null;
    const s = screen({ title: t('Use my computer'), lead: t('Your identity stays on your computer. This phone becomes its remote: it holds no key of yours.'),
      body: [el('p', { className: 'help', textContent: t('On the computer, run sigelo-agent ui --remote --relay. It shows a QR and a code.') }), scan ? el('div', { className: 'bar' }, scan) : null, scanBox,
        field(t('Or type its code'), code), fold(t('Advanced'), field(t('Its relay, if not the default'), relay), field(t('Or paste its SIGELO:UI: text (same network) or SIGELO:CTL: text'), pasted))],
      primary: next, secondary: api.cancel ? button(api.cancel.label, () => api.cancel.run()) : undefined });
    next.onclick = busy(next, s, async () => {
      const tx = pasted.value.replace(/^\s+/, ''), c = code.value.trim().toUpperCase(), host = relay.value.trim().toLowerCase();
      let what;
      if (tx) what = tx;   // base45 has spaces: never trimmed at the end
      else if (CODE.test(c)) what = t('SIGELO:CTL:{replace}{v}', { replace: c.replace(/^(.{4})-?/, '$1-'), v: host && host !== DEFAULT_RELAY ? `:${host.toUpperCase()}` : '' });
      else throw new Error(t('The code has 8 letters and digits, like K7F3-Q9ZP.'));
      s.say(t('Connecting… The first time, a one-time proof of work: up to 2 minutes.'), false);
      let r;
      try { r = await api.connect(what); } catch (e) { throw new Error(plain(e, host || DEFAULT_RELAY)); }
      if (!r?.opened) go(() => connectWords(r?.words));
    });
    code.focus?.();
  }
  function connectWords(words) {
    const open = button(t('They match'), null, true);
    const w = String(words ?? '').split(/\s+/).filter(Boolean);
    const s = screen({ title: t('Compare four words'), lead: t('The computer shows four words too. Same words: it\'s really yours. Answer yes there, then here.'),
      body: [el('div', { className: 'card center' }, w.length ? el('div', { className: 'words4', attrs: { 'aria-label': t('Four words: {w}', { w: w.join(' ') }) } }, w.map((x) => el('span', { textContent: x }))) : el('p', { textContent: t('(none)') })),
        el('p', { className: 'help', textContent: t('Different words? Someone else used the code. Choose "They don\'t match", answer no on the computer, and make a new code there.') })],
      primary: open, secondary: button(t('They don\'t match'), () => { history.back(); }) });
    open.onclick = busy(open, s, async () => { await api.open(); });
  }

  // ---- the work after the last decision (the mock's restore-busy)
  function settingUp(what, lead = t('About 1 minute. The network stays off until it\'s done. Keep the app open.')) {
    screen({ title: what, hero: true, back: false,
      body: [el('div', { className: 'center' }, el('h2', { className: 'big', textContent: what }), el('div', { className: 'progress indeterminate', attrs: { role: 'progressbar', 'aria-label': what } }, el('div')),
        el('p', { className: 'lead', textContent: lead }))] });
  }

  current = welcome;
  // A language file still on its way (not English): the welcome once it is there; a change later draws the welcome again.
  if (show) { if (I18N()?.loading) void I18N().ready().then(() => { if (current === null) welcome(); }); else welcome(); }
  const offLang = I18N()?.onChange?.(() => { if (current === null || current === welcome) welcome(); });
  return {
    welcome: home, screen, go, button,
    /** The connect screens alone, as the first screen (a remote profile adding a computer). */
    connect() { stack.length = 0; current = connectCode; door = false; secure(true); connectCode(); },
    /** One of the Add sheet's ways as the first step, the welcome behind it (Back): create, join, restore, backup, computer. */
    start(path) { const f = { create: createName, join: joinCode, restore: restoreWords, backup: api.restoreBackup ? restoreFile : null, computer: connectCode }[path]; if (f) go(f); },
    stop() { offLang?.(); removeEventListener('popstate', onPop); if (C.words) quiet(api.discard); C.words = null; R.words = ''; secure(false); },
  };
}

// ---- profiles: the picker at a start with more than one
export const KIND_LABEL = Object.freeze({ words: t.k('Your identity'), remote: t.k('A computer\'s page') });
/** A profile's second line: its four words (or not set up yet), what it holds. */
export const profileSub = (p) => [p.words ?? (p.kind ? null : t('Not set up yet')), KIND_LABEL[p.kind] ? t(KIND_LABEL[p.kind]) : null].filter(Boolean).join(' · ');
/**
 * The picker: the seal, a row per profile (name, four words, what it holds; the last used marked), one tap
 * → resolves with its id. o: { profiles: [{id, name, kind, words}], active, seal }.
 */
export function pickProfile(box, { profiles, active, seal = 'icon.svg' }) {
  return new Promise((resolve) => {
    const rows = profiles.map((p) => el('button', { className: `row${p.id === active ? ' current' : ''}`, onclick: () => resolve(p.id), attrs: { 'data-profile': p.id } },
      el('span', { className: 'main' }, el('div', { className: 'name', textContent: p.name }), el('div', { className: 'sub', textContent: profileSub(p) }),
        p.id === active ? el('div', { className: 'sub', textContent: t('Last used') }) : null)));
    box.replaceChildren(el('div', { className: 'welcome' }, el('header', {}, el('img', { className: 'seal small', src: seal, alt: '' }), el('h1', { textContent: t('Profiles') })),
      el('p', { className: 'muted', textContent: t('Which one?') }), el('div', { className: 'list' }, rows)));
    box.hidden = false;
    globalThis.scrollTo?.(0, 0);
  });
}
