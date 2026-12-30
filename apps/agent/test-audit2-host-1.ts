// SPDX-License-Identifier: AGPL-3.0-only
// Second audit, host #1 and #2: a waiting topic's held message, once pumped into its session and ANSWERED, kept its spool file
// (done never called: the Turn got `mark`, not `id`); and between dequeue and answer its id was already gone from the table (a
// crash lost it). Now: the spool file goes with the answer, the id stays in the table until then, a new host replays it.
//   node apps/agent/test-audit2-host-1.ts
import { done, ok } from './test-helpers.ts';
import * as T from './sigelo-agent-topics.ts';
import * as H from './sigelo-agent-host.ts';

const release: (() => void)[] = [];
const answered: string[] = [];
const sdk: H.Sdk = { query({ prompt }) {
  const it = prompt[Symbol.asyncIterator]();
  async function* run(): AsyncGenerator<H.SdkMsg> {
    for (;;) {
      const r = await it.next(); if (r.done) return;
      const t = r.value.message.content;
      if (t.includes('slow') && release.length < 1) await new Promise<void>((y) => { release.push(y); });
      answered.push(t);
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { content: [{ type: 'text', text: `echo: ${t}` }] } } as H.SdkMsg;
      yield { type: 'result', subtype: 'success', is_error: false, result: '', session_id: 's1' } as H.SdkMsg;
    }
  }
  return Object.assign(run(), { close() { void it.return?.(undefined); } });
} };
H.setSdk(sdk);
const spool = new Map<string, string>(), doneIds: string[] = [];
const kept = (): H.Kept => { const held: string[] = []; return {
  hold(_t, id) { if (id !== undefined && !held.includes(id)) held.push(id); },
  list: () => held.filter((id) => spool.has(id)).map((id) => ({ id, text: spool.get(id)!, at: Date.now() })),
  done(id) { doneIds.push(id); spool.delete(id); const i = held.indexOf(id); if (i >= 0) held.splice(i, 1); }, forget() { held.length = 0; },
}; };
const said: string[] = [];
const table = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 1, memory_floor_mb: 0, idle_minutes: 30 } });
const mk = () => T.topicHost({ make: H.hostCore, base: { sdk, name: 'Claude', folders: process.cwd(), backoff: [10, 20], upMs: 50 } as never, general: { cwd: process.cwd() }, table, tickMs: 3_600_000, kept,
  log: () => {}, tell: async (t, _l, topic) => { said.push(`${topic ?? 'G'}: ${t}`); } });
const until = async (f: () => boolean, ms = 5000): Promise<boolean> => { const e = Date.now() + ms; while (!f() && Date.now() < e) await new Promise((r) => setTimeout(r, 20)); return f(); };
const route = (h: T.Topics, text: string, id: string, topic: string | null) => { const r = h.input(text, id, null, null, false, topic); if (r === 'held') spool.set(id, text); return r; };

const h = mk();
await new Promise((y) => setTimeout(y, 100));
console.log('r1', route(h, 'hello fast', 'm1', 'aaaaaa'), 'spool', [...spool.keys()]);
h.setting({ key: 'sessions_max', value: '2' });
await until(() => answered.includes('hello fast'));
await new Promise((y) => setTimeout(y, 200));
console.log('answered', answered, 'done() ids', doneIds, 'spool after the answer', [...spool.keys()]);
ok('#1a a held message answered in its topic: its spool file removed (done)', !spool.has('m1'), JSON.stringify({ spool: [...spool.keys()], doneIds }));
// Crash window: topic aaaaaa kept running, ceiling 2 reached; a slow held message in bbbbbb, pumped, not yet answered.
h.setting({ key: 'keep', value: 'on', topic: 'aaaaaa' });
console.log('r2', route(h, 'please slow', 'm2', 'bbbbbb'), 'r3', route(h, 'second', 'm3', 'bbbbbb'), 'held', JSON.stringify(table.get().topics['bbbbbb']?.held));
h.setting({ key: 'sessions_max', value: '3' });
await new Promise((y) => setTimeout(y, 300));
console.log('turn in flight; table held =', JSON.stringify(table.get().topics['bbbbbb']?.held), 'answered', answered, 'spool', [...spool.keys()]);
ok('#1b while the pumped message is still unanswered its id is still in the table (a crash would replay it)', (table.get().topics['bbbbbb']?.held ?? []).includes('m2'), JSON.stringify(table.get().topics['bbbbbb']));
// The crash: a new host on the same table and spool, the old one never closed.
const answeredBefore = answered.length;
const h2 = mk();
await until(() => answered.length >= answeredBefore + 1);   // the two held messages replay as one turn (waiting plain messages are merged)
console.log('after the crash: waiting', h2.waiting(), 'live', h2.live(), 'answered since', answered.slice(answeredBefore));
ok('#1c a new host on the same table replays both held messages, answers them, empties the spool and the table', answered.slice(answeredBefore).join() === 'please slow\n\nsecond'
  && await until(() => spool.size === 0 && table.get().topics['bbbbbb']?.held === undefined), JSON.stringify([answered, [...spool.keys()], table.get().topics['bbbbbb']]));
await h2.close();
for (const r of release) r();
await h.close();
done(import.meta.filename);
