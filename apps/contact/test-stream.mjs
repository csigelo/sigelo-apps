// SPDX-License-Identifier: AGPL-3.0-only
// A paid live stream to a handful of viewers (stream.mjs; design/video-sale.md §2b): a listing of format "stream" (minutes,
// window, 2 to 6 viewers, a price per viewer), sold as a service like any other; the order past the last seat refused
// "Full"; each paid viewer a seat (session.mjs `ready`); Go live: the camera and microphone captured once, a send-only
// connection per viewer over the fake peer (test-fake-rtc.mjs), each viewer's answer receive-only; the messages checked
// exactly (sigelo-stream/0: offer, answer, ice, end); a viewer leaving; End (each seat's seconds told and the seat closed);
// the chat line (an ordinary message to the seller); the camera busy with a call; a ring while live answered busy.
//   node apps/contact/test-stream.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keygen } from 'sigelo';
import * as C from './catalog.mjs';
import * as SS from './session.mjs';
import * as ST from './stream.mjs';
import { fakeNet, withVideo } from './test-fake-rtc.mjs';
import { makeWorld } from './fixtures/deals-world.mjs';

let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await sleep(10); } return false; };
setTimeout(() => { console.log(`FAIL the run did not finish in 120 s (${count} checks so far)`); for (const f of fails) console.log('FAIL ' + f); process.exit(1); }, 120000).unref();
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-stream-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}

// ---- the listing kind
const LIVE = { id: 'live1', kind: 'offer', cat: 'unspsc:86130000', title: 'Live class, 30 min', gross: '1500', vat_rate: 19, unit: 'task', settle: ['prepay'], format: 'stream', stream: { minutes: 30, window_days: 7, viewers: 6, refund: 'pro_rata' } };
const entryOk = (e) => checkOf(() => C.checkEntry(e));
ok(C.FORMATS.includes('stream') && entryOk(LIVE) === 'accepted' && JSON.stringify(C.checkEntry(LIVE).stream) === '{"minutes":30,"window_days":7,"viewers":6,"refund":"pro_rata"}', 'catalog: format "stream" with minutes, window, viewers, refund; the price a viewer\'s');
for (const [e, why] of [[{ ...LIVE, stream: { ...LIVE.stream, viewers: 7 } }, '7 viewers'], [{ ...LIVE, stream: { ...LIVE.stream, viewers: 1 } }, '1 viewer'], [{ ...LIVE, stream: { minutes: 30, window_days: 7, refund: 'pro_rata' } }, 'no viewers'],
  [{ ...LIVE, unit: 'hour' }, 'unit hour'], [{ ...LIVE, settle: ['on_delivery'] }, 'paid on delivery'], [{ ...LIVE, session: { minutes: 30, window_days: 7, refund: 'pro_rata' } }, 'a session beside it'], [{ ...LIVE, format: 'session' }, 'stream on a session']]) {
  ok(entryOk(e) !== 'accepted', `catalog: a stream refused with ${why}`, entryOk(e));
}

// ---- the messages
const net0 = withVideo(fakeNet()), pc0 = new net0.RTC({});
pc0.addTransceiver('video', { direction: 'sendonly' });
const OFFER = (await pc0.createOffer()).sdp;
const pc1 = new net0.RTC({});
await pc1.setRemoteDescription({ type: 'offer', sdp: OFFER });
const ANSWER = (await pc1.createAnswer()).sdp;
const SID = 'ab'.repeat(16), SEAT = 'cd'.repeat(8);
ok(ST.STREAM_LABEL === 'sigelo-stream/0' && ST.TYPS.join() === 'offer,answer,ice,end' && ST.MAX_VIEWERS === 6, 'the label sigelo-stream/0, four typs, six viewers at most');
const off = ST.padded({ typ: 'offer', stream: SID, session: SEAT, sdp: OFFER });
ok(JSON.stringify(off).length === ST.SPAD && checkOf(() => ST.checkStream(off)) === 'accepted' && checkOf(() => ST.checkStream(ST.padded({ typ: 'answer', stream: SID, sdp: ANSWER }))) === 'accepted',
  'offer and answer padded to 16 KiB, accepted (the offer send-only, the answer receive-only)');
