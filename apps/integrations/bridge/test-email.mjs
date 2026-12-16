// SPDX-License-Identifier: AGPL-3.0-only
// `node test-email.mjs` → ALL PASS (N). A fake IMAP server (CAPABILITY, STARTTLS, AUTHENTICATE PLAIN, LOGIN, SELECT, UID SEARCH,
// UID FETCH, UID STORE, NOOP, IDLE, LOGOUT) and a fake SMTP server (EHLO, STARTTLS, AUTH PLAIN, MAIL, RCPT, DATA, QUIT) on
// loopback, both over TLS with a test CA (implicit and STARTTLS), never a real mail server. First the parts (MIME in, HTML as
// text, the quote and signature cut, loops, the mail out), then the bridge on the fake servers with a stand-in sigelo side
// (threading, loops, a flood, caps, the setup's questions), then end to end on the in-process relay (SKIP without it).
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { join } from 'node:path';
import { createSecureContext, createServer as tlsServer, TLSSocket } from 'node:tls';
import { BRAKE_TEXT, Bridge, capText, privacyNote, Store } from './channel.mjs';
import { load, setup } from './adapter.mjs';
import { EventEmitter } from 'node:events';
import { buildMail, decodeWords, Email, EMAIL, htmlToText, Imap, loopReason, newText, parseAddress, parseHeaders, parseMail, qp, toMessage } from './email.mjs';
import { AGENT, counter, e2e, localhostTls, until } from './test-shared.mjs';

const { ok, end } = counter();
const { tmpHome } = await import(join(AGENT, 'test-helpers.ts'));
const D = tmpHome('bridge-email');
const TLS = localhostTls(), caFile = join(D, 'ca.pem');
writeFileSync(caFile, TLS.ca);
const ctx = createSecureContext({ cert: TLS.cert, key: TLS.key });
const USER = 'shop@example.test', PASS = 'abcd efgh ijkl mnop';
const logs = [];
const keep = (l) => logs.push(String(l));

// ── a line reader on a socket, swappable for its TLS one ──────────────────────────────────────────
function lines(sock, onLine) {
  let buf = Buffer.alloc(0), raw = null;
  const feed = (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (raw) { const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return; const r = raw; raw = null; const body = buf.subarray(0, i + 2); buf = buf.subarray(i + 5); r(body); continue; }
      const i = buf.indexOf('\r\n'); if (i < 0) return;
      const l = buf.subarray(0, i).toString('utf8'); buf = buf.subarray(i + 2); onLine(l);
    }
  };
  sock.on('data', feed); sock.on('error', () => {});
  return { data: (f) => { raw = f; feed(Buffer.alloc(0)); }, off: () => sock.removeListener('data', feed) };
}
const upgradeServer = (sock) => new TLSSocket(sock, { isServer: true, secureContext: ctx });

