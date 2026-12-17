// SPDX-License-Identifier: AGPL-3.0-only
// Voice calls (call.mjs, THREAT-MODEL §2.20): the sigelo-call/0 messages and their checks (exact members, one sha-256
// fingerprint, one audio stream, the padding), the chat lines, Opus asked mono with FEC at 32 kbit/s; then two hosts'
// Lines wired to each other as the relay would carry them, each with a page's Phone over a fake RTCPeerConnection
// (test-fake-rtc.mjs): a call accepted and hung up, declined, no answer, busy (another sigelo call, or another app's call
// the host's ring says it is in), the audio output and another call holding it, glare, a contact not allowed to ring,
// no page to ring (unavailable), an expired ring, no direct path, an ICE restart and a call lost, a fresh certificate
// per call, a swapped fingerprint refused; then, with the relay checkout beside apps/contact/, two carriers: the label
// kept apart (CALL_SEND only, never in inbox() nor the log, a `call` event without content).
//   node apps/contact/test-call.mjs   → ALL PASS (n)
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import { standbysOf } from './device.mjs';
import { PAGE_LEASE_MS, PAGE_MS, PROXY_MS, ICE_MS, GATHER_MS, LOST_MS, RETRY_MS, deviceCall, pageBeacon, readDeviceCall, ROUTES, CALL_LABEL, MAX_BPS, MIN_BPS, NO_PATH, NO_PATH_RELAYED, OLD_TEXT, RELAY_ONLY, BATCHES_MAX, VIDEO_TYPS, policyOf, relayOnly, TURN_FRESH_S, iceServersOf, relayedOf, PAD, REASONS, TYPS, Line, Phone, barsOf, callRoutes, checkSdp, checkSignal, lineOf, nextBps, opusTune, padded, stunOf } from './call.mjs';
import { fakeNet } from './test-fake-rtc.mjs';

let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await sleep(10); } return false; };
const report = () => { for (const f of fails) console.log('FAIL ' + f); if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); } };
setTimeout(() => { console.log(`FAIL the run did not finish in 300 s (${count} checks so far)`); for (const f of fails) console.log('FAIL ' + f); process.exit(1); }, 300000).unref();
const HERE = dirname(fileURLToPath(import.meta.url));

// ================================================================ the messages
const net0 = fakeNet();
const pc0 = new net0.RTC({});
const SDP = (await pc0.createOffer()).sdp;
ok(CALL_LABEL === 'sigelo-call/0' && TYPS.join() === 'ring,ringing,answer,cands,restart,end' && REASONS.length === 8, 'the label sigelo-call/0, six typs, eight reasons');
ok(checkSdp(SDP) === SDP, 'an audio SDP with one sha-256 fingerprint: accepted');
const fp = /^a=fingerprint:.*$/m.exec(SDP)[0];
for (const [s, why, check] of [
  [SDP.replace(fp + '\r\n', ''), 'no fingerprint', 'sdp_fingerprint'], [SDP.replace(fp, fp + '\r\n' + fp), 'two fingerprints', 'sdp_fingerprint'],
  [SDP.replace(/sha-256 \S+/, 'sha-1 AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01'), 'a sha-1 fingerprint', 'sdp_fingerprint'],
  [SDP + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', 'a video stream beside it', 'sdp_media'], [SDP.replace('m=audio', 'm=application'), 'a data channel instead', 'sdp_media'],
  ['x' + SDP, 'not an SDP', 'sdp'], [SDP + 'a=x:é\r\n', 'non-ASCII', 'sdp'], [SDP + 'a=x:' + 'y'.repeat(7000) + '\r\n', 'past 6144 characters', 'sdp'],
]) ok(checkOf(() => checkSdp(s)) === check, `an SDP with ${why}: refused ${check}`, checkOf(() => checkSdp(s)));
const ID = 'ab'.repeat(16);
const ring = padded({ typ: 'ring', id: ID, attempt: 1, sdp: SDP, exp: 1800000000, text: OLD_TEXT });
ok(JSON.stringify(ring).length === PAD && JSON.stringify(padded({ typ: 'answer', id: ID, attempt: 1, sdp: SDP })).length === PAD && checkOf(() => checkSignal(ring)) === 'accepted',
  `ring and answer padded to ${PAD} characters of JSON, and accepted`);
ok(checkOf(() => checkSignal({ typ: 'ringing', id: ID })) === 'accepted' && checkOf(() => checkSignal({ typ: 'end', id: ID, reason: 'busy' })) === 'accepted'
  && checkOf(() => checkSignal({ typ: 'cands', id: ID, attempt: 1, cands: ['candidate:1 1 udp 1 192.0.2.1 5000 typ host'] })) === 'accepted', 'ringing, end, cands: accepted');
for (const [x, why] of [
  [{ ...ring, extra: 1 }, 'an extra member'], [{ ...ring, id: 'AB'.repeat(16) }, 'an id in capitals'], [{ ...ring, attempt: 2 }, 'a ring of attempt 2'], [{ ...ring, exp: 1.5 }, 'a float exp'],
  [{ typ: 'end', id: ID, reason: 'bored' }, 'an unknown reason'], [{ typ: 'dial', id: ID }, 'an unknown typ'], [{ typ: 'restart', id: ID, attempt: 1, sdp: SDP }, 'a restart of attempt 1'],
  [{ typ: 'cands', id: ID, attempt: 1, cands: [] }, 'no candidate'], [{ typ: 'cands', id: ID, attempt: 1, cands: ['a=candidate:x'] }, 'a candidate line with its a='],
  [{ ...ring, pad: 'xx' }, 'padding not dots'], [{ typ: 'ringing', id: ID, pad: '' }, 'padding on a ringing'], [{ ...ring, sdp: SDP.replace(fp + '\r\n', '') }, 'an SDP with no fingerprint'], [[ring], 'an array'],
]) ok(checkOf(() => checkSignal(x)) !== 'accepted', `refused: ${why}`);
ok(stunOf('relay.sigelo.ai', 'relay.example.org:8883', 'relay.sigelo.ai', null).join() === 'relay.sigelo.ai:3478,relay.example.org:3478', 'STUN: both relay hosts, port 3478, once each');
const tuned = opusTune(SDP);
ok(/^a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1;stereo=0;sprop-stereo=0;maxaveragebitrate=16000$/m.test(tuned) && /^a=ptime:20$/m.test(tuned)
  && opusTune(SDP.replace(/a=fmtp:111.*\r\n/, '')).includes('a=fmtp:111 useinbandfec=1;usedtx=1;stereo=0;sprop-stereo=0;maxaveragebitrate=16000'),
  'Opus asked of the far end for weak links: in-band FEC, DTX, mono, 16 kbit/s at most, 20 ms frames (an fmtp line added where none was)');
ok(barsOf(null, null) === null && barsOf(0, 0.05) === 3 && barsOf(0.05, 0.1) === 2 && barsOf(0, 0.45) === 2 && barsOf(0.15, 0.1) === 1 && barsOf(0, 0.9) === 1,
  'the bars: 3 under 3 % loss and 300 ms, 2 under 10 % and 600 ms, else 1; none before a read');
{
  let b = MAX_BPS, c = 0; const seq = [];
  for (const l of [0.15, 0.15, 0.15, 0.15, 0, 0, 0, 0, 0.05]) { ({ bps: b, clean: c } = nextBps(b, l, 0.05, c)); seq.push(b); }
  ok(seq.join() === '12000,8000,8000,8000,8000,12000,12000,16000,16000' && MIN_BPS === 8000 && MAX_BPS === 16000, `the bitrate: down a step under loss to 8 kbit/s, up a step after two clean reads to 16 (${seq})`);
}
const L = (o) => lineOf({ dir: 'out', connected: null, answered: null, ended: 0, reason: null, by: null, ...o }, 0).text;
ok(L({ connected: 0, ended: 192000 }) === 'Call · 3:12' && L({ dir: 'in', reason: 'no_answer' }) === 'Missed call' && L({ dir: 'in', reason: 'declined', by: 'me' }) === 'Declined'
  && L({ reason: 'declined' }) === 'Declined' && L({ reason: 'busy' }) === 'Busy' && L({ reason: 'no_answer' }) === 'No answer' && L({ reason: 'unavailable' }) === 'No answer'
  && L({ reason: 'cancelled' }) === 'Cancelled' && L({ answered: 1, reason: 'no_path' }) === 'Could not connect',
  'the chat lines: "Call · 3:12", "Missed call", "Declined", "Busy", "No answer", "Cancelled", "Could not connect"');

// ================================================================ two hosts and their pages
const DIDS = { alice: 'did:sigelo:zAlice', bob: 'did:sigelo:zBob', carol: 'did:sigelo:zCarol' };
const FAST = { ringS: 1, expS: 3, pageMs: 600, keepMs: 800 };
const PFAST = { gatherMs: 30, lateMs: 200, iceMs: 3000, disconnectedMs: 300, retryMs: 500, lostMs: 1500, statsMs: 60, pollMs: 20 };
/** A host: its Line, its contacts, its chat lines, the page's api over callRoutes, and its Phone. */
function host(name, net, world, { turn = undefined, policy = undefined, hooks = undefined, can = undefined, did = DIDS[name], lineO = {} } = {}) {
  const H = { name, did, lines: [], alerts: [], audio: [], allow: {}, sent: [], offline: false, world };
  H.contacts = Object.fromEntries(Object.entries(DIDS).filter(([n]) => n !== name).map(([n, d]) => [d, { did: d, name: n, online: true, tier: 'friend', presence: 'allow', relay: 'relay.test' }]));
  H.line = new Line({
    send: async (to, content) => { H.sent.push(content); const x = JSON.parse(JSON.stringify(content)); setTimeout(() => world[to]?.line.receive({ from: H.did, content: x }), 2); return { status: 'sent' }; },
    contact: (d) => H.contacts[d] ?? null, allowed: (c) => H.allow[c.did] ?? c.tier !== 'quiet', shares: (c) => c.presence === 'allow', me: () => H.did,
    line: (l) => H.lines.push(l), alert: (x) => H.alerts.push(x), audio: (x) => H.audio.push(x), o: FAST, ...lineO,
  });
  const routes = callRoutes({ line: H.line, contactOf: (d) => H.contacts[d] ?? (() => { throw Object.assign(new Error('not a contact'), { check: 'not_contact', status: 404 }); })(),
    callable: (c) => (c.online === true ? true : { check: 'call_offline', message: 'not online' }), stun: (c) => stunOf('relay.test', c?.relay), ...(turn && { turn }), ...(policy && { policy }), ...(hooks && { hooks }), ...(can && { can }), allow: () => {}, allowOf: () => true });
  H.api = async (method, path, body) => {
    const u = new URL(path, 'http://x'), f = routes[`${method} ${u.pathname}`];
    if (!f) throw Object.assign(new Error('no route'), { check: 'route', status: 404 });
    return JSON.parse(JSON.stringify(await f(JSON.parse(JSON.stringify(body ?? {})), u.searchParams)));
  };
  H.states = [];
  H.phone = new Phone({ api: H.api, RTC: net.RTC, media: net.media, onState: (v) => H.states.push(v), onStream: (s) => { H.stream = s; }, o: PFAST });
  // The page's own poll (ui.js: every 2 s; here faster).
  H.poll = setInterval(() => { if (!H.offline) void H.phone.tick(); }, 25);
  world[H.did] = H;
  return H;
}
const stop = (...hs) => { for (const h of hs) { clearInterval(h.poll); h.line.close(); } };
const state = (H) => H.line.view()?.state ?? null;
/** Ringing at H, and its page has seen it (the Accept button is drawn from the page's view). */
const rings = (H) => until(() => state(H) === 'incoming' && H.phone.call?.id === H.line.view()?.id && H.phone.call?.state === 'incoming');

// 1. A call accepted, talked over, hung up by the caller.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60);
  const placed = await A.phone.place(DIDS.bob);
  ok(placed.dir === 'out' && ['calling', 'ringing'].includes(placed.state) && /^[0-9a-f]{32}$/.test(placed.id), 'Call: the ring goes, the call is the caller\'s, calling', JSON.stringify(placed));
  const ringMsg = A.sent.find((x) => x.typ === 'ring');
  ok(ringMsg && JSON.stringify(ringMsg).length === PAD && ringMsg.text === OLD_TEXT && ringMsg.exp > Date.now() / 1000 && checkSdp(ringMsg.sdp)
    && !/candidate/.test(ringMsg.sdp) && /^c=IN IP4 0\.0\.0\.0\r?$/m.test(ringMsg.sdp) && /^m=audio 9 /m.test(ringMsg.sdp) && !/192\.0\.2\.|203\.0\.113\./.test(ringMsg.sdp),
    'the ring: padded, the text for older apps, exp ahead, its offer with no address (no candidate, c= 0.0.0.0, port 9)');
  ok(await until(() => state(B) === 'incoming' && B.alerts.some((x) => x.on && x.did === DIDS.alice)), 'the callee: incoming, and its host rings (the alert seam)');
  ok(await until(() => state(A) === 'ringing'), '"Ringing…" back to the caller (presence shared)');
  ok(B.phone.pc === null && net.made === 1, 'the callee gathers nothing before Accept (no address leaves it)');
  await sleep(250);   // the caller's gathering done (fake: 60 ms)
  ok(!A.sent.some((x) => x.typ === 'cands') && !B.line.view().signals.some((x) => x.typ === 'cands'), 'the caller\'s candidates wait for the answer: none reached the ringing callee');
  ok(await failure(() => A.api('POST', '/api/calls/cands', { id: placed.id, attempt: 1, cands: ['candidate:1 1 udp 1 192.0.2.1 5000 typ host'] })) === 'call_state',
    'the Line refuses the caller\'s candidates before the answer (an older page)');
  const t0 = Date.now();
  await B.phone.accept();
  ok(B.sent.some((x) => x.typ === 'answer' && JSON.stringify(x).length === PAD) && B.alerts.some((x) => !x.on) && B.audio.some((x) => x.on), 'Accept: the answer goes padded, the ring stops, the audio mode on');
  ok(await until(() => state(A) === 'active' && state(B) === 'active'), 'both connected: active');
  const setup = Date.now() - t0;
  ok(setup < 1000, `Accept to active with the caller's candidates trickled after the answer: ${setup} ms (fake network, polls every 20-25 ms)`);
  ok(A.sent.some((x) => x.typ === 'cands' && x.cands.some((c) => / typ host/.test(c)) ) && A.sent.some((x) => x.typ === 'cands' && x.cands.some((c) => / typ srflx/.test(c)))
    && B.line.view().signals.some((x) => x.typ === 'cands'), 'after the answer: the caller\'s candidates (host and srflx) go in cands');
  ok(A.stream?.id && B.stream?.id, 'each page gets the far end\'s audio');
  const peerA = [...net.pcs].find((p) => p.type === 'offer');
  ok(peerA && /useinbandfec=1;usedtx=1;stereo=0;sprop-stereo=0;maxaveragebitrate=16000/.test(peerA.tuned), 'the answer applied with Opus tuned (mono, FEC, DTX, 16 kbit/s)');
  ok([...net.pcs].every((p) => p.senders[0]?.bps === MAX_BPS), 'the sender capped at 16 kbit/s once connected');
  A.phone.mute(true);
  ok(A.phone.stream?.getAudioTracks()[0].enabled === false && A.phone.view().muted, 'Mute: the track off');
  await sleep(1100);
  ok(A.line.view().secs >= 1, 'the timer counts from the connection', A.line.view().secs);
  await A.phone.hangup();
  ok(await until(() => state(B) === 'ended' && B.phone.pc === null && A.phone.pc === null), 'Hang up: both ended, both connections closed');
  ok(A.lines.at(-1)?.text.startsWith('Call · 0:0') && B.lines.at(-1)?.text.startsWith('Call · 0:0') && A.lines.at(-1).dir === 'out' && B.lines.at(-1).dir === 'in',
    'a chat line on each side: "Call · 0:01"', JSON.stringify([A.lines, B.lines]));
  ok(A.audio.at(-1)?.on === false && B.audio.at(-1)?.on === false, 'the audio mode off at the end');
  ok(A.phone.stream === null && net.pcs.size === 0, 'the microphone let go');
  // A second call: a fresh certificate (a fresh DTLS key) each time.
  const certs = net.certs;
  await A.phone.place(DIDS.bob);
  ok(net.certs === certs + 1, 'a second call: a fresh certificate');
  await A.phone.hangup();
  ok(await until(() => A.lines.at(-1)?.text === 'Cancelled' && B.lines.at(-1)?.text === 'Missed call'), 'cancelled before an answer: "Cancelled" here, "Missed call" there');
  stop(A, B);
}

