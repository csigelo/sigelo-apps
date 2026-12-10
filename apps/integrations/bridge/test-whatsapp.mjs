// SPDX-License-Identifier: AGPL-3.0-only
// `node test-whatsapp.mjs` → ALL PASS (N). A fake WhatsApp Cloud API on loopback (the phone number check, GET /<media id>, the
// media URL with the token, media upload, /messages), never Meta's. First the bridge alone (a stand-in sigelo side): the
// webhook's verification and signature, the message types, a flood, an oversize file, the 24-hour window, a late 131047,
// a template, the setup's questions, the config checks. Then end to end on the in-process relay (SKIP without relay/ and its
// node_modules): the operator, a desk hosted with a fake Claude SDK (apps/agent/sigelo-agent-host.ts), the bridge beside it.
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { BRAKE_TEXT, Bridge, capText, FILE_MAX, privacyNote, Store } from './channel.mjs';
import { handleOf, load, normHandle, run, setup, WhatsApp, WINDOW_TEXT } from './whatsapp.mjs';

let fails = 0, passes = 0;
const ok = (c, m, d = '') => { c ? passes++ : fails++; console.log(`${c ? 'ok  ' : 'FAIL'} ${m}${c || !d ? '' : ` — ${d}`}`); };
const until = async (f, ms = 60000) => { const e = Date.now() + ms; while (!(await f()) && Date.now() < e) await new Promise((r) => setTimeout(r, 100)); return f(); };
const AGENT = join(import.meta.dirname, '..', '..', 'agent');
const { CLI, hasRelay, NO_RELAY, startTestRelay, tmpHome } = await import(join(AGENT, 'test-helpers.ts'));
const TOKEN = 'EAAFakeWhatsAppTokenForTheTestsOnly0123456789abcdefXYZ';
const PNID = '106540352242922', APP_SECRET = 'f00dfacecafe0123456789abcdef0123', VERIFY = 'verify-me-please';
const D = tmpHome('bridge-wa');
const logs = [];
const keep = (l) => { logs.push(String(l)); };

// ── the fake Cloud API ────────────────────────────────────────────────────────────────────────────
const wa = { sent: [], uploads: {}, media: {}, calls: [], dl: [], out: 0, up: 0, throttle: 0 };
const JPG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(3000, 7)]);
function multipart(raw, ct) {
  const b = /boundary=(.+)$/.exec(ct)?.[1], out = {};
  for (const part of raw.toString('latin1').split(`--${b}`)) {
    const m = /name="([^"]+)"(?:; filename="([^"]+)")?[\s\S]*?\r\n\r\n([\s\S]*)\r\n$/.exec(part);
    if (m) out[m[1]] = m[2] ? { filename: m[2], bytes: Buffer.from(m[3], 'latin1') } : m[3];
  }
  return out;
}
const fake = createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d)).on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const fail = (code, status, message) => send(status, { error: { message, type: 'OAuthException', code, error_data: { messaging_product: 'whatsapp', details: message }, fbtrace_id: 'Afake' } });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return fail(190, 401, 'Invalid OAuth access token - Cannot parse access token');
    const u = new URL(req.url, 'http://x'), raw = Buffer.concat(parts), ct = req.headers['content-type'] ?? '';
    wa.calls.push(`${req.method} ${u.pathname}`);
    let m = /^\/dl\/(.+)$/.exec(u.pathname);
    if (m) { wa.dl.push(m[1]); res.writeHead(200, { 'content-type': wa.media[m[1]].mime }); return res.end(wa.media[m[1]].bytes); }
    m = /^\/v24\.0\/(.+)$/.exec(u.pathname);
    if (!m) return fail(100, 404, 'Unknown path');
    const p = m[1];
    if (req.method === 'GET' && p === PNID) return send(200, { display_phone_number: '15550783881', verified_name: 'Shop Test', id: PNID });
    if (req.method === 'GET' && wa.media[p]) { const x = wa.media[p]; return send(200, { messaging_product: 'whatsapp', url: `${API0}/dl/${p}`, mime_type: x.mime, sha256: createHash('sha256').update(x.bytes).digest('hex'), file_size: x.size ?? x.bytes.length, id: p }); }
    if (req.method === 'POST' && p === `${PNID}/media`) { const f = multipart(raw, ct); const id = `up-${++wa.up}`; wa.uploads[id] = { type: f.type, product: f.messaging_product, filename: f.file?.filename, bytes: f.file?.bytes }; return send(200, { id }); }
    if (req.method === 'POST' && p === `${PNID}/messages`) {
      const b = JSON.parse(raw);
      if (wa.throttle > 0) { wa.throttle--; return fail(130429, 400, '(#130429) Rate limit hit'); }
      if (b.messaging_product !== 'whatsapp' || (!b.to && !b.recipient)) return fail(100, 400, '(#100) The parameter to is required.');
      const id = `wamid.OUT${++wa.out}`;
      wa.sent.push({ ...b, id, at: Date.now() });
      return send(200, { messaging_product: 'whatsapp', contacts: [{ input: b.to ?? b.recipient, wa_id: b.to }], messages: [{ id }] });
    }
    fail(100, 400, `Unsupported ${req.method} request`);
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const API0 = `http://127.0.0.1:${fake.address().port}`, API = `${API0}/v24.0`;
const addMedia = (id, bytes, mime, size) => { wa.media[id] = { bytes, mime, size }; };

