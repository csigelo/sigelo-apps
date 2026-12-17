// SPDX-License-Identifier: AGPL-3.0-only
// The market tools (market.mjs: sigelo_market_search, _offer, _request, _orders) over two stdio servers and a loopback
// relay (relay/ here, else SIGELO_RELAY_DIR; SKIP without one or without sigelo-contact): the seller's agent adds an offer
// (a specialist service: the agent named is kept off the catalog), cannot publish before its operator read the notice,
// publishes after; the seller's watcher stands in as an in-process carrier answering asks; the buyer's agent searches
// (each result with its trust: new), sends a contact request, the seller's agent lists and declines it; orders lists
// the kept agreements, open feedback and rental runs; trust gives the inputs and the sentence; usage refusals by name.
//   node test-market.mjs   → ALL PASS (n checks)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const sigeloAt = (sub) => pathToFileURL(createRequire(new URL('../../agent/package.json', import.meta.url)).resolve(sub)).href;
const { keygen } = await import(sigeloAt('sigelo'));
let fails = 0, passes = 0;
const ok = (c, name, extra = '') => { if (c) passes++; else { fails++; console.error(`FAIL ${name} ${String(extra).slice(0, 600)}`); } };
const sidecar = await import('../../agent/sigelo-agent-contact.ts');
const HAS_CONTACT = await sidecar.contactLib().then(() => true, (e) => { if (sidecar.absent(e)) return false; throw e; });
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(here, '..', '..', '..', 'relay');
if (!HAS_CONTACT || !existsSync(join(RELAY_DIR, 'server.mjs'))) { console.log('SKIP market tools: no sigelo-contact or no relay checkout (SIGELO_RELAY_DIR)'); process.exit(0); }

function client(env) {
  const p = spawn(process.execPath, [join(here, 'server.mjs')], { env: { ...process.env, SIGELO_MCP_TOKEN: '', SIGELO_KEY_PROVIDER: 'file', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', next = 1, stderr = '';
  const waiting = new Map();
  p.stderr.on('data', (d) => { stderr += d; });
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); waiting.delete(m.id); } });
  const rpc = (method, params) => new Promise((res) => { const id = next++; waiting.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params && { params }) }) + '\n'); });
  const call = async (name, args = {}) => {
    const m = await rpc('tools/call', { name, arguments: args });
    if (m.error) return { error: m.error, isError: true, text: m.error.message };
    const text = m.result.content[0].text;
    let data; try { data = JSON.parse(text); } catch { data = undefined; }
    return { isError: m.result.isError, text, data, structured: m.result.structuredContent };
  };
  const exited = new Promise((res) => p.on('exit', res));
  return { rpc, call, exited, stderr: () => stderr, close: () => p.stdin.end() };
}

const dir = mkdtempSync(join(tmpdir(), 'sigelo-mcp-market-'));
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const relay = await startRelay({ host: 'relay.test', db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1, log: () => {},
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 } },
  policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } }, freeQueue: 64 * 1024 * 1024 }) });
