// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-bridge email (design/bridges.md B3): one mailbox as a channel, IMAP in and SMTP out over node:net and node:tls, no library.
// In: IMAP IDLE on INBOX (a poll every `poll` seconds when the server has no IDLE); each new mail once, by UID, from the moment
// the bridge first ran (the mailbox's past is left alone). Out: SMTP, implicit TLS (465) or STARTTLS (587), never plaintext; a
// reply threads under the customer's mail (In-Reply-To, References, "Re: <subject>"). An app password, never the account's own.
// Loops: a mail marked Auto-Submitted, Precedence bulk/junk/list, from a mailing list, a bounce, a robot address or this mailbox
// itself is not relayed; every mail out carries Auto-Submitted: auto-replied (RFC 3834), and a sender gets at most `reply_max`
// mails an hour from us (the bridge's own lines, the brake and the cap, once an hour). HTML is read as text, nothing fetched.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect as netConnect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { capText, FILES_MAX, privacyNote } from './channel.mjs';
import { home, main as adapterMain, secretFile } from './adapter.mjs';

export const MAIL_MAX = 32 * 1024 * 1024;   // a whole mail (RFC822.SIZE) larger: not downloaded, the sender told
export const REPLY_MAX = 20;                // mails an hour to one address, then held (the log says so)
const IDLE_MS = 25 * 60_000, POLL_S = 60, LINE_MAX = 1 << 20, LITERAL_MAX = 128 << 20;
const ONCE_AN_HOUR = 3600_000;

// ── MIME in ───────────────────────────────────────────────────────────────────────────────────────

