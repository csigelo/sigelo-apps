// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The host's queue (HOST.md "The host's queue"): how a hosted agent's own `sigelo-agent` commands act as the hosted identity
 * while no identity reaches its session (sessionEnv strips SIGELO_IDENTITY and every key variable; that guard stays). The host
 * gives the session one variable, QUEUE_ENV, a directory beside its spool (queuePath) that holds no identity information. The
 * CLI (cli.ts), given no identity and that variable, writes a request there for a queueable verb (queueOf): the verb, its
 * arguments and, for each file, its absolute path and SHA-256; it waits for the host to take it, then for the result, prints the
 * result's stdout and stderr and exits with its code. The host (serveQueue) checks the request, asks the operator first when it
 * goes to anyone else (a card, as the agent's other sends), runs the verb as itself (the CLI with --identity, the host's own
 * environment) and writes the result. A key- or identity-changing verb is no queueable verb: from the session it runs as before
 * (and finds no identity). A queued send is always a plain message: no --label, no --progress (the host's and its app's labels are the carrier's
 * HOST_SEND alone, carrier.mjs hostOwned), its text through the host's redact as every text queued to anyone. inbox is the
 * host's to answer (QueueHost.inbox: what it gave the session as turns), never the CLI's: the spool and the operator's held
 * messages stay the host's. A file outside every session's work folder, or changed since its hash, is refused; one that is not
 * is copied once (one open descriptor, hashed as it is read) into a directory of the host's, and the copy is what goes (a
 * transfer's kept until no record of it sends it any more: the watcher reads it later). Each
 * request one line in the host's log (the verb, the recipient, the outcome; never a text).
 *   <dir>/<id>.json         the request (the CLI writes it whole: .tmp, then renamed)
 *   <id>.json.taken         the host took it (renamed)
 *   <id>.done.json          the result {ok, code, out, err}, read and deleted by the CLI
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, createReadStream, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { flagKinds as contactFlags } from './sigelo-agent-contact.ts';
import { clean } from './sigelo-agent-guard.ts';
import { flagKinds as groupFlags } from './sigelo-agent-group.ts';
import { FILE_FLAGS as MARKET_FILE_FLAGS, flagKinds as marketFlags } from './sigelo-agent-market.ts';
import { flagKinds as taskFlags } from './sigelo-agent-task.ts';
import { flagKinds as transferFlags } from './sigelo-agent-transfer.ts';

export const QUEUE_ENV = 'SIGELO_HOST_QUEUE';
/** The session's own token (each session of the host its own, in its environment beside QUEUE_ENV): the CLI puts it in each
 *  request, so the host credits a card to the session that asked (its turn running, else its last: a background command's). */
export const SESSION_ENV = 'SIGELO_HOST_SESSION';
/** The guide for the hosted agent (HOSTED-AGENT.md; `sigelo-agent help hosted`): its text without the licence line, or null. */
export function hostedGuide(): string | null {
  for (const f of [join(import.meta.dirname, 'HOSTED-AGENT.md'), join(import.meta.dirname, '..', 'HOSTED-AGENT.md')]) {
    try { return readFileSync(f, 'utf8').replace(/^<!--[^\n]*-->\n/, ''); } catch {}
  }
  return null;
}
/** The queue directory beside a spool (<name>.spool → <name>.queue). */
export const queuePath = (spool: string): string => (/\.spool$/.test(spool) ? spool.replace(/\.spool$/, '.queue') : `${spool}.queue`);
/** How long the CLI waits for the host to take a request, and for its result (a card waits for the operator; a transfer runs). */
export const TAKE_MS = 30_000, RESULT_MS = 3 * 3600_000, OUT_MAX = 256 * 1024, POLL_MS = 250;

