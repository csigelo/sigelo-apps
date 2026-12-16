// SPDX-License-Identifier: AGPL-3.0-only
// Second audit, host #5: the thoughts switch set in a topic was kept host-wide (base.saveThoughts), so General's (and every new
// topic's) session started with it after a close or restart: a topic's setting leaking into General. Now per topic (its entry).
//   node apps/agent/test-audit2-host-4.ts
import { done, ok } from './test-helpers.ts';
import * as T from './sigelo-agent-topics.ts';
import * as H from './sigelo-agent-host.ts';

const sdk: H.Sdk = { query({ prompt }) {
  const it = prompt[Symbol.asyncIterator]();
  async function* run(): AsyncGenerator<H.SdkMsg> { for (;;) { const r = await it.next(); if (r.done) return; yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's1' } as H.SdkMsg; } }
  return Object.assign(run(), { close() { void it.return?.(undefined); } });
} };
H.setSdk(sdk);
let thoughtsKept = false;
const caps: { c: H.Caps; topic: string | null }[] = [];
const table = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 5, memory_floor_mb: 0, idle_minutes: 30 } });
const mk = () => T.topicHost({ make: H.hostCore, base: { sdk, name: 'Claude', folders: process.cwd(), backoff: [10, 20], upMs: 50, thoughtsOn: () => thoughtsKept, saveThoughts: (on: boolean) => { thoughtsKept = on; } } as never,
  general: { cwd: process.cwd(), progressOn: 'detailed' }, table, tickMs: 3_600_000, log: () => {}, tell: async () => {}, caps: async (c, topic) => { caps.push({ c, topic }); } });
const h = mk();
h.card({ do: 'new', id: 'aaaaaa', name: 'x' });
h.input('hi', 'm1', null, null, false, 'aaaaaa');
await new Promise((y) => setTimeout(y, 300));
console.log('set thoughts on in topic aaaaaa:', h.setting({ key: 'thoughts', value: 'on', topic: 'aaaaaa' }));
await new Promise((y) => setTimeout(y, 200));
await h.close();
caps.length = 0;
const h2 = mk();
h2.setting({ ask: 'caps' });
h2.setting({ ask: 'caps', topic: 'aaaaaa' });
await new Promise((y) => setTimeout(y, 500));
const g = caps.filter((x) => x.topic === null).at(-1)?.c.fields.find((f) => f.key === 'thoughts');
console.log('kept host-wide:', thoughtsKept, "General's thoughts field after restart:", JSON.stringify(g));
ok('#4 a topic\'s thoughts switch never changes General\'s', g?.value !== 'on', JSON.stringify(g));
const a = caps.filter((x) => x.topic === 'aaaaaa').at(-1)?.c.fields.find((f) => f.key === 'thoughts');
ok('…and the topic keeps its own (on) across the restart', a?.value === 'on', JSON.stringify(a));
await h2.close();
done(import.meta.filename);
