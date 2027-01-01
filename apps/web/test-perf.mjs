// SPDX-License-Identifier: AGPL-3.0-only
// How fast the app reacts, measured the same way at every run: ui.js (what ships) in a minimal DOM over a fake backend, a
// scripted session on a full profile: the app opened with 30 chats, a chat of 500 messages (photos, files, voice messages
// among them) opened, 20 characters typed, Send, a swipe to reply, Back, a group of 200 messages opened, 10 polls on each
// screen. Each step's CPU time (process.cpuUsage), the DOM nodes it made, the screen's redraws (the page's own counter,
// UI-API.md "Performance trace") and the calls it made. The budgets are generous: they fail on a clear regression only.
//   node apps/web/test-perf.mjs            → ALL PASS (n), the table first
//   node apps/web/test-perf.mjs --table    the table only, no budgets (a measurement; PERF_UI=<a ui.js> measures that one)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const TABLE_ONLY = process.argv.includes('--table');
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log(`FAIL the run did not finish in 120 s (${count} checks so far)`); process.exit(1); }, 120000).unref();

// ---- a minimal DOM (as test-web.mjs's): no layout; events by hand; the nodes made counted
const focus = { el: null };
const M = { nodes: 0, attached: 0 }, DOC = {};
// M.attached: nodes put into the page (under root), each with what it holds: what the browser lays out anew.
const size = (n) => 1 + (n.kids ?? []).reduce((a, k) => a + size(k), 0);
const onPage = (n) => { for (let x = n; x; x = x.parent) if (x === root) return true; return false; };
const attach = (parent, n) => { if (onPage(parent)) M.attached += size(n); };
class Node_ {
  constructor() { this.parent = null; M.nodes++; }
  get parentNode() { return this.parent; }
  get isConnected() { return onPage(this); }
  get nodeName() { return this.tagName ?? '#text'; }
  remove() { const p = this.parent; if (!p) return; p.kids.splice(p.kids.indexOf(this), 1); this.parent = null; if (focus.el && (this === focus.el || this.contains?.(focus.el))) focus.el = null; }
  isEqualNode(o) {
    if (!o || o.nodeName !== this.nodeName) return false;
    if (!this.tagName) return o.data === this.data;
    const a = this.attrs, b = o.attrs, ka = Object.keys(a), kb = Object.keys(b);
    if (this.className !== o.className || this.hidden !== o.hidden || ka.length !== kb.length || ka.some((k) => a[k] !== b[k]) || this.kids.length !== o.kids.length) return false;
    return this.kids.every((k, i) => k.isEqualNode(o.kids[i]));
  }
  before(...n) { this.parent.insert(this, n, 0); }
  after(...n) { this.parent.insert(this, n, 1); }
}
class Text_ extends Node_ { constructor(t) { super(); this.data = String(t); } get textContent() { return this.data; } get childNodes() { return []; } }
class El extends Node_ {
  constructor(tag) { super(); Object.assign(this, { tagName: tag.toUpperCase(), kids: [], attrs: {}, on: {}, style: { setProperty() {}, removeProperty() {} }, dataset: {}, className: '', value: '', disabled: false, hidden: false, checked: false }); }
  get textContent() { return this.kids.map((k) => k.textContent).join(''); }
  set textContent(t) { this.kids = [new Text_(t)]; }
  get childNodes() { return [...this.kids]; }
  get firstChild() { return this.kids[0] ?? null; }
  append(...k) { for (const x of k) { const n = x instanceof Node_ ? x : new Text_(x); n.remove(); n.parent = this; this.kids.push(n); attach(this, n); } }
  replaceChildren(...k) { for (const c of this.kids.splice(0)) c.parent = null; this.append(...k); }
  insert(ref, k, off) { for (const x of k) { const n = x instanceof Node_ ? x : new Text_(x); n.remove(); n.parent = this; this.kids.splice(this.kids.indexOf(ref) + off, 0, n); attach(this, n); if (off) ref = n; } }
  insertBefore(n, ref) { if (ref === null) { this.append(n); return n; } n.remove(); n.parent = this; this.kids.splice(this.kids.indexOf(ref), 0, n); attach(this, n); return n; }
  getAttributeNames() { return Object.keys(this.attrs); }
  hasAttribute(k) { return k in this.attrs; }
  contains(x) { for (let n = x; n; n = n.parent) if (n === this) return true; return false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f, o) { const l = (this.on[t] ??= []); if (o === true || o?.capture) l.unshift(f); else l.push(f); }
  removeEventListener(t, f) { this.on[t] = (this.on[t] ?? []).filter((x) => x !== f); }
  focus() { focus.el = this; }
  blur() { if (focus.el === this) focus.el = null; }
  getContext() { return null; }
  scrollIntoView() {}
  all() { return [this, ...this.kids.filter((k) => k instanceof El).flatMap((k) => k.all())]; }
  click() { const ev = { preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, target: this, currentTarget: this, timeStamp: performance.now() }; for (const f of DOC.click ?? []) f(ev); return Promise.all((this.on.click ?? []).map((f) => f(ev))); }
}
const fire = (el, type, o = {}) => { const ev = { target: el, currentTarget: el, key: '', preventDefault() {}, stopPropagation() {}, ...o }; for (const f of el.on[type] ?? []) f(ev); };

