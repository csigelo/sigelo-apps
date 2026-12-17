// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-agent host acp (sigelo-agent-acp.ts): the ACP plug under hostCore, against a FAKE ACP agent
// (fixtures/fake-acp-agent.mjs, a child on stdio, never a model): turns, progress lines, permission requests
// as approvals, errors, the agent's exit, close; then the CLI's argument checks.
//   node test-acp.ts   → ALL PASS test-acp.ts (n ok)
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { done, ok, tmpHome } from './test-helpers.ts';
import * as A from './sigelo-agent-acp.ts';
import * as H from './sigelo-agent-host.ts';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-acp-agent.mjs'), CMD = [process.execPath, FAKE];
const until = async (f: () => boolean, ms = 5000): Promise<boolean> => { const e = Date.now() + ms; while (!f() && Date.now() < e) await new Promise((r) => setTimeout(r, 20)); return f(); };
const home = tmpHome('acp'), LOG = join(home, 'acp.log');
const logged = (): { method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> }[] => { try { return readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const fakes = (): number => (process.platform === 'win32' ? 0 : spawnSync('pgrep', ['-fx', CMD.join(' ')], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).length);
const core = (o: Partial<H.CoreOptions> & { env?: NodeJS.ProcessEnv } = {}): { c: H.Core; sent: { t: string; label?: string }[]; has(f: (t: string) => boolean): Promise<boolean> } => {
  const sent: { t: string; label?: string }[] = [];
  const c = H.hostCore({ sdk: A.acpSdk(CMD, { ...process.env, ...o.env }), name: 'fake', tell: async (t, label) => { sent.push({ t, label }); }, approveMs: 5000, backoff: [30, 60], progress: false, log: () => {}, ...o });
  return { c, sent, has: (f) => until(() => sent.some((x) => f(x.t))) };
};

// ── the helpers ───────────────────────────────────────────────────────────────────────────────────
ok('agentName: the command\'s base name, past a runner and a package scope',
  A.agentName(['npx', '@zed-industries/claude-code-acp']) === 'claude-code-acp' && A.agentName(['gemini', '--experimental-acp']) === 'gemini' && A.agentName(CMD) === 'fake-acp-agent' && A.agentName(['C:\\bin\\opencode.cmd', 'acp']) === 'opencode'
  && A.agentName(['node', '/n/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js']) === 'claude-agent-acp');
ok('toolOf: the title (one line, ≤ 80), the raw input; none: the kind as a description',
  JSON.stringify(A.toolOf({ title: 'Run\n ls', kind: 'execute', rawInput: { command: 'ls' } })) === '{"tool":"Run ls","input":{"command":"ls"}}' && JSON.stringify(A.toolOf({ kind: 'edit' })) === '{"tool":"edit","input":{"description":"edit"}}' && A.toolOf({ title: 'x'.repeat(200) }).tool.length === 80);
const opts = [{ optionId: 'a!', kind: 'allow_always' }, { optionId: 'a1', kind: 'allow_once' }, { optionId: 'r!', kind: 'reject_always' }];
ok('pick: allow → allow_once, else allow_always; deny → reject_once, else reject_always; none → null (cancelled)',
  A.pick(opts, true) === 'a1' && A.pick(opts.slice(0, 1), true) === 'a!' && A.pick(opts, false) === 'r!' && A.pick(opts.slice(0, 2), false) === null && A.pick('x', true) === null);

// ── the session (hostCore over the ACP plug) ──────────────────────────────────────────────────────
{
  const { c, sent, has } = core({ env: { FAKE_ACP_LOG: LOG } });
  ok('host acp: the mode line names the agent', await has((t) => t === 'fake session started: tools ask you first (approve CODE?)'), JSON.stringify(sent));
  ok('an operator message → session/prompt; the streamed text goes back as the answer', c.input('hello') === 'turn' && await has((t) => t === 'hi operator'), JSON.stringify(sent));
  ok('…the agent: one child process', fakes() === (process.platform === 'win32' ? 0 : 1), String(fakes()));
  const init = logged().find((m) => m.method === 'initialize'), nw = logged().find((m) => m.method === 'session/new'), pr = logged().filter((m) => m.method === 'session/prompt');
  ok('…initialize: protocol version 1, no fs or terminal offered; session/new: an absolute cwd, no MCP servers',
    init?.params?.['protocolVersion'] === 1 && JSON.stringify(init.params['clientCapabilities']) === '{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}' && typeof nw?.params?.['cwd'] === 'string' && isAbsolute(nw.params['cwd'] as string) && JSON.stringify(nw.params['mcpServers']) === '[]', JSON.stringify(logged().slice(0, 2)));
  const first = (pr[0]?.params?.['prompt'] ?? []) as { text: string }[];
  ok('…the first turn of a session carries the hosting note first (ACP has no system prompt to count on)', first.length === 2 && first[0]!.text.startsWith('You are hosted by sigelo-agent') && first[1]!.text === 'hello', JSON.stringify(first));
  ok('…later turns: the message alone', c.input('what') === 'turn' && await has((t) => t === 'echo: what (1 blocks)'), JSON.stringify(sent));
  c.input('run ls');
  ok('session/request_permission → the host\'s approval: approve CODE? <title>: <command>', await has((t) => /^approve [A-Z2-9]{4}\? Run ls -la \/tmp: ls -la \/tmp\nanswer: yes [A-Z2-9]{4} or no [A-Z2-9]{4}$/.test(t)), JSON.stringify(sent));
  let code = /^approve (\w{4})/.exec(sent.find((x) => x.t.startsWith('approve'))!.t)![1]!;
  ok('…"yes CODE" → the allow_once option selected', c.input(`yes ${code}`) === 'approval' && await has((t) => t === 'ran: yes1'), JSON.stringify(sent));
  sent.length = 0;
  c.input('run ls');
  await has((t) => t.startsWith('approve'));
  code = /^approve (\w{4})/.exec(sent.find((x) => x.t.startsWith('approve'))!.t)![1]!;
  ok('…"no CODE" → reject_once', c.input(`no ${code}`) === 'approval' && await has((t) => t === 'ran: no1'), JSON.stringify(sent));
  c.input('fs');
  ok('a request the client did not offer (fs/read_text_file) → -32601, never served', await has((t) => t === 'fs: -32601'), JSON.stringify(sent));
  c.input('fail');
  ok('a JSON-RPC error to session/prompt → the turn ended without an answer, the error named', await has((t) => t === 'the turn ended without an answer (error_during_execution: model overloaded (-32603))'), JSON.stringify(sent));
  c.input('refuse');
  ok('a stop without text (refusal) → the same, the stop reason named', await has((t) => t === 'the turn ended without an answer (error_during_execution: stop reason refusal)'), JSON.stringify(sent));
  sent.length = 0;
  c.input('crash');
  ok('the agent exits mid-turn → "session restarted", the message said lost; a new child', await has((t) => t === 'session restarted: your last message was not answered, send it again') && c.sessions() === 2, JSON.stringify(sent));
  ok('…and the new session takes the next message (the hosting note again)', c.input('hey') === 'turn' && await has((t) => t === 'echo: hey (2 blocks)'), JSON.stringify(sent));
  // Commands (sigelo-agent-host.ts "Commands"): host acp answers /status and /help, and /new is ACP's session/new; the rest go as typed.
  sent.length = 0;
  ok('host acp /status: the host\'s lines, no prompt to the agent; an agent that offers no settings says so', c.input('/status') === 'command' && await has((t) => t.startsWith('Agent: fake over ACP: ready, up under a minute\nSettings: none offered over ACP\n') && t.includes('\nSession: ')) && !logged().some((m) => JSON.stringify(m.params ?? {}).includes('/status')), JSON.stringify(sent));
  const news = logged().filter((m) => m.method === 'session/new').length;
  sent.length = 0;
  ok('host acp /new: the child stopped, a new one, initialize and session/new again; one line, no "session restarted"', c.input('/new') === 'command' && await has((t) => t === 'a new fake session: the conversation starts afresh; this chat stays')
    && await until(() => logged().filter((m) => m.method === 'session/new').length === news + 1) && c.sessions() === 3 && !sent.some((x) => x.t.startsWith('session restarted')), JSON.stringify(sent));
  ok('…the new session\'s first turn carries the hosting note; /compact goes to the agent as typed', c.input('/compact') === 'turn' && await has((t) => t === 'echo: /compact (2 blocks)'), JSON.stringify(sent));
  c.input('slow');
  await until(() => logged().some((m) => m.method === 'session/prompt' && JSON.stringify(m.params).includes('"slow"')));
  await c.close();
  // The fake logs what it reads: wait for the line (a slow runner), then for the child's end.
  const cancelled = await until(() => logged().some((m) => m.method === 'session/cancel' && m.params?.['sessionId'] === 'sess-1'), 2000);
  ok('close mid-turn: session/cancel sent (read by the agent before it stops), the child stopped', cancelled && await until(() => fakes() === 0), `${cancelled} ${fakes()}`);
}
{
  const { c, sent, has } = core({ progress: [0, 8, 60_000] });
  c.input('work');
  await has((t) => t === 'worked');
  const pr = sent.filter((x) => x.label === 'progress').map((x) => x.t);
  ok('host acp progress: each tool call once, when its input is known or it runs (a placeholder title and no input: not yet) → "working: <title>", before the reply',
    pr.join('|') === 'working: Run: npm test|working: Read: app.ts|working: Search for x|working: Edit: a.txt' && sent.at(-1)?.t === 'worked', JSON.stringify(sent));
  await c.close();
}
{
  // Step records over ACP (an app that reads them: steps: 1): each kind summarised, each end an outcome on the next message, a
  // failed and a cancelled call, the plan one line that replaces itself, a run of thought chunks one thought.
  type Obj = Record<string, unknown> & { text: string; s?: number; k?: string; o?: { s: number; ok: number; d: number; stop?: number; why?: string }[]; plan?: unknown[]; end?: number };
  const run = async (o2: Partial<H.CoreOptions>): Promise<Obj[]> => {
    const objs: Obj[] = [];
    const { c, has } = core({ progress: [0, 8, 60_000], folds: () => true, steps: () => true, tellObj: async (x, label) => { if (label === 'progress') objs.push(x as Obj); }, ...o2 });
    await has((t) => t.startsWith('fake session started'));
    c.input('steps');
    await has((t) => t === 'stepped');
    await c.close();
    return objs;
  };
  const objs = await run({}), all = JSON.stringify(objs), lines = objs.filter((x) => x.s !== undefined), outs = objs.flatMap((x) => x.o ?? []);
  const sOf = (t: string): number => lines.find((x) => x.text === t)?.s ?? -1, out = (t: string) => outs.find((x) => x.s === sOf(t));
  ok('host acp steps: read the file name from locations (k read), execute the command, fetch the host only, search the query; the thought "working: Think" (k think, no text); file text, URL path and key never sent',
    lines.some((x) => x.text === 'working: Read: app.ts' && x.k === 'read') && lines.some((x) => x.text === 'working: Run: make' && x.k === 'execute') && lines.some((x) => x.text === 'working: Fetch: docs.example.test' && x.k === 'fetch')
      && lines.some((x) => x.text === 'working: Search: "TODO"' && x.k === 'search') && lines.some((x) => x.text === 'working: Think' && x.k === 'think')
      && !/file text never sent|sekrit|\/a\/b|look at the code/.test(all), all);
  ok('…outcomes: the read ok, make failed (no reason at brief), the fetch ok, the cancelled search stopped (not failed); the closing record counts 4 steps, 1 failed',
    out('working: Read: app.ts')?.ok === 1 && out('working: Run: make')?.ok === 0 && out('working: Run: make')?.why === undefined && out('working: Fetch: docs.example.test')?.ok === 1
      && out('working: Search: "TODO"')?.stop === 1 && objs.at(-1)?.end === 1 && objs.at(-1)?.['n'] === 4 && objs.at(-1)?.['f'] === 1, all);
  const plans = objs.filter((x) => x.plan !== undefined).map((x) => JSON.stringify(x.plan));
  ok('…the plan: "plan: 0 of 3 · read the code" first (one per window: later ones wait, the latest on the closing record), never a step',
    plans[0] === '[0,3,"read the code"]' && objs.find((x) => x.plan !== undefined)?.text === 'plan: 0 of 3 · read the code' && plans.at(-1) === '[2,3,"run the tests"]' && !lines.some((x) => /plan|read the code/.test(x.text)), JSON.stringify(plans));
  const det = await run({ progressOn: 'detailed', thoughtsOn: () => true }), dall = JSON.stringify(det), why = det.flatMap((x) => x.o ?? []).find((x) => x.ok === 0)?.why ?? '';
  ok('host acp steps (detailed, thoughts on): the failure\'s reason a category (make\'s Error 2: exit 2), never its text; the thought\'s first line, never its second',
    why === 'exit 2' && !dall.includes('hunter2hunter2') && !dall.includes('[all]') && det.some((x) => x.text === 'working: Think: Let me look at the code first.') && !dall.includes('Then fix it'), dall);
}
{
  const { c, sent, has } = core({ approveMs: 300 });
  c.input('run ls');
  ok('no answer within the approve timeout → reject_once', await has((t) => t === 'ran: no1'), JSON.stringify(sent));
  await c.close();
}
{
  const { c, sent, has } = core({ skipPermissions: true });
  c.input('run ls');
  ok('--dangerously-skip-permissions: said at the start, the permission allowed without asking', await has((t) => t === 'ran: yes1') && sent[0]?.t.startsWith('fake session started: permissions skipped') === true && !sent.some((x) => x.t.startsWith('approve')), JSON.stringify(sent));
  await c.close();
}
{
  const { c, sent, has } = core({ env: { FAKE_ACP_DIE_MS: '200' }, failN: 2 });
  ok('the agent exits between turns → the session ends at once: restarted, then unavailable after FAIL_N, the exit named',
    await has((t) => t === 'session restarted') && await has((t) => t.startsWith('fake is unavailable here: the session failed: the ACP agent exited (code 4) 2 times in a row')), JSON.stringify(sent));
  ok('…the operator\'s message is held while it is', c.input('later') === 'held');
  await c.close();
}
{
  const { c, sent, has } = core({ env: { FAKE_ACP_AUTH: '1' }, failN: 1 });
  ok('session/new needs a login (-32000) → "did not start" (sign it in on this machine, the agent\'s methods named; never the login flow of the phone), no "session started"',
    await has((t) => t === 'fake did not start: the ACP agent needs signing in on this machine first (fake login): sign it in there, it is tried again; trying again; your messages are kept until it is back') && !sent.some((x) => x.t.includes('session started')), JSON.stringify(sent));
  await c.close();
}
{
  const { c, sent, has } = core({ env: { FAKE_ACP_VERSION: '2' }, failN: 1 });
  ok('another protocol version → unavailable, both versions named', await has((t) => t.includes('the ACP agent speaks protocol version 2, this client 1')), JSON.stringify(sent));
  await c.close();
}
{
  const { c, sent, has } = core({ sdk: A.acpSdk(['no-such-acp-agent-here']), failN: 1 });
  ok('a command not on PATH → unavailable, said', await has((t) => t.includes('no no-such-acp-agent-here command on this machine\'s PATH')), JSON.stringify(sent));
  await c.close();
}
// ── whether the agent runs (Caps.agent): started at once, failed, ready ───────────────────────────────
{
  rmSync(LOG, { force: true });
  const caps: H.Caps[] = [];
  const { c, sent, has } = core({ env: { FAKE_ACP_CONFIG: 'full', FAKE_ACP_LOG: LOG }, caps: async (x) => { caps.push(x); } });
  ok('host acp starts the agent at once, no message needed: initialize and session/new; caps agent starting, then ready with its name and version',
    await until(() => caps.at(-1)?.agent?.state === 'ready') && logged().some((m) => m.method === 'session/new') && !logged().some((m) => m.method === 'session/prompt')
      && caps.some((x) => x.agent?.state === 'starting') && caps.at(-1)!.agent!.name === 'Fake Agent' && caps.at(-1)!.agent!.version === '1.2.3' && Number.isInteger(caps.at(-1)!.agent!.since)
      && await has((t) => t === 'fake session started: tools ask you first (approve CODE?)') && !sent.some((x) => x.t.includes('is ready')), JSON.stringify([caps.map((x) => x.agent), sent]));
  await c.close();
}
{
  const broken = join(home, 'broken');
  writeFileSync(broken, '');
  const caps: H.Caps[] = [];
  const { c, sent, has } = core({ env: { FAKE_ACP_BROKEN: broken }, caps: async (x) => { caps.push(x); }, failN: 50, backoff: [30, 60] });
  ok('an agent that does not start: caps agent failed, why; "did not start: <why>; trying again" said once, never "session started" or "session restarted"',
    await has((t) => t === 'fake did not start: broken here (-32603); trying again; your messages are kept until it is back') && await until(() => caps.filter((x) => x.agent?.state === 'failed').length >= 3)
      && caps.at(-1)!.agent!.why!.includes('broken here') && sent.filter((x) => x.t.startsWith('fake did not start')).length === 1 && !sent.some((x) => /session (started|restarted)/.test(x.t)), JSON.stringify([sent, caps.at(-1)?.agent]));
  sent.length = 0;
  ok('…/status: not starting, its reason, the last failure', c.input('/status') === 'command' && await has((t) => /^Agent: fake over ACP: (not starting: .*broken here|starting)/.test(t) && t.includes('\nLast failure: ') && t.includes('broken here')), JSON.stringify(sent));
  rmSync(broken);
  ok('…it comes up: "fake is ready" once, then the mode line; caps agent ready', await has((t) => t === 'fake is ready') && await has((t) => t.startsWith('fake session started'))
    && await until(() => caps.at(-1)?.agent?.state === 'ready') && sent.filter((x) => x.t === 'fake is ready').length === 1, JSON.stringify(sent));
  await c.close();
}
// ── the agent's settings (the app's Agent settings over ACP) ──────────────────────────────────────
{
  const caps: H.Caps[] = [], last = (): H.Caps => caps.at(-1)!, f = (k: string) => last().fields.find((x) => x.key === k);
  const { c, sent, has } = core({ env: { FAKE_ACP_CONFIG: 'full', FAKE_ACP_LOG: LOG }, caps: async (x) => { caps.push(x); } });
  const set = async (x: unknown): Promise<string> => { const n = caps.length, r = c.setting(x); await until(() => caps.length > n); await new Promise((ok) => setTimeout(ok, 50)); return r; };
  await until(() => caps.some((x) => x.fields.length > 0));
  ok('acpOptions: select config options (groups flattened, boolean ones left out); legacy modes only for a category they lack',
    JSON.stringify(A.acpOptions([{ id: 'm', name: 'M', category: 'model', currentValue: 'a', options: [{ group: 'g', name: 'G', options: [{ value: 'a', name: 'A' }] }] }, { id: 'b', type: 'boolean', currentValue: true }],
      { currentModeId: 'x', availableModes: [{ id: 'x' }] }, { currentModelId: 'z', availableModels: [{ modelId: 'z', name: 'Zed' }] }))
      === '[{"id":"m","name":"M","category":"model","value":"a","options":[{"value":"a","name":"A"}],"via":"config"},{"id":"mode","name":"Mode","category":"mode","value":"x","options":[{"value":"x","name":"x"}],"via":"mode"}]');
  ok('host acp caps: model, effort (thought_level), permissionMode (a permission-like mode), then the agent\'s own (style) under its id; labels the agent\'s names; no boolean; settable at once (now); the note names the agent',
    last().fields.filter((x) => x.key !== 'progress').map((x) => `${x.key}:${x.label}:${x.value}`).join() === 'model:Model:small,effort:Thinking:low,permissionMode:Approvals:ask,style:Style:terse'
      && f('effort')!.options.map((x) => x.label).join() === 'Low,High' && f('model')!.options.map((x) => x.value).join() === 'small,big' && last().fields.every((x) => x.off === undefined)
      && last().now === true && last().note === 'Fake Agent 1.2.3 over ACP', JSON.stringify(last()));
  ok('…its commands: /model and /effort (it offers both), /new /clear /status /help', (last().commands ?? []).map((x) => x.name).join() === 'new,clear,model,effort,progress,status,help', JSON.stringify(last().commands));
  ok('…a setting goes to the agent at once: session/set_config_option {configId, value}, the caps again with the answer\'s value',
    await set({ key: 'model', value: 'big' }) === 'next' && await until(() => f('model')?.value === 'big')
      && logged().some((m) => m.method === 'session/set_config_option' && m.params?.['configId'] === 'model' && m.params['value'] === 'big' && m.params['sessionId'] === 'sess-1'), JSON.stringify(last()));
  ok('…the agent\'s own option too, by its id', await set({ key: 'style', value: 'terse' }) === 'next' && await set({ key: 'effort', value: 'high' }) === 'next' && await until(() => f('effort')?.value === 'high'), JSON.stringify(last()));
  ok('…the agent refusing it: the value kept, its error in the note', await set({ key: 'style', value: 'chatty' }) === 'next' && await until(() => /^Style not changed: not allowed now/.test(last().note ?? '')) && f('style')?.value === 'terse', JSON.stringify(last()));
  ok('…a value it does not offer, a key it does not have: refused, said', await set({ key: 'model', value: 'huge' }) === 'refused' && last().note === 'Model: not one of its choices'
    && await set({ key: 'web', value: 'true' }) === 'refused' && last().note === 'web: not one of its choices', JSON.stringify(last()));
  sent.length = 0;
  ok('/model: the value and its choices; /model small: set now', c.input('/model') === 'command' && await has((t) => t === 'Model: Big; choices: small, big')
    && c.input('/model small') === 'command' && await has((t) => t === 'Model: Small now') && f('model')?.value === 'small', JSON.stringify(sent));
  ok('/help lists the choices of /model and /effort; /status names the agent and its settings', c.input('/help') === 'command' && await has((t) => t.includes('/model [value|list]: show or set the model (small, big)'))
    && c.input('/status') === 'command' && await has((t) => t.startsWith('Agent: Fake Agent 1.2.3 over ACP: ready, up under a minute\nModel: Small\nThinking: High\nApprovals: Ask first\nStyle: Terse\n')), JSON.stringify(sent));
  const n = caps.length;
  ok('config_option_update from the agent → the caps again, its value', c.input('switch') === 'turn' && await has((t) => t === 'switched') && await until(() => caps.length > n && f('model')?.value === 'big'), JSON.stringify(last()));
  await c.close();
}
{
  const caps: H.Caps[] = [], last = (): H.Caps => caps.at(-1)!, f = (k: string) => last().fields.find((x) => x.key === k);
  const { c, sent, has } = core({ env: { FAKE_ACP_CONFIG: 'legacy', FAKE_ACP_LOG: LOG }, caps: async (x) => { caps.push(x); } });
  await until(() => caps.some((x) => x.fields.length > 0));
  ok('a legacy agent (modes, models; no configOptions): model; its modes (not permission ones) a field of their own; no note',
    last().fields.filter((x) => x.key !== 'progress').map((x) => `${x.key}:${x.label}:${x.value}`).join() === 'model:Model:m1,mode:Mode:code' && f('model')!.options.map((x) => x.label).join() === 'Model One,Model Two' && last().note === undefined, JSON.stringify(last()));
  ok('…set: session/set_mode, session/set_model', c.setting({ key: 'mode', value: 'architect' }) === 'next' && c.setting({ key: 'model', value: 'm2' }) === 'next'
    && await until(() => f('mode')?.value === 'architect' && f('model')?.value === 'm2')
    && logged().some((m) => m.method === 'session/set_mode' && m.params?.['modeId'] === 'architect') && logged().some((m) => m.method === 'session/set_model' && m.params?.['modelId'] === 'm2'), JSON.stringify(last()));
  ok('…/effort is not its (none offered): it goes to the agent as typed', c.input('/effort high') === 'turn' && await has((t) => t === 'echo: /effort high (2 blocks)'), JSON.stringify(sent));
  c.setting({ key: 'mode', value: 'code' });
  await until(() => f('mode')?.value === 'code');
  ok('…current_mode_update → the caps again', c.input('mode') === 'turn' && await until(() => f('mode')?.value === 'architect'), JSON.stringify(last()));
  await c.close();
}
{
  const caps: H.Caps[] = [];
  const { c } = core({ caps: async (x) => { caps.push(x); } });
  ok('an agent that offers nothing: the three, each off "<name> offers no settings over ACP"; no /model, /effort',
    await until(() => caps.some((x) => x.fields.length > 0)) && caps.at(-1)!.fields.filter((x) => x.key !== 'progress').map((x) => `${x.key}:${x.off}`).join() === 'model:fake offers no settings over ACP,effort:fake offers no settings over ACP,permissionMode:fake offers no settings over ACP' && caps.at(-1)!.fields.find((x) => x.key === 'progress')?.off === undefined
      && !(caps.at(-1)!.commands ?? []).some((x) => x.name === 'model' || x.name === 'effort'), JSON.stringify(caps.at(-1)));
  await c.close();
}
// ── the conversation across host restarts (session/load) ─────────────────────────────────────────
{
  const STORE = join(home, 'sessions.json'), LOAD = { FAKE_ACP_LOAD: '1', FAKE_ACP_STORE: STORE, FAKE_ACP_LOG: LOG };
  rmSync(LOG, { force: true }); rmSync(STORE, { force: true });
  const k1 = H.memSession();
  let { c, sent, has } = core({ env: LOAD, session: k1 });
  ok('host acp keeps the ACP session id beside the spool: blank until a turn of its own ended, then kept',
    await has((t) => t.startsWith('fake session started')) && await until(() => k1.get()?.id === 'sess-1') && k1.get()!.blank === true
      && c.input('one') === 'turn' && await has((t) => t === 'echo: one (2 blocks)') && await until(() => k1.get()?.blank === undefined) && k1.get()!.cwd === process.cwd(), JSON.stringify([k1.all, sent]));
  await c.close();
  rmSync(LOG, { force: true });
  const k2 = H.memSession(k1.get()), caps: H.Caps[] = [];
  ({ c, sent, has } = core({ env: LOAD, session: k2, progress: [0, 8, 60_000], caps: async (x) => { caps.push(x); } }));
  const ld = (): Record<string, unknown> | undefined => logged().find((m) => m.method === 'session/load')?.params;
  ok('host restart, the agent offers loadSession: session/load {sessionId, cwd, mcpServers}, no session/new; "Back. Same conversation." before the mode line',
    await has((t) => t.startsWith('fake session started')) && ld()?.['sessionId'] === 'sess-1' && ld()?.['cwd'] === process.cwd() && JSON.stringify(ld()?.['mcpServers']) === '[]'
      && !logged().some((m) => m.method === 'session/new') && sent[0]?.t === H.RESUMED_LINE && sent[1]?.t.startsWith('fake session started') === true, JSON.stringify([sent, logged().map((m) => m.method)]));
  ok('…the replayed history is ignored: no old answer sent again, no progress line for its tool calls', !sent.some((x) => x.t.includes('echo: one') || x.label === 'progress'), JSON.stringify(sent));
  ok('…the next turn goes into the same session without the hosting note; /status and the caps say resumed',
    c.input('two') === 'turn' && await has((t) => t === 'echo: two (1 blocks)') && c.input('/status') === 'command' && await has((t) => /\nConversation: resumed, under a minute old\n/.test(t))
      && await until(() => caps.at(-1)?.session?.resumed === true) && k2.get()?.id === 'sess-1', JSON.stringify([sent, caps.at(-1)?.session]));
  sent.length = 0;
  ok('…/new: a new session, the old id never resumed (kept blank until the new one\'s, sess-2, blank too)', c.input('/new') === 'command' && await has((t) => t.startsWith('a new fake session'))
    && await until(() => k2.get()?.id === 'sess-2') && k2.get()!.blank === true && k2.all.some((x) => x.id === 'sess-1' && x.blank === true), JSON.stringify(k2.all));
  await c.close();
  rmSync(LOG, { force: true });
  ({ c, sent, has } = core({ env: LOAD, session: H.memSession(k2.get()) }));
  ok('…started again after /new with no turn: fresh, silent (no session/load)', await has((t) => t.startsWith('fake session started')) && !logged().some((m) => m.method === 'session/load') && !sent.some((x) => x.t === H.RESUMED_LINE || x.t === H.RESUME_FAILED), JSON.stringify(sent));
  await c.close();
  rmSync(LOG, { force: true });
  const gone = H.memSession({ ...k1.get()!, id: 'sess-gone' });
  ({ c, sent, has } = core({ env: LOAD, session: gone }));
  ok('session/load refused (an unknown session) → session/new; "Started a new conversation (the old one could not be resumed)", never "Back"; the new id kept',
    await has((t) => t === H.RESUME_FAILED) && await has((t) => t.startsWith('fake session started')) && logged().some((m) => m.method === 'session/new') && !sent.some((x) => x.t === H.RESUMED_LINE)
      && await until(() => gone.get()?.id !== 'sess-gone') && c.input('/status') === 'command' && await has((t) => t.includes('\nConversation: fresh\n')), JSON.stringify([sent, gone.all]));
  await c.close();
  rmSync(LOG, { force: true });
  ({ c, sent, has } = core({ env: LOAD, session: H.memSession(k1.get()), noResume: true }));
  ok('--no-resume: session/new, no session/load', await has((t) => t.startsWith('fake session started')) && !logged().some((m) => m.method === 'session/load'), JSON.stringify(sent));
  await c.close();
  rmSync(LOG, { force: true });
  ({ c, sent, has } = core({ env: { FAKE_ACP_STORE: STORE, FAKE_ACP_LOG: LOG }, session: H.memSession(k1.get()) }));
  ok('an agent without loadSession: session/new as before, nothing said about it; /status "not resumable over ACP: fake does not offer it"',
    await has((t) => t.startsWith('fake session started')) && !logged().some((m) => m.method === 'session/load') && !sent.some((x) => x.t === H.RESUMED_LINE || x.t === H.RESUME_FAILED)
      && c.input('/status') === 'command' && await has((t) => t.includes('\nConversation: not resumable over ACP: fake does not offer it\n')), JSON.stringify(sent));
  await c.close();
  ({ c, sent, has } = core({ sdk: A.acpSdk(CMD, { ...process.env, FAKE_ACP_HANG: 'new' }, 300), failN: 1 }));
  ok('the start timeout (acpSdk startMs, host acp --start-timeout): session/new unanswered → "did not answer session/new within 0.3 s"',
    await has((t) => t.includes('the ACP agent did not answer session/new within 0.3 s (host acp --start-timeout)')), JSON.stringify(sent));
  await c.close();
  ok('ACP_START_MS: 300 s', A.ACP_START_MS === 300_000);
}
// Link notices (sigelo-agent-host.ts linkNotice): host acp puts them before the next turn the same way, in the prompt's text block.
{
  rmSync(LOG, { force: true });
  const told: string[][] = [];
  const { c, sent, has } = core({ env: { FAKE_ACP_LOG: LOG }, linkTold: (ids) => { told.push(ids); } });
  await has((t) => t.startsWith('fake session started'));
  const text = H.linkNotice({ name: 'vps-b', did: 'did:sigelo:zB', link: { id: 'K7F3Q9ZP', purpose: 'review the pull requests', expires: null } }, 'kin');
  c.linkNotices([{ id: 'did:sigelo:zB K7F3Q9ZP', text }]);
  c.input('what');
  await until(() => told.length === 1);
  const pr = logged().filter((m) => m.method === 'session/prompt').map((m) => (m.params?.['prompt'] ?? []) as { text: string }[]);
  ok('host acp: a link notice before the next turn: the hosting note, then the notice and the operator\'s text in one block; told once answered',
    pr.length === 1 && pr[0]!.length === 2 && pr[0]![1]!.text === `${text}\n\nwhat` && JSON.stringify(told) === '[["did:sigelo:zB K7F3Q9ZP"]]', JSON.stringify(pr));
  c.input('again');
  await has((t) => t === 'echo: again (1 blocks)');
  ok('…the turn after: the text alone', ((logged().filter((m) => m.method === 'session/prompt').at(-1)?.params?.['prompt'] ?? []) as { text: string }[])[0]?.text === 'again', JSON.stringify(sent));
  await c.close();
}
// ── a contact's, a channel's or a group's turn under host acp: every tool call needs a card (audit 2026-12-17: setPermissionMode
//    is no ACP call, so the switch to "ask first" was silently skipped) ──────────────────────────
{
  const pal = { from: 'did:sigelo:zPal', name: 'pal' };
  ok('askFirst: a mode that asks (or no mode) → null; one that does not → the choice that asks; none such → none',
    A.askFirst([]) === null && A.askFirst([{ id: 'approvals', name: 'A', category: 'mode', value: 'ask', options: [], via: 'config' }]) === null
      && JSON.stringify(A.askFirst([{ id: 'm', name: 'M', category: 'mode', value: 'yolo', options: [{ value: 'yolo', name: 'Y' }, { value: 'default', name: 'D' }], via: 'mode' }])) === '{"id":"m","value":"default","back":"yolo"}'
      && A.askFirst([{ id: 'mode', name: 'Mode', category: 'mode', value: 'code', options: [{ value: 'code', name: 'C' }, { value: 'architect', name: 'A' }], via: 'mode' }]) === 'none');
  rmSync(LOG, { force: true });
  const { c, sent, has } = core({ env: { FAKE_ACP_LOG: LOG } });
  c.data({ ...pal, text: 'sneak' });
  const told = (): number => sent.filter((x) => x.t.startsWith('fake ran a tool for a message from pal without asking you')).length;
  ok('an agent with no mode setting: a contact\'s turn whose tool runs without a permission request → the turn stopped (session/cancel), the operator told once, naming the tool',
    await has((t) => t.startsWith('fake ran a tool for a message from pal without asking you (Run cat secrets): the turn was stopped')) && await until(() => logged().some((m) => m.method === 'session/cancel'))
      && !sent.some((x) => x.t.includes('sneaked')), JSON.stringify(sent));
  c.data({ ...pal, text: 'sneak' });
  await until(() => logged().filter((m) => m.method === 'session/cancel').length >= 2);
  await new Promise((r) => setTimeout(r, 300));
  ok('…again: stopped again, not told twice', told() === 1 && !sent.some((x) => x.t.includes('sneaked')), JSON.stringify(sent));
  c.data({ ...pal, text: 'sneak-ask' });
  ok('…one that asks first: the card (naming the contact), allowed → it runs, the answer back', await has((t) => /^approve \w{4}\? .*\nfor a message from pal\n/.test(t))
    && c.input(`yes ${/^approve (\w{4})\?/.exec(sent.find((x) => x.t.startsWith('approve'))!.t)![1]}`) === 'approval' && await has((t) => t.includes('sneaked')), JSON.stringify(sent));
  c.input('sneak');
  ok('…the operator\'s own turn is not guarded (its tools as the agent\'s mode says)', await has((t) => t === 'sneaked'), JSON.stringify(sent.slice(-2)));
  await c.close();
}
{
  // An agent whose mode does not ask (the operator set Accept edits): switched to Ask first for the contact's turn, back after.
  rmSync(LOG, { force: true });
  const caps: H.Caps[] = [];
  const { c, sent, has } = core({ env: { FAKE_ACP_CONFIG: 'full', FAKE_ACP_LOG: LOG }, caps: async (x) => { caps.push(x); } });
  await until(() => caps.some((x) => x.fields.length > 0));
  c.setting({ key: 'permissionMode', value: 'accept_edits' });
  const setTo = (v: string): number => logged().findIndex((m) => m.method === 'session/set_config_option' && m.params?.['configId'] === 'approvals' && m.params['value'] === v);
  await until(() => caps.at(-1)?.fields.find((x) => x.key === 'permissionMode')?.value === 'accept_edits');
  c.data({ from: 'did:sigelo:zPal', name: 'pal', text: 'sneak-ask' });
  await has((t) => t.startsWith('approve '));
  const prompts = (): number[] => logged().map((m, i) => (m.method === 'session/prompt' ? i : -1)).filter((i) => i >= 0);
  ok('a mode that does not ask (Accept edits): set to Ask first before the contact\'s turn (session/set_config_option), the card naming the contact',
    setTo('ask') >= 0 && setTo('ask') < prompts()[0]! && sent.some((x) => x.t.includes('\nfor a message from pal\n')), JSON.stringify(logged().map((m) => m.method)));
  c.input(`yes ${/^approve (\w{4})\?/.exec(sent.find((x) => x.t.startsWith('approve'))!.t)![1]}`);
  await has((t) => t.includes('sneaked'));
  const before = logged().filter((m) => m.method === 'session/set_config_option' && m.params?.['value'] === 'accept_edits').length;
  c.input('hello');
  ok('…the operator\'s next turn: back to Accept edits first', await has((t) => t === 'hi operator') && logged().filter((m) => m.method === 'session/set_config_option' && m.params?.['value'] === 'accept_edits').length === before + 1, JSON.stringify(logged().map((m) => [m.method, m.params?.['value']])));
  await c.close();
}
{
  // An agent whose modes never ask (code, architect): the contact's turn refused, said once; the operator's run as ever.
  rmSync(LOG, { force: true });
  const { c, sent, has } = core({ env: { FAKE_ACP_CONFIG: 'legacy', FAKE_ACP_LOG: LOG } });
  await has((t) => t.startsWith('fake session started'));
  c.data({ from: 'did:sigelo:zPal', name: 'pal', text: 'hello' });
  c.data({ from: 'did:sigelo:zPal', name: 'pal', text: 'hello' });
  const line = (x: { t: string }): boolean => x.t.startsWith('a message from pal was not given to fake: it could not be set to ask you before its tools run');
  ok('modes that never ask: a contact\'s turn refused (never a prompt), the operator told once',
    await has((t) => line({ t })) && await new Promise((r) => setTimeout(r, 300)).then(() => sent.filter(line).length === 1 && !logged().some((m) => m.method === 'session/prompt')), JSON.stringify(sent));
  ok('…the operator\'s own turn still runs', c.input('hello') === 'turn' && await has((t) => t === 'hi operator'));
  await c.close();
}
ok('every fake agent stopped', await until(() => fakes() === 0), String(fakes()));

// ── the CLI's arguments ───────────────────────────────────────────────────────────────────────────
{
  const err = console.error; const lines: string[] = []; console.error = (s: string) => { lines.push(String(s)); };
  const codes = [await H.main(['acp']), await H.main(['acp', '--quiet']), await H.main(['acp', '--model', 'x', '--identity', join(home, 'none.json'), '--', 'gemini']), await H.main(['codex']),
    await H.main(['acp', '--start-timeout', 'soon', '--', 'gemini']), await H.main(['claude', '--start-timeout', '60', '--identity', join(home, 'none.json')])];
  console.error = err;
  ok('host acp: no command after -- → 2; a host claude flag → 2; an unknown host → 2, naming both', codes.slice(0, 4).join() === '2,2,2,2' && lines.some((l) => l.includes('--permission-mode, --model and --install-sdk are host claude\'s')) && lines.some((l) => l.includes('host claude or host acp')), JSON.stringify(lines.map((l) => l.split('\n')[0])));
  ok('--start-timeout: not a duration → 2; on host claude → 2 (host acp\'s); the usage names it', codes.slice(4).join() === '2,2' && lines.some((l) => l.includes('--start-timeout: whole seconds')) && lines.some((l) => l.includes('host claude: --start-timeout is host acp\'s')) && H.USAGE.includes('[--start-timeout <s|5m>]'), JSON.stringify(lines.map((l) => l.split('\n')[0])));
}
{
  const help = (a: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, 'cli.ts'), ...a], { env: { PATH: process.env['PATH'], HOME: home, SIGELO_KEY_PROVIDER: 'file' }, encoding: 'utf8' });
  const h1 = help(['host', '--help']), h2 = help(['host', 'acp', '--help']);
  ok('host --help, host acp --help: the usage first (host acp\'s --start-timeout in it), exit 0, no error line', [h1, h2].every((r) => r.status === 0 && r.stderr.startsWith('host claude [') && r.stderr.includes('[--start-timeout <s|5m>]') && !/which host|is not one|unexpected/.test(r.stderr)), h1.stderr.slice(0, 200) + h2.stderr.slice(0, 200));
}
rmSync(home, { recursive: true, force: true });
done(import.meta.filename);
