// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-bridge whatsapp: the WhatsApp Business Platform Cloud API over fetch, no library (README.md "WhatsApp", its sources).
// In: a webhook on a local port behind the operator's TLS reverse proxy. GET answers Meta's verification (hub.verify_token
// matched → hub.challenge); every POST carries X-Hub-Signature-256 = sha256=HMAC-SHA256(app secret, raw body), else 401 and
// nothing done. Text, image, document, audio, video, sticker, location, button and interactive replies are relayed; media is
// fetched GET /<media id> → its URL, then that URL with the token. Out: POST /<phone number id>/messages, text (≤ 4,096 a
// part) and media uploaded first (POST /<phone number id>/media), the first part a contextual reply (context.message_id).
// The 24-hour customer service window per handle: a free-form reply outside it is refused here, and the desk told
// "outside the 24 h window: a template is needed"; `sigelo-bridge whatsapp template` sends a named approved template.
// The token rides in the Authorization header, never a URL; it, the app secret and the verify token are scrubbed from every line.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { BRAKE, Bridge, FILE_MAX, privacyNote, QUOTA, runCli, Sigelo, split, Store } from './channel.mjs';

export const GRAPH = 'https://graph.facebook.com/v24.0';
export const TEXT_PART = 4096, WINDOW_S = 24 * 3600, LISTEN = '127.0.0.1:8444';
export const WINDOW_TEXT = 'outside the 24 h window: a template is needed';
const BODY_MAX = 4 << 20;           // Meta: "Webhook payloads can be up to 3 MB"
const SEND_MAX = { image: 5_000_000, audio: 16_000_000, video: 16_000_000, document: 100_000_000 };
const IMAGE = new Set(['image/jpeg', 'image/png']);
const AUDIO = new Set(['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg']);
const VIDEO = new Set(['video/mp4', 'video/3gpp']);
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf', '.txt': 'text/plain', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.amr': 'audio/amr', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.3gp': 'video/3gpp' };
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/amr': '.amr', 'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'application/pdf': '.pdf' };
const MEDIA = ['image', 'document', 'audio', 'video', 'sticker'];
const RETRY = new Set([130429, 131056]);   // throughput reached; too many to one recipient: wait, try again

/** A business-scoped user id (BSUID, sent instead of the phone number when a user hides it behind a username). */
const BSUID = /^[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128}$/;
/** chat (the digits of wa_id, or a BSUID) → the handle: wa:+<E.164 digits> or wa:<BSUID>. */
export const handleOf = (chat) => (/^\d+$/.test(chat) ? `wa:+${chat}` : `wa:${chat}`);
/** A handle as an operator types it (spaces, dashes) → the handle, or null. */
export function normHandle(h) {
  const s = String(h).trim(), m = /^wa:\s*(\+[\d\s-]+)$/.exec(s);
  if (m) { const d = m[1].replace(/[\s-]/g, ''); return /^\+\d{6,15}$/.test(d) ? `wa:${d}` : null; }
  return /^wa:/.test(s) && BSUID.test(s.slice(3)) ? s : null;
}
const chatOf = (handle) => (handle.startsWith('wa:+') ? handle.slice(4) : handle.slice(3));

export class WhatsAppError extends Error {
  constructor(what, status, d) {
    const e = d?.error ?? {};
    super(`whatsapp ${what}: ${e.code ?? status} ${String(e.message ?? '').slice(0, 200)}${e.error_data?.details && e.error_data.details !== e.message ? ` (${String(e.error_data.details).slice(0, 200)})` : ''}`);
    this.status = status; this.code = e.code;
  }
}

