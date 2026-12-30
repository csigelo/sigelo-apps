// SPDX-License-Identifier: AGPL-3.0-only
// Video on a call (call.mjs "video", design/calls.md "Video"): the four video messages and their checks; then two hosts'
// Lines wired as the relay carries them, each page's Phone over the fake RTCPeerConnection with transceivers
// (test-fake-rtc.mjs withVideo): an audio-only call that never touches video (its messages, SDPs, connections, sender
// parameters and routes as the recorded baseline, and as the pre-video call.mjs where git has it); the caller's camera on
// and off, the callee's, the callee first; the call's own connection untouched meanwhile; a weak link pausing video and
// leaving audio, resuming once clean; relay only for video too; the screen away (stops the camera and sending, keeps
// receiving); the camera refused (the call stays audio); an older app (no video: said, audio on); a network change
// (the call reconnects first, then a fresh video connection); the end (everything closed); the preview before sharing
// (nothing sent), Switch camera (one camera open at a time, the same sender), the screen away while the camera opens.
// The far end's track arrives with no stream (a bare transceiver, as browsers give it): shown all the same.
//   node apps/contact/test-call-video.mjs   → ALL PASS (n)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as CM from './call.mjs';
import { fakeNet, withVideo } from './test-fake-rtc.mjs';

const { Line, Phone, callRoutes, checkSignal, checkVideoSignal, checkVideoSdp, readDeviceCall, deviceCall, padded, vpadded, stunOf, TYPS, VIDEO_TYPS, VPAD, VIDEO_BPS, VIDEO_RELAY_BPS, VIDEO_NONE, MAX_BPS } = CM;
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await sleep(10); } return false; };
setTimeout(() => { console.log(`FAIL the run did not finish in 300 s (${count} checks so far)`); for (const f of fails) console.log('FAIL ' + f); process.exit(1); }, 300000).unref();
const HERE = dirname(fileURLToPath(import.meta.url));
const mlines = (sdp) => (String(sdp ?? '').match(/^m=\S+/gm) ?? []).join();

// ================================================================ the messages
const vnet = withVideo(fakeNet());
const AUDIO_SDP = (await new vnet.RTC({}).createOffer()).sdp;
const vpc = new vnet.RTC({}); vpc.addTransceiver('video', { direction: 'sendrecv' });
const VSDP = (await vpc.createOffer()).sdp;
const ID = 'cd'.repeat(16);
ok(TYPS.join() === 'ring,ringing,answer,cands,restart,end' && VIDEO_TYPS.join() === 'voffer,vanswer,vcands,vstate', 'the six call typs unchanged; four video typs beside them');
ok(checkVideoSdp(VSDP) === VSDP && checkOf(() => checkVideoSdp(AUDIO_SDP)) === 'sdp_media' && checkOf(() => CM.checkSdp(VSDP)) === 'sdp_media',
  'a video SDP: one video stream; an audio SDP refused there, a video SDP refused as a call\'s (the call\'s check unchanged)');
const vfp = /^a=fingerprint:.*$/m.exec(VSDP)[0];
ok(checkOf(() => checkVideoSdp(VSDP.replace(vfp, vfp + '\r\n' + vfp))) === 'sdp_fingerprint' && checkOf(() => checkVideoSdp(VSDP + AUDIO_SDP.slice(AUDIO_SDP.indexOf('m=audio')))) !== 'accepted',
  'a video SDP with two fingerprints, or audio beside it: refused');
const vo = vpadded({ typ: 'voffer', id: ID, seq: 1, sdp: VSDP });
ok(JSON.stringify(vo).length === VPAD && JSON.stringify(vpadded({ typ: 'vanswer', id: ID, seq: 1, sdp: VSDP })).length === VPAD && checkOf(() => checkSignal(vo)) === 'accepted',
  `voffer and vanswer padded to ${VPAD} characters of JSON, accepted by checkSignal`);
ok(checkOf(() => checkSignal({ typ: 'vstate', id: ID, seq: 3, cam: 'paused' })) === 'accepted' && checkOf(() => checkSignal({ typ: 'vcands', id: ID, seq: 1, cands: ['candidate:1 1 udp 1 192.0.2.1 5000 typ host'] })) === 'accepted',
  'vstate and vcands accepted');
for (const [x, why] of [
  [{ ...vo, extra: 1 }, 'an extra member'], [{ typ: 'vstate', id: ID, seq: 1, cam: 'maybe' }, 'a camera neither on, off nor paused'], [{ typ: 'vstate', id: ID, seq: 0, cam: 'on' }, 'seq 0'],
  [{ typ: 'vstate', id: ID, seq: 1.5, cam: 'on' }, 'a float seq'], [{ typ: 'vstate', id: ID, cam: 'on' }, 'no seq'], [{ typ: 'vstate', id: ID, seq: 1, cam: 'on', pad: '' }, 'padding on a vstate'],
  [{ ...vo, sdp: AUDIO_SDP }, 'an audio SDP in a voffer'], [{ ...vo, pad: 'xx' }, 'padding not dots'], [{ typ: 'vcands', id: ID, seq: 1, cands: [] }, 'no candidate'],
]) ok(checkOf(() => checkSignal(x)) !== 'accepted' && checkOf(() => checkVideoSignal(x)) !== 'accepted', `video: refused ${why}`);
ok(readDeviceCall(deviceCall('did:sigelo:zBob', { typ: 'vstate', id: ID, seq: 1, cam: 'on' }))?.msg.typ === 'vstate', 'multi-device: a video message passes through the seat as any call message (sigelo-device/1 unchanged)');