// 2. Declined; no answer; busy; not allowed; unavailable; expired.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world), C = host('carol', net, world);
  await sleep(60);
  await A.phone.place(DIDS.bob);
  ok(await rings(B), 'ring');
  await B.phone.decline();
  ok(await until(() => A.lines.at(-1)?.text === 'Declined' && B.lines.at(-1)?.text === 'Declined' && A.line.view()?.reason === 'declined'), 'Decline: "Declined" on both sides, the caller told');
  await sleep(850);
  await A.phone.place(DIDS.bob);
  ok(await until(() => A.lines.at(-1)?.text === 'No answer' && B.lines.at(-1)?.text === 'Missed call', 3000), 'no answer within the ring time: "No answer", "Missed call"', JSON.stringify([A.lines.at(-1), B.lines.at(-1)]));
  ok(A.sent.some((x) => x.typ === 'end' && x.reason === 'no_answer'), 'the caller ends it no_answer');
  await sleep(850);
  // Busy: Alice talks with Bob; Carol rings Alice.
  await A.phone.place(DIDS.bob);
  await rings(B);
  await B.phone.accept();
  ok(await until(() => state(A) === 'active'), 'a call going on');
  await C.phone.place(DIDS.alice);
  ok(await until(() => C.line.view()?.reason === 'busy' && C.lines.at(-1)?.text === 'Busy' && A.lines.at(-1)?.text === 'Missed call'), 'a second call: busy for the caller, a "Missed call" line here');
  ok(state(A) === 'active', 'and the first call goes on');
  await B.phone.hangup();
  await until(() => state(A) === 'ended');
  await sleep(850);
  // Not allowed ("Can call me" off, a quiet contact): a line here, nothing said back, no ring.
  B.allow[DIDS.alice] = false;
  const alerts = B.alerts.length, said = B.sent.length;
  await A.phone.place(DIDS.bob);
  ok(await until(() => B.lines.at(-1)?.text === 'Missed call') && B.alerts.length === alerts && B.sent.length === said && state(A) === 'calling', 'not allowed to ring: a "Missed call" line only, no ring, no "Ringing…", nothing said');
  await A.phone.hangup();
  delete B.allow[DIDS.alice];
  await sleep(850);
  // No presence shared: no "Ringing…" (it would say online), the call rings all the same.
  B.contacts[DIDS.alice].presence = 'deny';
  await A.phone.place(DIDS.bob);
  ok(await until(() => state(B) === 'incoming') && (await sleep(100), state(A) === 'calling') && !B.sent.some((x) => x.typ === 'ringing' && x.id === A.line.view().id), 'presence not shared: no "Ringing…" back, it rings there');
  await A.phone.hangup();
  B.contacts[DIDS.alice].presence = 'allow';
  await sleep(850);
  // Unavailable: Bob's host has no page that can take a call (none polls with rtc).
  B.offline = true; B.line.pageAt = -Infinity;
  await A.phone.place(DIDS.bob);
  ok(await until(() => A.line.view()?.reason === 'unavailable' && A.lines.at(-1)?.text === 'No answer' && B.lines.at(-1)?.text === 'Missed call', 3000), 'no page to ring: end unavailable after PAGE_MS ("No answer", "Missed call")');
  B.offline = false;
  await sleep(850);
  // Unavailable is presence too: a contact not shown it hears nothing; its call rings out ("No answer").
  B.offline = true; B.line.pageAt = -Infinity; B.line.replied.clear(); B.contacts[DIDS.alice].presence = 'deny';
  const u0 = B.sent.length, a0 = A.lines.length;
  await A.phone.place(DIDS.bob);
  ok(await until(() => B.lines.at(-1)?.text === 'Missed call' && state(B) === 'ended', 3000) && B.sent.length === u0
    && await until(() => A.lines.length > a0 && A.lines.at(-1).text === 'No answer' && A.lines.at(-1).call.state === 'no_answer', 3000) && A.sent.some((x) => x.typ === 'end' && x.reason === 'no_answer' && x.id === A.lines.at(-1).call.id),
    'no page to ring, presence not shared: nothing said back, the call rings out ("No answer")', JSON.stringify([B.lines.at(-1), state(B), B.sent.slice(u0), A.lines.at(-1)]));
  B.offline = false; B.contacts[DIDS.alice].presence = 'allow';
  await sleep(850);
  // An expired ring (the app opened after its exp): a "Missed call" line, no ring.
  const n = B.lines.length, al = B.alerts.length;
  B.line.receive({ from: DIDS.alice, content: padded({ typ: 'ring', id: 'cd'.repeat(16), attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) - 1, text: OLD_TEXT }) });
  ok(B.lines.length === n + 1 && B.lines.at(-1).text === 'Missed call' && B.alerts.length === al && state(B) !== 'incoming', 'a ring past its exp: "Missed call", no ring');
  B.line.receive({ from: DIDS.alice, content: padded({ typ: 'ring', id: 'cd'.repeat(16), attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 50, text: OLD_TEXT }) });
  ok(B.lines.length === n + 1, 'the same ring again: nothing more');
  // Strangers and forgeries: a ring from no contact, an answer to a call that is not theirs.
  const d = B.line.dropped;
  B.line.receive({ from: 'did:sigelo:zNobody', content: padded({ typ: 'ring', id: 'ef'.repeat(16), attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 50, text: OLD_TEXT }) });
  B.line.receive({ from: DIDS.alice, content: { typ: 'ring', id: 'ef'.repeat(16), x: 1 } });
  ok(B.line.dropped === d + 2 && state(B) !== 'incoming', 'a ring from no contact, a malformed one: dropped');
  await A.phone.place(DIDS.bob);
  await rings(B);
  const id = A.line.view().id;
  A.line.receive({ from: DIDS.carol, content: padded({ typ: 'answer', id, attempt: 1, sdp: SDP }) });
  ok(state(A) !== 'connecting' && state(A) !== 'active', 'an answer from another contact to my call: ignored');
  await A.phone.hangup();
  ok(await failure(() => A.api('POST', '/api/calls/start', { to: DIDS.bob, sdp: SDP.replace(fp + '\r\n', '') })) === 'sdp_fingerprint', 'the page\'s own offer is checked too');
  A.contacts[DIDS.bob].online = false;
  ok(await failure(() => A.api('POST', '/api/calls/start', { to: DIDS.bob, sdp: SDP })) === 'call_offline', 'a contact not online: no call (presence-gated)');
  stop(A, B, C);
}

// 2b. Calls are between people: a ring from a contact this host takes for an agent: refused silently.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  const refused = [];
  B.line.person = (c) => c.did !== DIDS.alice; B.line.refused = (x) => refused.push(x);
  await sleep(60);
  await A.phone.place(DIDS.bob);
  await sleep(300);
  ok(refused.length === 1 && refused[0].did === DIDS.alice && refused[0].check === 'call_agent' && B.line.view() === null && B.lines.length === 0 && B.alerts.length === 0
    && B.sent.length === 0, 'a ring from an agent: no call, no line, no alert, nothing said back; refused() once for the log', JSON.stringify([refused, B.lines, B.sent]));
  ok(['calling', 'ringing'].includes(state(A)) && state(A) !== 'ringing', 'the agent side hears nothing (it rings out)');
  await A.phone.hangup();
  stop(A, B);
}

// 2c. The phone in another app's call (a GSM call, another VoIP app): the host's ring answers busy, nothing rings; a
// "Missed call" here, `end busy` back (presence shared), the caller's call ends busy; "Ringing…" never went.
for (const how of ['promise', 'sync']) {
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  B.line.alert = (x) => { B.alerts.push(x); return x.on ? (how === 'promise' ? new Promise((r) => setTimeout(() => r({ busy: true }), 30)) : { busy: true }) : undefined; };
  await sleep(60);
  await A.phone.place(DIDS.bob);
  ok(await until(() => state(A) === 'ended'), `busy elsewhere (${how}): the caller's call ends`, state(A));
  const end = B.sent.find((x) => x.typ === 'end');
  ok(A.line.view()?.reason === 'busy' && A.lines.at(-1)?.text === 'Busy' && end?.reason === 'busy' && !B.sent.some((x) => x.typ === 'ringing')
    && B.lines.length === 1 && B.lines[0].text === 'Missed call' && B.lines[0].call.state === 'missed' && B.alerts.filter((x) => x.on).length === 1
    && !B.states.some((v) => v.call) && B.line.view() === null,
  `busy elsewhere (${how}): no "Ringing…", end busy to the caller ("Busy"), a "Missed call" here, the ring never on the page`, JSON.stringify([B.sent, B.lines, A.lines]));
  stop(A, B);
}
{
  // Not shown presence: no busy said (it would say online); the caller's call rings out.
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  B.contacts[DIDS.alice].presence = 'deny';
  B.line.alert = (x) => (x.on ? Promise.resolve({ busy: true }) : undefined);
  await sleep(60);
  await A.phone.place(DIDS.bob);
  ok(await until(() => B.lines.length === 1), 'busy elsewhere, presence not shared: a "Missed call" here');
  await sleep(100);
  ok(B.sent.length === 0 && ['calling', 'ringing'].includes(state(A)) && B.lines[0].text === 'Missed call', 'busy elsewhere, presence not shared: nothing said back, the caller still calling (it rings out)', JSON.stringify(B.sent));
  await A.phone.hangup();
  stop(A, B);
}
{
  // The shell says not busy: the ring goes on as before, "Ringing…" once it said so.
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  B.line.alert = (x) => { B.alerts.push(x); return Promise.resolve({ busy: false }); };
  await sleep(60);
  await A.phone.place(DIDS.bob);
  ok(await rings(B) && await until(() => state(A) === 'ringing'), 'not busy elsewhere: it rings, "Ringing…" to the caller');
  await A.phone.hangup();
  stop(A, B);
}

