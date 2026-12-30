// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Tasks between agents (HOSTING.md "Tasks between agents", apps/contact/task.mjs, sigelo-task/0): `sigelo-agent task
 * propose|list|show|start|done|fail|cancel|limits`, and the handlers inbox, watch, host and the MCP server run on what comes:
 * a task message (label sigelo-task/0, or a home group's task body for this agent) is handled by code (taskIn, groupTaskIn):
 * filed, accepted within the operator's limits or refused, its answer sent; never a hook's or a model's to forge. A task's
 * moves (start, done, fail, cancel) go back the way it came: over the pairing, or through its home group, whose log holds
 * it for a member that is away until that member's next sync. Beside a watcher (a host is one) a send is queued for it and
 * a home group's post asked of it (askWatcher 'home'), as the other verbs do.
 */
import { existsSync, readFileSync } from 'node:fs';
import { bundleOf, load } from './sigelo-agent.ts';
import { signer } from './sigelo-agent-keys.ts';
import { actingFile, askWatcher, contactLib, contactModule, debug, holderFor, kick, noIdentity, safeJson, safeText, unreadable } from './sigelo-agent-contact.ts';

export interface TaskRec { id: string; role: 'from' | 'to'; peer: string; name: string; title: string; text: string; steps: number | null; state: string;
  result?: string; reason?: string; check?: string; group?: string; at: number; trail: { state: string; at: number; by: string }[] }
export interface TaskEvent { event: 'new' | 'refused' | 'moved' | 'dup' | 'ignored'; rec?: TaskRec; check?: string; reply?: Record<string, unknown> }
type Content = Record<string, unknown>;
export interface TaskLib {
  TASK_LABEL: string; TASK_V: string; STATES: string[]; FINAL: Set<string>; RESULT_MAX: number; STEPS_MAX: number; MONTH_MAX: number; LIMITS: { month: number; steps: number; contact: number | null };
  tasksPath(identity: string): string;
  limits(o: { file: string; now: number; month?: number; steps?: number; contact?: number | null }): Limits;
  list(o: { file: string; now: number }): TaskRec[];
  find(o: { file: string; now: number; id: string }): TaskRec;
  propose(o: { file: string; now: number; peer: string; name: string; title: string; text?: string; steps?: number; group?: string }): { rec: TaskRec; content: Content };
  receive(o: { file: string; now: number; peer: string; name: string; tier: string; content: unknown; group?: string }): TaskEvent;
  moveTask(o: { file: string; now: number; id: string; to: string; result?: string; reason?: string; check?: string }): { rec: TaskRec; content: Content; to: string; group?: string };
  line(r: TaskRec): string;
  send(carrier: unknown, to: string, content: Content, local?: boolean): Promise<{ status: string; detail?: string }>;
}
/** The operator's limits (task.mjs limits): contact null: half the month's; per_contact the number in force; used, used_by: this month's. */
export interface Limits { month: number; steps: number; contact: number | null; per_contact: number; used: number; used_by: Record<string, number> }
export const taskLib = (): Promise<TaskLib> => contactModule<TaskLib>('task');
export const TASK_LABEL = 'sigelo-task/0', CARD_LABEL = 'sigelo-task-card/0';
const nowS = (): number => Math.floor(Date.now() / 1000);
const note = (s: string): void => console.error(`sigelo-agent: ${safeText(s)}`);

interface Contact { did: string; current_did?: string; chain: string[]; name: string; tier?: string; revoked?: boolean; blocked?: boolean }
const holding = (cs: Contact[], did: string): Contact | undefined => cs.find((c) => !c.revoked && (c.did === did || c.current_did === did || c.chain.includes(did)));

/** A task message from a contact (an inbox item labelled TASK_LABEL), handled by code: filed, its answer sent (send: the carrier's
 *  task send, queued for a watcher with local). → the event (ignored for a contact gone, blocked, or a malformed message). */
export async function taskIn(T: TaskLib, o: { carrier: unknown; contacts: Contact[]; path: string; from: string; content: unknown; local?: boolean; now?: number }): Promise<TaskEvent & { name?: string }> {
  const c = holding(o.contacts, o.from);
  if (c === undefined || c.blocked === true) return { event: 'ignored', check: 'not_contact' };
  let ev: TaskEvent;
  try { ev = T.receive({ file: T.tasksPath(o.path), now: o.now ?? nowS(), peer: c.did, name: c.name, tier: c.tier ?? 'friend', content: o.content }); } catch (e) {
    return { event: 'ignored', check: (e as { check?: string }).check ?? 'task_message', name: c.name };
  }
  if (ev.reply) {
    const r = await T.send(o.carrier, c.did, ev.reply, o.local).catch((e: Error) => ({ status: 'refused', detail: e.message }));
    if (r.status === 'refused') note(`task ${String((ev.rec?.id ?? '').slice(0, 8))}: the answer to ${c.name} did not go: ${r.detail ?? ''}`);
  }
  return { ...ev, name: c.name };
}

/** A home group's item of typ task (group2.mjs): the tier of its sender (the operator: own; a contact: its tier; a member who is no
 *  contact: member, as friend in a group no one but the operator's made), handled by code, the answer posted in the group (post). */
export async function groupTaskIn(T: TaskLib, o: { item: { from: string; current_did?: string; name: string; operator?: boolean; group: { gid: string }; task?: unknown }; contacts: Contact[]; foreign: boolean; path: string;
  post: (gid: string, to: string, content: Content) => Promise<unknown>; now?: number }): Promise<TaskEvent & { name?: string }> {
  const i = o.item, c = holding(o.contacts, i.from) ?? (i.current_did ? holding(o.contacts, i.current_did) : undefined);
  if (c?.blocked === true) return { event: 'ignored', check: 'blocked' };
  const tier = i.operator === true ? 'own' : c ? (c.tier ?? 'friend') : o.foreign ? 'member' : 'friend', name = c?.name ?? i.name;
  let ev: TaskEvent;
  try { ev = T.receive({ file: T.tasksPath(o.path), now: o.now ?? nowS(), peer: i.from, name, tier, content: i.task, group: i.group.gid }); } catch (e) {
    return { event: 'ignored', check: (e as { check?: string }).check ?? 'task_message', name };
  }
  if (ev.reply) await o.post(i.group.gid, i.from, ev.reply).catch((e: Error) => note(`task ${String((ev.rec?.id ?? '').slice(0, 8))}: the answer in the group did not go: ${e.message}`));
  return { ...ev, name };
}

/** A task's card for the operator's chat (CARD_LABEL): its fields, a one-line text an older app shows. hold: the result waits for
 *  the operator until exp (Unix seconds; `hold CODE` keeps it back), result then its first line (holdCard). */
export function cardOf(T: TaskLib, r: TaskRec, why = '', hold?: { code: string; exp: number }): Content {
  return { id: r.id, role: r.role, peer: r.name, title: r.title, state: r.state, ...(r.steps !== null && { steps: r.steps }), ...(r.result !== undefined && { result: r.result.slice(0, 2000) }),
    ...(r.reason !== undefined && { reason: r.reason }), ...(r.check !== undefined && { check: r.check }), ...(r.group !== undefined && { group: r.group }), ...(hold !== undefined && { hold }), at: r.at, text: `${T.line(r)}${why}` };
}
/** The result's first line (≤ 160 characters): an older app's one line. */
export const firstLine = (s: string): string => { const l = (s.split('\n').map((x) => x.trim()).find((x) => x !== '') ?? '').replace(/\s+/g, ' '); return l.length > 160 ? `${l.slice(0, 159)}…` : l; };
/** What a task card shows of a result at most (the app takes 2000 characters): a longer one its start and its end, its length said. */
export const TASK_SHOWN = 2000;
export const shownResult = (s: string): string => {
  if (s.length <= TASK_SHOWN) return s;
  const note = `\n… [${s.length} characters; the middle not shown here] …\n`, room = TASK_SHOWN - note.length, tail = Math.floor(room / 3);
  return `${s.slice(0, room - tail)}${note}${s.slice(s.length - tail)}`;
};
/** The card at a task turn's end (state working): the whole result (shownResult), Hold back until exp; its text for an older app.
 *  secs null: a result longer than the card goes only once the operator allows it (an approval card follows). */
export function holdCard(T: TaskLib, r: TaskRec, result: string, code: string, exp: number, secs: number | null): Content {
  const first = firstLine(result);
  return { ...cardOf(T, { ...r, result: shownResult(result) }, '', { code, exp }), text: `task ${r.id.slice(0, 8)} from ${r.name} "${r.title}": done; its result ${secs === null ? `(${result.length} characters) goes to ${r.name} once you allow it, or send hold ${code}` : `goes to ${r.name} in ${secs} s unless you send hold ${code}`}${first ? `: ${first}` : ''}` };
}
/** `hold CODE` (any case) → the code; anything else → null. */
export function holdOf(text: string): string | null {
  const m = /^\s*hold\s+([A-Za-z0-9]{4})\s*[.!]?\s*$/i.exec(text);
  return m ? m[1]!.toUpperCase() : null;
}

/** The view of a task an inbox (CLI, MCP) or a hook gets: never its trail's internals, the text as data. */
export const taskView = (r: TaskRec): Content => ({ id: r.id, role: r.role, peer: r.peer, name: r.name, title: r.title, text: r.text, state: r.state, steps: r.steps,
  ...(r.result !== undefined && { result: r.result }), ...(r.reason !== undefined && { reason: r.reason }), ...(r.check !== undefined && { check: r.check }), ...(r.group !== undefined && { group: r.group }), at: r.at });

/**
 * Inbox's round (CLI, MCP): the task messages in a batch taken out and handled by code, each replaced by an item
 * {type: "task", event, task, from, name} (a task a peer moved or proposed; refusals and repeats said once, never twice).
 */
export async function taskRound<B extends { messages: unknown[] }>(carrier: unknown, path: string, batch: B, o: { local?: boolean } = {}): Promise<B> {
  const ms = batch.messages as { label?: unknown; from?: string; content?: unknown }[];
  if (!ms.some((m) => m?.label === TASK_LABEL)) return batch;
  const T = await taskLib(), contacts = (carrier as { contacts(): { contacts: Contact[] } }).contacts().contacts, out: unknown[] = [];
  for (const m of ms) {
    if (m?.label !== TASK_LABEL) { out.push(m); continue; }
    const ev = await taskIn(T, { carrier, contacts, path, from: String(m.from ?? ''), content: m.content, ...(o.local && { local: true }) });
    if (ev.rec === undefined || ev.event === 'dup' || ev.event === 'ignored') continue;
    out.push({ type: 'task', label: TASK_LABEL, event: ev.event, from: ev.rec.peer, name: ev.rec.name, task: taskView(ev.rec), text: T.line(ev.rec) });
  }
  return { ...batch, messages: out };
}

// ── the verbs ─────────────────────────────────────────────────────────────────────────────────────

export const USAGE = `sigelo-agent task — tasks between agents (HOSTING.md "Tasks between agents")

  task propose <contact> <title> [--text <t>|-] [--steps <n>]    a task for a contact; its agent's code accepts it within its
                                           operator's limits, or refuses it and says why
  task propose <member> <title> --group <group> [...]            the same for a member of a home group: the group's log
                                           holds it until that member reads it (away: at its next sync)
  task list [--json]                       every task kept here, newest move first
  task show <id>                           one task, its text, result and trail
  task start <id>                          the executor: working on it
  task done <id> [--result <t>|-]          the executor: completed, the result attached
  task fail <id> [--reason <t>]            the executor: failed
  task cancel <id> [--reason <t>]          the proposer: cancelled (until it ends)
  task limits [--month <n>] [--steps <n>] [--contact <n>|half]   the operator's limits here: tasks accepted a calendar
                                           month (0: none, the default), steps a task (default 20), tasks a month from one
                                           contact (default half the month's); a hosted agent's are in its Agent settings
Every verb takes --identity <file> or --operator. Exit 0 done, 1 refused, 2 usage.`;

const SUBS: Record<string, { args: [number, number]; flags: string[] }> = {
  propose: { args: [2, 2], flags: ['--text', '--steps', '--group'] }, list: { args: [0, 0], flags: ['--json'] }, show: { args: [1, 1], flags: [] },
  start: { args: [1, 1], flags: [] }, done: { args: [1, 1], flags: ['--result'] }, fail: { args: [1, 1], flags: ['--reason'] }, cancel: { args: [1, 1], flags: ['--reason'] },
  limits: { args: [0, 0], flags: ['--month', '--steps', '--contact'] },
};
const VALUED = ['--text', '--steps', '--group', '--result', '--reason', '--month', '--steps', '--contact', '--identity'];
/** A sub-verb's flags as main reads them (1 takes the next word, 0 stands alone); null: no such sub-verb (the host's queue). */
export const flagKinds = (sub: string): Map<string, 0 | 1 | 2> | null => (Object.hasOwn(SUBS, sub) ? new Map([...SUBS[sub]!.flags, '--identity', '--operator'].map((f) => [f, VALUED.includes(f) ? 1 : 0])) : null);
const MOVE: Record<string, string> = { start: 'working', done: 'completed', fail: 'failed', cancel: 'cancelled' };
const out = (x: unknown): void => console.log(safeJson(JSON.stringify(x, null, 2)));
const textArg = (v: string | undefined): string | undefined => (v === '-' ? readFileSync(0, 'utf8').replace(/\r?\n$/, '') : v);
const whole = (v: string | undefined, what: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n)) throw Object.assign(new Error(`${what}: a whole number, not ${JSON.stringify(v)}`), { usage: true });
  return n;
};

export async function main(rest: string[]): Promise<number> {
  const sub = rest[0] ?? '', spec = SUBS[sub];
  const usage = (why: string): number => { note(`task: ${why}`); console.error(USAGE); return 2; };
  if (!spec) return usage(sub ? `no verb ${JSON.stringify(sub)}` : 'which verb?');
  const flags = new Map<string, string>(), args: string[] = [];
  for (let i = 1; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--') || a === '-') { args.push(a); continue; }
    if (![...spec.flags, '--identity', '--operator'].includes(a)) return usage(`${sub}: unknown flag ${a}`);
    if (flags.has(a)) return usage(`${a} given twice`);
    const v = VALUED.includes(a) ? rest[++i] : '';
    if (v === undefined) return usage(`${a} needs a value`);
    flags.set(a, v);
  }
  if (args.length < spec.args[0] || args.length > spec.args[1]) return usage(`${sub}: ${args.length < spec.args[0] ? 'an argument is missing' : `unexpected argument ${JSON.stringify(args[spec.args[1]])}`}`);
  let path: string;
  try { path = actingFile('task', flags.get('--identity'), flags.has('--operator')); } catch (e) { note((e as Error).message); return 2; }
  if (!existsSync(path)) { note(noIdentity(path, flags.has('--operator'))); return 2; }
  let T: TaskLib;
  try { T = await taskLib(); } catch (e) { note((e as Error).message.split('\n')[0]!); debug(e); return 1; }
  const file = T.tasksPath(path), now = nowS();
  try {
    if (sub === 'list') {
      const l = T.list({ file, now });
      if (flags.has('--json')) out(l.map(taskView)); else for (const r of l) console.log(T.line(r));
      if (l.length === 0) note('task list: none here');
      return 0;
    }
    if (sub === 'show') { const r = T.find({ file, now, id: args[0]! }); out({ ...taskView(r), trail: r.trail }); return 0; }
    if (sub === 'limits') {
      const month = whole(flags.get('--month'), '--month'), steps = whole(flags.get('--steps'), '--steps'), cv = flags.get('--contact');
      const contact = cv === undefined ? undefined : cv === 'half' ? null : whole(cv, '--contact');
      const L = T.limits({ file, now, ...(month !== undefined && { month }), ...(steps !== undefined && { steps }), ...(contact !== undefined && { contact }) });
      out(L);
      note(`${L.month === 0 ? 'takes no task from other agents' : `takes up to ${L.month} tasks a calendar month (${L.used} this month), ${L.per_contact} from one contact${L.contact === null ? ' (half)' : ''}`}, at most ${L.steps} steps a task`);
      return 0;
    }
    // The verbs that send: beside a watcher (a host is one), queued for it or asked of it; else a session of their own.
    const w = holderFor(path, `task ${sub}`, true);
    if (w === null) await (await import('./sigelo-agent-device.ts')).seatGate(path, `task ${sub}`);
    const { lib } = await contactLib();
    const c = new lib.Carrier({
      identity: () => { let s; try { s = load(path); } catch (e) { throw unreadable(path, e); } return { sign: signer(path, s).sign, bundle: bundleOf(s) }; },
      ...lib.pathsFor(path), ...lib.optionsFromEnv(), keep: true,
    }) as unknown as { contacts(): { contacts: Contact[] }; stop(): Promise<void> };
    const HG = await contactModule<Record<string, (x: Record<string, unknown>) => unknown>>('group2'), homeFile = (HG['groups2Path'] as unknown as (p: string) => string)(path);
    const post = async (gid: string, to: string, content: Content): Promise<void> => {
      const x = { group: gid, to, task: content };
      if (w?.kind === 'watch') await askWatcher(path, 'home', ['task', x], 330_000); else await HG['task']!({ ...x, carrier: c, file: homeFile });
    };
    const direct = async (to: string, content: Content): Promise<void> => {
      const r = await T.send(c, to, content, w?.kind === 'watch');
      if (r.status === 'refused') throw Object.assign(new Error(`not sent: ${r.detail ?? 'refused'}`), { check: 'task_send' });
      if (w) kick(path);
    };
    try {
      if (sub === 'propose') {
        const steps = whole(flags.get('--steps'), '--steps'), text = textArg(flags.get('--text')) ?? '', g = flags.get('--group');
        if (g !== undefined) {
          const m = HG['member']!({ carrier: c, file: homeFile, group: g, member: args[0]! }) as { gid: string; did: string; name: string };
          const p = T.propose({ file, now, peer: m.did, name: m.name, title: args[1]!, text, ...(steps !== undefined && { steps }), group: m.gid });
          await post(m.gid, m.did, p.content);
          out(taskView(p.rec));
          note(`task ${p.rec.id.slice(0, 8)} for ${m.name} in the group: the group holds it until ${m.name} reads it; task show ${p.rec.id.slice(0, 8)}`);
          return 0;
        }
        const all = c.contacts().contacts.filter((x) => !x.revoked);
        const hit = args[0]!.startsWith('did:') ? all.filter((x) => x.chain.includes(args[0]!)) : all.filter((x) => x.name === args[0]);
        if (hit.length !== 1) throw Object.assign(new Error(hit.length ? `${hit.length} contacts are called ${JSON.stringify(args[0])}: use the DID` : `${JSON.stringify(args[0])} is not a live contact`), { check: 'not_contact' });
        const p = T.propose({ file, now, peer: hit[0]!.did, name: hit[0]!.name, title: args[1]!, text, ...(steps !== undefined && { steps }) });
        await direct(hit[0]!.did, p.content);
        out(taskView(p.rec));
        note(`task ${p.rec.id.slice(0, 8)} proposed to ${hit[0]!.name}${w ? ` (queued for sigelo-agent watch, pid ${w.pid})` : ''}: its answer comes with your next inbox; task show ${p.rec.id.slice(0, 8)}`);
        return 0;
      }
      const m = T.moveTask({ file, now, id: args[0]!, to: MOVE[sub]!, ...(sub === 'done' && { result: textArg(flags.get('--result')) ?? '' }), ...(flags.has('--reason') && { reason: flags.get('--reason')! }) });
      if (m.group !== undefined) await post(m.group, m.to, m.content); else await direct(m.to, m.content);
      out(taskView(m.rec));
      note(T.line(m.rec));
      return 0;
    } finally { await c.stop().catch(() => {}); }
  } catch (e) {
    note((e as Error).message);
    debug(e, { identity: path });
    return (e as { usage?: boolean }).usage === true ? 2 : 1;
  }
}