// ================================================================ two hosts and their pages
const DIDS = { alice: 'did:sigelo:zAlice', bob: 'did:sigelo:zBob' };
const FAST = { ringS: 2, expS: 4, pageMs: 600, keepMs: 800 };
const PFAST = { gatherMs: 30, lateMs: 200, iceMs: 3000, disconnectedMs: 300, retryMs: 500, lostMs: 4000, statsMs: 60, pollMs: 20, videoWaitMs: 700 };
const T = { urls: ['turn:relay.test:3478?transport=udp'], username: '1900000000:abcdefghijklmnop', credential: 'c', exp: 1900000000 };
/** A host with its Line, routes, the page's Phone; lib: a call.mjs (this one, or the pre-video one for the baseline). */
function host(name, net, world, { lib = CM, turn, policy, camera, video = true, drop = null } = {}) {
  const H = { name, did: DIDS[name], lines: [], sent: [], posted: [], world, vids: [], previews: [], cams: 0 };
  H.contacts = Object.fromEntries(Object.entries(DIDS).filter(([n]) => n !== name).map(([n, d]) => [d, { did: d, name: n, online: true, tier: 'friend', presence: 'allow', relay: 'relay.test' }]));
  H.line = new lib.Line({
    send: async (to, content) => { H.sent.push(content); const x = JSON.parse(JSON.stringify(content)); if (!drop?.(x)) setTimeout(() => world[to]?.line.receive({ from: H.did, content: x }), 2); return { status: 'sent' }; },
    contact: (d) => H.contacts[d] ?? null, allowed: () => true, shares: (c) => c.presence === 'allow', me: () => H.did, line: (l) => H.lines.push(l), o: FAST,
  });
  const routes = lib.callRoutes({ line: H.line, contactOf: (d) => H.contacts[d] ?? (() => { throw Object.assign(new Error('not a contact'), { check: 'not_contact', status: 404 }); })(),
    callable: () => true, stun: (c) => stunOf('relay.test', c?.relay), ...(turn && { turn }), ...(policy && { policy }), allow: () => {}, allowOf: () => true });
  H.routes = routes;
  H.api = async (method, path, body) => {
    const u = new URL(path, 'http://x'), f = routes[`${method} ${u.pathname}`];
    H.posted.push({ method, path: u.pathname, ...(body?.typ && { typ: body.typ }) });
    if (!f) throw Object.assign(new Error('no route'), { check: 'route', status: 404 });
    return JSON.parse(JSON.stringify(await f(JSON.parse(JSON.stringify(body ?? {})), u.searchParams)));
  };
  H.phone = new lib.Phone({ api: H.api, RTC: net.RTC, media: net.media, onState: () => {}, onStream: (s) => { H.stream = s; }, o: PFAST });
  if (video && typeof H.phone.useVideo === 'function') {
    H.phone.useVideo({ camera: camera ?? (async (f) => { H.cams++; return net.camera(f); }), onVideo: (s) => H.vids.push(s), onPreview: (s) => H.previews.push(s) });
  }
  H.poll = setInterval(() => { void H.phone.tick(); }, 25);
  world[H.did] = H;
  return H;
}
const stop = (...hs) => { for (const h of hs) { clearInterval(h.poll); h.line.close(); } };
const state = (H) => H.line.view()?.state ?? null;
const rings = (H) => until(() => state(H) === 'incoming' && H.phone.call?.id === H.line.view()?.id && H.phone.call?.state === 'incoming');
const vv = (H) => H.phone.view().video;
const audioPc = (H) => H.phone.pc;
const vsender = (H) => H.phone.v?.tr?.sender ?? null;
const enc = (H) => vsender(H)?.p.encodings?.[0] ?? null;
const connected = (p) => ['connected', 'completed'].includes(p?.iceConnectionState);
const videoUp = (A, B) => connected(A.phone.v?.pc) && connected(B.phone.v?.pc);
/** A call A → B, accepted, active on both. */
async function talk(A, B) {
  await A.phone.place(B.did); await rings(B); await B.phone.accept();
  return until(() => state(A) === 'active' && state(B) === 'active' && A.phone.view().call?.state === 'active' && B.phone.view().call?.state === 'active' && A.phone.ever && B.phone.ever);
}
/** What an audio-only call leaves, for the baseline: the messages' typs (cands counted once), their padded sizes, the
 *  SDPs' media lines, the connections' configuration keys, the audio sender's parameters, the routes the pages used. */