// 2d. The audio output (the phone app: hooks.route over CallService): asked once the call starts, switched, refused when
// not a route; another call holding the device's audio (held) pauses the microphone, its end gives it back.
{
  const R = { current: 'bluetooth', available: ['earpiece', 'speaker', 'bluetooth'], held: false }, asked = [];
  const hooks = { route: async (to) => { asked.push(to); if (to) R.current = to; return { ...R, available: [...R.available, 'hdmi'] }; } };
  const net = fakeNet(), world = {}, A = host('alice', net, world, { hooks, can: { route: true } }), B = host('bob', net, world);
  await sleep(60);
  const g = await A.api('GET', '/api/calls');
  ok(g.can.route === true && ROUTES.join() === 'earpiece,speaker,bluetooth,wired', 'GET /api/calls: can.route where the host switches outputs');
  await A.phone.place(DIDS.bob);
  ok(await until(() => A.phone.view().route?.current === 'bluetooth') && asked[0] === undefined && A.phone.view().route.available.join() === 'earpiece,speaker,bluetooth',
    'the call placed: the output asked (no to), the headset it started on; an unknown route dropped', JSON.stringify(A.phone.view().route));
  await A.phone.route('speaker');
  ok(asked.at(-1) === 'speaker' && A.phone.view().route.current === 'speaker' && A.phone.view().speaker === true, 'Phone.route(speaker) → POST /api/calls/route {to}: the speaker');
  ok(await failure(() => A.api('POST', '/api/calls/route', { to: 'hdmi' })) === 'body', 'POST /api/calls/route: a route not one of the four refused (body)');
  const t = () => A.phone.stream?.getAudioTracks()[0]?.enabled;
  A.phone.routed({ current: 'speaker', available: ['earpiece', 'speaker'], held: true });
  ok(A.phone.view().held === true && t() === false, 'held (another call took the audio): the microphone paused');
  A.phone.mute(false);
  ok(t() === false, 'held: Unmute does not reopen the microphone while the other call holds the audio');
  A.phone.routed({ current: 'earpiece', available: ['earpiece', 'speaker'], held: false });
  ok(A.phone.view().held === false && t() === true && A.phone.view().route.current === 'earpiece', 'the focus back: the microphone again, the route as the shell says');
  await A.phone.hangup();
  const B2 = host('carol', net, world);
  ok(B2.phone.view().route === null && (await B2.phone.route('speaker')) === null && !(await B2.api('GET', '/api/calls')).can.route
    && await failure(() => B2.api('POST', '/api/calls/route', { to: 'speaker' })) === 'route', 'a host with no routes: can.route false, no POST /api/calls/route, Phone.route does nothing');
  stop(A, B, B2);
}

// 3. Glare: both call at once; the smaller DID's call stands, the other side takes it at once.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60);
  // Both rings leave before either arrives: the relay holds them a moment.
  const hold = [];
  for (const H of [A, B]) { const s = H.line.send; H.line.send = (to, c) => (c.typ === 'ring' ? (hold.push(() => s(to, c)), Promise.resolve({ status: 'sent' })) : s(to, c)); }
  await Promise.all([A.phone.place(DIDS.bob), B.phone.place(DIDS.alice)]);
  const [aId, bId] = [A.line.view().id, B.line.view().id];
  for (const f of hold.splice(0)) await f();
  const stands = DIDS.alice < DIDS.bob ? aId : bId;
  ok(await until(() => state(A) === 'active' && state(B) === 'active'), 'glare: one call, connected on both sides');
  ok(A.line.view().id === stands && B.line.view().id === stands, 'the call of the smaller DID stands');
  ok(!A.sent.concat(B.sent).some((x) => x.typ === 'end'), 'nothing ended over the relay: the dropped ring is dropped quietly');
  ok(B.alerts.filter((x) => x.on).length === 0 && A.alerts.filter((x) => x.on).length === 0, 'and neither phone rang');
  await B.phone.hangup();
  ok(await until(() => state(A) === 'ended' && A.lines.at(-1)?.text.startsWith('Call · ') && B.lines.at(-1)?.text.startsWith('Call · ')), 'hung up by the callee: "Call · …" on both sides');
  ok(A.lines.length === 1 && B.lines.length === 1, 'one line each: the dropped call leaves none', JSON.stringify([A.lines, B.lines]));
  stop(A, B);
}

// 4. No direct path; an ICE restart; a call lost; a swapped certificate.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60);
  net.direct = false;
  await A.phone.place(DIDS.bob);
  await rings(B);
  await B.phone.accept();
  ok(await until(() => A.lines.at(-1)?.text === 'Could not connect' && B.lines.at(-1)?.text === 'Could not connect', 8000), 'no pair of candidates answers within ICE_MS: "Could not connect" on both sides');
  ok([A.phone.error?.message, B.phone.error?.message].includes(NO_PATH) && [A.line.view()?.reason, B.line.view()?.reason].includes('no_path'), `the screen says "${NO_PATH}" (the relay offered no TURN)`);
  net.direct = true;
  await sleep(850);
  await A.phone.place(DIDS.bob);
  await rings(B);
  await B.phone.accept();
  ok(await until(() => state(A) === 'active' && state(B) === 'active'), 'connected again for the restart');
  await sleep(300);
  net.cut();
  ok(await until(() => A.sent.some((x) => x.typ === 'restart' && x.attempt === 2 && JSON.stringify(x).length === PAD), 2000), 'disconnected: the caller restarts ICE (attempt 2, padded)');
  ok(!B.sent.some((x) => x.typ === 'restart'), 'only the caller restarts');
  ok(await until(() => B.sent.some((x) => x.typ === 'answer' && x.attempt === 2) && [...net.pcs].every((p) => p.iceConnectionState === 'connected'), 2000), 'the callee answers the restart; connected again');
  await sleep(500);
  ok(state(A) === 'active' && state(B) === 'active', 'the call goes on after the restart');
  net.blocked = true; net.cut();
  ok(await until(() => A.phone.view().reconnecting && B.phone.view().reconnecting && A.phone.view().quality === 0, 1000), 'cut: both screens "Reconnecting…", no bars');
  ok(await until(() => A.sent.filter((x) => x.typ === 'restart').length >= 3, 3000), 'still cut: the caller restarts again every RETRY_MS', A.sent.filter((x) => x.typ === 'restart').map((x) => x.attempt));
  ok(await until(() => state(A) === 'ended' && state(B) === 'ended', 4000) && [A.line.view()?.reason, B.line.view()?.reason].includes('lost'), 'cut for good: lost LOST_MS after the drop', JSON.stringify([A.line.view(), B.line.view()]));
  ok(A.lines.at(-1)?.text.startsWith('Connection lost · ') && B.lines.at(-1)?.text.startsWith('Connection lost · ') && A.lines.at(-1).call.state === 'lost', 'the chat line: "Connection lost · m:ss"', JSON.stringify([A.lines.at(-1), B.lines.at(-1)]));
  net.blocked = false;
  await sleep(850);
  // A relay that swaps the answer's fingerprint for its own: DTLS refuses, no media.
  await A.phone.place(DIDS.bob);
  await rings(B);
  const real = B.line.send;
  B.line.send = (to, c) => real(to, c.typ === 'answer' ? padded({ ...c, pad: undefined, sdp: c.sdp.replace(/sha-256 \S+/, 'sha-256 ' + '00:'.repeat(31) + '00') }) : c);
  await B.phone.accept();
  await sleep(300);
  ok(state(A) !== 'active' && ![...net.pcs].some((p) => p.iceConnectionState === 'connected'), 'an answer whose fingerprint is not the callee\'s certificate: no connection');
  B.line.send = real;
  await A.phone.hangup();
  stop(A, B);
}

// 4b. A restart that could not leave (the relay connection down at a network change; the carrier queues it and
// sends it once back): not counted, the retry asks for the same attempt, the callee answers that fresh offer; connected again.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60);
  await A.phone.place(DIDS.bob);
  await rings(B);
  await B.phone.accept();
  ok(await until(() => state(A) === 'active' && state(B) === 'active'), 'unsent restart: the call connected');
  await sleep(200);
  const real = A.line.send, queued = [];
  let fail = 1;
  A.line.send = async (to, c) => {
    if (c.typ === 'restart' && fail > 0) { fail--; A.sent.push(c); queued.push([to, c]); throw Object.assign(new Error('connect: the message stays queued, it goes at the next connection'), { check: 'connect' }); }
    return real(to, c);
  };
  net.fail();
  ok(await until(() => queued.length === 1, 2000), 'unsent restart: the first restart fails to leave');
  ok(A.line.calls.get(A.line.view().id).attempt === 1, 'unsent restart: not counted by the Line');
  await sleep(300);
  for (const [to, c] of queued) { const x = JSON.parse(JSON.stringify(c)); setTimeout(() => world[to]?.line.receive({ from: A.did, content: x }), 2); }
  ok(await until(() => [...net.pcs].every((p) => p.iceConnectionState === 'connected') && !A.phone.view().reconnecting && !B.phone.view().reconnecting, 1400),
    'unsent restart: the retry of the same attempt goes, the callee answers it; connected again within LOST_MS');
  ok(state(A) === 'active' && state(B) === 'active' && A.phone.attempt === 2 && B.sent.filter((x) => x.typ === 'answer' && x.attempt === 2).length === 2,
    'unsent restart: attempt 2 on both sides, its answer given to each offer', JSON.stringify([A.phone.attempt, B.sent.map((x) => [x.typ, x.attempt])]));
  A.line.send = real;
  await A.phone.hangup();
  stop(A, B);
}
// 5. Roaming and weak links: a network change (failed → restart → connected), the shell's network
// event, a lossy link (bitrate down, back up), signalling late, repeated and out of order.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  await sleep(60);
  await A.phone.place(DIDS.bob); await rings(B); await B.phone.accept();
  ok(await until(() => state(A) === 'active' && state(B) === 'active'), 'roaming: a call');
  await sleep(200);
  // Wi-Fi to mobile data: the old path fails at once.
  const before = A.sent.filter((x) => x.typ === 'restart').length, seen = [];
  const watchA = setInterval(() => seen.push(A.phone.view().reconnecting), 5);
  net.fail();
  ok(await until(() => A.sent.filter((x) => x.typ === 'restart').length > before, 1000), 'roaming: failed → the caller restarts ICE at once (a fresh offer over the signalling path)');
  ok(await until(() => [...net.pcs].every((p) => p.iceConnectionState === 'connected') && !A.phone.view().reconnecting && !B.phone.view().reconnecting, 3000), 'roaming: connected again, "Reconnecting…" gone');
  clearInterval(watchA);
  ok(seen.includes(true) && state(A) === 'active' && state(B) === 'active', 'roaming: the screen said "Reconnecting…" meanwhile; the call stays up');
  // The shell's network change (Android's default network): the caller restarts before ICE notices.
  const b2 = A.sent.filter((x) => x.typ === 'restart').length;
  A.phone.networkChanged(); B.phone.networkChanged();
  ok(await until(() => A.sent.filter((x) => x.typ === 'restart').length === b2 + 1, 1000) && !B.sent.some((x) => x.typ === 'restart'), 'network event: the caller restarts at once; the callee waits for it');
  ok(await until(() => !A.phone.view().reconnecting && [...net.pcs].every((p) => p.iceConnectionState === 'connected'), 3000), 'network event: connected again');
  // A lossy link: 15 % loss → down to 8 kbit/s and one bar; clean → back to 16 and three bars.
  net.loss = 0.15;
  ok(await until(() => A.phone.view().bps === MIN_BPS && [...net.pcs].every((p) => p.senders[0]?.bps === MIN_BPS) && A.phone.view().quality === 1, 3000), 'lossy link (15 %): the bitrate down to 8 kbit/s (sender parameters), one bar', JSON.stringify(A.phone.view()).slice(0, 200));
  net.loss = 0; net.rtt = 0.05;
  ok(await until(() => A.phone.view().bps === MAX_BPS && [...net.pcs].every((p) => p.senders[0]?.bps === MAX_BPS) && A.phone.view().quality === 3, 3000), 'clean again: back up to 16 kbit/s, three bars');
  net.rtt = 0.45;
  ok(await until(() => A.phone.view().quality === 2, 2000), 'a long round trip (450 ms): two bars');
  net.rtt = 0.05;
  await A.phone.hangup();
  await sleep(850);
  // Out of order and repeated: every message twice, the answer held back behind its candidates.
  const twice = (H, hold) => { const s0 = H.line.send; H.line.send = async (to, c) => { if (hold?.(c)) { setTimeout(() => { void s0(to, c); void s0(to, c); }, 250); return { status: 'sent' }; } await s0(to, c); await s0(to, c); return { status: 'sent' }; }; return () => { H.line.send = s0; }; };
  const ua = twice(A), ub = twice(B, (c) => c.typ === 'answer');
  await A.phone.place(DIDS.bob); await rings(B); await B.phone.accept();
  ok(await until(() => state(A) === 'active' && state(B) === 'active', 4000), 'slow signalling: the answer after its candidates, everything twice: connected');
  const sig = A.line.view().signals;
  ok(sig.filter((x) => x.typ === 'answer').length === 1 && new Set(sig.map((x) => JSON.stringify({ ...x, n: 0 }))).size === sig.length && B.lines.length === A.lines.length, 'repeats dropped: one answer, no signal twice', sig.map((x) => x.typ));
  await A.phone.hangup(); ua(); ub();
  await sleep(850);
  // A restart's candidates before the restart (callee side), straight into the Line.
  await A.phone.place(DIDS.bob); await rings(B); await B.phone.accept();
  await until(() => state(B) === 'active');
  const id = B.line.view().id, att = B.line.view().attempt + 1, rs = (await new net.RTC({}).createOffer({ iceRestart: true })).sdp;
  B.line.receive({ from: DIDS.alice, content: { typ: 'cands', id, attempt: att, cands: ['candidate:9 1 udp 1 198.51.100.9 7000 typ srflx raddr 0.0.0.0 rport 0'] } });
  ok(!B.line.view().signals.some((x) => x.attempt === att), 'a restart\'s candidates before the restart: held');
  B.line.receive({ from: DIDS.alice, content: padded({ typ: 'restart', id, attempt: att, sdp: rs }) });
  const tail = B.line.view().signals.filter((x) => x.attempt === att).map((x) => x.typ).join();
  ok(tail === 'restart,cands', `then given after it, in order (${tail})`);
  await A.phone.hangup();
  await sleep(850);
  // An end that comes before its ring (the relay's order): that ring is a missed call, it never rings.
  const al = B.alerts.length, eid = '9a'.repeat(16);
  B.line.receive({ from: DIDS.alice, content: { typ: 'end', id: eid, reason: 'cancelled' } });
  B.line.receive({ from: DIDS.alice, content: padded({ typ: 'ring', id: eid, attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 50, text: OLD_TEXT }) });
  ok(B.alerts.length === al && state(B) !== 'incoming' && B.lines.at(-1)?.text === 'Missed call', 'an end before its ring: the ring a missed call, no ring');
  stop(A, B);
}

