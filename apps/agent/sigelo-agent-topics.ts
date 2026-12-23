// SPDX-License-Identifier: AGPL-3.0-only
/**
 * One hosted session per topic (design/topics.md §3; HOSTING.md "Topics"; UI-API.md "Topics"). startHost holds a table of
 * sessions keyed by topic id (General: no id, the key "") instead of one session: each topic its own hostCore (sigelo-agent-host.ts)
 * with its own folder, model, effort, permission mode, progress lines and kept SDK session id; the operator's message in a topic
 * goes to that topic's session, started on demand.
 *
 * The table: <name>.sessions.json beside the spool (0600; sessionsFile) {v: 1, topics: {"" | <id>: TopicEntry}, limits, long_told?}.
 * General's entry mirrors the single session's files as they were (<name>.session.json, .folder.json, .settings.json: still read and
 * written, so a host from before topics finds its conversation): at the first start with topics they become General's.
 *
 * Limits (Limits; the agent's settings card, live fields of General's caps): at most sessions_max sessions running at once (1 to
 * SESSIONS_CAP, default SESSIONS_MAX); a topic whose session cannot start waits (its messages queued, the topic told "waiting: N topics
 * are working" once; each returned 'held', so the watcher spools it, and its id kept in the entry's `held` until its turn is answered:
 * a restart reads them back from the spool (o.kept) and the topic waits again, or its session takes them again), unless a session that runs nothing can be closed to make room. Below memory_floor_mb of free memory (freeMemory:
 * os.freemem, or what the cgroup leaves when that is less; 0 off) the longest-idle session is closed before another starts. A session
 * idle for idle_minutes (5 to 1440) is closed (its id kept) and resumed with its topic's next message. A kept topic (Keep running, the
 * field `keep`; General's default on) is never closed by any of these. A session is closable when it runs nothing (Core.idle: no turn,
 * no queued message, no approval or question waiting, no login). No cap on topics; past TOPICS_LONG open ones the operator is told once.
 *
 * Routing: the operator's message with `topic` (the carrier split it off the label) → that topic's session; an unknown topic is made
 * at once with General's folder and settings, its chat told NEW_TOPIC_LINE. `yes CODE` / `no CODE` goes to the session that asked
 * (codes unique host-wide). Everything a topic's session sends carries the topic: a text, an approval or a question its label's
 * suffix (#<id>, only to an operator whose app knows topics: startHost), caps, Session card events and busy marks a `topic` member.
 * Contacts' data turns, link notices and the host's notices go to General. The operator's sigelo-topic/0 cards: new (made; its
 * folder?, model?, effort? the session's, else General's), close (its session closed once idle), open, delete (its session closed,
 * its entry gone); set and decline change nothing here.
 * Proposals: a session's final text ending with `[new topic: <name>]` (proposalOf) → a propose card instead of that line.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { freemem, homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import { approvalOf, DIRS_LABEL, folderOf, keptOf, levelOf, listDirs, memKept, objOf, parts, redact, SESSION_LABEL, settingOf,
  type Caps, type CapsField, type Core, type CoreOptions, type DirsAnswer, type Kept, type SessionKeep, type SessionState } from './sigelo-agent-host.ts';

export const SESSIONS_MAX = 5, SESSIONS_CAP = 20, MEMORY_FLOOR_MB = 2048, MEMORY_FLOOR_CAP = 1 << 20, IDLE_MINUTES = 30, IDLE_MIN = 5, IDLE_MAX = 1440;
/** Open topics past which the operator is told once that the list is getting long; how often the idle close is checked (ms). */
export const TOPICS_LONG = 50, TICK_MS = 60_000;
export const TOPIC_RX = /^[a-z2-7]{6}$/, TOPIC_CARD = 'sigelo-topic/0';
/** A model or effort a `new` card names (topics.mjs SETTING). */
export const SETTING_RX = /^[A-Za-z0-9._-]{1,64}$/;
export const LIMIT_KEYS = ['sessions_max', 'memory_floor_mb', 'idle_minutes'] as const;
export type LimitKey = typeof LIMIT_KEYS[number];
export interface Limits { sessions_max: number; memory_floor_mb: number; idle_minutes: number }
export const LIMITS: Limits = { sessions_max: SESSIONS_MAX, memory_floor_mb: MEMORY_FLOOR_MB, idle_minutes: IDLE_MINUTES };
const RANGE: Record<LimitKey, [number, number]> = { sessions_max: [1, SESSIONS_CAP], memory_floor_mb: [0, MEMORY_FLOOR_CAP], idle_minutes: [IDLE_MIN, IDLE_MAX] };
/** A topic's session: its folder and settings, its SDK session (id, since, blank: as SessionState), Keep running, the last time used
 *  (ms), whether a session ran for it when the host stopped (live: resumed at the next start), open or closed. */
export interface TopicEntry { cwd: string; model: string; effort: string; permissionMode: string; progress?: boolean | 'detailed'; thoughts?: boolean; id?: string; since?: number; blank?: boolean;
  keep: boolean; used: number; live: boolean; state: 'open' | 'closed'; held?: string[]; held_meta?: Record<string, HeldMeta> }
/** What a held message came with besides its text (the spool has the text): the line it quotes, its reply key, an agent's. */
export interface HeldMeta { quote?: string; key?: string; agent?: true }
/** A held message's id as the watcher spools it (<id>.json); at most HELD_MAX a topic kept in the table. */
const HELD_RX = /^[\w.-]{1,128}$/, META_MAX = 4000;
export const HELD_MAX = 200;
/** deleted: the topics deleted here (the latest DELETED_MAX), never made again by a late message or an open settings page. */
export interface Table { v: 1; topics: Record<string, TopicEntry>; limits: Limits; long_told?: boolean; deleted?: string[] }
export const DELETED_MAX = 1000;
export const NEW_TOPIC_LINE = (folder: string): string => `New topic: working in ${folder}. Change the folder in this topic's settings.`;
export const waitingLine = (n: number): string => `waiting: ${n} topic${n === 1 ? ' is' : 's are'} working`;
export const fullLine = (n: number): string => `${n} messages already wait in this topic for a session: this one and any more stay in the spool and are not given to it. Send again what still matters once it runs.`;
export const longLine = (n: number): string => `${n} open topics: the list is getting long. Close the ones that are done (a closed topic keeps its conversation).`;

