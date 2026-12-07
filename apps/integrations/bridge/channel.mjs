// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-bridge, the channel side every network shares (design/bridges.md §3).
// The bridge is a sigelo worker of its own (`bridge:<channel>`, enrolled under the operator, tier own). It holds no key in
// this process: `sigelo-agent watch --spool` is its only relay connection, `sigelo-agent send` / `send-file` its way out.
// A customer's message goes to the desk as one `sigelo-channel/0` envelope (CHANNEL_LABEL), its files first over the file lane;
// the desk's reply comes back as an envelope with `re`: the id of the customer's message it answers.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CHANNEL_LABEL = 'sigelo-channel/0';
/** The file lane's cap (`sigelo-agent send-file`: 8 MiB a file); `file_max` may lower it, never raise it. */
export const FILE_MAX = 8 * 1024 * 1024;
export const TEXT_MAX = 16384, DISPLAY_MAX = 80, FILES_MAX = 10;
export const KEEP_S = 30 * 86400;     // ids in and out kept 30 days: a repeated one is ignored
export const QUOTA = 1000, BRAKE = 10; // per day for the channel; per minute for one handle
const WAIT_FILE_S = 120;              // a reply's file not in the spool yet: waited for so long, then sent without it
/** The note shown once per channel at setup (design/bridges.md §3 "Privacy note"). */
export const privacyNote = (net) => `Messages on this channel are as private as ${net}: the bridge and that network read them in plaintext, not end to end to you.`;
export const capText = (max) => `This file is larger than ${Math.floor(max / 1048576)} MiB and was not passed on. Please send a smaller one or a link.`;
export const BRAKE_TEXT = 'Too many messages at once: please wait a minute, then write again.';

const str = (v, max) => typeof v === 'string' && v.length <= max;
/**
 * A `sigelo-channel/0` envelope, checked (an object or its JSON text, as a CLI send gives it) → the object, or null.
 * In: {channel, handle, id, display?, text, files: [{name, size, sha256, mime?}], approve?}; out (a reply): {channel, handle, re, text, files}.
 */
export function parseEnvelope(content) {
  let c = content;
  if (typeof c === 'string') try { c = JSON.parse(c); } catch { return null; }
  if (c === null || typeof c !== 'object' || Array.isArray(c)) return null;
  if (!str(c.channel, 32) || !/^[a-z][a-z0-9-]*$/.test(c.channel) || !str(c.handle, 200) || c.handle === '') return null;
  if (c.text !== undefined && !str(c.text, TEXT_MAX)) return null;
  for (const k of ['id', 're']) if (c[k] !== undefined && (!str(c[k], 120) || c[k] === '')) return null;
  if (c.display !== undefined && !str(c.display, DISPLAY_MAX)) return null;
  if (c.approve !== undefined && typeof c.approve !== 'boolean') return null;
  const files = c.files ?? [];
  if (!Array.isArray(files) || files.length > FILES_MAX) return null;
  for (const f of files) if (f === null || typeof f !== 'object' || !str(f.name, 255) || !Number.isSafeInteger(f.size) || f.size < 0 || !/^[0-9a-f]{64}$/.test(String(f.sha256)) || (f.mime !== undefined && !str(f.mime, 100))) return null;
  return { ...c, text: c.text ?? '', files };
}

/** A text cut into parts of at most max characters, at a line break or a space where one is near. */
export function split(text, max) {
  const out = [];
  let t = text;
  while (t.length > max) {
    let at = t.lastIndexOf('\n', max);
    if (at < max / 2) at = t.lastIndexOf(' ', max);
    if (at < max / 2) at = max;
    out.push(t.slice(0, at));
    t = t.slice(at).replace(/^[\n ]/, '');
  }
  if (t !== '') out.push(t);
  return out;
}