async function audioOnly(lib) {
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world, { lib }), B = host('bob', net, world, { lib });
  await sleep(60);
  const up = await talk(A, B);
  await sleep(300);
  const pcs = [...net.pcs];
  const r = {
    up, made: net.made, transceivers: net.transceivers, pcs: pcs.length,
    typsA: [...new Set(A.sent.map((x) => x.typ))].sort().join(), typsB: [...new Set(B.sent.map((x) => x.typ))].sort().join(),
    padA: A.sent.filter((x) => x.pad !== undefined).map((x) => JSON.stringify(x).length).join(), padB: B.sent.filter((x) => x.pad !== undefined).map((x) => JSON.stringify(x).length).join(),
    media: pcs.map((p) => `${mlines(p.localDescription?.sdp)}|${mlines(p.remoteDescription?.sdp)}`).sort().join(' '),
    cfg: pcs.map((p) => Object.keys(p.cfg).sort().join('+')).sort().join(' '),
    senders: pcs.map((p) => JSON.stringify(p.senders.map((s) => ({ kind: s.track.kind, p: s.p })))).sort().join(' '),
    paths: [...new Set([...A.posted, ...B.posted].map((x) => `${x.method} ${x.path}`))].sort().join(),
    cams: A.cams + B.cams + net.cameras.length,
  };
  await A.phone.hangup();
  await until(() => state(B) === 'ended' && net.pcs.size === 0);
  r.closed = net.pcs.size;
  stop(A, B);
  return r;
}