// Webhook payloads as Meta sends them (the shapes of its webhook reference, 2026).
let n = 0;
const now = () => String(Math.floor(Date.now() / 1000));
const msg = (from, o) => ({ from, id: `wamid.HBgLTEST${++n}AgASGBQzQTRBNjU5OUFFRTAzODEwMTQ0RgA=`, timestamp: now(), ...o });
const contact = (wa_id, name = 'Sheena Nelson') => [{ profile: { name }, wa_id, user_id: 'US.13491208655302741918' }];
const payload = (msgs, { contacts, pnid = PNID, statuses } = {}) => ({ object: 'whatsapp_business_account', entry: [{ id: '102290129340398', changes: [{ field: 'messages', value: {
  messaging_product: 'whatsapp', metadata: { display_phone_number: '15550783881', phone_number_id: pnid }, ...(contacts && { contacts }), ...(msgs && { messages: msgs }), ...(statuses && { statuses }) } }] }] });
const sign = (raw, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const hit = (port, method, path, body, sig) => new Promise((done) => {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const q = request({ host: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json', ...(sig === true ? { 'x-hub-signature-256': sign(raw) } : sig ? { 'x-hub-signature-256': sig } : {}) } }, (res) => {
    let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => done({ status: res.statusCode, text: t }));
  });
  q.end(raw);
});

// ── the bridge alone ──────────────────────────────────────────────────────────────────────────────
ok(handleOf('16505551234') === 'wa:+16505551234' && handleOf('US.13491208655302741918') === 'wa:US.13491208655302741918' && normHandle('wa:+49 151 1234-5678') === 'wa:+4915112345678' && normHandle('wa:+12') === null && normHandle('tg:1') === null,
  'handles: wa:+<E.164> from wa_id, wa:<BSUID> when the number is hidden; typed ones normalised, others refused');
