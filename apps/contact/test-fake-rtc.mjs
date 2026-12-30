// SPDX-License-Identifier: AGPL-3.0-only
// A fake RTCPeerConnection for the call tests (test-call.mjs, apps/web/test-web.mjs's two pages): what call.mjs's Phone
// uses, with the one property that matters for security modelled: two connections meet only when each one's remote
// description names the other's ICE credentials and the other's DTLS certificate fingerprint (a relay that swapped
// an SDP would hold a certificate that matches neither). Not shipped (package.json files), never in a page.
//
//   const net = fakeNet({ lateMs })  net.RTC (the constructor), net.media() (a stream with one audio track)
//   net.direct = false: no candidate pair answers (no_path); net.cut(): every connection disconnected, and with
//   net.blocked = true they stay so; net.fail(): every connection failed (a network change: the old path is gone); net.loss
//   (0 to 1) and net.rtt (s): what getStats() reports (the far end's RTCP, and this side's receive counters); a sender's
//   setParameters is kept (sender.bps); net.certs: certificates made; net.pcs: the open ones.
//   net.roam({ noticeMs }): a network change (Wi-Fi to mobile data): every pair of credentials connected now is dead (no
//   packet passes: flowing(pc) false; it never connects again), candidates gathered from now on carry new addresses
//   (198.51.100.x, 10.n.0.x); only an ICE restart (fresh credentials on both sides) connects again. ICE notices the dead
//   path noticeMs later (disconnected), or never (null: the shell's signal comes first, as on Android). net.flowing(pc):
//   connected on a live pair (media passes).
let seq = 0;
const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); };
const fpOf = () => rand(32).toUpperCase().match(/../g).join(':');