// 7. TURN: the ICE servers, GET /api/calls/turn, the connection built with the relay's credential, "Via relay",
// the no-path message when even the relay could not connect, a credential near its expiry fetched again at a restart.
{
  const T = { urls: ['turn:relay.test:3478?transport=udp', 'turn:relay.test:3478?transport=tcp'], username: '1764200000:abcdefghijklmnop', credential: 'Y3JlZGVudGlhbA==', exp: 1764200000 };
  ok(JSON.stringify(iceServersOf(['relay.test:3478'], null)) === JSON.stringify([{ urls: ['stun:relay.test:3478'] }]), 'ICE servers without TURN: STUN alone, as before');
  ok(JSON.stringify(iceServersOf(['relay.test:3478'], T)) === JSON.stringify([{ urls: ['stun:relay.test:3478'] }, { urls: T.urls, username: T.username, credential: T.credential }]), 'with TURN: STUN, then the relay\'s turn: URIs with username and credential');
  const stats = (local, remote, how = 'transport') => new Map([
    ...(how === 'transport' ? [['t', { id: 't', type: 'transport', selectedCandidatePairId: 'p' }]] : []),
    ['p', { id: 'p', type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r', nominated: true, state: 'succeeded' }],
    ['l', { id: 'l', type: 'local-candidate', candidateType: local }], ['r', { id: 'r', type: 'remote-candidate', candidateType: remote }]]);
  ok(relayedOf(stats('relay', 'srflx')) === true && relayedOf(stats('host', 'relay', 'nominated')) === true && relayedOf(stats('srflx', 'prflx')) === false && relayedOf(new Map()) === null,
    'relayedOf: a relayed candidate on either side of the selected pair (transport\'s selectedCandidatePairId, else the nominated pair); none selected: null');
  const R = callRoutes({ line: new Line({ send: async () => ({}), contact: () => null, allowed: () => true, shares: () => false, me: () => 'did:x', o: FAST }), contactOf: () => null, callable: () => true, stun: () => [] });
  ok(JSON.stringify(await R['GET /api/calls/turn']()) === '{"turn":null,"policy":"all"}', 'GET /api/calls/turn with no TURN hook: {turn: null}, policy all');
  const R2 = callRoutes({ line: new Line({ send: async () => ({}), contact: () => null, allowed: () => true, shares: () => false, me: () => 'did:x', o: FAST }), contactOf: () => null, callable: () => true, stun: () => [], turn: async () => { throw new Error('down'); } });
  ok(JSON.stringify(await R2['GET /api/calls/turn']()) === '{"turn":null,"policy":"all"}', 'a TURN hook that fails: {turn: null} (the call goes on with STUN)');
  let asked = 0, cred = T;
  const net = fakeNet(), world = {}, A = host('alice', net, world, { turn: async () => { asked++; return cred; } }), B = host('bob', net, world, { turn: async () => cred });
  await sleep(60);
  net.direct = false;
  await A.phone.place(DIDS.bob);
  const pcA = [...net.pcs].find((p) => p.type === 'offer');
  ok(asked === 1 && pcA && JSON.stringify(pcA.cfg.iceServers) === JSON.stringify(iceServersOf(['relay.test:3478'], T)) && pcA.cfg.iceTransportPolicy === undefined,
    'the caller\'s connection: STUN and the relay\'s TURN, fetched once at connection start; the policy stays "all"', JSON.stringify(pcA?.cfg));
  ok(!A.sent.some((x) => JSON.stringify(x).includes(T.credential)), 'the credential never leaves in a call message');
  await rings(B);
  await B.phone.accept();
  const pcB = [...net.pcs].find((p) => p.type === 'answer');
  ok(pcB && pcB.cfg.iceServers.length === 2 && A.phone.view().turn === undefined, 'the callee\'s connection has its own relay\'s TURN too (fetched at Accept)');
  ok(await until(() => A.lines.at(-1)?.text === 'Could not connect' && B.lines.at(-1)?.text === 'Could not connect', 8000) && [A.phone.error?.message, B.phone.error?.message].includes(NO_PATH_RELAYED)
    && ![A.phone.error?.message, B.phone.error?.message].includes(NO_PATH), `no path even with TURN: "${NO_PATH_RELAYED}" (not "${NO_PATH}", which section 4 shows without TURN)`, JSON.stringify([A.phone.error, B.phone.error]));
  net.direct = true;
  await sleep(850);
  // Connected through the relay: the selected pair has a relayed candidate.
  const real = net.RTC.prototype.getStats;
  net.RTC.prototype.getStats = async function () { const m = await real.call(this); for (const [k, v] of stats('relay', 'srflx')) m.set(k, v); return m; };
  await A.phone.place(DIDS.bob); await rings(B); await B.phone.accept();
  ok(await until(() => state(A) === 'active' && A.phone.view().relayed === true), 'connected, the pair relayed: the view says relayed (the screen: "Via relay")');
  net.RTC.prototype.getStats = real;
  ok(await until(() => A.phone.view().relayed === false, 2000), 'a direct pair: relayed false (the screen: "Direct")');
  // A restart with a credential within TURN_FRESH_S of its expiry: fetched again and set on the connection.
  const n0 = asked, pcR = A.phone.pc;
  cred = { ...T, username: '1764203600:qrstuvwxyzabcdef', exp: 1764203600 };
  A.phone.turn = { ...T, exp: Math.floor(Date.now() / 1000) + TURN_FRESH_S - 5 };
  let setTo = null;
  pcR.getConfiguration = () => pcR.cfg; pcR.setConfiguration = (c) => { setTo = c; };
  net.cut();
  ok(await until(() => A.sent.some((x) => x.typ === 'restart'), 2000) && asked === n0 + 1 && setTo && setTo.iceServers[1]?.username === cred.username, 'a restart near the credential\'s expiry: a fresh one, set on the connection before it gathers', JSON.stringify(setTo));
  await A.phone.hangup();
  stop(A, B);
}

// 8. "Always relay my media": the policy from the setting or SIGELO_ICE_POLICY; the connection
// relay-only, only relayed candidates leave, raddr zeroed; no TURN: RELAY_ONLY at once, nothing rung.
{
  const T = { urls: ['turn:relay.test:3478?transport=udp'], username: '1764200000:abcdefghijklmnop', credential: 'Y3JlZGVudGlhbA==', exp: 1764200000 };
  ok(policyOf(true) === 'relay' && policyOf(false, 'relay') === 'relay' && policyOf(false, undefined) === 'all' && policyOf(false, 'all') === 'all' && policyOf(false, 'RELAY') === 'all',
    'config → policy: the setting on, or SIGELO_ICE_POLICY=relay: relay; else all (only the exact word)');
  const sdp = ['v=0', 'a=candidate:1 1 udp 2122260223 192.0.2.7 5000 typ host', 'a=candidate:2 1 udp 1686052607 203.0.113.9 6000 typ srflx raddr 192.0.2.7 rport 5000',
    'a=candidate:3 1 udp 41885439 198.51.100.4 49200 typ relay raddr 203.0.113.9 rport 6000', 'a=end-of-candidates', ''].join('\r\n');
  const kept = relayOnly(sdp);
  ok(!/192\.0\.2\.7|203\.0\.113\.9/.test(kept) && /typ relay raddr 0\.0\.0\.0 rport 0/.test(kept) && kept.includes('198.51.100.4') && kept.endsWith('\r\n'),
    'relayOnly: host and srflx candidates gone, the relayed one kept with its related address zeroed (no address of this device left)', kept);
  ok(JSON.stringify(relayOnly(['candidate:1 1 udp 1 192.0.2.7 5000 typ host', 'candidate:3 1 udp 1 198.51.100.4 49200 typ relay raddr 203.0.113.9 rport 6000']))
    === JSON.stringify(['candidate:3 1 udp 1 198.51.100.4 49200 typ relay raddr 0.0.0.0 rport 0']), 'relayOnly on cands lines: the same');
  const RP = callRoutes({ line: new Line({ send: async () => ({}), contact: () => null, allowed: () => true, shares: () => false, me: () => 'did:x', o: FAST }), contactOf: () => null, callable: () => true, stun: () => [], policy: () => 'relay' });
  ok((await RP['GET /api/calls/turn']()).policy === 'relay', 'GET /api/calls/turn says policy relay with the setting on');
  // No TURN offered: the caller fails at once with the sentence, no connection made, nothing rung.
  {
    const net = fakeNet(), world = {}, A = host('alice', net, world, { policy: () => 'relay' }), B = host('bob', net, world);
    await sleep(60);
    const made = net.made;
    let err = null;
    try { await A.phone.place(DIDS.bob); } catch (e) { err = e; }
    ok(err?.check === 'relay_only' && err.message === RELAY_ONLY && A.phone.view().error?.message === RELAY_ONLY && A.phone.view().phase === 'failed',
      `relay only, no TURN: the call fails at once, "${RELAY_ONLY}"`, JSON.stringify(A.phone.view().error));
    await sleep(100);
    ok(net.made === made && !A.sent.some((x) => x.typ === 'ring') && state(B) === null, 'no connection made (nothing gathered), no ring sent');
    // The callee with relay only and no TURN: Accept fails with the sentence; the caller hears no_path.
    const C = host('carol', net, world, { policy: () => 'relay' });
    await sleep(60);
    await B.phone.place(DIDS.carol); await rings(C); await C.phone.accept();
    ok(C.phone.view().error?.message === RELAY_ONLY && await until(() => B.line.view()?.reason === 'no_path' || B.lines.at(-1)?.text === 'Could not connect', 3000),
      'the callee with relay only and no TURN: its Accept fails with the sentence, the caller is told no_path', JSON.stringify([C.phone.view().error, B.line.view()]));
    stop(A, B, C);
  }
  // With TURN: iceTransportPolicy relay, no STUN, and what leaves holds no host or srflx candidate.
  {
    const net = fakeNet(), world = {}, A = host('alice', net, world, { turn: async () => T, policy: () => 'relay' }), B = host('bob', net, world, { turn: async () => T, policy: () => 'relay' });
    await sleep(60);
    await A.phone.place(DIDS.bob);
    const pcA = [...net.pcs].find((p) => p.type === 'offer');
    ok(pcA?.cfg.iceTransportPolicy === 'relay' && pcA.cfg.iceServers.length === 1 && pcA.cfg.iceServers[0].username === T.username, 'the caller\'s connection: iceTransportPolicy relay, the TURN server alone (no STUN)', JSON.stringify(pcA?.cfg));
    await rings(B); await B.phone.accept();
    const pcB = [...net.pcs].find((p) => p.type === 'answer');
    ok(pcB?.cfg.iceTransportPolicy === 'relay', 'the callee\'s connection: relay too');
    await sleep(400);
    const out = JSON.stringify([...A.sent, ...B.sent]);
    ok(!/typ host|typ srflx|192\.0\.2\.|203\.0\.113\./.test(out), 'no host or srflx candidate, no address of either device in any call message', out.slice(0, 400));
    await A.phone.hangup();
    stop(A, B);
  }
}

// 5b. Roaming (design/calls.md §3): the network changes under a live call (net.roam: the connected pair dead, new addresses
// from then on). The page's signal (networkChanged, ui.js debounced) restarts ICE at once with the gathering of a real
// page (GATHER_MS), on the same connection: the tracks, the streams, the screen kept, "Reconnecting…" until the new pair
// connects; ICE noticing first (disconnected, restarted at once as ui.js sets disconnectedMs 0) does the same; a restart
// that finds no path is tried again within LOST_MS; the wire: a plain call's messages plus restart, answer and cands of
// the next attempt, nothing else.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world);
  const norm = (m) => ({ typ: m.typ, keys: Object.keys(m).sort().join(), padded: JSON.stringify(m).length === PAD, attempt: m.attempt ?? null, reason: m.reason ?? null });
  const shape = (list) => list.map(norm).reduce((out, m) => (m.typ === 'cands' && out.at(-1)?.typ === 'cands' && out.at(-1).attempt === m.attempt ? out : [...out, m]), []);
  const talk = async () => { await A.phone.place(DIDS.bob); await rings(B); await B.phone.accept(); return until(() => state(A) === 'active' && state(B) === 'active' && [...net.pcs].length === 2 && [...net.pcs].every(net.flowing)); };
  await sleep(60);
  // A plain call first: its messages, the baseline.
  ok(await talk(), 'roaming: a plain call, media flowing');
  await sleep(300); await A.phone.hangup(); await until(() => state(B) === 'ended' && !A.phone.pc && !B.phone.pc); await sleep(850);
  const plain = { a: shape(A.sent), b: shape(B.sent) };
  A.sent.length = 0; B.sent.length = 0;
  ok(await talk(), 'roaming: a second call, media flowing');
  for (const H of [A, B]) Object.assign(H.phone.o, { gatherMs: GATHER_MS, disconnectedMs: 0 });   // a page's gathering; ui.js's at once
  await sleep(300);
  const pcA = A.phone.pc, pcB = B.phone.pc, micA = A.phone.stream.getTracks()[0], micB = B.phone.stream.getTracks()[0], inA = A.stream, inB = B.stream, made0 = net.made;
  const ended = [], seenR = { a: false, b: false };
  const watch = setInterval(() => { for (const H of [A, B]) if (state(H) !== 'active') ended.push(H.name); seenR.a ||= A.phone.view().reconnecting; }, 5);
  // 1. The shell's signal before ICE notices (Android's default network): both pages get it, the caller restarts.
  ok(net.roam() === 2 && ![...net.pcs].some(net.flowing), 'roaming: Wi-Fi to mobile data: the pair in use dead, no media');
  const n0 = A.sent.length, t0 = Date.now();
  A.phone.networkChanged(); B.phone.networkChanged();
  const tR = A.phone.view().reconnecting;
  ok(await until(() => A.sent.slice(n0).some((x) => x.typ === 'restart'), 2500), 'roaming: the signal → the caller\'s ICE restart');
  const tRestart = Date.now() - t0;
  ok(tR && tRestart < GATHER_MS + 300, `roaming: "Reconnecting…" at once; the restart offer made at the signal, sent once gathered, GATHER_MS (${GATHER_MS} ms) at most (here ${tRestart} ms)`);
  ok(await until(() => [...net.pcs].every(net.flowing) && !A.phone.view().reconnecting && !B.phone.view().reconnecting, 3000), `roaming: the new pair connected, media flowing again (${Date.now() - t0} ms after the signal)`);
  const restartMsg = A.sent.slice(n0).find((x) => x.typ === 'restart'), newCands = [...A.sent, ...B.sent].slice(0).filter((x) => x.typ === 'cands' && x.attempt === 2).flatMap((x) => x.cands).join(' ') + (restartMsg?.sdp ?? '');
  ok(/198\.51\.100\.|10\.1\.0\./.test(newCands) && !B.sent.some((x) => x.typ === 'restart'), 'roaming: the new candidates carry the new network\'s addresses; only the caller restarted');
  ok(A.phone.pc === pcA && B.phone.pc === pcB && net.made === made0 && !micA.stopped && !micB.stopped && A.phone.stream.getTracks()[0] === micA && A.stream === inA && B.stream === inB,
    'roaming: the same connections, microphones and far-end streams: nothing rebuilt, nothing asked again');
  // 2. No signal (a tab with no connection event): ICE notices (disconnected) and the caller restarts at once.
  const n1 = A.sent.length;
  net.roam({ noticeMs: 150 });
  const t1 = Date.now();
  ok(await until(() => A.sent.slice(n1).some((x) => x.typ === 'restart' && x.attempt === 3), 3000) && await until(() => [...net.pcs].every(net.flowing) && !A.phone.view().reconnecting && !B.phone.view().reconnecting, 3000),
    `roaming without the signal: ICE says disconnected, restarted at once, connected again (${Date.now() - t1} ms)`);
  // 3. The new network has no path for a while: the restart fails and is tried again within LOST_MS; then it connects.
  for (const H of [A, B]) Object.assign(H.phone.o, { gatherMs: 30 });
  const n2 = A.sent.length;
  net.roam({ noticeMs: 50 }); net.blocked = true;
  await sleep(1000);
  const tries = A.sent.slice(n2).filter((x) => x.typ === 'restart').length;
  net.heal();
  ok(tries >= 2 && await until(() => [...net.pcs].every(net.flowing) && !A.phone.view().reconnecting, 3000), `roaming, no path at first: ${tries} restarts a retry apart (RETRY_MS ${RETRY_MS} on a phone, the last resort LOST_MS ${LOST_MS}), then connected`);
  clearInterval(watch);
  ok(ended.length === 0 && seenR.a && state(A) === 'active' && state(B) === 'active', 'roaming: the call never ended, "Reconnecting…" meanwhile', ended.join());
  await sleep(300); await A.phone.hangup(); await until(() => state(B) === 'ended' && !A.phone.pc && !B.phone.pc); await sleep(450);
  // The wire: what attempt 1 sent is the plain call's; each restart round only restart, answer and cands (padded as ever).
  const first = (L) => shape(L.filter((x) => (x.attempt ?? 1) === 1));
  const extra = [...A.sent, ...B.sent].filter((x) => (x.attempt ?? 1) > 1);
  ok(JSON.stringify(first(A.sent)) === JSON.stringify(plain.a) && JSON.stringify(first(B.sent)) === JSON.stringify(plain.b),
    'roaming, the wire: the call\'s own messages as a plain call\'s, member for member', `${JSON.stringify(first(A.sent))} vs ${JSON.stringify(plain.a)}`);
  ok(extra.length > 0 && extra.every((x) => (x.typ === 'restart' && A.sent.includes(x) && JSON.stringify(x).length === PAD) || (x.typ === 'answer' && B.sent.includes(x) && JSON.stringify(x).length === PAD) || x.typ === 'cands')
    && extra.every((x) => { try { checkSignal(x); return true; } catch { return false; } }), 'roaming, the wire: beside them only the caller\'s restart and the callee\'s answer (padded) and candidates, each a valid sigelo-call/0 message', JSON.stringify(extra.map((x) => [x.typ, x.attempt])));
  stop(A, B);
}

// 6. A flood of rings while busy: one busy answer per contact per REPLY_MS.
{
  const net = fakeNet(), world = {}, A = host('alice', net, world), B = host('bob', net, world), C = host('carol', net, world);
  await sleep(60);
  await A.phone.place(DIDS.bob); await rings(B);
  const n0 = B.sent.filter((x) => x.typ === 'end' && x.reason === 'busy').length;
  for (let i = 0; i < 5; i++) B.line.receive({ from: DIDS.carol, content: padded({ typ: 'ring', id: `${i}b`.repeat(16), attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 50, text: OLD_TEXT }) });
  ok(B.sent.filter((x) => x.typ === 'end' && x.reason === 'busy').length === n0 + 1 && B.lines.filter((l) => l.text === 'Missed call').length === 5, 'five rings while busy: five missed-call lines, one busy answer');
  // Busy is presence: a contact not shown it hears nothing (its call rings out), a missed-call line all the same.
  B.contacts[DIDS.carol].presence = 'deny'; B.line.replied.clear();
  const n1 = B.sent.length;
  B.line.receive({ from: DIDS.carol, content: padded({ typ: 'ring', id: '7c'.repeat(16), attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 50, text: OLD_TEXT }) });
  ok(B.sent.length === n1 && B.lines.filter((l) => l.text === 'Missed call').length === 6, 'busy, presence not shared: nothing said back (no probe of "online, in a call"), a missed-call line');
  await A.phone.hangup();
  stop(A, B, C);
}

// 7. The ring stopped on every end (2026-11-28: "Incoming call" stayed after the call on 0.1.21): each alert on has its
// off, whatever ends the ring; a late ring for a call already ended, or past its exp, never rings.
{
  const solo = ({ busy = false } = {}) => {
    const S = { alerts: [], sent: [] }, alice = { did: DIDS.alice, name: 'alice', presence: 'allow' };
    S.line = new Line({ send: async (to, content) => { S.sent.push(content); return { status: 'sent' }; }, contact: (d) => (d === DIDS.alice ? alice : null),
      allowed: () => true, shares: () => true, me: () => DIDS.bob, line: () => {}, alert: (x) => { S.alerts.push(x); return x.on && busy ? { busy: true } : undefined; }, o: FAST });
    S.line.pageAt = Date.now();
    S.ring = (id, exp = Math.floor(Date.now() / 1000) + 50) => S.line.receive({ from: DIDS.alice, content: padded({ typ: 'ring', id, attempt: 1, sdp: SDP, exp, text: OLD_TEXT }) });
    S.balanced = (id) => { const a = S.alerts.filter((x) => x.id === id); return a.length === 2 && a[0].on === true && a[1].on === false; };
    return S;
  };
  const ends = {
    answered: async (S, id) => { await S.line.accept(id, SDP); },
    declined: async (S, id) => { await S.line.decline(id); },
    'hung up here': async (S, id) => { await S.line.end(id, 'hangup'); },
    'cancelled by the caller': async (S, id) => { S.line.receive({ from: DIDS.alice, content: { typ: 'end', id, reason: 'cancelled' } }); },
    'no answer (its exp)': async (S, id) => { await until(() => S.line.calls.get(id)?.state === 'ended', 5000); },
    'no page (unavailable)': async (S, id) => { S.line.pageAt = -Infinity; await until(() => S.line.calls.get(id)?.state === 'ended', 3000); },
    'the page halted (close)': async (S) => { S.line.close(); },
  };
  let i = 0;
  for (const [what, f] of Object.entries(ends)) {
    const S = solo(), id = `${(++i).toString(16).padStart(2, '0')}`.repeat(16);
    S.ring(id);
    await f(S, id);
    ok(S.balanced(id), `the ring stopped when ${what}: one alert on, then its off`, JSON.stringify(S.alerts));
    S.ring(id);
    ok(S.alerts.filter((x) => x.on).length === 1, `${what}: the same ring again (a late push, a redelivery): no ring`, JSON.stringify(S.alerts));
    S.line.close();
  }
  // Busy elsewhere (another app's call): nothing rang, and the off goes all the same (the host's ring is never left on).
  { const S = solo({ busy: true }), id = 'e1'.repeat(16); S.ring(id); ok(S.balanced(id) && S.line.calls.get(id).state === 'ended', 'busy elsewhere: the off follows the on', JSON.stringify(S.alerts)); S.line.close(); }
  // A late push: the ring past its exp, or after its end came first: no alert at all.
  { const S = solo(), id = 'e2'.repeat(16); S.ring(id, Math.floor(Date.now() / 1000) - 1); ok(S.alerts.length === 0, 'a ring past its exp: no alert'); S.line.close(); }
  { const S = solo(), id = 'e3'.repeat(16); S.line.receive({ from: DIDS.alice, content: { typ: 'end', id, reason: 'cancelled' } }); S.ring(id); ok(S.alerts.length === 0, 'a ring after its own end: no alert'); S.line.close(); }
  // An answered call that then ends: no second off, no new on.
  { const S = solo(), id = 'e4'.repeat(16); S.ring(id); await S.line.accept(id, SDP); S.line.receive({ from: DIDS.alice, content: { typ: 'end', id, reason: 'hangup' } }); S.line.close();
    ok(S.balanced(id), 'answered, then hung up: the ring\'s off at Accept only, nothing after', JSON.stringify(S.alerts)); }
}

// 7b. The caller's ringback (0.1.23: "Ringing" on the screen, nothing heard on a Bluetooth headset): the host's ringback
// hook on at "Ringing…", off at the answer and at every end (declined, busy, no answer, cancelled, lost, the page halted);
// a host that cannot sound it (sound: false, a refusal) makes the view say "silent"; can.ringback says the host plays it.
{
  const caller = ({ sound } = {}) => {
    const S = { backs: [], sent: [] }, bob = { did: DIDS.bob, name: 'bob', presence: 'allow' };
    S.line = new Line({ send: async (to, content) => { S.sent.push(content); return { status: 'sent' }; }, contact: (d) => (d === DIDS.bob ? bob : null),
      allowed: () => true, shares: () => true, me: () => DIDS.alice, line: () => {},
      ringback: (x) => { S.backs.push(x); return x.on ? (sound === 'reject' ? Promise.reject(new Error('no tone')) : sound === 'throw' ? (() => { throw new Error('no tone'); })() : sound === false ? Promise.resolve({ sound: false }) : { sound: true }) : undefined; }, o: FAST });
    S.from = (content) => S.line.receive({ from: DIDS.bob, content });
    S.place = async () => (await S.line.start(bob, SDP)).id;
    S.balanced = (id) => { const a = S.backs.filter((x) => x.id === id); return a.length === 2 && a[0].on === true && a[1].on === false; };
    return S;
  };
  {
    const S = caller(), id = await S.place();
    ok(S.backs.length === 0 && S.line.view().ringback === undefined, 'ringback: none while "Calling…" (the far end not ringing yet)', JSON.stringify(S.backs));
    S.from({ typ: 'ringing', id }); await sleep(5);
    ok(S.backs.length === 1 && S.backs[0].on === true && S.backs[0].id === id && S.line.view().state === 'ringing' && S.line.view().ringback === 'on', 'ringback: on at "Ringing…", the view says it', JSON.stringify([S.backs, S.line.view().ringback]));
    S.from({ typ: 'ringing', id }); await sleep(5);
    ok(S.backs.length === 1, 'ringback: a repeated "ringing" turns it on once');
    S.from(padded({ typ: 'answer', id, attempt: 1, sdp: SDP }));
    ok(S.balanced(id) && S.line.view().state === 'connecting' && S.line.view().ringback === undefined, 'ringback: off at the answer, gone from the view', JSON.stringify(S.backs));
    S.from({ typ: 'end', id, reason: 'hangup' });
    ok(S.balanced(id), 'ringback: answered then ended: nothing more', JSON.stringify(S.backs));
    S.line.close();
  }
  const ends = {
    declined: async (S, id) => { S.from({ typ: 'end', id, reason: 'declined' }); },
    busy: async (S, id) => { S.from({ typ: 'end', id, reason: 'busy' }); },
    'no answer': async (S, id) => { await until(() => S.line.calls.get(id)?.state === 'ended', 3000); },
    'cancelled here': async (S, id) => { await S.line.end(id, 'hangup'); },
    unavailable: async (S, id) => { S.from({ typ: 'end', id, reason: 'unavailable' }); },
    'the page halted (close)': async (S) => { S.line.close(); },
  };
  for (const [what, f] of Object.entries(ends)) {
    const S = caller(), id = await S.place();
    S.from({ typ: 'ringing', id }); await sleep(5);
    await f(S, id);
    ok(S.balanced(id), `ringback: stopped when ${what}: one on, then its off`, JSON.stringify(S.backs));
    if (what !== 'the page halted (close)') ok(S.line.calls.get(id)?.state === 'ended' && S.line.view()?.ringback === undefined, `ringback: ${what}: the ended call's view says none`);
    S.line.close();
    ok(S.backs.length === 2, `ringback: ${what}: no second off at close`, JSON.stringify(S.backs));
  }
  // Busy before any "ringing" (the callee's phone in another call): never on, never off.
  { const S = caller(), id = await S.place(); S.from({ typ: 'end', id, reason: 'busy' }); S.line.close(); ok(S.backs.length === 0, 'ringback: busy before ringing: none at all', JSON.stringify(S.backs)); }
  // No sound where the host plays it: "silent" in the view (the screen: "Ringing, no sound on this headset").
  for (const how of [false, 'reject', 'throw']) {
    const S = caller({ sound: how }), id = await S.place();
    S.from({ typ: 'ringing', id });
    ok(await until(() => S.line.view()?.ringback === 'silent', 500) && S.line.view().state === 'ringing', `ringback: the host cannot sound it (${how === false ? 'sound: false' : how}): the view says "silent"`, JSON.stringify(S.line.view()));
    S.from(padded({ typ: 'answer', id, attempt: 1, sdp: SDP }));
    ok(S.balanced(id) && S.line.view().ringback === undefined, `ringback: silent (${how}), then answered: off all the same`, JSON.stringify(S.backs));
    S.line.close();
  }
  // The incoming side never plays one.
  { const S = caller(), id = 'f1'.repeat(16); S.line.pageAt = Date.now(); S.from(padded({ typ: 'ring', id, attempt: 1, sdp: SDP, exp: Math.floor(Date.now() / 1000) + 50, text: OLD_TEXT })); await S.line.decline(id); S.line.close();
    ok(S.backs.length === 0, 'ringback: never for an incoming call', JSON.stringify(S.backs)); }
  // can.ringback: the host plays it (the page then plays none).
  {
    const S = caller(), mk = (can) => callRoutes({ line: S.line, contactOf: () => null, callable: () => true, stun: () => [], can, allow: () => {}, allowOf: () => true });
    ok(mk({ ringback: true })['GET /api/calls'](null, new URLSearchParams()).can.ringback === true && mk({})['GET /api/calls'](null, new URLSearchParams()).can.ringback === false, 'GET /api/calls: can.ringback true where the host plays it, else false');
    S.line.close();
  }
}


// ================================================================ own devices: ring all (multi-device, design §3 "Calls")
// The seat (alice's identity, its page's Line given its standbys) and two standbys (devices of alice's list, each its own
// Line and Phone): their call messages pass through the seat as the relay carries sigelo-device/1 (a few ms each way).
{
  ok(PAGE_LEASE_MS === 300000 && PAGE_MS === 10000 && PROXY_MS === 5000 && ICE_MS === 15000, 'own devices: a page lease of 5 minutes, PAGE_MS 10 s; ICE 15 s, 5 s more on a standby\'s page');
  ok(readDeviceCall(pageBeacon(true))?.page === true && readDeviceCall(pageBeacon(false))?.page === false && readDeviceCall(deviceCall(DIDS.carol, ring)).contact === DIDS.carol
    && readDeviceCall(deviceCall(DIDS.carol, { typ: 'end', id: ID, reason: 'hangup' }, true)).elsewhere === true
    && readDeviceCall({ ...deviceCall(DIDS.carol, ring), extra: 1 }) === null && readDeviceCall(deviceCall(DIDS.carol, { ...ring, extra: 1 })) === null
    && readDeviceCall({ ...pageBeacon(true), contact: DIDS.carol }) === null && readDeviceCall({ ...deviceCall(DIDS.carol, ring), v: 'sigelo-device/0' }) === null && readDeviceCall(deviceCall('carol', ring)) === null,
  'own devices: the call message (contact, msg checked exactly, elsewhere) and the page beacon; anything else refused');
}
const DEV = { d1: 'did:sigelo:zDevOne', d2: 'did:sigelo:zDevTwo' };
const MO = { ringS: 3, expS: 4, pageMs: 600, keepMs: 800 };
/** alice's seat with standbys d1 and d2 (live: their page beacons sent at once), carol and bob the contacts. */
function family(net, world, { live = ['d1', 'd2'], seatO = {} } = {}) {
  const devs = {}, toDev = (d, content) => { const x = JSON.parse(JSON.stringify(content)); setTimeout(() => devs[d]?.fromSeat(x), 3); return Promise.resolve({ status: 'sent' }); };
  const S = host('alice', net, world, { lineO: { o: MO, devices: { list: () => Object.values(DEV), send: (d, content) => { S.devSent.push([d, content]); return toDev(d, content); } }, ...seatO } });
  S.devSent = [];
  for (const [k, did] of Object.entries(DEV)) {
    const D = host(k, net, world, { did, lineO: { o: MO, me: () => DIDS.alice, shares: () => true, allowed: () => true,
      send: async (to, content) => { D.sent.push(content); const x = JSON.parse(JSON.stringify(deviceCall(to, content))); setTimeout(() => S.line.device({ from: did, content: x }), 3); return { status: 'sent' }; } } });
    D.fromSeat = (x) => { D.got.push(x); const m = readDeviceCall(x); if (!m || m.page !== undefined) return; if (m.elsewhere) D.line.elsewhere(m.msg.id, m.msg.reason); else D.line.receive({ from: m.contact, content: m.msg }); };
    D.got = [];
    D.beacon = (on = true) => S.line.device({ from: did, content: JSON.parse(JSON.stringify(pageBeacon(on))) });
    devs[did] = D;
    if (live.includes(k)) D.beacon(true);
  }
  return { S, D1: devs[DEV.d1], D2: devs[DEV.d2] };
}
const idle = (...hs) => until(() => hs.every((h) => !h.phone.view().live));
const fpIn = (sdp) => /^a=fingerprint:(.*)$/m.exec(sdp ?? '')?.[1]?.trim();

// 9. A ring fans out to both standbys; the first answer wins; the other stops; cands, restart, end both ways.
{
  const net = fakeNet(), world = {}, C = host('carol', net, world), { S, D1, D2 } = family(net, world);
  await sleep(60);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(S) && await rings(D1) && await rings(D2), 'ring all: the seat rings, and both standbys with a live page');
  ok(D1.alerts.some((x) => x.on && x.did === DIDS.carol) && D2.alerts.some((x) => x.on && x.did === DIDS.carol) && S.alerts.some((x) => x.on), 'ring all: each device\'s host rings (the alert seam), the caller named');
  ok(S.devSent.filter(([, c]) => c.msg?.typ === 'ring').map(([d]) => d).sort().join() === [DEV.d1, DEV.d2].sort().join()
    && S.devSent.every(([, c]) => c.msg?.typ !== 'ring' || JSON.stringify(c.msg) === JSON.stringify(C.sent.find((x) => x.typ === 'ring'))),
    'ring all: the seat forwards the ring as it came (padded, no address) to each live standby, once');
  ok(await until(() => state(C) === 'ringing') && C.sent.filter((x) => x.typ === 'ring').length === 1, '"Ringing…" to the caller, one ring sent');
  await sleep(150);
  await D1.phone.accept();
  ok(await until(() => state(C) === 'active' && state(D1) === 'active'), 'the first answer wins: the caller and that standby connected (media device to device)');
  const ans = S.sent.find((x) => x.typ === 'answer'), pcD1 = [...net.pcs].find((p) => p.type === 'answer');
  ok(ans && JSON.stringify(ans).length === PAD && fpIn(ans.sdp) === fpIn(D1.sent.find((x) => x.typ === 'answer')?.sdp) && fpIn(ans.sdp) === fpIn(pcD1?.local?.sdp ?? pcD1?.localDescription?.sdp ?? ans.sdp),
    'the answer goes to the caller from the seat (under its pairing), padded, carrying the answering standby\'s own DTLS fingerprint');
  ok(await until(() => state(D2) === 'ended' && D2.lines.at(-1)?.text === 'Answered on another device' && D2.phone.pc === null), 'the other standby stops: "Answered on another device", nothing gathered there', JSON.stringify(D2.lines));
  ok(S.alerts.some((x) => !x.on) && S.line.view() === null && S.phone.pc === null && S.line.current()?.on === DEV.d1, 'the seat stops ringing; its page shows nothing; the call is that standby\'s (the seat busy meanwhile)');
  ok(D2.alerts.some((x) => !x.on) && D2.got.some((x) => x.elsewhere === true && x.msg.typ === 'end'), 'the other standby\'s ring off: told by the seat (end, elsewhere)');
  const sigs = (H) => H.line.view()?.signals.filter((x) => x.typ === 'cands').length ?? 0;
  ok(C.sent.some((x) => x.typ === 'cands') && await until(() => sigs(D1) === C.sent.filter((x) => x.typ === 'cands').length && sigs(C) === D1.sent.filter((x) => x.typ === 'cands').length),
    'cands both ways through the seat: every batch the caller sent reached the standby, and every one it sent (late ones) the caller', `${sigs(D1)} ${sigs(C)} ${D1.sent.filter((x) => x.typ === 'cands').length}`);
  ok(C.stream?.id && D1.stream?.id && !D2.stream, 'audio between the caller and the answering standby only');
  // A restart (the caller's network changed): through the seat both ways, connected again.
  await sleep(200);
  const r0 = C.sent.filter((x) => x.typ === 'restart').length;
  net.fail();
  ok(await until(() => C.sent.filter((x) => x.typ === 'restart').length > r0, 1500) && await until(() => D1.line.view()?.signals.some((x) => x.typ === 'restart'), 1500), 'restart: the caller\'s fresh offer reaches the standby through the seat');
  ok(await until(() => !C.phone.view().reconnecting && !D1.phone.view().reconnecting && [...net.pcs].every((p) => p.iceConnectionState === 'connected'), 4000) && state(C) === 'active',
    'restart: the standby answers it through the seat; connected again');
  await sleep(1100);
  await D1.phone.hangup();
  ok(await until(() => state(C) === 'ended' && state(D1) === 'ended' && S.line.current() === null), 'end from the standby: through the seat to the caller; the seat\'s call over');
  ok(D1.lines.at(-1)?.text.startsWith('Call · 0:0') && C.lines.at(-1)?.text.startsWith('Call · 0:0') && S.lines.at(-1)?.text === 'Answered on another device' && S.lines.at(-1).call.state === 'elsewhere',
    'the lines: the call on the standby and the caller, "Answered on another device" at the seat', JSON.stringify([D1.lines.at(-1), S.lines.at(-1)]));
  // The caller hangs up a call a standby answered: the end goes on to it.
  await until(() => !C.phone.view().live && !D1.phone.view().live);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D2), 'again: the standbys ring');
  await D2.phone.accept();
  ok(await until(() => state(C) === 'active' && state(D2) === 'active') && await until(() => state(D1) === 'ended'), 'again: the other standby answers this time; the first stops');
  await C.phone.hangup();
  ok(await until(() => state(D2) === 'ended' && D2.phone.pc === null && S.line.current() === null), 'end from the caller: passed on to the standby; its connection closed');
  // A late answer (it crossed the winner's): that device is told the call is taken elsewhere, the caller hears one answer.
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1) && await rings(D2), 'a third ring');
  const nAns = S.sent.filter((x) => x.typ === 'answer').length;
  await Promise.all([D1.phone.accept(), D2.phone.accept()]);
  ok(await until(() => state(C) === 'active') && S.sent.filter((x) => x.typ === 'answer').length === nAns + 1, 'two answers at once: one goes to the caller');
  ok(await until(() => [D1, D2].filter((D) => state(D) === 'active').length === 1 && [D1, D2].filter((D) => state(D) === 'ended').length === 1), 'the other is ended at once (its connection closed)');
  await C.phone.hangup();
  await until(() => S.line.current() === null);
  stop(C, S, D1, D2);
}

