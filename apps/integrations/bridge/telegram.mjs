// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-bridge telegram: the Telegram Bot API over fetch (https://core.telegram.org/bots/api), no library.
// In: long polling (getUpdates) by default, no inbound port; or a webhook whose every request carries
// X-Telegram-Bot-Api-Secret-Token (else 401, nothing done). Out: sendMessage (≤ 4,096 characters a part, longer split),
// sendPhoto / sendDocument. Paced: one message a second per chat, one every 3 s in a group (Telegram's limits).
// The token is in every API URL: it is never logged (scrub), and an error names the method, never the URL.
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { split } from './channel.mjs';

export const TEXT_PART = 4096;
const PHOTO_MAX = 10 * 1024 * 1024, BODY_MAX = 1 << 20;
const PHOTO_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const KINDS = ['document', 'video', 'audio', 'voice', 'animation'];

export class TelegramError extends Error {
  constructor(method, status, d) { super(`telegram ${method}: ${d?.error_code ?? status} ${String(d?.description ?? '').slice(0, 200)}`); this.status = d?.error_code ?? status; this.retry = d?.parameters?.retry_after; }
}

export class Telegram {
  /** o: { token, api? (default https://api.telegram.org), fetch?, log?, sleep?, now? } */
  constructor(o) {
    if (typeof o.token !== 'string' || !/^\d+:[\w-]{20,}$/.test(o.token)) throw new Error('token: the bot token BotFather gave (digits:letters)');
    this.name = 'telegram'; this.label = 'Telegram';
    this.token = o.token; this.api = (o.api ?? 'https://api.telegram.org').replace(/\/+$/, '');
    this.fetch = o.fetch ?? globalThis.fetch;
    this.log = (l) => (o.log ?? (() => {}))(this.scrub(l));
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? (() => Date.now());
    this.next = new Map();             // chat → the earliest time its next message may go
  }
  scrub(s) { return String(s).split(this.token).join('<token>'); }

