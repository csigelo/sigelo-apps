// SPDX-License-Identifier: AGPL-3.0-only
// Voice calls (THREAT-MODEL §2.20, §3.17; apps/agent/UI-API.md "Calls"): 1:1 audio between two paired people, the media WebRTC (Opus, DTLS-SRTP) in the page's
// own RTCPeerConnection, the signalling `sigelo-call/0` messages inside the pairing's signed envelopes. No import: the
// computer's page loads this file as it is (`/call.mjs`, beside ui.js), the phone app through its import map.
//
// Two halves:
//   Line   the host's, where the carrier runs (page.mjs: Node under `sigelo-agent ui`, the page itself in the phone
//          app): what comes and goes over the relay, who may ring here, the ring's timers, glare, busy, "unavailable"
//          with no page to ring, the chat lines ("Call · 3:12", "Missed call"); the /api/calls* routes (callRoutes).
//   Phone  the page's (ui.js): the microphone, the RTCPeerConnection (a fresh DTLS certificate per call), batched
//          candidates, the ICE timers and restarts, mute; it reaches its Line only through /api/calls*.
//
// The messages, content {typ, id, …}, id 32 hex, kept apart by the carrier (CALL_LABEL, CALL_SEND: never in
// the inbox, the log, MCP; `watch` answers a ring `end unavailable`):
//   ring     caller   {attempt: 1, sdp (the offer, no address in it: ringSdp), exp (iat + 60 s), text (what an older app shows), pad}
//   ringing  callee   {}   (only to a contact this side shares presence with: it says "online")
//   answer   callee   {attempt, sdp, pad}   (attempt 1: the ring accepted; n > 1: a restart answered)
//   cands    either   {attempt, cands: ["candidate:…"]}   the candidates gathered after the offer or answer left, once; the
//                     caller's first ones only after the answer came (the ring carries no address: a callee that never
//                     accepts learns none of the caller's, LAN or public)
//   restart  caller   {attempt n + 1, sdp (an ICE-restart offer), pad}
//   end      either   {reason}   hangup declined busy no_answer cancelled lost no_path unavailable
// ring, answer and restart are padded to PAD characters of JSON, so their size tells nothing. Every field is checked
// exactly (an unknown key, a wrong type: dropped); an SDP must hold one audio stream and exactly one sha-256 DTLS
// fingerprint, which the envelope's signature binds to the pairing's identities: a relay cannot stand in the middle.
//
// Timers: the caller gives up at RING_S (end no_answer); a ring past its exp is a "Missed call"; a ring with no page
// here that can take it (none polled GET /api/calls?rtc=1 within PAGE_MS) gets `end unavailable`; ICE has ICE_MS after
// the answer, else end no_path ("Could not connect directly from these two networks.", or with a TURN server offered
// "Could not connect, not even through the relay host."). TURN (2026-11-26, for everyone): the Line's host asks its relay
// for a credential (carrier.turnServer, relay/turn.mjs) at each connection (GET /api/calls/turn), again at a restart once
// within TURN_FRESH_S of its expiry; the policy stays "all" (a direct pair preferred); the screen says "Via relay" while
// the selected pair has a relayed candidate (getStats). "Always relay my media" (Settings, per
// profile; SIGELO_ICE_POLICY=relay on a computer): GET /api/calls/turn says policy "relay", the connection is made with
// iceTransportPolicy "relay" and only relayed candidates leave this page, their related address zeroed (relayOnly):
// the contact never learns this device's addresses; a relay with no TURN to offer: RELAY_ONLY at once, nothing rung;
// roaming (Wi-Fi to mobile data, a new address): disconnected DISCONNECTED_MS (2 s), or failed, or the shell's network
// change → the caller restarts ICE with a fresh offer, again every RETRY_MS while it does not connect; both screens say
// "Reconnecting…"; LOST_MS (30 s) after the drop → end lost, "Connection lost" on the screen and in the chat. Weak links:
// Opus asked mono, DTX, in-band FEC, ptime 20, at most MAX_BPS (16 kbit/s); every STATS_MS the far end's RTCP (loss,
// round trip) steps this side's bitrate down to MIN_BPS (8 kbit/s) under loss, back up once clean, and sets the screen's
// three bars. Signalling late or out of order: candidates wait for their description, a repeat is dropped, a restart's
// candidates that come before it wait for it, an end that comes before its ring makes that ring a missed call. Glare (two rings crossing): the call
// of the smaller original DID stands, the other side drops its own and takes the ring at once (both wanted the call).
// A second call while one is live gets `end busy`; so does a ring while the phone is in another app's call (a GSM call, another
// VoIP app: the host's alert answers { busy }, nothing rings), which stays here as a "Missed call". busy and unavailable, like
// ringing, go only to a contact shown this side's presence (each says the carrier runs): another one hears nothing and its call
// rings out ("No answer").
//
// Ringing with the app closed: not here. A ring waits at the relay; whatever wakes the app within its 60 s
// (the push build, apps/agent/UI-API.md "Push") finds it in the first drain and rings through Line's `alert` hook; later than that
// it is a "Missed call". That hook is the seam: alert({on, id, did, name}) — the phone app's ringtone and heads-up today.

export const CALL_LABEL = 'sigelo-call/0';
export const TYPS = Object.freeze(['ring', 'ringing', 'answer', 'cands', 'restart', 'end']);
export const REASONS = Object.freeze(['hangup', 'declined', 'busy', 'no_answer', 'cancelled', 'lost', 'no_path', 'unavailable']);
/** Seconds: the caller's wait, a ring's life. */
export const RING_S = 45, EXP_S = 60;
/** Milliseconds: gathering before an answer or a restart goes (the ring waits for none), before the late candidates go; ICE after the answer; a disconnection
 *  before the restart, then before the call is lost; a page's last poll for a ring to wait for it; an ended call shown. */
export const GATHER_MS = 1000, LATE_MS = 5000, ICE_MS = 15000, DISCONNECTED_MS = 2000, RETRY_MS = 8000, LOST_MS = 30000, PAGE_MS = 10000, KEEP_MS = 30000;
/** Weak links: Opus at most MAX_BPS, at least MIN_BPS, stepped by the far end's RTCP every STATS_MS. */
export const MAX_BPS = 16000, MIN_BPS = 8000, STEP_BPS = 4000, STATS_MS = 3000;
/** A contact's busy or unavailable answers: at most one per REPLY_MS (a flood of rings costs this side one message a while). */
export const REPLY_MS = 30000;
export const PAD = 8192, SDP_MAX = 6144, CANDS_MAX = 16, CAND_MAX = 512, ATTEMPT_MAX = 100, TEXT_MAX = 200;
/** A contact's candidate batches kept per attempt (cands) or video connection (vcands): past it they are dropped (counted).
 *  One batch is what a call sends (its late candidates); a contact that floods them grew call.signals, and every view, unbounded. */
export const BATCHES_MAX = 64;
export const OLD_TEXT = 'Calling you on sigelo: update to answer';
export const NO_PATH = 'Could not connect directly from these two networks.';
export const NO_PATH_RELAYED = 'Could not connect, not even through the relay host.';
/** "Always relay my media" on and the relay gives no TURN: calls and direct transfers fail at once with this sentence. */
export const RELAY_ONLY = 'Relay only is on and this relay offers no relay path.';
/** ICE policy from a setting or SIGELO_ICE_POLICY: "relay" when either says so, else "all". */
export const policyOf = (...v) => (v.some((x) => x === true || x === 'relay') ? 'relay' : 'all');
/** Seconds: a TURN credential this close to its expiry is fetched again before an ICE restart gathers. */
export const TURN_FRESH_S = 600;
export const STUN_PORT = 3478;
/** A call's audio outputs where the host has a shell that switches them (the Android app: CallService), in the screen's order. */
export const ROUTES = Object.freeze(['earpiece', 'speaker', 'bluetooth', 'wired']);

const ID = /^[0-9a-f]{32}$/;
const bad = (check, message, status = 400) => { throw Object.assign(new Error(message), { check, status }); };
const isInt = (v) => Number.isSafeInteger(v);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const newCallId = () => { const b = new Uint8Array(16); globalThis.crypto.getRandomValues(b); return hex(b); };
export const mss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** STUN as transfers use it (transfer-engine.mjs stunFor): this side's relay host and the contact's, port 3478. */
export const stunOf = (...relays) => [...new Set(relays.filter((r) => typeof r === 'string' && r !== '').map((r) => r.replace(/:\d+$/, '')))].map((h) => `${h}:${STUN_PORT}`);
/** STUN ['host:port', …] and TURN ({ urls, username, credential } | null) → RTCIceServer[] (as rtc-web.mjs iceServers). */
export const iceServersOf = (stun, turn = null) => [...(stun.length ? [{ urls: stun.map((s) => `stun:${s}`) }] : []),
  ...(turn ? [{ urls: [...turn.urls], username: turn.username, credential: turn.credential }] : [])];
/** getStats() → true when the selected candidate pair has a relayed (TURN) candidate on either side, false when it has
 *  none, null when no pair is selected yet. */
export function relayedOf(report) {
  const by = new Map(), pairs = [];
  let selected = null;
  report.forEach((x) => { by.set(x.id, x); if (x.type === 'transport' && x.selectedCandidatePairId) selected = x.selectedCandidatePairId; if (x.type === 'candidate-pair') pairs.push(x); });
  const pair = (selected && by.get(selected)) || pairs.find((x) => x.selected) || pairs.find((x) => x.nominated && x.state === 'succeeded');
  if (!pair) return null;
  return [by.get(pair.localCandidateId), by.get(pair.remoteCandidateId)].some((c) => c?.candidateType === 'relay');
}
/** An SDP or candidate lines as they leave under the relay policy: only relayed candidates, their related address
 *  (raddr/rport: the mapped public address a TURN allocation reports) zeroed, as a browser hides it. A host or srflx
 *  candidate (none is gathered under "relay"; this is the second fence) is dropped. Lines or one string, either form. */
export function relayOnly(x) {
  const one = (l) => {
    const m = /^(a=)?candidate:/i.test(l) ? / typ (\S+)/.exec(l) : null;
    if (!m) return l;
    return m[1] === 'relay' ? l.replace(/ raddr \S+ rport \d+/, ' raddr 0.0.0.0 rport 0') : null;
  };
  if (Array.isArray(x)) return x.map(one).filter((l) => l !== null);
  return String(x).split(/\r?\n/).map(one).filter((l) => l !== null).join('\r\n');
}
/** A `.local` (multicast DNS) candidate dropped, as rtc-web.mjs does: resolving one would put an mDNS socket on the LAN. */
export const noMdns = (sdp) => sdp.split(/\r?\n/).filter((l) => !/^a=candidate:.* [0-9a-f-]+\.local /i.test(l)).join('\r\n');
const candsIn = (sdp) => (String(sdp).match(/^a=candidate:.*$/gm) ?? []).map((l) => l.slice(2).trim());

/** The ring's offer with no address in it: candidate lines gone, the connection and RTCP addresses 0.0.0.0, the port 9
 *  (RFC 8840 §4.3.1's values for "none gathered yet"). The caller's candidates follow in `cands` once the answer came. */
export const ringSdp = (sdp) => String(sdp).split(/\r?\n/).filter((l) => !/^a=(candidate:|end-of-candidates)/i.test(l))
  .map((l) => l.replace(/^c=IN IP[46] \S+/i, 'c=IN IP4 0.0.0.0').replace(/^m=(\S+) \d+/, 'm=$1 9').replace(/^a=rtcp:\d+ IN IP[46] \S+/i, 'a=rtcp:9 IN IP4 0.0.0.0')).join('\r\n');

/** An SDP as a call takes it: ASCII, one audio stream, exactly one sha-256 DTLS fingerprint; else refused. */
export function checkSdp(sdp) {
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > SDP_MAX) bad('sdp', `an SDP of 1 to ${SDP_MAX} characters`);
  if (!sdp.startsWith('v=0') || /[^\x20-\x7e\r\n\t]/.test(sdp)) bad('sdp', 'not an SDP');
  const fp = sdp.match(/^a=fingerprint:.*$/gim) ?? [];
  if (fp.length !== 1) bad('sdp_fingerprint', `exactly one DTLS fingerprint, not ${fp.length}`);
  if (!/^a=fingerprint:sha-256 ([0-9a-f]{2}:){31}[0-9a-f]{2}\s*$/i.test(fp[0])) bad('sdp_fingerprint', 'the fingerprint is not sha-256');
  const m = sdp.match(/^m=\S+/gm) ?? [];
  if (m.length !== 1 || m[0] !== 'm=audio') bad('sdp_media', 'one audio stream, nothing else');
  return sdp;
}
const checkCands = (l) => {
  if (!Array.isArray(l) || l.length === 0 || l.length > CANDS_MAX) bad('cands', `1 to ${CANDS_MAX} candidates`);
  for (const c of l) if (typeof c !== 'string' || c.length > CAND_MAX || !/^candidate:[\x20-\x7e]+$/.test(c)) bad('cands', 'a candidate line');
  return l;
};
const KEYS = { ring: ['attempt', 'sdp', 'exp', 'text'], ringing: [], answer: ['attempt', 'sdp'], cands: ['attempt', 'cands'], restart: ['attempt', 'sdp'], end: ['reason'] };
const PADDED = new Set(['ring', 'answer', 'restart']);