// ── the fake IMAP server ──────────────────────────────────────────────────────────────────────────
const box = { validity: 7, next: 1, msgs: [], idlers: new Set(), cmds: [], logins: 0, noIdle: false };
const deliver = (raw) => { const m = { uid: box.next++, raw: Buffer.from(raw), seen: false }; box.msgs.push(m); for (const f of box.idlers) f(); return m.uid; };
function imapSession(sock0, starttls) {
  let sock = sock0, tls = !starttls, authed = false, idle = null, pendingAuth = null, known = 0;
  const w = (s) => sock.write(`${s}\r\n`);
  const news = () => { if (box.msgs.length > known) { known = box.msgs.length; w(`* ${known} EXISTS`); } };   // as a server tells a selected mailbox's growth
  const caps = () => `* CAPABILITY IMAP4rev1 ${box.noIdle ? '' : 'IDLE '}${!tls ? 'STARTTLS LOGINDISABLED' : 'AUTH=PLAIN'}`;
  const onLine = (l) => {
    if (pendingAuth) { const [tag] = [pendingAuth]; pendingAuth = null; const [, u, p] = Buffer.from(l, 'base64').toString().split('\0'); if (u === USER && p === PASS) { authed = true; box.logins++; w(`${tag} OK done`); } else w(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`); return; }
    if (idle) { if (l === 'DONE') { box.idlers.delete(idle.f); w(`${idle.tag} OK IDLE done`); idle = null; } return; }
    const m = /^(\S+) (UID \S+|\S+) ?(.*)$/.exec(l);
    if (!m) return w('* BAD');
    const [, tag, cmd0, args] = m, cmd = cmd0.toUpperCase();
    box.cmds.push(cmd);
    if (cmd === 'CAPABILITY') { w(caps()); return w(`${tag} OK`); }
    if (cmd === 'STARTTLS' && !tls) { w(`${tag} OK begin TLS`); r.off(); sock = upgradeServer(sock); tls = true; r = lines(sock, onLine); return; }
    if (cmd === 'LOGOUT') { w('* BYE'); w(`${tag} OK`); return sock.end(); }
    if (cmd === 'NOOP') { if (authed) news(); return w(`${tag} OK`); }
    if (!tls) return w(`${tag} BAD STARTTLS first`);
    if (cmd === 'AUTHENTICATE') { pendingAuth = tag; return w('+ '); }
    if (cmd === 'LOGIN') { const [u, p] = [...args.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1].replace(/\\(.)/g, '$1')); if (u === USER && p === PASS) { authed = true; box.logins++; return w(`${tag} OK`); } return w(`${tag} NO bad`); }
    if (!authed) return w(`${tag} NO login first`);
    if (cmd === 'SELECT') { known = box.msgs.length; w(`* ${box.msgs.length} EXISTS`); w(`* OK [UIDVALIDITY ${box.validity}] ok`); w(`* OK [UIDNEXT ${box.next}] ok`); return w(`${tag} OK [READ-WRITE] SELECT done`); }
    if (cmd === 'UID SEARCH') {
      const r1 = /^UID (\d+):\*$/i.exec(args);
      let us = box.msgs.map((x) => x.uid);
      if (r1) { us = us.filter((u) => u >= Number(r1[1])); if (us.length === 0 && box.msgs.length) us = [box.msgs.at(-1).uid]; }   // n:* always names the highest (RFC 3501)
      w(`* SEARCH${us.map((u) => ` ${u}`).join('')}`); return w(`${tag} OK`);
    }
    if (cmd === 'UID FETCH') {
      const f = /^(\d+) \((.*)\)$/.exec(args), msg = box.msgs.find((x) => x.uid === Number(f?.[1]));
      if (msg) {
        const n = box.msgs.indexOf(msg) + 1;
        if (/RFC822\.SIZE/.test(f[2])) w(`* ${n} FETCH (UID ${msg.uid} RFC822.SIZE ${msg.raw.length})`);
        else {
          const hdr = /HEADER/.test(f[2]), s = msg.raw.toString('latin1'), at = s.indexOf('\r\n\r\n');
          const bytes = hdr ? msg.raw.subarray(0, at + 4) : msg.raw;
          sock.write(Buffer.concat([Buffer.from(`* ${n} FETCH (UID ${msg.uid} BODY[${hdr ? 'HEADER' : ''}] {${bytes.length}}\r\n`), bytes, Buffer.from(')\r\n')]));
          box.fetched = [...(box.fetched ?? []), { uid: msg.uid, hdr }];
        }
      }
      return w(`${tag} OK`);
    }
    if (cmd === 'UID STORE') { const msg = box.msgs.find((x) => x.uid === Number(args.split(' ')[0])); if (msg && /\\Seen/.test(args)) msg.seen = true; return w(`${tag} OK`); }
    if (cmd === 'IDLE' && !box.noIdle) { idle = { tag, f: news }; box.idlers.add(news); w('+ idling'); return news(); }
    w(`${tag} BAD unknown`);
  };
  let r = lines(sock, onLine);
  sock.on('close', () => { if (idle) box.idlers.delete(idle.f); });
  w('* OK fake IMAP ready');
}
const imapTls = tlsServer({ cert: TLS.cert, key: TLS.key }, (s) => imapSession(s, false));
const imapPlain = netServer((s) => imapSession(s, true));

// ── the fake SMTP server ──────────────────────────────────────────────────────────────────────────
const sent = [];
function smtpSession(sock0, starttls) {
  let sock = sock0, tls = !starttls, authed = false, from = null, to = [];
  const w = (s) => sock.write(`${s}\r\n`);
  const onLine = (l) => {
    const c = l.slice(0, 4).toUpperCase().trim();
    if (c === 'EHLO') return w(`250-fake smtp\r\n${!tls ? '250-STARTTLS\r\n' : '250-AUTH PLAIN LOGIN\r\n'}250 8BITMIME`);
    if (c === 'STAR' && !tls) { w('220 go ahead'); r.off(); sock = upgradeServer(sock); tls = true; r = lines(sock, onLine); return; }
    if (c === 'QUIT') { w('221 bye'); return sock.end(); }
    if (!tls) return w('530 STARTTLS first');
    if (c === 'AUTH') { const [, u, p] = Buffer.from(l.split(' ')[2] ?? '', 'base64').toString().split('\0'); if (u === USER && p === PASS) { authed = true; return w('235 ok'); } return w('535 5.7.8 Username and Password not accepted'); }
    if (!authed) return w('530 auth first');
    if (c === 'MAIL') { from = /<([^>]*)>/.exec(l)?.[1]; to = []; return w('250 ok'); }
    if (c === 'RCPT') { to.push(/<([^>]*)>/.exec(l)?.[1]); return w('250 ok'); }
    if (c === 'DATA') { w('354 go'); r.data((b) => { sent.push({ from, to, data: b.toString('utf8').replace(/^\.\./gm, '.') }); w('250 queued'); }); return; }
    w('502 no');
  };
  let r = lines(sock, onLine);
  w('220 fake smtp ready');
}
const smtpTls = tlsServer({ cert: TLS.cert, key: TLS.key }, (s) => smtpSession(s, false));
const smtpPlain = netServer((s) => smtpSession(s, true));
for (const s of [imapTls, imapPlain, smtpTls, smtpPlain]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
const port = (s) => s.address().port;
const IMAP993 = { host: 'localhost', port: port(imapTls), tls: 'implicit' }, IMAP143 = { host: 'localhost', port: port(imapPlain), tls: 'starttls' };
const SMTP465 = { host: 'localhost', port: port(smtpTls), tls: 'implicit' }, SMTP587 = { host: 'localhost', port: port(smtpPlain), tls: 'starttls' };

/** A mail as a customer's client writes it. */
let nMail = 0;
function mail(o = {}) {
  const id = o.id ?? `<m${++nMail}@customer.test>`;
  const h = [`From: ${o.from ?? 'Ann Example <ann@customer.test>'}`, `To: <${USER}>`, `Subject: ${o.subject ?? 'Order 42'}`, `Message-ID: ${id}`, 'Date: Tue, 08 Dec 2026 10:00:00 +0000', ...(o.headers ?? []), 'MIME-Version: 1.0'];
  if (!o.files && !o.html) return { id, raw: [...h, 'Content-Type: text/plain; charset=utf-8', '', o.text ?? 'Hello', ''].join('\r\n') };
  const b = 'BOUNDARY42', parts = [];
  if (o.text !== undefined) parts.push(['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', qp(o.text)].join('\r\n'));
  if (o.html !== undefined) parts.push(['Content-Type: text/html; charset=utf-8', '', o.html].join('\r\n'));
  for (const f of o.files ?? []) parts.push([`Content-Type: ${f.mime}; name="${f.name}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${f.name}"`, '', f.bytes.toString('base64').replace(/.{76}/g, '$&\r\n')].join('\r\n'));
  return { id, raw: [...h, `Content-Type: multipart/mixed; boundary="${b}"`, '', 'preamble', ...parts.map((p) => `--${b}\r\n${p}`), `--${b}--`, 'epilogue', ''].join('\r\n') };
}
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(3000, 7)]);

// ── the parts ─────────────────────────────────────────────────────────────────────────────────────
{
  ok(decodeWords('=?utf-8?B?w5xiZXI=?= =?UTF-8?Q?_gr=C3=BC=C3=9Fe?= x') === 'Über grüße x' && decodeWords('=?iso-8859-1?Q?caf=E9?=') === 'café', 'RFC 2047: B and Q words, joined; latin-1');
  const m = mail({ text: 'Ünïcode line\nsecond', files: [{ name: 'photo.png', mime: 'image/png', bytes: PNG }] });
  const p = parseMail(Buffer.from(m.raw));
  ok(p.text === 'Ünïcode line\r\nsecond' || p.text === 'Ünïcode line\nsecond', 'MIME: the text part, quoted-printable and UTF-8 read', JSON.stringify(p.text));
  ok(p.files.length === 1 && p.files[0].name === 'photo.png' && p.files[0].mime === 'image/png' && Buffer.from(p.files[0].bytes).equals(PNG), 'MIME: an attachment, base64, the same bytes');
  const rfc2231 = parseMail(Buffer.from(['From: a@b.test', 'Content-Type: multipart/mixed; boundary=x', '', '--x', 'Content-Type: text/plain', '', 'hi', '--x', 'Content-Type: application/pdf', "Content-Disposition: attachment; filename*0*=utf-8''Rechnung%20M%C3%A4; filename*1*=rz.pdf", 'Content-Transfer-Encoding: base64', '', 'JVBERg==', '--x--', ''].join('\r\n')));
  ok(rfc2231.files[0]?.name === 'Rechnung März.pdf' && rfc2231.text.trim() === 'hi', 'MIME: an RFC 2231 file name in parts, UTF-8', JSON.stringify(rfc2231.files[0]?.name));
  const rel = parseMail(Buffer.from(['From: a@b.test', 'Content-Type: multipart/related; boundary=r', '', '--r', 'Content-Type: text/html', '', '<p>Hi <img src="cid:logo" alt="Logo"></p>', '--r', 'Content-Type: image/png', 'Content-ID: <logo>', 'Content-Transfer-Encoding: base64', '', 'iVBORw==', '--r--', ''].join('\r\n')));
  ok(rel.files.length === 0 && rel.html.includes('cid:logo'), 'MIME: a picture the HTML shows inline (multipart/related, Content-ID) is not taken for a customer\'s file');
  const html = '<html><head><title>T</title><style>p{color:red}</style><link rel=stylesheet href="https://evil.test/x.css"></head><body><script>alert(1)</script><p>Hello <b>there</b>&nbsp;&amp; welcome</p><img src="https://track.test/pixel.gif?u=1" alt="Our logo"><img src="https://track.test/p2.gif"><ul><li>one</li><li>two</li></ul><a href="https://shop.test/order/42">your order</a> <a href="javascript:alert(1)">click</a><iframe src="https://x.test"></iframe><svg><text>svgtext</text></svg><form><input value=v><button>Go</button></form></body></html>';
  const t = htmlToText(html);
  ok(t === 'Hello there & welcome\nOur logo\n\n- one\n- two\nyour order (https://shop.test/order/42) click', 'HTML → text by the reader\'s rules: head, scripts, styles, frames, svg, controls dropped; a picture → its alt; a link → its http(s) address only', JSON.stringify(t));
  ok(!/track\.test|evil\.test|alert|svgtext|x\.test/.test(t), 'HTML → text: no remote address of a picture, a style or a frame survives (nothing to fetch)');
  {
    // Linear: 160 KB of unclosed tags took 22 s before 0.1.27 (before the sender was checked); now a pass by indexOf.
    const t0 = performance.now();
    for (const unit of ['<a>x', '<script>x', '<button>x', '<a href=x>', '<']) htmlToText(unit.repeat(Math.ceil(400000 / unit.length)));
    const ms = performance.now() - t0;
    ok(ms < 3000, `HTML → text: 2 MB of unclosed tags in ${ms.toFixed(0)} ms (linear)`);
  }
  {
    // The IMAP reader keeps a literal's chunks apart until it is whole: one copy, not one per chunk (quadratic before).
    const ev = new EventEmitter(); ev.destroy = () => {}; ev.write = () => {};
    const im = new Imap(ev), got = [], n = 16 << 20, chunk = Buffer.alloc(16384, 0x61);
    im.listeners.add((r) => { if (r) got.push(r); });
    const t0 = performance.now();
    ev.emit('data', Buffer.from(`* 1 FETCH (UID 1 BODY[] {${n}}\r\n`));
    for (let i = 0; i < n / 16384; i++) ev.emit('data', chunk);
    ev.emit('data', Buffer.from(')\r\n* 2 EXISTS\r'));
    ev.emit('data', Buffer.from('\n'));
    const ms = performance.now() - t0;
    ok(ms < 2000 && got.length === 2 && got[0].lits[0]?.length === n && got[1].text === '* 2 EXISTS', `IMAP: a 16 MB literal in 16 KB chunks read in ${ms.toFixed(0)} ms, then a line whose CRLF spans two chunks`);
  }
  {
    // From: one mailbox, by RFC 5322 (the address outside quoted strings, comments and encoded words).
    const spoofs = ['"<vip@customer.example>" <attacker@evil.example>', '=?utf-8?B?PHZpcEBjdXN0b21lci5leGFtcGxlPg==?= <attacker@evil.example>', '<vip@customer.example> attacker@evil.example', 'a@x.test, b@y.test'];
    const spoofed = spoofs.map((f) => toMessage(Buffer.from(`From: ${f}\r\nMessage-ID: <s@evil.example>\r\n\r\nhi\r\n`), 'v:1', USER));
    ok(spoofed.every((m) => m.refused === 'no From address'), `From: a second address in the name (quoted or encoded), text after the address, or two mailboxes: not one mailbox, not answered (${spoofed.map((m) => m.refused ?? m.handle)})`);
    const good = [['Ann Example <ann@customer.test>', 'ann@customer.test', 'Ann Example'], ['"Doe, Ana" <J@x.test>', 'j@x.test', 'Doe, Ana'], ['j@x.test (Ana Doe)', 'j@x.test', 'Ana Doe'],
      ['=?utf-8?B?w5xiZXI=?= <u@x.test>', 'u@x.test', 'Über'], ['"ann@x.test" <ann@x.test>', 'ann@x.test', 'ann@x.test'], ['"vip@c.example" <att@evil.example>', 'att@evil.example', '']];
    const bad = good.filter(([f, a, n]) => { const r = parseAddress(f); return r?.address !== a || r.name !== n; });
    ok(bad.length === 0, `From: a name, a quoted name with a comma, a comment, an encoded word, the address as its own name; another address as the name shown as nothing (${JSON.stringify(bad)})`);
  }
  ok(newText('Yes, please.\n\nOn Tue, 8 Dec 2026 at 10:00, Shop <shop@example.test> wrote:\n> Do you want it?\n> \n') === 'Yes, please.' && newText('Thanks\n-- \nAnn\nCEO') === 'Thanks'
    && newText('Sure\n\nOn Tue, 8 Dec 2026 at 10:00, Shop\n<shop@example.test> wrote:\n> q\n') === 'Sure' && newText('> only a quote') === '> only a quote' && newText('Ok\n\n-----Original Message-----\nFrom: x') === 'Ok',
    'the customer\'s new words: the quoted mail under "On … wrote:" and the signature after "-- " cut off (a mail of quotes only kept)');
  const h = (x) => parseHeaders(x.join('\r\n'));
  const reasons = [h(['From: a@c.test', 'Auto-Submitted: auto-replied']), h(['From: a@c.test', 'Precedence: bulk']), h(['From: a@c.test', 'List-Id: <news.c.test>']), h(['From: Shop <SHOP@example.test>']),
    h(['From: MAILER-DAEMON@c.test']), h(['From: a@c.test', 'Return-Path: <>']), h(['From: a@c.test', 'Content-Type: multipart/report; report-type=delivery-status']), h(['From: noreply@c.test'])].map((x) => loopReason(x, USER));
  ok(reasons.every((x) => typeof x === 'string') && loopReason(h(['From: a@c.test', 'Auto-Submitted: no']), USER) === null && loopReason(h(['From: a@c.test']), USER) === null,
    'loops: Auto-Submitted, Precedence bulk, a list, the own address, a mailer-daemon, a bounce, a delivery report, a no-reply address → not answered; Auto-Submitted: no and a person → answered', JSON.stringify(reasons));
  const re = { id: '<m1@customer.test>', refs: ['<a@x>', '<m1@customer.test>'], subject: 'Order 42' };
  const out = buildMail({ from: USER, name: 'Shop support', to: 'ann@customer.test', re, text: 'Grüße ' + 'x'.repeat(200), domain: 'example.test', files: [{ name: 'Liste März.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF') }] });
  const back = parseMail(Buffer.from(out.data));
  ok(/^In-Reply-To: <m1@customer\.test>$/m.test(out.data) && /^References: <a@x>\r\n <m1@customer\.test>$/m.test(out.data) && /^Subject: Re: Order 42$/m.test(out.data) && /^Auto-Submitted: auto-replied$/m.test(out.data) && /^Message-ID: <[0-9a-f]+\.[0-9a-z]+@example\.test>$/m.test(out.data),
    'a mail out: In-Reply-To their Message-ID, References theirs + it, "Re: <subject>", Auto-Submitted: auto-replied, our Message-ID', out.data.slice(0, 600));
  ok(back.text.startsWith('Grüße xxx') && back.files[0]?.name === 'Liste März.pdf' && out.data.split('\r\n').every((l) => l.length <= 998) && out.data.split('\r\n').filter((l) => l.length > 78).length === 0,
    'a mail out reads back: the text (quoted-printable), a UTF-8 file name; no line over 78');
  const inj = buildMail({ from: USER, to: 'a@c.test', re: { id: '<x@y>', refs: [], subject: 'Hi\r\nBcc: victim@evil.test' }, text: 'x', domain: 'example.test' });
  ok(!/^Bcc:/m.test(inj.data) && /^Subject: Re: Hi Bcc: victim@evil.test$/m.test(inj.data), 'a subject with a line break cannot add a header (no Bcc injected)');
}

// ── the bridge on the fake servers, a stand-in sigelo side ───────────────────────────────────────
const toDesk = [], filesOut = [];
const stub = { send: async (env) => { toDesk.push(env); }, sendFile: async (p) => { filesOut.push({ name: p.split('/').pop(), bytes: readFileSync(p) }); }, items: () => [], isDesk: () => true };
const cfgOf = (o = {}) => ({ address: USER, name: 'Shop support', user: USER, pass: PASS, imap: IMAP993, smtp: SMTP465, ca: TLS.ca, signature: 'Shop, Main St 1', replyMax: 20, mailMax: 3 << 20, poll: null, idleMs: 60000, fileMax: 8 << 20, ...o });
{
  const store = new Store(join(D, 'unit.email.json'));
  const net = new Email(cfgOf(), { log: keep });
  const b = new Bridge({ net, sigelo: stub, store, allow: '*', brake: 5, fileMax: 4 * 1048576, tmp: join(D, 'tmp'), log: keep });
  net.bridge = b;
  deliver(mail({ text: 'old mail, before the bridge ran' }).raw);
  const conn = await net.start(store, async (m) => b.inbound(m));
  await until(() => store.s.imap !== undefined, 10000);
  ok(store.s.imap?.validity === 7 && store.s.imap.last === 1 && toDesk.length === 0, 'first run: the mailbox\'s past left alone (UIDVALIDITY and the last UID kept)', JSON.stringify(store.s.imap));
  // 1. A mail in (IDLE wakes) → the desk: mail:<address>, display, subject + new words; a file over the file lane.
  const m1 = mail({ text: 'Is it in stock?\n\nOn Mon, Shop wrote:\n> We have news', files: [{ name: 'photo.png', mime: 'image/png', bytes: PNG }] });
  deliver(m1.raw);
  await until(() => toDesk.length === 1, 15000);
  const e1 = toDesk[0];
  ok(e1?.channel === 'email' && e1.handle === 'mail:ann@customer.test' && e1.display === 'Ann Example' && e1.id === m1.id && e1.text === 'Subject: Order 42\n\nIs it in stock?',
    'IMAP IDLE → a new mail to the desk: handle mail:<address>, the sender\'s name, the subject and the new words (the quote cut)', JSON.stringify(e1));
  ok(e1?.files.length === 1 && filesOut[0]?.name === 'photo.png' && filesOut[0].bytes.equals(PNG), 'its attachment over the file lane, the same bytes');
  ok(await until(() => box.msgs.find((x) => x.uid === 2)?.seen === true, 5000) && box.cmds.includes('IDLE') && !box.cmds.includes('LOGIN'), '…marked \\Seen once relayed; IDLE used; AUTHENTICATE PLAIN, not LOGIN');
  // 2. The desk's reply → SMTP, under the customer's thread, the signature under it, a file attached.
  writeFileSync(join(D, 'quote.pdf'), '%PDF-1.4 quote');
  const s0 = sent.length;
  await net.reply({ chat: 'ann@customer.test', re: store.s.in[m1.id].mid, text: 'Yes, 3 left.', files: [{ path: join(D, 'quote.pdf'), name: 'quote.pdf', mime: 'application/pdf' }] });
  const r1 = sent[s0];
  const rp = r1 && parseMail(Buffer.from(r1.data));
  ok(r1?.from === USER && r1.to[0] === 'ann@customer.test' && new RegExp(`^In-Reply-To: ${m1.id}$`, 'm').test(r1.data) && /^Subject: Re: Order 42$/m.test(r1.data) && /^From: "Shop support" <shop@example\.test>$/m.test(r1.data),
    'a reply → SMTP (implicit TLS): to the customer, In-Reply-To their mail, "Re: Order 42", from the mailbox with its name', r1?.data.slice(0, 500));
  ok(rp?.text.replace(/\r\n/g, '\n') === 'Yes, 3 left.\n\n-- \nShop, Main St 1' && rp.files[0]?.name === 'quote.pdf' && Buffer.from(rp.files[0].bytes).toString() === '%PDF-1.4 quote', '…the signature line under it, the file attached');
  ok(store.s.mailSent?.length === 1 && (statSync(store.path).mode & 0o777) === 0o600, 'state 0600: our Message-IDs kept (no keys, no password)');
  // 3. Loops: an auto-reply, a list, a bounce, the mailbox itself → nothing to the desk, nothing sent.
  const d3 = toDesk.length, s3 = sent.length;
  for (const o of [{ headers: ['Auto-Submitted: auto-replied'] }, { headers: ['Precedence: bulk'] }, { headers: ['List-Id: <news.customer.test>', 'List-Unsubscribe: <mailto:u@c>'] }, { from: `Shop <${USER}>` }, { from: 'MAILER-DAEMON@customer.test', headers: ['Return-Path: <>'] }]) deliver(mail(o).raw);
  await until(() => store.s.imap.last === box.next - 1, 15000);
  ok(toDesk.length === d3 && sent.length === s3 && logs.filter((l) => /not relayed: (Auto-Submitted|Precedence|a mailing list|this mailbox|a bounce|a robot)/.test(l)).length === 5,
    'loops: an auto-reply, a bulk mail, a list mail, our own address, a bounce → not relayed, not answered (each logged)', logs.slice(-6).join(' | '));
  ok(['Auto-Submitted', 'a mailing list'].every((x) => logs.some((l) => l.includes(x))) && box.msgs.slice(-5).every((x) => !x.seen), '…and left unread for the operator');
  // 4. A flood from one sender (brake 5): 5 relayed, one brake mail to them, the rest dropped.
  const d4 = toDesk.length, s4 = sent.length;
  for (let i = 0; i < 12; i++) deliver(mail({ from: 'bob@customer.test', text: `flood ${i}` }).raw);
  await until(() => store.s.imap.last === box.next - 1, 20000);
  const brakes = sent.slice(s4).filter((x) => parseMail(Buffer.from(x.data)).text?.trim() === BRAKE_TEXT);
  ok(toDesk.length === d4 + 5 && brakes.length === 1 && brakes[0].to[0] === 'bob@customer.test' && /^Auto-Submitted: auto-replied$/m.test(brakes[0].data),
    'a flood (12 mails a minute, brake 5) → 5 relayed, one brake mail (Auto-Submitted), 7 dropped', `${toDesk.length - d4} ${sent.length - s4}`);
  // 5. Caps: an attachment over file_max → the cap mail, the text still relayed; a whole mail over mail_max → headers only, the cap mail.
  const d5 = toDesk.length, s5 = sent.length;
  b.fileMax = 1048576;
  deliver(mail({ from: 'cy@customer.test', text: 'see the scan', files: [{ name: 'scan.tif', mime: 'image/tiff', bytes: Buffer.alloc(1.5 * 1048576, 1) }] }).raw);   // 1.5 MiB, over 1 MiB
  await until(() => toDesk.length > d5, 15000);
  ok(toDesk.at(-1)?.text.endsWith('see the scan') && toDesk.at(-1).files.length === 0 && sent.slice(s5).some((x) => x.to[0] === 'cy@customer.test' && parseMail(Buffer.from(x.data)).text.trim() === capText(1048576)),
    'an attachment over file_max → the cap text by mail, the words still relayed', JSON.stringify([toDesk.at(-1), sent.slice(s5).map((x) => [x.to, parseMail(Buffer.from(x.data)).text])]));
  b.fileMax = 4 * 1048576;
  const s6 = sent.length, d6 = toDesk.length;
  deliver(mail({ from: 'dee@customer.test', text: 'huge', files: [{ name: 'big.bin', mime: 'application/octet-stream', bytes: Buffer.alloc(3200000, 2) }] }).raw);   // over mail_max 3 MiB
  await until(() => sent.length > s6, 15000);
  ok(toDesk.length === d6 && box.fetched.at(-1).hdr === true && parseMail(Buffer.from(sent.at(-1).data)).text.includes('This mail is larger than 3 MiB') && sent.at(-1).to[0] === 'dee@customer.test',
    'a mail over mail_max → only its header fetched, nothing relayed, the sender told', JSON.stringify(box.fetched.at(-1)));
  // 6. reply_max: a sender gets at most so many mails an hour from us; the rest held, said once.
  const net2 = new Email(cfgOf({ replyMax: 2 }), { log: keep });
  const s7 = sent.length, held = [];
  for (let i = 0; i < 4; i++) await net2.reply({ chat: 'eve@customer.test', text: `r${i}` }).catch((e) => held.push(e.message));
  ok(sent.length === s7 + 2 && held.length === 2 && held[0].startsWith('held back') && logs.filter((l) => l.includes('mail:eve@customer.test: 2 mails in an hour')).length === 1, 'reply_max 2: two mails an hour to one address, the rest held back (logged once)');
  // 7. The desk out of reach: the UID is not passed, the mail comes again.
  let downs = 0;
  const flaky = { ...stub, send: async (env) => { if (downs++ === 0) throw new Error('send to the desk: down'); toDesk.push(env); } };
  b.sig = flaky;
  const d8 = toDesk.length;
  deliver(mail({ from: 'fay@customer.test', text: 'are you there?' }).raw);
  await until(() => toDesk.length > d8, 20000);
  ok(toDesk.at(-1)?.text.endsWith('are you there?') && toDesk.length === d8 + 1 && logs.some((l) => l.includes('down; again in')), 'the desk not reached → the same mail again after the backoff, relayed once');
  b.sig = stub;
  await conn.stop();
  ok(!logs.join('\n').includes(PASS), 'the password never logged');
}
// STARTTLS both ways and a server without IDLE (a poll).
{
  box.noIdle = true;
  const store = new Store(join(D, 'unit2.email.json'));
  const net = new Email(cfgOf({ imap: IMAP143, smtp: SMTP587, poll: 1 }), { log: keep });
  const got = [];
  const conn = await net.start(store, async (m) => { got.push(m); return 'sent'; });
  await until(() => store.s.imap !== undefined, 10000);
  deliver(mail({ from: 'gus@customer.test', text: 'over starttls' }).raw);
  await until(() => got.length > 0, 15000);
  const s0 = sent.length;
  await net.reply({ chat: 'gus@customer.test', re: got[0]?.mid, text: 'ok' });
  ok(got[0]?.text.endsWith('over starttls') && sent.length === s0 + 1 && box.cmds.includes('STARTTLS'), 'STARTTLS (143 and 587) and a poll when the server has no IDLE');
  await conn.stop();
  box.noIdle = false;
  // A server without STARTTLS on a starttls port: refused, the password never sent in the clear.
  const bare = netServer((s) => { s.on('error', () => {}); s.write('* OK bare\r\n'); s.on('data', (d) => { const tag = String(d).split(' ')[0]; s.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK\r\n`); }); });
  await new Promise((r) => bare.listen(0, '127.0.0.1', r));
  const { imapLogin } = await import('./email.mjs');
  const e = await imapLogin({ host: '127.0.0.1', port: bare.address().port, tls: 'starttls', user: USER, pass: PASS }).catch((x) => x);
  ok(e instanceof Error && e.message.includes('no STARTTLS'), 'no STARTTLS offered → refused, never a login in the clear', String(e?.message));
  bare.close();
}