// ---- the fake backend: 30 chats, one of 500 messages, a group of 200
const now = () => Math.floor(Date.now() / 1000), ME = 'did:sigelo:zMe';
const person = (i) => ({ did: `did:sigelo:zp${String(i).padStart(2, '0')}${'0'.repeat(40)}`, name: `person ${i}`, current_did: null, relay: 'relay.sigelo.ai', re_pair: null, words: 'amber otter violin harbor', pair: 'p', words_checked: true, tags: [],
  local: null, mine: null, unread: i % 3, last: { dir: i % 2 ? 'in' : 'out', text: `the last line of chat ${i}`, at: now() - i * 60, status: i % 2 ? null : 'sent' }, waiting: null, not_collected: 0, queued: 0, status: 'ok', ours: false,
  tier: 'friend', link: null, online: i % 4 === 0, online_since: null, last_seen: now() - 600, presence: 'deny', seen_upto: null });
const contacts = Array.from({ length: 30 }, (_, i) => person(i));
const BIG = contacts[0].did, jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]).toString('base64');
const base = (n) => ({ n, at: now() - 5000 + n, iat: now() - 5000 + n, label: '', code: null, detail: null, link: null });
const bigChat = Array.from({ length: 500 }, (_, i) => {
  const n = i + 1, dir = n % 3 ? 'in' : 'out', m = { ...base(n), dir, status: dir === 'out' ? 'sent' : null, text: `message ${n}: a line of the kind people write, with a few more words in it` };
  if (n % 25 === 0) return { ...m, text: 'Photo', label: 'sigelo-photo/0', photo: { type: 'image/jpeg', data: jpeg, w: 640, h: 480, sha256: String(n % 10).repeat(64), size: 3000, name: `IMG_${n}.jpg` } };
  if (n % 40 === 0) return { ...m, text: `file report-${n}.pdf (2 KiB)`, label: 'sigelo-file/0', file: { name: `report-${n}.pdf`, size: 2048, sha256: 'b'.repeat(64), via: 'relay', transfer: null } };
  if (n % 55 === 0) return { ...m, re: { n: n - 1, dir: 'in', text: `message ${n - 1}` } };
  return m;
});
const GID = 'b'.repeat(32);
const group = { gid: GID, name: 'the team', status: 'member', ver: 1, brake: 20, creator: ME, creator_name: null, mine: true, foreign: false, run: 0, unread: 0, quiet: false,
  members: [{ did: ME, name: 'creator', role: 'human', me: true, contact: false }, ...contacts.slice(0, 6).map((c) => ({ did: c.did, name: c.name, role: 'human', me: false, contact: true }))] };