const toDesk = [], filesOut = [], told = [];
const stubSigelo = { send: async (env) => { toDesk.push(env); }, sendFile: async (p) => { filesOut.push({ name: p.split('/').pop(), bytes: readFileSync(p) }); }, items: () => [], isDesk: () => true };
let skew = 0;
const clock = () => Date.now() + skew;
const store0 = new Store(join(D, 'unit.whatsapp.json'));
const net = new WhatsApp({ token: TOKEN, phoneNumberId: PNID, appSecret: APP_SECRET, verifyToken: VERIFY, api: API, log: keep, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))), now: clock, store: store0, tellDesk: async (l) => { told.push(l); } });
const b = new Bridge({ net, sigelo: stubSigelo, store: store0, allow: '*', brake: 5, tmp: join(D, 'tmp'), log: keep, now: clock });
const results = [];
const srv = createServer(net.handler('/whatsapp', (p) => net.handle(p, async (m) => { results.push(await b.inbound(m)); })));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const PORT = srv.address().port;
{
  // Verification: GET with hub.mode=subscribe, the verify token → 200 and the challenge; else 403.
  const v = await hit(PORT, 'GET', `/whatsapp?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${VERIFY}`);
  const [w1, w2, w3] = [await hit(PORT, 'GET', '/whatsapp?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=wrong'), await hit(PORT, 'GET', `/whatsapp?hub.mode=unsubscribe&hub.challenge=1&hub.verify_token=${VERIFY}`), await hit(PORT, 'GET', `/elsewhere?hub.mode=subscribe&hub.challenge=1&hub.verify_token=${VERIFY}`)];
  ok(v.status === 200 && v.text === '1158201444' && w1.status === 403 && w2.status === 403 && w3.status === 404, 'webhook verification: the right verify token → 200 and hub.challenge; a wrong token or mode → 403; another path → 404', JSON.stringify([v, w1.status, w2.status, w3.status]));
  // Signed POSTs: unsigned or signed with another secret → 401, nothing done; the app secret's HMAC → relayed.
  const p1 = payload([msg('16505551234', { type: 'text', text: { body: 'Does it come in another color?' } })], { contacts: contact('16505551234') });
  const [u1, u2, u3] = [await hit(PORT, 'POST', '/whatsapp', p1), await hit(PORT, 'POST', '/whatsapp', p1, sign(JSON.stringify(p1), 'another-secret-00000000000000000')), await hit(PORT, 'POST', '/whatsapp', p1, 'sha256=')];
  ok(u1.status === 401 && u2.status === 401 && u3.status === 401 && toDesk.length === 0 && results.length === 0, 'webhook: no X-Hub-Signature-256, one by another secret, an empty one → 401, nothing done');
  const s1 = await hit(PORT, 'POST', '/whatsapp', p1, true);
  ok(s1.status === 200 && toDesk[0]?.channel === 'whatsapp' && toDesk[0].handle === 'wa:+16505551234' && toDesk[0].display === 'Sheena Nelson' && toDesk[0].text === 'Does it come in another color?' && toDesk[0].id === p1.entry[0].changes[0].value.messages[0].id,
    'webhook: signed with the app secret → one envelope: channel whatsapp, handle wa:+<E.164>, the profile name, the text, the wamid as id', JSON.stringify(toDesk[0]));
  ok((await hit(PORT, 'POST', '/whatsapp', p1, true)).status === 200 && toDesk.length === 1 && results.at(-1) === 'duplicate', 'webhook: Meta\'s retry of the same message → 200, ignored');
  ok((statSync(store0.path).mode & 0o777) === 0o600 && JSON.parse(readFileSync(store0.path, 'utf8')).wa_window['16505551234'] > 0, 'state 0600: the window per customer kept beside the ids');
  // Media: GET /<media id>, then its URL with the token; image, document, audio (a voice note).
  addMedia('1003383421387256', JPG, 'image/jpeg');
  addMedia('622684793477189', Buffer.from('%PDF-1.4 receipt'), 'application/pdf');
  addMedia('1908647269898587', Buffer.from('OggS voice'), 'audio/ogg; codecs=opus');
  const d0 = toDesk.length, f0 = filesOut.length;
  await hit(PORT, 'POST', '/whatsapp', payload([
    msg('16505551234', { type: 'image', image: { caption: 'Taj Mahal', mime_type: 'image/jpeg', sha256: 'SfInY0gGKTsJlUWbwxC1k+FAD0FZHvzwfpvO0zX0GUI=', id: '1003383421387256' } }),
    msg('16505551234', { type: 'document', document: { caption: 'my receipt', filename: 'receipt.pdf', mime_type: 'application/pdf', sha256: 'V5OPpLD/gEG6Xjg0MbmQDLFgcKsL+j5LfY4ny/pZ4MY=', id: '622684793477189' } }),
    msg('16505551234', { type: 'audio', audio: { mime_type: 'audio/ogg; codecs=opus', sha256: 'wvqXMe6n7n1W0zphvLPoLj+s/NtKqmr3zZ7YzTP7xFI=', id: '1908647269898587', voice: true } }),
  ], { contacts: contact('16505551234') }), true);
  const [im, doc, au] = toDesk.slice(d0);
  ok(im?.text === 'Taj Mahal' && im.files[0]?.mime === 'image/jpeg' && /^image-\d+\.jpg$/.test(im.files[0].name) && filesOut[f0]?.bytes.equals(JPG) && im.files[0].sha256 === createHash('sha256').update(JPG).digest('hex'),
    'an image: GET /<media id> → its URL fetched with the token → over the file lane first, then the envelope naming it, the caption as text', JSON.stringify(im));
  ok(doc?.text === 'my receipt' && doc.files[0].name === 'receipt.pdf' && au?.files[0].name.startsWith('voice-') && au.files[0].name.endsWith('.ogg') && au.text === '' && wa.dl.length === 3,
    'a document keeps its file name; a voice note is voice-<time>.ogg', JSON.stringify([doc?.files, au?.files]));
  // Location, a button, a BSUID-only sender, a reaction (not relayed), another phone number id (ignored).
  const d1 = toDesk.length;
  await hit(PORT, 'POST', '/whatsapp', payload([
    msg('16505551234', { type: 'location', location: { address: '101 Forest Ave, Palo Alto, CA 94301', latitude: 37.44221496582, longitude: -122.16165924072, name: 'Philz Coffee' } }),
    { from_user_id: 'US.13491208655302741918', id: 'wamid.BSUIDONLY1', timestamp: now(), type: 'text', text: { body: 'hidden number' } },
    msg('16505551234', { type: 'reaction', reaction: { message_id: 'wamid.x', emoji: '👍' } }),
  ], { contacts: [{ profile: { name: 'Kim', username: 'kim.shop' }, user_id: 'US.13491208655302741918' }] }), true);
  await hit(PORT, 'POST', '/whatsapp', payload([msg('16505551234', { type: 'text', text: { body: 'for another number' } })], { pnid: '999999999999' }), true);
  const [loc, bs] = toDesk.slice(d1);
  ok(loc?.text === 'location: Philz Coffee, 101 Forest Ave, Palo Alto, CA 94301 (37.44221496582, -122.16165924072)' && bs?.handle === 'wa:US.13491208655302741918' && bs.display === 'Kim (@kim.shop)' && toDesk.length === d1 + 2,
    'a location as a text line; a sender with a hidden number → wa:<BSUID>; a reaction and another phone number id\'s message → not relayed', JSON.stringify(toDesk.slice(d1)));
  // A flood: 12 in a minute from one customer, brake 5 → 5 relayed, one line to them, 7 dropped.
  const before = toDesk.length, s0 = wa.sent.length, r0 = results.length;
  for (let i = 0; i < 12; i++) await hit(PORT, 'POST', '/whatsapp', payload([msg('4915112345678', { type: 'text', text: { body: `flood ${i}` } })], { contacts: contact('4915112345678', 'Flo') }), true);
  const rs = results.slice(r0), brakes = wa.sent.slice(s0).filter((x) => x.text?.body === BRAKE_TEXT);
  ok(rs.filter((x) => x === 'sent').length === 5 && rs.filter((x) => x === 'refused: brake').length === 7 && toDesk.length === before + 5 && brakes.length === 1 && brakes[0].to === '4915112345678',
    'a flood (12 in a minute, brake 5) → 5 relayed, the brake: one line to the customer, 7 dropped', JSON.stringify(rs));
  // An oversize file: a 9 MB document (file_size from GET /<media id>) → the cap text as a reply to it; never downloaded, nothing relayed.
  addMedia('9000000000001', Buffer.from('small stand-in'), 'application/pdf', 9_000_000);
  const d2 = toDesk.length, s2 = wa.sent.length, dl2 = wa.dl.length;
  const big = msg('4915199999999', { type: 'document', document: { filename: 'catalog.pdf', mime_type: 'application/pdf', id: '9000000000001' } });
  await hit(PORT, 'POST', '/whatsapp', payload([big], { contacts: contact('4915199999999', 'Big') }), true);
  const cap = wa.sent.slice(s2).find((x) => x.to === '4915199999999');
  ok(cap?.text?.body === capText(FILE_MAX) && cap.context?.message_id === big.id && wa.dl.length === dl2 && toDesk.length === d2 && results.at(-1) === 'empty',
    'an oversize file (9 MB over the 8 MiB lane) → the cap text as a reply to it; not downloaded, nothing relayed', JSON.stringify(cap));
  // Out, inside the window: the text a contextual reply (split at 4,096), then a file uploaded and sent by its media id.
  const s3 = wa.sent.length, rec = store0.s.in[toDesk[0].id];
  writeFileSync(join(D, 'price.pdf'), '%PDF-1.4 price list');
  await net.reply({ chat: rec.chat, re: rec.mid, text: `${'a'.repeat(4000)}\n${'b'.repeat(200)}`, files: [{ path: join(D, 'price.pdf'), name: 'price.pdf' }, { path: join(D, 'price.pdf'), name: 'photo.jpg', mime: 'image/jpeg' }] });
  const out = wa.sent.slice(s3);
  ok(out.length === 4 && out[0].to === '16505551234' && out[0].type === 'text' && out[0].context?.message_id === rec.mid && out[0].text.body.length === 4000 && out[1].context === undefined && out[1].text.body === 'b'.repeat(200),
    'a reply: POST /<phone number id>/messages, the first part with context.message_id (a contextual reply), ≤ 4,096 a part', JSON.stringify(out.map((x) => [x.type, x.context, x.text?.body.length])));
  ok(out[2].type === 'document' && out[2].document.filename === 'price.pdf' && wa.uploads[out[2].document.id]?.bytes.toString() === '%PDF-1.4 price list' && wa.uploads[out[2].document.id].product === 'whatsapp' && out[3].type === 'image' && wa.uploads[out[3].image.id].type === 'image/jpeg',
    'files out: uploaded (POST /<phone number id>/media), then sent by media id: a PDF as a document with its name, a JPEG as an image');
  // To a hidden number: `recipient` (the BSUID), not `to`. A throughput limit (130429): waited and tried again.
  wa.throttle = 1;
  const s4 = wa.sent.length;
  await net.reply({ chat: 'US.13491208655302741918', text: 'hello Kim' });
  ok(wa.sent[s4]?.recipient === 'US.13491208655302741918' && wa.sent[s4].to === undefined && wa.sent.length === s4 + 1, 'to a BSUID: recipient, not to; a 130429 rate limit waited and tried again');
  // Outside the window: no send, the desk told, the reply failed (the bridge logs it).
  skew = 25 * 3600 * 1000;
  const s5 = wa.sent.length;
  const e5 = await net.reply({ chat: rec.chat, re: rec.mid, text: 'Yes, in blue.' }).catch((e) => e);
  ok(e5 instanceof Error && e5.message === `wa:+16505551234: ${WINDOW_TEXT}` && wa.sent.length === s5 && told.at(-1) === `wa:+16505551234: ${WINDOW_TEXT}. The reply was not sent: Yes, in blue.`,
    'a reply 25 h after the customer\'s last message → not sent; the desk told: "outside the 24 h window: a template is needed"', `${e5?.message} | ${told.at(-1)}`);
  // …a late message (Meta retries for up to 7 days) with a timestamp 25 h old opens no window; a new one does.
  await hit(PORT, 'POST', '/whatsapp', payload([msg('16505551234', { type: 'text', text: { body: 'again' }, timestamp: String(Math.floor(clock() / 1000) - 25 * 3600) })], { contacts: contact('16505551234') }), true);
  const stillClosed = !net.windowOpen('16505551234');
  await hit(PORT, 'POST', '/whatsapp', payload([msg('16505551234', { type: 'text', text: { body: 'and now' }, timestamp: String(Math.floor(clock() / 1000)) })], { contacts: contact('16505551234') }), true);
  ok(stillClosed && net.windowOpen('16505551234'), 'the window counts from the customer\'s message time: a 25 h old delivery leaves it closed, a fresh message opens it');
  skew = 0;
  // A reply Meta refused afterwards for the window (a failed status, 131047) → the desk told too.
  const t0 = told.length;
  await hit(PORT, 'POST', '/whatsapp', payload(null, { statuses: [{ id: 'wamid.OUT1', status: 'failed', timestamp: now(), recipient_id: '16505551234', errors: [{ code: 131047, title: 'Re-engagement message' }] }] }), true);
  ok(told.length === t0 + 1 && told.at(-1).startsWith(`wa:+16505551234: ${WINDOW_TEXT}`), 'a failed status 131047 from Meta → the desk told the same line');
  // A template: a named approved one with parameters (positional and named).
  const s6 = wa.sent.length;
  await net.template('16505551234', 'order_update', 'en_US', ['4711', 'eta=Tuesday']);
  const t6 = wa.sent[s6];
  ok(t6?.type === 'template' && t6.template.name === 'order_update' && t6.template.language.code === 'en_US' && JSON.stringify(t6.template.components) === JSON.stringify([{ type: 'body', parameters: [{ type: 'text', text: '4711' }, { type: 'text', parameter_name: 'eta', text: 'Tuesday' }] }]),
    'a template: type template, its name, language and body parameters (positional, and name=value as parameter_name)', JSON.stringify(t6));
  // The bridge's outbound path: a desk reply outside the window → refused, logged, the desk told; the token in no line.
  const bad = await new WhatsApp({ token: 'EAAwrongwrongwrongwrongwrong0000', phoneNumberId: PNID, api: API }).check().catch((e) => e);
  ok(bad.message.startsWith('whatsapp phone number: 190 Invalid OAuth') && !bad.message.includes('EAAwrong'), 'an API error names the call and Meta\'s code, never the token', bad.message);
}
srv.close();