/** Never queued: who acts is the host's to say. */
const IDENTITY_FLAGS = ['--identity', '--operator'];
/** A verb's flags: 1 takes the next word, 0 stands alone, 2 every word up to the next flag. */
type Kinds = ReadonlyMap<string, 0 | 1 | 2>;
/** cli.ts's own verbs that queue (their flags as cli.ts reads them; cli.ts is the entry, so the table is here). */
const CLI_FLAGS: Record<string, Kinds> = { receive: new Map([['--account', 1]]), invoice: new Map([['--addr', 1], ['--amount', 1], ['--memo', 1], ['--ttl', 1]]), whoami: new Map() };
/** Each queueable verb's flags from the module that parses them (one table: the verb's own), for its sub-verb when it has some. */
function kindsOf(verb: string, sub: string | undefined): { kinds: Kinds; from: number } | null {
  switch (verb) {
    case 'send': case 'send-file': case 'inbox': case 'contacts': case 'send-status': { const k = contactFlags(verb); return k === null ? null : { kinds: k, from: 0 }; }
    case 'receive': case 'invoice': case 'whoami': return { kinds: CLI_FLAGS[verb]!, from: 0 };
    case 'transfer': { const k = sub === undefined ? null : transferFlags(sub); return k === null ? null : { kinds: k, from: 1 }; }
    case 'group': { const k = sub === undefined ? null : groupFlags(sub); return k === null ? null : { kinds: k, from: 1 }; }
    case 'task': { const k = sub === undefined ? null : taskFlags(sub); return k === null ? null : { kinds: k, from: 1 }; }
    case 'market': return { kinds: marketFlags(), from: 0 };
    default: return null;
  }
}
type Parsed = { p: { w: string; i: number }[]; vals: Map<string, number[]> } | { bad: string };
/** The arguments read as the verb reads them: its positionals and each flag's value indexes; a flag it does not know, a flag
 *  given twice, one without its value, or a "--" anywhere (the verb would read what follows as no flag: the host's --identity
 *  too): bad. */
function parseWith(args: string[], kinds: Kinds, from: number): Parsed {
  const p: { w: string; i: number }[] = [], vals = new Map<string, number[]>();
  for (let i = 0; i < from && i < args.length; i++) p.push({ w: args[i]!, i });
  for (let i = from; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') return { bad: '"--" is never queued: every flag is read as a flag' };
    if (!a.startsWith('--')) { p.push({ w: a, i }); continue; }
    const k = kinds.get(a);
    if (k === undefined) return { bad: `unknown flag ${a.slice(0, 40)}` };
    if (vals.has(a)) return { bad: `${a} given twice` };
    const at: number[] = [];
    if (k === 1) { if (i + 1 >= args.length) return { bad: `${a} needs a value` }; at.push(++i); }
    if (k === 2) while (i + 1 < args.length && !args[i + 1]!.startsWith('--')) at.push(++i);
    vals.set(a, at);
  }
  return { p, vals };
}
/** The market's verbs that only read (no card). */
const MARKET_READ = new Set(['list', 'search', 'taxonomy', 'orders']);
/** A queueable command: its recipient (null: none), the argument indexes that are files, whether it needs the operator's card
 *  when the recipient is not the operator (to) or always (always), the argument indexes that are text for someone (texts: through
 *  the host's redact), sub: whether its first argument is a sub-verb (the host's flags go after it), name: the sub-verb as read
 *  (the card's), refused: why the host never
 *  runs it (said, nothing queued); null: not queueable (it runs as before). */
