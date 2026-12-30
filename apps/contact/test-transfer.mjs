// SPDX-License-Identifier: AGPL-3.0-only
// Transfers (transfer.mjs, transfer-node.mjs, sigelo-transfer; apps/agent/TRANSFER.md): the messages and
// frames; the chunk protocol over a fake channel (a whole file, a drop and the resume, a chunk altered
// once and always, the list altered, the 16 GiB cap, back-pressure); the path order; then with the
// relay checkout beside apps/contact/ (SIGELO_RELAY_DIR, else ../../relay) two agents on a loopback relay:
// consent (nothing written before yes; decline; busy past the caps), the direct switch, a 50 MB file
// over werift (MB/s printed), a drop and a resume, file_changed; and the Tor path against a fake tor
// (a control port that answers PROTOCOLINFO, AUTHENTICATE, ADD_ONION, ONION_CLIENT_AUTH_ADD and
// DEL_ONION, and a SOCKS5 port that connects the onion to the service's local port), or the real one
// when SIGELO_TEST_TOR names its control port. SIGELO_TEST_MB: the size of the direct file (default 50).
//   node apps/contact/test-transfer.mjs   → ALL PASS (n)
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  CHUNK, DATA_MAX, FRAME, HASHES_PER_FRAME, HIGH, LOW, MAX_SIZE, OUTSTANDING, REASONS, SEAL, T, TRANSFER_LABEL, TRANSFER_V1, Have, Pull, Serve, channelLabel, checkMessage, chunkLength, chunksOf,
  deframer, enframe, frameKey, frames, listOf, manifest, newId, newKey, pathOrder, readFrame, sealedChannel, sealer, torRoles,
} from './transfer.mjs';

let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};
export const seeded = (seed, n) => {
  const out = Buffer.alloc(n);
  for (let i = 0, off = 0; off < n; i++, off += 32) createHash('sha256').update(`${seed}\n${i}`).digest().copy(out, off, 0, Math.min(32, n - off));
  return new Uint8Array(out.buffer, out.byteOffset, n);
};
const hashesOf = (bytes) => {
  const n = chunksOf(bytes.length), out = new Uint8Array(n * 32);
  for (let i = 0; i < n; i++) out.set(sha256(bytes.subarray(i * CHUNK, (i + 1) * CHUNK)), i * 32);
  return out;
};
const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-11-03T12:00:00Z') / 1000;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// ================================================================ the messages and the frames
{
  ok(TRANSFER_LABEL === 'sigelo-transfer/0' && CHUNK === 1048576 && FRAME === 65536 && OUTSTANDING === 8 && MAX_SIZE === 16 * 2 ** 30, 'label sigelo-transfer/0, 1 MiB chunks, 64 KiB frames, 8 outstanding, 16 GiB');
  const bytes = seeded('m', 3 * CHUNK + 5), hashes = hashesOf(bytes);
  const m = manifest({ id: 'ab'.repeat(16), name: 'film.mkv', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), hashes, now: NOW });
  ok(m.chunks === 4 && m.chunk === CHUNK && m.list === listOf(hashes) && m.exp === NOW + 7 * 86400 && checkOf(() => checkMessage(m)) === 'accepted', 'manifest: 4 chunks, the list, 7 days; checkMessage accepts it');
  ok(JSON.stringify(m).length < 1024, `a manifest is under 1 KiB (${JSON.stringify(m).length})`);
  ok(checkOf(() => manifest({ name: 'x', size: MAX_SIZE + 1, sha256: 'a', hashes: new Uint8Array(0), now: NOW })) === 'transfer_too_large', 'manifest of 16 GiB + 1: transfer_too_large');
  ok(checkOf(() => checkMessage({ ...m, size: MAX_SIZE + 1, chunks: chunksOf(MAX_SIZE + 1) })) === 'transfer_too_large', 'a received manifest past 16 GiB: transfer_too_large');
  const big = { ...m, size: MAX_SIZE, chunks: MAX_SIZE / CHUNK };
  ok(checkOf(() => checkMessage(big)) === 'accepted', 'a manifest of exactly 16 GiB (16,384 chunks): accepted');
  const id = 'cd'.repeat(16), tor = { serve: false, connect: true };
  const offer = { typ: 'offer', id, attempt: 1, sdp: 'v=0\r\n', tor }, answer = { typ: 'answer', id, attempt: 1, sdp: null, tor };
  const onion = { typ: 'onion', id, attempt: 2, onion: 'a'.repeat(56), port: 4242, auth: 'A'.repeat(43) + '=', token: 'ef'.repeat(32) };
  for (const x of [offer, { ...offer, via: 'tor', sdp: null }, answer, onion, { ...onion, auth: null }, { typ: 'end', id, reason: 'try_tor', attempt: 1 }, { typ: 'end', id, reason: 'busy' }]) ok(checkOf(() => checkMessage(x)) === 'accepted', `checkMessage: a well-formed ${x.typ}`);
  const bad = [
    [{ ...m, typ: 'hello' }, 'an unknown typ'], [{ ...m, id: 'AB'.repeat(16) }, 'an id in capitals'], [{ ...m, extra: 1 }, 'an extra key'], [{ ...m, chunk: 65536 }, 'chunk 64 KiB'],
    [{ ...m, chunks: 3 }, 'chunks not the size\'s'], [{ ...m, name: '' }, 'an empty name'], [{ ...m, name: 'n'.repeat(1025) }, 'a name past 1024'], [{ ...m, sha256: 'x' }, 'sha256 not hex'],
    [{ ...offer, attempt: 0 }, 'attempt 0'], [{ ...offer, sdp: 's'.repeat(16385) }, 'an sdp past 16 KiB'], [{ ...offer, tor: { serve: 1, connect: true } }, 'tor.serve not a boolean'],
    [{ ...offer, via: 'turn' }, 'via turn'], [{ ...answer, via: 'tor' }, 'via on an answer'], [{ ...onion, onion: 'a'.repeat(56) + '.onion' }, 'an onion with .onion'], [{ ...onion, port: 0 }, 'port 0'],
    [{ ...onion, token: 'ef' }, 'a short token'], [{ typ: 'end', id, reason: 'bored' }, 'reason bored'], [(({ tor: _t, ...x }) => x)(offer), 'an offer without tor'],
  ];
  for (const [x, what] of bad) ok(checkOf(() => checkMessage(x)) === 'transfer_message', `checkMessage, ${what}: transfer_message`, checkOf(() => checkMessage(x)));
  ok(channelLabel(id, 3) === `sigelo-transfer/0 ${id} 3` && /^[0-9a-f]{32}$/.test(newId()), 'channel label names id and attempt; ids are 32 hex');

  // Frames round trip, and their shapes refused.
  const d = readFrame(frames.data(7, 65527, new Uint8Array([1, 2, 3])));
  ok(d.type === T.DATA && d.index === 7 && d.offset === 65527 && d.bytes.length === 3, 'DATA round trip');
  const w = readFrame(frames.want(4000000000, 8));
  ok(w.type === T.WANT && w.from === 4000000000 && w.n === 8, 'WANT round trip (u32 from)');
  ok(readFrame(frames.end('file_changed')).reason === 'file_changed' && REASONS.every((r) => readFrame(frames.end(r)).reason === r), 'END round trip for every reason');
  ok(readFrame(frames.list(5, new Uint8Array(64))).first === 5 && readFrame(frames.token(new Uint8Array(32))).type === T.TOKEN, 'LIST and TOKEN round trip');
  for (const [f, what] of [[new Uint8Array([9, 0]), 'type 9'], [new Uint8Array([T.WANT, 0, 0]), 'a short WANT'], [new Uint8Array(FRAME + 1), 'past 64 KiB'], [new Uint8Array([T.END, 99]), 'an END reason past the list'], [new Uint8Array([T.LIST, 0, 0, 0, 0, 1]), 'a LIST of part of a hash']]) {
    ok(checkOf(() => readFrame(f)) === 'transfer_frame', `readFrame, ${what}: transfer_frame`);
  }
  ok(frames.data(0, 0, new Uint8Array(DATA_MAX)).length === FRAME - SEAL && SEAL === 28 && Math.ceil(CHUNK / DATA_MAX) === 17, 'a full DATA frame is 64 KiB less the 28 bytes /1 seals with; a chunk still goes in 17');
  ok(frames.list(0, new Uint8Array(HASHES_PER_FRAME * 32)).length + SEAL <= FRAME && frames.list(0, new Uint8Array((HASHES_PER_FRAME + 1) * 32)).length + SEAL > FRAME, `a full LIST frame sealed fits 64 KiB (${HASHES_PER_FRAME} hashes)`);
  const df = deframer(), parts = [enframe(frames.want(1, 2)), enframe(frames.end('done'))], all = new Uint8Array([...parts[0], ...parts[1]]);
  const got = [...df(all.subarray(0, 5)), ...df(all.subarray(5, 12)), ...df(all.subarray(12))];
  ok(got.length === 2 && readFrame(got[0]).n === 2 && readFrame(got[1]).reason === 'done', 'stream frames: split anywhere, read whole');
  ok(checkOf(() => deframer()(new Uint8Array([0, 1, 0, 1]))) === 'transfer_frame', 'a stream frame length past 64 KiB: transfer_frame');

  // sigelo-transfer/1: the key in the manifest, the frames sealed (design/pq-kex.md §2).
  const key = newKey(), mk = manifest({ id: 'ab'.repeat(16), name: 'film.mkv', size: bytes.length, sha256: m.sha256, hashes, now: NOW, key });
  ok(TRANSFER_V1 === 'sigelo-transfer/1' && /^[0-9a-f]{64}$/.test(key) && mk.key === key && checkOf(() => checkMessage(mk)) === 'accepted' && !('key' in m), 'a manifest with key (64 hex): accepted; without one, as before (no key member)');
  for (const [x, what] of [[{ ...mk, key: key.toUpperCase() }, 'in capitals'], [{ ...mk, key: key.slice(2) }, 'short'], [{ ...mk, key: null }, 'null'], [{ ...offer, key }, 'on an offer']]) ok(checkOf(() => checkMessage(x)) === 'transfer_message', `checkMessage, a key ${what}: transfer_message`);
  ok(checkOf(() => checkMessage({ typ: 'end', id, reason: 'transfer_downgrade' })) === 'accepted' && readFrame(frames.end('transfer_downgrade')).reason === 'transfer_downgrade', 'end transfer_downgrade: a reason');
  ok(channelLabel(id, 3, true) === `sigelo-transfer/1 ${id} 3` && channelLabel(id, 3, false) === `sigelo-transfer/0 ${id} 3`, 'channel label: /1 for a manifest with key, /0 without');
  const fk = frameKey(key, id, 1);
  ok(fk.length === 32 && Buffer.from(fk).equals(Buffer.from(frameKey(Buffer.from(key, 'hex'), id, 1))) && !Buffer.from(fk).equals(Buffer.from(frameKey(key, id, 2))) && !Buffer.from(fk).equals(Buffer.from(frameKey(key, 'ef'.repeat(16), 1))),
    'the frame key: one per transfer and attempt');
  // The frame key pinned: HKDF-SHA256(key, salt "sigelo-transfer/1", info id ‖ attempt u32 BE), as node:crypto computes it.
  const { hkdfSync } = await import('node:crypto');
  const want = Buffer.from(hkdfSync('sha256', Buffer.alloc(32, 7), Buffer.from('sigelo-transfer/1'), Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([0, 0, 0, 3])]), 32));
  ok(want.equals(Buffer.from(frameKey(new Uint8Array(32).fill(7), id, 3))), 'the frame key is node:crypto\'s HKDF of the same inputs');
  const box = sealer(key, id, 1), full = frames.data(0, 0, new Uint8Array(DATA_MAX).fill(5)), sealed = await box.seal(full);
  ok(sealed.length === FRAME && sealed.length - full.length === 28 && sealed[0] === T.DATA, `a full DATA frame sealed: exactly 65,536 bytes (${sealed.length}), 28 more, its type byte in clear`);
  const back = await box.open(sealed);
  ok(Buffer.from(back).equals(Buffer.from(full)) && !Buffer.from(sealed.subarray(13, 13 + 64)).equals(Buffer.from(full.subarray(1, 65))), 'opens to the frame; the body is not in clear');
  const s1 = await box.seal(frames.want(1, 2)), s2 = await box.seal(frames.want(1, 2));
  ok(s1.length === 7 + 28 && !Buffer.from(s1).equals(Buffer.from(s2)), 'a WANT sealed: 35 bytes, a fresh nonce each time');
  const refusedOpen = async (x, b = box) => { try { await b.open(x); return 'accepted'; } catch (e) { return e.check; } };
  const flip = (x, i) => { const y = x.slice(); y[i] ^= 1; return y; };
  ok(await refusedOpen(flip(sealed, 0)) === 'transfer_seal' && await refusedOpen(flip(sealed, 5)) === 'transfer_seal' && await refusedOpen(flip(sealed, 40000)) === 'transfer_seal' && await refusedOpen(flip(sealed, sealed.length - 1)) === 'transfer_seal',
    'one bit flipped (the type, the nonce, the body, the tag): transfer_seal');
  ok(await refusedOpen(sealed, sealer(key, id, 2)) === 'transfer_seal' && await refusedOpen(sealed, sealer(key, 'ef'.repeat(16), 1)) === 'transfer_seal' && await refusedOpen(sealed, sealer(newKey(), id, 1)) === 'transfer_seal',
    'another attempt, another transfer, another key: transfer_seal (a frame cannot be replayed across them)');
  ok(await refusedOpen(new Uint8Array(FRAME + 1)) === 'transfer_seal' && await refusedOpen(s1.subarray(0, 29)) === 'transfer_seal', 'a sealed frame past 64 KiB, or too short to hold a frame: transfer_seal');
  ok(await (async () => { try { await box.seal(new Uint8Array(FRAME - SEAL + 1)); return 'accepted'; } catch (e) { return e.check; } })() === 'transfer_frame', 'a frame too large to seal within 64 KiB: transfer_frame');
  // AES-256-GCM over full frames, this machine (design/pq-kex.md §5 measured WebCrypto at 83 MB/s on the phone).
  { const t0 = performance.now(), n = 160; for (let i = 0; i < n; i++) await box.open(await box.seal(full)); const ms = performance.now() - t0;
    console.log(`sigelo-transfer/1 seal+open of full frames, WebCrypto here: ${(n * full.length / 1e6 / (ms / 1000)).toFixed(0)} MB/s; overhead ${SEAL} B a frame, ${(100 * SEAL / FRAME).toFixed(3)} %`); }

  // The bitmap.
  const h = new Have(10);
  h.set(0); h.set(9);
  ok(h.has(0) && h.has(9) && !h.has(5) && h.count() === 2 && !h.done() && new Have(10, h.bits).count() === 2 && h.bits.length === 2, 'Have: a bit a chunk, kept as bytes');
  ok(checkOf(() => new Have(10, new Uint8Array(3))) === 'transfer_have', 'Have of the wrong length: transfer_have');
  ok(chunkLength(3 * CHUNK + 5, 3) === 5 && chunkLength(3 * CHUNK + 5, 2) === CHUNK, 'chunkLength: the last chunk is the rest');

  // The path order (apps/agent/TRANSFER.md "Paths").
  ok(JSON.stringify(pathOrder({ direct: true, tor: true })) === '["direct","tor"]', 'free: direct, then Tor');
  ok(JSON.stringify(pathOrder({ direct: false, tor: true })) === '["tor"]' && JSON.stringify(pathOrder({ direct: true, tor: false })) === '["direct"]' && pathOrder({ direct: false, tor: false }).length === 0, 'free: what is allowed only; nothing: refused');
  ok(JSON.stringify(pathOrder({ pro: true, prefer: 'fast', direct: true, tor: true })) === '["direct","tor"]', 'Pro fast without TURN yet: direct, then Tor (TURN is T4)');
  ok(JSON.stringify(pathOrder({ pro: true, prefer: 'fast', direct: true, tor: true, turn: true })) === '["direct","turn","tor"]', 'Pro fast with TURN: direct, TURN, Tor');
  ok(JSON.stringify(pathOrder({ pro: true, prefer: 'private', direct: true, tor: true })) === '["tor","direct"]', 'Pro private: Tor first');
  ok(JSON.stringify(pathOrder({ via: 'tor', direct: true, tor: true })) === '["tor"]' && pathOrder({ via: 'tor', direct: true, tor: false }).length === 0, '--via tor: Tor only, never direct');
  ok(torRoles({ serve: true, connect: true }, { serve: true, connect: true }) === 'sender' && torRoles({ serve: false, connect: true }, { serve: true, connect: true }) === 'receiver'
    && torRoles({ serve: false, connect: true }, { serve: false, connect: true }) === null, 'Tor: the sender serves if it can, else the receiver; two connect-only sides: none');
}