// 1. An audio-only call never touches video: the baseline recorded here (the call as it was before video).
const BASE = {
  up: true, made: 2, transceivers: 0, pcs: 2, typsA: 'cands,ring', typsB: 'answer,cands,ringing', padA: '8192', padB: '8192',
  media: 'm=audio|m=audio m=audio|m=audio', cfg: 'bundlePolicy+certificates+iceServers+rtcpMuxPolicy bundlePolicy+certificates+iceServers+rtcpMuxPolicy',
  senders: '[{"kind":"audio","p":{"encodings":[{"maxBitrate":16000}]}}] [{"kind":"audio","p":{"encodings":[{"maxBitrate":16000}]}}]',
  paths: 'GET /api/calls,GET /api/calls/turn,POST /api/calls/accept,POST /api/calls/cands,POST /api/calls/connected,POST /api/calls/start', cams: 0, closed: 0,
};
{
  const now = await audioOnly(CM);
  for (const k of Object.keys(BASE)) ok(String(now[k]) === String(BASE[k]), `audio only, as the baseline: ${k} = ${BASE[k]}`, `${k}: ${now[k]}`);
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  ok(JSON.stringify(vv(A)) === JSON.stringify({ mine: 'off', theirs: 'off', theirsPaused: false, paused: null, facing: 'user', can: true, since: 0, error: null }) && A.phone.v === undefined,
    'the call state\'s video: mine off, theirs off; no video state made, no timer, no camera asked', JSON.stringify(vv(A)));
  await A.phone.hangup(); stop(A, B);
  // The same call on the call.mjs of before video (git, where the checkout has it): the same messages, SDPs, connections.
  let old = null, dir = null;
  try {
    const src = execFileSync('git', ['-C', HERE, 'show', '1d421c51:apps/contact/call.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    dir = mkdtempSync(join(tmpdir(), 'call-base-'));
    writeFileSync(join(dir, 'call.mjs'), src);
    old = await import(pathToFileURL(join(dir, 'call.mjs')).href);
  } catch { old = null; }
  if (old) {
    const was = await audioOnly(old);
    ok(JSON.stringify(was) === JSON.stringify(now), 'audio only: the same messages, padding, SDP media, configuration, sender parameters and routes as the call.mjs of before video (1d421c51)', `${JSON.stringify(was)}\n${JSON.stringify(now)}`);
  } else console.log('SKIP the differential against the pre-video call.mjs (no git history here)');
  if (dir) rmSync(dir, { recursive: true, force: true });
}

// 2. The caller's camera on, the callee's, either off; the call's own connection untouched all along.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B); await sleep(200);
  const pcA = audioPc(A), sdpA = pcA.localDescription.sdp, remA = pcA.remoteDescription.sdp, sndA = JSON.stringify(pcA.senders.map((s) => s.p)), attA = A.phone.attempt;
  const typs0 = A.sent.length, made0 = net.made;
  await A.phone.video(true);
  ok(A.cams === 1 && vv(A).mine === 'on' && A.previews.at(-1)?.getVideoTracks?.()[0]?.kind === 'video', 'Camera (caller): the camera asked at the tap, once; the preview shown; mine on');
  ok(await until(() => videoUp(A, B), 3000), 'a second connection, video only, connected on both sides', `${A.phone.v?.pc?.iceConnectionState} ${B.phone.v?.pc?.iceConnectionState}`);
  const voffer = A.sent.find((x) => x.typ === 'voffer'), vanswer = B.sent.find((x) => x.typ === 'vanswer');
  ok(voffer && JSON.stringify(voffer).length === VPAD && mlines(voffer.sdp) === 'm=video' && vanswer && JSON.stringify(vanswer).length === VPAD && mlines(vanswer.sdp) === 'm=video',
    'voffer from the caller, vanswer from the callee: padded, one video stream each');
  ok(net.made === made0 + 2 && net.transceivers === 1 && A.phone.v.pc.cfg.bundlePolicy === 'max-bundle' && A.phone.v.pc.cfg.certificates?.length === 1 && A.phone.v.pc !== pcA,
    'one transceiver, on a connection of its own with a fresh certificate (the call\'s connection is another)');
  ok(await until(() => vv(B).theirs === 'on' && vv(B).since > 0 && B.vids.at(-1)?.getVideoTracks?.()[0]?.kind === 'video'), 'the callee: theirs on (the screen says they turned the camera on), the far end\'s video given');
  const e = enc(A);
  ok(e?.active === true && e.maxBitrate === VIDEO_BPS && e.maxFramerate === 15 && e.priority === 'very-low' && e.networkPriority === 'very-low' && vsender(A).p.degradationPreference === 'maintain-framerate'
    && vsender(A).track?.kind === 'video' && vsender(A).track.contentHint === 'motion',
    'the video sender: 300 kbit/s, 15 fps, priority very-low, motion kept over resolution', JSON.stringify(vsender(A)?.p));
  ok(audioPc(A) === pcA && pcA.localDescription.sdp === sdpA && pcA.remoteDescription.sdp === remA && JSON.stringify(pcA.senders.map((s) => s.p)) === sndA && A.phone.attempt === attA
    && !A.sent.slice(typs0).some((x) => TYPS.includes(x.typ)) && !B.sent.some((x) => x.typ === 'restart') && mlines(pcA.localDescription.sdp) === 'm=audio',
    'the call\'s own connection untouched: the same connection, SDPs, sender parameters and attempt; no call message, no restart');
  // The callee's camera on: no new offer, its track on the same connection.
  const seq1 = A.phone.v.seq;
  await B.phone.video(true);
  ok(await until(() => vv(A).theirs === 'on' && vsender(B)?.track?.kind === 'video' && enc(B)?.active === true) && A.phone.v.seq === seq1 && A.sent.filter((x) => x.typ === 'voffer').length === 1,
    'Camera (callee) with the connection up: its track sent on it, no new offer; the caller sees theirs on');
  // Either side off at any time; audio on.
  await A.phone.video(false);
  ok(vv(A).mine === 'off' && A.previews.at(-1) === null && net.cameras[0].stopped && vsender(A).track === null && enc(A).active === false, 'Camera off (caller): the camera stopped, nothing sent, the preview gone');
  ok(await until(() => vv(B).theirs === 'off') && vv(B).mine === 'on' && state(A) === 'active' && state(B) === 'active' && audioPc(A).senders[0].track.enabled, 'the callee sees theirs off, its own still on; the call goes on');
  await A.phone.video(true);
  ok(await until(() => vv(B).theirs === 'on') && A.cams === 2 && A.sent.filter((x) => x.typ === 'voffer').length === 1, 'on again: the camera asked again, the same video connection');
  // The far end's video state seen out of order: an older vstate is ignored.
  const vid = B.line.view().id;
  B.line.receive({ from: DIDS.alice, content: { typ: 'vstate', id: vid, seq: 1, cam: 'off' } });
  await sleep(150);
  ok(vv(B).theirs === 'on', 'an older vstate (seq 1) after a newer one: ignored');
  // The end: both connections closed, the cameras stopped, the elements emptied.
  await A.phone.hangup();
  ok(await until(() => state(B) === 'ended' && net.pcs.size === 0 && B.phone.v == null && A.phone.v == null) && net.cameras.every((t) => t.stopped) && A.vids.at(-1) === null && B.vids.at(-1) === null && B.previews.at(-1) === null,
    'Hang up: the call and video connections closed on both sides, every camera stopped, the video elements emptied');
  ok(JSON.stringify(vv(A)) === JSON.stringify(vv(B)) && vv(A).mine === 'off' && vv(A).theirs === 'off', 'after the end: video off both sides');
  stop(A, B);
}

// 3. The callee first: its vstate on, the caller makes the offer (one side offers: no glare); the caller's camera stays off.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  await B.phone.video(true);
  ok(await until(() => videoUp(A, B) && vv(A).theirs === 'on'), 'the callee\'s Camera: its vstate on, the caller\'s offer, the video connection up');
  ok(!B.sent.some((x) => x.typ === 'voffer') && A.sent.filter((x) => x.typ === 'voffer').length === 1 && vv(A).mine === 'off' && A.cams === 0 && vsender(A)?.track === null,
    'only the caller offers; its camera stays off (receiving only, nothing asked)');
  // Both turn it on at once: still one offer.
  await B.phone.video(false); await until(() => vv(A).theirs === 'off');
  await Promise.all([A.phone.video(true), B.phone.video(true)]);
  ok(await until(() => vv(A).theirs === 'on' && vv(B).theirs === 'on') && A.sent.filter((x) => x.typ === 'voffer').length === 1, 'both cameras on at once: both see each other, still one offer');
  // The Line: a voffer from the callee, a vanswer from the caller, video before the answer: refused or dropped.
  const id = A.line.view().id;
  ok(await failure(() => B.api('POST', '/api/calls/video', { id, typ: 'voffer', seq: 9, sdp: VSDP })) === 'call_state'
    && await failure(() => A.api('POST', '/api/calls/video', { id, typ: 'vanswer', seq: 9, sdp: VSDP })) === 'call_state'
    && await failure(() => A.api('POST', '/api/calls/video', { id, typ: 'vstate', seq: 1, cam: 'sideways' })) === 'call', 'POST /api/calls/video: an offer only from the caller, an answer only from the callee, the members checked');
  const n0 = B.line.view().signals.length;
  B.line.receive({ from: DIDS.alice, content: vpadded({ typ: 'vanswer', id, seq: 9, sdp: VSDP }) });
  await sleep(20);
  ok(B.line.view().signals.length === n0, 'a vanswer to the callee: dropped by its Line');
  await A.phone.hangup(); stop(A, B);
  const net2 = withVideo(fakeNet()), w2 = { net: net2 }, C = host('alice', net2, w2), D = host('bob', net2, w2);
  await sleep(60);
  await C.phone.place(DIDS.bob); await rings(D);
  const cid = D.line.view().id;
  D.line.receive({ from: DIDS.alice, content: vpadded({ typ: 'voffer', id: cid, seq: 1, sdp: VSDP }) });
  await sleep(20);
  ok(!D.line.view().signals.some((x) => VIDEO_TYPS.includes(x.typ)) && await failure(() => C.api('POST', '/api/calls/video', { id: C.line.view().id, typ: 'vstate', seq: 1, cam: 'on' })) === 'call_state',
    'video before the call is answered: dropped by the Line, refused to the page');
  await C.phone.hangup(); stop(C, D);
}