export class WhatsApp {
  /**
   * o: { token, phoneNumberId, appSecret?, verifyToken?, api? (GRAPH), fetch?, log?, sleep?, now?, store? (the window per chat),
   * tellDesk? (line) → a line to the desk }
   */
  constructor(o) {
    if (typeof o.token !== 'string' || !/^\S{20,}$/.test(o.token)) throw new Error('token: the access token from Meta (a System User token)');
    if (!/^\d{5,25}$/.test(String(o.phoneNumberId ?? ''))) throw new Error('phone_number_id: the digits of the phone number id (WhatsApp Manager, API Setup), not the number itself');
    this.name = 'whatsapp'; this.label = 'WhatsApp';
    this.token = o.token; this.pnid = String(o.phoneNumberId); this.appSecret = o.appSecret ?? null; this.verifyToken = o.verifyToken ?? null;
    this.api = (o.api ?? GRAPH).replace(/\/+$/, '');
    this.fetch = o.fetch ?? globalThis.fetch;
    this.log = (l) => (o.log ?? (() => {}))(this.scrub(l));
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? (() => Date.now());
    this.store = o.store ?? { s: {}, save() {} };
    this.tellDesk = o.tellDesk ?? (async () => {});
    this.next = new Map();
    this.told = new Set();
  }
  scrub(s) { let t = String(s); for (const x of [this.token, this.appSecret, this.verifyToken]) if (x) t = t.split(x).join('<secret>'); return t; }

  async call(what, path, { method = 'GET', json, form } = {}) {
    let r, d;
    try {
      r = await this.fetch(`${this.api}/${path}`, {
        method, signal: AbortSignal.timeout(120000),
        headers: { authorization: `Bearer ${this.token}`, ...(json && { 'content-type': 'application/json' }) },
        ...(json && { body: JSON.stringify(json) }), ...(form && { body: form }),
      });
      d = await r.json().catch(() => null);
    } catch (e) { throw new Error(`whatsapp ${what}: ${this.scrub(e.cause?.code ?? e.message)}`); }
    if (!r.ok || d === null || d.error) throw new WhatsAppError(what, r.status, d);
    return d;
  }
  /** The number this bridge speaks for: { display_phone_number, verified_name } (setup's and run's check of token and id). */
  check() { return this.call('phone number', `${this.pnid}?fields=display_phone_number,verified_name`); }
  /** Media from a webhook: GET /<media id> → { url (valid 5 minutes), mime_type, file_size, … }. */
  media(id) { return this.call('media', encodeURIComponent(id)); }
  /** The media URL, fetched with the token; at most max bytes read (more: what was read, one past the cap). */
  async download(url, max) {
    let r;
    try { r = await this.fetch(url, { headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(120000) }); } catch (e) { throw new Error(`whatsapp media download: ${this.scrub(e.cause?.code ?? e.message)}`); }
    if (!r.ok) throw new Error(`whatsapp media download: HTTP ${r.status}`);
    const parts = []; let n = 0;
    for await (const c of r.body) { parts.push(c); n += c.length; if (n > max) { await r.body.cancel?.().catch(() => {}); break; } }
    return new Uint8Array(Buffer.concat(parts));
  }
  async upload(path, name, mime) {
    const fd = new FormData();
    fd.append('messaging_product', 'whatsapp');
    fd.append('type', mime);
    fd.append('file', new Blob([readFileSync(path)], { type: mime }), basename(name));
    return (await this.call('media upload', `${this.pnid}/media`, { method: 'POST', form: fd })).id;
  }

  /** The window per chat: the time of the customer's last message (seconds). */
  get windows() { this.store.s.wa_window ??= {}; return this.store.s.wa_window; }
  seen(chat, ts) {
    const t = Math.min(Number(ts) || 0, Math.floor(this.now() / 1000));
    if (t > (this.windows[chat] ?? 0)) this.windows[chat] = t;
  }
  /** Inside the customer service window (24 h from their last message; a minute kept in hand). */
  windowOpen(chat) { return this.now() / 1000 - (this.windows[chat] ?? 0) < WINDOW_S - 60; }

