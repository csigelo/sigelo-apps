// SPDX-License-Identifier: AGPL-3.0-only
// Transfers in a page that holds its own identity (the phone app, apps/agent/TRANSFER.md "The phone app"): the io of
// transfer-engine.mjs over the platform's files (the records, the chunk bitmaps and lists: small) and
// the shell's big-file bridge (the bytes: never in the page's storage, never a Blob held whole).
//
//   const io = webIo({ files, big, base, profile })   files: the platform's (sync read/write/remove);
//                                                     big: platform.big (below); base: 'app/me.local'
//   const X = webTransfers(io)                        the verbs with { carrier } as transfer-node.mjs's take them
//
// big (apps/web/platform-android.mjs, SigeloBridge "big-*"): every call names this profile.
//   pick({images}) → { doc, name, size, mtime } | null  the system's document picker (images: pictures only); the grant kept (a resume after a restart reads it)
//   hash(doc) → { size, mtime, sha256, hashes }      in the shell (each 1 MiB chunk and the whole), hashes: bytes
//   stat(doc) → { size, mtime }                      read(doc, offset, length, { size, mtime }) → bytes (a range; file_changed when either moved)
//   write(part, offset, bytes); flush(part); sha256(part) → hex; drop(part); free() → bytes
//   keep(part, name) → { doc, … }                     the partial kept as a file of the app's own (files/photos), a doc: where a
//                                                    file received lands (never Downloads: Save to gallery or Save to Downloads only)
// part: the transfer id. Partials live in the app's private storage, then the file received stays there as a doc.
import { CHUNK, chunkLength } from './transfer.mjs';
import { fail } from './kdf.mjs';
import * as E from './transfer-engine.mjs';
import * as M from './metadata.mjs';

const docReader = (big, doc, s) => ({ size: s.size, read: (o, n) => big.read(doc, o, Math.max(0, Math.min(n, s.size - o)), s) });
const PIECE = 512 * 1024;
/** A doc's metadata removed into a new doc (metadata.mjs clean, written in pieces of 512 KiB) → { meta, doc | null }. */
async function cleanDoc(big, doc, name) {
  const s = await big.stat(doc), part = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
  let at = 0, buf = [], n = 0, wrote = false;
  const flush = async () => {
    if (!n) return;
    const b = new Uint8Array(n);
    let o = 0;
    for (const x of buf) { b.set(x, o); o += x.length; }
    await big.write(part, at, b); at += b.length; buf = []; n = 0; wrote = true;
  };
  try {
    const x = await M.clean(docReader(big, doc, s), async (b) => {
      for (let o = 0; o < b.length; o += PIECE) { const p = b.slice(o, o + PIECE); if (n + p.length > PIECE) await flush(); buf.push(p); n += p.length; }
    }, { name });
    await flush();
    const meta = { kind: x.kind, state: x.state, found: x.found, partial: x.partial };
    if (!wrote) return { meta, doc: null };
    await big.flush(part);
    const kept = await big.keep(part, typeof name === 'string' && name !== '' ? name : `file.${x.kind ?? 'bin'}`);
    return { meta, doc: kept.doc };
  } catch (e) { if (wrote) { try { await big.drop(part); } catch {} } throw e; }
}

const enc = new TextEncoder(), dec = new TextDecoder();
/** A record's `saved` for a file received on the phone: the app's own doc, never a path or a content URI. */
export const DOC = 'doc:';
/** The doc a `saved` names (a file received kept by the app), else null (a path, a content URI of before). */
export const docOfSaved = (saved) => (typeof saved === 'string' && saved.startsWith(DOC) && saved.length > DOC.length ? saved.slice(DOC.length) : null);