// ================================================================ the chunk protocol over a fake channel

/** Two ends of a fake channel: frames arrive in order, asynchronously; buffered counts what the other side has not read. */
export function fakePair({ dropAfter = Infinity, alter = () => null } = {}) {
  const mk = () => ({ handlers: { frame: [], low: [], close: [] }, buffered: 0, closed: false, sent: 0 });
  const a = mk(), b = mk();
  const end = (me, other) => ({
    send(f) {
      if (me.closed) throw new Error('closed');
      me.sent++;
      if (me.sent + other.sent > dropAfter) { close(); return; }
      const g = alter(f, me === a ? 'a' : 'b') ?? f;
      me.buffered += g.length;
      setImmediate(() => {
        me.buffered -= g.length;
        if (me.buffered < LOW) for (const fn of me.handlers.low) fn();
        if (!other.closed) for (const fn of other.handlers.frame) fn(g);
      });
    },
    buffered: () => me.buffered,
    close,
    on(e, fn) { me.handlers[e].push(fn); },
  });
  let shut = false;
  function close() { if (shut) return; shut = true; a.closed = b.closed = true; setImmediate(() => { for (const fn of [...a.handlers.close, ...b.handlers.close]) fn(); }); }
  return [end(a, b), end(b, a), { a, b }];
}
/** One attempt: the sender serving bytes, the receiver pulling into disk (a Map). → { reason, disk, have, hashes, maxOut }. */
export function attempt(bytes, m, hashes, { have, known = null, drop, alter, readHook, disk = new Map(), key = null, bad = [] } = {}) {
  return new Promise((resolve) => {
    const [ra, rb, raw] = fakePair({ dropAfter: drop, alter });
    // sigelo-transfer/1: both ends sealed under the key (alter then sees sealed frames).
    const wrap = (c) => (key ? sealedChannel(c, { key, id: m.id, attempt: 1, onBad: (e) => bad.push(e.check) }) : c);
    const ca = wrap(ra), cb = wrap(rb);
    let ends = 0, result = {}, maxBuf = 0, out = 0, maxOut = 0;
    const done = () => { if (++ends === 2) resolve({ ...result, disk, have, maxBuf, maxOut }); };
    const serve = new Serve({ m, hashes, channel: ca, read: async (i) => { await readHook?.(i); maxBuf = Math.max(maxBuf, raw.a.buffered); return bytes.subarray(i * CHUNK, (i + 1) * CHUNK); }, onEnd: (r, o) => { result.sender = r; result.senderRemote = o.remote; done(); } });
    const pull = new Pull({
      m, have, hashes: known, channel: cb,
      write: async (i, b) => { disk.set(i, b); out--; },
      flush: async () => {},
      onList: (h) => { result.hashes = h; },
      onEnd: (r) => {
        result.receiver = r;
        if (r === 'complete') {
          const whole = Buffer.concat([...Array(m.chunks).keys()].map((i) => disk.get(i)));
          const good = createHash('sha256').update(whole).digest('hex') === m.sha256;
          result.receiver = good ? 'done' : 'chunk_hash';
          pull.finish(result.receiver);
        }
        done();
      },
    });
    // Outstanding: asked and not yet written.
    const send = cb.send.bind(cb);
    cb.send = (f) => { if (f[0] === T.WANT) { out += readFrame(f).n; maxOut = Math.max(maxOut, out); } send(f); };
    serve.start(); pull.start();
  });
}
{
  const bytes = seeded('fake', 20 * CHUNK + 777), hashes = hashesOf(bytes);
  const m = manifest({ name: 'f.bin', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), hashes, now: NOW });
  const r1 = await attempt(bytes, m, hashes, { have: new Have(m.chunks) });
  ok(r1.receiver === 'done' && r1.sender === 'done' && r1.senderRemote && r1.have.done() && r1.disk.size === m.chunks, 'a whole file: every chunk checked and written, done on both sides', JSON.stringify({ r: r1.receiver, s: r1.sender }));
  ok(r1.maxOut <= OUTSTANDING, `at most ${OUTSTANDING} chunks outstanding (${r1.maxOut})`);
  ok(r1.maxBuf <= HIGH + CHUNK + 17 * 9, `the sender stops above 4 MiB buffered (${r1.maxBuf})`);

  // A drop midway, then the resume: a new attempt asks only for what the bitmap lacks.
  const r2 = await attempt(bytes, m, hashes, { have: new Have(m.chunks), drop: 200 });
  const had = r2.have.count();
  ok(r2.receiver === 'cancelled' && had > 0 && had < m.chunks, `a drop: cancelled, ${had} of ${m.chunks} chunks kept`, r2.receiver);
  const asked = [];
  const r3 = await attempt(bytes, m, hashes, { have: r2.have, known: r2.hashes, disk: new Map(r2.disk), readHook: (i) => asked.push(i) });
  ok(r3.receiver === 'done' && r3.have.done() && asked.length === m.chunks - had, `the resume: only the ${m.chunks - had} missing chunks asked, done`, `${asked.length} asked`);
  const keptBefore = [...Array(m.chunks).keys()].filter((i) => r2.disk.has(i));
  ok(keptBefore.every((i) => !asked.includes(i)), 'the resume never asks for a chunk the bitmap holds');

  // A chunk altered once in transit: asked again, done. Always: chunk_hash.
  let altered = 0;
  const once = (f) => { if (f[0] === T.DATA && readFrame(f).index === 3 && readFrame(f).offset === 0 && altered++ === 0) { const g = f.slice(); g[20] ^= 1; return g; } return null; };
  const r4 = await attempt(bytes, m, hashes, { have: new Have(m.chunks), alter: once });
  ok(r4.receiver === 'done' && altered === 2, 'a chunk altered once: asked again, then done', `${r4.receiver}, ${altered}`);
  const always = (f) => { if (f[0] === T.DATA && readFrame(f).index === 5 && readFrame(f).offset === 0) { const g = f.slice(); g[20] ^= 1; return g; } return null; };
  const r5 = await attempt(bytes, m, hashes, { have: new Have(m.chunks), alter: always });
  ok(r5.receiver === 'chunk_hash' && r5.sender === 'chunk_hash' && !r5.disk.has(5), 'a chunk altered every time: chunk_hash on both sides, never written', `${r5.receiver}/${r5.sender}`);
  // The list altered: chunk_hash before any chunk is asked.
  const list = (f) => { if (f[0] === T.LIST) { const g = f.slice(); g[10] ^= 1; return g; } return null; };
  const r6 = await attempt(bytes, m, hashes, { have: new Have(m.chunks), alter: list });
  ok(r6.receiver === 'chunk_hash' && r6.disk.size === 0, 'the list altered: chunk_hash, nothing written');
  // The file changed under the sender: file_changed.
  const r7 = await attempt(bytes, m, hashes, { have: new Have(m.chunks), readHook: (i) => { if (i === 4) throw Object.assign(new Error('moved'), { check: 'file_changed' }); } });
  ok(r7.sender === 'file_changed' && r7.receiver === 'file_changed', 'the file changed at the sender: file_changed on both sides', `${r7.sender}/${r7.receiver}`);
  // An empty file, and one of one byte.
  for (const n of [0, 1]) {
    const b = seeded('tiny', n), hs = hashesOf(b), mm = manifest({ name: 'e', size: n, sha256: createHash('sha256').update(b).digest('hex'), hashes: hs, now: NOW });
    const r = await attempt(b, mm, hs, { have: new Have(mm.chunks) });
    ok(r.receiver === 'done', `a file of ${n} bytes: done`, r.receiver);
  }
  // A receiver that asks past the file, or more than 8 at once: the sender stops (cancelled).
  const [ca, cb] = fakePair();
  const ended = new Promise((res) => new Serve({ m, hashes, channel: ca, read: async () => new Uint8Array(1), onEnd: (r) => res(r) }).start());
  cb.send(frames.want(m.chunks - 1, 2));
  ok(await ended === 'cancelled', 'a WANT past the file: the sender ends it');

  // sigelo-transfer/1 over the fake channel: a whole file sealed, a drop and the resume, a frame altered on the way.
  const key = newKey(), mk = { ...m, key };
  let maxSealed = 0, clear = 0;
  const watch = (f) => { maxSealed = Math.max(maxSealed, f.length); if (f[0] === T.DATA && Buffer.from(f).includes(Buffer.from(bytes.subarray(CHUNK, CHUNK + 32)))) clear++; return null; };
  const s1 = await attempt(bytes, mk, hashes, { have: new Have(m.chunks), key, alter: watch });
  ok(s1.receiver === 'done' && s1.sender === 'done' && s1.have.done() && Buffer.concat([...Array(m.chunks).keys()].map((i) => s1.disk.get(i))).equals(Buffer.from(bytes)), '/1: a whole file sealed, done on both sides, whole', JSON.stringify({ r: s1.receiver, s: s1.sender }));
  ok(maxSealed === FRAME && clear === 0, `/1: the largest frame on the channel is 65,536 bytes sealed (${maxSealed}); no file bytes in clear (${clear})`);
  ok(s1.maxOut <= OUTSTANDING && s1.maxBuf <= HIGH + CHUNK + 17 * (9 + SEAL), `/1: back-pressure as before (${s1.maxOut} outstanding, ${s1.maxBuf} buffered)`);
  const s2 = await attempt(bytes, mk, hashes, { have: new Have(m.chunks), key, drop: 200 });
  const had1 = s2.have.count();
  const s3 = await attempt(bytes, mk, hashes, { have: s2.have, known: s2.hashes, disk: new Map(s2.disk), key });
  ok(s2.receiver === 'cancelled' && had1 > 0 && had1 < m.chunks && s3.receiver === 'done' && s3.have.done(), `/1: a drop (${had1} of ${m.chunks} kept), then the resume: done`);
  // A frame altered on the way (what DTLS would let through only if broken): refused, the attempt ends, nothing of it written.
  let hit = 0;
  const tamper = (f, who) => { if (who === 'a' && f[0] === T.DATA && hit++ === 20) { const g = f.slice(); g[500] ^= 1; return g; } return null; };
  const bad = [], s4 = await attempt(bytes, mk, hashes, { have: new Have(m.chunks), key, alter: tamper, bad });
  ok(bad.length === 1 && bad[0] === 'transfer_seal' && s4.receiver === 'cancelled' && !s4.have.done() && s4.disk.size < 2, `/1: a DATA frame altered: refused (transfer_seal), the attempt ended, its chunk never written (${s4.disk.size} written)`, JSON.stringify({ bad, r: s4.receiver }));
  // /0 on one side, /1 on the other (never happens: both read the one manifest): nothing passes.
  const [p0, p1] = fakePair(), q1 = sealedChannel(p1, { key, id: m.id, attempt: 1, onBad: (e) => bad.push(e.check) });
  const mixed = await new Promise((res) => { new Serve({ m, hashes, channel: p0, read: async (i) => bytes.subarray(i * CHUNK, (i + 1) * CHUNK), onEnd: () => {} }).start(); const pl = new Pull({ m, have: new Have(m.chunks), channel: q1, write: async () => {}, flush: async () => {}, onEnd: (r) => res(r) }); pl.start(); });
  ok(mixed === 'cancelled' && bad.at(-1) === 'transfer_seal', 'a clear frame on a sealed channel: refused');
}

