// SPDX-License-Identifier: AGPL-3.0-only
// A paid live stream to a handful of viewers (design/video-sale.md §2b; THREAT-MODEL §2.29): the seller's camera and
// microphone, captured once, sent over one send-only RTCPeerConnection per paid viewer who taps Watch, peer to peer (no relay forwards
// the video; TURN as for calls where no direct pair answers). Not a call: its own connections and signalling, never
// call.mjs's Line nor its tracks; a ring while a stream runs is answered busy by the host (page.mjs: a "Missed call",
// the app's own logic) and the stream goes on. Nothing is recorded. The seats are the market's: a listing of format
// "stream" (catalog.mjs: minutes, window, 2 to 6 viewers, a price per viewer), each paid order a session.mjs seat
// (`ready`); the next order once all seats are held is refused "Full" (settle.mjs), and a viewer's Watch past the listing's
// viewers is answered `end full` here. Go live tells each seat (`live`, no address in it); the seller's page makes a
// viewer's offer (its candidates) only once that viewer's `join` came. A viewer paired through a public code (a contact
// `via` one, not compared) gets relayed media only, as "Always relay my media" does for everyone (policyFor).
//
// Two halves, as call.mjs's:
//   makeStreams  the host's, where the carrier runs (page.mjs): the signalling in and out, who may watch, the seats'
//                connected seconds told to session.mjs (`used`, then `close` at End); the /api/streams* routes
//   Broadcast    the seller's page: getUserMedia once, a send-only connection per viewer, mute, End
//   Watch        a viewer's page: one receive-only connection, Leave
// No static import: the computer's page loads this file as it is (`/stream.mjs`); the host's half takes rtc-web.mjs's
// iceServers and noMdns, and call.mjs's relayOnly, by a dynamic import.
//
// The messages, label STREAM_LABEL, inside the pairing's end-to-end envelope; content {typ, stream (32 hex), …}, every
// member checked exactly:
//   live    seller  {session (the viewer's seat, 16 hex)}   Go live: the seat may Watch
//   join    viewer  {}   the viewer tapped Watch: the offer is made for it now
//   offer   seller  {session (the viewer's seat, 16 hex), sdp (send-only; one sha-256 fingerprint), pad}
//   answer  viewer  {sdp (receive-only), pad}
//   ice     either  {cands: ["candidate:…"]}   candidates gathered after the description left
//   end     either  {reason: ended (the seller's End) | left (the viewer's Leave) | full | busy}
// offer and answer are padded to SPAD characters of JSON.
export const STREAM_LABEL = 'sigelo-stream/0';
export const TYPS = Object.freeze(['live', 'join', 'offer', 'answer', 'ice', 'end']);
export const ENDS = Object.freeze(['ended', 'left', 'full', 'busy']);
export const MAX_VIEWERS = 6, SPAD = 16384, SDP_MAX = 12288, CANDS_MAX = 16, CAND_MAX = 512, SIGNALS_MAX = 64;
/** The camera: 320 × 240 at 15 fps (640 × 480 at most), as a call's video; about 300 kbit/s to each viewer. */
export const VIDEO = Object.freeze({ width: { ideal: 320, max: 640 }, height: { ideal: 240, max: 480 }, frameRate: { ideal: 15, max: 15 } });
export const AUDIO = Object.freeze({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 });
export const BPS = 300000, GATHER_MS = 1000;
export const CAMERA_BUSY = 'The camera is busy with a call: go live once it ends.';
const HEX16 = /^[0-9a-f]{16}$/, HEX32 = /^[0-9a-f]{32}$/;
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const bad = (check, message, status = 400) => { throw Object.assign(new Error(message), { check, status }); };
const hex = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); };

/** A stream's SDP checked: ASCII, at most SDP_MAX, one sha-256 fingerprint, audio and video only, every one `dir` (an
 *  offer sendonly, an answer recvonly; inactive allowed). → it, or throws stream_sdp. */