// Fable #27: each higher-seq voffer made the callee's page build a video connection (and ask a TURN server), unthrottled:
// a contact sending them in a burst built one each. One answered per VIDEO_WAIT_MS now; the latest of a burst after it.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  await A.phone.video(true);
  ok(await until(() => videoUp(A, B)), 'the caller\'s camera on: the video connection up');
  await sleep(PFAST.videoWaitMs + 100);
  const id = B.line.view().id, made0 = net.made, ans = () => B.sent.filter((x) => x.typ === 'vanswer').map((x) => x.seq);
  for (let seq = 2; seq <= 6; seq++) B.line.receive({ from: DIDS.alice, content: vpadded({ typ: 'voffer', id, seq, sdp: VSDP }) });
  await sleep(PFAST.videoWaitMs / 2);
  const burst = ans().join(), madeBurst = net.made - made0;
  const later = await until(() => ans().includes(6), PFAST.videoWaitMs * 3);
  ok(burst === '1,2' && madeBurst === 1 && later && ans().join() === '1,2,6' && net.made - made0 === 2,
    `a burst of voffers: the first answered at once, the rest held for VIDEO_WAIT_MS, then only the latest (seq 6): two connections, not five`, JSON.stringify([burst, madeBurst, ans(), net.made - made0]));
  ok(state(A) === 'active' && state(B) === 'active', 'the call itself untouched throughout');
  await A.phone.hangup(); stop(A, B);
}

// 4. Audio first: a weak link pauses video at once and leaves audio; clean again, video resumes.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  await A.phone.video(true); await B.phone.video(true);
  ok(await until(() => videoUp(A, B) && enc(A)?.active === true && enc(B)?.active === true), 'both sending video');
  net.loss = 0.15;
  ok(await until(() => enc(A)?.active === false && enc(B)?.active === false && vv(A).paused === 'weak' && vv(B).paused === 'weak', 2000), 'a weak link (15 % loss): video paused on both senders at once ("Video paused: weak connection")', JSON.stringify([vv(A), enc(A)]));
  ok(await until(() => vv(A).theirsPaused && vv(B).theirsPaused), 'each side told the other\'s video is paused');
  ok(state(A) === 'active' && state(B) === 'active' && audioPc(A).senders[0].track.enabled && !audioPc(A).senders[0].track.stopped && connected(audioPc(A)) && vv(A).mine === 'on',
    'audio untouched meanwhile: the call active, its track on, its connection up; the camera still on');
  ok(await until(() => A.phone.view().bps < MAX_BPS) && enc(A).active === false, 'the call\'s own bitrate steps down as before (its logic unchanged); video stays paused');
  net.loss = 0;
  ok(await until(() => enc(A)?.active === true && enc(B)?.active === true && vv(A).paused === null && !vv(A).theirsPaused, 4000), 'clean again: video resumes after clean reads, both sides');
  // A long round trip alone pauses it too.
  net.rtt = 0.45;
  ok(await until(() => enc(A)?.active === false, 2000), 'a round trip of 450 ms: video paused');
  net.rtt = 0.05;
  ok(await until(() => enc(A)?.active === true, 4000), 'back to 50 ms: resumed');
  await A.phone.hangup(); stop(A, B);
}

// 5. Relay only applies to video: TURN alone, iceTransportPolicy relay, no host or srflx candidate out, the lower cap.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world, { turn: async () => T, policy: () => 'relay' }), B = host('bob', net, world, { turn: async () => T, policy: () => 'relay' });
  await sleep(60); await talk(A, B);
  const before = A.posted.filter((x) => x.path === '/api/calls/turn').length;
  await A.phone.video(true);
  ok(await until(() => videoUp(A, B)), 'relay only: the video connection up');
  const vA = A.phone.v.pc, vB = B.phone.v.pc;
  ok(vA.cfg.iceTransportPolicy === 'relay' && vB.cfg.iceTransportPolicy === 'relay' && vA.cfg.iceServers.length === 1 && vA.cfg.iceServers[0].username === T.username && A.posted.filter((x) => x.path === '/api/calls/turn').length === before + 1,
    'the video connection: iceTransportPolicy relay, the TURN server alone (a credential asked for it)');
  await sleep(400);
  const out = JSON.stringify([...A.sent, ...B.sent].filter((x) => VIDEO_TYPS.includes(x.typ)));
  ok(!/typ host|typ srflx|192\.0\.2\.|203\.0\.113\./.test(out), 'no host or srflx candidate, no address, in any video message', out.slice(0, 300));
  ok(await until(() => enc(A)?.maxBitrate === VIDEO_RELAY_BPS), 'through TURN: the video cap lower (150 kbit/s)', JSON.stringify(enc(A)));
  await A.phone.hangup(); stop(A, B);
}