// 10. Cancelled, declined on a standby, the seat with no page, no standby page live, standbys out.
{
  const net = fakeNet(), world = {}, C = host('carol', net, world), { S, D1, D2 } = family(net, world);
  await sleep(60);
  // The caller gives up before an answer: every device stops, a "Missed call" on each.
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1) && await rings(D2), 'cancel: ringing on both standbys');
  await C.phone.hangup();
  ok(await until(() => [S, D1, D2].every((H) => state(H) === 'ended' && H.lines.at(-1)?.text === 'Missed call')), 'cancel: the caller\'s end reaches every device ("Missed call" on each)');
  // Declined on one standby: declined for all (the caller hears "Declined"; the others say "Declined", by me).
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1) && await rings(D2), 'decline: ringing');
  await D2.phone.decline();
  ok(await until(() => C.lines.at(-1)?.text === 'Declined' && state(S) === 'ended' && state(D1) === 'ended'), 'decline on a standby: the caller hears declined; the seat and the other standby stop');
  ok(D1.lines.at(-1)?.text === 'Declined' && S.lines.at(-1)?.text === 'Declined' && D2.lines.at(-1)?.text === 'Declined', 'decline: "Declined" on every device', JSON.stringify([S.lines.at(-1), D1.lines.at(-1)]));
  // The seat's page gone (no poll): its ring stops after pageMs, the standbys ring on and one answers.
  S.offline = true;
  await sleep(MO.pageMs + 50);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1), 'the seat without a page: the standbys ring');
  await sleep(MO.pageMs + 200);
  ok(state(S) === 'incoming' && S.line.current()?.selfOut === 'unavailable' && S.alerts.at(-1)?.on === false && !C.sent.some((x) => x.typ === 'end' && x.reason === 'unavailable') && state(C) !== 'ended',
    'the seat without a page: it stops ringing, says nothing to the caller while a standby rings');
  await D1.phone.accept();
  ok(await until(() => state(C) === 'active' && state(D1) === 'active'), 'the seat without a page: a standby answers, connected');
  await D1.phone.hangup();
  await until(() => S.line.current() === null);
  // ... and every standby out too (no page there: their own Line says unavailable): the caller hears unavailable once.
  D1.offline = true; D2.offline = true;
  await sleep(MO.pageMs + 50);
  const u0 = world[DIDS.carol].lines.length;
  await sleep(600);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await until(() => C.lines.length > u0 && state(C) === 'ended' && C.line.view()?.reason === 'unavailable', 3000) && [S, D1, D2].every((H) => state(H) === 'ended'), 'no page anywhere: the caller hears unavailable (presence shared), every device ended', JSON.stringify([C.line.view(), state(S), state(D1), state(D2)]));
  S.offline = false; D1.offline = false; D2.offline = false;
  // A standby whose page stopped (its beacon false) and one never live: not rung, the seat alone rings.
  D1.beacon(false); D2.beacon(false);
  await sleep(50);
  await sleep(600);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(S), 'no standby page live: the seat rings');
  await sleep(200);
  ok(D1.line.view() === null && D2.line.view()?.state !== 'incoming' && !S.devSent.slice(-5).some(([, c]) => c.msg?.typ === 'ring' && c.msg.id === S.line.view().id), 'no standby page live: no ring forwarded, none rings', JSON.stringify(S.devSent.slice(-3).map(([d, c]) => [d, c.msg?.typ])));
  await C.phone.hangup();
  await until(() => state(S) === 'ended');
  stop(C, S, D1, D2);
}