const groupMsgs = Array.from({ length: 200 }, (_, i) => ({ mid: i.toString(16).padStart(16, '0'), from: i % 2 ? contacts[i % 6].did : ME, name: i % 2 ? contacts[i % 6].name : 'creator', role: 'human', tier: null, mine: i % 2 === 0, operator: false, note: null,
  text: `group line ${i}, a sentence of an ordinary length`, mentions: [], mentioned: false, via: null, at: now() - 4000 + i }));
const B = { seq: 1, rev: '1', calls: [], hold: null, routeMs: {} };
const snap = () => ({ seq: B.seq, now: now(), enrol_words: [], me: { did: ME, relay: 'relay.sigelo.ai', online: true, reconnecting: false, clock_offset: 0, clock_checked: now(), retention_days: 7, error: null, pow: null, pow_done_ms: null,
  seat: { holder: 'phone', epoch: 1, here: true }, pow_capped: null, pow_confirm: null, picture: null, wallet: { on: false, prices: false, currency: null }, market: { on: false } },
groups: { mine: [], contacts }, chats: { unread: 0, invited: 0, notices: 0, rev: B.rev }, pending: { invites: [], answers: [] }, introductions: [] });
const routes = {
  'GET /api/state': () => snap(),
  'GET /api/me': () => ({ did: ME, original: ME, words: 'amber otter violin harbor', recovery: 'set', key: 'browser', relay: 'relay.sigelo.ai', retention_days: 7 }),
  'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }),
  'GET /api/settings': () => ({ relay: 'relay.sigelo.ai', default: 'relay.sigelo.ai', fixed: null, in_use: 'relay.sigelo.ai', added: [], seen_receipts: true, notify: true }),
  'GET /api/wallet': () => ({ on: false }),
  'GET /api/messages': (_, path) => { const d = decodeURIComponent(/contact=([^&]+)/.exec(path)?.[1] ?? ''); return { seq: B.seq, unread_from: null, messages: d === BIG ? bigChat.slice(-200) : [] }; },   // as page.mjs: the newest 200
  'GET /api/groups': () => ({ tier: { tier: 'free', groups: 3, members: 8, told: true }, groups: [group], notices: [] }),
  'GET /api/groups/history': () => ({ group, unread_from: null, messages: groupMsgs, pins: [] }),
  'GET /api/transfers/settings': () => ({ pick: true, camera: false, voice: false }),
  'POST /api/read': () => ({ moved: true }),
  // A send: as page.mjs answers it once the relay took it; B.hold: the relay's acknowledgement not here yet.
  'POST /api/send': (b) => { const r = () => { bigChat.push({ ...base(bigChat.length + 1), dir: 'out', status: 'sent', text: b.text }); B.seq++; return { n: bigChat.length, kind: 'out', did: b.to, text: b.text, status: 'sent' }; };
    return B.hold ? B.hold.then(r) : r(); },
};
const root = new El('main'), body = new El('body'), intervals = [];
const LS = new Map();
const sandbox = {
  document: { getElementById: () => root, createElement: (t) => new El(t), createElementNS: (_ns, t) => new El(t), createTextNode: (t) => new Text_(t), querySelectorAll: () => [], body, documentElement: { dataset: {}, dir: 'ltr' },
    get activeElement() { return focus.el ?? body; }, addEventListener(t, f) { (DOC[t] ??= []).push(f); }, removeEventListener() {}, hidden: false },
  Node: Node_, location: { hash: '', pathname: '/', protocol: 'https:', href: 'https://app.invalid/index.html', search: '' },
  fetch: async () => ({ ok: false, json: async () => null }), history: { replaceState() {}, pushState() {}, back() {}, go() {}, state: null }, sessionStorage: { getItem: () => null, setItem() {} },
  window: { innerHeight: 800, innerWidth: 400, scrollY: 0, scrollTo() {}, addEventListener() {} },
  setInterval: (f, ms) => { intervals.push([f, ms]); return intervals.length; }, clearInterval() {}, setTimeout: (f, ms) => setTimeout(f, Math.min(ms ?? 0, 10)), clearTimeout,
  requestAnimationFrame: (f) => setTimeout(() => f(performance.now()), 0), performance,
  console, Date, Promise, Object, Array, String, Number, JSON, Math, Map, Set, Error, encodeURIComponent, decodeURIComponent, URL, Blob, atob, btoa,
  localStorage: { getItem: (k) => LS.get(k) ?? null, setItem: (k, v) => { M.saves = (M.saves ?? 0) + 1; LS.set(k, String(v)); }, removeItem: (k) => { M.saves = (M.saves ?? 0) + 1; LS.delete(k); }, get length() { return LS.size; }, key: (i) => [...LS.keys()][i] ?? null },
  sigeloUiTest: (t) => { sandbox.ui = t; },
  addEventListener() {},
  sigeloLocal: {
    async call(method, path, b) {
      B.calls.push(`${method} ${path.split('?')[0]}`);
      const f = routes[`${method} ${path.split('?')[0]}`];
      if (!f) return { status: 404, body: { error: { check: 'route', message: 'no route' } } };
      return { status: 200, body: JSON.parse(JSON.stringify(await f(b ?? {}, path))) };
    },
    onChange() {}, mode: () => ({ kind: 'full' }), async unlock() {}, async bars() {},
  },
  getComputedStyle: () => ({ backgroundColor: 'rgb(253, 253, 251)', overflowX: 'visible' }),
};
sandbox.globalThis = sandbox;