export interface Queued { verb: string; to: string | null; files: number[]; card: 'to' | 'always' | 'never'; texts?: number[]; sub?: boolean; name?: string; refused?: string; named?: number[] }
/** The flags whose value is text for someone (redacted as the positional text is). */
const TEXT_FLAGS = ['--text', '--title', '--result', '--reason', '--memo'];
export function queueOf(verb: string, args: string[]): Queued | null {
  if (args.some((a) => IDENTITY_FLAGS.includes(a) || a === '--help' || a === '-h')) return null;
  const sub0 = args[0] !== undefined && !args[0].startsWith('-') ? args[0] : undefined;
  // Which shapes queue at all (else null: it runs as before, and finds no identity).
  const queues = ['send', 'send-file', 'send-status', 'inbox', 'receive', 'invoice', 'whoami', 'contacts', 'market'].includes(verb) || (verb === 'transfer' && ['send', 'list', 'resume'].includes(sub0 ?? ''))
    || (verb === 'group' && sub0 === 'send') || (verb === 'task' && ['propose', 'list', 'show'].includes(sub0 ?? ''));
  if (!queues) return null;
  const k = kindsOf(verb, sub0);
  if (k === null) return null;
  const pr = parseWith(args, k.kinds, k.from), sub = k.from === 1;
  if ('bad' in pr) return { verb, to: null, files: [], card: 'always', sub, refused: `${verb}: ${pr.bad}` };
  const { p, vals } = pr, s = p[0]?.w, texts = (from: { i: number }[]): number[] => [...from.map((x) => x.i), ...TEXT_FLAGS.flatMap((f) => vals.get(f) ?? [])];
  const r = shapeOf(verb, p, vals, s, sub, texts);
  if (r === null || r.refused !== undefined) return r;
  // named: the argument indexes the card names apart (the sub-verb in the tool's name, the recipient after "to"); the rest is listed.
  const named: number[] = [];
  if (r.name !== undefined && p[0] !== undefined) named.push(p[0].i);
  if (r.to !== null) { const x = p.find((y) => y.w === r.to && !named.includes(y.i)); if (x !== undefined) named.push(x.i); }
  return { ...r, named };
}
function shapeOf(verb: string, p: { w: string; i: number }[], vals: Map<string, number[]>, s: string | undefined, sub: boolean, texts: (from: { i: number }[]) => number[]): Queued | null {
  switch (verb) {
    // A plain message only: a label (the host's cards, settings, progress lines are labels) is never the session's to choose.
    // --progress (a progress line in the host's place): the host's own progress lines are the only ones from a hosted identity.
    case 'send': return p.length < 1 ? null : vals.has('--label') || vals.has('--progress') || vals.has('--progress-done')
      ? { verb, to: p[0]!.w, files: [], card: 'to', refused: `send: no ${vals.has('--label') ? '--label' : '--progress'} from a hosted session: a queued send is a plain message` }
      : { verb, to: p[0]!.w, files: [], card: 'to', texts: texts(p.slice(1)) };
    case 'send-file': return p.length === 2 ? { verb, to: p[0]!.w, files: [p[1]!.i], card: 'to' } : null;
    case 'inbox': case 'receive': case 'invoice': case 'whoami': case 'contacts': case 'send-status': return { verb, to: null, files: [], card: 'never', texts: texts([]) };
    case 'transfer': return s === 'send' && p.length >= 3 ? { verb, to: p[1]!.w, files: p.slice(2).map((x) => x.i), card: 'to', sub, name: s }
      : s === 'list' || (s === 'resume' && p.length === 2) ? { verb, to: null, files: [], card: 'never', sub, name: s } : null;
    // group send <group> --file <path>: the file copied as for send-file; its --caption through the redact as the text.
    case 'group': return s === 'send' && p.length >= 2 ? { verb, to: null, files: vals.get('--file') ?? [], card: 'always', texts: [...texts(p.slice(2)), ...(vals.get('--caption') ?? [])], sub, name: s } : null;
    case 'task': return s === 'propose' && p.length >= 3 ? { verb, to: vals.has('--group') ? null : p[1]!.w, files: [], card: vals.has('--group') ? 'always' : 'to', texts: texts(p.slice(2)), sub, name: s }
      : s === 'list' || s === 'show' ? { verb, to: null, files: [], card: 'never', sub, name: s } : null;
    case 'market': {
      if (s === undefined) return null;
      // Every file the market reads (deliver's, --cover, --media, --digital, --gallery, --text-file, --i18n-file): the work-folder and hash rule.
      const files = [...(s === 'deliver' && p[2] !== undefined ? [p[2].i] : []), ...[...MARKET_FILE_FLAGS].flatMap((f) => vals.get(f) ?? [])].sort((x, y) => x - y);
      return MARKET_READ.has(s) || (s === 'requests' && p.length === 1) ? { verb, to: null, files, card: files.length > 0 ? 'always' : 'never', name: s }
        : { verb, to: null, files, card: 'always', texts: [...TEXT_FLAGS.flatMap((f) => vals.get(f) ?? [])], name: s };
    }
    default: return null;
  }
}
/** The file copied once into dir (its name kept: send-file sends it), through one descriptor opened without following a link,
 *  hashed as it is read → the copy and its SHA-256; what is sent is the copy, so a file swapped after the check never goes. */
function copyOnce(real: string, dir: string): { copy: string; sha256: string; size: number; at: string } {
  const fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let out = -1;
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a file');
    // Where the descriptor really points (Linux: /proc/self/fd), so a folder swapped between the check and the open is seen.
    let at = real;
    try { at = realpathSync(`/proc/self/fd/${fd}`); } catch {}
    const copy = join(dir, basename(real)), h = createHash('sha256'), buf = Buffer.alloc(1 << 20);
    out = openSync(copy, 'wx', 0o600);
    let size = 0;
    for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) { h.update(buf.subarray(0, n)); writeSync(out, buf, 0, n); size += n; }
    return { copy, sha256: h.digest('hex'), size, at };
  } finally { closeSync(fd); if (out >= 0) closeSync(out); }
}
/** A file the host sends for its agent (the queue's, a channel reply's attach line): inside one of the work folders, opened once
 *  without following a link, copied into a fresh directory under filesDir while hashed; the copy is what goes, so a swap or a link
 *  after this check never sends another file. → the copy (its size, hash, where the original really is), or why not. */
