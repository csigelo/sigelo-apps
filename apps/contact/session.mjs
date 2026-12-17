// SPDX-License-Identifier: AGPL-3.0-only
// Paid video sessions and live-stream seats, held (design/video-sale.md §2, §2b, §6): the state machine beside settle.mjs,
// before any ring. A paid session's order opens its gate (agreement.mjs gateOf); the seller's engine then says `ready`; the
// seller's Start session says `start` and rings the buyer with the ordinary call (call.mjs, untouched: this module never
// places, answers nor ends a call); both count the connected seconds of each call and tell the other (`used`); the seller
// ends it (`close`). No import: the computer's page loads this file as it is (`/session.mjs`, beside ui.js) for the timer
// strip (Meter, stripOf); the host (page.mjs) runs makeSessions.
//
// The messages, label SESSION_LABEL, inside the pairing's end-to-end envelope like any message; content {typ, …}, every
// member checked exactly (an unknown one, a wrong type: dropped):
//   ready  seller  {order (16 hex), session (16 hex), minutes, until (the window's end, unix seconds)}   once paid; again
//                  with more minutes when an added order ("Add 15 min", settle.mjs extend) is paid, the same session
//   start  seller  {session, left_s}   just before the seller's ring; the buyer's app ties the next ring from that seller
//                  within TIE_S to the session
//   used   either  {session, call (32 hex: the call's id, or the stream's), connected_s}   each side's own count after each
//                  call, kept by the other beside its own
//   close  seller  {session, used_s, reason: done | refund | expired}
//
// The count: connected seconds only, paused while the call says "Reconnecting…" (the page's Meter, reading GET /api/calls),
// posted by the page when the call ends; a page that never says (closed mid-call) leaves the host's own count (the Line's
// chat line) after REPORT_S. At NOTICE_S left a notice; at zero "Time is up": a banner, never a hang-up. After a drop the
// seller's card says "<m:ss> left · Call again" until the window ends. The window ends: the seller's engine closes it
// `expired`; the buyer's signs the missed fact (settle.mjs sessionMissed) when its OWN connected count is zero, whatever
// the seller sent (a `close` only ends the session, a `used` of the seller's is kept beside, never counted as held),
// unless two of the seller's rings could have been answered (one that rang RING_MIN_S or longer, or one the buyer
// declined). A `used` is kept only for a call (or stream) this side tied to the session itself, at most CALLS_MAX a
// session. The buyer's "Let <name> call you": the calls switch on for that seller until the window ends, then as it was.
//
//   const S = makeSessions({ carrier, deals, base?, clock?, onLine?, onEvent?, calls? })
//   await S.take(m)            a message with SESSION_LABEL → true (taken)
//   await S.tick()             ready for newly paid orders, windows ended, counts a page never posted
//   await S.start(order)       the seller: `start` sent → { did, session, left_s } (the page then calls as the chat's Call does)
//   S.callSeen(call)           the host's live call (call.mjs Line.current()): tied to a session started within TIE_S
//   S.callEnded(l)             the Line's chat line for an ended call { did, call: { id, state, secs } }
//   await S.used({ session, call, connected_s })   the page's count for a tied call → `used` sent
//   await S.close(session, reason)   the seller: done or refund
//   await S.add(session)       the seller: "Add 15 min", a new order of the same listing (settle.mjs extend)
//   S.letCall(session)         the buyer: the seller's calls ring here until the window ends
//   await S.streamUsed(session, stream, secs)   a stream's seat: its seconds at the stream's end (stream.mjs), `used` sent
//   S.tie(session, stream)     a stream's seat: the stream tied to it (Go live, or its notice at the viewer)
//   S.list({ peer?, order? })  the views, S.live() the session of the live call (the strip's)
export const SESSION_LABEL = 'sigelo-session/0';
export const SESSIONS_V = 'sigelo-sessions/0';
export const TYPS = Object.freeze(['ready', 'start', 'used', 'close']);
export const CLOSES = Object.freeze(['done', 'refund', 'expired']);
/** Seconds: a ring tied to a session at most this long after its `start`; a notice this long before the end; a page's count waited for. */
export const TIE_S = 60, NOTICE_S = 300, REPORT_S = 60, ADD_MIN = 15;
/** A ring of the seller's that counts as one the buyer could have answered: it rang this long, or the buyer declined it. */
export const RING_MIN_S = 20;
/** Calls (and streams) kept a session: a peer's `used` never adds one, the ties stop here. */
export const CALLS_MAX = 32;
const MINUTES_MAX = 480 + 6 * 120;   // a session's minutes and what may be added
const HEX16 = /^[0-9a-f]{16}$/, HEX32 = /^[0-9a-f]{32}$/;
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const bad = (check, message, status = 400) => { throw Object.assign(new Error(message), { check, status }); };
const hex = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); };
export const mss = (s) => { const v = Math.max(0, Math.floor(s)); return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`; };

const KEYS = { ready: ['order', 'session', 'minutes', 'until'], start: ['session', 'left_s'], used: ['session', 'call', 'connected_s'], close: ['session', 'used_s', 'reason'] };
/** A sigelo-session/0 content checked exactly → it, or throws session_message. */
export function checkSession(x) {
  if (!isObj(x) || !TYPS.includes(x.typ)) bad('session_message', `typ: one of ${TYPS.join(', ')}`);
  const want = ['typ', ...KEYS[x.typ]], keys = Object.keys(x);
  if (keys.length !== want.length || !want.every((k) => Object.hasOwn(x, k))) bad('session_message', `${x.typ}: {${want.join(', ')}}`);
  if (!HEX16.test(x.session)) bad('session_message', 'session: 16 hex digits');
  const S = MINUTES_MAX * 60;
  if (x.typ === 'ready' && !(HEX16.test(x.order) && isInt(x.minutes, 1, MINUTES_MAX) && isInt(x.until, 1, 2 ** 40))) bad('session_message', 'ready: order (16 hex), minutes, until');
  if (x.typ === 'start' && !isInt(x.left_s, 0, S)) bad('session_message', 'start: left_s');
  if (x.typ === 'used' && !(HEX32.test(x.call) && isInt(x.connected_s, 0, S))) bad('session_message', 'used: call (32 hex), connected_s');
  if (x.typ === 'close' && !(isInt(x.used_s, 0, S) && CLOSES.includes(x.reason))) bad('session_message', `close: used_s, reason (${CLOSES.join(', ')})`);
  return x;
}

/**
 * The timer strip's reading: left (seconds) → { left_s, text ("27:00"), phase: run | notice (NOTICE_S or less) | up (zero:
 * "Time is up", nothing ends by itself) }.
 */
export function stripOf(left) {
  const l = Math.max(0, Math.floor(left));
  return { left_s: l, text: mss(l), phase: l <= 0 ? 'up' : l <= NOTICE_S ? 'notice' : 'run' };
}
/**
 * The connected seconds of one call (or a stream), from the views GET /api/calls gives at each poll: what the view's `secs`
 * moved on while the call is active and not paused ("Reconnecting…"), summed. A new call id starts again at zero.
 *   const m = new Meter(); m.read(view, paused) → the seconds counted
 */
export class Meter {
  constructor() { this.id = null; this.secs = null; this.counted = 0; }
  read(v, paused = false) {
    if (!v || typeof v.id !== 'string') return this.counted;
    if (v.id !== this.id) { this.id = v.id; this.secs = null; this.counted = 0; }
    const s = Number.isFinite(v.secs) ? v.secs : 0;
    if (v.state === 'active' && this.secs !== null && !paused && s > this.secs) this.counted += s - this.secs;
    this.secs = s;
    return this.counted;
  }
}

/**
 * The engine of one identity. carrier: { statePath, platform: { files, transact }, send(to, content, { label }), contacts() };
 * deals: settle.mjs makeDeals (orders, view, held, extend, sessionMissed); calls: { on(did) → the switch,
 * set(did, on | null) } (page.mjs data.calls: "Let <name> call you" turns it on for the window, then puts it back).
 */
export function makeSessions({ carrier, deals, base = carrier.statePath.replace(/(\.carrier)?\.json$/, ''), clock = carrier.clock, onLine = () => {}, onEvent = () => {}, calls = null }) {
  const F = carrier.platform.files, path = `${base}.sessions.json`;
  const now = () => clock();
  const emit = (e) => { try { onEvent(e); } catch {} };
  const enc = new TextEncoder(), dec = new TextDecoder();
  const fresh = () => ({ v: SESSIONS_V, seq: 0, sessions: {} });
  const read = () => { const b = F.read(path); if (b === null) return fresh(); try { return { ...fresh(), ...JSON.parse(dec.decode(b)) }; } catch { return bad('session_file', `${path} is not JSON: restore it, or remove it to start again`, 500); } };
  const locked = (fn) => carrier.platform.transact(path, () => { const s = read(); const r = fn(s); F.write(path, enc.encode(JSON.stringify(s))); return r; }, 'sigelo sessions');
  const bump = (s, x) => { s.seq += 1; x.seq = s.seq; return x; };
  const send = async (to, content) => {
    try { return await carrier.send(to, content, { label: SESSION_LABEL }); } catch (e) { emit({ type: 'session_send_failed', to, check: e.check ?? 'send', detail: e.message }); return { status: 'refused' }; }
  };
  const nameOf = (did) => carrier.contacts().contacts.find((c) => c.did === did && !c.revoked)?.name ?? null;
  const line = (x, dir, text) => { try { onLine({ did: x.peer, name: nameOf(x.peer), dir, kind: 'session', id: x.order, text }); } catch {} };
  const changed = (x) => emit({ type: 'session', session: x.session, state: x.state });
  const dealView = (id) => { try { return deals.view(id); } catch { return null; } };
  const own = (x) => Object.values(x.calls).reduce((a, c) => a + (c.mine_s ?? c.line_s ?? 0), 0);
  const theirs = (x) => Object.values(x.calls).reduce((a, c) => a + (c.theirs_s ?? 0), 0);
  const leftOf = (x) => Math.max(0, x.minutes * 60 - own(x));
  const byOrder = (s, id) => Object.values(s.sessions).find((x) => x.orders.includes(id)) ?? null;
  const mine = (s, id, role) => {
    const x = s.sessions[id];
    if (!x) bad('session_unknown', `no session ${id} here`, 404);
    if (role && x.role !== role) bad('session_state', role === 'seller' ? 'only the seller does this' : 'only the buyer does this', 409);
    return x;
  };

  // ---- the seller: a paid order's session said ready (and an added order's minutes); windows ended
  async function readyAll() {
    const t = now();
    for (const o of deals.orders().orders) {
      const g = o.gate;
      if (o.role !== 'seller' || !g?.open || o.held || byOrder(read(), o.id)) continue;
      const of = o.add_of ? byOrder(read(), o.add_of) : null;
      if (o.add_of && !of) continue;
      const x = locked((s) => {
        if (byOrder(s, o.id)) return null;
        // An added order paid after the session closed: the session open again with its minutes (paid time stays usable).
        if (of) { const y = s.sessions[of.session]; y.orders.push(o.id); y.minutes += g.minutes; y.until = Math.max(y.until, g.until ?? y.until); if (y.state !== 'ready') { y.state = 'ready'; y.closed = null; y.reopened = o.id; } return bump(s, y); }
        const y = { session: hex(8), role: 'seller', peer: o.peer, order: o.id, orders: [o.id], kind: g.kind, minutes: g.minutes, until: g.until ?? t + g.window_days * 86400, state: 'ready', calls: {}, started: null, tie: null, rang: 0, closed: null, at: t };
        s.sessions[y.session] = y;
        return bump(s, y);
      });
      if (!x) continue;
      // An added order's ready names that order (the buyer checks its own copy of it is paid).
      await send(x.peer, { typ: 'ready', order: of ? o.id : x.order, session: x.session, minutes: x.minutes, until: x.until });
      line(x, 'out', of ? `${ADD_MIN} min added · ${mss(leftOf(x))} left` : x.kind === 'stream' ? `Seat ready · ${x.minutes} min` : `Session ready · ${x.minutes} min`);
      changed(x);
    }
  }
  async function tick() {
    await readyAll();
    const t = now();
    for (const x0 of Object.values(read().sessions)) {
      // A page that never posted its count: the host's own (the Line's), REPORT_S after the call ended.
      for (const [id, c] of Object.entries(x0.calls)) if (c.ended !== null && c.mine_s === null && t - c.ended >= REPORT_S && (c.line_s ?? 0) > 0) await used({ session: x0.session, call: id, connected_s: c.line_s });
      const x = read().sessions[x0.session];
      // The buyer judges a window once at its end, closed by the seller or not (a `close` never spares the missed fact).
      const judge = x.role === 'buyer' && !x.judged && (x.state === 'ready' || (x.state === 'closed' && x.closed));
      if (t < x.until || (x.state !== 'ready' && !judge)) {
        if (x.let && t >= x.let.until) restoreLet(x.session);
        continue;
      }
      if (x.role === 'seller') { await close(x.session, 'expired'); continue; }
      if (x.let) restoreLet(x.session);
      // The buyer: its own connected count zero, and no two rings of the seller's it could have answered: the missed fact.
      if (own(x) === 0 && x.rang < 2) {
        try { await deals.sessionMissed(x.order); } catch (e) { emit({ type: 'session_missed_failed', check: e.check, detail: e.message }); }
        const y = locked((s) => { const z = s.sessions[x.session]; z.state = 'missed'; z.judged = t; return bump(s, z); });
        changed(y);
      } else {
        const y = locked((s) => { const z = s.sessions[x.session]; z.state = 'closed'; z.judged = t; return bump(s, z); });
        changed(y);
      }
    }
  }

  // ---- the messages
  async function take(m) {
    if (!isObj(m) || m.label !== SESSION_LABEL) return false;
    let x;
    try { x = checkSession(m.content); } catch (e) { emit({ type: 'session_dropped', check: e.check, detail: e.message }); return true; }
    const s0 = read(), y = s0.sessions[x.session];
    if (y && y.peer !== m.from) return true;
    if (x.typ === 'ready') {
      // The buyer: only for a paid order of mine with that seller, its gate open.
      const o = dealView(x.order), g = o?.gate;
      if (!o || o.role !== 'buyer' || o.peer !== m.from || !g?.open) { emit({ type: 'session_dropped', check: 'session_order', detail: 'ready for no paid order of mine' }); return true; }
      if (y && y.role !== 'buyer') return true;
      const z = locked((s) => {
        const w = s.sessions[x.session];
        if (w) {
          // An added order (a new one of mine, paid) after the session closed: open again, judged again at the new end.
          if (!w.orders.includes(x.order)) { w.orders.push(x.order); if (w.state !== 'ready') { w.state = 'ready'; w.closed = null; w.judged = null; } }
          w.minutes = Math.max(w.minutes, x.minutes); w.until = Math.max(w.until, x.until); return bump(s, w);
        }
        const n = { session: x.session, role: 'buyer', peer: m.from, order: x.order, orders: [x.order], kind: g.kind, minutes: x.minutes, until: x.until, state: 'ready', calls: {}, started: null, tie: null, rang: 0, closed: null, at: now() };
        s.sessions[x.session] = n;
        return bump(s, n);
      });
      line(z, 'in', y ? `Time added · ${z.minutes} min in all` : z.kind === 'stream' ? `Seat ready · ${z.minutes} min` : `Session ready · ${z.minutes} min`);
      changed(z);
      return true;
    }
    if (!y) return true;
    if (x.typ === 'start') {
      if (y.role !== 'buyer' || y.state !== 'ready' || now() > y.until) return true;
      const z = locked((s) => { const w = s.sessions[x.session]; w.started = { at: now(), left_s: Math.min(x.left_s, w.minutes * 60) }; w.tie = now() + TIE_S; return bump(s, w); });
      changed(z);
    } else if (x.typ === 'used') {
      // Only for a call (or stream) this side tied to the session itself: a made-up call id adds nothing.
      if (!y.calls[x.call]) { emit({ type: 'session_dropped', check: 'session_call', detail: 'used for a call not tied here' }); return true; }
      const z = locked((s) => { const w = s.sessions[x.session]; const c = w.calls[x.call]; c.theirs_s = Math.min(x.connected_s, w.minutes * 60); return bump(s, w); });
      changed(z);
    } else if (x.typ === 'close') {
      if (y.role !== 'buyer' || y.closed) return true;
      const z = locked((s) => { const w = s.sessions[x.session]; w.closed = { reason: x.reason, used_s: x.used_s, at: now() }; if (w.state !== 'missed') w.state = 'closed'; return bump(s, w); });
      if (z.let) restoreLet(z.session);
      line(z, 'in', x.reason === 'expired' ? `Window ended · ${mss(x.used_s)} held` : `Ended by the seller · ${mss(x.used_s)} held${x.reason === 'refund' ? ' · the unused time can be refunded' : ''}`);
      changed(z);
    }
    return true;
  }

  // ---- the seller's Start session (and Call again): `start`, then the page rings as the chat's Call button does
  async function start(order) {
    const s0 = read(), x = byOrder(s0, order);
    if (!x) bad('session_unknown', 'no session for that order here (not paid yet?)', 404);
    if (x.role !== 'seller') bad('session_state', 'the seller calls the buyer', 409);
    if (x.kind !== 'session') bad('session_state', 'a live stream goes live from its card, not by a call', 409);
    if (x.state !== 'ready') bad('session_state', 'this session ended', 409);
    if (now() > x.until) bad('session_window', 'the window of this session ended', 409);
    // The order still open: not disputed, not refunded.
    const o = dealView(x.order);
    if (!o?.gate?.open) bad('session_order', 'this order is no longer open (disputed or ended): no session to start', 409);
    if (o.refund?.status === 'refunded') bad('session_order', 'this order was refunded: no session to start', 409);
    const left = leftOf(x);
    if (left <= 0) bad('session_used', 'no time left: add some first', 409);
    const y = locked((s) => { const w = s.sessions[x.session]; w.started = { at: now(), left_s: left }; w.tie = now() + TIE_S; return bump(s, w); });
    await send(y.peer, { typ: 'start', session: y.session, left_s: left });
    changed(y);
    return { did: y.peer, session: y.session, left_s: left };
  }
  /** The host's live call (Line.current(): { id, did, dir, state, … } or null): tied to a session waiting for it. */
  const looked = new Map();   // call id → how often looked at (a call goes on changing: looked at a few times, then left)
  function callSeen(c) {
    if (!c || typeof c.id !== 'string' || !HEX32.test(c.id)) return null;
    const n = looked.get(c.id) ?? 0;
    if (n >= 8) return null;
    looked.set(c.id, n + 1);
    if (looked.size > 64) looked.delete(looked.keys().next().value);
    const s0 = read(), t = now();
    if (Object.values(s0.sessions).some((x) => x.calls[c.id])) return null;
    const x = Object.values(s0.sessions).find((w) => w.peer === c.did && w.state === 'ready' && w.tie !== null && t <= w.tie && (w.role === 'seller' ? c.dir === 'out' : c.dir === 'in') && Object.keys(w.calls).length < CALLS_MAX);
    if (!x) return null;
    const y = locked((s) => {
      const w = s.sessions[x.session];
      w.calls[c.id] = { at: t, base: w.role === 'seller' ? leftOf(w) : Math.min(w.started?.left_s ?? leftOf(w), leftOf(w)), mine_s: null, line_s: null, theirs_s: null, state: null, ended: null };
      w.tie = null; w.live = c.id;
      return bump(s, w);
    });
    changed(y);
    return y.session;
  }
  /** The Line's chat line of an ended call: its own count, kept until the page posts its (or REPORT_S passes). */
  function callEnded(l) {
    const id = l?.call?.id;
    if (typeof id !== 'string') return;
    const x = Object.values(read().sessions).find((w) => w.calls[id]);
    if (!x) return;
    const y = locked((s) => {
      const w = s.sessions[x.session], c = w.calls[id];
      c.ended = now(); c.state = l.call.state ?? null; c.line_s = Number.isSafeInteger(l.call.secs) ? l.call.secs : 0;
      // A ring of the seller's the buyer could have answered (it rang RING_MIN_S or longer, or was declined here): counted;
      // twice, no missed fact (the refund rule). A ring hung up within seconds counts for nothing.
      if (!c.line_s && (c.state === 'declined' || (['missed', 'no_answer'].includes(c.state) && c.ended - c.at >= RING_MIN_S))) w.rang += 1;
      if (w.live === id) w.live = null;
      return bump(s, w);
    });
    if (y.calls[id].line_s > 0 && y.state === 'ready') line(y, y.role === 'seller' ? 'out' : 'in', `${mss(Math.max(0, y.minutes * 60 - Math.max(own(y), y.calls[id].line_s)))} left`);
    changed(y);
  }
  /** The page's count for a tied call (its Meter): kept, and told to the other side. */
  async function used({ session, call, connected_s: cs, as = null }) {
    if (!HEX32.test(String(call)) || !isInt(cs, 0, MINUTES_MAX * 60)) bad('body', 'call: a call id (32 hex); connected_s: whole seconds');
    const x = mine(read(), String(session));
    // A remote control (chat scope) counts for the buyer only: the seller's own count is set on the seller's own page.
    if (as !== null && x.role !== as) bad('scope', 'the seller\'s count is set on the seller\'s own device, not by a remote control', 403);
    const c0 = x.calls[call];
    if (!c0) bad('session_unknown', 'that call is not this session\'s', 404);
    const y = locked((s) => { const w = s.sessions[x.session], c = w.calls[call]; c.mine_s = Math.min(cs, c.line_s ?? cs, w.minutes * 60); return bump(s, w); });
    await send(y.peer, { typ: 'used', session: y.session, call, connected_s: y.calls[call].mine_s });
    changed(y);
    return view(y);
  }
  /** A stream's seat (stream.mjs): its seconds at the stream's end (the seller's End, the viewer's Leave or the end told),
   *  kept as a call-like count under the stream's id and told to the other side (used). Either side. */
  async function streamUsed(session, streamId, secs) {
    if (!HEX32.test(String(streamId)) || !isInt(secs, 0, MINUTES_MAX * 60)) bad('body', 'stream: 32 hex; secs: whole seconds');
    const x = mine(read(), String(session));
    if (x.kind !== 'stream') bad('session_state', 'only a stream\'s seat', 409);
    if (!x.calls[streamId] && Object.keys(x.calls).length >= CALLS_MAX) bad('session_state', 'too many streams on this seat', 409);
    locked((s) => { const w = s.sessions[x.session]; w.calls[streamId] ??= { at: now(), base: leftOf(w), mine_s: null, line_s: null, theirs_s: null, state: null, ended: null }; const c = w.calls[streamId]; c.line_s = Math.max(c.line_s ?? 0, secs); c.ended = now(); c.state = 'done'; return bump(s, w); });
    return used({ session: x.session, call: streamId, connected_s: secs });
  }
  /** A stream tied to its seat (the seller's Go live, the viewer's notice of it): this side's own record, so the other's
   *  `used` for it is kept. Quiet: no message. */
  function tie(session, streamId) {
    const x = read().sessions[String(session)];
    if (!x || x.kind !== 'stream' || !HEX32.test(String(streamId)) || x.calls[streamId] || Object.keys(x.calls).length >= CALLS_MAX) return false;
    locked((s) => { const w = s.sessions[x.session]; w.calls[streamId] ??= { at: now(), base: leftOf(w), mine_s: null, line_s: null, theirs_s: null, state: null, ended: null }; return bump(s, w); });
    return true;
  }
  async function close(session, reason = 'done') {
    if (!CLOSES.includes(reason)) bad('body', `reason: ${CLOSES.join(', ')}`);
    const x = mine(read(), String(session), 'seller');
    if (x.state !== 'ready') bad('session_state', 'this session ended already', 409);
    const u = Math.min(own(x), x.minutes * 60);
    const y = locked((s) => { const w = s.sessions[x.session]; w.closed = { reason, used_s: u, at: now() }; w.state = 'closed'; return bump(s, w); });
    await send(y.peer, { typ: 'close', session: y.session, used_s: u, reason });
    for (const o of y.orders) { try { deals.held(o); } catch {} }
    line(y, 'out', reason === 'expired' ? `Window ended · ${mss(u)} held` : `Ended · ${mss(u)} held${reason === 'refund' ? ' · the unused time can be refunded' : ''}`);
    changed(y);
    return view(y);
  }
  async function add(session) {
    const x = mine(read(), String(session), 'seller');
    if (x.kind !== 'session' || x.state !== 'ready') bad('session_state', 'time is added to a session going on', 409);
    return deals.extend(x.orders.at(-1), ADD_MIN);
  }
  function letCall(session) {
    const x = mine(read(), String(session), 'buyer');
    if (!calls) bad('session_state', 'calls are not taken here', 409);
    if (x.state !== 'ready' || now() >= x.until) bad('session_window', 'the window of this session ended', 409);
    const was = calls.on(x.peer);
    const y = locked((s) => { const w = s.sessions[x.session]; w.let = { until: w.until, was: w.let ? w.let.was : was }; return bump(s, w); });
    calls.set(x.peer, true);
    changed(y);
    return view(y);
  }
  function restoreLet(session) {
    const x = read().sessions[session];
    if (!x?.let) return;
    // Back as it was, unless another session with that seller still wants it on.
    const others = Object.values(read().sessions).some((w) => w.session !== session && w.peer === x.peer && w.let && w.state === 'ready');
    if (!others && calls) calls.set(x.peer, x.let.was === true ? true : x.let.was === false ? false : null);
    const y = locked((s) => { const w = s.sessions[session]; w.let = null; return bump(s, w); });
    changed(y);
  }

  // ---- reads
  function addOf(x) {
    if (x.role !== 'seller' || x.kind !== 'session') return null;
    const o = dealView(x.order), l = o?.lines?.[0], mins = o?.ag?.body?.deliverable?.minutes;
    if (!l || !mins) return null;
    const gross = BigInt(o.ag.body.gross), all = BigInt(mins);
    return { minutes: ADD_MIN, gross: String((2n * gross * BigInt(ADD_MIN) + all) / (2n * all)), currency: o.ag.body.currency };
  }
  function view(x) {
    const t = now(), last = Object.entries(x.calls).filter(([, c]) => c.ended !== null).sort((a, b) => a[1].ended - b[1].ended).at(-1);
    const live = x.live && x.calls[x.live] ? { call: x.live, base_s: x.calls[x.live].base ?? leftOf(x) } : null;
    return { session: x.session, role: x.role, peer: x.peer, name: nameOf(x.peer), kind: x.kind, order: x.order, orders: [...x.orders], minutes: x.minutes, until: x.until,
      state: x.state, used_s: own(x), their_s: theirs(x), left_s: leftOf(x), live, closed: x.closed, rang: x.rang, tie: x.tie !== null && t <= x.tie,
      last: last ? { call: last[0], state: last[1].state, secs: last[1].mine_s ?? last[1].line_s ?? 0 } : null,
      ...(x.role === 'buyer' && { let: x.let ? { until: x.let.until } : null, can_call: calls ? calls.on(x.peer) === true : null, started: x.started }),
      ...(x.role === 'seller' && { add: x.state === 'ready' ? addOf(x) : null }), seq: x.seq };
  }
  function list({ peer, order, since = 0 } = {}) {
    const s = read();
    return { sessions: Object.values(s.sessions).filter((x) => (peer === undefined || x.peer === peer) && (order === undefined || x.orders.includes(order)) && (x.seq ?? 0) > since).sort((a, b) => a.seq - b.seq).map(view), seq: s.seq };
  }
  /** The session of the host's live call, as the strip reads it; null without one. */
  function liveView() { const x = Object.values(read().sessions).find((w) => w.live); return x ? view(x) : null; }
  const get = (id) => view(mine(read(), String(id)));
  // A host that stopped mid-call (its end never came): the live marks cleared and those calls ended now, so a later call
  // ties and shows its strip; the page's count (POST used) is still taken for them.
  try {
    if (F.read(path) !== null && Object.values(read().sessions).some((x) => x.live)) locked((s) => { for (const w of Object.values(s.sessions)) { if (!w.live) continue; const c = w.calls[w.live]; if (c && c.ended === null) { c.ended = now(); c.state = 'lost'; } w.live = null; bump(s, w); } });
  } catch {}
  return { path, take, tick, start, callSeen, callEnded, used, close, add, letCall, streamUsed, tie, list, live: liveView, get, read };
}

/**
 * The /api/sessions routes (UI-API.md "Sessions") over one engine; serial(fn) runs a write in turn; changed() after one.
 *   GET  /api/sessions?contact=&order=   the views          GET /api/sessions/live   the live call's session, or null
 *   POST /api/sessions/start {order}     the seller → { did, session, left_s }: the page then calls did as the Call button does
 *   POST /api/sessions/used {session, call, connected_s}    POST /api/sessions/close {session, reason}
 *   POST /api/sessions/add {session}     the seller: Add 15 min (a new order)     POST /api/sessions/let {session}   the buyer
 */
export function sessionRoutes({ S, serial = (f) => f(), changed = () => {} }) {
  const w = (fn) => (b, q) => serial(async () => { const r = await fn(b ?? {}, q); changed(); return r; });
  const str = (v, what) => (typeof v === 'string' && v.length <= 64 ? v : bad('body', `${what}: an id`));
  return {
    'GET /api/sessions': (_, q) => S.list({ ...(q?.get?.('contact') && { peer: q.get('contact') }), ...(q?.get?.('order') && { order: q.get('order') }) }),
    'GET /api/sessions/live': () => ({ session: S.live() }),
    'POST /api/sessions/start': w((b) => S.start(str(b['order'], 'order'))),
    // as: 'buyer' from a remote control of chat scope (sigelo-agent-remote.ts remoteCall): the buyer's count only.
    'POST /api/sessions/used': w((b) => S.used({ session: str(b['session'], 'session'), call: b['call'], connected_s: b['connected_s'], as: b['as'] === undefined ? null : b['as'] === 'buyer' ? 'buyer' : bad('body', 'as: buyer') })),
    'POST /api/sessions/close': w((b) => S.close(str(b['session'], 'session'), b['reason'] ?? 'done')),
    'POST /api/sessions/add': w((b) => S.add(str(b['session'], 'session'))),
    'POST /api/sessions/let': w((b) => S.letCall(str(b['session'], 'session'))),
  };
}