export function checkStreamSdp(sdp, dir) {
  if (typeof sdp !== 'string' || sdp.length > SDP_MAX || !/^v=0\r?\n/.test(sdp) || /[^\x09\x0a\x0d\x20-\x7e]/.test(sdp)) bad('stream_sdp', `sdp: an SDP of at most ${SDP_MAX} ASCII characters`);
  if ((sdp.match(/^a=fingerprint:/gm) ?? []).length !== 1 || !/^a=fingerprint:sha-256 [0-9A-F:]{95}\r?$/m.test(sdp)) bad('stream_sdp', 'sdp: exactly one sha-256 fingerprint');
  const ms = sdp.match(/^m=\S+/gm) ?? [];
  if (!ms.length || ms.some((m) => m !== 'm=audio' && m !== 'm=video')) bad('stream_sdp', 'sdp: audio and video only');
  const dirs = sdp.match(/^a=(sendrecv|sendonly|recvonly|inactive)\r?$/gm)?.map((l) => l.trim().slice(2)) ?? [];
  if (!dirs.includes(dir) || dirs.some((d) => d !== dir && d !== 'inactive')) bad('stream_sdp', `sdp: ${dir} only`);
  return sdp;
}
const checkCands = (l) => {
  if (!Array.isArray(l) || l.length < 1 || l.length > CANDS_MAX || !l.every((c) => typeof c === 'string' && c.length <= CAND_MAX && /^candidate:[\x20-\x7e]+$/.test(c))) bad('stream_message', `cands: 1 to ${CANDS_MAX} "candidate:…" lines`);
  return l;
};
const KEYS = { live: ['session'], join: [], offer: ['session', 'sdp'], answer: ['sdp'], ice: ['cands'], end: ['reason'] };
/** A sigelo-stream/0 content checked exactly → it, or throws stream_message (stream_sdp for its SDP). */
export function checkStream(x) {
  if (!isObj(x) || !TYPS.includes(x.typ)) bad('stream_message', `typ: one of ${TYPS.join(', ')}`);
  const pads = x.typ === 'offer' || x.typ === 'answer', want = ['typ', 'stream', ...KEYS[x.typ], ...(pads ? ['pad'] : [])], keys = Object.keys(x);
  if (keys.some((k) => !want.includes(k)) || want.some((k) => k !== 'pad' && !Object.hasOwn(x, k))) bad('stream_message', `${x.typ}: {${want.join(', ')}}`);
  if (!HEX32.test(x.stream)) bad('stream_message', 'stream: 32 hex digits');
  if (x.pad !== undefined && (typeof x.pad !== 'string' || !/^\.*$/.test(x.pad))) bad('stream_message', 'pad: dots');
  if ((x.typ === 'offer' || x.typ === 'live') && !HEX16.test(x.session)) bad('stream_message', 'session: 16 hex digits');
  if (x.typ === 'offer') checkStreamSdp(x.sdp, 'sendonly');
  if (x.typ === 'answer') checkStreamSdp(x.sdp, 'recvonly');
  if (x.typ === 'ice') checkCands(x.cands);
  if (x.typ === 'end' && !ENDS.includes(x.reason)) bad('stream_message', `reason: one of ${ENDS.join(', ')}`);
  return x;
}
export function padded(content) {
  const len = JSON.stringify({ ...content, pad: '' }).length;
  return { ...content, pad: '.'.repeat(Math.max(0, SPAD - len)) };
}

// ================================================================ the host's half
/**
 * makeStreams({ send, sessions, deals, nameOf, stun, turn, policy, busy, now, onEvent })
 *   send(did, content) → the carrier's send, label STREAM_LABEL;  sessions: session.mjs's engine;  deals: settle.mjs's
 *   nameOf(did) → a contact's name;  stun(did) → ['host:port'];  turn() → { urls, username, credential } | null
 *   policy() → "relay" with "Always relay my media" on, else "all";  busy() → a call going on here (the camera's)
 *   policyFor(did) → that peer's: "relay" for a contact paired through a public code, else policy()
 *   now() → milliseconds
 */