  /** One message out, paced a second per chat; a throughput or pair limit waits and tries again (3 tries). → its wamid */
  async message(chat, body) {
    const to = /^\d+$/.test(chat) ? { to: chat } : { recipient: chat };
    for (let i = 0; ; i++) {
      const wait = (this.next.get(chat) ?? 0) - this.now();
      if (wait > 0) await this.sleep(wait);
      this.next.set(chat, this.now() + 1000);
      try {
        const r = await this.call('send', `${this.pnid}/messages`, { method: 'POST', json: { messaging_product: 'whatsapp', recipient_type: 'individual', ...to, ...body } });
        return r.messages?.[0]?.id;
      } catch (e) {
        if (!RETRY.has(e.code) || i >= 2) throw e;
        await this.sleep(2000 * 2 ** i);
      }
    }
  }
  /** The bridge's own short line (the brake, the cap): the customer just wrote, so the window is open. */
  send(chat, text, re) { return this.message(chat, { ...(re && { context: { message_id: re } }), type: 'text', text: { body: text.slice(0, TEXT_PART) } }); }
  /** The desk's reply: refused outside the window (the desk told); else the text in parts, then each file uploaded and sent. */
  async reply({ chat, re, text, files = [] }) {
    if (!this.windowOpen(chat)) {
      const line = `${handleOf(chat)}: ${WINDOW_TEXT}. The reply was not sent: ${(text ?? '').replace(/\s+/g, ' ').slice(0, 200)}${files.length ? ` [+ ${files.length} file(s)]` : ''}`;
      await this.tellDesk(line).catch((e) => this.log(`a line to the desk: ${e.message}`));
      throw new Error(`${handleOf(chat)}: ${WINDOW_TEXT}`);
    }
    let ctx = re ? { context: { message_id: re } } : {};
    for (const part of split(text ?? '', TEXT_PART)) { await this.message(chat, { ...ctx, type: 'text', text: { body: part } }); ctx = {}; }
    for (const f of files) {
      const mime = (f.mime ?? MIME[extname(f.name).toLowerCase()] ?? 'application/octet-stream').split(';')[0].trim().toLowerCase();
      const size = statSync(f.path).size;
      const type = IMAGE.has(mime) && size <= SEND_MAX.image ? 'image' : AUDIO.has(mime) && size <= SEND_MAX.audio ? 'audio' : VIDEO.has(mime) && size <= SEND_MAX.video ? 'video' : 'document';
      const id = await this.upload(f.path, f.name, mime);
      await this.message(chat, { ...ctx, type, [type]: { id, ...(type === 'document' && { filename: basename(f.name) }) } });
      ctx = {};
    }
  }
  /** A named approved template (outside the window too); params: "value" (positional) or "name=value" (a named parameter). */
  template(chat, name, lang, params = []) {
    const ps = params.map((p) => { const m = /^([a-z_][a-z0-9_]*)=(.*)$/s.exec(p); return m ? { type: 'text', parameter_name: m[1], text: m[2] } : { type: 'text', text: p }; });
    return this.message(chat, { type: 'template', template: { name, language: { code: lang }, ...(ps.length && { components: [{ type: 'body', parameters: ps }] }) } });
  }