  async call(method, params = {}, form = null) {
    let r, d;
    try {
      r = await this.fetch(`${this.api}/bot${this.token}/${method}`, form ? { method: 'POST', body: form, signal: AbortSignal.timeout(120000) }
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(((params.timeout ?? 0) + 30) * 1000) });
      d = await r.json();
    } catch (e) { throw new Error(`telegram ${method}: ${this.scrub(e.cause?.code ?? e.message)}`); }
    if (!r.ok || d?.ok !== true) throw new TelegramError(method, r.status, d);
    return d.result;
  }
  getMe() { return this.call('getMe'); }
  getUpdates(offset, timeout = 25) { return this.call('getUpdates', { offset, timeout, allowed_updates: ['message'] }); }
  setWebhook(url, secret) { return this.call('setWebhook', { url, secret_token: secret, allowed_updates: ['message'] }); }
  deleteWebhook() { return this.call('deleteWebhook', {}); }
  async download(fileId) {
    const f = await this.call('getFile', { file_id: fileId });
    let r;
    try { r = await this.fetch(`${this.api}/file/bot${this.token}/${f.file_path}`, { signal: AbortSignal.timeout(120000) }); } catch (e) { throw new Error(`telegram file: ${this.scrub(e.cause?.code ?? e.message)}`); }
    if (!r.ok) throw new Error(`telegram file: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }

  /** One send, paced per chat; a 429 waits its retry_after (at most 3 tries). */
  async paced(chat, group, method, params, form) {
    for (let i = 0; ; i++) {
      const wait = (this.next.get(chat) ?? 0) - this.now();
      if (wait > 0) await this.sleep(wait);
      this.next.set(chat, this.now() + (group ? 3000 : 1000));
      try { return await this.call(method, params, form?.()); } catch (e) {
        if (e.status !== 429 || i >= 2) throw e;
        await this.sleep(Math.min(Number(e.retry) || 1, 60) * 1000);
      }
    }
  }
  /** The bridge's own short line to a chat (the brake, the cap). */
  send(chat, text, re) { return this.paced(chat, chat < 0, 'sendMessage', { chat_id: chat, text, ...(re && { reply_parameters: { message_id: re, allow_sending_without_reply: true } }) }); }
  /** The desk's reply: the text in parts, then each file (a photo as a photo, anything else as a document). */
  async reply({ chat, re, text, files = [] }) {
    const group = Number(chat) < 0;
    let first = true;
    for (const part of split(text ?? '', TEXT_PART)) {
      await this.paced(chat, group, 'sendMessage', { chat_id: chat, text: part, ...(first && re && { reply_parameters: { message_id: re, allow_sending_without_reply: true } }) });
      first = false;
    }
    for (const f of files) {
      const bytes = readFileSync(f.path), photo = PHOTO_EXT.has(extname(f.name).toLowerCase()) && bytes.length <= PHOTO_MAX;
      const form = () => {
        const fd = new FormData();
        fd.append('chat_id', String(chat));
        fd.append(photo ? 'photo' : 'document', new Blob([bytes], f.mime ? { type: f.mime } : {}), basename(f.name));
        return fd;
      };
      await this.paced(chat, group, photo ? 'sendPhoto' : 'sendDocument', {}, form);
    }
  }

  /**
   * An update → the bridge's message, or null (not a message to relay: a channel post, a bot, a service message).
   * Handle tg:<chat id>: a person's private chat, or a group (negative id; privacy mode on, the bot sees only commands and
   * replies to it there). Display: the sender's name as Telegram gives it (theirs to choose: data, never proof).
   */
  toMessage(u) {
    const m = u?.message;
    if (!m || typeof m.chat?.id !== 'number' || m.from?.is_bot === true) return null;
    const who = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') + (m.from?.username ? ` (@${m.from.username})` : '');
    const group = m.chat.type === 'group' || m.chat.type === 'supergroup';
    if (!group && m.chat.type !== 'private') return null;
    const files = [];
    if (Array.isArray(m.photo) && m.photo.length > 0) {
      const p = m.photo[m.photo.length - 1];
      files.push({ id: p.file_id, name: `photo-${m.message_id}.jpg`, size: p.file_size ?? 0, mime: 'image/jpeg' });
    }
    for (const k of KINDS) if (m[k]?.file_id) files.push({ id: m[k].file_id, name: m[k].file_name ?? `${k}-${m.message_id}${{ voice: '.ogg', video: '.mp4', animation: '.mp4', audio: '.mp3' }[k] ?? ''}`, size: m[k].file_size ?? 0, mime: m[k].mime_type });
    return {
      id: `${m.chat.id}:${m.message_id}`, update: u.update_id, handle: `tg:${m.chat.id}`, chat: m.chat.id, mid: m.message_id,
      display: (group ? `${who || 'someone'} in ${m.chat.title ?? 'a group'}` : who).slice(0, 80),
      text: m.text ?? m.caption ?? '',
      files: files.map((f) => ({ ...f, fetch: () => this.download(f.id) })),
    };
  }

  /** Long polling until stopped: each update to onUpdate in order; the offset kept (store) only once it was handled. */
  poll(store, onUpdate, o = {}) {
    let stopped = false, wait = 0;
    const loop = async () => {
      await this.deleteWebhook().catch((e) => this.log(e.message));
      while (!stopped) {
        try {
          const us = await this.getUpdates(store.s.offset, o.timeout ?? 25);
          for (const u of us) {
            if (stopped) return;
            await onUpdate(u);
            store.s.offset = u.update_id + 1;
            store.save();
          }
          wait = 0;
        } catch (e) {
          if (stopped) return;
          wait = Math.min(wait ? wait * 2 : 2000, 300000);
          this.log(`${e.message}; again in ${wait / 1000} s`);
          await this.sleep(wait);
        }
      }
    };
    const done = loop();
    return { stop: () => { stopped = true; }, done };
  }

  /** node:http handler for the webhook: POST <path> with the secret token header, else 401; an update once (200 either way). */
  handler(path, secret, onUpdate) {
    const want = Buffer.from(secret);
    let q = Promise.resolve();
    return (req, res) => {
      const end = (code, t) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(`${t}\n`); };
      if (req.method !== 'POST' || req.url !== path) return end(404, 'not found');
      const got = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''));
      if (got.length !== want.length || !timingSafeEqual(got, want)) { req.resume(); return end(401, 'bad secret token'); }
      const parts = []; let n = 0, big = false;
      req.on('data', (d) => { n += d.length; if (n > BODY_MAX) { big = true; req.destroy(); } else parts.push(d); });
      req.on('error', () => {});
      req.on('end', () => {
        if (big) return end(413, 'too large');
        let u;
        try { u = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return end(400, 'not JSON'); }
        q = q.then(() => onUpdate(u)).then(() => end(200, 'ok'), (e) => { this.log(e.message); end(500, 'failed'); });
      });
    };
  }
}