/** Where the table lives: <name>.sessions.json beside <name>.spool (else <spool>.sessions.json). */
export const sessionsPath = (spool: string): string => (/\.spool$/.test(spool) ? spool.replace(/\.spool$/, '.sessions.json') : `${spool}.sessions.json`);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const int = (v: unknown, k: LimitKey): number => (Number.isSafeInteger(v) && (v as number) >= RANGE[k][0] && (v as number) <= RANGE[k][1] ? v as number : LIMITS[k]);
/** A table as read (each entry checked; one that does not read: left out). */
export function tableOf(j: unknown): Table {
  const o = objOf(j) ?? {}, t = objOf(o['topics']) ?? {}, l = objOf(o['limits']) ?? {}, topics: Record<string, TopicEntry> = {};
  for (const [k, v] of Object.entries(t)) {
    const e = objOf(v);
    if (e === null || (k !== '' && !TOPIC_RX.test(k)) || str(e['cwd']) === '') continue;
    topics[k] = { cwd: str(e['cwd']), model: str(e['model']), effort: str(e['effort']), permissionMode: str(e['permissionMode']), ...((typeof e['progress'] === 'boolean' || e['progress'] === 'detailed') && { progress: e['progress'] as boolean | 'detailed' }), ...(e['thoughts'] === true && { thoughts: true }),
      ...(str(e['id']) !== '' && { id: str(e['id']) }), ...(typeof e['since'] === 'number' && { since: e['since'] }), ...(e['blank'] === true && { blank: true }),
      keep: e['keep'] === true, used: typeof e['used'] === 'number' ? e['used'] : 0, live: e['live'] === true, state: e['state'] === 'closed' ? 'closed' : 'open' };
    const held = Array.isArray(e['held']) ? [...new Set(e['held'].filter((x): x is string => typeof x === 'string' && HELD_RX.test(x)))].slice(-HELD_MAX) : [];
    if (held.length > 0) topics[k]!.held = held;
    const hm = objOf(e['held_meta']), meta: Record<string, HeldMeta> = {};
    for (const id of held) {
      const x = objOf(hm?.[id]);
      if (x === null) continue;
      const m: HeldMeta = { ...(typeof x['quote'] === 'string' && x['quote'].length <= META_MAX && { quote: x['quote'] }), ...(typeof x['key'] === 'string' && x['key'].length <= META_MAX && { key: x['key'] }), ...(x['agent'] === true && { agent: true as const }) };
      if (Object.keys(m).length > 0) meta[id] = m;
    }
    if (Object.keys(meta).length > 0) topics[k]!.held_meta = meta;
  }
  return { v: 1, topics, limits: { sessions_max: int(l['sessions_max'], 'sessions_max'), memory_floor_mb: int(l['memory_floor_mb'], 'memory_floor_mb'), idle_minutes: int(l['idle_minutes'], 'idle_minutes') },
    ...(o['long_told'] === true && { long_told: true }),
    ...(Array.isArray(o['deleted']) && o['deleted'].some((x) => typeof x === 'string' && TOPIC_RX.test(x)) && { deleted: [...new Set(o['deleted'].filter((x): x is string => typeof x === 'string' && TOPIC_RX.test(x) && !(x in topics)))].slice(-DELETED_MAX) }) };
}
export interface TableKeep { get(): Table; put(t: Table): void }
/** The table in a file (0600, written whole by a rename); missing or unreadable: an empty one. */
export function sessionsFile(file: string, log: (s: string) => void = () => {}): TableKeep {
  return {
    get() { try { return tableOf(JSON.parse(readFileSync(file, 'utf8'))); } catch { return tableOf(null); } },
    put(t) {
      const tmp = `${file}.${process.pid}.tmp`;
      try { writeFileSync(tmp, `${JSON.stringify(t)}\n`, { mode: 0o600 }); renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); log(`host: the topics' sessions could not be kept in ${file}: ${(e as Error).message}`); }
    },
  };
}
/** A table in memory (tests). */
export function memTable(init: Table | null = null): TableKeep & { saved: number } {
  let cur = tableOf(init);
  const m = { saved: 0, get: () => tableOf(JSON.parse(JSON.stringify(cur))), put(t: Table) { cur = tableOf(JSON.parse(JSON.stringify(t))); m.saved++; } };
  return m;
}

/**
 * Free memory in bytes: os.freemem() (on Linux the kernel's MemAvailable), or what the process's cgroups (v2) leave when that is
 * less: the smallest memory.max less memory.current from its own cgroup's folder (/proc/self/cgroup) up to /sys/fs/cgroup, a limit
 * set on a parent too ("max" there: no limit at that level; a file missing or empty: no data, never 0).
 */
export function freeMemory(read: (f: string) => string = (f) => readFileSync(f, 'utf8'), free: () => number = freemem): number {
  let n = free();
  const dirs: string[] = [];
  try {
    const l = read('/proc/self/cgroup').split('\n').find((x) => x.startsWith('0::'));
    let p = l === undefined ? '/' : l.slice(3).trim();
    while (p !== '/' && p !== '' && dirs.length < 64) { dirs.push(`/sys/fs/cgroup${p}`); p = p.slice(0, p.lastIndexOf('/')) || '/'; }
  } catch {}
  dirs.push('/sys/fs/cgroup');
  for (const d of dirs) {
    try {
      const max = read(`${d}/memory.max`).trim();
      if (max === '' || max === 'max') continue;
      const cur = read(`${d}/memory.current`).trim(), lim = Number(max), used = Number(cur);
      if (cur !== '' && Number.isFinite(lim) && Number.isFinite(used)) n = Math.min(n, Math.max(0, lim - used));
    } catch {}
  }
  return n;
}
/** A label in a topic: <label>#<id> for free text and the chat's media and prompts (topics.mjs TOPIC_BASE); any other label as it is. */
export function labelIn(label: string, topic: string | null | undefined): string {
  if (!topic || !TOPIC_RX.test(topic) || label.includes('#')) return label;
  return !label.startsWith('sigelo-') || /^sigelo-(photo|voice|statement|approval|question)\/0$/.test(label) ? `${label}#${topic}` : label;
}
const ALPHA = 'abcdefghijklmnopqrstuvwxyz234567';
export const newTopicId = (): string => Array.from(randomBytes(6), (x) => ALPHA[x & 31]).join('');
/** A path as the operator reads it: the home folder as ~. */
export const tilde = (p: string, home = homedir()): string => (p === home ? '~' : p.startsWith(home + sep) ? `~${p.slice(home.length)}` : p);
const toggle = [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }];

