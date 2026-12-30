// SPDX-License-Identifier: AGPL-3.0-only
// Transfers in the phone app (apps/agent/TRANSFER.md "The phone app"; transfer-engine.mjs, transfer-web.mjs, rtc-web.mjs,
// photo.mjs): the accept rule's table and who counts as known; a group's fan-out (paired, through the
// creator, offline, direct asked first) over a fake carrier; the preview's checks; the page's data
// channel over a fake RTCDataChannel (the 1 MiB low mark, binary frames only); then, with the relay
// checkout beside apps/contact/ and sigelo-transfer installed, a page engine (webIo over a fake shell:
// the bytes in the shell, the bitmap saved after every chunk) against a Node agent on a loopback relay,
// both ways, a drop midway resumed, and a Downloads write that fails said in the record.
//   node apps/contact/test-transfer-web.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import { CHUNK, LOW, acceptRule, checkMessage, chunkLength, chunksOf, noPath } from './transfer.mjs';
import * as E from './transfer-engine.mjs';
import { Worker as NodeWorker } from 'node:worker_threads';
import { cleanInWorker, webIo, webTransfers } from './transfer-web.mjs';
import * as MD from './metadata.mjs';
import { channelOf, iceServers, noMdns, peer as webPeer } from './rtc-web.mjs';
import * as W from './rtc-web.mjs';
import { PHOTO_LABEL, PHOTO_MAX, checkPhoto, imageType } from './photo.mjs';

let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};
const HERE = dirname(fileURLToPath(import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const seeded = (seed, n) => {
  const out = Buffer.alloc(n);
  for (let i = 0, off = 0; off < n; i++, off += 32) createHash('sha256').update(`${seed}\n${i}`).digest().copy(out, off, 0, Math.min(32, n - off));
  return new Uint8Array(out.buffer, out.byteOffset, n);
};

/** The platform's files (sync, in memory) and a fake shell's big-file bridge, the bytes in memory as the shell keeps them on disk. */
export function fakeShell({ landFails = null, keepFails = null } = {}) {
  const m = new Map();
  const files = { read: (n) => m.get(n) ?? null, write: (n, b) => { m.set(n, Uint8Array.from(b)); }, remove: (n) => { m.delete(n); }, names: () => [...m.keys()] };
  const docs = new Map(), parts = new Map(), landed = [], kept = [], ops = [];
  let docN = 0;
  const big = {
    ops, docs, parts, landed, kept, free: async () => 1e12,
    add(name, bytes, mtime = 1000) { const doc = `d${++docN}`; docs.set(doc, { name, bytes, mtime }); return { doc, name, size: bytes.length, mtime }; },
    pick: async () => null,
    async hash(doc) {
      const d = docs.get(doc); if (!d) throw Object.assign(new Error('no such doc'), { check: 'file' });
      const n = chunksOf(d.bytes.length), hashes = new Uint8Array(n * 32);
      for (let i = 0; i < n; i++) hashes.set(createHash('sha256').update(d.bytes.subarray(i * CHUNK, i * CHUNK + chunkLength(d.bytes.length, i))).digest(), i * 32);
      return { name: d.name, size: d.bytes.length, mtime: d.mtime, sha256: sha(d.bytes), hashes };
    },
    async stat(doc) { const d = docs.get(doc); if (!d) throw Object.assign(new Error('gone'), { check: 'file_changed' }); return { size: d.bytes.length, mtime: d.mtime }; },
    async read(doc, offset, length, want) {
      ops.push('read');
      const d = docs.get(doc);
      if (!d || d.bytes.length !== want.size || d.mtime !== want.mtime) throw Object.assign(new Error('file_changed: moved'), { check: 'file_changed' });
      return d.bytes.slice(offset, offset + length);
    },
    async write(part, offset, b) {
      ops.push('write');
      const p = parts.get(part) ?? new Uint8Array(0);
      const need = offset + b.length, q = p.length >= need ? p : (() => { const x = new Uint8Array(need); x.set(p); return x; })();
      q.set(b, offset); parts.set(part, q);
    },
    async flush() { ops.push('flush'); },
    async sha256(part) { return sha(parts.get(part) ?? new Uint8Array(0)); },
    async drop(part) { parts.delete(part); },
    // A partial kept as a file of the app's (BigFiles.keep: files/photos), a doc: where a file received lands.
    async keep(part, name) {
      if (keepFails) throw Object.assign(new Error(keepFails), { check: 'voice' });
      const bytes = parts.get(part); if (!bytes) throw Object.assign(new Error('nothing written for this part'), { check: 'voice' });
      parts.delete(part); kept.push({ name, bytes });
      return big.add(name, bytes);
    },
    // Downloads (MediaStore): the operator's Save to Downloads only; a file received never comes here.
    async land(part, name) {
      if (landFails) throw Object.assign(new Error(landFails), { check: 'land' });
      const bytes = parts.get(part); parts.delete(part);
      landed.push({ name, bytes });
      return { uri: `content://media/external/downloads/${landed.length}`, name };
    },
  };
  return { files, big };
}

// ================================================================ the accept rule
{
  const t = (o) => acceptRule({ size: 3e6, trust: 'own', ...o });
  ok(t({}) === 'auto' && t({ trust: 'compared' }) === 'auto', 'own and compared, 3 MB under 25 MB: auto');
  ok(t({ trust: 'other' }) === 'ask', 'words not compared, a public joiner, quiet (other): always asked');
  ok(t({ size: 25e6 }) === 'auto' && t({ size: 25e6 + 1 }) === 'ask', '25 MB exactly lands; one byte more asks (MB = 10^6)');
  ok(t({ limitMb: 0 }) === 'ask' && t({ limitMb: 2 }) === 'ask' && t({ limitMb: 4 }) === 'auto', 'the contact\'s own size wins: 0 always asks');
  ok(t({ defaultMb: 0 }) === 'ask' && t({ defaultMb: 1, limitMb: 5 }) === 'auto', 'the default 0: always ask, unless the contact has its own');
  ok(t({ direct: null }) === 'auto' && t({ direct: false }) === 'auto', 'the direct switch is not the rule\'s: off or not asked, still auto (the lane falls to Tor or the relay)');
  const c = (x) => ({ did: 'did:sigelo:zA', tier: 'friend', ...x });
  ok(E.trustOf(c({ tier: 'own' })) === 'own' && E.trustOf(c({ ours: true })) === 'own', 'trustOf: own tier and ours are own');
  ok(E.trustOf(c({}), () => true) === 'compared' && E.trustOf(c({}), () => false) === 'other', 'trustOf: a friend is known once the words were compared');
  ok(E.trustOf(c({ via: { public: 'x' } }), () => true) === 'other' && E.trustOf(c({ tier: 'quiet' }), () => true) === 'other', 'trustOf: a public-code joiner and quiet are always other');
}

// ================================================================ the free space before the bridge answered (T-12)
{
  const sh = fakeShell();
  let answer;
  sh.big.free = () => new Promise((r) => { answer = r; });
  const io = webIo({ files: sh.files, big: sh.big, worker: null });
  ok(io.free() === null, 'webIo: the free space unknown until the bridge answers (null), never Infinity');
  E.state(io, 1_800_000_000, (s) => { s.in['a'.repeat(32)] = { id: 'a'.repeat(32), from: 'did:sigelo:x', contact: 'x', name: 'big.bin', size: 5e9, chunks: chunksOf(5e9), sha256: 'b'.repeat(64), list: 'c'.repeat(64), exp: 1_800_003_600, state: 'asked', attempt: 0, at: 1_800_000_000, got: 0 }; });
  const carrier = { clock: () => 1_800_000_000, contacts: () => ({ contacts: [{ did: 'did:sigelo:x', name: 'x', tier: 'own' }] }) };
  ok(checkOf(() => E.accept({ carrier, io, id: 'a'.repeat(32) })) === 'disk_unknown', 'accept before the answer: disk_unknown (nothing taken on trust)');
  answer(1e12);
  await new Promise((r) => setTimeout(r, 10));
  ok(io.free() === 1e12, 'once answered: the bridge\'s number');
}

// ================================================================ the preview
{
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]), b64 = (b) => Buffer.from(b).toString('base64');
  const p = { type: 'image/jpeg', data: b64(jpeg), w: 640, h: 480, sha256: 'ab'.repeat(32), size: 3_200_000, name: 'IMG_1.jpg' };
  ok(PHOTO_LABEL === 'sigelo-photo/0' && PHOTO_MAX === 65536, 'label sigelo-photo/0, 64 KB at most');
  ok(checkOf(() => checkPhoto(p)) === 'accepted' && imageType(jpeg) === 'image/jpeg', 'a JPEG preview: accepted');
  ok(checkOf(() => checkPhoto({ ...p, type: 'image/webp' })) === 'photo', 'the type must be the bytes\' (JPEG called WebP): photo');
  ok(checkOf(() => checkPhoto({ ...p, data: b64(new Uint8Array(PHOTO_MAX + 1).fill(0xff)) })) === 'photo', 'more than 64 KB: photo');
  ok(checkOf(() => checkPhoto({ ...p, w: 0 })) === 'photo' && checkOf(() => checkPhoto({ ...p, extra: 1 })) === 'photo' && checkOf(() => checkPhoto({ ...p, sha256: 'x' })) === 'photo', 'w, unknown keys, sha256: photo');
  ok(checkOf(() => checkPhoto({ ...p, type: 'image/png', data: b64(new Uint8Array([0x89, 0x50, 0x4e, 0x47])) })) === 'photo', 'PNG (or any other type): photo');
  ok(checkPhoto({ ...p, name: 'IMG_\u202egpj.exe\u200f\n' }).name === 'IMG_gpj.exe' && checkPhoto({ ...p, name: '\u2066\u2069' }).name === 'photo',
    'a received name cleaned as a caption is (direction marks, controls, newlines out; none left: "photo"), never shown reversed in the viewer\'s title');
}

