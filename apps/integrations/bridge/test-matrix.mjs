// SPDX-License-Identifier: AGPL-3.0-only
// `node test-matrix.mjs` → ALL PASS (N). A fake Matrix homeserver on loopback (whoami, sync, join, leave, joined_members, send,
// media upload, authenticated and old media download), never a real one. First the bridge with a stand-in sigelo side: invites,
// DMs and rooms, replies, files both ways, loops, a flood, caps, encrypted rooms declined, a 429, the setup's questions; then
// end to end on the in-process relay (SKIP without it).
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { BRAKE_TEXT, Bridge, capText, privacyNote, Store } from './channel.mjs';
import { load, setup } from './adapter.mjs';
import { ENCRYPTED_TEXT, Matrix, MATRIX } from './matrix.mjs';
import { AGENT, counter, e2e, until } from './test-shared.mjs';

const { ok, end } = counter();
const { tmpHome } = await import(join(AGENT, 'test-helpers.ts'));
const D = tmpHome('bridge-matrix');
const TOKEN = 'syt_c2hvcGJvdA_FakeTokenForTheTestsOnly_0abc12';
const BOT = '@shopbot:hs.test';
const logs = [];
const keep = (l) => logs.push(String(l));

// ── the fake homeserver ───────────────────────────────────────────────────────────────────────────
const hs = { seq: 0, events: [], sent: [], media: new Map(), urls: [], n: 0, txns: new Map(), left: [], joined: new Set(), members: new Map(), names: new Map(), v1: true, limit429: 0, auths: [] };
const push = (room, kind, ev) => { hs.events.push({ seq: ++hs.seq, room, kind, ev }); return ev; };
const ev = (room, sender, content, type = 'm.room.message') => push(room, 'timeline', { type, sender, content, event_id: `$ev${++hs.n}`, origin_server_ts: Date.now() });
const member = (room, user, name) => { (hs.members.get(room) ?? hs.members.set(room, new Map()).get(room)).set(user, name); push(room, 'state', { type: 'm.room.member', state_key: user, sender: user, content: { membership: 'join', displayname: name }, event_id: `$m${++hs.n}` }); };
const invite = (room, by, o = {}) => push(room, 'invite', { by, enc: o.enc });
const fake = createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d)).on('end', async () => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, raw = Buffer.concat(parts);
    hs.urls.push(req.url); hs.auths.push(req.headers.authorization);
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { errcode: 'M_UNKNOWN_TOKEN', error: 'Invalid access token passed.' });
    let m;
    if (p === '/_matrix/client/v3/account/whoami') return send(200, { user_id: BOT, device_id: 'DEV' });
    if (p === '/_matrix/client/v3/sync') {
      const since = Number((u.searchParams.get('since') ?? 's0').slice(1)), endAt = Date.now() + Math.min(Number(u.searchParams.get('timeout') ?? 0), 1000);
      while (!hs.events.some((e) => e.seq > since) && Date.now() < endAt) await new Promise((r) => setTimeout(r, 30));
      const evs = hs.events.filter((e) => e.seq > since), rooms = { join: {}, invite: {}, leave: {} };
      for (const e of evs) {
        if (e.kind === 'invite') { rooms.invite[e.room] = { invite_state: { events: [{ type: 'm.room.member', state_key: BOT, sender: e.ev.by, content: { membership: 'invite' } }, ...(e.ev.enc ? [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }] : [])] } }; continue; }
        if (!hs.joined.has(e.room)) continue;
        const j = (rooms.join[e.room] ??= { state: { events: [] }, timeline: { events: [] }, summary: {} });
        (e.kind === 'state' ? j.state.events : j.timeline.events).push(e.ev);
      }
      return send(200, { next_batch: `s${hs.seq}`, rooms });
    }
    if ((m = /^\/_matrix\/client\/v3\/join\/(.+)$/.exec(p))) {
      // As a homeserver does: the next sync brings the room's recent history, then the bot's own join.
      const r = decodeURIComponent(m[1]); hs.joined.add(r);
      for (const e of hs.events.filter((x) => x.room === r && x.kind !== 'invite')) push(r, e.kind, e.ev);
      member(r, BOT, 'Shop'); push(r, 'timeline', { type: 'm.room.member', state_key: BOT, sender: BOT, content: { membership: 'join', displayname: 'Shop' }, event_id: `$j${++hs.n}` });
      return send(200, { room_id: r });
    }
    if ((m = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/leave$/.exec(p))) { hs.left.push(decodeURIComponent(m[1])); return send(200, {}); }
    if ((m = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/joined_members$/.exec(p))) { const ms = hs.members.get(decodeURIComponent(m[1])) ?? new Map(); return send(200, { joined: Object.fromEntries([...ms].map(([k, v]) => [k, { display_name: v }])) }); }
    if ((m = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/send\/m\.room\.message\/([^/]+)$/.exec(p)) && req.method === 'PUT') {
      if (hs.limit429 > 0) { hs.limit429--; return send(429, { errcode: 'M_LIMIT_EXCEEDED', error: 'Too many requests', retry_after_ms: 50 }); }
      if (hs.txns.has(m[2])) return send(200, { event_id: hs.txns.get(m[2]) });
      const room = decodeURIComponent(m[1]), content = JSON.parse(raw);
      const e = ev(room, BOT, content);
      hs.txns.set(m[2], e.event_id); hs.sent.push({ room, content, event_id: e.event_id, at: Date.now() });
      return send(200, { event_id: e.event_id });
    }
    if (p === '/_matrix/media/v3/upload' && req.method === 'POST') { const id = `up${++hs.n}`; hs.media.set(id, { bytes: raw, type: req.headers['content-type'], name: u.searchParams.get('filename') }); return send(200, { content_uri: `mxc://hs.test/${id}` }); }
    if ((m = /^\/_matrix\/(client\/v1|media\/v3)\/media\/download\/hs\.test\/(\w+)$/.exec(p.replace('/media/v3/download', '/media/v3/media/download')))) {
      if (m[1] === 'client/v1' && !hs.v1) return send(404, { errcode: 'M_UNRECOGNIZED', error: 'Unrecognized request' });
      const f = hs.media.get(m[2]);
      if (!f) return send(404, { errcode: 'M_NOT_FOUND' });
      res.writeHead(200, { 'content-type': f.type ?? 'application/octet-stream' }); return res.end(f.bytes);
    }
    send(404, { errcode: 'M_UNRECOGNIZED', error: 'Unrecognized request' });
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const HS = `http://127.0.0.1:${fake.address().port}`;
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(3000, 7)]);
const media = (bytes, name, type) => { const id = `in${++hs.n}`; hs.media.set(id, { bytes, name, type }); return `mxc://hs.test/${id}`; };
// Rooms: a DM with Ann, a room of four with a name.
const DM = '!dm1:hs.test', ROOM = '!grp:hs.test';
member(DM, '@ann:hs.test', 'Ann');
member(ROOM, '@ann:hs.test', 'Ann'); member(ROOM, '@bob:hs.test', 'Bob'); member(ROOM, '@cy:hs.test', 'Cy');
push(ROOM, 'state', { type: 'm.room.name', state_key: '', sender: '@ann:hs.test', content: { name: 'Shop room' }, event_id: '$name' });
ev(DM, '@ann:hs.test', { msgtype: 'm.text', body: 'an old message, before the bridge ran' });

