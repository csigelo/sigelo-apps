// SPDX-License-Identifier: AGPL-3.0-only
// Final audit #2: a message to a topic that WAITS for a session (the ceiling reached, nothing closable; or arriving once the host
// stops) lived only in the topicHost's in-memory queue: the route took it (`return r !== 'held'`), a restart lost it. Now input()
// returns 'held' (the watcher spools it), its id is kept in the table entry, and the next start reads it back from the spool.
//   node apps/agent/test-topics-wait.ts
import { done, ok } from './test-helpers.ts';
import * as T from './sigelo-agent-topics.ts';
import type { Core, CoreOptions, Kept } from './sigelo-agent-host.ts';

// A stand-in session: never idle (a turn runs), records every input; the SDK is never loaded.
const inputs: { text: string; id?: string; quote?: string | null; key?: string | null; agent?: boolean }[] = [], keptOf: (Kept | undefined)[] = [];
const stub = (o: CoreOptions): Core => (keptOf.push(o.kept), {
  input(text, id, quote, key, agent) { inputs.push({ text, id, quote, key, agent }); return 'turn'; },
  data: () => 'turn', notice: async () => {}, sessions: () => 1, down: () => null, setting: () => 'now', name: () => 'Claude', caps: () => null,
  dirsReq: () => 'answered', sessionReq: () => 'set', loginReq: () => 'refused', linkNotices() {}, idle: () => false, codes: () => [], approve: async () => null, cancelTask: () => 'none', close: async () => {},
});
// The spool as the watcher keeps it: what the route did not take (returned 'held') is written there by id; a Kept reads it by id.
const spool = new Map<string, string>();
const kept = (): Kept => { const held: string[] = []; return {
  hold(_t, id) { if (id !== undefined && !held.includes(id)) held.push(id); },
  list: () => held.filter((id) => spool.has(id)).map((id) => ({ id, text: spool.get(id)!, at: Date.now() })),
  done(id) { spool.delete(id); }, forget() { held.length = 0; },
}; };
const route = (h: T.Topics, text: string, id: string, topic: string | null): ReturnType<Core['input']> => { const r = h.input(text, id, null, null, false, topic); if (r === 'held') spool.set(id, text); return r; };
const said: { t: string; topic: string | null }[] = [];
const table = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 1, memory_floor_mb: 0, idle_minutes: 30 } });
const mk = () => T.topicHost({ make: stub, base: { sdk: null as never, name: 'Claude', folders: process.cwd() } as never, general: { cwd: process.cwd() }, table, tickMs: 3_600_000, kept,
  log: () => {}, tell: async (t, _l, topic) => { said.push({ t, topic }); } });

const h1 = mk();
ok('ceiling 1: General runs (kept, a turn in it)', h1.live().join() === '');
const r = route(h1, 'please do X', 'm1', 'aaaaaa');
ok('a message in topic aaaaaa waits: held (the watcher spools it, never taken), its id in the table', r === 'held' && h1.waiting().join() === 'aaaaaa'
  && JSON.stringify(table.get().topics['aaaaaa']?.held) === '["m1"]' && !JSON.stringify(table.get()).includes('please do X'), JSON.stringify(table.get().topics['aaaaaa']));
await h1.close();
ok('a message arriving once the host stops: held too, its id kept', route(h1, 'and Y', 'm2', 'aaaaaa') === 'held' && JSON.stringify(table.get().topics['aaaaaa']?.held) === '["m1","m2"]');
inputs.length = 0;
const h2 = mk();
await new Promise((y) => setTimeout(y, 50));
ok('the next start: topic aaaaaa waits again with both messages (read back from the spool)', h2.waiting().join() === 'aaaaaa' && inputs.length === 0, JSON.stringify([h2.waiting(), inputs]));
// Room for it (the ceiling raised): the messages go in, in order, with their ids, each handed to the session's Kept first (hostCore
// then gives the turn that id, and its answer's kept.done removes the spool file; audit2 #2: it got the id as a read mark only).
h2.setting({ key: 'sessions_max', value: '2' });
ok('…room for it: both go into its session in order, with their ids, held by the session\'s Kept', inputs.map((i) => `${i.text}/${i.id}`).join() === 'please do X/m1,and Y/m2'
  && h2.waiting().length === 0 && keptOf.at(-1)?.list().map((x) => x.id).join() === 'm1,m2', JSON.stringify([inputs, keptOf.at(-1)?.list()]));