export function makeStreams({ send, sessions, deals = null, nameOf = () => null, stun = () => [], turn = async () => null, policy = () => 'all', policyFor = () => policy(), busy = () => false, now = () => Date.now(), onEvent = () => {} }) {
  let mine = null, last = null;
  const watching = new Map();   // stream id → a stream offered to me
  let RW = null, CM = null;
  const lib = async () => { RW ??= await import('./rtc-web.mjs'); CM ??= await import('./call.mjs'); return RW; };
  const emit = (e) => { try { onEvent(e); } catch {} };
  const say = (to, content) => Promise.resolve(send(to, ['offer', 'answer'].includes(content.typ) ? padded(content) : content)).catch((e) => emit({ type: 'stream_send_failed', to, detail: e?.message }));
  const signal = (box, s) => { if (box.signals.length >= SIGNALS_MAX) return; box.signals.push({ n: ++box.n, ...s }); emit({ type: 'stream' }); };
  const secsOf = (v) => v.secs + (v.on !== null ? Math.max(0, Math.floor((now() - v.on) / 1000)) : 0);
  const entryOf = (order) => { try { const o = deals?.view(order); return o?.ag?.body?.entry ?? o?.lines?.[0]?.entry ?? null; } catch { return null; } };
  /** The listing's viewers (its agreement's), at most MAX_VIEWERS: the most watching at once. */
  const seatsOf = (order) => { try { const v = deals?.view(order)?.ag?.body?.deliverable?.viewers; return Number.isSafeInteger(v) && v >= 1 ? Math.min(v, MAX_VIEWERS) : MAX_VIEWERS; } catch { return MAX_VIEWERS; } };
  const pol = (did) => (policy() === 'relay' || (did && policyFor(did) === 'relay') ? 'relay' : 'all');
  /** The peer of a stream here: a viewer of mine (to) or the seller of one I watch. */
  const peerOf = (stream, to) => (mine?.id === stream ? to : watching.get(stream)?.from ?? null);
  /** This side live: a stream of mine, or one watched (answered). A ring meanwhile is answered busy (page.mjs). */
  const active = () => Boolean(mine) || [...watching.values()].some((w) => w.state === 'answered' || w.state === 'connected');

  /** The ICE servers and policy for one peer (to: a viewer of mine; stream: one I watch); relay for a code-paired peer. */
  async function ice(stream = null, to = null) {
    await lib();
    const p = pol(stream ? peerOf(stream, to) : to);
    let t = null;
    try { t = (await turn()) ?? null; } catch {}
    if (p === 'relay' && !t) bad('relay_only', CM.RELAY_ONLY, 409);
    return { ice: RW.iceServers(p === 'relay' ? [] : stun(null), t), policy: p };
  }
  /** Go live (the seller's card): the paid seats of that listing, at most MAX_VIEWERS; a call going on: the camera is busy. */
  async function live(order) {
    if (busy()) bad('camera_busy', CAMERA_BUSY, 409);
    if (mine) bad('stream_live', 'a stream of yours is live already', 409);
    const entry = entryOf(order);
    const seats = sessions.list().sessions.filter((x) => x.role === 'seller' && x.kind === 'stream' && x.state === 'ready' && now() / 1000 <= x.until && entryOf(x.order) === entry);
    if (!entry || !seats.length) bad('stream_empty', 'no paid seat for this stream yet', 409);
    const id = hex(16), minutes = Math.max(...seats.map((x) => x.minutes));
    mine = { id, entry, order, minutes, at: now(), viewers: new Map(), limit: seatsOf(order) };
    // Each seat told the stream is live (no address yet: the offer waits for its Watch), the stream tied to the seat.
    for (const x of seats.slice(0, MAX_VIEWERS)) {
      mine.viewers.set(x.peer, { did: x.peer, name: x.name ?? nameOf(x.peer), session: x.session, minutes: x.minutes, state: 'waiting', joined: false, signals: [], n: 0, on: null, secs: 0 });
      try { sessions.tie?.(x.session, id); } catch {}
      void say(x.peer, { typ: 'live', stream: id, session: x.session });
    }
    // More seats than a stream takes (not sold so by this app): the rest are told it is full.
    for (const x of seats.slice(MAX_VIEWERS)) void say(x.peer, { typ: 'end', stream: id, reason: 'full' });
    emit({ type: 'stream' });
    return view();
  }
  const viewerOf = (did) => mine?.viewers.get(did) ?? bad('stream_unknown', 'not a viewer of this stream', 404);
  const relay = (sdp, did) => (pol(did) === 'relay' ? CM.relayOnly(sdp) : sdp);
  /** The seller's page: a viewer's offer, only once that viewer tapped Watch (its join). */
  async function offer(stream, to, sdp) {
    if (!mine || mine.id !== stream) bad('stream_unknown', 'no such stream live here', 404);
    const v = viewerOf(to);
    if (!v.joined || v.state === 'full' || v.state === 'left') bad('stream_state', 'that viewer has not tapped Watch', 409);
    await lib();
    const s = relay(checkStreamSdp(sdp, 'sendonly'), to);
    v.state = v.state === 'connected' ? 'connected' : 'offered';
    await say(to, { typ: 'offer', stream, session: v.session, sdp: s });
    return { sent: true };
  }
  /** The viewer's Watch: the seller asked for its offer (join). */
  async function join(stream) {
    const w = watching.get(stream) ?? bad('stream_unknown', 'The stream is not live now.', 404);
    if (w.state === 'ended') bad('stream_state', 'that stream ended', 409);
    if (w.state === 'live') w.state = 'joining';
    await say(w.from, { typ: 'join', stream });
    emit({ type: 'stream' });
    return { sent: true };
  }
  async function answer(stream, sdp) {
    const w = watching.get(stream) ?? bad('stream_unknown', 'no such stream offered here', 404);
    if (w.state === 'ended') bad('stream_state', 'that stream ended', 409);
    await lib();
    const s = relay(checkStreamSdp(sdp, 'recvonly'), w.from);
    w.state = 'answered';
    await say(w.from, { typ: 'answer', stream, sdp: s });
    return { sent: true };
  }
  async function cands(stream, to, list) {
    checkCands(list);
    await lib();
    const l = pol(peerOf(stream, to)) === 'relay' ? list.filter((c) => / typ relay/.test(c)).map((c) => CM.relayOnly(`a=${c}`).slice(2)) : list;
    if (!l.length) return { sent: 0 };
    if (mine?.id === stream) { viewerOf(to); await say(to, { typ: 'ice', stream, cands: l }); return { sent: l.length }; }
    const w = watching.get(stream) ?? bad('stream_unknown', 'no such stream here', 404);
    await say(w.from, { typ: 'ice', stream, cands: l });
    return { sent: l.length };
  }
  /** The page: a viewer's connection (the seller's) or mine (a viewer's) connected (on) or dropped: the seconds counted. */
  function connected(stream, to, on) {
    const v = mine?.id === stream ? viewerOf(to) : watching.get(stream) ?? bad('stream_unknown', 'no such stream here', 404);
    if (on && v.on === null) { v.on = now(); v.state = 'connected'; }
    if (!on && v.on !== null) { v.secs = secsOf(v); v.on = null; if (v.state === 'connected') v.state = 'dropped'; }
    emit({ type: 'stream' });
    return { secs: secsOf(v) };
  }
  /** End (the seller): every viewer told; each seat's seconds to session.mjs (used), then closed: done when it watched its
   *  minutes, refund when less (the viewer's card offers the unused share back, pro rata, as a session's). */
  async function end(stream) {
    if (!mine || mine.id !== stream) bad('stream_unknown', 'no such stream live here', 404);
    const m = mine;
    mine = null;
    for (const v of m.viewers.values()) {
      const s = secsOf(v);
      v.secs = s; v.on = null;
      await say(v.did, { typ: 'end', stream, reason: 'ended' });
      try { await sessions.streamUsed(v.session, stream, s); if (s > 0) await sessions.close(v.session, s >= (v.minutes ?? m.minutes) * 60 ? 'done' : 'refund'); } catch (e) { emit({ type: 'stream_session_failed', detail: e?.message }); }
    }
    last = { ...summary(m), ended: now() };
    emit({ type: 'stream' });
    return { ended: true, viewers: [...m.viewers.values()].map((v) => ({ did: v.did, secs: v.secs })) };
  }
  /** Leave (a viewer): the seller told; my seconds to session.mjs (used). */
  async function leave(stream) {
    const w = watching.get(stream) ?? bad('stream_unknown', 'no such stream here', 404);
    if (w.state !== 'ended') { w.secs = secsOf(w); w.on = null; w.state = 'ended'; w.reason = 'left'; await say(w.from, { typ: 'end', stream, reason: 'left' }); await seatUsed(w); }
    emit({ type: 'stream' });
    return { left: true };
  }
  async function seatUsed(w) { if (w.told) return; w.told = true; try { await sessions.streamUsed(w.session, w.id, w.secs); } catch (e) { emit({ type: 'stream_session_failed', detail: e?.message }); } }

  /** A sigelo-stream/0 message from the carrier: checked, then kept for the page. */
  async function take(m) {
    if (!isObj(m) || m.label !== STREAM_LABEL) return false;
    let x;
    try { x = checkStream(m.content); } catch (e) { emit({ type: 'stream_dropped', check: e.check, detail: e.message }); return true; }
    await lib();
    if (x.typ === 'offer' || x.typ === 'live') {
      // Only from the seller of a paid seat of mine (session.mjs: a buyer's stream session from that contact, ready).
      const seat = sessions.list({ peer: m.from }).sessions.find((s) => s.session === x.session && s.role === 'buyer' && s.kind === 'stream' && s.state === 'ready');
      if (!seat) { emit({ type: 'stream_dropped', check: 'stream_seat', detail: `${x.typ === 'live' ? 'a live notice' : 'an offer'} for no paid seat of mine` }); return true; }
      const w = watching.get(x.stream);
      if (w && w.from !== m.from) return true;
      if (w && w.state === 'ended') return true;
      const n = w ?? { id: x.stream, from: m.from, name: nameOf(m.from), session: x.session, minutes: seat.minutes, state: 'live', offer: null, signals: [], n: 0, on: null, secs: 0, reason: null, at: now() };
      try { sessions.tie?.(x.session, x.stream); } catch {}
      if (x.typ === 'offer') {
        n.offer = RW.noMdns(x.sdp); n.offerN = (n.offerN ?? 0) + 1;
        if (n.state !== 'connected') n.state = 'offer';
      }
      watching.set(x.stream, n);
      if (watching.size > 8) watching.delete(watching.keys().next().value);
      emit({ type: 'stream' });
      return true;
    }
    if (mine?.id === x.stream) {
      const v = mine.viewers.get(m.from);
      if (!v) return true;
      if (x.typ === 'join') {
        // Full: never more than the listing's viewers watching at once (a seat sold past them: told so, here).
        if (['joined', 'offered', 'answered', 'connected', 'dropped'].includes(v.state)) { signal(v, { typ: 'join' }); return true; }
        const n = [...mine.viewers.values()].filter((y) => y !== v && ['joined', 'offered', 'answered', 'connected', 'dropped'].includes(y.state)).length;
        if (n >= mine.limit) { v.state = 'full'; void say(m.from, { typ: 'end', stream: x.stream, reason: 'full' }); emit({ type: 'stream' }); return true; }
        v.joined = true; v.state = 'joined'; signal(v, { typ: 'join' });
      } else if (x.typ === 'answer') {
        if (!v.joined || v.state === 'full') return true;
        v.state = v.state === 'connected' ? 'connected' : 'answered'; signal(v, { typ: 'answer', sdp: RW.noMdns(x.sdp) });
      } else if (x.typ === 'ice') signal(v, { typ: 'ice', cands: x.cands });
      else if (x.typ === 'end') { v.secs = secsOf(v); v.on = null; v.state = 'left'; v.joined = false; signal(v, { typ: 'end', reason: x.reason }); }
      return true;
    }
    const w = watching.get(x.stream);
    if (!w || w.from !== m.from) return true;
    if (x.typ === 'ice') signal(w, { typ: 'ice', cands: x.cands });
    else if (x.typ === 'end') { w.secs = secsOf(w); w.on = null; w.state = 'ended'; w.reason = x.reason; signal(w, { typ: 'end', reason: x.reason }); await seatUsed(w); }
    return true;
  }

  function summary(m) {
    const vs = [...m.viewers.values()];
    return { stream: m.id, order: m.order, entry: m.entry, minutes: m.minutes, at: m.at, seats: vs.length, watching: vs.filter((v) => v.state === 'connected').length,
      viewers: vs.map((v) => ({ did: v.did, name: v.name, session: v.session, state: v.state, secs: secsOf(v), signals: v.signals.map((s) => ({ ...s })) })) };
  }
  function view() {
    return {
      mine: mine ? summary(mine) : null, last,
      watching: [...watching.values()].map((w) => ({ stream: w.id, from: w.from, name: w.name, session: w.session, minutes: w.minutes, state: w.state, reason: w.reason, offer: w.state === 'ended' ? null : w.offer, offer_n: w.offerN ?? 0, secs: secsOf(w), signals: w.signals.map((s) => ({ ...s })) })),
    };
  }
  return { take, live, offer, join, answer, cands, connected, end, leave, ice, view, active, close() { mine = null; watching.clear(); } };
}