// The setup's questions, the config's checks, the CLI's template subcommand.
const transcript = [];
{
  const answers = ['EAAwrongwrongwrongwrongwrong0000', PNID, TOKEN, PNID, 'not a secret!', APP_SECRET, '', 'http://shop.example.com/whatsapp', 'https://shop.example.com/whatsapp', 'wa:+49 151 1234 5678, wa:US.13491208655302741918, nope', 'y', 'ENROL-K7F3-Q9ZP', ''];
  const dir = join(D, 'cfg');
  const runs = [];
  const mask = (a) => (a === TOKEN ? '<access token>' : a === APP_SECRET ? '<app secret>' : a.startsWith('EAAwrong') ? '<a wrong token>' : a);
  const cfgPath = await setup({ dir, api: API, ask: async (q) => { const a = answers.shift(); transcript.push(`${q}${mask(a)}`); return a; }, say: (l) => transcript.push(l),
    run: async (cli, args) => { runs.push(args); writeFileSync(args[args.indexOf('--identity') + 1], '{}', { mode: 0o600 }); return { code: 0, out: '', err: '' }; } }).catch((e) => e);
  console.log(`  setup transcript:\n${transcript.map((l) => `    ${l}`).join('\n')}`);
  ok(typeof cfgPath === 'string' && transcript[0] === privacyNote('WhatsApp') && transcript.some((l) => l.startsWith('not a working token and phone number id: whatsapp phone number: 190')) && transcript.includes('number 15550783881 (Shop Test)'),
    'setup: the privacy note first; token and phone number id checked against the API (a bad pair asked again)', String(cfgPath));
  const c = JSON.parse(readFileSync(cfgPath, 'utf8'));
  ok(c.channel === 'whatsapp' && c.phone_number_id === PNID && c.desk === 'desk' && c.reply_approval === true && JSON.stringify(c.allow) === '["wa:+4915112345678","wa:US.13491208655302741918"]' && c.webhook.url === 'https://shop.example.com/whatsapp' && c.webhook.listen === '127.0.0.1:8444' && c.file_max === FILE_MAX,
    'setup: the config as answered (allow normalised, a non-handle left out; https webhook; caps by default)', JSON.stringify(c));
  const vt = /^verify token: ([0-9a-f]{32})$/.exec(transcript.find((l) => l.startsWith('verify token: ')) ?? '');
  ok(runs.length === 1 && runs[0][0] === 'init' && runs[0][2] === 'ENROL-K7F3-Q9ZP' && [cfgPath, c.token_file, c.app_secret_file, c.verify_token_file].every((f) => (statSync(f).mode & 0o777) === 0o600)
    && readFileSync(c.token_file, 'utf8').trim() === TOKEN && readFileSync(c.app_secret_file, 'utf8').trim() === APP_SECRET && vt !== null && readFileSync(c.verify_token_file, 'utf8').trim() === vt[1],
    'setup: the identity enrolled (init --enrol <code>); config, token, app secret, verify token each 0600; an empty verify token → a random one, shown to paste into Meta');
  ok(![TOKEN, APP_SECRET].some((s) => readFileSync(cfgPath, 'utf8').includes(s) || transcript.join('\n').includes(s)), 'setup: the token and the app secret only in their own files, never in the config or on the screen');
  const l = load(cfgPath);
  ok(l.token === TOKEN && l.appSecret === APP_SECRET && l.verifyToken === vt[1] && l.webhook.port === 8444 && l.webhook.path === '/whatsapp' && l.state.endsWith('whatsapp.local.whatsapp.json'), 'load: the config read back');
  const badCfg = (o, m) => { const f = join(D, 'bad.json'); writeFileSync(f, JSON.stringify({ ...c, ...o }), { mode: 0o600 }); try { load(f); return false; } catch (e) { return e.message.includes(m); } };
  ok(badCfg({ webhook: { url: 'http://x.test/wa' } }, 'https only') && badCfg({ allow: ['wa:4915112345678'] }, 'allow') && badCfg({ phone_number_id: '+49 151' }, 'phone_number_id') && badCfg({ file_max: 9 << 20 }, 'file_max') && badCfg({ channel: 'telegram' }, 'channel'),
    'load: an http webhook, a handle without +, a phone number instead of its id, file_max over 8 MiB, another channel → refused, named');
  // `sigelo-bridge whatsapp template …` as the operator types it: only to a customer who wrote here.
  const cf = join(D, 'tpl.json');
  writeFileSync(cf, JSON.stringify({ ...c, api: API }), { mode: 0o600 });
  writeFileSync(l.state, JSON.stringify({ handles: { 'wa:+16505551234': { chat: '16505551234', at: 1 } } }), { mode: 0o600 });
  const cli = (...a) => new Promise((done) => { const p = spawn(process.execPath, [join(import.meta.dirname, 'cli.mjs'), 'whatsapp', ...a, '--config', cf]); let o = '', e = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { e += d; }); p.on('close', (code) => done({ code, o, e })); });
  const s7 = wa.sent.length;
  const [t1, t2] = [await cli('template', 'wa:+1 650 555 1234', 'order_update', 'en_US', '4711'), await cli('template', 'wa:+4915100000000', 'order_update', 'en_US')];
  ok(t1.code === 0 && t1.o.startsWith('sent template order_update to wa:+16505551234: wamid.OUT') && wa.sent[s7]?.template?.name === 'order_update' && t2.code === 2 && t2.e.includes('never wrote here') && wa.sent.length === s7 + 1 && ![t1.o, t1.e, t2.e].join('').includes(TOKEN),
    'the CLI: sigelo-bridge whatsapp template → sent; to a handle that never wrote here → refused (opt-in), exit 2', JSON.stringify([t1, t2]));
}