// Audit2 #1: each id stays in the table until its turn is answered (a crash before that replays it), then leaves it.
ok('…their ids still in the table while unanswered', JSON.stringify(table.get().topics['aaaaaa']?.held) === '["m1","m2"]', JSON.stringify(table.get().topics['aaaaaa']));
keptOf.at(-1)!.done('m1');
ok('…m1 answered (the session\'s kept.done): out of the spool and the table, m2 still there', !spool.has('m1') && JSON.stringify(table.get().topics['aaaaaa']?.held) === '["m2"]');
keptOf.at(-1)!.done('m2');
ok('…m2 too: the entry has none', table.get().topics['aaaaaa']?.held === undefined);
await h2.close();
// A held id whose spool file is gone (an inbox took it): not replayed, dropped from the table.
const t3 = T.memTable({ v: 1, topics: { bbbbbb: { cwd: process.cwd(), model: '', effort: '', permissionMode: '', keep: false, used: 0, live: false, state: 'open', held: ['gone1', '../x'] } }, limits: { sessions_max: 1, memory_floor_mb: 0, idle_minutes: 30 } });
ok('tableOf: an id that is not one dropped', JSON.stringify(t3.get().topics['bbbbbb']?.held) === '["gone1"]');
const h3 = T.topicHost({ make: stub, base: { sdk: null as never, name: 'Claude', folders: process.cwd() } as never, general: { cwd: process.cwd() }, table: t3, tickMs: 3_600_000, kept, log: () => {}, tell: async () => {} });
ok('a held id the spool no longer has: nothing waits, the table forgets it', h3.waiting().length === 0 && t3.get().topics['bbbbbb']?.held === undefined);
await h3.close();
// Audit2 #2: a waiting topic deleted: its held messages leave the spool with it (nothing else would ever remove them).
const t4 = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 1, memory_floor_mb: 0, idle_minutes: 30 } });
const h4 = T.topicHost({ make: stub, base: { sdk: null as never, name: 'Claude', folders: process.cwd() } as never, general: { cwd: process.cwd() }, table: t4, tickMs: 3_600_000, kept, log: () => {}, tell: async () => {} });
route(h4, 'a', 'd1', 'cccccc'); route(h4, 'b', 'd2', 'cccccc');
ok('a topic waits with two held messages', h4.waiting().join() === 'cccccc' && spool.has('d1') && spool.has('d2'));
h4.card({ do: 'delete', id: 'cccccc' });
ok('…deleted: both spool files gone, nothing waits', !spool.has('d1') && !spool.has('d2') && h4.waiting().length === 0, JSON.stringify([...spool.keys()]));
await h4.close();
// Audit2 #10: a held message replayed after a restart keeps the line it quotes, its reply key and that an agent sent it.
const t5 = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 1, memory_floor_mb: 0, idle_minutes: 30 } });
const mk5 = () => T.topicHost({ make: stub, base: { sdk: null as never, name: 'Claude', folders: process.cwd() } as never, general: { cwd: process.cwd() }, table: t5, tickMs: 3_600_000, kept, log: () => {}, tell: async () => {} });
const h5 = mk5();
ok('a reply from an agent waits: held', h5.input('sure', 'q1', '(replying to: hello)', 'k1', true, 'dddddd') === 'held');
spool.set('q1', 'sure');
await h5.close();
inputs.length = 0;
const h6 = mk5();
h6.setting({ key: 'sessions_max', value: '2' });
ok('…replayed by the next start with its quote, key and agent flag', JSON.stringify(inputs) === JSON.stringify([{ text: 'sure', id: 'q1', quote: '(replying to: hello)', key: 'k1', agent: true }]), JSON.stringify(inputs));
await h6.close();
// Audit2 #9: past HELD_MAX waiting, a message stays in the spool, neither queued nor in the table; the topic told once.
const t7 = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 1, memory_floor_mb: 0, idle_minutes: 30 } }), said7: string[] = [];
const mk7 = () => T.topicHost({ make: stub, base: { sdk: null as never, name: 'Claude', folders: process.cwd() } as never, general: { cwd: process.cwd() }, table: t7, tickMs: 3_600_000, kept, log: () => {}, tell: async (t) => { said7.push(t); } });
const h7 = mk7();
for (let i = 0; i < T.HELD_MAX + 2; i++) route(h7, `x${i}`, `f${i}`, 'eeeeee');
await new Promise((y) => setTimeout(y, 20));
const held7 = t7.get().topics['eeeeee']?.held ?? [];
ok(`${T.HELD_MAX + 2} messages to a waiting topic: the first ${T.HELD_MAX} in the table, the oldest kept, the rest only in the spool`, held7.length === T.HELD_MAX && held7[0] === 'f0' && !held7.includes(`f${T.HELD_MAX}`), JSON.stringify([held7.length, held7[0], held7.at(-1)]));
ok('…the topic told once', said7.filter((t) => t === T.fullLine(T.HELD_MAX)).length === 1, JSON.stringify(said7));
inputs.length = 0;
h7.setting({ key: 'sessions_max', value: '2' });
ok('…room for it: the same messages go in as the table holds', inputs.length === T.HELD_MAX && inputs[0]!.id === 'f0' && inputs.at(-1)!.id === `f${T.HELD_MAX - 1}`, String(inputs.length));
await h7.close();
// Audit2 #7: a deleted topic is never made again: a late message goes to General, its open settings page is refused; a restart knows.
const t8 = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 5, memory_floor_mb: 0, idle_minutes: 30 } });
const mk8 = () => T.topicHost({ make: stub, base: { sdk: null as never, name: 'Claude', folders: process.cwd() } as never, general: { cwd: process.cwd() }, table: t8, tickMs: 3_600_000, kept, log: () => {}, tell: async () => {} });
const h8 = mk8();
h8.card({ do: 'new', id: 'gggggg', name: 'x' });
h8.card({ do: 'delete', id: 'gggggg' });
inputs.length = 0;
ok('a late message in a deleted topic: General takes it, the topic not made again', h8.input('late', 'l1', null, null, false, 'gggggg') === 'turn' && !('gggggg' in t8.get().topics) && h8.live().join() === '', JSON.stringify([h8.live(), Object.keys(t8.get().topics)]));
ok('…its settings page: caps, a setting, the folder list and the Session card refused, nothing made', h8.setting({ ask: 'caps', topic: 'gggggg' }) === 'refused' && h8.setting({ key: 'model', value: 'x', topic: 'gggggg' }) === 'refused'
  && h8.dirsReq({ path: '', topic: 'gggggg' }) === 'refused' && h8.sessionReq({ do: 'new', topic: 'gggggg' }) === 'refused' && !('gggggg' in t8.get().topics));
await h8.close();
const h9 = mk8();
ok('…after a restart too (the table keeps it deleted)', JSON.stringify(t8.get().deleted) === '["gggggg"]' && h9.setting({ ask: 'caps', topic: 'gggggg' }) === 'refused');
h9.card({ do: 'new', id: 'gggggg', name: 'again' });
ok('…made again in the app (its card new): a topic again', 'gggggg' in t8.get().topics && t8.get().deleted === undefined);
await h9.close();
done(import.meta.filename);