  /**
   * One webhook message (value.messages[i], its value.contacts) → the bridge's message, or null (not relayed: a reaction, a
   * system or unsupported message). Handle wa:+<wa_id>, or wa:<BSUID> when the user's number is hidden. Display: the profile
   * name the user chose (data, never proof). Media: { id, name, mime }; resolve() adds size and fetch.
   */
  toMessage(m, contacts = []) {
    const chat = typeof m?.from === 'string' && /^\d{6,15}$/.test(m.from) ? m.from : typeof m?.from_user_id === 'string' && BSUID.test(m.from_user_id) ? m.from_user_id : null;
    if (chat === null || typeof m.id !== 'string' || m.id === '') return null;
    const c = contacts.find((x) => x?.wa_id === m.from || (m.from_user_id && x?.user_id === m.from_user_id)) ?? contacts[0];
    const name = typeof c?.profile?.name === 'string' ? c.profile.name : '', user = typeof c?.profile?.username === 'string' ? ` (@${c.profile.username})` : '';
    let text = '';
    const files = [];
    if (m.type === 'text') text = String(m.text?.body ?? '');
    else if (MEDIA.includes(m.type) && typeof m[m.type]?.id === 'string') {
      const x = m[m.type], mime = typeof x.mime_type === 'string' ? x.mime_type : undefined;
      const base = mime?.split(';')[0].trim();
      files.push({ id: x.id, name: x.filename ?? `${m.type === 'audio' && x.voice ? 'voice' : m.type}-${m.timestamp ?? m.id.slice(-8)}${EXT[base] ?? ''}`, mime });
      text = String(x.caption ?? '');
    } else if (m.type === 'location' && m.location) {
      const l = m.location;
      text = `location: ${[l.name, l.address].filter((v) => typeof v === 'string' && v).join(', ')}${l.name || l.address ? ' ' : ''}(${Number(l.latitude)}, ${Number(l.longitude)})${typeof l.url === 'string' ? ` ${l.url}` : ''}`;
    } else if (m.type === 'button') text = String(m.button?.text ?? '');
    else if (m.type === 'interactive') text = String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '');
    else return null;
    const id = m.id.length <= 120 ? m.id : `wamid-sha256:${createHash('sha256').update(m.id).digest('hex')}`;
    return { id, handle: handleOf(chat), chat, mid: m.id, ts: m.timestamp, display: `${name}${user}`.slice(0, 80), text, files };
  }
  /** Each file's size and fetch from GET /<media id>; one that cannot be had is dropped, said in the text. */
  async resolve(msg) {
    const out = [];
    for (const f of msg.files) {
      try {
        const meta = await this.media(f.id);
        if (typeof meta.url !== 'string') throw new Error('no url');
        out.push({ name: f.name, mime: f.mime ?? meta.mime_type, size: Number.isSafeInteger(meta.file_size) ? meta.file_size : 0, fetch: () => this.download(meta.url, FILE_MAX + 1) });
      } catch (e) { this.log(`${msg.handle}: ${f.name}: ${e.message}`); msg.text = `${msg.text}${msg.text ? '\n' : ''}[a file (${f.name}) could not be fetched from WhatsApp]`; }
    }
    msg.files = out;
    return msg;
  }

  /**
   * A webhook payload → each message to onMessage (resolved, in order), the window kept; a failed status with 131047 (the
   * window closed at Meta) tells the desk. Changes for another phone number id are ignored.
   */
  async handle(payload, onMessage) {
    if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return;
    for (const e of payload.entry) for (const ch of Array.isArray(e?.changes) ? e.changes : []) {
      if (ch?.field !== 'messages' || !ch.value) continue;
      const v = ch.value;
      if (String(v.metadata?.phone_number_id ?? '') !== this.pnid) { if (!this.told.has(`pnid ${v.metadata?.phone_number_id}`)) { this.told.add(`pnid ${v.metadata?.phone_number_id}`); this.log(`a webhook for phone number id ${v.metadata?.phone_number_id}, not ${this.pnid}: ignored`); } continue; }
      for (const m of Array.isArray(v.messages) ? v.messages : []) {
        const msg = this.toMessage(m, Array.isArray(v.contacts) ? v.contacts : []);
        if (msg === null) { this.log(`a ${String(m?.type).slice(0, 20)} message: not relayed`); continue; }
        this.seen(msg.chat, msg.ts);
        this.store.save();
        await onMessage(await this.resolve(msg));
      }
      for (const st of Array.isArray(v.statuses) ? v.statuses : []) {
        if (st?.status !== 'failed') continue;
        const chat = /^\d+$/.test(String(st.recipient_id)) ? String(st.recipient_id) : String(st.recipient_user_id ?? st.recipient_id ?? '?');
        for (const er of Array.isArray(st.errors) ? st.errors : [{}]) {
          if (er?.code === 131047) await this.tellDesk(`${handleOf(chat)}: ${WINDOW_TEXT} (WhatsApp did not deliver a reply: 131047)`).catch((x) => this.log(x.message));
          this.log(`a reply to ${handleOf(chat)} failed at WhatsApp: ${er?.code ?? '?'} ${String(er?.title ?? er?.message ?? '').slice(0, 200)}`);
        }
      }
    }
  }

  /** node:http handler: GET <path> is Meta's verification; POST <path> signed with the app secret, else 401, nothing done. */
  handler(path, onPayload) {
    let q = Promise.resolve();
    return (req, res) => {
      const end = (code, t) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(`${t}\n`); };
      let u;
      try { u = new URL(req.url, 'http://x'); } catch { return end(400, 'bad url'); }
      if (u.pathname !== path) { req.resume(); return end(404, 'not found'); }
      if (req.method === 'GET') {
        const got = Buffer.from(u.searchParams.get('hub.verify_token') ?? ''), want = Buffer.from(this.verifyToken ?? '');
        const ch = u.searchParams.get('hub.challenge') ?? '';
        if (u.searchParams.get('hub.mode') !== 'subscribe' || want.length === 0 || got.length !== want.length || !timingSafeEqual(got, want) || !/^[\w.-]{1,512}$/.test(ch)) return end(403, 'verification refused');
        this.log('webhook verified by Meta');
        res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(ch);
      }
      if (req.method !== 'POST') { req.resume(); return end(405, 'GET or POST'); }
      const parts = []; let n = 0, big = false;
      req.on('data', (d) => { n += d.length; if (n > BODY_MAX) { big = true; req.destroy(); } else parts.push(d); });
      req.on('error', () => {});
      req.on('end', () => {
        if (big) return end(413, 'too large');
        const raw = Buffer.concat(parts);
        const sig = String(req.headers['x-hub-signature-256'] ?? '');
        const want = Buffer.from(`sha256=${createHmac('sha256', this.appSecret ?? '').update(raw).digest('hex')}`), got = Buffer.from(sig);
        if (!this.appSecret || got.length !== want.length || !timingSafeEqual(got, want)) return end(401, 'bad signature');
        let p;
        try { p = JSON.parse(raw.toString('utf8')); } catch { return end(400, 'not JSON'); }
        q = q.then(() => onPayload(p)).then(() => end(200, 'ok'), (e) => { this.log(e.message); end(500, 'failed'); });
      });
    };
  }
}