// ---- the steps: CPU time, nodes made, redraws and calls of each
const settle = () => sleep(25);
const pollFn = () => intervals.find(([, ms]) => ms === 2000)?.[0];
const poll = async () => { await pollFn()(); await settle(); };
const renders = () => sandbox.ui?.perf?.renders?.() ?? null;
const rows = [];
async function step(name, f) {
  const n0 = M.nodes, a0 = M.attached, s0 = M.saves ?? 0, c0 = B.calls.length, r0 = renders(), cpu = process.cpuUsage(), t0 = performance.now();
  const extra = (await f()) ?? {};
  const u = process.cpuUsage(cpu), r1 = renders();
  const row = { step: name, cpu: Math.round((u.user + u.system) / 100) / 10, wall: Math.round(performance.now() - t0), nodes: M.nodes - n0, attached: M.attached - a0, renders: r0 === null ? null : r1 - r0, saves: (M.saves ?? 0) - s0, calls: B.calls.length - c0, ...extra };
  rows.push(row);
  return row;
}
const all = () => root.all();
const aria = (t, tag) => all().find((e) => e.attrs['aria-label'] === t && (!tag || e.tagName === tag));
const h1 = () => all().find((e) => e.tagName === 'H1' && e.textContent)?.textContent;
const bubbles = () => all().filter((e) => /^msg (in|out)\b/.test(e.className));