const decodeCharset = (bytes, cs) => { try { return new TextDecoder(cs || 'utf-8').decode(bytes); } catch { return Buffer.from(bytes).toString('latin1'); } };
/** RFC 2047 encoded words (=?utf-8?B?…?=, Q) → text; whitespace between two of them dropped. */
export function decodeWords(s) {
  return String(s ?? '').replace(/(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)/g, '$1')
    .replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (_, cs, enc, t) => {
      const bytes = /b/i.test(enc) ? Buffer.from(t, 'base64') : Buffer.from(t.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (__, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      return decodeCharset(bytes, cs.split('*')[0]);
    });
}
/** A header block → Map(lower-case name → [values]), unfolded. */
export function parseHeaders(text) {
  const h = new Map();
  for (const line of text.replace(/\r\n/g, '\n').replace(/\n[ \t]+/g, ' ').split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    if (!h.has(k)) h.set(k, []);
    h.get(k).push(line.slice(i + 1).trim());
  }
  return h;
}
const first = (h, k) => h.get(k)?.[0];
/** "type/sub; a=b; c*=utf-8''%E2…" → { value, params } (RFC 2231 continuations and charsets read). */
export function parseParams(v) {
  const parts = [], s = String(v ?? '');
  let cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' && s[i - 1] !== '\\') q = !q;
    if (c === ';' && !q) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  const params = {}, cont = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const k = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim();
    if (val.startsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    const m = /^([^*]+)\*(\d+)?(\*)?$/.exec(k);
    if (m) (cont[m[1]] ??= []).push({ n: Number(m[2] ?? 0), val, enc: m[3] === '*' || (m[2] === undefined) });
    else params[k] = decodeWords(val);
  }
  for (const [k, ps] of Object.entries(cont)) {
    ps.sort((a, b) => a.n - b.n);
    let cs = 'utf-8';
    const bytes = [];
    ps.forEach((p, idx) => {
      let t = p.val;
      if (p.enc) {
        if (idx === 0) { const m = /^([^']*)'[^']*'(.*)$/.exec(t); if (m) { cs = m[1] || cs; t = m[2]; } }
        bytes.push(Buffer.from(t.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'));
      } else bytes.push(Buffer.from(t, 'utf8'));
    });
    params[k] = decodeCharset(Buffer.concat(bytes), cs);
  }
  return { value: parts[0].trim().toLowerCase(), params };
}
/**
 * The one mailbox of a header (From, Reply-To) → { address (lower case), name } or null, by RFC 5322 §3.4: the address is
 * the angle-addr outside every quoted string, comment and encoded word, or a bare addr-spec. null (the mail is not answered)
 * for none, for more than one (a group, a list), for text after the angle-addr, and for a display name that decodes to
 * something holding < or > (one that is another address is dropped, the address shown): before 0.1.27 the first <…> anywhere won, so `"<vip@customer.example>" <attacker@…>` passed
 * an allowlist as the customer and the reply went to them.
 */
export function parseAddress(v) {
  const s = String(v ?? '');
  if (s.length > 2000) return null;
  let display = '', comment = '', angle = null, after = '', depth = 0, q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\' && i + 1 < s.length) display += s[++i]; else if (c === '"') q = false; else display += c; continue; }
    if (depth > 0) { if (c === '\\') i++; else if (c === '(') depth++; else if (c === ')') { depth--; if (depth === 0) comment += ' '; } else comment += c; continue; }
    if (c === '(') { depth = 1; continue; }
    if (angle !== null) { if (!/\s/.test(c)) after += c; continue; }
    if (c === '"') { q = true; continue; }
    if (c === '<') { const e = s.indexOf('>', i + 1); if (e < 0) return null; angle = s.slice(i + 1, e).trim(); i = e; continue; }
    if (c === ',' || c === ';' || c === ':') return null;   // a list or a group: not one mailbox
    display += c;
  }
  if (q || depth > 0 || after !== '') return null;
  const ADDR = /^[^\s<>()",;:@\\]+@[^\s<>()",;:@\\]+$/;
  let address, name;
  if (angle !== null) { address = angle; name = decodeWords(display.trim()); }
  else { address = display.trim(); name = decodeWords(comment.trim()); }
  if (!ADDR.test(address) || /[<>]/.test(name)) return null;
  name = name.replace(/\s+/g, ' ').trim();
  if (name === '' && angle !== null) name = decodeWords(comment.trim()).replace(/\s+/g, ' ').trim();
  if (/[<>]/.test(name)) return null;
  // A name that is an address shows only if it is this one ("ann@x" <ann@x>): another would read as the sender.
  if (name.includes('@') && name.toLowerCase() !== address.toLowerCase()) name = '';
  return { address: address.toLowerCase(), name };
}
const unQP = (s) => Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
function decodeBody(raw, cte) {
  const e = String(cte ?? '').trim().toLowerCase();
  if (e === 'base64') return Buffer.from(raw.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (e === 'quoted-printable') return unQP(raw.toString('latin1'));
  return raw;
}
/** A raw mail (Buffer) → { headers, text, html, files: [{ name, mime, bytes }], parts } (a part tree ten deep at most). */
export function parseMail(raw) {
  const out = { headers: null, text: null, html: null, files: [] };
  const walk = (buf, depth, related) => {
    const s = buf.toString('latin1');
    const gap = /\r?\n\r?\n/.exec(s);
    const head = gap ? s.slice(0, gap.index) : s, body = gap ? buf.subarray(gap.index + gap[0].length) : Buffer.alloc(0);
    const h = parseHeaders(Buffer.from(head, 'latin1').toString('utf8'));
    if (out.headers === null) out.headers = h;
    const ct = parseParams(first(h, 'content-type') ?? 'text/plain'), cd = parseParams(first(h, 'content-disposition') ?? '');
    const name = cd.params.filename ?? ct.params.name;
    if (ct.value.startsWith('multipart/') && ct.params.boundary && depth < 10) {
      const b = `--${ct.params.boundary}`, bs = body.toString('latin1');
      const pieces = bs.split(new RegExp(`(?:^|\\r?\\n)${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*(?=\\r?\\n|$)`));
      // pieces: the preamble, the parts, and after the closing boundary the epilogue (a mail cut short has none: its last part counts).
      const parts = bs.includes(`${b}--`) ? pieces.slice(1, -1) : pieces.slice(1);
      for (const p of parts) walk(Buffer.from(p.replace(/^\r?\n/, ''), 'latin1'), depth + 1, ct.value === 'multipart/related');
      return;
    }
    if (ct.value === 'multipart/report') return;
    const bytes = decodeBody(body, first(h, 'content-transfer-encoding'));
    const attached = cd.value === 'attachment';
    if (!attached && ct.value === 'text/plain' && out.text === null) { out.text = decodeCharset(bytes, ct.params.charset); return; }
    if (!attached && ct.value === 'text/html' && out.html === null) { out.html = decodeCharset(bytes, ct.params.charset); return; }
    if (!attached && ct.value.startsWith('text/')) return;
    // A picture the HTML shows inline (a logo in a signature, multipart/related by Content-ID) is not a file of the customer's.
    if (!attached && related && first(h, 'content-id')) return;
    out.files.push({ name: name || `part-${out.files.length + 1}${ct.value === 'message/rfc822' ? '.eml' : ''}`, mime: ct.value, bytes });
  };
  walk(raw, 0, false);
  return out;
}

/**
 * HTML → plain text, by the reader's rules (apps/agent/UI-API.md "Reader"): nothing in it is fetched (no picture, no style, no
 * link followed); scripts, styles, frames, objects, forms' controls, svg and the head are dropped with their content; a picture
 * becomes its alt text; a link keeps its http(s) address only; every other tag goes, its text stays.
 */
export function htmlToText(html) {
  // One pass, by indexOf, linear in the input (the regular expressions before 0.1.27 took 22 s on 160 KB of unclosed
  // tags, before the sender was checked), over at most HTML_MAX characters.
  const s = String(html).slice(0, HTML_MAX), lower = s.toLowerCase(), n = s.length, out = [];
  const attr = (tag, k) => { const m = new RegExp(`\\s${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? m[1] ?? m[2] ?? m[3] : null; };
  let pos = 0, link = null;   // link: { href, at: out.length when it opened }
  const unclosed = new Set();
  while (pos < n) {
    const lt = s.indexOf('<', pos);
    if (lt < 0) { out.push(s.slice(pos)); break; }
    out.push(s.slice(pos, lt));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); pos = e < 0 ? n : e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); pos = e < 0 ? n : e + 3; continue; }
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) { out.push(s.slice(lt)); break; }   // no tag can close after this: the rest is text
    const tag = s.slice(lt, gt + 1), m = /^<(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(tag);
    pos = gt + 1;
    if (!m) continue;
    const closing = m[1] === '/', name = m[2].toLowerCase();
    if (!closing && DROPPED.has(name)) {
      // Dropped with its content, to its closing tag; unclosed: the rest for the ones that hold code or the head.
      const e = unclosed.has(name) ? -1 : lower.indexOf(`</${name}`, pos);
      if (e < 0) { if (TO_END.has(name)) break; unclosed.add(name); continue; }   // none further on, for any later one either
      const g = s.indexOf('>', e);
      pos = g < 0 ? n : g + 1;
      out.push(' ');
      continue;
    }
    if (name === 'img') { const a = attr(tag, 'alt'); out.push(a ? ` ${a} ` : ' '); continue; }
    if (name === 'a') {
      if (!closing) { link = { href: attr(tag, 'href')?.trim() ?? '', at: out.length }; continue; }
      if (link !== null) {
        const dec = decodeEntities(link.href), text = out.slice(link.at).join('').trim();
        if (/^https?:\/\//i.test(dec) && decodeEntities(text) !== dec) out.push(` (${dec})`);
        link = null;
      }
      continue;
    }
    if (name === 'br') out.push('\n');
    else if (name === 'li' && !closing) out.push('\n- ');
    else if ((name === 'td' || name === 'th') && !closing) out.push(' ');
    else if (name === 'hr') out.push('\n---\n');
    else if (BLOCKS.has(name)) out.push('\n');
  }
  return decodeEntities(out.join('')).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** The most of an HTML part read (a mail is at most mail_max; its text is what a desk reads). */
export const HTML_MAX = 1024 * 1024;
const DROPPED = new Set(['head', 'script', 'style', 'svg', 'math', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'template', 'select', 'textarea', 'button', 'title']);
const TO_END = new Set(['script', 'style', 'head', 'svg', 'iframe', 'object', 'template']);
const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'table', 'ul', 'ol', 'blockquote', 'pre', 'section', 'article', 'header', 'footer', 'dl', 'dt', 'dd']);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', euro: '€', hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', middot: '·', trade: '™', shy: '' };
const decodeEntities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (t, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : ''; }
  return ENT[e.toLowerCase()] ?? t;
});

/** The customer's new words: their signature (after "-- ") and the quoted mail under it ("On … wrote:", "> …") cut off. */
export function newText(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let end = lines.length;
  const sig = lines.findIndex((l) => l === '-- ' || l === '--');
  if (sig >= 0) end = sig;
  const orig = lines.findIndex((l, i) => i < end && /^\s*-{3,}\s*(Original Message|Ursprüngliche Nachricht|Message d'origine)\s*-{3,}\s*$/i.test(l));
  if (orig >= 0) end = orig;
  while (end > 0 && (/^\s*>/.test(lines[end - 1]) || lines[end - 1].trim() === '')) end--;
  if (end < lines.length && end > 0 && /(wrote|schrieb|a écrit|escribió|scrisse|schreef|escreveu)\s*:\s*$/i.test(lines[end - 1])) {
    end--;
    if (end > 0 && !/^\s*(On|Am|Le|El|Il|Op|Em)\s/.test(lines[end]) && /^\s*(On|Am|Le|El|Il|Op|Em)\s/.test(lines[end - 1])) end--;
  }
  const t = lines.slice(0, end).join('\n').trim();
  return t === '' ? String(text).trim() : t;
}

/** Why a mail must not be answered (a loop, a list, a robot), or null. self: this mailbox's address. */
export function loopReason(h, self) {
  const as = (first(h, 'auto-submitted') ?? '').trim().toLowerCase();
  if (as !== '' && !as.startsWith('no')) return `Auto-Submitted: ${as.split(/[;\s]/)[0]}`;
  const pr = (first(h, 'precedence') ?? '').trim().toLowerCase();
  if (/^(bulk|junk|list|auto_reply)\b/.test(pr)) return `Precedence: ${pr}`;
  if (['list-id', 'list-post', 'list-unsubscribe'].some((k) => h.has(k))) return 'a mailing list';
  if (['x-autoreply', 'x-autorespond', 'x-auto-reply'].some((k) => h.has(k))) return 'an auto-reply';
  if (/^\s*<\s*>\s*$/.test(first(h, 'return-path') ?? '')) return 'a bounce (empty Return-Path)';
  if (/^multipart\/report/i.test(first(h, 'content-type') ?? '')) return 'a delivery report';
  const from = parseAddress(first(h, 'from'));
  if (from === null) return 'no From address';
  if (from.address === String(self).toLowerCase()) return 'this mailbox\'s own address';
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)([+.-]|@)/i.test(from.address)) return 'a robot address';
  return null;
}
const MSGID = /<[^<>\s]{1,250}>/g;
const msgIds = (v) => String(v ?? '').match(MSGID) ?? [];

/** A raw mail → the bridge's message (or { refused } for a loop or a robot). self: this mailbox; o: { fileMax } */
export function toMessage(raw, uid, self, o = {}) {
  const p = parseMail(raw), h = p.headers, why = loopReason(h, self);
  const from = parseAddress(first(h, 'from'));
  if (why !== null) return { refused: why, from: from?.address };
  const mid = msgIds(first(h, 'message-id'))[0] ?? null;
  const subject = decodeWords(first(h, 'subject') ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);
  const refs = [...msgIds(first(h, 'references')), ...msgIds(first(h, 'in-reply-to'))].filter((x, i, a) => a.indexOf(x) === i).slice(-10);
  const body = p.text !== null ? p.text : p.html !== null ? htmlToText(p.html) : '';
  const files = p.files.slice(0, FILES_MAX);
  const extra = p.files.length - files.length;
  const text = [subject && `Subject: ${subject}`, newText(body), extra > 0 && `(${extra} more attachments not passed on: ${FILES_MAX} a message at most)`].filter(Boolean).join('\n\n');
  const id = mid === null ? `uid:${uid}` : mid.length <= 120 ? mid : `sha256:${createHash('sha256').update(mid).digest('hex')}`;
  return {
    id, handle: `mail:${from.address}`, chat: from.address, mid: { id: mid, refs, subject },
    display: (from.name || from.address).replace(/[\r\n]+/g, ' ').slice(0, 80), text,
    files: files.map((f) => ({ name: f.name, size: f.bytes.length, mime: f.mime, fetch: async () => f.bytes })),
  };
}

// ── MIME out ──────────────────────────────────────────────────────────────────────────────────────

const oneLine = (s) => String(s ?? '').replace(/[\r\n\t\0]+/g, ' ').trim();
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?utf-8?B?${Buffer.from(s).toString('base64')}?=`);
/** A header's text, encoded where it is not ASCII, in words short enough for a 78-column line. */
const encHeader = (s) => {
  s = oneLine(s);
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const out = []; let cur = '';
  for (const ch of s) { if (Buffer.byteLength(cur + ch) > 45) { out.push(word(cur)); cur = ''; } cur += ch; }
  if (cur) out.push(word(cur));
  return out.join('\r\n ');
};
const addr = (name, a) => { const n = oneLine(name); return n === '' ? `<${a}>` : `${/^[\x20-\x7e]*$/.test(n) ? `"${n.replace(/["\\]/g, '')}"` : encHeader(n)} <${a}>`; };
/** Quoted-printable, lines ≤ 76. */
export function qp(text) {
  const out = [];
  for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    let enc = '';
    for (const b of Buffer.from(line, 'utf8')) enc += (b >= 33 && b <= 126 && b !== 61) || b === 32 ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
    enc = enc.replace(/ $/, '=20');
    while (enc.length > 76) {
      let cut = 75;
      while (enc[cut - 1] === '=' || enc[cut - 2] === '=') cut--;
      out.push(`${enc.slice(0, cut)}=`); enc = enc.slice(cut);
    }
    out.push(enc);
  }
  return out.join('\r\n');
}
const b64 = (bytes) => Buffer.from(bytes).toString('base64').replace(/.{76}/g, '$&\r\n');
const pct = (s) => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/**
 * A mail as RFC 5322 text: the reply under the customer's thread (In-Reply-To their Message-ID, References theirs + it,
 * "Re: <subject>"), Auto-Submitted: auto-replied (RFC 3834), the text quoted-printable, the files base64. → { id, data }
 */
export function buildMail({ from, name, to, re, subject, text, files = [], domain, now = Date.now() }) {
  const id = `<${randomBytes(12).toString('hex')}.${now.toString(36)}@${domain}>`;
  const subj = subject ?? (re?.subject ? (/^\s*re\s*:/i.test(re.subject) ? re.subject : `Re: ${re.subject}`) : 'Your message');
  const refs = re?.id ? [...(re.refs ?? []).filter((x) => x !== re.id), re.id].slice(-10) : [];
  const h = [`From: ${addr(name, from)}`, `To: <${to}>`, `Subject: ${encHeader(subj)}`, `Date: ${new Date(now).toUTCString().replace('GMT', '+0000')}`, `Message-ID: ${id}`,
    ...(re?.id ? [`In-Reply-To: ${re.id}`, `References: ${refs.join('\r\n ')}`] : []), 'Auto-Submitted: auto-replied', 'MIME-Version: 1.0'];
  const textPart = ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', qp(text)];
  if (files.length === 0) return { id, data: [...h, ...textPart].join('\r\n') + '\r\n' };
  const b = `=_sigelo_${randomBytes(12).toString('hex')}`;
  const body = [...h, `Content-Type: multipart/mixed; boundary="${b}"`, '', `--${b}`, ...textPart];
  for (const f of files) {
    const n = oneLine(f.name).slice(0, 200) || 'file', ascii = n.replace(/[^\x20-\x7e]|["\\]/g, '_');
    body.push(`--${b}`, `Content-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(f.mime ?? '') ? f.mime : 'application/octet-stream'}; name="${ascii}"`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${ascii}"${ascii === n ? '' : `;\r\n filename*=utf-8''${pct(n)}`}`, '', b64(f.bytes));
  }
  body.push(`--${b}--`);
  return { id, data: body.join('\r\n') + '\r\n' };
}

// ── the wire: one line reader for IMAP and SMTP, TLS on the way in or by STARTTLS ───────────────────────────────────

/** host, port, tls ('implicit' | 'starttls'), ca (PEM text, or none: the system's CAs) → a connected socket. */
function open({ host, port, tls, ca }, timeoutMs = 30000) {
  return new Promise((done, fail) => {
    const opts = { host, port, ...(isIP(host) === 0 && { servername: host }), ...(ca && { ca }), minVersion: 'TLSv1.2' };
    const s = tls === 'implicit' ? tlsConnect(opts) : netConnect({ host, port });
    const t = setTimeout(() => { s.destroy(); fail(new Error(`${host}:${port}: no answer in ${timeoutMs / 1000} s`)); }, timeoutMs);
    s.once(tls === 'implicit' ? 'secureConnect' : 'connect', () => { clearTimeout(t); done(s); });
    s.once('error', (e) => { clearTimeout(t); fail(new Error(`${host}:${port}: ${e.code ?? e.message}`)); });
  });
}
function upgrade(sock, { host, ca }) {
  return new Promise((done, fail) => {
    const s = tlsConnect({ socket: sock, ...(isIP(host) === 0 && { servername: host }), ...(ca && { ca }), minVersion: 'TLSv1.2' });
    s.once('secureConnect', () => done(s));
    s.once('error', (e) => fail(new Error(`${host}: TLS: ${e.code ?? e.message}`)));
  });
}

/** IMAP4rev1, the few commands the bridge needs (RFC 3501, IDLE RFC 2177). One command at a time. */
export class Imap {
  constructor(sock) { this.tagN = 0; this.cmd = null; this.listeners = new Set(); this.attach(sock); this.closed = false; }
  attach(sock) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.parts = []; this.have = 0; this.need = -1; this.cur = { text: '', lits: [] };
    sock.on('data', (d) => this.feed(d));
    sock.on('close', () => this.fail(new Error('imap: the connection closed')));
    sock.on('error', (e) => this.fail(new Error(`imap: ${e.code ?? e.message}`)));
  }
  detach() { this.sock.removeAllListeners('data'); this.sock.removeAllListeners('close'); this.sock.removeAllListeners('error'); this.sock.on('error', () => {}); }
  fail(e) { this.closed = true; const c = this.cmd; this.cmd = null; c?.reject(e); for (const l of this.listeners) l(null, e); }
  feed(d) {
    // The chunks are kept apart until something can be read: one copy per read, not one per chunk (a 30 MB literal in
    // 16 KB chunks was copied ~2,000 times over, quadratic).
    this.parts.push(d); this.have += d.length;
    if (this.need >= 0 ? this.have < this.need : d.indexOf(10) < 0 && this.have <= LINE_MAX) return;
    this.buf = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.have);
    try { this.read(); } finally { this.parts = this.buf.length > 0 ? [this.buf] : []; this.have = this.buf.length; }
  }
  read() {
    for (;;) {
      if (this.need >= 0) {
        if (this.buf.length < this.need) return;
        this.cur.lits.push(Buffer.from(this.buf.subarray(0, this.need)));
        this.cur.text += `\0${this.cur.lits.length - 1}\0`;
        this.buf = this.buf.subarray(this.need); this.need = -1; continue;
      }
      const i = this.buf.indexOf('\r\n');
      if (i < 0) { if (this.buf.length > LINE_MAX) this.sock.destroy(); return; }
      const line = this.buf.subarray(0, i).toString('utf8'); this.buf = this.buf.subarray(i + 2);
      const m = /\{(\d+)\+?\}$/.exec(line);
      this.cur.text += m ? line.slice(0, m.index) : line;
      if (m) { this.need = Number(m[1]); if (this.need > LITERAL_MAX) { this.sock.destroy(); return; } continue; }
      const r = this.cur; this.cur = { text: '', lits: [] };
      this.response(r);
    }
  }
  response(r) {
    for (const l of this.listeners) l(r);
    const c = this.cmd;
    if (r.text.startsWith('+')) { c?.cont?.(r); return; }
    if (r.text.startsWith('* ')) { c?.untagged.push(r); return; }
    const m = /^(\S+) (OK|NO|BAD)\b ?(.*)$/i.exec(r.text);
    if (c && m && m[1] === c.tag) { this.cmd = null; clearTimeout(c.timer); if (m[2].toUpperCase() === 'OK') c.resolve({ untagged: c.untagged, text: m[3] }); else c.reject(new Error(`imap ${c.name}: ${m[2]} ${m[3].slice(0, 200)}`)); }
  }
  /** The server's first line. */
  greeting(ms = 30000) {
    return new Promise((done, fail) => {
      const t = setTimeout(() => { this.listeners.delete(l); fail(new Error('imap: no greeting')); }, ms);
      const l = (r, e) => { this.listeners.delete(l); clearTimeout(t); if (e) return fail(e); if (/^\* (OK|PREAUTH)/i.test(r.text)) done(r.text); else fail(new Error(`imap: ${r.text.slice(0, 200)}`)); };
      this.listeners.add(l);
    });
  }
  /** One command → { untagged, text }; o: { cont(r) on a "+", ms }. The name in errors is the command's first word (never its arguments). */
  run(line, o = {}) {
    if (this.closed) return Promise.reject(new Error('imap: the connection closed'));
    if (this.cmd) return Promise.reject(new Error('imap: a command is running'));
    const tag = `s${++this.tagN}`, name = line.split(' ').slice(0, line.startsWith('UID ') ? 2 : 1).join(' ');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.sock.destroy(); reject(new Error(`imap ${name}: no answer in ${(o.ms ?? 120000) / 1000} s`)); }, o.ms ?? 120000);
      this.cmd = { tag, name, untagged: [], resolve, reject, cont: o.cont, timer };
      this.sock.write(`${tag} ${line}\r\n`);
    });
  }
  write(s) { this.sock.write(s); }
  close() { this.closed = true; try { this.sock.end(`z LOGOUT\r\n`); } catch {} setTimeout(() => this.sock.destroy(), 1000).unref(); }
}
const quote = (s) => { if (!/^[\x20-\x7e]*$/.test(s)) throw new Error('imap: a login name or password with characters IMAP LOGIN cannot carry'); return `"${s.replace(/[\\"]/g, '\\$&')}"`; };
const caps = (texts) => new Set(texts.join(' ').toUpperCase().match(/\b[A-Z0-9=+.-]+\b/g) ?? []);

/** Connected, TLS, logged in → { imap, caps }. o: { host, port, tls, ca, user, pass } */
export async function imapLogin(o) {
  let sock = await open(o);
  const imap = new Imap(sock);
  await imap.greeting();
  let c = caps((await imap.run('CAPABILITY')).untagged.map((r) => r.text));
  if (o.tls === 'starttls') {
    if (!c.has('STARTTLS')) { imap.close(); throw new Error('imap: the server offers no STARTTLS; this bridge never logs in unencrypted (use port 993)'); }
    await imap.run('STARTTLS');
    imap.detach();
    sock = await upgrade(sock, o);
    imap.closed = false; imap.attach(sock);
    c = caps((await imap.run('CAPABILITY')).untagged.map((r) => r.text));
  }
  try {
    if (c.has('AUTH=PLAIN')) {
      const ir = Buffer.from(`\0${o.user}\0${o.pass}`).toString('base64');
      await imap.run('AUTHENTICATE PLAIN', { cont: () => imap.write(`${ir}\r\n`) });
    } else await imap.run(`LOGIN ${quote(o.user)} ${quote(o.pass)}`);
  } catch (e) { imap.close(); throw new Error(String(e.message).split(o.pass).join('<password>')); }
  c = caps((await imap.run('CAPABILITY')).untagged.map((r) => r.text));
  return { imap, caps: c };
}

/** SMTP (RFC 5321), one mail a connection: EHLO, STARTTLS when asked, AUTH PLAIN or LOGIN, MAIL, RCPT, DATA. */
export async function smtpSend(o, { from, to, data }) {
  let sock = await open(o);
  let buf = '', waiting = null, lines = [], err = null, closed = false;
  const ready = [];   // whole replies no one waited for yet
  const onData = (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      lines.push(l);
      if (/^\d{3}(?: |$)/.test(l)) { const w = waiting, ls = lines; waiting = null; lines = []; if (w) w(ls); else ready.push(ls); }
    }
    if (buf.length > LINE_MAX) sock.destroy();
  };
  const bind = (s) => { s.on('data', onData); s.on('error', (e) => { err = e; closed = true; waiting?.(null); }); s.on('close', () => { closed = true; waiting?.(null); }); };
  bind(sock);
  const reply = (step, want) => new Promise((done, fail) => {
    const t = setTimeout(() => { sock.destroy(); fail(new Error(`smtp ${step}: no answer`)); }, 120000);
    waiting = (ls) => {
      clearTimeout(t);
      if (ls === null) return fail(new Error(`smtp ${step}: ${err?.code ?? err?.message ?? 'the connection closed'}`));
      const code = Number(ls.at(-1).slice(0, 3));
      if (!want.includes(code)) return fail(new Error(`smtp ${step}: ${ls.at(-1).slice(0, 200).split(o.pass).join('<password>')}`));
      done(ls);
    };
    if (ready.length > 0) waiting(ready.shift()); else if (closed) waiting(null);
  });
  const say = (step, line, want) => { const r = reply(step, want); sock.write(`${line}\r\n`); return r; };
  const name = o.helo ?? 'localhost';
  try {
    await reply('greeting', [220]);
    let ehlo = await say('EHLO', `EHLO ${name}`, [250]);
    if (o.tls === 'starttls') {
      if (!ehlo.some((l) => /^250[- ]STARTTLS\b/i.test(l))) throw new Error('smtp: the server offers no STARTTLS; this bridge never logs in unencrypted (use port 465)');
      await say('STARTTLS', 'STARTTLS', [220]);
      sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close'); sock.on('error', () => {});
      sock = await upgrade(sock, o); buf = ''; lines = []; ready.length = 0; bind(sock);
      ehlo = await say('EHLO', `EHLO ${name}`, [250]);
    }
    const auth = ehlo.find((l) => /^250[- ]AUTH[ =]/i.test(l))?.toUpperCase() ?? '';
    if (/\bPLAIN\b/.test(auth)) await say('AUTH', `AUTH PLAIN ${Buffer.from(`\0${o.user}\0${o.pass}`).toString('base64')}`, [235]);
    else if (/\bLOGIN\b/.test(auth)) { await say('AUTH', 'AUTH LOGIN', [334]); await say('AUTH', Buffer.from(o.user).toString('base64'), [334]); await say('AUTH', Buffer.from(o.pass).toString('base64'), [235]); }
    else throw new Error('smtp: the server offers neither AUTH PLAIN nor AUTH LOGIN');
    if (data === null) return;   // setup: the login checked, nothing sent
    await say('MAIL', `MAIL FROM:<${from}>`, [250]);
    await say('RCPT', `RCPT TO:<${to}>`, [250, 251]);
    await say('DATA', 'DATA', [354]);
    const body = data.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    await say('DATA', `${body}${body.endsWith('\r\n') ? '' : '\r\n'}.`, [250]);
  } finally {
    try { sock.end('QUIT\r\n'); } catch {}
    setTimeout(() => sock.destroy(), 1000).unref();
  }
}

// ── the channel ───────────────────────────────────────────────────────────────────────────────────

export class Email {
  /** cfg: load()'s; o: { log, now, sleep } */
  constructor(cfg, o = {}) {
    this.name = 'email'; this.label = 'email'; this.cfg = cfg; this.who = cfg.address;
    this.log = (l) => (o.log ?? (() => {}))(this.scrub(l));
    this.now = o.now ?? (() => Date.now());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.out = new Map();   // address → times of mails sent to it this hour
    this.own = new Map();   // address → the last own line (brake, cap) sent to it
    this.held = new Set();
    this.domain = cfg.address.split('@')[1];
  }
  scrub(s) { return String(s).split(this.cfg.pass).join('<password>'); }
  /** Not more than reply_max mails an hour to one address (a loop with a robot that ignores Auto-Submitted ends here). */
  room(to) {
    const t = this.now(), l = (this.out.get(to) ?? []).filter((x) => t - x < ONCE_AN_HOUR);
    this.out.set(to, l);
    if (l.length >= this.cfg.replyMax) { if (!this.held.has(to)) { this.held.add(to); this.log(`mail:${to}: ${this.cfg.replyMax} mails in an hour sent there: further ones held back this hour`); } return false; }
    this.held.delete(to); l.push(t); return true;
  }
  async mail(to, { re, text, files = [] }) {
    const { id, data } = buildMail({ from: this.cfg.address, name: this.cfg.name, to, re, text, files, domain: this.domain, now: this.now() });
    await smtpSend({ ...this.cfg.smtp, user: this.cfg.user, pass: this.cfg.pass, ca: this.cfg.ca, helo: this.domain }, { from: this.cfg.address, to, data });
    const s = this.store?.s;
    if (s) { s.mailSent = [...(s.mailSent ?? []), id].slice(-500); this.store.save(); }
    return id;
  }
  /** The bridge's own short line (the brake, the cap): once an hour to an address at most. */
  async send(to, text, re) {
    const t = this.now();
    if (t - (this.own.get(to) ?? 0) < ONCE_AN_HOUR || !this.room(to)) return;
    this.own.set(to, t);
    await this.mail(to, { re, text });
  }
  /** The desk's reply: one mail under the customer's thread, the signature under it, the files attached. */
  async reply({ chat, re, text, files = [] }) {
    if (!this.room(chat)) throw new Error(`held back: ${this.cfg.replyMax} mails an hour to ${chat} already`);
    const sig = this.cfg.signature ? `\n\n-- \n${this.cfg.signature}` : '';
    await this.mail(chat, { re, text: `${text ?? ''}${sig}`, files: files.map((f) => ({ name: f.name, mime: f.mime, bytes: readFileSync(f.path) })) });
  }

  /** IMAP until stopped: IDLE (or a poll), each new mail by UID to onMessage, the UID kept once it was handled. */
  async start(store, onMessage) {
    this.store = store;
    let stopped = false, imap = null, wake = null;
    const loop = async () => {
      let wait = 0;
      while (!stopped) {
        try {
          const r = await imapLogin({ ...this.cfg.imap, user: this.cfg.user, pass: this.cfg.pass, ca: this.cfg.ca });
          imap = r.imap;
          if (stopped) break;
          const sel = await imap.run('SELECT INBOX');
          const all = [...sel.untagged.map((x) => x.text), sel.text].join(' ');
          const validity = Number(/UIDVALIDITY (\d+)/i.exec(all)?.[1] ?? 0);
          let next = Number(/UIDNEXT (\d+)/i.exec(all)?.[1] ?? 0);
          if (!next) next = Math.max(0, ...this.searchUids(await imap.run('UID SEARCH ALL'))) + 1;
          const st = store.s.imap;
          if (!st || st.validity !== validity) {
            if (st) this.log(`INBOX's UIDVALIDITY changed: mail from now on only`);
            store.s.imap = { validity, last: next - 1 }; store.save();
          }
          wait = 0;
          let fresh = false;   // an EXISTS while the last round ran: look again before idling
          imap.listeners.add((x) => { if (x && /^\* \d+ EXISTS\b/i.test(x.text)) fresh = true; });
          while (!stopped) {
            fresh = false;
            await this.check(imap, store, onMessage);
            if (stopped) break;
            if (fresh) continue;
            if (r.caps.has('IDLE') && this.cfg.poll === null) await this.idle(imap, (f) => { wake = f; });
            else { await new Promise((res) => { wake = res; setTimeout(res, (this.cfg.poll ?? POLL_S) * 1000); }); await imap.run('NOOP'); }
          }
        } catch (e) {
          if (stopped) break;
          wait = Math.min(wait ? wait * 2 : 2000, 300000);
          this.log(`${e.message}; again in ${wait / 1000} s`);
          imap?.close(); imap = null;
          await new Promise((res) => { wake = res; setTimeout(res, wait); });
        }
      }
      imap?.close();
    };
    const done = loop();
    return { done, stop: async () => { stopped = true; wake?.(); imap?.close(); await done; } };
  }
  searchUids(r) { return r.untagged.filter((x) => /^\* SEARCH\b/i.test(x.text)).flatMap((x) => x.text.slice(8).trim().split(/\s+/).filter(Boolean).map(Number)); }
  /** IDLE until the server says EXISTS (new mail), or 25 minutes (RFC 2177: under 29), or stop. */
  async idle(imap, setWake) {
    let out = null;
    const done = () => { if (out) return; out = true; clearTimeout(t); imap.listeners.delete(l); try { imap.write('DONE\r\n'); } catch {} };
    const l = (r) => { if (r && /^\* \d+ EXISTS\b/i.test(r.text)) done(); };
    const t = setTimeout(done, this.cfg.idleMs ?? IDLE_MS);
    setWake(done);
    imap.listeners.add(l);
    try { await imap.run('IDLE', { ms: (this.cfg.idleMs ?? IDLE_MS) + 60000 }); } finally { done(); }
  }
  /** The mails above the last UID handled, oldest first. A desk not reached: stop here, again next round. */
  async check(imap, store, onMessage) {
    const st = store.s.imap;
    const uids = this.searchUids(await imap.run(`UID SEARCH UID ${st.last + 1}:*`)).filter((u) => u > st.last).sort((a, b) => a - b);
    for (const uid of uids) {
      const sz = await imap.run(`UID FETCH ${uid} (UID RFC822.SIZE)`);
      const size = Number(/RFC822\.SIZE (\d+)/i.exec(sz.untagged.find((x) => new RegExp(`UID ${uid}\\b`).test(x.text))?.text ?? '')?.[1] ?? 0);
      const big = size > this.cfg.mailMax;
      const f = await imap.run(`UID FETCH ${uid} (UID BODY.PEEK[${big ? 'HEADER' : ''}])`, { ms: 600000 });
      const hit = f.untagged.find((x) => new RegExp(`UID ${uid}\\b`).test(x.text) && /BODY\[/i.test(x.text));
      const lit = hit && /BODY\[(?:HEADER)?\] \0(\d+)\0/i.exec(hit.text);
      const raw = lit ? hit.lits[Number(lit[1])] : Buffer.from(/BODY\[(?:HEADER)?\] "((?:[^"\\]|\\.)*)"/i.exec(hit?.text ?? '')?.[1] ?? '', 'utf8');
      // Past this UID before reading it: a mail the parse chokes on (a crash, a hang) is not read again at every start,
      // which held the channel for good. A desk not reached puts it back (below).
      const prev = st.last;
      st.last = uid; store.save();
      let m;
      try { m = toMessage(raw, `${st.validity}:${uid}`, this.cfg.address); } catch (e) { this.log(`UID ${uid}: unreadable (${e.message}): not passed on`); continue; }
      let r;
      if (m.refused) { r = `not relayed: ${m.refused}`; this.log(`${m.from ? `mail:${m.from}` : `UID ${uid}`}: ${r}`); }
      else if (big) {
        this.log(`${m.handle}: a mail of ${size} bytes, over mail_max (${this.cfg.mailMax}): not passed on`);
        await this.send(m.chat, capText(this.cfg.mailMax).replace('This file is', 'This mail is'), m.mid).catch((e) => this.log(e.message));
        r = 'refused: mail_max';
      } else {
        try { r = await onMessage(m); } catch (e) { st.last = prev; store.save(); throw e; }   // the desk not reached: this UID again next round
      }
      if (r === 'sent') await imap.run(`UID STORE ${uid} +FLAGS.SILENT (\\Seen)`).catch((e) => this.log(e.message));
    }
  }
}