for (const [x, why] of [[{ ...off, extra: 1 }, 'an extra member'], [{ typ: 'offer', stream: SID, session: SEAT, sdp: ANSWER }, 'an offer receive-only'], [{ typ: 'answer', stream: SID, sdp: OFFER }, 'an answer that sends'],
  [{ typ: 'offer', stream: SID, session: SEAT, sdp: OFFER.replace('a=sendonly', 'a=sendrecv') }, 'a two-way offer'], [{ typ: 'offer', stream: SID, session: SEAT, sdp: OFFER.replace('m=video', 'm=application') }, 'a data channel'],
  [{ typ: 'offer', stream: SID, session: SEAT, sdp: OFFER.replace(/^a=fingerprint:.*$/m, '') }, 'no fingerprint'], [{ typ: 'end', stream: SID, reason: 'bored' }, 'an unknown reason'], [{ typ: 'ice', stream: SID, cands: [] }, 'no candidate'],
  [{ typ: 'end', stream: 'AB'.repeat(16), reason: 'left' }, 'a stream id in capitals'], [{ typ: 'hello', stream: SID }, 'an unknown typ']]) {
  ok(checkOf(() => ST.checkStream(x)) !== 'accepted', `refused: ${why}`, checkOf(() => ST.checkStream(x)));
}