// ── the bridge, a stand-in sigelo side ───────────────────────────────────────────────────────────
const toDesk = [], filesOut = [];
const stub = { send: async (env) => { toDesk.push(env); }, sendFile: async (p) => { filesOut.push({ name: p.split('/').pop(), bytes: readFileSync(p) }); }, items: () => [], isDesk: () => true };
{
  const net = new Matrix({ homeserver: HS, token: TOKEN, log: keep, fileMax: 4 * 1048576, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))) });
  net.syncTimeout = 500;
  const store = new Store(join(D, 'unit.matrix.json'));
  const b = new Bridge({ net, sigelo: stub, store, allow: ['mx:@ann:hs.test', 'mx:@bob:hs.test', 'mx:@dan:hs.test'], brake: 5, fileMax: 4 * 1048576, tmp: join(D, 'tmp'), log: keep });
  net.bridge = b;
  invite(DM, '@ann:hs.test'); invite(ROOM, '@bob:hs.test'); invite('!stranger:hs.test', '@mallory:hs.test'); invite('!enc:hs.test', '@ann:hs.test', { enc: true });
  const conn = await net.start(store, async (m) => b.inbound(m));
  await until(() => hs.joined.has(DM) && hs.joined.has(ROOM) && hs.left.length >= 2 && store.s.since, 10000);
  ok(net.me === BOT && hs.joined.has(DM) && hs.joined.has(ROOM) && !hs.joined.has('!stranger:hs.test') && !hs.joined.has('!enc:hs.test') && hs.left.includes('!stranger:hs.test') && hs.left.includes('!enc:hs.test'),
    'invites: from someone allowed joined; from a stranger and to an end-to-end encrypted room declined', JSON.stringify([...hs.joined, ...hs.left]));
  ok(logs.some((l) => l.includes('declined: end-to-end encrypted')) && logs.some((l) => l.includes('@mallory:hs.test: declined: not on the allowlist')), '…each said in the log');
  await new Promise((r) => setTimeout(r, 1200));
  ok(toDesk.length === 0, 'a room just joined: its history (sent in the next sync) is not relayed');
  ok(hs.urls.every((x) => !x.includes(TOKEN)) && hs.auths.every((x) => x === `Bearer ${TOKEN}`), 'the token in the Authorization header only, never in a URL');
  // 1. A DM: every message; handle mx:<user>, display their name; a reply → m.text in that room, a reply to it.
  const e1 = ev(DM, '@ann:hs.test', { msgtype: 'm.text', body: 'Do you ship to Lisbon?' });
  await until(() => toDesk.length === 1, 10000);
  ok(toDesk[0]?.channel === 'matrix' && toDesk[0].handle === 'mx:@ann:hs.test' && toDesk[0].display === 'Ann' && toDesk[0].text === 'Do you ship to Lisbon?' && toDesk[0].id === e1.event_id,
    'a DM → the desk: handle mx:@ann:hs.test, the name she gave, the text', JSON.stringify(toDesk[0]));
  const s1 = hs.sent.length;
  await net.reply({ chat: DM, re: store.s.in[e1.event_id].mid, text: 'Yes.\n' + 'x'.repeat(20000) });
  ok(hs.sent.length === s1 + 2 && hs.sent[s1].room === DM && hs.sent[s1].content.msgtype === 'm.text' && hs.sent[s1].content['m.relates_to']?.['m.in_reply_to']?.event_id === e1.event_id && !hs.sent[s1 + 1].content['m.relates_to'] && hs.sent.slice(s1).every((x) => x.content.body.length <= 15000),
    'a reply → m.text in the DM, a reply to her message (m.relates_to); a long one split, ≤ 15,000 characters a part');
  // 2. Files both ways: an image in (authenticated media, then the old path), a file out (upload, m.image).
  const e2 = ev(DM, '@ann:hs.test', { msgtype: 'm.image', body: 'label.png', url: media(PNG, 'label.png', 'image/png'), info: { size: PNG.length, mimetype: 'image/png' } });
  await until(() => toDesk.length === 2, 10000);
  ok(toDesk[1]?.files.length === 1 && toDesk[1].files[0].name === 'label.png' && toDesk[1].text === '' && filesOut.at(-1)?.bytes.equals(PNG) && hs.urls.some((x) => x.startsWith('/_matrix/client/v1/media/download/hs.test/')),
    'an image in → downloaded (authenticated media, /_matrix/client/v1), over the file lane, the same bytes', JSON.stringify(toDesk[1]));
  hs.v1 = false;
  ev(DM, '@ann:hs.test', { msgtype: 'm.file', body: 'see this', filename: 'order.pdf', url: media(Buffer.from('%PDF-1.4'), 'order.pdf', 'application/pdf'), info: { size: 8, mimetype: 'application/pdf' } });
  await until(() => toDesk.length === 3, 10000);
  ok(toDesk[2]?.files[0]?.name === 'order.pdf' && toDesk[2].text === 'see this' && filesOut.at(-1)?.bytes.toString() === '%PDF-1.4', 'a file with a caption; a server without authenticated media → the old /_matrix/media/v3 path');
  hs.v1 = true;
  writeFileSync(join(D, 'reply.png'), PNG);
  const s2 = hs.sent.length;
  await net.reply({ chat: DM, re: store.s.in[e2.event_id].mid, text: 'Here is ours.', files: [{ path: join(D, 'reply.png'), name: 'reply.png' }] });
  const img = hs.sent.slice(s2).find((x) => x.content.msgtype === 'm.image');
  ok(img && hs.media.get(img.content.url.split('/').pop())?.bytes.equals(PNG) && img.content.info.mimetype === 'image/png' && img.content.info.size === PNG.length && img.content.body === 'reply.png',
    'a file out → /upload, then m.image with its mxc:// address, size and type', JSON.stringify(img?.content));
  // 3. A room of four: only what mentions the bot or answers it; display "<name> in <room>".
  const d3 = toDesk.length;
  ev(ROOM, '@bob:hs.test', { msgtype: 'm.text', body: 'lunch anyone?' });
  ev(ROOM, '@bob:hs.test', { msgtype: 'm.text', body: 'Shop: what are your hours?', 'm.mentions': { user_ids: [BOT] } });
  await until(() => toDesk.length > d3, 10000);
  await new Promise((r) => setTimeout(r, 800));
  ok(toDesk.length === d3 + 1 && toDesk.at(-1).text === 'Shop: what are your hours?' && toDesk.at(-1).display === 'Bob in Shop room' && toDesk.at(-1).handle === 'mx:@bob:hs.test',
    'a room: a message not for the bot ignored; one mentioning it relayed, "Bob in Shop room"', JSON.stringify(toDesk.slice(d3)));
  const mine = hs.sent.at(-1).event_id;
  ev(ROOM, '@bob:hs.test', { msgtype: 'm.text', body: '> <@shopbot:hs.test> Here is ours.\n\nthanks!', 'm.relates_to': { 'm.in_reply_to': { event_id: mine } } });
  net.mine.push(mine);
  await until(() => toDesk.length > d3 + 1, 10000);
  ok(toDesk.at(-1)?.text === 'thanks!', 'a room: a reply to the bot relayed, its quoted fallback cut');
  // 4. Not relayed: the bot's own, a notice (another bot), an edit; someone not allowed.
  const d4 = toDesk.length;
  ev(DM, '@ann:hs.test', { msgtype: 'm.notice', body: 'I am a bot' });
  ev(DM, '@ann:hs.test', { msgtype: 'm.text', body: '* edited', 'm.new_content': { msgtype: 'm.text', body: 'edited' }, 'm.relates_to': { rel_type: 'm.replace', event_id: e1.event_id } });
  ev(DM, BOT, { msgtype: 'm.text', body: 'my own' });
  ev(ROOM, '@cy:hs.test', { msgtype: 'm.text', body: `${BOT} hi`, 'm.mentions': { user_ids: [BOT] } });
  await new Promise((r) => setTimeout(r, 1500));
  ok(toDesk.length === d4 && logs.some((l) => l.includes('mx:@cy:hs.test is not on the allowlist')), 'not relayed: a notice (bots answer no notices), an edit, the bot\'s own message, someone not on the allowlist');
  // 5. A flood in the DM (brake 5): 5 relayed, one notice to her.
  b.brake.seen.clear();
  const d5 = toDesk.length, s5 = hs.sent.length;
  for (let i = 0; i < 12; i++) ev(DM, '@ann:hs.test', { msgtype: 'm.text', body: `flood ${i}` });
  await until(() => toDesk.length >= d5 + 5, 10000);
  await new Promise((r) => setTimeout(r, 800));
  const brakes = hs.sent.slice(s5).filter((x) => x.content.body === BRAKE_TEXT);
  ok(toDesk.length === d5 + 5 && brakes.length === 1 && brakes[0].content.msgtype === 'm.notice' && brakes[0].room === DM, 'a flood (12 a minute, brake 5) → 5 relayed, one m.notice asking to wait, 7 dropped');
  // 6. Caps: a file whose info says 5 MB → the cap notice, never downloaded; one that says nothing but is → refused after the read.
  b.brake.seen.clear();
  const u0 = hs.urls.length, s6 = hs.sent.length;
  ev(DM, '@ann:hs.test', { msgtype: 'm.file', body: 'catalog.pdf', url: media(Buffer.alloc(10), 'c', 'application/pdf'), info: { size: 5_000_000, mimetype: 'application/pdf' } });
  await until(() => hs.sent.length > s6, 10000);
  ok(hs.sent.at(-1)?.content.body === capText(4 * 1048576) && hs.sent.at(-1).content.msgtype === 'm.notice' && !hs.urls.slice(u0).some((x) => x.includes('/download/')), 'a file over file_max (by its info) → the cap notice, nothing downloaded');
  const s7 = hs.sent.length, d7 = toDesk.length;
  ev(DM, '@ann:hs.test', { msgtype: 'm.file', body: 'quiet.bin', url: media(Buffer.alloc(4 * 1048576 + 10, 1), 'q', 'application/octet-stream') });
  await until(() => hs.sent.length > s7, 10000);
  ok(hs.sent.at(-1)?.content.body === capText(4 * 1048576) && toDesk.length === d7, 'a file with no size given but over file_max → read to the cap, refused');
  // 7. An encrypted room: told once, nothing read.
  hs.joined.add('!dm2:hs.test'); member('!dm2:hs.test', '@dan:hs.test', 'Dan');
  push('!dm2:hs.test', 'timeline', { type: 'm.room.encryption', state_key: '', sender: '@dan:hs.test', content: { algorithm: 'm.megolm.v1.aes-sha2' }, event_id: `$enc${++hs.n}` });
  const d8 = toDesk.length, s8 = hs.sent.length;
  ev('!dm2:hs.test', '@dan:hs.test', { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'AwgA' }, 'm.room.encrypted');
  ev('!dm2:hs.test', '@dan:hs.test', { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'AwgB' }, 'm.room.encrypted');
  await until(() => hs.sent.length > s8, 10000);
  await new Promise((r) => setTimeout(r, 800));
  ok(toDesk.length === d8 && hs.sent.slice(s8).filter((x) => x.content.body === ENCRYPTED_TEXT).length === 1, 'a room turned end-to-end encrypted → told once (m.notice), nothing relayed');
  // 8. A 429 → its retry_after_ms waited, then sent.
  hs.limit429 = 1;
  const s9 = hs.sent.length;
  await net.reply({ chat: DM, text: 'after a rate limit' });
  ok(hs.sent.length === s9 + 1 && hs.sent.at(-1).content.body === 'after a rate limit', 'a 429 M_LIMIT_EXCEEDED → retry_after_ms waited, sent once');
  // 9. The desk out of reach: the batch again, relayed once.
  let downs = 0;
  b.sig = { ...stub, send: async (env) => { if (downs++ === 0) throw new Error('send to the desk: down'); toDesk.push(env); } };
  b.brake.seen.clear();
  const d9 = toDesk.length;
  ev(DM, '@ann:hs.test', { msgtype: 'm.text', body: 'are you there?' });
  await until(() => toDesk.length > d9, 15000);
  ok(toDesk.length === d9 + 1 && toDesk.at(-1).text === 'are you there?' && logs.some((l) => l.includes('down; again in')), 'the desk not reached → the sync batch again after the backoff, relayed once');
  b.sig = stub;
  await conn.stop();
  ok(!logs.join('\n').includes(TOKEN) && (statSync(store.path).mode & 0o777) === 0o600 && typeof JSON.parse(readFileSync(store.path, 'utf8')).since === 'string', 'state 0600 with the sync token; the access token never logged');
}