/**
 * The /api/streams routes (UI-API.md "Live streams") over one host; serial(fn) runs a write in turn.
 *   GET  /api/streams            { mine, last, watching }       GET /api/streams/ice?stream=&to=   { ice: RTCIceServer[], policy } (that peer's)
 *   POST /api/streams/join {stream}   the viewer's Watch: the seller's page makes its offer now
 *   POST /api/streams/live {order}   the seller's Go live: the seats  → GET's mine
 *   POST /api/streams/offer {stream, to, sdp}   POST /api/streams/answer {stream, sdp}   POST /api/streams/ice {stream, to?, cands}
 *   POST /api/streams/connected {stream, to?, on}   POST /api/streams/end {stream}   POST /api/streams/leave {stream}
 */
export function streamRoutes({ T, serial = (f) => f(), changed = () => {} }) {
  const w = (fn) => (b, q) => serial(async () => { const r = await fn(b ?? {}, q); changed(); return r; });
  const id = (v) => (typeof v === 'string' && HEX32.test(v) ? v : bad('body', 'stream: 32 hex digits'));
  const did = (v) => (typeof v === 'string' && /^did:sigelo:\S{1,200}$/.test(v) ? v : bad('body', 'to: a contact\'s DID'));
  return {
    'GET /api/streams': () => T.view(),
    'GET /api/streams/ice': (_, q) => T.ice(q?.get?.('stream') ? id(q.get('stream')) : null, q?.get?.('to') ? did(q.get('to')) : null),
    'POST /api/streams/join': w((b) => T.join(id(b['stream']))),
    'POST /api/streams/live': w((b) => T.live(typeof b['order'] === 'string' ? b['order'] : bad('body', 'order: the stream\'s order'))),
    'POST /api/streams/offer': w((b) => T.offer(id(b['stream']), did(b['to']), b['sdp'])),
    'POST /api/streams/answer': w((b) => T.answer(id(b['stream']), b['sdp'])),
    'POST /api/streams/ice': w((b) => T.cands(id(b['stream']), b['to'] === undefined ? null : did(b['to']), b['cands'])),
    // as: 'viewer' from a remote control of chat scope: only the viewer's own connection, never a seller's count of a viewer.
    'POST /api/streams/connected': w((b) => T.connected(id(b['stream']), b['to'] === undefined ? null : b['as'] === 'viewer' ? bad('scope', 'a seller\'s count of its viewers is set on the seller\'s own device', 403) : did(b['to']), b['on'] === true)),
    'POST /api/streams/end': w((b) => T.end(id(b['stream']))),
    'POST /api/streams/leave': w((b) => T.leave(id(b['stream']))),
  };
}