/** What startHost gives the table: the core's options for every session, General's own, and the ways out, each with its topic (null: General). */
export interface TopicHostOptions {
  /** hostCore (injected: the table never loads the SDK itself). */
  make(o: CoreOptions): Core;
  /** The options every session shares (the SDK, the name, the timings, the login, the read mark, the start promise…). */
  base: Omit<CoreOptions, 'tell' | 'tellObj' | 'busy' | 'caps' | 'event' | 'kept' | 'session' | 'cwd' | 'model' | 'effort' | 'permissionMode' | 'progressOn' | 'saveProgress'
    | 'saveFolder' | 'back' | 'backNote' | 'noResume' | 'loginAtStart' | 'heal' | 'quiet' | 'taken' | 'turnEnd' | 'propose' | 'saveSettings' | 'log'>;
  /** General's: the single session's files as before topics (its SessionKeep, the folder chosen, the flags, the progress kept). */
  general?: { session?: SessionKeep; cwd?: string; model?: string; permissionMode?: string; progressOn?: boolean | 'detailed'; saveProgress?(on: boolean | 'detailed'): void; saveFolder?(p: string): void;
    back?: string; noResume?: boolean; loginAtStart?: boolean; heal?: CoreOptions['heal'] };
  /** A Kept for one session (startHost: the spool's). */
  kept?(): Kept;
  table?: TableKeep;
  tell(text: string, label: string, topic: string | null): Promise<void>;
  tellObj?(content: Record<string, unknown>, label: string, topic: string | null): Promise<void>;
  busy?(on: boolean, n: number, topic: string | null): Promise<void>;
  caps?(c: Caps, topic: string | null): Promise<void>;
  event?(content: Record<string, unknown>, label: string, topic: string | null): Promise<void>;
  /** A sigelo-topic/0 card to the operator (a proposal) → false when their app takes none (not a topic_peer): nothing sent. */
  card?(content: Record<string, string>): boolean;
  /** Free memory in bytes (default freeMemory); the idle check's period (TICK_MS); the clock (ms). */
  freemem?(): number; tickMs?: number; now?(): number;
  log?(s: string): void;
}
export interface Topics extends Core {
  /** The operator's sigelo-topic/0 card: taken (made, closed, reopened, deleted here) or refused (malformed). */
  card(content: unknown): 'taken' | 'refused';
  /** A topic's settings as its caps say them now (a session closed: its table entry's), for an inline query run in it. */
  capsOf(topic: string | null): Caps | null;
  /** The topics whose session runs ("" General), those waiting for one, the table as kept. */
  live(): string[]; waiting(): string[]; table(): Table;
  /** A topic's session (null: none runs). */
  coreOf(topic: string | null): Core | null;
  /** The idle close, now (else every tickMs). */
  tick(): Promise<void>;
}
type Queued = [string, string | undefined, string | null | undefined, string | null | undefined, boolean | undefined];
// kept: the running session's Kept (its held messages handed to it: done once answered).
// fullSaid: told once that HELD_MAX wait (the rest stay in the spool).
type Slot = { id: string; e: TopicEntry; core: Core | null; kept: Kept | null; queue: Queued[]; waitSaid: boolean; fullSaid?: boolean; lastCaps: Caps | null; note: string | null };