// ── config, setup, run, the CLI's `whatsapp` subcommand ────────────────────────────────────────────────────────────────
const home = (p) => (typeof p === 'string' && p.startsWith('~/') ? homedir() + p.slice(1) : p);
const defaultDir = () => join(homedir(), '.config', 'sigelo-bridge');
function secret(path, what) {
  if (typeof path !== 'string') throw new Error(`${what}: missing`);
  const st = statSync(path);
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) throw new Error(`${what}: ${path} is readable by others (chmod 600)`);
  const s = readFileSync(path, 'utf8').trim();
  if (s === '') throw new Error(`${what}: ${path} is empty`);
  return s;
}
const put = (path, s) => { writeFileSync(path, `${s}\n`, { mode: 0o600 }); chmodSync(path, 0o600); };

/** whatsapp.json → what run() needs. Throws naming the field. */
export function load(file) {
  if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) throw new Error(`${file} is readable by others (chmod 600)`);
  const c = JSON.parse(readFileSync(file, 'utf8'));
  if (c.channel !== 'whatsapp') throw new Error('channel: whatsapp');
  if (typeof c.identity !== 'string') throw new Error('identity: the bridge\'s own identity file (setup enrols it)');
  if (typeof c.desk !== 'string' || c.desk === '') throw new Error('desk: the agent\'s contact name or DID on this bridge');
  if (!/^\d{5,25}$/.test(String(c.phone_number_id ?? ''))) throw new Error('phone_number_id: the digits of the phone number id');
  const allow = c.allow ?? '*';
  if (allow !== '*' && !(Array.isArray(allow) && allow.every((x) => normHandle(x) === x))) throw new Error('allow: "*" or a list of handles (wa:+4915112345678)');
  if (c.reply_approval !== undefined && typeof c.reply_approval !== 'boolean') throw new Error('reply_approval: true or false');
  for (const k of ['quota', 'brake', 'file_max']) if (c[k] !== undefined && (!Number.isSafeInteger(c[k]) || c[k] < 1)) throw new Error(`${k}: a whole number ≥ 1`);
  if (c.file_max > FILE_MAX) throw new Error(`file_max: at most ${FILE_MAX} (8 MiB, the file lane's cap)`);
  let url;
  try { url = new URL(c.webhook?.url); } catch { throw new Error('webhook.url: the public https URL Meta posts to'); }
  if (url.protocol !== 'https:') throw new Error('webhook.url: https only (Meta needs a valid certificate)');
  const [host, port] = String(c.webhook.listen ?? LISTEN).split(/:(?=\d+$)/);
  if (!Number.isSafeInteger(Number(port))) throw new Error('webhook.listen: host:port');
  const identity = home(c.identity), base = identity.replace(/\.json$/, '');
  return {
    channel: 'whatsapp', identity, desk: c.desk, allow, approve: c.reply_approval === true, quota: c.quota ?? QUOTA, brake: c.brake ?? BRAKE,
    fileMax: c.file_max ?? FILE_MAX, phoneNumberId: String(c.phone_number_id), token: secret(home(c.token_file), 'token_file'),
    appSecret: secret(home(c.app_secret_file), 'app_secret_file'), verifyToken: secret(home(c.verify_token_file), 'verify_token_file'),
    cli: c.sigelo_agent ?? 'sigelo-agent', api: c.api, spool: home(c.spool ?? `${base}.spool`), state: `${base}.whatsapp.json`, tmp: `${base}.whatsapp.tmp`,
    webhook: { url: url.href, path: url.pathname, host, port: Number(port) },
  };
}