/** A sigelo-call/0 content checked exactly → the same object; refused (check call, sdp…) otherwise. */
export function checkSignal(x) {
  if (x === null || typeof x !== 'object' || Array.isArray(x)) bad('call', 'an object');
  if (VIDEO_TYPS.includes(x.typ)) return checkVideoSignal(x);   // video: its own messages and checks (below)
  if (!TYPS.includes(x.typ)) bad('call', 'typ: one of ' + TYPS.join(', '));
  if (typeof x.id !== 'string' || !ID.test(x.id)) bad('call', 'id: 32 hex digits');
  const want = new Set(['typ', 'id', ...KEYS[x.typ], ...(PADDED.has(x.typ) ? ['pad'] : [])]);
  for (const k of Object.keys(x)) if (!want.has(k)) bad('call', `${x.typ}: no member ${JSON.stringify(k).slice(0, 40)}`);
  for (const k of KEYS[x.typ]) if (x[k] === undefined) bad('call', `${x.typ}: ${k} missing`);
  if (x.pad !== undefined && (typeof x.pad !== 'string' || x.pad.length > PAD || /[^.]/.test(x.pad))) bad('call', 'pad: dots');
  if (x.attempt !== undefined && (!isInt(x.attempt) || x.attempt < 1 || x.attempt > ATTEMPT_MAX)) bad('call', `attempt: 1 to ${ATTEMPT_MAX}`);
  if (x.typ === 'ring' && x.attempt !== 1) bad('call', 'ring: attempt 1');
  if (x.typ === 'restart' && x.attempt < 2) bad('call', 'restart: attempt 2 or more');
  if (x.sdp !== undefined) checkSdp(x.sdp);
  if (x.typ === 'ring' && (!isInt(x.exp) || x.exp < 0)) bad('call', 'exp: unix seconds');
  if (x.typ === 'ring' && (typeof x.text !== 'string' || x.text.length > TEXT_MAX)) bad('call', 'text: a line');
  if (x.typ === 'cands') checkCands(x.cands);
  if (x.typ === 'end' && !REASONS.includes(x.reason)) bad('call', 'reason: one of ' + REASONS.join(', '));
  return x;
}

// ================================================================ video (design/calls.md "Video")
// Opt-in, on a call already taken: a SECOND RTCPeerConnection beside the call's, video only, its own ICE and DTLS (a fresh
// certificate), the same STUN, TURN and relay policy; the call's own connection, its SDP and its restarts are never touched
// (an audio-only call is the call above, message for message). Four more sigelo-call/0 messages, only once answered:
//   voffer   caller   {seq, sdp, pad}   the video connection seq (1, 2, … a fresh one after a failure); always the caller's
//                     (one side offers: no glare), at its Camera or at the callee's vstate on
//   vanswer  callee   {seq, sdp, pad}
//   vcands   either   {seq, cands}      the late candidates of connection seq
//   vstate   either   {seq, cam}        this side's camera: on, off, paused (weak connection, or the screen away); seq counts
// voffer and vanswer padded to VPAD characters of JSON; an SDP must hold one video stream and exactly one sha-256 DTLS
// fingerprint, as the call's. An older app drops these as an unknown typ: the caller's offer then goes unanswered and the
// screen says VIDEO_NONE after VIDEO_WAIT_MS. Audio first: the video sender is capped (VIDEO_BPS, VIDEO_RELAY_BPS through
// TURN, 15 fps, motion kept over resolution, priority very-low) and pauses itself while the call's own reading (its loss,
// round trip, bitrate stepped down, Reconnecting) says the link is weak; it resumes after VIDEO_CLEAN clean reads.
export const VIDEO_TYPS = Object.freeze(['voffer', 'vanswer', 'vcands', 'vstate']);
export const VCAMS = Object.freeze(['on', 'off', 'paused']);
export const VPAD = 16384, VSDP_MAX = 12288, VSEQ_MAX = 1000000;
/** The camera asked: 320 × 240 at 15 fps, at most 640 × 480. */
export const VIDEO = Object.freeze({ width: { ideal: 320, max: 640 }, height: { ideal: 240, max: 480 }, frameRate: { ideal: 15, max: 15 } });
/** Bits a second: the video sender's cap, direct and through TURN. */
export const VIDEO_BPS = 300000, VIDEO_RELAY_BPS = 150000;
/** Milliseconds for an answer to a voffer (or for the caller's offer after this side's vstate on); clean reads before resuming. */
export const VIDEO_WAIT_MS = 15000, VIDEO_CLEAN = 3;
export const VIDEO_NONE = 'No video from their app: it may need an update.';
const VKEYS = { voffer: ['seq', 'sdp'], vanswer: ['seq', 'sdp'], vcands: ['seq', 'cands'], vstate: ['seq', 'cam'] };
const VPADDED = new Set(['voffer', 'vanswer']);
/** A video connection's SDP: ASCII, one video stream, exactly one sha-256 DTLS fingerprint; else refused. */
export function checkVideoSdp(sdp) {
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > VSDP_MAX) bad('sdp', `an SDP of 1 to ${VSDP_MAX} characters`);
  if (!sdp.startsWith('v=0') || /[^\x20-\x7e\r\n\t]/.test(sdp)) bad('sdp', 'not an SDP');
  const fp = sdp.match(/^a=fingerprint:.*$/gim) ?? [];
  if (fp.length !== 1) bad('sdp_fingerprint', `exactly one DTLS fingerprint, not ${fp.length}`);
  if (!/^a=fingerprint:sha-256 ([0-9a-f]{2}:){31}[0-9a-f]{2}\s*$/i.test(fp[0])) bad('sdp_fingerprint', 'the fingerprint is not sha-256');
  const m = sdp.match(/^m=\S+/gm) ?? [];
  if (m.length !== 1 || m[0] !== 'm=video') bad('sdp_media', 'one video stream, nothing else');
  return sdp;
}
/** A video message (voffer, vanswer, vcands, vstate) checked exactly → the same object; refused otherwise. */
export function checkVideoSignal(x) {
  if (x === null || typeof x !== 'object' || Array.isArray(x) || !VIDEO_TYPS.includes(x.typ)) bad('call', 'typ: one of ' + VIDEO_TYPS.join(', '));
  if (typeof x.id !== 'string' || !ID.test(x.id)) bad('call', 'id: 32 hex digits');
  const want = new Set(['typ', 'id', ...VKEYS[x.typ], ...(VPADDED.has(x.typ) ? ['pad'] : [])]);
  for (const k of Object.keys(x)) if (!want.has(k)) bad('call', `${x.typ}: no member ${JSON.stringify(k).slice(0, 40)}`);
  for (const k of VKEYS[x.typ]) if (x[k] === undefined) bad('call', `${x.typ}: ${k} missing`);
  if (x.pad !== undefined && (typeof x.pad !== 'string' || x.pad.length > VPAD || /[^.]/.test(x.pad))) bad('call', 'pad: dots');
  if (!isInt(x.seq) || x.seq < 1 || x.seq > VSEQ_MAX) bad('call', `seq: 1 to ${VSEQ_MAX}`);
  if (x.sdp !== undefined) checkVideoSdp(x.sdp);
  if (x.typ === 'vcands') checkCands(x.cands);
  if (x.typ === 'vstate' && !VCAMS.includes(x.cam)) bad('call', 'cam: one of ' + VCAMS.join(', '));
  return x;
}
/** A video message as it leaves: voffer and vanswer padded with dots to VPAD characters of JSON. */
export function vpadded(content) {
  if (!VPADDED.has(content.typ)) return content;
  const len = JSON.stringify({ ...content, pad: '' }).length;
  return { ...content, pad: '.'.repeat(Math.max(0, VPAD - len)) };
}

/** content padded with dots to PAD characters of JSON (ring, answer, restart). */
export function padded(content) {
  const len = JSON.stringify({ ...content, pad: '' }).length;
  return { ...content, pad: '.'.repeat(Math.max(0, PAD - len)) };
}

/** The chat line a call leaves: { text, state } ("Call · 4:12", "Missed call", "Declined"). */
export function lineOf(call, nowMs) {
  // Multi-device: the call was answered on another of this identity's devices (its media there, not here).
  if (call.reason === 'elsewhere') return { text: call.dir === 'in' ? 'Answered on another device' : 'Call on another device', state: 'elsewhere', secs: 0 };
  if (call.connected !== null) {
    const s = Math.max(0, Math.floor(((call.ended ?? nowMs) - call.connected) / 1000));
    return call.reason === 'lost' ? { text: `Connection lost · ${mss(s)}`, state: 'lost', secs: s } : { text: `Call · ${mss(s)}`, state: 'done', secs: s };
  }
  if (call.answered !== null) return { text: 'Could not connect', state: 'failed', secs: 0 };
  if (call.dir === 'in') return call.reason === 'declined' && call.by === 'me' ? { text: 'Declined', state: 'declined', secs: 0 } : { text: 'Missed call', state: 'missed', secs: 0 };
  const r = call.reason;
  return r === 'declined' ? { text: 'Declined', state: 'declined', secs: 0 } : r === 'busy' ? { text: 'Busy', state: 'busy', secs: 0 }
    : r === 'cancelled' || r === 'hangup' ? { text: 'Cancelled', state: 'cancelled', secs: 0 } : r === 'no_path' ? { text: 'Could not connect', state: 'failed', secs: 0 }
      : { text: 'No answer', state: 'no_answer', secs: 0 };
}

// ================================================================ own devices (multi-device, design §3 "Calls")
// The seat's Line rings the standbys too: sigelo-device/1 messages of typ `call`, between the seat and each device of its
// list, end to end like every device message:
//   { v, typ: "call", contact, msg, elsewhere? }   either way: msg a sigelo-call/0 content (checked as above) of the call with
//                                                  that contact (its original DID); seat → device elsewhere: true, another of
//                                                  this identity's devices answered (end hangup) or declined (end declined)
//   { v, typ: "call", page }                       device → seat: its page polled with rtc (true; again every PAGE_LEASE_MS
//                                                  while it does) or stopped (false, PAGE_MS after its last poll, or "Ring this
//                                                  device for calls" switched off: no true then while it is off)
// The seat forwards a ring to each standby whose page is live, the first answer wins, the others get end; cands, restart
// and end pass both ways; a standby's Call rings the contact from the seat. The media stays device to device.
export const DEVICE_V = 'sigelo-device/1';
/** Milliseconds: a standby's live page said again at most this often (the seat counts it live for this plus PAGE_MS). */
export const PAGE_LEASE_MS = 300000;
/** Milliseconds added to ICE_MS on a standby's page: its signalling takes one more relay hop each way, through the seat. */
export const PROXY_MS = 5000;
export const deviceCall = (contact, msg, elsewhere = false) => ({ v: DEVICE_V, typ: 'call', contact, msg, ...(elsewhere && { elsewhere: true }) });
export const pageBeacon = (on) => ({ v: DEVICE_V, typ: 'call', page: on === true });
/** A device's call message checked exactly → { contact, msg, elsewhere? } | { page }; null otherwise. */
export function readDeviceCall(x) {
  if (x === null || typeof x !== 'object' || Array.isArray(x) || x.v !== DEVICE_V || x.typ !== 'call') return null;
  const keys = Object.keys(x);
  if (x.page !== undefined) return typeof x.page === 'boolean' && keys.length === 3 ? { page: x.page } : null;
  if (keys.some((k) => !['v', 'typ', 'contact', 'msg', 'elsewhere'].includes(k)) || typeof x.contact !== 'string' || !/^did:sigelo:\S{1,200}$/.test(x.contact)) return null;
  if (x.elsewhere !== undefined && x.elsewhere !== true) return null;
  try { checkSignal(x.msg); } catch { return null; }
  return { contact: x.contact, msg: x.msg, ...(x.elsewhere === true && { elsewhere: true }) };
}

// ================================================================ the host's half
/**
 * new Line({ send, contact, allowed, shares, me, line, alert?, audio?, changed?, now?, timers?, o? })
 *   send(did, content) → Promise      the carrier's send, label CALL_LABEL, internal CALL_SEND
 *   contact(did) → { did, name, online, … } | null    a live contact by its (original) DID
 *   allowed(c) → may that contact ring here ("Can call me"); shares(c) → may it see this side online (presence)
 *   person(c) → is that contact a person (calls are between people; an agent's ring is refused silently,
 *   no line, nothing said back, only refused({ did, id, check: 'call_agent' }) for the host's log)
 *   me() → this identity's original DID (glare)
 *   line({ did, dir, text, call: { id, state, secs } })   a chat line kept in the history
 *   alert({ on, id, did, name }) the ring here (the seam above); for on, it may answer (a value or a Promise) { busy: true }:
 *   the phone is in another app's call, nothing rang: the ring ends as a "Missed call" here and `end busy` goes back (to a
 *   contact shown presence), "Ringing…" only once it said not busy; audio({ on, id, name }) the call's audio mode (the
 *   phone app's CallService); ringback({ on, id }) the caller's ringback tone, from "Ringing…" until the call is answered
 *   or ends (any end: declined, busy, no answer, cancelled), played by the host on the call's own audio route (the phone
 *   app: CallService on the voice-call stream, after a Bluetooth headset's link is up); for on, it may answer (a value or
 *   a Promise) { sound: false }: no tone can sound there, the view says ringback "silent" (the screen: "Ringing, no sound
 *   on this headset"); a host without it: none, the page plays its own (can.ringback false); changed() after anything the page shows moved
 *   rings() → "Ring this device for calls" (default true); false: a ring here neither sounds nor shows (no alert, no screen),
 *   the standbys still ring and the signalling still passes here; none answering, it rings out (no answer, a "Missed call")
 *   o: { ringS, expS, pageMs, keepMs } (tests shorten them)
 */