export function takeFile(path: string, folders: string[], filesDir: string, max = Infinity): { copy: string; sha256: string; size: number; at: string; dir: string } | { bad: string } {
  let real = '';
  try { real = realpathSync(path); } catch { return { bad: `${path}: not found` }; }
  try { if (!statSync(real).isFile()) return { bad: `${path}: not a file` }; } catch { return { bad: `${path}: not found` }; }
  if (!inside(real, folders)) return { bad: `${path}: outside the agent's work folder: only files inside it are sent` };
  let dir: string | undefined;
  try {
    mkdirSync(filesDir, { recursive: true, mode: 0o700 });
    dir = mkdtempSync(join(filesDir, 'c-'));
    const c = copyOnce(real, dir);
    const no = (bad: string): { bad: string } => { rmSync(dir!, { recursive: true, force: true }); return { bad }; };
    if (!inside(c.at, folders)) return no(`${path}: outside the agent's work folder: only files inside it are sent`);
    if (c.size > max) return no(`${path}: over ${max} bytes`);
    return { ...c, dir };
  } catch (e) { if (dir !== undefined) rmSync(dir, { recursive: true, force: true }); return { bad: `${path}: could not be read (${(e as Error).message})` }; }
}
const sha256 = (file: string): Promise<string> => new Promise((ok, no) => {
  const h = createHash('sha256'), s = createReadStream(file);
  s.on('data', (d) => h.update(d)); s.on('error', no); s.on('end', () => ok(h.digest('hex')));
});
type Request = { v: 1; verb: string; args: string[]; files: { i: number; path: string; sha256: string }[]; session?: string };
type Result = { ok: boolean; code: number; out: string; err: string };

// ── the CLI's side ──────────────────────────────────────────────────────────────────────────────

/** The CLI in a hosted session: the request written (each file made absolute against cwd and hashed; a "-" argument the text of
 *  stdin), taken by the host within TAKE_MS, its result printed → the exit code. */