// Where sigelo-transfer is looked for (transfer-node.mjs rtcDirs): the global layout `npm i -g sigelo-agent sigelo-transfer`
// makes (sigelo-contact inside sigelo-agent's node_modules, sigelo-transfer beside sigelo-agent) is found by name.
{
  const { rtcDirs } = await import('./transfer-node.mjs');
  const g = mkdtempSync(join(tmpdir(), 'sigelo-rtcdirs-')), lib = join(g, 'lib', 'node_modules'), from = join(lib, 'sigelo-agent', 'node_modules', 'sigelo-contact');
  for (const d of [from, join(lib, 'sigelo-transfer')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(lib, 'sigelo-transfer', 'package.json'), JSON.stringify({ name: 'sigelo-transfer', exports: { './package.json': './package.json' } }));
  const dirs = rtcDirs(from);
  ok(dirs.includes(join(lib, 'sigelo-transfer')) && dirs[0] === join(lib, 'sigelo-agent', 'node_modules', 'transfer'), 'rtcDirs: a global sigelo-transfer beside sigelo-agent is found by name, after the fixed places', JSON.stringify(dirs));
  rmSync(g, { recursive: true, force: true });
}

// ================================================================ the engine against a fake io and carrier (T-2, T-3, T-9)
{
  const E = await import('./transfer-engine.mjs');
  const fakeIo = (part) => {
    let text = null; const mem = new Map();
    return { mem, text: () => text, io: { lock: (f) => f(), read: () => text, write: (t) => { text = t; },
      have: { read: (id) => mem.get('h' + id) ?? null, write: (id, b) => (b === null ? mem.delete('h' + id) : mem.set('h' + id, b)) },
      list: { read: (id, s) => mem.get(s + id) ?? null, write: (id, s, b) => mem.set(s + id, b), drop: (id, s) => mem.delete(s + id) },
      part: part ?? { open: async () => ({ write: async () => {}, flush: async () => {}, close: async () => {} }), drop: () => {}, sha256: async () => '' }, free: () => 1e12, tor: null } };
  };
  const MAL = 'did:sigelo:mallory', hex = (n) => n.toString(16).padStart(32, '0');
  const fakeCarrier = (now, contacts = [{ did: MAL, name: 'mallory', tier: 'friend' }]) => {
    const q = [], sent = [];
    return { q, sent, c: { clock: () => now.t, contacts: () => ({ contacts }), takeTransfers: (pick = () => true) => { const t = q.filter(pick); q.length = 0; return t; },
      send: async (to, c) => { sent.push(c); }, connected: () => true, deliver: () => {} } };
  };
  // T-2: a manifest's expiry is cut to 7 days (and the clocks' skew) from its arrival: a sender's "never" lapses.
  {
    const now = { t: 1_800_000_000 }, F = fakeIo(), C = fakeCarrier(now), e = new E.Engine({ carrier: C.c, io: F.io, timer: false });
    for (let i = 1; i <= 8; i++) C.q.push({ from: MAL, name: 'mallory', content: { typ: 'manifest', id: hex(i), name: 'x.bin', size: 1, sha256: 'a'.repeat(64), chunk: CHUNK, chunks: 1, list: 'b'.repeat(64), exp: Number.MAX_SAFE_INTEGER } });
    await e.round();
    const s0 = JSON.parse(F.text());
    ok(Object.values(s0.in).every((r) => r.exp <= now.t + 7 * 86400 + 600), 'a manifest\'s exp past 7 days: kept as 7 days from its arrival (T-2)', JSON.stringify(Object.values(s0.in).map((r) => r.exp - now.t)));
    now.t += 30 * 86400;
    await e.round();
    C.q.push({ from: MAL, name: 'mallory', content: { typ: 'manifest', id: hex(99), name: 'x.bin', size: 1, sha256: 'a'.repeat(64), chunk: CHUNK, chunks: 1, list: 'b'.repeat(64), exp: now.t + 3600 } });
    await e.round();
    const s = JSON.parse(F.text());
    ok(Object.values(s.in).filter((r) => r.id !== hex(99)).every((r) => r.state === 'expired') && s.in[hex(99)]?.state === 'asked' && !C.sent.some((x) => x.typ === 'end' && x.reason === 'busy'),
      'thirty days on: the eight expired, a ninth asked (not busy)', JSON.stringify(Object.values(s.in).map((r) => r.state)));
    await e.close();
  }
  // T-3: a part that cannot be opened (a full disk), or a contact forgotten while its file lands: the record fails, no rejection escapes.
  {
    const seen = [], on = (x) => seen.push(String(x?.message ?? x));
    process.on('unhandledRejection', on);
    const now = { t: 1_800_000_000 };
    const full = fakeIo({ open: async () => { throw Object.assign(new Error('ENOSPC: no space left on device, open'), { code: 'ENOSPC' }); }, drop: () => {}, sha256: async () => '' });
    const C1 = fakeCarrier(now, []), e1 = new E.Engine({ carrier: C1.c, io: full.io, timer: false });
    const r1 = { id: '0'.repeat(32), size: 5, chunks: 1, list: 'b'.repeat(64), sha256: 'a'.repeat(64), from: 'did:sigelo:x', name: 'x' };
    e1.pull(r1, { attempt: 1 }, { on() {}, send() {}, buffered: () => 0, close() {} });
    await sleepMs(100);
    await e1.close();
    let buf = Buffer.alloc(0);
    const file = Buffer.from('hello'), h = sha256(file);
    const land = fakeIo({ open: async () => ({ write: async (b, pos) => { const n = Buffer.alloc(Math.max(buf.length, pos + b.length)); buf.copy(n); Buffer.from(b).copy(n, pos); buf = n; }, flush: async () => {}, close: async () => {} }),
      drop: () => {}, sha256: async () => createHash('sha256').update(buf).digest('hex') });
    const C2 = fakeCarrier(now, []), e2 = new E.Engine({ carrier: C2.c, io: land.io, timer: false }), handlers = [];
    const r2 = { id: '1'.repeat(32), size: 5, chunks: 1, list: listOf(h), sha256: createHash('sha256').update(file).digest('hex'), from: 'did:sigelo:gone', name: 'x' };
    E.state(land.io, now.t, (s) => { s.in[r2.id] = { ...r2, state: 'active', attempt: 1, at: now.t, got: 0, exp: now.t + 3600 }; });
    const ch = { on(ev, fn) { if (ev === 'frame') handlers.push(fn); }, buffered: () => 0, close() {}, send(f) { const x = readFrame(f); if (x.type === T.WANT) setTimeout(() => handlers.forEach((g) => g(frames.data(0, 0, file))), 1); } };
    e2.attempts.set(r2.id, { attempt: 1 });
    e2.pull(r2, e2.attempts.get(r2.id), ch);
    setTimeout(() => handlers.forEach((g) => g(frames.list(0, h))), 1);
    await sleepMs(400);
    const rec2 = JSON.parse(land.text()).in[r2.id];
    await e2.close();
    process.off('unhandledRejection', on);
    ok(seen.length === 0, 'a full disk at open, a contact forgotten while its file lands: no unhandled rejection (T-3)', seen.join(' | '));
    ok(rec2?.state === 'failed' && rec2.reason === 'land', 'the landing that could not finish: failed (land), said in the record', JSON.stringify(rec2));
  }
  // T-9: a contact echoing my outgoing id: not taken as an incoming transfer; my key, my record and its chunk list stay mine.
  {
    const now = { t: 1_800_000_000 }, F = fakeIo(), C = fakeCarrier(now, [{ did: MAL, name: 'mallory', tier: 'friend', xfer_peer: true }]);
    E.state(F.io, now.t, (s) => { s.direct[MAL] = false; });
    const rec = await E.sendTo({ carrier: C.c, io: F.io, to: MAL, f: { file: '/tmp/x', name: 'report.pdf', size: 1, mtimeMs: 1, hashes: new Uint8Array(32), whole: 'c'.repeat(64) } });
    const k1 = JSON.parse(F.text()).keys?.[rec.id];
    const e = new E.Engine({ carrier: C.c, io: F.io, timer: false });
    C.q.push({ from: MAL, name: 'mallory', content: { typ: 'manifest', id: rec.id, name: 'echo.bin', size: 1, sha256: 'a'.repeat(64), chunk: CHUNK, chunks: 1, list: 'b'.repeat(64), exp: now.t + 3600, key: 'd'.repeat(64) } });
    await e.round();
    const s = JSON.parse(F.text());
    ok(!s.in[rec.id] && s.out[rec.id] && (s.keys?.[rec.id] ?? null) === (k1 ?? null), 'an echoed id: no incoming record, the outgoing key kept (T-9)', JSON.stringify({ in: !!s.in[rec.id], key: s.keys?.[rec.id] === k1 }));
    E.forget({ carrier: C.c, io: F.io, id: rec.id });
    await e.close();
  }
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flows, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(0);
}

// The direct path needs sigelo-transfer installed beside apps/contact/ (npm ci in apps/transfer/).
if (!existsSync(join(HERE, '..', 'transfer', 'node_modules', 'werift'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flows, sigelo-transfer has no node_modules: npm ci in apps/transfer/`);
  process.exit(0);
}

// ================================================================ two agents on a loopback relay
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');
const X = await import('./transfer-node.mjs');
setTimeout(() => { console.log(`FAIL the run did not finish in 1500 s (${count} checks so far)`); process.exit(1); }, 1_500_000).unref();

const HOST = 'relay.test', now = NOW;
const dir = mkdtempSync(join(tmpdir(), 'sigelo-transfer-'));
process.chdir(dir);   // the work folder (platform-node.mjs sendable): the files sent here are made in it
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1,
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-transfer-test/0 ${l}`).digest());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 60000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await sleep(100); } return false; };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
function agent(label, { tor = null, rtc } = {}) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) });
  const a = { label, did: k.did, identity: join(dir, `${label}.local.json`), events: [] };
  const bundle = { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] };
  a.c = new Carrier({ identity: () => ({ secret: k.secret, bundle }), ...pathsFor(a.identity), relay: HOST, endpoints, clock: () => now, keep: true, backoff: [100, 400], retentionDays: 7,
    onEvent: (e) => { if (e.type === 'transfer') a.e?.kick(); } });
  a.newEngine = (o = {}) => { a.e = new X.Engine({ carrier: a.c, identity: a.identity, stun: [], tor, retryMs: 300, torConnectMs: 20000, onEvent: (e) => a.events.push(e), ...(rtc && { rtc }), ...o }); return a.e; };
  a.newEngine();
  a.rec = (side, id) => X.list({ carrier: a.c, identity: a.identity })[side].find((r) => r.id === id);
  return a;
}
const A = agent('alice'), B = agent('bob');
try {
  const inv = await A.c.invite({ name: 'bob' });
  await B.c.accept(inv.code, { name: 'alice', wait: 0.3 });
  await A.c.inbox(); await B.c.inbox(); await A.c.inbox();
  await A.c.start(); await B.c.start();
  const file = (name, bytes) => { const f = join(dir, name); writeFileSync(f, bytes); return f; };
  const send = (path, o = {}) => X.send({ carrier: A.c, identity: A.identity, to: 'bob', path, ...o });

  // The direct switch: friend contacts are asked once; own ones are on.
  ok(await failure(() => send(file('small.bin', seeded('s', 1000)))) === 'direct_ask', 'send to a friend contact, the direct switch not set: direct_ask');
  ok(X.list({ carrier: A.c, identity: A.identity }).out.length === 0, 'and nothing was sent');
  // The route (the app's Settings → Privacy): a default for everyone answers instead of the question; per contact over it.
  const R = (direct, settings = {}) => ({ direct, settings });
  ok(X.routeFor(R({}, { route: 'relay' }), { did: 'd', tier: 'friend' }) === 'relay' && X.directFor(R({}, { route: 'relay' }), { did: 'd', tier: 'friend' }) === true
    && X.directFor(R({}, { route: 'tor' }), { did: 'd', tier: 'friend' }) === false && X.routeFor(R({}, { route: 'tor' }), { did: 'd', tier: 'own' }) === 'direct'
    && X.routeFor(R({ d: 'relay' }, { route: 'tor' }), { did: 'd', tier: 'friend' }) === 'relay' && X.routeFor(R({ d: false }), { did: 'd', tier: 'own' }) === 'tor',
    'routeFor: per contact first ("relay" kept), own direct, then the default; directFor reads relay as direct, tor as off');
  const dset = X.settings({ identity: A.identity, patch: { route: 'relay' } });
  const noFile = await failure(() => send(join(dir, 'not-there.bin')));
  ok(dset.route === 'relay' && noFile !== 'direct_ask' && noFile !== 'accepted' && !(Object.keys(X.list({ carrier: A.c, identity: A.identity }).route).length), `a default route set: the send is not asked (it got to the file: ${noFile}), nothing kept per contact`);
  const sr = X.setRoute({ carrier: A.c, identity: A.identity, contact: 'bob', route: 'tor' }), L1 = X.list({ carrier: A.c, identity: A.identity });
  ok(sr.route === 'tor' && sr.uses === 'tor' && L1.route[sr.did] === 'tor' && L1.direct[sr.did] === false, 'setRoute: bob tor, listed (route tor, direct false)');
  X.setRoute({ carrier: A.c, identity: A.identity, contact: 'bob', route: 'relay' });
  const L2 = X.list({ carrier: A.c, identity: A.identity });
  ok(L2.route[sr.did] === 'relay' && L2.direct[sr.did] === true, 'setRoute relay: listed relay, direct true for older pages');
  const back = X.setRoute({ carrier: A.c, identity: A.identity, contact: 'bob', route: null });
  ok(back.route === null && back.uses === 'relay' && !(sr.did in X.list({ carrier: A.c, identity: A.identity }).route) && await failure(() => X.setRoute({ carrier: A.c, identity: A.identity, contact: 'bob', route: 'fast' })) === 'usage',
    'setRoute null: the default again (relay); a route not one of three: usage');
  ok(X.settings({ identity: A.identity, patch: { route: null } }).route === null && await failure(() => X.settings({ identity: A.identity, patch: { route: 'x' } })) === 'usage', 'settings route null: none again; a bad one: usage');
  A.c.setTier('bob', 'own'); B.c.setTier('alice', 'own');
  // The accept rule would land small files from an own contact unasked: asked here until its own part below.
  ok(X.settings({ identity: B.identity }).auto_mb === 25 && X.settings({ identity: B.identity, patch: { auto_mb: 0 } }).auto_mb === 0, 'the accept rule: 25 MB by default; 0 (always ask) kept');
  ok(X.directFor({ direct: {} }, { tier: 'own' }) === true && X.directFor({ direct: {} }, { tier: 'friend' }) === null && X.directFor({ direct: { d: false } }, { did: 'd', tier: 'own' }) === false, 'directFor: own on, others asked (null), a kept choice wins');

  // Consent: a manifest is a question; nothing is written before the yes; decline tells the sender.
  const r1 = await send(file('small.bin', seeded('s', 1000)));
  ok(await until(() => B.rec('in', r1.id)?.state === 'asked'), 'the manifest reaches bob: asked');
  ok(!existsSync(join(B.c.filesDir, '.transfer', `${r1.id}.part`)), 'nothing is written before the yes');
  ok(B.events.some((e) => e.what === 'asked' && e.id === r1.id && e.name === 'small.bin' && e.size === 1000), 'an asked event: name and size, for the page, watch and MCP');
  const hist = B.c.history({ since: 0 }).messages;
  ok(!hist.some((m) => m.label === TRANSFER_LABEL) && !(await B.c.inbox()).messages.some((m) => m.label === TRANSFER_LABEL), 'transfer messages never reach inbox() nor the log');
  await X.decline({ carrier: B.c, identity: B.identity, id: r1.id });
  ok(await until(() => A.rec('out', r1.id)?.state === 'declined'), 'decline: the sender\'s record says declined');

  // Busy: past 8 waiting from one contact, the next gets busy.
  const many = [];
  for (let i = 0; i < 9; i++) many.push(await send(file(`m${i}.bin`, seeded(`m${i}`, 10))));
  ok(await until(() => A.rec('out', many[8].id)?.state === 'failed' && A.rec('out', many[8].id)?.reason === 'busy'), 'a ninth manifest waiting from one contact: busy', JSON.stringify(A.rec('out', many[8].id)));
  for (const r of many.slice(0, 8)) await X.decline({ carrier: B.c, identity: B.identity, id: r.id });

  // A 50 MB file, direct over werift: done, saved as send-file saves, one inbox item, MB/s.
  const MB = Number(process.env.SIGELO_TEST_MB ?? 50), big = seeded('big', MB * 1000 * 1000), bigPath = file('big.bin', big);
  const want = createHash('sha256').update(big).digest('hex');
  const r2 = await send(bigPath);
  ok(await until(() => B.rec('in', r2.id)?.state === 'asked'), `the ${MB} MB manifest: asked`);
  X.accept({ carrier: B.c, identity: B.identity, id: r2.id }); B.e.kick();
  ok(await until(() => B.rec('in', r2.id)?.state === 'done', 900000), `${MB} MB direct: done`, JSON.stringify(B.rec('in', r2.id)));
  // From the channel open to the file read back and placed.
  const at = (w) => B.events.find((e) => e.id === r2.id && e.what === w)?.at_ms;
  await until(() => at('done') !== undefined);
  const secs = (at('done') - at('active')) / 1000, rate = (MB / secs).toFixed(2);
  console.log(`direct over werift, both agents in this process: ${MB} MB in ${secs.toFixed(1)} s = ${rate} MB/s`);
  // Not done within the bound (a loaded machine: the export's suites run beside this one): the checks fail by name, no crash.
  const doneIn = B.rec('in', r2.id) ?? {}, savedAt = typeof doneIn.saved === 'string' ? doneIn.saved : '';
  ok(doneIn.path_used === 'direct' && savedAt !== '' && existsSync(savedAt) && createHash('sha256').update(readFileSync(savedAt)).digest('hex') === want && (statSync(savedAt).mode & 0o777) === 0o600, 'saved whole, 0600, the SHA-256 of the file sent');
  ok(savedAt.startsWith(join(B.c.filesDir, '')) && basename(savedAt) === `${want.slice(0, 8)}-big.bin`, 'placed as send-file places one: <files>/<contact>-<hex>/<sha8>-<name>');
  ok(await until(() => A.rec('out', r2.id)?.state === 'done'), 'the sender: done');
  const box = (await B.c.inbox()).messages.filter((m) => m.type === 'file' && m.transfer === r2.id);
  ok(box.length === 1 && box[0].path === doneIn.saved && box[0].size === big.length, 'one inbox item {type: "file", transfer}');
  ok(readdirSync(join(B.c.filesDir, '.transfer')).filter((n) => n.startsWith(r2.id)).length === 0, 'no partials left');
  // Neither side has said it takes sigelo-transfer/1 (no receipt yet): /0, as with an older app.
  const cOf = (x, name) => x.c.contacts().contacts.find((c) => c.name === name);
  ok(doneIn.sealed === undefined && A.rec('out', r2.id).sealed === undefined && cOf(A, 'bob').xfer_peer === false && cOf(B, 'alice').xfer_peer === false, '/1 ↔ /0: a contact that never said xfer gets /0 (no key, frames as before)');

  // sigelo-transfer/1. Alice's receipt says xfer: 1: bob holds her as xfer_peer, but a receipt never pins. Bob's has not
  // come to her yet, so her file goes without key, and bob takes it: the receipt may come before such a manifest.
  const { DOWNGRADE } = await import('./transfer-engine.mjs');
  const { TRANSFER_SEND } = await import('./carrier.mjs');
  await A.c.seen('bob', 0);
  ok(await until(async () => { await B.c.inbox(); return cOf(B, 'alice').xfer_peer === true; }), 'alice\'s receipt carries xfer: 1: bob holds her as xfer_peer');
  const r2e = await send(file('early.bin', seeded('early', 1000)));
  ok(r2e.sealed === undefined, 'alice does not know bob takes /1 yet: her manifest has no key');
  ok(await until(() => B.rec('in', r2e.id)?.state === 'asked') && B.rec('in', r2e.id).sealed === undefined, 'bob takes it (asked, /0): his receipt-only knowledge of her pins nothing', JSON.stringify(B.rec('in', r2e.id)));
  await X.decline({ carrier: B.c, identity: B.identity, id: r2e.id });
  // A /1 manifest from alice pins her at bob. Sent by hand here, so alice's records know nothing of it: a sender that
  // lost what it knew (its records restored, say). Her next file goes without key: bob refuses it; she notes it.
  const k1 = manifest({ name: 'k1.bin', size: 10, sha256: 'ab'.repeat(32), hashes: new Uint8Array(32), now, key: newKey() });
  await A.c.send('bob', k1, { label: TRANSFER_LABEL, internal: TRANSFER_SEND });
  ok(await until(() => B.rec('in', k1.id)?.state === 'asked') && B.rec('in', k1.id).sealed === true, 'a manifest with key: asked, sealed; bob pins alice');
  await X.decline({ carrier: B.c, identity: B.identity, id: k1.id });
  const SMB = Math.max(1, Math.round(MB / 2)), sb = seeded('sealed', SMB * 1000 * 1000), sbPath = file('sealed.bin', sb), r2s = await send(sbPath);
  ok(r2s.sealed === undefined, 'alice, still without bob\'s receipt: no key');
  ok(await until(() => B.rec('in', r2s.id)?.reason === 'transfer_downgrade'), 'bob, who pinned alice, refuses a manifest without key: transfer_downgrade', JSON.stringify(B.rec('in', r2s.id)));
  ok(B.rec('in', r2s.id).state === 'failed' && B.rec('in', r2s.id).detail === DOWNGRADE && !existsSync(join(B.c.filesDir, '.transfer', `${r2s.id}.part`)), `the record says it in one sentence ("${DOWNGRADE}"); nothing written`);
  ok(await until(() => A.rec('out', r2s.id)?.reason === 'transfer_downgrade') && A.rec('out', r2s.id).state === 'failed' && /send it again/.test(A.rec('out', r2s.id).detail), 'alice\'s record: failed, transfer_downgrade, "send it again"', JSON.stringify(A.rec('out', r2s.id)));
  const r2k = (await send(sbPath)).id;
  ok(A.rec('out', r2k).sealed === true, 'sent again: with a key (the refusal told alice bob takes /1)');
  ok(await until(() => B.rec('in', r2k)?.state === 'asked') && B.rec('in', r2k).sealed === true, 'bob gets the sealed manifest: asked');
  X.accept({ carrier: B.c, identity: B.identity, id: r2k }); B.e.kick();
  ok(await until(() => B.rec('in', r2k)?.state === 'done', 900000), `${SMB} MB sealed, direct: done`, JSON.stringify(B.rec('in', r2k)));
  const atS = (w) => B.events.find((e) => e.id === r2k && e.what === w)?.at_ms;
  await until(() => atS('done') !== undefined);
  const secsS = (atS('done') - atS('active')) / 1000;
  console.log(`sigelo-transfer/1 direct over werift, both agents in this process: ${SMB} MB in ${secsS.toFixed(1)} s = ${(SMB / secsS).toFixed(2)} MB/s`);
  ok(B.rec('in', r2k).path_used === 'direct' && createHash('sha256').update(readFileSync(B.rec('in', r2k).saved)).digest('hex') === createHash('sha256').update(sb).digest('hex'), '/1 ↔ /1: whole, over the direct path');
  ok(await until(() => A.rec('out', r2k)?.state === 'done'), 'the sender: done');
  const keys = JSON.parse(readFileSync(X.transfersPath(B.identity), 'utf8')).keys ?? {};
  ok(typeof keys[r2k] === 'string' && !JSON.stringify(X.list({ carrier: B.c, identity: B.identity })).includes(keys[r2k]) && !JSON.stringify(X.list({ carrier: A.c, identity: A.identity })).includes(keys[r2k]) && !JSON.stringify(B.events).includes(keys[r2k]),
    'the key stays in the transfers file: never in a listed record nor an event');
  await B.c.seen('alice', 0);
  ok(await until(async () => { await A.c.inbox(); return cOf(A, 'bob').xfer_peer === true; }), 'bob\'s receipt: alice holds him as xfer_peer too');
  // A rolled-back app (a manifest without key, as an older one sends it) to a contact that pinned it: refused.
  const old = manifest({ name: 'old.bin', size: 10, sha256: 'ab'.repeat(32), hashes: new Uint8Array(32), now });
  old.list = listOf(new Uint8Array(32));
  await A.c.send('bob', old, { label: TRANSFER_LABEL, internal: TRANSFER_SEND });
  ok(await until(() => B.rec('in', old.id)?.reason === 'transfer_downgrade') && B.rec('in', old.id).state === 'failed' && B.events.some((e) => e.what === 'failed' && e.id === old.id && e.reason === 'transfer_downgrade'),
    'pinned: a manifest without key is refused (transfer_downgrade), never taken as /0', JSON.stringify(B.rec('in', old.id)));

  // A drop midway: interrupted, resumed by a new offer, only the rest asked; done.
  const mid = seeded('mid', 24 * CHUNK + 3), r3 = await send(file('mid.bin', mid));
  await until(() => B.rec('in', r3.id)?.state === 'asked');
  X.accept({ carrier: B.c, identity: B.identity, id: r3.id }); B.e.kick();
  ok(await until(() => (B.e.progress(r3.id)?.got ?? 0) >= 4 * CHUNK, 300000), 'the second transfer is under way');
  B.e.attempts.get(r3.id)?.channel?.close();
  ok(await until(() => B.rec('in', r3.id)?.state === 'done', 300000), 'cut midway: resumed and done', JSON.stringify(B.rec('in', r3.id)));
  ok(B.rec('in', r3.id).attempt >= 2 && B.events.some((e) => e.what === 'interrupted' && e.id === r3.id), `the resume was a new attempt (${B.rec('in', r3.id).attempt})`);
  ok(r3.sealed === true && B.rec('in', r3.id).sealed === true, '/1 from now on: the resumed transfer was sealed, each attempt under its own key');
  ok(createHash('sha256').update(readFileSync(B.rec('in', r3.id)?.saved ?? '/nonexistent/not-landed')).digest('hex') === createHash('sha256').update(mid).digest('hex'), 'the resumed file is whole');

  // The file changed after it was offered: file_changed on both sides.
  const chPath = file('ch.bin', seeded('ch', 3000)), r4 = await send(chPath);
  await until(() => B.rec('in', r4.id)?.state === 'asked');
  writeFileSync(chPath, seeded('ch2', 3001));
  X.accept({ carrier: B.c, identity: B.identity, id: r4.id }); B.e.kick();
  ok(await until(() => A.rec('out', r4.id)?.reason === 'file_changed' && B.rec('in', r4.id)?.reason === 'file_changed'), 'changed after the offer: file_changed on both sides', JSON.stringify([A.rec('out', r4.id), B.rec('in', r4.id)]));

  // Cancel by the sender while waiting: the receiver's record says cancelled.
  const r5 = await send(file('c.bin', seeded('c', 10)));
  await until(() => B.rec('in', r5.id)?.state === 'asked');
  await X.cancel({ carrier: A.c, identity: A.identity, id: r5.id, engine: A.e });
  ok(await until(() => B.rec('in', r5.id)?.state === 'cancelled'), 'the sender cancels: cancelled at the receiver');
  ok(await failure(() => X.accept({ carrier: B.c, identity: B.identity, id: r5.id })) === 'transfer_state', 'a cancelled transfer cannot be accepted');

  // The accept rule: from an own contact, under the size set, it lands without a question.
  X.settings({ identity: B.identity, patch: { auto_mb: 25 } });
  // With a caption and an album (the app's send; bob's receipts said caption: 1 and album: 1): on the inbox item, as on the record.
  const small = seeded('auto', 2 * CHUNK + 1), cap9 = 'the plan\nas agreed', alb9 = 'ab12'.repeat(4);
  const r9 = await X.sendTo({ carrier: A.c, identity: A.identity, to: 'bob', f: await X.prepare({ carrier: A.c, identity: A.identity, path: file('auto.jpg', small) }), caption: cap9, album: alb9 });
  ok(await until(() => B.rec('in', r9.id)?.state === 'done', 120000), 'own contact, 2 MB under 25 MB: landed with no accept', JSON.stringify(B.rec('in', r9.id)));
  const box9 = (await B.c.inbox()).messages.filter((m) => m.type === 'file' && m.transfer === r9.id);
  ok(box9.length === 1 && box9[0].caption === cap9 && box9[0].album === alb9 && B.rec('in', r9.id).caption === cap9, 'direct lane: the inbox file item carries the caption and the album', JSON.stringify([box9, B.rec('in', r9.id)]));
  ok(B.rec('in', r9.id)?.by === 'rule' && B.events.some((e) => e.what === 'landing' && e.id === r9.id) && !B.events.some((e) => e.what === 'asked' && e.id === r9.id), 'by the rule: a landing event, no question');
  ok(createHash('sha256').update(readFileSync(B.rec('in', r9.id)?.saved ?? '/nonexistent/not-landed')).digest('hex') === createHash('sha256').update(small).digest('hex'), 'and whole');
  X.setAuto({ carrier: B.c, identity: B.identity, contact: 'alice', mb: 0 });
  const r10 = await send(file('ask.bin', seeded('ask', 10)));
  ok(await until(() => B.rec('in', r10.id)?.state === 'asked'), 'the contact set to always ask: asked');
  await X.decline({ carrier: B.c, identity: B.identity, id: r10.id });
  X.setAuto({ carrier: B.c, identity: B.identity, contact: 'alice', mb: null });
  X.settings({ identity: B.identity, patch: { auto_mb: 1 } });
  const r11 = await send(file('big2.bin', seeded('big2', 2 * CHUNK)));
  ok(await until(() => B.rec('in', r11.id)?.state === 'asked'), 'larger than the size set (2 MB over 1 MB): asked');
  await X.decline({ carrier: B.c, identity: B.identity, id: r11.id });
  // A group's file: one transfer per member paired with; one reached only through the creator: unpaired.
  const gf = await X.prepare({ carrier: A.c, identity: A.identity, path: file('g.bin', seeded('g', 5000)) });
  const fan = await X.fanOut({ carrier: A.c, identity: A.identity, members: [{ did: B.did, name: 'bob', contact: true }, { did: 'did:sigelo:zCarol', name: 'carol', contact: false }], f: gf, group: 'ab'.repeat(16) });
  ok(fan.sent.length === 1 && fan.sent[0].did === B.did && fan.unpaired.length === 1 && fan.unpaired[0].name === 'carol' && fan.failed.length === 0, 'fanOut: bob sent, carol unpaired', JSON.stringify(fan));
  ok(A.rec('out', fan.sent[0].id)?.group === 'ab'.repeat(16) && A.rec('out', fan.sent[0].id)?.sha256 === gf.whole, 'the record names the group and the one hash');
  ok(await until(() => B.rec('in', fan.sent[0].id)?.state === 'done', 120000), 'and bob\'s copy lands by the rule (under 1 MB)');
  X.settings({ identity: B.identity, patch: { auto_mb: 0 } });

  // No path: direct off on the receiver, no Tor: no_path, the free refusal's words.
  X.setDirect({ carrier: B.c, identity: B.identity, contact: 'alice', on: false });
  X.settings({ identity: B.identity, patch: { tor: false } });
  const cap6 = 'over the relay, said with it', alb6 = 'cd34'.repeat(4), np6 = seeded('np', 10);
  const r6 = await X.sendTo({ carrier: A.c, identity: A.identity, to: 'bob', f: await X.prepare({ carrier: A.c, identity: A.identity, path: file('np.bin', np6) }), caption: cap6, album: alb6 });
  await until(() => B.rec('in', r6.id)?.state === 'asked');
  X.accept({ carrier: B.c, identity: B.identity, id: r6.id }); B.e.kick();
  const np = () => B.events.find((e) => e.what === 'failed' && e.id === r6.id && e.reason === 'no_path');
  ok(await until(() => np() && A.events.some((e) => e.what === 'failed' && e.id === r6.id && e.reason === 'no_path')), 'direct off and no Tor: no_path on both sides');
  ok(/No direct path to alice .* and no Tor\. Up to 8 MiB: send-file/.test(np()?.detail ?? ''), 'the refusal names send-file', np()?.detail);
  // (0.1.19) An own contact, under 8 MiB: the sender then sends it over the relay lane by itself; the receiver's record relayed.
  ok(await until(() => A.rec('out', r6.id)?.path_used === 'relay' && B.rec('in', r6.id)?.state === 'relayed'), 'and it goes over the relay lane: done via relay, the receiver\'s record relayed', JSON.stringify([A.rec('out', r6.id), B.rec('in', r6.id)]));
  const sha6 = createHash('sha256').update(np6).digest('hex');
  let box6 = [];
  ok(await until(async () => { box6 = (await B.c.inbox()).messages.filter((m) => m.type === 'file' && m.sha256 === sha6); return box6.length > 0; }) && box6.length === 1
    && box6[0].caption === cap6 && box6[0].album === alb6 && box6[0].transfer === undefined && B.rec('in', r6.id)?.caption === cap6,
  'relay lane (sigelo-file/0, no caption of its own): the inbox file item carries the manifest\'s caption and album, as the direct lane\'s', JSON.stringify(box6));
  X.settings({ identity: B.identity, patch: { tor: true } });

  // ============================================================ Tor, against a fake tor (or a real one: SIGELO_TEST_TOR)
  // The fake speaks tor's own login (SAFECOOKIE: it proves it holds the cookie first) and, as tor does, removes an onion made
  // without Detach when the control connection that made it closes.
  const cookieFile = join(dir, 'control_auth_cookie');
  writeFileSync(cookieFile, randomBytes(32), { mode: 0o600 });
  const fake = await fakeTor({ methods: 'COOKIE,SAFECOOKIE', cookieFile });
  // SIGELO_TEST_TOR=<control host:port>,<socks host:port> with SIGELO_TOR_COOKIE: the flows below run through that real tor
  // (its network: a new onion takes up to a minute to be reachable); the fake's log checks are skipped then.
  const real = process.env.SIGELO_TEST_TOR ? { ...X.torConfig({ SIGELO_TOR: process.env.SIGELO_TEST_TOR, SIGELO_TOR_COOKIE: process.env.SIGELO_TOR_COOKIE }) } : null;
  const torCfg = real ?? { control: ['127.0.0.1', fake.control], socks: ['127.0.0.1', fake.socks], password: null, cookie: cookieFile };
  if (real) console.log(`the Tor flows run through the real tor at ${real.control.join(':')}`);
  for (const x of [A, B]) { await x.e.close(); x.newEngine({ tor: torCfg, ...(real && { torConnectMs: 180000 }) }); }
  ok(JSON.stringify(await X.torCaps(torCfg)) === '{"serve":true,"connect":true}', 'torCaps: the fake tor (SAFECOOKIE, SIGELO_TOR_COOKIE) serves and connects');
  ok(real !== null || fake.log.some((l) => /^AUTHCHALLENGE SAFECOOKIE [0-9a-f]{64}$/.test(l)) && !fake.log.some((l) => l.includes(readFileSync(cookieFile).toString('hex'))), 'SAFECOOKIE: a challenge, the cookie itself never sent');
  {
    // T-1: a process in tor's place names another file as the cookie (an identity file here): never read, nothing of it sent.
    const pretend = join(dir, 'pretend.local.json');
    writeFileSync(pretend, JSON.stringify({ secret: 'deadbeef'.repeat(8) }));
    const bad = await fakeTor({ methods: 'COOKIE,SAFECOOKIE', cookieFile: pretend, liar: true });
    const badCfg = { control: ['127.0.0.1', bad.control], socks: ['127.0.0.1', 1], password: null, cookie: null };
    const said = await X.torControl(badCfg).then((c) => { c.close(); return 'logged in'; }, (e) => e.message);
    ok(said.includes('outside tor\'s data folders') && !bad.log.some((l) => /^AUTH/.test(l)), 'a COOKIEFILE outside tor\'s data folders: not read, no login sent', `${said} | ${bad.log.join(' | ')}`);
    ok(X.torCookie({ cookie: null }, cookieFile, [dir]).cookie?.length === 32 && X.torCookie({ cookie: null }, pretend, [dir]).cookie === null,
      'under a tor data folder: a 32-byte cookie read; any other length refused');
    await bad.close();
    // Only plain COOKIE offered (its bytes would go to whoever listens): refused, even with the right cookie configured.
    const plain = await fakeTor({ methods: 'COOKIE', cookieFile });
    const said2 = await X.torControl({ ...badCfg, control: ['127.0.0.1', plain.control], cookie: cookieFile }).then((c) => { c.close(); return 'logged in'; }, (e) => e.message);
    ok(/cannot authenticate/.test(said2) && !plain.log.some((l) => /^AUTHENTICATE/.test(l)), 'plain COOKIE only: refused, the cookie never sent', said2);
    await plain.close();
    // SAFECOOKIE from a port that does not hold the cookie: its proof fails, nothing sent after the challenge.
    const wrong = await fakeTor({ methods: 'SAFECOOKIE', cookieFile, wrongHash: true });
    const said3 = await X.torControl({ ...badCfg, control: ['127.0.0.1', wrong.control], cookie: cookieFile }).then((c) => { c.close(); return 'logged in'; }, (e) => e.message);
    ok(/did not prove it holds the cookie/.test(said3) && !wrong.log.some((l) => /^AUTHENTICATE/.test(l)), 'a port that cannot prove the cookie: refused before AUTHENTICATE', said3);
    await wrong.close();
  }
  ok(JSON.stringify(await X.torCaps({ control: ['127.0.0.1', 1], socks: ['127.0.0.1', 1], password: null })) === '{"serve":false,"connect":false}', 'torCaps: no daemon: off');
  const tf = seeded('tor', 5 * CHUNK + 9), r7 = await send(file('tor.bin', tf));
  await until(() => B.rec('in', r7.id)?.state === 'asked');
  X.accept({ carrier: B.c, identity: B.identity, id: r7.id }); B.e.kick();   // direct is off at bob: Tor
  ok(await until(() => B.rec('in', r7.id)?.state === 'done', real ? 400000 : 120000), 'direct off at the receiver: over Tor, done', JSON.stringify(B.rec('in', r7.id)));
  ok(B.rec('in', r7.id)?.sealed === true, 'over Tor, sealed too (the token first, in clear, then sealed frames)');
  ok(B.rec('in', r7.id)?.path_used === 'tor' && createHash('sha256').update(readFileSync(B.rec('in', r7.id)?.saved ?? '/nonexistent/not-landed')).digest('hex') === createHash('sha256').update(tf).digest('hex'), 'the file came over the onion stream, whole');
  if (!real) ok(fake.log.some((l) => /^ADD_ONION NEW:ED25519-V3 Flags=DiscardPK,Detach,V3Auth Port=\d+,127\.0\.0\.1:\d+ ClientAuthV3=[A-Z2-7]{52}$/.test(l)), 'ADD_ONION: a fresh key discarded, detached (it outlives the control connection, as tor needs), client authorization', fake.log.join(' | '));
  if (!real) ok(fake.log.some((l) => /^ONION_CLIENT_AUTH_ADD [a-z2-7]{56} x25519:/.test(l)) && fake.authOk > 0, 'the connector adds the client key, and it is the service\'s');
  if (!real) ok(await until(() => fake.log.some((l) => l.startsWith('DEL_ONION '))), 'DEL_ONION when done');
  if (!real) ok(fake.wrongToken === 0, 'the stream proved its token');
  // A stream without the token: closed, nothing served (the fake's SOCKS port makes that stranger).
  fake.stranger = !real;
  X.setDirect({ carrier: B.c, identity: B.identity, contact: 'alice', on: true });
  const r8 = await send(file('via.bin', seeded('via', 2 * CHUNK)), { via: 'tor' });
  await until(() => B.rec('in', r8.id)?.state === 'asked');
  X.accept({ carrier: B.c, identity: B.identity, id: r8.id }); B.e.kick();
  ok(await until(() => B.rec('in', r8.id)?.state === 'done', real ? 400000 : 120000), '--via tor with direct on: Tor all the same, done', JSON.stringify(B.rec('in', r8.id)));
  ok(B.rec('in', r8.id)?.path_used === 'tor', 'via tor: never direct');
  if (!real) ok(fake.strangerClosed === true, 'a connection to the onion without the token is closed');
  await fake.close();
} finally {
  await A.e?.close().catch(() => {}); await B.e?.close().catch(() => {});
  await A.c.stop().catch(() => {}); await B.c.stop().catch(() => {});
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
}