const boot = await step('open the app (30 chats)', async () => {
  vm.runInNewContext(readFileSync(process.env.PERF_UI || join(HERE, '..', 'agent', 'ui.js'), 'utf8'), sandbox);
  await settle(); await poll();
  return { note: `${all().filter((e) => e.attrs['data-chat'] !== undefined || e.className?.startsWith?.('row')).length} rows` };
});
ok(h1() === 'Chats' && contacts.every((c) => root.textContent.includes(c.name)), `the session starts on Chats with its 30 chats (${h1()})`);
const idleChats = [];
for (let i = 0; i < 10; i++) idleChats.push(await step(`poll ${i + 1}, Chats, nothing new`, poll));
const openChat = await step('open the chat of 500 messages', async () => { await sandbox.ui.go('chat', BIG); await settle(); return { note: `${bubbles().length} bubbles` }; });
ok(h1() === 'person 0' || root.textContent.includes('message 500'), `the chat opens with its messages (${bubbles().length} bubbles)`);
const idleChat = [];
for (let i = 0; i < 10; i++) idleChat.push(await step(`poll ${i + 1}, the chat, nothing new`, poll));
// Another chat moved (its message came): the state's seq moves, this chat has nothing new.
const otherMoved = await step('poll, the chat, another chat got a message', async () => { B.seq++; await poll(); });
const text = aria('Message', 'TEXTAREA');
const typed = await step('type 20 characters', async () => { for (const ch of 'see you at the cafe!') { text.value += ch; fire(text, 'input'); } await settle(); });
// Send with the relay's acknowledgement held back: what shows at once (before any answer) is what the finger sees.
let sync = null;
const send = await step('tap Send (the relay slow)', async () => {
  let release;
  B.hold = new Promise((r) => { release = r; });
  const sendBtn = aria('Send', 'BUTTON'), before = bubbles().length;
  const p = sendBtn.click();
  sync = { cleared: text.value === '', bubble: bubbles().length > before && bubbles().at(-1).textContent.includes('see you at the cafe!') };
  await settle();
  const during = { cleared: text.value === '', other: null };
  release(); B.hold = null;
  await p; await settle(); await poll();
  return { note: `composer cleared at the tap: ${sync.cleared}; bubble at the tap: ${sync.bubble}; cleared while waiting: ${during.cleared}` };
});
const swipe = await step('swipe a message to reply', async () => {
  const b = bubbles().filter((e) => e.on.pointerdown).at(-3);
  const ev = (x) => ({ pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0, clientX: x, clientY: 300, target: b, currentTarget: b });
  fire(b, 'pointerdown', ev(300));
  for (let x = 296; x >= 210; x -= 4) fire(b, 'pointermove', ev(x));
  fire(b, 'pointerup', ev(210));
  const bar = all().find((e) => e.className === 'quotebar');
  return { note: `quote strip at the release: ${bar?.hidden === false}` };
});
ok(all().find((e) => e.className === 'quotebar')?.hidden === false, 'swipe to reply: the quote strip shows at the release, no round trip');
const back = await step('Back to Chats', async () => { await sandbox.ui.back(); sandbox.ui.stack(); await settle(); if (h1() !== 'Chats') { await sandbox.ui.home(); await settle(); } });
const openGroup = await step('open the group of 200 messages', async () => { await sandbox.ui.go('group', GID); await settle(); return { note: `${bubbles().length} bubbles` }; });
const idleGroup = [];
for (let i = 0; i < 10; i++) idleGroup.push(await step(`poll ${i + 1}, the group, nothing new`, poll));

// ---- the table
const sum = (xs, k) => xs.reduce((a, x) => a + (x[k] ?? 0), 0);
const avg = (xs, k) => (xs.some((x) => x[k] === null) ? null : Math.round((sum(xs, k) / xs.length) * 10) / 10);
const line = (name, r) => `${name.padEnd(46)} ${String(r.cpu).padStart(7)} ${String(r.nodes).padStart(7)} ${String(r.attached).padStart(8)} ${String(Number.isNaN(r.renders) || r.renders === null ? '-' : r.renders).padStart(7)} ${String(r.calls).padStart(5)} ${String(r.saves).padStart(5)}  ${r.note ?? ''}`;
console.log(`${'step'.padEnd(46)} ${'cpu ms'.padStart(7)} ${'made'.padStart(7)} ${'attached'.padStart(8)} ${'redraws'.padStart(7)} ${'calls'.padStart(5)} ${'saves'.padStart(5)}`);
for (const r of [boot]) console.log(line(r.step, r));
console.log(line('poll on Chats, nothing new (avg of 10)', { cpu: avg(idleChats, 'cpu'), nodes: avg(idleChats, 'nodes'), attached: avg(idleChats, 'attached'), renders: avg(idleChats, 'renders'), calls: avg(idleChats, 'calls'), saves: avg(idleChats, 'saves') }));
for (const r of [openChat]) console.log(line(r.step, r));
console.log(line('poll on the chat, nothing new (avg of 10)', { cpu: avg(idleChat, 'cpu'), nodes: avg(idleChat, 'nodes'), attached: avg(idleChat, 'attached'), renders: avg(idleChat, 'renders'), calls: avg(idleChat, 'calls'), saves: avg(idleChat, 'saves') }));
for (const r of [otherMoved, typed, send, swipe, back, openGroup]) console.log(line(r.step, r));
console.log(line('poll on the group, nothing new (avg of 10)', { cpu: avg(idleGroup, 'cpu'), nodes: avg(idleGroup, 'nodes'), attached: avg(idleGroup, 'attached'), renders: avg(idleGroup, 'renders'), calls: avg(idleGroup, 'calls'), saves: avg(idleGroup, 'saves') }));
if (TABLE_ONLY) process.exit(0);