// 6. The screen away (Back to the bar; the page hidden): the camera stopped, nothing sent, the far end's video still received.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  await A.phone.video(true); await B.phone.video(true);
  await until(() => videoUp(A, B) && enc(A)?.active && enc(B)?.active);
  const vidsA = A.vids.length;
  await A.phone.videoAway(true);
  ok(enc(A).active === false && vsender(A).track === null && net.cameras.filter((t) => t.stopped).length >= 1 && A.previews.at(-1) === null && vv(A).paused === 'away' && vv(A).mine === 'on',
    'away: the camera stopped (battery), nothing sent, the preview gone; mine still on');
  ok(await until(() => vv(B).theirsPaused) && enc(B).active === true && connected(A.phone.v.pc) && A.vids.length === vidsA && A.vids.at(-1) !== null, 'the far end told it is paused; its video still comes here', JSON.stringify([vv(B), enc(B), A.phone.v.pc?.iceConnectionState, A.vids.length, vidsA]));
  await sleep(300);
  ok(enc(A).active === false && vv(A).paused === 'away', 'the weak-link watch leaves an away camera off');
  await A.phone.videoAway(false);
  ok(A.cams === 2 && vsender(A).track?.kind === 'video' && enc(A).active === true && vv(A).paused === null && await until(() => !vv(B).theirsPaused), 'back on the screen: the camera again, sending');
  // Switch camera: the other one asked, sent in place.
  await A.phone.flip();
  ok(vv(A).facing === 'environment' && vsender(A).track?.facing === 'environment' && net.cameras.at(-2).stopped && enc(A).active === true, 'Switch camera: the back camera sent in place, the front one stopped');
  await A.phone.hangup(); stop(A, B);
}

// 7. The camera refused: the call stays audio, nothing made, said.
{
  const net = withVideo(fakeNet()), world = { net }, refuse = async () => { throw Object.assign(new Error('Permission denied'), { check: 'camera_permission' }); };
  const A = host('alice', net, world, { camera: refuse }), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  const made = net.made;
  await A.phone.video(true);
  ok(vv(A).mine === 'off' && vv(A).error?.check === 'camera_permission' && net.made === made && net.transceivers === 0 && !A.posted.some((x) => x.path === '/api/calls/video') && !A.sent.some((x) => VIDEO_TYPS.includes(x.typ)),
    'the camera refused: mine off, the reason said; no connection, no transceiver, no video message', JSON.stringify(vv(A)));
  ok(state(A) === 'active' && connected(audioPc(A)) && audioPc(A).senders[0].track.enabled, 'the call goes on, audio as it was');
  await A.phone.hangup(); stop(A, B);
}

// 8. An older app (no video messages): the offer goes unanswered; "No video from their app"; the camera off; audio on.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world, { drop: (x) => VIDEO_TYPS.includes(x.typ) }), B = host('bob', net, world, { drop: (x) => VIDEO_TYPS.includes(x.typ) });
  await sleep(60); await talk(A, B);
  await A.phone.video(true);
  ok(await until(() => vv(A).error?.check === 'video_none', 3000) && vv(A).error.message === VIDEO_NONE && vv(A).mine === 'off' && A.phone.v.pc === null && net.cameras.every((t) => t.stopped),
    `the caller, an older callee: "${VIDEO_NONE}", the camera off, the video connection closed`, JSON.stringify(vv(A)));
  await B.phone.video(true);
  ok(await until(() => vv(B).error?.check === 'video_none', 3000) && vv(B).mine === 'off', 'the callee, an older caller (no offer comes): said the same, the camera off');
  ok(state(A) === 'active' && state(B) === 'active' && connected(audioPc(A)) && connected(audioPc(B)), 'the call goes on, audio as it was');
  await A.phone.hangup(); stop(A, B);
}

// 9. A network change with video on: the call reconnects first (video paused meanwhile), then a fresh video connection.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  await A.phone.video(true); await B.phone.video(true);
  await until(() => videoUp(A, B) && enc(A)?.active && enc(B)?.active);
  const r0 = A.sent.filter((x) => x.typ === 'restart').length, seq0 = A.phone.v.seq;
  let sawPause = false;
  const w = setInterval(() => { if (A.phone.view().reconnecting && enc(A)?.active === false) sawPause = true; }, 5);
  await sleep(400);   // every late candidate in (the fake would connect a failed connection again on one)
  net.fail();
  const trace = []; const tw = setInterval(() => trace.push(`${A.phone.view().reconnecting ? 'R' : '-'}${A.phone.v?.seq}:${A.phone.v?.pc?.iceConnectionState?.[0]}${B.phone.v?.pc?.iceConnectionState?.[0]}`), 100);
  ok(await until(() => A.sent.filter((x) => x.typ === 'restart').length > r0, 1500), 'the old path failed: the call restarts ICE as before');
  ok(await until(() => !A.phone.view().reconnecting && connected(audioPc(A)) && connected(audioPc(B)), 4000), 'the call connected again');
  clearInterval(w);
  ok(sawPause, 'video paused while the call was reconnecting');
  ok(await until(() => A.phone.v?.seq > seq0 && videoUp(A, B) && enc(A)?.active === true && enc(B)?.active === true, 6000), 'then the caller made a fresh video connection (seq 2), video flowing again both ways', `${A.phone.v?.seq} ${A.phone.v?.pc?.iceConnectionState} ${trace.join(' ')}`);
  clearInterval(tw);
  ok(!B.sent.some((x) => x.typ === 'voffer') && state(A) === 'active', 'still only the caller offers; the call active throughout');
  await A.phone.hangup(); stop(A, B);
}