/** Runs until stop(): the watcher, the webhook server, the desk's replies read every `every` ms. */
export async function run(cfg, o = {}) {
  const log = o.log ?? ((l) => process.stderr.write(`sigelo-bridge: ${l}\n`));
  const store = new Store(cfg.state);
  let sigelo = null;
  const net = new WhatsApp({ token: cfg.token, phoneNumberId: cfg.phoneNumberId, appSecret: cfg.appSecret, verifyToken: cfg.verifyToken, api: cfg.api, fetch: o.fetch, log, now: o.now, sleep: o.sleep, store,
    tellDesk: async (line) => { net.log(`to the desk: ${line}`); const r = await sigelo.run(['send', cfg.desk, '-'], line); if (r.code !== 0) throw new Error(`send to the desk: ${String(r.err).trim().split('\n').pop()}`); } });
  const say = (l) => log(net.scrub(l));
  sigelo = new Sigelo({ identity: cfg.identity, spool: cfg.spool, desk: cfg.desk, cli: cfg.cli, log: say, ...(o.sigeloRun && { run: o.sigeloRun }) });
  const desk = await sigelo.resolveDesk();
  const me = await net.check();
  const bridge = new Bridge({ net, sigelo, store, allow: cfg.allow, approve: cfg.approve, quota: cfg.quota, brake: cfg.brake, fileMax: cfg.fileMax, tmp: cfg.tmp, log: say, now: o.now });
  const stopWatch = o.watch === false ? () => {} : sigelo.watch();
  const onMessage = async (m) => { const r = await bridge.inbound(m); if (r !== 'sent') say(`${m.handle}: ${r}`); };
  const srv = createServer(net.handler(cfg.webhook.path, (p) => net.handle(p, onMessage)));
  await new Promise((r, j) => { srv.once('error', j); srv.listen(cfg.webhook.port, cfg.webhook.host, r); });
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    bridge.outboundOnce().catch((e) => say(e.message)).finally(() => { busy = false; });
  }, o.every ?? 1000);
  say(`${me.verified_name ?? 'WhatsApp'} (${me.display_phone_number ?? cfg.phoneNumberId}) ↔ ${desk.name} (webhook ${cfg.webhook.url}, listening on ${cfg.webhook.host}:${srv.address().port})${cfg.approve ? '; each reply waits for the operator\'s Allow' : ''}`);
  return { bridge, net, store, port: srv.address().port, async stop() { clearInterval(timer); stopWatch(); srv.close(); srv.closeAllConnections?.(); } };
}

