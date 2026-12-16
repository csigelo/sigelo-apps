// SPDX-License-Identifier: AGPL-3.0-only
import { tmpdir } from 'node:os';
// Second audit, host #3: General with Keep running off, closed for idle; the Session card's "new conversation" / folder (and a model)
// set while it was closed landed in General's table entry only; start() built General from gen.cwd/gen.model/gen.session, so the old
// conversation resumed in the old folder. Now a later start reads the entry, and General's own files are written too.
//   node apps/agent/test-audit2-host-2.ts
import { done, ok } from './test-helpers.ts';
import * as T from './sigelo-agent-topics.ts';
import * as H from './sigelo-agent-host.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const seen: Record<string, unknown>[] = [];
const sdk: H.Sdk = { query({ prompt, options }) {
  seen.push(options);
  const it = prompt[Symbol.asyncIterator]();
  async function* run(): AsyncGenerator<H.SdkMsg> {
    for (;;) {
      const r = await it.next(); if (r.done) return;
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 'old1', message: { content: [{ type: 'text', text: 'ok' }] } } as H.SdkMsg;
      yield { type: 'result', subtype: 'success', is_error: false, result: '', session_id: 'old1' } as H.SdkMsg;
    }
  }
  return Object.assign(run(), { close() { void it.return?.(undefined); } });
} };
H.setSdk(sdk);
const root = join(process.env['TMPDIR'] ?? tmpdir(), `sigelo-audit2-host-${process.pid}`, 'host'), sub = join(root, 'sub'); mkdirSync(sub, { recursive: true });
let st: H.SessionState | null = { id: 'old1', cwd: root, model: '', effort: '', permissionMode: 'default', since: Date.now() };
const session: H.SessionKeep = { get: () => st, put: (x) => { st = x; } };
let folderKept = '';
let clock = Date.now();
const table = T.memTable({ v: 1, topics: {}, limits: { sessions_max: 5, memory_floor_mb: 0, idle_minutes: 5 } });
const said: string[] = [];
const h = T.topicHost({ make: H.hostCore, base: { sdk, name: 'Claude', folders: root, backoff: [10, 20], upMs: 50 } as never, general: { cwd: root, session, saveFolder: (p) => { folderKept = p; } }, table, tickMs: 3_600_000,
  now: () => clock, log: () => {}, tell: async (t, _l, topic) => { said.push(`${topic ?? 'G'}: ${t}`); } });
const until = async (f: () => boolean, ms = 5000): Promise<boolean> => { const e = Date.now() + ms; while (!f() && Date.now() < e) await new Promise((r) => setTimeout(r, 20)); return f(); };
await until(() => seen.length >= 1);
console.log('boot query: resume', seen[0]!['resume'], 'cwd', seen[0]!['cwd']);
h.setting({ key: 'keep', value: 'off' });
clock += 6 * 60_000; await h.tick();
console.log('General live?', h.live());
console.log('folder set:', h.sessionReq({ do: 'folder', path: sub }), 'G entry', JSON.stringify({ cwd: table.get().topics['']?.cwd, id: table.get().topics['']?.id }));
ok('…General\'s own files: the folder chosen kept, the conversation kept cleared (the next start does not resume it either)', folderKept === sub && st?.cwd === sub && st?.blank === true, JSON.stringify([folderKept, st]));
const n = seen.length;
console.log('input:', h.input('hi', 'g1', null, null, false, null));
await until(() => seen.length > n);
const q = seen[seen.length - 1]!;
console.log('restarted General query: resume', q['resume'], 'cwd', q['cwd']);
ok('#2 General closed, folder set to sub (a new conversation there): the next General session starts fresh in sub', q['resume'] === undefined && q['cwd'] === sub, JSON.stringify({ resume: q['resume'], cwd: q['cwd'] }));
await h.close();
done(import.meta.filename);