// ── the adapter (adapter.mjs): setup's questions, the config, the network ─────────────────────────────────────

const server = (s, ports) => {
  const m = /^\s*([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d+))?\s*$/.exec(s ?? '');
  if (!m) return null;
  const port = Number(m[2] ?? ports[0]);
  return { host: m[1].replace(/^\[|\]$/g, ''), port, tls: port === ports[1] ? 'starttls' : 'implicit' };
};
const serverOf = (c, k, ports) => {
  const v = c[k];
  if (v === null || typeof v !== 'object' || typeof v.host !== 'string' || !Number.isSafeInteger(v.port)) throw new Error(`${k}: {host, port, tls} (${k === 'imap' ? 'imap.example.com, 993' : 'smtp.example.com, 465'})`);
  const tls = v.tls ?? (v.port === ports[1] ? 'starttls' : 'implicit');
  if (tls !== 'implicit' && tls !== 'starttls') throw new Error(`${k}.tls: "implicit" (${ports[0]}) or "starttls" (${ports[1]}); never unencrypted`);
  return { host: v.host, port: v.port, tls };
};

export const EMAIL = {
  channel: 'email', example: 'mail:ann@example.com',
  note: privacyNote('email'),
  async questions(ask, say, o) {
    const ca = o.ca_file ? readFileSync(home(o.ca_file), 'utf8') : undefined;
    for (;;) {
      const address = (await ask('The mailbox customers write to (you@example.com): ')).trim().toLowerCase();
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) && !/^[^\s@<>]+@(localhost|127\.0\.0\.1)$/.test(address)) { say('not a mail address'); continue; }
      const d = address.split('@')[1];
      const imap = server((await ask(`IMAP server [imap.${d}:993]: `)).trim() || `imap.${d}:993`, [993, 143]);
      const smtp = server((await ask(`SMTP server [smtp.${d}:465] (587: STARTTLS): `)).trim() || `smtp.${d}:465`, [465, 587]);
      if (!imap || !smtp) { say('a server is host or host:port'); continue; }
      const user = (await ask(`Login name [${address}]: `)).trim() || address;
      const pass = (await ask('App password (made for this bridge at your mail provider, not your account\'s password): ')).trim();
      try {
        const r = await imapLogin({ ...imap, user, pass, ca }); r.imap.close();
        await smtpSend({ ...smtp, user, pass, ca, helo: d }, { data: null });
      } catch (e) { say(`could not log in: ${String(e.message).split(pass).join('<password>')}`); if (o.once) throw new Error('setup: no working login'); continue; }
      say(`logged in: IMAP ${imap.host}:${imap.port} (${imap.tls === 'implicit' ? 'TLS' : 'STARTTLS'}), SMTP ${smtp.host}:${smtp.port} (${smtp.tls === 'implicit' ? 'TLS' : 'STARTTLS'})`);
      const name = oneLine(await ask('The name on your replies (e.g. Shop support) []: ')).slice(0, 80);
      const signature = oneLine(await ask('A signature line under each reply (empty: none) []: ')).slice(0, 200);
      return { fields: { address, ...(name && { name }), imap, smtp, user, ...(signature && { signature }), ...(o.ca_file && { ca_file: o.ca_file }), reply_max: REPLY_MAX, mail_max: MAIL_MAX }, secrets: { password: pass } };
    }
  },
  load(c, cfg) {
    if (typeof c.address !== 'string' || !/^[^\s@<>]+@[^\s@<>]+$/.test(c.address)) throw new Error('address: the mailbox customers write to');
    if (c.mail_max > 2 * MAIL_MAX) throw new Error(`mail_max: at most ${2 * MAIL_MAX}`);
    for (const k of ['reply_max', 'mail_max', 'poll']) if (c[k] !== undefined && c[k] !== null && (!Number.isSafeInteger(c[k]) || c[k] < 1)) throw new Error(`${k}: a whole number ≥ 1`);
    if (c.signature !== undefined && (typeof c.signature !== 'string' || /[\r\n]/.test(c.signature) || c.signature.length > 200)) throw new Error('signature: one line, at most 200 characters');
    return {
      ...cfg, address: c.address.toLowerCase(), name: typeof c.name === 'string' ? oneLine(c.name).slice(0, 80) : '', user: typeof c.user === 'string' ? c.user : c.address,
      imap: serverOf(c, 'imap', [993, 143]), smtp: serverOf(c, 'smtp', [465, 587]), pass: secretFile(home(c.password_file), 'password_file'),
      ca: c.ca_file ? readFileSync(home(c.ca_file), 'utf8') : undefined, signature: c.signature ?? '', replyMax: c.reply_max ?? REPLY_MAX,
      mailMax: c.mail_max ?? MAIL_MAX, poll: c.poll ?? null, ...(c.idle_ms && { idleMs: c.idle_ms }),
    };
  },
  async open(cfg, o) { return new Email(cfg, o); },
};
/** `sigelo-bridge email [setup] [--config <file>]` (cli.mjs hands it over). */
export const main = (args) => adapterMain(EMAIL, args);
