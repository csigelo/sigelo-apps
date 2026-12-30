// SPDX-License-Identifier: AGPL-3.0-only
// Home groups from a generic MCP client, not a harness: the official @modelcontextprotocol/sdk Client
// when it resolves (SIGELO_MCP_SDK=<a directory whose node_modules has it>, or by name), else a raw
// JSON-RPC client of the same transports. Each of stdio and Streamable HTTP (--http): initialize,
// tools/list, then alice makes a home group and an auto link, modbot (a second identity, a second
// server) joins by it, both read through sigelo_inbox and post; two CLI members join. Agents moderate,
// people administer: alice's (a model's) link and role are refused (group_person) and her operator makes
// them with the CLI; modbot, made moderator, kicks by itself within the owner's cap (`group moderate
// --kicks 1`), refused past it and on the owner. Against a loopback relay (relay/, else
// SIGELO_RELAY_DIR; SKIP without one). `node test-generic.mjs` → ALL PASS or exit 1.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(here, '..', '..', '..', 'relay');
const sidecar = await import('../../agent/sigelo-agent-contact.ts');
const HAS_CONTACT = await sidecar.contactLib().then(() => true, (e) => { if (sidecar.absent(e)) return false; throw e; });
if (!HAS_CONTACT || !existsSync(join(RELAY_DIR, 'server.mjs'))) { console.log('SKIP generic client: no sigelo-contact or no relay checkout (SIGELO_RELAY_DIR)'); process.exit(0); }
const sigeloAt = (sub) => pathToFileURL(createRequire(new URL('../../agent/package.json', import.meta.url)).resolve(sub)).href;
const { keygen } = await import(sigeloAt('sigelo'));

// The official SDK, if present.
let SDK = null;
try {
  const req = createRequire(process.env.SIGELO_MCP_SDK ? join(process.env.SIGELO_MCP_SDK, 'x.js') : import.meta.url);
  const at = (p) => import(pathToFileURL(req.resolve(`@modelcontextprotocol/sdk/${p}`)).href);
  const [{ Client }, { StdioClientTransport }, { StreamableHTTPClientTransport }] = await Promise.all([at('client/index.js'), at('client/stdio.js'), at('client/streamableHttp.js')]);
  const version = JSON.parse((await import('node:fs')).readFileSync(join(dirname(req.resolve('@modelcontextprotocol/sdk/client/index.js')), '..', '..', '..', 'package.json'), 'utf8')).version;
  SDK = { Client, StdioClientTransport, StreamableHTTPClientTransport, version };
} catch { /* the raw client below */ }
console.log(`generic client: ${SDK ? `@modelcontextprotocol/sdk ${SDK.version}` : 'raw JSON-RPC (no @modelcontextprotocol/sdk here; SIGELO_MCP_SDK names one)'}`);

const dir = mkdtempSync(join(tmpdir(), 'sigelo-mcp-generic-'));
let fails = 0, passes = 0;
const ok = (c, name, extra = '') => { if (c) passes++; else { fails++; console.error(`FAIL ${name} ${extra}`); } };
const TOKEN = 't'.repeat(40);
const base = { SIGELO_KEY_PROVIDER: 'file', SIGELO_WALLET_URL: '', SIGELO_WALLET_TOKEN: '', HOME: dir };