// ================================================================ the page's data channel (fake RTCDataChannel)
{
  const on = {}, sent = [];
  const dc = { readyState: 'open', bufferedAmount: 0, addEventListener: (e, f) => { (on[e] ??= []).push(f); }, send: (f) => sent.push(f), close() { this.readyState = 'closed'; for (const f of on.close ?? []) f(); } };
  const pcOn = {}, pc = { connectionState: 'connected', addEventListener: (e, f) => { (pcOn[e] ??= []).push(f); } };
  const ch = channelOf(dc, pc), got = [], low = [], closed = [];
  ch.on('frame', (f) => got.push(f)); ch.on('low', () => low.push(1)); ch.on('close', () => closed.push(1));
  ok(dc.binaryType === 'arraybuffer' && dc.bufferedAmountLowThreshold === LOW && LOW === CHUNK, 'binary frames as ArrayBuffer; the low mark at 1 MiB');
  on.message[0]({ data: new Uint8Array([1, 2, 3]).buffer }); on.message[0]({ data: 'text' });
  ok(got.length === 1 && got[0] instanceof Uint8Array && got[0][2] === 3, 'a binary message is a frame; text is dropped');
  on.bufferedamountlow[0](); ch.send(new Uint8Array([9]));
  ok(low.length === 1 && sent.length === 1, 'bufferedamountlow → low; send goes to the channel');
  pc.connectionState = 'failed'; pcOn.connectionstatechange[0]();
  ok(closed.length === 1 && checkOf(() => ch.send(new Uint8Array(1))) !== 'accepted', 'the connection failed: closed once, send throws');
  const sdp = 'v=0\r\na=candidate:1 1 udp 1 1f2e3d4c-aaaa.local 5000 typ host\r\na=candidate:2 1 udp 1 203.0.113.5 5000 typ srflx\r\n';
  ok(!noMdns(sdp).includes('.local') && noMdns(sdp).includes('203.0.113.5'), 'a .local candidate is dropped, the public one kept');
}

// ================================================================ metadata on send (metadata.mjs) through the shell's bridge
{
  const sh = fakeShell(), io = webIo({ files: sh.files, big: sh.big }), X = webTransfers(io);
  // A JPEG whose Exif holds a GPS IFD (latitude ref N), then a scan and its end.
  const tiff = Uint8Array.of(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 1, 0, 1, 0, 2, 0, 0, 0, 2, 0x4e, 0, 0, 0, 0, 0, 0, 0);
  const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 52, ...Buffer.from('Exif\0\0', 'latin1'), ...tiff, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9]);
  const d = sh.big.add('IMG_1.jpg', jpg), i = await X.inspectMeta({ doc: d.doc, name: d.name });
  ok(i.kind === 'jpeg' && i.state === 'found' && i.found.join() === 'location' && sh.big.ops.every((x) => x === 'read'), 'inspect: a picked JPEG\'s location found, nothing written', JSON.stringify(i));
  const f = await X.prepare({ doc: d.doc, name: d.name });
  const c = sh.big.docs.get(f.file);
  ok(f.file !== d.doc && f.replaced === d.doc && f.name === 'IMG_1.jpg' && f.size === jpg.length - 52 - 2 && f.whole === sha(c.bytes) && f.meta?.found.join() === 'location', 'send: the default removes it into a new doc of the app\'s own, kept under the file\'s name; the original is named to let go', JSON.stringify(f.meta));
  ok(sh.big.docs.get(d.doc).bytes === jpg, 'the picked file itself is never written to');
  const k = await X.prepare({ doc: d.doc, keepMetadata: true });
  ok(k.file === d.doc && k.replaced === undefined && k.whole === sha(jpg), 'keep_metadata: the doc itself, the same bytes');
  X.settings({ patch: { keep_metadata: true } });
  ok((await X.prepare({ doc: d.doc })).file === d.doc && X.settings({}).keep_metadata === true, 'the setting on: files go as they are');
  X.settings({ patch: { keep_metadata: false } });
  const plain = sh.big.add('notes.bin', seeded('x', 100)), pf = await X.prepare({ doc: plain.doc, name: 'notes.bin' });
  ok(pf.file === plain.doc && pf.meta?.state === 'unknown', 'a kind not known here: the doc itself (unknown: "cannot check")');
}

