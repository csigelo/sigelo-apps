// SPDX-License-Identifier: AGPL-3.0-only
// The call-path fence (design/video-sale.md §6): a paid session's call goes through the ordinary call (call.mjs, untouched)
// and changes nothing it sends. Two hosts' Lines and pages' Phones over the fake peer (test-fake-rtc.mjs), wired as
// page.mjs wires them (the Line's changed and line hooks read by the session engine, session.mjs): a plain call and a paid
// session's call (start, then the same Call) must give the same sigelo-call/0 messages, member for member, size for size;
// and a live stream running beside a call (stream.mjs, its own connections) must not change what the call sends either,
// nor share a track with it; a ring while it runs is a "Missed call" (answered busy, the Line's own way) and it goes on. With a git checkout and a master branch: the fenced files unchanged against master
// (call.mjs but for its Phone's video part).
//   node apps/contact/test-session-fence.mjs   → ALL PASS (n)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keygen } from 'sigelo';
import { Line, Phone, callRoutes, stunOf, PAD } from './call.mjs';
import { fakeNet, withVideo } from './test-fake-rtc.mjs';
import { makeWorld } from './fixtures/deals-world.mjs';
import * as SS from './session.mjs';
import * as ST from './stream.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await sleep(10); } return false; };
setTimeout(() => { console.log(`FAIL the run did not finish in 120 s (${count} checks so far)`); for (const f of fails) console.log('FAIL ' + f); process.exit(1); }, 120000).unref();

const FAST = { ringS: 3, expS: 4, pageMs: 1500, keepMs: 400 };
const PFAST = { gatherMs: 30, lateMs: 200, iceMs: 3000, disconnectedMs: 300, retryMs: 500, lostMs: 1500, statsMs: 60, pollMs: 20 };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-fence-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}

/** A host as page.mjs makes it: its Line (whose changed and line hooks the session engine reads, when given), routes, a Phone. */
function host(me, peer, net, world, S = null, live = null) {
  const H = { did: me.did, sent: [], lines: [], alerts: [] };
  const contacts = { [peer.did]: { did: peer.did, name: peer.label, online: true, tier: 'friend', presence: 'allow', relay: 'relay.test' } };
  H.line = new Line({
    send: async (to, content) => { H.sent.push(JSON.parse(JSON.stringify(content))); const x = JSON.parse(JSON.stringify(content)); setTimeout(() => world[to]?.line.receive({ from: H.did, content: x }), 2); return { status: 'sent' }; },
    contact: (d) => contacts[d] ?? null, allowed: () => true, shares: (c) => c.presence === 'allow', me: () => H.did,
    line: (l) => { H.lines.push(l); try { S?.callEnded(l); } catch {} },
    // As page.mjs: a ring while a live stream runs here is answered busy (a "Missed call", the Line's own way).
    alert: (x) => { H.alerts.push(x); if (x?.on && live?.active()) return { busy: true }; }, changed: () => { try { S?.callSeen(H.line.current()); } catch {} }, o: FAST,
  });
  const routes = callRoutes({ line: H.line, contactOf: (d) => contacts[d], callable: () => true, stun: (c) => stunOf('relay.test', c?.relay), allow: () => {}, allowOf: () => true });
  H.api = async (method, path, body) => { const u = new URL(path, 'http://x'); return JSON.parse(JSON.stringify(await routes[`${method} ${u.pathname}`](JSON.parse(JSON.stringify(body ?? {})), u.searchParams))); };
  H.phone = new Phone({ api: H.api, RTC: net.RTC, media: net.media, o: PFAST });
  H.poll = setInterval(() => void H.phone.tick(), 25);
  world[H.did] = H;
  return H;
}
const stop = (...hs) => { for (const h of hs) { clearInterval(h.poll); h.line.close(); } };
/** A call message as the fence compares it: its typ, members, size (the padded ones exactly PAD), attempt, reason, how many candidates. */
const norm = (m) => ({ typ: m.typ, keys: Object.keys(m).sort().join(), padded: JSON.stringify(m).length === PAD, attempt: m.attempt ?? null, reason: m.reason ?? null, cands: m.cands ? 'n' : null });
/** One call from seller to buyer: placed, accepted, a second of talk, hung up → both sides' messages, normalised. */
async function oneCall(A, B, buyerDid, before = async () => {}) {
  await before();
  const c = await A.phone.place(buyerDid);
  await until(() => B.line.view()?.state === 'incoming' && B.phone.call?.state === 'incoming');
  await B.phone.accept();
  await until(() => A.line.view()?.state === 'active' && B.line.view()?.state === 'active');
  await sleep(300);
  await A.phone.hangup();
  await until(() => B.line.view()?.state === 'ended' && A.phone.pc === null && B.phone.pc === null);
  await sleep(450);
  return { id: c.id, a: A.sent.map(norm), b: B.sent.map(norm) };
}