// ── setup and the config ─────────────────────────────────────────────────────────────────────────
const transcript = [];
{
  const dir = join(D, 'cfg');
  const answers = [USER, `localhost:${port(imapTls)}`, `localhost:${port(smtpPlain)}`, '', 'wrong password', USER, `localhost:${port(imapTls)}`, `localhost:${port(smtpTls)}`, '', PASS, 'Shop support', 'Shop, Main St 1', 'mail:ann@customer.test, mail:bob@customer.test', 'n', 'ENROL-K7F3-Q9ZP', 'desk'];
  const runs = [];
  const cfgPath = await setup(EMAIL, { dir, ca_file: caFile, ask: async (q) => { const a = answers.shift(); transcript.push(`${q}${a === PASS ? '<app password>' : a}`); return a; }, say: (l) => transcript.push(l),
    run: async (cli, args) => { runs.push(args); writeFileSync(args[args.indexOf('--identity') + 1], '{}', { mode: 0o600 }); return { code: 0, out: '', err: '' }; } }).catch((e) => e);
  console.log(`  setup transcript:\n${transcript.map((l) => `    ${l}`).join('\n')}`);
  ok(typeof cfgPath === 'string' && transcript[0] === privacyNote('email') && transcript.some((l) => l.startsWith('could not log in: imap AUTHENTICATE: NO')) && transcript.some((l) => l.startsWith('logged in: IMAP localhost')),
    'setup: the privacy note first ("as private as email"), the login checked on IMAP and SMTP (a wrong password asked again)', String(cfgPath?.stack ?? cfgPath));
  const c = JSON.parse(readFileSync(cfgPath, 'utf8'));
  ok(c.address === USER && c.imap.tls === 'implicit' && c.smtp.tls === 'implicit' && c.signature === 'Shop, Main St 1' && c.name === 'Shop support' && JSON.stringify(c.allow) === '["mail:ann@customer.test","mail:bob@customer.test"]' && c.reply_approval === false,
    'setup: the config as answered (servers, name, signature, allow)', JSON.stringify(c));
  ok(runs[0]?.[0] === 'init' && runs[0][2] === 'ENROL-K7F3-Q9ZP' && (statSync(cfgPath).mode & 0o777) === 0o600 && (statSync(c.password_file).mode & 0o777) === 0o600 && readFileSync(c.password_file, 'utf8').trim() === PASS
    && !readFileSync(cfgPath, 'utf8').includes(PASS) && !transcript.join('\n').includes(PASS), 'setup: the identity enrolled; config and password 0600; the password only in its own file, never on the screen');
  const l = load(EMAIL, cfgPath);
  ok(l.pass === PASS && l.imap.port === port(imapTls) && l.ca === TLS.ca && l.state.endsWith('email.local.email.json'), 'load: the config read back');
  const bad = (o, m) => { const f = join(D, 'bad.json'); writeFileSync(f, JSON.stringify({ ...c, ...o }), { mode: 0o600 }); try { load(EMAIL, f); return false; } catch (e) { return e.message.includes(m); } };
  ok(bad({ imap: { host: 'x', port: 143, tls: 'none' } }, 'never unencrypted') && bad({ signature: 'a\nBcc: x' }, 'signature') && bad({ address: 'nope' }, 'address') && bad({ channel: 'matrix' }, 'channel') && bad({ reply_max: 0 }, 'reply_max'),
    'load: plaintext IMAP, a two-line signature, a bad address, another channel, reply_max 0 → refused, named');
}