// 10b. Only a live page is rung; a device not in the seat's list is not heard.
{
  const net = fakeNet(), world = {}, C = host('carol', net, world), { S, D1, D2 } = family(net, world, { live: ['d1'] });
  await sleep(60);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1) && await rings(S), 'one live standby page: it rings beside the seat');
  await sleep(200);
  ok(D2.line.view() === null && D2.alerts.length === 0 && D2.got.length === 0, 'the standby whose page never said it is live: not rung, nothing sent to it');
  const drop0 = S.line.dropped;
  S.line.device({ from: 'did:sigelo:zStranger', content: pageBeacon(true) });
  S.line.device({ from: DEV.d2, content: { v: 'sigelo-device/1', typ: 'call', contact: DIDS.carol, msg: { typ: 'answer', id: S.line.view().id, attempt: 1, sdp: SDP } } });
  ok(S.line.dropped === drop0 + 1 && state(S) === 'incoming' && !S.sent.some((x) => x.typ === 'answer') && await until(() => D2.got.some((x) => x.elsewhere === true)),
    'a beacon from a device not in the list: dropped; an answer from a device that was not rung: nothing goes to the caller, that device told the call is elsewhere');
  await C.phone.hangup();
  await until(() => state(S) === 'ended' && state(D1) === 'ended');
  stop(C, S, D1, D2);
}