/** The sessions of one host, one per topic (the header's). */
export function topicHost(o: TopicHostOptions): Topics {
  const log = o.log ?? ((s: string) => console.error(`sigelo-agent: ${s}`)), now = o.now ?? Date.now, gen = o.general ?? {};
  const keepT = o.table ?? memTable(), root = resolve(o.base.folders ?? homedir());
  const T = keepT.get(), L = T.limits;
  const slots = new Map<string, Slot>(), waitQ: Slot[] = [], closing = new Set<Promise<void>>(), proposed = new Map<string, string>();
  // The topics deleted here: a late message in one goes to General, its settings page is refused; never made again (audit2 #7).
  const deleted = new Set(T.deleted ?? []);
  let nm = o.base.name ?? 'Claude', stopped = false, closedSessions = 0, notes: { id: string; text: string }[] | null = null;
  // The waiting topics' messages: spooled by the watcher (input returned 'held'), read back by id after a restart.
  const wk: Kept | null = o.kept?.() ?? null;
  const save = (): void => {
    keepT.put({ v: 1, topics: Object.fromEntries([...slots.values()].map((s) => [s.id, s.e])), limits: { ...L }, ...(T.long_told === true && { long_told: true }), ...(deleted.size > 0 && { deleted: [...deleted] }) });
  };
  const topicOf = (s: Slot): string | null => (s.id === '' ? null : s.id);
  /** General's thoughts switch as the host keeps it (its settings file); a topic's is its entry's (audit2 #5: one switch host-wide). */
  function thoughtsG(): boolean { try { return o.base.thoughtsOn?.() === true; } catch { return false; } }
  const tag = (s: Slot, l: string): string => (s.id === '' ? l : l.replace(/^host: /, `host: topic ${s.id}: `));

  // General: the files as they were (the single session's), mirrored into its entry; the first start with topics folds them in.
  {
    const was = T.topics[''], st = gen.session?.get() ?? null;
    const e: TopicEntry = { cwd: resolve(gen.cwd ?? process.cwd()), model: gen.model ?? st?.model ?? was?.model ?? '', effort: st?.effort ?? was?.effort ?? '',
      permissionMode: gen.permissionMode ?? st?.permissionMode ?? was?.permissionMode ?? '', ...(gen.progressOn !== undefined && { progress: gen.progressOn }), ...(thoughtsG() && { thoughts: true }),
      ...(st !== null && { id: st.id, since: st.since, ...(st.blank === true && { blank: true }) }), keep: was?.keep ?? true, used: now(), live: true, state: 'open' };
    if (was === undefined && st !== null) log(`host: the session kept from before topics (${st.id}, in ${st.cwd}) is General's now`);
    slots.set('', { id: '', e, core: null, kept: null, queue: [], waitSaid: false, lastCaps: null, note: null });
    for (const [k, v] of Object.entries(T.topics)) if (k !== '') slots.set(k, { id: k, e: v, core: null, kept: null, queue: [], waitSaid: false, lastCaps: null, note: null });
  }
  const G = (): Slot => slots.get('')!;
  const liveSlots = (): Slot[] => [...slots.values()].filter((s) => s.core !== null);
  const freeMb = (): number => { try { return (o.freemem ?? (() => freeMemory()))() / (1 << 20); } catch { return Infinity; } };
  /** A session that runs nothing and may be closed (not kept): the longest idle first. */
  const victim = (but: Slot | null): Slot | null => liveSlots().filter((s) => s !== but && !s.e.keep && s.core!.idle()).sort((a, b) => a.e.used - b.e.used)[0] ?? null;

  /** The caps as this topic's chat gets them: its Keep running field, General's the limits too; the topic named; a note of the table's. */
  function decorate(s: Slot, c: Caps, state: 'running' | 'closed' | 'waiting'): Caps {
    const g = s.id === '';
    const opt = (l: number[], cur: number): { value: string; label: string }[] => [...new Set([...l, cur])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: String(n) }));
    const limits: CapsField[] = !g ? [] : [
      { key: 'sessions_max', label: 'Sessions at once', value: String(L.sessions_max), options: opt(Array.from({ length: SESSIONS_CAP }, (_, i) => i + 1), L.sessions_max), live: true, range: RANGE.sessions_max },
      { key: 'memory_floor_mb', label: 'Free memory floor (MB)', value: String(L.memory_floor_mb), options: opt([0, 512, 1024, 2048, 4096, 8192], L.memory_floor_mb), live: true, range: RANGE.memory_floor_mb },
      { key: 'idle_minutes', label: 'Close an idle session after (minutes)', value: String(L.idle_minutes), options: opt([5, 10, 15, 30, 60, 120, 240, 480, 1440], L.idle_minutes), live: true, range: RANGE.idle_minutes },
    ];
    const keep: CapsField = { key: 'keep', label: 'Keep running', value: s.e.keep ? 'on' : 'off', options: toggle, live: true };
    const out: Caps = { ...c, fields: [...c.fields.filter((f) => f.key !== 'keep' && !(LIMIT_KEYS as readonly string[]).includes(f.key)), keep, ...limits],
      ...(!g && { topic: s.id }), state, ...(s.note !== null && { note: s.note }) };
    s.note = null;
    return out;
  }
  /** A topic without a running session: its last caps (else General's) with its entry's values, nothing running. */
  function idleCaps(s: Slot): Caps | null {
    const t = s.lastCaps ?? G().lastCaps;
    if (t === null) return null;
    const val = (f: CapsField): string => (f.key === 'model' ? s.e.model : f.key === 'effort' ? s.e.effort : f.key === 'permissionMode' ? s.e.permissionMode || f.value : f.key === 'progress' ? (s.e.progress === undefined ? f.value : levelOf(s.e.progress) ?? f.value) : f.key === 'thoughts' ? (s.e.thoughts === true ? 'on' : 'off') : f.value);
    const fields = t.fields.map(({ next: _n, run: _r, ...f }) => {
      const v = val(f), options = f.off === undefined && !f.options.some((x) => x.value === v) ? [...f.options, { value: v, label: v || 'Default' }] : f.options;
      return { ...f, value: v, options };
    });
    return { ...t, fields, ...(t.session !== undefined && { session: { ...t.session, folder: s.e.cwd, started: 0, resumed: false, waits: undefined, info: undefined } }) };
  }
  function sendCaps(s: Slot): void {
    if (s.core !== null) { s.core.setting({ ask: 'caps' }); return; }
    const c = idleCaps(s);
    if (c !== null && o.caps !== undefined) void o.caps(decorate(s, c, waitQ.includes(s) ? 'waiting' : 'closed'), topicOf(s)).catch((e: Error) => log(`host: caps: ${e.message}`));
  }
  const tellIn = (s: Slot, text: string): void => {
    void (async () => { for (const p of parts(redact(text))) await o.tell(p, '', topicOf(s)); })().catch((e: Error) => log(`host: ${e.message}`));
  };
  const ev = (s: Slot, label: string, content: Record<string, unknown>): void => {
    if (o.event !== undefined) void o.event({ ...content, ...(s.id !== '' && { topic: s.id }) }, label, topicOf(s)).catch((e: Error) => log(`host: ${label}: ${e.message}`));
  };

  /** A topic's session started (its entry's folder and settings; General: as the host was started, its files). */
  function start(s: Slot, boot = false): void {
    const g = s.id === '', topic = topicOf(s);
    const keep: SessionKeep = g && gen.session !== undefined
      ? { get: () => gen.session!.get(), put: (st) => { gen.session!.put(st); mirror(s, st); } }
      : { get: () => (s.e.id === undefined ? null : { id: s.e.id, cwd: s.e.cwd, model: s.e.model, effort: s.e.effort, permissionMode: s.e.permissionMode, since: s.e.since ?? now(), ...(s.e.blank === true && { blank: true }) }),
        put: (st) => mirror(s, st) };
    s.e.live = true; s.e.used = now();
    const resumedTopics = boot && g ? bootResumed : 0;
    // Its Kept: a held message's id stays in the entry until its turn answered it (done) or the replay dropped it (forget), so a
    // crash before the answer replays it at the next start (audit2 #1: dropped from the entry at the hand-over, kept in memory only).
    const k0 = o.kept?.() ?? memKept();
    s.kept = { hold: (t, id) => k0.hold(t, id), list: () => k0.list(), done: (id) => { k0.done(id); unheld(s, [id]); },
      forget: () => { const l = k0.list().map((x) => x.id); k0.forget(); unheld(s, l); } };
    s.core = o.make({
      ...o.base, name: nm, kept: s.kept, session: keep, noResume: boot ? gen.noResume === true : false,
      tell: (text, label = '') => o.tell(text, label, topic),
      ...(o.tellObj !== undefined && { tellObj: (c: Record<string, unknown>, label: string) => o.tellObj!(c, label, topic) }),
      ...(o.busy !== undefined && { busy: (on: boolean, n: number) => o.busy!(on, n, topic) }),
      ...(o.caps !== undefined && { caps: (c: Caps) => { s.lastCaps = c; return o.caps!(decorate(s, c, 'running'), topic); } }),
      ...(o.event !== undefined && { event: (c: Record<string, unknown>, label: string) => o.event!({ ...c, ...(topic !== null && { topic }) }, label, topic) }),
      // General at the host's start: as the host was started (its flags, its files); later (closed for idle and started again) from its
      // entry, as a topic, so a folder, a new conversation or a setting made while it was closed holds (audit2 #3).
      cwd: g && boot ? gen.cwd : s.e.cwd, ...(g && boot ? { model: gen.model, permissionMode: gen.permissionMode } : { model: s.e.model || undefined, effort: s.e.effort, permissionMode: s.e.permissionMode || undefined }),
      progressOn: s.e.progress, saveProgress: (on) => { s.e.progress = on; save(); if (g) gen.saveProgress?.(on); },
      thoughtsOn: () => (g ? thoughtsG() : s.e.thoughts === true), saveThoughts: (on) => { if (on) s.e.thoughts = true; else delete s.e.thoughts; save(); if (g) o.base.saveThoughts?.(on); },
      saveFolder: (p) => { s.e.cwd = p; save(); if (g) gen.saveFolder?.(p); },
      saveSettings: (x) => { Object.assign(s.e, x); save(); },
      ...(g ? { back: gen.back, loginAtStart: gen.loginAtStart, heal: gen.heal ?? null, ...(resumedTopics > 0 && { backNote: `${resumedTopics} topic${resumedTopics === 1 ? '' : 's'} resumed` }) } : { quiet: true, heal: null }),
      taken: () => liveSlots().filter((x) => x !== s).flatMap((x) => x.core!.codes()),
      turnEnd: () => { s.e.used = now(); save(); setTimeout(pump, 0); },
      ...(o.card !== undefined && { propose: (name: string) => propose(s, name) }),
      saveName: (n) => { nm = n; o.base.saveName?.(n); },
      log: (l) => log(tag(s, l)),
    });
    save();
    if (g && notes !== null) s.core.linkNotices(notes);
  }
  /** Held ids answered or dropped: out of the entry. */
  function unheld(s: Slot, ids: string[]): void {
    if (s.e.held === undefined || !ids.some((id) => s.e.held!.includes(id))) return;
    s.e.held = s.e.held.filter((x) => !ids.includes(x));
    if (s.e.held.length === 0) delete s.e.held;
    if (s.e.held_meta !== undefined) { for (const id of ids) delete s.e.held_meta[id]; if (s.e.held === undefined || Object.keys(s.e.held_meta).length === 0) delete s.e.held_meta; }
    if (slots.get(s.id) === s) save();
  }
  function mirror(s: Slot, st: SessionState): void {
    Object.assign(s.e, { id: st.id, since: st.since, cwd: st.cwd, model: st.model, effort: st.effort, permissionMode: st.permissionMode });
    if (st.blank === true) s.e.blank = true; else delete s.e.blank;
    save();
  }
  /** Closed: its session ends, its id kept (resumed with its next message); kept by nothing in a turn (closable sessions only). */
  function close(s: Slot, why: string): void {
    const c = s.core;
    if (c === null) return;
    s.core = null; s.e.live = false;
    closedSessions += c.sessions();
    save();
    log(tag(s, `host: ${why}: its session closed, its conversation kept for its next message`));
    const p: Promise<void> = c.close().catch((e: Error) => log(`host: ${e.message}`)).finally(() => { closing.delete(p); });
    closing.add(p);
  }
  /** A session for s now, within the limits: true when it runs; false: it waits (the ceiling reached and nothing closable). */
  function ensure(s: Slot): boolean {
    if (s.core !== null) return true;
    if (stopped) return false;
    if (liveSlots().length >= L.sessions_max) {
      const v = victim(s);
      if (v === null) return false;
      close(v, `${liveSlots().length} sessions run, the most at once (${L.sessions_max}), and another topic needs one`);
    }
    if (L.memory_floor_mb > 0) {
      const f = freeMb();
      if (f < L.memory_floor_mb) {
        const v = victim(s);
        if (v !== null) close(v, `free memory ${Math.round(f)} MB, under the floor (${L.memory_floor_mb} MB)`);
        else log(`host: free memory ${Math.round(f)} MB, under the floor (${L.memory_floor_mb} MB), and no session to close: one more starts`);
      }
    }
    start(s);
    return true;
  }
  /** The messages that waited, into the session now running: a held one (spooled by the watcher, its id in the entry) handed to
   *  the session's Kept first, so its turn carries the id and its answer removes the spool file; one taken as no turn (an
   *  approval's answer, a command): done at once. */
  function feed(s: Slot, q: Queued[]): void {
    const held = new Set(s.e.held ?? []);
    for (const m of q) {
      const id = m[1], spooled = id !== undefined && held.has(id);
      if (spooled) s.kept!.hold(m[0], id);
      const r = s.core!.input(...m);
      if (spooled && r !== 'turn' && r !== 'held') s.kept!.done(id);
    }
  }
  /** The topics that wait, in order, as sessions free up. */
  function pump(): void {
    while (waitQ.length > 0 && !stopped) {
      const s = waitQ[0]!;
      if (!ensure(s)) break;
      waitQ.shift(); s.waitSaid = false; s.fullSaid = false;
      feed(s, s.queue.splice(0));
    }
  }
  /** A topic's slot; unknown (made in the app and its card late or lost, or a card new): made with General's folder and settings, told. */
  function slotOf(topic: string | null, make = true): Slot | null {
    const id = topic ?? '', had = slots.get(id);
    if (had !== undefined || !make || !TOPIC_RX.test(id) || deleted.has(id)) return had ?? (topic === null ? G() : null);
    const g = G(), gc = g.core?.caps() ?? null, v = (k: string): string | undefined => gc?.fields.find((f) => f.key === k)?.value;
    const cwd = proposed.get(id) ?? gc?.session?.folder ?? g.e.cwd;
    proposed.delete(id);
    const s: Slot = { id, e: { cwd, model: v('model') ?? g.e.model, effort: v('effort') ?? g.e.effort, permissionMode: v('permissionMode') ?? g.e.permissionMode,
      ...((v('progress') ?? g.e.progress) !== undefined && { progress: keptOf(levelOf(v('progress') ?? g.e.progress) ?? 'off') }), ...((v('thoughts') ?? (thoughtsG() ? 'on' : 'off')) === 'on' && { thoughts: true }),
      keep: false, used: now(), live: false, state: 'open' }, core: null, kept: null, queue: [], waitSaid: false, lastCaps: null, note: null };
    slots.set(id, s);
    save();
    log(`host: topic ${id}: new, working in ${cwd}`);
    tellIn(s, NEW_TOPIC_LINE(tilde(cwd)));
    longCheck();
    return s;
  }
  function longCheck(): void {
    const n = [...slots.values()].filter((s) => s.id !== '' && s.e.state === 'open').length;
    if (n > TOPICS_LONG && T.long_told !== true) { T.long_told = true; save(); tellIn(G(), longLine(n)); }
    else if (n <= TOPICS_LONG && T.long_told === true) { delete T.long_told; save(); }
  }
  /** A session's proposal (proposalOf): a card to the operator, its folder the proposing topic's (the topic made on Create starts there). */
  function propose(s: Slot, name: string): boolean {
    const id = newTopicId();
    const sent = o.card!({ do: 'propose', id, name, icon: '', ...(s.e.cwd.length <= 1024 && { folder: s.e.cwd }) });
    if (sent) { proposed.set(id, s.e.cwd); log(tag(s, `host: proposed a topic (${id})`)); }
    return sent;
  }
  const topicIn = (c: Record<string, unknown> | null): string | null => (typeof c?.['topic'] === 'string' && TOPIC_RX.test(c['topic']) ? c['topic'] : null);
  /** A request in a topic deleted here (its settings page still open): refused, never General's, never the topic made again. */
  const tomb = (id: string): void => { deleted.delete(id); deleted.add(id); if (deleted.size > DELETED_MAX) deleted.delete(deleted.values().next().value!); };
  const gone = (c: Record<string, unknown> | null): boolean => { const t = topicIn(c); if (t === null || !deleted.has(t)) return false; log(`host: topic ${t}: deleted, a request in it refused`); return true; };
  /** A folder or a new conversation for a topic whose session is closed: its entry changed, the next session starts there, fresh. */
  function sessionIdle(s: Slot, c: Record<string, unknown>): 'set' | 'refused' {
    const no = (why: string, reason: string, detail: string): 'refused' => { ev(s, SESSION_LABEL, { event: 'refused', why, reason, detail }); return 'refused'; };
    if (c['do'] === 'folder') {
      const f = folderOf(root, c['path']);
      if (!('path' in f)) return no('folder', f.error, f.detail);
      s.e.cwd = f.path;
    } else if (c['do'] !== 'new') return no('', 'body', 'do: new or folder');
    delete s.e.id; delete s.e.since; delete s.e.blank;
    save();
    // General: its own files too (the folder chosen, the conversation kept: cleared), which its next session and the next start read.
    if (s.id === '') {
      if (c['do'] === 'folder') gen.saveFolder?.(s.e.cwd);
      const st = gen.session?.get() ?? null;
      if (st !== null) gen.session!.put({ ...st, cwd: s.e.cwd, blank: true });
    }
    ev(s, SESSION_LABEL, { event: 'set', why: c['do'], folder: s.e.cwd });
    tellIn(s, c['do'] === 'folder' ? `The work folder is now ${s.e.cwd}: a new conversation starts there with this topic's next message` : 'A new conversation starts with this topic\'s next message');
    sendCaps(s);
    return 'set';
  }

  // At the start: General, then the topics whose session ran when the host stopped (or kept running), up to the ceiling.
  const resumable = [...slots.values()].filter((s) => s.id !== '' && s.e.state === 'open' && (s.e.live || s.e.keep)).sort((a, b) => Number(b.e.keep) - Number(a.e.keep) || b.e.used - a.e.used)
    .slice(0, Math.max(0, L.sessions_max - 1));
  for (const s of slots.values()) s.e.live = false;
  const bootResumed = resumable.filter((s) => s.e.id !== undefined && s.e.blank !== true).length;
  start(G(), true);
  for (const s of resumable) start(s, true);
  if (resumable.length > 0) log(`host: ${resumable.length} topic session${resumable.length === 1 ? '' : 's'} started again (${resumable.map((s) => s.id).join(', ')})`);
  save();
  // The messages that waited when the host stopped: read back from the spool (gone there: taken by an inbox), the topic waits again.
  let heldBack = false;
  for (const s of slots.values()) {
    const ids = s.e.held ?? [];
    if (ids.length === 0) continue;
    heldBack = true;
    if (wk !== null) for (const id of ids) wk.hold('', id);
    const have = new Map((wk?.list() ?? []).map((x) => [x.id, x.text]));
    // With what each came with (the quoted line, the reply key, an agent's: the loop guard counts it), as the route gave it.
    const meta = s.e.held_meta ?? {};
    s.queue = ids.filter((id) => have.has(id)).map((id): Queued => [have.get(id)!, id, meta[id]?.quote ?? null, meta[id]?.key ?? null, meta[id]?.agent === true]);
    s.e.held = ids.filter((id) => have.has(id));
    if (s.e.held_meta !== undefined) { s.e.held_meta = Object.fromEntries(Object.entries(s.e.held_meta).filter(([id]) => have.has(id))); if (Object.keys(s.e.held_meta).length === 0) delete s.e.held_meta; }
    if (s.queue.length === 0) { delete s.e.held; continue; }
    if (s.core !== null) feed(s, s.queue.splice(0)); else waitQ.push(s);
  }
  if (heldBack) save();
  if (waitQ.length > 0) { log(`host: ${waitQ.length} topic${waitQ.length === 1 ? '' : 's'} with messages kept from before the restart wait for a session`); pump(); }
  const timer = setInterval(() => { void tick(); }, o.tickMs ?? TICK_MS);
  timer.unref();

  async function tick(): Promise<void> {
    if (stopped) return;
    const t = now(), idleMs = L.idle_minutes * 60_000;
    for (const s of liveSlots()) {
      if (s.e.keep && s.e.state === 'open') continue;
      if (s.core!.idle() && (s.e.state === 'closed' || t - s.e.used >= idleMs)) close(s, s.e.state === 'closed' ? 'the topic was closed' : `idle for ${L.idle_minutes} min`);
    }
    pump();
  }
  /** The limits and Keep running (the table's own settings) → 'now' or 'refused' (its note in the caps); else null (the session's). */
  function own(s: Slot, c: Record<string, unknown>): 'now' | 'refused' | null {
    const key = c['key'], value = c['value'];
    if (key === 'keep') {
      if (value !== 'on' && value !== 'off') { s.note = 'Keep running: on or off'; sendCaps(s); return 'refused'; }
      s.e.keep = value === 'on'; save(); log(tag(s, `host: keep running ${value}`)); sendCaps(s);
      return 'now';
    }
    if (typeof key !== 'string' || !(LIMIT_KEYS as readonly string[]).includes(key)) return null;
    const k = key as LimitKey, n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(n) || n < RANGE[k][0] || n > RANGE[k][1]) { G().note = `${k}: a whole number from ${RANGE[k][0]} to ${RANGE[k][1]}`; sendCaps(G()); return 'refused'; }
    L[k] = n; save(); log(`host: ${k} ${n}`);
    sendCaps(G());
    pump();
    if (k === 'idle_minutes') void tick();
    return 'now';
  }

  const api: Topics = {
    input(text, id, quote, key, agent, topic) {
      // An approval's answer: to the session that asked, whichever chat it came from (codes are unique host-wide).
      const a = approvalOf(text);
      if (a !== null) { const w = liveSlots().find((s) => s.core!.codes().includes(a.code)); if (w !== undefined) return w.core!.input(text, id, quote, key, agent); }
      if (topic != null && deleted.has(topic)) log(`host: topic ${topic}: deleted, its message goes to General`);
      const s = slotOf(topic ?? null) ?? G();
      if (s.e.state === 'closed') { s.e.state = 'open'; longCheck(); }
      s.e.used = now();
      if (s.core === null && (waitQ.includes(s) || !ensure(s))) {
        // HELD_MAX wait already: this one stays in the spool (held: the watcher spools it), never queued nor kept in the table, so
        // the queue and the table never disagree (audit2 #9: the table dropped the oldest ids, the queue still gave them in).
        if (s.queue.length >= HELD_MAX) {
          if (!s.fullSaid) { s.fullSaid = true; log(tag(s, `host: ${HELD_MAX} messages wait for a session: the rest stay in the spool`)); tellIn(s, fullLine(HELD_MAX)); }
          return 'held';
        }
        s.queue.push([text, id, quote, key, agent]);
        if (!waitQ.includes(s)) waitQ.push(s);
        // Held, not taken: the watcher spools it, its id kept in the table (a restart reads it back; else it lived in memory only).
        if (id !== undefined && HELD_RX.test(id)) {
          s.e.held = [...(s.e.held ?? []).filter((x) => x !== id), id].slice(-HELD_MAX);
          const m: HeldMeta = { ...(typeof quote === 'string' && quote !== '' && quote.length <= META_MAX && { quote }), ...(typeof key === 'string' && key !== '' && key.length <= META_MAX && { key }), ...(agent === true && { agent: true as const }) };
          if (Object.keys(m).length > 0) s.e.held_meta = { ...s.e.held_meta, [id]: m };
        }
        save();
        if (!s.waitSaid) { s.waitSaid = true; log(tag(s, `host: waits for a session (${liveSlots().length} running, at most ${L.sessions_max})`)); tellIn(s, waitingLine(liveSlots().length)); }
        return 'held';
      }
      save();
      return s.core!.input(text, id, quote, key, agent);
    },
    data(m, ch) { const g = G(); if (!ensure(g)) return 'spooled'; g.e.used = now(); return g.core!.data(m, ch); },
    async notice(text) { const g = G(); if (g.core !== null) return g.core.notice(text); for (const p of parts(redact(text))) await o.tell(p, '', null); },
    sessions: () => closedSessions + liveSlots().reduce((n, s) => n + s.core!.sessions(), 0),
    down: () => G().core?.down() ?? null,
    setting(content) {
      const c = objOf(content);
      if (gone(c)) return 'refused';
      const s = slotOf(topicIn(c)) ?? G();
      if (c?.['ask'] === 'caps') { sendCaps(s); return 'asked'; }
      // The name given in the app: the host's, said by every session from now on.
      if (c !== null && c['name'] !== undefined) {
        let r: ReturnType<Core['setting']> = 'refused';
        for (const x of liveSlots()) { const y = x.core!.setting(content); if (x.id === '' || r === 'refused') r = y; }
        return r;
      }
      if (c !== null) { const r = own(s, c); if (r !== null) return r; }
      // The folder through the settings: as the Session card's (sigelo-host-session/0 {do: "folder"}).
      if (c?.['key'] === 'folder') return api.sessionReq({ do: 'folder', path: c['value'], ...(s.id !== '' && { topic: s.id }) }) === 'refused' ? 'refused' : 'now';
      if (s.core !== null) return s.core.setting(content);
      // A closed session: its entry set, checked against the choices its caps (else General's) offer.
      const st = settingOf(c), f = st === null ? undefined : idleCaps(s)?.fields.find((x) => x.key === st.key);
      if (st === null || f === undefined || f.off !== undefined || !f.options.some((x) => x.value === st.value) || !['model', 'effort', 'permissionMode', 'progress', 'thoughts', 'empty_followup'].includes(st.key)) {
        s.note = st === null ? 'Not a setting' : f === undefined ? `${st.key}: not known until this topic's session runs` : f.off ?? `${f.label ?? st.key}: not one of its choices`;
        sendCaps(s); return 'refused';
      }
      if (st.key === 'progress') { s.e.progress = keptOf(levelOf(st.value) ?? 'off'); if (s.id === '') gen.saveProgress?.(s.e.progress); }
      // The empty-answer follow-up: the host's, for every topic (kept beside the spool).
      else if (st.key === 'empty_followup') o.base.saveFollowup?.(st.value === 'on');
      else if (st.key === 'thoughts') { if (st.value === 'on') s.e.thoughts = true; else delete s.e.thoughts; if (s.id === '') o.base.saveThoughts?.(st.value === 'on'); } else s.e[st.key as 'model' | 'effort' | 'permissionMode'] = st.value;
      save(); sendCaps(s);
      return 'now';
    },
    name: () => G().core?.name() ?? nm,
    caps: () => G().core?.caps() ?? null,
    capsOf(topic) { const s = slotOf(topic, false); return s === null ? null : s.core?.caps() ?? idleCaps(s); },
    dirsReq(content) {
      const c = objOf(content);
      if (gone(c)) return 'refused';
      const s = slotOf(topicIn(c)) ?? G();
      if (s.core !== null) return s.core.dirsReq(content);
      const id = typeof c?.['id'] === 'string' && /^[\w-]{1,32}$/.test(c['id']) ? c['id'] : '', p = c?.['path'], into = c?.['into'] ?? '';
      const a: DirsAnswer = typeof p !== 'string' || typeof into !== 'string' ? { error: 'body', detail: 'path: a string', root } : listDirs(root, p, into, s.e.cwd);
      ev(s, DIRS_LABEL, { ...a, ...(id !== '' && { id }) });
      return 'error' in a ? 'refused' : 'answered';
    },
    sessionReq(content) {
      const c = objOf(content);
      if (gone(c)) return 'refused';
      const s = slotOf(topicIn(c)) ?? G();
      if (s.core !== null) return s.core.sessionReq(content);
      return c === null ? 'refused' : sessionIdle(s, c);
    },
    loginReq(content) { const s = slotOf(topicIn(objOf(content)), false); const c = s?.core ?? G().core; return c === null ? 'refused' : c.loginReq(content); },
    linkNotices(l) { notes = l; G().core?.linkNotices(l); },
    card(content) {
      const c = objOf(content), id = c?.['id'], d = c?.['do'];
      if (typeof id !== 'string' || !TOPIC_RX.test(id) || typeof d !== 'string') return 'refused';
      const s = slots.get(id);
      if (d === 'new') {
        // Made again in the app (its own id): no longer a deleted one.
        if (deleted.delete(id)) save();
        // The operator's New topic sheet: the session's folder (inside the host's folders, as the Session card's), model and
        // effort (picked from General's caps); taken when the card makes the topic here, else General's.
        const f = s === undefined && c!['folder'] !== undefined ? folderOf(root, c!['folder']) : null;
        if (f !== null) { if ('path' in f) proposed.set(id, f.path); else log(`host: topic ${id}: its folder refused (${f.detail}): General's`); }
        const x = slotOf(id)!;
        if (s === undefined) for (const k of ['model', 'effort'] as const) { const v = c![k]; if (typeof v === 'string' && SETTING_RX.test(v)) x.e[k] = v; }
        x.e.state = 'open'; save(); longCheck();
      }
      else if (s === undefined) { if (d === 'delete' && !deleted.has(id)) { tomb(id); save(); } return 'taken'; }
      else if (d === 'open') { s.e.state = 'open'; save(); longCheck(); }
      else if (d === 'close') { s.e.state = 'closed'; save(); if (s.core?.idle() === true) close(s, 'the topic was closed'); longCheck(); }
      else if (d === 'delete') {
        const q = waitQ.indexOf(s);
        if (q >= 0) waitQ.splice(q, 1);
        // Its held messages: out of the spool with it (never given to a session, nor replayed by the next start).
        for (const id of new Set([...(s.e.held ?? []), ...s.queue.flatMap((m) => (m[1] === undefined ? [] : [m[1]]))])) { wk?.done(id); s.kept?.done(id); }
        s.queue = [];
        if (s.core !== null) close(s, 'the topic was deleted');
        slots.delete(id); tomb(id);
        save(); longCheck();
        log(`host: topic ${id}: deleted, its entry gone`);
      }
      return 'taken';
    },
    idle: () => liveSlots().every((s) => s.core!.idle()),
    codes: () => liveSlots().flatMap((s) => s.core!.codes()),
    approve: (tool, what) => G().core?.approve(tool, what) ?? Promise.resolve(null),
    // A task's turn runs in General's session (startHost giveTask): its cancel goes there.
    cancelTask: (id) => G().core?.cancelTask(id) ?? 'none',
    live: () => liveSlots().map((s) => s.id),
    waiting: () => waitQ.map((s) => s.id),
    table: () => keepT.get(),
    coreOf: (topic) => slots.get(topic ?? '')?.core ?? null,
    tick,
    async close() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      // What ran when the host stopped is started again at the next start (live kept as it is).
      const live = liveSlots();
      await Promise.all([...live.map((s) => s.core!.close()), ...closing]);
      save();
    },
  };
  return api;
}