// ── setup and the config ─────────────────────────────────────────────────────────────────────────
{
  const transcript = [], dir = join(D, 'cfg');
  const answers = ['http://matrix.example.com', HS, 'syt_wrong_token', HS, TOKEN, 'mx:@ann:hs.test', 'y', 'ENROL-K7F3-Q9ZP', 'desk'];
  const runs = [];
  const cfgPath = await setup(MATRIX, { dir, ask: async (q) => { const a = answers.shift(); transcript.push(`${q}${a === TOKEN ? '<token>' : a}`); return a; }, say: (l) => transcript.push(l),
    run: async (cli, args) => { runs.push(args); writeFileSync(args[args.indexOf('--identity') + 1], '{}', { mode: 0o600 }); return { code: 0, out: '', err: '' }; } }).catch((e) => e);
  console.log(`  setup transcript:\n${transcript.map((l) => `    ${l}`).join('\n')}`);
  ok(typeof cfgPath === 'string' && transcript[0] === privacyNote('that Matrix server') && transcript.includes('an https:// address (http only on this machine)') && transcript.some((l) => l.startsWith('not a working token: matrix whoami: 401 M_UNKNOWN_TOKEN')) && transcript.includes(`bot ${BOT}`),
    'setup: the privacy note ("as private as that Matrix server"), https only off this machine, the token checked with whoami (a bad one asked again)', String(cfgPath?.stack ?? cfgPath));
  const c = JSON.parse(readFileSync(cfgPath, 'utf8'));
  ok(c.homeserver === HS && c.user_id === BOT && c.reply_approval === true && JSON.stringify(c.allow) === '["mx:@ann:hs.test"]' && runs[0]?.[2] === 'ENROL-K7F3-Q9ZP'
    && (statSync(cfgPath).mode & 0o777) === 0o600 && (statSync(c.token_file).mode & 0o777) === 0o600 && !readFileSync(cfgPath, 'utf8').includes(TOKEN) && !transcript.join('\n').includes(TOKEN),
    'setup: the config as answered; config and token 0600; the token only in its own file, never on the screen', JSON.stringify(c));
  const l = load(MATRIX, cfgPath);
  ok(l.token === TOKEN && l.homeserver === HS && l.userId === BOT, 'load: the config read back');
  const bad = (o, m) => { const f = join(D, 'bad.json'); writeFileSync(f, JSON.stringify({ ...c, ...o }), { mode: 0o600 }); try { load(MATRIX, f); return false; } catch (e) { return e.message.includes(m); } };
  ok(bad({ homeserver: 'http://matrix.example.com' }, 'homeserver') && bad({ user_id: 'shopbot' }, 'user_id') && bad({ channel: 'email' }, 'channel') && bad({ allow: 'mx:@a:b' }, 'allow'),
    'load: an http homeserver off this machine, a bad user id, another channel, a bad allow → refused, named');
  const wrong = await MATRIX.open({ ...l, userId: '@other:hs.test' }, { log: () => {} }).catch((e) => e);
  ok(wrong instanceof Error && wrong.message.includes("the token is @shopbot:hs.test's"), 'run: a token of another user than the config names → refused');
}