/**
 * A fake tor: a control port (PROTOCOLINFO with METHODS (NULL, or COOKIE/SAFECOOKIE with its COOKIEFILE), AUTHCHALLENGE
 * (SAFECOOKIE, tor's HMACs), AUTHENTICATE, ADD_ONION (an onion without Detach removed when its connection closes), DEL_ONION,
 * ONION_CLIENT_AUTH_ADD, ONION_CLIENT_AUTH_REMOVE) and a SOCKS5 port that connects <service>.onion:port to
 * the target ADD_ONION named, once the client key that matches the service's ClientAuthV3 was added.
 */
async function fakeTor({ methods = 'NULL', cookieFile = null, wrongHash = false, liar = false } = {}) {
  const services = new Map(), auth = new Map(), log = [];
  const t = { log, authOk: 0, wrongToken: 0, stranger: false, strangerClosed: false };
  const control = net.createServer((s) => {
    let buf = '', authed = methods === 'NULL', challenge = null;
    const mine = new Set();
    // tor's rule: an onion made without Detach goes with the control connection that made it.
    s.on('close', () => { for (const id of mine) services.delete(id); });
    s.on('error', () => {});
    s.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        log.push(line);
        const [cmd] = line.split(' ');
        const H = (k, m) => createHmac('sha256', `Tor safe cookie authentication ${k} hash`).update(m).digest('hex');
        if (cmd === 'PROTOCOLINFO') s.write(`250-PROTOCOLINFO 1\r\n250-AUTH METHODS=${methods}${cookieFile ? ` COOKIEFILE="${cookieFile}"` : ''}\r\n250-VERSION Tor="0.4.8.0"\r\n250 OK\r\n`);
        else if (cmd === 'AUTHCHALLENGE') {
          // A liar does not hold the cookie it named; a real tor answers HMAC(cookie | client nonce | server nonce).
          const cn = Buffer.from(line.split(' ')[2] ?? '', 'hex'), sn = randomBytes(32), cookie = liar ? randomBytes(32) : readFileSync(cookieFile);
          challenge = Buffer.concat([cookie, cn, sn]);
          s.write(`250 AUTHCHALLENGE SERVERHASH=${wrongHash ? 'ab'.repeat(32) : H('server-to-controller', challenge)} SERVERNONCE=${sn.toString('hex')}\r\n`);
        } else if (cmd === 'AUTHENTICATE') {
          const arg = line.split(' ')[1] ?? '';
          authed = methods === 'NULL' || (challenge !== null && arg === H('controller-to-server', challenge)) || (methods.split(',').includes('COOKIE') && cookieFile && arg === readFileSync(cookieFile).toString('hex'));
          s.write(authed ? '250 OK\r\n' : '515 Authentication failed\r\n');
        } else if (!authed && cmd !== 'QUIT') s.write('514 Authentication required.\r\n');
        else if (cmd === 'ADD_ONION') {
          const port = /Port=(\d+),127\.0\.0\.1:(\d+)/.exec(line), key = /ClientAuthV3=([A-Z2-7]+)/.exec(line)?.[1] ?? null;
          const id = createHash('sha256').update(line + Math.random()).digest('hex').replace(/[^a-z2-7]/g, '').padEnd(56, 'a').slice(0, 56).replace(/[0189]/g, 'q');
          services.set(id, { virt: Number(port[1]), local: Number(port[2]), key, at: Date.now() });
          if (!/Flags=[A-Za-z,]*\bDetach\b/.test(line)) mine.add(id);
          s.write(`250-ServiceID=${id}\r\n250 OK\r\n`);
        } else if (cmd === 'DEL_ONION') { services.delete(line.split(' ')[1]); s.write('250 OK\r\n'); }
        else if (cmd === 'ONION_CLIENT_AUTH_ADD') { const [, id, k] = line.split(' '); auth.set(id, k.replace(/^x25519:/, '')); s.write('250 OK\r\n'); }
        else if (cmd === 'ONION_CLIENT_AUTH_REMOVE') { auth.delete(line.split(' ')[1]); s.write('250 OK\r\n'); }
        else if (cmd === 'QUIT') s.end('250 closing connection\r\n');
        else s.write('510 Unrecognized command\r\n');
      }
    });
  });
  const socks = net.createServer((s) => {
    s.on('error', () => {});
    let stage = 0, buf = Buffer.alloc(0);
    s.on('data', function on(d) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 3) { buf = buf.subarray(3); stage = 1; s.write(Buffer.from([5, 0])); }
      if (stage === 1 && buf.length >= 5 && buf.length >= 5 + buf[4] + 2) {
        const host = buf.subarray(5, 5 + buf[4]).toString(), port = buf.readUInt16BE(5 + buf[4]), rest = buf.subarray(7 + buf[4]);
        const id = host.replace(/\.onion$/, ''), sv = services.get(id);
        // Published after a second, as a real onion takes its time; client auth checked.
        const okAuth = sv && (!sv.key || (auth.has(id) && X.clientPub(auth.get(id)) === sv.key));
        if (sv && okAuth) t.authOk++;
        if (!sv || sv.virt !== port || !okAuth || Date.now() - sv.at < 1000) { s.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        s.off('data', on);
        const up = net.connect(sv.local, '127.0.0.1', () => {
          s.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          if (rest.length) up.write(rest);
          s.pipe(up); up.pipe(s);
          if (t.stranger) {
            // A second connection to the same service without the token: it must be closed.
            t.stranger = false;
            const x = net.connect(sv.local, '127.0.0.1', () => { x.write(Buffer.from([0, 0, 0, 33, 5, ...new Uint8Array(32)])); });
            x.on('close', () => { t.strangerClosed = true; }); x.on('error', () => {});
          }
        });
        up.on('error', () => s.destroy());
        stage = 2;
      }
    });
  });
  await new Promise((r) => control.listen(0, '127.0.0.1', r));
  await new Promise((r) => socks.listen(0, '127.0.0.1', r));
  return Object.assign(t, { control: control.address().port, socks: socks.address().port, close: () => { control.close(); socks.close(); } });
}

report();
console.log(`ALL PASS (${count})`);