// ================================================================ the pages' halves
const gathered = (pc, ms, timers) => new Promise((r) => {
  if (pc.iceGatheringState === 'complete') { r(); return; }
  const t = timers.setTimeout(r, ms);
  pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { timers.clearTimeout(t); r(); } });
});
const candsOf = (sdp) => (String(sdp).match(/^a=candidate:.*$/gm) ?? []).map((l) => l.slice(2).trim());
const live_ = (s) => s === 'connected' || s === 'completed';

/**
 * new Broadcast({ api, RTC, media, onState, timers, o: { gatherMs } })   the seller's page
 *   await b.start(order)   POST /api/streams/live, the camera and microphone once (media()), a send-only connection to each seat
 *   await b.tick()         GET /api/streams: answers, candidates, a viewer gone; b.mute(on); await b.end()
 *   b.view() → { phase: idle | starting | live | ended | failed, stream, minutes, viewers: [{did, name, state}], watching, muted, error }
 */
export class Broadcast {
  constructor({ api, RTC = globalThis.RTCPeerConnection, media, onState = () => {}, timers = globalThis, o = {} }) {
    Object.assign(this, { api, RTC, media, onState, timers });
    this.o = { gatherMs: GATHER_MS, ...o };
    this.phase = 'idle'; this.stream = null; this.local = null; this.pcs = new Map(); this.muted = false; this.error = null; this.host = null; this.ice = null;
  }
  #changed() { try { this.onState(this.view()); } catch {} }
  view() {
    const vs = this.host?.viewers ?? [];
    return { phase: this.phase, stream: this.stream, minutes: this.host?.minutes ?? null, viewers: vs.map((v) => ({ did: v.did, name: v.name, state: this.pcs.get(v.did)?.on ? 'connected' : v.state })),
      watching: [...this.pcs.values()].filter((p) => p.on).length, seats: vs.length, muted: this.muted, error: this.error };
  }
  async start(order) {
    if (this.phase === 'live' || this.phase === 'starting') return this.view();
    this.phase = 'starting'; this.error = null; this.#changed();
    try {
      this.host = (await this.api('POST', '/api/streams/live', { order })).mine;
      this.stream = this.host.stream;
      // The camera and the microphone: once, for every viewer. Each viewer's offer waits for its Watch (tick: a join).
      this.local = await this.media();
      this.phase = 'live';
    } catch (e) {
      this.error = { check: e?.check ?? 'stream', message: e?.message ?? String(e) };
      this.phase = 'failed';
      if (this.stream) await this.api('POST', '/api/streams/end', { stream: this.stream }).catch(() => {});
      this.#stopAll();
    }
    this.#changed();
    return this.view();
  }
  async #offer(did) {
    const old = this.pcs.get(did);
    if (old) { this.pcs.delete(did); try { old.pc.close(); } catch {} }
    // That viewer's ICE: relay only for one paired through a public code (or with "Always relay my media").
    const ice = await this.api('GET', `/api/streams/ice?stream=${this.stream}&to=${encodeURIComponent(did)}`);
    const pc = new this.RTC({ iceServers: ice.ice, bundlePolicy: 'max-bundle', ...(ice.policy === 'relay' && { iceTransportPolicy: 'relay' }) });
    const p = { pc, applied: 0, on: false, sent: new Set() };
    this.pcs.set(did, p);
    // Send-only: this side's one capture, the same tracks to each viewer; nothing received.
    for (const t of this.local.getTracks()) pc.addTransceiver(t, { direction: 'sendonly', streams: [this.local] });
    pc.addEventListener('iceconnectionstatechange', () => {
      const on = live_(pc.iceConnectionState);
      if (on === p.on || this.pcs.get(did) !== p) return;
      p.on = on;
      void this.api('POST', '/api/streams/connected', { stream: this.stream, to: did, on }).catch(() => {});
      if (on) for (const s of pc.getSenders?.() ?? []) { try { const q = s.getParameters(); (q.encodings ??= [{}])[0] ??= {}; q.encodings[0].maxBitrate = BPS; void s.setParameters(q).catch?.(() => {}); } catch {} }
      this.#changed();
    });
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc, this.o.gatherMs, this.timers);
    const sdp = pc.localDescription.sdp;
    for (const c of candsOf(sdp)) p.sent.add(c);
    await this.api('POST', '/api/streams/offer', { stream: this.stream, to: did, sdp });
  }
  async tick() {
    if (this.phase !== 'live') return this.view();
    let r;
    try { r = await this.api('GET', '/api/streams'); } catch { return this.view(); }
    if (!r?.mine || r.mine.stream !== this.stream) { this.phase = 'ended'; this.#stopAll(); this.#changed(); return this.view(); }
    this.host = r.mine;
    for (const v of r.mine.viewers) {
      // A viewer's Watch (join): its offer made now (again, if it came back).
      const seen = this.joins?.get(v.did) ?? 0, j = v.signals.filter((x) => x.typ === 'join' && x.n > seen).at(-1);
      if (j) { (this.joins ??= new Map()).set(v.did, j.n); try { await this.#offer(v.did); this.pcs.get(v.did).applied = j.n; } catch (e) { this.error = { check: e?.check ?? 'stream', message: e?.message ?? String(e) }; } }
      const p = this.pcs.get(v.did);
      if (!p) continue;
      for (const s of v.signals.filter((x) => x.n > p.applied)) {
        p.applied = s.n;
        try {
          if (s.typ === 'answer') await p.pc.setRemoteDescription({ type: 'answer', sdp: s.sdp });
          else if (s.typ === 'ice') for (const c of s.cands) await p.pc.addIceCandidate({ candidate: c, sdpMid: '0' });
          else if (s.typ === 'end') { try { p.pc.close(); } catch {} p.on = false; }
        } catch {}
      }
      // Candidates gathered late: sent once each.
      const more = candsOf(p.pc.localDescription?.sdp ?? '').filter((c) => !p.sent.has(c));
      if (more.length && p.pc.remoteDescription) { for (const c of more) p.sent.add(c); void this.api('POST', '/api/streams/ice', { stream: this.stream, to: v.did, cands: more.slice(0, CANDS_MAX) }).catch(() => {}); }
    }
    this.#changed();
    return this.view();
  }
  mute(on) { this.muted = on === true; for (const t of this.local?.getAudioTracks?.() ?? []) t.enabled = !this.muted; this.#changed(); }
  async end() {
    const id = this.stream;
    if (id && this.phase === 'live') await this.api('POST', '/api/streams/end', { stream: id }).catch(() => {});
    this.phase = 'ended';
    this.#stopAll();
    this.#changed();
    return this.view();
  }
  /** The connections closed and the camera let go. */
  #stopAll() {
    for (const p of this.pcs.values()) { try { p.pc.close(); } catch {} }
    this.pcs.clear();
    for (const t of this.local?.getTracks?.() ?? []) { try { t.stop(); } catch {} }
    this.local = null;
  }
  /** The tracks this side sends (the tests: never a call's). */
  tracks() { return this.local?.getTracks?.() ?? []; }
}

/**
 * new Watch({ api, RTC, onState, onStream, timers, o })   a viewer's page
 *   await w.join(stream)   answers the seller's offer, receive-only;  await w.tick();  await w.leave()
 *   w.view() → { phase: idle | joining | live | ended | failed, stream, from, name, minutes, connected, reason, error }
 */
export class Watch {
  constructor({ api, RTC = globalThis.RTCPeerConnection, onState = () => {}, onStream = () => {}, timers = globalThis, o = {} }) {
    Object.assign(this, { api, RTC, onState, onStream, timers });
    this.o = { gatherMs: GATHER_MS, ...o };
    this.phase = 'idle'; this.stream = null; this.pc = null; this.applied = 0; this.on = false; this.info = null; this.reason = null; this.error = null; this.offerN = 0; this.sent = new Set();
  }
  #changed() { try { this.onState(this.view()); } catch {} }
  view() { return { phase: this.phase, stream: this.stream, from: this.info?.from ?? null, name: this.info?.name ?? null, minutes: this.info?.minutes ?? null, connected: this.on, reason: this.reason, error: this.error }; }
  async join(stream) {
    this.stream = stream; this.phase = 'joining'; this.error = null; this.#changed();
    try {
      const r = await this.api('GET', '/api/streams'), w = r?.watching?.find((x) => x.stream === stream);
      if (!w || w.state === 'ended') throw Object.assign(new Error('The stream is not live now.'), { check: 'stream_unknown' });
      this.info = w;
      // An offer here already (a seller's app that offers at Go live): answered; else Watch asks for it (join), tick answers.
      if (w.offer) { await this.#answer(w); this.phase = 'live'; } else { this.offerN = w.offer_n; await this.api('POST', '/api/streams/join', { stream }); }
    } catch (e) { this.error = { check: e?.check ?? 'stream', message: e?.message ?? String(e) }; this.phase = 'failed'; this.#close(); }
    this.#changed();
    return this.view();
  }
  async #answer(w) {
    const ice = await this.api('GET', `/api/streams/ice?stream=${this.stream}`);
    this.#close();
    const pc = new this.RTC({ iceServers: ice.ice, bundlePolicy: 'max-bundle', ...(ice.policy === 'relay' && { iceTransportPolicy: 'relay' }) });
    this.pc = pc; this.offerN = w.offer_n; this.applied = w.signals.at(-1)?.n ?? 0; this.sent = new Set();
    // A track with no stream (its sender named none, "a=msid:-", as call.mjs's video part sees too): this connection's
    // received tracks in a stream of their own, so the video is shown rather than read as none.
    const got = [];
    pc.addEventListener('track', (ev) => {
      if (this.pc !== pc) return;
      const MS = globalThis.MediaStream;
      if (ev.track && !got.includes(ev.track)) got.push(ev.track);
      const s = ev.streams?.[0] ?? (got.length && typeof MS === 'function' ? new MS(got) : null);
      try { this.onStream(s); } catch {}
    });
    pc.addEventListener('iceconnectionstatechange', () => {
      const on = live_(pc.iceConnectionState);
      if (on === this.on || this.pc !== pc) return;
      this.on = on;
      void this.api('POST', '/api/streams/connected', { stream: this.stream, on }).catch(() => {});
      this.#changed();
    });
    // Receive-only: no track of this side's; the answer says recvonly.
    await pc.setRemoteDescription({ type: 'offer', sdp: w.offer });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc, this.o.gatherMs, this.timers);
    for (const c of candsOf(pc.localDescription.sdp)) this.sent.add(c);
    await this.api('POST', '/api/streams/answer', { stream: this.stream, sdp: pc.localDescription.sdp });
  }
  async tick() {
    if (this.phase !== 'live' && this.phase !== 'joining') return this.view();
    let r;
    try { r = await this.api('GET', '/api/streams'); } catch { return this.view(); }
    const w = r?.watching?.find((x) => x.stream === this.stream);
    if (!w || w.state === 'ended') { this.reason = w?.reason ?? 'ended'; this.phase = 'ended'; this.#close(); this.#changed(); return this.view(); }
    // The offer asked for by Watch, or the seller's page offered again (it came back): answered.
    if (w.offer && w.offer_n > this.offerN) { try { this.info = w; await this.#answer(w); this.phase = 'live'; this.#changed(); } catch {} }
    for (const s of w.signals.filter((x) => x.n > this.applied)) {
      this.applied = s.n;
      try { if (s.typ === 'ice') for (const c of s.cands) await this.pc?.addIceCandidate({ candidate: c, sdpMid: '0' }); } catch {}
    }
    const more = candsOf(this.pc?.localDescription?.sdp ?? '').filter((c) => !this.sent.has(c));
    if (more.length) { for (const c of more) this.sent.add(c); void this.api('POST', '/api/streams/ice', { stream: this.stream, cands: more.slice(0, CANDS_MAX) }).catch(() => {}); }
    return this.view();
  }
  /** The viewer's chat line: an ordinary message to the seller (POST /api/send), no group. */
  async chat(text) {
    if (!this.info?.from) throw Object.assign(new Error('not watching a stream'), { check: 'stream_state' });
    return this.api('POST', '/api/send', { to: this.info.from, text: String(text) });
  }
  async leave() {
    if (this.stream && this.phase !== 'ended') await this.api('POST', '/api/streams/leave', { stream: this.stream }).catch(() => {});
    this.phase = 'ended'; this.reason = 'left';
    this.#close();
    this.#changed();
    return this.view();
  }
  #close() { if (this.pc) { try { this.pc.close(); } catch {} } this.pc = null; if (this.on) { this.on = false; } try { this.onStream(null); } catch {} }
}
