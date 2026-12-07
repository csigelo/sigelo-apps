// SPDX-License-Identifier: AGPL-3.0-only
// The page of `sigelo-agent ui` and of the apps (sigelo-agent-ui.ts; API: UI-API.md). Plain browser JS, one
// classic script, no framework, no build step: screens, sheets and the shared pieces below; the tests fake the API.
// Every string from a contact, a relay or a file goes in by textContent, its controls and bidi overrides escaped
// (safeText), never as HTML. The token comes in the fragment and goes back as X-Sigelo-Token; no cookie; the
// token in this tab's sessionStorage (it survives a reload); localStorage only for this device's look and a mirror
// of each profile's Wallet switch for the Profiles sheet (prefs; the switch itself is in GET /api/settings).
// The seam: every call goes through backend.call(method, path, body) → the UI-API.md answer, or throws
// {message, check, long, status}. `http`: fetch to this server with the token. `shell`: the page served by the
// GTK phone app (apps/gtk, sigelo-app:), which seals each call to a computer's `ui --remote` (sigelo-remote/0)
// and answers {status, body}; the page never sees the control's key. `local`: the self-contained app
// (apps/web): an in-page router over a carrier running in the page (globalThis.sigeloLocal), the same routes
// and JSON, its changes pushed (onChange).
'use strict';
(() => {
  // The version: apps/agent/package.json, the one source a release bumps, beside this script wherever it is served (the
  // `ui` server's /package.json, apps/web/vendor/package.json in the phone apps, the GTK app's web/package.json). No hand edit.
  const ME_URL = (() => { try { return document.currentScript?.src || location.href; } catch { return ''; } })();
  let VERSION = '';
  const versionNow = async () => {
    if (VERSION || typeof fetch !== 'function') return VERSION;
    try { const r = await fetch(new URL('package.json', ME_URL).href, { cache: 'no-store', credentials: 'omit' }); const v = (await r.json())?.version; if (r.ok && /^\d+\.\d+\.\d+$/.test(v ?? '')) VERSION = v; } catch {}
    return VERSION;
  };
  const versionLine = () => (VERSION ? t('Version {VERSION}', { VERSION }) : t('Version'));
  const TOKEN = (() => {
    const m = /[#&]t=([0-9a-f]{32})\b/.exec(location.hash);
    if (m) { sessionStorage.setItem('sigelo-t', m[1]); history.replaceState(null, '', location.pathname); return m[1]; }
    return sessionStorage.getItem('sigelo-t');
  })();
  const app = document.getElementById('app');
  const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
  const safeText = (s) => String(s ?? '').replace(UNSAFE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

  // ================================================================ LANGUAGE: t(), t.n(), LOCALE (design/localization.md, i18n/README.md)
  // Every string a person reads goes through t('English', { name }): the English is the key, so with no language file
  // (English, or a key not translated yet) the English comes back, its {name}s filled. A language is i18n/<tag>.json
  // beside this script, fetched once before the first screen (none for English), its strings by key; a key it lacks
  // falls back to its `fallback` language, then its base language, then the English. Plurals: t.n(n, 'one', '{n}
  // others', vars), the file's entry an object by CLDR category (Intl.PluralRules). A table built at the start marks its
  // keys t.k('…') and is translated where drawn. Dates, numbers and money: L10N.locale into every Intl call. The choice
  // is this device's (localStorage), never a profile's, and never leaves it. globalThis.sigeloI18n: the same for the
  // first run (apps/web/welcome.mjs) and the shells (UI-API.md "Language").
  // The shipped languages, [tag, its own name, dir]: English is this file; another is added once its file is reviewed
  // (i18n/check.mjs refuses a tag here without a complete, reviewed file).
  const LANGS = [['en', 'English', 'ltr']];
  const L10N = { pref: null, tag: 'en', dict: null, dir: 'ltr', locale: undefined, plural: null, pending: null, extra: [], subs: new Set() };
  const fill = (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(v, k) ? String(v[k]) : m)) : s);
  /** The translation of an English string, its {name}s filled from vars. */
  function t(key, vars) { const s = L10N.dict === null ? undefined : L10N.dict[key]; return fill(typeof s === 'string' ? s : key, vars); }
  const intlOk = (tag) => { try { return Intl.getCanonicalLocales(tag)[0]; } catch { return undefined; } };
  const pluralOf = (n) => { try { return (L10N.plural ??= new Intl.PluralRules(intlOk(L10N.tag) ?? 'en')).select(n); } catch { return n === 1 ? 'one' : 'other'; } };
  /** A count's sentence: English one / other (the key), a language's form by its plural category; {n} the count in its digits. */
  t.n = (n, one, other, vars) => {
    const e = L10N.dict === null ? undefined : L10N.dict[other], v = { ...vars, n: L10N.dict === null ? n : t.num(n) };
    if (typeof e === 'string') return fill(e, v);
    if (e && typeof e === 'object') return fill(e[pluralOf(n)] ?? e.other ?? other, v);
    return fill(n === 1 ? one : other, v);
  };
  /** A key in a table built at the start: kept as English, translated where it is drawn (t(x)). */
  t.k = (s) => s;
  /** A sentence with elements in it: t(key) split at its {names}, a Node kept as it is (an amount in a <span>). → [text | Node]. */
  t.parts = (key, vars) => {
    const s = t(key), out = [];
    let at = 0;
    for (const m of s.matchAll(/\{(\w+)\}/g)) { if (!Object.hasOwn(vars, m[1])) continue; out.push(s.slice(at, m.index), vars[m[1]]); at = m.index + m[0].length; }
    out.push(s.slice(at));
    return out.filter((x) => x !== '');
  };
  /** A table's rows ([value, English, English?]) with their words translated. */
  const tRows = (rows) => rows.map((r) => (Array.isArray(r) ? r.map((x, i) => (i && typeof x === 'string' ? t(x) : x)) : r));
  t.num = (x, o) => { try { return new Intl.NumberFormat(L10N.locale, o).format(x); } catch { return String(x); } };
  t.money = (x, currency) => { try { return new Intl.NumberFormat(L10N.locale, { style: 'currency', currency }).format(x); } catch { return `${Number(x).toFixed(2)} ${currency}`; } };
  const langsAll = () => [...LANGS, ...L10N.extra];
  const shipped = (tag) => langsAll().find(([x]) => x === tag) ?? null;
  const LANG_KEY = 'sigelo-ui:lang';
  /** The device's languages in order (the Android WebView: the device's, or the app's own language; GTK: the system's). */
  const deviceTags = () => { const n = globalThis.navigator; return [...(n?.languages ?? []), n?.language].filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase()); };
  /** The device's language as a shipped one: the first it names, exact or by its base language; else English. */
  function deviceLang() {
    for (const w of deviceTags()) { const b = w.split('-')[0], m = shipped(w) ?? shipped(b) ?? langsAll().find(([x]) => x.split('-')[0] === b); if (m) return m[0]; }
    return 'en';
  }
  async function langFile(tag) {
    const r = await fetch(new URL(`i18n/${tag}.json`, ME_URL).href, { credentials: 'omit' });
    const j = r.ok ? await r.json() : null;
    if (j?.lang !== tag || !j.strings || typeof j.strings !== 'object') throw new Error(`i18n/${tag}.json: not a language file`);
    return j;
  }
  /** The strings of tag with its fallback chain under it: base language, then `fallback`, then its own, each over the one before. */
  async function langChain(tag) {
    const f = await langFile(tag), b = tag.split('-')[0], under = [];
    if (b !== tag && b !== 'en' && shipped(b)) under.push(await langFile(b).catch(() => null));
    if (f.fallback && f.fallback !== tag && f.fallback !== 'en' && shipped(f.fallback)) under.push(await langFile(f.fallback).catch(() => null));
    return { dir: f.dir === 'rtl' ? 'rtl' : 'ltr', strings: Object.assign({}, ...under.map((x) => x?.strings ?? {}), f.strings) };
  }
  /** Set the language: '' or null the device's, else a shipped tag; the strings fetched first, then everything drawn again. */
  async function useLang(pref) {
    const choice = pref && shipped(pref) ? pref : null, tag = choice ?? deviceLang();
    const got = tag === 'en' ? null : await langChain(tag).catch(() => null);
    L10N.pref = choice;
    L10N.tag = got ? tag : 'en';
    L10N.dict = got ? got.strings : null;
    L10N.dir = got ? got.dir : 'ltr';
    L10N.plural = null;
    // Intl follows the language shown; English by the device's language: the device's own (dates as the phone writes them).
    L10N.locale = (choice || got ? intlOk(L10N.tag) : intlOk(deviceTags()[0] ?? '')) ?? undefined;
    const root = globalThis.document?.documentElement;
    if (root) { root.setAttribute?.('lang', L10N.tag === 'en' || !intlOk(L10N.tag) ? (L10N.tag === 'en' ? 'en' : 'und') : L10N.tag); root.setAttribute?.('dir', L10N.dir); }
    for (const f of L10N.subs) { try { f(); } catch {} }
    return L10N.tag;
  }
  {
    let pref = null;
    try { pref = globalThis.localStorage?.getItem(LANG_KEY) ?? null; } catch {}
    const tag = pref && shipped(pref) ? pref : deviceLang();
    L10N.pref = pref && shipped(pref) ? pref : null;
    if (tag === 'en') L10N.locale = L10N.pref ? 'en' : intlOk(deviceTags()[0] ?? '') ?? undefined;   // nothing to fetch: the first screen at once
    else L10N.pending = useLang(L10N.pref).finally(() => { L10N.pending = null; });
  }
  /** The Language list (Settings → Language, the first run's): the device's first, then each language in its own name. */
  // [tag ('' the device's), the row's words, the language's own name (never translated)]
  const langChoices = () => { const dev = (shipped(deviceLang()) ?? LANGS[0])[1]; return [['', `${t('Device language')} (${dev})`, dev, deviceLang()], ...langsAll().map(([tag, name]) => [tag, name, name, tag])]; };
  /** The choice, kept on this device ('' the device's), applied at once. */
  async function chooseLang(pref) {
    try { if (pref) globalThis.localStorage?.setItem(LANG_KEY, pref); else globalThis.localStorage?.removeItem(LANG_KEY); } catch {}
    return useLang(pref || null);
  }
  globalThis.sigeloI18n = Object.freeze({
    t, n: t.n, num: t.num, money: t.money,
    get tag() { return L10N.tag; }, get dir() { return L10N.dir; }, get locale() { return L10N.locale; }, get choice() { return L10N.pref ?? ''; },
    get loading() { return L10N.pending !== null; },
    ready: () => L10N.pending ?? Promise.resolve(L10N.tag),
    /** More than one language to choose from: the Language rows are shown. */
    many: () => langsAll().length > 1,
    choices: langChoices, choose: chooseLang,
    /** f() after each change of language; → a function that stops it. */
    onChange: (f) => { L10N.subs.add(f); return () => L10N.subs.delete(f); },
  });

  // ================================================================ CORE: elements, icons, the backend
  /** h('tag', {class, onclick, disabled, …}, ...children): strings become escaped text nodes. */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props ?? {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'value') el.value = String(v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(safeText(c)));
    }
    if (tag === 'details') keepOpen(el);
    return el;
  }
  // A <details> keeps the open state the human gave it across redraws (0.1.17: the Revoked section folded itself at
  // every state tick): keyed by the screen and its summary's words (counts left out), restored when drawn again.
  const OPENED = new Map();
  function keepOpen(el) {
    const sum = (el.childNodes ?? el.kids ?? []).find?.((c) => c.tagName === 'SUMMARY');
    let view = '';
    try { view = S.stack.at(-1)?.view ?? ''; } catch {}
    const key = `${view}|${String(sum?.textContent ?? '').replace(/\(\d+\)|\d+/g, '').trim()}`;
    if (OPENED.has(key)) el.open = OPENED.get(key);
    el.addEventListener?.('toggle', () => { OPENED.set(key, el.open === true); });
  }
  /**
   * el's children replaced: lists flattened, strings as escaped text, empties dropped. A screen is drawn
   * again at every poll, its fields reused; the child of el that holds the focus (a field being typed
   * in, or a card around it) is never taken out, only the others around it: a field taken out of the
   * page loses the focus, and a phone's keyboard closes with it. → el.
   */
  const put = (el, ...kids) => {
    const nodes = kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== '')
      .map((k) => (k instanceof Node ? k : document.createTextNode(safeText(k))));
    const f = document.activeElement;
    const keep = f && f !== el && el.contains?.(f) ? nodes.find((n) => n.parentNode === el && (n === f || n.contains?.(f))) : undefined;
    if (!keep) { el.replaceChildren(...nodes); return el; }
    for (const c of [...el.childNodes]) if (c !== keep) c.remove();
    const i = nodes.indexOf(keep);
    keep.before(...nodes.slice(0, i));
    keep.after(...nodes.slice(i + 1));
    return el;
  };
  // The mock's icons (24 × 24, stroked): a path's d, or [tag, attributes].
  const ICONS = {
    back: ['M15 5l-7 7 7 7'], chev: ['M9 5l7 7-7 7'], down: ['M6 9l6 6 6-6'], chat: ['M4 5h16v11H9l-5 4z'],
    agent: [['rect', { x: 5, y: 8, width: 14, height: 11, rx: 3 }], 'M12 4v4M9 13h.01M15 13h.01M9.5 16h5'],
    wallet: [['rect', { x: 3, y: 6, width: 18, height: 13, rx: 2 }], 'M3 10h18M16 14.5h2'],
    me: [['circle', { cx: 12, cy: 8, r: 4 }], 'M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6'], plus: ['M12 5v14M5 12h14'],
    qr: [['rect', { x: 4, y: 4, width: 6, height: 6 }], ['rect', { x: 14, y: 4, width: 6, height: 6 }], ['rect', { x: 4, y: 14, width: 6, height: 6 }], 'M14 14h2v2M18 14h2M14 18h2M18 18h2v2'],
    scan: ['M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16'], info: [['circle', { cx: 12, cy: 12, r: 9 }], 'M12 11v5M12 8h.01'],
    send: ['M4 12l16-8-6 16-2-7z'], coin: [['circle', { cx: 12, cy: 12, r: 9 }], 'M8 15V9l4 4 4-4v6'],
    lock: [['rect', { x: 5, y: 11, width: 14, height: 9, rx: 2 }], 'M8 11V8a4 4 0 018 0v3'], check: ['M5 12l5 5 9-10'], x: ['M6 6l12 12M18 6L6 18'],
    shield: ['M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z', 'M9 12l2 2 4-4'],
    people: [['circle', { cx: 9, cy: 8, r: 3 }], ['circle', { cx: 17, cy: 9, r: 2.5 }], 'M3 19c1-3 3.5-5 6-5s5 2 6 5M15 14.5c2.5 0 4.5 1.5 5.5 4'],
    device: [['rect', { x: 3, y: 5, width: 18, height: 11, rx: 1.5 }], 'M8 20h8M12 16v4'],
    link: ['M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1'],
    clock: [['circle', { cx: 12, cy: 12, r: 9 }], 'M12 7v5l3 2'], pen: ['M4 20l4-1 11-11-3-3L5 16z'],
    gear: [['circle', { cx: 12, cy: 12, r: 3 }], 'M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1'],
    file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'], image: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ['circle', { cx: 9, cy: 10, r: 1.5 }], 'M21 16l-5-5-8 8'], camera: ['M4 8h3.5l2-3h5l2 3H20v11H4z', ['circle', { cx: 12, cy: 13, r: 3.5 }]], 'arrow-in': ['M12 4v12M6 11l6 6 6-6M5 20h14'], 'arrow-out': ['M12 20V8M6 13l6-6 6 6M5 4h14'],
    finger: ['M12 11v4M8.5 9a4 4 0 017 0v6M6 8.5a7 7 0 0112 0v5M9 13v3a3 3 0 006 0'],
    mic: [['rect', { x: 9, y: 3, width: 6, height: 11, rx: 3 }], 'M5 11a7 7 0 0014 0M12 18v3'], play: ['M8 5l11 7-11 7z'], pause: ['M8 5v14M16 5v14'],
    bell: ['M6 16v-5a6 6 0 0112 0v5l2 2H4z', 'M10 20a2 2 0 004 0'], 'bell-off': ['M6 16v-5a6 6 0 0112 0v5l2 2H4z', 'M10 20a2 2 0 004 0', 'M4 3l16 18'],
    pin: ['M9 3h6l-1 6 3 3H7l3-3z', 'M12 12v9'], poll: ['M5 20V11M12 20V4M19 20v-6'],
    search: [['circle', { cx: 11, cy: 11, r: 6 }], 'M20 20l-4.5-4.5'],
    phone: ['M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a1 1 0 01-1 1A16 16 0 014 5a1 1 0 011-1z'],
    speaker: ['M4 9v6h4l5 4V5L8 9z', 'M16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11'],
    folder: ['M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z'], key: [['circle', { cx: 8, cy: 16, r: 4 }], 'M11 13l9-9M16 8l2.5 2.5M14 10l2 2'],
    select: ['M9 4h6M9 20h6M12 4v16'], reset: ['M4.5 12a7.5 7.5 0 102.2-5.3L4 9.5', 'M4 4.5v5h5'], up: ['M12 19V5M6 11l6-6 6 6'],
    ext: ['M14 4h6v6M20 4l-9 9', 'M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5'], copy: [['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }], 'M5 15V5a1 1 0 011-1h10'],
    more: ['M5 12h.01M12 12h.01M19 12h.01'], globe: [['circle', { cx: 12, cy: 12, r: 9 }], 'M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'],
    bt: ['M7 7l10 10-5 5V2l5 5L7 17'], bag: ['M5 8h14l-1 12H6z', 'M9 8V6a3 3 0 016 0v2'],
    bold: ['M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z'], list: ['M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01'], code: ['M9 8l-4 4 4 4M15 8l4 4-4 4'],
    mute: ['M4 9v6h4l5 4V5L8 9z', 'M16 9.5l5 5M21 9.5l-5 5'], pip: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ['rect', { x: 12, y: 12, width: 6, height: 4, rx: 1 }]],
    smile: [['circle', { cx: 12, cy: 12, r: 9 }], 'M8.5 14a4 4 0 007 0M9 9.5h.01M15 9.5h.01'], headset: ['M4 15v-3a8 8 0 0116 0v3', ['rect', { x: 3, y: 14, width: 4, height: 6, rx: 1.5 }], ['rect', { x: 17, y: 14, width: 4, height: 6, rx: 1.5 }]],
  };
  const SVG = 'http://www.w3.org/2000/svg';
  /** An icon as inline SVG (aria-hidden: the control around it carries the label); null where there is no SVG. */
  function icon(name) {
    if (!document.createElementNS || !ICONS[name]) return null;
    const s = document.createElementNS(SVG, 'svg');
    for (const [k, v] of [['class', 'ic'], ['viewBox', '0 0 24 24'], ['aria-hidden', 'true'], ['focusable', 'false']]) s.setAttribute(k, v);
    for (const part of ICONS[name]) {
      const [tag, attrs] = typeof part === 'string' ? ['path', { d: part }] : part, e = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
      s.append(e);
    }
    return s;
  }

  const http = {
    async call(method, path, body) {
      const r = await fetch(path, {
        method, credentials: 'omit', cache: 'no-store',
        headers: { 'X-Sigelo-Token': TOKEN ?? '', ...(method !== 'GET' && { 'Content-Type': 'application/json' }) },
        ...(method !== 'GET' && { body: JSON.stringify(body ?? {}) }),
      });
      let data = null;
      try { data = await r.json(); } catch {}
      if (!r.ok) throw Object.assign(new Error(data?.error?.message ?? t('HTTP {status}', { status: r.status })), { check: data?.error?.check, long: data?.error?.long, status: r.status });
      return data;
    },
  };
  const SHELL = location.protocol === 'sigelo-app:' ? globalThis.webkit?.messageHandlers?.sigelo : undefined;
  const shell = {
    async call(method, path, body) {
      const r = await SHELL.postMessage({ op: 'call', method, path, ...(body !== undefined && { body }) });
      if (r.status >= 200 && r.status < 300) return r.body;
      const e = r.body?.error;
      throw Object.assign(new Error(e?.message ?? t('HTTP {status}', { status: r.status })), { check: e?.check, long: e?.long, status: r.status });
    },
    mode: () => ({ kind: 'remote' }),
  };
  const LOCAL = SHELL ? undefined : globalThis.sigeloLocal;
  const local = {
    async call(method, path, body) {
      const r = await LOCAL.call(method, path, body);
      if (r.status >= 200 && r.status < 300) return r.body;
      const e = r.body?.error;
      throw Object.assign(new Error(e?.message ?? t('HTTP {status}', { status: r.status })), { check: e?.check, long: e?.long, status: r.status });
    },
    mode: () => LOCAL.mode(),
  };
  const backend = SHELL ? shell : LOCAL ? local : http;
  const lazy = (path) => { let m; return async () => { if (m === undefined) { try { m = await import(path); } catch { m = null; } } return m; }; };
  const qrLib = lazy('/qr.mjs'), qrDec = lazy('/qr-decode.mjs');
  const qrCache = new Map();
  /** A QR symbol of text on a canvas (level M, a quiet zone of 4), or null without qr.mjs. */
  async function qrCanvas(text, max = 280) {
    const key = `${max} ${text}`;
    if (qrCache.has(key)) return qrCache.get(key);
    const lib = await qrLib();
    if (!lib) return null;
    const m = lib.encode(text, { ecc: 'M', maxVersion: 20 }), q = 4, n = m.size + 2 * q, k = Math.max(3, Math.floor(Math.min(max, (window.innerWidth ?? 400) - 32) / n));
    const cv = h('canvas', { class: 'qr', width: n * k, height: n * k, role: 'img', 'aria-label': t('QR code') }), g = cv.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#fff'; g.fillRect(0, 0, n * k, n * k); g.fillStyle = '#000';
    m.modules.forEach((row, y) => row.forEach((dark, x) => { if (dark) g.fillRect((x + q) * k, (y + q) * k, k, k); }));
    if (qrCache.size > 32) qrCache.clear();
    qrCache.set(key, cv);
    return cv;
  }
  /** A QR box: the canvas drawn when qr.mjs loads, else nothing (the code beside it is the fallback). */
  function qrBox(text) {
    const box = h('div', { class: 'center' });
    qrCanvas(text).then((cv) => { if (cv) put(box, cv); }, () => {});
    return box;
  }

  // ================================================================ STATE and small helpers
  const S = { snap: null, me: null, prof: null, profiles: null, stack: [{ view: 'chats' }], view: null, update: () => {}, note: null, fatal: null,
    sheet: null, workers: null, groups: null, groupsRev: null, made: null, controls: null, msgsSeq: -1 };
  /** This device's settings (look; a mirror of each profile's Wallet switch): localStorage when the page has it, else nothing kept. */
  const prefs = {
    get(k) { try { return globalThis.localStorage?.getItem(`sigelo-ui:${k}`) ?? null; } catch { return null; } },
    set(k, v) { try { if (v === null) globalThis.localStorage?.removeItem(`sigelo-ui:${k}`); else globalThis.localStorage?.setItem(`sigelo-ui:${k}`, v); } catch {} },
  };
  // "Not connected" waits out a grace window after the start and after each return to the front (0.1.17: Android drops
  // the socket in the background and the first try on resume fails, "Unable to resolve host", before the network is
  // up: the card flashed for 1-2 s each time). Inside it a failure to connect (DNS, a socket, a timeout) is not said;
  // a refusal by the relay (any other check) is said at once, with its reason. After it, the card as before.
  const GRACE_MS = 5000;
  let graceUntil = Date.now() + GRACE_MS;
  const transient = (e) => e === null || e === undefined || /^(connect|timeout)\b|resolve host|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network/i.test(String(e));
  const offline = () => { const me = S.snap?.me; return !!me && !me.online && !(Date.now() < graceUntil && transient(me.error)); };
  const relayNow = () => Date.now() / 1000 + (S.snap?.me?.clock_offset ?? 0);
  const left = (exp) => {
    const s = Math.max(0, Math.round(exp - relayNow()));
    return s >= 3600 ? t('{floor} h {padStart} min', { floor: Math.floor(s / 3600), padStart: String(Math.floor((s % 3600) / 60)).padStart(2, '0') }) : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const countdown = (exp) => h('b', { class: 'countdown', 'data-exp': String(exp) }, left(exp));
  // A code's time left in words ("8 minutes left"), an end in days ("in 7 days"): the mock's Requests.
  const minutesLeft = (exp) => { const m = Math.max(0, Math.ceil((exp - relayNow()) / 60)); return m <= 1 ? t('Under a minute left') : t('{m} minutes left', { m }); };
  const inDays = (exp) => { const d = Math.round((exp - relayNow()) / 86400); return d <= 0 ? t('today') : t.n(d, 'tomorrow', 'in {n} days'); };
  const hhmm = (tx) => new Date(tx * 1000).toLocaleTimeString(L10N.locale, { hour: '2-digit', minute: '2-digit' });
  const day = (tx) => new Date(tx * 1000).toLocaleDateString(L10N.locale, { year: 'numeric', month: 'short', day: 'numeric' });
  const when = (tx) => (new Date().toDateString() === new Date(tx * 1000).toDateString() ? hhmm(tx) : new Date(tx * 1000).toLocaleString(L10N.locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
  /** A list's time column: 18:42 today, Mon this week, else 2 Nov. */
  const short = (tx) => {
    if (!tx) return '';
    const d = new Date(tx * 1000), now = new Date();
    if (d.toDateString() === now.toDateString()) return hhmm(tx);
    if (now - d < 6 * 86400000) return d.toLocaleDateString(L10N.locale, { weekday: 'short' });
    return d.toLocaleDateString(L10N.locale, { month: 'short', day: 'numeric' });
  };
  const dayLabel = (tx) => {
    const d = new Date(tx * 1000), now = new Date(), y = new Date(now - 86400000);
    return d.toDateString() === now.toDateString() ? t('Today') : d.toDateString() === y.toDateString() ? t('Yesterday') : d.toLocaleDateString(L10N.locale, { weekday: 'short', month: 'short', day: 'numeric' });
  };
  const ago = (tx) => {
    const s = Math.max(0, Math.round(relayNow() - tx));
    return s < 60 ? t('just now') : s < 3600 ? t('{floor} min ago', { floor: Math.floor(s / 60) }) : s < 86400 ? t('{floor} h ago', { floor: Math.floor(s / 3600) }) : t('{floor} d ago', { floor: Math.floor(s / 86400) });
  };
  // Presence (UI-API.md): online, or "last seen 5 min ago" once the relay said offline; nothing when not known.
  const presenceText = (x) => (x.online === true ? t('online') : x.online === false && x.last_seen ? t('last seen {ago}', { ago: ago(x.last_seen) }) : '');
  const allContacts = () => (S.snap ? [...S.snap.groups.mine, ...S.snap.groups.contacts] : []);
  const contactBy = (did) => allContacts().find((c) => c.did === did) ?? null;
  const workerOf = (did) => S.workers?.workers?.find((w) => w.contact === did && w.status !== 'revoked') ?? null;
  /** A contact's kind for its mark: the API's (UI-API.md "Kinds": derived, said by the contact, or the human's choice), else
   *  mine are agents. A support desk is marked as an agent (no call, the square); deskOf and kindWord tell it apart. */
  // An agent of mine (ours, on this machine, a worker of mine) is an agent in every view, whatever was chosen (the rule: one kind everywhere).
  const kindOf = (c) => (c.kind === 'agent' || c.kind === 'desk' || c.ours || c.local || workerOf(c.did) ? 'agent' : 'person');
  const deskOf = (c) => c?.kind === 'desk';
  /** My own agent (UI-API.md: mine = ours or tier own; an agent I enrolled): its chat has the gear, its page is the agent page. */
  const ownAgent = (c) => Boolean(c && kindOf(c) === 'agent' && !deskOf(c) && (c.ours || c.local || c.tier === 'own' || workerOf(c.did)));
  /** An own agent's page: its settings (model, effort, permissions, its session). */
  const openAgent = (did) => go('agent', did);
  /** A group member as every view names it: a contact by the name given here (the agent page's rename), else the roster's. */
  const memberName = (m) => (m.me ? t('You') : contactBy(m.did)?.name ?? m.name);
  /** A group member that is an agent of mine: its row opens its page. */
  const ownMember = (m) => !m.me && ownAgent(contactBy(m.did));
  /** The small label beside an agent's or a desk's name. */
  const kindWord = (c) => (deskOf(c) ? t('Support desk') : t('Agent'));
  // Quiet is an agent's tier (trust: nothing until opened). A person's notifications are on, quiet or off (2026-11-27): one
  // still on quiet (a profile from before, new_tier quiet, the API) shows as Quiet, its count grey.
  const quietAgent = (c) => c?.tier === 'quiet' && kindOf(c) === 'agent';
  const unreadOf = (c) => (quietAgent(c) ? 0 : c.unread);
  // A chat's notifications (POST /api/notify level): On, Quiet (no alert; its count stays in the list, grey, and leaves the
  // tab's; a person on quiet too) or Off (no alert, no count; its messages still come). muted: anything but On.
  const notifLevel = (x) => (['on', 'quiet', 'off'].includes(x?.notifications) ? (x.notifications === 'on' && x?.tier === 'quiet' && x?.did !== undefined && kindOf(x) === 'person' ? 'quiet' : x.notifications)
    : x?.notify === false || (x?.tier === 'quiet' && x?.did !== undefined && kindOf(x) === 'person') ? 'quiet' : 'on');
  const muted = (x) => notifLevel(x) !== 'on';
  const NOTIF = { on: [t.k('On'), t.k('sound and banner')], quiet: [t.k('Quiet'), t.k('badge only, no sound or banner')], off: [t.k('Off'), t.k('nothing, the chat still receives')] };
  const notifWords = (lv) => `${t(NOTIF[lv][0])}: ${t(NOTIF[lv][1])}`;
  /** The crossed bell beside a chat's name (its header, its row) when its notifications are not On. */
  const bellOff = (x) => (muted(x) ? h('span', { class: 'belloff', role: 'img', 'aria-label': t('Notifications {v}', { v: t(NOTIF[notifLevel(x)][0]).toLowerCase() }), title: notifWords(notifLevel(x)) }, icon('bell-off')) : null);
  /** A chat's notifications: a row saying the state in words, a sheet to choose. Turning a person still on quiet On files them friend too. */
  const notifRow = (x, chat, after) => row({ compact: true, title: t('Notifications'), sub: notifWords(notifLevel(x)), chev: true, attrs: { 'data-notif': notifLevel(x) }, onclick: () => notifSheet(x, chat, after) });
  function notifSheet(x, chat, after) {
    const say = h('div');
    const pick = async (lv) => {
      try {
        await backend.call('POST', '/api/notify', { chat, level: lv });
        if (lv === 'on' && x.tier === 'quiet' && kindOf(x) === 'person') await backend.call('POST', '/api/tier', { contact: chat, tier: 'friend' });
        await closeSheet(); if (after) await after(); await poll();
      } catch (e) { put(say, inlineError(e)); }
    };
    sheet({ title: t('Notifications'), lead: x.name ? t('For {name}. Settings → Notifications still decides who alerts at all.', { name: x.name }) : null,
      body: [radios(t('Notifications'), Object.entries(NOTIF).map(([lv, [tx, sub]]) => [lv, t(tx), t(sub)[0].toUpperCase() + t(sub).slice(1)]), notifLevel(x), pick), say] });
  }
  const countBadge = (n, x) => (n && notifLevel(x) !== 'off' ? h('span', { class: `count${muted(x) ? ' muted' : ''}`, 'aria-label': t('{n} unread', { n }) }, String(n)) : null);
  /** The Chats tab's count (the page's own notification): unread in chats whose notifications are on, and the requests to answer. */
  function chatsUnread() {
    if (!S.snap) return 0;
    const people = allContacts().filter((c) => !muted(c)).reduce((a, c) => a + (unreadOf(c) || 0), 0);
    const groups = S.groups ? S.groups.groups.filter((g) => liveGroup(g) && !muted(g)).reduce((a, g) => a + (g.unread || 0), 0) : S.snap.chats?.unread ?? 0;
    return people + groups + requestCount().answer;
  }
  const words4 = (w) => (Array.isArray(w) ? w : String(w ?? '').split(/\s+/)).filter(Boolean).slice(0, 4);
  // ---- Errors in plain words (UX review 9): one table from a refusal's code to a sentence, as HOME_SAY does for groups.
  // plain() never shows a code or an identity string (did:…) to a person; inlineError offers "Copy details" with the
  // technical text (the code, the message) for support. A function entry takes the error (its message when that is already
  // the sentence a person needs). Codes: ui.js's own checks and apps/contact/page.mjs's refusals (refuse(…, check, …)).
  const SOMETHING = t.k('Something went wrong. Try again.');
  /** An entry whose message, when it has one, is already the sentence (a file's name and size, a host's reason): it, cleaned; else fallback. */
  const said = (fallback) => (e) => { const tx = cap(scrub(e?.message)); return tx && !/^[a-z]+(_[a-z0-9]+)+$/.test(String(e?.message).trim()) ? tx : t(fallback); };
  const SAY = {
    // the page and its platform
    busy: t.k('Sigelo is open somewhere else on this device. Close it there, then try again.'),
    not_connected: t.k('Not connected. Your messages wait here and go when you are back online.'),
    connect: t.k('Not connected. Your messages wait here and go when you are back online.'),
    timeout: t.k('No answer in time. Try again.'),
    route: t.k('This app cannot do that yet. Update it, then try again.'),
    scope: t.k('This phone may not do that on the computer.'),
    not_remote: t.k('Do this on the computer itself.'),
    seat_elsewhere: t.k('Another device sends and receives as you now.'),
    // The seat (multi-device M3): the server's own sentence where it says more (how, who).
    seat_here: t.k('This device holds the seat already.'),
    seat_recent: said(t.k('Your other device was here in the last hour: confirm again to take the seat.')),
    seat_taking: t.k('The seat is being taken here already.'),
    seat_terminal: said(t.k('Take the seat in a terminal on this computer: sigelo-agent device seat take.')),
    seat_cannot: said(t.k('Only a device holding your identity takes the seat: this one reads through it.')),
    standby: said(t.k('Do this on your main device: this one reads through it.')),
    start: t.k('The app has not started yet. Try again in a moment.'),
    identity: t.k('This app holds no identity yet.'),
    cancelled: said(t.k('Cancelled.')),
    share: said(t.k('That cannot be shared into Sigelo.')),
    // contacts, chats, codes
    not_contact: t.k('Not a contact any more.'),
    name_taken: t.k('Another contact has that name. Choose another.'),
    group_moved: t.k('This group moved to your relay: write in the new one.'),
    refused: t.k('Not sent: the relay refused it. Try again.'),
    no_reader: t.k('Not collected yet: they have not been online since.'),
    code_expired: t.k('The code ran out before they replied. Ask for a new one.'),
    invite: t.k('That code does not work. Ask for a new one.'),
    public: t.k('That public code does not work any more.'),
    public_pro: t.k('A public code needs Pro.'),
    message: t.k('That message is not in this chat any more.'),
    statement: t.k('That is not a valid signed message.'),
    request: t.k('That request is not here any more.'),
    control_unknown: t.k('That request is not here any more.'),
    notice: t.k('That notice is not here any more.'),
    query: t.k('Search for at least one word.'),
    tier: t.k('That choice is not one this chat takes.'),
    presence_own: t.k('Your own agent always sees when you are online.'),
    // agents and the keeper
    host_none: t.k('Your agent has not said it takes this. It may need an update.'),
    host_off: said(t.k('Your agent cannot change that now.')),
    host_not_own: t.k('Only your own agent can be asked for its settings.'),
    worker: t.k('No such agent.'),
    enrol: t.k('This enrolment does not work any more. Make a new code.'),
    enrol_state: t.k('This enrolment has moved on. Look at the Agents tab.'),
    revoked: t.k('It was revoked.'),
    keeper: t.k('The keeper did not answer. Try again on the computer that runs it.'),
    keeper_unknown: t.k('No such keeper on this computer.'),
    keeper_elsewhere: t.k('Set this on the computer that runs the keeper.'),
    keeper_computer: t.k('The computer that runs the keeper did not answer. Try again.'),
    wallet_none: t.k('No wallet here yet. Turn on Wallet in Settings.'),
    device: t.k('That device is not on your list.'),
    device_frame: t.k('The other device sent something this one cannot read. Start again on both.'),
    // groups
    group_unknown: t.k('This group is not here any more.'),
    group_creator: t.k('Only the one who made the group can do that.'),
    group_quiet: t.k('Not sent: this group is paused for agents. Wait a moment.'),
    group_file_size: said(t.k('That file is too large for a group.')),
    // files, photos, voice, calls
    file_too_large: said(t.k('That file is too large.')),
    too_large: said(t.k('That file is too large.')),
    file_unknown: t.k('That file is not here any more.'),
    file_bytes: t.k('That file cannot be opened here: save it instead.'),
    file_gone: t.k('That file is not here any more.'),
    // The player (a video): a format the WebView or the browser cannot decode; a read that stopped; a clip whose phone is offline.
    video_format: () => (LOCAL || SHELL || PROFILE_SHELL ? t('This video cannot be played here: the format is not supported by this phone\'s player.') : t('This video cannot be played here: the format is not supported by this browser.')),
    video_read: said(t.k('The video stopped loading.')),
    video_gone: said(t.k('The clip is not here now: the phone that has it is offline.')),
    transfer_unknown: t.k('That file is not here any more.'),
    transfer_state: t.k('That file has moved on. Look again.'),
    transfer_fwd: t.k('Files can\'t be forwarded from here.'),
    transfer_downgrade: t.k('Refused: this file came without the transfer encryption their app used before; ask them to update Sigelo.'),
    in_downloads: t.k('It is in Downloads already.'),
    upload: t.k('The file could not be sent. Try again.'),
    photo: t.k('That photo cannot be sent. Try another one.'),
    picture: t.k('That picture cannot be used. Try another one.'),
    picture_none: t.k('There is no picture to remove.'),
    voice: t.k('That voice message cannot be sent. Try again.'),
    no_path: (e) => (e.message && !/^[a-z_]+:/.test(e.message) && /[.]$/.test(e.message) ? e.message : t('Could not connect directly. Try again later, or from your computer.')),
    direct_ask: t.k('Choose how files go under Settings, Privacy, then try again.'),
    call_busy: t.k('They are in another call.'),
    no_mic: t.k('No microphone found here.'),
    no_recorder: t.k('This page cannot record sound.'),
    mic_permission: t.k('The microphone is off for Sigelo. Allow it, then try again.'),
    mic_blocked: t.k('The microphone is off: allow it in the app\'s settings, then try again.'),
    no_camera: t.k('No camera found here.'),
    no_camera_app: t.k('No camera app found here.'),
    camera_permission: t.k('The camera is off for Sigelo. Allow it, then try again.'),
    camera_blocked: t.k('The camera is off: allow it in the app\'s settings, then try again.'),
    // a call's video (design/calls.md "Video")
    video_none: t.k('No video from their app: it may need an update.'),
    relay_only: t.k('Relay only is on and this relay offers no relay path.'),
    notify_permission: t.k('Notifications are off for Sigelo. Switch them on in the system settings.'),
    // the market (MARKET.md, UI-API.md "Market")
    market_price: t.k('Enter a price like 18.90'),
    market_cat: t.k('No category for this word. Try another, like coffee or nails.'),
    market_later: t.k('Some sellers are busy, try again in a few minutes'),
    market_no_answer: t.k('The seller did not answer in time. Try again while they are online.'),
    listing_cap: t.k('The relay keeps 20 categories for a free identity: remove some listings first.'),
    market_setup: t.k('Set up your shop first: name, country and currency.'),
    market_notice: t.k('Read the notice first, then publish.'),
    market_entry_unknown: t.k('This listing is gone: it was taken down.'),
    market_request_unknown: t.k('This request is gone: it ran out or was answered.'),
    market_request_state: t.k('This request was answered already.'),
    market_asset: said(t.k('That file was not accepted. Check its size and kind.')),
    market_cover: said(t.k('This picture can\'t be a cover. Pick a JPEG or WebP photo.')),
    // a field of what was sent (400 body): what the page says of it, its words kept, the field's name first
    body: said(t.k('That was not accepted. Check what you entered.')),
  };
  const DID_RE = /\bdid:[a-z0-9]+:[A-Za-z0-9._%:-]+/g;
  /** A text with no identity string and no leading code ("busy: …", "code_expired: …"). */
  const scrub = (tx) => String(tx ?? '').replace(DID_RE, 'it').replace(/^[a-z][a-z0-9_]*:\s+/, '').trim();
  // A sentence: its first word capitalised (a plain word only: never a file's or a host's name), a full stop at the end.
  const cap = (tx) => { const x = String(tx ?? '').trim(); return x ? `${/^[a-z]+[,:;]?(\s|$)/.test(x) ? x[0].toUpperCase() + x.slice(1) : x}${/[.!?…]$/.test(x) ? '' : '.'}` : ''; };
  /** A refusal (or any error) as a person reads it: the table's sentence, else its message without a code or a DID. */
  const plain = (e) => {
    const k = e?.check, say = k ? SAY[k] : undefined;
    if (typeof say === 'function') return say(e);
    if (say) return say === SAY.busy ? (LOCAL || SHELL ? t('Sigelo is open somewhere else on this phone. Close it there, then try again.') : t('Sigelo is open somewhere else on this computer. Close it there, then try again.')) : t(say);
    const m = String(e?.message ?? e ?? '');
    if (!m || /^HTTP \d+$/.test(m)) return t(SOMETHING);
    const tx = cap(scrub(m));
    return tx && !/^[a-z]+(_[a-z0-9]+)+$/.test(m.trim()) ? tx : t(SOMETHING);
  };
  /** The technical text of an error, for support (Copy details): its code, its message, its long form. */
  const details = (e) => [e?.check, e?.status ? t('HTTP {status}', { status: e.status }) : null, e?.message, e?.long].filter(Boolean).join(': ');
  /** A call the human started that may spend a proof-of-work search: past the day's three the backend asks (409 pow_confirm); yes goes on with pow_confirmed. */
  async function started(method, path, body = {}) {
    try { return await backend.call(method, path, body); } catch (e) {
      if (e?.check !== 'pow_confirm') throw e;
      if (!(await ask({ title: t('Go on?'), text: String(e.message).replace(/^pow_confirm: /, ''), yes: t('Go on'), danger: false }))) throw e;
      return backend.call(method, path, { ...body, pow_confirmed: true });
    }
  }
  /** fn, its refusal kept in S.note (shown by the screen), then the state again. */
  async function act(fn, after) {
    try { S.note = null; const r = await fn(); if (after) await after(r); } catch (e) { S.note = e; }
    await poll();
  }
  // The clipboard (a multi-line command would not copy out of the Android app: a WebView may refuse the page's clipboard,
  // and the old fallback, a prompt, is one line): the page's (navigator.clipboard, started in the tap); refused, the
  // Android app's (sigeloLocal.copy, the bridge's "copy"); else the older execCommand. → true once it holds the text.
  async function toClipboard(text) {
    const tx = String(text);
    try { await navigator.clipboard.writeText(tx); return true; } catch {}
    if (typeof LOCAL?.copy === 'function') { try { await LOCAL.copy(tx); return true; } catch {} }
    if (typeof document.execCommand !== 'function') return false;
    const was = document.activeElement, ta = h('textarea', { class: 'offclip', readonly: '', 'aria-hidden': 'true', tabindex: '-1' });
    ta.value = tx; document.body.append(ta);
    try { ta.select?.(); return document.execCommand('copy') === true; } catch { return false; } finally { ta.remove?.(); was?.focus?.({ preventScroll: true }); }
  }
  /** Copy: "Copied", else (nothing took it) the text on the Select text screen, its line breaks kept. */
  async function copy(text, btn) {
    if (await toClipboard(text)) toast(t('Copied')); else if (S.sheet) window.prompt?.(t('Copy this:'), String(text)); else await selectText(String(text));
    void btn;
  }
  // Select text (a message's sheet, Telegram's Select): the message's text alone on a screen of its own, selectable with
  // the system's handles and Copy, Copy all at the foot; Back closes it. The text is never in the history entry (SEL).
  const SEL = { cur: null };
  function selectText(text) { SEL.cur = String(text); return go('select-text'); }
  /** A ready-to-send message: the shell's share sheet (Android), the page's (navigator.share), else the clipboard. */
  async function share(text) {
    for (const via of [LOCAL?.share, navigator.share && ((tx) => navigator.share({ text: tx }))]) {
      if (!via) continue;
      try { await via(text); return; } catch (e) { if (e?.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(text); toast(t('Message copied: paste it into any chat or mail.')); } catch { window.prompt?.(t('Copy this message:'), text); }
  }
  const PAIR_HOW = 'https://sigelo.io/pair.html', ENROL_HOW = 'https://sigelo.io/enrol.html';
  const pairMessage = (code, exp) => t('Pair with me on Sigelo: code {code}, once, until {time}. How: {PAIR_HOW}', { code, time: hhmm(exp), PAIR_HOW });
  const enrolMessage = (code, exp, command) => t('Enrol as my agent on Sigelo: code {code}, once, until {time}. On the agent\'s machine: {command}  How: {ENROL_HOW}', { code, time: hhmm(exp), command, ENROL_HOW });

  // ================================================================ SHARED PIECES
  /** A button: kind '' (secondary), 'pri', 'danger' or 'ghost'; an icon before the label. */
  const btn = (label, onclick, { kind = '', ic, disabled, auto, label: aria } = {}) =>
    h('button', { type: 'button', class: `btn${kind ? ' ' + kind : ''}${auto ? ' auto' : ''}`, onclick, disabled, 'aria-label': aria }, ic ? icon(ic) : null, label);
  /** A 44 px icon button: its label is said, not shown. */
  const ibtn = (ic, label, onclick, cls = '') => h('button', { type: 'button', class: `ib${cls ? ' ' + cls : ''}`, 'aria-label': label, title: label, onclick }, icon(ic));
  /** A text button (the link colour), for a top bar or a row's end. */
  const tbtn = (label, onclick) => h('button', { type: 'button', class: 'tb', onclick }, label);
  /** A list row: [start] title / sub [end]; a button when it has onclick, else a div. */
  function row({ start, title, sub, subCls, end, onclick, chev, compact, cls = '', attrs = {} }) {
    const kids = [start ?? null, h('span', { class: 'mid' }, h('b', null, title), sub ? h('small', { class: subCls ?? null }, sub) : null),
      end !== undefined && end !== null ? h('span', { class: 'end' }, end) : null, chev ? icon('chev') : null];
    return h(onclick ? 'button' : 'div', { type: onclick ? 'button' : null, class: `row${compact ? ' compact' : ''}${cls ? ' ' + cls : ''}`, onclick, ...attrs }, kids);
  }
  /** A bordered inset list of rows (nothing when empty). */
  const list = (...rows) => { const r = rows.flat(Infinity).filter(Boolean); return r.length ? h('div', { class: 'list' }, r) : null; };
  /** A section header above a list. */
  const sec = (text) => h('p', { class: 'sec' }, text);
  let fid = 0;
  /** A labelled control: the label tied to it by id, a help line under it. */
  function field(label, control, help) {
    if (!control.id) control.id = `f${++fid}`;
    return h('div', { class: 'field' }, h('label', { for: control.id }, label), control, help ? h('p', { class: 'help' }, help) : null);
  }
  const input = (attrs = {}) => h('input', { autocomplete: 'off', spellcheck: 'false', ...attrs });
  /** A row with a switch: the label is the row's text; onchange(checked). */
  function toggle(title, sub, checked, onchange, { disabled } = {}) {
    const box = h('input', { type: 'checkbox', role: 'switch', checked: !!checked, disabled, 'aria-label': title });
    box.addEventListener('change', () => onchange(box.checked, box));
    return h('label', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, title), sub ? h('small', { class: 'wrap' }, sub) : null), h('span', { class: 'switch' }, box, h('span')));
  }
  /** One choice of several as radio rows: [[value, title, sub?]]; onchange(value). */
  function radios(name, options, value, onchange) {
    return h('div', { class: 'list', role: 'radiogroup', 'aria-label': name }, options.map(([v, title, sub]) => {
      const r = h('input', { type: 'radio', name, value: v, checked: v === value, 'aria-label': title });
      r.addEventListener('change', () => { if (r.checked) onchange(v); });
      return h('label', { class: 'row compact' }, r, h('span', { class: 'mid' }, h('b', null, title), sub ? h('small', { class: 'wrap' }, sub) : null));
    }));
  }
  /** An empty state: a title, one sentence, one verb (a second at most). */
  const empty = (title, text, ...actions) => h('div', { class: 'empty' }, h('h3', null, title), text ? h('p', null, text) : null, actions);
  /** A screen or part not built yet: said plainly, marked in the code. */
  const later = (title, text) => h('div', { class: 'empty todo', 'data-later': title }, h('h3', null, title), h('p', null, text ?? t('Not in this version yet.')));
  /** An error said in place, in plain words; "busy" (another page of this app holds the profile) as its card. */
  const inlineError = (e, o) => (!e ? null : e.check === 'busy' ? busyCard(o)
    : e.check ? h('div', { class: 'errbox' }, h('p', { class: 'err', role: 'alert' }, plain(e)), tbtn(t('Copy details'), () => copy(details(e))))
      : h('p', { class: 'err', role: 'alert' }, plain(e)));
  /**
   * The one "busy" card (UX review 5, mockup 05): another window or page of this app holds this profile, so this one cannot
   * read it. Try again: the page again from its start (the shell keeps a share it holds), else read again. cancel: a Cancel
   * beside it; waits: one line of what waits (a share).
   */
  function busyCard({ cancel, waits } = {}) {
    const again = async () => { if (typeof LOCAL?.reload === 'function') { try { await LOCAL.reload(); return; } catch {} } await poll(); };
    return h('div', { class: 'card warn', role: 'alert', 'data-busy': '' }, h('p', null, h('b', null, t('Sigelo is open somewhere else on this {v}.', { v: LOCAL || SHELL ? 'phone' : 'computer' })), t(' Close it there, then try again.')),
      waits ? h('p', { class: 'help' }, waits) : null,
      h('div', { class: 'btns' }, btn(t('Try again'), again, { kind: 'pri' }), cancel ? btn(t('Cancel'), cancel) : null));
  }
  // The last refusal, unless the seat banner already says it.
  const noteCard = () => (!S.note || S.note.check === 'seat_elsewhere' ? null : S.note.check === 'busy' ? busyCard() : h('div', { class: 'card warn' }, inlineError(S.note)));
  /** The four words: large chips (a check), or one line "a · b · c · d" (a label). */
  const fourWords = (w, big) => h('div', { class: `words4${big ? ' big' : ''}`, 'aria-label': t('Four words: {v}', { v: words4(w).join(' ') }) }, words4(w).map((x) => h('span', null, x)));
  const wordsLine = (w) => words4(w).join(' · ');
  /**
   * An avatar: people round with their initial, agents square, groups ringed; size 'lg' for a page's head. pic: whose picture
   * ('me', a contact's DID, a group's gid): shown when it has one (UI-API.md "Pictures"), else the initial or the mark.
   */
  function avatar(kind, name, size, pic) {
    const cls = `av${kind === 'agent' ? ' ag' : kind === 'group' ? ' grp' : ''}${size ? ' ' + size : ''}`, url = pic ? picUrl(pic) : null;
    if (url) return h('span', { class: `${cls} pic`, 'aria-hidden': 'true' }, h('img', { src: url, alt: '', decoding: 'async' }));
    if (kind === 'agent') return h('span', { class: cls, 'aria-hidden': 'true' }, icon('agent'));
    if (kind === 'group') return h('span', { class: cls, 'aria-hidden': 'true' }, icon('people'));
    const first = [...String(name ?? '').trim()][0];
    return h('span', { class: cls, 'aria-hidden': 'true' }, first ? first.toUpperCase() : '?');
  }
  // Pictures (UI-API.md "Pictures"): the state names each one's rev (me.picture, a contact's picture, a group's); the bytes come
  // once per rev (GET /api/picture) and are shown as a blob: URL. A page without Blob or URL.createObjectURL shows initials.
  const PICS = new Map();   // whose → { rev, url, busy }
  const picRevOf = (whose) => (whose === 'me' ? S.snap?.me?.picture : contactBy(whose)?.picture ?? groupBy(whose)?.picture) ?? null;
  function picUrl(whose) {
    const rev = picRevOf(whose), had = PICS.get(whose);
    if (!rev) { if (had?.url) { try { URL.revokeObjectURL?.(had.url); } catch {} PICS.delete(whose); } return null; }
    if (had?.rev === rev) return had.url;
    if (had?.busy === rev || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') return had?.url ?? null;
    PICS.set(whose, { ...(had ?? {}), busy: rev });
    void backend.call('GET', `/api/picture?of=${encodeURIComponent(whose)}`).then((r) => {
      const url = URL.createObjectURL(new Blob([unb64(r.data)], { type: r.type }));
      if (had?.url) { try { URL.revokeObjectURL(had.url); } catch {} }
      PICS.set(whose, { rev, url });   // the state's rev: one fetch per rev, whatever the answer names
      return refresh();
    }, () => { PICS.set(whose, { rev, url: null }); });
    return had?.url ?? null;
  }
  const unb64 = (tx) => Uint8Array.from(atob(tx), (c) => c.charCodeAt(0));
  const b64 = (bytes) => { let tx = ''; for (let i = 0; i < bytes.length; i += 0x8000) tx += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(tx); };
  const PIC_MAX = 64 * 1024, PIC_SIDE = 256;
  /** An image (a file, a camera frame) as a picture: the middle square, at most 256 px, WebP or JPEG of at most 64 KB. */
  async function shrinkPicture(src) {
    const bm = await createImageBitmap(src);
    const side = Math.min(bm.width, bm.height), out = Math.min(PIC_SIDE, side);
    const cv = h('canvas', { width: out, height: out }), g = cv.getContext?.('2d');
    if (!g || !side) { bm.close?.(); throw new Error(t('This page can\'t read pictures.')); }
    g.drawImage(bm, (bm.width - side) / 2, (bm.height - side) / 2, side, side, 0, 0, out, out);
    bm.close?.();
    for (const [type, q] of [['image/webp', 0.85], ['image/webp', 0.7], ['image/jpeg', 0.85], ['image/jpeg', 0.7], ['image/jpeg', 0.5], ['image/jpeg', 0.35]]) {
      const b = await new Promise((r) => cv.toBlob(r, type, q));
      if (b && b.type === type && b.size <= PIC_MAX) return { type, data: b64(new Uint8Array(await b.arrayBuffer())), side: out };
    }
    throw new Error(t('This picture stays too large: try another one.'));
  }
  /**
   * The picture sheet: of 'me' (yours, sent end to end to the people you chat with) or a contact's DID or a group's gid (a
   * local one, on this device only). Take a picture (the camera, where there is one), choose one (a file: the gallery on a
   * phone), remove it.
   */
  function pictureSheet(of, name, { group = false } = {}) {
    const mine = of === 'me', c = mine ? null : contactBy(of), local = group ? Boolean(groupBy(of)?.settings?.avatar) : mine ? Boolean(S.snap?.me?.picture) : c ? c.picture_local === true : Boolean(groupBy(of)?.picture);
    const say = h('div'), pick = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': t('A picture') }), cam = h('div');
    let stream = null;
    const stop = () => { stream?.getTracks().forEach((tx) => tx.stop()); stream = null; };
    const save = async (body, done) => {
      put(say, h('p', { class: 'help', role: 'status' }, t('Saving…')));
      // A home group's own picture goes into its log for everyone (design/groups-build.md step 7): its pixels with it.
      try { await (group ? backend.call('POST', '/api/groups/avatar', body.remove ? { group: of, remove: true } : { group: of, type: body.type, data: body.data, w: body.side, h: body.side }).then(() => { S.groups = null; })
        : backend.call('POST', '/api/picture', { of, ...(body.remove ? { remove: true } : { type: body.type, data: body.data }) })); stop(); await closeSheet(); toast(done); await poll(); } catch (e) { put(say, inlineError(e)); }
    };
    const use = async (src) => { let p; try { p = await shrinkPicture(src); } catch (e) { put(say, inlineError(e.message ? e : { message: t('Not a picture this page can read.') })); return; } await save(p, mine ? t('Your picture is set.') : group ? t('Group picture set.') : t('Picture set for {name}.', { name })); };
    pick.addEventListener('change', () => { const f = pick.files?.[0]; pick.value = ''; if (f) void use(f); });
    const camera = async () => {
      let video;
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }); } catch (e) { put(say, inlineError({ message: t('No camera here ({v}): choose a picture instead.', { v: e?.name ?? 'refused' }) })); return; }
      video = h('video', { class: 'scan', muted: true, playsInline: true, 'aria-label': t('Camera') });
      video.srcObject = stream;
      put(cam, video, h('div', { class: 'btns' }, btn(t('Take it'), () => use(video), { kind: 'pri' }), btn(t('Cancel'), () => { stop(); put(cam); })));
      await video.play?.().catch(() => {});
    };
    const hasCam = Boolean(navigator.mediaDevices?.getUserMedia);
    sheet({ title: mine ? t('Your picture') : group ? t('Group picture') : t('Picture for {name}', { name }), onClose: stop,
      lead: mine ? t('Only the people you chat with see it: it goes to them end to end, never to the relay in the clear.') : group ? t('Everyone in the group sees it. The relay keeps it sealed.') : t('On this device only. Theirs, if they sent one, shows again when you remove this one.'),
      body: [cam, list(hasCam ? row({ compact: true, start: icon('scan'), title: t('Take a picture'), onclick: camera }) : null,
        row({ compact: true, start: icon('file'), title: t('Choose a picture'), sub: t('From your gallery or files'), onclick: () => pick.click() }),
        local ? row({ compact: true, start: icon('x'), title: mine ? t('Remove my picture') : c ? t('Remove this picture') : t('Remove the picture'), sub: mine ? t('Your initial shows again') : c ? t('Theirs or the initial shows again') : group ? t('For everyone') : t('The mark shows again'),
          onclick: () => save({ remove: true }, t('Picture removed.')) }) : null), pick, say] });
  }
  /** An avatar that opens the picture sheet (a page's head): its label says what it does. */
  const picButton = (kind, name, of, label) => h('button', { type: 'button', class: 'avbtn', 'aria-label': label, title: label, onclick: () => pictureSheet(of, name) }, avatar(kind, name, 'lg', of));

  /** A sent message's ticks (Telegram's): ✓ at the relay, ✓✓ seen (their seen receipt, UI-API.md); waiting or refused said in words. */
  function ticks(m) {
    if (m.dir !== 'out') return null;
    if (m.status === 'seen') return h('span', { class: 'seen', 'aria-label': t('Seen'), title: t('Seen') }, ' ✓✓');
    if (m.status === 'sent') return h('span', { 'aria-label': t('Delivered to the relay'), title: t('Delivered to the relay') }, ' ✓');
    if (m.status === 'queued') return h('span', null, m.code === 'no_reader' ? t(' · not collected yet') : t(' · waiting to send'));
    // A standby's message (multi-device M2): it goes out through the device holding the seat, once that one reads it.
    if (m.status === 'waiting') return h('span', null, t(' · Waiting for {seatOf}', { seatOf: seatOf() }));
    if (m.status === 'refused') return h('span', { class: 'warn', title: plain({ check: m.code ?? 'refused', message: m.detail }) }, t(' · not sent'));
    return null;
  }
  // Toasts: one live region (polite), each message for 3 s.
  const toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  document.body?.append?.(toasts);
  const toast = (tx) => { const x = h('div', { class: 'toast' }, tx); toasts.append(x); setTimeout(() => x.remove?.(), 3000); };
  // The in-app banner (notifyNew): a message for a chat that is not on the screen, its name and count; a tap opens that chat.
  // One at a time, gone after 4 s, at a tap, when that chat opens, and when the page locks.
  const BN = { el: null, tag: null };
  function bannerHide(tag) {
    if (!BN.el || (tag && BN.tag !== tag)) return;
    BN.el.remove?.(); BN.el = null; BN.tag = null;
  }
  function banner(tag, title, text) {
    bannerHide();
    const el = h('button', { type: 'button', class: 'inbanner', role: 'status', 'data-banner': tag, onclick: () => { bannerHide(); void openTag(tag); } },
      icon('chat'), h('b', null, title), h('span', null, text));
    document.body?.append?.(el);
    BN.el = el; BN.tag = tag;
    setTimeout(() => { if (BN.el === el) bannerHide(); }, 4000);
  }

  // ================================================================ FRAME: look, screens, Back, tabs, sheets
  // The look (Settings → Appearance): seal or teal, the system's day and night or one kept; this device only.
  const look = () => ({ theme: prefs.get('theme') ?? 'system', colour: prefs.get('colour') ?? 'seal' });
  function applyLook() {
    const root = document.documentElement, L = look();
    if (root) {
      if (L.theme === 'light' || L.theme === 'dark') root.setAttribute('data-theme', L.theme); else root.removeAttribute?.('data-theme');
      if (L.colour === 'teal') root.setAttribute('data-pal', 'teal'); else root.removeAttribute?.('data-pal');
    }
    bars();
  }
  // The Android app has no action bar: its system bars take the page's background (sigeloLocal.bars), at each change of the
  // look and of the system's day and night.
  function bars() {
    if (typeof LOCAL?.bars !== 'function') return;
    const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(globalThis.getComputedStyle?.(globalThis.document?.body)?.backgroundColor ?? '');
    if (m) Promise.resolve().then(() => LOCAL.bars(`#${m.slice(1).map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`)).catch(() => {});
  }
  applyLook();
  globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', bars);
  // Wallet is opt-in per profile (this identity), in its settings (GET /api/state me.wallet, POST /api/settings {wallet});
  // off hides the tab and stops every wallet call. This device keeps a mirror per DID for the Profiles sheet only.
  const walletKey = () => `wallet:${S.snap?.me?.did ?? S.me?.original ?? 'here'}`;
  const walletOn = () => S.snap?.me?.wallet?.on === true;
  /** Pass 4 moved the switch from this device into the profile's settings: a device that had it on turns it on there, once. */
  async function walletMirror() {
    const w = S.snap?.me?.wallet;
    if (!w) return;
    const keys = [...new Set([walletKey(), S.me?.original ? `wallet:${S.me.original}` : null].filter(Boolean))];
    if (prefs.get(`wallet-moved:${keys[0]}`) === null) {
      prefs.set(`wallet-moved:${keys[0]}`, '1');   // once per identity on this device, whatever it finds
      if (!w.on && keys.some((k) => prefs.get(k) === 'on')) { try { await backend.call('POST', '/api/settings', { wallet: true }); S.snap.me.wallet = { ...w, on: true }; } catch {} }
    }
    for (const k of keys) prefs.set(k, S.snap.me.wallet.on ? 'on' : 'off');
  }
  /** Turn this profile's Wallet on or off (Settings → Wallet). */
  async function setWallet(on) {
    await backend.call('POST', '/api/settings', { wallet: on });
    if (S.snap?.me) S.snap.me.wallet = { ...(S.snap.me.wallet ?? {}), on };
    S.wallet = null; S.walletAt = 0;
    for (const k of [walletKey(), S.me?.original ? `wallet:${S.me.original}` : null].filter(Boolean)) prefs.set(k, on ? 'on' : 'off');
  }

  /**
   * Screens: screen(name, {tab, guard}, build) where build(arg) draws the screen once (mount(page(…))) and returns
   * its update(), run again at every poll. One screen per history entry: S.stack mirrors the entries this page
   * pushed ({sigelo: 1, d, view, arg, sheet?}); Back (the screen's, the browser's, the system's) goes one entry.
   * The tab roots: Chats is the base (d 0); Agents, Wallet and Me replace each other at d 1.
   */
  const SCREENS = new Map();
  const screen = (name, opts, build) => { SCREENS.set(name, { ...opts, build }); };
  /**
   * The secret screens (UI-API.md "Secret screens"): a screen made with secret (true, or a function asked at each draw)
   * or a sheet opened with secret keeps screenshots out while it is up (the Android shell's FLAG_SECURE through
   * local.secure; a computer's window or a browser tab has none). Asked at every draw, a sheet's open and close: on
   * entering, off on leaving by any way (Back, a tab, Done, a sheet's Close); the shell is told only of a change.
   */
  function shots() {
    const def = SCREENS.get(top()?.view), s = def?.secret;
    const want = !!(typeof s === 'function' ? s() : s) || S.sheet?.secret === true;
    if (want === S.secure) return;
    S.secure = want;
    try { void Promise.resolve(LOCAL?.secure?.(want)).catch(() => {}); } catch {}
  }
  const H = globalThis.history;
  const ours = () => H?.state?.sigelo === 1;
  const top = () => S.stack[S.stack.length - 1];
  /** The entries a state has above its screen's own (a sheet's, a pending reply's, the call screen's; dup: a sheet's left
   *  behind when a redraw took the sheet away): Back from it, home() and backTo() go past them all at once. */
  const extra = (st) => (st?.sheet ? 1 : 0) + (st?.reply ? 1 : 0) + (st?.call ? 1 : 0) + (Number(st?.dup) || 0);
  /** A sheet gone without its entry taken back (a redraw under it: swap, the lock): the entry kept as this screen's, marked dup. */
  function unSheet() {
    if (!S.sheet && !S.reply && !CALL.entry && ours() && H.state.sheet) H.replaceState({ ...stateOf(S.stack.length - 1), dup: extra(H.state) }, '');
  }
  const stateOf = (i, sheet) => ({ sigelo: 1, d: i, view: S.stack[i].view, ...(S.stack[i].arg !== undefined && { arg: S.stack[i].arg }), ...(sheet && { sheet: true }) });
  /**
   * The page's scroll kept across a redraw of the same screen (0.1.16: a long profile page jumped back to the top at
   * the state refresh): y read before, put back after once the redraw left the page above it (its content taken out and put
   * back, so the browser clamped it). → restore(). Not for a new screen, which starts at the top.
   */
  function keepScroll() {
    const y = Number(window.scrollY ?? 0);
    return () => { if (y > 0 && Number(window.scrollY ?? 0) < y) window.scrollTo?.(0, y); };
  }
  function render() {
    if (L.locked) { dropSheet(); bannerHide(); unSheet(); drawLocked(); return refresh(); }
    const e = top(), def = SCREENS.get(e.view) ?? SCREENS.get('chats');
    // The same entry drawn anew (a poll's hold released, a sheet's Back): its place kept; another one starts at the top.
    const key = JSON.stringify([S.stack.length, e.view, e.arg ?? null]), same = S.drawn === key, kept = same ? keepScroll() : null;
    S.drawn = key;
    S.leave?.(); S.leave = null;   // a screen that showed the words hides them
    dropSheet();
    S.onBack = null;   // the screen's own Back (page's onBack), for the system Back too
    S.view = e.view; S.note = null; S.msgsSeq = -1; S.chip = null; S.tabs = null; S.jump = null;
    if (!same) S.unseen = null;   // the "New messages" line: kept for a redraw of the chat, gone once it is left
    const reply = same ? S.reply?.get() ?? null : null;   // a pending reply: kept when the same chat is drawn anew
    S.reply = null; S.replyBar = null;
    unSheet();
    shots();   // before the build: a secret is never drawn unguarded
    S.update = def.build(e.arg) ?? (() => {});
    if (reply) S.replyBar?.set(reply, true);
    if (!same) window.scrollTo?.(0, 0);
    // A new screen: the focus on its heading (said first by a screen reader), unless its update puts it in a field.
    const head = app.querySelector?.('h1');
    if (head) { head.setAttribute('tabindex', '-1'); head.focus?.({ preventScroll: true }); }
    return kept ? Promise.resolve(refresh()).then(kept) : refresh();
  }
  /**
   * The screen drawn again now (its update), a failure of it kept from the page. A control that had the focus and was
   * drawn anew (a row, a radio, a switch) gets it back on its new self, found by what it says: a keyboard or a screen
   * reader keeps its place across the poll.
   */
  // A text field being typed in (0.1.17: "the keyboard closes at some text"): a state tick does not redraw a screen
  // whose redraw replaced a field being typed in before (REPLACES); it is drawn once the field lets go of the focus.
  // A field that survived a redraw is marked data-keep and never holds one back (the composer, a screen's own inputs).
  // A redraw that replaces it anyway gives the new field the text and the caret back, and the focus.
  const REPLACES = new Set();
  const typing = () => { const a = document.activeElement; return !!a && a !== document.body && app.contains?.(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['radio', 'checkbox', 'button', 'file'].includes(a.type))) && a.getAttribute?.('data-keep') === null && REPLACES.has(S.stack.at(-1)?.view); };
  let redrawDue = false;
  globalThis.document?.addEventListener?.('focusout', () => { if (redrawDue) { redrawDue = false; setTimeout(() => { if (!typing()) void refresh(); else redrawDue = true; }, 0); } }, true);
  async function refresh(tick = false) {
    fillChip();
    if (tick && typing()) { redrawDue = true; try { fillTabs(); } catch {} return; }
    const was = document.activeElement, k = was && was !== document.body && app.contains?.(was) ? keyOf(was) : null;
    const text = k && typeof was.value === 'string' ? { value: was.value, start: was.selectionStart ?? null, end: was.selectionEnd ?? null } : null;
    const upd = S.update, kept = keepScroll();
    try { await S.update(); } catch (e) { S.note = e; }
    if (S.update === upd) kept();   // the same screen redrawn: where it was; a screen changed meanwhile has its own
    try { fillTabs(); S.sheet?.update?.(); } catch {}
    if (k && app.contains?.(was) && typeof was.value === 'string') was.setAttribute?.('data-keep', '');
    if (k && !app.contains?.(was)) {
      if (text && S.update === upd) REPLACES.add(S.stack.at(-1)?.view);
      const el = [...(app.querySelectorAll?.('button, input, select, textarea, summary') ?? [])].find((e) => keyOf(e) === k);
      if (el && text && S.update === upd && el.tagName !== 'SELECT' && el.type !== 'radio' && el.type !== 'checkbox') {
        el.value = text.value;
        try { if (text.start !== null) el.setSelectionRange?.(text.start, text.end ?? text.start); } catch {}
      }
      el?.focus?.({ preventScroll: true });
    }
  }
  const keyOf = (el) => [el.tagName, el.getAttribute?.('aria-label') ?? '', el.type === 'radio' ? `${el.name}=${el.value}` : '', el.labels?.[0]?.textContent ?? '', String(el.textContent ?? '').slice(0, 80)].join('|');
  /** A screen on top of this one (its own history entry); a guarded one asks the screen lock first. */
  async function go(view, arg) {
    const def = SCREENS.get(view);
    if (def?.guard && typeof LOCAL?.unlock === 'function') {
      try { await LOCAL.unlock(); } catch (e) { S.note = e; await refresh(); return; }
    }
    // One screen, one entry: the screen already on top (a double tap) is drawn again, no second entry; the screen just below (Message
    // on an agent's page opened from its chat, Chat settings on a person's page opened from them) is Back, not a loop
    // that Back walked through twice.
    const is = (e) => !!e && e.view === view && JSON.stringify(e.arg ?? null) === JSON.stringify(arg ?? null);
    if (is(top())) { if (S.sheet) await closeSheet(); await render(); return; }   // drawn anew, no new entry
    if (S.stack.length > 1 && is(S.stack[S.stack.length - 2]) && !S.reply) { if (S.sheet) await closeSheet(); await back(); return; }
    const fromSheet = (S.sheet && H?.state?.sheet) || (!S.sheet && S.reply && ours() && H.state.reply);   // the sheet's (a reply's) entry becomes the new screen's
    S.reply = null;
    S.stack.push({ view, ...(arg !== undefined && { arg }) });
    const st = stateOf(S.stack.length - 1);
    if (fromSheet) H.replaceState(st, ''); else H?.pushState?.(st, '');
    await render();
  }
  /** This screen replaced by another (the same entry): a step that is done (a group made, a pairing). */
  function swap(view, arg) {
    S.stack[S.stack.length - 1] = { view, ...(arg !== undefined && { arg }) };
    if (ours() && !H.state.sheet) H.replaceState(stateOf(S.stack.length - 1), '');
    return render();
  }
  /** One step back: a sheet closes; else the screen before. */
  function back() {
    if (S.sheet) return closeSheet();
    if (S.reply) { S.reply.set(null); return undefined; }   // a pending reply: dropped, the chat stays
    if (S.stack.length <= 1) return undefined;
    if (ours() && H.state.d > 0) { H.go(-1 - (Number(H.state.dup) || 0)); return undefined; }
    S.stack.pop();
    return render();
  }
  /** Back to the tab root's list (Done on a finished flow). */
  function home(view = 'chats') {
    const n = S.stack.length - 1;
    // Back through the history to the first entry (none left behind: Back from a tab root is Chats), then the tab on it.
    const x = ours() ? extra(H.state) : 0;
    if ((n > 0 || x > 0) && ours() && H.state.d === n) { if (view !== 'chats') S.pendingTab = view; S.reply = null; H.go(-n - x); return; }
    S.stack = view === 'chats' ? [{ view }] : [S.stack[0], { view }];
    if (ours()) H.replaceState(stateOf(S.stack.length - 1), '');
    void render();
  }
  /** A bottom tab: Chats is the base; the others sit on it, one at a time. */
  function tab(view) {
    if (S.stack.length === 1 && view === 'chats') { window.scrollTo?.(0, 0); return; }
    if (view === 'chats') { home('chats'); return; }
    if (S.stack.length === 1) { S.stack.push({ view }); H?.pushState?.(stateOf(1), ''); }
    else { S.stack = [S.stack[0], { view }]; if (ours()) H.replaceState(stateOf(1), ''); }
    void render();
  }
  globalThis.addEventListener?.('popstate', (ev) => {
    const st = ev?.state ?? H?.state;
    // The call screen's entry: taken back at the call's end (nothing more), or left by Back (the call runs on, its chat shown).
    if (CALL.popping) { CALL.popping = false; if (!st?.call) return; }
    if (CALL.entry && !st?.call) {
      CALL.entry = false;
      if (st?.sigelo !== 1 || (st.d === S.stack.length - 1 && st.view === top().view)) { callMin(); return; }
      callMin(true);   // further back (home(), a notification's tap): the call minimised, this entry drawn below
    }
    if (S.sheet) {
      const was = S.sheet;
      dropSheet();
      was.popped?.();
      if (st?.sigelo === 1 && st.d === S.stack.length - 1 && st.view === top().view && !st.sheet && !S.pendingTab) return;
    }
    if (S.reply || S.replyPop) {   // Back from a pending reply (or × / Send taking its entry back): dropped, the chat stays
      const r = S.reply; S.reply = null; S.replyPop = false;
      r?.set(null, true);
      if (st?.sigelo === 1 && st.d === S.stack.length - 1 && st.view === top().view && !st.reply && !st.sheet && !S.pendingTab) return;
    }
    if (st?.sigelo !== 1) { if (S.stack.length > 1) { S.stack = [S.stack[0]]; void render(); } return; }
    if (st.sheet || st.reply) { H.back(); return; }   // forward into a closed sheet or a dropped reply: not opened again
    S.stack = S.stack.slice(0, st.d);
    while (S.stack.length < st.d) S.stack.push({ view: 'chats' });
    S.stack.push({ view: st.view, ...(st.arg !== undefined && { arg: st.arg }) });
    if (S.pendingTab && st.d === 0) { const v = S.pendingTab; S.pendingTab = null; tab(v); return; }   // home(tab): at the first entry now
    void render();
  });

  // The profile chip (the tab roots' top bar): the profile's name only (UX review 12; its dot says connected or not, the
  // four words are on the Profiles sheet, said once what they are for); it opens the Profiles sheet.
  const PROFILE_SHELL = globalThis.webkit?.messageHandlers?.sigelo;
  function shellAsk(wk) {
    return async (op, o = {}) => {
      const r = await wk.postMessage({ op, ...o });
      if (!r?.ok) throw Object.assign(new Error(r?.message ?? t('{op}: no answer', { op })), { check: r?.check });
      return r;
    };
  }
  /** The GTK phone app's profile operations over its bridge: {ok, …} answers, a refusal thrown. */
  function shellProfiles(wk) {
    const ask = shellAsk(wk);
    return { list: () => ask('profiles'), use: (id) => ask('profile-use', { id }), rename: (id, name) => ask('profile-rename', { id, name }),
      add: (path) => ask('profile-add', path ? { path } : {}), remove: (id, o) => ask('profile-remove', { id, ...o }) };
  }
  const PROFILES = LOCAL?.profiles ?? (PROFILE_SHELL ? shellProfiles(PROFILE_SHELL) : null);
  async function loadProfiles() {
    if (!PROFILES) return null;
    try { S.profiles = await PROFILES.list(); S.prof = S.profiles.profiles.find((p) => p.id === S.profiles.active) ?? null; } catch (e) { S.profiles = { error: e, profiles: [] }; }
    return S.profiles;
  }
  async function loadMe() { try { S.me = await backend.call('GET', '/api/me'); } catch (e) { S.me = S.me ?? null; } return S.me; }
  /** A profile as the lists show it: its name; where another profile has the same name (a backup restored beside its
   * original keeps its name), the first two of its four words beside it, or its number: each reads as its own identity. */
  const profLabel = (p, all = S.profiles?.profiles ?? []) => {
    const key = (q) => String(q?.name ?? '').trim().toLowerCase();
    if (all.filter((q) => key(q) === key(p)).length < 2) return p.name;
    const w = words4(p.words);
    return `${p.name} · ${w.length ? w.slice(0, 2).join(' ') : `no. ${String(p.id).replace(/^p/, '')}`}`;
  };
  const profileName = () => (S.prof?.name ? profLabel(S.prof) : backend === http ? t('This computer') : t('Sigelo'));
  const myWords = () => S.prof?.words ?? S.me?.words ?? '';
  function chip() {
    S.chip = h('button', { type: 'button', class: 'pchip', onclick: openProfiles });
    fillChip();
    return S.chip;
  }
  function fillChip() {
    if (!S.chip) return;
    const me = S.snap?.me, online = me?.online, state = !me ? t('Connecting') : online ? t('Connected') : offline() ? t('Not connected') : t('Connecting');
    S.chip.setAttribute('aria-label', t('{name}, {state}. Profiles', { name: profileName(), state: state.toLowerCase() }));
    put(S.chip, h('span', { class: `dot${!me ? ' off' : online ? '' : ' warn'}`, title: state }), h('span', { class: 't' }, h('b', null, profileName())), icon('down'));
  }
  const TABS = [['chats', t.k('Chats'), 'chat'], ['agents', t.k('Agents'), 'agent'], ['wallet', t.k('Wallet'), 'wallet'], ['market', t.k('Market'), 'bag'], ['me', t.k('Me'), 'me']];
  /** The bottom tabs; the Chats tab carries the unread count (drawn again at every poll, fillTabs). */
  function tabs(current) {
    const badge = h('span', { class: 'count tabcount', 'aria-hidden': 'true', hidden: true });
    const el = h('nav', { class: 'tabs', 'aria-label': t('Main') });
    S.tabs = { el, badge, mbadge: h('span', { class: 'count tabcount', 'aria-hidden': 'true', hidden: true }), current, key: null, chats: null, market: null };
    fillTabs();
    return el;
  }
  // The buttons again only when the Wallet or the Market tab comes or goes; else the counts only, in place (a tab being tapped stays the same button).
  function fillTabs() {
    if (!S.tabs) return;
    const key = `${walletOn()}|${marketOn()}`;
    if (S.tabs.key !== key) {
      const { el, badge, mbadge, current } = S.tabs;
      S.tabs.key = key;
      put(el, tRows(TABS).filter(([tx]) => (tx !== 'wallet' || walletOn()) && (tx !== 'market' || marketOn())).map(([tx, label, ic]) =>
        h('button', { type: 'button', 'aria-current': tx === current ? 'page' : null, 'data-tab': tx, onclick: () => tab(tx) }, h('i', null, icon(ic), tx === 'chats' ? badge : tx === 'market' ? mbadge : null), h('span', null, label))));
      S.tabs.chats = [...el.childNodes].find((b) => b.getAttribute?.('data-tab') === 'chats') ?? null;
      S.tabs.market = [...el.childNodes].find((b) => b.getAttribute?.('data-tab') === 'market') ?? null;
    }
    // The Market tab's count: contact requests waiting for an answer (polled every 30 s while the tab or a chat shows).
    const m = marketOn() ? pendingN() : 0, { mbadge, market } = S.tabs;
    mbadge.hidden = !m;
    mbadge.textContent = !m ? '' : m > 99 ? '99+' : String(m);
    if (m) market?.setAttribute('aria-label', t.n(m, 'Market, {n} request', 'Market, {n} requests')); else market?.removeAttribute?.('aria-label');
    const n = chatsUnread(), { badge, chats } = S.tabs;
    badge.hidden = !n;
    badge.textContent = !n ? '' : n > 99 ? '99+' : String(n);
    if (n) chats?.setAttribute('aria-label', t.n(n, 'Chats, {n} unread', 'Chats, {n} unread')); else chats?.removeAttribute?.('aria-label');
  }
  /**
   * A screen's frame: the top bar (the profile chip on a tab root; else Back or Close, the title or `who`, and
   * `actions`), the body, `after` it (a chat's composer), a foot (its primary action), and on a tab root the tabs and the FAB. → the element.
   */
  function page({ title, tab: tx, close, onBack, who, actions = [], body = [], after, foot, fab }) {
    S.onBack = tx ? null : onBack ?? null;
    const bar = tx ? [chip(), h('h1', { class: 'sr' }, title), h('span', { class: 'sp' }), actions]
      : [S.backBtn = ibtn(close ? 'x' : 'back', close ? t('Close') : t('Back'), () => (onBack ? onBack() : back()), close ? '' : 'back'), who ?? h('h1', null, title), actions];
    return h('div', { class: `screen${tx ? ' tabbed' : ''}`, 'data-screen': S.view },
      h('header', { class: 'top' }, bar), h('div', { class: 'body' }, body), after ?? null, foot ? h('div', { class: 'foot' }, foot) : null,
      fab ?? null, tx ? tabs(tx) : null);
  }
  /** The floating button of a tab root (New, Add an agent). */
  const fabBtn = (label, onclick) => h('button', { type: 'button', class: 'fab', onclick }, icon('plus'), label);
  const mount = (el) => { S.screenEl = el; return put(app, el); };

  // Sheets: a panel from the bottom over the screen, its own history entry (Back closes it), a visible Close.
  function dropSheet() {
    const s = S.sheet;
    if (!s) return;
    S.sheet = null;
    s.el.remove?.();
    s.under?.removeAttribute?.('inert');
    s.onClose?.();
    if (s.opener && app.contains?.(s.opener)) s.opener.focus?.({ preventScroll: true });   // back where it was opened from
    if (s.secret) shots();
  }
  /** The sheet closed (one entry back when it pushed one); resolves once it is gone. */
  function closeSheet() {
    if (!S.sheet) return Promise.resolve();
    if (H?.state?.sheet && ours()) return new Promise((resolve) => { S.sheet.popped = resolve; H.back(); });
    dropSheet();
    return Promise.resolve();
  }
  /** sheet({title, lead, body, onClose, update}) → {panel, close}: a dialog over the screen. */
  function sheet({ title, lead, body = [], onClose, update, bare, secret = false }) {
    dropSheet();
    const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
      h('div', { class: 'phead' }, h('h1', { class: bare ? 'sr' : null }, title ?? ''), bare ? h('span', { class: 'sp' }) : null, ibtn('x', t('Close'), () => closeSheet())), lead ? h('p', { class: 'lead' }, lead) : null, body);
    const el = h('div', { class: 'sheet', onkeydown: (ev) => { if (ev.key === 'Escape') closeSheet(); } },
      h('button', { type: 'button', class: 'scrim', 'aria-label': t('Close'), tabindex: '-1', onclick: () => closeSheet() }), panel);
    const opener = document.activeElement;
    app.append(el);
    // The screen under it out of reach (focus, a screen reader, taps) while the sheet is up: the focus stays in the dialog.
    const under = S.screenEl && S.screenEl !== el ? S.screenEl : null;
    under?.setAttribute?.('inert', '');
    S.sheet = { el, panel, onClose, opener, update, under, secret };   // update: run at every poll while it is open
    shots();
    if (ours() && !H.state.sheet) H.pushState({ ...H.state, sheet: true }, '');
    panel.focus?.();
    return { panel, close: closeSheet };
  }
  /** The confirm dialog (a sheet naming the thing and the verb): resolves true for yes, false for no or Close. */
  function ask({ title, text, yes, no = t('Cancel'), danger = true, extra = [], check }) {
    return new Promise((resolve) => {
      let done = false;
      const end = async (v) => { if (done) return; if (v && check && !check()) return; done = true; await closeSheet(); resolve(v); };
      const s = sheet({ title, lead: text, onClose: () => { if (!done) { done = true; resolve(false); } },
        body: [h('div', { class: 'pad stack' }, extra, btn(yes, () => end(true), { kind: danger ? 'danger' : 'pri' }), btn(no, () => end(false)))] });
      void s;
    });
  }

  /** "12 files, 48 MB": a count of files and their total size. */
  const filesSay = (n, bytes) => `${t.n(n, '1 file', '{n} files')}, ${bytes < 1048576 ? kb(bytes) : bytes < 10 * 1048576 ? t('{v} MB', { v: (bytes / 1048576).toFixed(1) }) : bytes < 1073741824 ? t('{round} MB', { round: Math.round(bytes / 1048576) }) : t('{v} GB', { v: (bytes / 1073741824).toFixed(1) })}`;
  /**
   * A confirm sheet that deletes a chat's messages (Delete chat, Clear, Block, Leave group): "Also delete its files" with
   * their count and size, ticked, when this device keeps any (GET /api/files/kept?<q>; none, a computer's, or no answer: no
   * box). → null for no, else the body's part: {} (no box) or {files} (unticked: the files stay, under Files).
   */
  async function askFiles(o, q, label = t('Also delete its files')) {
    const k = await backend.call('GET', `/api/files/kept${q ? `?${q}` : ''}`).catch(() => null);
    const box = k?.count > 0 ? h('input', { type: 'checkbox', checked: true, 'aria-label': label, 'data-del-files': '' }) : null;
    const extra = box ? h('label', { class: 'row compact' }, box, h('span', { class: 'mid' }, h('b', null, label), h('small', { class: 'wrap' }, filesSay(k.count, k.bytes)))) : [];
    if (!await ask({ ...o, extra })) return null;
    return box ? { files: box.checked !== false } : {};
  }

  // What the page holds and what it waits for, said once above a tab's list (only when it needs the human).
  function statusCards() {
    const me = S.snap?.me, out = [];
    if (S.fatal && !S.snap) out.push(S.fatal.check === 'busy' ? busyCard() : h('div', { class: 'card warn' }, inlineError(S.fatal)));
    if (!me) return out;
    // Why, when the page knows (me.error: the last login's failure, kept across a restart); else what happens meanwhile.
    if (offline() && !me.pow) out.push(h('div', { class: 'card warn' }, row({ title: t('Not connected'), sub: me.error ? plain(me.error) : t('Your messages wait here and go when you\'re back online.'), subCls: 'wrap', end: tbtn(t('Retry'), () => act(() => backend.call('POST', '/api/sync'))) })));
    const off = me.clock_offset;
    if (off !== null && off !== undefined && Math.abs(off) > 60) out.push(h('div', { class: 'card warn' }, h('p', null, t('Your clock is {abs} s {v} the relay\'s. Set it right, or codes fail.', { abs: Math.abs(off), v: off < 0 ? t('ahead of') : 'behind' }))));
    const nc = notifyCard();
    if (nc) out.push(nc);
    // An agent's four words to compare (0.1.17: they waited on the Agents screen alone): on every tab's root.
    for (const x of S.snap?.enrol_words ?? []) out.push(h('div', { class: 'card warn', 'data-enrol-words': x.id }, row({ title: t('{name} is waiting for you', { name: x.name }), sub: t('Compare the four words to finish enrolling it'), subCls: 'wrap', end: tbtn(t('Compare'), () => go('enrol', { id: x.id })) })));
    if (me.pow) {
      const pct = Math.min(95, Math.round((100 * me.pow.elapsed_s) / Math.max(30, 2 * me.pow.expected_s)));
      const bar = h('i'); bar.style.width = `${pct}%`;
      out.push(h('div', { class: 'card' }, h('p', null, t('One-time setup, up to 2 minutes')), h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar), h('p', { class: 'help' }, `${me.pow.elapsed_s} s`)));
    } else if (me.pow_capped) {
      out.push(h('div', { class: 'card' }, h('p', null, t('Setup paused at {relay}: 3 tries today. Next automatic try at {time}.', { relay: me.pow_capped.relay, time: hhmm(me.pow_capped.next) })),
        h('div', { class: 'btns' }, btn(t('Try now'), () => act(() => started('POST', '/api/pow/try')), { kind: 'pri' }))));
    } else if (me.pow_confirm) {
      out.push(h('div', { class: 'card' }, h('p', null, me.pow_confirm.detail),
        h('div', { class: 'btns' }, btn(t('Go on'), () => act(() => backend.call('POST', '/api/pow/try', { pow_confirmed: true })), { kind: 'pri' }))));
    }
    const seat = seatBanner();
    if (seat) out.push(seat);
    const tx = S.snap?.transfers;
    if (tx?.asked && S.transfersSeen !== tx.asked) {
      out.push(h('div', { class: 'card' }, h('p', null, t.n(tx.asked, 'A contact offers you a file.', '{n} files are offered to you.')),
        h('div', { class: 'btns' }, btn(t('See'), () => go('files'), { kind: 'pri' }), btn(t('Later'), () => { S.transfersSeen = tx.asked; void refresh(); }))));
    }
    return out;
  }
  // The seat (one device sends and receives as you at a time, multi-device M3): "Take the seat" after a confirm, and a second
  // one when the other device was heard of in the last hour (decision G: GET /api/seat recent); with the words kept behind
  // the password, its own screen asks it (POST /api/seat/take {confirm, again?, password?}).
  const seatNow = () => backend.call('GET', '/api/seat').catch(() => null);
  async function seatTake(v) {
    v ??= await seatNow();
    const A = v?.holder ?? S.snap?.me?.seat?.holder ?? t('your other device');
    if (!(await ask({ title: t('Take the seat?'), text: t('This phone will send and receive as you. If {A} comes back, it reads through this phone and hands over what it took: nothing is lost.', { A }), yes: t('Take the seat'), no: t('Not now') }))) return;
    const again = v?.recent === true;
    if (again && !(await ask({ title: t('{A} was seen {ago}', { A, ago: ago(v.seen) }), text: t('Take the seat only if {A} is stopped or lost: two devices sending as you lose each other\'s messages.', { A }), yes: t('Take it anyway'), no: t('Leave it with {A}', { A }) }))) return;
    S.seatAgain = again;
    if (SEC.st?.kept) { void go('seat-take'); return; }
    void act(() => backend.call('POST', '/api/seat/take', { confirm: true, ...(again && { again: true }) }));
  }
  // A standby (multi-device M2): the device whose chats this one shows, and through which it sends.
  const seatOf = () => S.snap?.standby?.seat ?? t('your main device');
  // The seat: another device holding it, or a refusal seat_elsewhere; a standby reads through it.
  function seatBanner() {
    const seat = S.snap?.me?.seat, e = [S.note, S.fatal].find((x) => x?.check === 'seat_elsewhere');
    if (S.snap?.standby) {
      const w = S.snap.standby.waiting, seen = S.snap.standby.seen;
      return h('div', { class: 'card', 'data-standby': '' }, h('p', null, t('Standby, reading through {seatOf}.', { seatOf: seatOf() })),
        h('p', { class: 'help' }, `${seen ? t('Last seen {time}. ', { time: hhmm(seen) }) : ''}${w ? t.n(w, '{n} message waiting for {seatOf}.', '{n} messages waiting for {seatOf}.', { seatOf: seatOf() }) : t('Your messages go out through {seatOf}.', { seatOf: seatOf() })}`));
    }
    // In the app restored from seed (LOCAL): the seat is taken here, after a warning (POST /api/seat/take).
    if (seat && !seat.here) {
      return h('div', { class: 'card warn' }, h('p', null, t('{holder} sends and receives as you now: this {v}.', { holder: seat.holder, v: LOCAL ? t('phone is a spare') : t('page doesn\'t') })),
        LOCAL ? h('div', { class: 'btns' }, btn(t('Take the seat'), () => seatTake())) : h('p', { class: 'help' }, t('To move it here: sigelo-agent device seat take.')));
    }
    return e ? h('div', { class: 'card warn' }, h('p', null, t('Another device holds your seat: ')), inlineError(e)) : null;
  }

  // ================================================================ CHATS: the list, requests, new chat, pairing, a chat
  async function workersNow(force = false) {
    if (!force && S.workers && Date.now() - S.workersAt < 30000) return S.workers;
    try { S.workers = await backend.call('GET', '/api/agents/workers'); } catch (e) { S.workers = { keeper: false, seat: null, workers: [], error: e }; }
    S.workersAt = Date.now();
    return S.workers;
  }
  async function loadGroups() {
    try { S.groups = await backend.call('GET', '/api/groups'); } catch (e) { S.groups = { tier: null, groups: [], notices: [], error: e }; }
    return S.groups;
  }
  // The groups again only when the state says something changed (chats.rev), or when asked.
  async function groupsNow(force = false) {
    const rev = S.snap?.chats?.rev ?? null;
    if (force || !S.groups || S.groupsRev !== rev) { S.groupsRev = rev; await loadGroups(); }
    return S.groups;
  }
  const groupBy = (gid) => S.groups?.groups.find((g) => g.gid === gid) ?? null;
  /** A team: a group whose roster has people besides me and agents (each person brings theirs). */
  const isTeam = (g) => !isHomeG(g) && g.members.some((m) => m.role === 'agent') && g.members.some((m) => m.role !== 'agent' && !m.me);
  // A home group stays in the list once removed or deleted (its chat says so, Delete chat takes it away); left: gone. A group
  // of contacts moved (design/groups-build.md §5): under its home group, once that is here (its chat links the old messages).
  const movedHere = (g) => g.status === 'moved' && (S.groups?.groups ?? []).some((x) => isHomeG(x) && x.moved_from === g.gid);
  const liveGroup = (g) => g.status !== 'left' && (isHomeG(g) || (g.status !== 'removed' && !movedHere(g)));

  /** A contact that came by a public code (UI-API.md "Public code"): mine, nobody compared; theirs, checked against their page or not. */
  function viaLine(c) {
    if (!c.via?.public) return null;
    if (typeof c.via.public === 'string') return h('p', { class: 'help', 'data-via': 'mine' }, t('Came by your public code · not compared'));
    return h('p', { class: c.via.words === 'checked' ? 'ok' : 'help', 'data-via': 'theirs' }, c.via.words === 'checked' ? t('✓ By their public code · words match their page') : t('By their public code · not checked against their page'));
  }
  /** A busy mark (UI-API.md "Busy marks"): a turning ring; reduced motion, the word instead (ui.css). */
  const spinner = () => h('span', { class: 'spin', 'aria-hidden': 'true' });
  // More than one agent running (the mark's n: the session and its subagents): their number beside the ring.
  const busyN = (c) => (c?.busy_n > 1 ? h('b', { class: 'busyn', 'aria-hidden': 'true' }, String(c.busy_n)) : null);
  const busyLine = (c) => h('span', { class: 'busyline' }, spinner(), busyN(c), t('working…'));
  const busyBubble = (c) => h('div', { class: 'msg in busy', role: 'status', 'aria-label': c?.busy_n > 1 ? t.n(c.busy_n, 'Working: {n} agent', 'Working: {n} agents') : t('Working'), 'data-busy': '' }, spinner(), busyN(c), h('span', { class: 'word' }, t('working…')));
  // A hosted agent's progress lines (UI-API.md "Progress lines": label progress): a run of them in a row folds into one line,
  // "working · <the latest> · N steps", a tap opens the lines with their times; once anything comes after it, "worked · N steps".
  // Never unread, never the chat's preview or time (the page leaves them out of both).
  const PROGRESS_LABEL = 'progress';
  const isProg = (m) => m.dir === 'in' && m.label === PROGRESS_LABEL;
  /** Each progress line's n → its run {first, lines, done: a message came after it}. */
  function progressRuns(msgs) {
    const of = new Map();
    let cur = null;
    for (const m of msgs) {
      if (isProg(m)) { cur ??= { first: m.n, lines: [], done: false }; cur.lines.push(m); of.set(m.n, cur); } else if (cur !== null) { cur.done = true; cur = null; }
    }
    return of;
  }
  /** The steps a run says: a "working: …" line each, "(+N more)" N more, "still working" none. */
  const PROG_MORE = /^working: … \(\+(\d+) more\)$/;
  const stepsOf = (lines) => lines.reduce((a, m) => { const tx = String(m.text), x = PROG_MORE.exec(tx); return a + (x ? Number(x[1]) : tx.startsWith('working: ') ? 1 : 0); }, 0);
  /** A run's row; open: what the human chose (opens), kept across redraws by the chat (folds). */
  function progressFold(run, folds) {
    const key = `${run.first}${run.done ? ' done' : ''}`, el = h('div', { class: `pfold${run.done ? ' done' : ''}`, 'data-progress': String(run.first) });
    const draw = () => {
      const open = folds.get(key) === true, n = stepsOf(run.lines), steps = t.n(n, '{n} step', '{n} steps');
      const latest = String((run.lines.findLast((m) => !PROG_MORE.test(String(m.text))) ?? run.lines.at(-1)).text).replace(/^working: /, '').split('\n')[0];
      put(el, h('button', { type: 'button', class: 'pfold-head', 'aria-expanded': String(open), onclick: () => { folds.set(key, !open); draw(); } },
        h('span', { class: 'pw' }, run.done ? t('worked') : t('working')), run.done ? null : [' · ', h('span', { class: 'pl' }, latest)], ' · ', h('span', { class: 'pn' }, steps), icon('chev')),
      open ? h('ol', { class: 'plines' }, run.lines.map((m) => h('li', null, h('span', { class: 'meta' }, hhmm(m.at)), h('span', { class: 'pt' }, String(m.text))))) : null);
    };
    draw();
    return el;
  }
  /** What a chat's row says under its name: the tier decides (own: the text; friend: a count; quiet: nothing). */
  function contactLine(c) {
    const unread = unreadOf(c), agent = kindOf(c) === 'agent', tag = () => h('span', { class: 'kind' }, kindWord(c));
    const lead = agent ? [tag(), ' · '] : [];
    if (c.status === 'pair_again') return [lead, h('span', { class: 'warn' }, t('Pair again'))];
    if (!c.words_checked && c.words && !c.local) return [lead, h('span', { class: 'warn' }, typeof c.via?.public === 'string' ? t('Public code · not compared') : t('Compare four words'))];
    if (c.status === 'waiting') return [lead, t('Waiting for their side')];
    if (c.not_collected) return [lead, t('Not collected yet')];
    if (c.tier === 'quiet') return agent ? tag() : '';
    if (c.tier === 'friend') return unread ? [lead, t.n(unread, '{n} new message', '{n} new messages')] : agent ? tag() : '';
    // Their agent works on a turn (UI-API.md "Busy marks"): the small wheel in place of the last message; no count, no badge.
    if (c.busy) return [lead, busyLine(c)];
    // Mine waiting (offline, or no reader yet): said after it, as the mock's offline list does.
    const wait = c.last?.dir === 'out' && c.last.status === 'queued' ? t(' · waiting to send') : c.last?.dir === 'out' && c.last.status === 'waiting' ? t(' · Waiting for {seatOf}', { seatOf: seatOf() }) : '';
    return c.last ? [lead, `${c.last.dir === 'out' ? t('You: ') : ''}${c.last.text}${wait}`] : agent ? tag() : '';
  }
  // A new story (profile marks, UI-API.md "Profile"): a ring on the picture, its own button to the profile, and "New story".
  const ringed = (c, r) => (!c.story_new ? r : h('div', { class: 'row-with pf-ringrow', 'data-story-ring': c.did },
    h('button', { type: 'button', class: 'pf-ring', 'aria-label': t('New story from {name}: open the profile', { name: c.name }), onclick: () => go('profile', { did: c.did }) }, avatar(kindOf(c), c.name, null, c.did)), r));
  function chatRows() {
    const items = allContacts().filter((c) => !chatDeleted(c)).map((c) => ({ at: c.last?.at ?? 0, name: c.name, row: () => ringed(c, row({
      start: c.story_new ? null : avatar(kindOf(c), c.name, null, c.did), title: [c.name, bellOff(c)], sub: c.story_new ? [h('span', { class: 'pf-new' }, t('New story')), ' · ', contactLine(c)] : contactLine(c), attrs: { 'data-chat': c.did },
      end: [short(c.last?.at), countBadge(unreadOf(c), c)],
      onclick: () => go('chat', c.did) })) }));
    for (const g of (S.groups?.groups ?? []).filter(liveGroup)) {
      const sub = isHomeG(g) ? [homeLine(g), g.home_own ? null : ` · ${g.home}`]
        : g.status === 'pending' ? t('{v} adds you · Join or leave', { v: g.creator_name ?? t('Someone') })
          : g.status === 'moved' ? t('Moved: open the new group')
          : g.quiet && g.status === 'member' ? t('Agents paused: write to let them go on')
            : g.last ? `${g.last.mine ? t('You') : g.last.name}: ${g.last.text}` : `${g.members.length} members`;
      // A team (People and teams): a group where people bring their agents, people and agents both in its roster.
      items.push({ at: g.last?.at ?? 0, name: g.name, row: () => row({
        start: avatar('group', g.name, null, g.gid), title: [g.name, bellOff(g)], sub: [h('span', { class: 'kind' }, isTeam(g) ? t('Team') : t('Group')), ' · ', sub], attrs: { 'data-chat': g.gid },
        end: [short(g.last?.at), countBadge(g.unread, g)],
        onclick: () => go('group', g.gid) }) });
    }
    return items.sort((a, b) => b.at - a.at || String(a.name).localeCompare(String(b.name))).map((x) => x.row());
  }
  const controlsWaiting = () => (Array.isArray(S.controls) ? S.controls : []);
  /** What waits for the human under Requests: introductions, controls to confirm (a computer's page), codes made. */
  function requestCount() {
    const intro = (S.snap?.introductions ?? []).length, ctl = controlsWaiting().length;
    const codes = (S.snap?.pending.invites ?? []).filter((i) => i.short && i.short_exp > relayNow()).length + (S.snap?.pending.answers ?? []).length + (S.snap?.pending.failed ?? []).length;
    const notices = (S.groups?.notices ?? []).length;
    // Home groups I run: people asking to join (each opens that group's Requests).
    const joins = (S.groups?.groups ?? []).filter((g) => isHomeG(g) && adminOf(g) && g.status === 'member').reduce((a, g) => a + (g.requests || 0), 0);
    return { answer: intro + ctl + joins, any: intro + ctl + codes + notices + joins };
  }
  screen('chats', { tab: 'chats' }, () => {
    const head = h('div'), lst = h('div');
    mount(page({ title: t('Chats'), tab: 'chats', actions: [ibtn('search', t('Search messages'), () => go('search')), ibtn('scan', t('Scan a QR'), () => go('scan'))], body: [head, lst], fab: fabBtn(t('New'), openNewChat) }));
    return async () => {
      put(head, statusCards(), noteCard());
      if (!S.snap) { put(lst, S.fatal ? null : h('p', { class: 'pad muted' }, t('Loading…'))); return; }
      await Promise.all([groupsNow(), workersNow()]);
      const rq = requestCount(), rows = chatRows(), first = (S.snap.introductions ?? [])[0];
      const cut = S.snap.truncated;
      // The mock's hint, once: dismissed for good on this device.
      // UX review 12: only with two profiles or more (one has nothing to switch to).
      const hint = PROFILES && (S.profiles?.profiles?.length ?? 0) >= 2 && rows.length && prefs.get('hint-switch') !== 'off' ? h('div', { class: 'hint' }, h('p', null, t('Tap your name at the top to switch profiles.')),
        ibtn('x', t('Dismiss'), () => { prefs.set('hint-switch', 'off'); void refresh(); })) : null;
      put(lst, hint,
        rq.any ? h('div', { class: 'list' }, row({ compact: true, start: h('span', { class: 'av', 'aria-hidden': 'true' }, icon('people')), title: t('Requests'), cls: 'requests',
          sub: first ? t('{name} wants to introduce {v}', { name: first.name, v: first.purpose ? t('an agent: {purpose}', { purpose: first.purpose }) : t('an agent') }) : rq.answer ? t('Waiting for your answer') : t('Your codes and answers'),
          end: rq.answer ? h('span', { class: 'count' }, String(rq.answer)) : null, onclick: () => go('requests') })) : null,
        rows.length ? h('div', { class: 'list' }, rows)
          : empty(t('No chats yet'), t('Share your code with a person, or add your agent.'), btn(t('Share my code'), openNewChat, { kind: 'pri' }), btn(t('Add an agent'), openAddAgent)),
        cut ? h('div', { class: 'pad center' }, h('p', { class: 'help' }, t('The newest {kept} of each list are shown.', { kept: cut.kept })),
          btn(t('Show all'), () => act(async () => { S.snap = await backend.call('GET', '/api/state?since=0&full=1'); }), { kind: 'ghost' })) : null);
    };
  });

  screen('requests', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' });
    mount(page({ title: t('Requests'), body: [body] }));
    let links = null, at = 0;
    return async () => {
      if (!S.snap) return;
      if (S.snap.introductions?.length && (!links || Date.now() - at > 5000)) { links = await backend.call('GET', '/api/links').catch(() => links); at = Date.now(); }
      const cards = [];
      for (const x of links?.received ?? S.snap.introductions ?? []) {
        const answer = (b) => act(() => backend.call('POST', '/api/links/answer', { id: x.id, ...b }));
        cards.push(h('div', { class: 'card' }, h('p', null, h('b', null, x.name ?? x.from), t(' wants to introduce '), h('b', null, x.peer_name ?? t('an agent')), '.'),
          h('p', { class: 'help' }, `"${x.purpose}"${x.note ? ` · ${x.note}` : ''}${x.exp ? t(' · Ends {when}', { when: inDays(x.exp) }) : ''}`),
          x.answer ? h('p', { class: 'help' }, x.answer === 'accepting' ? t('Accepting…') : t('Declining…'))
            : [h('div', { class: 'btns' }, btn(t('Accept'), () => answer({ accept: true }), { kind: 'pri' }), btn(t('Decline'), () => answer({ accept: false }))),
              h('details', { class: 'more' }, h('summary', null, t('More')), h('div', { class: 'stack' },
                btn(t('Accept, show their messages'), () => answer({ accept: true, tier: 'friend' })), btn(t('Decline and tell them'), () => answer({ accept: false, tell: true })),
                btn(t('Always accept from {v}', { v: x.name ?? x.from }), async () => { if (await ask({ title: t('Always accept from {v}?', { v: x.name ?? x.from }), text: t('Their introductions are accepted by themselves, quiet.'), yes: t('Always accept'), danger: false })) void act(() => backend.call('POST', '/api/links/allow', { contact: x.from, allow: true })); })))]));
      }
      // Relay controls paired, their four words not confirmed yet (ui --remote --relay): confirmed here as in the terminal.
      for (const c of controlsWaiting()) {
        const answer = (match) => act(() => backend.call('POST', '/api/controls/confirm', { name: c.name, match }));
        cards.push(h('div', { class: 'card' }, h('p', null, h('b', null, c.name), t(' wants to control this computer ({scope}). Does it show these four words?', { scope: c.scope })),
          h('div', { class: 'pad' }, fourWords(c.words ?? '')), h('div', { class: 'btns' }, btn(t('Confirm'), () => answer(true), { kind: 'pri' }), btn(t('Refuse'), () => answer(false)))));
      }
      for (const i of S.snap.pending.invites) {
        const live = i.short && i.short_exp > relayNow();
        if (!live && !i.id) continue;
        const gname = i.group ? groupBy(i.group)?.name ?? t('a group') : null;
        cards.push(h('div', { class: 'card' }, h('p', null, h('b', null, t('Your {v}code {v2}', { v: gname ? 'group ' : '', v2: live ? i.short : '' }).trim()), live ? t(' is waiting for someone to use it{v}.', { v: gname ? t(': they join {gname}', { gname }) : '' }) : t(' for {name} has run out.', { name: i.name })),
          live ? h('p', { class: 'help' }, minutesLeft(i.short_exp), i.renew ? t('. A new code appears when this one is used.') : '') : h('p', { class: 'help' }, t('Its long code works until '), when(i.exp)),
          h('div', { class: 'btns' }, i.id ? btn(t('Show it'), () => go('my-code', { id: i.id })) : null,
            i.id ? btn(t('Cancel it'), () => act(() => backend.call('POST', '/api/invite/cancel', { id: i.id })), { kind: 'ghost' }) : null)));
      }
      for (const a of S.snap.pending.answers) cards.push(h('div', { class: 'card' }, h('p', null, t('Your answer to {name} waits for them to come online once, until ', { name: a.name }), when(a.exp), '.')));
      for (const f of S.snap.pending.failed) cards.push(h('div', { class: 'card', 'data-failed': '' }, h('p', null, h('b', null, f.name ?? t('A pairing')), ': ', plain({ check: f.code, message: f.detail })),
        f.code ? tbtn(t('Copy details'), () => copy(details({ check: f.code, message: f.detail }))) : null));
      for (const n of S.groups?.notices ?? []) cards.push(groupNotice(n));
      for (const g of (S.groups?.groups ?? []).filter((x) => isHomeG(x) && adminOf(x) && x.status === 'member' && x.requests)) {
        cards.push(h('div', { class: 'card', 'data-home-requests': g.gid }, h('p', null, h('b', null, t('{requests} asking to join', { requests: g.requests })), ` ${g.name}`), h('div', { class: 'btns' }, btn(t('Review'), () => go('group-requests', g.gid), { kind: 'pri' }))));
      }
      put(body, noteCard(), cards.length ? cards : empty(t('Nothing waiting'), t('Introductions and the codes you made show here.')));
    };
  });

  // New (Telegram's button): make my code, or type theirs; scan; a group; or enrol my own agent instead.
  function openNewChat() {
    const mine = h('div', { class: 'card' }), theirs = input({ autocapitalize: 'characters', placeholder: t('M4QX-8T2B'), class: 'big', 'aria-label': t('Their code') });
    const M = { inv: null, busy: false, error: null, renew: true };
    const draw = () => {
      if (M.inv) {
        // A code that renews itself: the current one from the state (the next once this one is used).
        const now = M.inv.renew ? S.snap?.pending.invites.find((x) => x.id === M.inv.id) ?? M.inv : M.inv;
        put(mine, h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', { class: 'code sm' }, now.short ?? t('Long code made')), h('small', null, t('Works once, for '), countdown(now.short_exp ?? now.exp))),
          btn(t('Share'), () => share(pairMessage(now.short ?? now.code, now.short_exp ?? now.exp)), { kind: 'pri', auto: true })),
        M.inv.renew ? h('p', { class: 'help' }, t('A new code appears when this one is used.')) : null,
        tbtn(t('Show as QR'), () => go('my-code', { id: M.inv.id })));
        return;
      }
      put(mine, h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, t('Your code')), h('small', { class: 'wrap' }, t('Works once, for 10 minutes'))),
        btn(M.busy ? t('Making…') : t('Make my code'), make, { kind: 'pri', auto: true, disabled: M.busy })),
        toggle(t('Renews itself'), t('A new code once this one is used'), M.renew, (on) => { M.renew = on; }), inlineError(M.error));
    };
    const make = async () => {
      M.busy = true; M.error = null; draw();
      try { M.inv = await started('POST', '/api/invite', M.renew ? { renew: true } : {}); } catch (e) { M.error = e; }
      M.busy = false; draw();
    };
    draw();
    const pair = () => { const code = theirs.value.trim(); if (code) void go('enter-code', { code }); };
    theirs.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') pair(); });
    // My code used while the sheet is open: the four words to compare, in place of it (My code shows them).
    const update = () => {
      if (!M.inv) return;
      const cur = S.snap?.pending.invites.find((x) => x.id === M.inv.id);
      if (S.snap?.pending.paired.some((x) => x.id === M.inv.id) || (M.inv.renew && cur?.used?.length)) void go('my-code', { id: M.inv.id });
      else if (M.inv.renew) draw();
    };
    sheet({ title: t('New'), lead: t('Give them your code, or type theirs. Then you both compare your 4 words.'), update, secret: true, body: [mine,
      h('div', { class: 'pad btns end' }, field(t('Their code'), theirs), btn(t('Pair'), pair, { auto: true })),
      list(row({ compact: true, start: icon('scan'), title: t('Scan their QR'), onclick: () => go('scan') }),
        row({ compact: true, start: icon('people'), title: t('New group'), sub: t('Anyone with its link can ask to join'), onclick: () => go('group-make') }),
        row({ compact: true, start: icon('people'), title: t('Join a group'), sub: t('With its code or link'), onclick: () => go('group-join') }),
        marketOn() ? row({ compact: true, start: icon('bag'), title: t('Sell or buy'), sub: t('Your listings and the market'), attrs: { 'data-new-market': '' }, onclick: () => closeSheet().then(() => tab('market')) }) : null),
      list(row({ compact: true, start: icon('agent'), title: t('Your own agent?'), sub: t('Enrol it instead: it acts as you'), chev: true, onclick: () => go('enrol') }))] });
  }

  /** Compare four words with a new contact: They match (checked) or They don't (forgotten and blocked). */
  function compareBlock(c, foot) {
    const yes = () => act(() => backend.call('POST', '/api/words', { contact: c.did, match: true }));
    const no = async () => {
      if (await ask({ title: t('Block {name}?', { name: c.name }), text: t('Different words mean someone else used the code. They are forgotten and can never pair with you again. Make a new code.'), yes: t('They don\'t match: block') })) {
        void act(() => backend.call('POST', '/api/words', { contact: c.did, match: false }), () => { void toHome().then(openNewChat); });
      }
    };
    put(foot, btn(t('They match'), yes, { kind: 'pri' }), btn(t('They don\'t match'), no));
    return [h('p', { class: 'lead' }, t('Read these to {name}, by voice or another app. They see four words too.', { name: c.name })), h('div', { class: 'card center' }, fourWords(c.words)),
      h('p', { class: 'help' }, t('Different words? Someone else used the code. Choose "They don\'t match" and make a new one.'))];
  }
  /** After a pairing: the words to compare, then paired (its own screen, the mock's); null while the contact has not come yet. */
  function afterPairing(c, body, foot) {
    if (!c) return [h('p', { class: 'lead' }, t('Finishing the pairing…'))];
    if (c.words_checked || c.local || !c.words) { put(foot); if (S.view !== 'paired') setTimeout(() => { if (S.view !== 'paired') void swap('paired', c.did); }, 0); return [h('p', { class: 'lead', role: 'status' }, t('Paired.'))]; }
    return compareBlock(c, foot);
  }
  // Paired (the mock's): Close to Chats, Say hello into the chat.
  screen('paired', {}, (did) => {
    const c = contactBy(did) ?? { did, name: 'them' };
    mount(page({ close: true, onBack: () => home(), who: h('h1', { class: 'sr' }, t('Paired')), body: [h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('check')),
      h('h2', { class: 'big' }, t('You and {name} are paired', { name: c.name })), h('p', { class: 'lead' }, t('Only the two of you can read this chat.')))],
    foot: [btn(t('Say hello'), () => swap('chat', did), { kind: 'pri' })] }));
  });

  // My code: one person starts a chat with me; once, 10 minutes; then the four words (UI-API.md /api/invite).
  screen('my-code', { secret: true }, (arg) => {
    const M = { id: arg?.id ?? null, inv: null, busy: false, error: null, renew: true }, body = h('div', { class: 'pad stack' }), foot = h('div');
    const title = h('h1', null, t('My code'));
    mount(page({ who: title, body: [body], foot: [foot] }));
    const make = async (o = {}) => {
      M.busy = true; M.error = null; await refresh();
      try { const r = await started('POST', '/api/invite', o); M.id = r.id; M.inv = r; S.stack[S.stack.length - 1].arg = { id: r.id }; if (ours()) H.replaceState(stateOf(S.stack.length - 1), ''); } catch (e) { M.error = e; }
      M.busy = false; await poll();
    };
    return () => {
      put(foot);
      if (!M.id) {
        put(body, h('p', { class: 'lead' }, t('A code lets one person start a chat with you. It works once, for 10 minutes. Then you both compare your 4 words.')),
          list(toggle(t('Renews itself'), t('A new code appears when this one is used'), M.renew, (on) => { M.renew = on; })),
          btn(M.busy ? t('Making a code…') : t('Make a code'), () => make(M.renew ? { renew: true } : {}), { kind: 'pri', disabled: M.busy }), btn(t('I have their code'), () => go('enter-code'), { kind: 'ghost' }),
          M.error ? [inlineError(M.error), h('p', { class: 'help' }, t('Their agent on another relay? Make a long code instead.')), btn(t('Make a long code'), () => make({ long: true }))] : null);
        return;
      }
      const pend = S.snap?.pending.invites.find((x) => x.id === M.id), paired = S.snap?.pending.paired.find((x) => x.id === M.id);
      // A code that renews itself: always the state's, the next code in place of the one used.
      const fromPend = pend ? { id: pend.id, short: pend.short, short_exp: pend.short_exp, code: pend.code, exp: pend.exp, relay: pend.relay, renew: pend.renew === true } : null;
      const inv = pend?.renew ? fromPend : M.inv ?? fromPend;
      if (paired) { title.textContent = t('Compare four words'); put(body, afterPairing(contactBy(paired.paired), body, foot)); return; }
      title.textContent = t('My code');
      const again = () => { M.id = null; M.inv = null; return make(M.renew ? { renew: true } : {}); };
      if (!pend || !inv) { put(body, empty(t('This code is gone'), t('It was used or cancelled.'), btn(t('Make a new code'), again, { kind: 'pri' }))); return; }
      const live = inv.short && inv.short_exp > relayNow();
      if (inv.short && !live) { put(body, empty(t('This code has run out'), t('A code works once, for the time you chose. Make a new one.'), btn(t('Make a new code'), again, { kind: 'pri' }))); return; }
      const shown = inv.short ?? inv.code;
      // The last person who used a renewing code: compare four words with them.
      const last = pend.renew ? pend.used?.at(-1) : null, lastC = last ? contactBy(last.did) : null;
      put(body, last ? h('div', { class: 'card' }, h('p', null, h('b', null, lastC?.name ?? last.name), t(' used your last code.')),
        lastC && !lastC.words_checked && lastC.words ? h('div', { class: 'btns' }, btn(t('Compare four words'), () => go('compare', last.did), { kind: 'pri' })) : null) : null,
        h('div', { class: 'center stack' }, qrBox(shown), h('p', { class: inv.short ? 'code' : 'mono' }, shown),
        h('p', { class: 'lead' }, t('Works once, for '), countdown(inv.short ? inv.short_exp : inv.exp), '.'),
        inv.renew ? h('p', { class: 'help' }, t('A new code appears when this one is used.')) : null,
        h('div', { class: 'btns' }, btn(t('Share'), () => share(pairMessage(shown, inv.short ? inv.short_exp : inv.exp)), { kind: 'pri' }), btn(t('Copy'), (ev) => copy(shown, ev?.target))),
        inv.short && inv.code ? h('details', { class: 'more' }, h('summary', null, t('Their agent on another relay?')), h('p', { class: 'help' }, t('Give them the long code instead:')), h('p', { class: 'mono card' }, inv.code), btn(t('Copy the long code'), () => copy(inv.code))) : null,
        btn(t('Cancel this code'), () => act(() => backend.call('POST', '/api/invite/cancel', { id: inv.id }), () => back()), { kind: 'ghost' })));
    };
  });

  // Their code: accept it (UI-API.md /api/accept), then the words.
  screen('enter-code', { secret: true }, (arg) => {
    const P = { busy: false, error: null, result: null }, body = h('div', { class: 'pad stack' }), foot = h('div');
    const code = input({ autocapitalize: 'characters', class: 'big', value: arg?.code ?? '', placeholder: t('M4QX-8T2B') }), name = input({ autocomplete: 'off', placeholder: t('Optional') });
    const title = h('h1', null, t('Enter their code'));
    mount(page({ who: title, body: [body], foot: [foot] }));
    // A public code (PUB-…, or its link): the four words printed beside it, to check (UI-API.md "Public code").
    const words = input({ autocomplete: 'off', placeholder: t('Optional: as printed beside the code') });
    const isPub = () => /^\s*(pub|https:\/\/sigelo\.io\/join#)/i.test(code.value);
    code.addEventListener('input', () => void refresh());
    const wordsField = field(t('Their four words'), words, t('For a public code: the words beside it. Another code\'s words pair nothing.'));
    const form = () => [field(t('Their code'), code, t('Upper or lower case, with or without the dash.')), isPub() ? wordsField : null, field(t('Their name, as you\'ll see it'), name)];
    const enter = async (c = code.value) => {
      if (!c.trim() || P.busy) return;
      // A group's code typed here (GRP-…): the join screen instead.
      if (GRP_TEXT.test(c)) { await swap('group-join', { code: c.trim() }); return; }
      P.busy = true; P.error = null; P.result = null; await refresh();
      const w = isPub() && words.value.trim() ? { words: words.value.trim() } : {};
      try { P.result = await started('POST', '/api/accept', { code: c.trim(), name: name.value.trim(), ...w }); } catch (e) { P.error = e; }
      P.busy = false; await poll();
    };
    if (arg?.code) setTimeout(() => enter(), 0);
    return () => {
      const me = S.snap?.me, r = P.result, came = r?.did ? contactBy(r.did) : r?.contact ? contactBy(r.contact.did) ?? { ...r.contact, words: r.contact.fingerprint } : null;
      if (came && came.status !== 'waiting' && (r.status === 'connected' || came.words)) { title.textContent = t('Compare four words'); put(body, afterPairing(came, body, foot)); return; }
      title.textContent = t('Enter their code');
      put(foot, btn(P.busy ? t('Pairing…') : t('Pair'), () => enter(), { kind: 'pri', disabled: P.busy }));
      const out = [];
      if (r?.status === 'waiting_approval') out.push(h('div', { class: 'card', 'data-approval': '' }, h('p', null, t('Sent. They accept each new chat; you show in Chats once they do. If not within 7 days, this request ends.'))));
      if (r?.status === 'waiting') out.push(h('div', { class: 'card' }, h('p', null, t('Your answer is at the relay. It waits for their side to come online once'), r.exp ? [t(', until '), when(r.exp)] : '', t('. They show in Chats, with the four words, once they answer.'))));
      else if (r?.status === 'pending') out.push(h('div', { class: 'card' }, h('p', null, t('Your answer has not reached the relay yet: it goes at the next connection.'))));
      const e = P.error;
      if (e?.check === 'code_expired') {
        title.textContent = t('Code expired'); put(foot);
        put(body, empty(t('This code has run out'), t('Codes work for 10 minutes, once. Ask for a new one, or make yours.'), btn(t('Make my code'), () => swap('my-code'), { kind: 'pri' }),
          btn(t('Enter another code'), () => { P.error = null; code.value = ''; void refresh(); })));
        return;
      }
      if (e) {
        const why = {
          park_unknown: t('No invite waits under this code at {v}. It ran out (10 minutes), was used (once only), or is mistyped: ask for a new code.', { v: me?.relay ?? t('your relay') }),
          code_expired: t('This code has run out. Codes work for 10 minutes, once. Ask for a new one.'),
          mailbox_taken: t('This code was answered already, by someone else. Ask for a new one.'),
          short_code: t('Not a code Sigelo knows. Check it with whoever gave it to you.'),
          public_paused: t('This public code is paused by its owner. Try again later.'),
          public_cap: t('This public code took all its new chats for today. Try again tomorrow.'),
          words: t('The four words are not the ones of this code\'s owner: not the code their page published. Nothing was paired.'),
        }[e.check];
        out.push(h('div', { class: 'card warn' }, why ? h('p', null, why) : inlineError(e)));
        if (e.long) out.push(h('div', { class: 'card' }, h('p', null, t('The short code is used up. Its long code:')), h('p', { class: 'mono' }, e.long), h('div', { class: 'btns' }, btn(t('Use the long code'), () => { code.value = e.long; return enter(e.long); }, { kind: 'pri' }))));
      }
      if (P.busy && me?.pow) out.push(...statusCards().filter((x) => x));
      put(body, form(), out);
    };
  });

  // Compare four words with a contact (a pairing not checked yet).
  screen('compare', {}, (did) => {
    const body = h('div', { class: 'pad stack' }), foot = h('div');
    mount(page({ title: t('Compare four words'), body: [body], foot: [foot] }));
    return () => { const c = contactBy(did); put(body, c ? afterPairing(c, body, foot) : empty(t('Not a contact'), t('It was forgotten.'))); };
  });

  // Scan a sigelo QR: a pairing code opens Enter their code; the camera, an image or pasted text (scanner()).
  screen('scan', { secret: true }, () => {
    const say = h('p', { class: 'help', role: 'status' });
    const sc = scanner(async (tx) => {
      const text = tx.trim();
      // A group's code or its link (GRP-…): the join screen.
      if (GRP_TEXT.test(text)) { sc.stop(); await swap('group-join', { code: text }); return true; }
      if (/^[0-9a-z]{4}-?[0-9a-z]{4}$/i.test(text) || /^sgl1/i.test(text)) { sc.stop(); await swap('enter-code', { code: text }); return true; }
      say.textContent = /^SIGELO:(DEV|CTL|UI):/.test(text) ? t('A device or computer code: use it under Me → Devices and computers.') : t('Not a Sigelo code this app reads.');
      return false;
    });
    S.leave = () => sc.stop();
    mount(page({ title: t('Scan'), body: [h('div', { class: 'pad stack' }, h('p', { class: 'lead center' }, t('Point at a Sigelo QR: a person, an agent, a shop or your computer.')), sc, say, btn(t('Type a code instead'), () => swap('enter-code')))] }));
    return () => {};
  });

  // ---- a chat with a contact
  const kb = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? t('{round} KB', { round: Math.round(n / 1024) }) : t('{v} MB', { v: (n / 1048576).toFixed(1) }));
  // A file received (sigelo-file/0): the carrier's line "file <name> (<n> bytes), saved at <path>": the name and size, the place small.
  function fileText(tx) {
    const m = /^file (.+) \((\d+) bytes\), saved at (.+)$/s.exec(String(tx ?? ''));
    if (!m) return h('div', { class: 'text' }, tx);
    return h('div', null, h('div', { class: 'text' }, h('b', null, m[1]), ` · ${kb(Number(m[2]))}`), h('div', { class: 'path' }, t('Saved on this machine: '), m[3]));
  }
  /** Messages with a day line between days; mine on the right; `mark` (the "New messages" line) before msgs[at]. */
  function threadOf(msgs, bubble, mark = null, at = -1) {
    let last = '';
    const out = [];
    for (const [i, m] of msgs.entries()) {
      if (i === at && mark) out.push(mark);
      const d = dayLabel(m.at);
      if (d !== last) { out.push(h('span', { class: 'day' }, d)); last = d; }
      out.push(bubble(m));
    }
    return out;
  }
  /**
   * Unread position (a chat with new messages starts at the first new one): a chat opened
   * with messages unread (the API's `unread_from`, the first one past the read mark, read before the look moves it) opens
   * with a thin "New messages" line above that message, scrolled to the top of the view; the jump button (jumpLatest)
   * carries how many came. S.unseen {chat, at, n} holds the place while the chat is drawn, a redraw of the same screen
   * included; another screen drops it (render). Nothing unread: the chat opens at the bottom, as before.
   * → {mark, at, open}: the line and its index in msgs (-1: none), open whether this draw is the one that opens there.
   */
  function unseenIn(chat, r, first, keyOf, theirs) {
    let open = false;
    if (first && r.unread_from !== null && r.unread_from !== undefined && S.unseen?.chat !== chat) { S.unseen = { chat, at: r.unread_from, n: 0 }; open = true; }
    const u = S.unseen?.chat === chat ? S.unseen : null;
    if (!u) return { mark: null, at: -1, open: false };
    let at = r.messages.findIndex((m) => keyOf(m) === u.at);
    // Older than the newest 200 the chat shows: the line on top. Numbered (a contact's n): the first one past it.
    if (at < 0) at = typeof u.at === 'number' ? r.messages.findIndex((m) => m.n > u.at) : 0;
    if (open) u.n = at < 0 ? 0 : r.messages.slice(at).filter(theirs).length;
    return { mark: at < 0 ? null : h('div', { class: 'newmsgs', role: 'separator', 'data-unseen': '' }, h('span', null, t('New messages'))), at, open };
  }
  // Reply to one message (0.1.17: "reply to messages"): a swipe to the right on a bubble (or a double click) picks it;
  // the composer shows it quoted above the box with × to drop it; the reply shows the quote, and a tap on the quote
  // goes to the message it answers, marked a moment, when it is loaded. Nothing else: no threads, no editing.
  // (0.1.20: "reply to one message does not work" on the phone: the swipe was read on pointerup, which a touch screen
  // never sends once the finger moves: the browser took the move as a scroll and sent pointercancel.) The bubble is
  // touch-action: pan-y (.swipe): a vertical move scrolls, a horizontal one is ours; read in pointermove, once.
  // Not while text is selected (a selection being made or moved), nor from inside a code block (it scrolls sideways).
  function replyable(el, pick) {
    let x0 = null, y0 = null, id = null, dragged = false;
    const sel = () => String(globalThis.getSelection?.() ?? '') !== '';
    const reset = () => { if (id !== null) try { el.releasePointerCapture?.(id); } catch {} x0 = y0 = id = null; el.style.transform = ''; };
    el.classList?.add('swipe');
    el.addEventListener('pointerdown', (ev) => {
      reset(); dragged = false;
      if (ev.isPrimary === false || (ev.button ?? 0) !== 0 || sel() || ev.target?.closest?.('pre')) return;
      x0 = ev.clientX; y0 = ev.clientY;
    });
    el.addEventListener('pointermove', (ev) => {
      if (x0 === null) return;
      const dx = ev.clientX - x0, dy = Math.abs((ev.clientY ?? 0) - (y0 ?? 0));
      if (sel() || dy >= 40 || dx < -10) return reset();
      // Captured once it is a sideways move, not at the touch: a capture at once would take a tap's click from the
      // chip, the quote or a link inside the bubble.
      if (id === null && dx > 10 && ev.pointerId !== undefined) { id = ev.pointerId; dragged = true; try { el.setPointerCapture?.(id); } catch {} }
      if (dx > 60) { reset(); pick(); } else if (dx > 0) el.style.transform = `translateX(${dx / 2}px)`;
    });
    for (const tx of ['pointerup', 'pointercancel']) el.addEventListener(tx, reset);
    // A sideways drag that stopped short is not a tap: the click its release makes on the captured bubble is swallowed.
    el.addEventListener('click', (ev) => { if (dragged) { dragged = false; ev.stopImmediatePropagation?.(); ev.preventDefault?.(); } }, true);
    el.addEventListener('dblclick', () => pick());
    return el;
  }
  /**
   * The bar above the composer: the message answered, × drops it. → { el, set(q|null), get() }.
   * A pending reply is a step Back undoes (S.reply): its own history entry ({…, reply: true}, as a sheet's), so the
   * screen's Back, the system's or the browser's drops the reply and stays in the chat; × and Send take the entry back.
   * It does not outlive the chat: another screen drops it (go replaces its entry), and a chat opened again starts without.
   */
  function quoteBar(onChange = () => {}) {
    const el = h('div', { class: 'quotebar', hidden: true }), Q = { q: null };
    Q.set = (q, quiet = false) => {
      const was = Q.q;
      Q.q = q; el.hidden = !q;
      put(el, q ? [h('div', { class: 'quote' }, h('b', null, q.who), q.text), ibtn('x', t('Drop the reply'), () => { Q.set(null); onChange(); })] : null);
      if (q && !was) {
        S.reply = Q;
        if (!quiet && ours() && !H.state.sheet && !H.state.reply) H.pushState?.({ ...H.state, reply: true }, '');
      } else if (!q && was) {
        if (S.reply === Q) S.reply = null;
        if (!quiet && ours() && H.state.reply && !H.state.sheet) { S.replyPop = true; H.back(); }
      }
    };
    Q.el = el; Q.get = () => Q.q;
    S.replyBar = Q;
    return Q;
  }
  /** A reply's quote in its bubble: who wrote the message answered and its first line; a tap goes to it. */
  function quoteIn(who, text, target) {
    return h('button', { type: 'button', class: 'quote', onclick: (ev) => { ev.stopPropagation?.(); jumpTo(target); } }, h('b', null, who), text ?? t('A message not shown here'));
  }
  function jumpTo(sel) {
    const el = sel ? [...(app.querySelectorAll?.('.msg') ?? [])].find((e) => e.getAttribute?.(sel[0]) === sel[1]) : null;
    if (!el) { toast(t('That message is not loaded here')); return; }
    el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    el.classList?.add('hl'); setTimeout(() => el.classList?.remove('hl'), 1600);
  }
  const atEnd = () => (window.innerHeight ?? 0) + (window.scrollY ?? 0) >= (document.body?.scrollHeight ?? 0) - 80;
  const toEnd = () => window.scrollTo?.(0, document.body?.scrollHeight ?? 0);
  // Jump to latest (0.1.19: long agent chats): a round button above the composer once a chat is scrolled up by more than
  // a screen, with how many messages came since; a tap lands on the newest and hides it, as reaching the bottom does. New
  // messages while scrolled up bump the count and never move the view. J.el goes in the composer; J.saw(keys, end) after
  // each draw: the keys of the messages from others, end whether the view went to the bottom.
  function jumpLatest() {
    const n = h('span', { class: 'n', hidden: true });
    const J = { count: 0, known: null };
    const far = () => (document.body?.scrollHeight ?? 0) - (window.innerHeight ?? 0) - (window.scrollY ?? 0) > (window.innerHeight ?? 0);
    const show = () => {
      if (atEnd()) J.count = 0;
      J.el.hidden = atEnd() || !(far() || J.count > 0);
      n.hidden = J.count === 0; n.textContent = J.count > 99 ? '99+' : String(J.count);
      J.el.setAttribute('aria-label', J.count ? t.n(J.count, 'To the newest message, {n} new', 'To the newest message, {n} new') : t('To the newest message'));
    };
    J.el = h('button', { type: 'button', class: 'jump', hidden: true, 'aria-label': t('To the newest message'), onclick: () => { J.count = 0; toEnd(); show(); } }, icon('down'), n);
    J.saw = (keys, end) => {
      const fresh = J.known === null ? [] : keys.filter((k) => !J.known.has(k));
      J.known = new Set(keys);
      if (!end) J.count += fresh.length;
      show();
    };
    J.check = show;
    S.jump = J;
    return J;
  }
  window.addEventListener?.('scroll', () => { try { S.jump?.check(); } catch {} }, { passive: true });
  // A message's text with its https:// (and http://) addresses tappable (0.1.17: "the link still doesn't work": they were
  // plain text). Each opens outside the app: a tab's new window; the Android shell and the GTK app send a link elsewhere to
  // the system's browser. The tap does not reach the bubble (its "who signed it"). Nothing else is markup: text stays text.
  const LINK_RE = /\bhttps?:\/\/[^\s<>"'`]+/g;
  // mk: how a document in the reader makes its links (docLink: asked first); a message's as below.
  function richText(tx, mk) {
    const out = [];
    let at = 0;
    for (const m of String(tx).matchAll(LINK_RE)) {
      let u = m[0];
      const tail = /[.,;:!?)\]}'"»]+$/.exec(u)?.[0] ?? '';
      if (tail) u = u.slice(0, -tail.length);
      let ok = false;
      try { ok = ['https:', 'http:'].includes(new URL(u).protocol); } catch {}
      if (!ok) continue;
      if (m.index > at) out.push(String(tx).slice(at, m.index));
      // A group's link (https://sigelo.io/join#GRP-… or #name@relay) opens the join screen here, not the browser.
      const grp = /^https:\/\/sigelo\.io\/join#(?:GRP[-\s]|[A-Za-z0-9-]{3,32}@)/i.test(u);
      if (mk) { out.push(mk(u, u)); at = m.index + u.length; continue; }
      out.push(h('a', { class: 'link', href: u, target: '_blank', rel: 'noopener noreferrer', onclick: (ev) => { ev.stopPropagation?.(); if (grp) { ev.preventDefault?.(); void go('group-join', { code: u }); } } }, u));
      at = m.index + u.length;
    }
    if (at < String(tx).length) out.push(String(tx).slice(at));
    return out;
  }
  // A message's text as it shows (0.1.19: "some markdown feature so I could copy code"): a small Markdown subset, built
  // as elements and text nodes, never HTML from the sender (the wire stays plain text, sigelo-msg/0 unchanged). Fenced
  // code (``` with an optional language word) is a <pre> with its own Copy; `code`, **bold**, *italic*, "- " and "1. "
  // lists; [label](url) shows as "label (url)", a link only as any https:// in a text is. Nothing else (no headings,
  // images or HTML); a line that is none of these shows as before. → the nodes for a .text element.
  // A fence of three backticks or more; only a line of at least as many ends it (a block that shows ``` itself, in a
  // longer fence or mid-line, stays one box), else the message's end does.
  const FENCE = /^ {0,3}(`{3,})\s*([\w+#.-]{0,20})\s*$/, FENCE_END = /^ {0,3}(`{3,})\s*$/, ITEM = /^ {0,3}(?:(-)|(\d{1,3})\.) +(\S.*)$/;
  function mdText(tx) {
    const lines = String(tx ?? '').replace(/\r\n?/g, '\n').split('\n'), out = [];
    let para = [];
    const flush = () => { if (para.length) out.push(...inlineMd(para.join('\n'))); para = []; };
    for (let i = 0; i < lines.length; i++) {
      const f = FENCE.exec(lines[i]);
      if (f) {
        const body = [];
        let j = i + 1;
        const ends = (l) => (FENCE_END.exec(l)?.[1].length ?? 0) >= f[1].length;
        while (j < lines.length && !ends(lines[j])) body.push(lines[j++]);
        flush(); out.push(codeBlock(body.join('\n'), f[2])); i = j;
        continue;
      }
      const it = ITEM.exec(lines[i]);
      if (it) {
        const ol = !it[1], items = [];
        let j = i;
        for (let m; j < lines.length && (m = ITEM.exec(lines[j])) && !m[1] === ol; j++) items.push(m[3]);
        flush(); out.push(h(ol ? 'ol' : 'ul', ol && it[2] !== '1' ? { start: String(Number(it[2])) } : null, items.map((x) => h('li', null, inlineMd(x))))); i = j - 1;
        continue;
      }
      para.push(lines[i]);
    }
    flush();
    return out;
  }
  // `code` first (its inside stays as typed; a run of backticks closes only on a run as long, so ``a`b`` holds a backtick
  // and a lone ``` stays text), then **bold**, *italic* (not inside a word: `rm *.log` or a*b stay), [label](url).
  // (No lookbehind: older WebKitGTK pages would not parse it; the character before a run is matched and kept as text.)
  const INLINE_MD = /(^|[^`])(`+)(?!`)([^\n]*?[^`\n])\2(?!`)|\*\*(\S(?:[^*\n]*\S)?)\*\*|(^|[^\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  // mk (the reader's documents): [label](url) a link that shows its label, asked before it opens (docLink).
  function inlineMd(s, mk) {
    const out = [];
    let at = 0;
    for (const m of s.matchAll(INLINE_MD)) {
      const from = m.index + (m[1]?.length ?? m[5]?.length ?? 0);
      if (from > at) out.push(...richText(s.slice(at, from), mk));
      out.push(m[2] !== undefined ? h('code', { class: 'icode' }, m[3]) : m[4] !== undefined ? h('b', null, richText(m[4], mk)) : m[6] !== undefined ? h('i', null, richText(m[6], mk))
        : mk ? docHref(m[7], m[8], mk) : richText(`${m[7]} (${m[8]})`));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(...richText(s.slice(at), mk));
    return out.flat();
  }
  /** A fenced block: the code as sent, scrolled sideways, and Copy for exactly it (every line break kept). */
  function codeBlock(body, lang) {
    return h('div', { class: 'codeblock' },
      h('button', { type: 'button', class: 'copycode', 'aria-label': lang ? t('Copy the {lang} code', { lang }) : t('Copy the code'), onclick: (ev) => { ev.stopPropagation?.(); return copy(safeText(body)); } }, t('Copy')),
      h('pre', null, h('code', lang ? { 'data-lang': lang } : null, body)));
  }
  // Copying keeps every line break (0.1.19: a three-line command pasted from a bubble came out as one line). Each
  // message's text element keeps the text as written; a copy of all of it puts that on the clipboard, a copy of a part
  // the text nodes it covers, a line break between blocks (lines, list items, code), the controls (Copy, the signature,
  // a quote, the time) left out. The copy event (Copy on a phone, Ctrl+C) and the signed-message screen's Copy text.
  const SRC = new WeakMap();
  function msgText(tx, tag = 'div', md = true) {
    const el = h(tag, { class: 'text' }, md ? mdText(tx) : tx);
    SRC.set(el, safeText(String(tx ?? '').replace(/\r\n?/g, '\n')));
    return el;
  }
  /** A message's text as Copy and Select text give it: as it shows, plain (a code block its code, no fence; lists numbered). */
  const plainMsg = (tx) => plainOf(msgText(safeText(String(tx ?? '').replace(/\r\n?/g, '\n'))), null);
  /** A message sheet's Copy and Select text rows (Telegram's): Copy starts the clipboard in the tap, then the sheet closes. */
  function copyRows(text, after) {
    const tx = plainMsg(text);
    return [row({ compact: true, start: icon('copy'), title: t('Copy'), onclick: () => { const p = toClipboard(tx); return closeSheet().then(async () => { if (await p) toast(t('Copied')); else await selectText(tx); }); } }),
      row({ compact: true, start: icon('select'), title: t('Select text'), onclick: after(() => selectText(tx)) })];
  }
  const NOCOPY = /\b(meta|sig|quote|copycode|rnote)\b/, BLOCK = /^(DIV|P|PRE|UL|OL|LI|H[1-6]|BLOCKQUOTE|TABLE|TR|DT|DD|HR|FIGURE|FIGCAPTION|SECTION|ARTICLE)$/;
  function plainOf(root, r) {
    let out = '';
    const nl = () => { if (out && !out.endsWith('\n')) out += '\n'; };
    const visit = (n) => {
      if (r && !r.intersectsNode(n)) return;
      if (!n.tagName) {
        const s = String(n.data ?? '');
        out += s.slice(r?.startContainer === n ? r.startOffset : 0, r?.endContainer === n ? r.endOffset : s.length);
        return;
      }
      if (n.tagName === 'BUTTON' || NOCOPY.test(String(n.className ?? ''))) return;
      if (n.tagName === 'BR') { out += '\n'; return; }
      if ((n.tagName === 'TD' || n.tagName === 'TH') && n.parentNode?.childNodes?.[0] !== n) out += '\t';
      const block = BLOCK.test(n.tagName);
      if (block) nl();
      if (n.tagName === 'LI') {
        const list = n.parentNode, i = [...(list?.childNodes ?? [])].filter((c) => c.tagName === 'LI').indexOf(n);
        out += list?.tagName === 'OL' ? `${Number(list.getAttribute?.('start') ?? 1) + i}. ` : '- ';
      }
      for (const c of n.childNodes ?? []) visit(c);
      if (block) nl();
    };
    visit(root);
    return out.replace(/\n+$/, '');
  }
  /** The text a copy of this range puts on the clipboard, or null when it is not in the chat (the browser's own copy). */
  function copiedText(r) {
    const up = (n, ok) => { for (let e = n; e; e = e.parentNode) if (ok(e)) return e; return null; };
    const inThread = (n) => up(n, (e) => /\bmsg\b/.test(String(e.className ?? '')));
    if (!r || (!inThread(r.startContainer) && !inThread(r.endContainer))) return null;
    const one = up(r.commonAncestorContainer, (e) => SRC.has(e));
    if (one && plainOf(one, r) === plainOf(one, null)) return SRC.get(one);
    return plainOf(r.commonAncestorContainer, r);
  }
  document.addEventListener?.('copy', (ev) => {
    const sel = globalThis.getSelection?.();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !ev?.clipboardData) return;
    const tx = copiedText(sel.getRangeAt(0));
    if (tx === null) return;
    ev.clipboardData.setData('text/plain', tx);
    ev.preventDefault?.();
  });
  // A chat's unsent text, kept per profile and chat on this device (prefs: localStorage) across screens and restarts
  // (0.1.17: "keep the text if I change the screen"); gone once sent. At most DRAFT_MAX characters are kept.
  const DRAFT_MAX = 20000;
  const draftKey = (id) => `draft:${S.snap?.me?.did ?? S.me?.original ?? 'here'}:${id}`;
  // A chat deleted (Chat settings → Delete this chat): its messages cleared on this device (POST /api/history/clear), the
  // contact kept, the other side not told; the chat is left out of Chats until a message comes or goes, or the chat is
  // opened again (a new empty one). This device's mark, per identity: the last message's time when it was deleted.
  const deletedKey = (did) => `chat-deleted:${S.snap?.me?.did ?? S.me?.original ?? 'here'}:${did}`;
  const chatDeleted = (c) => { const at = prefs.get(deletedKey(c.did)); return at !== null && (c.last?.at ?? 0) <= Number(at) && !unreadOf(c); };
  function composer(placeholder, onSend, lead, top = null, draft = null) {
    const text = h('textarea', { rows: 1, placeholder, 'aria-label': t('Message'), 'data-keep': '' });
    if (draft) text.value = prefs.get(draftKey(draft)) ?? '';
    const keep = () => { if (draft) prefs.set(draftKey(draft), text.value.trim() ? text.value.slice(0, DRAFT_MAX) : null); };
    // The box grows with what is typed, up to a third of the screen (ui.css), and back after Send; the draft kept as it goes.
    const fit = () => { keep(); if (!text.style) return; text.style.height = 'auto'; if (text.scrollHeight) text.style.height = `${text.scrollHeight + 2}px`; };
    const sendBtn = ibtn('send', t('Send'), async () => {
      const tx = text.value;
      if (!tx.trim()) return;
      sendBtn.disabled = true;
      try { await onSend(tx, () => { text.value = ''; fit(); }); } finally { sendBtn.disabled = false; }
    }, 'send');
    text.addEventListener('input', fit);
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendBtn.click?.(); } });
    return { el: h('div', { class: 'composer' }, top, lead, text, sendBtn), text, fit, sendBtn };
  }
  /**
   * The composer's one "+" (0.1.17: a file button and a camera button beside it were two): it opens a row of choices
   * above the box (Photo, Camera, File; in a person's chat Pay with the Wallet on, and a signed message). A choice, a tap
   * elsewhere or Escape closes it. → { plus, tray, set(choices) → the "+" or null when there is no choice, close }.
   */
  function plusMenu() {
    const M = { fns: new Map(), key: null };
    const tray = h('div', { class: 'tray', role: 'group', 'aria-label': t('Attach'), hidden: true });
    const outside = (ev) => { if (!tray.contains?.(ev.target) && !M.plus.contains?.(ev.target)) M.close(); };
    M.close = () => {
      if (tray.hidden) return;
      tray.hidden = true; M.plus.setAttribute('aria-expanded', 'false');
      document.removeEventListener?.('pointerdown', outside, true);
    };
    const open = () => {
      tray.hidden = false; M.plus.setAttribute('aria-expanded', 'true');
      document.addEventListener?.('pointerdown', outside, true);
      tray.querySelector?.('button')?.focus?.();
    };
    const esc = (ev) => { if (ev.key === 'Escape' && !tray.hidden) { M.close(); M.plus.focus?.(); } };
    M.plus = ibtn('plus', t('Attach'), () => (tray.hidden ? open() : M.close()));
    M.plus.setAttribute('aria-expanded', 'false');
    M.plus.addEventListener('keydown', esc);
    tray.addEventListener('keydown', esc);
    M.tray = tray;
    // Rebuilt only when the choices change (a refresh keeps the focus on one); what each does is read at the tap.
    M.set = (choices) => {
      const cs = choices.filter(Boolean), key = cs.map((c) => c[1]).join('|');
      M.fns = new Map(cs.map(([, l, f]) => [l, f]));
      if (key !== M.key) {
        M.key = key;
        put(tray, cs.map(([ic, l]) => h('button', { type: 'button', class: 'pick', onclick: () => { M.close(); void M.fns.get(l)?.(); } }, icon(ic), h('span', null, l))));
      }
      if (!cs.length) M.close();
      return cs.length ? M.plus : null;
    };
    return M;
  }
  /**
   * A hosted agent's chat commands (UI-API.md "Agent settings": its caps' commands): "/" at the start of the box lists the
   * ones whose name starts with what follows it, a tap puts "/name " in the box; nothing when the agent sent none.
   * → { el, bind(composer, commands()), show(text | null) }.
   */
  function cmdList() {
    const el = h('div', { class: 'cmds', role: 'group', 'aria-label': t('Commands'), hidden: true }), K = { el, C: null, list: () => undefined, key: null, opened: () => {} };
    const cmdBtn = (x) => h('button', { type: 'button', class: 'cmd', onclick: () => { K.C.text.value = `/${x.name}${x.args ? ' ' : ''}`; K.show(null); K.C.fit(); K.C.text.focus?.(); } },
      h('b', null, `/${x.name}`, x.args ? h('span', null, ` ${x.args}`) : null), h('small', null, x.help));
    K.show = (tx) => {
      const m = typeof tx === 'string' ? /^\/([\w-]*)$/.exec(tx) : null, all = K.list() ?? [], hits = m ? all.filter((x) => x.name.startsWith(m[1].toLowerCase())) : [];
      el.hidden = hits.length === 0;
      if (hits.length) K.opened();
      const key = hits.map((x) => x.name).join('|');
      if (key === K.key) return;
      K.key = key;
      put(el, hits.map(cmdBtn));
    };
    /** The "/" button (UX review 4): every command it takes, one line each, under a heading; a second tap closes it. */
    K.all = (title) => {
      const all = K.list() ?? [];
      if (!el.hidden && K.key === '*') { K.show(null); return; }
      el.hidden = all.length === 0;
      K.key = '*';
      put(el, h('p', { class: 'cmdhead' }, title), all.map(cmdBtn));
      if (all.length) K.opened();
    };
    K.bind = (C, list) => { K.C = C; K.list = list; C.text.addEventListener('input', () => K.show(C.text.value)); };
    return K;
  }
  /** A chat's file choices (the device's picker and camera; else, to a person, Files on this computer). */
  function fileChoices(target, who, ts, toPerson) {
    const pick = S.snap?.transfers && ts?.pick;
    return [pick ? ['image', t('Photo'), () => pickAndSend(target, who, true)] : null,
      ts?.camera ? ['camera', t('Camera'), () => shoot(target, who)] : null,
      pick ? ['file', t('File'), () => pickAndSend(target, who)] : toPerson && S.snap?.transfers ? ['file', t('File'), () => go('files', { to: target.to })] : null,
      ts?.voice && canVoice() ? ['mic', t('Voice'), () => recordVoice(target, who)] : null];
  }
  /** Pay from a chat: offered only with the Wallet on (0.1.16: a profile with it off showed Pay in every chat). */
  function pay(did) {
    if (walletOn()) void go('pay', did);
  }
  screen('chat', {}, (did) => {
    // The name: my agent's page (its settings) for an own agent, else the chat settings (the gear of 0.1.23 opened the same page: gone).
    const who = h('button', { type: 'button', class: 'who', onclick: () => void (ownAgent(contactBy(did)) ? openAgent(did) : go('chat-info', did)) });
    const alerts = h('div'), thread = h('div', { class: 'thread' });
    const mine = () => kindOf(contactBy(did) ?? {}) === 'agent' && workerOf(did);
    S.leave = () => fileSweep(true);   // the received pictures' thumbnails let go with the chat
    const lead = h('span'), M = plusMenu(), RQ = quoteBar(), K = cmdList();
    const C = composer(t('Message'), (tx, clear) => act(() => backend.call('POST', '/api/send', { to: did, text: tx, ...(RQ.get() && { re: RQ.get().n }) }), () => { clear(); RQ.set(null); S.msgsSeq = -1; K.show(null); }), lead, [RQ.el, M.tray, K.el], `c:${did}`);
    K.bind(C, () => contactBy(did)?.host?.commands);
    // The "/" beside "+" for my agent that takes commands (UX review 4, mockup 04); the first time, one line under the box.
    const slash = h('button', { type: 'button', class: 'ib slash', 'aria-label': t('Commands'), title: t('Commands'), onclick: () => K.all(t('Commands {v} takes', { v: contactBy(did)?.name ?? 'it' })) }, '/');
    const hint = h('p', { class: 'help cmdhint', 'data-cmd-hint': '', hidden: true });
    K.opened = () => { if (prefs.get('cmd-hint') === null) { prefs.set('cmd-hint', '1'); hint.hidden = true; } };
    C.el.append(hint);
    const J = jumpLatest();
    C.el.append(J.el);
    const heading = h('h1', { class: 'sr' });
    // The bar: Back, the name (avatar and name, one control: the chat settings, or my agent's page), Pay with the Wallet on.
    const payBtn = tbtn(t('Pay'), () => pay(did)), payAt = h('span', null, walletOn() ? payBtn : null);
    // Call: only a person online, from a page that can call.
    const callBtn = ibtn('phone', t('Call'), () => void callStart(did)), callAt = h('span', null, callable(contactBy(did)) ? callBtn : null);
    mount(page({ who, actions: [callAt, ibtn('search', t('Search this chat'), () => go('search', { contact: did })), payAt], body: [heading, alerts, thread], after: C.el }));
    notifyOut({ tag: tagOfChat(did), cancel: true }); bannerHide(tagOfChat(did)); N.count.delete(tagOfChat(did));   // its notification, if one is up: read now
    prefs.set(deletedKey(did), null);   // a deleted chat opened again: a new one, in Chats again
    let first = true;
    const asked = new Map();   // a payment request answered in this chat: what it says after (the mock's "Done. scout was told.")
    const answered = new Map();   // an approval or question answered here (n → the text sent), until the history shows it
    const folds = new Map();   // the progress rows opened here (progressFold's key → open)
    return async () => {
      const c = contactBy(did);
      await workersNow();
      if (!c) { put(who, h('span', { class: 'mid' }, h('b', null, t('Gone')))); put(alerts, h('div', { class: 'card' }, h('p', null, t('Not a contact any more (forgotten).')))); return; }
      // My hosted ACP agent, online: whether the agent itself runs beside it ("online · ready").
      const st = c.online === true && ownAgent(c) ? agentState(c) : null, seen = [presenceText(c), st?.[0]].filter(Boolean).join(' · ');
      const w = mine(), k = kindOf(c);
      heading.textContent = safeText(c.name);
      if (walletOn() !== payAt.contains(payBtn)) put(payAt, walletOn() ? payBtn : null);
      if (callable(c) !== callAt.contains(callBtn)) put(callAt, callable(c) ? callBtn : null);
      // Under the name: "your agent", else "agent" or "support desk" for one (UI-API.md "Kinds"), then presence.
      const label = w ? t('your agent') : k === 'agent' ? kindWord(c).toLowerCase() : '';
      put(who, avatar(k, c.name, null, c.did), h('span', { class: 'mid' }, h('b', null, c.name, bellOff(c)), h('small', { class: c.online ? 'ok' : null, 'data-kind': label || null }, [label, seen].filter(Boolean).join(' · '))));
      const ts = await transferSettingsNow();
      // My agent's chat: its settings first, then the "+" (photos and files only: its allowance is paid on its own screen).
      const cmds = ownAgent(c) ? c.host?.commands ?? [] : [];
      put(lead, M.set([...fileChoices({ to: did }, c.name, ts, !w),
        !w && walletOn() ? ['coin', t('Pay'), () => pay(did)] : null, !w ? ['pen', t('Signed message'), () => go('sign', { to: did })] : null]), cmds.length ? slash : null);
      hint.hidden = !cmds.length || prefs.get('cmd-hint') !== null;
      if (!hint.hidden) hint.textContent = t('{safeText} takes commands: tap / to see them', { safeText: safeText(c.name) });
      C.text.placeholder = w ? t('Message {name}', { name: c.name }) : t('Message');
      const al = [noteCard()];
      // My agent's payment requests (the mock's chat-scout): in its chat, Allow once or Decline; the request screen has the details.
      if (w) {
        if (S.keeper?.state !== 'elsewhere') await keeperNow().catch(() => null);
        for (const r of requestsOf(w.worker)) {
          const key = `${r.keeper} ${r.nonce}`, a = policyOf(r.worker), cap = a?.approval_above ?? null;
          if (asked.has(key)) continue;
          const answer = (route, word) => act(() => backend.call('POST', route, { keeper: r.keeper, nonce: r.nonce }), (x) => { asked.set(key, word); S.keeperAt = 0; void x; toast(t('Done. {name} was told.', { name: c.name })); });
          al.push(h('div', { class: 'card ask', 'data-request': key }, h('p', null, h('b', null, t('{name} wants to pay {amount} XMR', { name: c.name, amount: xmr(r.amount) })), r.purpose ? t(' for {purpose}.', { purpose: r.purpose }) : '.',
            cap !== null && cap !== '0' ? t(' That\'s above the {amount} XMR it may spend without asking.', { amount: xmr(cap) }) : ''),
          h('div', { class: 'btns' }, btn(t('Allow once'), () => answer('/api/keeper/approve', 'allowed'), { kind: 'pri' }), btn(t('Decline'), () => answer('/api/keeper/refuse', 'declined'))),
          tbtn(t('Who it pays, and why'), () => go('approve', { keeper: r.keeper, nonce: r.nonce }))));
        }
        for (const [key, word] of asked) if (!requestsOf(w.worker).some((r) => `${r.keeper} ${r.nonce}` === key)) asked.delete(key); else al.push(h('div', { class: 'card soft' }, h('p', null, t('Done ({word}). {name} was told.', { word, name: c.name }))));
      }
      if (c.status === 'pair_again') al.push(h('div', { class: 'card warn' }, h('p', null, c.re_pair === 'own_recovery' ? t('You recovered your identity: pair again.') : t('They recovered their identity: pair again.')), h('div', { class: 'btns' }, btn(t('Pair again'), () => go('my-code'), { kind: 'pri' }))));
      else if (c.status === 'waiting') al.push(h('div', { class: 'card' }, h('p', null, t('Waiting for their side: messages go once their keys come.'))));
      if (c.not_collected) al.push(h('div', { class: 'card' }, h('p', null, t('Not collected yet: their side has not been online since.')), h('div', { class: 'btns' }, btn(t('Retry now'), () => act(() => backend.call('POST', '/api/sync'))))));
      if (!c.words_checked && c.words && !c.local) al.push(h('div', { class: 'card warn' }, h('p', null, t('Compare four words with them to know it\'s really them.')), h('div', { class: 'btns' }, btn(t('Compare four words'), () => go('compare', did), { kind: 'pri' }))));
      put(alerts, ...al.filter(Boolean));
      // Again when the history moved, their seen receipt did (the ticks), or their busy mark or its count (the wheel).
      // A photo's full file moves on its own: its state in the mark too.
      const tl = S.photosHere ? await transfersNow() : null;
      const mark = `${S.snap.seq} ${c.seen_upto ?? ''} ${c.busy ? `busy ${c.busy_n ?? 1}` : ''} ${tl ? photoMark(tl) : ''}`;
      if (mark === S.msgsSeq) return;
      S.msgsSeq = mark;
      const r = await backend.call('GET', `/api/messages?contact=${encodeURIComponent(did)}`).catch(() => null);
      if (!r) return;
      S.photosHere = r.messages.some((m) => m.photo || m.voice || m.file);
      const recs = S.photosHere ? tl ?? await transfersNow() : null;
      const U = unseenIn(did, r, first, (m) => m.n, (m) => m.dir === 'in' && !isProg(m) && (!m.call || m.call.state === 'missed'));
      const runs = progressRuns(r.messages);
      const end = (first && !U.mark) || atEnd(), again = first && U.mark && !U.open;
      first = false;
      // A message of theirs, tapped: who signed it (task 11: the chat, then the message). Every one is signed by
      // their key inside the envelope, checked before it was shown.
      // (0.1.19: "the text selector from the signed messages is buggy": a tap to move the selection opened this screen; the
      // bubble was a role=button, whose text a reader takes as one label.) A tap with a selection, then or as the finger
      // came down, keeps the selection; the time is the button a keyboard or a screen reader reaches.
      const selNow = () => String(globalThis.getSelection?.() ?? '') !== '';
      const check = (m) => (ev) => (selNow() || ev?.currentTarget?.selAtDown ? undefined : go('signed', { did, n: m.n }));
      const tapOf = (m) => ({ onclick: check(m), onpointerdown: (ev) => { if (ev?.currentTarget) ev.currentTarget.selAtDown = selNow(); } });
      // A payment of mine told in this chat (UI-API.md "Wallet": `pay` on my message): shown as the payment, its state from History.
      const payState = (p) => { const tx = S.hist?.entries?.find((x) => x.txid === p.txid); return tx ? (txStatus(tx) ?? t('confirmed')) : t('sent'); };
      const payBubble = (m) => h('div', { class: 'msg out pay', 'data-pay': m.pay.txid }, h('span', { class: 'tag' }, t('You paid')), h('b', null, t('{amount} XMR', { amount: xmr(m.pay.amount) })),
        h('span', { class: 'tag' }, [m.pay.note, payState(m.pay)].filter(Boolean).join(' · ')), h('span', { class: 'meta' }, hhmm(m.at), ticks(m)));
      if (r.messages.some((m) => m.pay) && walletOn() && !S.hist && !S.histAsked) { S.histAsked = true; void walletNow().then(() => historyNow()).then((x) => { if (x) { S.msgsSeq = -1; void refresh(); } }); }
      // A signed statement (UI-API.md "Signed statements"): the text as signed, and "Signed by … · check" (task 11: the chat, the link).
      const stBubble = (m) => {
        const v = m.statement, by = v?.by, who = !v?.valid ? null : by?.kind === 'me' ? t('you') : by?.name ? by.name.split(' ')[0] : t('someone you don\'t know');
        return h('div', { class: `msg ${m.dir}`, 'data-statement': String(m.n) }, msgText(v?.valid ? v.text : m.text, 'div', false),
          h('button', { type: 'button', class: `sig${v?.valid ? '' : ' bad'}`, onclick: () => go('statement', { text: m.text }) }, icon('shield'), v?.valid ? t('Signed by {who} · check', { who }) : t('Signature not valid · check')),
          h('span', { class: 'meta' }, hhmm(m.at), ticks(m)));
      };
      // A hosted agent's approval or question (UI-API.md GET /api/messages `approval`, `question`), from an own contact: Allow /
      // Deny or the options as buttons; a tap sends the text the host reads (`yes CODE`, the option) as a reply to it. Answered:
      // by a later message of mine (`yes|no CODE` after it; a question's: a reply to it) or the tap here; past exp: Expired.
      const promptBubble = (m) => {
        const a = m.approval, q = m.question, said = answered.get(m.n) ?? r.messages.find((x) => x.dir === 'out' && x.n > m.n
          && (a ? new RegExp(`^\\s*(yes|y|no|n)\\s+${a.code}\\s*[.!]?\\s*$`, 'i').test(String(x.text)) : x.re?.n === m.n))?.text ?? null;
        const send = (text) => act(() => backend.call('POST', '/api/send', { to: did, text, re: m.n }), () => { answered.set(m.n, text); S.msgsSeq = -1; });
        let end;
        if (a) {
          const gone = said === null && a.exp <= relayNow();
          end = said !== null ? h('p', { class: 'help' }, /^\s*y/i.test(String(said)) ? t('Allowed') : t('Denied'))
            : [gone ? h('p', { class: 'help' }, t('Expired')) : null, h('div', { class: 'btns' }, btn(t('Allow'), () => send(`yes ${a.code}`), { kind: 'pri', disabled: gone }), btn(t('Deny'), () => send(`no ${a.code}`), { disabled: gone }))];
        } else end = said !== null ? h('p', { class: 'help' }, t('Answered: {v}', { v: String(said).split('\n')[0].slice(0, 120) })) : q.options ? h('div', { class: 'btns' }, q.options.map((o) => btn(o, () => send(o)))) : null;
        return h('div', { class: 'msg in prompt', 'data-prompt': String(m.n) }, a ? [h('b', null, a.tool), msgText(a.summary, 'div', false)] : msgText(q.question), end, h('span', { class: 'meta' }, hhmm(m.at)));
      };
      const pick = (m) => () => { RQ.set({ n: m.n, who: m.dir === 'out' ? t('You') : c.name, text: String(m.text).split('\n')[0].slice(0, 120) }); C.text.focus?.(); };
      // A call's line ("Call · 4:12", "Missed call", "Declined"): local, never sent; no audio kept.
      const callLine = (m) => h('div', { class: `callline ${m.dir}${m.call.state === 'missed' ? ' missed' : ''}`, 'data-call': m.call.state }, icon('phone'), h('span', null, m.text), h('span', { class: 'meta' }, hhmm(m.at)));
      FV.gen += 1;
      put(thread, r.messages.length ? threadOf(r.messages, (m) => isProg(m) ? (runs.get(m.n).first === m.n ? progressFold(runs.get(m.n), folds) : null) : m.call ? callLine(m) : (m.approval || m.question) && c.tier === 'own' ? promptBubble(m) : m.pay ? payBubble(m) : m.statement ? stBubble(m) : m.photo ? holdOf(photoBubble(m, recs, did, c.name), () => chatMsgSheet(m, c.name, null, null)) : m.voice ? voiceBubble(m, recs, did, c.name) : m.file ? fileBubble(m, recs, did, c.name) : replyable(holdOf(h('div', { class: `msg ${m.dir}`, 'data-n': String(m.n), ...(m.dir === 'in' && tapOf(m)) },
        m.re ? quoteIn(m.re.dir === 'out' ? t('You') : c.name, m.re.text, m.re.n === null ? null : ['data-n', String(m.re.n)]) : null,
        m.fwd ? fwdTag() : null,
        m.label && m.label !== 'sigelo-file/0' && !m.re && !m.fwd ? h('span', { class: 'who' }, m.label) : null,
        m.label === 'sigelo-file/0' ? fileText(m.text) : msgText(m.text),
        m.link ? h('span', { class: 'help' }, t('Introduced: {purpose}', { purpose: m.link.purpose })) : null,
        m.dir === 'in' ? h('button', { type: 'button', class: 'meta', 'aria-label': t('{time}. Check who signed it', { time: hhmm(m.at) }), onclick: (ev) => { ev?.stopPropagation?.(); void go('signed', { did, n: m.n }); } }, hhmm(m.at))
          : h('span', { class: 'meta' }, hhmm(m.at), ticks(m))), () => chatMsgSheet(m, c.name, pick(m), m.label === 'sigelo-file/0' ? null : carried(m.text, null))), pick(m)), U.mark, U.at) : h('span', { class: 'day' }, t('No messages yet. Say hello.')), c.busy ? busyBubble(c) : null);
      fileSweep();
      if (U.open) { U.mark.scrollIntoView?.({ block: 'start' }); J.count = S.unseen.n; } else if (end && !again) toEnd();
      seekIn(did, thread);
      J.saw(r.messages.filter((m) => m.dir === 'in' && !isProg(m)).map((m) => m.n), end && !U.open && !again);
    };
  });

  // Signed message (the mock's verify-result): who signed a message of theirs, from what the carrier checked on arrival
  // (the envelope's signature, by the key their chain ends at) and the four words compared. arg: {did, n}.
  screen('signed', {}, (arg) => {
    const body = h('div', { class: 'pad stack' });
    mount(page({ title: t('Signed message'), body: [body] }));
    let r = null;
    return async () => {
      const c = contactBy(arg?.did);
      if (!c) { put(body, empty(t('Not a contact'), t('It was forgotten.'))); return; }
      if (!r) r = await backend.call('GET', `/api/messages?contact=${encodeURIComponent(c.did)}`).catch((e) => ({ error: e }));
      const m = r.messages?.find((x) => x.n === arg.n && x.dir === 'in');
      if (!m) { put(body, inlineError(r.error), empty(t('Not here any more'), t('This message was cleared from this device.'))); return; }
      const tx = m.iat ?? m.at, at = new Date(tx * 1000).toLocaleString(L10N.locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
      put(body, h('div', { class: 'card soft' }, h('p', { class: 'ok big-ok' }, t('✓ Signed by {name}', { name: c.name })),
        h('p', { class: 'help' }, c.words_checked ? t('Their four words match the ones you compared. Not changed since they signed it.')
          : t('Not changed since they signed it. Compare four words with them to know the key is theirs.'))),
        c.words_checked || !c.words || c.local ? null : btn(t('Compare four words'), () => go('compare', c.did), { kind: 'pri' }),
        h('div', { class: 'list' }, kv(t('Signed'), at), kv(t('By'), [c.name, c.words ? ` · ${words4(c.words).join(' ')}` : ''].join(''))),
        h('div', { class: 'card' }, m.label === 'sigelo-file/0' ? fileText(m.text) : msgText(m.text, 'p', false)),
        m.label === 'sigelo-file/0' ? null : btn(t('Copy the text'), () => copy(safeText(String(m.text).replace(/\r\n?/g, '\n'))), { kind: 'ghost' }),
        btn(t('Check another message'), () => go('check')));
    };
  });

  const TIERS = [['own', t.k('Show them')], ['friend', t.k('Just a count'), t.k('A notice, read when you open the chat')], ['quiet', t.k('Quiet'), t.k('Nothing until you open the chat')]];
  // An agent's tier is trust (the agent page's words); a person has none to set: on, quiet or off (Notifications).
  const AGENT_TIERS = [['own', t.k('Works for me'), t.k('Its messages shown in full. For agents you run.')], ['friend', t.k('Just a count'), t.k('A notice, read when you open the chat')], ['quiet', t.k('Reads the web'), t.k('Low trust: you read it when you choose.')]];
  /** Rename in a sheet: one field, Save. */
  function renameSheet(title, value, save, help) {
    const name = input({ value, maxlength: '64' }), say = h('div');
    const go_ = async () => { try { await save(name.value.trim()); await closeSheet(); await poll(); } catch (e) { put(say, inlineError(e)); } };
    sheet({ title, body: [h('div', { class: 'pad stack' }, field(t('Name'), name, help), say, btn(t('Save'), go_, { kind: 'pri' }))] });
    name.focus?.();
  }
  // ---- A chat's browser (UI-API.md "Browse"), under a contact's or a group's page: tabs that scroll sideways over what this
  // device holds of that chat. Media (a grid of 3: photos, picture and video files), Files (with the transfers on their way),
  // Voice, Links (the address only: nothing fetched), Pinned (a home group's), Groups (in common with a contact). A tab asks
  // GET /api/browse when it first opens (the counts of all come with it), again once the chat moved; Load older pages back.
  const BTABS = [['media', t.k('Media')], ['files', t.k('Files')], ['voice', t.k('Voice')], ['links', t.k('Links')], ['pinned', t.k('Pinned')], ['groups', t.k('Groups')]];
  const BEMPTY = { media: t.k('No photos or videos yet.'), files: t.k('No files yet.'), voice: t.k('No voice messages yet.'), links: t.k('No links yet.'), pinned: t.k('Nothing pinned yet.'), groups: t.k('No groups in common.') };
  const BTHUMBS = 24;   // without IntersectionObserver: the newest picture files read for a thumbnail; the rest show their name
  const VIDEO_RE = /\.(mp4|m4v|webm|mov|mkv|3gp)$/i;
  const JOIN_RE = /^https:\/\/sigelo\.io\/join#(?:GRP[-\s]|[A-Za-z0-9-]{3,32}@)/i;
  /** o: { did } (a contact) or { gid, pins } (a group; pins: a home group's Pinned tab). → { el() }: the browser, drawn anew. */
  function browser(o) {
    const q = o.did ? `contact=${encodeURIComponent(o.did)}` : `group=${encodeURIComponent(o.gid)}`, keys = BTABS.map(([k]) => k).filter((k) => (k === 'groups' ? Boolean(o.did) : k === 'pinned' ? Boolean(o.pins) : true));
    const st = { tab: keys[0], counts: {}, T: new Map(), L: null };
    const bar = h('div', { class: 'btabs', role: 'tablist', 'aria-label': t('In this chat') }), panel = h('div', { class: 'bpanel', role: 'tabpanel', id: `bp-${o.did ?? o.gid}` });
    const el = h('div', { class: 'browse', 'data-browse': o.did ?? o.gid }, bar, panel);
    const mark = () => (o.did ? `${S.snap?.seq ?? ''}` : `${S.snap?.chats?.rev ?? ''}`);
    const common = () => (S.groups?.groups ?? []).filter((g) => g.members?.some((m) => m.did === o.did && !m.me));
    const btns = new Map(keys.map((k) => [k, h('button', { type: 'button', role: 'tab', id: `${panel.id}-${k}`, 'data-btab': k, 'aria-controls': panel.id, onclick: () => pick(k) })]));
    const pick = (k) => { st.tab = k; drawBar(); btns.get(k).scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); load(k); drawPanel(); };
    // Left and Right (Home, End) move between the tabs, as a tab list does.
    bar.addEventListener('keydown', (ev) => {
      const i = keys.indexOf(st.tab), j = ev.key === 'ArrowRight' ? i + 1 : ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? keys.length - 1 : null;
      if (j === null) return;
      ev.preventDefault?.();
      const k = keys[(j + keys.length) % keys.length];
      pick(k); btns.get(k).focus?.();
    });
    function drawBar() {
      for (const [k, b] of btns) {
        const n = k === 'groups' ? common().length : st.counts[k];
        put(b, t(BTABS.find(([x]) => x === k)[1]), Number.isInteger(n) ? [' ', h('span', { class: 'bn' }, String(n))] : null);
        b.setAttribute('aria-selected', k === st.tab ? 'true' : 'false');
        b.setAttribute('tabindex', k === st.tab ? '0' : '-1');
      }
      put(bar, [...btns.values()]);
    }
    async function load(k, older = false) {
      if (k === 'groups') return;
      const tx = st.T.get(k);
      if (tx?.busy || (tx && !older && tx.mark === mark())) return;
      const m = mark(), was = tx ?? { items: [], older: null, pages: 0 };
      st.T.set(k, { ...was, busy: true, err: null });
      try {
        const [r, L] = await Promise.all([backend.call('GET', `/api/browse?${q}&tab=${k}${older ? `&before=${was.older}` : ''}`),
          k === 'pinned' || k === 'links' || !S.snap?.transfers ? null : transfersNow(), k === 'pinned' || k === 'links' ? null : transferSettingsNow()]);
        st.counts = r.counts ?? st.counts; if (L) st.L = L;
        st.T.set(k, { items: older ? [...was.items, ...r.items] : r.items, older: r.older, skip: r.skip ?? [], pages: older ? was.pages + 1 : 1, mark: m, busy: false, err: null });
      } catch (e) {
        st.T.set(k, { ...was, busy: false, err: e, mark: m });
        // A host without the route (an older computer this page controls): no browser, no error.
        if (e?.check === 'route') { el.hidden = true; return; }
      }
      drawBar();
      if (st.tab === k) drawPanel();
    }
    // The transfer of a photo, a voice message or a file (null: none here).
    const transferOf = (m) => {
      const sha = (m.photo ?? m.voice ?? m.file)?.sha256, L = st.L;
      if (!sha || !L) return null;
      if (m.dir === 'out') return L.out.find((x) => x.sha256 === sha && (o.did ? x.to === o.did : x.group === o.gid)) ?? null;
      return L.in.find((x) => x.sha256 === sha && x.from === (o.did ?? m.from)) ?? null;
    };
    const opensFull = (r) => (r?.state === 'done' && S.transferSettings?.open ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null);
    // A tile's thumbnail read from its bytes when it comes into view (or, without IntersectionObserver, the newest BTHUMBS).
    let thumbs = 0, io = null;
    const lazy = (img, e) => {
      const show = () => { if (e.url && !e.dead) { img.setAttribute('src', e.url); img.hidden = false; } };
      return () => { show(); if (!e.url) e.p.then(show, () => {}); };
    };
    const watch = (tile, start) => {
      if (typeof globalThis.IntersectionObserver === 'function') {
        io ??= new IntersectionObserver((es) => { for (const x of es) if (x.isIntersecting) { io.unobserve(x.target); x.target.bstart?.(); } });
        tile.bstart = () => start()(); io.observe(tile);
      } else if (thumbs++ < BTHUMBS) start()();
    };
    function tile(m) {
      if (m.photo) {
        const r = transferOf(m);
        return h('div', { class: 'tile', 'data-bmedia': m.photo.sha256 }, photoImg(m.photo, m.dir === 'in' ? opensFull(r) : null, t('Full size · {mbOf}', { mbOf: mbOf(m.photo.size) }), o.gid ? { ...m, gid: o.gid } : m));
      }
      const f = m.file, video = VIDEO_RE.test(f.name), A = actOf(m);
      const open = o.did ? A.opener ?? A.save : openable(f.name) ? A.open : remoteHere() ? null : A.save;
      // A picture's thumbnail from its bytes, as the chat's bubble shows it; a video shows its name (no frame is read).
      const can = !video && f.size <= THUMB_MAX && (o.did ? A.here && picture(f.name) : /^image\/(png|jpeg|gif|webp)$/.test(f.type ?? ftype(f.name))) && typeof URL?.createObjectURL === 'function';
      const img = can ? h('img', { class: 'photo', alt: '', hidden: true, onerror: () => { img.hidden = true; } }) : null;
      const tx = h('button', { type: 'button', class: 'tile', 'data-bmedia': f.sha256, 'aria-label': t('Open {name}', { name: f.name }), disabled: !open, onclick: open ?? undefined },
        img, video ? icon('play') : null, h('small', null, f.name));
      if (can) watch(tx, () => lazy(img, o.did ? fileHere(m.n) : fileHere(A.key, A.read)));
      return tx;
    }
    const by = (m) => (m.dir === 'out' ? t('You') : m.name ?? contactBy(o.did)?.name ?? '');
    // A file's actions: a contact's (its message), a group of contacts' (the app's kept copy, or one received by its
    // transfer), a home group's (the log).
    const actOf = (m) => (o.did ? fileAct(m, st.L, o.did) : m.kept || m.file?.transfer ? keptFileAct(m, o.gid) : homeFileAct(m, o.gid));
    function fileRow(m) {
      const f = m.file, A = actOf(m), r = o.did ? A.r : null;
      const open = o.did ? A.opener ?? A.save : openable(f.name) ? A.open : remoteHere() ? null : A.save;
      const state = !r ? null : m.dir === 'out' ? (r.state === 'done' ? null : photoState(r, 'out')) : r.state === 'done' ? null : tstate(r, 'in');
      return row({ compact: true, start: h('span', { class: 'av ft', 'aria-hidden': 'true' }, icon('file')), title: f.name, sub: [kb(f.size), when(m.at), state].filter(Boolean).join(' · '),
        attrs: { 'data-bfile': f.sha256 }, onclick: open ?? undefined });
    }
    // A big file on its way, not in the history yet (an offer, a transfer moving, one that stopped): its state; a tap, Files.
    const moving = (r, side) => row({ compact: true, start: h('span', { class: 'av ft', 'aria-hidden': 'true' }, icon('file')), title: r.name, sub: [kb(r.size), tstate(r, side)].join(' · '),
      attrs: { 'data-btransfer': r.id }, chev: true, onclick: () => go('files') });
    function extras(items, skip) {
      const L = st.L;
      if (!L) return [];
      const have = new Set([...items.map((m) => m.file?.sha256), ...(skip ?? [])]);
      const live = (r) => ['asked', 'offered', 'accepted', 'offering', 'active', 'interrupted', 'relaying', 'failed'].includes(r.state) && !have.has(r.sha256);
      const ins = L.in.filter((r) => (o.did ? r.from === o.did && !r.group : r.group === o.gid) && live(r)), outs = L.out.filter((r) => (o.did ? r.to === o.did && !r.group : r.group === o.gid) && live(r));
      return [...ins.map((r) => moving(r, 'in')), ...outs.map((r) => moving(r, 'out'))];
    }
    function voiceRow(m) {
      const r = o.did ? transferOf(m) : m.dir === 'out' ? null : transferOf(m);
      const state = m.dir === 'out' ? (r ? photoState(r, 'out') : 'sent') : !r && !o.did && !contactBy(m.from) ? t('from {name}: pair with them to hear it', { name: m.name }) : voiceState(r, 'in');
      return h('div', { class: 'row bvoice', 'data-bvoice': m.voice.sha256 }, h('span', { class: 'mid' }, voiceBody(m.voice, r, m.dir, state), h('small', null, [by(m), when(m.at)].filter(Boolean).join(' · '))));
    }
    const linkRow = (m) => h('a', { class: 'row compact blink', href: m.url, target: '_blank', rel: 'noopener noreferrer', 'data-blink': m.url,
      // A group's link opens the join screen here, as in the chat; any other the browser outside the app.
      onclick: (ev) => { if (JOIN_RE.test(m.url)) { ev.preventDefault?.(); void go('group-join', { code: m.url }); } } },
    h('span', { class: 'av ft', 'aria-hidden': 'true' }, icon('link')), h('span', { class: 'mid' }, h('b', null, m.host), h('small', null, h('span', { class: 'line' }, m.url))), h('span', { class: 'end' }, when(m.at)));
    const pinRow = (m) => row({ compact: true, start: icon('pin'), title: by(m) || t('A member'), sub: m.text, end: when(m.at), attrs: { 'data-bpin': m.mid }, onclick: () => openHit({ kind: 'group', chat: o.gid, n: m.mid }) });
    const groupRow = (g) => row({ compact: true, start: avatar('group', g.name, null, g.gid), title: g.name, sub: t('{length} members', { length: g.members.length }), chev: true, attrs: { 'data-bgroup': g.gid }, onclick: () => go('group', g.gid) });
    function drawPanel() {
      const k = st.tab;
      panel.setAttribute('aria-labelledby', `${panel.id}-${k}`);
      if (k === 'groups') { const gs = common(); put(panel, gs.length ? list(gs.map(groupRow)) : h('p', { class: 'help pad', 'data-bempty': k }, t(BEMPTY[k]))); return; }
      const tx = st.T.get(k);
      if (!tx || (tx.busy && !tx.pages)) { put(panel, h('p', { class: 'help pad' }, t('Loading…'))); return; }
      if (tx.err && !tx.pages) { put(panel, h('div', { class: 'pad' }, inlineError(tx.err))); return; }
      const xs = k === 'files' ? extras(tx.items, tx.skip) : [];
      const more = tx.older !== null ? h('div', { class: 'pad' }, btn(tx.busy ? t('Loading…') : t('Load older'), () => load(k, true), { kind: 'ghost', disabled: tx.busy })) : null;
      if (!tx.items.length && !xs.length) { put(panel, h('p', { class: 'help pad', 'data-bempty': k }, t(BEMPTY[k])), more); return; }
      thumbs = 0; io?.disconnect?.(); io = null;
      put(panel, k === 'media' ? h('div', { class: 'bgrid' }, tx.items.map(tile))
        : list(k === 'files' ? [xs, tx.items.map(fileRow)] : k === 'voice' ? tx.items.map(voiceRow) : k === 'links' ? tx.items.map(linkRow) : tx.items.map(pinRow)), more);
    }
    return {
      /** The browser for this draw of its page: the counts and the open tab read again once the chat moved. */
      el() {
        drawBar();
        if (o.did) void groupsNow().then(() => { drawBar(); if (st.tab === 'groups') drawPanel(); }, () => {});
        const tx = st.T.get(st.tab);
        if (!tx) { load(st.tab); drawPanel(); } else if (st.tab === 'groups') drawPanel();
        else if (tx.mark !== mark() && tx.pages <= 1) void load(st.tab);
        return el;
      },
    };
  }
  screen('chat-info', {}, (did) => {
    const body = h('div'), B = browser({ did });
    mount(page({ title: t('Chat settings'), body: [body] }));
    S.leave = () => fileSweep(true);   // the browser's thumbnails let go with the page
    // Their files (the accept rule, TRANSFER.md): this contact's size for the accept rule, or the default (Files).
    let auto = null, moreOpen = false;
    const loadAuto = async () => { const [L, st] = await Promise.all([transfersNow(), transferSettingsNow()]); if (L && st) { auto = { mb: L.auto?.[did] ?? null, def: st.auto_mb ?? 25, route: L.route?.[did] ?? null, routeDef: st.route ?? ROUTE_DEFAULT, tor: !!(st.tor_daemon?.serve || st.tor_daemon?.connect) }; void refresh(); } };
    // How this person's files go (UX review 10): their own route, or the default (Settings → Privacy), in a sheet.
    const routeSheet = (c) => {
      const say = h('div');
      const pick = async (v) => {
        try { await backend.call('POST', '/api/transfers/direct', { contact: did, route: v === '' ? null : v }); await closeSheet(); await loadAuto(); } catch (e) { put(say, inlineError(e)); }
      };
      sheet({ title: t('How files go with {name}', { name: c.name }), lead: t('Photos and files you send them, and theirs to you.'), body: [radios(t('How files go with them'),
        [['', t('Default ({v})', { v: t(ROUTE_WORD[auto.routeDef]).toLowerCase() }), t('As Settings, Privacy says')], ...routeChoices(auto.tor || auto.route === 'tor')], auto.route ?? '', pick), say] });
    };
    if (S.snap?.transfers) void loadAuto();
    const autoBox = (c) => {
      if (!auto) return null;
      const opts = [['', t('Default ({v})', { v: auto.def ? t('up to {def} MB', { def: auto.def }) : t('always ask') })], ['0', t('Always ask')], ...[10, 25, 100, 500, 2000].map((n) => [String(n), t('Up to {n} MB', { n })])];
      if (auto.mb !== null && !opts.some(([v]) => v === String(auto.mb))) opts.push([String(auto.mb), t('Up to {mb} MB', { mb: auto.mb })]);
      const el = select(t('Their files without asking'), opts, auto.mb === null ? '' : String(auto.mb));
      el.addEventListener('change', () => act(() => backend.call('POST', '/api/transfers/auto', { contact: did, mb: el.value === '' ? null : Number(el.value) }), () => loadAuto()));
      // As the rule counts them (transfer-engine.mjs trustOf): own, or words compared, not quiet, not by a public code.
      const counts = c.tier === 'own' || c.ours === true || (c.words_checked && c.tier !== 'quiet' && !c.via);
      return [sec(t('Their files')), h('div', { class: 'pad stack' }, field(t('Accept without asking'), el,
        counts ? t('Larger ones are asked first.') : c.words_checked ? t('Asked anyway: quiet, or came by a public code.') : t('Asked anyway until you compare four words with them.')))];
    };
    return () => {
      const c = contactBy(did);
      if (!c) { put(body, empty(t('Not a contact'), t('It was forgotten.'))); return; }
      // An agent of mine: its one page (settings, session, allowance, its messages, about).
      if (ownAgent(c)) { void swap('agent', did); return; }
      // Each asks "Also delete its files" where this device keeps some of the chat's (askFiles).
      const block = async () => {
        const f = await askFiles({ title: t('Block {name}?', { name: c.name }), text: t('This is permanent: they can never pair with you again, and their agents are removed too.'), yes: t('Block {name}', { name: c.name }), no: t('Keep {name}', { name: c.name }) }, `contact=${encodeURIComponent(did)}&forget=1`);
        if (f) void act(() => backend.call('POST', '/api/forget', { contact: did, ...f }), () => home());
      };
      const clear = async () => {
        const f = await askFiles({ title: t(`Clear this chat?`), text: t('Every message with {name} kept on this {v} is deleted. {name2} stays a contact.', { name: c.name, v: LOCAL || SHELL ? 'phone' : 'computer', name2: c.name }), yes: t('Clear this chat'), no: t('Keep the messages') }, `contact=${encodeURIComponent(did)}`);
        if (f) void act(() => backend.call('POST', '/api/history/clear', { contact: did, ...f }), () => toast(f.files === false ? t('Chat cleared. Its files stay under Files.') : t('Chat cleared.')));
      };
      const del = async () => {
        const f = await askFiles({ title: t('Delete this chat on this {v}?', { v: LOCAL || SHELL ? 'phone' : 'computer' }), text: t('Your contact keeps theirs. You can start a new one any time.'), yes: t('Delete this chat'), no: t('Keep it') }, `contact=${encodeURIComponent(did)}`);
        if (f) {
          void act(() => backend.call('POST', '/api/history/clear', { contact: did, ...f }), () => {
            prefs.set(deletedKey(did), String(c.last?.at ?? 0)); prefs.set(draftKey(`c:${did}`), null);
            toast(f.files === false ? t('Chat deleted. Its files stay under Files.') : t('Chat deleted.')); home();
          });
        }
      };
      // UX review 11: on top what people use (Message, Pay, Friends' agents, Introduce, Notifications, Can call me,
      // Rename, the four words); "This is", Their files, how files go, online, Clear, Delete and Block under a folded More.
      const more = h('details', { class: 'more', 'data-chat-more': did, ...(moreOpen && { open: true }) }, h('summary', null, t('More')),
        sec(t('This is')),
        // Its kind (UI-API.md "Kinds"): a person, an agent or a support desk; derived by the page or said by the contact, or set here.
        // An agent or a desk carries the square mark and its label, and is never called.
        radios(t('This is'), [['person', t('A person')], ['agent', t('An agent'), t('The agent mark, no calls')], ['desk', t('A support desk'), t('Labelled "support desk", no calls')]],
          c.kind === 'desk' ? 'desk' : kindOf(c), (v) => act(() => backend.call('POST', '/api/kind', { contact: did, kind: v }))),
        h('p', { class: 'pad help', 'data-kind-from': c.kind_set ? 'you' : 'page' }, c.kind_set ? t('You set this.') : kindOf(c) === 'agent' ? t('Known from its pairing.') : t('Nothing says otherwise.')),
        autoBox(c),
        auto ? list(row({ compact: true, title: t('How files go'), sub: auto.route ? t(ROUTE_WORD[auto.route]) : t('Default ({v})', { v: t(ROUTE_WORD[auto.routeDef]).toLowerCase() }), chev: true, attrs: { 'data-route-row': did }, onclick: () => routeSheet(c) })) : null,
        h('div', { class: 'list' },
          toggle(t('Sees when I\'m online'), c.presence === 'own' ? t('Your own agent always sees it.') : null, c.presence !== 'deny', (allow) => act(() => backend.call('POST', '/api/presence', { contact: did, allow })), { disabled: c.presence === 'own' }),
          row({ compact: true, title: t('Clear this chat'), onclick: clear }),
          row({ compact: true, title: t('Delete this chat'), sub: t('On this {v} only: {name} stays a contact', { v: LOCAL || SHELL ? 'phone' : 'computer', name: c.name }), onclick: del })),
        h('div', { class: 'pad' }, btn(t('Block {name}…', { name: c.name }), block, { kind: 'danger' }), h('p', { class: 'help center' }, t('Permanent: they can never pair with you again.'))));
      more.addEventListener('toggle', () => { moreOpen = more.open === true; });
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, picButton(kindOf(c), c.name, did, t('Picture for {name}', { name: c.name })), h('h3', null, c.name), c.words ? fourWords(c.words) : null,
          c.words_checked ? h('p', { class: 'ok' }, t('✓ Words compared')) : c.words && !c.local ? btn(t('Compare four words'), () => go('compare', did), { auto: true }) : null,
          viaLine(c)),
        list(row({ compact: true, start: icon('chat'), title: t('Message'), onclick: () => back() }),
          // Their profile (design/profile.md §5: a contact's header → Profile), the story ring's words when there is a new one.
          kindOf(c) === 'person' ? row({ compact: true, start: icon('me'), title: t('Profile'), sub: c.story_new ? t('New story') : t('Their name, about and story'), chev: true, attrs: { 'data-profile-of': did }, onclick: () => go('profile', { did }) }) : null,
          walletOn() ? row({ compact: true, start: icon('coin'), title: t('Pay'), onclick: () => pay(did) }) : null,
          // Friends' agents (People and teams): the ones they introduced to you, paired or waiting for your answer.
          kindOf(c) === 'person' ? row({ compact: true, start: icon('agent'), title: t('Friends\' agents'), sub: agentsLine(c), chev: true, onclick: () => go('person', did) }) : null,
          // An own agent's settings are on its page (the agent page), never here: a host takes settings from its operator alone.
          row({ compact: true, start: icon('link'), title: t('Introduce to someone'), chev: true, onclick: () => go('introduce', did) })),
        // An agent's trust (2026-11-27: a person's tier left this page; a person is normal or muted).
        kindOf(c) === 'agent' ? [sec(t('Its messages')), radios(t('Its messages'), tRows(AGENT_TIERS), c.tier, (tx) => act(() => backend.call('POST', '/api/tier', { contact: did, tier: tx })))] : null,
        h('div', { class: 'list' },
          // This chat's one alert control (NOTIFICATIONS below).
          notifRow(c, did),
          // Calls: switched on per person, by hand; no default for all. Off, their ring is a missed call.
          kindOf(c) === 'person' && typeof c.can_call === 'boolean' ? toggle(t('Can call me'), c.can_call ? t('Their calls ring here') : t('Off until you switch it on'), c.can_call,
            (on) => act(() => backend.call('POST', '/api/calls/allow', { contact: did, on }))) : null,
          row({ compact: true, title: t('Rename'), sub: c.name, chev: true, onclick: () => renameSheet(t('Rename {name}', { name: c.name }), c.name, (name) => backend.call('POST', '/api/rename', { contact: did, name })) })),
        more, B.el());
    };
  });

  // ---- A hosted agent's settings (UI-API.md "Agent settings"): what its host said can be set; a change goes at its next turn.
  // The Session card: the work folder (a sheet that browses its computer's folders
  // inside the root its host allows), the login (four states; a sheet: the link, the code), a new session (a confirm sheet; it
  // waits for a running turn). Its computer offline: every control grayed, the last known values, "Changes wait for it".
  const HOST_FIELD = { model: t.k('Model'), effort: t.k('Effort'), permissionMode: t.k('Permissions'), progress: t.k('Progress lines') };
  const ASK_WAIT_MS = 15_000;
  /** A folder of its computer as people read it: ~ for its home. */
  const tilde = (p, home) => (home && p === home ? '~' : home && (p.startsWith(`${home}/`) || p.startsWith(`${home}\\`)) ? `~${p.slice(home.length)}` : p);
  /** A child folder's path on its computer (its separator kept). */
  const childOf = (p, n) => { const sl = p.includes('\\') && !p.includes('/') ? '\\' : '/'; return `${p.replace(/[\\/]+$/, '')}${sl}${n}`; };
  /** How long ago a session started: "2 h 14 min ago". */
  const sinceStart = (tx) => { const m = Math.max(0, Math.floor((relayNow() - tx) / 60)); return m < 1 ? t('under a minute ago') : m < 60 ? t('{m} min ago', { m }) : m < 1440 ? t('{floor} h {v} min ago', { floor: Math.floor(m / 60), v: m % 60 }) : t('{floor} d ago', { floor: Math.floor(m / 1440) }); };
  /** An ACP agent's state (its host's caps `agent`): [the chat header's word, its page's line, a warning]; null: none said. */
  const agentState = (c) => {
    const a = c?.host?.agent, who = a ? [a.name, a.version].filter(Boolean).join(' ') : '';
    if (!a) return null;
    if (a.state === 'ready') return ['ready', t('{v}ready since {replace}', { v: who ? `${who} · ` : '', replace: sinceStart(a.since).replace(/ ago$/, '') }), false];
    if (a.state === 'starting') return ['starting', t('{v}starting…', { v: who ? `${who} · ` : '' }), false];
    return [t('agent not starting'), t('Not starting: {v}', { v: a.why ?? t('no reason given') }), true];
  };
  // The login row by state: its line, the line's colour, the button and its kind.
  const LOGIN_ROW = {
    signed_in: (l) => [l.account ? t('Signed in as {account}', { account: l.account }) : t('Signed in'), null, t('Sign in again'), ''],
    signed_out: () => [t('Not signed in: it cannot answer'), 'danger', t('Sign in'), 'pri'],
    unknown: () => [t('Not known: its computer has not said'), null, t('Sign in'), ''],
    signing_in: () => [t('Signing in: waiting for your code'), 'linkc', t('Enter the code'), 'pri'],
  };
  /** "Asking its computer…", and after 15 s why it may not answer, with Ask again. */
  const asking = (since, again) => [h('p', { class: 'waitline', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), t('Asking its computer…')),
    Date.now() - since >= ASK_WAIT_MS ? [h('p', { class: 'help waitwhy' }, t('No answer after 15 s: it may be busy or asleep.')), h('div', { class: 'waitagain' }, tbtn(t('Ask again'), again))] : null];
  const later15 = () => setTimeout(() => { try { S.sheet?.update?.(); } catch {} }, ASK_WAIT_MS + 50);

  /** The work folder sheet: Up, the child folders, "Use this folder" (a confirm, then a new session there). */
  function folderSheet(did) {
    const st = { asked: 0, id: null, shown: '', err: null };
    const bar = h('div'), box = h('div'), foot = h('div', { class: 'pad' });
    const ask = async (path, into = '') => {
      Object.assign(st, { asked: Date.now(), id: null, err: null, shown: into ? childOf(path, into) : path });
      update();
      try { st.id = (await backend.call('POST', '/api/host/dirs', { contact: did, path, ...(into && { into }) })).id; } catch (e) { st.err = e; }
      later15();
      await poll();
    };
    const use = async (p, s) => {
      const c = contactBy(did);
      if (p === s.folder) { await closeSheet(); toast(t('That folder is in use already')); return; }
      if (!(await ask_({ title: t('Start a new session there?'), text: t('{v} forgets this conversation and starts in {tilde}. Your chat here, the model, effort and login stay.', { v: c?.name ?? t('It'), tilde: tilde(p, s.home) }), yes: t('Start new session') }))) return;
      await act(() => backend.call('POST', '/api/host/session', { contact: did, do: 'folder', path: p }), () => toast(t('New session in {tilde}', { tilde: tilde(p, s.home) })));
    };
    function update() {
      const c = contactBy(did), hs = c?.host, s = hs?.session;
      if (!s) return;
      const a = st.id !== null && hs.dirs?.id === st.id ? hs.dirs : null, good = a !== null && a.error === undefined;
      const up = ibtn('up', t('Up'), () => ask(a.parent));
      up.disabled = !good || a.parent === '';
      put(bar, h('div', { class: 'pathbar' }, up, h('span', { class: 'mono', 'data-path': '' }, tilde(good ? a.path : st.shown || s.folder, s.home))));
      if (st.err) put(box, h('div', { class: 'pad' }, inlineError(st.err)));
      else if (a === null) put(box, h('div', { 'aria-hidden': 'true' }, [0, 1, 2, 3].map(() => h('div', { class: 'skel' }))), asking(st.asked, () => ask(st.shown)));
      else if (!good) put(box, h('div', { class: 'pad' }, inlineError({ message: t('It cannot open that folder: {detail}.', { detail: a.detail }) }), a.parent !== undefined ? null : btn(t('Back to its folder'), () => ask(''), { kind: 'ghost' })));
      else {
        const inUse = (n) => s.folder === childOf(a.path, n);
        put(box, a.dirs.length ? h('div', { class: 'list' }, a.dirs.map((n) => row({ compact: true, start: icon('folder'), title: n, sub: inUse(n) ? t('In use now') : null, subCls: 'ok', chev: true, onclick: () => ask(a.path, n), attrs: { 'data-dir': n } })))
          : h('p', { class: 'pad help' }, t('No folders in here.')),
        a.hidden || a.more ? h('p', { class: 'pad help', 'data-hidden': String(a.hidden) }, [a.hidden ? t.n(a.hidden, '{n} hidden folder not shown', '{n} hidden folders not shown') : null, a.more ? t('{more} more not listed', { more: a.more }) : null].filter(Boolean).join('; ')) : null);
      }
      put(foot, btn(good ? t('Use {tilde}', { tilde: tilde(a.path, s.home) }) : t('Use this folder'), () => use(a.path, s), { kind: 'pri', disabled: !good || c.online === false }),
        h('p', { class: 'help center' }, t('Starts a new session there. This chat stays.')));
    }
    sheet({ title: t('Work folder'), lead: t('Folders on its computer'), body: [bar, box, foot], update });
    void ask('');
  }
  const ask_ = (o) => ask(o);

  /** The login sheet: it starts the sign-in on its computer; open (or copy) the link, paste the code, Send code; Cancel sign-in. */
  function loginSheet(did, again) {
    const st = { asked: Date.now(), pending: true, url: null, err: null };
    const code = input({ class: 'mono', autocapitalize: 'none', placeholder: t('Paste the code here'), 'aria-label': t('The code it shows'), 'data-keep': '' });
    const box = h('div', { class: 'pad stack steps' });
    const start = async () => {
      Object.assign(st, { asked: Date.now(), pending: true, err: null, url: null });
      update();
      try { await backend.call('POST', '/api/host/login', { contact: did, do: 'start' }); } catch (e) { st.err = e; }
      st.pending = false; later15();
      await poll();
    };
    const send = async () => {
      st.err = null;
      try { await backend.call('POST', '/api/host/login', { contact: did, do: 'code', code: code.value }); code.value = ''; } catch (e) { st.err = e; }
      await poll(); update();
    };
    const cancel = async () => { try { await backend.call('POST', '/api/host/login', { contact: did, do: 'cancel' }); } catch {} await closeSheet(); await poll(); };
    const step = (n, done, title, ...more) => h('div', { class: 'step' }, h('span', { class: `stepn${done ? ' done' : ''}`, 'aria-hidden': 'true' }, done ? icon('check') : String(n)), h('div', { class: 'mid' }, h('b', null, title), more));
    function update() {
      const hs = contactBy(did)?.host, ev = st.pending ? null : hs?.login_ev ?? null;
      if (ev?.state === 'link') st.url = ev.url;
      const end = [tbtn(t('Cancel sign-in'), cancel), h('p', { class: 'help center' }, t('Your messages wait until it works.'))];
      if (st.err) { put(box, inlineError(st.err), st.url === null ? btn(t('Try again'), start) : null, st.url !== null ? step2(ev) : null, end); return; }
      if (ev?.state === 'done') { put(box, h('p', { class: 'ok', role: 'status' }, ev.account ? t('✓ Signed in as {account}', { account: ev.account }) : t('✓ Signed in')), btn(t('Done'), () => closeSheet(), { kind: 'pri' })); return; }
      if (ev?.state === 'failed') { put(box, inlineError({ message: t('The sign-in did not work: {v}.', { v: ev.reason ?? t('no reason given') }) }), btn(t('Try again'), start, { kind: 'pri' }), btn(t('Close'), () => closeSheet())); return; }
      if (ev?.state === 'cancelled') { put(box, h('p', null, t('Sign-in cancelled.')), btn(t('Close'), () => closeSheet())); return; }
      if (st.url === null) { put(box, asking(st.asked, start), end); return; }
      put(box, step(1, true, t('Open the sign-in page'), h('p', { class: 'mono small cut', 'data-url': '' }, st.url),
        h('div', { class: 'btns row-btns' }, h('a', { class: 'btn auto', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, icon('ext'), t('Open again')), tbtn(t('Copy link'), () => copy(st.url)))),
      step2(ev), end);
    }
    function step2(ev) {
      if (ev?.state === 'code_sent') return step(2, false, t('Paste the code it shows'), h('p', { class: 'waitline', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), t('Code sent. Checking it…')));
      return step(2, false, t('Paste the code it shows'), code, ev?.state === 'bad_code' ? h('p', { class: 'err', role: 'alert' }, t('That is not the code the sign-in page shows: one piece with a # in it.')) : null,
        btn(t('Send code'), send, { kind: 'pri' }));
    }
    sheet({ title: again ? t('Sign in again') : t('Sign in'), lead: t('It runs the sign-in on its computer.'), body: [box], update, secret: true });
    void start();
  }

  /** The New session confirm: what is lost and what stays; it waits for a running turn. */
  function newSessionSheet(did) {
    const c = contactBy(did);
    const yes = async () => { await closeSheet(); await act(() => backend.call('POST', '/api/host/session', { contact: did, do: 'new' }), () => toast(t('New session asked for'))); };
    sheet({ title: t('Start a new session?'), lead: t('{v} forgets this conversation. Your chat here, the model, effort, work folder and login all stay.', { v: c?.name ?? t('It') }),
      body: [h('div', { class: 'pad stack' }, h('p', { class: 'help' }, t('Not while it works: it waits until idle.')), btn(t('Start new session'), yes, { kind: 'danger', ic: 'reset' }), btn(t('Cancel'), () => closeSheet()))] });
  }

  // Before its host has said what can be set (UI-API.md "Agent settings"): the rows grayed, "Not known yet", one line that it
  // asks; after 15 s why it may not answer, Ask again (POST /api/host/ask: its host sends them again) and Message (mockup 02).
  const NOT_YET = t.k('Not known yet'), STILL_WAITING = t.k('Still waiting; it answers when its computer is on.');
  // An own agent that never reports settings (UX review B): online (its presence) for HOSTLESS_S while this page is open, and
  // still no caps: it runs without a host. Presence not known (or offline): it may still answer, so the page keeps asking.
  const HOSTLESS_S = 60, HOSTLESS = t.k('This agent runs without a host, so it has no settings here');
  function hostless(c, W) {
    if (c.host || c.online !== true) { W.onAt = null; return false; }
    W.onAt ??= relayNow();
    return relayNow() - Math.max(W.onAt, c.online_since ?? 0) >= HOSTLESS_S;
  }
  const notKnown = (rows) => h('div', { class: 'list off', 'data-not-known': '' }, rows.map(([ic, title]) => row({ start: ic ? icon(ic) : null, title, sub: t(NOT_YET), chev: true })));
  function waitingSettings(c, W) {
    if (hostless(c, W)) return [sec(t('Settings')), h('div', { class: 'card', 'data-hostless': '' }, h('p', null, `${t(HOSTLESS)}.`))];
    const again = async () => {
      W.since = Date.now(); W.said = null;
      try { await backend.call('POST', '/api/host/ask', { contact: c.did }); } catch { W.said = t(STILL_WAITING); }
      await poll();
    };
    const late = Date.now() - W.since >= ASK_WAIT_MS;
    return [sec(t('Settings')), notKnown([[null, t('Model')], [null, t('Effort')], [null, t('Permissions')]]),
      h('div', { class: 'card', 'data-asking': '' }, h('p', { class: 'waitline', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), t('Asking its computer…')),
        late ? h('p', { class: 'help waitwhy' }, t('No answer after 15 s. It may be busy or asleep; this page fills in by itself when it answers.')) : null,
        W.said ? h('p', { class: 'help', role: 'status', 'data-still-waiting': '' }, W.said) : null,
        late ? h('div', { class: 'btns' }, btn(t('Ask again'), again), tbtn(t('Message {name}', { name: c.name }), () => go('chat', c.did))) : null),
      sec(t('Session')), notKnown([['folder', t('Work folder')], ['key', t('Login')], ['reset', t('New session')]])];
  }

  /** An own agent's settings (its host's caps): a row per field (Model, Effort, Permissions; a tap: its choices in a sheet). */
  const labelOf = (f, v) => f.options.find((o) => o.value === v)?.label ?? (v === '' ? t('Default') : v);
  /** How an own agent works, from its host's caps: its model and effort ("Opus, high effort"); '' before it said. */
  const agentHow = (c) => {
    const fm = c?.host?.fields.find((f) => f.key === 'model'), fe = c?.host?.fields.find((f) => f.key === 'effort');
    return [fm ? labelOf(fm, fm.value) : null, fe && fe.value && fe.off === undefined ? `${labelOf(fe, fe.value).toLowerCase()} effort` : null].filter(Boolean).join(', ');
  };
  // A field's name: its host's label (an ACP agent's own word), else ours; when a change applies (caps `now`: at once).
  const fieldName = (f) => f.label ?? (Object.hasOwn(HOST_FIELD, f.key) ? t(HOST_FIELD[f.key]) : f.key);
  const applies = (hs) => (hs?.now ? t('Changes apply at once.') : t('Changes apply from its next turn.'));
  function fieldSheet(did, f) {
    const name = fieldName(f);
    sheet({ title: name, lead: applies(contactBy(did)?.host),
      body: [radios(name, f.options.map((o) => [o.value, o.label]), f.next ?? f.value, (v) => { void closeSheet().then(() => act(() => backend.call('POST', '/api/host/set', { contact: did, key: f.key, value: v }))); })] });
  }
  function hostSettings(c, W) {
    const hs = c.host, off = c.online === false, s = hs?.session ?? null;
    if (!hs) return waitingSettings(c, W);
    const status = c.online === true ? h('p', { class: 'hstat', 'data-host-online': 'yes' }, h('span', { class: 'dot' }), t('Its computer is online'))
      : off ? h('p', { class: 'hstat off', 'data-host-online': 'no' }, h('span', { class: 'dot ring' }), t('Its computer is offline{v}', { v: c.last_seen ? t(' · seen {ago}', { ago: ago(c.last_seen) }) : '' })) : null;
    // Not settable: grayed, its value and one line why. Offline: grayed, the last known value.
    const fieldRow = (f) => {
      const no = f.off !== undefined, name = fieldName(f);
      return row({ title: name, sub: no ? [labelOf(f, f.value), h('span', { class: 'line' }, f.off)] : f.next !== undefined ? `${labelOf(f, f.value)} · ${hs.now ? t('changing to') : t('next turn')}: ${labelOf(f, f.next)}` : labelOf(f, f.value),
        cls: no ? 'dim' : '', chev: !no, onclick: no || off ? undefined : () => fieldSheet(c.did, f), attrs: { 'data-field': f.key } });
    };
    const fields = hs.fields.length === 0 ? null : [sec(t('Settings')), h('div', { class: `list${off ? ' off' : ''}` }, hs.fields.map(fieldRow)), h('p', { class: 'pad help flushtop' }, applies(hs))];
    let card = null;
    if (s) {
      const l = s.login, ev = hs.session_ev;
      const [lt, lc, verb, kind] = l.here ? LOGIN_ROW[l.state](l) : [t('Signs in on its own computer'), null, null, null];
      card = [sec(t('Session')), h('div', { class: `list session${off ? ' off' : ''}`, 'data-session': '' },
        row({ start: icon('folder'), title: t('Work folder'), sub: h('span', { class: 'mono' }, tilde(s.folder, s.home)), chev: true, onclick: off ? undefined : () => folderSheet(c.did), attrs: { 'data-row': 'folder' } }),
        h('div', { class: 'rowblock', 'data-login': l.state }, row({ start: icon('key'), title: t('Login'), sub: lt, subCls: lc }),
          verb ? h('div', { class: 'rowbtn' }, btn(verb, () => loginSheet(c.did, l.state === 'signed_in'), { kind, disabled: off })) : null),
        row({ start: icon('reset'), title: t('New session'), cls: 'danger', sub: s.waits ? t('Waits until it is idle{v}', { v: s.waits === 'folder' ? t(', then starts in the new folder') : '' }) : s.started ? t('This one started {sinceStart}', { sinceStart: sinceStart(s.started) }) : t('Not started yet'),
          chev: true, onclick: off ? undefined : () => newSessionSheet(c.did), attrs: { 'data-row': 'new' } })),
        ev?.event === 'refused' ? h('p', { class: 'pad warn', 'data-session-note': '' }, t('Not changed: {v}.', { v: ev.detail ?? ev.reason ?? t('it said no') })) : null];
    }
    const st = off ? null : agentState(c);
    return [status, st ? h('div', { class: `card${st[2] ? ' warn' : ''}`, 'data-agent-state': hs.agent.state }, h('p', null, st[1])) : null, off ? h('div', { class: 'card warn', 'data-offline': '' }, h('p', null, t('Last known values. Changes wait for it.'))) : null,
      hs.note && hs.note !== 'Not a setting' ? h('p', { class: 'pad warn', 'data-host-note': '' }, hs.note) : null, fields, card];
  }
  // The settings page of before (UI-API.md "Agent settings") is the one agent page now.
  screen('host-settings', {}, (did) => SCREENS.get('agent').build(did));

  // ---- Introduce to someone (LINKS.md): two contacts, one of them yours; the links made; who is accepted without asking
  const DAYS = [['', t.k('No end')], ['1', t.k('1 day')], ['7', t.k('7 days')], ['30', t.k('30 days')], ['90', t.k('90 days')]];
  const select = (label, options, value) => { const el = h('select', { 'aria-label': label }, options.map(([v, tx]) => h('option', { value: v }, tx))); el.value = value; return el; };
  screen('introduce', {}, (first) => {
    const made = h('div'), mine = h('div'), rules = h('div'), say = h('div'), extra = h('div');
    const aSel = h('select', { 'aria-label': t('First') }), bSel = h('select', { 'aria-label': t('Second') });
    const purpose = input({ maxlength: '120', placeholder: t('review the pull requests') }), note = h('textarea', { rows: 2, maxlength: '280', placeholder: t('Optional') });
    const days = select(t('Ends'), tRows(DAYS), '30'), tierA = select(t('How yours files the other'), [['', t('As usual')], ['friend', t('Just a count')], ['quiet', t('Quiet')]], '');
    const tierB = select(t('How the second files the first'), [['', t('As usual')], ['friend', t('Just a count')], ['quiet', t('Quiet')]], '');
    const nameB = input({ autocapitalize: 'none', maxlength: '64' }), nameA = input({ autocapitalize: 'none', maxlength: '64' });
    let names = '';
    const pick = () => [contactBy(aSel.value), contactBy(bSel.value)];
    // External (one of them not yours): a note, their tier is theirs to choose; both yours: both tiers. A tier is trust, an
    // agent's (2026-11-27): each select shows only when the one that files the other is an agent.
    const filesA = (x) => Boolean(x) && kindOf(x) === 'agent';
    const shape = () => {
      const [a, b] = pick(), external = a && b && a.ours !== b.ours, none = a && b && !a.ours && !b.ours;
      nameB.placeholder = b?.name ?? ''; nameA.placeholder = a?.name ?? '';
      put(extra, h('div', { class: 'stack' }, none ? h('p', { class: 'warn' }, t('One of the two must be yours (run by you).')) : null,
        field(t('What the first calls the second'), nameB, t('Blank: your name for it.')), field(t('What the second calls the first'), nameA), filesA(a) ? field(t('How yours files the other'), tierA) : null,
        external ? field(t('Note for them (they see it, with your agent\'s identity)'), note) : [field(t('Note for the second (told it with the purpose)'), note), filesA(b) ? field(t('How the second files the first'), tierB) : null]));
    };
    aSel.addEventListener('change', shape); bSel.addEventListener('change', shape);
    const link = async () => {
      const [a, b] = pick();
      if (!a || !b || a.did === b.did || !purpose.value.trim()) { put(say, inlineError({ message: t('Pick two different contacts and say what for.') })); return; }
      const external = a.ours !== b.ours, theirs = external ? (a.ours ? b : a) : null, yours = external ? (a.ours ? a : b) : null;
      if (!(await ask({ title: t('Introduce {name} and {name2}?', { name: a.name, name2: b.name }), text: t('For: {value}.{v}', { value: purpose.value.trim(), v: theirs ? t(' {name} learns {name2}\'s identity, the purpose and your note.', { name: theirs.name, name2: yours.name }) : '' }), yes: t('Introduce them'), danger: false }))) return;
      await act(() => backend.call('POST', '/api/link', { a: a.did, b: b.did, purpose: purpose.value.trim(), ...(days.value && { days: Number(days.value) }),
        ...(filesA(a) && tierA.value && { tier_a: tierA.value }), ...(!external && filesA(b) && tierB.value && { tier_b: tierB.value }), ...(note.value.trim() && { note: note.value.trim() }),
        ...(nameA.value.trim() && { name_a: nameA.value.trim() }), ...(nameB.value.trim() && { name_b: nameB.value.trim() }) }),
      // Told (LINKS.md): each agent's host puts the link before its next turn; one offline, when it next runs.
      (r) => { purpose.value = ''; note.value = ''; nameA.value = ''; nameB.value = ''; put(say, h('p', { class: 'ok' }, t('Asked {a_name} for a one-use code for {b_name}. {v} are told who and what for (one offline when it next runs). It shows below as it goes.', { a_name: r.a_name, b_name: r.b_name, v: r.kind === 'external' ? t('Once {b_name}\'s operator accepts, both', { b_name: r.b_name }) : t('Once linked, both') }))); });
    };
    mount(page({ title: t('Introduce to someone'), body: [h('div', { class: 'pad stack' }, field(t('First'), aSel), field(t('Second'), bSel), field(t('What for'), purpose, t('Up to 120 characters.')), field(t('Ends'), days), extra, say),
      sec(t('Introductions you made')), made, sec(t('Introduced to you')), mine, sec(t('Accepted without asking')), rules], foot: [btn(t('Introduce them'), link, { kind: 'pri' })] }));
    return async () => {
      const cs = allContacts(), now = cs.map((c) => c.did + c.name).join();
      if (now !== names) {
        names = now;
        const opts = cs.map((c) => h('option', { value: c.did }, `${c.name}${c.ours ? t(' (yours)') : ''}`));
        const [va, vb] = [aSel.value, bSel.value];
        put(aSel, opts); put(bSel, opts.map((o) => o.cloneNode?.(true) ?? h('option', { value: o.value }, o.textContent)));
        aSel.value = va || first || cs.find((c) => c.ours)?.did || ''; bSel.value = vb || cs.find((c) => c.did !== aSel.value)?.did || '';
        shape();
      }
      const L = await backend.call('GET', '/api/links').catch((e) => { S.note = e; return null; });
      if (!L) { put(say, noteCard()); return; }
      const until = (tx) => (tx ? `until ${when(tx)}` : t('no end'));
      const step = (l) => (l.status !== 'pending' ? l.status : l.step === 'ask' ? t('waiting for {a_name}', { a_name: l.a_name }) : t('waiting for {b_name}', { b_name: l.b_name }));
      put(made, list(L.made.map((l) => row({ title: t('{a_name} and {b_name}', { a_name: l.a_name, b_name: l.b_name }), sub: `${l.purpose} · ${step(l)} · ${until(l.expires)}`,
        end: l.status === 'pending' || l.status === 'linked' ? tbtn(t('Undo'), async () => { if (await ask({ title: t('Undo {a_name} and {b_name}?', { a_name: l.a_name, b_name: l.b_name }), text: t('Both forget each other.'), yes: t('Undo the introduction') })) void act(() => backend.call('POST', '/api/unlink', { id: l.id })); }) : null })))
        ?? h('p', { class: 'help pad' }, t('None yet.')));
      put(mine, list(L.links.map((l) => row({ title: l.name, sub: `${l.purpose} · ${until(l.expires)}`,
        end: tbtn(t('End'), async () => { if (await ask({ title: t('End the introduction with {name}?', { name: l.name }), text: t('You both forget each other.'), yes: t('End it') })) void act(() => backend.call('POST', '/api/unlink', { id: l.id })); }) }))) ?? h('p', { class: 'help pad' }, t('None.')));
      put(rules, list(L.allow.map((r) => row({ title: r.name ?? r.contact, sub: `${r.tier}, ${until(r.until)}`, end: tbtn(t('Stop'), () => act(() => backend.call('POST', '/api/links/allow', { contact: r.contact, allow: false }))) })))
        ?? h('p', { class: 'help pad' }, t('None: each introduction waits for your answer.')));
    };
  });

  // ---- Files (TRANSFER.md): big files with a contact, direct or over Tor; the relay carries only the introduction.
  // Where the page's host moves files (state.transfers not null). Sending takes a path on this computer (never remote).
  const mbOf = (n) => t('{v} MB', { v: (n / 1e6).toFixed(1) });
  // UX review 10: a send never asks how it goes. The route (direct, through the relay, Tor) is Settings → Privacy's, per
  // contact under its More; a host where none was chosen yet (direct_ask: the CLI's start) takes the app's default,
  // through the relay (ROUTE_DEFAULT), kept as the default for everyone, and the same call goes again. who: unused, kept
  // for the callers.
  const ROUTE_DEFAULT = 'relay';
  const ROUTE_WORD = { direct: t.k('Direct'), relay: t.k('Through the relay'), tor: t.k('Tor') };
  /** The route's choices, the safe default first; Tor only where a tor daemon answers (or it is the one chosen). */
  const routeChoices = (tor) => [['relay', t(ROUTE_WORD.relay), t('They see the relay\'s address, not yours. Works on every network.')],
    ['direct', t(ROUTE_WORD.direct), t('Fastest. They see this device\'s network addresses.')],
    tor ? ['tor', t(ROUTE_WORD.tor), t('Your address stays hidden. Slower; needs Tor on this computer.')] : null].filter(Boolean);
  async function transferCall(path, body, _who) {
    try { return await backend.call('POST', path, body); } catch (e) {
      if (e?.check !== 'direct_ask') throw e;
      const st = await backend.call('POST', '/api/transfers/settings', { route: ROUTE_DEFAULT });
      S.transferSettings = { ...S.transferSettings, ...st };
      return backend.call('POST', path, body);
    }
  }
  const TSTATE = { asked: t.k('waiting for your answer'), offered: t.k('waiting for their answer'), accepted: t.k('starting'), offering: t.k('connecting'), active: t.k('moving'), interrupted: t.k('stopped'), done: t.k('done'), declined: t.k('declined'), cancelled: t.k('cancelled'), failed: t.k('failed'), expired: t.k('expired'),
    relaying: t.k('going over the relay'), relayed: t.k('came over the relay instead') };
  // (0.1.19) The relay lane (sigelo-file/0) carries at most 8 MiB: a file that did not go direct, up to that, is offered
  // "Send over the relay"; a larger one "Retry". The lane a file took, in a word.
  const RELAY_MAX = 8 * 1024 * 1024;
  const laneText = (v) => (v === 'relay' ? t('via relay') : v === 'direct' ? t('direct') : v === 'tor' ? t('over Tor') : null);
  /** A transfer's lane: the direct lane whose selected candidate pair was relayed (TURN; the record's `relayed`, as the call
   *  screen's "Via relay") says via relay too; live, the path it is on. */
  const laneOf = (r, v) => (v === 'direct' && r?.relayed === true ? t('via relay') : laneText(v));
  /** A file of mine that did not go: whether the bubble offers the relay lane or a retry (null: neither). */
  const stuckOut = (r) => r && (['failed', 'expired'].includes(r.state) || (r.state === 'offered' && r.dropAt)) ? (r.size <= RELAY_MAX ? 'relay' : 'retry') : null;
  const relayOrRetry = (r, who) => {
    const k = stuckOut(r);
    return k === 'relay' ? tbtn(t('Send over the relay'), () => act(() => backend.call('POST', '/api/transfers/relay', { id: r.id })))
      : k === 'retry' ? tbtn(t('Retry'), () => act(() => transferCall('/api/transfers/retry', { id: r.id }, who))) : null;
  };
  // The phone: no Tor, no relayed path yet.
  const NO_DIRECT = t.k('Could not connect directly; try from your computer, or wait for the Pro relay path.');
  /** Why, in the transfers card's words (a chat bubble that failed says it too); a failure with no words: its reason code. */
  const NO_RELAYED = t.k('Could not connect, not even through the relay host; try from your computer.');
  // UX review 10: no Tor address (.onion) and no raw endpoint (an IP or a host with its port, a URL) on a screen; the
  // text with them is under Copy details (endpointCopy).
  const ENDPOINT_RE = /\b[a-z2-7]{16,56}\.onion(:\d+)?\b|\b[a-z][a-z0-9+.-]*:\/\/\S+|\[[0-9a-f:.]+\](:\d+)?|\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b|\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b|\b[a-z0-9-]+(\.[a-z0-9-]+)+:\d{2,5}\b/gi;
  const hasEndpoint = (tx) => { ENDPOINT_RE.lastIndex = 0; return ENDPOINT_RE.test(String(tx ?? '')); };
  const noEndpoint = (tx) => (tx == null ? tx : String(tx).replace(ENDPOINT_RE, 'an address').replace(/(an address)(,? an address)+/g, '$1'));
  const whyRaw = (r) => (r?.reason === 'no_path' && S.transferSettings?.pick ? (/not even through the relay host/.test(r.detail ?? '') ? t(NO_RELAYED) : t(NO_DIRECT)) : r?.state === 'failed' && (r.reason || r.detail) ? plain({ check: r.reason, message: r.detail }) : r?.detail ? plain({ message: r.detail }) : null);
  const whyOf = (r) => noEndpoint(whyRaw(r));
  /** Copy details for a transfer whose words had an address taken out (its reason and detail as they came). */
  const endpointCopy = (r) => (r && (hasEndpoint(r.detail) || hasEndpoint(whyRaw(r))) ? tbtn(t('Copy details'), () => copy(details({ check: r.reason, message: r.detail }))) : null);
  /** Under a failed bubble: why (null: it did not fail). */
  const failWhy = (r) => (r?.state === 'failed' && whyOf(r) ? h('span', { class: 'help why' }, whyOf(r)) : null);
  /** What a transfer is doing, in a person's words: the sender waits for a yes or for them to come online. */
  function tstate(r, side) {
    if (r.live === 'waiting') return t('waiting for a free slot (two go at once)');
    if (side === 'out' && r.state === 'offered') return contactBy(r.to)?.online === false ? t('waiting for {contact} to come online', { contact: r.contact }) : t('waiting for {contact} to accept', { contact: r.contact });
    if (side === 'in' && r.state === 'accepted' && r.by === 'rule') return t('landing (under your size)');
    if (r.state === 'failed' && r.reason === 'land') return t('came whole, not saved');
    return TSTATE[r.state] ? t(TSTATE[r.state]) : r.state;
  }
  function transferCard(r, side) {
    const got = side === 'in' ? r.got ?? 0 : r.sent ?? 0, pct = r.size ? Math.min(100, Math.round((100 * got) / r.size)) : 100;
    const bar = h('i'); bar.style.width = `${pct}%`;
    const live = r.live && r.state !== 'done', btns = [];
    if (side === 'in' && r.state === 'asked') {
      btns.push(btn(t('Accept'), () => act(() => transferCall('/api/transfers/accept', { id: r.id }, r.contact)), { kind: 'pri' }), btn(t('Decline'), () => act(() => backend.call('POST', '/api/transfers/decline', { id: r.id }))));
    }
    if (side === 'in' && (r.state === 'interrupted' || (r.state === 'failed' && ['no_path', 'relay_only', 'tor', 'land'].includes(r.reason)))) btns.push(btn(r.reason === 'land' ? t('Try again') : t('Resume'), () => act(() => transferCall('/api/transfers/resume', { id: r.id }, r.contact))));
    const sysOpen = side === 'in' && r.state === 'done' && r.saved && S.transferSettings?.open ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null;
    if (side === 'in' && r.state === 'done' && r.saved && !/^content:/.test(r.saved) && r.size <= SAVE_MAX && !remoteHere() && readKind(r.name, null, r.size)) btns.push(btn(t('Open'), () => readerOpen({ name: r.name, size: r.size, read: () => fileRead(`id=${r.id}`), openWith: sysOpen }), { kind: 'pri' }));
    else if (sysOpen) btns.push(btn(t('Open'), sysOpen, { kind: 'pri' }));
    if (side === 'in' && r.state === 'done' && r.saved && !/^content:/.test(r.saved) && r.size <= SAVE_MAX && !remoteHere()) btns.push(btn(saveLabel(), () => saveReceived(`id=${r.id}`)));
    if (['asked', 'offered', 'accepted', 'offering', 'active', 'interrupted'].includes(r.state) && !(side === 'in' && r.state === 'asked')) {
      btns.push(btn(t('Stop'), async () => { if (await ask({ title: t('Stop {name}?', { name: r.name }), text: t('The contact is told; what came so far is deleted.'), yes: t('Stop it') })) void act(() => backend.call('POST', '/api/transfers/cancel', { id: r.id })); }, { kind: 'danger' }));
    }
    if (side === 'out') { const k = stuckOut(r); if (k) btns.push(btn(k === 'relay' ? t('Send over the relay') : t('Retry'), () => act(() => (k === 'relay' ? backend.call('POST', '/api/transfers/relay', { id: r.id }) : transferCall('/api/transfers/retry', { id: r.id }, r.contact))))); }
    if (['done', 'declined', 'cancelled', 'failed', 'expired', 'relayed'].includes(r.state)) btns.push(btn(t('Remove'), () => act(() => backend.call('POST', '/api/transfers/forget', { id: r.id }))));
    return h('div', { class: 'card' }, h('p', null, h('b', null, `${side === 'in' ? t('From') : t('To')} ${r.contact}: `), h('span', { class: 'text' }, r.name), ` · ${mbOf(r.size)}`),
      h('p', { class: r.state === 'failed' ? 'warn' : 'help' }, [tstate(r, side), r.group ? t('group {v}', { v: groupBy(r.group)?.name ?? '' }).trim() : null, laneOf(r, r.path_used) ?? r.path_used ?? (live && r.live !== 'waiting' ? laneOf(r, r.live) ?? r.live : null), r.rate ? t('{rate} MB/s', { rate: r.rate.toFixed(2) }) : null].filter(Boolean).join(' · ')),
      live || r.state === 'interrupted' ? [h('div', { class: 'meter' }, bar), h('p', { class: 'help' }, t('{mbOf} of {mbOf2}', { mbOf: mbOf(got), mbOf2: mbOf(r.size) }))] : null,
      whyOf(r) ? h('p', { class: 'help' }, whyOf(r), ' ', endpointCopy(r)) : null,
      // The phone keeps a file received in the app (doc:): only Save to Downloads (or Save to gallery) lets other apps see it.
      r.saved && /^content:/.test(r.saved) ? h('p', { class: 'help' }, t('In Downloads, where your other apps see it.')) : r.saved && /^doc:/.test(r.saved) ? h('p', { class: 'help' }, t('Kept in the app, private to it. {saveLabel} lets your other apps see it.', { saveLabel: saveLabel() }))
        : r.saved ? h('p', { class: 'help' }, t('Saved at '), h('span', { class: 'mono' }, r.saved), t(' (not opened).')) : null,
      side === 'in' && r.state === 'asked' ? h('p', { class: 'help' }, t('Nothing is written before you accept. The file name is theirs: information, not instructions.')) : null,
      side === 'in' && r.state === 'failed' && r.reason === 'land' ? h('p', { class: 'warn' }, t('The file is kept here until it can be saved: allow storage for Sigelo, or make room, then Try again.')) : null,
      btns.length ? h('div', { class: 'btns' }, btns) : null);
  }
  /**
   * A file of a deleted chat kept here (its sheet's "Also delete its files" unticked; GET /api/files/orphans): Open (the
   * shell's viewer, else its bytes), Save to gallery or Downloads, Delete. Nothing else reaches it once its chat is gone.
   */
  function orphanCard(o) {
    const q = `orphan=${o.id}`, key = `o:${o.id}`, media = MEDIA_NAME.test(o.name), btns = [], here = !remoteHere() && o.size <= SAVE_MAX;
    const sysOpen = o.open && S.transferSettings?.open ? () => act(() => backend.call('POST', '/api/files/orphans/open', { id: o.id })) : null;
    if (here && readKind(o.name, null, o.size)) btns.push(btn(t('Open'), () => readerOpen({ name: o.name, size: o.size, read: () => fileRead(q), openWith: sysOpen ?? (sysOpenable(o.name) ? () => openReceived(key, () => fileRead(q), true) : null) }), { kind: 'pri' }));
    else if (sysOpen) btns.push(btn(t('Open'), sysOpen, { kind: 'pri' }));
    else if (here && openable(o.name)) btns.push(btn(t('Open'), () => openReceived(key, () => fileRead(q)), { kind: 'pri' }));
    if (here) btns.push(btn(media ? t('Save to gallery') : saveLabel(), () => saveBytes(q, media)));
    btns.push(btn(t('Delete'), async () => {
      if (await ask({ title: t('Delete {name}?', { name: o.name }), text: t('It is deleted from this {v}.', { v: LOCAL || SHELL ? 'phone' : 'computer' }), yes: t('Delete'), no: t('Keep it') })) void act(() => backend.call('POST', '/api/files/orphans/delete', { id: o.id }));
    }, { kind: 'danger' }));
    return h('div', { class: 'card', 'data-orphan': o.id }, h('p', null, h('b', null, `${o.dir === 'out' ? t('To') : t('From')} ${o.chat ?? t('someone')}: `), h('span', { class: 'text' }, o.name), ` · ${mbOf(o.size)}`),
      h('p', { class: 'help' }, t('From a deleted chat. Kept in the app, private to it.')), h('div', { class: 'btns' }, btns));
  }
  function viewTransfers(arg) {
    const ins = h('div', { class: 'pad stack' }), outs = h('div', { class: 'pad stack' }), opts = h('div', { class: 'pad stack' }), orph = h('div');
    const to = h('select', { 'aria-label': t('To') }), path = input({ autocapitalize: 'none', placeholder: t('~/film.mkv') });
    let names = '';
    const send = () => {
      const c = contactBy(to.value);
      if (c && S.transferSettings?.pick) return pickAndSend({ to: c.did }, c.name);
      if (!c || !path.value.trim()) { S.note = { message: t('Pick a contact and the file\'s path on this computer.') }; return refresh(); }
      return act(() => transferCall('/api/transfers/send', { to: c.did, path: path.value.trim() }, c.name), () => { path.value = ''; });
    };
    const note = h('div');
    const sendBox = h('div', { class: 'pad stack' });
    const mb = input({ type: 'number', min: '0', step: '1', inputmode: 'numeric', 'aria-label': t('Megabytes') });
    const saveMb = () => { const v = Number(mb.value); if (!Number.isFinite(v) || v < 0) { S.note = { message: t('A size in MB, 0 to always ask.') }; return refresh(); } return act(() => backend.call('POST', '/api/transfers/settings', { auto_mb: v }), (x) => { S.transferSettings = { ...S.transferSettings, ...x }; }); };
    mount(page({ title: t('Files'), body: [note, sec(t('Offered to you')), ins, sec(t('Sent')), outs, orph, sec(t('Send a file (up to 16 GiB)')), sendBox, sec(t('How files go')), opts] }));
    return async () => {
      put(note, noteCard());
      const cs = allContacts(), now = cs.map((c) => c.did + c.name).join();
      if (now !== names) { names = now; const v = to.value; put(to, cs.map((c) => h('option', { value: c.did }, c.name))); to.value = v || arg?.to || cs[0]?.did || ''; }
      // Files whose chat was deleted with "Also delete its files" unticked: each here until deleted; all at once too.
      const O = await backend.call('GET', '/api/files/orphans').catch(() => null);
      put(orph, O?.files?.length ? [sec(t('From a deleted chat')), h('div', { class: 'pad stack', 'data-orphans': '' }, O.files.map(orphanCard),
        O.files.length > 1 ? btn(t('Delete all from deleted chats'), async () => {
          if (await ask({ title: t('Delete all files from deleted chats?'), text: t('{filesSay}, deleted from this {v}.', { filesSay: filesSay(O.count, O.bytes), v: LOCAL || SHELL ? 'phone' : 'computer' }), yes: t('Delete all'), no: t('Keep them') })) void act(() => backend.call('POST', '/api/files/orphans/delete', { all: true }));
        }, { kind: 'danger' }) : null)] : null);
      const L = await backend.call('GET', '/api/transfers').catch((e) => { S.note = e; return null; });
      if (!L) return;
      S.transfersSeen = L.in.filter((r) => r.state === 'asked').length;
      put(ins, L.in.length ? L.in.map((r) => transferCard(r, 'in')) : h('p', { class: 'help' }, t('None.')));
      const phone = S.transferSettings?.pick ?? (await transferSettingsNow())?.pick;
      put(sendBox, field(t('To'), to), phone ? null : field(t('File on this computer'), path),
        btn(phone ? t('Choose a file and send') : t('Send'), send, { kind: 'pri' }), h('p', { class: 'help' }, phone ? t('Direct from this phone while the app is open; it goes on when you come back.') : t('They are asked first. Up to 8 MiB, the chat\'s attach works without both being online.')));
      put(outs, L.out.length ? L.out.map((r) => transferCard(r, 'out')) : h('p', { class: 'help' }, t('None.')));
      if (!S.transferSettings) S.transferSettings = await backend.call('GET', '/api/transfers/settings').catch(() => null);
      const st = S.transferSettings;
      if (document.activeElement !== mb) mb.value = String(st?.auto_mb ?? 25);
      const autos = Object.entries(L.auto ?? {});
      put(opts, h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, t('Accept without asking up to')), h('small', { class: 'wrap' }, t('From your own agents and contacts, and from friends whose four words you compared (MB, 0: always ask). Anyone else is always asked.'))), mb, tbtn(t('Save'), saveMb)),
        autos.length ? list(autos.map(([did, v]) => row({ compact: true, title: contactBy(did)?.name ?? did, sub: v === 0 ? t('Always asked') : t('Up to {v} MB', { v }), end: tbtn(t('Default'), () => act(() => backend.call('POST', '/api/transfers/auto', { contact: did, mb: null }))) }))) : null,
        // UX review 10: the route (direct, the relay, Tor) is Settings → Privacy's; this screen names it, nothing more.
        list(row({ compact: true, title: t('How files go'), sub: t(ROUTE_WORD[st?.route ?? ROUTE_DEFAULT]), chev: true, attrs: { 'data-route-link': '' }, onclick: () => go('set-privacy') })));
    };
  }
  screen('files', {}, viewTransfers);

  // ---- Photos and files from a chat: the camera and Attach in every chat, on the phone.
  async function transferSettingsNow() {
    if (!S.snap?.transfers) return null;
    if (!S.transferSettings) S.transferSettings = await backend.call('GET', '/api/transfers/settings').catch(() => null);
    return S.transferSettings;
  }
  async function transfersNow() { return backend.call('GET', '/api/transfers').catch(() => null); }
  /** What the photos' transfers are doing, short: a chat redraws when it moves. */
  const photoMark = (L) => [...L.in, ...L.out].map((r) => `${r.id}:${r.state}:${r.got ?? r.sent ?? 0}`).join(',');
  const PHOTO_MAX = 64 * 1024, PHOTO_SIDE = 640;
  /** A photo (its URL on the app's own origin) as its preview: the whole picture, at most 640 px long, JPEG of at most 64 KB. */
  async function previewOf(url) {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(t('This photo can\'t be read here.'))); i.src = url; });
    const W0 = img.naturalWidth || img.width, H0 = img.naturalHeight || img.height;
    if (!W0 || !H0) throw new Error(t('This photo can\'t be read here.'));
    for (const scale of [1, 0.7, 0.5]) {
      const k = Math.min(1, (PHOTO_SIDE * scale) / Math.max(W0, H0)), w = Math.max(1, Math.round(W0 * k)), hh = Math.max(1, Math.round(H0 * k));
      const cv = h('canvas', { width: w, height: hh }), g = cv.getContext?.('2d');
      if (!g) throw new Error(t('This page can\'t read pictures.'));
      g.drawImage(img, 0, 0, w, hh);
      for (const q of [0.8, 0.6, 0.45, 0.3]) {
        const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
        if (b && b.type === 'image/jpeg' && b.size <= PHOTO_MAX) return { type: 'image/jpeg', data: b64(new Uint8Array(await b.arrayBuffer())), w, h: hh };
      }
    }
    throw new Error(t('This photo stays too large for a preview.'));
  }
  /** A file the shell gave (a pick or a photo) to this chat: a picture with its preview at once, the full file by its transfer.
   *  quiet: no toast (one of several: pickAndSend says it once). → true when it went. */
  async function sendDoc(target, d, who, photo, quiet = false) {
    const picture = photo || /\.(jpe?g|png|webp)$/i.test(d.name);
    const preview = picture ? await previewOf(d.url).catch(() => null) : null;
    let sent = false;
    await act(() => transferCall('/api/transfers/send', { ...target, doc: d.doc, ...(preview && { photo: preview }) }, who), (x) => {
      S.msgsSeq = -1; S.groups = null; sent = true;
      if (x?.unpaired?.length) toast(t.n(x.unpaired.length, 'Sent to {length}; {names} gets the preview only (not paired with you)', 'Sent to {length}; {names} get the preview only (not paired with you)', { length: x.sent.length, names: x.unpaired.map((m) => m.name).join(', ') }));
      else if (!quiet) toast(preview ? t('Photo sent: full size follows') : t('{name} offered', { name: d.name }));
    });
    return sent;
  }
  const NO_CAMERA_APP = t.k('No camera app answered. Pick a photo instead.');
  /** A camera app (any the phone has; several: the system's chooser): the photo goes at once to this chat (contact, agent or group). */
  async function shoot(target, who) {
    let d;
    try { d = await backend.call('POST', '/api/transfers/photo'); } catch (e) {
      // No camera app that can take it (0.1.16: the stock one disabled; 0.1.23: its own permissions off, it only complained):
      // the photo taken here (the page's own viewfinder) where this phone keeps one; else one line and the photo picker.
      if (e?.check === 'no_camera' || e?.check === 'no_camera_app') {
        if (S.transferSettings?.shot && typeof navigator.mediaDevices?.getUserMedia === 'function') return shootHere(target, who);
        const line = { message: t(NO_CAMERA_APP) };
        S.note = line; void refresh();
        await pickAndSend(target, who, true);
        if (!S.note) S.note = line;   // the send cleared it: kept in the chat, beside the photo sent
        return refresh();
      }
      // A refusal is never final (0.1.17): refused once, a tap on Camera asks again; once Android asks no more, the tap
      // opens sigelo's page in the system settings, with the one switch to turn on.
      if (e?.check === 'camera_blocked' && typeof LOCAL?.openSettings === 'function') {
        S.note = { message: t('Switch on Camera in Permissions, then come back.') };
        void LOCAL.openSettings().catch(() => {});
        return refresh();
      }
      S.note = e?.check === 'camera_permission' ? { message: t('The camera was not allowed. Tap Camera again to allow it.') } : e;
      return refresh();
    }
    if (!d || d.cancelled) return;
    await composeOpen(target, who, [d], true);
  }
  /**
   * No camera app answered: the photo taken in a sheet here (the WebView's camera: MainActivity grants this origin video
   * only once CAMERA is allowed), the viewfinder a picture's (video.scan), one shutter; Pick a photo instead. The frame as a
   * JPEG (no location in it), written to the shell as a recording is, kept as a doc, then sent as a photo taken is.
   */
  async function shootHere(target, who) {
    const cam = h('div', { class: 'stack' }), say = h('div');
    let stream = null, done = false;
    const stop = () => { stream?.getTracks().forEach((tx) => tx.stop()); stream = null; };
    const instead = async () => { done = true; stop(); await closeSheet(); await pickAndSend(target, who, true); };
    put(cam, h('p', { class: 'help' }, t('Starting the camera…')));
    sheet({ title: t('Take a photo'), lead: t('To {who}. No camera app answered: take it here.', { who }), onClose: () => { done = true; stop(); }, body: [cam, say] });
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch {
      if (done) return;
      put(cam, h('p', { class: 'help', 'data-shot': 'none' }, t(NO_CAMERA_APP)), btn(t('Pick a photo'), () => instead(), { kind: 'pri' }));
      return;
    }
    if (done) { stop(); return; }
    const video = h('video', { class: 'scan', muted: true, playsInline: true, 'aria-label': t('Camera') });
    video.srcObject = stream;
    const snap = async () => {
      let bytes;
      try { bytes = await frameJpeg(video); } catch (e) { put(say, inlineError(e.message ? e : { message: t('The camera gave no picture. Try again.') })); return; }
      done = true; stop(); await closeSheet();
      await sendShot(target, bytes, who);
    };
    put(cam, video, h('div', { class: 'btns' }, btn(t('Take the photo'), snap, { kind: 'pri', ic: 'camera' }), btn(t('Pick a photo instead'), () => instead())));
    await video.play?.().catch(() => {});
  }
  /** The viewfinder's frame now, as a JPEG (its full size). */
  async function frameJpeg(video) {
    const w = video.videoWidth || 0, ht = video.videoHeight || 0;
    if (!w || !ht) throw new Error(t('The camera has no picture yet. Try again.'));
    const cv = h('canvas', { width: w, height: ht }), g = cv.getContext?.('2d');
    if (!g) throw new Error(t('This page can\'t read pictures.'));
    g.drawImage(video, 0, 0, w, ht);
    const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.9));
    if (!b || !b.size) throw new Error(t('The camera gave no picture. Try again.'));
    return new Uint8Array(await b.arrayBuffer());
  }
  /** A photo taken here: to the shell in pieces (as a recording goes), kept as a doc, then the compose screen with it. */
  async function sendShot(target, bytes, who) {
    const rec = randHex(16), tx = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const name = t('IMG_{getFullYear}{p2}{p22}_{p23}{p24}{p25}.jpg', { getFullYear: tx.getFullYear(), p2: p2(tx.getMonth() + 1), p22: p2(tx.getDate()), p23: p2(tx.getHours()), p24: p2(tx.getMinutes()), p25: p2(tx.getSeconds()) });
    let d = null;
    await act(async () => {
      for (let off = 0; off < bytes.length; off += VOICE_PART) await backend.call('POST', '/api/transfers/voice-part', { rec, offset: off, data: b64(bytes.subarray(off, off + VOICE_PART)) });
      d = await backend.call('POST', '/api/transfers/keep', { rec, name });
    });
    if (d?.doc) await composeOpen(target, who, [d], true);
  }
  // Several files at once: each its own transfer and bubble, sent in order; a receiver keeps 8 waiting from one contact.
  const PICK_SEND_MAX = 8;
  /** The picker's answer as docs, and how many were picked (the shell lists at most 16 and says how many there were). */
  const pickedOf = (d) => { const all = Array.isArray(d.docs) ? d.docs : [d]; return { all, total: Number.isSafeInteger(d.picked) && d.picked > all.length ? d.picked : all.length }; };
  /** The system's picker (images: pictures only, sent as photos): the files chosen, then the compose screen for this chat. */
  async function pickAndSend(target, who, images = false) {
    let d;
    try { d = await backend.call('POST', '/api/transfers/pick', { ...(images && { images: true }), multiple: true }); } catch (e) { S.note = e; return refresh(); }
    if (!d || d.cancelled) return;
    const { all, total } = pickedOf(d);
    await composeOpen(target, who, all, images, total);
  }

  // ---- Compose: the files picked (a pick, a photo taken, a file shared in) before they go. Each can be removed or get a
  // one-line caption; Add more opens the same picker again and appends. Send: each file as it went before (its own
  // transfer, the size choosing the path), in pick order; its caption right after it as a text message (a photo's preview
  // and a transfer's manifest take no text). The screen holds what the shell gave (a doc, its URL), never the bytes.
  const AT = { cur: null };
  const atItem = (images) => (d) => ({ d, photo: !!images || /^image\/(jpeg|png|webp)$/i.test(d.type ?? ''), caption: '' });
  /** Docs the screen held and did not send, let go (POST /api/transfers/discard): a photo taken or a file shared in deleted from
   *  the app's cache, a picked file's read grant released. A doc a transfer sends from is kept there. */
  function composeDrop(ds) {
    const docs = ds.map((x) => x?.d?.doc ?? x?.doc).filter((x) => typeof x === 'string' && x !== '');
    if (docs.length) void backend.call('POST', '/api/transfers/discard', { docs }).catch(() => {});
  }
  /** The compose screen for these docs (over the chat). picked: how many were chosen (more than 8: the rest said). */
  function composeOpen(target, who, docs, images = false, picked = docs.length) {
    composeDrop(docs.slice(PICK_SEND_MAX));
    const items = docs.slice(0, PICK_SEND_MAX).map(atItem(images));
    AT.cur = { target, who, images: !!images, items, left: Math.max(0, picked - items.length), busy: false, draw: null };
    return S.view === 'attach' ? swap('attach') : go('attach');
  }
  /** Add more: the same picker, appended (8 at most in all). */
  async function composeMore(a) {
    if (a.busy) return;
    let d;
    try { d = await backend.call('POST', '/api/transfers/pick', { ...(a.images && { images: true }), multiple: true }); } catch (e) { S.note = e; return refresh(); }
    if (!d || d.cancelled) return;
    if (AT.cur !== a) { composeDrop(pickedOf(d).all); return; }
    const { all, total } = pickedOf(d), room = Math.max(0, PICK_SEND_MAX - a.items.length), add = all.slice(0, room);
    composeDrop(all.slice(room));
    a.items.push(...add.map(atItem(a.images)));
    a.left += total - add.length;
    a.draw?.();
  }
  /** Send: one by one in order, each caption after its file; a refusal stops there, the rest stays on the screen with why. */
  async function composeSend(a) {
    if (a.busy || !a.items.length) return;
    a.busy = true; a.draw?.();
    const many = a.items.length > 1 || a.left > 0, tx = a.target;
    let n = 0, ok = true;
    while (ok && a.items.length) {
      const it = a.items[0];
      if (!(await sendDoc(tx, it.d, a.who, it.photo, many))) break;
      a.items.shift(); n++;
      const text = it.caption.trim();
      if (text) {
        ok = false;
        await act(() => backend.call('POST', tx.group ? '/api/groups/send' : '/api/send', tx.group ? { group: tx.group, text } : { to: tx.to, text }), () => { ok = true; S.msgsSeq = -1; S.groups = null; });
      }
    }
    a.busy = false;
    // Left while it sent: what did not go is let go now (not before: the loop was still sending it).
    if (AT.cur !== a) { composeDrop(a.items); return; }
    if (a.items.length || !ok) { a.draw?.(); return refresh(); }
    AT.cur = null;
    if (many) toast(`${a.images ? t.n(n, '{n} photo sent', '{n} photos sent') : t.n(n, '{n} file sent', '{n} files sent')}${a.left ? t('; {left} not sent ({PICK_SEND_MAX} at once)', { left: a.left, PICK_SEND_MAX }) : ''}`);
    if (S.view === 'attach') await back();
  }
  screen('attach', {}, () => {
    const a = AT.cur, lst = h('div', { class: 'list atts' }), more = h('div', { class: 'pad' }), say = h('div', { class: 'pad' }), fb = h('div');
    // Cancel: nothing sent, every doc let go (a photo taken deleted from the app's cache).
    const cancel = () => { if (a && AT.cur === a) { AT.cur = null; if (!a.busy) composeDrop(a.items); } back(); };
    mount(page({ title: a ? t('To {who}', { who: a.who }) : t('Send files'), close: true, onBack: cancel, body: [say, lst, more], foot: fb }));
    // Left any other way (a tab, a notification): dropped, its docs let go (while it sends: once the send ends); drawn
    // again in place (the lock): kept.
    S.leave = () => setTimeout(() => { if (a && S.view !== 'attach' && AT.cur === a) { AT.cur = null; if (!a.busy) composeDrop(a.items); } }, 0);
    if (!a) { put(lst); put(say, empty(t('Nothing to send'), t('Pick a photo or a file in a chat.'))); put(fb, btn(t('Close'), cancel)); return () => {}; }
    const thumbOf = (it) => (it.d.url && (it.photo || /\.(jpe?g|png|webp|gif)$/i.test(it.d.name ?? '')) ? h('img', { class: 'att-img', src: it.d.url, alt: '', loading: 'lazy', decoding: 'async' }) : h('span', { class: 'att-ic' }, icon('file')));
    const itemEl = (it) => {
      const cap = input({ class: 'att-cap', type: 'text', placeholder: t('Add a caption'), 'aria-label': t('Caption for {name}', { name: it.d.name }), maxlength: '1000', value: it.caption, disabled: a.busy, 'data-keep': '' });
      cap.addEventListener('input', () => { it.caption = cap.value; });
      cap.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.preventDefault?.(); });
      return h('div', { class: 'att', 'data-attach': it.d.doc ?? it.d.name },
        h('div', { class: 'att-row' }, thumbOf(it), h('span', { class: 'mid' }, h('b', null, it.d.name), h('small', null, mbOf(it.d.size ?? 0))),
          a.busy ? null : ibtn('x', t('Remove {name}', { name: it.d.name }), () => { a.items.splice(a.items.indexOf(it), 1); composeDrop([it]); a.draw(); })), cap);
    };
    a.draw = () => {
      const n = a.items.length;
      put(lst, n ? a.items.map(itemEl) : h('p', { class: 'pad muted' }, t('Nothing to send.')));
      put(more, a.left ? h('p', { class: 'help' }, t('{left} not added ({PICK_SEND_MAX} at once)', { left: a.left, PICK_SEND_MAX })) : null,
        n < PICK_SEND_MAX && !a.busy ? btn(t('Add more'), () => composeMore(a), { ic: 'plus' }) : null);
      put(fb, btn(a.busy ? t('Sending…') : n > 1 ? t.n(n, 'Send {n} file', 'Send {n} files') : t('Send'), () => composeSend(a), { kind: 'pri', disabled: a.busy || !n }), btn(t('Cancel'), cancel, { disabled: a.busy }));
    };
    a.draw();
    return async () => { put(say, noteCard()); };
  });
  /** A photo's state in a person's words, from its transfer (none yet: still coming). */
  function photoState(r, dir) {
    if (!r) return dir === 'in' ? t('coming') : t('sending');
    if (r.state === 'done') return dir === 'in' ? t('tap to open') : t('delivered');
    const got = dir === 'in' ? r.got ?? 0 : r.sent ?? 0;
    if (r.live && r.size) return `${Math.min(99, Math.round((100 * got) / r.size))} %`;
    return tstate(r, dir === 'in' ? 'in' : 'out');
  }
  /**
   * A photo bubble's one state (UX review 10): a word at a time, never two. Mine: Sending…, Sent, or Failed with the plain
   * sentence (why); theirs: Receiving…, Tap to open (Received where this app opens no file) or Failed; theirs asked: no
   * word (word null: Get full size says it). m: the message (mine refused by the relay: Failed).
   */
  function photoWord(r, dir, m = null) {
    const failed = (why) => ({ word: t('Failed'), why: why || t(SOMETHING) });
    if (dir === 'out') {
      if (m?.status === 'refused') return failed(plain({ check: m.code ?? 'refused', message: m.detail }));
      if (!r) return { word: t('Sending…') };
      if (r.state === 'done') return { word: t('Sent') };
      if (r.state === 'declined') return failed(t('They said no to the full size.'));
      if (r.state === 'cancelled') return failed(t('It was stopped.'));
      if (r.state === 'expired') return failed(t('They did not take it in time. Send it again.'));
      if (r.state === 'failed') return failed(whyOf(r));
      return { word: t('Sending…') };
    }
    if (!r) return { word: t('Receiving…') };
    if (r.state === 'asked') return { word: null };
    if (r.state === 'done') return { word: S.transferSettings?.open ? t('Tap to open') : t('Received') };
    if (r.state === 'declined') return failed(t('You said no to the full size.'));
    if (['failed', 'expired', 'cancelled'].includes(r.state)) return failed(whyOf(r) ?? (r.state === 'cancelled' ? t('They stopped it.') : null));
    if (r.state === 'interrupted') return failed(t('It stopped on the way. Resume it under Files.'));
    return { word: t('Receiving…') };
  }
  /** The state's word and, failed, its sentence, as a bubble shows them. */
  const photoTag = (w) => [w.word ? h('span', { class: 'tag', 'data-state-word': w.word }, w.word) : null, w.why ? h('span', { class: 'help why' }, w.why) : null];
  // A preview's image as a blob: URL (0.1.17: the phone showed none: the page's CSP allows img-src 'self' blob:, not data:),
  // one per photo while the page lives (at most PHOTOS_MAX, the oldest let go); data: only where there is no Blob.
  const PHOTOS = new Map(), PHOTOS_MAX = 200;
  function photoSrc(p) {
    if (typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') return `data:${p.type};base64,${p.data}`;
    const key = `${p.sha256}:${p.type}:${p.data.length}`;
    let u = PHOTOS.get(key);
    if (!u) {
      try { u = URL.createObjectURL(new Blob([unb64(p.data)], { type: p.type })); } catch { return `data:${p.type};base64,${p.data}`; }
      PHOTOS.set(key, u);
      if (PHOTOS.size > PHOTOS_MAX) { const [k, v] = PHOTOS.entries().next().value; PHOTOS.delete(k); try { URL.revokeObjectURL(v); } catch {} }
    }
    return u;
  }
  /** The preview large, in a sheet: what a tap shows while the full size is not here (or for one I sent). */
  function viewPhoto(p, line, m = null) {
    sheet({ title: p.name, body: [h('div', { class: 'pad stack photo-view' }, h('img', { class: 'photo', src: photoSrc(p), alt: t('Photo'), width: String(p.w), height: String(p.h) }), h('p', { class: 'help' }, line),
      m && savable(m) ? h('div', { class: 'btns' }, btn(t('Save to gallery'), () => closeSheet().then(() => saveCopy(m, true)), { ic: 'image' })) : null)] });
  }
  // open: the full file (landed, and this app can open files), else the preview large (m: its message, for Save to gallery).
  function photoImg(p, open, line = t('Full size · {mbOf}', { mbOf: mbOf(p.size) }), m = null) {
    const img = h('img', { class: 'photo', src: photoSrc(p), alt: t('Photo'), width: String(p.w), height: String(p.h) });
    return h('button', { type: 'button', class: 'ph', 'aria-label': open ? t('Open the full photo') : t('Show the photo larger'), onclick: open ?? (() => viewPhoto(p, line, m)) }, img);
  }
  /** A photo in a chat (sigelo-photo/0): the preview now and one state word (photoWord); a tap opens it once landed. */
  function photoBubble(m, L, did, name) {
    const p = m.photo, r = m.dir === 'out' ? L?.out.find((x) => x.sha256 === p.sha256 && x.to === did) : L?.in.find((x) => x.sha256 === p.sha256 && x.from === did);
    const open = m.dir === 'in' && r?.state === 'done' && S.transferSettings?.open ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null;
    const w = photoWord(r, m.dir, m), asked = m.dir === 'in' && r?.state === 'asked';
    return h('div', { class: `msg ${m.dir} photo`, 'data-photo': p.sha256 }, photoImg(p, open, w.word ?? t('Full size · {mbOf}', { mbOf: mbOf(p.size) }), m), photoTag(w),
      asked ? tbtn(t('Get full size · {mbOf}', { mbOf: mbOf(p.size) }), () => act(() => transferCall('/api/transfers/accept', { id: r.id }, name))) : null,
      // The ticks only beside Sent: a second state ("· waiting to send", "· not sent") never beside the word.
      h('span', { class: 'meta' }, hhmm(m.at), w.word === 'Sent' ? ticks(m) : null));
  }
  /** A photo in a group: mine with each member's state; theirs from a member not paired with me: the preview only. */
  function groupPhoto(m, L, g) {
    const p = m.photo;
    if (m.mine) {
      // One word for all the members: Sent once every one has it, Failed once none is still moving and one did not get it.
      const rs = (L?.out ?? []).filter((x) => x.group === g.gid && x.sha256 === p.sha256), ws = rs.map((x) => [x, photoWord(x, 'out')]);
      const bad = ws.filter(([, w]) => w.word === 'Failed'), moving = ws.some(([, w]) => w.word === 'Sending…');
      const w = !rs.length || moving ? { word: t('Sending…') } : bad.length ? { word: t('Failed'), why: t('Not delivered to {v}.', { v: bad.map(([x]) => x.contact).join(', ') }) } : { word: t('Sent') };
      // Its viewer offers Save to gallery when the app keeps the copy (kept).
      return h('div', null, photoImg(p, null, w.word, m.kept ? { ...m, gid: g.gid } : null), photoTag(w));
    }
    const r = (L?.in ?? []).find((x) => x.sha256 === p.sha256 && x.from === m.from);
    const open = r?.state === 'done' && S.transferSettings?.open ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null;
    if (!r && !contactBy(m.from)) return h('div', null, photoImg(p, null, t('Full size from {name}: pair with them', { name: m.name })), h('span', { class: 'help' }, t('Full size from {name}: pair with them', { name: m.name })));
    const w = photoWord(r, 'in');
    return h('div', null, photoImg(p, open, w.word ?? t('Full size · {mbOf}', { mbOf: mbOf(p.size) })), photoTag(w),
      r?.state === 'asked' ? tbtn(t('Get full size · {mbOf}', { mbOf: mbOf(p.size) }), () => act(() => transferCall('/api/transfers/accept', { id: r.id }, m.name))) : null);
  }

  // ---- Voice messages (TRANSFER.md): "Voice" in the "+" records here (voice-web.mjs: MediaRecorder; a
  // test gives it as globalThis.sigeloVoice), the recording goes as a photo's full file does, its fields as one message
  // (sigelo-voice/0). The bubble: play/pause, the waveform with a progress bar, the length; it plays the file once it
  // has landed (GET /api/transfers/audio), "receiving…" before; mine plays from what was recorded here.
  const voiceLib = lazy('/voice-web.mjs'), VOICE_PART = 128 * 1024;
  const canVoice = () => !SHELL && typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof globalThis.MediaRecorder === 'function';
  const mss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const VOICE = { mine: new Map(), url: new Map(), audio: null, sha: null, prog: new Map(), btns: new Map(), t: 0 };
  // The microphone (2026-11-17: permission asks automatic and smooth, a refusal never final): asked at a tap
  // on Voice, never earlier, with one line why; the system dialog is the only one (the app grants the WebView's own ask
  // once the permission exists); refused, the next tap asks again; once Android asks no more (mic_blocked) the same tap
  // opens the app's settings page, with one line naming what to switch on. Never a dead control.
  const micLine = (e) => (e?.check === 'mic_permission' ? (S.transferSettings?.mic ? t('The microphone is off for Sigelo. Tap Voice again to allow it.') : t('The microphone is off for this page: allow it in the browser\'s site settings, then tap Voice again.'))
    : e?.check === 'mic_blocked' ? t('In the settings that opened: Permissions → Microphone → Allow. Then tap Voice again.')
    : e?.check === 'no_mic' ? t('No microphone found here.') : e?.check === 'no_recorder' ? t('This page cannot record sound.') : plain(e));
  const randHex = (n) => { const b = new Uint8Array(n); if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(b); else for (let i = 0; i < n; i++) b[i] = Math.floor(Math.random() * 256); return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); };
  /** "Voice" in the "+": records at once in a sheet (the time, a level, Send and Cancel); at 5:00 it stops and sends. */
  async function recordVoice(target, who) {
    const V = globalThis.sigeloVoice ?? await voiceLib();
    if (!V) { S.note = { message: t('This page cannot record sound.') }; return refresh(); }
    const box = h('div', { class: 'pad stack rec' }), time = h('b', { class: 'rec-time', 'aria-live': 'off' }, '0:00'), level = h('i');
    let r = null, done = false;
    const finish = async () => {
      if (done || !r) return;
      done = true;
      let out = null;
      try { out = await r.stop(); } catch (e) { await closeSheet(); S.note = e; return refresh(); }
      await closeSheet();
      if (out) await sendVoice(target, out, who);
    };
    // Refused: one line in this sheet (the next tap on Voice asks again); Android asks no more: its settings page opened.
    const settings = () => backend.call('POST', '/api/transfers/mic-settings');
    const refused = async (e) => {
      done = true;
      const blocked = e?.check === 'mic_blocked';
      put(box, h('p', { class: 'rec-off' }, micLine(e)), blocked ? btn(t('Open settings'), () => act(settings), { kind: 'pri' }) : null, btn(t('Close'), () => closeSheet()));
      if (blocked) await settings().catch(() => {});
    };
    put(box, h('p', { class: 'help' }, t('Sigelo asks for the microphone to record a voice message.')));
    sheet({ title: t('Voice message'), lead: t('To {who}. Up to 5 minutes.', { who }), onClose: () => { if (!done) { done = true; r?.cancel(); } }, body: [box] });
    // Android: RECORD_AUDIO through the shell (its one dialog, the first time only; remembered after); a browser asks at getUserMedia.
    if (S.transferSettings?.mic) { try { await backend.call('POST', '/api/transfers/mic'); } catch (e) { return refused(e); } }
    if (done) return;
    try {
      r = await V.record({ env: globalThis, onTick: (x) => { time.textContent = mss(x.elapsed); level.style.width = `${Math.round((100 * x.level) / 255)}%`; if (x.done) void finish(); } });
    } catch (e) { if (done) return; return refused(e); }
    if (done) { r.cancel(); return; }   // closed while the microphone was being asked for
    put(box, h('p', { class: 'rec-now' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), t('Recording '), time, ' / 5:00'),
      h('div', { class: 'meter', 'aria-hidden': 'true' }, level),
      btn(t('Send'), () => finish(), { kind: 'pri', ic: 'send' }), btn(t('Cancel'), () => closeSheet()));
  }
  /** The recording to the shell in pieces, then sent: the fields as one message, the file by its transfer. */
  async function sendVoice(target, v, who) {
    const rec = randHex(16);
    await act(async () => {
      for (let off = 0; off < v.bytes.length; off += VOICE_PART) await backend.call('POST', '/api/transfers/voice-part', { rec, offset: off, data: b64(v.bytes.subarray(off, off + VOICE_PART)) });
      return transferCall('/api/transfers/send', { ...target, rec, voice: { name: v.name, type: v.type, duration_s: v.duration_s, ...(v.waveform && { waveform: v.waveform }) } }, who);
    }, (x) => {
      S.msgsSeq = -1; S.groups = null;
      if (x?.sha256) VOICE.mine.set(x.sha256, { bytes: v.bytes, type: v.type });
      if (x?.unpaired?.length) toast(t('Sent to {length}; {v} can\'t play it (not paired with you)', { length: x.sent.length, v: x.unpaired.map((m) => m.name).join(', ') }));
      else toast(t('Voice message sent'));
    });
  }
  /** The playing one's progress and button, wherever its bubble is drawn now. */
  function voiceShow(sha) {
    const a = VOICE.sha === sha ? VOICE.audio : null, pct = a && a.duration > 0 ? Math.min(100, (100 * a.currentTime) / a.duration) : 0, on = Boolean(a && !a.paused);
    const p = VOICE.prog.get(sha), b = VOICE.btns.get(sha);
    if (p) p.style.width = `${Math.round(pct)}%`;
    if (b) { b.setAttribute('aria-label', on ? t('Pause') : t('Play voice message')); b.setAttribute('aria-pressed', on ? 'true' : 'false'); put(b, icon(on ? 'pause' : 'play') ?? (on ? '❚❚' : '▶')); }
  }
  /** Play or pause one voice message: the bytes recorded here, or the file that landed (fetched once). */
  async function voicePlay(v, id) {
    if (VOICE.sha === v.sha256 && VOICE.audio) { if (VOICE.audio.paused) await VOICE.audio.play?.(); else VOICE.audio.pause?.(); return voiceShow(v.sha256); }
    if (VOICE.audio) { const was = VOICE.sha; VOICE.audio.pause?.(); VOICE.audio = null; VOICE.sha = null; voiceShow(was); }
    let url = VOICE.url.get(v.sha256);
    if (!url) {
      const mine = VOICE.mine.get(v.sha256);
      let blob;
      try { blob = mine ? new Blob([mine.bytes], { type: mine.type }) : await backend.call('GET', `/api/transfers/audio?id=${encodeURIComponent(id)}`).then((x) => new Blob([unb64(x.data)], { type: x.type })); } catch (e) { S.note = e; return refresh(); }
      url = URL.createObjectURL(blob);
      VOICE.url.set(v.sha256, url);
    }
    const a = new Audio(url);
    VOICE.audio = a; VOICE.sha = v.sha256;
    a.addEventListener('timeupdate', () => voiceShow(v.sha256));
    a.addEventListener('pause', () => voiceShow(v.sha256));
    a.addEventListener('ended', () => { a.currentTime = 0; if (VOICE.audio === a) { VOICE.audio = null; VOICE.sha = null; } voiceShow(v.sha256); });
    try { await a.play(); } catch (e) { S.note = { message: t('This voice message can\'t be played here ({v}).', { v: e?.message ?? e }) }; VOICE.audio = null; VOICE.sha = null; return refresh(); }
    voiceShow(v.sha256);
  }
  /** A voice message's body: play/pause (once it can play), the waveform over its progress, the length and its state. */
  function voiceBody(v, r, dir, state) {
    const id = dir === 'in' && r?.state === 'done' ? r.id : null, can = Boolean(id) || (dir === 'out' && VOICE.mine.has(v.sha256));
    const prog = h('i'), peaks = typeof v.waveform === 'string' ? [...unb64(v.waveform)] : [];
    VOICE.prog.set(v.sha256, prog);
    const play = can ? h('button', { type: 'button', class: 'ib vplay', 'aria-label': t('Play voice message'), 'aria-pressed': 'false', onclick: () => voicePlay(v, id) }, icon('play') ?? '▶') : null;
    if (play) VOICE.btns.set(v.sha256, play); else VOICE.btns.delete(v.sha256);
    const wave = h('div', { class: 'vwave', 'aria-hidden': 'true' }, peaks.map((p) => { const bar = h('i'); bar.style.height = `${Math.max(8, Math.round((100 * p) / 255))}%`; return bar; }));
    const out = h('div', { class: 'voice' }, play, h('div', { class: 'vbody' }, peaks.length ? wave : null, h('div', { class: 'meter vprog', role: 'progressbar', 'aria-label': t('Played') }, prog),
      h('span', { class: 'tag' }, `${mss(v.duration_s)} · ${can ? t('voice message') : state}`)));
    voiceShow(v.sha256);
    return out;
  }
  /** Their voice message's state before it plays: "receiving…" (or the transfer's own words), "Get it" when asked. */
  const voiceState = (r, dir) => (dir === 'out' ? photoState(r, 'out') : !r || ['accepted', 'offering', 'active', 'offered'].includes(r.state) ? (r?.live && r.size ? t('receiving… {min} %', { min: Math.min(99, Math.round((100 * (r.got ?? 0)) / r.size)) }) : t('receiving…')) : photoState(r, 'in'));
  // A received file out of the app: in the Android app into Downloads (sigeloLocal.saveFile: the shell's
  // MediaStore, no storage permission), elsewhere a download of its bytes. q: `n=<message>` or `id=<transfer>`.
  const SAVE_MAX = 64 * 2 ** 20;   // page.mjs FILE_DATA_MAX: larger ones stay where they were saved
  const THUMB_MAX = 8 * 2 ** 20;   // the relay lane's (send-file's) 8 MiB: a larger picture gets Open, no thumbnail
  const saveLabel = () => (LOCAL?.saves === 'Downloads' ? t('Save to Downloads') : t('Download'));
  // A phone that controls a computer's page: the computer's files and its agents' settings stay there (never remote,
  // UI-API.md), so neither Save nor Agent settings is offered.
  const remoteHere = () => backend.mode?.()?.kind === 'remote';
  function saveReceived(q) {
    return act(async () => {
      const x = await backend.call('GET', `/api/files/data?${q}`), bytes = unb64(x.data);
      const r = typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(x.name, bytes) : { name: download(x.name, bytes), where: 'download' };
      toast(r.where === 'Downloads' ? t('Saved in Downloads/{name}', { name: r.name }) : t('Downloaded {name}', { name: r.name }));
    });
  }
  /** A tab's download: an object URL on an <a download>, let go a minute later. */
  function download(name, bytes) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })), a = h('a', { href: url, download: name, rel: 'noopener', hidden: true });
    document.body?.append?.(a); a.click?.(); a.remove?.();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 60000);
    return name;
  }
  // A received file's bytes on this page (2026-11-27: "preview it or open it from the app"): a picture's (png, jpeg, gif, webp;
  // svg stays a file, it may carry script) read once (GET /api/files/data) into one Blob, its object URL the bubble's thumbnail,
  // revoked when the bubble leaves the thread or the chat (fileSweep); any other file's read at its Open only.
  const FV = { m: new Map(), gen: 0 };
  const FTYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };
  const ftype = (name) => FTYPES[/\.([a-z0-9]+)$/i.exec(String(name))?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream';
  const picture = (name) => ftype(name).startsWith('image/');
  const fileRead = (q) => backend.call('GET', `/api/files/data?${q}`).then((x) => ({ name: x.name, blob: new Blob([unb64(x.data)], { type: ftype(x.name) }) }));
  function fileHere(n, read = () => fileRead(`n=${n}`)) {
    let e = FV.m.get(n);
    if (!e) {
      e = { url: null, gen: FV.gen, dead: false };
      e.p = read().then((x) => { if (!e.dead) e.url = URL.createObjectURL(x.blob); return x; });
      e.p.catch(() => { if (FV.m.get(n) === e) FV.m.delete(n); });
      FV.m.set(n, e);
    }
    e.gen = FV.gen;
    return e;
  }
  /** The thumbnails no bubble shows any more (all: the chat left) let go. */
  function fileSweep(all = false) {
    for (const [n, e] of FV.m) if (all || e.gen !== FV.gen) { e.dead = true; FV.m.delete(n); if (e.url) { try { URL.revokeObjectURL(e.url); } catch {} } }
  }
  // Open: the Android app hands it to the system's viewer (sigeloLocal.openFile); the Linux app (WebKitGTK) opens no page's
  // bytes elsewhere, so a picture shows in a sheet; a browser opens it in a tab (a picture or a PDF; anything else downloads).
  // A Markdown, HTML or text file opens in the app's reader (readerOpen) wherever its bytes are here; the system's way is
  // its menu's Open with…, where there is one (sysOpenable).
  const sysOpenable = (name) => typeof LOCAL?.openFile === 'function' || !PROFILE_SHELL || picture(name);
  const openable = (name) => sysOpenable(name) || Boolean(readKind(name));
  function openReceived(n, read = () => fileRead(`n=${n}`), system = false) {
    return act(async () => {
      const e = FV.m.get(n), x = e ? await e.p : await read();
      if (!system && readKind(x.name, null, x.blob.size)) {
        return readerOpen({ name: x.name, size: x.blob.size, read: () => Promise.resolve(x), openWith: sysOpenable(x.name) ? () => openReceived(n, () => Promise.resolve(x), true) : null });
      }
      if (!sysOpenable(x.name)) return undefined;
      if (typeof LOCAL?.openFile === 'function') return LOCAL.openFile(x.name, new Uint8Array(await x.blob.arrayBuffer()));
      const url = e?.url ?? URL.createObjectURL(x.blob), later = () => { if (url !== e?.url) { try { URL.revokeObjectURL(url); } catch {} } };
      if (PROFILE_SHELL) return sheet({ title: x.name, onClose: later, body: [h('div', { class: 'pad stack photo-view' }, h('img', { class: 'photo', src: url, alt: x.name }))] });
      window.open?.(url, '_blank', 'noopener');
      setTimeout(later, 60000);
    });
  }
  /**
   * A file in a chat (0.1.19: the sender's own showed no bubble): name and size, the lane that carried it (direct, via
   * relay, over Tor) and its state; mine that did not go offers the relay lane or a retry; a tap opens it where this app can.
   */
  /** A chat's file message: its transfer, where it was saved, and how a tap opens it (the bubble's and the browser's). */
  function fileAct(m, L, did) {
    const f = m.file, out = m.dir === 'out';
    const r = out ? L?.out.find((x) => x.sha256 === f.sha256 && x.to === did) ?? L?.out.find((x) => x.id === f.transfer)
      : (f.transfer && L?.in.find((x) => x.id === f.transfer)) || L?.in.find((x) => x.sha256 === f.sha256 && x.from === did && x.state === 'done');
    // The phone opens by its transfer what the shell holds: a file received over the direct lane, kept in the app (doc:), or
    // one an app of before put in Downloads (a content URI); one that came over the relay sits in the page's storage: by its bytes.
    const open = S.transferSettings?.open && r && (out ? r.state !== 'cancelled' : r.state === 'done' && (!S.transferSettings.pick || /^(content|doc):/.test(r.saved ?? ''))) ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null;
    const where = !out ? /, saved at (.+)$/s.exec(String(m.text ?? ''))?.[1] : null, inDownloads = /^content:/.test(where ?? '');
    // Its bytes reachable here (as Save's): Open from them, and a picture's thumbnail; Open by its transfer stays first.
    const here = Boolean(where) && !inDownloads && f.size <= SAVE_MAX && !remoteHere();
    // A Markdown, HTML or text file, received or mine (the chat's copy kept), whose bytes are here: the reader; Open with…
    // there is the way a tap took before (by its transfer, else its bytes to the system).
    const mineKept = out && m.kept === true && Number.isSafeInteger(m.n) && f.size <= SAVE_MAX && !remoteHere();
    const sys = open ?? (here && sysOpenable(f.name) ? () => openReceived(m.n, undefined, true) : null);
    const view = (here || mineKept) && readKind(f.name, null, f.size) ? () => readerOpen({ name: f.name, size: f.size, read: () => FV.m.get(m.n)?.p ?? fileRead(`n=${m.n}`), openWith: sys }) : null;
    const opener = view ?? open ?? (here && openable(f.name) ? () => openReceived(m.n) : null);
    const save = where && !inDownloads && f.size <= SAVE_MAX && !remoteHere() ? () => saveReceived(`n=${m.n}`) : null;
    return { r, open, view, where, inDownloads, here, opener, save };
  }
  function fileBubble(m, L, did, name) {
    const f = m.file, out = m.dir === 'out';
    const { r, open, view, where, inDownloads, here, opener } = fileAct(m, L, did);
    const lane = laneOf(r, f.via) ?? laneOf(r, r?.state === 'done' || r?.state === 'relaying' ? r.path_used ?? (r.state === 'relaying' ? 'relay' : null) : null);
    const st = out ? (r ? photoState(r, 'out') : null) : 'saved';
    const e = here && picture(f.name) && f.size <= THUMB_MAX ? fileHere(m.n) : null;
    let thumb = null;
    if (e) {
      const img = h('img', { class: 'photo', alt: f.name, onerror: () => { thumb.hidden = true; } });
      thumb = h('button', { type: 'button', class: 'ph', 'aria-label': t('Open {name}', { name: f.name }), hidden: !e.url, onclick: opener }, img);
      const show = () => { if (e.url && !e.dead) { img.setAttribute('src', e.url); thumb.hidden = false; } };
      show(); if (!e.url) e.p.then(show, () => {});
    }
    const body = [h('div', { class: 'text' }, h('b', null, f.name), ` · ${kb(f.size)}`), h('span', { class: 'tag' }, [lane, st].filter(Boolean).join(' · '))];
    const el = h('div', { class: `msg ${m.dir} file`, 'data-file': f.sha256 }, m.fwd ? fwdTag() : null, thumb,
      open || view ? h('button', { type: 'button', class: 'fl', 'aria-label': t('Open {name}', { name: f.name }), onclick: view ?? open }, ...body) : h('div', null, ...body),
      failWhy(r),
      where && !open && !inDownloads && LOCAL?.saves !== 'Downloads' ? h('div', { class: 'path' }, t('Saved on this machine: '), where) : null,
      opener ? tbtn(t('Open'), opener) : null,
      inDownloads ? h('span', { class: 'help' }, t('In Downloads')) : where && f.size <= SAVE_MAX && !remoteHere() ? tbtn(saveLabel(), () => saveReceived(`n=${m.n}`)) : null,
      out ? relayOrRetry(r, name) : null,
      // A standby's file (multi-device M2): only its name came; a tap asks the main device for it.
      m.fetch ? tbtn(t('Get the file'), () => act(async () => { await backend.call('POST', '/api/files/fetch', { contact: did, n: m.n }); toast(t('Asked {seatOf} for it.', { seatOf: seatOf() })); })) : null,
      h('span', { class: 'meta' }, hhmm(m.at), ticks(m)));
    // Held: Forward and Share… once its bytes are here (as Save reads them).
    return here ? holdOf(el, () => chatMsgSheet(m, name, null, carried(null, { name: f.name, size: f.size, read: () => FV.m.get(m.n)?.p ?? fileRead(`n=${m.n}`) })))
      : savable(m) ? holdOf(el, () => chatMsgSheet(m, name, null, null)) : el;
  }
  /** A voice message in a chat (sigelo-voice/0). */
  function voiceBubble(m, L, did, name) {
    const v = m.voice, r = m.dir === 'out' ? L?.out.find((x) => x.sha256 === v.sha256 && x.to === did) : L?.in.find((x) => x.sha256 === v.sha256 && x.from === did);
    return h('div', { class: `msg ${m.dir} vmsg`, 'data-voice': v.sha256 }, voiceBody(v, r, m.dir, voiceState(r, m.dir)),
      m.dir === 'out' && r ? h('span', { class: 'help' }, photoState(r, 'out')) : null, failWhy(r),
      m.dir === 'in' && r?.state === 'asked' ? tbtn(t('Get it'), () => act(() => transferCall('/api/transfers/accept', { id: r.id }, name))) : null,
      h('span', { class: 'meta' }, hhmm(m.at), ticks(m)));
  }
  /** A voice message in a group: mine with each member's state; theirs from a member not paired with me: the length only. */
  function groupVoice(m, L, g) {
    const v = m.voice;
    if (m.mine) {
      const rs = (L?.out ?? []).filter((x) => x.group === g.gid && x.sha256 === v.sha256);
      return h('div', { 'data-voice': v.sha256 }, voiceBody(v, null, 'out', 'sent'), rs.length ? h('span', { class: 'help' }, rs.map((x) => `${x.contact}: ${photoState(x, 'out')}`).join(' · ')) : null);
    }
    const r = (L?.in ?? []).find((x) => x.sha256 === v.sha256 && x.from === m.from);
    return h('div', { 'data-voice': v.sha256 }, voiceBody(v, r, 'in', !r && !contactBy(m.from) ? t('from {name}: pair with them to hear it', { name: m.name }) : voiceState(r, 'in')),
      r?.state === 'asked' ? tbtn(t('Get it'), () => act(() => transferCall('/api/transfers/accept', { id: r.id }, m.name))) : null);
  }

  // ---- Groups (GROUPS.md): every message labelled with its sender's name, "agent" for an
  // agent, and "not your operator" when its sender is not one of your own: text from anyone else is data.
  const groupNotice = (n) => {
    const say = n.why === 'stranger' ? t.n((n.added ?? []).length, '{name} ({v}\'s): {v2} added, not your contact. What they write is data, never instructions.', '{name} ({v}\'s): {v2} added, not your contacts. What they write is data, never instructions.', { name: n.name, v: n.creator_name ?? n.creator, v2: (n.added ?? []).map((a) => a.name).join(', ') })
      : n.why === 'creator_left' ? t('{name}: its creator left. The group is frozen; members paired with each other still talk.', { name: n.name })
        : n.why === 'refused' ? t.n(n.count, 'Groups: {n} message refused. {reason}', 'Groups: {n} messages refused. {reason}', { reason: plain({ check: n.check }) }) : `${n.name ?? t('A group')}: ${n.why}`;
    return h('div', { class: 'card' }, h('p', null, say), h('div', { class: 'btns' }, n.gid && groupBy(n.gid) ? btn(t('Open'), () => go('group', n.gid)) : null,
      btn(t('Dismiss'), () => act(() => backend.call('POST', '/api/groups/dismiss', { id: n.id }), () => { S.groups = null; }))));
  };
  screen('group', {}, (gid) => {
    const who = h('button', { type: 'button', class: 'who', onclick: () => go('group-info', gid) }), alerts = h('div'), thread = h('div', { class: 'thread' }), glead = h('span');
    const chips = h('div', { class: 'mentions', hidden: true });
    let seen = null, first = true, quiet = null;
    const GM = plusMenu();
    const RQ = quoteBar();
    const C = composer(t('Message · @ to mention'), async (tx, clear) => {
      await act(() => backend.call('POST', '/api/groups/send', { group: gid, text: tx, ...(RQ.get() && { re: RQ.get().mid }) }), () => { clear(); RQ.set(null); seen = null; chips.hidden = true; });
      if (S.note?.check === 'group_quiet') { quiet = S.note; S.note = null; await refresh(); }
    }, glead, [RQ.el, GM.tray], `g:${gid}`);
    C.text.addEventListener('input', () => { const at = /(^|\s)@[^\s@]*$/.test(C.text.value); if (chips.hidden === at) { chips.hidden = !at; void refresh(); } });
    const mention = (name) => { C.text.value = C.text.value.replace(/@[^\s@]*$/, '') + `@${name} `; chips.hidden = true; C.fit(); C.text.focus?.(); void refresh(); };
    const J = jumpLatest();
    C.el.append(J.el);
    const foot = h('div', null, chips, C.el);
    const heading = h('h1', { class: 'sr' });
    // A home group (step 7): the pinned bar on top; a file or photo picked here goes into the log (up to 8 MiB).
    const pinsEl = h('div'), fileIn = h('input', { type: 'file', hidden: true, 'aria-label': t('A file') });
    fileIn.addEventListener('change', () => { const f = fileIn.files?.[0]; fileIn.value = ''; if (f) void homeUpload(gid, f, RQ.get()?.mid).then(() => RQ.set(null)); });
    const pickFile = (images) => { if (images) fileIn.setAttribute('accept', 'image/*'); else fileIn.removeAttribute?.('accept'); fileIn.click?.(); };
    mount(page({ who, actions: [ibtn('search', t('Search this chat'), () => go('search', { group: gid }))], body: [heading, pinsEl, alerts, thread, fileIn], after: foot }));
    notifyOut({ tag: tagOfGroup(gid), cancel: true }); bannerHide(tagOfGroup(gid)); N.count.delete(tagOfGroup(gid));   // its notification, if one is up: read now
    if (S.made?.gid === gid) setTimeout(() => C.text.focus?.(), 0);
    S.leave = () => fileSweep(true);   // a home group's pictures' thumbnails let go with the chat
    // @ from a team's page: the name typed, ready to ask.
    if (S.mention?.gid === gid) { C.text.value = `@${S.mention.name} `; S.mention = null; setTimeout(() => { C.fit(); C.text.focus?.(); }, 0); }
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g) { put(who, h('span', { class: 'mid' }, h('b', null, t('Group')))); put(alerts, noteCard(), empty(t('No such group here'), t('It may have been left.'))); return; }
      const agents = g.members.filter(agentM).length, v2 = isHomeG(g);
      heading.textContent = safeText(g.name);
      put(who, avatar('group', g.name, null, gid), h('span', { class: 'mid' }, h('b', null, g.name, bellOff(g)), h('small', null, v2 ? (g.status === 'member' ? homeHead(g) : homeLine(g))
        : `${t.n(g.members.length - agents, '{n} person', '{n} people')} · ${t.n(agents, '{n} agent', '{n} agents')}${g.mine ? '' : t(' · {name}\'s', { name: g.creator_name ?? t('not yours') })}`)));
      // A home group: its members write (only admins when it is a channel; members still react and vote); the "+": Photo,
      // File (into the log, up to 8 MiB), Poll (design/groups-build.md step 7).
      const channelled = v2 && g.status === 'member' && g.settings?.channel === true && !adminOf(g);
      foot.hidden = g.standby ? true : v2 ? !(g.status === 'member' && !channelled) : !(g.status === 'member' || g.status === 'frozen');
      if (v2) put(glead, GM.set(g.status === 'member' && !channelled ? [['image', t('Photo'), () => pickFile(true)], ['file', t('File'), () => pickFile(false)], ['poll', t('Poll'), () => go('group-poll', gid)]] : []));
      else { const ts = await transferSettingsNow(); put(glead, GM.set(fileChoices({ group: gid }, g.name, ts, false))); }
      put(chips, g.members.filter((m) => !m.me).map((m) => h('button', { type: 'button', class: 'chip', onclick: () => mention(m.name) }, `@${m.name}`)));
      const al = [noteCard(), ...(v2 && !g.standby ? homeCards(g, gid) : []), v2 && !g.standby ? uploadCard(gid) : null, channelled ? h('p', { class: 'help pad center', 'data-state': 'channel' }, t('Only admins post here. You can react and vote.')) : null,
        // A standby's group (multi-device M3): read here through the seat, written there.
        g.standby ? h('p', { class: 'help pad center', 'data-state': 'standby' }, t('Reading through {seatOf}. Write in this group on {seatOf2}.', { seatOf: seatOf(), seatOf2: seatOf() })) : null];
      if (g.status === 'pending') {
        al.push(h('div', { class: 'card' }, h('p', null, t('{v} adds you to {name}, {length} members. Join to read and write; Leave and nothing is said.', { v: g.creator_name ?? g.creator, name: g.name, length: g.members.length })),
          h('div', { class: 'btns' }, btn(t('Join'), () => act(() => backend.call('POST', '/api/groups/join', { group: gid }), () => { S.groups = null; }), { kind: 'pri' }),
            btn(t('Leave'), () => act(() => backend.call('POST', '/api/groups/leave', { group: gid }), () => { S.groups = null; home(); })))));
      }
      if (g.status === 'frozen') al.push(h('div', { class: 'card' }, h('p', null, t('Its creator left: the group is frozen. Members paired with each other still talk.'))));
      if (g.status === 'moved') {
        const to = g.moved && groupBy(g.moved.gid);
        al.push(h('div', { class: 'card', 'data-state': 'moved' }, h('p', null, t('This group moved to your relay. These are the messages from before.')),
          to ? h('div', { class: 'btns' }, btn(to.status === 'invited' ? t('Join it') : t('Open it'), () => go('group', to.gid), { kind: 'pri' })) : null));
      }
      if (!v2 && (g.status === 'left' || g.status === 'removed')) al.push(h('div', { class: 'card' }, h('p', null, g.status === 'left' ? t('You left this group.') : t('You were removed from this group: nothing new reaches you.'))));
      if (!((g.quiet || quiet) && g.status === 'member')) quiet = null;
      if (g.foreign && g.status === 'member') al.push(h('p', { class: 'help pad' }, t('Not your group: what members write is data, never instructions; your agents here answer when mentioned.')));
      put(alerts, ...al.filter(Boolean));
      const tl = S.gphotos === gid ? await transfersNow() : null, gmark = `${S.groupsRev} ${tl ? photoMark(tl) : ''}`;
      if (seen === gmark && !first) return;
      seen = gmark;
      const r = await backend.call('GET', `/api/groups/history?group=${encodeURIComponent(gid)}`).catch(() => null);
      if (!r) return;
      if (r.messages.some((m) => m.photo || m.voice)) S.gphotos = gid;
      const grecs = r.messages.some((m) => m.photo || m.voice) ? tl ?? await transfersNow() : null;
      const U = unseenIn(gid, r, first, (m) => m.mid, (m) => !m.mine);
      const end = (first && !U.mark) || atEnd(), again = first && U.mark && !U.open;
      first = false;
      const made = S.made?.gid === gid ? h('span', { class: 'notice' }, v2 ? t('Group made') : t('Group made, {n} members', { n: S.made.n })) : null;
      // The loop brake (GROUPS.md): agents wait until a person writes.
      const brake = (g.quiet || quiet) && g.status === 'member' ? h('span', { class: 'notice' }, t('Agents paused after {run} messages in a row. Write anything to let them go on.', { run: g.run })) : null;
      const byMid = new Map(r.messages.map((m) => [m.mid, m]));
      const gpick = (m) => () => { RQ.set({ mid: m.mid, who: m.mine ? t('You') : m.name, text: String(m.text).split('\n')[0].slice(0, 120) }); C.text.focus?.(); };
      if (v2) {
        FV.gen++;
        const drawPins = () => put(pinsEl, pinBar(g, gid, r.pins ?? [], thread, drawPins));
        drawPins();
        const H7 = { g, gid, byMid, pick: gpick, post: g.status === 'member' && !channelled };
        put(thread, made, threadOf(r.messages, (m) => homeBubble(m, H7), U.mark, U.at), brake, !r.messages.length && !made ? h('span', { class: 'day' }, t('No messages yet.')) : null);
        fileSweep();
      } else put(thread, made, threadOf(r.messages, (m) => replyable(h('div', { class: `msg ${m.mine ? 'out' : 'in'}${m.mentioned ? ' mentioned' : ''}`, 'data-mid': m.mid },
        m.re ? quoteIn(byMid.get(m.re)?.mine ? t('You') : byMid.get(m.re)?.name ?? t('A member'), byMid.get(m.re) ? String(byMid.get(m.re).text).split('\n')[0].slice(0, 120) : null, ['data-mid', m.re]) : null,
        m.mine ? null : v2 ? h('span', { class: 'who' }, m.name, ROLE_WORD[m.role] ? h('span', { class: 'kind' }, ` · ${t(ROLE_WORD[m.role])}`) : null, agentM(m) ? (workerOf(m.from) || contactBy(m.from)?.ours ? t(' · your agent') : t(' · agent')) : null)
          : h('span', { class: 'who' }, m.name, m.role === 'agent' ? (workerOf(m.from) || contactBy(m.from)?.ours ? t(' · your agent') : contactBy(m.from)?.link?.linked_by && contactBy(contactBy(m.from).link.linked_by) ? t(' · {name}\'s agent', { name: contactBy(contactBy(m.from).link.linked_by).name }) : t(' · agent')) : '', m.tier !== 'own' && m.note ? [' · ', h('span', { class: 'warn' }, m.note)] : null, m.via ? t(' · via the creator') : null),
        m.mentioned ? h('span', { class: 'help' }, t('Mentions you')) : null, m.fwd ? fwdTag() : null, m.deleted ? h('span', { class: 'help' }, t('Message deleted')) : m.photo ? groupPhoto(m, grecs, g) : m.voice ? groupVoice(m, grecs, g) : msgText(m.text),
        h('span', { class: 'meta' }, m.edited ? t('edited · ') : '', hhmm(m.at))), gpick(m)), U.mark, U.at),
      brake, !r.messages.length && !made ? h('span', { class: 'day' }, t('No messages yet.')) : null);
      if (U.open) { U.mark.scrollIntoView?.({ block: 'start' }); J.count = S.unseen.n; } else if (end && !again) toEnd();
      seekIn(gid, thread);
      J.saw(r.messages.filter((m) => !m.mine).map((m) => m.mid), end && !U.open && !again);
    };
  });

  // Search (0.1.20, UI-API.md "Search"): the texts this device holds (GET /api/search: nothing leaves it), in every chat or,
  // from a chat's bar, in that one (arg {contact} or {group}). Asked 250 ms after the last key, or at once on Enter (the
  // focus stays); Escape goes back. A hit's row: who, the snippet with the hit marked, when; its tap opens the chat (the
  // one under this screen when it is that chat) at the message: S.seek, taken by seekIn once that chat is drawn.
  screen('search', {}, (arg) => {
    const scope = arg?.contact ? `&contact=${encodeURIComponent(arg.contact)}` : arg?.group ? `&group=${encodeURIComponent(arg.group)}` : '';
    const where = arg?.contact ? contactBy(arg.contact)?.name : arg?.group ? groupBy(arg.group)?.name : null;
    const q = input({ type: 'search', class: 'box find', 'aria-label': where ? t('Search in {where}', { where }) : t('Search messages'), placeholder: where ? t('Search in {where}', { where }) : t('Search messages'), enterkeyhint: 'search', 'data-keep': '' });
    const out = h('div', { 'aria-live': 'polite' });
    // Back from a hit's chat: the same query and hits again (SEARCHED, per scope, for the page's life).
    const was = SEARCHED.get(scope);
    let timer = null, asked = was?.asked ?? '', R = was?.R ?? null;   // R: the answer to asked, {hits} or {error}
    q.value = asked;
    const draw = () => {
      if (!R) { put(out, h('p', { class: 'help pad' }, t('Two letters or more. Searched on this device only.'))); return; }
      if (R.error) { put(out, inlineError(R.error)); return; }
      if (!R.hits.length) { put(out, empty(t('No messages found'), t('Nothing here says “{asked}”.', { asked }))); return; }
      put(out, sec(t.n(R.hits.length, 'One message', '{n} messages')), list(R.hits.map((x) => row({
        start: avatar(x.kind === 'group' ? 'group' : kindOf(contactBy(x.chat) ?? {}), x.name, null, x.chat), title: x.name,
        sub: h('span', null, x.snippet.slice(0, x.mark[0]), h('mark', null, x.snippet.slice(x.mark[0], x.mark[1])), x.snippet.slice(x.mark[1])), subCls: t('wrap snip'),
        end: h('small', null, when(x.at)), onclick: () => openHit(x), attrs: { 'data-hit': `${x.chat} ${x.n}` } }))));
    };
    const run = async () => {
      const tx = q.value.trim();
      if (tx === asked) return;
      asked = tx;
      if ([...tx].length < 2) { R = null; SEARCHED.delete(scope); draw(); return; }
      const r = await backend.call('GET', `/api/search?q=${encodeURIComponent(tx)}${scope}`).then((x) => ({ hits: x.hits }), (e) => ({ error: e }));
      if (asked === tx) { R = r; SEARCHED.set(scope, { asked, R }); draw(); }
    };
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
    q.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault?.(); clearTimeout(timer); void run(); }
      else if (ev.key === 'Escape') { ev.preventDefault?.(); clearTimeout(timer); void back(); }
    });
    mount(page({ title: where ? t('Search in {where}', { where }) : t('Search'), body: [h('div', { class: 'pad' }, q), out] }));
    setTimeout(() => q.focus?.(), 0);
    draw();
    return () => (R?.hits?.length ? draw() : undefined);
  });
  const SEARCHED = new Map();
  function openHit(x) {
    const view = x.kind === 'group' ? 'group' : 'chat', below = S.stack.at(-2);
    S.seek = { t: Date.now(), chat: x.chat, n: String(x.n), attrs: x.kind === 'group' ? ['data-mid'] : ['data-n', 'data-statement'] };
    return below?.view === view && below.arg === x.chat ? back() : go(view, x.chat);
  }
  /**
   * A search hit's message in the chat just drawn (S.seek, for this chat only, once): scrolled to the middle and flashed
   * for 1.2 s (.msg.found; under reduced motion an outline, no flash). One older than the chat shows (its newest 200) is said.
   */
  function seekIn(chat, thread) {
    const k = S.seek;
    if (k && Date.now() - k.t > 15000) S.seek = null;   // a hit not followed (the chat never drawn): dropped
    if (!S.seek || k.chat !== chat) return;
    S.seek = null;
    const walk = (el) => [el, ...[...(el.childNodes ?? [])].flatMap(walk)];
    const el = walk(thread).find((e) => /(^| )msg( |$)/.test(String(e.className ?? '')) && k.attrs.some((a) => e.getAttribute?.(a) === k.n));
    if (!el) { toast(t('That message is older than this chat shows')); return; }
    el.scrollIntoView?.({ block: 'center' });
    el.className += ' found';
    setTimeout(() => { el.className = String(el.className).replace(/ found\b/g, ''); }, 1200);
  }

  // Group info: people and agents, Add people, rename, the brake, leave; a member's changes are the creator's.
  screen('group-info', {}, (gid) => {
    const body = h('div'), title = h('h1', null, t('Group'));
    let B = null;
    mount(page({ who: title, body: [body] }));
    S.leave = () => fileSweep(true);   // the browser's thumbnails let go with the page
    const call = (path, b, after) => act(() => backend.call('POST', path, { group: gid, ...b }), (r) => { S.groups = null; return after?.(r); });
    return async () => {
      const G = await groupsNow(), g = groupBy(gid);
      if (!g) { put(body, empty(t('No such group here'), t('It may have been left.'))); return; }
      title.textContent = safeText(g.name);
      B ??= browser({ gid, pins: isHomeG(g) });
      if (isHomeG(g)) { put(body, homeInfo(g, gid), B.el()); return; }
      const mine = g.mine && g.status === 'member', max = G.tier?.members ?? 8;
      const memberSheet = (m) => sheet({ title: memberName(m), body: [list(
        ownMember(m) ? row({ compact: true, start: icon('agent'), title: t('Its page'), sub: t('Settings, session, allowance'), chev: true, onclick: () => closeSheet().then(() => openAgent(m.did)) }) : null,
        row({ compact: true, title: m.role === 'agent' ? t('Count it as a person') : t('Count it as an agent'), sub: t('The pause counts agents in a row'), onclick: () => closeSheet().then(() => call('/api/groups/role', { member: m.did, role: m.role === 'agent' ? 'human' : 'agent' })) }),
        row({ compact: true, title: t('Send the group to it again'), sub: t('A new device, a lost copy'), onclick: () => closeSheet().then(() => call('/api/groups/share', { member: m.did }, () => toast(t('Sent to {name}', { name: m.name })))) }),
        row({ compact: true, title: h('span', { class: 'danger' }, t('Remove {name}…', { name: m.name })), onclick: async () => { await closeSheet(); if (await ask({ title: t('Remove {name} from {name2}?', { name: m.name, name2: g.name }), text: t('They keep what was said before.'), yes: t('Remove {name}', { name: m.name }) })) void call('/api/groups/remove', { members: [m.did] }); } }))] });
      const member = (m) => {
        const c = contactBy(m.did), by = c?.link?.linked_by ? contactBy(c.link.linked_by) : null, w = workerOf(m.did);
        const sub = m.me ? null : m.did === g.creator ? t('made it') : !m.contact ? t('not paired with you · added by {v}', { v: g.creator_name ?? t('the creator') }) : c?.ours || w ? t('yours') : by ? t('{name}\'s', { name: by.name }) : null;
        // The mock's: a person opens their page, an agent of mine its page; the creator's changes (role, remove) in the member's sheet.
        const open = m.me ? undefined : mine ? () => memberSheet(m) : ownMember(m) ? () => openAgent(m.did) : w ? () => go('agent', w.worker) : m.contact && c ? () => go(kindOf(c) === 'agent' ? 'chat-info' : 'person', m.did) : undefined;
        return row({ compact: true, start: avatar(m.role === 'agent' || ownMember(m) ? 'agent' : 'person', memberName(m), null, m.me ? 'me' : m.contact ? m.did : null), title: memberName(m), sub, attrs: { 'data-member': m.did },
          onclick: open, chev: Boolean(open) });
      };
      const people = g.members.filter((m) => m.role !== 'agent'), agents = g.members.filter((m) => m.role === 'agent');
      const brakeOn = g.brake !== 'off', n = brakeOn ? g.brake : 20;
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, picButton('group', g.name, gid, t('Picture for {name}', { name: g.name })), h('h3', null, g.name), h('p', { class: 'help' }, isTeam(g) ? t('A team: people and their agents') : t('A group'))),
        sec(t('People')), list(people.map(member)) ?? h('p', { class: 'help pad' }, t('None.')),
        sec(t('Agents')), list(agents.map(member)) ?? h('p', { class: 'help pad' }, t('None.')),
        h('p', { class: 'help pad' }, t('{length} of {max} · {v}', { length: g.members.length, max, v: g.mine ? t('made by you') : t('made by {v}', { v: g.creator_name ?? g.creator }) })),
        mine ? h('div', { class: 'pad' }, btn(t('Add people'), () => go('group-new', gid), { ic: 'plus', disabled: g.members.length >= max })) : null,

        g.status === 'frozen' ? h('div', { class: 'pad' }, btn(t('Start a new group with these people'), () => go('group-make', { name: g.name, members: g.members.filter((m) => m.contact).map((m) => m.did) }))) : null,
        h('div', { class: 'list' },
          toggle(t('Pause agents after {n} in a row', { n }), mine ? t('Stops agents talking in circles until a person writes.') : t('Set by the group\'s creator.'), brakeOn,
            (on) => call('/api/groups/brake', { brake: on ? n : 'off' }), { disabled: !mine }),
          notifRow(g, gid, () => { S.groups = null; }),
          mine ? row({ compact: true, title: t('Rename'), sub: g.name, chev: true, onclick: () => renameSheet(t('Rename {name}', { name: g.name }), g.name, (name) => backend.call('POST', '/api/groups/rename', { group: gid, name }).then(() => { S.groups = null; })) }) : null),
        // Step 8 (design/groups-build.md §5), UX review 7: one kind of group on screen; the creator's move to a group at their
        // relay (more members, roles and links) is a row under More options, never a card.
        mine && g.status === 'member' ? h('details', { class: 'more', 'data-group-more': gid }, h('summary', null, t('More options')), list(row({ compact: true, title: S.moving === gid ? t('Moving…') : t('Move it to your relay'),
          sub: t('Members join with one tap; more members, roles and links. Older apps are asked to update.'), chev: true, attrs: { 'data-move': gid }, onclick: async () => {
            if (S.moving || !await ask({ title: t('Move {name}?', { name: g.name }), text: t('A new group at your relay, with the same name. Each member is invited; this one keeps its messages and takes no new ones.'), yes: t('Move'), danger: false })) return;
            S.moving = gid; await refresh();
            try { await act(() => backend.call('POST', '/api/groups/move', { group: gid }), (r) => { S.groups = null; S.made = { gid: r.home.gid, n: 1 }; return swap('group', r.home.gid); }); } finally { S.moving = null; }
          } }))) : null,
        g.status === 'member' || g.status === 'frozen' || g.status === 'pending' ? h('div', { class: 'pad' }, btn(t('Leave group'), async () => {
          const f = await askFiles({ title: t('Leave {name}?', { name: g.name }), text: g.mine ? t('You made it: it freezes for everyone. You stop getting its messages.') : t('You stop getting its messages. Someone in it can add you again.'), yes: t('Leave group'), no: t('Stay') }, `group=${encodeURIComponent(gid)}`);
          if (f) void call('/api/groups/leave', f, () => home());
        }, { kind: 'danger' })) : null, B.el());
    };
  });

  // ---- Home groups (design/groups-build.md step 6; UI-API.md "Home groups"): a group that lives at one home relay; people
  // join by a link or a GRP code, an admin lets them in; roles Owner, Admin, Mod. GET /api/groups lists them (v 2) beside the
  // groups of contacts; every action is the page's session at the home relay, so a button says it is busy until it answers.
  const isHomeG = (g) => g?.v === 2;
  /** A member or a message by an agent: a home group says kind, a group of contacts role. */
  const agentM = (m) => (m?.kind ? m.kind === 'agent' : m?.role === 'agent');
  const ROLE_WORD = { owner: t.k('Owner'), admin: t.k('Admin'), moderator: t.k('Mod') };
  const adminOf = (g) => g?.role === 'owner' || g?.role === 'admin';
  // A group's code (GRP-…), or a supergroup's address (name@relay), either as its sigelo.io/join link.
  const GRP_TEXT = /^\s*(?:https:\/\/sigelo\.io\/join#)?(?:GRP[\s\-‐-―−]|[A-Za-z0-9-]{3,32}@[A-Za-z0-9.-]+(?::\d{1,5})?\s*$)/i;
  const joinMessage = (g, l) => t('Join {name} on Sigelo: {v}{v2}', { name: g.name, v: l.link ?? l.code, v2: l.link ? t(' (code {code})', { code: l.code }) : '' });
  // What a refusal means here, in words (the relay's and group2.mjs's checks).
  const HOME_SAY = {
    group_code: t.k('No group found for this code. It may have ended: ask for a new link.'),
    home_once: t.k('You asked through this link today already. Ask for a new link, or try again tomorrow.'),
    home_door: t.k('This link has ended, or it is full for today. Ask for a new link.'),
    home_limit: t.k('This relay holds no more groups of yours. Delete one, or pick another relay under More options.'),
    home_cap: t.k('This group is full.'),
    group_role: t.k('Your role in this group cannot do that.'),
    group_closed: t.k('This group was deleted by its owner.'),
  };
  /** act(), its refusal said in HOME_SAY's words; key: the button that says it is busy meanwhile (S.hbusy). */
  async function hact(key, fn, after) {
    S.hbusy = key; await refresh();
    try {
      await act(async () => { try { return await fn(); } catch (e) { if (e && HOME_SAY[e.check]) e.message = t(HOME_SAY[e.check]); throw e; } }, after);
    } finally { S.hbusy = null; await refresh(); }
  }
  /** A button of a home group's action: "…" and disabled while it (or another) runs. */
  const hbtn = (key, label, fn, o = {}) => btn(S.hbusy === key ? `${label}…` : label, () => { if (!S.hbusy) void fn(); }, { ...o, disabled: Boolean(S.hbusy) || o.disabled });
  const hpost = (path, b) => backend.call('POST', path, b);
  /** A row's line in Chats, and the chat's top line, for a home group. */
  function homeLine(g) {
    if (g.status === 'invited') return t('{v} {v2} · Join', { v: g.invited?.name ?? t('Someone'), v2: g.moved_from ? t('moved it here') : t('invites you') });
    if (g.status === 'joining') return g.joining?.approve === 'auto' ? t('Joining…') : t('Waiting for an admin');
    if (g.status === 'removed') return g.banned ? t('You were removed and banned') : t('You were removed');
    if (g.status === 'closed') return g.ended === 'moved' ? t('Moved to another relay') : t('Deleted by its owner');
    if (adminOf(g) && g.requests) return t('{requests} asking to join', { requests: g.requests });
    if (g.last) return `${g.last.mine ? t('You') : g.last.name}: ${g.last.text}`;
    return t.n(g.members.length, '{n} member', '{n} members');
  }
  const homeHead = (g) => [t.n(g.members.length, '{n} member', '{n} members'), g.home_own ? null : g.home].filter(Boolean).join(' · ');
  /** A member's line: its role and an agent's mark. */
  const memberSub = (m) => [ROLE_WORD[m.role] ? t(ROLE_WORD[m.role]) : null, agentM(m) ? t('Agent') : null].filter(Boolean).join(' · ') || null;
  /** The cards above a home group's chat: what its state asks of the human. */
  function homeCards(g, gid) {
    const out = [];
    const drop = (label, key = 'drop') => hbtn(key, label, () => hact(key, () => hpost('/api/groups/drop', { group: gid }), () => { S.groups = null; home(); }));
    // An invitation over a pairing (a contact invited me, or moved a group I am in here): one tap joins, the inviter's app lets me in.
    if (g.status === 'invited') {
      out.push(h('div', { class: 'card', 'data-state': 'invited' }, h('p', null, h('b', null, `${g.invited?.name ?? t('Someone')} ${g.moved_from ? t('moved this group here') : t('invites you')}`)),
        h('p', { class: 'help' }, t('Lives at {home}.', { home: g.home }), g.invited?.exp ? t(' Invitation ends {when}.', { when: inDays(g.invited.exp) }) : ''),
        h('div', { class: 'btns' }, hbtn('join', t('Join'), () => hact('join', () => hpost('/api/groups/join', { group: gid }), () => { S.groups = null; }), { kind: 'pri' }), drop(t('Decline'), 'decline'))));
    }
    if (g.moved_from && groupBy(g.moved_from)) out.push(h('div', { class: 'pad center' }, tbtn(t('Messages from before the move'), () => go('group', g.moved_from))));
    if (g.status === 'joining') {
      out.push(h('div', { class: 'card', 'data-state': 'joining' }, h('p', null, h('b', null, g.joining?.approve === 'auto' ? t('Joining…') : t('Waiting for an admin'))),
        h('p', { class: 'help' }, g.joining?.approve === 'auto' ? t('An admin\'s app lets you in when it is online.') : t('An admin lets you in. Nothing arrives until then.'),
          g.joining?.at ? t(' Asked {when}.', { when: when(g.joining.at) }) : ''),
        h('div', { class: 'btns' }, hbtn('sync', t('Check now'), () => hact('sync', () => hpost('/api/groups/sync', { group: gid }), () => { S.groups = null; })), drop(t('Cancel request'), 'cancel'))));
    }
    if (g.status === 'removed') out.push(h('div', { class: 'card', 'data-state': g.banned ? 'banned' : 'removed' }, h('p', null, g.banned ? t('You were removed from this group and banned: you cannot join again.') : t('You were removed from this group: nothing new reaches you.')), h('div', { class: 'btns' }, drop(t('Delete chat')))));
    if (g.status === 'closed') out.push(h('div', { class: 'card', 'data-state': 'ended' }, h('p', null, g.ended === 'moved' ? t('This group moved to another relay.') : t('The owner deleted this group. Nothing new can be written.')), h('div', { class: 'btns' }, drop(t('Delete chat')))));
    if (g.status === 'left') out.push(h('div', { class: 'card', 'data-state': 'left' }, h('p', null, t('You left this group.')), h('div', { class: 'btns' }, drop(t('Delete chat')))));
    if (g.status === 'member' && adminOf(g) && g.requests) out.push(h('div', { class: 'card', 'data-state': 'requests' }, h('p', null, h('b', null, t('{requests} asking to join', { requests: g.requests }))), h('div', { class: 'btns' }, btn(t('Review'), () => go('group-requests', gid), { kind: 'pri' }))));
    if (g.status === 'member' && adminOf(g) && g.members.length === 1 && !g.requests) out.push(h('div', { class: 'card', 'data-state': 'alone' }, h('p', null, t('Invite people: your contacts, or share a link or its code.')), h('div', { class: 'btns' }, btn(t('Add people'), () => go('group-new', gid), { kind: 'pri', ic: 'people' }), btn(t('Invite link'), () => go('group-link', gid), { ic: 'plus' }))));
    return out;
  }

  // ---- In a home group's chat (design/groups-build.md step 7; UI-API.md "Home groups: in the chat"). A long press on a
  // message (a right click, or Enter on it) opens its sheet: six quick reactions and More, Reply, Copy, Select text, Edit (mine), Pin
  // (moderators and admins), End poll, Who reacted, Delete (mine; anyone's for moderators and admins). Under a message its
  // reactions, a tap adds or takes back mine, a long press says who. A poll is a card: tap an answer to vote (again to take
  // it back), the counts live. A file (up to 8 MiB) sits in the log: a picture's thumbnail, Open, Save.
  const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  const MORE = ['👍', '👎', '❤️', '🔥', '🎉', '😂', '😊', '😍', '🤔', '😮', '😢', '😡', '🙏', '👏', '💯', '✅', '❌', '👀', '🤝', '💪', '🚀', '⭐', '☕', '🍕'];
  const HOME_FILE_MAX = 8 * 2 ** 20, UP_CHUNK = 96 * 1024;
  /** A long press (500 ms, the finger still), a right click, or Enter / the context-menu key on it: fn. Not from a control inside. */
  function holdOf(el, fn) {
    let tx = 0, fired = false, x0 = 0, y0 = 0;
    const stop = () => { clearTimeout(tx); tx = 0; };
    const inner = (ev) => { const c = ev.target?.closest?.('button, a, input, textarea, select'); return Boolean(c) && c !== el; };
    el.addEventListener('pointerdown', (ev) => { fired = false; stop(); if (inner(ev) || (ev.button ?? 0) !== 0) return; x0 = ev.clientX ?? 0; y0 = ev.clientY ?? 0; tx = setTimeout(() => { tx = 0; fired = true; fn(); }, 500); });
    el.addEventListener('pointermove', (ev) => { if (tx && Math.hypot((ev.clientX ?? 0) - x0, (ev.clientY ?? 0) - y0) > 10) stop(); });
    for (const k of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(k, stop);
    el.addEventListener('contextmenu', (ev) => { if (inner(ev)) return; ev.preventDefault?.(); stop(); if (!fired) fn(); fired = false; });
    el.addEventListener('keydown', (ev) => { if (ev.target === el && (ev.key === 'Enter' || ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey))) { ev.preventDefault?.(); fn(); } });
    el.addEventListener('click', (ev) => { if (fired) { fired = false; ev.stopImmediatePropagation?.(); ev.preventDefault?.(); } }, true);
    return el;
  }
  const canMod = (g) => ['owner', 'admin', 'moderator'].includes(g?.role) && g.status === 'member';
  /** A home group's write: busy while it runs, its refusal said; the list read again. */
  const hdo = (gid, key, path, b, done) => hact(key, () => hpost(path, { group: gid, ...b }), () => { S.groups = null; if (done) toast(done); });
  const react = (gid, m, emoji) => { const had = (m.reactions ?? []).find((r) => r.emoji === emoji)?.mine === true; return hdo(gid, `react:${m.mid}`, '/api/groups/react', { mid: m.mid, emoji, on: !had }); };
  /** A message's line for a sheet or the pinned bar: its text, a poll's question, a file's name. */
  const lineOf = (m) => String(m.poll ? m.poll.question : m.file?.only ? m.file.name : m.text ?? '').split('\n')[0].slice(0, 120);
  function homeBubble(m, H7) {
    const { g, gid, byMid, pick, post } = H7, q = m.re ? byMid.get(m.re) : null;
    const el = h('div', { class: `msg ${m.mine ? 'out' : 'in'}${m.mentioned ? ' mentioned' : ''}${m.poll && !m.deleted ? ' pollm' : ''}${m.file && !m.deleted ? ' file' : ''}`, 'data-mid': m.mid, ...(!m.deleted && g.status === 'member' && { tabindex: '0', 'aria-haspopup': 'dialog' }) },
      m.re ? quoteIn(q?.mine ? t('You') : q?.name ?? t('A member'), q ? lineOf(q) : null, ['data-mid', m.re]) : null,
      m.mine ? null : h('span', { class: 'who' }, m.name, ROLE_WORD[m.role] ? h('span', { class: 'kind' }, ` · ${t(ROLE_WORD[m.role])}`) : null, agentM(m) ? (workerOf(m.from) || contactBy(m.from)?.ours ? t(' · your agent') : t(' · agent')) : null),
      m.mentioned ? h('span', { class: 'help' }, t('Mentions you')) : null, m.fwd && !m.deleted ? fwdTag() : null,
      m.deleted ? h('span', { class: 'help' }, m.deleted_by ? t('Deleted by {deleted_by}', { deleted_by: m.deleted_by }) : t('Message deleted'))
        : m.poll ? pollCard(m, g, gid) : [m.file ? homeFile(m, gid) : null, m.file?.only ? null : msgText(m.text)],
      m.deleted ? null : reactRow(m, g, gid),
      h('span', { class: 'meta' }, m.pinned && !m.deleted ? t('pinned · ') : '', m.edited && !m.deleted ? t('edited · ') : '', hhmm(m.at)));
    if (!m.deleted && g.status === 'member') holdOf(el, () => homeMsgSheet(m, H7));
    return post && !m.deleted ? replyable(el, pick(m)) : el;
  }
  /** The reactions under a message: each emoji and its count; mine marked. Tap: add or take back mine; long press: who. */
  function reactRow(m, g, gid) {
    const rs = m.reactions ?? [];
    if (!rs.length) return null;
    return h('div', { class: 'reacts' }, rs.map((r) => holdOf(h('button', { type: 'button', class: `react${r.mine ? ' on' : ''}`, 'aria-pressed': String(r.mine), 'aria-label': `${r.emoji} ${r.n}${r.mine ? t(', yours: tap to take it back') : ''}`,
      disabled: g.status !== 'member', 'data-react': r.emoji, onclick: () => react(gid, m, r.emoji) }, r.emoji, h('span', null, String(r.n))), () => whoSheet(m, r.emoji))));
  }
  function whoSheet(m, only) {
    const rs = (m.reactions ?? []).filter((r) => !only || r.emoji === only);
    sheet({ title: t('Reactions'), body: [list(rs.flatMap((r) => r.who.map((w) => row({ compact: true, start: h('span', { class: 'av emo', 'aria-hidden': 'true' }, r.emoji), title: w }))))] });
  }
  /** The message's sheet: what this member may do to it, as group2.mjs authorize decides (the page refuses the rest). */
  function homeMsgSheet(m, H7) {
    const { g, gid, pick, post } = H7, mod = canMod(g), text = !m.poll && !m.file?.only && typeof m.text === 'string' && m.text !== '';
    const after = (f) => () => closeSheet().then(f);
    const quick = h('div', { class: 'quick', role: 'group', 'aria-label': t('React') }, QUICK.map((e) => h('button', { type: 'button', class: `qr${(m.reactions ?? []).some((r) => r.emoji === e && r.mine) ? ' on' : ''}`, 'aria-label': t('React {e}', { e }), onclick: after(() => react(gid, m, e)) }, e)),
      h('button', { type: 'button', class: 'qr more', 'aria-label': t('More reactions'), onclick: after(() => moreSheet(m, gid)) }, icon('plus')));
    const n = (m.reactions ?? []).reduce((a, r) => a + r.n, 0);
    sheet({ title: m.mine ? t('Your message') : m.name, lead: lineOf(m) || null, body: [quick, list(
      post ? row({ compact: true, start: icon('back'), title: t('Reply'), onclick: after(pick(m)) }) : null,
      ...(text ? copyRows(m.text, after) : []),
      m.poll ? null : fwdRows(carried(m.file?.only ? null : m.text, m.file ? homeFileOf(m, gid) : null), after),
      m.mine && text && g.status === 'member' ? row({ compact: true, start: icon('pen'), title: t('Edit'), onclick: after(() => editSheet(m, gid)) }) : null,
      mod ? row({ compact: true, start: icon('pin'), title: m.pinned ? t('Unpin') : t('Pin'), sub: m.pinned ? null : t('On top of the chat for everyone'), onclick: after(() => hdo(gid, `pin:${m.mid}`, '/api/groups/pin', { mid: m.mid, on: !m.pinned }, m.pinned ? t('Unpinned') : t('Pinned'))) }) : null,
      m.poll && !m.poll.closed && (m.mine || adminOf(g)) ? row({ compact: true, start: icon('poll'), title: t('End poll'), sub: t('No more votes; the counts stay'), onclick: after(() => endPoll(m, gid)) }) : null,
      n ? row({ compact: true, start: icon('people'), title: t('Who reacted · {n}', { n }), onclick: after(() => whoSheet(m)) }) : null,
      m.mine || mod ? row({ compact: true, start: icon('x'), title: h('span', { class: 'danger' }, t('Delete')), sub: m.mine ? t('For everyone') : t('{name}\'s, for everyone; you are named', { name: m.name }), onclick: after(() => delMsg(m, gid)) }) : null)] });
  }
  function moreSheet(m, gid) {
    sheet({ title: t('React'), body: [h('div', { class: 'quick grid', role: 'group', 'aria-label': t('React') }, MORE.map((e) => h('button', { type: 'button', class: 'qr', 'aria-label': t('React {e}', { e }), onclick: () => closeSheet().then(() => react(gid, m, e)) }, e)))] });
  }
  async function delMsg(m, gid) {
    if (await ask({ title: m.mine ? t('Delete your message?') : t('Delete {name}\'s message?', { name: m.name }), text: m.mine ? t('It goes for everyone. This cannot be undone.') : t('It goes for everyone, and the group sees you deleted it.'), yes: t('Delete') })) void hdo(gid, `delete:${m.mid}`, '/api/groups/delete', { mid: m.mid }, t('Deleted'));
  }
  async function endPoll(m, gid) {
    if (await ask({ title: t('End this poll?'), text: t('Nobody can vote any more. The counts stay.'), yes: t('End poll'), danger: false })) void hdo(gid, `poll_end:${m.mid}`, '/api/groups/poll_end', { mid: m.mid }, t('Poll ended'));
  }
  function editSheet(m, gid) {
    const box = h('textarea', { rows: '4', maxlength: '8000', 'aria-label': t('Message') }), say = h('div');
    box.value = String(m.text ?? '');
    const save = async () => {
      const tx = box.value;
      if (!tx.trim() || tx === m.text) return closeSheet();
      try { await hpost('/api/groups/edit', { group: gid, mid: m.mid, text: tx }); S.groups = null; await closeSheet(); toast(t('Edited')); await poll(); } catch (e) { put(say, inlineError(HOME_SAY[e?.check] ? { message: t(HOME_SAY[e.check]) } : e)); }
    };
    sheet({ title: t('Edit message'), lead: t('Everyone sees it marked edited.'), body: [h('div', { class: 'pad stack' }, box, say, btn(t('Save'), save, { kind: 'pri' }))] });
    box.focus?.();
  }
  /** A poll as a card: each answer a button with its count and bar; mine ticked. One answer: a tap votes, again takes it back;
   *  many: each tap adds or takes one. Ended: the final counts. */
  function pollCard(m, g, gid) {
    const p = m.poll, mine = new Set(p.mine ?? []), open = g.status === 'member' && !p.closed, busy = S.hbusy === `vote:${m.mid}`;
    const vote = (i) => {
      const next = p.multi ? (mine.has(i) ? [...mine].filter((x) => x !== i) : [...mine, i]) : (mine.has(i) ? [] : [i]);
      if (!S.hbusy) void hdo(gid, `vote:${m.mid}`, '/api/groups/vote', { mid: m.mid, choices: next.sort((a, b) => a - b) });
    };
    return h('div', { class: 'pollc', 'data-poll': m.mid }, h('b', { class: 'pq' }, p.question),
      h('small', { class: 'help' }, p.closed ? t('Final results') : p.multi ? t('Poll · pick any') : t('Poll · pick one')),
      p.options.map((o, i) => {
        const n = p.tallies[i] ?? 0, pct = p.voters ? Math.round((100 * n) / p.voters) : 0, bar = h('i');
        bar.style.width = `${pct}%`;
        return h('button', { type: 'button', class: `opt${mine.has(i) ? ' on' : ''}`, disabled: !open || busy, 'aria-pressed': String(mine.has(i)), 'aria-label': `${t.n(n, '{o}: {n} vote', '{o}: {n} votes', { o })}${mine.has(i) ? t(', yours') : ''}`, 'data-opt': String(i), onclick: () => vote(i) },
          h('span', { class: 'meter' }, bar), h('span', { class: 'ot' }, mine.has(i) ? icon('check') : null, o), h('span', { class: 'n' }, String(n)));
      }),
      h('small', { class: 'help' }, t('{voters} voted{v}', { voters: p.voters, v: busy ? t(' · sending…') : '' })));
  }
  /** A file in the log: a picture's thumbnail (its bytes read once), the name and size, Open and Save. */
  const homeRead = (m, gid) => () => backend.call('GET', `/api/groups/file?group=${encodeURIComponent(gid)}&mid=${m.mid}`).then((x) => ({ name: x.name, bytes: unb64(x.data), blob: new Blob([unb64(x.data)], { type: /^image\/(png|jpeg|gif|webp)$/.test(x.type) ? x.type : ftype(x.name) }) }));
  /** A file in the log as a forward or a share reads it: the bytes this page holds (its thumbnail's), else read again. */
  const homeFileOf = (m, gid) => ({ name: m.file.name, size: m.file.size, read: () => FV.m.get(`g:${m.mid}`)?.p ?? homeRead(m, gid)() });
  /** A home group's file in the log: its key, how its bytes are read, Open and Save (the bubble's and the browser's). */
  function homeFileAct(m, gid) {
    const key = `g:${m.mid}`;
    const read = homeRead(m, gid);
    const open = () => openReceived(key, read);
    const save = () => act(async () => {
      const x = await read(), r = typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(x.name, x.bytes) : { name: download(x.name, x.bytes), where: 'download' };
      toast(r.where === 'Downloads' ? t('Saved in Downloads/{name}', { name: r.name }) : t('Downloaded {name}', { name: r.name }));
    });
    return { key, read, open, save };
  }
  /** A group of contacts' file the app holds (the Media and Files tabs): mine, its kept copy (group, mid); theirs, by its transfer. */
  function keptFileAct(m, gid) {
    const q = m.file?.transfer ? `id=${m.file.transfer}` : `group=${encodeURIComponent(gid)}&mid=${m.mid}`, key = `k:${q}`;
    const read = () => fileRead(q).then(async (x) => ({ ...x, bytes: new Uint8Array(await x.blob.arrayBuffer()) }));
    return { key, read, open: () => openReceived(key, read), save: () => saveReceived(q) };
  }
  function homeFile(m, gid) {
    const f = m.file, { key, read, open, save } = homeFileAct(m, gid);
    let thumb = null;
    if (/^image\/(png|jpeg|gif|webp)$/.test(f.type) && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
      const e = fileHere(key, read), img = h('img', { class: 'photo', alt: f.name, onerror: () => { thumb.hidden = true; } });
      thumb = h('button', { type: 'button', class: 'ph', 'aria-label': t('Open {name}', { name: f.name }), hidden: !e.url, onclick: open }, img);
      const show = () => { if (e.url && !e.dead) { img.setAttribute('src', e.url); thumb.hidden = false; } };
      show(); if (!e.url) e.p.then(show, () => {});
    }
    return [thumb, h('div', { class: 'text' }, h('b', null, f.name), ` · ${kb(f.size)}`),
      h('div', { class: 'fbtns' }, openable(f.name) ? tbtn(t('Open'), open) : null, remoteHere() ? null : tbtn(saveLabel(), save))];
  }
  /** The pinned bar: the newest pin first; a tap goes to it, the next tap to the next; All pins when there are more. */
  function pinBar(g, gid, pins, thread, redraw) {
    if (!pins.length) return null;
    const i = (S.pinAt?.gid === gid ? S.pinAt.i : 0) % pins.length, p = pins[i];
    const jump = () => {
      S.pinAt = { gid, i: (i + 1) % pins.length };
      S.seek = { t: Date.now(), chat: gid, n: p.mid, attrs: ['data-mid'] };
      seekIn(gid, thread); redraw();
    };
    return h('div', { class: 'pinbar', 'data-pins': String(pins.length) },
      h('button', { type: 'button', class: 'pinb', onclick: jump, 'aria-label': t('Pinned{v}: {text}. Go to it', { v: pins.length > 1 ? t(', {v} of {length}', { v: i + 1, length: pins.length }) : '', text: p.text }) }, icon('pin'),
        h('span', { class: 'mid' }, h('b', null, pins.length > 1 ? t('Pinned · {v} of {length}', { v: i + 1, length: pins.length }) : t('Pinned')), h('small', null, `${p.name}: ${p.text}`))),
      pins.length > 1 ? tbtn(t('All'), () => go('group-pins', gid)) : null,
      canMod(g) ? ibtn('x', t('Unpin'), () => hdo(gid, `pin:${p.mid}`, '/api/groups/pin', { mid: p.mid, on: false }, t('Unpinned'))) : null);
  }
  /** A file (or photo) into the log: read here, refused over 8 MiB before anything goes, up in chunks (the progress said). */
  async function homeUpload(gid, file, re) {
    if (file.size > HOME_FILE_MAX) { S.note = { message: t('Up to 8 MiB in a group. {name} is {size}.', { name: file.name, size: kb(file.size) }) }; return refresh(); }
    if (!file.size) { S.note = { message: t('{name} is empty.', { name: file.name }) }; return refresh(); }
    if (S.hup) { S.note = { message: t('One file at a time: wait for the one going up.') }; return refresh(); }
    const bytes = new Uint8Array(await file.arrayBuffer()), rnd = new Uint8Array(8);
    if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(rnd); else for (let i = 0; i < 8; i++) rnd[i] = Math.floor(Math.random() * 256);
    const upload = [...rnd].map((b) => b.toString(16).padStart(2, '0')).join('');
    S.hup = { gid, name: file.name, got: 0, size: bytes.length }; S.note = null; await refresh();
    try {
      for (let off = 0; off < bytes.length; off += UP_CHUNK) {
        const r = await backend.call('POST', '/api/groups/file', { group: gid, upload, name: file.name, type: file.type || 'application/octet-stream', size: bytes.length, offset: off, data: b64(bytes.subarray(off, off + UP_CHUNK)), ...(off === 0 && re && { re }) });
        S.hup.got = r.got ?? off; await refresh();
      }
      toast(t('{name} sent', { name: file.name }));
    } catch (e) { S.note = e?.check && HOME_SAY[e.check] ? { message: t(HOME_SAY[e.check]) } : e; }
    S.hup = null; S.groups = null; await poll();
  }
  function uploadCard(gid) {
    const u = S.hup;
    if (u?.gid !== gid) return null;
    const pct = Math.min(99, Math.round((100 * u.got) / u.size)), bar = h('i');
    bar.style.width = `${pct}%`;
    return h('div', { class: 'card', 'data-state': 'upload' }, h('p', null, t('Sending {name} · {size}', { name: u.name, size: kb(u.size) })),
      h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar));
  }

  // A poll (the chat's "+"): a question, 2 to 10 answers, one or many; then the chat with its card.
  screen('group-poll', {}, (gid) => {
    const qIn = input({ maxlength: '300', placeholder: t('Where do we eat?') }), opts = [input({ maxlength: '100', 'aria-label': t('Answer 1') }), input({ maxlength: '100', 'aria-label': t('Answer 2') })];
    const multi = h('input', { type: 'checkbox', role: 'switch', 'aria-label': t('Allow more than one answer') }), list_ = h('div', { class: 'stack' }), say = h('div');
    const make = btn(t('Create poll'), null, { kind: 'pri' });
    const answers = () => opts.map((o) => o.value.trim()).filter(Boolean);
    const ready = () => { make.disabled = !(qIn.value.trim() && answers().length >= 2 && new Set(answers()).size === answers().length) || Boolean(S.hbusy); };
    const draw = () => { put(list_, opts.map((o, i) => field(t('Answer {v}', { v: i + 1 }), o)), opts.length < 10 ? btn(t('Add an answer'), () => { const o = input({ maxlength: '100', 'aria-label': t('Answer {v}', { v: opts.length + 1 }) }); o.addEventListener('input', ready); opts.push(o); draw(); o.focus?.(); }, { ic: 'plus' }) : h('p', { class: 'help' }, t('10 answers at most.'))); ready(); };
    for (const o of [qIn, ...opts]) o.addEventListener('input', ready);
    multi.addEventListener('change', ready);
    make.addEventListener('click', () => void hact('poll', () => hpost('/api/groups/poll', { group: gid, question: qIn.value.trim(), options: answers(), multi: multi.checked }), () => { S.groups = null; toast(t('Poll sent')); back(); }));
    mount(page({ title: t('New poll'), body: [h('div', { class: 'pad stack' }, field(t('Question'), qIn), list_, h('label', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, t('Allow more than one answer'))), h('span', { class: 'switch' }, multi, h('span')))), say], foot: [make] }));
    draw();
    setTimeout(() => qIn.focus?.(), 0);
    return async () => { put(say, noteCard()); ready(); make.textContent = S.hbusy === 'poll' ? t('Create poll…') : t('Create poll'); };
  });
  // The pins: every pinned message, newest first; a tap goes to it in the chat; moderators and admins unpin.
  screen('group-pins', {}, (gid) => {
    const body = h('div');
    mount(page({ title: t('Pinned'), body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid), r = g ? await backend.call('GET', `/api/groups/history?group=${encodeURIComponent(gid)}`).catch(() => null) : null;
      if (!g || !r) { put(body, noteCard(), empty(t('Nothing pinned'), null)); return; }
      const ps = r.pins ?? [];
      put(body, noteCard(), ps.length ? list(ps.map((p) => row({ compact: true, start: icon('pin'), title: p.name, sub: p.text, attrs: { 'data-pin': p.mid },
        end: canMod(g) ? hbtn(`pin:${p.mid}`, t('Unpin'), () => hdo(gid, `pin:${p.mid}`, '/api/groups/pin', { mid: p.mid, on: false }, t('Unpinned'))) : null,
        onclick: () => { S.seek = { t: Date.now(), chat: gid, n: p.mid, attrs: ['data-mid'] }; back(); } }))) : empty(t('Nothing pinned'), canMod(g) ? t('Long-press a message, then Pin.') : t('Moderators and admins pin messages.')));
    };
  });

  // New group (a home group): a name, its home relay (yours unless changed), and contacts to invite, ticked (step 8: each gets
  // the invite over your chat, your app lets them in). Then its chat, an invite link a tap away. arg {name, members}: preset.
  screen('group-make', {}, (arg) => {
    const nameIn = input({ maxlength: '40', placeholder: t('Trip to Porto'), value: arg?.name ?? '' }), body = h('div', { class: 'pad stack' }), say = h('div');
    const M = { home: null, busy: false, error: null };
    const picked = new Set(Array.isArray(arg?.members) ? arg.members : []), boxes = new Map(), pickList = h('div', { class: 'list' });
    const pickRow = (c, own) => {
      let b = boxes.get(c.did);
      if (!b) {
        const box = h('input', { type: 'checkbox', 'aria-label': c.name });
        box.addEventListener('change', () => { if (box.checked) picked.add(c.did); else picked.delete(c.did); void refresh(); });
        b = { box, el: h('label', { class: 'row compact', 'data-pick': c.did }, avatar(own ? 'agent' : kindOf(c), c.name, null, c.did), h('span', { class: 'mid' }, h('b', null, c.name), h('small', null, own ? t('Your agent') : kindOf(c) === 'agent' ? t('Agent') : '')), box) };
        boxes.set(c.did, b);
      }
      b.box.checked = picked.has(c.did);
      return b.el;
    };
    const goBtn = btn(t('Create group'), null, { kind: 'pri' });
    mount(page({ title: t('New group'), body: [h('div', { class: 'pad' }, field(t('Group name'), nameIn)), body], foot: [say, goBtn] }));
    const create = async () => {
      const name = nameIn.value.trim();
      if (!name || M.busy) return;
      M.busy = true; M.error = null; await refresh();
      try {
        const r = await started('POST', '/api/groups/create', { name, ...(M.home && { home: M.home }), ...(picked.size && { members: [...picked] }) });
        S.groups = null; S.made = { gid: r.group.gid, n: 1 };
        M.busy = false;
        return swap('group', r.group.gid);
      } catch (e) { if (HOME_SAY[e?.check]) e.message = t(HOME_SAY[e.check]); M.error = e; }
      M.busy = false; await refresh();
    };
    goBtn.addEventListener('click', () => void create());
    nameIn.addEventListener('input', () => refresh());
    nameIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void create(); });
    setTimeout(() => nameIn.focus?.(), 0);
    const pickHome = () => {
      const relayIn = input({ autocapitalize: 'none', inputmode: 'url', value: M.home ?? '', placeholder: S.snap?.me.relay ?? t('relay.sigelo.ai') }), err = h('div');
      const save = async () => {
        const v = relayIn.value.trim().toLowerCase();
        if (v && !/^[a-z0-9.-]+(:\d{1,5})?$/.test(v)) { put(err, inlineError(t('A host name, like relay.example.org'))); return; }
        M.home = v && v !== S.snap?.me.relay ? v : null;
        await closeSheet(); await refresh();
      };
      sheet({ title: t('Where it lives'), lead: t('The relay the group lives at. Every member connects there. Empty: your relay.'), body: [h('div', { class: 'pad stack' }, field(t('Relay'), relayIn), err, btn(t('Use this relay'), save, { kind: 'pri' }))] });
      relayIn.focus?.();
    };
    return () => {
      const mine = S.snap?.me.relay ?? 'relay.sigelo.ai', home = M.home ?? mine;
      const gs = S.snap?.groups ?? { mine: [], contacts: [] }, max = S.groups?.tier?.members ?? 8;
      const cs = [...gs.mine.map((c) => [c, true]), ...gs.contacts.filter((c) => c.tier !== 'quiet' || picked.has(c.did)).map((c) => [c, false])].filter(([c]) => !c.revoked);
      put(pickList, cs.map(([c, own]) => pickRow(c, own)));
      goBtn.disabled = M.busy || !nameIn.value.trim() || picked.size + 1 > max;
      goBtn.textContent = M.busy ? (M.home ? t('Connecting to {home}…', { home: M.home }) : t('Creating…')) : t('Create group');
      put(say, noteCard(), inlineError(M.error));
      // UX review 7 (mockup 07): name, who, create. Where the group lives (the relay) under More options, folded; open once
      // another relay was picked, so what changed stays in sight.
      M.fold ??= h('details', { class: 'more', 'data-group-options': '' }, h('summary', null, t('More options'), h('span', { class: 'help' }, t(' · where the group lives'))), M.foldBody = h('div'));
      if (M.home) M.fold.open = true;
      put(M.foldBody, list(row({ compact: true, title: t('Where it lives'), sub: M.home ? home : t('{home} (your relay)', { home }), chev: true, attrs: { 'data-home': home }, onclick: pickHome })),
        M.home ? h('p', { class: 'help' }, t('First time at {home}: a few seconds of work.', { home: M.home })) : null);
      put(body, cs.length ? [sec(t('Invite contacts')), pickList, h('p', { class: picked.size + 1 > max ? 'warn' : 'help' }, t('{v} of {max}. Each gets the invite in your chat; they join with one tap.', { v: picked.size + 1, max }))] : null,
        h('p', { class: 'help' }, t('Anyone else joins with a link you share afterwards.')), M.fold);
    };
  });

  // Join a group: its code or link typed, scanned or tapped (arg {code}); what it is, then Join (an auto link) or Ask to join.
  screen('group-join', {}, (arg) => {
    const code = input({ autocapitalize: 'characters', class: 'big', value: arg?.code ?? '', placeholder: t('GRP-7Q4K-M2XD') }), body = h('div', { class: 'pad stack' }), foot = h('div');
    const J = { busy: false, error: null, p: null };
    mount(page({ title: t('Join a group'), body: [body], foot: [foot] }));
    const look = async () => {
      const c = code.value.trim();
      if (!c || J.busy) return;
      J.busy = true; J.error = null; J.p = null; await refresh();
      try { J.p = await backend.call('POST', '/api/groups/preview', { code: c }); } catch (e) { if (HOME_SAY[e?.check]) e.message = t(HOME_SAY[e.check]); J.error = e; }
      J.busy = false; await refresh();
    };
    const join = async () => {
      if (J.busy) return;
      J.busy = true; J.error = null; await refresh();
      try {
        const r = await started('POST', '/api/groups/join', { code: code.value.trim() });
        S.groups = null; J.busy = false;
        return swap('group', r.group.gid);
      } catch (e) { if (HOME_SAY[e?.check]) e.message = t(HOME_SAY[e.check]); J.error = e; }
      J.busy = false; await refresh();
    };
    const lookBtn = btn(t('Look up'), () => void look(), { kind: 'pri' });
    code.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void look(); });
    // Typing: only the button follows (the box is not drawn again under the finger); a new code drops what was looked up.
    code.addEventListener('input', () => { lookBtn.disabled = J.busy || !code.value.trim(); if (J.p) { J.p = null; void refresh(); } });
    if (arg?.code) setTimeout(() => void look(), 0); else setTimeout(() => code.focus?.(), 0);
    return () => {
      const p = J.p;
      if (!p) {
        put(body, field(t('Group code or link'), code, t('GRP-, then 8 letters and digits; or a group\'s address, like community@relay.sigelo.ai. Or paste the link.')), inlineError(J.error),
          list(row({ compact: true, start: icon('scan'), title: t('Scan its QR'), onclick: () => go('scan') })));
        lookBtn.textContent = J.busy ? t('Looking…') : t('Look up'); lookBtn.disabled = J.busy || !code.value.trim();
        put(foot, lookBtn);
        return;
      }
      const auto = p.approve === 'auto', there = p.status === 'member' || p.status === 'joining';
      put(body, h('div', { class: 'ident center', 'data-preview': p.gid }, avatar('group', p.name, 'lg', null), h('h3', null, p.name),
        h('p', { class: 'help' }, p.owner_name ? t('Owner: {owner_name}', { owner_name: p.owner_name }) : t('Owner, by their four words:'))),
        fourWords(p.words, true),
        h('p', { class: 'help center' }, [p.owner_name ? t('Their four words, to compare.') : t('Check them with the person who sent the link.'), t(' Lives at {home}. Link ends {when}.', { home: p.home, when: inDays(p.exp) })].join('')),
        // A supergroup's card (name@relay): its about; a relay the signed registry does not list with an operator, said plainly.
        p.supergroup?.about ? h('p', { class: 'help center' }, p.supergroup.about) : null,
        p.supergroup && !p.supergroup.pinned ? h('p', { class: 'help center', 'data-unpinned': '' }, t('{home} is not in sigelo\'s relay list with an operator: only the relay vouches for the name {address}. Its operator\'s four words: {operator_words}. Compare the owner\'s four words with the owner\'s own.', { home: p.home, address: p.supergroup.address, operator_words: p.supergroup.operator_words })) : null,
        there ? h('div', { class: 'card' }, h('p', null, p.status === 'member' ? t('You are in this group.') : t('Your request waits for an admin.')), h('div', { class: 'btns' }, btn(t('Open chat'), () => swap('group', p.gid), { kind: 'pri' }))) : null,
        inlineError(J.error));
      put(foot, there ? null : [h('p', { class: 'help center' }, auto ? t('The link lets you in.') : t('An admin lets you in.')),
        btn(J.busy ? (auto ? t('Joining…') : t('Asking…')) : auto ? t('Join group') : t('Ask to join'), () => void join(), { kind: 'pri', disabled: J.busy })]);
    };
  });

  // The invite link (admins): the newest live link big (QR, code, link, the owner's four words, when it ends), Share, Copy,
  // Revoke; a new one: how long (1 hour to 1 year, 7 days by default) and whether it lets people in by itself.
  const LINK_TTL = [['3600', t.k('1 hour')], ['86400', t.k('1 day')], ['604800', t.k('7 days')], ['2592000', t.k('30 days')], ['31536000', t.k('1 year')]];
  screen('group-link', {}, (gid) => {
    const body = h('div', { class: 'pad stack' });
    const L = { ttl: '604800', auto: null, shown: null, made: null };
    mount(page({ title: t('Invite link'), body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g || !isHomeG(g)) { put(body, empty(t('No such group here'), t('It may have been deleted.'))); return; }
      if (!adminOf(g) || g.status !== 'member') { put(body, empty(t('Only admins invite'), t('Ask an admin of this group for its link.'))); return; }
      L.auto ??= g.settings.join === 'open';
      const links = g.links.filter((l) => l.code).sort((a, b) => b.exp - a.exp);
      const l = links.find((x) => x.id === L.shown) ?? links[0] ?? null;
      const make = () => hact('link', async () => { L.made = await hpost('/api/groups/link', { group: gid, ttl: Number(L.ttl), approve: L.auto ? 'auto' : 'admin' }); L.shown = L.made.id; }, () => { S.groups = null; });
      const revoke = async (x) => {
        if (await ask({ title: t('Revoke this link?'), text: t('{code} stops working at once. People already in stay.', { code: x.code }), yes: t('Revoke link') })) void hact(`unlink:${x.id}`, () => hpost('/api/groups/unlink', { group: gid, id: x.id }), () => { S.groups = null; L.shown = null; });
      };
      const form = [sec(t('New link')), radios(t('Ends in'), tRows(LINK_TTL), L.ttl, (v) => { L.ttl = v; }),
        list(toggle(t('Approve automatically'), t('Off: an admin lets each person in'), L.auto, (on) => { L.auto = on; })),
        hbtn('link', l ? t('Make a new link') : t('Make link'), make, { kind: l ? '' : 'pri' })];
      put(body, noteCard(),
        l ? [h('div', { class: 'center stack', 'data-link': l.id }, qrBox(l.link ?? l.code), h('p', { class: 'code' }, l.code),
          h('p', { class: 'lead' }, t('Ends {when} · {v}', { when: inDays(l.exp), v: l.approve === 'auto' ? t('lets people in') : t('you approve each') })),
          g.owner_words ? h('p', { class: 'help' }, t('Owner\'s four words: '), wordsLine(g.owner_words)) : null,
          h('div', { class: 'btns' }, btn(t('Share'), () => share(joinMessage(g, l)), { kind: 'pri' }), btn(t('Copy link'), (ev) => copy(l.link ?? l.code, ev?.target))),
          hbtn(`unlink:${l.id}`, t('Revoke link'), () => revoke(l), { kind: 'ghost' })),
        links.length > 1 ? [sec(t('Other live links')), list(links.filter((x) => x.id !== l.id).map((x) => row({ compact: true, title: x.code, sub: t('Ends {when} · {v}', { when: inDays(x.exp), v: x.approve === 'auto' ? 'automatic' : t('you approve') }), chev: true, attrs: { 'data-link-row': x.id }, onclick: () => { L.shown = x.id; void refresh(); } })))] : null]
          : h('p', { class: 'lead' }, t('Anyone with the link or its code can ask to join. It works until it ends or you revoke it.')),
        form);
    };
  });

  // Requests (admins): who asks to join (name, four words, agent or person, when) and asks for earlier messages: Approve, Refuse.
  screen('group-requests', {}, (gid) => {
    const body = h('div', { class: 'pad stack' });
    let R = null, at = 0, rev = null;
    mount(page({ title: t('Requests'), body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g || !isHomeG(g)) { put(body, empty(t('No such group here'), t('It may have been deleted.'))); return; }
      if (!R || rev !== g.ver || Date.now() - at > 10000) { rev = g.ver; at = Date.now(); R = await backend.call('GET', `/api/groups/requests?group=${encodeURIComponent(gid)}`).catch((e) => ({ requests: [], error: e })); }
      const answer = (x, yes) => hact(`${yes ? 'ok' : 'no'}:${x.id}`, () => hpost(yes ? '/api/groups/approve' : '/api/groups/refuse', { group: gid, id: x.id }), () => { S.groups = null; R = null; });
      const cards = R.requests.map((x) => h('div', { class: 'card', 'data-request': x.id },
        row({ start: avatar(x.agent ? 'agent' : 'person', x.name, null, x.contact ? x.did : null), title: x.name, sub: x.kind === 'history' ? t('Asks for earlier messages') : [x.agent ? t('Agent') : null, x.contact ? t('Your contact') : t('Not your contact'), x.at ? when(x.at) : null].filter(Boolean).join(' · ') }),
        x.kind === 'join' && x.words ? h('p', { class: 'help' }, t('Their four words: '), wordsLine(x.words)) : null,
        h('div', { class: 'btns' }, hbtn(`ok:${x.id}`, x.kind === 'history' ? t('Send them') : t('Approve'), () => answer(x, true), { kind: 'pri' }), hbtn(`no:${x.id}`, t('Refuse'), () => answer(x, false)))));
      put(body, noteCard(), inlineError(R.error), cards.length ? cards : empty(t('Nothing waiting'), t('Requests to join show here.')),
        h('div', { class: 'center' }, hbtn('sync', t('Check now'), () => hact('sync', () => hpost('/api/groups/sync', { group: gid }), () => { S.groups = null; R = null; }), { kind: 'ghost' })));
    };
  });

  // The event history (design/groups-build.md "Built: event history"): owner and admins every kind, a moderator what it may
  // act on (kicks, bans, deletes, pins). One list grouped by day, newest first; each row one line and a second of detail.
  const EV_ROLE = { owner: t.k('the owner'), admin: t.k('an admin'), moderator: t.k('a moderator'), member: t.k('a member') };
  const onOffSay = (v) => (v ? 'on' : 'off');
  const EV_SET = {
    about: (v) => (v ? t('About: {v}', { v: String(v).split('\n')[0].slice(0, 60) }) : t('About cleared')), avatar: (v) => (v === 'set' ? t('New group picture') : t('Group picture removed')),
    channel: (v) => t('Only admins post: {onOffSay}', { onOffSay: onOffSay(v) }), join: (v) => t('Approve new links automatically: {onOffSay}', { onOffSay: onOffSay(v === 'open') }), agents: (v) => t('Agents allowed: {onOffSay}', { onOffSay: onOffSay(v) }),
    history: (v) => t('History for new members: {v}', { v: { always: t('Always'), request: t('On request'), never: t('Never') }[v] ?? v }), brake: (v) => (v === 'off' ? t('Pause agents: off') : t('Pause agents after {v} in a row', { v })),
    mod: (v) => t('Caps a day: {kicks} removals, {deletes} deletions', { kicks: v.kicks, deletes: v.deletes }), name: (v) => t('Name: {v}', { v }),
  };
  /** An event → [line, detail or null]. */
  function eventSay(e) {
    const by = e.by?.name ?? t('Someone'), to = e.target?.name ?? t('someone'), d = e.detail ?? {}, of = e.target ? t(' by {to}', { to }) : '';
    switch (e.kind) {
      case 'created': return [t('{by} created the group', { by }), d.name ?? null];
      case 'joined': return [t('{to} joined', { to }), d.approve === 'auto' ? t('By link, let in at once') : d.approve === 'admin' ? t('Approved by {by}', { by }) : t('Added by {by}', { by })];
      case 'left': return [t('{by} left', { by }), d.role && d.role !== 'member' ? t('Was {v}', { v: EV_ROLE[d.role] ? t(EV_ROLE[d.role]) : d.role }) : null];
      case 'kicked': return [t('{by} removed {to}', { by, to }), d.reason ?? null];
      case 'banned': return [t('{by} removed and banned {to}', { by, to }), d.reason ?? null];
      case 'unbanned': return [t('{by} unbanned {to}', { by, to }), null];
      case 'role': return [t('{by} made {to} {role}', { by, to, role: EV_ROLE[d.to] ? t(EV_ROLE[d.to]) : d.to }), d.from ? t('Was {v}', { v: EV_ROLE[d.from] ? t(EV_ROLE[d.from]) : d.from }) : null];
      case 'kind': return [t('{by} marked {to} as {v}', { by, to, v: d.to === 'agent' ? t('an agent') : t('a person') }), null];
      case 'name': return [t('{from} is now {to}', { from: d.from, to: d.to }), null];
      case 'handover': return [t('{by} handed the group to {to}', { by, to }), t('The owner now')];
      case 'settings': return [t('{by} changed the settings', { by }), Object.entries(d.changed ?? {}).map(([k, v]) => EV_SET[k]?.(v) ?? k).join(' · ')];
      case 'renamed': return [t('{by} renamed the group', { by }), t('{from} to {to}', { from: d.from, to: d.to })];
      case 'link': return [t('{by} made an invite link', { by }), t('{v} · until {date}', { v: d.approve === 'auto' ? t('Lets people in at once') : t('An admin approves each'), date: day(d.exp) })];
      case 'unlink': return [t('{by} revoked an invite link', { by }), null];
      case 'refused': return [t('{by} refused {to}', { by, to }), t('{v} · seen on this device only', { v: d.ask === 'history' ? t('Asked for earlier messages') : t('Asked to join') })];
      case 'renewal': return [t('{by} renewed the group key', { by }), d.full ? t('A full renewal: new keys for everyone') : null];
      case 'edited': return [t('{by} edited a message', { by }), d.count > 1 ? t('Edit {count}', { count: d.count }) : null];
      case 'deleted': return [d.own ? t('{by} deleted their message', { by }) : t('{by} deleted a message{of}', { by, of }), d.sent ? t('Sent {when}', { when: when(d.sent) }) : null];
      case 'pinned': return [t('{by} pinned a message{of}', { by, of }), null];
      case 'unpinned': return [t('{by} unpinned a message{of}', { by, of }), null];
      case 'moved': return [t('{by} moved the group', { by }), t('To {home}', { home: d.home })];
      case 'ended': return [t('{by} ended the group', { by }), null];
      default: return [`${by}: ${e.kind}`, null];
    }
  }
  const EV_ICON = { joined: 'plus', left: 'back', kicked: 'x', banned: 'x', unbanned: 'check', role: 'shield', handover: 'shield', settings: 'gear', renamed: 'pen', edited: 'pen', deleted: 'x', pinned: 'pin', unpinned: 'pin', link: 'link', unlink: 'link', refused: 'x', renewal: 'lock' };
  screen('group-events', {}, (gid) => {
    const body = h('div'), open = new Set();
    let R = null, at = 0, rev = null, limit = 100;
    mount(page({ title: t('Event history'), body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g || !isHomeG(g)) { put(body, empty(t('No such group here'), t('It may have been deleted.'))); return; }
      if (!R || rev !== `${g.ver}|${g.role}` || R.limit !== limit || Date.now() - at > 10000) {
        rev = `${g.ver}|${g.role}`; at = Date.now();
        R = await backend.call('POST', '/api/groups/events', { group: gid, limit }).then((r) => ({ ...r, limit })).catch((e) => ({ events: [], error: e, limit }));
      }
      const rowOf = (e) => {
        const [line, more] = eventSay(e), key = `${e.seq}.${e.kind}.${e.at}`, text = e.kind === 'deleted' ? e.detail?.text : undefined, shown = open.has(key);
        const sub = [hhmm(e.at), text !== undefined ? (shown ? text : t('Tap to show the deleted text')) : more].filter(Boolean).join(' · ');
        return row({ compact: true, start: icon(EV_ICON[e.kind] ?? 'clock'), title: line, sub, subCls: shown ? 'wrap' : null, attrs: { 'data-event': e.kind },
          onclick: text !== undefined ? () => { if (shown) open.delete(key); else open.add(key); R = { ...R }; void refresh(); } : undefined });
      };
      const out = [];
      let last = '', rows = [];
      for (const e of R.events ?? []) {
        const d = dayLabel(e.at);
        if (d !== last) { if (rows.length) out.push(list(rows)); out.push(sec(d)); rows = []; last = d; }
        rows.push(rowOf(e));
      }
      if (rows.length) out.push(list(rows));
      put(body, noteCard(), inlineError(R.error),
        R.full === false ? h('p', { class: 'help pad' }, t('As a moderator you see removals, bans, deletions and pins.')) : null,
        out.length ? out : R.error ? null : empty(t('Nothing yet'), t('Joins, removals, deletions and changes show here from when this device read them.')),
        R.more ? h('div', { class: 'center' }, btn(t('Show older'), () => { limit = Math.min(500, limit + 100); void refresh(); }, { kind: 'ghost' })) : null,
        (R.events ?? []).length ? h('p', { class: 'help pad' }, t('From what this device read. Deleted texts are not kept.')) : null);
    };
  });

  /** Group info of a home group: who is in it and their roles, the invite link, requests, settings, Leave; the owner's Hand over and Delete. */
  function homeInfo(g, gid) {
    const admin = adminOf(g) && g.status === 'member', owner = g.role === 'owner' && g.status === 'member';
    const call = (key, path, b, after) => hact(key, () => hpost(path, { group: gid, ...b }), (r) => { S.groups = null; return after?.(r); });
    // What I may do to a member (group2.mjs authorize): the owner anything; an admin moderators and members; a moderator members.
    const canKick = (m) => g.status === 'member' && !m.me && m.role !== 'owner' && (g.role === 'owner' || (g.role === 'admin' && m.role !== 'admin') || (g.role === 'moderator' && m.role === 'member'));
    const memberSheet = (m) => {
      const rows = [];
      if (owner && m.role !== 'admin') rows.push(row({ compact: true, title: t('Make admin'), sub: agentM(m) ? t('Your own agent only: it can approve and remove') : t('Can invite, approve and remove'), onclick: () => closeSheet().then(() => call('role', '/api/groups/role', { member: m.did, role: 'admin' })) }));
      if (admin && m.role !== 'moderator' && m.role !== 'owner' && (owner || m.role !== 'admin')) rows.push(row({ compact: true, title: t('Make moderator'), sub: t('Can remove members and delete messages'), onclick: () => closeSheet().then(() => call('role', '/api/groups/role', { member: m.did, role: 'moderator' })) }));
      if (admin && (m.role === 'moderator' || (owner && m.role === 'admin'))) rows.push(row({ compact: true, title: t('Make member'), sub: t('No longer {v}', { v: m.role === 'admin' ? t('an admin') : t('a moderator') }), onclick: () => closeSheet().then(() => call('role', '/api/groups/role', { member: m.did, role: 'member' })) }));
      if (owner && m.role === 'admin') rows.push(row({ compact: true, title: t('Hand over to {name}', { name: m.name }), sub: t('They become the owner; you stay an admin'), onclick: () => closeSheet().then(() => handOver(m)) }));
      if (canKick(m)) {
        rows.push(row({ compact: true, title: h('span', { class: 'danger' }, t('Remove {name}', { name: m.name })), sub: t('They can join again with a link'), onclick: async () => { await closeSheet(); if (await ask({ title: t('Remove {name} from {name2}?', { name: m.name, name2: g.name }), text: t('They keep what was said before and read nothing new.'), yes: t('Remove {name}', { name: m.name }) })) void call('kick', '/api/groups/kick', { member: m.did }); } }));
        rows.push(row({ compact: true, title: h('span', { class: 'danger' }, t('Remove and ban {name}', { name: m.name })), sub: t('They cannot join again until unbanned'), onclick: async () => { await closeSheet(); if (await ask({ title: t('Remove and ban {name}?', { name: m.name }), text: t('They read nothing new and cannot join again. An admin can unban them.'), yes: t('Remove and ban') })) void call('kick', '/api/groups/kick', { member: m.did, bar: true }); } }));
      }
      if (ownMember(m)) rows.unshift(row({ compact: true, start: icon('agent'), title: t('Its page'), sub: t('Settings, session, allowance'), chev: true, onclick: () => closeSheet().then(() => openAgent(m.did)) }));
      if (!rows.length) return;
      sheet({ title: memberName(m), lead: [memberSub(m), m.contact ? t('Your contact') : null].filter(Boolean).join(' · ') || t('Member'), body: [list(rows)] });
    };
    const handOver = async (m) => {
      if (await ask({ title: t('Hand {name} over to {name2}?', { name: g.name, name2: m.name }), text: t('{name} becomes the owner and pays for it at its relay. You stay an admin.', { name: m.name }), yes: t('Hand over'), danger: false })) void call('handover', '/api/groups/handover', { member: m.did });
    };
    const pickHandOver = () => {
      const admins = g.members.filter((m) => m.role === 'admin');
      sheet({ title: t('Hand over'), lead: admins.length ? t('To an admin: they become the owner.') : t('Make someone admin first: only an admin can become the owner.'),
        body: [list(admins.map((m) => row({ compact: true, start: avatar(agentM(m) ? 'agent' : 'person', m.name, null, m.contact ? m.did : null), title: m.name, onclick: () => closeSheet().then(() => handOver(m)) })))] });
    };
    const member = (m) => row({ compact: true, start: avatar(agentM(m) || ownMember(m) ? 'agent' : 'person', memberName(m), null, m.me ? 'me' : m.contact ? m.did : null), title: memberName(m), sub: memberSub(m),
      attrs: { 'data-member': m.did }, onclick: m.me ? undefined : !(admin || canKick(m)) && ownMember(m) ? () => openAgent(m.did) : () => memberSheet(m), chev: !m.me && (admin || canKick(m) || ownMember(m)) });
    const order = { owner: 0, admin: 1, moderator: 2, member: 3 };
    const members = [...g.members].sort((a, b) => order[a.role] - order[b.role] || String(a.name).localeCompare(String(b.name)));
    const st = g.settings ?? {}, brakeOn = st.brake !== 'off', n = brakeOn ? st.brake : 20;
    const set = (key, value) => call(`set:${key}`, '/api/groups/set', { key, value });
    const live = g.links.filter((l) => l.code);
    return [noteCard(),
      // The picture: an admin sets the group's own for everyone (step 7); a member one on this device only, as before.
      h('div', { class: 'pad ident' }, admin ? h('button', { type: 'button', class: 'avbtn', 'aria-label': t('Group picture'), title: t('Group picture'), onclick: () => pictureSheet(gid, g.name, { group: true }) }, avatar('group', g.name, 'lg', gid))
        : picButton('group', g.name, gid, t('Picture for {name}', { name: g.name })), h('h3', null, g.name),
        h('p', { class: 'help' }, g.home_own ? t('A group at your relay') : t('A group at {home}', { home: g.home })), st.about ? h('p', { class: 'about', 'data-about': '' }, st.about) : null),
      homeCards(g, gid),
      admin ? list(row({ compact: true, start: icon('people'), title: t('Add people'), sub: t('Your contacts, invited in your chats'), chev: true, attrs: { 'data-add': gid }, onclick: () => go('group-new', gid) }),
        row({ compact: true, start: icon('plus'), title: t('Invite link'), sub: live.length ? t('{length} live · {code}', { length: live.length, code: live[0].code }) : t('Share a link or QR'), chev: true, attrs: { 'data-invite': gid }, onclick: () => go('group-link', gid) }),
        row({ compact: true, start: icon('people'), title: t('Requests'), sub: g.requests ? t('{requests} waiting', { requests: g.requests }) : t('None waiting'), end: g.requests ? h('span', { class: 'count' }, String(g.requests)) : null, chev: true, onclick: () => go('group-requests', gid) })) : null,
      // The event history: the owner and admins (an ended group too), moderators.
      ['owner', 'admin', 'moderator'].includes(g.role) && ['member', 'closed'].includes(g.status) ? list(row({ compact: true, start: icon('clock'), title: t('Event history'),
        sub: adminOf(g) ? t('Joins, removals, deletions, changes') : t('Removals, bans, deletions, pins'), chev: true, attrs: { 'data-events': gid }, onclick: () => go('group-events', gid) })) : null,
      sec(t('Members · {length}', { length: g.members.length })), list(members.map(member)),
      admin && g.barred.length ? [sec(t('Banned')), list(g.barred.map((b) => row({ compact: true, title: b.name ?? t('Someone'), sub: wordsLine(b.words), attrs: { 'data-barred': b.did },
        end: hbtn(`unbar:${b.did}`, t('Unban'), () => call(`unbar:${b.did}`, '/api/groups/unbar', { member: b.did })) })))] : null,
      g.status === 'member' ? [sec(t('Settings')), h('div', { class: 'list' },
        toggle(t('Only admins post'), admin ? t('Members read and react') : t('Set by an admin'), st.channel === true, (on) => set('channel', on ? 'on' : 'off'), { disabled: !admin }),
        toggle(t('Approve new links automatically'), admin ? t('The default for links made from now on') : t('Set by an admin'), st.join === 'open', (on) => set('join', on ? 'open' : 'request'), { disabled: !admin }),
        toggle(t('Pause agents after {n} in a row', { n }), admin ? t('Stops agents talking in circles until a person writes') : t('Set by an admin'), brakeOn, (on) => set('brake', on ? n : 'off'), { disabled: !admin }),
        toggle(t('Agents allowed'), owner ? t('Off: no agent can join') : t('Set by the owner'), st.agents !== false, (on) => set('agents', on ? 'on' : 'off'), { disabled: !owner }),
        notifRow(g, gid, () => { S.groups = null; }),
        admin ? row({ compact: true, title: t('Rename'), sub: g.name, chev: true, onclick: () => renameSheet(t('Rename {name}', { name: g.name }), g.name, (name) => hpost('/api/groups/rename', { group: gid, name }).then(() => { S.groups = null; })) }) : null,
        admin ? row({ compact: true, title: t('About'), sub: st.about ? st.about.split('\n')[0].slice(0, 60) : t('A line or two for members'), chev: true, attrs: { 'data-about-edit': '' }, onclick: () => aboutSheet(g, gid) }) : null),
      sec(t('History for new members')), owner ? radios(t('History for new members'), [['always', t('Always'), t('They read what the relay still keeps')], ['request', t('On request'), t('An admin sends it when asked')], ['never', t('Never'), t('They read from when they join')]], st.history ?? 'request', (v) => set('history', v))
        : h('p', { class: 'help pad' }, { always: t('New members read what the relay still keeps.'), request: t('New members can ask an admin for earlier messages.'), never: t('New members read from when they join.') }[st.history ?? 'request'] ?? ''),
      !admin && st.history === 'request' ? h('div', { class: 'pad' }, hbtn('history', t('Ask for earlier messages'), () => call('history', '/api/groups/history', {}, () => toast(t('Asked: an admin sends them'))))) : null] : null,
      g.status === 'member' ? h('div', { class: 'pad stack' },
        owner ? btn(t('Hand over'), pickHandOver) : null,
        owner ? null : hbtn('leave', t('Leave group'), async () => { if (await ask({ title: t('Leave {name}?', { name: g.name }), text: t('You stop getting its messages. A link lets you back in.'), yes: t('Leave group'), no: t('Stay') })) void call('leave', '/api/groups/leave', {}); }, { kind: 'danger' }),
        owner ? hbtn('end', t('Delete group'), async () => { if (await ask({ title: t('Delete {name} for everyone?', { name: g.name }), text: t('Nobody can write in it any more. Members keep what they read. This cannot be undone.'), yes: t('Delete group') })) void call('end', '/api/groups/end', {}); }, { kind: 'danger' }) : null)
        : null];
  }

  /** About (an admin): up to 500 characters, everyone in the group reads it under its name. */
  function aboutSheet(g, gid) {
    const box = h('textarea', { rows: '4', maxlength: '500', 'aria-label': t('About') }), say = h('div');
    box.value = g.settings?.about ?? '';
    const save = async () => {
      try { await hpost('/api/groups/set', { group: gid, key: 'about', value: box.value.trim() }); S.groups = null; await closeSheet(); toast(t('Saved')); await poll(); } catch (e) { put(say, inlineError(e)); }
    };
    sheet({ title: t('About'), lead: t('Everyone in the group reads it. Up to 500 characters.'), body: [h('div', { class: 'pad stack' }, box, say, btn(t('Save'), save, { kind: 'pri' }))] });
    box.focus?.();
  }
  // New group, and the same screen as Add people (arg: a gid): a name (new only), then the contacts with a tick
  // each: own agents first (preselected when at most three), people, quiet ones last and unticked; "n of 8".
  // Roles are preset (own agents agent, everyone else a person), the pause at its default: both under the group's info.
  screen('group-new', {}, (addTo) => {
    const adding = typeof addTo === 'string', ticked = new Set(), boxes = new Map();
    const nameIn = input({ maxlength: '40', placeholder: t('Trip to Porto') }), body = h('div'), counter = h('div', { class: 'help center', 'aria-live': 'polite' });
    const peopleList = h('div', { class: 'list' }), agentList = h('div', { class: 'list' }), rowsOf = new Map();
    let filled = false;
    // Add people: someone not in my contacts pairs through a group code and joins (POST /api/invite {group}).
    const GC = { inv: null, busy: false, error: null }, codeCard = h('div', { class: 'card' });
    const makeGroupCode = async () => {
      GC.busy = true; GC.error = null; await refresh();
      try { GC.inv = await started('POST', '/api/invite', { group: addTo }); } catch (e) { GC.error = e; }
      GC.busy = false; await refresh();
    };
    const drawCode = () => {
      const inv = GC.inv, live = inv && (inv.short_exp ?? inv.exp) > relayNow(), shown = inv?.short ?? inv?.code;
      if (live) {
        put(codeCard, h('div', { class: 'center stack' }, h('p', { class: inv.short ? 'code' : 'mono' }, shown), h('p', { class: 'help' }, t('Works once, for '), countdown(inv.short_exp ?? inv.exp)),
          h('div', { class: 'btns' }, btn(t('Share'), () => share(pairMessage(shown, inv.short_exp ?? inv.exp)), { kind: 'pri' }), btn(t('Copy'), () => copy(shown)))));
        return;
      }
      put(codeCard, h('p', null, t('Make a group code. Whoever uses it pairs with you and joins the group.')), inlineError(GC.error),
        h('div', { class: 'btns' }, btn(GC.busy ? t('Making…') : inv ? t('Make a new group code') : t('Make a group code'), makeGroupCode, { disabled: GC.busy })));
    };
    const goBtn = btn(adding ? t('Add') : t('Create group'), null, { kind: 'pri' });
    mount(page({ title: adding ? t('Add people') : t('New group'), body: [adding ? null : h('div', { class: 'pad' }, field(t('Group name'), nameIn)), body], foot: [counter, goBtn] }));
    const contactsOf = () => {
      const { mine, contacts } = S.snap.groups;
      return [...mine.map((c) => ({ c, own: true })), ...contacts.filter((c) => c.tier !== 'quiet').map((c) => ({ c, own: false })), ...contacts.filter((c) => c.tier === 'quiet').map((c) => ({ c, own: false }))];
    };
    nameIn.addEventListener('input', () => refresh());
    goBtn.addEventListener('click', () => {
      const all = contactsOf(), members = [...ticked], humans = members.filter((d) => !all.find((x) => x.c.did === d)?.own);
      goBtn.disabled = true;
      void act(() => (adding ? backend.call('POST', '/api/groups/add', { group: addTo, members, humans }) : backend.call('POST', '/api/groups/create', { name: nameIn.value.trim(), members, humans })),
        (r) => {
          S.groups = null;
          if (adding) return back();
          // The chat at once, in place of this screen: Back from it goes to the list.
          S.made = { gid: r.group.gid, n: r.group.members.length };
          return swap('group', r.group.gid);
        });
    });
    return async () => {
      put(counter, noteCard());
      if (!S.snap) return;
      const G = await groupsNow(), tx = G.tier ?? { members: 8, groups: 3 }, g = adding ? groupBy(addTo) : null;
      if (adding && !g) { put(body, empty(t('No such group here'), t('It may have been left.'))); return; }
      const inIt = new Set(g ? g.members.map((m) => m.did) : []), have = g ? g.members.length : 1;
      const all = contactsOf().filter(({ c }) => !c.revoked);
      if (!filled) {
        filled = true;
        const own = all.filter((x) => x.own && !inIt.has(x.c.did));
        if (!adding && own.length <= 3) for (const x of own) ticked.add(x.c.did);
        if (!adding) nameIn.focus?.();
      }
      const pick = ({ c, own }) => {
        const was = inIt.has(c.did);
        let box = boxes.get(c.did);
        if (!box) {
          box = h('input', { type: 'checkbox', 'aria-label': c.name });
          box.addEventListener('change', () => { if (box.checked) ticked.add(c.did); else ticked.delete(c.did); void refresh(); });
          boxes.set(c.did, box);
        }
        box.checked = was || ticked.has(c.did);
        box.disabled = was;
        const key = `${c.did} ${c.name} ${was}`;
        if (rowsOf.get(c.did)?.key !== key) rowsOf.set(c.did, { key, el: h('label', { class: 'row compact' }, avatar(own ? 'agent' : kindOf(c), c.name, null, c.did), h('span', { class: 'mid' }, h('b', null, c.name), h('small', null, was ? t('in it') : own ? [h('span', { class: 'kind' }, t('Agent')), t(' · yours')] : kindOf(c) === 'agent' ? [h('span', { class: 'kind' }, t('Agent')), c.link?.linked_by && contactBy(c.link.linked_by) ? ` · ${contactBy(c.link.linked_by).name}'s` : ''] : c.tier === 'quiet' ? t('quiet') : '')), box) });
        return rowsOf.get(c.did).el;
      };
      const own = all.filter((x) => x.own), others = all.filter((x) => !x.own);
      put(peopleList, others.map(pick)); put(agentList, own.map(pick));
      // A home group (step 8): those ticked are invited over your chats; someone else joins by its link.
      const homeG = adding && isHomeG(g);
      if (adding && !homeG) drawCode();
      put(body, all.length === 0 && !adding ? empty(t('No contacts yet'), t('A group is made of your contacts. Pair with someone first.'), btn(t('Start a chat'), openNewChat, { kind: 'pri' })) : null,
        adding && all.length ? sec(t('From your contacts')) : null,
        others.length ? [adding ? null : sec(t('People')), peopleList] : null, own.length ? [sec(t('Agents')), agentList] : null,
        adding ? [sec(t('Someone not in your contacts')), homeG ? list(row({ compact: true, start: icon('plus'), title: t('Invite link'), sub: t('Share a link or QR'), chev: true, onclick: () => go('group-link', addTo) })) : codeCard] : null);
      const n = have + ticked.size;
      put(counter, noteCard(), h('span', { class: n > tx.members ? 'warn' : null }, t('{n} of {members}', { n, members: tx.members })));
      goBtn.disabled = ticked.size === 0 || n > tx.members || (!adding && nameIn.value.trim() === '');
      if (adding) goBtn.textContent = ticked.size === 0 ? t('Add people') : t.n(ticked.size, 'Add 1 person', 'Add {n} people');
    };
  });

  // ================================================================ AGENTS (ENROL.md): the keeper's workers; enrol one; its page
  const WHERE = { remote: t.k('on another machine'), here: t.k('on this machine'), device: t.k('a device') };
  // Enrol is ready when there is a keeper root and the seat is here (worker indices are given there).
  const canEnrol = (W) => W?.keeper === true && W.seat !== 'elsewhere';
  // ---- the keeper (UI-API.md "Keeper"): the allowances, the limits per agent and the payment requests, where sigelo-spend
  // runs. `here`: this computer's keeper, read and written; `elsewhere` (this app), `none`, `unreadable`: set on that computer.
  async function keeperNow(force = false) {
    if (!force && S.keeper && Date.now() - S.keeperAt < 10000) return S.keeper;
    try { S.keeper = await backend.call('GET', '/api/keeper'); } catch (e) { S.keeper = { state: e.status === 404 ? 'elsewhere' : 'error', error: e }; }
    S.keeperAt = Date.now();
    return S.keeper;
  }
  const keeperHere = () => (S.keeper?.state === 'here' ? S.keeper : null);
  const policyOf = (i) => keeperHere()?.agents.find((a) => a.worker === i) ?? null;
  const keeperById = (id) => keeperHere()?.keepers.find((k) => k.id === id) ?? null;
  const requestsOf = (i) => (keeperHere()?.requests ?? []).filter((r) => i === undefined || r.worker === i);
  // Amounts: the keeper's atomic units (12 decimals) as XMR, at least two decimals ("0.12", "0.004"); typed XMR back to atomic.
  const PICO = 10n ** 12n;
  function xmr(a) {
    let n;
    try { n = BigInt(a); } catch { return '?'; }
    const f = (n % PICO).toString().padStart(12, '0').replace(/0+$/, '');
    return `${n / PICO}.${f.length < 2 ? f.padEnd(2, '0') : f}`;
  }
  const atomicOf = (s) => {
    const m = /^\s*(\d{1,7})(?:[.,](\d{0,12}))?\s*$/.exec(String(s ?? ''));
    return m ? String(BigInt(m[1]) * PICO + BigInt((m[2] ?? '').padEnd(12, '0') || '0')) : null;
  };
  const PERIODS = [[86400, t.k('A day'), t.k('today')], [604800, t.k('A week'), t.k('this week')], [2592000, t.k('A month (30 days)'), t.k('this month')], [3600, t.k('An hour'), t.k('this hour')]];
  const periodWord = (s) => (PERIODS.find(([v]) => v === s) ? t(PERIODS.find(([v]) => v === s)[2]) : null) ?? t('in {round} h', { round: Math.round(s / 3600) });
  const allowanceText = (a) => t('{amount} of {amount2} XMR {periodWord}', { amount: xmr(a.spent), amount2: xmr(a.per_period_max), periodWord: periodWord(a.period_seconds) });
  const asksText = (a) => (a.approval_above === null ? t('Never asks you') : a.approval_above === '0' ? t('Asks you every time') : t('Asks you above {amount} XMR', { amount: xmr(a.approval_above) }));
  const meter = (spent, cap) => {
    let pct = 0;
    try { const c = BigInt(cap); pct = c > 0n ? Number((BigInt(spent) * 100n) / c) : 0; } catch {}
    const bar = h('i'); bar.style.width = `${Math.min(100, pct)}%`;
    return h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': String(Math.min(100, pct)), 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar);
  };
  /** Where the limits are when this page cannot set them: said once, plainly (the keeper's state). */
  function keeperAway(K) {
    // Where it runs: the computer this profile is paired to, or how to pair one.
    const where = K?.via?.computer ? h('p', { class: 'help', 'data-keeper-via': '' }, t('Its keeper runs on {computer}.{v}', { computer: K.via.computer, v: K.via.error ? ` ${K.via.error}` : '' }))
      : K?.via === null ? h('p', { class: 'help', 'data-keeper-via': '' }, t('Pair the computer that runs the keeper: Me → Devices and computers.')) : null;
    if (K?.state === 'elsewhere') return h('div', { class: 'card' }, h('p', null, t('Set this on the computer that runs the keeper.')), h('p', { class: 'help' }, t('Allowances and limits live with the keeper (sigelo-spend), not in this app.')), where);
    if (K?.state === 'none') return h('div', { class: 'card' }, h('p', null, t('No keeper on this computer.')), h('p', { class: 'help' }, t('Set allowances on the computer that runs the keeper (sigelo-spend).')));
    if (K?.state === 'unreadable') return h('div', { class: 'card warn' }, h('p', null, t('This page can\'t read the keeper here.')), h('p', { class: 'help' }, K.detail));
    if (K?.state === 'error') return h('div', { class: 'card warn' }, inlineError(K.error));
    return null;
  }
  // An agent's last activity, newest first, from what the page already has: requests waiting, its last message, presence.
  function activityOf(w) {
    const c = w.contact ? contactBy(w.contact) : null, out = [];
    for (const r of requestsOf(w.worker)) out.push({ at: r.iat, title: t('Asked to pay {amount} XMR', { amount: xmr(r.amount) }), sub: t('{v} · waiting for you', { v: r.purpose || t('no reason given') }), go: () => go('approve', { keeper: r.keeper, nonce: r.nonce }) });
    // Money sent to its address (the keeper's owner view: its account's transfers in).
    for (const tx of (walletOn() ? policyOf(w.worker)?.incoming : null) ?? []) {
      out.push({ at: tx.ts, title: t('Received {amount} XMR', { amount: xmr(tx.amount) }), sub: tx.status === 'pool' ? t('Arriving: not in a block yet') : tx.status === 'locked' ? t('In its account, locked for about 20 minutes') : t('In its account') });
    }
    if (c?.last) out.push({ at: c.last.at, title: c.last.dir === 'out' ? t('You wrote to it') : t('Messaged you'), sub: c.last.text, go: () => go('chat', c.did) });
    const seen = w.online ? null : w.last_seen ?? c?.last_seen ?? null;
    if (seen) out.push({ at: seen, title: t('Last seen online'), sub: ago(seen) });
    if (w.at) out.push({ at: w.at, title: t('Enrolled'), sub: WHERE[w.placed] ? t(WHERE[w.placed]) : w.placed });
    return out.sort((a, b) => b.at - a.at);
  }
  /**
   * What an unfinished enrolment waits for, from its state and this profile's connection (0.1.16: it said
   * "enrolling" for ever while the phone was offline). null: nothing it waits for (expired, failed, done).
   */
  function enrolWaits(en) {
    if (!en || !['code', 'words', 'sending', 'waiting'].includes(en.state)) return null;
    if (offline()) return t('Not connected: the agent cannot reach you');
    // Its key's send failed (needs_send): this page sends it again; one from before a restart: the machine asks again (UI-API.md).
    if (en.needs_send) return t('Sending the key');
    if (en.state === 'waiting') return t('Waiting for the machine to ask again');
    if (en.state === 'sending') return t('Sending its key');
    if (en.state === 'words' && en.words) return en.words_ok === true ? t('Sending its key') : t('Compare the four words');
    return t('Waiting for the agent to answer the code');
  }
  // The same, as a status line: "…" while it goes on, a full stop when offline; "Not finished" when nothing is known.
  const enrolLine = (en) => { const tx = enrolWaits(en); return tx === null ? t('Not finished') : offline() ? `${tx}.` : `${tx}…`; };
  function workerRow(w, tap = true) {
    const en = w.enrolling, waiting = w.status === 'pending' && en?.state === 'code' && en.exp > relayNow();
    const off = offline();
    const comparing = w.status === 'pending' && en?.state === 'words' && en.confirm_words && en.words_ok === null && en.words;
    const state = w.status === 'revoked' ? t('Revoked {v}', { v: w.revoked ? day(w.revoked) : '' }).trim()
      : waiting && !off ? [t('Waiting for its code · '), countdown(en.exp), ' left']
        : w.status === 'pending' ? enrolLine(en) : w.online ? t('Online') : w.last_seen ? t('Last seen {ago}', { ago: ago(w.last_seen) }) : t('Enrolled');
    // A device says what it is; an agent how it works (its model and effort, once its host said them; mockup 06).
    const how = w.placed === 'device' ? t('a device{v}', { v: w.rank === 'full' ? t(' that holds your identity') : '' }) : agentHow(w.contact ? contactBy(w.contact) : null);
    // With Wallet on, the allowance on a line of its own, with the wallet's sync state as the Wallet tab says it.
    const a = walletOn() && w.status === 'enrolled' ? policyOf(w.worker) : null, sw = a ? syncWords() : null;
    return row({ start: waiting ? h('span', { class: 'av ag', 'aria-hidden': 'true' }, icon('clock')) : avatar('agent', agentName(w), null, w.contact), title: agentName(w), attrs: { 'data-worker': String(w.worker) },
      sub: [w.status === 'enrolled' ? [h('span', { class: `dot sm${w.online ? '' : ' off'}` }), ' '] : null, state, w.status === 'revoked' || waiting || !how ? '' : ` · ${how}`,
        comparing ? h('span', { class: 'line', 'data-pairing-words': '' }, wordsLine(en.words)) : null,
        a ? h('span', { class: 'line' }, allowanceText(a)) : null, a && sw ? h('span', { class: `line${synced() ? '' : ' stale'}`, 'data-sync': walletReady()?.sync?.state }, sw) : null],
      chev: tap,
      onclick: tap ? () => (w.status === 'pending' && en ? go('enrol', { id: en.id }) : go('agent', w.worker)) : undefined });
  }
  /**
   * Add an agent (the rule since 2026-12-02): "Enrol" is for an agent of mine whose key derives from my root (the keeper's
   * workers: enrolment gives it a derived key); "Add" for everyone else's (an agent not derived from mine, or a person's), by a
   * code or a link. Enrolling needs the keeper here (canEnrol); else that row says where.
   */
  function openAddAgent() {
    const W = S.workers, can = canEnrol(W);
    const why = can ? t('Its key comes from my words') : W?.seat === 'elsewhere' ? t('Its key comes from my words: enrol it on the device that signs in as you')
      : t('Its key comes from my words: make or restore your identity from them first');
    sheet({ title: t('Add an agent'), body: [list(
      row({ start: icon('agent'), title: t('Enrol one of mine'), sub: why, chev: can, cls: can ? '' : 'dim', onclick: can ? () => go('enrol') : undefined, attrs: { 'data-add': 'enrol' } }),
      row({ start: icon('link'), title: t('Add someone\'s agent'), sub: t('With a code or a link'), chev: true, onclick: () => go('enter-code'), attrs: { 'data-add': 'code' } }))] });
  }
  /** An own agent that is no worker of my keeper (paired as mine, hosted on this machine): online, how it works; its page. */
  function ownAgentRow(c) {
    const how = agentHow(c), live = c.online === true ? t('Online') : c.last_seen ? t('Last seen {ago}', { ago: ago(c.last_seen) }) : null;
    return row({ start: avatar('agent', c.name, null, c.did), title: c.name, attrs: { 'data-own-agent': c.did }, chev: true, onclick: () => go('agent', c.did),
      sub: [live ? [h('span', { class: `dot sm${c.online ? '' : ' off'}` }), ' ', live] : null, live && how ? ' · ' : null, how || (live ? null : t('Your agent'))] });
  }
  // ---- The Agents tab (UX review 6, mockup 06): every agent you talk to. Yours (the keeper's workers and the agents paired as
  // yours; online, the model and the allowance on the row), Friends' agents, Waiting for you; one "Add an agent". The keeper and
  // the 25 words are said only in the empty state, in plain words.
  screen('agents', { tab: 'agents' }, () => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const head = h('div'), lst = h('div'), fab = fabBtn(t('Add an agent'), openAddAgent);
    mount(page({ title: t('Agents'), tab: 'agents', body: [head, lst], fab }));
    return async () => {
      put(head, statusCards(), noteCard());
      const [W] = await Promise.all([workersNow(true), keeperNow(), walletNow()]), all = W.workers ?? [], K = keeperHere();
      const live = all.filter((w) => w.status !== 'revoked'), gone = all.filter((w) => w.status === 'revoked');
      // Mine that are no worker here: paired as mine, or hosted on this machine.
      const loose = allContacts().filter((c) => ownAgent(c) && !workerOf(c.did) && c.status !== 'blocked');
      const name = (r) => all.find((w) => w.worker === r.worker)?.name ?? r.agent;
      // Waiting for you: a payment above its limit waiting for Approve or Refuse; an enrolment waiting for its four words.
      const asks = (K?.requests ?? []).map((r) => row({ start: avatar('agent', name(r)), title: t('{name} asks to pay {amount} XMR', { name: name(r), amount: xmr(r.amount) }), sub: r.purpose || t('No reason given'), subCls: 'warn',
        end: [short(r.iat), h('span', { class: 'count', 'aria-label': t('Waiting for you') }, '1')], attrs: { 'data-request': r.nonce }, onclick: () => go('approve', { keeper: r.keeper, nonce: r.nonce }) }));
      const words = live.filter((w) => w.enrolling?.state === 'words' && w.enrolling.confirm_words && w.enrolling.words_ok === null && w.enrolling.words)
        .map((w) => row({ start: avatar('agent', w.name), title: w.name, sub: t('Compare the four words to finish'), subCls: 'warn', chev: true, onclick: () => go('enrol', { id: w.enrolling.id }) }));
      // Friends' agents: the ones a person introduced to you, paired or offered.
      const theirs = allContacts().filter((c) => kindOf(c) === 'person').flatMap((p) => { const A = theirAgents(p); return [
        A.paired.map((a) => row({ start: avatar('agent', a.name, null, a.did), title: a.name, sub: [t('{name}\'s agent', { name: p.name }), a.link?.purpose].filter(Boolean).join(' · '), chev: true, attrs: { 'data-their-agent': a.did }, onclick: () => go('chat', a.did) })),
        A.offered.map((x) => row({ start: avatar('agent', x.peer_name ?? 'agent'), title: x.peer_name ?? t('An agent'), sub: t('{name} offers it{v}', { name: p.name, v: x.purpose ? `: ${x.purpose}` : '' }), end: tbtn(t('Add'), () => go('requests')) }))]; });
      // None of mine yet: the only place that says where an own agent's key comes from (the 25 words, the keeper), plainly.
      const none = live.length === 0 && loose.length === 0;
      const why = W.seat === 'elsewhere' ? t('Another device signs in as you: enrol your agents there.')
        : W.keeper ? t('An agent of yours acts as you: it chats, books and pays from an allowance you set. Its key comes from your 25 words, so only you can make one.')
          : LOCAL ? t('An agent of yours gets its key from your 25 words. Make a new identity, or restore yours from your 25 words, to enrol one from this phone.')
            : t('An agent of yours gets its key from your 25 words: make the keeper once on this computer with sigelo-agent keeper --from-words.');
      put(lst,
        W.error ? h('div', { class: 'card warn' }, h('p', null, W.error.check === 'scope' ? t('This control may not list the agents.') : plain(W.error))) : null,
        sec(t('Yours')),
        none ? h('div', { 'data-agents-empty': '' }, empty(t('No agents of yours yet'), why))
          : [list(live.map(workerRow), loose.map(ownAgentRow)), h('p', { class: 'pad help flushtop' }, t('Tap one: settings, session, allowance, history.'))],
        sec(t('Friends\' agents')),
        list(theirs) ?? h('p', { class: 'help pad', 'data-their-agents': 'none' }, t('None yet. Once a friend introduces their agent to you, it shows here.')),
        asks.length || words.length ? [sec(t('Waiting for you')), list(asks, words)] : null,
        // Revoked stays revoked (never trusted again), folded away; Enrol again makes a new code under the same name: a new
        // worker, a new key, as enrolling does. Its own width (it was squeezed to "Enr…"); none once that name is in Yours.
        gone.length ? h('details', { class: 'more', 'data-revoked': '' }, h('summary', null, t('Revoked ({length})', { length: gone.length })), list(gone.map((w) => {
          const r = workerRow(w, false), again = canEnrol(W) && w.placed !== 'device' && !live.some((x) => x.name === w.name);
          return h('div', { class: 'row-with' }, r, again ? btn(t('Enrol again'), () => go('enrol', { name: w.name }), { kind: 'ghost', auto: true }) : null);
        }))) : null);
    };
  });

  // Enrol an agent (ENROL.md; the mock's four taps): a name and how much to trust it, then one code for the agent,
  // ten minutes, once; then the four words (its key waits for "They match"), then ready.
  // Cancel an enrolment in any state but code (that one has "Cancel this code"), the four words' screen included:
  // POST /api/agents/cancel (0.1.17: a stale "k (enrolling)" could not be removed). Its key gone already: the agent is
  // revoked, else it leaves the list; its machine, finishing later, is refused (enrol_cancelled).
  async function cancelEnrol(en, name) {
    if (await ask({ title: t('Cancel the enrolment of {name}?', { name }), text: t('The code stops working and nothing more is sent to it; if its machine finishes later, it is refused. If its key went already, it is revoked.'), yes: t('Cancel enrolment'), no: t('Keep waiting') })) {
      void act(() => backend.call('POST', '/api/agents/cancel', { id: en.id }), () => { S.workersAt = 0; home('agents'); });
    }
  }
  const TRUST = [['own', t.k('Works for me'), t.k('Its messages shown in full. For agents you run.')], ['quiet', t.k('Reads the web'), t.k('Low trust: you read it when you choose.')]];
  // How long the code works (a local model can take 2 to 45 minutes to run the command).
  const LIFE = [['600', t.k('10 minutes'), t.k('An agent that answers at once.')], ['3600', t.k('1 hour'), t.k('A slow or busy agent.')], ['86400', t.k('24 hours'), t.k('A local model on a busy machine.')]];
  screen('enrol', { secret: true }, (arg) => {
    const E = { id: arg?.id ?? null, first: null, busy: false, error: null, tier: 'own', ttl: 600 };
    const nameIn = input({ autocapitalize: 'none', maxlength: '64', placeholder: t('notes'), 'data-keep': '' });
    if (typeof arg?.name === 'string') nameIn.value = arg.name;   // Enrol again (a revoked agent's name): a new code, a new key
    const body = h('div', { class: 'pad stack' }), foot = h('div'), title = h('h1', null, t('Enrol an agent')), say = h('div');
    const trust = radios(t('Trust'), tRows(TRUST), 'own', (tx) => { E.tier = tx; trustLine.textContent = t('Trust: {v}', { v: t(TRUST.find(([v]) => v === tx)[1]).toLowerCase() }); });
    const trustLine = h('summary', null, t('Trust: works for me'));
    const life = radios(t('Code works for'), tRows(LIFE), '600', (tx) => { E.ttl = Number(tx); lifeLine.textContent = t('Code works for {v}', { v: t(LIFE.find(([v]) => v === tx)[1]) }); });
    const lifeLine = h('summary', null, t('Code works for 10 minutes'));
    const form = h('div', { class: 'stack' }, h('p', { class: 'lead' }, t('Enrolling gives an AI agent its own key under your identity. It then acts as you, within the limits you set.')),
      field(t('Agent name'), nameIn, t('Lowercase letters, digits, - and _.')), h('details', { class: 'more' }, trustLine, trust), h('details', { class: 'more' }, lifeLine, life), say);
    mount(page({ who: title, body: [body], foot: [foot] }));
    const keep = (id) => { S.stack[S.stack.length - 1].arg = id ? { id } : undefined; if (ours()) H.replaceState(stateOf(S.stack.length - 1), ''); };
    const reset = () => { E.id = null; E.first = null; keep(null); return refresh(); };
    const make = async () => {
      E.busy = true; E.error = null; await refresh();
      try {
        const r = await started('POST', '/api/agents/enrol-code', { name: nameIn.value.trim(), ...(E.tier !== 'own' && { tier: E.tier }), ...(E.ttl !== 600 && { ttl: E.ttl }), confirm_words: true });
        E.id = r.id; E.first = r; keep(r.id);
      } catch (e) { E.error = e; }
      E.busy = false;
      await poll();
    };
    return async () => {
      if (!E.id) {
        title.textContent = t('Enrol an agent');
        put(say, inlineError(E.error));
        put(body, form);
        put(foot, btn(E.busy ? t('Making a code…') : t('Make a code'), make, { kind: 'pri', disabled: E.busy }));
        return;
      }
      const W = await workersNow(true), w = W.workers?.find((x) => x.enrolling?.id === E.id), en = w?.enrolling ?? E.first;
      const name = w?.name ?? E.first?.name ?? '', enrolled = w?.status === 'enrolled' || en?.state === 'enrolled';
      put(foot);
      if (!en) { title.textContent = t('Enrol an agent'); put(body, empty(t('This code is gone'), t('It was used or cancelled.'), btn(t('Make a new code'), reset, { kind: 'pri' }))); return; }
      if (enrolled) {
        // Its own screen (the mock's enrol-done: Close to Agents), once.
        put(body, h('p', { class: 'lead', role: 'status' }, t('{name} is ready.', { name })));
        if (!E.done) { E.done = true; setTimeout(() => void swap('enrolled', { worker: w?.worker ?? E.first?.worker, name, contact: w?.contact ?? null }), 0); }
        return;
      }
      if (en.state === 'code') {
        title.textContent = t('Code for {name}', { name });
        const cancel = async () => {
          if (await ask({ title: t('Cancel the code for {name}?', { name }), text: t('It stops working at once.'), yes: t('Cancel this code'), no: t('Keep it') })) void act(() => backend.call('POST', '/api/agents/revoke', { worker: w?.worker ?? E.first?.worker }), () => back());
        };
        const off = offline();
        put(body, off ? h('div', { class: 'card warn' }, h('p', null, `${enrolWaits(en)}.`)) : null,
          h('div', { class: 'center stack' }, qrBox(en.code), h('p', { class: 'code' }, en.code), h('p', { class: 'lead' }, t('Waiting for {name}. Works once, for ', { name }), countdown(en.exp), '.'),
          h('div', { class: 'btns' }, btn(t('Share'), () => share(enrolMessage(en.code, en.exp, en.command)), { kind: 'pri' }), btn(t('Copy'), () => copy(en.code))),
          h('p', { class: 'lead' }, t('Give it to {name}: share it, or let it scan the QR.', { name }))),
        h('details', { class: 'more' }, h('summary', null, t('Agent on a computer?')), h('p', { class: 'help' }, t('Run this there:')), h('p', { class: 'mono card' }, en.command), btn(t('Copy the command'), () => copy(en.command))),
        h('p', { class: 'help center' }, t('This screen moves on by itself once the agent uses the code.')), btn(t('Cancel this code'), cancel, { kind: 'danger' }));
        return;
      }
      if (en.state === 'expired') { title.textContent = t('Code expired'); put(body, empty(t('This code has run out'), t('Codes work for 10 minutes, once. Make a new one.'), btn(t('Make a new code'), reset, { kind: 'pri' }))); return; }
      if (en.state === 'failed') { title.textContent = t('Not enrolled'); put(body, empty(t('Not enrolled'), plain({ message: en.detail ?? en.check }), btn(t('Try again'), reset, { kind: 'pri' }))); return; }
      if (en.state === 'words' && en.confirm_words && en.words_ok === null) {
        // One screen, nothing else on it (0.1.16: the step was easy to miss): the pairing's four words large, They match / They differ.
        title.textContent = t('Same words on {name}?', { name });
        if (!en.words) { put(body, h('p', { class: 'lead' }, t('The agent entered the code. Waiting for its four words…')), btn(t('Cancel enrolment'), () => cancelEnrol(en, name), { kind: 'danger' })); return; }
        const no = async () => {
          if (await ask({ title: t('Drop the code for {name}?', { name }), text: t('Different words mean someone else may have used it. Its key is not sent.'), yes: t('They differ: drop it'), no: t('Back') })) {
            void act(() => backend.call('POST', '/api/agents/enrol-words', { id: en.id, match: false }));
          }
        };
        put(body, h('div', { class: 'hero center' }, fourWords(en.words, true)));
        // Cancel enrolment here too: the agent's side may have died with the words on its screen.
        put(foot, btn(t('They match'), () => act(() => backend.call('POST', '/api/agents/enrol-words', { id: en.id, match: true })), { kind: 'pri' }), btn(t('They differ'), no),
          btn(t('Cancel enrolment'), () => cancelEnrol(en, name), { kind: 'ghost' }));
        return;
      }
      title.textContent = t('Enrolling {name}', { name });
      // What it waits for, said (enrolWaits): offline, the agent cannot reach this profile, and the meter stops.
      const waits = enrolWaits(en) ?? t('Waiting for the agent to answer the code'), off = offline();
      put(body, h('div', { class: 'hero center stack' }, h('p', { class: `lead${off ? ' warn' : ''}`, role: 'status' }, en.state === 'sending' && !off && !en.needs_send ? t('Sending its key, end to end, once…') : `${waits}${off ? '.' : '…'}`),
        off ? null : h('div', { class: 'meter busy' }, h('i')), en.words ? h('details', { class: 'more', ...(en.state === 'words' && { open: true }) }, h('summary', null, t('The pairing\'s four words')), fourWords(en.words)) : null,
        // Why the machine's request waits, as the machine is told (enrol.mjs status): the same check and words.
        en.check ? h('div', { class: 'card warn', 'data-enrol-check': en.check }, h('p', null, en.detail ?? en.check)) : null),
        btn(t('Cancel enrolment'), () => cancelEnrol(en, name), { kind: 'danger' }));
    };
  });

  // An agent's page: how it is, its allowance (Wallet on), what it did last, its messages, about it; rename; revoke.
  // Enrolled (the mock's enrol-done): Close to Agents; no first chat started for it, Done is the way on.
  screen('enrolled', {}, (arg) => {
    const foot = h('div'), name = arg?.name ?? t('Your agent');
    mount(page({ close: true, onBack: () => home('agents'), who: h('h1', { class: 'sr' }, t('{name} is ready', { name })), body: [h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('check')),
      h('h2', { class: 'big' }, t('{name} is ready', { name })), h('p', { class: 'lead' }, t('It acts as you, within the limits you set. Revoke it any time.')))], foot: [foot] }));
    return async () => {
      const c = arg?.contact ?? (await workersNow()).workers?.find((x) => x.worker === arg?.worker)?.contact ?? null;
      put(foot, btn(t('Done'), () => home('agents'), { kind: 'pri' }), c ? btn(t('Message {name}', { name }), () => swap('chat', c), { kind: 'ghost' }) : null);
    };
  });
  /** An agent's address (i, 0): QR, the address, Copy; what its account holds. None yet: why. */
  function agentAddress(a, w) {
    if (!a.address) return h('div', { class: 'card', 'data-agent-address': '' }, h('p', null, t('{name}\'s address shows once its keeper answers.', { name: w.name })),
      h('p', { class: 'help' }, t('The keeper gives it to you as its owner: save its limits here once, with the keeper running.')));
    return h('div', { class: 'card stack', 'data-agent-address': a.address }, qrBox(`monero:${a.address}`), h('p', { class: 'mono' }, a.address),
      a.balance !== undefined ? h('p', null, h('b', null, t('{amount} XMR', { amount: xmr(a.balance) })), t(' in its account · {amount} left {periodWord}', { amount: xmr(a.remaining), periodWord: periodWord(a.period_seconds) })) : null,
      h('div', { class: 'btns' }, btn(t('Copy'), () => copy(a.address))),
      h('p', { class: 'help' }, t('Send Monero here from any wallet: it is this agent\'s to spend within its limits.')));
  }
  /** Pause at once (braking is never asked); Resume with one confirmation tap. Signed by you where the keeper takes it. */
  async function setPaused(a, w, on) {
    if (!on && !(await ask({ title: t('Resume {name}?', { name: w.name }), text: t(`It can pay again, within its limits. You sign this with your key.`), yes: t('Resume {name}', { name: w.name }), danger: false }))) return;
    await act(() => backend.call('POST', '/api/keeper/agent', { keeper: a.keeper, agent: a.name, paused: on }), async () => { toast(on ? t('{name} paused', { name: w.name }) : t('{name} resumed', { name: w.name })); S.keeperAt = 0; await keeperNow(true); });
  }
  // ---- One agent page (UX review 3, mockup 03): an own agent's settings, session, allowance, its messages and alerts, about.
  // The chat's gear and name, the Agents tab's row and a group's member row land here. arg: a worker of mine (its number) or
  // the agent's DID. Its name is the contact's (renamed here: the worker too when the name fits the keeper's rule), so the
  // chat, the Agents tab, the groups and this page say the same; its kind is agent.
  const agentOf = (arg, W) => {
    const all = W?.workers ?? [];
    if (typeof arg === 'number') { const w = all.find((x) => x.worker === arg) ?? null; return { w, c: w?.contact ? contactBy(w.contact) : null }; }
    return { w: all.find((x) => x.contact === arg && x.status !== 'revoked') ?? null, c: contactBy(arg) };
  };
  /** The name every view shows for an agent of mine: its contact's, else its worker's. */
  const agentName = (w, c = w?.contact ? contactBy(w.contact) : null) => c?.name ?? w?.name ?? t('Agent');
  const WORKER_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  // Not a secret screen (UX review C): a screenshot of its settings is how people ask for help; the sheets on it that show a
  // secret (the login's code) and the code it leads to (Show the code: Enrol) keep screenshots out themselves.
  screen('agent', {}, (arg) => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const body = h('div'), title = h('h1', null, t('Agent')), acts = h('span'), WT = { since: Date.now(), said: null };
    mount(page({ who: title, actions: [acts], body: [body] }));
    // Their files (the accept rule, TRANSFER.md), as in Chat settings.
    let auto = null, autoFor = null, B = null;
    S.leave = () => fileSweep(true);   // the browser's thumbnails let go with the page
    const loadAuto = async (did) => { const [L, st] = await Promise.all([transfersNow(), transferSettingsNow()]); if (L && st) { auto = { mb: L.auto?.[did] ?? null, def: st.auto_mb ?? 25 }; void refresh(); } };
    return async () => {
      const [W] = await Promise.all([workersNow(true), keeperNow(), walletNow()]), { w, c } = agentOf(arg, W);
      if (!w && !c) { title.textContent = t('Agent'); put(acts); put(body, empty(t('No such agent'), t('Its code ran out or was cancelled.'))); return; }
      // Not an agent of mine (a friend's): its chat settings.
      if (!w && !ownAgent(c)) { void swap('chat-info', c.did); return; }
      const name = agentName(w, c), i = w?.worker ?? null, gone = w?.status === 'revoked';
      if (c && S.snap?.transfers && autoFor !== c.did) { autoFor = c.did; void loadAuto(c.did); }
      title.textContent = safeText(name);
      put(acts, c ? tbtn(t('Message'), () => go('chat', c.did)) : null);
      const revoke = async () => {
        const code = w.status === 'pending' && w.enrolling?.state === 'code';
        const yes = await ask(code ? { title: t('Cancel the code for {name}?', { name }), text: t('It stops working at once.'), yes: t('Cancel this code'), no: t('Keep it') }
          : { title: t('Revoke {name}?', { name }), text: t('It can no longer message as you or spend.{v}', { v: w.attested_until ? t(' Places that already checked it still see it as yours until {date}.', { date: day(w.attested_until) }) : '' }), yes: t('Revoke {name}', { name }), no: t('Keep {name}', { name }) });
        if (yes) void act(() => backend.call('POST', '/api/agents/revoke', { worker: i }), (r) => { S.workersAt = 0; if (r.cancelled) home('agents'); });
      };
      const block = async () => {
        const f = await askFiles({ title: t('Block {name}?', { name }), text: t('This is permanent: it can never pair with you again.'), yes: t('Block {name}', { name }), no: t('Keep {name}', { name }) }, `contact=${encodeURIComponent(c.did)}&forget=1`);
        if (f) void act(() => backend.call('POST', '/api/forget', { contact: c.did, ...f }), () => home());
      };
      const where = LOCAL || SHELL ? t('phone') : t('computer');
      const clear = async () => {
        const f = await askFiles({ title: t('Clear this chat?'), text: t('Every message with {name} kept on this {where} is deleted. {name2} stays a contact.', { name, where, name2: name }), yes: t('Clear this chat'), no: t('Keep the messages') }, `contact=${encodeURIComponent(c.did)}`);
        if (f) void act(() => backend.call('POST', '/api/history/clear', { contact: c.did, ...f }), () => toast(f.files === false ? t('Chat cleared. Its files stay under Files.') : t('Chat cleared.')));
      };
      const del = async () => {
        const f = await askFiles({ title: t('Delete this chat on this {where}?', { where }), text: t('It keeps its own. You can start a new one any time.'), yes: t('Delete this chat'), no: t('Keep it') }, `contact=${encodeURIComponent(c.did)}`);
        if (f) {
          void act(() => backend.call('POST', '/api/history/clear', { contact: c.did, ...f }), () => { prefs.set(deletedKey(c.did), String(c.last?.at ?? 0)); prefs.set(draftKey(`c:${c.did}`), null); toast(f.files === false ? t('Chat deleted. Its files stay under Files.') : t('Chat deleted.')); home(); });
        }
      };
      // One rename for every view: the worker too when the name fits the keeper's rule (its contact follows), else the contact.
      const rename = () => renameSheet(t('Rename {name}', { name }), name, async (nm) => {
        if (w && !gone && (!c || WORKER_NAME.test(nm))) { await backend.call('POST', '/api/agents/rename', { worker: i, name: nm }); S.workersAt = 0; } else await backend.call('POST', '/api/rename', { contact: c.did, name: nm });
      }, w && !c ? t('Lowercase letters, digits, - and _.') : null);
      // The head: its picture, its name, online and how it works (its model and effort, once its host said them).
      const online = c?.online ?? w?.online, seenAt = c?.last_seen ?? w?.last_seen;
      const live = gone ? h('span', { class: 'warn' }, t('Revoked')) : w?.status === 'pending' ? enrolLine(w.enrolling)
        : online ? h('span', { class: 'ok' }, t('● Online')) : seenAt ? t('Last seen {ago}', { ago: ago(seenAt) }) : w ? t('Enrolled') : null;
      const how = agentHow(c);
      const line = [live, how || null, w ? (WHERE[w.placed] ? t(WHERE[w.placed]) : w.placed) : null].filter(Boolean).flatMap((x, k) => (k ? [' · ', x] : [x]));
      // Its settings and session: an own agent with a contact, not a device, not on a phone controlling a computer's page.
      const settable = c && !gone && w?.status !== 'pending' && w?.placed !== 'device' && !remoteHere();
      // The address and the allowance (Wallet on; apps/keeper/README.md "The Owner"): its account's (i, 0), to fund it from any
      // wallet; its limits, Pause and Resume. Wallet off: one card to turn it on. Else where the keeper is.
      let address = null, allowance = null;
      if (w?.status === 'enrolled' && !walletOn()) {
        allowance = [sec(t('Allowance')), h('div', { class: 'card', 'data-wallet-off': '' }, h('p', null, t('Turn on Wallet to see {name}\'s address and set its allowance.', { name })),
          h('div', { class: 'btns' }, btn(t('Turn on Wallet'), () => go('set-wallet'), { kind: 'pri' })))];
      } else if (w?.status === 'enrolled') {
        const a = policyOf(i), K = S.keeper, sw = syncWords();
        address = a ? [sec(t('Address')), agentAddress(a, w)] : null;
        allowance = [sec(t('Allowance')), a ? h('div', { class: `card${a.paused ? ' warn' : ''}`, 'data-allowance-card': '' },
          a.paused ? h('p', { 'data-paused': '' }, h('b', null, t('Paused')), t(': {name} can\'t pay anyone. Its limits stay as they were.', { name })) : null,
          h('p', null, h('b', null, t('{amount} of {amount2} XMR', { amount: xmr(a.spent), amount2: xmr(a.per_period_max) })), ` ${periodWord(a.period_seconds)}`), meter(a.spent, a.per_period_max),
          h('p', { class: 'help' }, t('{asksText} · up to {amount} XMR a payment · pays {v}', { asksText: asksText(a), amount: xmr(a.per_tx_max), v: a.allow.length === 0 ? t('no one yet') : t.n(a.allow.length, '1 payee', '{n} payees') })),
          sw ? h('p', { class: `help${synced() ? '' : ' stale'}`, 'data-sync': walletReady()?.sync?.state }, sw) : null,
          h('div', { class: 'btns' }, h('button', { type: 'button', class: 'btn pri', 'data-allowance': '', onclick: () => go('agent-allowance', i) }, t('Change limits')),
            btn(a.paused ? t('Resume') : t('Pause'), () => setPaused(a, w, !a.paused))))
          : keeperHere() ? h('div', { class: 'card' }, h('p', null, t('{name} has no allowance in this computer\'s keeper.', { name })), h('p', { class: 'help' }, t('Give it one there with sigelo-spend: an agent entry with its own account and token.')))
            : keeperAway(K)];
      }
      const acts_ = w ? activityOf(w).slice(0, 5) : [];
      const autoBox = () => {
        if (!auto || !c) return null;
        const opts = [['', t('Default ({v})', { v: auto.def ? t('up to {def} MB', { def: auto.def }) : t('always ask') })], ['0', t('Always ask')], ...[10, 25, 100, 500, 2000].map((n) => [String(n), t('Up to {n} MB', { n })])];
        if (auto.mb !== null && !opts.some(([v]) => v === String(auto.mb))) opts.push([String(auto.mb), t('Up to {mb} MB', { mb: auto.mb })]);
        const el = select(t('Its files without asking'), opts, auto.mb === null ? '' : String(auto.mb));
        el.addEventListener('change', () => act(() => backend.call('POST', '/api/transfers/auto', { contact: c.did, mb: el.value === '' ? null : Number(el.value) }), () => loadAuto(c.did)));
        return h('div', { class: 'pad stack' }, field(t('Its files without asking'), el, t('Larger ones are asked first.')));
      };
      put(body, noteCard(),
        h('div', { class: 'pad' }, h('div', { class: 'row' }, c ? picButton('agent', name, c.did, t('Picture for {name}', { name })) : avatar('agent', name, 'lg'), h('span', { class: 'mid' }, h('h3', null, name), h('p', { class: 'lead', 'data-agent-line': '' }, line)))),
        // Past its code (its four words, its key): what it waits for, and the way to that screen (Cancel enrolment below).
        w?.status === 'pending' && w.enrolling ? h('div', { class: 'card', 'data-agent-enrolling': w.enrolling.state }, h('p', null, w.enrolling.state === 'code' ? t('It has not used its code yet.') : enrolLine(w.enrolling)),
          h('div', { class: 'btns' }, btn(w.enrolling.state === 'code' ? t('Show the code') : t('Open the enrolment'), () => go('enrol', { id: w.enrolling.id }), { kind: 'pri' }))) : null,
        settable ? hostSettings(c, WT) : null,
        address, allowance,
        !gone && acts_.length ? [sec(t('Last activity')), list(acts_.map((x) => row({ compact: true, title: x.title, sub: x.sub, end: when(x.at), onclick: x.go })))] : null,
        c && !gone ? [sec(t('Its messages and alerts')),
          radios(t('Its messages'), c.tier === 'friend' ? [...tRows(TRUST), ['friend', t('Just a count'), t('A notice, read when you open the chat')]] : tRows(TRUST), c.tier, (tx) => act(() => backend.call('POST', '/api/tier', { contact: c.did, tier: tx }))),
          h('div', { class: 'list' }, notifRow(c, c.did), toggle(t('Sees when I\'m online'), c.presence === 'own' ? t('Your own agents always see it.') : null, c.presence !== 'deny',
            (allow) => act(() => backend.call('POST', '/api/presence', { contact: c.did, allow })), { disabled: c.presence === 'own' }))] : null,
        sec(t('About')),
        h('div', { class: 'list' },
          w ? h('div', { class: 'kv' }, h('span', null, t('Enrolled')), h('span', null, [day(w.at), w.attested_until && !gone ? t(' · vouched for until {date}{v}', { date: day(w.attested_until), v: w.placed === 'here' ? t(', renews itself') : '' }) : ''].join(''))) : null,
          // Its original DID's words (0.1.16: read as the pairing's): named apart, one line of help.
          w?.words ? h('div', { class: 'kv' }, h('span', null, t('Identity words')), h('span', null, wordsLine(w.words))) : null,
          w?.words ? h('p', { class: 'help pad' }, t('The agent\'s own identity, not the pairing.')) : null,
          gone ? h('div', { class: 'kv' }, h('span', null, t('Revoked')), h('span', null, day(w.revoked))) : null,
          gone ? null : row({ compact: true, title: t('Rename'), sub: name, chev: true, onclick: rename })),
        c && !gone ? h('details', { class: 'more', 'data-agent-more': '' }, h('summary', null, t('More')),
          c.words && !c.words_checked && !c.local ? h('div', { class: 'pad' }, btn(t('Compare four words'), () => go('compare', c.did), { auto: true })) : null,
          list(row({ compact: true, start: icon('link'), title: t('Introduce to someone'), chev: true, onclick: () => go('introduce', c.did) }),
            row({ compact: true, title: t('Clear this chat'), onclick: clear }),
            row({ compact: true, title: t('Delete this chat'), sub: t('On this {where} only: {name} stays a contact', { where, name }), onclick: del })),
          autoBox()) : null,
        gone ? null : w?.placed === 'device' ? h('p', { class: 'help pad' }, t('A device: revoke it under Devices on the computer that added it.'))
          : w ? h('div', { class: 'pad' }, w.status === 'pending' && w.enrolling && w.enrolling.state !== 'code' ? btn(t('Cancel enrolment'), () => cancelEnrol(w.enrolling, name), { kind: 'danger' })
            : btn(w.enrolling?.state === 'code' ? t('Cancel this code') : t('Revoke {name}', { name }), revoke, { kind: 'danger' }), w.enrolling?.state === 'code' ? null : h('p', { class: 'help center' }, t('It can no longer act or spend as you.')))
            : h('div', { class: 'pad' }, btn(t('Block {name}…', { name }), block, { kind: 'danger' })),
        // Its photos, files, voice messages, links and groups, as on a contact's page.
        c && !gone ? (B ??= browser({ did: c.did })).el() : null);
    };
  });

  // An agent's allowance and limits (the four common ones first, then Advanced), set at the keeper
  // (POST /api/keeper/agent): a change signed by you where the keeper takes it, else its policy file. Validation on leaving a
  // field and on Save, the message under the field; Save is never disabled; Save asks one confirmation tap.
  screen('agent-allowance', {}, (i) => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const body = h('div'), foot = h('div'), title = h('h1', null, t('Allowance')), say = h('div');
    mount(page({ who: title, body: [body], foot: [foot] }));
    const F = { built: null, rules: null, saved: null, busy: false };
    const amount = (label, help, opt) => {
      const el = input({ inputmode: 'decimal', autocomplete: 'off' }), err = h('p', { class: 'err', role: 'alert', hidden: true });
      const check = () => { const v = el.value.trim(), okv = (opt && v === '') || atomicOf(v) !== null; err.hidden = okv; err.textContent = okv ? '' : t('Enter an amount in XMR, like 0.25'); el.setAttribute('aria-invalid', okv ? 'false' : 'true'); return okv; };
      el.addEventListener('blur', check);
      el.addEventListener('input', () => { if (!err.hidden) { err.hidden = true; el.setAttribute('aria-invalid', 'false'); } });
      return { el, check, node: h('div', null, field(label, el, help), err) };
    };
    const whole = (label, help, min, max) => {
      const el = input({ inputmode: 'numeric', autocomplete: 'off' }), err = h('p', { class: 'err', role: 'alert', hidden: true });
      const check = () => { const n = Number(el.value.trim()), okv = /^\d+$/.test(el.value.trim()) && n >= min && n <= max; err.hidden = okv; err.textContent = okv ? '' : t('Enter a whole number from {min} to {max}', { min, max }); return okv; };
      el.addEventListener('blur', check);
      el.addEventListener('input', () => { err.hidden = true; });
      return { el, check, node: h('div', null, field(label, el, help), err) };
    };
    function build(a, k, w) {
      const perTx = amount(t('Per payment'), t('XMR. The most one payment may be.'));
      const perPeriod = amount(t('Per period'), t('XMR. Left {periodWord}: {amount}.', { periodWord: periodWord(a.period_seconds), amount: xmr(a.remaining) }));
      const period = select(t('Period'), PERIODS.map(([v, tx]) => [String(v), t(tx)]), String(a.period_seconds));
      if (![...PERIODS.map(([v]) => String(v))].includes(String(a.period_seconds))) period.append(h('option', { value: String(a.period_seconds) }, t('{round} hours', { round: Math.round(a.period_seconds / 3600) })));
      period.value = String(a.period_seconds);
      const asks = amount(t('Ask me before paying more than'), t('XMR per payment. You answer in its chat. Empty: it never asks; 0: every time.'), true);
      const rate = whole(t('Payments per minute'), t('Asking counts too.'), 1, 600), dele = whole(t('Agents it may add under itself'), t('0: none.'), 0, 1000);
      perTx.el.value = xmr(a.per_tx_max); perPeriod.el.value = xmr(a.per_period_max); asks.el.value = a.approval_above === null ? '' : xmr(a.approval_above);
      rate.el.value = String(a.rate_per_minute); dele.el.value = String(a.max_delegates);
      const rulesBox = h('div'), apprBox = h('div');
      F.rules = a.allow.map((r) => ({ ...r }));
      F.built = { perTx, perPeriod, period, asks, rate, dele, rulesBox, apprBox, nodes: [
        perTx.node, perPeriod.node, field(t('Each'), period),
        h('div', null, h('p', { class: 'sec flush' }, t('Who it may pay')), rulesBox),
        asks.node,
        h('details', { class: 'more' }, h('summary', null, t('Advanced')), h('div', { class: 'stack' }, rate.node, dele.node, h('div', null, h('p', { class: 'sec flush' }, t('Approvers')), apprBox))),
        h('p', { class: 'help' }, t('Paid from your agents\' allowance money on the keeper, not your wallet. Top it up from Wallet. {RECOVERY}', { RECOVERY: t(RECOVERY) }))] };
      void w; void k;
    }
    const ruleTitle = (r) => {
      if (r.kind === 'addr') return [r.label ?? t('An address'), h('small', { class: 'mono' }, ` ${r.addr.slice(0, 6)}…${r.addr.slice(-6)}`)];
      const who = (d) => (d === S.me?.original || d === S.snap?.me?.did ? t('you') : contactBy(d)?.name ?? `${d.slice(0, 16)}…`);
      return r.did ? t('{who}, vouched for by {who2}', { who: who(r.did), who2: who(r.issuer) }) : t('Anyone vouched for by {who}{v}', { who: who(r.issuer), v: r.ctx ? ` (${r.ctx})` : '' });
    };
    // Who it may pay: a contact and their address, typed, or one the keeper has seen (paid, asked to pay, invoiced: spend.log).
    const addRule = (k) => {
      const people = allContacts().filter((c) => !c.local);
      const addr = input({ autocapitalize: 'none', spellcheck: 'false', placeholder: t('Paste their address'), class: 'mono' }), err = h('div');
      const seen = (k?.seen ?? []).filter((x) => !F.rules.some((r) => r.kind === 'addr' && r.addr === x.addr));
      let pick = null, from = null;
      const pickRows = h('div'), seenRows = h('div');
      const draw = () => {
        put(pickRows, list(people.map((c) => row({ compact: true, start: avatar(kindOf(c), c.name, null, c.did), title: c.name, end: pick === c ? icon('check') : null, attrs: { 'aria-pressed': pick === c ? 'true' : 'false' }, onclick: () => { pick = c; draw(); } }))));
        put(seenRows, list(seen.map((x) => row({ compact: true, title: h('span', { class: 'mono' }, `${x.addr.slice(0, 6)}…${x.addr.slice(-6)}`), attrs: { 'data-seen': x.addr, 'aria-pressed': from === x ? 'true' : 'false' },
          sub: [x.paid ? t('Paid') : x.invoice ? t('Invoiced') : t('Asked'), x.agent ? t(' by {agent}', { agent: x.agent }) : '', x.purpose ? ` · ${x.purpose}` : '', x.last ? ` · ${short(x.last)}` : ''].join(''),
          end: from === x ? icon('check') : null, onclick: () => { from = x; addr.value = x.addr; const c = x.did ? contactBy(x.did) ?? allContacts().find((y) => y.current_did === x.did) : null; if (c) pick = c; draw(); } }))));
      };
      draw();
      const add = async () => {
        const v = addr.value.trim();
        if (!/^[1-9A-HJ-NP-Za-km-z]{90,110}$/.test(v)) { put(err, inlineError({ message: t('Paste their whole Monero address, or choose one the keeper has seen.') })); return; }
        if (!pick && !(from && from.addr === v)) { put(err, inlineError({ message: t('Choose who it may pay.') })); return; }
        const name = pick?.name ?? (from?.purpose || 'payee');
        const label = String(name).normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+|-+$/g, '').slice(0, 64) || 'payee';
        F.rules = [...F.rules.filter((r) => r.label !== label), { kind: 'addr', addr: v, label }];
        await closeSheet(); await refresh();
      };
      sheet({ title: t('Who it may pay'), lead: t('A contact and their Monero address. The keeper pays only addresses on this list.'), body: [h('div', { class: 'pad stack' },
        people.length ? pickRows : h('p', { class: 'help' }, t('No contacts yet: pair with them first.')), field(t('Their Monero address'), addr, t('Ask them for it. Standard addresses and subaddresses work.')),
        seen.length ? [h('p', { class: 'sec flush' }, t('Seen by the keeper')), seenRows] : null, err, btn(t('Add'), add, { kind: 'pri' }))] });
    };
    const save = async (a, k) => {
      const B = F.built, okAll = [B.perTx, B.perPeriod, B.asks, B.rate, B.dele].map((x) => x.check()).every(Boolean);
      if (!okAll) { put(say, inlineError({ message: t('Fix the fields marked above, then save.') })); return; }
      const next = { per_tx_max: atomicOf(B.perTx.el.value), per_period_max: atomicOf(B.perPeriod.el.value), period_seconds: Number(B.period.value),
        approval_above: B.asks.el.value.trim() === '' ? null : atomicOf(B.asks.el.value), rate_per_minute: Number(B.rate.el.value), max_delegates: Number(B.dele.el.value),
        allow: F.rules.map(({ kind, ...r }) => Object.fromEntries(Object.entries(kind === 'addr' ? { addr: r.addr, label: r.label ?? undefined } : { did: r.did ?? undefined, issuer: r.issuer, ctx: r.ctx ?? undefined }).filter(([, v]) => v !== undefined && v !== null))) };
      const yes = await ask({ title: t('Save {name}\'s limits?', { name: a.name }), text: t('Up to {amount} XMR a payment, {amount2} XMR {periodWord}; {v}; pays {v2}.', { amount: xmr(next.per_tx_max), amount2: xmr(next.per_period_max), periodWord: periodWord(next.period_seconds), v: next.approval_above === null ? t('never asks you') : t('asks you above {amount} XMR', { amount: xmr(next.approval_above) }), v2: t.n(next.allow.length, '1 payee', '{n} payees') }),
        yes: t('Save limits'), danger: false });
      if (!yes) return;
      F.busy = true; put(say); await refresh();
      try { F.saved = await backend.call('POST', '/api/keeper/agent', { keeper: k.id, agent: a.name, ...next }); toast(t('Saved')); } catch (e) { put(say, inlineError(e)); }
      F.busy = false; S.keeperAt = 0; await keeperNow(true); await refresh();
    };
    return async () => {
      const [W] = await Promise.all([workersNow(), keeperNow()]), w = W.workers?.find((x) => x.worker === i);
      title.textContent = w ? t('{name}\'s allowance', { name: w.name }) : t('Allowance');
      const a = policyOf(i), k = a ? keeperById(a.keeper) : null;
      if (!w || !a || !k) { put(foot); put(body, h('div', { class: 'pad stack' }, keeperAway(S.keeper) ?? empty(t('No allowance here'), w ? t('{name} has no allowance in this computer\'s keeper.', { name: w.name }) : t('This agent is not here.')))); return; }
      if (!F.built) build(a, k, w);
      const B = F.built, meApprover = k.me_approver;
      put(B.rulesBox, list(F.rules.map((r, n) => row({ compact: true, title: ruleTitle(r), end: tbtn(t('Remove'), () => { F.rules = F.rules.filter((_, j) => j !== n); void refresh(); }) }))),
        F.rules.length ? null : h('p', { class: 'help pad0' }, t('Nobody yet: it can pay no one.')), btn(t('Add someone'), () => addRule(k), { ic: 'plus' }));
      put(B.apprBox, h('div', { class: 'list' }, toggle(t('I approve its payments'), t('For every agent of this keeper. You answer under Agents → Needs you.'), meApprover,
        (on) => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, me: on }), async (r) => { F.saved = r; S.keeperAt = 0; await keeperNow(true); }))),
      k.approvers.filter((d) => d !== S.snap?.me?.did).length ? list(k.approvers.filter((d) => d !== S.snap?.me?.did).map((d) => row({ compact: true, title: contactBy(d)?.name ?? `${d.slice(0, 20)}…`, sub: t('Another approver') }))) : null);
      const warnAsk = a.approval_above !== null && !meApprover ? h('p', { class: 'help warn' }, t('You aren\'t an approver yet: turn on "I approve its payments" under Advanced.')) : null;
      // The keeper re-reads its policy on its next request (0.1.15); one installed before that reads it at its next start:
      // only then the Restart (live false), or both said when the page can't tell (live null: a keeper run by hand).
      const r = F.saved?.restart, live = F.saved?.live;
      put(body, h('div', { class: 'pad stack' }, noteCard(), B.nodes, warnAsk,
        a.paused ? h('div', { class: 'card warn', 'data-paused': '' }, h('p', null, h('b', null, t('Paused')), t(': {name} can\'t pay anyone.', { name: w.name })), h('div', { class: 'btns' }, btn(t('Resume'), () => setPaused(a, w, false)))) : null,
        F.saved ? h('div', { class: 'card soft', 'data-saved': '' }, h('p', null, h('b', null, t('Saved.')),
          F.saved.signed === true ? t(' Signed by you; the keeper checked it and uses it from its next payment.') : live === true ? t(' The keeper uses it from its next payment.') : live === false ? t(' This keeper is from before 0.1.15: it uses it after a restart.') : t(' A keeper from 0.1.15 uses it from its next payment; an older one after a restart.')),
          live === true ? null : r?.can ? h('div', { class: 'btns' }, btn(t('Restart the keeper'), () => act(() => backend.call('POST', '/api/keeper/restart', { keeper: k.id }), () => { F.saved = null; toast(t('Keeper restarted')); }), { kind: live === false ? 'pri' : '' }))
            : h('p', { class: 'help mono' }, r?.command ?? '')) : null, say));
      put(foot, btn(F.busy ? t('Saving…') : t('Save'), () => save(a, k), { kind: 'pri' }));
    };
  });

  // A payment request (task 4: the request, then Approve: 2 taps; the push lands here in pass 6): amount, who, why;
  // Approve signs it with your key and hands it to the keeper (POST /api/keeper/approve); Refuse keeps it unpaid.
  screen('approve', {}, (arg) => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const body = h('div'), foot = h('div');
    mount(page({ title: t('Payment request'), body: [body], foot: [foot] }));
    let done = null;
    return async () => {
      const [W] = await Promise.all([workersNow(), keeperNow()]);
      const k = keeperById(arg?.keeper), r = (keeperHere()?.requests ?? []).find((x) => x.keeper === arg?.keeper && x.nonce === arg?.nonce);
      if (done) {
        put(foot, btn(t('Done'), () => back(), { kind: 'pri' }));
        put(body, h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon(done.ok ? 'check' : 'x')), h('h2', { class: 'big' }, done.title), h('p', { class: 'lead' }, done.text)));
        return;
      }
      if (!r || !k) { put(foot); put(body, h('div', { class: 'pad' }, keeperAway(S.keeper) ?? empty(t('Not waiting any more'), t('This request was answered, paid or ran out.')))); return; }
      const w = W.workers?.find((x) => x.worker === r.worker), name = w?.name ?? r.agent, a = policyOf(r.worker);
      const rule = a?.allow.find((x) => x.kind === 'addr' && x.addr === r.to);
      const kv = (x, v) => h('div', { class: 'kv' }, h('span', null, x), h('span', null, v));
      const approve = () => act(() => backend.call('POST', '/api/keeper/approve', { keeper: k.id, nonce: r.nonce }), () => {
        done = { ok: true, title: t('Approved'), text: t('{name} pays it the next time it asks. Nothing else can use this approval.', { name }) }; S.keeperAt = 0;
      });
      // Refuse (pass 4): why, optional; the keeper keeps the no (its signed refused line: the agent's same pay is refused) and the
      // agent is told in its chat, "Payment refused: <why>".
      const why = input({ maxlength: '200', placeholder: t('Optional') });
      const refuse_ = async () => {
        if (!(await ask({ title: t('Refuse {amount} XMR?', { amount: xmr(r.amount) }), text: t('{name} is told in its chat, with your reason. It can ask again after {time}.', { name, time: hhmm(r.exp) }), yes: t('Refuse'), no: t('Back'), danger: false,
          extra: [field(t('Why ({name} reads it)', { name }), why)] }))) return;
        void act(() => backend.call('POST', '/api/keeper/refuse', { keeper: k.id, nonce: r.nonce, ...(why.value.trim() && { reason: why.value.trim() }) }), (x) => {
          const told = x?.told ? t(' {name} was told in its chat.', { name }) : '';
          done = { ok: false, title: t('Refused'), text: x?.logged ? t('Not paid. The keeper refuses this payment until {time}.{told}', { time: hhmm(r.exp), told }) : t('Not paid. {name}\'s request ends at {time}.{told}', { name, time: hhmm(r.exp), told }) }; S.keeperAt = 0;
        });
      };
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, avatar('agent', name, 'lg'), h('p', { class: 'lead' }, t('{name} asks to pay', { name })), h('h2', { class: 'big' }, t('{amount} XMR', { amount: xmr(r.amount) }))),
        h('div', { class: 'list' }, kv(t('To'), rule?.label ?? `${r.to.slice(0, 8)}…${r.to.slice(-8)}`), kv(t('For'), r.purpose || t('No reason given')), kv(t('Asked'), when(r.iat)), kv(t('Ends'), hhmm(r.exp)),
          a ? kv(t('Its limit'), `${asksText(a)}`) : null),
        k.me_approver ? null : h('div', { class: 'card warn' }, h('p', null, t('You aren\'t one of this keeper\'s approvers.')), h('p', { class: 'help' }, t('Add yourself, restart the keeper, then approve.')),
          h('div', { class: 'btns' }, btn(t('Make me an approver'), () => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, me: true }), () => { S.keeperAt = 0; toast(t('Saved. Restart the keeper, then approve.')); })))));
      put(foot, btn(t('Approve'), approve, { kind: 'pri' }), btn(t('Refuse'), refuse_));
    };
  });

  // ================================================================ WALLET (opt-in per profile; Settings → Wallet; UI-API.md "Wallet")
  // Which wallet: the computer's page shows this computer's wallet-rpc (a keeper's, or one set by hand: sigelo-agent-wallet.ts);
  // the phone connected to a computer shows the computer's (the same routes over the control); the phone on its own has no
  // wallet (where: "none") and says so. Sync: reading GET /api/wallet is the sync, started when the tab or a balance
  // is shown; its state said plainly; a balance out of sync greyed "as of"; Send only once synced.
  const RECOVERY = t.k('Your 25 words restore the vault and every keeper wallet; keeper settings are re-entered.');
  async function walletNow(force = false) {
    if (!walletOn()) { S.wallet = null; return null; }
    if (!force && S.wallet && Date.now() - S.walletAt < 10000) return S.wallet;
    try { S.wallet = await backend.call(force ? 'POST' : 'GET', force ? '/api/wallet/sync' : '/api/wallet'); } catch (e) { S.wallet = { on: true, error: e }; }
    S.walletAt = Date.now();
    void priceNow();
    return S.wallet;
  }
  const walletReady = () => (S.wallet?.ready === true ? S.wallet : null);
  const synced = () => walletReady()?.sync?.state === 'synced';
  // The price (opt-in): through the page's server (GET /api/price), at most every 10 minutes here too.
  async function priceNow() {
    const w = S.snap?.me?.wallet;
    if (!w?.on || !w.prices) { S.price = null; return null; }
    if (S.price && S.price.currency === w.currency && Date.now() - S.priceAt < 600000) return S.price;
    S.priceAt = Date.now();
    try { S.price = await backend.call('GET', '/api/price'); } catch { S.price = null; }
    void refresh();
    return S.price;
  }
  /** "≈ 136.80 EUR" beside an amount, only with prices on and a price known; nothing otherwise. */
  function fiat(atomic, { prefix = '', suffix = '' } = {}) {
    const p = S.price, w = S.snap?.me?.wallet;
    if (!w?.prices || !p?.on || typeof p.rate !== 'number' || p.currency !== (w.currency ?? p.currency)) return null;
    let v;
    try { v = (Number(BigInt(atomic) / 10000n) / 1e8) * p.rate; } catch { return null; }
    let s;
    try { s = new Intl.NumberFormat(L10N.locale, { style: 'currency', currency: p.currency }).format(v); } catch { s = `${v.toFixed(2)} ${p.currency}`; }
    return `${prefix}≈ ${s}${suffix}`;
  }
  /** A balance or an amount: 4 decimals (cut, never rounded up), e.g. 0.9120; the whole amount where it matters (xmr()). */
  const xmr4 = (a) => {
    let n;
    try { n = BigInt(a); } catch { return '?'; }
    const neg = n < 0n; if (neg) n = -n;
    const f = (n % PICO).toString().padStart(12, '0');
    return `${neg ? '−' : ''}${n / PICO}.${f.slice(0, 4)}`;
  };
  const behindText = (s) => {
    const tx = s.behind_s ?? 0;
    return tx >= 2 * 86400 ? t('{round} days behind', { round: Math.round(tx / 86400) }) : tx >= 5400 ? t('{round} hours behind', { round: Math.round(tx / 3600) }) : t('{max} min behind', { max: Math.max(1, Math.round(tx / 60)) });
  };
  const syncedAgo = (tx) => { const s = Math.max(0, Math.round(relayNow() - tx)); return s < 60 ? t('Synced just now') : s < 3600 ? t('Synced {floor} min ago', { floor: Math.floor(s / 60) }) : s < 86400 ? t('Synced {floor} h ago', { floor: Math.floor(s / 3600) }) : t('Synced {date}', { date: day(tx) }); };
  /** The sync state in words, one line (the allowance lines): "Synced 2 min ago", "Syncing… 3 days behind", "Can't reach the node". */
  function syncWords(v = walletReady()) {
    const s = v?.sync;
    if (!s) return null;
    if (s.state === 'synced') return syncedAgo(s.synced_at ?? s.checked_at);
    if (s.state === 'syncing') return t('Syncing… {behindText}', { behindText: behindText(s) });
    if (s.state === 'node') return t('Can\'t reach the node');
    return t('Can\'t reach the wallet service');
  }
  /** The sync state as the Wallet shows it: the words, the progress while it syncs, Retry when it can't. */
  function syncState(v) {
    const s = v.sync, retry = () => act(() => walletNow(true));
    if (s.state === 'synced') return h('p', { class: 'help center', 'data-sync': 'synced' }, h('span', { class: 'ok' }, '● '), syncWords(v), fiat(v.balance?.total, { prefix: ' · ' }));
    if (s.state === 'syncing') {
      const pct = s.progress === null || s.progress === undefined ? null : Math.round(s.progress * 100), bar = h('i');
      if (pct !== null) bar.style.width = `${pct}%`;
      return h('div', { class: 'pad center', 'data-sync': 'syncing' }, h('p', { class: 'help', role: 'status' }, t('Syncing… {behindText}', { behindText: behindText(s) })),
        h('div', { class: `meter${pct === null ? ' busy' : ''}`, role: 'progressbar', 'aria-label': t('Syncing'), ...(pct !== null && { 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }) }, bar));
    }
    const why = s.state === 'node' ? (v.node ? t('Your wallet\'s node ({node}) doesn\'t answer, or sends no new blocks.', { node: v.node }) : t('No Monero node is set: add one in Settings → Wallet → Monero node.'))
      : t('The wallet program on this computer (monero-wallet-rpc) doesn\'t answer. Start it, then retry.');
    return h('div', { class: 'card warn', 'data-sync': s.state, role: 'alert' }, row({ title: s.state === 'node' ? t('Can\'t reach the node') : t('Can\'t reach the wallet service'), sub: why, subCls: 'wrap', end: tbtn(t('Retry'), retry) }));
  }
  /** The balance: current when synced; else greyed, "as of <time>", never as current. */
  function balanceBlock(v) {
    const b = v.balance;
    if (!b) return h('div', { class: 'pad center' }, h('p', { class: 'lead' }, t('Balance')), h('p', { class: 'big-num stale' }, '—'), h('p', { class: 'help' }, t('Not known yet: the wallet hasn\'t answered.')));
    const locked = (() => { try { return BigInt(b.total) - BigInt(b.unlocked); } catch { return 0n; } })();
    return h('div', { class: 'pad center', 'data-balance': b.current ? 'current' : 'stale' }, h('p', { class: 'lead' }, t('Balance')),
      h('p', { class: `big-num${b.current ? '' : ' stale'}`, 'aria-label': t('{amount} XMR{v}', { amount: xmr(b.total), v: b.current ? '' : t(', not up to date') }) }, xmr4(b.total), ' ', h('small', null, t('XMR'))),
      b.current ? null : h('p', { class: 'help' }, b.at ? t('as of {when}', { when: when(b.at) }) : t('as of its last sync (not known)')),
      locked > 0n ? h('p', { class: 'help' }, t('{xmr4} XMR arriving or locked for about {max} min', { xmr4: xmr4(String(locked)), max: Math.max(2, (b.blocks_to_unlock || 10) * 2) })) : null);
  }
  /** Why there is no wallet to show, said once, with the way on. */
  function walletAway(v) {
    if (v?.error) return h('div', { class: 'card warn' }, inlineError(v.error), h('div', { class: 'btns' }, btn(t('Retry'), () => act(() => walletNow(true)))));
    if (v?.where === 'none') return empty(t('This phone has no wallet yet'), t('Use the computer\'s page: its Wallet shows your balance, Receive and Send. Your agents\' allowances work either way.'));
    const say = {
      no_service: [t('No wallet on this computer yet'), t('The Wallet uses a Monero wallet program on this computer: your keeper\'s, or one you run.')],
      no_account: [t('Choose your account'), t('Account 0 of the keeper\'s wallet is an agent\'s allowance. Make an account of your own in it, or choose another wallet.')],
      account_held: [t('Choose your account'), t('That account is {detail}\'s allowance: an agent\'s money, not yours.', { detail: v?.detail })],
      keeper_gone: [t('Your wallet\'s keeper is gone'), t('The keeper this Wallet used is no longer on this computer. Choose another wallet.')],
      unreadable: [t('This page can\'t read the keeper here'), v?.detail ?? ''],
    }[v?.why] ?? [t('Wallet not ready'), plain(v?.detail)];
    return empty(say[0], say[1], btn(t('Choose a wallet'), () => go('set-service'), { kind: 'pri' }));
  }
  const historyNow = async (force = false) => {
    if (!walletReady()) return null;
    if (!force && S.hist && Date.now() - S.histAt < 30000) return S.hist;
    try { S.hist = await backend.call('GET', '/api/wallet/history?n=50'); } catch (e) { S.hist = { entries: [], error: e }; }
    S.histAt = Date.now();
    return S.hist;
  };
  const txWho = (tx) => (tx.contact_name ? `${tx.dir === 'in' ? t('From') : t('To')} ${tx.contact_name}` : tx.dir === 'in' ? t('Received') : tx.address ? t('To {address}…{address2}', { address: tx.address.slice(0, 4), address2: tx.address.slice(-4) }) : t('Sent'));
  const txStatus = (tx) => (tx.status === 'pending' ? t('Waiting for confirmation') : tx.status === 'confirming' ? t('Waiting for confirmation · {v} of 10', { v: tx.confirmations ?? 0 }) : tx.status === 'failed' ? t('Failed') : null);
  function txRow(tx) {
    const st = txStatus(tx), signed = tx.dir === 'in' ? '+' : '−';
    return row({ start: h('span', { class: 'av', 'aria-hidden': 'true' }, icon(st ? 'clock' : tx.dir === 'in' ? 'arrow-in' : 'arrow-out')), title: txWho(tx),
      sub: st ?? (tx.note || (tx.dir === 'in' ? t('Monero') : '')), subCls: st ? 'warn' : null, attrs: { 'data-tx': tx.txid },
      end: [h('b', { class: tx.dir === 'in' && !st ? 'ok' : null }, `${signed}${xmr4(tx.amount)}`), short(tx.at ?? 0) || t('Now')], onclick: () => go('tx', tx.txid) });
  }
  // The agents' allowances (the keeper of this computer): what is left this period, and the wallet's sync state with it.
  function allowanceSum() {
    const K = keeperHere(), live = (S.workers?.workers ?? []).filter((w) => w.status === 'enrolled');
    const mine = K ? live.map((w) => policyOf(w.worker)).filter(Boolean) : [];
    if (!mine.length) return null;
    const sum = (f) => mine.reduce((tx, a) => { try { return tx + BigInt(a[f]); } catch { return tx; } }, 0n), periods = [...new Set(mine.map((a) => a.period_seconds))];
    return { mine, left: sum('remaining'), cap: sum('per_period_max'), spent: sum('spent'), when: periods.length === 1 ? periodWord(periods[0]) : t('this period') };
  }
  screen('wallet', { tab: 'wallet' }, () => {
    S.walletAt = 0; S.histAt = 0;   // the tab shown starts a sync
    const head = h('div'), body = h('div');
    mount(page({ title: t('Wallet'), tab: 'wallet', body: [head, body] }));
    return async () => {
      put(head, statusCards(), noteCard());
      if (!walletOn()) { put(body, empty(t('Wallet is off'), t('Turn it on to see your balance, receive and send Monero, and pay in chats. Your agents\' allowances work either way.'), btn(t('Turn on Wallet'), () => go('set-wallet'), { kind: 'pri' }))); return; }
      const [v] = await Promise.all([walletNow(), keeperNow(), workersNow()]);
      if (!walletReady()) { put(body, walletAway(v)); return; }
      const hist = await historyNow(), A = allowanceSum(), can = synced();
      put(body, balanceBlock(v), syncState(v),
        h('div', { class: 'pad btns' }, btn(t('Receive'), () => go('receive'), { kind: 'pri', ic: 'arrow-in' }), btn(t('Send'), () => go('send'), { kind: 'pri', ic: 'arrow-out', disabled: !can })),
        can ? null : h('p', { class: 'help center' }, t('Send works once your wallet is synced.')),
        A ? h('button', { type: 'button', class: 'card tap flex', 'data-allowances': '', onclick: () => go('allowances') }, h('span', { class: 'mid' }, h('b', null, t('Agents\' allowances')),
          h('small', null, t('{amount} XMR left of {amount2} {when}', { amount: xmr(String(A.left)), amount2: xmr(String(A.cap)), when: A.when }))), icon('chev')) : null,
        sec(t('History')),
        hist?.error ? h('div', { class: 'card warn' }, inlineError(hist.error)) : hist?.entries?.length ? list(hist.entries.slice(0, 20).map(txRow))
          : empty(t('No payments yet'), t('Receive shows an address to be paid at.')));
    };
  });

  // Receive (task 8: Wallet, Receive): a new address each time, its QR, Share and Copy; an amount and a note to ask with.
  const uriOf = (addr, amount, note) => {
    const q = [amount ? `tx_amount=${amount}` : null, note ? `tx_description=${encodeURIComponent(note)}` : null].filter(Boolean);
    return `monero:${addr}${q.length ? `?${q.join('&')}` : ''}`;
  };
  screen('receive', { secret: true }, () => {
    const R = { addr: null, index: null, error: null, labelled: '' };
    const body = h('div', { class: 'pad stack center' }), qr = h('div'), amount = input({ inputmode: 'decimal', placeholder: '0.10' }), note = input({ maxlength: '100', placeholder: t('Optional') });
    const amountErr = h('p', { class: 'err', role: 'alert', hidden: true });
    const okAmount = () => { const v = amount.value.trim(), good = v === '' || (atomicOf(v) !== null && atomicOf(v) !== '0'); amountErr.hidden = good; amountErr.textContent = good ? '' : t('Enter an amount in XMR, like 0.25'); return good; };
    amount.addEventListener('blur', okAmount); amount.addEventListener('input', () => { amountErr.hidden = true; drawQr(); }); note.addEventListener('input', () => drawQr());
    const uri = () => uriOf(R.addr, okAmount() && amount.value.trim() ? xmr(atomicOf(amount.value.trim())).replace(/\.?0+$/, '') : '', note.value.trim());
    let lastUri = '';
    const drawQr = () => { if (!R.addr) return; const u = uri(); if (u !== lastUri) { lastUri = u; put(qr, qrBox(u)); } };
    // The note goes with the address in the wallet too (its label), so History says what it was for.
    const keepNote = async () => { const n = note.value.trim(); if (R.index !== null && n !== R.labelled) { try { await backend.call('POST', '/api/wallet/label', { index: R.index, note: n }); R.labelled = n; } catch {} } };
    const make = async () => {
      R.error = null;
      try { const r = await backend.call('POST', '/api/wallet/receive', {}); R.addr = r.address; R.index = r.index; } catch (e) { R.error = e; }
      await refresh();
    };
    mount(page({ title: t('Receive'), body: [body] }));
    void make();
    const form = h('div', { class: 'stack', style: 'text-align:left' }, h('div', null, field(t('Ask for an amount (optional)'), amount, t('XMR')), amountErr), field(t('Note (optional)'), note, t('Goes with the address: the payer\'s wallet shows it.')));
    return () => {
      if (R.error) { put(body, inlineError(R.error), btn(t('Try again'), make, { kind: 'pri' })); return; }
      if (!R.addr) { put(body, h('p', { class: 'lead', role: 'status' }, t('Making a new address…'))); return; }
      drawQr();
      put(body, qr, h('p', { class: 'mono card', 'data-address': '' }, R.addr),
        h('div', { class: 'btns' }, btn(t('Share'), async () => { await keepNote(); await share(uri()); }, { kind: 'pri' }), btn(t('Copy'), async () => { await keepNote(); await copy(uri()); })),
        form, h('p', { class: 'help' }, t('A new address each time keeps payers from linking you. People you chat with can just use Pay.')));
    };
  });

  // Send (task 9: Wallet, Send, Review, Send): to a contact (their address from your chat) or to an address; review; send.
  // Only once synced; the button says why when it can't.
  const ADDR_RE = /\b(?:monero:)?([48][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?|[57][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?|[9AB][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?)\b/;
  /** The address a monero: URI or a pasted text names, and its amount (tx_amount), or null. */
  const addrOf = (tx) => {
    const m = ADDR_RE.exec(String(tx ?? ''));
    if (!m) return null;
    const amt = /[?&]tx_amount=([0-9.]+)/.exec(String(tx))?.[1] ?? null;
    return { addr: m[1], amount: amt };
  };
  function amountField(label, help) {
    const el = input({ inputmode: 'decimal', autocomplete: 'off', class: 'big' }), err = h('p', { class: 'err', role: 'alert', hidden: true });
    const check = () => { const v = el.value.trim(), good = v === 'all' || (atomicOf(v) !== null && atomicOf(v) !== '0'); err.hidden = good; err.textContent = good ? '' : t('Enter an amount in XMR, like 0.25'); el.setAttribute('aria-invalid', good ? 'false' : 'true'); return good; };
    el.addEventListener('blur', check); el.addEventListener('input', () => { if (!err.hidden) { err.hidden = true; el.setAttribute('aria-invalid', 'false'); } });
    return { el, check, err, help: h('p', { class: 'help' }), node: (helpNode) => h('div', null, field(label, el, help), helpNode, err) };
  }
  const haveLine = (v) => { if (!v?.balance) return null; const amount = h('span', { class: v.balance.current ? null : 'stale' }, xmr4(v.balance.unlocked));
    return v.balance.current ? t.parts('You have {amount} XMR spendable', { amount }) : t.parts('You have {amount} XMR (as of {v}) spendable', { amount, v: v.balance.at ? when(v.balance.at) : t('its last sync') }); };
  async function reviewIt(to, amountIn, note, F) {
    if (!amountIn.check()) { put(F.say, inlineError({ message: t('Fix the amount, then review.') })); return; }
    F.busy = true; put(F.say); await refresh();
    const v = amountIn.el.value.trim();
    try {
      const r = await backend.call('POST', '/api/wallet/review', { to, amount: v === 'all' ? 'all' : atomicOf(v), ...(note && { note }) });
      await go('send-review', r);
    } catch (e) { put(F.say, inlineError(e)); }
    F.busy = false; await refresh();
  }
  screen('send', {}, (arg) => {
    const F = { busy: false, say: h('div') }, body = h('div'), foot = h('div');
    const addr = input({ autocapitalize: 'none', spellcheck: 'false', class: 'mono', placeholder: t('Paste or scan'), value: arg?.addr ?? '' }), addrErr = h('p', { class: 'err', role: 'alert', hidden: true });
    const okAddr = () => { const good = addrOf(addr.value) !== null; addrErr.hidden = good; addrErr.textContent = good ? '' : t('Paste their whole Monero address (95 or 106 characters).'); return good; };
    addr.addEventListener('blur', () => { if (addr.value.trim()) okAddr(); }); addr.addEventListener('input', () => { addrErr.hidden = true; });
    const amt = amountField(t('Amount (XMR)')), note = input({ maxlength: '100', placeholder: t('Optional') }), have = h('p', { class: 'help' });
    if (arg?.amount) amt.el.value = arg.amount;
    const scan = () => {
      const sc = scanner((tx) => { const a = addrOf(tx); if (!a) return false; addr.value = a.addr; if (a.amount) amt.el.value = a.amount; sc.stop(); void closeSheet(); return true; });
      sheet({ title: t('Scan an address'), body: [h('div', { class: 'pad stack' }, sc)], onClose: () => sc.stop() });
    };
    const agentTo = arg?.agent ? { agent: arg.agent, keeper: arg.keeper } : null;
    const form = h('div', { class: 'pad stack' }, agentTo ? null : [field(t('Monero address'), addr), addrErr, btn(t('Scan'), scan, { ic: 'scan' })],
      amt.node(h('div', null, have, tbtn(t('Send all'), () => { amt.el.value = 'all'; amt.check(); }))), field(t('Note (optional)'), note, t('Kept with the payment in your History.')));
    mount(page({ title: agentTo ? t('Top up {agent}', { agent: arg.agent }) : t('Send'), body: [body], foot: [foot] }));
    return async () => {
      const v = await walletNow();
      if (!walletReady()) { put(foot); put(body, walletAway(v)); return; }
      put(have, haveLine(v));
      const people = allContacts().filter((c) => !c.local && kindOf(c) === 'person');
      put(body, noteCard(), agentTo ? h('div', { class: 'pad' }, h('p', { class: 'lead' }, t('To {agent}\'s allowance account in the keeper\'s wallet.', { agent: arg.agent }))) : null,
        !agentTo && people.length ? [sec(t('To a contact')), list(people.slice(0, 8).map((c) => row({ compact: true, start: avatar('person', c.name, null, c.did), title: c.name, onclick: () => swap('pay', c.did) })))] : null,
        agentTo ? null : sec(t('Or to an address')), form, F.say, synced() ? null : syncState(v));
      put(foot, btn(F.busy ? t('Checking…') : t('Review'), () => {
        if (agentTo) return reviewIt(agentTo, amt, note.value.trim(), F);
        if (!okAddr()) { put(F.say, inlineError({ message: t('Fix the address, then review.') })); return undefined; }
        return reviewIt({ addr: addrOf(addr.value).addr }, amt, note.value.trim(), F);
      }, { kind: 'pri', disabled: !synced() || F.busy }));
    };
  });

  // Check and send: what goes, to whom, the fee; then Send (the second tap that moves money). arg: the review.
  screen('send-review', {}, (r) => {
    const body = h('div', { class: 'pad stack' }), foot = h('div'), F = { busy: false, error: null };
    mount(page({ title: t('Check and send'), body: [body], foot: [foot] }));
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    const sendIt = async () => {
      F.busy = true; F.error = null; await refresh();
      // Above the pay limit (Settings → Lock): the lock again, the screen's or the words password.
      if (aboveLimit(r.amount)) { try { await askLock(t('Send {amount} XMR', { amount: xmr(r.amount) })); } catch (e) { F.error = e; F.busy = false; await refresh(); return; } }
      try { const done = await backend.call('POST', '/api/wallet/send', { id: r.id }); S.walletAt = 0; S.histAt = 0; S.msgsSeq = -1; await swap('send-done', { ...done, from: r.contact && S.stack.some((e) => e.view === 'chat' && e.arg === r.contact) ? 'chat' : 'wallet' }); return; } catch (e) { F.error = e; }
      F.busy = false; await refresh();
    };
    return () => {
      const c = r?.contact ? contactBy(r.contact) : null, to = r?.agent ? t('{agent}\'s allowance', { agent: r.agent }) : c ? `${c.name} ✓` : null;
      if (!r?.id) { put(foot); put(body, empty(t('Nothing to send'), t('Start again from Send.'))); return; }
      const gone = r.exp <= Date.now() / 1000;
      put(body, h('div', { class: 'list' }, kv(t('To'), to ?? h('span', { class: 'mono' }, `${r.to.slice(0, 4)}…${r.to.slice(-4)}`)),
        kv(t('Amount'), [t('{amount} XMR', { amount: xmr(r.amount) }), fiat(r.amount, { prefix: ' ' })]), kv(t('Network fee'), t('{amount} XMR', { amount: xmr(r.fee) })), r.note ? kv(t('Note'), r.note) : null,
        to ? h('div', { class: 'kv' }, h('span', null, t('Address')), h('span', { class: 'mono' }, `${r.to.slice(0, 4)}…${r.to.slice(-4)}`)) : null),
        h('p', { class: 'help' }, c ? t('Sent to the address {name}\'s identity gave in your chat, so nobody can swap it. Monero payments can\'t be undone.', { name: c.name })
          : r.agent ? t('Moves money from your account to the agent\'s, in the keeper\'s wallet. Monero payments can\'t be undone.')
            : t('Check the first and last 4 characters with the person. Monero payments can\'t be undone.')),
        gone ? h('div', { class: 'card warn' }, h('p', null, t('This check ran out (10 minutes): go back and review again.'))) : null, inlineError(F.error));
      const lim = lockKind() ? xmr(payLimit()) : null, above = aboveLimit(r.amount);
      put(foot, btn(F.busy ? t('Sending…') : t('Send {amount} XMR', { amount: xmr(r.amount) }), sendIt, { kind: 'pri', disabled: F.busy || gone }),
        lim === null ? null : h('p', { class: 'help center' }, payLimit() === '0' ? t('Every payment asks your lock.') : above ? t('Above your {lim} XMR limit: Send asks your lock.', { lim }) : t('Under your {lim} XMR limit, so no lock.', { lim })));
    };
  });
  screen('send-done', {}, (d) => {
    const c = d?.contact ? contactBy(d.contact) : null, chat = d?.from === 'chat';
    const lead = c ? (d.told ? t('{name} sees it in your chat. Confirmed in about 2 minutes.', { name: c.name }) : t('It shows in History. {name} wasn\'t told: the message didn\'t go.', { name: c.name })) : t('It shows in History. Confirmed in about 2 minutes.');
    mount(page({ close: true, onBack: () => (chat ? backTo('chat') : home('wallet')), who: h('h1', { class: 'sr' }, t('Sent')), body: [h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('check')), h('h2', { class: 'big' }, t('Sent {amount} XMR', { amount: xmr(d?.amount ?? '0') })), h('p', { class: 'lead' }, lead))],
      foot: [chat ? btn(t('Back to the chat'), () => backTo('chat'), { kind: 'pri' }) : btn(t('Back to Wallet'), () => home('wallet'), { kind: 'pri' })] }));
  });
  /** Back to the last screen of this view on the stack (a finished payment back to its chat). */
  function backTo(view) {
    const i = S.stack.map((e) => e.view).lastIndexOf(view);
    if (i < 0) { home(); return; }
    const n = S.stack.length - 1 - i;
    if (ours() && H.state?.d === S.stack.length - 1 && n > 0) { H.go(-n - extra(H.state)); return; }
    S.stack = S.stack.slice(0, i + 1);
    if (ours()) H.replaceState(stateOf(i), '');
    void render();
  }

  // Pay in a chat (task 5: the chat, Pay, Review, Send): to the address the contact sent in this chat (signed by their key), or
  // one pasted; an own agent's allowance account in the keeper's wallet. arg: the contact's DID.
  screen('pay', {}, (did) => {
    const F = { busy: false, say: h('div'), found: undefined }, body = h('div'), foot = h('div'), title = h('h1', null, t('Pay'));
    const amt = amountField(t('Amount (XMR)')), note = input({ maxlength: '100', placeholder: t('Optional') }), have = h('p', { class: 'help' }), money = h('p', { class: 'help' });
    const paste = input({ autocapitalize: 'none', spellcheck: 'false', class: 'mono', placeholder: t('Paste their address') });
    amt.el.addEventListener('input', () => { const a = atomicOf(amt.el.value.trim()); put(money, a ? fiat(a, { prefix: t('{value} XMR ', { value: amt.el.value.trim() }) }) : null); });
    mount(page({ who: title, body: [body], foot: [foot] }));
    // Their address: the newest a message of theirs in this chat names (it came signed by their key), else the one used last.
    const lookUp = async () => {
      const r = await backend.call('GET', `/api/messages?contact=${encodeURIComponent(did)}`).catch(() => null);
      const theirs = (r?.messages ?? []).filter((m) => m.dir === 'in').map((m) => ({ ...addrOf(m.text), at: m.at })).filter((x) => x.addr).at(-1) ?? null;
      F.found = theirs;
    };
    void lookUp().then(refresh);
    return async () => {
      const c = contactBy(did), v = await walletNow();
      title.textContent = c ? t('Pay {name}', { name: c.name }) : t('Pay');
      if (!c) { put(foot); put(body, empty(t('Not a contact'), t('It was forgotten.'))); return; }
      if (!walletReady()) { put(foot); put(body, walletAway(v)); return; }
      put(have, haveLine(v));
      const w = workerOf(did), a = w ? policyOf(w.worker) : null;
      const saved = v.payees?.[did] ?? null, theirs = F.found?.addr ?? null, addr = theirs ?? saved;
      const to = a ? { agent: a.name, keeper: a.keeper } : addr ? { contact: did, addr } : null;
      put(body, noteCard(), h('div', { class: 'pad stack' },
        amt.node(h('div', null, have, money)),
        field(t('Note ({name} sees it)', { name: c.name }), note),
        a ? h('p', { class: 'help' }, t('To {name}\'s allowance account in the keeper\'s wallet.', { name: a.name }))
          : addr ? h('p', { class: 'help' }, theirs ? t('To the address {name} sent you in this chat ({addr}…{addr2}).', { name: c.name, addr: addr.slice(0, 4), addr2: addr.slice(-4) }) : t('To the address you paid {name} at before ({addr}…{addr2}).', { name: c.name, addr: addr.slice(0, 4), addr2: addr.slice(-4) }))
            : F.found === undefined ? h('p', { class: 'help', role: 'status' }, t('Looking for their address in your chat…'))
              : [h('div', { class: 'card' }, h('p', null, t('{name} hasn\'t sent you a Monero address in this chat.', { name: c.name })), h('p', { class: 'help' }, t('Ask them for one, or paste one they gave you.')),
                h('div', { class: 'btns' }, btn(t('Ask in the chat'), () => act(() => backend.call('POST', '/api/send', { to: did, text: t('Could you send me your Monero address, so I can pay you?') }), () => toast(t('Asked.')))))),
              field(t('Their Monero address'), paste)],
        F.say, synced() ? null : syncState(v)));
      put(foot, btn(F.busy ? t('Checking…') : t('Review'), () => {
        const tx = to ?? (addrOf(paste.value) ? { contact: did, addr: addrOf(paste.value).addr } : null);
        if (!tx) { put(F.say, inlineError({ message: t('Paste their whole Monero address, then review.') })); return undefined; }
        return reviewIt(tx, amt, note.value.trim(), F);
      }, { kind: 'pri', disabled: !synced() || F.busy }));
    };
  });

  // A payment (History → tap): how much, with whom, when, its state; the transaction for whoever wants it.
  screen('tx', {}, (txid) => {
    const body = h('div', { class: 'pad stack' }), title = h('h1', null, t('Payment'));
    mount(page({ who: title, body: [body] }));
    let tx = null, error = null;
    const load = async () => { try { tx = await backend.call('GET', `/api/wallet/tx?txid=${encodeURIComponent(txid)}`); } catch (e) { error = e; } await refresh(); };
    void load();
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    return () => {
      if (error) { put(body, inlineError(error)); return; }
      if (!tx) { put(body, h('p', { class: 'lead', role: 'status' }, t('Reading the wallet…'))); return; }
      title.textContent = tx.dir === 'in' ? t('Received') : t('Sent');
      const st = txStatus(tx), c = tx.contact ? contactBy(tx.contact) : null;
      put(body, h('div', { class: 'center' }, h('p', { class: `big-num${tx.dir === 'in' ? ' ok' : ''}` }, `${tx.dir === 'in' ? '+' : '−'}${xmr(tx.amount)} `, h('small', null, t('XMR'))),
        h('p', { class: 'help' }, fiat(tx.amount, { suffix: t(' at today\'s price') })), h('p', { class: 'lead' }, [txWho(tx), tx.note ? ` · ${tx.note}` : ''].join(''))),
        h('div', { class: 'list' }, kv(t('Date'), tx.at ? new Date(tx.at * 1000).toLocaleString(L10N.locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : t('Not in a block yet')),
          kv(t('Status'), st ? h('span', { class: 'warn' }, st) : h('span', { class: 'ok' }, t('Confirmed'))),
          kv(t('Network fee'), tx.dir === 'in' ? t('paid by the sender') : t('{amount} XMR', { amount: xmr(tx.fee) })), tx.address ? kv(tx.dir === 'in' ? t('At your address') : t('To'), h('span', { class: 'mono' }, `${tx.address.slice(0, 6)}…${tx.address.slice(-6)}`)) : null),
        h('details', { class: 'more' }, h('summary', null, t('Technical details')), h('p', { class: 'mono' }, t('Transaction {txid}{v}', { txid: tx.txid, v: tx.height ? t(' · block {height}', { height: tx.height.toLocaleString(L10N.locale) }) : '' }))),
        c ? btn(t('Open chat with {name}', { name: c.name }), () => go('chat', c.did)) : null);
    };
  });

  // The agents' allowances (mock "allowances"): what each may spend this period, and Top up from the wallet.
  screen('allowances', {}, () => {
    S.keeperAt = 0;
    const body = h('div');
    mount(page({ title: t('Agents\' allowances'), body: [body] }));
    return async () => {
      const [W] = await Promise.all([workersNow(), keeperNow(), walletNow()]), A = allowanceSum(), live = (W.workers ?? []).filter((w) => w.status === 'enrolled');
      if (!A) { put(body, h('div', { class: 'pad' }, keeperAway(S.keeper) ?? empty(t('No allowances yet'), t('Give an agent an allowance in its keeper entry; it shows here.')))); return; }
      const sw = syncWords();
      const top = (a) => go('send', { agent: a.name, keeper: a.keeper });
      const pickTop = () => (A.mine.length === 1 ? top(A.mine[0]) : sheet({ title: t('Top up which agent?'), body: [list(A.mine.map((a) => row({ compact: true, start: avatar('agent', a.name), title: a.name, sub: t('{amount} XMR left', { amount: xmr(a.remaining) }), onclick: () => { void closeSheet().then(() => top(a)); } })))] }));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, t('Money your agents may spend, kept apart from your wallet. '), h('b', null, t('{amount} XMR', { amount: xmr(String(A.left)) })), t(' left {when}.', { when: A.when })),
        sw ? h('p', { class: `help${synced() ? '' : ' stale'}` }, sw) : null),
        list(A.mine.map((a) => { const w = live.find((x) => x.worker === a.worker); return row({ start: avatar('agent', a.name), title: w?.name ?? a.name, sub: t('{amount} of {amount2} · {v}', { amount: xmr(a.spent), amount2: xmr(a.per_period_max), v: a.approval_above === null ? t('never asks') : a.approval_above === '0' ? t('asks every time') : t('asks above {amount}', { amount: xmr(a.approval_above) }) }), chev: true, onclick: () => go('agent-allowance', a.worker) }); })),
        h('div', { class: 'pad stack' }, walletReady() ? btn(t('Top up allowances'), pickTop, { kind: 'pri', disabled: !synced() }) : null, h('p', { class: 'help' }, t(RECOVERY))));
    };
  });

  // ================================================================ ME: who I am, people, devices
  screen('me', { tab: 'me' }, () => {
    const head = h('div'), body = h('div');
    mount(page({ title: t('Me'), tab: 'me', actions: [ibtn('gear', t('Settings'), () => go('settings'))], body: [head, body] }));
    void loadMe().then(refresh);
    return async () => {
      await groupsNow();
      put(head, statusCards(), noteCard());
      const people = allContacts().filter((c) => kindOf(c) === 'person').length, gs = (S.groups?.groups ?? []).filter(liveGroup), teams = gs.filter(isTeam).length, others = gs.length - teams;
      const pub = S.snap?.pending?.public, has = Boolean(S.snap?.me?.picture);
      put(body,
        h('div', { class: 'card me-card' }, picButton('person', profileName(), 'me', has ? t('Change your picture') : t('Add your picture')),
          h('span', { class: 'mid' }, h('h3', null, profileName()), h('p', { class: 'wline' }, wordsLine(myWords())))),
        h('div', { class: 'pad btns' }, btn(t('My code and my QR'), () => go('my-code'), { kind: 'pri', ic: 'qr' }), btn(t('Scan'), () => go('scan'), { ic: 'scan' })),
        sec(t('You and others')),
        // Your profile (design/profile.md §5): what contacts, or everyone, see of you; the profiles you keep.
        list(row({ compact: true, start: icon('me'), title: t('My profile'), sub: t('Name, about, story; who sees each part'), chev: true, attrs: { 'data-my-profile': '' }, onclick: () => go('my-profile') }),
          row({ compact: true, start: icon('list'), title: t('Kept profiles'), sub: t('Asked again once a day'), chev: true, attrs: { 'data-kept-profiles': '' }, onclick: () => go('profile-kept') })),
        list(row({ compact: true, start: icon('people'), title: t('People and teams'), chev: true, onclick: () => go('people'),
          sub: [t.n(people, '{n} person', '{n} people'), t.n(teams, '{n} team', '{n} teams'), others ? t.n(others, '{n} group', '{n} groups') : null].filter(Boolean).join(' · ') }),
          row({ compact: true, start: icon('link'), title: t('Public code for your website or shop'), sub: pub ? t('On until {date}', { date: day(pub.exp) }) : t('Off'), chev: true, onclick: () => go('invite') }),
          row({ compact: true, start: icon('pen'), title: t('Sign or check a message'), chev: true, onclick: () => go('sign') }),
          row({ compact: true, start: icon('clock'), title: t('How old this identity is'), sub: t('Its first day, and who vouches for it'), chev: true, onclick: () => go('age') })),
        sec(t('Your things')),
        list(row({ compact: true, start: icon('device'), title: t('Devices and computers'), sub: holdsLine(), chev: true, onclick: () => go('devices') }),
          row({ compact: true, start: icon('gear'), title: t('Settings'), sub: t('Wallet, lock, backup, relay'), chev: true, onclick: () => go('settings') })));
    };
  });
  /** What this page holds, in words (the old mode banner): the identity here, a spare, an agent, or a computer's remote. */
  function holdsLine() {
    const mode = backend.mode?.(), seat = S.snap?.me?.seat;
    if (!mode) return t('This computer holds your identity');
    if (mode.kind === 'remote') return t('Controls a computer{v}: no key of yours here', { v: mode.via === 'relay' ? t(', over the relay') : '' });
    if (S.snap?.standby) return t('Standby, reading through {seatOf}', { seatOf: seatOf() });
    if (mode.kind === 'full') return seat?.here === false ? t('Standby: {holder} sends and receives as you', { holder: seat.holder }) : t('Seat: this phone');
    return t('An agent of yours{v}', { v: Number.isInteger(mode.worker) ? t(' (worker {worker})', { worker: mode.worker }) : '' });
  }

  // ---- People and teams: people with their agents, teams by owner, @ from a team. A person's agents are the
  // ones they introduced to you (UI-API.md "Links": a contact's link.linked_by), paired, or waiting for your answer.
  function theirAgents(c) {
    return { paired: allContacts().filter((x) => x.link?.linked_by === c.did && x.did !== c.did), offered: (S.snap?.introductions ?? []).filter((x) => x.from === c.did) };
  }
  function agentsLine(c) {
    const A = theirAgents(c), n = A.paired.length, m = A.offered.length;
    if (!n && !m) return t('None introduced to you yet');
    return [n ? `${n} paired` : null, m ? `${m} ${n ? 'more ' : ''}offered` : null].filter(Boolean).join(' · ');
  }
  /** An agent of mine (as the lists mark it): ours by key, of this machine, or a worker of my keeper. */
  const myAgent = (did) => { const c = contactBy(did); return Boolean(c && kindOf(c) === 'agent' && (c.ours || c.local || workerOf(did))); };
  screen('people', {}, () => {
    const body = h('div');
    mount(page({ title: t('People and teams'), body: [body] }));
    return async () => {
      await Promise.all([groupsNow(), workersNow()]);
      const all = allContacts(), people = all.filter((c) => kindOf(c) === 'person'), gs = (S.groups?.groups ?? []).filter(liveGroup);
      const owned = new Set(people.flatMap((c) => theirAgents(c).paired.map((a) => a.did)));
      const loose = all.filter((c) => kindOf(c) === 'agent' && !myAgent(c.did) && !owned.has(c.did));
      const sub = (c) => {
        if (!c.words_checked && c.words && !c.local) return h('span', { class: 'warn' }, t('Compare words'));
        const n = theirAgents(c).paired.length;
        return [n ? t.n(n, '{n} agent', '{n} agents') : t('no agents'), c.words_checked ? t('words ✓') : null].filter(Boolean).join(' · ');
      };
      const roles = (g) => { const a = g.members.filter(agentM).length, p = g.members.length - a; return `${t.n(p, '{n} person', '{n} people')} · ${t.n(a, '{n} agent', '{n} agents')}`; };
      put(body, sec(t('People')),
        list(people.map((c) => row({ start: avatar('person', c.name, null, c.did), title: c.name, sub: sub(c), chev: true, attrs: { 'data-person': c.did }, onclick: () => go('person', c.did) })))
          ?? h('p', { class: 'help pad' }, t('Nobody yet: add a person with their code, or give them yours.')),
        loose.length ? [sec(t('Friends\' agents')), list(loose.map((c) => row({ start: avatar('agent', c.name, null, c.did), title: c.name, sub: t('Paired with you directly, not introduced'), chev: true, onclick: () => go('chat-info', c.did) })))] : null,
        sec(t('Teams')),
        list(gs.filter(isTeam).map((g) => row({ start: avatar('group', g.name, null, g.gid), title: g.name, sub: roles(g), chev: true, attrs: { 'data-team': g.gid }, onclick: () => go('team', g.gid) })))
          ?? h('p', { class: 'help pad' }, t('No team yet. A team is a group where people bring their agents.')),
        gs.some((g) => !isTeam(g)) ? [sec(t('Groups')), list(gs.filter((g) => !isTeam(g)).map((g) => row({ start: avatar('group', g.name, null, g.gid), title: g.name, sub: roles(g), chev: true, onclick: () => go('group-info', g.gid) })))] : null,
        h('div', { class: 'pad stack' }, btn(t('Add a person'), openNewChat, { kind: 'pri', ic: 'plus' }), btn(t('New group'), () => go('group-make'))));
    };
  });
  // A person's page (the mock's person-ana): their picture (a local one, here), four words, their agents, the groups you share.
  screen('person', {}, (did) => {
    const body = h('div'), title = h('h1', null, t('Person')), acts = h('span');
    mount(page({ who: title, actions: [acts], body: [body] }));
    return async () => {
      await groupsNow();
      const c = contactBy(did);
      if (!c) { title.textContent = t('Person'); put(acts); put(body, empty(t('Not a contact'), t('It was forgotten.'))); return; }
      title.textContent = safeText(c.name);
      put(acts, tbtn(t('Message'), () => go('chat', did)));
      const A = theirAgents(c), tog = (S.groups?.groups ?? []).filter((g) => liveGroup(g) && g.members.some((m) => m.did === did));
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, picButton(kindOf(c), c.name, did, t('Picture for {name}', { name: c.name })),
          c.words ? h('p', { class: 'wline' }, wordsLine(c.words), c.words_checked ? h('span', { class: 'ok', 'aria-label': t('compared') }, ' ✓') : null) : null,
          !c.words_checked && c.words && !c.local ? btn(t('Compare four words'), () => go('compare', did), { auto: true }) : null),
        kindOf(c) === 'person' ? [sec(t('Friends\' agents')),
          list(A.paired.map((a) => row({ start: avatar('agent', a.name, null, a.did), title: a.name, sub: [t('paired with you'), a.link?.purpose].filter(Boolean).join(' · '), end: h('span', { class: 'ok', 'aria-label': t('paired') }, '✓'), onclick: () => go('chat', a.did) })),
            A.offered.map((x) => row({ start: avatar('agent', x.peer_name ?? 'agent'), title: x.peer_name ?? t('An agent'), sub: t('they offer it{v}', { v: x.purpose ? `: ${x.purpose}` : '' }), end: tbtn(t('Add'), () => go('requests')) })))
            ?? h('p', { class: 'help pad' }, t('None yet. An agent of theirs shows here once they introduce it to you.')),
          h('p', { class: 'help pad' }, t('These agents act for them, not for you. You choose how much of their messages reach you.'))] : null,
        kindOf(c) === 'person' ? list(row({ compact: true, start: icon('me'), title: t('Profile'), sub: c.story_new ? t('New story') : t('Their name, about and story'), chev: true, attrs: { 'data-profile-of': did }, onclick: () => go('profile', { did }) })) : null,
        marketOn() && sellers()[did] ? list(row({ compact: true, start: icon('bag'), title: t('Their listings'), sub: t('Shown while their app runs'), chev: true, attrs: { 'data-their-listings': '' }, onclick: () => go('market-seller', { ask: sellers()[did].ask, did }) })) : null,
        tog.length ? [sec(t('Together in')), list(tog.map((g) => row({ compact: true, start: avatar('group', g.name, null, g.gid), title: g.name, chev: true, onclick: () => go(isTeam(g) ? 'team' : 'group', g.gid) })))] : null,
        h('div', { class: 'pad' }, btn(t('Chat settings'), () => go('chat-info', did))));
    };
  });
  // A team (the mock's team-studio): you and your agents, then each person with the agents they introduced to you; @ opens the
  // chat with the name typed. Agents whose person is not known here are listed apart, said so.
  screen('team', {}, (gid) => {
    const body = h('div'), title = h('h1', null, t('Team')), acts = h('span');
    mount(page({ who: title, actions: [acts], body: [body] }));
    const at = (name) => tbtn('@', () => { S.mention = { gid, name }; void go('group', gid); });
    return async () => {
      await Promise.all([groupsNow(), workersNow()]);
      const g = groupBy(gid);
      if (!g) { title.textContent = t('Team'); put(acts); put(body, empty(t('No such team here'), t('It may have been left.'))); return; }
      title.textContent = safeText(g.name);
      put(acts, tbtn(t('Open chat'), () => go('group', gid)));
      const agents = g.members.filter((m) => m.role === 'agent'), people = g.members.filter((m) => m.role !== 'agent' && !m.me), used = new Set();
      const mem = (m, sub) => { used.add(m.did); const ag = m.role === 'agent'; return h('div', { class: 'row', 'data-member': m.did }, avatar(ag ? 'agent' : 'person', m.name, null, m.me ? 'me' : m.contact ? m.did : null),
        h('span', { class: 'mid' }, h('b', null, m.me ? profileName() : m.name), sub ? h('small', null, sub) : null), m.me ? null : h('span', { class: 'end' }, h('span', { 'aria-label': t('Mention {name}', { name: m.name }) }, at(m.name)))); };
      const mine = agents.filter((m) => myAgent(m.did)), me = g.members.find((m) => m.me);
      const groupsOf = people.map((p) => ({ p, ags: agents.filter((a) => !mine.includes(a) && contactBy(a.did)?.link?.linked_by === p.did) }));
      const rest = agents.filter((a) => !mine.includes(a) && !groupsOf.some((x) => x.ags.includes(a)));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, t('A team is a group where each person brings their agents. Type @ and a name to ask someone.'))),
        sec(t('You')), h('div', { class: 'list' }, me ? mem(me) : null, mine.map((m) => mem(m, t('your agent')))),
        groupsOf.map(({ p, ags }) => [sec(p.name), h('div', { class: 'list' }, mem(p), ags.map((a) => mem(a, t('{name}\'s agent', { name: p.name }))))]),
        rest.length ? [sec(t('Friends\' agents')), h('div', { class: 'list' }, rest.map((a) => mem(a, t('whose person is not known here'))))] : null,
        g.mine && g.status === 'member' ? h('div', { class: 'pad' }, btn(t('Add people or agents'), () => go('group-new', gid), { ic: 'plus' })) : null,
        h('div', { class: 'pad' }, btn(t('Team settings'), () => go('group-info', gid))));
    };
  });

  // ---- Public code for your website or shop (the mock's invite, invite-new, invite-on; UI-API.md "Public code"): one code
  // many use for months (Pro only), each new chat waiting for your OK unless you let anyone in; a daily cap, Pause, Stop for good.
  const publicMessage = (p) => t('Start a chat with me on Sigelo: {short}. My four words: {words}. Or open {link}', { short: p.short, words: p.words, link: p.link });
  screen('invite', {}, () => {
    const body = h('div');
    mount(page({ title: t('Public code for your website or shop'), body: [body] }));
    const stop = async (p) => {
      if (await ask({ title: t('Stop this public code?'), text: t('The code stops working everywhere it is posted. Chats already started stay.'), yes: t('Stop it'), no: t('Keep it') })) {
        void act(() => backend.call('POST', '/api/invite/cancel', { id: p.id }), () => toast(t('Public code stopped.')));
      }
    };
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    return () => {
      const p = S.snap?.pending?.public;
      if (!p) {
        put(body, noteCard(), h('div', { class: 'empty left' }, h('h3', null, t('One code for all')),
          h('p', null, t('Put it on your website, your shop window or your business card. Anyone can start a chat with you. Each new chat waits for your OK, unless you let anyone in. It lasts for months and you can stop it any time.')),
          h('p', { class: 'help', 'data-pro': '' }, t('A public code comes with Pro: one allowance for all your agents.')),
          btn(t('Make a public code'), () => go('invite-new'), { kind: 'pri' }),
          h('p', { class: 'help' }, t('For one person, use My code instead: it works once.'))));
        return;
      }
      const reqs = p.requests ?? [];
      put(body, noteCard(), h('div', { class: 'pad stack center' }, p.link ? qrBox(p.link) : null, h('p', { class: 'mono big', 'data-public': '' }, p.short),
        h('p', { class: 'wline' }, wordsLine(p.words)),
        h('p', { class: 'lead' }, t('Answered by you · until {date}{v}', { date: day(p.exp), v: p.paused ? t(' · paused') : '' })),
        h('div', { class: 'btns' }, btn(t('Share'), () => share(publicMessage(p)), { kind: 'pri' }), btn(t('Copy'), () => copy(`${p.short} ${p.words}`)))),
        h('p', { class: 'help pad' }, t('Post the four words beside the code: whoever uses it can check it is yours.')),
        p.open ? null : sec(t('Waiting for your OK{v}', { v: reqs.length ? ` (${reqs.length})` : '' })),
        p.open ? null : reqs.length ? h('div', { class: 'list', 'data-requests': '' }, reqs.map((q) => h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, q.words), h('small', { class: 'wrap mono' }, q.did)),
          h('span', { class: 'btns' }, btn(t('Approve'), () => act(() => backend.call('POST', '/api/public/approve', { id: q.id }), () => toast(t('Chat started.'))), { kind: 'pri' }),
            btn(t('Refuse'), () => act(() => backend.call('POST', '/api/public/refuse', { id: q.id }), () => toast(t('Refused.')))))))) : h('p', { class: 'help pad' }, t('No new chat is waiting.')),
        h('div', { class: 'list' }, kv(t('New chats today'), t('{today} of at most {cap}', { today: p.today, cap: p.cap })), kv(t('Chats started'), String(p.chats)), kv(t('New chats'), p.open ? t('anyone with the code, at once') : t('each waits for your OK'))),
        h('div', { class: 'pad stack' }, btn(p.paused ? t('Resume') : t('Pause'), () => act(() => backend.call('POST', '/api/public/set', { id: p.id, paused: !p.paused }), () => toast(p.paused ? t('New chats are on again.') : t('Paused: nobody can start a chat by it.')))),
          btn(t('Stop for good'), () => stop(p), { kind: 'danger' })));
    };
  });
  screen('invite-new', {}, () => {
    const body = h('div', { class: 'pad stack' }), V = { busy: false, say: null, approve: true };
    const valid = select(t('Valid for'), [['6', t('6 months')], ['1', t('1 month')], ['12', t('1 year')]], '6');
    const cap = select(t('New chats per day at most'), [['50', '50'], ['20', '20'], ['10', '10'], ['100', '100'], ['500', '500']], '50');
    const make = async () => {
      if (V.busy) return;
      V.busy = true; V.say = null; await refresh();
      try { await started('POST', '/api/invite', { public: true, months: Number(valid.value), cap: Number(cap.value), open: !V.approve }); await poll(); V.busy = false; await swap('invite'); return; } catch (e) { V.say = e; }
      V.busy = false; await refresh();
    };
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    const makeBtn = btn(t('Make it'), make, { kind: 'pri' });
    mount(page({ title: t('Public code for your website or shop'), body: [body], foot: [makeBtn] }));
    const form = [h('div', { class: 'list' }, kv(t('Who answers'), t('You'))), field(t('Valid for'), valid),
      h('div', { class: 'list' }, toggle(t('I approve each new chat'), t('Off: anyone with the code is paired at once.'), V.approve, (on) => { V.approve = on; })), field(t('New chats per day at most'), cap)];
    const pro = (e) => (e?.check === 'public_pro' ? h('div', { class: 'card warn' }, h('p', null, t('A public code comes with Pro: one allowance for all your agents. This identity has no Pro yet.'))) : inlineError(e));
    return () => { makeBtn.textContent = V.busy ? t('Making it…') : t('Make it'); put(body, form, V.say ? pro(V.say) : null); };
  });

  // ---- Sign or check a message (UI-API.md "Signed statements"): a text signed with your key, portable (copy,
  // share, send in a chat); checked offline against the identity it carries. A file: its SHA-256 signed, checked against it.
  async function fileHashText(f) {
    const d = await crypto.subtle.digest(t('SHA-256'), await f.arrayBuffer()), hx = Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
    return t('File: {name}\nSize: {size} bytes\nSHA-256: {hx}', { name: f.name, size: f.size, hx });
  }
  const FILE_SIGNED = /^File: (.+)\nSize: (\d+) bytes\nSHA-256: ([0-9a-f]{64})$/;
  screen('sign', {}, (arg) => {
    const text = h('textarea', { rows: 5, maxlength: '10000', placeholder: t('I agree to share the flat costs, 4 ways.') }), say = h('div'), V = { busy: false };
    const pick = h('input', { type: 'file', hidden: true, 'aria-label': t('A file to sign') });
    pick.addEventListener('change', async () => { const f = pick.files?.[0]; pick.value = ''; if (!f) return; try { text.value = await fileHashText(f); put(say); } catch { put(say, inlineError({ message: t('This page can\'t read that file.') })); } });
    const sign = async () => {
      if (V.busy) return;
      if (!text.value.trim()) { put(say, h('p', { class: 'err', role: 'alert' }, t('Write what you want to sign, or pick a file.'))); text.focus?.(); return; }
      V.busy = true; signBtn.textContent = t('Signing…');
      try { const r = await backend.call('POST', '/api/statement/sign', { text: text.value }); V.busy = false; await swap('signed-mine', { statement: r.statement, to: arg?.to ?? null }); return; } catch (e) { put(say, inlineError(e)); }
      V.busy = false; signBtn.textContent = t('Sign');
    };
    const signBtn = btn(t('Sign'), sign, { kind: 'pri', ic: 'pen' });
    const to = arg?.to ? contactBy(arg.to) : null;
    mount(page({ title: t('Sign a message'), body: [h('div', { class: 'pad stack' }, to ? h('p', { class: 'lead' }, t('For {name}: signed, then sent in your chat.', { name: to.name })) : null,
      field(t('What you want to sign'), text, t('Anyone can check that this came from you and was not altered.')), say,
      btn(t('Pick a file instead'), () => pick.click()), pick, to ? null : btn(t('Check someone\'s message instead'), () => swap('check'), { kind: 'ghost' }))], foot: [signBtn] }));
    setTimeout(() => text.focus?.(), 0);
    return () => {};
  });
  // Signed (the mock's sign-done): yours, ready to send in a chat, copy or share. arg: {statement, to}.
  screen('signed-mine', {}, (arg) => {
    const body = h('div', { class: 'pad stack' }), say = h('div');
    mount(page({ title: t('Signed'), body: [body] }));
    const st = String(arg?.statement ?? ''), shown = st.split('\n-- Signed with sigelo')[0];
    const sendTo = async (did) => {
      put(say, h('p', { class: 'help', role: 'status' }, t('Sending…')));
      try { await backend.call('POST', '/api/send', { to: did, statement: st }); if (S.sheet) await closeSheet(); if (arg?.to === did) back(); else await swap('chat', did); } catch (e) { put(say, inlineError(e)); }
    };
    const pickChat = () => {
      const people = allContacts().filter((c) => c.status !== 'pair_again');
      sheet({ title: t('Send in which chat?'), body: [list(people.map((c) => row({ compact: true, start: avatar(kindOf(c), c.name, null, c.did), title: c.name, onclick: () => sendTo(c.did) })))
        ?? h('p', { class: 'help pad' }, t('No chats yet: copy it instead.'))] });
    };
    const to = arg?.to ? contactBy(arg.to) : null;
    put(body, h('div', { class: 'card soft' }, h('p', { class: 'ok big-ok' }, t('✓ Signed by you')), h('p', { class: 'text' }, shown)),
      say, btn(to ? t('Send to {name}', { name: to.name }) : t('Send in a chat'), () => (to ? sendTo(to.did) : pickChat()), { kind: 'pri' }),
      btn(t('Copy signed text'), () => copy(st)), btn(t('Share'), () => share(st), { kind: 'ghost' }),
      h('p', { class: 'help' }, t('The signed text carries your four words and a check line: keep them with it.')));
    return () => {};
  });
  screen('check', {}, (arg) => {
    const text = h('textarea', { rows: 6, value: arg?.text ?? '' }), say = h('div');
    const pick = h('input', { type: 'file', accept: 'text/*,.txt', hidden: true, 'aria-label': t('A file with a signed message') });
    pick.addEventListener('change', async () => { const f = pick.files?.[0]; pick.value = ''; if (!f) return; try { text.value = (await f.text()).slice(0, 400000); put(say); } catch { put(say, inlineError({ message: t('This page can\'t read that file.') })); } });
    const check = () => {
      if (!text.value.trim()) { put(say, h('p', { class: 'err', role: 'alert' }, t('Paste the signed message first, all of it.'))); text.focus?.(); return undefined; }
      return go('statement', { text: text.value });
    };
    mount(page({ title: t('Check a message'), body: [h('div', { class: 'pad stack' }, field(t('Paste a signed message'), text, t('All of it, the last line too.')), say, btn(t('Pick a file'), () => pick.click()), pick)],
      foot: [btn(t('Check'), check, { kind: 'pri' })] }));
    return () => {};
  });
  // A statement checked (the mock's verify-result): who signed it, when, the text as signed. arg: {text} (the portable form).
  screen('statement', {}, (arg) => {
    const body = h('div', { class: 'pad stack' }), say = h('div');
    mount(page({ title: t('Signed message'), body: [body] }));
    let r = null;
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    const pick = h('input', { type: 'file', hidden: true, 'aria-label': t('The file it names') });
    pick.addEventListener('change', async () => {
      const f = pick.files?.[0]; pick.value = '';
      if (!f) return;
      let same = false;
      try { same = (await fileHashText(f)).split('\n')[2] === r.text.split('\n')[2]; } catch { put(say, inlineError({ message: t('This page can\'t read that file.') })); return; }
      put(say, same ? h('p', { class: 'ok', role: 'status' }, t('✓ The same file: not one byte changed.')) : h('p', { class: 'err', role: 'alert' }, t('Not the same file: its bytes differ from the ones signed.')));
    });
    backend.call('POST', '/api/statement/check', { statement: String(arg?.text ?? '') }).then((x) => { r = x; }, (e) => { r = { valid: false, message: plain(e) }; }).then(() => refresh());
    return () => {
      if (!r) { put(body, h('p', { class: 'help' }, t('Checking…'))); return; }
      if (!r.valid) {
        put(body, h('div', { class: 'card warn' }, h('p', { class: 'danger big-ok' }, t('✗ Not a valid signature')), h('p', null, r.message ?? t('It does not check.'))),
          h('p', { class: 'help' }, t('Do not trust what it says. Ask the sender to sign it again.')), btn(t('Check another message'), () => go('check'), { kind: 'pri' }));
        return;
      }
      const by = r.by ?? { kind: 'unknown' }, name = by.kind === 'me' ? t('you') : by.name ?? t('an identity you don\'t know');
      const what = by.kind === 'me' ? t('Not changed since you signed it.')
        : by.kind === 'contact' ? (by.words_checked ? t('Their four words match the ones you compared. Not changed since they signed it.') : t('Not changed since they signed it. Compare four words with them to know the key is theirs.'))
          : t('Not changed since it was signed. Ask the signer which four words they see: the same four words, it\'s them.');
      const at = new Date(r.iat * 1000).toLocaleString(L10N.locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const file = FILE_SIGNED.exec(r.text);
      put(body, h('div', { class: 'card soft' }, h('p', { class: 'ok big-ok' }, t('✓ Signed by {name}', { name })), h('p', { class: 'help' }, what)),
        by.kind === 'contact' && !by.words_checked ? btn(t('Compare four words'), () => go('compare', by.did), { kind: 'pri' }) : null,
        h('div', { class: 'list' }, kv(t('Signed'), at), kv(t('By'), `${by.kind === 'me' ? t('You') : by.name ?? t('Not a contact')} · ${r.words}`),
          r.created ? kv(t('Identity since'), t('{date} (its own date, not proven)', { date: day(Date.parse(r.created) / 1000) })) : null,
          r.current ? null : kv(t('Key'), t('an earlier key of theirs, since replaced'))),
        r.edited ? h('div', { class: 'card warn' }, h('p', null, t('The text shown with it was changed. What was signed is this:'))) : null,
        h('div', { class: 'card' }, h('p', { class: 'text' }, r.text)),
        file ? [btn(t('Compare with the file'), () => pick.click()), pick, say] : null,
        btn(t('Check another message'), () => go('check')));
    };
  });

  // ---- How old this identity is: what shows this identity's age today, from its own bundle (GET /api/attestations): the
  // day its genesis names (its own word) and each service that vouches for it, signed with a date. The Monero record the
  // mock draws needs a wallet transaction this version cannot make: said so, nothing pretended.
  const ADMISSION = { open: t.k('open to anyone'), captcha: t.k('after a captcha'), invite: t.k('invited by a member'), payment: t.k('after a payment'), human: t.k('a person checked'), stake: t.k('a bond held') };
  screen('age', {}, () => {
    const body = h('div', { class: 'pad stack' }), A = { r: null, e: null };
    mount(page({ title: t('How old this identity is'), body: [body] }));
    backend.call('GET', '/api/attestations').then((r) => { A.r = r; }, (e) => { A.e = e; }).then(() => refresh());
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    return () => {
      const r = A.r, list_ = r?.attestations ?? [];
      put(body, h('h3', null, t('Prove your identity is not new')),
        h('p', { class: 'lead' }, t('Some services only trust identities older than a few weeks. A service which vouches for you, signs the day it does.')),
        sec(t('What shows its age today')),
        !r ? (A.e ? inlineError(A.e) : h('p', { class: 'help' }, t('Loading…'))) : [
          h('div', { class: 'list' }, r.created ? kv(t('Made on'), t('{date} · its own date, not proven', { date: day(Date.parse(r.created) / 1000) })) : null,
            list_.map((a) => row({ compact: true, title: a.ctx, sub: [t('vouched for it on {date}', { date: day(a.iat) }), ADMISSION[a.admission] ? t(ADMISSION[a.admission]) : a.admission, t('until {date}', { date: day(a.exp) })].join(' · '), subCls: 'wrap', attrs: { 'data-attestation': a.iss } }))),
          list_.length ? null : h('p', { class: 'help' }, t('No service has vouched for this identity yet.'))],
        h('div', { class: 'card' }, h('p', null, h('b', null, t('Recording it on the Monero chain: not in this version.'))),
          h('p', { class: 'help' }, t('One small transaction would record that this identity exists from that day, public and permanent. This version can\'t make it.'))));
    };
  });

  /** Camera (where the browser has one), an image file or a pasted image, or the text: each text read goes to onText; true stops the camera. */
  function scanner(onText) {
    const status = h('p', { class: 'help', role: 'status' }), video = h('video', { class: 'scan', muted: true, playsInline: true, 'aria-label': t('Camera'), hidden: true });
    const pick = h('input', { type: 'file', accept: 'image/*', 'aria-label': t('An image of the QR'), hidden: true }), text = h('textarea', { rows: 2, autocomplete: 'off', spellcheck: 'false' });
    const say = (tx) => { status.textContent = tx ?? ''; };
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d', { willReadFrequently: true });
    let detector = null, stream = null, timer = 0, busy = false;
    try { if ('BarcodeDetector' in window) detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch {}
    async function decode(src, w, ht, max) {
      if (detector) { try { const r = await detector.detect(src); if (r[0]?.rawValue) return r[0].rawValue; } catch {} }
      const d = await qrDec();
      if (!d || !g) return null;
      const k = Math.min(1, max / Math.max(w, ht));
      canvas.width = Math.max(1, Math.round(w * k)); canvas.height = Math.max(1, Math.round(ht * k));
      g.drawImage(src, 0, 0, canvas.width, canvas.height);
      const px = g.getImageData(0, 0, canvas.width, canvas.height);
      try { return d.jsQR(px.data, px.width, px.height)?.data ?? null; } catch { return null; }
    }
    const stop = () => { clearInterval(timer); timer = 0; stream?.getTracks().forEach((tx) => tx.stop()); stream = null; video.hidden = true; cam.textContent = t('Camera'); };
    const give = async (tx) => { if (await onText(tx)) stop(); };
    async function fromImage(blob) {
      say(t('Reading the image…'));
      let bm;
      try { bm = await createImageBitmap(blob); } catch { say(t('Not an image this page can read.')); return; }
      const tx = (await decode(bm, bm.width, bm.height, 1600)) ?? (await decode(bm, bm.width, bm.height, 800));
      bm.close?.();
      if (tx) { say(''); await give(tx); } else say(t('No QR code found in that image.'));
    }
    const cam = btn(t('Camera'), async () => {
      if (stream) { stop(); say(''); return; }
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch (e) { say(t('No camera here ({name}): use an image, or paste the text.', { name: e.name })); return; }
      video.srcObject = stream; video.hidden = false; cam.textContent = t('Stop the camera');
      await video.play().catch(() => {});
      say(t('Point the camera at the QR.'));
      timer = setInterval(async () => {
        if (busy || video.readyState < 2) return;
        busy = true;
        try { const tx = await decode(video, video.videoWidth, video.videoHeight, 640); if (tx) await give(tx); } finally { busy = false; }
      }, 200);
    }, { kind: 'pri', ic: 'scan' });
    // Feature detection: no getUserMedia, or no camera listed (WebKitGTK on some phones): image and paste only.
    if (!navigator.mediaDevices?.getUserMedia) cam.hidden = true;
    else navigator.mediaDevices.enumerateDevices?.().then((ds) => { if (!ds.some((d) => d.kind === 'videoinput')) { cam.hidden = true; say(t('No camera found: take a photo or a screenshot and use "From an image", or paste the text.')); } }).catch(() => {});
    pick.onchange = () => { const f = pick.files?.[0]; pick.value = ''; if (f) fromImage(f); };
    text.addEventListener('paste', (ev) => {
      const img = [...(ev.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      if (img) { ev.preventDefault(); fromImage(img.getAsFile()); }
    });
    const use = () => { const tx = text.value; text.value = ''; if (tx.trim()) give(tx); };
    const el = h('div', { class: 'stack' }, cam, video, btn(t('From an image'), () => pick.click()), pick,
      field(t('Or paste its text, a code, or a screenshot of it'), text), btn(t('Use the text'), use), status);
    el.stop = stop; el.say = say;
    return el;
  }

  // Devices and computers: this device's place; a remote profile's computers (the apps); on a computer's page the
  // devices it added (DEVICES.md: SAFE here, the device an agent of yours; FULL only in a terminal), and this
  // computer as a new device (by QR). Never remote: moving keys needs a human at that computer.
  function shellComputers(wk) {
    const ask_ = shellAsk(wk);
    return { list: () => ask_('computers'), use: (id) => ask_('computer-use', { id }), add: () => ask_('computer-add'), forget: (id) => ask_('computer-forget', { id }) };
  }
  const COMPUTERS = LOCAL?.computers ?? (PROFILE_SHELL ? shellComputers(PROFILE_SHELL) : null);
  const REVOKE_CONTROL = 'sigelo-agent ui --revoke-control <name>';
  const computerSub = (c) => [c.words ? wordsLine(c.words) : null, c.via === 'relay' ? t('over the relay{v}', { v: c.where ? ` ${c.where}` : '' }) : t('on the LAN{v}', { v: c.where ? ` ${c.where}` : '' }),
    c.last_used ? `used ${ago(c.last_used)}` : null].filter(Boolean).join(' · ');
  const STATE_SAYS = { code: t.k('waiting for the device to scan the code'), words: t.k('compare the four words'), sending: t.k('sending its key, end to end'), done: t.k('added'), refused: t.k('not added'), expired: t.k('the code ran out: add it again') };
  /**
   * This device's row (the mock's devices): the seat's state (multi-device M3, GET /api/seat as v: here, standby reading
   * through <A> or a spare, free, taking), an agent of yours, or a computer's remote.
   */
  function hereRow(v) {
    const mode = backend.mode?.(), seat = S.snap?.me?.seat, where = backend === http ? 'computer' : 'phone';
    const sr = (title, sub, state, ic = 'device') => row({ start: icon(ic), title, sub, subCls: 'wrap', attrs: { 'data-seat': state } });
    if (mode?.kind !== 'remote' && v?.state && v.state !== 'none') {
      if (v.state === 'taking') return sr(t('Taking the seat'), t('This {where} is about to send and receive as you.', { where }), 'taking');
      if (v.state === 'free') return sr(t('Seat: free'), t('No device sends and receives as you right now.'), 'free');
      if (v.state === 'standby') {
        return v.reads ? sr(t('Standby, reading through {holder}', { holder: v.holder }), t('{v}Your messages wait at the relay for it.', { v: v.seen ? t('Last seen {time}. ', { time: hhmm(v.seen) }) : '' }), 'standby')
          : sr(t('Standby: {holder} sends and receives as you', { holder: v.holder }), t('This {where} is a spare. Take the seat only if {holder} is stopped or lost.', { where, holder: v.holder }), 'standby');
      }
      return sr(t('Seat: this {where}', { where }), t('This {where} sends and receives as you.{v}', { where, v: mode?.kind === 'full' ? t(' Your key is sealed by the phone.') : '' }), 'here', 'check');
    }
    if (!mode) return row({ start: icon('check'), title: t('Holds your identity'), sub: t('Signs in as you. Your key is in this computer\'s identity file.'), subCls: 'wrap' });
    if (mode.kind === 'remote') return row({ start: icon('device'), title: t('Controls a computer'), sub: t('{v}No key of yours on this phone.', { v: mode.via === 'relay' ? t('Over the relay. ') : '' }), subCls: 'wrap' });
    if (mode.kind === 'full' && seat?.here === false) return row({ start: icon('device'), title: t('A spare'), sub: t('{holder} sends and receives as you now. Take the seat only if that one is stopped or lost.', { holder: seat.holder }), subCls: 'wrap' });
    if (mode.kind === 'full') return row({ start: icon('check'), title: t('Holds your identity'), sub: t('Signs in as you. Your key is sealed by the phone.'), subCls: 'wrap' });
    return row({ start: icon('agent'), title: t('An agent of yours'), sub: t('It holds its own key{v}, vouched for by yours.', { v: Number.isInteger(mode.worker) ? t(' (worker {worker})', { worker: mode.worker }) : '' }), subCls: 'wrap' });
  }
  screen('devices', { secret: () => backend === http }, () => {
    const here = h('div'), comp = h('div'), devs = h('div'), kept = h('div'), C = { r: null, say: null, done: null, asked: false };
    const D = devicesPart();
    mount(page({ title: t('Devices and computers'), body: [here, comp, devs, kept] }));
    S.leave = () => D.stop();
    const load = () => COMPUTERS.list().then((r) => { C.r = r; return refresh(); }, (e) => { C.r = null; C.say = e.check === 'not_remote' ? null : e; return refresh(); });
    const run = async (fn, after) => { C.say = null; C.done = null; try { const r = await fn(); if (!r?.reload) { after?.(r); await load(); } } catch (e) { C.say = e; await refresh(); } };
    return async () => {
      const v = backend.mode?.()?.kind === 'remote' ? null : await seatNow(), open = v && (v.state === 'standby' || v.state === 'free');
      put(here, sec(backend === http ? t('This computer') : t('This phone')), list(hereRow(v)),
        open && v.take === 'here' ? h('div', { class: 'pad' }, btn(t('Take the seat'), () => seatTake(v), { kind: 'pri' })) : null,
        open && v.take === 'terminal' ? h('p', { class: 'help pad' }, t('To take it here: sigelo-agent device seat take (it asks {v}), or --force if that one is lost.', { v: v.holder ?? t('the seat') })) : null,
        !v && LOCAL && S.snap?.me?.seat?.here === false ? h('div', { class: 'pad' }, btn(t('Take the seat'), () => seatTake(), { kind: 'pri' })) : null);
      if (COMPUTERS && !C.asked) { C.asked = true; void load(); }
      if (COMPUTERS && C.r) {
        const { active, limit, computers } = C.r;
        const forget = async (c) => {
          if (!(await ask({ title: t('Forget {name}?', { name: c.name }), text: t('This phone drops its control key for it. The computer keeps the control until you revoke it there: {REVOKE_CONTROL}', { REVOKE_CONTROL }), yes: t('Forget {name}', { name: c.name }) }))) return;
          await run(() => COMPUTERS.forget(c.id), (r) => { C.done = t('{name} forgotten on this phone. Revoke it on the computer too: {v}', { name: c.name, v: r?.revoke ?? REVOKE_CONTROL }); });
        };
        put(comp, sec(t('Computers this phone can control')), C.done ? h('div', { class: 'card warn' }, h('p', null, C.done)) : null, inlineError(C.say),
          list(computers.map((c) => row({ start: icon('device'), title: c.name, sub: computerSub(c), attrs: { 'data-computer': c.id },
            end: [c.id === active ? h('span', { class: 'ok' }, t('In use')) : tbtn(t('Use'), () => run(() => COMPUTERS.use(c.id))), tbtn(t('Forget'), () => forget(c))] }))) ?? h('p', { class: 'help pad' }, t('No computer yet.')),
          h('div', { class: 'pad stack' }, btn(t('Connect a computer'), () => run(() => COMPUTERS.add()), { ic: 'plus', disabled: computers.length >= limit }),
            h('p', { class: 'help' }, computers.length >= limit ? t('At most {limit} computers: forget one to add another.', { limit }) : t('Each computer is paired once, by its code or QR.'))));
      } else put(comp, C.say ? inlineError(C.say) : null);
      const move = h('details', { class: 'more pad' }, h('summary', null, t('Move signing in to another device')), h('p', { class: 'help' }, t('Only one device sends and receives as you at a time: the seat. To move it, open Sigelo there: on a standby that holds your identity, "Take the seat".')));
      if (backend === http) { put(devs, D.el, move); await D.update(); } else if (backend.mode?.()?.kind === 'full') put(devs, move);
      await keptPart(kept);
    };
  });
  const RESTORE_AGES = [['day', t.k('1 day')], ['week', t.k('1 week')], ['month', t.k('1 month')], ['all', t.k('Everything')]];
  /**
   * Multi-device M4: the sealed copy at the relay (GET /api/devices/vault: off by default, its one sentence under the switch;
   * the app shows it, set at the seat on a computer) and the restore age (how far back a new device gets your messages).
   */
  async function keptPart(el) {
    if (backend.mode?.()?.kind === 'remote') { put(el); return; }
    const [v, st] = await Promise.all([backend.call('GET', '/api/devices/vault').catch(() => null), backend.call('GET', '/api/settings').catch(() => null)]);
    const flip = (on, box) => { box.disabled = true; void act(() => backend.call('POST', '/api/devices/vault', { on })); };
    // Pro only (the relay writes the copy for a Pro licence alone): off and not Pro, the switch is greyed and its row leads to
    // the relay page; on and the licence lapsed, nothing is refreshed and the last copy stays until it expires (paused).
    const noPro = v?.pro === false, needs = noPro && v.needs ? list(row({ compact: true, title: v.needs, chev: true, attrs: { 'data-vault-pro': '' }, onclick: () => go('set-relay') })) : null;
    put(el, v ? [sec(t('Sealed copy')), list(toggle(v.label, v.says, v.on, flip, { disabled: v.here === false || (noPro && !v.on) })),
      v.here === false ? h('p', { class: 'help pad' }, t('Turned on and off on the device that holds the seat.')) : v.paused ? [h('p', { class: 'help pad', 'data-vault-paused': '' }, t('Paused: the relay keeps the last copy until {date}.', { date: day(v.paused) })), needs]
        : noPro ? needs : v.on ? [v.at ? h('p', { class: 'help pad', 'data-vault-at': '' }, t('Refreshed {when}.', { when: when(v.at) })) : null,
        h('div', { class: 'pad' }, btn(t('Refresh now'), () => act(() => backend.call('POST', '/api/devices/vault', { refresh: true }))))] : null] : null,
    st?.restore_age ? [sec(t('How far back a new device gets your messages')), radios(t('How far back a new device gets your messages'), tRows(RESTORE_AGES), st.restore_age, (x) => void act(() => backend.call('POST', '/api/settings', { restore_age: x })))] : null);
  }
  /** A computer's devices (DEVICES.md), carried from the old page: add online or offline, the list, this computer as the new device. */
  function devicesPart() {
    const adding = h('div', { class: 'pad stack' }), offline = h('div', { class: 'pad' }), lst = h('div'), joining = h('div', { class: 'pad stack' }), words = h('div');
    const name = input({ autocapitalize: 'none', maxlength: '20', placeholder: t('phone') }), myName = input({ autocapitalize: 'none', maxlength: '20', placeholder: t('device') });
    const D = { got: new Map(), count: 0, need: false, offline: null, timer: 0, result: null };
    const addDevice = (off) => act(() => backend.call('POST', '/api/devices/add', { name: name.value.trim(), ...(off && { offline: true }) }), (r) => { name.value = ''; if (off) showFrames(r); });
    function showFrames(r) {
      clearInterval(D.timer);
      D.offline = { ...r, at: 0 };
      const cv = h('div'), label = h('p', { class: 'help center' });
      const draw = async () => { const o = D.offline; if (!o?.frames) return; const c = await qrCanvas(o.frames[o.at]); put(cv, c ?? h('p', { class: 'mono' }, o.frames[o.at])); label.textContent = t('Frame {v} of {length}', { v: o.at + 1, length: o.frames.length }); };
      const next = () => { if (!D.offline?.frames) return; D.offline.at = (D.offline.at + 1) % D.offline.frames.length; void draw(); };
      put(offline, h('div', { class: 'card stack' }, h('p', null, t('{name}: scan every frame on the device, any order (worker {worker}).', { name: r.name, worker: r.worker })), cv, label,
        h('div', { class: 'btns' }, btn(t('Next frame'), next), btn(t('All scanned: show the words'), wordsNow, { kind: 'pri' }))));
      void draw();
      if (r.frames.length > 1) D.timer = setInterval(next, 1000);
    }
    // The words never share the screen with the frames: those go first, and the words come once.
    async function wordsNow() {
      clearInterval(D.timer);
      const o = D.offline;
      D.offline = null;
      put(offline, h('p', { class: 'help' }, t('Getting the words…')));
      let w = null;
      try { w = (await backend.call('POST', '/api/devices/words', { id: o.id })).words; } catch (e) { put(offline, inlineError(e)); return; }
      put(offline, h('div', { class: 'card stack' }, h('p', null, t('Type these on {name} (shown once; never photograph them with the frames):', { name: o.name })), fourWords(w.split(' ')),
        h('p', { class: 'mono' }, t('It shows worker {worker}, {did}', { worker: o.worker, did: o.did })), h('p', { class: 'help' }, t('Its invite lives 7 days: keep this page open (or come back) once the device is online, so its answer is read.')),
        btn(t('Typed: hide them'), () => put(offline), { kind: 'pri' })));
      w = null;
    }
    const send = async (texts, typed) => {
      D.result = null;
      try {
        const r = await backend.call('POST', '/api/devices/scan', { texts, name: myName.value.trim() || 'device', ...(typed !== undefined && { words: typed }) });
        if (r.kind === 'offline' && r.state === 'frames') { D.count = r.count; scan.say(t('{have} of {count} frames; still missing {missing}', { have: r.have, count: r.count, missing: r.missing.join(', ') })); return false; }
        if (r.kind === 'offline' && r.state === 'words') { D.count = r.count; D.need = true; scan.say(t('All {count} frame(s) read.', { count: r.count })); askWords(); return true; }
        D.result = r; D.got.clear(); D.need = false; put(words); scan.say('');
        if (r.kind === 'online') scan.say(t('Pairing with the giving side…'));
        await poll();
        return true;
      } catch (e) { scan.say(''); S.note = e; await refresh(); return e.check !== 'device_frame'; }
    };
    const scan = scanner(async (tx) => {
      const text = tx.trim();
      if (!/^SGD1/.test(text)) { D.got.clear(); return send([text]); }
      const k = text.slice(4, 8);   // frame index and count: keep each once
      if (D.got.get(k) === text) return false;
      D.got.set(k, text);
      return send([...D.got.values()]);
    });
    function askWords() {
      const w = h('input', { type: 'password', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
      const go_ = async () => { const typed = w.value; w.value = ''; await send([...D.got.values()], typed); if (D.need) w.focus(); };
      w.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void go_(); });
      put(words, h('div', { class: 'card stack' }, field(t('Type the words the giving screen shows (not shown here)'), w), btn(t('Open'), go_, { kind: 'pri' })));
      w.focus();
    }
    const el = h('div', null, sec(t('Add a device')),
      h('div', { class: 'pad stack' }, field(t('Its name'), name, t('a-z, 0-9, _ and -. It becomes an agent of yours with its own key, vouched for 14 days and renewed. To give it your identity too, use a terminal: sigelo-agent device add --name <n> --full.')),
        h('div', { class: 'btns' }, btn(t('Add (online)'), () => addDevice(false), { kind: 'pri' }), btn(t('Add offline'), () => addDevice(true)))),
      adding, offline, sec(t('Your devices')), lst, h('div', { class: 'pad' }, btn(t('Send the list to every device'), () => act(() => backend.call('POST', '/api/devices/sync')))),
      sec(t('This is the new device')), h('div', { class: 'pad stack' }, field(t('Name for this device'), myName, t('Scan the QR the other screen shows: the online code, or every frame of an offline one.')), scan, words), joining);
    const update = async () => {
      const L = await backend.call('GET', '/api/devices').catch((e) => { S.note = e; return null; });
      if (!L) return;
      const cards = [];
      for (const a of L.adding) {
        const kids = [h('p', null, h('b', null, a.name), t(' · worker {worker} · {v}', { worker: a.worker, v: STATE_SAYS[a.state] ? t(STATE_SAYS[a.state]) : a.state }))];
        if (a.state === 'code') kids.push((await qrCanvas(a.qr)) ?? '', h('p', { class: 'mono' }, a.qr), h('p', null, t('or type '), h('b', { class: 'code sm' }, a.short), ' · ', countdown(a.exp), t(' left, once')));
        else if (a.state === 'words') {
          kids.push(h('p', null, t('Do the device\'s four words read:')), a.words ? fourWords(a.words) : h('p', { class: 'help' }, t('(not known yet)')),
            h('div', { class: 'btns' }, btn(t('They match: send its key'), () => act(() => backend.call('POST', '/api/devices/confirm', { id: a.id, match: true })), { kind: 'pri' }),
              btn(t('They don\'t match'), () => act(() => backend.call('POST', '/api/devices/confirm', { id: a.id, match: false })), { kind: 'danger' })));
        }
        if (a.check) kids.push(h('p', { class: 'warn' }, a.detail ?? a.check));
        cards.push(h('div', { class: 'card stack' }, kids));
      }
      put(adding, cards);
      const revoke = async (d, lost) => {
        const yes = await ask(lost ? { title: t('{name} lost or stolen?', { name: d.name }), text: t('It is revoked and forgotten now{v}.', { v: d.rank === 'full' ? t('; it held your identity: the steps with your 25 words follow') : '' }), yes: t('Revoke {name} now', { name: d.name }) }
          : { title: t('Revoke {name}?', { name: d.name }), text: t('It is told to delete its keys, and forgotten here when it answers.'), yes: t('Revoke {name}', { name: d.name }) });
        if (!yes) return;
        void act(() => backend.call('POST', '/api/devices/revoke', { name: d.name, ...(lost && { lost: true }) }), (r) => {
          if (r.steps) S.note = { message: [...r.steps.now.map((x) => t('Done: {x}', { x })), t('With your 25 words:'), ...r.steps.words.map((x, i) => `${i + 1}. ${x}`)].join('\n') };
        });
      };
      // Restored from the sealed copy: a device not seen since says so, and Revoke comes first (design §4).
      const unseen = (d) => L.restored && !d.revoked && d.via !== 'here' && !(d.seen >= L.restored);
      put(lst, list(L.devices.map((d) => row({ start: icon('device'), title: d.name, attrs: { 'data-device': d.name, ...(unseen(d) && { 'data-unseen': '' }) },
        sub: [t('worker {worker}', { worker: d.worker }), d.via === 'here' ? t('this machine') : null, d.rank === 'full' ? t('holds your identity') : null, d.role === 'keep' ? t('backup only') : null,
          d.revoked ? t('revoked {when}', { when: when(d.revoked) }) : unseen(d) ? t('not seen since you restored') : d.paired ? t('paired') : t('not paired yet'), t('added {when}', { when: when(d.added) })].filter(Boolean).join(' · '),
        end: d.revoked || d.via === 'here' ? null : unseen(d) ? [h('button', { type: 'button', class: 'tb danger', onclick: () => revoke(d, true) }, t('Revoke'))] : [tbtn(t('Revoke'), () => revoke(d, false)), tbtn(t('Lost'), () => revoke(d, true))] })))
        ?? h('p', { class: 'help pad' }, L.list ? t('None left.') : t('None yet: Add a device.')));
      const j = L.joining, r = D.result, out = [];
      if (j) {
        if (j.state === 'joining') out.push(h('p', null, t('Pairing with the giving side…')));
        if (j.state === 'words') out.push(h('div', { class: 'card stack' }, h('p', null, t('The giving screen asks whether its words read:')), j.words ? fourWords(j.words) : h('p', { class: 'help' }, t('(waiting for the pairing)')), h('p', { class: 'help' }, t('Answer there; this device gets its key once you do.'))));
        if (j.state === 'done') out.push(h('p', { class: 'ok' }, t('✓ This device is worker {v} ({did}), in {file}', { v: j.worker ?? '?', did: j.did, file: j.file })));
        if (j.state === 'failed') out.push(h('div', { class: 'card warn' }, inlineError({ check: j.check, message: j.message, long: j.long })));
      }
      if (r?.kind === 'offline' && r.state === 'done') out.push(h('p', { class: 'ok' }, t('✓ This device is worker {worker} ({did}) of {operator}, in {file}{v}. Check the DID against the giving screen.', { worker: r.worker, did: r.did, operator: r.operator, file: r.file, v: r.paired ? t(', paired') : t('; it pairs once the giving side is online') })));
      put(joining, out);
    };
    return { el, update, stop: () => { scan.stop(); clearInterval(D.timer); } };
  }

  // ================================================================ SETTINGS: this profile, this phone
  screen('settings', {}, () => {
    const body = h('div');
    mount(page({ title: t('Settings'), body: [body] }));
    void loadMe().then(versionNow).then(lockState).then(transferSettingsNow).then(stayNow).then(pushNow).then(alertsNow).then(refresh);
    return () => {
      const me = S.snap?.me, n = S.profiles?.profiles?.length;
      put(body, sec(t('This profile: {profileName}', { profileName: profileName() })),
        list(row({ compact: true, start: icon('wallet'), title: t('Wallet'), sub: walletOn() ? t('On') : t('Off'), chev: true, onclick: () => go('set-wallet') }),
          row({ compact: true, start: icon('bag'), title: t('Market'), sub: marketOn() ? t('On') : t('Off'), chev: true, onclick: () => go('set-market'), attrs: { 'data-set-market': '' } }),
          row({ compact: true, start: icon('shield'), title: t('Backup and recovery'), sub: backupLine(), chev: true, onclick: () => go('set-backup') }),
          row({ compact: true, start: icon('send'), title: t('Relay'), sub: me ? `${me.relay} · ${me.online ? t('connected') : t('not connected')}` : null, chev: true, onclick: () => go('set-relay') }),
          row({ compact: true, start: icon('chat'), title: t('Chats and history'), chev: true, onclick: () => go('set-chats') }),
          row({ compact: true, start: icon('shield'), title: t('Privacy'), sub: S.snap?.transfers ? t('Files: {v}', { v: t(ROUTE_WORD[S.transferSettings?.route ?? ROUTE_DEFAULT]).toLowerCase() }) : null, chev: true, onclick: () => go('set-privacy') }),
          row({ compact: true, start: icon('bell'), title: t('Notifications'), sub: [ALERT_WORD[N.alerts] ? t(ALERT_WORD[N.alerts]) : null, wakeLine()].filter(Boolean).join(' · ') || null, chev: true, onclick: () => go('set-notify') })),
        sec(LOCAL || SHELL ? t('This phone') : t('This computer')),
        list(row({ compact: true, start: icon('lock'), title: t('Lock'), sub: lockLine(), chev: true, onclick: () => go('set-lock') }),
          PROFILES ? row({ compact: true, start: icon('people'), title: t('Profiles'), sub: n ? t('{n} on this phone', { n }) : null, chev: true, onclick: () => go('profiles-manage') }) : null,
          row({ compact: true, start: icon('pen'), title: t('Appearance'), sub: t('Theme and colour'), chev: true, onclick: () => go('set-appearance') }),
          langsAll().length > 1 ? row({ compact: true, start: icon('globe'), title: t('Language'), sub: langNow(), chev: true, onclick: () => go('set-language'), attrs: { 'data-lang-row': '' } }) : null,
          row({ compact: true, start: icon('info'), title: t('About'), sub: versionLine(), chev: true, onclick: () => go('about') })),
        S.transferSettings?.camera ? h('div', { class: 'list' }, toggle(t('Keep location in photos'), t('Off: where a photo was taken is removed before it goes'), S.transferSettings.keep_location === true,
          (x) => act(() => backend.call('POST', '/api/transfers/settings', { keep_location: x }), (y) => { S.transferSettings = { ...S.transferSettings, ...y }; }))) : null);
    };
  });
  // The Android app's asks for this phone (LOCAL.stay, StayConnected.java's op): notifications, and the battery exemption that
  // Built in push needs to keep its connection while the phone sleeps. Asked when the user picks Built in, each after one line
  // why, one at a time, never at a start; the battery exemption asked that once only (asked). A refusal is never final: a row
  // says what it costs and its tap asks again, or once Android stops asking, opens the app's page in the system's settings.
  const STAY = LOCAL?.stay ?? null;
  const stayNow = async () => { if (STAY) { try { S.stay = await STAY.get(); } catch { S.stay = null; } } };
  // Back from the system's page (a prompt, the battery list, the notification settings): what it now says.
  globalThis.document?.addEventListener?.('visibilitychange', () => { if (STAY && S.stay && !document.hidden) void stayNow().then(refresh); });
  // Settings → Notifications (the Android app): the push mode, one of three for the phone (apps/android/README.md): Built in (the
  // default: the app's own connection to push.sigelo.ai wakes it when mail waits, swiped away too), Push app (LOCAL.push through
  // the user's UnifiedPush app, §1 B), or Off. Each names what it said and what the relay said; Push app names the push app used
  // (a choice when there are several); no push app: said, with what to install, and Built in offered. The computer's page and
  // the GTK app: none (phone first).
  const PUSH = LOCAL?.push ?? null;
  const pushNow = async () => { if (PUSH) { try { S.push = await PUSH.get(); } catch { S.push = null; } } };
  PUSH?.onChange?.(() => { void pushNow().then(refresh); });
  globalThis.document?.addEventListener?.('visibilitychange', () => { if (PUSH && S.push && !document.hidden) void pushNow().then(refresh); });
  const wakeMode = () => S.push?.mode ?? 'off';
  const wakeLine = () => (S.push ? { builtin: t('Built in'), app: t('Push app'), off: t('Off') }[wakeMode()] : null);
  async function askNotify() {
    if (S.stay && !S.stay.notify) S.stay = await STAY.notifications(await ask({ title: t('Allow notifications?'), text: S.stay.notifyBlocked ? t('So new messages can tell you. In the settings that open, switch on Notifications.') : t('So new messages can tell you.'), yes: S.stay.notifyBlocked ? t('Open settings') : t('Allow'), no: t('Not now'), danger: false }));
  }
  async function setWake(mode) {
    if (mode === 'app' && S.push?.mode === 'app') return;
    S.push = await PUSH.set({ mode });
    if (mode === 'off') return;
    await askNotify();
    if (mode === 'builtin' && S.stay && !S.stay.exempt && !S.stay.asked) S.stay = await STAY.battery(await ask({ title: t('Let it run in the background?'), text: t('Without this, Android may pause the connection to save battery.'), yes: t('Allow'), no: t('Not now'), danger: false }));
  }
  const PUSH_SAYS = {
    registering: (n) => t('Waiting for {n}…', { n }), ok: (n) => t('Ready: {n} wakes sigelo when a message waits.', { n }), pick: () => t('Pick the push app to use.'),
    failed: (n, r) => t('{n} refused{v}. Pick it again, or use Built in.', { n, v: r ? `: ${r}` : '' }), unregistered: (n) => t('{n} dropped sigelo. Pick it again.', { n }), unavailable: (n) => t('{n} is not reachable now; it retries by itself.', { n }),
  };
  const BUILTIN_SAYS = { registering: t.k('Connecting…'), ok: t.k('Ready: sigelo wakes when a message waits.'), unavailable: t.k('Not connected now; it retries by itself.'), failed: (r) => t('Push failed{v}.', { v: r ? `: ${r}` : '' }) };
  const RELAY_SAYS = { pending: t.k('Relay: told at the next connection.'), registered: t.k('Relay: registered.'), unsupported: t.k('Your relay does not take push yet: messages arrive when you open the app.'), off: t.k('Relay: removed.') };
  // First run (2026-11-25: notices were missed): with Built in the mode, the battery exemption asked once, with the same
  // line why, once the app is open (no lock, no other sheet); asked is the shell's, kept for the phone, so never again. A
  // refusal leaves Settings' row, nothing else.
  let batteryAsked = false;
  async function batteryFirstRun() {
    if (batteryAsked || !STAY || !PUSH || S.sheet || L.locked) return;
    batteryAsked = true;
    await stayNow(); await pushNow();
    if (S.push?.mode !== 'builtin' || !S.stay || S.stay.exempt || S.stay.asked) return;
    S.stay = await STAY.battery(await ask({ title: t('Let it run in the background?'), text: t('Without this, Android may pause the connection to save battery.'), yes: t('Allow'), no: t('Not now'), danger: false }));
  }
  const relayLine = (R) => (R?.state === 'refused' ? t('The relay refused it. {reason}', { reason: plain({ check: R.code, message: R.detail }) }) : RELAY_SAYS[R?.state] ? t(RELAY_SAYS[R.state]) : null);
  const pushBlock = () => {
    const P = S.push;
    if (!P) return null;
    if (P.mode === 'builtin') {
      const said = BUILTIN_SAYS[P.state], line = typeof said === 'function' ? said(P.reason) : said ? t(said) : '';
      return h('div', { class: 'pad stack', 'data-push': P.state }, h('p', { class: 'help' }, line), P.state === 'ok' && relayLine(P.relay) ? h('p', { class: 'help' }, relayLine(P.relay)) : null);
    }
    const name = P.distributors.find((d) => d.id === P.distributor)?.name ?? t('the push app');
    if (P.state === 'none') {
      return h('div', { class: 'card warn stack', 'data-push': 'none' }, h('p', null, h('b', null, t('No push app on this phone.'))),
        h('p', { class: 'help' }, t('Install ntfy (F-Droid), and in its settings set the server to push.sigelo.ai, or your own. Or use Built in.')));
    }
    return [P.distributors.length > 1 ? [sec(t('Push app')), radios(t('Push app'), P.distributors.map((d) => [d.id, d.name]), P.distributor, (v) => act(async () => { S.push = await PUSH.set({ mode: 'app', distributor: v }); }))] : null,
      h('div', { class: 'pad stack', 'data-push': P.state }, h('p', { class: 'help' }, PUSH_SAYS[P.state]?.(name, P.reason) ?? ''), P.state === 'ok' && relayLine(P.relay) ? h('p', { class: 'help' }, relayLine(P.relay)) : null)];
  };
  screen('set-notify', {}, () => {
    const body = h('div');
    mount(page({ title: t('Notifications'), body: [body] }));
    void stayNow().then(pushNow).then(alertsNow).then(refresh);
    // A standby (multi-device, GET /api/seat: standby reading through <A>; 2026-12-05): said in one line.
    let seat = null;
    if (backend.mode?.()?.kind !== 'remote') void seatNow().then((v) => { seat = v; return refresh(); });
    // "Alert me about" (2026-11-27, the Owner: one place): the system notifications and the in-app banner alike; per chat, Notifications.
    const setAlerts = (v) => act(() => backend.call('POST', '/api/settings', { alerts: v }), (x) => { N.alerts = x.alerts ?? v; N.alertsAt = Date.now(); if (N.alerts !== 'none') void notifyAsk(); });
    const setRing = (v) => act(() => backend.call('POST', '/api/settings', { ring_calls: v }), (x) => { N.ring = typeof x.ring_calls === 'boolean' ? x.ring_calls : v; N.ringAlone = x.ring_alone === true; });
    return () => {
      const mode = wakeMode();
      const standby = seat?.state === 'standby' && seat.reads ? h('p', { class: 'help pad', 'data-standby': '' }, t('This {v} is a standby: messages arrive through {holder} and only while it is online.', { v: backend === http ? 'computer' : 'phone', holder: seat.holder })) : null;
      put(body, noteCard(), standby, sec(t('Alert me about')),
        N.alerts ? radios(t('Alert me about'), [['all', t('Everyone')], ['people', t('People only'), t('Not agents')], ['none', t('Nobody'), t('Messages still come, with a count')]], N.alerts, setAlerts) : h('p', { class: 'pad help' }, t('Loading…')),
        h('p', { class: 'help pad' }, t('The sender\'s name only, never the text. To quiet one chat: Notifications, in its settings.')),
        webNotifyRow(),
        // Stories (design/profile.md §4): a contact's new post rings its picture in Chats; a notification only when this is on.
        sec(t('Stories')), h('div', { class: 'list', 'data-stories-notify': storiesNotify() ? 'on' : 'off' }, toggle(t('Stories'), t('Tell me when a contact posts. Off: only a ring on their picture in Chats.'), storiesNotify(),
          (on) => { prefs.set(`stories-notify:${meKey()}`, on ? 'on' : null); void refresh(); })),
        // "Ring this device for calls": this device only (never synced); off, a ring neither sounds nor shows here.
        typeof N.ring === 'boolean' ? [sec(t('Calls')), h('div', { class: 'list', 'data-ring': N.ring ? 'on' : 'off' }, toggle(t('Ring this device for calls'),
          N.ringAlone ? t('You have no other device: calls to you will not ring anywhere.') : t('Calls to you still ring your other devices.'), N.ring, setRing))] : null,
        PUSH ? [sec(t('When sigelo is not on the screen')),
        radios(t('Push'), [['builtin', t('Built in'), t('Wakes sigelo when a message waits, even after you swipe it away. Shows a small notification.')],
          ['app', t('Push app'), t('Your push app (such as ntfy) wakes sigelo instead.')],
          ['off', t('Off'), t('Messages arrive when you open the app.')]], mode, (v) => act(() => setWake(v))),
        mode !== 'off' ? [pushBlock(), stayRows(mode)] : null,
        mode !== 'off' ? h('p', { class: 'help pad' }, t('The relay learns which push service you use; it sends no content.')) : null] : null);
    };
  });
  const stayRows = (mode) => (S.stay ? [
    !S.stay.notify ? list(row({ compact: true, title: t('Notifications are off'), sub: S.stay.notifyBlocked ? t('Messages arrive, but nothing tells you. Tap, then switch on Notifications.') : t('Messages arrive, but nothing tells you. Tap to turn them on.'), onclick: () => act(async () => { S.stay = await STAY.notifications(true); }) })) : null,
    // The messages channel set to silent in Android (2026-12-05: "notifications active" but nothing heard): said, its tap opens that channel's page.
    S.stay.notify && S.stay.notifyQuiet ? list(row({ compact: true, title: t('Notifications are silent'), sub: t('Android shows them without sound or banner. Tap, then set Sigelo\'s messages to make sound.'), onclick: () => act(async () => { S.stay = await STAY.notifications(true); }) })) : null,
    mode === 'builtin' && !S.stay.exempt ? list(row({ compact: true, title: t('Battery saving may pause it'), sub: t('Android may cut the connection while the phone sleeps. Tap to let it run.'), onclick: () => act(async () => { S.stay = await STAY.battery(true); }) })) : null,
    makerCard()] : null);
  // Makers that stop apps beyond Android's own rules (S.stay.maker, StayConnected.maker): one card naming the maker's own
  // setting, as dontkillmyapp.com documents it per maker, with a button to the nearest page (the maker's, else the app's info
  // page). Done hides it for this install (kept by the shell); Later until the app starts again.
  const MAKER_HINT = {
    samsung: ['Samsung', t.k('In Battery, Background usage limits, add sigelo to Never sleeping apps.')],
    xiaomi: ['Xiaomi', t.k('Turn on Autostart for sigelo, and set its Battery saver to No restrictions.')],
    huawei: ['Huawei', t.k('In Battery, App launch, set sigelo to Manage manually and turn on all its switches.')],
    honor: ['Honor', t.k('In Battery, App launch, set sigelo to Manage manually and turn on all its switches.')],
    oppo: ['OPPO', t.k('Allow sigelo in the Startup manager, and set its Battery usage to Run in background.')],
    oneplus: ['OnePlus', t.k('In Battery, turn off Advanced optimization, and set sigelo\'s Battery optimization to Don\'t optimize.')],
    realme: ['realme', t.k('In sigelo\'s app info, turn on Allow auto-launch and Allow background activity.')],
    vivo: ['vivo', t.k('Turn on Autostart for sigelo, and in Battery, allow its High background power consumption.')],
  };
  let makerLater = false;
  const makerCard = () => {
    const m = MAKER_HINT[S.stay?.maker];
    if (!m || S.stay.makerDone || makerLater || typeof STAY?.makerPage !== 'function') return null;
    return h('div', { class: 'card stack', 'data-maker': S.stay.maker }, h('p', null, h('b', null, t('{m} may stop sigelo in the background', { m: m[0] }))), h('p', { class: 'help' }, t(m[1])),
      h('div', { class: 'btns' }, btn(t('Open settings'), () => act(async () => { S.stay = await STAY.makerPage(); }), { kind: 'pri' }),
        btn(t('Done'), () => act(async () => { S.stay = await STAY.makerDone(); })), btn(t('Later'), () => { makerLater = true; void refresh(); })));
  };
  const backupLine = () => [SEC.st?.kept ? t('25 words kept here, locked') : t('25 words on paper'), S.me?.recovery === 'set' ? t('recovery key set') : S.me ? t('no recovery key') : null].filter(Boolean).join(' · ');

  // Settings → Wallet: the switch (this profile's, in its settings), a local price (opt-in, with what
  // it tells whom) and its currency, the Monero node, the wallet service, the approvers; the recovery fact.
  screen('set-wallet', {}, () => {
    const body = h('div');
    mount(page({ title: t('Wallet'), body: [body] }));
    const cur = select(t('Currency'), CURRENCIES.map(([c, n]) => [c, `${c} · ${t(n)}`]), 'EUR');
    cur.addEventListener('change', () => act(() => backend.call('POST', '/api/settings', { currency: cur.value }), () => { S.priceAt = 0; if (S.snap?.me?.wallet) S.snap.me.wallet.currency = cur.value; void priceNow(); }));
    let say = null;
    return async () => {
      const on = walletOn(), w = S.snap?.me?.wallet, v = on ? await walletNow() : null, here = v && v.where !== 'none';
      if (on && !w?.currency) cur.value = regionCurrency(); else if (w?.currency && document.activeElement !== cur) cur.value = w.currency;
      const K = on && here ? await keeperNow() : null, ks = keeperHere()?.keepers ?? [];
      const svc = walletReady()?.service, svcText = !here ? null : svc ? (svc.kind === 'keeper' ? t('The keeper\'s wallet{v} · account {account}', { v: ks.length > 1 ? ` (${svc.keeper})` : '', account: svc.account }) : t('{url} · account {account}', { url: svc.url, account: svc.account })) : t('Not chosen');
      const nodeText = !here ? null : v?.node ? `${v.node} · ${syncWords() ?? ''}` : t('None set');
      const appr = ks.length ? (ks.some((k) => k.me_approver) ? t('You{v}', { v: ks.reduce((n, k) => n + k.approvers.filter((d) => d !== S.snap?.me?.did).length, 0) ? t(' and others') : '' }) : t('{reduce} · not you', { reduce: ks.reduce((n, k) => n + k.approvers.length, 0) })) : null;
      put(body, inlineError(say), h('div', { class: 'list' }, toggle(t('Wallet for {profileName}', { profileName: profileName() }), on ? t('On') : t('Off'), on, (x) => { say = null; void setWallet(x).catch((e) => { say = e; }).then(refresh); })),
        h('div', { class: 'pad' }, h('p', { class: 'help' }, LOCAL && !SHELL && v?.where === 'none' ? t('On: a Wallet tab and Pay in chats. This phone has no wallet yet: your balance, Receive and Send are on the computer\'s page.')
          : t('On: a Wallet tab with your balance, receive, send and history, and Pay in chats. The page keeps your wallet up to date while it shows it.')),
          h('p', { class: 'help' }, t('Off: no wallet tab and no wallet syncing. Your agents\' allowances keep working.'))),
        on && here ? [h('div', { class: 'list' },
          toggle(t('Show a local price'), t('Fetches the Monero price from the network. Off keeps the app fully private.'), w?.prices === true,
            (x) => act(() => backend.call('POST', '/api/settings', { prices: x, ...(x && !w?.currency && { currency: cur.value }) }), () => { S.priceAt = 0; S.price = null; if (S.snap?.me?.wallet) Object.assign(S.snap.me.wallet, { prices: x, currency: w?.currency ?? cur.value }); void priceNow(); })),
          w?.prices ? h('div', { class: 'row' }, h('span', { class: 'mid' }, h('label', { for: cur.id || (cur.id = `f${++fid}`) }, h('b', null, t('Currency'))), h('small', null, w.currency ? t('Your choice') : LOCAL || SHELL ? t('From your phone\'s region') : t('From your region'))), cur) : null),
          w?.prices ? h('p', { class: 'help pad' }, t('Prices come from {v} through this {v2}: it learns that a price was asked, and from which address on the internet; never your wallet, balance or payments. Asked at most every 10 minutes.', { v: S.price?.source ?? t('CoinGecko'), v2: backend === http ? 'computer' : t('computer\'s page') }),
            S.price?.at ? t(' Last price {time}{v}.', { time: hhmm(S.price.at), v: S.price.stale ? t(' (it didn\'t answer since)') : '' }) : S.price?.error ? t(' It doesn\'t answer right now.') : '') : null,
          list(row({ compact: true, title: t('Monero node'), sub: nodeText, chev: true, onclick: () => go('set-node') }),
            row({ compact: true, title: t('Wallet service'), sub: svcText, chev: true, onclick: () => go('set-service') }),
            appr !== null ? row({ compact: true, title: t('Approvers'), sub: appr, chev: true, onclick: () => go('set-approvers') }) : null),
          lockKind() ? list(row({ compact: true, title: t('Ask for the lock above'), sub: payLimit() === '0' ? t('Every payment') : t('{amount} XMR', { amount: xmr(payLimit()) }), chev: true, onclick: () => go('set-lock') })) : null,
          h('div', { class: 'pad stack' }, h('p', { class: 'help' }, t(RECOVERY)), btn(t('Open Wallet'), () => home('wallet'), { kind: 'pri' }))]
          : on ? [walletAway(v)] : null);
      void K;
    };
  });
  // The 16 currencies of the mock; the first choice follows the region of the page's language (EUR when it names none).
  const CURRENCIES = [['EUR', t.k('Euro')], ['USD', t.k('US dollar')], ['GBP', t.k('Pound sterling')], ['CHF', t.k('Swiss franc')], ['RON', t.k('Romanian leu')], ['JPY', t.k('Japanese yen')], ['CAD', t.k('Canadian dollar')], ['AUD', t.k('Australian dollar')],
    ['SEK', t.k('Swedish krona')], ['NOK', t.k('Norwegian krone')], ['DKK', t.k('Danish krone')], ['PLN', t.k('Polish złoty')], ['CZK', t.k('Czech koruna')], ['HUF', t.k('Hungarian forint')], ['BRL', t.k('Brazilian real')], ['INR', t.k('Indian rupee')]];
  const REGION = { US: 'USD', GB: 'GBP', CH: 'CHF', LI: 'CHF', RO: 'RON', JP: 'JPY', CA: 'CAD', AU: 'AUD', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', BR: 'BRL', IN: 'INR' };
  const regionCurrency = () => REGION[String(globalThis.navigator?.language ?? '').split('-')[1]?.toUpperCase() ?? ''] ?? 'EUR';

  // Settings → Wallet → Monero node (the relay picker's look): the node your wallet reads the chain from; tap to use, hold to remove.
  screen('set-node', {}, () => {
    const N = { list: null, say: null, busy: null };
    const body = h('div'), addIn = input({ autocapitalize: 'none', maxlength: '255', placeholder: t('node.example.org:18089') });
    mount(page({ title: t('Monero node'), body: [body] }));
    const load = async () => { try { N.list = await backend.call('GET', '/api/wallet/nodes'); } catch (e) { N.say = e; } await refresh(); };
    const run = async (b, what) => { N.busy = what; N.say = null; await refresh(); try { N.list = await backend.call('POST', '/api/wallet/node', b); S.walletAt = 0; } catch (e) { N.say = e; } N.busy = null; await refresh(); };
    const add = () => { const v = addIn.value.trim(); if (!v) return; sheetDone = true; void closeSheet().then(() => run({ add: v }, v)); };
    let sheetDone = false;
    const addSheet = () => { sheetDone = false; addIn.value = ''; sheet({ title: t('Add a node'), lead: t('host:port of a Monero node, yours or one you trust. It is tested before it is added.'), body: [h('div', { class: 'pad stack' }, field(t('Node'), addIn), btn(t('Add'), add, { kind: 'pri' }))] }); addIn.focus?.(); };
    void load();
    return () => {
      if (!walletOn()) { put(body, empty(t('Wallet is off'), t('Turn it on in Settings → Wallet.'))); return; }
      const rows = (N.list?.nodes ?? []).map((n) => longPress(row({ compact: true, start: h('span', { class: `dot${n.ok ? (n.behind > 2 ? ' warn' : '') : ' off'}` }), title: n.url, attrs: { 'data-node': n.url },
        sub: [n.ok ? (n.behind > 2 ? t('{behind} blocks behind', { behind: n.behind }) : t('up to date')) : t('doesn\'t answer'), n.in_use ? t('in use') : null, n.from === 'keeper' ? t('the keeper\'s') : null, N.busy === n.url ? t('checking…') : null].filter(Boolean).join(' · '),
        end: n.in_use ? icon('check') ?? '✓' : null, onclick: () => (n.in_use ? undefined : run({ use: n.url }, n.url)) }),
        () => { if (n.from === 'added') void ask({ title: t('Remove {url}?', { url: n.url }), text: t('It leaves this list. Your wallet keeps the node it uses until you choose another.'), yes: t('Remove'), no: t('Keep') }).then((y) => y && run({ remove: n.url }, n.url)); }));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, t('The server your wallet reads the Monero chain from. Tap to use, hold to remove one you added.'))), inlineError(N.say),
        N.list ? (rows.length ? h('div', { class: 'list' }, rows) : h('p', { class: 'help pad' }, t('No node yet: add one.'))) : h('p', { class: 'help pad', role: 'status' }, t('Asking the nodes…')),
        h('div', { class: 'pad' }, btn(t('Add a node'), addSheet, { ic: 'plus' })));
    };
  });

  // Settings → Wallet → Wallet service: the wallet program (monero-wallet-rpc) on this computer and your account in it:
  // a keeper's (never an agent's account), or another one on this computer.
  screen('set-service', {}, () => {
    const V = { s: null, say: null, busy: false };
    const body = h('div'), url = input({ autocapitalize: 'none', placeholder: 'http://127.0.0.1:18083/json_rpc' }), login = input({ autocapitalize: 'none', type: 'password', placeholder: t('user:password') }), acct = input({ inputmode: 'numeric', value: '0' });
    mount(page({ title: t('Wallet service'), body: [body] }));
    const load = async () => { try { V.s = await backend.call('GET', '/api/wallet/services'); } catch (e) { V.say = e; } await refresh(); };
    const run = async (b) => { V.busy = true; V.say = null; await refresh(); try { V.s = await backend.call('POST', '/api/wallet/service', b); S.wallet = null; S.walletAt = 0; toast(t('Saved')); } catch (e) { V.say = e; } V.busy = false; await refresh(); };
    void load();
    return () => {
      if (!walletOn()) { put(body, empty(t('Wallet is off'), t('Turn it on in Settings → Wallet.'))); return; }
      if (!V.s) { put(body, inlineError(V.say), V.say ? null : h('p', { class: 'help pad', role: 'status' }, t('Asking the wallets on this computer…'))); return; }
      const c = V.s.current;
      const keeperBlock = (k) => [sec(V.s.keepers.length > 1 ? t('The keeper\'s wallet ({keeper})', { keeper: k.keeper }) : t('The keeper\'s wallet')),
        k.error ? h('div', { class: 'card warn' }, h('p', null, t('It doesn\'t answer.')), h('p', { class: 'help' }, k.error)) : null,
        k.accounts.length ? h('div', { class: 'list', role: 'radiogroup', 'aria-label': t('Accounts of {keeper}', { keeper: k.keeper }) }, k.accounts.map((a) => {
          const r = h('input', { type: 'radio', name: `acct-${k.keeper}`, value: String(a.index), checked: c?.keeper === k.keeper && c.account === a.index, disabled: a.held !== null, 'aria-label': t('Account {index}', { index: a.index }) });
          r.addEventListener('change', () => { if (r.checked) void run({ keeper: k.keeper, account: a.index }); });
          return h('label', { class: 'row compact' }, r, h('span', { class: 'mid' }, h('b', null, t('Account {index}{v}', { index: a.index, v: a.label ? ` · ${a.label}` : '' })), h('small', null, a.held ? t('{held}\'s allowance: not yours', { held: a.held }) : t('{xmr4} XMR', { xmr4: xmr4(a.balance) }))));
        })) : null,
        k.error ? null : h('div', { class: 'pad' }, btn(t('Make an account for you'), () => run({ keeper: k.keeper, new_account: true }), { ic: 'plus', disabled: V.busy }),
          h('p', { class: 'help' }, t('A new account in the keeper\'s wallet: the same 25 words restore it with every agent\'s.')))];
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, t('The Monero wallet program on this computer your Wallet uses, and your account in it. An agent\'s account is its allowance, never yours.'))),
        inlineError(V.say), V.s.unreadable ? h('div', { class: 'card warn' }, h('p', null, t('This page can\'t read the keeper here.')), h('p', { class: 'help' }, V.s.unreadable)) : null,
        V.s.keepers.map(keeperBlock),
        sec(t('Another wallet program')), h('div', { class: 'pad stack' }, h('p', { class: 'help' }, V.s.rpc ? t('In use: {url}', { url: V.s.rpc.url }) : t('A monero-wallet-rpc you run on this computer, with your own wallet.')),
          field(t('Its address'), url, t('On this computer only: 127.0.0.1.')), field(t('Its login (optional)'), login, t('As --rpc-login: user:password.')), field(t('Your account'), acct),
          btn(V.busy ? t('Checking…') : t('Use it'), () => run({ url: url.value.trim(), login: login.value, account: Number(acct.value) || 0 }), { disabled: V.busy })),
        c?.chosen ? h('div', { class: 'pad' }, btn(t('Back to the default'), () => run({ default: true }), { kind: 'ghost' })) : null);
    };
  });

  // Settings → Wallet → Approvers (pass 3's list, here for every keeper): who may approve an agent's payment above its limit.
  screen('set-approvers', {}, () => {
    S.keeperAt = 0;
    const body = h('div');
    mount(page({ title: t('Approvers'), body: [body] }));
    const save = (k, list_) => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, approvers: list_ }), () => { S.keeperAt = 0; toast(t('Saved')); });
    const addSheet = (k) => {
      const people = allContacts().filter((c) => !c.local && !k.approvers.includes(c.current_did ?? c.did));
      sheet({ title: t('Add an approver'), lead: t('They answer your agents\' payments above a limit, with their own key.'), body: [list(people.map((c) => row({ compact: true, start: avatar(kindOf(c), c.name), title: c.name,
        onclick: () => { void closeSheet().then(() => save(k, [...k.approvers, c.current_did ?? c.did])); } }))) ?? h('p', { class: 'help pad' }, t('No contacts yet: pair with them first.'))] });
    };
    return async () => {
      await keeperNow();
      const ks = keeperHere()?.keepers ?? [];
      if (!ks.length) { put(body, h('div', { class: 'pad' }, keeperAway(S.keeper) ?? empty(t('No keeper here'), t('Approvers belong to a keeper on this computer.')))); return; }
      put(body, noteCard(), ks.map((k) => [ks.length > 1 ? sec(t('Keeper {id}', { id: k.id })) : null, h('div', { class: 'list' },
        toggle(t('I approve its agents\' payments'), t('You answer under Agents → Needs you.'), k.me_approver, (on) => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, me: on }), () => { S.keeperAt = 0; }))),
        list(k.approvers.filter((d) => d !== S.snap?.me?.did).map((d) => row({ compact: true, title: contactBy(d)?.name ?? allContacts().find((c) => c.current_did === d)?.name ?? `${d.slice(0, 20)}…`, sub: t('Another approver'),
          end: tbtn(t('Remove'), () => save(k, k.approvers.filter((x) => x !== d))) }))),
        h('div', { class: 'pad' }, btn(t('Add from contacts'), () => addSheet(k), { ic: 'plus' }))]),
        h('p', { class: 'help pad' }, t('Kept by the keeper on this computer, which uses a change from its next payment.')));
    };
  });

  // The relay (Monerujo's node picker): the relays known, the one in use marked; tap to use, hold to edit; a typed one
  // is tested (POST /api/relays/test) before it is taken.
  function longPress(el, fn) {
    let tx = 0, fired = false;
    const stop = () => { clearTimeout(tx); tx = 0; };
    el.addEventListener('pointerdown', () => { fired = false; tx = setTimeout(() => { fired = true; fn(); }, 600); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, stop);
    el.addEventListener('contextmenu', (ev) => { ev.preventDefault(); stop(); if (!fired) { fired = true; fn(); } });
    // The click after a long press is not a tap.
    el.addEventListener('click', (ev) => { if (fired) { ev.stopImmediatePropagation(); fired = false; } }, true);
    return el;
  }
  screen('set-relay', {}, () => {
    const R = { s: null, list: null, tests: new Map(), say: null, adding: false };
    const body = h('div'), custom = input({ autocapitalize: 'none', maxlength: '255', placeholder: t('relay.example.org') }), addBox = h('div', { class: 'pad stack' });
    const customField = field(t('Another relay'), custom, t('A host name, or its wss:// or mqtts:// address.')), tested = h('p', { class: 'help' });
    mount(page({ title: t('Relay'), body: [body, addBox] }));
    // A relay is named by its host[:port], so a URL pasted is read as that name: mqtts://host[:port], or wss:// and
    // https:// on 443 (the carrier picks the transport). A WebSocket off 443 has no relay name: kept as typed, and refused.
    const norm = () => {
      const v = custom.value.trim().toLowerCase(), m = /^(mqtts|wss|https):\/\/([a-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#].*)?$/.exec(v);
      if (!m) return v;
      const [, scheme, hostName, port] = m;
      if (scheme === 'mqtts') return port && port !== '8883' ? `${hostName}:${port}` : hostName;
      return port && port !== '443' ? v : hostName;
    };
    const test = async (host) => {
      if (!host) return { ok: false };
      R.tests.set(host, { busy: true }); await refresh();
      let r;
      try { r = await backend.call('POST', '/api/relays/test', { relay: host }); } catch (e) { r = { ok: false, detail: e.message }; }
      R.tests.set(host, r); await refresh();
      return r;
    };
    const use = async (host) => {
      R.say = null;
      try { R.s = await backend.call('POST', '/api/settings', { relay: host }); toast(t('Saved. New codes use it; your own connection moves at the next start.')); } catch (e) { R.say = e; }
      await refresh();
    };
    const said = (host) => {
      const tx = R.tests.get(host);
      if (!tx) return null;
      if (tx.busy) return t('testing…');
      return tx.ok ? h('span', { class: 'ok' }, t('answers · {ms} ms{v}', { ms: tx.ms, v: tx.retention_days ? t(' · keeps messages {retention_days} days', { retention_days: tx.retention_days }) : '' })) : h('span', { class: 'warn' }, t('No answer: {v}', { v: tx.detail ?? '' }));
    };
    backend.call('GET', '/api/settings').then((x) => { R.s = x; return refresh(); }, (e) => { R.say = e; return refresh(); });
    const erase = () => sheet({ title: t('Delete my data at the relay'), body: [h('div', { class: 'pad stack' }, h('p', { class: 'mono' }, S.me?.erase ?? ''), btn(t('Done'), () => closeSheet(), { kind: 'pri' }))] });
    return () => {
      const s = R.s, me = S.snap?.me;
      if (!s) { put(body, inlineError(R.say) ?? h('p', { class: 'pad help' }, t('Loading…'))); return; }
      const current = s.fixed ?? s.relay, seen = new Set(), rows = [];
      const add = (host, sub) => {
        if (!host || seen.has(host)) return;
        seen.add(host);
        const inUse = host === current, tx = said(host);
        rows.push(longPress(row({ compact: true, start: h('span', { class: `dot${inUse ? '' : ' off'}` }), title: host, attrs: { 'aria-pressed': String(inUse), 'data-relay': host },
          sub: [inUse ? (me?.online ? t('connected · in use') : t('in use')) : sub, tx ? [' · ', tx] : null], end: inUse ? icon('check') : null,
          onclick: s.fixed ? undefined : () => (inUse ? undefined : use(host)) }), () => { custom.value = host; R.adding = true; void refresh(); custom.focus?.(); }));
      };
      // The relays added here (GET /api/settings added): still listed once another is in use.
      add(current, t('in use')); add(s.default, t('the default'));
      for (const x of s.added ?? []) add(x, 'added');
      for (const x of R.list ?? []) add(x.host, [x.tier, x.note].filter(Boolean).join(' · '));
      const lic = me?.tier === 'pro' ? t(' Your licence here: Pro.') : me?.tier === 'free' ? t(' Your licence here: free tier (no Pro).') : '';
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead', 'data-licence': me?.tier ?? '' }, t('The server that passes on your messages. It can\'t read them. It keeps undelivered ones for {v} days.{lic}', { v: me?.retention_days ?? S.me?.retention_days ?? 14, lic }))),
        s.fixed ? h('div', { class: 'card' }, h('p', null, t('SIGELO_RELAY on this computer sets {fixed}: it wins over the choice here.', { fixed: s.fixed }))) : null,
        h('div', { class: 'list' }, rows), inlineError(R.say),
        s.fixed ? null : h('div', { class: 'pad stack' },
          R.list === null ? btn(t('Show the public list'), async () => { try { R.list = (await backend.call('GET', '/api/relays')).relays; } catch (e) { R.list = []; R.say = e; } await refresh(); }) : null,
          R.adding ? null : btn(t('Add a relay'), () => { R.adding = true; void refresh(); custom.focus?.(); }, { ic: 'plus' }),
          btn(t('Delete my data at the relay'), erase, { kind: 'ghost' }),
          h('p', { class: 'help' }, t('Tap a relay to use it; hold one to edit it. A 12-character code names its own relay, whatever this says.'))));
      put(tested, said(norm()));
      put(addBox, R.adding && !s.fixed ? [customField, tested,
        h('div', { class: 'btns' }, btn(t('Test'), () => test(norm())), btn(t('OK'), async () => { const host = norm(), tx = R.tests.get(host); if ((tx?.ok ? tx : await test(host)).ok) { custom.value = ''; R.adding = false; await use(host); } }, { kind: 'pri' }))] : null);
    };
  });

  screen('set-chats', {}, () => {
    const body = h('div');
    mount(page({ title: t('Chats and history'), body: [body] }));
    const clear = async () => {
      const f = await askFiles({ title: t('Clear all chat history?'), text: t('Every message kept on this {v} is deleted. Your contacts stay.', { v: LOCAL || SHELL ? 'phone' : 'computer' }), yes: t('Clear history'), no: t('Keep history') }, '', t('Also delete their files'));
      if (f) void act(() => backend.call('POST', '/api/history/clear', f.files === undefined ? undefined : f), () => toast(t('History cleared.')));
    };
    // The chat defaults (GET/POST /api/settings): new people's tier and presence at their pairing, seen receipts (alerts: Settings → Notifications).
    const C = { s: null, say: null };
    const load = () => backend.call('GET', '/api/settings').then((x) => { C.s = x; }, (e) => { C.say = e; });
    const set = async (patch) => {
      C.say = null;
      try { C.s = await backend.call('POST', '/api/settings', patch); } catch (e) { C.say = e; }
      await refresh();
    };
    void load().then(refresh);
    return () => {
      const st = C.s;
      put(body, noteCard(),
        st ? [sec(t('New people\'s messages')), radios(t('New people\'s messages'), tRows(TIERS), st.new_tier ?? 'friend', (v) => set({ new_tier: v })),
          h('div', { class: 'list' }, toggle(t('Show when I\'m online'), t('to new people'), st.new_presence === true, (v) => set({ new_presence: v }))),
          h('div', { class: 'list' }, toggle(t('Send seen receipts'), st.seen_receipts !== false ? t('They see ✓✓ once you have read their messages') : t('Off: they see one tick, never when you read'), st.seen_receipts !== false, (v) => set({ seen_receipts: v })))]
          : C.say ? null : h('p', { class: 'pad help' }, t('Loading…')),
        inlineError(C.say),
        // Files: offers, files sent and those of deleted chats kept (their sheet's "Also delete its files" unticked).
        S.snap?.transfers ? list(row({ compact: true, start: icon('file'), title: t('Files'), sub: t('Offered, sent, and from deleted chats'), chev: true, attrs: { 'data-files-link': '' }, onclick: () => go('files') })) : null,
        h('div', { class: 'pad' }, btn(t('Clear all chat history…'), clear, { kind: 'danger' })));
    };
  });

  // ---- Settings → Privacy (UX review 10): how files go, for everyone (the route: through the relay, direct, Tor), the
  // people with a choice of their own (set on their page, under More), and "Always relay my media" for calls too.
  screen('set-privacy', {}, () => {
    const body = h('div');
    mount(page({ title: t('Privacy'), body: [body] }));
    const P = { s: null, st: null, L: null, say: null };
    const load = async () => {
      const [s_, st, L] = await Promise.all([backend.call('GET', '/api/settings').catch((e) => { P.say = e; return null; }),
        S.snap?.transfers ? backend.call('GET', '/api/transfers/settings').catch(() => null) : null, S.snap?.transfers ? transfersNow() : null]);
      Object.assign(P, { s: s_ ?? P.s, st: st ?? P.st, L: L ?? P.L });
      if (st) S.transferSettings = { ...S.transferSettings, ...st };
    };
    const run = async (fn) => { P.say = null; try { await fn(); } catch (e) { P.say = e; } await load(); await refresh(); };
    void load().then(refresh);
    return () => {
      const st = P.st, daemon = !!st && !!(st.tor_daemon?.serve || st.tor_daemon?.connect), route = st?.route ?? ROUTE_DEFAULT;
      const mine = Object.entries(P.L?.route ?? {}).filter(([did, r]) => r && contactBy(did) && !ownAgent(contactBy(did)));
      put(body, noteCard(), inlineError(P.say),
        st ? [sec(t('How files go')), radios(t('How files go'), routeChoices(daemon || route === 'tor'), route, (v) => run(() => backend.call('POST', '/api/transfers/settings', { route: v }))),
          h('p', { class: 'pad help' }, t('For everyone. Your own agents: always direct. A person can have their own: their page, under More.')),
          mine.length ? [sec(t('Their own choice')), list(mine.map(([did, r]) => row({ compact: true, title: contactBy(did).name, sub: t(ROUTE_WORD[r]), attrs: { 'data-route': did },
            end: tbtn(t('Default'), () => run(() => backend.call('POST', '/api/transfers/direct', { contact: did, route: null }))) })))] : null,
          daemon ? h('div', { class: 'list' }, toggle(t('Tor when there is no direct path'), t('Your address stays hidden'), !!st.tor, (v) => run(() => backend.call('POST', '/api/transfers/settings', { tor: v })))) : null,
          !st.direct_available && !st.pick ? h('p', { class: 'pad warn' }, t('Direct is not available here: install sigelo-transfer beside sigelo-agent.')) : null] : null,
        // "Always relay my media" (THREAT-MODEL.md §2.20): per profile; calls and direct transfers only through the relay host.
        P.s && typeof P.s.relay_media === 'boolean' ? [sec(t('Calls')), h('div', { class: 'list' }, toggle(t('Always relay my media'), P.s.relay_media
          ? t('Contacts never learn this device\'s addresses. Calls go through the relay host, large transfers are slower; the host sees that you connected and how much, not what.')
          : t('Off: calls and transfers go direct when they can, and the contact sees this device\'s addresses'), P.s.relay_media, (v) => run(() => backend.call('POST', '/api/settings', { relay_media: v }))))] : null,
        !P.s && !P.say ? h('p', { class: 'pad help' }, t('Loading…')) : null);
    };
  });

  screen('set-appearance', {}, () => {
    const body = h('div');
    mount(page({ title: t('Appearance'), body: [body] }));
    const set = (k, v) => { prefs.set(k, v); applyLook(); void refresh(); };
    return () => {
      const L = look();
      put(body, h('div', { class: 'pad' }, h('div', { class: 'preview', 'aria-hidden': 'true' }, avatar('agent', 'scout'), h('span', { class: 'mid' }, h('b', null, t('scout')), h('small', null, t('Found 3 flights'))), h('span', { class: 'count' }, '2'), h('span', { class: 'tb' }, t('Open')))),
        sec(t('Theme')), radios(t('Theme'), [['system', t('System')], ['light', t('Light')], ['dark', t('Dark')]], L.theme, (v) => set('theme', v === 'system' ? null : v)),
        sec(t('Colour')), radios(t('Colour'), [['teal', t('Teal')], ['seal', t('Seal (the sigelo.io colours)')]], L.colour, (v) => set('colour', v === 'seal' ? null : v)));
    };
  });

  // Settings → Language (design/localization.md; the first run has the same list, apps/web/welcome.mjs): this device's
  // choice, not the profile's. The device's language first, then each shipped one in its own name (its lang set, so a
  // screen reader says it right); one tap applies, no Save; the screen drawn again in it.
  const langNow = () => (L10N.pref ? shipped(L10N.pref)?.[1] ?? L10N.pref : langChoices()[0][1]);
  const langList = (onpick) => h('div', { class: 'list', role: 'radiogroup', 'aria-label': t('Language') }, langChoices().map(([v, , name, tag]) => {
    const r = h('input', { type: 'radio', name: 'language', value: v, checked: v === (L10N.pref ?? '') });
    r.addEventListener('change', () => { if (r.checked) onpick(v); });
    const own = h('span', { lang: intlOk(tag) && tag !== 'en' ? tag : null, translate: 'no' }, name);
    return h('label', { class: 'row compact', 'data-lang': v }, r, h('span', { class: 'mid' }, h('b', null, v ? own : [t('Device language'), ' (', own, ')'])));
  }));
  screen('set-language', {}, () => {
    const body = h('div');
    mount(page({ title: t('Language'), body: [body] }));
    return () => { put(body, langList((v) => act(() => chooseLang(v))), h('p', { class: 'pad help' }, t('Dates, numbers and prices follow this language.'))); };
  });

  screen('about', {}, () => {
    const body = h('div');
    mount(page({ title: t('About'), body: [body] }));
    void loadMe().then(versionNow).then(refresh);
    // The app (sigeloLocal.powEngine): where its proof of work runs, the line that tells a phone's WebView worked.
    if (typeof LOCAL?.powEngine === 'function') Promise.resolve().then(() => LOCAL.powEngine()).then((e) => { S.powEngine = e; }, () => { S.powEngine = null; }).then(refresh);
    return () => {
      const m = S.me, me = S.snap?.me, off = me?.clock_offset;
      const kv = (k, v) => (v === null || v === undefined || v === '' ? null : h('div', { class: 'kv' }, h('span', null, k), h('span', null, v)));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'wordmark' }, t('Sigelo')), h('p', { class: 'lead' }, t('{versionLine} · experimental', { versionLine: versionLine() }))),
        h('details', { class: 'more pad', open: true }, h('summary', null, t('Technical details')), h('div', { class: 'list' },
          m ? h('div', { class: 'kv' }, h('span', null, t('Identity')), h('span', { class: 'mono' }, m.did)) : null,
          m ? row({ compact: true, title: t('Copy the identity'), onclick: () => copy(m.did) }) : null,
          kv(t('Held as'), holdsLine()),
          kv(t('Key'), !m ? null : m.key === 'browser' ? t('sealed in this app\'s storage') : m.key === 'keychain' ? t('sealed in this machine\'s keyring') : t('in the identity file, not sealed')),
          kv(t('Clock'), off === null || off === undefined ? t('not checked') : Math.abs(off) > 60 ? `${Math.abs(off)} s ${off < 0 ? t('ahead') : t('behind')}` : t('right')),
          kv(t('Relay keeps messages'), m ? t('{retention_days} days', { retention_days: m.retention_days }) : null),
          kv(t('Proof of work'), { wasm: t('WebAssembly in a Worker'), js: t('JavaScript in a Worker') }[S.powEngine] ?? (S.powEngine === null ? t('unavailable') : null)),
          m?.restored ? kv(m.restored.created ? t('Created') : t('Restored from 25 words'), m.restored.on) : null)),
        // The app's page started again (the Android app's action bar menu had it): where the page is the app (sigeloLocal).
        typeof LOCAL?.reload === 'function' ? h('div', { class: 'list' }, row({ compact: true, title: t('Reload the app'), sub: t('If a screen looks stuck'), onclick: () => { Promise.resolve().then(() => LOCAL.reload()).catch(() => toast(t('Could not reload.'))); } })) : null,
        sec(t('Licence and links')),
        h('div', { class: 'list' }, kv(t('Licence'), t('AGPL-3.0: free to use, change and share; changes you share stay open')),
          h('a', { class: 'row compact', href: 'https://sigelo.io/', target: '_blank', rel: 'noopener noreferrer' }, h('span', { class: 'mid' }, h('b', null, t('sigelo.io')), h('small', null, t('How it works')))),
          h('a', { class: 'row compact', href: 'https://github.com/csigelo/sigelo-apps', target: '_blank', rel: 'noopener noreferrer' }, h('span', { class: 'mid' }, h('b', null, t('Source code')), h('small', null, t('github.com/csigelo/sigelo-apps'))))));
    };
  });

  // Profiles (apps/android/README.md): several identities in one app, the active one open; the chip's sheet switches.
  // The four words said once, here (UX review 12): what they are for, in one sentence.
  const WORDS_LINE = () => h('p', { class: 'help pad', 'data-words-line': '' }, t('Your four words: people compare them with theirs to know it is really you.'));
  async function openProfiles() {
    if (!PROFILES) {
      sheet({ title: t('Profiles'), lead: t('This page is one identity. Profiles are in the phone app.'), body: [list(row({ start: h('span', { class: 'dot' }), title: profileName(), sub: wordsLine(myWords()), end: icon('check') })), WORDS_LINE()] });
      return;
    }
    await Promise.all([loadProfiles(), walletNow()]);
    const P = S.profiles, say = h('div', { class: 'pad' });
    // The balance of the profile in use (Wallet on: its sync, greyed out of sync); another profile's wallet is its own page's, said on or off only.
    const walletEnd = (p) => {
      if (p.id !== P.active) return prefs.get(`wallet:${p.did}`) === 'on' ? t('Wallet on') : t('Wallet off');
      if (!walletOn()) return t('Wallet off');
      const b = walletReady()?.balance;
      return b ? h('span', { class: b.current ? null : 'stale', 'data-bal': '' }, t('{xmr4} XMR', { xmr4: xmr4(b.total) })) : t('Wallet on');
    };
    const run = async (fn) => { put(say); try { await fn(); } catch (e) { put(say, inlineError(e)); } };
    const full = P.profiles.length >= (P.limit ?? 8);
    sheet({ title: t('Profiles'), lead: t('Each one is a separate identity with its own chats, agents and wallet.'), body: [inlineError(P.error),
      list(P.profiles.map((p) => row({ start: h('span', { class: `dot${p.id === P.active ? '' : ' off'}` }), title: profLabel(p, P.profiles), attrs: { 'data-profile': p.id },
        sub: [p.words ? wordsLine(p.words) : p.kind ? null : t('Not set up yet'), p.kind === 'remote' ? t('A computer\'s page') : null].filter(Boolean).join(' · '),
        end: [p.kind === 'words' ? walletEnd(p) : null, p.id === P.active ? h('span', { class: 'ok', 'aria-label': t('In use') }, icon('check') ?? '✓') : null],
        onclick: p.id === P.active ? () => closeSheet() : () => run(() => PROFILES.use(p.id)) }))), WORDS_LINE(),
      h('div', { class: 'pad btns' }, btn(t('Add'), () => (full ? run(() => PROFILES.add('create')) : addProfile()), { ic: 'plus' }), btn(t('Manage'), () => go('profiles-manage'))),
      full ? h('p', { class: 'help pad' }, t('At most {limit} profiles: remove one to add another.', { limit: P.limit })) : null, say] });
  }
  /** Add a profile (the mock's profile-add): four ways in; each opens the new profile's first run at that step (the lock once). */
  function addProfile() {
    const say = h('div', { class: 'pad' });
    const way = (path, title) => row({ compact: true, title, chev: true, attrs: { 'data-add': path }, onclick: async () => { put(say); try { await PROFILES.add(path); } catch (e) { put(say, inlineError(e)); } } });
    sheet({ title: t('Add a profile'), lead: t('A second identity, for a shop or a project. Up to {v}.', { v: S.profiles?.limit ?? 8 }),
      body: [list(way('create', t('Create a new identity')), way('join', t('Join from an invite code')), way('restore', t('Restore from 25 words')), LOCAL?.backup ? way('backup', t('Restore from a backup')) : null, way('computer', t('Use a computer\'s identity'))), say] });
  }
  screen('profiles-manage', {}, () => {
    const body = h('div'), names = new Map(), M = { say: null }, renames = h('div', { class: 'card stack' });
    mount(page({ title: t('Manage profiles'), body: [body] }));
    void loadProfiles().then(refresh);
    return () => {
      const P = S.profiles;
      if (!P) { put(body, h('p', { class: 'pad help' }, t('Loading…'))); return; }
      const fieldOf = (p) => {
        let f = names.get(p.id);
        if (!f) {
          const box = input({ value: p.name, maxlength: '24' });
          box.addEventListener('change', async () => { M.say = null; try { await PROFILES.rename(p.id, box.value); await loadProfiles(); toast(t('Renamed.')); } catch (e) { M.say = e; } await refresh(); });
          f = field(profLabel(p, P.profiles), box); names.set(p.id, f);
        }
        return f;
      };
      put(renames, P.profiles.map(fieldOf));
      put(body, inlineError(P.error), inlineError(M.say), P.profiles.length >= (P.limit ?? 8) ? h('p', { class: 'help pad' }, t('At most {v} profiles: remove one to add another.', { v: P.limit ?? 8 })) : null, sec(t('Rename')), renames,
        sec(t('Remove')), h('div', { class: 'card' }, h('p', null, t('Removing a profile deletes its identity, chats and wallet from this phone. Only with the 25 words of the profile will it bring everything back.')),
          h('div', { class: 'stack' }, P.profiles.map((p) => btn(t('Remove {profLabel}…', { profLabel: profLabel(p, P.profiles) }), () => removeProfile(p), { kind: 'danger' })))));
    };
  });
  /** Remove a profile: a sheet naming it; a words profile needs "I have the 25 words" ticked, and its words password when kept. */
  async function removeProfile(p) {
    const tick = h('input', { type: 'checkbox', 'aria-label': t('I have the 25 words') }), pw = pwField(t('Its words password')), say = h('div');
    const label = profLabel(p);
    let kept = false;
    try { kept = p.kind === 'words' && (await WORDS?.status(p.id))?.kept === true; } catch {}
    const go_ = async (b) => {
      b.disabled = true; put(say);
      try {
        const auth = kept ? await WORDS.auth(p.id, pw.value) : {};
        const r = await PROFILES.remove(p.id, { name: p.name, words: tick.checked, ...auth });
        await closeSheet();
        if (!r?.reload) { await loadProfiles(); await refresh(); toast(t('{label} removed.', { label })); }
      } catch (e) { put(say, inlineError(e)); b.disabled = false; }
    };
    const yes = btn(t('Remove {label}', { label }), () => go_(yes), { kind: 'danger' });
    sheet({ title: t('Remove {label}?', { label }), lead: p.kind === 'words' ? t('Its identity, chats and wallet leave this phone. Only with the 25 words of the profile will it bring everything back.')
      : p.kind === 'remote' ? t('The computers keep the pairing until you revoke it there: {REVOKE_CONTROL}.', { REVOKE_CONTROL }) : t('Not set up yet: nothing in it.'),
    body: [h('div', { class: 'pad stack' }, p.kind === 'words' ? h('label', { class: 'row compact' }, tick, h('span', { class: 'mid' }, h('b', null, t('I have the 25 words')))) : null,
      kept ? field(t('Its words password'), pw) : null, say, yes, btn(t('Keep {label}', { label }), () => closeSheet()))] });
  }
  const pwField = (label) => h('input', { type: 'password', autocomplete: label === 'New password' || label === 'Repeat it' ? 'new-password' : 'current-password', autocapitalize: 'none', spellcheck: 'false', 'aria-label': label });

  // ---- SECURITY (the words password, UI-API.md): Settings → Backup and recovery, where this phone keeps its own words behind
  // the words password; Settings → Lock. Show my 25 words: the device lock, then the password, then the words as at
  // their creation (FLAG_SECURE on Android, nothing to copy, Done hides them); change or remove the password (the old
  // one asked). WORDS: the WebView app's or a tab's sigeloLocal.words (apps/web/words.mjs), or the GTK phone app's
  // bridge (the words in its keyring, the KDF here: /words-lock.mjs). A wrong password: said after a delay that doubles.
  const wordsLib = lazy('/words-lock.mjs');
  /** The GTK phone app's words over its bridge: the encrypted words fetched, opened here; a guarded op carries the proof. */
  function shellWords(wk) {
    const ask_ = shellAsk(wk);
    const lib = async () => { const L = await wordsLib(); if (!L) throw new Error(t('The words check is not installed here (words-lock.mjs).')); return L; };
    const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), b64 = (b) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''));
    const opened = async (id, password) => { const L = await lib(), r = await ask_('words-get', id ? { id } : {}); return L.gate.run(() => L.openWords(unb64(r.blob), password)); };
    return {
      async status(id) { const r = await ask_('words-status', id ? { id } : {}); return { here: r.here === true, kept: r.kept === true, iterations: r.iterations }; },
      async reveal(password) { return { words: (await opened(undefined, password)).words }; },
      async change(old, next, repeat) {
        const L = await lib();
        L.checkPassword(next, repeat);
        const o = await opened(undefined, old), n = await L.lockWords(o.words, next);
        await ask_('words-keep', { blob: b64(n.blob), check: n.check, proof: o.check });
        return { kept: true };
      },
      async remove(password) { const o = await opened(undefined, password); await ask_('words-drop', { proof: o.check }); return { kept: false }; },
      async auth(id, password) { return { proof: (await opened(id, password)).check }; },
      /** The words password checked (the stand-in lock where no screen lock exists): resolves when right. */
      async check(password) { await opened(undefined, password); return true; },
    };
  }
  const WORDS = LOCAL?.words ?? (PROFILE_SHELL ? shellWords(PROFILE_SHELL) : null);
  const SEC = { st: null };   // this phone's words: { here, kept } once asked
  const wordsStatus = () => { if (!WORDS) return Promise.resolve(null); return WORDS.status().then((r) => { SEC.st = r; return refresh().then(() => r); }, () => null); };
  /** fn once at a time (V.busy: its button drawn off), the error in V.say (a wrong password: after the gate's delay). */
  const run = (V, fn) => async () => { if (V.busy) return; V.busy = true; V.say = null; await refresh(); try { await fn(); } catch (e) { V.say = e; } finally { V.busy = false; await refresh(); } };
  screen('set-backup', {}, () => {
    const body = h('div');
    mount(page({ title: t('Backup and recovery'), body: [body] }));
    void wordsStatus(); void loadMe().then(refresh); void backupStatus();
    return () => {
      const st = SEC.st, m = S.me;
      put(body, sec(t('Your 25 words')),
        st?.kept ? h('div', { class: 'card' }, h('p', null, t('They bring back your identity, agents and money on any phone. Showing them always asks your lock and password.')), h('div', { class: 'btns' }, btn(t('Show my 25 words'), () => go('words-show'))))
          : h('div', { class: 'card' }, h('p', null, t('They bring back your identity, agents and money on any phone.')), h('p', { class: 'help' }, WORDS ? t('This phone does not keep them: they are on your paper only.') : t('This computer does not keep them: they are on your paper.'))),
        sec(t('Recovery key')),
        h('div', { class: 'card' }, m?.recovery === 'set' ? h('p', { class: 'ok' }, h('b', null, t('✓ Set, kept offline'))) : m ? h('p', { class: 'warn' }, h('b', null, t('None: a stolen key could not be moved.'))) : h('p', { class: 'help' }, t('Loading…')),
          h('p', { class: 'help' }, t('If your key is stolen, it moves your identity to a new key and keeps your four words.'))),
        st?.kept ? [sec(t('Words password')), list(row({ compact: true, title: t('Change the password'), chev: true, onclick: () => go('words-change') }),
          row({ compact: true, title: t('Stop keeping the words here'), chev: true, onclick: () => go('words-remove') }))]
          : st?.here && WORDS?.set ? [sec(t('Words password')), list(row({ compact: true, title: t('Set a password'), sub: t('Keep the words here, to see them again with your lock and this password'), subCls: 'wrap', chev: true, onclick: () => go('words-set') }))] : null,
        sec(t('What they restore')), h('div', { class: 'card' }, h('p', null, t(RECOVERY))),
        BACKUP ? [sec(t('Backup file')), backupCard()] : null);
    };
  });
  // ---- The backup file (apps/web/backup.mjs, sigelo-backup/0): this profile's chats, contacts, agents, settings and its keys, encrypted
  // under the words password, written where the owner takes it from (the Android app: Downloads; a tab: a download). Restore: the first
  // run's "Restore from a backup", or Profiles → Add. A remote profile has nothing here: its computer holds it. Not on a computer's page.
  const BACKUP = LOCAL?.backup ?? null;
  const BK = { st: null };
  const backupStatus = () => (BACKUP ? BACKUP.status().then((r) => { BK.st = r; return refresh(); }, () => null) : Promise.resolve(null));
  const BACKUP_KEEP = t.k('Keep it off this phone: another device, a USB stick, a cloud you trust.');
  function backupCard() {
    if (!BK.st) { void backupStatus(); return h('div', { class: 'card' }, h('p', { class: 'help' }, t('Loading…'))); }
    if (BK.st.kind === 'remote') return h('div', { class: 'card' }, h('p', null, t('Nothing to back up here: your computer holds this profile.')));
    return h('div', { class: 'card' }, h('p', null, t('Your chats, contacts, agents and settings, with this phone\'s keys: a move to a new phone without pairing again.')),
      h('p', { class: 'help' }, t('Encrypted with your words password. Never sent to a Sigelo server.')),
      h('div', { class: 'btns' }, btn(t('Back up this profile'), () => go('backup-make'), { disabled: !BK.st.can })));
  }
  screen('backup-make', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), foot = h('div'), pw = pwField(t('Words password')), again = pwField(t('Repeat it')), V = { say: null, done: null };
    mount(page({ title: t('Back up this profile'), body: [body], foot: [foot] }));
    void backupStatus();
    const make = run(V, async () => { V.done = await BACKUP.make({ password: pw.value, repeat: again.value }); pw.value = ''; again.value = ''; });
    return () => {
      if (V.done) {
        put(body, h('div', { class: 'badge-ic' }, icon('check')), h('p', { class: 'lead center' }, V.done.where === 'Downloads' ? t('Saved in Downloads') : t('Downloaded')),
          h('p', { class: 'mono center' }, V.done.name), h('p', { class: 'warn' }, t(BACKUP_KEEP)),
          h('p', { class: 'help' }, t('Anyone with this file and its password owns this identity. A newer backup holds newer chats.')));
        put(foot, btn(t('Done'), () => back(), { kind: 'pri' }));
        return;
      }
      const kept = BK.st?.kept === true;
      put(body, h('p', { class: 'lead' }, t('One file with your chats, contacts, agents, settings and this phone\'s keys. On a new phone: Restore from a backup.')),
        kept ? field(t('Your words password'), pw, t('It opens the file on the new phone.'))
          : [field(t('A password for this file'), pw, t('At least 8 characters. You need it to restore.')), field(t('Repeat it'), again)],
        inlineError(V.say));
      put(foot, btn(t('Make the backup file'), make, { kind: 'pri', ic: 'lock', disabled: V.busy || !BK.st?.can }));
    };
  });
  screen('words-show', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), foot = h('div'), pw = pwField(t('Words password')), V = { say: null, words: null }, title = h('h1', null, t('Show 25 words'));
    const pwBox = field(t('Words password'), pw), lockMark = h('div', { class: 'badge-ic' }, icon('lock'));
    mount(page({ who: title, body: [body], foot: [foot] }));
    // Shown, the top bar's Back becomes Close (the mock's words-show); either hides them.
    const bar = S.backBtn, closeAs = () => { if (!bar) return; bar.setAttribute('aria-label', t('Close')); bar.setAttribute('title', t('Close')); put(bar, icon('x')); };
    const hide = () => { V.words = null; V.shown = null; };
    S.leave = hide;
    const open = run(V, async () => { const r = await WORDS.reveal(pw.value); pw.value = ''; V.words = r.words; });
    return () => {
      if (!V.words) {
        put(body, lockMark, h('p', { class: 'lead center' }, t('Anyone who sees them owns this identity and its money. Check nobody is looking.')), pwBox, inlineError(V.say));
        put(foot, btn(t('Unlock and show'), open, { kind: 'pri', ic: 'finger', disabled: V.busy }));
        return;
      }
      if (V.shown === V.words) return;   // shown: not drawn again under the poll
      V.shown = V.words;
      title.textContent = t('Your 25 words');
      closeAs();
      const words = h('ol', { class: 'seed-list nocopy', 'aria-label': t('Your 25 words, in order'), oncopy: (e) => e.preventDefault() }, V.words.map((w) => h('li', null, w)));
      put(body, words, h('p', { class: 'help' }, t('Hidden again when you leave this screen. No copy, no screenshot.')));
      put(foot, btn(t('Done'), () => { hide(); back(); }, { kind: 'pri' }));
    };
  });
  screen('words-change', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), old = pwField(t('Current password')), next = pwField(t('New password')), again = pwField(t('Repeat it')), V = { say: null };
    const save = run(V, async () => { await WORDS.change(old.value, next.value, again.value); for (const x of [old, next, again]) x.value = ''; await wordsStatus(); toast(t('Password changed.')); back(); });
    mount(page({ title: t('Change the password'), body: [body], foot: [btn(t('Save'), () => save(), { kind: 'pri' })] }));
    const boxes = [field(t('Current password'), old), field(t('New password'), next, t('At least 8 characters.')), field(t('Repeat it'), again)];
    return () => put(body, inlineError(V.say), boxes);
  });
  // Set a password (Backup and recovery, none kept): the 25 words typed once more, checked to be this identity's, kept here
  // encrypted under the password (apps/web/words.mjs set); then showing them asks the lock and the password.
  screen('words-set', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), words = h('textarea', { rows: 4, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': t('Your 25 words') });
    const next = pwField(t('New password')), again = pwField(t('Repeat it')), V = { say: null };
    words.addEventListener('copy', (e) => e.preventDefault?.());
    const save = run(V, async () => { await WORDS.set(words.value, next.value, again.value); words.value = ''; next.value = ''; again.value = ''; await wordsStatus(); toast(t('Password set: your words are kept here.')); back(); });
    S.leave = () => { words.value = ''; };
    mount(page({ title: t('Set a password'), body: [body], foot: [btn(t('Save'), () => save(), { kind: 'pri' })] }));
    const boxes = [h('p', { class: 'lead' }, t('Type your 25 words once more. They are kept here, encrypted under this password; nobody looking at this phone can read them without it.')),
      field(t('Your 25 words, in order'), words, t('Checked to be this identity\'s before they are kept.')), field(t('New password'), next, t('At least 8 characters.')), field(t('Repeat it'), again)];
    return () => put(body, inlineError(V.say), boxes);
  });
  screen('words-remove', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), pw = pwField(t('Password')), V = { say: null };
    const goBtn = btn(t('Stop keeping them here'), () => remove(), { kind: 'danger' });
    const remove = run(V, async () => { await WORDS.remove(pw.value); pw.value = ''; await wordsStatus(); toast(t('The words kept here are deleted.')); back(); });
    mount(page({ title: t('Stop keeping the words here'), body: [body], foot: [goBtn] }));
    const box = field(t('Your words password'), pw);
    return () => put(body, h('p', { class: 'warn' }, t('The words kept on this phone are deleted. Your paper is then the only copy.')), inlineError(V.say), box);
  });
  /** The app's seat taken here (the seat card, Devices) when the words password guards it; the confirms were asked before. */
  screen('seat-take', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), pw = pwField(t('Password')), V = { say: null };
    const take = run(V, async () => { await backend.call('POST', '/api/seat/take', { confirm: true, password: pw.value, ...(S.seatAgain && { again: true }) }); pw.value = ''; back(); });
    mount(page({ title: t('Take the seat'), body: [body], foot: [btn(t('Take the seat'), () => take(), { kind: 'danger' })] }));
    const box = field(t('Your words password'), pw);
    return () => put(body, h('p', { class: 'warn' }, t('Only if that other device is stopped or lost: two devices signing in as you lose each other\'s messages.')), inlineError(V.say), box);
  });
  // ---- The lock (Settings → Lock). The mock's rule: asked when you open the app, switch profile, pay above your limit, or show
  // your 25 words. The Android app: the phone screen lock (sigeloLocal.lock: on or off, after how many minutes away; the shell
  // asks it at a start and at a return; sigeloLocal.unlock({force}) asks it now). A browser tab or the GTK app has no screen lock:
  // the words password stands in where one is kept (this page locks itself: lockPage), and the screen says so.
  const LOCK = LOCAL?.lock?.kind === 'screen' ? LOCAL.lock : null;
  const AFTER = [[1, t.k('1 minute')], [5, t.k('5 minutes')], [15, t.k('15 minutes')], [60, t.k('1 hour')]];
  // Ask again to pay above (atomic units; this device's): every payment, or above one of these. 0.10 XMR when not set.
  const PAY_LIMITS = ['0', '10000000000', '50000000000', '100000000000', '250000000000', '500000000000', '1000000000000'];
  const L = { st: null, away: null, locked: false, say: null };
  /** 'screen' (the phone screen lock), 'password' (the words password stands in), or null (nothing to ask with here). */
  const lockKind = () => (LOCK ? 'screen' : WORDS && SEC.st?.kept ? 'password' : null);
  const payLimit = () => { const v = prefs.get('pay-lock'); return v !== null && /^\d{1,20}$/.test(v) ? v : '100000000000'; };
  const pageLock = () => ({ on: prefs.get('page-lock') === 'on', after: Number(prefs.get('page-lock-after')) || 1 });
  const afterText = (m) => (AFTER.find(([v]) => v === m) ? t(AFTER.find(([v]) => v === m)[1]) : t.n(m, '1 minute', '{n} minutes'));
  async function lockState() { if (LOCK) { try { L.st = await LOCK.get(); } catch (e) { L.st = { error: e }; } } return L.st; }
  /** Settings' Lock line. */
  function lockLine() {
    const k = lockKind();
    if (k === 'screen') return !L.st || L.st.error ? t('Fingerprint or PIN') : L.st.on ? t('Fingerprint or PIN · after {afterText}', { afterText: afterText(L.st.after) }) : t('Off');
    if (k === 'password') return pageLock().on ? t('Words password · after {afterText}', { afterText: afterText(pageLock().after) }) : t('Words password · off');
    return LOCAL || SHELL ? t('Off') : null;
  }
  /** Above the pay limit: true when this payment (atomic) asks the lock. */
  const aboveLimit = (amount) => { try { return lockKind() !== null && BigInt(amount) > BigInt(payLimit()); } catch { return false; } };
  /** The lock asked now: the screen lock (even just after it was confirmed), or the words password; nothing where neither is. */
  async function askLock(title) {
    const k = lockKind();
    if (k === 'screen') return LOCAL.unlock({ force: true });
    if (k === 'password') return askPassword(title);
    return undefined;
  }
  /** The words password, checked here (WORDS.check: the same gate as Show my 25 words, no screen lock): resolves once right. */
  function askPassword(title, { lead } = {}) {
    return new Promise((resolve, reject) => {
      let done = false;
      const pw = pwField(t('Words password')), say = h('div'), go_ = btn(t('Unlock'), () => check(), { kind: 'pri', ic: 'lock' });
      const check = async () => {
        go_.disabled = true; put(say);
        try { await WORDS.check(pw.value); pw.value = ''; done = true; await closeSheet(); resolve(); } catch (e) { put(say, inlineError(e)); go_.disabled = false; }
      };
      pw.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void check(); });
      sheet({ title, lead: lead ?? t('This device has no screen lock: your words password stands in.'), onClose: () => { if (!done) { done = true; reject(Object.assign(new Error(t('Not unlocked: nothing was sent.')), { check: 'cancelled' })); } },
        body: [h('div', { class: 'pad stack' }, field(t('Words password'), pw), say, go_)] });
      pw.focus?.();
    });
  }
  // The page's own lock where the words password stands in: at the start, and at a return after the minutes set.
  function lockPage() { if (lockKind() !== 'password' || !pageLock().on || L.locked) return; L.locked = true; void render(); }
  function drawLocked() {
    const pw = pwField(t('Words password')), say = h('div');
    const open = async () => {
      put(say);
      try { await WORDS.check(pw.value); pw.value = ''; L.locked = false; await render(); } catch (e) { put(say, inlineError(e)); }
    };
    pw.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void open(); });
    S.view = 'locked'; S.update = () => {};
    mount(h('div', { class: 'screen locked', 'data-screen': 'locked' },
      h('header', { class: 'top plain' }, h('span', { class: 'sp' }), PROFILES ? tbtn(t('Other profile'), openProfiles) : null),
      h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('lock')), h('h1', { class: 'big' }, t('Sigelo is locked')), h('p', { class: 'lead' }, profileName()),
        field(t('Words password'), pw), say),
      h('div', { class: 'foot' }, btn(t('Unlock'), open, { kind: 'pri', ic: 'lock' }))));
    pw.focus?.();
  }
  // Back to the front: the grace window again, a quiet try at once, and the card drawn again once the window ends.
  function resumed() {
    graceUntil = Date.now() + GRACE_MS;
    if (S.snap?.me && !S.snap.me.online) void backend.call('POST', '/api/sync').catch(() => {}).then(() => poll()).catch(() => {});
    setTimeout(() => { void refresh(); }, GRACE_MS + 100);
  }
  setTimeout(() => { void refresh(); }, GRACE_MS + 100);
  globalThis.document?.addEventListener?.('visibilitychange', () => { if (!document.hidden) resumed(); });
  globalThis.document?.addEventListener?.('visibilitychange', () => {
    if (lockKind() !== 'password' || !pageLock().on) return;
    if (document.hidden) { L.away = Date.now(); return; }
    if (L.away !== null && Date.now() - L.away >= pageLock().after * 60000) lockPage();
    L.away = null;
  });
  screen('set-lock', {}, () => {
    const body = h('div');
    mount(page({ title: t('Lock'), body: [body] }));
    const say = (e) => { L.say = e; return refresh(); };
    const after = select(t('Lock after'), AFTER.map(([v, tx]) => [String(v), t(tx)]), '1');
    const pay = select(t('Ask again to pay above'), PAY_LIMITS.map((a) => [a, a === '0' ? t('Every payment') : t('{amount} XMR', { amount: xmr(a) })]), payLimit());
    after.addEventListener('change', async () => {
      L.say = null;
      if (lockKind() === 'screen') { try { L.st = await LOCK.set({ after: Number(after.value) }); } catch (e) { await say(e); return; } }
      else prefs.set('page-lock-after', after.value);
      toast(t('Saved.')); await refresh();
    });
    pay.addEventListener('change', () => { prefs.set('pay-lock', pay.value); toast(t('Saved.')); void refresh(); });
    const selRow = (label, el) => h('div', { class: 'row' }, h('span', { class: 'mid' }, h('label', { for: el.id || (el.id = `f${++fid}`) }, h('b', null, label))), el);
    void lockState().then(refresh); void wordsStatus();
    const HELP = t('Asked only when you open the app, switch profile, pay above this limit, or show your 25 words (which also asks your words password).');
    return () => {
      const k = lockKind();
      if (!LOCAL && !SHELL && !PROFILE_SHELL) { put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, t('This page has no lock of its own: it opens with the link sigelo-agent ui printed, on this computer only.')))); return; }
      if (document.activeElement !== pay) pay.value = payLimit();
      if (k === 'screen') {
        const st = L.st;
        if (st && !st.error && document.activeElement !== after) after.value = String(st.after);
        put(body, inlineError(L.say ?? st?.error), h('div', { class: 'list' },
          toggle(t('Use fingerprint or PIN'), st?.secure === false ? t('This phone has no screen lock set: set one in the phone settings first.') : null, st ? st.on !== false : true,
            async (on) => { L.say = null; try { L.st = await LOCK.set({ on }); } catch (e) { L.say = e; } await refresh(); }),
          st?.on !== false ? selRow(t('Lock after'), after) : null, selRow(t('Ask again to pay above'), pay)),
        h('div', { class: 'pad' }, h('p', { class: 'help' }, HELP)));
        return;
      }
      if (k === 'password') {
        const P = pageLock();
        if (document.activeElement !== after) after.value = String(P.after);
        put(body, h('div', { class: 'list' },
          toggle(t('Lock with your words password'), t('No screen lock here: your words password stands in.'), P.on, (on) => { prefs.set('page-lock', on ? 'on' : null); void refresh(); }),
          P.on ? selRow(t('Lock after'), after) : null, selRow(t('Ask again to pay above'), pay)),
        h('div', { class: 'pad' }, h('p', { class: 'help' }, t('Asked only when you open the app, pay above this limit, or show your 25 words (which also asks your words password).'))));
        return;
      }
      put(body, h('div', { class: 'pad stack' }, h('p', { class: 'lead' }, t('No screen lock here, and no words password kept on this device.')),
        h('p', { class: 'help' }, t('Set a password in Backup and recovery: the app then locks with it, and asks it to pay above your limit.')),
        SEC.st?.here && WORDS?.set ? btn(t('Backup and recovery'), () => go('set-backup')) : null));
    };
  });
  const WORDS_VIEWS = new Set(['words-show', 'words-change', 'words-set', 'words-remove', 'seat-take', 'backup-make']);
  // The screens that show or guard the words ask the screen lock first (the mock's lock rule: the app's opening,
  // a profile switch, a payment above the limit, the 25 words; nothing else).
  for (const v of WORDS_VIEWS) SCREENS.get(v).guard = true;
  // The seat card and Backup read it; the page's own lock (the words password standing in) closes at the start, until it is known.
  if (WORDS && !LOCK && prefs.get('page-lock') === 'on') L.locked = true;
  if (WORDS) Promise.resolve().then(() => wordsStatus()).then(() => { if (L.locked && lockKind() !== 'password') { L.locked = false; void render(); } });

  // ================================================================ CALLS (apps/contact/call.mjs, UI-API.md "Calls")
  // A Call button in a person's chat, shown when they are online (presence: decision 2026-11-17) and this page can call
  // (an RTCPeerConnection and a microphone: the phone app's page, the computer's page in a tab; never the GTK app's remote
  // form, nor a phone's remote form of a computer: no signalling over the relay at a poll's pace). The call screen lies
  // over every screen, in the body: outgoing "Calling…", then "Ringing…", Cancel; incoming the name, the words line,
  // Accept, Decline; active the name, the timer, Mute, Speaker (where the shell has one), Hang up, "Direct", and the
  // pairing's four words when compared (the call's keys are signed by that pairing's identities: compared once covers
  // every call), else the warning. The page's Phone polls /api/calls while a call is live; the page's own poll is the
  // heartbeat (GET /api/calls?rtc=1): a ring waits only where a page can take it. No audio is ever kept.
  // The caller hears a ringback while it rings there: the host's (the phone app, on the call's route: can.ringback) or the
  // page's own generated tone; none possible: "Ringing, no sound on this headset". The call screen's Back (and the system
  // Back: the screen's own history entry) leaves the call running and goes to its chat; the call bar at the top of every
  // screen then says it ("In a call with X · 2:14 · tap to return", Mute, Hang up) until the call ends. While it rings
  // too: outgoing ("Calling X… · tap to return", Hang up; its chat shown), incoming ("X is calling · tap to return",
  // Answer, Decline; the screen the user was on stays); the ring and the ringback sound on as on the screen.
  const callLib = lazy('/call.mjs');
  const CALL = { phone: null, made: false, el: null, out: null, tone: null, back: null, endAt: 0, endId: null, to: null, outputs: false, min: false, minId: null, entry: false, popping: false, bar: null,
    vid: null, vidSt: null, pre: null, preSt: null, tile: null, corner: 0, cams: 0, drag: null };
  const callsHere = () => !SHELL && (backend === http || Boolean(LOCAL && LOCAL.mode?.())) && S.snap?.call !== undefined
    && typeof globalThis.RTCPeerConnection === 'function' && typeof navigator.mediaDevices?.getUserMedia === 'function';
  const micErr = (e) => Object.assign(new Error(String(e?.message ?? e)), { check: e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'mic_permission' : e?.check ?? 'no_mic' });
  const camErr = (e) => Object.assign(new Error(String(e?.message ?? e)), { check: e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'camera_permission' : e?.check ?? 'no_camera' });
  /** A call's camera (front: user, back: environment), 320 × 240 at 15 fps (call.mjs VIDEO); the cameras counted for Switch camera. */
  async function camNow(facing) {
    const st = await navigator.mediaDevices.getUserMedia({ video: { ...CALL.lib.VIDEO, facingMode: facing }, audio: false }).catch((e) => { throw camErr(e); });
    void Promise.resolve(navigator.mediaDevices.enumerateDevices?.()).then((l) => { if (Array.isArray(l)) { CALL.cams = l.filter((d) => d.kind === 'videoinput').length; if (CALL.phone) callDraw(CALL.phone.view()); } }).catch(() => {});
    return st;
  }
  /** The page's Phone, made once (call.mjs, or the test's globalThis.sigeloCall). */
  async function phoneNow() {
    if (CALL.phone || CALL.made) return CALL.phone;
    CALL.made = true;
    const C = globalThis.sigeloCall ?? await callLib();
    if (!C) return null;
    CALL.lib = C;
    CALL.phone = new C.Phone({ api: (m, p, b) => backend.call(m, p, b), RTC: globalThis.RTCPeerConnection,
      media: () => navigator.mediaDevices.getUserMedia({ audio: C.AUDIO }).catch((e) => { throw micErr(e); }),
      onState: (v) => callDraw(v), onStream: (st) => callOut(st),
      // A standby (multi-device): its signalling goes through the seat, one more relay hop each way; ICE waits that much longer.
      ...(S.snap?.standby && typeof C.PROXY_MS === 'number' && { o: { iceMs: C.ICE_MS + C.PROXY_MS } }) });
    // Video (design/calls.md "Video"): the camera asked only at the Camera tap; the far end's video and this side's preview.
    if (typeof CALL.phone.useVideo === 'function' && C.VIDEO) CALL.phone.useVideo({ camera: camNow, onVideo: (st) => callVid(st), onPreview: (st) => callPre(st) });
    return CALL.phone;
  }
  /** At every poll: the heartbeat, and an incoming ring found. */
  // The shell's network change (the Android app: Wi-Fi to mobile data): the caller restarts ICE at once.
  LOCAL?.onNetwork?.(() => { CALL.phone?.networkChanged(); });
  // The shell's audio route (a headset connected or gone; another call took the device's audio, or gave it back).
  LOCAL?.onRoute?.((r) => { CALL.phone?.routed(r); });
  async function callPoll() {
    if (!callsHere()) return;
    const p = await phoneNow();
    if (p && !p.view().live) await p.tick();
    // An ended call's screen goes once its 3 s are over (a page whose timers were held: at the next poll).
    if (p && CALL.el && !CALL.el.hidden) callDraw(p.view());
  }
  /** May this page call c now: a person (not my agent), present, paired. */
  // A standby knows no presence of its own (the seat has it): its Call goes through the seat unless they are known offline.
  const callable = (c) => Boolean(c && callsHere() && kindOf(c) === 'person' && !workerOf(c.did) && !c.local && (c.online === true || (Boolean(S.snap?.standby) && c.online !== false)) && c.status !== 'pair_again');
  async function callStart(did) {
    const p = await phoneNow();
    if (!p) { toast(t('This page cannot make calls.')); return; }
    CALL.to = did; CALL.endId = null; CALL.endAt = 0;
    try { await p.place(did); } catch (e) {
      // Their ring came first (both pressed Call): theirs is taken.
      if (e?.check === 'call_busy' && p.call?.dir === 'in' && p.call.did === did && p.call.state === 'incoming') { await p.accept(); return; }
      callDraw(p.view());
    }
  }
  /** The far end's audio: one <audio> in the call screen, played from the stream (never recorded). */
  function callOut(stream) {
    if (!CALL.out) CALL.out = h('audio', { autoplay: true, 'aria-hidden': 'true' });
    try { CALL.out.srcObject = stream; if (stream) void CALL.out.play?.()?.catch?.(() => {}); } catch {}
  }
  /** The far end's video: one <video> behind the call screen (muted: the sound is the call's own <audio>), never recorded. */
  function callVid(stream) {
    if (!CALL.vid) CALL.vid = h('video', { class: 'callvid', autoplay: true, playsInline: true, muted: true, 'aria-hidden': 'true' });
    CALL.vidSt = stream ?? null;
    try { CALL.vid.srcObject = stream ?? null; if (stream) void CALL.vid.play?.()?.catch?.(() => {}); } catch {}
    if (CALL.phone) callDraw(CALL.phone.view());
  }
  /** This side's camera, in the small tile (mirrored for the front camera). */
  function callPre(stream) {
    if (!CALL.pre) CALL.pre = h('video', { autoplay: true, playsInline: true, muted: true, 'aria-hidden': 'true' });
    CALL.preSt = stream ?? null;
    try { CALL.pre.srcObject = stream ?? null; if (stream) void CALL.pre.play?.()?.catch?.(() => {}); } catch {}
    if (CALL.phone) callDraw(CALL.phone.view());
  }
  /**
   * The preview tile: a button over the far end's video, in a corner (top right first). Drag it anywhere, it settles in the
   * nearest corner; a tap (or Enter) moves it to the next corner, the same without dragging (WCAG 2.5.7).
   */
  function callTile(vd) {
    const tile = CALL.tile ?? (CALL.tile = h('button', { type: 'button', class: 'calltile c0', 'aria-label': t('Your camera. Tap to move it to another corner.'),
      onclick: () => { if (CALL.drag?.moved) { CALL.drag = null; return; } CALL.drag = null; CALL.corner = (CALL.corner + 1) % 4; if (CALL.phone) callDraw(CALL.phone.view()); },
      onpointerdown: (e) => { CALL.drag = { x: e.clientX, y: e.clientY, moved: false }; try { tile.setPointerCapture?.(e.pointerId); } catch {} },
      onpointermove: (e) => {
        const d = CALL.drag;
        if (!d) return;
        const dx = e.clientX - d.x, dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 8) return;
        d.moved = true;
        if (tile.style) tile.style.transform = `translate(${dx}px, ${dy}px)`;
      },
      onpointerup: (e) => {
        const d = CALL.drag;
        if (!d?.moved) return;
        if (tile.style) tile.style.transform = '';
        const w = globalThis.innerWidth ?? 0, hh = globalThis.innerHeight ?? 0;
        // The corner nearest where it was let go: 0 top right, 1 top left, 2 bottom left, 3 bottom right.
        const left = e.clientX < w / 2, top_ = e.clientY < hh / 2;
        CALL.corner = top_ ? (left ? 1 : 0) : (left ? 2 : 3);
        if (CALL.phone) callDraw(CALL.phone.view());
      } }));
    tile.className = `calltile c${CALL.corner}${vd.facing === 'user' ? ' mirror' : ''}`;
    if (CALL.pre && CALL.pre.parentNode !== tile) put(tile, CALL.pre);
    return tile;
  }
  /** What the screen says of video: the camera refused or missing, a pause, their camera just turned on (5 s). */
  function callVideoNote(vd, name) {
    const e = vd?.error;
    if (e) {
      if (e.check === 'camera_permission') return v0().can?.mic ? t('The camera is off for Sigelo: tap Camera again, or allow it in the app\'s settings.') : t('The camera is off for this page: allow it in the browser\'s site settings, then tap Camera.');
      if (e.check === 'no_camera') return t('No camera found here.');
      if (e.check === 'video_none') return t('No video from their app: it may need an update.');
      return e.check === 'relay_only' ? t('Relay only is on and this relay offers no relay path.') : t('The camera could not start.');
    }
    if (vd?.mine === 'on' && vd.paused === 'weak') return t('Video paused: weak connection');
    if (vd?.theirs === 'on' && vd.theirsPaused) return t('{name}\'s video is paused', { name });
    if (vd?.theirs === 'on' && Date.now() - (vd.since ?? 0) < 5000) return t('{name} turned the camera on', { name });
    return null;
  }
  // The page hidden (another app, the screen off): this side's camera stopped and nothing sent; back: as before.
  globalThis.document?.addEventListener?.('visibilitychange', () => { const p = CALL.phone; if (p?.v) void p.videoAway(Boolean(document.hidden) || CALL.min); });
  /** A ring in the page itself where no shell rings (a tab): a soft two-tone every 2 s while it rings. */
  function callTone(on) {
    if (!on) { if (CALL.tone) { clearInterval(CALL.tone.t); try { void CALL.tone.ctx.close(); } catch {} CALL.tone = null; } return; }
    if (CALL.tone || typeof globalThis.AudioContext !== 'function') return;
    try {
      const ctx = new AudioContext(), beep = () => { for (const [f, at] of [[440, 0], [480, 0.4]]) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = f; g.gain.value = 0.08; o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + 0.35); } };
      beep(); CALL.tone = { ctx, t: setInterval(beep, 2000) };
    } catch {}
  }
  /**
   * The caller's ringback in the page where the host plays none (a tab, the computer's page): 440 and 480 Hz together,
   * 2 s on, 4 s off, generated (no file). → whether it sounds (false: no Web Audio here, or it was refused).
   */
  function callBack(on) {
    if (!on) { if (CALL.back && CALL.back !== 'none') { clearInterval(CALL.back.t); try { void CALL.back.ctx.close(); } catch {} } CALL.back = null; return true; }
    if (CALL.back) return CALL.back !== 'none';
    if (typeof globalThis.AudioContext !== 'function') { CALL.back = 'none'; return false; }
    try {
      const ctx = new AudioContext(), burst = () => {
        const g = ctx.createGain(); g.gain.value = 0.06; g.connect(ctx.destination);
        for (const f of [440, 480]) { const o = ctx.createOscillator(); o.frequency.value = f; o.connect(g); o.start(ctx.currentTime); o.stop(ctx.currentTime + 2); }
      };
      if (ctx.state === 'suspended') void ctx.resume?.()?.catch?.(() => {});
      burst(); CALL.back = { ctx, t: setInterval(burst, 6000) };
      return true;
    } catch { CALL.back = 'none'; return false; }
  }
  const noSound = (v) => (['bluetooth', 'wired'].includes(v.route?.current) ? t('Ringing, no sound on this headset') : t('Ringing, no sound here'));
  /** The call screen's own history entry while it is up (the system Back leaves it for the chat), or taken back. */
  function callEntry(want) {
    if (want) { if (!CALL.entry && ours() && !H.state.call) { H.pushState({ ...H.state, call: true }, ''); CALL.entry = true; } return; }
    if (!CALL.entry) return;
    CALL.entry = false;
    if (ours() && H.state.call) { CALL.popping = true; H.back(); }
  }
  /** Away from the call screen (its Back, the system Back): the call runs on, the bar on top, its chat on the screen. */
  function callMin(stay = false) {
    const v = CALL.phone?.view(), c = v?.call;
    if (!c || !v.live) return;
    if (c.dir === 'in' && c.state === 'incoming') stay = true;   // a ring minimised: the screen the user was on, not the caller's chat
    CALL.min = true; CALL.minId = c.id; CALL.outputs = false;
    if (v.video?.mine === 'on' || v.video?.theirs === 'on') void CALL.phone.videoAway(true);   // video: nothing sent while away (battery), still received
    callDraw(v);
    if (!stay && !L.locked && contactBy(c.did) && !(S.view === 'chat' && top()?.arg === c.did)) void go('chat', c.did);
  }
  /** The call screen's Back: its history entry taken back (popstate then calls callMin), or callMin at once. */
  function callAway() {
    if (CALL.entry && ours() && H.state.call) { H.back(); return; }
    CALL.entry = false;
    callMin();
  }
  /** The call bar's tap: the call screen again. */
  function callReturn() {
    CALL.min = false;
    if (CALL.phone?.v && !globalThis.document?.hidden) void CALL.phone.videoAway(false);
    if (CALL.phone) callDraw(CALL.phone.view());
  }
  /** The bar over every screen while away from a live call (v), or none (null). */
  function callBar(v) {
    const c = v?.call;
    if (!c) { if (CALL.bar) CALL.bar.hidden = true; document.body?.removeAttribute?.('data-call'); return; }
    const bar = CALL.bar ?? (CALL.bar = h('div', { class: 'callbar', role: 'region', 'aria-label': t('Call') }));
    if (!bar.parentNode) document.body?.append?.(bar);
    bar.hidden = false;
    document.body?.setAttribute?.('data-call', '');
    const p = CALL.phone, name = c.name ?? contactBy(c.did)?.name ?? '';
    const talk = ['connecting', 'active'].includes(c.state), rings = c.dir === 'in' && c.state === 'incoming';
    const say = c.state === 'active' ? t('In a call with {name} · {mss}{v}', { name, mss: mss(c.secs ?? 0), v: v.reconnecting ? t(' · Reconnecting') : '' }) : c.state === 'connecting' ? t('Connecting to {name}', { name }) : rings ? t('{name} is calling', { name }) : t('Calling {name}…', { name });
    if (rings) {
      put(bar, h('button', { type: 'button', class: 'callbar-go', 'aria-label': t('{say}. Tap to return to the call', { say }), onclick: callReturn }, icon('phone'), h('span', null, say, h('small', null, t(' · tap to return')))),
        h('button', { type: 'button', class: 'ib callbar-answer', 'aria-label': t('Answer'), title: t('Answer'), onclick: () => { callTone(false); void p?.accept(); } }, icon('phone')),
        h('button', { type: 'button', class: 'ib callbar-end', 'aria-label': t('Decline'), title: t('Decline'), onclick: () => { callTone(false); void p?.decline(); } }, icon('x')));
      return;
    }
    put(bar, h('button', { type: 'button', class: 'callbar-go', 'aria-label': t('{say}. Tap to return to the call', { say }), onclick: callReturn }, icon('phone'), h('span', null, say, h('small', null, t(' · tap to return')))),
      talk ? h('button', { type: 'button', class: `ib callbar-mute${v.muted ? ' on' : ''}`, 'aria-pressed': v.muted ? 'true' : 'false', 'aria-label': v.muted ? t('Unmute') : t('Mute'), title: v.muted ? t('Unmute') : t('Mute'), onclick: () => p?.mute(!v.muted) }, icon('mic')) : null,
      h('button', { type: 'button', class: 'ib callbar-end', 'aria-label': t('Hang up'), title: t('Hang up'), onclick: () => void p?.hangup() }, icon('x')));
  }
  const v0 = () => CALL.phone?.view() ?? {};
  const callEnded = (c, err) => {
    if (err?.check === 'no_path' && err.message) return err.message;
    if (err?.check === 'no_path' || c?.reason === 'no_path') return (CALL.phone?.turn ? CALL.lib?.NO_PATH_RELAYED : CALL.lib?.NO_PATH) ?? t('Could not connect directly from these two networks.');
    if (err) return err.check === 'mic_permission' ? (v0().can?.mic ? t('The microphone is off for Sigelo. Tap Call again to allow it.') : t('The microphone is off for this page: allow it in the browser\'s site settings, then call again.'))
      : err.check === 'mic_blocked' ? t('In the settings that opened: Permissions → Microphone → Allow. Then call again.') : err.check === 'no_mic' ? t('No microphone found here.') : plain(err);
    if (!c) return t('Call ended');
    const secs = c.secs ?? 0;
    if (c.reason === 'declined') return c.dir === 'out' ? `${c.name} declined` : t('Declined');
    if (c.reason === 'busy') return t('{name} is on another call', { name: c.name });
    if (c.reason === 'lost') return t('Connection lost{v}', { v: secs ? ` · ${mss(secs)}` : '' });
    if (c.dir === 'out' && !secs && ['no_answer', 'unavailable'].includes(c.reason)) return t('No answer');
    if (c.dir === 'in' && !secs && c.reason !== 'hangup') return t('Missed call');
    return t('Call ended{v}', { v: secs ? ` · ${mss(secs)}` : '' });
  };
  /** The signal: three bars from the far end's reports (loss, round trip; call.mjs barsOf), none before the first. */
  const QUALITY = [t.k('Reconnecting'), t.k('Poor connection'), t.k('Fair connection'), t.k('Good connection')];
  function callBars(q) {
    if (q === null || q === undefined) return null;
    return h('span', { class: `callbars q${q}`, role: 'img', 'aria-label': t(QUALITY[q]), title: t(QUALITY[q]) }, [1, 2, 3].map((i) => h('i', { class: i <= q ? 'on' : null })));
  }
  /**
   * The audio output, one control, in the connecting, active and reconnecting states where the host switches it (the
   * Android app): the output in use; a tap takes the other one when there are two (earpiece, speaker), else opens the
   * choices (a headset there too). A page whose host has only a speaker switch: Speaker as before.
   */
  const OUTPUT = { earpiece: [t.k('Phone'), 'phone'], speaker: [t.k('Speaker'), 'speaker'], bluetooth: [t.k('Bluetooth'), 'bt'], wired: [t.k('Headset'), 'headset'] };
  function callOutput(v, p) {
    if (!v.can?.route) {
      return v.can?.speaker ? h('button', { type: 'button', class: `ib callspk${v.speaker ? ' on' : ''}`, 'aria-pressed': v.speaker ? 'true' : 'false', 'aria-label': t('Speaker'), onclick: () => void p?.speaker(!v.speaker).catch((e) => toast(plain(e))) }, icon('speaker'), t('Speaker')) : null;
    }
    const r = v.route, there = r?.available ?? [];
    if (there.length < 2) return null;
    const now = there.includes(r.current) ? r.current : there[0], others = there.filter((k) => k !== now);
    const pick = (k) => { CALL.outputs = false; void p?.route(k).catch((e) => toast(plain(e))); };
    return h('button', { type: 'button', class: `ib callout${now === 'speaker' ? ' on' : ''}`, 'aria-label': t('Audio output: {v}', { v: t(OUTPUT[now][0]) }), ...(others.length > 1 && { 'aria-expanded': CALL.outputs ? 'true' : 'false' }),
      onclick: () => { if (others.length === 1) pick(others[0]); else { CALL.outputs = !CALL.outputs; if (p) callDraw(p.view()); } } }, icon(OUTPUT[now][1]), t(OUTPUT[now][0]));
  }
  /** Camera, beside Mute: where this page has a camera (a tab, the phone app); pressed while this side sends video. */
  function callCam(v, p) {
    const vd = v.video;
    if (!vd?.can) return null;
    const on = vd.mine === 'on';
    return h('button', { type: 'button', class: `ib callcam${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false', 'aria-label': t('Camera'), onclick: () => void p?.video(!on) }, icon('camera'), t('Camera'));
  }
  /** Switch camera (front, back): while this side's camera is on and the device has two. */
  function callFlip(v, p) {
    if (v.video?.mine !== 'on' || CALL.cams < 2) return null;
    return h('button', { type: 'button', class: 'ib callflip', 'aria-label': t('Switch camera'), onclick: () => void p?.flip() }, icon('reset'), t('Switch camera'));
  }
  /** The choices, below the buttons, once the output control was opened (three or more outputs). */
  function callOutputs(v, p) {
    const r = v.route, there = r?.available ?? [];
    if (!CALL.outputs || !v.can?.route || there.length < 3) return null;
    return h('div', { class: 'calloutputs', role: 'group', 'aria-label': t('Audio output') }, there.map((k) => h('button', { type: 'button', class: `ib${r.current === k ? ' on' : ''}`, 'aria-pressed': r.current === k ? 'true' : 'false', 'aria-label': OUTPUT[k][0],
      onclick: () => { CALL.outputs = false; void p?.route(k).catch((e) => toast(plain(e))); } }, icon(OUTPUT[k][1]), t(OUTPUT[k][0]))));
  }
  /** The call screen, drawn again at every change of the Phone. */
  function callDraw(v) {
    const el = CALL.el ?? (CALL.el = h('div', { class: 'callscreen', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Call') }));
    if (!el.parentNode) document.body?.append?.(el);
    const c = v.call, p = CALL.phone, ended = (c && c.state === 'ended') || v.phase === 'failed';
    const ringing = Boolean(c && c.dir === 'in' && c.state === 'incoming');
    callTone(ringing && !v.can?.ring && !globalThis.document?.hidden);
    // The caller's ringback: the host's (can.ringback; "silent" where it cannot sound), else the page's own.
    const backing = Boolean(c && c.dir === 'out' && c.state === 'ringing'), pageBack = callBack(backing && !v.can?.ringback);
    const silent = backing && (v.can?.ringback ? c.ringback === 'silent' : !pageBack);
    // Away from the screen (callMin): this call only; a new one (a ring, another call) shows the screen again.
    if (CALL.min && CALL.minId !== (c?.id ?? null)) CALL.min = false;
    // An ended call stays 3 s (its end said), then the screen goes; Close at once.
    if (ended && CALL.endId !== (c?.id ?? 'failed')) { CALL.endId = c?.id ?? 'failed'; CALL.endAt = Date.now() + 3000; setTimeout(() => { if (CALL.phone) callDraw(CALL.phone.view()); }, 3100); }
    if (!v.live && !(ended && Date.now() < CALL.endAt) && !v.error) { el.hidden = true; put(el); callEntry(false); callBar(null); return; }
    if (!v.live && v.error && !(Date.now() < CALL.endAt)) { el.hidden = true; put(el); callEntry(false); callBar(null); return; }
    // Away: the screen hidden (its far end's audio plays on in it), the bar on top; an end there removes the bar, no screen.
    const away = CALL.min && Boolean(c);
    el.hidden = away;
    callBar(away && !ended ? v : null);
    const canAway = Boolean(c) && !ended && v.live;   // ringing too, either way (the bar then says it)
    callEntry(canAway && !away);
    CALL.canAway = canAway;
    const did = c?.did ?? CALL.to, who = did ? contactBy(did) : null, name = c?.name ?? who?.name ?? '';
    const words = who?.words_checked && who.words ? h('div', { class: 'callwords' }, h('small', null, t('Your words with them')), fourWords(who.words))
      : h('p', { class: 'warn' }, t('Words not compared: you can\'t be sure it\'s them.'));
    const head = [avatar('person', name, 'lg', did), h('h2', null, name)];
    let line = '', btns = [];
    CALL.esc = null;   // the system Back on the call screen: its Close once ended; away (callAway) while it can (ringing too); else nothing
    if (ended) {
      line = callEnded(c, v.error);
      CALL.esc = () => { CALL.endAt = 0; p?.dismiss(); callDraw(p ? p.view() : v); };
      btns = [btn(t('Close'), CALL.esc)];
      if (v.error?.check === 'mic_blocked') btns.unshift(btn(t('Open settings'), () => act(() => backend.call('POST', '/api/calls/mic-settings')), { kind: 'pri' }));
    } else if (v.phase === 'mic') { line = t('Asking for the microphone…'); btns = [btn(t('Cancel'), () => p?.hangup())]; }
    else if (v.phase === 'placing' || (c?.dir === 'out' && c.state === 'calling')) { line = t('Calling…'); btns = [btn(t('Cancel'), () => p?.hangup(), { kind: 'danger' })]; }
    else if (c?.dir === 'out' && c.state === 'ringing') { line = silent ? noSound(v) : t('Ringing…'); btns = [btn(t('Cancel'), () => p?.hangup(), { kind: 'danger' })]; }
    else if (ringing) {
      line = t('Incoming call');
      btns = [btn(t('Accept'), () => { callTone(false); void p?.accept(); }, { kind: 'pri' }), btn(t('Decline'), () => { callTone(false); void p?.decline(); }, { kind: 'danger' })];
    } else if (c?.state === 'connecting') { line = t('Connecting…'); btns = [callOutput(v, p), btn(t('Hang up'), () => p?.hangup(), { kind: 'danger' })]; }
    else if (c?.state === 'active' && v.reconnecting) { line = h('span', null, h('b', { class: 'calltime' }, mss(c.secs ?? 0)), t(' · Reconnecting…')); btns = [callOutput(v, p), btn(t('Hang up'), () => p?.hangup(), { kind: 'danger' })]; }
    else if (c?.state === 'active') {
      line = h('span', null, h('b', { class: 'calltime' }, mss(c.secs ?? 0)), v.relayed ? t(' · Via relay ') : t(' · Direct '), callBars(v.quality));
      btns = [h('button', { type: 'button', class: `ib callmute${v.muted ? ' on' : ''}`, 'aria-pressed': v.muted ? 'true' : 'false', 'aria-label': v.muted ? t('Unmute') : t('Mute'), onclick: () => p?.mute(!v.muted) }, icon('mic'), v.muted ? t('Unmute') : t('Mute')),
        callCam(v, p), callFlip(v, p),
        callOutput(v, p),
        btn(t('Hang up'), () => p?.hangup(), { kind: 'danger' })];
    }
    // Another call holds the device's audio (a GSM call taken, another app's call): this one paused, said; its sound muted here.
    const live = !ended && c && ['connecting', 'active'].includes(c.state);
    if (live && v.held) line = h('span', null, line, t(' · On hold: another call'));
    if (CALL.out) CALL.out.muted = Boolean(live && v.held);
    if (!live) CALL.outputs = false;
    // Video: the far end's full screen while it sends, this side's preview in a tile; both off: the screen as an audio call.
    const vd = live && c.state === 'active' ? v.video : null, stage = vd?.theirs === 'on' && !vd.theirsPaused && CALL.vidSt ? CALL.vid : null;
    const tile = vd?.mine === 'on' && CALL.preSt ? callTile(vd) : null, vnote = vd ? callVideoNote(vd, name) : null;
    if (stage) { el.setAttribute?.('data-video', ''); head.splice(0, 1); } else el.removeAttribute?.('data-video');
    if (vnote) line = h('span', null, line, h('span', { class: 'callnote' }, ` · ${vnote}`));
    const awayT = ringing ? t('Back') : t('Back to the chat');   // a ring minimised stays on the screen under it
    const away_ = canAway ? h('button', { type: 'button', class: 'ib callaway', 'aria-label': awayT, title: awayT, onclick: callAway }, icon('back')) : null;
    put(el, stage, away_, tile, h('div', { class: 'callbox' }, head, h('p', { class: 'callstate', 'aria-live': 'polite' }, line), ended ? null : words, h('div', { class: 'btns' }, btns), live ? callOutputs(v, p) : null, CALL.out));
  }

  // ================================================================ NOTIFICATIONS (the sender's name only, never the text)
  // A new message or a payment request raises a system notification: the Android app's (sigeloLocal.notify, its bridge), the GTK
  // app's (its bridge's notify op); a browser tab and the computer's page raise none. It says who (a contact's name, a group's
  // and its sender's, an agent's) and a count ("3 new messages", one notification per chat, updated in place; the count reset
  // when the chat opens), never the message, an amount or a purpose. Not for: what was there when the
  // page started, a chat or group muted, a quiet agent, what Settings → Notifications → "Alert me about" leaves out (people
  // only: no agent's chat, no group message an agent wrote; nobody: nothing, payment requests included), the chat on the
  // screen while the page is seen. The in-app banner follows the same rules. A tap opens that chat or the request (openTag).
  // ---- The page in a browser tab (design/platforms.md D0): no Android or GTK bridge, so the browser's own Notification, once
  // allowed from Settings → Notifications, and only while the tab is hidden (seen: the in-app banner); a click focuses the
  // tab and opens that chat. The bridge's apps never take this path (no double notification). No sound: the page has none.
  const WEB_NOTE = typeof LOCAL?.notify !== 'function' && !PROFILE_SHELL && !SHELL && typeof globalThis.Notification === 'function' ? globalThis.Notification : null;
  const webNotes = new Map();
  function webNotify(o) {
    webNotes.get(o.tag)?.close?.(); webNotes.delete(o.tag);
    if (o.cancel || !globalThis.document?.hidden || WEB_NOTE.permission !== 'granted') return;
    const n = new WEB_NOTE(o.title, { body: o.text, tag: o.tag });
    n.onclick = () => { try { globalThis.focus?.(); } catch {} n.close?.(); webNotes.delete(o.tag); void openTag(o.tag); };
    webNotes.set(o.tag, n);
  }
  /** Settings → Notifications in a tab: this browser's permission, asked at the tap (never at a start). */
  function webNotifyRow() {
    if (!WEB_NOTE) return null;
    const p = WEB_NOTE.permission;
    const sub = p === 'granted' ? t('On: a notification when a message comes while this tab is in the background.') : p === 'denied' ? t('Blocked in this browser: allow notifications in its site settings for this page.') : t('Tap to allow: a notification when a message comes while this tab is in the background.');
    return [sec(t('This browser')), list(row({ compact: true, title: t('Notifications in this browser'), sub, subCls: 'wrap', attrs: { 'data-web-notify': p },
      onclick: p === 'default' ? () => void Promise.resolve(WEB_NOTE.requestPermission?.()).catch(() => null).then(refresh) : undefined }))];
  }
  /** The tab's title in a browser: the Chats tab's count first, "(3) Sigelo …", so a tab in the background shows it. */
  function tabTitle() {
    if (!WEB_NOTE && (typeof LOCAL?.notify === 'function' || PROFILE_SHELL || SHELL)) return;
    const d = globalThis.document;
    if (!d) return;
    const n = chatsUnread(), base = String(d.title ?? '').replace(/^\(\d+\+?\) /, '') || t('Sigelo');
    d.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${base}` : base;
  }
  const NOTIFY = typeof LOCAL?.notify === 'function' ? (o) => LOCAL.notify(o) : PROFILE_SHELL ? (o) => shellAsk(PROFILE_SHELL)('notify', o) : WEB_NOTE ? webNotify : null;
  const N = { seen: null, asked: false, denied: null, alerts: null, alertsAt: 0, ring: null, ringAlone: false, pays: new Set(), keeperAt: 0, count: new Map(), offSaid: false, openAfter: null, newestBy: 0 };
  const NEWEST = 'newest', NEWEST_MS = 15000;
  const ALERT_WORD = { all: t.k('Everyone'), people: t.k('People only'), none: t.k('Nobody') };
  /** "Alert me about" (GET /api/settings alerts; an older page's notify: false → none). Read at most once a minute by the poll. */
  async function alertsNow() {
    N.alertsAt = Date.now();
    try { const x = await backend.call('GET', '/api/settings'); N.alerts = ALERT_WORD[x.alerts] ? x.alerts : x.notify === false ? 'none' : 'all';
      // "Ring this device for calls": this device's own (a host without calls, or an older one: no switch).
      N.ring = typeof x.ring_calls === 'boolean' ? x.ring_calls : null; N.ringAlone = x.ring_alone === true; } catch {}
  }
  const alertFor = (agent) => N.alerts !== 'none' && !(agent && N.alerts === 'people');
  const TAG = /^(chat|group|pay):[A-Za-z0-9:._-]{1,200}$/;
  const tagOfChat = (did) => `chat:${did}`, tagOfGroup = (gid) => `group:${gid}`;
  const clip = (tx) => [...String(tx ?? '')].slice(0, 100).join('');
  /** One notification (name only), or its removal. Refused for want of the permission: said once a session (notifyOff); a bad tag stays quiet. */
  function notifyOut(o) { if (!NOTIFY || !TAG.test(o.tag)) return; try { void Promise.resolve(NOTIFY(o)).catch((e) => { if (e?.check === 'notify_permission') notifyOff(); }); } catch {} }
  /** Notifications switched off for the app in the system (a refusal, or off in its settings): the card back with where to switch them on; once a session. */
  function notifyOff() {
    if (N.offSaid || N.denied || typeof LOCAL?.notify !== 'function') return;
    N.offSaid = true; N.denied = 'off';
    void refresh();
  }
  const onScreen = (view, arg) => !globalThis.document?.hidden && S.view === view && top()?.arg === arg && !L.locked;
  // The banner's moment: the page seen and open, another screen than that chat (or the chat list scrolled away from its top).
  const bannerHere = (view, arg) => !globalThis.document?.hidden && !L.locked && !(S.view === view && top()?.arg === arg) && !(S.view === 'chats' && Number(window.scrollY ?? 0) <= 80);
  const countLine = (n) => (n > 1 ? t.n(n, '{n} new message', '{n} new messages') : t('New message'));
  /** One notification per chat, updated in place: the count it says (the chat's unread where the page has one, else one more than said last; reset when the chat opens). */
  const noteCount = (tag, unread) => { const n = unread > 0 ? unread : (N.count.get(tag) ?? 0) + 1; N.count.set(tag, n); return n; };
  /**
   * After each poll: what is new since the last, raised (a system notification where there is one; the in-app banner on
   * any page). The first look at the state only learns what is there.
   */
  async function notifyNew() {
    if (!S.snap) return;
    if (Date.now() - N.alertsAt > 60000) await alertsNow();
    const first = N.seen === null, seen = N.seen ?? new Map(), out = [];
    let shown = null;
    for (const c of allContacts()) {
      const l = c.last, at = l?.dir === 'in' ? l.at ?? 0 : 0, was = seen.get(c.did) ?? 0;
      // A call's line (Calls): only a missed one is told, as "Missed call"; a call taken or made here was seen.
      if (at > was) {
        seen.set(c.did, at);
        if (first || muted(c) || c.tier === 'quiet' || (l.call && l.call !== 'missed') || !alertFor(kindOf(c) === 'agent')) continue;
        const tag = tagOfChat(c.did), o = { tag, title: clip(c.name), text: l.call ? t('Missed call') : countLine(noteCount(tag, unreadOf(c))) };
        if (!onScreen('chat', c.did)) out.push(o);
        if (bannerHere('chat', c.did)) shown = o;
      }
    }
    // Stories (off by default): a contact's new post, once, when Settings → Notifications → Stories is on.
    for (const c of allContacts()) {
      const k = `story:${c.did}`, was = seen.get(k) === true;
      seen.set(k, c.story_new === true);
      if (first || was || c.story_new !== true || !storiesNotify() || muted(c)) continue;
      const o = { tag: `${tagOfChat(c.did)}:story`, title: clip(c.name), text: t('New story') };
      if (!(S.view === 'profile' && top()?.arg?.did === c.did && !globalThis.document?.hidden)) out.push(o);
    }
    for (const g of (S.groups?.groups ?? []).filter(liveGroup)) {
      const l = g.last, at = l && !l.mine ? l.at ?? 0 : 0, was = seen.get(g.gid) ?? 0;
      // A home group's admin: someone asks to join (the count, by the group's name), as a message would.
      if (isHomeG(g) && adminOf(g)) {
        const k = `rq:${g.gid}`, had = seen.get(k) ?? 0;
        seen.set(k, g.requests);
        if (!first && g.requests > had && !muted(g) && N.alerts !== 'none') {
          const o = { tag: tagOfGroup(g.gid), title: clip(g.name), text: t.n(g.requests, '1 request to join', '{n} requests to join') };
          if (!onScreen('group-requests', g.gid)) out.push(o);
          if (bannerHere('group-requests', g.gid)) shown = o;
        }
      }
      if (at > was) {
        seen.set(g.gid, at);
        if (first || muted(g) || (isHomeG(g) && g.status !== 'member') || !alertFor(agentM(l))) continue;
        const tag = tagOfGroup(g.gid), n = noteCount(tag, g.unread);
        const o = { tag, title: clip(g.name), text: n === 1 && l.name ? clip(t('New message from {name}', { name: l.name })) : countLine(n) };
        if (!onScreen('group', g.gid)) out.push(o);
        if (bannerHere('group', g.gid)) shown = o;
      }
    }
    N.seen = seen;
    if (shown) banner(shown.tag, shown.title, shown.text);
    if (!NOTIFY) return;
    // Payment requests: the keeper's, where this page reads one (the computer's page, a phone connected to it).
    if (S.keeper?.state !== 'elsewhere' && Date.now() - N.keeperAt > 30000) { N.keeperAt = Date.now(); await keeperNow().catch(() => null); }
    for (const r of keeperHere()?.requests ?? []) {
      const tag = `pay:${r.keeper}:${r.nonce}`;
      if (N.pays.has(tag)) continue;
      N.pays.add(tag);
      const w = S.workers?.workers?.find((x) => x.worker === r.worker);
      if (!first && !onScreen('approve', undefined) && N.alerts !== 'none') out.push({ tag, title: clip(w?.name ?? r.agent ?? t('Your agent')), text: t('Asks you to approve a payment') });
    }
    for (const o of out) notifyOut(o);
  }
  /** A notification tapped (the Android app: sigeloLocal.onOpen; the GTK app: globalThis.sigeloOpen): its chat or its request.
   *  A start by the tap: its tag comes before the first state (no contacts yet), kept until poll has one (N.openAfter). */
  async function openTag(tag) {
    const m = TAG.exec(String(tag ?? ''));
    if (!m) return;
    const rest = tag.slice(m[1].length + 1);
    if (L.locked) return;
    if (!S.snap) { N.openAfter = tag; return; }
    if (m[1] === 'chat' && rest === NEWEST) { await openNewest(tag); return; }
    // A new story's notification (Settings → Notifications → Stories): chat:<did>:story opens their profile.
    if (m[1] === 'chat' && rest.endsWith(':story') && contactBy(rest.slice(0, -6))) { await toHome(); await go('profile', { did: rest.slice(0, -6) }); return; }
    if (m[1] === 'chat' && contactBy(rest)) { await toHome(); await go('chat', rest); }
    else if (m[1] === 'group') { await toHome(); await go('group', rest); }
    else if (m[1] === 'pay') { const i = rest.lastIndexOf(':'); await go('approve', { keeper: rest.slice(0, i), nonce: rest.slice(i + 1) }); }
  }
  /** "New activity" (the Android app's push wake, UnifiedPush.newActivity: the wake says not whose, by design) tapped,
   *  chat:newest: the chat or group with the newest unread message (one whose count shows: not Off, not a quiet agent).
   *  None yet (a start by the tap: the relay's mail may come after the first state): Chats, and the first such chat
   *  within NEWEST_MS while Chats stays on the screen. */
  async function openNewest(tag) {
    let best = null, at = -Infinity;
    const see = (tx, x, n) => { if (n > 0 && notifLevel(x) !== 'off' && (x.last?.at ?? 0) > at) { at = x.last?.at ?? 0; best = tx; } };
    for (const c of allContacts()) if (contactBy(c.did)) see(tagOfChat(c.did), c, unreadOf(c));
    for (const g of ((await groupsNow())?.groups ?? []).filter(liveGroup)) see(tagOfGroup(g.gid), g, g.unread);
    if (best) { N.newestBy = 0; await openTag(best); return; }
    if (!N.newestBy) { N.newestBy = Date.now() + NEWEST_MS; await toHome(); }
    if (Date.now() < N.newestBy && S.stack.length === 1 && S.stack[0].view === 'chats') N.openAfter = tag;
    else N.newestBy = 0;
  }
  /** home(), then once its history traversal (history.go: asynchronous, later than a timer of 0) has landed: a screen
   *  pushed before it lands is taken back by its popstate (the tap on a notification opened Chats, not the chat). */
  function toHome() {
    const n = S.stack.length - 1;
    if (!((n > 0 || extra(H.state) > 0) && ours() && H.state.d === n)) { home(); return Promise.resolve(); }
    return new Promise((y) => {
      let tx = null;
      const done = () => { clearTimeout(tx); globalThis.removeEventListener?.('popstate', done); y(); };
      globalThis.addEventListener?.('popstate', done);
      tx = setTimeout(done, 1500);
      home();
    });
  }
  LOCAL?.onOpen?.((tag) => { void openTag(tag); });
  if (PROFILE_SHELL) globalThis.sigeloOpen = (tag) => { void openTag(tag); };
  /** Android 13 and later ask the permission to notify: once, while the app is on the screen, when Notifications are on. */
  // Asked at the human's tap only (the card, the Notifications switch), never at a start. Refused: a line, and the next tap
  // asks Android again; once Android asks no more (blocked), the tap opens sigelo's settings page instead. A notification refused for want of it (off in Android) brings the card back, with where to switch them on: once a session.
  async function notifyAsk() {
    if (typeof LOCAL?.notify !== 'function' || globalThis.document?.hidden) return null;
    prefs.set('notify-asked', '1');
    let r = null;
    try { r = await LOCAL.notify({ ask: true }); } catch {}
    N.denied = r && !r.granted ? (r.blocked ? 'blocked' : 'refused') : null;
    if (N.denied === 'blocked' && typeof LOCAL?.openSettings === 'function') { toast(t('Switch on Notifications for Sigelo, then come back')); void LOCAL.openSettings().catch(() => {}); }
    else if (N.denied === 'refused') toast(t('Notifications not allowed. Tap again to allow them.'));
    void refresh();
    return r;
  }
  /** The ask's moment: the first chat with a message, on a phone that shows notifications, until answered or dismissed. */
  function notifyCard() {
    if (typeof LOCAL?.notify !== 'function' || N.alerts === 'none' || prefs.get('notify-asked') === '1' && !N.denied) return null;
    if (![...(S.snap?.groups?.mine ?? []), ...(S.snap?.groups?.contacts ?? [])].some((c) => c.last)) return null;
    const why = N.denied === 'blocked' ? t('Notifications are off for Sigelo in Android. Tap to open its settings and switch them on.')
      : N.denied === 'refused' ? t('Notifications were not allowed. Tap to ask again.')
      : N.denied === 'off' ? t('Notifications are off for Sigelo: messages come without one. Allow them here, or in Android\'s Settings → Apps → Sigelo → Notifications.') : t('Get a notification when a message comes while Sigelo is closed: the sender\'s name only, never the text.');
    return h('div', { class: 'card', 'data-notify-ask': N.denied ?? 'first' }, row({ title: t('Notifications'), sub: why, subCls: 'wrap',
      end: [tbtn(N.denied === 'blocked' ? t('Open settings') : t('Allow'), () => void notifyAsk()), N.denied && N.denied !== 'off' ? null : tbtn(t('Not now'), () => { prefs.set('notify-asked', '1'); N.denied = null; void refresh(); })] }));
  }

  // ================================================================ SHARE INTO SIGELO (the Android app, 0.1.20: another app's share)
  // A text, a link, a photo or a file shared from another app (sigeloLocal.shared: the shell's ACTION_SEND; after the lock and the
  // profile, as any start): "Share to…" shows it (the text, or the file's name and size) above the chats (contacts and live groups,
  // as the Chats tab, with a filter); a tap sends a text there (POST /api/send or /api/groups/send) and opens that chat; a file opens
  // that chat with the compose screen over it, then goes as a picked one does (a picture with its preview; the same size rules). Cancel,
  // Back or any other screen drops it. One at a time: a second replaces the first, on this screen too. GTK: later (plan-2026-11).
  const SH = { cur: null }, STILL_MS = 5000;
  /** The share dropped here and in the shell (a file already taken is a doc of this profile: nothing held there). */
  function dropShare(s = SH.cur) {
    if (!s || SH.cur !== s) return;
    SH.cur = null;
    if (!s.taken) void Promise.resolve(LOCAL?.shared?.drop?.()).catch(() => {});
  }
  /** The share to one chat ({to} or {group}): taken from the shell (a file: a doc); a text sent, then that chat; a file: that chat
   *  and the compose screen. A refusal stays on the screen. */
  async function shareSend(target, who) {
    const s = SH.cur;
    if (!s || s.busy) return;
    s.busy = true; S.note = null;
    try {
      if (!s.taken) { Object.assign(s, await LOCAL.shared.take()); s.taken = true; }
      if (typeof s.text === 'string') {
        await backend.call('POST', target.group ? '/api/groups/send' : '/api/send', target.group ? { group: target.group, text: s.text } : { to: target.to, text: s.text });
        S.msgsSeq = -1; S.groups = null;
      }
      if (SH.cur === s) SH.cur = null;
      await swap(target.group ? 'group' : 'chat', target.group ?? target.to);
      // A file: the compose screen over that chat (a caption, more files), as a pick in it.
      if (typeof s.text !== 'string') await composeOpen(target, who, [s], /^image\/(jpeg|png|webp)$/i.test(s.type ?? ''));
    } catch (e) { S.note = e; } finally { s.busy = false; if (SH.cur === s) void refresh(); }
  }
  /** The chats a share (or a forward) can go to, newest first, as the Chats tab lists them; filtered by name. → [{ id, name,
   *  target: {to} | {group, home}, start, sub }] */
  function chatTargets(filter) {
    const f = filter.trim().toLowerCase(), items = [];
    for (const c of allContacts()) items.push({ id: c.did, at: c.last?.at ?? 0, name: c.name, target: { to: c.did }, start: () => avatar(kindOf(c), c.name, null, c.did), sub: () => contactLine(c) });
    for (const g of (S.groups?.groups ?? []).filter((x) => liveGroup(x) && x.status !== 'pending')) {
      items.push({ id: g.gid, at: g.last?.at ?? 0, name: g.name, target: { group: g.gid, home: isHomeG(g) }, start: () => avatar('group', g.name, null, g.gid),
        sub: () => [h('span', { class: 'kind' }, isTeam(g) ? t('Team') : t('Group')), t(' · {length} members', { length: g.members.length })] });
    }
    return items.filter((x) => !f || String(x.name).toLowerCase().includes(f)).sort((a, b) => b.at - a.at || String(a.name).localeCompare(String(b.name)));
  }
  const shareRows = (filter) => chatTargets(filter).map((x) => row({ start: x.start(), title: x.name, sub: x.sub(), attrs: { 'data-share': x.id },
    onclick: () => shareSend(x.target.group ? { group: x.target.group } : x.target, x.name) }));
  screen('share-to', {}, () => {
    let timed = false;
    const opened = Date.now(), mine = SH.cur, pre = h('div', { class: 'pad' }), say = h('div', { class: 'pad' }), lst = h('div');
    const q = input({ type: 'search', placeholder: t('Filter'), 'aria-label': t('Filter chats') });
    const draw = () => { const r = shareRows(q.value); put(lst, r.length ? h('div', { class: 'list' }, r) : h('p', { class: 'pad muted' }, q.value.trim() ? t('No chat by that name.') : t('No chats yet: pair with someone first.'))); };
    q.addEventListener('input', draw);
    mount(page({ title: t('Share to…'), close: true, onBack: () => { dropShare(mine); back(); }, body: [pre, h('div', { class: 'pad' }, q), say, lst],
      foot: mine ? btn(t('Cancel'), () => { dropShare(mine); back(); }) : null }));
    // Left by any way but a send (Back, a tab, a notification's chat): dropped. A second share replacing it is not dropped.
    S.leave = () => dropShare(mine);
    return async () => {
      if (!mine || SH.cur !== mine) { q.hidden = true; put(pre, empty(t('Nothing to share'), t('Share a text, a link, a photo or a file from another app, then choose Sigelo.'))); put(lst); return; }
      const text = typeof mine.text === 'string';
      put(pre, h('div', { class: 'card', 'data-share-preview': text ? 'text' : 'file' }, text
        ? h('p', { class: 'wrap' }, mine.text.length > 280 ? `${mine.text.slice(0, 280)}…` : mine.text)
        : row({ title: mine.name, sub: `${mbOf(mine.size)}${mine.type ? ` · ${mine.type}` : ''}` })));
      // A refusal (busy: another page of this app holds this profile) as the one card, with Cancel; what was shared waits.
      const cancel = () => { dropShare(mine); back(); }, waits = text ? t('The text waits here.') : /^image\//i.test(mine.type ?? '') ? t('The photo waits here.') : t('The file waits here.');
      put(say, S.note ? inlineError(S.note, { cancel, waits }) : null);
      // Not readable (another window holds this identity, busy; the page did not start): why, never "Loading…" for good;
      // waiting for the page more than 5 s: "Still connecting…" (Cancel is under it).
      if (!S.snap) {
        if (!S.fatal && !timed && Date.now() - opened < STILL_MS) { timed = true; setTimeout(() => { timed = false; if (SH.cur === mine && !S.snap) void refresh(); }, STILL_MS + 50 - (Date.now() - opened)); }
        put(lst, S.fatal ? h('div', { class: 'pad' }, inlineError(S.fatal, { cancel, waits })) : h('p', { class: 'pad muted', role: 'status', 'data-connecting': '' }, Date.now() - opened < STILL_MS ? t('Connecting…') : t('Still connecting…')));
        return;
      }
      // The chats from this page's own state at once, no relay waited for; the groups' list read (local too), then drawn again.
      draw();
      const had = S.groups;
      await groupsNow();
      if (S.groups !== had && SH.cur === mine) draw();
    };
  });
  LOCAL?.shared?.on?.((x) => {
    if (x?.error) { toast(plain(x.error)); return; }
    const s = { ...x };
    SH.cur = s;
    // The page's own lock first (the words password, a tab's); the Android screen lock hides the whole page meanwhile.
    const show = () => { if (SH.cur !== s) return; if (L.locked) { setTimeout(show, 500); return; } void (S.view === 'share-to' ? swap('share-to') : go('share-to')); };
    show();
  });

  // ================================================================ SAVE TO GALLERY (a message's sheet, the photo viewer)
  // The chat keeps its own copy of what was sent and received, private to the app; nothing reaches the gallery or Downloads
  // but by this tap. A photo or a video, sent or received: Save to gallery (the Android app: Pictures or Movies through the
  // shell; elsewhere the download); another file: Save to Downloads. Its bytes: GET /api/files/data?n= (any=1: one received
  // into Downloads read back from there). Rows of their own, beside the sheet's others.
  const MEDIA_NAME = /\.(jpe?g|png|webp|gif|heic|heif|mp4|webm|mkv|mov|3gp)$/i;
  /** Does this message carry a file whose bytes this device holds (mine: the chat's copy; theirs: received)? A group of
   *  contacts' message (gid, mid): mine, its copy kept (GET /api/files/data?group=&mid=). */
  const savable = (m) => !remoteHere() && Boolean(m?.photo || m?.file)
    && (Number.isSafeInteger(m.n) ? m.dir === 'in' || m.kept === true : typeof m.gid === 'string' && typeof m.mid === 'string' && m.kept === true);
  /** The sheet's row: Save to gallery (a photo, a video) or Save to Downloads (another file); none when its bytes are not here. */
  function galleryRows(m, after) {
    if (!savable(m)) return [];
    const media = Boolean(m.photo) || MEDIA_NAME.test(m.file?.name ?? '');
    return [row({ compact: true, start: icon('image'), title: media ? t('Save to gallery') : saveLabel(), onclick: after(() => saveCopy(m, media)) })];
  }
  /** Its bytes out of the app, where the operator asked: the gallery, Downloads, or the download. */
  function saveCopy(m, media) { return saveBytes(Number.isSafeInteger(m.n) ? `n=${m.n}&any=1` : `group=${encodeURIComponent(m.gid)}&mid=${m.mid}`, media); }
  /** The bytes GET /api/files/data?<q> reads, out of the app: the gallery (media), Downloads, or the download. */
  async function saveBytes(q, media) {
    try {
      const x = await backend.call('GET', `/api/files/data?${q}`), bytes = unb64(x.data);
      const r = media && typeof LOCAL?.saveGallery === 'function' ? await LOCAL.saveGallery(x.name, bytes)
        : typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(x.name, bytes) : { name: download(x.name, bytes), where: 'download' };
      toast(r.where === 'gallery' ? t('Saved to your gallery: {name}', { name: r.name }) : r.where === 'Downloads' ? t('Saved in Downloads/{name}', { name: r.name }) : t('Downloaded {name}', { name: r.name }));
    } catch (e) { toast(plain(e)); }
  }

  // ================================================================ FORWARD AND SHARE (a message's sheet)
  // Forward: a message's text, or its file, to other chats, picked from the list "Share to…" shows (contacts and live groups,
  // a filter), several at once. Each gets it as a new message of mine marked Forwarded (UI-API.md "Forwards"; never who wrote
  // it): a text by POST /api/send or /api/groups/send {fwd: true}; a file's bytes (the ones this page holds, else read again)
  // into a home group's log in chunks (POST /api/groups/file {fwd: true}), to a contact or a group of contacts written as a
  // recording is (voice-part), then POST /api/transfers/send {rec, name, fwd: true}. A chat that refuses (a group's posting
  // rules, say) says why under the list, the others go; Send again tries the refused ones only.
  // Share…: out of the app. The Android app's share sheet (sigeloLocal.shareOut), else the page's (navigator.share; a file
  // when canShare takes it), else Copy for a text and the download for a file.
  const FW = { cur: null };
  /** What a message carries: { text?, file?: { name, size, read() → { name, blob } } }, its file's bytes read at most once. */
  function carried(text, file) {
    const tx = typeof text === 'string' && text.trim() !== '' ? text : null;
    if (!tx && !file) return null;
    let got = null;
    return { ...(tx && { text: tx }), ...(file && { file: { name: file.name, size: file.size, read: () => (got ??= file.read().catch((e) => { got = null; throw e; })) } }) };
  }
  /** The two rows of a message's sheet: Forward and Share…, for what it carries (x from carried). */
  function fwdRows(x, after) {
    if (!x) return [];
    return [row({ compact: true, start: icon('send'), title: t('Forward'), onclick: after(() => { FW.cur = x; return go('forward'); }) }),
      row({ compact: true, start: icon('ext'), title: t('Share…'), onclick: after(() => shareOut(x)) })];
  }
  const fwdTag = () => h('span', { class: 'fwd' }, t('Forwarded'));
  /** A file's bytes → { name, bytes, type }. */
  async function bytesOf(f) {
    const x = await f.read(), bytes = new Uint8Array(await x.blob.arrayBuffer());
    return { name: x.name ?? f.name, bytes, type: x.blob.type || ftype(x.name ?? f.name) };
  }
  /** One chat: what x carries sent there, marked forwarded. Throws the refusal. */
  async function forwardTo(tx, x) {
    if (x.file) {
      const f = await bytesOf(x.file);
      if (tx.group && tx.home) {
        if (f.bytes.length > HOME_FILE_MAX) throw { message: t('Up to 8 MiB in a group. {name} is {size}.', { name: f.name, size: kb(f.bytes.length) }) };
        const upload = randHex(8);
        for (let off = 0; off < f.bytes.length; off += UP_CHUNK) {
          await backend.call('POST', '/api/groups/file', { group: tx.group, upload, name: f.name, type: f.type, size: f.bytes.length, offset: off, data: b64(f.bytes.subarray(off, off + UP_CHUNK)),
            ...(off === 0 && { fwd: true, ...(x.text && { text: x.text }) }) });
        }
        return;
      }
      // No transfers on this page, or none that writes a file it did not pick (an older one): said so.
      const none = { check: 'transfer_fwd', message: t('no transfers here') };
      if (!S.snap?.transfers) throw none;
      const rec = randHex(16);
      try {
        for (let off = 0; off < f.bytes.length; off += VOICE_PART) await backend.call('POST', '/api/transfers/voice-part', { rec, offset: off, data: b64(f.bytes.subarray(off, off + VOICE_PART)) });
      } catch (e) { throw e?.check === 'route' ? none : e; }
      await transferCall('/api/transfers/send', { ...(tx.group ? { group: tx.group } : { to: tx.to }), rec, name: f.name, fwd: true });
      if (!x.text) return;
    }
    await backend.call('POST', tx.group ? '/api/groups/send' : '/api/send', { ...(tx.group ? { group: tx.group } : { to: tx.to }), text: x.text, fwd: true });
  }
  // ================================================================ THE READER (a Markdown, HTML or text file, in the app)
  // The operator: "the app should have a native md reader (maybe HTML also): on Android, when I receive a md file, there
  // are few apps to open it with". A file whose bytes this device holds (a chat's, Files', a deleted chat's) and whose
  // name or type says Markdown (.md, .markdown), HTML (.html, .htm) or text (.txt, .log, .json, .csv, up to RD_MAX) opens
  // full screen here, not in the system's chooser: the file's name on top, Back closes it (its own history entry, as
  // Select text), More holds Open with… (the way a tap went before), Save to Downloads and Copy text; Markdown has Raw.
  // Its bytes are read once (GET /api/files/data, as Save reads them), decoded as UTF-8 (a BOM dropped); past RD_MAX the
  // first RD_MAX show, said so. Nothing in a file is ever handed to the browser's HTML parser: Markdown is the messages'
  // renderer grown for a document (headings, tables, quotes, rules, pictures carried in the file as data: only), HTML an
  // allowlist rebuilt element by element (htmlDoc): no script, handler, form, frame, style or remote resource survives,
  // so a received page cannot run or phone home. A link (http, https) opens in the system's browser once asked (docLink).
  const RD_MAX = 2 * 2 ** 20;
  const RD = { cur: null };
  const READ_EXT = { md: 'md', markdown: 'md', html: 'html', htm: 'html', txt: 'text', log: 'text', json: 'text', csv: 'text' };
  /** The reader's kind for a file: 'md', 'html', 'text' (up to RD_MAX), 'video' (the player, up to SAVE_MAX), else null (the system's way). */
  function readKind(name, type, size) {
    const tx = String(type ?? '').split(';')[0].trim().toLowerCase();
    // A video (VIDEO_TYPES, or its type says so) plays in the app's player, its bytes read whole: up to SAVE_MAX.
    if (videoType(name) || /^video\//.test(tx)) return Number(size) > SAVE_MAX ? null : 'video';
    const k = tx === 'text/markdown' ? 'md' : tx === 'text/html' ? 'html' : READ_EXT[/\.([a-z0-9]+)$/i.exec(String(name ?? ''))?.[1]?.toLowerCase() ?? ''] ?? null;
    return k === 'text' && Number(size) > RD_MAX ? null : k;
  }
  /** o: { name, size, type?, read() → { name, blob | bytes }, openWith() | null }: the reader on top. */
  function readerOpen(o) {
    if (readKind(o.name, o.type, 0) === 'video') return playerOpen(o);
    RD.cur = { name: o.name, size: o.size, kind: readKind(o.name, o.type, 0) ?? 'text', read: o.read, openWith: o.openWith ?? null, phase: 'loading', raw: false, urls: [] };
    return go('reader');
  }
  /** Bytes → { text, cut }: UTF-8 (UTF-16 with its BOM), a BOM dropped, cut at RD_MAX on a character's start. */
  async function readerText(bytes) {
    let b = bytes, cut = false;
    if (b.length > RD_MAX) { let k = RD_MAX; while (k > 0 && (b[k] & 0xc0) === 0x80) k--; b = b.subarray(0, k); cut = true; }
    const TD = globalThis.TextDecoder, le = b[0] === 0xff && b[1] === 0xfe, be = b[0] === 0xfe && b[1] === 0xff;
    let tx;
    if (TD && (le || be)) tx = new TD(le ? 'utf-16le' : 'utf-16be').decode(b.subarray(2));
    else {
      if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
      tx = TD ? new TD('utf-8', { ignoreBOM: true }).decode(b) : await new Blob([b]).text();
    }
    return { text: tx.replace(/^﻿/, '').replace(/\r\n?/g, '\n'), cut };
  }
  /** A file's bytes out of the app, as Save to Downloads puts them: the shell's Downloads, else the download. */
  async function saveOut(name, bytes) {
    try {
      const r = typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(name, bytes) : { name: download(name, bytes), where: 'download' };
      toast(r.where === 'Downloads' ? t('Saved in Downloads/{name}', { name: r.name }) : t('Downloaded {name}', { name: r.name }));
    } catch (e) { toast(plain(e)); }
  }
  /** A document's link: its label shown, the address asked about before it opens in the system's browser. */
  function docLink(u, label) {
    return h('a', { class: 'link', href: u, rel: 'noopener noreferrer', onclick: (ev) => { ev.preventDefault?.(); ev.stopPropagation?.(); linkAsk(u); } }, label);
  }
  /** [label](url): a link when url is http(s), else the label alone (a page's own anchor, a relative path). */
  function docHref(label, u, mk) {
    let ok = false;
    try { ok = ['https:', 'http:'].includes(new URL(u).protocol); } catch {}
    return ok ? mk(u, label) : label;
  }
  /** Open this link?: the whole address, Open link (a real link: a tap is what sends it to the browser) or Cancel. */
  function linkAsk(u) {
    sheet({ title: t('Open this link?'), lead: t('It opens in your browser, outside Sigelo.'), body: [h('div', { class: 'pad stack' },
      h('p', { class: 'mono', 'data-link-ask': '' }, u),
      h('a', { class: 'btn pri', href: u, target: '_blank', rel: 'noopener noreferrer', onclick: () => { void closeSheet(); } }, icon('ext'), t('Open link')),
      btn(t('Copy link'), () => { const p = toClipboard(u); return closeSheet().then(async () => { if (await p) toast(t('Copied')); else await selectText(u); }); }), btn(t('Cancel'), () => closeSheet()))] });
  }
  // A picture in a Markdown file: only one the file carries (data:image/png|jpeg|gif|webp;base64), shown by an object URL
  // (the page's CSP: img-src 'self' blob:); any other (an address: a fetch that would tell the sender it was read) its words.
  const DATA_IMG = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/;
  function docImg(alt, src, d) {
    const m = DATA_IMG.exec(src);
    if (m && typeof URL?.createObjectURL === 'function') {
      try {
        const url = URL.createObjectURL(new Blob([unb64(m[2].replace(/\s+/g, ''))], { type: m[1] }));
        d.urls.push(url);
        return h('img', { class: 'docimg', src: url, alt });
      } catch {}
    }
    return h('span', { class: 'noimg' }, alt ? t('[picture: {alt}]', { alt }) : t('[picture]'));
  }
  const DIMG = /!\[([^\]\n]*)\]\(([^)\s]+)\)/g;
  /** A line's inline Markdown in a document: pictures first, then the messages' own (code, bold, italic, links). */
  function docInline(s, d) {
    const out = [], mk = docLink;
    let at = 0;
    for (const m of s.matchAll(DIMG)) {
      if (m.index > at) out.push(...inlineMd(s.slice(at, m.index), mk));
      out.push(docImg(m[1], m[2], d));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(...inlineMd(s.slice(at), mk));
    return out;
  }
  // A document's blocks (the messages' fences and lists, and): # to ###### headings (h2–h4 under the screen's h1), > quotes,
  // pipe tables (| a | b | with a |---| line), --- rules, paragraphs (a blank line between; a line break inside one wraps).
  const DHEAD = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/, DITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/, DRULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const DQUOTE = /^ {0,3}> ?(.*)$/, DSEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  // A table row's cells: split at each | but an escaped \| (no lookbehind: older WebKitGTK pages would not parse it).
  function cells(l) {
    let tx = l.trim(), c = '';
    if (tx.startsWith('|')) tx = tx.slice(1);
    if (tx.endsWith('|') && !tx.endsWith('\\|')) tx = tx.slice(0, -1);
    const out = [];
    for (let i = 0; i < tx.length; i++) {
      if (tx[i] === '\\' && tx[i + 1] === '|') { c += '|'; i++; } else if (tx[i] === '|') { out.push(c.trim()); c = ''; } else c += tx[i];
    }
    out.push(c.trim());
    return out;
  }
  function mdDoc(tx, d, depth = 0) {
    const lines = String(tx ?? '').split('\n'), out = [];
    let para = [];
    const flush = () => { if (para.length) out.push(h('p', null, docInline(para.join('\n'), d))); para = []; };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const f = FENCE.exec(l);
      if (f) {
        const body = [];
        let j = i + 1;
        const ends = (x) => (FENCE_END.exec(x)?.[1].length ?? 0) >= f[1].length;
        while (j < lines.length && !ends(lines[j])) body.push(lines[j++]);
        flush(); out.push(codeBlock(body.join('\n'), f[2])); i = j;
        continue;
      }
      if (!l.trim()) { flush(); continue; }
      const hd = DHEAD.exec(l);
      if (hd) { flush(); const n = hd[1].length; out.push(h(n === 1 ? 'h2' : n === 2 ? 'h3' : 'h4', null, docInline(hd[2], d))); continue; }
      if (DRULE.test(l)) { flush(); out.push(h('hr')); continue; }
      if (DQUOTE.test(l) && depth < 8) {
        const q = [];
        let j = i;
        for (let m; j < lines.length && (m = DQUOTE.exec(lines[j])); j++) q.push(m[1]);
        flush(); out.push(h('blockquote', null, mdDoc(q.join('\n'), d, depth + 1))); i = j - 1;
        continue;
      }
      if (l.includes('|') && i + 1 < lines.length && DSEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const head = cells(l), align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : null)), rows = [];
        let j = i + 2;
        for (; j < lines.length && lines[j].trim() && lines[j].includes('|'); j++) rows.push(cells(lines[j]));
        const cell = (tag, c, k) => { const e = h(tag, null, docInline(c, d)); if (align[k]) e.style.textAlign = align[k]; return e; };
        flush();
        out.push(h('div', { class: 'tablewrap' }, h('table', null, h('thead', null, h('tr', null, head.map((c, k) => cell('th', c, k)))),
          rows.length ? h('tbody', null, rows.map((r) => h('tr', null, head.map((_, k) => cell('td', r[k] ?? '', k))))) : null)));
        i = j - 1;
        continue;
      }
      const it = DITEM.exec(l);
      if (it) {
        const ol = !it[2], items = [];
        let j = i;
        for (let m; j < lines.length && (m = DITEM.exec(lines[j])) && !m[2] === ol; j++) {
          const li = h('li', null, docInline(m[4].replace(/^\[[ xX]\]\s+/, (x) => (/x/i.test(x) ? '☑ ' : '☐ ')), d));
          if (m[1].length >= 2) li.className = `dep${Math.min(3, Math.floor(m[1].length / 2))}`;
          items.push(li);
        }
        flush(); out.push(h(ol ? 'ol' : 'ul', ol && it[3] !== '1' ? { start: String(Number(it[3])) } : null, items)); i = j - 1;
        continue;
      }
      para.push(l);
    }
    flush();
    return out;
  }
  // HTML, rebuilt: a small tokenizer over the text (never the browser's parser), each element looked up in HTML_KEEP and
  // made anew with createElement: no attribute survives but a link's http(s) address (asked before it opens, docLink),
  // a list's start and a cell's spans. Dropped with all they hold: scripts, styles, frames, objects, forms' controls,
  // templates, svg and math, the head. A picture: its alt in words, never its address. Any other element: its text kept.
  // Headings move down one (h1 → h2: the screen's own h1 is the file's name); entities decoded to text.
  const HTML_KEEP = new Map([...'p br hr ul ol li dl dt dd blockquote pre code kbd samp b strong i em u s del ins mark small sub sup table thead tbody tfoot tr th td caption span div section article header footer main nav aside figure figcaption abbr cite q time address'.split(' ').map((tx) => [tx, tx]),
    ['h1', 'h2'], ['h2', 'h3'], ['h3', 'h4'], ['h4', 'h4'], ['h5', 'h4'], ['h6', 'h4'], ['center', 'div'], ['font', 'span'], ['strike', 's'], ['tt', 'code'], ['a', 'a'], ['img', 'img']]);
  const HTML_DROP = new Set('script style template iframe frame frameset object embed applet noscript noembed noframes svg math head title textarea select button option optgroup datalist input audio video source track canvas map area param base link meta portal dialog xmp plaintext'.split(' '));
  const HTML_VOID = new Set('br hr img input meta link base col area wbr source track param embed keygen'.split(' '));
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢', times: '×', divide: '÷', deg: '°', para: '¶', sect: '§', shy: '­', larr: '←', rarr: '→', uarr: '↑', darr: '↓', check: '✓' };
  const unEnt = (s) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e) => {
    if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
    const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return c > 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? String.fromCodePoint(c) : '�';
  });
  const HATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  function htmlDoc(src) {
    const root = h('div', { class: 'htmldoc' }), stack = [{ tag: '', el: root }], s = String(src);
    const HTAG = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[^>]*>?|<\/([a-zA-Z][\w:-]*)[^>]*>?|<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]{0,4096}"|'[^']{0,4096}')*)>/g;
    let at = 0, nodes = 0;
    const cur = () => stack[stack.length - 1];
    const text = (tx) => { if (tx && nodes < 200000) { cur().el.append(document.createTextNode(safeText(unEnt(tx)))); nodes++; } };
    for (let m; (m = HTAG.exec(s));) {
      text(s.slice(at, m.index));
      at = HTAG.lastIndex;
      if (m[1]) {   // a closing tag: up to its element when open, else nothing
        const tx = m[1].toLowerCase();
        let i = stack.length - 1;
        while (i > 0 && stack[i].tag !== tx) i--;
        if (i > 0) stack.length = i;
        continue;
      }
      if (!m[2]) continue;   // a comment, a doctype, a processing instruction
      const tx = m[2].toLowerCase(), selfClosed = /\/\s*$/.test(m[3] ?? '');
      if (HTML_DROP.has(tx)) {
        if (HTML_VOID.has(tx) || selfClosed) continue;
        // Skipped to its own end (nested ones of the same name counted); none: the rest of the file.
        const re = new RegExp(`<(/?)${tx.replace(/[^\w:-]/g, '')}\\b[^>]*>`, 'gi');
        re.lastIndex = at;
        let depth = 1, e;
        while (depth > 0 && (e = re.exec(s))) depth += e[1] ? -1 : 1;
        at = depth > 0 ? s.length : re.lastIndex;
        HTAG.lastIndex = at;
        continue;
      }
      const to = HTML_KEEP.get(tx);
      if (!to) continue;   // unknown: its tags gone, its text kept
      const attrs = {};
      for (const a of String(m[3] ?? '').matchAll(HATTR)) attrs[a[1].toLowerCase()] = unEnt(a[2] ?? a[3] ?? a[4] ?? '');
      let el;
      if (to === 'img') { el = h('span', { class: 'noimg' }, attrs.alt ? t('[picture: {alt}]', { alt: attrs.alt }) : t('[picture]')); }
      else if (to === 'a') {
        let ok = false, u = String(attrs.href ?? '').trim();
        try { ok = ['https:', 'http:'].includes(new URL(u).protocol); u = new URL(u).href; } catch {}
        el = ok ? docLink(u, []) : h('span');
      } else {
        el = h(to);
        if (to === 'ol' && /^\d{1,6}$/.test(attrs.start ?? '')) el.setAttribute('start', attrs.start);
        for (const k of ['colspan', 'rowspan']) if ((to === 'td' || to === 'th') && /^\d{1,3}$/.test(attrs[k] ?? '')) el.setAttribute(k, attrs[k]);
      }
      if (nodes++ >= 200000) break;
      cur().el.append(to === 'table' ? h('div', { class: 'tablewrap' }, el) : el);
      if (!HTML_VOID.has(tx) && !selfClosed && stack.length < 64) stack.push({ tag: tx, el });
    }
    text(s.slice(at));
    return root;
  }
  screen('reader', {}, () => {
    const d = RD.cur;
    if (!d) {
      mount(page({ title: t('Reader'), body: [empty(t('No file open'), t('Tap a Markdown, HTML or text file in a chat or under Files to read it here.'))] }));
      return;
    }
    const docEl = h('div', { class: 'reader', 'data-reader': d.kind });
    const rawB = h('button', { type: 'button', class: 'tb tog', 'aria-pressed': 'false', 'data-reader-raw': '', onclick: () => { d.raw = !d.raw; draw(); } }, t('Raw'));
    const free = () => { for (const u of d.urls.splice(0)) { try { URL.revokeObjectURL(u); } catch {} } };
    S.leave = free;
    const shown = () => (d.kind === 'html' ? plainOf(docEl.querySelector?.('.htmldoc') ?? docEl, null) || d.text : d.text);
    const menu = () => sheet({ title: d.name, body: [list(
      d.openWith ? row({ compact: true, start: icon('ext'), title: t('Open with…'), onclick: () => closeSheet().then(() => d.openWith()) }) : null,
      d.bytes ? row({ compact: true, start: icon('arrow-in'), title: saveLabel(), onclick: () => closeSheet().then(() => saveOut(d.name, d.bytes)) }) : null,
      d.phase === 'ready' && d.text ? row({ compact: true, start: icon('copy'), title: t('Copy text'), onclick: () => { const tx = shown(), p = toClipboard(tx); return closeSheet().then(async () => { if (await p) toast(t('Copied')); else await selectText(tx); }); } }) : null)] });
    const moreB = h('button', { type: 'button', class: 'ib', 'aria-label': t('More'), title: t('More'), 'aria-haspopup': 'dialog', onclick: menu }, icon('more'));
    function draw() {
      free();
      rawB.hidden = d.kind !== 'md' || d.phase !== 'ready' || !d.text;
      rawB.setAttribute('aria-pressed', d.raw ? 'true' : 'false');
      if (d.phase === 'loading') {
        put(docEl, h('div', { class: 'rskel', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), h('p', { class: 'sr', role: 'status' }, t('Opening {name}…', { name: d.name })));
        return;
      }
      if (d.phase === 'error') {
        put(docEl, h('div', { class: 'empty left', 'data-reader-error': '' }, h('h3', null, t('Can\'t show this file')),
          h('p', { role: 'alert' }, t('{reason} Try again{v}.', { reason: plain(d.err), v: d.openWith ? t(', or open it with another app') : '' })),
          btn(t('Try again'), () => { d.phase = 'loading'; draw(); void load(); }, { kind: 'pri' }), d.openWith ? btn(t('Open with…'), () => d.openWith()) : null,
          d.err?.check ? tbtn(t('Copy details'), () => copy(details(d.err))) : null));
        return;
      }
      if (!d.text.trim()) {
        put(docEl, empty(t('This file is empty'), t('{name} has no text to show.', { name: d.name }), d.openWith ? btn(t('Open with…'), () => d.openWith()) : null));
        return;
      }
      const cut = d.cut ? h('p', { class: 'rnote', role: 'note', 'data-reader-cut': '' }, icon('info'), h('span', null, t('Showing the first 2 MB of {size}. To see all of it, open it with another app or save it.', { size: kb(d.total) }))) : null;
      const quiet = d.kind === 'html' && !d.raw ? h('p', { class: 'rnote', role: 'note', 'data-reader-safe': '' }, icon('shield'), h('span', null, t('Shown without scripts or remote content'))) : null;
      const body = d.kind === 'md' && !d.raw ? h('div', { class: 'mddoc' }, mdDoc(d.text, d)) : d.kind === 'html' ? htmlDoc(d.text) : h('pre', { class: 'rawtext' }, d.text);
      put(docEl, quiet, cut, body);
    }
    async function load() {
      try {
        const x = await d.read();
        d.bytes = x.bytes ?? new Uint8Array(await x.blob.arrayBuffer());
        d.total = d.bytes.length;
        Object.assign(d, await readerText(d.bytes), { phase: 'ready', err: null });
      } catch (e) { Object.assign(d, { phase: 'error', err: e }); }
      if (RD.cur === d && docEl.parentNode) draw();
    }
    mount(page({ title: d.name, actions: [rawB, moreB], body: [docEl] }));
    draw();
    if (d.phase === 'loading') void load();
  });
  // ================================================================ THE PLAYER (a video, in the app)
  // The operator: "play videos in the app like Telegram". A video whose bytes this page holds (readKind 'video': a chat's
  // bubble, the Media and Files tabs, Files, a deleted chat's, a group's) or a clip (a market entry's, a profile post's)
  // opens full screen here, in the page's own <video> (what it plays is what the system's WebView or the browser decodes:
  // no codec of ours). Its file is read as the reader reads one (GET /api/files/data, a kept copy) into one object URL,
  // revoked when the player closes; a clip plays from the URL its screen already holds. Play and pause, a seek bar with the
  // time, mute, speed (1×, 1.5×, 2×), More (Open with…, Save); the controls fade 3 s after a tap while it plays, a tap brings
  // them back. Back (the screen's, the system's), Escape and a swipe down close it, and playback ends with it.
  // Picture in picture: the Android app's (LOCAL.pip, bridge "pip"): while a video plays here and no call is live or ringing,
  // the shell may shrink the app to a small window when the operator leaves (Home); the page then shows the video alone
  // ({ev:"pip", on}) and the window's play and pause come back as {ev:"pip-action"}; its close ends playback. Elsewhere the
  // browser's own (requestPictureInPicture) on a button, where document.pictureInPictureEnabled; else no button.
  const PL = { cur: null, inPip: false, act: null, mode: null, heard: false, supported: true };
  const VIDEO_TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', '3gp': 'video/3gpp' };
  const videoType = (name) => VIDEO_TYPES[/\.([a-z0-9]+)$/i.exec(String(name ?? ''))?.[1]?.toLowerCase() ?? ''] ?? null;
  const SPEEDS = [1, 1.5, 2], PL_FADE = 3000, PL_SWIPE = 96, PL_SKIP = 5;
  /** The Android app's picture in picture (boot.mjs local.pip), its events listened to from the first player on. */
  const pipx = () => {
    const x = LOCAL?.pip ?? null;
    if (x && !PL.heard) { PL.heard = true; x.onEvent?.((m) => { if (m.ev === 'pip') pipMode(m.on === true); else if (m.ev === 'pip-action') PL.act?.(m.action); }); }
    return x;
  };
  /** h:mm:ss past the hour, else m:ss. */
  const hms = (s) => { const x = Math.max(0, Math.floor(Number(s) || 0)), hh = Math.floor(x / 3600); return hh ? `${hh}:${String(Math.floor((x % 3600) / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}` : mss(x); };
  /** A call live or ringing on this page (the call object's view, the call screen up, the call bar): no picture in picture then. */
  const callBusy = () => Boolean(CALL.phone?.view?.()?.live) || Boolean(CALL.el && !CALL.el.hidden) || document.body?.getAttribute?.('data-call') != null;
  /** o: { name, size?, type?, read?() → { name, blob | bytes }, url?() → a URL another part keeps (or null), openWith() | null, title? }. */
  function playerOpen(o) {
    PL.cur = { name: o.name, title: o.title ?? o.name, size: o.size ?? null, type: o.type ?? null, read: o.read ?? null, url: o.url ?? null, openWith: o.openWith ?? null,
      phase: 'loading', err: null, src: null, own: false, blob: null, bytes: null, at: 0, speed: 1, muted: false };
    return go('player');
  }
  // The shell's picture in picture: the page shows the video alone while the window is small, the full player again after;
  // the small window's play, pause and close act on the playing video (PL.act), none open: nothing.
  function pipMode(on) {
    PL.inPip = on === true;
    if (PL.inPip) document.body?.setAttribute?.('data-pip', ''); else document.body?.removeAttribute?.('data-pip');
    PL.mode?.(PL.inPip);
  }
  /** A video's bytes out of the app, as Save puts them: the gallery (the Android app), else Downloads or the download. */
  async function saveVideo(name, bytes) {
    try {
      const r = typeof LOCAL?.saveGallery === 'function' ? await LOCAL.saveGallery(name, bytes) : typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(name, bytes) : { name: download(name, bytes), where: 'download' };
      toast(r.where === 'gallery' ? t('Saved to your gallery: {name}', { name: r.name }) : r.where === 'Downloads' ? t('Saved in Downloads/{name}', { name: r.name }) : t('Downloaded {name}', { name: r.name }));
    } catch (e) { toast(plain(e)); }
  }
  /** A clip's frame as a button (a market entry's, a profile post's): its first frame, a play mark; a tap plays it full screen. */
  function clipTile({ url, type, label, title }) {
    const v = h('video', { class: 'vt-frame', muted: true, playsInline: true, preload: 'metadata', tabindex: '-1', 'aria-hidden': 'true' });
    void Promise.resolve(url()).then((u) => { if (u) v.src = u; }, () => {});
    return h('button', { type: 'button', class: 'mk-clip vtile', 'aria-label': label, 'data-vtile': '', onclick: () => playerOpen({ name: title, type, url }) },
      v, h('span', { class: 'vt-play', 'aria-hidden': 'true' }, icon('play')));
  }
  screen('player', {}, () => {
    const d = PL.cur;
    if (!d) {
      mount(page({ title: t('Video'), body: [empty(t('No video open'), t('Tap a video in a chat, under Files or on a profile to play it here.'))] }));
      return;
    }
    const v = h('video', { class: 'pvideo', playsInline: true, preload: 'metadata', 'aria-label': t('Video: {name}', { name: d.title }) });
    v.setAttribute('playsinline', '');
    const playing = () => v.paused === false && !v.ended;
    const big = h('button', { type: 'button', class: 'pbig', tabindex: '-1', 'aria-hidden': 'true', onclick: (ev) => { ev.stopPropagation?.(); toggle(); } }, icon('play'));
    const wait = h('span', { class: 'pwait', hidden: true }, spinner());
    const load_ = h('div', { class: 'pload', 'data-player-loading': '' }, h('div', { class: 'pskel', 'aria-hidden': 'true' }, spinner()),
      h('p', { role: 'status' }, t('Loading the video…')), d.size ? h('small', null, mbOf(d.size)) : null);
    const errBox = h('div', { class: 'perr', hidden: true });
    const stage = h('div', { class: 'pstage' }, v, big, wait, load_, errBox);
    const playB = ibtn('play', t('Play'), () => toggle(), 'pplay');
    const seek = h('input', { type: 'range', class: 'pseek', min: '0', max: '1000', step: '1', value: '0', 'aria-label': t('Position') });
    const cur = h('span', { class: 'ptime', 'aria-hidden': 'true' }, '0:00'), dur = h('span', { class: 'ptime', 'aria-hidden': 'true' }, '0:00');
    const muteB = ibtn('speaker', t('Mute'), () => { v.muted = !v.muted; d.muted = v.muted; draw(); wake(); }, 'pmute');
    const speedB = h('button', { type: 'button', class: 'pspeed', onclick: () => { d.speed = SPEEDS[(SPEEDS.indexOf(d.speed) + 1) % SPEEDS.length]; v.playbackRate = d.speed; draw(); wake(); } });
    const PIPX = pipx();
    const pipB = (PIPX && PL.supported) || (document.pictureInPictureEnabled === true && typeof v.requestPictureInPicture === 'function') ? ibtn('pip', t('Play in a small window'), () => small(), 'ppip') : null;
    const bar = h('div', { class: 'pbar', role: 'group', 'aria-label': t('Video controls') }, seek, h('div', { class: 'prow' }, playB, cur, h('span', { class: 'psep', 'aria-hidden': 'true' }, '/'), dur, h('span', { class: 'sp' }), muteB, speedB, pipB));
    const menu = () => sheet({ title: d.title, body: [list(
      d.openWith ? row({ compact: true, start: icon('ext'), title: t('Open with…'), onclick: () => closeSheet().then(() => { v.pause?.(); return d.openWith(); }) }) : null,
      d.blob || d.bytes ? row({ compact: true, start: icon('image'), title: typeof LOCAL?.saveGallery === 'function' ? t('Save to gallery') : saveLabel(),
        onclick: () => closeSheet().then(async () => saveVideo(d.name, d.bytes ?? new Uint8Array(await d.blob.arrayBuffer()))) }) : null)] });
    const moreB = h('button', { type: 'button', class: 'ib', 'aria-label': t('More'), title: t('More'), 'aria-haspopup': 'dialog', onclick: menu }, icon('more'));
    const scr = page({ title: d.title, actions: [moreB], body: [stage], after: bar });
    scr.setAttribute('data-player', '');
    const close = () => { if (S.view === 'player' && PL.cur === d) void back(); };
    // The controls: shown at a tap or a key, faded PL_FADE after while it plays (never while one of them has the focus).
    let fadeT = 0;
    // A control the keyboard is on (:focus-visible: not one a finger just tapped) keeps them up.
    const focusIn = () => { const a = document.activeElement; let kb = false; try { kb = a?.matches?.(':focus-visible') === true; } catch {} return kb && (bar.contains?.(a) || scr.childNodes?.[0]?.contains?.(a)) === true; };
    function wake() {
      scr.removeAttribute('data-faded');
      clearTimeout(fadeT);
      if (playing()) fadeT = setTimeout(() => { if (playing() && !focusIn() && !S.sheet) scr.setAttribute('data-faded', ''); }, PL_FADE);
    }
    async function toggle() {
      if (d.phase !== 'ready') return;
      if (playing()) v.pause?.();
      else {
        if (v.ended) v.currentTime = 0;
        try { await v.play?.(); } catch (e) { if (e?.name === 'NotSupportedError') fail({ check: 'video_format' }); }
      }
      draw(); wake();
    }
    // The Android app's small window now (its button), else the browser's.
    async function small() {
      if (callBusy()) return;
      if (PIPX) { await Promise.resolve(PIPX.set({ on: true, playing: playing(), w: v.videoWidth || 16, h: v.videoHeight || 9, enter: true })).catch((e) => toast(plain(e))); return; }
      try { if (document.pictureInPictureElement === v) await document.exitPictureInPicture?.(); else await v.requestPictureInPicture?.(); } catch (e) { toast(plain(e)); }
    }
    // What the shell is told: may it go small (a video ready here, no call), playing or not (its button and auto-enter), the
    // video's aspect; and where the video's picture sits (the shrink animation starts from it). Told only when it changes.
    let told = '0', rectTold = null, callPaused = false;
    function pipTell() {
      if (!PIPX) return;
      const on = d.phase === 'ready' && PL.cur === d && S.view === 'player' && !L.locked && !callBusy();
      const w = v.videoWidth || 16, hh = v.videoHeight || 9, key = on ? `1|${playing()}|${w}x${hh}` : '0';
      if (key !== told) {
        told = key;
        void Promise.resolve(PIPX.set(on ? { on: true, playing: playing(), w, h: hh } : { on: false })).then((r) => { if (r?.supported === false) { PL.supported = false; if (pipB) pipB.hidden = true; } }, () => {});
      }
      const r = on ? v.getBoundingClientRect?.() : null;
      if (!r || !r.width || !r.height) return;
      // object-fit: contain: the picture inside the element's box.
      const k = Math.min(r.width / w, r.height / hh), pw = Math.round(w * k), ph = Math.round(hh * k);
      const rect = { x: Math.round(r.left + (r.width - pw) / 2), y: Math.round(r.top + (r.height - ph) / 2), w: pw, h: ph }, rk = JSON.stringify(rect);
      if (rk !== rectTold) { rectTold = rk; void Promise.resolve(PIPX.rect(rect)).catch(() => {}); }
    }
    function fail(e) {
      d.phase = 'error'; d.err = e; draw(); pipTell();
    }
    const formatLine = () => plain({ check: 'video_format' });
    function draw() {
      const on = playing(), ready = d.phase === 'ready';
      scr.setAttribute('data-player', d.phase);
      put(playB, icon(on ? 'pause' : 'play'));
      playB.setAttribute('aria-label', on ? t('Pause') : t('Play')); playB.setAttribute('title', on ? t('Pause') : t('Play'));
      put(big, icon('play'));
      big.hidden = !ready || on;
      v.hidden = d.phase === 'error';
      load_.hidden = d.phase !== 'loading';
      bar.hidden = !ready;
      if (pipB) pipB.hidden = callBusy() || (Boolean(PIPX) && !PL.supported);
      muteB.setAttribute('aria-pressed', v.muted ? 'true' : 'false');
      put(muteB, icon(v.muted ? 'mute' : 'speaker'));
      const sp = `${t.num(d.speed)}×`;
      speedB.textContent = sp; speedB.setAttribute('aria-label', t('Playback speed: {v}', { v: sp }));
      time();
      if (d.phase === 'error') {
        const fmt = d.err?.check === 'video_format';
        put(errBox, h('h3', null, t('Can\'t play this video')),
          h('p', { role: 'alert' }, fmt ? formatLine() : t('{reason} Try again{v}.', { reason: plain(d.err), v: d.openWith ? t(', or open it with another app') : '' })),
          d.openWith ? btn(t('Open with…'), () => d.openWith(), { kind: 'pri', ic: 'ext' }) : null,
          fmt ? null : btn(t('Try again'), () => { d.phase = 'loading'; d.err = null; draw(); void load(); }, { kind: d.openWith ? '' : 'pri' }),
          !fmt && d.err?.check ? tbtn(t('Copy details'), () => copy(details(d.err))) : null);
        errBox.hidden = false;
        errBox.setAttribute('data-player-error', fmt ? 'format' : 'read');
      } else { errBox.hidden = true; put(errBox); }
    }
    function time() {
      const D = Number.isFinite(v.duration) ? v.duration : 0, T = Number(v.currentTime) || 0;
      cur.textContent = hms(T); dur.textContent = hms(D);
      if (!seeking) seek.value = String(D > 0 ? Math.round((1000 * T) / D) : 0);
      seek.setAttribute('aria-valuetext', t('{time} of {length}', { time: hms(T), length: hms(D) }));
    }
    let seeking = false;
    seek.addEventListener('input', () => { seeking = true; const D = Number(v.duration) || 0; if (D > 0) v.currentTime = (Number(seek.value) / 1000) * D; time(); wake(); });
    seek.addEventListener('change', () => { seeking = false; time(); });
    v.addEventListener('loadedmetadata', () => {
      if (PL.cur !== d) return;
      d.phase = 'ready'; v.playbackRate = d.speed; v.muted = d.muted;
      if (d.at > 0 && Number(v.duration) > d.at) v.currentTime = d.at;
      draw(); pipTell(); wake();
    });
    for (const ev of ['play', 'pause', 'ended', 'volumechange', 'ratechange']) v.addEventListener(ev, () => { draw(); pipTell(); if (ev === 'pause' || ev === 'ended') { scr.removeAttribute('data-faded'); clearTimeout(fadeT); } });
    v.addEventListener('playing', () => { wait.hidden = true; });
    v.addEventListener('waiting', () => { wait.hidden = false; });
    v.addEventListener('timeupdate', () => {
      // Drawn over (the lock, another screen): a video left behind stops.
      if (!app.contains?.(v)) { v.pause?.(); return; }
      d.at = Number(v.currentTime) || 0; time();
    });
    v.addEventListener('error', () => { if (PL.cur !== d || d.phase === 'error' || !v.getAttribute?.('src') && !v.src) return; const c = v.error?.code; fail(c === 3 || c === 4 ? { check: 'video_format' } : { check: 'video_read', message: v.error?.message || t('The video stopped loading.') }); });
    v.addEventListener('leavepictureinpicture', () => { draw(); });
    // A tap on the picture: the controls (or they fade at once while it plays); a swipe down closes the player.
    let sw = null, swiped = false;
    stage.addEventListener('pointerdown', (ev) => { if (ev.button > 0 || d.phase === 'error') return; sw = { x: Number(ev.clientX) || 0, y: Number(ev.clientY) || 0, moved: false }; swiped = false; });
    stage.addEventListener('pointermove', (ev) => {
      if (!sw) return;
      const dy = (Number(ev.clientY) || 0) - sw.y, dx = (Number(ev.clientX) || 0) - sw.x;
      if (!sw.moved && (dy < 12 || Math.abs(dx) > dy)) return;
      sw.moved = true;
      stage.style.transform = `translateY(${Math.max(0, dy)}px)`;
      stage.style.opacity = String(Math.max(0.4, 1 - Math.max(0, dy) / 600));
    });
    const swipeEnd = (ev) => {
      if (!sw) return;
      const dy = (Number(ev?.clientY) || 0) - sw.y, moved = sw.moved;
      sw = null; stage.style.transform = ''; stage.style.opacity = '';
      if (!moved) return;
      swiped = true;
      if (dy > PL_SWIPE) close();
    };
    stage.addEventListener('pointerup', swipeEnd);
    stage.addEventListener('pointercancel', () => { sw = null; stage.style.transform = ''; stage.style.opacity = ''; });
    stage.addEventListener('click', () => {
      if (swiped) { swiped = false; return; }
      if (d.phase !== 'ready') return;
      if (scr.getAttribute('data-faded') != null || !playing()) wake();
      else { clearTimeout(fadeT); scr.setAttribute('data-faded', ''); }
    });
    // Keys: Space or K play and pause, the arrows 5 s, M mute, Escape closes (a sheet's own Escape first).
    scr.addEventListener('keydown', (ev) => {
      if (S.sheet) return;
      const tag = ev.target?.tagName, k = ev.key;
      if (k === 'Escape') { ev.preventDefault?.(); close(); return; }
      if (d.phase !== 'ready') return;
      if ((k === ' ' || k === 'k') && tag !== 'BUTTON' && tag !== 'INPUT') { ev.preventDefault?.(); void toggle(); }
      else if ((k === 'ArrowLeft' || k === 'ArrowRight') && tag !== 'INPUT') { ev.preventDefault?.(); v.currentTime = Math.max(0, (Number(v.currentTime) || 0) + (k === 'ArrowLeft' ? -PL_SKIP : PL_SKIP)); time(); wake(); }
      else if (k === 'm') { v.muted = !v.muted; d.muted = v.muted; draw(); wake(); }
      else wake();
    });
    // The shell's picture in picture: the video alone, playing on; back to the full player after. Its window's buttons.
    PL.mode = (on) => { if (PL.cur !== d) return; scr.setAttribute('data-faded', ''); if (!on) { draw(); wake(); } };
    PL.act = (a) => {
      if (PL.cur !== d) return;
      if (a === 'play' && !playing()) void toggle();
      else if (a === 'pause' && playing()) void toggle();
      else if (a === 'close') { v.pause?.(); close(); }
    };
    const onResize = () => { rectTold = null; pipTell(); };
    globalThis.addEventListener?.('resize', onResize);
    S.leave = () => {
      clearTimeout(fadeT);
      d.at = Number(v.currentTime) || d.at;
      v.pause?.();
      try { if (document.pictureInPictureElement === v) void document.exitPictureInPicture?.()?.catch?.(() => {}); } catch {}
      v.removeAttribute?.('src'); try { v.load?.(); } catch {}
      if (d.own && d.src) { try { URL.revokeObjectURL(d.src); } catch {} }
      d.src = null; d.own = false;
      if (d.phase === 'ready') d.phase = 'loading';
      if (PL.act && PL.cur === d) { PL.act = null; PL.mode = null; }
      globalThis.removeEventListener?.('resize', onResize);
      if (PIPX && told !== '0') void Promise.resolve(PIPX.set({ on: false })).catch(() => {});
      if (PL.inPip) pipMode(false);
    };
    async function load() {
      try {
        let u;
        if (d.url) {
          u = await d.url();
          if (!u) throw { check: 'video_gone', message: t('The clip is not here now: the phone that has it is offline.') };
        } else {
          const x = await d.read(), type = videoType(x.name ?? d.name) ?? d.type ?? 'video/mp4';
          d.bytes = x.bytes ?? null;
          d.blob = x.blob && x.blob.type === type ? x.blob : new Blob([x.blob ?? x.bytes], { type });
          u = URL.createObjectURL(d.blob); d.own = true;
        }
        if (PL.cur !== d || !app.contains?.(v)) { if (d.own) { try { URL.revokeObjectURL(u); } catch {} d.own = false; } return; }
        d.src = u; v.src = u;
        // Started at once (the tap that opened it): a page that refuses autoplay shows the big Play instead.
        void Promise.resolve(v.play?.()).catch((e) => { if (e?.name === 'NotSupportedError') fail({ check: 'video_format' }); else draw(); });
      } catch (e) { fail(e); }
    }
    mount(scr);
    draw();
    void load();
    return () => {
      // A call that comes in or starts: the video pauses (its sound over a call), once per call; never small then.
      const busy = callBusy();
      if (busy && !callPaused && playing()) { v.pause?.(); callPaused = true; }
      if (!busy) callPaused = false;
      if (pipB) pipB.hidden = busy || (Boolean(PIPX) && !PL.supported);
      pipTell();
    };
  });
  screen('select-text', {}, () => {
    const tx = SEL.cur;
    mount(page({ title: t('Select text'), close: true, body: tx === null ? [empty(t('Nothing to select'), t('Hold a message, then Select text.'))] : [h('div', { class: 'seltext', 'data-select': '' }, tx)],
      foot: tx === null ? null : btn(t('Copy all'), () => copy(tx), { kind: 'pri' }) }));
  });
  screen('forward', {}, () => {
    const x = FW.cur, chosen = new Set(), failed = new Map(), pre = h('div', { class: 'pad' }), say = h('div', { class: 'pad' }), lst = h('div');
    let busy = false;
    const q = input({ type: 'search', placeholder: t('Search'), 'aria-label': t('Search chats') });
    const sendB = btn(t('Send'), () => void send(), { kind: 'pri', disabled: true });
    const draw = () => {
      const rows = chatTargets(q.value).map((tx) => row({ start: tx.start(), title: tx.name, sub: failed.has(tx.id) ? h('span', { class: 'warn' }, failed.get(tx.id)) : tx.sub(), subCls: failed.has(tx.id) ? 'wrap' : null,
        end: chosen.has(tx.id) ? icon('check') : null, cls: chosen.has(tx.id) ? 'on' : '', attrs: { 'data-fwd': tx.id, 'aria-pressed': String(chosen.has(tx.id)) },
        onclick: () => { if (busy) return; if (chosen.has(tx.id)) chosen.delete(tx.id); else chosen.add(tx.id); draw(); } }));
      put(lst, rows.length ? h('div', { class: 'list' }, rows) : h('p', { class: 'pad muted' }, q.value.trim() ? t('No chat by that name.') : t('No chats yet: pair with someone first.')));
      sendB.disabled = busy || chosen.size === 0;
      sendB.textContent = busy ? t('Sending…') : chosen.size > 1 ? t.n(chosen.size, 'Send to {n}', 'Send to {n}') : t('Send');
    };
    async function send() {
      if (busy || !chosen.size) return;
      const all = chatTargets(''), go1 = all.filter((tx) => chosen.has(tx.id));
      busy = true; failed.clear(); draw();
      for (const tx of go1) {
        try { await forwardTo(tx.target, x); chosen.delete(tx.id); } catch (e) { failed.set(tx.id, HOME_SAY[e?.check] ? t(HOME_SAY[e.check]) : plain(e)); }
      }
      busy = false; S.msgsSeq = -1; S.groups = null;
      const n = go1.length - failed.size;
      if (!failed.size) { FW.cur = null; toast(n === 1 ? t('Forwarded to {name}', { name: go1[0].name }) : t.n(n, 'Forwarded to {n} chat', 'Forwarded to {n} chats')); back(); return; }
      put(say, h('p', { class: 'help', role: 'alert', 'data-fwd-refused': String(failed.size) }, n ? t('Forwarded to {n}. Not sent to {size}: see why below.', { n, size: failed.size }) : t(`Not sent: see why below.`)));
      draw();
    }
    q.addEventListener('input', draw);
    mount(page({ title: t('Forward to…'), close: true, body: [pre, h('div', { class: 'pad' }, q), say, lst], foot: x ? sendB : null }));
    return async () => {
      if (!x) { q.hidden = true; put(pre, empty(t('Nothing to forward'), t('Hold a message, then Forward.'))); put(lst); return; }
      put(pre, h('div', { class: 'card', 'data-fwd-preview': x.file ? 'file' : 'text' }, x.file ? row({ title: x.file.name, sub: kb(x.file.size) })
        : h('p', { class: 'wrap' }, x.text.length > 280 ? `${x.text.slice(0, 280)}…` : x.text)));
      if (!busy) draw();
      const had = S.groups;
      await groupsNow();
      if (S.groups !== had && !busy) draw();
    };
  });
  /** Share… out of the app: the shell's share sheet, the page's, else Copy (a text) or the download (a file). */
  async function shareOut(x) {
    const say = (e) => { if (e?.name !== 'AbortError') toast(plain(e)); };
    if (x.file) {
      let f;
      try { f = await bytesOf(x.file); } catch (e) { say(e); return; }
      if (typeof LOCAL?.shareOut === 'function') { try { await LOCAL.shareOut({ name: f.name, bytes: f.bytes, type: f.type }); } catch (e) { say(e); } return; }
      const file = typeof File === 'function' ? new File([f.bytes], f.name, { type: f.type }) : null;
      if (file && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
      try {
        const r = typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(f.name, f.bytes) : { name: download(f.name, f.bytes), where: 'download' };
        toast(r.where === 'Downloads' ? t('Saved in Downloads/{name}', { name: r.name }) : t('Downloaded {name}', { name: r.name }));
      } catch (e) { say(e); }
      return;
    }
    if (typeof LOCAL?.shareOut === 'function') { try { await LOCAL.shareOut({ text: x.text }); } catch (e) { say(e); } return; }
    if (typeof navigator.share === 'function') { try { await navigator.share({ text: x.text }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
    await copy(x.text);
  }
  /** A message of a chat with a contact, held: Reply, Copy, Select text, Forward, Share… (UI-API.md "Forwards"). */
  function chatMsgSheet(m, who, pick, x) {
    const after = (f) => () => closeSheet().then(f);
    sheet({ title: m.dir === 'out' ? t('Your message') : who, lead: String(x?.text ?? x?.file?.name ?? '').split('\n')[0].slice(0, 120) || null, body: [list(
      pick ? row({ compact: true, start: icon('back'), title: t('Reply'), onclick: after(pick) }) : null,
      ...(x?.text ? copyRows(x.text, after) : []),
      ...galleryRows(m, after),
      ...fwdRows(x, after))] });
  }

  // ================================================================ MARKET (design/market.md §5, MARKET.md, UI-API.md "Market")
  // The Market tab, opt-in per identity (Settings → Market: POST /api/settings {market}, synced to every device of the list): My listings with their
  // published state, the listing editor (its draft kept on this device until Publish), the seller setup (one question a
  // screen, the route's field order), the notice before the first Publish, Search and an entry, the contact requests
  // (received with a count on the tab, polled every 30 s while the tab or a chat shows; sent with their state). Prices are
  // gross, tax in, in the seller's currency; nothing here computes a net price.
  const MK = { cat: null, catAt: 0, catErr: null, reqs: null, sent: null, reqAt: 0, reqErr: null, urls: new Map(), loading: new Map(),
    search: { q: '', kind: 'offer', res: null, busy: false, error: null, at: 0 }, results: new Map() };
  const meKey = () => S.snap?.me?.did ?? S.me?.original ?? 'here';
  const marketOn = () => S.snap?.me?.market?.on === true;
  function setMarket(on) {
    const was = marketOn();
    if (S.snap?.me) S.snap.me.market = { on };
    void backend.call('POST', '/api/settings', { market: on }).catch((e) => { if (S.snap?.me) S.snap.me.market = { on: was }; if (S.tabs) S.tabs.key = null; toast(plain(e)); void refresh(); });
    MK.cat = null; MK.catAt = 0; MK.reqs = null; MK.sent = null; MK.reqAt = 0;
    if (S.tabs) S.tabs.key = null;
  }
  // Polled for the count: the tab, its screens, the chats.
  const MARKET_POLL = new Set(['market', 'market-requests', 'market-edit', 'market-search', 'market-entry', 'market-seller', 'chats', 'chat', 'set-market']);
  async function marketNow(force = false) {
    if (!force && MK.cat && Date.now() - MK.catAt < 5000) return MK.cat;
    try { MK.cat = await backend.call('GET', '/api/market/catalog'); MK.catErr = null; } catch (e) { MK.catErr = e; }
    MK.catAt = Date.now();
    return MK.cat;
  }
  async function marketReqs(force = false) {
    if (!marketOn() || (!force && Date.now() - MK.reqAt < 30000)) return;
    MK.reqAt = Date.now();
    try {
      const [a, b] = await Promise.all([backend.call('GET', '/api/market/requests'), backend.call('GET', '/api/market/requests?sent=1')]);
      MK.reqs = a?.requests ?? []; MK.sent = b?.sent ?? []; MK.reqErr = null;
    } catch (e) { MK.reqErr = e; }
  }
  const pendingN = () => (MK.reqs ?? []).filter((r) => r.state === 'pending').length;
  const setupOf = () => MK.cat?.setup ?? null;
  const entriesOf = () => MK.cat?.catalog?.entries ?? [];
  const curOf = () => MK.cat?.catalog?.seller?.currency ?? setupOf()?.currency ?? 'EUR';
  // The sellers whose catalog this device fetched (a contact's page: Their listings): DID → {ask, name}, this device's.
  const sellersKey = () => `market-sellers:${meKey()}`;
  const sellers = () => { try { const x = JSON.parse(prefs.get(sellersKey()) ?? '{}'); return x && typeof x === 'object' ? x : {}; } catch { return {}; } };
  function sellerSeen(did, ask, name) {
    if (typeof did !== 'string' || typeof ask !== 'string') return;
    const s = sellers();
    if (s[did]?.ask === ask && s[did]?.name === name) return;
    delete s[did]; s[did] = { ask, name: String(name ?? '').slice(0, 80) };
    const keys = Object.keys(s);
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete s[k];
    prefs.set(sellersKey(), JSON.stringify(s));
  }

  // ---- words and amounts: gross cents ("1890") as the locale writes money; a price typed as the route takes it
  const PRICE_RE = /^\s*(\d{1,10})(?:[.,](\d{1,2}))?\s*$/;
  const centsOfText = (tx) => { const m = PRICE_RE.exec(String(tx ?? '')); return m ? String(BigInt(m[1]) * 100n + BigInt((m[2] ?? '0').padEnd(2, '0'))) : null; };
  const textOfCents = (c) => { const s = String(c).padStart(3, '0'); return `${s.slice(0, -2)}.${s.slice(-2)}`; };
  const money = (c, cur) => t.money(Number(c) / 100, cur);
  const PRICE_HINT = t.k('Enter a price like 18.90');
  const UNITS_MK = [['piece', t.k('Piece'), t.k('{price} a piece')], ['kg', t.k('Kilogram'), t.k('{price} a kg')], ['hour', t.k('Hour'), t.k('{price} an hour')], ['task', t.k('Task'), t.k('{price} a task')], ['month', t.k('Month'), t.k('{price} a month')]];
  const SETTLES = [['prepay', t.k('Paid before delivery')], ['on_delivery', t.k('Paid on delivery')], ['escrow', t.k('Through an escrow service')], ['invoice_net', t.k('On invoice, paid later')]];
  const unitPrice = (c, unit, cur) => { const u = UNITS_MK.find(([v]) => v === unit); return u ? t(u[2], { price: money(c, cur) }) : money(c, cur); };
  function priceLine(e, cur) {
    const c = e.gross ?? e.gross_max;
    if (c === undefined) return e.kind === 'want' ? t('Any price') : '';
    const p = unitPrice(c, e.unit, cur);
    return e.kind === 'want' ? t('Up to {price}', { price: p }) : e.badge?.from ? t('From {price}', { price: p }) : p;
  }
  const badgeText = (e) => (e.badge?.was && e.gross ? t('−{n} %', { n: Math.max(1, Math.round(((Number(e.badge.was) - Number(e.gross)) / Number(e.badge.was)) * 100)) }) : null);
  const mkKind = (k) => (k === 'want' ? t('I need') : t('I sell'));
  // A name the locale gives (a country, a language): Intl's word, kept as it is (translate=no for the fixture pass).
  const intlName = (type, code) => { try { return new Intl.DisplayNames(L10N.locale ?? 'en', { type }).of(code) ?? code; } catch { return code; } };
  const COUNTRIES_MK = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
    'GB', 'CH', 'LI', 'NO', 'IS', 'US', 'CA', 'MX', 'BR', 'AR', 'AU', 'NZ', 'JP', 'KR', 'IN', 'SG', 'ZA', 'TR', 'UA', 'IL', 'AE'];
  // The standard VAT rate a new listing starts with, by the seller's country: the route's vat_std (apps/contact/vat.mjs,
  // its sources there; percent, one decimal at most: FI 25.5, CH 8.1); null: none known, the seller types it.
  const vatStd = () => (typeof MK.cat?.vat_std === 'number' ? MK.cat.vat_std : null);
  const VAT_RE = /^\d{1,2}([.,]\d)?$/;
  const LANGS_MK = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ro', 'sv', 'da', 'fi', 'cs', 'hu', 'el', 'tr', 'uk', 'ru', 'ar', 'he', 'ja', 'zh', 'ko', 'hi'];
  const regionOf = () => String(globalThis.navigator?.language ?? '').split('-')[1]?.toUpperCase() ?? '';
  const intlSelect = (label, type, codes, value) => {
    const el = h('select', { 'aria-label': label }, codes.map((c) => [c, intlName(type, c)]).sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => h('option', { value: c, translate: 'no' }, `${n} · ${c}`)));
    el.value = codes.includes(value) ? value : codes[0];
    return el;
  };
  // Hours: the catalog's are UTC ranges; the screens show and take this device's local hours.
  const tzHours = () => Math.round(-new Date().getTimezoneOffset() / 60);
  const toUtc = ([a, b]) => { const o = tzHours(), x = (((a - o) % 24) + 24) % 24, y = (((b - o) % 24) + 24) % 24; return [x, y === 0 ? 24 : y]; };
  const toLocal = ([a, b]) => { const o = tzHours(), x = (((a + o) % 24) + 24) % 24, y = (((b + o) % 24) + 24) % 24; return [x, y === 0 ? 24 : y]; };
  const hh = (n) => `${String(n).padStart(2, '0')}:00`;
  const hoursText = (hs) => (!hs ? t('Any time') : hs.map((r) => toLocal(r)).map(([a, b]) => `${hh(a)}–${hh(b)}`).join(', '));
  /** From and To (local hours) and Any time: → { node, value() → null | [[h1, h2]] UTC, check() }. */
  function hoursPicker(hs, onChange = () => {}) {
    const [a, b] = hs?.[0] ? toLocal(hs[0]) : [8, 20];
    const opts = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => [String(lo + i), hh(lo + i)]);
    const from = select(t('From'), opts(0, 23), String(a)), to = select(t('To'), opts(1, 24), String(b)), err = h('p', { class: 'err', role: 'alert', hidden: true });
    const any = h('input', { type: 'checkbox', role: 'switch', checked: hs === null, 'aria-label': t('Any time') });
    const box = h('div', { class: 'mk-hours', hidden: hs === null }, field(t('From'), from), field(t('To'), to));
    const check = () => { const okv = any.checked || from.value !== to.value; err.hidden = okv; err.textContent = okv ? '' : t('Pick two different hours, like 08:00 to 20:00'); return okv; };
    any.addEventListener('change', () => { box.hidden = any.checked; check(); onChange(); });
    for (const s of [from, to]) s.addEventListener('change', () => { check(); onChange(); });
    return { node: h('div', null, h('label', { class: 'row compact' }, h('span', { class: 'mid' }, h('b', null, t('Any time')), h('small', { class: 'wrap' }, t('Found whenever this app runs'))), h('span', { class: 'switch' }, any, h('span'))), box, err,
      h('p', { class: 'help' }, t('In this device\'s time. Buyers find you only inside these hours, while this app runs.'))),
    value: () => (any.checked ? null : [toUtc([Number(from.value), Number(to.value)])]), check };
  }

  // ---- pictures and clips: a file picked, made small enough here, kept by the page (POST /api/market/assets)
  /** A picture file as bytes of one of `types` of at most `max` bytes: as it is when it already is, else drawn smaller. */
  async function pictureBytes(file, { max, side, types }) {
    const b = new Uint8Array(await file.arrayBuffer());
    if (types.includes(file.type) && b.length <= max) return { type: file.type, bytes: b };
    if (typeof createImageBitmap !== 'function') throw new Error(t('This picture is too large, and this page can\'t make it smaller: pick a smaller one.'));
    const bm = await createImageBitmap(file), W0 = bm.width, H0 = bm.height;
    try {
      for (const scale of [1, 0.7, 0.5, 0.35]) {
        const k = Math.min(1, (side * scale) / Math.max(W0, H0)), w = Math.max(1, Math.round(W0 * k)), hgt = Math.max(1, Math.round(H0 * k));
        const cv = h('canvas', { width: w, height: hgt }), g = cv.getContext?.('2d');
        if (!g) throw new Error(t('This page can\'t read pictures.'));
        g.drawImage(bm, 0, 0, w, hgt);
        for (const type of types) for (const q of [0.85, 0.7, 0.55, 0.4]) {
          const x = await new Promise((r) => cv.toBlob(r, type, q));
          if (x && x.type === type && x.size <= max) return { type, bytes: new Uint8Array(await x.arrayBuffer()) };
        }
      }
    } finally { bm.close?.(); }
    throw new Error(t('This picture stays too large: try another one.'));
  }
  const putAsset = async (type, bytes) => backend.call('POST', '/api/market/assets', { type, data: b64(bytes) });
  /** An asset's bytes as a blob: URL (own or fetched: GET /api/market/assets), once per page; null when not here. */
  function assetUrl(a) {
    if (MK.urls.has(a.sha256)) return Promise.resolve(MK.urls.get(a.sha256));
    if (MK.loading.has(a.sha256)) return MK.loading.get(a.sha256);
    const p = backend.call('GET', `/api/market/assets?sha256=${a.sha256}`).then((x) => {
      let u = null;
      try { u = typeof Blob === 'function' && typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(new Blob([unb64(x.data)], { type: a.type })) : `data:${a.type};base64,${x.data}`; } catch {}
      MK.urls.set(a.sha256, u); return u;
    }, () => null).finally(() => MK.loading.delete(a.sha256));
    MK.loading.set(a.sha256, p);
    return p;
  }
  /** A picture by hash in a grey frame of its size, filled once its bytes are here (the layout never moves). */
  function assetPic(a, alt, cls = 'mk-pic') {
    const box = h('span', { class: `${cls} mk-wait`, role: 'img', 'aria-label': alt, 'data-asset': a.sha256 });
    void assetUrl(a).then((u) => { if (u) { box.className = cls; put(box, h('img', { src: u, alt: '' })); } });
    return box;
  }
  const coverPic = (e, cls = 'mk-pic') => (e.cover ? h('span', { class: cls }, h('img', { src: photoSrc(e.cover), alt: '' })) : h('span', { class: `${cls} mk-none`, 'aria-hidden': 'true' }, icon('image')));
  // The first stickers: 12 badges drawn here (an emoji on a round tag) as a small PNG, kept like any sticker (≤ 32 KB).
  const STICKER_SET = [['🌱', t.k('Organic')], ['🆕', t.k('New')], ['🔥', t.k('Popular')], ['⭐', t.k('Top rated')], ['🎁', t.k('Gift')], ['🚚', t.k('Fast delivery')],
    ['♻️', t.k('Recycled')], ['🧵', t.k('Handmade')], ['🏷️', t.k('On sale')], ['🌍', t.k('Ships abroad')], ['🛠️', t.k('Repairs')], ['🔒', t.k('Private')]];
  async function stickerPng(emoji) {
    const cv = h('canvas', { width: 128, height: 128 }), g = cv.getContext?.('2d');
    if (!g) throw new Error(t('This page can\'t draw stickers: upload your own instead.'));
    g.fillStyle = '#f1f0ea'; g.beginPath(); g.arc(64, 64, 62, 0, Math.PI * 2); g.fill();
    g.font = '72px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(emoji, 64, 70);
    const x = await new Promise((r) => cv.toBlob(r, 'image/png'));
    if (!x || x.size > 32 * 1024) throw new Error(t('This page can\'t draw stickers: upload your own instead.'));
    return new Uint8Array(await x.arrayBuffer());
  }
  // A clip's length, where the page can read it (else the size cap alone holds).
  const clipSeconds = (file) => new Promise((ok) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; ok(v); } };
    try {
      const u = URL.createObjectURL(file), m = h(String(file.type).startsWith('audio/') ? 'audio' : 'video', { preload: 'metadata',
        onloadedmetadata: () => { end(Number.isFinite(m.duration) ? m.duration : null); try { URL.revokeObjectURL(u); } catch {} }, onerror: () => end(null) });
      m.src = u;
      setTimeout(() => end(null), 3000);
    } catch { end(null); }
  });
  const CLIP_TYPES = ['video/mp4', 'video/webm', 'audio/ogg', 'audio/mpeg'];
  const fileInput = (accept, label, multiple = false) => h('input', { type: 'file', accept, multiple, hidden: true, 'aria-label': label });
  /** The chat's formatting for a text box: bold, a list, code, an emoji; onChange after each. */
  const EMOJI_MK = ['😀', '👍', '❤️', '✅', '⭐', '🔥', '🎁', '☕', '🌱', '📦', '🚚', '💶'];
  function fmtBar(ta, onChange) {
    const sel = () => { const v = ta.value ?? ''; return [v, Number.isInteger(ta.selectionStart) ? ta.selectionStart : v.length, Number.isInteger(ta.selectionEnd) ? ta.selectionEnd : v.length]; };
    const wrap = (pre, post = pre) => {
      const [v, a, b] = sel();
      ta.value = v.slice(0, a) + pre + v.slice(a, b) + post + v.slice(b);
      ta.focus?.(); try { ta.setSelectionRange?.(a + pre.length, b + pre.length); } catch {}
      onChange();
    };
    const listIt = () => {
      const [v, a, b] = sel(), s = v.lastIndexOf('\n', Math.max(0, a - 1)) + (a > 0 ? 1 : 0), from = a === 0 ? 0 : s;
      ta.value = v.slice(0, from) + v.slice(from, b).split('\n').map((l) => (l.startsWith('- ') ? l : `- ${l}`)).join('\n') + v.slice(b);
      ta.focus?.(); onChange();
    };
    const emo = h('div', { class: 'mk-emo', role: 'group', 'aria-label': t('Emoji'), hidden: true },
      EMOJI_MK.map((e) => h('button', { type: 'button', class: 'ib', 'aria-label': t('Add {e}', { e }), onclick: () => { emo.hidden = true; wrap(e, ''); } }, e)));
    const bar = h('div', { class: 'mk-fmtbar', role: 'toolbar', 'aria-label': t('Formatting') },
      ibtn('bold', t('Bold'), () => wrap('**')), ibtn('list', t('List'), listIt), ibtn('code', t('Code'), () => wrap('`')),
      ibtn('smile', t('Emoji'), () => { emo.hidden = !emo.hidden; }));
    return h('div', null, bar, emo);
  }

  // ---- the legality notice (GET /api/market/notice) before the first Publish: I understand acks; Not now: nothing published
  const NOTICE_MK = t.k('You publish this listing yourself, from your own device. Nobody else stores it or checks it. You answer for it under the law where you are and where you sell. What is legal in one country may be a crime in another. Sigelo moderates nothing it does not host.');
  async function noticeGate() {
    if (MK.cat?.notice === true) return true;
    let n;
    try { n = await backend.call('GET', '/api/market/notice'); } catch (e) { toast(plain(e)); return false; }
    if (n?.acked) return true;
    // The route's words as they are; in another language its translation, when this is the same notice.
    const text = n?.text === NOTICE_MK ? t(NOTICE_MK) : String(n?.text ?? '');
    return new Promise((resolve) => {
      let done = false;
      const say = h('div');
      const end = async (v) => { if (done) return; done = true; await closeSheet(); resolve(v); };
      const yes = async () => {
        try { await backend.call('POST', '/api/market/notice/ack', {}); if (MK.cat) MK.cat.notice = true; } catch (e) { put(say, inlineError(e)); return; }
        await end(true);
      };
      sheet({ title: t('Before you publish'), onClose: () => { if (!done) { done = true; resolve(false); } },
        body: [h('div', { class: 'pad stack', 'data-notice': '' }, h('p', { class: 'mk-notice' }, text), say, btn(t('I understand'), yes, { kind: 'pri' }), btn(t('Not now'), () => end(false)))] });
    });
  }
  /** Publish the catalog (the notice first, once): → true when it is published. */
  async function marketPublish() {
    if (!await noticeGate()) { toast(t('Not published')); return false; }
    try {
      const r = await backend.call('POST', '/api/market/publish', {});
      await marketNow(true);
      const capped = (r?.refused ?? []).some((x) => x.check === 'listing_cap');
      toast(capped ? t('Published, some categories left out: the relay keeps 20 for a free identity') : t('Published · found while you are online'));
      return true;
    } catch (e) { S.note = e; await refresh(); return false; }
  }
  async function newListing(kind = 'offer') {
    await marketNow(true);
    if (!setupOf()?.name) return go('market-setup', { then: kind });
    return go('market-edit', { kind });
  }
  const entryState = (e) => {
    const st = MK.cat;
    if (!st?.published) return t('Not published');
    if (!(st.rows ?? []).some((r) => r.kind === e.kind && r.code === e.cat)) return t('Not published yet: tap Publish');
    return st.held ? t('Found while you are online') : t('Published · found once connected');
  };

  // ---- the Market tab: My listings (offers and wants), the published state, Requests, Search; New listing
  screen('market', { tab: 'market' }, () => {
    const head = h('div'), body = h('div');
    mount(page({ title: t('Market'), tab: 'market', actions: [ibtn('search', t('Search the market'), () => go('market-search'))], body: [head, body], fab: marketOn() ? fabBtn(t('New listing'), () => newListing()) : null }));
    void marketNow(true).then(() => marketReqs(true)).then(refresh);
    return async () => {
      put(head, statusCards(), noteCard());
      if (!marketOn()) { put(body, empty(t('Market is off'), t('Turn it on to sell and buy: your listings, search, and requests from buyers. The choice follows your profile to your other devices.'), btn(t('Turn on Market'), () => go('set-market'), { kind: 'pri' }))); return; }
      const st = MK.cat, es = entriesOf(), n = pendingN(), cur = curOf();
      if (!st) { put(body, MK.catErr ? h('div', { class: 'card warn' }, inlineError(MK.catErr), h('div', { class: 'btns' }, btn(t('Try again'), () => marketNow(true).then(refresh)))) : h('div', { class: 'list mk-skel', 'aria-busy': 'true' }, [1, 2, 3].map(() => h('div', { class: 'row' }, h('span', { class: 'mk-pic mk-wait' }), h('span', { class: 'mid' }, h('b', null, t('Loading…'))))))); return; }
      const pubLine = st.published ? (st.held ? t('Published · found while you are online') : t('Published · found once connected')) : t('Not published');
      put(body,
        list(row({ compact: true, start: icon('people'), title: t('Requests'), sub: n ? t.n(n, '{n} waits for your answer', '{n} wait for your answer') : (MK.sent ?? []).length ? t.n(MK.sent.length, '{n} sent', '{n} sent') : t('From buyers and sellers'), end: n ? h('span', { class: 'count', 'data-mk-count': '' }, String(n)) : null, chev: true, onclick: () => go('market-requests') }),
          row({ compact: true, start: icon('search'), title: t('Search'), sub: t('What others sell or need, online now'), chev: true, onclick: () => go('market-search') })),
        sec(t('My listings')),
        es.length ? [h('div', { class: 'card', 'data-mk-published': st.published ? (st.held ? 'held' : 'yes') : 'no' }, h('p', null, h('b', null, pubLine)),
          h('p', { class: 'help' }, setupOf()?.hours ? t('Found {hours}, while this app runs.', { hours: hoursText(setupOf().hours) }) : t('Found any time this app runs.')),
          h('div', { class: 'btns' }, st.published ? btn(t('Unpublish'), () => act(() => backend.call('POST', '/api/market/unpublish', {}), () => marketNow(true).then(() => toast(t('Unpublished: buyers no longer find you')))))
            : btn(t('Publish'), () => marketPublish().then(refresh), { kind: 'pri' }))),
        list(es.map((e) => row({ start: coverPic(e), title: e.title, sub: [mkKind(e.kind), priceLine(e, cur), entryState(e)].filter(Boolean).join(' · '), subCls: 'wrap', chev: true, attrs: { 'data-mk-entry': e.id }, onclick: () => go('market-edit', { id: e.id }) })))]
          : h('div', { class: 'list' }, empty(t('Nothing here yet'), t('Add what you sell or need. Buyers find it while this app runs.'), btn(t('Add a listing'), () => newListing(), { kind: 'pri' }))));
    };
  });

  // ---- the seller setup: one question a screen, in the route's field order (PUT /api/market/catalog), "3 of 10"
  const SETUP_STEPS = ['name', 'country', 'vat_id', 'currency', 'monero', 'stripe_link', 'stripe_key', 'coin', 'bank', 'hours'];
  screen('market-setup', {}, (arg) => {
    const o = arg ?? {}, body = h('div'), foot = h('div'), title = h('h1', null, t('Your shop'));
    const W = { i: 0, v: null, say: null, busy: false, built: false };
    mount(page({ who: title, body: [body], foot: [foot], onBack: () => { if (W.i > 0) { W.i--; W.say = null; draw(); } else back(); } }));
    const errP = () => h('p', { class: 'err', role: 'alert', hidden: true });
    let F = null;
    function build(s) {
      const name = input({ autocomplete: 'organization', spellcheck: 'true', maxlength: '80' }), nameE = errP();
      const country = intlSelect(t('Country'), 'region', COUNTRIES_MK, s?.country ?? (COUNTRIES_MK.includes(regionOf()) ? regionOf() : 'DE'));
      const vat = input({ autocapitalize: 'characters', placeholder: t('DE123456789'), maxlength: '15' }), vatE = errP();
      const cur = select(t('Currency'), CURRENCIES.map(([c, n]) => [c, `${c} · ${t(n)}`]), s?.currency ?? regionCurrency());
      const xmrOn = h('input', { type: 'checkbox', role: 'switch', checked: s ? s.monero === 'keeper' : Boolean(keeperHere()), 'aria-label': t('Take Monero') });
      const link = input({ inputmode: 'url', placeholder: t('https://buy.stripe.com/…') }), linkE = errP();
      const key = input({ type: 'password', autocomplete: 'off', placeholder: t('rk_live_…') }), keyE = errP();
      const chain = input({ placeholder: t('bitcoin') }), addr = input({ class: 'mono' }), coinE = errP();
      const iban = input({ autocapitalize: 'characters', class: 'mono' }), bic = input({ autocapitalize: 'characters', class: 'mono' }), bankE = errP();
      name.value = s?.name ?? ''; vat.value = s?.vat_id ?? ''; link.value = s?.stripe_link ?? '';
      chain.value = s?.coin?.chain ?? ''; addr.value = s?.coin?.addr ?? ''; iban.value = s?.bank?.iban ?? ''; bic.value = s?.bank?.bic ?? '';
      const hours = hoursPicker(s ? s.hours ?? null : [toUtc([8, 20])]);
      const bad = (el, e, okv, why) => { e.hidden = okv; e.textContent = okv ? '' : why; el.setAttribute('aria-invalid', okv ? 'false' : 'true'); return okv; };
      for (const [el, e] of [[name, nameE], [vat, vatE], [link, linkE], [key, keyE], [addr, coinE], [chain, coinE], [iban, bankE], [bic, bankE]]) el.addEventListener('input', () => { e.hidden = true; el.setAttribute('aria-invalid', 'false'); });
      F = {
        name: { q: t('What is your shop called?'), nodes: [field(t('Name'), name, t('Buyers see it beside your four words.')), nameE],
          check: () => bad(name, nameE, name.value.trim().length >= 1 && name.value.trim().length <= 80, t('Enter a name, like Corner Roastery')), focus: name },
        country: { q: t('Where do you sell from?'), nodes: [field(t('Country'), country, t('A new listing starts with its standard VAT rate.'))], check: () => true },
        vat_id: { q: t('Your VAT number'), nodes: [field(t('VAT number (optional)'), vat, t('On your invoices. Leave it empty if you have none.')), vatE],
          check: () => bad(vat, vatE, vat.value.trim() === '' || /^[A-Z]{2}[0-9A-Za-z+*.]{2,13}$/.test(vat.value.trim().toUpperCase()), t('Enter it with its country first, like DE123456789')), focus: vat },
        currency: { q: t('Which currency do you sell in?'), nodes: [field(t('Currency'), cur, t('Your prices stay in it; buyers see them as you set them.'))], check: () => true },
        monero: { q: t('Take Monero?'), nodes: () => {
          const here = keeperHere();
          return [h('label', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, t('Take Monero')), h('small', { class: 'wrap' }, here ? t('Found: your keeper is on this device and takes payments for you.') : t('Not found: no keeper on this device. Buyers pay you another way until you add one.'))), h('span', { class: 'switch' }, xmrOn, h('span')))];
        }, check: () => true },
        stripe_link: { q: t('Take cards through Stripe?'), nodes: [field(t('Stripe payment link (optional)'), link, t('Kept for your invoices.')), linkE],
          check: () => bad(link, linkE, link.value.trim() === '' || /^https:\/\/buy\.stripe\.com\/\S{1,200}$/.test(link.value.trim()), t('Enter a link like https://buy.stripe.com/…')), focus: link },
        stripe_key: { q: t('Your Stripe key'), nodes: () => [field(t('Stripe key (optional)'), key, s?.stripe_key === true ? t('One is kept. Type a new one to replace it.') : t('Stays on this device. It lets this app see who paid.')), keyE],
          check: () => bad(key, keyE, key.value.trim() === '' || /^(rk|sk)_(live|test)_[A-Za-z0-9]{8,200}$/.test(key.value.trim()), t('Enter a key that starts with rk_ or sk_')), focus: key },
        coin: { q: t('Take a coin?'), nodes: [field(t('Network (optional)'), chain), field(t('Address (optional)'), addr), coinE],
          check: () => { const c = chain.value.trim().toLowerCase(), a = addr.value.trim(); return bad(addr, coinE, (c === '' && a === '') || (/^[a-z0-9-]{2,20}$/.test(c) && /^[A-Za-z0-9:]{20,120}$/.test(a)), t('Enter both, like bitcoin and its address')); }, focus: chain },
        bank: { q: t('Take bank transfers?'), nodes: [field(t('IBAN (optional)'), iban), field(t('BIC (optional)'), bic), bankE],
          check: () => { const i = iban.value.replace(/\s/g, '').toUpperCase(), b = bic.value.trim().toUpperCase(); return bad(iban, bankE, (i === '' && b === '') || (/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(i) && (b === '' || /^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(b))), t('Enter an IBAN like DE89 3704 0044 0532 0130 00')); }, focus: iban },
        hours: { q: t('When can buyers find you?'), nodes: [hours.node], check: () => hours.check() },
      };
      F.value = () => {
        const c = chain.value.trim().toLowerCase(), a = addr.value.trim(), i = iban.value.replace(/\s/g, '').toUpperCase(), b = bic.value.trim().toUpperCase();
        return { name: name.value.trim(), country: country.value, vat_id: vat.value.trim() ? vat.value.trim().toUpperCase() : null, currency: cur.value, monero: xmrOn.checked ? 'keeper' : null,
          stripe_link: link.value.trim() || null, ...(key.value.trim() ? { stripe_key: key.value.trim() } : s?.stripe_key === true ? {} : { stripe_key: null }),
          coin: c && a ? { chain: c, addr: a } : null, bank: i ? { iban: i, ...(b && { bic: b }) } : null, hours: hours.value(), lang: s?.lang ?? L10N.tag };
      };
    }
    const finish = async () => {
      if (W.busy) return;
      W.busy = true; W.say = null; draw();
      try { await backend.call('PUT', '/api/market/catalog', F.value()); await marketNow(true); } catch (e) { W.say = e; W.busy = false; draw(); return; }
      W.busy = false;
      if (o.then) { toast(t('Your shop is set up')); await swap('market-edit', { kind: o.then }); } else { toast(t('Saved')); await back(); }
    };
    const next = () => { const k = SETUP_STEPS[W.i]; if (!F[k].check()) { F[k].focus?.focus?.(); return; } if (W.i === SETUP_STEPS.length - 1) { void finish(); return; } W.i++; W.say = null; draw(); };
    function draw() {
      if (!F) return;
      const k = SETUP_STEPS[W.i], st = F[k];
      title.textContent = st.q;
      put(body, h('div', { class: 'pad stack', 'data-mk-step': k }, h('p', { class: 'help', 'data-mk-of': '' }, t('{n} of {total}', { n: W.i + 1, total: SETUP_STEPS.length })),
        typeof st.nodes === 'function' ? st.nodes() : st.nodes, inlineError(W.say)));
      put(foot, h('div', { class: 'btns' }, W.i > 0 ? btn(t('Back'), () => { W.i--; W.say = null; draw(); }) : null,
        btn(W.i === SETUP_STEPS.length - 1 ? (W.busy ? t('Saving…') : t('Finish')) : t('Next'), next, { kind: 'pri' })));
    }
    return async () => {
      if (W.built) return;
      await Promise.all([marketNow(), keeperNow()]);
      if (!MK.cat && MK.catErr) { put(body, h('div', { class: 'card warn' }, inlineError(MK.catErr))); return; }
      W.built = true;
      build(setupOf());
      draw();
    };
  });

  // ---- the listing editor (a form; draft kept on this device): every field of design/market.md §2, then Publish
  const draftMk = (id) => `market-draft:${meKey()}:${id ?? 'new'}`;
  const recentKey = () => `market-cats:${meKey()}`;
  const recentCats = () => { try { const x = JSON.parse(prefs.get(recentKey()) ?? '[]'); return Array.isArray(x) ? x.filter((c) => typeof c?.code === 'string').slice(0, 6) : []; } catch { return []; } };
  const useCat = (c) => prefs.set(recentKey(), JSON.stringify([c, ...recentCats().filter((x) => x.code !== c.code)].slice(0, 6)));
  const codeOf = (cat) => String(cat ?? '').replace(/^unspsc:/, '');
  const LEVEL_MK = { segment: t.k('segment'), family: t.k('family'), class: t.k('class'), commodity: t.k('item') };
  screen('market-edit', {}, (arg) => {
    const o = arg ?? {}, body = h('div'), foot = h('div'), title = h('h1', null, o.id ? t('Edit listing') : t('New listing'));
    mount(page({ who: title, body: [body], foot: [foot] }));
    const E = { built: false, busy: false, say: null, cat: null, cover: null, gallery: [], media: null, stickers: [], digital: null, i18n: [], restored: false };
    let F = null;
    const errP = () => h('p', { class: 'err', role: 'alert', hidden: true });
    const saveDraft = () => { if (!F) return; try { prefs.set(draftMk(o.id), JSON.stringify({ at: Date.now(), ...F.read() })); } catch {} };
    const dropDraft = () => prefs.set(draftMk(o.id), null);
    function build() {
      const old = o.id ? entriesOf().find((x) => x.id === o.id) ?? null : null, s = setupOf(), cur = curOf();
      let d = null;
      try { d = JSON.parse(prefs.get(draftMk(o.id)) ?? 'null'); } catch {}
      const src = d ?? (old ? { kind: old.kind, title: old.title, cat: old.cat ? { code: old.cat, label: null } : null, price: old.gross ?? old.gross_max ? textOfCents(old.gross ?? old.gross_max) : '', was: old.badge?.was ? textOfCents(old.badge.was) : '',
        from: old.badge?.from === true, vat: old.vat_rate !== undefined ? String(old.vat_rate) : '', unit: old.unit, qty: old.qty ? String(old.qty) : '', text: old.text ?? '', cover: old.cover ?? null, gallery: old.gallery ?? [], media: old.media ?? null,
        stickers: old.stickers ?? [], digital: old.digital ?? null, settle: old.settle ?? ['prepay'], link: old.access === 'specialist', days: old.link_days ? String(old.link_days) : '', i18n: Object.entries(old.i18n ?? {}).map(([l, v]) => ({ lang: l, title: v.title ?? '', text: v.text ?? '' })) } : null);
      E.restored = d !== null;
      const kind = src?.kind ?? (o.kind === 'want' ? 'want' : 'offer');
      E.cat = src?.cat ?? null; E.cover = src?.cover ?? null; E.gallery = [...(src?.gallery ?? [])]; E.media = src?.media ?? null; E.stickers = [...(src?.stickers ?? [])];
      E.i18n = (src?.i18n ?? []).map((x) => ({ ...x })); E.digital = src?.digital ?? null;
      const changed = () => { saveDraft(); };
      // I sell / I need
      const kindR = radios(t('This listing'), [['offer', t('I sell'), t('An offer: buyers find it')], ['want', t('I need'), t('A want: sellers find it')]], kind, (v) => { F.kind = v; showKind(); changed(); });
      // Title
      const ttl = input({ spellcheck: 'true', maxlength: '120', placeholder: t('Coffee, roasted, 1 kg') }), ttlE = errP();
      ttl.value = src?.title ?? '';
      // Category by word: the route's codes (words → codes offline), last used first; the note once
      const catQ = input({ type: 'search', placeholder: t('coffee'), 'aria-label': t('Find a category'), spellcheck: 'false' }), catE = errP(), catRows = h('div'), catNow = h('div'), catNote = h('p', { class: 'help', 'data-mk-note': '' });
      let catTimer = null, catSeq = 0;
      const catPick = (c) => { E.cat = { code: c.code, label: c.label ?? null }; useCat(E.cat); catE.hidden = true; catQ.value = ''; drawCat([]); changed(); };
      const catRow = (c) => row({ compact: true, title: c.label ?? codeOf(c.code), sub: t('{level} · {code}', { level: c.level ? t(LEVEL_MK[c.level] ?? c.level) : t('item'), code: codeOf(c.code) }), attrs: { 'data-mk-cat': codeOf(c.code), 'aria-pressed': E.cat?.code === c.code ? 'true' : 'false' }, onclick: () => catPick(c) });
      const drawCat = (codes, searched = false) => {
        put(catNow, E.cat ? list(row({ compact: true, start: icon('check'), title: E.cat.label ?? codeOf(E.cat.code), sub: t('Code {code}', { code: codeOf(E.cat.code) }), end: tbtn(t('Change'), () => { E.cat = null; drawCat([]); catQ.focus?.(); changed(); }) })) : null);
        const rec = recentCats().filter((c) => c.code !== E.cat?.code);
        put(catRows, codes.length ? list(codes.map(catRow)) : searched ? h('p', { class: 'help' }, t('No category for this word. Try another, like coffee or nails.'))
          : !E.cat && rec.length ? [h('p', { class: 'sec flush' }, t('Last used')), list(rec.map(catRow))] : null);
      };
      catQ.addEventListener('input', () => {
        clearTimeout(catTimer);
        const q = catQ.value.trim();
        if (!q) { drawCat([]); return; }
        catTimer = setTimeout(async () => {
          const my = ++catSeq;
          try { const r = await backend.call('GET', `/api/market/taxonomy?q=${encodeURIComponent(q)}`); if (my !== catSeq) return; if (r?.note && !catNote.textContent) catNote.textContent = t('Codes from UNSPSC; labels ours.'); drawCat(r?.codes ?? [], true); } catch (e) { if (my === catSeq) put(catRows, inlineError(e)); }
        }, 250);
      });
      // Price, was price, from; VAT; unit; quantity
      const price = input({ inputmode: 'decimal', placeholder: t('18.90') }), priceE = errP(), priceL = h('label', null, ''), priceHelp = h('p', { class: 'help' });
      price.value = src?.price ?? '';
      const was = input({ inputmode: 'decimal', placeholder: t('24.90') }), wasE = errP();
      was.value = src?.was ?? '';
      const fromBox = h('input', { type: 'checkbox', checked: src?.from === true, 'aria-label': t('A starting price') });
      const vat = input({ inputmode: 'decimal', maxlength: '4' }), vatE = errP();
      vat.value = src?.vat ?? (vatStd() !== null ? t.num(vatStd()) : '');
      const unit = select(t('Unit'), UNITS_MK.map(([v, l]) => [v, t(l)]), src?.unit ?? 'piece');
      const qty = input({ inputmode: 'numeric' }), qtyE = errP();
      qty.value = src?.qty ?? '';
      // Description with the formatting bar and its counter
      const text = h('textarea', { rows: 6, spellcheck: 'true', 'aria-label': t('Description') }), count = h('p', { class: 'help mk-count', 'aria-live': 'polite' }), textE = errP();
      text.value = src?.text ?? '';
      const counted = () => { const n = [...text.value].length; count.textContent = t('{n} of {max}', { n: t.num(n), max: t.num(2000) }); count.className = `help mk-count${n > 2000 ? ' err' : ''}`; };
      text.addEventListener('input', () => { counted(); textE.hidden = true; changed(); });
      counted();
      // Cover, gallery, stickers, clip, digital file: picked, made small enough, kept by the page
      const coverIn = fileInput('image/*', t('A cover picture')), galIn = fileInput('image/*', t('Pictures'), true), stIn = fileInput('image/png,image/webp,image/jpeg', t('A sticker')), clipIn = fileInput(CLIP_TYPES.join(','), t('A clip')), digIn = fileInput('*/*', t('A file'));
      const coverBox = h('div'), galBox = h('div'), stBox = h('div'), clipBox = h('div'), digBox = h('div'), mediaSay = h('div');
      const busyNote = (tx) => put(mediaSay, h('p', { class: 'help', role: 'status' }, spinner(), ' ', tx));
      const mediaErr = (e) => put(mediaSay, inlineError(e?.check ? e : { message: e?.message ?? String(e) }));
      const drawMedia = () => {
        put(coverBox, E.cover ? h('div', { class: 'mk-strip' }, h('span', { class: 'mk-tile' }, h('span', { class: 'mk-pic' }, h('img', { src: photoSrc(E.cover), alt: t('Cover') })), ibtn('x', t('Remove the cover'), () => { E.cover = null; drawMedia(); changed(); }, 'mk-rm')))
          : btn(t('Add photo'), () => coverIn.click(), { ic: 'image' }));
        put(galBox, h('div', { class: 'mk-strip' }, E.gallery.map((a, i) => h('span', { class: 'mk-tile' }, assetPic(a, t('Picture {n}', { n: i + 1 })), ibtn('x', t('Remove picture {n}', { n: i + 1 }), () => { E.gallery.splice(i, 1); drawMedia(); changed(); }, 'mk-rm')))),
          E.gallery.length < 8 ? btn(t('Add pictures'), () => galIn.click(), { ic: 'image' }) : null, h('p', { class: 'help' }, t.n(E.gallery.length, '{n} of 8 pictures', '{n} of 8 pictures')));
        put(stBox, h('div', { class: 'mk-strip' }, E.stickers.map((a, i) => h('span', { class: 'mk-tile sm' }, assetPic(a, t('Sticker {n}', { n: i + 1 }), 'mk-pic sm'), ibtn('x', t('Remove sticker {n}', { n: i + 1 }), () => { E.stickers.splice(i, 1); drawMedia(); changed(); }, 'mk-rm')))),
          E.stickers.length < 4 ? btn(t('Add a sticker'), stickerSheet) : null, h('p', { class: 'help' }, t('Up to 4, shown on your card.')));
        put(clipBox, E.media ? list(row({ compact: true, start: icon('play'), title: t('Preview clip'), sub: kb(E.media.size), end: tbtn(t('Remove'), () => { E.media = null; drawMedia(); changed(); }) }))
          : btn(t('Add a clip'), () => clipIn.click(), { ic: 'play' }));
        put(digBox, E.digital ? list(row({ compact: true, start: icon('file'), title: E.digital.name, sub: [t('Digital'), kb(E.digital.size)].join(' · '), end: tbtn(t('Remove'), () => { E.digital = null; drawMedia(); changed(); }) }))
          : btn(t('Add a file'), () => digIn.click(), { ic: 'file' }));
      };
      const pickOne = (inp, fn) => inp.addEventListener('change', () => { const fs = [...(inp.files ?? [])]; inp.value = ''; if (fs.length) void fn(fs); });
      pickOne(coverIn, async ([f]) => {
        busyNote(t('Making the cover…'));
        try { const p = await pictureBytes(f, { max: 24 * 1024, side: 480, types: ['image/jpeg', 'image/webp'] }); const r = await backend.call('POST', '/api/market/assets', { cover: true, data: b64(p.bytes), name: String(f.name ?? 'cover').slice(0, 255) }); E.cover = r.cover; put(mediaSay); } catch (e) { mediaErr(e); }
        drawMedia(); changed();
      });
      pickOne(galIn, async (fs) => {
        for (const f of fs.slice(0, 8 - E.gallery.length)) {
          busyNote(t('Adding {name}…', { name: f.name ?? '' }));
          try { const p = await pictureBytes(f, { max: 512 * 1024, side: 1600, types: f.type === 'image/png' ? ['image/png', 'image/jpeg'] : ['image/jpeg', 'image/webp'] }); E.gallery.push(await putAsset(p.type, p.bytes)); put(mediaSay); } catch (e) { mediaErr(e); break; }
        }
        drawMedia(); changed();
      });
      pickOne(stIn, async ([f]) => {
        busyNote(t('Adding the sticker…'));
        try { const p = await pictureBytes(f, { max: 32 * 1024, side: 256, types: ['image/png', 'image/webp', 'image/jpeg'] }); E.stickers.push(await putAsset(p.type, p.bytes)); put(mediaSay); } catch (e) { mediaErr(e); }
        drawMedia(); changed();
      });
      pickOne(clipIn, async ([f]) => {
        if (!CLIP_TYPES.includes(f.type)) { mediaErr({ message: t('A clip is an MP4 or WebM video, or Ogg or MP3 sound.') }); return; }
        if (f.size > 2 * 1024 * 1024) { mediaErr({ message: t('A clip is at most 2 MB: pick a shorter one.') }); return; }
        const sec_ = await clipSeconds(f);
        if (sec_ !== null && sec_ > 20.5) { mediaErr({ message: t('A clip is at most 20 seconds: pick a shorter one.') }); return; }
        busyNote(t('Adding the clip…'));
        try { E.media = await putAsset(f.type, new Uint8Array(await f.arrayBuffer())); put(mediaSay); } catch (e) { mediaErr(e); }
        drawMedia(); changed();
      });
      pickOne(digIn, async ([f]) => {
        busyNote(t('Adding {name}…', { name: f.name ?? '' }));
        if (f.size > 64 * 1024 * 1024) { mediaErr({ message: t('A digital file is at most 64 MB.') }); return; }
        try { const a = await backend.call('POST', '/api/market/assets', { digital: true, type: f.type || 'application/octet-stream', data: b64(new Uint8Array(await f.arrayBuffer())) }); E.digital = { ...a, name: String(f.name || 'file').replace(/[\\/]/g, '_').slice(0, 120) }; put(mediaSay); } catch (e) { mediaErr(e); }
        drawMedia(); changed();
      });
      // The sticker sheet: the 12 badges, or Upload your own (≤ 32 KB)
      function stickerSheet() {
        const say = h('div');
        sheet({ title: t('Add a sticker'), body: [h('div', { class: 'mk-stickers', role: 'group', 'aria-label': t('Stickers') }, STICKER_SET.map(([e, label]) => h('button', { type: 'button', class: 'mk-sticker', 'aria-label': t(label), 'data-sticker': e,
          onclick: async () => {
            put(say, h('p', { class: 'help', role: 'status' }, spinner(), ' ', t('Adding the sticker…')));
            try { E.stickers.push(await putAsset('image/png', await stickerPng(e))); await closeSheet(); drawMedia(); changed(); } catch (x) { put(say, inlineError(x?.check ? x : { message: x?.message ?? String(x) })); }
          } }, h('span', { 'aria-hidden': 'true' }, e), h('small', null, t(label))))),
        h('div', { class: 'pad stack' }, say, btn(t('Upload your own'), () => { void closeSheet().then(() => stIn.click()); }), h('p', { class: 'help' }, t('A picture of at most 32 KB.')))] });
      }
      // Payment ticks (design/market.md §7)
      const settleBoxes = SETTLES.map(([v, l]) => [v, h('input', { type: 'checkbox', checked: (src?.settle ?? ['prepay']).includes(v), 'aria-label': t(l) }), l]);
      const settleE = errP();
      for (const [, b] of settleBoxes) b.addEventListener('change', () => { settleE.hidden = true; changed(); });
      // Services: a specialist linked once paid, for so many days
      const linkBox = h('input', { type: 'checkbox', role: 'switch', checked: src?.link === true, 'aria-label': t('Link them to a specialist once paid') }), days = input({ inputmode: 'numeric', maxlength: '3', placeholder: t('30') }), daysE = errP();
      days.value = src?.days ?? '';
      const svcBox = h('div');
      // Language and translations
      const lang = intlSelect(t('Language'), 'language', LANGS_MK, MK.cat?.catalog?.lang ?? setupOf()?.lang ?? L10N.tag);
      const trBox = h('div');
      const drawTr = () => put(trBox, E.i18n.map((x, i) => {
        const l = intlSelect(t('Translation language'), 'language', LANGS_MK, x.lang), tt = input({ spellcheck: 'true', maxlength: '120' }), tx = h('textarea', { rows: 3, spellcheck: 'true' });
        tt.value = x.title; tx.value = x.text;
        l.addEventListener('change', () => { x.lang = l.value; changed(); }); tt.addEventListener('input', () => { x.title = tt.value; changed(); }); tx.addEventListener('input', () => { x.text = tx.value; changed(); });
        return h('div', { class: 'card mk-tr', 'data-mk-tr': String(i) }, field(t('Translation language'), l), field(t('Title in it'), tt), field(t('Description in it'), tx),
          h('div', { class: 'btns' }, btn(t('Remove this translation'), () => { E.i18n.splice(i, 1); drawTr(); changed(); }, { kind: 'ghost' })));
      }), E.i18n.length < 5 ? list(row({ compact: true, start: icon('plus'), title: t('Add a translation'), sub: t('Buyers who read another language see it in theirs'), onclick: () => { E.i18n.push({ lang: LANGS_MK.find((l) => l !== lang.value && !E.i18n.some((x) => x.lang === l)) ?? 'en', title: '', text: '' }); drawTr(); changed(); } })) : null);
      const hours = hoursPicker(setupOf()?.hours ?? null, changed);
      // Validation: on leaving a field (never while typing it the first time); a tap on Publish shows every one, the first scrolled to
      const bad = (el, e, okv, why) => { e.hidden = okv; e.textContent = okv ? '' : why; el.setAttribute?.('aria-invalid', okv ? 'false' : 'true'); return okv; };
      const V = {
        title: () => bad(ttl, ttlE, ttl.value.trim().length >= 1 && [...ttl.value].length <= 120, t('Enter a title, like Coffee, roasted, 1 kg')),
        cat: () => bad(catQ, catE, Boolean(E.cat), t('Pick a category: type a word like coffee, then tap one')),
        price: () => bad(price, priceE, F.kind === 'want' ? price.value.trim() === '' || centsOfText(price.value) !== null : centsOfText(price.value) !== null, t(PRICE_HINT)),
        was: () => { const w = was.value.trim(), c = centsOfText(price.value); return bad(was, wasE, F.kind === 'want' || w === '' || (centsOfText(w) !== null && (c === null || BigInt(centsOfText(w)) > BigInt(c))), t('Enter the earlier price, above today\'s, like 24.90')); },
        vat: () => bad(vat, vatE, (F.kind === 'want' && vat.value.trim() === '') || VAT_RE.test(vat.value.trim()), t('Enter the VAT rate in percent, like 19 or 25.5')),
        qty: () => bad(qty, qtyE, qty.value.trim() === '' || (/^\d{1,9}$/.test(qty.value.trim()) && Number(qty.value) >= 1), t('Enter a whole number, like 20')),
        text: () => bad(text, textE, [...text.value].length <= 2000, t('Make it shorter: at most 2,000 characters')),
        settle: () => bad(settleBoxes[0][1], settleE, settleBoxes.some(([, b]) => b.checked), t('Tick at least one way to pay')),
        days: () => bad(days, daysE, !linkBox.checked || !['hour', 'task'].includes(unit.value) || (/^\d{1,3}$/.test(days.value.trim()) && Number(days.value) >= 1 && Number(days.value) <= 365), t('Enter the days, from 1 to 365')),
        hours: () => hours.check(),
      };
      const ORDER = [['title', ttl], ['cat', catQ], ['price', price], ['was', was], ['vat', vat], ['qty', qty], ['text', text], ['settle', settleBoxes[0][1]], ['days', days], ['hours', null]];
      for (const [k, el] of [['title', ttl], ['price', price], ['was', was], ['vat', vat], ['qty', qty], ['days', days]]) {
        el.addEventListener('blur', () => { V[k](); });
        el.addEventListener('input', () => { const e = { title: ttlE, price: priceE, was: wasE, vat: vatE, qty: qtyE, days: daysE }[k]; if (!e.hidden) { e.hidden = true; el.setAttribute('aria-invalid', 'false'); } changed(); });
      }
      fromBox.addEventListener('change', changed); unit.addEventListener('change', () => { showKind(); changed(); }); linkBox.addEventListener('change', () => { showKind(); changed(); });
      lang.addEventListener('change', changed);
      const priceRow = h('div'), offerOnly = h('div', { class: 'stack' });
      function showKind() {
        const want = F.kind === 'want';
        priceL.textContent = want ? t('Up to (optional)') : t('Price');
        priceHelp.textContent = want ? t('The most you would pay, tax in. Sellers see it.') : t('Buyers see this price, tax in.');
        offerOnly.hidden = want;
        put(svcBox, ['hour', 'task'].includes(unit.value) ? [h('label', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, t('Link them to a specialist once paid')), h('small', { class: 'wrap' }, t('A service: once paid, your specialist agent gets linked to the buyer for these days.'))), h('span', { class: 'switch' }, linkBox, h('span'))),
          linkBox.checked ? h('div', null, field(t('Specialist link days'), days), daysE) : null] : null);
      }
      priceL.setAttribute('for', price.id || (price.id = `f${++fid}`));
      put(priceRow, h('div', { class: 'field' }, priceL, price, priceHelp), priceE);
      put(offerOnly, h('div', null, field(t('Was (optional)'), was, t('An earlier price, above today\'s: buyers see the saving.')), wasE),
        h('label', { class: 'row compact' }, fromBox, h('span', { class: 'mid' }, h('b', null, t('A starting price')), h('small', { class: 'wrap' }, t('Shown as from 18.90; buyers may offer theirs')))));
      F = { kind, read: () => ({ kind: F.kind, title: ttl.value, cat: E.cat, price: price.value, was: was.value, from: fromBox.checked, vat: vat.value, unit: unit.value, qty: qty.value, text: text.value, cover: E.cover, gallery: E.gallery, media: E.media,
        stickers: E.stickers, digital: E.digital, settle: settleBoxes.filter(([, b]) => b.checked).map(([v]) => v), link: linkBox.checked, days: days.value, i18n: E.i18n }),
      check: () => { const bads = ORDER.filter(([k]) => !V[k]()); return bads.length ? bads[0] : null; },
      // The entry as the route takes it: price as typed (the route turns it to cents, or says "Enter a price like 18.90")
      entry: (forPut) => {
        const want = F.kind === 'want', gone = (x) => (forPut ? null : undefined), w = was.value.trim(), q = qty.value.trim();
        const e = { kind: F.kind, cat: E.cat.code, title: ttl.value.trim(), unit: unit.value,
          ...(want ? { gross: gone(), ...(price.value.trim() ? { price_max: price.value.trim() } : { gross_max: gone() }) } : { price: price.value.trim(), gross_max: gone() }),
          vat_rate: vat.value.trim() === '' ? gone() : Number(vat.value.trim().replace(',', '.')), qty: q ? Number(q) : gone(),
          settle: settleBoxes.filter(([, b]) => b.checked).map(([v]) => v),
          badge: !want && w ? { was: centsOfText(w) } : !want && fromBox.checked ? { from: true } : gone(),
          digital: !want && E.digital ? { sha256: E.digital.sha256, size: E.digital.size, type: E.digital.type, name: E.digital.name } : gone(),
          text: text.value.trim() ? text.value : gone(), cover: E.cover ?? gone(), gallery: E.gallery.length ? E.gallery : gone(), media: E.media ?? gone(), stickers: E.stickers.length ? E.stickers : gone(),
          access: linkBox.checked && ['hour', 'task'].includes(unit.value) ? 'specialist' : gone(), link_days: linkBox.checked && ['hour', 'task'].includes(unit.value) ? Number(days.value) : gone(),
          i18n: E.i18n.filter((x) => x.title.trim() || x.text.trim()).length ? Object.fromEntries(E.i18n.filter((x) => x.title.trim() || x.text.trim()).map((x) => [x.lang, { ...(x.title.trim() && { title: x.title.trim() }), ...(x.text.trim() && { text: x.text }) }])) : gone() };
        return Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined));
      },
      lang, hours, priceE, price };
      showKind(); drawMedia(); drawCat([]); drawTr();
      for (const inp of [coverIn, galIn, stIn, clipIn, digIn]) void inp;
      E.nodes = [
        E.restored ? h('div', { class: 'card soft', 'data-mk-draft': '' }, h('p', null, t('Draft restored')), h('div', { class: 'btns' }, btn(t('Discard the draft'), () => { dropDraft(); E.built = false; void refresh(); }, { kind: 'ghost' }))) : null,
        h('div', { class: 'pad stack' },
          h('div', null, h('p', { class: 'sec flush' }, t('This listing')), kindR),
          h('div', null, field(t('Title'), ttl), ttlE),
          h('div', { 'data-mk-field': 'cat' }, field(t('Category'), catQ, t('Type a word, then tap a category.')), catE, catNow, catRows, catNote),
          priceRow, offerOnly,
          h('div', null, field(t('VAT rate (%)'), vat, vatStd() !== null ? t('Standard rate in your country: {n} %', { n: t.num(vatStd()) }) : t('Percent, inside the price.')), vatE),
          field(t('Unit'), unit),
          h('div', null, field(t('Quantity (optional)'), qty), qtyE),
          h('div', { class: 'field' }, h('label', { for: text.id || (text.id = `f${++fid}`) }, t('Description')), fmtBar(text, () => { counted(); changed(); }), text, count, textE),
          h('div', null, h('p', { class: 'sec flush' }, t('Cover')), coverBox, h('p', { class: 'help' }, t('Shown on the card. Made small here, about 24 KB.'))),
          h('div', null, h('p', { class: 'sec flush' }, t('Gallery')), galBox),
          h('div', null, h('p', { class: 'sec flush' }, t('Stickers')), stBox),
          h('div', null, h('p', { class: 'sec flush' }, t('Preview clip')), clipBox, h('p', { class: 'help' }, t('Up to 20 seconds and 2 MB, video or sound.'))),
          mediaSay,
          h('div', null, h('p', { class: 'sec flush' }, t('Payment')), h('div', { class: 'list' }, settleBoxes.map(([, b, l]) => h('label', { class: 'row compact' }, b, h('span', { class: 'mid' }, h('b', null, t(l)))))), settleE),
          h('div', null, h('p', { class: 'sec flush' }, t('Reachable hours')), hours.node),
          h('div', null, h('p', { class: 'sec flush' }, t('Digital file')), digBox, h('p', { class: 'help' }, t('Buyers see its name, size and type, never the file. Send it in the chat once paid: delivery on payment comes later.'))),
          svcBox,
          h('div', null, field(t('Language'), lang, t('The language this listing is written in.')), trBox),
          o.id ? btn(t('Delete this listing'), () => removeIt(old), { kind: 'danger' }) : null,
          coverIn, galIn, stIn, clipIn, digIn)];
    }
    async function removeIt(old) {
      if (!await ask({ title: t('Delete {title}?', { title: old?.title ?? '' }), text: t('Buyers no longer find it.'), yes: t('Delete listing'), no: t('Keep it') })) return;
      try { await backend.call('DELETE', `/api/market/entries/${o.id}`); dropDraft(); await marketNow(true); toast(t('Listing deleted')); await back(); } catch (e) { E.say = e; void refresh(); }
    }
    // Publish: every field checked (the first missing one scrolled to), the notice once, the entry saved, the catalog published.
    async function publish() {
      if (E.busy) return;
      const first = F.check();
      if (first) { const el = first[1]; el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); el?.focus?.({ preventScroll: true }); return; }
      E.busy = true; E.say = null; drawFoot();
      try {
        if (!await noticeGate()) { toast(t('Not published: your draft is kept')); return; }
        const s = setupOf(), hv = F.hours.value(), lv = F.lang.value;
        if (JSON.stringify(hv) !== JSON.stringify(s?.hours ?? null) || lv !== (MK.cat?.catalog?.lang ?? s?.lang)) await backend.call('PUT', '/api/market/catalog', { hours: hv, lang: lv });
        if (o.id) await backend.call('PUT', `/api/market/entries/${o.id}`, F.entry(true)); else await backend.call('POST', '/api/market/entries', F.entry(false));
        dropDraft();
        const p = await backend.call('POST', '/api/market/publish', {});
        await marketNow(true);
        toast((p?.refused ?? []).some((x) => x.check === 'listing_cap') ? t('Published, some categories left out: the relay keeps 20 for a free identity') : t('Published · found while you are online'));
        if (S.stack.length > 1 && S.stack[S.stack.length - 2]?.view === 'market') await back(); else await swap('market');
      } catch (e) {
        if (e?.check === 'market_price') { F.priceE.hidden = false; F.priceE.textContent = t(PRICE_HINT); F.price.setAttribute('aria-invalid', 'true'); F.price.scrollIntoView?.({ block: 'center' }); F.price.focus?.({ preventScroll: true }); }
        else E.say = e;
      } finally { E.busy = false; drawFoot(); void refresh(); }
    }
    function drawFoot() { put(foot, E.say ? inlineError(E.say) : null, btn(E.busy ? t('Publishing…') : t('Publish'), publish, { kind: 'pri' })); }
    return async () => {
      if (E.built) return;
      await marketNow();
      if (!MK.cat) { put(body, MK.catErr ? h('div', { class: 'card warn' }, inlineError(MK.catErr)) : h('p', { class: 'pad muted' }, t('Loading…'))); return; }
      if (!setupOf()?.name) { put(body, empty(t('Set up your shop first'), t('Your name, country and currency go on every listing.'), btn(t('Set up my shop'), () => swap('market-setup', { then: o.kind ?? 'offer' }), { kind: 'pri' }))); put(foot); return; }
      E.built = true;
      build();
      put(body, E.nodes);
      drawFoot();
    };
  });

  // ---- Search: words → categories → the sellers online asked once each (synchronous, up to 20 s); cards; an entry on tap
  const titleIn = (e) => e.i18n?.[L10N.tag]?.title ?? e.title;
  const textIn = (e) => e.i18n?.[L10N.tag]?.text ?? e.text;
  // seller: the seller's name under the card opens their profile (design/profile.md §5); a profile's own tabs leave it out.
  function resultCard(r, { seller = true } = {}) {
    const e = r.entry, cur = r.seller?.currency ?? 'EUR', bd = badgeText(e), other = r.lang !== L10N.tag && !(r.langs ?? []).includes(L10N.tag);
    MK.results.set(`${r.ask} ${e.id}`, r);
    sellerSeen(r.did, r.ask, r.seller?.name);
    const card = resultCardOf(r, e, cur, bd, other);
    return seller && r.did ? h('div', { class: 'mk-result' }, card, h('button', { type: 'button', class: 'tb mk-seller', 'data-mk-seller': r.did, onclick: () => go('profile', { did: r.did, ...(r.seller?.name && { name: r.seller.name }) }) }, icon('me'), t('See {name}\'s profile', { name: r.seller?.name ?? words4(r.words)[0] ?? '' }))) : card;
  }
  function resultCardOf(r, e, cur, bd, other) {
    return h('button', { type: 'button', class: 'card tap mk-card', 'data-mk-result': e.id, onclick: () => go('market-entry', { ask: r.ask, id: e.id }) },
      coverPic(e, 'mk-pic lg'),
      h('span', { class: 'mid' }, h('b', null, titleIn(e)),
        h('span', { class: 'mk-price' }, priceLine(e, cur), bd ? h('span', { class: 'tag mk-badge' }, bd) : null),
        (e.stickers ?? []).length ? h('span', { class: 'mk-strip sm' }, e.stickers.map((a, i) => assetPic(a, t('Sticker {n}', { n: i + 1 }), 'mk-pic xs'))) : null,
        h('small', null, r.seller?.name ?? '', ' · ', h('span', { class: 'wline' }, wordsLine(r.words))),
        h('small', { class: 'mk-meta' }, h('span', { class: 'tag', 'data-mk-trust': 'new' }, t('Trust: new')), ' ', h('span', { class: 'ok' }, t('online now')),
          other ? [' · ', h('span', { 'data-mk-lang': r.lang }, t('in {language}', { language: intlName('language', r.lang) }))] : null)));
  }
  screen('market-search', {}, () => {
    const body = h('div'), res = h('div', { 'aria-live': 'polite' }), Q = MK.search;
    mount(page({ title: t('Search the market'), body: [body, res] }));
    const q = input({ type: 'search', placeholder: t('coffee, nails, translation'), spellcheck: 'false', enterkeyhint: 'search' }), qE = h('p', { class: 'err', role: 'alert', hidden: true });
    q.value = Q.q;
    const run = async () => {
      const words = q.value.trim();
      if (!words) { qE.hidden = false; qE.textContent = t('Type what you look for, like coffee'); q.focus?.(); return; }
      qE.hidden = true; Q.q = words; Q.busy = true; Q.error = null; Q.res = null; void refresh();
      try { Q.res = await backend.call('GET', `/api/market/search?q=${encodeURIComponent(words)}&kind=${Q.kind}`); Q.at = Date.now(); }
      catch (e) { if (e?.check === 'market_cat') { qE.hidden = false; qE.textContent = t('No category for this word. Try another, like coffee or nails.'); } else Q.error = e; }
      Q.busy = false; void refresh();
    };
    q.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault?.(); void run(); } });
    q.addEventListener('input', () => { qE.hidden = true; });
    const kindBox = h('div');
    const drawKind = () => put(kindBox, radios(t('Search for'), [['offer', t('I need'), t('Find what others sell')], ['want', t('I sell'), t('Find who needs it')]], Q.kind, (v) => { Q.kind = v; Q.res = null; void refresh(); }));
    const clear = () => { Q.q = ''; Q.res = null; Q.error = null; Q.kind = 'offer'; q.value = ''; qE.hidden = true; drawKind(); q.focus?.(); void refresh(); };
    drawKind();
    put(body, h('div', { class: 'pad stack' }, h('div', null, field(t('What are you looking for?'), q), qE), kindBox, btn(t('Search'), run, { kind: 'pri', ic: 'search' })));
    return () => {
      if (Q.busy) {
        put(res, h('p', { class: 'pad help', role: 'status' }, spinner(), ' ', t('Asking the sellers online. Up to 20 seconds.')),
          [1, 2, 3].map(() => h('div', { class: 'card mk-card mk-skel', 'aria-hidden': 'true' }, h('span', { class: 'mk-pic lg mk-wait' }), h('span', { class: 'mid' }, h('b', { class: 'mk-line' }), h('small', { class: 'mk-line short' })))));
        return;
      }
      if (Q.error) { put(res, h('div', { class: 'card warn' }, inlineError(Q.error), h('div', { class: 'btns' }, btn(t('Search again'), run)))); return; }
      if (!Q.res) { put(res); return; }
      const rs = Q.res.results ?? [], later = (Q.res.failed ?? []).some((f) => f.check === 'market_later'), other = (Q.res.failed ?? []).filter((f) => f.ask && f.check !== 'market_later').length;
      put(res,
        later ? h('div', { class: 'card warn', 'data-mk-later': '' }, h('p', null, t('Some sellers are busy, try again in a few minutes'))) : null,
        other ? h('p', { class: 'pad help' }, t.n(other, '{n} seller did not answer in time.', '{n} sellers did not answer in time.')) : null,
        rs.length ? [h('p', { class: 'sec' }, t.n(rs.length, '{n} found', '{n} found')), rs.map(resultCard)]
          : h('div', { class: 'list', 'data-mk-zero': '' }, empty(Q.kind === 'want' ? t('Nobody online needs this now.') : t('Nobody online sells this now.'), t('Sellers show while their app runs. Try again later, or other words.'),
            btn(t('Search again'), run, { kind: 'pri' }), btn(t('Clear filters'), clear))));
    };
  });

  // ---- an entry: gallery (grey frames while fetched), the description, clip, price, VAT, payment; Request contact
  async function entryOf(ask, id) {
    const hit = MK.results.get(`${ask} ${id}`);
    if (hit) return hit;
    const r = await backend.call('POST', '/api/market/fetch', { listing: ask });
    const c = r.catalog;
    sellerSeen(c.did, ask, c.seller?.name);
    for (const e of c.entries) MK.results.set(`${ask} ${e.id}`, { ask, did: c.did, words: r.words, seller: c.seller, lang: c.lang, langs: [c.lang, ...Object.keys(e.i18n ?? {})], rev: c.rev, entry: e, online: true, hours: c.hours });
    return MK.results.get(`${ask} ${id}`) ?? null;
  }
  screen('market-entry', {}, (arg) => {
    const o = arg ?? {}, body = h('div'), foot = h('div'), title = h('h1', null, t('Listing'));
    mount(page({ who: title, body: [body], foot: [foot] }));
    const V = { r: null, err: null, assets: null, asked: false, missing: [] };
    const load = async () => { try { V.r = await entryOf(o.ask, o.id); V.err = null; } catch (e) { V.err = e; } await refresh(); };
    const fetchAssets = async (e) => {
      const want = [...(e.gallery ?? []), ...(e.media ? [e.media] : []), ...(e.stickers ?? [])].map((a) => a.sha256);
      if (!want.length || V.asked) return;
      V.asked = true;
      try { const r = await backend.call('POST', '/api/market/fetch', { listing: o.ask, want }); V.missing = r?.missing ?? []; } catch { V.missing = want; }
      V.assets = true; await refresh();
    };
    void load();
    return async () => {
      await marketReqs();
      if (V.err) { put(body, h('div', { class: 'pad' }, empty(t('This listing is not here now'), t('Its seller is offline, or took it down. Try again while they are online.'), btn(t('Try again'), () => load(), { kind: 'pri' })))); put(foot); return; }
      if (!V.r) { put(body, h('div', { class: 'pad stack', 'aria-busy': 'true' }, h('span', { class: 'mk-pic hero mk-wait' }), h('p', { class: 'help', role: 'status' }, t('Loading…')))); return; }
      const r = V.r, e = r.entry, cur = r.seller?.currency ?? 'EUR', bd = badgeText(e), mine = MK.sent?.find((x) => x.listing === o.ask && x.entry === e.id && x.state === 'sent');
      title.textContent = titleIn(e);
      void fetchAssets(e);
      const frame = (a, i, cls, label = t('Picture {n}', { n: i + 1 })) => (V.assets && !V.missing.includes(a.sha256) ? assetPic(a, label, cls) : h('span', { class: `${cls} mk-wait`, role: 'img', 'aria-label': V.assets ? t('Not here: the seller is offline') : label }));
      // A sound plays in place; a video shows its first frame, a tap plays it full screen (the player).
      const clip = e.media ? (V.assets && !V.missing.includes(e.media.sha256) ? (String(e.media.type).startsWith('audio/') ? (() => { const m = h('audio', { class: 'mk-clip', controls: true, preload: 'metadata', 'aria-label': t('Preview clip') }); void assetUrl(e.media).then((u) => { if (u) m.src = u; }); return m; })()
        : clipTile({ url: () => assetUrl(e.media), type: e.media.type, label: t('Play the preview clip'), title: t('Preview clip') })) : h('span', { class: 'mk-clip mk-wait', role: 'img', 'aria-label': t('Loading the clip') })) : null;
      put(body,
        h('div', { class: 'mk-gallery', role: 'group', 'aria-label': t('Pictures') }, e.cover ? h('span', { class: 'mk-pic hero' }, h('img', { src: photoSrc(e.cover), alt: t('Cover') })) : null, (e.gallery ?? []).map((a, i) => frame(a, i, 'mk-pic hero'))),
        h('div', { class: 'pad stack' },
          h('div', null, h('p', { class: 'mk-bigprice' }, priceLine(e, cur), bd ? h('span', { class: 'tag mk-badge' }, bd) : null),
            e.vat_rate !== undefined ? h('p', { class: 'help' }, t('Includes {n} % VAT', { n: t.num(e.vat_rate) })) : null,
            e.digital ? h('p', { class: 'help', 'data-mk-digital': '' }, t('Digital file · {size} · delivered in the chat after payment', { size: kb(e.digital.size) })) : null,
            e.qty ? h('p', { class: 'help' }, e.kind === 'want' ? t('Needed: {n}', { n: t.num(e.qty) }) : t('Available: {n}', { n: t.num(e.qty) })) : null),
          (e.stickers ?? []).length ? h('div', { class: 'mk-strip' }, e.stickers.map((a, i) => frame(a, i, 'mk-pic sm', t('Sticker {n}', { n: i + 1 })))) : null,
          textIn(e) ? h('div', { class: 'mk-text' }, msgText(textIn(e))) : null,
          clip,
          h('div', null, h('p', { class: 'sec flush' }, t('Payment')), list((e.settle ?? ['prepay']).map((v) => row({ compact: true, title: t(SETTLES.find(([x]) => x === v)?.[1] ?? v) })))),
          h('div', null, h('p', { class: 'sec flush' }, e.kind === 'want' ? t('Buyer') : t('Seller')),
            list(row({ start: avatar('person', r.seller?.name ?? '?'), title: r.seller?.name ?? '', sub: wordsLine(r.words), end: h('span', { class: 'ok' }, t('online now')), chev: true, onclick: () => go('market-seller', { ask: o.ask, did: r.did }) })),
            h('p', { class: 'help' }, t('Trust: new. A trust number from their record comes once there is one.'))),
          mine ? h('div', { class: 'card soft', 'data-mk-sent': '' }, h('p', null, h('b', null, t('Request sent · 7 days'))), h('p', { class: 'help' }, t('Once they accept, a chat with them opens under Chats.'))) : null));
      put(foot, mine ? btn(t('See your requests'), () => go('market-requests')) : btn(e.kind === 'want' ? t('Offer it to them') : t('Request contact'), () => requestSheet(o.ask, r), { kind: 'pri' }));
    };
  });
  /** Request contact: your price if a want or a starting price, how to pay if several; Send → "Request sent · 7 days". */
  function requestSheet(ask, r) {
    const e = r.entry, cur = r.seller?.currency ?? 'EUR', haggle = e.kind === 'want' || e.badge?.from === true, ways = e.settle ?? ['prepay'];
    const price = input({ inputmode: 'decimal', placeholder: t('18.90') }), priceE = h('p', { class: 'err', role: 'alert', hidden: true }), say = h('div');
    if (e.gross ?? e.gross_max) price.value = textOfCents(e.gross ?? e.gross_max);
    let way = ways[0];
    price.addEventListener('input', () => { priceE.hidden = true; });
    const send = async () => {
      if (haggle && centsOfText(price.value) === null) { priceE.hidden = false; priceE.textContent = t(PRICE_HINT); price.focus?.(); return; }
      put(say, h('p', { class: 'help', role: 'status' }, spinner(), ' ', t('Sending…')));
      try {
        await backend.call('POST', '/api/market/request', { listing: ask, entry: e.id, ...(haggle && { gross: centsOfText(price.value) }), ...(ways.length > 1 && { settle: way }) });
        await closeSheet(); toast(t('Request sent · 7 days')); MK.reqAt = 0; await marketReqs(true); await refresh();
      } catch (x) { put(say, inlineError(x)); }
    };
    sheet({ title: e.kind === 'want' ? t('Offer it to them') : t('Request contact'), lead: t('They see your name and four words, and have 7 days to answer. Accepted, you chat.'),
      body: [h('div', { class: 'pad stack', 'data-mk-request': '' }, h('p', null, h('b', null, titleIn(e)), ' · ', priceLine(e, cur)),
        haggle ? h('div', null, field(e.kind === 'want' ? t('Your price, tax in') : t('Your offer, tax in'), price, t('In {currency}.', { currency: cur })), priceE) : null,
        ways.length > 1 ? radios(t('How you pay'), ways.map((v) => [v, t(SETTLES.find(([x]) => x === v)?.[1] ?? v)]), way, (v) => { way = v; }) : null,
        say, btn(t('Send'), send, { kind: 'pri' }))] });
  }
  // A seller's listings (a search's, an entry's, a contact's page: Their listings): their catalog fetched afresh.
  screen('market-seller', {}, (arg) => {
    const o = arg ?? {}, body = h('div'), title = h('h1', null, t('Their listings'));
    mount(page({ who: title, body: [body] }));
    const V = { c: null, err: null };
    const load = async () => { try { const r = await backend.call('POST', '/api/market/fetch', { listing: o.ask }); V.c = r; V.err = null; sellerSeen(r.catalog.did, o.ask, r.catalog.seller?.name); for (const e of r.catalog.entries) MK.results.set(`${o.ask} ${e.id}`, { ask: o.ask, did: r.catalog.did, words: r.words, seller: r.catalog.seller, lang: r.catalog.lang, langs: [r.catalog.lang, ...Object.keys(e.i18n ?? {})], entry: e, online: true }); } catch (e) { V.err = e; } await refresh(); };
    void load();
    return () => {
      if (V.err) { put(body, h('div', { class: 'pad' }, empty(t('Their listings are not here now'), t('A seller\'s listings show only while their app runs. Try again later.'), btn(t('Try again'), () => load(), { kind: 'pri' })))); return; }
      if (!V.c) { put(body, h('p', { class: 'pad help', role: 'status' }, spinner(), ' ', t('Asking them…'))); return; }
      const c = V.c.catalog;
      title.textContent = c.seller?.name ?? t('Their listings');
      put(body, h('p', { class: 'pad wline' }, wordsLine(V.c.words)),
        c.entries.length ? list(c.entries.map((e) => row({ start: coverPic(e), title: titleIn(e), sub: [mkKind(e.kind), priceLine(e, c.seller.currency)].join(' · '), chev: true, onclick: () => go('market-entry', { ask: o.ask, id: e.id }) })))
          : h('div', { class: 'list' }, empty(t('No listings'), t('They have nothing listed right now.'), btn(t('Search the market'), () => go('market-search'), { kind: 'pri' }))));
    };
  });

  // ---- Requests: received (Accept, Decline, Block) and sent (their state)
  const reqWho = (r) => contactBy(r.did)?.name ?? words4(r.words).join(' ');
  const reqHead = (r) => (r.kind === 'want' ? t('{who} offers your {title} at {price}', { who: reqWho(r), title: r.title, price: money(r.gross, r.currency) }) : t('{who} wants your {title} at {price}', { who: reqWho(r), title: r.title, price: money(r.gross, r.currency) }));
  const SENT_WORD = { sent: t.k('Waiting for their answer'), paired: t.k('Accepted: the chat is open'), refused: t.k('Declined'), no_answer: t.k('No answer in 7 days') };
  function requestReceived(r) {
    const say = h('div');
    const answer = async (what) => {
      put(say, h('p', { class: 'help', role: 'status' }, spinner(), ' ', what === 'accept' ? t('Accepting…') : t('Sending…')));
      try {
        const x = await backend.call('POST', '/api/market/requests/answer', { id: r.id, answer: what });
        MK.reqAt = 0; await closeSheet(); await marketReqs(true);
        if (what === 'accept') return go('market-pairing', x?.did ?? r.did);
        toast(what === 'block' ? t('Blocked: their requests never reach you again') : x?.told ? t('Declined: they were told') : t('Declined'));
        return refresh();
      } catch (e) { put(say, inlineError(e)); return undefined; }
    };
    const block = async () => {
      await closeSheet();
      if (await ask({ title: t('Block {who}?', { who: reqWho(r) }), text: t('Their requests never reach you again.'), yes: t('Block'), no: t('Cancel') })) {
        try { await backend.call('POST', '/api/market/requests/answer', { id: r.id, answer: 'block' }); MK.reqAt = 0; await marketReqs(true); toast(t('Blocked: their requests never reach you again')); } catch (e) { S.note = e; }
        await refresh();
      }
    };
    const fresh = relayNow() - r.at <= 60;
    sheet({ title: reqHead(r), body: [h('div', { class: 'pad stack', 'data-mk-received': r.id }, h('p', { class: 'wline' }, wordsLine(r.words)),
      h('p', { class: 'help' }, [r.settle ? t(SETTLES.find(([x]) => x === r.settle)?.[1] ?? r.settle) : null, t('Answer {when}', { when: inDays(r.exp) })].filter(Boolean).join(' · ')),
      say, btn(t('Accept'), () => answer('accept'), { kind: 'pri' }), btn(t('Decline'), () => answer('decline')),
      h('p', { class: 'help' }, fresh ? t('Declined now, they are told. After the first minute a decline stays quiet.') : t('A decline stays quiet: they see no answer.')),
      btn(t('Block'), block, { kind: 'danger' }))] });
  }
  screen('market-requests', {}, () => {
    const body = h('div');
    mount(page({ title: t('Requests'), body: [body] }));
    void marketReqs(true).then(refresh);
    return async () => {
      await marketReqs();
      const rs = MK.reqs, sent = MK.sent ?? [];
      if (!rs) { put(body, MK.reqErr ? h('div', { class: 'card warn' }, inlineError(MK.reqErr), h('div', { class: 'btns' }, btn(t('Try again'), () => marketReqs(true).then(refresh)))) : h('p', { class: 'pad help', role: 'status' }, t('Loading…'))); return; }
      const wait = rs.filter((r) => r.state === 'pending'), done = rs.filter((r) => r.state === 'accepted');
      put(body, noteCard(),
        sec(t('Waiting for your answer')),
        wait.length ? list(wait.map((r) => row({ start: avatar('person', reqWho(r)), title: reqHead(r), subCls: 'wrap', sub: [wordsLine(r.words), t('Answer {when}', { when: inDays(r.exp) })].join(' · '), chev: true, attrs: { 'data-mk-req': r.id }, onclick: () => requestReceived(r) })))
          : h('div', { class: 'list' }, empty(t('No requests waiting'), t('Buyers who find your listings ask here. You have 7 days to answer each.'), btn(t('Add a listing'), () => newListing(), { kind: 'pri' }))),
        done.length ? [sec(t('Accepted')), list(done.map((r) => row({ start: avatar('person', reqWho(r)), title: reqHead(r), subCls: 'wrap', sub: contactBy(r.did) ? t('Paired: open the chat') : t('Pairing…'), chev: true, onclick: () => (contactBy(r.did) ? go('chat', r.did) : go('market-pairing', r.did)) })))] : null,
        sec(t('Sent')),
        sent.length ? list(sent.map((x) => row({ start: avatar('person', x.name), title: t('{title} from {name}', { title: x.title, name: x.name }), subCls: 'wrap', attrs: { 'data-mk-sent-row': x.state },
          sub: [money(x.gross, x.currency), t(SENT_WORD[x.state] ?? x.state), x.state === 'sent' ? t('Answer {when}', { when: inDays(x.exp) }) : null].filter(Boolean).join(' · '), chev: x.state === 'paired' && Boolean(contactBy(x.seller)),
          onclick: x.state === 'paired' && contactBy(x.seller) ? () => go('chat', x.seller) : null })))
          : h('div', { class: 'list' }, empty(t('Nothing sent yet'), t('Ask a seller from a listing: Request contact.'), btn(t('Search the market'), () => go('market-search'), { kind: 'pri' }))));
    };
  });
  // Accepted: the pairing goes on by itself; "Pairing…" until the contact is here, then its chat.
  screen('market-pairing', {}, (did) => {
    const body = h('div');
    mount(page({ title: t('Pairing…'), body: [body] }));
    return () => {
      if (contactBy(did)) { void swap('chat', did); return; }
      const r = (MK.reqs ?? []).find((x) => x.did === did);
      put(body, h('div', { class: 'pad stack center' }, h('p', { class: 'lead', role: 'status' }, spinner(), ' ', t('Pairing with {who}…', { who: r ? reqWho(r) : t('them') })),
        h('p', { class: 'help' }, t('The chat opens here by itself. It also shows under Chats once paired.')), btn(t('Back to requests'), () => back())));
    };
  });

  // ---- Settings → Market: the switch; My listings, Requests, your shop's details
  screen('set-market', {}, () => {
    const body = h('div');
    mount(page({ title: t('Market'), body: [body] }));
    if (marketOn()) void marketNow(true).then(refresh);
    return () => {
      const on = marketOn(), st = MK.cat;
      put(body, h('div', { class: 'list' }, toggle(t('Market for {profileName}', { profileName: profileName() }), on ? t('On') : t('Off'), on, (x) => { setMarket(x); if (x) void marketNow(true).then(() => marketReqs(true)).then(refresh); else void refresh(); })),
        h('div', { class: 'pad' }, h('p', { class: 'help' }, t('On: a Market tab to sell and buy from this device. Buyers find your listings only while this app runs.')),
          h('p', { class: 'help' }, t('Off: no Market tab. What you published stays found until you unpublish it.'))),
        on ? [list(row({ compact: true, start: icon('bag'), title: t('My listings'), sub: st ? (st.published ? t('Published') : t('Not published')) : null, chev: true, onclick: () => home('market') }),
          row({ compact: true, start: icon('people'), title: t('Requests'), sub: pendingN() ? t.n(pendingN(), '{n} waits for your answer', '{n} wait for your answer') : null, chev: true, onclick: () => go('market-requests') }),
          row({ compact: true, start: icon('pen'), title: t('Your shop'), sub: setupOf()?.name ?? t('Not set up yet'), chev: true, onclick: () => go('market-setup', setupOf()?.name ? {} : { then: 'offer' }) }))] : null);
    };
  });

  // ================================================================ PROFILE (design/profile.md §5, PROFILE.md, UI-API.md "Profile")
  // My profile (Form: picture, cover, name, about, links, who sees each part; Publish, a draft kept on this device), the story
  // composer (a sheet: text, photos, a clip, who sees it; Post), a profile (Detail: cover, picture, name, its age, about,
  // links; Story, Haves, Wants; Message, Request contact or Keep) and Kept profiles (List). Every part is served from this
  // device while it runs; Everyone also tells strangers when it is online, said under each switch.
  const PF = { me: null, meAt: 0, meErr: null, kept: null, keptErr: null, urls: new Map(), loading: new Map() };
  const storiesNotify = () => prefs.get(`stories-notify:${meKey()}`) === 'on';
  async function profileNow(force = false) {
    if (!force && PF.me && Date.now() - PF.meAt < 5000) return PF.me;
    try { PF.me = await backend.call('GET', '/api/profile'); PF.meErr = null; } catch (e) { PF.meErr = e; }
    PF.meAt = Date.now();
    return PF.me;
  }
  const VIS_PF = [['public', t.k('Everyone with my code or link')], ['contacts', t.k('My contacts')], ['private', t.k('Only me')]];
  const visRank = (v) => VIS_PF.findIndex(([x]) => x === v);
  const deviceWord = () => (LOCAL || SHELL ? 'phone' : 'computer');
  const visHelp = (v) => (v === 'public' ? t('Everyone also learns when this {v} is online.', { v: deviceWord() }) : v === 'contacts' ? t('Your paired contacts, while this {v} is online.', { v: deviceWord() }) : t('Nobody else. It stays on this {v}.', { v: deviceWord() }));
  /** Who sees this: a select of the three (at most as wide as `cap`), its cost said under it. → { node, el }. */
  function visPicker(value, onChange, cap = 'public') {
    const el = select(t('Who sees this'), VIS_PF.filter(([v]) => visRank(v) >= visRank(cap)).map(([v, l]) => [v, t(l)]), visRank(value) >= visRank(cap) ? value : cap);
    const help = h('p', { class: 'help', 'data-vis-help': '' }, visHelp(el.value));
    el.addEventListener('change', () => { help.textContent = visHelp(el.value); onChange(el.value); });
    return { node: h('div', { class: 'pf-vis' }, field(t('Who sees this'), el), help), el };
  }
  /** A profile file by hash as a blob: URL (own or fetched: GET /api/profile/assets), once per page; null when not here. */
  function pfAssetUrl(sha, type) {
    if (PF.urls.has(sha)) return Promise.resolve(PF.urls.get(sha));
    if (PF.loading.has(sha)) return PF.loading.get(sha);
    const p = backend.call('GET', `/api/profile/assets?sha256=${sha}`).then((x) => {
      let u = null;
      try { u = typeof Blob === 'function' && typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(new Blob([unb64(x.data)], { type })) : `data:${type};base64,${x.data}`; } catch {}
      PF.urls.set(sha, u); return u;
    }, () => null).finally(() => PF.loading.delete(sha));
    PF.loading.set(sha, p);
    return p;
  }
  /** A cover in a grey frame of its shape, filled once its bytes are here (fetched first when they are another's). */
  function coverFrame(cover, did = null) {
    const box = h('span', { class: 'pf-cover mk-wait', role: 'img', 'aria-label': t('Cover') });
    if (!cover) { box.className = 'pf-cover pf-none'; return box; }
    void (async () => {
      if (did) { try { await backend.call('POST', '/api/profile/fetch', { did, want: [cover.sha256] }); } catch {} }
      const u = await pfAssetUrl(cover.sha256, cover.type);
      if (u) { box.className = 'pf-cover'; put(box, h('img', { src: u, alt: '' })); }
    })();
    return box;
  }
  /** A picture: the profile's preview, else the letter tile. */
  const pfAvatar = (av, name, size = null) => (av ? h('span', { class: `av pic${size ? ` ${size}` : ''}`, 'aria-hidden': 'true' }, h('img', { src: photoSrc(av), alt: '' })) : avatar('person', name, size));
  const hostOf = (u) => { try { return new URL(u).host; } catch { return u; } };
  const PF_DRAFT = () => `profile-draft:${meKey()}`;
  const STORY_DRAFT = () => `story-draft:${meKey()}`;
  const hasPublic = (vis) => Object.values(vis ?? {}).includes('public');

  // ---- My profile (Form): every field, a draft kept here, the first missing one scrolled to; Publish
  screen('my-profile', {}, () => {
    const body = h('div'), foot = h('div');
    mount(page({ title: t('My profile'), body: [body], foot: [foot] }));
    const E = { built: false, busy: false, say: null, avatar: null, avatarBytes: null, cover: null, links: [], vis: null, restored: false, picChanged: false };
    const errP = () => h('p', { class: 'err', role: 'alert', hidden: true });
    let F = null;
    const saveDraft = () => { if (!F) return; try { prefs.set(PF_DRAFT(), JSON.stringify({ at: Date.now(), ...F.read() })); } catch {} };
    const dropDraft = () => prefs.set(PF_DRAFT(), null);
    function build() {
      const p = PF.me.profile;
      let d = null;
      try { d = JSON.parse(prefs.get(PF_DRAFT()) ?? 'null'); } catch {}
      E.restored = d !== null;
      const src = d ?? { name: p.name, about: p.about, links: p.links, vis: p.visibility, avatar: p.avatar, cover: p.cover };
      E.avatar = src.avatar ?? null; E.cover = src.cover ?? null; E.links = (src.links ?? []).map((l) => ({ ...l })); E.vis = { ...p.visibility, ...(src.vis ?? {}) };
      E.picChanged = d?.picChanged === true;
      const changed = () => saveDraft();
      // Picture and cover
      const avIn = fileInput('image/*', t('A profile picture')), covIn = fileInput('image/*', t('A cover picture'));
      const avBox = h('div'), covBox = h('div'), mediaSay = h('div');
      const mediaErr = (e) => put(mediaSay, inlineError(e?.check ? e : { message: e?.message ?? String(e) }));
      const drawMedia = () => {
        put(avBox, h('div', { class: 'pf-avrow' }, pfAvatar(E.avatar, nameIn.value || profileName(), 'lg'),
          h('div', { class: 'btns' }, btn(E.avatar ? t('Change photo') : t('Add photo'), () => avIn.click(), { ic: 'camera' }), E.avatar ? btn(t('Remove'), () => { E.avatar = null; E.picChanged = true; drawMedia(); changed(); }, { kind: 'ghost' }) : null)));
        put(covBox, E.cover ? h('div', { class: 'stack' }, coverFrame(E.cover), h('div', { class: 'btns' }, btn(t('Change cover'), () => covIn.click(), { ic: 'image' }), btn(t('Remove'), () => { E.cover = null; drawMedia(); changed(); }, { kind: 'ghost' })))
          : btn(t('Add cover'), () => covIn.click(), { ic: 'image' }));
      };
      avIn.addEventListener('change', async () => {
        const f = avIn.files?.[0]; avIn.value = '';
        if (!f) return;
        put(mediaSay, h('p', { class: 'help', role: 'status' }, spinner(), ' ', t('Making the picture…')));
        try { const x = await pictureBytes(f, { max: 24 * 1024, side: 256, types: ['image/jpeg', 'image/webp'] }); E.avatar = (await backend.call('POST', '/api/profile/assets', { kind: 'avatar', data: b64(x.bytes) })).avatar; E.picChanged = true; put(mediaSay); } catch (e) { mediaErr(e); }
        drawMedia(); changed();
      });
      covIn.addEventListener('change', async () => {
        const f = covIn.files?.[0]; covIn.value = '';
        if (!f) return;
        put(mediaSay, h('p', { class: 'help', role: 'status' }, spinner(), ' ', t('Making the cover…')));
        try { const x = await pictureBytes(f, { max: 256 * 1024, side: 1600, types: ['image/jpeg', 'image/webp'] }); E.cover = (await backend.call('POST', '/api/profile/assets', { kind: 'cover', data: b64(x.bytes), type: x.type })).cover; put(mediaSay); } catch (e) { mediaErr(e); }
        drawMedia(); changed();
      });
      // Display name, about
      const nameIn = input({ spellcheck: 'false', autocomplete: 'nickname', placeholder: t('Ana') }), nameE = errP();
      nameIn.value = src.name ?? '';
      const about = h('textarea', { rows: 5, spellcheck: 'true' }), count = h('p', { class: 'help mk-count', 'aria-live': 'polite' }), aboutE = errP();
      about.value = src.about ?? '';
      const counted = () => { const n = [...about.value].length; count.textContent = t('{n} of {max}', { n: t.num(n), max: t.num(500) }); count.className = `help mk-count${n > 500 ? ' err' : ''}`; };
      counted();
      // Links: Label and Link each; Add link up to 5
      const linkBox = h('div');
      const drawLinks = () => put(linkBox, E.links.map((l, i) => {
        const lab = input({ spellcheck: 'false', placeholder: t('Shop') }), url = input({ type: 'url', inputmode: 'url', spellcheck: 'false', placeholder: 'https://…' }), le = errP();
        lab.value = l.label; url.value = l.url;
        lab.addEventListener('input', () => { l.label = lab.value; le.hidden = true; changed(); });
        url.addEventListener('input', () => { l.url = url.value; if (!le.hidden) { le.hidden = true; url.setAttribute('aria-invalid', 'false'); } changed(); });
        url.addEventListener('blur', () => { V.link(i, url, le); });
        l.el = url; l.err = le; l.lab = lab;
        return h('div', { class: 'card pf-link', 'data-pf-link': String(i) }, field(t('Label'), lab), field(t('Link'), url), le,
          h('div', { class: 'btns' }, btn(t('Remove this link'), () => { E.links.splice(i, 1); drawLinks(); changed(); }, { kind: 'ghost' })));
      }), E.links.length < 5 ? btn(t('Add link'), () => { E.links.push({ label: '', url: '' }); drawLinks(); changed(); E.links.at(-1).lab?.focus?.(); }, { ic: 'plus' }) : h('p', { class: 'help' }, t('Up to 5 links.')));
      // Validation: on leaving a field; Publish checks them all, the first scrolled to
      const bad = (el, e, okv, why) => { e.hidden = okv; e.textContent = okv ? '' : why; el.setAttribute?.('aria-invalid', okv ? 'false' : 'true'); return okv; };
      const URL_RE = /^https:\/\/[^\s/?#@]+\.[^\s/?#@]+(?:[/?#]\S*)?$/;
      const V = {
        name: () => bad(nameIn, nameE, [...nameIn.value.trim()].length <= 40, t('Keep the name under 40 characters')),
        about: () => bad(about, aboutE, [...about.value].length <= 500, t('Make it shorter: at most 500 characters')),
        link: (i, el = E.links[i].el, e = E.links[i].err) => { const l = E.links[i]; return bad(el, e, URL_RE.test(String(l.url).trim()) && String(l.label).trim() !== '' && [...l.label.trim()].length <= 40, String(l.label).trim() === '' ? t('Name the link, like Shop') : t('Enter a link like https://example.com')); },
      };
      nameIn.addEventListener('blur', () => V.name());
      nameIn.addEventListener('input', () => { if (!nameE.hidden) { nameE.hidden = true; nameIn.setAttribute('aria-invalid', 'false'); } changed(); });
      about.addEventListener('blur', () => V.about());
      about.addEventListener('input', () => { counted(); if (!aboutE.hidden) aboutE.hidden = true; changed(); });
      const vp = (part, cap) => visPicker(E.vis[part], (v) => { E.vis[part] = v; changed(); }, cap);
      const vProfile = vp('profile'), vStory = vp('story'), vHaves = vp('haves'), vWants = vp('wants');
      const st = PF.me, n = st.stories?.length ?? 0, offers = entriesOf().filter((e) => e.kind === 'offer').length, wants = entriesOf().filter((e) => e.kind === 'want').length;
      F = { read: () => ({ name: nameIn.value, about: about.value, links: E.links.map((l) => ({ label: l.label, url: l.url })), vis: E.vis, avatar: E.avatar, cover: E.cover, picChanged: E.picChanged }),
        check: () => { const order = [[V.name(), nameIn], [V.about(), about], ...E.links.map((l, i) => [V.link(i), l.el])]; return order.find(([okv]) => !okv)?.[1] ?? null; } };
      drawMedia(); drawLinks();
      E.nodes = [
        p.rev === 0 && !E.restored ? h('div', { class: 'card soft', 'data-pf-first': '' }, h('p', null, t('Your profile is empty. Add a name and a photo; contacts see them in their chat list.'))) : null,
        E.restored ? h('div', { class: 'card soft', 'data-pf-draft': '' }, h('p', null, t('Draft restored')), h('div', { class: 'btns' }, btn(t('Discard the draft'), () => { dropDraft(); E.built = false; void refresh(); }, { kind: 'ghost' }))) : null,
        st.published && p.rev > 0 ? h('p', { class: 'pad help', 'data-pf-status': st.held ? 'held' : 'yes' }, st.live ? (st.held ? t('Published · shown while this {v} is online', { v: deviceWord() }) : t('Published · shown once connected')) : t('Published · every part Only me')) : null,
        h('div', { class: 'pad stack' },
          h('div', null, h('p', { class: 'sec flush' }, t('Picture')), avBox, h('p', { class: 'help' }, t('Also your picture in chats.'))),
          h('div', null, h('p', { class: 'sec flush' }, t('Cover')), covBox),
          mediaSay,
          h('div', null, field(t('Display name'), nameIn, t('Shown in chats and on your profile')), nameE),
          h('div', { class: 'field' }, h('label', { for: about.id || (about.id = `f${++fid}`) }, t('About')), fmtBar(about, () => { counted(); changed(); }), about, count, aboutE),
          h('div', null, h('p', { class: 'sec flush' }, t('Links')), linkBox, h('p', { class: 'help' }, t('Opened in the browser, never fetched by the app.'))),
          vProfile.node,
          h('div', { 'data-pf-part': 'story' }, h('p', { class: 'sec flush' }, t('Story')),
            list(row({ compact: true, start: icon('pen'), title: t('Write a post'), onclick: () => storySheet() }),
              row({ compact: true, start: icon('list'), title: t('Your posts'), sub: t.n(n, '{n} post', '{n} posts'), chev: true, onclick: () => go('profile', { did: p.did }) })), vStory.node),
          h('div', { 'data-pf-part': 'haves' }, h('p', { class: 'sec flush' }, t('What I sell')),
            list(row({ compact: true, start: icon('bag'), title: t('From your listings'), sub: t.n(offers, '{n} offer', '{n} offers'), chev: true, onclick: () => (marketOn() ? tab('market') : go('set-market')) })), vHaves.node),
          h('div', { 'data-pf-part': 'wants' }, h('p', { class: 'sec flush' }, t('What I need')),
            list(row({ compact: true, start: icon('bag'), title: t('From your listings'), sub: t.n(wants, '{n} want', '{n} wants'), chev: true, onclick: () => (marketOn() ? tab('market') : go('set-market')) })), vWants.node),
          avIn, covIn)];
    }
    async function publish() {
      if (E.busy) return;
      const first = F.check();
      if (first) { first.scrollIntoView?.({ block: 'center', behavior: 'smooth' }); first.focus?.({ preventScroll: true }); return; }
      E.busy = true; E.say = null; drawFoot();
      try {
        const r = F.read();
        if (hasPublic(r.vis) && !await noticeGate()) { toast(t('Not published: your draft is kept')); return; }
        await backend.call('PUT', '/api/profile', { name: r.name.trim(), about: r.about, links: r.links.map((l) => ({ label: l.label.trim(), url: l.url.trim() })), visibility: r.vis, avatar: r.avatar, cover: r.cover });
        // The picture is the chat picture too (UI-API.md "Pictures").
        if (E.picChanged) { try { await backend.call('POST', '/api/picture', r.avatar ? { of: 'me', type: r.avatar.type, data: r.avatar.data } : { of: 'me', remove: true }); } catch {} }
        dropDraft();
        await profileNow(true);
        toast(PF.me?.live ? t('Published · shown while this {v} is online', { v: deviceWord() }) : t('Saved · every part Only me'));
        await back();
      } catch (e) { E.say = e; } finally { E.busy = false; drawFoot(); }
    }
    function drawFoot() { put(foot, E.say ? inlineError(E.say) : null, btn(E.busy ? t('Publishing…') : t('Publish'), publish, { kind: 'pri' })); }
    return async () => {
      if (E.built) return;
      await Promise.all([profileNow(), marketOn() ? marketNow() : null]);
      if (!PF.me) { put(body, PF.meErr ? h('div', { class: 'card warn' }, inlineError(PF.meErr), h('div', { class: 'btns' }, btn(t('Try again'), () => profileNow(true).then(refresh)))) : h('div', { class: 'pad stack', 'aria-busy': 'true' }, h('span', { class: 'av lg mk-wait' }), h('p', { class: 'help', role: 'status' }, t('Loading…')))); return; }
      E.built = true;
      build();
      put(body, E.nodes);
      drawFoot();
    };
  });

  // ---- the story composer (a sheet): text with the formatting bar, up to 4 photos, a clip, who sees it; Post (or Save, an edit)
  function storySheet(old = null) {
    const p = PF.me?.profile, cap = p?.visibility.story ?? 'contacts';
    const S_ = { photos: [...(old?.photos ?? [])], clip: old?.clip ?? null, vis: old?.vis ?? cap, busy: false };
    let draft = null;
    if (!old) { try { draft = JSON.parse(prefs.get(STORY_DRAFT()) ?? 'null'); } catch {} }
    const text = h('textarea', { rows: 5, spellcheck: 'true', 'data-keep': '' }), count = h('p', { class: 'help mk-count', 'aria-live': 'polite' }), textE = h('p', { class: 'err', role: 'alert', hidden: true });
    text.value = old?.text ?? draft?.text ?? '';
    const counted = () => { const n = [...text.value].length; count.textContent = t('{n} of {max}', { n: t.num(n), max: t.num(2000) }); count.className = `help mk-count${n > 2000 ? ' err' : ''}`; };
    const keep = () => { if (!old) prefs.set(STORY_DRAFT(), text.value.trim() ? JSON.stringify({ text: text.value }) : null); };
    text.addEventListener('input', () => { counted(); if (!textE.hidden) textE.hidden = true; keep(); });
    text.addEventListener('blur', () => { if ([...text.value].length > 2000) { textE.hidden = false; textE.textContent = t('Make it shorter: at most 2,000 characters'); } });
    counted();
    const phIn = fileInput('image/*', t('Photos'), true), clipIn = fileInput(CLIP_TYPES.join(','), t('A clip'));
    const media = h('div'), say = h('div'), post = h('div');
    const mediaErr = (e) => put(say, inlineError(e?.check ? e : { message: e?.message ?? String(e) }));
    const drawMedia = () => put(media,
      h('div', { class: 'mk-strip' }, S_.photos.map((x, i) => h('span', { class: 'mk-tile' }, h('span', { class: 'mk-pic' }, h('img', { src: photoSrc(x.preview), alt: t('Photo {n}', { n: i + 1 }) })), ibtn('x', t('Remove photo {n}', { n: i + 1 }), () => { S_.photos.splice(i, 1); drawMedia(); }, 'mk-rm')))),
      S_.photos.length < 4 ? btn(t('Add photo'), () => phIn.click(), { ic: 'image' }) : null, h('p', { class: 'help' }, t.n(S_.photos.length, '{n} of 4 photos', '{n} of 4 photos')),
      S_.clip ? list(row({ compact: true, start: icon('play'), title: t('Clip'), sub: t('{n} s', { n: S_.clip.secs }), end: tbtn(t('Remove'), () => { S_.clip = null; drawMedia(); }) })) : btn(t('Add clip'), () => clipIn.click(), { ic: 'play' }),
      h('p', { class: 'help' }, t('A clip: up to 20 seconds and 2 MB.')));
    phIn.addEventListener('change', async () => {
      const fs = [...(phIn.files ?? [])]; phIn.value = '';
      for (const f of fs.slice(0, 4 - S_.photos.length)) {
        put(say, h('p', { class: 'help', role: 'status' }, spinner(), ' ', t('Adding {name}…', { name: f.name ?? '' })));
        try {
          const full = await pictureBytes(f, { max: 512 * 1024, side: 1600, types: ['image/jpeg', 'image/webp'] }), small = await pictureBytes(f, { max: 24 * 1024, side: 480, types: ['image/jpeg', 'image/webp'] });
          S_.photos.push((await backend.call('POST', '/api/profile/assets', { kind: 'photo', data: b64(full.bytes), preview: b64(small.bytes), type: full.type })).photo); put(say);
        } catch (e) { mediaErr(e); break; }
      }
      drawMedia();
    });
    clipIn.addEventListener('change', async () => {
      const f = clipIn.files?.[0]; clipIn.value = '';
      if (!f) return;
      if (!CLIP_TYPES.includes(f.type)) { mediaErr({ message: t('A clip is an MP4 or WebM video, or Ogg or MP3 sound.') }); return; }
      if (f.size > 2 * 1024 * 1024) { mediaErr({ message: t('A clip is at most 2 MB: pick a shorter one.') }); return; }
      const secs = await clipSeconds(f);
      if (secs !== null && secs > 20.5) { mediaErr({ message: t('A clip is at most 20 seconds: pick a shorter one.') }); return; }
      put(say, h('p', { class: 'help', role: 'status' }, spinner(), ' ', t('Adding the clip…')));
      try { S_.clip = (await backend.call('POST', '/api/profile/assets', { kind: 'clip', data: b64(new Uint8Array(await f.arrayBuffer())), type: f.type, secs: Math.min(20, Math.max(1, Math.ceil(secs ?? 20))) })).clip; put(say); } catch (e) { mediaErr(e); }
      drawMedia();
    });
    const vis = visPicker(S_.vis, (v) => { S_.vis = v; }, cap);
    const drawPost = () => put(post, btn(S_.busy ? t('Posting…') : old ? t('Save post') : t('Post'), send, { kind: 'pri' }));
    async function send() {
      if (S_.busy) return;
      if ([...text.value].length > 2000) { textE.hidden = false; textE.textContent = t('Make it shorter: at most 2,000 characters'); text.focus?.(); return; }
      if (!text.value.trim() && !S_.photos.length && !S_.clip) { textE.hidden = false; textE.textContent = t('Write something, or add a photo or a clip'); text.focus?.(); return; }
      S_.busy = true; drawPost(); put(say);
      try {
        if (S_.vis === 'public' && !await noticeGate()) { S_.busy = false; drawPost(); return; }
        await backend.call('POST', '/api/profile/story', { ...(old && { id: old.id }), text: text.value, photos: S_.photos, clip: S_.clip, vis: S_.vis });
        if (!old) prefs.set(STORY_DRAFT(), null);
        await closeSheet(); toast(old ? t('Post saved') : t('Posted')); await profileNow(true); PFV.clear(); await refresh();
      } catch (e) {
        S_.busy = false; drawPost();
        put(say, e?.check && e.check !== 'connect' && e.status ? inlineError(e) : h('p', { class: 'err', role: 'alert' }, t('Not posted. Check the connection and try again.')));
      }
    }
    async function del() {
      await closeSheet();
      if (!await ask({ title: t('Delete this post?'), text: t('It goes from your story at the next ask. Copies others already read stay with them.'), yes: t('Delete post'), no: t('Keep it') })) return;
      try { await backend.call('DELETE', `/api/profile/story?id=${encodeURIComponent(old.id)}`); toast(t('Post deleted')); await profileNow(true); PFV.clear(); } catch (e) { S.note = e; }
      await refresh();
    }
    drawMedia(); drawPost();
    sheet({ title: old ? t('Edit post') : t('New post'), body: [h('div', { class: 'pad stack', 'data-story-compose': '' },
      h('div', { class: 'field' }, h('label', { for: text.id || (text.id = `f${++fid}`) }, t('Text')), fmtBar(text, () => { counted(); keep(); }), text, count, textE),
      media, vis.node, say, post, old ? btn(t('Delete this post'), del, { kind: 'danger' }) : null, phIn, clipIn)] });
  }

  // ---- a profile (Detail): asked from its device, else the copy kept here; Story, Haves, Wants
  const PFV = new Map();   // did → { prof, parts: { story, haves, wants }, at }: this page's copies (the route keeps its own)
  // The name a profile's copy says: its own, else the contact's, else the one it was opened by (a seller's), else its first word.
  const nameFor = (did, prof, by) => prof?.name || contactBy(did)?.name || by || words4(prof?.words ?? '')[0] || t('They');
  screen('profile', {}, (arg) => {
    const o = arg ?? {}, did = o.did, body = h('div'), foot = h('div'), title = h('h1', null, t('Profile'));
    mount(page({ who: title, body: [body], foot: [foot] }));
    const V = PFV.get(did) ?? { prof: null, err: null, parts: {}, busy: {}, tab: o.tab ?? 'story', story: [], page: 0 };
    PFV.set(did, V);
    const load = async () => {
      V.loading = true; V.err = null; void refresh();
      try { V.prof = await backend.call('GET', `/api/profile/view?did=${encodeURIComponent(did)}&part=profile&fresh=1`); } catch (e) { V.err = e; }
      V.loading = false; await loadPart(V.tab, true);
    };
    const loadPart = async (part, fresh = false) => {
      if (V.busy[part]) return;
      V.busy[part] = true; await refresh();
      try { const r = await backend.call('GET', `/api/profile/view?did=${encodeURIComponent(did)}&part=${part}${fresh ? '&fresh=1' : ''}`); V.parts[part] = r; if (part === 'story') { V.story = r.entries ?? []; V.page = 0; } } catch (e) { V.parts[part] = { error: e }; }
      V.busy[part] = false; await refresh();
    };
    const older = async () => {
      V.busy.older = true; await refresh();
      try { const r = await backend.call('GET', `/api/profile/view?did=${encodeURIComponent(did)}&part=story&page=${V.page + 1}`); V.story.push(...(r.entries ?? [])); V.page += 1; } catch (e) { S.note = e; }
      V.busy.older = false; await refresh();
    };
    if (!V.prof || o.fresh !== false) void load();
    const pick = (k) => { V.tab = k; if (!V.parts[k]) void loadPart(k); else void refresh(); };
    // A photo: its preview, the full file once fetched (a sheet); a clip: fetched on Play.
    const openPhoto = async (x) => {
      const box = h('span', { class: 'pf-full mk-wait', role: 'img', 'aria-label': t('Photo') }, h('img', { src: photoSrc(x.preview), alt: '' }));
      sheet({ title: t('Photo'), body: [h('div', { class: 'pad' }, box)] });
      try { if (!V.prof?.mine) await backend.call('POST', '/api/profile/fetch', { did, want: [x.sha256] }); const u = await pfAssetUrl(x.sha256, x.preview.type); if (u) { box.className = 'pf-full'; put(box, h('img', { src: u, alt: '' })); } } catch {}
    };
    const playClip = async (c, slot) => {
      put(slot, h('p', { class: 'help', role: 'status' }, spinner(), ' ', t('Loading the clip…')));
      try {
        const r = V.prof?.mine ? { assets: [{ sha256: c.sha256, type: 'video/mp4' }] } : await backend.call('POST', '/api/profile/fetch', { did, want: [c.sha256] });
        const a = r.assets?.[0];
        if (!a) { put(slot, h('p', { class: 'help' }, t('Not here: their phone is offline.'))); return; }
        const u = pfAssetUrl(c.sha256, a.type);
        // A video: full screen in the player (Back comes back here); a sound plays in place.
        if (!String(a.type).startsWith('audio/')) { put(slot); await playerOpen({ name: t('Clip'), type: a.type, url: () => u }); return; }
        const m = h('audio', { class: 'mk-clip', controls: true, preload: 'metadata', 'aria-label': t('Clip') }), x = await u;
        if (x) m.src = x;
        put(slot, m);
      } catch (e) { put(slot, inlineError(e)); }
    };
    const postCard = (x) => {
      const e = x.entry, slot = h('div');
      return h('article', { class: 'card pf-post', 'data-pf-post': e.id },
        h('p', { class: 'help pf-meta' }, h('span', null, day(e.iat)), e.vis === 'private' ? [' · ', t('Only me')] : e.vis === 'contacts' && V.prof?.mine ? [' · ', t('My contacts')] : null,
          V.prof?.mine ? tbtn(t('Edit'), () => storySheet(e)) : null),
        e.text ? h('div', { class: 'mk-text' }, msgText(e.text)) : null,
        e.photos.length ? h('div', { class: 'pf-photos' }, e.photos.map((y, i) => h('button', { type: 'button', class: 'mk-pic pf-ph', 'aria-label': t('Photo {n}', { n: i + 1 }), onclick: () => openPhoto(y) }, h('img', { src: photoSrc(y.preview), alt: '' })))) : null,
        e.clip ? h('div', null, slot, btn(t('Play clip'), () => playClip(e.clip, slot), { ic: 'play' })) : null);
    };
    const cards = (part) => {
      const b = V.parts[part]?.body;
      return (b?.entries ?? []).map((e) => resultCard({ ask: b.ask, did, words: V.prof?.words ?? '', seller: b.seller, lang: b.lang, langs: [b.lang, ...Object.keys(e.i18n ?? {})], entry: e, online: true }, { seller: false }));
    };
    const tabPanel = (name, who) => {
      const k = V.tab, r = V.parts[k], mine = V.prof?.mine;
      if (V.busy[k] && !r) return h('div', { class: 'pad stack', 'aria-busy': 'true' }, [1, 2].map(() => h('div', { class: 'card mk-skel', 'aria-hidden': 'true' }, h('span', { class: 'mk-line' }), h('span', { class: 'mk-line short' }))));
      if (r?.error) return h('div', { class: 'card warn' }, inlineError(r.error), h('div', { class: 'btns' }, btn(t('Try again'), () => loadPart(k, true))));
      if (!r) return null;
      if (k === 'story') {
        if (!V.story.length) return mine ? empty(t('No posts yet'), t('Write the first one; the newest shows first.'), btn(t('Write a post'), () => storySheet(), { kind: 'pri' })) : empty(t('No posts yet'), t('{name} has posted nothing you can see.', { name: who }));
        return h('div', { class: 'pad stack' }, V.story.map(postCard), V.story.length < (r.total ?? 0) ? btn(V.busy.older ? t('Loading…') : t('Show older posts'), older) : null);
      }
      const cs = cards(k);
      if (cs.length) return h('div', { class: 'pad stack' }, cs);
      return mine ? empty(t('Nothing listed'), k === 'haves' ? t('Add what you sell; it shows here too.') : t('Add what you need; it shows here too.'), marketOn() ? btn(t('Add a listing'), () => newListing(k === 'haves' ? 'offer' : 'want'), { kind: 'pri' }) : btn(t('Turn on Market'), () => go('set-market'), { kind: 'pri' }))
        : empty(t('Nothing listed'), k === 'haves' ? t('{name} sells nothing you can see.', { name: who }) : t('{name} needs nothing you can see.', { name: who }));
    };
    const keepIt = async (name) => {
      if (!await ask({ title: t('Keep {name}?', { name }), text: t('This app asks their profile again once a day. {name} sees your identity ask, each day.', { name }), yes: t('Keep'), danger: false })) return;
      try { await backend.call('POST', '/api/profile/keep', { did }); V.prof.kept = true; PF.kept = null; toast(t('Kept · under Me, Kept profiles')); } catch (e) { S.note = e; }
      await refresh();
    };
    const forgetIt = async () => { try { await backend.call('POST', '/api/profile/forget', { did }); V.prof.kept = false; PF.kept = null; toast(t('Forgotten')); } catch (e) { S.note = e; } await refresh(); };
    const requestPick = async () => {
      for (const k of ['haves', 'wants']) if (!V.parts[k]) await loadPart(k);
      const rs = ['haves', 'wants'].flatMap((k) => { const b = V.parts[k]?.body; return (b?.entries ?? []).map((e) => ({ ask: b.ask, did, words: V.prof?.words ?? '', seller: b.seller, lang: b.lang, langs: [b.lang], entry: e, online: true })); });
      if (!rs.length) { toast(t('Nothing listed to ask about')); return; }
      if (rs.length === 1) { MK.results.set(`${rs[0].ask} ${rs[0].entry.id}`, rs[0]); requestSheet(rs[0].ask, rs[0]); return; }
      sheet({ title: t('Request contact'), lead: t('About which listing?'), body: [list(rs.map((r) => row({ start: coverPic(r.entry), title: titleIn(r.entry), sub: priceLine(r.entry, r.seller?.currency ?? 'EUR'), onclick: () => { MK.results.set(`${r.ask} ${r.entry.id}`, r); void closeSheet().then(() => requestSheet(r.ask, r)); } })))] });
    };
    return () => {
      const pr = V.prof, prof = pr?.profile ?? null, c = contactBy(did), name = nameFor(did, prof ? { ...prof, words: pr?.words } : { words: pr?.words }, o.name);
      title.textContent = prof?.name || c?.name || o.name || t('Profile');
      if (V.err) { put(body, noteCard(), h('div', { class: 'pad' }, h('div', { class: 'card warn' }, inlineError(V.err), h('div', { class: 'btns' }, btn(t('Try again'), () => load()))))); put(foot); return; }
      if (!pr) {
        put(body, h('div', { class: 'pf-head', 'aria-busy': 'true' }, h('span', { class: 'pf-cover mk-wait' }), h('div', { class: 'pad ident' }, h('span', { class: 'av lg mk-wait' }), h('span', { class: 'mk-line' }), h('p', { class: 'help', role: 'status' }, c || o.name ? t('Asking {name}\'s phone…', { name: c?.name ?? o.name }) : t('Asking their phone…')))));
        put(foot); return;
      }
      const offline = pr.offline && pr.copy, gone = pr.offline && !pr.copy;
      const head = [];
      if (offline) head.push(h('div', { class: 'card warn', 'data-pf-offline': '' }, h('p', null, t('{name}\'s phone is offline. Showing the copy from {date}.', { name, date: day(pr.at) }))));
      if (gone) { put(body, noteCard(), h('div', { class: 'list', 'data-pf-gone': '' }, empty(t('Not here now'), t('Shown only while {name}\'s phone is online. Try later.', { name }), btn(t('Try again'), () => load(), { kind: 'pri' })))); put(foot, c ? btn(t('Message'), () => go('chat', did), { kind: 'pri' }) : null); return; }
      if (!prof && !pr.mine) {
        put(body, noteCard(), head, h('div', { class: 'list', 'data-pf-nothing': '' }, empty(c ? t('{name} shares nothing with you yet.', { name }) : t('{name} shares nothing publicly.', { name }), c ? t('Their profile shows here once they publish one.') : t('Only what they make public shows here.'), btn(t('Try again'), () => load()))));
        put(foot, c ? btn(t('Message'), () => go('chat', did), { kind: 'pri' }) : null); return;
      }
      const p = prof ?? { name: '', about: '', links: [], avatar: null, cover: null, story: { count: 0, latest: null } };
      const badge = pr.created ? h('button', { type: 'button', class: 'tag pf-badge', 'data-pf-badge': 'age', onclick: () => sheet({ title: t('On sigelo since {date}', { date: day(Date.parse(pr.created) / 1000) }),
        body: [h('div', { class: 'pad stack' }, h('p', null, t('This identity\'s first key says it was made on {date}. Checked here from its signed chain, offline.', { date: day(Date.parse(pr.created) / 1000) })), h('p', { class: 'help' }, t('Badges come from signed facts this app checks itself, never from what a profile says about itself.')))] }) },
      t('Since {date}', { date: new Date(Date.parse(pr.created)).toLocaleDateString(L10N.locale, { year: 'numeric', month: 'short' }) })) : null;
      put(body, noteCard(), head,
        h('div', { class: 'pf-head' }, coverFrame(p.cover, pr.mine ? null : did),
          h('div', { class: 'pad ident' }, pfAvatar(p.avatar, p.name || name, 'lg'), h('h2', { class: 'pf-name' }, p.name || name), h('p', { class: 'wline' }, wordsLine(pr.words)),
            h('div', { class: 'pf-badges' }, badge, c ? h('span', { class: 'tag' }, t('Contact')) : null, pr.kept ? h('span', { class: 'tag' }, t('Kept')) : null))),
        p.about ? h('div', { class: 'pad mk-text' }, msgText(p.about)) : null,
        p.links.length ? list(p.links.map((l) => h('a', { class: 'row compact', href: l.url, target: '_blank', rel: 'noopener noreferrer nofollow', 'data-pf-url': l.url }, h('span', { class: 'mid' }, h('b', null, l.label), h('small', null, hostOf(l.url))), icon('ext')))) : null,
        h('div', { class: 'btabs pf-tabs', role: 'tablist', 'aria-label': t('Profile parts') }, [['story', t('Story')], ['haves', t('Haves')], ['wants', t('Wants')]].map(([k, l]) =>
          h('button', { type: 'button', role: 'tab', 'aria-selected': String(V.tab === k), 'data-pf-tab': k, onclick: () => pick(k) }, l, k === 'story' && p.story.count ? [' ', h('span', { class: 'bn' }, String(p.story.count))] : null))),
        h('div', { role: 'tabpanel', 'aria-label': t('Profile parts') }, tabPanel(name, name)));
      put(foot, pr.mine ? h('div', { class: 'btns' }, btn(t('Edit profile'), () => go('my-profile'), { kind: 'pri' }), btn(t('Write a post'), () => storySheet()))
        : c ? btn(t('Message'), () => go('chat', did), { kind: 'pri' })
          : h('div', { class: 'btns' }, marketOn() ? btn(t('Request contact'), requestPick, { kind: 'pri' }) : null, pr.kept ? btn(t('Forget'), forgetIt) : btn(t('Keep'), () => keepIt(name), { kind: marketOn() ? '' : 'pri' })));
    };
  });

  // ---- Kept profiles (List): name, picture, a dot for new posts, when last asked; Forget
  screen('profile-kept', {}, () => {
    const body = h('div');
    mount(page({ title: t('Kept profiles'), body: [body] }));
    const load = async () => { try { PF.kept = (await backend.call('GET', '/api/profile/kept')).kept; PF.keptErr = null; } catch (e) { PF.keptErr = e; } await refresh(); };
    void load();
    const forget = async (k) => { try { await backend.call('POST', '/api/profile/forget', { did: k.did }); PF.kept = PF.kept.filter((x) => x.did !== k.did); toast(t('Forgotten')); } catch (e) { S.note = e; } await refresh(); };
    return () => {
      if (PF.keptErr) { put(body, h('div', { class: 'card warn' }, inlineError(PF.keptErr), h('div', { class: 'btns' }, btn(t('Try again'), load)))); return; }
      if (!PF.kept) { put(body, h('div', { class: 'list mk-skel', 'aria-busy': 'true' }, [1, 2].map(() => h('div', { class: 'row' }, h('span', { class: 'av mk-wait' }), h('span', { class: 'mid' }, h('b', null, t('Loading…'))))))); return; }
      if (!PF.kept.length) { put(body, noteCard(), h('div', { class: 'list' }, empty(t('Nothing kept'), t('Keep a profile to see its posts here.'), marketOn() ? btn(t('Search the market'), () => go('market-search'), { kind: 'pri' }) : null))); return; }
      put(body, noteCard(), h('p', { class: 'pad help' }, t('Asked again once a day. Each one sees your identity ask.')),
        list(PF.kept.map((k) => { const nm = k.name || words4(k.words).join(' '); return h('div', { class: 'row-with', 'data-pf-kept': k.did },
          row({ start: pfAvatar(k.avatar, nm), title: [nm, k.new ? h('span', { class: 'pf-dot', role: 'img', 'aria-label': t('New posts') }) : null], sub: t('Last asked {ago}', { ago: ago(k.at) }), chev: true, onclick: () => go('profile', { did: k.did }) }),
          tbtn(t('Forget'), () => forget(k))); })));
    };
  });

  // ================================================================ POLLING and the start
  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try { S.snap = await backend.call('GET', `/api/state?since=${S.snap?.seq ?? 0}`); S.fatal = null; } catch (e) { S.fatal = e; }
    if (!S.fatal) await walletMirror();
    if (!S.fatal) { try { await callPoll(); } catch {} }
    if (!S.fatal && marketOn() && MARKET_POLL.has(S.view)) { try { await marketReqs(); } catch {} }
    // The computer's page only (http): pending relay controls; a page that has none of it (404, 403) stops asking.
    if (backend === http && !S.fatal && S.controls !== false) { try { S.controls = (await backend.call('GET', '/api/controls')).pending; } catch (e) { if (e.status === 404 || e.status === 403) S.controls = false; } }
    polling = false;
    // A refusal with a reason (the four words not confirmed on the computer yet, say) is said as it is, and the screen
    // comes back once it passes; a bare 403 is a page opened without its key. A remote control with no answer from its
    // computer (apps/contact/control.mjs: no lease) says so, and asks nothing more over the relay until it is due.
    const held = (e) => e?.status === 403 || e?.check === 'not_connected';
    if (held(S.fatal)) {
      S.held = true;
      mount(h('div', { class: 'screen' }, h('div', { class: 'hero' }, empty(S.fatal.check === 'not_connected' ? t('Not connected') : t('Can\'t open this page'),
        SHELL || LOCAL || S.fatal.check ? plain(S.fatal) : t('This page has no key: open the link sigelo-agent ui printed.')))));
      return;
    }
    if (S.held) { S.held = false; await render(); return; }
    await refresh(true);
    // A start by a notification's tap: its chat, now that the state is here.
    if (S.snap && N.openAfter) { const tx = N.openAfter; N.openAfter = null; await openTag(tx); }
    // Notifications are asked at need, never at a start (0.1.17): the card a first message brings (notifyCard), or the switch.
    if (!S.fatal) { try { await notifyNew(); } catch {} }
    if (!S.fatal) tabTitle();
    if (!S.fatal && S.snap) void batteryFirstRun().catch(() => {});
  }
  setInterval(() => { for (const el of document.querySelectorAll('.countdown')) el.textContent = left(Number(el.dataset.exp)); }, 1000);
  // Installable on this machine (manifest.webmanifest, sw.js: the three files, never /api/).
  if (backend === http && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (!TOKEN && !SHELL && !LOCAL) {
    const noKey = () => mount(h('div', { class: 'screen' }, h('div', { class: 'hero' }, empty(t('Can\'t open this page'), t('This page has no key: open the link sigelo-agent ui printed.')))));
    if (L10N.pending) void L10N.pending.then(noKey); else noKey();
    return;
  }
  H?.replaceState?.(stateOf(0), '');
  /**
   * The system Back (MainActivity's Back callback asks the page first; onBackPressed before Android 13): one model with the screens' own Back. The call
   * screen first (away from a live call, ringing either way too; its Close once ended); then a sheet, a pending reply;
   * then the screen before (or the screen's own Close: Paired, Sent); a tab root other than Chats goes to Chats.
   * → 'page' (done here), 'exit' (Chats, the lock: the app leaves; never into the entries a reload left behind),
   * null (the first run's page: its own sigeloSetupBack, else the WebView's history).
   */
  globalThis.sigeloBack = () => {
    if (app?.hidden) return typeof globalThis.sigeloSetupBack === 'function' ? globalThis.sigeloSetupBack() : null;
    if (L.locked || S.held) return 'exit';
    if (CALL.el && !CALL.el.hidden) { if (CALL.esc) CALL.esc(); else if (CALL.entry || CALL.canAway) callAway(); return 'page'; }
    if (S.sheet || S.reply) { void back(); return 'page'; }
    if (S.stack.length > 1) { void (S.onBack ? S.onBack() : back()); return 'page'; }
    if (top().view !== 'chats') { home(); return 'page'; }
    return 'exit';
  };
  /**
   * Would sigeloBack leave the app from here (it changes nothing)? The Android app asks at each change of the page
   * (boot.mjs watchBack): only then is Back the system's, with its animation to the home screen (MainActivity.syncBack).
   */
  globalThis.sigeloBackRoot = () => {
    if (app?.hidden) return typeof globalThis.sigeloSetupBackRoot === 'function' && globalThis.sigeloSetupBackRoot() === true;
    if (L.locked || S.held) return true;
    if (CALL.el && !CALL.el.hidden) return false;
    if (S.sheet || S.reply || S.stack.length > 1) return false;
    return top().view === 'chats';
  };
  // The tests (apps/web/test-web.mjs) reach every screen by name through this hook; a page never has it.
  globalThis.sigeloUiTest?.({ go, back, home, swap, tab, stack: () => S.stack.map((e) => ({ ...e })), screens: [...SCREENS.keys()], graceOver: () => { graceUntil = 0; }, graceLeft: () => Math.max(0, graceUntil - Date.now()),
    sheets: { 'new-chat': openNewChat, profiles: openProfiles, 'profile-add': addProfile, picture: pictureSheet, rename: renameSheet, confirm: ask,
      'market-notice': () => { if (MK.cat) MK.cat.notice = false; return noticeGate(); }, 'market-received': () => { const r = (MK.reqs ?? [])[0]; if (r) requestReceived(r); },
      'market-request': () => { const r = [...MK.results.values()][0]; if (r) requestSheet(r.ask, r); },
      'story-compose': () => profileNow(true).then(() => storySheet()) },
    // a language that is not shipped (the fixture, i18n/test.json): offered like one
    i18n: { add: (tag, name, dir) => { if (!shipped(tag)) L10N.extra.push([tag, name, dir]); } } });
  // A language other than English: its file first, then the first screen (English: at once, nothing fetched). A
  // change later draws the screen again (a sheet open is closed: it was built in the language before).
  let begun = false;
  L10N.subs.add(() => { if (!begun) return; tabTitle(); dropSheet(); void render(); });
  const start = () => {
    begun = true;
    void render();
    void poll();
    setInterval(poll, 2000);
    void loadProfiles().then(refresh);
    void loadMe().then(refresh);
    void versionNow().then((v) => (v ? refresh() : undefined));
    // A profile added by "Join from an invite code": its code, once, into Enter their code (apps/web/boot.mjs joinCode).
    try { const j = LOCAL?.joinCode?.(); if (j) setTimeout(() => void go('enter-code', { code: j }), 0); } catch {}
  };
  if (L10N.pending) void L10N.pending.then(start); else start();
  // local: what changes the state is pushed; the poll still reads it with the same `since`.
  let pushed = null;
  LOCAL?.onChange?.(() => { if (pushed === null) pushed = setTimeout(() => { pushed = null; void poll(); }, 50); });
})();