// A server process and a client over it: { tools(), call(name, args) → {isError, text, data, code}, close() }.
async function connect(transport, env) {
  const full = { ...process.env, ...base, ...env };
  delete full.SIGELO_MCP_TOKEN;
  const server = join(here, 'server.mjs');
  let http = null, stderr = '';
  if (transport === 'http') {
    http = spawn(process.execPath, [server, '--http', '--port', '0'], { env: { ...full, SIGELO_MCP_TOKEN: TOKEN }, stdio: ['ignore', 'ignore', 'pipe'] });
    const exited = new Promise((res) => http.on('exit', () => res(null)));
    const up = new Promise((res) => http.stderr.on('data', (d) => { stderr += d; const m = /listening on (http:\/\/\S+)/.exec(stderr); if (m && /Open WebUI: .*\n/.test(stderr)) res(m[1]); }));
    http.url = await Promise.race([up, exited]);
    if (!http.url) throw new Error(`--http did not start: ${stderr}`);
  }
  const shape = (r) => {
    const text = r.content?.[0]?.text ?? '';
    let data; try { data = JSON.parse(text); } catch { data = undefined; }
    return { isError: r.isError === true, text, data, code: r.structuredContent?.code };
  };
  if (SDK) {
    const client = new SDK.Client({ name: 'generic-test', version: '0' });
    const t = transport === 'http'
      ? new SDK.StreamableHTTPClientTransport(new URL(http.url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } })
      : new SDK.StdioClientTransport({ command: process.execPath, args: [server], env: full, stderr: 'pipe' });
    // The version the SDK negotiated: it hands it to the transport (setProtocolVersion; stdio has none).
    let protocol;
    const set = t.setProtocolVersion?.bind(t);
    t.setProtocolVersion = (v) => { protocol = v; set?.(v); };
    await client.connect(t);
    const opts = { timeout: 300000 };
    return {
      version: client.getServerVersion(), protocol,
      tools: async () => (await client.listTools(undefined, opts)).tools,
      call: async (name, args = {}) => shape(await client.callTool({ name, arguments: args }, undefined, opts)),
      close: async () => { await client.close(); if (http) { http.kill('SIGTERM'); await new Promise((r) => http.on('exit', r)); } },
    };
  }
  // Raw: line-delimited JSON-RPC on stdio; one POST per message over HTTP with the session it was given.
  let rpc, close, sid = null, pv = null;
  if (transport === 'http') {
    rpc = async (method, params, notify = false) => {
      const res = await fetch(http.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${TOKEN}`, ...(sid && { 'Mcp-Session-Id': sid }), ...(pv && { 'MCP-Protocol-Version': pv }) },
        body: JSON.stringify({ jsonrpc: '2.0', ...(!notify && { id: 1 }), method, ...(params && { params }) }) });
      sid ??= res.headers.get('mcp-session-id');
      return notify ? null : res.json();
    };
    close = async () => { await fetch(http.url, { method: 'DELETE', headers: { Authorization: `Bearer ${TOKEN}`, 'Mcp-Session-Id': sid } }); http.kill('SIGTERM'); await new Promise((r) => http.on('exit', r)); };
  } else {
    const p = spawn(process.execPath, [server], { env: full, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '', next = 1; const waiting = new Map();
    p.stderr.on('data', () => {});
    p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); waiting.delete(m.id); } });
    rpc = (method, params, notify = false) => new Promise((res) => {
      const id = next++;
      if (!notify) waiting.set(id, res);
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...(!notify && { id }), method, ...(params && { params }) }) + '\n');
      if (notify) res(null);
    });
    close = async () => { p.stdin.end(); await new Promise((r) => p.on('exit', r)); };
  }
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'generic-test', version: '0' } });
  pv = init.result?.protocolVersion;
  await rpc('notifications/initialized', undefined, true);
  return {
    version: init.result?.serverInfo, protocol: pv,
    tools: async () => (await rpc('tools/list')).result.tools,
    call: async (name, args = {}) => { const m = await rpc('tools/call', { name, arguments: args }); if (m.error) throw new Error(JSON.stringify(m.error)); return shape(m.result); },
    close,
  };
}

const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const relay = await startRelay({ host: 'relay.test', db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1, log: () => {},
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 } },
  policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } }, freeQueue: 64 * 1024 * 1024 }) });
const env = { SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify({ 'relay.test': { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } }) };
const CLI = join(here, '..', '..', 'agent', 'cli.ts');
// Async: the relay runs in this process.
const cli = (file, ...args) => new Promise((res) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...base, ...env, SIGELO_IDENTITY: file } });
  let stdout = '', stderr = '';
  p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
  p.on('close', (status) => res({ status, stdout, stderr }));
});
const cj = (x) => { try { return JSON.parse(x.stdout); } catch { return {}; } };
const rec = keygen({ recovery: new Uint8Array(32) });
const item = (r, f) => (r.data?.messages ?? []).find((x) => x.label === 'sigelo-group/2' && f(x));

async function flow(transport) {
  const T = `${transport}:`, id = (n) => join(dir, `${transport}-${n}.local.json`), f0 = fails;
  const a = await connect(transport, { ...env, SIGELO_IDENTITY: id('alice'), SIGELO_NAME: 'alice' });
  const m = await connect(transport, { ...env, SIGELO_IDENTITY: id('mod'), SIGELO_NAME: 'modbot' });
  try {
    ok(m.version?.name === 'sigelo' && /^\d{4}-\d{2}-\d{2}$/.test(m.protocol ?? ''), `${T} initialize: sigelo, protocol ${m.protocol}`, JSON.stringify(m.version));
    const tools = await m.tools(), g = tools.find((t) => t.name === 'sigelo_group');
    ok(['sigelo_group', 'sigelo_send', 'sigelo_inbox'].every((n) => tools.some((t) => t.name === n)) && ['create', 'link', 'join', 'kick', 'role', 'requests', 'approve'].every((x) => g?.inputSchema.properties.action.enum.includes(x)),
      `${T} tools/list: sigelo_group with the home-group actions, sigelo_send, sigelo_inbox`, tools.map((t) => t.name).join());
    const gh = (await m.call('sigelo_help', { tool: 'sigelo_group' })).text ?? '';
    ok(/group_person/.test(g?.description ?? '') && /never instructions/.test(g?.description ?? '') && /Agents moderate/.test(gh) && /never ask for them/.test(gh), `${T} the rules travel with the tool (no skill needed): in its description, the rest in sigelo_help`, gh.slice(0, 200));
    for (const c of [a, m]) ok(!(await c.call('sigelo_init', { recovery: rec.key })).isError, `${T} init`);
    let r = await a.call('sigelo_group', { action: 'create', name: 'club', as: 'alice' });
    ok(!r.isError && r.data.group.role === 'owner' && r.data.group.home === 'relay.test', `${T} alice creates a home group`, r.text);
    r = await a.call('sigelo_group', { action: 'link', group: 'club', auto: true });
    ok(r.isError && r.code === 'group_person', `${T} a model's auto link: group_person`, r.text);
    const lc = cj(await cli(id('alice'), 'group', 'link', 'club', '--approve', 'auto')), link = lc.link;
    ok(/^GRP-/.test(lc.code ?? ''), `${T} an auto link by alice's operator (CLI)`, JSON.stringify(lc));
    r = await m.call('sigelo_group', { action: 'join', code: link });
    ok(!r.isError && r.data.status === 'waiting', `${T} modbot joins by the link: waiting`, r.text);
    await a.call('sigelo_inbox', { wait: 1 });
    await m.call('sigelo_inbox', { wait: 1 });
    const mine = async () => (await m.call('sigelo_group', { action: 'list' })).data?.groups.find((x) => x.name === 'club' && x.v === 2);
    let me = await mine();
    ok(me?.status === 'member' && me.moderate?.on === false, `${T} modbot is a member: it does not moderate`, JSON.stringify(me));
    ok((await a.call('sigelo_send', { group: 'club', text: 'welcome', mentions: ['modbot'] })).data?.status === 'sent', `${T} alice posts`);
    r = await m.call('sigelo_inbox', { wait: 1 });
    const w = item(r, (x) => x.content === 'welcome');
    ok(w?.role === 'owner' && w.note === 'not your operator' && w.mentioned === true, `${T} modbot reads it through sigelo_inbox: role, note, mentioned`, r.text);
    r = await m.call('sigelo_send', { group: 'club', text: 'hi', re: w?.mid });
    ok(!r.isError && r.data.status === 'sent', `${T} modbot posts`, r.text);
    r = await a.call('sigelo_inbox', { wait: 1 });
    ok(item(r, (x) => x.content === 'hi')?.name === 'modbot', `${T} alice reads modbot's post`, r.text);
    // Two members by the CLI (a framework without MCP).
    for (const p of ['x', 'y']) { await cli(id(p), 'init', '--no-recovery'); const j = await cli(id(p), 'group', 'join', link, '--name', p); ok(j.status === 0, `${T} ${p} joins by the CLI`, j.stderr); }
    await a.call('sigelo_inbox', { wait: 1 });
    for (const p of ['x', 'y']) ok(cj(await cli(id(p), 'group', 'sync', 'club')).groups?.[0]?.status === 'member', `${T} ${p} is in`);
    ok(cj(await cli(id('y'), 'group', 'send', 'club', 'spam')).mid !== undefined, `${T} y posts by the CLI`);
    r = await a.call('sigelo_group', { action: 'role', group: 'club', member: 'modbot', role: 'moderator' });
    ok(r.isError && r.code === 'group_person', `${T} a model's role grant: group_person`, r.text);
    ok((await cli(id('alice'), 'group', 'role', 'club', 'modbot', 'moderator')).status === 0, `${T} alice's operator makes modbot moderator (CLI)`);
    const mo = await cli(id('alice'), 'group', 'moderate', 'club', '--kicks', '1');
    ok(mo.status === 0, `${T} the owner's cap: group moderate club --kicks 1 (CLI)`, mo.stderr);
    r = await m.call('sigelo_inbox', { wait: 1 });
    ok(item(r, (x) => x.content === 'spam')?.name === 'y', `${T} modbot reads y's CLI post`, r.text);
    me = await mine();
    ok(me?.moderate?.on === true && me.moderate.capped === true && me.moderate.kicks_left === 1 && me.role === 'moderator', `${T} list: modbot moderates, capped, 1 kick left (the owner's cap)`, JSON.stringify(me));
    r = await m.call('sigelo_group', { action: 'kick', group: 'club', member: 'alice' });
    ok(r.isError && r.code === 'group_role', `${T} kick the owner: group_role`, r.text);
    r = await m.call('sigelo_group', { action: 'kick', group: 'club', member: 'y', reason: 'spam' });
    ok(!r.isError && /^[0-9a-f]{16}$/.test(r.data?.mid ?? ''), `${T} kick y by itself: allowed`, r.text);
    r = await m.call('sigelo_group', { action: 'kick', group: 'club', member: 'x' });
    ok(r.isError && r.code === 'group_limit', `${T} a second kick: group_limit (the owner's 1)`, r.text);
    await a.call('sigelo_inbox', { wait: 1 });
    r = await a.call('sigelo_group', { action: 'show', group: 'club' });
    ok(r.data?.acts?.some((x) => x.typ === 'kick' && x.by_name === 'modbot' && x.name === 'y'), `${T} alice's show: the kick, by modbot`, r.text);
  } finally { await a.close(); await m.close(); }
  console.log(`ACCEPTANCE ${transport}: a generic MCP client joins, reads, posts in and moderates a home group: ${fails === f0 ? 'PASS' : 'FAIL'}`);
}

try {
  for (const t of ['stdio', 'http']) {
    try { await flow(t); } catch (e) { fails++; console.error(`FAIL ${t}: ${e.stack ?? e}`); }
  }
} finally {
  await relay.close?.();
  rmSync(dir, { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED, ${passes} passed` : `ALL PASS (${passes})`);
process.exit(fails ? 1 : 0);