// 10c. A backup-only device (role keep, design §5) is never rung: the seat's device list (device.mjs standbysOf, the
// carrier's mirror set) leaves it out, so its page beacon is dropped and a ring goes to the standby only.
{
  const net = fakeNet(), world = {}, C = host('carol', net, world), { S, D1, D2 } = family(net, world, { live: [] });
  const l = { devices: [{ name: 'd1', did: DEV.d1, rank: 'safe' }, { name: 'd2', did: DEV.d2, rank: 'safe', role: 'keep', mirror: false }] };
  S.line.devices = { ...S.line.devices, list: () => standbysOf(l, { here: DIDS.alice, paired: new Set(Object.values(DEV)) }).map((d) => d.did) };
  const drop0 = S.line.dropped;
  D1.beacon(true); D2.beacon(true);
  ok(S.line.dropped === drop0 + 1 && S.line.pages.has(DEV.d1) && !S.line.pages.has(DEV.d2), 'keep device: its page beacon is dropped at the seat (not in its device list); the standby\'s is taken');
  await sleep(60);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1) && await rings(S), 'keep device: a contact\'s ring rings the seat and the standby');
  await sleep(200);
  ok(D2.line.view() === null && D2.alerts.length === 0 && D2.got.length === 0 && !S.devSent.some(([d]) => d === DEV.d2), 'keep device: never rung, nothing of the call sent to it');
  await C.phone.hangup();
  await until(() => state(S) === 'ended' && state(D1) === 'ended');
  stop(C, S, D1, D2);
}

// 11. A call from a standby: the ring goes from the seat (the contact sees alice), the media device to device.
{
  const net = fakeNet(), world = {}, C = host('carol', net, world), { S, D1, D2 } = family(net, world);
  await sleep(60);
  const placed = await D1.phone.place(DIDS.carol);
  ok(placed.dir === 'out' && /^[0-9a-f]{32}$/.test(placed.id), 'a standby\'s Call: its Line starts the call');
  ok(await rings(C) && C.line.view().did === DIDS.alice && D2.line.view() === null, 'the contact rings, from alice (the seat sent the ring under its pairing); the other standby does not ring');
  const r = S.sent.find((x) => x.typ === 'ring');
  ok(r && JSON.stringify(r).length === PAD && !/candidate/.test(r.sdp) && r.id === placed.id && S.line.current()?.on === DEV.d1 && S.line.view() === null, 'the ring as it left the standby (padded, no address), the seat\'s call is that standby\'s, not on its page');
  ok(await until(() => state(D1) === 'ringing'), '"Ringing…" back to the standby through the seat');
  await C.phone.accept();
  ok(await until(() => state(C) === 'active' && state(D1) === 'active'), 'answered: the standby and the contact connected');
  ok(C.stream?.id && D1.stream?.id && S.phone.pc === null && !S.audio.length, 'audio between the standby and the contact; nothing at the seat (no audio mode there)');
  const sigs = (H) => H.line.view()?.signals.filter((x) => x.typ === 'cands').length ?? 0;
  ok(D1.sent.some((x) => x.typ === 'cands') && await until(() => sigs(C) === D1.sent.filter((x) => x.typ === 'cands').length && sigs(D1) === C.sent.filter((x) => x.typ === 'cands').length),
    'a standby\'s call: its cands reach the contact through the seat, and the contact\'s (late ones) reach it', `${sigs(C)} ${sigs(D1)}`);
  const r0 = D1.sent.filter((x) => x.typ === 'restart').length;
  D1.phone.networkChanged();
  ok(await until(() => D1.sent.filter((x) => x.typ === 'restart').length === r0 + 1, 1500) && await until(() => C.line.view()?.signals.some((x) => x.typ === 'restart'), 1500)
    && await until(() => !D1.phone.view().reconnecting && [...net.pcs].every((p) => p.iceConnectionState === 'connected'), 4000), 'a standby\'s call: its restart through the seat, answered, connected again');
  // Busy at the seat while it lasts: a call from the seat's own page, or another standby's, is refused.
  ok(await failure(() => S.line.start(C.contacts[DIDS.alice] ?? { did: DIDS.carol, name: 'carol' }, SDP)) === 'call_busy', 'the seat is busy while a standby\'s call lasts');
  await C.phone.hangup();
  ok(await until(() => state(D1) === 'ended' && S.line.current() === null), 'the contact hangs up: the end reaches the standby; the seat\'s call over');
  ok(S.lines.at(-1)?.text === 'Call on another device' && S.lines.at(-1).dir === 'out' && D1.lines.at(-1)?.text.startsWith('Call · '), 'the lines: "Call on another device" at the seat, the call on the standby', JSON.stringify(S.lines.at(-1)));
  // Cancelled from the standby before an answer.
  await idle(C, S, D1, D2); await D2.phone.place(DIDS.carol);
  ok(await rings(C), 'a call from the other standby rings');
  await D2.phone.hangup();
  ok(await until(() => C.lines.at(-1)?.text === 'Missed call' && D2.lines.at(-1)?.text === 'Cancelled' && S.line.current() === null), 'cancelled on the standby: a missed call there, "Cancelled" here, the seat free');
  stop(C, S, D1, D2);
}

// 12. The seat alone, as before: a Line given `devices` but no live standby page sends, schedules and says exactly what the
// Line without them does (the same ring, a fake clock and fake timers on both: every message, chat line, alert and timer).
{
  const run = async (devices) => {
    let t = 1_800_000_000_000;
    const timers = [], log = [];
    const T = { setTimeout: (f, ms) => { timers.push({ f, ms, at: t }); log.push(['timer', ms]); return timers.length; }, clearTimeout: (i) => { log.push(['clear', i]); } };
    const L = new Line({ send: async (to, content) => { log.push(['send', to, JSON.stringify(content)]); return { status: 'sent' }; }, contact: (d) => ({ did: d, name: 'carol', presence: 'allow' }), allowed: () => true,
      shares: () => true, me: () => DIDS.alice, line: (l) => log.push(['line', JSON.stringify(l)]), alert: (x) => log.push(['alert', JSON.stringify(x)]), audio: (x) => log.push(['audio', JSON.stringify(x)]),
      changed: () => log.push(['changed']), now: () => t, timers: T, ...(devices && { devices }), o: FAST });
    const id1 = 'c1'.repeat(16), id2 = 'c2'.repeat(16), id3 = 'c3'.repeat(16);
    const ringOf = (id) => padded({ typ: 'ring', id, attempt: 1, sdp: SDP, exp: Math.floor(t / 1000) + 50, text: OLD_TEXT });
    // A ring with a page: accepted, candidates, a restart, ended by the caller.
    L.view({ rtc: true });
    L.receive({ from: DIDS.carol, content: ringOf(id1) });
    log.push(['view', JSON.stringify(L.view())]);
    await L.accept(id1, SDP);
    L.receive({ from: DIDS.carol, content: { typ: 'cands', id: id1, attempt: 1, cands: ['candidate:1 1 udp 1 192.0.2.1 5000 typ host'] } });
    await L.cands(id1, 1, ['candidate:2 1 udp 1 198.51.100.1 5000 typ host']);
    L.connected(id1);
    L.receive({ from: DIDS.carol, content: padded({ typ: 'restart', id: id1, attempt: 2, sdp: SDP }) });
    await L.accept(id1, SDP, 2);
    t += 5000;
    L.receive({ from: DIDS.carol, content: { typ: 'end', id: id1, reason: 'hangup' } });
    log.push(['view', JSON.stringify(L.view())]);
    // A ring with no page: unavailable after pageMs; a declined one; an outgoing call answered and hung up.
    t += 60_000;
    L.receive({ from: DIDS.carol, content: ringOf(id2) });
    for (const x of timers.splice(0).sort((a, b) => a.at + a.ms - (b.at + b.ms))) { t = Math.max(t, x.at + x.ms); x.f(); }
    L.view({ rtc: true });
    L.receive({ from: DIDS.carol, content: ringOf(id3) });
    await L.decline(id3);
    const out = await L.start({ did: DIDS.carol, name: 'carol' }, SDP);
    L.receive({ from: DIDS.carol, content: { typ: 'ringing', id: out.id } });
    L.receive({ from: DIDS.carol, content: padded({ typ: 'answer', id: out.id, attempt: 1, sdp: SDP }) });
    await L.end(out.id);
    for (const x of timers.splice(0)) x.f();
    // The call ids of the outgoing call are random: compared by position.
    return log.map((e) => e.map((v) => (typeof v === 'string' ? v.replaceAll(out.id, '<out>') : v)));
  };
  const before = await run(null), withDevices = await run({ list: () => Object.values(DEV), send: () => { throw new Error('nothing goes to a device'); } });
  const differ = before.findIndex((e, i) => JSON.stringify(e) !== JSON.stringify(withDevices[i]));
  ok(before.length > 40 && before.length === withDevices.length && differ === -1, `the seat alone: given its standbys but none live, every message, line, alert, view and timer the same as a single device's (${before.length} events)`,
    differ === -1 ? before.length : `${JSON.stringify(before[differ])} vs ${JSON.stringify(withDevices[differ])}`);
  ok(before.some((e) => e[0] === 'send' && e[2].includes('"unavailable"')) && before.some((e) => e[0] === 'send' && e[2].includes('"answer"')) && before.some((e) => e[0] === 'send' && e[2].includes('"declined"'))
    && before.some((e) => e[0] === 'send' && e[2].includes('"typ":"ring"')) && before.filter((e) => e[0] === 'timer').length >= 4,
    'the seat alone: the run covers an answer, unavailable, a decline, an outgoing call and their timers');
}

