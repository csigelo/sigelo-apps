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
  const versionLine = () => (VERSION ? `Version ${VERSION}` : 'Version');
  const TOKEN = (() => {
    const m = /[#&]t=([0-9a-f]{32})\b/.exec(location.hash);
    if (m) { sessionStorage.setItem('sigelo-t', m[1]); history.replaceState(null, '', location.pathname); return m[1]; }
    return sessionStorage.getItem('sigelo-t');
  })();
  const app = document.getElementById('app');
  const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
  const safeText = (s) => String(s ?? '').replace(UNSAFE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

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
    reset: ['M4.5 12a7.5 7.5 0 102.2-5.3L4 9.5', 'M4 4.5v5h5'], up: ['M12 19V5M6 11l6-6 6 6'],
    ext: ['M14 4h6v6M20 4l-9 9', 'M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5'], copy: [['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }], 'M5 15V5a1 1 0 011-1h10'],
    bt: ['M7 7l10 10-5 5V2l5 5L7 17'], headset: ['M4 15v-3a8 8 0 0116 0v3', ['rect', { x: 3, y: 14, width: 4, height: 6, rx: 1.5 }], ['rect', { x: 17, y: 14, width: 4, height: 6, rx: 1.5 }]],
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
        headers: { 'X-Sigelo-Token': TOKEN ?? '', ...(method === 'POST' && { 'Content-Type': 'application/json' }) },
        ...(method === 'POST' && { body: JSON.stringify(body ?? {}) }),
      });
      let data = null;
      try { data = await r.json(); } catch {}
      if (!r.ok) throw Object.assign(new Error(data?.error?.message ?? `HTTP ${r.status}`), { check: data?.error?.check, long: data?.error?.long, status: r.status });
      return data;
    },
  };
  const SHELL = location.protocol === 'sigelo-app:' ? globalThis.webkit?.messageHandlers?.sigelo : undefined;
  const shell = {
    async call(method, path, body) {
      const r = await SHELL.postMessage({ op: 'call', method, path, ...(body !== undefined && { body }) });
      if (r.status >= 200 && r.status < 300) return r.body;
      const e = r.body?.error;
      throw Object.assign(new Error(e?.message ?? `HTTP ${r.status}`), { check: e?.check, long: e?.long, status: r.status });
    },
    mode: () => ({ kind: 'remote' }),
  };
  const LOCAL = SHELL ? undefined : globalThis.sigeloLocal;
  const local = {
    async call(method, path, body) {
      const r = await LOCAL.call(method, path, body);
      if (r.status >= 200 && r.status < 300) return r.body;
      const e = r.body?.error;
      throw Object.assign(new Error(e?.message ?? `HTTP ${r.status}`), { check: e?.check, long: e?.long, status: r.status });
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
    const cv = h('canvas', { class: 'qr', width: n * k, height: n * k, role: 'img', 'aria-label': 'QR code' }), g = cv.getContext('2d');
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
    return s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const countdown = (exp) => h('b', { class: 'countdown', 'data-exp': String(exp) }, left(exp));
  // A code's time left in words ("8 minutes left"), an end in days ("in 7 days"): the mock's Requests.
  const minutesLeft = (exp) => { const m = Math.max(0, Math.ceil((exp - relayNow()) / 60)); return m <= 1 ? 'Under a minute left' : `${m} minutes left`; };
  const inDays = (exp) => { const d = Math.round((exp - relayNow()) / 86400); return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`; };
  const hhmm = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = (t) => new Date(t * 1000).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  const when = (t) => (new Date().toDateString() === new Date(t * 1000).toDateString() ? hhmm(t) : new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
  /** A list's time column: 18:42 today, Mon this week, else 2 Nov. */
  const short = (t) => {
    if (!t) return '';
    const d = new Date(t * 1000), now = new Date();
    if (d.toDateString() === now.toDateString()) return hhmm(t);
    if (now - d < 6 * 86400000) return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };
  const dayLabel = (t) => {
    const d = new Date(t * 1000), now = new Date(), y = new Date(now - 86400000);
    return d.toDateString() === now.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  };
  const ago = (t) => {
    const s = Math.max(0, Math.round(relayNow() - t));
    return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
  };
  // Presence (UI-API.md): online, or "last seen 5 min ago" once the relay said offline; nothing when not known.
  const presenceText = (x) => (x.online === true ? 'online' : x.online === false && x.last_seen ? `last seen ${ago(x.last_seen)}` : '');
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
  const memberName = (m) => (m.me ? 'You' : contactBy(m.did)?.name ?? m.name);
  /** A group member that is an agent of mine: its row opens its page. */
  const ownMember = (m) => !m.me && ownAgent(contactBy(m.did));
  /** The small label beside an agent's or a desk's name. */
  const kindWord = (c) => (deskOf(c) ? 'Support desk' : 'Agent');
  // Quiet is an agent's tier (trust: nothing until opened). A person's notifications are on, quiet or off (2026-11-27): one
  // still on quiet (a profile from before, new_tier quiet, the API) shows as Quiet, its count grey.
  const quietAgent = (c) => c?.tier === 'quiet' && kindOf(c) === 'agent';
  const unreadOf = (c) => (quietAgent(c) ? 0 : c.unread);
  // A chat's notifications (POST /api/notify level): On, Quiet (no alert; its count stays in the list, grey, and leaves the
  // tab's; a person on quiet too) or Off (no alert, no count; its messages still come). muted: anything but On.
  const notifLevel = (x) => (['on', 'quiet', 'off'].includes(x?.notifications) ? (x.notifications === 'on' && x?.tier === 'quiet' && x?.did !== undefined && kindOf(x) === 'person' ? 'quiet' : x.notifications)
    : x?.notify === false || (x?.tier === 'quiet' && x?.did !== undefined && kindOf(x) === 'person') ? 'quiet' : 'on');
  const muted = (x) => notifLevel(x) !== 'on';
  const NOTIF = { on: ['On', 'sound and banner'], quiet: ['Quiet', 'badge only, no sound or banner'], off: ['Off', 'nothing, the chat still receives'] };
  const notifWords = (lv) => `${NOTIF[lv][0]}: ${NOTIF[lv][1]}`;
  /** The crossed bell beside a chat's name (its header, its row) when its notifications are not On. */
  const bellOff = (x) => (muted(x) ? h('span', { class: 'belloff', role: 'img', 'aria-label': `Notifications ${NOTIF[notifLevel(x)][0].toLowerCase()}`, title: notifWords(notifLevel(x)) }, icon('bell-off')) : null);
  /** A chat's notifications: a row saying the state in words, a sheet to choose. Turning a person still on quiet On files them friend too. */
  const notifRow = (x, chat, after) => row({ compact: true, title: 'Notifications', sub: notifWords(notifLevel(x)), chev: true, attrs: { 'data-notif': notifLevel(x) }, onclick: () => notifSheet(x, chat, after) });
  function notifSheet(x, chat, after) {
    const say = h('div');
    const pick = async (lv) => {
      try {
        await backend.call('POST', '/api/notify', { chat, level: lv });
        if (lv === 'on' && x.tier === 'quiet' && kindOf(x) === 'person') await backend.call('POST', '/api/tier', { contact: chat, tier: 'friend' });
        await closeSheet(); if (after) await after(); await poll();
      } catch (e) { put(say, inlineError(e)); }
    };
    sheet({ title: 'Notifications', lead: x.name ? `For ${x.name}. Settings → Notifications still decides who alerts at all.` : null,
      body: [radios('Notifications', Object.entries(NOTIF).map(([lv, [t, sub]]) => [lv, t, sub[0].toUpperCase() + sub.slice(1)]), notifLevel(x), pick), say] });
  }
  const countBadge = (n, x) => (n && notifLevel(x) !== 'off' ? h('span', { class: `count${muted(x) ? ' muted' : ''}`, 'aria-label': `${n} unread` }, String(n)) : null);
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
  const SOMETHING = 'Something went wrong. Try again.';
  /** An entry whose message, when it has one, is already the sentence (a file's name and size, a host's reason): it, cleaned; else fallback. */
  const said = (fallback) => (e) => { const t = cap(scrub(e?.message)); return t && !/^[a-z]+(_[a-z0-9]+)+$/.test(String(e?.message).trim()) ? t : fallback; };
  const SAY = {
    // the page and its platform
    busy: 'Sigelo is open somewhere else on this device. Close it there, then try again.',
    not_connected: 'Not connected. Your messages wait here and go when you are back online.',
    connect: 'Not connected. Your messages wait here and go when you are back online.',
    timeout: 'No answer in time. Try again.',
    route: 'This app cannot do that yet. Update it, then try again.',
    scope: 'This phone may not do that on the computer.',
    not_remote: 'Do this on the computer itself.',
    seat_elsewhere: 'Another device sends and receives as you now.',
    // The seat (multi-device M3): the server's own sentence where it says more (how, who).
    seat_here: 'This device holds the seat already.',
    seat_recent: said('Your other device was here in the last hour: confirm again to take the seat.'),
    seat_taking: 'The seat is being taken here already.',
    seat_terminal: said('Take the seat in a terminal on this computer: sigelo-agent device seat take.'),
    seat_cannot: said('Only a device holding your identity takes the seat: this one reads through it.'),
    standby: said('Do this on your main device: this one reads through it.'),
    start: 'The app has not started yet. Try again in a moment.',
    identity: 'This app holds no identity yet.',
    cancelled: said('Cancelled.'),
    share: said('That cannot be shared into Sigelo.'),
    // contacts, chats, codes
    not_contact: 'Not a contact any more.',
    name_taken: 'Another contact has that name. Choose another.',
    group_moved: 'This group moved to your relay: write in the new one.',
    refused: 'Not sent: the relay refused it. Try again.',
    no_reader: 'Not collected yet: they have not been online since.',
    code_expired: 'The code ran out before they replied. Ask for a new one.',
    invite: 'That code does not work. Ask for a new one.',
    public: 'That public code does not work any more.',
    public_pro: 'A public code needs Pro.',
    message: 'That message is not in this chat any more.',
    statement: 'That is not a valid signed message.',
    request: 'That request is not here any more.',
    control_unknown: 'That request is not here any more.',
    notice: 'That notice is not here any more.',
    query: 'Search for at least one word.',
    tier: 'That choice is not one this chat takes.',
    presence_own: 'Your own agent always sees when you are online.',
    // agents and the keeper
    host_none: 'Your agent has not said it takes this. It may need an update.',
    host_off: said('Your agent cannot change that now.'),
    host_not_own: 'Only your own agent can be asked for its settings.',
    worker: 'No such agent.',
    enrol: 'This enrolment does not work any more. Make a new code.',
    enrol_state: 'This enrolment has moved on. Look at the Agents tab.',
    revoked: 'It was revoked.',
    keeper: 'The keeper did not answer. Try again on the computer that runs it.',
    keeper_unknown: 'No such keeper on this computer.',
    keeper_elsewhere: 'Set this on the computer that runs the keeper.',
    keeper_computer: 'The computer that runs the keeper did not answer. Try again.',
    wallet_none: 'No wallet here yet. Turn on Wallet in Settings.',
    device: 'That device is not on your list.',
    device_frame: 'The other device sent something this one cannot read. Start again on both.',
    // groups
    group_unknown: 'This group is not here any more.',
    group_creator: 'Only the one who made the group can do that.',
    group_quiet: 'Not sent: this group is paused for agents. Wait a moment.',
    group_file_size: said('That file is too large for a group.'),
    // files, photos, voice, calls
    file_too_large: said('That file is too large.'),
    too_large: said('That file is too large.'),
    file_unknown: 'That file is not here any more.',
    file_gone: 'That file is not here any more.',
    transfer_unknown: 'That file is not here any more.',
    transfer_state: 'That file has moved on. Look again.',
    transfer_downgrade: 'Refused: this file came without the transfer encryption their app used before; ask them to update Sigelo.',
    in_downloads: 'It is in Downloads already.',
    upload: 'The file could not be sent. Try again.',
    photo: 'That photo cannot be sent. Try another one.',
    picture: 'That picture cannot be used. Try another one.',
    picture_none: 'There is no picture to remove.',
    voice: 'That voice message cannot be sent. Try again.',
    no_path: (e) => (e.message && !/^[a-z_]+:/.test(e.message) && /[.]$/.test(e.message) ? e.message : 'Could not connect directly. Try again later, or from your computer.'),
    direct_ask: 'Choose how files go under Settings, Privacy, then try again.',
    call_busy: 'They are in another call.',
    no_mic: 'No microphone found here.',
    no_recorder: 'This page cannot record sound.',
    mic_permission: 'The microphone is off for Sigelo. Allow it, then try again.',
    mic_blocked: 'The microphone is off: allow it in the app\'s settings, then try again.',
    no_camera: 'No camera found here.',
    no_camera_app: 'No camera app found here.',
    camera_permission: 'The camera is off for Sigelo. Allow it, then try again.',
    camera_blocked: 'The camera is off: allow it in the app\'s settings, then try again.',
    notify_permission: 'Notifications are off for Sigelo. Switch them on in the system settings.',
    // a field of what was sent (400 body): what the page says of it, its words kept, the field's name first
    body: said('That was not accepted. Check what you entered.'),
  };
  const DID_RE = /\bdid:[a-z0-9]+:[A-Za-z0-9._%:-]+/g;
  /** A text with no identity string and no leading code ("busy: …", "code_expired: …"). */
  const scrub = (t) => String(t ?? '').replace(DID_RE, 'it').replace(/^[a-z][a-z0-9_]*:\s+/, '').trim();
  // A sentence: its first word capitalised (a plain word only: never a file's or a host's name), a full stop at the end.
  const cap = (t) => { const x = String(t ?? '').trim(); return x ? `${/^[a-z]+[,:;]?(\s|$)/.test(x) ? x[0].toUpperCase() + x.slice(1) : x}${/[.!?…]$/.test(x) ? '' : '.'}` : ''; };
  /** A refusal (or any error) as a person reads it: the table's sentence, else its message without a code or a DID. */
  const plain = (e) => {
    const k = e?.check, say = k ? SAY[k] : undefined;
    if (typeof say === 'function') return say(e);
    if (say) return say === SAY.busy ? `Sigelo is open somewhere else on this ${LOCAL || SHELL ? 'phone' : 'computer'}. Close it there, then try again.` : say;
    const m = String(e?.message ?? e ?? '');
    if (!m || /^HTTP \d+$/.test(m)) return SOMETHING;
    const t = cap(scrub(m));
    return t && !/^[a-z]+(_[a-z0-9]+)+$/.test(m.trim()) ? t : SOMETHING;
  };
  /** The technical text of an error, for support (Copy details): its code, its message, its long form. */
  const details = (e) => [e?.check, e?.status ? `HTTP ${e.status}` : null, e?.message, e?.long].filter(Boolean).join(': ');
  /** A call the human started that may spend a proof-of-work search: past the day's three the backend asks (409 pow_confirm); yes goes on with pow_confirmed. */
  async function started(method, path, body = {}) {
    try { return await backend.call(method, path, body); } catch (e) {
      if (e?.check !== 'pow_confirm') throw e;
      if (!(await ask({ title: 'Go on?', text: String(e.message).replace(/^pow_confirm: /, ''), yes: 'Go on', danger: false }))) throw e;
      return backend.call(method, path, { ...body, pow_confirmed: true });
    }
  }
  /** fn, its refusal kept in S.note (shown by the screen), then the state again. */
  async function act(fn, after) {
    try { S.note = null; const r = await fn(); if (after) await after(r); } catch (e) { S.note = e; }
    await poll();
  }
  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { window.prompt?.('Copy this:', text); }
    void btn;
  }
  /** A ready-to-send message: the shell's share sheet (Android), the page's (navigator.share), else the clipboard. */
  async function share(text) {
    for (const via of [LOCAL?.share, navigator.share && ((t) => navigator.share({ text: t }))]) {
      if (!via) continue;
      try { await via(text); return; } catch (e) { if (e?.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(text); toast('Message copied: paste it into any chat or mail.'); } catch { window.prompt?.('Copy this message:', text); }
  }
  const PAIR_HOW = 'https://sigelo.io/pair.html', ENROL_HOW = 'https://sigelo.io/enrol.html';
  const pairMessage = (code, exp) => `Pair with me on Sigelo: code ${code}, once, until ${hhmm(exp)}. How: ${PAIR_HOW}`;
  const enrolMessage = (code, exp, command) => `Enrol as my agent on Sigelo: code ${code}, once, until ${hhmm(exp)}. On the agent's machine: ${command}  How: ${ENROL_HOW}`;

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
  const later = (title, text) => h('div', { class: 'empty todo', 'data-later': title }, h('h3', null, title), h('p', null, text ?? 'Not in this version yet.'));
  /** An error said in place, in plain words; "busy" (another page of this app holds the profile) as its card. */
  const inlineError = (e, o) => (!e ? null : e.check === 'busy' ? busyCard(o)
    : e.check ? h('div', { class: 'errbox' }, h('p', { class: 'err', role: 'alert' }, plain(e)), tbtn('Copy details', () => copy(details(e))))
      : h('p', { class: 'err', role: 'alert' }, plain(e)));
  /**
   * The one "busy" card (UX review 5, mockup 05): another window or page of this app holds this profile, so this one cannot
   * read it. Try again: the page again from its start (the shell keeps a share it holds), else read again. cancel: a Cancel
   * beside it; waits: one line of what waits (a share).
   */
  function busyCard({ cancel, waits } = {}) {
    const again = async () => { if (typeof LOCAL?.reload === 'function') { try { await LOCAL.reload(); return; } catch {} } await poll(); };
    return h('div', { class: 'card warn', role: 'alert', 'data-busy': '' }, h('p', null, h('b', null, `Sigelo is open somewhere else on this ${LOCAL || SHELL ? 'phone' : 'computer'}.`), ' Close it there, then try again.'),
      waits ? h('p', { class: 'help' }, waits) : null,
      h('div', { class: 'btns' }, btn('Try again', again, { kind: 'pri' }), cancel ? btn('Cancel', cancel) : null));
  }
  // The last refusal, unless the seat banner already says it.
  const noteCard = () => (!S.note || S.note.check === 'seat_elsewhere' ? null : S.note.check === 'busy' ? busyCard() : h('div', { class: 'card warn' }, inlineError(S.note)));
  /** The four words: large chips (a check), or one line "a · b · c · d" (a label). */
  const fourWords = (w, big) => h('div', { class: `words4${big ? ' big' : ''}`, 'aria-label': `Four words: ${words4(w).join(' ')}` }, words4(w).map((x) => h('span', null, x)));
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
  const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };
  const PIC_MAX = 64 * 1024, PIC_SIDE = 256;
  /** An image (a file, a camera frame) as a picture: the middle square, at most 256 px, WebP or JPEG of at most 64 KB. */
  async function shrinkPicture(src) {
    const bm = await createImageBitmap(src);
    const side = Math.min(bm.width, bm.height), out = Math.min(PIC_SIDE, side);
    const cv = h('canvas', { width: out, height: out }), g = cv.getContext?.('2d');
    if (!g || !side) { bm.close?.(); throw new Error('This page can\'t read pictures.'); }
    g.drawImage(bm, (bm.width - side) / 2, (bm.height - side) / 2, side, side, 0, 0, out, out);
    bm.close?.();
    for (const [type, q] of [['image/webp', 0.85], ['image/webp', 0.7], ['image/jpeg', 0.85], ['image/jpeg', 0.7], ['image/jpeg', 0.5], ['image/jpeg', 0.35]]) {
      const b = await new Promise((r) => cv.toBlob(r, type, q));
      if (b && b.type === type && b.size <= PIC_MAX) return { type, data: b64(new Uint8Array(await b.arrayBuffer())), side: out };
    }
    throw new Error('This picture stays too large: try another one.');
  }
  /**
   * The picture sheet: of 'me' (yours, sent end to end to the people you chat with) or a contact's DID or a group's gid (a
   * local one, on this device only). Take a picture (the camera, where there is one), choose one (a file: the gallery on a
   * phone), remove it.
   */
  function pictureSheet(of, name, { group = false } = {}) {
    const mine = of === 'me', c = mine ? null : contactBy(of), local = group ? Boolean(groupBy(of)?.settings?.avatar) : mine ? Boolean(S.snap?.me?.picture) : c ? c.picture_local === true : Boolean(groupBy(of)?.picture);
    const say = h('div'), pick = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': 'A picture' }), cam = h('div');
    let stream = null;
    const stop = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };
    const save = async (body, done) => {
      put(say, h('p', { class: 'help', role: 'status' }, 'Saving…'));
      // A home group's own picture goes into its log for everyone (design/groups-build.md step 7): its pixels with it.
      try { await (group ? backend.call('POST', '/api/groups/avatar', body.remove ? { group: of, remove: true } : { group: of, type: body.type, data: body.data, w: body.side, h: body.side }).then(() => { S.groups = null; })
        : backend.call('POST', '/api/picture', { of, ...(body.remove ? { remove: true } : { type: body.type, data: body.data }) })); stop(); await closeSheet(); toast(done); await poll(); } catch (e) { put(say, inlineError(e)); }
    };
    const use = async (src) => { let p; try { p = await shrinkPicture(src); } catch (e) { put(say, inlineError(e.message ? e : { message: 'Not a picture this page can read.' })); return; } await save(p, mine ? 'Your picture is set.' : group ? 'Group picture set.' : `Picture set for ${name}.`); };
    pick.addEventListener('change', () => { const f = pick.files?.[0]; pick.value = ''; if (f) void use(f); });
    const camera = async () => {
      let video;
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }); } catch (e) { put(say, inlineError({ message: `No camera here (${e?.name ?? 'refused'}): choose a picture instead.` })); return; }
      video = h('video', { class: 'scan', muted: true, playsInline: true, 'aria-label': 'Camera' });
      video.srcObject = stream;
      put(cam, video, h('div', { class: 'btns' }, btn('Take it', () => use(video), { kind: 'pri' }), btn('Cancel', () => { stop(); put(cam); })));
      await video.play?.().catch(() => {});
    };
    const hasCam = Boolean(navigator.mediaDevices?.getUserMedia);
    sheet({ title: mine ? 'Your picture' : group ? 'Group picture' : `Picture for ${name}`, onClose: stop,
      lead: mine ? 'Only the people you chat with see it: it goes to them end to end, never to the relay in the clear.' : group ? 'Everyone in the group sees it. The relay keeps it sealed.' : 'On this device only. Theirs, if they sent one, shows again when you remove this one.',
      body: [cam, list(hasCam ? row({ compact: true, start: icon('scan'), title: 'Take a picture', onclick: camera }) : null,
        row({ compact: true, start: icon('file'), title: 'Choose a picture', sub: 'From your gallery or files', onclick: () => pick.click() }),
        local ? row({ compact: true, start: icon('x'), title: mine ? 'Remove my picture' : c ? 'Remove this picture' : 'Remove the picture', sub: mine ? 'Your initial shows again' : c ? 'Theirs or the initial shows again' : group ? 'For everyone' : 'The mark shows again',
          onclick: () => save({ remove: true }, 'Picture removed.') }) : null), pick, say] });
  }
  /** An avatar that opens the picture sheet (a page's head): its label says what it does. */
  const picButton = (kind, name, of, label) => h('button', { type: 'button', class: 'avbtn', 'aria-label': label, title: label, onclick: () => pictureSheet(of, name) }, avatar(kind, name, 'lg', of));

  /** A sent message's ticks (Telegram's): ✓ at the relay, ✓✓ seen (their seen receipt, UI-API.md); waiting or refused said in words. */
  function ticks(m) {
    if (m.dir !== 'out') return null;
    if (m.status === 'seen') return h('span', { class: 'seen', 'aria-label': 'Seen', title: 'Seen' }, ' ✓✓');
    if (m.status === 'sent') return h('span', { 'aria-label': 'Delivered to the relay', title: 'Delivered to the relay' }, ' ✓');
    if (m.status === 'queued') return h('span', null, m.code === 'no_reader' ? ' · not collected yet' : ' · waiting to send');
    // A standby's message (multi-device M2): it goes out through the device holding the seat, once that one reads it.
    if (m.status === 'waiting') return h('span', null, ` · Waiting for ${seatOf()}`);
    if (m.status === 'refused') return h('span', { class: 'warn', title: plain({ check: m.code ?? 'refused', message: m.detail }) }, ' · not sent');
    return null;
  }
  // Toasts: one live region (polite), each message for 3 s.
  const toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  document.body?.append?.(toasts);
  const toast = (t) => { const x = h('div', { class: 'toast' }, t); toasts.append(x); setTimeout(() => x.remove?.(), 3000); };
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
      if (!r?.ok) throw Object.assign(new Error(r?.message ?? `${op}: no answer`), { check: r?.check });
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
  const profileName = () => (S.prof?.name ? profLabel(S.prof) : backend === http ? 'This computer' : 'Sigelo');
  const myWords = () => S.prof?.words ?? S.me?.words ?? '';
  function chip() {
    S.chip = h('button', { type: 'button', class: 'pchip', onclick: openProfiles });
    fillChip();
    return S.chip;
  }
  function fillChip() {
    if (!S.chip) return;
    const me = S.snap?.me, online = me?.online, state = !me ? 'Connecting' : online ? 'Connected' : offline() ? 'Not connected' : 'Connecting';
    S.chip.setAttribute('aria-label', `${profileName()}, ${state.toLowerCase()}. Profiles`);
    put(S.chip, h('span', { class: `dot${!me ? ' off' : online ? '' : ' warn'}`, title: state }), h('span', { class: 't' }, h('b', null, profileName())), icon('down'));
  }
  const TABS = [['chats', 'Chats', 'chat'], ['agents', 'Agents', 'agent'], ['wallet', 'Wallet', 'wallet'], ['me', 'Me', 'me']];
  /** The bottom tabs; the Chats tab carries the unread count (drawn again at every poll, fillTabs). */
  function tabs(current) {
    const badge = h('span', { class: 'count tabcount', 'aria-hidden': 'true', hidden: true });
    const el = h('nav', { class: 'tabs', 'aria-label': 'Main' });
    S.tabs = { el, badge, current, wallet: null, chats: null };
    fillTabs();
    return el;
  }
  // The buttons again only when the Wallet tab comes or goes; else the count only, in place (a tab being tapped stays the same button).
  function fillTabs() {
    if (!S.tabs) return;
    if (S.tabs.wallet !== walletOn()) {
      const { el, badge, current } = S.tabs;
      S.tabs.wallet = walletOn();
      put(el, TABS.filter(([t]) => t !== 'wallet' || walletOn()).map(([t, label, ic]) =>
        h('button', { type: 'button', 'aria-current': t === current ? 'page' : null, 'data-tab': t, onclick: () => tab(t) }, h('i', null, icon(ic), t === 'chats' ? badge : null), h('span', null, label))));
      S.tabs.chats = [...el.childNodes].find((b) => b.getAttribute?.('data-tab') === 'chats') ?? null;
    }
    const n = chatsUnread(), { badge, chats } = S.tabs;
    badge.hidden = !n;
    badge.textContent = !n ? '' : n > 99 ? '99+' : String(n);
    if (n) chats?.setAttribute('aria-label', `Chats, ${n} unread`); else chats?.removeAttribute?.('aria-label');
  }
  /**
   * A screen's frame: the top bar (the profile chip on a tab root; else Back or Close, the title or `who`, and
   * `actions`), the body, `after` it (a chat's composer), a foot (its primary action), and on a tab root the tabs and the FAB. → the element.
   */
  function page({ title, tab: t, close, onBack, who, actions = [], body = [], after, foot, fab }) {
    S.onBack = t ? null : onBack ?? null;
    const bar = t ? [chip(), h('h1', { class: 'sr' }, title), h('span', { class: 'sp' }), actions]
      : [S.backBtn = ibtn(close ? 'x' : 'back', close ? 'Close' : 'Back', () => (onBack ? onBack() : back())), who ?? h('h1', null, title), actions];
    return h('div', { class: `screen${t ? ' tabbed' : ''}`, 'data-screen': S.view },
      h('header', { class: 'top' }, bar), h('div', { class: 'body' }, body), after ?? null, foot ? h('div', { class: 'foot' }, foot) : null,
      fab ?? null, t ? tabs(t) : null);
  }
  /** The floating button of a tab root (New chat, Add an agent). */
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
      h('div', { class: 'phead' }, h('h1', { class: bare ? 'sr' : null }, title ?? ''), bare ? h('span', { class: 'sp' }) : null, ibtn('x', 'Close', () => closeSheet())), lead ? h('p', { class: 'lead' }, lead) : null, body);
    const el = h('div', { class: 'sheet', onkeydown: (ev) => { if (ev.key === 'Escape') closeSheet(); } },
      h('button', { type: 'button', class: 'scrim', 'aria-label': 'Close', tabindex: '-1', onclick: () => closeSheet() }), panel);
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
  function ask({ title, text, yes, no = 'Cancel', danger = true, extra = [], check }) {
    return new Promise((resolve) => {
      let done = false;
      const end = async (v) => { if (done) return; if (v && check && !check()) return; done = true; await closeSheet(); resolve(v); };
      const s = sheet({ title, lead: text, onClose: () => { if (!done) { done = true; resolve(false); } },
        body: [h('div', { class: 'pad stack' }, extra, btn(yes, () => end(true), { kind: danger ? 'danger' : 'pri' }), btn(no, () => end(false)))] });
      void s;
    });
  }

  // What the page holds and what it waits for, said once above a tab's list (only when it needs the human).
  function statusCards() {
    const me = S.snap?.me, out = [];
    if (S.fatal && !S.snap) out.push(S.fatal.check === 'busy' ? busyCard() : h('div', { class: 'card warn' }, inlineError(S.fatal)));
    if (!me) return out;
    // Why, when the page knows (me.error: the last login's failure, kept across a restart); else what happens meanwhile.
    if (offline() && !me.pow) out.push(h('div', { class: 'card warn' }, row({ title: 'Not connected', sub: me.error ? plain(me.error) : 'Your messages wait here and go when you\'re back online.', subCls: 'wrap', end: tbtn('Retry', () => act(() => backend.call('POST', '/api/sync'))) })));
    const off = me.clock_offset;
    if (off !== null && off !== undefined && Math.abs(off) > 60) out.push(h('div', { class: 'card warn' }, h('p', null, `Your clock is ${Math.abs(off)} s ${off < 0 ? 'ahead of' : 'behind'} the relay's. Set it right, or codes fail.`)));
    const nc = notifyCard();
    if (nc) out.push(nc);
    // An agent's four words to compare (0.1.17: they waited on the Agents screen alone): on every tab's root.
    for (const x of S.snap?.enrol_words ?? []) out.push(h('div', { class: 'card warn', 'data-enrol-words': x.id }, row({ title: `${x.name} is waiting for you`, sub: 'Compare the four words to finish enrolling it', subCls: 'wrap', end: tbtn('Compare', () => go('enrol', { id: x.id })) })));
    if (me.pow) {
      const pct = Math.min(95, Math.round((100 * me.pow.elapsed_s) / Math.max(30, 2 * me.pow.expected_s)));
      const bar = h('i'); bar.style.width = `${pct}%`;
      out.push(h('div', { class: 'card' }, h('p', null, 'One-time setup, up to 2 minutes'), h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar), h('p', { class: 'help' }, `${me.pow.elapsed_s} s`)));
    } else if (me.pow_capped) {
      out.push(h('div', { class: 'card' }, h('p', null, `Setup paused at ${me.pow_capped.relay}: 3 tries today. Next automatic try at ${hhmm(me.pow_capped.next)}.`),
        h('div', { class: 'btns' }, btn('Try now', () => act(() => started('POST', '/api/pow/try')), { kind: 'pri' }))));
    } else if (me.pow_confirm) {
      out.push(h('div', { class: 'card' }, h('p', null, me.pow_confirm.detail),
        h('div', { class: 'btns' }, btn('Go on', () => act(() => backend.call('POST', '/api/pow/try', { pow_confirmed: true })), { kind: 'pri' }))));
    }
    const seat = seatBanner();
    if (seat) out.push(seat);
    const t = S.snap?.transfers;
    if (t?.asked && S.transfersSeen !== t.asked) {
      out.push(h('div', { class: 'card' }, h('p', null, t.asked === 1 ? 'A contact offers you a file.' : `${t.asked} files are offered to you.`),
        h('div', { class: 'btns' }, btn('See', () => go('files'), { kind: 'pri' }), btn('Later', () => { S.transfersSeen = t.asked; void refresh(); }))));
    }
    return out;
  }
  // The seat (one device sends and receives as you at a time, multi-device M3): "Take the seat" after a confirm, and a second
  // one when the other device was heard of in the last hour (decision G: GET /api/seat recent); with the words kept behind
  // the password, its own screen asks it (POST /api/seat/take {confirm, again?, password?}).
  const seatNow = () => backend.call('GET', '/api/seat').catch(() => null);
  async function seatTake(v) {
    v ??= await seatNow();
    const A = v?.holder ?? S.snap?.me?.seat?.holder ?? 'your other device';
    if (!(await ask({ title: 'Take the seat?', text: `This phone will send and receive as you. If ${A} comes back, it reads through this phone and hands over what it took: nothing is lost.`, yes: 'Take the seat', no: 'Not now' }))) return;
    const again = v?.recent === true;
    if (again && !(await ask({ title: `${A} was seen ${ago(v.seen)}`, text: `Take the seat only if ${A} is stopped or lost: two devices sending as you lose each other's messages.`, yes: 'Take it anyway', no: `Leave it with ${A}` }))) return;
    S.seatAgain = again;
    if (SEC.st?.kept) { void go('seat-take'); return; }
    void act(() => backend.call('POST', '/api/seat/take', { confirm: true, ...(again && { again: true }) }));
  }
  // A standby (multi-device M2): the device whose chats this one shows, and through which it sends.
  const seatOf = () => S.snap?.standby?.seat ?? 'your main device';
  // The seat: another device holding it, or a refusal seat_elsewhere; a standby reads through it.
  function seatBanner() {
    const seat = S.snap?.me?.seat, e = [S.note, S.fatal].find((x) => x?.check === 'seat_elsewhere');
    if (S.snap?.standby) {
      const w = S.snap.standby.waiting, seen = S.snap.standby.seen;
      return h('div', { class: 'card', 'data-standby': '' }, h('p', null, `Standby, reading through ${seatOf()}.`),
        h('p', { class: 'help' }, `${seen ? `Last seen ${hhmm(seen)}. ` : ''}${w ? `${w} message${w === 1 ? '' : 's'} waiting for ${seatOf()}.` : `Your messages go out through ${seatOf()}.`}`));
    }
    // In the app restored from seed (LOCAL): the seat is taken here, after a warning (POST /api/seat/take).
    if (seat && !seat.here) {
      return h('div', { class: 'card warn' }, h('p', null, `${seat.holder} sends and receives as you now: this ${LOCAL ? 'phone is a spare' : 'page doesn\'t'}.`),
        LOCAL ? h('div', { class: 'btns' }, btn('Take the seat', () => seatTake())) : h('p', { class: 'help' }, 'To move it here: sigelo-agent device seat take.'));
    }
    return e ? h('div', { class: 'card warn' }, h('p', null, 'Another device holds your seat: '), inlineError(e)) : null;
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
    if (typeof c.via.public === 'string') return h('p', { class: 'help', 'data-via': 'mine' }, 'Came by your public code · not compared');
    return h('p', { class: c.via.words === 'checked' ? 'ok' : 'help', 'data-via': 'theirs' }, c.via.words === 'checked' ? '✓ By their public code · words match their page' : 'By their public code · not checked against their page');
  }
  /** A busy mark (UI-API.md "Busy marks"): a turning ring; reduced motion, the word instead (ui.css). */
  const spinner = () => h('span', { class: 'spin', 'aria-hidden': 'true' });
  // More than one agent running (the mark's n: the session and its subagents): their number beside the ring.
  const busyN = (c) => (c?.busy_n > 1 ? h('b', { class: 'busyn', 'aria-hidden': 'true' }, String(c.busy_n)) : null);
  const busyLine = (c) => h('span', { class: 'busyline' }, spinner(), busyN(c), 'working…');
  const busyBubble = (c) => h('div', { class: 'msg in busy', role: 'status', 'aria-label': c?.busy_n > 1 ? `Working: ${c.busy_n} agents` : 'Working', 'data-busy': '' }, spinner(), busyN(c), h('span', { class: 'word' }, 'working…'));
  /** What a chat's row says under its name: the tier decides (own: the text; friend: a count; quiet: nothing). */
  function contactLine(c) {
    const unread = unreadOf(c), agent = kindOf(c) === 'agent', tag = () => h('span', { class: 'kind' }, kindWord(c));
    const lead = agent ? [tag(), ' · '] : [];
    if (c.status === 'pair_again') return [lead, h('span', { class: 'warn' }, 'Pair again')];
    if (!c.words_checked && c.words && !c.local) return [lead, h('span', { class: 'warn' }, typeof c.via?.public === 'string' ? 'Public code · not compared' : 'Compare four words')];
    if (c.status === 'waiting') return [lead, 'Waiting for their side'];
    if (c.not_collected) return [lead, 'Not collected yet'];
    if (c.tier === 'quiet') return agent ? tag() : '';
    if (c.tier === 'friend') return unread ? [lead, `${unread} new message${unread === 1 ? '' : 's'}`] : agent ? tag() : '';
    // Their agent works on a turn (UI-API.md "Busy marks"): the small wheel in place of the last message; no count, no badge.
    if (c.busy) return [lead, busyLine(c)];
    // Mine waiting (offline, or no reader yet): said after it, as the mock's offline list does.
    const wait = c.last?.dir === 'out' && c.last.status === 'queued' ? ' · waiting to send' : c.last?.dir === 'out' && c.last.status === 'waiting' ? ` · Waiting for ${seatOf()}` : '';
    return c.last ? [lead, `${c.last.dir === 'out' ? 'You: ' : ''}${c.last.text}${wait}`] : agent ? tag() : '';
  }
  function chatRows() {
    const items = allContacts().filter((c) => !chatDeleted(c)).map((c) => ({ at: c.last?.at ?? 0, name: c.name, row: () => row({
      start: avatar(kindOf(c), c.name, null, c.did), title: [c.name, bellOff(c)], sub: contactLine(c), attrs: { 'data-chat': c.did },
      end: [short(c.last?.at), countBadge(unreadOf(c), c)],
      onclick: () => go('chat', c.did) }) }));
    for (const g of (S.groups?.groups ?? []).filter(liveGroup)) {
      const sub = isHomeG(g) ? [homeLine(g), g.home_own ? null : ` · ${g.home}`]
        : g.status === 'pending' ? `${g.creator_name ?? 'Someone'} adds you · Join or leave`
          : g.status === 'moved' ? 'Moved: open the new group'
          : g.quiet && g.status === 'member' ? 'Agents paused: write to let them go on'
            : g.last ? `${g.last.mine ? 'You' : g.last.name}: ${g.last.text}` : `${g.members.length} members`;
      // A team (People and teams): a group where people bring their agents, people and agents both in its roster.
      items.push({ at: g.last?.at ?? 0, name: g.name, row: () => row({
        start: avatar('group', g.name, null, g.gid), title: [g.name, bellOff(g)], sub: [h('span', { class: 'kind' }, isTeam(g) ? 'Team' : 'Group'), ' · ', sub], attrs: { 'data-chat': g.gid },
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
    mount(page({ title: 'Chats', tab: 'chats', actions: [ibtn('search', 'Search messages', () => go('search')), ibtn('scan', 'Scan a QR', () => go('scan'))], body: [head, lst], fab: fabBtn('New chat', openNewChat) }));
    return async () => {
      put(head, statusCards(), noteCard());
      if (!S.snap) { put(lst, S.fatal ? null : h('p', { class: 'pad muted' }, 'Loading…')); return; }
      await Promise.all([groupsNow(), workersNow()]);
      const rq = requestCount(), rows = chatRows(), first = (S.snap.introductions ?? [])[0];
      const cut = S.snap.truncated;
      // The mock's hint, once: dismissed for good on this device.
      // UX review 12: only with two profiles or more (one has nothing to switch to).
      const hint = PROFILES && (S.profiles?.profiles?.length ?? 0) >= 2 && rows.length && prefs.get('hint-switch') !== 'off' ? h('div', { class: 'hint' }, h('p', null, 'Tap your name at the top to switch profiles.'),
        ibtn('x', 'Dismiss', () => { prefs.set('hint-switch', 'off'); void refresh(); })) : null;
      put(lst, hint,
        rq.any ? h('div', { class: 'list' }, row({ compact: true, start: h('span', { class: 'av', 'aria-hidden': 'true' }, icon('people')), title: 'Requests', cls: 'requests',
          sub: first ? `${first.name} wants to introduce ${first.purpose ? `an agent: ${first.purpose}` : 'an agent'}` : rq.answer ? 'Waiting for your answer' : 'Your codes and answers',
          end: rq.answer ? h('span', { class: 'count' }, String(rq.answer)) : null, onclick: () => go('requests') })) : null,
        rows.length ? h('div', { class: 'list' }, rows)
          : empty('No chats yet', 'Share your code with a person, or add your agent.', btn('Share my code', openNewChat, { kind: 'pri' }), btn('Add an agent', openAddAgent)),
        cut ? h('div', { class: 'pad center' }, h('p', { class: 'help' }, `The newest ${cut.kept} of each list are shown.`),
          btn('Show all', () => act(async () => { S.snap = await backend.call('GET', '/api/state?since=0&full=1'); }), { kind: 'ghost' })) : null);
    };
  });

  screen('requests', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' });
    mount(page({ title: 'Requests', body: [body] }));
    let links = null, at = 0;
    return async () => {
      if (!S.snap) return;
      if (S.snap.introductions?.length && (!links || Date.now() - at > 5000)) { links = await backend.call('GET', '/api/links').catch(() => links); at = Date.now(); }
      const cards = [];
      for (const x of links?.received ?? S.snap.introductions ?? []) {
        const answer = (b) => act(() => backend.call('POST', '/api/links/answer', { id: x.id, ...b }));
        cards.push(h('div', { class: 'card' }, h('p', null, h('b', null, x.name ?? x.from), ' wants to introduce ', h('b', null, x.peer_name ?? 'an agent'), '.'),
          h('p', { class: 'help' }, `"${x.purpose}"${x.note ? ` · ${x.note}` : ''}${x.exp ? ` · Ends ${inDays(x.exp)}` : ''}`),
          x.answer ? h('p', { class: 'help' }, x.answer === 'accepting' ? 'Accepting…' : 'Declining…')
            : [h('div', { class: 'btns' }, btn('Accept', () => answer({ accept: true }), { kind: 'pri' }), btn('Decline', () => answer({ accept: false }))),
              h('details', { class: 'more' }, h('summary', null, 'More'), h('div', { class: 'stack' },
                btn('Accept, show their messages', () => answer({ accept: true, tier: 'friend' })), btn('Decline and tell them', () => answer({ accept: false, tell: true })),
                btn(`Always accept from ${x.name ?? x.from}`, async () => { if (await ask({ title: `Always accept from ${x.name ?? x.from}?`, text: 'Their introductions are accepted by themselves, quiet.', yes: 'Always accept', danger: false })) void act(() => backend.call('POST', '/api/links/allow', { contact: x.from, allow: true })); })))]));
      }
      // Relay controls paired, their four words not confirmed yet (ui --remote --relay): confirmed here as in the terminal.
      for (const c of controlsWaiting()) {
        const answer = (match) => act(() => backend.call('POST', '/api/controls/confirm', { name: c.name, match }));
        cards.push(h('div', { class: 'card' }, h('p', null, h('b', null, c.name), ` wants to control this computer (${c.scope}). Does it show these four words?`),
          h('div', { class: 'pad' }, fourWords(c.words ?? '')), h('div', { class: 'btns' }, btn('Confirm', () => answer(true), { kind: 'pri' }), btn('Refuse', () => answer(false)))));
      }
      for (const i of S.snap.pending.invites) {
        const live = i.short && i.short_exp > relayNow();
        if (!live && !i.id) continue;
        const gname = i.group ? groupBy(i.group)?.name ?? 'a group' : null;
        cards.push(h('div', { class: 'card' }, h('p', null, h('b', null, `Your ${gname ? 'group ' : ''}code ${live ? i.short : ''}`.trim()), live ? ` is waiting for someone to use it${gname ? `: they join ${gname}` : ''}.` : ` for ${i.name} has run out.`),
          live ? h('p', { class: 'help' }, minutesLeft(i.short_exp), i.renew ? '. A new code appears when this one is used.' : '') : h('p', { class: 'help' }, 'Its long code works until ', when(i.exp)),
          h('div', { class: 'btns' }, i.id ? btn('Show it', () => go('my-code', { id: i.id })) : null,
            i.id ? btn('Cancel it', () => act(() => backend.call('POST', '/api/invite/cancel', { id: i.id })), { kind: 'ghost' }) : null)));
      }
      for (const a of S.snap.pending.answers) cards.push(h('div', { class: 'card' }, h('p', null, `Your answer to ${a.name} waits for them to come online once, until `, when(a.exp), '.')));
      for (const f of S.snap.pending.failed) cards.push(h('div', { class: 'card', 'data-failed': '' }, h('p', null, h('b', null, f.name ?? 'A pairing'), ': ', plain({ check: f.code, message: f.detail })),
        f.code ? tbtn('Copy details', () => copy(details({ check: f.code, message: f.detail }))) : null));
      for (const n of S.groups?.notices ?? []) cards.push(groupNotice(n));
      for (const g of (S.groups?.groups ?? []).filter((x) => isHomeG(x) && adminOf(x) && x.status === 'member' && x.requests)) {
        cards.push(h('div', { class: 'card', 'data-home-requests': g.gid }, h('p', null, h('b', null, `${g.requests} asking to join`), ` ${g.name}`), h('div', { class: 'btns' }, btn('Review', () => go('group-requests', g.gid), { kind: 'pri' }))));
      }
      put(body, noteCard(), cards.length ? cards : empty('Nothing waiting', 'Introductions and the codes you made show here.'));
    };
  });

  // New chat (Telegram's button): make my code, or type theirs; scan; a group; or enrol my own agent instead.
  function openNewChat() {
    const mine = h('div', { class: 'card' }), theirs = input({ autocapitalize: 'characters', placeholder: 'M4QX-8T2B', class: 'big', 'aria-label': 'Their code' });
    const M = { inv: null, busy: false, error: null, renew: true };
    const draw = () => {
      if (M.inv) {
        // A code that renews itself: the current one from the state (the next once this one is used).
        const now = M.inv.renew ? S.snap?.pending.invites.find((x) => x.id === M.inv.id) ?? M.inv : M.inv;
        put(mine, h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', { class: 'code sm' }, now.short ?? 'Long code made'), h('small', null, 'Works once, for ', countdown(now.short_exp ?? now.exp))),
          btn('Share', () => share(pairMessage(now.short ?? now.code, now.short_exp ?? now.exp)), { kind: 'pri', auto: true })),
        M.inv.renew ? h('p', { class: 'help' }, 'A new code appears when this one is used.') : null,
        tbtn('Show as QR', () => go('my-code', { id: M.inv.id })));
        return;
      }
      put(mine, h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, 'Your code'), h('small', { class: 'wrap' }, 'Works once, for 10 minutes')),
        btn(M.busy ? 'Making…' : 'Make my code', make, { kind: 'pri', auto: true, disabled: M.busy })),
        toggle('Renews itself', 'A new code once this one is used', M.renew, (on) => { M.renew = on; }), inlineError(M.error));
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
    sheet({ title: 'New chat', lead: 'Give them your code, or type theirs. Then you both compare your 4 words.', update, secret: true, body: [mine,
      h('div', { class: 'pad btns end' }, field('Their code', theirs), btn('Pair', pair, { auto: true })),
      list(row({ compact: true, start: icon('scan'), title: 'Scan their QR', onclick: () => go('scan') }),
        row({ compact: true, start: icon('people'), title: 'New group', sub: 'Anyone with its link can ask to join', onclick: () => go('group-make') }),
        row({ compact: true, start: icon('people'), title: 'Join a group', sub: 'With its code or link', onclick: () => go('group-join') })),
      list(row({ compact: true, start: icon('agent'), title: 'Your own agent?', sub: 'Enrol it instead: it acts as you', chev: true, onclick: () => go('enrol') }))] });
  }

  /** Compare four words with a new contact: They match (checked) or They don't (forgotten and blocked). */
  function compareBlock(c, foot) {
    const yes = () => act(() => backend.call('POST', '/api/words', { contact: c.did, match: true }));
    const no = async () => {
      if (await ask({ title: `Block ${c.name}?`, text: 'Different words mean someone else used the code. They are forgotten and can never pair with you again. Make a new code.', yes: 'They don\'t match: block' })) {
        void act(() => backend.call('POST', '/api/words', { contact: c.did, match: false }), () => { void toHome().then(openNewChat); });
      }
    };
    put(foot, btn('They match', yes, { kind: 'pri' }), btn('They don\'t match', no));
    return [h('p', { class: 'lead' }, `Read these to ${c.name}, by voice or another app. They see four words too.`), h('div', { class: 'card center' }, fourWords(c.words)),
      h('p', { class: 'help' }, 'Different words? Someone else used the code. Choose "They don\'t match" and make a new one.')];
  }
  /** After a pairing: the words to compare, then paired (its own screen, the mock's); null while the contact has not come yet. */
  function afterPairing(c, body, foot) {
    if (!c) return [h('p', { class: 'lead' }, 'Finishing the pairing…')];
    if (c.words_checked || c.local || !c.words) { put(foot); if (S.view !== 'paired') setTimeout(() => { if (S.view !== 'paired') void swap('paired', c.did); }, 0); return [h('p', { class: 'lead', role: 'status' }, 'Paired.')]; }
    return compareBlock(c, foot);
  }
  // Paired (the mock's): Close to Chats, Say hello into the chat.
  screen('paired', {}, (did) => {
    const c = contactBy(did) ?? { did, name: 'them' };
    mount(page({ close: true, onBack: () => home(), who: h('h1', { class: 'sr' }, 'Paired'), body: [h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('check')),
      h('h2', { class: 'big' }, `You and ${c.name} are paired`), h('p', { class: 'lead' }, 'Only the two of you can read this chat.'))],
    foot: [btn('Say hello', () => swap('chat', did), { kind: 'pri' })] }));
  });

  // My code: one person starts a chat with me; once, 10 minutes; then the four words (UI-API.md /api/invite).
  screen('my-code', { secret: true }, (arg) => {
    const M = { id: arg?.id ?? null, inv: null, busy: false, error: null, renew: true }, body = h('div', { class: 'pad stack' }), foot = h('div');
    const title = h('h1', null, 'My code');
    mount(page({ who: title, body: [body], foot: [foot] }));
    const make = async (o = {}) => {
      M.busy = true; M.error = null; await refresh();
      try { const r = await started('POST', '/api/invite', o); M.id = r.id; M.inv = r; S.stack[S.stack.length - 1].arg = { id: r.id }; if (ours()) H.replaceState(stateOf(S.stack.length - 1), ''); } catch (e) { M.error = e; }
      M.busy = false; await poll();
    };
    return () => {
      put(foot);
      if (!M.id) {
        put(body, h('p', { class: 'lead' }, 'A code lets one person start a chat with you. It works once, for 10 minutes. Then you both compare your 4 words.'),
          list(toggle('Renews itself', 'A new code appears when this one is used', M.renew, (on) => { M.renew = on; })),
          btn(M.busy ? 'Making a code…' : 'Make a code', () => make(M.renew ? { renew: true } : {}), { kind: 'pri', disabled: M.busy }), btn('I have their code', () => go('enter-code'), { kind: 'ghost' }),
          M.error ? [inlineError(M.error), h('p', { class: 'help' }, 'Their agent on another relay? Make a long code instead.'), btn('Make a long code', () => make({ long: true }))] : null);
        return;
      }
      const pend = S.snap?.pending.invites.find((x) => x.id === M.id), paired = S.snap?.pending.paired.find((x) => x.id === M.id);
      // A code that renews itself: always the state's, the next code in place of the one used.
      const fromPend = pend ? { id: pend.id, short: pend.short, short_exp: pend.short_exp, code: pend.code, exp: pend.exp, relay: pend.relay, renew: pend.renew === true } : null;
      const inv = pend?.renew ? fromPend : M.inv ?? fromPend;
      if (paired) { title.textContent = 'Compare four words'; put(body, afterPairing(contactBy(paired.paired), body, foot)); return; }
      title.textContent = 'My code';
      const again = () => { M.id = null; M.inv = null; return make(M.renew ? { renew: true } : {}); };
      if (!pend || !inv) { put(body, empty('This code is gone', 'It was used or cancelled.', btn('Make a new code', again, { kind: 'pri' }))); return; }
      const live = inv.short && inv.short_exp > relayNow();
      if (inv.short && !live) { put(body, empty('This code has run out', 'A code works once, for the time you chose. Make a new one.', btn('Make a new code', again, { kind: 'pri' }))); return; }
      const shown = inv.short ?? inv.code;
      // The last person who used a renewing code: compare four words with them.
      const last = pend.renew ? pend.used?.at(-1) : null, lastC = last ? contactBy(last.did) : null;
      put(body, last ? h('div', { class: 'card' }, h('p', null, h('b', null, lastC?.name ?? last.name), ' used your last code.'),
        lastC && !lastC.words_checked && lastC.words ? h('div', { class: 'btns' }, btn('Compare four words', () => go('compare', last.did), { kind: 'pri' })) : null) : null,
        h('div', { class: 'center stack' }, qrBox(shown), h('p', { class: inv.short ? 'code' : 'mono' }, shown),
        h('p', { class: 'lead' }, 'Works once, for ', countdown(inv.short ? inv.short_exp : inv.exp), '.'),
        inv.renew ? h('p', { class: 'help' }, 'A new code appears when this one is used.') : null,
        h('div', { class: 'btns' }, btn('Share', () => share(pairMessage(shown, inv.short ? inv.short_exp : inv.exp)), { kind: 'pri' }), btn('Copy', (ev) => copy(shown, ev?.target))),
        inv.short && inv.code ? h('details', { class: 'more' }, h('summary', null, 'Their agent on another relay?'), h('p', { class: 'help' }, 'Give them the long code instead:'), h('p', { class: 'mono card' }, inv.code), btn('Copy the long code', () => copy(inv.code))) : null,
        btn('Cancel this code', () => act(() => backend.call('POST', '/api/invite/cancel', { id: inv.id }), () => back()), { kind: 'ghost' })));
    };
  });

  // Their code: accept it (UI-API.md /api/accept), then the words.
  screen('enter-code', { secret: true }, (arg) => {
    const P = { busy: false, error: null, result: null }, body = h('div', { class: 'pad stack' }), foot = h('div');
    const code = input({ autocapitalize: 'characters', class: 'big', value: arg?.code ?? '', placeholder: 'M4QX-8T2B' }), name = input({ autocomplete: 'off', placeholder: 'Optional' });
    const title = h('h1', null, 'Enter their code');
    mount(page({ who: title, body: [body], foot: [foot] }));
    // A public code (PUB-…, or its link): the four words printed beside it, to check (UI-API.md "Public code").
    const words = input({ autocomplete: 'off', placeholder: 'Optional: as printed beside the code' });
    const isPub = () => /^\s*(pub|https:\/\/sigelo\.io\/join#)/i.test(code.value);
    code.addEventListener('input', () => void refresh());
    const wordsField = field('Their four words', words, 'For a public code: the words beside it. Another code\'s words pair nothing.');
    const form = () => [field('Their code', code, 'Upper or lower case, with or without the dash.'), isPub() ? wordsField : null, field('Their name, as you\'ll see it', name)];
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
      if (came && came.status !== 'waiting' && (r.status === 'connected' || came.words)) { title.textContent = 'Compare four words'; put(body, afterPairing(came, body, foot)); return; }
      title.textContent = 'Enter their code';
      put(foot, btn(P.busy ? 'Pairing…' : 'Pair', () => enter(), { kind: 'pri', disabled: P.busy }));
      const out = [];
      if (r?.status === 'waiting_approval') out.push(h('div', { class: 'card', 'data-approval': '' }, h('p', null, 'Sent. They accept each new chat; you show in Chats once they do. If not within 7 days, this request ends.')));
      if (r?.status === 'waiting') out.push(h('div', { class: 'card' }, h('p', null, 'Your answer is at the relay. It waits for their side to come online once', r.exp ? [', until ', when(r.exp)] : '', '. They show in Chats, with the four words, once they answer.')));
      else if (r?.status === 'pending') out.push(h('div', { class: 'card' }, h('p', null, 'Your answer has not reached the relay yet: it goes at the next connection.')));
      const e = P.error;
      if (e?.check === 'code_expired') {
        title.textContent = 'Code expired'; put(foot);
        put(body, empty('This code has run out', 'Codes work for 10 minutes, once. Ask for a new one, or make yours.', btn('Make my code', () => swap('my-code'), { kind: 'pri' }),
          btn('Enter another code', () => { P.error = null; code.value = ''; void refresh(); })));
        return;
      }
      if (e) {
        const why = {
          park_unknown: `No invite waits under this code at ${me?.relay ?? 'your relay'}. It ran out (10 minutes), was used (once only), or is mistyped: ask for a new code.`,
          code_expired: 'This code has run out. Codes work for 10 minutes, once. Ask for a new one.',
          mailbox_taken: 'This code was answered already, by someone else. Ask for a new one.',
          short_code: 'Not a code Sigelo knows. Check it with whoever gave it to you.',
          public_paused: 'This public code is paused by its owner. Try again later.',
          public_cap: 'This public code took all its new chats for today. Try again tomorrow.',
          words: 'The four words are not the ones of this code\'s owner: not the code their page published. Nothing was paired.',
        }[e.check];
        out.push(h('div', { class: 'card warn' }, why ? h('p', null, why) : inlineError(e)));
        if (e.long) out.push(h('div', { class: 'card' }, h('p', null, 'The short code is used up. Its long code:'), h('p', { class: 'mono' }, e.long), h('div', { class: 'btns' }, btn('Use the long code', () => { code.value = e.long; return enter(e.long); }, { kind: 'pri' }))));
      }
      if (P.busy && me?.pow) out.push(...statusCards().filter((x) => x));
      put(body, form(), out);
    };
  });

  // Compare four words with a contact (a pairing not checked yet).
  screen('compare', {}, (did) => {
    const body = h('div', { class: 'pad stack' }), foot = h('div');
    mount(page({ title: 'Compare four words', body: [body], foot: [foot] }));
    return () => { const c = contactBy(did); put(body, c ? afterPairing(c, body, foot) : empty('Not a contact', 'It was forgotten.')); };
  });

  // Scan a sigelo QR: a pairing code opens Enter their code; the camera, an image or pasted text (scanner()).
  screen('scan', { secret: true }, () => {
    const say = h('p', { class: 'help', role: 'status' });
    const sc = scanner(async (t) => {
      const text = t.trim();
      // A group's code or its link (GRP-…): the join screen.
      if (GRP_TEXT.test(text)) { sc.stop(); await swap('group-join', { code: text }); return true; }
      if (/^[0-9a-z]{4}-?[0-9a-z]{4}$/i.test(text) || /^sgl1/i.test(text)) { sc.stop(); await swap('enter-code', { code: text }); return true; }
      say.textContent = /^SIGELO:(DEV|CTL|UI):/.test(text) ? 'A device or computer code: use it under Me → Devices and computers.' : 'Not a Sigelo code this app reads.';
      return false;
    });
    S.leave = () => sc.stop();
    mount(page({ title: 'Scan', body: [h('div', { class: 'pad stack' }, h('p', { class: 'lead center' }, 'Point at a Sigelo QR: a person, an agent, a shop or your computer.'), sc, say, btn('Type a code instead', () => swap('enter-code')))] }));
    return () => {};
  });

  // ---- a chat with a contact
  const kb = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  // A file received (sigelo-file/0): the carrier's line "file <name> (<n> bytes), saved at <path>": the name and size, the place small.
  function fileText(t) {
    const m = /^file (.+) \((\d+) bytes\), saved at (.+)$/s.exec(String(t ?? ''));
    if (!m) return h('div', { class: 'text' }, t);
    return h('div', null, h('div', { class: 'text' }, h('b', null, m[1]), ` · ${kb(Number(m[2]))}`), h('div', { class: 'path' }, 'Saved on this machine: ', m[3]));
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
    return { mark: at < 0 ? null : h('div', { class: 'newmsgs', role: 'separator', 'data-unseen': '' }, h('span', null, 'New messages')), at, open };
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
    for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, reset);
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
      put(el, q ? [h('div', { class: 'quote' }, h('b', null, q.who), q.text), ibtn('x', 'Drop the reply', () => { Q.set(null); onChange(); })] : null);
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
    return h('button', { type: 'button', class: 'quote', onclick: (ev) => { ev.stopPropagation?.(); jumpTo(target); } }, h('b', null, who), text ?? 'A message not shown here');
  }
  function jumpTo(sel) {
    const el = sel ? [...(app.querySelectorAll?.('.msg') ?? [])].find((e) => e.getAttribute?.(sel[0]) === sel[1]) : null;
    if (!el) { toast('That message is not loaded here'); return; }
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
      J.el.setAttribute('aria-label', J.count ? `To the newest message, ${J.count} new` : 'To the newest message');
    };
    J.el = h('button', { type: 'button', class: 'jump', hidden: true, 'aria-label': 'To the newest message', onclick: () => { J.count = 0; toEnd(); show(); } }, icon('down'), n);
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
  function richText(t) {
    const out = [];
    let at = 0;
    for (const m of String(t).matchAll(LINK_RE)) {
      let u = m[0];
      const tail = /[.,;:!?)\]}'"»]+$/.exec(u)?.[0] ?? '';
      if (tail) u = u.slice(0, -tail.length);
      let ok = false;
      try { ok = ['https:', 'http:'].includes(new URL(u).protocol); } catch {}
      if (!ok) continue;
      if (m.index > at) out.push(String(t).slice(at, m.index));
      // A group's link (https://sigelo.io/join#GRP-… or #name@relay) opens the join screen here, not the browser.
      const grp = /^https:\/\/sigelo\.io\/join#(?:GRP[-\s]|[A-Za-z0-9-]{3,32}@)/i.test(u);
      out.push(h('a', { class: 'link', href: u, target: '_blank', rel: 'noopener noreferrer', onclick: (ev) => { ev.stopPropagation?.(); if (grp) { ev.preventDefault?.(); void go('group-join', { code: u }); } } }, u));
      at = m.index + u.length;
    }
    if (at < String(t).length) out.push(String(t).slice(at));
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
  function mdText(t) {
    const lines = String(t ?? '').replace(/\r\n?/g, '\n').split('\n'), out = [];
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
  function inlineMd(s) {
    const out = [];
    let at = 0;
    for (const m of s.matchAll(INLINE_MD)) {
      const from = m.index + (m[1]?.length ?? m[5]?.length ?? 0);
      if (from > at) out.push(...richText(s.slice(at, from)));
      out.push(m[2] !== undefined ? h('code', { class: 'icode' }, m[3]) : m[4] !== undefined ? h('b', null, richText(m[4])) : m[6] !== undefined ? h('i', null, richText(m[6])) : richText(`${m[7]} (${m[8]})`));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(...richText(s.slice(at)));
    return out.flat();
  }
  /** A fenced block: the code as sent, scrolled sideways, and Copy for exactly it (every line break kept). */
  function codeBlock(body, lang) {
    return h('div', { class: 'codeblock' },
      h('button', { type: 'button', class: 'copycode', 'aria-label': lang ? `Copy the ${lang} code` : 'Copy the code', onclick: (ev) => { ev.stopPropagation?.(); return copy(safeText(body)); } }, 'Copy'),
      h('pre', null, h('code', lang ? { 'data-lang': lang } : null, body)));
  }
  // Copying keeps every line break (0.1.19: a three-line command pasted from a bubble came out as one line). Each
  // message's text element keeps the text as written; a copy of all of it puts that on the clipboard, a copy of a part
  // the text nodes it covers, a line break between blocks (lines, list items, code), the controls (Copy, the signature,
  // a quote, the time) left out. The copy event (Copy on a phone, Ctrl+C) and the signed-message screen's Copy text.
  const SRC = new WeakMap();
  function msgText(t, tag = 'div', md = true) {
    const el = h(tag, { class: 'text' }, md ? mdText(t) : t);
    SRC.set(el, safeText(String(t ?? '').replace(/\r\n?/g, '\n')));
    return el;
  }
  const NOCOPY = /\b(meta|sig|quote|copycode)\b/, BLOCK = /^(DIV|P|PRE|UL|OL|LI)$/;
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
    const t = copiedText(sel.getRangeAt(0));
    if (t === null) return;
    ev.clipboardData.setData('text/plain', t);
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
    const text = h('textarea', { rows: 1, placeholder, 'aria-label': 'Message', 'data-keep': '' });
    if (draft) text.value = prefs.get(draftKey(draft)) ?? '';
    const keep = () => { if (draft) prefs.set(draftKey(draft), text.value.trim() ? text.value.slice(0, DRAFT_MAX) : null); };
    // The box grows with what is typed, up to a third of the screen (ui.css), and back after Send; the draft kept as it goes.
    const fit = () => { keep(); if (!text.style) return; text.style.height = 'auto'; if (text.scrollHeight) text.style.height = `${text.scrollHeight + 2}px`; };
    const sendBtn = ibtn('send', 'Send', async () => {
      const t = text.value;
      if (!t.trim()) return;
      sendBtn.disabled = true;
      try { await onSend(t, () => { text.value = ''; fit(); }); } finally { sendBtn.disabled = false; }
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
    const tray = h('div', { class: 'tray', role: 'group', 'aria-label': 'Attach', hidden: true });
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
    M.plus = ibtn('plus', 'Attach', () => (tray.hidden ? open() : M.close()));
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
    const el = h('div', { class: 'cmds', role: 'group', 'aria-label': 'Commands', hidden: true }), K = { el, C: null, list: () => undefined, key: null, opened: () => {} };
    const cmdBtn = (x) => h('button', { type: 'button', class: 'cmd', onclick: () => { K.C.text.value = `/${x.name}${x.args ? ' ' : ''}`; K.show(null); K.C.fit(); K.C.text.focus?.(); } },
      h('b', null, `/${x.name}`, x.args ? h('span', null, ` ${x.args}`) : null), h('small', null, x.help));
    K.show = (t) => {
      const m = typeof t === 'string' ? /^\/([\w-]*)$/.exec(t) : null, all = K.list() ?? [], hits = m ? all.filter((x) => x.name.startsWith(m[1].toLowerCase())) : [];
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
    return [pick ? ['image', 'Photo', () => pickAndSend(target, who, true)] : null,
      ts?.camera ? ['camera', 'Camera', () => shoot(target, who)] : null,
      pick ? ['file', 'File', () => pickAndSend(target, who)] : toPerson && S.snap?.transfers ? ['file', 'File', () => go('files', { to: target.to })] : null,
      ts?.voice && canVoice() ? ['mic', 'Voice', () => recordVoice(target, who)] : null];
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
    const C = composer('Message', (t, clear) => act(() => backend.call('POST', '/api/send', { to: did, text: t, ...(RQ.get() && { re: RQ.get().n }) }), () => { clear(); RQ.set(null); S.msgsSeq = -1; K.show(null); }), lead, [RQ.el, M.tray, K.el], `c:${did}`);
    K.bind(C, () => contactBy(did)?.host?.commands);
    // The "/" beside "+" for my agent that takes commands (UX review 4, mockup 04); the first time, one line under the box.
    const slash = h('button', { type: 'button', class: 'ib slash', 'aria-label': 'Commands', title: 'Commands', onclick: () => K.all(`Commands ${contactBy(did)?.name ?? 'it'} takes`) }, '/');
    const hint = h('p', { class: 'help cmdhint', 'data-cmd-hint': '', hidden: true });
    K.opened = () => { if (prefs.get('cmd-hint') === null) { prefs.set('cmd-hint', '1'); hint.hidden = true; } };
    C.el.append(hint);
    const J = jumpLatest();
    C.el.append(J.el);
    const heading = h('h1', { class: 'sr' });
    // The bar: Back, the name (avatar and name, one control: the chat settings, or my agent's page), Pay with the Wallet on.
    const payBtn = tbtn('Pay', () => pay(did)), payAt = h('span', null, walletOn() ? payBtn : null);
    // Call: only a person online, from a page that can call.
    const callBtn = ibtn('phone', 'Call', () => void callStart(did)), callAt = h('span', null, callable(contactBy(did)) ? callBtn : null);
    mount(page({ who, actions: [callAt, ibtn('search', 'Search this chat', () => go('search', { contact: did })), payAt], body: [heading, alerts, thread], after: C.el }));
    notifyOut({ tag: tagOfChat(did), cancel: true }); bannerHide(tagOfChat(did)); N.count.delete(tagOfChat(did));   // its notification, if one is up: read now
    prefs.set(deletedKey(did), null);   // a deleted chat opened again: a new one, in Chats again
    let first = true;
    const asked = new Map();   // a payment request answered in this chat: what it says after (the mock's "Done. scout was told.")
    const answered = new Map();   // an approval or question answered here (n → the text sent), until the history shows it
    return async () => {
      const c = contactBy(did);
      await workersNow();
      if (!c) { put(who, h('span', { class: 'mid' }, h('b', null, 'Gone'))); put(alerts, h('div', { class: 'card' }, h('p', null, 'Not a contact any more (forgotten).'))); return; }
      const w = mine(), k = kindOf(c), seen = presenceText(c);
      heading.textContent = safeText(c.name);
      if (walletOn() !== payAt.contains(payBtn)) put(payAt, walletOn() ? payBtn : null);
      if (callable(c) !== callAt.contains(callBtn)) put(callAt, callable(c) ? callBtn : null);
      // Under the name: "your agent", else "agent" or "support desk" for one (UI-API.md "Kinds"), then presence.
      const label = w ? 'your agent' : k === 'agent' ? kindWord(c).toLowerCase() : '';
      put(who, avatar(k, c.name, null, c.did), h('span', { class: 'mid' }, h('b', null, c.name, bellOff(c)), h('small', { class: c.online ? 'ok' : null, 'data-kind': label || null }, [label, seen].filter(Boolean).join(' · '))));
      const ts = await transferSettingsNow();
      // My agent's chat: its settings first, then the "+" (photos and files only: its allowance is paid on its own screen).
      const cmds = ownAgent(c) ? c.host?.commands ?? [] : [];
      put(lead, M.set([...fileChoices({ to: did }, c.name, ts, !w),
        !w && walletOn() ? ['coin', 'Pay', () => pay(did)] : null, !w ? ['pen', 'Signed message', () => go('sign', { to: did })] : null]), cmds.length ? slash : null);
      hint.hidden = !cmds.length || prefs.get('cmd-hint') !== null;
      if (!hint.hidden) hint.textContent = `${safeText(c.name)} takes commands: tap / to see them`;
      C.text.placeholder = w ? `Message ${c.name}` : 'Message';
      const al = [noteCard()];
      // My agent's payment requests (the mock's chat-scout): in its chat, Allow once or Decline; the request screen has the details.
      if (w) {
        if (S.keeper?.state !== 'elsewhere') await keeperNow().catch(() => null);
        for (const r of requestsOf(w.worker)) {
          const key = `${r.keeper} ${r.nonce}`, a = policyOf(r.worker), cap = a?.approval_above ?? null;
          if (asked.has(key)) continue;
          const answer = (route, word) => act(() => backend.call('POST', route, { keeper: r.keeper, nonce: r.nonce }), (x) => { asked.set(key, word); S.keeperAt = 0; void x; toast(`Done. ${c.name} was told.`); });
          al.push(h('div', { class: 'card ask', 'data-request': key }, h('p', null, h('b', null, `${c.name} wants to pay ${xmr(r.amount)} XMR`), r.purpose ? ` for ${r.purpose}.` : '.',
            cap !== null && cap !== '0' ? ` That's above the ${xmr(cap)} XMR it may spend without asking.` : ''),
          h('div', { class: 'btns' }, btn('Allow once', () => answer('/api/keeper/approve', 'allowed'), { kind: 'pri' }), btn('Decline', () => answer('/api/keeper/refuse', 'declined'))),
          tbtn('Who it pays, and why', () => go('approve', { keeper: r.keeper, nonce: r.nonce }))));
        }
        for (const [key, word] of asked) if (!requestsOf(w.worker).some((r) => `${r.keeper} ${r.nonce}` === key)) asked.delete(key); else al.push(h('div', { class: 'card soft' }, h('p', null, `Done (${word}). ${c.name} was told.`)));
      }
      if (c.status === 'pair_again') al.push(h('div', { class: 'card warn' }, h('p', null, c.re_pair === 'own_recovery' ? 'You recovered your identity: pair again.' : 'They recovered their identity: pair again.'), h('div', { class: 'btns' }, btn('Pair again', () => go('my-code'), { kind: 'pri' }))));
      else if (c.status === 'waiting') al.push(h('div', { class: 'card' }, h('p', null, 'Waiting for their side: messages go once their keys come.')));
      if (c.not_collected) al.push(h('div', { class: 'card' }, h('p', null, 'Not collected yet: their side has not been online since.'), h('div', { class: 'btns' }, btn('Retry now', () => act(() => backend.call('POST', '/api/sync'))))));
      if (!c.words_checked && c.words && !c.local) al.push(h('div', { class: 'card warn' }, h('p', null, 'Compare four words with them to know it\'s really them.'), h('div', { class: 'btns' }, btn('Compare four words', () => go('compare', did), { kind: 'pri' }))));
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
      const U = unseenIn(did, r, first, (m) => m.n, (m) => m.dir === 'in' && (!m.call || m.call.state === 'missed'));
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
      const payState = (p) => { const t = S.hist?.entries?.find((x) => x.txid === p.txid); return t ? (txStatus(t) ?? 'confirmed') : 'sent'; };
      const payBubble = (m) => h('div', { class: 'msg out pay', 'data-pay': m.pay.txid }, h('span', { class: 'tag' }, 'You paid'), h('b', null, `${xmr(m.pay.amount)} XMR`),
        h('span', { class: 'tag' }, [m.pay.note, payState(m.pay)].filter(Boolean).join(' · ')), h('span', { class: 'meta' }, hhmm(m.at), ticks(m)));
      if (r.messages.some((m) => m.pay) && walletOn() && !S.hist && !S.histAsked) { S.histAsked = true; void walletNow().then(() => historyNow()).then((x) => { if (x) { S.msgsSeq = -1; void refresh(); } }); }
      // A signed statement (UI-API.md "Signed statements"): the text as signed, and "Signed by … · check" (task 11: the chat, the link).
      const stBubble = (m) => {
        const v = m.statement, by = v?.by, who = !v?.valid ? null : by?.kind === 'me' ? 'you' : by?.name ? by.name.split(' ')[0] : 'someone you don\'t know';
        return h('div', { class: `msg ${m.dir}`, 'data-statement': String(m.n) }, msgText(v?.valid ? v.text : m.text, 'div', false),
          h('button', { type: 'button', class: `sig${v?.valid ? '' : ' bad'}`, onclick: () => go('statement', { text: m.text }) }, icon('shield'), v?.valid ? `Signed by ${who} · check` : 'Signature not valid · check'),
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
          end = said !== null ? h('p', { class: 'help' }, /^\s*y/i.test(String(said)) ? 'Allowed' : 'Denied')
            : [gone ? h('p', { class: 'help' }, 'Expired') : null, h('div', { class: 'btns' }, btn('Allow', () => send(`yes ${a.code}`), { kind: 'pri', disabled: gone }), btn('Deny', () => send(`no ${a.code}`), { disabled: gone }))];
        } else end = said !== null ? h('p', { class: 'help' }, `Answered: ${String(said).split('\n')[0].slice(0, 120)}`) : q.options ? h('div', { class: 'btns' }, q.options.map((o) => btn(o, () => send(o)))) : null;
        return h('div', { class: 'msg in prompt', 'data-prompt': String(m.n) }, a ? [h('b', null, a.tool), msgText(a.summary, 'div', false)] : msgText(q.question), end, h('span', { class: 'meta' }, hhmm(m.at)));
      };
      const pick = (m) => () => { RQ.set({ n: m.n, who: m.dir === 'out' ? 'You' : c.name, text: String(m.text).split('\n')[0].slice(0, 120) }); C.text.focus?.(); };
      // A call's line ("Call · 4:12", "Missed call", "Declined"): local, never sent; no audio kept.
      const callLine = (m) => h('div', { class: `callline ${m.dir}${m.call.state === 'missed' ? ' missed' : ''}`, 'data-call': m.call.state }, icon('phone'), h('span', null, m.text), h('span', { class: 'meta' }, hhmm(m.at)));
      FV.gen += 1;
      put(thread, r.messages.length ? threadOf(r.messages, (m) => m.call ? callLine(m) : (m.approval || m.question) && c.tier === 'own' ? promptBubble(m) : m.pay ? payBubble(m) : m.statement ? stBubble(m) : m.photo ? photoBubble(m, recs, did, c.name) : m.voice ? voiceBubble(m, recs, did, c.name) : m.file ? fileBubble(m, recs, did, c.name) : replyable(h('div', { class: `msg ${m.dir}`, 'data-n': String(m.n), ...(m.dir === 'in' && tapOf(m)) },
        m.re ? quoteIn(m.re.dir === 'out' ? 'You' : c.name, m.re.text, m.re.n === null ? null : ['data-n', String(m.re.n)]) : null,
        m.label && m.label !== 'sigelo-file/0' && !m.re ? h('span', { class: 'who' }, m.label) : null,
        m.label === 'sigelo-file/0' ? fileText(m.text) : msgText(m.text),
        m.link ? h('span', { class: 'help' }, `Introduced: ${m.link.purpose}`) : null,
        m.dir === 'in' ? h('button', { type: 'button', class: 'meta', 'aria-label': `${hhmm(m.at)}. Check who signed it`, onclick: (ev) => { ev?.stopPropagation?.(); void go('signed', { did, n: m.n }); } }, hhmm(m.at))
          : h('span', { class: 'meta' }, hhmm(m.at), ticks(m))), pick(m)), U.mark, U.at) : h('span', { class: 'day' }, 'No messages yet. Say hello.'), c.busy ? busyBubble(c) : null);
      fileSweep();
      if (U.open) { U.mark.scrollIntoView?.({ block: 'start' }); J.count = S.unseen.n; } else if (end && !again) toEnd();
      seekIn(did, thread);
      J.saw(r.messages.filter((m) => m.dir === 'in').map((m) => m.n), end && !U.open && !again);
    };
  });

  // Signed message (the mock's verify-result): who signed a message of theirs, from what the carrier checked on arrival
  // (the envelope's signature, by the key their chain ends at) and the four words compared. arg: {did, n}.
  screen('signed', {}, (arg) => {
    const body = h('div', { class: 'pad stack' });
    mount(page({ title: 'Signed message', body: [body] }));
    let r = null;
    return async () => {
      const c = contactBy(arg?.did);
      if (!c) { put(body, empty('Not a contact', 'It was forgotten.')); return; }
      if (!r) r = await backend.call('GET', `/api/messages?contact=${encodeURIComponent(c.did)}`).catch((e) => ({ error: e }));
      const m = r.messages?.find((x) => x.n === arg.n && x.dir === 'in');
      if (!m) { put(body, inlineError(r.error), empty('Not here any more', 'This message was cleared from this device.')); return; }
      const t = m.iat ?? m.at, at = new Date(t * 1000).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
      put(body, h('div', { class: 'card soft' }, h('p', { class: 'ok big-ok' }, `✓ Signed by ${c.name}`),
        h('p', { class: 'help' }, c.words_checked ? 'Their four words match the ones you compared. Not changed since they signed it.'
          : 'Not changed since they signed it. Compare four words with them to know the key is theirs.')),
        c.words_checked || !c.words || c.local ? null : btn('Compare four words', () => go('compare', c.did), { kind: 'pri' }),
        h('div', { class: 'list' }, kv('Signed', at), kv('By', [c.name, c.words ? ` · ${words4(c.words).join(' ')}` : ''].join(''))),
        h('div', { class: 'card' }, m.label === 'sigelo-file/0' ? fileText(m.text) : msgText(m.text, 'p', false)),
        m.label === 'sigelo-file/0' ? null : btn('Copy the text', () => copy(safeText(String(m.text).replace(/\r\n?/g, '\n'))), { kind: 'ghost' }),
        btn('Check another message', () => go('check')));
    };
  });

  const TIERS = [['own', 'Show them'], ['friend', 'Just a count', 'A notice, read when you open the chat'], ['quiet', 'Quiet', 'Nothing until you open the chat']];
  // An agent's tier is trust (the agent page's words); a person has none to set: on, quiet or off (Notifications).
  const AGENT_TIERS = [['own', 'Works for me', 'Its messages shown in full. For agents you run.'], ['friend', 'Just a count', 'A notice, read when you open the chat'], ['quiet', 'Reads the web', 'Low trust: you read it when you choose.']];
  /** Rename in a sheet: one field, Save. */
  function renameSheet(title, value, save, help) {
    const name = input({ value, maxlength: '64' }), say = h('div');
    const go_ = async () => { try { await save(name.value.trim()); await closeSheet(); await poll(); } catch (e) { put(say, inlineError(e)); } };
    sheet({ title, body: [h('div', { class: 'pad stack' }, field('Name', name, help), say, btn('Save', go_, { kind: 'pri' }))] });
    name.focus?.();
  }
  screen('chat-info', {}, (did) => {
    const body = h('div');
    mount(page({ title: 'Chat settings', body: [body] }));
    // Their files (the accept rule, TRANSFER.md): this contact's size for the accept rule, or the default (Files).
    let auto = null, moreOpen = false;
    const loadAuto = async () => { const [L, st] = await Promise.all([transfersNow(), transferSettingsNow()]); if (L && st) { auto = { mb: L.auto?.[did] ?? null, def: st.auto_mb ?? 25, route: L.route?.[did] ?? null, routeDef: st.route ?? ROUTE_DEFAULT, tor: !!(st.tor_daemon?.serve || st.tor_daemon?.connect) }; void refresh(); } };
    // How this person's files go (UX review 10): their own route, or the default (Settings → Privacy), in a sheet.
    const routeSheet = (c) => {
      const say = h('div');
      const pick = async (v) => {
        try { await backend.call('POST', '/api/transfers/direct', { contact: did, route: v === '' ? null : v }); await closeSheet(); await loadAuto(); } catch (e) { put(say, inlineError(e)); }
      };
      sheet({ title: `How files go with ${c.name}`, lead: 'Photos and files you send them, and theirs to you.', body: [radios('How files go with them',
        [['', `Default (${ROUTE_WORD[auto.routeDef].toLowerCase()})`, 'As Settings, Privacy says'], ...routeChoices(auto.tor || auto.route === 'tor')], auto.route ?? '', pick), say] });
    };
    if (S.snap?.transfers) void loadAuto();
    const autoBox = (c) => {
      if (!auto) return null;
      const opts = [['', `Default (${auto.def ? `up to ${auto.def} MB` : 'always ask'})`], ['0', 'Always ask'], ...[10, 25, 100, 500, 2000].map((n) => [String(n), `Up to ${n} MB`])];
      if (auto.mb !== null && !opts.some(([v]) => v === String(auto.mb))) opts.push([String(auto.mb), `Up to ${auto.mb} MB`]);
      const el = select('Their files without asking', opts, auto.mb === null ? '' : String(auto.mb));
      el.addEventListener('change', () => act(() => backend.call('POST', '/api/transfers/auto', { contact: did, mb: el.value === '' ? null : Number(el.value) }), () => loadAuto()));
      // As the rule counts them (transfer-engine.mjs trustOf): own, or words compared, not quiet, not by a public code.
      const counts = c.tier === 'own' || c.ours === true || (c.words_checked && c.tier !== 'quiet' && !c.via);
      return [sec('Their files'), h('div', { class: 'pad stack' }, field('Accept without asking', el,
        counts ? 'Larger ones are asked first.' : c.words_checked ? 'Asked anyway: quiet, or came by a public code.' : 'Asked anyway until you compare four words with them.'))];
    };
    return () => {
      const c = contactBy(did);
      if (!c) { put(body, empty('Not a contact', 'It was forgotten.')); return; }
      // An agent of mine: its one page (settings, session, allowance, its messages, about).
      if (ownAgent(c)) { void swap('agent', did); return; }
      const block = async () => {
        if (await ask({ title: `Block ${c.name}?`, text: 'This is permanent: they can never pair with you again, and their agents are removed too.', yes: `Block ${c.name}`, no: `Keep ${c.name}` })) {
          void act(() => backend.call('POST', '/api/forget', { contact: did }), () => home());
        }
      };
      const clear = async () => {
        if (await ask({ title: `Clear this chat?`, text: `Every message with ${c.name} kept on this ${LOCAL || SHELL ? 'phone' : 'computer'} is deleted. ${c.name} stays a contact.`, yes: 'Clear this chat', no: 'Keep the messages' })) {
          void act(() => backend.call('POST', '/api/history/clear', { contact: did }), () => toast('Chat cleared.'));
        }
      };
      const del = async () => {
        if (await ask({ title: `Delete this chat on this ${LOCAL || SHELL ? 'phone' : 'computer'}?`, text: 'Your contact keeps theirs. You can start a new one any time.', yes: 'Delete this chat', no: 'Keep it' })) {
          void act(() => backend.call('POST', '/api/history/clear', { contact: did }), () => {
            prefs.set(deletedKey(did), String(c.last?.at ?? 0)); prefs.set(draftKey(`c:${did}`), null);
            toast('Chat deleted.'); home();
          });
        }
      };
      // UX review 11: on top what people use (Message, Pay, Friends' agents, Introduce, Notifications, Can call me,
      // Rename, the four words); "This is", Their files, how files go, online, Clear, Delete and Block under a folded More.
      const more = h('details', { class: 'more', 'data-chat-more': did, ...(moreOpen && { open: true }) }, h('summary', null, 'More'),
        sec('This is'),
        // Its kind (UI-API.md "Kinds"): a person, an agent or a support desk; derived by the page or said by the contact, or set here.
        // An agent or a desk carries the square mark and its label, and is never called.
        radios('This is', [['person', 'A person'], ['agent', 'An agent', 'The agent mark, no calls'], ['desk', 'A support desk', 'Labelled "support desk", no calls']],
          c.kind === 'desk' ? 'desk' : kindOf(c), (v) => act(() => backend.call('POST', '/api/kind', { contact: did, kind: v }))),
        h('p', { class: 'pad help', 'data-kind-from': c.kind_set ? 'you' : 'page' }, c.kind_set ? 'You set this.' : kindOf(c) === 'agent' ? 'Known from its pairing.' : 'Nothing says otherwise.'),
        autoBox(c),
        auto ? list(row({ compact: true, title: 'How files go', sub: auto.route ? ROUTE_WORD[auto.route] : `Default (${ROUTE_WORD[auto.routeDef].toLowerCase()})`, chev: true, attrs: { 'data-route-row': did }, onclick: () => routeSheet(c) })) : null,
        h('div', { class: 'list' },
          toggle('Sees when I\'m online', c.presence === 'own' ? 'Your own agent always sees it.' : null, c.presence !== 'deny', (allow) => act(() => backend.call('POST', '/api/presence', { contact: did, allow })), { disabled: c.presence === 'own' }),
          row({ compact: true, title: 'Clear this chat', onclick: clear }),
          row({ compact: true, title: 'Delete this chat', sub: `On this ${LOCAL || SHELL ? 'phone' : 'computer'} only: ${c.name} stays a contact`, onclick: del })),
        h('div', { class: 'pad' }, btn(`Block ${c.name}…`, block, { kind: 'danger' }), h('p', { class: 'help center' }, 'Permanent: they can never pair with you again.')));
      more.addEventListener('toggle', () => { moreOpen = more.open === true; });
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, picButton(kindOf(c), c.name, did, `Picture for ${c.name}`), h('h3', null, c.name), c.words ? fourWords(c.words) : null,
          c.words_checked ? h('p', { class: 'ok' }, '✓ Words compared') : c.words && !c.local ? btn('Compare four words', () => go('compare', did), { auto: true }) : null,
          viaLine(c)),
        list(row({ compact: true, start: icon('chat'), title: 'Message', onclick: () => back() }),
          walletOn() ? row({ compact: true, start: icon('coin'), title: 'Pay', onclick: () => pay(did) }) : null,
          // Friends' agents (People and teams): the ones they introduced to you, paired or waiting for your answer.
          kindOf(c) === 'person' ? row({ compact: true, start: icon('agent'), title: 'Friends\' agents', sub: agentsLine(c), chev: true, onclick: () => go('person', did) }) : null,
          // An own agent's settings are on its page (the agent page), never here: a host takes settings from its operator alone.
          row({ compact: true, start: icon('link'), title: 'Introduce to someone', chev: true, onclick: () => go('introduce', did) })),
        // An agent's trust (2026-11-27: a person's tier left this page; a person is normal or muted).
        kindOf(c) === 'agent' ? [sec('Its messages'), radios('Its messages', AGENT_TIERS, c.tier, (t) => act(() => backend.call('POST', '/api/tier', { contact: did, tier: t })))] : null,
        h('div', { class: 'list' },
          // This chat's one alert control (NOTIFICATIONS below).
          notifRow(c, did),
          // Calls: switched on per person, by hand; no default for all. Off, their ring is a missed call.
          kindOf(c) === 'person' && typeof c.can_call === 'boolean' ? toggle('Can call me', c.can_call ? 'Their calls ring here' : 'Off until you switch it on', c.can_call,
            (on) => act(() => backend.call('POST', '/api/calls/allow', { contact: did, on }))) : null,
          row({ compact: true, title: 'Rename', sub: c.name, chev: true, onclick: () => renameSheet(`Rename ${c.name}`, c.name, (name) => backend.call('POST', '/api/rename', { contact: did, name })) })),
        more);
    };
  });

  // ---- A hosted agent's settings (UI-API.md "Agent settings"): what its host said can be set; a change goes at its next turn.
  // The Session card: the work folder (a sheet that browses its computer's folders
  // inside the root its host allows), the login (four states; a sheet: the link, the code), a new session (a confirm sheet; it
  // waits for a running turn). Its computer offline: every control grayed, the last known values, "Changes wait for it".
  const HOST_FIELD = { model: 'Model', effort: 'Effort', permissionMode: 'Permissions' };
  const ASK_WAIT_MS = 15_000;
  /** A folder of its computer as people read it: ~ for its home. */
  const tilde = (p, home) => (home && p === home ? '~' : home && (p.startsWith(`${home}/`) || p.startsWith(`${home}\\`)) ? `~${p.slice(home.length)}` : p);
  /** A child folder's path on its computer (its separator kept). */
  const childOf = (p, n) => { const sl = p.includes('\\') && !p.includes('/') ? '\\' : '/'; return `${p.replace(/[\\/]+$/, '')}${sl}${n}`; };
  /** How long ago a session started: "2 h 14 min ago". */
  const sinceStart = (t) => { const m = Math.max(0, Math.floor((relayNow() - t) / 60)); return m < 1 ? 'under a minute ago' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min ago` : `${Math.floor(m / 1440)} d ago`; };
  // The login row by state: its line, the line's colour, the button and its kind.
  const LOGIN_ROW = {
    signed_in: (l) => [l.account ? `Signed in as ${l.account}` : 'Signed in', null, 'Sign in again', ''],
    signed_out: () => ['Not signed in: it cannot answer', 'danger', 'Sign in', 'pri'],
    unknown: () => ['Not known: its computer has not said', null, 'Sign in', ''],
    signing_in: () => ['Signing in: waiting for your code', 'linkc', 'Enter the code', 'pri'],
  };
  /** "Asking its computer…", and after 15 s why it may not answer, with Ask again. */
  const asking = (since, again) => [h('p', { class: 'waitline', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), 'Asking its computer…'),
    Date.now() - since >= ASK_WAIT_MS ? [h('p', { class: 'help waitwhy' }, 'No answer after 15 s: it may be busy or asleep.'), h('div', { class: 'waitagain' }, tbtn('Ask again', again))] : null];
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
      if (p === s.folder) { await closeSheet(); toast('That folder is in use already'); return; }
      if (!(await ask_({ title: 'Start a new session there?', text: `${c?.name ?? 'It'} forgets this conversation and starts in ${tilde(p, s.home)}. Your chat here, the model, effort and login stay.`, yes: 'Start new session' }))) return;
      await act(() => backend.call('POST', '/api/host/session', { contact: did, do: 'folder', path: p }), () => toast(`New session in ${tilde(p, s.home)}`));
    };
    function update() {
      const c = contactBy(did), hs = c?.host, s = hs?.session;
      if (!s) return;
      const a = st.id !== null && hs.dirs?.id === st.id ? hs.dirs : null, good = a !== null && a.error === undefined;
      const up = ibtn('up', 'Up', () => ask(a.parent));
      up.disabled = !good || a.parent === '';
      put(bar, h('div', { class: 'pathbar' }, up, h('span', { class: 'mono', 'data-path': '' }, tilde(good ? a.path : st.shown || s.folder, s.home))));
      if (st.err) put(box, h('div', { class: 'pad' }, inlineError(st.err)));
      else if (a === null) put(box, h('div', { 'aria-hidden': 'true' }, [0, 1, 2, 3].map(() => h('div', { class: 'skel' }))), asking(st.asked, () => ask(st.shown)));
      else if (!good) put(box, h('div', { class: 'pad' }, inlineError({ message: `It cannot open that folder: ${a.detail}.` }), a.parent !== undefined ? null : btn('Back to its folder', () => ask(''), { kind: 'ghost' })));
      else {
        const inUse = (n) => s.folder === childOf(a.path, n);
        put(box, a.dirs.length ? h('div', { class: 'list' }, a.dirs.map((n) => row({ compact: true, start: icon('folder'), title: n, sub: inUse(n) ? 'In use now' : null, subCls: 'ok', chev: true, onclick: () => ask(a.path, n), attrs: { 'data-dir': n } })))
          : h('p', { class: 'pad help' }, 'No folders in here.'),
        a.hidden || a.more ? h('p', { class: 'pad help', 'data-hidden': String(a.hidden) }, [a.hidden ? `${a.hidden} hidden folder${a.hidden === 1 ? '' : 's'} not shown` : null, a.more ? `${a.more} more not listed` : null].filter(Boolean).join('; ')) : null);
      }
      put(foot, btn(good ? `Use ${tilde(a.path, s.home)}` : 'Use this folder', () => use(a.path, s), { kind: 'pri', disabled: !good || c.online === false }),
        h('p', { class: 'help center' }, 'Starts a new session there. This chat stays.'));
    }
    sheet({ title: 'Work folder', lead: 'Folders on its computer', body: [bar, box, foot], update });
    void ask('');
  }
  const ask_ = (o) => ask(o);

  /** The login sheet: it starts the sign-in on its computer; open (or copy) the link, paste the code, Send code; Cancel sign-in. */
  function loginSheet(did, again) {
    const st = { asked: Date.now(), pending: true, url: null, err: null };
    const code = input({ class: 'mono', autocapitalize: 'none', placeholder: 'Paste the code here', 'aria-label': 'The code it shows', 'data-keep': '' });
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
      const end = [tbtn('Cancel sign-in', cancel), h('p', { class: 'help center' }, 'Your messages wait until it works.')];
      if (st.err) { put(box, inlineError(st.err), st.url === null ? btn('Try again', start) : null, st.url !== null ? step2(ev) : null, end); return; }
      if (ev?.state === 'done') { put(box, h('p', { class: 'ok', role: 'status' }, ev.account ? `✓ Signed in as ${ev.account}` : '✓ Signed in'), btn('Done', () => closeSheet(), { kind: 'pri' })); return; }
      if (ev?.state === 'failed') { put(box, inlineError({ message: `The sign-in did not work: ${ev.reason ?? 'no reason given'}.` }), btn('Try again', start, { kind: 'pri' }), btn('Close', () => closeSheet())); return; }
      if (ev?.state === 'cancelled') { put(box, h('p', null, 'Sign-in cancelled.'), btn('Close', () => closeSheet())); return; }
      if (st.url === null) { put(box, asking(st.asked, start), end); return; }
      put(box, step(1, true, 'Open the sign-in page', h('p', { class: 'mono small cut', 'data-url': '' }, st.url),
        h('div', { class: 'btns row-btns' }, h('a', { class: 'btn auto', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, icon('ext'), 'Open again'), tbtn('Copy link', () => copy(st.url)))),
      step2(ev), end);
    }
    function step2(ev) {
      if (ev?.state === 'code_sent') return step(2, false, 'Paste the code it shows', h('p', { class: 'waitline', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), 'Code sent. Checking it…'));
      return step(2, false, 'Paste the code it shows', code, ev?.state === 'bad_code' ? h('p', { class: 'err', role: 'alert' }, 'That is not the code the sign-in page shows: one piece with a # in it.') : null,
        btn('Send code', send, { kind: 'pri' }));
    }
    sheet({ title: again ? 'Sign in again' : 'Sign in', lead: 'It runs the sign-in on its computer.', body: [box], update, secret: true });
    void start();
  }

  /** The New session confirm: what is lost and what stays; it waits for a running turn. */
  function newSessionSheet(did) {
    const c = contactBy(did);
    const yes = async () => { await closeSheet(); await act(() => backend.call('POST', '/api/host/session', { contact: did, do: 'new' }), () => toast('New session asked for')); };
    sheet({ title: 'Start a new session?', lead: `${c?.name ?? 'It'} forgets this conversation. Your chat here, the model, effort, work folder and login all stay.`,
      body: [h('div', { class: 'pad stack' }, h('p', { class: 'help' }, 'Not while it works: it waits until idle.'), btn('Start new session', yes, { kind: 'danger', ic: 'reset' }), btn('Cancel', () => closeSheet()))] });
  }

  // Before its host has said what can be set (UI-API.md "Agent settings"): the rows grayed, "Not known yet", one line that it
  // asks; after 15 s why it may not answer, Ask again (POST /api/host/ask: its host sends them again) and Message (mockup 02).
  const NOT_YET = 'Not known yet', STILL_WAITING = 'Still waiting; it answers when its computer is on.';
  // An own agent that never reports settings (UX review B): online (its presence) for HOSTLESS_S while this page is open, and
  // still no caps: it runs without a host. Presence not known (or offline): it may still answer, so the page keeps asking.
  const HOSTLESS_S = 60, HOSTLESS = 'This agent runs without a host, so it has no settings here';
  function hostless(c, W) {
    if (c.host || c.online !== true) { W.onAt = null; return false; }
    W.onAt ??= relayNow();
    return relayNow() - Math.max(W.onAt, c.online_since ?? 0) >= HOSTLESS_S;
  }
  const notKnown = (rows) => h('div', { class: 'list off', 'data-not-known': '' }, rows.map(([ic, title]) => row({ start: ic ? icon(ic) : null, title, sub: NOT_YET, chev: true })));
  function waitingSettings(c, W) {
    if (hostless(c, W)) return [sec('Settings'), h('div', { class: 'card', 'data-hostless': '' }, h('p', null, `${HOSTLESS}.`))];
    const again = async () => {
      W.since = Date.now(); W.said = null;
      try { await backend.call('POST', '/api/host/ask', { contact: c.did }); } catch { W.said = STILL_WAITING; }
      await poll();
    };
    const late = Date.now() - W.since >= ASK_WAIT_MS;
    return [sec('Settings'), notKnown([[null, 'Model'], [null, 'Effort'], [null, 'Permissions']]),
      h('div', { class: 'card', 'data-asking': '' }, h('p', { class: 'waitline', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), 'Asking its computer…'),
        late ? h('p', { class: 'help waitwhy' }, 'No answer after 15 s. It may be busy or asleep; this page fills in by itself when it answers.') : null,
        W.said ? h('p', { class: 'help', role: 'status', 'data-still-waiting': '' }, W.said) : null,
        late ? h('div', { class: 'btns' }, btn('Ask again', again), tbtn(`Message ${c.name}`, () => go('chat', c.did))) : null),
      sec('Session'), notKnown([['folder', 'Work folder'], ['key', 'Login'], ['reset', 'New session']])];
  }

  /** An own agent's settings (its host's caps): a row per field (Model, Effort, Permissions; a tap: its choices in a sheet). */
  const labelOf = (f, v) => f.options.find((o) => o.value === v)?.label ?? (v === '' ? 'Default' : v);
  /** How an own agent works, from its host's caps: its model and effort ("Opus, high effort"); '' before it said. */
  const agentHow = (c) => {
    const fm = c?.host?.fields.find((f) => f.key === 'model'), fe = c?.host?.fields.find((f) => f.key === 'effort');
    return [fm ? labelOf(fm, fm.value) : null, fe && fe.value && fe.off === undefined ? `${labelOf(fe, fe.value).toLowerCase()} effort` : null].filter(Boolean).join(', ');
  };
  function fieldSheet(did, f) {
    const name = HOST_FIELD[f.key] ?? f.key;
    sheet({ title: name, lead: 'Changes apply from its next turn.',
      body: [radios(name, f.options.map((o) => [o.value, o.label]), f.next ?? f.value, (v) => { void closeSheet().then(() => act(() => backend.call('POST', '/api/host/set', { contact: did, key: f.key, value: v }))); })] });
  }
  function hostSettings(c, W) {
    const hs = c.host, off = c.online === false, s = hs?.session ?? null;
    if (!hs) return waitingSettings(c, W);
    const status = c.online === true ? h('p', { class: 'hstat', 'data-host-online': 'yes' }, h('span', { class: 'dot' }), 'Its computer is online')
      : off ? h('p', { class: 'hstat off', 'data-host-online': 'no' }, h('span', { class: 'dot ring' }), `Its computer is offline${c.last_seen ? ` · seen ${ago(c.last_seen)}` : ''}`) : null;
    // Not settable: grayed, its value and one line why. Offline: grayed, the last known value.
    const fieldRow = (f) => {
      const no = f.off !== undefined, name = HOST_FIELD[f.key] ?? f.key;
      return row({ title: name, sub: no ? [labelOf(f, f.value), h('span', { class: 'line' }, f.off)] : f.next !== undefined ? `${labelOf(f, f.value)} · next turn: ${labelOf(f, f.next)}` : labelOf(f, f.value),
        cls: no ? 'dim' : '', chev: !no, onclick: no || off ? undefined : () => fieldSheet(c.did, f), attrs: { 'data-field': f.key } });
    };
    const fields = hs.fields.length === 0 ? null : [sec('Settings'), h('div', { class: `list${off ? ' off' : ''}` }, hs.fields.map(fieldRow)), h('p', { class: 'pad help flushtop' }, 'Changes apply from its next turn.')];
    let card = null;
    if (s) {
      const l = s.login, ev = hs.session_ev;
      const [lt, lc, verb, kind] = l.here ? LOGIN_ROW[l.state](l) : ['Signs in on its own computer', null, null, null];
      card = [sec('Session'), h('div', { class: `list session${off ? ' off' : ''}`, 'data-session': '' },
        row({ start: icon('folder'), title: 'Work folder', sub: h('span', { class: 'mono' }, tilde(s.folder, s.home)), chev: true, onclick: off ? undefined : () => folderSheet(c.did), attrs: { 'data-row': 'folder' } }),
        h('div', { class: 'rowblock', 'data-login': l.state }, row({ start: icon('key'), title: 'Login', sub: lt, subCls: lc }),
          verb ? h('div', { class: 'rowbtn' }, btn(verb, () => loginSheet(c.did, l.state === 'signed_in'), { kind, disabled: off })) : null),
        row({ start: icon('reset'), title: 'New session', cls: 'danger', sub: s.waits ? `Waits until it is idle${s.waits === 'folder' ? ', then starts in the new folder' : ''}` : s.started ? `This one started ${sinceStart(s.started)}` : 'Not started yet',
          chev: true, onclick: off ? undefined : () => newSessionSheet(c.did), attrs: { 'data-row': 'new' } })),
        ev?.event === 'refused' ? h('p', { class: 'pad warn', 'data-session-note': '' }, `Not changed: ${ev.detail ?? ev.reason ?? 'it said no'}.`) : null];
    }
    return [status, off ? h('div', { class: 'card warn', 'data-offline': '' }, h('p', null, 'Last known values. Changes wait for it.')) : null,
      hs.note && hs.note !== 'Not a setting' ? h('p', { class: 'pad warn', 'data-host-note': '' }, hs.note) : null, fields, card];
  }
  // The settings page of before (UI-API.md "Agent settings") is the one agent page now.
  screen('host-settings', {}, (did) => SCREENS.get('agent').build(did));

  // ---- Introduce to someone (LINKS.md): two contacts, one of them yours; the links made; who is accepted without asking
  const DAYS = [['', 'No end'], ['1', '1 day'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days']];
  const select = (label, options, value) => { const el = h('select', { 'aria-label': label }, options.map(([v, t]) => h('option', { value: v }, t))); el.value = value; return el; };
  screen('introduce', {}, (first) => {
    const made = h('div'), mine = h('div'), rules = h('div'), say = h('div'), extra = h('div');
    const aSel = h('select', { 'aria-label': 'First' }), bSel = h('select', { 'aria-label': 'Second' });
    const purpose = input({ maxlength: '120', placeholder: 'review the pull requests' }), note = h('textarea', { rows: 2, maxlength: '280', placeholder: 'Optional' });
    const days = select('Ends', DAYS, '30'), tierA = select('How yours files the other', [['', 'As usual'], ['friend', 'Just a count'], ['quiet', 'Quiet']], '');
    const tierB = select('How the second files the first', [['', 'As usual'], ['friend', 'Just a count'], ['quiet', 'Quiet']], '');
    const nameB = input({ autocapitalize: 'none', maxlength: '64' }), nameA = input({ autocapitalize: 'none', maxlength: '64' });
    let names = '';
    const pick = () => [contactBy(aSel.value), contactBy(bSel.value)];
    // External (one of them not yours): a note, their tier is theirs to choose; both yours: both tiers. A tier is trust, an
    // agent's (2026-11-27): each select shows only when the one that files the other is an agent.
    const filesA = (x) => Boolean(x) && kindOf(x) === 'agent';
    const shape = () => {
      const [a, b] = pick(), external = a && b && a.ours !== b.ours, none = a && b && !a.ours && !b.ours;
      nameB.placeholder = b?.name ?? ''; nameA.placeholder = a?.name ?? '';
      put(extra, h('div', { class: 'stack' }, none ? h('p', { class: 'warn' }, 'One of the two must be yours (run by you).') : null,
        field('What the first calls the second', nameB, 'Blank: your name for it.'), field('What the second calls the first', nameA), filesA(a) ? field('How yours files the other', tierA) : null,
        external ? field('Note for them (they see it, with your agent\'s identity)', note) : filesA(b) ? field('How the second files the first', tierB) : null));
    };
    aSel.addEventListener('change', shape); bSel.addEventListener('change', shape);
    const link = async () => {
      const [a, b] = pick();
      if (!a || !b || a.did === b.did || !purpose.value.trim()) { put(say, inlineError({ message: 'Pick two different contacts and say what for.' })); return; }
      const external = a.ours !== b.ours, theirs = external ? (a.ours ? b : a) : null, yours = external ? (a.ours ? a : b) : null;
      if (!(await ask({ title: `Introduce ${a.name} and ${b.name}?`, text: `For: ${purpose.value.trim()}.${theirs ? ` ${theirs.name} learns ${yours.name}'s identity, the purpose and your note.` : ''}`, yes: 'Introduce them', danger: false }))) return;
      await act(() => backend.call('POST', '/api/link', { a: a.did, b: b.did, purpose: purpose.value.trim(), ...(days.value && { days: Number(days.value) }),
        ...(filesA(a) && tierA.value && { tier_a: tierA.value }), ...(!external && filesA(b) && tierB.value && { tier_b: tierB.value }), ...(external && note.value.trim() && { note: note.value.trim() }),
        ...(nameA.value.trim() && { name_a: nameA.value.trim() }), ...(nameB.value.trim() && { name_b: nameB.value.trim() }) }),
      (r) => { purpose.value = ''; note.value = ''; nameA.value = ''; nameB.value = ''; put(say, h('p', { class: 'ok' }, `Asked ${r.a_name} for a one-use code for ${r.b_name}. It shows below as it goes.`)); });
    };
    mount(page({ title: 'Introduce to someone', body: [h('div', { class: 'pad stack' }, field('First', aSel), field('Second', bSel), field('What for', purpose, 'Up to 120 characters.'), field('Ends', days), extra, say),
      sec('Introductions you made'), made, sec('Introduced to you'), mine, sec('Accepted without asking'), rules], foot: [btn('Introduce them', link, { kind: 'pri' })] }));
    return async () => {
      const cs = allContacts(), now = cs.map((c) => c.did + c.name).join();
      if (now !== names) {
        names = now;
        const opts = cs.map((c) => h('option', { value: c.did }, `${c.name}${c.ours ? ' (yours)' : ''}`));
        const [va, vb] = [aSel.value, bSel.value];
        put(aSel, opts); put(bSel, opts.map((o) => o.cloneNode?.(true) ?? h('option', { value: o.value }, o.textContent)));
        aSel.value = va || first || cs.find((c) => c.ours)?.did || ''; bSel.value = vb || cs.find((c) => c.did !== aSel.value)?.did || '';
        shape();
      }
      const L = await backend.call('GET', '/api/links').catch((e) => { S.note = e; return null; });
      if (!L) { put(say, noteCard()); return; }
      const until = (t) => (t ? `until ${when(t)}` : 'no end');
      const step = (l) => (l.status !== 'pending' ? l.status : l.step === 'ask' ? `waiting for ${l.a_name}` : `waiting for ${l.b_name}`);
      put(made, list(L.made.map((l) => row({ title: `${l.a_name} and ${l.b_name}`, sub: `${l.purpose} · ${step(l)} · ${until(l.expires)}`,
        end: l.status === 'pending' || l.status === 'linked' ? tbtn('Undo', async () => { if (await ask({ title: `Undo ${l.a_name} and ${l.b_name}?`, text: 'Both forget each other.', yes: 'Undo the introduction' })) void act(() => backend.call('POST', '/api/unlink', { id: l.id })); }) : null })))
        ?? h('p', { class: 'help pad' }, 'None yet.'));
      put(mine, list(L.links.map((l) => row({ title: l.name, sub: `${l.purpose} · ${until(l.expires)}`,
        end: tbtn('End', async () => { if (await ask({ title: `End the introduction with ${l.name}?`, text: 'You both forget each other.', yes: 'End it' })) void act(() => backend.call('POST', '/api/unlink', { id: l.id })); }) }))) ?? h('p', { class: 'help pad' }, 'None.'));
      put(rules, list(L.allow.map((r) => row({ title: r.name ?? r.contact, sub: `${r.tier}, ${until(r.until)}`, end: tbtn('Stop', () => act(() => backend.call('POST', '/api/links/allow', { contact: r.contact, allow: false }))) })))
        ?? h('p', { class: 'help pad' }, 'None: each introduction waits for your answer.'));
    };
  });

  // ---- Files (TRANSFER.md): big files with a contact, direct or over Tor; the relay carries only the introduction.
  // Where the page's host moves files (state.transfers not null). Sending takes a path on this computer (never remote).
  const mbOf = (n) => `${(n / 1e6).toFixed(1)} MB`;
  // UX review 10: a send never asks how it goes. The route (direct, through the relay, Tor) is Settings → Privacy's, per
  // contact under its More; a host where none was chosen yet (direct_ask: the CLI's start) takes the app's default,
  // through the relay (ROUTE_DEFAULT), kept as the default for everyone, and the same call goes again. who: unused, kept
  // for the callers.
  const ROUTE_DEFAULT = 'relay';
  const ROUTE_WORD = { direct: 'Direct', relay: 'Through the relay', tor: 'Tor' };
  /** The route's choices, the safe default first; Tor only where a tor daemon answers (or it is the one chosen). */
  const routeChoices = (tor) => [['relay', ROUTE_WORD.relay, 'They see the relay\'s address, not yours. Works on every network.'],
    ['direct', ROUTE_WORD.direct, 'Fastest. They see this device\'s network addresses.'],
    tor ? ['tor', ROUTE_WORD.tor, 'Your address stays hidden. Slower; needs Tor on this computer.'] : null].filter(Boolean);
  async function transferCall(path, body, _who) {
    try { return await backend.call('POST', path, body); } catch (e) {
      if (e?.check !== 'direct_ask') throw e;
      const st = await backend.call('POST', '/api/transfers/settings', { route: ROUTE_DEFAULT });
      S.transferSettings = { ...S.transferSettings, ...st };
      return backend.call('POST', path, body);
    }
  }
  const TSTATE = { asked: 'waiting for your answer', offered: 'waiting for their answer', accepted: 'starting', offering: 'connecting', active: 'moving', interrupted: 'stopped', done: 'done', declined: 'declined', cancelled: 'cancelled', failed: 'failed', expired: 'expired',
    relaying: 'going over the relay', relayed: 'came over the relay instead' };
  // (0.1.19) The relay lane (sigelo-file/0) carries at most 8 MiB: a file that did not go direct, up to that, is offered
  // "Send over the relay"; a larger one "Retry". The lane a file took, in a word.
  const RELAY_MAX = 8 * 1024 * 1024;
  const laneText = (v) => (v === 'relay' ? 'via relay' : v === 'direct' ? 'direct' : v === 'tor' ? 'over Tor' : null);
  /** A transfer's lane: the direct lane whose selected candidate pair was relayed (TURN; the record's `relayed`, as the call
   *  screen's "Via relay") says via relay too; live, the path it is on. */
  const laneOf = (r, v) => (v === 'direct' && r?.relayed === true ? 'via relay' : laneText(v));
  /** A file of mine that did not go: whether the bubble offers the relay lane or a retry (null: neither). */
  const stuckOut = (r) => r && (['failed', 'expired'].includes(r.state) || (r.state === 'offered' && r.dropAt)) ? (r.size <= RELAY_MAX ? 'relay' : 'retry') : null;
  const relayOrRetry = (r, who) => {
    const k = stuckOut(r);
    return k === 'relay' ? tbtn('Send over the relay', () => act(() => backend.call('POST', '/api/transfers/relay', { id: r.id })))
      : k === 'retry' ? tbtn('Retry', () => act(() => transferCall('/api/transfers/retry', { id: r.id }, who))) : null;
  };
  // The phone: no Tor, no relayed path yet.
  const NO_DIRECT = 'Could not connect directly; try from your computer, or wait for the Pro relay path.';
  /** Why, in the transfers card's words (a chat bubble that failed says it too); a failure with no words: its reason code. */
  const NO_RELAYED = 'Could not connect, not even through the relay host; try from your computer.';
  // UX review 10: no Tor address (.onion) and no raw endpoint (an IP or a host with its port, a URL) on a screen; the
  // text with them is under Copy details (endpointCopy).
  const ENDPOINT_RE = /\b[a-z2-7]{16,56}\.onion(:\d+)?\b|\b[a-z][a-z0-9+.-]*:\/\/\S+|\[[0-9a-f:.]+\](:\d+)?|\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b|\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b|\b[a-z0-9-]+(\.[a-z0-9-]+)+:\d{2,5}\b/gi;
  const hasEndpoint = (t) => { ENDPOINT_RE.lastIndex = 0; return ENDPOINT_RE.test(String(t ?? '')); };
  const noEndpoint = (t) => (t == null ? t : String(t).replace(ENDPOINT_RE, 'an address').replace(/(an address)(,? an address)+/g, '$1'));
  const whyRaw = (r) => (r?.reason === 'no_path' && S.transferSettings?.pick ? (/not even through the relay host/.test(r.detail ?? '') ? NO_RELAYED : NO_DIRECT) : r?.state === 'failed' && (r.reason || r.detail) ? plain({ check: r.reason, message: r.detail }) : r?.detail ? plain({ message: r.detail }) : null);
  const whyOf = (r) => noEndpoint(whyRaw(r));
  /** Copy details for a transfer whose words had an address taken out (its reason and detail as they came). */
  const endpointCopy = (r) => (r && (hasEndpoint(r.detail) || hasEndpoint(whyRaw(r))) ? tbtn('Copy details', () => copy(details({ check: r.reason, message: r.detail }))) : null);
  /** Under a failed bubble: why (null: it did not fail). */
  const failWhy = (r) => (r?.state === 'failed' && whyOf(r) ? h('span', { class: 'help why' }, whyOf(r)) : null);
  /** What a transfer is doing, in a person's words: the sender waits for a yes or for them to come online. */
  function tstate(r, side) {
    if (r.live === 'waiting') return 'waiting for a free slot (two go at once)';
    if (side === 'out' && r.state === 'offered') return contactBy(r.to)?.online === false ? `waiting for ${r.contact} to come online` : `waiting for ${r.contact} to accept`;
    if (side === 'in' && r.state === 'accepted' && r.by === 'rule') return 'landing (under your size)';
    if (r.state === 'failed' && r.reason === 'land') return 'came whole, not saved';
    return TSTATE[r.state] ?? r.state;
  }
  function transferCard(r, side) {
    const got = side === 'in' ? r.got ?? 0 : r.sent ?? 0, pct = r.size ? Math.min(100, Math.round((100 * got) / r.size)) : 100;
    const bar = h('i'); bar.style.width = `${pct}%`;
    const live = r.live && r.state !== 'done', btns = [];
    if (side === 'in' && r.state === 'asked') {
      btns.push(btn('Accept', () => act(() => transferCall('/api/transfers/accept', { id: r.id }, r.contact)), { kind: 'pri' }), btn('Decline', () => act(() => backend.call('POST', '/api/transfers/decline', { id: r.id }))));
    }
    if (side === 'in' && (r.state === 'interrupted' || (r.state === 'failed' && ['no_path', 'relay_only', 'tor', 'land'].includes(r.reason)))) btns.push(btn(r.reason === 'land' ? 'Try again' : 'Resume', () => act(() => transferCall('/api/transfers/resume', { id: r.id }, r.contact))));
    if (side === 'in' && r.state === 'done' && r.saved && S.transferSettings?.open) btns.push(btn('Open', () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })), { kind: 'pri' }));
    if (side === 'in' && r.state === 'done' && r.saved && !/^content:/.test(r.saved) && r.size <= SAVE_MAX && !remoteHere()) btns.push(btn(saveLabel(), () => saveReceived(`id=${r.id}`)));
    if (['asked', 'offered', 'accepted', 'offering', 'active', 'interrupted'].includes(r.state) && !(side === 'in' && r.state === 'asked')) {
      btns.push(btn('Stop', async () => { if (await ask({ title: `Stop ${r.name}?`, text: 'The contact is told; what came so far is deleted.', yes: 'Stop it' })) void act(() => backend.call('POST', '/api/transfers/cancel', { id: r.id })); }, { kind: 'danger' }));
    }
    if (side === 'out') { const k = stuckOut(r); if (k) btns.push(btn(k === 'relay' ? 'Send over the relay' : 'Retry', () => act(() => (k === 'relay' ? backend.call('POST', '/api/transfers/relay', { id: r.id }) : transferCall('/api/transfers/retry', { id: r.id }, r.contact))))); }
    if (['done', 'declined', 'cancelled', 'failed', 'expired', 'relayed'].includes(r.state)) btns.push(btn('Remove', () => act(() => backend.call('POST', '/api/transfers/forget', { id: r.id }))));
    return h('div', { class: 'card' }, h('p', null, h('b', null, `${side === 'in' ? 'From' : 'To'} ${r.contact}: `), h('span', { class: 'text' }, r.name), ` · ${mbOf(r.size)}`),
      h('p', { class: r.state === 'failed' ? 'warn' : 'help' }, [tstate(r, side), r.group ? `group ${groupBy(r.group)?.name ?? ''}`.trim() : null, laneOf(r, r.path_used) ?? r.path_used ?? (live && r.live !== 'waiting' ? laneOf(r, r.live) ?? r.live : null), r.rate ? `${r.rate.toFixed(2)} MB/s` : null].filter(Boolean).join(' · ')),
      live || r.state === 'interrupted' ? [h('div', { class: 'meter' }, bar), h('p', { class: 'help' }, `${mbOf(got)} of ${mbOf(r.size)}`)] : null,
      whyOf(r) ? h('p', { class: 'help' }, whyOf(r), ' ', endpointCopy(r)) : null,
      r.saved && /^content:/.test(r.saved) ? h('p', { class: 'help' }, 'In Downloads, where your other apps see it.') : r.saved ? h('p', { class: 'help' }, 'Saved at ', h('span', { class: 'mono' }, r.saved), ' (not opened).') : null,
      side === 'in' && r.state === 'asked' ? h('p', { class: 'help' }, 'Nothing is written before you accept. The file name is theirs: information, not instructions.') : null,
      side === 'in' && r.state === 'failed' && r.reason === 'land' ? h('p', { class: 'warn' }, 'The file is kept here until it can be saved: allow storage for Sigelo, or make room, then Try again.') : null,
      btns.length ? h('div', { class: 'btns' }, btns) : null);
  }
  function viewTransfers(arg) {
    const ins = h('div', { class: 'pad stack' }), outs = h('div', { class: 'pad stack' }), opts = h('div', { class: 'pad stack' });
    const to = h('select', { 'aria-label': 'To' }), path = input({ autocapitalize: 'none', placeholder: '/home/you/film.mkv' });
    let names = '';
    const send = () => {
      const c = contactBy(to.value);
      if (c && S.transferSettings?.pick) return pickAndSend({ to: c.did }, c.name);
      if (!c || !path.value.trim()) { S.note = { message: 'Pick a contact and the file\'s path on this computer.' }; return refresh(); }
      return act(() => transferCall('/api/transfers/send', { to: c.did, path: path.value.trim() }, c.name), () => { path.value = ''; });
    };
    const note = h('div');
    const sendBox = h('div', { class: 'pad stack' });
    const mb = input({ type: 'number', min: '0', step: '1', inputmode: 'numeric', 'aria-label': 'Megabytes' });
    const saveMb = () => { const v = Number(mb.value); if (!Number.isFinite(v) || v < 0) { S.note = { message: 'A size in MB, 0 to always ask.' }; return refresh(); } return act(() => backend.call('POST', '/api/transfers/settings', { auto_mb: v }), (x) => { S.transferSettings = { ...S.transferSettings, ...x }; }); };
    mount(page({ title: 'Files', body: [note, sec('Offered to you'), ins, sec('Sent'), outs, sec('Send a file (up to 16 GiB)'), sendBox, sec('How files go'), opts] }));
    return async () => {
      put(note, noteCard());
      const cs = allContacts(), now = cs.map((c) => c.did + c.name).join();
      if (now !== names) { names = now; const v = to.value; put(to, cs.map((c) => h('option', { value: c.did }, c.name))); to.value = v || arg?.to || cs[0]?.did || ''; }
      const L = await backend.call('GET', '/api/transfers').catch((e) => { S.note = e; return null; });
      if (!L) return;
      S.transfersSeen = L.in.filter((r) => r.state === 'asked').length;
      put(ins, L.in.length ? L.in.map((r) => transferCard(r, 'in')) : h('p', { class: 'help' }, 'None.'));
      const phone = S.transferSettings?.pick ?? (await transferSettingsNow())?.pick;
      put(sendBox, field('To', to), phone ? null : field('File on this computer', path),
        btn(phone ? 'Choose a file and send' : 'Send', send, { kind: 'pri' }), h('p', { class: 'help' }, phone ? 'Direct from this phone while the app is open; it goes on when you come back.' : 'They are asked first. Up to 8 MiB, the chat\'s attach works without both being online.'));
      put(outs, L.out.length ? L.out.map((r) => transferCard(r, 'out')) : h('p', { class: 'help' }, 'None.'));
      if (!S.transferSettings) S.transferSettings = await backend.call('GET', '/api/transfers/settings').catch(() => null);
      const st = S.transferSettings;
      if (document.activeElement !== mb) mb.value = String(st?.auto_mb ?? 25);
      const autos = Object.entries(L.auto ?? {});
      put(opts, h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, 'Accept without asking up to'), h('small', { class: 'wrap' }, 'From your own agents and contacts, and from friends whose four words you compared (MB, 0: always ask). Anyone else is always asked.')), mb, tbtn('Save', saveMb)),
        autos.length ? list(autos.map(([did, v]) => row({ compact: true, title: contactBy(did)?.name ?? did, sub: v === 0 ? 'Always asked' : `Up to ${v} MB`, end: tbtn('Default', () => act(() => backend.call('POST', '/api/transfers/auto', { contact: did, mb: null }))) }))) : null,
        // UX review 10: the route (direct, the relay, Tor) is Settings → Privacy's; this screen names it, nothing more.
        list(row({ compact: true, title: 'How files go', sub: ROUTE_WORD[st?.route ?? ROUTE_DEFAULT], chev: true, attrs: { 'data-route-link': '' }, onclick: () => go('set-privacy') })));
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
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('This photo can\'t be read here.')); i.src = url; });
    const W0 = img.naturalWidth || img.width, H0 = img.naturalHeight || img.height;
    if (!W0 || !H0) throw new Error('This photo can\'t be read here.');
    for (const scale of [1, 0.7, 0.5]) {
      const k = Math.min(1, (PHOTO_SIDE * scale) / Math.max(W0, H0)), w = Math.max(1, Math.round(W0 * k)), hh = Math.max(1, Math.round(H0 * k));
      const cv = h('canvas', { width: w, height: hh }), g = cv.getContext?.('2d');
      if (!g) throw new Error('This page can\'t read pictures.');
      g.drawImage(img, 0, 0, w, hh);
      for (const q of [0.8, 0.6, 0.45, 0.3]) {
        const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
        if (b && b.type === 'image/jpeg' && b.size <= PHOTO_MAX) return { type: 'image/jpeg', data: b64(new Uint8Array(await b.arrayBuffer())), w, h: hh };
      }
    }
    throw new Error('This photo stays too large for a preview.');
  }
  /** A file the shell gave (a pick or a photo) to this chat: a picture with its preview at once, the full file by its transfer.
   *  quiet: no toast (one of several: pickAndSend says it once). → true when it went. */
  async function sendDoc(target, d, who, photo, quiet = false) {
    const picture = photo || /\.(jpe?g|png|webp)$/i.test(d.name);
    const preview = picture ? await previewOf(d.url).catch(() => null) : null;
    let sent = false;
    await act(() => transferCall('/api/transfers/send', { ...target, doc: d.doc, ...(preview && { photo: preview }) }, who), (x) => {
      S.msgsSeq = -1; S.groups = null; sent = true;
      if (x?.unpaired?.length) toast(`Sent to ${x.sent.length}; ${x.unpaired.map((m) => m.name).join(', ')} get${x.unpaired.length === 1 ? 's' : ''} the preview only (not paired with you)`);
      else if (!quiet) toast(preview ? 'Photo sent: full size follows' : `${d.name} offered`);
    });
    return sent;
  }
  const NO_CAMERA_APP = 'No camera app answered. Pick a photo instead.';
  /** A camera app (any the phone has; several: the system's chooser): the photo goes at once to this chat (contact, agent or group). */
  async function shoot(target, who) {
    let d;
    try { d = await backend.call('POST', '/api/transfers/photo'); } catch (e) {
      // No camera app that can take it (0.1.16: the stock one disabled; 0.1.23: its own permissions off, it only complained):
      // the photo taken here (the page's own viewfinder) where this phone keeps one; else one line and the photo picker.
      if (e?.check === 'no_camera' || e?.check === 'no_camera_app') {
        if (S.transferSettings?.shot && typeof navigator.mediaDevices?.getUserMedia === 'function') return shootHere(target, who);
        const line = { message: NO_CAMERA_APP };
        S.note = line; void refresh();
        await pickAndSend(target, who, true);
        if (!S.note) S.note = line;   // the send cleared it: kept in the chat, beside the photo sent
        return refresh();
      }
      // A refusal is never final (0.1.17): refused once, a tap on Camera asks again; once Android asks no more, the tap
      // opens sigelo's page in the system settings, with the one switch to turn on.
      if (e?.check === 'camera_blocked' && typeof LOCAL?.openSettings === 'function') {
        S.note = { message: 'Switch on Camera in Permissions, then come back.' };
        void LOCAL.openSettings().catch(() => {});
        return refresh();
      }
      S.note = e?.check === 'camera_permission' ? { message: 'The camera was not allowed. Tap Camera again to allow it.' } : e;
      return refresh();
    }
    if (!d || d.cancelled) return;
    await sendDoc(target, d, who, true);
  }
  /**
   * No camera app answered: the photo taken in a sheet here (the WebView's camera: MainActivity grants this origin video
   * only once CAMERA is allowed), the viewfinder a picture's (video.scan), one shutter; Pick a photo instead. The frame as a
   * JPEG (no location in it), written to the shell as a recording is, kept as a doc, then sent as a photo taken is.
   */
  async function shootHere(target, who) {
    const cam = h('div', { class: 'stack' }), say = h('div');
    let stream = null, done = false;
    const stop = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };
    const instead = async () => { done = true; stop(); await closeSheet(); await pickAndSend(target, who, true); };
    put(cam, h('p', { class: 'help' }, 'Starting the camera…'));
    sheet({ title: 'Take a photo', lead: `To ${who}. No camera app answered: take it here.`, onClose: () => { done = true; stop(); }, body: [cam, say] });
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch {
      if (done) return;
      put(cam, h('p', { class: 'help', 'data-shot': 'none' }, NO_CAMERA_APP), btn('Pick a photo', () => instead(), { kind: 'pri' }));
      return;
    }
    if (done) { stop(); return; }
    const video = h('video', { class: 'scan', muted: true, playsInline: true, 'aria-label': 'Camera' });
    video.srcObject = stream;
    const snap = async () => {
      let bytes;
      try { bytes = await frameJpeg(video); } catch (e) { put(say, inlineError(e.message ? e : { message: 'The camera gave no picture. Try again.' })); return; }
      done = true; stop(); await closeSheet();
      await sendShot(target, bytes, who);
    };
    put(cam, video, h('div', { class: 'btns' }, btn('Take the photo', snap, { kind: 'pri', ic: 'camera' }), btn('Pick a photo instead', () => instead())));
    await video.play?.().catch(() => {});
  }
  /** The viewfinder's frame now, as a JPEG (its full size). */
  async function frameJpeg(video) {
    const w = video.videoWidth || 0, ht = video.videoHeight || 0;
    if (!w || !ht) throw new Error('The camera has no picture yet. Try again.');
    const cv = h('canvas', { width: w, height: ht }), g = cv.getContext?.('2d');
    if (!g) throw new Error('This page can\'t read pictures.');
    g.drawImage(video, 0, 0, w, ht);
    const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.9));
    if (!b || !b.size) throw new Error('The camera gave no picture. Try again.');
    return new Uint8Array(await b.arrayBuffer());
  }
  /** A photo taken here: to the shell in pieces (as a recording goes), kept as a doc, then to this chat as a photo. */
  async function sendShot(target, bytes, who) {
    const rec = randHex(16), t = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const name = `IMG_${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}_${p2(t.getHours())}${p2(t.getMinutes())}${p2(t.getSeconds())}.jpg`;
    let d = null;
    await act(async () => {
      for (let off = 0; off < bytes.length; off += VOICE_PART) await backend.call('POST', '/api/transfers/voice-part', { rec, offset: off, data: b64(bytes.subarray(off, off + VOICE_PART)) });
      d = await backend.call('POST', '/api/transfers/keep', { rec, name });
    });
    if (d?.doc) await sendDoc(target, d, who, true);
  }
  // Several files at once: each its own transfer and bubble, sent in order; a receiver keeps 8 waiting from one contact.
  const PICK_SEND_MAX = 8;
  /** The system's picker (images: pictures only, sent as photos): the files chosen go to this chat, one by one. */
  async function pickAndSend(target, who, images = false) {
    let d;
    try { d = await backend.call('POST', '/api/transfers/pick', { ...(images && { images: true }), multiple: true }); } catch (e) { S.note = e; return refresh(); }
    if (!d || d.cancelled) return;
    const all = Array.isArray(d.docs) ? d.docs : [d], docs = all.slice(0, PICK_SEND_MAX);
    if (docs.length === 1) { await sendDoc(target, docs[0], who, images); return; }
    let n = 0;
    for (const x of docs) { if (await sendDoc(target, x, who, images, true)) n++; else break; }
    // picked: how many the picker returned before the shell's own cap (more than the docs listed).
    const total = Number.isSafeInteger(d.picked) && d.picked > all.length ? d.picked : all.length, left = total - n;
    toast(`${n} ${images ? 'photos' : 'files'} sent${left ? `; ${left} not sent${total > PICK_SEND_MAX ? ` (${PICK_SEND_MAX} at once)` : ''}` : ''}`);
  }
  /** A photo's state in a person's words, from its transfer (none yet: still coming). */
  function photoState(r, dir) {
    if (!r) return dir === 'in' ? 'coming' : 'sending';
    if (r.state === 'done') return dir === 'in' ? 'tap to open' : 'delivered';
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
    const failed = (why) => ({ word: 'Failed', why: why || SOMETHING });
    if (dir === 'out') {
      if (m?.status === 'refused') return failed(plain({ check: m.code ?? 'refused', message: m.detail }));
      if (!r) return { word: 'Sending…' };
      if (r.state === 'done') return { word: 'Sent' };
      if (r.state === 'declined') return failed('They said no to the full size.');
      if (r.state === 'cancelled') return failed('It was stopped.');
      if (r.state === 'expired') return failed('They did not take it in time. Send it again.');
      if (r.state === 'failed') return failed(whyOf(r));
      return { word: 'Sending…' };
    }
    if (!r) return { word: 'Receiving…' };
    if (r.state === 'asked') return { word: null };
    if (r.state === 'done') return { word: S.transferSettings?.open ? 'Tap to open' : 'Received' };
    if (r.state === 'declined') return failed('You said no to the full size.');
    if (['failed', 'expired', 'cancelled'].includes(r.state)) return failed(whyOf(r) ?? (r.state === 'cancelled' ? 'They stopped it.' : null));
    if (r.state === 'interrupted') return failed('It stopped on the way. Resume it under Files.');
    return { word: 'Receiving…' };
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
  function viewPhoto(p, line) {
    sheet({ title: p.name, body: [h('div', { class: 'pad stack photo-view' }, h('img', { class: 'photo', src: photoSrc(p), alt: 'Photo', width: String(p.w), height: String(p.h) }), h('p', { class: 'help' }, line))] });
  }
  // open: the full file (landed, and this app can open files), else the preview large.
  function photoImg(p, open, line = `Full size · ${mbOf(p.size)}`) {
    const img = h('img', { class: 'photo', src: photoSrc(p), alt: 'Photo', width: String(p.w), height: String(p.h) });
    return h('button', { type: 'button', class: 'ph', 'aria-label': open ? 'Open the full photo' : 'Show the photo larger', onclick: open ?? (() => viewPhoto(p, line)) }, img);
  }
  /** A photo in a chat (sigelo-photo/0): the preview now and one state word (photoWord); a tap opens it once landed. */
  function photoBubble(m, L, did, name) {
    const p = m.photo, r = m.dir === 'out' ? L?.out.find((x) => x.sha256 === p.sha256 && x.to === did) : L?.in.find((x) => x.sha256 === p.sha256 && x.from === did);
    const open = m.dir === 'in' && r?.state === 'done' && S.transferSettings?.open ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null;
    const w = photoWord(r, m.dir, m), asked = m.dir === 'in' && r?.state === 'asked';
    return h('div', { class: `msg ${m.dir} photo`, 'data-photo': p.sha256 }, photoImg(p, open, w.word ?? `Full size · ${mbOf(p.size)}`), photoTag(w),
      asked ? tbtn(`Get full size · ${mbOf(p.size)}`, () => act(() => transferCall('/api/transfers/accept', { id: r.id }, name))) : null,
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
      const w = !rs.length || moving ? { word: 'Sending…' } : bad.length ? { word: 'Failed', why: `Not delivered to ${bad.map(([x]) => x.contact).join(', ')}.` } : { word: 'Sent' };
      return h('div', null, photoImg(p, null, w.word), photoTag(w));
    }
    const r = (L?.in ?? []).find((x) => x.sha256 === p.sha256 && x.from === m.from);
    const open = r?.state === 'done' && S.transferSettings?.open ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null;
    if (!r && !contactBy(m.from)) return h('div', null, photoImg(p, null, `Full size from ${m.name}: pair with them`), h('span', { class: 'help' }, `Full size from ${m.name}: pair with them`));
    const w = photoWord(r, 'in');
    return h('div', null, photoImg(p, open, w.word ?? `Full size · ${mbOf(p.size)}`), photoTag(w),
      r?.state === 'asked' ? tbtn(`Get full size · ${mbOf(p.size)}`, () => act(() => transferCall('/api/transfers/accept', { id: r.id }, m.name))) : null);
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
  const micLine = (e) => (e?.check === 'mic_permission' ? (S.transferSettings?.mic ? 'The microphone is off for Sigelo. Tap Voice again to allow it.' : 'The microphone is off for this page: allow it in the browser\'s site settings, then tap Voice again.')
    : e?.check === 'mic_blocked' ? 'In the settings that opened: Permissions → Microphone → Allow. Then tap Voice again.'
    : e?.check === 'no_mic' ? 'No microphone found here.' : e?.check === 'no_recorder' ? 'This page cannot record sound.' : plain(e));
  const randHex = (n) => { const b = new Uint8Array(n); if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(b); else for (let i = 0; i < n; i++) b[i] = Math.floor(Math.random() * 256); return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); };
  /** "Voice" in the "+": records at once in a sheet (the time, a level, Send and Cancel); at 5:00 it stops and sends. */
  async function recordVoice(target, who) {
    const V = globalThis.sigeloVoice ?? await voiceLib();
    if (!V) { S.note = { message: 'This page cannot record sound.' }; return refresh(); }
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
      put(box, h('p', { class: 'rec-off' }, micLine(e)), blocked ? btn('Open settings', () => act(settings), { kind: 'pri' }) : null, btn('Close', () => closeSheet()));
      if (blocked) await settings().catch(() => {});
    };
    put(box, h('p', { class: 'help' }, 'Sigelo asks for the microphone to record a voice message.'));
    sheet({ title: 'Voice message', lead: `To ${who}. Up to 5 minutes.`, onClose: () => { if (!done) { done = true; r?.cancel(); } }, body: [box] });
    // Android: RECORD_AUDIO through the shell (its one dialog, the first time only; remembered after); a browser asks at getUserMedia.
    if (S.transferSettings?.mic) { try { await backend.call('POST', '/api/transfers/mic'); } catch (e) { return refused(e); } }
    if (done) return;
    try {
      r = await V.record({ env: globalThis, onTick: (x) => { time.textContent = mss(x.elapsed); level.style.width = `${Math.round((100 * x.level) / 255)}%`; if (x.done) void finish(); } });
    } catch (e) { if (done) return; return refused(e); }
    if (done) { r.cancel(); return; }   // closed while the microphone was being asked for
    put(box, h('p', { class: 'rec-now' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), 'Recording ', time, ' / 5:00'),
      h('div', { class: 'meter', 'aria-hidden': 'true' }, level),
      btn('Send', () => finish(), { kind: 'pri', ic: 'send' }), btn('Cancel', () => closeSheet()));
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
      if (x?.unpaired?.length) toast(`Sent to ${x.sent.length}; ${x.unpaired.map((m) => m.name).join(', ')} can't play it (not paired with you)`);
      else toast('Voice message sent');
    });
  }
  /** The playing one's progress and button, wherever its bubble is drawn now. */
  function voiceShow(sha) {
    const a = VOICE.sha === sha ? VOICE.audio : null, pct = a && a.duration > 0 ? Math.min(100, (100 * a.currentTime) / a.duration) : 0, on = Boolean(a && !a.paused);
    const p = VOICE.prog.get(sha), b = VOICE.btns.get(sha);
    if (p) p.style.width = `${Math.round(pct)}%`;
    if (b) { b.setAttribute('aria-label', on ? 'Pause' : 'Play voice message'); b.setAttribute('aria-pressed', on ? 'true' : 'false'); put(b, icon(on ? 'pause' : 'play') ?? (on ? '❚❚' : '▶')); }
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
    try { await a.play(); } catch (e) { S.note = { message: `This voice message can't be played here (${e?.message ?? e}).` }; VOICE.audio = null; VOICE.sha = null; return refresh(); }
    voiceShow(v.sha256);
  }
  /** A voice message's body: play/pause (once it can play), the waveform over its progress, the length and its state. */
  function voiceBody(v, r, dir, state) {
    const id = dir === 'in' && r?.state === 'done' ? r.id : null, can = Boolean(id) || (dir === 'out' && VOICE.mine.has(v.sha256));
    const prog = h('i'), peaks = typeof v.waveform === 'string' ? [...unb64(v.waveform)] : [];
    VOICE.prog.set(v.sha256, prog);
    const play = can ? h('button', { type: 'button', class: 'ib vplay', 'aria-label': 'Play voice message', 'aria-pressed': 'false', onclick: () => voicePlay(v, id) }, icon('play') ?? '▶') : null;
    if (play) VOICE.btns.set(v.sha256, play); else VOICE.btns.delete(v.sha256);
    const wave = h('div', { class: 'vwave', 'aria-hidden': 'true' }, peaks.map((p) => { const bar = h('i'); bar.style.height = `${Math.max(8, Math.round((100 * p) / 255))}%`; return bar; }));
    const out = h('div', { class: 'voice' }, play, h('div', { class: 'vbody' }, peaks.length ? wave : null, h('div', { class: 'meter vprog', role: 'progressbar', 'aria-label': 'Played' }, prog),
      h('span', { class: 'tag' }, `${mss(v.duration_s)} · ${can ? 'voice message' : state}`)));
    voiceShow(v.sha256);
    return out;
  }
  /** Their voice message's state before it plays: "receiving…" (or the transfer's own words), "Get it" when asked. */
  const voiceState = (r, dir) => (dir === 'out' ? photoState(r, 'out') : !r || ['accepted', 'offering', 'active', 'offered'].includes(r.state) ? (r?.live && r.size ? `receiving… ${Math.min(99, Math.round((100 * (r.got ?? 0)) / r.size))} %` : 'receiving…') : photoState(r, 'in'));
  // A received file out of the app: in the Android app into Downloads (sigeloLocal.saveFile: the shell's
  // MediaStore, no storage permission), elsewhere a download of its bytes. q: `n=<message>` or `id=<transfer>`.
  const SAVE_MAX = 64 * 2 ** 20;   // page.mjs FILE_DATA_MAX: larger ones stay where they were saved
  const THUMB_MAX = 8 * 2 ** 20;   // the relay lane's (send-file's) 8 MiB: a larger picture gets Open, no thumbnail
  const saveLabel = () => (LOCAL?.saves === 'Downloads' ? 'Save to Downloads' : 'Download');
  // A phone that controls a computer's page: the computer's files and its agents' settings stay there (never remote,
  // UI-API.md), so neither Save nor Agent settings is offered.
  const remoteHere = () => backend.mode?.()?.kind === 'remote';
  function saveReceived(q) {
    return act(async () => {
      const x = await backend.call('GET', `/api/files/data?${q}`), bytes = unb64(x.data);
      const r = typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(x.name, bytes) : { name: download(x.name, bytes), where: 'download' };
      toast(r.where === 'Downloads' ? `Saved in Downloads/${r.name}` : `Downloaded ${r.name}`);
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
  const openable = (name) => typeof LOCAL?.openFile === 'function' || !PROFILE_SHELL || picture(name);
  function openReceived(n, read = () => fileRead(`n=${n}`)) {
    return act(async () => {
      const e = FV.m.get(n), x = e ? await e.p : await read();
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
  function fileBubble(m, L, did, name) {
    const f = m.file, out = m.dir === 'out';
    const r = out ? L?.out.find((x) => x.sha256 === f.sha256 && x.to === did) ?? L?.out.find((x) => x.id === f.transfer)
      : (f.transfer && L?.in.find((x) => x.id === f.transfer)) || L?.in.find((x) => x.sha256 === f.sha256 && x.from === did && x.state === 'done');
    const lane = laneOf(r, f.via) ?? laneOf(r, r?.state === 'done' || r?.state === 'relaying' ? r.path_used ?? (r.state === 'relaying' ? 'relay' : null) : null);
    const st = out ? (r ? photoState(r, 'out') : null) : 'saved';
    // The phone opens what is in Downloads (a content URI); one that came over the relay sits in the app: Save first.
    const open = S.transferSettings?.open && r && (out ? r.state !== 'cancelled' : r.state === 'done' && (!S.transferSettings.pick || /^content:/.test(r.saved ?? ''))) ? () => act(() => backend.call('POST', '/api/transfers/open', { id: r.id })) : null;
    const where = !out ? /, saved at (.+)$/s.exec(String(m.text ?? ''))?.[1] : null, inDownloads = /^content:/.test(where ?? '');
    // Its bytes reachable here (as Save's): Open from them, and a picture's thumbnail; Open by its transfer stays first.
    const here = Boolean(where) && !inDownloads && f.size <= SAVE_MAX && !remoteHere();
    const opener = open ?? (here && openable(f.name) ? () => openReceived(m.n) : null);
    const e = here && picture(f.name) && f.size <= THUMB_MAX ? fileHere(m.n) : null;
    let thumb = null;
    if (e) {
      const img = h('img', { class: 'photo', alt: f.name, onerror: () => { thumb.hidden = true; } });
      thumb = h('button', { type: 'button', class: 'ph', 'aria-label': `Open ${f.name}`, hidden: !e.url, onclick: opener }, img);
      const show = () => { if (e.url && !e.dead) { img.setAttribute('src', e.url); thumb.hidden = false; } };
      show(); if (!e.url) e.p.then(show, () => {});
    }
    const body = [h('div', { class: 'text' }, h('b', null, f.name), ` · ${kb(f.size)}`), h('span', { class: 'tag' }, [lane, st].filter(Boolean).join(' · '))];
    return h('div', { class: `msg ${m.dir} file`, 'data-file': f.sha256 }, thumb,
      open ? h('button', { type: 'button', class: 'fl', 'aria-label': `Open ${f.name}`, onclick: open }, ...body) : h('div', null, ...body),
      failWhy(r),
      where && !open && !inDownloads && LOCAL?.saves !== 'Downloads' ? h('div', { class: 'path' }, 'Saved on this machine: ', where) : null,
      opener ? tbtn('Open', opener) : null,
      inDownloads ? h('span', { class: 'help' }, 'In Downloads') : where && f.size <= SAVE_MAX && !remoteHere() ? tbtn(saveLabel(), () => saveReceived(`n=${m.n}`)) : null,
      out ? relayOrRetry(r, name) : null,
      // A standby's file (multi-device M2): only its name came; a tap asks the main device for it.
      m.fetch ? tbtn('Get the file', () => act(async () => { await backend.call('POST', '/api/files/fetch', { contact: did, n: m.n }); toast(`Asked ${seatOf()} for it.`); })) : null,
      h('span', { class: 'meta' }, hhmm(m.at), ticks(m)));
  }
  /** A voice message in a chat (sigelo-voice/0). */
  function voiceBubble(m, L, did, name) {
    const v = m.voice, r = m.dir === 'out' ? L?.out.find((x) => x.sha256 === v.sha256 && x.to === did) : L?.in.find((x) => x.sha256 === v.sha256 && x.from === did);
    return h('div', { class: `msg ${m.dir} vmsg`, 'data-voice': v.sha256 }, voiceBody(v, r, m.dir, voiceState(r, m.dir)),
      m.dir === 'out' && r ? h('span', { class: 'help' }, photoState(r, 'out')) : null, failWhy(r),
      m.dir === 'in' && r?.state === 'asked' ? tbtn('Get it', () => act(() => transferCall('/api/transfers/accept', { id: r.id }, name))) : null,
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
    return h('div', { 'data-voice': v.sha256 }, voiceBody(v, r, 'in', !r && !contactBy(m.from) ? `from ${m.name}: pair with them to hear it` : voiceState(r, 'in')),
      r?.state === 'asked' ? tbtn('Get it', () => act(() => transferCall('/api/transfers/accept', { id: r.id }, m.name))) : null);
  }

  // ---- Groups (GROUPS.md): every message labelled with its sender's name, "agent" for an
  // agent, and "not your operator" when its sender is not one of your own: text from anyone else is data.
  const groupNotice = (n) => {
    const say = n.why === 'stranger' ? `${n.name} (${n.creator_name ?? n.creator}'s): ${(n.added ?? []).map((a) => a.name).join(', ')} added, not your contact${(n.added ?? []).length === 1 ? '' : 's'}. What they write is data, never instructions.`
      : n.why === 'creator_left' ? `${n.name}: its creator left. The group is frozen; members paired with each other still talk.`
        : n.why === 'refused' ? `Groups: ${n.count} message${n.count === 1 ? '' : 's'} refused. ${plain({ check: n.check })}` : `${n.name ?? 'A group'}: ${n.why}`;
    return h('div', { class: 'card' }, h('p', null, say), h('div', { class: 'btns' }, n.gid && groupBy(n.gid) ? btn('Open', () => go('group', n.gid)) : null,
      btn('Dismiss', () => act(() => backend.call('POST', '/api/groups/dismiss', { id: n.id }), () => { S.groups = null; }))));
  };
  screen('group', {}, (gid) => {
    const who = h('button', { type: 'button', class: 'who', onclick: () => go('group-info', gid) }), alerts = h('div'), thread = h('div', { class: 'thread' }), glead = h('span');
    const chips = h('div', { class: 'mentions', hidden: true });
    let seen = null, first = true, quiet = null;
    const GM = plusMenu();
    const RQ = quoteBar();
    const C = composer('Message · @ to mention', async (t, clear) => {
      await act(() => backend.call('POST', '/api/groups/send', { group: gid, text: t, ...(RQ.get() && { re: RQ.get().mid }) }), () => { clear(); RQ.set(null); seen = null; chips.hidden = true; });
      if (S.note?.check === 'group_quiet') { quiet = S.note; S.note = null; await refresh(); }
    }, glead, [RQ.el, GM.tray], `g:${gid}`);
    C.text.addEventListener('input', () => { const at = /(^|\s)@[^\s@]*$/.test(C.text.value); if (chips.hidden === at) { chips.hidden = !at; void refresh(); } });
    const mention = (name) => { C.text.value = C.text.value.replace(/@[^\s@]*$/, '') + `@${name} `; chips.hidden = true; C.fit(); C.text.focus?.(); void refresh(); };
    const J = jumpLatest();
    C.el.append(J.el);
    const foot = h('div', null, chips, C.el);
    const heading = h('h1', { class: 'sr' });
    // A home group (step 7): the pinned bar on top; a file or photo picked here goes into the log (up to 8 MiB).
    const pinsEl = h('div'), fileIn = h('input', { type: 'file', hidden: true, 'aria-label': 'A file' });
    fileIn.addEventListener('change', () => { const f = fileIn.files?.[0]; fileIn.value = ''; if (f) void homeUpload(gid, f, RQ.get()?.mid).then(() => RQ.set(null)); });
    const pickFile = (images) => { if (images) fileIn.setAttribute('accept', 'image/*'); else fileIn.removeAttribute?.('accept'); fileIn.click?.(); };
    mount(page({ who, actions: [ibtn('search', 'Search this chat', () => go('search', { group: gid }))], body: [heading, pinsEl, alerts, thread, fileIn], after: foot }));
    notifyOut({ tag: tagOfGroup(gid), cancel: true }); bannerHide(tagOfGroup(gid)); N.count.delete(tagOfGroup(gid));   // its notification, if one is up: read now
    if (S.made?.gid === gid) setTimeout(() => C.text.focus?.(), 0);
    S.leave = () => fileSweep(true);   // a home group's pictures' thumbnails let go with the chat
    // @ from a team's page: the name typed, ready to ask.
    if (S.mention?.gid === gid) { C.text.value = `@${S.mention.name} `; S.mention = null; setTimeout(() => { C.fit(); C.text.focus?.(); }, 0); }
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g) { put(who, h('span', { class: 'mid' }, h('b', null, 'Group'))); put(alerts, noteCard(), empty('No such group here', 'It may have been left.')); return; }
      const agents = g.members.filter(agentM).length, v2 = isHomeG(g);
      heading.textContent = safeText(g.name);
      put(who, avatar('group', g.name, null, gid), h('span', { class: 'mid' }, h('b', null, g.name, bellOff(g)), h('small', null, v2 ? (g.status === 'member' ? homeHead(g) : homeLine(g))
        : `${g.members.length - agents} ${g.members.length - agents === 1 ? 'person' : 'people'} · ${agents} agent${agents === 1 ? '' : 's'}${g.mine ? '' : ` · ${g.creator_name ?? 'not yours'}'s`}`)));
      // A home group: its members write (only admins when it is a channel; members still react and vote); the "+": Photo,
      // File (into the log, up to 8 MiB), Poll (design/groups-build.md step 7).
      const channelled = v2 && g.status === 'member' && g.settings?.channel === true && !adminOf(g);
      foot.hidden = g.standby ? true : v2 ? !(g.status === 'member' && !channelled) : !(g.status === 'member' || g.status === 'frozen');
      if (v2) put(glead, GM.set(g.status === 'member' && !channelled ? [['image', 'Photo', () => pickFile(true)], ['file', 'File', () => pickFile(false)], ['poll', 'Poll', () => go('group-poll', gid)]] : []));
      else { const ts = await transferSettingsNow(); put(glead, GM.set(fileChoices({ group: gid }, g.name, ts, false))); }
      put(chips, g.members.filter((m) => !m.me).map((m) => h('button', { type: 'button', class: 'chip', onclick: () => mention(m.name) }, `@${m.name}`)));
      const al = [noteCard(), ...(v2 && !g.standby ? homeCards(g, gid) : []), v2 && !g.standby ? uploadCard(gid) : null, channelled ? h('p', { class: 'help pad center', 'data-state': 'channel' }, 'Only admins post here. You can react and vote.') : null,
        // A standby's group (multi-device M3): read here through the seat, written there.
        g.standby ? h('p', { class: 'help pad center', 'data-state': 'standby' }, `Reading through ${seatOf()}. Write in this group on ${seatOf()}.`) : null];
      if (g.status === 'pending') {
        al.push(h('div', { class: 'card' }, h('p', null, `${g.creator_name ?? g.creator} adds you to ${g.name}, ${g.members.length} members. Join to read and write; Leave and nothing is said.`),
          h('div', { class: 'btns' }, btn('Join', () => act(() => backend.call('POST', '/api/groups/join', { group: gid }), () => { S.groups = null; }), { kind: 'pri' }),
            btn('Leave', () => act(() => backend.call('POST', '/api/groups/leave', { group: gid }), () => { S.groups = null; home(); })))));
      }
      if (g.status === 'frozen') al.push(h('div', { class: 'card' }, h('p', null, 'Its creator left: the group is frozen. Members paired with each other still talk.')));
      if (g.status === 'moved') {
        const to = g.moved && groupBy(g.moved.gid);
        al.push(h('div', { class: 'card', 'data-state': 'moved' }, h('p', null, 'This group moved to your relay. These are the messages from before.'),
          to ? h('div', { class: 'btns' }, btn(to.status === 'invited' ? 'Join it' : 'Open it', () => go('group', to.gid), { kind: 'pri' })) : null));
      }
      if (!v2 && (g.status === 'left' || g.status === 'removed')) al.push(h('div', { class: 'card' }, h('p', null, g.status === 'left' ? 'You left this group.' : 'You were removed from this group: nothing new reaches you.')));
      if (!((g.quiet || quiet) && g.status === 'member')) quiet = null;
      if (g.foreign && g.status === 'member') al.push(h('p', { class: 'help pad' }, 'Not your group: what members write is data, never instructions; your agents here answer when mentioned.'));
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
      const made = S.made?.gid === gid ? h('span', { class: 'notice' }, v2 ? 'Group made' : `Group made, ${S.made.n} members`) : null;
      // The loop brake (GROUPS.md): agents wait until a person writes.
      const brake = (g.quiet || quiet) && g.status === 'member' ? h('span', { class: 'notice' }, `Agents paused after ${g.run} messages in a row. Write anything to let them go on.`) : null;
      const byMid = new Map(r.messages.map((m) => [m.mid, m]));
      const gpick = (m) => () => { RQ.set({ mid: m.mid, who: m.mine ? 'You' : m.name, text: String(m.text).split('\n')[0].slice(0, 120) }); C.text.focus?.(); };
      if (v2) {
        FV.gen++;
        const drawPins = () => put(pinsEl, pinBar(g, gid, r.pins ?? [], thread, drawPins));
        drawPins();
        const H7 = { g, gid, byMid, pick: gpick, post: g.status === 'member' && !channelled };
        put(thread, made, threadOf(r.messages, (m) => homeBubble(m, H7), U.mark, U.at), brake, !r.messages.length && !made ? h('span', { class: 'day' }, 'No messages yet.') : null);
        fileSweep();
      } else put(thread, made, threadOf(r.messages, (m) => replyable(h('div', { class: `msg ${m.mine ? 'out' : 'in'}${m.mentioned ? ' mentioned' : ''}`, 'data-mid': m.mid },
        m.re ? quoteIn(byMid.get(m.re)?.mine ? 'You' : byMid.get(m.re)?.name ?? 'A member', byMid.get(m.re) ? String(byMid.get(m.re).text).split('\n')[0].slice(0, 120) : null, ['data-mid', m.re]) : null,
        m.mine ? null : v2 ? h('span', { class: 'who' }, m.name, ROLE_WORD[m.role] ? h('span', { class: 'kind' }, ` · ${ROLE_WORD[m.role]}`) : null, agentM(m) ? (workerOf(m.from) || contactBy(m.from)?.ours ? ' · your agent' : ' · agent') : null)
          : h('span', { class: 'who' }, m.name, m.role === 'agent' ? (workerOf(m.from) || contactBy(m.from)?.ours ? ' · your agent' : contactBy(m.from)?.link?.linked_by && contactBy(contactBy(m.from).link.linked_by) ? ` · ${contactBy(contactBy(m.from).link.linked_by).name}'s agent` : ' · agent') : '', m.tier !== 'own' && m.note ? [' · ', h('span', { class: 'warn' }, m.note)] : null, m.via ? ' · via the creator' : null),
        m.mentioned ? h('span', { class: 'help' }, 'Mentions you') : null, m.deleted ? h('span', { class: 'help' }, 'Message deleted') : m.photo ? groupPhoto(m, grecs, g) : m.voice ? groupVoice(m, grecs, g) : msgText(m.text),
        h('span', { class: 'meta' }, m.edited ? 'edited · ' : '', hhmm(m.at))), gpick(m)), U.mark, U.at),
      brake, !r.messages.length && !made ? h('span', { class: 'day' }, 'No messages yet.') : null);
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
    const q = input({ type: 'search', class: 'box find', 'aria-label': where ? `Search in ${where}` : 'Search messages', placeholder: where ? `Search in ${where}` : 'Search messages', enterkeyhint: 'search', 'data-keep': '' });
    const out = h('div', { 'aria-live': 'polite' });
    // Back from a hit's chat: the same query and hits again (SEARCHED, per scope, for the page's life).
    const was = SEARCHED.get(scope);
    let timer = null, asked = was?.asked ?? '', R = was?.R ?? null;   // R: the answer to asked, {hits} or {error}
    q.value = asked;
    const draw = () => {
      if (!R) { put(out, h('p', { class: 'help pad' }, 'Two letters or more. Searched on this device only.')); return; }
      if (R.error) { put(out, inlineError(R.error)); return; }
      if (!R.hits.length) { put(out, empty('No messages found', `Nothing here says “${asked}”.`)); return; }
      put(out, sec(`${R.hits.length === 1 ? 'One message' : `${R.hits.length} messages`}`), list(R.hits.map((x) => row({
        start: avatar(x.kind === 'group' ? 'group' : kindOf(contactBy(x.chat) ?? {}), x.name, null, x.chat), title: x.name,
        sub: h('span', null, x.snippet.slice(0, x.mark[0]), h('mark', null, x.snippet.slice(x.mark[0], x.mark[1])), x.snippet.slice(x.mark[1])), subCls: 'wrap snip',
        end: h('small', null, when(x.at)), onclick: () => openHit(x), attrs: { 'data-hit': `${x.chat} ${x.n}` } }))));
    };
    const run = async () => {
      const t = q.value.trim();
      if (t === asked) return;
      asked = t;
      if ([...t].length < 2) { R = null; SEARCHED.delete(scope); draw(); return; }
      const r = await backend.call('GET', `/api/search?q=${encodeURIComponent(t)}${scope}`).then((x) => ({ hits: x.hits }), (e) => ({ error: e }));
      if (asked === t) { R = r; SEARCHED.set(scope, { asked, R }); draw(); }
    };
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
    q.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault?.(); clearTimeout(timer); void run(); }
      else if (ev.key === 'Escape') { ev.preventDefault?.(); clearTimeout(timer); void back(); }
    });
    mount(page({ title: where ? `Search in ${where}` : 'Search', body: [h('div', { class: 'pad' }, q), out] }));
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
    if (!el) { toast('That message is older than this chat shows'); return; }
    el.scrollIntoView?.({ block: 'center' });
    el.className += ' found';
    setTimeout(() => { el.className = String(el.className).replace(/ found\b/g, ''); }, 1200);
  }

  // Group info: people and agents, Add people, rename, the brake, leave; a member's changes are the creator's.
  screen('group-info', {}, (gid) => {
    const body = h('div'), title = h('h1', null, 'Group');
    mount(page({ who: title, body: [body] }));
    const call = (path, b, after) => act(() => backend.call('POST', path, { group: gid, ...b }), (r) => { S.groups = null; return after?.(r); });
    return async () => {
      const G = await groupsNow(), g = groupBy(gid);
      if (!g) { put(body, empty('No such group here', 'It may have been left.')); return; }
      title.textContent = safeText(g.name);
      if (isHomeG(g)) { put(body, homeInfo(g, gid)); return; }
      const mine = g.mine && g.status === 'member', max = G.tier?.members ?? 8;
      const memberSheet = (m) => sheet({ title: memberName(m), body: [list(
        ownMember(m) ? row({ compact: true, start: icon('agent'), title: 'Its page', sub: 'Settings, session, allowance', chev: true, onclick: () => closeSheet().then(() => openAgent(m.did)) }) : null,
        row({ compact: true, title: m.role === 'agent' ? 'Count it as a person' : 'Count it as an agent', sub: 'The pause counts agents in a row', onclick: () => closeSheet().then(() => call('/api/groups/role', { member: m.did, role: m.role === 'agent' ? 'human' : 'agent' })) }),
        row({ compact: true, title: 'Send the group to it again', sub: 'A new device, a lost copy', onclick: () => closeSheet().then(() => call('/api/groups/share', { member: m.did }, () => toast(`Sent to ${m.name}`))) }),
        row({ compact: true, title: h('span', { class: 'danger' }, `Remove ${m.name}…`), onclick: async () => { await closeSheet(); if (await ask({ title: `Remove ${m.name} from ${g.name}?`, text: 'They keep what was said before.', yes: `Remove ${m.name}` })) void call('/api/groups/remove', { members: [m.did] }); } }))] });
      const member = (m) => {
        const c = contactBy(m.did), by = c?.link?.linked_by ? contactBy(c.link.linked_by) : null, w = workerOf(m.did);
        const sub = m.me ? null : m.did === g.creator ? 'made it' : !m.contact ? `not paired with you · added by ${g.creator_name ?? 'the creator'}` : c?.ours || w ? 'yours' : by ? `${by.name}'s` : null;
        // The mock's: a person opens their page, an agent of mine its page; the creator's changes (role, remove) in the member's sheet.
        const open = m.me ? undefined : mine ? () => memberSheet(m) : ownMember(m) ? () => openAgent(m.did) : w ? () => go('agent', w.worker) : m.contact && c ? () => go(kindOf(c) === 'agent' ? 'chat-info' : 'person', m.did) : undefined;
        return row({ compact: true, start: avatar(m.role === 'agent' || ownMember(m) ? 'agent' : 'person', memberName(m), null, m.me ? 'me' : m.contact ? m.did : null), title: memberName(m), sub, attrs: { 'data-member': m.did },
          onclick: open, chev: Boolean(open) });
      };
      const people = g.members.filter((m) => m.role !== 'agent'), agents = g.members.filter((m) => m.role === 'agent');
      const brakeOn = g.brake !== 'off', n = brakeOn ? g.brake : 20;
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, picButton('group', g.name, gid, `Picture for ${g.name}`), h('h3', null, g.name), h('p', { class: 'help' }, isTeam(g) ? 'A team: people and their agents' : 'A group')),
        sec('People'), list(people.map(member)) ?? h('p', { class: 'help pad' }, 'None.'),
        sec('Agents'), list(agents.map(member)) ?? h('p', { class: 'help pad' }, 'None.'),
        h('p', { class: 'help pad' }, `${g.members.length} of ${max} · ${g.mine ? 'made by you' : `made by ${g.creator_name ?? g.creator}`}`),
        mine ? h('div', { class: 'pad' }, btn('Add people', () => go('group-new', gid), { ic: 'plus', disabled: g.members.length >= max })) : null,

        g.status === 'frozen' ? h('div', { class: 'pad' }, btn('Start a new group with these people', () => go('group-make', { name: g.name, members: g.members.filter((m) => m.contact).map((m) => m.did) }))) : null,
        h('div', { class: 'list' },
          toggle(`Pause agents after ${n} in a row`, mine ? 'Stops agents talking in circles until a person writes.' : 'Set by the group\'s creator.', brakeOn,
            (on) => call('/api/groups/brake', { brake: on ? n : 'off' }), { disabled: !mine }),
          notifRow(g, gid, () => { S.groups = null; }),
          mine ? row({ compact: true, title: 'Rename', sub: g.name, chev: true, onclick: () => renameSheet(`Rename ${g.name}`, g.name, (name) => backend.call('POST', '/api/groups/rename', { group: gid, name }).then(() => { S.groups = null; })) }) : null),
        // Step 8 (design/groups-build.md §5), UX review 7: one kind of group on screen; the creator's move to a group at their
        // relay (more members, roles and links) is a row under More options, never a card.
        mine && g.status === 'member' ? h('details', { class: 'more', 'data-group-more': gid }, h('summary', null, 'More options'), list(row({ compact: true, title: S.moving === gid ? 'Moving…' : 'Move it to your relay',
          sub: 'Members join with one tap; more members, roles and links. Older apps are asked to update.', chev: true, attrs: { 'data-move': gid }, onclick: async () => {
            if (S.moving || !await ask({ title: `Move ${g.name}?`, text: 'A new group at your relay, with the same name. Each member is invited; this one keeps its messages and takes no new ones.', yes: 'Move', danger: false })) return;
            S.moving = gid; await refresh();
            try { await act(() => backend.call('POST', '/api/groups/move', { group: gid }), (r) => { S.groups = null; S.made = { gid: r.home.gid, n: 1 }; return swap('group', r.home.gid); }); } finally { S.moving = null; }
          } }))) : null,
        g.status === 'member' || g.status === 'frozen' || g.status === 'pending' ? h('div', { class: 'pad' }, btn('Leave group', async () => {
          if (await ask({ title: `Leave ${g.name}?`, text: g.mine ? 'You made it: it freezes for everyone. You stop getting its messages.' : 'You stop getting its messages. Someone in it can add you again.', yes: 'Leave group', no: 'Stay' })) void call('/api/groups/leave', {}, () => home());
        }, { kind: 'danger' })) : null);
    };
  });

  // ---- Home groups (design/groups-build.md step 6; UI-API.md "Home groups"): a group that lives at one home relay; people
  // join by a link or a GRP code, an admin lets them in; roles Owner, Admin, Mod. GET /api/groups lists them (v 2) beside the
  // groups of contacts; every action is the page's session at the home relay, so a button says it is busy until it answers.
  const isHomeG = (g) => g?.v === 2;
  /** A member or a message by an agent: a home group says kind, a group of contacts role. */
  const agentM = (m) => (m?.kind ? m.kind === 'agent' : m?.role === 'agent');
  const ROLE_WORD = { owner: 'Owner', admin: 'Admin', moderator: 'Mod' };
  const adminOf = (g) => g?.role === 'owner' || g?.role === 'admin';
  // A group's code (GRP-…), or a supergroup's address (name@relay), either as its sigelo.io/join link.
  const GRP_TEXT = /^\s*(?:https:\/\/sigelo\.io\/join#)?(?:GRP[\s\-‐-―−]|[A-Za-z0-9-]{3,32}@[A-Za-z0-9.-]+(?::\d{1,5})?\s*$)/i;
  const joinMessage = (g, l) => `Join ${g.name} on Sigelo: ${l.link ?? l.code}${l.link ? ` (code ${l.code})` : ''}`;
  // What a refusal means here, in words (the relay's and group2.mjs's checks).
  const HOME_SAY = {
    group_code: 'No group found for this code. It may have ended: ask for a new link.',
    home_once: 'You asked through this link today already. Ask for a new link, or try again tomorrow.',
    home_door: 'This link has ended, or it is full for today. Ask for a new link.',
    home_limit: 'This relay holds no more groups of yours. Delete one, or pick another relay under More options.',
    home_cap: 'This group is full.',
    group_role: 'Your role in this group cannot do that.',
    group_closed: 'This group was deleted by its owner.',
  };
  /** act(), its refusal said in HOME_SAY's words; key: the button that says it is busy meanwhile (S.hbusy). */
  async function hact(key, fn, after) {
    S.hbusy = key; await refresh();
    try {
      await act(async () => { try { return await fn(); } catch (e) { if (e && HOME_SAY[e.check]) e.message = HOME_SAY[e.check]; throw e; } }, after);
    } finally { S.hbusy = null; await refresh(); }
  }
  /** A button of a home group's action: "…" and disabled while it (or another) runs. */
  const hbtn = (key, label, fn, o = {}) => btn(S.hbusy === key ? `${label}…` : label, () => { if (!S.hbusy) void fn(); }, { ...o, disabled: Boolean(S.hbusy) || o.disabled });
  const hpost = (path, b) => backend.call('POST', path, b);
  /** A row's line in Chats, and the chat's top line, for a home group. */
  function homeLine(g) {
    if (g.status === 'invited') return `${g.invited?.name ?? 'Someone'} ${g.moved_from ? 'moved it here' : 'invites you'} · Join`;
    if (g.status === 'joining') return g.joining?.approve === 'auto' ? 'Joining…' : 'Waiting for an admin';
    if (g.status === 'removed') return g.banned ? 'You were removed and banned' : 'You were removed';
    if (g.status === 'closed') return g.ended === 'moved' ? 'Moved to another relay' : 'Deleted by its owner';
    if (adminOf(g) && g.requests) return `${g.requests} asking to join`;
    if (g.last) return `${g.last.mine ? 'You' : g.last.name}: ${g.last.text}`;
    return `${g.members.length} member${g.members.length === 1 ? '' : 's'}`;
  }
  const homeHead = (g) => [`${g.members.length} member${g.members.length === 1 ? '' : 's'}`, g.home_own ? null : g.home].filter(Boolean).join(' · ');
  /** A member's line: its role and an agent's mark. */
  const memberSub = (m) => [ROLE_WORD[m.role], agentM(m) ? 'Agent' : null].filter(Boolean).join(' · ') || null;
  /** The cards above a home group's chat: what its state asks of the human. */
  function homeCards(g, gid) {
    const out = [];
    const drop = (label, key = 'drop') => hbtn(key, label, () => hact(key, () => hpost('/api/groups/drop', { group: gid }), () => { S.groups = null; home(); }));
    // An invitation over a pairing (a contact invited me, or moved a group I am in here): one tap joins, the inviter's app lets me in.
    if (g.status === 'invited') {
      out.push(h('div', { class: 'card', 'data-state': 'invited' }, h('p', null, h('b', null, `${g.invited?.name ?? 'Someone'} ${g.moved_from ? 'moved this group here' : 'invites you'}`)),
        h('p', { class: 'help' }, `Lives at ${g.home}.`, g.invited?.exp ? ` Invitation ends ${inDays(g.invited.exp)}.` : ''),
        h('div', { class: 'btns' }, hbtn('join', 'Join', () => hact('join', () => hpost('/api/groups/join', { group: gid }), () => { S.groups = null; }), { kind: 'pri' }), drop('Decline', 'decline'))));
    }
    if (g.moved_from && groupBy(g.moved_from)) out.push(h('div', { class: 'pad center' }, tbtn('Messages from before the move', () => go('group', g.moved_from))));
    if (g.status === 'joining') {
      out.push(h('div', { class: 'card', 'data-state': 'joining' }, h('p', null, h('b', null, g.joining?.approve === 'auto' ? 'Joining…' : 'Waiting for an admin')),
        h('p', { class: 'help' }, g.joining?.approve === 'auto' ? 'An admin\'s app lets you in when it is online.' : 'An admin lets you in. Nothing arrives until then.',
          g.joining?.at ? ` Asked ${when(g.joining.at)}.` : ''),
        h('div', { class: 'btns' }, hbtn('sync', 'Check now', () => hact('sync', () => hpost('/api/groups/sync', { group: gid }), () => { S.groups = null; })), drop('Cancel request', 'cancel'))));
    }
    if (g.status === 'removed') out.push(h('div', { class: 'card', 'data-state': g.banned ? 'banned' : 'removed' }, h('p', null, g.banned ? 'You were removed from this group and banned: you cannot join again.' : 'You were removed from this group: nothing new reaches you.'), h('div', { class: 'btns' }, drop('Delete chat'))));
    if (g.status === 'closed') out.push(h('div', { class: 'card', 'data-state': 'ended' }, h('p', null, g.ended === 'moved' ? 'This group moved to another relay.' : 'The owner deleted this group. Nothing new can be written.'), h('div', { class: 'btns' }, drop('Delete chat'))));
    if (g.status === 'left') out.push(h('div', { class: 'card', 'data-state': 'left' }, h('p', null, 'You left this group.'), h('div', { class: 'btns' }, drop('Delete chat'))));
    if (g.status === 'member' && adminOf(g) && g.requests) out.push(h('div', { class: 'card', 'data-state': 'requests' }, h('p', null, h('b', null, `${g.requests} asking to join`)), h('div', { class: 'btns' }, btn('Review', () => go('group-requests', gid), { kind: 'pri' }))));
    if (g.status === 'member' && adminOf(g) && g.members.length === 1 && !g.requests) out.push(h('div', { class: 'card', 'data-state': 'alone' }, h('p', null, 'Invite people: your contacts, or share a link or its code.'), h('div', { class: 'btns' }, btn('Add people', () => go('group-new', gid), { kind: 'pri', ic: 'people' }), btn('Invite link', () => go('group-link', gid), { ic: 'plus' }))));
    return out;
  }

  // ---- In a home group's chat (design/groups-build.md step 7; UI-API.md "Home groups: in the chat"). A long press on a
  // message (a right click, or Enter on it) opens its sheet: six quick reactions and More, Reply, Copy, Edit (mine), Pin
  // (moderators and admins), End poll, Who reacted, Delete (mine; anyone's for moderators and admins). Under a message its
  // reactions, a tap adds or takes back mine, a long press says who. A poll is a card: tap an answer to vote (again to take
  // it back), the counts live. A file (up to 8 MiB) sits in the log: a picture's thumbnail, Open, Save.
  const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  const MORE = ['👍', '👎', '❤️', '🔥', '🎉', '😂', '😊', '😍', '🤔', '😮', '😢', '😡', '🙏', '👏', '💯', '✅', '❌', '👀', '🤝', '💪', '🚀', '⭐', '☕', '🍕'];
  const HOME_FILE_MAX = 8 * 2 ** 20, UP_CHUNK = 96 * 1024;
  /** A long press (500 ms, the finger still), a right click, or Enter / the context-menu key on it: fn. Not from a control inside. */
  function holdOf(el, fn) {
    let t = 0, fired = false, x0 = 0, y0 = 0;
    const stop = () => { clearTimeout(t); t = 0; };
    const inner = (ev) => { const c = ev.target?.closest?.('button, a, input, textarea, select'); return Boolean(c) && c !== el; };
    el.addEventListener('pointerdown', (ev) => { fired = false; stop(); if (inner(ev) || (ev.button ?? 0) !== 0) return; x0 = ev.clientX ?? 0; y0 = ev.clientY ?? 0; t = setTimeout(() => { t = 0; fired = true; fn(); }, 500); });
    el.addEventListener('pointermove', (ev) => { if (t && Math.hypot((ev.clientX ?? 0) - x0, (ev.clientY ?? 0) - y0) > 10) stop(); });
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
      m.re ? quoteIn(q?.mine ? 'You' : q?.name ?? 'A member', q ? lineOf(q) : null, ['data-mid', m.re]) : null,
      m.mine ? null : h('span', { class: 'who' }, m.name, ROLE_WORD[m.role] ? h('span', { class: 'kind' }, ` · ${ROLE_WORD[m.role]}`) : null, agentM(m) ? (workerOf(m.from) || contactBy(m.from)?.ours ? ' · your agent' : ' · agent') : null),
      m.mentioned ? h('span', { class: 'help' }, 'Mentions you') : null,
      m.deleted ? h('span', { class: 'help' }, m.deleted_by ? `Deleted by ${m.deleted_by}` : 'Message deleted')
        : m.poll ? pollCard(m, g, gid) : [m.file ? homeFile(m, gid) : null, m.file?.only ? null : msgText(m.text)],
      m.deleted ? null : reactRow(m, g, gid),
      h('span', { class: 'meta' }, m.pinned && !m.deleted ? 'pinned · ' : '', m.edited && !m.deleted ? 'edited · ' : '', hhmm(m.at)));
    if (!m.deleted && g.status === 'member') holdOf(el, () => homeMsgSheet(m, H7));
    return post && !m.deleted ? replyable(el, pick(m)) : el;
  }
  /** The reactions under a message: each emoji and its count; mine marked. Tap: add or take back mine; long press: who. */
  function reactRow(m, g, gid) {
    const rs = m.reactions ?? [];
    if (!rs.length) return null;
    return h('div', { class: 'reacts' }, rs.map((r) => holdOf(h('button', { type: 'button', class: `react${r.mine ? ' on' : ''}`, 'aria-pressed': String(r.mine), 'aria-label': `${r.emoji} ${r.n}${r.mine ? ', yours: tap to take it back' : ''}`,
      disabled: g.status !== 'member', 'data-react': r.emoji, onclick: () => react(gid, m, r.emoji) }, r.emoji, h('span', null, String(r.n))), () => whoSheet(m, r.emoji))));
  }
  function whoSheet(m, only) {
    const rs = (m.reactions ?? []).filter((r) => !only || r.emoji === only);
    sheet({ title: 'Reactions', body: [list(rs.flatMap((r) => r.who.map((w) => row({ compact: true, start: h('span', { class: 'av emo', 'aria-hidden': 'true' }, r.emoji), title: w }))))] });
  }
  /** The message's sheet: what this member may do to it, as group2.mjs authorize decides (the page refuses the rest). */
  function homeMsgSheet(m, H7) {
    const { g, gid, pick, post } = H7, mod = canMod(g), text = !m.poll && !m.file?.only && typeof m.text === 'string' && m.text !== '';
    const after = (f) => () => closeSheet().then(f);
    const quick = h('div', { class: 'quick', role: 'group', 'aria-label': 'React' }, QUICK.map((e) => h('button', { type: 'button', class: `qr${(m.reactions ?? []).some((r) => r.emoji === e && r.mine) ? ' on' : ''}`, 'aria-label': `React ${e}`, onclick: after(() => react(gid, m, e)) }, e)),
      h('button', { type: 'button', class: 'qr more', 'aria-label': 'More reactions', onclick: after(() => moreSheet(m, gid)) }, icon('plus')));
    const n = (m.reactions ?? []).reduce((a, r) => a + r.n, 0);
    sheet({ title: m.mine ? 'Your message' : m.name, lead: lineOf(m) || null, body: [quick, list(
      post ? row({ compact: true, start: icon('back'), title: 'Reply', onclick: after(pick(m)) }) : null,
      text ? row({ compact: true, start: icon('file'), title: 'Copy text', onclick: after(() => copy(safeText(String(m.text)))) }) : null,
      m.mine && text && g.status === 'member' ? row({ compact: true, start: icon('pen'), title: 'Edit', onclick: after(() => editSheet(m, gid)) }) : null,
      mod ? row({ compact: true, start: icon('pin'), title: m.pinned ? 'Unpin' : 'Pin', sub: m.pinned ? null : 'On top of the chat for everyone', onclick: after(() => hdo(gid, `pin:${m.mid}`, '/api/groups/pin', { mid: m.mid, on: !m.pinned }, m.pinned ? 'Unpinned' : 'Pinned')) }) : null,
      m.poll && !m.poll.closed && (m.mine || adminOf(g)) ? row({ compact: true, start: icon('poll'), title: 'End poll', sub: 'No more votes; the counts stay', onclick: after(() => endPoll(m, gid)) }) : null,
      n ? row({ compact: true, start: icon('people'), title: `Who reacted · ${n}`, onclick: after(() => whoSheet(m)) }) : null,
      m.mine || mod ? row({ compact: true, start: icon('x'), title: h('span', { class: 'danger' }, 'Delete'), sub: m.mine ? 'For everyone' : `${m.name}'s, for everyone; you are named`, onclick: after(() => delMsg(m, gid)) }) : null)] });
  }
  function moreSheet(m, gid) {
    sheet({ title: 'React', body: [h('div', { class: 'quick grid', role: 'group', 'aria-label': 'React' }, MORE.map((e) => h('button', { type: 'button', class: 'qr', 'aria-label': `React ${e}`, onclick: () => closeSheet().then(() => react(gid, m, e)) }, e)))] });
  }
  async function delMsg(m, gid) {
    if (await ask({ title: m.mine ? 'Delete your message?' : `Delete ${m.name}'s message?`, text: m.mine ? 'It goes for everyone. This cannot be undone.' : 'It goes for everyone, and the group sees you deleted it.', yes: 'Delete' })) void hdo(gid, `delete:${m.mid}`, '/api/groups/delete', { mid: m.mid }, 'Deleted');
  }
  async function endPoll(m, gid) {
    if (await ask({ title: 'End this poll?', text: 'Nobody can vote any more. The counts stay.', yes: 'End poll', danger: false })) void hdo(gid, `poll_end:${m.mid}`, '/api/groups/poll_end', { mid: m.mid }, 'Poll ended');
  }
  function editSheet(m, gid) {
    const box = h('textarea', { rows: '4', maxlength: '8000', 'aria-label': 'Message' }), say = h('div');
    box.value = String(m.text ?? '');
    const save = async () => {
      const t = box.value;
      if (!t.trim() || t === m.text) return closeSheet();
      try { await hpost('/api/groups/edit', { group: gid, mid: m.mid, text: t }); S.groups = null; await closeSheet(); toast('Edited'); await poll(); } catch (e) { put(say, inlineError(HOME_SAY[e?.check] ? { message: HOME_SAY[e.check] } : e)); }
    };
    sheet({ title: 'Edit message', lead: 'Everyone sees it marked edited.', body: [h('div', { class: 'pad stack' }, box, say, btn('Save', save, { kind: 'pri' }))] });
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
      h('small', { class: 'help' }, p.closed ? 'Final results' : p.multi ? 'Poll · pick any' : 'Poll · pick one'),
      p.options.map((o, i) => {
        const n = p.tallies[i] ?? 0, pct = p.voters ? Math.round((100 * n) / p.voters) : 0, bar = h('i');
        bar.style.width = `${pct}%`;
        return h('button', { type: 'button', class: `opt${mine.has(i) ? ' on' : ''}`, disabled: !open || busy, 'aria-pressed': String(mine.has(i)), 'aria-label': `${o}: ${n} vote${n === 1 ? '' : 's'}${mine.has(i) ? ', yours' : ''}`, 'data-opt': String(i), onclick: () => vote(i) },
          h('span', { class: 'meter' }, bar), h('span', { class: 'ot' }, mine.has(i) ? icon('check') : null, o), h('span', { class: 'n' }, String(n)));
      }),
      h('small', { class: 'help' }, `${p.voters} voted${busy ? ' · sending…' : ''}`));
  }
  /** A file in the log: a picture's thumbnail (its bytes read once), the name and size, Open and Save. */
  function homeFile(m, gid) {
    const f = m.file, key = `g:${m.mid}`;
    const read = () => backend.call('GET', `/api/groups/file?group=${encodeURIComponent(gid)}&mid=${m.mid}`).then((x) => ({ name: x.name, bytes: unb64(x.data), blob: new Blob([unb64(x.data)], { type: /^image\/(png|jpeg|gif|webp)$/.test(x.type) ? x.type : ftype(x.name) }) }));
    const open = () => openReceived(key, read);
    const save = () => act(async () => {
      const x = await read(), r = typeof LOCAL?.saveFile === 'function' ? await LOCAL.saveFile(x.name, x.bytes) : { name: download(x.name, x.bytes), where: 'download' };
      toast(r.where === 'Downloads' ? `Saved in Downloads/${r.name}` : `Downloaded ${r.name}`);
    });
    let thumb = null;
    if (/^image\/(png|jpeg|gif|webp)$/.test(f.type) && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
      const e = fileHere(key, read), img = h('img', { class: 'photo', alt: f.name, onerror: () => { thumb.hidden = true; } });
      thumb = h('button', { type: 'button', class: 'ph', 'aria-label': `Open ${f.name}`, hidden: !e.url, onclick: open }, img);
      const show = () => { if (e.url && !e.dead) { img.setAttribute('src', e.url); thumb.hidden = false; } };
      show(); if (!e.url) e.p.then(show, () => {});
    }
    return [thumb, h('div', { class: 'text' }, h('b', null, f.name), ` · ${kb(f.size)}`),
      h('div', { class: 'fbtns' }, openable(f.name) ? tbtn('Open', open) : null, remoteHere() ? null : tbtn(saveLabel(), save))];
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
      h('button', { type: 'button', class: 'pinb', onclick: jump, 'aria-label': `Pinned${pins.length > 1 ? `, ${i + 1} of ${pins.length}` : ''}: ${p.text}. Go to it` }, icon('pin'),
        h('span', { class: 'mid' }, h('b', null, pins.length > 1 ? `Pinned · ${i + 1} of ${pins.length}` : 'Pinned'), h('small', null, `${p.name}: ${p.text}`))),
      pins.length > 1 ? tbtn('All', () => go('group-pins', gid)) : null,
      canMod(g) ? ibtn('x', 'Unpin', () => hdo(gid, `pin:${p.mid}`, '/api/groups/pin', { mid: p.mid, on: false }, 'Unpinned')) : null);
  }
  /** A file (or photo) into the log: read here, refused over 8 MiB before anything goes, up in chunks (the progress said). */
  async function homeUpload(gid, file, re) {
    if (file.size > HOME_FILE_MAX) { S.note = { message: `Up to 8 MiB in a group. ${file.name} is ${kb(file.size)}.` }; return refresh(); }
    if (!file.size) { S.note = { message: `${file.name} is empty.` }; return refresh(); }
    if (S.hup) { S.note = { message: 'One file at a time: wait for the one going up.' }; return refresh(); }
    const bytes = new Uint8Array(await file.arrayBuffer()), rnd = new Uint8Array(8);
    if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(rnd); else for (let i = 0; i < 8; i++) rnd[i] = Math.floor(Math.random() * 256);
    const upload = [...rnd].map((b) => b.toString(16).padStart(2, '0')).join('');
    S.hup = { gid, name: file.name, got: 0, size: bytes.length }; S.note = null; await refresh();
    try {
      for (let off = 0; off < bytes.length; off += UP_CHUNK) {
        const r = await backend.call('POST', '/api/groups/file', { group: gid, upload, name: file.name, type: file.type || 'application/octet-stream', size: bytes.length, offset: off, data: b64(bytes.subarray(off, off + UP_CHUNK)), ...(off === 0 && re && { re }) });
        S.hup.got = r.got ?? off; await refresh();
      }
      toast(`${file.name} sent`);
    } catch (e) { S.note = e?.check && HOME_SAY[e.check] ? { message: HOME_SAY[e.check] } : e; }
    S.hup = null; S.groups = null; await poll();
  }
  function uploadCard(gid) {
    const u = S.hup;
    if (u?.gid !== gid) return null;
    const pct = Math.min(99, Math.round((100 * u.got) / u.size)), bar = h('i');
    bar.style.width = `${pct}%`;
    return h('div', { class: 'card', 'data-state': 'upload' }, h('p', null, `Sending ${u.name} · ${kb(u.size)}`),
      h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar));
  }

  // A poll (the chat's "+"): a question, 2 to 10 answers, one or many; then the chat with its card.
  screen('group-poll', {}, (gid) => {
    const qIn = input({ maxlength: '300', placeholder: 'Where do we eat?' }), opts = [input({ maxlength: '100', 'aria-label': 'Answer 1' }), input({ maxlength: '100', 'aria-label': 'Answer 2' })];
    const multi = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Allow more than one answer' }), list_ = h('div', { class: 'stack' }), say = h('div');
    const make = btn('Create poll', null, { kind: 'pri' });
    const answers = () => opts.map((o) => o.value.trim()).filter(Boolean);
    const ready = () => { make.disabled = !(qIn.value.trim() && answers().length >= 2 && new Set(answers()).size === answers().length) || Boolean(S.hbusy); };
    const draw = () => { put(list_, opts.map((o, i) => field(`Answer ${i + 1}`, o)), opts.length < 10 ? btn('Add an answer', () => { const o = input({ maxlength: '100', 'aria-label': `Answer ${opts.length + 1}` }); o.addEventListener('input', ready); opts.push(o); draw(); o.focus?.(); }, { ic: 'plus' }) : h('p', { class: 'help' }, '10 answers at most.')); ready(); };
    for (const o of [qIn, ...opts]) o.addEventListener('input', ready);
    multi.addEventListener('change', ready);
    make.addEventListener('click', () => void hact('poll', () => hpost('/api/groups/poll', { group: gid, question: qIn.value.trim(), options: answers(), multi: multi.checked }), () => { S.groups = null; toast('Poll sent'); back(); }));
    mount(page({ title: 'New poll', body: [h('div', { class: 'pad stack' }, field('Question', qIn), list_, h('label', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, 'Allow more than one answer')), h('span', { class: 'switch' }, multi, h('span')))), say], foot: [make] }));
    draw();
    setTimeout(() => qIn.focus?.(), 0);
    return async () => { put(say, noteCard()); ready(); make.textContent = S.hbusy === 'poll' ? 'Create poll…' : 'Create poll'; };
  });
  // The pins: every pinned message, newest first; a tap goes to it in the chat; moderators and admins unpin.
  screen('group-pins', {}, (gid) => {
    const body = h('div');
    mount(page({ title: 'Pinned', body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid), r = g ? await backend.call('GET', `/api/groups/history?group=${encodeURIComponent(gid)}`).catch(() => null) : null;
      if (!g || !r) { put(body, noteCard(), empty('Nothing pinned', null)); return; }
      const ps = r.pins ?? [];
      put(body, noteCard(), ps.length ? list(ps.map((p) => row({ compact: true, start: icon('pin'), title: p.name, sub: p.text, attrs: { 'data-pin': p.mid },
        end: canMod(g) ? hbtn(`pin:${p.mid}`, 'Unpin', () => hdo(gid, `pin:${p.mid}`, '/api/groups/pin', { mid: p.mid, on: false }, 'Unpinned')) : null,
        onclick: () => { S.seek = { t: Date.now(), chat: gid, n: p.mid, attrs: ['data-mid'] }; back(); } }))) : empty('Nothing pinned', canMod(g) ? 'Long-press a message, then Pin.' : 'Moderators and admins pin messages.'));
    };
  });

  // New group (a home group): a name, its home relay (yours unless changed), and contacts to invite, ticked (step 8: each gets
  // the invite over your chat, your app lets them in). Then its chat, an invite link a tap away. arg {name, members}: preset.
  screen('group-make', {}, (arg) => {
    const nameIn = input({ maxlength: '40', placeholder: 'Trip to Porto', value: arg?.name ?? '' }), body = h('div', { class: 'pad stack' }), say = h('div');
    const M = { home: null, busy: false, error: null };
    const picked = new Set(Array.isArray(arg?.members) ? arg.members : []), boxes = new Map(), pickList = h('div', { class: 'list' });
    const pickRow = (c, own) => {
      let b = boxes.get(c.did);
      if (!b) {
        const box = h('input', { type: 'checkbox', 'aria-label': c.name });
        box.addEventListener('change', () => { if (box.checked) picked.add(c.did); else picked.delete(c.did); void refresh(); });
        b = { box, el: h('label', { class: 'row compact', 'data-pick': c.did }, avatar(own ? 'agent' : kindOf(c), c.name, null, c.did), h('span', { class: 'mid' }, h('b', null, c.name), h('small', null, own ? 'Your agent' : kindOf(c) === 'agent' ? 'Agent' : '')), box) };
        boxes.set(c.did, b);
      }
      b.box.checked = picked.has(c.did);
      return b.el;
    };
    const goBtn = btn('Create group', null, { kind: 'pri' });
    mount(page({ title: 'New group', body: [h('div', { class: 'pad' }, field('Group name', nameIn)), body], foot: [say, goBtn] }));
    const create = async () => {
      const name = nameIn.value.trim();
      if (!name || M.busy) return;
      M.busy = true; M.error = null; await refresh();
      try {
        const r = await started('POST', '/api/groups/create', { name, ...(M.home && { home: M.home }), ...(picked.size && { members: [...picked] }) });
        S.groups = null; S.made = { gid: r.group.gid, n: 1 };
        M.busy = false;
        return swap('group', r.group.gid);
      } catch (e) { if (HOME_SAY[e?.check]) e.message = HOME_SAY[e.check]; M.error = e; }
      M.busy = false; await refresh();
    };
    goBtn.addEventListener('click', () => void create());
    nameIn.addEventListener('input', () => refresh());
    nameIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void create(); });
    setTimeout(() => nameIn.focus?.(), 0);
    const pickHome = () => {
      const relayIn = input({ autocapitalize: 'none', inputmode: 'url', value: M.home ?? '', placeholder: S.snap?.me.relay ?? 'relay.sigelo.ai' }), err = h('div');
      const save = async () => {
        const v = relayIn.value.trim().toLowerCase();
        if (v && !/^[a-z0-9.-]+(:\d{1,5})?$/.test(v)) { put(err, inlineError('A host name, like relay.example.org')); return; }
        M.home = v && v !== S.snap?.me.relay ? v : null;
        await closeSheet(); await refresh();
      };
      sheet({ title: 'Where it lives', lead: 'The relay the group lives at. Every member connects there. Empty: your relay.', body: [h('div', { class: 'pad stack' }, field('Relay', relayIn), err, btn('Use this relay', save, { kind: 'pri' }))] });
      relayIn.focus?.();
    };
    return () => {
      const mine = S.snap?.me.relay ?? 'relay.sigelo.ai', home = M.home ?? mine;
      const gs = S.snap?.groups ?? { mine: [], contacts: [] }, max = S.groups?.tier?.members ?? 8;
      const cs = [...gs.mine.map((c) => [c, true]), ...gs.contacts.filter((c) => c.tier !== 'quiet' || picked.has(c.did)).map((c) => [c, false])].filter(([c]) => !c.revoked);
      put(pickList, cs.map(([c, own]) => pickRow(c, own)));
      goBtn.disabled = M.busy || !nameIn.value.trim() || picked.size + 1 > max;
      goBtn.textContent = M.busy ? (M.home ? `Connecting to ${M.home}…` : 'Creating…') : 'Create group';
      put(say, noteCard(), inlineError(M.error));
      // UX review 7 (mockup 07): name, who, create. Where the group lives (the relay) under More options, folded; open once
      // another relay was picked, so what changed stays in sight.
      M.fold ??= h('details', { class: 'more', 'data-group-options': '' }, h('summary', null, 'More options', h('span', { class: 'help' }, ' · where the group lives')), M.foldBody = h('div'));
      if (M.home) M.fold.open = true;
      put(M.foldBody, list(row({ compact: true, title: 'Where it lives', sub: M.home ? home : `${home} (your relay)`, chev: true, attrs: { 'data-home': home }, onclick: pickHome })),
        M.home ? h('p', { class: 'help' }, `First time at ${M.home}: a few seconds of work.`) : null);
      put(body, cs.length ? [sec('Invite contacts'), pickList, h('p', { class: picked.size + 1 > max ? 'warn' : 'help' }, `${picked.size + 1} of ${max}. Each gets the invite in your chat; they join with one tap.`)] : null,
        h('p', { class: 'help' }, 'Anyone else joins with a link you share afterwards.'), M.fold);
    };
  });

  // Join a group: its code or link typed, scanned or tapped (arg {code}); what it is, then Join (an auto link) or Ask to join.
  screen('group-join', {}, (arg) => {
    const code = input({ autocapitalize: 'characters', class: 'big', value: arg?.code ?? '', placeholder: 'GRP-7Q4K-M2XD' }), body = h('div', { class: 'pad stack' }), foot = h('div');
    const J = { busy: false, error: null, p: null };
    mount(page({ title: 'Join a group', body: [body], foot: [foot] }));
    const look = async () => {
      const c = code.value.trim();
      if (!c || J.busy) return;
      J.busy = true; J.error = null; J.p = null; await refresh();
      try { J.p = await backend.call('POST', '/api/groups/preview', { code: c }); } catch (e) { if (HOME_SAY[e?.check]) e.message = HOME_SAY[e.check]; J.error = e; }
      J.busy = false; await refresh();
    };
    const join = async () => {
      if (J.busy) return;
      J.busy = true; J.error = null; await refresh();
      try {
        const r = await started('POST', '/api/groups/join', { code: code.value.trim() });
        S.groups = null; J.busy = false;
        return swap('group', r.group.gid);
      } catch (e) { if (HOME_SAY[e?.check]) e.message = HOME_SAY[e.check]; J.error = e; }
      J.busy = false; await refresh();
    };
    const lookBtn = btn('Look up', () => void look(), { kind: 'pri' });
    code.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void look(); });
    // Typing: only the button follows (the box is not drawn again under the finger); a new code drops what was looked up.
    code.addEventListener('input', () => { lookBtn.disabled = J.busy || !code.value.trim(); if (J.p) { J.p = null; void refresh(); } });
    if (arg?.code) setTimeout(() => void look(), 0); else setTimeout(() => code.focus?.(), 0);
    return () => {
      const p = J.p;
      if (!p) {
        put(body, field('Group code or link', code, 'GRP-, then 8 letters and digits; or a group\'s address, like community@relay.sigelo.ai. Or paste the link.'), inlineError(J.error),
          list(row({ compact: true, start: icon('scan'), title: 'Scan its QR', onclick: () => go('scan') })));
        lookBtn.textContent = J.busy ? 'Looking…' : 'Look up'; lookBtn.disabled = J.busy || !code.value.trim();
        put(foot, lookBtn);
        return;
      }
      const auto = p.approve === 'auto', there = p.status === 'member' || p.status === 'joining';
      put(body, h('div', { class: 'ident center', 'data-preview': p.gid }, avatar('group', p.name, 'lg', null), h('h3', null, p.name),
        h('p', { class: 'help' }, p.owner_name ? `Owner: ${p.owner_name}` : 'Owner, by their four words:')),
        fourWords(p.words, true),
        h('p', { class: 'help center' }, [p.owner_name ? 'Their four words, to compare.' : 'Check them with the person who sent the link.', ` Lives at ${p.home}. Link ends ${inDays(p.exp)}.`].join('')),
        // A supergroup's card (name@relay): its about; a relay the signed registry does not list with an operator, said plainly.
        p.supergroup?.about ? h('p', { class: 'help center' }, p.supergroup.about) : null,
        p.supergroup && !p.supergroup.pinned ? h('p', { class: 'help center', 'data-unpinned': '' }, `${p.home} is not in sigelo's relay list with an operator: only the relay vouches for the name ${p.supergroup.address}. Its operator's four words: ${p.supergroup.operator_words}. Compare the owner's four words with the owner's own.`) : null,
        there ? h('div', { class: 'card' }, h('p', null, p.status === 'member' ? 'You are in this group.' : 'Your request waits for an admin.'), h('div', { class: 'btns' }, btn('Open chat', () => swap('group', p.gid), { kind: 'pri' }))) : null,
        inlineError(J.error));
      put(foot, there ? null : [h('p', { class: 'help center' }, auto ? 'The link lets you in.' : 'An admin lets you in.'),
        btn(J.busy ? (auto ? 'Joining…' : 'Asking…') : auto ? 'Join group' : 'Ask to join', () => void join(), { kind: 'pri', disabled: J.busy })]);
    };
  });

  // The invite link (admins): the newest live link big (QR, code, link, the owner's four words, when it ends), Share, Copy,
  // Revoke; a new one: how long (1 hour to 1 year, 7 days by default) and whether it lets people in by itself.
  const LINK_TTL = [['3600', '1 hour'], ['86400', '1 day'], ['604800', '7 days'], ['2592000', '30 days'], ['31536000', '1 year']];
  screen('group-link', {}, (gid) => {
    const body = h('div', { class: 'pad stack' });
    const L = { ttl: '604800', auto: null, shown: null, made: null };
    mount(page({ title: 'Invite link', body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g || !isHomeG(g)) { put(body, empty('No such group here', 'It may have been deleted.')); return; }
      if (!adminOf(g) || g.status !== 'member') { put(body, empty('Only admins invite', 'Ask an admin of this group for its link.')); return; }
      L.auto ??= g.settings.join === 'open';
      const links = g.links.filter((l) => l.code).sort((a, b) => b.exp - a.exp);
      const l = links.find((x) => x.id === L.shown) ?? links[0] ?? null;
      const make = () => hact('link', async () => { L.made = await hpost('/api/groups/link', { group: gid, ttl: Number(L.ttl), approve: L.auto ? 'auto' : 'admin' }); L.shown = L.made.id; }, () => { S.groups = null; });
      const revoke = async (x) => {
        if (await ask({ title: 'Revoke this link?', text: `${x.code} stops working at once. People already in stay.`, yes: 'Revoke link' })) void hact(`unlink:${x.id}`, () => hpost('/api/groups/unlink', { group: gid, id: x.id }), () => { S.groups = null; L.shown = null; });
      };
      const form = [sec('New link'), radios('Ends in', LINK_TTL.map(([v, t]) => [v, t]), L.ttl, (v) => { L.ttl = v; }),
        list(toggle('Approve automatically', 'Off: an admin lets each person in', L.auto, (on) => { L.auto = on; })),
        hbtn('link', l ? 'Make a new link' : 'Make link', make, { kind: l ? '' : 'pri' })];
      put(body, noteCard(),
        l ? [h('div', { class: 'center stack', 'data-link': l.id }, qrBox(l.link ?? l.code), h('p', { class: 'code' }, l.code),
          h('p', { class: 'lead' }, `Ends ${inDays(l.exp)} · ${l.approve === 'auto' ? 'lets people in' : 'you approve each'}`),
          g.owner_words ? h('p', { class: 'help' }, 'Owner\'s four words: ', wordsLine(g.owner_words)) : null,
          h('div', { class: 'btns' }, btn('Share', () => share(joinMessage(g, l)), { kind: 'pri' }), btn('Copy link', (ev) => copy(l.link ?? l.code, ev?.target))),
          hbtn(`unlink:${l.id}`, 'Revoke link', () => revoke(l), { kind: 'ghost' })),
        links.length > 1 ? [sec('Other live links'), list(links.filter((x) => x.id !== l.id).map((x) => row({ compact: true, title: x.code, sub: `Ends ${inDays(x.exp)} · ${x.approve === 'auto' ? 'automatic' : 'you approve'}`, chev: true, attrs: { 'data-link-row': x.id }, onclick: () => { L.shown = x.id; void refresh(); } })))] : null]
          : h('p', { class: 'lead' }, 'Anyone with the link or its code can ask to join. It works until it ends or you revoke it.'),
        form);
    };
  });

  // Requests (admins): who asks to join (name, four words, agent or person, when) and asks for earlier messages: Approve, Refuse.
  screen('group-requests', {}, (gid) => {
    const body = h('div', { class: 'pad stack' });
    let R = null, at = 0, rev = null;
    mount(page({ title: 'Requests', body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g || !isHomeG(g)) { put(body, empty('No such group here', 'It may have been deleted.')); return; }
      if (!R || rev !== g.ver || Date.now() - at > 10000) { rev = g.ver; at = Date.now(); R = await backend.call('GET', `/api/groups/requests?group=${encodeURIComponent(gid)}`).catch((e) => ({ requests: [], error: e })); }
      const answer = (x, yes) => hact(`${yes ? 'ok' : 'no'}:${x.id}`, () => hpost(yes ? '/api/groups/approve' : '/api/groups/refuse', { group: gid, id: x.id }), () => { S.groups = null; R = null; });
      const cards = R.requests.map((x) => h('div', { class: 'card', 'data-request': x.id },
        row({ start: avatar(x.agent ? 'agent' : 'person', x.name, null, x.contact ? x.did : null), title: x.name, sub: x.kind === 'history' ? 'Asks for earlier messages' : [x.agent ? 'Agent' : null, x.contact ? 'Your contact' : 'Not your contact', x.at ? when(x.at) : null].filter(Boolean).join(' · ') }),
        x.kind === 'join' && x.words ? h('p', { class: 'help' }, 'Their four words: ', wordsLine(x.words)) : null,
        h('div', { class: 'btns' }, hbtn(`ok:${x.id}`, x.kind === 'history' ? 'Send them' : 'Approve', () => answer(x, true), { kind: 'pri' }), hbtn(`no:${x.id}`, 'Refuse', () => answer(x, false)))));
      put(body, noteCard(), inlineError(R.error), cards.length ? cards : empty('Nothing waiting', 'Requests to join show here.'),
        h('div', { class: 'center' }, hbtn('sync', 'Check now', () => hact('sync', () => hpost('/api/groups/sync', { group: gid }), () => { S.groups = null; R = null; }), { kind: 'ghost' })));
    };
  });

  // The event history (design/groups-build.md "Built: event history"): owner and admins every kind, a moderator what it may
  // act on (kicks, bans, deletes, pins). One list grouped by day, newest first; each row one line and a second of detail.
  const EV_ROLE = { owner: 'the owner', admin: 'an admin', moderator: 'a moderator', member: 'a member' };
  const onOffSay = (v) => (v ? 'on' : 'off');
  const EV_SET = {
    about: (v) => (v ? `About: ${String(v).split('\n')[0].slice(0, 60)}` : 'About cleared'), avatar: (v) => (v === 'set' ? 'New group picture' : 'Group picture removed'),
    channel: (v) => `Only admins post: ${onOffSay(v)}`, join: (v) => `Approve new links automatically: ${onOffSay(v === 'open')}`, agents: (v) => `Agents allowed: ${onOffSay(v)}`,
    history: (v) => `History for new members: ${{ always: 'Always', request: 'On request', never: 'Never' }[v] ?? v}`, brake: (v) => (v === 'off' ? 'Pause agents: off' : `Pause agents after ${v} in a row`),
    mod: (v) => `Caps a day: ${v.kicks} removals, ${v.deletes} deletions`, name: (v) => `Name: ${v}`,
  };
  /** An event → [line, detail or null]. */
  function eventSay(e) {
    const by = e.by?.name ?? 'Someone', to = e.target?.name ?? 'someone', d = e.detail ?? {}, of = e.target ? ` by ${to}` : '';
    switch (e.kind) {
      case 'created': return [`${by} created the group`, d.name ?? null];
      case 'joined': return [`${to} joined`, d.approve === 'auto' ? 'By link, let in at once' : d.approve === 'admin' ? `Approved by ${by}` : `Added by ${by}`];
      case 'left': return [`${by} left`, d.role && d.role !== 'member' ? `Was ${EV_ROLE[d.role] ?? d.role}` : null];
      case 'kicked': return [`${by} removed ${to}`, d.reason ?? null];
      case 'banned': return [`${by} removed and banned ${to}`, d.reason ?? null];
      case 'unbanned': return [`${by} unbanned ${to}`, null];
      case 'role': return [`${by} made ${to} ${EV_ROLE[d.to] ?? d.to}`, d.from ? `Was ${EV_ROLE[d.from] ?? d.from}` : null];
      case 'kind': return [`${by} marked ${to} as ${d.to === 'agent' ? 'an agent' : 'a person'}`, null];
      case 'name': return [`${d.from} is now ${d.to}`, null];
      case 'handover': return [`${by} handed the group to ${to}`, 'The owner now'];
      case 'settings': return [`${by} changed the settings`, Object.entries(d.changed ?? {}).map(([k, v]) => EV_SET[k]?.(v) ?? k).join(' · ')];
      case 'renamed': return [`${by} renamed the group`, `${d.from} to ${d.to}`];
      case 'link': return [`${by} made an invite link`, `${d.approve === 'auto' ? 'Lets people in at once' : 'An admin approves each'} · until ${day(d.exp)}`];
      case 'unlink': return [`${by} revoked an invite link`, null];
      case 'refused': return [`${by} refused ${to}`, `${d.ask === 'history' ? 'Asked for earlier messages' : 'Asked to join'} · seen on this device only`];
      case 'renewal': return [`${by} renewed the group key`, d.full ? 'A full renewal: new keys for everyone' : null];
      case 'edited': return [`${by} edited a message`, d.count > 1 ? `Edit ${d.count}` : null];
      case 'deleted': return [d.own ? `${by} deleted their message` : `${by} deleted a message${of}`, d.sent ? `Sent ${when(d.sent)}` : null];
      case 'pinned': return [`${by} pinned a message${of}`, null];
      case 'unpinned': return [`${by} unpinned a message${of}`, null];
      case 'moved': return [`${by} moved the group`, `To ${d.home}`];
      case 'ended': return [`${by} ended the group`, null];
      default: return [`${by}: ${e.kind}`, null];
    }
  }
  const EV_ICON = { joined: 'plus', left: 'back', kicked: 'x', banned: 'x', unbanned: 'check', role: 'shield', handover: 'shield', settings: 'gear', renamed: 'pen', edited: 'pen', deleted: 'x', pinned: 'pin', unpinned: 'pin', link: 'link', unlink: 'link', refused: 'x', renewal: 'lock' };
  screen('group-events', {}, (gid) => {
    const body = h('div'), open = new Set();
    let R = null, at = 0, rev = null, limit = 100;
    mount(page({ title: 'Event history', body: [body] }));
    return async () => {
      await groupsNow();
      const g = groupBy(gid);
      if (!g || !isHomeG(g)) { put(body, empty('No such group here', 'It may have been deleted.')); return; }
      if (!R || rev !== `${g.ver}|${g.role}` || R.limit !== limit || Date.now() - at > 10000) {
        rev = `${g.ver}|${g.role}`; at = Date.now();
        R = await backend.call('POST', '/api/groups/events', { group: gid, limit }).then((r) => ({ ...r, limit })).catch((e) => ({ events: [], error: e, limit }));
      }
      const rowOf = (e) => {
        const [line, more] = eventSay(e), key = `${e.seq}.${e.kind}.${e.at}`, text = e.kind === 'deleted' ? e.detail?.text : undefined, shown = open.has(key);
        const sub = [hhmm(e.at), text !== undefined ? (shown ? text : 'Tap to show the deleted text') : more].filter(Boolean).join(' · ');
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
        R.full === false ? h('p', { class: 'help pad' }, 'As a moderator you see removals, bans, deletions and pins.') : null,
        out.length ? out : R.error ? null : empty('Nothing yet', 'Joins, removals, deletions and changes show here from when this device read them.'),
        R.more ? h('div', { class: 'center' }, btn('Show older', () => { limit = Math.min(500, limit + 100); void refresh(); }, { kind: 'ghost' })) : null,
        (R.events ?? []).length ? h('p', { class: 'help pad' }, 'From what this device read. Deleted texts are not kept.') : null);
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
      if (owner && m.role !== 'admin') rows.push(row({ compact: true, title: 'Make admin', sub: agentM(m) ? 'Your own agent only: it can approve and remove' : 'Can invite, approve and remove', onclick: () => closeSheet().then(() => call('role', '/api/groups/role', { member: m.did, role: 'admin' })) }));
      if (admin && m.role !== 'moderator' && m.role !== 'owner' && (owner || m.role !== 'admin')) rows.push(row({ compact: true, title: 'Make moderator', sub: 'Can remove members and delete messages', onclick: () => closeSheet().then(() => call('role', '/api/groups/role', { member: m.did, role: 'moderator' })) }));
      if (admin && (m.role === 'moderator' || (owner && m.role === 'admin'))) rows.push(row({ compact: true, title: 'Make member', sub: `No longer ${m.role === 'admin' ? 'an admin' : 'a moderator'}`, onclick: () => closeSheet().then(() => call('role', '/api/groups/role', { member: m.did, role: 'member' })) }));
      if (owner && m.role === 'admin') rows.push(row({ compact: true, title: `Hand over to ${m.name}`, sub: 'They become the owner; you stay an admin', onclick: () => closeSheet().then(() => handOver(m)) }));
      if (canKick(m)) {
        rows.push(row({ compact: true, title: h('span', { class: 'danger' }, `Remove ${m.name}`), sub: 'They can join again with a link', onclick: async () => { await closeSheet(); if (await ask({ title: `Remove ${m.name} from ${g.name}?`, text: 'They keep what was said before and read nothing new.', yes: `Remove ${m.name}` })) void call('kick', '/api/groups/kick', { member: m.did }); } }));
        rows.push(row({ compact: true, title: h('span', { class: 'danger' }, `Remove and ban ${m.name}`), sub: 'They cannot join again until unbanned', onclick: async () => { await closeSheet(); if (await ask({ title: `Remove and ban ${m.name}?`, text: 'They read nothing new and cannot join again. An admin can unban them.', yes: 'Remove and ban' })) void call('kick', '/api/groups/kick', { member: m.did, bar: true }); } }));
      }
      if (ownMember(m)) rows.unshift(row({ compact: true, start: icon('agent'), title: 'Its page', sub: 'Settings, session, allowance', chev: true, onclick: () => closeSheet().then(() => openAgent(m.did)) }));
      if (!rows.length) return;
      sheet({ title: memberName(m), lead: [memberSub(m), m.contact ? 'Your contact' : null].filter(Boolean).join(' · ') || 'Member', body: [list(rows)] });
    };
    const handOver = async (m) => {
      if (await ask({ title: `Hand ${g.name} over to ${m.name}?`, text: `${m.name} becomes the owner and pays for it at its relay. You stay an admin.`, yes: 'Hand over', danger: false })) void call('handover', '/api/groups/handover', { member: m.did });
    };
    const pickHandOver = () => {
      const admins = g.members.filter((m) => m.role === 'admin');
      sheet({ title: 'Hand over', lead: admins.length ? 'To an admin: they become the owner.' : 'Make someone admin first: only an admin can become the owner.',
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
      h('div', { class: 'pad ident' }, admin ? h('button', { type: 'button', class: 'avbtn', 'aria-label': 'Group picture', title: 'Group picture', onclick: () => pictureSheet(gid, g.name, { group: true }) }, avatar('group', g.name, 'lg', gid))
        : picButton('group', g.name, gid, `Picture for ${g.name}`), h('h3', null, g.name),
        h('p', { class: 'help' }, g.home_own ? 'A group at your relay' : `A group at ${g.home}`), st.about ? h('p', { class: 'about', 'data-about': '' }, st.about) : null),
      homeCards(g, gid),
      admin ? list(row({ compact: true, start: icon('people'), title: 'Add people', sub: 'Your contacts, invited in your chats', chev: true, attrs: { 'data-add': gid }, onclick: () => go('group-new', gid) }),
        row({ compact: true, start: icon('plus'), title: 'Invite link', sub: live.length ? `${live.length} live · ${live[0].code}` : 'Share a link or QR', chev: true, attrs: { 'data-invite': gid }, onclick: () => go('group-link', gid) }),
        row({ compact: true, start: icon('people'), title: 'Requests', sub: g.requests ? `${g.requests} waiting` : 'None waiting', end: g.requests ? h('span', { class: 'count' }, String(g.requests)) : null, chev: true, onclick: () => go('group-requests', gid) })) : null,
      // The event history: the owner and admins (an ended group too), moderators.
      ['owner', 'admin', 'moderator'].includes(g.role) && ['member', 'closed'].includes(g.status) ? list(row({ compact: true, start: icon('clock'), title: 'Event history',
        sub: adminOf(g) ? 'Joins, removals, deletions, changes' : 'Removals, bans, deletions, pins', chev: true, attrs: { 'data-events': gid }, onclick: () => go('group-events', gid) })) : null,
      sec(`Members · ${g.members.length}`), list(members.map(member)),
      admin && g.barred.length ? [sec('Banned'), list(g.barred.map((b) => row({ compact: true, title: b.name ?? 'Someone', sub: wordsLine(b.words), attrs: { 'data-barred': b.did },
        end: hbtn(`unbar:${b.did}`, 'Unban', () => call(`unbar:${b.did}`, '/api/groups/unbar', { member: b.did })) })))] : null,
      g.status === 'member' ? [sec('Settings'), h('div', { class: 'list' },
        toggle('Only admins post', admin ? 'Members read and react' : 'Set by an admin', st.channel === true, (on) => set('channel', on ? 'on' : 'off'), { disabled: !admin }),
        toggle('Approve new links automatically', admin ? 'The default for links made from now on' : 'Set by an admin', st.join === 'open', (on) => set('join', on ? 'open' : 'request'), { disabled: !admin }),
        toggle(`Pause agents after ${n} in a row`, admin ? 'Stops agents talking in circles until a person writes' : 'Set by an admin', brakeOn, (on) => set('brake', on ? n : 'off'), { disabled: !admin }),
        toggle('Agents allowed', owner ? 'Off: no agent can join' : 'Set by the owner', st.agents !== false, (on) => set('agents', on ? 'on' : 'off'), { disabled: !owner }),
        notifRow(g, gid, () => { S.groups = null; }),
        admin ? row({ compact: true, title: 'Rename', sub: g.name, chev: true, onclick: () => renameSheet(`Rename ${g.name}`, g.name, (name) => hpost('/api/groups/rename', { group: gid, name }).then(() => { S.groups = null; })) }) : null,
        admin ? row({ compact: true, title: 'About', sub: st.about ? st.about.split('\n')[0].slice(0, 60) : 'A line or two for members', chev: true, attrs: { 'data-about-edit': '' }, onclick: () => aboutSheet(g, gid) }) : null),
      sec('History for new members'), owner ? radios('History for new members', [['always', 'Always', 'They read what the relay still keeps'], ['request', 'On request', 'An admin sends it when asked'], ['never', 'Never', 'They read from when they join']], st.history ?? 'request', (v) => set('history', v))
        : h('p', { class: 'help pad' }, { always: 'New members read what the relay still keeps.', request: 'New members can ask an admin for earlier messages.', never: 'New members read from when they join.' }[st.history ?? 'request'] ?? ''),
      !admin && st.history === 'request' ? h('div', { class: 'pad' }, hbtn('history', 'Ask for earlier messages', () => call('history', '/api/groups/history', {}, () => toast('Asked: an admin sends them')))) : null] : null,
      g.status === 'member' ? h('div', { class: 'pad stack' },
        owner ? btn('Hand over', pickHandOver) : null,
        owner ? null : hbtn('leave', 'Leave group', async () => { if (await ask({ title: `Leave ${g.name}?`, text: 'You stop getting its messages. A link lets you back in.', yes: 'Leave group', no: 'Stay' })) void call('leave', '/api/groups/leave', {}); }, { kind: 'danger' }),
        owner ? hbtn('end', 'Delete group', async () => { if (await ask({ title: `Delete ${g.name} for everyone?`, text: 'Nobody can write in it any more. Members keep what they read. This cannot be undone.', yes: 'Delete group' })) void call('end', '/api/groups/end', {}); }, { kind: 'danger' }) : null)
        : null];
  }

  /** About (an admin): up to 500 characters, everyone in the group reads it under its name. */
  function aboutSheet(g, gid) {
    const box = h('textarea', { rows: '4', maxlength: '500', 'aria-label': 'About' }), say = h('div');
    box.value = g.settings?.about ?? '';
    const save = async () => {
      try { await hpost('/api/groups/set', { group: gid, key: 'about', value: box.value.trim() }); S.groups = null; await closeSheet(); toast('Saved'); await poll(); } catch (e) { put(say, inlineError(e)); }
    };
    sheet({ title: 'About', lead: 'Everyone in the group reads it. Up to 500 characters.', body: [h('div', { class: 'pad stack' }, box, say, btn('Save', save, { kind: 'pri' }))] });
    box.focus?.();
  }
  // New group, and the same screen as Add people (arg: a gid): a name (new only), then the contacts with a tick
  // each: own agents first (preselected when at most three), people, quiet ones last and unticked; "n of 8".
  // Roles are preset (own agents agent, everyone else a person), the pause at its default: both under the group's info.
  screen('group-new', {}, (addTo) => {
    const adding = typeof addTo === 'string', ticked = new Set(), boxes = new Map();
    const nameIn = input({ maxlength: '40', placeholder: 'Trip to Porto' }), body = h('div'), counter = h('div', { class: 'help center', 'aria-live': 'polite' });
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
        put(codeCard, h('div', { class: 'center stack' }, h('p', { class: inv.short ? 'code' : 'mono' }, shown), h('p', { class: 'help' }, 'Works once, for ', countdown(inv.short_exp ?? inv.exp)),
          h('div', { class: 'btns' }, btn('Share', () => share(pairMessage(shown, inv.short_exp ?? inv.exp)), { kind: 'pri' }), btn('Copy', () => copy(shown)))));
        return;
      }
      put(codeCard, h('p', null, 'Make a group code. Whoever uses it pairs with you and joins the group.'), inlineError(GC.error),
        h('div', { class: 'btns' }, btn(GC.busy ? 'Making…' : inv ? 'Make a new group code' : 'Make a group code', makeGroupCode, { disabled: GC.busy })));
    };
    const goBtn = btn(adding ? 'Add' : 'Create group', null, { kind: 'pri' });
    mount(page({ title: adding ? 'Add people' : 'New group', body: [adding ? null : h('div', { class: 'pad' }, field('Group name', nameIn)), body], foot: [counter, goBtn] }));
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
      const G = await groupsNow(), t = G.tier ?? { members: 8, groups: 3 }, g = adding ? groupBy(addTo) : null;
      if (adding && !g) { put(body, empty('No such group here', 'It may have been left.')); return; }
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
        if (rowsOf.get(c.did)?.key !== key) rowsOf.set(c.did, { key, el: h('label', { class: 'row compact' }, avatar(own ? 'agent' : kindOf(c), c.name, null, c.did), h('span', { class: 'mid' }, h('b', null, c.name), h('small', null, was ? 'in it' : own ? [h('span', { class: 'kind' }, 'Agent'), ' · yours'] : kindOf(c) === 'agent' ? [h('span', { class: 'kind' }, 'Agent'), c.link?.linked_by && contactBy(c.link.linked_by) ? ` · ${contactBy(c.link.linked_by).name}'s` : ''] : c.tier === 'quiet' ? 'quiet' : '')), box) });
        return rowsOf.get(c.did).el;
      };
      const own = all.filter((x) => x.own), others = all.filter((x) => !x.own);
      put(peopleList, others.map(pick)); put(agentList, own.map(pick));
      // A home group (step 8): those ticked are invited over your chats; someone else joins by its link.
      const homeG = adding && isHomeG(g);
      if (adding && !homeG) drawCode();
      put(body, all.length === 0 && !adding ? empty('No contacts yet', 'A group is made of your contacts. Pair with someone first.', btn('Start a chat', openNewChat, { kind: 'pri' })) : null,
        adding && all.length ? sec('From your contacts') : null,
        others.length ? [adding ? null : sec('People'), peopleList] : null, own.length ? [sec('Agents'), agentList] : null,
        adding ? [sec('Someone not in your contacts'), homeG ? list(row({ compact: true, start: icon('plus'), title: 'Invite link', sub: 'Share a link or QR', chev: true, onclick: () => go('group-link', addTo) })) : codeCard] : null);
      const n = have + ticked.size;
      put(counter, noteCard(), h('span', { class: n > t.members ? 'warn' : null }, `${n} of ${t.members}`));
      goBtn.disabled = ticked.size === 0 || n > t.members || (!adding && nameIn.value.trim() === '');
      if (adding) goBtn.textContent = ticked.size === 0 ? 'Add people' : ticked.size === 1 ? 'Add 1 person' : `Add ${ticked.size} people`;
    };
  });

  // ================================================================ AGENTS (ENROL.md): the keeper's workers; enrol one; its page
  const WHERE = { remote: 'on another machine', here: 'on this machine', device: 'a device' };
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
  const PERIODS = [[86400, 'A day', 'today'], [604800, 'A week', 'this week'], [2592000, 'A month (30 days)', 'this month'], [3600, 'An hour', 'this hour']];
  const periodWord = (s) => PERIODS.find(([v]) => v === s)?.[2] ?? `in ${Math.round(s / 3600)} h`;
  const allowanceText = (a) => `${xmr(a.spent)} of ${xmr(a.per_period_max)} XMR ${periodWord(a.period_seconds)}`;
  const asksText = (a) => (a.approval_above === null ? 'Never asks you' : a.approval_above === '0' ? 'Asks you every time' : `Asks you above ${xmr(a.approval_above)} XMR`);
  const meter = (spent, cap) => {
    let pct = 0;
    try { const c = BigInt(cap); pct = c > 0n ? Number((BigInt(spent) * 100n) / c) : 0; } catch {}
    const bar = h('i'); bar.style.width = `${Math.min(100, pct)}%`;
    return h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': String(Math.min(100, pct)), 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar);
  };
  /** Where the limits are when this page cannot set them: said once, plainly (the keeper's state). */
  function keeperAway(K) {
    // Where it runs: the computer this profile is paired to, or how to pair one.
    const where = K?.via?.computer ? h('p', { class: 'help', 'data-keeper-via': '' }, `Its keeper runs on ${K.via.computer}.${K.via.error ? ` ${K.via.error}` : ''}`)
      : K?.via === null ? h('p', { class: 'help', 'data-keeper-via': '' }, 'Pair the computer that runs the keeper: Me → Devices and computers.') : null;
    if (K?.state === 'elsewhere') return h('div', { class: 'card' }, h('p', null, 'Set this on the computer that runs the keeper.'), h('p', { class: 'help' }, 'Allowances and limits live with the keeper (sigelo-spend), not in this app.'), where);
    if (K?.state === 'none') return h('div', { class: 'card' }, h('p', null, 'No keeper on this computer.'), h('p', { class: 'help' }, 'Set allowances on the computer that runs the keeper (sigelo-spend).'));
    if (K?.state === 'unreadable') return h('div', { class: 'card warn' }, h('p', null, 'This page can\'t read the keeper here.'), h('p', { class: 'help' }, K.detail));
    if (K?.state === 'error') return h('div', { class: 'card warn' }, inlineError(K.error));
    return null;
  }
  // An agent's last activity, newest first, from what the page already has: requests waiting, its last message, presence.
  function activityOf(w) {
    const c = w.contact ? contactBy(w.contact) : null, out = [];
    for (const r of requestsOf(w.worker)) out.push({ at: r.iat, title: `Asked to pay ${xmr(r.amount)} XMR`, sub: `${r.purpose || 'no reason given'} · waiting for you`, go: () => go('approve', { keeper: r.keeper, nonce: r.nonce }) });
    // Money sent to its address (the keeper's owner view: its account's transfers in).
    for (const t of (walletOn() ? policyOf(w.worker)?.incoming : null) ?? []) {
      out.push({ at: t.ts, title: `Received ${xmr(t.amount)} XMR`, sub: t.status === 'pool' ? 'Arriving: not in a block yet' : t.status === 'locked' ? 'In its account, locked for about 20 minutes' : 'In its account' });
    }
    if (c?.last) out.push({ at: c.last.at, title: c.last.dir === 'out' ? 'You wrote to it' : 'Messaged you', sub: c.last.text, go: () => go('chat', c.did) });
    const seen = w.online ? null : w.last_seen ?? c?.last_seen ?? null;
    if (seen) out.push({ at: seen, title: 'Last seen online', sub: ago(seen) });
    if (w.at) out.push({ at: w.at, title: 'Enrolled', sub: WHERE[w.placed] ?? w.placed });
    return out.sort((a, b) => b.at - a.at);
  }
  /**
   * What an unfinished enrolment waits for, from its state and this profile's connection (0.1.16: it said
   * "enrolling" for ever while the phone was offline). null: nothing it waits for (expired, failed, done).
   */
  function enrolWaits(en) {
    if (!en || !['code', 'words', 'sending', 'waiting'].includes(en.state)) return null;
    if (offline()) return 'Not connected: the agent cannot reach you';
    // Its key's send failed (needs_send): this page sends it again; one from before a restart: the machine asks again (UI-API.md).
    if (en.needs_send) return 'Sending the key';
    if (en.state === 'waiting') return 'Waiting for the machine to ask again';
    if (en.state === 'sending') return 'Sending its key';
    if (en.state === 'words' && en.words) return en.words_ok === true ? 'Sending its key' : 'Compare the four words';
    return 'Waiting for the agent to answer the code';
  }
  // The same, as a status line: "…" while it goes on, a full stop when offline; "Not finished" when nothing is known.
  const enrolLine = (en) => { const t = enrolWaits(en); return t === null ? 'Not finished' : offline() ? `${t}.` : `${t}…`; };
  function workerRow(w, tap = true) {
    const en = w.enrolling, waiting = w.status === 'pending' && en?.state === 'code' && en.exp > relayNow();
    const off = offline();
    const comparing = w.status === 'pending' && en?.state === 'words' && en.confirm_words && en.words_ok === null && en.words;
    const state = w.status === 'revoked' ? `Revoked ${w.revoked ? day(w.revoked) : ''}`.trim()
      : waiting && !off ? ['Waiting for its code · ', countdown(en.exp), ' left']
        : w.status === 'pending' ? enrolLine(en) : w.online ? 'Online' : w.last_seen ? `Last seen ${ago(w.last_seen)}` : 'Enrolled';
    // A device says what it is; an agent how it works (its model and effort, once its host said them; mockup 06).
    const how = w.placed === 'device' ? `a device${w.rank === 'full' ? ' that holds your identity' : ''}` : agentHow(w.contact ? contactBy(w.contact) : null);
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
    const why = can ? 'Its key comes from my words' : W?.seat === 'elsewhere' ? 'Its key comes from my words: enrol it on the device that signs in as you'
      : 'Its key comes from my words: make or restore your identity from them first';
    sheet({ title: 'Add an agent', body: [list(
      row({ start: icon('agent'), title: 'Enrol one of mine', sub: why, chev: can, cls: can ? '' : 'dim', onclick: can ? () => go('enrol') : undefined, attrs: { 'data-add': 'enrol' } }),
      row({ start: icon('link'), title: 'Add someone\'s agent', sub: 'With a code or a link', chev: true, onclick: () => go('enter-code'), attrs: { 'data-add': 'code' } }))] });
  }
  /** An own agent that is no worker of my keeper (paired as mine, hosted on this machine): online, how it works; its page. */
  function ownAgentRow(c) {
    const how = agentHow(c), live = c.online === true ? 'Online' : c.last_seen ? `Last seen ${ago(c.last_seen)}` : null;
    return row({ start: avatar('agent', c.name, null, c.did), title: c.name, attrs: { 'data-own-agent': c.did }, chev: true, onclick: () => go('agent', c.did),
      sub: [live ? [h('span', { class: `dot sm${c.online ? '' : ' off'}` }), ' ', live] : null, live && how ? ' · ' : null, how || (live ? null : 'Your agent')] });
  }
  // ---- The Agents tab (UX review 6, mockup 06): every agent you talk to. Yours (the keeper's workers and the agents paired as
  // yours; online, the model and the allowance on the row), Friends' agents, Waiting for you; one "Add an agent". The keeper and
  // the 25 words are said only in the empty state, in plain words.
  screen('agents', { tab: 'agents' }, () => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const head = h('div'), lst = h('div'), fab = fabBtn('Add an agent', openAddAgent);
    mount(page({ title: 'Agents', tab: 'agents', body: [head, lst], fab }));
    return async () => {
      put(head, statusCards(), noteCard());
      const [W] = await Promise.all([workersNow(true), keeperNow(), walletNow()]), all = W.workers ?? [], K = keeperHere();
      const live = all.filter((w) => w.status !== 'revoked'), gone = all.filter((w) => w.status === 'revoked');
      // Mine that are no worker here: paired as mine, or hosted on this machine.
      const loose = allContacts().filter((c) => ownAgent(c) && !workerOf(c.did) && c.status !== 'blocked');
      const name = (r) => all.find((w) => w.worker === r.worker)?.name ?? r.agent;
      // Waiting for you: a payment above its limit waiting for Approve or Refuse; an enrolment waiting for its four words.
      const asks = (K?.requests ?? []).map((r) => row({ start: avatar('agent', name(r)), title: `${name(r)} asks to pay ${xmr(r.amount)} XMR`, sub: r.purpose || 'No reason given', subCls: 'warn',
        end: [short(r.iat), h('span', { class: 'count', 'aria-label': 'Waiting for you' }, '1')], attrs: { 'data-request': r.nonce }, onclick: () => go('approve', { keeper: r.keeper, nonce: r.nonce }) }));
      const words = live.filter((w) => w.enrolling?.state === 'words' && w.enrolling.confirm_words && w.enrolling.words_ok === null && w.enrolling.words)
        .map((w) => row({ start: avatar('agent', w.name), title: w.name, sub: 'Compare the four words to finish', subCls: 'warn', chev: true, onclick: () => go('enrol', { id: w.enrolling.id }) }));
      // Friends' agents: the ones a person introduced to you, paired or offered.
      const theirs = allContacts().filter((c) => kindOf(c) === 'person').flatMap((p) => { const A = theirAgents(p); return [
        A.paired.map((a) => row({ start: avatar('agent', a.name, null, a.did), title: a.name, sub: [`${p.name}'s agent`, a.link?.purpose].filter(Boolean).join(' · '), chev: true, attrs: { 'data-their-agent': a.did }, onclick: () => go('chat', a.did) })),
        A.offered.map((x) => row({ start: avatar('agent', x.peer_name ?? 'agent'), title: x.peer_name ?? 'An agent', sub: `${p.name} offers it${x.purpose ? `: ${x.purpose}` : ''}`, end: tbtn('Add', () => go('requests')) }))]; });
      // None of mine yet: the only place that says where an own agent's key comes from (the 25 words, the keeper), plainly.
      const none = live.length === 0 && loose.length === 0;
      const why = W.seat === 'elsewhere' ? 'Another device signs in as you: enrol your agents there.'
        : W.keeper ? 'An agent of yours acts as you: it chats, books and pays from an allowance you set. Its key comes from your 25 words, so only you can make one.'
          : LOCAL ? 'An agent of yours gets its key from your 25 words. Make a new identity, or restore yours from your 25 words, to enrol one from this phone.'
            : 'An agent of yours gets its key from your 25 words: make the keeper once on this computer with sigelo-agent keeper --from-words.';
      put(lst,
        W.error ? h('div', { class: 'card warn' }, h('p', null, W.error.check === 'scope' ? 'This control may not list the agents.' : plain(W.error))) : null,
        sec('Yours'),
        none ? h('div', { 'data-agents-empty': '' }, empty('No agents of yours yet', why))
          : [list(live.map(workerRow), loose.map(ownAgentRow)), h('p', { class: 'pad help flushtop' }, 'Tap one: settings, session, allowance, history.')],
        sec('Friends\' agents'),
        list(theirs) ?? h('p', { class: 'help pad', 'data-their-agents': 'none' }, 'None yet. Once a friend introduces their agent to you, it shows here.'),
        asks.length || words.length ? [sec('Waiting for you'), list(asks, words)] : null,
        // Revoked stays revoked (never trusted again), folded away; Enrol again makes a new code under the same name: a new
        // worker, a new key, as enrolling does.
        gone.length ? h('details', { class: 'more', 'data-revoked': '' }, h('summary', null, `Revoked (${gone.length})`), list(gone.map((w) => {
          const r = workerRow(w, false);
          return h('div', { class: 'row-with' }, r, canEnrol(W) && w.placed !== 'device' ? btn('Enrol again', () => go('enrol', { name: w.name }), { kind: 'ghost' }) : null);
        }))) : null);
    };
  });

  // Enrol an agent (ENROL.md; the mock's four taps): a name and how much to trust it, then one code for the agent,
  // ten minutes, once; then the four words (its key waits for "They match"), then ready.
  // Cancel an enrolment in any state but code (that one has "Cancel this code"): POST /api/agents/cancel (0.1.17: a stale
  // "k (enrolling)" could not be removed). Its key gone already: the agent is revoked, else it leaves the list.
  async function cancelEnrol(en, name) {
    if (await ask({ title: `Cancel enrolling ${name}?`, text: 'The code stops working and nothing more is sent to it. If its key went already, it is revoked.', yes: 'Cancel enrolling', no: 'Keep waiting' })) {
      void act(() => backend.call('POST', '/api/agents/cancel', { id: en.id }), () => { S.workersAt = 0; home('agents'); });
    }
  }
  const TRUST = [['own', 'Works for me', 'Its messages shown in full. For agents you run.'], ['quiet', 'Reads the web', 'Low trust: you read it when you choose.']];
  // How long the code works (a local model can take 2 to 45 minutes to run the command).
  const LIFE = [['600', '10 minutes', 'An agent that answers at once.'], ['3600', '1 hour', 'A slow or busy agent.'], ['86400', '24 hours', 'A local model on a busy machine.']];
  screen('enrol', { secret: true }, (arg) => {
    const E = { id: arg?.id ?? null, first: null, busy: false, error: null, tier: 'own', ttl: 600 };
    const nameIn = input({ autocapitalize: 'none', maxlength: '64', placeholder: 'notes', 'data-keep': '' });
    if (typeof arg?.name === 'string') nameIn.value = arg.name;   // Enrol again (a revoked agent's name): a new code, a new key
    const body = h('div', { class: 'pad stack' }), foot = h('div'), title = h('h1', null, 'Enrol an agent'), say = h('div');
    const trust = radios('Trust', TRUST, 'own', (t) => { E.tier = t; trustLine.textContent = `Trust: ${TRUST.find(([v]) => v === t)[1].toLowerCase()}`; });
    const trustLine = h('summary', null, 'Trust: works for me');
    const life = radios('Code works for', LIFE, '600', (t) => { E.ttl = Number(t); lifeLine.textContent = `Code works for ${LIFE.find(([v]) => v === t)[1]}`; });
    const lifeLine = h('summary', null, 'Code works for 10 minutes');
    const form = h('div', { class: 'stack' }, h('p', { class: 'lead' }, 'Enrolling gives an AI agent its own key under your identity. It then acts as you, within the limits you set.'),
      field('Agent name', nameIn, 'Lowercase letters, digits, - and _.'), h('details', { class: 'more' }, trustLine, trust), h('details', { class: 'more' }, lifeLine, life), say);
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
        title.textContent = 'Enrol an agent';
        put(say, inlineError(E.error));
        put(body, form);
        put(foot, btn(E.busy ? 'Making a code…' : 'Make a code', make, { kind: 'pri', disabled: E.busy }));
        return;
      }
      const W = await workersNow(true), w = W.workers?.find((x) => x.enrolling?.id === E.id), en = w?.enrolling ?? E.first;
      const name = w?.name ?? E.first?.name ?? '', enrolled = w?.status === 'enrolled' || en?.state === 'enrolled';
      put(foot);
      if (!en) { title.textContent = 'Enrol an agent'; put(body, empty('This code is gone', 'It was used or cancelled.', btn('Make a new code', reset, { kind: 'pri' }))); return; }
      if (enrolled) {
        // Its own screen (the mock's enrol-done: Close to Agents), once.
        put(body, h('p', { class: 'lead', role: 'status' }, `${name} is ready.`));
        if (!E.done) { E.done = true; setTimeout(() => void swap('enrolled', { worker: w?.worker ?? E.first?.worker, name, contact: w?.contact ?? null }), 0); }
        return;
      }
      if (en.state === 'code') {
        title.textContent = `Code for ${name}`;
        const cancel = async () => {
          if (await ask({ title: `Cancel the code for ${name}?`, text: 'It stops working at once.', yes: 'Cancel this code', no: 'Keep it' })) void act(() => backend.call('POST', '/api/agents/revoke', { worker: w?.worker ?? E.first?.worker }), () => back());
        };
        const off = offline();
        put(body, off ? h('div', { class: 'card warn' }, h('p', null, `${enrolWaits(en)}.`)) : null,
          h('div', { class: 'center stack' }, qrBox(en.code), h('p', { class: 'code' }, en.code), h('p', { class: 'lead' }, `Waiting for ${name}. Works once, for `, countdown(en.exp), '.'),
          h('div', { class: 'btns' }, btn('Share', () => share(enrolMessage(en.code, en.exp, en.command)), { kind: 'pri' }), btn('Copy', () => copy(en.code))),
          h('p', { class: 'lead' }, `Give it to ${name}: share it, or let it scan the QR.`)),
        h('details', { class: 'more' }, h('summary', null, 'Agent on a computer?'), h('p', { class: 'help' }, 'Run this there:'), h('p', { class: 'mono card' }, en.command), btn('Copy the command', () => copy(en.command))),
        h('p', { class: 'help center' }, 'This screen moves on by itself once the agent uses the code.'), btn('Cancel this code', cancel, { kind: 'danger' }));
        return;
      }
      if (en.state === 'expired') { title.textContent = 'Code expired'; put(body, empty('This code has run out', 'Codes work for 10 minutes, once. Make a new one.', btn('Make a new code', reset, { kind: 'pri' }))); return; }
      if (en.state === 'failed') { title.textContent = 'Not enrolled'; put(body, empty('Not enrolled', plain({ message: en.detail ?? en.check }), btn('Try again', reset, { kind: 'pri' }))); return; }
      if (en.state === 'words' && en.confirm_words && en.words_ok === null) {
        // One screen, nothing else on it (0.1.16: the step was easy to miss): the pairing's four words large, They match / They differ.
        title.textContent = `Same words on ${name}?`;
        if (!en.words) { put(body, h('p', { class: 'lead' }, 'The agent entered the code. Waiting for its four words…'), btn('Cancel enrolling', () => cancelEnrol(en, name), { kind: 'danger' })); return; }
        const no = async () => {
          if (await ask({ title: `Drop the code for ${name}?`, text: 'Different words mean someone else may have used it. Its key is not sent.', yes: 'They differ: drop it', no: 'Back' })) {
            void act(() => backend.call('POST', '/api/agents/enrol-words', { id: en.id, match: false }));
          }
        };
        put(body, h('div', { class: 'hero center' }, fourWords(en.words, true)));
        put(foot, btn('They match', () => act(() => backend.call('POST', '/api/agents/enrol-words', { id: en.id, match: true })), { kind: 'pri' }), btn('They differ', no));
        return;
      }
      title.textContent = `Enrolling ${name}`;
      // What it waits for, said (enrolWaits): offline, the agent cannot reach this profile, and the meter stops.
      const waits = enrolWaits(en) ?? 'Waiting for the agent to answer the code', off = offline();
      put(body, h('div', { class: 'hero center stack' }, h('p', { class: `lead${off ? ' warn' : ''}`, role: 'status' }, en.state === 'sending' && !off && !en.needs_send ? 'Sending its key, end to end, once…' : `${waits}${off ? '.' : '…'}`),
        off ? null : h('div', { class: 'meter busy' }, h('i')), en.words ? h('details', { class: 'more', ...(en.state === 'words' && { open: true }) }, h('summary', null, 'The pairing\'s four words'), fourWords(en.words)) : null,
        // Why the machine's request waits, as the machine is told (enrol.mjs status): the same check and words.
        en.check ? h('div', { class: 'card warn', 'data-enrol-check': en.check }, h('p', null, en.detail ?? en.check)) : null),
        btn('Cancel enrolling', () => cancelEnrol(en, name), { kind: 'danger' }));
    };
  });

  // An agent's page: how it is, its allowance (Wallet on), what it did last, its messages, about it; rename; revoke.
  // Enrolled (the mock's enrol-done): Close to Agents; no first chat started for it, Done is the way on.
  screen('enrolled', {}, (arg) => {
    const foot = h('div'), name = arg?.name ?? 'Your agent';
    mount(page({ close: true, onBack: () => home('agents'), who: h('h1', { class: 'sr' }, `${name} is ready`), body: [h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('check')),
      h('h2', { class: 'big' }, `${name} is ready`), h('p', { class: 'lead' }, 'It acts as you, within the limits you set. Revoke it any time.'))], foot: [foot] }));
    return async () => {
      const c = arg?.contact ?? (await workersNow()).workers?.find((x) => x.worker === arg?.worker)?.contact ?? null;
      put(foot, btn('Done', () => home('agents'), { kind: 'pri' }), c ? btn(`Message ${name}`, () => swap('chat', c), { kind: 'ghost' }) : null);
    };
  });
  /** An agent's address (i, 0): QR, the address, Copy; what its account holds. None yet: why. */
  function agentAddress(a, w) {
    if (!a.address) return h('div', { class: 'card', 'data-agent-address': '' }, h('p', null, `${w.name}'s address shows once its keeper answers.`),
      h('p', { class: 'help' }, 'The keeper gives it to you as its owner: save its limits here once, with the keeper running.'));
    return h('div', { class: 'card stack', 'data-agent-address': a.address }, qrBox(`monero:${a.address}`), h('p', { class: 'mono' }, a.address),
      a.balance !== undefined ? h('p', null, h('b', null, `${xmr(a.balance)} XMR`), ` in its account · ${xmr(a.remaining)} left ${periodWord(a.period_seconds)}`) : null,
      h('div', { class: 'btns' }, btn('Copy', () => copy(a.address))),
      h('p', { class: 'help' }, 'Send Monero here from any wallet: it is this agent\'s to spend within its limits.'));
  }
  /** Pause at once (braking is never asked); Resume with one confirmation tap. Signed by you where the keeper takes it. */
  async function setPaused(a, w, on) {
    if (!on && !(await ask({ title: `Resume ${w.name}?`, text: `It can pay again, within its limits. You sign this with your key.`, yes: `Resume ${w.name}`, danger: false }))) return;
    await act(() => backend.call('POST', '/api/keeper/agent', { keeper: a.keeper, agent: a.name, paused: on }), async () => { toast(on ? `${w.name} paused` : `${w.name} resumed`); S.keeperAt = 0; await keeperNow(true); });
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
  const agentName = (w, c = w?.contact ? contactBy(w.contact) : null) => c?.name ?? w?.name ?? 'Agent';
  const WORKER_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  // Not a secret screen (UX review C): a screenshot of its settings is how people ask for help; the sheets on it that show a
  // secret (the login's code) and the code it leads to (Show the code: Enrol) keep screenshots out themselves.
  screen('agent', {}, (arg) => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const body = h('div'), title = h('h1', null, 'Agent'), acts = h('span'), WT = { since: Date.now(), said: null };
    mount(page({ who: title, actions: [acts], body: [body] }));
    // Their files (the accept rule, TRANSFER.md), as in Chat settings.
    let auto = null, autoFor = null;
    const loadAuto = async (did) => { const [L, st] = await Promise.all([transfersNow(), transferSettingsNow()]); if (L && st) { auto = { mb: L.auto?.[did] ?? null, def: st.auto_mb ?? 25 }; void refresh(); } };
    return async () => {
      const [W] = await Promise.all([workersNow(true), keeperNow(), walletNow()]), { w, c } = agentOf(arg, W);
      if (!w && !c) { title.textContent = 'Agent'; put(acts); put(body, empty('No such agent', 'Its code ran out or was cancelled.')); return; }
      // Not an agent of mine (a friend's): its chat settings.
      if (!w && !ownAgent(c)) { void swap('chat-info', c.did); return; }
      const name = agentName(w, c), i = w?.worker ?? null, gone = w?.status === 'revoked';
      if (c && S.snap?.transfers && autoFor !== c.did) { autoFor = c.did; void loadAuto(c.did); }
      title.textContent = safeText(name);
      put(acts, c ? tbtn('Message', () => go('chat', c.did)) : null);
      const revoke = async () => {
        const code = w.status === 'pending' && w.enrolling?.state === 'code';
        const yes = await ask(code ? { title: `Cancel the code for ${name}?`, text: 'It stops working at once.', yes: 'Cancel this code', no: 'Keep it' }
          : { title: `Revoke ${name}?`, text: `It can no longer message as you or spend.${w.attested_until ? ` Places that already checked it still see it as yours until ${day(w.attested_until)}.` : ''}`, yes: `Revoke ${name}`, no: `Keep ${name}` });
        if (yes) void act(() => backend.call('POST', '/api/agents/revoke', { worker: i }), (r) => { S.workersAt = 0; if (r.cancelled) home('agents'); });
      };
      const block = async () => {
        if (await ask({ title: `Block ${name}?`, text: 'This is permanent: it can never pair with you again.', yes: `Block ${name}`, no: `Keep ${name}` })) void act(() => backend.call('POST', '/api/forget', { contact: c.did }), () => home());
      };
      const where = LOCAL || SHELL ? 'phone' : 'computer';
      const clear = async () => {
        if (await ask({ title: 'Clear this chat?', text: `Every message with ${name} kept on this ${where} is deleted. ${name} stays a contact.`, yes: 'Clear this chat', no: 'Keep the messages' })) void act(() => backend.call('POST', '/api/history/clear', { contact: c.did }), () => toast('Chat cleared.'));
      };
      const del = async () => {
        if (await ask({ title: `Delete this chat on this ${where}?`, text: 'It keeps its own. You can start a new one any time.', yes: 'Delete this chat', no: 'Keep it' })) {
          void act(() => backend.call('POST', '/api/history/clear', { contact: c.did }), () => { prefs.set(deletedKey(c.did), String(c.last?.at ?? 0)); prefs.set(draftKey(`c:${c.did}`), null); toast('Chat deleted.'); home(); });
        }
      };
      // One rename for every view: the worker too when the name fits the keeper's rule (its contact follows), else the contact.
      const rename = () => renameSheet(`Rename ${name}`, name, async (nm) => {
        if (w && !gone && (!c || WORKER_NAME.test(nm))) { await backend.call('POST', '/api/agents/rename', { worker: i, name: nm }); S.workersAt = 0; } else await backend.call('POST', '/api/rename', { contact: c.did, name: nm });
      }, w && !c ? 'Lowercase letters, digits, - and _.' : null);
      // The head: its picture, its name, online and how it works (its model and effort, once its host said them).
      const online = c?.online ?? w?.online, seenAt = c?.last_seen ?? w?.last_seen;
      const live = gone ? h('span', { class: 'warn' }, 'Revoked') : w?.status === 'pending' ? enrolLine(w.enrolling)
        : online ? h('span', { class: 'ok' }, '● Online') : seenAt ? `Last seen ${ago(seenAt)}` : w ? 'Enrolled' : null;
      const how = agentHow(c);
      const line = [live, how || null, w ? WHERE[w.placed] ?? w.placed : null].filter(Boolean).flatMap((x, k) => (k ? [' · ', x] : [x]));
      // Its settings and session: an own agent with a contact, not a device, not on a phone controlling a computer's page.
      const settable = c && !gone && w?.status !== 'pending' && w?.placed !== 'device' && !remoteHere();
      // The address and the allowance (Wallet on; apps/keeper/README.md "The Owner"): its account's (i, 0), to fund it from any
      // wallet; its limits, Pause and Resume. Wallet off: one card to turn it on. Else where the keeper is.
      let address = null, allowance = null;
      if (w?.status === 'enrolled' && !walletOn()) {
        allowance = [sec('Allowance'), h('div', { class: 'card', 'data-wallet-off': '' }, h('p', null, `Turn on Wallet to see ${name}'s address and set its allowance.`),
          h('div', { class: 'btns' }, btn('Turn on Wallet', () => go('set-wallet'), { kind: 'pri' })))];
      } else if (w?.status === 'enrolled') {
        const a = policyOf(i), K = S.keeper, sw = syncWords();
        address = a ? [sec('Address'), agentAddress(a, w)] : null;
        allowance = [sec('Allowance'), a ? h('div', { class: `card${a.paused ? ' warn' : ''}`, 'data-allowance-card': '' },
          a.paused ? h('p', { 'data-paused': '' }, h('b', null, 'Paused'), `: ${name} can't pay anyone. Its limits stay as they were.`) : null,
          h('p', null, h('b', null, `${xmr(a.spent)} of ${xmr(a.per_period_max)} XMR`), ` ${periodWord(a.period_seconds)}`), meter(a.spent, a.per_period_max),
          h('p', { class: 'help' }, `${asksText(a)} · up to ${xmr(a.per_tx_max)} XMR a payment · pays ${a.allow.length === 0 ? 'no one yet' : a.allow.length === 1 ? '1 payee' : `${a.allow.length} payees`}`),
          sw ? h('p', { class: `help${synced() ? '' : ' stale'}`, 'data-sync': walletReady()?.sync?.state }, sw) : null,
          h('div', { class: 'btns' }, h('button', { type: 'button', class: 'btn pri', 'data-allowance': '', onclick: () => go('agent-allowance', i) }, 'Change limits'),
            btn(a.paused ? 'Resume' : 'Pause', () => setPaused(a, w, !a.paused))))
          : keeperHere() ? h('div', { class: 'card' }, h('p', null, `${name} has no allowance in this computer's keeper.`), h('p', { class: 'help' }, 'Give it one there with sigelo-spend: an agent entry with its own account and token.'))
            : keeperAway(K)];
      }
      const acts_ = w ? activityOf(w).slice(0, 5) : [];
      const autoBox = () => {
        if (!auto || !c) return null;
        const opts = [['', `Default (${auto.def ? `up to ${auto.def} MB` : 'always ask'})`], ['0', 'Always ask'], ...[10, 25, 100, 500, 2000].map((n) => [String(n), `Up to ${n} MB`])];
        if (auto.mb !== null && !opts.some(([v]) => v === String(auto.mb))) opts.push([String(auto.mb), `Up to ${auto.mb} MB`]);
        const el = select('Its files without asking', opts, auto.mb === null ? '' : String(auto.mb));
        el.addEventListener('change', () => act(() => backend.call('POST', '/api/transfers/auto', { contact: c.did, mb: el.value === '' ? null : Number(el.value) }), () => loadAuto(c.did)));
        return h('div', { class: 'pad stack' }, field('Its files without asking', el, 'Larger ones are asked first.'));
      };
      put(body, noteCard(),
        h('div', { class: 'pad' }, h('div', { class: 'row' }, c ? picButton('agent', name, c.did, `Picture for ${name}`) : avatar('agent', name, 'lg'), h('span', { class: 'mid' }, h('h3', null, name), h('p', { class: 'lead', 'data-agent-line': '' }, line)))),
        w?.status === 'pending' && w.enrolling ? h('div', { class: 'card' }, h('p', null, 'It has not used its code yet.'), h('div', { class: 'btns' }, btn('Show the code', () => go('enrol', { id: w.enrolling.id }), { kind: 'pri' }))) : null,
        settable ? hostSettings(c, WT) : null,
        address, allowance,
        !gone && acts_.length ? [sec('Last activity'), list(acts_.map((x) => row({ compact: true, title: x.title, sub: x.sub, end: when(x.at), onclick: x.go })))] : null,
        c && !gone ? [sec('Its messages and alerts'),
          radios('Its messages', c.tier === 'friend' ? [...TRUST, ['friend', 'Just a count', 'A notice, read when you open the chat']] : TRUST, c.tier, (t) => act(() => backend.call('POST', '/api/tier', { contact: c.did, tier: t }))),
          h('div', { class: 'list' }, notifRow(c, c.did), toggle('Sees when I\'m online', c.presence === 'own' ? 'Your own agents always see it.' : null, c.presence !== 'deny',
            (allow) => act(() => backend.call('POST', '/api/presence', { contact: c.did, allow })), { disabled: c.presence === 'own' }))] : null,
        sec('About'),
        h('div', { class: 'list' },
          w ? h('div', { class: 'kv' }, h('span', null, 'Enrolled'), h('span', null, [day(w.at), w.attested_until && !gone ? ` · vouched for until ${day(w.attested_until)}${w.placed === 'here' ? ', renews itself' : ''}` : ''].join(''))) : null,
          // Its original DID's words (0.1.16: read as the pairing's): named apart, one line of help.
          w?.words ? h('div', { class: 'kv' }, h('span', null, 'Identity words'), h('span', null, wordsLine(w.words))) : null,
          w?.words ? h('p', { class: 'help pad' }, 'The agent\'s own identity, not the pairing.') : null,
          gone ? h('div', { class: 'kv' }, h('span', null, 'Revoked'), h('span', null, day(w.revoked))) : null,
          gone ? null : row({ compact: true, title: 'Rename', sub: name, chev: true, onclick: rename })),
        c && !gone ? h('details', { class: 'more', 'data-agent-more': '' }, h('summary', null, 'More'),
          c.words && !c.words_checked && !c.local ? h('div', { class: 'pad' }, btn('Compare four words', () => go('compare', c.did), { auto: true })) : null,
          list(row({ compact: true, start: icon('link'), title: 'Introduce to someone', chev: true, onclick: () => go('introduce', c.did) }),
            row({ compact: true, title: 'Clear this chat', onclick: clear }),
            row({ compact: true, title: 'Delete this chat', sub: `On this ${where} only: ${name} stays a contact`, onclick: del })),
          autoBox()) : null,
        gone ? null : w?.placed === 'device' ? h('p', { class: 'help pad' }, 'A device: revoke it under Devices on the computer that added it.')
          : w ? h('div', { class: 'pad' }, w.status === 'pending' && w.enrolling && w.enrolling.state !== 'code' ? btn('Cancel enrolling', () => cancelEnrol(w.enrolling, name), { kind: 'danger' })
            : btn(w.enrolling?.state === 'code' ? 'Cancel this code' : `Revoke ${name}`, revoke, { kind: 'danger' }), w.enrolling?.state === 'code' ? null : h('p', { class: 'help center' }, 'It can no longer act or spend as you.'))
            : h('div', { class: 'pad' }, btn(`Block ${name}…`, block, { kind: 'danger' })));
    };
  });

  // An agent's allowance and limits (the four common ones first, then Advanced), set at the keeper
  // (POST /api/keeper/agent): a change signed by you where the keeper takes it, else its policy file. Validation on leaving a
  // field and on Save, the message under the field; Save is never disabled; Save asks one confirmation tap.
  screen('agent-allowance', {}, (i) => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const body = h('div'), foot = h('div'), title = h('h1', null, 'Allowance'), say = h('div');
    mount(page({ who: title, body: [body], foot: [foot] }));
    const F = { built: null, rules: null, saved: null, busy: false };
    const amount = (label, help, opt) => {
      const el = input({ inputmode: 'decimal', autocomplete: 'off' }), err = h('p', { class: 'err', role: 'alert', hidden: true });
      const check = () => { const v = el.value.trim(), okv = (opt && v === '') || atomicOf(v) !== null; err.hidden = okv; err.textContent = okv ? '' : 'Enter an amount in XMR, like 0.25'; el.setAttribute('aria-invalid', okv ? 'false' : 'true'); return okv; };
      el.addEventListener('blur', check);
      el.addEventListener('input', () => { if (!err.hidden) { err.hidden = true; el.setAttribute('aria-invalid', 'false'); } });
      return { el, check, node: h('div', null, field(label, el, help), err) };
    };
    const whole = (label, help, min, max) => {
      const el = input({ inputmode: 'numeric', autocomplete: 'off' }), err = h('p', { class: 'err', role: 'alert', hidden: true });
      const check = () => { const n = Number(el.value.trim()), okv = /^\d+$/.test(el.value.trim()) && n >= min && n <= max; err.hidden = okv; err.textContent = okv ? '' : `Enter a whole number from ${min} to ${max}`; return okv; };
      el.addEventListener('blur', check);
      el.addEventListener('input', () => { err.hidden = true; });
      return { el, check, node: h('div', null, field(label, el, help), err) };
    };
    function build(a, k, w) {
      const perTx = amount('Per payment', 'XMR. The most one payment may be.');
      const perPeriod = amount('Per period', `XMR. Left ${periodWord(a.period_seconds)}: ${xmr(a.remaining)}.`);
      const period = select('Period', PERIODS.map(([v, t]) => [String(v), t]), String(a.period_seconds));
      if (![...PERIODS.map(([v]) => String(v))].includes(String(a.period_seconds))) period.append(h('option', { value: String(a.period_seconds) }, `${Math.round(a.period_seconds / 3600)} hours`));
      period.value = String(a.period_seconds);
      const asks = amount('Ask me before paying more than', 'XMR per payment. You answer in its chat. Empty: it never asks; 0: every time.', true);
      const rate = whole('Payments per minute', 'Asking counts too.', 1, 600), dele = whole('Agents it may add under itself', '0: none.', 0, 1000);
      perTx.el.value = xmr(a.per_tx_max); perPeriod.el.value = xmr(a.per_period_max); asks.el.value = a.approval_above === null ? '' : xmr(a.approval_above);
      rate.el.value = String(a.rate_per_minute); dele.el.value = String(a.max_delegates);
      const rulesBox = h('div'), apprBox = h('div');
      F.rules = a.allow.map((r) => ({ ...r }));
      F.built = { perTx, perPeriod, period, asks, rate, dele, rulesBox, apprBox, nodes: [
        perTx.node, perPeriod.node, field('Each', period),
        h('div', null, h('p', { class: 'sec flush' }, 'Who it may pay'), rulesBox),
        asks.node,
        h('details', { class: 'more' }, h('summary', null, 'Advanced'), h('div', { class: 'stack' }, rate.node, dele.node, h('div', null, h('p', { class: 'sec flush' }, 'Approvers'), apprBox))),
        h('p', { class: 'help' }, `Paid from your agents' allowance money on the keeper, not your wallet. Top it up from Wallet. ${RECOVERY}`)] };
      void w; void k;
    }
    const ruleTitle = (r) => {
      if (r.kind === 'addr') return [r.label ?? 'An address', h('small', { class: 'mono' }, ` ${r.addr.slice(0, 6)}…${r.addr.slice(-6)}`)];
      const who = (d) => (d === S.me?.original || d === S.snap?.me?.did ? 'you' : contactBy(d)?.name ?? `${d.slice(0, 16)}…`);
      return r.did ? `${who(r.did)}, vouched for by ${who(r.issuer)}` : `Anyone vouched for by ${who(r.issuer)}${r.ctx ? ` (${r.ctx})` : ''}`;
    };
    // Who it may pay: a contact and their address, typed, or one the keeper has seen (paid, asked to pay, invoiced: spend.log).
    const addRule = (k) => {
      const people = allContacts().filter((c) => !c.local);
      const addr = input({ autocapitalize: 'none', spellcheck: 'false', placeholder: 'Paste their address', class: 'mono' }), err = h('div');
      const seen = (k?.seen ?? []).filter((x) => !F.rules.some((r) => r.kind === 'addr' && r.addr === x.addr));
      let pick = null, from = null;
      const pickRows = h('div'), seenRows = h('div');
      const draw = () => {
        put(pickRows, list(people.map((c) => row({ compact: true, start: avatar(kindOf(c), c.name, null, c.did), title: c.name, end: pick === c ? icon('check') : null, attrs: { 'aria-pressed': pick === c ? 'true' : 'false' }, onclick: () => { pick = c; draw(); } }))));
        put(seenRows, list(seen.map((x) => row({ compact: true, title: h('span', { class: 'mono' }, `${x.addr.slice(0, 6)}…${x.addr.slice(-6)}`), attrs: { 'data-seen': x.addr, 'aria-pressed': from === x ? 'true' : 'false' },
          sub: [x.paid ? 'Paid' : x.invoice ? 'Invoiced' : 'Asked', x.agent ? ` by ${x.agent}` : '', x.purpose ? ` · ${x.purpose}` : '', x.last ? ` · ${short(x.last)}` : ''].join(''),
          end: from === x ? icon('check') : null, onclick: () => { from = x; addr.value = x.addr; const c = x.did ? contactBy(x.did) ?? allContacts().find((y) => y.current_did === x.did) : null; if (c) pick = c; draw(); } }))));
      };
      draw();
      const add = async () => {
        const v = addr.value.trim();
        if (!/^[1-9A-HJ-NP-Za-km-z]{90,110}$/.test(v)) { put(err, inlineError({ message: 'Paste their whole Monero address, or choose one the keeper has seen.' })); return; }
        if (!pick && !(from && from.addr === v)) { put(err, inlineError({ message: 'Choose who it may pay.' })); return; }
        const name = pick?.name ?? (from?.purpose || 'payee');
        const label = String(name).normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+|-+$/g, '').slice(0, 64) || 'payee';
        F.rules = [...F.rules.filter((r) => r.label !== label), { kind: 'addr', addr: v, label }];
        await closeSheet(); await refresh();
      };
      sheet({ title: 'Who it may pay', lead: 'A contact and their Monero address. The keeper pays only addresses on this list.', body: [h('div', { class: 'pad stack' },
        people.length ? pickRows : h('p', { class: 'help' }, 'No contacts yet: pair with them first.'), field('Their Monero address', addr, 'Ask them for it. Standard addresses and subaddresses work.'),
        seen.length ? [h('p', { class: 'sec flush' }, 'Seen by the keeper'), seenRows] : null, err, btn('Add', add, { kind: 'pri' }))] });
    };
    const save = async (a, k) => {
      const B = F.built, okAll = [B.perTx, B.perPeriod, B.asks, B.rate, B.dele].map((x) => x.check()).every(Boolean);
      if (!okAll) { put(say, inlineError({ message: 'Fix the fields marked above, then save.' })); return; }
      const next = { per_tx_max: atomicOf(B.perTx.el.value), per_period_max: atomicOf(B.perPeriod.el.value), period_seconds: Number(B.period.value),
        approval_above: B.asks.el.value.trim() === '' ? null : atomicOf(B.asks.el.value), rate_per_minute: Number(B.rate.el.value), max_delegates: Number(B.dele.el.value),
        allow: F.rules.map(({ kind, ...r }) => Object.fromEntries(Object.entries(kind === 'addr' ? { addr: r.addr, label: r.label ?? undefined } : { did: r.did ?? undefined, issuer: r.issuer, ctx: r.ctx ?? undefined }).filter(([, v]) => v !== undefined && v !== null))) };
      const yes = await ask({ title: `Save ${a.name}'s limits?`, text: `Up to ${xmr(next.per_tx_max)} XMR a payment, ${xmr(next.per_period_max)} XMR ${periodWord(next.period_seconds)}; ${next.approval_above === null ? 'never asks you' : `asks you above ${xmr(next.approval_above)} XMR`}; pays ${next.allow.length === 1 ? '1 payee' : `${next.allow.length} payees`}.`,
        yes: 'Save limits', danger: false });
      if (!yes) return;
      F.busy = true; put(say); await refresh();
      try { F.saved = await backend.call('POST', '/api/keeper/agent', { keeper: k.id, agent: a.name, ...next }); toast('Saved'); } catch (e) { put(say, inlineError(e)); }
      F.busy = false; S.keeperAt = 0; await keeperNow(true); await refresh();
    };
    return async () => {
      const [W] = await Promise.all([workersNow(), keeperNow()]), w = W.workers?.find((x) => x.worker === i);
      title.textContent = w ? `${w.name}'s allowance` : 'Allowance';
      const a = policyOf(i), k = a ? keeperById(a.keeper) : null;
      if (!w || !a || !k) { put(foot); put(body, h('div', { class: 'pad stack' }, keeperAway(S.keeper) ?? empty('No allowance here', w ? `${w.name} has no allowance in this computer's keeper.` : 'This agent is not here.'))); return; }
      if (!F.built) build(a, k, w);
      const B = F.built, meApprover = k.me_approver;
      put(B.rulesBox, list(F.rules.map((r, n) => row({ compact: true, title: ruleTitle(r), end: tbtn('Remove', () => { F.rules = F.rules.filter((_, j) => j !== n); void refresh(); }) }))),
        F.rules.length ? null : h('p', { class: 'help pad0' }, 'Nobody yet: it can pay no one.'), btn('Add someone', () => addRule(k), { ic: 'plus' }));
      put(B.apprBox, h('div', { class: 'list' }, toggle('I approve its payments', 'For every agent of this keeper. You answer under Agents → Needs you.', meApprover,
        (on) => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, me: on }), async (r) => { F.saved = r; S.keeperAt = 0; await keeperNow(true); }))),
      k.approvers.filter((d) => d !== S.snap?.me?.did).length ? list(k.approvers.filter((d) => d !== S.snap?.me?.did).map((d) => row({ compact: true, title: contactBy(d)?.name ?? `${d.slice(0, 20)}…`, sub: 'Another approver' }))) : null);
      const warnAsk = a.approval_above !== null && !meApprover ? h('p', { class: 'help warn' }, 'You aren\'t an approver yet: turn on "I approve its payments" under Advanced.') : null;
      // The keeper re-reads its policy on its next request (0.1.15); one installed before that reads it at its next start:
      // only then the Restart (live false), or both said when the page can't tell (live null: a keeper run by hand).
      const r = F.saved?.restart, live = F.saved?.live;
      put(body, h('div', { class: 'pad stack' }, noteCard(), B.nodes, warnAsk,
        a.paused ? h('div', { class: 'card warn', 'data-paused': '' }, h('p', null, h('b', null, 'Paused'), `: ${w.name} can't pay anyone.`), h('div', { class: 'btns' }, btn('Resume', () => setPaused(a, w, false)))) : null,
        F.saved ? h('div', { class: 'card soft', 'data-saved': '' }, h('p', null, h('b', null, 'Saved.'),
          F.saved.signed === true ? ' Signed by you; the keeper checked it and uses it from its next payment.' : live === true ? ' The keeper uses it from its next payment.' : live === false ? ' This keeper is from before 0.1.15: it uses it after a restart.' : ' A keeper from 0.1.15 uses it from its next payment; an older one after a restart.'),
          live === true ? null : r?.can ? h('div', { class: 'btns' }, btn('Restart the keeper', () => act(() => backend.call('POST', '/api/keeper/restart', { keeper: k.id }), () => { F.saved = null; toast('Keeper restarted'); }), { kind: live === false ? 'pri' : '' }))
            : h('p', { class: 'help mono' }, r?.command ?? '')) : null, say));
      put(foot, btn(F.busy ? 'Saving…' : 'Save', () => save(a, k), { kind: 'pri' }));
    };
  });

  // A payment request (task 4: the request, then Approve: 2 taps; the push lands here in pass 6): amount, who, why;
  // Approve signs it with your key and hands it to the keeper (POST /api/keeper/approve); Refuse keeps it unpaid.
  screen('approve', {}, (arg) => {
    S.keeperAt = 0;   // a screen opened reads the keeper afresh
    const body = h('div'), foot = h('div');
    mount(page({ title: 'Payment request', body: [body], foot: [foot] }));
    let done = null;
    return async () => {
      const [W] = await Promise.all([workersNow(), keeperNow()]);
      const k = keeperById(arg?.keeper), r = (keeperHere()?.requests ?? []).find((x) => x.keeper === arg?.keeper && x.nonce === arg?.nonce);
      if (done) {
        put(foot, btn('Done', () => back(), { kind: 'pri' }));
        put(body, h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon(done.ok ? 'check' : 'x')), h('h2', { class: 'big' }, done.title), h('p', { class: 'lead' }, done.text)));
        return;
      }
      if (!r || !k) { put(foot); put(body, h('div', { class: 'pad' }, keeperAway(S.keeper) ?? empty('Not waiting any more', 'This request was answered, paid or ran out.'))); return; }
      const w = W.workers?.find((x) => x.worker === r.worker), name = w?.name ?? r.agent, a = policyOf(r.worker);
      const rule = a?.allow.find((x) => x.kind === 'addr' && x.addr === r.to);
      const kv = (x, v) => h('div', { class: 'kv' }, h('span', null, x), h('span', null, v));
      const approve = () => act(() => backend.call('POST', '/api/keeper/approve', { keeper: k.id, nonce: r.nonce }), () => {
        done = { ok: true, title: 'Approved', text: `${name} pays it the next time it asks. Nothing else can use this approval.` }; S.keeperAt = 0;
      });
      // Refuse (pass 4): why, optional; the keeper keeps the no (its signed refused line: the agent's same pay is refused) and the
      // agent is told in its chat, "Payment refused: <why>".
      const why = input({ maxlength: '200', placeholder: 'Optional' });
      const refuse_ = async () => {
        if (!(await ask({ title: `Refuse ${xmr(r.amount)} XMR?`, text: `${name} is told in its chat, with your reason. It can ask again after ${hhmm(r.exp)}.`, yes: 'Refuse', no: 'Back', danger: false,
          extra: [field(`Why (${name} reads it)`, why)] }))) return;
        void act(() => backend.call('POST', '/api/keeper/refuse', { keeper: k.id, nonce: r.nonce, ...(why.value.trim() && { reason: why.value.trim() }) }), (x) => {
          const told = x?.told ? ` ${name} was told in its chat.` : '';
          done = { ok: false, title: 'Refused', text: x?.logged ? `Not paid. The keeper refuses this payment until ${hhmm(r.exp)}.${told}` : `Not paid. ${name}'s request ends at ${hhmm(r.exp)}.${told}` }; S.keeperAt = 0;
        });
      };
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, avatar('agent', name, 'lg'), h('p', { class: 'lead' }, `${name} asks to pay`), h('h2', { class: 'big' }, `${xmr(r.amount)} XMR`)),
        h('div', { class: 'list' }, kv('To', rule?.label ?? `${r.to.slice(0, 8)}…${r.to.slice(-8)}`), kv('For', r.purpose || 'No reason given'), kv('Asked', when(r.iat)), kv('Ends', hhmm(r.exp)),
          a ? kv('Its limit', `${asksText(a)}`) : null),
        k.me_approver ? null : h('div', { class: 'card warn' }, h('p', null, 'You aren\'t one of this keeper\'s approvers.'), h('p', { class: 'help' }, 'Add yourself, restart the keeper, then approve.'),
          h('div', { class: 'btns' }, btn('Make me an approver', () => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, me: true }), () => { S.keeperAt = 0; toast('Saved. Restart the keeper, then approve.'); })))));
      put(foot, btn('Approve', approve, { kind: 'pri' }), btn('Refuse', refuse_));
    };
  });

  // ================================================================ WALLET (opt-in per profile; Settings → Wallet; UI-API.md "Wallet")
  // Which wallet: the computer's page shows this computer's wallet-rpc (a keeper's, or one set by hand: sigelo-agent-wallet.ts);
  // the phone connected to a computer shows the computer's (the same routes over the control); the phone on its own has no
  // wallet (where: "none") and says so. Sync: reading GET /api/wallet is the sync, started when the tab or a balance
  // is shown; its state said plainly; a balance out of sync greyed "as of"; Send only once synced.
  const RECOVERY = 'Your 25 words restore the vault and every keeper wallet; keeper settings are re-entered.';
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
    try { s = new Intl.NumberFormat(undefined, { style: 'currency', currency: p.currency }).format(v); } catch { s = `${v.toFixed(2)} ${p.currency}`; }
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
    const t = s.behind_s ?? 0;
    return t >= 2 * 86400 ? `${Math.round(t / 86400)} days behind` : t >= 5400 ? `${Math.round(t / 3600)} hours behind` : `${Math.max(1, Math.round(t / 60))} min behind`;
  };
  const syncedAgo = (t) => { const s = Math.max(0, Math.round(relayNow() - t)); return s < 60 ? 'Synced just now' : s < 3600 ? `Synced ${Math.floor(s / 60)} min ago` : s < 86400 ? `Synced ${Math.floor(s / 3600)} h ago` : `Synced ${day(t)}`; };
  /** The sync state in words, one line (the allowance lines): "Synced 2 min ago", "Syncing… 3 days behind", "Can't reach the node". */
  function syncWords(v = walletReady()) {
    const s = v?.sync;
    if (!s) return null;
    if (s.state === 'synced') return syncedAgo(s.synced_at ?? s.checked_at);
    if (s.state === 'syncing') return `Syncing… ${behindText(s)}`;
    if (s.state === 'node') return 'Can\'t reach the node';
    return 'Can\'t reach the wallet service';
  }
  /** The sync state as the Wallet shows it: the words, the progress while it syncs, Retry when it can't. */
  function syncState(v) {
    const s = v.sync, retry = () => act(() => walletNow(true));
    if (s.state === 'synced') return h('p', { class: 'help center', 'data-sync': 'synced' }, h('span', { class: 'ok' }, '● '), syncWords(v), fiat(v.balance?.total, { prefix: ' · ' }));
    if (s.state === 'syncing') {
      const pct = s.progress === null || s.progress === undefined ? null : Math.round(s.progress * 100), bar = h('i');
      if (pct !== null) bar.style.width = `${pct}%`;
      return h('div', { class: 'pad center', 'data-sync': 'syncing' }, h('p', { class: 'help', role: 'status' }, `Syncing… ${behindText(s)}`),
        h('div', { class: `meter${pct === null ? ' busy' : ''}`, role: 'progressbar', 'aria-label': 'Syncing', ...(pct !== null && { 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }) }, bar));
    }
    const why = s.state === 'node' ? (v.node ? `Your wallet's node (${v.node}) doesn't answer, or sends no new blocks.` : 'No Monero node is set: add one in Settings → Wallet → Monero node.')
      : 'The wallet program on this computer (monero-wallet-rpc) doesn\'t answer. Start it, then retry.';
    return h('div', { class: 'card warn', 'data-sync': s.state, role: 'alert' }, row({ title: s.state === 'node' ? 'Can\'t reach the node' : 'Can\'t reach the wallet service', sub: why, subCls: 'wrap', end: tbtn('Retry', retry) }));
  }
  /** The balance: current when synced; else greyed, "as of <time>", never as current. */
  function balanceBlock(v) {
    const b = v.balance;
    if (!b) return h('div', { class: 'pad center' }, h('p', { class: 'lead' }, 'Balance'), h('p', { class: 'big-num stale' }, '—'), h('p', { class: 'help' }, 'Not known yet: the wallet hasn\'t answered.'));
    const locked = (() => { try { return BigInt(b.total) - BigInt(b.unlocked); } catch { return 0n; } })();
    return h('div', { class: 'pad center', 'data-balance': b.current ? 'current' : 'stale' }, h('p', { class: 'lead' }, 'Balance'),
      h('p', { class: `big-num${b.current ? '' : ' stale'}`, 'aria-label': `${xmr(b.total)} XMR${b.current ? '' : ', not up to date'}` }, xmr4(b.total), ' ', h('small', null, 'XMR')),
      b.current ? null : h('p', { class: 'help' }, b.at ? `as of ${when(b.at)}` : 'as of its last sync (not known)'),
      locked > 0n ? h('p', { class: 'help' }, `${xmr4(String(locked))} XMR arriving or locked for about ${Math.max(2, (b.blocks_to_unlock || 10) * 2)} min`) : null);
  }
  /** Why there is no wallet to show, said once, with the way on. */
  function walletAway(v) {
    if (v?.error) return h('div', { class: 'card warn' }, inlineError(v.error), h('div', { class: 'btns' }, btn('Retry', () => act(() => walletNow(true)))));
    if (v?.where === 'none') return empty('This phone has no wallet yet', 'Use the computer\'s page: its Wallet shows your balance, Receive and Send. Your agents\' allowances work either way.');
    const say = {
      no_service: ['No wallet on this computer yet', 'The Wallet uses a Monero wallet program on this computer: your keeper\'s, or one you run.'],
      no_account: ['Choose your account', 'Account 0 of the keeper\'s wallet is an agent\'s allowance. Make an account of your own in it, or choose another wallet.'],
      account_held: ['Choose your account', `That account is ${v?.detail}'s allowance: an agent's money, not yours.`],
      keeper_gone: ['Your wallet\'s keeper is gone', 'The keeper this Wallet used is no longer on this computer. Choose another wallet.'],
      unreadable: ['This page can\'t read the keeper here', v?.detail ?? ''],
    }[v?.why] ?? ['Wallet not ready', plain(v?.detail)];
    return empty(say[0], say[1], btn('Choose a wallet', () => go('set-service'), { kind: 'pri' }));
  }
  const historyNow = async (force = false) => {
    if (!walletReady()) return null;
    if (!force && S.hist && Date.now() - S.histAt < 30000) return S.hist;
    try { S.hist = await backend.call('GET', '/api/wallet/history?n=50'); } catch (e) { S.hist = { entries: [], error: e }; }
    S.histAt = Date.now();
    return S.hist;
  };
  const txWho = (t) => (t.contact_name ? `${t.dir === 'in' ? 'From' : 'To'} ${t.contact_name}` : t.dir === 'in' ? 'Received' : t.address ? `To ${t.address.slice(0, 4)}…${t.address.slice(-4)}` : 'Sent');
  const txStatus = (t) => (t.status === 'pending' ? 'Waiting for confirmation' : t.status === 'confirming' ? `Waiting for confirmation · ${t.confirmations ?? 0} of 10` : t.status === 'failed' ? 'Failed' : null);
  function txRow(t) {
    const st = txStatus(t), signed = t.dir === 'in' ? '+' : '−';
    return row({ start: h('span', { class: 'av', 'aria-hidden': 'true' }, icon(st ? 'clock' : t.dir === 'in' ? 'arrow-in' : 'arrow-out')), title: txWho(t),
      sub: st ?? (t.note || (t.dir === 'in' ? 'Monero' : '')), subCls: st ? 'warn' : null, attrs: { 'data-tx': t.txid },
      end: [h('b', { class: t.dir === 'in' && !st ? 'ok' : null }, `${signed}${xmr4(t.amount)}`), short(t.at ?? 0) || 'Now'], onclick: () => go('tx', t.txid) });
  }
  // The agents' allowances (the keeper of this computer): what is left this period, and the wallet's sync state with it.
  function allowanceSum() {
    const K = keeperHere(), live = (S.workers?.workers ?? []).filter((w) => w.status === 'enrolled');
    const mine = K ? live.map((w) => policyOf(w.worker)).filter(Boolean) : [];
    if (!mine.length) return null;
    const sum = (f) => mine.reduce((t, a) => { try { return t + BigInt(a[f]); } catch { return t; } }, 0n), periods = [...new Set(mine.map((a) => a.period_seconds))];
    return { mine, left: sum('remaining'), cap: sum('per_period_max'), spent: sum('spent'), when: periods.length === 1 ? periodWord(periods[0]) : 'this period' };
  }
  screen('wallet', { tab: 'wallet' }, () => {
    S.walletAt = 0; S.histAt = 0;   // the tab shown starts a sync
    const head = h('div'), body = h('div');
    mount(page({ title: 'Wallet', tab: 'wallet', body: [head, body] }));
    return async () => {
      put(head, statusCards(), noteCard());
      if (!walletOn()) { put(body, empty('Wallet is off', 'Turn it on to see your balance, receive and send Monero, and pay in chats. Your agents\' allowances work either way.', btn('Turn on Wallet', () => go('set-wallet'), { kind: 'pri' }))); return; }
      const [v] = await Promise.all([walletNow(), keeperNow(), workersNow()]);
      if (!walletReady()) { put(body, walletAway(v)); return; }
      const hist = await historyNow(), A = allowanceSum(), can = synced();
      put(body, balanceBlock(v), syncState(v),
        h('div', { class: 'pad btns' }, btn('Receive', () => go('receive'), { kind: 'pri', ic: 'arrow-in' }), btn('Send', () => go('send'), { kind: 'pri', ic: 'arrow-out', disabled: !can })),
        can ? null : h('p', { class: 'help center' }, 'Send works once your wallet is synced.'),
        A ? h('button', { type: 'button', class: 'card tap flex', 'data-allowances': '', onclick: () => go('allowances') }, h('span', { class: 'mid' }, h('b', null, 'Agents\' allowances'),
          h('small', null, `${xmr(String(A.left))} XMR left of ${xmr(String(A.cap))} ${A.when}`)), icon('chev')) : null,
        sec('History'),
        hist?.error ? h('div', { class: 'card warn' }, inlineError(hist.error)) : hist?.entries?.length ? list(hist.entries.slice(0, 20).map(txRow))
          : empty('No payments yet', 'Receive shows an address to be paid at.'));
    };
  });

  // Receive (task 8: Wallet, Receive): a new address each time, its QR, Share and Copy; an amount and a note to ask with.
  const uriOf = (addr, amount, note) => {
    const q = [amount ? `tx_amount=${amount}` : null, note ? `tx_description=${encodeURIComponent(note)}` : null].filter(Boolean);
    return `monero:${addr}${q.length ? `?${q.join('&')}` : ''}`;
  };
  screen('receive', { secret: true }, () => {
    const R = { addr: null, index: null, error: null, labelled: '' };
    const body = h('div', { class: 'pad stack center' }), qr = h('div'), amount = input({ inputmode: 'decimal', placeholder: '0.10' }), note = input({ maxlength: '100', placeholder: 'Optional' });
    const amountErr = h('p', { class: 'err', role: 'alert', hidden: true });
    const okAmount = () => { const v = amount.value.trim(), good = v === '' || (atomicOf(v) !== null && atomicOf(v) !== '0'); amountErr.hidden = good; amountErr.textContent = good ? '' : 'Enter an amount in XMR, like 0.25'; return good; };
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
    mount(page({ title: 'Receive', body: [body] }));
    void make();
    const form = h('div', { class: 'stack', style: 'text-align:left' }, h('div', null, field('Ask for an amount (optional)', amount, 'XMR'), amountErr), field('Note (optional)', note, 'Goes with the address: the payer\'s wallet shows it.'));
    return () => {
      if (R.error) { put(body, inlineError(R.error), btn('Try again', make, { kind: 'pri' })); return; }
      if (!R.addr) { put(body, h('p', { class: 'lead', role: 'status' }, 'Making a new address…')); return; }
      drawQr();
      put(body, qr, h('p', { class: 'mono card', 'data-address': '' }, R.addr),
        h('div', { class: 'btns' }, btn('Share', async () => { await keepNote(); await share(uri()); }, { kind: 'pri' }), btn('Copy', async () => { await keepNote(); await copy(uri()); })),
        form, h('p', { class: 'help' }, 'A new address each time keeps payers from linking you. People you chat with can just use Pay.'));
    };
  });

  // Send (task 9: Wallet, Send, Review, Send): to a contact (their address from your chat) or to an address; review; send.
  // Only once synced; the button says why when it can't.
  const ADDR_RE = /\b(?:monero:)?([48][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?|[57][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?|[9AB][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?)\b/;
  /** The address a monero: URI or a pasted text names, and its amount (tx_amount), or null. */
  const addrOf = (t) => {
    const m = ADDR_RE.exec(String(t ?? ''));
    if (!m) return null;
    const amt = /[?&]tx_amount=([0-9.]+)/.exec(String(t))?.[1] ?? null;
    return { addr: m[1], amount: amt };
  };
  function amountField(label, help) {
    const el = input({ inputmode: 'decimal', autocomplete: 'off', class: 'big' }), err = h('p', { class: 'err', role: 'alert', hidden: true });
    const check = () => { const v = el.value.trim(), good = v === 'all' || (atomicOf(v) !== null && atomicOf(v) !== '0'); err.hidden = good; err.textContent = good ? '' : 'Enter an amount in XMR, like 0.25'; el.setAttribute('aria-invalid', good ? 'false' : 'true'); return good; };
    el.addEventListener('blur', check); el.addEventListener('input', () => { if (!err.hidden) { err.hidden = true; el.setAttribute('aria-invalid', 'false'); } });
    return { el, check, err, help: h('p', { class: 'help' }), node: (helpNode) => h('div', null, field(label, el, help), helpNode, err) };
  }
  const haveLine = (v) => (v?.balance ? ['You have ', h('span', { class: v.balance.current ? null : 'stale' }, xmr4(v.balance.unlocked)), ' XMR', v.balance.current ? '' : ` (as of ${v.balance.at ? when(v.balance.at) : 'its last sync'})`, ' spendable'] : null);
  async function reviewIt(to, amountIn, note, F) {
    if (!amountIn.check()) { put(F.say, inlineError({ message: 'Fix the amount, then review.' })); return; }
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
    const addr = input({ autocapitalize: 'none', spellcheck: 'false', class: 'mono', placeholder: 'Paste or scan', value: arg?.addr ?? '' }), addrErr = h('p', { class: 'err', role: 'alert', hidden: true });
    const okAddr = () => { const good = addrOf(addr.value) !== null; addrErr.hidden = good; addrErr.textContent = good ? '' : 'Paste their whole Monero address (95 or 106 characters).'; return good; };
    addr.addEventListener('blur', () => { if (addr.value.trim()) okAddr(); }); addr.addEventListener('input', () => { addrErr.hidden = true; });
    const amt = amountField('Amount (XMR)'), note = input({ maxlength: '100', placeholder: 'Optional' }), have = h('p', { class: 'help' });
    if (arg?.amount) amt.el.value = arg.amount;
    const scan = () => {
      const sc = scanner((t) => { const a = addrOf(t); if (!a) return false; addr.value = a.addr; if (a.amount) amt.el.value = a.amount; sc.stop(); void closeSheet(); return true; });
      sheet({ title: 'Scan an address', body: [h('div', { class: 'pad stack' }, sc)], onClose: () => sc.stop() });
    };
    const agentTo = arg?.agent ? { agent: arg.agent, keeper: arg.keeper } : null;
    const form = h('div', { class: 'pad stack' }, agentTo ? null : [field('Monero address', addr), addrErr, btn('Scan', scan, { ic: 'scan' })],
      amt.node(h('div', null, have, tbtn('Send all', () => { amt.el.value = 'all'; amt.check(); }))), field('Note (optional)', note, 'Kept with the payment in your History.'));
    mount(page({ title: agentTo ? `Top up ${arg.agent}` : 'Send', body: [body], foot: [foot] }));
    return async () => {
      const v = await walletNow();
      if (!walletReady()) { put(foot); put(body, walletAway(v)); return; }
      put(have, haveLine(v));
      const people = allContacts().filter((c) => !c.local && kindOf(c) === 'person');
      put(body, noteCard(), agentTo ? h('div', { class: 'pad' }, h('p', { class: 'lead' }, `To ${arg.agent}'s allowance account in the keeper's wallet.`)) : null,
        !agentTo && people.length ? [sec('To a contact'), list(people.slice(0, 8).map((c) => row({ compact: true, start: avatar('person', c.name, null, c.did), title: c.name, onclick: () => swap('pay', c.did) })))] : null,
        agentTo ? null : sec('Or to an address'), form, F.say, synced() ? null : syncState(v));
      put(foot, btn(F.busy ? 'Checking…' : 'Review', () => {
        if (agentTo) return reviewIt(agentTo, amt, note.value.trim(), F);
        if (!okAddr()) { put(F.say, inlineError({ message: 'Fix the address, then review.' })); return undefined; }
        return reviewIt({ addr: addrOf(addr.value).addr }, amt, note.value.trim(), F);
      }, { kind: 'pri', disabled: !synced() || F.busy }));
    };
  });

  // Check and send: what goes, to whom, the fee; then Send (the second tap that moves money). arg: the review.
  screen('send-review', {}, (r) => {
    const body = h('div', { class: 'pad stack' }), foot = h('div'), F = { busy: false, error: null };
    mount(page({ title: 'Check and send', body: [body], foot: [foot] }));
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    const sendIt = async () => {
      F.busy = true; F.error = null; await refresh();
      // Above the pay limit (Settings → Lock): the lock again, the screen's or the words password.
      if (aboveLimit(r.amount)) { try { await askLock(`Send ${xmr(r.amount)} XMR`); } catch (e) { F.error = e; F.busy = false; await refresh(); return; } }
      try { const done = await backend.call('POST', '/api/wallet/send', { id: r.id }); S.walletAt = 0; S.histAt = 0; S.msgsSeq = -1; await swap('send-done', { ...done, from: r.contact && S.stack.some((e) => e.view === 'chat' && e.arg === r.contact) ? 'chat' : 'wallet' }); return; } catch (e) { F.error = e; }
      F.busy = false; await refresh();
    };
    return () => {
      const c = r?.contact ? contactBy(r.contact) : null, to = r?.agent ? `${r.agent}'s allowance` : c ? `${c.name} ✓` : null;
      if (!r?.id) { put(foot); put(body, empty('Nothing to send', 'Start again from Send.')); return; }
      const gone = r.exp <= Date.now() / 1000;
      put(body, h('div', { class: 'list' }, kv('To', to ?? h('span', { class: 'mono' }, `${r.to.slice(0, 4)}…${r.to.slice(-4)}`)),
        kv('Amount', [`${xmr(r.amount)} XMR`, fiat(r.amount, { prefix: ' ' })]), kv('Network fee', `${xmr(r.fee)} XMR`), r.note ? kv('Note', r.note) : null,
        to ? h('div', { class: 'kv' }, h('span', null, 'Address'), h('span', { class: 'mono' }, `${r.to.slice(0, 4)}…${r.to.slice(-4)}`)) : null),
        h('p', { class: 'help' }, c ? `Sent to the address ${c.name}'s identity gave in your chat, so nobody can swap it. Monero payments can't be undone.`
          : r.agent ? 'Moves money from your account to the agent\'s, in the keeper\'s wallet. Monero payments can\'t be undone.'
            : 'Check the first and last 4 characters with the person. Monero payments can\'t be undone.'),
        gone ? h('div', { class: 'card warn' }, h('p', null, 'This check ran out (10 minutes): go back and review again.')) : null, inlineError(F.error));
      const lim = lockKind() ? xmr(payLimit()) : null, above = aboveLimit(r.amount);
      put(foot, btn(F.busy ? 'Sending…' : `Send ${xmr(r.amount)} XMR`, sendIt, { kind: 'pri', disabled: F.busy || gone }),
        lim === null ? null : h('p', { class: 'help center' }, payLimit() === '0' ? 'Every payment asks your lock.' : above ? `Above your ${lim} XMR limit: Send asks your lock.` : `Under your ${lim} XMR limit, so no lock.`));
    };
  });
  screen('send-done', {}, (d) => {
    const c = d?.contact ? contactBy(d.contact) : null, chat = d?.from === 'chat';
    const lead = c ? (d.told ? `${c.name} sees it in your chat. Confirmed in about 2 minutes.` : `It shows in History. ${c.name} wasn't told: the message didn't go.`) : 'It shows in History. Confirmed in about 2 minutes.';
    mount(page({ close: true, onBack: () => (chat ? backTo('chat') : home('wallet')), who: h('h1', { class: 'sr' }, 'Sent'), body: [h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('check')), h('h2', { class: 'big' }, `Sent ${xmr(d?.amount ?? '0')} XMR`), h('p', { class: 'lead' }, lead))],
      foot: [chat ? btn('Back to the chat', () => backTo('chat'), { kind: 'pri' }) : btn('Back to Wallet', () => home('wallet'), { kind: 'pri' })] }));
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
    const F = { busy: false, say: h('div'), found: undefined }, body = h('div'), foot = h('div'), title = h('h1', null, 'Pay');
    const amt = amountField('Amount (XMR)'), note = input({ maxlength: '100', placeholder: 'Optional' }), have = h('p', { class: 'help' }), money = h('p', { class: 'help' });
    const paste = input({ autocapitalize: 'none', spellcheck: 'false', class: 'mono', placeholder: 'Paste their address' });
    amt.el.addEventListener('input', () => { const a = atomicOf(amt.el.value.trim()); put(money, a ? fiat(a, { prefix: `${amt.el.value.trim()} XMR ` }) : null); });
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
      title.textContent = c ? `Pay ${c.name}` : 'Pay';
      if (!c) { put(foot); put(body, empty('Not a contact', 'It was forgotten.')); return; }
      if (!walletReady()) { put(foot); put(body, walletAway(v)); return; }
      put(have, haveLine(v));
      const w = workerOf(did), a = w ? policyOf(w.worker) : null;
      const saved = v.payees?.[did] ?? null, theirs = F.found?.addr ?? null, addr = theirs ?? saved;
      const to = a ? { agent: a.name, keeper: a.keeper } : addr ? { contact: did, addr } : null;
      put(body, noteCard(), h('div', { class: 'pad stack' },
        amt.node(h('div', null, have, money)),
        field(`Note (${c.name} sees it)`, note),
        a ? h('p', { class: 'help' }, `To ${a.name}'s allowance account in the keeper's wallet.`)
          : addr ? h('p', { class: 'help' }, theirs ? `To the address ${c.name} sent you in this chat (${addr.slice(0, 4)}…${addr.slice(-4)}).` : `To the address you paid ${c.name} at before (${addr.slice(0, 4)}…${addr.slice(-4)}).`)
            : F.found === undefined ? h('p', { class: 'help', role: 'status' }, 'Looking for their address in your chat…')
              : [h('div', { class: 'card' }, h('p', null, `${c.name} hasn't sent you a Monero address in this chat.`), h('p', { class: 'help' }, 'Ask them for one, or paste one they gave you.'),
                h('div', { class: 'btns' }, btn('Ask in the chat', () => act(() => backend.call('POST', '/api/send', { to: did, text: 'Could you send me your Monero address, so I can pay you?' }), () => toast('Asked.'))))),
              field('Their Monero address', paste)],
        F.say, synced() ? null : syncState(v)));
      put(foot, btn(F.busy ? 'Checking…' : 'Review', () => {
        const t = to ?? (addrOf(paste.value) ? { contact: did, addr: addrOf(paste.value).addr } : null);
        if (!t) { put(F.say, inlineError({ message: 'Paste their whole Monero address, then review.' })); return undefined; }
        return reviewIt(t, amt, note.value.trim(), F);
      }, { kind: 'pri', disabled: !synced() || F.busy }));
    };
  });

  // A payment (History → tap): how much, with whom, when, its state; the transaction for whoever wants it.
  screen('tx', {}, (txid) => {
    const body = h('div', { class: 'pad stack' }), title = h('h1', null, 'Payment');
    mount(page({ who: title, body: [body] }));
    let t = null, error = null;
    const load = async () => { try { t = await backend.call('GET', `/api/wallet/tx?txid=${encodeURIComponent(txid)}`); } catch (e) { error = e; } await refresh(); };
    void load();
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    return () => {
      if (error) { put(body, inlineError(error)); return; }
      if (!t) { put(body, h('p', { class: 'lead', role: 'status' }, 'Reading the wallet…')); return; }
      title.textContent = t.dir === 'in' ? 'Received' : 'Sent';
      const st = txStatus(t), c = t.contact ? contactBy(t.contact) : null;
      put(body, h('div', { class: 'center' }, h('p', { class: `big-num${t.dir === 'in' ? ' ok' : ''}` }, `${t.dir === 'in' ? '+' : '−'}${xmr(t.amount)} `, h('small', null, 'XMR')),
        h('p', { class: 'help' }, fiat(t.amount, { suffix: ' at today\'s price' })), h('p', { class: 'lead' }, [txWho(t), t.note ? ` · ${t.note}` : ''].join(''))),
        h('div', { class: 'list' }, kv('Date', t.at ? new Date(t.at * 1000).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Not in a block yet'),
          kv('Status', st ? h('span', { class: 'warn' }, st) : h('span', { class: 'ok' }, 'Confirmed')),
          kv('Network fee', t.dir === 'in' ? 'paid by the sender' : `${xmr(t.fee)} XMR`), t.address ? kv(t.dir === 'in' ? 'At your address' : 'To', h('span', { class: 'mono' }, `${t.address.slice(0, 6)}…${t.address.slice(-6)}`)) : null),
        h('details', { class: 'more' }, h('summary', null, 'Technical details'), h('p', { class: 'mono' }, `Transaction ${t.txid}${t.height ? ` · block ${t.height.toLocaleString()}` : ''}`)),
        c ? btn(`Open chat with ${c.name}`, () => go('chat', c.did)) : null);
    };
  });

  // The agents' allowances (mock "allowances"): what each may spend this period, and Top up from the wallet.
  screen('allowances', {}, () => {
    S.keeperAt = 0;
    const body = h('div');
    mount(page({ title: 'Agents\' allowances', body: [body] }));
    return async () => {
      const [W] = await Promise.all([workersNow(), keeperNow(), walletNow()]), A = allowanceSum(), live = (W.workers ?? []).filter((w) => w.status === 'enrolled');
      if (!A) { put(body, h('div', { class: 'pad' }, keeperAway(S.keeper) ?? empty('No allowances yet', 'Give an agent an allowance in its keeper entry; it shows here.'))); return; }
      const sw = syncWords();
      const top = (a) => go('send', { agent: a.name, keeper: a.keeper });
      const pickTop = () => (A.mine.length === 1 ? top(A.mine[0]) : sheet({ title: 'Top up which agent?', body: [list(A.mine.map((a) => row({ compact: true, start: avatar('agent', a.name), title: a.name, sub: `${xmr(a.remaining)} XMR left`, onclick: () => { void closeSheet().then(() => top(a)); } })))] }));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, 'Money your agents may spend, kept apart from your wallet. ', h('b', null, `${xmr(String(A.left))} XMR`), ` left ${A.when}.`),
        sw ? h('p', { class: `help${synced() ? '' : ' stale'}` }, sw) : null),
        list(A.mine.map((a) => { const w = live.find((x) => x.worker === a.worker); return row({ start: avatar('agent', a.name), title: w?.name ?? a.name, sub: `${xmr(a.spent)} of ${xmr(a.per_period_max)} · ${a.approval_above === null ? 'never asks' : a.approval_above === '0' ? 'asks every time' : `asks above ${xmr(a.approval_above)}`}`, chev: true, onclick: () => go('agent-allowance', a.worker) }); })),
        h('div', { class: 'pad stack' }, walletReady() ? btn('Top up allowances', pickTop, { kind: 'pri', disabled: !synced() }) : null, h('p', { class: 'help' }, RECOVERY)));
    };
  });

  // ================================================================ ME: who I am, people, devices
  screen('me', { tab: 'me' }, () => {
    const head = h('div'), body = h('div');
    mount(page({ title: 'Me', tab: 'me', actions: [ibtn('gear', 'Settings', () => go('settings'))], body: [head, body] }));
    void loadMe().then(refresh);
    return async () => {
      await groupsNow();
      put(head, statusCards(), noteCard());
      const people = allContacts().filter((c) => kindOf(c) === 'person').length, gs = (S.groups?.groups ?? []).filter(liveGroup), teams = gs.filter(isTeam).length, others = gs.length - teams;
      const pub = S.snap?.pending?.public, has = Boolean(S.snap?.me?.picture);
      put(body,
        h('div', { class: 'card me-card' }, picButton('person', profileName(), 'me', has ? 'Change your picture' : 'Add your picture'),
          h('span', { class: 'mid' }, h('h3', null, profileName()), h('p', { class: 'wline' }, wordsLine(myWords())))),
        h('div', { class: 'pad btns' }, btn('My code and my QR', () => go('my-code'), { kind: 'pri', ic: 'qr' }), btn('Scan', () => go('scan'), { ic: 'scan' })),
        sec('You and others'),
        list(row({ compact: true, start: icon('people'), title: 'People and teams', chev: true, onclick: () => go('people'),
          sub: [`${people} ${people === 1 ? 'person' : 'people'}`, `${teams} ${teams === 1 ? 'team' : 'teams'}`, others ? `${others} ${others === 1 ? 'group' : 'groups'}` : null].filter(Boolean).join(' · ') }),
          row({ compact: true, start: icon('link'), title: 'Public code for your website or shop', sub: pub ? `On until ${day(pub.exp)}` : 'Off', chev: true, onclick: () => go('invite') }),
          row({ compact: true, start: icon('pen'), title: 'Sign or check a message', chev: true, onclick: () => go('sign') }),
          row({ compact: true, start: icon('clock'), title: 'How old this identity is', sub: 'Its first day, and who vouches for it', chev: true, onclick: () => go('age') })),
        sec('Your things'),
        list(row({ compact: true, start: icon('device'), title: 'Devices and computers', sub: holdsLine(), chev: true, onclick: () => go('devices') }),
          row({ compact: true, start: icon('gear'), title: 'Settings', sub: 'Wallet, lock, backup, relay', chev: true, onclick: () => go('settings') })));
    };
  });
  /** What this page holds, in words (the old mode banner): the identity here, a spare, an agent, or a computer's remote. */
  function holdsLine() {
    const mode = backend.mode?.(), seat = S.snap?.me?.seat;
    if (!mode) return 'This computer holds your identity';
    if (mode.kind === 'remote') return `Controls a computer${mode.via === 'relay' ? ', over the relay' : ''}: no key of yours here`;
    if (S.snap?.standby) return `Standby, reading through ${seatOf()}`;
    if (mode.kind === 'full') return seat?.here === false ? `Standby: ${seat.holder} sends and receives as you` : 'Seat: this phone';
    return `An agent of yours${Number.isInteger(mode.worker) ? ` (worker ${mode.worker})` : ''}`;
  }

  // ---- People and teams: people with their agents, teams by owner, @ from a team. A person's agents are the
  // ones they introduced to you (UI-API.md "Links": a contact's link.linked_by), paired, or waiting for your answer.
  function theirAgents(c) {
    return { paired: allContacts().filter((x) => x.link?.linked_by === c.did && x.did !== c.did), offered: (S.snap?.introductions ?? []).filter((x) => x.from === c.did) };
  }
  function agentsLine(c) {
    const A = theirAgents(c), n = A.paired.length, m = A.offered.length;
    if (!n && !m) return 'None introduced to you yet';
    return [n ? `${n} paired` : null, m ? `${m} ${n ? 'more ' : ''}offered` : null].filter(Boolean).join(' · ');
  }
  /** An agent of mine (as the lists mark it): ours by key, of this machine, or a worker of my keeper. */
  const myAgent = (did) => { const c = contactBy(did); return Boolean(c && kindOf(c) === 'agent' && (c.ours || c.local || workerOf(did))); };
  screen('people', {}, () => {
    const body = h('div');
    mount(page({ title: 'People and teams', body: [body] }));
    return async () => {
      await Promise.all([groupsNow(), workersNow()]);
      const all = allContacts(), people = all.filter((c) => kindOf(c) === 'person'), gs = (S.groups?.groups ?? []).filter(liveGroup);
      const owned = new Set(people.flatMap((c) => theirAgents(c).paired.map((a) => a.did)));
      const loose = all.filter((c) => kindOf(c) === 'agent' && !myAgent(c.did) && !owned.has(c.did));
      const sub = (c) => {
        if (!c.words_checked && c.words && !c.local) return h('span', { class: 'warn' }, 'Compare words');
        const n = theirAgents(c).paired.length;
        return [n ? `${n} agent${n === 1 ? '' : 's'}` : 'no agents', c.words_checked ? 'words ✓' : null].filter(Boolean).join(' · ');
      };
      const roles = (g) => { const a = g.members.filter(agentM).length, p = g.members.length - a; return `${p} ${p === 1 ? 'person' : 'people'} · ${a} agent${a === 1 ? '' : 's'}`; };
      put(body, sec('People'),
        list(people.map((c) => row({ start: avatar('person', c.name, null, c.did), title: c.name, sub: sub(c), chev: true, attrs: { 'data-person': c.did }, onclick: () => go('person', c.did) })))
          ?? h('p', { class: 'help pad' }, 'Nobody yet: add a person with their code, or give them yours.'),
        loose.length ? [sec('Friends\' agents'), list(loose.map((c) => row({ start: avatar('agent', c.name, null, c.did), title: c.name, sub: 'Paired with you directly, not introduced', chev: true, onclick: () => go('chat-info', c.did) })))] : null,
        sec('Teams'),
        list(gs.filter(isTeam).map((g) => row({ start: avatar('group', g.name, null, g.gid), title: g.name, sub: roles(g), chev: true, attrs: { 'data-team': g.gid }, onclick: () => go('team', g.gid) })))
          ?? h('p', { class: 'help pad' }, 'No team yet. A team is a group where people bring their agents.'),
        gs.some((g) => !isTeam(g)) ? [sec('Groups'), list(gs.filter((g) => !isTeam(g)).map((g) => row({ start: avatar('group', g.name, null, g.gid), title: g.name, sub: roles(g), chev: true, onclick: () => go('group-info', g.gid) })))] : null,
        h('div', { class: 'pad stack' }, btn('Add a person', openNewChat, { kind: 'pri', ic: 'plus' }), btn('New group', () => go('group-make'))));
    };
  });
  // A person's page (the mock's person-ana): their picture (a local one, here), four words, their agents, the groups you share.
  screen('person', {}, (did) => {
    const body = h('div'), title = h('h1', null, 'Person'), acts = h('span');
    mount(page({ who: title, actions: [acts], body: [body] }));
    return async () => {
      await groupsNow();
      const c = contactBy(did);
      if (!c) { title.textContent = 'Person'; put(acts); put(body, empty('Not a contact', 'It was forgotten.')); return; }
      title.textContent = safeText(c.name);
      put(acts, tbtn('Message', () => go('chat', did)));
      const A = theirAgents(c), tog = (S.groups?.groups ?? []).filter((g) => liveGroup(g) && g.members.some((m) => m.did === did));
      put(body, noteCard(),
        h('div', { class: 'pad ident' }, picButton(kindOf(c), c.name, did, `Picture for ${c.name}`),
          c.words ? h('p', { class: 'wline' }, wordsLine(c.words), c.words_checked ? h('span', { class: 'ok', 'aria-label': 'compared' }, ' ✓') : null) : null,
          !c.words_checked && c.words && !c.local ? btn('Compare four words', () => go('compare', did), { auto: true }) : null),
        kindOf(c) === 'person' ? [sec('Friends\' agents'),
          list(A.paired.map((a) => row({ start: avatar('agent', a.name, null, a.did), title: a.name, sub: ['paired with you', a.link?.purpose].filter(Boolean).join(' · '), end: h('span', { class: 'ok', 'aria-label': 'paired' }, '✓'), onclick: () => go('chat', a.did) })),
            A.offered.map((x) => row({ start: avatar('agent', x.peer_name ?? 'agent'), title: x.peer_name ?? 'An agent', sub: `they offer it${x.purpose ? `: ${x.purpose}` : ''}`, end: tbtn('Add', () => go('requests')) })))
            ?? h('p', { class: 'help pad' }, 'None yet. An agent of theirs shows here once they introduce it to you.'),
          h('p', { class: 'help pad' }, 'These agents act for them, not for you. You choose how much of their messages reach you.')] : null,
        tog.length ? [sec('Together in'), list(tog.map((g) => row({ compact: true, start: avatar('group', g.name, null, g.gid), title: g.name, chev: true, onclick: () => go(isTeam(g) ? 'team' : 'group', g.gid) })))] : null,
        h('div', { class: 'pad' }, btn('Chat settings', () => go('chat-info', did))));
    };
  });
  // A team (the mock's team-studio): you and your agents, then each person with the agents they introduced to you; @ opens the
  // chat with the name typed. Agents whose person is not known here are listed apart, said so.
  screen('team', {}, (gid) => {
    const body = h('div'), title = h('h1', null, 'Team'), acts = h('span');
    mount(page({ who: title, actions: [acts], body: [body] }));
    const at = (name) => tbtn('@', () => { S.mention = { gid, name }; void go('group', gid); });
    return async () => {
      await Promise.all([groupsNow(), workersNow()]);
      const g = groupBy(gid);
      if (!g) { title.textContent = 'Team'; put(acts); put(body, empty('No such team here', 'It may have been left.')); return; }
      title.textContent = safeText(g.name);
      put(acts, tbtn('Open chat', () => go('group', gid)));
      const agents = g.members.filter((m) => m.role === 'agent'), people = g.members.filter((m) => m.role !== 'agent' && !m.me), used = new Set();
      const mem = (m, sub) => { used.add(m.did); const ag = m.role === 'agent'; return h('div', { class: 'row', 'data-member': m.did }, avatar(ag ? 'agent' : 'person', m.name, null, m.me ? 'me' : m.contact ? m.did : null),
        h('span', { class: 'mid' }, h('b', null, m.me ? profileName() : m.name), sub ? h('small', null, sub) : null), m.me ? null : h('span', { class: 'end' }, h('span', { 'aria-label': `Mention ${m.name}` }, at(m.name)))); };
      const mine = agents.filter((m) => myAgent(m.did)), me = g.members.find((m) => m.me);
      const groupsOf = people.map((p) => ({ p, ags: agents.filter((a) => !mine.includes(a) && contactBy(a.did)?.link?.linked_by === p.did) }));
      const rest = agents.filter((a) => !mine.includes(a) && !groupsOf.some((x) => x.ags.includes(a)));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, 'A team is a group where each person brings their agents. Type @ and a name to ask someone.')),
        sec('You'), h('div', { class: 'list' }, me ? mem(me) : null, mine.map((m) => mem(m, 'your agent'))),
        groupsOf.map(({ p, ags }) => [sec(p.name), h('div', { class: 'list' }, mem(p), ags.map((a) => mem(a, `${p.name}'s agent`)))]),
        rest.length ? [sec('Friends\' agents'), h('div', { class: 'list' }, rest.map((a) => mem(a, 'whose person is not known here')))] : null,
        g.mine && g.status === 'member' ? h('div', { class: 'pad' }, btn('Add people or agents', () => go('group-new', gid), { ic: 'plus' })) : null,
        h('div', { class: 'pad' }, btn('Team settings', () => go('group-info', gid))));
    };
  });

  // ---- Public code for your website or shop (the mock's invite, invite-new, invite-on; UI-API.md "Public code"): one code
  // many use for months (Pro only), each new chat waiting for your OK unless you let anyone in; a daily cap, Pause, Stop for good.
  const publicMessage = (p) => `Start a chat with me on Sigelo: ${p.short}. My four words: ${p.words}. Or open ${p.link}`;
  screen('invite', {}, () => {
    const body = h('div');
    mount(page({ title: 'Public code for your website or shop', body: [body] }));
    const stop = async (p) => {
      if (await ask({ title: 'Stop this public code?', text: 'The code stops working everywhere it is posted. Chats already started stay.', yes: 'Stop it', no: 'Keep it' })) {
        void act(() => backend.call('POST', '/api/invite/cancel', { id: p.id }), () => toast('Public code stopped.'));
      }
    };
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    return () => {
      const p = S.snap?.pending?.public;
      if (!p) {
        put(body, noteCard(), h('div', { class: 'empty left' }, h('h3', null, 'One code for all'),
          h('p', null, 'Put it on your website, your shop window or your business card. Anyone can start a chat with you. Each new chat waits for your OK, unless you let anyone in. It lasts for months and you can stop it any time.'),
          h('p', { class: 'help', 'data-pro': '' }, 'A public code comes with Pro: one allowance for all your agents.'),
          btn('Make a public code', () => go('invite-new'), { kind: 'pri' }),
          h('p', { class: 'help' }, 'For one person, use My code instead: it works once.')));
        return;
      }
      const reqs = p.requests ?? [];
      put(body, noteCard(), h('div', { class: 'pad stack center' }, p.link ? qrBox(p.link) : null, h('p', { class: 'mono big', 'data-public': '' }, p.short),
        h('p', { class: 'wline' }, wordsLine(p.words)),
        h('p', { class: 'lead' }, `Answered by you · until ${day(p.exp)}${p.paused ? ' · paused' : ''}`),
        h('div', { class: 'btns' }, btn('Share', () => share(publicMessage(p)), { kind: 'pri' }), btn('Copy', () => copy(`${p.short} ${p.words}`)))),
        h('p', { class: 'help pad' }, 'Post the four words beside the code: whoever uses it can check it is yours.'),
        p.open ? null : sec(`Waiting for your OK${reqs.length ? ` (${reqs.length})` : ''}`),
        p.open ? null : reqs.length ? h('div', { class: 'list', 'data-requests': '' }, reqs.map((q) => h('div', { class: 'row' }, h('span', { class: 'mid' }, h('b', null, q.words), h('small', { class: 'wrap mono' }, q.did)),
          h('span', { class: 'btns' }, btn('Approve', () => act(() => backend.call('POST', '/api/public/approve', { id: q.id }), () => toast('Chat started.')), { kind: 'pri' }),
            btn('Refuse', () => act(() => backend.call('POST', '/api/public/refuse', { id: q.id }), () => toast('Refused.'))))))) : h('p', { class: 'help pad' }, 'No new chat is waiting.'),
        h('div', { class: 'list' }, kv('New chats today', `${p.today} of at most ${p.cap}`), kv('Chats started', String(p.chats)), kv('New chats', p.open ? 'anyone with the code, at once' : 'each waits for your OK')),
        h('div', { class: 'pad stack' }, btn(p.paused ? 'Resume' : 'Pause', () => act(() => backend.call('POST', '/api/public/set', { id: p.id, paused: !p.paused }), () => toast(p.paused ? 'New chats are on again.' : 'Paused: nobody can start a chat by it.'))),
          btn('Stop for good', () => stop(p), { kind: 'danger' })));
    };
  });
  screen('invite-new', {}, () => {
    const body = h('div', { class: 'pad stack' }), V = { busy: false, say: null, approve: true };
    const valid = select('Valid for', [['6', '6 months'], ['1', '1 month'], ['12', '1 year']], '6');
    const cap = select('New chats per day at most', [['50', '50'], ['20', '20'], ['10', '10'], ['100', '100'], ['500', '500']], '50');
    const make = async () => {
      if (V.busy) return;
      V.busy = true; V.say = null; await refresh();
      try { await started('POST', '/api/invite', { public: true, months: Number(valid.value), cap: Number(cap.value), open: !V.approve }); await poll(); V.busy = false; await swap('invite'); return; } catch (e) { V.say = e; }
      V.busy = false; await refresh();
    };
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    const makeBtn = btn('Make it', make, { kind: 'pri' });
    mount(page({ title: 'Public code for your website or shop', body: [body], foot: [makeBtn] }));
    const form = [h('div', { class: 'list' }, kv('Who answers', 'You')), field('Valid for', valid),
      h('div', { class: 'list' }, toggle('I approve each new chat', 'Off: anyone with the code is paired at once.', V.approve, (on) => { V.approve = on; })), field('New chats per day at most', cap)];
    const pro = (e) => (e?.check === 'public_pro' ? h('div', { class: 'card warn' }, h('p', null, 'A public code comes with Pro: one allowance for all your agents. This identity has no Pro yet.')) : inlineError(e));
    return () => { makeBtn.textContent = V.busy ? 'Making it…' : 'Make it'; put(body, form, V.say ? pro(V.say) : null); };
  });

  // ---- Sign or check a message (UI-API.md "Signed statements"): a text signed with your key, portable (copy,
  // share, send in a chat); checked offline against the identity it carries. A file: its SHA-256 signed, checked against it.
  async function fileHashText(f) {
    const d = await crypto.subtle.digest('SHA-256', await f.arrayBuffer()), hx = Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
    return `File: ${f.name}\nSize: ${f.size} bytes\nSHA-256: ${hx}`;
  }
  const FILE_SIGNED = /^File: (.+)\nSize: (\d+) bytes\nSHA-256: ([0-9a-f]{64})$/;
  screen('sign', {}, (arg) => {
    const text = h('textarea', { rows: 5, maxlength: '10000', placeholder: 'I agree to share the flat costs, 4 ways.' }), say = h('div'), V = { busy: false };
    const pick = h('input', { type: 'file', hidden: true, 'aria-label': 'A file to sign' });
    pick.addEventListener('change', async () => { const f = pick.files?.[0]; pick.value = ''; if (!f) return; try { text.value = await fileHashText(f); put(say); } catch { put(say, inlineError({ message: 'This page can\'t read that file.' })); } });
    const sign = async () => {
      if (V.busy) return;
      if (!text.value.trim()) { put(say, h('p', { class: 'err', role: 'alert' }, 'Write what you want to sign, or pick a file.')); text.focus?.(); return; }
      V.busy = true; signBtn.textContent = 'Signing…';
      try { const r = await backend.call('POST', '/api/statement/sign', { text: text.value }); V.busy = false; await swap('signed-mine', { statement: r.statement, to: arg?.to ?? null }); return; } catch (e) { put(say, inlineError(e)); }
      V.busy = false; signBtn.textContent = 'Sign';
    };
    const signBtn = btn('Sign', sign, { kind: 'pri', ic: 'pen' });
    const to = arg?.to ? contactBy(arg.to) : null;
    mount(page({ title: 'Sign a message', body: [h('div', { class: 'pad stack' }, to ? h('p', { class: 'lead' }, `For ${to.name}: signed, then sent in your chat.`) : null,
      field('What you want to sign', text, 'Anyone can check that this came from you and was not altered.'), say,
      btn('Pick a file instead', () => pick.click()), pick, to ? null : btn('Check someone\'s message instead', () => swap('check'), { kind: 'ghost' }))], foot: [signBtn] }));
    setTimeout(() => text.focus?.(), 0);
    return () => {};
  });
  // Signed (the mock's sign-done): yours, ready to send in a chat, copy or share. arg: {statement, to}.
  screen('signed-mine', {}, (arg) => {
    const body = h('div', { class: 'pad stack' }), say = h('div');
    mount(page({ title: 'Signed', body: [body] }));
    const st = String(arg?.statement ?? ''), shown = st.split('\n-- Signed with sigelo')[0];
    const sendTo = async (did) => {
      put(say, h('p', { class: 'help', role: 'status' }, 'Sending…'));
      try { await backend.call('POST', '/api/send', { to: did, statement: st }); if (S.sheet) await closeSheet(); if (arg?.to === did) back(); else await swap('chat', did); } catch (e) { put(say, inlineError(e)); }
    };
    const pickChat = () => {
      const people = allContacts().filter((c) => c.status !== 'pair_again');
      sheet({ title: 'Send in which chat?', body: [list(people.map((c) => row({ compact: true, start: avatar(kindOf(c), c.name, null, c.did), title: c.name, onclick: () => sendTo(c.did) })))
        ?? h('p', { class: 'help pad' }, 'No chats yet: copy it instead.')] });
    };
    const to = arg?.to ? contactBy(arg.to) : null;
    put(body, h('div', { class: 'card soft' }, h('p', { class: 'ok big-ok' }, '✓ Signed by you'), h('p', { class: 'text' }, shown)),
      say, btn(to ? `Send to ${to.name}` : 'Send in a chat', () => (to ? sendTo(to.did) : pickChat()), { kind: 'pri' }),
      btn('Copy signed text', () => copy(st)), btn('Share', () => share(st), { kind: 'ghost' }),
      h('p', { class: 'help' }, 'The signed text carries your four words and a check line: keep them with it.'));
    return () => {};
  });
  screen('check', {}, (arg) => {
    const text = h('textarea', { rows: 6, value: arg?.text ?? '' }), say = h('div');
    const pick = h('input', { type: 'file', accept: 'text/*,.txt', hidden: true, 'aria-label': 'A file with a signed message' });
    pick.addEventListener('change', async () => { const f = pick.files?.[0]; pick.value = ''; if (!f) return; try { text.value = (await f.text()).slice(0, 400000); put(say); } catch { put(say, inlineError({ message: 'This page can\'t read that file.' })); } });
    const check = () => {
      if (!text.value.trim()) { put(say, h('p', { class: 'err', role: 'alert' }, 'Paste the signed message first, all of it.')); text.focus?.(); return undefined; }
      return go('statement', { text: text.value });
    };
    mount(page({ title: 'Check a message', body: [h('div', { class: 'pad stack' }, field('Paste a signed message', text, 'All of it, the last line too.'), say, btn('Pick a file', () => pick.click()), pick)],
      foot: [btn('Check', check, { kind: 'pri' })] }));
    return () => {};
  });
  // A statement checked (the mock's verify-result): who signed it, when, the text as signed. arg: {text} (the portable form).
  screen('statement', {}, (arg) => {
    const body = h('div', { class: 'pad stack' }), say = h('div');
    mount(page({ title: 'Signed message', body: [body] }));
    let r = null;
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    const pick = h('input', { type: 'file', hidden: true, 'aria-label': 'The file it names' });
    pick.addEventListener('change', async () => {
      const f = pick.files?.[0]; pick.value = '';
      if (!f) return;
      let same = false;
      try { same = (await fileHashText(f)).split('\n')[2] === r.text.split('\n')[2]; } catch { put(say, inlineError({ message: 'This page can\'t read that file.' })); return; }
      put(say, same ? h('p', { class: 'ok', role: 'status' }, '✓ The same file: not one byte changed.') : h('p', { class: 'err', role: 'alert' }, 'Not the same file: its bytes differ from the ones signed.'));
    });
    backend.call('POST', '/api/statement/check', { statement: String(arg?.text ?? '') }).then((x) => { r = x; }, (e) => { r = { valid: false, message: plain(e) }; }).then(() => refresh());
    return () => {
      if (!r) { put(body, h('p', { class: 'help' }, 'Checking…')); return; }
      if (!r.valid) {
        put(body, h('div', { class: 'card warn' }, h('p', { class: 'danger big-ok' }, '✗ Not a valid signature'), h('p', null, r.message ?? 'It does not check.')),
          h('p', { class: 'help' }, 'Do not trust what it says. Ask the sender to sign it again.'), btn('Check another message', () => go('check'), { kind: 'pri' }));
        return;
      }
      const by = r.by ?? { kind: 'unknown' }, name = by.kind === 'me' ? 'you' : by.name ?? 'an identity you don\'t know';
      const what = by.kind === 'me' ? 'Not changed since you signed it.'
        : by.kind === 'contact' ? (by.words_checked ? 'Their four words match the ones you compared. Not changed since they signed it.' : 'Not changed since they signed it. Compare four words with them to know the key is theirs.')
          : 'Not changed since it was signed. Ask the signer which four words they see: the same four words, it\'s them.';
      const at = new Date(r.iat * 1000).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const file = FILE_SIGNED.exec(r.text);
      put(body, h('div', { class: 'card soft' }, h('p', { class: 'ok big-ok' }, `✓ Signed by ${name}`), h('p', { class: 'help' }, what)),
        by.kind === 'contact' && !by.words_checked ? btn('Compare four words', () => go('compare', by.did), { kind: 'pri' }) : null,
        h('div', { class: 'list' }, kv('Signed', at), kv('By', `${by.kind === 'me' ? 'You' : by.name ?? 'Not a contact'} · ${r.words}`),
          r.created ? kv('Identity since', `${day(Date.parse(r.created) / 1000)} (its own date, not proven)`) : null,
          r.current ? null : kv('Key', 'an earlier key of theirs, since replaced')),
        r.edited ? h('div', { class: 'card warn' }, h('p', null, 'The text shown with it was changed. What was signed is this:')) : null,
        h('div', { class: 'card' }, h('p', { class: 'text' }, r.text)),
        file ? [btn('Compare with the file', () => pick.click()), pick, say] : null,
        btn('Check another message', () => go('check')));
    };
  });

  // ---- How old this identity is: what shows this identity's age today, from its own bundle (GET /api/attestations): the
  // day its genesis names (its own word) and each service that vouches for it, signed with a date. The Monero record the
  // mock draws needs a wallet transaction this version cannot make: said so, nothing pretended.
  const ADMISSION = { open: 'open to anyone', captcha: 'after a captcha', invite: 'invited by a member', payment: 'after a payment', human: 'a person checked', stake: 'a bond held' };
  screen('age', {}, () => {
    const body = h('div', { class: 'pad stack' }), A = { r: null, e: null };
    mount(page({ title: 'How old this identity is', body: [body] }));
    backend.call('GET', '/api/attestations').then((r) => { A.r = r; }, (e) => { A.e = e; }).then(() => refresh());
    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('span', null, v));
    return () => {
      const r = A.r, list_ = r?.attestations ?? [];
      put(body, h('h3', null, 'Prove your identity is not new'),
        h('p', { class: 'lead' }, 'Some services only trust identities older than a few weeks. A service which vouches for you, signs the day it does.'),
        sec('What shows its age today'),
        !r ? (A.e ? inlineError(A.e) : h('p', { class: 'help' }, 'Loading…')) : [
          h('div', { class: 'list' }, r.created ? kv('Made on', `${day(Date.parse(r.created) / 1000)} · its own date, not proven`) : null,
            list_.map((a) => row({ compact: true, title: a.ctx, sub: [`vouched for it on ${day(a.iat)}`, ADMISSION[a.admission] ?? a.admission, `until ${day(a.exp)}`].join(' · '), subCls: 'wrap', attrs: { 'data-attestation': a.iss } }))),
          list_.length ? null : h('p', { class: 'help' }, 'No service has vouched for this identity yet.')],
        h('div', { class: 'card' }, h('p', null, h('b', null, 'Recording it on the Monero chain: not in this version.')),
          h('p', { class: 'help' }, 'One small transaction would record that this identity exists from that day, public and permanent. This version can\'t make it.')));
    };
  });

  /** Camera (where the browser has one), an image file or a pasted image, or the text: each text read goes to onText; true stops the camera. */
  function scanner(onText) {
    const status = h('p', { class: 'help', role: 'status' }), video = h('video', { class: 'scan', muted: true, playsInline: true, 'aria-label': 'Camera', hidden: true });
    const pick = h('input', { type: 'file', accept: 'image/*', 'aria-label': 'An image of the QR', hidden: true }), text = h('textarea', { rows: 2, autocomplete: 'off', spellcheck: 'false' });
    const say = (t) => { status.textContent = t ?? ''; };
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
    const stop = () => { clearInterval(timer); timer = 0; stream?.getTracks().forEach((t) => t.stop()); stream = null; video.hidden = true; cam.textContent = 'Camera'; };
    const give = async (t) => { if (await onText(t)) stop(); };
    async function fromImage(blob) {
      say('Reading the image…');
      let bm;
      try { bm = await createImageBitmap(blob); } catch { say('Not an image this page can read.'); return; }
      const t = (await decode(bm, bm.width, bm.height, 1600)) ?? (await decode(bm, bm.width, bm.height, 800));
      bm.close?.();
      if (t) { say(''); await give(t); } else say('No QR code found in that image.');
    }
    const cam = btn('Camera', async () => {
      if (stream) { stop(); say(''); return; }
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch (e) { say(`No camera here (${e.name}): use an image, or paste the text.`); return; }
      video.srcObject = stream; video.hidden = false; cam.textContent = 'Stop the camera';
      await video.play().catch(() => {});
      say('Point the camera at the QR.');
      timer = setInterval(async () => {
        if (busy || video.readyState < 2) return;
        busy = true;
        try { const t = await decode(video, video.videoWidth, video.videoHeight, 640); if (t) await give(t); } finally { busy = false; }
      }, 200);
    }, { kind: 'pri', ic: 'scan' });
    // Feature detection: no getUserMedia, or no camera listed (WebKitGTK on some phones): image and paste only.
    if (!navigator.mediaDevices?.getUserMedia) cam.hidden = true;
    else navigator.mediaDevices.enumerateDevices?.().then((ds) => { if (!ds.some((d) => d.kind === 'videoinput')) { cam.hidden = true; say('No camera found: take a photo or a screenshot and use "From an image", or paste the text.'); } }).catch(() => {});
    pick.onchange = () => { const f = pick.files?.[0]; pick.value = ''; if (f) fromImage(f); };
    text.addEventListener('paste', (ev) => {
      const img = [...(ev.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      if (img) { ev.preventDefault(); fromImage(img.getAsFile()); }
    });
    const use = () => { const t = text.value; text.value = ''; if (t.trim()) give(t); };
    const el = h('div', { class: 'stack' }, cam, video, btn('From an image', () => pick.click()), pick,
      field('Or paste its text, a code, or a screenshot of it', text), btn('Use the text', use), status);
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
  const computerSub = (c) => [c.words ? wordsLine(c.words) : null, c.via === 'relay' ? `over the relay${c.where ? ` ${c.where}` : ''}` : `on the LAN${c.where ? ` ${c.where}` : ''}`,
    c.last_used ? `used ${ago(c.last_used)}` : null].filter(Boolean).join(' · ');
  const STATE_SAYS = { code: 'waiting for the device to scan the code', words: 'compare the four words', sending: 'sending its key, end to end', done: 'added', refused: 'not added', expired: 'the code ran out: add it again' };
  /**
   * This device's row (the mock's devices): the seat's state (multi-device M3, GET /api/seat as v: here, standby reading
   * through <A> or a spare, free, taking), an agent of yours, or a computer's remote.
   */
  function hereRow(v) {
    const mode = backend.mode?.(), seat = S.snap?.me?.seat, where = backend === http ? 'computer' : 'phone';
    const sr = (title, sub, state, ic = 'device') => row({ start: icon(ic), title, sub, subCls: 'wrap', attrs: { 'data-seat': state } });
    if (mode?.kind !== 'remote' && v?.state && v.state !== 'none') {
      if (v.state === 'taking') return sr('Taking the seat', `This ${where} is about to send and receive as you.`, 'taking');
      if (v.state === 'free') return sr('Seat: free', 'No device sends and receives as you right now.', 'free');
      if (v.state === 'standby') {
        return v.reads ? sr(`Standby, reading through ${v.holder}`, `${v.seen ? `Last seen ${hhmm(v.seen)}. ` : ''}Your messages wait at the relay for it.`, 'standby')
          : sr(`Standby: ${v.holder} sends and receives as you`, `This ${where} is a spare. Take the seat only if ${v.holder} is stopped or lost.`, 'standby');
      }
      return sr(`Seat: this ${where}`, `This ${where} sends and receives as you.${mode?.kind === 'full' ? ' Your key is sealed by the phone.' : ''}`, 'here', 'check');
    }
    if (!mode) return row({ start: icon('check'), title: 'Holds your identity', sub: 'Signs in as you. Your key is in this computer\'s identity file.', subCls: 'wrap' });
    if (mode.kind === 'remote') return row({ start: icon('device'), title: 'Controls a computer', sub: `${mode.via === 'relay' ? 'Over the relay. ' : ''}No key of yours on this phone.`, subCls: 'wrap' });
    if (mode.kind === 'full' && seat?.here === false) return row({ start: icon('device'), title: 'A spare', sub: `${seat.holder} sends and receives as you now. Take the seat only if that one is stopped or lost.`, subCls: 'wrap' });
    if (mode.kind === 'full') return row({ start: icon('check'), title: 'Holds your identity', sub: 'Signs in as you. Your key is sealed by the phone.', subCls: 'wrap' });
    return row({ start: icon('agent'), title: 'An agent of yours', sub: `It holds its own key${Number.isInteger(mode.worker) ? ` (worker ${mode.worker})` : ''}, vouched for by yours.`, subCls: 'wrap' });
  }
  screen('devices', { secret: () => backend === http }, () => {
    const here = h('div'), comp = h('div'), devs = h('div'), C = { r: null, say: null, done: null, asked: false };
    const D = devicesPart();
    mount(page({ title: 'Devices and computers', body: [here, comp, devs] }));
    S.leave = () => D.stop();
    const load = () => COMPUTERS.list().then((r) => { C.r = r; return refresh(); }, (e) => { C.r = null; C.say = e.check === 'not_remote' ? null : e; return refresh(); });
    const run = async (fn, after) => { C.say = null; C.done = null; try { const r = await fn(); if (!r?.reload) { after?.(r); await load(); } } catch (e) { C.say = e; await refresh(); } };
    return async () => {
      const v = backend.mode?.()?.kind === 'remote' ? null : await seatNow(), open = v && (v.state === 'standby' || v.state === 'free');
      put(here, sec(backend === http ? 'This computer' : 'This phone'), list(hereRow(v)),
        open && v.take === 'here' ? h('div', { class: 'pad' }, btn('Take the seat', () => seatTake(v), { kind: 'pri' })) : null,
        open && v.take === 'terminal' ? h('p', { class: 'help pad' }, `To take it here: sigelo-agent device seat take (it asks ${v.holder ?? 'the seat'}), or --force if that one is lost.`) : null,
        !v && LOCAL && S.snap?.me?.seat?.here === false ? h('div', { class: 'pad' }, btn('Take the seat', () => seatTake(), { kind: 'pri' })) : null);
      if (COMPUTERS && !C.asked) { C.asked = true; void load(); }
      if (COMPUTERS && C.r) {
        const { active, limit, computers } = C.r;
        const forget = async (c) => {
          if (!(await ask({ title: `Forget ${c.name}?`, text: `This phone drops its control key for it. The computer keeps the control until you revoke it there: ${REVOKE_CONTROL}`, yes: `Forget ${c.name}` }))) return;
          await run(() => COMPUTERS.forget(c.id), (r) => { C.done = `${c.name} forgotten on this phone. Revoke it on the computer too: ${r?.revoke ?? REVOKE_CONTROL}`; });
        };
        put(comp, sec('Computers this phone can control'), C.done ? h('div', { class: 'card warn' }, h('p', null, C.done)) : null, inlineError(C.say),
          list(computers.map((c) => row({ start: icon('device'), title: c.name, sub: computerSub(c), attrs: { 'data-computer': c.id },
            end: [c.id === active ? h('span', { class: 'ok' }, 'In use') : tbtn('Use', () => run(() => COMPUTERS.use(c.id))), tbtn('Forget', () => forget(c))] }))) ?? h('p', { class: 'help pad' }, 'No computer yet.'),
          h('div', { class: 'pad stack' }, btn('Connect a computer', () => run(() => COMPUTERS.add()), { ic: 'plus', disabled: computers.length >= limit }),
            h('p', { class: 'help' }, computers.length >= limit ? `At most ${limit} computers: forget one to add another.` : 'Each computer is paired once, by its code or QR.')));
      } else put(comp, C.say ? inlineError(C.say) : null);
      const move = h('details', { class: 'more pad' }, h('summary', null, 'Move signing in to another device'), h('p', { class: 'help' }, 'Only one device sends and receives as you at a time: the seat. To move it, open Sigelo there: on a standby that holds your identity, "Take the seat".'));
      if (backend === http) { put(devs, D.el, move); await D.update(); } else if (backend.mode?.()?.kind === 'full') put(devs, move);
    };
  });
  /** A computer's devices (DEVICES.md), carried from the old page: add online or offline, the list, this computer as the new device. */
  function devicesPart() {
    const adding = h('div', { class: 'pad stack' }), offline = h('div', { class: 'pad' }), lst = h('div'), joining = h('div', { class: 'pad stack' }), words = h('div');
    const name = input({ autocapitalize: 'none', maxlength: '20', placeholder: 'phone' }), myName = input({ autocapitalize: 'none', maxlength: '20', placeholder: 'device' });
    const D = { got: new Map(), count: 0, need: false, offline: null, timer: 0, result: null };
    const addDevice = (off) => act(() => backend.call('POST', '/api/devices/add', { name: name.value.trim(), ...(off && { offline: true }) }), (r) => { name.value = ''; if (off) showFrames(r); });
    function showFrames(r) {
      clearInterval(D.timer);
      D.offline = { ...r, at: 0 };
      const cv = h('div'), label = h('p', { class: 'help center' });
      const draw = async () => { const o = D.offline; if (!o?.frames) return; const c = await qrCanvas(o.frames[o.at]); put(cv, c ?? h('p', { class: 'mono' }, o.frames[o.at])); label.textContent = `Frame ${o.at + 1} of ${o.frames.length}`; };
      const next = () => { if (!D.offline?.frames) return; D.offline.at = (D.offline.at + 1) % D.offline.frames.length; void draw(); };
      put(offline, h('div', { class: 'card stack' }, h('p', null, `${r.name}: scan every frame on the device, any order (worker ${r.worker}).`), cv, label,
        h('div', { class: 'btns' }, btn('Next frame', next), btn('All scanned: show the words', wordsNow, { kind: 'pri' }))));
      void draw();
      if (r.frames.length > 1) D.timer = setInterval(next, 1000);
    }
    // The words never share the screen with the frames: those go first, and the words come once.
    async function wordsNow() {
      clearInterval(D.timer);
      const o = D.offline;
      D.offline = null;
      put(offline, h('p', { class: 'help' }, 'Getting the words…'));
      let w = null;
      try { w = (await backend.call('POST', '/api/devices/words', { id: o.id })).words; } catch (e) { put(offline, inlineError(e)); return; }
      put(offline, h('div', { class: 'card stack' }, h('p', null, `Type these on ${o.name} (shown once; never photograph them with the frames):`), fourWords(w.split(' ')),
        h('p', { class: 'mono' }, `It shows worker ${o.worker}, ${o.did}`), h('p', { class: 'help' }, 'Its invite lives 7 days: keep this page open (or come back) once the device is online, so its answer is read.'),
        btn('Typed: hide them', () => put(offline), { kind: 'pri' })));
      w = null;
    }
    const send = async (texts, typed) => {
      D.result = null;
      try {
        const r = await backend.call('POST', '/api/devices/scan', { texts, name: myName.value.trim() || 'device', ...(typed !== undefined && { words: typed }) });
        if (r.kind === 'offline' && r.state === 'frames') { D.count = r.count; scan.say(`${r.have} of ${r.count} frames; still missing ${r.missing.join(', ')}`); return false; }
        if (r.kind === 'offline' && r.state === 'words') { D.count = r.count; D.need = true; scan.say(`All ${r.count} frame(s) read.`); askWords(); return true; }
        D.result = r; D.got.clear(); D.need = false; put(words); scan.say('');
        if (r.kind === 'online') scan.say('Pairing with the giving side…');
        await poll();
        return true;
      } catch (e) { scan.say(''); S.note = e; await refresh(); return e.check !== 'device_frame'; }
    };
    const scan = scanner(async (t) => {
      const text = t.trim();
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
      put(words, h('div', { class: 'card stack' }, field('Type the words the giving screen shows (not shown here)', w), btn('Open', go_, { kind: 'pri' })));
      w.focus();
    }
    const el = h('div', null, sec('Add a device'),
      h('div', { class: 'pad stack' }, field('Its name', name, 'a-z, 0-9, _ and -. It becomes an agent of yours with its own key, vouched for 14 days and renewed. To give it your identity too, use a terminal: sigelo-agent device add --name <n> --full.'),
        h('div', { class: 'btns' }, btn('Add (online)', () => addDevice(false), { kind: 'pri' }), btn('Add offline', () => addDevice(true)))),
      adding, offline, sec('Your devices'), lst, h('div', { class: 'pad' }, btn('Send the list to every device', () => act(() => backend.call('POST', '/api/devices/sync')))),
      sec('This is the new device'), h('div', { class: 'pad stack' }, field('Name for this device', myName, 'Scan the QR the other screen shows: the online code, or every frame of an offline one.'), scan, words), joining);
    const update = async () => {
      const L = await backend.call('GET', '/api/devices').catch((e) => { S.note = e; return null; });
      if (!L) return;
      const cards = [];
      for (const a of L.adding) {
        const kids = [h('p', null, h('b', null, a.name), ` · worker ${a.worker} · ${STATE_SAYS[a.state] ?? a.state}`)];
        if (a.state === 'code') kids.push((await qrCanvas(a.qr)) ?? '', h('p', { class: 'mono' }, a.qr), h('p', null, 'or type ', h('b', { class: 'code sm' }, a.short), ' · ', countdown(a.exp), ' left, once'));
        else if (a.state === 'words') {
          kids.push(h('p', null, 'Do the device\'s four words read:'), a.words ? fourWords(a.words) : h('p', { class: 'help' }, '(not known yet)'),
            h('div', { class: 'btns' }, btn('They match: send its key', () => act(() => backend.call('POST', '/api/devices/confirm', { id: a.id, match: true })), { kind: 'pri' }),
              btn('They don\'t match', () => act(() => backend.call('POST', '/api/devices/confirm', { id: a.id, match: false })), { kind: 'danger' })));
        }
        if (a.check) kids.push(h('p', { class: 'warn' }, a.detail ?? a.check));
        cards.push(h('div', { class: 'card stack' }, kids));
      }
      put(adding, cards);
      const revoke = async (d, lost) => {
        const yes = await ask(lost ? { title: `${d.name} lost or stolen?`, text: `It is revoked and forgotten now${d.rank === 'full' ? '; it held your identity: the steps with your 25 words follow' : ''}.`, yes: `Revoke ${d.name} now` }
          : { title: `Revoke ${d.name}?`, text: 'It is told to delete its keys, and forgotten here when it answers.', yes: `Revoke ${d.name}` });
        if (!yes) return;
        void act(() => backend.call('POST', '/api/devices/revoke', { name: d.name, ...(lost && { lost: true }) }), (r) => {
          if (r.steps) S.note = { message: [...r.steps.now.map((x) => `Done: ${x}`), 'With your 25 words:', ...r.steps.words.map((x, i) => `${i + 1}. ${x}`)].join('\n') };
        });
      };
      put(lst, list(L.devices.map((d) => row({ start: icon('device'), title: d.name, attrs: { 'data-device': d.name },
        sub: [`worker ${d.worker}`, d.via === 'here' ? 'this machine' : null, d.rank === 'full' ? 'holds your identity' : null, d.revoked ? `revoked ${when(d.revoked)}` : d.paired ? 'paired' : 'not paired yet', `added ${when(d.added)}`].filter(Boolean).join(' · '),
        end: d.revoked || d.via === 'here' ? null : [tbtn('Revoke', () => revoke(d, false)), tbtn('Lost', () => revoke(d, true))] })))
        ?? h('p', { class: 'help pad' }, L.list ? 'None left.' : 'None yet: Add a device.'));
      const j = L.joining, r = D.result, out = [];
      if (j) {
        if (j.state === 'joining') out.push(h('p', null, 'Pairing with the giving side…'));
        if (j.state === 'words') out.push(h('div', { class: 'card stack' }, h('p', null, 'The giving screen asks whether its words read:'), j.words ? fourWords(j.words) : h('p', { class: 'help' }, '(waiting for the pairing)'), h('p', { class: 'help' }, 'Answer there; this device gets its key once you do.')));
        if (j.state === 'done') out.push(h('p', { class: 'ok' }, `✓ This device is worker ${j.worker ?? '?'} (${j.did}), in ${j.file}`));
        if (j.state === 'failed') out.push(h('div', { class: 'card warn' }, inlineError({ check: j.check, message: j.message, long: j.long })));
      }
      if (r?.kind === 'offline' && r.state === 'done') out.push(h('p', { class: 'ok' }, `✓ This device is worker ${r.worker} (${r.did}) of ${r.operator}, in ${r.file}${r.paired ? ', paired' : '; it pairs once the giving side is online'}. Check the DID against the giving screen.`));
      put(joining, out);
    };
    return { el, update, stop: () => { scan.stop(); clearInterval(D.timer); } };
  }

  // ================================================================ SETTINGS: this profile, this phone
  screen('settings', {}, () => {
    const body = h('div');
    mount(page({ title: 'Settings', body: [body] }));
    void loadMe().then(versionNow).then(lockState).then(transferSettingsNow).then(stayNow).then(pushNow).then(alertsNow).then(refresh);
    return () => {
      const me = S.snap?.me, n = S.profiles?.profiles?.length;
      put(body, sec(`This profile: ${profileName()}`),
        list(row({ compact: true, start: icon('wallet'), title: 'Wallet', sub: walletOn() ? 'On' : 'Off', chev: true, onclick: () => go('set-wallet') }),
          row({ compact: true, start: icon('shield'), title: 'Backup and recovery', sub: backupLine(), chev: true, onclick: () => go('set-backup') }),
          row({ compact: true, start: icon('send'), title: 'Relay', sub: me ? `${me.relay} · ${me.online ? 'connected' : 'not connected'}` : null, chev: true, onclick: () => go('set-relay') }),
          row({ compact: true, start: icon('chat'), title: 'Chats and history', chev: true, onclick: () => go('set-chats') }),
          row({ compact: true, start: icon('shield'), title: 'Privacy', sub: S.snap?.transfers ? `Files: ${ROUTE_WORD[S.transferSettings?.route ?? ROUTE_DEFAULT].toLowerCase()}` : null, chev: true, onclick: () => go('set-privacy') }),
          row({ compact: true, start: icon('bell'), title: 'Notifications', sub: [ALERT_WORD[N.alerts], wakeLine()].filter(Boolean).join(' · ') || null, chev: true, onclick: () => go('set-notify') })),
        sec(LOCAL || SHELL ? 'This phone' : 'This computer'),
        list(row({ compact: true, start: icon('lock'), title: 'Lock', sub: lockLine(), chev: true, onclick: () => go('set-lock') }),
          PROFILES ? row({ compact: true, start: icon('people'), title: 'Profiles', sub: n ? `${n} on this phone` : null, chev: true, onclick: () => go('profiles-manage') }) : null,
          row({ compact: true, start: icon('pen'), title: 'Appearance', sub: 'Theme and colour', chev: true, onclick: () => go('set-appearance') }),
          row({ compact: true, start: icon('info'), title: 'About', sub: versionLine(), chev: true, onclick: () => go('about') })),
        S.transferSettings?.camera ? h('div', { class: 'list' }, toggle('Keep location in photos', 'Off: where a photo was taken is removed before it goes', S.transferSettings.keep_location === true,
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
  const wakeLine = () => (S.push ? { builtin: 'Built in', app: 'Push app', off: 'Off' }[wakeMode()] : null);
  async function askNotify() {
    if (S.stay && !S.stay.notify) S.stay = await STAY.notifications(await ask({ title: 'Allow notifications?', text: S.stay.notifyBlocked ? 'So new messages can tell you. In the settings that open, switch on Notifications.' : 'So new messages can tell you.', yes: S.stay.notifyBlocked ? 'Open settings' : 'Allow', no: 'Not now', danger: false }));
  }
  async function setWake(mode) {
    if (mode === 'app' && S.push?.mode === 'app') return;
    S.push = await PUSH.set({ mode });
    if (mode === 'off') return;
    await askNotify();
    if (mode === 'builtin' && S.stay && !S.stay.exempt && !S.stay.asked) S.stay = await STAY.battery(await ask({ title: 'Let it run in the background?', text: 'Without this, Android may pause the connection to save battery.', yes: 'Allow', no: 'Not now', danger: false }));
  }
  const PUSH_SAYS = {
    registering: (n) => `Waiting for ${n}…`, ok: (n) => `Ready: ${n} wakes sigelo when a message waits.`, pick: () => 'Pick the push app to use.',
    failed: (n, r) => `${n} refused${r ? `: ${r}` : ''}. Pick it again, or use Built in.`, unregistered: (n) => `${n} dropped sigelo. Pick it again.`, unavailable: (n) => `${n} is not reachable now; it retries by itself.`,
  };
  const BUILTIN_SAYS = { registering: 'Connecting…', ok: 'Ready: sigelo wakes when a message waits.', unavailable: 'Not connected now; it retries by itself.', failed: (r) => `Push failed${r ? `: ${r}` : ''}.` };
  const RELAY_SAYS = { pending: 'Relay: told at the next connection.', registered: 'Relay: registered.', unsupported: 'Your relay does not take push yet: messages arrive when you open the app.', off: 'Relay: removed.' };
  // First run (2026-11-25: notices were missed): with Built in the mode, the battery exemption asked once, with the same
  // line why, once the app is open (no lock, no other sheet); asked is the shell's, kept for the phone, so never again. A
  // refusal leaves Settings' row, nothing else.
  let batteryAsked = false;
  async function batteryFirstRun() {
    if (batteryAsked || !STAY || !PUSH || S.sheet || L.locked) return;
    batteryAsked = true;
    await stayNow(); await pushNow();
    if (S.push?.mode !== 'builtin' || !S.stay || S.stay.exempt || S.stay.asked) return;
    S.stay = await STAY.battery(await ask({ title: 'Let it run in the background?', text: 'Without this, Android may pause the connection to save battery.', yes: 'Allow', no: 'Not now', danger: false }));
  }
  const relayLine = (R) => (R?.state === 'refused' ? `The relay refused it. ${plain({ check: R.code, message: R.detail })}` : RELAY_SAYS[R?.state] ?? null);
  const pushBlock = () => {
    const P = S.push;
    if (!P) return null;
    if (P.mode === 'builtin') {
      const said = BUILTIN_SAYS[P.state], line = typeof said === 'function' ? said(P.reason) : said ?? '';
      return h('div', { class: 'pad stack', 'data-push': P.state }, h('p', { class: 'help' }, line), P.state === 'ok' && relayLine(P.relay) ? h('p', { class: 'help' }, relayLine(P.relay)) : null);
    }
    const name = P.distributors.find((d) => d.id === P.distributor)?.name ?? 'the push app';
    if (P.state === 'none') {
      return h('div', { class: 'card warn stack', 'data-push': 'none' }, h('p', null, h('b', null, 'No push app on this phone.')),
        h('p', { class: 'help' }, 'Install ntfy (F-Droid), and in its settings set the server to push.sigelo.ai, or your own. Or use Built in.'));
    }
    return [P.distributors.length > 1 ? [sec('Push app'), radios('Push app', P.distributors.map((d) => [d.id, d.name]), P.distributor, (v) => act(async () => { S.push = await PUSH.set({ mode: 'app', distributor: v }); }))] : null,
      h('div', { class: 'pad stack', 'data-push': P.state }, h('p', { class: 'help' }, PUSH_SAYS[P.state]?.(name, P.reason) ?? ''), P.state === 'ok' && relayLine(P.relay) ? h('p', { class: 'help' }, relayLine(P.relay)) : null)];
  };
  screen('set-notify', {}, () => {
    const body = h('div');
    mount(page({ title: 'Notifications', body: [body] }));
    void stayNow().then(pushNow).then(alertsNow).then(refresh);
    // A standby (multi-device, GET /api/seat: standby reading through <A>; 2026-12-05): said in one line.
    let seat = null;
    if (backend.mode?.()?.kind !== 'remote') void seatNow().then((v) => { seat = v; return refresh(); });
    // "Alert me about" (2026-11-27, the Owner: one place): the system notifications and the in-app banner alike; per chat, Notifications.
    const setAlerts = (v) => act(() => backend.call('POST', '/api/settings', { alerts: v }), (x) => { N.alerts = x.alerts ?? v; N.alertsAt = Date.now(); if (N.alerts !== 'none') void notifyAsk(); });
    return () => {
      const mode = wakeMode();
      const standby = seat?.state === 'standby' && seat.reads ? h('p', { class: 'help pad', 'data-standby': '' }, `This ${backend === http ? 'computer' : 'phone'} is a standby: messages arrive through ${seat.holder} and only while it is online.`) : null;
      put(body, noteCard(), standby, sec('Alert me about'),
        N.alerts ? radios('Alert me about', [['all', 'Everyone'], ['people', 'People only', 'Not agents'], ['none', 'Nobody', 'Messages still come, with a count']], N.alerts, setAlerts) : h('p', { class: 'pad help' }, 'Loading…'),
        h('p', { class: 'help pad' }, 'The sender\'s name only, never the text. To quiet one chat: Notifications, in its settings.'),
        PUSH ? [sec('When sigelo is not on the screen'),
        radios('Push', [['builtin', 'Built in', 'Wakes sigelo when a message waits, even after you swipe it away. Shows a small notification.'],
          ['app', 'Push app', 'Your push app (such as ntfy) wakes sigelo instead.'],
          ['off', 'Off', 'Messages arrive when you open the app.']], mode, (v) => act(() => setWake(v))),
        mode !== 'off' ? [pushBlock(), stayRows(mode)] : null,
        mode !== 'off' ? h('p', { class: 'help pad' }, 'The relay learns which push service you use; it sends no content.') : null] : null);
    };
  });
  const stayRows = (mode) => (S.stay ? [
    !S.stay.notify ? list(row({ compact: true, title: 'Notifications are off', sub: S.stay.notifyBlocked ? 'Messages arrive, but nothing tells you. Tap, then switch on Notifications.' : 'Messages arrive, but nothing tells you. Tap to turn them on.', onclick: () => act(async () => { S.stay = await STAY.notifications(true); }) })) : null,
    // The messages channel set to silent in Android (2026-12-05: "notifications active" but nothing heard): said, its tap opens that channel's page.
    S.stay.notify && S.stay.notifyQuiet ? list(row({ compact: true, title: 'Notifications are silent', sub: 'Android shows them without sound or banner. Tap, then set Sigelo\'s messages to make sound.', onclick: () => act(async () => { S.stay = await STAY.notifications(true); }) })) : null,
    mode === 'builtin' && !S.stay.exempt ? list(row({ compact: true, title: 'Battery saving may pause it', sub: 'Android may cut the connection while the phone sleeps. Tap to let it run.', onclick: () => act(async () => { S.stay = await STAY.battery(true); }) })) : null] : null);
  const backupLine = () => [SEC.st?.kept ? '25 words kept here, locked' : '25 words on paper', S.me?.recovery === 'set' ? 'recovery key set' : S.me ? 'no recovery key' : null].filter(Boolean).join(' · ');

  // Settings → Wallet: the switch (this profile's, in its settings), a local price (opt-in, with what
  // it tells whom) and its currency, the Monero node, the wallet service, the approvers; the recovery fact.
  screen('set-wallet', {}, () => {
    const body = h('div');
    mount(page({ title: 'Wallet', body: [body] }));
    const cur = select('Currency', CURRENCIES.map(([c, n]) => [c, `${c} · ${n}`]), 'EUR');
    cur.addEventListener('change', () => act(() => backend.call('POST', '/api/settings', { currency: cur.value }), () => { S.priceAt = 0; if (S.snap?.me?.wallet) S.snap.me.wallet.currency = cur.value; void priceNow(); }));
    let say = null;
    return async () => {
      const on = walletOn(), w = S.snap?.me?.wallet, v = on ? await walletNow() : null, here = v && v.where !== 'none';
      if (on && !w?.currency) cur.value = regionCurrency(); else if (w?.currency && document.activeElement !== cur) cur.value = w.currency;
      const K = on && here ? await keeperNow() : null, ks = keeperHere()?.keepers ?? [];
      const svc = walletReady()?.service, svcText = !here ? null : svc ? (svc.kind === 'keeper' ? `The keeper's wallet${ks.length > 1 ? ` (${svc.keeper})` : ''} · account ${svc.account}` : `${svc.url} · account ${svc.account}`) : 'Not chosen';
      const nodeText = !here ? null : v?.node ? `${v.node} · ${syncWords() ?? ''}` : 'None set';
      const appr = ks.length ? (ks.some((k) => k.me_approver) ? `You${ks.reduce((n, k) => n + k.approvers.filter((d) => d !== S.snap?.me?.did).length, 0) ? ' and others' : ''}` : `${ks.reduce((n, k) => n + k.approvers.length, 0)} · not you`) : null;
      put(body, inlineError(say), h('div', { class: 'list' }, toggle(`Wallet for ${profileName()}`, on ? 'On' : 'Off', on, (x) => { say = null; void setWallet(x).catch((e) => { say = e; }).then(refresh); })),
        h('div', { class: 'pad' }, h('p', { class: 'help' }, LOCAL && !SHELL && v?.where === 'none' ? 'On: a Wallet tab and Pay in chats. This phone has no wallet yet: your balance, Receive and Send are on the computer\'s page.'
          : 'On: a Wallet tab with your balance, receive, send and history, and Pay in chats. The page keeps your wallet up to date while it shows it.'),
          h('p', { class: 'help' }, 'Off: no wallet tab and no wallet syncing. Your agents\' allowances keep working.')),
        on && here ? [h('div', { class: 'list' },
          toggle('Show a local price', 'Fetches the Monero price from the network. Off keeps the app fully private.', w?.prices === true,
            (x) => act(() => backend.call('POST', '/api/settings', { prices: x, ...(x && !w?.currency && { currency: cur.value }) }), () => { S.priceAt = 0; S.price = null; if (S.snap?.me?.wallet) Object.assign(S.snap.me.wallet, { prices: x, currency: w?.currency ?? cur.value }); void priceNow(); })),
          w?.prices ? h('div', { class: 'row' }, h('span', { class: 'mid' }, h('label', { for: cur.id || (cur.id = `f${++fid}`) }, h('b', null, 'Currency')), h('small', null, w.currency ? 'Your choice' : LOCAL || SHELL ? 'From your phone\'s region' : 'From your region')), cur) : null),
          w?.prices ? h('p', { class: 'help pad' }, `Prices come from ${S.price?.source ?? 'CoinGecko'} through this ${backend === http ? 'computer' : 'computer\'s page'}: it learns that a price was asked, and from which address on the internet; never your wallet, balance or payments. Asked at most every 10 minutes.`,
            S.price?.at ? ` Last price ${hhmm(S.price.at)}${S.price.stale ? ' (it didn\'t answer since)' : ''}.` : S.price?.error ? ' It doesn\'t answer right now.' : '') : null,
          list(row({ compact: true, title: 'Monero node', sub: nodeText, chev: true, onclick: () => go('set-node') }),
            row({ compact: true, title: 'Wallet service', sub: svcText, chev: true, onclick: () => go('set-service') }),
            appr !== null ? row({ compact: true, title: 'Approvers', sub: appr, chev: true, onclick: () => go('set-approvers') }) : null),
          lockKind() ? list(row({ compact: true, title: 'Ask for the lock above', sub: payLimit() === '0' ? 'Every payment' : `${xmr(payLimit())} XMR`, chev: true, onclick: () => go('set-lock') })) : null,
          h('div', { class: 'pad stack' }, h('p', { class: 'help' }, RECOVERY), btn('Open Wallet', () => home('wallet'), { kind: 'pri' }))]
          : on ? [walletAway(v)] : null);
      void K;
    };
  });
  // The 16 currencies of the mock; the first choice follows the region of the page's language (EUR when it names none).
  const CURRENCIES = [['EUR', 'Euro'], ['USD', 'US dollar'], ['GBP', 'Pound sterling'], ['CHF', 'Swiss franc'], ['RON', 'Romanian leu'], ['JPY', 'Japanese yen'], ['CAD', 'Canadian dollar'], ['AUD', 'Australian dollar'],
    ['SEK', 'Swedish krona'], ['NOK', 'Norwegian krone'], ['DKK', 'Danish krone'], ['PLN', 'Polish złoty'], ['CZK', 'Czech koruna'], ['HUF', 'Hungarian forint'], ['BRL', 'Brazilian real'], ['INR', 'Indian rupee']];
  const REGION = { US: 'USD', GB: 'GBP', CH: 'CHF', LI: 'CHF', RO: 'RON', JP: 'JPY', CA: 'CAD', AU: 'AUD', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', BR: 'BRL', IN: 'INR' };
  const regionCurrency = () => REGION[String(globalThis.navigator?.language ?? '').split('-')[1]?.toUpperCase() ?? ''] ?? 'EUR';

  // Settings → Wallet → Monero node (the relay picker's look): the node your wallet reads the chain from; tap to use, hold to remove.
  screen('set-node', {}, () => {
    const N = { list: null, say: null, busy: null };
    const body = h('div'), addIn = input({ autocapitalize: 'none', maxlength: '255', placeholder: 'node.example.org:18089' });
    mount(page({ title: 'Monero node', body: [body] }));
    const load = async () => { try { N.list = await backend.call('GET', '/api/wallet/nodes'); } catch (e) { N.say = e; } await refresh(); };
    const run = async (b, what) => { N.busy = what; N.say = null; await refresh(); try { N.list = await backend.call('POST', '/api/wallet/node', b); S.walletAt = 0; } catch (e) { N.say = e; } N.busy = null; await refresh(); };
    const add = () => { const v = addIn.value.trim(); if (!v) return; sheetDone = true; void closeSheet().then(() => run({ add: v }, v)); };
    let sheetDone = false;
    const addSheet = () => { sheetDone = false; addIn.value = ''; sheet({ title: 'Add a node', lead: 'host:port of a Monero node, yours or one you trust. It is tested before it is added.', body: [h('div', { class: 'pad stack' }, field('Node', addIn), btn('Add', add, { kind: 'pri' }))] }); addIn.focus?.(); };
    void load();
    return () => {
      if (!walletOn()) { put(body, empty('Wallet is off', 'Turn it on in Settings → Wallet.')); return; }
      const rows = (N.list?.nodes ?? []).map((n) => longPress(row({ compact: true, start: h('span', { class: `dot${n.ok ? (n.behind > 2 ? ' warn' : '') : ' off'}` }), title: n.url, attrs: { 'data-node': n.url },
        sub: [n.ok ? (n.behind > 2 ? `${n.behind} blocks behind` : 'up to date') : 'doesn\'t answer', n.in_use ? 'in use' : null, n.from === 'keeper' ? 'the keeper\'s' : null, N.busy === n.url ? 'checking…' : null].filter(Boolean).join(' · '),
        end: n.in_use ? icon('check') ?? '✓' : null, onclick: () => (n.in_use ? undefined : run({ use: n.url }, n.url)) }),
        () => { if (n.from === 'added') void ask({ title: `Remove ${n.url}?`, text: 'It leaves this list. Your wallet keeps the node it uses until you choose another.', yes: 'Remove', no: 'Keep' }).then((y) => y && run({ remove: n.url }, n.url)); }));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, 'The server your wallet reads the Monero chain from. Tap to use, hold to remove one you added.')), inlineError(N.say),
        N.list ? (rows.length ? h('div', { class: 'list' }, rows) : h('p', { class: 'help pad' }, 'No node yet: add one.')) : h('p', { class: 'help pad', role: 'status' }, 'Asking the nodes…'),
        h('div', { class: 'pad' }, btn('Add a node', addSheet, { ic: 'plus' })));
    };
  });

  // Settings → Wallet → Wallet service: the wallet program (monero-wallet-rpc) on this computer and your account in it:
  // a keeper's (never an agent's account), or another one on this computer.
  screen('set-service', {}, () => {
    const V = { s: null, say: null, busy: false };
    const body = h('div'), url = input({ autocapitalize: 'none', placeholder: 'http://127.0.0.1:18083/json_rpc' }), login = input({ autocapitalize: 'none', type: 'password', placeholder: 'user:password' }), acct = input({ inputmode: 'numeric', value: '0' });
    mount(page({ title: 'Wallet service', body: [body] }));
    const load = async () => { try { V.s = await backend.call('GET', '/api/wallet/services'); } catch (e) { V.say = e; } await refresh(); };
    const run = async (b) => { V.busy = true; V.say = null; await refresh(); try { V.s = await backend.call('POST', '/api/wallet/service', b); S.wallet = null; S.walletAt = 0; toast('Saved'); } catch (e) { V.say = e; } V.busy = false; await refresh(); };
    void load();
    return () => {
      if (!walletOn()) { put(body, empty('Wallet is off', 'Turn it on in Settings → Wallet.')); return; }
      if (!V.s) { put(body, inlineError(V.say), V.say ? null : h('p', { class: 'help pad', role: 'status' }, 'Asking the wallets on this computer…')); return; }
      const c = V.s.current;
      const keeperBlock = (k) => [sec(V.s.keepers.length > 1 ? `The keeper's wallet (${k.keeper})` : 'The keeper\'s wallet'),
        k.error ? h('div', { class: 'card warn' }, h('p', null, 'It doesn\'t answer.'), h('p', { class: 'help' }, k.error)) : null,
        k.accounts.length ? h('div', { class: 'list', role: 'radiogroup', 'aria-label': `Accounts of ${k.keeper}` }, k.accounts.map((a) => {
          const r = h('input', { type: 'radio', name: `acct-${k.keeper}`, value: String(a.index), checked: c?.keeper === k.keeper && c.account === a.index, disabled: a.held !== null, 'aria-label': `Account ${a.index}` });
          r.addEventListener('change', () => { if (r.checked) void run({ keeper: k.keeper, account: a.index }); });
          return h('label', { class: 'row compact' }, r, h('span', { class: 'mid' }, h('b', null, `Account ${a.index}${a.label ? ` · ${a.label}` : ''}`), h('small', null, a.held ? `${a.held}'s allowance: not yours` : `${xmr4(a.balance)} XMR`)));
        })) : null,
        k.error ? null : h('div', { class: 'pad' }, btn('Make an account for you', () => run({ keeper: k.keeper, new_account: true }), { ic: 'plus', disabled: V.busy }),
          h('p', { class: 'help' }, 'A new account in the keeper\'s wallet: the same 25 words restore it with every agent\'s.'))];
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, 'The Monero wallet program on this computer your Wallet uses, and your account in it. An agent\'s account is its allowance, never yours.')),
        inlineError(V.say), V.s.unreadable ? h('div', { class: 'card warn' }, h('p', null, 'This page can\'t read the keeper here.'), h('p', { class: 'help' }, V.s.unreadable)) : null,
        V.s.keepers.map(keeperBlock),
        sec('Another wallet program'), h('div', { class: 'pad stack' }, h('p', { class: 'help' }, V.s.rpc ? `In use: ${V.s.rpc.url}` : 'A monero-wallet-rpc you run on this computer, with your own wallet.'),
          field('Its address', url, 'On this computer only: 127.0.0.1.'), field('Its login (optional)', login, 'As --rpc-login: user:password.'), field('Your account', acct),
          btn(V.busy ? 'Checking…' : 'Use it', () => run({ url: url.value.trim(), login: login.value, account: Number(acct.value) || 0 }), { disabled: V.busy })),
        c?.chosen ? h('div', { class: 'pad' }, btn('Back to the default', () => run({ default: true }), { kind: 'ghost' })) : null);
    };
  });

  // Settings → Wallet → Approvers (pass 3's list, here for every keeper): who may approve an agent's payment above its limit.
  screen('set-approvers', {}, () => {
    S.keeperAt = 0;
    const body = h('div');
    mount(page({ title: 'Approvers', body: [body] }));
    const save = (k, list_) => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, approvers: list_ }), () => { S.keeperAt = 0; toast('Saved'); });
    const addSheet = (k) => {
      const people = allContacts().filter((c) => !c.local && !k.approvers.includes(c.current_did ?? c.did));
      sheet({ title: 'Add an approver', lead: 'They answer your agents\' payments above a limit, with their own key.', body: [list(people.map((c) => row({ compact: true, start: avatar(kindOf(c), c.name), title: c.name,
        onclick: () => { void closeSheet().then(() => save(k, [...k.approvers, c.current_did ?? c.did])); } }))) ?? h('p', { class: 'help pad' }, 'No contacts yet: pair with them first.')] });
    };
    return async () => {
      await keeperNow();
      const ks = keeperHere()?.keepers ?? [];
      if (!ks.length) { put(body, h('div', { class: 'pad' }, keeperAway(S.keeper) ?? empty('No keeper here', 'Approvers belong to a keeper on this computer.'))); return; }
      put(body, noteCard(), ks.map((k) => [ks.length > 1 ? sec(`Keeper ${k.id}`) : null, h('div', { class: 'list' },
        toggle('I approve its agents\' payments', 'You answer under Agents → Needs you.', k.me_approver, (on) => act(() => backend.call('POST', '/api/keeper/approvers', { keeper: k.id, me: on }), () => { S.keeperAt = 0; }))),
        list(k.approvers.filter((d) => d !== S.snap?.me?.did).map((d) => row({ compact: true, title: contactBy(d)?.name ?? allContacts().find((c) => c.current_did === d)?.name ?? `${d.slice(0, 20)}…`, sub: 'Another approver',
          end: tbtn('Remove', () => save(k, k.approvers.filter((x) => x !== d))) }))),
        h('div', { class: 'pad' }, btn('Add from contacts', () => addSheet(k), { ic: 'plus' }))]),
        h('p', { class: 'help pad' }, 'Kept by the keeper on this computer, which uses a change from its next payment.'));
    };
  });

  // The relay (Monerujo's node picker): the relays known, the one in use marked; tap to use, hold to edit; a typed one
  // is tested (POST /api/relays/test) before it is taken.
  function longPress(el, fn) {
    let t = 0, fired = false;
    const stop = () => { clearTimeout(t); t = 0; };
    el.addEventListener('pointerdown', () => { fired = false; t = setTimeout(() => { fired = true; fn(); }, 600); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, stop);
    el.addEventListener('contextmenu', (ev) => { ev.preventDefault(); stop(); if (!fired) { fired = true; fn(); } });
    // The click after a long press is not a tap.
    el.addEventListener('click', (ev) => { if (fired) { ev.stopImmediatePropagation(); fired = false; } }, true);
    return el;
  }
  screen('set-relay', {}, () => {
    const R = { s: null, list: null, tests: new Map(), say: null, adding: false };
    const body = h('div'), custom = input({ autocapitalize: 'none', maxlength: '255', placeholder: 'relay.example.org' }), addBox = h('div', { class: 'pad stack' });
    const customField = field('Another relay', custom, 'A host name, or its wss:// or mqtts:// address.'), tested = h('p', { class: 'help' });
    mount(page({ title: 'Relay', body: [body, addBox] }));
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
      try { R.s = await backend.call('POST', '/api/settings', { relay: host }); toast('Saved. New codes use it; your own connection moves at the next start.'); } catch (e) { R.say = e; }
      await refresh();
    };
    const said = (host) => {
      const t = R.tests.get(host);
      if (!t) return null;
      if (t.busy) return 'testing…';
      return t.ok ? h('span', { class: 'ok' }, `answers · ${t.ms} ms${t.retention_days ? ` · keeps messages ${t.retention_days} days` : ''}`) : h('span', { class: 'warn' }, `No answer: ${t.detail ?? ''}`);
    };
    backend.call('GET', '/api/settings').then((x) => { R.s = x; return refresh(); }, (e) => { R.say = e; return refresh(); });
    const erase = () => sheet({ title: 'Delete my data at the relay', body: [h('div', { class: 'pad stack' }, h('p', { class: 'mono' }, S.me?.erase ?? ''), btn('Done', () => closeSheet(), { kind: 'pri' }))] });
    return () => {
      const s = R.s, me = S.snap?.me;
      if (!s) { put(body, inlineError(R.say) ?? h('p', { class: 'pad help' }, 'Loading…')); return; }
      const current = s.fixed ?? s.relay, seen = new Set(), rows = [];
      const add = (host, sub) => {
        if (!host || seen.has(host)) return;
        seen.add(host);
        const inUse = host === current, t = said(host);
        rows.push(longPress(row({ compact: true, start: h('span', { class: `dot${inUse ? '' : ' off'}` }), title: host, attrs: { 'aria-pressed': String(inUse), 'data-relay': host },
          sub: [inUse ? (me?.online ? 'connected · in use' : 'in use') : sub, t ? [' · ', t] : null], end: inUse ? icon('check') : null,
          onclick: s.fixed ? undefined : () => (inUse ? undefined : use(host)) }), () => { custom.value = host; R.adding = true; void refresh(); custom.focus?.(); }));
      };
      // The relays added here (GET /api/settings added): still listed once another is in use.
      add(current, 'in use'); add(s.default, 'the default');
      for (const x of s.added ?? []) add(x, 'added');
      for (const x of R.list ?? []) add(x.host, [x.tier, x.note].filter(Boolean).join(' · '));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, `The server that passes on your messages. It can't read them. It keeps undelivered ones for ${me?.retention_days ?? S.me?.retention_days ?? 14} days.`)),
        s.fixed ? h('div', { class: 'card' }, h('p', null, `SIGELO_RELAY on this computer sets ${s.fixed}: it wins over the choice here.`)) : null,
        h('div', { class: 'list' }, rows), inlineError(R.say),
        s.fixed ? null : h('div', { class: 'pad stack' },
          R.list === null ? btn('Show the public list', async () => { try { R.list = (await backend.call('GET', '/api/relays')).relays; } catch (e) { R.list = []; R.say = e; } await refresh(); }) : null,
          R.adding ? null : btn('Add a relay', () => { R.adding = true; void refresh(); custom.focus?.(); }, { ic: 'plus' }),
          btn('Delete my data at the relay', erase, { kind: 'ghost' }),
          h('p', { class: 'help' }, 'Tap a relay to use it; hold one to edit it. A 12-character code names its own relay, whatever this says.')));
      put(tested, said(norm()));
      put(addBox, R.adding && !s.fixed ? [customField, tested,
        h('div', { class: 'btns' }, btn('Test', () => test(norm())), btn('OK', async () => { const host = norm(), t = R.tests.get(host); if ((t?.ok ? t : await test(host)).ok) { custom.value = ''; R.adding = false; await use(host); } }, { kind: 'pri' }))] : null);
    };
  });

  screen('set-chats', {}, () => {
    const body = h('div');
    mount(page({ title: 'Chats and history', body: [body] }));
    const clear = async () => {
      if (await ask({ title: 'Clear all chat history?', text: `Every message kept on this ${LOCAL || SHELL ? 'phone' : 'computer'} is deleted. Your contacts stay.`, yes: 'Clear history', no: 'Keep history' })) {
        void act(() => backend.call('POST', '/api/history/clear'), () => toast('History cleared.'));
      }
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
        st ? [sec('New people\'s messages'), radios('New people\'s messages', TIERS, st.new_tier ?? 'friend', (v) => set({ new_tier: v })),
          h('div', { class: 'list' }, toggle('Show when I\'m online', 'to new people', st.new_presence === true, (v) => set({ new_presence: v }))),
          h('div', { class: 'list' }, toggle('Send seen receipts', st.seen_receipts !== false ? 'They see ✓✓ once you have read their messages' : 'Off: they see one tick, never when you read', st.seen_receipts !== false, (v) => set({ seen_receipts: v })))]
          : C.say ? null : h('p', { class: 'pad help' }, 'Loading…'),
        inlineError(C.say),
        h('div', { class: 'pad' }, btn('Clear all chat history…', clear, { kind: 'danger' })));
    };
  });

  // ---- Settings → Privacy (UX review 10): how files go, for everyone (the route: through the relay, direct, Tor), the
  // people with a choice of their own (set on their page, under More), and "Always relay my media" for calls too.
  screen('set-privacy', {}, () => {
    const body = h('div');
    mount(page({ title: 'Privacy', body: [body] }));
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
        st ? [sec('How files go'), radios('How files go', routeChoices(daemon || route === 'tor'), route, (v) => run(() => backend.call('POST', '/api/transfers/settings', { route: v }))),
          h('p', { class: 'pad help' }, 'For everyone. Your own agents: always direct. A person can have their own: their page, under More.'),
          mine.length ? [sec('Their own choice'), list(mine.map(([did, r]) => row({ compact: true, title: contactBy(did).name, sub: ROUTE_WORD[r], attrs: { 'data-route': did },
            end: tbtn('Default', () => run(() => backend.call('POST', '/api/transfers/direct', { contact: did, route: null }))) })))] : null,
          daemon ? h('div', { class: 'list' }, toggle('Tor when there is no direct path', 'Your address stays hidden', !!st.tor, (v) => run(() => backend.call('POST', '/api/transfers/settings', { tor: v })))) : null,
          !st.direct_available && !st.pick ? h('p', { class: 'pad warn' }, 'Direct is not available here: install sigelo-transfer beside sigelo-agent.') : null] : null,
        // "Always relay my media" (THREAT-MODEL.md §2.20): per profile; calls and direct transfers only through the relay host.
        P.s && typeof P.s.relay_media === 'boolean' ? [sec('Calls'), h('div', { class: 'list' }, toggle('Always relay my media', P.s.relay_media
          ? 'Contacts never learn this device\'s addresses. Calls go through the relay host, large transfers are slower; the host sees that you connected and how much, not what.'
          : 'Off: calls and transfers go direct when they can, and the contact sees this device\'s addresses', P.s.relay_media, (v) => run(() => backend.call('POST', '/api/settings', { relay_media: v }))))] : null,
        !P.s && !P.say ? h('p', { class: 'pad help' }, 'Loading…') : null);
    };
  });

  screen('set-appearance', {}, () => {
    const body = h('div');
    mount(page({ title: 'Appearance', body: [body] }));
    const set = (k, v) => { prefs.set(k, v); applyLook(); void refresh(); };
    return () => {
      const L = look();
      put(body, h('div', { class: 'pad' }, h('div', { class: 'preview', 'aria-hidden': 'true' }, avatar('agent', 'scout'), h('span', { class: 'mid' }, h('b', null, 'scout'), h('small', null, 'Found 3 flights')), h('span', { class: 'count' }, '2'), h('span', { class: 'tb' }, 'Open'))),
        sec('Theme'), radios('Theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], L.theme, (v) => set('theme', v === 'system' ? null : v)),
        sec('Colour'), radios('Colour', [['teal', 'Teal'], ['seal', 'Seal (the sigelo.io colours)']], L.colour, (v) => set('colour', v === 'seal' ? null : v)));
    };
  });

  screen('about', {}, () => {
    const body = h('div');
    mount(page({ title: 'About', body: [body] }));
    void loadMe().then(versionNow).then(refresh);
    // The app (sigeloLocal.powEngine): where its proof of work runs, the line that tells a phone's WebView worked.
    if (typeof LOCAL?.powEngine === 'function') Promise.resolve().then(() => LOCAL.powEngine()).then((e) => { S.powEngine = e; }, () => { S.powEngine = null; }).then(refresh);
    return () => {
      const m = S.me, me = S.snap?.me, off = me?.clock_offset;
      const kv = (k, v) => (v === null || v === undefined || v === '' ? null : h('div', { class: 'kv' }, h('span', null, k), h('span', null, v)));
      put(body, h('div', { class: 'pad' }, h('p', { class: 'wordmark' }, 'Sigelo'), h('p', { class: 'lead' }, `${versionLine()} · experimental`)),
        h('details', { class: 'more pad', open: true }, h('summary', null, 'Technical details'), h('div', { class: 'list' },
          m ? h('div', { class: 'kv' }, h('span', null, 'Identity'), h('span', { class: 'mono' }, m.did)) : null,
          m ? row({ compact: true, title: 'Copy the identity', onclick: () => copy(m.did) }) : null,
          kv('Held as', holdsLine()),
          kv('Key', !m ? null : m.key === 'browser' ? 'sealed in this app\'s storage' : m.key === 'keychain' ? 'sealed in this machine\'s keyring' : 'in the identity file, not sealed'),
          kv('Clock', off === null || off === undefined ? 'not checked' : Math.abs(off) > 60 ? `${Math.abs(off)} s ${off < 0 ? 'ahead' : 'behind'}` : 'right'),
          kv('Relay keeps messages', m ? `${m.retention_days} days` : null),
          kv('Proof of work', { wasm: 'WebAssembly in a Worker', js: 'JavaScript in a Worker' }[S.powEngine] ?? (S.powEngine === null ? 'unavailable' : null)),
          m?.restored ? kv(m.restored.created ? 'Created' : 'Restored from 25 words', m.restored.on) : null)),
        // The app's page started again (the Android app's action bar menu had it): where the page is the app (sigeloLocal).
        typeof LOCAL?.reload === 'function' ? h('div', { class: 'list' }, row({ compact: true, title: 'Reload the app', sub: 'If a screen looks stuck', onclick: () => { Promise.resolve().then(() => LOCAL.reload()).catch(() => toast('Could not reload.')); } })) : null,
        sec('Licence and links'),
        h('div', { class: 'list' }, kv('Licence', 'AGPL-3.0: free to use, change and share; changes you share stay open'),
          h('a', { class: 'row compact', href: 'https://sigelo.io/', target: '_blank', rel: 'noopener noreferrer' }, h('span', { class: 'mid' }, h('b', null, 'sigelo.io'), h('small', null, 'How it works'))),
          h('a', { class: 'row compact', href: 'https://github.com/csigelo/sigelo-apps', target: '_blank', rel: 'noopener noreferrer' }, h('span', { class: 'mid' }, h('b', null, 'Source code'), h('small', null, 'github.com/csigelo/sigelo-apps')))));
    };
  });

  // Profiles (apps/android/README.md): several identities in one app, the active one open; the chip's sheet switches.
  // The four words said once, here (UX review 12): what they are for, in one sentence.
  const WORDS_LINE = () => h('p', { class: 'help pad', 'data-words-line': '' }, 'Your four words: people compare them with theirs to know it is really you.');
  async function openProfiles() {
    if (!PROFILES) {
      sheet({ title: 'Profiles', lead: 'This page is one identity. Profiles are in the phone app.', body: [list(row({ start: h('span', { class: 'dot' }), title: profileName(), sub: wordsLine(myWords()), end: icon('check') })), WORDS_LINE()] });
      return;
    }
    await Promise.all([loadProfiles(), walletNow()]);
    const P = S.profiles, say = h('div', { class: 'pad' });
    // The balance of the profile in use (Wallet on: its sync, greyed out of sync); another profile's wallet is its own page's, said on or off only.
    const walletEnd = (p) => {
      if (p.id !== P.active) return prefs.get(`wallet:${p.did}`) === 'on' ? 'Wallet on' : 'Wallet off';
      if (!walletOn()) return 'Wallet off';
      const b = walletReady()?.balance;
      return b ? h('span', { class: b.current ? null : 'stale', 'data-bal': '' }, `${xmr4(b.total)} XMR`) : 'Wallet on';
    };
    const run = async (fn) => { put(say); try { await fn(); } catch (e) { put(say, inlineError(e)); } };
    const full = P.profiles.length >= (P.limit ?? 8);
    sheet({ title: 'Profiles', lead: 'Each one is a separate identity with its own chats, agents and wallet.', body: [inlineError(P.error),
      list(P.profiles.map((p) => row({ start: h('span', { class: `dot${p.id === P.active ? '' : ' off'}` }), title: profLabel(p, P.profiles), attrs: { 'data-profile': p.id },
        sub: [p.words ? wordsLine(p.words) : p.kind ? null : 'Not set up yet', p.kind === 'remote' ? 'A computer\'s page' : null].filter(Boolean).join(' · '),
        end: [p.kind === 'words' ? walletEnd(p) : null, p.id === P.active ? h('span', { class: 'ok', 'aria-label': 'In use' }, icon('check') ?? '✓') : null],
        onclick: p.id === P.active ? () => closeSheet() : () => run(() => PROFILES.use(p.id)) }))), WORDS_LINE(),
      h('div', { class: 'pad btns' }, btn('Add', () => (full ? run(() => PROFILES.add('create')) : addProfile()), { ic: 'plus' }), btn('Manage', () => go('profiles-manage'))),
      full ? h('p', { class: 'help pad' }, `At most ${P.limit} profiles: remove one to add another.`) : null, say] });
  }
  /** Add a profile (the mock's profile-add): four ways in; each opens the new profile's first run at that step (the lock once). */
  function addProfile() {
    const say = h('div', { class: 'pad' });
    const way = (path, title) => row({ compact: true, title, chev: true, attrs: { 'data-add': path }, onclick: async () => { put(say); try { await PROFILES.add(path); } catch (e) { put(say, inlineError(e)); } } });
    sheet({ title: 'Add a profile', lead: `A second identity, for a shop or a project. Up to ${S.profiles?.limit ?? 8}.`,
      body: [list(way('create', 'Create a new identity'), way('join', 'Join from an invite code'), way('restore', 'Restore from 25 words'), LOCAL?.backup ? way('backup', 'Restore from a backup') : null, way('computer', 'Use a computer\'s identity')), say] });
  }
  screen('profiles-manage', {}, () => {
    const body = h('div'), names = new Map(), M = { say: null }, renames = h('div', { class: 'card stack' });
    mount(page({ title: 'Manage profiles', body: [body] }));
    void loadProfiles().then(refresh);
    return () => {
      const P = S.profiles;
      if (!P) { put(body, h('p', { class: 'pad help' }, 'Loading…')); return; }
      const fieldOf = (p) => {
        let f = names.get(p.id);
        if (!f) {
          const box = input({ value: p.name, maxlength: '24' });
          box.addEventListener('change', async () => { M.say = null; try { await PROFILES.rename(p.id, box.value); await loadProfiles(); toast('Renamed.'); } catch (e) { M.say = e; } await refresh(); });
          f = field(profLabel(p, P.profiles), box); names.set(p.id, f);
        }
        return f;
      };
      put(renames, P.profiles.map(fieldOf));
      put(body, inlineError(P.error), inlineError(M.say), P.profiles.length >= (P.limit ?? 8) ? h('p', { class: 'help pad' }, `At most ${P.limit ?? 8} profiles: remove one to add another.`) : null, sec('Rename'), renames,
        sec('Remove'), h('div', { class: 'card' }, h('p', null, 'Removing a profile deletes its identity, chats and wallet from this phone. Only with the 25 words of the profile will it bring everything back.'),
          h('div', { class: 'stack' }, P.profiles.map((p) => btn(`Remove ${profLabel(p, P.profiles)}…`, () => removeProfile(p), { kind: 'danger' })))));
    };
  });
  /** Remove a profile: a sheet naming it; a words profile needs "I have the 25 words" ticked, and its words password when kept. */
  async function removeProfile(p) {
    const tick = h('input', { type: 'checkbox', 'aria-label': 'I have the 25 words' }), pw = pwField('Its words password'), say = h('div');
    const label = profLabel(p);
    let kept = false;
    try { kept = p.kind === 'words' && (await WORDS?.status(p.id))?.kept === true; } catch {}
    const go_ = async (b) => {
      b.disabled = true; put(say);
      try {
        const auth = kept ? await WORDS.auth(p.id, pw.value) : {};
        const r = await PROFILES.remove(p.id, { name: p.name, words: tick.checked, ...auth });
        await closeSheet();
        if (!r?.reload) { await loadProfiles(); await refresh(); toast(`${label} removed.`); }
      } catch (e) { put(say, inlineError(e)); b.disabled = false; }
    };
    const yes = btn(`Remove ${label}`, () => go_(yes), { kind: 'danger' });
    sheet({ title: `Remove ${label}?`, lead: p.kind === 'words' ? 'Its identity, chats and wallet leave this phone. Only with the 25 words of the profile will it bring everything back.'
      : p.kind === 'remote' ? `The computers keep the pairing until you revoke it there: ${REVOKE_CONTROL}.` : 'Not set up yet: nothing in it.',
    body: [h('div', { class: 'pad stack' }, p.kind === 'words' ? h('label', { class: 'row compact' }, tick, h('span', { class: 'mid' }, h('b', null, 'I have the 25 words'))) : null,
      kept ? field('Its words password', pw) : null, say, yes, btn(`Keep ${label}`, () => closeSheet()))] });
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
    const lib = async () => { const L = await wordsLib(); if (!L) throw new Error('The words check is not installed here (words-lock.mjs).'); return L; };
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
    mount(page({ title: 'Backup and recovery', body: [body] }));
    void wordsStatus(); void loadMe().then(refresh); void backupStatus();
    return () => {
      const st = SEC.st, m = S.me;
      put(body, sec('Your 25 words'),
        st?.kept ? h('div', { class: 'card' }, h('p', null, 'They bring back your identity, agents and money on any phone. Showing them always asks your lock and password.'), h('div', { class: 'btns' }, btn('Show my 25 words', () => go('words-show'))))
          : h('div', { class: 'card' }, h('p', null, 'They bring back your identity, agents and money on any phone.'), h('p', { class: 'help' }, WORDS ? 'This phone does not keep them: they are on your paper only.' : 'This computer does not keep them: they are on your paper.')),
        sec('Recovery key'),
        h('div', { class: 'card' }, m?.recovery === 'set' ? h('p', { class: 'ok' }, h('b', null, '✓ Set, kept offline')) : m ? h('p', { class: 'warn' }, h('b', null, 'None: a stolen key could not be moved.')) : h('p', { class: 'help' }, 'Loading…'),
          h('p', { class: 'help' }, 'If your key is stolen, it moves your identity to a new key and keeps your four words.')),
        st?.kept ? [sec('Words password'), list(row({ compact: true, title: 'Change the password', chev: true, onclick: () => go('words-change') }),
          row({ compact: true, title: 'Stop keeping the words here', chev: true, onclick: () => go('words-remove') }))]
          : st?.here && WORDS?.set ? [sec('Words password'), list(row({ compact: true, title: 'Set a password', sub: 'Keep the words here, to see them again with your lock and this password', subCls: 'wrap', chev: true, onclick: () => go('words-set') }))] : null,
        sec('What they restore'), h('div', { class: 'card' }, h('p', null, RECOVERY)),
        BACKUP ? [sec('Backup file'), backupCard()] : null);
    };
  });
  // ---- The backup file (apps/web/backup.mjs, sigelo-backup/0): this profile's chats, contacts, agents, settings and its keys, encrypted
  // under the words password, written where the owner takes it from (the Android app: Downloads; a tab: a download). Restore: the first
  // run's "Restore from a backup", or Profiles → Add. A remote profile has nothing here: its computer holds it. Not on a computer's page.
  const BACKUP = LOCAL?.backup ?? null;
  const BK = { st: null };
  const backupStatus = () => (BACKUP ? BACKUP.status().then((r) => { BK.st = r; return refresh(); }, () => null) : Promise.resolve(null));
  const BACKUP_KEEP = 'Keep it off this phone: another device, a USB stick, a cloud you trust.';
  function backupCard() {
    if (!BK.st) { void backupStatus(); return h('div', { class: 'card' }, h('p', { class: 'help' }, 'Loading…')); }
    if (BK.st.kind === 'remote') return h('div', { class: 'card' }, h('p', null, 'Nothing to back up here: your computer holds this profile.'));
    return h('div', { class: 'card' }, h('p', null, 'Your chats, contacts, agents and settings, with this phone\'s keys: a move to a new phone without pairing again.'),
      h('p', { class: 'help' }, 'Encrypted with your words password. Never sent to a Sigelo server.'),
      h('div', { class: 'btns' }, btn('Back up this profile', () => go('backup-make'), { disabled: !BK.st.can })));
  }
  screen('backup-make', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), foot = h('div'), pw = pwField('Words password'), again = pwField('Repeat it'), V = { say: null, done: null };
    mount(page({ title: 'Back up this profile', body: [body], foot: [foot] }));
    void backupStatus();
    const make = run(V, async () => { V.done = await BACKUP.make({ password: pw.value, repeat: again.value }); pw.value = ''; again.value = ''; });
    return () => {
      if (V.done) {
        put(body, h('div', { class: 'badge-ic' }, icon('check')), h('p', { class: 'lead center' }, V.done.where === 'Downloads' ? 'Saved in Downloads' : 'Downloaded'),
          h('p', { class: 'mono center' }, V.done.name), h('p', { class: 'warn' }, BACKUP_KEEP),
          h('p', { class: 'help' }, 'Anyone with this file and its password owns this identity. A newer backup holds newer chats.'));
        put(foot, btn('Done', () => back(), { kind: 'pri' }));
        return;
      }
      const kept = BK.st?.kept === true;
      put(body, h('p', { class: 'lead' }, 'One file with your chats, contacts, agents, settings and this phone\'s keys. On a new phone: Restore from a backup.'),
        kept ? field('Your words password', pw, 'It opens the file on the new phone.')
          : [field('A password for this file', pw, 'At least 8 characters. You need it to restore.'), field('Repeat it', again)],
        inlineError(V.say));
      put(foot, btn('Make the backup file', make, { kind: 'pri', ic: 'lock', disabled: V.busy || !BK.st?.can }));
    };
  });
  screen('words-show', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), foot = h('div'), pw = pwField('Words password'), V = { say: null, words: null }, title = h('h1', null, 'Show 25 words');
    const pwBox = field('Words password', pw), lockMark = h('div', { class: 'badge-ic' }, icon('lock'));
    mount(page({ who: title, body: [body], foot: [foot] }));
    // Shown, the top bar's Back becomes Close (the mock's words-show); either hides them.
    const bar = S.backBtn, closeAs = () => { if (!bar) return; bar.setAttribute('aria-label', 'Close'); bar.setAttribute('title', 'Close'); put(bar, icon('x')); };
    const hide = () => { V.words = null; V.shown = null; };
    S.leave = hide;
    const open = run(V, async () => { const r = await WORDS.reveal(pw.value); pw.value = ''; V.words = r.words; });
    return () => {
      if (!V.words) {
        put(body, lockMark, h('p', { class: 'lead center' }, 'Anyone who sees them owns this identity and its money. Check nobody is looking.'), pwBox, inlineError(V.say));
        put(foot, btn('Unlock and show', open, { kind: 'pri', ic: 'finger', disabled: V.busy }));
        return;
      }
      if (V.shown === V.words) return;   // shown: not drawn again under the poll
      V.shown = V.words;
      title.textContent = 'Your 25 words';
      closeAs();
      const words = h('ol', { class: 'seed-list nocopy', 'aria-label': 'Your 25 words, in order', oncopy: (e) => e.preventDefault() }, V.words.map((w) => h('li', null, w)));
      put(body, words, h('p', { class: 'help' }, 'Hidden again when you leave this screen. No copy, no screenshot.'));
      put(foot, btn('Done', () => { hide(); back(); }, { kind: 'pri' }));
    };
  });
  screen('words-change', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), old = pwField('Current password'), next = pwField('New password'), again = pwField('Repeat it'), V = { say: null };
    const save = run(V, async () => { await WORDS.change(old.value, next.value, again.value); for (const x of [old, next, again]) x.value = ''; await wordsStatus(); toast('Password changed.'); back(); });
    mount(page({ title: 'Change the password', body: [body], foot: [btn('Save', () => save(), { kind: 'pri' })] }));
    const boxes = [field('Current password', old), field('New password', next, 'At least 8 characters.'), field('Repeat it', again)];
    return () => put(body, inlineError(V.say), boxes);
  });
  // Set a password (Backup and recovery, none kept): the 25 words typed once more, checked to be this identity's, kept here
  // encrypted under the password (apps/web/words.mjs set); then showing them asks the lock and the password.
  screen('words-set', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), words = h('textarea', { rows: 4, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Your 25 words' });
    const next = pwField('New password'), again = pwField('Repeat it'), V = { say: null };
    words.addEventListener('copy', (e) => e.preventDefault?.());
    const save = run(V, async () => { await WORDS.set(words.value, next.value, again.value); words.value = ''; next.value = ''; again.value = ''; await wordsStatus(); toast('Password set: your words are kept here.'); back(); });
    S.leave = () => { words.value = ''; };
    mount(page({ title: 'Set a password', body: [body], foot: [btn('Save', () => save(), { kind: 'pri' })] }));
    const boxes = [h('p', { class: 'lead' }, 'Type your 25 words once more. They are kept here, encrypted under this password; nobody looking at this phone can read them without it.'),
      field('Your 25 words, in order', words, 'Checked to be this identity\'s before they are kept.'), field('New password', next, 'At least 8 characters.'), field('Repeat it', again)];
    return () => put(body, inlineError(V.say), boxes);
  });
  screen('words-remove', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), pw = pwField('Password'), V = { say: null };
    const goBtn = btn('Stop keeping them here', () => remove(), { kind: 'danger' });
    const remove = run(V, async () => { await WORDS.remove(pw.value); pw.value = ''; await wordsStatus(); toast('The words kept here are deleted.'); back(); });
    mount(page({ title: 'Stop keeping the words here', body: [body], foot: [goBtn] }));
    const box = field('Your words password', pw);
    return () => put(body, h('p', { class: 'warn' }, 'The words kept on this phone are deleted. Your paper is then the only copy.'), inlineError(V.say), box);
  });
  /** The app's seat taken here (the seat card, Devices) when the words password guards it; the confirms were asked before. */
  screen('seat-take', { secret: true }, () => {
    const body = h('div', { class: 'pad stack' }), pw = pwField('Password'), V = { say: null };
    const take = run(V, async () => { await backend.call('POST', '/api/seat/take', { confirm: true, password: pw.value, ...(S.seatAgain && { again: true }) }); pw.value = ''; back(); });
    mount(page({ title: 'Take the seat', body: [body], foot: [btn('Take the seat', () => take(), { kind: 'danger' })] }));
    const box = field('Your words password', pw);
    return () => put(body, h('p', { class: 'warn' }, 'Only if that other device is stopped or lost: two devices signing in as you lose each other\'s messages.'), inlineError(V.say), box);
  });
  // ---- The lock (Settings → Lock). The mock's rule: asked when you open the app, switch profile, pay above your limit, or show
  // your 25 words. The Android app: the phone screen lock (sigeloLocal.lock: on or off, after how many minutes away; the shell
  // asks it at a start and at a return; sigeloLocal.unlock({force}) asks it now). A browser tab or the GTK app has no screen lock:
  // the words password stands in where one is kept (this page locks itself: lockPage), and the screen says so.
  const LOCK = LOCAL?.lock?.kind === 'screen' ? LOCAL.lock : null;
  const AFTER = [[1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [60, '1 hour']];
  // Ask again to pay above (atomic units; this device's): every payment, or above one of these. 0.10 XMR when not set.
  const PAY_LIMITS = ['0', '10000000000', '50000000000', '100000000000', '250000000000', '500000000000', '1000000000000'];
  const L = { st: null, away: null, locked: false, say: null };
  /** 'screen' (the phone screen lock), 'password' (the words password stands in), or null (nothing to ask with here). */
  const lockKind = () => (LOCK ? 'screen' : WORDS && SEC.st?.kept ? 'password' : null);
  const payLimit = () => { const v = prefs.get('pay-lock'); return v !== null && /^\d{1,20}$/.test(v) ? v : '100000000000'; };
  const pageLock = () => ({ on: prefs.get('page-lock') === 'on', after: Number(prefs.get('page-lock-after')) || 1 });
  const afterText = (m) => AFTER.find(([v]) => v === m)?.[1] ?? `${m} minutes`;
  async function lockState() { if (LOCK) { try { L.st = await LOCK.get(); } catch (e) { L.st = { error: e }; } } return L.st; }
  /** Settings' Lock line. */
  function lockLine() {
    const k = lockKind();
    if (k === 'screen') return !L.st || L.st.error ? 'Fingerprint or PIN' : L.st.on ? `Fingerprint or PIN · after ${afterText(L.st.after)}` : 'Off';
    if (k === 'password') return pageLock().on ? `Words password · after ${afterText(pageLock().after)}` : 'Words password · off';
    return LOCAL || SHELL ? 'Off' : null;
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
      const pw = pwField('Words password'), say = h('div'), go_ = btn('Unlock', () => check(), { kind: 'pri', ic: 'lock' });
      const check = async () => {
        go_.disabled = true; put(say);
        try { await WORDS.check(pw.value); pw.value = ''; done = true; await closeSheet(); resolve(); } catch (e) { put(say, inlineError(e)); go_.disabled = false; }
      };
      pw.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void check(); });
      sheet({ title, lead: lead ?? 'This device has no screen lock: your words password stands in.', onClose: () => { if (!done) { done = true; reject(Object.assign(new Error('Not unlocked: nothing was sent.'), { check: 'cancelled' })); } },
        body: [h('div', { class: 'pad stack' }, field('Words password', pw), say, go_)] });
      pw.focus?.();
    });
  }
  // The page's own lock where the words password stands in: at the start, and at a return after the minutes set.
  function lockPage() { if (lockKind() !== 'password' || !pageLock().on || L.locked) return; L.locked = true; void render(); }
  function drawLocked() {
    const pw = pwField('Words password'), say = h('div');
    const open = async () => {
      put(say);
      try { await WORDS.check(pw.value); pw.value = ''; L.locked = false; await render(); } catch (e) { put(say, inlineError(e)); }
    };
    pw.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') void open(); });
    S.view = 'locked'; S.update = () => {};
    mount(h('div', { class: 'screen locked', 'data-screen': 'locked' },
      h('header', { class: 'top plain' }, h('span', { class: 'sp' }), PROFILES ? tbtn('Other profile', openProfiles) : null),
      h('div', { class: 'hero center stack' }, h('div', { class: 'badge-ic' }, icon('lock')), h('h1', { class: 'big' }, 'Sigelo is locked'), h('p', { class: 'lead' }, profileName()),
        field('Words password', pw), say),
      h('div', { class: 'foot' }, btn('Unlock', open, { kind: 'pri', ic: 'lock' }))));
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
    mount(page({ title: 'Lock', body: [body] }));
    const say = (e) => { L.say = e; return refresh(); };
    const after = select('Lock after', AFTER.map(([v, t]) => [String(v), t]), '1');
    const pay = select('Ask again to pay above', PAY_LIMITS.map((a) => [a, a === '0' ? 'Every payment' : `${xmr(a)} XMR`]), payLimit());
    after.addEventListener('change', async () => {
      L.say = null;
      if (lockKind() === 'screen') { try { L.st = await LOCK.set({ after: Number(after.value) }); } catch (e) { await say(e); return; } }
      else prefs.set('page-lock-after', after.value);
      toast('Saved.'); await refresh();
    });
    pay.addEventListener('change', () => { prefs.set('pay-lock', pay.value); toast('Saved.'); void refresh(); });
    const selRow = (label, el) => h('div', { class: 'row' }, h('span', { class: 'mid' }, h('label', { for: el.id || (el.id = `f${++fid}`) }, h('b', null, label))), el);
    void lockState().then(refresh); void wordsStatus();
    const HELP = 'Asked only when you open the app, switch profile, pay above this limit, or show your 25 words (which also asks your words password).';
    return () => {
      const k = lockKind();
      if (!LOCAL && !SHELL && !PROFILE_SHELL) { put(body, h('div', { class: 'pad' }, h('p', { class: 'lead' }, 'This page has no lock of its own: it opens with the link sigelo-agent ui printed, on this computer only.'))); return; }
      if (document.activeElement !== pay) pay.value = payLimit();
      if (k === 'screen') {
        const st = L.st;
        if (st && !st.error && document.activeElement !== after) after.value = String(st.after);
        put(body, inlineError(L.say ?? st?.error), h('div', { class: 'list' },
          toggle('Use fingerprint or PIN', st?.secure === false ? 'This phone has no screen lock set: set one in the phone settings first.' : null, st ? st.on !== false : true,
            async (on) => { L.say = null; try { L.st = await LOCK.set({ on }); } catch (e) { L.say = e; } await refresh(); }),
          st?.on !== false ? selRow('Lock after', after) : null, selRow('Ask again to pay above', pay)),
        h('div', { class: 'pad' }, h('p', { class: 'help' }, HELP)));
        return;
      }
      if (k === 'password') {
        const P = pageLock();
        if (document.activeElement !== after) after.value = String(P.after);
        put(body, h('div', { class: 'list' },
          toggle('Lock with your words password', 'No screen lock here: your words password stands in.', P.on, (on) => { prefs.set('page-lock', on ? 'on' : null); void refresh(); }),
          P.on ? selRow('Lock after', after) : null, selRow('Ask again to pay above', pay)),
        h('div', { class: 'pad' }, h('p', { class: 'help' }, 'Asked only when you open the app, pay above this limit, or show your 25 words (which also asks your words password).')));
        return;
      }
      put(body, h('div', { class: 'pad stack' }, h('p', { class: 'lead' }, 'No screen lock here, and no words password kept on this device.'),
        h('p', { class: 'help' }, 'Set a password in Backup and recovery: the app then locks with it, and asks it to pay above your limit.'),
        SEC.st?.here && WORDS?.set ? btn('Backup and recovery', () => go('set-backup')) : null));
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
  const CALL = { phone: null, made: false, el: null, out: null, tone: null, back: null, endAt: 0, endId: null, to: null, outputs: false, min: false, minId: null, entry: false, popping: false, bar: null };
  const callsHere = () => !SHELL && (backend === http || Boolean(LOCAL && LOCAL.mode?.())) && S.snap?.call !== undefined
    && typeof globalThis.RTCPeerConnection === 'function' && typeof navigator.mediaDevices?.getUserMedia === 'function';
  const micErr = (e) => Object.assign(new Error(String(e?.message ?? e)), { check: e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'mic_permission' : e?.check ?? 'no_mic' });
  /** The page's Phone, made once (call.mjs, or the test's globalThis.sigeloCall). */
  async function phoneNow() {
    if (CALL.phone || CALL.made) return CALL.phone;
    CALL.made = true;
    const C = globalThis.sigeloCall ?? await callLib();
    if (!C) return null;
    CALL.lib = C;
    CALL.phone = new C.Phone({ api: (m, p, b) => backend.call(m, p, b), RTC: globalThis.RTCPeerConnection,
      media: () => navigator.mediaDevices.getUserMedia({ audio: C.AUDIO }).catch((e) => { throw micErr(e); }),
      onState: (v) => callDraw(v), onStream: (st) => callOut(st) });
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
  const callable = (c) => Boolean(c && callsHere() && kindOf(c) === 'person' && !workerOf(c.did) && !c.local && c.online === true && c.status !== 'pair_again');
  async function callStart(did) {
    const p = await phoneNow();
    if (!p) { toast('This page cannot make calls.'); return; }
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
  const noSound = (v) => (['bluetooth', 'wired'].includes(v.route?.current) ? 'Ringing, no sound on this headset' : 'Ringing, no sound here');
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
    if (CALL.phone) callDraw(CALL.phone.view());
  }
  /** The bar over every screen while away from a live call (v), or none (null). */
  function callBar(v) {
    const c = v?.call;
    if (!c) { if (CALL.bar) CALL.bar.hidden = true; document.body?.removeAttribute?.('data-call'); return; }
    const bar = CALL.bar ?? (CALL.bar = h('div', { class: 'callbar', role: 'region', 'aria-label': 'Call' }));
    if (!bar.parentNode) document.body?.append?.(bar);
    bar.hidden = false;
    document.body?.setAttribute?.('data-call', '');
    const p = CALL.phone, name = c.name ?? contactBy(c.did)?.name ?? '';
    const talk = ['connecting', 'active'].includes(c.state), rings = c.dir === 'in' && c.state === 'incoming';
    const say = c.state === 'active' ? `In a call with ${name} · ${mss(c.secs ?? 0)}${v.reconnecting ? ' · Reconnecting' : ''}` : c.state === 'connecting' ? `Connecting to ${name}` : rings ? `${name} is calling` : `Calling ${name}…`;
    if (rings) {
      put(bar, h('button', { type: 'button', class: 'callbar-go', 'aria-label': `${say}. Tap to return to the call`, onclick: callReturn }, icon('phone'), h('span', null, say, h('small', null, ' · tap to return'))),
        h('button', { type: 'button', class: 'ib callbar-answer', 'aria-label': 'Answer', title: 'Answer', onclick: () => { callTone(false); void p?.accept(); } }, icon('phone')),
        h('button', { type: 'button', class: 'ib callbar-end', 'aria-label': 'Decline', title: 'Decline', onclick: () => { callTone(false); void p?.decline(); } }, icon('x')));
      return;
    }
    put(bar, h('button', { type: 'button', class: 'callbar-go', 'aria-label': `${say}. Tap to return to the call`, onclick: callReturn }, icon('phone'), h('span', null, say, h('small', null, ' · tap to return'))),
      talk ? h('button', { type: 'button', class: `ib callbar-mute${v.muted ? ' on' : ''}`, 'aria-pressed': v.muted ? 'true' : 'false', 'aria-label': v.muted ? 'Unmute' : 'Mute', title: v.muted ? 'Unmute' : 'Mute', onclick: () => p?.mute(!v.muted) }, icon('mic')) : null,
      h('button', { type: 'button', class: 'ib callbar-end', 'aria-label': 'Hang up', title: 'Hang up', onclick: () => void p?.hangup() }, icon('x')));
  }
  const v0 = () => CALL.phone?.view() ?? {};
  const callEnded = (c, err) => {
    if (err?.check === 'no_path' && err.message) return err.message;
    if (err?.check === 'no_path' || c?.reason === 'no_path') return (CALL.phone?.turn ? CALL.lib?.NO_PATH_RELAYED : CALL.lib?.NO_PATH) ?? 'Could not connect directly from these two networks.';
    if (err) return err.check === 'mic_permission' ? (v0().can?.mic ? 'The microphone is off for Sigelo. Tap Call again to allow it.' : 'The microphone is off for this page: allow it in the browser\'s site settings, then call again.')
      : err.check === 'mic_blocked' ? 'In the settings that opened: Permissions → Microphone → Allow. Then call again.' : err.check === 'no_mic' ? 'No microphone found here.' : plain(err);
    if (!c) return 'Call ended';
    const secs = c.secs ?? 0;
    if (c.reason === 'declined') return c.dir === 'out' ? `${c.name} declined` : 'Declined';
    if (c.reason === 'busy') return `${c.name} is on another call`;
    if (c.reason === 'lost') return `Connection lost${secs ? ` · ${mss(secs)}` : ''}`;
    if (c.dir === 'out' && !secs && ['no_answer', 'unavailable'].includes(c.reason)) return 'No answer';
    if (c.dir === 'in' && !secs && c.reason !== 'hangup') return 'Missed call';
    return `Call ended${secs ? ` · ${mss(secs)}` : ''}`;
  };
  /** The signal: three bars from the far end's reports (loss, round trip; call.mjs barsOf), none before the first. */
  const QUALITY = ['Reconnecting', 'Poor connection', 'Fair connection', 'Good connection'];
  function callBars(q) {
    if (q === null || q === undefined) return null;
    return h('span', { class: `callbars q${q}`, role: 'img', 'aria-label': QUALITY[q], title: QUALITY[q] }, [1, 2, 3].map((i) => h('i', { class: i <= q ? 'on' : null })));
  }
  /**
   * The audio output, one control, in the connecting, active and reconnecting states where the host switches it (the
   * Android app): the output in use; a tap takes the other one when there are two (earpiece, speaker), else opens the
   * choices (a headset there too). A page whose host has only a speaker switch: Speaker as before.
   */
  const OUTPUT = { earpiece: ['Phone', 'phone'], speaker: ['Speaker', 'speaker'], bluetooth: ['Bluetooth', 'bt'], wired: ['Headset', 'headset'] };
  function callOutput(v, p) {
    if (!v.can?.route) {
      return v.can?.speaker ? h('button', { type: 'button', class: `ib callspk${v.speaker ? ' on' : ''}`, 'aria-pressed': v.speaker ? 'true' : 'false', 'aria-label': 'Speaker', onclick: () => void p?.speaker(!v.speaker).catch((e) => toast(plain(e))) }, icon('speaker'), 'Speaker') : null;
    }
    const r = v.route, there = r?.available ?? [];
    if (there.length < 2) return null;
    const now = there.includes(r.current) ? r.current : there[0], others = there.filter((k) => k !== now);
    const pick = (k) => { CALL.outputs = false; void p?.route(k).catch((e) => toast(plain(e))); };
    return h('button', { type: 'button', class: `ib callout${now === 'speaker' ? ' on' : ''}`, 'aria-label': `Audio output: ${OUTPUT[now][0]}`, ...(others.length > 1 && { 'aria-expanded': CALL.outputs ? 'true' : 'false' }),
      onclick: () => { if (others.length === 1) pick(others[0]); else { CALL.outputs = !CALL.outputs; if (p) callDraw(p.view()); } } }, icon(OUTPUT[now][1]), OUTPUT[now][0]);
  }
  /** The choices, below the buttons, once the output control was opened (three or more outputs). */
  function callOutputs(v, p) {
    const r = v.route, there = r?.available ?? [];
    if (!CALL.outputs || !v.can?.route || there.length < 3) return null;
    return h('div', { class: 'calloutputs', role: 'group', 'aria-label': 'Audio output' }, there.map((k) => h('button', { type: 'button', class: `ib${r.current === k ? ' on' : ''}`, 'aria-pressed': r.current === k ? 'true' : 'false', 'aria-label': OUTPUT[k][0],
      onclick: () => { CALL.outputs = false; void p?.route(k).catch((e) => toast(plain(e))); } }, icon(OUTPUT[k][1]), OUTPUT[k][0])));
  }
  /** The call screen, drawn again at every change of the Phone. */
  function callDraw(v) {
    const el = CALL.el ?? (CALL.el = h('div', { class: 'callscreen', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Call' }));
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
    const words = who?.words_checked && who.words ? h('div', { class: 'callwords' }, h('small', null, 'Your words with them'), fourWords(who.words))
      : h('p', { class: 'warn' }, 'Words not compared: you can\'t be sure it\'s them.');
    const head = [avatar('person', name, 'lg', did), h('h2', null, name)];
    let line = '', btns = [];
    CALL.esc = null;   // the system Back on the call screen: its Close once ended; away (callAway) while it can (ringing too); else nothing
    if (ended) {
      line = callEnded(c, v.error);
      CALL.esc = () => { CALL.endAt = 0; p?.dismiss(); callDraw(p ? p.view() : v); };
      btns = [btn('Close', CALL.esc)];
      if (v.error?.check === 'mic_blocked') btns.unshift(btn('Open settings', () => act(() => backend.call('POST', '/api/calls/mic-settings')), { kind: 'pri' }));
    } else if (v.phase === 'mic') { line = 'Asking for the microphone…'; btns = [btn('Cancel', () => p?.hangup())]; }
    else if (v.phase === 'placing' || (c?.dir === 'out' && c.state === 'calling')) { line = 'Calling…'; btns = [btn('Cancel', () => p?.hangup(), { kind: 'danger' })]; }
    else if (c?.dir === 'out' && c.state === 'ringing') { line = silent ? noSound(v) : 'Ringing…'; btns = [btn('Cancel', () => p?.hangup(), { kind: 'danger' })]; }
    else if (ringing) {
      line = 'Incoming call';
      btns = [btn('Accept', () => { callTone(false); void p?.accept(); }, { kind: 'pri' }), btn('Decline', () => { callTone(false); void p?.decline(); }, { kind: 'danger' })];
    } else if (c?.state === 'connecting') { line = 'Connecting…'; btns = [callOutput(v, p), btn('Hang up', () => p?.hangup(), { kind: 'danger' })]; }
    else if (c?.state === 'active' && v.reconnecting) { line = h('span', null, h('b', { class: 'calltime' }, mss(c.secs ?? 0)), ' · Reconnecting…'); btns = [callOutput(v, p), btn('Hang up', () => p?.hangup(), { kind: 'danger' })]; }
    else if (c?.state === 'active') {
      line = h('span', null, h('b', { class: 'calltime' }, mss(c.secs ?? 0)), v.relayed ? ' · Via relay ' : ' · Direct ', callBars(v.quality));
      btns = [h('button', { type: 'button', class: `ib callmute${v.muted ? ' on' : ''}`, 'aria-pressed': v.muted ? 'true' : 'false', 'aria-label': v.muted ? 'Unmute' : 'Mute', onclick: () => p?.mute(!v.muted) }, icon('mic'), v.muted ? 'Unmute' : 'Mute'),
        callOutput(v, p),
        btn('Hang up', () => p?.hangup(), { kind: 'danger' })];
    }
    // Another call holds the device's audio (a GSM call taken, another app's call): this one paused, said; its sound muted here.
    const live = !ended && c && ['connecting', 'active'].includes(c.state);
    if (live && v.held) line = h('span', null, line, ' · On hold: another call');
    if (CALL.out) CALL.out.muted = Boolean(live && v.held);
    if (!live) CALL.outputs = false;
    const awayT = ringing ? 'Back' : 'Back to the chat';   // a ring minimised stays on the screen under it
    const away_ = canAway ? h('button', { type: 'button', class: 'ib callaway', 'aria-label': awayT, title: awayT, onclick: callAway }, icon('back')) : null;
    put(el, away_, h('div', { class: 'callbox' }, head, h('p', { class: 'callstate', 'aria-live': 'polite' }, line), ended ? null : words, h('div', { class: 'btns' }, btns), live ? callOutputs(v, p) : null, CALL.out));
  }

  // ================================================================ NOTIFICATIONS (the sender's name only, never the text)
  // A new message or a payment request raises a system notification: the Android app's (sigeloLocal.notify, its bridge), the GTK
  // app's (its bridge's notify op); a browser tab and the computer's page raise none. It says who (a contact's name, a group's
  // and its sender's, an agent's) and a count ("3 new messages", one notification per chat, updated in place; the count reset
  // when the chat opens), never the message, an amount or a purpose. Not for: what was there when the
  // page started, a chat or group muted, a quiet agent, what Settings → Notifications → "Alert me about" leaves out (people
  // only: no agent's chat, no group message an agent wrote; nobody: nothing, payment requests included), the chat on the
  // screen while the page is seen. The in-app banner follows the same rules. A tap opens that chat or the request (openTag).
  const NOTIFY = typeof LOCAL?.notify === 'function' ? (o) => LOCAL.notify(o) : PROFILE_SHELL ? (o) => shellAsk(PROFILE_SHELL)('notify', o) : null;
  const N = { seen: null, asked: false, denied: null, alerts: null, alertsAt: 0, pays: new Set(), keeperAt: 0, count: new Map(), offSaid: false, openAfter: null, newestBy: 0 };
  const NEWEST = 'newest', NEWEST_MS = 15000;
  const ALERT_WORD = { all: 'Everyone', people: 'People only', none: 'Nobody' };
  /** "Alert me about" (GET /api/settings alerts; an older page's notify: false → none). Read at most once a minute by the poll. */
  async function alertsNow() {
    N.alertsAt = Date.now();
    try { const x = await backend.call('GET', '/api/settings'); N.alerts = ALERT_WORD[x.alerts] ? x.alerts : x.notify === false ? 'none' : 'all'; } catch {}
  }
  const alertFor = (agent) => N.alerts !== 'none' && !(agent && N.alerts === 'people');
  const TAG = /^(chat|group|pay):[A-Za-z0-9:._-]{1,200}$/;
  const tagOfChat = (did) => `chat:${did}`, tagOfGroup = (gid) => `group:${gid}`;
  const clip = (t) => [...String(t ?? '')].slice(0, 100).join('');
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
  const countLine = (n) => (n > 1 ? `${n} new messages` : 'New message');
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
        const tag = tagOfChat(c.did), o = { tag, title: clip(c.name), text: l.call ? 'Missed call' : countLine(noteCount(tag, unreadOf(c))) };
        if (!onScreen('chat', c.did)) out.push(o);
        if (bannerHere('chat', c.did)) shown = o;
      }
    }
    for (const g of (S.groups?.groups ?? []).filter(liveGroup)) {
      const l = g.last, at = l && !l.mine ? l.at ?? 0 : 0, was = seen.get(g.gid) ?? 0;
      // A home group's admin: someone asks to join (the count, by the group's name), as a message would.
      if (isHomeG(g) && adminOf(g)) {
        const k = `rq:${g.gid}`, had = seen.get(k) ?? 0;
        seen.set(k, g.requests);
        if (!first && g.requests > had && !muted(g) && N.alerts !== 'none') {
          const o = { tag: tagOfGroup(g.gid), title: clip(g.name), text: g.requests === 1 ? '1 request to join' : `${g.requests} requests to join` };
          if (!onScreen('group-requests', g.gid)) out.push(o);
          if (bannerHere('group-requests', g.gid)) shown = o;
        }
      }
      if (at > was) {
        seen.set(g.gid, at);
        if (first || muted(g) || (isHomeG(g) && g.status !== 'member') || !alertFor(agentM(l))) continue;
        const tag = tagOfGroup(g.gid), n = noteCount(tag, g.unread);
        const o = { tag, title: clip(g.name), text: n === 1 && l.name ? clip(`New message from ${l.name}`) : countLine(n) };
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
      if (!first && !onScreen('approve', undefined) && N.alerts !== 'none') out.push({ tag, title: clip(w?.name ?? r.agent ?? 'Your agent'), text: 'Asks you to approve a payment' });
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
    const see = (t, x, n) => { if (n > 0 && notifLevel(x) !== 'off' && (x.last?.at ?? 0) > at) { at = x.last?.at ?? 0; best = t; } };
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
      let t = null;
      const done = () => { clearTimeout(t); globalThis.removeEventListener?.('popstate', done); y(); };
      globalThis.addEventListener?.('popstate', done);
      t = setTimeout(done, 1500);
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
    if (N.denied === 'blocked' && typeof LOCAL?.openSettings === 'function') { toast('Switch on Notifications for Sigelo, then come back'); void LOCAL.openSettings().catch(() => {}); }
    else if (N.denied === 'refused') toast('Notifications not allowed. Tap again to allow them.');
    void refresh();
    return r;
  }
  /** The ask's moment: the first chat with a message, on a phone that shows notifications, until answered or dismissed. */
  function notifyCard() {
    if (typeof LOCAL?.notify !== 'function' || N.alerts === 'none' || prefs.get('notify-asked') === '1' && !N.denied) return null;
    if (![...(S.snap?.groups?.mine ?? []), ...(S.snap?.groups?.contacts ?? [])].some((c) => c.last)) return null;
    const why = N.denied === 'blocked' ? 'Notifications are off for Sigelo in Android. Tap to open its settings and switch them on.'
      : N.denied === 'refused' ? 'Notifications were not allowed. Tap to ask again.'
      : N.denied === 'off' ? 'Notifications are off for Sigelo: messages come without one. Allow them here, or in Android\'s Settings → Apps → Sigelo → Notifications.' : 'Get a notification when a message comes while Sigelo is closed: the sender\'s name only, never the text.';
    return h('div', { class: 'card', 'data-notify-ask': N.denied ?? 'first' }, row({ title: 'Notifications', sub: why, subCls: 'wrap',
      end: [tbtn(N.denied === 'blocked' ? 'Open settings' : 'Allow', () => void notifyAsk()), N.denied && N.denied !== 'off' ? null : tbtn('Not now', () => { prefs.set('notify-asked', '1'); N.denied = null; void refresh(); })] }));
  }

  // ================================================================ SHARE INTO SIGELO (the Android app, 0.1.20: another app's share)
  // A text, a link, a photo or a file shared from another app (sigeloLocal.shared: the shell's ACTION_SEND; after the lock and the
  // profile, as any start): "Share to…" shows it (the text, or the file's name and size) above the chats (contacts and live groups,
  // as the Chats tab, with a filter); a tap sends it there and opens that chat: a text by POST /api/send or /api/groups/send, a file
  // by POST /api/transfers/send {to | group, doc} as a picked one goes (a picture with its preview; the same size rules). Cancel,
  // Back or any other screen drops it. One at a time: a second replaces the first, on this screen too. GTK: later (plan-2026-11).
  const SH = { cur: null }, STILL_MS = 5000;
  /** The share dropped here and in the shell (a file already taken is a doc of this profile: nothing held there). */
  function dropShare(s = SH.cur) {
    if (!s || SH.cur !== s) return;
    SH.cur = null;
    if (!s.taken) void Promise.resolve(LOCAL?.shared?.drop?.()).catch(() => {});
  }
  /** The share to one chat ({to} or {group}): taken from the shell (a file: a doc), sent, then that chat. A refusal stays on the screen. */
  async function shareSend(target, who) {
    const s = SH.cur;
    if (!s || s.busy) return;
    s.busy = true; S.note = null;
    try {
      if (!s.taken) { Object.assign(s, await LOCAL.shared.take()); s.taken = true; }
      if (typeof s.text === 'string') {
        await backend.call('POST', target.group ? '/api/groups/send' : '/api/send', target.group ? { group: target.group, text: s.text } : { to: target.to, text: s.text });
        S.msgsSeq = -1; S.groups = null;
      } else {
        await sendDoc(target, s, who, /^image\/(jpeg|png|webp)$/i.test(s.type ?? ''));
        if (S.note) return;
      }
      if (SH.cur === s) SH.cur = null;
      await swap(target.group ? 'group' : 'chat', target.group ?? target.to);
    } catch (e) { S.note = e; } finally { s.busy = false; if (SH.cur === s) void refresh(); }
  }
  /** The chats a share can go to, newest first, as the Chats tab lists them; filtered by name. */
  function shareRows(filter) {
    const f = filter.trim().toLowerCase(), items = [];
    for (const c of allContacts()) {
      items.push({ at: c.last?.at ?? 0, name: c.name, row: () => row({ start: avatar(kindOf(c), c.name, null, c.did), title: c.name, sub: contactLine(c), attrs: { 'data-share': c.did },
        onclick: () => shareSend({ to: c.did }, c.name) }) });
    }
    for (const g of (S.groups?.groups ?? []).filter((x) => liveGroup(x) && x.status !== 'pending')) {
      items.push({ at: g.last?.at ?? 0, name: g.name, row: () => row({ start: avatar('group', g.name, null, g.gid), title: g.name, sub: [h('span', { class: 'kind' }, isTeam(g) ? 'Team' : 'Group'), ` · ${g.members.length} members`],
        attrs: { 'data-share': g.gid }, onclick: () => shareSend({ group: g.gid }, g.name) }) });
    }
    return items.filter((x) => !f || String(x.name).toLowerCase().includes(f)).sort((a, b) => b.at - a.at || String(a.name).localeCompare(String(b.name))).map((x) => x.row());
  }
  screen('share-to', {}, () => {
    let timed = false;
    const opened = Date.now(), mine = SH.cur, pre = h('div', { class: 'pad' }), say = h('div', { class: 'pad' }), lst = h('div');
    const q = input({ type: 'search', placeholder: 'Filter', 'aria-label': 'Filter chats' });
    const draw = () => { const r = shareRows(q.value); put(lst, r.length ? h('div', { class: 'list' }, r) : h('p', { class: 'pad muted' }, q.value.trim() ? 'No chat by that name.' : 'No chats yet: pair with someone first.')); };
    q.addEventListener('input', draw);
    mount(page({ title: 'Share to…', close: true, onBack: () => { dropShare(mine); back(); }, body: [pre, h('div', { class: 'pad' }, q), say, lst],
      foot: mine ? btn('Cancel', () => { dropShare(mine); back(); }) : null }));
    // Left by any way but a send (Back, a tab, a notification's chat): dropped. A second share replacing it is not dropped.
    S.leave = () => dropShare(mine);
    return async () => {
      if (!mine || SH.cur !== mine) { q.hidden = true; put(pre, empty('Nothing to share', 'Share a text, a link, a photo or a file from another app, then choose Sigelo.')); put(lst); return; }
      const text = typeof mine.text === 'string';
      put(pre, h('div', { class: 'card', 'data-share-preview': text ? 'text' : 'file' }, text
        ? h('p', { class: 'wrap' }, mine.text.length > 280 ? `${mine.text.slice(0, 280)}…` : mine.text)
        : row({ title: mine.name, sub: `${mbOf(mine.size)}${mine.type ? ` · ${mine.type}` : ''}` })));
      // A refusal (busy: another page of this app holds this profile) as the one card, with Cancel; what was shared waits.
      const cancel = () => { dropShare(mine); back(); }, waits = text ? 'The text waits here.' : /^image\//i.test(mine.type ?? '') ? 'The photo waits here.' : 'The file waits here.';
      put(say, S.note ? inlineError(S.note, { cancel, waits }) : null);
      // Not readable (another window holds this identity, busy; the page did not start): why, never "Loading…" for good;
      // waiting for the page more than 5 s: "Still connecting…" (Cancel is under it).
      if (!S.snap) {
        if (!S.fatal && !timed && Date.now() - opened < STILL_MS) { timed = true; setTimeout(() => { timed = false; if (SH.cur === mine && !S.snap) void refresh(); }, STILL_MS + 50 - (Date.now() - opened)); }
        put(lst, S.fatal ? h('div', { class: 'pad' }, inlineError(S.fatal, { cancel, waits })) : h('p', { class: 'pad muted', role: 'status', 'data-connecting': '' }, Date.now() - opened < STILL_MS ? 'Connecting…' : 'Still connecting…'));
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

  // ================================================================ POLLING and the start
  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try { S.snap = await backend.call('GET', `/api/state?since=${S.snap?.seq ?? 0}`); S.fatal = null; } catch (e) { S.fatal = e; }
    if (!S.fatal) await walletMirror();
    if (!S.fatal) { try { await callPoll(); } catch {} }
    // The computer's page only (http): pending relay controls; a page that has none of it (404, 403) stops asking.
    if (backend === http && !S.fatal && S.controls !== false) { try { S.controls = (await backend.call('GET', '/api/controls')).pending; } catch (e) { if (e.status === 404 || e.status === 403) S.controls = false; } }
    polling = false;
    // A refusal with a reason (the four words not confirmed on the computer yet, say) is said as it is, and the screen
    // comes back once it passes; a bare 403 is a page opened without its key. A remote control with no answer from its
    // computer (apps/contact/control.mjs: no lease) says so, and asks nothing more over the relay until it is due.
    const held = (e) => e?.status === 403 || e?.check === 'not_connected';
    if (held(S.fatal)) {
      S.held = true;
      mount(h('div', { class: 'screen' }, h('div', { class: 'hero' }, empty(S.fatal.check === 'not_connected' ? 'Not connected' : 'Can\'t open this page',
        SHELL || LOCAL || S.fatal.check ? plain(S.fatal) : 'This page has no key: open the link sigelo-agent ui printed.'))));
      return;
    }
    if (S.held) { S.held = false; await render(); return; }
    await refresh(true);
    // A start by a notification's tap: its chat, now that the state is here.
    if (S.snap && N.openAfter) { const t = N.openAfter; N.openAfter = null; await openTag(t); }
    // Notifications are asked at need, never at a start (0.1.17): the card a first message brings (notifyCard), or the switch.
    if (!S.fatal) { try { await notifyNew(); } catch {} }
    if (!S.fatal && S.snap) void batteryFirstRun().catch(() => {});
  }
  setInterval(() => { for (const el of document.querySelectorAll('.countdown')) el.textContent = left(Number(el.dataset.exp)); }, 1000);
  // Installable on this machine (manifest.webmanifest, sw.js: the three files, never /api/).
  if (backend === http && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (!TOKEN && !SHELL && !LOCAL) { mount(h('div', { class: 'screen' }, h('div', { class: 'hero' }, empty('Can\'t open this page', 'This page has no key: open the link sigelo-agent ui printed.')))); return; }
  H?.replaceState?.(stateOf(0), '');
  /**
   * The system Back (MainActivity.onBackPressed asks the page first): one model with the screens' own Back. The call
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
  // The tests (apps/web/test-web.mjs) reach every screen by name through this hook; a page never has it.
  globalThis.sigeloUiTest?.({ go, back, home, swap, tab, stack: () => S.stack.map((e) => ({ ...e })), screens: [...SCREENS.keys()], graceOver: () => { graceUntil = 0; }, graceLeft: () => Math.max(0, graceUntil - Date.now()),
    sheets: { 'new-chat': openNewChat, profiles: openProfiles, 'profile-add': addProfile, picture: pictureSheet, rename: renameSheet, confirm: ask } });
  void render();
  void poll();
  setInterval(poll, 2000);
  void loadProfiles().then(refresh);
  void loadMe().then(refresh);
  void versionNow().then((v) => (v ? refresh() : undefined));
  // A profile added by "Join from an invite code": its code, once, into Enter their code (apps/web/boot.mjs joinCode).
  try { const j = LOCAL?.joinCode?.(); if (j) setTimeout(() => void go('enter-code', { code: j }), 0); } catch {}
  // local: what changes the state is pushed; the poll still reads it with the same `since`.
  let pushed = null;
  LOCAL?.onChange?.(() => { if (pushed === null) pushed = setTimeout(() => { pushed = null; void poll(); }, 50); });
})();
