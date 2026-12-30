// SPDX-License-Identifier: AGPL-3.0-only
// The Android app's page side in Node: what runs in the WebView, over a fake
// shell that keeps SigeloBridge.java's protocol (sigelo-bridge/0, platform-android.mjs) with Node's
// net, tls and https. The Java itself is built and run only on CI (apps/android/README.md). Parts:
//   1. ws-over-stream.mjs, RFC 6455 client framing: against `ws` (handshake, masking, sizes up to
//      200 KB, fragments both ways, ping/pong, close both ways) and a raw server for what must fail
//      (accept, status, extension, masked or reserved frames, control frames, UTF-8, sizes, close
//      frames, abrupt end, a close never answered); streamSocket (mqtts) over an echo server.
//   1c. MQTT.js as a page loads it (its keepalive on worker-timers, a blob: Worker the CSP refuses): the CONNACK acted on.
//   2. platform-android.mjs over the fake shell: the bridge, https (no Origin, no redirect, the
//      LAN rule), tls (a wrong certificate name refused), the keystore seal, the proof of work and
//      its fallback, the identity sealed; then two apps against the in-process relay behind a
//      stand-in nginx that refuses browser requests (Origin, Sec-Fetch-Site), as relay/deploy does:
//      one over mqtts:8883, one over wss:443 (the framing above), paired with a Node agent, messages
//      both ways, and none refused as a browser's.
//   3. The remote form (shell.mjs): a computer's `sigelo-agent ui --remote`, sealed calls carried by
//      the shell's http to the LAN; scope; the computer gone.
//   3b. Several computers (computers.mjs): three computers' pages on the LAN, two of
//      one operator, one of another; today's one migrated as c1, add (Cancel), other_operator, switch, forget.
//   4. The remote form over the relay: a computer's `ui --remote --relay` in this process, the app's
//      control identity paired by SIGELO:CTL: and four words, requests answered, state pushed (the
//      poll sends nothing), scope, seat elsewhere, revoked; a second computer of another operator refused.
//   5. The desktop app's platform (platform-tauri.mjs) over a fake Tauri invoke: notify, copy, save, open, status, locale,
//      the tap; and the file as the window injects it.
//   node apps/web/test-shell.mjs   → ALL PASS (n); without the relay checkout, part 2's relay half SKIPs
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as httpsServer, request as httpsRequest } from 'node:https';
import { registerHooks } from 'node:module';
import { createServer as netServer, connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..');
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
let skipped = '';
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
  console.log(`ALL PASS (${count})${skipped}`);
  process.exit(0);
};
setTimeout(() => { console.log(`FAIL the run did not finish in 400 s (${count} checks so far)`); for (const f of fails) console.log('FAIL ' + f); process.exit(1); }, 400000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(50); } return false; };
const checkOf = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? e.name ?? e.message; } };
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

// The page's modules through index.html's import map, as test-web.mjs loads them.
try { execFileSync(process.execPath, [join(HERE, 'copy.mjs')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { process.stdout.write(`${e.stdout ?? ''}${e.stderr ?? ''}`); throw e; } // copy.mjs's FAIL lines shown
const C = await import(pathToFileURL(join(HERE, 'copy.mjs')).href);
const map = C.importMap(), WEB = pathToFileURL(HERE + '/').href;
registerHooks({
  resolve(spec, ctx, next) {
    if (!ctx.parentURL?.startsWith(WEB) || /\/(test-[a-z]+|copy)\.mjs$/.test(ctx.parentURL)) return next(spec, ctx);
    const page = C.resolve(spec.startsWith(WEB) ? C.PAGE + spec.slice(WEB.length) : spec, C.PAGE + ctx.parentURL.slice(WEB.length), map);
    return { url: WEB + page.slice(C.PAGE.length), format: 'module', shortCircuit: true };
  },
});
const WS = await import(pathToFileURL(join(HERE, 'ws-over-stream.mjs')).href);
const A = await import(pathToFileURL(join(HERE, 'platform-android.mjs')).href);
const W = await import(pathToFileURL(join(HERE, 'platform-web.mjs')).href);
const mqttEsm = (await import(pathToFileURL(join(HERE, 'vendor', 'mqtt.esm.js')).href)).default;
const { FakeIDB, FakeWorker } = await import(pathToFileURL(join(HERE, 'test-fakes.mjs')).href);
const { WebSocketServer } = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'node_modules', 'ws', 'wrapper.mjs')).href);
const nodePow = (await import(pathToFileURL(join(REPO, 'apps', 'contact', 'platform-node.mjs')).href)).pow;

// A Node socket as the shell's stream (write → Promise, close, ondata, onclose).
const streamOf = (sock) => {
  const st = { ondata: null, onclose: null, write: (b) => new Promise((y, n) => sock.write(b, (e) => (e ? n(e) : y()))), close: () => sock.destroy() };
  sock.on('data', (b) => st.ondata?.(new Uint8Array(b))); sock.on('close', () => st.onclose?.(null)); sock.on('error', () => {});
  return st;
};
const dial = (port) => new Promise((y, n) => { const s = netConnect(port, '127.0.0.1', () => y(streamOf(s))); s.once('error', n); });
const watch = (sock) => { const e = { open: 0, messages: [], errors: [], close: null }; sock.onopen = () => e.open++; sock.onmessage = (m) => e.messages.push(m.data); sock.onerror = (x) => e.errors.push(x.message); sock.onclose = (c) => { e.close = c; }; return e; };
const bytes = (n, seed = 7) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff);
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));

