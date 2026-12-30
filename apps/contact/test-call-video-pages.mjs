// SPDX-License-Identifier: AGPL-3.0-only
// Video on a call, end to end in a real browser (call.mjs "video", design/calls.md "Video"): two pages (two frames of one
// headless Firefox, each its own Phone over the browser's own RTCPeerConnection and getUserMedia, a fake camera and
// microphone), two hosts' Lines here wired as the relay carries them (the routes over HTTP, as a page reaches its host).
// The call answered, then: the caller's preview (its camera shown, nothing sent), Switch camera there, Share; a frame
// decoded and painted on the callee's page (not only the preview here: the fault this file was made for); the callee's
// camera and a frame at the caller's; Switch camera while sharing (replaceTrack on the same sender, no new offer, the far
// end still decoding, the preview following); the camera off and on; the screen away (nothing sent, still received) and
// back; a weak reading pausing the sender (no frame reaches the far end) and the resume; the call's audio connection the
// same object all along, its audio flowing. No Firefox here: SKIP (exit 0).
//   node apps/contact/test-call-video-pages.mjs   → ALL PASS (n)
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Line, callRoutes } from './call.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIREFOX = ['firefox-esr', 'firefox', 'firefox-developer-edition'].find((b) => { try { execFileSync('sh', ['-c', `command -v ${b}`], { stdio: 'ignore' }); return true; } catch { return false; } });
if (!FIREFOX || process.env.SIGELO_NO_BROWSER) { console.log('SKIP no Firefox here (the real-browser video checks need one)'); process.exit(0); }

let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 800)})`); };

// ================================================================ the two hosts
const DIDS = { alice: 'did:sigelo:zAlice', bob: 'did:sigelo:zBob' };
const world = {};
function host(name) {
  const H = { name, did: DIDS[name], sent: [] };
  const contacts = Object.fromEntries(Object.entries(DIDS).filter(([n]) => n !== name).map(([n, d]) => [d, { did: d, name: n, online: true, tier: 'friend', presence: 'allow', relay: 'relay.test' }]));
  H.line = new Line({
    send: async (to, content) => { H.sent.push(content); const x = JSON.parse(JSON.stringify(content)); setTimeout(() => world[to]?.line.receive({ from: H.did, content: x }), 5); return { status: 'sent' }; },
    contact: (d) => contacts[d] ?? null, allowed: () => true, shares: (c) => c.presence === 'allow', me: () => H.did, line: () => {}, o: { ringS: 30, expS: 60, pageMs: 3000, keepMs: 2000 },
  });
  H.routes = callRoutes({ line: H.line, contactOf: (d) => contacts[d] ?? (() => { throw Object.assign(new Error('not a contact'), { check: 'not_contact', status: 404 }); })(),
    callable: () => true, stun: () => [], allow: () => {}, allowOf: () => true });
  world[H.did] = H;
  return H;
}
const A = host('alice'), B = host('bob');

// ================================================================ the pages
const PAGE = `<!doctype html><meta charset=utf-8><body>
<video id=theirs autoplay playsinline muted></video><video id=mine autoplay playsinline muted></video><audio id=out autoplay></audio>
<script type=module>
import * as C from './call.mjs';
const who = new URLSearchParams(location.search).get('who');
const api = async (method, path, body) => {
  const r = await fetch('/api/' + who + path, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined && method !== 'GET' && { body: JSON.stringify(body) }) });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.message), { check: j.check, status: r.status });
  return j;
};
const theirs = document.getElementById('theirs'), mine = document.getElementById('mine'), out = document.getElementById('out');
const T = { frames: 0, vids: [], previews: [], cams: [] };
const count = () => { T.frames++; theirs.requestVideoFrameCallback?.(count); };
theirs.requestVideoFrameCallback?.(count);
const phone = new C.Phone({ api, RTC: RTCPeerConnection, media: () => navigator.mediaDevices.getUserMedia({ audio: C.AUDIO }),
  onState: () => {}, onStream: (s) => { out.srcObject = s; void out.play?.().catch(() => {}); }, o: { statsMs: 400, pollMs: 100, gatherMs: 400, lateMs: 1500, videoWaitMs: 8000 } });