/**
 * The questions (ask(q) → the answer), then the secret and config files (0600) and, when none is there, the bridge's identity
 * enrolled under the operator (`sigelo-agent init --enrol`). → the config path. o: { config?, dir?, ask, say, api?, fetch?, cli?, run?, once? }
 */
export async function setup(o) {
  const dir = o.dir ?? defaultDir(), say = o.say;
  const config = o.config ?? join(dir, 'whatsapp.json');
  const d = dirname(config);
  mkdirSync(d, { recursive: true, mode: 0o700 });
  const f = { token: join(d, 'whatsapp.token'), app: join(d, 'whatsapp.app-secret'), verify: join(d, 'whatsapp.verify-token') }, identity = join(d, 'whatsapp.local.json');
  say(privacyNote('WhatsApp'));
  say('You need: a Meta business portfolio, an app with WhatsApp added, a number of its own (not one in the WhatsApp app), a System User token.');
  let token, pnid, me;
  for (;;) {
    token = (await o.ask('Access token (Business Settings > System users > Generate token, with whatsapp_business_messaging): ')).trim();
    pnid = (await o.ask('Phone number id (WhatsApp Manager or the app\'s API Setup; the id, not the number): ')).trim();
    try { me = await new WhatsApp({ token, phoneNumberId: pnid, api: o.api, fetch: o.fetch }).check(); break; } catch (e) {
      say(`not a working token and phone number id: ${String(e.message).split(token || '\0').join('<secret>')}`);
      if (o.once) throw new Error('setup: no working token');
    }
  }
  say(`number ${me.display_phone_number ?? '?'} (${me.verified_name ?? 'no display name yet'})`);
  put(f.token, token);
  let app;
  for (;;) {
    app = (await o.ask('App secret (App Dashboard > App settings > Basic; it signs every webhook): ')).trim();
    if (/^[A-Za-z0-9]{16,128}$/.test(app)) break;
    say('not an app secret (letters and digits, as Meta shows it)');
    if (o.once) throw new Error('setup: no app secret');
  }
  put(f.app, app);
  let verify = (await o.ask('Verify token (any word you also type into the App Dashboard; Enter for a random one): ')).trim();
  if (verify === '') { verify = randomBytes(16).toString('hex'); say(`verify token: ${verify}`); }
  put(f.verify, verify);
  let url;
  for (;;) {
    const a = (await o.ask(`Webhook public URL (https://…/whatsapp; your reverse proxy or tunnel forwards it to ${LISTEN}): `)).trim();
    try { url = new URL(a); if (url.protocol === 'https:') break; } catch {}
    say('https only, with a certificate Meta accepts (not self-signed): e.g. https://shop.example.com/whatsapp');
    if (o.once) throw new Error('setup: no webhook URL');
  }
  const a = (await o.ask('Who may write? * for anyone, or handles like wa:+4915112345678, comma-separated [*]: ')).trim();
  let allow = '*';
  if (a !== '' && a !== '*') {
    allow = a.split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const h = normHandle(x); if (h === null) say(`${x}: not a handle, left out`); return h; }).filter(Boolean);
  }
  const approve = /^y/i.test((await o.ask('Approve each reply on your phone before it goes? [y/N]: ')).trim());
  if (!existsSync(identity)) {
    const code = (await o.ask('Enrol code from your app (or on your machine: sigelo-agent enrol --name bridge:whatsapp): ')).trim();
    const r = await (o.run ?? runCli)(o.cli ?? 'sigelo-agent', ['init', '--enrol', code, '--wait', '60', '--identity', identity]);
    if (r.code !== 0) throw new Error(`setup: init --enrol: ${String(r.err).trim().split('\n').pop()}`);
    say(`enrolled: ${identity}`);
  } else say(`identity: ${identity} (kept)`);
  const desk = (await o.ask('The desk: your agent\'s name here, or its DID [desk]: ')).trim() || 'desk';
  const c = { channel: 'whatsapp', identity, desk, phone_number_id: pnid, token_file: f.token, app_secret_file: f.app, verify_token_file: f.verify,
    webhook: { url: url.href, listen: LISTEN }, allow, reply_approval: approve, quota: QUOTA, brake: BRAKE, file_max: FILE_MAX };
  writeFileSync(config, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 }); chmodSync(config, 0o600);
  say(`config: ${config}`);
  say(`Your reverse proxy: ${url.pathname} → http://${LISTEN}${url.pathname} (README: nginx and Caddy lines)`);
  say(`App Dashboard > WhatsApp > Configuration: Callback URL ${url.href}, the verify token, then subscribe the "messages" field`);
  say(`Pair it with the desk, on the machine that runs the desk: sigelo-agent link bridge:whatsapp ${desk} --purpose "whatsapp customers" --name-a bridge:whatsapp --operator`);
  say(`Then run: sigelo-bridge whatsapp${o.config ? ` --config ${config}` : ''}`);
  return config;
}

