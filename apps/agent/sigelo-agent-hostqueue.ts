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
 * (and finds no identity). A queued send is always a plain message: no --label (the host's and its app's labels are the carrier's
 * HOST_SEND alone, carrier.mjs hostOwned), its text through the host's redact as every text queued to anyone. inbox is the
 * host's to answer (QueueHost.inbox: what it gave the session as turns), never the CLI's: the spool and the operator's held
 * messages stay the host's. A file outside every session's work folder, or changed since its hash, is refused; one that is not
 * is copied once (one open descriptor, hashed as it is read) into a directory of the host's, and the copy is what goes. Each
 * request one line in the host's log (the verb, the recipient, the outcome; never a text).
 *   <dir>/<id>.json         the request (the CLI writes it whole: .tmp, then renamed)
 *   <id>.json.taken         the host took it (renamed)
 *   <id>.done.json          the result {ok, code, out, err}, read and deleted by the CLI
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, createReadStream, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { flagKinds as contactFlags } from './sigelo-agent-contact.ts';
import { clean } from './sigelo-agent-guard.ts';
import { flagKinds as groupFlags } from './sigelo-agent-group.ts';
import { FILE_FLAGS as MARKET_FILE_FLAGS, flagKinds as marketFlags } from './sigelo-agent-market.ts';
import { flagKinds as taskFlags } from './sigelo-agent-task.ts';
import { flagKinds as transferFlags } from './sigelo-agent-transfer.ts';