export async function askHost(dir: string, verb: string, rest: string[], q: Queued, o: { cwd?: string; stdin?: () => string; print?: (out: string, err: string) => void; env?: NodeJS.ProcessEnv } = {}): Promise<number> {
  const cwd = o.cwd ?? process.cwd(), print = o.print ?? ((a, b) => { if (a) process.stdout.write(a); if (b) process.stderr.write(b); });
  const say = (s: string): number => { print('', `sigelo-agent: ${s}\n`); return 1; };
  if (q.refused !== undefined) return say(`${q.refused}: nothing was sent`);
  if (!isAbsolute(dir) || !existsSync(dir)) return say(`${QUEUE_ENV} is not the host's queue (${dir}): is the host running?`);
  const args = [...rest];
  let stdin: string | null = null;
  for (let i = 0; i < args.length; i++) if (args[i] === '-' && !q.files.includes(i)) args[i] = stdin ??= (o.stdin ?? (() => readFileSync(0, 'utf8')))();
  const files: Request['files'] = [];
  for (const i of q.files) {
    const f = resolve(cwd, args[i]!);
    try { if (!statSync(f).isFile()) return say(`${args[i]}: not a file`); } catch { return say(`${args[i]}: not found`); }
    args[i] = f; files.push({ i, path: f, sha256: await sha256(f) });
  }
  const id = randomBytes(8).toString('hex'), f = join(dir, `${id}.json`), done = join(dir, `${id}.done.json`);
  const session = (o.env ?? process.env)[SESSION_ENV];
  writeFileSync(`${f}.tmp`, JSON.stringify({ v: 1, verb, args, files, ...(typeof session === 'string' && SESSION_RX.test(session) && { session }) } satisfies Request), { mode: 0o600, flag: 'wx' });
  renameSync(`${f}.tmp`, f);
  const t0 = Date.now();
  for (;;) {
    if (existsSync(done)) {
      const r = JSON.parse(readFileSync(done, 'utf8')) as Result;
      rmSync(done, { force: true });
      print(r.out, r.err);
      return r.code;
    }
    if (existsSync(f) && Date.now() - t0 > TAKE_MS) {
      try { rmSync(f); } catch {}
      return say(`the host did not take the ${verb} within ${TAKE_MS / 1000} s: is it running? nothing was done`);
    }
    if (Date.now() - t0 > RESULT_MS) return say(`the host took the ${verb} but gave no result within ${RESULT_MS / 3600_000} h`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

// The refusal after a card (cluster-worker item 7): what the operator did (denied, or no answer in time) and why the card was
// asked at all (the queue's rule), never "did not allow it" for a card that timed out. The reasons as HOSTED-AGENT.md lists them.
export const MEMBER_TURN = 'in a group member\'s turn every command asks', GROUP_ASKS = 'a group post asks unless that group\'s send switch is on',
  ALWAYS_ASKS = 'this command always asks', TO_OTHERS = 'it goes to someone other than your operator';
export const refusedText = (yes: false | null, why: string, done: 'sent' | 'read'): string => (yes === false
  ? `denied: your operator answered no on the card (asked because ${why}): nothing was ${done}`
  : `your operator did not answer the card in time (asked because ${why}): nothing was ${done}; ask again later, or say what you need in your final text`);

// ── the host's side ─────────────────────────────────────────────────────────────────────────────

export interface QueueHost {
  dir: string;
  /** Where the host keeps its copies of queued files (a directory of its own, never the queue; default: the system's temp). */
  files?: string;
  /** The hosted identity's file: the verb runs with --identity it, in the host's own environment. */
  identity: string;
  /** The operator as the contact store names them: a request to them needs no card. */
  operator(): { name: string; did: string } | null;
  /** The work folders of the sessions running now (a file must be inside one). */
  folders(): string[];
  /** The operator's card: true allowed, false denied, null no answer in time, a string: not asked (why: the card cap, the session
   *  gone). session: the asking session's token (SESSION_ENV), undefined when the request named none. */
  approve(tool: string, what: string, session?: string): Promise<boolean | null | string>;
  /** A group whose send switch is on (by its gid; the operator's, on by default in an own group): its `group send` runs without a card. */
  groupAuto?(gid: string): boolean;
  /** The asking session's turn is a group member's (sigelo-agent-host.ts memberTurn): every request a card, the inbox too, the
   *  send switch not applied. session: as approve's. */
  strict?(session?: string): boolean;
  /** A group the hosted identity is a member of, by its gid or its name → its gid and name (the cards name it); null: none such. */
  group?(ref: string): { gid: string; name: string } | null;
  /** The host's redact (sigelo-agent-host.ts): every text queued to anyone goes through it. */
  redact(s: string): string;
  /** What the host gave the session as turns (the queue's inbox; none: an empty list). */
  inbox?(): unknown[];
  log(line: string): void;
  /** Runs the CLI (tests: a fake). */
  run?(args: string[]): Promise<{ code: number; out: string; err: string }>;
}
const cliPath = (): string => join(import.meta.dirname, import.meta.filename.endsWith('.ts') ? 'cli.ts' : 'cli.js');
/** The CLI run as the host itself (args with its --identity); stdin: a text given on its standard input (a "-" argument's). */
export function runCli(args: string[], stdin?: string): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    // The host acting as itself: never a hosted session (no queue variable, whatever this process's environment holds).
    const env = { ...process.env }; delete env[QUEUE_ENV];
    const p = spawn(process.execPath, [cliPath(), ...args], { stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], env });
    if (stdin !== undefined) { p.stdin?.on('error', () => {}); p.stdin?.end(stdin); }
    let out = '', err = '';
    p.stdout!.on('data', (d: Buffer) => { if (out.length < OUT_MAX) out += String(d); });
    p.stderr!.on('data', (d: Buffer) => { if (err.length < OUT_MAX) err += String(d); });
    p.on('error', (e) => done({ code: 1, out, err: `${err}sigelo-agent: ${e.message}\n` }));
    p.on('close', (code) => done({ code: code ?? 1, out, err }));
  });
}
/** A queued transfer's copy waits this long before a sweep may take it (its record written meanwhile); sweeps this often. */
export const KEPT_GRACE_MS = 10 * 60_000, SWEEP_MS = 60_000;
/** A transfer record over for good (transfer-engine.mjs OVER): its file is no longer read. */
const over = (r: { state?: unknown; reason?: unknown }): boolean => ['done', 'declined', 'cancelled', 'expired', 'relayed'].includes(String(r.state)) || (r.state === 'failed' && !['no_path', 'cancelled', 'ice_timeout', 'tor', 'land'].includes(String(r.reason)));
/** The files the identity's outgoing transfers still send (<base>.transfers.json, transfer-node.mjs transfersPath); unreadable: none. */
export function sending(identity: string): Set<string> {
  const out = new Set<string>();
  try {
    const s = JSON.parse(readFileSync(`${identity.replace(/\.json$/, '')}.transfers.json`, 'utf8')) as { out?: Record<string, { file?: unknown; state?: unknown; reason?: unknown }> };
    for (const r of Object.values(s.out ?? {})) if (typeof r?.file === 'string' && !over(r)) out.add(r.file);
  } catch {}
  return out;
}
/** A queued command's arguments as its card lists them (Queued.named left out: they are named apart). */
function cardArgs(args: string[], q: Queued, reals: Map<number, string>, sizes: Map<number, number>): string {
  return args.flatMap((a, i) => {
    if (q.named?.includes(i) === true) return [];
    if (q.files.includes(i)) { const f = reals.get(i) ?? a; return [`${dirname(f)}${sep}${quoted(basename(f))} (${sizes.get(i) ?? 0} bytes)`]; }
    return [quoted(a)];
  }).join(' ');
}
/** A group-addressed command's card (`group send`, `task propose --group`) as a plain sentence: what it does and the group by its
 *  name (its gid only when no group of that name or gid is known here), then the text whole, the other flags after it; else null. */