// ================================================================ metadata removed off the page's thread (meta-worker.mjs)
// A Worker running meta-worker.mjs: a Node thread speaking the page's Worker interface (postMessage with a transfer list,
// onmessage, onerror, terminate), as a WebView's module worker does.
const META_URL = pathToFileURL(join(HERE, 'meta-worker.mjs')).href;
class MetaWorker {
  constructor() {
    MetaWorker.made = (MetaWorker.made ?? 0) + 1;
    this.w = new NodeWorker(new URL(`data:text/javascript,${encodeURIComponent(`import { parentPort } from 'node:worker_threads'; const { serve } = await import(${JSON.stringify(META_URL)}); const answer = serve((m, tr) => parentPort.postMessage(m, tr ?? [])); parentPort.on('message', (d) => void answer(d)); parentPort.postMessage({ ready: true });`)}`));
    this.w.on('message', (data) => this.onmessage?.({ data }));
    this.w.on('error', (e) => this.onerror?.(e));
  }
  postMessage(data, tr) { this.w.postMessage(data, tr ?? []); }
  terminate() { void this.w.terminate(); }
}
{
  // A large photo: an Exif with a location, then picture data with no marker in it for the cleaner to scan (48 MB, the
  // work of a long video's walk), then its end.
  const tiff = Uint8Array.of(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 1, 0, 1, 0, 2, 0, 0, 0, 2, 0x4e, 0, 0, 0, 0, 0, 0, 0);
  const head = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 52, ...Buffer.from('Exif\0\0', 'latin1'), ...tiff, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]);
  const N = 48 * 2 ** 20, big = new Uint8Array(head.length + N + 2);
  big.set(head); const body = seeded('scan', N); for (let i = 0; i < N; i++) if (body[i] === 0xff) body[i] = 0xfe;
  big.set(body, head.length); big.set([0xff, 0xd9], head.length + N);
  // The event loop's longest stall while fn runs (a 2 ms tick), and whether a poll (a timer turn) was answered before it ended.
  const stalls = async (fn) => {
    let last = performance.now(), worst = 0, ticks = 0, ended = false, polled = null;
    const iv = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; ticks++; }, 2);
    const poll = new Promise((r) => setTimeout(() => r(!ended), 5)).then((x) => { polled = x; });
    const t0 = performance.now(), x = await fn(); ended = true;
    const ms = performance.now() - t0;
    clearInterval(iv); worst = Math.max(worst, performance.now() - last); await poll;
    return { x, worst, ticks, ms, polled };
  };
  // The walk on this thread with nothing given back (as before): the measure of what a page would stall.
  const inline = await stalls(() => MD.clean(MD.bytesReader(big), async () => {}, { name: 'IMG_9.jpg' }));
  const sh = fakeShell(), io = webIo({ files: sh.files, big: sh.big, worker: () => new MetaWorker() }), X = webTransfers(io);
  // The shell writes to a file; this fake's partial grows by doubling (a copy per piece would be the fake's own stall).
  const caps = new Map(), drop0 = sh.big.drop;
  sh.big.write = async (part, offset, b) => {
    let c = caps.get(part);
    const need = offset + b.length;
    if (!c || c.buf.length < need) { const nb = new Uint8Array(Math.max(need, (c?.buf.length ?? 0) * 2, 64 << 20)); if (c) nb.set(c.buf.subarray(0, c.len)); c = { buf: nb, len: c?.len ?? 0 }; caps.set(part, c); }
    c.buf.set(b, offset); c.len = Math.max(c.len, need); sh.big.parts.set(part, c.buf.subarray(0, c.len));
  };
  sh.big.drop = async (part) => { caps.delete(part); return drop0(part); };
  const d = sh.big.add('IMG_9.jpg', big);
  const made0 = MetaWorker.made ?? 0;
  const w = await stalls(() => X.cleanDoc({ doc: d.doc, name: d.name }));
  const c = w.x.doc && sh.big.docs.get(w.x.doc.doc);
  ok(w.x.meta.state === 'found' && w.x.meta.found.join() === 'location' && c && c.bytes.length === big.length - 54 && c.name === 'IMG_9.jpg' && sha(c.bytes.subarray(c.bytes.length - 2 - N, c.bytes.length - 2)) === sha(body)
    && (MetaWorker.made ?? 0) === made0 + 1, 'cleanDoc in a Worker: the location removed into a new doc under the file\'s name, the picture data byte for byte', JSON.stringify(w.x.meta));
  ok(w.polled === true && w.ticks > 3 && w.worst < inline.worst / 2, `the page's thread free while a 48 MB photo is cleaned in the Worker: a poll answered before it ended, longest stall ${w.worst.toFixed(0)} ms (the walk on the page's thread: ${inline.worst.toFixed(0)} ms in one piece), ${w.ticks} ticks over ${w.ms.toFixed(0)} ms`);
  console.log(`  metadata: a 48 MB JPEG walked on the page's thread stalls it ${inline.worst.toFixed(0)} ms in one piece; in the Worker the longest stall is ${w.worst.toFixed(0)} ms (${w.ms.toFixed(0)} ms in all)`);
  // No Worker here (an older WebView): the walk on the page's thread, a turn of the event loop given back between ranges.
  const io2 = webIo({ files: sh.files, big: sh.big, worker: () => null }), X2 = webTransfers(io2);
  const f = await stalls(() => X2.cleanDoc({ doc: d.doc, name: d.name }));
  ok(f.x.meta.state === 'found' && sh.big.docs.get(f.x.doc.doc)?.bytes.length === big.length - 54 && f.polled === true && f.worst < inline.worst / 2,
    `no Worker: the same cleaned copy, a turn given back between ranges (a poll answered; longest stall ${f.worst.toFixed(0)} ms)`);
  // A worker that never says it is ready (a module worker refused): the page walks it itself after readyMs.
  const mute = { postMessage() {}, terminate() { mute.ended = true; } };
  const quiet = await cleanInWorker(() => mute, MD.bytesReader(big.subarray(0, 4096)), async () => {}, 'x.jpg', { readyMs: 30 });
  ok(quiet === null && mute.ended === true, 'a worker silent past readyMs: ended, null (the page walks the file itself)');
  // A worker that dies part way: what it wrote let go, the file walked here from its start, the same bytes.
  class Dying extends MetaWorker { constructor() { super(); this.n = 0; const on = (data) => { if (Array.isArray(data.write) && ++this.n === 2) { this.terminate(); setTimeout(() => this.onerror?.({ message: 'gone' }), 0); return; } this.onmessage?.({ data }); }; this.w.removeAllListeners('message'); this.w.on('message', on); } }
  const io3 = webIo({ files: sh.files, big: sh.big, worker: () => new Dying() }), small = sh.big.add('IMG_2.jpg', big.subarray(0, head.length + 3 * 2 ** 20).slice());
  const sm = sh.big.docs.get(small.doc).bytes; sm.set([0xff, 0xd9], sm.length - 2);
  const parts0 = sh.big.parts.size, y = await webTransfers(io3).cleanDoc({ doc: small.doc, name: small.name });
  ok(y.meta.state === 'found' && sh.big.docs.get(y.doc.doc)?.bytes.length === sm.length - 54 && sh.big.parts.size === parts0, 'a worker that dies part way: its pieces let go, the file cleaned here instead, nothing left behind');
  // A file that changed meanwhile: said (file_changed), nothing kept.
  const ch = sh.big.add('IMG_3.jpg', big.subarray(0, head.length + 2 * 2 ** 20).slice()), cb = sh.big.docs.get(ch.doc).bytes; cb.set([0xff, 0xd9], cb.length - 2);
  const rd = sh.big.read; let reads = 0;
  sh.big.read = async (...a) => { if (++reads === 2) sh.big.docs.get(ch.doc).mtime = 2000; return rd(...a); };
  const why = await failure(() => X.cleanDoc({ doc: ch.doc, name: ch.name }));
  sh.big.read = rd;
  ok(why === 'file_changed' && sh.big.parts.size === parts0, 'the file changed while it was cleaned: file_changed, the partial let go', why);
}