phone.useVideo({
  camera: async (f) => { T.cams.push(f); return navigator.mediaDevices.getUserMedia({ video: { ...C.VIDEO, facingMode: f }, audio: false }); },
  onVideo: (s) => { T.vids.push(s ? s.getVideoTracks().length : null); theirs.srcObject = s ?? null; if (s) void theirs.play().catch(() => {}); },
  onPreview: (s) => { T.previews.push(s ? s.getVideoTracks()[0]?.id : null); mine.srcObject = s ?? null; if (s) void mine.play().catch(() => {}); },
});
setInterval(() => void phone.tick(), 150);
window.T = T; window.phone = phone; window.theirs = theirs; window.mine = mine;
window.inbound = async (pc, kind) => { let n = 0; if (!pc) return 0; const r = await pc.getStats(); r.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === kind) n += kind === 'video' ? (x.framesDecoded ?? 0) : (x.packetsReceived ?? 0); }); return n; };
parent.postMessage({ ready: who }, '*');
</script>`;

const DRIVE = `<!doctype html><meta charset=utf-8><body>
<iframe id=a src="/page.html?who=alice" allow="camera;microphone;autoplay"></iframe><iframe id=b src="/page.html?who=bob" allow="camera;microphone;autoplay"></iframe>
<script type=module>
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15000) => { const t = Date.now() + ms; while (Date.now() < t) { try { if (await f()) return true; } catch {} await sleep(50); } return false; };
const say = (x) => fetch('/say', { method: 'POST', body: JSON.stringify(x) });
const ok = (cond, what, more) => say({ ok: Boolean(cond), what, more: more === undefined ? undefined : String(more) });
const ready = new Set();
addEventListener('message', (e) => { if (e.data?.ready) ready.add(e.data.ready); });
try {
  await until(() => ready.size === 2, 30000);
  const a = document.getElementById('a').contentWindow, b = document.getElementById('b').contentWindow;
  const pa = a.phone, pb = b.phone, st = (w) => w.phone.view().call?.state;
  await pa.place(${JSON.stringify(DIDS.bob)});
  await until(() => st(b) === 'incoming');
  await pb.accept();
  ok(await until(() => st(a) === 'active' && st(b) === 'active' && pa.ever && pb.ever, 30000), 'the call answered and connected on both pages (real RTCPeerConnections)', [st(a), st(b)]);
  const audioA = pa.pc, audioB = pb.pc, audioSdp = audioA?.localDescription?.sdp;
  ok(await until(async () => (await a.inbound(audioA, 'audio')) > 20 && (await b.inbound(audioB, 'audio')) > 20), 'audio flows both ways before any video');
  // 1. The caller's preview first: its camera here, nothing sent; Share: a frame decoded on the callee's page.
  await pa.preview();
  ok(pa.view().video.mine === 'preview' && a.T.previews.at(-1) && await until(() => a.mine.videoWidth > 0), 'the caller\\'s preview: its own camera shown full', JSON.stringify(pa.view().video));
  await pa.flip();
  ok(pa.view().video.mine === 'preview' && pa.view().video.facing === 'environment' && a.T.cams.join() === 'user,environment' && await until(() => a.mine.videoWidth > 0), 'Switch camera in the preview: the other camera shown', a.T.cams);
  await sleep(500);
  ok(!pa.v.pc && (await (await fetch('/sent?who=alice&typ=vstate')).json()) === 0 && (await (await fetch('/sent?who=alice&typ=voffer')).json()) === 0 && pb.view().video.theirs === 'off', 'the preview: no connection, no message, nothing at the far end');
  await pa.flip();
  await pa.video(true);
  ok(pa.view().video.mine === 'on' && a.T.cams.length === 3, 'Share: the preview\\'s camera itself sent, not opened again', a.T.cams);
  ok(await until(() => pa.v?.pc && ['connected', 'completed'].includes(pa.v.pc.iceConnectionState) && ['connected', 'completed'].includes(pb.v?.pc?.iceConnectionState), 20000), 'the video connection connected on both pages',
    [pa.v?.pc?.iceConnectionState, pb.v?.pc?.iceConnectionState, JSON.stringify(pa.view().video), JSON.stringify(pb.view().video)]);
  ok(await until(async () => (await b.inbound(pb.v?.pc, 'video')) > 5, 20000), 'the callee DECODES the caller\\'s video (framesDecoded > 5)', await b.inbound(pb.v?.pc, 'video'));
  ok(await until(() => b.theirs.srcObject && b.theirs.videoWidth > 0 && b.T.frames > 3, 20000), 'the callee\\'s page SHOWS it: its <video> has the far end\\'s stream, a picture size, frames painted',
    JSON.stringify({ src: Boolean(b.theirs.srcObject), w: b.theirs.videoWidth, frames: b.T.frames, vids: b.T.vids }));
  ok(pb.view().video.theirs === 'on', 'the callee\\'s state: theirs on');
  const ep = pa.v.tr.sender.getParameters().encodings?.[0] ?? {};
  ok(ep.maxBitrate === 300000 && ep.maxFramerate === 15 && ep.active !== false, 'the browser took the video sender\\'s cap (300 kbit/s, 15 fps)', JSON.stringify(ep));
  // 2. The callee's camera too: a frame at the caller's, no new offer.
  const offers = async () => (await fetch('/sent?who=alice&typ=voffer')).json();
  const o1 = await offers();
  await pb.video(true);
  ok(await until(async () => (await a.inbound(pa.v?.pc, 'video')) > 5 && a.theirs.videoWidth > 0 && a.T.frames > 3, 20000), 'the caller DECODES and SHOWS the callee\\'s video',
    JSON.stringify({ dec: await a.inbound(pa.v?.pc, 'video'), w: a.theirs.videoWidth, frames: a.T.frames, vids: a.T.vids }));
  ok((await offers()) === o1, 'the callee\\'s camera: on the same video connection, no new offer');
  // 3. Switch camera (the caller): the same sender, its track replaced, no new offer; the far end keeps decoding.
  const pcV = pa.v.pc, snd = pa.v.tr.sender, t0 = snd.track?.id, dec0 = await b.inbound(pb.v.pc, 'video'), pv0 = a.T.previews.at(-1);
  await pa.flip();
  ok(pa.v.pc === pcV && pa.v.tr.sender === snd && snd.track && snd.track.id !== t0 && snd.track.readyState === 'live', 'Switch camera: the same connection and sender, a new live track on it (replaceTrack)', [t0, snd.track?.id]);
  ok(pa.view().video.facing === 'environment' && a.T.cams.at(-1) === 'environment' && a.T.previews.at(-1) !== pv0 && a.T.previews.at(-1) === snd.track.id, 'the preview follows the switched camera', JSON.stringify([a.T.cams, a.T.previews]));
  ok(await until(async () => (await b.inbound(pb.v.pc, 'video')) > dec0 + 10, 20000) && (await offers()) === o1, 'after the switch the callee still decodes frames; no new offer');
  await pa.flip();
  ok(pa.view().video.facing === 'user' && pa.v.tr.sender === snd, 'switched back: front again, the same sender');
  // 4. The camera off and on: the far end stops, then decodes again.
  await pa.video(false);
  ok(await until(() => pb.view().video.theirs === 'off'), 'the caller\\'s camera off: the callee says theirs off');
  await pa.video(true);
  const dec1 = await b.inbound(pb.v.pc, 'video');
  ok(await until(async () => pb.view().video.theirs === 'on' && (await b.inbound(pb.v.pc, 'video')) > dec1 + 10, 20000), 'on again: the callee decodes again');
  // 5. The screen away: nothing sent (the far end pauses), still received; back: sending again.
  await pa.videoAway(true);
  ok(await until(() => pb.view().video.theirsPaused === true) && pa.v.stream === null, 'away: this side\\'s camera stopped, the far end told paused');
  const decA = await a.inbound(pa.v.pc, 'video');
  ok(await until(async () => (await a.inbound(pa.v.pc, 'video')) > decA + 10), 'away: still receiving the far end\\'s video');
  await pa.videoAway(false);
  const dec2 = await b.inbound(pb.v.pc, 'video');
  ok(await until(async () => !pb.view().video.theirsPaused && (await b.inbound(pb.v.pc, 'video')) > dec2 + 10, 20000), 'back: the callee decodes the caller again');
  // 6. The call's own reading says weak (it is reconnecting): the caller stops sending at once; clean again: it resumes.
  pa.reconnecting = true;
  ok(await until(() => pa.view().video.paused === 'weak' && pa.v.tr.sender.getParameters().encodings[0].active === false && pb.view().video.theirsPaused === true, 5000), 'weak: video paused (the sender inactive), the far end told');
  await sleep(600);
  const dw = await b.inbound(pb.v.pc, 'video');
  await sleep(1200);
  ok((await b.inbound(pb.v.pc, 'video')) - dw <= 3, 'paused: no more frames reach the far end', [(await b.inbound(pb.v.pc, 'video')), dw]);
  pa.reconnecting = false;
  ok(await until(async () => pa.view().video.paused === null && !pb.view().video.theirsPaused && (await b.inbound(pb.v.pc, 'video')) > dw + 10, 20000), 'clean reads again: resumed, the far end decodes again');
  // 7. The audio connection: the same object and SDP all along, audio still flowing.
  const au = await b.inbound(audioB, 'audio');
  ok(pa.pc === audioA && pb.pc === audioB && audioA.localDescription.sdp === audioSdp && await until(async () => (await b.inbound(audioB, 'audio')) > au + 20), 'the audio connection untouched by video and still carrying audio');
  await pa.hangup();
  ok(await until(() => st(b) === 'ended' && pb.v == null && pa.v == null), 'Hang up: video gone on both pages');
} catch (e) { await ok(false, 'the drive threw', e?.stack ?? e); }
await say({ done: true });
</script>`;

// ================================================================ the server
const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, type, body) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
  const body = await new Promise((r) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => r(s)); });
  try {
    if (u.pathname === '/call.mjs') return send(200, 'text/javascript', readFileSync(join(HERE, 'call.mjs')));
    if (u.pathname === '/page.html') return send(200, 'text/html', PAGE);
    if (u.pathname === '/') return send(200, 'text/html', DRIVE);
    if (u.pathname === '/sent') return send(200, 'application/json', JSON.stringify(world[DIDS[u.searchParams.get('who')]].sent.filter((x) => x.typ === u.searchParams.get('typ')).length));
    if (u.pathname === '/say') { const x = JSON.parse(body); if (x.done) finish(); else ok(x.ok, x.what, x.more); return send(200, 'application/json', '{}'); }
    const m = /^\/api\/(alice|bob)(\/.*)$/.exec(u.pathname);
    if (m) {
      const H = m[1] === 'alice' ? A : B, f = H.routes[`${req.method} ${m[2]}`];
      if (!f) return send(404, 'application/json', JSON.stringify({ check: 'route', message: 'no route' }));
      try { return send(200, 'application/json', JSON.stringify(await f(body ? JSON.parse(body) : {}, u.searchParams))); }
      catch (e) { return send(e.status ?? 400, 'application/json', JSON.stringify({ check: e.check ?? 'error', message: String(e.message) })); }
    }
    send(404, 'text/plain', 'no');
  } catch (e) { send(500, 'text/plain', String(e)); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const prof = mkdtempSync(join(tmpdir(), 'ff-video-'));
writeFileSync(join(prof, 'user.js'), [
  ['media.navigator.streams.fake', true], ['media.navigator.permission.disabled', true], ['media.peerconnection.ice.loopback', true],
  ['media.peerconnection.ice.obfuscate_host_addresses', false], ['media.autoplay.default', 0], ['media.autoplay.blocking_policy', 0],
  ['browser.shell.checkDefaultBrowser', false], ['datareporting.policy.dataSubmissionEnabled', false], ['toolkit.telemetry.enabled', false],
  ['browser.startup.homepage_override.mstone', 'ignore'], ['app.update.enabled', false], ['media.setsinkid.enabled', true],
].map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
const ff = spawn(FIREFOX, ['--headless', '--no-remote', '--profile', prof, `http://127.0.0.1:${port}/`], { stdio: 'ignore', env: { ...process.env, MOZ_HEADLESS: '1' } });
let over = false;
function finish() {
  if (over) return;
  over = true;
  try { ff.kill('SIGKILL'); } catch {}
  server.close(); A.line.close?.(); B.line.close?.();
  try { rmSync(prof, { recursive: true, force: true }); } catch {}
  if (count === 0) fails.push('no check reached this side (the pages did not run)');
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
  console.log(`ALL PASS (${count})`);
  process.exit(0);
}
setTimeout(() => { fails.push(`the run did not finish in 400 s (${count} checks so far)`); finish(); }, 400000).unref();