// ---- seven buyers, six seats
const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sigelo-stream-'));
try {
  let nowS = Math.floor(Date.now() / 1000);
  const W = makeWorld({ dir, clock: () => nowS });
  const seller = agent('ana'), buyers = ['ben', 'cy', 'dee', 'eli', 'fay', 'gus', 'hal'].map(agent);
  const SW = W.add(seller, { entries: [LIVE] }), BWs = buyers.map((b) => W.add(b));
  const recOf = (id) => Object.values(SW.D.read().invoices).filter((r) => r.order === id).at(-1);
  const net = withVideo(fakeNet()), state = { busy: false };
  const sent = [];
  /** A member's engines: sessions, the stream host (its messages through the world), the routes the pages call. */
  const engines = (x) => {
    x.S = SS.makeSessions({ carrier: x.carrier, deals: x.D, clock: () => nowS });
    x.T = ST.makeStreams({ send: (to, content) => { sent.push(content); return x.carrier.send(to, content, { label: ST.STREAM_LABEL }); }, sessions: x.S, deals: x.D, nameOf: (d) => [seller, ...buyers].find((a) => a.did === d)?.label ?? null,
      stun: () => ['relay.test:3478'], turn: async () => null, busy: () => x === SW && state.busy });
    x.engines = { [SS.SESSION_LABEL]: x.S, [ST.STREAM_LABEL]: x.T };
    x.chat = [];
    const routes = { ...ST.streamRoutes({ T: x.T }), 'POST /api/send': (b) => { x.chat.push(b); return { sent: true }; } };
    x.api = async (m, p, b) => { const u = new URL(p, 'http://x'), f = routes[`${m} ${u.pathname}`]; if (!f) throw Object.assign(new Error(`no ${m} ${p}`), { check: 'route' }); return JSON.parse(JSON.stringify(await f(JSON.parse(JSON.stringify(b ?? {})), u.searchParams))); };
  };
  for (const x of [SW, ...BWs]) engines(x);
  const pumping = setInterval(() => void W.pump(), 5);
  const orders = [];
  for (const [i, B] of BWs.entries()) {
    const o = await B.D.order({ to: seller.did, lines: [{ entry: 'live1', qty: 1 }], settle: 'prepay', draft: false }); await W.pump();
    orders.push(o.id);
    if (B.D.view(o.id).state === 'refused') continue;
    await B.D.sign(o.id); await W.pump();
    if (i < 6) { await SW.D.paid(recOf(o.id).invoice.id, { method: 'transfer', ref: `SEPA ${i}` }); await W.pump(); }
  }
  const v7 = BWs[6].D.view(orders[6]);
  ok(BWs.slice(0, 6).every((B, i) => B.D.view(orders[i]).gate?.kind === 'stream' && B.D.view(orders[i]).gate.open && B.D.view(orders[i]).ag.body.deliverable.viewers === 6) && v7.state === 'refused' && v7.why === 'Full',
    'six seats sold and paid (the agreement names the stream: minutes, window, 6 viewers); the seventh order refused "Full"', JSON.stringify([v7.state, v7.why]));
  await SW.S.tick(); await W.pump();
  ok(BWs.slice(0, 6).every((B, i) => B.S.list({ order: orders[i] }).sessions[0]?.kind === 'stream' && B.S.list({ order: orders[i] }).sessions[0].state === 'ready'), 'each paying viewer gets ready: a seat (kind stream)');
  ok(await failure(() => SW.S.start(orders[0])) === 'session_state', 'a stream\'s seat is never rung (Start session is a session\'s)');

  // ---- the camera busy with a call
  state.busy = true;
  const media = { n: 0 };
  const capture = async () => { media.n++; const a = (await net.media()).getAudioTracks()[0], cam = await net.camera('user'), v = cam.getVideoTracks()[0]; return { id: 'local', getTracks: () => [a, v], getAudioTracks: () => [a], getVideoTracks: () => [v] }; };
  const PO = { gatherMs: 80 };
  const Bc = new ST.Broadcast({ api: SW.api, RTC: net.RTC, media: capture, o: PO });
  await Bc.start(orders[0]);
  ok(Bc.view().phase === 'failed' && Bc.view().error?.check === 'camera_busy' && Bc.view().error.message === ST.CAMERA_BUSY && media.n === 0 && net.pcs.size === 0, 'Go live with a call going on: "The camera is busy…", nothing captured, no connection', JSON.stringify(Bc.view()));
  state.busy = false;

  // ---- Go live: one capture, one send-only connection per seat
  const B = new ST.Broadcast({ api: SW.api, RTC: net.RTC, media: capture, o: PO });
  await B.start(orders[0]);
  ok(B.view().phase === 'live' && B.view().seats === 6 && media.n === 1 && net.pcs.size === 6, `Go live: the camera and microphone captured once, six connections (${net.pcs.size})`, JSON.stringify(B.view()));
  const mine = [...net.pcs];
  ok(mine.every((p) => p.transceivers.length === 2 && p.transceivers.every((t) => t.direction === 'sendonly')) && new Set(mine.flatMap((p) => p.transceivers.map((t) => t.kind))).size === 2,
    'each connection send-only, the same two tracks (one capture) on each');
  await until(() => BWs.slice(0, 6).every((x) => x.T.view().watching.length === 1));
  ok(sent.filter((x) => x.typ === 'offer').length === 6 && BWs.slice(0, 6).every((x, i) => x.T.view().watching[0]?.session === x.S.list({ order: orders[i] }).sessions[0].session && x.T.view().watching[0].state === 'offer'),
    'each viewer gets an offer for its own seat');
  ok(BWs[6].T.view().watching.length === 0, 'the buyer refused "Full" gets none');
  // An offer for no seat of mine: dropped.
  W.queue.push({ to: BWs[6].a.did, m: { from: seller.did, name: 'ana', label: ST.STREAM_LABEL, content: ST.padded({ typ: 'offer', stream: SID, session: SEAT, sdp: OFFER }) } }); await W.pump();
  ok(BWs[6].T.view().watching.length === 0, 'an offer for no paid seat: dropped');
  // ---- five viewers watch, receive-only
  const streams = new Map(), Ws = BWs.slice(0, 5).map((x, i) => new ST.Watch({ api: x.api, RTC: net.RTC, onStream: (s) => streams.set(i, s), o: PO }));
  const id = B.view().stream;
  await Promise.all(Ws.map((w) => w.join(id)));
  const tickAll = async () => { await B.tick(); for (const w of Ws) await w.tick(); };
  ok(await until(async () => { await tickAll(); return B.view().watching === 5 && Ws.every((w) => w.view().connected); }), `five viewers connected (${B.view().watching})`, JSON.stringify(B.view()));
  const theirs = [...net.pcs].filter((p) => !mine.includes(p));
  ok(theirs.length === 5 && theirs.every((p) => p.transceivers.every((t) => t.direction === 'recvonly') && p.senders.length === 0) && [...streams.values()].every((s) => s?.video), 'each viewer receive-only, nothing sent back; the video shown');
  ok(sent.filter((x) => x.typ === 'answer').every((x) => /a=recvonly/.test(x.sdp) && !/a=send/.test(x.sdp)), 'the answers say recvonly');
  ok(SW.T.active() && BWs[0].T.active() && !BWs[5].T.active(), 'live: the seller, and a viewer watching (a ring there is answered busy); a seat not watching is not');
  // ---- the chat line: an ordinary message to the seller
  await Ws[0].chat('Can you show the left hand again?');
  ok(JSON.stringify(BWs[0].chat.at(-1)) === JSON.stringify({ to: seller.did, text: 'Can you show the left hand again?' }), 'the chat line: POST /api/send to the seller, an ordinary message (no group)');
  // ---- mute
  B.mute(true);
  ok(B.view().muted && B.tracks().find((t) => t.kind === 'audio').enabled === false && B.tracks().find((t) => t.kind === 'video').enabled === true, 'Mute: the microphone off for every viewer, the camera on');
  B.mute(false);
  // ---- a viewer leaves
  await sleep(1100);
  await Ws[4].leave();
  ok(await until(async () => { await tickAll(); return B.view().watching === 4 && B.view().viewers.find((v) => v.did === buyers[4].did)?.state === 'left'; }), 'a viewer leaves: the seller sees four watching, that one "left"', JSON.stringify(B.view().viewers));
  ok(sent.some((x) => x.typ === 'end' && x.reason === 'left') && BWs[4].S.list({ order: orders[4] }).sessions[0].used_s >= 1, 'Leave: end {left} to the seller; the viewer\'s seconds counted on its seat (used)');
  // ---- End
  await sleep(200);
  await B.end();
  ok(B.view().phase === 'ended' && mine.every((p) => p.closed) && B.tracks().length === 0, 'End: every connection closed, the camera let go');
  ok(await until(async () => { for (const w of Ws.slice(0, 4)) await w.tick(); return Ws.slice(0, 4).every((w) => w.view().phase === 'ended' && w.view().reason === 'ended'); }), 'the viewers: "The stream ended" (end {ended})');
  await W.pump();
  const seats = BWs.slice(0, 6).map((x, i) => SW.S.list({ order: orders[i] }).sessions[0]);
  ok(seats.slice(0, 5).every((x) => x.state === 'closed' && x.closed.reason === 'done' && x.used_s >= 1) && seats[5].state === 'ready' && seats[5].used_s === 0,
    'End: each watching seat\'s seconds counted (used) and closed done; the seat never watched left open', JSON.stringify(seats.map((x) => [x.state, x.used_s])));
  ok(BWs.slice(0, 5).every((x, i) => x.S.list({ order: orders[i] }).sessions[0].state === 'closed') && !SW.T.active(), 'the viewers\' seats closed too; nothing live');
  ok(!sent.some((x) => /^sigelo-call/.test(String(x.typ))) && sent.every((x) => ST.TYPS.includes(x.typ)), 'the stream sends only its own messages: no call message');
  // ---- more seats than a stream takes (not sold so by this app): the seventh is told it is full
  const seven = Array.from({ length: 7 }, (_, i) => ({ session: String(i).padStart(16, '0'), role: 'seller', kind: 'stream', state: 'ready', until: nowS + 60, peer: `did:sigelo:zV${i}`, name: `v${i}`, order: 'o'.repeat(16), minutes: 30 }));
  const out = [];
  const T7 = ST.makeStreams({ send: (to, c) => { out.push([to, c]); }, sessions: { list: () => ({ sessions: seven }) }, deals: { view: () => ({ ag: { body: { entry: 'live1' } } }) } });
  const v = await T7.live('o'.repeat(16));
  ok(v.mine.seats === 6 && out.length === 1 && out[0][0] === 'did:sigelo:zV6' && out[0][1].reason === 'full', 'a seventh seat: not offered, told "full"');
  clearInterval(pumping);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
