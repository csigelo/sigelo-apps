// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-bridge matrix (design/bridges.md B4, this slice): a bot user on the operator's homeserver, the Client-Server API over
// fetch (https://spec.matrix.org/latest/client-server-api/), an access token, no library. In: `/sync` long polling, no inbound
// port; an invite from someone allowed is joined, a DM gets every message, a room with more people only those that mention the
// bot or answer it. Out: m.text, a reply by `m.relates_to` → `m.in_reply_to`; files by `/upload` and `mxc://`.
// End-to-end encrypted rooms are out of this slice: an invite to one is declined, a room turned encrypted is told once and not
// read. The Application Service route (virtual users per customer, design §6 B4) is later.
// The token is in a header only; it is never logged (scrub), an error names the endpoint's kind, never a URL with secrets.
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { privacyNote, split } from './channel.mjs';
import { home, main as adapterMain, secretFile } from './adapter.mjs';

export const TEXT_PART = 15000;   // characters an event: ≤ 60 KB in UTF-8, under the 64 KiB event limit
const SYNC_TIMEOUT_MS = 30000;
const FILTER = JSON.stringify({ presence: { types: [] }, account_data: { types: [] }, room: { ephemeral: { types: [] }, account_data: { types: [] }, timeline: { limit: 50 }, state: { lazy_load_members: true } } });
export const ENCRYPTED_TEXT = 'This room is end-to-end encrypted: this bot reads only unencrypted rooms. Please write in an unencrypted room or DM.';

export class MatrixError extends Error {
  constructor(what, status, d) { super(`matrix ${what}: ${status}${d?.errcode ? ` ${d.errcode}` : ''}${d?.error ? ` ${String(d.error).slice(0, 200)}` : ''}`); this.status = status; this.errcode = d?.errcode; this.retry = d?.retry_after_ms; }
}

export class Matrix {
  /** o: { homeserver, token, userId?, fetch?, log?, sleep?, fileMax? } */
  constructor(o) {
    this.name = 'matrix'; this.label = 'Matrix';
    this.hs = String(o.homeserver).replace(/\/+$/, ''); this.token = o.token; this.me = o.userId ?? null; this.who = this.me;
    this.fetch = o.fetch ?? globalThis.fetch;
    this.log = (l) => (o.log ?? (() => {}))(this.scrub(l));
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.fileMax = o.fileMax ?? Infinity;
    this.rooms = new Map();   // room id → { enc, members: Map(user → name), joined, name, told }
    this.mine = [];           // event ids the bot sent (a reply to one of them, in a room, is for the bot)
    this.joining = new Set(); // rooms just joined: their history up to the bot's join comes in the next sync, not relayed
    this.n = 0;
  }
  scrub(s) { return this.token ? String(s).split(this.token).join('<token>') : String(s); }
  room(id) { let r = this.rooms.get(id); if (!r) { r = { enc: false, members: new Map(), joined: 0, name: '', told: false }; this.rooms.set(id, r); } return r; }