/** The state beside the identity (0600, no keys): ids in and out, handle ↔ chat, the poll offset, the day's count. */
export class Store {
  constructor(path, now = () => Date.now()) {
    this.path = path; this.now = now;
    let s = {};
    try { s = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`${path}: ${e.message}`); }
    this.s = { in: {}, out: {}, handles: {}, offset: 0, day: '', count: 0, ...s };
  }
  save() {
    const t = this.now() / 1000;
    for (const k of ['in', 'out']) for (const [id, v] of Object.entries(this.s[k])) if (t - v.at > KEEP_S) delete this.s[k][id];
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.s) + '\n', { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

/** Not more than n in a minute per key (a sliding window); told once per window. */
export class Brake {
  constructor(n, now) { this.n = n; this.now = now; this.seen = new Map(); }
  /** → 'ok' | 'first' (just over: tell them once) | 'over' */
  hit(key) {
    const t = this.now(), l = (this.seen.get(key) ?? { at: [], told: 0 });
    l.at = l.at.filter((x) => t - x < 60000);
    this.seen.set(key, l);
    if (l.at.length < this.n) { l.at.push(t); return 'ok'; }
    if (t - l.told < 60000) return 'over';
    l.told = t; return 'first';
  }
}

/** `sigelo-agent <args>` as a child (cli: a command or [command, …args]), stdin given → { code, out, err }. */
export function runCli(cli, args, stdin = '') {
  const [cmd, ...pre] = Array.isArray(cli) ? cli : [cli];
  return new Promise((done) => {
    const p = spawn(cmd, [...pre, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => done({ code: -1, out, err: e.message }));
    p.on('close', (code) => done({ code, out, err }));
    p.stdin.on('error', () => {});
    p.stdin.end(stdin);
  });
}

/** The sigelo side: the watcher (`watch --spool`) kept running, sends and files through the CLI beside it. */
export class Sigelo {
  /** o: { identity, spool, desk (name or DID), cli?, log?, run? (tests) } */
  constructor(o) {
    this.o = o; this.cli = o.cli ?? 'sigelo-agent'; this.log = o.log ?? (() => {});
    this.run = o.run ?? ((args, stdin) => runCli(this.cli, [...args, '--identity', o.identity], stdin));
    this.deskIds = new Set([o.desk]);
  }
  /** The desk as a contact here (its DIDs, so a spool item's `from` is matched); throws when it is none. */
  async resolveDesk() {
    const r = await this.run(['contacts']);
    let cs = [];
    try { cs = JSON.parse(r.out).contacts ?? []; } catch {}
    const c = cs.find((x) => !x.revoked && (x.name === this.o.desk || x.did === this.o.desk || (x.chain ?? []).includes(this.o.desk)));
    if (!c) throw new Error(`the desk ${JSON.stringify(this.o.desk)} is no contact of this bridge: on the desk's machine, sigelo-agent link <this bridge> <the desk> --purpose "customers" --operator`);
    for (const d of [c.name, c.did, c.current_did, ...(c.chain ?? [])]) if (typeof d === 'string') this.deskIds.add(d);
    return c;
  }
  isDesk(item) { return [item.from, item.contact, item.name].some((x) => typeof x === 'string' && this.deskIds.has(x)); }
  /** The watcher, restarted when it ends (2 s, doubling to 2 min). → stop() */
  watch(spawnFn = spawn) {
    let child = null, stopped = false, wait = 0, timer = null;
    const [cmd, ...pre] = Array.isArray(this.cli) ? this.cli : [this.cli];
    const go = () => {
      const t0 = Date.now();
      child = spawnFn(cmd, [...pre, 'watch', '--spool', this.o.spool, '--quiet', '--identity', this.o.identity], { stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr?.on('data', (d) => { for (const l of String(d).split('\n')) if (l.trim()) this.log(`watcher: ${l.replace(/^sigelo-agent: /, '')}`); });
      child.on('close', (code) => {
        if (stopped) return;
        wait = Date.now() - t0 > 60000 ? 2000 : Math.min(wait ? wait * 2 : 2000, 120000);
        this.log(`watcher ended (${code}); again in ${wait / 1000} s`);
        timer = setTimeout(go, wait);
      });
    };
    go();
    return () => { stopped = true; clearTimeout(timer); child?.kill('SIGTERM'); };
  }
  async send(envelope) {
    const r = await this.run(['send', this.o.desk, '-', '--label', CHANNEL_LABEL], JSON.stringify(envelope));
    if (r.code !== 0) throw new Error(`send to the desk: ${lastLine(r.err) || `exit ${r.code}`}`);
  }
  async sendFile(path) {
    const r = await this.run(['send-file', this.o.desk, path]);
    if (r.code !== 0) throw new Error(`send-file to the desk: ${lastLine(r.err) || `exit ${r.code}`}`);
  }
  /** The spool's items, oldest first: [{ file, item }] (a file still being written is skipped). */
  items() {
    let names;
    try { names = readdirSync(this.o.spool).filter((n) => /^[^.]+(\.[^.]+)?\.json$/.test(n)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const out = [];
    for (const n of names) {
      const file = join(this.o.spool, n);
      try { out.push({ file, item: JSON.parse(readFileSync(file, 'utf8')) }); } catch {}
    }
    return out.sort((a, b) => (a.item.received ?? 0) - (b.item.received ?? 0) || a.file.localeCompare(b.file));
  }
}
const lastLine = (s) => String(s).trim().split('\n').pop()?.replace(/^sigelo-agent: /, '') ?? '';

/**
 * The bridge between one network (an adapter: telegram.mjs) and the desk.
 * o: { net, sigelo, store, allow: "*" | [handle], approve, quota, brake, fileMax, tmp, log, now }
 * net: { name, label (as people say it), send(handle, text) for the bridge's own short lines, reply({ chat, re, text, files }) }
 */
export class Bridge {
  constructor(o) {
    this.o = o; this.net = o.net; this.sig = o.sigelo; this.store = o.store;
    this.now = o.now ?? (() => Date.now());
    this.log = o.log ?? (() => {});
    this.fileMax = Math.min(o.fileMax ?? FILE_MAX, FILE_MAX);
    this.brake = new Brake(o.brake ?? BRAKE, this.now);
    this.told = new Set();
  }
  allowed(handle) { const a = this.o.allow ?? '*'; return a === '*' || (Array.isArray(a) && a.includes(handle)); }
  once(key, line) { if (!this.told.has(key)) { this.told.add(key); this.log(line); } }

  /**
   * One customer message from the network → 'sent' | 'duplicate' | 'refused: …' | 'empty'; throws when the desk could not be
   * reached (the adapter retries it). m: { id, handle, chat, display, text, files: [{ name, size, mime, fetch() → bytes }] }
   */
  async inbound(m) {
    const s = this.store.s;
    if (Object.hasOwn(s.in, m.id)) return 'duplicate';
    if (!this.allowed(m.handle)) { this.once(`allow ${m.handle}`, `${m.handle} is not on the allowlist: not relayed`); return 'refused: not allowed'; }
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (s.day !== day) { s.day = day; s.count = 0; }
    if (s.count >= (this.o.quota ?? QUOTA)) { this.once(`quota ${day}`, `the day's quota (${this.o.quota ?? QUOTA}) is used up: messages are not relayed until the next day`); return 'refused: quota'; }
    const b = this.brake.hit(m.handle);
    if (b !== 'ok') {
      if (b === 'first') { this.log(`${m.handle}: more than ${this.brake.n} messages a minute: braked`); await this.net.send(m.chat, BRAKE_TEXT).catch((e) => this.log(e.message)); }
      return 'refused: brake';
    }
    const files = [];
    for (const f of m.files ?? []) {
      if (f.size > this.fileMax) { await this.net.send(m.chat, capText(this.fileMax), m.mid).catch((e) => this.log(e.message)); this.log(`${m.handle}: ${f.name} (${f.size} bytes) over the cap: refused`); continue; }
      const bytes = await f.fetch();
      if (bytes.length > this.fileMax) { await this.net.send(m.chat, capText(this.fileMax), m.mid).catch((e) => this.log(e.message)); continue; }
      const dir = join(this.o.tmp, randomBytes(8).toString('hex'));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, safeLeaf(f.name));
      try {
        writeFileSync(path, bytes, { mode: 0o600 });
        await this.sig.sendFile(path);
      } finally { rmSync(dir, { recursive: true, force: true }); }
      files.push({ name: safeLeaf(f.name), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), ...(f.mime && { mime: f.mime.slice(0, 100) }) });
    }
    const text = (m.text ?? '').slice(0, TEXT_MAX);
    if (text === '' && files.length === 0) return 'empty';
    const env = { channel: this.net.name, handle: m.handle, id: m.id, ...(m.display && { display: m.display.slice(0, DISPLAY_MAX) }), text, files, ...(this.o.approve === true && { approve: true }) };
    await this.sig.send(env);
    s.count++;
    s.in[m.id] = { at: Math.floor(this.now() / 1000), handle: m.handle, chat: m.chat, mid: m.mid };
    s.handles[m.handle] = { chat: m.chat, at: Math.floor(this.now() / 1000) };
    this.store.save();
    return 'sent';
  }

  /** The desk's replies in the spool, each once → [what was done, …] (for the log and tests). */
  async outboundOnce() {
    const done = [], items = this.sig.items(), s = this.store.s, t = this.now() / 1000;
    const files = items.filter((x) => x.item.type === 'file' && this.sig.isDesk(x.item));
    for (const { file, item } of items) {
      if (item.type === 'file') {
        // A file of the desk's waits for the reply that names it; a day unclaimed: dropped from the spool (it stays on disk).
        if (!this.sig.isDesk(item)) { this.once(file, `${item.name} from ${item.contact ?? item.from} left in the spool: not the desk`); continue; }
        if (t - (item.received ?? t) > 86400) rmSync(file, { force: true });
        continue;
      }
      if (!this.sig.isDesk(item) || item.label !== CHANNEL_LABEL) { this.once(file, `${item.id} from ${item.contact ?? item.name ?? item.from} left in the spool: not a channel reply from the desk`); continue; }
      const key = String(item.id);
      if (Object.hasOwn(s.out, key)) { rmSync(file, { force: true }); done.push('duplicate'); continue; }
      const e = parseEnvelope(item.content);
      const fail = (why) => { s.out[key] = { at: Math.floor(t), state: 'refused' }; this.store.save(); rmSync(file, { force: true }); this.log(`reply ${key}: not sent: ${why}`); done.push(`refused: ${why}`); };
      if (e === null) { fail('not a sigelo-channel/0 envelope'); continue; }
      if (e.channel !== this.net.name) { fail(`for ${e.channel}, not ${this.net.name}`); continue; }
      const rec = e.re !== undefined && Object.hasOwn(s.in, e.re) ? s.in[e.re] : null;
      if (rec !== null && rec.handle !== e.handle) { fail('re names another handle\'s message'); continue; }
      const h = Object.hasOwn(s.handles, e.handle) ? s.handles[e.handle] : null;
      if (h === null) { fail(`${e.handle} never wrote here`); continue; }
      if (!this.allowed(e.handle)) { fail(`${e.handle} is not on the allowlist`); continue; }
      const want = e.files.map((f) => ({ ...f, hit: files.find((x) => x.item.sha256 === f.sha256) }));
      if (want.some((f) => !f.hit) && t - (item.received ?? t) < WAIT_FILE_S) continue;   // its file not here yet
      const missing = want.filter((f) => !f.hit);
      if (missing.length > 0) this.log(`reply ${key}: ${missing.map((f) => f.name).join(', ')} did not come: the text goes without`);
      s.out[key] = { at: Math.floor(t), state: 'sending' };
      this.store.save();
      try {
        await this.net.reply({ chat: h.chat, re: rec?.mid, text: e.text, files: want.filter((f) => f.hit).map((f) => ({ path: f.hit.item.path, name: f.name, mime: f.mime })) });
        s.out[key].state = 'sent';
        done.push('sent');
      } catch (err) { s.out[key].state = 'failed'; this.log(`reply ${key} to ${e.handle}: ${err.message}`); done.push(`failed: ${err.message}`); }
      this.store.save();
      rmSync(file, { force: true });
      for (const f of want) if (f.hit) rmSync(f.hit.file, { force: true });
    }
    return done;
  }
}
/** A file name as the network gave it, safe as one path segment. */
export const safeLeaf = (n) => String(n ?? 'file').replace(/[/\\\0]/g, '_').replace(/^\.+/, '_').slice(0, 200) || 'file';