// ================================================================ a group's fan-out over a fake carrier
{
  const sh = fakeShell(), io = webIo({ files: sh.files, big: sh.big }), X = webTransfers(io);
  const contacts = [{ did: 'did:sigelo:zBob', name: 'bob', tier: 'own', xfer_peer: true }, { did: 'did:sigelo:zDan', name: 'dan', tier: 'friend' }, { did: 'did:sigelo:zEve', name: 'eve', tier: 'own' }];
  const out = [];
  const carrier = { clock: () => 1_800_000_000, contacts: () => ({ contacts }), async send(to, content, o) { out.push({ to, content, label: o.label }); return { status: to === 'did:sigelo:zEve' ? 'queued' : 'sent' }; } };
  // keepMetadata: the bytes as they are (the reads counted below are the transfer's own; cleaning is checked further down).
  const f = await X.prepare({ doc: sh.big.add('IMG.jpg', seeded('photo', 3 * CHUNK + 7)).doc, keepMetadata: true });
  const members = [{ did: 'did:sigelo:zBob', name: 'bob', contact: true }, { did: 'did:sigelo:zDan', name: 'dan', contact: true }, { did: 'did:sigelo:zCarol', name: 'carol', contact: false }, { did: 'did:sigelo:zEve', name: 'eve', contact: true }];
  ok(await failure(() => X.fanOut({ carrier, members, f, group: 'cd'.repeat(16) })) === 'direct_ask' && out.length === 0, 'dan\'s direct switch not set: direct_ask before anything is sent');
  const r = await X.fanOut({ carrier, members, f, direct: true, group: 'cd'.repeat(16) });
  ok(r.sent.map((x) => x.name).join() === 'bob,dan,eve' && r.unpaired.map((x) => x.name).join() === 'carol' && r.failed.length === 0, 'one transfer per paired member; carol (through the creator) unpaired', JSON.stringify(r));
  const ms = out.filter((x) => x.content.typ === 'manifest');
  ok(ms.length === 3 && new Set(ms.map((x) => x.content.id)).size === 3 && ms.every((x) => x.content.sha256 === f.whole && x.label === 'sigelo-transfer/0'), 'three manifests: own ids, one sha256');
  const kb = ms.find((x) => x.to === 'did:sigelo:zBob').content.key;
  ok(/^[0-9a-f]{64}$/.test(kb) && ms.filter((x) => x.to !== 'did:sigelo:zBob').every((x) => !('key' in x.content)), 'sigelo-transfer/1 to bob alone (his receipts said xfer: 1): a key in his manifest; dan and eve /0, no key');
  const L = X.list({ carrier });
  ok(L.out.find((x) => x.to === 'did:sigelo:zBob').sealed === true && L.out.filter((x) => x.to !== 'did:sigelo:zBob').every((x) => x.sealed === undefined) && !JSON.stringify(L).includes(kb), 'listed: bob\'s sealed, the key itself never');
  ok(L.out.length === 3 && L.out.every((x) => x.state === 'offered' && x.group === 'cd'.repeat(16)), 'eve offline (queued): her manifest waits at the relay; every record offered, named by the group');
  ok(!sh.files.names().some((n) => n.endsWith('.part')) && sh.big.ops.length === 0, 'nothing read nor written yet: the bytes go when each member offers');
  ok(X.settings({ patch: { keep_location: true } }).keep_location === true && X.settings({}).auto_mb === 25, 'settings: keep_location kept, auto_mb 25 by default');
  ok(X.setAuto({ carrier, contact: 'bob', mb: 0 }).auto_mb === 0 && X.list({ carrier }).auto['did:sigelo:zBob'] === 0, 'setAuto: per contact, in the list');
  // A file sent in a topic (design/topics.md): its manifest names the topic to an app that knows topics (topic_peer) alone;
  // an older one gets none (it refuses an unknown member), nor does a group's fan-out.
  contacts[0].topic_peer = true;
  out.length = 0;
  const t1 = await X.sendTo({ carrier, to: 'did:sigelo:zBob', f, direct: true, topic: 'k7f3q2' }), t2 = await X.sendTo({ carrier, to: 'did:sigelo:zDan', f, direct: true, topic: 'k7f3q2' });
  const tm = (to) => out.find((x) => x.to === to && x.content.typ === 'manifest').content;
  ok(tm('did:sigelo:zBob').topic === 'k7f3q2' && !('topic' in tm('did:sigelo:zDan')) && t1.topic === 'k7f3q2' && t2.topic === undefined && checkOf(() => checkMessage(tm('did:sigelo:zBob'))) === 'accepted'
    && checkOf(() => checkMessage({ ...tm('did:sigelo:zBob'), topic: 'NOPE' })) === 'transfer_message', 'a file in a topic: topic in the manifest to an app that knows topics, none to an older one; a bad id refused');
}