export function fakeNet({ lateMs = 60, connectMs = 15 } = {}) {
  const net = { direct: true, blocked: false, certs: 0, pcs: new Set(), made: 0, loss: 0, rtt: 0.05, gen: 0, dead: new Set() };
  const pairOf = (a, b) => [a, b].sort().join('/');
  class Track { constructor() { this.kind = 'audio'; this.enabled = true; this.stopped = false; } stop() { this.stopped = true; } }
  class Stream { constructor() { this.id = `s${++seq}`; this.tracks = [new Track()]; } getAudioTracks() { return this.tracks; } getTracks() { return this.tracks; } }
  class PC {
    static async generateCertificate() { net.certs++; return { fp: fpOf() }; }
    constructor(cfg = {}) {
      net.made++;
      this.cfg = cfg; this.cert = cfg.certificates?.[0] ?? { fp: fpOf() }; this.ufrag = rand(4); this.pwd = rand(12);
      this.localDescription = null; this.remoteDescription = null; this.iceGatheringState = 'new'; this.iceConnectionState = 'new';
      this.l = {}; this.senders = []; this.found = []; this.got = []; this.tracked = false; this.closed = false;
      net.pcs.add(this);
    }
    addEventListener(t, f) { (this.l[t] ??= []).push(f); }
    emit(t, ev = {}) { for (const f of this.l[t] ?? []) f(ev); }
    addTrack(t, s) {
      const snd = { track: t, stream: s, p: { encodings: [{}] }, bps: null, getParameters() { return JSON.parse(JSON.stringify(this.p)); }, async setParameters(p) { this.p = p; this.bps = p.encodings?.[0]?.maxBitrate ?? null; } };
      this.senders.push(snd);
      return snd;
    }
    getSenders() { return this.senders; }
    async getStats() {
      // 50 packets a second each way; the share net.loss of them lost.
      this.rx = (this.rx ?? { recv: 0, lost: 0 });
      const n = 150, lost = Math.round(n * net.loss);
      this.rx.recv += n - lost; this.rx.lost += lost;
      return new Map([['r1', { type: 'remote-inbound-rtp', kind: 'audio', fractionLost: net.loss, roundTripTime: net.rtt }], ['i1', { type: 'inbound-rtp', kind: 'audio', packetsLost: this.rx.lost, packetsReceived: this.rx.recv }]]);
    }
    sdp(type) {
      return ['v=0', `o=- ${seq} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0', 'a=mid:0',
        'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', `a=ice-ufrag:${this.ufrag}`, `a=ice-pwd:${this.pwd}`,
        `a=fingerprint:sha-256 ${this.cert.fp}`, `a=setup:${type === 'offer' ? 'actpass' : 'active'}`, 'a=sendrecv', ...this.found.map((c) => `a=${c}`)].join('\r\n') + '\r\n';
    }
    async createOffer(o = {}) { if (o.iceRestart) { this.ufrag = rand(4); this.pwd = rand(12); } return { type: 'offer', sdp: this.sdp('offer') }; }
    async createAnswer() { return { type: 'answer', sdp: this.sdp('answer') }; }
    async setLocalDescription(d) {
      this.type = d.type; this.found = [];
      this.localDescription = { type: d.type, sdp: this.sdp(d.type) };
      this.iceGatheringState = 'gathering'; this.emit('icegatheringstatechange');
      const n = ++seq;
      const host = net.gen ? `10.${net.gen}.0.${n % 250}` : `192.0.2.${n % 250}`, srflx = net.gen ? `198.51.100.${n % 250}` : `203.0.113.${n % 250}`;
      setTimeout(() => { if (this.closed) return; this.found.push(`candidate:${n} 1 udp 2122260223 ${host} ${5000 + (n % 1000)} typ host`); this.localDescription = { type: this.type, sdp: this.sdp(this.type) }; this.emit('icecandidate', { candidate: {} }); }, 5);
      setTimeout(() => {
        if (this.closed) return;
        this.found.push(`candidate:${n + 1} 1 udp 1686052607 ${srflx} ${6000 + (n % 1000)} typ srflx raddr 0.0.0.0 rport 0`);
        this.localDescription = { type: this.type, sdp: this.sdp(this.type) };
        this.iceGatheringState = 'complete'; this.emit('icecandidate', { candidate: null }); this.emit('icegatheringstatechange');
        this.try();
      }, lateMs);
      this.try();
    }
    async setRemoteDescription(d) {
      if (!/^a=fingerprint:sha-256 /m.test(d.sdp)) throw new Error('no fingerprint');
      const uf = /^a=ice-ufrag:(\S+)/m.exec(d.sdp)[1];
      // An ICE restart offer from the far end: this side's credentials change too.
      if (d.type === 'offer' && this.remoteDescription && this.remoteUfrag !== uf) { this.ufrag = rand(4); this.pwd = rand(12); }
      this.remoteDescription = d; this.remoteUfrag = uf; this.remoteFp = /^a=fingerprint:sha-256 (\S+)/m.exec(d.sdp)[1];
      this.tuned = d.sdp;
      this.try();
    }
    async addIceCandidate(c) { if (!this.remoteDescription) throw new Error('no remote description'); this.got.push(c.candidate); this.try(); }
    peer() { return [...net.pcs].find((p) => p !== this && p.ufrag === this.remoteUfrag && p.remoteUfrag === this.ufrag) ?? null; }
    state(s) { if (this.iceConnectionState === s || this.closed) return; this.iceConnectionState = s; this.emit('iceconnectionstatechange'); }
    try() {
      if (this.closed || !this.localDescription || !this.remoteDescription) return;
      const p = this.peer();
      if (!p || !p.localDescription || !p.remoteDescription) return;
      // DTLS: each side's certificate must be the one the other was told of.
      if (this.remoteFp !== p.cert.fp || p.remoteFp !== this.cert.fp) { this.state('failed'); p.state('failed'); return; }
      if (!net.direct || net.blocked || net.dead.has(pairOf(this.ufrag, p.ufrag))) { if (!net.dead.has(pairOf(this.ufrag, p.ufrag))) { this.state('checking'); p.state('checking'); } return; }
      setTimeout(() => {
        if (this.closed || p.closed || !net.direct || net.blocked || net.dead.has(pairOf(this.ufrag, p.ufrag))) return;
        for (const x of [this, p]) {
          x.state('connected');
          if (!x.tracked) { x.tracked = true; x.emit('track', { streams: [{ id: `remote-${x === this ? p.ufrag : this.ufrag}` }] }); }
        }
      }, connectMs);
    }
    close() { this.closed = true; this.iceConnectionState = 'closed'; net.pcs.delete(this); }
  }
  net.RTC = PC;
  net.media = async () => new Stream();
  net.cut = () => { for (const p of net.pcs) p.state('disconnected'); };
  net.fail = () => { for (const p of net.pcs) p.state('failed'); };
  net.heal = () => { net.blocked = false; for (const p of net.pcs) p.try(); };
  net.roam = ({ noticeMs = null } = {}) => {
    net.gen++;
    const hit = [...net.pcs].filter((p) => ['connected', 'completed'].includes(p.iceConnectionState) && p.peer());
    for (const p of hit) net.dead.add(pairOf(p.ufrag, p.remoteUfrag));
    if (noticeMs !== null) setTimeout(() => { for (const p of hit) if (net.dead.has(pairOf(p.ufrag, p.remoteUfrag))) p.state('disconnected'); }, noticeMs);
    return hit.length;
  };
  net.flowing = (p) => ['connected', 'completed'].includes(p.iceConnectionState) && !net.dead.has(pairOf(p.ufrag, p.remoteUfrag));
  return net;
}

// Video (test-call-video.mjs, test-web.mjs's video call): withVideo(net) gives net.RTC transceivers, as call.mjs's second
// connection uses them (addTransceiver, getTransceivers, a sender's replaceTrack and parameters), an SDP with one video
// stream on a connection that has one, the remote video track at connection with no stream (a bare transceiver's, as
// browsers give it; globalThis.MediaStream made where node has none), getStats of kind video (net.vloss, else
// net.loss); net.camera(facing) a stream with one video track; net.transceivers counts addTransceiver calls. A connection
// with no transceiver is fakeNet's, byte for byte.
export function withVideo(net) {
  const Base = net.RTC;
  net.transceivers = 0; net.cameras = [];
  class VTrack { constructor(kind, facing) { this.kind = kind; this.facing = facing; this.enabled = true; this.stopped = false; this.id = `t${++seq}`; } stop() { this.stopped = true; } }
  const tr = (kind, direction) => ({ kind, direction, mid: '0', codecs: null, setCodecPreferences(c) { this.codecs = c; },
    sender: { track: null, p: { encodings: [{}] }, replaced: 0, async replaceTrack(t) { this.track = t; this.replaced++; }, getParameters() { return JSON.parse(JSON.stringify(this.p)); }, async setParameters(p) { this.p = JSON.parse(JSON.stringify(p)); } },
    receiver: { track: new VTrack(kind) } });
  class VPC extends Base {
    constructor(cfg) { super(cfg); this.transceivers = []; }
    addTransceiver(kind, init = {}) { net.transceivers++; const t = tr(kind, init.direction ?? 'sendrecv'); this.transceivers.push(t); return t; }
    getTransceivers() { return this.transceivers; }
    sdp(type) {
      const s = super.sdp(type);
      if (!this.transceivers.length) return s;
      return s.replace('m=audio 9 UDP/TLS/RTP/SAVPF 111', 'm=video 9 UDP/TLS/RTP/SAVPF 96').replace('a=rtpmap:111 opus/48000/2', 'a=rtpmap:96 VP8/90000')
        .replace('a=fmtp:111 minptime=10;useinbandfec=1\r\n', '').replace('a=sendrecv', `a=${this.transceivers[0].direction}`);
    }
    async setRemoteDescription(d) { if (/^m=video/m.test(d.sdp) && !this.transceivers.length) this.transceivers.push(tr('video', 'recvonly')); return super.setRemoteDescription(d); }
    emit(t, ev = {}) {
      // As a browser does for a bare transceiver (its sender named no stream: "a=msid:-"): the track, no stream.
      if (t === 'track' && this.transceivers.length) ev = { track: this.transceivers[0].receiver.track, streams: [] };
      return super.emit(t, ev);
    }
    async getStats() {
      const r = await super.getStats();
      if (!this.transceivers.length) return r;
      return new Map([...r].map(([k, x]) => [k, x.kind === 'audio' ? { ...x, kind: 'video', ...(x.type === 'remote-inbound-rtp' && { fractionLost: net.vloss ?? net.loss }) } : x]));
    }
  }
  net.RTC = VPC;
  // The browser's MediaStream where the run has none (node): a stream of the tracks given.
  if (typeof globalThis.MediaStream !== 'function') globalThis.MediaStream = class { constructor(ts = []) { this.id = `s${++seq}`; this.tracks = [...ts]; } getVideoTracks() { return this.tracks.filter((x) => x.kind === 'video'); } getAudioTracks() { return this.tracks.filter((x) => x.kind === 'audio'); } getTracks() { return [...this.tracks]; } };
  net.camera = async (facing = 'user') => { const t = new VTrack('video', facing); net.cameras.push(t); return { id: `c${++seq}`, getVideoTracks: () => [t], getTracks: () => [t], getAudioTracks: () => [] }; };
  return net;
}