function groupCard(verb: string, args: string[], q: Queued, h: QueueHost, reals: Map<number, string>, sizes: Map<number, number>): { tool: string; what: string } | null {
  const named = (ref: string): string => h.group?.(ref)?.name ?? ref;
  if (verb === 'group' && q.name === 'send') {
    const gi = args.findIndex((a, i) => i > 0 && !a.startsWith('--') && !(args[i - 1] ?? '').startsWith('--'));
    if (gi < 0) return null;
    const ti = new Set(q.texts ?? []), text = args.filter((_, i) => ti.has(i) && i > gi && !(args[i - 1] ?? '').startsWith('--')).join(' ');
    // A file where it is (its folder) and its size, as cardArgs lists it, never the host's copy.
    const rest = args.flatMap((a, i) => (i === 0 || i === gi || (ti.has(i) && !(args[i - 1] ?? '').startsWith('--')) ? []
      : q.files.includes(i) ? [`${dirname(reals.get(i) ?? a)}${sep}${quoted(basename(reals.get(i) ?? a))} (${sizes.get(i) ?? 0} bytes)`] : [quoted(a)])).join(' ');
    return { tool: `Post in the group ${named(args[gi]!)}`, what: `${text}${rest !== '' ? `${text !== '' ? ' ' : ''}(${rest})` : ''}` };
  }
  if (verb === 'task' && q.name === 'propose') {
    const k = args.indexOf('--group');
    if (k < 0 || args[k + 1] === undefined) return null;
    const pos = args.flatMap((a, i) => (i === 0 || i === k || i === k + 1 || a.startsWith('--') || (args[i - 1] ?? '').startsWith('--') ? [] : [i]));
    const member = pos[0] !== undefined ? args[pos[0]]! : '', title = pos.slice(1).map((i) => args[i]!).join(' ');
    const rest = args.flatMap((a, i) => (i === 0 || i === k || i === k + 1 || pos.includes(i) ? [] : [quoted(a)])).join(' ');
    return { tool: `Propose a task to ${member} in the group ${named(args[k + 1]!)}`, what: `${title}${rest !== '' ? ` (${rest})` : ''}` };
  }
  return null;
}
/**
 * The forms of the hosted identity's paths the mask replaces in an answer, the longest first: each as it is, under the home
 * folder also as ~… (a line may name it so), each inside a JSON string (a backslash doubled, as an answer in JSON shows a
 * Windows path) and, where the separator is a backslash, with forward slashes (C:/Users/…).
 */