// ================================================================ TURN: the relay's credential at each attempt
const TURN = { urls: ['turn:relay.test:3478?transport=udp', 'turn:relay.test:3478?transport=tcp'], username: '1764200000:abcdefghijklmnop', credential: 'Y3JlZGVudGlhbA==', exp: 1764200000 };
{
  ok(JSON.stringify(iceServers(['relay.test:3478'])) === '[{"urls":["stun:relay.test:3478"]}]' && JSON.stringify(iceServers([], null)) === '[]', 'the page\'s ICE servers without TURN: STUN alone, as before');
  ok(JSON.stringify(iceServers(['relay.test:3478'], TURN)) === JSON.stringify([{ urls: ['stun:relay.test:3478'] }, { urls: TURN.urls, username: TURN.username, credential: TURN.credential }]), 'with TURN: the relay\'s turn: URIs, username, credential after STUN');
  let cfg = null;
  class R { constructor(c) { cfg = c; } addEventListener() {} close() {} }
  const p = await webPeer({ stun: ['relay.test:3478'], turn: TURN, RTC: R });
  ok(cfg.iceServers.length === 2 && cfg.iceServers[1].credential === TURN.credential && cfg.iceTransportPolicy === undefined, 'rtc-web peer(): the connection gets STUN and TURN; the policy stays "all" (a direct pair preferred)');
  p.close();
  const eng = (o, carrier) => new E.Engine({ carrier, io: {}, timer: false, ...o });
  const asked = [];
  const c1 = { turnServer: async () => { asked.push(1); return TURN; } };
  ok((await eng({}, c1).turnOf(W))?.username === TURN.username && asked.length === 1, 'the engine asks carrier.turnServer() at each attempt');
  ok(await eng({ turn: false }, c1).turnOf(W) === null && await eng({ env: { SIGELO_TURN: 'off' } }, c1).turnOf(W) === null && asked.length === 1, 'turn: false, or SIGELO_TURN=off: none, nothing asked');
  ok(await eng({}, { turnServer: async () => { throw new Error('down'); } }).turnOf(W) === null && await eng({}, {}).turnOf(W) === null && await eng({}, { turnServer: async () => null }).turnOf(W) === null,
    'a carrier that fails, has no turnServer, or whose relay gives none: null (STUN alone)');
  ok(await eng({}, c1).turnOf({ peer() {} }) === null && await eng({}, c1).turnOf({ TURN_OK: false }) === null && asked.length === 1,
    'a module that does not say TURN_OK true (werift without its handshake checks): no credential asked');
  ok((await eng({}, c1).turnOf(await import('../transfer/rtc.mjs')))?.username === TURN.username && asked.length === 2,
    'werift (apps/transfer/rtc.mjs) with its handshake checks in place: TURN_OK true, a credential asked');
  // "Always relay my media" (UI-API.md "Settings"): the policy, the page's peer under it, the engine's.
  ok(eng({}, {}).policyNow() === 'all' && eng({ policy: () => 'relay' }, {}).policyNow() === 'relay' && eng({ env: { SIGELO_ICE_POLICY: 'relay' } }, {}).policyNow() === 'relay'
    && eng({ policy: () => { throw new Error('x'); } }, {}).policyNow() === 'all', 'the engine\'s policy: the setting (policy()) or SIGELO_ICE_POLICY=relay; else all');
  {
    // A contact's route "relay" (the app's How files go): the direct lane only through TURN for that contact alone.
    let rec = JSON.stringify({ v: E.FILE_V, out: {}, in: {}, direct: { 'did:x:r': 'relay', 'did:x:d': true }, auto: {}, settings: {} });
    const io = { lock: (f) => f(), read: () => rec, write: (t) => { rec = t; } };
    const e = eng({ io }, {});
    ok(e.policyNow({ did: 'did:x:r', tier: 'friend' }) === 'relay' && e.policyNow({ did: 'did:x:d', tier: 'friend' }) === 'all' && e.policyNow() === 'all',
      'the engine\'s policy per contact: route relay → relay for that one; direct → all');
  }
  ok(await failure(() => webPeer({ stun: ['relay.test:3478'], turn: null, RTC: R, policy: 'relay' })) === 'relay_only', 'rtc-web peer(): relay only without TURN: refused relay_only, no connection made');
  cfg = null;
  class RS { constructor(c) { cfg = c; this.iceGatheringState = 'complete'; this.localDescription = null; } addEventListener() {} createDataChannel() { return { readyState: 'connecting', addEventListener() {} }; }
    async createOffer() { return { type: 'offer', sdp: '' }; } async setLocalDescription() { this.localDescription = { sdp: 'v=0\r\na=candidate:1 1 udp 1 192.0.2.7 5000 typ host\r\na=candidate:3 1 udp 1 198.51.100.4 49200 typ relay raddr 203.0.113.9 rport 6000\r\n' }; }
    async getStats() { return new Map([['t', { id: 't', type: 'transport', selectedCandidatePairId: 'p' }], ['p', { id: 'p', type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r' }], ['l', { id: 'l', candidateType: 'relay' }], ['r', { id: 'r', candidateType: 'srflx' }]]); } close() {} }
  const pr = await webPeer({ stun: ['relay.test:3478'], turn: TURN, RTC: RS, policy: 'relay' }), o = await pr.offer('sigelo-transfer/0 x 1');
  ok(cfg.iceTransportPolicy === 'relay' && cfg.iceServers.length === 1 && !/192\.0\.2\.7|203\.0\.113\.9/.test(o) && /typ relay raddr 0\.0\.0\.0 rport 0/.test(o),
    'rtc-web peer() relay only: iceTransportPolicy relay, TURN alone, the SDP with the relayed candidate only, raddr zeroed', o);
  ok(await pr.relayed() === true, 'rtc-web relayed(): the selected pair has a relayed candidate (call.mjs relayedOf, as the call screen)');
  pr.close();
  const W2 = await import('../transfer/rtc.mjs');
  ok(await failure(() => W2.peer({ turn: null, policy: 'relay' })) === 'relay_only', 'werift peer(): relay only without TURN: relay_only');
  const wr = await W2.peer({ turn: { ...TURN, urls: ['turn:127.0.0.1:9?transport=udp'] }, gatherMs: 300, policy: 'relay' }), wo = await wr.offer('sigelo-transfer/0 y 1');
  ok(typeof wo === 'string' && !/typ (host|srflx)/.test(wo) && wr.pc.config?.iceTransportPolicy === 'relay', 'werift relay only (a TURN that answers nothing): no host or srflx candidate in the offer', wo);
  ok(await wr.relayed() === null, 'werift relayed(): no pair selected yet: null');
  wr.close();
  ok(noPath('bob').startsWith('No direct path to bob from these two networks') && noPath('bob', true).startsWith('No path to bob from these two networks, not even through the relay host'),
    'no path: the old words without TURN; "not even through the relay host" with it');
}

// ================================================================ a page engine against a Node agent on a loopback relay
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(HERE, '..', 'transfer', 'node_modules', 'werift'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flows (the relay checkout or sigelo-transfer's node_modules missing)`);
  process.exit(0);
}
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');
const X = await import('./transfer-node.mjs');
const rtc = await import(pathToFileURL(join(HERE, '..', 'transfer', 'rtc.mjs')).href);
setTimeout(() => { console.log(`FAIL the run did not finish in 900 s (${count} checks so far)`); process.exit(1); }, 900_000).unref();
const HOST = 'relay.test', now = Date.parse('2026-11-13T12:00:00Z') / 1000;
const dir = mkdtempSync(join(tmpdir(), 'sigelo-transfer-web-'));
process.chdir(dir);   // the work folder (platform-node.mjs sendable): the files sent are made in it
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1,
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-transfer-web-test/0 ${l}`).digest());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 60000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await sleep(100); } return false; };
function carrierOf(label, onEvent) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) });
  const identity = join(dir, `${label}.local.json`);
  const bundle = { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] };
  return { did: k.did, identity, c: new Carrier({ identity: () => ({ secret: k.secret, bundle }), ...pathsFor(identity), relay: HOST, endpoints, clock: () => now, keep: true, backoff: [100, 400], retentionDays: 7, onEvent }) };
}
let P = null, N = null;
const pEvents = [], nEvents = [];
const phone = carrierOf('phone', (e) => { if (e.type === 'transfer') P?.e.kick(); });
const node = carrierOf('node', (e) => { if (e.type === 'transfer') N?.e.kick(); });
const sh = fakeShell(), pio = webIo({ files: sh.files, big: sh.big }), PX = webTransfers(pio, { rtc });
// The page's peers recorded: this loopback relay gives no TURN, so every attempt goes with STUN alone, as before TURN.
// A network change (roaming), simulated on the app's side: NET.roam() makes every channel open now silent both ways (its
// path went with the old network: nothing closes, nothing passes); NET.noPath: a new attempt finds no path (ice_timeout).
const NET = { dead: new WeakSet(), live: new Set(), noPath: false, roam() { for (const c of this.live) this.dead.add(c); } };
const silenced = (ch) => {
  const w = { send(f) { if (!NET.dead.has(w)) ch.send(f); }, buffered: () => ch.buffered(), close() { NET.live.delete(w); ch.close(); },
    on(e, fn) { if (e === 'frame') ch.on('frame', (u) => { if (!NET.dead.has(w)) fn(u); }); else ch.on(e, fn); }, get closed() { return ch.closed; } };
  NET.live.add(w);
  return w;
};
const peers = [], rtcSeen = { ...rtc, peer: async (o) => {
  peers.push(o);
  const p = await rtc.peer(o);
  return { ...p, async open(ms) { if (NET.noPath) { p.close(); throw Object.assign(new Error('ice_timeout: no direct path (the test\'s network)'), { check: 'ice_timeout' }); } return silenced(await p.open(ms)); } };
} };
{
  ok(rtc.TURN_OK === true && JSON.stringify(rtc.iceServers([], TURN)) === JSON.stringify(iceServers([], TURN)), 'sigelo-transfer (werift, handshake checks in place): TURN_OK true, the same ICE servers as the page');
  const w = await rtc.peer({ stun: [], turn: { ...TURN, urls: ['turn:127.0.0.1:9?transport=udp'] }, gatherMs: 200 });
  ok(w.pc && typeof (await w.offer('sigelo-transfer/0 t 1')) === 'string', 'werift takes a TURN server (one that answers nothing: host candidates still offered)');
  w.close();
}
// TURN over TLS on 443 (relay/turn.mjs, RELAY_TURN_TLS_HOST): the relay's list ends with a turns: URI. The carrier keeps it,
// the page and the call pass it as given; werift, which takes one URI only, puts it first when 3478 does not answer TCP.
{
  const TLS = { ...TURN, urls: [...TURN.urls, 'turns:turn.test:443?transport=tcp'] };
  const { turnOf } = await import('./carrier.mjs'), { iceServersOf } = await import('./call.mjs');
  const kept = turnOf({ v: 'sigelo-turn/0', urls: TLS.urls, username: TLS.username, credential: TLS.credential, exp: TLS.exp });
  ok(kept && kept.urls.join() === TLS.urls.join(), 'the carrier keeps the relay\'s turns:<host>:443?transport=tcp, after the two turn: URIs, as sent', JSON.stringify(kept));
  ok(JSON.stringify(iceServers([], TLS)[0].urls) === JSON.stringify(TLS.urls) && JSON.stringify(iceServersOf([], TLS)[0].urls) === JSON.stringify(TLS.urls) && JSON.stringify(rtc.iceServers([], TLS)[0].urls) === JSON.stringify(TLS.urls),
    'the page\'s transfer, the call and sigelo-transfer pass every URI on, turns: and ?transport=tcp kept (the browser and the WebView try them all)');
  const asked = [];
  const open = await rtc.turnFirst(TLS, async (h, p) => { asked.push(`${h}:${p}`); return true; });
  const shut = await rtc.turnFirst(TLS, async () => false);
  ok(open === TLS && asked.join() === 'relay.test:3478', 'werift (one URI): 3478 answers TCP → the order kept, UDP first (werift falls back to TCP on its own)');
  ok(shut.urls.join() === ['turns:turn.test:443?transport=tcp', ...TURN.urls].join() && shut.username === TURN.username && rtc.turnTls(shut)?.servername === 'turn.test' && rtc.turnTls(TLS) === undefined,
    'werift: 3478 does not answer (web ports only) → the turns: URI first, its host the TLS server name (SNI)', JSON.stringify(shut));
  let probed = 0;
  ok(await rtc.turnFirst(TURN, async () => { probed++; return false; }) === TURN && probed === 0 && await rtc.turnFirst(null) === null, 'werift: no turns: URI in the list → nothing probed, the list as given');
  const lsn = (await import('node:net')).createServer().listen(0, '127.0.0.1');
  await new Promise((r) => lsn.once('listening', r));
  const port = lsn.address().port, up = await rtc.tcpReach('127.0.0.1', port, 1000);
  await new Promise((r) => lsn.close(r));
  ok(up === true && await rtc.tcpReach('127.0.0.1', port, 1000) === false, 'tcpReach: a listening port → true, a closed one → false');
}
// The phone engine's clock for the pause, its retries and the silent-channel drop: the wall's plus SKEW.ms, which the roaming
// checks move forward (no check waits on the wall for those timers).
const SKEW = { ms: 0 };
P = { ...phone, X: PX, e: new E.Engine({ carrier: phone.c, io: pio, rtc: async () => rtcSeen, stun: [], maxServe: 2, retryMs: 300, onEvent: (e) => pEvents.push(e), clock: () => Date.now() + SKEW.ms }) };
N = { ...node, e: new X.Engine({ carrier: node.c, identity: node.identity, stun: [], tor: null, retryMs: 300, onEvent: (e) => nEvents.push(e) }) };
try {
  const inv = await P.c.invite({ name: 'node' });
  await N.c.accept(inv.code, { name: 'phone', wait: 0.3 });
  await P.c.inbox(); await N.c.inbox(); await P.c.inbox();
  P.c.setTier('node', 'own'); N.c.setTier('phone', 'own');
  await P.c.start(); await N.c.start();
  const pRec = (side, id) => PX.list({ carrier: P.c })[side].find((r) => r.id === id);
  const nRec = (side, id) => X.list({ carrier: N.c, identity: N.identity })[side].find((r) => r.id === id);

  // Phone → computer: a photo of 3 MB picked in the shell, read by range; under the computer's 25 MB: it lands unasked.
  const shot = seeded('shot', 3 * CHUNK + 123), d1 = sh.big.add('IMG_20261113.jpg', shot);
  const r1 = await PX.send({ carrier: P.c, to: 'node', doc: d1.doc, keepMetadata: true });
  ok(r1.state === 'offered' && r1.file === d1.doc && r1.sha256 === sha(shot), 'the phone offers a picked file by its doc, hashed in the shell');
  ok(await until(() => nRec('in', r1.id)?.state === 'done', 120000), 'phone → computer, own contact, 3 MB: landed by the rule', JSON.stringify(nRec('in', r1.id)));
  ok(sha(readFileSync(nRec('in', r1.id).saved)) === sha(shot) && nRec('in', r1.id).path_used === 'direct', 'whole, over the direct path (the page\'s engine, werift in this test)');
  ok(await until(() => pRec('out', r1.id)?.state === 'done'), 'the phone record: done');
  ok(nRec('in', r1.id).relayed === false && pRec('out', r1.id).relayed === false, 'both records: relayed false (the selected pair is direct: the transfers list says "direct")', JSON.stringify([nRec('in', r1.id).relayed, pRec('out', r1.id).relayed]));
  ok(sh.big.ops.filter((x) => x === 'read').length === 4, `read by range, one per chunk (${sh.big.ops.filter((x) => x === 'read').length})`);
  ok(nRec('in', r1.id).sealed === undefined && pRec('out', r1.id).sealed === undefined, '/1 ↔ /0: no receipt said xfer yet: /0, as with an older app');
  // Receipts both ways (xfer: 1): from now on sigelo-transfer/1; each side pins the other at its first /1 manifest.
  await P.c.seen('node', 0); await N.c.seen('phone', 0);
  const cOf = (c, name) => c.contacts().contacts.find((x) => x.name === name);
  ok(await until(async () => { await P.c.inbox(); await N.c.inbox(); return cOf(P.c, 'node').xfer_peer === true && cOf(N.c, 'phone').xfer_peer === true; }), 'the receipts said xfer: 1: each holds the other as xfer_peer');

  // Computer → phone: 6 MB; it lands in the app's private files through the shell (keep: a doc), never Downloads; the
  // bitmap saved after every chunk.
  sh.big.ops.length = 0;
  const film = seeded('film', 6 * CHUNK + 5);
  writeFileSync(join(dir, 'film.bin'), film);
  const r2 = await X.send({ carrier: N.c, identity: N.identity, to: 'phone', path: join(dir, 'film.bin') });
  ok(await until(() => pRec('in', r2.id)?.state === 'done', 120000), 'computer → phone: landed', JSON.stringify(pRec('in', r2.id)));
  ok(pRec('in', r2.id).sealed === true && nRec('out', r2.id).sealed === true, '/1 ↔ /1: computer → phone sealed (the page\'s WebCrypto opens it)');
  const doc2 = /^doc:(d\d+)$/.exec(pRec('in', r2.id).saved ?? '')?.[1];
  ok(sh.big.kept.length === 1 && sha(sh.big.kept[0].bytes) === sha(film) && doc2 && sha(sh.big.docs.get(doc2)?.bytes ?? new Uint8Array(0)) === sha(film) && sh.big.landed.length === 0 && !sh.big.parts.has(r2.id),
    `kept by the app whole (a doc of its own, saved as doc:…), nothing in Downloads, the partial gone (${pRec('in', r2.id).saved})`);
  ok(sh.big.ops.filter((x) => x === 'flush').length >= 7, `a flush after every chunk (${sh.big.ops.filter((x) => x === 'flush').length} for 7 chunks)`);
  ok(!sh.files.names().some((n) => n.includes(r2.id)), 'no bitmap nor list left in the page\'s files');
  const item = (await P.c.inbox()).messages.find((m) => m.type === 'file' && m.transfer === r2.id);
  ok(item?.path === pRec('in', r2.id).saved, 'one inbox item, its path the app\'s doc');

  // A drop midway into the phone: interrupted, resumed with only the rest.
  X.settings({ identity: N.identity });
  const mid = seeded('mid', 12 * CHUNK); writeFileSync(join(dir, 'mid.bin'), mid);
  const r3 = await X.send({ carrier: N.c, identity: N.identity, to: 'phone', path: join(dir, 'mid.bin') });
  ok(await until(() => (P.e.progress(r3.id)?.got ?? 0) >= 3 * CHUNK, 120000), 'the third transfer is under way');
  P.e.attempts.get(r3.id)?.channel?.close();
  ok(await until(() => pRec('in', r3.id)?.state === 'done', 120000), 'cut midway: resumed and done', JSON.stringify(pRec('in', r3.id)));
  ok(pRec('in', r3.id).attempt >= 2 && sha(sh.big.kept.at(-1).bytes) === sha(mid) && pRec('in', r3.id).sealed === true && sh.big.landed.length === 0, 'a new attempt (sealed under its own key); the file whole, kept in the app');
  // Roaming (a Wi-Fi joined, mobile data): the path dies mid-transfer without a word (NET.roam: nothing closes, nothing
  // passes). The page's network signal (P.e.network): the channel silent NET_STALL_MS after it (the engine's clock moved on)
  // is dropped at the next round and a fresh connection offered through the relay; only the chunks not yet checked and
  // flushed are asked again. Never failed. Each new attempt follows exactly one interruption (a re-offer that itself fails
  // under load is one more interruption, then one more attempt: never two attempts for one drop).
  {
    const writes = [], w0 = sh.big.write, states = [];
    sh.big.write = async (part, off, b) => { writes.push([part, off]); return w0(part, off, b); };
    const evs = (id, from) => pEvents.slice(from).filter((e) => e.id === id);
    const big = seeded('roam', 12 * CHUNK + 7); writeFileSync(join(dir, 'roam.bin'), big);
    const rr = await X.send({ carrier: N.c, identity: N.identity, to: 'phone', path: join(dir, 'roam.bin') });
    const watch = setInterval(() => { const x = pRec('in', rr.id); if (x && states.at(-1) !== `${x.state}:${x.reason ?? ''}`) states.push(`${x.state}:${x.reason ?? ''}`); }, 20);
    ok(await until(() => (P.e.progress(rr.id)?.got ?? 0) >= 3 * CHUNK, 120000), 'roaming: a 12 MB transfer into the phone under way');
    const a1 = pRec('in', rr.id).attempt, e0 = pEvents.length;
    NET.roam(); await P.e.network();
    const kept = P.e.attempts.get(rr.id)?.attempt === a1;   // not dropped before its silence was timed
    SKEW.ms += E.NET_STALL_MS; await P.e.kick();
    const first = evs(rr.id, e0).find((e) => e.what === 'interrupted');
    ok(kept && first?.reason === 'drop' && /^the network changed/.test(first.detail ?? ''), `roaming: kept until NET_STALL_MS after the signal, then dropped as silent (not the 30 s stall) (${JSON.stringify(first)})`);
    ok(await until(() => pRec('in', rr.id)?.state === 'done', 120000), 'roaming: resumed on a fresh connection and done', JSON.stringify(pRec('in', rr.id)));
    clearInterval(watch);
    const mine = writes.filter(([part]) => part === rr.id).map(([, off]) => off / CHUNK);
    const offers = evs(rr.id, e0).filter((e) => e.what === 'offered').length, drops = evs(rr.id, e0).filter((e) => e.what === 'interrupted').length;
    ok(offers >= 1 && pRec('in', rr.id).attempt === a1 + offers && offers === drops && sha(sh.big.kept.at(-1).bytes) === sha(big),
      `roaming: one new attempt per interruption (${a1} → ${pRec('in', rr.id).attempt}: ${offers} offers, ${drops} interruptions), the file whole`, JSON.stringify(evs(rr.id, e0).map((e) => [e.what, e.reason, e.detail, e.attempt])));
    ok(mine.length === 13 && new Set(mine).size === 13, `roaming: from the last chunk checked and flushed: each of the 13 chunks written once, none again (${mine.join()})`);
    ok(states.includes('interrupted:drop') && !states.some((x) => x.startsWith('failed')), `roaming: paused ("Paused · waiting for the network": interrupted, drop), never failed (${states.join(' → ')})`);
    // No path for a while (NET.noPath: each fresh connection finds none): paused, offered again after each backoff step
    // (the clock moved on RETRY_MAX_MS each time), never failed; past PAUSE_MS without a channel it stops (no_network), keeps
    // its partial, offers nothing more; resume goes on from it.
    writes.length = 0;
    const r9 = await X.send({ carrier: N.c, identity: N.identity, to: 'phone', path: join(dir, 'roam.bin') });
    ok(await until(() => (P.e.progress(r9.id)?.got ?? 0) >= 2 * CHUNK, 120000), 'no path: a second transfer under way');
    const b0 = pRec('in', r9.id).attempt;
    NET.noPath = true; NET.roam(); await P.e.network();
    SKEW.ms += E.NET_STALL_MS; await P.e.kick();
    let tried = 0;
    for (let i = 1; i <= 3; i++) {
      // Each re-offer: made, its path refused, paused again (the state, not the wall, says so).
      if (await until(() => pRec('in', r9.id)?.attempt === b0 + i && pRec('in', r9.id)?.state === 'interrupted' && !P.e.attempts.has(r9.id), 60000)) tried = i;
      SKEW.ms += E.RETRY_MAX_MS; await P.e.kick();
    }
    const failedNever = pRec('in', r9.id).state !== 'failed';
    await until(() => pRec('in', r9.id)?.state === 'interrupted' && !P.e.attempts.has(r9.id), 60000);
    SKEW.ms += E.PAUSE_MS; await P.e.kick();
    ok(tried === 3 && failedNever && pRec('in', r9.id)?.reason === 'no_network', `no path: offered again after each backoff step (${tried} times), never failed, then stopped past PAUSE_MS: no_network`, JSON.stringify(pRec('in', r9.id)));
    const st9 = pRec('in', r9.id), tries = st9.attempt;
    const kept9 = sh.big.parts.get(r9.id)?.length ?? 0;
    ok(st9.state === 'interrupted' && st9.detail === E.NO_NETWORK && st9.paused === undefined && kept9 >= 2 * CHUNK, `no path: interrupted (not failed), the partial kept (${kept9} bytes)`);
    SKEW.ms += E.RETRY_MAX_MS; await P.e.kick(); await P.e.kick();
    ok(pRec('in', r9.id).attempt === tries && pRec('in', r9.id).state === 'interrupted', 'no path: nothing offered once stopped');
    NET.noPath = false;
    const before = writes.filter(([part]) => part === r9.id).length;
    PX.resume({ carrier: P.c, id: r9.id }); P.e.kick();
    ok(await until(() => pRec('in', r9.id)?.state === 'done', 120000), 'resume after the stop: done', JSON.stringify(pRec('in', r9.id)));
    const w9 = writes.filter(([part]) => part === r9.id).map(([, off]) => off / CHUNK);
    ok(new Set(w9).size === 13 && w9.length === 13 && before >= 2 && sha(sh.big.kept.at(-1).bytes) === sha(big), `resume: from the kept partial, each chunk written once (${before} before the stop, ${w9.length - before} after)`);
    sh.big.write = w0;
  }
  ok(E.PAUSE_MS === 600_000 && E.NET_STALL_MS === 5000 && E.RETRY_MAX_MS === 60_000, 'the roaming bounds: paused at most 10 minutes without a path, a silent channel dropped 5 s after a network change, retries up to a minute apart');

  // The phone pinned the computer (its /1 manifests came): a manifest without key from it (a rolled-back app) is refused, said in one sentence.
  const { TRANSFER_SEND } = await import('./carrier.mjs');
  const { manifest: mf } = await import('./transfer.mjs');
  const old = mf({ name: 'old.bin', size: 10, sha256: 'ab'.repeat(32), hashes: new Uint8Array(32), now });
  await N.c.send('phone', old, { label: 'sigelo-transfer/0', internal: TRANSFER_SEND });
  ok(await until(() => pRec('in', old.id)?.reason === 'transfer_downgrade') && pRec('in', old.id).state === 'failed' && pRec('in', old.id).detail === E.DOWNGRADE, 'pinned: refused, transfer_downgrade, the page\'s sentence', JSON.stringify(pRec('in', old.id)));

  // The shell cannot keep it (a full disk): said in the record, the partial kept; resume tries again.
  const sh2 = sh.big.keep;
  sh.big.keep = async () => { throw Object.assign(new Error('no room left on the phone'), { check: 'voice' }); };
  const small = seeded('small', CHUNK + 1); writeFileSync(join(dir, 'small.bin'), small);
  const r4 = await X.send({ carrier: N.c, identity: N.identity, to: 'phone', path: join(dir, 'small.bin') });
  ok(await until(() => pRec('in', r4.id)?.reason === 'land', 120000), 'not kept: failed, reason land', JSON.stringify(pRec('in', r4.id)));
  ok(/could not be saved: no room/.test(pRec('in', r4.id).detail) && sh.big.parts.has(r4.id), 'the reason said; the partial kept');
  sh.big.keep = sh2;
  PX.resume({ carrier: P.c, id: r4.id }); P.e.kick();
  ok(await until(() => pRec('in', r4.id)?.state === 'done', 60000), 'resume: saved again without the network', JSON.stringify(pRec('in', r4.id)));
  ok(await until(() => nRec('out', r4.id)?.state === 'done', 60000), 'and the sender told done');
  ok(/^doc:d\d+$/.test(pRec('in', r4.id).saved ?? '') && sh.big.landed.length === 0, 'every file received kept privately by the app: nothing reached Downloads (only the operator\'s Save puts one there)');

  // A file sent in a topic (design/topics.md): once the phone peer's receipt said topics: 1, the manifest names it; the phone peer's
  // inbox item carries it, so its bubble lands in that topic (page.mjs files it by the item's topic).
  await P.c.seen('node', 0, { topics: true });
  ok(await until(async () => { await N.c.inbox(); return cOf(N.c, 'phone').topic_peer === true; }), 'the phone peer\'s receipt said topics: 1 (topic_peer on the computer)');
  const tb = seeded('topic', 1500); writeFileSync(join(dir, 'topic.bin'), tb);
  const ft = await X.prepare({ carrier: N.c, identity: N.identity, path: join(dir, 'topic.bin') });
  const r7 = await X.sendTo({ carrier: N.c, identity: N.identity, to: 'phone', f: ft, topic: 'k7f3q2' });
  ok(await until(() => pRec('in', r7.id)?.state === 'done', 60000) && pRec('in', r7.id).topic === 'k7f3q2', 'a file in a topic: the phone peer\'s record names it', JSON.stringify(pRec('in', r7.id)));
  const it7 = (await P.c.inbox()).messages.find((m) => m.type === 'file' && m.transfer === r7.id);
  ok(it7?.topic === 'k7f3q2', 'its inbox item carries the topic (the page files the bubble there)', JSON.stringify(it7));

  // The sender's file moved before the offer: file_changed.
  const d5 = sh.big.add('moved.jpg', seeded('m5', 2000));
  X.settings({ identity: N.identity, patch: { auto_mb: 0 } });
  const r5 = await PX.send({ carrier: P.c, to: 'node', doc: d5.doc });
  await until(() => nRec('in', r5.id)?.state === 'asked');
  sh.big.docs.get(d5.doc).mtime = 2000;
  X.accept({ carrier: N.c, identity: N.identity, id: r5.id }); N.e.kick();
  ok(await until(() => pRec('out', r5.id)?.reason === 'file_changed' && nRec('in', r5.id)?.reason === 'file_changed'), 'the picked file changed after the offer: file_changed both sides');

  // "Always relay my media" on the phone, and this relay offers no TURN: its direct lane left out at once, no peer made
  // (nothing gathered), the record says the sentence; the sender is told no_path (its relay lane or Tor, as ever).
  X.settings({ identity: N.identity, patch: { auto_mb: 25 } });
  P.e.policy = () => 'relay';
  const n0 = peers.length, ro = seeded('relayonly', 2000); writeFileSync(join(dir, 'ro.bin'), ro);
  const r6 = await X.send({ carrier: N.c, identity: N.identity, to: 'phone', path: join(dir, 'ro.bin') });
  ok(await until(() => pRec('in', r6.id)?.reason === 'relay_only' || pRec('in', r6.id)?.state === 'relayed', 60000) && peers.length === n0,
    'relay only, no TURN: no peer made on the phone; failed relay_only (or relayed by the sender\'s relay lane)', JSON.stringify(pRec('in', r6.id)));
  ok(pEvents.some((e) => e.what === 'no_direct' && e.id === r6.id && e.detail === E.RELAY_ONLY), `the phone side's event says "${E.RELAY_ONLY}"`);
  ok(await until(() => ['failed', 'relaying', 'done'].includes(nRec('out', r6.id)?.state), 60000) && nRec('out', r6.id)?.path_used !== 'direct', 'the sender told: not over the direct lane', JSON.stringify(nRec('out', r6.id)));
  P.e.policy = () => 'all';
} finally {
  await P.e.close().catch(() => {}); await N.e.close().catch(() => {});
  await P.c.stop().catch(() => {}); await N.c.stop().catch(() => {});
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
}
ok(peers.length > 0 && peers.every((o) => o.turn === null), `the relay gives no TURN: every attempt with STUN alone (${peers.length} peers)`);
report();
console.log(`ALL PASS (${count})`);