export const QUEUE_ENV = 'SIGELO_HOST_QUEUE';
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
    case 'send': case 'send-file': case 'inbox': case 'contacts': { const k = contactFlags(verb); return k === null ? null : { kinds: k, from: 0 }; }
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
export interface Queued { verb: string; to: string | null; files: number[]; card: 'to' | 'always' | 'never'; texts?: number[]; sub?: boolean; name?: string; refused?: string }
/** The flags whose value is text for someone (redacted as the positional text is). */
const TEXT_FLAGS = ['--text', '--title', '--result', '--reason', '--memo'];
export function queueOf(verb: string, args: string[]): Queued | null {
  if (args.some((a) => IDENTITY_FLAGS.includes(a) || a === '--help' || a === '-h')) return null;
  const sub0 = args[0] !== undefined && !args[0].startsWith('-') ? args[0] : undefined;
  // Which shapes queue at all (else null: it runs as before, and finds no identity).
  const queues = ['send', 'send-file', 'inbox', 'receive', 'invoice', 'whoami', 'contacts', 'market'].includes(verb) || (verb === 'transfer' && ['send', 'list', 'resume'].includes(sub0 ?? ''))
    || (verb === 'group' && sub0 === 'send') || (verb === 'task' && ['propose', 'list', 'show'].includes(sub0 ?? ''));
  if (!queues) return null;
  const k = kindsOf(verb, sub0);
  if (k === null) return null;
  const pr = parseWith(args, k.kinds, k.from), sub = k.from === 1;
  if ('bad' in pr) return { verb, to: null, files: [], card: 'always', sub, refused: `${verb}: ${pr.bad}` };
  const { p, vals } = pr, s = p[0]?.w, texts = (from: { i: number }[]): number[] => [...from.map((x) => x.i), ...TEXT_FLAGS.flatMap((f) => vals.get(f) ?? [])];
  switch (verb) {
    // A plain message only: a label (the host's cards, settings, progress lines are labels) is never the session's to choose.
    case 'send': return p.length < 1 ? null : vals.has('--label')
      ? { verb, to: p[0]!.w, files: [], card: 'to', refused: 'send: no --label from a hosted session: a queued send is a plain message' }
      : { verb, to: p[0]!.w, files: [], card: 'to', texts: texts(p.slice(1)) };
    case 'send-file': return p.length === 2 ? { verb, to: p[0]!.w, files: [p[1]!.i], card: 'to' } : null;
    case 'inbox': case 'receive': case 'invoice': case 'whoami': case 'contacts': return { verb, to: null, files: [], card: 'never', texts: texts([]) };
    case 'transfer': return s === 'send' && p.length >= 3 ? { verb, to: p[1]!.w, files: p.slice(2).map((x) => x.i), card: 'to', sub, name: s }
      : s === 'list' || (s === 'resume' && p.length === 2) ? { verb, to: null, files: [], card: 'never', sub, name: s } : null;
    case 'group': return s === 'send' && p.length >= 2 ? { verb, to: null, files: [], card: 'always', texts: texts(p.slice(2)), sub, name: s } : null;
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
const sha256 = (file: string): Promise<string> => new Promise((ok, no) => {
  const h = createHash('sha256'), s = createReadStream(file);
  s.on('data', (d) => h.update(d)); s.on('error', no); s.on('end', () => ok(h.digest('hex')));
});
type Request = { v: 1; verb: string; args: string[]; files: { i: number; path: string; sha256: string }[] };
type Result = { ok: boolean; code: number; out: string; err: string };

// ── the CLI's side ──────────────────────────────────────────────────────────────────────────────

/** The CLI in a hosted session: the request written (each file made absolute against cwd and hashed; a "-" argument the text of
 *  stdin), taken by the host within TAKE_MS, its result printed → the exit code. */
export async function askHost(dir: string, verb: string, rest: string[], q: Queued, o: { cwd?: string; stdin?: () => string; print?: (out: string, err: string) => void } = {}): Promise<number> {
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
  writeFileSync(`${f}.tmp`, JSON.stringify({ v: 1, verb, args, files } satisfies Request), { mode: 0o600, flag: 'wx' });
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
  /** The operator's card: true allowed, false denied, null no answer in time, a string: not asked (why: the card cap). */
  approve(tool: string, what: string): Promise<boolean | null | string>;
  /** The host's redact (sigelo-agent-host.ts): every text queued to anyone goes through it. */
  redact(s: string): string;
  /** What the host gave the session as turns (the queue's inbox; none: an empty list). */
  inbox?(): unknown[];
  log(line: string): void;
  /** Runs the CLI (tests: a fake). */
  run?(args: string[]): Promise<{ code: number; out: string; err: string }>;
}
const cliPath = (): string => join(import.meta.dirname, import.meta.filename.endsWith('.ts') ? 'cli.ts' : 'cli.js');
function runCli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    const p = spawn(process.execPath, [cliPath(), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d: Buffer) => { if (out.length < OUT_MAX) out += String(d); });
    p.stderr.on('data', (d: Buffer) => { if (err.length < OUT_MAX) err += String(d); });
    p.on('error', (e) => done({ code: 1, out, err: `${err}sigelo-agent: ${e.message}\n` }));
    p.on('close', (code) => done({ code: code ?? 1, out, err }));
  });
}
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
  async function one(taken: string, done: string): Promise<void> {
    let r: Result, line = 'a request', scratch: string | undefined;
    const sizes = new Map<number, number>();
    try {
      const q = JSON.parse(readFileSync(taken, 'utf8')) as Request;
      const verb = typeof q.verb === 'string' ? q.verb : '', args = Array.isArray(q.args) && q.args.every((x) => typeof x === 'string') ? q.args : null;
      const shape = args === null ? null : queueOf(verb, args);
      line = `${verb}${shape?.to ? ` to ${shape.to}` : ''}`;
      if (args === null || shape === null) r = refuse(`${verb || 'that'}: not a command the host runs for its agent`);
      else if (shape.refused !== undefined) r = refuse(shape.refused);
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
          try { mkdirSync(filesDir, { recursive: true, mode: 0o700 }); scratch ??= mkdtempSync(join(filesDir, 'q-')); const d = mkdtempSync(join(scratch, 'f-')); c = copyOnce(real, d); } catch (e) { bad = `${args[i]}: could not be read (${(e as Error).message})`; break; }
          if (!inside(c.at, h.folders())) { bad = `${args[i]}: outside the agent's work folder: only files inside it are sent`; break; }
          if (c.sha256 !== given.sha256) { bad = `${args[i]}: changed since it was asked for: ask again`; break; }
          args[i] = c.copy; sizes.set(i, c.size);
        }
        const op = h.operator(), toOp = shape.to !== null && op !== null && (shape.to === op.name || shape.to === op.did);
        if (bad !== null) r = refuse(bad);
        else {
          const ask = shape.card === 'always' || (shape.card === 'to' && !toOp);
          // The card: the verb (tool), whom (to), what (the redacted text, each file's name and size), all through clean.
          const what = clean([shape.to !== null ? `to ${shape.to}` : null, ...shape.files.map((i) => `${basename(args[i]!)} (${sizes.get(i) ?? 0} bytes)`),
            shape.files.length === 0 ? args.filter((a) => !a.startsWith('--')).slice(verb === 'send' || shape.to !== null ? 1 : 0).join(' ').slice(0, 300) : null].filter(Boolean).join(': '));
          const yes = ask ? await h.approve(clean(`sigelo-agent ${verb}${shape.name !== undefined ? ` ${shape.name}` : ''}`), what) : true;
          if (typeof yes === 'string') r = refuse(`${yes}: nothing was sent`);
          else if (yes !== true) r = refuse(yes === false ? 'your operator did not allow it: nothing was sent' : 'no answer from your operator in time: nothing was sent');
          else { const x = await run([verb, ...(shape.sub === true ? [args[0]!, '--identity', h.identity, ...args.slice(1)] : ['--identity', h.identity, ...args])]); r = { ok: x.code === 0, code: x.code, out: x.out, err: x.err }; }
        }
      }
    } catch (e) { r = refuse(`the request could not be read (${(e as Error).message})`); }
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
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
  let going = true;
  const timer = setInterval(() => { if (going) void round(); }, POLL_MS);
  timer.unref();
  return { round, async close() { going = false; clearInterval(timer); await Promise.all([...busy]); } };
}