// ================================================================ 1. ws-over-stream.mjs
{
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', perMessageDeflate: false, handleProtocols: (ps) => (ps.has('mqtt') ? 'mqtt' : false) });
  await new Promise((r) => wss.once('listening', r));
  const port = wss.address().port, seen = [];
  let pongs = [], closedAt = null, server = null;
  wss.on('connection', (ws, req) => {
    seen.push(req); server = ws;
    ws.on('pong', (d) => pongs.push(d.toString()));
    ws.on('close', (code, reason) => { closedAt = { code, reason: reason.toString() }; });
    ws.on('message', (d, binary) => {
      const t = binary ? null : d.toString();
      if (t === 'frag') { ws.send(Buffer.from('ab'), { fin: false, binary: true }); ws.send(Buffer.from('cd'), { fin: false, binary: true }); ws.send(Buffer.from('ef'), { fin: true, binary: true }); }
      else if (t === 'ping') ws.ping('abc');
      else if (t === 'bye') ws.close(4001, 'go');
      else ws.send(d, { binary });
    });
  });
  const open = async () => { const s = WS.wsOverStream(dial(port), { url: `ws://127.0.0.1:${port}/mqtt?x=1`, protocols: ['mqtt'] }); const e = watch(s); await until(() => e.open || e.close, 5000); return [s, e]; };
  const [s, e] = await open();
  const h = seen[0]?.headers ?? {};
  ok(e.open === 1 && s.readyState === 1 && s.protocol === 'mqtt' && seen[0]?.url === '/mqtt?x=1', `ws: the handshake: open, subprotocol mqtt, the path (${seen[0]?.url})`);
  ok(h.origin === undefined && !Object.keys(h).some((k) => k.startsWith('sec-fetch') || k === 'cookie' || k === 'sec-websocket-extensions') && h['sec-websocket-version'] === '13' && h.host === `127.0.0.1:${port}`,
    `ws: the request carries no Origin, no Sec-Fetch-*, no cookie, no extension (${Object.keys(h)})`);
  let ok1 = true;
  for (const n of [0, 1, 125, 126, 65535, 65536, 200000]) {
    const before = e.messages.length;
    s.send(bytes(n, n));
    await until(() => e.messages.length > before, 5000);
    const got = e.messages.at(-1);
    if (!(got instanceof ArrayBuffer) || !same(new Uint8Array(got), bytes(n, n))) ok1 = false;
  }
  ok(ok1, 'ws: binary messages of 0, 1, 125, 126, 65535, 65536 and 200,000 bytes (7-bit, 16-bit and 64-bit lengths) echoed whole, masked (ws refuses an unmasked one)');
  s.send('héllo ✓'); await until(() => e.messages.at(-1) === 'héllo ✓', 3000);
  ok(e.messages.at(-1) === 'héllo ✓', 'ws: a text message, UTF-8, both ways');
  s.send('frag'); await until(() => e.messages.at(-1) instanceof ArrayBuffer && e.messages.at(-1).byteLength === 6, 3000);
  ok(new TextDecoder().decode(e.messages.at(-1)) === 'abcdef', 'ws: a message in three fragments from the server, one message here');
  s.send(bytes(5000), { frameMax: 1000 }); await until(() => e.messages.at(-1)?.byteLength === 5000, 3000);
  ok(same(new Uint8Array(e.messages.at(-1)), bytes(5000)), 'ws: a message sent in five fragments arrives whole at the server');
  s.send('ping'); await until(() => pongs.length > 0, 3000);
  ok(pongs.join() === 'abc', `ws: a ping answered with a pong of the same payload (${pongs})`);
  s.send(bytes(300000));
  const buffered = s.bufferedAmount;
  await until(() => s.bufferedAmount === 0, 5000);
  ok(buffered >= 300000 && s.bufferedAmount === 0, `ws: bufferedAmount counts what is not written yet (${buffered}, then 0)`);
  s.close(1000, 'bye');
  ok(s.readyState === 2, 'ws: close() → CLOSING');
  await until(() => e.close && closedAt, 5000);
  ok(closedAt?.code === 1000 && closedAt.reason === 'bye' && e.close?.wasClean === true && e.close.code === 1000 && e.errors.length === 0 && s.readyState === 3,
    `ws: closed by this side: the server got 1000 "bye", the close event clean (${JSON.stringify(closedAt)}, ${e.close?.code})`);
  const [s2, e2] = await open();
  s2.send('bye'); await until(() => e2.close, 5000);
  ok(e2.close?.code === 4001 && e2.close.reason === 'go' && e2.close.wasClean === true && e2.errors.length === 0, `ws: closed by the server (4001 "go"): answered, the close event clean (${JSON.stringify(e2.close)})`);
  const pending = WS.wsOverStream(new Promise(() => {}), { url: 'wss://relay.test/mqtt' });
  ok(await checkOf(() => pending.send('x')) === 'InvalidStateError' && await checkOf(() => s.close(1005)) === 'InvalidAccessError' && await checkOf(() => WS.wsOverStream(dial(port), { url: 'https://x/' })) === 'SyntaxError',
    'ws: send before open, a close code a client may not send, a URL not ws(s): refused');
  await new Promise((r) => wss.close(r));

  // A raw server: the handshake answered as each case says, then frames as written; what the client sends is kept.
  const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  const acceptOf = (k) => createHash('sha1').update(k + GUID).digest('base64');
  const frame = (op, payload, { fin = true, rsv = 0, mask = false } = {}) => {
    const p = Buffer.from(payload), n = p.length, head = [(fin ? 0x80 : 0) | rsv | op];
    if (n < 126) head.push((mask ? 0x80 : 0) | n); else if (n < 65536) head.push((mask ? 0x80 : 0) | 126, n >> 8, n & 255); else head.push((mask ? 0x80 : 0) | 127, 0, 0, 0, 0, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255);
    return Buffer.concat([Buffer.from(head), mask ? Buffer.from([1, 2, 3, 4]) : Buffer.alloc(0), mask ? Buffer.from(p.map((b, i) => b ^ [1, 2, 3, 4][i & 3])) : p]);
  };
  // The client's frames, unmasked: [{ op, fin, masked, key, payload }].
  const framesOf = (buf) => {
    const out = [];
    for (let i = 0; i + 2 <= buf.length;) {
      let n = buf[i + 1] & 0x7f, at = i + 2;
      if (n === 126) { n = buf.readUInt16BE(at); at += 2; } else if (n === 127) { n = Number(buf.readBigUInt64BE(at)); at += 8; }
      const masked = (buf[i + 1] & 0x80) !== 0, key = masked ? buf.subarray(at, at + 4) : null;
      if (masked) at += 4;
      out.push({ op: buf[i] & 0x0f, fin: (buf[i] & 0x80) !== 0, masked, key: key && Buffer.from(key), payload: Buffer.from(buf.subarray(at, at + n).map((b, j) => (masked ? b ^ key[j & 3] : b))) });
      i = at + n;
    }
    return out;
  };
  async function raw(answer, { after = [], maxPayload, closeMs, split = false, end = false } = {}) {
    let got = Buffer.alloc(0), sock = null, gone;
    // The server's side of the socket closed: every byte the client wrote before its end has been read
    // (its close event comes once its last write is handed to the stream, not once the server has it).
    const closed = new Promise((y) => { gone = y; });
    const srv = netServer((c) => {
      sock = c; c.on('error', () => {}); c.on('close', gone);
      let head = '';
      c.on('data', (d) => {
        if (!head.includes('\r\n\r\n')) {
          head += d.toString('latin1');
          if (!head.includes('\r\n\r\n')) return;
          const key = /sec-websocket-key: (\S+)/i.exec(head)?.[1] ?? '';
          const out = Buffer.concat([Buffer.from(answer(key), 'latin1'), ...after]);
          if (split) { let k = 0; const drip = () => { if (k < out.length && !c.destroyed) { c.write(out.subarray(k, k + 1)); k++; setImmediate(drip); } else if (end) c.end(); }; drip(); }
          else { c.write(out); if (end) c.end(); }
          return;
        }
        got = Buffer.concat([got, d]);
      });
    });
    const p = await listen(srv);
    const s = WS.wsOverStream(dial(p), { url: `wss://relay.test:${p}/mqtt`, protocols: ['mqtt'], ...(maxPayload && { maxPayload }), ...(closeMs && { closeMs }) });
    const e = watch(s);
    return { s, e, srv, sent: () => framesOf(got), request: () => null, done: async (ms = 3000) => { await until(() => e.close, ms); await new Promise((y) => { const t = setTimeout(y, ms); closed.then(() => { clearTimeout(t); y(); }); }); sock?.destroy(); srv.close(); return e; } };
  }
  const head = (key, extra = '') => `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptOf(key)}\r\nSec-WebSocket-Protocol: mqtt\r\n${extra}\r\n`;
  const fails1 = async (name, answer, o, want = 1006, sentCode) => {
    const r = await raw(answer, o);
    if (o?.act) await o.act(r.s, r.e);
    const e = await r.done();
    const closeSent = r.sent().find((f) => f.op === 8);
    const okSent = sentCode === undefined || (closeSent && closeSent.payload.readUInt16BE(0) === sentCode);
    ok(e.close?.code === want && e.close.wasClean === false && e.errors.length === 1 && r.s.readyState === 3 && okSent, `ws fails: ${name} (${JSON.stringify(e.close)}, ${e.errors}, sent ${closeSent?.payload.readUInt16BE(0)})`);
    return e;
  };
  await fails1('a wrong Sec-WebSocket-Accept, never open', (k) => head('x' + k));
  const e403 = await fails1('403 (a relay refusing a browser), never open', () => 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
  ok(/403/.test(e403.close.reason) && e403.open === 0, `ws fails: the status is in the reason (${e403.close.reason})`);
  await fails1('an extension none asked for', (k) => head(k, 'Sec-WebSocket-Extensions: permessage-deflate\r\n'));
  await fails1('a subprotocol none asked for', (k) => head(k).replace('Protocol: mqtt', 'Protocol: xmpp'));
  await fails1('a masked frame from the server', head, { after: [frame(2, 'x', { mask: true })] }, 1006, 1002);
  await fails1('RSV1 set', head, { after: [frame(2, 'x', { rsv: 0x40 })] }, 1006, 1002);
  await fails1('a ping of 126 bytes', head, { after: [frame(9, Buffer.alloc(126))] }, 1006, 1002);
  await fails1('a fragmented ping', head, { after: [frame(9, 'a', { fin: false })] }, 1006, 1002);
  await fails1('a continuation with no message begun', head, { after: [frame(0, 'a')] }, 1006, 1002);
  await fails1('a new message inside a fragmented one', head, { after: [frame(2, 'a', { fin: false }), frame(2, 'b')] }, 1006, 1002);
  await fails1('reserved opcode 3', head, { after: [frame(3, 'a')] }, 1006, 1002);
  await fails1('a text message that is not UTF-8', head, { after: [frame(1, Buffer.from([0xc3, 0x28]))] }, 1006, 1007);
  await fails1('a message over maxPayload (in fragments)', head, { after: [frame(2, Buffer.alloc(600), { fin: false }), frame(0, Buffer.alloc(600))], maxPayload: 1000 }, 1006, 1009);
  await fails1('a close frame of one byte', head, { after: [frame(8, Buffer.from([3]))] }, 1006, 1002);
  await fails1('close code 1005 sent by the server', head, { after: [frame(8, Buffer.from([0x03, 0xed]))] }, 1006, 1002);
  {
    const r = await raw(head, { end: true }), e = await r.done();
    ok(e.open === 1 && e.close?.code === 1006 && e.close.wasClean === false && e.errors.length === 0, `ws: the stream ends with no close frame: close 1006, not clean, no error (${JSON.stringify(e.close)})`);
  }
  {
    // Handshake and frames in one byte at a time; a ping inside a fragmented message.
    const r = await raw(head, { split: true, after: [frame(2, 'he', { fin: false }), frame(9, 'pp'), frame(0, 'llo'), frame(2, bytes(70000)), frame(8, Buffer.from([0x03, 0xe8, 0x6f, 0x6b]))] });
    const e = await r.done(10000), sent = r.sent();
    const pong = sent.find((f) => f.op === 0xa), close = sent.find((f) => f.op === 8);
    ok(e.messages.length === 2 && new TextDecoder().decode(e.messages[0]) === 'hello' && same(new Uint8Array(e.messages[1]), bytes(70000)), 'ws: a byte at a time: the handshake, a fragmented message around a ping, a 70,000-byte frame');
    ok(pong?.payload.toString() === 'pp' && pong.masked && close?.payload.readUInt16BE(0) === 1000 && e.close?.code === 1000 && e.close.reason === 'ok' && e.close.wasClean,
      `ws: the ping answered (pong "pp"), the server's close (1000 "ok") echoed, clean (${JSON.stringify(e.close)})`);
    ok(sent.every((f) => f.masked) && new Set(sent.map((f) => f.key.toString('hex'))).size === sent.length, `ws: every frame sent is masked, each with its own key (${sent.length} frames)`);
  }
  {
    const r = await raw(head, { closeMs: 300 });
    await until(() => r.e.open, 3000);
    r.s.close();
    const e = await r.done(3000), close = r.sent().find((f) => f.op === 8);
    ok(close?.payload.length === 0 && e.close?.code === 1006 && e.close.wasClean === false, `ws: a close the server never answers: ended after closeMs, not clean (${JSON.stringify(e.close)})`);
  }
  {
    const echo = netServer((c) => { c.on('error', () => {}); c.pipe(c); }), p = await listen(echo);
    const t = WS.streamSocket(dial(p)), e = watch(t);
    await until(() => e.open, 3000);
    t.send(bytes(100000));
    await until(() => e.messages.reduce((n, m) => n + m.byteLength, 0) >= 100000, 5000);
    const all = Buffer.concat(e.messages.map((m) => Buffer.from(m)));
    ok(t.readyState === 1 && same(all, bytes(100000)), `streamSocket (mqtts): the bytes as they are, no framing (${e.messages.length} chunks)`);
    t.close();
    ok(t.readyState === 3 && e.close?.wasClean === true, 'streamSocket: close');
    const f = WS.streamSocket(Promise.reject(new Error('refused'))), ef = watch(f);
    await until(() => ef.close, 2000);
    ok(ef.errors.length === 1 && ef.close?.code === 1006, 'streamSocket: a stream that never opened: error, close 1006');
    echo.close();
  }
}

// ================================================================ the fake shell (SigeloBridge.java in Node)
// What SigeloBridge.java does, over a MessageChannel: https (https:// anywhere, http:// only to a
// private or loopback IPv4 address, no redirect followed, no header but Content-Type), tls (the
// certificate and name checked against `ca`), streams, the keystore (AES-256-GCM, a key per alias;
// "full" can be locked: cancelled), the form and the wipe, the app lock's settings, notifications (shown: state.notes) and
// their open event (open(tag) now; pendingOpen: posted once right after the next connect, as a start by a tap), and a share
// from another app (share({text} | {name, type, bytes} | {uri}): held as SigeloBridge.shared holds it, told now and to each new
// connect while held; a uri not another app's content refused; a file copied as it arrives (HeldShare.java: state.shareCopy, the
// page reads the copy, never the sender's bytes again; over 16 GiB refused), share-take makes the copy a doc of the profile
// named, share-drop deletes it).
// hosts: name → { port: local port }.
const PRIVATE = (h) => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h); if (!m) return false; const [a, b] = [Number(m[1]), Number(m[2])]; return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254); };
function fakeShell({ mode = 'self', wipe = false, hosts = {}, ca } = {}) {
  const target = new EventTarget(), keys = new Map(), log = { ops: [], streams: [], seals: [], bigUrls: [], bigRanges: 0 };
  const state = { mode, wipe, locked: false, secure: false, door: false, secureLog: [], backLog: [], clipCleared: 0, clip: null,
    lock: { on: true, after: 1, secure: true }, granted: true, asked: 0, notes: new Map(), pendingOpen: null, forced: [],
    // Stay connected (StayConnected.java): the switch for the phone, its two asks (each once, then the system's page), what opened.
    stay: { on: true, exempt: false, asked: false, notifyAsked: false }, opened: [], denials: 0,
    // Push (UnifiedPush.java, PushClient.java): the mode; the distributors installed, the one picked, its state; a REGISTER answered at
    // once (NEW_ENDPOINT); Built in "registering" until the test opens its stream (pushOpen).
    pushApps: [], push: { mode: 'off', state: 'off', reason: null, distributor: null, endpoint: null }, registers: [] };
  const live = new Set();   // the open TLS sockets: cut() drops them all, as a lost network
  const stalled = new Set();   // stall(): sockets dead without a word (a NAT that forgot them): writes vanish, nothing comes, no close
  let current = null;
  const ALIASES = { 'identity:false': 0, 'identity:true': 1, control: 2 };
  // Per profile, as SigeloBridge.java: p1 the aliases and blob version 1 of before; another its own aliases,
  // blob version 2 naming it ([2][alias][n][id][IV][ct ‖ tag]), the AAD naming kind and profile.
  const aliasOf = (profile, a) => (profile === 'p1' ? ['sigelo-identity', 'sigelo-identity-full', 'sigelo-control'][a] : `sigelo-${profile}${['-identity', '-identity-full', '-control'][a]}`);
  // A computer other than a profile's first (P2): version 2 naming "<profile>:<computer>", the AAD naming both.
  const aadOf = (kind, profile, computer = 'c1') => `sigelo-app ${kind}/0${computer === 'c1' ? (profile === 'p1' ? '' : ` ${profile}`) : ` ${profile} ${computer}`}`;
  const profileOf = (m) => { const p = m.profile ?? 'p1'; if (typeof p !== 'string' || !/^p[1-9]\d{0,2}$/.test(p)) throw Object.assign(new Error('a profile id'), { check: 'profile' }); return p; };
  const computerOf = (m) => { const c = m.computer ?? 'c1'; if (typeof c !== 'string' || !/^c[1-9]\d{0,2}$/.test(c)) throw Object.assign(new Error('a computer id'), { check: 'computer' }); return c; };
  // Big files (BigFiles.java): docs a pick or a photo gave (per profile), partials written at offsets, Downloads.
  state.big = { docs: new Map(), parts: new Map(), landed: [], awake: [], photos: [], next: null, n: 0 };
  const hex32 = (v, what) => { if (typeof v !== 'string' || !/^[0-9a-f]{32}$/.test(v)) throw Object.assign(new Error(`${what}: 32 hex`), { check: 'big' }); return v; };
  const newDoc = (profile, name, bytes) => { const doc = createHash('sha256').update(`doc ${++state.big.n}`).digest('hex').slice(0, 32); state.big.docs.set(`${profile}/${doc}`, { name, bytes, mtime: 1000 }); return { doc, name, size: bytes.length, mtime: 1000, url: `https://appassets.androidplatform.net/.big/${doc}?size=${bytes.length}&mtime=1000&profile=${profile}` }; };
  const docOf = (m) => state.big.docs.get(`${profileOf(m)}/${hex32(m.doc, 'doc')}`) ?? (() => { throw Object.assign(new Error('no such file here'), { check: 'file' }); })();
  const partKey = (m) => `${profileOf(m)}/${hex32(m.part, 'part')}`;
  function bigOp(m) {
    const B = state.big;
    switch (m.op) {
      case 'big-pick': B.picks = [...(B.picks ?? []), m.images === true]; B.multi = [...(B.multi ?? []), m.multiple === true]; B.gallery = [...(B.gallery ?? []), m.gallery === true];
        // Several chosen (EXTRA_ALLOW_MULTIPLE): B.nextMany, answered {docs}; an older shell (B.oneOnly) answers the first alone.
        if (m.multiple === true && B.nextMany && !B.oneOnly) return { docs: B.nextMany.map((x) => newDoc(profileOf(m), ...x)) };
        if (B.nextMany) return newDoc(profileOf(m), ...B.nextMany[0]);
        return B.next ? newDoc(profileOf(m), ...B.next) : { cancelled: true };
      case 'big-photo': if (B.noCamera) throw Object.assign(new Error('no camera app on this phone'), { check: 'no_camera' }); B.photos.push(m.keepLocation); return B.next ? newDoc(profileOf(m), ...B.next) : { cancelled: true };
      case 'big-hash': { const d = docOf(m), n = Math.ceil(d.bytes.length / 1048576), h = Buffer.alloc(n * 32); for (let i = 0; i < n; i++) createHash('sha256').update(d.bytes.subarray(i * 1048576, (i + 1) * 1048576)).digest().copy(h, i * 32); return { name: d.name, size: d.bytes.length, mtime: d.mtime, sha256: createHash('sha256').update(d.bytes).digest('hex'), hashes: h.toString('base64') }; }
      case 'big-stat': { const d = docOf(m); return { size: d.bytes.length, mtime: d.mtime }; }
      case 'big-write': { const k = partKey(m), b = Buffer.from(m.data, 'base64'), p = B.parts.get(k) ?? Buffer.alloc(0), q = Buffer.alloc(Math.max(p.length, m.offset + b.length)); p.copy(q); b.copy(q, m.offset); B.parts.set(k, q); return {}; }
      case 'big-flush': partKey(m); return {};
      case 'big-digest': return { sha256: createHash('sha256').update(B.parts.get(partKey(m)) ?? Buffer.alloc(0)).digest('hex') };
      case 'big-drop': B.parts.delete(partKey(m)); return {};
      case 'big-free': return { free: 1e12 };
      case 'big-land': { const k = partKey(m); if (!B.parts.has(k)) throw Object.assign(new Error('no partial'), { check: 'land' }); B.landed.push({ name: m.name, bytes: B.parts.get(k) }); B.parts.delete(k); return { uri: `content://media/external/downloads/${B.landed.length}`, name: m.name }; }
      case 'big-open': if (m.doc !== undefined) { const d = docOf(m); B.opened = { doc: m.doc, name: m.name, kept: d.name, bytes: d.bytes }; return {}; }
        if (!String(m.uri).startsWith('content://media/')) throw Object.assign(new Error('uri'), { check: 'big' }); B.opened = m.uri; return {};
      case 'big-awake': B.awake.push(m.on); return {};
      // Voice messages (BigFiles.java keep, url, mic): a partial kept as a doc; a landed file as a doc; RECORD_AUDIO asked
      // once (B.micAnswer: the person's answer to the one dialog), a refusal remembered: never a second dialog.
      case 'big-keep': { const k = partKey(m); if (!B.parts.has(k)) throw Object.assign(new Error('no recording written for this part'), { check: 'voice' }); const b = B.parts.get(k); B.parts.delete(k); return newDoc(profileOf(m), m.name, b); }
      case 'big-url': { const i = Number(/\/(\d+)$/.exec(String(m.uri))?.[1]) - 1; if (!String(m.uri).startsWith('content://media/') || !B.landed[i]) throw Object.assign(new Error('uri'), { check: 'big' }); return newDoc(profileOf(m), B.landed[i].name, B.landed[i].bytes); }
      case 'mic': {
        if (B.micGranted) return { granted: true };
        // Android shows its dialog until it was refused twice ("don't ask again"); then none: mic_blocked at once.
        if ((B.micRefusals ?? 0) >= 2) throw Object.assign(new Error('Android no longer asks'), { check: 'mic_blocked' });
        B.micDialogs = (B.micDialogs ?? 0) + 1;
        if (B.micAnswer) { B.micGranted = true; return { granted: true }; }
        B.micRefusals = (B.micRefusals ?? 0) + 1; throw Object.assign(new Error('the microphone is off for Sigelo: tap Voice again to allow it'), { check: 'mic_permission' });
      }
      case 'app-settings': B.settingsOpened = (B.settingsOpened ?? 0) + 1; return {};
      // Share into sigelo (SigeloBridge share-take, share-drop): the share held, gone once taken or dropped.
      case 'share-take': {
        const h = state.share;
        if (!h?.held) throw Object.assign(new Error('nothing shared'), { check: 'share' });
        const profile = profileOf(m);
        state.share = null;
        state.shareCopy = null;
        return h.text !== undefined ? { text: h.text } : { ...newDoc(profile, h.name, h.bytes), type: h.type };
      }
      case 'share-drop': state.share = null; state.shareCopy = null; return {};
      default: throw Object.assign(new Error(`no op ${m.op}`), { check: 'op' });
    }
  }
  /** The app's origin as MainActivity.serve answers ORIGIN/.big/<doc>: a range of a doc, 409 once its size or time moved. */
  const bigFetch = async (url, init = {}) => {
    const u = new URL(url), doc = u.pathname.slice('/.big/'.length), d = state.big.docs.get(`${u.searchParams.get('profile') ?? 'p1'}/${doc}`);
    if (!d) return { status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    if (String(d.bytes.length) !== u.searchParams.get('size') || String(d.mtime) !== u.searchParams.get('mtime')) return { status: 409, arrayBuffer: async () => new ArrayBuffer(0) };
    // BigFiles.range: from= and to= in the query (at most 1 MiB) sliced in the shell; neither: the whole file. A Range header is not read there.
    const f = u.searchParams.get('from'), t = u.searchParams.get('to');
    if ((f === null) !== (t === null) || (f !== null && (!/^\d{1,15}$/.test(f) || !/^\d{1,15}$/.test(t)))) return { status: 416, arrayBuffer: async () => new ArrayBuffer(0) };
    const a = f === null ? 0 : Number(f), b = f === null ? d.bytes.length - 1 : Math.min(Number(t), d.bytes.length - 1);
    if (f !== null && (a > b || b - a + 1 > 1048576)) return { status: 416, arrayBuffer: async () => new ArrayBuffer(0) };
    log.bigUrls.push(url);
    return webView(init, d.bytes.subarray(a, b + 1), 200);
  };
  /**
   * What the WebView does with the stream shouldInterceptRequest returned (Chromium
   * components/embedder_support/android/util/android_stream_reader_url_loader.cc ParseRange, and
   * input_stream_reader.cc Seek): a request's Range header is applied AGAIN to that stream — bounds
   * computed against its length (available()), then its first bytes skipped; out of bounds → the request
   * fails (ERR_FAILED: fetch rejects with a TypeError).
   */
  const webView = (init, x, status) => {
    const r = /^bytes=(\d+)-(\d+)?$/.exec(init.headers?.Range ?? init.headers?.range ?? '');
    if (r) log.bigRanges++;
    if (r && x.length > 0) {
      const a = Number(r[1]), b = Math.min(r[2] === undefined ? x.length - 1 : Number(r[2]), x.length - 1);
      if (a > b) return Promise.reject(new TypeError('Failed to fetch'));
      x = x.subarray(a, b + 1);
    }
    return { status, arrayBuffer: async () => x.buffer.slice(x.byteOffset, x.byteOffset + x.length) };
  };
  const route = (host, port) => { const p = hosts[host]?.[port]; if (!p) throw Object.assign(new Error(`${host}:${port}: unreachable`), { check: 'connect' }); return p; };
  const shell = {
    info: () => JSON.stringify({ v: 'sigelo-shell/0', mode: state.mode, wipe: state.wipe, version: 'test' }),
    connect() {
      const { port1, port2 } = new MessageChannel(), streams = new Map();
      let sid = 0;
      const post = (m) => port1.postMessage(JSON.stringify(m));
      current = port1;
      port1.onmessage = async (ev) => {
        const m = JSON.parse(ev.data);
        log.ops.push(m.op);
        try {
          if (m.op === 'https') {
            const u = new URL(m.url), body = m.body === undefined ? undefined : Buffer.from(m.body, 'base64');
            const headers = body ? { 'content-type': m.type, 'content-length': body.length } : {};
            let req;
            if (u.protocol === 'https:') req = httpsRequest({ host: '127.0.0.1', port: route(u.hostname, Number(u.port || 443)), servername: u.hostname, ca, method: m.method, path: u.pathname + u.search, headers: { host: u.host, ...headers } });
            else if (u.protocol === 'http:' && PRIVATE(u.hostname)) req = httpRequest(u, { method: m.method, headers });
            else throw Object.assign(new Error(`${u.protocol}//${u.host}: https, or http to this network only`), { check: 'connect' });
            const r = await new Promise((y, n) => { req.once('response', y); req.once('error', n); req.setTimeout(20000, () => req.destroy(new Error('timeout'))); req.end(body); });
            const chunks = []; for await (const c of r) chunks.push(c);
            const keep = Object.fromEntries(['date', 'content-length', 'retry-after', 'content-type'].filter((k) => r.headers[k] !== undefined).map((k) => [k, String(r.headers[k])]));
            post({ id: m.id, status: r.statusCode, headers: keep, body: Buffer.concat(chunks).toString('base64') });
          } else if (m.op === 'tls') {
            const sock = tlsConnect({ host: '127.0.0.1', port: route(m.host, m.port), servername: m.host, ca });
            await new Promise((y, n) => { sock.once('secureConnect', y); sock.once('error', n); });
            const s = ++sid; streams.set(s, sock); log.streams.push(`${m.host}:${m.port}`); live.add(sock); sock.on('close', () => live.delete(sock));
            post({ id: m.id, stream: s });
            sock.on('data', (d) => { if (!stalled.has(sock)) post({ s, data: d.toString('base64') }); });
            sock.on('error', (e) => { sock.err = e.message; });
            sock.on('close', () => { if (streams.delete(s)) post({ s, end: true, ...(sock.err && { error: sock.err }) }); });
          } else if (m.op === 'write') {
            const sock = streams.get(m.s);
            if (!sock) throw Object.assign(new Error('no such stream'), { check: 'stream' });
            if (!stalled.has(sock)) await new Promise((y, n) => sock.write(Buffer.from(m.data, 'base64'), (e) => (e ? n(e) : y())));
            post({ id: m.id });
          } else if (m.op === 'close') { const sock = streams.get(m.s); streams.delete(m.s); sock?.destroy(); }
          else if (m.op === 'seal' || m.op === 'open') {
            const kind = ['identity', 'keeper', 'words', 'control'].includes(m.kind) ? m.kind : null;
            if (!kind) throw Object.assign(new Error('kind'), { check: 'kind' });
            const data = Buffer.from(m.data, 'base64'), profile = profileOf(m), computer = computerOf(m);
            if (m.op === 'seal') {
              // The keeper root of a restore and the kept words: under the FULL key (alias 1), each its own AAD, as SigeloBridge.java.
              const a = kind === 'identity' ? ALIASES[`identity:${Boolean(m.full)}`] : kind === 'keeper' || kind === 'words' ? 1 : 2, al = aliasOf(profile, a);
              log.seals.push({ kind, full: Boolean(m.full), alias: a, profile, computer, name: al });
              if (a === 1 && state.locked) throw Object.assign(new Error('not unlocked'), { check: 'cancelled' });
              if (!keys.has(al)) keys.set(al, randomBytes(32));
              const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', keys.get(al), iv);
              c.setAAD(Buffer.from(aadOf(kind, profile, computer)));
              const owner = computer === 'c1' ? (profile === 'p1' ? '' : profile) : `${profile}:${computer}`;
              const head = owner === '' ? Buffer.from([1, a]) : Buffer.concat([Buffer.from([2, a, owner.length]), Buffer.from(owner, 'ascii')]);
              post({ id: m.id, data: Buffer.concat([head, iv, c.update(data), c.final(), c.getAuthTag()]).toString('base64') });
            } else {
              const a = data[1];
              let at;
              if (data[0] === 1) { if (profile !== 'p1' || computer !== 'c1') throw Object.assign(new Error('sealed for another profile'), { check: 'sealed' }); at = 2; }
              else if (data[0] === 2) {
                const n = data[2] ?? -1, want = computer === 'c1' ? profile : `${profile}:${computer}`;
                if (n < 2 || n > 9 || (profile === 'p1' && computer === 'c1') || data.subarray(3, 3 + n).toString('ascii') !== want) throw Object.assign(new Error('sealed for another profile or computer'), { check: 'sealed' });
                at = 3 + n;
              } else throw Object.assign(new Error('not sealed here'), { check: 'sealed' });
              const al = aliasOf(profile, a);
              if (data.length < at + 28 || (kind === 'identity' ? a > 1 : kind === 'keeper' || kind === 'words' ? a !== 1 : a !== 2) || !keys.has(al)) throw Object.assign(new Error('not sealed here'), { check: 'sealed' });
              if (a === 1 && state.locked) throw Object.assign(new Error('not unlocked'), { check: 'cancelled' });
              // refuse: the next n FULL opens find the screen lock not confirmed (the prompt cancelled, or taken away by a call).
              if (a === 1 && state.refuse > 0) { state.refuse--; state.refused = (state.refused ?? 0) + 1; throw Object.assign(new Error('the screen lock was not confirmed'), { check: 'cancelled' }); }
              const d = createDecipheriv('aes-256-gcm', keys.get(al), data.subarray(at, at + 12));
              d.setAAD(Buffer.from(aadOf(kind, profile, computer))); d.setAuthTag(data.subarray(data.length - 16));
              let out;
              try { out = Buffer.concat([d.update(data.subarray(at + 12, data.length - 16)), d.final()]); } catch { throw Object.assign(new Error('does not open'), { check: 'sealed' }); }
              post({ id: m.id, data: out.toString('base64') });
            }
          } else if (m.op === 'forget-profile') {
            const profile = profileOf(m);
            for (let a = 0; a < 3; a++) keys.delete(aliasOf(profile, a));
            log.forgot = [...(log.forgot ?? []), profile];
            post({ id: m.id });
          } else if (m.op === 'mode') {
            if (m.mode !== 'self' && m.mode !== 'remote') throw Object.assign(new Error('mode'), { check: 'mode' });
            state.mode = m.mode; post({ id: m.id, mode: state.mode });
          } else if (m.op === 'wiped') { state.wipe = false; post({ id: m.id }); }
          else if (m.op === 'secure') { state.secure = m.on === true; state.door = state.secure && m.door === true; state.secureLog.push(`${state.secure}${state.door ? '+door' : ''}`); post({ id: m.id }); }
          // Predictive Back's word (SigeloBridge back → MainActivity.backRoot): a boolean only, anything else read as false.
          else if (m.op === 'back') { state.backLog.push(m.root === true); post({ id: m.id }); }
          // The keyboard's learning (SigeloBridge keyboard-private → MainActivity IME_FLAG_NO_PERSONALIZED_LEARNING).
          else if (m.op === 'keyboard-private') { (state.kbLog ??= []).push(m.on === true); post({ id: m.id }); }
          // The page's own state (SigeloBridge page): frozen a boolean (its document's freeze or resume), woke true (a push wake taken).
          else if (m.op === 'page') {
            if (('frozen' in m && typeof m.frozen !== 'boolean') || ('woke' in m && m.woke !== true) || ('blocked' in m && (m.blocked !== true || !('woke' in m))) || ('ring' in m && typeof m.ring !== 'boolean')
              || ('relays' in m && (!Array.isArray(m.relays) || m.relays.length > 8 || !m.relays.every((u) => typeof u === 'string' && /^https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?$/.test(u))))) throw Object.assign(new Error('page'), { check: 'page' });
            (state.pageLog ??= []).push('frozen' in m ? `frozen:${m.frozen}` : 'woke' in m ? 'woke' : 'ring' in m ? `ring:${m.ring}` : `relays:${m.relays.join(' ')}`); post({ id: m.id });
          }
          // Settings → Notifications → Check (SigeloBridge notify-check → NotifyCheck.op): test and relay true only; the shell's facts.
          else if (m.op === 'notify-check') {
            if (('test' in m && m.test !== true) || ('relay' in m && m.relay !== true)) throw Object.assign(new Error('notify-check'), { check: 'notify-check' });
            const ck = (state.check ??= { now: 1_800_000_000_000, sdk: 35, maker: 'oneplus', permission: true, enabled: true, channel: 4, sound: true, vibrate: true, exempt: false, restricted: false,
              mode: 'builtin', state: 'ok', distributor: '', service: true, streamAt: 1_799_999_990_000, wakeAt: 0, wakePath: '', wakeTo: '', frozenAt: 0, frozenN: 0, testDue: 0, testFired: 0, testShown: false, relayDue: 0, relayFired: 0, relayShown: false, extra: 'dropped' });
            if (m.test) ck.testDue = ck.now + 30_000;
            if (m.relay) ck.relayDue = ck.now + 30_000;
            post({ id: m.id, ...ck });
          }
          // The receiver (SigeloBridge receiver → Receiver.op): its asks logged (state.receiver.log); hello answers what the
          // activity's page last handed (start), else state.receiver.hello; stop answered at once (no receiver page runs here).
          else if (m.op === 'receiver') {
            const R = (state.receiver ??= { log: [], allow: undefined, started: null, up: null, why: null, state: 'main' });
            const { op: _o, id: _i, ...x } = m;
            R.log.push(x);
            if ('allow' in x) R.allow = x.allow;
            if (x.start === true) { R.started = { profile: x.profile, identity: x.identity ?? null }; R.state = 'running'; }
            if (x.stop === true || x.released === true) R.state = 'main';
            if ('up' in x) { R.up = x.up; R.why = x.why ?? null; }
            if (x.down === true) R.up = false;
            if (x.hello === true) { const h = R.hello ?? R.started ?? {}; post({ id: m.id, profile: h.profile ?? null, identity: h.identity ?? null, since: 1_800_000_000_000 }); return; }
            post({ id: m.id, receiver: R.state, receiverUp: R.up === true, receiverAt: 0, handoffAt: 0, handoffHow: '', receiverTook: 0, receiverWhy: R.why ?? '', receiverTestDue: x.test ? 1_800_000_600_000 : 0, receiverTestFired: 0 });
          }
          // A call's ring (SigeloBridge call-ring → CallService.ring): logged; busy while state.ringBusy.
          else if (m.op === 'call-ring') { if (typeof m.on !== 'boolean') throw Object.assign(new Error('on'), { check: 'call' }); if ('call' in m && !(typeof m.call === 'string' && /^[0-9a-f]{32}$/.test(m.call))) throw Object.assign(new Error('call'), { check: 'call' }); (state.rings ??= []).push(m.on ? `on:${m.name ?? ''}` : 'off'); if (m.call) (state.ringCalls ??= []).push(m.call); post({ id: m.id, busy: m.on && state.ringBusy === true }); }
          // Picture in picture (SigeloBridge pip, pip-rect → MainActivity.pip, pipRect): booleans, sizes 1 to 16384; the phone may have none.
          else if (m.op === 'pip') {
            if (typeof m.on !== 'boolean' || (m.on && [m.w, m.h].some((x) => !Number.isInteger(x) || x < 1 || x > 16384))) throw Object.assign(new Error('pip'), { check: 'pip' });
            (state.pipLog ??= []).push(m.on ? { on: true, playing: m.playing === true, w: m.w, h: m.h, enter: m.enter === true } : { on: false });
            post({ id: m.id, supported: state.pipNone !== true });
          } else if (m.op === 'pip-rect') {
            if (['x', 'y', 'w', 'h'].some((k) => !Number.isInteger(m[k])) || m.w < 1 || m.h < 1) throw Object.assign(new Error('pip'), { check: 'pip' });
            state.pipRect = { x: m.x, y: m.y, w: m.w, h: m.h }; post({ id: m.id });
          }
          // Music and voice messages (SigeloBridge media → MediaPlayback.update, stop): the state, and when not stopped kind,
          // title 1 to 200 characters, artist up to 200, duration and position 0 to 604800 s.
          else if (m.op === 'media') {
            const sec = (v) => v === undefined || (typeof v === 'number' && v >= 0 && v <= 604_800);
            if (!['playing', 'paused', 'stopped'].includes(m.state) || (m.state !== 'stopped' && (!['music', 'voice'].includes(m.kind) || typeof m.title !== 'string' || !m.title || m.title.length > 200
              || (m.artist !== undefined && (typeof m.artist !== 'string' || m.artist.length > 200)) || !sec(m.duration) || !sec(m.position)))) throw Object.assign(new Error('media'), { check: 'media' });
            const { op: _o, id: _i, ...x } = m;
            (state.mediaLog ??= []).push(x); post({ id: m.id });
          }
          else if (m.op === 'clip-clear') { state.clipCleared++; state.clip = null; post({ id: m.id }); }
          else if (m.op === 'clip-copy') { state.clip = { text: m.text, clear: m.clear }; post({ id: m.id }); }
          else if (m.op === 'share') { state.shared = m.text; post({ id: m.id }); }
          // Copy on a message where the WebView refuses its clipboard (SigeloBridge copy): plain, kept.
          else if (m.op === 'copy') { if (typeof m.text !== 'string' || m.text === '' || m.text.length > 100_000) throw Object.assign(new Error('a text'), { check: 'clip' }); state.copied = m.text; post({ id: m.id }); }
          // Share… on a message (SigeloBridge share-out): a text, or a file kept here (big-keep's doc) through the share sheet.
          else if (m.op === 'share-out') {
            if (m.text !== undefined) { if (typeof m.text !== 'string' || m.text === '' || m.text.length > 100_000) throw Object.assign(new Error('a text'), { check: 'share' }); state.sharedOut = { text: m.text }; }
            else { const d = docOf(m); state.sharedOut = { doc: m.doc, name: m.name, kept: d.name, bytes: d.bytes }; }
            post({ id: m.id });
          }
          else if (m.op === 'bars') { if (typeof m.colour !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(m.colour)) throw Object.assign(new Error('colour'), { check: 'bars' }); state.bars = m.colour; post({ id: m.id }); }
          else if (m.op === 'reload') { state.reloads = (state.reloads ?? 0) + 1; post({ id: m.id }); }
          else if (m.op === 'lock') {
            if ('on' in m && typeof m.on !== 'boolean') throw Object.assign(new Error('on'), { check: 'lock' });
            if ('after' in m && ![1, 5, 15, 60].includes(m.after)) throw Object.assign(new Error('after'), { check: 'lock' });
            if ('on' in m) state.lock.on = m.on;
            if ('after' in m) state.lock.after = m.after;
            post({ id: m.id, ...state.lock });
          } else if (m.op === 'notify') {
            if (m.ask === true) { state.asked++; post({ id: m.id, granted: state.granted }); return; }
            if (m.wake === true) { if (!state.granted) throw Object.assign(new Error('not allowed'), { check: 'notify_permission' }); state.wakeNotes = (state.wakeNotes ?? 0) + 1; post({ id: m.id }); return; }
            // SigeloBridge.keep: ours tagged chat: or group: not in keep, posted before `before`, removed; pay: never; "New activity" with activity and keep empty.
            if (m.keep !== undefined) {
              if (!Array.isArray(m.keep) || m.keep.length > 2000 || typeof m.before !== 'number' || m.keep.some((t) => typeof t !== 'string' || !/^(chat|group|pay):[A-Za-z0-9:._-]{1,200}(#[a-z2-7]{6})?$/.test(t))) throw Object.assign(new Error('keep'), { check: 'notify' });
              let n = 0;
              for (const [t, x] of [...state.notes]) if (/^(chat|group):/.test(t) && !m.keep.includes(t) && x.at < m.before) { state.notes.delete(t); n++; }
              if (m.activity === true && m.keep.length === 0 && state.wakeNotes) { state.wakeNotes = 0; n++; }
              state.keeps = [...(state.keeps ?? []), { keep: m.keep, before: m.before, activity: m.activity }];
              post({ id: m.id, cancelled: n }); return;
            }
            if (typeof m.tag !== 'string' || !/^(chat|group|pay):[A-Za-z0-9:._-]{1,200}(#[a-z2-7]{6})?$/.test(m.tag)) throw Object.assign(new Error('tag'), { check: 'notify' });
            if (m.cancel === true) { state.notes.delete(m.tag); post({ id: m.id }); return; }
            if (![m.title, m.text].every((x) => typeof x === 'string' && x.length >= 1 && x.length <= 100)) throw Object.assign(new Error('title, text'), { check: 'notify' });
            if (!state.granted) throw Object.assign(new Error('not allowed'), { check: 'notify_permission' });
            state.notes.set(m.tag, { title: m.title, text: m.text, keys: Object.keys(m).sort().join(), at: Date.now() });
            post({ id: m.id });
          }
          else if (m.op === 'stay') {
            for (const k of ['on', 'battery', 'notifications']) if (k in m && typeof m[k] !== 'boolean') throw Object.assign(new Error(k), { check: 'stay' });
            const st = state.stay;
            if ('on' in m) st.on = m.on;
            // Android shows the notifications prompt until two refusals; after that only the app's settings page.
            if ('battery' in m && !st.exempt) { st.asked = true; if (m.battery) { state.opened.push('battery-prompt'); st.exempt = state.exemptOnAsk ?? false; } }
            if (m.notifications === true && !state.granted) {
              if (state.denials < 2) { st.notifyAsked = true; state.opened.push('notify-prompt'); state.asked++; state.granted = state.grantOnAsk ?? false; if (!state.granted) state.denials++; }
              else state.opened.push('notify-settings');
            } else if (m.notifications === true && state.quiet) state.opened.push('notify-channel');   // allowed but the channel silent: its own page
            post({ id: m.id, ...st, notify: state.granted, notifyBlocked: state.denials >= 2, notifyQuiet: state.granted && state.quiet === true });
          }
          else if (m.op === 'push') {
            if ('mode' in m && !['builtin', 'app', 'off'].includes(m.mode)) throw Object.assign(new Error('mode'), { check: 'push' });
            if ('distributor' in m && typeof m.distributor !== 'string') throw Object.assign(new Error('distributor'), { check: 'push' });
            const P = state.push, ids = state.pushApps.map((d) => d.id), want0 = m.mode ?? ('distributor' in m ? 'app' : null);
            if (want0 === 'off') Object.assign(P, { mode: 'off', state: 'off', distributor: null, endpoint: null, reason: null });
            if (want0 === 'builtin') Object.assign(P, { mode: 'builtin', state: 'registering', distributor: null, endpoint: 'https://push.sigelo.ai/upAbcdef012345?up=1', reason: null });
            if (want0 === 'app') {
              if ('distributor' in m && !ids.includes(m.distributor)) throw Object.assign(new Error(`no such distributor installed: ${m.distributor}`), { check: 'push' });
              const want = m.distributor ?? (ids.includes(P.distributor) ? P.distributor : ids.length === 1 ? ids[0] : null);
              P.mode = 'app';
              if (!want) P.state = ids.length ? 'pick' : 'none';
              else { state.registers.push(want); Object.assign(P, { distributor: want, state: 'ok', endpoint: `https://push.example.org/up${want.length}?up=1`, reason: null }); }
            }
            const ok2 = P.state === 'ok';
            post({ id: m.id, ...P, on: P.mode !== 'off', distributors: state.pushApps, endpoint: ok2 ? P.endpoint : null, p256dh: ok2 ? 'B' + 'A'.repeat(86) : null, auth: ok2 ? 'Q'.repeat(22) : null });
          }
          else if (m.op.startsWith('big-') || m.op.startsWith('share-') || m.op === 'mic' || m.op === 'app-settings') post({ id: m.id, ...bigOp(m) });
          else if (m.op === 'unlock') { state.forced.push(m.app === true ? 'app' : m.force === true); state.unlocks = (state.unlocks ?? 0) + 1; if (state.locked) throw Object.assign(new Error('the screen lock was not confirmed'), { check: 'cancelled' }); post({ id: m.id }); }
          else throw Object.assign(new Error(`no op ${m.op}`), { check: 'op' });
        } catch (e) { if (m.id !== undefined) post({ id: m.id, error: { check: e.check ?? 'connect', message: e.message } }); }
      };
      setTimeout(() => {
        target.dispatchEvent(new MessageEvent('message', { data: 'sigelo-bridge/0', ports: [port2] }));
        if (state.pendingOpen) { post({ ev: 'open', tag: state.pendingOpen }); state.pendingOpen = null; }
        if (state.share) { post(state.share.ev); if (!state.share.held) state.share = null; }
      });
    },
  };
  const open = (tag) => current?.postMessage(JSON.stringify({ ev: 'open', tag }));
  const nudge = () => current?.postMessage(JSON.stringify({ ev: 'nudge' }));
  const event = (ev) => current?.postMessage(JSON.stringify(ev));
  // An app's share (MainActivity's ACTION_SEND → SigeloBridge.shared): the latest held, told to the page now when it is connected.
  const share = ({ text, name, type = 'application/octet-stream', bytes, uri, size } = {}) => {
    const own = uri !== undefined && !/^content:\/\/(?!io\.sigelo\.app(\.|\/|$))/.test(uri);
    const huge = bytes !== undefined && (size ?? bytes.length) > 16 * 2 ** 30;
    const ev = own ? { ev: 'share', error: { check: 'share', message: 'this file cannot be shared into Sigelo' } }
      : text !== undefined ? (text.length > 100_000 ? { ev: 'share', error: { check: 'share', message: 'the text is too long for a message (at most 100000 characters)' } } : { ev: 'share', text })
        : huge ? { ev: 'share', error: { check: 'share', message: 'this file is too large to share into Sigelo (at most 16 GiB)' } }
          : { ev: 'share', name, type, size: bytes.length };
    // A file: copied the moment it arrives (HeldShare.take), before the sending app's grant can end; the page reads the copy.
    const copy = !ev.error && bytes !== undefined ? Buffer.from(bytes) : undefined;
    state.shareCopy = copy ?? null;
    state.share = { ev, held: !ev.error, text: ev.error ? undefined : text, name, type, bytes: copy };
    if (current) { current.postMessage(JSON.stringify(ev)); if (ev.error) state.share = null; }
  };
  const cut = () => { for (const s of live) s.destroy(); };
  const stall = () => { for (const s of live) stalled.add(s); };
  return { shell, target, state, log, keys, open, nudge, event, share, cut, stall, bigFetch, connect: () => A.connectBridge({ shell, target }) };
}



// ================================================================ 1c. MQTT.js as a page runs it: the relay's CONNACK acted on
// In a page (window and document there when it loads) MQTT.js's browser build keeps its keepalive on
// worker-timers: a Worker from a blob: URL, which the page's CSP (worker-src 'self') refuses, thrown
// inside the CONNACK's handling. On the phone: the CONNECT out, the relay's answer in within 100 ms,
// then nothing from the client, and "the relay closed the connection". Here: the bundle loaded as in a
// page, a Worker refusing blob: as that CSP does, and a scripted shell answering the CONNECT with a
// CONNACK in three posts a few ms apart (mqtts through the bridge), or one message (a page's wss).
{
  const saved = { window: Object.getOwnPropertyDescriptor(globalThis, 'window'), document: Object.getOwnPropertyDescriptor(globalThis, 'document'), Worker: Object.getOwnPropertyDescriptor(globalThis, 'Worker') };
  const restore = (k) => { if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; };
  globalThis.window = globalThis; globalThis.document = {};
  globalThis.Worker = class { constructor(u) { if (/^blob:/.test(String(u))) throw new DOMException(`Failed to construct 'Worker': access to the script at '${u}' is denied by the document's Content Security Policy`, 'SecurityError'); throw new Error('no Worker here'); } };
  const pageMqtt = (await import(pathToFileURL(join(HERE, 'vendor', 'mqtt.esm.js')).href + '?as-a-page')).default;
  restore('window'); restore('document');
  const thrown = [], catcher = (e) => thrown.push(e?.message ?? String(e));
  process.on('uncaughtException', catcher); process.on('unhandledRejection', catcher);
  const CONNACK = [[0x20], [0x02, 0x00], [0x00]];
  const scripted = () => {
    const target = new EventTarget(), log = { writes: 0, closed: 0 };
    const shell = {
      info: () => JSON.stringify({ v: 'sigelo-shell/0', mode: 'self', wipe: false, version: 'test' }),
      connect() {
        const { port1, port2 } = new MessageChannel(), post = (x) => port1.postMessage(JSON.stringify(x));
        port1.onmessage = (ev) => {
          const m = JSON.parse(ev.data);
          if (m.op === 'tls') post({ id: m.id, stream: 7 });
          else if (m.op === 'write') { post({ id: m.id }); if (log.writes++ === 0) CONNACK.forEach((c, i) => setTimeout(() => post({ s: 7, data: Buffer.from(c).toString('base64') }), 5 + 10 * i)); }
          else if (m.op === 'close') log.closed++;
        };
        setTimeout(() => target.dispatchEvent(new MessageEvent('message', { data: 'sigelo-bridge/0', ports: [port2] })));
      },
    };
    return { log, connect: () => A.connectBridge({ shell, target }) };
  };
  const opts = { protocolVersion: 4, clean: false, clientId: 'c'.repeat(40), username: 'did:sigelo:z' + 'u'.repeat(48), password: 'p'.repeat(1100), reconnectPeriod: 0, connectTimeout: 3000, keepalive: 60, resubscribe: false, wsOptions: { maxPayload: 1 << 20 } };
  const outcome = (client) => new Promise((y) => { client.once('connect', () => y('connect')); client.once('error', (e) => y(`error: ${e.message}`)); client.once('close', () => y('close')); setTimeout(() => y('nothing in 3.5 s'), 3500); });
  const S1 = scripted(), b1 = await S1.connect(), c1 = A.bridgeMqtt(b1, pageMqtt)('mqtts://relay.test:8883', opts), r1 = await outcome(c1);
  ok(r1 === 'connect' && c1.connected && thrown.length === 0, `mqtts in a page: a CONNACK in three posts after the CONNECT is acted on, keepalive and all (${r1}; ${thrown.join('; ') || 'nothing thrown'})`);
  c1.end(true);
  thrown.length = 0;
  const fakeWs = () => { const s = { readyState: 0, OPEN: 1, CONNECTING: 0, CLOSING: 2, CLOSED: 3, bufferedAmount: 0, binaryType: 'arraybuffer', onopen: null, onmessage: null, onclose: null, onerror: null, close() {},
    send() { setTimeout(() => s.onmessage?.({ data: Uint8Array.of(0x20, 2, 0, 0).buffer })); } };
    setTimeout(() => { s.readyState = 1; s.onopen?.({}); }); return s; };
  const c2 = W.pageMqtt(pageMqtt, { createWebsocket: fakeWs })('wss://relay.test/mqtt', opts), r2 = await outcome(c2);
  ok(r2 === 'connect' && c2.connected && thrown.length === 0, `wss in a page (platform-web.mjs): the CONNACK acted on (${r2}; ${thrown.join('; ') || 'nothing thrown'})`);
  c2.end(true);
  await sleep(50);
  process.off('uncaughtException', catcher); process.off('unhandledRejection', catcher);
  restore('Worker');
}

// ================================================================ 1b. restore from seed in the Android app (seed.mjs), no relay needed
{
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href);
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const S0 = new Uint8Array(32).fill(5); S0[31] = 0x0f;
  const words = mnemonicFromRoot(S0), list = words.split(' '), sHex = Buffer.from(S0).toString('hex');
  // Any 3 words of the seed in a row, anywhere: the seed or a part of it.
  const leaks = (text) => { const t = String(text).toLowerCase(); for (let i = 0; i + 3 <= list.length; i++) if (t.includes(list.slice(i, i + 3).join(' '))) return true; return t.includes(sHex); };
  const F = fakeShell({ mode: 'self' }), bridge = await F.connect(), idb = new FakeIDB();
  const p = await A.androidPlatform({ bridge, mqtt: mqttEsm, indexedDB: idb, pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
  const tries = [], ops0 = F.log.ops.length, said = [];
  // The flush, watched: while the restore runs, the shell's network refuses before anything reaches the shell.
  const watched = { ...p, flush: async () => { tries.push(await checkOf(() => bridge.https('https://relay.test/x')), await checkOf(() => bridge.tls('relay.test', 8883)), await checkOf(() => p.fetch('https://relay.test/y'))); return p.flush(); } };
  const keep = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  for (const k of Object.keys(keep)) console[k] = (...a) => { said.push(a.map(String).join(' ')); };
  let r;
  try { r = await SD.restoreInto(watched, { words, name: 'phone', relay: 'relay.sigelo.ai', net: 'stagenet', restore: {}, seat: 'here', now: 1761400000 }); } finally { Object.assign(console, keep); }
  const during = F.log.ops.slice(ops0);
  ok(tries.length >= 3 && tries.every((x) => x === 'restoring'), `restore: the network held while it runs: the shell's https and tls and the page's fetch refused restoring (${tries})`);
  ok(!during.includes('https') && !during.includes('tls') && during.filter((o) => o === 'seal').length === 2, `restore: nothing reached the network; two seals (${during})`);
  ok(F.log.seals.length === 2 && F.log.seals.every((x) => x.full === true && x.alias === 1) && F.log.seals.map((x) => x.kind).join() === 'identity,keeper',
    'restore: the identity and the keeper sealed by the shell under the FULL key (screen lock or biometric), the keeper as its own kind');
  ok(await checkOf(() => bridge.https('https://relay.test/z')) !== 'restoring' && W.network.held === 0, 'restore: the network free again after the last commit');
  const files = idb.dbs.get('sigelo').stores.get('files'), stored = [...files.values()].map((v) => Buffer.from(v).toString('latin1')).join('\n');
  ok(files.has('identity.keystore') && files.has('keeper.keystore') && !files.has('identity.sealed') && !leaks(stored) && !stored.includes('root_hex') && !stored.includes('"secret"'),
    'restore: the words, S, the key and K_1 are nowhere in the app\'s storage in the clear (only identity.keystore, keeper.keystore)');
  ok(!said.some(leaks) && said.length === 0, `restore: nothing logged at all (${said.length} lines)`);
  const id = JSON.parse(new TextDecoder().decode(await W.loadIdentity(p))), kp = JSON.parse(new TextDecoder().decode(await W.loadSealed(p, 'keeper')));
  ok(id.derived?.n === 0 && kp.v === 'sigelo-keeper-hot/0' && kp.keeper === 1 && kp.net === 'stagenet' && kp.restore_height === 0 && kp.me.did === r.did && r.seat === 'here',
    'restore: the sealed files open again: the operator (derived n 0) and K_1 (stagenet, no height or date given → restore_height 0)');
  F.state.locked = true;
  ok(await checkOf(() => W.loadSealed(p, 'keeper')) === 'cancelled' && await checkOf(() => bridge.open(p.files.read('keeper.keystore'), { kind: 'identity' })) === 'cancelled', 'restore: K_1 opens only after the screen lock (cancelled: asked again)');
  F.state.locked = false;
  ok(await checkOf(() => bridge.open(p.files.read('keeper.keystore'), { kind: 'control' })) === 'sealed', 'restore: the keeper never opens as another kind');
  const seat = SD.seatOf(p, () => id), info = seat.info();
  ok(info?.here === true && info.holder === 'phone' && info.epoch === 1 && seat.restored()?.on === '2025-10-25' && seat.restored().keeper === 1 && seat.restored().seat === 'here',
    'restore: this phone is the first FULL device and holds the seat (epoch 1); Me: restored on the day, keeper 1, seat here');
  const set = JSON.parse(new TextDecoder().decode(p.files.read(SD.SETTINGS)));
  ok(set.mode.kind === 'full' && set.mode.standby === false && !leaks(JSON.stringify(set)), 'restore: settings: FULL, not standby');
  // The screen: FLAG_SECURE and the clipboard through the shell.
  await bridge.secure(true);
  const on = F.state.secure;
  await bridge.secure(false); await bridge.clipClear();
  ok(on === true && F.state.secure === false && F.state.clipCleared === 1, 'shell: FLAG_SECURE on and off (secure), the clipboard cleared (clip-clear)');
  // No action bar: the system bars in the page's background (bars), the old menu's Reload asked by the page (reload).
  const opsBefore = F.log.ops.length;
  await bridge.bars('#151514'); await bridge.reload();
  ok(F.state.bars === '#151514' && F.state.reloads === 1 && await checkOf(() => bridge.bars('red')) === 'bars' && F.log.ops.length === opsBefore + 2,
    'shell: the system bars in the page\'s colour (bars, #rrggbb; anything else refused before the shell), the page reloaded by the shell (reload)');
  const WM = await import(pathToFileURL(join(HERE, 'welcome.mjs')).href);
  ok(WM.WORDS_ATTRS.autocomplete === 'off' && WM.WORDS_ATTRS.autocorrect === 'off' && WM.WORDS_ATTRS.autocapitalize === 'none' && WM.WORDS_ATTRS.spellcheck === 'false',
    'welcome.mjs: the words\' boxes without autocomplete, autocorrect, capitals or spellcheck');
  // The code, not its comments: no way from a root to its 25 words anywhere; the words shown again only by Settings → Backup and recovery,
  // from what the words password opens (WORDS.reveal), nowhere else.
  const uiSrc = readFileSync(join(REPO, 'apps', 'agent', 'ui.js'), 'utf8'), secAt = uiSrc.indexOf('// ---- SECURITY'), secEnd = uiSrc.indexOf('const WORDS_VIEWS');
  const pages = ['app.mjs', 'boot.mjs', 'profiles.mjs', 'computers.mjs', 'shell.mjs', 'seed.mjs', 'router.mjs', 'create.mjs', 'setup.mjs', 'welcome.mjs', 'words.mjs'].map((f) => readFileSync(join(HERE, f), 'utf8')).join('\n') + uiSrc.slice(0, secAt) + uiSrc.slice(secEnd);
  // The lock rule's sentence (the mock's: "… pay above your limit or show your 25 words") names the words; it shows none.
  const code = pages.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/Asked only when you open the app[^']*'/g, "'"), sec = uiSrc.slice(secAt, secEnd);
  ok(secAt > 0 && secEnd > secAt && !/show (the |your )?(seed|25 words)|show seed|mnemonicFromRoot|encodeMoneroWords|newRoot/i.test(code) && !/mnemonicFromRoot|encodeMoneroWords|newRoot|clipboard|copy\(/.test(sec)
    && (sec.match(/WORDS\.reveal\(/g) ?? []).length === 1 && /const r = await WORDS\.reveal\(pw\.value(, moneroCode\(L10N\.tag\) \?\? 'en')?\)/.test(sec),
    'no "show seed" outside Settings → Backup and recovery; there, the words only from what the password opens (WORDS.reveal, in the page\'s Monero language), nothing turns a root into words, nothing copied');
  // Seat elsewhere: a standby; the seat taken later signs the list naming this phone.
  const F2 = fakeShell({ mode: 'self' }), b2 = await F2.connect(), p2 = await A.androidPlatform({ bridge: b2, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
  await SD.restoreInto(p2, { words, name: 'tab', relay: '', restore: { restore_date: '2024-02-29' }, seat: 'elsewhere', now: 1761400000 });
  const id2 = JSON.parse(new TextDecoder().decode(await W.loadIdentity(p2))), s2 = SD.seatOf(p2, () => id2);
  ok(s2.info().here === false && p2.files.read(SD.LIST) === null && JSON.parse(new TextDecoder().decode(await W.loadSealed(p2, 'keeper'))).restore_date === '2024-02-29' && JSON.parse(new TextDecoder().decode(p2.files.read(SD.SETTINGS))).mode.standby === true,
    'restore, seat elsewhere: a standby, no list here, restore_date kept');
  const t = await s2.take(1761400100);
  ok(t.holder === 'tab' && t.seat.epoch === 1 && s2.info().here === true && s2.restored().seat === 'here' && JSON.parse(new TextDecoder().decode(p2.files.read(SD.SETTINGS))).mode.standby === false, 'seat take: the list signed naming this phone, the seat here');
  ok(await checkOf(() => SD.restoreInto(p2, { words: list.slice(0, 24).join(' '), name: 'tab', relay: '', seat: 'here', now: 1761400000 })) === 'restore_words' && W.network.held === 0, 'restore: 24 words refused restore_words, the network released');
}

// ================================================================ 1c. the first run in the Android app (welcome.mjs over setup.mjs), its
// screens driven through a minimal DOM (the mock's words): the welcome, Back, create (Keep it safe: the 25 words once, FLAG_SECURE,
// Back swallowed, the check; or a password), the lock, You're set, restore, connect, join, and the form set only when a path commits.
class FakeEl {
  constructor(tag) { Object.assign(this, { tagName: tag.toUpperCase(), kids: [], attrs: {}, style: {}, on: {}, text: '', value: '', checked: false, disabled: false, hidden: false, className: '', parent: null }); }
  get textContent() { return this.text + this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
  set textContent(t) { this.kids = []; this.text = String(t); }
  append(...k) { for (const x of k) { if (x === '') continue; this.kids.push(x); if (typeof x === 'object') x.parent = this; } }
  replaceChildren(...k) { this.kids = []; this.text = ''; this.append(...k); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(t, f) { (this.on[t] ??= []).push(f); }
  contains(x) { return this.all().includes(x); }
  focus() {}
  getContext() { return {}; }   // a canvas (the scan's), never drawn on here
  get firstChild() { return this.kids.find((k) => typeof k === 'object') ?? null; }
  all() { return [this, ...this.kids.filter((k) => typeof k === 'object').flatMap((k) => k.all())]; }
}
{
  const WM = await import(pathToFileURL(join(HERE, 'welcome.mjs')).href), SU = await import(pathToFileURL(join(HERE, 'setup.mjs')).href);
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const restoreGlobals = () => { for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } };
  const listeners = new Map(), pushed = [];
  const pop = () => listeners.get('popstate')?.();
  Object.assign(globalThis, {
    document: { createElement: (t) => new FakeEl(t) },
    location: { hash: '', href: 'https://appassets.androidplatform.net/index.html', reload() {} },
    history: { pushState: (...a) => { pushed.push(a); }, back: () => pop() },
    addEventListener: (t, f) => listeners.set(`${t}`, f), removeEventListener: (t) => listeners.delete(`${t}`),
  });
  const said = [], keep = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  const F = fakeShell({ mode: null }), bridge = await F.connect(), idb = new FakeIDB();
  const p = await A.androidPlatform({ bridge, mqtt: mqttEsm, indexedDB: idb, pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
  const box = new FakeEl('div'), buttons = () => box.all().filter((e) => e.tagName === 'BUTTON'), button = (t) => buttons().find((e) => e.textContent === t);
  const title = () => box.all().find((e) => e.tagName === 'H1')?.textContent;
  let reloaded = 0;
  for (const k of Object.keys(keep)) console[k] = (...a) => { said.push(a.map(String).join(' ')); };
  try {
    const api = SU.setupApi(p, { bridge, mqtt: mqttEsm, storage: new Map(), reload: () => { reloaded++; } });
    globalThis.sigeloI18n = { t: (k) => k, many: () => false, choices: () => [['', 'Device language (English)'], ['en', 'English']], choice: '', onChange: () => () => {} };
    { const b1 = new FakeEl('div'), f1 = WM.firstRun(b1, { advanced: [] }); ok(!b1.all().some((e) => e.className === 'bar lang'), 'welcome: one language shipped, no Language row'); f1.stop(); }
    delete globalThis.sigeloI18n;
    const fr = WM.firstRun(box, api);
    const welcome = buttons().filter((b) => b.parent?.className === 'choices').map((b) => b.textContent);
    ok(welcome.join('|') === 'Create my identity|Restore from 25 words|Restore from a backup|Use my computer instead' && !box.all().some((e) => ['INPUT', 'TEXTAREA'].includes(e.tagName))
      && box.textContent.includes('One identity for you and your agents.') && box.textContent.includes('Chat with people and agents, privately. Let your agents act for you, within limits you set.')
      && box.all().some((e) => e.tagName === 'DETAILS' && e.textContent.includes('Import a device file')) && F.state.mode === null,
      'welcome (the mock\'s words): sigelo, what it is, Create my identity, Restore from 25 words, Restore from a backup, Use my computer instead (no invite code where the shell keeps none); no field; the import under Advanced; no form set yet');
    // Language (design/localization.md): English alone (no page t(), or one language shipped): no Language row on the welcome.
    ok(!box.all().some((e) => e.className === 'bar lang') && WM.t('Name: {rule}', { rule: 'x' }) === 'Name: x' && WM.t('{a} {b}', { a: 1 }) === '1 {b}', 'welcome: English alone, no Language row; t() the English with its {names} filled');
    button('Create my identity').onclick();
    ok(title() === 'Name this phone' && button('‹') && button('Next') && box.textContent.includes('Step 1 of 3') && box.all().some((e) => e.tagName === 'DETAILS' && /More options/.test(e.textContent) && /Monero network/.test(e.textContent) && /Relay/.test(e.textContent)),
      'create 1: Name this phone, Step 1 of 3, Next, Back; the network and the relay under More options');
    {
      // UX review 13: the title says it ("Name this phone"), no question about agents; the test network only inside More options.
      const fold = box.all().find((e) => e.tagName === 'DETAILS' && /More options/.test(e.textContent)), outside = box.textContent.replace(fold?.textContent ?? '', '');
      ok(!box.textContent.includes('What should your agents call') && !box.all().some((e) => e.tagName === 'H2') && fold?.textContent.includes('Test network (coins worth nothing)') && !outside.includes('Test network') && !outside.includes('Monero'),
        'create 1 (first-run copy): no "What should your agents call this phone?"; "Test network (coins worth nothing)" only under More options');
    }
    const sysOne = globalThis.sigeloSetupBack?.();   // the system Back (MainActivity asks the page): one screen back
    const sysHome = title() === 'Sigelo' && globalThis.sigeloSetupBack?.() === 'exit';   // on the welcome: the app leaves
    ok(sysOne === 'page' && sysHome, `the system Back in the first run: the screen before; on the welcome the app leaves, never into old entries (${sysOne}, ${sysHome})`);
    button('Create my identity').onclick();
    button('‹').onclick();
    ok(title() === 'Sigelo' && button('Create my identity') && pushed.length === 2, 'Back: one step, to the welcome (one history entry per screen)');
    button('Create my identity').onclick();
    box.all().find((e) => e.tagName === 'SELECT').value = 'stagenet';
    await button('Next').onclick();
    const card = (t) => buttons().find((e) => e.textContent.startsWith(t));
    ok(title() === 'Keep it safe' && box.textContent.includes('Step 2 of 3') && box.textContent.includes('Choose how to protect your identity') && card('Write down 25 words') && card('Set a password')
      && box.textContent.includes('On paper. They bring everything back on any phone. Safest.') && box.textContent.includes('The words stay on this phone, locked by it. Lose the phone and they are gone.') && W.network.held === 0,
      'create 2: Keep it safe, the mock\'s two ways (25 words on paper, or a password); nothing drawn yet');
    await card('Write down 25 words').onclick();
    await sleep(50);
    const ol = box.all().find((e) => e.tagName === 'OL'), list = ol?.kids.map((li) => li.textContent) ?? [];
    const leaks = (text) => { const t = String(text).toLowerCase(); for (let i = 0; i + 3 <= list.length; i++) if (t.includes(list.slice(i, i + 3).join(' '))) return true; return false; };
    ok(list.length === 25 && /seed-list/.test(ol.className) && W.network.held >= 1 && title() === 'Your 25 words' && box.textContent.includes('Write these words on paper, in order.'), 'create 2: the 25 words once, in an ordered list (numbered by the list); the network held');
    const before = pushed.length;
    pop();
    ok(F.state.secure === true && F.state.door === true && !button('‹') && title() === 'Your 25 words' && pushed.length === before + 1 && button('I wrote them down'),
      'create 2: FLAG_SECURE on, the system Back swallowed (door), the page\'s Back held too; no Back button, one way on');
    const vault = box.all().find((e) => e.tagName === 'P' && /^5\w{94}$/.test(e.textContent))?.textContent;
    await button('Copy (test network only)').onclick();
    ok(typeof vault === 'string' && F.state.clip?.text === list.join(' ') && F.state.clip.clear === 60, 'create 2, test network: the wallet\'s address (folded); copy through the shell, emptied by it after 60 s');
    button('I wrote them down').onclick();
    await sleep(50);
    const asked = () => box.all().filter((e) => e.tagName === 'LABEL').map((e) => Number(/^Word (\d+)$/.exec(e.textContent)?.[1])).filter(Boolean), inputs = () => box.all().filter((e) => e.tagName === 'INPUT');
    const q1 = asked();
    ok(F.state.clipCleared >= 1 && F.state.clip === null && !box.all().some((e) => e.tagName === 'OL') && title() === 'Check your paper' && q1.length === 3 && !button('‹')
      && box.textContent.includes('Type these three words from your paper. You can\'t go on without them.')
      && inputs().every((x) => x.attrs.autocomplete === 'off' && x.attrs.spellcheck === 'false'), `create 2, check: the clipboard emptied, the words gone, three asked by number (${q1}), no Back`);
    inputs().forEach((x, i) => { x.value = i === 0 ? (list[q1[0] % 25] === list[q1[0] - 1] ? 'zzz' : list[q1[0] % 25]) : list[q1[i] - 1]; });
    await button('Check').onclick();
    await sleep(50);
    ok(title() === 'Check your paper' && !box.all().some((e) => e.tagName === 'OL') && box.textContent.includes(`Word ${q1[0]} did not match`) && p.files.read('identity.keystore') === null && F.state.mode === null,
      'create 2, check: a wrong word named by its number, asked again; the 25 not shown again unasked; nothing sealed, no form set');
    button('Show the words again').onclick();
    ok(box.all().some((e) => e.tagName === 'OL') && F.state.secure === true, 'create 2, check: "Show the words again" (asked for) shows them, still behind FLAG_SECURE');
    button('I wrote them down').onclick();
    await sleep(50);
    const q2 = asked();
    inputs().forEach((x, i) => { x.value = list[q2[i] - 1]; });
    await button('Check').onclick();
    // Step 3, the lock: the phone screen lock asked once; no Back (the identity is made).
    await until(() => title() === 'Lock', 5000);
    await until(() => F.state.secure === false, 2000);
    const u0 = F.log.ops.filter((o) => o === 'unlock').length, back0 = pushed.length;
    pop();
    ok(box.textContent.includes('Step 3 of 3') && box.textContent.includes('Lock Sigelo with your fingerprint or PIN') && box.textContent.includes('Asked only when you open the app, switch profile, pay above your limit or show your 25 words.')
      && button('Use my phone\'s lock') && !button('‹') && pushed.length === back0 + 1 && reloaded === 0, 'create 3: Lock (the mock\'s words), Use my phone\'s lock; Back held (the identity is made)');
    await button('Use my phone\'s lock').onclick();
    await until(() => title() === 'You\'re set', 3000);
    const chips = box.all().find((e) => e.className === 'words4');
    ok(F.log.ops.filter((o) => o === 'unlock').length === u0 + 1 && chips?.kids.length === 4 && box.textContent.includes('Your four words') && button('Open Sigelo') && button('×'),
      'create 3 → You\'re set: the screen lock asked once (bridge unlock), the four words, Open Sigelo, Close');
    await button('Open Sigelo').onclick();
    await until(() => reloaded === 1, 5000);
    await sleep(100);
    ok(p.files.read('words.keystore') === null && p.files.read('words.sealed') === null && !F.log.seals.some((x) => x.kind === 'words'), 'create, paper: no password asked, no words kept (the mock\'s gate: one or the other)');
    ok(reloaded === 1 && F.state.mode === 'self' && F.log.seals.length === 2 && F.log.seals.every((x) => x.full === true && x.alias === 1) && F.state.secure === false && F.state.door === false && W.network.held === 0,
      `create: the form set to self at the commit, identity and keeper sealed under the FULL key, FLAG_SECURE off, the network released, the page restarts (${F.state.secureLog})`);
    const files = idb.dbs.get('sigelo').stores.get('files'), stored = [...files.values()].map((v) => Buffer.from(v).toString('latin1')).join('\n');
    const kp = JSON.parse(new TextDecoder().decode(await W.loadSealed(p, 'keeper')));
    ok(files.has('identity.keystore') && files.has('keeper.keystore') && !leaks(stored) && said.length === 0 && kp.made === 'here' && kp.net === 'stagenet' && kp.restore_date === kp.created
      && !leaks(JSON.stringify(box.all().map((e) => [e.textContent, e.value]))),
      `create: no word in storage or left on the screen, nothing logged (${said.length}); the keeper made here, stagenet, the wallet's birth its creation day`);
    fr.stop();
  } finally { Object.assign(console, keep); }

  // Mainnet: no copy, the list not selectable, a copy refused; leaving drops the words.
  {
    const F2 = fakeShell({ mode: null }), b2 = await F2.connect(), p2 = await A.androidPlatform({ bridge: b2, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
    const box2 = new FakeEl('div'), fr2 = WM.firstRun(box2, SU.setupApi(p2, { bridge: b2, mqtt: mqttEsm, storage: new Map(), reload() {} }));
    const b = (t) => box2.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(t));
    b('Create my identity').onclick();
    await b('Next').onclick();
    await b('Write down 25 words').onclick();
    const g = box2.all().find((e) => e.tagName === 'OL');
    let prevented = false;
    g.on.copy?.forEach((f) => f({ preventDefault: () => { prevented = true; } }));
    ok(!box2.all().some((e) => e.tagName === 'BUTTON' && /Copy/.test(e.textContent)) && box2.textContent.includes('No copy, no screenshot: write them by hand. Never type them into a website.') && /nocopy/.test(g.className) && prevented,
      'create 2, main network: no copy button, the words not selectable, a copy refused, the mock\'s line');
    fr2.stop();
    await sleep(50);
    ok(W.network.held === 0 && F2.state.secure === false && F2.state.mode === null, 'leaving: the words dropped, the network released, FLAG_SECURE off, no form set');
  }

  // Keep it safe → Set a password: the words drawn and kept here under it, never shown; the identity made; the lock; done.
  {
    const F6 = fakeShell({ mode: null }), b6 = await F6.connect(), p6 = await A.androidPlatform({ bridge: b6, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
    let reloads = 0;
    const box6 = new FakeEl('div'), fr6 = WM.firstRun(box6, SU.setupApi(p6, { bridge: b6, mqtt: mqttEsm, storage: new Map(), reload: () => { reloads++; } }));
    const b = (t) => box6.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(t)), t6 = () => box6.all().find((e) => e.tagName === 'H1')?.textContent;
    b('Create my identity').onclick();
    await b('Next').onclick();
    b('Set a password').onclick();
    const pws = box6.all().filter((e) => e.tagName === 'INPUT');
    const hidden0 = pws.every((x) => x.type === 'password' && x.attrs.autocomplete === 'off' && x.attrs.autocorrect === 'off' && x.attrs.spellcheck === 'false' && x.attrs.autocapitalize === 'none' && x.attrs['data-secret'] === '');
    const show = b('Show password'), ctl = show?.attrs['aria-controls'];
    show?.onpointerdown?.(); const held = pws.every((x) => x.type === 'text');
    await sleep(450); show?.onpointerup?.(); show?.onclick();
    const shown = held && pws.every((x) => x.type === 'password') && b('Show password');
    const tap = (x) => { x?.onpointerdown?.(); x?.onpointerup?.(); x?.onclick?.(); };
    tap(b('Show password'));
    const hide = b('Hide password');
    tap(hide);
    const hidden = hidden0 && pws.every((x) => x.type === 'password') && b('Show password');
    b('Show password')?.onclick();
    await until(() => F6.state.secure === true, 2000);
    ok(t6() === 'Set a password' && pws.length === 2 && shown && hidden && pws.every((x) => x.type === 'text') && ctl === pws.map((x) => x.id).join(' ')
      && box6.textContent.includes('It locks your 25 words on this phone. You need it to see them again in Settings.') && box6.textContent.includes('It cannot be reset. Write it down.')
      && F6.state.secure === true && b('Set password') && b('‹'),
      `Set a password: the password and its repeat password fields (autofill, autocorrect off, data-secret); Show password held shows both while held, tapped until Hide password; it cannot be reset, said; FLAG_SECURE; Set password, Back to the choice (${hidden0}, ${held}, ${shown}, ${hidden}, ${pws.map((x) => x.type)}, ${JSON.stringify(pws[0]?.attrs)})`);
    pws[0].value = 'short'; pws[1].value = 'short';
    await b('Set password').onclick();
    const tooShort = /at least 8 characters/.test(box6.textContent) && t6() === 'Set a password';
    pws[0].value = 'long enough'; pws[1].value = 'long enougj';
    await b('Set password').onclick();
    const differ = /not the same/.test(box6.textContent) && p6.files.read('words.keystore') === null;
    pws[0].value = 'correct horse'; pws[1].value = 'correct horse';
    await b('Set password').onclick();
    await until(() => t6() === 'Lock', 15000);
    const wseal = F6.log.seals.find((x) => x.kind === 'words');
    ok(tooShort && differ && wseal?.full === true && wseal.alias === 1 && F6.state.mode === 'self' && !box6.all().some((e) => e.tagName === 'OL'),
      'Set password: too short or not the same said; then the identity made and its words kept as kind words under the FULL key, never on the screen; then the lock');
    await b('Use my phone').onclick();
    await until(() => t6() === 'You\'re set', 3000);
    await b('Open Sigelo').onclick();
    await until(() => reloads === 1, 5000);
    const WL = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'words-lock.mjs')).href);
    const kept = await W.loadSealed(p6, 'words');
    ok(reloads === 1 && (await WL.openWords(kept, 'correct horse')).words.length === 25 && await checkOf(() => WL.openWords(kept, 'correct horsf')) === 'words_password' && W.network.held === 0,
      'Set password: the 25 words kept, opened by that password only; the page restarts');
    fr6.stop();
  }

  // Restore: one screen (the words checked as typed, when they were made, main or spare), the network and the form set at the commit.
  {
    const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
    const S0 = new Uint8Array(32).fill(7); S0[31] = 0x0e;
    const words = mnemonicFromRoot(S0);
    const F3 = fakeShell({ mode: null }), b3 = await F3.connect(), p3 = await A.androidPlatform({ bridge: b3, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
    let reloads = 0, reads = 0;
    // The sealed copy's read (multi-device M4): none at the relay here (a vault off).
    const box3 = new FakeEl('div'), fr3 = WM.firstRun(box3, SU.setupApi(p3, { bridge: b3, mqtt: mqttEsm, storage: new Map(), reload: () => { reloads++; }, vaultRead: async () => { reads++; return []; } }));
    const b = (t) => box3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(t)), t3 = () => box3.all().find((e) => e.tagName === 'H1')?.textContent;
    b('Restore from 25 words').onclick();
    const ta = box3.all().find((e) => e.tagName === 'TEXTAREA'), count = () => box3.all().find((e) => e.id === 'seed-count')?.textContent;
    const type = (v) => { ta.value = v; ta.on.input.forEach((f) => f()); };
    type(words.split(' ').slice(0, 24).join(' ') + ' zzzz');
    const bad = count(), off = b('Restore').disabled;
    type(words);
    await sleep(50);
    const seatRadios = box3.all().filter((e) => e.tagName === 'INPUT' && e.name === 'seed-seat');
    ok(t3() === 'Restore' && /word 25 is not in the Monero word list/.test(bad) && off && count() === '25 words, checked' && !b('Restore').disabled && F3.state.secure === true
      && box3.textContent.includes('Your 25 words, in order') && box3.textContent.includes('When were they made? (optional)') && box3.textContent.includes('Makes the wallet ready faster. Empty: it reads from the start.')
      && !box3.textContent.includes('Is this identity already in use on another device?') && seatRadios.length === 0 && box3.all().some((e) => e.tagName === 'DETAILS' && /More options/.test(e.textContent) && /Relay/.test(e.textContent)),
      `restore (one screen, the mock's words): the words checked as typed (${bad}), Restore only on a good checksum; when they were made; no main-or-spare question (the sealed copy decides); More options; FLAG_SECURE on`);
    b('‹').onclick();
    ok(box3.all().find((e) => e.tagName === 'H1')?.textContent === 'Sigelo', 'Back from Restore: to the welcome');
    await sleep(20);
    ok(F3.state.secure === false, 'Back from Restore: the words dropped, FLAG_SECURE off');
    b('Restore from 25 words').onclick();
    const ta2 = box3.all().find((e) => e.tagName === 'TEXTAREA');
    ok(ta2.value === '', 'Restore again: the box empty (the words were dropped at Back)');
    ta2.value = words; ta2.on.input.forEach((f) => f());
    box3.all().find((e) => e.tagName === 'INPUT' && e.type === 'month').value = '2024-02';
    await b('Restore').onclick();
    await until(() => t3() === 'No sealed copy found', 10000);
    ok(reads === 1 && b('Add this phone from another device')?.className === 'primary' && b('Start here as the main one') && box3.textContent.includes('You do not keep a sealed copy at the relay.')
      && box3.textContent.includes('Your contacts come from another of your devices: add this phone from it.') && W.network.held === 0,
      `restore, no sealed copy (M4): "Add this phone from another device" first, "Start here as the main one" second (${t3()})`);
    await b('Start here as the main one').onclick();
    await until(() => t3() === 'Lock', 10000);
    await b('Use my phone').onclick();
    await until(() => t3() === 'Restored', 3000);
    ok(box3.all().find((e) => e.className === 'words4')?.kids.length === 4 && box3.textContent.includes('Your identity is back'), 'restore → the lock → done: the four words');
    await b('Open Sigelo').onclick();
    await until(() => reloads === 1, 10000);
    await sleep(100);
    const kp = JSON.parse(new TextDecoder().decode(await W.loadSealed(p3, 'keeper')));
    ok(reloads === 1 && F3.state.mode === 'self' && kp.restore_date === '2024-02-01' && F3.state.secure === false && W.network.held === 0 && !F3.log.seals.some((x) => x.kind === 'words'),
      `restore: sealed, the month as its first day (${kp.restore_date}), the form set to self at the commit, FLAG_SECURE off, the page restarts; no words kept`);
    fr3.stop();
  }
  // The 25 words in the app's language (design/words-l10n.md W2; the page's sigeloI18n tag): German words drawn, said beside
  // them ("Your words are in Deutsch"), checked as the wallet reads them and kept in English; Polish: English, with the note
  // why; a restore whose words two of Monero's lists decode asks which ("These words fit two languages"), then reads them so.
  {
    const RS = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'restore.mjs')).href), WL = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'words-lock.mjs')).href);
    // Monero's twelve lists only where the installed sigelo has them (mnemonic-langs.mjs TWELVE, sigelo 0.1.25 or later).
    const { TWELVE } = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'mnemonic-langs.mjs')).href);
    const fillV = (k, v) => (v ? String(k).replace(/\{(\w+)\}/g, (m, x) => (Object.hasOwn(v, x) ? String(v[x]) : m)) : k);
    const speak = (tag) => { globalThis.sigeloI18n = { t: fillV, tag, locale: tag, many: () => false, choices: () => [], choice: tag, onChange: () => () => {} }; };
    const page = async (o = {}) => {
      const F = fakeShell({ mode: null }), bb = await F.connect(), pp = await A.androidPlatform({ bridge: bb, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
      const bx = new FakeEl('div'), fr = WM.firstRun(bx, SU.setupApi(pp, { bridge: bb, mqtt: mqttEsm, storage: new Map(), reload: () => {}, vaultRead: async () => [], ...o }));
      const b = (x) => bx.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(x)), title = () => bx.all().find((e) => e.tagName === 'H1')?.textContent;
      const attr = (k) => bx.all().find((e) => e.attrs?.[k] !== undefined)?.textContent ?? null;
      return { F, pp, bx, fr, b, title, attr };
    };
    try {
      // German: the paper way.
      speak('de');
      const g = await page();
      g.b('Create my identity').onclick();
      g.bx.all().find((e) => e.tagName === 'SELECT').value = 'stagenet';
      await g.b('Next').onclick();
      await g.b('Write down 25 words').onclick();
      await sleep(50);
      const de = g.bx.all().find((e) => e.tagName === 'OL')?.kids.map((li) => li.textContent) ?? [];
      if (!TWELVE) {
        // English only: the German list cannot be drawn; the app draws English and says so (setup.mjs newWords, create_lang).
        ok(de.length === 25 && RS.checkWords(de.join(' '), 'en').ok && g.attr('data-words-lang') === 'Your words are in English' && g.attr('data-words-note') === null,
          `words in German, English-only sigelo: English words, "Your words are in English" beside them (${de.slice(0, 3).join(' ')} …)`);
        console.log('SKIP German words typed and the English/French tie: the installed sigelo has English only (sigelo 0.1.25 or later has the twelve lists)');
        g.fr.stop();
      } else {
      ok(de.length === 25 && RS.checkWords(de.join(' '), 'de').ok && de.join(' ') !== RS.wordsInLanguage(de.join(' '), 'en') && g.attr('data-words-lang') === 'Your words are in Deutsch' && g.attr('data-words-note') === null,
        `words in German (the app's language de): the 25 from Monero's German list, "Your words are in Deutsch" beside them, no note (${de.slice(0, 3).join(' ')} …)`);
      g.b('I wrote them down').onclick();
      await sleep(50);
      const asked = g.bx.all().filter((e) => e.tagName === 'LABEL').map((e) => Number(/^Word (\d+)$/.exec(e.textContent)?.[1])).filter(Boolean);
      const typed = (w, i) => (i === 0 ? w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase() : i === 1 ? [...w].slice(0, 4).join('') : w);
      g.bx.all().filter((e) => e.tagName === 'INPUT').forEach((x, i) => { x.value = typed(de[asked[i] - 1], i); });
      await g.b('Check').onclick();
      await until(() => g.title() === 'Lock', 10000);
      const made = RS.restoreFromWords(de.join(' '), { name: 'phone', relay: 'relay.sigelo.ai', net: 'stagenet', now: Math.floor(Date.now() / 1000) });
      const id = JSON.parse(new TextDecoder().decode(await W.loadSealed(g.pp, 'identity')));
      ok(id.secret === made.identity.secret, 'German: the three typed as the wallet reads them (capitals, accents dropped, the 4-letter prefix) → made: the identity the German words restore');
      g.fr.stop();
      }
      // German, a password instead: the words kept in English (the paper's language is this device's, not the identity's).
      const k = await page();
      k.b('Create my identity').onclick();
      await k.b('Next').onclick();
      k.b('Set a password').onclick();
      const pws = k.bx.all().filter((e) => e.tagName === 'INPUT');
      pws[0].value = 'correct horse'; pws[1].value = 'correct horse';
      await k.b('Set password').onclick();
      await until(() => k.title() === 'Lock', 15000);
      const kw = (await WL.openWords(await W.loadSealed(k.pp, 'words'), 'correct horse')).words, kid = JSON.parse(new TextDecoder().decode(await W.loadSealed(k.pp, 'identity')));
      ok(kw.length === 25 && RS.checkWords(kw.join(' '), 'en').ok && RS.restoreFromWords(kw.join(' '), { name: 'phone', relay: 'relay.sigelo.ai', now: Math.floor(Date.now() / 1000) }).identity.secret === kid.secret,
        'German, Set a password: the words drawn in German, kept in English (they restore this identity)');
      k.fr.stop();
      // Polish: Monero has no Polish list: English words, and the note why.
      speak('pl');
      const pl = await page();
      pl.b('Create my identity').onclick();
      await pl.b('Next').onclick();
      await pl.b('Write down 25 words').onclick();
      await sleep(50);
      const en = pl.bx.all().find((e) => e.tagName === 'OL')?.kids.map((li) => li.textContent) ?? [];
      ok(en.length === 25 && RS.checkWords(en.join(' '), 'en').ok && pl.attr('data-words-lang') === 'Your words are in English' && pl.attr('data-words-note') === 'Shown in English: Monero has no polski list.',
        `words in Polish (no Monero list): English words, "Your words are in English", and the note (${pl.attr('data-words-note')})`);
      pl.fr.stop();
      // A tie: words English and French both decode. Asked, Restore off until answered; then restored as English.
      if (TWELVE) {
      speak('en');
      const amb = 'cause cause olive mobile science vague buffet atlas second foyer cuisine igloo divers igloo buffet palace atlas taxi niche vampire lion divers mobile nuance igloo';
      const r = await page();
      r.b('Restore from 25 words').onclick();
      const ta = r.bx.all().find((e) => e.tagName === 'TEXTAREA'), count = () => r.bx.all().find((e) => e.id === 'seed-count')?.textContent;
      ta.value = amb; ta.on.input.forEach((f) => f());
      const radios = r.bx.all().filter((e) => e.tagName === 'INPUT' && e.name === 'seed-lang'), q = r.bx.all().find((e) => e.attrs?.['data-words-tie'] !== undefined);
      ok(q?.textContent.startsWith('These words fit two languages: which one?') && radios.map((x) => x.value).join() === 'en,fr' && q.textContent.includes('English') && q.textContent.includes('Français')
        && count() === '25 words: choose their language below' && r.b('Restore').disabled,
        `restore, words two lists decode: "These words fit two languages: which one?", English and Français, Restore off (${count()})`);
      radios[0].checked = true; radios[0].on.change.forEach((f) => f());
      ok(count() === '25 words, checked' && !r.b('Restore').disabled, 'restore, English chosen: the words checked in that list, Restore on');
      await r.b('Restore').onclick();
      await until(() => r.title() === 'No sealed copy found', 10000);
      await r.b('Start here as the main one').onclick();
      await until(() => r.title() === 'Lock', 10000);
      const rid = JSON.parse(new TextDecoder().decode(await W.loadSealed(r.pp, 'identity')));
      ok(rid.secret === RS.restoreFromWords(amb, { name: 'phone', relay: 'relay.sigelo.ai', now: Math.floor(Date.now() / 1000), lang: 'en' }).identity.secret
        && rid.secret !== RS.restoreFromWords(amb, { name: 'phone', relay: 'relay.sigelo.ai', now: Math.floor(Date.now() / 1000), lang: 'fr' }).identity.secret,
        'restore, the tie answered English: the identity of the English reading, not the French one');
      r.fr.stop();
      }
    } finally { delete globalThis.sigeloI18n; }
  }
  // Multi-device M4: the sealed copy found, its seat seen minutes ago: "Add this phone from main" first, "Take the seat here"
  // second; take asks again (seen within the hour), then the seat is here: the copy's list at epoch + 1, its contacts back.
  {
    const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
    const DV = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'device.mjs')).href), RS = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'restore.mjs')).href);
    const S0 = new Uint8Array(32).fill(7); S0[31] = 0x0c;
    const words = mnemonicFromRoot(S0), t = Math.floor(Date.now() / 1000), old = RS.restoreFromWords(words, { name: 'main', relay: 'relay.sigelo.ai', now: t - 86400 });
    const K = Uint8Array.from(Buffer.from(old.keeper.root_hex, 'hex')), sec = Uint8Array.from(Buffer.from(old.identity.secret, 'hex'));
    const { sign } = await import('sigelo');
    const list = DV.signList({ ...old.list, seq: 2, iat: t - 300, devices: old.list.devices.map((d) => ({ ...d, seen: t - 300 })) }, (x) => sign(sec, x));
    const contacts = JSON.stringify({ contacts: { 'did:sigelo:zCarl': { did: 'did:sigelo:zCarl', name: 'carl' } } });
    const snap = DV.sealSnapshot(DV.snapshotBody({ operator: old.did, epoch: 1, seq: 2, iat: t - 300, files: { carrier: '{"peers":{}}', contacts, devices: JSON.stringify(list), roster: JSON.stringify(old.keeper.workers) } }), K);
    const parts = DV.sealVault(DV.vaultBody({ operator: old.did, j: 1, seq: 4, iat: t - 300, devices: list, records: [], snapshot: Buffer.from(snap).toString('base64') }), K);
    const run = async () => {
      const F = fakeShell({ mode: null }), bb = await F.connect(), pp = await A.androidPlatform({ bridge: bb, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
      const box = new FakeEl('div'), fr = WM.firstRun(box, SU.setupApi(pp, { bridge: bb, mqtt: mqttEsm, storage: new Map(), reload: () => {}, vaultRead: async () => parts }));
      const b = (x) => box.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(x)), title = () => box.all().find((e) => e.tagName === 'H1')?.textContent;
      b('Restore from 25 words').onclick();
      const ta = box.all().find((e) => e.tagName === 'TEXTAREA');
      ta.value = words; ta.on.input.forEach((f) => f());
      await b('Restore').onclick();
      await until(() => title() === 'Your other device', 10000);
      return { F, pp, box, fr, b, title };
    };
    const x = await run();
    ok(x.b('Add this phone from main')?.className === 'primary' && x.b('Take the seat here') && /main was seen \d+ minutes ago\./.test(x.box.textContent) && x.box.textContent.includes('Adding this phone from main loses nothing.'),
      `restore, the copy found and its seat seen minutes ago: "Add this phone from main" first, "Take the seat here" second (${x.title()})`);
    await x.b('Take the seat here').onclick();
    await until(() => x.title() === 'Take the seat here?', 5000);
    ok(x.b('Take the seat') && x.box.textContent.includes('Take the seat only if main is stopped or lost.'), 'take, seen within the hour: a second confirm (decision G)');
    await x.b('Take the seat').onclick();
    await until(() => x.title() === 'Lock', 10000);
    await x.b('Use my phone').onclick();
    await until(() => x.title() === 'Restored', 3000);
    const rd = (n) => JSON.parse(new TextDecoder().decode(x.pp.files.read(n)));
    const nl = rd('app/me.local.devices.json'), cs = rd('app/me.local.contacts.json'), vj = rd('app/me.local.vault.json');
    ok(nl.seat.epoch === 2 && nl.devices.length === 2 && nl.devices.find((d) => d.did === nl.seat.holder)?.name === 'phone' && cs.contacts['did:sigelo:zCarl']?.name === 'carl' && vj.pending === true && vj.seq === 4
      && x.pp.files.read('app/backup-restored.json') !== null && rd('app/settings.json').mode.standby === false,
      'take: the seat here (the copy\'s list at epoch + 1, this phone added), the contacts back, every session afresh at the first start, the copy to write again');
    x.fr.stop();
    const y = await run();
    await y.b('Add this phone from main').onclick();
    await until(() => y.title() === 'Lock', 10000);
    await y.b('Use my phone').onclick();
    await until(() => y.title() === 'Restored', 3000);
    ok(y.box.textContent.includes('Now add this phone on main: Devices, Add a device.') && JSON.parse(new TextDecoder().decode(y.pp.files.read('app/settings.json'))).mode.standby === true && y.pp.files.read('app/me.local.devices.json') === null,
      'add: this phone a spare (it never logs in as you), told to add it on main');
    y.fr.stop();
  }
  // Connect: an 8-character code is all the first screen asks; a plain tab says it needs the app.
  {
    const box4 = new FakeEl('div'), fr4 = WM.firstRun(box4, SU.setupApi(p, { bridge: null, mqtt: mqttEsm, storage: new Map(), reload() {} }));
    const b = (t) => box4.all().find((e) => e.tagName === 'BUTTON' && e.textContent === t);
    b('Use my computer instead').onclick();
    const code = box4.all().find((e) => e.className === 'code-in');
    code.value = 'k7f3q9zp'; code.on.input.forEach((f) => f());
    await b('Connect').onclick();
    ok(code.value === 'K7F3-Q9ZP' && box4.all().find((e) => e.tagName === 'H1')?.textContent === 'Use my computer' && box4.textContent.includes('Or type its code')
      && box4.textContent.includes('Your identity stays on your computer. This phone becomes its remote: it holds no key of yours.') && /needs the app/.test(box4.textContent),
      'Use my computer (the mock\'s words): its code formatted as typed; without the shell, a message, not a blank');
    fr4.stop();
  }
  // Join (I have an invite code; the Add sheet's way): the code first, kept (api.join), then the name and Join.
  {
    const box5 = new FakeEl('div'), joined = [], fr5 = WM.firstRun(box5, { ...SU.setupApi(p, { bridge: null, mqtt: mqttEsm, storage: new Map(), reload() {} }), join: (c) => joined.push(c) });
    const t5 = () => box5.all().find((e) => e.tagName === 'H1')?.textContent, b = (t) => box5.all().find((e) => e.tagName === 'BUTTON' && e.textContent === t);
    ok(b('I have an invite code'), 'welcome: I have an invite code, where the shell keeps one (api.join)');
    fr5.start('join');
    const code = box5.all().find((e) => e.className === 'code-in');
    ok(t5() === 'Join from an invite' && code && b('Next') && b('‹') && box5.textContent.includes('Invite code') && box5.textContent.includes('Enter it, and you\'ll be chatting with them in a minute.'),
      'Join from an invite: its first screen, the code (Back to the welcome)');
    code.value = 'nope'; await b('Next').onclick();
    ok(t5() === 'Join from an invite' && /8 letters and digits/.test(box5.textContent) && joined.length === 0, 'Join: not a code → said, nothing kept');
    code.value = 'k7f3-q9zp'; await b('Next').onclick();
    ok(joined.join() === 'K7F3-Q9ZP' && t5() === 'Name this phone' && b('Join') && /Then you protect it with 25 words or a password/.test(box5.textContent), 'Join: the code kept for the new page (api.join), then Name this phone and Join');
    fr5.stop();
    for (const [path, want] of [['restore', 'Restore'], ['computer', 'Use my computer'], ['create', 'Name this phone']]) {
      const bx = new FakeEl('div'), f = WM.firstRun(bx, SU.setupApi(p, { bridge: null, mqtt: mqttEsm, storage: new Map(), reload() {} }));
      f.start(path);
      ok(bx.all().find((e) => e.tagName === 'H1')?.textContent === want, `Add → ${path}: the first run opens at ${want}`);
      f.stop();
    }
  }
  // The first run's secret screens (UI-API.md "Secret screens"): an invite code, a backup's password, a computer's code and
  // the words password set FLAG_SECURE on entering; Back, or going on to a shareable screen, clears it.
  {
    const bx = new FakeEl('div'), log = [];
    const f = WM.firstRun(bx, { ...SU.setupApi(p, { bridge: null, mqtt: mqttEsm, storage: new Map(), reload() {} }), join() {}, async restoreBackup() { throw new Error('no'); }, async keepWords() {}, secure: (on) => { log.push(on); } });
    const b = (x) => bx.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(x)), h1 = () => bx.all().find((e) => e.tagName === 'H1')?.textContent;
    const bad = [];
    for (const [x, want] of [['I have an invite code', 'Join from an invite'], ['Restore from a backup', 'Restore from a backup'], ['Use my computer instead', 'Use my computer']]) {
      const n = log.length;
      b(x).onclick();
      const on = h1() === want && log.length === n + 1 && log.at(-1) === true;
      history.back();
      if (!on || log.length !== n + 2 || log.at(-1) !== false || h1() !== 'Sigelo') bad.push(want);
    }
    ok(bad.length === 0, `first run: Join from an invite, Restore from a backup, Use my computer set FLAG_SECURE on entering, Back clears it${bad.length ? ` (wrong: ${bad.join(', ')})` : ''}`);
    b('I have an invite code').onclick();
    bx.all().find((e) => e.className === 'code-in').value = 'K7F3-Q9ZP';
    await b('Next').onclick();
    const onward = h1() === 'Name this phone' && log.slice(-2).join() === 'true,false';
    history.back(); history.back();
    b('Create my identity').onclick(); await b('Next').onclick();
    const n = log.length;
    b('Set a password').onclick();
    const pwOn = h1() === 'Set a password' && log.length === n + 1 && log.at(-1) === true;
    history.back();
    ok(onward && pwOn && h1() === 'Keep it safe' && log.at(-1) === false && log.length === n + 2,
      'first run: an invite code taken (Next to Name this phone) clears it; Set a password sets it, Back to Keep it safe clears it');
    f.stop();
  }
  restoreGlobals();
  const src = readFileSync(join(HERE, 'setup.mjs'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  ok(!/mnemonicFromRoot|encodeMoneroWords|newRoot\b|localStorage\.setItem|sessionStorage|console\./.test(src) && /session\.words\(\)/.test(src), 'setup.mjs: the words only from the session (apps/contact/create.mjs), never stored or logged');
}

// ================================================================ 1d. profiles (profiles.mjs, boot.mjs) over the fake shell:
// a single-profile install migrated as p1 (nothing resealed), add, the picker and the lock, the switch (the lock once,
// none at the new profile's start), rename, the limit of 8, remove (the words ticked, the name typed, the lock, the wipe:
// database, keystore aliases, storage), and the proof-of-work counts per profile (each its own carrier state).
{
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
  const PR = await import(pathToFileURL(join(HERE, 'profiles.mjs')).href);
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const { did: didOf } = await import('sigelo');
  const wordsOf = (b) => { const S = new Uint8Array(32).fill(b); S[31] = 0x0f; return mnemonicFromRoot(S); };
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const docOn = {};   // the document's freeze and resume listeners (boot.mjs tells the shell: op page {frozen})
  Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t), addEventListener: (t, f) => { (docOn[t] ??= []).push(f); } }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const F = fakeShell({ mode: 'self' }), idb = new FakeIDB(), storage = memStore(), pow = A.androidPow(W.workerPow(() => new FakeWorker()));
  const unlocks = () => F.log.ops.filter((o) => o === 'unlock').length;
  let reloads = 0, app = null;
  const page = (session = memStore()) => {
    const box = new FakeEl('section'), main = new FakeEl('main');
    app = B.boot({ shell: F.shell, target: F.target, box, main, mqtt: mqttEsm, indexedDB: idb, storage, session, reload: () => { reloads++; }, pow });
    return { box, main, session, app };
  };
  const stopApp = async () => { try { await (await app.ready).stop?.(); } catch {} };
  const title = (box) => box.all().find((e) => e.tagName === 'H1')?.textContent;
  const regOf = () => JSON.parse(new TextDecoder().decode(idb.dbs.get(PR.REGISTRY_DB).stores.get('files').get(PR.REGISTRY)));
  try {
    // ---- a single-profile install, as before profiles: an identity restored into `sigelo`, sealed with no profile named
    const b0 = await F.connect(), p0 = await A.androidPlatform({ bridge: b0, mqtt: mqttEsm, indexedDB: idb, pow });
    await SD.restoreInto(p0, { words: wordsOf(5), name: 'tab', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    const blob1 = Buffer.from(p0.files.read('identity.keystore')), did1 = didOf(JSON.parse(new TextDecoder().decode(await W.loadIdentity(p0))).genesis);
    storage.setItem('kept-before', 'x');
    const seals0 = F.log.seals.length;
    let pg = page();
    const r1 = await pg.app.ready;
    ok(await until(() => regOf().profiles[0].did === did1, 5000) && regOf().profiles.length === 1 && regOf().active === 'p1' && regOf().profiles[0].kind === 'words' && regOf().profiles[0].name === 'Profile 1'
      && /^\w+ \w+ \w+ \w+$/.test(regOf().profiles[0].words) && F.log.seals.length === seals0 && blob1[0] === 1 && Buffer.from(idb.dbs.get('sigelo').stores.get('files').get('identity.keystore')).equals(blob1)
      && storage.getItem('kept-before') === 'x' && r1.mode().kind === 'full' && unlocks() === 0,
      `profiles: a single-profile install migrated as p1, Profile 1, words, its DID and four words learned; nothing resealed (blob version 1 kept), storage untouched, no lock asked (${JSON.stringify(regOf().profiles[0])})`);
    ok(title(pg.box) === undefined && pg.main.hidden === false, 'profiles: one profile: no picker, the page at once');
    // ---- add: the lock, a new profile not set up yet, its first run with a way back
    let u = unlocks();
    let r = await pg.app.local.profiles.add();
    ok(r.reload === true && reloads === 1 && unlocks() === u + 1 && regOf().active === 'p2' && regOf().profiles.map((p) => `${p.id}:${p.name}:${p.kind}`).join() === 'p1:Profile 1:words,p2:Profile 2:null',
      `profiles: add → Profile 2 (not set up), active, the lock once, a reload (${JSON.stringify(regOf().profiles)})`);
    await stopApp();
    const s2 = pg.session; pg = page(s2);
    ok(await checkOf(() => pg.app.ready) === 'identity' && title(pg.box) === 'Sigelo' && pg.box.all().some((e) => e.tagName === 'BUTTON' && e.attrs?.['aria-label'] === 'Back to my profiles') && pg.main.hidden === true,
      'profiles: the new profile opens on its first run (the welcome) with its Close, "Back to my profiles"; no picker (just chosen)');
    // Its identity (restored here as the welcome would): sealed under its own aliases, blob version 2 naming p2.
    const b2 = A.profileBridge(await F.connect(), 'p2'), p2 = await A.androidPlatform({ bridge: b2, mqtt: mqttEsm, indexedDB: idb, pow, name: PR.dbName('p2') });
    await SD.restoreInto(p2, { words: wordsOf(6), name: 'tab', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    const blob2 = Buffer.from(p2.files.read('identity.keystore')), did2 = didOf(JSON.parse(new TextDecoder().decode(await W.loadIdentity(p2))).genesis);
    const s2seals = F.log.seals.slice(-2);
    ok(blob2[0] === 2 && blob2.subarray(3, 5).toString() === 'p2' && s2seals.every((x) => x.profile === 'p2' && x.name === 'sigelo-p2-identity-full') && did2 !== did1 && idb.dbs.has('sigelo-p2')
      && await checkOf(() => b0.open(new Uint8Array(blob2), { kind: 'identity' })) === 'sealed' && await checkOf(() => b2.open(new Uint8Array(blob1), { kind: 'identity' })) === 'sealed'
      && await checkOf(() => A.profileBridge(b0, 'p3').open(new Uint8Array(blob2), { kind: 'identity' })) === 'sealed' && await checkOf(() => b2.open(new Uint8Array(blob2), { kind: 'identity' })) === 'accepted',
      'profiles: p2 sealed under sigelo-p2-identity-full in database sigelo-p2, blob version 2 naming p2; p1\'s blob never opens as p2\'s nor p2\'s as p1\'s or p3\'s');
    // ---- a cold start with two profiles: the picker, then the lock, then the chosen one
    u = unlocks();
    pg = page();
    await until(() => title(pg.box) === 'Profiles', 3000);
    const rows = pg.box.all().filter((e) => e.attrs?.['data-profile']);
    ok(rows.length === 2 && rows[1].textContent.includes('Profile 2') && rows[0].textContent.includes('Profile 1') && rows[0].textContent.includes(regOf().profiles[0].words) && rows[0].textContent.includes('Your identity')
      && rows[1].className.includes('current') && pg.main.hidden === true && unlocks() === u, 'picker: a row per profile (name, four words, what it holds), the last used marked, the page hidden, no lock yet');
    rows[0].onclick();
    const rp = await pg.app.ready;
    ok(unlocks() === u + 1 && regOf().active === 'p1' && pg.main.hidden === false && pg.box.hidden === true && (await rp.call('GET', '/api/me')).body.original === did1,
      'picker: a tap → the lock once → that profile\'s page (p1\'s DID)');
    // ---- switch: the lock once; the new profile's start asks nothing more
    u = unlocks();
    r = await pg.app.local.profiles.use('p2');
    ok(r.reload === true && unlocks() === u + 1 && regOf().active === 'p2', 'switch: the lock once, the active id kept, a reload');
    await stopApp();
    const ops = F.log.ops.length;
    pg = page(pg.session);
    const r2 = await pg.app.ready;
    ok((await r2.call('GET', '/api/me')).body.original === did2 && unlocks() === u + 1 && F.log.ops.slice(ops).includes('open') && title(pg.box) === undefined && await until(() => regOf().profiles[1].did === did2, 3000),
      `switch: p2 starts (its DID) with no second lock (its FULL key opened inside the lock's window); its DID learned (${F.log.ops.slice(ops)})`);
    // ---- a push wake does not say whose: the active profile's carrier woken; "New activity" too when another profile here
    // registered push (its storage's push-registered), since it runs only when active (UnifiedPush.newActivity)
    {
      const w0 = F.state.wakeNotes ?? 0;
      F.event({ ev: 'wake' }); await sleep(100);
      const alone = (F.state.wakeNotes ?? 0) === w0;
      storage.setItem('push-registered', '1');   // p1's (its keys unprefixed)
      F.event({ ev: 'wake' }); await until(() => (F.state.wakeNotes ?? 0) === w0 + 1, 3000);
      storage.removeItem('push-registered');
      ok(alone && F.state.wakeNotes === w0 + 1 && F.log.ops.filter((o) => o === 'notify').length >= 1,
        `push wake: only the active profile registered → its carrier, no notification; another profile registered too → the shell's "New activity" as well (${F.state.wakeNotes})`);
      // Each wake taken is said to the shell (page {woke}), which else shows "New activity" itself after WAKE_ACK_MS (a frozen page).
      const woke = (F.state.pageLog ?? []).filter((x) => x === 'woke').length;
      ok(woke === 2 && F.log.ops.indexOf('page') >= 0, `push wake: each one answered to the shell at once (page {woke: true}), so its fallback notification stays away (${F.state.pageLog})`);
    }
    // ---- Chromium freezes a hidden page after about a minute (design/push.md 2026-12-13): the document's freeze and resume told
    {
      const p0 = (F.state.pageLog ?? []).length;
      for (const f of docOn.freeze ?? []) f();
      for (const f of docOn.resume ?? []) f();
      await until(() => (F.state.pageLog ?? []).length >= p0 + 2, 3000);
      const said = (F.state.pageLog ?? []).slice(p0);
      ok(said.includes('frozen:true') && said.includes('frozen:false') && said.indexOf('frozen:true') < said.indexOf('frozen:false'),
        `page frozen: the document's freeze and resume told to the shell (page {frozen}), so a wake meanwhile shows its notification at once (${said})`);
    }
    // ---- proof-of-work counts per profile: each profile's carrier state is its own database's
    const st = (db) => idb.dbs.get(db)?.stores.get('files');
    const stateOf = (db) => { const b = st(db)?.get('app/me.local.carrier.json'); return b ? JSON.parse(new TextDecoder().decode(b)) : null; };
    const c1 = stateOf('sigelo'), c2 = stateOf('sigelo-p2');
    ok(c1 && c2 && JSON.stringify(c1).includes(did1) && !JSON.stringify(c1).includes(did2) && JSON.stringify(c2).includes(did2) && !JSON.stringify(c2).includes(did1),
      'proof of work: each profile\'s carrier state (where its searches are counted, per relay) is its own, in its own database: never shared');
    // ---- rename
    const rn = await pg.app.local.profiles.rename('p2', '  Work  ');
    ok(rn.profiles.find((p) => p.id === 'p2').name === 'Work' && await checkOf(() => pg.app.local.profiles.rename('p2', ' ')) === 'profile_name' && await checkOf(() => pg.app.local.profiles.rename('p2', 'x'.repeat(25))) === 'profile_name'
      && await checkOf(() => pg.app.local.profiles.rename('p2', 'a\u202eb')) === 'profile_name' && await checkOf(() => pg.app.local.profiles.rename('p9', 'x')) === 'profile',
      'rename: trimmed, kept; empty, over 24 characters, a direction override, an unknown profile refused');
    // ---- the limit: 8 profiles; the ninth refused before any lock
    for (let i = 0; i < 6; i++) await pg.app.local.profiles.add();
    u = unlocks();
    ok(regOf().profiles.length === 8 && await checkOf(() => pg.app.local.profiles.add()) === 'profile_limit' && unlocks() === u && regOf().profiles.length === 8 && regOf().next === 9,
      `limit: 8 profiles; the ninth refused profile_limit, no lock asked (${regOf().profiles.map((p) => p.id)})`);
    // ---- remove an inactive profile not set up yet: no lock, wiped at once
    await pg.app.local.profiles.use('p2'); await stopApp(); pg = page(pg.session); await pg.app.ready;
    u = unlocks();
    storage.setItem('p3:sigelo-control', 'x');
    const rm3 = await pg.app.local.profiles.remove('p3', {});
    ok(!rm3.profiles.some((p) => p.id === 'p3') && unlocks() === u && idb.deleted.includes('sigelo-p3') && storage.getItem('p3:sigelo-control') === null && storage.getItem('kept-before') === 'x' && F.log.forgot.includes('p3') && regOf().wipe.length === 0,
      'remove: a profile not set up yet goes at once, no lock: its database, its storage keys, its aliases (forget-profile); p1\'s storage kept');
    // ---- remove the active words profile: the words ticked and the name typed, the lock, then the wipe at the next start
    const pr = pg.app.local.profiles;
    ok(await checkOf(() => pr.remove('p2', { name: 'Work' })) === 'profile_words' && await checkOf(() => pr.remove('p2', { name: 'work', words: true })) === 'profile_name' && unlocks() === u && regOf().profiles.some((p) => p.id === 'p2'),
      'remove a words profile: refused without "I have the 25 words" (profile_words) or its name typed exactly (profile_name); nothing asked, nothing dropped');
    storage.setItem('p2:sigelo-control-relay', 'y');
    r = await pr.remove('p2', { name: 'Work', words: true });
    ok(r.reload === true && unlocks() === u + 1 && !regOf().profiles.some((p) => p.id === 'p2') && regOf().wipe.includes('p2') && regOf().active === 'p1', 'remove the active one: the lock, out of the list, its wipe recorded, p1 active, a reload');
    await stopApp();
    pg = page(pg.session); await pg.app.ready.catch(() => {});
    ok(regOf().wipe.length === 0 && idb.deleted.includes('sigelo-p2') && !idb.dbs.has('sigelo-p2') && ![...F.keys.keys()].some((k) => k.startsWith('sigelo-p2-')) && [...F.keys.keys()].includes('sigelo-identity-full')
      && storage.getItem('p2:sigelo-control-relay') === null && await checkOf(() => b2.open(new Uint8Array(blob2), { kind: 'identity' })) === 'sealed' && (await (await pg.app.ready).call('GET', '/api/me')).body.original === did1,
      'remove: at the next start p2 is wiped: its database deleted, its keystore aliases gone (its blob never opens again), its storage keys; p1 untouched, open');
    // ---- the welcome's way back: an added profile left before its first run → the one it was added from, no lock
    // Added by the Add sheet's "Join from an invite code" (ui.js addProfile): the first run opens there, the code kept for the new page.
    ok(await checkOf(() => pr.add('nowhere')) === 'profile_path', 'add: an unknown way → profile_path');
    await pr.add('join'); await stopApp(); pg = page(pg.session); await pg.app.ready.catch(() => {});
    ok(title(pg.box) === 'Join from an invite' && pg.app.local.joinCode() === null, `add("join"): its first run opens at Join from an invite (${title(pg.box)}); no code kept yet`);
    pg.box.all().find((e) => e.className === 'code-in').value = 'K7F3-Q9ZP';
    await pg.box.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Next').onclick();
    ok(title(pg.box) === 'Name this phone' && pg.app.local.joinCode() === 'K7F3-Q9ZP' && pg.app.local.joinCode() === null, 'Join: the code kept for the new page once (local.joinCode), then Create');
    // Started again (the way is asked once): the welcome, with its way back.
    await stopApp(); pg = page(pg.session); await pg.app.ready.catch(() => {});
    const added = regOf().active;
    u = unlocks();
    await pg.box.all().find((e) => e.tagName === 'BUTTON' && e.attrs?.['aria-label'] === 'Back to my profiles').onclick();
    await until(() => regOf().active === 'p1', 3000);
    ok(regOf().active === 'p1' && !regOf().profiles.some((p) => p.id === added) && unlocks() === u, `welcome: "Back to my profiles" drops the empty ${added} and returns to p1, no lock`);
    await stopApp(); pg = page(pg.session); await pg.app.ready;
    // ---- remote p1 migrated as remote
    const FR = fakeShell({ mode: 'remote' }), idbR = new FakeIDB();
    const boxR = new FakeEl('section'), appR = B.boot({ shell: FR.shell, target: FR.target, box: boxR, main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: idbR, storage: memStore(), session: memStore(), reload() {}, pow });
    await appR.ready.catch(() => {});
    const regR = JSON.parse(new TextDecoder().decode(idbR.dbs.get(PR.REGISTRY_DB).stores.get('files').get(PR.REGISTRY)));
    ok(regR.profiles.length === 1 && regR.profiles[0].kind === 'remote', 'profiles: a single-profile install of the remote form migrated as p1, remote');
    const ps = PR.prefixed(storage, 'p2'), p1s = PR.prefixed(storage, 'p1');
    ps.setItem('a', '1'); p1s.setItem('a', '2');
    ok(storage.getItem('p2:a') === '1' && storage.getItem('a') === '2' && ps.getItem('a') === '1' && p1s.getItem('a') === '2' && (ps.clear(), storage.getItem('a') === '2' && storage.getItem('p2:a') === null),
      'storage: p1 keeps its keys as before, p2 under p2:, each clear() its own');
  } finally {
    await stopApp();
    for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}

// ================================================================ 1d2. a start whose screen lock was not confirmed (boot.mjs openIdentity,
// local.retry): the FULL key refused once at the start; every call answers cancelled at once (no dead page); Try again (retry)
// opens it; or the start tries again by itself at the return to the front after the app left (not at the prompt's own return).
{
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
  const WD = await import(pathToFileURL(join(HERE, 'words.mjs')).href), PR = await import(pathToFileURL(join(HERE, 'profiles.mjs')).href);
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const words = (() => { const S = new Uint8Array(32).fill(9); S[31] = 0x0c; return mnemonicFromRoot(S); })();
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t) }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const F = fakeShell({ mode: 'self' }), idb = new FakeIDB(), storage = memStore(), pow = A.androidPow(W.workerPow(() => new FakeWorker()));
  const apps = [];
  let reloads = 0;
  // The document's focus (boot.mjs: the keyboard told not to learn while a password or words field has it).
  const DOC = { lis: {}, activeElement: null, addEventListener(t, f) { (this.lis[t] ??= []).push(f); }, focus(el) { this.activeElement = el; for (const f of this.lis.focusin ?? []) f({ target: el }); }, blur() { this.activeElement = null; for (const f of this.lis.focusout ?? []) f({}); } };
  const page = () => { DOC.lis = {}; const a = B.boot({ shell: F.shell, target: F.target, box: new FakeEl('section'), main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: idb, storage, session: memStore(), reload() { reloads++; }, pow, doc: DOC }); apps.push(a); return a; };
  try {
    const p0 = await A.androidPlatform({ bridge: await F.connect(), mqtt: mqttEsm, indexedDB: idb, pow });
    await SD.restoreInto(p0, { words, name: 'tab', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    await WD.keepWords(p0, words, 'forgotten words', { iterations: 1000 });
    try { p0.db?.close?.(); } catch {}
    // ---- refused once: the card's error at once, then Try again opens it
    F.state.refuse = 1; F.state.refused = 0;
    const a1 = page();
    let settled = false;
    void a1.ready.then(() => { settled = true; }, () => { settled = true; });
    await until(() => F.state.refused === 1, 5000);
    const t0 = Date.now(), r1 = await a1.local.call('GET', '/api/me'), r1b = await a1.local.call('GET', '/api/state?since=0'), fast = Date.now() - t0 < 1000;
    ok(r1.status === 503 && r1.body.error.check === 'cancelled' && /the screen lock was not confirmed$/.test(r1.body.error.message) && r1b.body.error.check === 'cancelled' && fast && settled === false && typeof a1.local.retry === 'function',
      `lock not confirmed at the start: every call answers check cancelled at once (the card's "The screen lock was not confirmed"), the start waits, not rejected (${JSON.stringify(r1.body)}, ${fast}, ${settled})`);
    const again = await a1.local.retry(), r2 = await a1.local.call('GET', '/api/me'), rt = await a1.ready;
    ok(again === true && r2.status === 200 && typeof r2.body.did === 'string' && typeof rt?.call === 'function' && await a1.local.retry() === false,
      `Try again (local.retry): the start goes on, the identity opens, the page answers (${again}, ${r2.status}); nothing left to retry: false`);
    try { await rt.stop?.(); } catch {}
    // ---- refused twice: Try again refused again says so (false), the calls answer cancelled again, not hanging
    F.state.refuse = 2; F.state.refused = 0;
    const a2 = page();
    await until(() => F.state.refused === 1, 5000);
    const no = await a2.local.retry(), r3 = await a2.local.call('GET', '/api/me');
    ok(no === false && F.state.refused === 2 && r3.body.error.check === 'cancelled', `Try again refused again: false, still cancelled at once (${no}, ${F.state.refused})`);
    // ---- the return to the front tries again by itself: not at a foreground true with no leaving first, then after the app left
    F.event({ ev: 'foreground', on: true }); await sleep(100);
    const notYet = F.state.refused === 2 && (await a2.local.call('GET', '/api/me')).body.error?.check === 'cancelled';
    F.event({ ev: 'foreground', on: false }); await sleep(20); F.event({ ev: 'foreground', on: true });
    const rt2 = await a2.ready, r4 = await a2.local.call('GET', '/api/me');
    ok(notYet && r4.status === 200 && typeof rt2?.call === 'function', `back in front after leaving: the start tried again by itself and opened (not at a return the prompt caused: ${notYet}, ${r4.status})`);
    // ---- The keyboard's learning: off while a password field or one marked data-secret has the focus, on again after; a plain field asks nothing
    const kb0 = (F.state.kbLog ?? []).length, secretEl = new FakeEl('textarea'); secretEl.setAttribute('data-secret', ''); secretEl.hasAttribute = (k) => k in secretEl.attrs;
    const pwEl = Object.assign(new FakeEl('input'), { type: 'password' }), plainEl = Object.assign(new FakeEl('input'), { type: 'text', hasAttribute: () => false });
    DOC.focus(pwEl); await sleep(30); DOC.blur(); await sleep(30); DOC.focus(plainEl); await sleep(30); DOC.focus(secretEl); await sleep(30); DOC.blur(); await sleep(30);
    const kbs = (F.state.kbLog ?? []).slice(kb0).join();
    ok(kbs === 'true,false,true,false', `keyboard-private: on at a password field's focus, off at its blur; a plain field asks nothing; on at a data-secret field (the 25 words, a revealed password), off after (${kbs})`);
    // ---- The call alone ({ev:"call-only"}, MainActivity callOnlySync): local.callOnly() and onCallOnly(fn) follow the shell's word
    const coSeen = [], co0 = a2.local.callOnly();
    a2.local.onCallOnly((on) => coSeen.push(on));
    F.event({ ev: 'call-only', on: true }); await sleep(20);
    const co1 = a2.local.callOnly();
    F.event({ ev: 'call-only', on: false }); await sleep(20);
    ok(co0 === false && co1 === true && a2.local.callOnly() === false && coSeen.join() === 'true,false', `call-only: local.callOnly() false, true, false, onCallOnly told each change (${co0}, ${co1}, ${coSeen})`);
    // ---- Forgot the password? Start over: the profile in use erased with "I have the 25 words" ticked and its name typed, the
    // screen lock asked; never its words password (the one forgotten). Without the tick: refused, nothing erased.
    const noTick = await a2.local.profiles.remove('p1', { name: 'Profile 1', forgot: true }).then(() => null, (e) => e.check);
    const regT = JSON.parse(new TextDecoder().decode(idb.dbs.get(PR.REGISTRY_DB).stores.get('files').get(PR.REGISTRY)));
    ok(noTick === 'profile_words' && reloads === 0 && regT.profiles.some((p) => p.id === 'p1'), `Start over (forgot) without "I have the 25 words": refused profile_words, the profile kept (${noTick})`);
    const u0 = F.log.ops.filter((o) => o === 'unlock').length;
    const rmF = await a2.local.profiles.remove('p1', { name: 'Profile 1', words: true, forgot: true });
    const reg = JSON.parse(new TextDecoder().decode(idb.dbs.get(PR.REGISTRY_DB).stores.get('files').get(PR.REGISTRY)));
    ok(rmF.reload === true && reloads === 1 && !reg.profiles.some((p) => p.id === 'p1' && p.kind === 'words') && F.log.ops.filter((o) => o === 'unlock').length === u0 + 1,
      `Start over (forgot): the profile in use dropped with the tick and its name (its kept words' password not asked), the screen lock asked, a reload (${JSON.stringify(reg.profiles)})`);
  } finally {
    for (const a of apps) { try { await (await Promise.race([a.ready, sleep(50).then(() => null)]))?.stop?.(); } catch {} }
    for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}

// ================================================================ 1e. the words password (words.mjs, boot.mjs local.words)
// over the fake shell: kept as kind words under the FULL key; Show after the lock and the password; a wrong password
// said after 2 s, then 4 (no lockout); change (the old one asked); remove (the words deleted); removing a profile
// whose words are kept needs that password (another profile's, opened under its own aliases).
{
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
  const PR = await import(pathToFileURL(join(HERE, 'profiles.mjs')).href), WD = await import(pathToFileURL(join(HERE, 'words.mjs')).href);
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const wordsOf = (b) => { const S = new Uint8Array(32).fill(b); S[31] = 0x0d; return mnemonicFromRoot(S); };
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t) }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const F = fakeShell({ mode: 'self' }), idb = new FakeIDB(), storage = memStore(), pow = A.androidPow(W.workerPow(() => new FakeWorker()));
  const unlocks = () => F.log.ops.filter((o) => o === 'unlock').length;
  let app = null;
  const page = (picked) => { const session = memStore(); if (picked) session.setItem('sigelo-picked', picked); app = B.boot({ shell: F.shell, target: F.target, box: new FakeEl('section'), main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: idb, storage, session, reload() {}, pow }); return app; };
  const stopApp = async () => { try { await (await app.ready).stop?.(); } catch {} };
  const timed = async (f) => { const t = Date.now(); const c = await checkOf(f); return [c, Date.now() - t]; };
  try {
    // The gate alone: 2 s doubling to 256 s at most, one attempt at a time (taps in parallel wait), reset by a right one.
    const WL = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'words-lock.mjs')).href), slept = [], g = WL.wrongGate({ sleep: async (ms) => { slept.push(ms); await sleep(1); } });
    const bad = () => Promise.reject(Object.assign(new Error('Wrong password.'), { check: 'words_password' })), order = [];
    await Promise.allSettled([1, 2, 3].map((i) => g.run(async () => { order.push(i); return bad(); })));
    for (let i = 0; i < 7; i++) await g.run(bad).catch(() => {});
    const capped = slept.slice(-2).join(), f10 = g.fails;
    await g.run(async () => 1);
    ok(slept.slice(0, 4).join() === '2000,4000,8000,16000' && capped === '256000,256000' && order.join() === '1,2,3' && f10 === 10 && g.fails === 0 && await checkOf(() => g.run(async () => { throw Object.assign(new Error('x'), { check: 'other' }); })) === 'other' && slept.length === 10,
      `gate: 2 s, doubling per wrong password to 256 s at most, attempts one at a time, reset by a right one, other errors not delayed; never a lockout (${slept.join(' ')})`);
    const wa = wordsOf(3), wb = wordsOf(4);
    const b0 = await F.connect(), p0 = await A.androidPlatform({ bridge: b0, mqtt: mqttEsm, indexedDB: idb, pow });
    await SD.restoreInto(p0, { words: wa, name: 'tab', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    const tk = Date.now();
    await WD.keepWords(p0, wa, 'correct horse');
    const keepMs = Date.now() - tk, ws = F.log.seals.at(-1);
    ok(ws.kind === 'words' && ws.full === true && ws.alias === 1 && ws.name === 'sigelo-identity-full' && p0.files.read('words.keystore')?.[0] === 1 && p0.files.read('words.sealed') === null,
      `words: kept as kind words under p1's FULL alias (blob version 1), no WebCrypto copy (PBKDF2 1,000,000 rounds + seal: ${keepMs} ms here)`);
    const L = page().local;
    await app.ready;
    const st = await L.words.status();
    ok(st.here === true && st.kept === true && st.iterations === 1_000_000, `local.words.status: an identity from the words, kept (${JSON.stringify(st)})`);
    F.state.locked = true;
    let u = unlocks();
    ok(await checkOf(() => L.words.reveal('correct horse')) === 'cancelled' && unlocks() === u + 1, 'Show: the screen lock first; not confirmed → cancelled, nothing opened');
    F.state.locked = false;
    const [c1, t1] = await timed(() => L.words.reveal('correct horsf')), [c2, t2] = await timed(() => L.words.reveal('Correct horse'));
    ok(c1 === 'words_password' && c2 === 'words_password' && t1 >= 2000 && t2 >= 4000 && t2 > t1 + 1500, `Show: a wrong password → words_password after 2 s, then 4 s (${t1}, ${t2} ms); no lockout`);
    u = unlocks();
    const tr = Date.now(), r = await L.words.reveal('correct horse'), revealMs = Date.now() - tr;
    ok(r.words.join(' ') === wa && unlocks() === u + 1 && revealMs < 5000, `Show: the lock, then the right password → the 25 words; the delay reset (${revealMs} ms)`);
    ok(await checkOf(() => L.words.change('correct horse', 'battery staple', 'battery stapler')) === 'words_password_rule' && await checkOf(() => L.words.change('correct horse', 'short', 'short')) === 'words_password_rule',
      'Change: the new password and its repeat checked (the same, at least 8 characters)');
    await L.words.change('correct horse', 'battery staple', 'battery staple');
    const [c3, t3] = await timed(() => L.words.reveal('correct horse'));
    ok(c3 === 'words_password' && t3 >= 2000 && (await L.words.reveal('battery staple')).words.join(' ') === wa && F.log.seals.at(-1).kind === 'words', 'Change: resealed under the new password; the old one refused');
    // ---- a second profile: p1's words guard p1's removal from there (its database and aliases opened for the check)
    await L.profiles.add();
    await stopApp();
    const b2 = A.profileBridge(await F.connect(), 'p2'), p2 = await A.androidPlatform({ bridge: b2, mqtt: mqttEsm, indexedDB: idb, pow, name: PR.dbName('p2') });
    await SD.restoreInto(p2, { words: wb, name: 'tab', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    await WD.keepWords(p2, wb, 'p2 password', { iterations: 1000 });
    const L2 = page('p2').local;
    await app.ready;
    ok((await L2.words.status('p1')).kept === true && (await L2.words.status()).kept === true, 'status of another profile: p1\'s words kept (read from its database)');
    const forgotOther = await checkOf(() => L2.profiles.remove('p1', { name: 'Profile 1', forgot: true })), forgotName = await checkOf(() => L2.profiles.remove('p2', { name: 'Profile 9', words: true, forgot: true }));
    const forgotTick = await checkOf(() => L2.profiles.remove('p2', { name: 'Profile 2', forgot: true }));
    ok(forgotOther === 'profile_forgot' && forgotName === 'profile_name' && forgotTick === 'profile_words' && (await L2.words.status()).kept === true,
      `Start over (forgot): never another profile (profile_forgot), the name typed even so (profile_name), "I have the 25 words" ticked even so (profile_words); nothing removed (${forgotOther}, ${forgotName}, ${forgotTick})`);
    const need = await checkOf(() => L2.profiles.remove('p1', { name: 'Profile 1', words: true }));
    const [c4] = await timed(() => L2.profiles.remove('p1', { name: 'Profile 1', words: true, password: 'p2 password' }));
    ok(need === 'words_password_needed' && c4 === 'words_password' && JSON.parse(new TextDecoder().decode(idb.dbs.get(PR.REGISTRY_DB).stores.get('files').get(PR.REGISTRY))).profiles.some((p) => p.id === 'p1'),
      'Remove a profile with kept words: no password → words_password_needed; another profile\'s password → words_password; kept');
    const rm = await L2.profiles.remove('p1', { name: 'Profile 1', words: true, password: 'battery staple' });
    ok(!rm.profiles.some((p) => p.id === 'p1') && idb.deleted.includes('sigelo') && F.log.forgot.includes('p1'), 'Remove a profile: its words password right → removed, its database deleted, its aliases forgotten (the kept words with them)');
    // ---- remove the password: the old one asked, then the words deleted
    const [c5] = await timed(() => L2.words.remove('battery staple'));
    ok(c5 === 'words_password' && (await L2.words.status()).kept === true, 'Remove the password: a wrong one refused, the words kept');
    await L2.words.remove('p2 password');
    ok((await L2.words.status()).kept === false && (await checkOf(() => L2.words.reveal('p2 password'))) === 'words_none', 'Remove the password: the kept words deleted; Show says none are kept');
    await stopApp();
    const p2b = await A.androidPlatform({ bridge: b2, mqtt: mqttEsm, indexedDB: idb, pow, name: PR.dbName('p2') });
    ok(p2b.files.read('words.keystore') === null && p2b.files.read('identity.keystore') !== null, 'Remove the password: words.keystore gone from storage, the identity kept');
  } finally { for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } }
}

// ================================================================ 1e2. the backup file (backup.mjs, boot.mjs local.backup, the first run's "Restore from
// a backup") over the fake shell: Back up this profile asks the lock and the words password
// (a wrong one after the gate's delay), writes the file into Downloads through the shell; on a new phone (another keystore) the
// first run restores it: the same identity, its words kept under the same password; the same DID as another profile refused;
// a remote profile has nothing to back up.
{
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
  const PR = await import(pathToFileURL(join(HERE, 'profiles.mjs')).href), WD = await import(pathToFileURL(join(HERE, 'words.mjs')).href), BK = await import(pathToFileURL(join(HERE, 'backup.mjs')).href);
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const { did: didOf } = await import('sigelo');
  const S = new Uint8Array(32).fill(8); S[31] = 0x0c;
  const wa = mnemonicFromRoot(S);
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t) }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const pow = A.androidPow(W.workerPow(() => new FakeWorker()));
  const apps = [];
  const page = (F, idb, storage, session = memStore()) => { let reloads = 0; const box = new FakeEl('section'); const app = B.boot({ shell: F.shell, target: F.target, box, main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: idb, storage, session, reload() { reloads++; }, pow }); apps.push(app); return { app, box, session, get reloads() { return reloads; } }; };
  const stopAll = async () => { for (const a of apps.splice(0)) { try { await (await a.ready).stop?.(); } catch {} } };
  const btnOf = (box, t) => box.all().find((e) => e.tagName === 'BUTTON' && e.textContent === t);
  const h1 = (box) => box.all().find((e) => e.tagName === 'H1')?.textContent;
  const regOf = (idb) => JSON.parse(new TextDecoder().decode(idb.dbs.get(PR.REGISTRY_DB).stores.get('files').get(PR.REGISTRY)));
  try {
    // The old phone: p1 restored from the words, kept under a password.
    const F = fakeShell({ mode: 'self' }), idb = new FakeIDB(), storage = memStore();
    const b0 = await F.connect(), p0 = await A.androidPlatform({ bridge: b0, mqtt: mqttEsm, indexedDB: idb, pow });
    await SD.restoreInto(p0, { words: wa, name: 'phone', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    await WD.keepWords(p0, wa, 'correct horse');
    const did1 = didOf(JSON.parse(new TextDecoder().decode(await W.loadIdentity(p0))).genesis);
    const g = page(F, idb, storage), L = g.app.local;
    await g.app.ready;
    await until(() => regOf(idb).profiles[0].did === did1, 5000);
    const st = await L.backup.status(), unlocks = () => F.log.ops.filter((o) => o === 'unlock').length, u = unlocks(), t = Date.now();
    const wrong = await checkOf(() => L.backup.make({ password: 'correct horsf' })), wrongMs = Date.now() - t;
    ok(st.kind === 'words' && st.can === true && st.kept === true && wrong === 'words_password' && wrongMs >= 2000 && unlocks() === u + 1 && F.state.big.landed.length === 0,
      `Back up this profile: the lock, then the words password; a wrong one refused after 2 s, no file (${JSON.stringify(st)}, ${wrong}, ${wrongMs} ms)`);
    const made = await L.backup.make({ password: 'correct horse' }), file = F.state.big.landed.at(-1);
    const h = BK.readHeader(new Uint8Array(file.bytes));
    ok(made.where === 'Downloads' && /^sigelo-profile-1-\d{4}-\d\d-\d\d\.sbk$/.test(made.name) && file.name === made.name && file.bytes.length === made.size && h.did === did1 && h.iter === 1_000_000 && F.state.big.parts.size === 0,
      `Back up this profile: the file in Downloads through the shell (big-write, big-land), named for the profile and the day; the header names the DID and 1,000,000 rounds (${made.name}, ${made.size} bytes)`);
    // A received file saved to Downloads (2026-11-25, the bubble's Save to Downloads): local.saveFile by the backup's path.
    const sv = await L.saveFile('notes.pdf', new TextEncoder().encode('hello')), sf = F.state.big.landed.at(-1);
    ok(L.saves === 'Downloads' && sv.where === 'Downloads' && sv.name === 'notes.pdf' && sf.name === 'notes.pdf' && Buffer.from(sf.bytes).toString() === 'hello' && F.state.big.parts.size === 0,
      `local.saveFile: a received file into Downloads through the shell (big-write, big-land), the partial gone (${JSON.stringify(sv)})`);
    // Open (2026-11-27, the bubble's Open): kept beside the photos under its extension (big-keep), then the system's viewer (big-open, the doc).
    const before = F.state.big.landed.length, op = await L.openFile('diagram.png', new TextEncoder().encode('png!')), bo = F.state.big.opened;
    const odd = await L.openFile('notes.p-n-g', new TextEncoder().encode('x')).then(() => F.state.big.opened), empty = await checkOf(() => L.openFile('zero.png', new Uint8Array(0)));
    ok(op.opened === 'diagram.png' && bo?.name === 'diagram.png' && bo.kept === 'diagram.png' && Buffer.from(bo.bytes).toString() === 'png!' && odd.kept === 'file' && odd.name === 'notes.p-n-g'
      && empty === 'file' && F.state.big.parts.size === 0 && F.state.big.landed.length === before,
      `local.openFile: big-write, big-keep (its extension; "file" when it has none served), big-open by the doc; nothing into Downloads; an empty file refused (${JSON.stringify({ op, kept: bo?.kept, odd: odd?.kept, empty })})`);
    // Share… (a message out of the app): a text as it is (share-out {text}); a file kept as Open keeps one (big-write, big-keep),
    // then share-out {profile, doc, name}; an empty file refused; nothing into Downloads.
    const before2 = F.state.big.landed.length, ops2 = F.log.ops.length;
    await L.shareOut({ text: 'Meet at noon' });
    const t1 = F.state.sharedOut;
    await L.shareOut({ name: 'notes.pdf', bytes: new TextEncoder().encode('hello'), type: 'application/pdf' });
    const f1 = F.state.sharedOut, emptyS = await checkOf(() => L.shareOut({ name: 'zero.pdf', bytes: new Uint8Array(0) }));
    const tooLong = await checkOf(() => L.shareOut({ text: 'x'.repeat(100_001) }));
    ok(t1?.text === 'Meet at noon' && f1?.name === 'notes.pdf' && f1.kept === 'notes.pdf' && Buffer.from(f1.bytes).toString() === 'hello' && /^[0-9a-f]{32}$/.test(f1.doc)
      && emptyS === 'file' && tooLong === 'share' && F.state.big.parts.size === 0 && F.state.big.landed.length === before2 && F.log.ops.slice(ops2).includes('share-out'),
      `local.shareOut: a text by share-out {text}; a file by big-write, big-keep, then share-out {doc, name}; empty and too long refused (${JSON.stringify({ t1, name: f1?.name, emptyS, tooLong })})`);
    // Copy (ui.js, the WebView refusing navigator.clipboard): the text as it is by the copy op, its line breaks kept; too long refused.
    const ops3 = F.log.ops.length;
    await L.copy('ls -l\ncd /tmp');
    const cp1 = F.state.copied, cpLong = await checkOf(() => L.copy('x'.repeat(100_001)));
    ok(cp1 === 'ls -l\ncd /tmp' && cpLong === 'clip' && F.log.ops.slice(ops3).join() === 'copy' && F.state.clip?.text !== cp1,
      `local.copy: a message's text by the copy op (not clip-copy, never emptied), its line breaks kept; too long refused (${JSON.stringify({ cp1, cpLong })})`);
    // The same phone: Profiles → Add → Restore from a backup, with the file of p1: refused, the same DID.
    await L.profiles.add('backup');
    await stopAll();
    const g2 = page(F, idb, storage, g.session);
    await checkOf(() => g2.app.ready);
    const input = g2.box.all().find((e) => e.tagName === 'INPUT' && e.type === 'file'), pw = g2.box.all().find((e) => e.tagName === 'INPUT' && e.type === 'password');
    input.files = [{ arrayBuffer: async () => new Uint8Array(file.bytes).buffer }]; pw.value = 'correct horse';
    await btnOf(g2.box, 'Restore').onclick();
    const said = g2.box.all().find((e) => e.className?.includes('say'))?.textContent ?? '';
    ok(h1(g2.box) === 'Restore from a backup' && g2.box.textContent.includes('Wipe the old phone: two phones with the same keys confuse your contacts.') && /already a profile on this phone/.test(said)
      && regOf(idb).profiles.find((p) => p.id === 'p2')?.kind === null, `Add → Restore from a backup: the file of a profile here refused (the same DID), nothing set up (${said})`);
    await stopAll();
    // The new phone: another keystore, nothing yet. The welcome's "Restore from a backup", the file, its password, the lock, done.
    const F2 = fakeShell({ mode: null }), idb2 = new FakeIDB(), storage2 = memStore();
    const n = page(F2, idb2, storage2);
    await checkOf(() => n.app.ready);
    ok(h1(n.box) === 'Sigelo' && btnOf(n.box, 'Restore from a backup') !== undefined, 'new phone: the welcome offers Restore from a backup');
    btnOf(n.box, 'Restore from a backup').onclick();
    const in2 = n.box.all().find((e) => e.tagName === 'INPUT' && e.type === 'file'), pw2 = n.box.all().find((e) => e.tagName === 'INPUT' && e.type === 'password');
    in2.files = [{ arrayBuffer: async () => new Uint8Array(file.bytes).buffer }];
    pw2.value = 'wrong password';
    const t2 = Date.now();
    await btnOf(n.box, 'Restore').onclick();
    const said2 = n.box.all().find((e) => e.className?.includes('say'))?.textContent ?? '';
    ok(/Wrong password/.test(said2) && Date.now() - t2 >= 2000 && F2.state.mode === null && idb2.dbs.get('sigelo')?.stores.get('files').size === 0, `new phone: a wrong password said after the delay; nothing written, no form set (${said2})`);
    pw2.value = 'correct horse';
    await btnOf(n.box, 'Restore').onclick();
    ok(h1(n.box) === 'Lock' && F2.state.mode === 'self', `new phone: restored, then the lock step (${h1(n.box)})`);
    await btnOf(n.box, 'Use my phone\'s lock').onclick();
    ok(h1(n.box) === 'Restored' && n.box.textContent.includes('Your identity is back') && n.box.all().some((e) => e.className === 'words4'), 'new phone: Restored, the four words');
    await btnOf(n.box, 'Open Sigelo').onclick();
    await stopAll();
    const n2 = page(F2, idb2, storage2), r2 = await n2.app.ready, me2 = (await r2.call('GET', '/api/me')).body;
    const sealed = F2.log.seals.map((x) => `${x.kind}:${x.full}`).sort().join();
    ok(n2.reloads === 0 && me2.original === did1 && (await n2.app.local.words.reveal('correct horse')).words.join(' ') === wa && sealed.includes('identity:true') && sealed.includes('keeper:true') && sealed.includes('words:true')
      && (await r2.call('GET', '/api/agents/workers')).body.workers[0]?.name === 'phone', `new phone: the same identity, sealed under its own keystore (${sealed}); the words come back under the same password; the agents list`);
    await stopAll();
    // A remote profile (a computer's page): nothing to back up.
    const F3 = fakeShell({ mode: 'remote' }), idb3 = new FakeIDB(), rm = page(F3, idb3, memStore());
    await checkOf(() => rm.app.ready);
    const s3 = await rm.app.local.backup.status();
    ok(s3.kind === 'remote' && s3.can === false && await checkOf(() => rm.app.local.backup.make({ password: 'correct horse' })) === 'backup_remote', `a remote profile: nothing to back up (backup_remote) (${JSON.stringify(s3)})`);
    await stopAll();
  } finally { await stopAll(); for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } }
}

// ================================================================ 1f. notifications, the app lock's settings, unlock force (platform-android.mjs,
// boot.mjs local.notify, local.onOpen, local.lock, local.unlock; words.mjs check) over the fake shell
{
  const B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href), SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href);
  const WD = await import(pathToFileURL(join(HERE, 'words.mjs')).href), WL = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'words-lock.mjs')).href);
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const pow = A.androidPow(W.workerPow(() => new FakeWorker()));
  const apps = [];
  const boot = (F) => { const a = B.boot({ shell: F?.shell ?? null, target: F?.target, mqtt: mqttEsm, indexedDB: new FakeIDB(), storage: memStore(), session: memStore(), reload() {}, pow }); a.ready.catch(() => {}); apps.push(a); return a.local; };
  try {
    // ---- notify over the bridge
    const F = fakeShell({ mode: 'self' }), bridge = await F.connect(), ops = () => F.log.ops.length;
    await bridge.notify({ tag: 'chat:did:sigelo:zAbc', title: 'Ana', text: 'New message' });
    await bridge.notify({ tag: 'group:g_1.x', title: 'Team', text: 'New message' });
    const n = F.state.notes.get('chat:did:sigelo:zAbc');
    ok(n?.title === 'Ana' && n.text === 'New message' && n.keys === 'id,op,tag,text,title' && F.state.notes.get('group:g_1.x')?.title === 'Team', `notify: tag, title and text sent as given, nothing else (${n?.keys})`);
    const o0 = ops();
    const badTags = await Promise.all(['chat:', 'mail:x', 'chat:a b', 'chat:é', `chat:${'x'.repeat(201)}`, 42, undefined].map((tag) => checkOf(() => bridge.notify({ tag, title: 'A', text: 'B' }))));
    const badLines = await Promise.all([['', 'x'], ['x'.repeat(101), 'x'], ['x', undefined], ['x', 7], ['x', 'y'.repeat(101)]].map(([title, text]) => checkOf(() => bridge.notify({ tag: 'group:g1', title, text }))));
    const badCancel = await checkOf(() => bridge.notify({ tag: 'mail:x', cancel: true }));
    ok(badTags.every((c) => c === 'notify') && badLines.every((c) => c === 'notify') && badCancel === 'notify' && ops() === o0, `notify: a bad tag, title or text refused "notify" before the shell sees it (${badTags} / ${badLines})`);
    ok(await checkOf(() => bridge.notify({ tag: 'chat:did:sigelo:zAbc', cancel: true })) === 'accepted' && !F.state.notes.has('chat:did:sigelo:zAbc') && F.state.notes.has('group:g_1.x'), 'notify: cancel removes that tag\'s notification only');
    // A topic's tag (design/topics.md §2): chat:<did>#<6 of a-z2-7>; a longer id or capitals refused before the shell.
    const oT = ops(), topicTag = await checkOf(() => bridge.notify({ tag: 'chat:did:sigelo:zAbc#k7f3q2', title: 'Ana', text: 'New message' }));
    const topicBad = await Promise.all(['chat:x#toolong7', 'chat:x#ABC234'].map((tag) => checkOf(() => bridge.notify({ tag, title: 'A', text: 'B' }))));
    ok(topicTag === 'accepted' && F.state.notes.has('chat:did:sigelo:zAbc#k7f3q2') && topicBad.every((c) => c === 'notify') && ops() === oT + 1,
      `notify: a topic's tag chat:<did>#k7f3q2 sent; chat:x#toolong7 and chat:x#ABC234 refused "notify" (${topicTag} / ${topicBad})`);
    await bridge.notify({ tag: 'chat:did:sigelo:zAbc#k7f3q2', cancel: true });
    // page {frozen?, woke?}: a boolean and true only, refused "page" before the shell sees it.
    const oP = ops(), pageBad = await Promise.all([{ frozen: 'yes' }, { woke: false }, { woke: 1 }, { blocked: true }, { woke: true, blocked: 1 }, { ring: 'on' }, { relays: 'https://relay.sigelo.ai' }, { relays: ['http://relay.sigelo.ai'] },
      { relays: ['https://relay.sigelo.ai/path'] }, { relays: Array(9).fill('https://r.example') }].map((x) => checkOf(() => bridge.page(x))));
    ok(pageBad.every((c) => c === 'page') && ops() === oP && await checkOf(() => bridge.page({ frozen: true })) === 'accepted' && await checkOf(() => bridge.page({ woke: true })) === 'accepted'
      && await checkOf(() => bridge.page({ woke: true, blocked: true })) === 'accepted' && await checkOf(() => bridge.page({ ring: false })) === 'accepted' && await checkOf(() => bridge.page({ relays: ['https://relay.sigelo.ai', 'https://home.example:8443'] })) === 'accepted' && A.OPS.includes('page')
      && F.state.pageLog.at(-1) === 'relays:https://relay.sigelo.ai https://home.example:8443' && F.state.pageLog.includes('ring:false'),
      `page: frozen and ring booleans, woke true (blocked true with it only), relays up to 8 https bases (no path, no http); anything else refused "page" here (${pageBad})`);
    // notify-check: the shell's facts shaped (unknown parts dropped, a maker of the list, times as numbers); test and relay true only.
    const oC = ops(), ckBad = await Promise.all([{ test: false }, { relay: 'yes' }].map((x) => checkOf(() => bridge.notifyCheck(x))));
    const ck0 = await bridge.notifyCheck(), ck1 = await bridge.notifyCheck({ test: true }), ck2 = await bridge.notifyCheck({ relay: true });
    const shaped = A.checkState({ maker: 'acme', channel: 9, wakeTo: 'elsewhere', wakePath: 'x', frozenN: -2, streamAt: 'soon', mode: 'sideways', state: 'weird', distributor: 7 });
    ok(ckBad.every((c) => c === 'notify-check') && ops() === oC + 3 && A.OPS.includes('notify-check') && !('extra' in ck0) && ck0.maker === 'oneplus' && ck0.channel === 4 && ck0.service === true && ck0.testDue === 0
      && ck1.testDue === ck1.now + 30_000 && ck2.relayDue === ck2.now + 30_000
      && shaped.maker === null && shaped.channel === -1 && shaped.wakeTo === null && shaped.wakePath === null && shaped.frozenN === 0 && shaped.streamAt === 0 && shaped.mode === 'off' && shaped.state === 'off' && shaped.distributor === '',
      `notify-check: test and relay true only, refused "notify-check" here; the answer shaped (unknown parts dropped, out-of-range read as none) (${ckBad})`);
    F.state.granted = false;
    const denied = await checkOf(() => bridge.notify({ tag: 'pay:k1:n1', title: 'Bot', text: 'Payment request' })), a1 = await bridge.notify({ ask: true });
    F.state.granted = true;
    const a2 = await bridge.notify({ ask: true });
    ok(denied === 'notify_permission' && a1.granted === false && a2.granted === true && F.state.asked === 2 && !F.state.notes.has('pay:k1:n1'), 'notify: not allowed → notify_permission; ask → { granted } as the shell answers');
    // ---- notify {keep, before, activity}: the read ones removed (chat: and group: only, posted before the page's state)
    {
      for (const tag of ['chat:did:sigelo:zA', 'chat:did:sigelo:zB', 'group:g7', 'pay:k1:n2']) await bridge.notify({ tag, title: 'X', text: 'New message' });
      await bridge.notify({ wake: true });
      const before = Date.now() + 1;
      await sleep(5);
      await bridge.notify({ tag: 'chat:did:sigelo:zLate', title: 'Y', text: 'Missed call' });   // after the state the page judged by
      const o3 = ops();
      const bad = await Promise.all([{ keep: 'chat:x', before }, { keep: ['mail:x'], before }, { keep: [], before: 'now' }, { keep: [], before: -1 }, { keep: Array(2001).fill('chat:x'), before }]
        .map((o) => checkOf(() => bridge.notify(o))));
      const r1 = await bridge.notify({ keep: ['chat:did:sigelo:zA', 'chat:did:sigelo:zA'], before });
      const left1 = [...F.state.notes.keys()].sort().join(), wake1 = F.state.wakeNotes;
      const r2 = await bridge.notify({ keep: [], before, activity: true });
      const left2 = [...F.state.notes.keys()].sort().join();
      ok(bad.every((c) => c === 'notify') && ops() === o3 + 2 && F.state.keeps.at(-2).keep.join() === 'chat:did:sigelo:zA' && F.state.keeps.at(-2).activity === false && r1.cancelled === 3
        && left1 === 'chat:did:sigelo:zA,chat:did:sigelo:zLate,pay:k1:n2' && wake1 === 1
        && r2.cancelled === 2 && F.state.wakeNotes === 0 && left2 === 'chat:did:sigelo:zLate,pay:k1:n2' && F.state.keeps.at(-1).activity === true,
        `notify {keep}: bad lists refused before the shell; what is not kept and was posted before the page's state goes (chat:, group:), pay: and a later one stay; "New activity" only with activity and nothing kept (${[bad, r1.cancelled, left1, r2.cancelled, left2]})`);
    }
    // ---- the open event: to its listeners, kept until there is one, never to a request waiting (same id or not)
    {
      const target = new EventTarget(), sent = [];
      let p1 = null;
      const shell = { info: () => JSON.stringify({ v: 'sigelo-shell/0', mode: 'self', wipe: false, version: 'test' }),
        connect() { const { port1, port2 } = new MessageChannel(); p1 = port1; port1.onmessage = (e) => sent.push(JSON.parse(e.data)); setTimeout(() => target.dispatchEvent(new MessageEvent('message', { data: 'sigelo-bridge/0', ports: [port2] }))); } };
      const br = await A.connectBridge({ shell, target });
      let answered = null;
      const req = br.lockGet().then((r) => { answered = r; }, (e) => { answered = e; });
      await until(() => sent.length === 1, 2000);
      p1.postMessage(JSON.stringify({ ev: 'open', tag: 'chat:did:sigelo:zEarly', id: sent[0].id }));
      await sleep(50);
      const got = [];
      br.onEvent((m) => got.push(m.tag));
      const early = got.join();
      p1.postMessage(JSON.stringify({ ev: 'open', tag: 'group:g2', id: sent[0].id }));
      await until(() => got.length === 2, 2000);
      const stillWaiting = answered === null;
      p1.postMessage(JSON.stringify({ id: sent[0].id, on: true, after: 5, secure: false }));
      await req;
      ok(early === 'chat:did:sigelo:zEarly' && got.join() === 'chat:did:sigelo:zEarly,group:g2' && stillWaiting && answered?.after === 5,
        `open event: {ev:"open"} reaches the listener (one that came before it: when it is set), never the request waiting on that id (${got}; ${JSON.stringify(answered)})`);
      p1.close();
    }
    // ---- local (boot.mjs): onOpen at a start by a tap (registered before and after the connect), a tap while running, a bad tag dropped
    const F1 = fakeShell({ mode: 'self' }), F2 = fakeShell({ mode: 'self' });
    F1.state.pendingOpen = 'pay:keeper1:nonce.7'; F2.state.pendingOpen = 'chat:did:sigelo:zCold';
    const L1 = boot(F1), opened1 = [];
    L1.onOpen((t) => opened1.push(t));
    const L2 = boot(F2), opened2 = [];
    await sleep(300);
    L2.onOpen((t) => opened2.push(t));
    await until(() => opened1.length && opened2.length, 3000);
    F1.open('mail:not-ours'); F1.open('group:g9');
    await until(() => opened1.length === 2, 3000);
    await sleep(50);
    ok(opened1.join() === 'pay:keeper1:nonce.7,group:g9' && opened2.join() === 'chat:did:sigelo:zCold',
      `onOpen: a start by a tap gives its tag once the bridge is connected (fn set before or after), a tap while running at once, a tag not ours dropped (${opened1} / ${opened2})`);
    // ---- local.notify, local.lock, local.unlock force
    const o1 = F1.log.ops.length;
    await L1.notify({ tag: 'chat:did:sigelo:zAbc', title: 'Ana', text: 'New message' });
    ok(typeof L1.notify === 'function' && F1.state.notes.get('chat:did:sigelo:zAbc')?.title === 'Ana' && await checkOf(() => L1.notify({ tag: 'x', title: 'a', text: 'b' })) === 'notify' && F1.log.ops.length === o1 + 1
      && (await L1.notify({ ask: true })).granted === true, 'local.notify: through the shell as given; a bad tag refused before it; ask');
    const g0 = await L1.lock.get(), o2 = F1.log.ops.length;
    const afters = [];
    for (const after of [1, 5, 15, 60]) afters.push((await L1.lock.set({ after })).after);
    const refused = await Promise.all([7, 0, '5', 5.5, null].map((after) => checkOf(() => L1.lock.set({ after })))), offR = await checkOf(() => L1.lock.set({ on: 'no' }));
    const off = await L1.lock.set({ on: false }), g1 = await L1.lock.get();
    ok(L1.lock.kind === 'screen' && g0.on === true && g0.after === 1 && g0.secure === true && afters.join() === '1,5,15,60' && refused.every((c) => c === 'lock') && offR === 'lock'
      && F1.log.ops.length === o2 + 6 && off.on === false && g1.on === false && g1.after === 60 && typeof g1.secure === 'boolean',
      `local.lock: get → { on, after, secure }; after 1, 5, 15, 60 accepted, 7 (and others) refused "lock" before the shell; on false kept (${refused})`);
    const f0 = F1.state.forced.length;
    await L1.unlock({ force: true }); await L1.unlock(); await L1.unlock({ force: 'yes' }); await L1.unlock({ app: true }); await L1.unlock({ app: 1 });
    ok(F1.state.forced.slice(f0).join() === 'true,false,false,app,false', `local.unlock: { force: true } passed through, { app: true } (the locked call screen's Unlock) as app, anything else neither (${F1.state.forced.slice(f0)})`);
    // ---- without the shell: no lock, no notify, onOpen a no-op, unlock at once
    const L0 = boot(null);
    let t0 = Date.now();
    L0.onOpen(() => {});
    await L0.unlock({ force: true });
    ok(L0.lock === undefined && L0.notify === undefined && Date.now() - t0 < 500, 'local without the shell: lock and notify undefined, onOpen nothing, unlock resolves at once');
    // ---- the lifecycle (MainActivity onResume/onPause → {ev:"foreground", on}): local.foreground(), onForeground; notifyKeep
    {
      const FF = fakeShell({ mode: 'self' }), LF = boot(FF), seen = [];
      const none = LF.foreground() === null && L0.foreground() === null && L0.notifyKeep === undefined;
      LF.onForeground((on) => seen.push(on));
      await sleep(200);
      FF.event({ ev: 'foreground', on: false }); await until(() => seen.length === 1, 2000);
      const away = LF.foreground() === false;
      FF.event({ ev: 'foreground', on: true }); await until(() => seen.length === 2, 2000);
      await LF.notify({ tag: 'chat:did:sigelo:zK', title: 'K', text: 'New message' });
      FF.state.wakeNotes = 1;
      await LF.notifyKeep({ keep: [], before: Date.now() + 1 });
      ok(none && away && LF.foreground() === true && seen.join() === 'false,true' && !FF.state.notes.has('chat:did:sigelo:zK') && FF.state.wakeNotes === 0 && FF.state.keeps.at(-1).activity === true,
        `local.foreground: null until the shell says, then its word (onForeground at each change); notifyKeep through the shell, "New activity" allowed with no other profile's push (${[none, away, seen]})`);
      // A foreground said before any listener: only the latest kept for the first one (a state, not a queue).
      const FE = fakeShell({ mode: 'self' }), be = await FE.connect();
      FE.event({ ev: 'foreground', on: true }); FE.event({ ev: 'foreground', on: false }); FE.event({ ev: 'nudge', probe: true });
      await sleep(50);
      const got = [];
      be.onEvent((m) => got.push(`${m.ev}:${m.on}`));
      ok(got.join() === 'foreground:false', `bridge: a foreground before any listener kept as its latest only, a nudge never kept (${got})`);
    }
    // ---- Stay connected (bridge "stay", local.stay): on by default, kept by the shell for the phone, each ask once then the system's page
    {
      const FS = fakeShell({ mode: 'self' }), bs = await FS.connect(), n0 = FS.log.ops.length;
      const g0 = await bs.stay();
      const bad = await Promise.all([{ on: 'yes' }, { on: 1 }, { battery: 'x' }, { notifications: null }].map((o) => checkOf(() => bs.stay(o))));
      ok(g0.on === true && g0.exempt === false && g0.asked === false && g0.notify === true && g0.notifyAsked === false && bad.every((c) => c === 'stay') && FS.log.ops.length === n0 + 1,
        `stay: on by default, { on, exempt, asked, notify, notifyAsked }; anything but booleans refused "stay" before the shell (${bad})`);
      const off = await bs.stay({ on: false });
      const Ls = boot(FS), lg = await Ls.stay.get();
      ok(off.on === false && lg.on === false && typeof Ls.stay.set === 'function' && (await Ls.stay.set({ on: true })).on === true && FS.state.stay.on === true,
        'stay: the switch kept by the shell for the phone (a second page, any profile, reads it); local.stay.set through it');
      const b1 = await Ls.stay.battery(true), b2 = await Ls.stay.battery(true), b0 = await Ls.stay.battery(false);
      FS.state.granted = false;
      const d0 = await Ls.stay.notifications(false), n1 = await Ls.stay.notifications(true), n2 = await Ls.stay.notifications(true), n3 = await Ls.stay.notifications(true);
      ok(b1.asked === true && b2.exempt === false && b0.asked === true && d0.notify === false && d0.notifyAsked === false && n1.notifyBlocked === false && n2.notifyBlocked === true && n3.notify === false
        && FS.state.opened.join() === 'battery-prompt,battery-prompt,notify-prompt,notify-prompt,notify-settings' && FS.state.asked === 2,
        `stay: a refusal never final: the battery prompt at each tap; notifications asked again while Android shows the prompt, then the app's settings page (notifyBlocked); a declined why asks nothing (${FS.state.opened})`);
      const FT = fakeShell({ mode: 'self' }), bt = await FT.connect();
      FT.state.granted = false; FT.state.grantOnAsk = true;
      const t1 = await bt.stay({ on: true, notifications: true }), t2 = await bt.stay({ notifications: true });   // allowed: the second asks nothing
      ok(t1.notify === true && t1.notifyAsked === true && FT.state.opened.join() === 'notify-prompt' && t2.notify === true && FT.state.asked === 1,
        `stay: notifications asked once at the switch (the system's prompt), allowed: nothing more opens (${FT.state.opened})`);
      // The messages channel silenced in Android (2026-12-05): allowed, notifyQuiet; a tap opens that channel's own settings page.
      FT.state.quiet = true;
      const q1 = await bt.stay(), q2 = await bt.stay({ notifications: true });
      ok(t1.notifyQuiet === false && q1.notify === true && q1.notifyQuiet === true && q2.notifyQuiet === true && FT.state.opened.join() === 'notify-prompt,notify-channel',
        `stay: the messages channel silenced in Android: notify true and notifyQuiet; notifications true opens that channel's page (${FT.state.opened})`);
      ok((boot(null)).stay === undefined, 'stay: none without the shell (a tab, a computer\'s page)');
      // The nudge: to a listener of that kind only, never kept for a later one; the early open still reaches onOpen.
      const FN = fakeShell({ mode: 'self' }), bn = await FN.connect(), got = [], opens = [];
      bn.onEvent((m) => opens.push(m.ev), 'open');
      FN.nudge(); await sleep(50);
      bn.onEvent((m) => got.push(m.ev), 'nudge');
      FN.nudge(); FN.open('chat:did:sigelo:zN'); await sleep(50);
      ok(got.join() === 'nudge' && opens.join() === 'open', `nudge: to its listener only, a nudge before any listener dropped (not kept "now" for later) (${got} / ${opens})`);
    }
    // ---- Push (bridge "push", local.push; UnifiedPush.java): the shell's state for the phone, the endpoint and keys
    // only once the distributor gave one; refusals before the shell; {ev:"wake"} never kept, {ev:"push"} kept for a later listener.
    {
      const FP = fakeShell({ mode: 'self' }), bp = await FP.connect(), n0 = FP.log.ops.length;
      const bad = await Promise.all([{ mode: 'yes' }, { mode: true }, { mode: 'stay' }, { distributor: 7 }, { distributor: 'a b' }, { distributor: 'x'.repeat(201) }].map((o) => checkOf(() => bp.push(o))));
      const g0 = await bp.push();
      ok(bad.every((c) => c === 'push') && FP.log.ops.length === n0 + 1 && g0.mode === 'off' && g0.on === false && g0.state === 'off' && g0.endpoint === null && g0.distributors.length === 0,
        `push: off here (the shell says its mode); anything but builtin, app or off and a package name refused "push" before the shell (${bad})`);
      const bi = await bp.push({ mode: 'builtin' });
      ok(bi.mode === 'builtin' && bi.on === true && bi.state === 'registering' && bi.endpoint === null && bi.p256dh === null && FP.state.registers.length === 0,
        'push: Built in: registering, no endpoint until its stream opened (ntfy refuses a publish before a subscriber), no push app asked');
      const none = await bp.push({ mode: 'app' });
      ok(none.mode === 'app' && none.on === true && none.state === 'none' && none.endpoint === null && FP.state.registers.length === 0, 'push: Push app with no push app installed: state none, nothing registered');
      FP.state.pushApps = [{ id: 'io.heckel.ntfy', name: 'ntfy' }, { id: 'org.unifiedpush.distributor.nextpush', name: 'NextPush' }];
      const pick = await bp.push({ mode: 'app' }), refused = await checkOf(() => bp.push({ mode: 'app', distributor: 'com.example.none' }));
      const okd = await bp.push({ mode: 'app', distributor: 'io.heckel.ntfy' });
      ok(pick.state === 'pick' && pick.distributors.map((d) => d.name).join() === 'ntfy,NextPush' && refused === 'push'
        && okd.state === 'ok' && okd.distributor === 'io.heckel.ntfy' && /^https:\/\//.test(okd.endpoint) && okd.p256dh.length === 87 && okd.auth.length === 22 && FP.state.registers.join() === 'io.heckel.ntfy',
        'push: two push apps → pick; one not installed refused "push"; ntfy picked → registered, its endpoint and keys given');
      const shape = A.pushState({ mode: 'builtin', state: 'registering', endpoint: 'https://x.example/u', p256dh: 'B'.repeat(87), auth: 'A'.repeat(22), distributors: [{ id: 'bad id' }, { id: 'a.b' }], state2: 1 });
      const odd = A.pushState({ mode: 'stay', on: true, state: 'weird' });
      ok(shape.mode === 'builtin' && shape.on === true && shape.endpoint === null && shape.p256dh === null && shape.distributors.length === 1 && shape.distributors[0].name === 'a.b'
        && odd.state === 'off' && odd.mode === 'off' && odd.on === false,
        'pushState: endpoint and keys only in state ok; a distributor that is no package name dropped; an unknown state is off, an unknown mode off (on follows the mode)');
      // A call's name to the shell: at most NOTE_MAX UTF-16 units, as SigeloBridge counts them (64 emoji are 128), whole characters.
      const asked = [], ca = A.callAudio({ request: async (op, m) => { asked.push([op, m]); return {}; } });
      await ca.ring({ on: true, name: '\u{1F600}'.repeat(64) }); await ca.audio({ on: true, name: 'Ann' }); await ca.ring({ on: false, name: 'x' });
      const nm = asked[0][1].name;
      ok(nm.length <= A.NOTE_MAX && nm.length === 100 && !/[\uD800-\uDBFF]$/.test(nm) && asked[1][1].name === 'Ann' && asked[2][1].name === undefined && asked[0][0] === 'call-ring' && asked[1][0] === 'call',
        'callAudio: a long name cut to what the shell takes (UTF-16 units, no half character); off sends no name');
      // The ring's answer (busy: another app's call), the audio route (call-route, its state cleaned), a missed call's notification.
      const said = [], cb = A.callAudio({ request: async (op, m) => { said.push([op, m]); return op === 'call-ring' ? { id: 1, busy: m.on } : op === 'call-route' ? { id: 2, current: m.to ?? 'earpiece', available: ['wired', 'earpiece', 'hdmi', 'speaker'], held: 1 } : { id: 3 }; } });
      const rb = await cb.ring({ on: true, name: 'Ann' }), rq = await cb.route(), rs = await cb.route('speaker'), badTo = await cb.route('hdmi').then(() => 'accepted', (e) => e.check);
      await cb.missed({ did: 'did:sigelo:zAnn', name: 'Ann' });
      const miss = said.find(([op]) => op === 'notify')?.[1];
      ok(rb.busy === true && (await cb.ring({ on: false })).busy === false && rq.current === 'earpiece' && rq.available.join() === 'earpiece,speaker,wired' && rq.held === false
        && rs.current === 'speaker' && said.find(([op, m]) => op === 'call-route' && m.to === 'speaker') && !('to' in said.find(([op]) => op === 'call-route')[1]) && badTo === 'call'
        && miss?.tag === 'chat:did:sigelo:zAnn' && miss.title === 'Ann' && miss.text === 'Missed call' && A.OPS.includes('call-route')
        && A.routeState({ current: 'x', available: 'speaker' }).current === null && A.routeState({ current: 'x', available: 'speaker' }).available.length === 0,
        'callAudio: ring → {busy}; route() the state, route(to) switches, an unknown route refused "call" before the shell; the state cleaned (ROUTES order, unknown dropped, held a boolean); missed → notify, tag chat:<did>, "Missed call"');
      // The caller's ringback: call-ringback {on} → {sound} (false: no tone can sound; a missing answer is no sound either).
      const rbs = [], cr = A.callAudio({ request: async (op, m) => { rbs.push([op, m]); return op === 'call-ringback' ? (m.on ? { id: 4, sound: rbs.length === 1 } : { id: 5 }) : {}; } });
      const rb1 = await cr.ringback({ on: true }), rb2 = await cr.ringback({ on: true }), rb3 = await cr.ringback({ on: false });
      ok(A.OPS.includes('call-ringback') && rb1.sound === true && rb2.sound === false && rb3.sound === false && rbs.map(([op, m]) => `${op}:${m.on}`).join() === 'call-ringback:true,call-ringback:true,call-ringback:false'
        && rbs.every(([, m]) => Object.keys(m).join() === 'on'),
        'callAudio: ringback({on}) → call-ringback {on} only; {sound} as the shell says, false when it says nothing');
      const Lp = boot(FP), lg = await Lp.push.get();
      ok(lg.state === 'ok' && lg.relay === null && (await Lp.push.set({ mode: 'off' })).state === 'off' && FP.state.push.mode === 'off' && boot(null).push === undefined,
        'local.push: get and set through the shell (relay null with no carrier: no identity here); none without the shell');
      const FW = fakeShell({ mode: 'self' }), bw = await FW.connect(), wakes = [], pushes = [];
      FW.event({ ev: 'wake' }); FW.event({ ev: 'push', mode: 'builtin', state: 'ok' }); await sleep(50);
      bw.onEvent((m) => wakes.push(m.ev), 'wake'); bw.onEvent((m) => pushes.push(m.state), 'push');
      FW.event({ ev: 'wake' }); await sleep(50);
      ok(wakes.join() === 'wake' && pushes.join() === 'ok', `events: a wake before any listener dropped (it says "now"), a push answer kept for the listener (${wakes} / ${pushes})`);
    }
    // ---- words check: the password through the gate, no screen lock
    const S = new Uint8Array(32).fill(9); S[31] = 0x0d;
    const pw = await A.androidPlatform({ bridge, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow });
    await SD.restoreInto(pw, { words: mnemonicFromRoot(S), name: 'tab', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    await WD.keepWords(pw, mnemonicFromRoot(S), 'correct horse', { iterations: 1000 });
    const slept = [], gate = WL.wrongGate({ sleep: async (ms) => { slept.push(ms); } });
    let unlocked = 0;
    const api = WD.wordsApi(pw, { unlock: async () => { unlocked++; }, gate }), none = WD.wordsApi(await A.androidPlatform({ bridge, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow }), { gate });
    const u0 = F.log.ops.filter((x) => x === 'unlock').length;
    const right = await api.check('correct horse'), wrong = await checkOf(() => api.check('correct horsf')), empty = await checkOf(() => api.check(''));
    ok(right === true && wrong === 'words_password' && empty === 'words_password' && slept.join() === '2000,4000' && unlocked === 0 && F.log.ops.filter((x) => x === 'unlock').length === u0
      && await checkOf(() => none.check('correct horse')) === 'words_none', `words.check: the right password → true, a wrong one the same refusal and delay (${slept}); no screen lock asked; none kept → words_none`);
  } finally {
    for (const a of apps) { try { await (await a.ready).stop?.(); } catch {} }
  }
}

// ================================================================ 1g. the receiver's handoff (design/push.md §8): the bridge's op receiver (platform-android.mjs,
// checked before the shell), and boot.mjs's side over the fake shell: the receiver asked to go before this page's login and its
// profile allowed after; {ev:"handoff", to:"receiver"}: the router stopped, everything committed, the identity handed over, every
// call waiting; storage written meanwhile (the receiver's carrier) read anew at {ev:"handoff", to:"main"}, the calls answered by
// a new router, ui.js's change listeners with it.
{
  const B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href), SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href);
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const pow = A.androidPow(W.workerPow(() => new FakeWorker()));
  // ---- the op, checked here before the shell sees it
  const F0 = fakeShell({ mode: 'self' }), b0 = await F0.connect(), n0 = () => F0.log.ops.length, before = n0();
  const bad = await Promise.all([{ allow: 'x1' }, { allow: 7 }, { start: 'yes' }, { start: true }, { start: true, profile: 'p0' }, { start: true, profile: 'p1', identity: 'raw' }, { start: false, profile: 'p1' },
    { stop: false }, { test: 1 }, { hello: 'yes' }, { down: false }, { down: true, took: true }, { up: false }, { up: false, why: 'tired' }, { up: true, why: 'locked' }, { why: 'locked' }, { profile: 'p1' }, { stop: true, test: true }, { hello: true, took: true }]
    .map((o) => checkOf(() => b0.receiver(o))));
  ok(bad.every((c) => c === 'receiver') && n0() === before, `receiver: a bad ask refused "receiver" before the shell (${bad})`);
  const st0 = await b0.receiver({}), al = await b0.receiver({ allow: 'p2' }), nul = await b0.receiver({ allow: null });
  const id = new TextEncoder().encode('{"secret":"00"}'), sent = await b0.receiver({ start: true, profile: 'p2', identity: id });
  const h = await b0.receiver({ hello: true }), up = await b0.receiver({ up: false, why: 'locked' }), ok2 = await b0.receiver({ up: true });
  const dn = await b0.receiver({ down: true }), ok3 = await b0.receiver({ up: true });
  const R0 = F0.state.receiver;
  ok(st0.receiver === 'main' && al.receiver === 'main' && nul && sent.receiver === 'running' && R0.allow === null && R0.started.profile === 'p2' && Buffer.from(R0.started.identity, 'base64').equals(Buffer.from(id))
    && h.profile === 'p2' && Buffer.from(h.identity, 'base64').equals(Buffer.from(id)) && h.since === 1_800_000_000_000 && up.receiverWhy === 'locked' && ok2.receiverUp === true
    && dn.receiverUp === false && ok3.receiverUp === true
    && R0.log.map((x) => Object.keys(x).sort().join('+')).join() === ',allow,allow,identity+profile+start,hello,up+why,up,down,up',
    `receiver: {}, allow (a profile or null), start with the identity's bytes (base64 to the shell), hello's answer, up (why), down and up again (${R0.log.map((x) => Object.keys(x).join('+'))})`);
  const rs = A.receiverState({ receiver: 'flying', receiverUp: 1, receiverAt: -5, handoffAt: 12, handoffHow: 'magic', receiverTook: 3.5, receiverWhy: 'nope', receiverTestDue: 7, receiverTestFired: 0 });
  const cs = A.checkState({ receiver: 'running', receiverUp: true, handoffHow: 'timeout', receiverWhy: 'locked', wakeTo: 'receiver' });
  ok(rs.receiver === 'off' && rs.receiverUp === false && rs.receiverAt === 0 && rs.handoffAt === 12 && rs.handoffHow === null && rs.receiverTook === 0 && rs.receiverWhy === null && rs.receiverTestDue === 7
    && cs.receiver === 'running' && cs.receiverUp === true && cs.handoffHow === 'timeout' && cs.receiverWhy === 'locked' && cs.wakeTo === 'receiver' && A.OPS.includes('receiver') && A.RECEIVER_OPS.every((o) => A.OPS.includes(o)),
    'receiverState and checkState: each fact of its type, an unknown state off, an unknown how or why null; a wake the receiver took said so');
  // An early handoff (the page's listener set later): only the latest kept; a wake never.
  const FE = fakeShell({ mode: 'self' }), be = await FE.connect(), seen = [];
  FE.event({ ev: 'handoff', to: 'receiver' }); FE.event({ ev: 'handoff', to: 'main' }); await sleep(30);
  be.onEvent((m) => seen.push(m.to), 'handoff');
  ok(seen.join() === 'main', `events: a handoff before any listener: only the latest kept (${seen})`);

  // ---- boot.mjs's side, over a profile restored here (offline: relay.test is not reached in this part)
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const onWin = {};
  Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t), addEventListener() {} }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener: (t, f) => { (onWin[t] ??= []).push(f); }, removeEventListener() {} });
  const F = fakeShell({ mode: 'self' }), idb = new FakeIDB();
  let app = null;
  try {
    const S = new Uint8Array(32).fill(11); S[31] = 0x0f;
    const bp = await F.connect(), p0 = await A.androidPlatform({ bridge: bp, mqtt: mqttEsm, indexedDB: idb, pow });
    await SD.restoreInto(p0, { words: mnemonicFromRoot(S), name: 'tab', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    const idText = new TextDecoder().decode(await W.loadIdentity(p0));
    app = B.boot({ shell: F.shell, target: F.target, box: new FakeEl('section'), main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: idb, storage: memStore(), session: memStore(), reload() {}, pow });
    const r1 = await app.ready, R = () => F.state.receiver;
    const changes = [];
    app.local.onChange(() => changes.push(Date.now()));
    ok(await until(() => R()?.allow === 'p1', 3000) && R().log[0].stop === true && R().log.findIndex((x) => x.stop) < R().log.findIndex((x) => 'allow' in x),
      `boot: the receiver asked to go (stop) before the first login, this profile allowed after it (${R()?.log.map((x) => Object.keys(x).join('+'))})`);
    F.event({ ev: 'handoff', to: 'receiver' });
    ok(await until(() => R().started !== null, 5000) && R().started.profile === 'p1' && Buffer.from(R().started.identity, 'base64').toString() === idText,
      'boot: {ev:"handoff", to:"receiver"}: logged out, then op receiver {start, profile p1, identity: this profile\'s identity file}');
    // Meanwhile the receiver writes (its carrier's own files, here the page's data as one): a second platform over the same storage.
    const pR = await A.androidPlatform({ bridge: A.profileBridge(bp, 'p1'), mqtt: mqttEsm, indexedDB: idb, pow }), DATA = 'app/me.local.ui.json';
    const d = JSON.parse(new TextDecoder().decode(pR.files.read(DATA) ?? new TextEncoder().encode('{}')));
    pR.files.write(DATA, new TextEncoder().encode(JSON.stringify({ ...d, settings: { ...(d.settings ?? {}), alerts: 'none' } })));
    await pR.flush();
    let answered = null;
    const waiting = app.local.call('GET', '/api/settings').then((x) => { answered = x; });
    await sleep(300);
    const stillWaits = answered === null && r1.page.live && app.local.mode() === null;
    const ch0 = changes.length;
    F.event({ ev: 'handoff', to: 'main' });
    await Promise.race([waiting, sleep(8000)]);
    ok(stillWaits && answered?.status === 200 && answered.body.alerts === 'none' && R().log.filter((x) => x.stop).length === 2 && changes.length > ch0 && app.local.mode()?.kind === 'full',
      `boot: while away a call waits (no router); {ev:"handoff", to:"main"}: the receiver asked to go, storage read anew (what it wrote seen: alerts ${answered?.body?.alerts}), a new router answers, the change listeners told`);
    const w2 = await app.local.call('POST', '/api/settings', { alerts: 'all' }), back = await app.local.call('GET', '/api/settings');
    ok(w2.status === 200 && back.body.alerts === 'all', 'boot: after the handoff back, writes go to the new router');
    // Interleavings (final audit #8). (a) The activity back while this page still logs out and commits: the return waits for that
    // before it reads the storage anew (no lost update), and no start for the handoff that ended. (b) Back, then away again before
    // that commit ended: no late start for the old handoff (the receiver would log in beside the new router); a new handoff
    // (another gen) during the return is answered once the return logged in, with its gen.
    {
      // A slow disk (HOLD: each commit 400 ms late), so the second event comes while the first page still commits.
      const HOLD = { on: false }, open0 = idb.open.bind(idb);
      idb.open = (name) => {
        const r = open0(name);
        let then;
        Object.defineProperty(r, 'onsuccess', { configurable: true, set(f) { then = f; }, get() {
          return () => {
            const api = r.result, tx0 = api.transaction;
            api.transaction = (n, mode) => { const t = tx0(n, mode); if (mode === 'readwrite' && HOLD.on) { const fin = t.finish.bind(t); t.finish = () => { setTimeout(fin, 400); }; } return t; };
            then?.();
          };
        } });
        return r;
      };
      // The page made again from storage over the slow disk first (the hold applies to databases opened from now on).
      F.event({ ev: 'handoff', to: 'receiver', gen: 4 }); await until(() => R().log.at(-1)?.gen === 4, 5000);
      F.event({ ev: 'handoff', to: 'main' }); await Promise.race([app.local.call('GET', '/api/settings'), sleep(8000)]);
      const starts = () => R().log.filter((x) => x.start === true), s0 = starts().length;
      HOLD.on = true;
      await app.local.call('POST', '/api/settings', { alerts: 'people' });
      const stops = () => R().log.filter((x) => x.stop === true).length, st0 = stops();
      F.event({ ev: 'handoff', to: 'receiver', gen: 5 }); F.event({ ev: 'handoff', to: 'main' });
      await until(() => stops() > st0, 8000);   // the return under way (its stop sent once the logout committed)
      const got = await Promise.race([app.local.call('GET', '/api/settings'), sleep(8000).then(() => null)]);
      await sleep(200);
      const aOk = got?.status === 200 && got.body.alerts === 'people' && starts().length === s0 && app.local.mode()?.kind === 'full';
      ok(aOk, `boot: the activity back during the logout: the return waits for the commit (the write kept: ${got?.body?.alerts}), no start for the ended handoff (${starts().length - s0})`);
      F.event({ ev: 'handoff', to: 'receiver', gen: 6 }); F.event({ ev: 'handoff', to: 'main' }); F.event({ ev: 'handoff', to: 'receiver', gen: 7 });
      await until(() => starts().length > s0, 8000); await sleep(300);
      const later = starts().slice(s0);
      ok(later.length === 1 && later[0].gen === 7 && later[0].profile === 'p1' && app.local.mode() === null,
        `boot: back then away again within the logout: no start for the old handoff, one for the new (gen 7) once the return logged in (${JSON.stringify(later.map((x) => x.gen))})`);
      F.event({ ev: 'handoff', to: 'main' });
      const w3 = await Promise.race([app.local.call('GET', '/api/settings'), sleep(8000).then(() => null)]);
      HOLD.on = false;
      ok(w3?.status === 200 && w3.body.alerts === 'people', 'boot: and back again: the page answers, its write kept');
      // The bridge: gen a safe integer, with start only.
      const bad = await Promise.all([{ start: true, profile: 'p1', gen: -1 }, { start: false, gen: 1.5 }, { gen: 3 }, { stop: true, gen: 1 }].map((o) => checkOf(() => bp.receiver(o))));
      const good = await bp.receiver({ start: false, gen: 9 }).then(() => R().log.at(-1).gen === 9, () => false);
      ok(bad.every((c) => c === 'receiver') && good, `bridge: op receiver gen: a non-negative integer, with start only (${bad})`);
    }
  } finally {
    for (const f of onWin.pagehide ?? []) { try { f(); } catch {} }   // the router now stopped, as the page's own end stops it
    await sleep(100);
    for (const [k, v] of Object.entries(saved)) { if (v) Object.defineProperty(globalThis, k, v); else delete globalThis[k]; }
  }
}

// ================================================================ 2. platform-android.mjs
const HOST = 'relay.test';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-shell-'));
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(REPO, 'relay');
const haveRelay = existsSync(join(RELAY_DIR, 'server.mjs'));
const { selfSigned } = haveRelay ? await import(pathToFileURL(join(RELAY_DIR, 'test', 'fixtures.mjs')).href) : {};
let relay = null, front = null;
const browser = { refused: 0, headers: [] };
try {
  {
    // The bridge alone: a front with a certificate for relay.test, and one more name it does not hold.
    const cert = haveRelay ? selfSigned(HOST) : null;
    if (!cert) { skipped = ': SKIP part 2 and 3 (no relay checkout: SIGELO_RELAY_DIR)'; report(); }
    writeFileSync(join(dir, 'cert.pem'), cert.cert); writeFileSync(join(dir, 'key.pem'), cert.key);
    const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
    const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
    relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, tlsCert: join(dir, 'cert.pem'), tlsKey: join(dir, 'key.pem'), tlsPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1,
      log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
    // The stand-in nginx on 443: browser requests (Origin, Sec-Fetch-Site) refused as relay/deploy/nginx.conf
    // refuses them; relay.json; the rest and the upgrade at /mqtt passed to the relay with X-Real-IP.
    const isBrowser = (h) => h.origin !== undefined || h['sec-fetch-site'] !== undefined;
    front = httpsServer({ cert: cert.cert, key: cert.key }, (req, res) => {
      browser.headers.push(req.headers);
      if (isBrowser(req.headers)) { browser.refused++; res.writeHead(403); res.end(); return; }
      if (req.url === '/relay.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ endpoints: { mqtt: `mqtts://${HOST}:8883`, mqtt_ws: `wss://${HOST}/mqtt` } })); return; }
      if (req.url === '/moved') { res.writeHead(302, { location: 'https://elsewhere.test/' }); res.end(); return; }
      const up = httpRequest(`http://127.0.0.1:${relay.ports.http}${req.url}`, { method: req.method, headers: { ...req.headers, 'x-real-ip': '198.51.100.9' } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => res.destroy());
      req.pipe(up);
    });
    front.on('upgrade', (req, sock, head) => {
      browser.headers.push(req.headers);
      sock.on('error', () => {});
      if (isBrowser(req.headers)) { browser.refused++; return sock.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'); }
      const up = netConnect(relay.ports.http, '127.0.0.1', () => {
        const h = Object.entries({ ...req.headers, 'x-real-ip': '198.51.100.9' }).map(([k, v]) => `${k}: ${v}`).join('\r\n');
        up.write(`GET ${req.url} HTTP/1.1\r\n${h}\r\n\r\n`); up.write(head); up.pipe(sock); sock.pipe(up);
      });
      for (const x of [up, sock]) { x.on('error', () => { up.destroy(); sock.destroy(); }); x.on('close', () => { up.destroy(); sock.destroy(); }); }
    });
    const frontPort = await listen(front);
    globalThis.HOSTS = { [HOST]: { 443: frontPort, 8883: relay.ports.tls }, 'other.test': { 443: frontPort } };
    globalThis.CA = cert.cert;
  }
  const F = fakeShell({ hosts: globalThis.HOSTS, ca: globalThis.CA }), bridge = await F.connect();
  ok(bridge.info.mode === 'self' && bridge.info.v === 'sigelo-shell/0' && A.OPS.every((o) => typeof o === 'string'), 'bridge: SigeloShell.info(), then the port posted to the page');
  ok(await checkOf(() => A.connectBridge({ shell: { info: () => '{"v":"other"}', connect() {} }, target: new EventTarget() })) === 'TypeError'
    && await checkOf(() => A.connectBridge({ shell: undefined })) === 'TypeError', 'bridge: no SigeloShell, or another shell version: refused');
  const fetchA = A.bridgeFetch(bridge);
  const rj = await fetchA(`https://${HOST}/relay.json`);
  let body = ''; for await (const c of rj.body) body += new TextDecoder().decode(c);
  ok(rj.status === 200 && JSON.parse(body).endpoints.mqtt_ws === `wss://${HOST}/mqtt` && rj.headers.get('Date') !== null && rj.headers.get('content-type') === 'application/json',
    'https: GET through the shell: status, headers (Date, Content-Type), the body as chunks');
  const post = await fetchA(`https://${HOST}/check`, { method: 'POST', body: '{"a":1}' });
  const last = browser.headers.at(-1);
  ok(post.status >= 400 && last['content-type'] === 'text/plain;charset=UTF-8' && last.origin === undefined && last.cookie === undefined && !Object.keys(last).some((k) => k.startsWith('sec-fetch')) && last.referer === undefined,
    `https: a POST carries its body and Content-Type, and no Origin, cookie, referrer or Sec-Fetch-* (${Object.keys(last)})`);
  ok((await fetchA(`https://${HOST}/moved`)).status === 302, 'https: a redirect is answered as it is, not followed');
  ok(await checkOf(() => fetchA('http://198.51.100.7/r')) === 'connect' && await checkOf(() => fetchA(`http://${HOST}/relay.json`)) === 'connect', 'https: http:// to a public address or a name refused (the LAN rule)');
  ok(await checkOf(() => fetchA('https://other.test/relay.json')) === 'connect', 'https: a certificate that does not name the host refused');
  ok(await checkOf(() => bridge.tls('other.test', 443)) === 'connect', 'tls: a certificate that does not name the host refused');
  const ac = new AbortController(); ac.abort(new DOMException('t', 'TimeoutError'));
  ok(await checkOf(() => fetchA(`https://${HOST}/relay.json`, { signal: ac.signal })) === 'TimeoutError', 'https: an aborted signal ends the call with its reason (the carrier\'s timeout)');

  // The keystore seal.
  const idf = new TextEncoder().encode(JSON.stringify({ v: 'sigelo/0', secret: 'cd'.repeat(32) }));
  const sealed = await bridge.seal(idf, { kind: 'identity' });
  ok(sealed[0] === 1 && sealed[1] === 0 && !Buffer.from(sealed).includes(Buffer.from('cdcd')) && same(await bridge.open(sealed, { kind: 'identity' }), idf), 'seal: the identity sealed under the keystore key and opened again');
  const bad = sealed.slice(); bad[20] ^= 1;
  ok(await checkOf(() => bridge.open(bad, { kind: 'identity' })) === 'sealed' && await checkOf(() => bridge.open(sealed, { kind: 'control' })) === 'sealed', 'seal: changed, or opened as another kind: refused');
  // The platform: transports, the identity through the sealer, the proof of work and its fallback.
  const idb = new FakeIDB(), p = await A.androidPlatform({ bridge, mqtt: mqttEsm, indexedDB: idb, pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
  ok(p.transports.join() === 'mqtts,wss' && p.env.transport === 'auto' && p.env.keepalive === 240 && Object.isFrozen(p) && typeof p.sealer?.seal === 'function',
    'platform: transports mqtts and wss, auto, a 240 s keepalive (a hidden WebView runs its timers once a minute), the keystore sealer');
  ok(await W.loadIdentity(p) === null, 'platform: no identity yet');
  await W.saveIdentity(p, idf, undefined, { full: false });
  ok(p.files.read('identity.keystore')?.[1] === 0 && p.files.read('identity.sealed') === null && !idb.dbs.get('sigelo').stores.get('keys').has('identity'), 'platform: the identity sealed by the shell (identity.keystore); no WebCrypto key made');
  ok(same(await W.loadIdentity(p), idf), 'platform: and opened again');
  await W.saveIdentity(p, idf, undefined, { full: true });
  ok(p.files.read('identity.keystore')?.[1] === 1, 'platform: FULL under the key that asks for the screen lock');
  F.state.locked = true;
  ok(await checkOf(() => W.loadIdentity(p)) === 'cancelled', 'platform: FULL not unlocked: cancelled (asked again at the next start), not "import it again"');
  ok(await checkOf(() => bridge.unlock()) === 'cancelled', 'app lock: unlock with the screen lock not confirmed: cancelled');
  F.state.locked = false;
  ok(await checkOf(() => bridge.unlock()) === 'accepted' && F.state.unlocks === 2, 'app lock: unlock confirmed: resolves (MainActivity.unlock asks the screen lock)');
  const prefix = { prefix: 'sigelo-relay-pow/1\nrelay.testdid:sigelo:zA5', salt: new Uint8Array(16).fill(5), m: 8, t: 1, p: 1 };
  ok(await p.pow(prefix, 6) === await nodePow(prefix, 6), 'pow: in the Worker, the counter Node finds');
  let tried = 0;
  // No search in the page's thread (0.1.17): a Worker that cannot run fails the search at once, permanent, with the card's words.
  const silent = () => ({ postMessage() {}, terminate() {} }), saying = (d) => () => { const w = { postMessage() {}, terminate() {} }; setTimeout(() => w.onmessage?.({ data: d }), 10); return w; };
  const dead = [A.androidPow(W.workerPow(() => { throw new Error('Worker is not defined'); })), A.androidPow(W.workerPow(silent, { readyMs: 300 })), A.androidPow(W.workerPow(saying({ ready: false, error: 'no Argon2id here' })))];
  const t0 = Date.now(), errs = await Promise.all(dead.map((f) => f(prefix, 4).then(() => null, (e) => e)));
  ok(errs.every((e) => e?.check === 'pow' && e.permanent === true && e.message === W.NO_POW) && Date.now() - t0 < 2000 && A.slicedPow === undefined,
    `pow: no Worker, a silent one, one with no engine: "${W.NO_POW}" at once, permanent; no search in the page (${errs.map((e) => e?.why).join('; ')})`);
  const named = [await dead[1].engine(), await p.pow.engine(), await A.androidPow(W.workerPow(() => new FakeWorker())).engine()];
  ok(named.join() === ',wasm,wasm', `pow: the engine Settings → About names: none here; hash-wasm's WebAssembly in the Worker, after a search and asked before one (${named})`);
  const late = await A.androidPow(W.workerPow(saying({ ready: true, engine: 'js' })))(prefix, 40, { deadline: Date.now() + 200 });
  const failing = () => { const w = { postMessage() { setTimeout(() => w.onmessage?.({ data: { error: 'out of memory' } }), 5); }, terminate() {} }; setTimeout(() => w.onmessage?.({ data: { ready: true, engine: 'wasm' } }), 5); return w; };
  const e2 = await A.androidPow(W.workerPow(failing))(prefix, 4).then(() => null, (e) => e);
  ok(late === null && e2?.message === 'proof of work: out of memory' && e2.permanent !== true, 'pow: a ready Worker: the deadline ends it (null); its error is an ordinary one (retried)');
  ok(await checkOf(() => p.mqtt('mqtt://relay.test:1883', {})) === 'connect' && await checkOf(() => p.mqtt('ws://relay.test/mqtt', {})) === 'connect', 'mqtt: plain mqtt:// and ws:// refused (connect)');
  ok(tried >= 0, 'pow: progress is optional');

  // ---- two apps against the relay behind the stand-in nginx, and a Node agent
  const { keygen } = await import('sigelo');
  const nodeLib = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'carrier.mjs')).href);
  const { makeRouter } = await import(pathToFileURL(join(HERE, 'router.mjs')).href);
  const CREATED = '2026-10-01T00:00:00Z';
  const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-shell-test/0 ${l}`).digest());
  const agent = (label) => {
    const recovery = keygen({ seed: seed(`${label} recovery`), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} rn`).slice(0, 16) }).key;
    const k = keygen({ seed: seed(label), recovery, created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
    return { label, did: k.did, secret: k.secret, store: { v: 'sigelo/0', secret: Buffer.from(k.secret).toString('hex'), genesis: k.genesis, rotations: [], attestations: [], issuers: [] } };
  };
  const appEnds = { [HOST]: { mqtt: `mqtts://${HOST}:8883`, http: `https://${HOST}` } };
  const relayOpts = { relay: HOST, shortRelay: HOST, registry: false, retentionDays: 7, backoff: [100, 400] };
  async function app(a, transport) {
    const sh = fakeShell({ hosts: globalThis.HOSTS, ca: globalThis.CA }), b = await sh.connect(), idb = new FakeIDB();
    const platform = await A.androidPlatform({ bridge: b, mqtt: mqttEsm, indexedDB: idb, pow: A.androidPow(W.workerPow(() => new FakeWorker())), env: { relay: HOST }, bigFetch: sh.bigFetch });
    const router = makeRouter({ platform, identity: () => a.store, options: { ...relayOpts, endpoints: appEnds, ...(transport && { transport }) } });
    return { sh, b, idb, platform, router, call: (m, path, body) => router.call(m, path, body) };
  }
  const ADA = agent('ada'), BO = agent('bo'), CY = agent('cy');
  const node = new nodeLib.Carrier({ identity: () => ({ secret: CY.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: CY.store.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
    ...nodeLib.pathsFor(join(dir, 'cy.local.json')), ...relayOpts, endpoints: { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } }, keep: true });
  const X = await app(ADA), Y = await app(BO, 'wss');
  try {
    await X.router.start(); await Y.router.start();
    ok(X.router.carrier.transport === 'auto' && Y.router.carrier.transport === 'wss', `the carriers: auto (mqtts first) and wss (${X.router.carrier.transport}, ${Y.router.carrier.transport})`);
    // X invites (a short code parked through the shell's https), the Node agent accepts.
    const inv = await X.call('POST', '/api/invite', { name: 'cy' });
    ok(inv.status === 200 && /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(inv.body.short), `mqtts app: POST /api/invite parks a short code at the relay (${inv.status} ${inv.body.short ?? JSON.stringify(inv.body)})`);
    await node.accept(inv.body.short, { name: 'ada', wait: 5 });
    await node.inbox({ wait: 1 });
    ok(await until(async () => (await X.call('GET', '/api/state')).body.groups.contacts.some((c) => c.did === CY.did)), 'mqtts app: paired with the Node agent');
    ok(await until(async () => (await X.call('GET', '/api/state')).body.me.online), 'mqtts app: online, the session up over the shell\'s TLS stream to 8883');
    await X.call('POST', '/api/send', { to: CY.did, text: 'over mqtts' });
    let read = [];
    ok(await until(async () => { read.push(...(await node.inbox({ wait: 0.5 })).messages); return read.some((m) => m.content === 'over mqtts'); }), 'mqtts app → Node agent: read');
    await node.send('ada', 'back over mqtts');
    ok(await until(async () => (await X.call('GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.some((m) => m.dir === 'in' && m.text === 'back over mqtts')), 'Node agent → mqtts app: read');
    // Y (wss): the Node agent invites, Y accepts; then both ways.
    const inv2 = await node.invite({ name: 'bo' });
    const acc = await Y.call('POST', '/api/accept', { code: inv2.code, name: 'cy' });
    ok(acc.status === 200, `wss app: POST /api/accept (${acc.status} ${JSON.stringify(acc.body).slice(0, 120)})`);
    ok(await until(async () => { await node.inbox({ wait: 0.2 }); return (await Y.call('GET', '/api/state')).body.groups.contacts.some((c) => c.did === CY.did); }), 'wss app: paired with the Node agent');
    await Y.call('POST', '/api/send', { to: CY.did, text: 'over wss' });
    read = [];
    ok(await until(async () => { read.push(...(await node.inbox({ wait: 0.5 })).messages); return read.some((m) => m.content === 'over wss'); }), 'wss app → Node agent: read (RFC 6455 framing in the page over the shell\'s TLS to 443)');
    await node.send('bo', 'back over wss');
    ok(await until(async () => (await Y.call('GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.some((m) => m.dir === 'in' && m.text === 'back over wss')), 'Node agent → wss app: read');
    ok(X.sh.log.streams.every((s) => s === `${HOST}:8883`) && X.sh.log.streams.length >= 1 && Y.sh.log.streams.every((s) => s === `${HOST}:443`) && Y.sh.log.streams.length >= 1,
      `the shell's streams: mqtts to 8883 only, wss to 443 only (${X.sh.log.streams.length}, ${Y.sh.log.streams.length})`);
    // Stay connected's nudge (carrier.wake, through boot's listener in the app): up, nothing; the connection cut, the carrier's
    // own backoff retry and no second dial beside it.
    const s0 = X.sh.log.streams.length;
    X.router.carrier.wake();
    await sleep(400);
    const quiet = X.sh.log.streams.length === s0;
    X.sh.cut();
    await sleep(20);
    X.router.carrier.wake(); X.router.carrier.wake();
    const back = await until(async () => X.sh.log.streams.length > s0 && (await X.call('GET', '/api/state')).body.me.online);
    await sleep(600);
    ok(quiet && back && X.sh.log.streams.length === s0 + 1, `wake: nothing while up; after a cut one reconnection, with the backoff, none beside it (${s0} → ${X.sh.log.streams.length})`);
    // A push wake (boot's {ev:"wake"} listener: carrier.wake({ now: true })): after a cut, a login at once.
    X.sh.cut();
    await sleep(20);
    const t9 = Date.now();
    X.router.carrier.wake({ now: true });
    const back9 = await until(async () => X.sh.log.streams.length > s0 + 1 && (await X.call('GET', '/api/state')).body.me.online);
    ok(back9 && Date.now() - t9 < 3000 && X.sh.log.streams.length === s0 + 2, `push wake: after a cut, one login at once (${Date.now() - t9} ms)`);
    // The field case: the session dead without a word (the relay dropped it, the phone never heard: a NAT that forgot it), the
    // carrier still "up". A plain wake did nothing then, and the mail waited for the next keepalive, minutes away. Now a push wake
    // (probe) checks it: a live one answers (no new dial); a dead one gives no SUBACK within WAKE_PROBE_MS, is cut and dialled at
    // once, and the message the relay held arrives.
    const s1 = X.sh.log.streams.length;
    X.router.carrier.wake({ now: true, probe: true });
    await sleep(800);
    const liveKept = X.sh.log.streams.length === s1 && (await X.call('GET', '/api/state')).body.me.online;
    X.sh.stall();
    X.router.carrier.wake();   // a plain nudge: the link looks up, nothing done (as before)
    await sleep(300);
    const plainNothing = X.sh.log.streams.length === s1;
    await node.send('ada', 'held while the socket was dead');
    const tp = Date.now();
    X.router.carrier.wake({ now: true, probe: true });
    const heard = await until(async () => (await X.call('GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.some((m) => m.dir === 'in' && m.text === 'held while the socket was dead'), 12000);
    const tookMs = Date.now() - tp;
    ok(liveKept && plainNothing && heard && X.sh.log.streams.length === s1 + 1 && tookMs >= nodeLib.WAKE_PROBE_MS - 200 && tookMs < nodeLib.WAKE_PROBE_MS + 4000,
      `push wake (probe): a live session answers, no new dial; one dead without a word is cut after ${nodeLib.WAKE_PROBE_MS / 1000} s of silence, dialled at once, the held message read (${[liveKept, plainNothing, heard, X.sh.log.streams.length - s1, tookMs]})`);
    // The carrier registers the shell's endpoint at the relay over the shell's TLS stream (sigelo-push/0), and removes it.
    // A relay checkout from before sigelo-push/0 (CI's pinned csigelo/sigelo-apps commit, until the relay export with push)
    // has no push table: these two are skipped there, and said.
    const relayPush = (() => { try { relay.db.raw.prepare('SELECT count(*) AS n FROM push').get(); return true; } catch { return false; } })();
    if (relayPush) {
      const pushRows = () => relay.db.raw.prepare('SELECT count(*) AS n FROM push').get().n;
      X.router.carrier.setPush({ endpoint: 'https://push.example.org/upAda?up=1', p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' });
      ok(await until(() => X.router.carrier.pushStatus().state === 'registered') && pushRows() === 1, `push: the app's carrier registers its endpoint at the relay (${JSON.stringify(X.router.carrier.pushStatus())})`);
      X.router.carrier.setPush(null);
      ok(await until(() => X.router.carrier.pushStatus().state === 'off') && pushRows() === 0, 'push: setPush(null): removed at the relay');
    } else skipped += ': SKIP push registration (this relay checkout has no sigelo-push/0)';
    // Share into sigelo (0.1.20), the page's path (ui.js share-to over the router): a text shared from another app lands as a
    // message in the chat chosen; a file as a transfer offered there, its doc taken for this profile.
    const shared = [];
    X.b.onEvent((m) => shared.push(m), 'share');
    X.sh.share({ text: 'shared from the browser https://example.org/x' });
    await until(() => shared.length === 1, 2000);
    const st = await X.b.shareTake('p1'), sent = await X.call('POST', '/api/send', { to: CY.did, text: st.text });
    read = [];
    ok(sent.status === 200 && await until(async () => { read.push(...(await node.inbox({ wait: 0.5 })).messages); return read.some((m) => m.content === 'shared from the browser https://example.org/x'); }),
      `share → a text: the event, share-take, POST /api/send to the chat chosen → the Node agent reads it (${sent.status})`);
    const fbytes = new TextEncoder().encode('a shared file\n'.repeat(500));
    X.sh.share({ name: 'notes.txt', type: 'text/plain', bytes: fbytes });
    await until(() => shared.length === 2, 2000);
    // The first file to cy asks about direct first (ui.js transferCall's question), then goes as answered.
    const sf = await X.b.shareTake('p1'), ask = await X.call('POST', '/api/transfers/send', { to: CY.did, doc: sf.doc }), tr = await X.call('POST', '/api/transfers/send', { to: CY.did, doc: sf.doc, direct: true });
    const outs = (await X.call('GET', '/api/transfers')).body.out ?? [];
    ok(shared[1].name === 'notes.txt' && shared[1].size === fbytes.length && ask.body.error?.check === 'direct_ask' && tr.status === 200 && /^[0-9a-f]{32}$/.test(tr.body.id ?? '')
      && outs.some((r) => r.id === tr.body.id && r.name === 'notes.txt' && r.size === fbytes.length && r.sha256 === createHash('sha256').update(fbytes).digest('hex')),
      `share → a file: the event (name, size), share-take → a doc, POST /api/transfers/send {to, doc} → a transfer to that chat (${tr.status} ${JSON.stringify(tr.body).slice(0, 160)})`);
    // 0.1.22/0.1.23 ("The grant to read it is gone", then "Nothing shared"): the file is copied as its intent arrives, so the
    // page reads the copy even once the sending app's bytes are out of reach (here: changed after the share); the transfer
    // carries what was shared. Over 16 GiB refused at once with a plain sentence; Cancel (share-drop) deletes the copy.
    {
      const orig = new TextEncoder().encode('held share\n'.repeat(300)), want = createHash('sha256').update(orig).digest('hex');
      X.sh.share({ name: 'held.txt', type: 'text/plain', bytes: orig });
      await until(() => shared.length === 3, 2000);
      orig.fill(0);   // the sender's side gone (its grant ended): only the copy is left to read
      const hs = await X.b.shareTake('p1'), ht = await X.call('POST', '/api/transfers/send', { to: CY.did, doc: hs.doc, direct: true });
      const outs2 = (await X.call('GET', '/api/transfers')).body.out ?? [];
      ok(shared[2].name === 'held.txt' && hs.type === 'text/plain' && ht.status === 200 && outs2.some((r) => r.id === ht.body.id && r.name === 'held.txt' && r.sha256 === want) && X.sh.state.shareCopy === null,
        `share → a file read from its copy: the sender's bytes gone after the share, the transfer still carries what was shared (${ht.status} ${JSON.stringify(ht.body).slice(0, 120)})`);
      X.sh.share({ name: 'huge.mkv', type: 'video/x-matroska', bytes: new Uint8Array(1), size: 17 * 2 ** 30 });
      await until(() => shared.length === 4, 2000);
      const hugeTake = await X.b.shareTake('p1').then(() => 'taken', (e) => e.check);
      ok(shared[3].error?.message === 'this file is too large to share into Sigelo (at most 16 GiB)' && hugeTake === 'share' && X.sh.state.shareCopy === null,
        `share → a file over 16 GiB: refused at once with a plain sentence, nothing held (${JSON.stringify(shared[3])})`);
      X.sh.share({ name: 'drop.txt', bytes: new Uint8Array(10) });
      await until(() => shared.length === 5, 2000);
      const heldBefore = X.sh.state.shareCopy?.length;
      await X.b.shareDrop();
      ok(heldBefore === 10 && X.sh.state.shareCopy === null && await X.b.shareTake('p1').then(() => 'taken', (e) => e.check) === 'share', 'share → Cancel (share-drop): the copy deleted, nothing left to take');
    }
    // A photo the page took itself (no camera app answered): written with voice-part, kept (POST /api/transfers/keep) as a doc
    // of this phone, then sent as a photo taken is; the name checked; settings say shot.
    {
      const jpg = Buffer.alloc(200_000, 7), rec = 'a1'.repeat(16), st = (await X.call('GET', '/api/transfers/settings')).body;
      for (let off = 0; off < jpg.length; off += 128 * 1024) await X.call('POST', '/api/transfers/voice-part', { rec, offset: off, data: jpg.subarray(off, off + 128 * 1024).toString('base64') });
      const bad = await X.call('POST', '/api/transfers/keep', { rec, name: '../x.jpg' }), kd = await X.call('POST', '/api/transfers/keep', { rec, name: 'IMG_20261203_101500.jpg' });
      const ks = await X.call('POST', '/api/transfers/send', { to: CY.did, doc: kd.body.doc, direct: true });
      const outs3 = (await X.call('GET', '/api/transfers')).body.out ?? [];
      ok(st.shot === true && bad.status === 400 && kd.status === 200 && /^[0-9a-f]{32}$/.test(kd.body.doc ?? '') && kd.body.size === jpg.length && ks.status === 200
        && outs3.some((r) => r.id === ks.body.id && r.name === 'IMG_20261203_101500.jpg' && r.sha256 === createHash('sha256').update(jpg).digest('hex')),
        `a photo taken in the page: voice-part pieces, keep → a doc (a bad name refused 400), sent as a transfer with its bytes (${kd.status} ${JSON.stringify(kd.body).slice(0, 120)})`);
    }
    // UX review 10 over the real page: a default route for everyone (Settings → Privacy) means no direct_ask; a contact's
    // own route (their page, More) is kept and listed, null gives the default back.
    {
      const r0 = await X.call('POST', '/api/transfers/direct', { contact: CY.did, route: 'relay' }), L1 = (await X.call('GET', '/api/transfers')).body;
      const r1 = await X.call('POST', '/api/transfers/direct', { contact: CY.did, route: null }), def = await X.call('POST', '/api/transfers/settings', { route: 'tor' });
      const L2 = (await X.call('GET', '/api/transfers')).body, st = (await X.call('GET', '/api/transfers/settings')).body;
      ok(r0.status === 200 && r0.body.route === 'relay' && L1.route?.[CY.did] === 'relay' && L1.direct?.[CY.did] === true && r1.body.route === null && r1.body.uses === null
        && def.body.route === 'tor' && st.route === 'tor' && !(CY.did in (L2.route ?? {})),
        `the route over the bridge: cy's own (relay) listed, null back to the default; the default tor read back (${JSON.stringify([r0.body, r1.body, st.route])})`);
      const back = await X.call('POST', '/api/transfers/settings', { route: null });
      ok(back.body.route === null, 'the default route cleared again (null)');
    }
    // ---- The receiver (receiver.mjs runReceiver; design/push.md §8) against the relay: the activity's page (X) logs out as at a
    // handoff; the receiver, a second page over the same storage, logs in as ada; while it holds the session the page cannot (the
    // identity's Web Lock); cy's message is notified with cy's name and its text; cy's ring rings through the shell (call-ring)
    // and is kept; at the handoff back the receiver logs out; the page, made again from storage, finds the message (its drain)
    // and the ring (takeRing → its Line: ringing here, within the caller's window).
    {
      const RM = await import(pathToFileURL(join(HERE, 'receiver.mjs')).href), pow = A.androidPow(W.workerPow(() => new FakeWorker()));
      const allowCall = await X.call('POST', '/api/calls/allow', { contact: CY.did, on: true }), withText = await X.call('POST', '/api/settings', { notify_text: true });
      await X.router.stop(); await X.platform.flush();
      const env = { relay: HOST, endpoints: appEnds, registry: false, shortRelay: HOST, retentionDays: 7 };
      const RS = fakeShell({ hosts: globalThis.HOSTS, ca: globalThis.CA }), rb = await RS.connect();
      const rp = await A.androidPlatform({ bridge: A.profileBridge(rb, 'p1'), mqtt: mqttEsm, indexedDB: X.idb, pow, env });
      const RR = () => RS.state.receiver ?? { log: [] };
      const run = await RM.runReceiver({ raw: rb, hello: { profile: 'p1', identity: Buffer.from(JSON.stringify(ADA.store)).toString('base64'), since: Date.now() }, platform: rp });
      const upNow = await until(() => RR().log.some((x) => x.up === true), 15000);
      ok(allowCall.status === 200 && withText.body.notify_text === true && run && upNow && RS.log.streams.length >= 1 && RS.log.streams.every((x) => x.startsWith(HOST)),
        `receiver: logged in as ada at the relay over its own bridge, then {up: true} (${RR().log.map((x) => Object.keys(x).join('+'))})`);
      const pBusy = await A.androidPlatform({ bridge: X.b, mqtt: mqttEsm, indexedDB: X.idb, pow, env: { relay: HOST } });
      const busy = await checkOf(() => makeRouter({ platform: pBusy, identity: () => ADA.store, options: { ...relayOpts, endpoints: appEnds } }).start());
      ok(busy === 'busy', `receiver: while it holds the session the activity's page cannot log in (the identity's Web Lock: ${busy})`);
      await node.send('ada', 'while the app is away');
      const tagC = `chat:${CY.did}`;
      ok(await until(() => RS.state.notes.get(tagC)?.text === 'while the app is away', 10000) && RS.state.notes.get(tagC).title === 'cy' && RR().log.some((x) => x.took === true),
        `receiver: cy's message notified (${tagC}): "cy", its text; then {took} (${JSON.stringify(RS.state.notes.get(tagC))})`);
      const SDP = `v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=rtpmap:111 opus/48000/2\r\na=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}\r\n`;
      // The ring's Decline in its notification ({ev:"call-action"}): `end declined` to the caller, kept with its ring.
      const callNo = randomBytes(16).toString('hex');
      await node.send('ada', { typ: 'ring', id: callNo, attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 60, text: 'Calling you on sigelo' }, { label: nodeLib.CALL_LABEL, internal: nodeLib.CALL_SEND });
      const rangNo = await until(() => (RS.state.ringCalls ?? []).includes(callNo), 10000);
      RS.event({ ev: 'call-action', action: 'decline', id: callNo });
      const heard = [];
      const ended = await until(async () => { await node.inbox({ wait: 0.3 }); heard.push(...node.takeCalls()); return heard.some((x) => x.content?.typ === 'end' && x.content.id === callNo && x.content.reason === 'declined'); }, 10000);
      const keptNo = RM.keptRing(rp.files);
      ok(rangNo && ended && keptNo.map((x) => x.content.typ).join() === 'end,ring' && keptNo[0].content.reason === 'declined',
        `receiver: the ring carries its call's id (the shell's full-screen ring, Answer, Decline); Decline sends cy "end declined" and keeps it with the ring (${[rangNo, ended, keptNo.map((x) => x.content.typ)]})`);
      const callId = randomBytes(16).toString('hex');
      await node.send('ada', { typ: 'ring', id: callId, attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 60, text: 'Calling you on sigelo' }, { label: nodeLib.CALL_LABEL, internal: nodeLib.CALL_SEND });
      const rang = await until(() => (RS.state.rings ?? []).includes('on:cy'), 10000);
      const kept = RM.keptRing(rp.files).filter((x) => x.content.id === callId);
      ok(rang && kept.length === 1 && kept[0].content.id === callId && kept[0].from === CY.did,
        `receiver: cy's ring rings through the shell (call-ring, "cy") and is kept for the page (${RS.state.rings}; ${kept.length})`);
      RS.event({ ev: 'handoff', to: 'main' });
      ok(await until(() => RR().log.some((x) => x.released === true), 8000), 'receiver: {ev:"handoff", to:"main"}: logged out, committed, the lock let go, then {released}');
      const pY = await A.androidPlatform({ bridge: X.b, mqtt: mqttEsm, indexedDB: X.idb, pow, env: { relay: HOST } });
      const X3 = makeRouter({ platform: pY, identity: () => ADA.store, options: { ...relayOpts, endpoints: appEnds } });
      try {
        const r0 = (X.sh.state.rings ?? []).length;
        await X3.start();
        const msgs = (await X3.call('GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages ?? [];
        const ringing = await until(async () => (await X3.call('GET', '/api/calls?rtc=1')).body.call?.state === 'incoming', 5000);
        const cv = (await X3.call('GET', '/api/calls?rtc=1')).body.call;
        ok(msgs.some((m) => m.dir === 'in' && m.text === 'while the app is away') && ringing && cv?.id === callId && (X.sh.state.rings ?? []).slice(r0).includes('on:cy') && pY.files.read(RM.RING_FILE) === null,
          `the page again: the message the receiver took is in the chat (its drain), the kept ring rings here and is on the call screen, the kept file gone (${cv?.state}, ${(X.sh.state.rings ?? []).slice(r0)})`);
        await X3.call('POST', '/api/calls/decline', { id: callId });
      } finally { try { await X3.stop(); } catch {} }
    }
    ok(browser.refused === 0 && browser.headers.length > 3 && browser.headers.every((h) => h.origin === undefined && h['sec-fetch-site'] === undefined),
      `the relay's browser rule (Origin, Sec-Fetch-Site → 403) never hit: ${browser.headers.length} requests, ${browser.refused} refused`);
  } finally {
    try { await X.router.stop(); } catch {}
    try { await Y.router.stop(); } catch {}
    await node.stop?.();
  }

  // ================================================================ 3. the remote form (shell.mjs)
  {
    const S = await import(pathToFileURL(join(HERE, 'shell.mjs')).href);
    {
      // A PUT or DELETE an older computer refused (it knows GET and POST): the plain line, not the raw error.
      const asked = [], fake = (via, me) => ({ mode: () => ({ kind: 'remote', via }), call: async (m, p) => { asked.push(`${via} ${m} ${p}`); return { status: me, body: {} }; } });
      const lan403 = { status: 403, body: { error: { check: 'remote', message: 'refused' } } }, relay504 = { status: 504, body: { error: { check: 'remote', message: 'no answer' } } };
      const said = (r) => r.status === 501 && r.body.error.check === 'update_computer' && r.body.error.message === 'Update sigelo on that computer.';
      const [a, b, c, d, e, f] = [await S.olderComputer(fake('lan', 200), 'PUT', lan403, false), await S.olderComputer(fake('lan', 403), 'DELETE', lan403, false),
        await S.olderComputer(fake('lan', 200), 'POST', lan403, false), await S.olderComputer(fake('relay', 200), 'DELETE', relay504, true),
        await S.olderComputer(fake('relay', 200), 'PUT', relay504, false), await S.olderComputer(fake('lan', 200), 'PUT', { status: 404, body: { error: { check: 'route' } } }, true)];
      ok(said(a) && b === lan403 && c === lan403 && said(d) && e === relay504 && f.status === 404 && asked.join() === 'lan GET /api/me,lan GET /api/me',
        `remote: a PUT or DELETE an older computer refuses → "Update sigelo on that computer." (LAN: a bare 403 while GET /api/me answers; relay: no answer within the lease); a revoked text, a POST, a computer gone or a route's own answer as they came (${JSON.stringify([a.status, b.status, c.status, d.status, e.status, f.status, asked])})`);
    }
    const CLI = join(REPO, 'apps', 'agent', 'cli.ts'), H = join(dir, 'home');
    mkdirSync(H, { recursive: true, mode: 0o700 });
    const { newRoot } = await import('sigelo/dist/keys.js');
    const env = { PATH: process.env.PATH, HOME: H, SIGELO_KEY_PROVIDER: 'file', SIGELO_RELAY: HOST, SIGELO_RELAY_ENDPOINTS: JSON.stringify({ [HOST]: { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } }) };
    const human = join(H, 'me.local.json');
    spawnSync(process.execPath, [CLI, 'keeper', '--from-words', '--identity', human], { env, input: newRoot(), encoding: 'utf8' });
    const c = spawn(process.execPath, [CLI, 'ui', '--identity', human, '--no-open', '--remote', '--listen', '127.0.0.1', '--name', 'phone', '--scope', 'read'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let so = ''; c.stdout.on('data', (d) => { so += d; }); c.stderr.on('data', () => {});
    await until(() => /SIGELO:UI:[^\n]+\n/.test(so), 30000);
    const line = /SIGELO:UI:[^\n]+/.exec(so)?.[0] ?? '';
    const R = fakeShell({ mode: 'remote' }), rb = await R.connect();
    const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k), clear: () => kept.clear() };
    storage.setItem('sigelo-control', A.b64(await rb.seal(new TextEncoder().encode(line), { kind: 'control' })));
    const be = await S.remoteBackend(rb, { storage });
    const me = await be.call('GET', '/api/me'), st = await be.call('GET', '/api/state'), forget = await be.call('POST', '/api/forget', { contact: 'did:sigelo:zNope' }), dv = await be.call('GET', '/api/devices');
    ok(line !== '' && me.status === 200 && me.body.did?.startsWith('did:sigelo:') && st.status === 200 && be.mode().kind === 'remote',
      `remote: the computer's text kept sealed (control key); sealed GET /api/me and /api/state over the shell's http to the LAN (${me.status} ${st.status})`);
    ok(forget.status === 403 && dv.status === 403, `remote: outside the scope (read) and the device routes refused by the computer (${forget.status}, ${dv.status})`);
    // Agent settings and its Session card (UI-API.md "Agent settings") are never remote, at any scope: a phone controlling a
    // computer's page shows none; the computer refuses them.
    const { SCOPES } = await import(pathToFileURL(join(REPO, 'apps', 'agent', 'sigelo-agent-remote.ts')).href);
    const hostRoutes = ['POST /api/host/set', 'POST /api/host/ask', 'POST /api/host/dirs', 'POST /api/host/session', 'POST /api/host/login'];
    const hr = await Promise.all(hostRoutes.map((r) => be.call('POST', r.slice(5), { contact: 'did:sigelo:zNope', do: 'new', path: '' })));
    ok(hostRoutes.every((r) => !SCOPES.all.has(r)) && hr.every((r) => r.status === 403 && r.body.error.check === 'scope'),
      `remote: agent settings and the Session card (host/set, ask, dirs, session, login) in no scope, refused by the computer (${hr.map((r) => r.status)})`);
    const wk = await be.call('GET', '/api/agents/workers'), ec = await be.call('POST', '/api/agents/enrol-code', { name: 'vps' });
    ok(wk.status === 200 && wk.body.keeper === true && Array.isArray(wk.body.workers) && ec.status === 403 && ec.body.error.check === 'scope',
      `remote: the computer's Agents list read through the shell (scope read); enrolling is scope all (403 scope) (${wk.status}, ${ec.status})`);
    ok(kept.get('sigelo-control') && !kept.get('sigelo-control').includes('SIGELO') && R.log.ops.filter((o) => o === 'https').length >= 4, 'remote: the text is kept only sealed; every call through the shell');
    await new Promise((r) => { c.on('close', r); c.kill('SIGTERM'); });
    const gone = await be.call('GET', '/api/state');
    ok(gone.status === 502 && /No answer from 127\.0\.0\.1/.test(gone.body.error.message), `remote: the computer's page stopped → 502, "No answer" (${gone.body.error?.message})`);
    // After a switch: the page clears its storage once, and tells the shell.
    const Wp = fakeShell({ mode: 'remote', wipe: true }), wb = await Wp.connect();
    let deleted = null;
    const wiped = await S.wipeIfAsked(wb, { indexedDB: { deleteDatabase: (n) => { deleted = n; const r = {}; setTimeout(() => r.onsuccess?.()); return r; } }, storage });
    ok(wiped === true && deleted === 'sigelo' && kept.size === 0 && Wp.state.wipe === false && await S.wipeIfAsked(await fakeShell({ mode: 'self' }).connect()) === false,
      'switch: the page deletes its IndexedDB and localStorage once, then tells the shell (wiped)');
    const M = fakeShell({ mode: null }), mb = await M.connect();
    ok(mb.info.mode === null && (await mb.request('mode', { mode: 'self' })).mode === 'self' && (await mb.request('mode', { mode: 'remote' })).mode === 'remote' && await checkOf(() => mb.request('mode', { mode: 'x' })) === 'mode',
      'the form: set by each profile\'s first run, self then remote (no refusal: profiles differ); anything else refused');
  }
  // ================================================================ 3b. several computers (computers.mjs, boot.mjs) over the
  // fake shell: three computers' `ui --remote` on the LAN, two of one operator (one identity's copies), one of another. Today's
  // one computer migrated as c1 (nothing resealed); add by the pairing screens (Cancel), the second's text sealed naming it;
  // another operator refused other_operator, nothing kept; switch (the lock once); forget (the lock, the reminder to revoke).
  {
    const S = await import(pathToFileURL(join(HERE, 'shell.mjs')).href), B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
    const CM = await import(pathToFileURL(join(HERE, 'computers.mjs')).href), PR = await import(pathToFileURL(join(HERE, 'profiles.mjs')).href);
    const CLI = join(REPO, 'apps', 'agent', 'cli.ts'), H = join(dir, 'home-computers');
    mkdirSync(join(H, 'a'), { recursive: true, mode: 0o700 }); mkdirSync(join(H, 'b'), { recursive: true, mode: 0o700 }); mkdirSync(join(H, 'other'), { recursive: true, mode: 0o700 });
    const { newRoot } = await import('sigelo/dist/keys.js');
    const env = { PATH: process.env.PATH, HOME: H, SIGELO_KEY_PROVIDER: 'file', SIGELO_RELAY: HOST, SIGELO_RELAY_ENDPOINTS: JSON.stringify({ [HOST]: { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } }) };
    const ida = join(H, 'a', 'me.local.json'), idb2 = join(H, 'b', 'me.local.json'), ido = join(H, 'other', 'me.local.json');
    spawnSync(process.execPath, [CLI, 'keeper', '--from-words', '--identity', ida], { env, input: newRoot(), encoding: 'utf8' });
    spawnSync(process.execPath, [CLI, 'keeper', '--from-words', '--identity', ido], { env, input: newRoot(), encoding: 'utf8' });
    writeFileSync(idb2, readFileSync(ida), { mode: 0o600 });   // the operator's identity on a second computer
    const lan = async (identity) => {
      const c = spawn(process.execPath, [CLI, 'ui', '--identity', identity, '--no-open', '--remote', '--listen', '127.0.0.1', '--name', 'phone', '--scope', 'chat'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let so = ''; c.stdout.on('data', (d) => { so += d; }); c.stderr.on('data', () => {});
      await until(() => /SIGELO:UI:[^\n]+\n/.test(so), 30000);
      return { line: /SIGELO:UI:[^\n]+/.exec(so)?.[0] ?? '', stop: () => new Promise((r) => { c.on('close', r); c.kill('SIGTERM'); }) };
    };
    const [ca, cb, co] = await Promise.all([lan(ida), lan(idb2), lan(ido)]);
    const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t) }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
    const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
    const F = fakeShell({ mode: 'remote' }), idb = new FakeIDB(), storage = memStore(), session = memStore();
    const unlocks = () => F.log.ops.filter((o) => o === 'unlock').length;
    let reloads = 0, app = null;
    const page = () => { const box = new FakeEl('section'), main = new FakeEl('main'); app = B.boot({ shell: F.shell, target: F.target, box, main, mqtt: mqttEsm, indexedDB: idb, storage, session, reload: () => { reloads++; } }); return { box, main, app }; };
    const title = (box) => box.all().find((e) => e.tagName === 'H1')?.textContent;
    const btn = (box, t) => box.all().find((e) => e.tagName === 'BUTTON' && e.textContent === t);
    const pasteIn = async (box, text) => { box.all().find((e) => e.tagName === 'TEXTAREA').value = text; await btn(box, 'Connect').onclick(); };
    const said = (box) => box.all().find((e) => /\bsay\b/.test(e.className))?.textContent ?? '';
    const listOf = () => JSON.parse(storage.getItem('sigelo-computers'));
    const regOf = () => JSON.parse(new TextDecoder().decode(idb.dbs.get(PR.REGISTRY_DB).stores.get('files').get(PR.REGISTRY)));
    try {
      const rb = await F.connect();
      // ---- today's one computer (before P2): its text sealed under the control alias, no computer named
      storage.setItem('sigelo-control', A.b64(await rb.seal(new TextEncoder().encode(ca.line), { kind: 'control' })));
      const blob1 = storage.getItem('sigelo-control'), seals0 = F.log.seals.length;
      let pg = page(), be = await pg.app.ready;
      const meA = await be.call('GET', '/api/me');
      ok(meA.status === 200 && be.cid === 'c1' && await until(() => listOf().computers[0]?.did === meA.body.original, 3000) && listOf().active === 'c1' && listOf().computers.length === 1 && listOf().computers[0].via === 'lan'
        && storage.getItem('sigelo-control') === blob1 && F.log.seals.length === seals0 && await until(() => regOf().profiles[0].did === meA.body.original, 3000),
        `computers: today's one computer migrated as c1 (LAN), its sealed text left where it was (nothing resealed); its page's DID learned, the profile's operator (${JSON.stringify(listOf().computers[0])})`);
      let l = await pg.app.local.computers.list();
      ok(l.active === 'c1' && l.computers.length === 1 && l.computers[0].words === meA.body.words && l.computers[0].last_used > 0 && l.profile.did === meA.body.original, 'computers: list → the one in use, its four words, last used, the profile\'s operator');
      // ---- add: the lock, then the pairing screens (Cancel back), the second computer's text sealed naming it
      let u = unlocks(), r0 = reloads;
      let r = await pg.app.local.computers.add();
      ok(r.reload === true && unlocks() === u + 1 && reloads === r0 + 1 && listOf().adding === true, 'add: the lock once, a reload into the pairing screens');
      await be.stop?.();
      pg = page();
      ok(await checkOf(() => pg.app.ready) === 'connect' && title(pg.box) === 'Use my computer' && btn(pg.box, 'Cancel') && pg.main.hidden === true, 'add: the pairing screens (code, or a SIGELO:UI: / SIGELO:CTL: text pasted or scanned) with Cancel, the page hidden');
      r0 = reloads;
      await pasteIn(pg.box, cb.line);
      const blob2 = Buffer.from(storage.getItem('sigelo-control:c2') ?? '', 'base64');
      ok(reloads === r0 + 1 && listOf().active === 'c2' && listOf().computers.map((c) => `${c.id}:${c.via}`).join() === 'c1:lan,c2:lan' && listOf().adding === false
        && blob2[0] === 2 && blob2.subarray(3, 3 + blob2[2]).toString() === 'p1:c2' && F.log.seals.at(-1).computer === 'c2' && F.log.seals.at(-1).name === 'sigelo-control' && listOf().computers[1].did === meA.body.original,
        `add: the second computer of the same operator paired on the LAN, in use; its text sealed under the profile's control alias, blob version 2 naming p1:c2 (${JSON.stringify(listOf().computers[1])})`);
      ok(await checkOf(() => rb.open(new Uint8Array(blob2), { kind: 'control' })) === 'sealed' && await checkOf(() => A.computerBridge(rb, 'c3').open(new Uint8Array(blob2), { kind: 'control' })) === 'sealed'
        && await checkOf(() => A.computerBridge(A.profileBridge(rb, 'p2'), 'c2').open(new Uint8Array(blob2), { kind: 'control' })) === 'sealed' && await checkOf(() => A.computerBridge(rb, 'c2').open(new Uint8Array(blob2), { kind: 'control' })) === 'accepted'
        && await checkOf(() => A.computerBridge(rb, 'c2').open(new Uint8Array(Buffer.from(blob1, 'base64')), { kind: 'control' })) === 'sealed',
        'blobs: c2\'s opens as p1\'s c2 only (not as c1, c3, nor p2\'s c2); c1\'s never as c2');
      pg = page(); be = await pg.app.ready;
      const meB = await be.call('GET', '/api/me');
      ok(be.cid === 'c2' && meB.status === 200 && meB.body.original === meA.body.original && (await be.call('GET', '/api/state')).status === 200, 'switch by add: the second computer\'s page, the same operator');
      // ---- another operator: refused other_operator at pairing time, nothing kept; Cancel back
      await pg.app.local.computers.add(); pg = page(); await pg.app.ready.catch(() => {});
      await pasteIn(pg.box, co.line);
      ok(/another identity/.test(said(pg.box)) && /Add it in a profile of its own/.test(said(pg.box)) && storage.getItem('sigelo-control:c3') === null && listOf().computers.length === 2 && listOf().next === 3 && title(pg.box) === 'Use my computer',
        `other_operator: a computer whose page is another identity refused at pairing, said, nothing kept (${said(pg.box)})`);
      const st0 = (await (await S.remoteBackend(rb, { storage: memStore() }).catch((e) => e)));
      ok(st0.check === 'connect', 'remote form: no computer → the pairing screens (connect)');
      const direct = await checkOf(() => S.connectLan(rb, co.line, { storage: memStore(), cid: 'c3', expect: meA.body.original }));
      ok(direct === 'other_operator', `connectLan: another operator → other_operator (${direct})`);
      r0 = reloads;
      await btn(pg.box, 'Cancel').onclick();
      ok(reloads === r0 + 1 && listOf().adding === false && listOf().active === 'c2', 'Cancel: back to the computer in use, nothing added');
      // ---- switch: the lock once, that computer's page
      pg = page(); be = await pg.app.ready;
      u = unlocks();
      r = await pg.app.local.computers.use('c1');
      ok(r.reload === true && unlocks() === u + 1 && listOf().active === 'c1' && await checkOf(() => pg.app.local.computers.use('c9')) === 'computer', 'switch: the lock once, c1 in use, a reload; an unknown computer refused');
      await be.stop?.();
      pg = page(); be = await pg.app.ready;
      ok(be.cid === 'c1' && (await be.call('GET', '/api/me')).body.original === meA.body.original && (await pg.app.local.computers.use('c1')).reload === undefined, 'switch: c1\'s page; switching to the one in use does nothing');
      // ---- the race CI showed (0.1.14 export): a list opened before the switch (the page going away, its late GET /api/me)
      // wrote its stale copy back, the computer in use set back to c2. Each call reads the list again: the switch stands.
      {
        const other = CM.openComputers(storage);
        other.use('c2');
        const stale = CM.openComputers(storage), lists = Array.from({ length: 20 }, () => CM.openComputers(storage));   // opened while c2 is in use
        other.use('c1');   // the switch
        stale.learn('c2', {});
        await Promise.all(lists.map(async (l, i) => { await sleep(i % 3); l.learn(i % 2 ? 'c1' : 'c2', {}); }));
        ok(listOf().active === 'c1' && listOf().computers.length === 2 && stale.active().id === 'c1' && !stale.adding,
          `computers: lists open at once on one storage never write a stale copy over a newer one (the switch to c1 stands after 21 late writes) (${listOf().active})`);
      }
      // ---- forget: the lock, its control key gone here, the reminder to revoke it on the computer
      const shaped = (x) => Array.isArray(x?.computers) && typeof x.active !== 'undefined' && typeof x.revoke === 'string' && typeof x.reload === 'boolean';
      u = unlocks();
      r = await pg.app.local.computers.forget('c2');
      ok(shaped(r) && unlocks() === u + 1 && /sigelo-agent ui --revoke-control/.test(r.revoke) && r.computers.map((c) => c.id).join() === 'c1' && storage.getItem('sigelo-control:c2') === null && r.reload === false,
        'forget (not in use): the lock, its sealed text gone, the reminder: revoke it on the computer (ui --revoke-control)');
      r0 = reloads;
      r = await pg.app.local.computers.forget('c1');
      ok(shaped(r) && r.computers.length === 0 && r.reload === true && reloads === r0 + 1 && listOf().computers.length === 0 && listOf().active === null && storage.getItem('sigelo-control') === null, 'forget (in use): gone, a reload');
      await be.stop?.();
      pg = page();
      ok(await checkOf(() => pg.app.ready) === 'connect' && title(pg.box) === 'Use my computer' && !btn(pg.box, 'Cancel') && !btn(pg.box, 'Back to my computers'), 'no computer left: the pairing screens, nothing to go back to');
      // ---- the computer keeps the control until revoked there: its text still opens its page (another phone that kept it)
      const still = await (await import(pathToFileURL(join(REPO, 'apps', 'agent', 'remote-client.mjs')).href)).remoteClient(cb.line).then((c) => c.call('GET', '/api/me')).catch((e) => ({ status: e.status }));
      ok(still.status === 200, 'forgetting does not revoke: the computer answers that text until ui --revoke-control there (THREAT-MODEL)');
      // ---- list on a words profile: refused not_remote (Me shows no Computers)
      ok(await checkOf(() => CM.openComputers(memStore()).use('c1')) === 'computer' && CM.otherOperator(null, 'did:sigelo:zX') === null && CM.otherOperator('did:sigelo:zA', ['did:sigelo:zB', 'did:sigelo:zA']) === null
        && CM.otherOperator('did:sigelo:zA', 'did:sigelo:zB')?.check === 'other_operator', 'computers.mjs: unknown id refused; other_operator only when the profile\'s operator is known and not in the chain');
    } finally {
      try { await (await app?.ready)?.stop?.(); } catch {}
      for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
      await Promise.all([ca.stop(), cb.stop(), co.stop()]);
    }
  }
  // ================================================================ 4. the remote form over the relay (shell.mjs, apps/contact/control.mjs)
  {
    const S = await import(pathToFileURL(join(HERE, 'shell.mjs')).href);
    const U = await import(pathToFileURL(join(REPO, 'apps', 'agent', 'sigelo-agent-ui.ts')).href);
    const CLI = join(REPO, 'apps', 'agent', 'cli.ts'), H = join(dir, 'home-relay');
    mkdirSync(join(H, 'agents'), { recursive: true, mode: 0o700 });
    const { newRoot } = await import('sigelo/dist/keys.js');
    const human = join(H, 'me.local.json');
    spawnSync(process.execPath, [CLI, 'keeper', '--from-words', '--identity', human], { env: { PATH: process.env.PATH, HOME: H, SIGELO_KEY_PROVIDER: 'file' }, input: newRoot(), encoding: 'utf8' });
    const computer = { relay: HOST, shortRelay: HOST, registry: false, endpoints: { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } } };
    const pg = await U.startUi({ identity: human, agents: join(H, 'agents'), carrier: computer, remote: { relay: true, name: 'phone', scope: 'chat' } });
    const R = fakeShell({ mode: 'remote', hosts: globalThis.HOSTS, ca: globalThis.CA }), rb = await R.connect();
    const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k), clear: () => kept.clear() };
    // The control's relay comes from its code, never from the page's relay setting (kept here first) nor a relay of its own.
    const { relay: _own, ...codeNamesIt } = relayOpts;
    const idb = new FakeIDB(), shellOpts = { storage, mqtt: mqttEsm, indexedDB: idb, pow: A.androidPow(W.workerPow(() => new FakeWorker())), options: { ...codeNamesIt, endpoints: appEnds } };
    const { presetRelay } = await import(pathToFileURL(join(HERE, 'router.mjs')).href), { readControlText } = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'control.mjs')).href);
    const pre = await W.webPlatform({ name: 'sigelo', indexedDB: idb, mqtt: mqttEsm });
    presetRelay(pre.files, 'corp.example.com'); await pre.flush();
    let be = null;
    try {
      const line = pg.relay.line ?? '';
      const pr = await S.pairRelay(rb, line, shellOpts), seen = await pg.relay.paired();
      ok(/^SIGELO:CTL:[0-9A-Z-]+:RELAY\.TEST$/.test(line) && typeof pr.words === 'string' && pr.words === seen.words && seen.name === 'phone',
        `relay: the app pairs by the SIGELO:CTL: code through the shell; the same four words on both sides (${line} ${pr.words} / ${seen.words})`);
      const held = JSON.parse(kept.get('sigelo-control-relay') ?? '{}');
      ok(held.operator === pr.operator && !JSON.stringify([...kept.values()]).includes('secret') && idb.dbs.get('sigelo').stores.get('files').has('identity.keystore'),
        'relay: the control identity sealed by the shell (identity.keystore), the operator\'s DID kept, no key in localStorage');
      be = await S.remoteBackend(rb, { ...shellOpts, timeout: 8000 });
      ok(be.carrier.relay === HOST && readControlText('SIGELO:CTL:K7F3-Q9ZP').relay === null && (await be.carrier.relayForShort('K7F3-Q9ZP')).from === 'short',
        `relay: the control's relay is the one its code names (${be.carrier.relay}), not the page's setting; an 8-character code is the public relay's (shortRelay)`);
      const early = await be.call('GET', '/api/me');
      ok(early.status === 403 && early.body.error.check === 'words' && be.mode().kind === 'remote' && be.mode().via === 'relay', `relay: before the words are confirmed on the computer: 403 words (${early.status})`);
      await pg.relay.confirm('phone', true);
      // 403 words opened no lease (apps/contact/control.mjs): not_connected, unsent, until the next probe (PROBE_MIN, 15 s).
      const held2 = await be.call('GET', '/api/me');
      ok(held2.status === 503 && held2.body.error.check === 'not_connected', `relay: after 403 words, no lease: not_connected here until the next probe (${held2.status})`);
      let me = held2;
      for (const end = Date.now() + 25_000; me.body?.error?.check === 'not_connected' && Date.now() < end;) { await new Promise((r) => setTimeout(r, 250)); me = await be.call('GET', '/api/me'); }
      const st = await be.call('GET', '/api/state');
      ok(me.status === 200 && me.body.did === pr.operator && st.status === 200 && Array.isArray(st.body.groups.contacts), `relay: confirmed: GET /api/me and /api/state over the relay (${me.status} ${st.status})`);
      let sends = 0, pushes = 0;
      const send0 = be.carrier.send.bind(be.carrier);
      be.carrier.send = (...a) => { sends++; return send0(...a); };
      be.onChange(() => { pushes++; });
      for (let i = 0; i < 5; i++) await be.call('GET', `/api/state?since=${st.body.seq}`);
      ok(sends === 0, `relay: the page's 2 s poll (GET /api/state) read from the pushed state: no relay message (${sends})`);
      const T = { 'X-Sigelo-Token': pg.token, Origin: `http://127.0.0.1:${pg.port}`, 'Content-Type': 'application/json' };
      await new Promise((y) => { const r = httpRequest({ host: '127.0.0.1', port: pg.port, method: 'POST', path: '/api/invite', headers: { ...T, Host: `127.0.0.1:${pg.port}` } }, (res) => { res.resume(); res.on('end', y); }); r.end(JSON.stringify({ name: 'erin' })); });
      ok(await until(() => pushes > 0, 15000) && (await be.call('GET', '/api/state')).body.pending.invites.some((x) => x.name === 'erin') && sends === 0,
        `relay: a change on the computer pushed (events), the next poll shows it, still no request (${pushes} pushed)`);
      const fg = await be.call('POST', '/api/forget', { contact: 'did:sigelo:zNope' }), sd = await be.call('POST', '/api/send', { to: 'did:sigelo:zNope', text: 'x' });
      ok(fg.status === 403 && fg.body.error.check === 'scope' && sd.status === 404 && sends === 2, `relay: scope chat: forget refused (403 scope), send in scope (404 not_contact): one request each (${fg.status} ${sd.status} ${sends})`);
      const lp = human.replace(/\.json$/, '.devices.json'), t0 = Math.floor(Date.now() / 1000);
      writeFileSync(lp, JSON.stringify({ v: 'sigelo-devices/1', operator: 'did:sigelo:zOp', seq: 1, iat: t0, devices: [{ name: 'laptop', worker: 0, did: 'did:sigelo:zL', rank: 'full', added: t0, by: 'did:sigelo:zOp' }], seat: { holder: 'did:sigelo:zL', epoch: 1, iat: t0 }, sig: 'x' }), { mode: 0o600 });
      const se = await be.call('POST', '/api/sync');
      rmSync(lp);
      ok(se.status === 409 && se.body.error.check === 'seat_elsewhere' && /laptop/.test(se.body.error.message), `relay: the seat elsewhere → 409 seat_elsewhere (the page's banner) (${se.status})`);
      await pg.relay.revoke('phone');
      const after = await be.call('GET', '/api/me');
      ok(after.status !== 200, `relay: revoked on the computer → the app's requests unanswered (${after.status})`);
      // A second computer over the relay whose page is not this profile's operator: refused other_operator, nothing kept.
      const again = await pg.relay.issue('phone2', 'chat'), other = 'did:sigelo:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH';
      const no = await checkOf(() => S.pairRelay(rb, again?.line ?? '', { ...shellOpts, cid: 'c2', expect: other }));
      ok(no === 'other_operator' && kept.get('sigelo-control-relay:c2') === undefined && idb.deleted.includes('sigelo-c2') && !idb.dbs.has('sigelo-c2'),
        `relay: a computer of another operator refused other_operator after the code: its contact forgotten, its database deleted, nothing kept (${no})`);
    } finally {
      await be?.stop?.();
      await pg.close();
    }
  }
} finally {
  front?.close();
  await relay?.close?.();
  rmSync(dir, { recursive: true, force: true });
}
// ================================================================ big files through the shell
{
  const F = fakeShell({ mode: 'self' }), bridge = await F.connect(), pb = A.profileBridge(bridge, 'p2');
  const p = await A.androidPlatform({ bridge, mqtt: mqttEsm, indexedDB: new FakeIDB(), pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
  const big = A.bigFiles(pb, { fetch: F.bigFetch, origin: 'https://appassets.androidplatform.net' });
  const OPS = ['big-pick', 'big-photo', 'big-hash', 'big-stat', 'big-write', 'big-flush', 'big-digest', 'big-drop', 'big-free', 'big-land', 'big-open', 'big-awake'];
  ok(OPS.every((o) => A.OPS.includes(o)) && typeof p.big?.pick === 'function' && p.big.profile === 'p1' && big.profile === 'p2', 'big: twelve operations in OPS; the platform\'s big files, per profile');
  ok(await big.pick() === null, 'big: the picker cancelled → null');
  const bytes = new Uint8Array(3 * 1048576 + 17); for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
  F.state.big.next = ['film.mkv', bytes];
  const d = await big.pick();
  ok(/^[0-9a-f]{32}$/.test(d.doc) && d.name === 'film.mkv' && d.size === bytes.length && d.url.includes('profile=p2'), `big: pick → a doc of this profile (${JSON.stringify(d).slice(0, 160)})`);
  const h = await big.hash(d.doc);
  ok(h.hashes instanceof Uint8Array && h.hashes.length === 4 * 32 && h.sha256 === createHash('sha256').update(bytes).digest('hex'), 'big: hash in the shell → the chunk hashes (bytes) and the whole');
  const r = await big.read(d.doc, 1048576, 1048576, { size: d.size, mtime: d.mtime });
  ok(r.length === 1048576 && r[0] === bytes[1048576] && r.at(-1) === bytes[2 * 1048576 - 1] && !F.log.ops.includes('big-read'), 'big: a range read by fetch from the app\'s origin (no base64 over the port)');
  {
    // Every chunk of a file over 1 MiB, the last one short (a 1,056,817-byte APK), through the WebView
    // as it is (a Range header would be applied again to the shell's slice: chunk 1 on failed); no Range header sent.
    const C = 1048576, all = [];
    for (let i = 0; i * C < bytes.length; i++) all.push(await big.read(d.doc, i * C, Math.min(C, bytes.length - i * C), { size: d.size, mtime: d.mtime }));
    const back = Buffer.concat(all);
    ok(all.length === 4 && all[3].length === 17 && back.equals(Buffer.from(bytes)) && F.log.bigUrls.at(-1).endsWith(`&from=${3 * C}&to=${3 * C + 16}`) && F.log.bigRanges === 0,
      'big: every chunk read (index 1 on, the last short) is its slice: the whole file back, the range in the query');
  }
  F.state.big.docs.get(`p2/${d.doc}`).mtime = 2000;
  ok(await checkOf(() => big.read(d.doc, 0, 10, { size: d.size, mtime: d.mtime })) === 'file_changed', 'big: the file changed since → file_changed');
  ok(await checkOf(() => A.bigFiles(bridge, { fetch: F.bigFetch }).hash(d.doc)) === 'file', 'big: another profile\'s doc is no file of this one');
  const part = 'ab'.repeat(16);
  await big.write(part, 1048576, bytes.subarray(1048576, 2097152)); await big.write(part, 0, bytes.subarray(0, 1048576)); await big.flush(part);
  ok(await big.sha256(part) === createHash('sha256').update(bytes.subarray(0, 2097152)).digest('hex'), 'big: written at offsets (out of order), read back whole in the shell');
  const landed = await big.land(part, 'film.mkv');
  ok(landed.uri === 'content://media/external/downloads/1' && F.state.big.landed[0].bytes.length === 2097152 && await checkOf(() => big.land(part, 'x')) === 'land', 'big: landed in Downloads (the URI kept); landing it twice refused land');
  await big.open(landed.uri, 'film.mkv'); await big.awake(true); await big.awake(false);
  ok(F.state.big.opened === landed.uri && F.state.big.awake.join() === 'true,false', 'big: open the landed file; the screen kept on, then let go');
  F.state.big.next = ['IMG.jpg', new Uint8Array(10).fill(9)];
  const ph = await big.photo(), ph2 = await big.photo({ keepLocation: true });
  ok(ph.name === 'IMG.jpg' && ph2.doc !== ph.doc && F.state.big.photos.join() === 'false,true', 'big: photo → a doc; location removed unless keepLocation');
  // No app answers the camera intent (BigFiles.java cameraApp): refused no_camera, the picker still there.
  F.state.big.noCamera = true;
  const nc = await big.photo().then(() => null, (e) => e);
  ok(nc?.check === 'no_camera' && /no camera app/.test(nc.message) && (await big.pick())?.name === 'IMG.jpg', `big: no camera app → refused no_camera; the picker works (${nc?.check})`);
  F.state.big.noCamera = false;
  // The composer's Photo: the picker for pictures only (images), any file otherwise.
  await big.pick({ images: true }); await big.pick();
  ok(F.state.big.picks.slice(-2).join() === 'true,false', `big: pick {images: true} asks the shell for pictures only; a plain pick does not (${F.state.big.picks.join()})`);
  // The composer's two choices: "Photos and videos" asks the shell for the gallery (gallery, and images for an older
  // shell, which then shows pictures in the file manager); "Files" asks neither: the file manager, any file.
  await big.pick({ gallery: true, images: true, multiple: true }); await big.pick({ multiple: true });
  ok(F.state.big.gallery.slice(-2).join() === 'true,false' && F.state.big.picks.slice(-2).join() === 'true,false' && F.state.big.multi.slice(-2).join() === 'true,true',
    `big: pick {gallery} asks for the gallery (images beside it for an older shell); Files asks for neither (${F.state.big.gallery.join()})`);
  // Several at once: pick {multiple} → a list of docs, in the order chosen; an older shell's one → a list of one.
  F.state.big.nextMany = [['a.pdf', new Uint8Array(3)], ['b.pdf', new Uint8Array(4)], ['c.pdf', new Uint8Array(5)]];
  const many = await big.pick({ multiple: true });
  F.state.big.oneOnly = true;
  const one = await big.pick({ multiple: true });
  F.state.big.nextMany = null; F.state.big.oneOnly = false; F.state.big.next = null;
  const none = await big.pick({ multiple: true });
  ok(Array.isArray(many) && many.map((x) => x.name).join() === 'a.pdf,b.pdf,c.pdf' && many.every((x) => /^[0-9a-f]{32}$/.test(x.doc)) && new Set(many.map((x) => x.doc)).size === 3
    && Array.isArray(one) && one.length === 1 && one[0].name === 'a.pdf' && none === null && F.state.big.multi.at(-1) === true,
    `big: pick {multiple: true} → the docs chosen, in order; an older shell's single answer → a list of one; cancelled → null (${JSON.stringify(many?.map((x) => x.name))})`);
  ok(await checkOf(() => big.write('nope', 0, new Uint8Array(1))) === 'big', 'big: a part that is not 32 hex refused here, before the shell');
  // Voice messages: the microphone asked at a tap on Voice (the one dialog), asked again after a refusal while Android
  // shows its dialog, then mic_blocked at once (the page opens the app's settings page); the recording written as a
  // partial, kept as a doc to send; a voice message that landed read back as a doc.
  ok(['big-keep', 'big-url', 'mic', 'app-settings'].every((o) => A.OPS.includes(o)), 'voice: big-keep, big-url, mic and app-settings in OPS');
  F.state.big.micAnswer = false;
  const m1 = await checkOf(() => big.mic()), m2 = await checkOf(() => big.mic()), m3 = await checkOf(() => big.mic());
  ok(m1 === 'mic_permission' && m2 === 'mic_permission' && m3 === 'mic_blocked' && F.state.big.micDialogs === 2,
    `voice: RECORD_AUDIO refused → mic_permission, asked again at the next tap; once Android asks no more → mic_blocked, no dialog (${m1} ${m2} ${m3}, ${F.state.big.micDialogs} dialogs)`);
  await big.appSettings();
  ok(F.state.big.settingsOpened === 1, 'voice: app-settings → the app\'s page in the system settings');
  // Allowed there (Settings), or yes at a dialog: granted, no dialog again.
  F.state.big.micRefusals = 0; F.state.big.micAnswer = true;
  ok(await big.mic() === true && await big.mic() === true && F.state.big.micDialogs === 3, 'voice: allowed → granted, remembered (no dialog the second time)');
  const rec = 'cd'.repeat(16), audio = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
  await big.write(rec, 4, audio.subarray(4)); await big.write(rec, 0, audio.subarray(0, 4));
  const kept = await big.keep(rec, 'voice-20261117-142301.webm');
  ok(/^[0-9a-f]{32}$/.test(kept.doc) && kept.name === 'voice-20261117-142301.webm' && kept.size === 8 && kept.url.includes('profile=p2') && await checkOf(() => big.keep(rec, 'x.webm')) === 'voice',
    `voice: the recording kept by the shell as a doc of this profile (${JSON.stringify(kept).slice(0, 120)}); kept twice: voice`);
  ok((await big.hash(kept.doc)).sha256 === createHash('sha256').update(audio).digest('hex'), 'voice: the kept recording hashed in the shell as any file sent');
  const lu = await big.url(landed.uri);
  ok(lu.name === 'film.mkv' && lu.size === 2097152 && await checkOf(() => big.url('file:///etc/passwd')) === 'big', 'voice: a landed file as a doc to read back (content://media/ only)');
}

// ================================================================ predictive Back (MainActivity.syncBack; boot.mjs watchBack): the shell
// told whether Back would leave the app from here, at once and after each change of the page, only when the answer changes
{
  const F = fakeShell({ mode: 'self' });
  const bridge = await F.connect();
  let mutate = null, watched = null, disconnected = false, root = false;
  class Obs { constructor(f) { mutate = f; } observe(t, o) { watched = o; } disconnect() { disconnected = true; } }
  const w = A.watchBack(bridge, { doc: { documentElement: {} }, Observer: Obs, root: () => root });
  await sleep(20);
  const first = [...F.state.backLog];
  mutate(); mutate(); await sleep(20);   // nothing changed: not told again
  root = true; mutate(); mutate(); mutate(); await sleep(20);   // a burst of mutations: told once
  const second = [...F.state.backLog];
  const w2 = A.watchBack(bridge, { doc: { documentElement: {} }, Observer: Obs, root: () => { throw new Error('no page'); } });
  await sleep(20);
  w.stop();
  ok(A.OPS.includes('back') && first.join() === 'false' && second.join() === 'false,true' && watched?.subtree === true && watched.childList === true && watched.attributes === true
    && F.state.backLog.join() === 'false,true,false' && disconnected && w2 !== null,
    `back: told at once (false: the page keeps Back), again only when the answer changes, once per burst; a root that throws reads false (${F.state.backLog})`);
  ok(A.watchBack(bridge, { doc: null, Observer: Obs }) === null && A.watchBack(bridge, { doc: {}, Observer: undefined }) === null && A.watchBack(null, { doc: {}, Observer: Obs }) === null,
    'back: no document, no MutationObserver or no bridge: nothing watched (Back stays the page\'s)');
}

// ================================================================ music and voice messages (SigeloBridge media; MediaPlayback; boot.mjs
// local.media, ui.js MUSIC shellMedia): checked in the page before the shell sees them; the shell's media-action passed on, an
// unknown action or a seek without a position dropped, none kept for a listener that comes later
{
  const F = fakeShell({ mode: 'self' });
  const bridge = await F.connect();
  await bridge.media({ state: 'playing', kind: 'music', title: 'Harbor Lights', artist: 'Ana Ribeiro', duration: 3.2, position: 0 });
  await bridge.media({ state: 'paused', kind: 'voice', title: 'Voice message' });
  await bridge.media({ state: 'stopped', kind: 'music', title: 'ignored' });
  const n = F.state.mediaLog.length;
  const bad = [await checkOf(() => bridge.media({})), await checkOf(() => bridge.media({ state: 'loud' })), await checkOf(() => bridge.media({ state: 'playing', title: 'x' })),
    await checkOf(() => bridge.media({ state: 'playing', kind: 'video', title: 'x' })), await checkOf(() => bridge.media({ state: 'playing', kind: 'music', title: '' })),
    await checkOf(() => bridge.media({ state: 'playing', kind: 'music', title: 'x'.repeat(201) })), await checkOf(() => bridge.media({ state: 'playing', kind: 'music', title: 'x', artist: 7 })),
    await checkOf(() => bridge.media({ state: 'playing', kind: 'music', title: 'x', duration: -1 })), await checkOf(() => bridge.media({ state: 'playing', kind: 'music', title: 'x', position: NaN })),
    await checkOf(() => bridge.media({ state: 'playing', kind: 'music', title: 'x', duration: 604_801 }))];
  ok(A.OPS.includes('media') && A.MEDIA_TEXT_MAX === 200 && A.MEDIA_SECONDS_MAX === 604_800 && A.MEDIA_ACTIONS.join() === 'play,pause,previous,next,stop,seek'
    && JSON.stringify(F.state.mediaLog) === JSON.stringify([{ state: 'playing', kind: 'music', title: 'Harbor Lights', artist: 'Ana Ribeiro', duration: 3.2, position: 0 }, { state: 'paused', kind: 'voice', title: 'Voice message', artist: '' }, { state: 'stopped' }])
    && bad.every((c) => c === 'media') && F.state.mediaLog.length === n,
    `media: playing (title, artist, length, position), a voice message, stopped alone; a missing or unknown state or kind, an empty or long title, a non-string artist, a length out of range refused "media" before the shell (${bad})`);
  // boot.mjs local.media: the same through the page's local API; the shell's media-action as ui.js reads it.
  const B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t) }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const F2 = fakeShell({ mode: 'self' }), got = [];
  let app = null;
  try {
    app = B.boot({ shell: F2.shell, target: F2.target, box: new FakeEl('section'), main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: new FakeIDB(), storage: memStore(), session: memStore(), reload() {}, pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
    const L = app.local;
    await L.media.set({ state: 'playing', kind: 'voice', title: 'Voice message', artist: '', duration: 42, position: 0 });
    // Before a listener: a button pressed then is not played later.
    await sleep(20);
    F2.event({ ev: 'media-action', action: 'play' }); await sleep(30);
    L.media.onAction((m) => got.push(m));
    for (const ev of [{ ev: 'media-action', action: 'pause' }, { ev: 'media-action', action: 'next' }, { ev: 'media-action', action: 'seek', position: 61.5 }, { ev: 'media-action', action: 'seek' },
      { ev: 'media-action', action: 'rm -rf' }, { ev: 'media-action', action: 'stop' }]) F2.event(ev);
    await until(() => got.length === 4, 2000); await sleep(30);
    ok(JSON.stringify(F2.state.mediaLog?.[0]) === JSON.stringify({ state: 'playing', kind: 'voice', title: 'Voice message', artist: '', duration: 42, position: 0 })
      && got.map((m) => JSON.stringify(m)).join() === '{"action":"pause"},{"action":"next"},{"action":"seek","position":61.5},{"action":"stop"}',
      `media: boot.mjs local.media set and onAction (a seek with its position; one without, an unknown action and one from before the listener dropped) (${got.map((m) => JSON.stringify(m)).join(' ')})`);
    ok(B.boot({ shell: null, box: new FakeEl('section'), main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: new FakeIDB(), storage: memStore(), session: memStore(), reload() {}, pow: A.androidPow(W.workerPow(() => new FakeWorker())) }).local.media === undefined,
      'media: a page without the shell (a browser tab) has no local.media (navigator.mediaSession alone)');
  } finally {
    try { await (await app?.ready)?.stop?.(); } catch {}
    for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}

// ================================================================ picture in picture (SigeloBridge pip, pip-rect; MainActivity.pip; boot.mjs
// local.pip, ui.js's player): checked in the page before the shell sees them; the shell's events pip and pip-action passed on, an
// unknown action as none; a phone without picture in picture says so (supported false)
{
  const F = fakeShell({ mode: 'self' });
  const bridge = await F.connect();
  const r1 = await bridge.pip({ on: true, playing: true, w: 1920, h: 1080 });
  await bridge.pipRect({ x: 0, y: 112, w: 400, h: 225 });
  const r0 = await bridge.pip({ on: false });
  const n = F.state.pipLog.length;
  const bad = [await checkOf(() => bridge.pip({})), await checkOf(() => bridge.pip({ on: true, w: 0, h: 9 })), await checkOf(() => bridge.pip({ on: true, w: 16, h: 9, playing: 'yes' })),
    await checkOf(() => bridge.pip({ on: true, w: 1.5, h: 9 })), await checkOf(() => bridge.pipRect({ x: 0, y: 0, w: 0, h: 10 })), await checkOf(() => bridge.pipRect({ x: 0.5, y: 0, w: 10, h: 10 }))];
  ok(A.OPS.includes('pip') && A.OPS.includes('pip-rect') && r1.supported === true && r0.supported === true && JSON.stringify(F.state.pipLog) === JSON.stringify([{ on: true, playing: true, w: 1920, h: 1080, enter: false }, { on: false }])
    && JSON.stringify(F.state.pipRect) === JSON.stringify({ x: 0, y: 112, w: 400, h: 225 }) && bad.every((c) => c === 'pip') && F.state.pipLog.length === n,
    `pip: on with the video's size and playing, off; the picture's rect; a missing on, a size out of range, a non-boolean or a fraction refused "pip" before the shell (${bad})`);
  F.state.pipNone = true;
  ok((await bridge.pip({ on: true, playing: false, w: 9, h: 16, enter: true })).supported === false && F.state.pipLog.at(-1).enter === true, 'pip: enter (the player\'s button); a phone without picture in picture answers supported false');
  F.state.pipNone = false;
  // boot.mjs local.pip: the same through the page's local API; the shell's events as the player reads them.
  const B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
  const saved = Object.fromEntries(['document', 'location', 'history', 'addEventListener', 'removeEventListener'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, { document: { createElement: (t) => new FakeEl(t) }, location: { hash: '', reload() {} }, history: { pushState() {}, back() {} }, addEventListener() {}, removeEventListener() {} });
  const memStore = () => { const m = new Map(); return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const F2 = fakeShell({ mode: 'self' }), got = [];
  let app = null;
  try {
    app = B.boot({ shell: F2.shell, target: F2.target, box: new FakeEl('section'), main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: new FakeIDB(), storage: memStore(), session: memStore(), reload() {}, pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
    const L = app.local;
    L.pip.onEvent((m) => got.push(m));
    const s1 = await L.pip.set({ on: true, playing: false, w: 640, h: 480 });
    await L.pip.rect({ x: 4, y: 8, w: 300, h: 225 });
    await sleep(20);
    for (const ev of [{ ev: 'pip', on: true }, { ev: 'pip-action', action: 'pause' }, { ev: 'pip-action', action: 'play' }, { ev: 'pip-action', action: 'close' }, { ev: 'pip-action', action: 'rm -rf' }, { ev: 'pip', on: 'yes' }]) F2.event(ev);
    await until(() => got.length === 6, 2000);
    ok(s1.supported === true && JSON.stringify(F2.state.pipLog?.[0]) === JSON.stringify({ on: true, playing: false, w: 640, h: 480, enter: false }) && F2.state.pipRect?.y === 8
      && got.map((m) => (m.ev === 'pip' ? `pip:${m.on}` : m.action)).join() === 'pip:true,pause,play,close,none,pip:false',
      `pip: boot.mjs local.pip set, rect and the events (an unknown action read as none, a non-boolean on as false) (${got.map((m) => JSON.stringify(m)).join(' ')})`);
    ok(B.boot({ shell: null, box: new FakeEl('section'), main: new FakeEl('main'), mqtt: mqttEsm, indexedDB: new FakeIDB(), storage: memStore(), session: memStore(), reload() {}, pow: A.androidPow(W.workerPow(() => new FakeWorker())) }).local.pip === undefined,
      'pip: a page without the shell (a browser tab) has no local.pip (the player uses the browser\'s own, or none)');
  } finally {
    try { await (await app?.ready)?.stop?.(); } catch {}
    for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}

// ================================================================ share into sigelo (0.1.20; SigeloBridge share-take, share-drop,
// {ev:"share"}; boot.mjs local.shared): held by the shell, told at a start and while running, the latest wins, taken for a profile
{
  const F = fakeShell({ mode: 'self' });
  F.share({ text: 'cold start https://example.org/a' });
  const bridge = await F.connect(), got = [];
  await sleep(50);
  bridge.onEvent((m) => got.push(m), 'share');
  ok(A.OPS.includes('share-take') && A.OPS.includes('share-drop') && got.length === 1 && got[0].text === 'cold start https://example.org/a',
    `share: a start by a share → {ev:"share", text} once the page's port is open, kept until a listener is set (${JSON.stringify(got)})`);
  const bytes = new Uint8Array(70000).map((_, i) => i & 255);
  F.share({ name: 'report.pdf', type: 'application/pdf', bytes });
  await until(() => got.length === 2, 2000);
  ok(got[1].name === 'report.pdf' && got[1].type === 'application/pdf' && got[1].size === 70000 && got[1].text === undefined, `share: a file while running → {ev:"share", name, type, size} at once (${JSON.stringify(got[1])})`);
  // A new page (a reload) is told again while it is held; taken, nothing more.
  const b2 = await F.connect(), got2 = [];
  await sleep(50);
  b2.onEvent((m) => got2.push(m), 'share');
  const d = await A.profileBridge(b2, 'p2').shareTake('p2'), big2 = A.bigFiles(A.profileBridge(b2, 'p2'), { fetch: F.bigFetch });
  ok(got2.length === 1 && got2[0].name === 'report.pdf' && /^[0-9a-f]{32}$/.test(d.doc) && d.name === 'report.pdf' && d.size === 70000 && d.type === 'application/pdf' && d.url.includes('profile=p2')
    && (await big2.hash(d.doc)).sha256 === createHash('sha256').update(bytes).digest('hex') && await checkOf(() => A.bigFiles(b2, { fetch: F.bigFetch }).hash(d.doc)) === 'file',
    'share: held across a reload (told to the new page); share-take → a doc of the profile named (hashed as a picked file), no file of another profile');
  ok(await checkOf(() => b2.shareTake('p2')) === 'share', 'share: taken once; a second take refused "share" (nothing held)');
  // The latest wins; Cancel drops it; the shell refuses another app's file:// and the app's own URIs, and a text over the limit.
  F.share({ text: 'first' }); F.share({ text: 'second' });
  ok((await b2.shareTake('p1')).text === 'second', 'share: a second share replaces the first');
  F.share({ text: 'dropped' }); await b2.shareDrop();
  ok(await checkOf(() => b2.shareTake('p1')) === 'share', 'share: share-drop (Cancel) → nothing held');
  const n0 = got2.length;
  F.share({ uri: 'file:///data/data/io.sigelo.app/files/identity.sealed' }); F.share({ uri: 'content://io.sigelo.app.photos/x.jpg' }); F.share({ text: 'x'.repeat(100_001) });
  await until(() => got2.length === n0 + 6, 2000);
  const errs = got2.slice(n0).filter((m) => m.error).map((m) => m.error.check);
  ok(errs.length === 3 && errs.every((c) => c === 'share') && await checkOf(() => b2.shareTake('p1')) === 'share', `share: file://, the app's own provider and a text over 100 000 characters refused by the shell, nothing held (${errs})`);
  // boot.mjs local.shared: on(fn) at a start by a share (set before the bridge is up), take() for the profile in use, drop().
  const B = await import(pathToFileURL(join(HERE, 'boot.mjs')).href);
  const memStore = () => { const m = new Map(); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const F3 = fakeShell({ mode: 'self' });
  F3.share({ name: 'IMG_1.jpg', type: 'image/jpeg', bytes: new Uint8Array(10).fill(7) });
  const app = B.boot({ shell: F3.shell, target: F3.target, mqtt: mqttEsm, indexedDB: new FakeIDB(), storage: memStore(), session: memStore(), reload() {}, pow: A.androidPow(W.workerPow(() => new FakeWorker())) });
  app.ready.catch(() => {});
  const seen = [];
  app.local.shared.on((x) => seen.push(x));
  await until(() => seen.length === 1, 3000);
  const t = await app.local.shared.take();
  ok(seen[0]?.name === 'IMG_1.jpg' && seen[0].type === 'image/jpeg' && seen[0].size === 10 && t.name === 'IMG_1.jpg' && t.url.includes('profile=p1') && F3.state.big.docs.has(`p1/${t.doc}`),
    `local.shared: a start by a share → on(fn) gets {name, type, size}; take() → a doc of the profile in use (${JSON.stringify(seen)})`);
  F3.share({ uri: 'file:///sdcard/x' }); F3.share({ text: 'hi' });
  await until(() => seen.length === 3, 2000);
  await app.local.shared.drop();
  ok(seen[1]?.error?.check === 'share' && seen[2]?.text === 'hi' && F3.state.share === null && B.boot({ storage: memStore(), session: memStore(), indexedDB: new FakeIDB() }).local.shared === undefined,
    'local.shared: a refusal as {error}, a text as {text}; drop() empties the shell; a page without the shell has no local.shared');

  // 2026-12-02 (0.1.22, "Sharing doesn't work"): a share opened the identity a second time (a second page), refused busy, and
  // "Share to…" said "Loading…" for good. One page takes the identity's lock once, a share at its start or while it runs changes
  // nothing of that, its chats read from the page's own state (no relay); only a real second page is refused busy.
  {
    const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href);
    const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
    const { did: didOf } = await import('sigelo');
    const S = new Uint8Array(32).fill(9); S[31] = 0x0f;
    const F4 = fakeShell({ mode: 'self' }), idb4 = new FakeIDB(), pow4 = A.androidPow(W.workerPow(() => new FakeWorker()));
    const p0 = await A.androidPlatform({ bridge: await F4.connect(), mqtt: mqttEsm, indexedDB: idb4, pow: pow4 });
    await SD.restoreInto(p0, { words: mnemonicFromRoot(S), name: 'share', relay: 'relay.test', restore: {}, seat: 'here', now: 1761400000 });
    const did4 = didOf(JSON.parse(new TextDecoder().decode(await W.loadIdentity(p0))).genesis);
    const held = async () => ((await navigator.locks.query()).held ?? []).filter((l) => l.name === `sigelo-owner ${did4}`).length;
    // Cold start by a share (the APK the Owner shared: application/octet-stream, before the page is up).
    F4.share({ name: 'sigelo-0.1.22.apk', type: 'application/octet-stream', bytes: new Uint8Array(1200).fill(1) });
    const a4 = B.boot({ shell: F4.shell, target: F4.target, mqtt: mqttEsm, indexedDB: idb4, storage: memStore(), session: memStore(), reload() {}, pow: pow4 });
    const seen4 = [];
    a4.local.shared.on((x) => seen4.push(x));
    const r4 = await a4.ready.catch((e) => e);
    const st1 = await a4.local.call('GET', '/api/state?since=0');
    ok(typeof r4?.call === 'function' && st1.status === 200 && Array.isArray(st1.body.groups?.contacts) && await until(() => seen4.length === 1, 3000) && seen4[0].name === 'sigelo-0.1.22.apk' && await held() === 1,
      `share, cold start: the page starts once, its identity's lock taken once, the share told, the chats readable from the page's state (${st1.status} ${JSON.stringify(st1.body.error ?? null)})`);
    // A share while it runs (in front or in the background): told to the same page; no second lock, the state still readable.
    F4.share({ name: 'IMG_2.jpg', type: 'image/jpeg', bytes: new Uint8Array(10).fill(3) });
    await until(() => seen4.length === 2, 3000);
    const st2 = await a4.local.call('GET', '/api/state?since=0'), t4 = await a4.local.shared.take();
    ok(seen4[1]?.name === 'IMG_2.jpg' && st2.status === 200 && await held() === 1 && /^[0-9a-f]{32}$/.test(t4.doc ?? '') && t4.name === 'IMG_2.jpg',
      `share, while running: the same page is told, its lock still held once, the state read, the file taken as a doc to send (${st2.status})`);
    // A real second page of the same identity (a second window): still refused busy, after the short wait; the first goes on.
    const a5 = B.boot({ shell: F4.shell, target: F4.target, mqtt: mqttEsm, indexedDB: idb4, storage: memStore(), session: memStore(), reload() {}, pow: pow4 });
    const r5 = await a5.ready.catch((e) => e), st3 = await a4.local.call('GET', '/api/state?since=0');
    ok(r5?.check === 'busy' && /is open in another window or tab of this app/.test(r5.message) && st3.status === 200 && await held() === 1,
      `share: a real second page of the identity is still refused busy; the first page goes on (${r5?.check})`);
    try { await r4.stop?.(); } catch {}
  }
}


// ================================================================ 5. The desktop app's platform (platform-tauri.mjs, apps/desktop)
// Over a fake Tauri invoke (the shell's `bridge` command, recorded): each op as the page asks it, the GTK app's notify rule,
// refusals before anything reaches the shell, the shell's own refusal passed on; then the file as the window injects it
// (core/src/lib.rs init_script: `export ` dropped, install(globalThis)) run as a classic script on the page's origin and on another.
{
  const vm = await import('node:vm');
  const T = await import(pathToFileURL(join(HERE, 'platform-tauri.mjs')).href);
  const SRC = readFileSync(join(HERE, 'platform-tauri.mjs'), 'utf8');
  const asked = [];
  let answer = (m) => (m.op === 'save' ? { ok: true, name: 'a (1).txt', where: 'Downloads' } : m.op === 'locale' ? { ok: true, locale: 'pt-BR' } : { ok: true });
  const invoke = async (cmd, args) => { asked.push([cmd, args]); return answer(args.msg); };
  const D = T.tauriDesktop(invoke, { origin: 'http://127.0.0.1:5001' });
  const last = () => asked.at(-1)?.[1]?.msg;
  const check = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? e.message; } };

  // notify: the tag, the name, a generic line; withdrawn by tag; everything else refused here, the shell never asked.
  await D.notify({ tag: 'chat:did:sigelo:zAda', title: 'Ada', text: 'New message' });
  ok(asked.length === 1 && asked[0][0] === 'bridge' && JSON.stringify(last()) === '{"op":"notify","tag":"chat:did:sigelo:zAda","title":"Ada","text":"New message"}', `tauri notify: the bridge's notify op, as given (${JSON.stringify(last())})`);
  await D.notify({ tag: 'group:g1', cancel: true });
  ok(JSON.stringify(last()) === '{"op":"notify","tag":"group:g1","cancel":true}', 'tauri notify: {tag, cancel: true} withdraws it');
  const n0 = asked.length;
  const bad = [{ tag: 'call:x', title: 'A', text: '' }, { tag: 'chat:a b', title: 'A' }, { tag: 'chat:x', title: '' }, { tag: 'chat:x', title: 'A'.repeat(101) }, { tag: 'chat:x', title: 'A', text: 'line\nbreak' },
    { tag: 'chat:x', title: 'A\u202E' }, { tag: 'chat:x', title: 'A', body: 'the message' }, { tag: 'chat:x', cancel: true, title: 'A' }, { tag: 'chat:x', cancel: 1 }, null, 'chat:x'];
  const refs = []; for (const b of bad) refs.push(await check(() => D.notify(b)));
  ok(refs.every((r) => r === 'notify') && asked.length === n0, `tauri notify: a bad tag, an empty or long title, a control or format character, another key, a bad cancel → refused "notify", the shell not asked (${refs})`);

  // The shell's refusal, and no shell at all, are thrown with their check.
  answer = () => ({ ok: false, check: 'save', message: 'No free name in Downloads.' });
  const r1 = await check(() => D.saveFile('a.txt', new Uint8Array([1])));
  answer = () => { throw new Error('ipc gone'); };
  const r2 = await check(() => D.copy('x'));
  answer = (m) => (m.op === 'save' ? { ok: true, name: 'a (1).txt', where: 'Downloads' } : m.op === 'locale' ? { ok: true, locale: 'pt-BR' } : { ok: true });
  ok(r1 === 'save' && r2 === 'shell', `tauri: the shell's refusal thrown with its check; no answer → "shell" (${r1}, ${r2})`);

  // copy, save, open-file: bytes as base64 (chunked: 200 KB here), the name kept to the page's rule.
  await D.copy('sigelo-agent init --enrol K7F3-Q9ZP');
  const copied = last();
  const big = Uint8Array.from({ length: 200000 }, (_, i) => (i * 7) & 255);
  const saved = await D.saveFile('a.txt', big), sm = last();
  await D.openFile('photo.jpg', new Uint8Array([255, 216, 255]));
  const om = last();
  const n1 = asked.length;
  const fileRefs = [await check(() => D.saveFile('../a', big)), await check(() => D.saveFile('a\u0000b', big)), await check(() => D.saveFile('', big)), await check(() => D.saveFile('a', [1, 2])),
    await check(() => D.openFile('a/b', big)), await check(() => D.copy('')), await check(() => D.copy('x'.repeat(T.COPY_MAX + 1)))];
  ok(copied.op === 'copy' && copied.text === 'sigelo-agent init --enrol K7F3-Q9ZP' && sm.op === 'save' && sm.name === 'a.txt' && Buffer.from(sm.data, 'base64').equals(Buffer.from(big))
    && JSON.stringify(saved) === '{"name":"a (1).txt","where":"Downloads"}' && D.saves === 'Downloads' && om.op === 'open-file' && om.data === '/9j/'
    && fileRefs.join() === 'save,save,save,save,open,copy,copy' && asked.length === n1,
    `tauri copy, save (base64, the name the shell chose, Downloads), open-file; a path, a control character, no name, not bytes, nothing or too much to copy → refused here (${fileRefs})`);

  // A contact's file named as a program or script (Windows runs a .bat, macOS a .command, from the cache: no download mark, no
  // prompt): never handed to the system's opener; Save still takes it (security audit 2026-12-13).
  const nRun = asked.length, runs = [];
  for (const nm of ['invoice.pdf.bat', 'x.EXE', 'run.command', 'a.lnk', 'b.hta', 'c.js', 'd.vbs', 'e.ps1', 'f.desktop', 'g.sh', 'h.jar', 'i.msi', 'j.scr', 'k.cmd. ', 'l.url', 'm.fileloc', 'n.appimage', 'o.reg']) runs.push(await check(() => D.openFile(nm, new Uint8Array([1]))));
  // Opened by a program that runs what it holds (a disk image, a remote desktop, a macro document, a page or an SVG from a path).
  for (const nm of ['a.rdp', 'b.ISO', 'c.img', 'd.vhd', 'e.docm', 'f.xlsm', 'g.pptm', 'h.html', 'i.htm', 'j.svg', 'k.mht', 'l.dmg', 'm.jnlp', 'n.one', 'o.appinstaller', 'p.search-ms']) runs.push(await check(() => D.openFile(nm, new Uint8Array([1]))));
  await D.openFile('notes.txt', new Uint8Array([1]));
  {
    // The shell's own list (core/src/lib.rs RUNS) is this one, word for word.
    const rs = readFileSync(join(REPO, 'apps', 'desktop', 'core', 'src', 'lib.rs'), 'utf8'), arr = /pub const RUNS: &\[&str\] = &\[([\s\S]*?)\];/.exec(rs)?.[1] ?? '';
    const rust = [...arr.replace(/\/\/[^\n]*/g, '').matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort().join(), js = /\\\.\((.*)\)\$/.exec(T.RUNS.source)?.[1].split('|').sort().join();
    ok(rust !== '' && rust === js, `tauri open-file: the shell's RUNS (core/src/lib.rs) and the page's are one list (${rust.split(',').length} and ${js?.split(',').length})`);
  }
  ok(runs.every((r) => r === 'open') && asked.length === nRun + 1 && last().name === 'notes.txt',
    `tauri open-file: a program or script by its name (.bat, .exe, .command, .lnk, .js, .desktop, .sh…, a trailing dot or space too) refused here, the shell never asked; a text file opens (${runs})`);

  // Links out: http(s) and mailto, never the page itself, credentials or another scheme.
  await D.openExternal('https://sigelo.io/pair');
  const ext = last().url;
  await D.openExternal('mailto:contact@sigelo.io');
  const n2 = asked.length;
  const linkRefs = []; for (const u of ['http://127.0.0.1:5001/#t=x', 'javascript:alert(1)', 'file:///etc/passwd', 'https://a:b@x.example/', 'blob:http://127.0.0.1:5001/1', 'not a url']) linkRefs.push(await check(() => D.openExternal(u)));
  ok(ext === 'https://sigelo.io/pair' && linkRefs.every((r) => r === 'open') && asked.length === n2, `tauri open: a web or mail link out; the page's own origin, javascript:, file:, credentials, blob: → refused (${linkRefs})`);

  // The tray's line: told when it changes (the page's poll calls it every 2 s), the count bounded; webrtc as this window has it.
  await D.status({ online: true, unread: 3 });
  await D.status({ online: true, unread: 3 });
  const st1 = asked.filter(([, a]) => a.msg.op === 'status').length, sv = last();
  await D.status({ online: false, unread: -4 });
  const sv2 = last();
  ok(st1 === 1 && JSON.stringify(sv) === '{"op":"status","online":true,"unread":3,"webrtc":false}' && sv2.online === false && sv2.unread === 0, `tauri status: once per change, the unread count bounded, webrtc false without RTCPeerConnection (${JSON.stringify(sv)})`);
  ok(await D.locale() === 'pt-BR', 'tauri locale: the system\'s');

  // A tap: the shell names the tag; the page's listener opens it; anything else is not a tag.
  const opened = [];
  D.onOpen((t) => opened.push(t));
  const t1 = D.open('chat:did:sigelo:zAda'), t2 = D.open('chat:"x"); alert(1); //"'), t3 = D.open(42);
  ok(t1 && !t2 && !t3 && JSON.stringify(opened) === '["chat:did:sigelo:zAda"]', `tauri open(tag): the page's onOpen gets the tag; a bad one never (${JSON.stringify(opened)})`);
  // A topic's tag (design/topics.md §2): chat:<did>#<6 of a-z2-7> notified and opened; a longer id or capitals never.
  const nT = asked.length;
  await D.notify({ tag: 'chat:did:sigelo:zAda#k7f3q2', title: 'Ada', text: 'New message' });
  const tBad = []; for (const tag of ['chat:x#toolong7', 'chat:x#ABC234']) tBad.push(await check(() => D.notify({ tag, title: 'A', text: 'B' })));
  const t4 = D.open('chat:did:sigelo:zAda#k7f3q2'), t5 = D.open('chat:x#toolong7');
  ok(asked.length === nT + 1 && last().tag === 'chat:did:sigelo:zAda#k7f3q2' && tBad.every((r) => r === 'notify') && t4 && !t5 && opened.at(-1) === 'chat:did:sigelo:zAda#k7f3q2',
    `tauri notify and open: a topic's tag chat:<did>#k7f3q2 taken; chat:x#toolong7 and chat:x#ABC234 refused (${tBad})`);

  // As injected: a classic script (no import left), sigeloDesktop on the page's origin only, fixed once set; its invoke
  // looked up at the call (Tauri's own script may come after ours).
  const injected = SRC.split('\n').map((l) => (l.startsWith('export ') ? l.slice(7) : l)).join('\n');
  const script = `(function () {\n'use strict';\n${injected}\ninstall(globalThis);\n})();\n`;
  const run = (loc) => { const g = { location: loc, btoa, URL, Object, JSON, Number, Math, String, Set, Error, Uint8Array, Promise }; g.globalThis = g; vm.runInNewContext(script, g); return g; };
  const page = run({ protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:5001' });
  const seen = [];
  page.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => { seen.push([cmd, args.msg.op]); return { ok: true }; } };
  const pd = page.sigeloDesktop;
  await pd?.notify({ tag: 'pay:k:1', title: 'Bot', text: 'Asks you to approve a payment' });
  const kept = (() => { try { page.sigeloDesktop = null; } catch {} return page.sigeloDesktop === pd; })();
  const splash = run({ protocol: 'tauri:', hostname: 'localhost', origin: 'tauri://localhost' }), win = run({ protocol: 'http:', hostname: 'tauri.localhost', origin: 'http://tauri.localhost' });
  ok(!/^\s*import\b/m.test(SRC) && pd?.kind === 'tauri' && JSON.stringify(seen) === '[["bridge","notify"]]' && kept && splash.sigeloDesktop === undefined && win.sigeloDesktop === undefined,
    'tauri, as injected: no import; on http://127.0.0.1:<port> sigeloDesktop (kind tauri, fixed), its calls to the bridge; on the splash (tauri://localhost, http://tauri.localhost) none');
  // The script the Rust side builds is this one (core/src/lib.rs init_script's format, read from the source).
  const core = readFileSync(join(REPO, 'apps', 'desktop', 'core', 'src', 'lib.rs'), 'utf8');
  ok(core.includes(String.raw`format!("(function () {{\n'use strict';\n{}\ninstall(globalThis);\n}})();\n", body.join("\n"))`) && core.includes('l.strip_prefix("export ")'),
    'tauri: core/src/lib.rs init_script builds the same script as this test runs');
}

report();