export function identityForms(bases: string[], home: string, s: string): string[] {
  const plain = bases.flatMap((b) => [b, ...(home.length > 1 && b.startsWith(home + s) ? [`~${b.slice(home.length)}`] : [])]);
  const slashed = s === '\\' ? plain.map((f) => f.split('\\').join('/')) : [];
  return [...new Set([...plain, ...slashed].flatMap((f) => [f, JSON.stringify(f).slice(1, -1)]))].filter((f) => f !== '').sort((a, b) => b.length - a.length);
}
const SESSION_RX = /^[0-9a-f]{16,64}$/;
const quoted = (a: string): string => (a !== '' && !/[\s"'\\]/.test(a) ? a : JSON.stringify(a));
const inside = (f: string, dirs: string[]): boolean => dirs.some((d) => { let r: string; try { r = relative(realpathSync(d), f); } catch { return false; } return r !== '' && !r.startsWith('..') && !isAbsolute(r); });
/** Serves the queue: each request checked, carded when it must be, run as the host, answered once. */
export function serveQueue(h: QueueHost): { round(): Promise<number>; close(): Promise<void> } {
  mkdirSync(h.dir, { recursive: true, mode: 0o700 });
  // What a stopped host left: taken requests (their CLI gave up or will) and results nobody read.
  for (const n of readdirSync(h.dir)) if (/\.(taken|tmp)$|\.done\.json$/.test(n)) rmSync(join(h.dir, n), { force: true });
  const run = h.run ?? runCli, busy = new Set<Promise<void>>();
  const answer = (done: string, r: Result): void => { writeFileSync(`${done}.tmp`, JSON.stringify(r), { mode: 0o600 }); renameSync(`${done}.tmp`, done); };
  const refuse = (why: string): Result => ({ ok: false, code: 1, out: '', err: `sigelo-agent: ${why}\n` });
  const filesDir = h.files ?? tmpdir();
  // The hosted identity's path never in an answer to the session (its file, and the files beside it: <base>.*).
  const base = h.identity.replace(/\.json$/, ''), bases = [...new Set([base, ((): string => { try { return realpathSync(h.identity).replace(/\.json$/, ''); } catch { return base; } })()])];
  const forms = identityForms(bases, homedir(), sep);
  // The plain-hex key warning (sigelo-agent-keys.ts plainWarning) is the operator's: taken out of every answer, said once in the host's own log.
  let warned = false;
  const hide = (t: string): string => {
    const kept = t.split('\n').filter((l) => {
      if (!/^sigelo-agent: identity key in plain hex at /.test(l)) return true;
      if (!warned) { warned = true; h.log(`host: ${l.replace(/^sigelo-agent: /, '')} (the hosted identity; never shown to the session)`); }
      return false;
    }).join('\n');
    return forms.reduce((x, b) => x.split(b).join('[the hosted identity]'), kept);
  };
  sweepKept();
  async function one(taken: string, done: string): Promise<void> {
    let r: Result, line = 'a request', scratch: string | undefined, keep = false;
    const sizes = new Map<number, number>(), reals = new Map<number, string>();
    try {
      const q = JSON.parse(readFileSync(taken, 'utf8')) as Request;
      const verb = typeof q.verb === 'string' ? q.verb : '', args = Array.isArray(q.args) && q.args.every((x) => typeof x === 'string') ? q.args : null;
      const shape = args === null ? null : queueOf(verb, args);
      line = `${verb}${shape?.to ? ` to ${shape.to}` : ''}`;
      const sess = typeof q.session === 'string' && SESSION_RX.test(q.session) ? q.session : undefined;
      // A group member's turn: nothing runs without the operator's card (the inbox holds other contacts' words).
      let strict = false;
      try { strict = h.strict?.(sess) === true; } catch { strict = true; }
      const inboxYes = verb === 'inbox' && args !== null && shape !== null && shape.refused === undefined && strict ? await h.approve('sigelo-agent inbox', 'the messages your host gave the session as turns (other contacts\' too)', sess) : true;
      if (args === null || shape === null) r = refuse(`${verb || 'that'}: not a command the host runs for its agent`);
      else if (shape.refused !== undefined) r = refuse(shape.refused);
      else if (inboxYes !== true) r = refuse(typeof inboxYes === 'string' ? `${inboxYes}: nothing was read` : refusedText(inboxYes, MEMBER_TURN, 'read'));
      // The session's inbox: what the host gave it as turns, never the CLI's (the spool, the operator's held messages stay the host's).
      else if (verb === 'inbox') {
        const messages = h.inbox?.() ?? [];
        r = { ok: true, code: 0, out: `${JSON.stringify({ messages })}\n`, err: `sigelo-agent: inbox: ${messages.length} message(s) your host gave you as turns; what comes for you arrives as a turn, the rest is your operator's\n` };
      } else {
        let bad: string | null = null;
        for (const i of shape.texts ?? []) args[i] = h.redact(args[i]!);
        for (const i of shape.files) {
          const given = (Array.isArray(q.files) ? q.files : []).find((x) => x.i === i);
          let real = '';
          try { real = realpathSync(args[i]!); } catch { bad = `${args[i]}: not found`; break; }
          if (given === undefined || given.path !== args[i] || !statSync(real).isFile()) { bad = `${args[i]}: not a file the request named`; break; }
          if (!inside(real, h.folders())) { bad = `${args[i]}: outside the agent's work folder: only files inside it are sent`; break; }
          // One open, hashed while copied: the copy is what goes (a swap after this check sends nothing of the swapped file).
          let c: ReturnType<typeof copyOnce>;
          // A transfer reads its file later (the watcher moves the bytes): its copies kept (t-) until no record sends them (sweepKept).
          try { mkdirSync(filesDir, { recursive: true, mode: 0o700 }); scratch ??= mkdtempSync(join(filesDir, verb === 'transfer' ? 't-' : 'q-')); const d = mkdtempSync(join(scratch, 'f-')); c = copyOnce(real, d); } catch (e) { bad = `${args[i]}: could not be read (${(e as Error).message})`; break; }
          if (!inside(c.at, h.folders())) { bad = `${args[i]}: outside the agent's work folder: only files inside it are sent`; break; }
          if (c.sha256 !== given.sha256) { bad = `${args[i]}: changed since it was asked for: ask again`; break; }
          args[i] = c.copy; sizes.set(i, c.size); reals.set(i, c.at);
        }
        const op = h.operator(), toOp = shape.to !== null && op !== null && (shape.to === op.name || shape.to === op.did);
        if (bad !== null) r = refuse(bad);
        else {
          // A group's send switch on (the operator's standing permission for that group): `group send <gid> <text>`, nothing more, without a card.
          // By its gid or its name, whatever flags (--re, --mention) come with it: the switch is the operator's for the group's posts.
          const gref = verb === 'group' && shape.name === 'send' ? args.find((a, i) => i > 0 && !a.startsWith('--') && !(args[i - 1] ?? '').startsWith('--')) : undefined;
          const gid = gref === undefined ? undefined : h.group?.(gref)?.gid ?? (/^[0-9a-f]{1,64}$/.test(gref) ? gref : undefined);
          const pre = !strict && gid !== undefined && h.groupAuto?.(gid) === true;
          const ask = strict || (!pre && (shape.card === 'always' || (shape.card === 'to' && !toOp)));
          // The card: the verb (tool), whom (to), then every other argument as the verb reads it, in order: each flag with its value
          // (an address whole: it is what is approved), the texts as redacted for sending, each file where it is (its folder) and
          // its size; a word with a space or a quote in it quoted. All through clean.
          // A group-addressed one (groupCard): a plain sentence naming the group, then its text whole.
          const gc = ask ? groupCard(verb, args, shape, h, reals, sizes) : null;
          const what = gc !== null ? clean(gc.what) : clean([shape.to !== null ? `to ${shape.to}` : null, cardArgs(args, shape, reals, sizes)].filter((x) => x !== null && x !== '').join(': '));
          const yes = ask ? await h.approve(gc !== null ? clean(gc.tool) : clean(`sigelo-agent ${verb}${shape.name !== undefined ? ` ${shape.name}` : ''}`), what, sess) : true;
          if (pre) line += ' (the group\'s send switch: no card)';
          if (typeof yes === 'string') r = refuse(`${yes}: nothing was sent`);
          else if (yes !== true) r = refuse(refusedText(yes, strict ? MEMBER_TURN : verb === 'group' && shape.name === 'send' ? GROUP_ASKS : shape.card === 'always' ? ALWAYS_ASKS : TO_OTHERS, 'sent'));
          else {
            const x = await run([verb, ...(shape.sub === true ? [args[0]!, '--identity', h.identity, ...args.slice(1)] : ['--identity', h.identity, ...args])]);
            r = { ok: x.code === 0, code: x.code, out: hide(x.out), err: hide(x.err) };
            keep = verb === 'transfer' && shape.name === 'send' && x.code === 0;
          }
        }
      }
    } catch (e) { r = refuse(`the request could not be read (${(e as Error).message})`); }
    if (scratch !== undefined && !keep) rmSync(scratch, { recursive: true, force: true });
    h.log(`host: queue: ${line}: ${r.ok ? 'done' : `not done (exit ${r.code})`}`);
    try { answer(done, r); } finally { rmSync(taken, { force: true }); }
  }
  const round = async (): Promise<number> => {
    let names: string[] = [];
    try { names = readdirSync(h.dir).filter((x) => /^[0-9a-f]{16}\.json$/.test(x)); } catch { return 0; }
    let n = 0;
    for (const name of names) {
      const f = join(h.dir, name), taken = `${f}.taken`, done = join(h.dir, name.replace(/\.json$/, '.done.json'));
      try { renameSync(f, taken); } catch { continue; }
      n++;
      const p = one(taken, done).catch((e: Error) => h.log(`host: queue: ${e.message}`)).finally(() => busy.delete(p));
      busy.add(p);
    }
    return n;
  };
  /** The kept transfer copies (t-*): each deleted once no record of the hosted identity's transfers still sends a file in it and
   *  it is older than KEPT_GRACE_MS (a transfer recorded a moment ago, its record not yet read here). */
  function sweepKept(now = Date.now()): void {
    let names: string[] = [];
    try { names = readdirSync(filesDir).filter((x) => /^t-/.test(x)); } catch { return; }
    if (names.length === 0) return;
    const live = sending(h.identity);
    for (const n of names) {
      const d = join(filesDir, n);
      try {
        if (now - statSync(d).mtimeMs < KEPT_GRACE_MS) continue;
        const ds = [d, realpathSync(d)];
        if ([...live].some((f) => ds.some((x) => f.startsWith(x + sep)))) continue;
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }
  let going = true, swept = Date.now();
  const timer = setInterval(() => { if (!going) return; void round(); if (Date.now() - swept >= SWEEP_MS) { swept = Date.now(); sweepKept(); } }, POLL_MS);
  timer.unref();
  return { round, async close() { going = false; clearInterval(timer); await Promise.all([...busy]); } };
}