const env = { SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify({ 'relay.test': { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } }) };
const sFile = join(dir, 'seller.local.json'), bFile = join(dir, 'buyer.local.json');
const s = client({ ...env, SIGELO_IDENTITY: sFile }), b = client({ ...env, SIGELO_IDENTITY: bFile });
let live = null;
try {
  const rec = keygen({ recovery: new Uint8Array(32) });
  for (const x of [s, b]) {
    await x.rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    ok(!(await x.call('sigelo_init', { recovery: rec.key })).isError, 'init');
  }
  const names = (await s.rpc('tools/list')).result.tools.map((t) => t.name);
  ok(['sigelo_market_search', 'sigelo_market_offer', 'sigelo_market_request', 'sigelo_market_orders'].every((n) => names.includes(n)), 'tools/list: the four market tools');
  const bDid = (await b.call('sigelo_whoami')).data.did;

  // The seller's operator sets the shop up (not a tool); the agent adds offers.
  let r = await s.call('sigelo_market_offer', { action: 'add', cat: '81111500', title: 'Code review, per hour', price: '90.00', unit: 'hour' });
  ok(r.isError && r.structured?.code === 'market_setup' && /operator runs sigelo-agent market setup/.test(r.text), 'add before setup: market_setup, the operator\'s', r.text);
  const lib = await import('../../contact/carrier.mjs'), M = await import('../../contact/market.mjs'), sid = await import('../../agent/sigelo-agent.ts'), keys = await import('../../agent/sigelo-agent-keys.ts');
  const carrierOf = (f) => new lib.Carrier({ identity: () => { const x = sid.load(f); return { sign: keys.signer(f, x, process.env).sign, bundle: sid.bundleOf(x) }; }, ...lib.pathsFor(f), ...lib.optionsFromEnv(env) });
  const sc = carrierOf(sFile), sm = M.makeMarket({ carrier: sc, base: sFile.replace(/\.json$/, '') });
  sm.setup({ name: 'Review desk', country: 'DE', currency: 'EUR' });
  r = await s.call('sigelo_market_offer', { action: 'add', cat: '81111500', title: 'Code review, per hour', price: '90.00', unit: 'hour', access: 'specialist' });
  ok(r.isError && r.structured?.code === 'usage' && /name the agent/.test(r.text), 'access specialist without the agent: usage', r.text);
  r = await s.call('sigelo_market_offer', { action: 'add', cat: '81111500', title: 'Code review', price: '90.00', access: 'specialist' });
  ok(r.isError && r.structured?.code === 'usage', 'access on a piece: usage (hour or task only)', r.text);
  r = await s.call('sigelo_market_offer', { action: 'add', cat: '81111500', title: 'Code review, per hour', price: '90.00', unit: 'hour', access: 'specialist', specialist: 'nobody' });
  ok(r.isError && r.structured?.code === 'rental_specialist', 'a specialist that is no agent of the operator\'s: rental_specialist', r.text);
  const entry = (sm.catalog()?.catalog?.entries ?? []).find((e) => e.title === 'Code review, per hour');
  ok(entry?.access === 'specialist' && entry.gross === '9000' && entry.vat_rate === 19, 'the entry itself was added (gross 9000, VAT 19, specialist) before the agent was refused: fix it with remove and add', JSON.stringify(entry));
  ok(!(await s.call('sigelo_market_offer', { action: 'remove', id: entry.id })).isError, 'remove');
  r = await s.call('sigelo_market_offer', { action: 'add', cat: '81111500', title: 'Code review, per hour', price: '90.00', unit: 'hour', text: '**Two eyes** on your pull request.' });
  ok(!r.isError && r.data.entry.unit === 'hour' && r.data.entry.gross === '9000', 'add: an hour service, gross 90.00', r.text);
  const eid = r.data.entry.id;
  r = await s.call('sigelo_market_offer', { action: 'publish' });
  ok(r.isError && r.structured?.code === 'market_notice' && /operator reads the notice first/.test(r.text), 'publish before the operator read the notice: market_notice', r.text);
  sm.ackNotice();
  r = await s.call('sigelo_market_offer', { action: 'publish' });
  ok(!r.isError && r.data.rows.length >= 1 && r.data.refused.length === 0, 'publish after the notice: rows at the relay', r.text);
  r = await s.call('sigelo_market_offer', { action: 'list' });
  ok(r.data?.published === true && r.data.catalog.entries.length === 1, 'list: published, one entry', r.text);

  // The seller's watcher (stand-in): its carrier holds the ask topic and answers.
  live = carrierOf(sFile);
  const lm = M.makeMarket({ carrier: live, base: sFile.replace(/\.json$/, '') });
  const T = await import('../../contact/trust.mjs');
  lm.trustWith(T.makeTrust({ carrier: live, base: sFile.replace(/\.json$/, '') }));
  await live.start();
  lm.attach();
  await new Promise((res) => setTimeout(res, 1500));
  r = await b.call('sigelo_market_search', {});
  ok(r.isError && r.structured?.code === 'usage', 'search without words or a code: usage', r.text);
  r = await b.call('sigelo_market_search', { q: 'review', cat: '81111500' });
  const hit = r.data?.results?.find((x) => x.entry.id === eid);
  ok(!r.isError && hit && hit.trust && hit.trust.known === false && hit.trust.score === 0 && hit.seller.name === 'Review desk', 'search: the seller found, its catalog checked, trust new (nothing known)', r.text.slice(0, 400));
  r = await b.call('sigelo_market_orders', { action: 'trust', did: hit?.did });
  ok(!r.isError && r.data.sentence === 'Age and your contacts\' word are the hard parts; counted orders can be bought.' && r.data.inputs.some((x) => x.part === 'A' && x.points === 0 && x.days === 0) && r.data.inputs.some((x) => x.part === 'C'),
    'orders trust: the inputs (identity and catalog first seen now: 0 days) and the sentence', r.text.slice(0, 400));
  r = await b.call('sigelo_market_request', { action: 'send', listing: hit?.ask, entry: eid });
  ok(!r.isError && r.data?.id, 'request send: sealed to the seller', r.text);
  await new Promise((res) => setTimeout(res, 1500));
  await live.stop(); live = null;
  r = await s.call('sigelo_market_request', { action: 'list' });
  const req = r.data?.requests?.[0];
  ok(!r.isError && r.data.requests.length === 1 && req.did === bDid && req.entry === eid && !('code' in req) && !r.text.includes('sgl1'), 'request list: the buyer\'s request, its one-time code never shown', r.text.slice(0, 300));
  r = await b.call('sigelo_market_request', { action: 'list' });
  ok(r.data?.sent?.length === 1, 'the buyer\'s sent list');
  r = await s.call('sigelo_market_request', { action: 'decline', id: req?.id });
  ok(!r.isError && r.data.state === 'declined', 'decline', r.text);
  r = await s.call('sigelo_market_request', { action: 'block', id: req?.id });
  ok(r.isError, 'block: not a tool action (the operator\'s)', r.text);

  // Orders: as the deals engine keeps them (<identity>.deals.json, settle.mjs; read through market-facts.mjs without an
  // engine); trust of the buyer; feedback refused without a paid invoice.
  const oid = '0123456789abcdef', ah = 'a'.repeat(64);
  writeFileSync(sFile.replace(/\.json$/, '.deals.json'), JSON.stringify({ v: 'sigelo-deals/0', seq: 2, inv_seq: 1, settings: {}, hooks: [], owed: [], overdue: {}, polled: {},
    deals: { [oid]: { id: oid, role: 'seller', peer: bDid, state: 'paid', at: 1.7e9, agreement: ah, paid: { method: 'transfer', ref: 'x', at: 1.7e9 }, lines: [{ entry: eid, qty: 2, unit: 'hour' }],
      ag: { body: { v: 'sigelo-agreement/0', listing: 'k/1', entry: eid, seller: 'x', buyer: bDid, gross: '9000', vat_rate: 19, currency: 'EUR', deliverable: { kind: 'result' }, deadline: 2e9, settle: { kind: 'prepay' }, iat: 1.7e9 }, sigs: { seller: 's', buyer: 'b' }, bundles: {} } } },
    invoices: { ['b'.repeat(32)]: { key: 'b'.repeat(32), role: 'seller', peer: bDid, order: oid, status: 'paid', paid: { method: 'transfer', ref: 'x', at: 1.7e9 }, invoice: { id: 'INV-000001', order: oid, agreement: ah, iat: 1.7e9, lines: [{ entry: eid, title: 'Review', qty: 2 }] } } } }));
  r = await s.call('sigelo_market_orders', { action: 'list' });
  ok(!r.isError && r.data.agreements.length === 1 && r.data.agreements[0].status === 'paid' && r.data.invoices.length === 1 && Array.isArray(r.data.rental), 'orders list: agreements, invoices, rental runs', r.text.slice(0, 300));
  r = await b.call('sigelo_market_orders', { action: 'feedback', invoice: 'c'.repeat(64), text: 'great' });
  ok(r.isError && r.structured?.code === 'feedback_invoice', 'feedback on an invoice not paid by you: feedback_invoice', r.text);
  r = await s.call('sigelo_market_orders', { action: 'sessions' });
  ok(!r.isError && Array.isArray(r.data.sessions) && r.data.sessions.length === 0, 'orders sessions: none here (the one kept is a service)', r.text.slice(0, 300));
  for (const verb of ['refund', 'refunded', 'set', 'paid', 'sign', 'claim', 'decline']) {
    r = await s.call('sigelo_market_orders', { action: 'deal', verb, order: oid, method: 'transfer', ref: 'x' });
    ok(r.isError && r.structured?.code === 'market_agent', `agent cannot refund: deal ${verb} refused (the operator's)`, r.text);
  }
  r = await s.call('sigelo_market_orders', { action: 'nope' });
  ok(r.isError && r.structured?.code === 'usage', 'an unknown action: usage', r.text);
} finally {
  if (live) await live.stop().catch(() => {});
  for (const x of [s, b]) { x.close(); await x.exited; }
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED, ${passes} passed` : `ALL PASS (${passes} checks)`);
process.exitCode = fails ? 1 : 0;