  /** One request; JSON back. A 429 waits its retry_after_ms (three tries). o: { query, body, bytes, type, timeoutMs, raw } */
  async api(method, path, what, o = {}) {
    const q = o.query ? `?${new URLSearchParams(o.query)}` : '';
    for (let i = 0; ; i++) {
      let r, d;
      try {
        r = await this.fetch(`${this.hs}${path}${q}`, {
          method, headers: { authorization: `Bearer ${this.token}`, ...(o.body !== undefined && { 'content-type': 'application/json' }), ...(o.bytes && { 'content-type': o.type || 'application/octet-stream' }) },
          ...(o.body !== undefined && { body: JSON.stringify(o.body) }), ...(o.bytes && { body: o.bytes }), signal: o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(o.timeoutMs ?? 120000)]) : AbortSignal.timeout(o.timeoutMs ?? 120000),
        });
        if (o.raw && r.ok) return r;
        d = await r.json().catch(() => null);
      } catch (e) { throw new Error(`matrix ${what}: ${this.scrub(e.cause?.code ?? e.message)}`); }
      if (r.ok) return d;
      const err = new MatrixError(what, r.status, d);
      if (r.status !== 429 || i >= 2) throw err;
      await this.sleep(Math.min(Number(err.retry) || 1000, 60000));
    }
  }
  async whoami() { const d = await this.api('GET', '/_matrix/client/v3/account/whoami', 'whoami'); this.me = d.user_id; this.who = d.user_id; return d; }
  join(room) { return this.api('POST', `/_matrix/client/v3/join/${encodeURIComponent(room)}`, 'join', { body: {} }); }
  leave(room) { return this.api('POST', `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/leave`, 'leave', { body: {} }); }
  async sendEvent(room, content) {
    const txn = `sb${Date.now().toString(36)}${(++this.n).toString(36)}${randomBytes(4).toString('hex')}`;
    const d = await this.api('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/send/m.room.message/${txn}`, 'send', { body: content });
    if (typeof d?.event_id === 'string') this.mine = [...this.mine, d.event_id].slice(-500);
    return d;
  }
  async upload(bytes, name, type) {
    const d = await this.api('POST', '/_matrix/media/v3/upload', 'upload', { query: { filename: name }, bytes, type });
    if (typeof d?.content_uri !== 'string' || !d.content_uri.startsWith('mxc://')) throw new Error('matrix upload: no content_uri');
    return d.content_uri;
  }
  /** mxc://server/id → bytes, read up to fileMax + 1 (more: the bridge refuses it). Authenticated media first (v1.11), then the old path. */
  async download(mxc) {
    const m = /^mxc:\/\/([^/]+)\/([A-Za-z0-9_-]+)$/.exec(String(mxc));
    if (!m) throw new Error('matrix download: not an mxc:// address');
    const tail = `${encodeURIComponent(m[1])}/${m[2]}`;
    let r;
    try { r = await this.api('GET', `/_matrix/client/v1/media/download/${tail}`, 'download', { raw: true }); } catch (e) {
      if (![400, 404, 405].includes(e.status)) throw e;
      r = await this.api('GET', `/_matrix/media/v3/download/${tail}`, 'download', { raw: true });
    }
    const parts = []; let n = 0;
    for await (const c of r.body) { parts.push(c); n += c.length; if (n > this.fileMax) break; }
    return new Uint8Array(Buffer.concat(parts));
  }

  /** The bridge's own short line (the brake, the cap): an m.notice, so other bots do not answer it. */
  send(room, text, re) { return this.sendEvent(re?.room ?? room, { msgtype: 'm.notice', body: text, ...(re?.event && { 'm.relates_to': { 'm.in_reply_to': { event_id: re.event } } }) }); }
  /** The desk's reply, in the room of the message it answers: the text in parts (the first a reply to it), then each file. */
  async reply({ chat, re, text, files = [] }) {
    const room = re?.room ?? chat;
    let first = true;
    for (const part of split(text ?? '', TEXT_PART)) {
      await this.sendEvent(room, { msgtype: 'm.text', body: part, ...(first && re?.event && { 'm.relates_to': { 'm.in_reply_to': { event_id: re.event } } }) });
      first = false;
    }
    for (const f of files) {
      const bytes = readFileSync(f.path), name = basename(f.name), mime = f.mime ?? mimeOf(name);
      const url = await this.upload(bytes, name, mime);
      await this.sendEvent(room, { msgtype: mime.startsWith('image/') ? 'm.image' : 'm.file', body: name, filename: name, url, info: { size: bytes.length, mimetype: mime } });
    }
  }

  /** A state or timeline event → the room's facts (encryption, members, name). */
  learn(id, ev) {
    const r = this.room(id);
    if (ev.type === 'm.room.encryption' && typeof ev.state_key === 'string') r.enc = true;
    if (ev.type === 'm.room.name' && typeof ev.content?.name === 'string') r.name = ev.content.name.slice(0, 60);
    if (ev.type === 'm.room.member' && typeof ev.state_key === 'string') {
      if (ev.content?.membership === 'join') r.members.set(ev.state_key, typeof ev.content.displayname === 'string' ? ev.content.displayname : '');
      else r.members.delete(ev.state_key);
    }
  }
  /**
   * A timeline event → the bridge's message, or null (not one to relay: the bot's own, a notice, an edit, a group message not
   * for the bot, encrypted media). Handle mx:<user id>; the reply goes to the room it came from.
   */
  toMessage(roomId, ev) {
    if (ev?.type !== 'm.room.message' || typeof ev.sender !== 'string' || ev.sender === this.me || typeof ev.event_id !== 'string') return null;
    const c = ev.content ?? {}, r = this.room(roomId);
    if (typeof c.msgtype !== 'string' || c.msgtype === 'm.notice' || c['m.relates_to']?.rel_type === 'm.replace' || ev.unsigned?.redacted_because) return null;
    const replyTo = c['m.relates_to']?.['m.in_reply_to']?.event_id;
    let body = typeof c.body === 'string' ? c.body : '';
    if (replyTo) body = body.replace(/^(> .*\n)+\n?/, '');   // the quoted fallback of the message it answers
    const group = Math.max(r.joined, r.members.size) > 2;
    if (group) {
      const names = [this.me, r.members.get(this.me)].filter(Boolean);
      const forMe = c['m.mentions']?.user_ids?.includes?.(this.me) || names.some((x) => body.includes(x)) || (replyTo && this.mine.includes(replyTo));
      if (!forMe) return null;
    }
    const files = [];
    if (['m.image', 'm.file', 'm.video', 'm.audio'].includes(c.msgtype)) {
      if (c.file) return null;   // encrypted media: not in this slice
      if (typeof c.url !== 'string') return null;
      const name = (typeof c.filename === 'string' && c.filename) || body || `${c.msgtype.slice(2)}-${ev.event_id.slice(1, 9)}`;
      files.push({ name: name.slice(0, 200), size: Number(c.info?.size) || 0, mime: typeof c.info?.mimetype === 'string' ? c.info.mimetype : undefined, fetch: () => this.download(c.url) });
      body = typeof c.filename === 'string' && c.filename !== c.body ? body : '';   // a caption only when the body is not the name
    }
    if (c.msgtype === 'm.emote') body = `* ${body}`;
    const who = r.members.get(ev.sender) || ev.sender.replace(/^@([^:]+):.*$/, '$1');
    return {
      id: ev.event_id.length <= 120 ? ev.event_id : `sha256:${createHash('sha256').update(ev.event_id).digest('hex')}`,
      handle: `mx:${ev.sender}`, chat: roomId, mid: { room: roomId, event: ev.event_id },
      display: (group ? `${who} in ${r.name || 'a room'}` : who).replace(/[\r\n]+/g, ' ').slice(0, 80),
      text: body, files,
    };
  }

  /** /sync long polling until stopped; `since` kept (store) once a batch was handled. The first sync skips the room's past. */
  async start(store, onMessage) {
    if (!this.me) await this.whoami();
    let stopped = false, wait = 0, ctl = null, wake = null;
    const allowed = (h) => this.bridge?.allowed(h) ?? true;
    const round = async () => {
      const since = store.s.since, wasJoining = new Set(this.joining);
      ctl = new AbortController();
      const d = await this.api('GET', '/_matrix/client/v3/sync', 'sync', { query: { filter: FILTER, timeout: String(since ? this.syncTimeout ?? SYNC_TIMEOUT_MS : 0), ...(since && { since }) }, timeoutMs: (this.syncTimeout ?? SYNC_TIMEOUT_MS) + 30000, signal: ctl.signal });
      for (const [id, inv] of Object.entries(d?.rooms?.invite ?? {})) {
        const evs = inv.invite_state?.events ?? [];
        const by = evs.find((e) => e.type === 'm.room.member' && e.state_key === this.me)?.sender;
        const enc = evs.some((e) => e.type === 'm.room.encryption');
        if (enc) { this.log(`invite to ${id} from ${by}: declined: end-to-end encrypted (not in this slice)`); await this.leave(id).catch((e) => this.log(e.message)); continue; }
        if (!by || !allowed(`mx:${by}`)) { this.log(`invite to ${id} from ${by}: declined: not on the allowlist`); await this.leave(id).catch((e) => this.log(e.message)); continue; }
        await this.join(id).then(() => { this.joining.add(id); this.log(`joined ${id} (invited by ${by})`); }, (e) => this.log(e.message));
      }
      for (const id of Object.keys(d?.rooms?.leave ?? {})) this.rooms.delete(id);
      const joined = new Set(Object.keys(d?.rooms?.join ?? {}));
      for (const [id, j] of Object.entries(d?.rooms?.join ?? {})) {
        const r = this.room(id);
        const n = j.summary?.['m.joined_member_count'];
        if (Number.isSafeInteger(n)) r.joined = n;
        for (const ev of j.state?.events ?? []) this.learn(id, ev);
        // The first sync, or a room just joined: its past (up to the bot's last join in this batch), not new messages.
        const tl = j.timeline?.events ?? [];
        const from = !since ? tl.length : this.joining.has(id) ? tl.findLastIndex((ev) => ev.type === 'm.room.member' && ev.state_key === this.me && ev.content?.membership === 'join') + 1 || tl.length : 0;
        for (const [i, ev] of tl.entries()) {
          this.learn(id, ev);
          if (i < from) continue;
          if (r.enc && (ev.type === 'm.room.encrypted' || ev.type === 'm.room.message') && ev.sender !== this.me) {
            if (!r.told) { r.told = true; this.log(`${id} is end-to-end encrypted: not read (not in this slice)`); await this.send(id, ENCRYPTED_TEXT).catch((e) => this.log(e.message)); }
            continue;
          }
          const m = this.toMessage(id, ev);
          if (m === null) continue;
          if (r.joined === 0 && r.members.size <= 1) await this.members(id);
          const again = this.toMessage(id, ev);   // with the members known: a DM or a room
          if (again !== null) await onMessage(again);   // throws when the desk was not reached: this batch again
        }
      }
      for (const id of wasJoining) if (joined.has(id)) this.joining.delete(id);
      if (typeof d?.next_batch === 'string') { store.s.since = d.next_batch; store.save(); }
    };
    const loop = async () => {
      while (!stopped) {
        try { await round(); wait = 0; } catch (e) {
          if (stopped) break;
          wait = Math.min(wait ? wait * 2 : 2000, 300000);
          this.log(`${e.message}; again in ${wait / 1000} s`);
          await new Promise((res) => { wake = res; setTimeout(res, wait); });
        }
      }
    };
    const done = loop();
    return { done, stop: async () => { stopped = true; wake?.(); ctl?.abort(); await Promise.race([done, this.sleep(100)]); } };
  }
  /** A room's joined members (once, when sync's summary did not say). */
  async members(id) {
    const d = await this.api('GET', `/_matrix/client/v3/rooms/${encodeURIComponent(id)}/joined_members`, 'joined_members').catch((e) => { this.log(e.message); return null; });
    const r = this.room(id);
    for (const [u, v] of Object.entries(d?.joined ?? {})) r.members.set(u, typeof v?.display_name === 'string' ? v.display_name : '');
    r.joined = r.members.size;
  }
}
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf', '.txt': 'text/plain', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg' };
const mimeOf = (n) => MIME[/\.[^.]+$/.exec(n.toLowerCase())?.[0] ?? ''] ?? 'application/octet-stream';