const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sigelo-fence-'));
try {
  let now = Math.floor(Date.now() / 1000);
  const seller = agent('ana'), buyer = agent('ben');
  const W = makeWorld({ dir, clock: () => now });
  const SESSION = { id: 'call30', kind: 'offer', cat: 'unspsc:86130000', title: 'Video session, 30 min', gross: '6000', vat_rate: 19, unit: 'task', settle: ['prepay'], format: 'session', session: { minutes: 30, window_days: 7, refund: 'pro_rata' } };
  const SW = W.add(seller, { entries: [SESSION] }), BW = W.add(buyer);
  const SSe = SS.makeSessions({ carrier: SW.carrier, deals: SW.D, clock: () => now }), BSe = SS.makeSessions({ carrier: BW.carrier, deals: BW.D, clock: () => now });
  SW.engines = { [SS.SESSION_LABEL]: SSe }; BW.engines = { [SS.SESSION_LABEL]: BSe };
  const o = await BW.D.order({ to: seller.did, lines: [{ entry: 'call30', qty: 1 }], settle: 'prepay', draft: false }); await W.pump(); await BW.D.sign(o.id); await W.pump();
  await SW.D.paid(Object.values(SW.D.read().invoices).find((r) => r.order === o.id).invoice.id, { method: 'transfer', ref: 'SEPA 1' }); await W.pump();
  await SSe.tick(); await W.pump();
  ok(SSe.list({ order: o.id }).sessions[0]?.state === 'ready' && BSe.list({ order: o.id }).sessions[0]?.state === 'ready', 'a paid session, ready at both sides');

  // 1. A plain call, the session engines not wired.
  const net1 = fakeNet(), w1 = {}, A1 = host(seller, buyer, net1, w1), B1 = host(buyer, seller, net1, w1);
  await sleep(60);
  const plain = await oneCall(A1, B1, buyer.did);
  stop(A1, B1);
  ok(plain.a.some((m) => m.typ === 'ring') && plain.b.some((m) => m.typ === 'answer') && plain.a.at(-1)?.typ === 'end', 'a plain call: ring, answer, candidates, end', JSON.stringify(plain));

  // 1b. The same call with a network change in the middle (the page's signal, design/calls.md §3): the call's own
  // messages as the plain call's; beside them only the caller's restart round (restart, answer, cands of attempt 2).
  const netR = fakeNet(), wR = {}, AR = host(seller, buyer, netR, wR), BR = host(buyer, seller, netR, wR);
  await sleep(60);
  await AR.phone.place(buyer.did);
  await until(() => BR.line.view()?.state === 'incoming' && BR.phone.call?.state === 'incoming');
  await BR.phone.accept();
  await until(() => AR.line.view()?.state === 'active' && BR.line.view()?.state === 'active');
  await sleep(300);
  netR.roam(); AR.phone.networkChanged(); BR.phone.networkChanged();
  await until(() => AR.sent.some((m) => m.typ === 'restart') && !AR.phone.view().reconnecting && [...netR.pcs].every(netR.flowing));
  await sleep(300);
  await AR.phone.hangup();
  await until(() => BR.line.view()?.state === 'ended' && AR.phone.pc === null && BR.phone.pc === null);
  await sleep(450);
  const roamed = { a: AR.sent.map(norm), b: BR.sent.map(norm) };
  stop(AR, BR);
  const shapeR = (list) => list.filter((m) => (m.attempt ?? 1) === 1).reduce((out, m) => (m.typ === 'cands' && out.at(-1)?.typ === 'cands' ? out : [...out, m]), []);
  const plainShape = (list) => list.reduce((out, m) => (m.typ === 'cands' && out.at(-1)?.typ === 'cands' ? out : [...out, m]), []);
  const extraR = [...roamed.a, ...roamed.b].filter((m) => (m.attempt ?? 1) > 1);
  ok(JSON.stringify(shapeR(roamed.a)) === JSON.stringify(plainShape(plain.a)) && JSON.stringify(shapeR(roamed.b)) === JSON.stringify(plainShape(plain.b))
    && extraR.length > 0 && extraR.every((m) => ['restart', 'answer', 'cands'].includes(m.typ) && m.attempt === 2 && (m.typ === 'cands' || m.padded)),
    'a call through a network change: its own messages as a plain call\'s; beside them only the restart round (attempt 2, padded)', JSON.stringify(roamed));

  // 2. A paid session's call: start, then the same Call; the engines read the Lines as page.mjs wires them.
  const net2 = fakeNet(), w2 = {}, A2 = host(seller, buyer, net2, w2, SSe), B2 = host(buyer, seller, net2, w2, BSe);
  await sleep(60);
  const paid = await oneCall(A2, B2, buyer.did, async () => { await SSe.start(o.id); await W.pump(); });
  stop(A2, B2);
  const sv = SSe.list({ order: o.id }).sessions[0], bv = BSe.list({ order: o.id }).sessions[0];
  ok(sv.last?.call === paid.id && bv.last?.call === paid.id, 'the paid call was tied to the session at both sides (the engines saw it)', JSON.stringify([sv.last, bv.last]));
  // The candidates go out in batches as the fake peer finds them, one or two depending on the timing of the run (a loaded
  // machine): consecutive cands messages count as one, the rest compared as is.
  const shape = (list) => list.reduce((out, m) => (m.typ === 'cands' && out.at(-1)?.typ === 'cands' ? out : [...out, m]), []);
  ok(JSON.stringify(shape(paid.a)) === JSON.stringify(shape(plain.a)), 'the seller\'s call messages: the same for a paid session\'s call as for a plain call', `${JSON.stringify(paid.a)} vs ${JSON.stringify(plain.a)}`);
  ok(JSON.stringify(shape(paid.b)) === JSON.stringify(shape(plain.b)), 'the buyer\'s call messages: the same for a paid session\'s call as for a plain call', `${JSON.stringify(paid.b)} vs ${JSON.stringify(plain.b)}`);
  ok(A2.alerts.length === A1.alerts.length && B2.alerts.length === B1.alerts.length, 'the ring (the host\'s alert): the same');

  // 3. A live stream running at the seller (its own fake network, its own connections): the same call messages; its tracks
  // never the call's; a ring to the seller meanwhile is a "Missed call" there and the stream goes on.
  const snet = withVideo(fakeNet()), V = 'did:sigelo:zViewer00000000000000000000000000000000000000';
  const seat = { session: 'ab'.repeat(8), kind: 'stream', state: 'ready', until: now + 3600, minutes: 30, order: 'cd'.repeat(8) };
  const noop = { streamUsed: async () => {}, close: async () => {} };
  const hosts = {};
  const TS = ST.makeStreams({ send: (to, c) => { const x = JSON.parse(JSON.stringify(c)); setTimeout(() => void hosts[to]?.take({ from: seller.did, label: ST.STREAM_LABEL, content: x }), 2); }, sessions: { ...noop, list: () => ({ sessions: [{ ...seat, role: 'seller', peer: V, name: 'v' }] }) }, deals: { view: () => ({ ag: { body: { entry: 'live1' } } }) } });
  const TV = ST.makeStreams({ send: (to, c) => { const x = JSON.parse(JSON.stringify(c)); setTimeout(() => void hosts[to]?.take({ from: V, label: ST.STREAM_LABEL, content: x }), 2); }, sessions: { ...noop, list: () => ({ sessions: [{ ...seat, role: 'buyer', peer: seller.did, name: 'ana' }] }) } });
  hosts[V] = TV; hosts[seller.did] = TS;
  const apiOf = (T) => { const r = ST.streamRoutes({ T }); return async (m, p, b) => JSON.parse(JSON.stringify(await r[`${m} ${new URL(p, 'http://x').pathname}`](JSON.parse(JSON.stringify(b ?? {}))))); };
  const capture = async () => { const a = (await snet.media()).getAudioTracks()[0], v = (await snet.camera()).getVideoTracks()[0]; return { getTracks: () => [a, v], getAudioTracks: () => [a], getVideoTracks: () => [v] }; };
  const Bc = new ST.Broadcast({ api: apiOf(TS), RTC: snet.RTC, media: capture, o: { gatherMs: 80 } });
  await Bc.start(seat.order);
  const Wv = new ST.Watch({ api: apiOf(TV), RTC: snet.RTC, o: { gatherMs: 80 } });
  await until(() => TV.view().watching.length === 1);
  await Wv.join(Bc.view().stream);
  ok(await until(async () => { await Bc.tick(); await Wv.tick(); return Bc.view().watching === 1 && Wv.view().connected; }), 'a live stream at the seller, one viewer watching', JSON.stringify(Bc.view()));
  const net3 = fakeNet(), w3 = {}, made = [], m0 = net3.media;
  net3.media = async () => { const st = await m0(); made.push(...st.getTracks()); return st; };   // the call's microphone tracks
  const A3 = host(seller, buyer, net3, w3, null, TS), B3 = host(buyer, seller, net3, w3);
  await sleep(60);
  const during = await oneCall(A3, B3, buyer.did);
  ok(JSON.stringify(during.a) === JSON.stringify(plain.a) && JSON.stringify(during.b) === JSON.stringify(plain.b), 'a call while a stream runs: the same call messages as a plain call', `${JSON.stringify(during)} vs ${JSON.stringify(plain)}`);
  const streamTracks = new Set(Bc.tracks()), sent_ = [...snet.pcs].filter((p) => p.transceivers.some((t) => t.direction === 'sendonly')).flatMap((p) => p.transceivers.map((t) => t.kind));
  ok(made.length >= 2 && sent_.length === 2 && sent_.every((t) => streamTracks.has(t)) && !made.some((t) => streamTracks.has(t)), 'the stream\'s connection carries only its own capture; the calls\' microphones are their own: no track shared');
  // B rings A while A streams: a "Missed call" at A, `end busy` back; the stream goes on.
  await sleep(500);
  const linesA = A3.lines.length;
  await B3.phone.place(seller.did);
  ok(await until(() => A3.lines.length > linesA && A3.lines.at(-1)?.text === 'Missed call' && B3.line.view()?.reason === 'busy'), 'a ring while the stream runs: "Missed call" here, busy there (the Line\'s own logic)', JSON.stringify([A3.lines.at(-1), B3.line.view()?.reason]));
  await Bc.tick();
  ok(Bc.view().phase === 'live' && Bc.view().watching === 1 && Wv.view().connected && !A3.line.current(), 'and the stream goes on, its viewer still watching');
  stop(A3, B3);
  await Bc.end();
  ok(Bc.view().phase === 'ended' && !TS.active(), 'End: the stream over');

  // 4. The fenced files, against master (where this checkout has one).
  const FENCED = ['apps/contact/call.mjs', 'apps/contact/rtc-web.mjs', 'apps/contact/voice.mjs', 'apps/contact/voice-web.mjs', 'apps/web/vendor/contact/call.mjs', 'apps/web/vendor/contact/rtc-web.mjs',
    'apps/web/vendor/contact/voice.mjs', 'apps/web/vendor/contact/voice-web.mjs', 'apps/android/app/src/main/assets/web/vendor/contact/call.mjs', 'apps/android/app/src/main/assets/web/vendor/contact/rtc-web.mjs',
    'apps/android/app/src/main/assets/web/vendor/contact/voice.mjs', 'apps/android/app/src/main/assets/web/vendor/contact/voice-web.mjs', 'apps/android/app/src/main/java/io/sigelo/app/CallService.java'];
  // call.mjs itself: byte for byte against master but for the call class's video part (from its "video" marker to the class's
  // end: the second connection, design/calls.md "Video"), which may change; everything a call sends stays as it was.
  const VMARK = '  // ---------------------------------------------------------------- video (design/calls.md "Video")\n';
  const audioOf = (src) => { const a = src.indexOf(VMARK), b = src.lastIndexOf('\n}\n'); return a < 0 || b < a ? null : src.slice(0, a) + src.slice(b); };
  let diff = null, callSame = null;
  try {
    const root = join(HERE, '..', '..');
    execFileSync('git', ['-C', root, 'rev-parse', '--verify', '-q', 'master'], { stdio: 'ignore' });
    diff = execFileSync('git', ['-C', root, 'diff', '--stat', 'master', '--', ...FENCED.filter((f) => f !== 'apps/contact/call.mjs')], { encoding: 'utf8' });
    const was = audioOf(execFileSync('git', ['-C', root, 'show', 'master:apps/contact/call.mjs'], { encoding: 'utf8' })), now = audioOf(readFileSync(join(HERE, 'call.mjs'), 'utf8'));
    callSame = was !== null && was === now;
  } catch {}
  if (diff === null) console.log('SKIP the fenced files against master: no git checkout with a master branch here');
  else {
    ok(diff.trim() === '', 'the fenced files (rtc-web.mjs, voice.mjs, voice-web.mjs, their copies, CallService.java): unchanged against master', diff);
    ok(callSame === true, 'call.mjs: unchanged against master outside the call class\'s video part (the call, its messages and its connection byte for byte)');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