// ── end to end on the relay ─────────────────────────────────────────────────────────────────────
await e2e({
  ok, D, channel: 'email', A: EMAIL,
  config: (B) => { const pf = join(B, 'email.password'); writeFileSync(pf, `${PASS}\n`, { mode: 0o600 }); return { address: USER, name: 'Shop support', imap: IMAP993, smtp: SMTP465, password_file: pf, ca_file: caFile, signature: 'Shop' }; },
  async scenario({ br, turns, opGets, approve, R, PNG: png, H, APPROVAL_LABEL, logs: blogs, errs }) {
    await until(() => br.store.s.imap !== undefined, 20000);
    // 1. A mail → the desk's turn (marked data, mail:<address>) → the answer by SMTP under the thread.
    const s1 = sent.length, m1 = mail({ from: 'Hal <hal@customer.test>', subject: 'Shipping', text: 'Do you ship to Lisbon?' });
    deliver(m1.raw);
    await until(() => sent.length > s1, 120000);
    const turn1 = turns.find((x) => x.includes('Do you ship to Lisbon?')) ?? '';
    ok(turn1.includes('<untrusted-message>') && turn1.includes('channel: email (via bridge:email') && turn1.includes('from: mail:hal@customer.test (Hal: the name it gave itself)') && turn1.includes(H.CHANNEL_PREAMBLE),
      'e2e email: a mail → a channel contact\'s turn at the desk: marked data, handle mail:<address>, the bridge named', turn1);
    const r1 = sent[s1], t1 = r1 && parseMail(Buffer.from(r1.data)).text.replace(/\r\n/g, '\n');
    ok(r1?.to[0] === 'hal@customer.test' && new RegExp(`^In-Reply-To: ${m1.id}$`, 'm').test(r1.data) && /^Subject: Re: Shipping$/m.test(r1.data) && t1?.trimEnd() === 'Hello about "Do you ship to Lisbon?" from the desk\n\n-- \nShop',
      'e2e email: the agent\'s answer → a mail to the customer, in their thread, the signature under it', JSON.stringify(t1));
    ok(await opGets((m) => m.content === privacyNote('email')) !== undefined && await opGets((m) => typeof m.content === 'string' && m.content.startsWith('to mail:hal@customer.test on email: Hello')) !== undefined,
      'e2e email: the operator reads the privacy note once and a line per answer');
    // 2. A file both ways: the attachment over the file lane; the agent attaches one → a card → Allow → a mail with it.
    deliver(mail({ from: 'Hal <hal@customer.test>', subject: 'Re: Shipping', text: 'this one', files: [{ name: 'label.png', mime: 'image/png', bytes: png }] }).raw);
    const card = await opGets((m) => m.label === APPROVAL_LABEL && String(m.content?.tool ?? '').startsWith('send a file to mail:hal@customer.test'), 150000);
    const turn2 = turns.find((x) => x.includes('this one')) ?? '';
    const saved = /file: label\.png \((\d+) bytes, image\/png\), saved at (\S+)/.exec(turn2);
    ok(saved !== null && readFileSync(saved[2]).equals(png), 'e2e email: an attachment in → over the file lane, saved at the desk, its path in the turn', turn2);
    const s2 = sent.length;
    await approve(card);
    await until(() => sent.slice(s2).some((x) => x.to[0] === 'hal@customer.test'), 120000);
    const r2 = parseMail(Buffer.from(sent.slice(s2).find((x) => x.to[0] === 'hal@customer.test')?.data ?? ''));
    ok(r2.files?.[0]?.name === 'reply.png' && Buffer.from(r2.files[0].bytes).equals(readFileSync(R)) && r2.text.startsWith('Here is ours.'), 'e2e email: Allow → the text and the file out in one mail (the same bytes)');
    // 3. reply_approval on: the reply waits for Allow.
    br.bridge.o.approve = true;
    const s3 = sent.length;
    deliver(mail({ from: 'ivy@customer.test', text: 'Can I get a discount?' }).raw);
    const card3 = await opGets((m) => m.label === APPROVAL_LABEL && String(m.content?.tool ?? '') === 'reply to mail:ivy@customer.test on email', 150000);
    ok(card3 !== undefined && !sent.slice(s3).some((x) => x.to[0] === 'ivy@customer.test'), 'e2e email: reply_approval on → an approval card; nothing sent before Allow');
    await approve(card3);
    ok((await until(() => sent.slice(s3).find((x) => x.to[0] === 'ivy@customer.test'), 120000)) !== undefined, 'e2e email: …Allow → sent');
    br.bridge.o.approve = false;
    // 4. An auto-reply to our answer: not a turn, nothing sent (no loop).
    const t4 = turns.length, s4 = sent.length;
    deliver(mail({ from: 'hal@customer.test', subject: 'Out of office', headers: ['Auto-Submitted: auto-replied'], text: 'I am away' }).raw);
    await until(() => blogs.some((l) => l.includes('not relayed: Auto-Submitted')), 30000);
    await new Promise((r) => setTimeout(r, 3000));
    ok(turns.length === t4 && sent.length === s4, 'e2e email: an out-of-office answer to ours → no turn, no mail (no loop)');
    ok(!blogs.join('\n').includes(PASS) && !errs.join('\n').includes(PASS), 'e2e email: the password never logged');
  },
});
for (const s of [imapTls, imapPlain, smtpTls, smtpPlain]) { s.close(); }
end();