// 10. Roaming with the page's network signal (net.roam: every pair in use dead, new addresses; ICE notices 300 ms later):
// the call restarts at the signal on its own connection, the camera kept (not asked again), then a fresh video connection.
{
  const net = withVideo(fakeNet()), world = { net }, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60); await talk(A, B);
  await A.phone.video(true); await B.phone.video(true);
  await until(() => videoUp(A, B) && enc(A)?.active && enc(B)?.active);
  await sleep(400);
  const pcA = audioPc(A), cams = [A.cams, B.cams], seq0 = A.phone.v.seq, r0 = A.sent.filter((x) => x.typ === 'restart').length, ended = [];
  const w = setInterval(() => { for (const H of [A, B]) if (state(H) !== 'active') ended.push(H.name); }, 5);
  ok(net.roam({ noticeMs: 300 }) === 4 && !net.flowing(audioPc(A)) && !net.flowing(A.phone.v.pc), 'roaming with video: the call\'s pair and the video\'s dead');
  const t0 = Date.now();
  A.phone.networkChanged(); B.phone.networkChanged();
  ok(await until(() => A.sent.filter((x) => x.typ === 'restart').length > r0, 1000) && Date.now() - t0 < 1000, `the signal: the call's ICE restart at once (${Date.now() - t0} ms)`);
  ok(await until(() => !A.phone.view().reconnecting && net.flowing(audioPc(A)) && net.flowing(audioPc(B)), 4000) && audioPc(A) === pcA, 'the call connected again on its own connection, audio flowing');
  ok(await until(() => A.phone.v?.seq > seq0 && videoUp(A, B) && net.flowing(A.phone.v.pc) && enc(A)?.active === true && enc(B)?.active === true, 6000), 'then a fresh video connection, video flowing again', `${A.phone.v?.seq} ${A.phone.v?.pc?.iceConnectionState}`);
  clearInterval(w);
  ok(ended.length === 0 && A.cams === cams[0] && B.cams === cams[1] && vv(A).mine === 'on' && vv(B).mine === 'on' && !net.cameras.slice(-2).some((t) => t.stopped), 'the call never ended; the cameras kept on, not asked again', JSON.stringify([ended, A.cams, B.cams, cams]));
  await A.phone.hangup(); stop(A, B);
}