/** A homeserver's base URL: https, or http on this machine only. */
const hsUrl = (s) => {
  let u;
  try { u = new URL(String(s).trim()); } catch { return null; }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) return null;
  return u.origin;
};

export const MATRIX = {
  channel: 'matrix', example: 'mx:@ann:example.org',
  note: privacyNote('that Matrix server'),
  async questions(ask, say, o) {
    for (;;) {
      const homeserver = hsUrl(await ask('Homeserver (https://matrix.example.com): '));
      if (!homeserver) { say('an https:// address (http only on this machine)'); continue; }
      const token = (await ask('The bot user\'s access token: ')).trim();
      let me;
      try { me = await new Matrix({ homeserver, token, fetch: o.fetch }).whoami(); } catch (e) { say(`not a working token: ${String(e.message).split(token).join('<token>')}`); if (o.once) throw new Error('setup: no working token'); continue; }
      say(`bot ${me.user_id}`);
      say('This slice joins unencrypted rooms only: invite the bot to a room or DM without end-to-end encryption.');
      return { fields: { homeserver, user_id: me.user_id }, secrets: { token } };
    }
  },
  load(c, cfg) {
    const homeserver = hsUrl(c.homeserver ?? '');
    if (!homeserver) throw new Error('homeserver: https://… (http only on this machine)');
    if (c.user_id !== undefined && !/^@[^:\s]+:\S+$/.test(String(c.user_id))) throw new Error('user_id: @bot:example.com');
    return { ...cfg, homeserver, userId: c.user_id, token: secretFile(home(c.token_file), 'token_file') };
  },
  async open(cfg, o) {
    const m = new Matrix({ homeserver: cfg.homeserver, token: cfg.token, fetch: o.fetch, log: o.log, fileMax: cfg.fileMax });
    await m.whoami();
    if (cfg.userId && cfg.userId !== m.me) throw new Error(`token_file: the token is ${m.me}'s, the config says ${cfg.userId}`);
    if (o.syncTimeout) m.syncTimeout = o.syncTimeout;
    return m;
  },
};
/** `sigelo-bridge matrix [setup] [--config <file>]` (cli.mjs hands it over). */
export const main = (args) => adapterMain(MATRIX, args);