export function webIo({ files, big, base = 'app/me.local', flushEach = 1 }) {
  const file = `${base}.transfers.json`, dir = `${base}.files/.transfer/`;
  let freeBytes = Infinity;
  const refresh = () => { void big.free().then((n) => { if (Number.isFinite(n)) freeBytes = n; }, () => {}); };
  refresh();
  return {
    flushEach,
    lock: (fn) => fn(),   // one owner per identity (platform.owner): this page alone writes it
    read: () => { const b = files.read(file); return b === null ? null : dec.decode(b); },
    write: (text) => files.write(file, enc.encode(text)),
    have: {
      read: (id) => files.read(`${dir}${id}.have`),
      write: (id, bits) => { if (bits === null) files.remove(`${dir}${id}.have`); else files.write(`${dir}${id}.have`, Uint8Array.from(bits)); },
    },
    list: {
      read: (id, side) => files.read(`${dir}${id}.${side}.list`),
      write: (id, side, bytes) => files.write(`${dir}${id}.${side}.list`, Uint8Array.from(bytes)),
      drop: (id, side) => files.remove(`${dir}${id}.${side}.list`),
    },
    part: {
      async open(id) {
        return { write: (b, pos) => big.write(id, pos, b), flush: () => big.flush(id), close: async () => { refresh(); } };
      },
      drop: (id) => { void big.drop(id).catch(() => {}); },
      sha256: (id) => big.sha256(id),
    },
    free: () => { refresh(); return freeBytes; },
    // A file received, whole and checked: kept privately by the app (saved: `doc:<doc>`, read, opened and let go by its doc);
    // the gallery or Downloads only by the operator's Save to gallery or Save to Downloads (apps/web/boot.mjs saveFile).
    async land(r) { const x = await big.keep(r.id, r.name); refresh(); return `${DOC}${x.doc}`; },
    // clean (transfer-engine.mjs prepare): the doc's metadata removed into a new doc of the app's own (a partial written
    // through the bridge, kept under name), which is then hashed and sent; replaced: the doc picked, let go by the caller once
    // sent. Nothing to remove: the doc itself. meta: what was found ({ kind, state, found, partial }).
    async prepare({ doc, clean = false, name }) {
      if (typeof doc !== 'string' || doc === '') fail('usage', 'doc: a file picked on this phone');
      let meta, src = doc;
      if (clean) { const x = await cleanDoc(big, doc, name); meta = x.meta; if (x.doc) src = x.doc; }
      const h = await big.hash(src);
      return { file: src, name: h.name, size: h.size, mtimeMs: h.mtime, hashes: h.hashes, whole: h.sha256, ...(meta && { meta }), ...(src !== doc && { replaced: doc }) };
    },
    /** What removal would take out of a doc (the attachment strip's line) → { kind, state, found, partial }. */
    async inspect({ doc, name }) { const s = await big.stat(doc); return M.inspect(docReader(big, doc, s), { name }); },
    async changed(r) { try { const s = await big.stat(r.file); return s.size !== r.size || s.mtime !== r.mtimeMs; } catch { return true; } },
    async source(r) {
      return {
        read: (i) => big.read(r.file, i * CHUNK, chunkLength(r.size, i), { size: r.size, mtime: r.mtimeMs }),
        close: async () => {},
      };
    },
    tor: null,   // no Tor on the phone (a later build: Orbot's SOCKS port)
  };
}

/** The verbs over io, taking what transfer-node.mjs's take (identity is ignored: the io names the files). */
export function webTransfers(io, { compared = () => false, rtc = null } = {}) {
  const w = (f) => (o) => f({ ...o, io });
  return {
    io,
    send: w(E.send), accept: w(E.accept), resume: w(E.resume), retry: w(E.retry), decline: w(E.decline), cancel: w(E.cancel), forget: w(E.forget),
    list: w(E.list), setDirect: w(E.setDirect), setRoute: w(E.setRoute), setAuto: w(E.setAuto), settings: ({ patch, now } = {}) => E.settings({ io, patch, ...(now !== undefined && { now }) }),
    prepare: w(E.prepare), sendTo: w(E.sendTo), fanOut: w(E.fanOut), contactOf: E.contactOf, trustOf: E.trustOf,
    inspectMeta: ({ doc, name }) => io.inspect({ doc, name }),
    intake: ({ carrier }) => E.intake({ carrier, io, compared }),
    torCaps: async () => ({ serve: false, connect: false }), torConfig: () => null,
    loadRtc: async () => rtc,
    Engine: E.Engine,
  };
}