export class Line {
  #t = new Map();   // id → [timer]
  constructor({ send, contact, allowed, person = () => true, refused = () => {}, shares = () => false, me, line, alert = () => {}, audio = () => {}, ringback = () => {}, changed = () => {}, rings = () => true, now = () => Date.now(), timers = globalThis, devices = null, o = {} }) {
    Object.assign(this, { send, contact, allowed, person, refused, shares, me, line, alert, audio, ringback, changed, rings, now, timers, devices });
    this.o = { ringS: RING_S, expS: EXP_S, pageMs: PAGE_MS, keepMs: KEEP_MS, leaseMs: PAGE_LEASE_MS + PAGE_MS, ...o };
    this.pages = new Map();    // a standby's device DID → when it last said its page is live (the seat's, multi-device)
    this.calls = new Map();
    this.live = null;
    this.pageAt = -Infinity;
    this.seen = new Set();
    this.gone = new Set();     // ends that came before their ring (signalling out of order)
    this.replied = new Map();  // did → when a busy or unavailable answer last went
    this.dropped = 0;
  }
  /** A busy or unavailable answer, at most one per contact per REPLY_MS. */
  #reply(did, content) {
    const now = this.now(), at = this.replied.get(did);
    if (at !== undefined && now - at < REPLY_MS) return;
    this.replied.set(did, now);
    if (this.replied.size > 256) this.replied.delete(this.replied.keys().next().value);
    void this.send(did, content).catch(() => {});
  }
  #after(call, ms, f) { const t = this.timers.setTimeout(() => { try { f(); } catch {} }, ms); (this.#t.get(call.id) ?? this.#t.set(call.id, []).get(call.id)).push(t); }
  #clear(call) { for (const t of this.#t.get(call.id) ?? []) this.timers.clearTimeout(t); this.#t.delete(call.id); }
  #say(call, content) { return this.send(call.did, PADDED.has(content.typ) ? padded(content) : content); }
  #signal(call, s) {
    // A repeat (the relay delivered it twice, a retry): dropped.
    const key = JSON.stringify(s);
    if ((call.keys ??= new Set()).has(key)) return;
    // Candidate batches past BATCHES_MAX for one attempt (or video connection): dropped, not kept nor shown to the page.
    if (s.typ === 'cands' || s.typ === 'vcands') {
      const k = `${s.typ} ${s.typ === 'cands' ? s.attempt : s.seq}`, b = (call.batches ??= new Map());
      if ((b.get(k) ?? 0) >= BATCHES_MAX) { this.dropped++; return; }
      b.set(k, (b.get(k) ?? 0) + 1);
    }
    call.keys.add(key);
    call.signals.push({ n: ++call.n, ...s }); this.changed();
  }
  #mine(id, dir) {
    const c = typeof id === 'string' ? this.calls.get(id) : undefined;
    if (!c || c.state === 'ended' || (dir && c.dir !== dir)) bad('call_unknown', 'no such call going on here', 404);
    return c;
  }
  #seen(id) { this.seen.add(id); if (this.seen.size > 512) this.seen.delete(this.seen.values().next().value); }
  /** The caller's ringback on (the far end rings) or off (answered, ended): told to the host once each way. */
  #back(call, on) {
    if (on === Boolean(call.back)) return;
    call.back = on ? 'on' : null;
    let r;
    try { r = this.ringback({ on, id: call.id }); } catch { r = on ? { sound: false } : undefined; }
    if (!on) return;
    void Promise.resolve(r).then((a) => a, () => ({ sound: false })).then((a) => {
      if (call.back === 'on' && a?.sound === false) { call.back = 'silent'; this.changed(); }
    });
  }
  /** A video message from the contact: kept for the page once the call was answered (an offer only from the caller, an
   *  answer only from the callee); else dropped. */
  #video(call, x) {
    if (call.answered === null || (x.typ === 'voffer' && call.dir !== 'in') || (x.typ === 'vanswer' && call.dir !== 'out')) return;
    const { typ, seq } = x;
    this.#signal(call, typ === 'vcands' ? { typ, seq, cands: x.cands } : typ === 'vstate' ? { typ, seq, cam: x.cam } : { typ, seq, sdp: x.sdp });
  }
  /** POST /api/calls/video: the page's video message to the contact (voffer from the caller, vanswer from the callee). */
  async video(id, x) {
    const call = this.#mine(id);
    if (call.answered === null || call.on) bad('call_state', 'video goes only on a call taken on this device', 409);
    const m = checkVideoSignal({ ...x, id });
    if ((m.typ === 'voffer' && call.dir !== 'out') || (m.typ === 'vanswer' && call.dir !== 'in')) bad('call_state', `${m.typ}: not from this side`, 409);
    await this.send(call.did, vpadded(m));
    return { sent: true };
  }
  #missed(c, id) { this.line({ did: c.did, dir: 'in', text: 'Missed call', call: { id, state: 'missed', secs: 0 } }); }
  /** The live call, or null. */
  current() { const c = this.live ? this.calls.get(this.live) : null; return c && c.state !== 'ended' ? c : null; }

  /**
   * GET /api/calls: the live call (or the last, KEEP_MS after its end) as the page draws it; rtc: a page that can take one polled.
   * after { id, a, v }: what that page applied of call id already (Phone.applied over every signal, its video's over the video
   * ones): only the signals newer are in the view; another call's id, or none: all of them.
   */
  view({ rtc = false, after = null } = {}) {
    const now = this.now();
    if (rtc) this.pageAt = now;
    let c = this.current();
    if (c?.checking) return null;   // a ring the host is still asking about (busy elsewhere?): not on a screen yet
    if (c?.on || c?.selfOut === 'busy' || c?.selfOut === 'off') return null;   // its media on another of my devices, or this one busy while they ring
    // An ended call stays KEEP_MS for the screen; one that never rang here (busy elsewhere) is only its chat line.
    if (!c) { for (const x of this.calls.values()) if (x.ended !== null && !x.unshown && !x.on && now - x.ended < this.o.keepMs && (!c || x.ended > c.ended)) c = x; }
    for (const [id, x] of this.calls) if (x.ended !== null && now - x.ended >= this.o.keepMs) this.calls.delete(id);
    if (!c) return null;
    const secs = c.connected === null ? 0 : Math.max(0, Math.floor(((c.ended ?? now) - c.connected) / 1000));
    return { id: c.id, did: c.did, name: c.name, dir: c.dir, state: c.state, reason: c.reason, glare: c.glare, attempt: c.attempt, secs,
      ...(c.back && { ringback: c.back }), ...(c.dir === 'in' && c.offer && { offer: c.offer }),
      signals: c.signals.filter((s) => after?.id !== c.id || s.n > after.a || (VIDEO_TYPS.includes(s.typ) && s.n > after.v)).map((s) => ({ ...s })) };
  }

  /** The caller's Call: the ring goes, padded, with its offer (no address in it, whatever the page gave: ringSdp). → the view. */
  async start(c, sdp) {
    if (this.current()) bad('call_busy', 'a call is going on already', 409);
    sdp = checkSdp(ringSdp(checkSdp(sdp)));
    const id = newCallId(), now = this.now();
    const call = { id, did: c.did, name: c.name, dir: 'out', state: 'calling', at: now, answered: null, connected: null, ended: null, reason: null, by: null, glare: false, attempt: 1, n: 0, signals: [], audio: true };
    this.calls.set(id, call); this.live = id; this.#seen(id);
    this.audio({ on: true, id, name: c.name });
    try { await this.#say(call, { typ: 'ring', id, attempt: 1, sdp, exp: Math.floor(now / 1000) + this.o.expS, text: OLD_TEXT }); } catch (e) {
      this.#finish(call, 'unsent', 'me', { quiet: true });
      throw e;
    }
    this.#after(call, this.o.ringS * 1000, () => { if (call.state === 'calling' || call.state === 'ringing') void this.end(id, 'no_answer').catch(() => {}); });
    this.changed();
    return this.view();
  }
  /** Accept (attempt 1) or a restart answered (attempt n): the answer goes. */
  async accept(id, sdp, attempt = 1) {
    const call = this.#mine(id, 'in');
    checkSdp(sdp);
    if (attempt === 1) {
      if (call.state !== 'incoming') bad('call_state', 'that call is not ringing here', 409);
      call.state = 'connecting'; call.answered = this.now();
      this.alert({ on: false, id, did: call.did, name: call.name });
      if (call.fan) this.#fanEnd(call, 'hangup', true);   // answered here: the standbys stop
      if (!call.audio) { call.audio = true; this.audio({ on: true, id, name: call.name }); }
    } else if (attempt !== call.attempt || call.state === 'incoming') bad('call_state', `no restart ${attempt} to answer`, 409);
    await this.#say(call, { typ: 'answer', id, attempt, sdp });
    this.changed();
    return this.view();
  }
  async decline(id) {
    const call = this.#mine(id, 'in');
    if (call.state !== 'incoming') bad('call_state', 'that call is not ringing here', 409);
    this.#finish(call, 'declined', 'me');
    await this.#say(call, { typ: 'end', id, reason: 'declined' }).catch(() => {});
    return this.view();
  }
  async cands(id, attempt, list) {
    const call = this.#mine(id);
    if (attempt !== call.attempt) bad('call_state', `attempt ${call.attempt} is the current one`, 409);
    // The caller's addresses go only to a callee that accepted (the ring carried none).
    if (call.dir === 'out' && call.answered === null) bad('call_state', 'the candidates go once the call is answered', 409);
    await this.#say(call, { typ: 'cands', id, attempt, cands: checkCands(list) });
    return { sent: list.length };
  }
  async restart(id, attempt, sdp) {
    const call = this.#mine(id, 'out');
    checkSdp(sdp);
    if (call.answered === null || attempt !== call.attempt + 1) bad('call_state', `the next restart is ${call.attempt + 1}`, 409);
    call.attempt = attempt;
    // Not sent (the relay connection down): not counted, the page's retry asks for the same attempt again.
    try { await this.#say(call, { typ: 'restart', id, attempt, sdp }); } catch (e) { if (call.attempt === attempt) call.attempt = attempt - 1; throw e; }
    this.changed();
    return this.view();
  }
  /** The page's media flows (ICE connected): the call's time starts. */
  connected(id) {
    const call = this.#mine(id);
    if (call.answered === null) bad('call_state', 'not answered yet', 409);
    if (call.connected === null) { call.connected = this.now(); call.state = 'active'; this.changed(); }
    return this.view();
  }
  /** Hang up, cancel, or the page's verdict (no_path, lost): the end goes, then the line. */
  async end(id, reason = 'hangup') {
    const call = this.#mine(id);
    if (!REASONS.includes(reason)) bad('body', 'reason: one of ' + REASONS.join(', '));
    const r = call.dir === 'out' && call.answered === null && reason === 'hangup' ? 'cancelled' : reason;
    if (call.dir === 'in' && call.state === 'incoming' && r === 'hangup') return this.decline(id);
    this.#finish(call, r, 'me');
    await this.#say(call, { typ: 'end', id, reason: r }).catch(() => {});
    return this.view();
  }
  /** The live call ended from outside the page (the Hang up in the phone notification). */
  async hangup() { const c = this.current(); return c && !c.on ? this.end(c.id, 'hangup') : null; }

  #finish(call, reason, by, { quiet = false } = {}) {
    if (call.state === 'ended') return;
    this.#clear(call);
    const was = call.state;
    call.state = 'ended'; call.reason = reason; call.by = by; call.ended = this.now();
    if (this.live === call.id) this.live = null;
    if (was === 'incoming' && call.selfOut !== 'unavailable' && call.selfOut !== 'off') this.alert({ on: false, id: call.id, did: call.did, name: call.name });
    this.#back(call, false);
    if (call.audio) { call.audio = false; this.audio({ on: false, id: call.id, name: call.name }); }
    if (call.fan || call.on) this.#fanEnd(call, reason);
    if (!quiet) { const l = lineOf(call.on && call.answered !== null ? { ...call, reason: 'elsewhere' } : call, call.ended); this.line({ did: call.did, dir: call.dir, text: l.text, call: { id: call.id, state: l.state, secs: l.secs } }); }
    this.changed();
  }

  /** A sigelo-call/0 message from the carrier ({ from, name, content }): checked, then acted on. */
  receive({ from, content }) {
    let x;
    try { x = checkSignal(content); } catch { this.dropped++; return; }
    const c = this.contact(from);
    if (!c) { this.dropped++; return; }
    if (x.typ === 'ring') return this.#ring(c, x);
    const call = this.calls.get(x.id);
    if (!call && x.typ === 'end' && !this.seen.has(x.id)) { this.gone.add(`${c.did} ${x.id}`); if (this.gone.size > 256) this.gone.delete(this.gone.values().next().value); return; }
    if (!call || call.did !== c.did || call.state === 'ended') return;
    if (call.on) return this.#onDevice(call, x);
    switch (x.typ) {
      case 'ringing': if (call.dir === 'out' && call.state === 'calling') { call.state = 'ringing'; this.#back(call, true); this.changed(); } break;
      case 'answer':
        if (call.dir !== 'out') break;
        if (x.attempt === 1 && (call.state === 'calling' || call.state === 'ringing')) { call.state = 'connecting'; call.answered = this.now(); this.#clear(call); this.#back(call, false); this.#signal(call, { typ: 'answer', attempt: 1, sdp: x.sdp }); }
        else if (x.attempt > 1 && x.attempt === call.attempt) this.#signal(call, { typ: 'answer', attempt: x.attempt, sdp: x.sdp });
        break;
      case 'cands':
        if (x.attempt === call.attempt) this.#signal(call, { typ: 'cands', attempt: x.attempt, cands: x.cands });
        // A restart's candidates that came before the restart itself: kept for it (one batch).
        else if (call.dir === 'in' && x.attempt === call.attempt + 1) call.early = { attempt: x.attempt, cands: x.cands };
        break;
      case 'restart':
        if (call.dir === 'in' && call.answered !== null && (x.attempt === call.attempt + 1 || (x.attempt === call.attempt && x.attempt > 1))) {   // a repeat with a fresh offer: the caller's retry of a restart it could not send
          call.attempt = x.attempt; this.#signal(call, { typ: 'restart', attempt: x.attempt, sdp: x.sdp });
          if (call.early?.attempt === x.attempt) this.#signal(call, { typ: 'cands', attempt: x.attempt, cands: call.early.cands });
          call.early = null;
        }
        break;
      case 'end': this.#finish(call, x.reason, 'them'); break;
      case 'voffer': case 'vanswer': case 'vcands': case 'vstate': this.#video(call, x); break;   // video: only on a call taken
    }
  }
  #ring(c, x) {
    if (this.seen.has(x.id)) return;   // a repeat of one already taken
    this.#seen(x.id);
    const now = this.now(), nowS = Math.floor(now / 1000);
    // An agent rings no human: no ring, no line, nothing back; the host logs it.
    if (!this.person(c)) { this.dropped++; try { this.refused({ did: c.did, id: x.id, check: 'call_agent' }); } catch {} return; }
    // Not allowed to ring here (a quiet contact, the switch off) or past its life: a line, nothing said back.
    if (!this.allowed(c) || x.exp <= nowS || this.gone.has(`${c.did} ${x.id}`)) return this.#missed(c, x.id);
    let glare = false;
    const live = this.current();
    if (live) {
      if (live.did === c.did && live.dir === 'out' && (live.state === 'calling' || live.state === 'ringing')) {
        // Glare: the smaller original DID's call stands. Mine stands: theirs is dropped here (mine is taken there).
        if (this.me() < c.did) return;
        // Theirs stands: mine goes without a word (it is dropped there) and theirs is taken at once.
        this.#finish(live, 'glare', 'me', { quiet: true });
        // A standby's call (multi-device): that device takes theirs when it rings there; nothing is taken here at once.
        glare = !live.on;
      } else {
        // "Busy" says this side is online, in a call: only to a contact that may see it (as "Ringing…"); else it rings out.
        if (this.shares(c)) this.#reply(c.did, { typ: 'end', id: x.id, reason: 'busy' });
        return this.#missed(c, x.id);
      }
    }
    const exp = Math.min(x.exp, nowS + this.o.expS);
    const call = { id: x.id, did: c.did, name: c.name, dir: 'in', state: 'incoming', at: now, answered: null, connected: null, ended: null, reason: null, by: null, glare, attempt: 1, n: 0, signals: [], offer: x.sdp, exp, audio: false };
    this.calls.set(x.id, call); this.live = x.id;
    // Multi-device: the ring goes on to every standby whose page is live; none: nothing more than this device's own ring.
    const fan = this.#live();
    if (fan.length) { call.fan = new Map(fan.map((d) => [d, 'rung'])); for (const d of fan) this.#dev(d, c.did, x); }
    // "Ring this device for calls" off: nothing sounds or shows here; the standbys ring on, else it rings out (a glare's
    // ring is this device's own call going on: taken as before).
    const off = !glare && !this.#rings();
    if (off) { call.selfOut = 'off'; call.unshown = true; }
    // "Ringing…" says this side is online: only to a contact that may see it (decision 2026-11-17).
    const ringing = () => { if (call.state === 'incoming' && !call.rang && this.shares(c)) { call.rang = true; void this.send(c.did, { typ: 'ringing', id: x.id }).catch(() => {}); } };
    let rang;
    try { rang = glare || off ? undefined : this.alert({ on: true, id: x.id, did: c.did, name: c.name }); } catch {}
    if (typeof rang?.then === 'function') {
      // The host asks its shell first (the phone app: is another app's call going on?): "Ringing…" once it says no.
      call.checking = true;
      void Promise.resolve(rang).then((a) => a, () => null).then((a) => {
        call.checking = false;
        if (call.state !== 'incoming') return;
        if (a?.busy === true) return this.#busyElsewhere(call, c);
        ringing(); this.changed();
      });
    } else if (rang?.busy === true) { this.#busyElsewhere(call, c); if (call.state === 'ended') return; }
    else ringing();
    this.#after(call, Math.max(0, exp * 1000 - now), () => { if (call.state === 'incoming') this.#finish(call, 'no_answer', 'them'); });
    // No page here that can take a call (none polled with rtc lately): unavailable, once the page had its chance.
    const check = () => {
      if (call.state !== 'incoming') return;
      if (this.now() - this.pageAt <= this.o.pageMs) return;
      if (this.#ringsOn(call)) { this.#selfOut(call, 'unavailable'); return; }   // standbys ring on: this device stops
      this.#finish(call, 'unavailable', 'me');
      // Its quick answer says this side's carrier runs: only to a contact shown this side's presence; else it rings out.
      if (this.shares(c)) this.#reply(c.did, { typ: 'end', id: x.id, reason: 'unavailable' });
    };
    if (!off && now - this.pageAt > this.o.pageMs) this.#after(call, this.o.pageMs, check);
    this.changed();
  }
  /** The phone is in another app's call (the host's alert said busy): no ring, a "Missed call" here, `end busy` to a
   *  contact that may see this side online (as for a second sigelo call); else its call rings out. */
  #busyElsewhere(call, c) {
    if (this.#ringsOn(call)) { this.#selfOut(call, 'busy'); return; }   // standbys ring on
    call.unshown = true;
    this.#finish(call, 'busy', 'me');
    if (this.shares(c)) this.#reply(c.did, { typ: 'end', id: call.id, reason: 'busy' });
  }
  // ---------------------------------------------------------------- own devices (multi-device, design §3 "Calls")
  // Only where the host gave `devices` (the seat's page: { list() → its standbys' device DIDs, send(did, content) }) and a
  // standby said its page is live: else none of this runs, and the Line is the single device's above, message for message.
  /** The standbys whose page said it is live (a beacon within leaseMs, none saying it stopped since). */
  #live() {
    if (!this.devices || this.pages.size === 0) return [];
    const now = this.now(), listed = new Set(this.devices.list());
    return [...this.pages].filter(([d, at]) => listed.has(d) && now - at <= this.o.leaseMs).map(([d]) => d);
  }
  #dev(did, contact, msg, elsewhere = false) { try { void Promise.resolve(this.devices.send(did, deviceCall(contact, msg, elsewhere))).catch(() => {}); } catch {} }
  /** A standby still ringing for this call. */
  #ringsOn(call) { return Boolean(call.fan && [...call.fan.values()].includes('rung')); }
  /** "Ring this device for calls" (the host's rings()): on unless it says false. */
  #rings() { try { return this.rings() !== false; } catch { return true; } }
  /** This device cannot take the call (no page, or busy in another app's call) while standbys ring on. */
  #selfOut(call, why) {
    if (call.selfOut === 'busy' || call.selfOut === 'off') return;
    if (why === 'unavailable' && !call.checking) { try { this.alert({ on: false, id: call.id, did: call.did, name: call.name }); } catch {} }
    call.selfOut = why; this.changed();
  }
  /** Every standby still in the call told it ended (answered here: `elsewhere`; declined on one of mine: declined, by me). */
  #fanEnd(call, reason, here = false) {
    if (!REASONS.includes(reason)) return;   // glare, unsent: nothing to say
    const mine = here || (reason === 'declined' && call.by === 'me');
    for (const [d, s] of call.fan ?? []) if (s === 'rung') { call.fan.set(d, 'out'); this.#dev(d, call.did, { typ: 'end', id: call.id, reason }, mine); }
    if (call.on && !call.told) { call.told = true; this.#dev(call.on, call.did, { typ: 'end', id: call.id, reason }); }
  }
  /** No standby rings any more and this device is out too: the call ends as a single device's would (busy or unavailable). */
  #fanDone(call, c) {
    if (!call.selfOut || this.#ringsOn(call)) return;
    const busy = call.selfOut === 'busy' || [...call.fan.values()].includes('busy'), why = busy ? 'busy' : 'unavailable';
    if (call.selfOut === 'off' && !busy) return;   // this device not rung by choice: it rings out (no answer), as unanswered
    if (busy) call.unshown = true;
    this.#finish(call, why, 'me');
    if (this.shares(c)) this.#reply(c.did, { typ: 'end', id: call.id, reason: why });
  }
  /** The contact's message for a call whose media is on a standby (call.on): passed on to it as it came. */
  #onDevice(call, x) {
    this.#dev(call.on, call.did, x);
    if (x.typ === 'ringing' && call.dir === 'out' && call.state === 'calling') { call.state = 'ringing'; this.changed(); }
    else if (x.typ === 'answer' && x.attempt === 1 && call.dir === 'out' && (call.state === 'calling' || call.state === 'ringing')) { call.state = 'connecting'; call.answered = this.now(); this.#clear(call); this.changed(); }
    else if (x.typ === 'end') { call.told = true; this.#finish(call, x.reason, 'them'); }
  }
  /**
   * The seat: a standby's page beacon or call message ({ from: its device DID, content: deviceCall | pageBeacon }), taken
   * from the device inbox. A ring from a standby goes to the contact under this identity; its answer to a ring here goes
   * if it is the first; its candidates, restarts and end go on while the call is its own.
   */
  device({ from, content }) {
    const x = readDeviceCall(content);
    if (!x || !this.devices || !this.devices.list().includes(from)) { this.dropped++; return; }
    if (x.page !== undefined) { if (x.page) this.pages.set(from, this.now()); else this.pages.delete(from); return; }
    const c = this.contact(x.contact);
    if (!c) { this.dropped++; return; }
    const m = x.msg;
    if (m.typ === 'ring') return this.#proxyOut(from, c, m);
    const call = this.calls.get(m.id);
    if (!call || call.did !== c.did) return;
    if (call.state === 'ended') { if (m.typ !== 'end' && REASONS.includes(call.reason)) this.#dev(from, c.did, { typ: 'end', id: m.id, reason: call.reason }); return; }
    if (call.on === from) {
      // Its own call: what it says goes to the contact (the end ends it here too).
      if (m.typ === 'end') { call.told = true; void this.#say(call, m).catch(() => {}); this.#finish(call, m.reason, 'me'); return; }
      if (m.typ !== 'ringing') void this.#say(call, m).catch(() => {});
      return;
    }
    if (call.dir !== 'in' || call.fan?.get(from) !== 'rung') {
      // Too late: another device took it (or this one never rang for it).
      if (m.typ === 'answer') this.#dev(from, c.did, { typ: 'end', id: m.id, reason: 'hangup' }, true);
      return;
    }
    if (m.typ === 'ringing') { if (call.state === 'incoming' && !call.rang && this.shares(c)) { call.rang = true; void this.send(c.did, { typ: 'ringing', id: m.id }).catch(() => {}); } return; }
    if (m.typ === 'answer' && m.attempt === 1 && call.state === 'incoming') {
      // The first answer wins: it goes to the caller under this identity; the ring stops here and on the others.
      call.fan.set(from, 'on'); call.on = from;
      call.state = 'connecting'; call.answered = this.now();
      if (!call.selfOut && !call.checking) { try { this.alert({ on: false, id: call.id, did: call.did, name: call.name }); } catch {} }
      this.#clear(call);
      for (const [d, s] of call.fan) if (s === 'rung') { call.fan.set(d, 'out'); this.#dev(d, c.did, { typ: 'end', id: call.id, reason: 'hangup' }, true); }
      void this.#say(call, m).catch(() => {});
      this.changed();
      return;
    }
    if (m.typ === 'end' && call.state === 'incoming') {
      if (m.reason === 'declined') { call.fan.set(from, 'out'); this.#finish(call, 'declined', 'me'); void this.#say(call, { typ: 'end', id: call.id, reason: 'declined' }).catch(() => {}); return; }
      call.fan.set(from, m.reason === 'busy' ? 'busy' : 'out');
      this.#fanDone(call, c);
    }
  }
  /** A standby's Call: the ring goes to the contact from here; the call is that device's (call.on), its media there. */
  #proxyOut(from, c, m) {
    if (this.seen.has(m.id)) return;
    this.#seen(m.id);
    const busy = this.current();
    if (busy || !this.person(c)) { this.#dev(from, c.did, { typ: 'end', id: m.id, reason: busy ? 'busy' : 'unavailable' }); return; }
    let sdp;
    try { sdp = checkSdp(ringSdp(m.sdp)); } catch { this.dropped++; return; }
    const now = this.now();
    const call = { id: m.id, did: c.did, name: c.name, dir: 'out', state: 'calling', at: now, answered: null, connected: null, ended: null, reason: null, by: null, glare: false, attempt: 1, n: 0, signals: [], audio: false, on: from };
    this.calls.set(m.id, call); this.live = m.id;
    void this.#say(call, { ...m, sdp }).catch(() => { this.#finish(call, 'unavailable', 'me', { quiet: true }); });   // the device told (#fanEnd)
    // A backstop past the standby's own RING_S (it ends the call itself): a standby gone silent does not hold the line.
    this.#after(call, this.o.expS * 1000, () => { if (call.state === 'calling' || call.state === 'ringing') { void this.#say(call, { typ: 'end', id: call.id, reason: 'no_answer' }).catch(() => {}); this.#finish(call, 'no_answer', 'me'); } });
    this.changed();
  }
  /** A standby: the seat says another of my devices answered (reason hangup) or declined this ring. */
  elsewhere(id, reason = 'hangup') {
    const call = typeof id === 'string' ? this.calls.get(id) : undefined;
    if (!call || call.state === 'ended') return;
    if (reason === 'declined') this.#finish(call, 'declined', 'me');
    else this.#finish(call, 'elsewhere', 'them');
  }
  /** The Line done (the page halted): its timers off, and a ring still sounding here stopped (its exp timer is gone with them). */
  close() {
    for (const c of this.calls.values()) {
      this.#clear(c);
      if (c.state === 'incoming') { try { this.alert({ on: false, id: c.id, did: c.did, name: c.name }); } catch {} }
      if (c.back) { c.back = null; try { this.ringback({ on: false, id: c.id }); } catch {} }
    }
  }
}

/**
 * The /api/calls* routes over one Line (UI-API.md "Calls"). contactOf(did) → the contact (refuses an unknown one);
 * callable(c) → whether this side may call it now (a person, present); stun(c) → the STUN list; turn() → { urls, username,
 * credential, exp } | null (the relay's TURN credential: carrier.turnServer); can: { speaker, mic, ring, route }
 * (ring: the host rings itself, the page plays no tone; ringback: the host plays the caller's ringback, the page none;
 * route: the host switches the audio output);
 * hooks: { speaker(on), mic(), micSettings(), route(to?) → { current, available, held } } where the host has them (the
 * phone app); allow(c, on) / allowOf(c) the "Can call me" switch.
 */
export function callRoutes({ line, contactOf, callable, stun, turn = async () => null, policy = () => 'all', can = {}, hooks = {}, allow, allowOf }) {
  const idOf = (b) => (typeof b['id'] === 'string' && ID.test(b['id']) ? b['id'] : bad('body', 'id: a call id (32 hex digits)'));
  const attemptOf = (b, d) => (b['attempt'] === undefined ? d : isInt(b['attempt']) && b['attempt'] >= 1 && b['attempt'] <= ATTEMPT_MAX ? b['attempt'] : bad('body', 'attempt: a whole number'));
  return {
    'GET /api/calls': (_, q) => {
      // after=<id>.<a>.<v>: the page's applied (Line.view); anything else: every signal.
      const af = /^([0-9a-f]{32})\.([0-9]{1,9})\.([0-9]{1,9})$/.exec(String(q?.get?.('after') ?? ''));
      const to = q?.get?.('to'), c = to ? contactOf(to) : null, call = line.view({ rtc: q?.get?.('rtc') === '1', after: af ? { id: af[1], a: Number(af[2]), v: Number(af[3]) } : null });
      const peer = c ?? (call ? contactOf(call.did) : null);
      return { call, stun: stun(peer), can: { speaker: can.speaker === true, mic: can.mic === true, ring: can.ring === true, ringback: can.ringback === true, route: can.route === true } };
    },
    // A TURN server for a connection starting now; null: STUN alone. Asked at each connection, never in the poll.
    // policy: "relay" with "Always relay my media" on (the page then refuses to connect without TURN), else "all".
    'GET /api/calls/turn': async () => {
      let t = null;
      try { t = (await turn()) ?? null; } catch {}
      return { turn: t ? { urls: t.urls, username: t.username, credential: t.credential, exp: t.exp } : null, policy: policyOf(policy()) };
    },
    'POST /api/calls/start': async (b) => {
      const c = contactOf(b['to']);
      const why = callable(c);
      if (why !== true) bad(why.check, why.message, 409);
      return { call: await line.start(c, b['sdp']) };
    },
    'POST /api/calls/accept': async (b) => ({ call: await line.accept(idOf(b), b['sdp'], attemptOf(b, 1)) }),
    'POST /api/calls/decline': async (b) => ({ call: await line.decline(idOf(b)) }),
    'POST /api/calls/cands': async (b) => line.cands(idOf(b), attemptOf(b, 0), b['cands']),
    'POST /api/calls/restart': async (b) => ({ call: await line.restart(idOf(b), attemptOf(b, 0), b['sdp']) }),
    'POST /api/calls/connected': (b) => ({ call: line.connected(idOf(b)) }),
    'POST /api/calls/end': async (b) => ({ call: await line.end(idOf(b), b['reason'] ?? 'hangup') }),
    // Video (design/calls.md "Video"): one message of the second connection, { id, typ, seq, sdp | cands | cam }.
    'POST /api/calls/video': async (b) => line.video(idOf(b), Object.fromEntries(['typ', 'seq', 'sdp', 'cands', 'cam'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]))),
    ...(typeof hooks.speaker === 'function' && { 'POST /api/calls/speaker': async (b) => { if (typeof b['on'] !== 'boolean') bad('body', 'on: true or false'); await hooks.speaker(b['on']); return { speaker: b['on'] }; } }),
    // The audio output: to one of ROUTES, or (no to) the state only → { current, available, held }.
    ...(typeof hooks.route === 'function' && { 'POST /api/calls/route': async (b) => {
      if (b['to'] !== undefined && !ROUTES.includes(b['to'])) bad('body', `to: ${ROUTES.join(', ')}`);
      const r = (await hooks.route(b['to'])) ?? {};
      return { current: ROUTES.includes(r.current) ? r.current : null, available: ROUTES.filter((x) => Array.isArray(r.available) && r.available.includes(x)), held: r.held === true };
    } }),
    ...(typeof hooks.mic === 'function' && { 'POST /api/calls/mic': async () => ({ granted: await hooks.mic() }) }),
    ...(typeof hooks.micSettings === 'function' && { 'POST /api/calls/mic-settings': async () => { await hooks.micSettings(); return { opened: true }; } }),
    'POST /api/calls/allow': (b) => {
      const c = contactOf(b['contact']), on = b['on'];
      if (on !== true && on !== false && on !== null) bad('body', 'on: true, false, or null (the default again)');
      allow(c, on);
      return { did: c.did, can_call: allowOf(c), set: on !== null };
    },
  };
}

// ================================================================ the page's half
/**
 * Opus for weak links, asked of the far end's encoder through the SDP it is given: mono,
 * DTX (no packets in silence), in-band FEC, at most MAX_BPS, 20 ms frames (a=ptime:20). Applied to every remote description.
 */
export function opusTune(sdp) {
  const pt = /^a=rtpmap:(\d+) opus\/48000/im.exec(sdp)?.[1];
  if (!pt) return sdp;
  if (!/^a=ptime:/m.test(sdp)) sdp = sdp.replace(new RegExp(`^(a=rtpmap:${pt} opus/48000[^\r\n]*)`, 'im'), '$1\r\na=ptime:20');
  const want = { useinbandfec: '1', usedtx: '1', stereo: '0', 'sprop-stereo': '0', maxaveragebitrate: String(MAX_BPS) };
  const lines = sdp.split(/\r\n|\n/);
  const at = lines.findIndex((l) => l.startsWith(`a=fmtp:${pt} `));
  if (at < 0) { const r = lines.findIndex((l) => l.toLowerCase().startsWith(`a=rtpmap:${pt} opus`)); lines.splice(r + 1, 0, `a=fmtp:${pt} ` + Object.entries(want).map(([k, v]) => `${k}=${v}`).join(';')); return lines.join('\r\n'); }
  const kv = new Map(lines[at].slice(`a=fmtp:${pt} `.length).split(';').map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf('='); return i < 0 ? [x, ''] : [x.slice(0, i), x.slice(i + 1)]; }));
  for (const [k, v] of Object.entries(want)) kv.set(k, v);
  lines[at] = `a=fmtp:${pt} ` + [...kv].map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';');
  return lines.join('\r\n');
}
/** The screen's bars from loss (0 to 1) and round trip (s): 3 good, 2 fair, 1 poor; null not known yet. */
export function barsOf(loss, rtt) {
  if (loss === null && rtt === null) return null;
  const l = loss ?? 0, r = rtt ?? 0;
  return l < 0.03 && r < 0.3 ? 3 : l < 0.1 && r < 0.6 ? 2 : 1;
}
/** The next bitrate: down a step under loss (≥ 10 %) or a long round trip (≥ 0.5 s), up a step after two clean reads. */
export function nextBps(bps, loss, rtt, clean) {
  if ((loss ?? 0) >= 0.1 || (rtt ?? 0) >= 0.5) return { bps: Math.max(MIN_BPS, bps - STEP_BPS), clean: 0 };
  if ((loss ?? 0) < 0.02 && (rtt ?? 0) < 0.3) { const c = clean + 1; return c >= 2 ? { bps: Math.min(MAX_BPS, bps + STEP_BPS), clean: 0 } : { bps, clean: c }; }
  return { bps, clean: 0 };
}
export const AUDIO = Object.freeze({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 });

/**
 * new Phone({ api, RTC, media, onState, onStream, timers, now, o })
 *   api(method, path, body?) → the route's JSON, or throws { check, message, status }
 *   RTC: the RTCPeerConnection constructor (generateCertificate on it when the browser has it: a fresh key per call)
 *   media() → a MediaStream with one audio track (getUserMedia({audio: AUDIO})); refused: mic_permission, no_mic
 *   onState(view) at every change (the call screen); onStream(stream | null) the far end's audio
 *   o: { gatherMs, lateMs, iceMs, disconnectedMs, lostMs, pollMs }
 * phone.tick() reads GET /api/calls?rtc=1 and acts on it (the page's poll calls it; while a call is live it polls itself).
 * phone.place(did), accept(), decline(), hangup(), mute(on), speaker(on), route(to?); phone.routed({ current, available, held })
 * (the shell's route event); phone.view() → what the screen shows. held: another call (GSM, another VoIP app) took the
 * phone's voice focus: the microphone paused here (and the far end's sound on the screen) until it comes back.
 */
export class Phone {
  constructor({ api, RTC = globalThis.RTCPeerConnection, media, onState = () => {}, onStream = () => {}, timers = globalThis, now = () => Date.now(), o = {} }) {
    Object.assign(this, { api, RTC, media, onState, onStream, timers, now });
    this.o = { gatherMs: GATHER_MS, lateMs: LATE_MS, iceMs: ICE_MS, disconnectedMs: DISCONNECTED_MS, retryMs: RETRY_MS, lostMs: LOST_MS, statsMs: STATS_MS, pollMs: 500, ...o };
    this.call = null;        // the Line's view
    this.stun = [];
    this.turn = null;        // the TURN server of this connection (GET /api/calls/turn), or null
    this.policy = 'all';     // its ICE policy (the same answer): "relay" with "Always relay my media" on
    this.can = { speaker: false, mic: false, ringback: false, route: false };
    this.#reset();
  }
  #reset() {
    if (this.v) this.#vEnd();   // video: the last call's second connection and camera gone
    this.pc = null; this.stream = null; this.id = null; this.attempt = 1; this.applied = 0; this.pending = []; this.remote = false;
    this.ever = false; this.muted = false; this.speakerOn = false; this.phase = null; this.error = null; this.place_ = null;
    this.audioRoute = null; this.held = false;
    this.reconnecting = false; this.quality = null; this.bps = MAX_BPS; this.clean = 0; this.prevIn = null; this.loss = null; this.rtt = null; this.relayed = null; this.turn = null;
    for (const k of ['ice', 'disc', 'retry', 'lost', 'stats', 'poll']) this.#stop(k);
  }
  #tm = {};
  #q = Promise.resolve();
  #stop(k) { if (this.#tm[k] !== undefined) { this.timers.clearTimeout(this.#tm[k]); delete this.#tm[k]; } }
  #start(k, ms, f) { this.#stop(k); this.#tm[k] = this.timers.setTimeout(() => { delete this.#tm[k]; void f(); }, ms); }
  static available(env = globalThis) { return typeof env.RTCPeerConnection === 'function' && typeof env.navigator?.mediaDevices?.getUserMedia === 'function'; }

  /** What the screen shows: the Line's view and this page's own (the phase, an error, mute and speaker). */
  view() {
    const c = this.call;
    return { call: c, phase: this.phase, error: this.error, muted: this.muted, speaker: this.speakerOn, can: this.can, reconnecting: this.reconnecting, route: this.audioRoute, held: this.held,
      quality: this.reconnecting ? 0 : this.quality, relayed: this.relayed === true, bps: this.bps, loss: this.loss, rtt: this.rtt, live: Boolean(c && c.state !== 'ended') || this.phase === 'mic' || this.phase === 'placing', video: this.#vView() };
  }
  #changed() { try { this.onState(this.view()); } catch {} }

  async tick(extra = '') {
    let r;
    // What this page applied of its call already: the Line sends only the signals newer (Line.view after).
    const af = this.id && this.call?.id === this.id ? `&after=${this.id}.${this.applied}.${this.v?.id === this.id ? this.v.applied : 0}` : '';
    try { r = await this.api('GET', `/api/calls?rtc=1${af}${extra}`); } catch (e) { return null; }
    this.stun = Array.isArray(r.stun) ? r.stun : [];
    this.can = r.can ?? this.can;
    // One view acted on at a time, in order: a signal is applied once (a second setRemoteDescription would throw).
    const run = this.#q.then(() => this.#sync(r.call ?? null));
    this.#q = run.catch(() => {});
    await run;
    if (r.call?.signals?.some((s) => VIDEO_TYPS.includes(s.typ))) void this.#vRun(() => this.#vSync(r.call));   // video: its own queue, not awaited
    return r;
  }
  #loop() {
    if (this.#tm.poll !== undefined) return;
    const go = async () => { await this.tick(); if (this.view().live) this.#start('poll', this.o.pollMs, go); };
    this.#start('poll', this.o.pollMs, go);
  }

  async #pc() {
    let certificates;
    try { if (typeof this.RTC.generateCertificate === 'function') certificates = [await this.RTC.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' })]; } catch {}
    this.turn = await this.#turnNow();
    // Relay only and no TURN: nothing connects, nothing is gathered (a connection without TURN would gather host candidates).
    if (this.policy === 'relay' && !this.turn) throw Object.assign(new Error(RELAY_ONLY), { check: 'relay_only' });
    const pc = new this.RTC({ iceServers: iceServersOf(this.policy === 'relay' ? [] : this.stun, this.turn), bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require',
      ...(this.policy === 'relay' && { iceTransportPolicy: 'relay' }), ...(certificates && { certificates }) });
    for (const t of this.stream.getAudioTracks()) pc.addTrack(t, this.stream);
    this.prevIn = null;
    pc.addEventListener('track', (ev) => { try { this.onStream(ev.streams?.[0] ?? null); } catch {} });
    pc.addEventListener('iceconnectionstatechange', () => void this.#ice(pc));
    return pc;
  }
  async #turnNow() {
    try {
      const r = await this.api('GET', '/api/calls/turn');
      this.policy = r?.policy === 'relay' ? 'relay' : 'all';
      return r?.turn && Array.isArray(r.turn.urls) ? r.turn : null;
    } catch { return null; }
  }
  /** Before an ICE restart gathers: a TURN credential near its expiry is replaced (coturn refuses an expired one at a new allocation). */
  async #freshTurn(pc) {
    if (!this.turn || !Number.isSafeInteger(this.turn.exp) || this.turn.exp - TURN_FRESH_S > this.now() / 1000) return;
    const t = await this.#turnNow();
    if (!t || this.pc !== pc) return;
    this.turn = t;
    try { pc.setConfiguration?.({ ...(pc.getConfiguration?.() ?? {}), iceServers: iceServersOf(this.policy === 'relay' ? [] : this.stun, t) }); } catch {}
  }
  async #mic() {
    this.phase = 'mic'; this.#changed();
    if (this.can.mic) await this.api('POST', '/api/calls/mic');
    this.stream = await this.media();
  }
  async #gathered(pc, ms) {
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((r) => {
        const t = this.timers.setTimeout(r, ms);
        pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { this.timers.clearTimeout(t); r(); } });
      });
    }
    return this.#out(pc.localDescription.sdp);
  }
  /** What leaves this page: under the relay policy, relayed candidates only (relayOnly). */
  #out(sdp) { return this.policy === 'relay' ? relayOnly(sdp) : sdp; }
  /** The caller's candidates once the answer came: all gathered so far at once, then the rest once gathering is done
   *  (or lateMs), in batches of CANDS_MAX. */
  async #trickle(pc, attempt) {
    const had = new Set();
    const post = async () => {
      if (this.pc !== pc || this.attempt !== attempt || !this.id) return;
      const more = candsIn(this.#out(pc.localDescription?.sdp ?? '')).filter((c) => !had.has(c));
      for (let i = 0; i < more.length; i += CANDS_MAX) {
        const b = more.slice(i, i + CANDS_MAX);
        for (const c of b) had.add(c);
        await this.api('POST', '/api/calls/cands', { id: this.id, attempt, cands: b }).catch(() => {});
      }
    };
    await post();
    await this.#gathered(pc, this.o.lateMs);
    await post();
  }
  /** The candidates found after the SDP left, once (gathering done, or lateMs). */
  async #late(pc, attempt, sent) {
    await this.#gathered(pc, this.o.lateMs);
    if (this.pc !== pc || this.attempt !== attempt || !this.id) return;
    const had = new Set(candsIn(sent)), more = candsIn(this.#out(pc.localDescription?.sdp ?? '')).filter((c) => !had.has(c)).slice(0, CANDS_MAX);
    if (more.length) await this.api('POST', '/api/calls/cands', { id: this.id, attempt, cands: more }).catch(() => {});
  }
  async #remote(pc, type, sdp) {
    await pc.setRemoteDescription({ type, sdp: opusTune(noMdns(sdp)) });
    this.remote = true;
    for (const c of this.pending.splice(0)) await this.#add(pc, c);
  }
  async #add(pc, c) {
    if (/ [0-9a-f-]+\.local /i.test(c)) return;
    if (!this.remote) { this.pending.push(c); return; }
    try { await pc.addIceCandidate({ candidate: c, sdpMLineIndex: 0 }); } catch {}
  }
  #fail(e) { this.error = { check: e?.check ?? 'call', message: String(e?.message ?? e) }; }

  /** Call: the microphone, a fresh connection, the ring at once with an offer that holds no address (ringSdp); the
   *  candidates gather meanwhile and go once the answer comes (#trickle). */
  async place(did) {
    if (this.view().live) throw Object.assign(new Error('a call is going on already'), { check: 'call_busy' });
    this.#reset();
    this.place_ = did; this.call = null;
    try {
      await this.tick(`&to=${encodeURIComponent(did)}`);
      await this.#mic();
      this.phase = 'placing'; this.#changed();
      const pc = this.pc = await this.#pc();
      await pc.setLocalDescription(await pc.createOffer());
      const r = await this.api('POST', '/api/calls/start', { to: did, sdp: ringSdp(pc.localDescription.sdp) });
      this.id = r.call.id; this.call = r.call; this.phase = null;
      this.#changed(); this.#loop();
      void this.route().catch(() => {});   // the output the call started on (a headset if there is one)
      return r.call;
    } catch (e) {
      this.#fail(e); this.#close(); this.phase = 'failed'; this.#changed();
      throw e;
    }
  }
  /** Accept the ringing call: the microphone, a connection, the answer. Nothing is gathered before this. */
  async accept() {
    const c = this.call;
    if (!c || c.dir !== 'in' || c.state !== 'incoming' || this.pc) return;
    // A fresh call here: nothing of the last one carried over (its connection's flags, bitrate, timers).
    const applied = this.applied;
    this.#reset();
    this.call = c; this.id = c.id; this.applied = applied;
    try {
      await this.#mic();
      const pc = this.pc = await this.#pc();
      await this.#remote(pc, 'offer', c.offer);
      await pc.setLocalDescription(await pc.createAnswer());
      const sdp = await this.#gathered(pc, this.o.gatherMs);
      const r = await this.api('POST', '/api/calls/accept', { id: c.id, sdp });
      this.call = r.call; this.phase = null;
      this.#start('ice', this.o.iceMs, () => this.#noPath());
      void this.#late(pc, 1, sdp);
      this.#changed(); this.#loop();
      void this.route().catch(() => {});
    } catch (e) {
      this.#fail(e); this.phase = 'failed';
      // Relay only with no TURN here: the caller hears "Could not connect" (no_path), not a hang-up.
      await this.api('POST', '/api/calls/end', { id: c.id, reason: e?.check === 'relay_only' ? 'no_path' : 'hangup' }).catch(() => {});
      this.#close(); this.#changed();
    }
  }
  async decline() { const c = this.call; if (c?.dir === 'in' && c.state === 'incoming') { const r = await this.api('POST', '/api/calls/decline', { id: c.id }).catch(() => null); if (r) this.call = r.call; this.#close(); this.#changed(); } }
  async hangup(reason = 'hangup') {
    const id = this.id ?? this.call?.id;
    if (!id) { this.#close(); this.phase = null; this.#changed(); return; }
    const r = await this.api('POST', '/api/calls/end', { id, reason }).catch(() => null);
    if (r?.call) this.call = r.call;
    this.#close(); this.#changed();
  }
  mute(on) { this.muted = on === true; this.#tracks(); this.#changed(); }
  #tracks() { for (const t of this.stream?.getAudioTracks() ?? []) t.enabled = !this.muted && !this.held; }
  async speaker(on) { if (!this.can.speaker) return; await this.api('POST', '/api/calls/speaker', { on: on === true }); this.speakerOn = on === true; this.#changed(); }
  /** The audio output to <to> (ROUTES), or (none) the state asked → { current, available, held }; null where the host has no routes. */
  async route(to) {
    if (!this.can.route) return null;
    const r = await this.api('POST', '/api/calls/route', ROUTES.includes(to) ? { to } : {});
    this.routed(r);
    return this.audioRoute;
  }
  /** The host's route state (its answer, or the shell's {ev:"route"}): the output, the choices, another call holding the audio. */
  routed(r) {
    if (!r || typeof r !== 'object') return;
    this.audioRoute = { current: ROUTES.includes(r.current) ? r.current : null, available: ROUTES.filter((x) => Array.isArray(r.available) && r.available.includes(x)) };
    this.speakerOn = this.audioRoute.current === 'speaker';
    this.held = r.held === true && this.view().live;
    this.#tracks();
    this.#changed();
  }
  /** The page leaves the call screen for good (Close on the ended state). */
  dismiss() { if (!this.view().live) { this.call = null; this.phase = null; this.error = null; this.#changed(); } }

  async #noPath() { if (!this.ever && this.id) { this.error = { check: 'no_path', message: this.turn ? NO_PATH_RELAYED : NO_PATH }; await this.hangup('no_path'); } }
  async #ice(pc) {
    if (this.pc !== pc) return;
    const s = pc.iceConnectionState;
    if (s === 'connected' || s === 'completed') {
      for (const k of ['ice', 'disc', 'retry', 'lost']) this.#stop(k);
      if (this.reconnecting) { this.reconnecting = false; this.#changed(); }
      if (!this.ever) {
        this.ever = true;
        try { this.relayed = relayedOf(await pc.getStats()); } catch {}
        await this.#bitrate(pc);
        this.#start('stats', this.o.statsMs, () => this.#stats(pc));
        const r = await this.api('POST', '/api/calls/connected', { id: this.id }).catch(() => null);
        if (r?.call) this.call = r.call;
        this.#changed();
      }
    } else if (s === 'disconnected' || s === 'failed') {
      if (!this.ever) { if (s === 'failed') await this.#noPath(); return; }
      this.#drop(s === 'failed' ? 0 : this.o.disconnectedMs);
    }
  }
  /** The path dropped (or the network changed): "Reconnecting…"; the caller restarts ICE after ms (one side only: no restart
   *  glare), again every RETRY_MS while it does not connect; either side gives up LOST_MS after the drop ("Connection lost"). */
  #drop(ms) {
    if (!this.reconnecting) { this.reconnecting = true; this.#changed(); }
    if (this.call?.dir === 'out' && this.#tm.disc === undefined) this.#start('disc', ms, () => this.#restart());
    if (this.#tm.lost === undefined) this.#start('lost', this.o.lostMs, () => this.hangup('lost'));
  }
  /** The shell saw the network change (Android's default network: Wi-Fi to mobile data, a new address): the caller
   *  restarts at once, before ICE notices; the callee waits for the caller's restart. */
  networkChanged() {
    if (!this.ever || !this.pc || this.call?.state !== 'active') return;
    if (this.call.dir === 'out') { this.#stop('disc'); this.#drop(0); }
  }
  async #restart() {
    const pc = this.pc;
    if (!pc || !this.id || !this.reconnecting) return;
    const attempt = this.attempt + 1;
    // Not connected again within RETRY_MS: another restart (a later network may be up by then).
    this.#start('retry', this.o.retryMs, () => { if (this.reconnecting && this.pc === pc) { this.#stop('disc'); this.#start('disc', 0, () => this.#restart()); } });
    try {
      await this.#freshTurn(pc);
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      this.remote = false;
      const sdp = await this.#gathered(pc, this.o.gatherMs);
      if (this.pc !== pc) return;
      const r = await this.api('POST', '/api/calls/restart', { id: this.id, attempt, sdp });
      this.attempt = attempt; this.call = r.call;
      void this.#late(pc, attempt, sdp);
    } catch {}
  }
  /** The far end's RTCP every STATS_MS: loss and round trip → the bars, and this side's bitrate stepped (MIN_BPS to MAX_BPS). */
  async #stats(pc) {
    if (this.pc !== pc) return;
    try {
      const r = await pc.getStats();
      let loss = null, rtt = null, inLost = null, inRecv = null;
      r.forEach((x) => {
        if (x.type === 'remote-inbound-rtp' && (x.kind ?? 'audio') === 'audio') {
          if (typeof x.fractionLost === 'number') loss = Math.max(loss ?? 0, x.fractionLost);
          if (typeof x.roundTripTime === 'number') rtt = x.roundTripTime;
        } else if (x.type === 'inbound-rtp' && (x.kind ?? 'audio') === 'audio') { inLost = x.packetsLost ?? 0; inRecv = x.packetsReceived ?? 0; }
        else if (x.type === 'candidate-pair' && x.nominated && typeof x.currentRoundTripTime === 'number' && rtt === null) rtt = x.currentRoundTripTime;
      });
      this.relayed = relayedOf(r);
      // What reaches this side: the loss since the last read.
      const p = this.prevIn;
      if (inLost !== null) {
        this.prevIn = { lost: inLost, recv: inRecv };
        if (p) { const dl = Math.max(0, inLost - p.lost), dr = Math.max(0, inRecv - p.recv); if (dl + dr > 0) loss = Math.max(loss ?? 0, dl / (dl + dr)); }
      }
      this.loss = loss; this.rtt = rtt;
      if (!this.reconnecting) this.quality = barsOf(loss, rtt);
      const n = nextBps(this.bps, loss, rtt, this.clean);
      this.clean = n.clean;
      if (n.bps !== this.bps) { this.bps = n.bps; await this.#bitrate(pc); }
      this.#changed();
    } catch {}
    if (this.pc === pc) this.#start('stats', this.o.statsMs, () => this.#stats(pc));
  }
  async #bitrate(pc) {
    for (const snd of pc.getSenders?.() ?? []) {
      if (snd.track && snd.track.kind !== 'audio') continue;
      try {
        const p = snd.getParameters();
        if (!p.encodings || p.encodings.length === 0) p.encodings = [{}];
        p.encodings[0].maxBitrate = this.bps;
        await snd.setParameters(p);
      } catch {}
    }
  }
  async #sync(call) {
    const was = this.call;
    if (call === null) {
      // Gone from the host (KEEP_MS after its end, or the page started before it): nothing live here either.
      if (was && was.state !== 'ended' && !this.place_) { this.#close(); this.call = null; this.#changed(); }
      else if (this.call && this.call.state === 'ended' && !this.pc) { /* kept on the screen until dismissed */ }
      return;
    }
    if (this.place_ && call.dir === 'out' && this.id === null) return;   // placing: its own answer says the id
    if (this.id && call.id !== this.id) {
      // Ours ended, another one came (a glare's ring, a new call): this page's connection goes.
      if (this.pc) this.#close();
    }
    const fresh = !was || was.id !== call.id;
    this.call = call;
    if (fresh) { this.applied = 0; this.error = null; if (call.dir === 'in') { this.id = null; this.attempt = 1; } }   // a new call: the last one's error goes
    if (call.state === 'ended') { if (this.pc || this.stream) this.#close(); this.#changed(); return; }
    // Glare: theirs stands and this side wanted the call too: taken at once.
    if (call.dir === 'in' && call.state === 'incoming' && call.glare && !this.pc) { this.#changed(); return this.accept(); }
    const pc = this.pc;
    for (const s of call.signals) {
      if (!pc || this.pc !== pc) break;
      if (s.n <= this.applied) continue;
      this.applied = s.n;
      try {
        if (s.typ === 'answer' && call.dir === 'out' && s.attempt === this.attempt) {
          await this.#remote(pc, 'answer', s.sdp);
          if (s.attempt === 1) { this.#start('ice', this.o.iceMs, () => this.#noPath()); void this.#trickle(pc, 1); }
          // A restart whose path never dropped (the shell's network event came first): ICE stays connected, no event comes.
          else if (['connected', 'completed'].includes(pc.iceConnectionState)) void this.#ice(pc);
        } else if (s.typ === 'cands' && s.attempt === this.attempt) {
          for (const c of s.cands) await this.#add(pc, c);
        } else if (s.typ === 'restart' && call.dir === 'in') {
          this.attempt = s.attempt; this.remote = false;
          await this.#freshTurn(pc);
          await this.#remote(pc, 'offer', s.sdp);
          await pc.setLocalDescription(await pc.createAnswer());
          const sdp = await this.#gathered(pc, this.o.gatherMs);
          await this.api('POST', '/api/calls/accept', { id: this.id, attempt: s.attempt, sdp });
          void this.#late(pc, s.attempt, sdp);
        }
      } catch (e) { this.#fail(e); }
    }
    this.#changed();
    if (call.state !== 'ended') this.#loop();
  }
  #close() {
    if (this.v) this.#vEnd();   // video: the second connection and the camera go with the call
    for (const k of ['ice', 'disc', 'retry', 'lost', 'stats']) this.#stop(k);
    this.reconnecting = false;
    try { this.pc?.close(); } catch {}
    for (const t of this.stream?.getTracks?.() ?? []) { try { t.stop(); } catch {} }
    this.pc = null; this.stream = null; this.place_ = null; this.remote = false; this.pending = [];
    try { this.onStream(null); } catch {}
  }

  // ---------------------------------------------------------------- video (design/calls.md "Video")
  // A second RTCPeerConnection, video only, made on the first Camera of either side; the call's own connection (this.pc),
  // its SDP, its timers and its restarts are never touched from here. Its messages are worked on their own queue (#vq).
  #vq = Promise.resolve();
  #vRun(f) { const r = this.#vq.then(f); this.#vq = r.catch(() => {}); return r; }
  /**
   * The page's camera and video elements: camera(facing) → a MediaStream with one video track (getUserMedia({ video:
   * { ...VIDEO, facingMode } }); refused: camera_permission, no_camera); onVideo(stream | null) the far end's video;
   * onPreview(stream | null) this side's. Without it the page still receives the far end's video, it shows no Camera.
   */
  useVideo({ camera, onVideo = () => {}, onPreview = () => {} } = {}) { this.vh = { camera, onVideo, onPreview }; }
  /** view().video: mine off, preview (the camera open, shown only here, nothing sent) or on; theirs on or off; paused: this
   *  side's sending (weak, away); theirsPaused; facing; can; error. */
  #vView() {
    const v = this.v;
    return { mine: v?.mine ?? 'off', theirs: v && v.theirs !== 'off' ? 'on' : 'off', theirsPaused: v?.theirs === 'paused', paused: v?.mine === 'on' ? v.paused : null,
      facing: v?.facing ?? 'user', can: typeof this.vh?.camera === 'function', since: v?.since ?? 0, error: v?.error ?? null };
  }
  #v() {
    if (this.v && this.v.id === this.id) return this.v;
    if (this.v) this.#vEnd();
    this.v = { id: this.id, mine: 'off', theirs: 'off', paused: null, facing: 'user', since: 0, error: null, stream: null, remote: null, told: 'off', mySeq: 0, theirSeq: 0,
      pc: null, tr: null, seq: 0, applied: 0, answered: false, hasRemote: false, pending: [], early: null, policy: 'all', relayed: null, clean: 0, downAt: 0, rebuilt: 0, gen: 0, opening: false, flipping: false };
    this.#start('vwatch', this.o.statsMs, () => this.#vWatch());
    return this.v;
  }
  #vErr(e) { return { check: e?.check ?? 'camera', message: String(e?.message ?? e) }; }
  #vOut(v, sdp) { return v.policy === 'relay' ? relayOnly(sdp) : sdp; }
  #vTracks(v) { for (const t of v.stream?.getTracks?.() ?? []) { try { t.stop(); } catch {} } v.stream = null; try { this.vh?.onPreview(null); } catch {} }

  /** The camera opened for this side's eyes only (the preview before sharing): mine "preview", nothing sent, no message, no
   *  connection; video(true) then shares this very camera, video(false) closes it. The permission asked at this tap only. */
  async preview() {
    const c = this.call;
    if (!c || c.state !== 'active' || !this.id || !this.pc || typeof this.vh?.camera !== 'function') return;
    const v = this.#v();
    if (v.mine !== 'off' || v.opening) return;
    v.error = null;
    if (await this.#vOpen(v)) v.mine = 'preview';
    this.#changed();
  }
  /** The camera of v.facing opened into v.stream (the one before stopped), the preview told; → whether it opened (false:
   *  refused, v.error said; or cancelled, by Camera off or the end). Opened while the screen is away (a permission dialog
   *  over the app): closed again at once, opened once back. */
  async #vOpen(v) {
    const gen = ++v.gen;
    v.opening = true;
    let s;
    try { s = await this.vh.camera(v.facing); } catch (e) { if (v.gen === gen) { v.opening = false; v.error = this.#vErr(e); } return false; }
    const stop = () => { for (const t of s?.getTracks?.() ?? []) { try { t.stop(); } catch {} } };
    if (this.v !== v || v.gen !== gen || this.call?.state !== 'active') { stop(); return false; }
    v.opening = false;
    if (v.paused === 'away') { stop(); return true; }
    for (const t of s.getVideoTracks?.() ?? []) { try { t.contentHint = 'motion'; } catch {} }
    const old = v.stream;
    v.stream = s;
    if (old && old !== s) for (const t of old.getTracks?.() ?? []) { try { t.stop(); } catch {} }
    try { this.vh.onPreview(s); } catch {}
    return true;
  }
  /** Camera: this side's camera shared (from the preview: that same camera; else opened now, the permission asked at this
   *  tap only) or off (a camera still opening: cancelled). The call's audio goes on as it was. */
  async video(on) {
    const c = this.call;
    if (!c || c.state !== 'active' || !this.id || !this.pc) return;
    if (on && typeof this.vh?.camera !== 'function') return;
    const v = this.#v();
    if (on) {
      if (v.mine === 'on' || (v.opening && v.mine !== 'preview')) return;   // the preview's camera switching: shared once it opens
      v.error = null;
      if (v.mine !== 'preview' && !await this.#vOpen(v)) { this.#changed(); return; }
      v.mine = 'on';
      this.#changed();
      await this.#vRun(async () => {
        this.#vSay();
        if (v.pc) await this.#vSend();
        else if (this.call?.dir === 'out') await this.#vOffer();
        // The callee waits for the caller's offer (its app answers our vstate on with one); none: their app has no video.
        else this.#start('vwait', this.o.videoWaitMs ?? VIDEO_WAIT_MS, () => { if (this.v === v && !v.pc && v.mine === 'on') this.#vNone(v); });
      });
    } else {
      if (v.opening) { v.gen++; v.opening = false; }
      if (v.mine === 'off') { this.#vTracks(v); this.#changed(); return; }
      const was = v.mine;
      v.mine = 'off'; v.paused = v.paused === 'away' ? 'away' : null;
      this.#vTracks(v);
      if (was === 'on') await this.#vRun(async () => { await this.#vSend(); this.#vSay(); });
    }
    this.#changed();
  }
  /**
   * Switch camera (front, back), in the preview or while sharing: one camera open at a time (most phones cannot open both:
   * the second refused while the first runs), so this one stopped, the other opened and put on the same sender in its
   * place (replaceTrack: no new offer, the far end's picture goes on). The other refused: this one opened again.
   */
  async flip() {
    const v = this.v;
    if (!v || v.mine === 'off' || v.paused === 'away' || v.flipping || typeof this.vh?.camera !== 'function') return;
    v.flipping = true;
    const was = v.facing, mine = v.mine;
    try {
      for (const t of v.stream?.getTracks?.() ?? []) { try { t.stop(); } catch {} }
      v.facing = was === 'user' ? 'environment' : 'user';
      v.error = null;
      if (!await this.#vOpen(v)) {
        const e = v.error;
        if (this.v !== v || v.mine !== mine) return;
        v.facing = was;
        if (await this.#vOpen(v)) v.error = e;
        else { v.stream = null; await this.video(false); return; }
      }
      if (v.mine === 'on') await this.#vRun(() => this.#vSend());
    } finally { v.flipping = false; }
    this.#changed();
  }
  /** The call screen away (Back to the bar, the page hidden): this side's camera stopped and nothing sent (battery); the far
   *  end's video still received. Back on the screen: the camera again, sending once the link allows. */
  async videoAway(away) {
    const v = this.v;
    if (!v) return;
    if (away) {
      if (v.paused === 'away') return;
      v.paused = 'away';
      if (v.mine !== 'off') this.#vTracks(v);
      await this.#vRun(async () => { await this.#vSend(); this.#vSay(); });
    } else {
      if (v.paused !== 'away') return;
      v.paused = null; v.clean = 0;
      if (v.mine !== 'off' && !await this.#vOpen(v) && this.v === v) { v.mine = 'off'; this.#vTracks(v); }
      if (this.v !== v) return;
      await this.#vRun(async () => { await this.#vSend(); this.#vSay(); });
    }
    this.#changed();
  }
  /** This side's camera told to the contact (vstate), once per change: on, off, or paused (weak, away). */
  #vSay() {
    const v = this.v;
    if (!v || !this.id) return;
    const cam = v.mine !== 'on' ? 'off' : v.paused ? 'paused' : 'on';
    if (cam === v.told) return;
    v.told = cam;
    void this.api('POST', '/api/calls/video', { id: this.id, typ: 'vstate', seq: ++v.mySeq, cam }).catch(() => {});
  }
  /** The video connection: the call's STUN, a TURN credential asked now, the relay policy ("Always relay my media": TURN only). */
  async #vPc(v) {
    let certificates, turn = null, policy = this.policy;
    try { if (typeof this.RTC.generateCertificate === 'function') certificates = [await this.RTC.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' })]; } catch {}
    try { const r = await this.api('GET', '/api/calls/turn'); turn = r?.turn && Array.isArray(r.turn.urls) ? r.turn : null; if (r?.policy === 'relay') policy = 'relay'; } catch {}
    if (policy === 'relay' && !turn) throw Object.assign(new Error(RELAY_ONLY), { check: 'relay_only' });
    v.policy = policy;
    const pc = new this.RTC({ iceServers: iceServersOf(policy === 'relay' ? [] : this.stun, turn), bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require',
      ...(policy === 'relay' && { iceTransportPolicy: 'relay' }), ...(certificates && { certificates }) });
    // The far end's track in a stream of its own: the video sender is a bare transceiver (no stream named in its SDP, "a=msid:-"),
    // so the event's streams is empty (it was taken as "no video": the far end's tile stayed empty while frames arrived).
    pc.addEventListener('track', (ev) => {
      if (this.v !== v || v.pc !== pc) return;
      const MS = globalThis.MediaStream;
      v.remote = ev.streams?.[0] ?? (ev.track && typeof MS === 'function' ? new MS([ev.track]) : null);
      try { this.vh?.onVideo(v.remote); } catch {}
    });
    return pc;
  }
  /** VP8 first where the browser says (smaller SDP, a software encoder everywhere). */
  #vCodecs(tr) {
    try {
      const caps = globalThis.RTCRtpSender?.getCapabilities?.('video')?.codecs ?? [];
      const keep = caps.filter((x) => /^video\/(vp8|rtx)$/i.test(x.mimeType));
      if (typeof tr?.setCodecPreferences === 'function' && keep.some((x) => /vp8/i.test(x.mimeType))) tr.setCodecPreferences(keep);
    } catch {}
  }
  /** The video sender as this side wants it: the camera's track or none; sending only while on and not paused; capped. */
  async #vSend() {
    const v = this.v, snd = v?.tr?.sender;
    if (!snd) return;
    const track = v.mine === 'on' && v.stream ? v.stream.getVideoTracks?.()[0] ?? null : null;
    try { if (snd.track !== track) await snd.replaceTrack(track); } catch {}
    try {
      const p = snd.getParameters();
      if (!p.encodings || p.encodings.length === 0) p.encodings = [{}];
      const e = p.encodings[0];
      e.active = Boolean(track) && !v.paused;
      e.maxBitrate = v.policy === 'relay' || v.relayed === true || this.relayed === true ? VIDEO_RELAY_BPS : VIDEO_BPS;
      e.maxFramerate = 15; e.priority = 'very-low'; e.networkPriority = 'very-low';
      p.degradationPreference = 'maintain-framerate';
      await snd.setParameters(p);
    } catch {}
  }
  #vDrop(v) {
    try { v.pc?.close(); } catch {}
    v.pc = null; v.tr = null; v.answered = false; v.up = false; v.hasRemote = false; v.pending = []; v.downAt = 0; v.relayed = null;
    if (v.remote) { v.remote = null; try { this.vh?.onVideo(null); } catch {} }
  }
  /** No video came from the contact's app (an older app drops these messages): said; this side's camera off. */
  #vNone(v) {
    v.error = { check: 'video_none', message: VIDEO_NONE };
    this.#stop('vwait');
    this.#vDrop(v);
    if (v.mine === 'on') { v.mine = 'off'; this.#vTracks(v); this.#vSay(); }
    this.#changed();
  }
  /** The caller: a fresh video connection (seq + 1), its offer, gathered as the call's answer is. */
  async #vOffer() {
    const v = this.v;
    if (!v || this.call?.dir !== 'out' || !this.id) return;
    this.#vDrop(v);
    v.rebuilt = this.now();
    try {
      const pc = v.pc = await this.#vPc(v);
      const seq = ++v.seq;
      v.tr = pc.addTransceiver('video', { direction: 'sendrecv' });
      this.#vCodecs(v.tr);
      await this.#vSend();
      await pc.setLocalDescription(await pc.createOffer());
      const sdp = this.#vOut(v, await this.#gathered(pc, this.o.gatherMs));
      if (this.v !== v || v.pc !== pc) return;
      await this.api('POST', '/api/calls/video', { id: this.id, typ: 'voffer', seq, sdp });
      this.#start('vwait', this.o.videoWaitMs ?? VIDEO_WAIT_MS, () => { if (this.v === v && v.pc === pc && !v.answered) this.#vNone(v); });
      void this.#vLate(v, pc, seq, sdp);
    } catch (e) {
      v.error = this.#vErr(e); this.#vDrop(v);
      if (v.mine === 'on') { v.mine = 'off'; this.#vTracks(v); this.#vSay(); }
      this.#changed();
    }
  }
  /** The callee: the caller's offer answered on a fresh connection (an older one closed), this side's camera on it if on. */
  /**
   * A caller's voffer: answered at most once per VIDEO_WAIT_MS (each builds a connection and asks a TURN server; a contact
   * sending ever higher seqs built them unthrottled). One within the window waits for its end, the latest of them kept.
   */
  async #vOffered(v, s) {
    const wait = v.offerAt ? v.offerAt + (this.o.videoWaitMs ?? VIDEO_WAIT_MS) - this.now() : 0;
    if (wait > 0) {
      if (!v.held || s.seq > v.held.seq) v.held = s;
      if (this.#tm.voffer === undefined) {
        this.#start('voffer', wait, () => this.#vRun(async () => {
          const h = v.held;
          v.held = null;
          if (!h || this.v !== v || h.seq <= v.seq || this.call?.state === 'ended') return;
          try { await this.#vOffered(v, h); } catch (e) { v.error = this.#vErr(e); }
          this.#changed();
        }));
      }
      return;
    }
    v.offerAt = this.now();
    await this.#vAnswer(v, s);
  }
  async #vAnswer(v, s) {
    this.#vDrop(v);
    const pc = v.pc = await this.#vPc(v);
    v.seq = s.seq;
    await pc.setRemoteDescription({ type: 'offer', sdp: noMdns(s.sdp) });
    v.hasRemote = true;
    v.tr = pc.getTransceivers?.()[0] ?? null;
    if (v.tr) { try { v.tr.direction = 'sendrecv'; } catch {} this.#vCodecs(v.tr); }
    await this.#vSend();
    await pc.setLocalDescription(await pc.createAnswer());
    const sdp = this.#vOut(v, await this.#gathered(pc, this.o.gatherMs));
    if (this.v !== v || v.pc !== pc) return;
    await this.api('POST', '/api/calls/video', { id: this.id, typ: 'vanswer', seq: s.seq, sdp });
    v.answered = true;
    this.#stop('vwait');
    await this.#vSend();
    if (v.early?.seq === s.seq) for (const c of v.early.cands) await this.#vAdd(v, c);
    v.early = null;
    void this.#vLate(v, pc, s.seq, sdp);
  }
  async #vAdd(v, c) {
    if (/ [0-9a-f-]+\.local /i.test(c)) return;
    if (!v.hasRemote) { v.pending.push(c); return; }
    try { await v.pc?.addIceCandidate({ candidate: c, sdpMLineIndex: 0 }); } catch {}
  }
  /** The candidates found after the video SDP left, once (gathering done, or lateMs), in vcands. */
  async #vLate(v, pc, seq, sent) {
    await this.#gathered(pc, this.o.lateMs);
    if (this.v !== v || v.pc !== pc || !this.id) return;
    const had = new Set(candsIn(sent)), more = candsIn(this.#vOut(v, pc.localDescription?.sdp ?? '')).filter((c) => !had.has(c)).slice(0, CANDS_MAX);
    if (more.length) await this.api('POST', '/api/calls/video', { id: this.id, typ: 'vcands', seq, cands: more }).catch(() => {});
  }
  /** The contact's video messages in the Line's view (each once, in order). */
  async #vSync(call) {
    if (!call || call.id !== this.id || !this.pc || call.state === 'ended') return;
    const v = this.#v();
    for (const s of call.signals) {
      if (!VIDEO_TYPS.includes(s.typ) || s.n <= v.applied) continue;
      v.applied = s.n;
      try {
        if (s.typ === 'vstate' && s.seq > v.theirSeq) {
          v.theirSeq = s.seq;
          if (v.theirs === 'off' && s.cam !== 'off') v.since = this.now();
          v.theirs = s.cam;
          // Their camera on and no video connection yet: the caller makes one (this side's camera may stay off).
          if (s.cam !== 'off' && !v.pc && this.call?.dir === 'out' && !this.reconnecting) await this.#vOffer();
        } else if (s.typ === 'voffer' && this.call?.dir === 'in' && s.seq > v.seq) await this.#vOffered(v, s);
        else if (s.typ === 'vanswer' && this.call?.dir === 'out' && s.seq === v.seq && v.pc && !v.answered) {
          await v.pc.setRemoteDescription({ type: 'answer', sdp: noMdns(s.sdp) });
          v.hasRemote = true; v.answered = true;
          this.#stop('vwait');
          for (const c of v.pending.splice(0)) await this.#vAdd(v, c);
          await this.#vSend();
        } else if (s.typ === 'vcands') {
          if (s.seq === v.seq && v.pc) for (const c of s.cands) await this.#vAdd(v, c);
          else if (s.seq > v.seq) v.early = { seq: s.seq, cands: s.cands };
        }
      } catch (e) { v.error = this.#vErr(e); }
      if (this.v !== v) return;
    }
    this.#changed();
  }
  /**
   * Every statsMs while video is in this call: audio first. Weak (the call Reconnecting, its bitrate stepped down, its loss
   * at 5 % or its round trip at 400 ms, the video's own loss at 10 %, the video connection down): this side stops sending
   * video at once ("Video paused: weak connection"); VIDEO_CLEAN clean reads in a row: it sends again. A video connection
   * down RETRY_MS while the call is connected: the caller makes a fresh one (a network change restarted only the call's).
   */
  async #vWatch() {
    const v = this.v;
    if (!v) return;
    let vloss = null;
    const pc = v.pc;
    if (pc && v.answered) {
      try {
        const r = await pc.getStats();
        r.forEach((x) => { if (x.type === 'remote-inbound-rtp' && x.kind === 'video' && typeof x.fractionLost === 'number') vloss = Math.max(vloss ?? 0, x.fractionLost); });
        v.relayed = relayedOf(r);
      } catch {}
    }
    if (this.v !== v) return;
    // Not connected: counted weak only once it had been (a connection still being made sends nothing anyway); either way,
    // down RETRY_MS while the call is connected, the caller makes a fresh one.
    const st = pc?.iceConnectionState, stuck = Boolean(pc && v.answered && !['connected', 'completed'].includes(st));
    if (pc && !stuck && v.answered) v.up = true;
    const down = stuck && v.up === true;
    v.downAt = stuck ? v.downAt || this.now() : 0;
    const loss = this.loss ?? 0, rtt = this.rtt ?? 0;
    const weak = this.reconnecting || this.bps < MAX_BPS || loss >= 0.05 || rtt >= 0.4 || (vloss ?? 0) >= 0.1 || (down && v.mine === 'on');
    const clean = !this.reconnecting && this.bps >= MAX_BPS && loss < 0.02 && rtt < 0.3 && (vloss ?? 0) < 0.05 && !down;
    if (v.mine === 'on' && v.paused !== 'away') {
      if (weak) {
        v.clean = 0;
        if (v.paused !== 'weak') { v.paused = 'weak'; await this.#vRun(async () => { await this.#vSend(); this.#vSay(); }); this.#changed(); }
      } else if (v.paused === 'weak') {
        v.clean = clean ? v.clean + 1 : 0;
        if (v.clean >= VIDEO_CLEAN) { v.paused = null; v.clean = 0; await this.#vRun(async () => { await this.#vSend(); this.#vSay(); }); this.#changed(); }
      } else await this.#vRun(() => this.#vSend());   // the cap follows the path (TURN: lower)
    }
    const wanted = v.mine === 'on' || v.theirs !== 'off';
    if (this.call?.dir === 'out' && wanted && !this.reconnecting && v.downAt && this.now() - v.downAt >= this.o.retryMs && this.now() - v.rebuilt >= this.o.retryMs) { v.rebuilt = this.now(); void this.#vRun(() => this.#vOffer()); }
    if (this.v === v) this.#start('vwatch', this.o.statsMs, () => this.#vWatch());
  }
  /** The call ended (or a new one began): the video connection closed, the camera stopped, both elements emptied. */
  #vEnd() {
    const v = this.v;
    this.v = null;
    this.#stop('vwatch'); this.#stop('vwait'); this.#stop('voffer');
    if (!v) return;
    this.#vDrop(v);
    this.#vTracks(v);
  }
}