const USAGE = 'usage: sigelo-bridge whatsapp [setup] [--config <file>]\n       sigelo-bridge whatsapp template <wa:+…> <template name> <language code> [value | name=value …] [--config <file>]';
/** `sigelo-bridge whatsapp …` (cli.mjs hands its arguments here). Exit 2: bad config or usage. */
export async function main(args) {
  const i = args.indexOf('--config'), config = i >= 0 ? args[i + 1] : undefined;
  if (i >= 0) args.splice(i, 2);
  const err = (m) => { console.error(`sigelo-bridge: ${m}`); process.exit(2); };
  const verb = args.shift();
  if (verb === 'setup' && args.length === 0) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { await setup({ config, ask: (q) => rl.question(q), say: (l) => console.log(l) }); } catch (e) { err(e.message); } finally { rl.close(); }
    process.exit(0);
  }
  if (verb === 'template') {
    const [h, name, lang, ...params] = args;
    if (!h || !name || !lang) err(USAGE);
    try {
      const cfg = load(config ?? join(defaultDir(), 'whatsapp.json')), handle = normHandle(h);
      if (handle === null) throw new Error(`${h}: not a handle (wa:+4915112345678)`);
      const s = new Store(cfg.state).s;
      if (!Object.hasOwn(s.handles, handle)) throw new Error(`${handle} never wrote here: send templates only to customers who opted in to your messages`);
      const net = new WhatsApp({ token: cfg.token, phoneNumberId: cfg.phoneNumberId, api: cfg.api });
      console.log(`sent template ${name} to ${handle}: ${await net.template(chatOf(handle), name, lang, params).catch((e) => { throw new Error(net.scrub(e.message)); })}`);
    } catch (e) { err(e.message); }
    process.exit(0);
  }
  if (verb !== undefined || args.length > 0) err(USAGE);
  let b;
  try { b = await run(load(config ?? join(defaultDir(), 'whatsapp.json'))); } catch (e) { err(e.message); }
  const bye = async () => { await b.stop(); process.exit(0); };
  process.on('SIGINT', bye).on('SIGTERM', bye);
}
