// SPDX-License-Identifier: AGPL-3.0-only
// Metadata removal (metadata.mjs clean) in a Worker, off the page's thread (transfer-web.mjs cleanDoc). Only the page's
// thread holds the shell's bridge, so the page reads the file and writes the cleaned copy; this side walks it (the scan of a
// JPEG's picture data for its next marker, the boxes of an MP4, a PDF's objects) and hands each piece over.
//
// The protocol: { ready: true } once loaded. Asked { clean: { size, name } }, it asks { read: [id, offset, length] } (answered
// { got: id, bytes }) and { write: [id, bytes] } (answered { got: id }: the next piece waits for it), then says
// { done: { kind, state, found, partial, size? } } or { error: { message, check? } }. One file a worker: the page ends it
// (terminate). A module worker gets no import map: imports are by path.
import { clean } from './metadata.mjs';

/** The worker's side: post(message, transfer?) to the page; → answer(data) for each message the page sends. */
export function serve(post) {
  let seq = 0, busy = false;
  const waits = new Map();
  const ask = (kind, args, transfer) => new Promise((ok) => { const id = ++seq; waits.set(id, ok); post({ [kind]: [id, ...args] }, transfer); });
  return async (d) => {
    if (d && d.got !== undefined) { const w = waits.get(d.got); waits.delete(d.got); w?.(d); return; }
    if (!d?.clean || busy) return;
    busy = true;
    const size = Number(d.clean.size), name = typeof d.clean.name === 'string' ? d.clean.name : '';
    const reader = { size, read: async (o, n) => { const x = await ask('read', [o, n]); if (x.error) throw Object.assign(new Error(x.error.message), x.error.check ? { check: x.error.check } : {}); return x.bytes; } };
    try {
      const x = await clean(reader, async (b) => { const c = Uint8Array.from(b); await ask('write', [c], [c.buffer]); }, { name });
      post({ done: x });
    } catch (e) { post({ error: { message: String(e?.message ?? e), ...(typeof e?.check === 'string' && { check: e.check }) } }); }
  };
}

// In a Worker (not in a page, not in Node): answer the page.
if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
  const answer = serve((m, transfer) => globalThis.postMessage(m, transfer ?? []));
  globalThis.onmessage = (e) => { void answer(e.data); };
  globalThis.postMessage({ ready: true });
}