// ---- the performance trace: reachable from the first screen (Settings → Diagnostics), on, a tap recorded, no personal content
{
  await sandbox.ui.home(); await settle();
  await sandbox.ui.go('settings'); await settle();
  const rowEl = all().find((e) => e.attrs['data-perf-row'] !== undefined);
  ok(rowEl && root.textContent.includes('Diagnostics'), 'Settings has Diagnostics → Performance trace');
  await rowEl.click(); await settle();
  ok(h1() === 'Performance trace', `its screen opens (${h1()})`);
  const box = all().find((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'Performance trace');
  box.checked = true; fire(box, 'change'); await settle();
  await sandbox.ui.home(); await settle(); await poll();
  const rowChat = all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes('person 3'));
  await rowChat.click(); await sleep(1300);
  const P = sandbox.ui.perf.trace, text = P.text('test', 'app');
  const tap = P.list.find((e) => e.k === 'tap');
  ok(P.on && tap && tap.s === 'chats' && tap.to === 'chat' && tap.f !== null && tap.calls.some((c) => c.r === 'GET /api/messages'), `a tap on a chat: recorded, chats → chat, its frame time and its calls (${JSON.stringify(tap)})`);
  ok(!/person|did:|message \d|hello/.test(text) && text.startsWith('sigelo perf test app'), `the trace's text: no name, no DID, no message (${text.split('\n').slice(0, 3).join(' / ')})`);
  P.set(false);
}

// ---- the budgets: generous, a clear regression fails
const idle = [...idleChats, ...idleChat, ...idleGroup];
ok(idle.every((r) => r.renders !== null && r.renders <= 1), `a poll with nothing new redraws the screen at most once (${idle.map((r) => r.renders)})`);
ok(idle.every((r) => r.attached <= 50), `a poll with nothing new puts at most 50 nodes into the page (Chats ${avg(idleChats, 'attached')}, the chat ${avg(idleChat, 'attached')}, the group ${avg(idleGroup, 'attached')} on average)`);
ok(otherMoved.attached <= 50 && otherMoved.nodes <= 400, `another chat's message does not draw this chat's messages again (${otherMoved.nodes} made, ${otherMoved.attached} attached)`);
ok(send.attached <= 600, `Send: the thread is not laid out anew, the new bubble only (${send.attached} nodes attached)`);
ok(typed.renders === 0 && typed.saves <= 2 && typed.nodes <= 60, `typing: no redraw, the draft saved at most twice for 20 characters, almost no nodes (${typed.renders} redraws, ${typed.saves} saves, ${typed.nodes} nodes)`);
ok(sync?.cleared === true && sync?.bubble === true, `Send: the composer is empty and the bubble is there at the tap, before any answer (${JSON.stringify(sync)})`);
ok(swipe.calls === 0, `swipe to reply: no call (${swipe.calls})`);
for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