// 13. "Ring this device for calls" off (the host's rings() false; a standby also stops its page beacon, page.mjs): that
// device takes no part in incoming rings; the others ring; the signalling still passes the seat; calls out work.
{
  const net = fakeNet(), world = {}, C = host('carol', net, world), { S, D1, D2 } = family(net, world);
  await sleep(60);
  // A standby off: its beacon false (page.mjs, at the switch), so the seat forwards it no ring; the seat and the other ring.
  D1.line.rings = () => false; D1.beacon(false);
  const g0 = D1.got.length, a0 = D1.alerts.length;
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(S) && await rings(D2), 'ring off on a standby: the seat and the other standby ring');
  await sleep(200);
  const id13 = S.line.view()?.id;
  ok(D1.line.view() === null && D1.got.length === g0 && D1.alerts.length === a0 && !S.devSent.some(([d, c]) => d === DEV.d1 && c.msg?.id === id13), 'ring off on a standby: no ring forwarded to it, nothing rings or shows there');
  await D2.phone.accept();
  ok(await until(() => state(C) === 'active' && state(D2) === 'active'), 'ring off on a standby: the other standby answers, connected');
  await C.phone.hangup();
  ok(await until(() => state(D2) === 'ended' && S.line.current() === null), 'ring off on a standby: ended');
  // A ring that still reaches it (sent before its beacon false arrived): nothing sounds or shows there either.
  D1.beacon(true);
  await sleep(200);
  const a1 = D1.alerts.length;
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D2) && await until(() => D1.got.some((x) => x.msg?.typ === 'ring' && x.msg.id === S.line.view()?.id)), 'a ring that reached a standby with ring off anyway: the others ring');
  await sleep(150);
  ok(D1.line.view() === null && D1.alerts.length === a1 && D1.phone.call === null && D1.line.current()?.selfOut === 'off', 'that standby: no alert, no screen');
  await C.phone.hangup();
  ok(await until(() => state(D2) === 'ended' && D1.line.current() === null && D1.lines.at(-1)?.text === 'Missed call'), 'the caller\'s end reaches it: "Missed call" there');
  D1.line.rings = () => true;
  // The seat off: no ring there (no alert, no screen), its standbys rung, the first answer wins, the signalling through it.
  S.line.rings = () => false;
  const sa = S.alerts.length;
  await sleep(200);
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1) && await rings(D2), 'ring off on the seat: both standbys ring');
  ok(await until(() => state(C) === 'ringing'), 'ring off on the seat: the caller hears "Ringing…" as before');
  await sleep(150);
  ok(S.alerts.length === sa && S.line.view() === null && S.phone.call?.id !== S.line.current()?.id && S.phone.call?.state !== 'incoming' && S.line.current()?.selfOut === 'off', 'ring off on the seat: no alert, no call screen there (GET /api/calls null)', JSON.stringify([S.alerts.slice(sa), S.line.view(), S.phone.call?.state, S.line.current()?.selfOut]));
  await D2.phone.accept();
  ok(await until(() => state(C) === 'active' && state(D2) === 'active') && await until(() => state(D1) === 'ended'), 'ring off on the seat: the first answer wins, connected through its signalling; the other standby stops');
  ok(S.alerts.length === sa && S.line.view() === null && S.line.current()?.on === DEV.d2, 'ring off on the seat: still nothing there; the call is that standby\'s');
  await C.phone.hangup();
  ok(await until(() => state(D2) === 'ended' && S.line.current() === null) && S.lines.at(-1)?.text === 'Answered on another device', 'ring off on the seat: ended; "Answered on another device" there');
  // The seat off, a standby declines: declined for all, as before.
  await idle(C, S, D1, D2); await C.phone.place(DIDS.alice);
  ok(await rings(D1) && await rings(D2), 'ring off on the seat: ringing again');
  await D1.phone.decline();
  ok(await until(() => C.lines.at(-1)?.text === 'Declined' && S.line.current() === null && state(D2) === 'ended'), 'ring off on the seat: a standby declines, the caller hears declined');
  // Calls out from a device with ring off: the seat's own, and a standby's through the seat.
  await idle(C, S, D1, D2); await S.phone.place(DIDS.carol);
  ok(await rings(C), 'ring off on the seat: it calls out, the contact rings');
  await C.phone.accept();
  ok(await until(() => state(C) === 'active' && state(S) === 'active'), 'ring off on the seat: its outgoing call connects');
  await S.phone.hangup();
  await until(() => state(C) === 'ended' && state(S) === 'ended');
  D1.line.rings = () => false;
  await idle(C, S, D1, D2); await D1.phone.place(DIDS.carol);
  ok(await rings(C), 'ring off on a standby: it calls out through the seat, the contact rings');
  await C.phone.accept();
  ok(await until(() => state(C) === 'active' && state(D1) === 'active'), 'ring off on a standby: its outgoing call connects');
  await D1.phone.hangup();
  await until(() => state(C) === 'ended' && S.line.current() === null);
  stop(C, S, D1, D2);
}

// 13b. The seat off and no standby page live (or a single device off): the caller sees what an unanswered ring gives,
// "Ringing…" then "No answer" at its own RING_S, the same timing as a ringing seat nobody answers; "Missed call" here.
{
  const outcome = async (off) => {
    const net = fakeNet(), world = {}, C = host('carol', net, world), { S, D1, D2 } = family(net, world, { live: [] });
    S.line.rings = () => !off;
    await sleep(60);
    await idle(C, S, D1, D2);
    const t0 = Date.now(), a0 = S.alerts.length;
    await C.phone.place(DIDS.alice);
    const rang = await until(() => state(C) === 'ringing');
    await until(() => state(C) === 'ended', 5000);
    const r = { rang, ms: Date.now() - t0, reason: C.line.view()?.reason ?? C.lines.at(-1)?.call?.state, text: C.lines.at(-1)?.text, alerts: S.alerts.slice(a0).filter((x) => x.on).length,
      shown: S.states.some((v) => v?.call?.dir === 'in') };
    await until(() => state(S) === 'ended' || S.line.current() === null);
    r.here = S.lines.at(-1)?.text;
    stop(C, S, D1, D2);
    return r;
  };
  const on = await outcome(false), off = await outcome(true);
  ok(on.rang && off.rang && on.text === 'No answer' && off.text === 'No answer' && Math.abs(on.ms - off.ms) < 400 && off.ms >= FAST.ringS * 1000 - 50,
    'ring off with no other device live: the caller hears "Ringing…" then "No answer" at its RING_S, as for a ring nobody answers', JSON.stringify([on, off]));
  ok(on.alerts === 1 && off.alerts === 0 && off.here === 'Missed call' && on.here === 'Missed call', 'ring off with no other device live: nothing rang there, a "Missed call" line as before', JSON.stringify([on, off]));
}

// Fable #7 (signalling bookkeeping only): a contact allowed to ring flooded `cands` for its own call: every distinct batch was
// kept in call.signals and every view (the page polls GET /api/calls every 500 ms) returned all of them. Kept: BATCHES_MAX per
// attempt (the rest dropped, counted); a view given what the page applied (after=<id>.<a>.<v>) has only what is newer.
{
  const net = fakeNet(), RS = (await new net.RTC({}).createOffer()).sdp;
  const A = 'did:sigelo:zAAAAAAAAAAAAA', ME = 'did:sigelo:zMMMMMMMMMMMMMM', id = 'cd'.repeat(16);
  const line = new Line({ send: async () => ({}), contact: (d) => (d === A ? { did: A, name: 'A' } : null), allowed: () => true, shares: () => false, me: () => ME, line: () => {} });
  line.view({ rtc: true });
  line.receive({ from: A, content: padded({ typ: 'ring', id, attempt: 1, sdp: RS, exp: Math.floor(Date.now() / 1000) + 60, text: OLD_TEXT }) });
  const d0 = line.dropped;
  for (let i = 0; i < 300; i++) line.receive({ from: A, content: { typ: 'cands', id, attempt: 1, cands: [`candidate:${i} 1 udp 1 192.0.2.1 ${1000 + i} typ host`] } });
  const v = line.view({ rtc: true });
  ok(v.state === 'incoming' && v.signals.length === BATCHES_MAX && line.dropped - d0 === 300 - BATCHES_MAX,
    `a contact's flood of candidate batches for one attempt: ${BATCHES_MAX} kept, the rest dropped and counted`, JSON.stringify([v.signals.length, line.dropped - d0]));
  const last = v.signals.at(-1).n, some = line.view({ rtc: true, after: { id, a: last - 3, v: 0 } }), other = line.view({ rtc: true, after: { id: 'ef'.repeat(16), a: last, v: last } });
  ok(some.signals.length === 3 && some.signals.every((x) => x.n > last - 3) && other.signals.length === BATCHES_MAX && some.state === 'incoming',
    'a view after what the page applied of this call: only the newer signals; another call\'s id: all of them', JSON.stringify([some.signals.length, other.signals.length]));
  // A video signal the page's video has not applied is in the view even when its audio passed it (after.v).
  const R = callRoutes({ line, contactOf: () => null, callable: () => true, stun: () => [] });
  const q = (x) => ({ get: (k) => ({ rtc: '1', after: x })[k] ?? null });
  const r1 = R['GET /api/calls'](null, q(`${id}.${last - 1}.0`)), r2 = R['GET /api/calls'](null, q('nonsense')), r3 = R['GET /api/calls'](null, q(`${id}.${last}.${last}`));
  ok(r1.call.signals.length === 1 && r2.call.signals.length === BATCHES_MAX && r3.call.signals.length === 0 && VIDEO_TYPS.includes('vcands'),
    'GET /api/calls?after=<id>.<a>.<v>: read as the page\'s applied; malformed: every signal', JSON.stringify([r1.call.signals.length, r2.call.signals.length, r3.call.signals.length]));
}

// ================================================================ two carriers: the label kept apart
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): SKIP the carrier part, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(0);
}
{
  const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
  const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
  const { Carrier, CALL_SEND, pathsFor } = await import('./carrier.mjs');
  const require_ = (await import('node:module')).createRequire(import.meta.url);
  const HOST = 'relay.test', dir = mkdtempSync(join(tmpdir(), 'sigelo-call-'));
  const TURN_SECRET = 'f0'.repeat(32);
  const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1, turnSecret: TURN_SECRET,
    log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
  const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
  const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-call-test/0 ${l}`).digest());
  const agent = (label) => {
    const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) });
    const a = { did: k.did, events: [] }, bundle = { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] };
    a.c = new Carrier({ identity: () => ({ secret: k.secret, bundle }), ...pathsFor(join(dir, `${label}.local.json`)), relay: HOST, endpoints, keep: true, backoff: [100, 400], retentionDays: 7, onEvent: (e) => a.events.push(e) });
    return a;
  };
  const A = agent('alice'), B = agent('bob');
  try {
    const inv = await A.c.invite({ name: 'bob' });
    await B.c.accept(inv.code, { name: 'alice', wait: 0.3 });
    await A.c.inbox(); await B.c.inbox(); await A.c.inbox();
    await A.c.start(); await B.c.start();
    ok(await failure(() => A.c.send('bob', { typ: 'ringing', id: ID }, { label: CALL_LABEL })) === 'body', 'sigelo-call/0 without CALL_SEND: refused (the calls\' own label)');
    const r = await A.c.send('bob', ring, { label: CALL_LABEL, internal: CALL_SEND });
    ok(r.status === 'sent', 'with CALL_SEND: sent', JSON.stringify(r));
    ok(await until(() => B.events.some((e) => e.type === 'call'), 20000), 'a `call` event at the callee');
    const ev = B.events.find((e) => e.type === 'call');
    ok(ev.from === A.did && ev.content === undefined, 'the event names the sender, without the content');
    // The state file holds no call signalling (no SDP: addresses, the DTLS fingerprint), before or after it is taken.
    const stateOf = () => { const { readFileSync, existsSync } = require_('node:fs'); return existsSync(B.c.statePath) ? readFileSync(B.c.statePath, 'utf8') : ''; };
    const s0 = stateOf();
    ok(s0.length > 0 && !/a=candidate|fingerprint|"calls"/.test(s0) && !s0.includes(ID), 'the callee\'s state file: no call message (no candidate, no fingerprint, no call id) while it waits to be taken');
    const took = B.c.takeCalls(), sorted = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()));
    ok(took.length === 1 && took[0].from === A.did && sorted(took[0].content) === sorted(ring) && B.c.takeCalls().length === 0, 'takeCalls(): the message, once');
    ok(!(await B.c.inbox()).messages.some((m) => m.label === CALL_LABEL) && !B.c.history({ since: 0 }).messages.some((m) => m.label === CALL_LABEL), 'never in inbox() nor the log');
    ok(!/a=candidate|fingerprint|"calls"/.test(stateOf()) && !stateOf().includes(ID), 'nor in the state file after it was taken');
    // TURN (relay/turn.mjs): the carrier asks its own relay over the session; the credential is coturn's for that secret.
    const { createHmac } = await import('node:crypto');
    const t1 = await A.c.turnServer();
    ok(t1 && t1.urls.join() === 'turn:relay.test:3478?transport=udp,turn:relay.test:3478?transport=tcp' && t1.credential === createHmac('sha1', TURN_SECRET).update(t1.username).digest('base64')
      && /^\d+:[A-Za-z0-9_-]{16}$/.test(t1.username) && t1.exp > Date.now() / 1000 + 3000, 'carrier.turnServer(): the relay\'s TURN URIs and a credential coturn accepts for its secret (base64 HMAC-SHA1 of "<exp>:<tag>")', JSON.stringify(t1));
    const t2 = await A.c.turnServer();
    ok(t2.username === t1.username && !A.events.some((e) => e.type === 'notice' && e.code === 'turn'), 'asked again: the same credential, kept (no notice event)');
    const tb = await B.c.turnServer();
    ok(tb && tb.username !== t1.username, 'another identity: another username');
  } finally {
    await A.c.stop().catch(() => {}); await B.c.stop().catch(() => {});
    await relay.close?.(); rmSync(dir, { recursive: true, force: true });
  }
}
report();
console.log(`ALL PASS (${count})`);
process.exit(0);