// ── end to end on the relay ──────────────────────────────────────────────────────────────────────
if (!hasRelay()) {
  console.log(`SKIP the bridge on the relay: ${NO_RELAY}`);
} else {
  const H = await import(join(AGENT, 'sigelo-agent-host.ts'));
  const C = await import(join(AGENT, 'sigelo-agent-channel.ts'));
  const { APPROVAL_LABEL } = await import(join(AGENT, 'sigelo-agent-contact.ts'));
  const { attest, did } = await import('sigelo');
  const relay = await startTestRelay(D), endpoints = JSON.stringify(relay.endpoints);
  const R = join(D, 'reply.jpg');
  writeFileSync(R, JPG);
  const turns = [];
  const body = (t) => /\n---\n([\s\S]*)\n<\/untrusted-message>/.exec(t)?.[1];
  const result = (text) => ({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 's1' });
  H.setSdk({
    query({ prompt }) {
      const it = prompt[Symbol.asyncIterator]();
      return Object.assign((async function* () {
        for (;;) {
          const r = await it.next();
          if (r.done) return;
          const t = r.value.message.content;
          turns.push(t);
          const said = body(t);
          if (said === undefined) { yield result(`operator said: ${t}`); continue; }
          if (/\nfile: image-/.test(t)) { yield result(`attach: ${R}\nHere is ours.`); continue; }
          yield result(`Hello about "${said}" from the desk`);
        }
      })(), { close() { void it.return?.(undefined); }, supportedModels: async () => [] });
    },
  });
  Object.assign(process.env, { SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: endpoints, SIGELO_RELAY_REGISTRY: 'off', SIGELO_KEY_PROVIDER: 'file' });
  const { cliIn } = await import(join(AGENT, 'test-helpers.ts'));
  const env = (h) => ({ PATH: process.env.PATH, SIGELO_KEY_PROVIDER: 'file', HOME: h, SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: endpoints });
  const V = tmpHome('wa-desk'), W = tmpHome('wa-op'), B = tmpHome('wa-worker');
  const cv = cliIn(env(V), V), cw = cliIn(env(W), W), cb = cliIn(env(B), B);
  const file = (h) => join(h, '.config', 'moadim', 'sigelo.local.json');
  const idOf = (h) => JSON.parse(readFileSync(file(h), 'utf8'));
  const t = () => Math.floor(Date.now() / 1000);
  let host = null, br = null;
  const errs = [], ce = console.error;
  console.error = (...a) => { errs.push(a.map(String).join(' ')); ce(...a); };
  const got = [];
  const opGets = async (f, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const hit1 = got.find(f);
      if (hit1) return hit1;
      got.push(...(JSON.parse((await cw('inbox', '--wait', '3')).stdout || '{"messages":[]}').messages ?? []));
    }
    return got.find(f);
  };
  try {
    ok((await cv('init', '--no-recovery')).status === 0 && (await cw('init', '--no-recovery')).status === 0 && (await cb('init', '--no-recovery')).status === 0, 'e2e: three identities: the desk, its operator, the bridge');
    const vDid = did(idOf(V).genesis), wDid = did(idOf(W).genesis);
    const code = (await cw('invite', '--long', '--name', 'desk')).stdout.trim();
    const [acc] = await Promise.all([cv('accept', code, '--name', 'operator', '--wait', '30'), cw('inbox', '--wait', '20')]);
    const opAtt = attest({ secret: Buffer.from(idOf(W).secret, 'hex'), iss: wDid, sub: vDid, iat: t() - 5, exp: t() + 30 * 86400, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: wDid, claims: { relay: 'relay.test' } });
    ok(acc.status === 0 && (await cv('add-issuer', JSON.stringify(idOf(W).genesis))).status === 0 && (await cv('add-attestation', JSON.stringify(opAtt))).status === 0, 'e2e: the desk pairs with its operator, the operator attestation filed', acc.stderr);
    const code2 = (await cv('invite', '--long', '--name', 'bridge:whatsapp')).stdout.trim();
    const [acc2] = await Promise.all([cb('accept', code2, '--name', 'desk', '--wait', '30'), cv('inbox', '--wait', '20')]);
    ok(acc2.status === 0 && (await cv('tier', 'bridge:whatsapp', 'own')).status === 0 && (await cb('tier', 'desk', 'own')).status === 0, 'e2e: the bridge paired with the desk, each own to the other, filed bridge:whatsapp there', acc2.stderr);
    const SPOOL = join(V, 'spool');
    host = await H.startHost({ identity: file(V), spool: SPOOL, approveTimeout: 60, backoff: [50, 100], quiet: true, authStatus: async () => ({ state: 'signed_in' }) });
    ok(await opGets((m) => typeof m.content === 'string' && m.content.startsWith('Claude session started')) !== undefined, 'e2e: the desk hosted (a fake Claude), the operator told');
    // The bridge: its config as setup writes it, the secrets in 0600 files; the fake Cloud API; the webhook on a free port.
    const sec = (k, v) => { const f = join(B, `whatsapp.${k}`); writeFileSync(f, `${v}\n`, { mode: 0o600 }); return f; };
    const cfgFile = join(B, 'whatsapp.json');
    writeFileSync(cfgFile, JSON.stringify({ channel: 'whatsapp', identity: file(B), desk: 'desk', phone_number_id: PNID, token_file: sec('token', TOKEN), app_secret_file: sec('app-secret', APP_SECRET), verify_token_file: sec('verify-token', VERIFY),
      webhook: { url: 'https://shop.example.com/whatsapp', listen: '127.0.0.1:0' }, allow: '*', reply_approval: false, file_max: 4 * 1048576, api: API, sigelo_agent: [process.execPath, CLI] }), { mode: 0o600 });
    const cfg = load(cfgFile);
    process.env.HOME = B;
    wa.sent.length = 0;
    br = await run(cfg, { log: keep, every: 500 });
    const post = (msgs, who = '351912345678', name = 'Ana') => hit(br.port, 'POST', '/whatsapp', payload(msgs, { contacts: contact(who, name) }), true);
    ok(br.bridge.sig.deskIds.has(vDid) && (await hit(br.port, 'GET', `/whatsapp?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${VERIFY}`)).text === '42', 'e2e: the bridge runs: the desk found, the webhook answers Meta\'s verification');
    // 1. Text in → a channel contact's turn at the desk → the agent's answer → /messages, a contextual reply.
    const m1 = msg('351912345678', { type: 'text', text: { body: 'Do you ship to Lisbon?' } });
    ok((await post([m1])).status === 200, 'e2e: a signed POST → 200');
    const reply1 = await until(() => wa.sent.find((x) => x.to === '351912345678' && x.type === 'text'), 120000);
    const turn1 = turns.find((x) => x.includes('Do you ship to Lisbon?')) ?? '';
    ok(turn1.includes('<untrusted-message>') && turn1.includes('channel: whatsapp (via bridge:whatsapp') && turn1.includes('from: wa:+351912345678 (Ana: the name it gave itself)') && turn1.includes(H.CHANNEL_PREAMBLE),
      'e2e: inbound text → a channel contact\'s turn at the desk: marked data, channel whatsapp, handle wa:+351912345678, the bridge named', turn1);
    ok(reply1?.text?.body === 'Hello about "Do you ship to Lisbon?" from the desk' && reply1.context?.message_id === m1.id, 'e2e: the agent\'s answer → POST /<phone number id>/messages to the customer, context.message_id = their message', JSON.stringify(reply1));
    const line1 = await opGets((m) => typeof m.content === 'string' && m.content.startsWith('to wa:+351912345678 on whatsapp: Hello'));
    const note1 = await opGets((m) => m.content === C.privacyNote('whatsapp'));
    ok(line1 !== undefined && note1 !== undefined, 'e2e: the operator reads the privacy note once and a line per answer (to wa:+351912345678 on whatsapp: …)');
    // 2. An image both ways: in over the file lane, saved at the desk; the agent attaches one → the card → Allow → upload + image.
    addMedia('77001', JPG, 'image/jpeg');
    await post([msg('351912345678', { type: 'image', image: { caption: 'this one', mime_type: 'image/jpeg', sha256: 'x', id: '77001' } })]);
    const card = await opGets((m) => m.label === APPROVAL_LABEL && String(m.content?.tool ?? '').startsWith('send a file to wa:+351912345678'), 150000);
    const turn2 = turns.find((x) => x.includes('this one')) ?? '';
    const saved = /file: image-\d+\.jpg \((\d+) bytes, image\/jpeg\), saved at (\S+)/.exec(turn2);
    ok(saved !== null && Number(saved[1]) === JPG.length && existsSync(saved[2]) && readFileSync(saved[2]).equals(JPG), 'e2e: an image in → media fetched, over the file lane, saved at the desk, its path in the turn', turn2);
    ok(card !== undefined, 'e2e: the agent attaches a file → an approval card first', JSON.stringify(card?.content));
    await cw('send', 'desk', `yes ${card.content.code}`);
    const img = await until(() => wa.sent.find((x) => x.to === '351912345678' && x.type === 'image'), 120000);
    ok(img !== undefined && wa.uploads[img.image.id]?.bytes.equals(JPG) && wa.sent.some((x) => x.text?.body === 'Here is ours.'), 'e2e: Allow → the text and the image out (uploaded, sent by media id, the same bytes)');
    // 3. A reply outside the window: a late delivery (25 h old) → the desk answers → not sent; the bridge tells the desk.
    const s3 = wa.sent.length;
    const late = msg('351966666666', { type: 'text', text: { body: 'Are you open on Sunday?' }, timestamp: String(t() - 25 * 3600) });
    await post([late], '351966666666', 'Rui');
    const line3 = await until(() => logs.find((l) => l.includes(`reply`) && l.includes(WINDOW_TEXT)), 120000);
    await new Promise((r) => setTimeout(r, 2000));
    ok(turns.some((x) => x.includes('Are you open on Sunday?')) && line3 !== undefined && !wa.sent.slice(s3).some((x) => x.to === '351966666666'), 'e2e: a reply outside the 24 h window → not sent to WhatsApp, the bridge logs why', line3);
    const deskLine = await until(() => {
      for (const f of existsSync(SPOOL) ? readdirSync(SPOOL) : []) { try { const it = JSON.parse(readFileSync(join(SPOOL, f), 'utf8')); if (String(it.content).includes(WINDOW_TEXT)) return { ...it, seen: 'in the desk\'s spool' }; } catch {} }
      const o = got.find((m) => String(m.content).includes(WINDOW_TEXT)); return o && { ...o, seen: 'by the operator' };
    }, 60000);
    ok(deskLine !== undefined && String(deskLine.content).startsWith(`wa:+351966666666: ${WINDOW_TEXT}. The reply was not sent: Hello about`), 'e2e: …the desk gets the line from bridge:whatsapp: "wa:+351966666666: outside the 24 h window: a template is needed. …"', JSON.stringify(deskLine).slice(0, 300));
    const opLine = await opGets((m) => m.content === 'a message from bridge:whatsapp waits in the spool', 30000);
    ok(opLine !== undefined, 'e2e: …and the operator reads "a message from bridge:whatsapp waits in the spool" (the host\'s line; with --others data the agent reads it too)');
    // 4. An oversize document over the 4 MiB file_max: the cap text back, nothing to the desk.
    const t4 = turns.length, s4 = wa.sent.length;
    addMedia('77002', Buffer.from('stand-in'), 'application/pdf', 5_000_000);
    await post([msg('351977777777', { type: 'document', document: { filename: 'catalog.pdf', mime_type: 'application/pdf', id: '77002' } })], '351977777777', 'Big');
    const cap = await until(() => wa.sent.slice(s4).find((x) => x.to === '351977777777'), 30000);
    await new Promise((r) => setTimeout(r, 3000));
    ok(cap?.text?.body === capText(4 * 1048576) && turns.length === t4, 'e2e: a 5 MB document → refused with the cap text, nothing relayed', JSON.stringify(cap));
    // The secrets: never in a log line, the bridge's, the host's or the watcher's; in no file but their own.
    ok(![TOKEN, APP_SECRET].some((s) => logs.join('\n').includes(s) || errs.join('\n').includes(s)), 'e2e: the token and the app secret never logged');
    ok(!readdirSync(B, { recursive: true }).some((f) => !/whatsapp\.(token|app-secret)$/.test(String(f)) && !String(f).includes('node_modules') && statSync(join(B, String(f))).isFile() && [TOKEN, APP_SECRET].some((s) => readFileSync(join(B, String(f)), 'latin1').includes(s))), 'e2e: the token and the app secret in no file but their own (state, spool, config)');
  } finally {
    console.error = ce;
    await br?.stop();
    await host?.close();
    await relay.close?.();
  }
}
fake.close();
console.log(fails === 0 ? `\nALL PASS (${passes})` : `\nFAIL (${fails} of ${passes + fails})`);
process.exit(fails === 0 ? 0 : 1);