// 11. The preview before sharing, Switch camera, one camera open at a time (most phones refuse the second while the first
// runs: the fake camera here does), the screen away while the camera opens (Android's permission dialog over the app).
{
  const net = withVideo(fakeNet()), world = { net };
  const phoneCam = (H) => async (f) => { H.cams++; if (net.cameras.some((t) => !t.stopped && t.owner === H.name)) throw Object.assign(new Error('Could not start video source'), { check: 'no_camera' }); if (H.noBack && f === 'environment') throw Object.assign(new Error('no back camera'), { check: 'no_camera' }); const s = await net.camera(f); s.getVideoTracks()[0].owner = H.name; return s; };
  const A = host('alice', net, world, { camera: (f) => phoneCam(A)(f) }), B = host('bob', net, world, { camera: (f) => phoneCam(B)(f) });
  await sleep(60); await talk(A, B);
  const posted0 = A.posted.filter((x) => x.path === '/api/calls/video').length, made0 = net.made;
  await A.phone.preview();
  ok(vv(A).mine === 'preview' && A.cams === 1 && A.previews.at(-1)?.getVideoTracks()[0]?.kind === 'video' && A.phone.v.pc === null && net.made === made0
    && A.posted.filter((x) => x.path === '/api/calls/video').length === posted0 && !A.sent.some((x) => VIDEO_TYPS.includes(x.typ)), 'the preview: the camera open and shown here only; no connection, no video message, nothing sent', JSON.stringify(vv(A)));
  await sleep(200);
  ok(vv(B).theirs === 'off' && !A.sent.some((x) => VIDEO_TYPS.includes(x.typ)), 'the far end sees nothing of a preview (no vstate either)');
  await A.phone.flip();
  ok(vv(A).mine === 'preview' && vv(A).facing === 'environment' && A.previews.at(-1)?.getVideoTracks()[0]?.facing === 'environment' && net.cameras.at(-2).stopped && vv(A).error === null && !A.sent.some((x) => VIDEO_TYPS.includes(x.typ)),
    'Switch camera in the preview: the front one stopped first, the back one opened and shown; still nothing sent', JSON.stringify(vv(A)));
  const camsBefore = A.cams, shown = A.previews.at(-1);
  await A.phone.video(true);
  ok(vv(A).mine === 'on' && A.cams === camsBefore && A.previews.at(-1) === shown && await until(() => videoUp(A, B) && vsender(A)?.track === shown.getVideoTracks()[0] && enc(A)?.active === true),
    'Share: the camera of the preview itself sent (not opened again), the video connection made');
  ok(await until(() => vv(B).theirs === 'on' && B.vids.at(-1)?.getVideoTracks?.()[0]?.kind === 'video'), 'the far end shows it');
  const snd = vsender(A), rep0 = snd.replaced, offers0 = A.sent.filter((x) => x.typ === 'voffer').length, pc0 = A.phone.v.pc, vids0 = B.vids.length;
  await A.phone.flip();
  ok(vv(A).facing === 'user' && vsender(A) === snd && snd.replaced === rep0 + 1 && snd.track?.facing === 'user' && !snd.track.stopped && A.phone.v.pc === pc0 && enc(A).active === true,
    'Switch camera while sharing: the same connection and sender, the new camera put in place (replaceTrack)', JSON.stringify([vv(A), snd.replaced, rep0]));
  await sleep(200);
  ok(A.sent.filter((x) => x.typ === 'voffer').length === offers0 && B.vids.length === vids0 && vv(B).theirs === 'on', 'no new offer; the far end keeps its picture (no new stream, no off)');
  // The other camera refused: this one again, the reason said, still sharing.
  A.noBack = true;
  await A.phone.flip();
  ok(vv(A).facing === 'user' && vv(A).mine === 'on' && vv(A).error?.check === 'no_camera' && vsender(A).track?.facing === 'user' && !vsender(A).track.stopped && enc(A).active === true,
    'the back camera refused: the front one again, still sharing, the reason said', JSON.stringify(vv(A)));
  A.noBack = false;
  // The preview of a sharing camera is reachable; Stop from it: off, the far end told.
  await A.phone.video(false);
  ok(vv(A).mine === 'off' && net.cameras.filter((t) => t.owner === 'alice').every((t) => t.stopped) && await until(() => vv(B).theirs === 'off'), 'Stop: the camera off, the far end told');
  // A preview cancelled: nothing ever sent.
  const sentV = A.sent.filter((x) => VIDEO_TYPS.includes(x.typ)).length;
  await A.phone.preview(); await A.phone.video(false);
  await sleep(150);
  ok(vv(A).mine === 'off' && A.sent.filter((x) => VIDEO_TYPS.includes(x.typ)).length === sentV && A.previews.at(-1) === null && net.cameras.filter((t) => t.owner === 'alice').every((t) => t.stopped), 'Cancel on the preview: the camera closed, nothing sent');
  // The screen away while the camera opens (a permission dialog): the camera closed at once; back: opened again, one at a time.
  let release;
  const slow = new Promise((r) => { release = r; });
  B.phone.useVideo({ camera: async (f) => { await slow; return phoneCam(B)(f); }, onVideo: (s) => B.vids.push(s), onPreview: (s) => B.previews.push(s) });
  const opening = B.phone.preview();
  await sleep(20);
  await B.phone.videoAway(true);
  B.phone.useVideo({ camera: (f) => phoneCam(B)(f), onVideo: (s) => B.vids.push(s), onPreview: (s) => B.previews.push(s) });
  release(); await opening;
  ok(vv(B).mine === 'preview' && B.phone.v.stream === null, 'away while the camera opened: nothing held while away');
  await B.phone.videoAway(false);
  ok(vv(B).mine === 'preview' && B.phone.v.stream?.getVideoTracks()[0] && !B.phone.v.stream.getVideoTracks()[0].stopped && net.cameras.filter((t) => t.owner === 'bob' && !t.stopped).length === 1, 'back: the camera opened again, one open', JSON.stringify(vv(B)));
  await B.phone.video(false);
  // Camera off while it is still opening: cancelled, nothing sent.
  let rel2;
  const slow2 = new Promise((r) => { rel2 = r; });
  B.phone.useVideo({ camera: async (f) => { await slow2; return net.camera(f); }, onVideo: (s) => B.vids.push(s), onPreview: (s) => B.previews.push(s) });
  const sentB = B.sent.filter((x) => VIDEO_TYPS.includes(x.typ)).length;
  const on = B.phone.video(true);
  await B.phone.video(false);
  rel2(); await on;
  ok(vv(B).mine === 'off' && net.cameras.at(-1).stopped && B.sent.filter((x) => VIDEO_TYPS.includes(x.typ)).length === sentB, 'Camera off while the camera opened: cancelled, the camera closed, nothing sent');
  // Share tapped while the preview's camera is still switching: shared once the other camera is open (never stuck in preview).
  let rel3;
  const slow3 = new Promise((r) => { rel3 = r; });
  B.phone.useVideo({ camera: async (f) => { if (f === 'environment') await slow3; return phoneCam(B)(f); }, onVideo: (s) => B.vids.push(s), onPreview: (s) => B.previews.push(s) });
  await B.phone.preview();
  const flipping = B.phone.flip();
  await sleep(20);
  const sharing = B.phone.video(true);
  rel3(); await flipping; await sharing;
  ok(vv(B).mine === 'on' && vv(B).facing === 'environment' && await until(() => vsender(B)?.track?.facing === 'environment' && !vsender(B).track.stopped && enc(B)?.active === true && vv(A).theirs === 'on'),
    'Share during a switch in the preview: shared, the switched camera sent', JSON.stringify([vv(B), vsender(B)?.track]));
  await B.phone.video(false);
  ok(state(A) === 'active' && state(B) === 'active' && connected(audioPc(A)) && connected(audioPc(B)), 'the call itself untouched throughout');
  await A.phone.hangup(); stop(A, B);
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