// ── end to end on the relay ─────────────────────────────────────────────────────────────────────
await e2e({
  ok, D, channel: 'matrix', A: MATRIX, runOpts: { syncTimeout: 500 },
  config: (B) => { const tf = join(B, 'matrix.token'); writeFileSync(tf, `${TOKEN}\n`, { mode: 0o600 }); return { homeserver: HS, user_id: BOT, token_file: tf }; },
  async scenario({ br, turns, opGets, approve, R, PNG: png, H, APPROVAL_LABEL, logs: blogs, errs }) {
    const DM3 = '!dm3:hs.test';
    member(DM3, '@hal:hs.test', 'Hal');
    invite(DM3, '@hal:hs.test');
    await until(() => hs.joined.has(DM3) && br.store.s.since, 30000);
    await new Promise((r) => setTimeout(r, 1500));
    // 1. A DM → the desk's turn (marked data, mx:<user>) → the answer as m.text, a reply to it.
    const s1 = hs.sent.length;
    const e1 = ev(DM3, '@hal:hs.test', { msgtype: 'm.text', body: 'Do you ship to Lisbon?' });
    const r1 = await until(() => hs.sent.slice(s1).find((x) => x.room === DM3), 120000);
    const turn1 = turns.find((x) => x.includes('Do you ship to Lisbon?')) ?? '';
    ok(turn1.includes('<untrusted-message>') && turn1.includes('channel: matrix (via bridge:matrix') && turn1.includes('from: mx:@hal:hs.test (Hal: the name it gave itself)') && turn1.includes(H.CHANNEL_PREAMBLE),
      'e2e matrix: a DM → a channel contact\'s turn at the desk: marked data, handle mx:@hal:hs.test, the bridge named', turn1);
    ok(r1?.content.body === 'Hello about "Do you ship to Lisbon?" from the desk' && r1.content.msgtype === 'm.text' && r1.content['m.relates_to']?.['m.in_reply_to']?.event_id === e1.event_id,
      'e2e matrix: the agent\'s answer → m.text in the DM, a reply to the message', JSON.stringify(r1?.content));
    ok(await opGets((m) => m.content === privacyNote('matrix')) !== undefined && await opGets((m) => typeof m.content === 'string' && m.content.startsWith('to mx:@hal:hs.test on matrix: Hello')) !== undefined,
      'e2e matrix: the operator reads the host\'s privacy note once and a line per answer');
    // 2. An image both ways: in over the file lane; the agent attaches one → a card → Allow → /upload + m.image.
    ev(DM3, '@hal:hs.test', { msgtype: 'm.image', body: 'this one', filename: 'label.png', url: media(png, 'label.png', 'image/png'), info: { size: png.length, mimetype: 'image/png' } });
    const card = await opGets((m) => m.label === APPROVAL_LABEL && String(m.content?.tool ?? '').startsWith('send a file to mx:@hal:hs.test'), 150000);
    const turn2 = turns.find((x) => x.includes('this one')) ?? '';
    const saved = /file: label\.png \((\d+) bytes, image\/png\), saved at (\S+)/.exec(turn2);
    ok(saved !== null && readFileSync(saved[2]).equals(png), 'e2e matrix: an image in → over the file lane, saved at the desk, its path in the turn', turn2);
    const s2 = hs.sent.length;
    await approve(card);
    const img = await until(() => hs.sent.slice(s2).find((x) => x.room === DM3 && x.content.msgtype === 'm.image'), 120000);
    ok(img && hs.media.get(img.content.url.split('/').pop())?.bytes.equals(readFileSync(R)) && hs.sent.slice(s2).some((x) => x.content.body === 'Here is ours.'), 'e2e matrix: Allow → the text and the image out (upload, m.image, the same bytes)');
    // 3. reply_approval on: nothing before Allow.
    br.bridge.o.approve = true;
    const s3 = hs.sent.length;
    ev(DM3, '@hal:hs.test', { msgtype: 'm.text', body: 'Can I get a discount?' });
    const card3 = await opGets((m) => m.label === APPROVAL_LABEL && String(m.content?.tool ?? '') === 'reply to mx:@hal:hs.test on matrix', 150000);
    ok(card3 !== undefined && !hs.sent.slice(s3).some((x) => x.room === DM3), 'e2e matrix: reply_approval on → an approval card; nothing sent before Allow');
    await approve(card3);
    ok((await until(() => hs.sent.slice(s3).find((x) => x.room === DM3 && x.content.body?.startsWith('Hello')), 120000)) !== undefined, 'e2e matrix: …Allow → sent');
    br.bridge.o.approve = false;
    // 4. A file over the 4 MiB file_max: the cap notice, no turn.
    const t4 = turns.length, s4 = hs.sent.length;
    ev(DM3, '@hal:hs.test', { msgtype: 'm.file', body: 'catalog.pdf', url: media(Buffer.alloc(10), 'c', 'application/pdf'), info: { size: 5_000_000, mimetype: 'application/pdf' } });
    const cap = await until(() => hs.sent.slice(s4).find((x) => x.room === DM3), 30000);
    await new Promise((r) => setTimeout(r, 3000));
    ok(cap?.content.body === capText(4 * 1048576) && turns.length === t4, 'e2e matrix: a 5 MB file → refused with the cap notice, nothing relayed');
    ok(!blogs.join('\n').includes(TOKEN) && !errs.join('\n').includes(TOKEN), 'e2e matrix: the token never logged');
  },
});
fake.close();
end();
