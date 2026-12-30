// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `sigelo-agent host acp -- <agent command…>` (README "Hosted mode"): the second host plug. The host's SDK
 * seam (sigelo-agent-host.ts Sdk: query({prompt, options}) → messages) played over the Agent Client Protocol
 * (agentclientprotocol.com, protocol version 1): this process is the CLIENT, the agent a child speaking
 * JSON-RPC 2.0 on its stdio, one message a line. hostCore is the same for both plugs; only this mapping is new:
 *   a session        → the child started, initialize, session/new (cwd; no MCP servers, no fs or terminal offered)
 *   options.resume   → a kept session id (the host's, beside the spool): session/load {sessionId, cwd, mcpServers} when
 *                      initialize says agentCapabilities.loadSession; the history it replays before answering is
 *                      ignored (no text, no tool call taken from it: only its config updates count); its error (an
 *                      unknown session…): session/new, said in acpConfig (resumeError); -32000 (a login): as session/new's.
 *                      Resumed: the first turn without the hosting note (the conversation has it)
 *   a user turn      → session/prompt, a text block (the first of a session preceded by the host's hosting note,
 *                      options.systemPrompt.append: ACP has no system prompt a client can count on)
 *   session/update   → tool_call (or a tool_call_update first naming one): an assistant tool_use block (its kind and
 *                      locations beside it, `acp`), so the host's progress lines; its status completed, failed (or the
 *                      unstable cancelled): a user message with a tool_result block (is_error; stopped for cancelled; the
 *                      text of its content), the step's outcome; plan: a message {type: plan, entries}, the plan line;
 *                      agent_thought_chunk: a run of them one thinking block (its text, ms), said when anything
 *                      else comes; agent_message_chunk text: the turn's answer; the rest ignored
 *   the prompt's end → a result: success with the text (end_turn, or any stop with text), else an error result
 *                      named by the stop reason or the JSON-RPC error
 *   a guarded turn   → (SdkUser.guard: a contact's, a channel's or a group's message) every tool call needs the host's card: one
 *                      that runs (in_progress, completed, failed) without an allowed session/request_permission stops the
 *                      turn (session/cancel) and its result is an error naming it (UNASKED); the host tells the operator once
 *   session/request_permission → options.canUseTool (the host's approval: card, CODE fallback, timeout):
 *                      allowed → the allow_once option (else allow_always), denied → reject_once (else
 *                      reject_always, else cancelled); the turn ended or the session closed → cancelled
 *   any other request from the agent (fs/*, terminal/*) → -32601, never served (not offered at initialize)
 *   the child exits, or a start step fails or times out → the query throws: the host's "session restarted",
 *                      then unavailable after FAIL_N, exactly as for the SDK
 *   close()          → session/cancel when a turn runs, stdin ended, the child stopped: SIGTERM after a grace
 *                      (CLOSE_GRACE_MS, its exit ends it early), SIGKILL CLOSE_KILL_MS later; the query awaits the exit
 *   interrupt()      → session/cancel when a turn runs (a task turn its proposer cancelled): the turn ends, the session stays
 * No cancel on a new operator message: the SDK plug queues it as the next turn, and so does this one.
 * The agent's settings (the app's Agent settings, acpConfig): initialize's agentInfo; session/new's configOptions (select
 * only: boolean ones are not offered at initialize; grouped choices flattened), else its legacy `modes` and the unstable
 * `models` for a category the options lack; kept up to date by set_config_option's answer and the config_option_update and
 * current_mode_update notifications (each one: options.onAcpConfig). setConfigOption(id, value) sends
 * session/set_config_option (a legacy one: session/set_mode, session/set_model) and keeps what the answer says.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { CanUse, Sdk, SdkMsg, SdkUser } from './sigelo-agent-host.ts';
import { safeText, version } from './sigelo-agent-contact.ts';
import { spawnArgs, stop, which } from './sigelo-agent-exec.ts';
import { SESSION_ENV } from './sigelo-agent-hostqueue.ts';

const agentVersion = (): string => { try { return version(); } catch { return '0'; } };
export const ACP_VERSION = 1, ACP_START_MS = 300_000, TITLE_MAX = 80, CLOSE_GRACE_MS = 500, CLOSE_KILL_MS = 3000;
/** Caps against an agent that floods (design/redteam-hosted.md): a turn's streamed text kept up to SAID_MAX characters (the rest
 *  dropped, counted), tool calls remembered up to TOOLS_MAX a turn. */
export const SAID_MAX = 1 << 20, TOOLS_MAX = 10_000, THOUGHT_KEEP = 4000;
/** A guarded turn's error when a tool ran without the host's card (the host tells the operator once). */
export const UNASKED = 'a tool ran without asking first';
/** Mode values that ask before a tool runs, or run none (claude-code-acp default, plan; gemini default; codex read-only; ask). */
export const ASK_MODES = /^(default|ask|plan|read[-_ ]?only)$/i;
/**
 * For a guarded turn (a contact's, a channel's or a group's message): the agent's mode option (category mode) → null when it
 * asks first already or the agent offers no mode (its every tool call needs a card all the same: UNASKED stops it); {id,
 * value, back} the setting that asks and the one to go back to; 'none' when its mode does not ask and none of its choices does.
 */
export function askFirst(l: AcpOption[]): null | 'none' | { id: string; value: string; back: string } {
  const m = l.find((o) => o.category === 'mode');
  if (m === undefined || ASK_MODES.test(m.value)) return null;
  const a = m.options.find((x) => ASK_MODES.test(x.value));
  return a === undefined ? 'none' : { id: m.id, value: a.value, back: m.value };
}
type Rpc = { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code?: number; message?: string } };
type Tool = { title?: string; kind?: string; rawInput?: unknown; status?: string; locations?: unknown; shown?: boolean; ended?: boolean };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
/** One of the agent's settings: a select config option (via 'config'), or a legacy session mode or model list made one. */
export interface AcpOption { id: string; name: string; category?: string; value: string; options: { value: string; name: string }[]; via: 'config' | 'mode' | 'model' }
/** The agent's settings now: who it is (initialize's agentInfo), its options; ready once session/new (or session/load) answered;
 *  loadSession: initialize offered session/load (undefined: not answered yet); sessionId: the session running; resumed: it is the
 *  kept one (session/load answered); resumeError: why the kept one was not loaded (session/new instead). */
export interface AcpConfig { ready: boolean; agent?: { name: string; version?: string }; options: AcpOption[]; loadSession?: boolean; sessionId?: string; resumed?: boolean; resumeError?: string }
/** The query the ACP plug returns: the host's, its settings and their control. */
export type AcpQuery = AsyncIterable<SdkMsg> & { close(): void; interrupt(): Promise<void>; acpConfig(): AcpConfig; setConfigOption(id: string, value: string): Promise<void>; setMode(id: string): Promise<void> };
// Choices: [{value, name}], or groups of them [{group, name, options}] (flattened).
const choicesOf = (l: unknown, deep = true): { value: string; name: string }[] => (Array.isArray(l) ? l.filter(isObj) : []).flatMap((o) =>
  deep && Array.isArray(o['options']) ? choicesOf(o['options'], false) : str(o['value']) ? [{ value: o['value'], name: str(o['name']) && o['name'] !== '' ? o['name'] : o['value'] }] : []);
/** The options shown: the select config options (configOptions preferred); the legacy modes, models for a category they lack. */
export function acpOptions(cfg: unknown, modes: unknown, models: unknown): AcpOption[] {
  const l: AcpOption[] = (Array.isArray(cfg) ? cfg.filter(isObj) : []).filter((o) => str(o['id']) && (o['type'] === undefined || o['type'] === 'select') && str(o['currentValue']))
    .map((o) => ({ id: o['id'] as string, name: str(o['name']) && o['name'] !== '' ? o['name'] : o['id'] as string, ...(str(o['category']) && { category: o['category'] }), value: o['currentValue'] as string, options: choicesOf(o['options']), via: 'config' as const }));
  const free = (id: string): string => (l.some((o) => o.id === id) ? free(`_${id}`) : id);
  const legacy = (cat: 'mode' | 'model', st: unknown, cur: string, list: string, idk: string): void => {
    if (l.some((o) => o.category === cat) || !isObj(st) || !str(st[cur]) || !Array.isArray(st[list])) return;
    const options = st[list].filter(isObj).filter((x) => str(x[idk])).map((x) => ({ value: x[idk] as string, name: str(x['name']) && x['name'] !== '' ? x['name'] : x[idk] as string }));
    l.push({ id: free(cat), name: cat === 'mode' ? 'Mode' : 'Model', category: cat, value: st[cur], options, via: cat });
  };
  legacy('mode', modes, 'currentModeId', 'availableModes', 'id');
  legacy('model', models, 'currentModelId', 'availableModels', 'modelId');
  return l;
}
/** One line of at most TITLE_MAX: whitespace folded, control and bidi characters escaped (a title cannot be turned round or read as two lines). */
export const oneLine = (s: string): string => { const t = safeText(s.replace(/\s+/g, ' ').trim()); return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t; };
/** The agent's name in the host's lines: the command's base name, past a runner (npx, node, uvx…) to what it runs. */
export function agentName(cmd: string[]): string {
  // A script's generic name (…/claude-agent-acp/dist/index.js): its package directory's instead.
  const base = (s: string): string => {
    const p = s.split(/[\\/]/).filter(Boolean), f = p.at(-1)!.replace(/\.(cmd|exe|bat|[cm]?js|ts)$/i, '');
    if (!/^(index|main|cli)$/i.test(f)) return f;
    return p.slice(0, -1).reverse().find((d) => !/^(dist|bin|lib|build|src|out)$/i.test(d)) ?? f;
  };
  const runners = new Set(['npx', 'node', 'bunx', 'bun', 'pnpm', 'pnpx', 'yarn', 'uvx', 'deno', 'dlx', 'exec', 'run']);
  const words = cmd.filter((a) => !a.startsWith('-')).map(base);
  return words.find((w) => !runners.has(w))?.replace(/^@[^/]+\//, '') ?? words[0] ?? 'agent';
}
/** The host's own question tool (sigelo-agent-host.ts canUseTool): a name an agent's title never takes, or its request would
 *  be a question card and any answer an allow (design/redteam-hosted.md R50). */
export const HOST_QUESTION = 'AskUserQuestion';
/** A title without the icon addresses some agents put in it (Agent Zero: "icon://terminal [12] …", its log line's icon and
 *  number): each `icon://…` token gone, with a "[N]" right after it; what is left one line. Never shown as an address. */
export const stripIcons = (s: string): string => s.replace(/(^|\s)icon:\/\/\S*(?:\s*\[\d{1,6}\])?/gi, '$1').replace(/\s+/g, ' ').trim();
/** What an approval names: the tool call's title (its icon addresses dropped; else its kind), its raw input (else its kind as a description). */
export function toolOf(t: Tool): { tool: string; input: Record<string, unknown> } {
  const title = str(t.title) ? stripIcons(t.title) : '';
  const name = oneLine(title !== '' ? title : str(t.kind) && t.kind !== '' ? t.kind : 'tool');
  const tool = name === HOST_QUESTION ? `${name} (the agent's tool)` : name;
  return { tool, input: isObj(t.rawInput) && Object.keys(t.rawInput).length > 0 ? t.rawInput : { description: String(t.kind ?? '') } };
}
/** The option answering a decision: allow → allow_once, else allow_always; deny → reject_once, else reject_always; none → null (cancelled). */
export function pick(options: unknown, allow: boolean): string | null {
  const l = Array.isArray(options) ? options.filter(isObj) : [];
  const want = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  for (const k of want) { const o = l.find((x) => x['kind'] === k && typeof x['optionId'] === 'string'); if (o) return o['optionId'] as string; }
  return null;
}
/** Whether a yes would pick allow_always (the agent offers no allow_once): said on the approval card, so the operator knows it lasts. */
export const onlyAlways = (options: unknown): boolean => { const l = Array.isArray(options) ? options.filter(isObj) : []; return !l.some((x) => x['kind'] === 'allow_once' && typeof x['optionId'] === 'string') && l.some((x) => x['kind'] === 'allow_always' && typeof x['optionId'] === 'string'); };
export const ALWAYS_NOTE = '(yes allows it for the whole session: the agent offers no one-time allow)';

/** The ACP plug as the host's Sdk: one child per query (session), started from cmd in options.cwd; startMs: how long each start
 *  step (initialize, session/new or session/load) may take (host acp --start-timeout; default ACP_START_MS). */
export function acpSdk(cmd: string[], env: NodeJS.ProcessEnv = process.env, startMs = ACP_START_MS): Sdk {
  return { query: ({ prompt, options }) => acpQuery(cmd, env, prompt, options, startMs) };
}

function acpQuery(cmd: string[], env0: NodeJS.ProcessEnv, prompt: AsyncIterable<SdkUser>, options: Record<string, unknown> & { canUseTool: CanUse }, startMs: number): AcpQuery {
  // The session's token (SESSION_ENV, the host's for this session): the agent's commands name it in the queue's requests.
  const oe = options['env'], tok = isObj(oe) && typeof oe[SESSION_ENV] === 'string' ? oe[SESSION_ENV] : undefined;
  const env: NodeJS.ProcessEnv = tok === undefined ? env0 : { ...env0, [SESSION_ENV]: tok };
  const cwd = resolve(typeof options['cwd'] === 'string' ? options['cwd'] : process.cwd());
  const sp = options['systemPrompt'], note = isObj(sp) && typeof sp['append'] === 'string' ? sp['append'] : '';
  const f = which(cmd[0]!, env);
  const queue: (SdkMsg | Error)[] = [];
  let wake: (() => void) | null = null, closed = false, gone: Error | null = null, n = 0, err = '';
  const push = (m: SdkMsg | Error): void => { queue.push(m); wake?.(); };
  const pending = new Map<number, { ok(r: Record<string, unknown>): void; no(e: Error): void }>();
  // dead: rejects when the child is gone, so an exit between two turns ends the session at once, as the SDK's does.
  let died: (e: Error) => void = () => {};
  const dead = new Promise<never>((_, no) => { died = no; });
  dead.catch(() => {});
  const fail = (e: Error): void => { if (gone !== null) return; gone = e; for (const p of pending.values()) p.no(e); pending.clear(); push(e); died(e); };
  if (f === null) { fail(new Error(`the ACP agent: no ${cmd[0]} command on this machine's PATH`)); }
  const a = f === null ? null : spawnArgs(f, cmd.slice(1));
  const child = a === null ? null : spawn(a.cmd, a.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: a.shell });
  // exited: the child's end (or it never started), what close() waits for.
  const exited = child === null ? Promise.resolve() : new Promise<void>((r) => { child.on('exit', () => r()); child.on('error', () => { if (child.pid === undefined) r(); }); });
  const send = (m: Rpc): void => { if (child !== null && gone === null && child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
  const request = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => new Promise((ok, no) => {
    if (gone !== null) { no(gone); return; }
    const id = ++n;
    pending.set(id, { ok, no });
    send({ id, method, params });
  });
  // The turn's state: its text, the tool calls seen (by id), its abort (a permission waiting is answered cancelled).
  let said: string[] = [], saidLen = 0, tools = new Map<string, Tool>(), turn: AbortController | null = null, sid = '';
  // A guarded turn (SdkUser.guard): the tool calls the host's card allowed; the first that ran without one (its title), the turn stopped.
  let guarded = false, approved = new Set<string>(), unasked: string | null = null;
  // The agent's settings (acpConfig): who it is, its config options, its legacy modes and models; told on a change.
  let agent: AcpConfig['agent'], cfg: unknown[] = [], modes: unknown, models: unknown, ready = false;
  // session/load: offered (initialize), running (its replay ignored), the kept one loaded, or why not.
  let loadSession: boolean | undefined, loading = false, resumed = false, resumeError: string | undefined;
  const told = (): void => { const f = options['onAcpConfig']; if (typeof f === 'function') try { (f as () => void)(); } catch {} };
  const view = (): AcpOption[] => acpOptions(cfg, modes, models);
  const setMode = async (modeId: string): Promise<void> => {
    if (!ready) throw new Error('no session yet');
    await request('session/set_mode', { sessionId: sid, modeId });
    if (isObj(modes)) modes = { ...modes, currentModeId: modeId };
  };
  const setConfigOption = async (id: string, value: string): Promise<void> => {
    const o = view().find((x) => x.id === id);
    if (!ready || o === undefined) throw new Error(ready ? `the agent offers no ${id}` : 'no session yet');
    if (o.via === 'mode') return setMode(value);
    if (o.via === 'model') { await request('session/set_model', { sessionId: sid, modelId: value }); if (isObj(models)) models = { ...models, currentModelId: value }; return; }
    const r = await request('session/set_config_option', { sessionId: sid, configId: id, value });
    // The answer carries every option now; one that carries none (some agents): this one's value kept as set.
    cfg = Array.isArray(r['configOptions']) && r['configOptions'].length > 0 ? r['configOptions'] : cfg.map((x) => (isObj(x) && x['id'] === id ? { ...x, currentValue: value } : x));
  };
  let thought: { text: string; t0: number } | null = null;
  const thoughtSaid = (): void => { if (thought !== null) { push({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'thinking', thinking: thought.text, ms: Date.now() - thought.t0 }] } }); thought = null; } };
  const onUpdate = (u: Record<string, unknown>): void => {
    const kind = u['sessionUpdate'];
    if (kind === 'config_option_update' && Array.isArray(u['configOptions'])) { cfg = u['configOptions']; told(); return; }
    if (kind === 'current_mode_update' && str(u['currentModeId'])) { if (isObj(modes)) modes = { ...modes, currentModeId: u['currentModeId'] }; told(); return; }
    // session/load's replay of the history: never an answer or a progress line of now.
    if (loading) return;
    // A run of thought chunks: one thought (its text ≤ THOUGHT_KEEP, its time), said once anything else comes.
    if (kind === 'agent_thought_chunk') {
      const x = isObj(u['content']) && u['content']['type'] === 'text' && str(u['content']['text']) ? u['content']['text'] : '';
      thought ??= { text: '', t0: Date.now() };
      if (thought.text.length < THOUGHT_KEEP) thought.text += x.slice(0, THOUGHT_KEEP - thought.text.length);
      return;
    }
    thoughtSaid();
    if (kind === 'agent_message_chunk' && isObj(u['content']) && u['content']['type'] === 'text' && typeof u['content']['text'] === 'string') {
      // SAID_MAX a turn: what comes after is dropped and counted (the host cuts the reply anyway; this bounds memory).
      const x = u['content']['text'];
      if (saidLen + x.length <= SAID_MAX) { said.push(x); saidLen += x.length; } else if (saidLen <= SAID_MAX) { said.push(`\n[cut by the host: the agent went on past ${SAID_MAX} characters]`); saidLen = SAID_MAX + 1; }
      return;
    }
    // A plan (ACP v1: every entry each time, {content, priority, status}): the host's plan line.
    if (kind === 'plan' && Array.isArray(u['entries'])) { push({ type: 'plan', entries: u['entries'].slice(0, 500) }); return; }
    if ((kind !== 'tool_call' && kind !== 'tool_call_update') || typeof u['toolCallId'] !== 'string') return;
    const id = u['toolCallId'], had = tools.get(id), t: Tool = { ...had };
    if (had === undefined && tools.size >= TOOLS_MAX) return;   // a flood of tool calls: the first TOOLS_MAX a turn are followed
    for (const k of ['title', 'kind', 'rawInput', 'status', 'locations'] as const) if (u[k] !== undefined && u[k] !== null && (k === 'rawInput' || (k === 'locations' ? Array.isArray(u[k]) : str(u[k])))) (t as Record<string, unknown>)[k] = u[k];
    tools.set(id, t);
    // A guarded turn: a tool that runs without the host's card stops the turn (UNASKED; nothing after it runs).
    if (guarded && turn !== null && unasked === null && !approved.has(id) && (t.status === 'in_progress' || t.status === 'completed' || t.status === 'failed')) {
      unasked = oneLine((str(t.title) ? stripIcons(t.title) : '') || t.kind || 'a tool');
      send({ method: 'session/cancel', params: { sessionId: sid } });
    }
    // One tool_use a tool call (the host counts each id once), once it is known: its input there, or it runs. An agent
    // that streams the call first names it by a placeholder ("Terminal", "Preparing file…") and an empty input.
    const known = isObj(t.rawInput) && Object.keys(t.rawInput).length > 0, runs = t.status !== undefined && t.status !== 'pending';
    if (!t.shown && t.title !== undefined && (known || runs)) {
      t.shown = true; const x = toolOf(t);
      push({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: x.tool, input: x.input, acp: { ...(t.kind !== undefined && { kind: t.kind }), ...(Array.isArray(t.locations) && { locations: t.locations.slice(0, 4) }) } }] } });
    }
    // Its end, once: the outcome (the text of its content, for a failure's category, never sent itself).
    if (t.shown && !t.ended && (t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled')) {
      t.ended = true;
      const text = (Array.isArray(u['content']) ? u['content'] : []).filter(isObj).map((c) => (isObj(c['content']) && c['content']['type'] === 'text' && str(c['content']['text']) ? c['content']['text'].slice(0, 2000) : '')).filter(Boolean).join('\n');
      push({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: t.status !== 'completed', ...(t.status === 'cancelled' && { stopped: true }), content: text }] } });
    }
  };
  const onPermission = async (id: Rpc['id'], p: Record<string, unknown>): Promise<void> => {
    const tc = isObj(p['toolCall']) ? p['toolCall'] : {}, known = typeof tc['toolCallId'] === 'string' ? tools.get(tc['toolCallId']) : undefined;
    const t: Tool = { ...known };
    for (const k of ['title', 'kind', 'rawInput'] as const) if (tc[k] !== undefined && tc[k] !== null && (k === 'rawInput' || str(tc[k]))) (t as Record<string, unknown>)[k] = tc[k];
    const x = toolOf(t), ac = turn ?? new AbortController();
    if (onlyAlways(p['options'])) x.tool = `${x.tool} ${ALWAYS_NOTE}`;   // the title is one line already; the note a fixed one
    if (closed || turn === null) ac.abort();
    let optionId: string | null = null;
    if (!ac.signal.aborted) {
      const d = await options.canUseTool(x.tool, x.input, { signal: ac.signal }).catch(() => ({ behavior: 'deny' as const, message: '' }));
      if (!ac.signal.aborted) optionId = pick(p['options'], d.behavior === 'allow');
      if (optionId !== null && d.behavior === 'allow' && typeof tc['toolCallId'] === 'string') approved.add(tc['toolCallId']);
    }
    send({ id, result: { outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId } } });
  };
  if (child !== null) {
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m: Rpc;
        try { m = JSON.parse(line) as Rpc; } catch { continue; }      // a log line on stdout: not ours
        if (!isObj(m)) continue;
        if (typeof m.method === 'string' && m.id !== undefined && m.id !== null) {
          if (m.method === 'session/request_permission') void onPermission(m.id, isObj(m.params) ? m.params : {});
          else send({ id: m.id, error: { code: -32601, message: `${m.method}: not offered by this client` } });
        } else if (m.method === 'session/update' && isObj(m.params) && isObj(m.params['update'])) onUpdate(m.params['update']);
        else if (typeof m.id === 'number' && pending.has(m.id)) {
          const p = pending.get(m.id)!; pending.delete(m.id);
          if (m.error !== undefined) p.no(Object.assign(new Error(`${m.error.message ?? 'error'} (${m.error.code ?? '?'})`), { code: m.error.code, rpc: true })); else p.ok(isObj(m.result) ? m.result : {});
        }
      }
      if (buf.length > 16 << 20) { fail(new Error('the ACP agent sent a line over 16 MiB')); stop(child.pid, () => child.kill('SIGTERM')); }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => { err = (err + d).slice(-4000); });
    child.stdin.on('error', () => {});
    child.on('error', (e) => fail(new Error(`the ACP agent did not start: ${e.message}`)));
    child.on('close', (code, sig) => {
      const last = err.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
      fail(new Error(`the ACP agent ${closed ? 'was stopped' : `exited (${sig ?? `code ${code}`})`}${last ? `: ${last}` : ''}`));
    });
  }
  const timed = <T>(p: Promise<T>, what: string): Promise<T> => new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error(`the ACP agent did not answer ${what} within ${startMs / 1000} s (host acp --start-timeout)`)), startMs);
    p.then((v) => { clearTimeout(t); ok(v); }, (e: unknown) => { clearTimeout(t); no(e); });
  });
  const next = async (): Promise<SdkMsg> => {
    for (;;) {
      const m = queue.shift();
      if (m instanceof Error) throw m;
      if (m !== undefined) return m;
      await new Promise<void>((r) => { wake = r; });
      wake = null;
    }
  };
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (turn !== null) { send({ method: 'session/cancel', params: { sessionId: sid } }); turn.abort(); }
    if (child === null) { fail(new Error('the ACP agent was stopped')); return; }
    child.stdin.end();
    // A grace for the cancel (and stdin's end) to be read, the exit ending it early; then SIGTERM, then SIGKILL.
    if (child.exitCode !== null || child.signalCode !== null) return;
    let t2: NodeJS.Timeout | undefined;
    const t = setTimeout(() => { stop(child.pid, () => child.kill('SIGTERM')); t2 = setTimeout(() => child.kill('SIGKILL'), CLOSE_KILL_MS); }, CLOSE_GRACE_MS);
    void exited.then(() => { clearTimeout(t); clearTimeout(t2); });
  };
  async function* run(): AsyncGenerator<SdkMsg> {
    try {
      if (gone !== null) throw gone;
      const init = await timed(request('initialize', { protocolVersion: ACP_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'sigelo-agent', version: agentVersion() } }), 'initialize');
      if (init['protocolVersion'] !== ACP_VERSION) throw new Error(`the ACP agent speaks protocol version ${JSON.stringify(init['protocolVersion'])}, this client ${ACP_VERSION}`);
      const ai = init['agentInfo'], an = isObj(ai) ? (str(ai['title']) && ai['title'] !== '' ? ai['title'] : ai['name']) : undefined;
      if (isObj(ai) && str(an) && an !== '') agent = { name: an, ...(str(ai['version']) && ai['version'] !== '' && { version: ai['version'] }) };
      const caps = init['agentCapabilities'];
      loadSession = isObj(caps) && caps['loadSession'] === true;
      const signIn = (e: unknown): Error => {
        if ((e as { code?: number }).code !== -32000) return e as Error;
        const ms = Array.isArray(init['authMethods']) ? init['authMethods'].filter(isObj).map((x) => String(x['name'] ?? x['id'] ?? '')).filter(Boolean) : [];
        return new Error(`the ACP agent needs signing in on this machine first${ms.length ? ` (${ms.join(', ')})` : ''}: sign it in there, it is tried again`);
      };
      // The kept session (options.resume) when the agent can load one; its JSON-RPC error: a new one (a timeout or an exit: thrown).
      const keptId = str(options['resume']) && options['resume'] !== '' ? options['resume'] : null;
      let s: Record<string, unknown> | null = null;
      if (keptId !== null && loadSession) {
        loading = true;
        try { s = await timed(request('session/load', { sessionId: keptId, cwd, mcpServers: [] }), 'session/load'); sid = keptId; resumed = true; } catch (e) {
          if ((e as { rpc?: boolean }).rpc !== true || (e as { code?: number }).code === -32000) throw signIn(e);
          resumeError = (e as Error).message.slice(0, 200);
        } finally { loading = false; }
      }
      if (s === null) {
        try { s = await timed(request('session/new', { cwd, mcpServers: [] }), 'session/new'); } catch (e) { throw signIn(e); }
        if (typeof s['sessionId'] !== 'string') throw new Error('the ACP agent\'s session/new gave no sessionId');
        sid = s['sessionId'];
      }
      cfg = Array.isArray(s['configOptions']) ? s['configOptions'] : []; modes = s['modes']; models = s['models']; ready = true;
      told();
      let first = !resumed;
      const it = prompt[Symbol.asyncIterator]();
      for (;;) {
        const r = await Promise.race([it.next(), dead]);
        if (r.done) break;
        const u = r.value;
        said = []; saidLen = 0; tools = new Map(); turn = new AbortController();
        guarded = (u as SdkUser & { guard?: boolean }).guard === true; approved = new Set(); unasked = null;
        const blocks = [...(first && note !== '' ? [{ type: 'text', text: note }] : []), { type: 'text', text: u.message.content }];
        first = false;
        const me = turn;
        request('session/prompt', { sessionId: sid, prompt: blocks }).then((r) => {
          const stop = String(r['stopReason'] ?? ''), text = said.join('');
          thoughtSaid();
          if (unasked !== null) { push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: text, errors: [`${UNASKED}: ${unasked}`] }); return; }
          push(stop === 'end_turn' || (text.trim() !== '' && stop !== 'cancelled') ? { type: 'result', subtype: 'success', is_error: false, result: text }
            : { type: 'result', subtype: 'error_during_execution', is_error: true, result: text, errors: [`stop reason ${stop || 'none'}`] });
        }, (e: Error) => { if (gone === null) push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: said.join(''), errors: [e.message] }); });
        for (;;) {
          const m = await next();
          yield m;
          if (m.type === 'result') break;
        }
        me.abort();
        if (turn === me) turn = null;
      }
    } finally { close(); await exited; }
  }
  // The running turn ended (the host's task turn its proposer cancelled): session/cancel, a permission waiting answered cancelled.
  const interrupt = async (): Promise<void> => { if (turn !== null && sid !== '' && !closed) { send({ method: 'session/cancel', params: { sessionId: sid } }); turn.abort(); } };
  return Object.assign(run(), { close, interrupt, setConfigOption, setMode, acpConfig: (): AcpConfig => ({ ready, ...(agent !== undefined && { agent }), options: view(),
    ...(loadSession !== undefined && { loadSession }), ...(ready && { sessionId: sid, resumed }), ...(resumeError !== undefined && { resumeError }) }) });
}
