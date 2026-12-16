// SPDX-License-Identifier: AGPL-3.0-only
// Second audit, host #4: a turn with steps shown, its session closed under it (the topic deleted; the host stopped): the closing
// record {end: 1, x: 1} is sent (it was not: the app's row ran on).
//   node apps/agent/test-audit2-host-3.ts
import { done, ok } from './test-helpers.ts';
import * as T from './sigelo-agent-topics.ts';
import * as H from './sigelo-agent-host.ts';

const sdk: H.Sdk = { query({ prompt }) {
  const it = prompt[Symbol.asyncIterator]();
  let stop: () => void = () => {};
  async function* run(): AsyncGenerator<H.SdkMsg> {
    for (;;) {
      const r = await it.next(); if (r.done) return;
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { content: [{ type: 'tool_use', id: `t${Math.random()}`, name: 'Bash', input: { command: 'make test' } }] } } as H.SdkMsg;
      await new Promise<void>((y) => { stop = y; });   // hangs until closed
      return;
    }
  }
  return Object.assign(run(), { close() { stop(); void it.return?.(undefined); } });
} };
H.setSdk(sdk);
const objs: { c: Record<string, unknown>; topic: string | null }[] = [];
const table = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 5, memory_floor_mb: 0, idle_minutes: 30 } });
const mk = () => T.topicHost({ make: H.hostCore, base: { sdk, name: 'Claude', folders: process.cwd(), backoff: [10, 20], upMs: 50, steps: () => true, folds: () => true, progress: [0, 8, 60_000] } as never,
  general: { cwd: process.cwd() }, table, tickMs: 3_600_000, log: () => {}, tell: async () => {}, tellObj: async (c, l, topic) => { if (l === 'progress') objs.push({ c, topic }); } });
const until = async (f: () => boolean, ms = 5000): Promise<boolean> => { const e = Date.now() + ms; while (!f() && Date.now() < e) await new Promise((r) => setTimeout(r, 20)); return f(); };
const h = mk();
h.card({ do: 'new', id: 'aaaaaa', name: 'x' });
console.log('in topic:', h.input('go', 'm1', null, null, false, 'aaaaaa'));
await until(() => objs.some((o) => o.topic === 'aaaaaa'));
console.log('step sent:', JSON.stringify(objs));
h.card({ do: 'delete', id: 'aaaaaa' });
await new Promise((y) => setTimeout(y, 500));
const endA = objs.find((o) => o.topic === 'aaaaaa' && o.c['end'] === 1);
ok('#3a topic deleted mid-turn: its run gets a closing record', endA !== undefined, JSON.stringify(objs));
console.log('in General:', h.input('go', 'm2', null, null, false, null));
await until(() => objs.some((o) => o.topic === null));
await h.close();
await new Promise((y) => setTimeout(y, 300));
const endG = objs.find((o) => o.topic === null && o.c['end'] === 1);
ok('#3b host stopped mid-turn: the run gets a closing record', endG !== undefined, JSON.stringify(objs.filter((o) => o.topic === null)));
done(import.meta.filename);
