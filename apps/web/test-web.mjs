// SPDX-License-Identifier: AGPL-3.0-only
// The self-contained app in Node: the page's files as copy.mjs vendors them,
// loaded through index.html's import map (a resolve hook does in Node what the map does in a page),
// so what runs here is what ships. Parts:
//   1. the page: index.html parses, one inline script (the import map, admitted by its hash in the
//      CSP), the static import graph resolves to files with no node: import left unmapped;
//   2. platform-web.mjs over a minimal in-memory IndexedDB: files, write-behind and flush, a failed
//      commit, a reload, navigator.locks owner, the PoW worker, the sealed identity, the transports;
//   3. router.mjs against the in-process relay (relay/server.mjs) over MQTT.js's browser build and
//      Node's WebSocket: the UI-API.md routes, a pairing each way with a Node peer, send and read, a standby (M2),
//      links, devices, agents, pushed changes, a restart from IndexedDB, one owner, and the flush
//      rule: nothing published and nothing acknowledged while a write is not committed.
//   node apps/web/copy.mjs && node apps/web/test-web.mjs   → ALL PASS (n)
// The relay is its own AGPL package: SIGELO_RELAY_DIR, else ../../relay; without it, SKIP part 3.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..');
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
// Every system Back the tests make goes through backOf: what the page told the shell before it (ui.js sigeloBackRoot, the
// predictive Back's word) must be what sigeloBack then did: 'exit' exactly where it said root (MainActivity.syncBack).
const backPairs = [];
const backOf = (sb) => { const root = sb.sigeloBackRoot?.() === true, r = sb.sigeloBack?.(); backPairs.push(`${root}:${r}`); return r; };
const report = (skip = '') => {
  if (backPairs.length) ok(backPairs.every((x) => x === 'true:exit' || (x.startsWith('false:') && x !== 'false:exit')), `back: sigeloBackRoot true exactly where sigeloBack leaves the app (${[...new Set(backPairs)]}, ${backPairs.length} Backs)`);
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
  console.log(`ALL PASS (${count})${skip}`);
  process.exit(0);
};
setTimeout(() => { console.log(`FAIL the run did not finish in 720 s (${count} checks so far)`); for (const f of fails) console.log('FAIL ' + f); process.exit(1); }, 720000).unref();
const checkOf = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? e.code ?? e.message; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(100); } return false; };

// ================================================================ 1. the page
try { execFileSync(process.execPath, [join(HERE, 'copy.mjs')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { process.stdout.write(`${e.stdout ?? ''}${e.stderr ?? ''}`); throw e; } // copy.mjs's FAIL lines shown
const C = await import(pathToFileURL(join(HERE, 'copy.mjs')).href);
const VAT = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'vat.mjs')).href);
const html = readFileSync(join(HERE, 'index.html'), 'utf8'), map = C.importMap(html);
{
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  const inline = scripts.filter((s) => s[2].trim() !== '');
  ok(inline.length === 1 && /type="importmap"/.test(inline[0][1]), `index.html: one inline script, the import map (${inline.length})`);
  ok(scripts.filter((s) => s[2].trim() === '').every((s) => /src="\.\/[^"]+"/.test(s[1])), 'index.html: every other script from this origin, by a relative path');
  const { policy, want } = C.csp(html);
  // 'wasm-unsafe-eval' (0.1.17): compiling the WebAssembly the app ships (pow-worker.mjs's hash-wasm), no eval; any other unsafe-… refused.
  ok(policy?.startsWith("default-src 'self'; script-src 'self' 'wasm-unsafe-eval' " + want + ';') && (policy.match(/'[a-z-]*unsafe-[a-z-]*'/g) ?? []).join() === "'wasm-unsafe-eval'" && /object-src 'none'/.test(policy) && /base-uri 'none'/.test(policy),
    `index.html: CSP default-src 'self', script-src 'self', 'wasm-unsafe-eval' and the import map's hash only (${policy})`);
  const { files, missing } = C.walk(map);
  ok(missing.length === 0, `the import graph resolves in the page (${missing.join('; ')})`);
  const vendored = [...files].filter(([rel]) => rel.startsWith('vendor/'));
  ok(vendored.every(([rel, src]) => src && readFileSync(join(HERE, ...rel.split('/'))).equals(readFileSync(src))), 'vendor/: every file as its source, byte for byte');
  ok(!files.has('vendor/contact/platform-node.mjs') && files.has('platform-stub.mjs'), 'platform-node.mjs is never loaded in the page: the import map gives the stub');
  // remote-client.mjs imports node:module and node:url only in Node (its own dependencies), never in the page: C.NODE_ONLY.
  const nodeImports = vendored.filter(([rel]) => /\.m?js$/.test(rel)).flatMap(([rel, src]) => C.importsOf(readFileSync(src, 'utf8')).filter((s) => s.startsWith('node:') && !C.NODE_ONLY[rel]?.includes(s)).map((s) => `${rel}: ${s}`));
  ok(nodeImports.every((x) => x.endsWith('node:zlib') && /qr(-decode)?\.mjs/.test(x)), `no node: import in the page but the QR codec's node:zlib, mapped to the shim (${nodeImports})`);
  const own = ['app.mjs', 'boot.mjs', 'profiles.mjs', 'router.mjs', 'platform-web.mjs', 'platform-stub.mjs', 'pow-worker.mjs', 'platform-android.mjs', 'ws-over-stream.mjs', 'shell.mjs', 'seed.mjs', 'create.mjs', 'backup.mjs'].map((f) => readFileSync(join(HERE, f), 'utf8'));
  ok(own.every((t) => !/from 'node:|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(t)), 'the app\'s modules: no node: import, no HTML strings, no eval');
  const manifest = JSON.parse(readFileSync(join(HERE, 'vendor.json'), 'utf8'));
  ok(Object.keys(manifest.files).length === vendored.length && Object.entries(manifest.files).every(([rel, f]) => f.sha256 === createHash('sha256').update(readFileSync(join(HERE, ...rel.split('/')))).digest('hex')),
    'vendor.json: exactly the files vendored, each with its SHA-256');
}

// In Node, index.html's import map by a resolve hook: a module under apps/web/ resolves as in the page.
const WEB = pathToFileURL(HERE + '/').href;
registerHooks({
  resolve(spec, ctx, next) {
    // The page's modules only: this test and copy.mjs are Node's.
    if (!ctx.parentURL?.startsWith(WEB) || /\/(test-[a-z]+|copy)\.mjs$/.test(ctx.parentURL)) return next(spec, ctx);
    const page = C.resolve(spec.startsWith(WEB) ? C.PAGE + spec.slice(WEB.length) : spec, C.PAGE + ctx.parentURL.slice(WEB.length), map);
    return { url: WEB + page.slice(C.PAGE.length), format: 'module', shortCircuit: true };
  },
});
const W = await import(pathToFileURL(join(HERE, 'platform-web.mjs')).href);
const { search } = await import(pathToFileURL(join(HERE, 'pow-worker.mjs')).href);
const mqttEsm = (await import(pathToFileURL(join(HERE, 'vendor', 'mqtt.esm.js')).href)).default;

// The in-memory IndexedDB and the Worker as a Node thread: test-fakes.mjs (test-shell.mjs uses them too).
const { FakeBig, FakeIDB, FakeWorker } = await import(pathToFileURL(join(HERE, 'test-fakes.mjs')).href);
const nodePow = (await import(pathToFileURL(join(REPO, 'apps', 'contact', 'platform-node.mjs')).href)).pow;

// ================================================================ 2. platform-web.mjs
{
  const idb = new FakeIDB(), p = await W.webPlatform({ name: 't1', indexedDB: idb, mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()) });
  const { files } = p, enc = (s) => new TextEncoder().encode(s), dec = (b) => new TextDecoder().decode(b);
  ok(files.read('a/x.json') === null && p.transports.join() === 'wss' && Object.isFrozen(p), 'web: an absent file is null; transports wss only; frozen');
  files.write('a/x.json', enc('{"a":1}'));
  ok(dec(files.read('a/x.json')) === '{"a":1}' && idb.dbs.get('t1').stores.get('files').size === 0, 'web: a write is read back at once, and is not in IndexedDB yet (behind)');
  await p.flush();
  ok(dec(idb.dbs.get('t1').stores.get('files').get('a/x.json')) === '{"a":1}', 'web: flush() resolves once the write is committed');
  ok(await checkOf(() => files.write('a/x.json', enc('{}'), { how: 'new' })) === 'EEXIST', 'web: write new never over a file');
  const at = ['a/in/f', 'a/in/f-2'];
  ok(files.add(at, enc('1')) === at[0] && files.add(at, enc('2')) === at[1] && files.add(at, enc('3')) === null, 'web: add takes the first name not taken, then none');
  ok(files.list('a').sort().join() === 'in,x.json' && files.list('a/in').sort().join() === 'f,f-2', `web: list gives a folder's names (${files.list('a')})`);
  const got = files.read('a/x.json'); got[0] = 0;
  ok(dec(files.read('a/x.json')) === '{"a":1}', 'web: read gives a copy');
  files.remove('a/in'); await p.flush();
  ok(files.list('a').join() === 'x.json' && ![...idb.dbs.get('t1').stores.get('files').keys()].some((k) => k.startsWith('a/in')), 'web: remove takes a folder and what it holds, in IndexedDB too');
  // Write-behind on its own: committed without a flush, soon.
  files.write('b', enc('later'));
  ok(await until(() => idb.dbs.get('t1').stores.get('files').has('b'), 2000), 'web: a write goes behind without a flush');
  // A reload: a new platform on the same database reads what was committed.
  const p2 = await W.webPlatform({ name: 't1', indexedDB: idb, mqtt: mqttEsm });
  ok(dec(p2.files.read('a/x.json')) === '{"a":1}' && dec(p2.files.read('b')) === 'later' && p2.files.read('a/in/f') === null, 'web: a reload reads the files as committed');
  // A commit that fails: flush rejects, and keeps rejecting (nothing may leave after a lost write).
  idb.failNext = 1;
  files.write('c', enc('lost'));
  ok(await checkOf(() => p.flush()) !== 'accepted', 'web: flush rejects when the commit fails');
  files.write('d', enc('after'));
  ok(await checkOf(() => p.flush()) !== 'accepted', 'web: and every flush after it');
  // The owner: navigator.locks, one per identity, until released.
  const o = await p.owner('did:sigelo:zTest');
  ok(await checkOf(() => p2.owner('did:sigelo:zTest')) === 'busy', 'web: owner: a second holder of the same identity is refused, busy');
  o.release(); await sleep(20);
  const o2 = await p2.owner('did:sigelo:zTest').catch(() => null);
  ok(o2 !== null, 'web: owner: free again once released');
  o2?.release();
  {
    // A page just left (a reload, the Android activity made again) lets go a moment later: the new one waits for it, a bounded
    // while; one that keeps it (a real second window) still makes the new one busy.
    const own = (ms) => W.lockOwner(globalThis.navigator.locks, { waitMs: ms, stepMs: 20 });
    const held = await own(0)('did:sigelo:zWait'), t0 = Date.now();
    setTimeout(() => held.release(), 150);
    const late = await own(2000)('did:sigelo:zWait').catch((e) => e);
    ok(typeof late?.release === 'function' && Date.now() - t0 >= 140, `web: owner: a lock let go within the wait is taken, not refused busy (${Date.now() - t0} ms)`);
    const t1 = Date.now(), still = await own(200)('did:sigelo:zWait').catch((e) => e);
    ok(still?.check === 'busy' && Date.now() - t1 >= 190 && /is open in another window or tab of this app/.test(still.message), `web: owner: held past the wait → busy, as before (${Date.now() - t1} ms)`);
    late?.release?.();
    ok(W.OWNER_WAIT_MS === 3000, 'web: owner: the page waits up to 3 s for the lock by default');
  }
  // Proof of work in the worker (Argon2id, relay/pow.mjs; a test cost of 8 KiB, 1 pass, and once the
  // real one): the counter platform-node.mjs finds, progress, deadline, abort.
  const prefix = { prefix: 'sigelo-relay-pow/1\nrelay.testdid:sigelo:zX0123', salt: new Uint8Array(16).fill(7), m: 8, t: 1, p: 1 }, real = { ...prefix, m: 65536, t: 3 };
  ok(await p.pow(prefix, 6) === await nodePow(prefix, 6) && await search(prefix, 4) === await nodePow(prefix, 4), 'web: pow in the worker finds the counter Node finds');
  ok(await p.pow(real, 1) === await nodePow(real, 1), 'web: and at the real cost (64 MiB, 3 passes)');
  let tried = 0;
  const far = await p.pow(prefix, 40, { deadline: Date.now() + 4000, onProgress: (n) => { tried = n; } });
  ok(far === null && tried >= 100, `web: pow past its deadline: null, with progress after each evaluation on the way (${tried})`);
  const ac = new AbortController(), aborted = p.pow(prefix, 40, { signal: ac.signal });
  ac.abort();
  ok(await aborted === null, 'web: pow aborted: null');
  // The identity, sealed: a non-extractable AES-GCM key in IndexedDB's key store.
  const idf = enc(JSON.stringify({ v: 'sigelo/0', secret: 'ab'.repeat(32) }));
  ok(await W.loadIdentity(p2) === null, 'web: no identity yet: null');
  await W.saveIdentity(p2, idf);
  const sealed = p2.files.read('identity.sealed'), key = idb.dbs.get('t1').stores.get('keys').get('identity');
  ok(sealed && !dec(sealed).includes('abab') && key?.extractable === false && key.algorithm.name === 'AES-GCM', 'web: the identity is sealed (AES-GCM), its key not extractable');
  ok(dec(await W.loadIdentity(p2)) === dec(idf), 'web: and opens again');
  const p3 = await W.webPlatform({ name: 't1', indexedDB: idb, mqtt: mqttEsm });
  ok(dec(await W.loadIdentity(p3)) === dec(idf), 'web: after a reload too');
  const bad = p3.files.read('identity.sealed'); bad[20] ^= 1; p3.files.write('identity.sealed', bad);
  ok(await checkOf(() => W.loadIdentity(p3)) === 'identity', 'web: a sealed identity changed: refused, identity');
  // The network: wss only (ws:// to a loopback address for tests), and the carrier's transport.
  ok(await checkOf(() => p.mqtt('mqtts://relay.example:8883', {})) === 'connect' && await checkOf(() => p.mqtt('ws://relay.example/mqtt', {})) === 'connect', 'web: mqtt: mqtts:// and ws:// to a host refused, connect');
  const { Carrier } = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'carrier.mjs')).href);
  const ident = () => ({}), mk = (o) => new Carrier({ identity: ident, store: 's.json', state: 't.json', platform: p, ...o });
  ok(mk({}).transport === 'wss' && await checkOf(() => mk({ transport: 'mqtts' })) === 'transport: this platform carries wss', 'web: the carrier on this platform: auto is wss, mqtts refused');
  ok((await checkOf(() => new Carrier({ identity: ident, store: 's', state: 't' }))).startsWith('platform:'), 'web: in the page a carrier without a platform is refused (no Node default)');
}

// ================================================================ 2b. the relay setting (router.mjs, apps/contact/page.mjs), no relay needed
{
  const { makeRouter: mk, presetRelay } = await import(pathToFileURL(join(HERE, 'router.mjs')).href);
  const { keygen: kg } = await import('sigelo');
  const k = kg({ seed: new Uint8Array(32).fill(3), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: new Uint8Array(16).fill(3) });
  const store = { v: 'sigelo/0', secret: Buffer.from(k.secret).toString('hex'), genesis: k.genesis, rotations: [], attestations: [], issuers: [] };
  const idb = new FakeIDB(), plat = () => W.webPlatform({ name: 'set', indexedDB: idb, mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()) });
  const p1 = await plat(), r1 = mk({ platform: p1, identity: () => store, options: { registry: false } });
  const s0 = (await r1.call('GET', '/api/settings')).body;
  ok(s0.relay === 'relay.sigelo.ai' && s0.fixed === null && r1.carrier.relay === 'relay.sigelo.ai', `settings: none kept → relay.sigelo.ai, nothing fixed (${JSON.stringify(s0)})`);
  const bad = await r1.call('POST', '/api/settings', { relay: 'not a host' }), set = await r1.call('POST', '/api/settings', { relay: 'corp.example.com' });
  ok(bad.status === 400 && bad.body.error.check === 'body' && set.status === 200 && set.body.relay === 'corp.example.com' && set.body.in_use === 'relay.sigelo.ai', `settings: a bad host 400; corp.example.com kept, in use at the next start (${JSON.stringify(set.body)})`);
  // The next invite names the setting at once (the carrier's invite, watched: no relay needed).
  let asked = null;
  r1.carrier.invite = async (o) => { asked = o; return { code: 'sgl1x', did: k.did, relay: o.relay ?? r1.carrier.relay, exp: 1 }; };
  const inv = await r1.call('POST', '/api/invite', { name: 'x' });
  ok(inv.status === 200 && asked?.relay === 'corp.example.com' && inv.body.relay === 'corp.example.com', `settings: the next invite names corp.example.com at once (${JSON.stringify(asked)})`);
  await p1.flush();
  const p2 = await plat(), r2 = mk({ platform: p2, identity: () => store, options: { registry: false } });
  const s2 = (await r2.call('GET', '/api/settings')).body;
  ok(s2.relay === 'corp.example.com' && r2.carrier.relay === 'corp.example.com', `settings: kept across a reload (platform.files, IndexedDB): the carrier's own relay now (${JSON.stringify(s2)})`);
  const r3 = mk({ platform: p2, identity: () => store, options: { registry: false, relay: 'relay.test' } });
  const s3 = (await r3.call('GET', '/api/settings')).body;
  ok(s3.fixed === 'relay.test' && s3.relay === 'corp.example.com' && r3.carrier.relay === 'relay.test', `settings: options.relay (or env.relay) is fixed and wins (${JSON.stringify(s3)})`);
  // The Wallet settings (UI-API.md "Wallet"): per profile, checked, kept; this page holds no wallet (where: none, 409 wallet_none).
  const w0 = await r2.call('GET', '/api/wallet'), wBad = await r2.call('POST', '/api/settings', { currency: 'XYZ' }), wNot = await r2.call('POST', '/api/settings', { wallet: 'yes' });
  const wOn = await r2.call('POST', '/api/settings', { wallet: true, prices: true, currency: 'CHF' }), wSt = (await r2.call('GET', '/api/state')).body.me.wallet;
  const wRecv = await r2.call('POST', '/api/wallet/receive', {}), wPrice = await r2.call('GET', '/api/price'), w1 = await r2.call('GET', '/api/wallet');
  ok(JSON.stringify(w0.body) === JSON.stringify({ on: false, where: 'none' }) && wBad.status === 400 && wNot.status === 400 && wOn.body.wallet === true && wOn.body.prices === true && wOn.body.currency === 'CHF'
    && JSON.stringify(wSt) === JSON.stringify({ on: true, prices: true, currency: 'CHF' }) && wRecv.status === 409 && wRecv.body.error.check === 'wallet_none' && /no wallet yet/.test(wRecv.body.error.message)
    && wPrice.body.on === false && w1.body.on === true && w1.body.where === 'none',
    `settings: wallet, prices, currency kept per profile (state me.wallet); a bad currency or a non-boolean 400; this page has no wallet: where none, its routes 409 wallet_none, no price fetched (${JSON.stringify([w0.body, wSt, wRecv.body, wPrice.body])})`);
  const rel = await r2.call('GET', '/api/relays');
  ok(rel.status === 200 && Array.isArray(rel.body.relays) && rel.body.relays.length === 0, 'GET /api/relays: no registry and no cache → []');
  // The first-start form: presetRelay before any router.
  const idb2 = new FakeIDB(), p4 = await W.webPlatform({ name: 'pre', indexedDB: idb2, mqtt: mqttEsm });
  presetRelay(p4.files, ' Self.Example.org ');
  const r4 = mk({ platform: p4, identity: () => store, options: { registry: false } });
  ok(r4.carrier.relay === 'self.example.org' && (await r4.call('GET', '/api/settings')).body.relay === 'self.example.org', 'presetRelay: the first-start form\'s relay is the setting and the carrier\'s relay');
  presetRelay(p4.files, 'relay.sigelo.ai');
  ok(await checkOf(() => presetRelay(p4.files, 'not a host')) === 'code_relay' && (await mk({ platform: p4, identity: () => store, options: { registry: false } }).call('GET', '/api/settings')).body.relay === 'relay.sigelo.ai',
    'presetRelay: the default keeps none; not a host refused');
  const setupSrc = readFileSync(join(HERE, 'setup.mjs'), 'utf8');
  ok(/presetRelay\(platform\.files, relay\.value\)/.test(setupSrc) && /value: DEFAULT_RELAY/.test(setupSrc) && setupSrc.includes("label: 'Import a device file'"), 'setup.mjs: the import (Advanced on the welcome) shows the relay, relay.sigelo.ai pre-filled');
}


// ================================================================ 2c. restore from seed (seed.mjs, apps/contact/restore.mjs), no relay needed
{
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href);
  const { makeRouter: mk } = await import(pathToFileURL(join(HERE, 'router.mjs')).href);
  const { did: didOf } = await import('sigelo');
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  // A fixed test mnemonic (a canonical root, < l), and what `sigelo-agent keeper --from-words` makes of it.
  const S0 = new Uint8Array(32).fill(9); S0[31] = 0x0e;
  const words = mnemonicFromRoot(S0), H = mkdtempSync(join(tmpdir(), 'sigelo-seed-')), op = join(H, 'me.local.json');
  const cli = spawnSync(process.execPath, [join(REPO, 'apps', 'agent', 'cli.ts'), 'keeper', '--from-words', '--identity', op], { env: { PATH: process.env.PATH, HOME: H, SIGELO_KEY_PROVIDER: 'file' }, input: words, encoding: 'utf8' });
  const cMe = JSON.parse(readFileSync(op, 'utf8')), cK = JSON.parse(readFileSync(join(H, 'me.local.keeper.json'), 'utf8'));
  rmSync(H, { recursive: true, force: true });
  const idb = new FakeIDB(), p = await W.webPlatform({ name: 'seed', indexedDB: idb, mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()) });
  const r = await SD.restoreInto(p, { words: `  ${words.toUpperCase().replace(/ /g, '\n')}  `, name: 'phone', relay: 'relay.sigelo.ai', now: 1761400000 });
  const me = JSON.parse(new TextDecoder().decode(await W.loadIdentity(p))), kp = JSON.parse(new TextDecoder().decode(await W.loadSealed(p, 'keeper')));
  ok(cli.status === 0 && r.did === didOf(cMe.genesis) && didOf(me.genesis) === didOf(cMe.genesis) && JSON.stringify(me) === JSON.stringify(cMe),
    `restore: the page derives the operator identity keeper --from-words writes for the same 25 words: the same DID, the same file (${r.did})`);
  ok(kp.root_hex === cK.root_hex && kp.recovery === cK.recovery && kp.keeper === cK.keeper && JSON.stringify(kp.me) === JSON.stringify(cK.me) && kp.v === cK.v,
    'restore: the same keeper root K_1 (hex), recovery commitment and me as keeper --from-words');
  ok(kp.created === '2025-10-25' && kp.net === 'mainnet' && kp.restore_height === 0 && kp.workers[0].rank === 'full' && kp.workers[0].placed === 'device',
    'restore: the keeper\'s metadata: created (UTC day), net, restore_height (0: no height or date given), this device worker 0 FULL');
  const stored = [...idb.dbs.get('seed').stores.get('files').values()].map((v) => Buffer.from(v).toString('latin1')).join('\n');
  ok(p.files.read('identity.sealed') !== null && p.files.read('keeper.sealed') !== null && !stored.includes(cK.root_hex) && !stored.includes(cMe.secret) && !stored.includes(words.split(' ').slice(0, 3).join(' ')) && idb.dbs.get('seed').stores.get('keys').has('identity'),
    'restore: in a browser both sealed under the WebCrypto key (non-extractable, IndexedDB); no word, key or K in the clear');
  const seat = SD.seatOf(p, () => me), router = mk({ platform: p, identity: () => me, mode: { kind: 'full', standby: false }, seat, options: { registry: false } });
  const m = (await router.call('GET', '/api/me')).body, st = (await router.call('GET', '/api/state')).body;
  ok(m.restored?.on === '2025-10-25' && m.restored.keeper === 1 && m.restored.seat === 'here' && st.me.seat?.here === true && st.me.seat.holder === 'phone' && router.mode().standby === false,
    `router: GET /api/me says restored (day, keeper 1, seat here); GET /api/state me.seat: this phone holds it (${JSON.stringify(m.restored)})`);
  ok((await router.call('POST', '/api/seat/take', { confirm: true })).body.error?.check === 'seat_here', 'router: POST /api/seat/take with the seat here → 409 seat_here');
  // Settings → Relay → Another relay (0.1.16: the relay added was not displayed): every relay taken by name stays in `added`.
  await router.call('POST', '/api/settings', { relay: 'own.example.net' }); await router.call('POST', '/api/settings', { relay: 'two.example.net:8883' });
  const back0 = (await router.call('POST', '/api/settings', { relay: '' })).body, back1 = (await router.call('GET', '/api/settings')).body;
  ok(back0.relay === 'relay.sigelo.ai' && JSON.stringify(back1.added) === JSON.stringify(['two.example.net:8883', 'own.example.net']),
    `router: the relays taken by name stay listed (added, newest first) once the default is back in use (${JSON.stringify(back1.added)})`);
  // The "Not connected" card's why: the last login's failure and the day's cap, kept in the page's data across a restart, gone once connected.
  const NOW = Math.floor(Date.now() / 1000);
  router.carrier.onEvent({ type: 'error', relay: 'relay.sigelo.ai', check: 'pow', detail: W.NO_POW });
  router.carrier.onEvent({ type: 'error', relay: 'relay.sigelo.ai', check: 'pow', detail: 'setup paused', next: NOW + 3600 });
  router.carrier.onEvent({ type: 'error', relay: 'relay.sigelo.ai', check: 'pow', detail: W.NO_POW });
  const again = (await mk({ platform: p, identity: () => me, mode: { kind: 'full', standby: false }, seat, options: { registry: false } }).call('GET', '/api/state')).body.me;
  router.carrier.onEvent({ type: 'connected', relay: 'relay.sigelo.ai' });
  const online = (await mk({ platform: p, identity: () => me, mode: { kind: 'full', standby: false }, seat, options: { registry: false } }).call('GET', '/api/state')).body.me;
  ok(again.error === W.NO_POW && again.pow_capped?.next === NOW + 3600 && online.error === null && online.pow_capped === null,
    `router: me.error and me.pow_capped come back after a restart ("${again.error}"), gone once a login succeeded`);
  // Agents (the app's main list): the sealed keeper's roster; this device is worker 0, FULL, the one agent here.
  const rk = mk({ platform: p, identity: () => me, mode: { kind: 'full', standby: false }, seat, keeper: SD.keeperOf(p), options: { registry: false } });
  const wk = (await rk.call('GET', '/api/agents/workers')).body, none = (await router.call('GET', '/api/agents/workers')).body;
  ok(wk.keeper === true && wk.seat === 'here' && wk.workers.length === 1 && wk.workers[0].worker === 0 && wk.workers[0].name === 'phone' && wk.workers[0].rank === 'full' && wk.workers[0].placed === 'device'
    && wk.workers[0].status === 'enrolled' && wk.workers[0].local === 'phone' && none.keeper === false && none.workers.length === 0,
    `router: GET /api/agents/workers from the sealed keeper: this device, worker 0, FULL; without the keeper hook: none (${JSON.stringify(wk).slice(0, 200)})`);
  const bads = [await rk.call('POST', '/api/agents/enrol-code', { name: 'Bad Name' }), await rk.call('POST', '/api/agents/enrol-code', { name: 'phone' }), await rk.call('POST', '/api/agents/revoke', { worker: 0 }),
    await router.call('POST', '/api/agents/enrol-code', { name: 'vps' })];
  ok(JSON.stringify(bads.map((x) => [x.status, x.body.error?.check])) === JSON.stringify([[400, 'body'], [409, 'name_taken'], [409, 'device'], [400, 'keeper']]),
    `router: enrol-code a bad name 400, a name the roster has 409 name_taken; revoke this device 409 device (Devices); no keeper 400 keeper (${JSON.stringify(bads.map((x) => x.body.error?.check))})`);
  // The keeper from a phone with its own identity: without a paired computer, elsewhere;
  // with one (hooks.computer), its keeper's view, and a limit as a policy-change signed HERE, the computer only carrying it.
  {
    const { verifySig: vsig } = await import('sigelo');
    const KDID = didOf(me.genesis).replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')), pcCalls = [];
    const pc = { name: () => 'desk', call: async (method, path, body) => {
      pcCalls.push({ method, path, body });
      if (path === '/api/keeper') return { status: 200, body: { state: 'here', keepers: [{ id: 'keeper', did: KDID, net: 'stagenet' }], agents: [{ keeper: 'keeper', name: 'scout', address: null }], requests: [] } };
      if (path === '/api/keeper/policy') return { status: 200, body: { saved: true, signed: true, relayed: true, keeper: 'keeper', agent: body.change.body.agent, policy: body.change.body.set } };
      return { status: 409, body: { error: { check: 'keeper_owner', message: 'owner: no' } } };
    } };
    const rpc = mk({ platform: p, identity: () => me, mode: { kind: 'full', standby: false }, seat, computer: pc, options: { registry: false } });
    const el = (await router.call('GET', '/api/keeper')).body, elw = await router.call('POST', '/api/keeper/agent', { keeper: 'keeper', agent: 'scout', paused: true });
    ok(el.state === 'elsewhere' && el.via === null && elw.status === 409 && elw.body.error.check === 'keeper_elsewhere', `phone keeper: no paired computer → elsewhere, writes 409 keeper_elsewhere (${JSON.stringify(el)})`);
    const vk = (await rpc.call('GET', '/api/keeper')).body;
    const pz = await rpc.call('POST', '/api/keeper/agent', { keeper: 'keeper', agent: 'scout', paused: true, per_tx_max: '50000000000' });
    const sent = pcCalls.find((c) => c.path === '/api/keeper/policy')?.body;
    ok(vk.state === 'here' && vk.via?.computer === 'desk' && pz.status === 200 && pz.body.relayed === true && sent?.keeper === 'keeper' && sent.change.body.typ === 'policy-change'
      && sent.change.body.keeper === KDID && sent.change.body.net === 'stagenet' && JSON.stringify(sent.change.body.set) === '{"per_tx_max":"50000000000","paused":true}'
      && sent.change.body.exp - sent.change.body.iat === 300 && vsig(me.genesis.key, sent.change.body, sent.change.sig) && didOf(sent.change.bundle.genesis) === didOf(me.genesis),
      `phone keeper: through the paired computer: its keeper's view (via desk); Pause → a policy-change signed by this phone's identity, carried by the computer (${JSON.stringify(sent?.change?.body ?? pz)})`);
    const ref = await rpc.call('POST', '/api/keeper/approve', { keeper: 'keeper', nonce: 'ab'.repeat(16) });
    ok(ref.status === 409 && ref.body.error.check === 'keeper_owner' && pcCalls.at(-1).path === '/api/keeper/approve', 'phone keeper: the other keeper calls go to the computer, its refusal named');
  }
  // Standby: the seat on another device. Started, it never logs in; writes refused seat_elsewhere; reads answer.
  const p2 = await W.webPlatform({ name: 'seed2', indexedDB: new FakeIDB(), mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()) });
  await SD.restoreInto(p2, { words, name: 'tab', relay: 'relay.sigelo.ai', restore: { restore_height: 3100000 }, seat: 'elsewhere', now: 1761400000 });
  // The words password guards the seat: the router asks words.guard (words.mjs) before the take.
  const WD = await import(pathToFileURL(join(HERE, 'words.mjs')).href), WL = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'words-lock.mjs')).href);
  const slept = [], fastGate = WL.wrongGate({ sleep: async (ms) => { slept.push(ms); } });
  // SEEN2: when the seat was heard of (multi-device M3: a seat object that knows it; the restored spare's own does not).
  const SEEN2 = { at: null }, seat2 = SD.seatOf(p2, () => me2), seatSeen = { ...seat2, info: () => { const i = seat2.info(); return i && SEEN2.at !== null ? { ...i, seen: SEEN2.at } : i; } };
  const me2 = JSON.parse(new TextDecoder().decode(await W.loadIdentity(p2))), r2 = mk({ platform: p2, identity: () => me2, mode: { kind: 'full', standby: true }, seat: seatSeen, options: { registry: false },
    words: { guard: (pw) => WD.guard(p2, pw, fastGate) } });
  let started = 0;
  r2.carrier.start = async () => { started++; };
  r2.carrier.checkClock = async () => {};
  await r2.start();
  const st2 = await r2.call('GET', '/api/state'), w2 = await r2.call('POST', '/api/send', { to: 'did:sigelo:zX', text: 'x' }), inv = await r2.call('POST', '/api/invite', {});
  ok(started === 0 && st2.status === 200 && st2.body.me.seat?.here === false && w2.status === 409 && w2.body.error.check === 'seat_elsewhere' && inv.body.error?.check === 'seat_elsewhere',
    `standby: started without logging in; GET /api/state shows the seat elsewhere (the banner); send and invite refused seat_elsewhere (${w2.status})`);
  // Set a password (Backup and recovery, none kept; words.mjs set): the 25 words typed again, refused when they make another
  // identity or are not words, then kept under the password (shown again with the lock and it).
  {
    const S1 = new Uint8Array(32).fill(7); S1[31] = 0x0f;
    const wa = WD.wordsApi(p2, { gate: fastGate, iterations: 1000, original: () => didOf(me2.genesis) });
    const otherWords = await checkOf(() => wa.set(mnemonicFromRoot(S1), 'correct horse', 'correct horse')), notWords = await checkOf(() => wa.set('apple pie', 'correct horse', 'correct horse'));
    const shortPw = await checkOf(() => wa.set(words, 'short', 'short')), before = WD.kept(p2);
    await wa.set(words, 'correct horse', 'correct horse');
    const shown = (await wa.reveal('correct horse')).words.join(' '), again = await checkOf(() => wa.set(words, 'correct horse', 'correct horse'));
    ok(otherWords === 'words_other' && notWords === 'words_check' && shortPw === 'words_password_rule' && before === false && WD.kept(p2) && shown === words && again === 'words_kept',
      `words: Set a password: another identity's words refused (words_other), not words (words_check), a short password; this identity's kept, shown again; set twice refused (${[otherWords, notWords, shortPw, again]})`);
    await WD.dropWords(p2);
  }
  // Review 2026-10-28, MEDIUM 7: the operator file imported as FULL (no signed list naming a seat) never runs a session.
  const p3 = await W.webPlatform({ name: 'imported-full', indexedDB: new FakeIDB(), mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()) });
  const { keygen: kg3 } = await import('sigelo'), k3 = kg3({ recovery: 'sha256:' + '1'.repeat(64) });
  const me3 = { v: 'sigelo/0', secret: Buffer.from(k3.secret).toString('hex'), genesis: k3.genesis, rotations: [], attestations: [], issuers: [] };
  const r3 = mk({ platform: p3, identity: () => me3, mode: { kind: 'full', standby: true }, seat: SD.seatOf(p3, () => me3), options: { registry: false } });
  let started3 = 0;
  r3.carrier.start = async () => { started3++; }; r3.carrier.checkClock = async () => {};
  const why3 = await checkOf(() => r3.start());
  ok(why3 === 'full_import' && started3 === 0, `imported FULL with no seat in a signed list: start() refused full_import, no session as you (${why3}, ${started3})`);
  const r3s = mk({ platform: p3, identity: () => me3, mode: { kind: 'safe' }, seat: null, options: { registry: false } });
  r3s.carrier.start = async () => {}; r3s.carrier.checkClock = async () => {};
  ok(await checkOf(() => r3s.start()) === 'accepted', 'an imported SAFE file still starts');
  await r3s.stop();
  const r2k = mk({ platform: p2, identity: () => me2, mode: { kind: 'full', standby: true }, seat: SD.seatOf(p2, () => me2), keeper: SD.keeperOf(p2), options: { registry: false } });
  r2k.carrier.start = async () => {}; r2k.carrier.checkClock = async () => {};
  const ws2 = (await r2k.call('GET', '/api/agents/workers')).body, ec2 = await r2k.call('POST', '/api/agents/enrol-code', { name: 'vps' });
  ok(ws2.keeper === true && ws2.seat === 'elsewhere' && ec2.status === 409 && ec2.body.error.check === 'seat_elsewhere',
    `standby: the agents list reads (the seat elsewhere); enrol-code refused seat_elsewhere: indices are given at the seat only (${ec2.status})`);
  const noConfirm = await r2.call('POST', '/api/seat/take', {});
  ok(noConfirm.status === 400 && started === 0, 'standby: POST /api/seat/take without confirm → 400, nothing started');
  // Multi-device M3: the seat's state; heard of in the last hour, a second confirm (decision G).
  const sv0 = (await r2.call('GET', '/api/seat')).body;
  ok(sv0.state === 'standby' && sv0.holder === 'another device' && sv0.reads === false && sv0.take === 'here' && sv0.recent === false && sv0.seen === null,
    `M3 GET /api/seat on the spare: standby, not reading through it (it only knows of it), take here (${JSON.stringify(sv0)})`);
  SEEN2.at = Math.floor(Date.now() / 1000) - 600;
  const sv1 = (await r2.call('GET', '/api/seat')).body, rc = await r2.call('POST', '/api/seat/take', { confirm: true });
  ok(sv1.recent === true && rc.status === 409 && rc.body.error.check === 'seat_recent' && /10 minutes ago/.test(rc.body.error.message) && started === 0,
    `M3 take, the seat seen 10 minutes ago: refused seat_recent without a second confirm (again: true); nothing started (${rc.body.error?.message})`);
  SEEN2.at = null;
  ok(await checkOf(() => WD.guard(p2, undefined, fastGate)) === 'accepted', 'words guard: no words kept → no password asked (the guards of before)');
  await WD.keepWords(p2, words, 'correct horse', { iterations: 1000 });
  const tNo = await r2.call('POST', '/api/seat/take', { confirm: true }), tBad = await r2.call('POST', '/api/seat/take', { confirm: true, password: 'correct horsf' }), tBad2 = await r2.call('POST', '/api/seat/take', { confirm: true, password: 'x' });
  ok(tNo.status === 403 && tNo.body.error.check === 'words_password_needed' && tBad.status === 403 && tBad.body.error.check === 'words_password' && tBad.body.error.message === 'Wrong password.' && tBad2.status === 403
    && slept.join() === '2000,4000' && started === 0 && p2.files.read('words.sealed') !== null,
    `seat take with the words kept: no password → 403 words_password_needed; a wrong one → 403 "Wrong password." after 2 s, then 4 s (the gate doubling: ${slept}); nothing started`);
  const tk = await r2.call('POST', '/api/seat/take', { confirm: true, again: true, password: 'correct horse' });
  ok(tk.status === 200 && tk.body.seat === 'here' && tk.body.holder === 'tab' && started === 1 && (await r2.call('GET', '/api/state')).body.me.seat.here === true && r2.mode().standby === false,
    `seat take: the list signed naming this device, the page starts as the operator (${JSON.stringify(tk.body)})`);
  const sv2 = (await r2.call('GET', '/api/seat')).body, rt = await r2.call('POST', '/api/seat/take', { confirm: true, again: true });
  ok(sv2.state === 'here' && sv2.holder === 'tab' && sv2.take === null && rt.body.error?.check === 'seat_here', `M3 GET /api/seat after the take: here, "tab"; another take 409 seat_here (${JSON.stringify(sv2)})`);
  await r2.stop();
}

// ================================================================ 2c2. the backup file (backup.mjs, sigelo-backup/0), no relay needed: a profile
// restored from seed, its words kept, with history, a group, a picture, the page's settings; backed up, restored into a fresh
// storage byte for byte (the keeper's agents, the kept words, every file), the identity and its keys the same; the refusals.
{
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), BK = await import(pathToFileURL(join(HERE, 'backup.mjs')).href);
  const WD = await import(pathToFileURL(join(HERE, 'words.mjs')).href), WL = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'words-lock.mjs')).href);
  const { makeRouter: mk } = await import(pathToFileURL(join(HERE, 'router.mjs')).href);
  const { did: didOf } = await import('sigelo');
  const { mnemonicFromRoot } = await import('sigelo/dist/keys.js');
  const S0 = new Uint8Array(32).fill(5); S0[31] = 0x0b;
  const words = mnemonicFromRoot(S0), plat = (name) => W.webPlatform({ name, indexedDB: new FakeIDB(), mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()) });
  const pA = await plat('old'), enc = (t) => new TextEncoder().encode(t), dec = (b) => new TextDecoder().decode(b);
  await SD.restoreInto(pA, { words, name: 'phone', relay: 'relay.sigelo.ai', now: 1761400000 });
  await WD.keepWords(pA, words, 'correct horse', { iterations: 1000 });
  pA.files.write('app/me.local.history.jsonl', enc('{"kind":"out","text":"dinner on friday?"}\n'));
  pA.files.write('app/me.local.groups.json', enc('{"v":"sigelo-group/1","groups":{"g1":{"name":"family"}}}'));
  pA.files.write('app/me.local.ui.json', enc('{"settings":{"currency":"EUR","wallet":true}}'));
  pA.files.write('app/me.local.pictures/me.webp', new Uint8Array([1, 2, 3]));
  pA.files.write('app/me.local.transfers.json', enc('{"in":[]}'));
  pA.files.write('app/me.local.files/.transfer/ab.have', new Uint8Array([9]));
  await pA.flush();
  const meA = JSON.parse(dec(await W.loadIdentity(pA))), original = didOf(meA.genesis), kA = dec(await W.loadSealed(pA, 'keeper'));
  const made = await BK.makeBackup(pA, 'correct horse', { profile: { id: 'p1', name: 'Profile 1' }, iterations: 1000, now: Date.UTC(2026, 10, 14) });
  const raw = dec(made.bytes), h = BK.readHeader(made.bytes);
  ok(made.name === 'sigelo-profile-1-2026-11-14.sbk' && h.v === 'sigelo-backup/0' && h.did === original && h.kdf === 'PBKDF2-SHA256' && h.iter === 1000 && h.created === '2026-11-14T00:00:00.000Z' && h.salt.length === 16,
    `backup: sigelo-<profile>-<date>.sbk; the header plain: version, the DID, the date, the KDF and its rounds (${made.name}, ${JSON.stringify({ ...h, salt: undefined, iv: undefined, ct: undefined })})`);
  ok(![meA.secret, JSON.parse(kA).root_hex, words.split(' ').slice(0, 3).join(' '), 'dinner on friday', 'family'].some((x) => raw.includes(x)), 'backup: no key, no K, no word, no message, no group name in the clear');
  const slept = [], g = WL.wrongGate({ sleep: async (ms) => { slept.push(ms); } });
  const pB = await plat('new');
  const wrong = await checkOf(() => BK.restoreBackup(pB, made.bytes, 'correct horsf', { gate: g }));
  ok(wrong === 'words_password' && slept.join() === '2000' && pB.files.read('identity.sealed') === null && pB.files.list('app').length === 0, `restore: a wrong password refused (words_password) after the gate's 2 s, nothing written (${wrong}, ${slept})`);
  const there = await checkOf(() => BK.restoreBackup(pB, made.bytes, 'correct horse', { gate: g, dids: ['did:sigelo:zOther', original] }));
  ok(there === 'backup_exists' && pB.files.list('app').length === 0, `restore: an identity another profile here holds refused (backup_exists), nothing written (${there})`);
  const o = JSON.parse(raw), other = await checkOf(() => BK.restoreBackup(pB, enc(JSON.stringify({ ...o, v: 'sigelo-backup/1' })), 'correct horse', { gate: g }));
  const moved = await checkOf(() => BK.restoreBackup(pB, enc(JSON.stringify({ ...o, did: 'did:sigelo:zNotIt' })), 'correct horse', { gate: g }));
  const junk = await checkOf(() => BK.restoreBackup(pB, enc('{"v":"sigelo/0"}'), 'x', { gate: g }));
  ok(other === 'backup_version' && moved === 'words_password' && junk === 'backup_file', `restore: a file of another version refused (backup_version); a changed header does not open (bound as the AAD); not a backup (${[other, moved, junk]})`);
  let committed = 0;
  const r = await BK.restoreBackup(pB, made.bytes, 'correct horse', { gate: g, dids: ['did:sigelo:zOther'], commit: async () => { committed++; } });
  const meB = JSON.parse(dec(await W.loadIdentity(pB))), names = BK.filesOf(pA.files), namesB = BK.filesOf(pB.files);
  ok(r.original === original && r.did === original && r.name === 'Profile 1' && r.words?.split(' ').length === 4 && committed === 1 && JSON.stringify(meB) === JSON.stringify(meA)
    && dec(await W.loadSealed(pB, 'keeper')) === kA, `restore: the same identity file (its secret, so every key) and the same keeper (K, the agents' roster), the name and four words (${r.words})`);
  delete namesB['app/backup-restored.json'];
  ok(JSON.stringify(namesB) === JSON.stringify(names) && Object.keys(names).length >= 7 && !('app/me.local.transfers.json' in names) && !Object.keys(names).some((n) => n.includes('.transfer/')) && pB.files.read(BK.FRESH) !== null,
    `restore: every file the same, byte for byte (history, the group, the picture, settings, seat notes, the device list); the transfers in progress left out; the mark for fresh sessions (${Object.keys(names)})`);
  ok((await WD.openKept(pB, 'correct horse', g)).words.join(' ') === words, 'restore: the kept words come back, under the same words password');
  const again = await checkOf(() => BK.restoreBackup(pB, made.bytes, 'correct horse', { gate: g }));
  ok(again === 'backup_here', `restore: into a profile that holds an identity already refused (${again})`);
  const rk = mk({ platform: pB, identity: () => meB, mode: { kind: 'full', standby: false }, seat: SD.seatOf(pB, () => meB), keeper: SD.keeperOf(pB), options: { registry: false } });
  let fresh = 0;
  rk.carrier.start = async () => {}; rk.carrier.checkClock = async () => {};
  const fe = rk.carrier.freshEpochs.bind(rk.carrier); rk.carrier.freshEpochs = (x) => { fresh++; return fe(x); };
  await rk.start();
  const wk = (await rk.call('GET', '/api/agents/workers')).body, st = (await rk.call('GET', '/api/settings')).body;
  ok(fresh === 1 && pB.files.read(BK.FRESH) === null && wk.workers[0]?.name === 'phone' && wk.seat === 'here' && st.currency === 'EUR', `restored, started: sessions afresh once (the mark gone), the agents and the seat here, the settings (${JSON.stringify(st).slice(0, 120)})`);
  await rk.stop();
  // A profile with no identity: nothing to back up.
  const pE = await plat('empty');
  ok(await checkOf(() => BK.makeBackup(pE, 'correct horse', { iterations: 1000 })) === 'backup_none', 'backup: a profile with no identity: backup_none');
}

// ================================================================ 2d. create a new identity (create.mjs, apps/contact/create.mjs), no relay needed
{
  const CV = await import(pathToFileURL(join(HERE, 'create.mjs')).href);
  const CR = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'create.mjs')).href);
  const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href);
  const { makeRouter: mk } = await import(pathToFileURL(join(HERE, 'router.mjs')).href);
  const { did: didOf } = await import('sigelo');
  const now = Math.floor(Date.now() / 1000), today = new Date(now * 1000).toISOString().slice(0, 10);
  const s = CR.newSeed('stagenet'), list = s.words(), words = list.join(' ');
  const leaks = (text) => { const t = String(text).toLowerCase(); for (let i = 0; i + 3 <= list.length; i++) if (t.includes(list.slice(i, i + 3).join(' '))) return true; return false; };
  // What the CLI writes for the same words: keeper --from-words --made-here, the birth today (as the GTK app runs it).
  const H = mkdtempSync(join(tmpdir(), 'sigelo-create-')), op = join(H, 'me.local.json');
  const cli = spawnSync(process.execPath, [join(REPO, 'apps', 'agent', 'cli.ts'), 'keeper', '--from-words', '--made-here', '--net', 'stagenet', '--restore-date', today, '--identity', op],
    { env: { PATH: process.env.PATH, HOME: H, SIGELO_KEY_PROVIDER: 'file' }, input: words, encoding: 'utf8' });
  const cMe = JSON.parse(readFileSync(op, 'utf8')), cK = JSON.parse(readFileSync(join(H, 'me.local.keeper.json'), 'utf8'));
  rmSync(H, { recursive: true, force: true });
  const idb = new FakeIDB(), p = await W.webPlatform({ name: 'create', indexedDB: idb, mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()) });
  ok(await checkOf(() => CV.createInto(p, s, { name: 'phone', relay: 'relay.sigelo.ai', now })) === 'create_unchecked' && p.files.read('identity.sealed') === null && W.network.held === 0,
    'create: nothing made before three words are typed back (create_unchecked), nothing stored, the network released');
  const q = s.quiz(), bad = s.check(q.map((x, i) => (i === 2 ? (list[x % 25] === list[x - 1] ? 'zzz' : list[x % 25]) : list[x - 1])));
  ok(bad.ok === false && bad.wrong.join() === String(q[2]) && await checkOf(() => CV.createInto(p, s, { name: 'phone', relay: 'relay.sigelo.ai', now })) === 'create_unchecked',
    'create, the check: a wrong word refused, named by its number; still nothing made');
  const said = [], keep = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  for (const k of Object.keys(keep)) console[k] = (...a) => { said.push(a.map(String).join(' ')); };
  const q2 = s.quiz(), good = s.check(q2.map((x) => list[x - 1]));
  let r;
  try { r = await CV.createInto(p, s, { name: 'phone', relay: 'relay.sigelo.ai', now }); } finally { Object.assign(console, keep); }
  const me = JSON.parse(new TextDecoder().decode(await W.loadIdentity(p))), kp = JSON.parse(new TextDecoder().decode(await W.loadSealed(p, 'keeper')));
  ok(cli.status === 0 && good.ok && r.did === didOf(cMe.genesis) && JSON.stringify(me) === JSON.stringify(cMe),
    `create: the operator identity is the file keeper --from-words writes for the same 25 words (${r.did})`);
  ok(kp.root_hex === cK.root_hex && kp.recovery === cK.recovery && JSON.stringify(kp.me) === JSON.stringify(cK.me) && kp.made === 'here' && cK.made === 'here' && kp.net === cK.net && kp.restore_date === today && cK.restore_date === today && kp.created === cK.created,
    'create: the same K_1, recovery and me; made here, stagenet, created and the wallet\'s birth today, as keeper --from-words --made-here');
  ok(r.vault === s.vault && r.vault.startsWith('5') && kp.workers[0].rank === 'full' && kp.workers[0].placed === 'device', 'create: the vault address shown is the words\' own stagenet wallet; this device worker 0, FULL');
  const stored = [...idb.dbs.get('create').stores.get('files').values()].map((v) => Buffer.from(v).toString('latin1')).join('\n');
  ok(!leaks(stored) && !stored.includes(cK.root_hex) && !stored.includes(cMe.secret) && said.length === 0, `create: no word, key or K in the app's storage in the clear; nothing logged (${said.length})`);
  ok(await checkOf(() => s.words()) === 'create_spent' && await checkOf(() => s.quiz()) === 'create_spent', 'create: after acceptance the words are gone (create_spent): nothing gives them again');
  const router = mk({ platform: p, identity: () => me, mode: { kind: 'full', standby: false }, seat: SD.seatOf(p, () => me), options: { registry: false } });
  const m = (await router.call('GET', '/api/me')).body, st = (await router.call('GET', '/api/state')).body, set = (await router.call('GET', '/api/settings')).body;
  ok(m.restored?.created === true && m.restored.on === today && m.restored.seat === 'here' && st.me.seat?.here === true && router.mode().standby === false,
    `router: GET /api/me says created here (Me: "Created on ${today}"), the seat here (${JSON.stringify(m.restored)})`);
  ok(![m, st, set].some((x) => leaks(JSON.stringify(x))), 'router: no route answers any of the 25 words');
}

// ================================================================ 2e. ui.js (what ships, vendor/ui.js): the UX1 frame over a fake backend
// in a minimal DOM: Chats first, the tabs, Back; New; Agents, Enrol (a name and trust, the code big, the four
// words, ready), an agent's page and Revoke; the relay picker (Settings → Relay); presence; groups; the profiles
// sheet; Backup and recovery (the 25 words); computers; every screen drawn once.
{
  const vm = await import('node:vm');
  // The focus as a DOM keeps it: a node taken out of its parent (removed, moved, or its parent's children
  // replaced) takes the focus with it when it holds it, and the focus goes to the body.
  const focus = { el: null };
  // A page's scroll as a browser clamps it: content taken out (a parent's children replaced) puts it back to the top (scroll.clamp on).
  const scroll = { clamp: false, win: null };
  const lost = (n) => { if (focus.el && (n === focus.el || n.contains?.(focus.el))) focus.el = body; };
  class Node_ {
    constructor() { this.parent = null; }
    get parentNode() { return this.parent; }
    remove() { const p = this.parent; if (!p) return; p.kids.splice(p.kids.indexOf(this), 1); this.parent = null; lost(this); }
    before(...n) { this.parent.insert(this, n, 0); }
    after(...n) { this.parent.insert(this, n, 1); }
  }
  class Text_ extends Node_ { constructor(t) { super(); this.data = String(t); } get textContent() { return this.data; } }
  class El extends Node_ {
    constructor(tag) { super(); Object.assign(this, { tagName: tag.toUpperCase(), kids: [], attrs: {}, on: {}, style: {}, dataset: {}, className: '', value: '', disabled: false, hidden: false, checked: false }); }
    get textContent() { return this.kids.map((k) => k.textContent).join(''); }
    set textContent(t) { this.kids = [new Text_(t)]; }
    get childNodes() { return [...this.kids]; }
    append(...k) { for (const x of k) { const n = x instanceof Node_ ? x : new Text_(x); n.remove(); n.parent = this; this.kids.push(n); } }
    replaceChildren(...k) { for (const c of this.kids.splice(0)) { c.parent = null; lost(c); } this.append(...k); if (scroll.clamp && scroll.win) scroll.win.scrollY = 0; }
    insert(ref, k, off) { for (const x of k) { const n = x instanceof Node_ ? x : new Text_(x); n.remove(); n.parent = this; this.kids.splice(this.kids.indexOf(ref) + off, 0, n); if (off) ref = n; } }
    contains(x) { for (let n = x; n; n = n.parent) if (n === this) return true; return false; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(t, f, o) { const l = (this.on[t] ??= []); if (o === true || o?.capture) l.unshift(f); else l.push(f); }
    focus() { focus.el = this; }
    getContext() { return null; }
    scrollIntoView(o) { (scroll.into ??= []).push([this, o]); }
    all() { return [this, ...this.kids.filter((k) => k instanceof El).flatMap((k) => k.all())]; }
    async click() { let stop = false; const ev = { preventDefault() {}, stopImmediatePropagation() { stop = true; }, target: this }; for (const f of this.on.click ?? []) { await f(ev); if (stop) break; } }
  }
  const fire = (el, t) => { for (const f of el.on[t] ?? []) f({ target: el, key: '', preventDefault() {} }); };
  // A tree's helpers: a button by its text, a control by its label, the heading, the text.
  const kit = (root) => ({
    btn: (t) => root.all().find((e) => e.tagName === 'BUTTON' && e.textContent === t),
    aria: (t, tag) => root.all().find((e) => e.attrs['aria-label'] === t && (!tag || e.tagName === tag)),
    has: (t) => root.textContent.includes(t),
    h1: () => root.all().find((e) => e.tagName === 'H1' && e.textContent)?.textContent,
    sheet: () => root.all().find((e) => e.className === 'sheet'),
    sh1: () => root.all().find((e) => e.className === 'sheet')?.all().find((e) => e.tagName === 'H1')?.textContent,
    field: (label) => { const l = root.all().find((e) => e.tagName === 'LABEL' && e.textContent === label); return l ? root.all().find((e) => (e.attrs.id ?? e.id) === l.attrs.for) : undefined; },
  });
  const AGENT_PAGE = 'agent';   // the one agent page's screen
  const PKG_VERSION = JSON.parse(readFileSync(join(HERE, '..', 'agent', 'package.json'), 'utf8')).version;
  const root = new El('main'), body = new El('body'), intervals = [];
  const W_ = { workers: [{ worker: 0, name: 'phone', did: 'did:sigelo:zPhone000000000000000000000000000000000000000000', original: 'did:sigelo:zPhone000000000000000000000000000000000000000000', rank: 'full', placed: 'device', at: 1761400000, status: 'enrolled', revoked: null, seen: null, tier: null, contact: null, local: 'phone', attested_until: null, enrolling: null }] };
  const calls = [], now = () => Math.floor(Date.now() / 1000);
  const G_ = { mine: [], contacts: [] };
  const snap = () => ({ seq: sandbox.seq ?? 1, now: now(), enrol_words: sandbox.enrolWords ?? [], me: { did: 'did:sigelo:zMe', relay: 'relay.sigelo.ai', online: sandbox.offline !== true, clock_offset: 0, clock_checked: now(), retention_days: 7, error: sandbox.meError ?? null, pow: null, pow_done_ms: null, seat: { holder: 'phone', epoch: 1, here: true }, pow_capped: sandbox.capped ?? null, pow_confirm: null,
      wallet: { on: SET.wallet === true, prices: SET.prices === true, currency: SET.currency ?? null }, market: { on: SET.market === true } },
    groups: { mine: G_.mine, contacts: G_.contacts }, chats: { ...GR.chats }, ...(sandbox.transfers && { transfers: sandbox.transfers }), pending: { invites: [], paired: [], answers: [], failed: [], public: null, ...sandbox.pending }, introductions: sandbox.intro ?? [], events: [], standby: sandbox.standby ?? null });
  // Groups (GROUPS.md) as GET /api/groups and /api/groups/history answer; rev bumped at each change.
  const ME = 'did:sigelo:zMe', GR = { tier: { tier: 'free', groups: 3, members: 8, told: true }, groups: [], notices: [], history: {}, chats: { unread: 0, invited: 0, notices: 0, rev: '0' } };
  const bump = () => { GR.chats.rev = String(Number(GR.chats.rev) + 1); };
  const gOf = (gid) => GR.groups.find((g) => g.gid === gid);
  const WAL = { v: null };
  const RELAY = { relay: 'relay.sigelo.ai' }, SET = { seen_receipts: true, notify: true, new_tier: 'friend', new_presence: false }, MSGS = {}, UNSEEN = {};
  const settingsNow = () => ({ relay: RELAY.relay, default: 'relay.sigelo.ai', fixed: null, in_use: 'relay.sigelo.ai', added: RELAY.added ?? [], ...SET });
  const routes = {
    'GET /api/state': () => snap(),
    'GET /api/me': () => ({ did: ME, original: ME, words: 'amber otter violin harbor', recovery: 'set', key: 'browser', relay: 'relay.sigelo.ai', retention_days: 7, erase: 'POST /delete at the relay' }),
    'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: W_.workers }),
    'GET /api/settings': () => settingsNow(),
    // The wallet (UI-API.md "Wallet"): this phone has none until pass 4's block gives it a computer's (WAL.v).
    'GET /api/wallet': () => (SET.wallet !== true ? { on: false } : WAL.v ?? { on: true, where: 'none' }),
    'POST /api/settings': (b) => { const { relay, ...rest } = b; if (relay) RELAY.added = [relay, ...(RELAY.added ?? []).filter((x) => x !== relay)]; if (relay !== undefined) RELAY.relay = relay || 'relay.sigelo.ai'; Object.assign(SET, rest); return settingsNow(); },
    'POST /api/notify': (b) => { const c = [...G_.mine, ...G_.contacts].find((x) => x.did === b.chat) ?? gOf(b.chat); c.notifications = b.level ?? (b.on ? 'on' : 'quiet'); c.notify = c.notifications === 'on'; return { chat: b.chat, notify: c.notify, notifications: c.notifications }; },
    'POST /api/history/clear': (b) => { if (b.contact) MSGS[b.contact] = []; return { cleared: true, ...(b.contact && { contact: b.contact }) }; },
    // Files of a deleted chat (UI-API.md): what a delete would take (sandbox.kept), those kept (sandbox.orphans).
    'GET /api/files/kept': (_, path) => { sandbox.keptAsked = path; return sandbox.kept ?? { count: 0, bytes: 0 }; },
    'GET /api/files/orphans': () => { const files = sandbox.orphans ?? []; return { files, count: files.length, bytes: files.reduce((a, f) => a + f.size, 0) }; },
    'POST /api/files/orphans/delete': (b) => { const was = sandbox.orphans ?? []; sandbox.orphans = b.all === true ? [] : was.filter((o) => o.id !== b.id); return { deleted: was.length - sandbox.orphans.length }; },
    'POST /api/invite': (b) => ({ id: b.group ? 'g1' : 'i1', name: 'contact-1a2b', code: 'sgl1example', exp: now() + 86400, short: b.group ? 'G5TR-2KXA' : 'K7F3-Q9ZP', short_exp: now() + 600, relay: 'relay.sigelo.ai' }),
    'POST /api/accept': (b) => { const d = G_.contacts.find((x) => x.name === 'eve'); return { status: 'connected', contact: { did: d.did, name: d.name, fingerprint: d.words, pair: 'p', tier: 'friend' } }; },
    'GET /api/relays': () => ({ relays: [{ tag: 'ex', host: 'relay.example.org', tier: 'community' }] }),
    'POST /api/relays/test': (b) => (b.relay === 'down.example.org' ? { relay: b.relay, ok: false, ms: 5000, retention_days: null, detail: 'cannot reach the relay' } : { relay: b.relay, ok: true, ms: 42, retention_days: 7 }),
    'POST /api/agents/enrol-code': (b) => {
      if (sandbox.powAsk && !b.pow_confirmed) return { __error: { check: 'pow_confirm', message: 'pow_confirm: Fourth setup at this relay (relay.sigelo.ai) today, up to 2 minutes. Go on?' } };
      const e = { id: `n${W_.workers.length}`, state: 'code', code: 'K7F3-Q9ZP', exp: now() + 600, relay: 'relay.sigelo.ai', words: null, confirm_words: b.confirm_words === true, words_ok: null, command: 'sigelo-agent init --enrol K7F3-Q9ZP' };
      const i = W_.workers.length, d = `did:sigelo:z${b.name.replace(/\W/g, '')}${'0'.repeat(40)}`;
      W_.workers.push({ worker: i, name: b.name, did: d, original: d, words: 'harvest ivory comet nine', rank: null, placed: 'remote', at: now(), status: 'pending', revoked: null, seen: null, tier: null, contact: null, local: null, attested_until: now() + 90 * 86400, enrolling: e });
      return { worker: i, name: b.name, did: d, original: d, tier: b.tier ?? 'own', ...e };
    },
    'POST /api/words': () => ({ checked: true }),
    'POST /api/files/fetch': () => ({ asked: true, from: 'laptop' }),
    // unread_from (Unread position): UNSEEN[did], said at one look only, as the read mark moves.
    'GET /api/messages': (b, path) => { const d = decodeURIComponent(/contact=([^&]+)/.exec(path)?.[1] ?? ''), u = UNSEEN[d] ?? null; delete UNSEEN[d]; return { seq: 1, unread_from: u, messages: MSGS[d] ?? [] }; },
    'POST /api/presence': (b) => ({ did: b.contact, name: 'bo', presence: b.allow ? 'allow' : 'deny' }),
    'GET /api/groups': () => ({ tier: GR.tier, groups: GR.groups, notices: GR.notices }),
    'GET /api/groups/history': (b, path) => { const gid = /group=([0-9a-z]+)/.exec(path)?.[1], u = UNSEEN[gid] ?? null; delete UNSEEN[gid]; return { group: gOf(gid), unread_from: u, messages: GR.history[gid] ?? [] }; },
    'POST /api/groups/create': (b) => {
      const c = [...G_.mine, ...G_.contacts], g = { gid: 'a'.repeat(32), name: b.name, status: 'member', ver: 1, brake: 20, creator: ME, creator_name: null, mine: true, foreign: false, run: 0, unread: 0, quiet: false, last: null,
        members: [{ did: ME, name: 'creator', role: 'human', me: true, contact: false }, ...b.members.map((d) => ({ did: d, name: c.find((x) => x.did === d).name, role: b.humans.includes(d) ? 'human' : 'agent', me: false, contact: true }))] };
      GR.groups.push(g); bump();
      return { group: g, copies: [] };
    },
    'POST /api/groups/send': (b) => { (GR.history[b.group] ??= []).push({ mid: '1'.repeat(16), from: ME, name: 'creator', role: 'human', tier: null, mine: true, operator: false, note: null, text: b.text, mentions: [], mentioned: false, via: null, at: now() }); bump(); return { gid: b.group, mid: '1'.repeat(16), copies: [], via_creator: [], unreached: [] }; },
    'POST /api/groups/add': (b) => { const g = gOf(b.group), c = [...G_.mine, ...G_.contacts]; for (const d of b.members) g.members.push({ did: d, name: c.find((x) => x.did === d).name, role: b.humans.includes(d) ? 'human' : 'agent', me: false, contact: true }); g.ver++; bump(); return { group: g, copies: [] }; },
    'POST /api/groups/remove': (b) => { const g = gOf(b.group); g.members = g.members.filter((m) => !b.members.includes(m.did)); g.ver++; bump(); return { group: g, copies: [] }; },
    'POST /api/groups/role': (b) => { const g = gOf(b.group); g.members.find((m) => m.did === b.member).role = b.role; g.ver++; bump(); return { group: g, copies: [] }; },
    'POST /api/groups/rename': (b) => { const g = gOf(b.group); g.name = b.name; g.ver++; bump(); return { group: g, copies: [] }; },
    'POST /api/groups/brake': (b) => { const g = gOf(b.group); g.brake = b.brake; g.ver++; bump(); return { group: g, copies: [] }; },
    'POST /api/groups/share': (b) => ({ group: gOf(b.group), copies: [{ to: b.member, status: 'sent' }] }),
    'POST /api/groups/join': (b) => { const g = gOf(b.group); g.status = 'member'; GR.chats.invited = 0; bump(); return { group: g, copies: [] }; },
    'POST /api/groups/leave': (b) => { const g = gOf(b.group); g.status = 'left'; bump(); return { group: g, copies: [], told: true }; },
    'POST /api/groups/dismiss': (b) => { GR.notices = GR.notices.filter((n) => n.id !== b.id); bump(); return { dismissed: 1 }; },
    'POST /api/agents/enrol-words': (b) => { sandbox.wordsAnswer = b; return { id: b.id, state: 'sending' }; },
    'POST /api/pow/try': (b) => { sandbox.tried = b; return { tried: ['relay.sigelo.ai'] }; },
    'POST /api/agents/cancel': (b) => { const i = W_.workers.findIndex((x) => x.enrolling?.id === b.id); const w = W_.workers[i]; if (i >= 0) W_.workers.splice(i, 1); return { id: b.id, worker: w?.worker ?? null, cancelled: true, revoked: null, forgot: null }; },
    'POST /api/host/set': (b) => { const c = [...G_.mine, ...G_.contacts].find((x) => x.did === b.contact), f = c.host.fields.find((x) => x.key === b.key); f.next = b.value; return { did: c.did, host: c.host, status: 'sent' }; },
    'POST /api/host/dirs': (b) => { sandbox.dirsN = (sandbox.dirsN ?? 0) + 1; return { did: b.contact, id: `q${sandbox.dirsN}`, status: 'sent' }; },
    'POST /api/host/session': (b) => ({ did: b.contact, host: null, status: 'sent' }),
    'POST /api/host/login': (b) => ({ did: b.contact, host: null, status: 'sent' }),
    'POST /api/agents/revoke': (b) => { const w = W_.workers.find((x) => x.worker === b.worker); w.status = 'revoked'; w.revoked = now(); return { worker: b.worker, name: w.name, cancelled: false, revoked: w.revoked, forgot: w.contact }; },
  };
  const docLis = new Map();   // the document's listeners (the "+" row's tap elsewhere)
  const docOf = (r) => ({ getElementById: () => r, createElement: (t) => new El(t), createElementNS: (_ns, t) => new El(t), createTextNode: (t) => new Text_(t), querySelectorAll: () => [], body, get activeElement() { return focus.el; },
    addEventListener: (t, f) => { docLis.set(t, [...(docLis.get(t) ?? []), f]); }, removeEventListener: (t, f) => { docLis.set(t, (docLis.get(t) ?? []).filter((x) => x !== f)); } });
  const sandbox = {
    document: docOf(root),
    Node: Node_, location: { hash: '', pathname: '/', protocol: 'https:', href: 'https://app.invalid/index.html' },
    // The version beside ui.js (vendor/package.json, apps/agent/package.json as copy.mjs vendors it): About reads it.
    fetch: async (url) => { sandbox.fetched = [...(sandbox.fetched ?? []), String(url)]; return String(url) === 'https://app.invalid/package.json' ? { ok: true, json: async () => JSON.parse(readFileSync(join(HERE, 'vendor', 'package.json'), 'utf8')) } : { ok: false, json: async () => null }; }, history: { replaceState() {} }, sessionStorage: { getItem: () => null, setItem() {} },
    window: { innerHeight: 800, innerWidth: 400, scrollY: 0, scrollTo(_x, y) { this.scrollY = y; (sandbox.scrolls ??= []).push(y); }, on: {}, addEventListener(t, f) { (this.on[t] ??= []).push(f); } }, navigator: { clipboard: { writeText: async (t) => { sandbox.copied = t; } } },
    setInterval: (f, ms) => { intervals.push([f, ms]); return intervals.length; }, clearInterval() {}, setTimeout: (f, ms) => setTimeout(f, Math.min(ms ?? 0, 10)), clearTimeout,
    console, Date, Promise, Object, Array, String, Number, JSON, Math, Map, Set, Error, encodeURIComponent, URL, Blob, File, atob, btoa,
    sigeloUiTest: (t) => { sandbox.ui = t; },
    addEventListener(t, f) { ((sandbox.lis ??= {})[t] ??= []).push(f); },   // the page's popstate (the reply's Back test drives it)
    localStorage: { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, String(v)); }, removeItem(k) { this.m.delete(k); } },
    sigeloLocal: {
      async call(method, path, body) { calls.push([method, path, body]); const f = routes[`${method} ${path.split('?')[0]}`], r = f ? f(body ?? {}, path) : null; if (r?.__error) return { status: r.__status ?? 409, body: { error: r.__error } }; return f ? { status: 200, body: JSON.parse(JSON.stringify(r)) } : { status: 404, body: { error: { check: 'route', message: `no ${method} ${path}` } } }; },
      onChange() {}, mode: () => ({ kind: 'full' }),
      async unlock() { sandbox.unlocks = (sandbox.unlocks ?? 0) + 1; if (sandbox.refuseUnlock) throw Object.assign(new Error('the screen lock was not confirmed'), { check: 'cancelled' }); },
      async reload() { sandbox.reloads = (sandbox.reloads ?? 0) + 1; },
      async bars(c) { sandbox.bars = [...(sandbox.bars ?? []), c]; },
      async powEngine() { return sandbox.powEngine === undefined ? 'wasm' : sandbox.powEngine; },
      async openSettings() { sandbox.settingsOpened = (sandbox.settingsOpened ?? 0) + 1; },
    },
    // The page's background as the browser computes it (ui.css --bg): the Android app's system bars take it (sigeloLocal.bars).
    getComputedStyle: (el) => ({ backgroundColor: el === body ? sandbox.bg ?? 'rgb(253, 253, 251)' : 'rgba(0, 0, 0, 0)' }),
  };
  sandbox.globalThis = sandbox;
  scroll.win = sandbox.window;
  vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sandbox);
  {
    // UX review 8: each renamed label gone in its old form, from the app (ui.js), the page's API (page.mjs) and UI-API.md.
    const OLD = ['Enrol agent', 'Proof of age', 'Public invite', 'What it may do', 'Their agents', 'Other agents', 'Agents of your contacts'];
    const srcs = [join(HERE, 'vendor', 'ui.js'), join(REPO, 'apps', 'contact', 'page.mjs'), join(REPO, 'apps', 'agent', 'UI-API.md')].map((f) => readFileSync(f, 'utf8'));
    const left = OLD.filter((t) => srcs.some((s) => s.includes(t)));
    ok(left.length === 0, `renames: no "Enrol agent", "Proof of age", "Public invite", "What it may do", "Their agents", "Other agents", "Agents of your contacts" left (${left})`);
  }
  const settle = () => sleep(30);
  const poll = async () => { await intervals.find(([, ms]) => ms === 2000)[0](); await settle(); };
  const { btn, aria, has, h1, sheet, sh1 } = kit(root);
  // A chat's Notifications (0.1.23: the Mute switch was unclear): its row (data-notif: the level), the sheet's choice picked.
  const notifRow = () => root.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-notif'] !== undefined);
  const notifPick = async (lv) => {
    await notifRow()?.click(); await settle();
    const r = root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.attrs.name === 'Notifications' && e.value === lv);
    if (r) { r.checked = true; fire(r, 'change'); }
    await settle();
  };
  const back = async () => { await aria('Back', 'BUTTON').click(); await settle(); await poll(); };
  const tabBtn = (t) => root.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-tab'] === t);
  await settle(); await poll();
  ok(h1() === 'Chats' && has('No chats yetShare your code with a person, or add your agent.') && btn('Share my code')?.className === 'btn pri' && btn('Add an agent') && !btn('Start a chat') && !btn('Enrol an agent') && btn('New')?.className === 'fab'
    && root.all().filter((e) => e.attrs['data-tab']).map((e) => e.textContent).join() === 'Chats,Agents,Me' && tabBtn('chats').attrs['aria-current'] === 'page',
    'ui.js: the first screen is Chats (empty, UX review 13: "No chats yet. Share your code with a person, or add your agent.", Share my code, Add an agent), the New button; tabs Chats, Agents, Me (Wallet off: no tab)');
  await btn('Add an agent').click(); await settle();
  ok(sh1() === 'Add an agent' && sheet().all().some((e) => e.attrs['data-add'] === 'enrol') && sheet().all().some((e) => e.attrs['data-add'] === 'code'), 'empty Chats: Add an agent opens the chooser (Enrol one of mine, Add someone\'s agent)');
  await aria('Close', 'BUTTON').click(); await settle();
  await btn('Share my code').click(); await settle();
  ok(sh1() === 'New' && btn('Make my code'), 'empty Chats: Share my code opens New (Make my code, then Share)');
  await aria('Close', 'BUTTON').click(); await settle(); await poll();
  { const pch = root.all().find((e) => e.className === 'pchip');
    ok(pch?.textContent === 'Sigelo' && !pch.textContent.includes('amber') && !/Connect|connected/.test(pch.textContent) && /Profiles$/.test(pch.attrs['aria-label'] ?? ''),
      `top bar (UX review 12): the profile chip says the name only, no four words, no state word (${pch?.textContent} | ${pch?.attrs['aria-label']})`); }
  await tabBtn('agents').click(); await settle(); await poll();
  const rows = () => root.all().filter((e) => e.attrs['data-worker'] !== undefined);
  ok(h1() === 'Agents' && rows().length === 1 && rows()[0].textContent.includes('phone') && rows()[0].textContent.includes('a device that holds your identity') && !rows()[0].textContent.includes('FULL')
    && calls.some(([m, p]) => m === 'GET' && p === '/api/agents/workers') && btn('Add an agent')?.className === 'fab' && !btn('Add an agent').disabled && tabBtn('agents').attrs['aria-current'] === 'page',
    'ui.js: Agents, a row per worker from GET /api/agents/workers (its name, where it is, in words: no FULL or SAFE); Add an agent ready (a keeper, the seat here)');
  // UX review 6 (mockup 06): Yours, Friends' agents (Waiting for you once something waits); one action, Add an agent.
  ok(root.all().filter((e) => e.className === 'sec').map((e) => e.textContent).join() === 'Yours,Friends\' agents' && has('None yet. Once a friend introduces their agent to you, it shows here.')
    && has('Tap one: settings, session, allowance, history.') && root.all().filter((e) => e.className === 'fab').length === 1 && !has('25 words') && !has('keeper') && !has('Your agents') && !has('Agents of your contacts'),
    'Agents: two sections, Yours and Friends\' agents (empty: how one comes); one Add an agent; no 25 words or keeper talk while it has agents');
  {
    const was = W_.workers.splice(0); await poll();
    const em = root.all().find((e) => e.attrs['data-agents-empty'] === '');
    ok(em?.textContent.includes('No agents of yours yet') && em.textContent.includes('Its key comes from your 25 words') && !rows().length && root.all().filter((e) => e.className === 'fab').map((e) => e.textContent).join() === 'Add an agent'
      && root.all().filter((e) => e.tagName === 'BUTTON' && /enrol/i.test(e.textContent)).length === 0,
      `Agents, none of mine: the empty state says, in plain words, where its key comes from (the 25 words); the one action stays Add an agent (${em?.textContent})`);
    W_.workers.push(...was); await poll();
  }
  await tabBtn('chats').click(); await settle(); await poll();
  await btn('New').click(); await settle();
  ok(sheet() && sh1() === 'New' && btn('Make my code') && aria('Their code', 'INPUT') && btn('Pair') && has('Scan their QR') && has('New group') && has('Your own agent?') && (sandbox.unlocks ?? 0) === 0,
    'New: a sheet (Make my code, their code and Pair, Scan, New group, "Your own agent?" pointing at Enrol); no screen lock asked (the lock rule)');
  await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Your own agent?')).click(); await settle(); await poll();
  ok(h1() === 'Enrol an agent' && !sheet() && has('Enrolling gives an AI agent its own key under your identity') && (sandbox.unlocks ?? 0) === 0, 'Enrol an agent: its own screen in place of the sheet, what it is for; no screen lock asked');
  const nameIn = kit(root).field('Agent name');
  // Typing on a phone: the field keeps the focus (and the keyboard) while the poll draws the screen again.
  nameIn.focus(); nameIn.value = 'vp';
  await poll(); await poll();
  ok(focus.el === nameIn && root.contains(nameIn) && nameIn.value === 'vp' && root.all().filter((e) => e === nameIn).length === 1,
    'enrol: the name field being typed in keeps the focus, its place and its text across the screen drawn again (the poll)');
  nameIn.value = 'vps';
  const web = root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.value === 'quiet');
  web.checked = true; fire(web, 'change');
  // The code's life (a local model can take 45 minutes): 10 minutes, 1 hour or 24 hours; 10 minutes sends no ttl (enrol --ttl's default).
  const lives = root.all().filter((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && ['600', '3600', '86400'].includes(e.value));
  ok(lives.length === 3 && lives.find((e) => e.value === '600').checked && has('Code works for 10 minutes') && has('24 hours'), 'enrol: the code works for 10 minutes, 1 hour or 24 hours, 10 minutes chosen');
  const day = lives.find((e) => e.value === '86400');
  day.checked = true; fire(day, 'change');
  sandbox.powAsk = true;
  void btn('Make a code').click(); await settle();
  ok(sheet() && has('Fourth setup at this relay (relay.sigelo.ai) today, up to 2 minutes. Go on?'), 'enrol: past the day\'s 3 setups the page asks once (pow_confirm), in a sheet');
  await btn('Go on').click(); await settle(); await poll();
  const made = calls.find(([, p]) => p === '/api/agents/enrol-code'), again = calls.filter(([, p]) => p === '/api/agents/enrol-code')[1];
  sandbox.powAsk = false;
  const big = root.all().find((e) => e.className === 'code');
  ok(again?.[2]?.pow_confirmed === true && JSON.stringify(made?.[2]) === JSON.stringify({ name: 'vps', tier: 'quiet', ttl: 86400, confirm_words: true }) && big?.textContent === 'K7F3-Q9ZP' && has('Works once, for ') && has('sigelo-agent init --enrol K7F3-Q9ZP')
    && h1() === 'Code for vps' && has('This screen moves on by itself'), `enrol: POST /api/agents/enrol-code {name, tier (Reads the web: quiet), ttl (24 hours), confirm_words}; Go on sends pow_confirmed; the code big, the countdown, the command (${JSON.stringify(made?.[2])})`);
  await btn('Copy').click();
  ok(sandbox.copied === 'K7F3-Q9ZP', 'enrol: Copy puts the code on the clipboard');
  await btn('Share').click(); await settle();
  ok(/^Enrol as my agent on Sigelo: code K7F3-Q9ZP, once, until \d{1,2}:\d{2}.*sigelo-agent init --enrol K7F3-Q9ZP .*How: https:\/\/sigelo\.io\/enrol\.html$/.test(sandbox.copied ?? ''),
    `enrol: Share, without a share sheet, copies a ready-to-send message: the code, until when, the command, the instructions link (${sandbox.copied})`);
  Object.assign(W_.workers[1].enrolling, { state: 'words', code: null, command: null, words: 'mobile absent bone lion' });
  await poll();
  const wordsBody = root.all().find((e) => e.className === 'body');
  ok(h1() === 'Same words on vps?' && !root.all().some((e) => e.className === 'code') && root.all().find((e) => e.className === 'words4 big')?.textContent === 'mobileabsentbonelion' && btn('They match') && btn('They differ')
    && wordsBody.textContent === 'mobileabsentbonelion',
    `enrol: once the agent pairs, one screen: "Same words on vps?", the four words large, They match / They differ, nothing else (${wordsBody.textContent})`);
  // Back on Agents meanwhile: the row says Compare the four words and shows the pairing's words, the way to that screen.
  await sandbox.ui.go('agents'); await settle(); await poll();
  const cmpRow = rows().find((e) => e.attrs['data-worker'] === '1');
  ok(cmpRow?.textContent.includes('Compare the four words') && cmpRow.all().some((e) => e.attrs['data-pairing-words'] === '' && e.textContent === 'mobile · absent · bone · lion'),
    `Agents: the enrolling row, Compare the four words, the pairing's words on it while comparing (${cmpRow?.textContent})`);
  await cmpRow.click(); await settle(); await poll();
  ok(h1() === 'Same words on vps?', 'the row opens the words screen');
  await btn('They match').click(); await settle();
  ok(JSON.stringify(sandbox.wordsAnswer) === JSON.stringify({ id: 'n1', match: true }), `enrol: They match → POST /api/agents/enrol-words {id, match: true} (${JSON.stringify(sandbox.wordsAnswer)})`);
  // Enrolling for ever (0.1.16): what it waits for, and offline, that the agent cannot reach this profile.
  // "Not connected" waits out the grace window after a start or a return to the front (0.1.17: it flashed on every resume).
  sandbox.ui.graceOver();
  Object.assign(W_.workers[1].enrolling, { words_ok: true, state: 'sending' }); sandbox.offline = true; await poll();
  ok(h1() === 'Enrolling vps' && has('Not connected: the agent cannot reach you.') && !root.all().some((e) => e.className === 'meter busy'), 'enrol: offline, it says the agent cannot reach you (no busy meter)');
  sandbox.offline = false; await poll();
  ok(has('Sending its key, end to end, once…') && root.all().some((e) => e.className === 'meter busy'), 'enrol: online, sending its key');
  Object.assign(W_.workers[1].enrolling, { words_ok: true, verified: true, state: 'enrolled' });
  Object.assign(W_.workers[1], { status: 'enrolled', contact: 'did:sigelo:zVps0000000000000000000000000000000000000000000', tier: 'quiet' });
  await poll();
  ok(has('vps is ready') && !calls.some(([m, p]) => p === '/api/words') && btn('Done') && btn('Message vps'), 'enrol: ready with no further tap (no POST /api/words); Message vps and Done');
  await btn('Done').click(); await settle(); await poll();
  ok(h1() === 'Agents' && rows().length === 2 && rows()[1].textContent.includes('vps') && !rows()[1].textContent.includes('on another machine'), 'Done: back on the Agents list, vps enrolled (no "on another machine" on the row: how it works there, once said)');
  // The automatic tries paused for the day: when the next is, and Try now (POST /api/pow/try).
  sandbox.capped = { relay: 'relay.sigelo.ai', next: now() + 3600 };
  await poll();
  ok(has('Setup paused at relay.sigelo.ai: 3 tries today. Next automatic try at') && btn('Try now'), 'a tab\'s status card: setup paused, the next automatic try, Try now');
  await btn('Try now').click(); await settle();
  ok(sandbox.tried !== undefined, 'Try now → POST /api/pow/try');
  sandbox.capped = null; await poll();
  // Not connected: the card says why (me.error: the page keeps the last login's failure across a restart), else what happens meanwhile.
  sandbox.offline = true; sandbox.meError = 'proof of work: this app cannot run the search here (no Worker / no WebAssembly)'; await poll();
  ok(has('Not connected') && has('Proof of work: this app cannot run the search here (no Worker / no WebAssembly).') && !has('Your messages wait here') && btn('Retry'), 'Not connected: the card says why (me.error, in plain words: no code), Retry');
  sandbox.meError = null; await poll();
  ok(has('Not connected') && has('Your messages wait here and go when you\'re back online.'), 'Not connected, no error known: what happens meanwhile');
  // Back to the front (visibilitychange): a failure to connect inside the grace window is not said, a quiet sync goes at
  // once; a refusal by the relay is said at once; past the window, the card as before.
  const syncs0 = calls.filter(([, p]) => p === '/api/sync').length;
  sandbox.meError = 'connect: cannot reach the relay relay.sigelo.ai: Unable to resolve host "relay.sigelo.ai"';
  for (const f of docLis.get('visibilitychange') ?? []) f({});
  await settle(); await poll();
  const inGrace = !has('Not connected') && sandbox.ui.graceLeft() > 0 && calls.filter(([, p]) => p === '/api/sync').length === syncs0 + 1;
  sandbox.meError = 'closed: this relay admits only its operator\'s agents'; await poll();
  const refusal = has('Not connected') && has('This relay admits only its operator\'s agents') && !has('closed:');
  sandbox.meError = 'connect: cannot reach the relay relay.sigelo.ai: Unable to resolve host "relay.sigelo.ai"'; await poll();
  const hidden2 = !has('Not connected');
  sandbox.ui.graceOver(); await poll();
  ok(inGrace && refusal && hidden2 && has('Not connected') && has('Unable to resolve host'), `resume: a DNS failure inside the grace window unsaid (a quiet sync at once), a refusal said at once, past the window said with its reason (${[inGrace, refusal, hidden2]})`);
  sandbox.meError = null;
  // An agent's four words waiting: a card on every tab's root, its Compare opens the words screen (0.1.17).
  sandbox.enrolWords = [{ id: 'n1', name: 'vps' }]; sandbox.seq = (sandbox.seq ?? 1) + 1;
  await tabBtn('chats').click(); await settle(); await poll();
  const wcard = root.all().find((e) => e.attrs?.['data-enrol-words'] === 'n1');
  ok(wcard?.textContent.includes('vps is waiting for you') && wcard.textContent.includes('Compare the four words'), `Chats: an enrolment's words waiting, said on this tab too (${wcard?.textContent})`);
  sandbox.enrolWords = []; sandbox.seq += 1; await poll();
  await tabBtn('agents').click(); await settle(); await poll();
  sandbox.offline = false; await poll();
  // An enrolment whose key's send failed (needs_send: the page sends it again), or one from before a restart (the machine asks again).
  W_.workers.push({ worker: 9, name: 'stuck', did: 'did:sigelo:zStuck', original: 'did:sigelo:zStuck', words: null, rank: null, placed: 'remote', at: now(), status: 'pending', revoked: null, seen: null, tier: null, contact: null, local: null, attested_until: null,
    enrolling: { id: 'old', state: 'waiting', needs_send: false } });
  await poll();
  const stuck1 = has('Waiting for the machine to ask again…');
  W_.workers.at(-1).enrolling = { id: 'old', state: 'sending', needs_send: true }; await poll();
  // An open <details> stays open across a state tick (0.1.17: the Revoked section folded itself), and a text field
  // being typed in is not redrawn under the fingers: no redraw till it lets go of the focus (0.1.17: the keyboard closed).
  {
    const det = () => root.all().find((e) => e.tagName === 'DETAILS' && e.attrs['data-revoked'] === '');
    W_.workers.push({ worker: 8, name: 'old', did: 'did:sigelo:zOld', original: 'did:sigelo:zOld', words: null, rank: null, placed: 'remote', at: now(), status: 'revoked', revoked: now(), seen: null, tier: null, contact: null, local: null, attested_until: null, enrolling: null });
    sandbox.seq = (sandbox.seq ?? 1) + 1; await poll();
    const d0 = det();
    if (d0) { d0.open = true; for (const f of d0.on.toggle ?? []) f({}); }
    sandbox.seq += 1; await poll(); await poll();
    ok(d0 && det() && det() !== d0 && det().open === true, 'an open Revoked section stays open across a state tick (redrawn, its open state kept)');
    W_.workers.pop(); sandbox.seq += 1; await poll();
    // A field of the screen being typed in: a tick leaves the screen as it is; it is drawn once the field lets go.
    const scr = () => rows()[0]?.parent;
    const fld = new El('input'); fld.attrs.type = 'text'; fld.type = 'text'; fld.value = 'half';
    scr()?.append(fld); fld.focus();
    // A first tick replaces the field (this screen redraws its fields): from then on, a tick waits while one is typed in.
    sandbox.seq += 1; await poll();
    const replaced = !root.contains(fld);
    scr()?.append(fld); fld.focus();
    const before = rows().map((e) => e.textContent).join('|');
    W_.workers[1].name = 'vps2'; sandbox.seq += 1; await poll();
    const held = rows().map((e) => e.textContent).join('|') === before && focus.el === fld && fld.value === 'half';
    focus.el = body; for (const f of docLis.get('focusout') ?? []) f({}); await settle(); await settle();
    ok(replaced && held && rows().some((e) => e.textContent.includes('vps2')), `a field being typed in: once a redraw replaced one, a state tick does not redraw under it (focus and text kept), the screen drawn once it lets go (${[replaced, held]})`);
    W_.workers[1].name = 'vps'; sandbox.seq += 1; await poll();
  }
  ok(stuck1 && has('Sending the key…') && !has('Not finished'), 'Agents: an enrolment waiting says for what: Waiting for the machine to ask again…, Sending the key… (not "Not finished")');
  // Its own screen: why the machine's request waits (the status it is told), and Cancel enrolling in that state too.
  W_.workers.at(-1).enrolling = { id: 'old', state: 'waiting', needs_send: false, check: 'enrol_proof', detail: 'the request matches no enrolment code the operator issued' };
  await sandbox.ui.go('enrol', { id: 'old' }); await settle(); await poll();
  const why = root.all().find((e) => e.attrs?.['data-enrol-check'] === 'enrol_proof');
  ok(h1() === 'Enrolling stuck' && why?.textContent.includes('matches no enrolment code') && btn('Cancel enrolment'), `Enrolling: the check and its words shown, Cancel enrolment there (${why?.textContent})`);
  void btn('Cancel enrolment').click(); await settle();
  ok(sheet() && sh1() === 'Cancel the enrolment of stuck?' && has('if its machine finishes later, it is refused') && btn('Keep waiting'), 'Cancel enrolment: a sheet naming it (its machine refused later), Keep waiting');
  await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Cancel enrolment').at(-1).click(); await settle(); await poll();
  ok(calls.some(([m, p, b]) => p === '/api/agents/cancel' && b.id === 'old') && h1() === 'Agents' && !rows().some((e) => e.textContent.includes('stuck')), 'Cancel enrolment (confirmed) → POST /api/agents/cancel {id}; back on Agents, gone');
  if (W_.workers.at(-1)?.name === 'stuck') W_.workers.pop();
  await poll();
  // The four words on screen and the agent's side dead: Cancel enrolment on that card too, and on its row's page.
  {
    const dead = (id, worker, name) => ({ worker, name, did: `did:sigelo:z${name}`, original: `did:sigelo:z${name}`, words: null, rank: null, placed: 'remote', at: now(), status: 'pending', revoked: null, seen: null, tier: null, contact: null, local: null, attested_until: null,
      enrolling: { id, state: 'words', confirm_words: true, words_ok: null, words: 'mobile absent bone lion', needs_send: false } });
    W_.workers.push(dead('dw', 11, 'dead')); sandbox.seq = (sandbox.seq ?? 1) + 1;
    await sandbox.ui.go('enrol', { id: 'dw' }); await settle(); await poll();
    ok(h1() === 'Same words on dead?' && btn('They match') && btn('They differ') && btn('Cancel enrolment'), 'the four words\' card: They match, They differ, and Cancel enrolment');
    void btn('Cancel enrolment').click(); await settle();
    const asked = sheet() && sh1() === 'Cancel the enrolment of dead?';
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Cancel enrolment').at(-1).click(); await settle(); await poll();
    ok(asked && calls.some(([, p, b]) => p === '/api/agents/cancel' && b.id === 'dw') && h1() === 'Agents' && !rows().some((e) => e.textContent.includes('dead')),
      'Cancel enrolment on the four words\' card: one confirm sheet, POST /api/agents/cancel {id}; back on Agents, the row gone');
    W_.workers.push(dead('dw2', 12, 'dead2')); sandbox.seq += 1;
    await sandbox.ui.go('agent', 12); await settle(); await poll();
    const card = root.all().find((e) => e.attrs?.['data-agent-enrolling'] === 'words');
    ok(h1() === 'dead2' && card?.textContent.includes('Compare the four words') && btn('Open the enrolment') && btn('Cancel enrolment') && !has('It has not used its code yet'),
      `the enrolling row's page: what it waits for (not "has not used its code"), Open the enrolment, Cancel enrolment (${card?.textContent})`);
    void btn('Cancel enrolment').click(); await settle();
    const asked2 = sheet() && sh1() === 'Cancel the enrolment of dead2?';
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Cancel enrolment').at(-1).click(); await settle(); await poll();
    ok(asked2 && calls.some(([, p, b]) => p === '/api/agents/cancel' && b.id === 'dw2') && h1() === 'Agents' && !rows().some((e) => e.textContent.includes('dead2')),
      'Cancel enrolment on the row\'s page: the same sheet and call; back on Agents, the row gone');
  }
  await rows()[1].click(); await settle(); await poll();
  ok(h1() === 'vps' && has('Enrolled') && has('vouched for until') && has('Rename') && btn('Revoke vps') && btn('Message') === undefined, 'an agent\'s page: Enrolled (· vouched for until), Rename, Revoke vps (no Message before its contact comes)');
  void btn('Revoke vps').click(); await settle();
  ok(sheet() && sh1() === 'Revoke vps?' && has('It can no longer message as you or spend.') && btn('Keep vps'), 'Revoke: a sheet naming it, what it means, Keep vps');
  await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Revoke vps').at(-1).click(); await settle(); await poll();
  ok(calls.some(([m, p, b]) => p === '/api/agents/revoke' && b.worker === 1) && has('Revoked') && !btn('Revoke vps'), 'Revoke (confirmed) → POST /api/agents/revoke; shown revoked, no Revoke left');
  // Presence (UI-API.md): online, or "last seen …" once offline; nothing when not known.
  const person = (name, o) => ({ did: `did:sigelo:z${name}00000000000000000000000000000000000000000`, name, current_did: null, relay: 'relay.sigelo.ai', re_pair: null, words: null, pair: null, words_checked: true, tags: [], local: null,
    mine: null, unread: 0, last: null, waiting: null, not_collected: 0, queued: 0, status: 'ok', ours: false, tier: 'friend', link: null, online: null, online_since: null, last_seen: null, presence: 'deny', ...o });
  G_.mine.push(person('ana', { tier: 'own', ours: true, presence: 'own', online: true, online_since: now() - 60 }));
  G_.contacts.push(person('bo', { online: false, last_seen: now() - 300, unread: 2, last: { dir: 'in', text: 'secret', at: now() - 300 } }), person('cy'));
  W_.workers[0].online = true;
  await back(); await poll();
  const phone = rows().find((e) => e.textContent.includes('phone'));
  ok(phone?.all().some((e) => e.className === 'dot sm') && phone.textContent.includes('Online'), 'agents: an online agent\'s row has the dot and says Online');
  // Revoked stays revoked, folded into a closed "Revoked" section; its row is no button, Enrol again beside it.
  const fold = root.all().find((e) => e.tagName === 'DETAILS' && e.attrs['data-revoked'] === '');
  const vpsRow = rows().find((e) => e.textContent.includes('vps'));
  ok(fold && !fold.attrs.open && fold.all().find((e) => e.tagName === 'SUMMARY')?.textContent === 'Revoked (1)' && fold.contains(vpsRow) && vpsRow.tagName === 'DIV' && fold.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Enrol again'),
    `Agents: revoked folded under a closed "Revoked (1)"; its row not tappable, Enrol again beside it (${fold?.textContent})`);
  await fold.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Enrol again').click(); await settle(); await poll();
  ok(h1() === 'Enrol an agent' && kit(root).field('Agent name')?.value === 'vps' && btn('Make a code'), 'Enrol again: the enrol screen, its name filled in');
  await btn('Make a code').click(); await settle(); await poll();
  const again2 = calls.filter(([, p]) => p === '/api/agents/enrol-code').at(-1)?.[2];
  ok(again2?.name === 'vps' && h1() === 'Code for vps' && W_.workers.at(-1).worker !== 1, `Enrol again → POST /api/agents/enrol-code {name: vps}: a new code, a new worker (${JSON.stringify(again2)})`);
  W_.workers.pop(); await sandbox.ui.go('agents'); await settle(); await poll();
  await tabBtn('chats').click(); await settle(); await poll();
  const chatRow = (n) => root.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-chat']?.startsWith(`did:sigelo:z${n}`));
  ok(chatRow('ana')?.textContent.includes('Agent') && chatRow('bo')?.textContent.includes('2 new messages') && !chatRow('bo').textContent.includes('secret') && chatRow('bo').all().some((e) => e.className === 'count' && e.textContent === '2') && chatRow('cy'),
    'Chats: a row per contact; my agent marked Agent; a friend\'s row a count only (2 new messages, the text not shown)');
  {
    // Busy marks (UI-API.md): my agent works on a turn: the small wheel and "working…" on its row, one wheel in its chat; no count.
    const ana = G_.mine.find((c) => c.name === 'ana'), spins = (e) => e?.all().some((x) => x.className === 'spin') === true, counts = () => root.all().filter((e) => e.className === 'count').length;
    const n0 = counts();
    ana.busy = true; await poll();
    ok(chatRow('ana')?.textContent.includes('working…') && spins(chatRow('ana')) && counts() === n0, `busy: my agent's row shows the wheel and "working…", no count (${chatRow('ana')?.textContent})`);
    await sandbox.ui.go('chat', ana.did); await settle(); await poll();
    const wheel = () => root.all().filter((e) => e.className === 'msg in busy');
    ok(wheel().length === 1 && wheel()[0].attrs['aria-label'] === 'Working' && wheel()[0].attrs.role === 'status' && spins(wheel()[0]), 'busy: its chat shows one wheel after the thread (role status, "Working")');
    ana.busy = false; await poll(); await poll();
    ok(wheel().length === 0, 'busy off: the wheel goes');
    await back();
  }
  {
    // The busy count (UI-API.md "Busy marks": busy_n): more than one agent → their number beside the wheel.
    const ana = G_.mine.find((c) => c.name === 'ana'), nOf = (e) => e?.all().find((x) => x.className === 'busyn')?.textContent;
    ana.busy = true; ana.busy_n = 3; await poll();
    ok(nOf(chatRow('ana')) === '3' && chatRow('ana').textContent.includes('working…'), `busy count: 3 agents → "3" beside the wheel on the row (${chatRow('ana')?.textContent})`);
    await sandbox.ui.go('chat', ana.did); await settle(); await poll();
    const wh = () => root.all().find((e) => e.className === 'msg in busy');
    ok(nOf(wh()) === '3' && wh().attrs['aria-label'] === 'Working: 3 agents' && root.all().filter((e) => e.className === 'msg in busy').length === 1, 'busy count: the chat\'s one wheel with "3", said "Working: 3 agents"');
    ana.busy_n = 1; await poll();
    ok(wh() && nOf(wh()) === undefined && wh().attrs['aria-label'] === 'Working', 'busy count: one agent → no number');
    ana.busy = false; ana.busy_n = 0; await poll(); await back();
  }
  {
    // UX review 1 (mockup 01) put a gear in the header of my own agent's chat; it opened the same page as the name, so it is
    // gone (2026-12-03): the name alone opens the agent page; no chat has a gear.
    const ana = G_.mine.find((c) => c.name === 'ana'), bo = G_.contacts.find((c) => c.name === 'bo'), scr = () => root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
    const gear = () => root.all().find((e) => e.tagName === 'HEADER')?.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Agent settings');
    await sandbox.ui.go('chat', ana.did); await settle(); await poll();
    ok(!gear() && !ana.host, 'gear: none in the header of my own agent\'s chat');
    await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
    ok(scr() === AGENT_PAGE, `gear: the name opens the agent page (${scr()})`);
    await back(); await back();
    await sandbox.ui.go('chat', bo.did); await settle(); await poll();
    ok(!gear(), 'gear: none in a person\'s chat');
    await back();
  }
  {
    // UX review 2 (mockup 02): before its host said what can be set, the agent page shows the rows grayed, "Not known yet",
    // "Asking its computer…"; after 15 s why, Ask again (POST /api/host/ask) and Message; a backend that cannot ask: re-read, said.
    const ana = G_.mine.find((c) => c.name === 'ana');
    routes['POST /api/host/ask'] = (b) => ({ did: b.contact, status: 'sent' });
    await sandbox.ui.go(AGENT_PAGE, ana.did); await settle(); await poll();
    const grey = () => root.all().filter((e) => e.attrs['data-not-known'] === '' && e.className === 'list off');
    const greyText = grey().map((e) => e.textContent).join('|');
    ok(grey().length === 2 && greyText === 'ModelNot known yetEffortNot known yetPermissionsNot known yet|Work folderNot known yetLoginNot known yetNew sessionNot known yet' && has('Asking its computer…') && !btn('Ask again'),
      `waiting: Model, Effort, Permissions and the session's rows grayed, "Not known yet"; "Asking its computer…"; no Ask again before 15 s (${greyText})`);
    vm.runInContext('globalThis.__now = Date.now; Date.now = () => globalThis.__now() + 16000;', sandbox); await poll();
    ok(has('No answer after 15 s. It may be busy or asleep; this page fills in by itself when it answers.') && btn('Ask again') && btn('Message ana'), 'waiting: after 15 s, why, Ask again and Message ana');
    await btn('Ask again').click(); await settle();
    ok(JSON.stringify(calls.filter(([, p]) => p === '/api/host/ask').at(-1)?.[2]) === JSON.stringify({ contact: ana.did }) && !btn('Ask again') && has('Asking its computer…'), 'waiting: Ask again → POST /api/host/ask {contact}; asking again, the 15 s anew');
    vm.runInContext('Date.now = () => globalThis.__now() + 40000;', sandbox); await poll();
    delete routes['POST /api/host/ask'];
    await btn('Ask again').click(); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-still-waiting'] === '')?.textContent === 'Still waiting; it answers when its computer is on.', 'waiting: a backend that cannot ask → read again, "Still waiting; it answers when its computer is on."');
    {
      // UX review B: online (its presence) 60 s on this page and still no capability message → it runs without a host: one line
      // in place of "Not known yet", no Session card; the moment its caps come, the settings; presence not known: still asking.
      const hl = () => root.all().find((e) => e.attrs['data-hostless'] === ''), secsB = () => root.all().filter((e) => e.className === 'sec').map((e) => e.textContent);
      ok(!hl() && has('Not known yet'), 'never reports: at 40 s online, still asking (Not known yet)');
      vm.runInContext('Date.now = () => globalThis.__now() + 61000;', sandbox); await poll();
      ok(hl()?.textContent === 'This agent runs without a host, so it has no settings here.' && !has('Not known yet') && !has('Asking its computer') && secsB().includes('Settings') && !secsB().includes('Session') && !has('Work folder'),
        `never reports: online 60 s with no caps → "This agent runs without a host, so it has no settings here", no Session card (${secsB()})`);
      ana.host = { at: now(), fields: [{ key: 'model', value: 'opus', options: [{ value: 'opus', label: 'Opus' }] }] }; await poll();
      ok(!hl() && root.all().some((e) => e.attrs['data-field'] === 'model'), 'never reports: its caps arrive → the settings at once');
      delete ana.host; await poll();
      ok(hl(), 'never reports: no caps again → the line again');
      const on = ana.online; ana.online = null; await poll();
      ok(!hl() && has('Asking its computer…') && has('Not known yet'), 'never reports: presence not known → "Asking its computer…", never the line');
      ana.online = on; await poll();
    }
    vm.runInContext('Date.now = globalThis.__now;', sandbox);
    ana.host = { at: now(), fields: [{ key: 'model', value: 'opus', options: [{ value: 'opus', label: 'Opus' }] }] }; await poll();
    ok(grey().length === 0 && !has('Not known yet') && !has('Asking its computer'), 'waiting: its settings arrive → the page fills in by itself');
    delete ana.host; routes['POST /api/host/ask'] = (b) => ({ did: b.contact, status: 'sent' });
    await back();
  }
  {
    // UX review 3 (mockup 03): one agent page. Chat settings of an own agent is its page: Settings (a row per field, a sheet of
    // its choices), its messages and alerts (the trust, Notifications, Sees when I'm online), About; no Can call me.
    const ana = G_.mine.find((c) => c.name === 'ana'), scr = () => root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
    const fieldRow = (k) => root.all().find((e) => e.attrs['data-field'] === k), secs = () => root.all().filter((e) => e.className === 'sec').map((e) => e.textContent);
    await sandbox.ui.go('chat-info', ana.did); await settle(); await poll(); await settle();
    ok(scr() === 'agent' && h1() === 'ana' && has('Not known yet'), `one page: Chat settings of my own agent is its page (${scr()}, ${h1()})`);
    const trustOwn = aria('Works for me', 'INPUT');
    ok(secs().includes('Its messages and alerts') && trustOwn?.checked === true && aria('Reads the web', 'INPUT') && notifRow()?.attrs['data-notif'] === 'on' && !aria('Mute', 'INPUT') && aria('Sees when I\'m online', 'INPUT') && !has('Can call me') && !has('Show them') && !has('What it may do'),
      `one page, its messages and alerts: the trust (Works for me, checked; Reads the web), Notifications (On), Sees when I'm online; no Can call me (${secs()})`);
    ana.host = { at: now(), fields: [{ key: 'model', value: '', options: [{ value: '', label: 'Default' }, { value: 'small', label: 'Small' }] }, { key: 'effort', value: '', options: [], off: 'This model has no effort levels' },
      { key: 'permissionMode', value: 'default', options: [{ value: 'default', label: 'Ask first' }, { value: 'auto', label: 'Auto (a classifier decides)' }] },
      { key: 'progress', value: 'on', options: [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }] }] };
    await poll();
    ok(fieldRow('model')?.textContent === 'ModelDefault' && fieldRow('model').tagName === 'BUTTON' && fieldRow('permissionMode')?.textContent === 'PermissionsAsk first' && has('Changes apply from its next turn.') && !has('Not known yet'),
      `one page, Settings: a row per field, its value in the agent's words (${fieldRow('model')?.textContent}, ${fieldRow('permissionMode')?.textContent})`);
    ok(fieldRow('effort')?.tagName === 'DIV' && fieldRow('effort').className.includes('dim') && fieldRow('effort').textContent === 'EffortDefaultThis model has no effort levels', 'one page: a field it cannot set: grayed, no tap, its value and one line why');
    { const modeWas = sandbox.sigeloLocal.mode; sandbox.sigeloLocal.mode = () => ({ kind: 'remote' }); await poll();
      ok(!fieldRow('model') && !has('Not known yet'), 'one page: no settings on a phone controlling a computer\'s page (POST /api/host/set is never remote)');
      sandbox.sigeloLocal.mode = modeWas; await poll(); }
    { const tierWas = ana.tier, oursWas = ana.ours; Object.assign(ana, { tier: 'friend', ours: false }); await poll(); await settle(); await poll();
      ok(scr() === 'chat-info' && h1() === 'Chat settings' && !fieldRow('model'), `one page: an agent not mine has Chat settings, no settings (a friend's caps set nothing) (${scr()})`);
      Object.assign(ana, { tier: tierWas, ours: oursWas }); await poll(); await settle(); await poll(); }
    ok(scr() === 'agent', 'one page: mine again → its page');
    await fieldRow('model').click(); await settle();
    const radio = (t) => sheet()?.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.attrs['aria-label'] === t);
    ok(sh1() === 'Model' && radio('Default')?.checked === true && radio('Small') && sheet().textContent.includes('Changes apply from its next turn.'), 'one page: Model → a sheet of its choices, the one in use chosen');
    const small = radio('Small'); small.checked = true; fire(small, 'change'); await settle(); await poll(); await settle();
    const sent = calls.filter(([, p]) => p === '/api/host/set').at(-1)?.[2];
    ok(sent?.contact === ana.did && sent.key === 'model' && sent.value === 'small' && !sheet() && fieldRow('model')?.textContent === 'ModelDefault · next turn: Small',
      `one page: a choice → POST /api/host/set {contact, key, value}; "next turn: Small" on the row, no chat message (${JSON.stringify(sent)}, ${fieldRow('model')?.textContent})`);
    { await fieldRow('progress').click(); await settle();
      const offR = radio('Off'); const shown = sh1() === 'Progress lines' && radio('On')?.checked === true; offR.checked = true; fire(offR, 'change'); await settle(); await poll(); await settle();
      const ps = calls.filter(([, p]) => p === '/api/host/set').at(-1)?.[2];
      ok(shown && ps?.key === 'progress' && ps.value === 'off' && fieldRow('progress')?.textContent === 'Progress linesOn · next turn: Off',
        `one page: the progress field renders as any other row (Progress lines), its sheet sets it (${JSON.stringify(ps)}, ${fieldRow('progress')?.textContent})`); }
    ok(root.all().find((e) => e.attrs['data-agent-line'] === '')?.textContent === '● Online · Default', `one page: the head says online and how it works (${root.all().find((e) => e.attrs['data-agent-line'] === '')?.textContent})`);
    ana.host.note = 'Model not changed: no answer within 15 s'; await poll();
    ok(root.all().some((e) => e.attrs['data-host-note'] === '' && e.textContent === 'Model not changed: no answer within 15 s'), 'one page: the agent\'s note shown in place');
    delete ana.host; await back();
  }
  {
    // The Session card: the work folder (a sheet that browses its computer's folders),
    // the login (four states and a sheet: the link, the code), New session (a confirm); its computer offline: grayed, "Changes wait for it".
    const ana = G_.mine.find((c) => c.name === 'ana'), HOME = '/home/op', P = `${HOME}/projects`, wasOnline = ana.online;
    const lastCall = (p) => calls.filter(([, x]) => x === p).at(-1)?.[2];
    const rowOf = (k) => root.all().find((e) => e.attrs['data-row'] === k), loginOf = () => root.all().find((e) => e.attrs['data-login'] !== undefined);
    const inSheet = () => sheet()?.all() ?? [], sbtn = (t) => inSheet().find((e) => e.tagName === 'BUTTON' && e.textContent === t), shas = (t) => sheet()?.textContent.includes(t) === true;
    ana.online = true;
    ana.host = { at: now(), fields: [{ key: 'model', value: 'opus', options: [{ value: '', label: 'Default' }, { value: 'opus', label: 'Opus' }] }, { key: 'effort', value: 'high', options: [{ value: 'high', label: 'High' }] },
      { key: 'permissionMode', value: 'default', options: [{ value: 'default', label: 'Ask first' }] }],
      session: { folder: `${P}/shop-site`, home: HOME, root: HOME, started: now() - (2 * 3600 + 14 * 60 + 5), resumed: false, login: { state: 'signed_in', account: 'you@example.org', here: true } } };
    await sandbox.ui.go('host-settings', ana.did); await settle(); await poll();
    const fieldRow = (k) => root.all().find((e) => e.attrs['data-field'] === k);
    ok(h1() === 'ana' && root.all().find((e) => e.attrs['data-host-online'] === 'yes')?.textContent === 'Its computer is online'
      && root.all().filter((e) => e.className === 'sec').map((e) => e.textContent).slice(0, 2).join() === 'Settings,Session' && has('Changes apply from its next turn.') && fieldRow('model')?.textContent === 'ModelOpus'
      && root.all().find((e) => e.attrs['data-agent-line'] === '')?.textContent === '● Online · Opus, high effort',
      'session card: the agent page (Agent settings of before): "Its computer is online", Settings (the rows), then Session; the head "Online · Opus, high effort"');
    ok(rowOf('folder')?.textContent === 'Work folder~/projects/shop-site' && rowOf('folder').tagName === 'BUTTON' && loginOf()?.textContent === 'LoginSigned in as you@example.orgSign in again'
      && rowOf('new')?.textContent === 'New sessionThis one started 2 h 14 min ago' && rowOf('new').className.includes('danger') && !has('cwd'),
      `session card: Work folder (~ for its home), Login (signed in as the account, Sign in again), New session (red, its age); no "cwd" (${rowOf('new')?.textContent})`);
    {
      // An ACP agent's caps: its own option (a key with its label) and its words for the three; now: a change applies at once.
      const was = ana.host.fields;
      ana.host.now = true;
      ana.host.fields = [{ key: 'model', label: 'Model', value: 'big', options: [{ value: 'small', label: 'Small' }, { value: 'big', label: 'Big' }] }, { key: 'effort', label: 'Thinking', value: 'low', options: [{ value: 'low', label: 'Low' }], next: 'low' },
        { key: 'style', label: 'Style', value: 'terse', options: [{ value: 'terse', label: 'Terse' }, { value: 'chatty', label: 'Chatty' }], next: 'chatty' }];
      await poll();
      ok(fieldRow('style')?.textContent === 'StyleTerse · changing to: Chatty' && fieldRow('effort')?.textContent.startsWith('ThinkingLow') && has('Changes apply at once.') && !has('Changes apply from its next turn.'),
        `ACP caps: an extra field under its label, the agent's label for a known key, "Changes apply at once." (${fieldRow('style')?.textContent})`);
      // Whether the agent runs (caps agent): its page says it; failed in a warning card.
      const stOf = () => root.all().find((e) => e.attrs['data-agent-state'] !== undefined);
      ana.host.agent = { state: 'ready', name: 'Hermes', version: '0.4', since: now() - 125 }; await poll();
      const r1 = stOf()?.textContent;
      ana.host.agent = { state: 'starting', since: now() }; await poll();
      const r2 = stOf()?.textContent;
      ana.host.agent = { state: 'failed', why: 'no hermes command on this machine\'s PATH', since: now() }; await poll();
      ok(r1 === 'Hermes 0.4 · ready since 2 min' && r2 === 'starting…' && stOf()?.textContent === 'Not starting: no hermes command on this machine\'s PATH' && stOf().className.includes('warn'),
        `agent state: "Hermes 0.4 · ready since 2 min", "starting…", "Not starting: <why>" in a warning card (${JSON.stringify([r1, r2, stOf()?.textContent])})`);
      await sandbox.ui.go('chat', ana.did); await settle(); await poll();
      const sub = () => root.all().find((e) => e.tagName === 'SMALL' && e.attrs['data-kind'] !== undefined)?.textContent;
      const s1 = sub();
      ana.host.agent = { state: 'ready', since: now() }; await poll();
      ok(s1?.endsWith(' · online · agent not starting') && sub()?.endsWith(' · online · ready'), `agent state: the chat header "online · ready", "online · agent not starting" (${JSON.stringify([s1, sub()])})`);
      await back();
      delete ana.host.agent; delete ana.host.now; ana.host.fields = was; await poll();
    }
    // The four login states and an ACP agent's.
    const loginAs = async (l) => { ana.host.session.login = l; await poll(); return [loginOf()?.textContent, loginOf()?.all().find((e) => e.tagName === 'BUTTON')?.className ?? null]; };
    const ls = [await loginAs({ state: 'signed_out', here: true }), await loginAs({ state: 'unknown', here: true }), await loginAs({ state: 'signing_in', here: true }), await loginAs({ state: 'unknown', here: false })];
    ok(JSON.stringify(ls) === JSON.stringify([['LoginNot signed in: it cannot answerSign in', 'btn pri'], ['LoginNot known: its computer has not saidSign in', 'btn'], ['LoginSigning in: waiting for your codeEnter the code', 'btn pri'], ['LoginSigns in on its own computer', null]]),
      `session card, login: not signed in (red, Sign in), not known (Sign in), signing in (Enter the code), an agent that signs in on its own computer (no button) (${JSON.stringify(ls)})`);
    await loginAs({ state: 'signed_in', account: 'you@example.org', here: true });

    // The work folder sheet.
    await rowOf('folder').click(); await settle();
    ok(sh1() === 'Work folder' && shas('Folders on its computer') && JSON.stringify(lastCall('/api/host/dirs')) === JSON.stringify({ contact: ana.did, path: '' })
      && shas('Asking its computer…') && inSheet().filter((e) => e.className === 'skel').length === 4 && sbtn('Use this folder')?.disabled === true && !shas('Ask again'),
      `folder sheet: asks its computer (POST /api/host/dirs, path "": its folder in use); waiting: skeleton rows, "Asking its computer…", Use this folder off (${JSON.stringify(lastCall('/api/host/dirs'))})`);
    vm.runInContext('globalThis.__now = Date.now; Date.now = () => globalThis.__now() + 16000;', sandbox); await poll();
    ok(shas('No answer after 15 s: it may be busy or asleep.') && sbtn('Ask again'), 'folder sheet: no answer after 15 s → why, and Ask again');
    vm.runInContext('Date.now = globalThis.__now;', sandbox);
    await sbtn('Ask again').click(); await settle();
    const q = `q${sandbox.dirsN}`;
    ana.host.dirs = { id: q, path: `${P}/shop-site`, parent: P, root: HOME, dirs: ['src'], hidden: 0, more: 0, at: now() }; await poll();
    ok(inSheet().find((e) => e.attrs['data-path'] === '')?.textContent === '~/projects/shop-site' && inSheet().some((e) => e.attrs['data-dir'] === 'src') && sbtn('Use ~/projects/shop-site')?.disabled === false
      && aria('Up', 'BUTTON')?.disabled === false && !shas('Asking its computer'), 'folder sheet: the answer to the last ask: the path (~), its folders, Up, "Use ~/projects/shop-site"');
    await aria('Up', 'BUTTON').click(); await settle();
    ok(JSON.stringify(lastCall('/api/host/dirs')) === JSON.stringify({ contact: ana.did, path: P }) && shas('Asking its computer…') && inSheet().find((e) => e.attrs['data-path'] === '')?.textContent === '~/projects',
      'folder sheet: Up → asks for the parent; waiting again, the path it asked for shown');
    ana.host.dirs = { id: `q${sandbox.dirsN}`, path: P, parent: HOME, root: HOME, dirs: ['shop-site', 'client-mockups', 'sigelo-notes', 'scratch', 'old-2025'], hidden: 2, more: 0, at: now() }; await poll();
    const dirRow = (n) => inSheet().find((e) => e.attrs['data-dir'] === n);
    ok(inSheet().filter((e) => e.attrs['data-dir'] !== undefined).length === 5 && dirRow('shop-site').textContent === 'shop-siteIn use now' && dirRow('scratch').textContent === 'scratch'
      && shas('2 hidden folders not shown') && sbtn('Use ~/projects'), 'folder sheet (panel 1): the children, "In use now" on the folder in use, "2 hidden folders not shown", Use ~/projects');
    await dirRow('client-mockups').click(); await settle();
    ok(JSON.stringify(lastCall('/api/host/dirs')) === JSON.stringify({ contact: ana.did, path: P, into: 'client-mockups' }), 'folder sheet: a child → asked by its name (into), never a path made here');
    ana.host.dirs = { id: `q${sandbox.dirsN}`, root: HOME, error: 'symlink_out', detail: 'it is a link that leads outside /home/op', at: now() }; await poll();
    ok(shas('It cannot open that folder: it is a link that leads outside /home/op.') && sbtn('Use this folder')?.disabled === true, 'folder sheet: a refusal said in its words; Use off');
    await sbtn('Back to its folder').click(); await settle();
    ana.host.dirs = { id: `q${sandbox.dirsN}`, path: `${P}/client-mockups`, parent: P, root: HOME, dirs: [], hidden: 0, more: 0, at: now() }; await poll();
    ok(shas('No folders in here.') && shas('Starts a new session there. This chat stays.'), 'folder sheet: an empty folder said; the foot says what Use does');
    void sbtn('Use ~/projects/client-mockups').click(); await settle();
    ok(sh1() === 'Start a new session there?' && shas('ana forgets this conversation and starts in ~/projects/client-mockups. Your chat here, the model, effort and login stay.'),
      'folder → the confirm: what is lost (this conversation), what stays');
    await sbtn('Start new session').click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/host/session')) === JSON.stringify({ contact: ana.did, do: 'folder', path: `${P}/client-mockups` }) && !sheet(), `…Start new session → POST /api/host/session {do: folder, path} (${JSON.stringify(lastCall('/api/host/session'))})`);
    ana.host.session_ev = { event: 'refused', why: 'folder', reason: 'outside', detail: 'only folders inside /home/op can be used', at: now() }; await poll();
    ok(root.all().find((e) => e.attrs['data-session-note'] === '')?.textContent === 'Not changed: only folders inside /home/op can be used.', 'session card: a refusal from its computer said under the card');
    delete ana.host.session_ev;

    // The login sheet (panel 3). UX review C: the agent page lets screenshots through; the login sheet (its code) keeps them out.
    const secWas = sandbox.sigeloLocal.secure, secC = []; sandbox.sigeloLocal.secure = async (on) => { secC.push(on); };
    await poll();
    ok(secC.length === 0, 'screenshots: the agent page sets no FLAG_SECURE (UX review C)');
    await loginOf().all().find((e) => e.tagName === 'BUTTON').click(); await settle();
    ok(secC.join() === 'true', `screenshots: its login sheet (a code is pasted there) sets FLAG_SECURE (${secC})`);
    ok(sh1() === 'Sign in again' && shas('It runs the sign-in on its computer.') && JSON.stringify(lastCall('/api/host/login')) === JSON.stringify({ contact: ana.did, do: 'start' }) && shas('Asking its computer…'),
      'login sheet: Sign in again → POST /api/host/login {do: start}; waiting for the link');
    const URL_ = 'https://login.example/oauth/authorize?code=true&client_id=x&state=abc';
    ana.host.login_ev = { state: 'link', url: URL_, at: now() }; ana.host.session.login = { state: 'signing_in', here: true }; await poll();
    const link = inSheet().find((e) => e.tagName === 'A' && e.attrs.href === URL_);
    ok(shas('Open the sign-in page') && inSheet().find((e) => e.attrs['data-url'] === '')?.textContent === URL_ && link?.textContent === 'Open again' && link.attrs.target === '_blank' && sbtn('Copy link')
      && aria('The code it shows', 'INPUT') && sbtn('Send code') && sbtn('Cancel sign-in') && shas('Paste the code it shows') && shas('Your messages wait until it works.'),
      'login sheet: step 1 the link (Open again, Copy link), step 2 the code box, Send code, Cancel sign-in');
    await sbtn('Copy link').click(); await settle();
    ok(sandbox.copied === URL_, 'login sheet: Copy link copies the link');
    aria('The code it shows', 'INPUT').value = ' k7Qm2xAB#Pz91abcd '; await sbtn('Send code').click(); await settle();
    ok(JSON.stringify(lastCall('/api/host/login')) === JSON.stringify({ contact: ana.did, do: 'code', code: ' k7Qm2xAB#Pz91abcd ' }), 'login sheet: Send code → POST /api/host/login {do: code, code}');
    ana.host.login_ev = { state: 'bad_code', at: now() }; await poll();
    ok(shas('That is not the code the sign-in page shows') && sbtn('Send code'), 'login sheet: a code that is not one said, the box again');
    ana.host.login_ev = { state: 'code_sent', at: now() }; await poll();
    ok(shas('Code sent. Checking it…') && !sbtn('Send code'), 'login sheet: the code sent: checking');
    ana.host.login_ev = { state: 'done', account: 'new@example.org', at: now() }; ana.host.session.login = { state: 'signed_in', account: 'new@example.org', here: true }; await poll();
    ok(shas('✓ Signed in as new@example.org') && sbtn('Done'), 'login sheet: done: signed in as the account');
    await sbtn('Done').click(); await settle(); await poll();
    ok(!sheet() && loginOf()?.textContent === 'LoginSigned in as new@example.orgSign in again', 'login row: the new account');
    ok(secC.at(-1) === false, `screenshots: the login sheet closed → FLAG_SECURE off again on the agent page (${secC})`);
    if (secWas === undefined) delete sandbox.sigeloLocal.secure; else sandbox.sigeloLocal.secure = secWas;
    await loginOf().all().find((e) => e.tagName === 'BUTTON').click(); await settle();
    delete ana.host.login_ev; await poll();
    await sbtn('Cancel sign-in').click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/host/login')) === JSON.stringify({ contact: ana.did, do: 'cancel' }) && !sheet(), 'login sheet: Cancel sign-in → POST /api/host/login {do: cancel}, closed');

    // New session (panel 4).
    await rowOf('new').click(); await settle();
    ok(sh1() === 'Start a new session?' && shas('ana forgets this conversation. Your chat here, the model, effort, work folder and login all stay.') && shas('Not while it works: it waits until idle.')
      && sbtn('Start new session')?.className === 'btn danger' && sbtn('Cancel'), 'New session: the confirm names what is lost and what stays, and that it waits while it works');
    await sbtn('Start new session').click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/host/session')) === JSON.stringify({ contact: ana.did, do: 'new' }), 'New session → POST /api/host/session {do: new}');
    ana.host.session.waits = 'new'; await poll();
    ok(rowOf('new')?.textContent === 'New sessionWaits until it is idle', 'New session: while a turn runs, the row says it waits');
    delete ana.host.session.waits;

    // Its computer offline (panel 5): grayed, the last known values, "Changes wait for it".
    ana.online = false; ana.last_seen = now() - 14 * 60; await poll();
    ok(root.all().find((e) => e.attrs['data-host-online'] === 'no')?.textContent === 'Its computer is offline · seen 14 min ago' && root.all().find((e) => e.attrs['data-offline'] === '')?.textContent === 'Last known values. Changes wait for it.'
      && fieldRow('model')?.tagName === 'DIV' && fieldRow('model').textContent === 'ModelOpus' && rowOf('folder')?.tagName === 'DIV' && rowOf('new')?.tagName === 'DIV'
      && loginOf().all().find((e) => e.tagName === 'BUTTON')?.disabled === true && root.all().find((e) => e.attrs['data-session'] === '')?.className.includes('off') && rowOf('folder').textContent === 'Work folder~/projects/shop-site',
      'offline: "Its computer is offline · seen 14 min ago", "Last known values. Changes wait for it.", every control grayed with its last value');
    ana.online = wasOnline; delete ana.last_seen; delete ana.host;
    await back();
  }
  {
    // Chat commands (UI-API.md "Agent settings": commands): "/" at the start of the box lists the agent's, filtered as typed;
    // a tap puts "/name " in the box; nothing without them, nothing for a "/" later in the text.
    const ana = G_.mine.find((c) => c.name === 'ana'), cmdBtns = () => root.all().filter((e) => e.className === 'cmd'), list = () => root.all().find((e) => e.className === 'cmds');
    await sandbox.ui.go('chat', ana.did); await settle(); await poll();
    const text = aria('Message', 'TEXTAREA');
    text.value = '/'; fire(text, 'input'); await settle();
    ok(list()?.hidden === true && cmdBtns().length === 0, 'chat commands: "/" with no commands from the agent → no list');
    ok(!root.all().some((e) => e.attrs['aria-label'] === 'Commands' && e.tagName === 'BUTTON'), '"/" button: none before the agent said its commands');
    ana.host = { at: now(), fields: [], commands: [{ name: 'compact', args: '[focus]', help: 'summarise the conversation so far' }, { name: 'clear', help: 'a new conversation' }, { name: 'status', help: 'model, effort, folder' }] };
    await poll();
    // UX review 4 (mockup 04): a "/" beside "+" lists every command, one line each; the first time, one line under the box.
    const slashBtn = () => root.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Commands'), hintEl = () => root.all().find((e) => e.attrs['data-cmd-hint'] === '');
    ok(slashBtn()?.textContent === '/' && slashBtn().className === 'ib slash' && hintEl()?.hidden === false && hintEl().textContent === 'ana takes commands: tap / to see them' && list().hidden,
      `"/" button: beside "+" once my agent said its commands; the first time, "ana takes commands: tap / to see them" under the box (${hintEl()?.textContent})`);
    await slashBtn().click(); await settle();
    ok(!list().hidden && list().all().find((e) => e.className === 'cmdhead')?.textContent === 'Commands ana takes' && cmdBtns().length === 3 && cmdBtns()[2].textContent === '/statusmodel, effort, folder' && hintEl().hidden === true,
      '"/" button: the full list under "Commands ana takes", each with its one line; the hint gone once it was used');
    await slashBtn().click(); await settle();
    ok(list().hidden, '"/" button: a second tap closes the list');
    await poll();
    ok(hintEl().hidden === true, '"/" hint: not shown again');
    text.value = '/'; fire(text, 'input'); await settle();
    ok(!list().hidden && cmdBtns().map((e) => e.textContent).join('|') === '/compact [focus]summarise the conversation so far|/cleara new conversation|/statusmodel, effort, folder',
      `chat commands: "/" lists the agent's commands, each with what it takes and one line (${cmdBtns().map((e) => e.textContent).join('|')})`);
    text.value = '/c'; fire(text, 'input'); await settle();
    ok(cmdBtns().length === 2 && cmdBtns()[0].textContent.startsWith('/compact') && cmdBtns()[1].textContent.startsWith('/clear'), 'chat commands: "/c" → the two starting with c');
    await cmdBtns()[0].click(); await settle();
    ok(text.value === '/compact ' && list().hidden, `chat commands: a tap → "/compact " in the box (it takes an argument), the list gone (${JSON.stringify(text.value)})`);
    text.value = 'see /c'; fire(text, 'input'); await settle();
    ok(list().hidden, 'chat commands: a "/" later in the text → no list');
    text.value = '/st'; fire(text, 'input'); await settle();
    await cmdBtns()[0].click(); await settle();
    ok(text.value === '/status', 'chat commands: one without an argument → "/status", no space');
    const sendWas = routes['POST /api/send'];
    routes['POST /api/send'] = (b) => ({ n: 97, at: now(), kind: 'out', did: b.to, id: 'x', text: b.text, status: 'sent' });
    await aria('Send', 'BUTTON').click(); await settle();
    if (sendWas) routes['POST /api/send'] = sendWas; else delete routes['POST /api/send'];
    ok(calls.some(([, p, b]) => p === '/api/send' && b.to === ana.did && b.text === '/status') && text.value === '', 'chat commands: Send → POST /api/send with the text as typed (the host reads it)');
    { const bo = G_.contacts.find((c) => c.name === 'bo'); bo.host = { at: now(), fields: [], commands: [{ name: 'status', help: 'x' }] };
      await sandbox.ui.go('chat', bo.did); await settle(); await poll();
      ok(!root.all().some((e) => e.attrs['aria-label'] === 'Commands' && e.tagName === 'BUTTON'), '"/" button: none in a chat that is not my agent\'s'); delete bo.host; await back(); }
    delete ana.host; await poll(); await back();
  }
  await chatRow('bo').click(); await settle(); await poll();
  ok(root.all().some((e) => e.className === 'who' && e.textContent.includes('bo') && e.textContent.includes('last seen 5 min ago')) && aria('Message', 'TEXTAREA') && aria('Send', 'BUTTON') && aria('Attach', 'BUTTON') && !btn('Pay'),
    'a chat: the name and "last seen 5 min ago" in the top bar; the composer (Attach, Message, Send); no Pay with the Wallet off');
  // The bar: Back, the name (its avatar inside the one control), Search this chat (0.1.20), Pay with the Wallet on; nothing else to tap.
  const barTaps = () => root.all().find((e) => e.tagName === 'HEADER').all().filter((e) => e.tagName === 'BUTTON');
  const bar0 = barTaps().map((e) => e.className);
  SET.wallet = true; await poll();
  const bar1 = barTaps().map((e) => e.attrs['aria-label'] ?? e.textContent.slice(0, 2));
  ok(bar0.length === 3 && bar0[1] === 'who' && bar1.length === 4 && bar1[2] === 'Search this chat' && btn('Pay') && barTaps()[1].all().some((e) => /^av/.test(e.className)),
    `a chat's bar: Back, the name (the avatar in it), Search this chat; Pay only with the Wallet on (${JSON.stringify([bar0, bar1])})`);
  SET.wallet = false; await poll();
  ok(!btn('Pay'), 'the Wallet off again: no Pay');
  await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
  const seesMe = aria('Sees when I\'m online', 'INPUT');
  ok(h1() === 'Chat settings' && seesMe && seesMe.checked === false && !has('Their messages') && !has('Show them') && !has('Just a count') && !has('What it may do') && notifRow()?.textContent === 'NotificationsOn: sound and banner' && !aria('Mute', 'INPUT') && btn('Block bo…'),
    'Chat settings, a person: no tier; Notifications, "On: sound and banner" (no Mute switch); Sees when I\'m online off (deny), Block');
  seesMe.checked = true; fire(seesMe, 'change'); await settle();
  ok(calls.some(([m, p, b]) => p === '/api/presence' && b.contact === G_.contacts[0].did && b.allow === true), 'Sees when I\'m online on → POST /api/presence {contact, allow: true}');
  {
    // UX review 9: every refusal in plain words. Each code ui.js tests and apps/contact/page.mjs refuses with has a sentence in
    // ui.js's SAY table; a refusal shown never carries its code or an identity string; "Copy details" copies the technical text.
    const src = readFileSync(join(HERE, '..', 'agent', 'ui.js'), 'utf8'), pg = readFileSync(join(HERE, '..', 'contact', 'page.mjs'), 'utf8');
    const say = src.slice(src.indexOf('  const SAY = {'), src.indexOf('  const DID_RE'));
    const codes = [...new Set([...[...src.matchAll(/check [!=]== '([a-z_]+)'/g)].map((m) => m[1]), ...[...pg.matchAll(/refuse\(\d+, '([a-z_]+)'/g)].map((m) => m[1])])];
    const missing = codes.filter((c) => !new RegExp(`\\n    ${c}: `).test(say) && c !== 'pow_confirm');
    ok(codes.length > 50 && missing.length === 0, `errors: every code of ui.js and page.mjs has its sentence in SAY (${codes.length} codes; missing: ${missing})`);
    const DIDX = 'did:sigelo:zQ7hYx9rF4nWaV8Hs000000000000000000000000';
    const was = routes['POST /api/notify'], shown = [];
    // (seat_elsewhere: said by the tabs' seat banner, not here; pow_confirm: a question, not a refusal.)
    for (const check of codes.filter((c) => c !== 'pow_confirm' && c !== 'seat_elsewhere')) {
      routes['POST /api/notify'] = () => ({ __error: { check, message: `${check}: ${DIDX} is open in another window or tab of this app` } });
      await notifPick('quiet');
      const t = root.all().filter((e) => e.className === 'err' || e.attrs['data-busy'] === '').map((e) => e.textContent).join(' ');
      shown.push([check, t]);
    }
    routes['POST /api/notify'] = was;
    const bad = shown.filter(([c, t]) => !t || t.includes('did:') || t.includes(`${c}:`) || /\b[a-z]+_[a-z_]+\b/.test(t));
    ok(bad.length === 0, `errors: no refusal shown with its code or an identity string, every one said (${bad.map(([c, t]) => `${c} → ${t}`).slice(0, 4).join(' | ')})`);
    ok(shown.find(([c]) => c === 'not_contact')?.[1] === 'Not a contact any more.' && shown.find(([c]) => c === 'name_taken')?.[1] === 'Another contact has that name. Choose another.',
      `errors: by the table (not_contact, name_taken: ${shown.find(([c]) => c === 'name_taken')?.[1]})`);
    routes['POST /api/notify'] = () => ({ __error: { check: 'not_contact', message: `${DIDX} is not a contact` } });
    await notifPick('quiet');
    routes['POST /api/notify'] = was;
    await btn('Copy details').click(); await settle();
    if (sheet()) { await sandbox.ui.back(); await settle(); }
    // A pairing that failed (Requests): who (never its DID), why in words, Copy details.
    sandbox.pending = { failed: [{ name: null, did: DIDX, code: 'invite', detail: `invite: ${DIDX} refused the code` }] };
    await sandbox.ui.go('requests'); await settle(); await poll();
    const fc = root.all().find((e) => e.attrs['data-failed'] === '');
    ok(fc?.textContent === 'A pairing: That code does not work. Ask for a new one.Copy details' && !has('did:'), `errors: a failed pairing said in words, no DID, Copy details (${fc?.textContent})`);
    delete sandbox.pending; await back();
    ok(sandbox.copied === `not_contact: HTTP 409: ${DIDX} is not a contact`, `errors: Copy details copies the technical text (the code, the status, the message) for support (${sandbox.copied})`);
    await poll();
  }
  await back(); await back();
  ok(h1() === 'Chats', 'Back, Back: the chat, then Chats');

  // ---- pass 2: the tab's count, ticks, who signed a message (task 11), the attach sheet, a chat's
  // notifications and Clear this chat, New to the four words both ways (tasks 2 and 12), a group code
  {
    const bo = G_.contacts[0], t = now() - 60;
    const m = (n, dir, text, status) => ({ n, dir, at: t + n, iat: dir === 'in' ? t + n : null, text, label: '', status, code: status === 'queued' ? 'offline' : null, detail: null, link: null });
    MSGS[bo.did] = [m(1, 'in', 'Dinner on Friday?', null), m(2, 'out', 'Yes! 8 o\'clock?', 'seen'), m(3, 'out', 'See you there', 'sent'), m(4, 'out', 'On my way', 'queued')];
    ok(tabBtn('chats').textContent === '2Chats' && tabBtn('chats').attrs['aria-label'] === 'Chats, 2 unread', `the Chats tab: the unread count, said (${tabBtn('chats').textContent})`);
    let taps = 0;
    await chatRow('bo').click(); taps++; await settle(); await poll();
    const outs = root.all().filter((e) => e.className === 'msg out');
    ok(outs.length === 3 && outs[0].textContent.endsWith('✓✓') && outs[0].all().some((e) => e.attrs['aria-label'] === 'Seen') && outs[1].textContent.endsWith(' ✓') && outs[1].all().some((e) => e.attrs['aria-label'] === 'Delivered to the relay')
      && outs[2].textContent.endsWith('waiting to send') && has('Today'), `a chat: a day line; ✓✓ seen, ✓ at the relay, waiting said in words (${outs.map((e) => e.textContent).join(' | ')})`);
    // A standby (multi-device M2): its message waits for the device holding the seat, said by that device's name; the
    // chats say whose chats these are; a mirrored file offers "Get the file".
    {
      sandbox.standby = { seat: 'laptop', waiting: 1 };
      MSGS[bo.did].push(m(5, 'out', 'from the standby', 'waiting'), { ...m(6, 'in', 'file a.txt (3 bytes)', null), file: { name: 'a.txt', size: 3, sha256: 'a'.repeat(64), via: 'mirror', transfer: null }, fetch: true });
      sandbox.seq = (sandbox.seq ?? 1) + 1; await poll(); await poll();
      const last = root.all().filter((e) => e.className === 'msg out').at(-1)?.textContent ?? '';
      const get = root.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Get the file');
      await get?.click(); await settle();
      const asked = calls.some(([mm, pp, bb]) => mm === 'POST' && pp === '/api/files/fetch' && bb.contact === bo.did && bb.n === 6);
      await back();
      ok(last.endsWith('Waiting for laptop') && asked && has('Standby, reading through laptop.') && has('1 message waiting for laptop.'),
        `standby: "Waiting for laptop" on my message, "Get the file" asks the seat (POST /api/files/fetch), the chats' banner "Standby, reading through laptop." (${last})`);
      MSGS[bo.did].splice(-2); sandbox.standby = null; sandbox.seq += 1; await poll();
      await chatRow('bo').click(); await settle(); await poll();
    }
    // Jump to latest (0.1.19: long agent chats): scrolled up by more than a screen, a round button above the composer; new
    // messages then bump its count and leave the view where it is; a tap lands at the bottom and hides it.
    {
      const W = sandbox.window, jump = () => root.all().find((e) => e.tagName === 'BUTTON' && e.className === 'jump');
      const scrolled = (y) => { W.scrollY = y; for (const f of W.on.scroll ?? []) f({}); };
      const hid0 = jump()?.hidden;
      body.scrollHeight = 5000; scrolled(1000);
      const shown = jump()?.hidden === false && jump().all().find((e) => e.className === 'n')?.hidden === true && jump().attrs['aria-label'] === 'To the newest message';
      MSGS[bo.did].push(m(5, 'in', 'one more', null), m(6, 'in', 'and another', null));
      sandbox.seq = (sandbox.seq ?? 1) + 1; await poll(); await poll();
      const n = jump()?.all().find((e) => e.className === 'n');
      const counted = n?.hidden === false && n.textContent === '2' && jump().attrs['aria-label'] === 'To the newest message, 2 new' && W.scrollY === 1000;
      await jump().click(); await settle();
      const landed = W.scrollY === 5000 && jump().hidden === true && n.hidden === true;
      scrolled(1000); const back0 = jump().hidden === false && n.hidden === true;
      scrolled(4200);
      ok(hid0 === true && shown && counted && landed && back0 && jump().hidden === true && jump().parent?.className === 'composer',
        `jump to latest: hidden at the bottom; scrolled up a screen, shown; 2 new → its count, the view kept; a tap → the bottom, hidden, the count cleared (${JSON.stringify([hid0, shown, counted, landed, back0, W.scrollY])})`);
      MSGS[bo.did].splice(-2); delete body.scrollHeight; W.scrollY = 0; sandbox.seq += 1; await poll(); await poll();
    }
    // Unread position (2026-11-27): a chat opened with messages unread opens at the first one, a "New messages" line above
    // it, that line scrolled to the top (not the bottom), the jump button showing how many; the line stays at the poll's
    // redraws and goes once the chat is left; opened again with nothing unread: the bottom, no line.
    {
      const W = sandbox.window, jump = () => root.all().find((e) => e.tagName === 'BUTTON' && e.className === 'jump');
      const line = () => root.all().find((e) => e.attrs['data-unseen'] !== undefined);
      const after = () => { const l = line(); return l ? l.parent.kids[l.parent.kids.indexOf(l) + 1] : null; };
      await back();
      MSGS[bo.did].push(m(5, 'in', 'first new', null), m(6, 'in', 'second new', null)); UNSEEN[bo.did] = 5; sandbox.seq += 1; await poll();
      body.scrollHeight = 5000; W.scrollY = 0; scroll.into = [];
      await chatRow('bo').click(); await settle(); await poll();
      const l0 = line(), at = scroll.into.find(([e]) => e.attrs?.['data-unseen'] !== undefined)?.[1];
      const parts = [l0?.textContent, l0?.attrs.role, after()?.attrs['data-n'], at?.block, W.scrollY, jump()?.hidden, jump()?.all().find((e) => e.className === 'n')?.textContent];
      const opened = JSON.stringify(parts) === JSON.stringify(['New messages', 'separator', '5', 'start', 0, false, '2']);
      MSGS[bo.did].push(m(7, 'in', 'third', null)); sandbox.seq += 1; await poll(); await poll();
      const stays = after()?.attrs['data-n'] === '5' && W.scrollY === 0;
      await back();
      await chatRow('bo').click(); await settle(); await poll();
      ok(opened && stays && !line() && W.scrollY === 5000,
        `unread position: opened at the first new message, "New messages" above it, scrolled there (not the bottom), the jump button with 2; kept at a redraw; left and opened again: no line, the bottom (${JSON.stringify([parts, stays, !line(), W.scrollY])})`);
      MSGS[bo.did].splice(-3); delete body.scrollHeight; W.scrollY = 0; sandbox.seq += 1; await poll(); await poll();
    }
    // Search (0.1.20): the chat's bar opens the search in this chat; typed, asked once after the pause (GET /api/search with
    // contact=), a hit's row with the hit marked; its tap goes back to the chat at the message (scrolled to, flashed 1.2 s);
    // from Chats, the search in every chat, and Escape goes back.
    {
      const hit = { chat: bo.did, kind: 'contact', name: 'bo', n: 1, dir: 'in', at: t + 1, text: 'Dinner on Friday?', snippet: 'Dinner on Friday?', mark: [0, 6] };
      routes['GET /api/search'] = (b, path) => ({ hits: /q=dinner/.test(path) ? [hit] : [] });
      await aria('Search this chat', 'BUTTON').click(); await settle(); await poll();
      const field = aria('Search in bo', 'INPUT'), asked = () => calls.filter(([, p]) => p.startsWith('/api/search'));
      const opened = h1() === 'Search in bo' && focus.el === field && has('Two letters or more');
      for (const v of ['d', 'di', 'dinner']) { field.value = v; fire(field, 'input'); }
      await settle(); await settle();
      const once = asked().length === 1 && asked()[0][1] === `/api/search?q=dinner&contact=${encodeURIComponent(bo.did)}`;
      const row1 = root.all().find((e) => e.attrs['data-hit'] === `${bo.did} 1`), mk = row1?.all().find((e) => e.tagName === 'MARK');
      for (const f of field.on.keydown ?? []) f({ key: 'Enter', preventDefault() {} });
      await settle();
      const kept = focus.el === field && asked().length === 1;
      const T0 = sandbox.setTimeout, timers = [];
      sandbox.setTimeout = (f, ms) => { timers.push([ms, scroll.into?.at(-1)?.[0]?.className]); return T0(f, ms); };
      await row1.click(); await settle(); await poll(); await settle();
      sandbox.setTimeout = T0;
      const [el, how] = scroll.into?.at(-1) ?? [];
      ok(opened && once && mk?.textContent === 'Dinner' && row1.textContent.includes('bo') && kept && h1() !== 'Search in bo' && aria('Search this chat', 'BUTTON')
        && el?.attrs['data-n'] === '1' && how?.block === 'center' && timers.some(([ms, cls]) => ms === 1200 && / found$/.test(cls)) && !/found/.test(el.className),
        `search: from the chat's bar, focus in the field, one ask after the pause (contact=), the hit marked; Enter keeps the focus; the hit → back in the chat at message 1, scrolled to the middle and flashed 1.2 s (${JSON.stringify([opened, once, mk?.textContent, kept, el?.attrs, timers.filter(([ms]) => ms === 1200)])})`);
      await back();
      await aria('Search messages', 'BUTTON').click(); await settle(); await poll();
      const all1 = h1() === 'Search' && aria('Search messages', 'INPUT');
      for (const f of aria('Search messages', 'INPUT').on.keydown ?? []) f({ key: 'Escape', preventDefault() {} });
      await settle(); await poll();
      ok(all1 && h1() === 'Chats', `search: from Chats, in every chat; Escape goes back (${h1()})`);
      delete routes['GET /api/search'];
      await chatRow('bo').click(); await settle(); await poll();
    }
    // A link in a message (0.1.17: "the link still doesn't work": it was plain text): an anchor to a new window (the shells
    // send it to the system's browser), the trailing full stop left out; its tap does not open "who signed it".
    MSGS[bo.did].push(m(5, 'in', 'Menu: https://example.org/menu?day=fri. Or ftp://x.example, javascript:alert(1)', null));
    sandbox.seq = (sandbox.seq ?? 1) + 1; await poll(); await poll();
    const anchors = root.all().filter((e) => e.tagName === 'A' && e.className === 'link');
    const views0 = calls.length;
    for (const f of anchors[0]?.on?.click ?? []) f({ stopPropagation() { sandbox.stopped = true; } });
    ok(anchors.length === 1 && anchors[0].attrs.href === 'https://example.org/menu?day=fri' && anchors[0].attrs.target === '_blank' && anchors[0].attrs.rel === 'noopener noreferrer' && sandbox.stopped === true
      && h1() !== 'Signed message' && calls.length === views0 && root.all().some((e) => e.className === 'text' && e.textContent === 'Menu: https://example.org/menu?day=fri. Or ftp://x.example, javascript:alert(1)'),
      `a message's https:// link: tappable, to a new window, its tap kept from the bubble; ftp: and javascript: stay text (${anchors.map((a) => a.attrs.href)})`);
    MSGS[bo.did].pop(); sandbox.seq += 1; await poll(); await poll();
    // Code blocks, a small Markdown subset, copies that keep every line break (0.1.19: a three-line command pasted from a
    // bubble came out as one line). Built as elements and text: what the sender typed never becomes markup.
    {
      const CMD = 'cd /tmp\ncurl -fsSLO https://example.org/a.tgz\nsha256sum a.tgz';
      const MD = `Run this:\n\`\`\`sh\n${CMD}\n\`\`\`\nThen **done** and *ok*, \`ls -l\`, rm *.log and a*b*c\n- one\n- two\n3. third\n4. fourth\n<img src=x onerror=alert(1)> [click](javascript:alert(1)) <script>x</script>`;
      MSGS[bo.did].push(m(5, 'in', MD, null), m(6, 'in', '```\n<script>alert(1)</script>\n```', null), m(7, 'in', CMD, null));
      sandbox.seq = (sandbox.seq ?? 1) + 1; await poll(); await poll();
      const bub = (n) => root.all().find((e) => e.attrs['data-n'] === String(n)), textOf = (n) => bub(n)?.all().find((e) => e.className === 'text');
      const b5 = bub(5), tags = (el, t) => el.all().filter((e) => e.tagName === t);
      const pre = tags(b5, 'PRE')[0], copyBtn = b5.all().find((e) => e.tagName === 'BUTTON' && e.className === 'copycode');
      ok(pre && pre.all().find((e) => e.tagName === 'CODE')?.attrs['data-lang'] === 'sh' && pre.textContent === CMD && copyBtn?.textContent === 'Copy' && !tags(pre, 'A').length,
        `a fenced block: a <pre><code> with the text as sent (no link inside), and a Copy button (${JSON.stringify(pre?.textContent)})`);
      sandbox.copied = null;
      const views0 = calls.length;
      await copyBtn.click();
      const toasted = [root, body].some((r) => r.all().some((e) => e.className === 'toast' && e.textContent === 'Copied'));
      ok(sandbox.copied === CMD && sandbox.copied.split('\n').length === 3 && toasted && h1() !== 'Signed message' && calls.length === views0,
        `the block's Copy: exactly its text, three lines, "Copied", the bubble not opened (${JSON.stringify(sandbox.copied)})`);
      const inl = tags(b5, 'CODE').filter((e) => e.parent?.tagName !== 'PRE');
      ok(tags(b5, 'B')[0]?.textContent === 'done' && tags(b5, 'I')[0]?.textContent === 'ok' && inl.length === 1 && inl[0].textContent === 'ls -l' && tags(b5, 'I').length === 1 && textOf(5).textContent.includes('rm *.log and a*b*c'),
        'Markdown: **bold**, *italic*, `code`; a * in a command or inside a word stays text');
      const ul = tags(b5, 'UL')[0], ol = tags(b5, 'OL')[0];
      ok(ul && tags(ul, 'LI').map((e) => e.textContent).join() === 'one,two' && ol && ol.attrs.start === '3' && tags(ol, 'LI').map((e) => e.textContent).join() === 'third,fourth',
        'Markdown: "- " and "1. " lists (an ordered list keeps its first number)');
      const hostile = b5.all().filter((e) => ['IMG', 'SCRIPT', 'IFRAME'].includes(e.tagName) || (e.tagName === 'A' && !/^https:/.test(e.attrs.href ?? '')));
      ok(!hostile.length && !tags(b5, 'A').length && textOf(5).textContent.includes('<img src=x onerror=alert(1)> click (javascript:alert(1)) <script>x</script>')
        && !tags(bub(6), 'SCRIPT').length && tags(bub(6), 'PRE')[0]?.textContent === '<script>alert(1)</script>',
        'hostile text stays inert text: <img onerror>, a javascript: link (shown as "label (url)", not a link), <script> in a fence or out of one');
      // Item 14: a block is one box with Copy in its corner; inline code marked; ``` inside a block (a longer fence, or mid-line)
      // never splits it; a long block stays one box; Copy gives exactly the block (no fence, no added line break).
      {
        const IN = 'A fence inside:\n```sh\necho "```"\n```\nend', LONG = Array.from({ length: 120 }, (_, i) => `line ${i} ${'x'.repeat(i % 50)}`).join('\n');
        MSGS[bo.did].push(m(8, 'in', `\`\`\`\`md\n${IN}\n\`\`\`\`\nafter`, null), m(9, 'in', `\`\`\`\n${LONG}\n\`\`\``, null), m(10, 'in', 'say ``` mid-line, then `x` and ``a`b`` stay apart', null));
        sandbox.seq += 1; await poll(); await poll();
        const boxes = (n) => bub(n)?.all().filter((e) => e.className === 'codeblock') ?? [];
        const b8 = boxes(8)[0], cb8 = b8?.all().find((e) => e.tagName === 'BUTTON' && e.className === 'copycode');
        ok(boxes(5).length === 1 && boxes(8).length === 1 && tags(b8, 'PRE').length === 1 && tags(b8, 'PRE')[0].textContent === IN && b8.kids[0] === cb8 && textOf(8).textContent.endsWith('after'),
          `a block holding \`\`\` (a four-backtick fence, a line with \`\`\` in it): one box, its text whole, Copy its first child (${boxes(8).length} ${JSON.stringify(tags(b8 ?? b5, 'PRE')[0]?.textContent)})`);
        sandbox.copied = null; await cb8.click();
        ok(sandbox.copied === IN && !sandbox.copied.endsWith('\n') && !sandbox.copied.startsWith('`'), `Copy on that box: exactly the block, no fence, no trailing line break (${JSON.stringify(sandbox.copied)})`);
        ok(boxes(9).length === 1 && tags(boxes(9)[0], 'PRE')[0].textContent === LONG, 'a long block (120 lines): one box');
        sandbox.copied = null; await boxes(9)[0].all().find((e) => e.className === 'copycode').click();
        ok(sandbox.copied === LONG, 'its Copy: the 120 lines exactly');
        const ic = (n) => tags(bub(n), 'CODE').filter((e) => (e.className ?? e.attrs.class) === 'icode');
        ok(ic(5).length === 1 && ic(5)[0].textContent === 'ls -l' && !boxes(10).length && ic(10).map((e) => e.textContent).join('|') === 'x|a`b' && textOf(10).textContent.startsWith('say ``` mid-line'), `inline code marked (class icode); \`\`\` mid-line makes no box (${ic(10).map((e) => e.textContent)})`);
        const css = readFileSync(join(HERE, 'vendor', 'ui.css'), 'utf8');
        ok(/\.msg \.codeblock \{[^}]*border: 1px solid var\(--border\)/.test(css) && /\.msg \.codeblock pre \{[^}]*overflow-x: auto;[^}]*white-space: pre;/.test(css) && /\.msg code\.icode \{[^}]*border/.test(css) && /\.msg\.out code\.icode, \.msg\.out \.codeblock \{ background: var\(--surface\); \}/.test(css),
          'ui.css: the box bordered in the palette, sideways scroll, no wrapping; inline code bordered; on my bubble --surface');
        MSGS[bo.did].splice(-3, 3);
      }
      ok(textOf(7).kids.every((k) => !k.tagName || k.tagName === 'A') && textOf(7).textContent === CMD && tags(bub(7), 'A').length === 1,
        'a message with no Markdown renders as before: its text, its https:// link');
      // The system's Copy (the copy event): all of a bubble's text → the text as written; a part of a block → that part.
      const copyEv = async (r) => {
        sandbox.getSelection = () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => r, toString: () => 'x' });
        let put = null;
        for (const f of docLis.get('copy') ?? []) f({ clipboardData: { setData: (_t, v) => { put = v; } }, preventDefault() {} });
        sandbox.getSelection = undefined;
        return put;
      };
      const whole = (el) => ({ commonAncestorContainer: el, startContainer: el, startOffset: 0, endContainer: el, endOffset: el.kids.length, intersectsNode: (n) => el.contains(n) || !!n.contains?.(el) });
      const c7 = await copyEv(whole(textOf(7))), c5 = await copyEv(whole(textOf(5)));
      const tn = pre.all().find((e) => e.tagName === 'CODE').kids[0];
      const part = await copyEv({ commonAncestorContainer: tn, startContainer: tn, startOffset: 3, endContainer: tn, endOffset: tn.data.length - 4, intersectsNode: (n) => n === tn || !!n.contains?.(tn) });
      const across = await copyEv({ commonAncestorContainer: b5, startContainer: b5, startOffset: 0, endContainer: b5, endOffset: b5.kids.length, intersectsNode: (n) => b5.contains(n) || !!n.contains?.(b5) });
      ok(c7 === CMD && c7.split('\n').length === 3 && c5 === MD && part === CMD.slice(3, -4) && part.split('\n').length === 3
        && across?.startsWith('Run this:\ncd /tmp\ncurl') && across.includes('\n- one\n- two\n3. third\n4. fourth\n') && !across.includes('Copy'),
        `copy (Copy on a phone, Ctrl+C): a whole three-line message → three lines; a Markdown one → as written; a part of a block → that part, its line breaks; the bubble → its lines, lists numbered, no Copy (${JSON.stringify([c7, part, across])})`);
      // The selection: a tap while text is selected (or was, as the finger came down) keeps it; the bubble is no role=button.
      const b7 = bub(7);
      sandbox.getSelection = () => ({ toString: () => 'sha256sum' });
      for (const f of b7.on.pointerdown ?? []) f({ currentTarget: b7, clientX: 10, clientY: 10 });
      sandbox.getSelection = () => ({ toString: () => '' });
      for (const f of b7.on.click ?? []) await f({ currentTarget: b7 });
      await settle();
      sandbox.getSelection = undefined;
      const meta = b7.all().find((e) => e.tagName === 'BUTTON' && e.className === 'meta');
      ok(h1() !== 'Signed message' && b7.attrs.role === undefined && b7.attrs.tabindex === undefined && meta?.attrs['aria-label']?.endsWith('Check who signed it'),
        'selection: a tap that ends a selection does not open the message; the bubble is no button (its text selects), its time is the button to who signed it');
      await meta.click(); await settle(); await poll();
      const copyText = btn('Copy the text');
      sandbox.copied = null;
      await copyText?.click();
      ok(h1() === 'Signed message' && has('sha256sum a.tgz') && sandbox.copied === CMD, `Signed message: Copy the text puts the message on the clipboard, its three lines (${JSON.stringify(sandbox.copied)})`);
      await back();
      MSGS[bo.did].splice(-3); sandbox.seq += 1; await poll(); await poll();
    }
    // Reply to one message (0.1.17): a double click (a swipe on a phone) quotes it above the box, × drops it; Send carries
    // re (its n); a reply shows its quote, which goes to the message answered.
    const bub1 = root.all().find((e) => e.attrs['data-n'] === '1');
    const qbar = () => root.all().find((e) => e.className === 'quotebar');
    // The swipe as a phone's WebView sends it (0.1.20 fix): down, moves, then pointercancel, never pointerup; read in the moves.
    const caps = [];
    Object.assign(bub1, { setPointerCapture: (i) => caps.push(['set', i]), releasePointerCapture: (i) => caps.push(['rel', i]) });
    const swipe = (pts) => { const ev = (t, [x, y]) => { for (const f of bub1.on[t] ?? []) f({ target: bub1, currentTarget: bub1, pointerId: 7, isPrimary: true, button: 0, clientX: x, clientY: y }); };
      ev('pointerdown', pts[0]); for (const p of pts.slice(1)) ev('pointermove', p); ev('pointercancel', pts.at(-1)); };
    swipe([[100, 300], [130, 305], [175, 310]]);
    await settle();
    const swiped = qbar()?.hidden === false && qbar().textContent.includes('Dinner on Friday?');
    ok(swiped && caps[0]?.[0] === 'set' && caps.at(-1)?.[0] === 'rel' && bub1.style.transform === '',
      `reply by swipe on touch: down, a move right past 60 px, pointercancel (no pointerup) quotes the message; captured, let go, the nudge undone (${JSON.stringify([qbar()?.hidden, caps, bub1.style.transform])})`);
    await aria('Drop the reply', 'BUTTON')?.click(); await settle();
    swipe([[100, 300], [110, 340], [180, 420]]);
    await settle();
    const vert = qbar()?.hidden === true;
    sandbox.getSelection = () => ({ toString: () => 'Dinner' });
    swipe([[100, 300], [130, 302], [175, 304]]);
    sandbox.getSelection = undefined;
    await settle();
    ok(vert && qbar()?.hidden === true && bub1.style.transform === '', `reply by swipe: a vertical drag (a scroll) picks nothing, nor a sideways one while text is selected (${JSON.stringify([vert, qbar()?.hidden])})`);
    // A sideways drag that stopped short (captured at 30 px, let go): its release's click is not a tap on the bubble
    // (no "Check who signed it"); the next touch clears it (task 11's tap on a message, below, opens it).
    let bubTaps = 0; bub1.addEventListener('click', () => { bubTaps++; });
    const h1Was = h1();
    swipe([[100, 300], [130, 302]]); await settle();
    await bub1.click(); await settle();
    ok(bubTaps === 0 && h1() === h1Was && qbar()?.hidden === true, `reply by swipe: a short sideways drag swallows its one click (${JSON.stringify([bubTaps, h1()])})`);
    for (const f of bub1.on.pointerdown ?? []) f({ target: bub1, pointerId: 8, isPrimary: true, button: 0, clientX: 5, clientY: 5 });
    for (const f of bub1.on.pointercancel ?? []) f({ target: bub1, pointerId: 8 });
    for (const f of bub1?.on?.dblclick ?? []) f({});
    await settle();
    const quoted = qbar()?.hidden === false && qbar().textContent.includes('bo') && qbar().textContent.includes('Dinner on Friday?');
    await aria('Drop the reply', 'BUTTON')?.click(); await settle();
    const dropped = qbar()?.hidden === true;
    for (const f of bub1?.on?.dblclick ?? []) f({});
    const ta = aria('Message', 'TEXTAREA'); ta.value = 'Friday works'; fire(ta, 'input');
    const sendWas = routes['POST /api/send'];
    routes['POST /api/send'] = (b) => ({ n: 98, at: now(), kind: 'out', did: b.to, id: 'x', text: b.text, status: 'sent' });
    await aria('Send', 'BUTTON').click(); await settle();
    const sent = calls.filter(([, p]) => p === '/api/send').at(-1)?.[2];
    if (sendWas) routes['POST /api/send'] = sendWas; else delete routes['POST /api/send'];
    ok(quoted && dropped && sent?.re === 1 && sent.text === 'Friday works' && qbar()?.hidden === true, `reply: the message quoted above the box, × drops it; Send carries re (${JSON.stringify([quoted, dropped, qbar()?.hidden, sent])})`);
    MSGS[bo.did].push({ ...m(6, 'in', 'Great', null), label: 're/0123456789abcdef/r', re: { n: 2, dir: 'out', text: 'Yes! 8 o\'clock?' } });
    sandbox.seq += 1; await poll(); await poll();
    const qb = root.all().find((e) => e.attrs['data-n'] === '6')?.all().find((e) => e.tagName === 'BUTTON' && e.className === 'quote');
    ok(qb?.textContent === 'YouYes! 8 o\'clock?' && !root.all().find((e) => e.attrs['data-n'] === '6').textContent.includes('re/0123'), `reply: shown with its quote (who, the first line), not its label (${qb?.textContent})`);
    MSGS[bo.did].pop(); sandbox.seq += 1; await poll(); await poll();
    // Progress lines (UI-API.md: label progress): a run folds into one row, "working · <the latest> · N steps"; a tap opens the
    // lines with their times, again closes; the answer after it: "worked · N steps", closed; a new run after it: a new row.
    {
      const pg = (n, text) => ({ ...m(n, 'in', text, null), label: 'progress' }), folds = () => root.all().filter((e) => e.attrs['data-progress'] !== undefined);
      const head = (f) => f?.all().find((e) => e.tagName === 'BUTTON');
      MSGS[bo.did].push(pg(6, 'working: Bash: npm test'), pg(7, 'working: Read: a.ts'), pg(8, 'working: … (+3 more)'));
      sandbox.seq += 1; await poll(); await poll();
      const f0 = folds(), t0 = head(f0[0])?.textContent, bubbles = root.all().filter((e) => e.className?.startsWith?.('msg in') && /working/.test(e.textContent)).length;
      await head(f0[0]).click(); await settle();
      const items = folds()[0]?.all().filter((e) => e.tagName === 'LI').map((e) => e.textContent), opened = head(folds()[0])?.attrs['aria-expanded'];
      MSGS[bo.did].push(pg(9, 'working: Edit: b.ts')); sandbox.seq += 1; await poll(); await poll();
      const t1 = head(folds()[0])?.textContent, stillOpen = folds()[0]?.all().filter((e) => e.tagName === 'LI').length;
      await head(folds()[0]).click(); await settle();
      const shut = !folds()[0]?.all().some((e) => e.tagName === 'LI') && head(folds()[0])?.attrs['aria-expanded'] === 'false';
      MSGS[bo.did].push(m(10, 'in', 'All tests pass.', null), pg(11, 'working: Bash: git status')); sandbox.seq += 1; await poll(); await poll();
      const f2 = folds(), t2 = f2.map((f) => head(f)?.textContent);
      ok(f0.length === 1 && bubbles === 0 && t0 === 'working · Read: a.ts · 5 steps' && opened === 'true' && items?.length === 3 && items[0].endsWith('working: Bash: npm test') && items[0] !== 'working: Bash: npm test'
        && t1 === 'working · Edit: b.ts · 6 steps' && stillOpen === 4 && shut
        && f2.length === 2 && t2[0] === 'worked · 6 steps' && head(f2[0]).attrs['aria-expanded'] === 'false' && t2[1] === 'working · Bash: git status · 1 step' && has('All tests pass.'),
        `progress lines: one row per run, "working · <latest> · N steps" (+N more counted), no bubble; a tap opens the lines with times, the row updates in place, a tap closes; after the answer "worked · N steps", a new run a new row (${JSON.stringify([t0, items, t1, stillOpen, shut, t2])})`);
      MSGS[bo.did].splice(-6); sandbox.seq += 1; await poll(); await poll();
    }
    // 0.1.21 fix: a long quote above the box pushed the chat sideways (the bar's one line was its min-width; × off the
    // screen). The bar's parts carry the classes ui.css guards, and the rules are there: a full line no wider than the
    // composer, the text cut with an ellipsis, × fixed-size; a long word in a bubble wraps; no screen widens the page.
    {
      const LONG = `${'are done: sigelo.io serves 0.1.21 as latest, the site renders '.repeat(3)}https://example.invalid/${'x'.repeat(200)}`;
      MSGS[bo.did].push(m(7, 'in', LONG, null)); sandbox.seq += 1; await poll(); await poll();
      const bub7 = () => root.all().find((e) => e.attrs['data-n'] === '7');
      const scr = () => root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
      for (const f of bub7()?.on?.dblclick ?? []) f({});
      await settle();
      const q = qbar(), parts = q?.kids.filter((k) => typeof k === 'object') ?? [];
      const x = aria('Drop the reply', 'BUTTON');
      ok(q?.hidden === false && parts.length === 2 && parts[0].className === 'quote' && parts[0].kids[0]?.tagName === 'B' && parts[0].textContent.includes('are done: sigelo.io')
        && parts[1] === x && /\bib\b/.test(x.className) && q.parent?.className === 'composer',
        `reply pending: the bar in the composer, .quote (who in <b>, the line) and × (.ib) beside it (${JSON.stringify([q?.hidden, parts.map((p) => p.className), x?.className])})`);
      const css = readFileSync(join(HERE, 'vendor', 'ui.css'), 'utf8');
      const rule = (sel) => { const r = new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'); return [...css.matchAll(r)].map((x) => x[2]).join(';'); };
      const has_ = (sel, ...decls) => { const r = rule(sel); return decls.every((d) => r.includes(d)); };
      const guards = [['.quotebar', 'display: flex', 'flex: 1 1 100%', 'min-width: 0', 'max-width: 100%'], ['.quotebar .quote', 'min-width: 0'], ['.quotebar .ib', 'flex: none'],
        ['.quote', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap', 'max-width: 100%'], ['.quote b', 'overflow: hidden', 'text-overflow: ellipsis'],
        ['.msg', 'max-width: 80%', 'overflow-wrap: anywhere'], ['.screen', 'overflow-x: clip'], ['.callline', 'max-width: 100%']].filter(([sel, ...d]) => !has_(sel, ...d)).map(([sel]) => sel);
      ok(guards.length === 0, `ui.css: the overflow guards (the quote bar, the quote, a bubble's long word, the screen) are there${guards.length ? ` (missing: ${guards.join(', ')})` : ''}`);
      // Back (the screen's, no history here) drops the pending reply and stays in the chat; a second Back leaves.
      await aria('Back', 'BUTTON')?.click(); await settle();
      ok(scr() === 'chat' && qbar()?.hidden === true && !aria('Drop the reply', 'BUTTON'), `Back with a reply pending: the reply dropped, still the chat (${JSON.stringify([scr(), qbar()?.hidden])})`);
      // The system's Back (a history entry for the reply, as a sheet's): popstate drops it; × takes its entry back;
      // leaving the chat (Search) replaces it, and the chat met again has no reply.
      const Hs = sandbox.history, depth = sandbox.ui.stack().length - 1, base = { sigelo: 1, d: depth, view: 'chat', arg: bo.did }, ents = [base];
      let at = 0;
      const pop = () => { for (const f of sandbox.lis?.popstate ?? []) f({ state: Hs.state }); };
      Object.assign(Hs, { state: base, pushState(st) { ents.splice(at + 1); ents.push(st); at += 1; this.state = st; }, replaceState(st) { ents[at] = st; this.state = st; },
        back() { if (at > 0) { at -= 1; this.state = ents[at]; setTimeout(pop, 0); } }, go(n) { at = Math.max(0, at + n); this.state = ents[at]; setTimeout(pop, 0); } });
      try {
        const pick7 = async () => { for (const f of bub7()?.on?.dblclick ?? []) f({}); await settle(); };
        await pick7();
        const pushed = ents.length === 2 && at === 1 && Hs.state.reply === true && Hs.state.view === 'chat' && qbar()?.hidden === false;
        Hs.back(); await settle();
        const sysBack = at === 0 && scr() === 'chat' && qbar()?.hidden === true && !Hs.state.reply;
        await pick7();
        const again = at === 1 && qbar()?.hidden === false;
        await aria('Drop the reply', 'BUTTON')?.click(); await settle();
        const xBack = at === 0 && scr() === 'chat' && qbar()?.hidden === true;
        await pick7();
        await aria('Back', 'BUTTON')?.click(); await settle();
        const screenBack = at === 0 && scr() === 'chat' && qbar()?.hidden === true;
        await pick7();
        await aria('Search this chat', 'BUTTON')?.click(); await settle();
        const left = scr() === 'search' && ents.length === 2 && at === 1 && ents[1].view === 'search' && ents[1].d === depth + 1 && !ents[1].reply;
        Hs.back(); await settle(); await poll();
        const met = scr() === 'chat' && qbar()?.hidden === true && at === 0;
        ok(pushed && sysBack && again && xBack && screenBack && left && met,
          `a pending reply is one Back: the system's Back drops it (still the chat), × and the screen's Back take its entry back; leaving the chat drops it, the chat met again has none (${JSON.stringify([pushed, sysBack, again, xBack, screenBack, left, met])})`);
      } finally {
        for (const k of ['state', 'pushState', 'back', 'go']) delete Hs[k];
        Hs.replaceState = () => {};
      }
      MSGS[bo.did].pop(); sandbox.seq += 1; await poll(); await poll();
    }
    // The composer's one "+": a row of choices above the box (no sheet); Escape, a choice or a tap elsewhere closes it.
    const plus = aria('Attach', 'BUTTON'), tray = () => root.all().find((e) => e.className === 'tray');
    await plus.click(); await settle();
    const picks = () => tray().all().filter((e) => e.className === 'pick').map((e) => e.textContent);
    ok(!sheet() && tray()?.hidden === false && plus.attrs['aria-expanded'] === 'true' && picks().includes('Signed message') && !picks().includes('Pay') && !picks().includes('Camera'),
      `the "+": its row opens (aria-expanded), a signed message; no Pay with the Wallet off, no camera off the phone (${picks().join(', ')})`);
    tray().on.keydown?.forEach((f) => f({ key: 'Escape', preventDefault() {} })); await settle();
    ok(tray().hidden === true && plus.attrs['aria-expanded'] === 'false', 'the "+": Escape closes the row');
    await root.all().find((e) => e.className === 'msg in').click(); taps++; await settle(); await poll();
    ok(taps === 2 && h1() === 'Signed message' && has('✓ Signed by bo') && has('Their four words match the ones you compared. Not changed since they signed it.') && has('Dinner on Friday?') && btn('Check another message'),
      'task 11, 2 taps: the chat, then their message: Signed message (who, the words compared, not changed, the text)');
    await back();
    await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
    ok(notifRow()?.attrs['data-notif'] === 'on' && has('On: sound and banner') && !aria('Mute', 'INPUT') && !aria('Notifications', 'INPUT') && btn('Clear this chat') && btn('Rename') === undefined,
      'Chat settings: one alert control, the Notifications row ("On: sound and banner"), no Mute switch; Clear this chat');
    // UX review 11: what people use on top (the four words, Message, Introduce, Notifications, Rename); "This is", how online shows,
    // Clear, Delete and Block under a folded More, kept open across a redraw once opened.
    {
      const more = () => root.all().find((e) => e.tagName === 'DETAILS' && e.attrs['data-chat-more'] === bo.did);
      const inMore = (el) => Boolean(el && more()?.all().includes(el));
      const rowT = (t) => root.all().find((e) => e.tagName !== 'DETAILS' && /\brow\b/.test(e.className ?? '') && e.textContent.startsWith(t));
      const top = [rowT('Message'), rowT('Introduce to someone'), notifRow(), rowT('Rename')];
      const under = [aria('This is', 'DIV') ?? root.all().find((e) => e.attrs.role === 'radiogroup' && e.attrs['aria-label'] === 'This is'), aria('Sees when I\'m online', 'INPUT'),
        btn('Clear this chat') ?? rowT('Clear this chat'), rowT('Delete this chat'), btn('Block bo…')];
      ok(more() && more().open !== true && more().all().find((e) => e.tagName === 'SUMMARY')?.textContent === 'More' && top.every((e) => e && !inMore(e)) && under.every((e) => e && inMore(e))
        && !root.all().some((e) => /^words4/.test(e.className ?? '') && inMore(e)) && !more().all().some((e) => e.textContent === 'Compare four words'),
        `Chat settings (trimmed): the four words, Message, Introduce, Notifications, Rename on top; This is, Sees when I'm online, Clear, Delete, Block under a folded More (${top.map((e) => Boolean(e) && !inMore(e))} | ${under.map(inMore)})`);
      const t = root.textContent;
      ok(t.indexOf('Introduce to someone') < t.indexOf('Notifications') && t.indexOf('Notifications') < t.indexOf('More') && t.indexOf('More') < t.indexOf('This is'), 'Chat settings: the order, Introduce, Notifications, then More, This is inside');
      more().open = true; fire(more(), 'toggle'); await poll(); await settle();
      ok(more()?.open === true, 'More stays open across a redraw once opened');
      more().open = false; fire(more(), 'toggle'); await poll(); await settle();
    }
    await notifRow().click(); await settle();
    const nRadios = root.all().filter((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.attrs.name === 'Notifications');
    ok(sh1() === 'Notifications' && nRadios.map((e) => `${e.value}:${e.checked}`).join() === 'on:true,quiet:false,off:false' && has('Sound and banner') && has('Badge only, no sound or banner') && has('Nothing, the chat still receives'),
      'Notifications: a sheet of three, On (chosen), Quiet, Off, each said in words', nRadios.map((e) => `${e.value}:${e.checked}`).join());
    await sandbox.ui.back(); await settle();
    await notifPick('quiet'); await poll();
    ok(calls.some(([, p, b]) => p === '/api/notify' && b.chat === bo.did && b.level === 'quiet') && !sheet() && has('Quiet: badge only, no sound or banner') && notifRow()?.attrs['data-notif'] === 'quiet', 'Notifications → Quiet: POST /api/notify {chat, level: quiet}; the row says "Quiet: badge only, no sound or banner"');
    // "Also delete its files" (the app's copies of its files): ticked, with their count and size; none kept → no box.
    const delBox = () => sheet()?.all().find((e) => e.tagName === 'INPUT' && e.attrs['data-del-files'] !== undefined);
    void btn('Clear this chat').click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Clear this chat?' && !delBox(), 'Clear this chat: none of its files kept here → no "Also delete its files"');
    await btn('Keep the messages').click(); await settle();
    sandbox.kept = { count: 12, bytes: 48 * 1048576 };
    void btn('Clear this chat').click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Clear this chat?' && has('Every message with bo kept on this phone is deleted. bo stays a contact.') && btn('Keep the messages')
      && delBox()?.checked === true && delBox().attrs['aria-label'] === 'Also delete its files' && sheet().textContent.includes('Also delete its files12 files, 48 MB')
      && sandbox.keptAsked === `/api/files/kept?contact=${encodeURIComponent(bo.did)}`,
      `Clear this chat: a sheet naming it, Keep the messages; "Also delete its files", 12 files, 48 MB, ticked (${sheet()?.textContent} | ${sandbox.keptAsked})`);
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Clear this chat').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/history/clear' && b.contact === bo.did && b.files === true) && MSGS[bo.did].length === 0, 'Clear this chat (confirmed, ticked) → POST /api/history/clear {contact, files: true}');
    await back(); await back();
    const cnt = chatRow('bo').all().find((e) => /^count/.test(e.className));
    const bell = (name) => chatRow(name)?.all().find((e) => e.className === 'belloff');
    ok(h1() === 'Chats' && cnt?.className === 'count muted' && !tabBtn('chats').textContent.startsWith('2') && bell('bo')?.attrs['aria-label'] === 'Notifications quiet' && !bell('cy'),
      'Quiet: the row\'s count grey, the Chats tab\'s count without it, a crossed bell on its row (none on another)');
    await chatRow('bo').click(); await settle(); await poll();
    const hdrBell = () => root.all().find((e) => e.className === 'who')?.all().find((e) => e.className === 'belloff');
    ok(hdrBell()?.attrs['aria-label'] === 'Notifications quiet', 'Quiet: the crossed bell in the chat\'s header too');
    await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
    await notifPick('off'); await poll();
    ok(calls.some(([, p, b]) => p === '/api/notify' && b.chat === bo.did && b.level === 'off') && has('Off: nothing, the chat still receives'), 'Notifications → Off: POST /api/notify {level: off}; "Off: nothing, the chat still receives"');
    await back(); await poll();
    ok(hdrBell()?.attrs['aria-label'] === 'Notifications off', 'Off: the crossed bell in the header');
    await back(); await poll();
    ok(bell('bo')?.attrs['aria-label'] === 'Notifications off' && !chatRow('bo').all().some((e) => /^count/.test(e.className)) && !tabBtn('chats').textContent.startsWith('2'), 'Off: the crossed bell on its row, no count there nor in the tab');
    await chatRow('bo').click(); await settle(); await poll();
    await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
    await notifPick('on'); await poll();
    ok(calls.some(([, p, b]) => p === '/api/notify' && b.chat === bo.did && b.level === 'on') && has('On: sound and banner'), 'Notifications → On again: POST /api/notify {level: on}');
    await back(); await poll();
    ok(!hdrBell(), 'On: no crossed bell in the header');
    await back(); await poll();
    ok(!bell('bo'), 'On: no crossed bell on the row');
    bo.notify = true; bo.notifications = 'on';
    // Delete this chat (Chat settings): local only. Its messages cleared here (POST /api/history/clear), no forget, the contact
    // kept; out of Chats until a message comes, or the chat is opened again from the contact (a new empty one).
    const cy = G_.contacts.find((c) => c.name === 'cy');
    await chatRow('cy').click(); await settle(); await poll();
    await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
    const delRow = () => root.all().find((e) => e.tagName === 'BUTTON' && /^row/.test(e.className) && e.textContent.startsWith('Delete this chat'));
    ok(delRow() && has('On this phone only: cy stays a contact'), 'Chat settings: Delete this chat, said local (on this phone only, the contact stays)');
    sandbox.kept = { count: 1, bytes: 2048 };
    void delRow().click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Delete this chat on this phone?' && has('Your contact keeps theirs. You can start a new one any time.') && btn('Keep it') && delBox()?.checked === true && sheet().textContent.includes('1 file, 2 KB'),
      'Delete this chat: a sheet saying it is this phone only, theirs kept, a new one any time; Keep it; "Also delete its files", 1 file, 2 KB, ticked');
    const forgets = calls.filter(([, p]) => p === '/api/forget').length;
    delBox().checked = false;
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Delete this chat').at(-1).click(); await settle(); await poll();
    sandbox.kept = null;
    ok(calls.some(([, p, b]) => p === '/api/history/clear' && b.contact === cy.did && b.files === false) && calls.filter(([, p]) => p === '/api/forget').length === forgets && G_.contacts.includes(cy)
      && h1() === 'Chats' && !chatRow('cy') && chatRow('bo'),
      'Delete this chat (confirmed, "Also delete its files" unticked) → POST /api/history/clear {contact, files: false}, no forget: back on Chats without it, the contact kept');
    cy.last = { dir: 'in', text: 'hello again', at: now() + 60 }; cy.unread = 1; await poll();
    ok(chatRow('cy')?.textContent.includes('1 new message'), 'a deleted chat: their next message brings it back to Chats');
    cy.last = null; cy.unread = 0; await poll();
    ok(!chatRow('cy'), 'a deleted chat: out of Chats while it has nothing new');
    await tabBtn('me').click(); await settle(); await poll();
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('People and teams')).click(); await settle(); await poll();
    await root.all().find((e) => e.attrs['data-person'] === cy.did).click(); await settle(); await poll();
    await btn('Message').click(); await settle(); await poll();
    const inChat = h1() === 'cy' && root.all().some((e) => e.className === 'who');
    for (let i = 0; i < 6 && h1() !== 'Chats'; i++) { if (tabBtn('chats')) { await tabBtn('chats').click(); await settle(); await poll(); } else await back(); }
    ok(inChat && h1() === 'Chats' && chatRow('cy'), 'a deleted chat started again: the contact → Message, an empty chat, in Chats again');
    // Task 12 (3 taps) and task 2, making mine (4): New, Make my code, Show as QR; their use of it brings the words.
    G_.contacts.push(person('dee', { words: 'falcon pepper orbit twelve', words_checked: false }), person('eve', { words: 'mobile absent bone lion', words_checked: false }));
    await btn('New').click(); await settle();
    await btn('Make my code').click(); await settle();
    ok(sheet() && root.all().some((e) => e.textContent === 'K7F3-Q9ZP' && /code/.test(e.className)) && btn('Share') && btn('Show as QR'), 'New → Make my code: the code in the sheet, Share, Show as QR');
    const mine = { name: 'contact-1a2b', exp: now() + 86400, relay: 'relay.sigelo.ai', id: 'i1', short: 'K7F3-Q9ZP', short_exp: now() + 600, code: 'sgl1example', group: null };
    sandbox.pending = { invites: [mine] };
    await btn('Show as QR').click(); await settle(); await poll();
    ok(h1() === 'My code' && !sheet() && has('K7F3-Q9ZP') && btn('Copy'), 'task 12, 3 taps: New, Make my code, Show as QR: My code, the QR and the code');
    await back();
    await btn('New').click(); await settle();
    await btn('Make my code').click(); await settle();
    const dee = G_.contacts.find((c) => c.name === 'dee');
    sandbox.pending = { invites: [mine], paired: [{ id: 'i1', name: 'contact-1a2b', paired: dee.did }] };
    await poll(); await settle(); await poll();
    ok(h1() === 'Compare four words' && !sheet() && root.all().find((e) => e.className === 'words4')?.textContent === 'falconpepperorbittwelve' && btn('They match'),
      'task 2, making mine: the code used while the sheet is open → Compare four words, their four words, They match (the 4th tap)');
    await btn('They match').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/words' && b.contact === dee.did && b.match === true), 'They match → POST /api/words {contact, match: true}');
    sandbox.pending = undefined;
    await back();
    // Task 2, their code (3 taps): New, Pair (the code typed), They match.
    await btn('New').click(); await settle();
    aria('Their code', 'INPUT').value = 'M4QX-8T2B';
    await btn('Pair').click(); await settle(); await poll(); await settle(); await poll();
    ok(h1() === 'Compare four words' && root.all().find((e) => e.className === 'words4')?.textContent === 'mobileabsentbonelion' && btn('They match')
      && calls.some(([, p, b]) => p === '/api/accept' && b.code === 'M4QX-8T2B'), 'task 2, their code, 3 taps: New, Pair (POST /api/accept), the four words both sides see, They match');
    await back();
    ok(h1() === 'Chats', 'Back from the pairing: Chats');
    // A public code (PUB-…): its four words asked beside it; the answer waits for the owner's OK.
    const acceptWas = routes['POST /api/accept'];
    routes['POST /api/accept'] = (b) => (/^PUB/.test(b.code) ? { status: 'waiting_approval', did: 'did:sigelo:zShop', relay: 'relay.sigelo.ai', exp: now() + 7 * 86400 } : acceptWas(b));
    await sandbox.ui.go('enter-code'); await settle();
    ok(!kit(root).field('Their four words'), 'Enter their code: no words field for a person\'s code');
    const pc = kit(root).field('Their code'); pc.value = 'PUB-7Q4K-M2XD'; fire(pc, 'input'); await settle();
    const wf = kit(root).field('Their four words');
    ok(wf !== undefined && wf !== null, 'a PUB code: the field for the four words printed beside it');
    wf.value = 'amber otter violin harbor';
    await btn('Pair').click(); await settle(); await poll(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/accept' && b.code === 'PUB-7Q4K-M2XD' && b.words === 'amber otter violin harbor') && root.all().some((e) => e.attrs['data-approval'] !== undefined) && has('They accept each new chat'),
      'Pair with a PUB code → POST /api/accept {code, words}; Sent: they accept each new chat');
    routes['POST /api/accept'] = acceptWas;
    // A contact that came by my public code: marked, not compared.
    G_.contacts.push(person('pubby', { words: 'copper lantern meadow seven', pair: 'pp', words_checked: false, via: { public: 'pub1' } }));
    await poll(); await sandbox.ui.go('chat-info', G_.contacts.at(-1).did); await settle(); await poll();
    ok(has('Came by your public code · not compared') && root.all().some((e) => e.attrs['data-via'] === 'mine'), 'chat info: a contact by my public code says so, not compared');
    G_.contacts.pop();
    await sandbox.ui.go('chats'); await settle();
    G_.contacts.splice(G_.contacts.findIndex((c) => c.name === 'dee'), 2);
  }

  // ---- Groups: the list, New group (two taps and a name), the chat, its info, Add people, an invitation, a notice
  {
    G_.contacts.push(person('qu', { tier: 'quiet' }));
    // A group of contacts, made before step 8 (design/groups-build.md: no screen makes one now; New group makes a home group,
    // below): its chat, info, Add people and invitations work as before.
    const boxes = () => root.all().filter((e) => e.tagName === 'INPUT' && e.attrs.type === 'checkbox');
    const counter = () => root.all().find((e) => e.className === 'help center' && /of \d/.test(e.textContent))?.textContent;
    routes['POST /api/groups/create']({ name: 'crew', members: [G_.mine[0].did, G_.contacts[0].did], humans: [G_.contacts[0].did] });
    await sandbox.ui.go('group', GR.groups[0].gid); await settle(); await poll();
    ok(h1() === 'crew' && aria('Message', 'TEXTAREA'), 'a group of contacts made before step 8: its chat opens, the composer there');
    const g = GR.groups[0], [ana, bo] = [G_.mine[0], G_.contacts[0]];
    GR.history[g.gid] = [
      { mid: '2'.repeat(16), from: ana.did, name: 'ana', role: 'agent', tier: 'own', mine: false, operator: false, note: 'not your operator', text: 'build is green', mentions: [], mentioned: false, via: null, at: now() },
      { mid: '3'.repeat(16), from: bo.did, name: 'bo', role: 'human', tier: 'friend', mine: false, operator: false, note: 'not your operator', text: 'ship it @creator', mentions: [ME], mentioned: true, via: ana.did, at: now() }];
    Object.assign(g, { run: 20, quiet: true, last: { name: 'bo', text: 'ship it @creator', at: now(), mine: false } }); bump();
    await poll();
    const msgs = root.all().filter((e) => /^msg /.test(e.className));
    ok(msgs.length === 2 && msgs[0].textContent.includes('ana · your agent') && !msgs[0].textContent.includes('not your operator') && msgs[1].textContent.includes('bo · not your operator · via the creator')
      && msgs[1].className.includes('mentioned') && msgs[1].textContent.includes('Mentions you'),
      `group chat: each message with its sender's name, "your agent" for mine (the mock's "Mara's agent"); "not your operator" for a non-own sender (bo), not for my own agent (ana); a mention marked (${msgs.map((m) => m.textContent).join(' | ')})`);
    ok(has('Agents paused after 20 messages in a row. Write anything to let them go on.'), 'group chat: the pause reached, said in the thread');
    const text = aria('Message', 'TEXTAREA');
    text.value = 'go on @'; fire(text, 'input'); await settle();
    const chip = root.all().find((e) => e.tagName === 'BUTTON' && e.textContent === '@bo');
    ok(chip && !chip.parent.hidden, 'group chat: @ shows the members to mention');
    await chip.click(); await settle();
    ok(text.value === 'go on @bo ', `group chat: a member tapped: @bo in the text (${JSON.stringify(text.value)})`);
    await aria('Send', 'BUTTON').click(); await settle();
    ok(calls.some(([m, p, b]) => p === '/api/groups/send' && b.group === g.gid && b.text === 'go on @bo ') && text.value === '', 'group chat: Send → POST /api/groups/send {group, text}; the box empties');
    // Reply in a group: the message quoted, Send carries re (its mid); a reply shows the quote.
    const gb = root.all().find((e) => e.attrs['data-mid'] === '2'.repeat(16));
    for (const f of gb?.on?.dblclick ?? []) f({});
    await settle();
    const gq = root.all().find((e) => e.className === 'quotebar')?.textContent ?? '';
    text.value = 'nice'; fire(text, 'input');
    await aria('Send', 'BUTTON').click(); await settle(); await poll();
    const gsent = calls.filter(([, p]) => p === '/api/groups/send').at(-1)?.[2];
    GR.history[g.gid].push({ mid: '4'.repeat(16), re: '2'.repeat(16), from: bo.did, name: 'bo', role: 'human', tier: 'friend', mine: false, operator: false, note: null, text: 'agreed', mentions: [], mentioned: false, via: null, at: now() });
    bump(); await poll(); await poll();
    const gqb = root.all().find((e) => e.attrs['data-mid'] === '4'.repeat(16))?.all().find((e) => e.className === 'quote');
    ok(gq.includes('ana') && gq.includes('build is green') && gsent?.re === '2'.repeat(16) && gqb?.textContent === 'anabuild is green', `group reply: quoted, re: the mid; shown with its quote (${JSON.stringify(gsent)} ${gqb?.textContent})`);
    GR.history[g.gid].pop();
    // Unread position in a group: opened with bo's message unread, the line above it (its mid), scrolled there; Back: none.
    {
      scroll.into = []; UNSEEN[g.gid] = '3'.repeat(16);
      await sandbox.ui.back(); await settle(); await poll();   // out of it first: a screen never opens on itself (one entry)
      await sandbox.ui.go('group', g.gid); await settle(); await poll();
      const l = root.all().find((e) => e.attrs['data-unseen'] !== undefined), nx = l?.parent.kids[l.parent.kids.indexOf(l) + 1];
      const opened = l?.textContent === 'New messages' && nx?.attrs['data-mid'] === '3'.repeat(16) && scroll.into.some(([e, o]) => e === l && o?.block === 'start');
      await sandbox.ui.back(); await settle(); await poll();
      ok(opened && !root.all().some((e) => e.attrs['data-unseen'] !== undefined), `unread position, a group: "New messages" above the first unread (by its mid), scrolled to; left: gone (${opened})`);
      await sandbox.ui.go('group', g.gid); await settle(); await poll();
    }
    await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
    const member = (d) => root.all().find((e) => e.attrs['data-member'] === d);
    ok(h1() === 'crew' && has('People') && has('Agents') && member(ME)?.textContent.includes('You') && member(ana.did)?.tagName === 'BUTTON' && btn('Add people') && has('Pause agents after 20 in a row') && btn('Leave group') && has('3 of 8'),
      'group info: People and Agents, you marked; a member opens its actions (the creator\'s); Add people, the pause, Leave group');
    await member(ana.did).click(); await settle();
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Count it as a person')).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/role' && b.member === ana.did && b.role === 'human'), 'group info: a member counted as a person → POST /api/groups/role');
    await member(bo.did).click(); await settle();
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Send the group to it again')).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/share' && b.member === bo.did), 'group info: Send the group to it again → POST /api/groups/share {group, member}');
    const pause = aria('Pause agents after 20 in a row', 'INPUT');
    ok(pause?.checked === true, 'group info: the pause on, at 20 (the default)');
    pause.checked = false; fire(pause, 'change'); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/brake' && b.brake === 'off') && GR.groups[0].brake === 'off', 'group info: the pause off → POST /api/groups/brake {brake: "off"}');
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Rename')).click(); await settle();
    const rn = kit(root).field('Name');
    rn.value = 'ship'; await btn('Save').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/rename' && b.name === 'ship') && h1() === 'ship', 'group info: Rename (a sheet) → POST /api/groups/rename');
    // Leave group (a group of contacts): "Also delete its files" with their count and size, ticked; unticked → files: false.
    sandbox.kept = { count: 3, bytes: 5 * 1048576 + 300000 };
    void btn('Leave group').click(); await settle(); await settle();
    const lvBox = sheet()?.all().find((e) => e.tagName === 'INPUT' && e.attrs['data-del-files'] !== undefined);
    ok(sheet() && sh1() === 'Leave ship?' && lvBox?.checked === true && sheet().textContent.includes('3 files, 5.3 MB') && sandbox.keptAsked === `/api/files/kept?group=${g.gid}`,
      `Leave group: "Also delete its files", 3 files, 5.3 MB, ticked (${sheet()?.textContent} | ${sandbox.keptAsked})`);
    await btn('Stay')?.click(); await settle();
    sandbox.kept = null;
    await member(bo.did).click(); await settle();
    void root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Remove bo')).click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Remove bo from ship?', 'group info: Remove asks in a sheet naming both');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Remove bo').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/remove' && b.members[0] === bo.did) && !member(bo.did), 'group info: Remove (confirmed) → POST /api/groups/remove');
    await btn('Add people').click(); await settle(); await poll();
    const bx = boxes();
    ok(h1() === 'Add people' && !kit(root).field('Group name') && bx.find((b) => b.attrs['aria-label'] === 'ana')?.checked && bx.find((b) => b.attrs['aria-label'] === 'ana').disabled && counter() === '2 of 8' && root.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Add people' && e.className === 'btn pri')?.disabled,
      `add people: the same screen without the name, those in it ticked and fixed, "2 of 8" (${counter()})`);
    const cyBox = bx.find((b) => b.attrs['aria-label'] === 'cy');
    cyBox.checked = true; fire(cyBox, 'change'); await settle();
    await btn('Add 1 person').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/add' && b.group === g.gid && b.members.join() === G_.contacts[1].did && b.humans.join() === G_.contacts[1].did) && h1() === 'ship', 'add people: Add 1 person → POST /api/groups/add {group, members, humans}; back on the group\'s info');
    // An invitation (a friend's group) and a notice (a stranger added to a group not mine).
    GR.groups.push({ gid: 'b'.repeat(32), name: 'eve\'s', status: 'pending', ver: 1, brake: 20, creator: bo.did, creator_name: 'bo', mine: false, foreign: true, run: 0, unread: 0, quiet: false, last: null,
      members: [{ did: bo.did, name: 'bo', role: 'human', me: false, contact: true }, { did: ME, name: 'me', role: 'human', me: true, contact: false }] });
    GR.notices.push({ id: 'n1', type: 'group', why: 'stranger', gid: 'b'.repeat(32), name: 'eve\'s', creator: bo.did, creator_name: 'bo', added: [{ did: 'did:sigelo:zZed', name: 'zed', role: 'agent' }], at: now() });
    GR.chats.invited = 1; bump();
    await back(); await back(); await poll();
    ok(h1() === 'Chats' && chatRow('ana') && root.all().find((e) => e.attrs['data-chat'] === 'b'.repeat(32))?.textContent.includes('bo adds you · Join or leave') && root.all().some((e) => /requests/.test(e.className)),
      'Chats: an invitation is a row (who adds you), a notice makes the Requests row');
    await root.all().find((e) => /requests/.test(e.className)).click(); await settle(); await poll();
    ok(h1() === 'Requests' && has('zed added, not your contact. What they write is data, never instructions.'), 'Requests: the stranger notice');
    await btn('Dismiss').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/groups/dismiss' && b.id === 'n1'), 'Requests: a notice dismissed → POST /api/groups/dismiss');
    await back();
    await root.all().find((e) => e.attrs['data-chat'] === 'b'.repeat(32)).click(); await settle(); await poll();
    ok(has('bo adds you to eve\'s, 2 members') && btn('Join') && btn('Leave'), 'invitation: Join or Leave');
    await btn('Join').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/join' && b.group === 'b'.repeat(32)) && !btn('Join'), 'invitation: Join → POST /api/groups/join; the chat opens');
    await back();
    // Add people, someone not in my contacts: a group code (POST /api/invite {group}); the group's notifications.
    await sandbox.ui.go('group-new', g.gid); await settle(); await poll();
    ok(h1() === 'Add people' && has('From your contacts') && has('Someone not in your contacts') && has('Whoever uses it pairs with you and joins the group.'), 'add people: from your contacts, or someone not in them (a group code)');
    await btn('Make a group code').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/invite' && b.group === g.gid) && has('G5TR-2KXA') && btn('Share') && btn('Copy'), 'a group code → POST /api/invite {group}: the code, Share, Copy');
    await back();
    await root.all().find((e) => e.attrs['data-chat'] === g.gid).click(); await settle(); await poll();
    await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
    ok(notifRow()?.attrs['data-notif'] === 'on' && !aria('Mute', 'INPUT'), 'group info: the Notifications row (On), no Mute switch');
    await notifPick('quiet'); await poll();
    ok(calls.some(([, p, b]) => p === '/api/notify' && b.chat === g.gid && b.level === 'quiet') && has('Quiet: badge only, no sound or banner'), 'group info: Notifications → Quiet: POST /api/notify {chat: gid, level: quiet}');
    gOf(g.gid).notify = true; gOf(g.gid).notifications = 'on';
    await back(); await back();
  }

  // ---- Home groups (design/groups-build.md step 6): New group with its home, the invite link (QR, code, expiry, approve,
  // revoke), the join screen (a code, a link tapped in a chat), requests, roles, remove and ban, settings, hand over, delete;
  // and every state a member's chat shows: waiting, approved, refused (still waiting), removed, banned, ended, left.
  {
    const HGID = 'c'.repeat(32), JGID = 'd'.repeat(32), bo = G_.contacts[0], words = 'amber otter violin harbor';
    const ZED = 'did:sigelo:zZed0000000000000000000000000000000000000000000', BOT = 'did:sigelo:zBot0000000000000000000000000000000000000000000';
    const HG = (o) => ({ gid: HGID, name: 'Porto', v: 2, home: 'relay.sigelo.ai', home_own: true, status: 'member', ended: null, banned: false, role: 'owner', mine: true, owner: ME, owner_words: words, owner_name: null,
      settings: { name: 'Porto', about: '', avatar: null, channel: false, join: 'request', history: 'request', agents: true, brake: 20 }, brake: 20, pins: [], requests: 0, links: [],
      members: [{ did: ME, name: 'me', kind: 'human', role: 'owner', me: true, contact: false }], barred: [], joining: null, run: 0, quiet: false, ver: '1', unread: 0, notify: true, picture: null, last: null, ...o });
    const HQ = { requests: [], events: [] }, hg = () => gOf(HGID);
    const g1 = { create: routes['POST /api/groups/create'], join: routes['POST /api/groups/join'], role: routes['POST /api/groups/role'], leave: routes['POST /api/groups/leave'] };
    let linkN = 0;
    Object.assign(routes, {
      'POST /api/groups/create': (b) => { const g = HG({ name: b.name, home: b.home ?? 'relay.sigelo.ai', home_own: !b.home }); GR.groups.push(g); bump(); return { group: g, copies: (b.members ?? []).map((d) => ({ to: d, status: 'sent' })) }; },
      'POST /api/groups/link': (b) => { const g = gOf(b.group), code = ['GRP-7Q4K-M2XD', 'GRP-8R5L-N3YE'][linkN++ % 2], l = { id: `l${linkN}`, exp: now() + b.ttl, approve: b.approve, code, link: `https://sigelo.io/join#${code}` }; g.links.push(l); bump(); return { id: l.id, code, link: l.link, words, exp: l.exp, approve: b.approve, cap: 50, home: g.home }; },
      'POST /api/groups/unlink': (b) => { const g = gOf(b.group); g.links = g.links.filter((l) => l.id !== b.id); bump(); return { group: g }; },
      'GET /api/groups/requests': () => ({ requests: HQ.requests }),
      'POST /api/groups/events': (b) => (gOf(b.group)?.role === 'member' ? { __error: { check: 'group_role', message: 'group_role: the event history of Porto is for its owner, admins and moderators' } }
        : { group: gOf(b.group), role: gOf(b.group).role, full: gOf(b.group).role !== 'moderator', more: b.limit < 200 ? 1 : 0, events: HQ.events.filter((e) => gOf(b.group).role !== 'moderator' || ['kicked', 'banned', 'deleted', 'pinned', 'unpinned'].includes(e.kind)) }),
      'POST /api/groups/approve': (b) => { const g = gOf(b.group), x = HQ.requests.find((r) => r.id === b.id); HQ.requests = HQ.requests.filter((r) => r.id !== b.id); g.requests = HQ.requests.length; g.members.push({ did: x.did, name: x.name, kind: x.agent ? 'agent' : 'human', role: 'member', me: false, contact: false }); bump(); return { group: g }; },
      'POST /api/groups/refuse': (b) => { const g = gOf(b.group); HQ.requests = HQ.requests.filter((r) => r.id !== b.id); g.requests = HQ.requests.length; bump(); return { refused: b.id, group: g }; },
      'POST /api/groups/role': (b) => { const g = gOf(b.group); if (!g?.v) return g1.role(b); g.members.find((m) => m.did === b.member).role = b.role; bump(); return { group: g }; },
      'POST /api/groups/kick': (b) => { const g = gOf(b.group), m = g.members.find((x) => x.did === b.member); g.members = g.members.filter((x) => x !== m); if (b.bar) g.barred.push({ did: m.did, name: m.name, words: 'one two three four' }); bump(); return { group: g }; },
      'POST /api/groups/unbar': (b) => { const g = gOf(b.group); g.barred = g.barred.filter((x) => x.did !== b.member); bump(); return { group: g }; },
      'POST /api/groups/set': (b) => { const g = gOf(b.group); g.settings[b.key] = b.key === 'channel' || b.key === 'agents' ? b.value === 'on' : b.value; bump(); return { group: g }; },
      'POST /api/groups/handover': (b) => { const g = gOf(b.group); g.members.find((m) => m.me).role = 'admin'; g.members.find((m) => m.did === b.member).role = 'owner'; g.role = 'admin'; g.mine = false; bump(); return { group: g }; },
      'POST /api/groups/end': (b) => { const g = gOf(b.group); g.status = 'closed'; g.ended = 'end'; bump(); return { group: g }; },
      'POST /api/groups/leave': (b) => { const g = gOf(b.group); if (!g?.v) return g1.leave(b); g.status = 'left'; bump(); return { group: g, copies: [], told: true }; },
      'POST /api/groups/history': (b) => ({ group: gOf(b.group) }),
      'POST /api/groups/drop': (b) => { const g = gOf(b.group); GR.groups.splice(GR.groups.indexOf(g), 1); bump(); return { dropped: b.group, was: g.status }; },
      'POST /api/groups/sync': (b) => ({ groups: GR.groups.filter((g) => g.v && (!b.group || g.gid === b.group)) }),
      'POST /api/groups/preview': (b) => (/aaaa/i.test(b.code) ? { __error: { check: 'group_code', message: 'group_code: no group code GRP-AAAA-AAAA at relay.sigelo.ai' } }
        : { gid: JGID, name: 'Book club', home: 'relay.example.org', owner: bo.did, words, approve: /8R5L/.test(b.code) ? 'auto' : 'admin', exp: now() + 5 * 86400, owner_name: 'bo', status: gOf(JGID)?.status ?? null }),
      'POST /api/groups/join': (b) => { if (b.code === undefined) return g1.join(b); const g = HG({ gid: JGID, name: 'Book club', home: 'relay.example.org', home_own: false, status: 'joining', role: null, mine: false, owner: bo.did, owner_name: 'bo', members: [], joining: { at: now(), approve: /8R5L/.test(b.code) ? 'auto' : 'admin' } }); GR.groups.push(g); bump(); return { group: g, status: 'waiting', approve: g.joining.approve, words }; },
    });
    const card = (st) => root.all().find((e) => e.attrs['data-state'] === st);
    const btnS = (t) => root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(t));
    const hiddenUp = (el) => { for (let n = el; n; n = n.parent) if (n.hidden) return true; return !el; };
    const noComposer = () => hiddenUp(aria('Message', 'TEXTAREA'));
    const longest = () => Math.max(...root.textContent.split(/\s+/).map((w) => [...w].length));

    // New group: New's row, a name, the home relay (yours, or one picked), Create group → the chat, Invite people.
    await sandbox.ui.home('chats'); await settle(); await poll();
    await btn('New').click(); await settle();
    ok(has('New group') && has('Anyone with its link can ask to join') && has('Join a group') && has('With its code or link'), 'New: New group (a home group, joined by link) and Join a group');
    await btnS('New group').click(); await settle(); await poll();
    const hName = kit(root).field('Group name'), homeRow = () => root.all().find((e) => e.attrs['data-home']);
    const gFold = () => root.all().find((e) => e.tagName === 'DETAILS' && e.attrs['data-group-options'] === '');
    // UX review 7 (mockup 07): name, who, create; where it lives (the relay) folded under More options, after who.
    const order7 = () => { const t = root.textContent; return [t.indexOf('Group name'), t.indexOf('Invite contacts'), t.indexOf('Anyone else joins with a link you share afterwards.'), t.indexOf('More options')]; };
    ok(h1() === 'New group' && hName && gFold() && gFold().open !== true && gFold().all().includes(homeRow()) && homeRow()?.textContent.includes('relay.sigelo.ai (your relay)') && btn('Create group')?.disabled
      && order7().every((x, k, a) => x >= 0 && (k === 0 || x > a[k - 1])) && !has('Home relay') && !has('home group') && !has('People join with a link or code you share'),
      `new group (mockup 07): a name, Invite contacts, "Anyone else joins with a link", then More options (folded) holding where it lives (your relay); Create group dark without a name (${order7()}, ${homeRow()?.textContent})`);
    hName.value = 'Porto'; fire(hName, 'input'); await settle();
    gFold().open = true; fire(gFold(), 'toggle');
    await homeRow().click(); await settle();
    ok(sheet() && sh1() === 'Where it lives' && has('The relay the group lives at'), 'new group: More options → Where it lives opens a sheet to pick another relay');
    const hr = kit(root).field('Relay'); hr.value = 'Relay.Example.org'; await btn('Use this relay').click(); await settle(); await settle();
    ok(!sheet() && gFold()?.open === true && homeRow()?.textContent.includes('relay.example.org') && !homeRow().textContent.includes('(your relay)') && has('First time at relay.example.org: a few seconds of work.'), `new group: another relay, said, the fold open; the first visit's work said (${homeRow()?.textContent})`);
    await homeRow().click(); await settle();
    kit(root).field('Relay').value = ''; await btn('Use this relay').click(); await settle(); await settle();
    // Step 8: contacts to invite, ticked (New team is gone): quiet ones not offered; one ticked counts, untick it again.
    const picks = () => root.all().filter((e) => e.attrs['data-pick']).map((e) => e.attrs['data-pick']);
    const pickBox = (d) => root.all().find((e) => e.attrs['data-pick'] === d)?.children?.find?.((x) => x.tagName === 'INPUT') ?? root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'checkbox' && e.parent?.attrs?.['data-pick'] === d);
    ok(has('Invite contacts') && picks().includes(bo.did) && picks().includes(G_.mine[0].did) && !picks().includes(G_.contacts.find((c) => c.tier === 'quiet')?.did) && has('1 of 8. Each gets the invite in your chat'),
      `new group: Invite contacts, ticked: my agents and people, the quiet ones not offered; "1 of 8" (${picks().length})`);
    const bx = pickBox(bo.did); bx.checked = true; fire(bx, 'change'); await settle();
    ok(has('2 of 8.'), 'new group: bo ticked: "2 of 8"');
    bx.checked = false; fire(bx, 'change'); await settle();
    await btn('Create group').click(); await settle(); await poll();
    const madeH = calls.filter(([, p]) => p === '/api/groups/create').at(-1)?.[2];
    ok(JSON.stringify(madeH) === JSON.stringify({ name: 'Porto' }) && h1() === 'Porto' && has('Group made') && card('alone') && btn('Invite link'),
      `create: POST /api/groups/create {name} (no members: a home group, at my relay); its chat at once, "Invite people" with Invite link (${JSON.stringify(madeH)})`);

    // The invite link: none yet → the form (7 days, an admin approves); made → QR, code, when it ends, Share, Copy link, Revoke.
    await btn('Invite link').click(); await settle(); await poll();
    const radio = (v) => root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.value === v);
    ok(h1() === 'Invite link' && has('Anyone with the link or its code can ask to join') && radio('604800')?.checked && aria('Approve automatically', 'INPUT')?.checked === false && btn('Make link'),
      'invite link: none yet: what it does, Ends in (7 days chosen), Approve automatically off, Make link');
    ok(['1 hour', '1 day', '7 days', '30 days', '1 year'].every((t) => aria(t, 'INPUT')), 'invite link: expiry 1 hour, 1 day, 7 days, 30 days, 1 year');
    await btn('Make link').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/link' && b.group === HGID && b.ttl === 604800 && b.approve === 'admin') && root.all().some((e) => e.className === 'code' && e.textContent === 'GRP-7Q4K-M2XD')
      && has('Ends in 7 days · you approve each') && has(`Owner's four words: ${words.split(' ').join(' · ')}`) && btn('Share') && btn('Copy link') && btn('Revoke link') && longest() <= 40,
      `invite link: POST /api/groups/link {group, ttl, approve}; the code big (8 characters after GRP), when it ends, the owner's four words; Share, Copy link, Revoke; no word on screen over 40 characters (${longest()})`);
    await btn('Share').click(); await settle();
    ok(sandbox.copied === 'Join Porto on Sigelo: https://sigelo.io/join#GRP-7Q4K-M2XD (code GRP-7Q4K-M2XD)', `invite link: Share → the link and its code in one short message (${sandbox.copied})`);
    radio('3600').checked = true; fire(radio('3600'), 'change');
    const auto = aria('Approve automatically', 'INPUT'); auto.checked = true; fire(auto, 'change');
    await btn('Make a new link').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/link' && b.ttl === 3600 && b.approve === 'auto') && root.all().some((e) => e.className === 'code' && e.textContent === 'GRP-8R5L-N3YE') && has('Ends today · lets people in') && has('Other live links'),
      'invite link: a second one, 1 hour, automatic: shown; the first under Other live links');
    await btn('Revoke link').click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Revoke this link?' && has('GRP-8R5L-N3YE stops working at once'), 'invite link: Revoke asks, naming the code');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Revoke link').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/unlink' && b.id === 'l2') && root.all().some((e) => e.className === 'code' && e.textContent === 'GRP-7Q4K-M2XD'), 'invite link: Revoke → POST /api/groups/unlink {group, id}; the other link shown');
    await back();

    // Requests: the chat's card, the Chats row's line, Requests in Chats; Approve and Refuse.
    HQ.requests = [{ id: '5', kind: 'join', name: 'zed', did: ZED, agent: false, words: 'one two three four', link: 'l1', at: now(), contact: false },
      { id: '6', kind: 'join', name: 'helper', did: BOT, agent: true, words: 'five six seven eight', link: 'l1', at: now(), contact: false }];
    hg().requests = 2; bump(); await poll();
    ok(card('requests')?.textContent.includes('2 asking to join') && !card('alone'), 'group chat (admin): 2 asking to join, Review');
    await sandbox.ui.home('chats'); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-chat'] === HGID)?.textContent.includes('2 asking to join') && root.all().some((e) => /requests/.test(e.className) && e.textContent.includes('2')),
      'Chats: the home group\'s row says 2 asking to join; Requests counts them');
    await root.all().find((e) => /requests/.test(e.className)).click(); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-home-requests'] === HGID)?.textContent.includes('2 asking to join Porto'), 'Requests: a card per home group with people asking, Review');
    await root.all().find((e) => e.attrs['data-home-requests'] === HGID).all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Review').click(); await settle(); await poll();
    const rqc = (id) => root.all().find((e) => e.attrs['data-request'] === id);
    ok(h1() === 'Requests' && rqc('5')?.textContent.includes('zed') && rqc('5').textContent.includes('Not your contact') && rqc('5').textContent.includes('one · two · three · four') && rqc('6')?.textContent.includes('Agent'),
      'group requests: each with name, Not your contact, their four words; an agent marked');
    await rqc('5').all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Approve').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/approve' && b.group === HGID && b.id === '5') && !rqc('5'), 'group requests: Approve → POST /api/groups/approve {group, id}; gone');
    await rqc('6').all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Refuse').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/refuse' && b.id === '6') && has('Nothing waiting') && btn('Check now'), 'group requests: Refuse → POST /api/groups/refuse; then Nothing waiting, Check now');
    await btn('Check now').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/sync' && b.group === HGID), 'group requests: Check now → POST /api/groups/sync {group}');

    // Group info (the owner): members by role, the invite link and requests, settings, history, Hand over, Delete group.
    await sandbox.ui.home('chats'); await settle(); await sandbox.ui.go('group', HGID); await settle(); await poll();
    hg().members.push({ did: bo.did, name: 'bo', kind: 'human', role: 'member', me: false, contact: true }, { did: 'did:sigelo:zAg', name: 'scribe', kind: 'agent', role: 'moderator', me: false, contact: false }); bump();
    await sandbox.ui.go('group-info', HGID); await settle(); await poll();
    const mem = (d) => root.all().find((e) => e.attrs['data-member'] === d);
    const secs = root.all().filter((e) => e.className === 'sec').map((e) => e.textContent);
    ok(h1() === 'Porto' && has('A group at your relay') && root.all().some((e) => e.attrs['data-invite'] === HGID) && has('1 live · GRP-7Q4K-M2XD') && has('None waiting')
      && secs.join() === 'Members · 4,Settings,History for new members' && mem(ME)?.textContent.includes('Owner') && mem('did:sigelo:zAg')?.textContent.includes('Mod · Agent') && mem(ZED)
      && btn('Hand over') && btn('Delete group') && !btn('Leave group'),
      `group info (owner): Invite link (its code), Requests, Members with Owner and Mod and Agent marks, Settings, History for new members, Hand over, Delete group, no Leave (${secs})`);
    await mem(bo.did).click(); await settle();
    ok(sheet() && sh1() === 'bo' && btnS('Make admin') && btnS('Make moderator') && btnS('Remove bo') && btnS('Remove and ban bo'), 'a member\'s sheet (owner): Make admin, Make moderator, Remove, Remove and ban');
    await btnS('Make admin').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/role' && b.member === bo.did && b.role === 'admin') && mem(bo.did)?.textContent.includes('Admin'), 'Make admin → POST /api/groups/role {member, role: admin}; Admin shown');
    await mem(ZED).click(); await settle();
    void btnS('Remove and ban zed').click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Remove and ban zed?' && has('cannot join again'), 'Remove and ban asks, saying they cannot join again');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Remove and ban').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/kick' && b.member === ZED && b.bar === true) && !mem(ZED) && root.all().some((e) => e.attrs['data-barred'] === ZED) && has('Banned'),
      'Remove and ban → POST /api/groups/kick {member, bar: true}; under Banned');
    await root.all().find((e) => e.attrs['data-barred'] === ZED).all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Unban').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/unbar' && b.member === ZED) && !has('Banned'), 'Unban → POST /api/groups/unbar');
    // The event history (owner): one list grouped by day, a line and a detail each; a deleted text behind a tap; Show older.
    const T0 = now(), meE = { did: ME, name: 'You', me: true }, boE = { did: bo.did, name: 'bo', me: false }, zedE = { did: ZED, name: 'zed', me: false };
    HQ.events = [{ seq: 30, at: T0, kind: 'deleted', by: meE, target: boE, detail: { re: 'e'.repeat(16), own: false, sent: T0 - 60, text: 'the spam that was' } },
      { seq: 29, at: T0, kind: 'banned', by: meE, target: zedE, detail: { role: 'member', reason: 'spam' } },
      { seq: 20, at: T0 - 86400, kind: 'settings', by: meE, detail: { changed: { channel: true } } },
      { seq: 12, at: T0 - 86400, kind: 'joined', by: meE, target: boE, detail: { kind: 'human', link: 'l1', approve: 'auto' } },
      { seq: 11, at: T0 - 86400, kind: 'role', by: meE, target: zedE, detail: { from: 'member', to: 'moderator' } }];
    const evRow = root.all().find((e) => e.attrs['data-events'] === HGID);
    ok(evRow?.textContent.includes('Event history') && evRow.textContent.includes('Joins, removals, deletions, changes'), 'group info (owner): an Event history row');
    await evRow.click(); await settle(); await poll();
    const evs = () => root.all().filter((e) => e.attrs['data-event']), dsecs = root.all().filter((e) => e.className === 'sec').map((e) => e.textContent);
    ok(h1() === 'Event history' && calls.some(([, p, b]) => p === '/api/groups/events' && b.group === HGID && b.limit === 100) && evs().length === 5 && dsecs.join() === 'Today,Yesterday'
      && evs()[1].textContent.includes('You removed and banned zed') && evs()[1].textContent.includes('spam') && evs()[3].textContent.includes('bo joined') && evs()[3].textContent.includes('By link, let in at once')
      && evs()[4].textContent.includes('You made zed a moderator') && evs()[4].textContent.includes('Was a member') && evs()[2].textContent.includes('Only admins post: on') && longest() <= 40,
      `event history: POST /api/groups/events {group, limit}; grouped Today, Yesterday; a line and its detail each; no word over 40 characters (${dsecs}; ${longest()})`);
    ok(evs()[0].textContent.includes('You deleted a message by bo') && evs()[0].textContent.includes('Tap to show the deleted text') && !has('the spam that was'), 'a deleted message: who and whose; its text behind a tap');
    await evs()[0].click(); await settle();
    ok(evs()[0].textContent.includes('the spam that was'), 'a tap shows the text; ' + evs()[0].textContent);
    await btn('Show older').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/events' && b.limit === 200) && !btn('Show older'), 'Show older: asks for 100 more');
    hg().role = 'moderator'; bump(); await poll();
    ok(evs().length === 2 && evs().every((e) => ['deleted', 'banned'].includes(e.attrs['data-event'])) && has('As a moderator you see removals, bans, deletions and pins.'), 'a moderator: the removals, bans, deletions and pins, said');
    hg().role = 'member'; bump(); await poll(); await back(); await settle(); await poll();
    ok(!root.all().some((e) => e.attrs['data-events'] === HGID), 'a member: no Event history row');
    hg().role = 'owner'; bump(); await poll();
    await mem('did:sigelo:zAg').click(); await settle();
    void btnS('Remove scribe').click(); await settle(); await settle();
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Remove scribe').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/kick' && b.member === 'did:sigelo:zAg' && b.bar !== true) && !mem('did:sigelo:zAg'), 'Remove → POST /api/groups/kick {member} (no bar)');
    const sw = (t) => aria(t, 'INPUT');
    sw('Only admins post').checked = true; fire(sw('Only admins post'), 'change'); await settle(); await poll();
    sw('Approve new links automatically').checked = true; fire(sw('Approve new links automatically'), 'change'); await settle(); await poll();
    sw('Agents allowed').checked = false; fire(sw('Agents allowed'), 'change'); await settle(); await poll();
    sw('Pause agents after 20 in a row').checked = false; fire(sw('Pause agents after 20 in a row'), 'change'); await settle(); await poll();
    radio('always').checked = true; fire(radio('always'), 'change'); await settle(); await poll();
    const sets = calls.filter(([, p]) => p === '/api/groups/set').map(([, , b]) => `${b.key}=${b.value}`).join();
    ok(sets === 'channel=on,join=open,agents=off,brake=off,history=always', `settings: Only admins post, Approve new links automatically, Agents allowed, the pause, History for new members → POST /api/groups/set {key, value} (${sets})`);
    await btn('Hand over').click(); await settle();
    ok(sheet() && sh1() === 'Hand over' && has('To an admin: they become the owner.'), 'Hand over: a sheet of the admins');
    void root.all().find((e) => e.className === 'sheet').all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes('bo') && /row/.test(e.className)).click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Hand Porto over to bo?', 'Hand over asks, naming both');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Hand over').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/handover' && b.member === bo.did) && mem(bo.did)?.textContent.includes('Owner') && mem(ME)?.textContent.includes('Admin') && btn('Leave group') && !btn('Delete group') && !btn('Hand over'),
      'handed over: bo Owner, me Admin; Leave group now, no Hand over or Delete group');
    // As an admin, bo's sheet has nothing for me (the owner): no chevron, no sheet.
    await mem(bo.did)?.click(); await settle();
    ok(!sheet(), 'an admin cannot act on the owner: no sheet');
    // Back as owner for Delete group.
    Object.assign(hg(), { role: 'owner', mine: true }); hg().members.find((m) => m.me).role = 'owner'; hg().members.find((m) => m.did === bo.did).role = 'admin'; bump(); await poll();
    void btn('Delete group').click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Delete Porto for everyone?' && has('This cannot be undone.'), 'Delete group asks: for everyone, cannot be undone');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Delete group').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/end' && b.group === HGID) && card('ended') && btn('Delete chat') && !has('Settings'), 'Delete group → POST /api/groups/end; ended: said, Delete chat, no settings');
    await back();
    ok(card('ended')?.textContent.includes('The owner deleted this group') && noComposer(), 'ended chat: said, no composer');
    await btn('Delete chat').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/drop' && b.group === HGID) && h1() === 'Chats' && !root.all().some((e) => e.attrs['data-chat'] === HGID), 'Delete chat → POST /api/groups/drop; back on Chats, the row gone');

    // Join: the screen by its code (typed), what the group is, Ask to join; waiting; refused (no word: still waiting); Cancel.
    await sandbox.ui.go('group-join'); await settle(); await poll();
    const codeIn = kit(root).field('Group code or link');
    ok(h1() === 'Join a group' && codeIn && btn('Look up')?.disabled && has('Scan its QR'), 'join: a code or link box, Look up dark until typed, Scan its QR');
    codeIn.value = 'grp-aaaa-aaaa'; fire(codeIn, 'input'); await settle();
    await btn('Look up').click(); await settle(); await poll();
    ok(has('No group found for this code. It may have ended: ask for a new link.'), 'join: a code nobody parked: said in words');
    codeIn.value = 'grp-7q4k-m2xd'; fire(codeIn, 'input'); await settle();
    await btn('Look up').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/preview' && b.code === 'grp-7q4k-m2xd') && root.all().some((e) => e.attrs['data-preview'] === JGID) && has('Book club') && has('Owner: bo')
      && root.all().some((e) => /words4/.test(e.className) && e.textContent === words.replace(/ /g, '')) && has('Lives at relay.example.org. Link ends in 5 days.') && btn('Ask to join') && has('An admin lets you in.'),
      'join: POST /api/groups/preview {code}: the name, the owner and their four words, where it lives, when the link ends; Ask to join');
    await btn('Ask to join').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/join' && b.code === 'grp-7q4k-m2xd') && h1() === 'Book club' && card('joining')?.textContent.includes('Waiting for an admin') && btn('Check now') && btn('Cancel request')
      && noComposer(), 'join: POST /api/groups/join {code}; its chat: Waiting for an admin, Check now, Cancel request, no composer');
    await sandbox.ui.home('chats'); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-chat'] === JGID)?.textContent.includes('Waiting for an admin · relay.example.org'), 'Chats: a join waiting, and the home when it is not mine');
    await root.all().find((e) => e.attrs['data-chat'] === JGID).click(); await settle(); await poll();
    await btn('Check now').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/sync' && b.group === JGID) && card('joining'), 'refused (nothing on the wire): still waiting after Check now');
    await btn('Cancel request').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/drop' && b.group === JGID) && h1() === 'Chats' && !gOf(JGID), 'Cancel request → POST /api/groups/drop; back on Chats');

    // A link tapped in a chat: the join screen with it; an auto link says Join group. Then the states a member sees.
    MSGS[bo.did] = [{ n: 90, dir: 'in', text: 'come along: https://sigelo.io/join#GRP-8R5L-N3YE', at: now(), status: null }];
    await sandbox.ui.go('chat', bo.did); await settle(); await poll();
    const a = root.all().find((e) => e.tagName === 'A' && e.attrs.href === 'https://sigelo.io/join#GRP-8R5L-N3YE');
    let prevented = false;
    for (const f of a?.on.click ?? []) await f({ stopPropagation() {}, preventDefault() { prevented = true; } });
    await settle(); await poll();
    ok(prevented && h1() === 'Join a group' && has('Book club') && btn('Join group') && has('The link lets you in.'), 'a group link tapped in a chat: the join screen here (not the browser); an auto link: Join group');
    await btn('Join group').click(); await settle(); await poll();
    ok(card('joining')?.textContent.includes('Joining…') && has('An admin\'s app lets you in when it is online.'), 'joined by link (auto): Joining…, until an admin\'s app is online');
    const jg = gOf(JGID);
    Object.assign(jg, { status: 'member', role: 'member', joining: null, members: [{ did: bo.did, name: 'bo', kind: 'human', role: 'owner', me: false, contact: true }, { did: ME, name: 'me', kind: 'human', role: 'member', me: true, contact: false }],
      unread: 1, last: { name: 'bo', role: 'owner', kind: 'human', text: 'welcome', at: now(), mine: false } });
    GR.history[JGID] = [{ mid: '7'.repeat(16), seq: 9, re: null, from: bo.did, name: 'bo', role: 'owner', kind: 'human', tier: null, mine: false, operator: false, note: null, text: 'welcome', mentions: [], mentioned: false, via: null, photo: null, at: now() },
      { mid: '8'.repeat(16), seq: 10, re: null, from: bo.did, name: 'bo', role: 'owner', kind: 'human', tier: null, mine: false, operator: false, note: null, text: '', deleted: true, mentions: [], mentioned: false, via: null, photo: null, at: now() }];
    UNSEEN[JGID] = '7'.repeat(16); bump();
    await sandbox.ui.go('group', JGID); await settle(); await poll();
    const hm = root.all().filter((e) => /^msg /.test(e.className));
    const nl = root.all().find((e) => e.attrs['data-unseen'] !== undefined);
    ok(!card('joining') && hm[0]?.textContent.includes('bo · Owner') && hm[0].textContent.includes('welcome') && hm[1]?.textContent.includes('Message deleted') && nl?.textContent === 'New messages'
      && !noComposer() && root.all().find((e) => e.className === 'who')?.textContent.includes('2 members · relay.example.org'),
      `approved: the chat from the log: the sender with Owner, a deleted one said, "New messages" above the first unread, the composer (no attach yet); members and the home (${hm.map((m) => m.textContent).join(' | ')})`);
    const ht = aria('Message', 'TEXTAREA'); ht.value = 'thanks'; fire(ht, 'input');
    await aria('Send', 'BUTTON').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/groups/send' && b.group === JGID && b.text === 'thanks'), 'home group chat: Send → POST /api/groups/send {group, text}');
    jg.settings.channel = true; bump(); await poll();
    ok(card('channel')?.textContent === 'Only admins post here. You can react and vote.' && noComposer(), 'only admins post: a member\'s composer gives way to "Only admins post here."');
    jg.settings.channel = false;
    await sandbox.ui.go('group-info', JGID); await settle(); await poll();
    ok(btn('Leave group') && !btn('Delete group') && !btn('Hand over') && !root.all().some((e) => e.attrs['data-invite']) && aria('Only admins post', 'INPUT')?.disabled && btn('Ask for earlier messages') && has('New members can ask an admin for earlier messages.'),
      'group info (a member): Leave group; no invite, hand over or delete; settings shown, not changed; Ask for earlier messages');
    await btn('Ask for earlier messages').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/history' && b.group === JGID), 'Ask for earlier messages → POST /api/groups/history {group}');
    await mem(bo.did)?.click(); await settle();
    ok(!sheet(), 'a member cannot act on the owner: no sheet');
    void btn('Leave group').click(); await settle(); await settle();
    ok(sheet() && sh1() === 'Leave Book club?' && !sheet().all().some((e) => e.attrs['data-del-files'] !== undefined), 'Leave asks (a home group: its files live in its log, no files box)');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Leave group').at(-1).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/leave' && b.group === JGID) && card('left') && btn('Delete chat'), 'Leave → POST /api/groups/leave; left: said, Delete chat');
    for (const [o, st, words_] of [[{ status: 'removed', banned: false }, 'removed', 'You were removed from this group'], [{ status: 'removed', banned: true }, 'banned', 'removed from this group and banned'],
      [{ status: 'closed', ended: 'end' }, 'ended', 'The owner deleted this group']]) {
      Object.assign(jg, { ended: null, banned: false, ...o }); bump();
      await sandbox.ui.go('group', JGID); await settle(); await poll();
      ok(card(st)?.textContent.includes(words_) && btn('Delete chat') && noComposer(), `${st}: the chat says so, Delete chat, no composer`);
    }
    await sandbox.ui.home('chats'); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-chat'] === JGID)?.textContent.includes('Deleted by its owner'), 'Chats: an ended home group\'s row says so');
    // A GRP code typed in "Their code" goes to the join screen.
    await sandbox.ui.go('enter-code', { code: 'GRP-7Q4K-M2XD' }); await settle(); await poll(); await settle(); await poll();
    ok(h1() === 'Join a group' && has('Book club'), 'Their code: a GRP code goes to Join a group');
    GR.groups.splice(GR.groups.indexOf(jg), 1); bump();
    await sandbox.ui.home('chats'); await settle(); await poll();

    // ---- Step 8 (design/groups-build.md §5): an invitation over a pairing, one tap joins; Move of a group of contacts of mine
    // (its info), the moved one then under its home group (hidden in Chats, linked from the new chat); Add people of a home
    // group: contacts ticked, or its link (no group code).
    const IGID = 'e'.repeat(32), crew = GR.groups.find((x) => !x.v && x.mine && x.status === 'member');
    GR.groups.push(HG({ gid: IGID, name: 'Shipyard', status: 'invited', role: null, mine: false, owner: bo.did, owner_name: 'bo', members: [], invited: { by: bo.did, name: 'bo', at: now(), exp: now() + 30 * 86400 }, moved_from: null })); bump();
    await poll();
    ok(root.all().find((e) => e.attrs['data-chat'] === IGID)?.textContent.includes('bo invites you · Join'), 'Chats: an invitation over a pairing: "bo invites you · Join"');
    await sandbox.ui.go('group', IGID); await settle(); await poll();
    ok(card('invited')?.textContent.includes('bo invites you') && btn('Join') && btn('Decline') && noComposer(), 'its chat: who invites, Join (one tap) or Decline; no composer yet');
    routes['POST /api/groups/join'] = ((was) => (b) => { if (b.group !== IGID) return was(b); Object.assign(gOf(IGID), { status: 'joining', joining: { at: now(), approve: 'admin' } }); bump(); return { group: gOf(IGID), status: 'waiting', approve: 'admin', words }; })(routes['POST /api/groups/join']);
    await btn('Join').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/join' && b.group === IGID && b.code === undefined) && card('joining'), 'Join → POST /api/groups/join {group}: waiting for the inviter\'s app');
    Object.assign(gOf(IGID), { status: 'member', role: 'member', joining: null, members: [{ did: bo.did, name: 'bo', kind: 'human', role: 'owner', me: false, contact: true }, { did: ME, name: 'me', kind: 'human', role: 'member', me: true, contact: false }] }); bump();
    routes['POST /api/groups/move'] = (b) => { const g = gOf(b.group); Object.assign(g, { status: 'moved', moved: { gid: IGID, name: 'Shipyard', home: 'relay.sigelo.ai' } }); gOf(IGID).moved_from = g.gid; bump(); return { group: g, home: gOf(IGID), copies: [], unreached: [] }; };
    await sandbox.ui.go('group-info', crew.gid); await settle(); await poll();
    {
      // UX review 7: no Move card; the move is a row under the group's More options (its creator's only).
      const fold = root.all().find((e) => e.tagName === 'DETAILS' && e.attrs['data-group-more'] === crew.gid), mv = root.all().find((e) => e.attrs['data-move'] === crew.gid);
      ok(fold && mv && fold.all().includes(mv) && mv.tagName === 'BUTTON' && mv.textContent.startsWith('Move it to your relay') && !root.all().some((e) => e.className === 'card' && e.attrs['data-move'] !== undefined)
        && !has('home group') && !btn('Move to a home group'), 'group info of a group of contacts of mine: no Move card; "Move it to your relay" under More options');
    }
    void root.all().find((e) => e.attrs['data-move'] === crew.gid).click(); await settle(); await settle();
    ok(sheet() && sh1() === `Move ${crew.name}?`, 'Move asks first');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Move').at(-1).click(); await settle(); await poll(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/groups/move' && b.group === crew.gid) && h1() === 'Shipyard' && btn('Messages from before the move'), 'Move → POST /api/groups/move {group}; its home group\'s chat, the old messages a tap away');
    await sandbox.ui.home('chats'); await settle(); await poll();
    ok(!root.all().some((e) => e.attrs['data-chat'] === crew.gid) && root.all().some((e) => e.attrs['data-chat'] === IGID), 'Chats: the moved group under its home group, not a row of its own');
    await sandbox.ui.go('group', crew.gid); await settle(); await poll();
    ok(card('moved')?.textContent.includes('This group moved to your relay') && !has('home group') && btn('Open it') && noComposer(), 'the old chat: moved (no "home group" said), read-only, Open it');
    Object.assign(gOf(IGID), { role: 'owner', mine: true }); bump();
    await sandbox.ui.go('group-new', IGID); await settle(); await poll();
    ok(h1() === 'Add people' && has('Invite link') && !has('Make a group code'), 'Add people of a home group: contacts to tick, or its invite link (no group code)');
    await back();
    Object.assign(crew, { status: 'member' }); delete crew.moved; GR.groups.splice(GR.groups.indexOf(gOf(IGID)), 1); bump();
    await sandbox.ui.home('chats'); await settle(); await poll();
  }

  // ---- Home groups in the chat (design/groups-build.md step 7): reactions (long press, counts, who), edit and delete (mine; a
  // moderator's of another's, said by whom), the pinned bar and the pins list, polls (create, vote, take back, end), a file in
  // the log (up in chunks, the 8 MiB refusal, Open and Download), the group's picture and About (admins), channel mode.
  {
    const G7 = 'e'.repeat(32), bo = G_.contacts[0], M = (c) => c.repeat(16);
    const st7 = { name: 'Crew', about: '', avatar: null, channel: false, join: 'request', history: 'request', agents: true, brake: 20 };
    const g7 = { gid: G7, name: 'Crew', v: 2, home: 'relay.sigelo.ai', home_own: true, status: 'member', ended: null, banned: false, role: 'owner', mine: true, owner: ME, owner_words: 'a b c d', owner_name: null,
      settings: st7, brake: 20, pins: [M('1')], requests: 0, links: [], members: [{ did: ME, name: 'me', kind: 'human', role: 'owner', me: true, contact: false }, { did: bo.did, name: 'bo', kind: 'human', role: 'member', me: false, contact: true }],
      barred: [], joining: null, run: 0, quiet: false, ver: '1', unread: 0, notify: true, picture: null, last: null };
    GR.groups.push(g7); bump();
    const base = (o) => ({ seq: 1, re: null, from: bo.did, name: 'bo', role: 'member', kind: 'human', tier: null, mine: false, operator: false, note: null, mentions: [], mentioned: false, via: null, photo: null, at: now(), reactions: [], pinned: false, ...o });
    GR.history[G7] = [
      base({ mid: M('1'), text: 'Lunch at one', pinned: true, reactions: [{ emoji: '👍', n: 2, mine: true, who: ['You', 'bo'] }] }),
      base({ mid: M('2'), from: ME, name: 'me', role: 'owner', mine: true, text: 'Poll: Where?', poll: { question: 'Where?', options: ['Pizza', 'Soup'], multi: false, closed: false, tallies: [1, 0], voters: 1, mine: [] } }),
      base({ mid: M('3'), text: 'File: map.png', file: { name: 'map.png', size: 2048, type: 'image/png', sha256: 'f'.repeat(64), only: true } }),
      base({ mid: M('4'), from: ME, name: 'me', role: 'owner', mine: true, text: 'See you there' }),
      base({ mid: M('5'), text: '', deleted: true, deleted_by: 'cy' }),
    ];
    const PINS = () => GR.history[G7].filter((m) => m.pinned && !m.deleted).map((m) => ({ mid: m.mid, name: m.name, text: m.text, at: m.at }));
    const hist0 = routes['GET /api/groups/history'], ups = [];
    const said7 = [], tl = body.all().find((e) => e.className === 'toasts'), tlAppend = tl.append.bind(tl);
    tl.append = (x) => { said7.push(x.textContent); return tlAppend(x); };
    Object.assign(routes, {
      'GET /api/groups/history': (b, path) => ({ ...hist0(b, path), ...(path.includes(G7) && { pins: PINS() }) }),
      'POST /api/groups/react': (b) => { bump(); return { group: gOf(b.group) }; },
      'POST /api/groups/edit': (b) => { const m = GR.history[G7].find((x) => x.mid === b.mid); m.text = b.text; m.edited = true; bump(); return { group: gOf(b.group) }; },
      'POST /api/groups/delete': (b) => { const m = GR.history[G7].find((x) => x.mid === b.mid); Object.assign(m, { deleted: true, text: '' }); bump(); return { group: gOf(b.group) }; },
      'POST /api/groups/pin': (b) => { GR.history[G7].find((x) => x.mid === b.mid).pinned = b.on; bump(); return { group: gOf(b.group) }; },
      'POST /api/groups/vote': (b) => { const p = GR.history[G7].find((x) => x.mid === b.mid).poll; p.mine = b.choices; p.tallies = [1 + (b.choices.includes(0) ? 1 : 0), b.choices.includes(1) ? 1 : 0]; p.voters = 1 + (b.choices.length ? 1 : 0); bump(); return { group: gOf(b.group) }; },
      'POST /api/groups/poll_end': (b) => { GR.history[G7].find((x) => x.mid === b.mid).poll.closed = true; bump(); return { group: gOf(b.group) }; },
      'POST /api/groups/poll': (b) => { bump(); return { group: gOf(b.group), mid: M('6') }; },
      'POST /api/groups/file': (b) => { ups.push(b); const got = b.offset + Buffer.from(b.data, 'base64').length; return got < b.size ? { upload: b.upload, got, size: b.size } : { upload: b.upload, got, size: b.size, gid: b.group, mid: M('7'), seq: 9 }; },
      'GET /api/groups/file': (b, path) => { sandbox.gfile = path; return { name: 'map.png', type: 'image/png', size: 5, sha256: 'f'.repeat(64), data: Buffer.from('hello').toString('base64') }; },
      'POST /api/groups/avatar': (b) => { st7.avatar = b.remove ? null : { sha256: 'a'.repeat(64), type: b.type, w: b.w, h: b.h }; bump(); return { group: gOf(b.group) }; },
      'POST /api/groups/set': (b) => { st7[b.key] = b.key === 'channel' ? b.value === 'on' : b.value; bump(); return { group: gOf(b.group) }; },
    });
    const bub = (mid) => root.all().find((e) => e.attrs['data-mid'] === mid && /(^| )msg( |$)/.test(e.className));
    const sheetBtn = (t) => sheet()?.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(t));
    const lastCall = (p) => calls.filter(([, x]) => x === p).at(-1)?.[2];
    await sandbox.ui.go('group', G7); await settle(); await poll();

    // Reactions under a message: 👍 2, mine pressed; a tap takes mine back.
    const chip = bub(M('1'))?.all().find((e) => e.attrs['data-react'] === '👍');
    ok(chip?.textContent === '👍2' && chip.attrs['aria-pressed'] === 'true' && /react on/.test(chip.className), `a home group's message: its reactions, 👍 2, mine pressed (${chip?.textContent})`);
    await chip.click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/groups/react')) === JSON.stringify({ group: G7, mid: M('1'), emoji: '👍', on: false }), `a tap on my reaction → POST /api/groups/react {mid, emoji, on: false} (${JSON.stringify(lastCall('/api/groups/react'))})`);
    fire(bub(M('1')).all().find((e) => e.attrs['data-react'] === '👍'), 'contextmenu'); await settle();
    ok(sh1() === 'Reactions' && sheet().textContent.includes('You') && sheet().textContent.includes('bo'), 'a long press on a reaction: who (You, bo)');
    await aria('Close', 'BUTTON').click(); await settle();

    // The pinned bar: on top, the pinned message's line; a tap goes to it; the owner unpins.
    const bar = root.all().find((e) => e.className === 'pinbar');
    ok(bar?.textContent.includes('Pinned') && bar.textContent.includes('bo: Lunch at one') && bar.attrs['data-pins'] === '1', `the pinned bar: Pinned, bo: Lunch at one (${bar?.textContent})`);
    scroll.into = [];
    await bar.all().find((e) => e.className === 'pinb').click(); await settle();
    ok(scroll.into.some(([el]) => el.attrs['data-mid'] === M('1')), 'a tap on the pinned bar goes to the message');

    // A long press on my message: the quick reactions, Reply, Copy, Select text, Edit, Pin, Delete.
    fire(bub(M('4')), 'contextmenu'); await settle();
    const quick = sheet()?.all().filter((e) => /^qr/.test(e.className)).map((e) => e.textContent);
    ok(sh1() === 'Your message' && quick?.join('') === '👍❤️😂😮😢🙏' && ['Reply', 'Copy', 'Select text', 'Edit', 'Pin', 'Delete'].every((t) => sheetBtn(t)) && !sheetBtn('End poll'),
      `long press on mine: six quick reactions and More; Reply, Copy, Select text, Edit, Pin, Delete (${quick?.join(' ')})`);
    await sheet().all().find((e) => e.attrs['aria-label'] === 'React ❤️').click(); await settle(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/groups/react')) === JSON.stringify({ group: G7, mid: M('4'), emoji: '❤️', on: true }), 'a quick reaction → POST /api/groups/react {on: true}');
    fire(bub(M('4')), 'contextmenu'); await settle();
    await sheet().all().find((e) => e.attrs['aria-label'] === 'More reactions').click(); await settle(); await settle();
    ok(sh1() === 'React' && sheet().all().filter((e) => /^qr/.test(e.className)).length === 24, 'More: a grid of 24');
    await sheet().all().find((e) => e.attrs['aria-label'] === 'React 🚀').click(); await settle(); await settle(); await poll();
    ok(lastCall('/api/groups/react')?.emoji === '🚀', 'a reaction from More');
    fire(bub(M('4')), 'contextmenu'); await settle();
    await sheetBtn('Edit').click(); await settle(); await settle();
    const ebox = sheet()?.all().find((e) => e.tagName === 'TEXTAREA');
    ok(sh1() === 'Edit message' && ebox?.value === 'See you there', 'Edit: the text in a box');
    ebox.value = 'See you at one'; await btn('Save').click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/groups/edit')) === JSON.stringify({ group: G7, mid: M('4'), text: 'See you at one' }) && bub(M('4'))?.textContent.includes('edited'), 'Save → POST /api/groups/edit {mid, text}; the bubble says edited');
    fire(bub(M('4')), 'contextmenu'); await settle();
    await sheetBtn('Reply').click(); await settle(); await settle();
    ok(root.all().some((e) => e.className === 'quotebar' && !e.hidden), 'Reply from the sheet: the quote above the composer');
    await aria('Close', 'BUTTON')?.click?.(); await settle();

    // Another's message (I am the owner): Pin/Unpin, Delete for everyone, named.
    fire(bub(M('1')), 'contextmenu'); await settle();
    ok(sh1() === 'bo' && sheetBtn('Unpin') && !sheetBtn('Edit') && sheet().textContent.includes("bo's, for everyone; you are named"), 'long press on another\'s (owner): Unpin, Delete (named), no Edit');
    void sheetBtn('Delete').click(); await settle(); await settle();
    ok(sh1() === 'Delete bo\'s message?' && has('the group sees you deleted it'), 'Delete another\'s asks, saying the group sees who');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Delete').at(-1).click(); await settle(); await poll();
    ok(lastCall('/api/groups/delete')?.mid === M('1') && bub(M('1'))?.textContent.includes('Message deleted') && !root.all().some((e) => e.className === 'pinbar'), 'Delete → POST /api/groups/delete {mid}; said in place; the pin goes with it');
    ok(bub(M('5'))?.textContent.includes('Deleted by cy'), 'a message a moderator deleted: "Deleted by cy"');
    GR.history[G7][3].pinned = true; bump(); await poll();
    fire(bub(M('4')), 'contextmenu'); await settle();
    ok(sheetBtn('Unpin'), 'a pinned message of mine: Unpin');
    await aria('Close', 'BUTTON').click(); await settle();
    GR.history[G7][2].pinned = true; bump(); await poll();
    const bar2 = root.all().find((e) => e.className === 'pinbar');
    ok(bar2?.textContent.includes('Pinned · 1 of 2') && bar2.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'All'), `two pins: 1 of 2, All (${bar2?.textContent})`);
    await bar2.all().find((e) => e.className === 'pinb').click(); await settle();
    ok(root.all().find((e) => e.className === 'pinbar')?.textContent.includes('2 of 2'), 'a tap on the bar: the next pin');
    await root.all().find((e) => e.className === 'pinbar').all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'All').click(); await settle(); await poll();
    ok(h1() === 'Pinned' && root.all().filter((e) => e.attrs['data-pin']).length === 2 && btn('Unpin'), 'All: the pins list, Unpin (owner)');
    await btn('Unpin').click(); await settle(); await poll();
    ok(lastCall('/api/groups/pin')?.on === false && root.all().filter((e) => e.attrs['data-pin']).length === 1, 'Unpin from the list → POST /api/groups/pin {on: false}');
    await root.all().find((e) => e.attrs['data-pin']).click(); await settle(); await poll();
    ok(h1() !== 'Pinned', 'a tap on a pin: back to the chat');

    // A poll: the card, a tap votes, again takes it back; End poll.
    const opt = (i) => bub(M('2'))?.all().find((e) => e.attrs['data-opt'] === String(i));
    ok(bub(M('2'))?.textContent.includes('Where?') && bub(M('2')).textContent.includes('Poll · pick one') && opt(0)?.textContent.includes('Pizza') && opt(0).textContent.includes('1') && bub(M('2')).textContent.includes('1 voted'),
      `a poll: the question, pick one, each answer with its count, how many voted (${bub(M('2'))?.textContent})`);
    await opt(1).click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/groups/vote')) === JSON.stringify({ group: G7, mid: M('2'), choices: [1] }) && opt(1)?.attrs['aria-pressed'] === 'true', 'tap an answer → POST /api/groups/vote {choices: [1]}; mine marked');
    await opt(1).click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/groups/vote')?.choices) === '[]', 'tap it again → choices [] (the vote taken back)');
    fire(bub(M('2')), 'contextmenu'); await settle();
    void sheetBtn('End poll').click(); await settle(); await settle();
    ok(sh1() === 'End this poll?', 'End poll asks');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'End poll').at(-1).click(); await settle(); await poll();
    ok(lastCall('/api/groups/poll_end')?.mid === M('2') && bub(M('2'))?.textContent.includes('Final results') && opt(0)?.disabled, 'End poll → POST /api/groups/poll_end; Final results, no more votes');

    // The "+": Photo, File, Poll. A poll: a question, answers (Add an answer), one or many.
    const trayPick = (l) => root.all().find((e) => e.className === 'pick' && e.textContent === l);
    await aria('Attach', 'BUTTON').click(); await settle();
    ok(trayPick('Photo') && trayPick('File') && trayPick('Poll'), 'a home group\'s "+": Photo, File, Poll');
    await trayPick('Poll').click(); await settle(); await poll();
    const qf = kit(root).field('Question'), a1 = kit(root).field('Answer 1'), a2 = kit(root).field('Answer 2');
    ok(h1() === 'New poll' && qf && a1 && a2 && btn('Create poll')?.disabled && btn('Add an answer'), 'New poll: Question, two answers, Add an answer; Create poll dark until filled');
    qf.value = 'When?'; a1.value = 'Mon'; a2.value = 'Tue'; fire(a2, 'input');
    await btn('Add an answer').click(); await settle();
    const a3 = kit(root).field('Answer 3'); a3.value = 'Wed'; fire(a3, 'input');
    const mt = aria('Allow more than one answer', 'INPUT'); mt.checked = true; fire(mt, 'change');
    ok(!btn('Create poll').disabled, 'filled: Create poll ready');
    await btn('Create poll').click(); await settle(); await poll();
    ok(JSON.stringify(lastCall('/api/groups/poll')) === JSON.stringify({ group: G7, question: 'When?', options: ['Mon', 'Tue', 'Wed'], multi: true }) && h1() !== 'New poll', 'Create poll → POST /api/groups/poll {question, options, multi}; back to the chat');

    // A file: its bubble (name, size, Open, Download); a file over 8 MiB refused before anything goes; one in chunks.
    ok(bub(M('3'))?.textContent.includes('map.png · 2 KB') && bub(M('3')).all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Download'), `a file in the log: name and size, Download (${bub(M('3'))?.textContent})`);
    await bub(M('3')).all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Download').click(); await settle(); await settle();
    ok(sandbox.gfile === `/api/groups/file?group=${G7}&mid=${M('3')}` && said7.includes('Downloaded map.png'), `Download → GET /api/groups/file {group, mid} (${sandbox.gfile})`);
    const fileIn = root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'file' && e.attrs['aria-label'] === 'A file');
    fileIn.files = [{ name: 'big.iso', size: 9 * 2 ** 20, type: 'application/octet-stream', arrayBuffer: async () => new ArrayBuffer(0) }];
    fire(fileIn, 'change'); await settle(); await poll();
    ok(has('Up to 8 MiB in a group. big.iso is 9.0 MB.') && ups.length === 0, 'a file over 8 MiB: refused here, the limit said, nothing sent');
    const bytes = new Uint8Array(200 * 1024).map((_, i) => i % 251);
    fileIn.files = [{ name: 'notes.pdf', size: bytes.length, type: 'application/pdf', arrayBuffer: async () => bytes.buffer }];
    fire(fileIn, 'change'); for (let i = 0; i < 6; i++) { await settle(); } await poll();
    const back_ = Buffer.concat(ups.map((u) => Buffer.from(u.data, 'base64')));
    ok(ups.length === 3 && ups.every((u, i) => u.group === G7 && u.upload === ups[0].upload && u.size === bytes.length && u.offset === i * 96 * 1024 && u.name === 'notes.pdf' && u.type === 'application/pdf') && back_.equals(Buffer.from(bytes)) && said7.includes('notes.pdf sent'),
      `a file of 200 KiB: POST /api/groups/file in 3 chunks of 96 KiB, one upload id, then "sent" (${ups.length})`);

    // Forward and Share… from a home group (UI-API.md "Forwards"): the sheet's two rows; a text to a contact, this group and a
    // group of contacts, one refused (its posting rules: the one sentence, in its row; the others go, the refused one stays
    // picked); a file in the log to this group (chunks, fwd at the first) and to a contact (no transfers on this page: said);
    // Share… without the Android app: the page's share sheet when it takes files, else the download; a text: Copy.
    {
      const crew = GR.groups.find((x) => !x.v && x.status === 'member'), gsends = [], tsends = [], fwdRow = (id) => root.all().find((e) => e.attrs['data-fwd'] === id);
      const gsWas = routes['POST /api/groups/send'], sWas = routes['POST /api/send'];
      routes['POST /api/groups/send'] = (b) => { if (b.group === crew.gid) return { __error: { check: 'group_role', message: 'group_role: not allowed' } }; gsends.push(b); return { gid: b.group, mid: M('8'), copies: [], via_creator: [], unreached: [] }; };
      routes['POST /api/send'] = (b) => { tsends.push(b); return { n: 98, at: now(), kind: 'out', did: b.to, id: 'x', text: b.text, status: 'sent', label: 'forwarded' }; };
      fire(bub(M('4')), 'contextmenu'); await settle();
      ok(sheetBtn('Forward') && sheetBtn('Share…'), 'a home group\'s message held: Forward and Share…');
      void sheetBtn('Forward').click(); await settle(); await settle(); await poll();
      ok(h1() === 'Forward to…' && root.all().some((e) => e.attrs['data-fwd-preview'] === 'text' && e.textContent === 'See you at one') && fwdRow(G7) && fwdRow(crew.gid) && fwdRow(bo.did), 'Forward to…: the text, contacts and groups (this one too)');
      for (const id of [bo.did, G7, crew.gid]) { await fwdRow(id).click(); await settle(); }
      await btn('Send to 3').click(); for (let i = 0; i < 6; i++) await settle(); await poll();
      const refused = root.all().find((e) => e.attrs['data-fwd-refused']);
      ok(JSON.stringify(tsends) === JSON.stringify([{ to: bo.did, text: 'See you at one', fwd: true }]) && JSON.stringify(gsends) === JSON.stringify([{ group: G7, text: 'See you at one', fwd: true }])
        && h1() === 'Forward to…' && refused?.attrs['data-fwd-refused'] === '1' && refused.textContent === 'Forwarded to 2. Not sent to 1: see why below.'
        && fwdRow(crew.gid)?.textContent.includes('Your role in this group cannot do that.') && fwdRow(crew.gid).attrs['aria-pressed'] === 'true' && fwdRow(bo.did).attrs['aria-pressed'] === 'false' && btn('Send'),
        `Send to 3: a contact (POST /api/send {fwd}), a home group (POST /api/groups/send {fwd}); the group that refused says why in its row and stays picked (${refused?.textContent} | ${fwdRow(crew.gid)?.textContent})`);
      await aria('Close', 'BUTTON').click(); await settle(); await poll();
      ok(h1() !== 'Forward to…', 'Close leaves Forward to…');
      // The mark on my forward in a home group (this page's own: gfwd).
      GR.history[G7].push(base({ mid: M('9'), from: ME, name: 'me', role: 'owner', mine: true, text: 'Passed on', fwd: true })); bump(); await poll();
      ok(bub(M('9'))?.all().some((e) => e.className === 'fwd' && e.textContent === 'Forwarded') && !bub(M('4'))?.all().some((e) => e.className === 'fwd'), 'a forward of mine in a home group: "Forwarded" over it');
      GR.history[G7].pop(); bump(); await poll();
      // A file in the log: to this group (chunks, fwd and the name at the first) and to a contact (no transfers here: said).
      ups.length = 0;
      fire(bub(M('3')), 'contextmenu'); await settle();
      void sheetBtn('Forward').click(); await settle(); await settle(); await poll();
      ok(root.all().some((e) => e.attrs['data-fwd-preview'] === 'file' && e.textContent.includes('map.png')), 'Forward of a file in the log: its name and size');
      await fwdRow(G7).click(); await settle(); await fwdRow(bo.did).click(); await settle();
      await btn('Send to 2').click(); for (let i = 0; i < 6; i++) await settle(); await poll();
      ok(ups.length === 1 && ups[0].group === G7 && ups[0].fwd === true && ups[0].name === 'map.png' && ups[0].offset === 0 && Buffer.from(ups[0].data, 'base64').toString() === 'hello' && sandbox.gfile === `/api/groups/file?group=${G7}&mid=${M('3')}`
        && fwdRow(bo.did)?.textContent.includes('Files can\'t be forwarded from here.') && !fwdRow(G7)?.textContent.includes('forwarded from here'),
        `a file: read (GET /api/groups/file), up to the home group with fwd: true; to a contact where this page moves no files: "Files can't be forwarded from here." (${JSON.stringify(ups.map((u) => [u.group, u.fwd, u.name]))})`);
      await aria('Close', 'BUTTON').click(); await settle(); await poll();
      // Share… in a browser: a text with no share sheet → Copy; the page's share sheet (navigator.share) for a text and a file
      // it takes (canShare); a file it does not take → the download.
      const nav = sandbox.navigator, shared = [];
      sandbox.copied = null;
      fire(bub(M('4')), 'contextmenu'); await settle(); void sheetBtn('Share…').click(); await settle(); await settle();
      ok(sandbox.copied === 'See you at one', `Share… of a text, no share sheet here: copied (${sandbox.copied})`);
      nav.share = async (d) => { shared.push(d); }; nav.canShare = (d) => Array.isArray(d.files) && sandbox.canFiles === true;
      fire(bub(M('4')), 'contextmenu'); await settle(); void sheetBtn('Share…').click(); await settle(); await settle();
      sandbox.canFiles = true;
      fire(bub(M('3')), 'contextmenu'); await settle(); void sheetBtn('Share…').click(); await settle(); await settle(); await settle();
      ok(shared.length === 2 && shared[0].text === 'See you at one' && shared[1].files?.[0]?.name === 'map.png' && shared[1].files[0].type === 'image/png' && shared[1].files[0].size === 5,
        `Share… in a browser: navigator.share {text}; a file it takes: navigator.share {files: [map.png]} (${JSON.stringify(shared.map((x) => x.text ?? x.files?.[0]?.name))})`);
      sandbox.canFiles = false; said7.length = 0;
      fire(bub(M('3')), 'contextmenu'); await settle(); void sheetBtn('Share…').click(); await settle(); await settle(); await settle();
      ok(shared.length === 2 && said7.includes('Downloaded map.png'), `a file the share sheet does not take: the download (${said7})`);
      delete nav.share; delete nav.canShare; delete sandbox.canFiles;
      routes['POST /api/groups/send'] = gsWas; routes['POST /api/send'] = sWas;
    }

    // Group info: the group's picture (an admin's, for everyone) and About.
    await sandbox.ui.go('group-info', G7); await settle(); await poll();
    await aria('Group picture', 'BUTTON').click(); await settle();
    ok(sh1() === 'Group picture' && has('Everyone in the group sees it.'), 'group info (admin): the picture sheet is the group\'s, for everyone');
    await aria('Close', 'BUTTON').click(); await settle();
    await root.all().find((e) => e.attrs['data-about-edit'] !== undefined).click(); await settle();
    const abox = sheet()?.all().find((e) => e.tagName === 'TEXTAREA');
    ok(sh1() === 'About' && abox?.attrs.maxlength === '500', 'About: a box of up to 500 characters');
    abox.value = 'Lunch crew.'; await btn('Save').click(); await settle(); await poll();
    ok(lastCall('/api/groups/set')?.key === 'about' && lastCall('/api/groups/set')?.value === 'Lunch crew.' && root.all().some((e) => e.attrs['data-about'] !== undefined && e.textContent === 'Lunch crew.'), 'Save → POST /api/groups/set {key: about}; shown under the name');

    // Channel mode, a member: no composer, "+" gone; reactions and votes stay; no Reply.
    Object.assign(g7, { role: 'member', mine: false }); g7.members[0].role = 'member'; st7.channel = true;
    GR.history[G7][1].poll.closed = false; bump();
    await sandbox.ui.go('group', G7); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-state'] === 'channel')?.textContent === 'Only admins post here. You can react and vote.' && !opt(0)?.disabled, 'channel mode (a member): no composer, "You can react and vote"; the poll open');
    fire(bub(M('3')), 'contextmenu'); await settle();
    ok(sh1() === 'bo' && sheet().all().some((e) => e.attrs['aria-label'] === 'React 👍') && !sheetBtn('Reply') && !sheetBtn('Pin') && !sheetBtn('Delete'), 'channel mode (a member): a long press reacts; no Reply, Pin or Delete');
    await aria('Close', 'BUTTON').click(); await settle();
    tl.append = tlAppend;
    routes['GET /api/groups/history'] = hist0;
    GR.groups.splice(GR.groups.indexOf(g7), 1); bump();
    await sandbox.ui.home('chats'); await settle(); await poll();
  }

  // ---- Settings → Relay (Monerujo's node picker): the one in use marked, the public list on demand, Test before OK
  {
    await tabBtn('me').click(); await settle(); await poll();
    ok(h1() === 'Me' && has('My code and my QR') && has('People and teams') && has('Devices and computers') && aria('Settings', 'BUTTON'), 'Me: who I am, My code and my QR, People and teams, Devices and computers, Settings');
    await aria('Settings', 'BUTTON').click(); await settle(); await poll();
    ok(h1() === 'Settings' && ['Wallet', 'Backup and recovery', 'Relay', 'Chats and history', 'Lock', 'Appearance', 'About'].every(has) && has(`Version ${PKG_VERSION}`), 'Settings: Wallet, Backup and recovery, Relay, Chats and history, Lock, Appearance, About');
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Relay')).click(); await settle(); await poll();
    ok(h1() === 'Relay' && root.all().some((e) => e.attrs['data-relay'] === 'relay.sigelo.ai' && e.attrs['aria-pressed'] === 'true') && btn('Show the public list') && has('keeps undelivered ones for 7 days'), 'relay: the one in use marked, the public list on demand, how long it keeps messages');
    await btn('Show the public list').click(); await settle();
    ok(root.all().some((e) => e.attrs['data-relay'] === 'relay.example.org'), 'relay: the public list read (GET /api/relays)');
    await btn('Add a relay').click(); await settle();
    const custom = kit(root).field('Another relay');
    custom.focus(); custom.value = 'down.exa';
    await poll();
    ok(focus.el === custom && root.contains(custom) && custom.value === 'down.exa', 'relay: the field being typed in keeps the focus across the screen drawn again');
    custom.value = 'wss://relay.example.org/mqtt';
    await btn('Test').click(); await settle();
    ok(calls.some(([m, p, b]) => p === '/api/relays/test' && b.relay === 'relay.example.org'), 'relay: a wss:// address on 443 is read as its relay name (the host)');
    custom.value = 'down.example.org';
    await btn('OK').click(); await settle();
    ok(has('No answer: cannot reach the relay') && !calls.some(([m, p, b]) => p === '/api/settings' && m === 'POST'), 'relay: OK tests first: a relay that does not answer is not taken (No answer, why)');
    custom.value = 'relay.example.org';
    await btn('OK').click(); await settle(); await poll();
    ok(calls.some(([m, p, b]) => m === 'POST' && p === '/api/settings' && b.relay === 'relay.example.org') && root.all().some((e) => e.attrs['data-relay'] === 'relay.example.org' && e.attrs['aria-pressed'] === 'true') && !btn('OK'),
      'relay: a relay that answers is tested, then taken (POST /api/settings); the field closes');
    // One not in the public list, then another relay in use: the one added stays in the list (0.1.16).
    await btn('Add a relay').click(); await settle();
    kit(root).field('Another relay').value = 'own.example.net';
    await btn('OK').click(); await settle(); await poll();
    await root.all().find((e) => e.attrs['data-relay'] === 'relay.sigelo.ai').click(); await settle(); await poll();
    ok(root.all().some((e) => e.attrs['data-relay'] === 'own.example.net' && e.attrs['aria-pressed'] === 'false' && e.textContent.includes('added')) && root.all().some((e) => e.attrs['data-relay'] === 'relay.sigelo.ai' && e.attrs['aria-pressed'] === 'true'),
      'relay: a relay added, then the default taken again: the added one stays listed (added)');
    await back();
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Chats and history')).click(); await settle(); await poll();
    const rs = aria('Send seen receipts', 'INPUT');
    ok(h1() === 'Chats and history' && has('New people\'s messages') && aria('Just a count', 'INPUT')?.checked && aria('Show when I\'m online', 'INPUT')?.checked === false && rs?.checked === true
      && !aria('Notifications', 'INPUT') && !aria('Contacts can call me', 'INPUT') && btn('Clear all chat history…'), 'Settings → Chats and history: new people\'s messages (Just a count), Show when I\'m online (off), Send seen receipts (on), Clear; no Notifications switch, no calls default');
    rs.checked = false; fire(rs, 'change'); await settle();
    const qu = aria('Quiet', 'INPUT'); qu.checked = true; fire(qu, 'change'); await settle();
    ok(calls.some(([m, p, b]) => m === 'POST' && p === '/api/settings' && b.seen_receipts === false) && calls.some(([m, p, b]) => m === 'POST' && p === '/api/settings' && b.new_tier === 'quiet')
      && SET.seen_receipts === false && has('Off: they see one tick, never when you read'), 'Send seen receipts off, Quiet for new people → POST /api/settings {seen_receipts: false}, {new_tier: quiet}');
    await back();
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Wallet')).click(); await settle(); await poll();
    const wsw = aria('Wallet for Sigelo', 'INPUT');
    wsw.checked = true; fire(wsw, 'change'); await settle();
    await back(); await back();
    ok(h1() === 'Me' && root.all().filter((e) => e.attrs['data-tab']).map((e) => e.kids.at(-1).textContent).join() === 'Chats,Agents,Wallet,Me', 'Settings → Wallet on: the Wallet tab shows');
    ok(calls.some(([m, p, b]) => m === 'POST' && p === '/api/settings' && b.wallet === true) && SET.wallet === true, 'Settings → Wallet on → POST /api/settings {wallet: true} (the profile\'s setting, not this device\'s)');
    await tabBtn('wallet').click(); await settle(); await poll();
    ok(h1() === 'Wallet' && has('This phone has no wallet yet') && !has('XMR'), 'Wallet on this phone (GET /api/wallet where: none): "This phone has no wallet yet", no balance');
  }

  // ---- pass 3: Agents with the keeper of this computer (GET /api/keeper): the allowances
  // card and line (Wallet on only), Needs you, a payment request approved in 2 taps (task 4), an agent's page (last
  // activity, its four words, the allowance), its keeper settings (the four, then Advanced; Save, Restart), the keeper
  // elsewhere, Revoke in 4 taps (task 10), Enrol in 4 (task 3), a contact's kind (This is an agent)
  {
    const ADDR = '5' + 'B'.repeat(94), NONCE = 'ab'.repeat(16), SCOUT = 'did:sigelo:zscout' + '0'.repeat(40), SADDR = '7' + 'E'.repeat(94);
    G_.mine.push(person('scout', { did: SCOUT, tier: 'own', ours: true, presence: 'own', kind: 'agent', kind_set: false, last: { dir: 'in', text: 'Found 3 trips', at: now() - 120, status: null } }));
    W_.workers.push({ worker: W_.workers.length, name: 'scout', did: SCOUT, original: SCOUT, words: 'harvest ivory comet nine', rank: null, placed: 'remote', at: now() - 30 * 86400, status: 'enrolled', revoked: null, seen: null, tier: 'own', contact: SCOUT, local: null, online: true, last_seen: null, attested_until: now() + 40 * 86400, enrolling: null });
    const SW = W_.workers.at(-1).worker;
    const K_ = { state: 'here', keepers: [{ id: 'keeper', did: 'did:sigelo:zKeeper', net: 'stagenet', port: 38090, approvers: [ME], me_approver: true, restart: { command: 'systemctl --user restart sigelo-keeper-keeper.service', can: true } }],
      agents: [{ keeper: 'keeper', name: 'scout', worker: SW, did: SCOUT, account: 1, per_tx_max: '100000000000', per_period_max: '500000000000', period_seconds: 2592000, rate_per_minute: 3, approval_above: '20000000000', max_delegates: 0,
        allow: [{ kind: 'addr', addr: ADDR, label: 'seat-hold' }], spent: '120000000000', remaining: '380000000000', window_start: now() - 2592000,
        paused: false, address: SADDR, balance: '250000000000', unlocked_balance: '250000000000', incoming: [{ ts: now() - 600, amount: '250000000000', txid: 'c3'.repeat(32), status: 'received', index: 0 }] }],
      requests: [{ keeper: 'keeper', nonce: NONCE, agent: 'scout', worker: SW, amount: '30000000000', to: ADDR, purpose: 'seat-hold service', ref: 'r1', iat: now() - 60, exp: now() + 3500 }] };
    const KS = { k: K_, live: false };
    Object.assign(routes, {
      'GET /api/keeper': () => KS.k,
      'POST /api/keeper/agent': (b) => { Object.assign(K_.agents[0], Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'keeper' && k !== 'agent' && k !== 'allow'))); return { saved: true, keeper: 'keeper', agent: 'scout', live: KS.live, restart: K_.keepers[0].restart }; },
      'POST /api/keeper/approvers': (b) => ({ saved: true, keeper: b.keeper, approvers: b.me ? [ME] : [], restart: K_.keepers[0].restart }),
      'POST /api/keeper/approve': (b) => { K_.requests = K_.requests.filter((r) => r.nonce !== b.nonce); return { approved: true, keeper: b.keeper, nonce: b.nonce, agent: 'scout', amount: '30000000000', next: '' }; },
      'POST /api/keeper/refuse': (b) => { K_.requests = K_.requests.filter((r) => r.nonce !== b.nonce); return { refused: true, keeper: b.keeper, nonce: b.nonce, exp: now() + 3500, logged: true, told: true }; },
      'POST /api/keeper/restart': (b) => ({ restarted: true, keeper: b.keeper }),
      'POST /api/kind': (b) => { const c = [...G_.mine, ...G_.contacts].find((x) => x.did === b.contact); Object.assign(c, { kind: b.kind, kind_set: true }); return { did: c.did, kind: b.kind, kind_set: true }; },
    });
    const walletOff = () => { SET.wallet = false; };
    await tabBtn('chats').click(); await settle(); await poll();
    await tabBtn('agents').click(); await settle(); await poll(); await poll();
    const scoutRow = () => rows().find((e) => e.textContent.includes('scout') && e.attrs['data-worker'] === String(SW));
    const reqRow = () => root.all().find((e) => e.attrs['data-request'] === NONCE);
    const card = () => root.all().find((e) => e.attrs['data-allowances'] !== undefined);
    const secs6 = () => root.all().filter((e) => e.className === 'sec').map((e) => e.textContent).join();
    ok(h1() === 'Agents' && !card() && secs6() === 'Yours,Friends\' agents,Waiting for you' && reqRow()?.textContent.includes('scout asks to pay 0.03 XMR') && reqRow().textContent.includes('seat-hold service')
      && scoutRow()?.textContent.includes('0.12 of 0.50 XMR this month') && scoutRow().textContent.includes('Online') && calls.some(([m, p]) => m === 'GET' && p === '/api/keeper'),
      `Agents (Wallet on, mockup 06): Yours, Friends' agents, Waiting for you (scout asks to pay 0.03 XMR, its reason); the allowance on scout's row, no sum card (GET /api/keeper) (${secs6()})`);
    {
      const sc = G_.mine.find((c) => c.did === SCOUT);
      sc.host = { at: now(), fields: [{ key: 'model', value: 'opus', options: [{ value: 'opus', label: 'Opus' }] }, { key: 'effort', value: 'high', options: [{ value: 'high', label: 'High' }] }] }; await poll();
      ok(/Online · Opus, high effort/.test(scoutRow()?.textContent ?? '') && scoutRow().textContent.includes('0.12 of 0.50 XMR this month') && scoutRow().tagName === 'BUTTON',
        `Agents, a row of mine: its name, online, its model and effort, its allowance (${scoutRow()?.textContent})`);
      delete sc.host;
      const ana = G_.mine.find((c) => c.name === 'ana'), anaRow = root.all().find((e) => e.attrs['data-own-agent'] === ana?.did);
      ok(!ana || (anaRow?.textContent.includes('ana') && !root.all().some((e) => e.attrs['data-their-agent'] === ana.did)), 'Agents: an agent paired as mine (no worker) is under Yours too, never a friend\'s');
      if (anaRow) { await anaRow.click(); await settle(); await poll(); ok(root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'] === 'agent' && h1() === 'ana', 'Agents: its row opens the one agent page'); await back(); }
    }
    walletOff(); await poll();
    ok(!card() && !scoutRow()?.textContent.includes('XMR') && !scoutRow()?.textContent.includes('on another machine') && reqRow(), 'Wallet off: no allowance line; Waiting for you stays (an approval is not the wallet)');
    SET.wallet = true;
    await poll();
    // Task 4: the request, then Approve.
    let taps = 0;
    await reqRow().click(); taps++; await settle(); await poll();
    ok(h1() === 'Payment request' && has('scout asks to pay') && has('0.03 XMR') && has('seat-hold service') && has('seat-hold') && btn('Approve') && btn('Refuse'), 'a payment request: who, how much, for what, to whom (its allowlist label), Approve / Refuse');
    await btn('Approve').click(); taps++; await settle(); await poll();
    ok(taps === 2 && calls.some(([m, p, b]) => p === '/api/keeper/approve' && b.keeper === 'keeper' && b.nonce === NONCE) && has('Approved') && has('scout pays it the next time it asks'),
      'task 4, 2 taps: the Needs you row, Approve → POST /api/keeper/approve {keeper, nonce}; Approved');
    await btn('Done').click(); await settle(); await poll();
    ok(h1() === 'Agents' && !reqRow(), 'Done: back on Agents, nothing waiting');
    K_.requests.push({ keeper: 'keeper', nonce: 'cd'.repeat(16), agent: 'scout', worker: SW, amount: '40000000000', to: ADDR, purpose: 'a table', ref: 'r2', iat: now() - 30, exp: now() + 3500 });
    sandbox.ui.go('approve', { keeper: 'keeper', nonce: 'cd'.repeat(16) }); await settle(); await poll();
    void btn('Refuse').click(); await settle();
    const whyIn = kit(root).field('Why (scout reads it)');
    ok(sheet() && sh1() === 'Refuse 0.04 XMR?' && has('scout is told in its chat, with your reason.') && whyIn, 'Refuse: a sheet naming the amount, that scout is told, a reason to give');
    whyIn.value = 'not this month';
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Refuse').at(-1).click(); await settle(); await poll();
    ok(calls.some(([m, p, b]) => p === '/api/keeper/refuse' && b.nonce === 'cd'.repeat(16) && b.reason === 'not this month') && has('Refused') && has('Not paid. The keeper refuses this payment until') && has('scout was told in its chat.'),
      'Refuse → POST /api/keeper/refuse {keeper, nonce, reason}; Refused: the keeper refuses it, scout told in its chat');
    await btn('Done').click(); await settle(); await poll();
    // The agent's page and its keeper settings.
    await scoutRow().click(); await settle(); await poll();
    ok(h1() === 'scout' && has('Allowance') && has('0.12 of 0.50 XMR') && has('Asks you above 0.02 XMR · up to 0.10 XMR a payment · pays 1 payee') && btn('Change limits') && btn('Pause') && has('Last activity') && has('Messaged you') && has('Found 3 trips')
      && has('Identity words') && has('The agent\'s own identity, not the pairing.') && !has('Its four words') && has('harvest · ivory · comet · nine') && btn('Message') && btn('Revoke scout'), 'an agent\'s page: the allowance card (Change limits, Pause), Last activity (its last message), its identity words (named apart from the pairing\'s), Message, Revoke');
    ok(has('Address') && root.all().some((e) => e.attrs['data-agent-address'] === SADDR) && has(SADDR) && btn('Copy') && has('0.25 XMR in its account · 0.38 left this month')
      && has('Send Monero here from any wallet: it is this agent\'s to spend within its limits.') && has('Received 0.25 XMR') && has('In its account'),
      'agent page: the Address card above Allowance (its (i, 0), QR, Copy, what its account holds, the one line); money received in Last activity');
    void btn('Pause').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/keeper/agent' && b.paused === true && b.agent === 'scout') && !sheet() && has('Paused') && has('scout can\'t pay anyone') && btn('Resume'),
      'Pause: at once, never asked (braking is quick) → POST /api/keeper/agent {paused: true}; the card says Paused, Resume');
    void btn('Resume').click(); await settle();
    ok(sheet() && sh1() === 'Resume scout?' && btn('Resume scout'), 'Resume: one confirmation tap (Resume scout?)');
    await btn('Resume scout').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/keeper/agent' && b.paused === false) && !has('can\'t pay anyone') && btn('Pause'), 'Resume confirmed → POST {paused: false}; Pause again');
    await root.all().find((e) => e.attrs['data-allowance'] !== undefined).click(); await settle(); await poll();
    const fld = kit(root).field;
    ok(h1() === 'scout\'s allowance' && fld('Per payment')?.value === '0.10' && fld('Per period')?.value === '0.50' && fld('Each')?.value === '2592000' && has('Who it may pay') && has('seat-hold')
      && fld('Ask me before paying more than')?.value === '0.02' && has('Advanced') && fld('Payments per minute')?.value === '3' && fld('Agents it may add under itself')?.value === '0'
      && aria('I approve its payments', 'INPUT')?.checked === true && has('keeper settings are re-entered') && btn('Save') && !btn('Save').disabled,
      'keeper settings: per payment, per period (and the period), who it may pay, ask me above; Advanced: per minute, delegates, approvers (I approve); the recovery fact; Save never disabled');
    fld('Per payment').value = 'abc'; fire(fld('Per payment'), 'blur');
    ok(has('Enter an amount in XMR, like 0.25'), 'a field left wrong says how to fix it, under it (on leaving it)');
    await btn('Save').click(); await settle();
    ok(!calls.some(([, p, b]) => p === '/api/keeper/agent' && b.per_tx_max) && has('Fix the fields marked above, then save.'), 'Save with a field wrong: nothing written, said where');
    fld('Per payment').value = '0.05'; fire(fld('Per payment'), 'input');
    void btn('Save').click(); await settle();
    ok(sheet() && sh1() === 'Save scout\'s limits?' && has('Up to 0.05 XMR a payment, 0.50 XMR this month; asks you above 0.02 XMR; pays 1 payee.') && !calls.some(([, p, b]) => p === '/api/keeper/agent' && b.per_tx_max),
      'Save: one confirmation tap first, saying what is set; nothing sent yet');
    await btn('Save limits').click(); await settle(); await poll();
    const saved = calls.find(([, p, b]) => p === '/api/keeper/agent' && b.per_tx_max)?.[2];
    ok(saved?.keeper === 'keeper' && saved.agent === 'scout' && saved.per_tx_max === '50000000000' && saved.per_period_max === '500000000000' && saved.approval_above === '20000000000' && saved.rate_per_minute === 3
      && JSON.stringify(saved.allow) === JSON.stringify([{ addr: ADDR, label: 'seat-hold' }]) && has('Saved.') && has('This keeper is from before 0.1.15: it uses it after a restart.') && btn('Restart the keeper'),
      `Save, to a keeper from before 0.1.15 → POST /api/keeper/agent in atomic units, the allowlist as the keeper writes it; Saved, Restart the keeper (${JSON.stringify(saved)})`);
    await btn('Restart the keeper').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/keeper/restart' && b.keeper === 'keeper'), 'Restart the keeper → POST /api/keeper/restart');
    KS.live = true;
    void btn('Save').click(); await settle(); await btn('Save limits').click(); await settle(); await poll();
    ok(has('Saved.') && has('The keeper uses it from its next payment.') && !btn('Restart the keeper'), 'Save, to a keeper that re-reads its policy (0.1.15): "uses it from its next payment", no Restart');
    const me_ = aria('I approve its payments', 'INPUT'); me_.checked = false; fire(me_, 'change'); await settle();
    ok(calls.some(([, p, b]) => p === '/api/keeper/approvers' && b.me === false), 'Advanced → I approve its payments off → POST /api/keeper/approvers {me: false}');
    await back();
    // The keeper on another computer (this app): said, no fake numbers.
    KS.k = { state: 'elsewhere' };
    await sandbox.ui.go('agent', SW); await settle(); await poll();
    await sandbox.ui.go('agent-allowance', SW); await settle(); await poll();
    ok(has('Set this on the computer that runs the keeper.') && !has('0.12 of') && !btn('Save'), 'keeper elsewhere: "Set this on the computer that runs the keeper", no numbers, no Save');
    KS.k = { state: 'elsewhere', via: null };
    await sandbox.ui.go('agent', SW); await settle(); await poll();
    ok(has('Set this on the computer that runs the keeper.') && has('Pair the computer that runs the keeper: Me → Devices and computers.') && !has('Send Monero here'), 'a phone with no paired computer: where to pair the computer that runs the keeper');
    KS.k = { state: 'elsewhere', via: { computer: 'desk', error: 'desk isn\'t answering.' } };
    await sandbox.ui.go('agent', SW); await settle(); await poll();
    ok(has('Its keeper runs on desk. desk isn\'t answering.'), 'a phone whose paired computer does not answer: which computer runs its keeper');
    SET.wallet = false; KS.k = K_; await poll();
    ok(has('Turn on Wallet to see scout\'s address and set its allowance.') && btn('Turn on Wallet') && !has(SADDR), 'Wallet off: the agent page says Turn on Wallet, no address');
    SET.wallet = true;
    {
      // UX review 3 (mockup 03): one agent page from the three doors (the chat's gear, the Agents tab's row, a group's member
      // row); its name and kind the same in every view, renamed once here.
      const scr = () => root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'], secs = () => root.all().filter((e) => e.className === 'sec').map((e) => e.textContent).join();
      const scout = G_.mine.find((c) => c.did === SCOUT), GID = 'f'.repeat(32);
      GR.groups.push({ gid: GID, name: 'Trips', status: 'member', ver: 1, brake: 20, creator: G_.contacts[0].did, creator_name: 'bo', mine: false, foreign: false, run: 0, unread: 0, quiet: false, last: null,
        members: [{ did: ME, name: 'creator', role: 'human', me: true, contact: false }, { did: G_.contacts[0].did, name: 'bo', role: 'human', me: false, contact: true }, { did: SCOUT, name: 'scout-in-roster', role: 'agent', me: false, contact: true }] }); bump();
      Object.assign(routes, {
        'POST /api/agents/rename': (b) => { const w = W_.workers.find((x) => x.worker === b.worker); w.name = b.name; const c = [...G_.mine, ...G_.contacts].find((x) => x.did === w.contact); if (c) c.name = b.name; return { worker: b.worker, name: b.name }; },
        'POST /api/rename': (b) => { const c = [...G_.mine, ...G_.contacts].find((x) => x.did === b.contact); c.name = b.name; return { did: c.did, name: b.name }; },
      });
      const doors = [];
      await sandbox.ui.go('chat', SCOUT); await settle(); await poll();
      await root.all().find((e) => e.className === 'who').click(); await settle(); await poll();
      doors.push([scr(), h1(), secs()]); await back();
      await sandbox.ui.go('agents'); await settle(); await poll();
      await scoutRow().click(); await settle(); await poll();
      doors.push([scr(), h1(), secs()]); await back();
      await sandbox.ui.go('group-info', GID); await settle(); await poll();
      const mrow = () => root.all().find((e) => e.attrs['data-member'] === SCOUT);
      ok(mrow()?.textContent.startsWith('scout') && !mrow().textContent.includes('scout-in-roster') && mrow().tagName === 'BUTTON', `a group's member row: my agent by the name given here, not the roster's (${mrow()?.textContent})`);
      await mrow().click(); await settle(); await poll();
      doors.push([scr(), h1(), secs()]); await back();
      ok(doors.every((d) => d[0] === 'agent' && d[1] === 'scout' && d[2] === doors[0][2]) && doors[0][2].startsWith('Settings,Session,Address,Allowance') && doors[0][2].includes('Its messages and alerts,About'),
        `one page: the gear, the Agents row and the group's member row land on the same page (${JSON.stringify(doors)})`);
      // One name: renamed on its page (a name the keeper takes: the worker, its contact follows), shown in every view.
      await sandbox.ui.go('agent', SCOUT); await settle(); await poll();
      await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Rename')).click(); await settle();
      sheet().all().find((e) => e.tagName === 'INPUT').value = 'scouty';
      await btn('Save').click(); await settle(); await poll();
      ok(calls.some(([, p, b]) => p === '/api/agents/rename' && b.worker === SW && b.name === 'scouty') && h1() === 'scouty', 'one name: Rename on the page → POST /api/agents/rename {worker, name}');
      const names = async () => {
        const out = [];
        await sandbox.ui.go('chat', SCOUT); await settle(); await poll(); out.push(root.all().find((e) => e.className === 'who')?.all().find((e) => e.tagName === 'B')?.textContent); await back();
        await sandbox.ui.go('agents'); await settle(); await poll(); out.push(rows().find((e) => e.attrs['data-worker'] === String(SW))?.all().find((e) => e.tagName === 'B')?.textContent);
        await sandbox.ui.go('group-info', GID); await settle(); await poll(); out.push(mrow()?.all().find((e) => e.tagName === 'B')?.textContent); await back();
        await sandbox.ui.go('agent', SW); await settle(); await poll(); out.push(h1()); await back();
        return out;
      };
      const n1 = await names();
      ok(n1.every((x) => x === 'scouty'), `one name: the chat, the Agents row, the group row and its page all say scouty (${n1})`);
      // A name the keeper's rule does not take: the contact's name, which every view shows.
      await sandbox.ui.go('agent', SW); await settle(); await poll();
      await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Rename')).click(); await settle();
      sheet().all().find((e) => e.tagName === 'INPUT').value = 'Scout Two';
      await btn('Save').click(); await settle(); await poll(); await back();
      const n2 = await names();
      ok(calls.some(([, p, b]) => p === '/api/rename' && b.contact === SCOUT && b.name === 'Scout Two') && n2.every((x) => x === 'Scout Two'), `one name: "Scout Two" → POST /api/rename on its contact; every view says it (${n2})`);
      // One kind: an agent of mine stays an agent wherever a kind was chosen.
      scout.kind = 'person'; scout.kind_set = true; await poll();
      await sandbox.ui.go('chat', SCOUT); await settle(); await poll();
      const chatAv = root.all().find((e) => e.className === 'who')?.all().find((e) => /^av/.test(e.className))?.className;
      await back();
      ok(chatAv === 'av ag' && /^av ag/.test(scoutRow()?.all().find((e) => /^av/.test(e.className))?.className ?? 'av ag'), `one kind: my agent with kind person chosen still shows the agent mark (${chatAv})`);
      scout.kind = 'agent'; scout.kind_set = false; scout.name = 'scout'; W_.workers.find((x) => x.worker === SW).name = 'scout';
      GR.groups.pop(); bump(); await poll();
    }
    // Task 10: revoke from Chats in 4 taps (Agents, the agent, Revoke, Revoke in the sheet).
    await sandbox.ui.go('chats'); await settle(); await poll();
    taps = 0;
    await tabBtn('agents').click(); taps++; await settle(); await poll();
    await scoutRow().click(); taps++; await settle(); await poll();
    void btn('Revoke scout').click(); taps++; await settle();
    ok(sheet() && sh1() === 'Revoke scout?' && btn('Keep scout'), 'Revoke scout: the confirm sheet names it, Keep scout');
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Revoke scout').at(-1).click(); taps++; await settle(); await poll();
    ok(taps === 4 && calls.some(([, p, b]) => p === '/api/agents/revoke' && b.worker === SW), 'task 10, 4 taps: Agents, scout, Revoke scout, Revoke scout (confirmed) → POST /api/agents/revoke');
    // Task 3: enrol from Chats in 5 taps (Agents, Add an agent, Enrol one of mine, Make a code, They match), the code with QR and Share, the words on both sides.
    await sandbox.ui.go('chats'); await settle(); await poll();
    taps = 0;
    await tabBtn('agents').click(); taps++; await settle(); await poll();
    await btn('Add an agent').click(); taps++; await settle();
    // UX review 8, the rule: Enrol for one of mine (its key derived from my words), Add for anyone else's (a code or a link).
    const addRow = (k) => sheet()?.all().find((e) => e.attrs['data-add'] === k);
    ok(sh1() === 'Add an agent' && addRow('enrol')?.textContent === 'Enrol one of mineIts key comes from my words' && addRow('enrol').tagName === 'BUTTON'
      && addRow('code')?.textContent === 'Add someone\'s agentWith a code or a link' && addRow('code').tagName === 'BUTTON',
      `Add an agent: a chooser, "Enrol one of mine" (its key comes from my words) and "Add someone's agent" (a code or a link) (${addRow('enrol')?.textContent}, ${addRow('code')?.textContent})`);
    await addRow('code').click(); await settle(); await poll();
    ok(h1() === 'Enter their code' && !sheet(), 'Add someone\'s agent → Enter their code (a code or its link)');
    await back();
    { const wr = routes['GET /api/agents/workers']; routes['GET /api/agents/workers'] = () => ({ ...wr(), seat: 'elsewhere' }); await poll();
      await btn('Add an agent').click(); await settle();
      ok(addRow('enrol')?.tagName === 'DIV' && addRow('enrol').className.includes('dim') && addRow('enrol').textContent.includes('enrol it on the device that signs in as you') && addRow('code')?.tagName === 'BUTTON' && !btn('Add an agent').disabled,
        `Add an agent, the seat elsewhere: still there (someone's agent); Enrol one of mine grayed with where (${addRow('enrol')?.textContent})`);
      routes['GET /api/agents/workers'] = wr;
      await aria('Close', 'BUTTON').click(); await settle(); await poll(); }
    await btn('Add an agent').click(); await settle(); await poll();
    await addRow('enrol').click(); taps++; await settle(); await poll();
    kit(root).field('Agent name').value = 'notes';
    await btn('Make a code').click(); taps++; await settle(); await poll();
    const nw = W_.workers.at(-1);
    ok(h1() === 'Code for notes' && btn('Share') && btn('Copy') && has('Give it to notes: share it, or let it scan the QR.'), 'enrol: the code, Share and Copy, the QR to scan');
    Object.assign(nw.enrolling, { state: 'words', code: null, command: null, words: 'harvest ivory comet nine' }); await poll();
    ok(h1() === 'Same words on notes?' && has('harvest') && btn('They differ'), 'enrol: its four words, to compare with the ones the agent shows');
    await btn('They match').click(); taps++; await settle();
    Object.assign(nw.enrolling, { state: 'enrolled', words_ok: true }); Object.assign(nw, { status: 'enrolled', contact: null }); await poll();
    ok(taps === 5 && has('notes is ready') && btn('Done')?.className === 'btn pri' && !calls.some(([, p, b]) => p === '/api/send' && b.to === nw.did), 'task 3, 5 taps: Agents, Add an agent, Enrol one of mine, Make a code, They match; ready, Done first, no first message sent');
    await btn('Done').click(); await settle(); await poll();
    // A contact's kind: set by hand in Chat settings; the mark follows the API's kind.
    const cy = G_.contacts.find((c) => c.name === 'cy');
    await sandbox.ui.go('chat-info', cy.did); await settle(); await poll();
    const kindR = (t) => aria(t, 'INPUT');
    ok(kindR('A person')?.checked === true && kindR('An agent')?.checked === false && kindR('A support desk')?.checked === false && has('This is'), 'Chat settings: "This is", three choices, A person for a person');
    kindR('An agent').checked = true; fire(kindR('An agent'), 'change'); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/kind' && b.contact === cy.did && b.kind === 'agent') && kindR('An agent')?.checked === true, 'An agent → POST /api/kind {contact, kind: agent}');
    await sandbox.ui.go('chats'); await settle(); await poll();
    ok(chatRow('cy')?.textContent.includes('Agent') && chatRow('cy').all().some((e) => /\bag\b/.test(e.className)), 'Chats: cy now carries the agent mark and "Agent"');
    await sandbox.ui.go('chat-info', cy.did); await settle(); await poll();
    kindR('A support desk').checked = true; fire(kindR('A support desk'), 'change'); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/kind' && b.contact === cy.did && b.kind === 'desk') && kindR('A support desk')?.checked === true, 'A support desk → POST /api/kind {contact, kind: desk}');
    await sandbox.ui.go('chats'); await settle(); await poll();
    ok(chatRow('cy')?.textContent.includes('Support desk') && chatRow('cy').all().some((e) => /\bag\b/.test(e.className)), `Chats: a desk carries the agent mark and "Support desk" (${chatRow('cy')?.textContent})`);
    await sandbox.ui.go('chat', cy.did); await settle(); await poll();
    ok(root.all().find((e) => e.className === 'who')?.textContent.includes('support desk') && !aria('Call', 'BUTTON'), 'its chat: "support desk" under the name, no Call button');
    Object.assign(cy, { kind: 'agent' });
  }

  // ---- pass 4: the Wallet of a computer (GET /api/wallet ready), every sync state
  // (syncing with progress, synced, can't reach the node, can't reach the wallet service; the balance greyed "as of" until
  // synced; Send only once synced), the allowance lines with the same state, Receive (task 8), Send (task 9), Pay in a chat
  // (task 5), History and a payment, Settings → Wallet with prices on, the node, the wallet service, approvers, the allowances
  // screen and Top up, the keeper's seen addresses under "Who it may pay"
  {
    const ADDR2 = '5' + 'C'.repeat(94), MINE = '7' + 'D'.repeat(94), TX1 = 'a1'.repeat(32), TX2 = 'b2'.repeat(32), TX3 = 'c3'.repeat(32);
    const bo = G_.contacts.find((c) => c.name === 'bo'), t0 = now();
    SET.wallet = true;
    const base = { on: true, where: 'here', ready: true, service: { kind: 'keeper', keeper: 'keeper', url: 'http://127.0.0.1:38083/json_rpc', account: 2 }, node: 'node.example.org:38089', net: 'stagenet', payees: {} };
    const syncing = { ...base, sync: { state: 'syncing', height: 3510000, chain: 3512160, behind: 2160, behind_s: 259200, progress: 0.4, synced_at: t0 - 3 * 86400, checked_at: t0 },
      balance: { total: '912000000000', unlocked: '912000000000', blocks_to_unlock: 0, at: t0 - 3 * 86400, current: false } };
    const syncedV = { ...base, sync: { state: 'synced', height: 3512160, chain: 3512160, behind: 0, behind_s: 0, progress: null, synced_at: t0 - 120, checked_at: t0 },
      balance: { total: '912000000000', unlocked: '812000000000', blocks_to_unlock: 6, at: t0, current: true } };
    const nodeDown = { ...base, sync: { state: 'node', height: 3512100, chain: null, behind: 0, behind_s: 0, progress: null, synced_at: t0 - 600, checked_at: t0, detail: 'timeout' },
      balance: { ...syncedV.balance, current: false, at: t0 - 600 } };
    const walletDown = { ...base, sync: { state: 'wallet', detail: 'no answer', synced_at: t0 - 600, checked_at: t0 }, balance: { total: '912000000000', unlocked: '812000000000', at: t0 - 600, current: false } };
    const HIST = { entries: [
      { txid: TX2, dir: 'in', amount: '100000000000', fee: '0', at: null, height: null, confirmations: 0, status: 'pending', address: MINE, note: '', contact: null, contact_name: null },
      { txid: TX1, dir: 'in', amount: '250000000000', fee: '0', at: t0 - 3600, height: 3512100, confirmations: 60, status: 'confirmed', address: MINE, note: 'Concert tickets', contact: null, contact_name: null },
      { txid: TX3, dir: 'out', amount: '50000000000', fee: '30000000', at: t0 - 86400, height: 3511400, confirmations: 700, status: 'confirmed', address: ADDR2, note: 'For the deposit', contact: bo.did, contact_name: 'bo' }] };
    const REV = { n: 0 };
    WAL.v = syncing;
    Object.assign(routes, {
      'POST /api/wallet/sync': () => WAL.v,
      'GET /api/wallet/history': () => HIST,
      'GET /api/wallet/tx': (b, path) => ({ ...HIST.entries.find((e) => path.includes(e.txid)), suggested: 10, double_spend: false }),
      'POST /api/wallet/receive': () => ({ address: MINE, index: 7, account: 2 }),
      'POST /api/wallet/label': (b) => ({ index: b.index, note: b.note }),
      'POST /api/wallet/review': (b) => ({ id: `r${++REV.n}`, exp: now() + 600, to: b.to.addr ?? 'agent-address', contact: b.to.contact ?? null, agent: b.to.agent ?? null, amount: b.amount === 'all' ? '812000000000' : b.amount, fee: '30000000', total: String(BigInt(b.amount === 'all' ? '812000000000' : b.amount) + 30000000n), note: b.note ?? '', all: b.amount === 'all' }),
      'POST /api/wallet/send': (b) => { const r = calls.filter(([, p]) => p === '/api/wallet/review').at(-1)[2]; return { sent: true, txids: [TX3], amount: r.amount === 'all' ? '812000000000' : r.amount, fee: '30000000', to: r.to.addr ?? 'agent-address', contact: r.to.contact ?? null, agent: r.to.agent ?? null, note: r.note ?? '', told: !!r.to.contact }; },
      'POST /api/send': (b) => ({ n: 99, at: now(), kind: 'out', did: b.to, id: 'x', text: b.text, status: 'sent' }),
      'GET /api/price': () => (SET.prices ? { on: true, currency: SET.currency ?? 'EUR', rate: { EUR: 150, CHF: 141 }[SET.currency ?? 'EUR'], at: now() - 60, source: 'CoinGecko', stale: false } : { on: false, currency: SET.currency ?? null }),
      'GET /api/wallet/nodes': () => ({ in_use: 'node.example.org:38089', nodes: [{ url: 'node.example.org:38089', ok: true, height: 3512160, ms: 80, in_use: true, behind: 0, from: 'keeper' }, { url: 'my-node.home.example:18089', ok: true, height: 3512100, ms: 300, in_use: false, behind: 60, from: 'added' }] }),
      'POST /api/wallet/node': (b) => routes['GET /api/wallet/nodes'](),
      'GET /api/wallet/services': () => ({ current: { kind: 'keeper', keeper: 'keeper', url: 'http://127.0.0.1:38083/json_rpc', account: 2, chosen: true }, why: null, unreadable: null, rpc: null,
        keepers: [{ keeper: 'keeper', url: 'http://127.0.0.1:38083/json_rpc', net: 'stagenet', error: null, accounts: [{ index: 0, label: 'Primary account', balance: '0', held: null }, { index: 1, label: 'scout', balance: '380000000000', held: 'scout' }, { index: 2, label: 'me', balance: '912000000000', held: null }] }] }),
      'POST /api/wallet/service': () => routes['GET /api/wallet/services'](),
    });
    const syncAttr = () => root.all().find((e) => e.attrs['data-sync'] !== undefined)?.attrs['data-sync'];
    const balEl = () => root.all().find((e) => e.attrs['data-balance'] !== undefined);
    await sandbox.ui.go('chats'); await settle(); await poll();
    // Task 7 (1 tap): the balance, from Chats. Syncing: the progress, the balance greyed "as of", Send disabled and why.
    let taps = 0;
    await tabBtn('wallet').click(); taps++; await settle(); await poll();
    ok(taps === 1 && h1() === 'Wallet' && syncAttr() === 'syncing' && has('Syncing… 3 days behind') && root.all().some((e) => e.attrs.role === 'progressbar' && e.attrs['aria-valuenow'] === '40')
      && balEl()?.attrs['data-balance'] === 'stale' && has('0.9120') && has('as of ') && btn('Send')?.disabled === true && has('Send works once your wallet is synced.') && calls.some(([m, p]) => m === 'GET' && p === '/api/wallet'),
      'task 7, 1 tap: Wallet; syncing: "Syncing… 3 days behind" with progress (40%), the balance greyed "as of …", Send disabled, said why (GET /api/wallet: the sync starts)');
    // The allowance lines carry the same state (Agents, the agent's page).
    const SCOUT_W = W_.workers.find((w) => w.name === 'scout');
    SCOUT_W.status = 'enrolled'; SCOUT_W.revoked = null;
    await tabBtn('agents').click(); await settle(); await poll(); await poll();
    const sRow = rows().find((e) => e.attrs['data-worker'] === String(SCOUT_W.worker));
    ok(sRow?.textContent.includes('0.12 of 0.50 XMR this monthSyncing… 3 days behind') && sRow.all().some((e) => e.attrs['data-sync'] === 'syncing') && !root.all().some((e) => e.attrs['data-allowances'] !== undefined),
      'Agents: the allowance line on the row carries the wallet\'s state (Syncing… 3 days behind); no sum card (mockup 06)');
    await sRow.click(); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-allowance-card'] !== undefined)?.textContent.includes('Syncing… 3 days behind'), 'the agent\'s page: its allowance card carries the same state');
    // Can't reach the node; can't reach the wallet service: said, Retry (POST /api/wallet/sync), the last balance greyed.
    WAL.v = nodeDown;
    await sandbox.ui.go("wallet"); await settle(); await poll();
    ok(syncAttr() === 'node' && has('Can\'t reach the node') && has('Your wallet\'s node (node.example.org:38089) doesn\'t answer') && btn('Retry') && balEl()?.attrs['data-balance'] === 'stale' && btn('Send').disabled,
      'node down: "Can\'t reach the node", which, Retry; the balance greyed; Send disabled');
    await btn('Retry').click(); await settle();
    ok(calls.some(([m, p]) => m === 'POST' && p === '/api/wallet/sync'), 'Retry → POST /api/wallet/sync');
    WAL.v = walletDown; sandbox.ui.go('wallet'); await settle(); await poll();
    ok(syncAttr() === 'wallet' && has('Can\'t reach the wallet service') && has('monero-wallet-rpc') && balEl()?.attrs['data-balance'] === 'stale', 'wallet service down: "Can\'t reach the wallet service", the last balance greyed');
    // Synced: current, Send on, History with its states.
    WAL.v = syncedV; sandbox.ui.go('wallet'); await settle(); await poll();
    const txRows = () => root.all().filter((e) => e.attrs['data-tx'] !== undefined);
    ok(syncAttr() === 'synced' && has('Synced 2 min ago') && balEl()?.attrs['data-balance'] === 'current' && !has('as of') && btn('Send')?.disabled === false && has('0.1000 XMR arriving or locked')
      && txRows().length === 3 && txRows()[0].textContent.includes('Waiting for confirmation') && txRows()[1].textContent.includes('Concert tickets') && txRows()[1].textContent.includes('+0.2500')
      && txRows()[2].textContent.includes('To bo') && txRows()[2].textContent.includes('−0.0500') && has('Agents\' allowances') && has('0.38 XMR left of 0.50 this month'),
      'synced: "Synced 2 min ago", the balance current, Send ready, what is still locked; History (waiting for confirmation, received with its note, sent to bo); the allowances card');
    await txRows()[1].click(); await settle(); await poll();
    ok(h1() === 'Received' && has('+0.25 ') && has('Concert tickets') && has('Confirmed') && has('paid by the sender') && has(`Transaction ${TX1}`), 'a payment: Received, the amount, its note, Confirmed, the fee paid by the sender, the transaction');
    await back();
    // Task 8 (2 taps from Chats): Wallet, Receive: a new address, its QR, Share, Copy; an amount and a note go in the request.
    await sandbox.ui.go('chats'); await settle(); await poll();
    taps = 0;
    await tabBtn('wallet').click(); taps++; await settle(); await poll();
    await btn('Receive').click(); taps++; await settle(); await poll();
    ok(taps === 2 && h1() === 'Receive' && root.all().some((e) => e.attrs['data-address'] !== undefined && e.textContent === MINE) && btn('Share') && btn('Copy') && has('A new address each time keeps payers from linking you.')
      && calls.some(([m, p]) => p === '/api/wallet/receive'), 'task 8, 2 taps: Wallet, Receive → POST /api/wallet/receive: the address, its QR, Share, Copy');
    kit(root).field('Ask for an amount (optional)').value = '0.1'; kit(root).field('Note (optional)').value = 'Concert tickets';
    await btn('Copy').click(); await settle();
    ok(sandbox.copied === `monero:${MINE}?tx_amount=0.1&tx_description=Concert%20tickets` && calls.some(([, p, b]) => p === '/api/wallet/label' && b.index === 7 && b.note === 'Concert tickets'),
      `Receive: Copy gives the monero: request with the amount and the note; the note kept with the address (POST /api/wallet/label) (${sandbox.copied})`);
    // Task 9 (Wallet, Send, Review, Send: 4 taps, the address pasted; Scan makes 5): review, then send.
    await sandbox.ui.go('chats'); await settle(); await poll();
    taps = 0;
    await tabBtn('wallet').click(); taps++; await settle(); await poll();
    await btn('Send').click(); taps++; await settle(); await poll();
    ok(h1() === 'Send' && has('To a contact') && has('Or to an address') && btn('Scan') && btn('Send all') && has('You have 0.8120 XMR spendable'), 'Send: to a contact, or an address (Scan), Amount with what you have, Send all');
    const fs = kit(root).field;
    fs('Monero address').value = 'nonsense'; fire(fs('Monero address'), 'blur');
    ok(has('Paste their whole Monero address (95 or 106 characters).'), 'Send: an address left wrong says how to fix it');
    fs('Monero address').value = ADDR2; fire(fs('Monero address'), 'input'); fs('Amount (XMR)').value = '0.25'; fs('Note (optional)').value = 'rent';
    await btn('Review').click(); taps++; await settle(); await poll();
    const rv = calls.filter(([, p]) => p === '/api/wallet/review').at(-1)?.[2];
    ok(h1() === 'Check and send' && rv?.to?.addr === ADDR2 && rv.amount === '250000000000' && rv.note === 'rent' && has('0.25 XMR') && has('0.00003 XMR') && has('5CCC…CCCC') && has('Check the first and last 4 characters with the person.'),
      `Review → POST /api/wallet/review {to: {addr}, amount (atomic), note}: Check and send, the amount, the network fee, the address's ends (${JSON.stringify(rv)})`);
    await btn('Send 0.25 XMR').click(); taps++; await settle(); await poll();
    ok(taps === 4 && calls.some(([, p, b]) => p === '/api/wallet/send' && b.id === `r${REV.n}`) && has('Sent 0.25 XMR') && has('It shows in History.') && btn('Back to Wallet'),
      'task 9, 4 taps (the address pasted): Wallet, Send, Review, Send 0.25 XMR → POST /api/wallet/send {id}: Sent, Back to Wallet');
    await btn('Back to Wallet').click(); await settle(); await poll();
    ok(h1() === 'Wallet', 'Back to Wallet');
    // Task 5 (4 taps from Chats: the chat, Pay, Review, Send): to the address bo sent in this chat; the payment shown in the chat.
    const tm = now() - 300;
    MSGS[bo.did] = [{ n: 10, dir: 'in', at: tm, iat: tm, text: `Here's my address: monero:${ADDR2}`, label: '', status: null, code: null, detail: null, link: null }];
    await sandbox.ui.go('chats'); await settle(); await poll();
    taps = 0;
    await chatRow('bo').click(); taps++; await settle(); await poll();
    await btn('Pay').click(); taps++; await settle(); await poll(); await poll();
    ok(h1() === 'Pay bo' && has('To the address bo sent you in this chat (5CCC…CCCC).') && kit(root).field('Note (bo sees it)'), 'Pay bo: the address bo sent in the chat (signed by their key), the amount, a note bo sees');
    kit(root).field('Amount (XMR)').value = '0.05'; kit(root).field('Note (bo sees it)').value = 'Dinner';
    await btn('Review').click(); taps++; await settle(); await poll();
    const pv = calls.filter(([, p]) => p === '/api/wallet/review').at(-1)?.[2];
    ok(h1() === 'Check and send' && pv?.to?.contact === bo.did && pv.to.addr === ADDR2 && pv.amount === '50000000000' && has('bo ✓') && has('Sent to the address bo\'s identity gave in your chat, so nobody can swap it.'),
      `Pay → POST /api/wallet/review {to: {contact, addr}}: Check and send, To bo ✓ (${JSON.stringify(pv)})`);
    await btn('Send 0.05 XMR').click(); taps++; await settle(); await poll();
    ok(taps === 4 && has('Sent 0.05 XMR') && has('bo sees it in your chat. Confirmed in about 2 minutes.') && btn('Back to the chat'), 'task 5, 4 taps: the chat, Pay, Review, Send 0.05 XMR: bo sees it in your chat');
    MSGS[bo.did].push({ n: 11, dir: 'out', at: now(), iat: null, text: `Paid you 0.05 XMR: Dinner. Transaction ${TX3.slice(0, 4)}…${TX3.slice(-4)}.`, label: '', status: 'sent', code: null, detail: null, link: null, pay: { txid: TX3, amount: '50000000000', note: 'Dinner' } });
    sandbox.seq = 2;
    await btn('Back to the chat').click(); await settle(); await poll();
    const payB = root.all().find((e) => e.attrs['data-pay'] === TX3);
    ok(h1() !== 'Check and send' && payB?.textContent.includes('You paid') && payB.textContent.includes('0.05 XMR') && payB.textContent.includes('Dinner · confirmed'), `Back to the chat: the payment in the chat, You paid 0.05 XMR, Dinner · confirmed (${payB?.textContent})`);
    // The same from the "+": Attach, Pay, Review, Send (4 taps inside the chat).
    void aria('Attach', 'BUTTON').click(); await settle();
    const payPick = root.all().find((e) => e.className === 'pick' && e.textContent === 'Pay');
    ok(payPick && root.all().find((e) => e.className === 'tray')?.hidden === false, 'the "+": Pay among the choices, the Wallet on');
    await payPick.click(); await settle(); await poll(); await poll();
    ok(h1() === 'Pay bo', 'Attach → Pay: Pay bo (then Review, Send: 4 taps inside the chat)');
    // No address from them: said, Ask in the chat, or paste one.
    const cy = G_.contacts.find((c) => c.name === 'cy');
    MSGS[cy.did] = [];
    await sandbox.ui.go('pay', cy.did); await settle(); await poll(); await poll();
    ok(has('cy hasn\'t sent you a Monero address in this chat.') && btn('Ask in the chat') && kit(root).field('Their Monero address'), 'Pay with no address from them: said; Ask in the chat; or paste theirs');
    await btn('Ask in the chat').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/send' && b.to === cy.did && /Monero address/.test(b.text)), 'Ask in the chat → POST /api/send to them, asking for an address');
    // Settings → Wallet: prices off by default; on: the note (who learns what), the currency; ≈ beside amounts; node, service, approvers.
    await sandbox.ui.go('set-wallet'); await settle(); await poll();
    const priceSw = aria('Show a local price', 'INPUT');
    ok(priceSw && priceSw.checked === false && has('Fetches the Monero price from the network. Off keeps the app fully private.') && !has('≈') && has('Monero node') && has('node.example.org:38089')
      && has('Wallet service') && has('account 2') && has('Approvers') && has('Your 25 words restore the vault and every keeper wallet; keeper settings are re-entered.') && btn('Open Wallet'),
      'Settings → Wallet: Show a local price off (the mock\'s note), the node, the wallet service, approvers, the recovery fact, Open Wallet');
    priceSw.checked = true; fire(priceSw, 'change'); await settle(); await poll(); await poll();
    const curSel = root.all().find((e) => e.tagName === 'SELECT' && e.attrs['aria-label'] === 'Currency');
    ok(calls.some(([, p, b]) => p === '/api/settings' && b?.prices === true && b.currency === 'EUR') && curSel && has('Prices come from CoinGecko through this computer') && has('never your wallet, balance or payments'),
      'prices on → POST /api/settings {prices: true, currency}; the currency; the note: CoinGecko, through the page\'s server, what it learns');
    curSel.value = 'CHF'; fire(curSel, 'change'); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/settings' && b?.currency === 'CHF') && SET.currency === 'CHF', 'a currency chosen → POST /api/settings {currency: CHF}');
    sandbox.ui.go('wallet'); await settle(); await poll(); await poll();
    ok(has('≈') && has('CHF') && calls.some(([m, p]) => m === 'GET' && p === '/api/price'), 'prices on: ≈ and the currency beside the balance (GET /api/price, through the server)');
    await sandbox.ui.go('set-node'); await settle(); await poll(); await poll();
    ok(h1() === 'Monero node' && root.all().some((e) => e.attrs['data-node'] === 'node.example.org:38089' && e.textContent.includes('in use')) && has('60 blocks behind') && btn('Add a node'),
      'Monero node: the nodes (up to date, in use; 60 blocks behind), Add a node');
    await root.all().find((e) => e.attrs['data-node'] === 'my-node.home.example:18089').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/wallet/node' && b.use === 'my-node.home.example:18089'), 'a node tapped → POST /api/wallet/node {use}');
    await sandbox.ui.go('set-service'); await settle(); await poll(); await poll();
    const held = aria('Account 1', 'INPUT');
    ok(h1() === 'Wallet service' && aria('Account 2', 'INPUT')?.checked === true && held?.disabled === true && has('scout\'s allowance: not yours') && btn('Make an account for you') && btn('Use it'),
      'Wallet service: the keeper\'s accounts (yours chosen, an agent\'s not choosable), Make an account for you, another wallet program');
    await btn('Make an account for you').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/wallet/service' && b.keeper === 'keeper' && b.new_account === true), 'Make an account for you → POST /api/wallet/service {keeper, new_account}');
    await sandbox.ui.go('set-approvers'); await settle(); await poll();
    ok(h1() === 'Approvers' && aria('I approve its agents\' payments', 'INPUT') && btn('Add from contacts'), 'Approvers: I approve its agents\' payments, Add from contacts');
    // The allowances screen and Top up; the keeper's seen addresses under Who it may pay.
    await sandbox.ui.go('allowances'); await settle(); await poll();
    ok(h1() === 'Agents\' allowances' && has('Money your agents may spend, kept apart from your wallet.') && has('0.38 XMR') && has('scout') && btn('Top up allowances') && has('keeper settings are re-entered'),
      'Agents\' allowances: what is left, per agent, Top up allowances, the recovery fact');
    await btn('Top up allowances').click(); await settle(); await poll();
    ok(h1() === 'Top up scout' && has('To scout\'s allowance account in the keeper\'s wallet.'), 'Top up: Send to the agent\'s allowance account');
    kit(root).field('Amount (XMR)').value = '0.1';
    await btn('Review').click(); await settle(); await poll();
    ok(calls.filter(([, p]) => p === '/api/wallet/review').at(-1)?.[2]?.to?.agent === 'scout' && has('scout\'s allowance'), 'Top up → POST /api/wallet/review {to: {agent, keeper}}: to scout\'s allowance');
    routes['GET /api/keeper']().keepers[0].seen = [{ addr: ADDR2, agent: 'scout', purpose: 'seat-hold', did: null, invoice: false, paid: true, last: now() - 3600 }];
    await sandbox.ui.go('agent-allowance', SCOUT_W.worker); await settle(); await poll();
    await btn('Add someone').click(); await settle();
    const seenRow = root.all().find((e) => e.attrs['data-seen'] === ADDR2);
    ok(sheet() && has('Seen by the keeper') && seenRow?.textContent.includes('Paid by scout · seat-hold'), 'Who it may pay: the addresses the keeper has seen (paid by scout · seat-hold), beside the contacts');
    await seenRow.click(); await settle();
    await root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Add').at(-1).click(); await settle(); await poll();
    ok(!sheet() && has('seat-hold'), 'a seen address chosen and added to the list (named from its purpose)');
    // Off again: no tab, no wallet call.
    SET.wallet = false; await sandbox.ui.go('chats'); await settle(); await poll();
    const before = calls.filter(([, p]) => p.startsWith('/api/wallet')).length;
    await tabBtn('agents').click(); await settle(); await poll();
    ok(!tabBtn('wallet') && calls.filter(([, p]) => p.startsWith('/api/wallet')).length === before, 'Wallet off: no tab, and no wallet call (no sync)');
    SET.wallet = true;
  }

  // ---- Pass 5: Me, a picture, People and teams, a person, a team, sign and check (and the
  // signed bubble: task 11), the public code, how old this identity is; task 12 from Me (3 taps)
  {
    SET.wallet = false;
    const bo = G_.contacts.find((c) => c.name === 'bo'), ST = 'sigelo-statement/0 eyJhIjoxfQ', PIC = {};
    G_.contacts.push(person('booker', { kind: 'agent', link: { id: 'l1', purpose: 'bookings', linked_by: bo.did, expires: null } }));
    sandbox.intro = [{ id: 'i9', from: bo.did, name: 'bo', purpose: 'research', peer_name: 'research' }];
    const booker = G_.contacts.at(-1), TEAM = 'c'.repeat(32);
    // A team: people and their agents in one roster (bo brings booker, introduced by him).
    GR.groups.push({ gid: TEAM, name: 'Studio', status: 'member', ver: 1, brake: 20, creator: ME, creator_name: null, mine: true, foreign: false, run: 0, unread: 0, quiet: false, notify: true, last: null,
      members: [{ did: ME, name: 'creator', role: 'human', me: true, contact: false }, { did: bo.did, name: 'bo', role: 'human', me: false, contact: true }, { did: booker.did, name: 'booker', role: 'agent', me: false, contact: true }] });
    bump();
    sandbox.pending = { ...(sandbox.pending ?? {}), invites: [{ id: 'i1', name: 'contact-1a2b', exp: now() + 86400, relay: 'relay.sigelo.ai', short: 'K7F3-Q9ZP', short_exp: now() + 600, code: 'sgl1example' }] };
    const stText = (t) => `${t}\n-- Signed with sigelo by amber otter violin harbor. Check it in the sigelo app.\n${ST}`;
    Object.assign(routes, {
      'GET /api/picture': () => ({ __error: { check: 'picture_none', message: 'no picture' } }),
      'POST /api/picture': (b) => { PIC.last = b; return { of: b.of, picture: b.remove ? null : 'r1', local: b.of !== 'me' && !b.remove }; },
      'POST /api/statement/sign': (b) => ({ statement: stText(b.text), valid: true, by: { kind: 'me' }, text: b.text, iat: now(), words: 'amber otter violin harbor' }),
      'POST /api/statement/check': (b) => (b.statement.includes(ST) ? { valid: true, text: b.statement.split('\n')[0], iat: now() - 60, did: bo.did, original: bo.did, chain: [bo.did], current: true, created: '2026-03-03T10:00:00Z',
        edited: false, words: 'copper lantern meadow seven', by: { kind: 'contact', did: bo.did, name: 'bo', words_checked: true } } : { valid: false, check: 'statement_sig', message: 'The text or its signature was changed after it was signed.' }),
      'GET /api/attestations': () => ({ created: '2026-03-03T10:00:00Z', attestations: [{ iss: 'did:sigelo:zWorld', ctx: '1f916.ai', iat: now() - 86400 * 40, exp: now() + 86400 * 50, admission: 'invite', claims: {} }], rejected: 0 }),
      'POST /api/invite/cancel': (b) => { if (sandbox.pending?.public?.id === b.id) sandbox.pending = { ...sandbox.pending, public: null }; return { cancelled: true }; },
    });
    const inviteWas = routes['POST /api/invite'];
    routes['POST /api/invite'] = (b) => {
      if (!b.public) return inviteWas(b);
      const pub = { id: 'pub1', name: 'public-1a2b', short: 'PUB-7Q4K-M2XD', words: 'amber otter violin harbor', link: 'https://sigelo.io/join#PUB-7Q4K-M2XD.amber-otter-violin-harbor', exp: now() + b.months * 30 * 86400, relay: 'relay.sigelo.ai',
        cap: b.cap, open: b.open, paused: false, today: 1, chats: 3, requests: [{ id: 'zReq1', did: 'did:sigelo:zJoiner', words: 'copper lantern meadow seven', received: now(), exp: now() + 86400 }] };
      sandbox.pending = { ...(sandbox.pending ?? {}), public: pub };
      return { ...pub, code: 'sgl2' + 'Q'.repeat(90), public: true };
    };
    routes['POST /api/public/approve'] = (b) => { sandbox.pending.public = { ...sandbox.pending.public, requests: [], chats: 4 }; return { approved: true, did: 'did:sigelo:zJoiner', name: 'public-1a2b-4', fingerprint: 'a b c d', id: b.id }; };
    routes['POST /api/public/set'] = (b) => { sandbox.pending.public = { ...sandbox.pending.public, paused: b.paused }; return sandbox.pending.public; };
    await sandbox.ui.go('chats'); await settle(); await poll();
    // Task 12 from Me (3 taps): Me, My code and my QR, Make a code: the code with its QR, Share and Copy.
    let taps = 0;
    await tabBtn('me').click(); taps++; await settle(); await poll();
    ok(has('People and teams') && has('Public code for your website or shopOff') && has('Sign or check a message') && has('How old this identity isIts first day, and who vouches for it') && has('Devices and computers')
      && !has('Public invite') && !has('Proof of age') && aria('Add your picture', 'BUTTON') && btn('My code and my QR') && btn('Scan'),
      'Me: who I am (the picture button, name, four words), My code and my QR, Scan; People and teams, Public code for your website or shop (Off), Sign or check, How old this identity is; Devices, Settings (no Public invite, no Proof of age)');
    await btn('My code and my QR').click(); taps++; await settle(); await poll();
    await btn('Make a code').click(); taps++; await settle(); await poll();
    ok(taps === 3 && h1() === 'My code' && has('K7F3-Q9ZP') && btn('Share') && btn('Copy'), 'task 12 from Me, 3 taps: Me, My code and my QR, Make a code: the code (and its QR), Share, Copy');
    // A code that renews itself (on by default for a person code): the note; once used, the next code in its place and who used the last; Cancel this code.
    ok(calls.some(([, p, b]) => p === '/api/invite' && b.renew === true), 'My code: "Renews itself" on by default → POST /api/invite {renew: true}');
    const rn = { name: 'contact-1a2b', exp: now() + 86400, relay: 'relay.sigelo.ai', id: 'i1', short: 'K7F3-Q9ZP', short_exp: now() + 600, code: null, group: null, renew: true, used: [], renew_error: null };
    sandbox.pending = { invites: [rn], paired: [] };
    await poll(); await settle();
    ok(h1() === 'My code' && has('K7F3-Q9ZP') && has('A new code appears when this one is used.'), 'a renewing code: "A new code appears when this one is used."');
    sandbox.pending = { invites: [{ ...rn, short: 'M4QX-8T2B', used: [{ short: 'K7F3-Q9ZP', name: 'fay', did: 'did:sigelo:zFay', at: now() }] }], paired: [] };
    await poll(); await settle();
    ok(h1() === 'My code' && has('M4QX-8T2B') && !has('K7F3-Q9ZP') && has('fay used your last code.'), 'used: the next code in its place, on the same screen, and who used the last one');
    await btn('Cancel this code').click(); await settle();
    ok(calls.some(([, p, b]) => p === '/api/invite/cancel' && b.id === 'i1'), 'Cancel this code → POST /api/invite/cancel {id}');
    sandbox.pending = undefined;
    await sandbox.ui.go('me'); await settle(); await poll();
    // The picture sheet: yours, end to end, never to the relay in the clear; choose one; no camera here: not offered.
    await aria('Add your picture', 'BUTTON').click(); await settle();
    ok(sheet() && sh1() === 'Your picture' && has('never to the relay in the clear') && btn('Choose a picture') === undefined && root.all().some((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Choose a picture'))
      && !root.all().some((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Take a picture')) && root.all().some((e) => e.tagName === 'INPUT' && e.attrs.type === 'file' && e.attrs.accept === 'image/*'),
    'Me → the picture: a sheet (only people you chat with see it, end to end), Choose a picture (an image file: the gallery on a phone); no camera, no Take a picture');
    await aria('Close', 'BUTTON').click(); await settle();
    // People and teams: bo with his agent (introduced by him), the team, Add a person, New group (step 8: New team retired).
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('People and teams')).click(); await settle(); await poll();
    const boRow = root.all().find((e) => e.attrs['data-person'] === bo.did);
    ok(h1() === 'People and teams' && boRow?.textContent.includes('1 agent · words ✓') && root.all().some((e) => e.attrs['data-team'] === TEAM && e.textContent.includes('2 people · 1 agent')) && btn('Add a person') && btn('New group') && !btn('New team')
      && !root.all().some((e) => e.attrs['data-person'] === G_.contacts.find((c) => c.name === 'booker').did),
    'People and teams: people with their agents (bo: 1 agent, words ✓; his agent not a person), the team (a group with agents), Add a person, New group');
    await boRow.click(); await settle(); await poll();
    ok(h1() === 'bo' && btn('Message') && has('Friends\' agents') && !has('Their agents') && has('booker') && has('paired with you · bookings') && has('research') && has('they offer it: research') && btn('Add') && has('Together in') && has('Studio')
      && aria('Picture for bo', 'BUTTON') && btn('Chat settings'), 'a person: the picture button (a local one), four words, their agents (paired: booker; offered: research, Add), Together in Studio, Chat settings');
    await btn('Chat settings').click(); await settle(); await poll();
    ok(h1() === 'Chat settings' && has('Friends\' agents') && !has('Their agents') && has('1 paired · 1 more offered') && aria('Picture for bo', 'BUTTON'), 'Chat settings: Friends\' agents (1 paired · 1 more offered), the picture button');
    { const mo = root.all().find((e) => e.tagName === 'DETAILS' && e.attrs['data-chat-more']), w4 = root.all().find((e) => /^words4/.test(e.className ?? ''));
      const fa = root.all().find((e) => e.tagName === 'B' && e.textContent === 'Friends\' agents'), ident = root.all().find((e) => e.className === 'pad ident');
      ok(mo && fa && ident && !mo.all().includes(fa) && !mo.all().includes(ident) && (!w4 || ident.all().includes(w4)), `Chat settings (UX review 11): the name and its four words, Friends' agents on top, not under More (${Boolean(mo)} ${Boolean(fa)} ${Boolean(ident)})`); }
    await aria('Picture for bo', 'BUTTON').click(); await settle();
    ok(sh1() === 'Picture for bo' && has('On this device only.'), 'a contact\'s picture: a local one, on this device only');
    await aria('Close', 'BUTTON').click(); await settle();
    // Agents: yours and your contacts' apart, each section with its heading; bo's booker (paired) and research (offered) in the second.
    await sandbox.ui.go('agents'); await settle(); await poll();
    const secs = root.all().filter((e) => e.className === 'sec').map((e) => e.textContent), their = root.all().find((e) => e.attrs['data-their-agent'] === G_.contacts.find((c) => c.name === 'booker').did);
    ok(h1() === 'Agents' && secs.indexOf('Yours') >= 0 && secs.indexOf('Yours') < secs.indexOf('Friends\' agents') && their?.textContent.includes('bo\'s agent · bookings')
      && has('bo offers it: research') && !has('Once a friend introduces their agent to you'),
      `Agents: Yours, then Friends' agents (booker: bo's agent; research: bo offers it), apart (${secs})`);
    await sandbox.ui.go('team', TEAM); await settle(); await poll();
    const at = root.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === '@');
    ok(h1() === 'Studio' && has('A team is a group where each person brings their agents.') && has('You') && has('bo\'s agent') && at.length === 2 && btn('Open chat'), 'a team: You, then each person with the agents they brought (booker: bo\'s agent), @ to ask, Open chat');
    await at.at(-1).click(); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['aria-label'] === 'Message · @ to mention' || (e.attrs['aria-label'] === 'Message' && e.tagName === 'TEXTAREA'))?.value === '@booker ', '@ on a team\'s page: its chat, the name typed');
    // Sign a message (S2): the text, Sign, Signed by you, Send in a chat (a contact picked) → POST /api/send {to, statement}.
    await sandbox.ui.go('sign'); await settle();
    kit(root).field('What you want to sign').value = 'I agree to share the flat costs, 4 ways.';
    await btn('Sign').click(); await settle(); await poll();
    ok(h1() === 'Signed' && has('✓ Signed by you') && has('I agree to share the flat costs, 4 ways.') && btn('Send in a chat') && btn('Copy signed text') && calls.some(([, p, b]) => p === '/api/statement/sign' && b.text === 'I agree to share the flat costs, 4 ways.'),
      'Sign → POST /api/statement/sign: Signed by you, the text, Send in a chat, Copy signed text');
    await btn('Send in a chat').click(); await settle();
    await sheet().all().find((e) => e.tagName === 'BUTTON' && e.className?.startsWith('row') && e.textContent.endsWith('bo')).click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/send' && b.to === bo.did && b.statement === stText('I agree to share the flat costs, 4 ways.')), 'Send in a chat → POST /api/send {to, statement}');
    // Task 11 with a statement (2 taps): the chat, "Signed by bo · check" → Signed message: who, compared, when, the text.
    MSGS[bo.did] = [{ n: 7, dir: 'in', at: now() - 120, iat: now() - 120, text: stText('Booking: Casa do Rio, Friday 20:00.'), label: 'sigelo-statement/0', status: null, code: null, detail: null, link: null,
      statement: { valid: true, by: { kind: 'contact', did: bo.did, name: 'bo', words_checked: true }, words: 'copper lantern meadow seven', text: 'Booking: Casa do Rio, Friday 20:00.', iat: now() - 120 } }];
    await sandbox.ui.go('chats'); await settle(); await poll();
    taps = 0;
    await root.all().find((e) => e.attrs['data-chat'] === bo.did).click(); taps++; await settle(); await poll();
    const sig = root.all().find((e) => e.tagName === 'BUTTON' && e.className === 'sig');
    ok(sig?.textContent === 'Signed by bo · check' && root.all().find((e) => e.attrs['data-statement'] === '7')?.textContent.includes('Booking: Casa do Rio, Friday 20:00.') && !has('sigelo-statement/0 eyJ'),
      'a signed message in the chat: the text as signed (not the signature line), "Signed by bo · check"');
    await sig.click(); taps++; await settle(); await poll();
    ok(taps === 2 && h1() === 'Signed message' && has('✓ Signed by bo') && has('Their four words match the ones you compared.') && has('Identity since') && has('not proven') && btn('Check another message'),
      'task 11, 2 taps (a statement): the chat, Signed by bo · check: Signed message, by bo, the words compared, when, the identity\'s date (not proven)');
    // Check a message: pasted; a tampered one refused.
    await btn('Check another message').click(); await settle();
    kit(root).field('Paste a signed message').value = 'changed\nsigelo-statement/0 eyJiIjoyfQ';
    await btn('Check').click(); await settle(); await poll();
    ok(h1() === 'Signed message' && has('✗ Not a valid signature') && has('changed after it was signed') && has('Do not trust what it says.'), 'Check: a tampered one → Not a valid signature, why, do not trust it');
    // Public code for your website or shop (mock: off, new, on): off says Pro → Make → Valid for, I approve each, per day → Make it → the PUB code, its words,
    // Share, Copy, Waiting for your OK (Approve), the counts, Pause, Stop for good (confirmed) → cancel.
    await sandbox.ui.go('invite'); await settle(); await poll();
    ok(h1() === 'Public code for your website or shop' && has('One code for all') && has('It lasts for months') && has('comes with Pro') && btn('Make a public code'), 'Public code for your website or shop, off: one code for all, for months, with Pro; Make a public code');
    await btn('Make a public code').click(); await settle(); await poll();
    ok(kit(root).field('Valid for')?.value === '6' && kit(root).field('New chats per day at most')?.value === '50' && has('I approve each new chat') && has('Who answers') && btn('Make it'),
      'Make a public code: Valid for (6 months), I approve each new chat, at most 50 a day, who answers, Make it');
    await btn('Make it').click(); await settle(); await poll(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/invite' && b.public === true && b.months === 6 && b.cap === 50 && b.open === false) && h1() === 'Public code for your website or shop' && root.all().some((e) => e.attrs['data-public'] !== undefined)
      && has('PUB-7Q4K-M2XD') && has('Answered by you · until') && btn('Share') && btn('Copy') && has('Waiting for your OK (1)') && has('1 of at most 50') && btn('Pause') && btn('Stop for good'),
      'Make it → POST /api/invite {public, months, cap, open}: the PUB code, its words, Share, Copy, one waiting, the day\'s count, Pause, Stop for good');
    await btn('Approve').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/public/approve' && b.id === 'zReq1') && has('No new chat is waiting'), 'Approve → POST /api/public/approve {id}; none waiting');
    await btn('Pause').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/public/set' && b.paused === true) && btn('Resume'), 'Pause → POST /api/public/set {paused: true}; Resume offered');
    void btn('Stop for good').click(); await settle();
    ok(sh1() === 'Stop this public code?' && has('The code stops working everywhere it is posted. Chats already started stay.') && btn('Keep it'), 'Stop for good: a sheet naming it, what it does, Keep it');
    await btn('Stop it').click(); await settle(); await poll();
    ok(calls.some(([, p, b]) => p === '/api/invite/cancel' && b.id === 'pub1') && has('One code for all'), 'Stop it → POST /api/invite/cancel; off again');
    // How old this identity is: what shows its age today (GET /api/attestations), the Monero record said to be not in this version.
    await sandbox.ui.go('age'); await settle(); await poll();
    ok(h1() === 'How old this identity is' && has('1f916.ai') && has('vouched for it on') && has('invited by a member') && has('its own date, not proven') && has('not in this version') && !btn('Record it'),
      'How old this identity is: the genesis date (its own word), each service that vouches for it with the day; the Monero record: not in this version (no Record it)');
    // Settings → Backup and recovery: the recovery fact; About: licence and links.
    await sandbox.ui.go('set-backup'); await settle(); await poll();
    ok(has('What they restore') && has('Your 25 words restore the vault and every keeper wallet; keeper settings are re-entered.'), 'Backup and recovery: the recovery fact');
    await sandbox.ui.go('about'); await settle(); await poll();
    ok(has('Licence') && has('AGPL-3.0') && root.all().some((e) => e.tagName === 'A' && e.attrs.href === 'https://github.com/csigelo/sigelo-apps') && has(`Version ${PKG_VERSION} · experimental`), `About: the version from apps/agent/package.json (${PKG_VERSION}, read beside ui.js), licence, links (sigelo.io, the source)`);
    ok(has('Proof of work') && has('WebAssembly in a Worker'), 'About: where the proof of work runs (sigeloLocal.powEngine: WebAssembly in a Worker)');
    // A screen redrawn at the poll keeps its scroll (0.1.16: the profile jumped to the top); a new screen starts at the top.
    scroll.clamp = true; sandbox.window.scrollY = 640; await poll();
    const kept = sandbox.window.scrollY;
    await sandbox.ui.go('set-appearance'); await settle(); await poll();
    ok(kept === 640 && sandbox.window.scrollY === 0, `the poll's redraw keeps the scroll (${kept}); another screen starts at the top (${sandbox.window.scrollY})`);
    scroll.clamp = false; await back();
    // The Android app has no action bar: its old menu's Reload is About's "Reload the app" (sigeloLocal.reload: the shell's, or a tab's own).
    const r0 = sandbox.reloads ?? 0;
    await root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Reload the app')).click(); await settle();
    ok(has('If a screen looks stuck') && sandbox.reloads === r0 + 1, 'About: "Reload the app" (the action bar\'s menu before) → sigeloLocal.reload, once');
    // The system bars (no action bar): the page's background at the start, again at a change of the look (Dark: ui.css's #151514).
    await sandbox.ui.go('set-appearance'); await settle(); await poll();
    const dark = root.all().find((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'Dark');
    sandbox.bg = 'rgb(21, 21, 20)'; dark.checked = true; fire(dark, 'change'); await settle();
    ok(sandbox.bars?.[0] === '#fdfdfb' && sandbox.bars.at(-1) === '#151514', `bars: the page's background to the shell, at the start and at a change of the look (${sandbox.bars})`);
    sandbox.bg = undefined; const sys = root.all().find((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'System'); sys.checked = true; fire(sys, 'change'); await settle();
    sandbox.intro = []; MSGS[bo.did] = []; sandbox.pending = { ...sandbox.pending, invites: [] };
  }

  // ---- photos and files on the phone: the camera beside Attach, a photo's bubble and its tap,
  // Keep location in photos (Settings), the accept rule's size and the picker (Files)
  {
    const bo = G_.contacts[0], SHA = 'ab'.repeat(32), jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64');
    const TL = { out: [], in: [], direct: {}, auto: {}, settings: {} }, TS = { tor: true, prefer: 'fast', auto_mb: 25, keep_location: false, tor_daemon: { serve: false, connect: false }, direct_available: true, pick: true, camera: true, open: true };
    Object.assign(routes, {
      'GET /api/transfers/settings': () => TS, 'GET /api/transfers': () => TL,
      'POST /api/transfers/photo': () => ({ doc: 'cd'.repeat(16), name: 'IMG_1.jpg', size: 3200000, mtime: 1, url: 'https://app.invalid/.big/x' }),
      'POST /api/transfers/send': (b) => { sandbox.sent = b; return { id: 'ef'.repeat(16), state: 'offered' }; },
      'POST /api/transfers/open': (b) => { sandbox.opened = b; return { opened: b.id }; },
      'POST /api/transfers/settings': (b) => { Object.assign(TS, b); return TS; },
      'POST /api/transfers/auto': (b) => { sandbox.auto = b; if (b.mb === null) delete TL.auto[b.contact]; else TL.auto[b.contact] = b.mb; return { did: b.contact, name: bo.name, auto_mb: b.mb ?? TS.auto_mb }; },
      'POST /api/transfers/direct': (b) => { sandbox.route = b; TL.route ??= {}; if (b.route === null) delete TL.route[b.contact]; else TL.route[b.contact] = b.route; return { did: b.contact, name: bo.name, route: b.route, uses: b.route ?? TS.route ?? 'relay' }; },
    });
    sandbox.transfers = { asked: 0, active: 0 };
    await sandbox.ui.go('chat', bo.did); await settle(); await poll();
    // One "+" (0.1.17: Attach and a camera button were two): Photo, Camera, File, then (Pay with the Wallet on) a signed message.
    const pickOf = (l) => root.all().find((e) => e.className === 'pick' && e.textContent === l), trayEl = () => root.all().find((e) => e.className === 'tray');
    const choose = async (l) => { await aria('Attach', 'BUTTON').click(); await settle(); const b = pickOf(l); await b?.click(); await settle(); await poll(); return b; };
    // The compose screen (between the pick and the send): its files by name; Send (or Send N files) taps it.
    const atScr = () => root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
    const atNames = () => root.all().filter((e) => e.attrs['data-attach'] !== undefined).map((e) => e.all().find((x) => x.tagName === 'B')?.textContent);
    const sendAt = async () => { const b = root.all().find((e) => e.tagName === 'BUTTON' && /^Send( \d+ files)?$/.test(e.textContent)); await b?.click(); await settle(); await poll(); return b; };
    const tsends = () => calls.filter(([, p]) => p === '/api/transfers/send').length;
    ok(!aria('Take a photo', 'BUTTON') && aria('Attach', 'BUTTON') && trayEl()?.hidden === true && trayEl().all().filter((e) => e.className === 'pick').map((e) => e.textContent).join() === 'Photo,Camera,File,Signed message',
      `a chat on the phone: one "+", its row Photo, Camera, File, Signed message (the Wallet off: no Pay) (${trayEl()?.all().filter((e) => e.className === 'pick').map((e) => e.textContent).join()})`);
    // A tap elsewhere closes it.
    await aria('Attach', 'BUTTON').click(); await settle();
    const open1 = trayEl().hidden === false;
    const lis1 = docLis.get('pointerdown')?.length ?? 0;
    for (const f of docLis.get('pointerdown') ?? []) f({ target: root.all().find((e) => e.className === 'thread') });
    ok(open1 && lis1 === 1 && trayEl().hidden === true && (docLis.get('pointerdown') ?? []).length === 0, 'the "+": a tap elsewhere closes the row (and lets go of the document)');
    if (!trayEl().hidden) await aria('Attach', 'BUTTON').click();
    const ts0 = tsends();
    await choose('Camera');
    ok(atScr() === 'attach' && h1() === `To ${bo.name}` && atNames().join() === 'IMG_1.jpg' && tsends() === ts0 && btn('Send') && btn('Cancel') && aria('Caption for IMG_1.jpg', 'INPUT')
      && root.all().some((e) => e.tagName === 'IMG' && e.className === 'att-img' && e.attrs.src === 'https://app.invalid/.big/x'),
      `the camera: the compose screen with that one photo (its thumbnail, a caption line, Send, Cancel), nothing sent yet (${atScr()}, ${atNames()})`);
    await sendAt();
    ok(atScr() === 'chat' && trayEl().hidden === true, 'a choice closes the row; Send goes back to the chat');
    ok(calls.some(([, p]) => p === '/api/transfers/photo') && sandbox.sent?.to === bo.did && sandbox.sent.doc === 'cd'.repeat(16), `the camera → POST /api/transfers/photo, then to this chat at once (POST /api/transfers/send {to, doc}) (${JSON.stringify(sandbox.sent)})`);
    // No camera app (0.1.16: the stock one disabled, the tap did nothing): one line, and the picker instead, to this chat.
    const photoWas = routes['POST /api/transfers/photo'];
    routes['POST /api/transfers/photo'] = () => ({ __error: { check: 'no_camera', message: 'no camera app on this phone' } });
    routes['POST /api/transfers/pick'] = () => ({ doc: 'ce'.repeat(16), name: 'IMG_7.jpg', size: 1000, mtime: 1, url: 'https://app.invalid/.big/y' });
    const picks0 = calls.filter(([, p]) => p === '/api/transfers/pick').length;
    await choose('Camera');
    const noCam = atScr() === 'attach' && has('No camera app answered. Pick a photo instead.') && atNames().join() === 'IMG_7.jpg';
    await sendAt();
    ok(noCam && calls.filter(([, p]) => p === '/api/transfers/pick').length === picks0 + 1 && calls.filter(([, p]) => p === '/api/transfers/pick').at(-1)[2]?.images === true
      && sandbox.sent?.doc === 'ce'.repeat(16) && sandbox.sent.to === bo.did,
      `no camera app (no_camera): said in one line, the photo picker (images) opened instead, the compose screen, the photo to this chat (${JSON.stringify(sandbox.sent)})`);
    // 0.1.23 (the stock Camera's own permissions off, another camera app installed): no camera app answered, and this phone keeps
    // a photo the page took (settings shot): the page's own viewfinder in a sheet, one shutter; the frame as a JPEG to the shell in
    // pieces (voice-part), kept as a doc (POST /api/transfers/keep), then to this chat as a photo. No camera at all: the line and the picker.
    {
      const SHOT = { asked: null, tracks: 0, deny: false, parts: [], kept: null }, jpg = new Uint8Array(300_000).map((_, i) => i % 251);
      Object.assign(TS, { shot: true });
      sandbox.navigator.mediaDevices = { getUserMedia: async (c) => { SHOT.asked = c; if (SHOT.deny) throw Object.assign(new Error('no camera'), { name: 'NotFoundError' }); return { getTracks: () => [{ stop() { SHOT.tracks++; } }] }; } };
      Object.assign(sandbox, { Blob, crypto: globalThis.crypto });
      const ctxWas = El.prototype.getContext;
      El.prototype.getContext = function () { return this.tagName === 'CANVAS' ? { drawImage: (v, x, y, w, ht) => { SHOT.drawn = [v.tagName, w, ht]; } } : null; };
      El.prototype.toBlob = function (cb, type, q) { SHOT.blob = [type, q, this.attrs.width, this.attrs.height]; cb(new Blob([jpg], { type })); };
      Object.assign(routes, {
        'POST /api/transfers/voice-part': (b) => { SHOT.parts.push(b); return { rec: b.rec, size: b.offset + Buffer.from(b.data, 'base64').length }; },
        'POST /api/transfers/keep': (b) => { SHOT.kept = b; return { doc: 'c1'.repeat(16), name: b.name, size: jpg.length, mtime: 1, url: 'https://app.invalid/.big/z' }; },
      });
      // The settings read again (a toggle's answer merges them, as the voice block below does).
      await sandbox.ui.go('settings'); await settle(); await poll();
      const klS = aria('Keep location in photos', 'INPUT'); klS.checked = false; fire(klS, 'change'); await settle();
      await sandbox.ui.go('chat', bo.did); await settle(); await poll();
      const sent0 = sandbox.sent;
      await choose('Camera');
      const vid = root.all().find((e) => e.tagName === 'VIDEO' && e.attrs['aria-label'] === 'Camera');
      ok(sheet() && sh1() === 'Take a photo' && has('No camera app answered: take it here.') && vid && SHOT.asked?.video?.facingMode === 'environment' && SHOT.asked.audio === false && btn('Take the photo') && btn('Pick a photo instead'),
        `no camera app, this phone keeps a photo taken here: the page's viewfinder in a sheet (getUserMedia, video only, the back camera), a shutter and Pick a photo instead (${sh1()})`);
      if (vid) Object.assign(vid, { videoWidth: 1920, videoHeight: 1080 });
      await btn('Take the photo')?.click(); await settle(); await poll();
      const shotAt = atScr() === 'attach' && /^IMG_\d{8}_\d{6}\.jpg$/.test(atNames()[0] ?? '') && atNames().length === 1;
      await sendAt();
      ok(shotAt, `the photo taken here: the compose screen with it before it goes (${atNames()})`);
      const whole = Buffer.concat(SHOT.parts.map((x) => Buffer.from(x.data, 'base64')));
      ok(!sheet() && SHOT.tracks === 1 && SHOT.blob?.[0] === 'image/jpeg' && SHOT.drawn?.join() === 'VIDEO,1920,1080' && SHOT.parts.length === 3 && SHOT.parts.every((x) => x.rec === SHOT.kept?.rec && /^[0-9a-f]{32}$/.test(x.rec))
        && whole.equals(Buffer.from(jpg)) && /^IMG_\d{8}_\d{6}\.jpg$/.test(SHOT.kept?.name ?? '') && sandbox.sent !== sent0 && sandbox.sent?.doc === 'c1'.repeat(16) && sandbox.sent.to === bo.did,
        `the shutter: the frame at full size as a JPEG, the camera let go, the bytes in pieces (voice-part) under one rec, kept (keep, IMG_….jpg), sent to this chat as a photo (${JSON.stringify([SHOT.parts.length, SHOT.kept, sandbox.sent])})`);
      // No camera reachable from the page either: the plain line and the picker, from the sheet.
      SHOT.deny = true;
      const picksB = calls.filter(([, p]) => p === '/api/transfers/pick').length;
      await choose('Camera');
      const line = has('No camera app answered. Pick a photo instead.') && sheet() && btn('Pick a photo');
      await btn('Pick a photo')?.click(); await settle(); await poll();
      await sendAt();
      ok(line && !sheet() && calls.filter(([, p]) => p === '/api/transfers/pick').length === picksB + 1 && sandbox.sent?.doc === 'ce'.repeat(16),
        'no camera app and no camera for the page: "No camera app answered. Pick a photo instead." and Pick a photo opens the picker, the photo to this chat');
      El.prototype.getContext = ctxWas; delete El.prototype.toBlob; delete TS.shot; delete sandbox.navigator.mediaDevices;
      delete routes['POST /api/transfers/voice-part']; delete routes['POST /api/transfers/keep'];
    }
    // The camera refused once: the next tap asks again (a line says so); refused for good: the tap opens the settings page.
    routes['POST /api/transfers/photo'] = () => ({ __error: { check: 'camera_permission', message: 'the camera is not allowed for Sigelo: tap Camera again to allow it' } });
    await choose('Camera');
    const once = has('The camera was not allowed. Tap Camera again to allow it.') && !sandbox.settingsOpened;
    routes['POST /api/transfers/photo'] = () => ({ __error: { check: 'camera_blocked', message: 'the camera is off for Sigelo: switch on Camera in its Permissions' } });
    await choose('Camera');
    ok(once && sandbox.settingsOpened === 1 && has('Switch on Camera in Permissions, then come back.'), 'camera refused: tap again to ask; refused for good: the tap opens sigelo\'s settings page, one line naming the switch');
    routes['POST /api/transfers/photo'] = photoWas;
    // Photo: the picker for pictures, sent as a photo; File: any file.
    await choose('Photo');
    const pk = calls.filter(([, p]) => p === '/api/transfers/pick');
    await btn('Cancel').click(); await settle(); await poll();
    await choose('File');
    const pk2 = calls.filter(([, p]) => p === '/api/transfers/pick');
    await btn('Cancel').click(); await settle(); await poll();
    ok(pk.at(-1)[2]?.images === true && pk2.length === pk.length + 1 && pk2.at(-1)[2]?.images === undefined, 'Photo → POST /api/transfers/pick {images: true}; File → the picker for any file');
    // Several files at once: the picker asked for several; each its own send to this chat, in order; one line.
    // The toasts said (each goes after 3 s, 10 ms here): kept as they come.
    const said = [], tl = body.all().find((e) => e.className === 'toasts'), tlAppend = tl.append.bind(tl);
    tl.append = (x) => { said.push(x.textContent); return tlAppend(x); };
    {
      const sendWas = routes['POST /api/transfers/send'], pickWas = routes['POST /api/transfers/pick'], sents = [];
      const doc = (i) => ({ doc: String(i).repeat(32).slice(0, 32), name: `f${i}.bin`, size: 10 * i, mtime: 1, url: `https://app.invalid/.big/${i}` });
      routes['POST /api/transfers/send'] = (b) => { sents.push(b); return { id: String(sents.length).repeat(32).slice(0, 32), state: 'offered' }; };
      // What the compose screen let go (POST /api/transfers/discard): the docs it held and did not send, never one sent.
      const discards = [];
      routes['POST /api/transfers/discard'] = (b) => { discards.push(b.docs); return { discarded: b.docs.length }; };
      routes['POST /api/transfers/pick'] = () => ({ docs: [doc(1), doc(2), doc(3)] });
      await choose('File');
      const three = atScr() === 'attach' && atNames().join() === 'f1.bin,f2.bin,f3.bin' && sents.length === 0 && btn('Send 3 files')
        && root.all().filter((e) => e.className === 'att-ic').length === 3 && !root.all().some((e) => e.className === 'att-img');
      await sendAt();
      ok(three && calls.filter(([, p]) => p === '/api/transfers/pick').at(-1)[2]?.multiple === true && sents.map((b) => b.doc).join() === [1, 2, 3].map((i) => doc(i).doc).join() && sents.every((b) => b.to === bo.did)
        && said.includes('3 files sent') && discards.length === 0, `File, three chosen: {multiple: true}, three sends to this chat in the order chosen, one line; nothing let go after the send (${sents.map((b) => b.doc)})`);
      sents.length = 0;
      routes['POST /api/transfers/pick'] = () => ({ docs: Array.from({ length: 10 }, (_, i) => doc(i % 9 + 1)) });
      await choose('File');
      const eight = atNames().length === 8 && has('2 not added (8 at once)') && !btn('Add more');
      await sendAt();
      ok(eight && sents.length === 8 && said.includes('8 files sent; 2 not sent (8 at once)') && JSON.stringify(discards) === JSON.stringify([[doc(9).doc, doc(1).doc]]),
        `ten chosen: eight sent, the rest said, the two not added let go (discard) (${sents.length}, ${JSON.stringify(discards)})`);
      discards.length = 0;
      // The shell lists at most 16 (BigFiles PICK_MAX) and says how many were picked: 20 picked → 12 not sent.
      sents.length = 0;
      routes['POST /api/transfers/pick'] = () => ({ docs: Array.from({ length: 16 }, (_, i) => doc(i % 9 + 1)), picked: 20 });
      await choose('File');
      await sendAt();
      ok(sents.length === 8 && said.includes('8 files sent; 12 not sent (8 at once)') && discards.length === 1 && discards[0].length === 8, `twenty picked, sixteen listed by the shell: eight sent, 12 not sent said, the eight listed and not added let go (${sents.length})`);
      discards.length = 0;
      // The compose screen: two picked, one removed, one added (the same picker again, appended), a caption on one; Send: two
      // files in pick order, the caption as a text message right after its file. Cancel sends nothing.
      sents.length = 0;
      const texts = [], order = [], sendTWas = routes['POST /api/send'];
      routes['POST /api/transfers/send'] = (b) => { sents.push(b); order.push(['file', b.doc]); return { id: String(sents.length).repeat(32).slice(0, 32), state: 'offered' }; };
      routes['POST /api/send'] = (b) => { texts.push(b); order.push(['text', b.text]); return { n: 98, at: now(), kind: 'out', did: b.to, id: 'y', text: b.text, status: 'sent' }; };
      routes['POST /api/transfers/pick'] = () => ({ docs: [doc(4), doc(5)] });
      await choose('File');
      const two = atScr() === 'attach' && atNames().join() === 'f4.bin,f5.bin' && sents.length === 0 && btn('Send 2 files') && btn('Cancel') && btn('Add more')
        && aria('Remove f4.bin', 'BUTTON') && aria('Caption for f5.bin', 'INPUT') && has('0.0 MB');
      await aria('Remove f4.bin', 'BUTTON').click(); await settle();
      const one = atNames().join() === 'f5.bin' && btn('Send') && !btn('Send 2 files') && JSON.stringify(discards) === JSON.stringify([[doc(4).doc]]);
      routes['POST /api/transfers/pick'] = () => ({ docs: [doc(6)] });
      await btn('Add more').click(); await settle();
      const addAsk = calls.filter(([, p]) => p === '/api/transfers/pick').at(-1)[2];
      const cap = aria('Caption for f6.bin', 'INPUT');
      if (cap) { cap.value = 'the slides'; fire(cap, 'input'); }
      await poll();
      ok(two && one && atNames().join() === 'f5.bin,f6.bin' && btn('Send 2 files') && addAsk?.multiple === true && addAsk.images === undefined && sents.length === 0 && aria('Caption for f6.bin', 'INPUT')?.value === 'the slides',
        `compose: two listed, one removed (× lets its doc go: discard), Add more appends from the same picker, a caption typed survives a poll; nothing sent yet (${atNames()}, ${JSON.stringify(discards)})`);
      await btn('Send 2 files').click(); await settle(); await poll();
      ok(JSON.stringify(order) === JSON.stringify([['file', doc(5).doc], ['file', doc(6).doc], ['text', 'the slides']]) && sents.every((b) => b.to === bo.did && b.text === undefined) && texts[0]?.to === bo.did
        && atScr() === 'chat' && said.includes('2 files sent') && discards.length === 1, `compose: Send sends both in pick order, the caption as a text message right after its own file, then the chat; a sent doc never let go (${JSON.stringify(order)})`);
      sents.length = 0; texts.length = 0;
      routes['POST /api/transfers/pick'] = () => ({ docs: [doc(7), doc(8)] });
      await choose('File');
      const c1 = atScr() === 'attach' && atNames().length === 2;
      await btn('Cancel').click(); await settle(); await poll();
      ok(c1 && atScr() === 'chat' && sents.length === 0 && texts.length === 0 && JSON.stringify(discards.at(-1)) === JSON.stringify([doc(7).doc, doc(8).doc]),
        `compose: Cancel sends nothing, lets both docs go (discard: the shell deletes a photo taken, releases a picked file), back to the chat (${JSON.stringify(discards)})`);
      // The camera's photo cancelled: its doc let go (BigFiles deletes it from the app's cache).
      discards.length = 0;
      await choose('Camera');
      const camAt = atScr() === 'attach' && atNames().join() === 'IMG_1.jpg';
      await btn('Cancel').click(); await settle(); await poll();
      ok(camAt && sents.length === 0 && JSON.stringify(discards) === JSON.stringify([['cd'.repeat(16)]]), `compose: a camera photo cancelled → discard {docs: [its doc]}, nothing sent (${JSON.stringify(discards)})`);
      // Left another way (a tab) while not sending: the same.
      discards.length = 0;
      routes['POST /api/transfers/pick'] = () => ({ docs: [doc(3)] });
      await choose('File');
      await sandbox.ui.go('chat', bo.did); await settle(); await poll(); await settle();
      ok(atScr() === 'chat' && JSON.stringify(discards) === JSON.stringify([[doc(3).doc]]), `compose: left for another screen → its docs let go (${JSON.stringify(discards)})`);
      delete routes['POST /api/transfers/discard'];
      if (sendTWas) routes['POST /api/send'] = sendTWas; else delete routes['POST /api/send'];
      routes['POST /api/transfers/send'] = sendWas; routes['POST /api/transfers/pick'] = pickWas;
    }
    MSGS[bo.did] = [...(MSGS[bo.did] ?? []), { n: 9, dir: 'in', at: now(), iat: now(), text: 'Photo', label: 'sigelo-photo/0', status: null, code: null, detail: null, link: null, photo: { type: 'image/jpeg', data: jpeg, w: 640, h: 480, sha256: SHA, size: 3200000, name: 'IMG_2.jpg' } }];
    TL.in.push({ id: '12'.repeat(16), from: bo.did, contact: 'bo', name: 'IMG_2.jpg', size: 3200000, sha256: SHA, state: 'done', saved: 'content://media/external/downloads/1', got: 3200000 });
    sandbox.seq = (sandbox.seq ?? 1) + 1; await poll(); await poll();
    const bubble = root.all().find((e) => e.attrs['data-photo'] === SHA);
    // A blob: URL (0.1.17: the phone showed no preview: the app's CSP allows img-src 'self' blob:, never data:).
    const pimg = bubble?.all().find((e) => e.tagName === 'IMG');
    const csp = /img-src ([^;]*)/.exec(readFileSync(join(HERE, 'index.html'), 'utf8'))?.[1] ?? '';
    const words_ = (b) => (b?.all() ?? []).filter((e) => e.attrs['data-state-word']).map((e) => e.textContent);
    ok(words_(bubble).join() === 'Tap to open' && !bubble.textContent.includes('Full size') && pimg?.attrs.src?.startsWith('blob:') && csp.split(' ').includes('blob:') && !csp.includes('data:'),
      `a photo: the preview as a blob: URL the page's CSP allows (img-src ${csp}), one state word, Tap to open (${bubble?.textContent} ${pimg?.attrs.src})`);
    const blobBytes = pimg ? new Uint8Array(await (await fetch(pimg.attrs.src)).arrayBuffer()) : null;
    ok(blobBytes && Buffer.from(blobBytes).toString('base64') === jpeg, 'the blob: URL holds the preview\'s JPEG bytes');
    await aria('Open the full photo', 'BUTTON').click(); await settle();
    ok(sandbox.opened?.id === '12'.repeat(16), 'a tap on a photo that landed → POST /api/transfers/open');
    // One whose full size has not come: a tap shows the preview large, and says what it waits for.
    const SHA2 = '9f'.repeat(32);
    MSGS[bo.did] = [...MSGS[bo.did], { n: 10, dir: 'in', at: now(), iat: now(), text: 'Photo', label: 'sigelo-photo/0', status: null, code: null, detail: null, link: null, photo: { type: 'image/jpeg', data: jpeg, w: 640, h: 480, sha256: SHA2, size: 2100000, name: 'IMG_3.jpg' } }];
    sandbox.seq += 1; await poll(); await poll();
    const larger = root.all().find((e) => e.attrs['data-photo'] === SHA2)?.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Show the photo larger');
    await larger?.click(); await settle();
    ok(larger && sheet() && sh1() === 'IMG_3.jpg' && has('Receiving…') && root.all().some((e) => e.className === 'pad stack photo-view'), 'a photo still coming: a tap shows the preview large in a sheet, and that it is coming (Receiving…)');
    await aria('Close', 'BUTTON')?.click(); await settle();
    // UX review 10: a photo bubble carries one state word at a time, never two: mine Sending…, Sent, Failed with the plain
    // sentence; theirs asked: no word, Get full size with its size. The ticks only beside Sent.
    {
      const P1 = 'a1'.repeat(32), P2 = 'a2'.repeat(32), P3 = 'a3'.repeat(32), P4 = 'a4'.repeat(32), P5 = 'a5'.repeat(32);
      const pm = (n, dir, sha, status = dir === 'out' ? 'queued' : null) => ({ n, dir, at: now(), iat: now(), text: 'Photo', label: 'sigelo-photo/0', status, code: null, detail: null, link: null, photo: { type: 'image/jpeg', data: jpeg, w: 640, h: 480, sha256: sha, size: 1500000, name: `p${n}.jpg` } });
      MSGS[bo.did] = [...MSGS[bo.did], pm(30, 'out', P1), pm(31, 'out', P2, 'seen'), pm(32, 'out', P3, 'sent'), pm(33, 'in', P4), pm(34, 'out', P5, 'sent')];
      TL.out.push({ id: 'c1'.repeat(16), to: bo.did, contact: 'bo', name: 'p30.jpg', size: 1500000, sha256: P1, state: 'active', live: 'direct', sent: 500000 },
        { id: 'c2'.repeat(16), to: bo.did, contact: 'bo', name: 'p31.jpg', size: 1500000, sha256: P2, state: 'done', path_used: 'relay', sent: 1500000 },
        { id: 'c3'.repeat(16), to: bo.did, contact: 'bo', name: 'p32.jpg', size: 1500000, sha256: P3, state: 'failed', reason: 'tor', detail: 'tor: connect to abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvw.onion:443 refused' },
        { id: 'c5'.repeat(16), to: bo.did, contact: 'bo', name: 'p34.jpg', size: 1500000, sha256: P5, state: 'offered', sent: 0 });
      TL.in.push({ id: 'c4'.repeat(16), from: bo.did, contact: 'bo', name: 'p33.jpg', size: 1500000, sha256: P4, state: 'asked', got: 0 });
      sandbox.seq += 1; await poll(); await poll();
      const pb = (sha) => root.all().find((e) => e.attrs['data-photo'] === sha);
      const whyP = (sha) => pb(sha)?.all().find((e) => e.className === 'help why')?.textContent ?? '';
      ok(words_(pb(P1)).join() === 'Sending…' && words_(pb(P5)).join() === 'Sending…' && words_(pb(P2)).join() === 'Sent' && words_(pb(P3)).join() === 'Failed' && words_(pb(P4)).length === 0,
        `photo bubbles: one state word each: Sending… (moving, and waiting for them), Sent, Failed; theirs asked: none (${[P1, P5, P2, P3, P4].map((x) => words_(pb(x)).join('+')).join(' | ')})`);
      ok(!/waiting|moving|%|delivered|not sent|Full size ·/.test(pb(P1).textContent + pb(P5).textContent + pb(P2).textContent) && pb(P2).textContent.includes('✓✓') && !pb(P1).textContent.includes('✓') && !pb(P5).textContent.includes('✓'),
        `never two: no second state beside the word ("waiting to send", a percent, "delivered"); the ticks only beside Sent (${pb(P1).textContent} | ${pb(P5).textContent} | ${pb(P2).textContent})`);
      ok(whyP(P3).length > 0 && !/onion|:443/.test(pb(P3).textContent) && /^[A-Z]/.test(whyP(P3)), `Failed with the plain sentence, no Tor address in it (${whyP(P3)})`);
      ok(pb(P4).all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Get full size · 1.5 MB'), 'theirs asked: Get full size with its size, no state word');
      TL.out = TL.out.filter((x) => ![P1, P2, P3, P5].includes(x.sha256)); TL.in = TL.in.filter((x) => x.sha256 !== P4);
      MSGS[bo.did] = MSGS[bo.did].filter((m) => !(m.n >= 30 && m.n <= 34)); sandbox.seq += 1; await poll(); await poll();
    }
    // (0.1.19) Files in a chat: mine has its own bubble (name, size, the lane, its state); one that did not go offers the relay
    // lane up to 8 MiB exactly, Retry past it; theirs over the relay says so; a tap on mine opens it.
    {
      const F1 = 'f1'.repeat(32), F2 = 'f2'.repeat(32), F3 = 'f3'.repeat(32), F4 = 'f4'.repeat(32), M8 = 8 * 1024 * 1024;
      const fm = (n, dir, sha, name, size, via = null) => ({ n, dir, at: now(), iat: now(), text: dir === 'out' ? `File: ${name}` : `file ${name} (${size} bytes), saved at /files/bo/${name}`, label: 'sigelo-file/0', status: dir === 'out' ? 'sent' : null, code: null, detail: null, link: null, file: { name, size, sha256: sha, via, transfer: null } });
      MSGS[bo.did] = [...MSGS[bo.did], fm(11, 'out', F1, 'sigelo.apk', 1_000_003), fm(12, 'out', F2, 'eight.bin', M8), fm(13, 'out', F3, 'big.bin', M8 + 1), fm(14, 'in', F4, 'notes.pdf', 12, 'relay')];
      TL.out.push({ id: 'a1'.repeat(16), to: bo.did, contact: 'bo', name: 'sigelo.apk', size: 1_000_003, sha256: F1, state: 'done', path_used: 'relay', sent: 1_000_003 },
        { id: 'a2'.repeat(16), to: bo.did, contact: 'bo', name: 'eight.bin', size: M8, sha256: F2, state: 'failed', reason: 'relay', detail: 'over the relay: Failed to fetch' },
        { id: 'a3'.repeat(16), to: bo.did, contact: 'bo', name: 'big.bin', size: M8 + 1, sha256: F3, state: 'failed', reason: 'no_path' });
      routes['POST /api/transfers/relay'] = (b) => { sandbox.relayed = b; return { id: b.id, state: 'relaying' }; };
      routes['POST /api/transfers/retry'] = (b) => { sandbox.retried = b; return { id: 'b3'.repeat(16), state: 'offered' }; };
      sandbox.seq += 1; await poll(); await poll();
      const fb_ = (sha) => root.all().find((e) => e.attrs['data-file'] === sha);
      ok(fb_(F1)?.className === 'msg out file' && fb_(F1).textContent.includes('sigelo.apk') && fb_(F1).textContent.includes('977 KB') && fb_(F1).textContent.includes('via relay · delivered'),
        `my file's own bubble: name, size, the lane and its state (${fb_(F1)?.textContent})`);
      const bt = (sha, l) => fb_(sha)?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === l);
      const why = (sha) => fb_(sha)?.all().find((e) => e.className === 'help why')?.textContent;
      ok(why(F2) === 'Over the relay: Failed to fetch.' && fb_(F2).textContent.includes('failed') && typeof why(F3) === 'string' && why(F3).length > 0 && !why(F1),
        `one that failed says why under "failed", in the transfers card's words (${why(F2)} | ${why(F3)})`);
      ok(bt(F2, 'Send over the relay') && !bt(F2, 'Retry') && bt(F3, 'Retry') && !bt(F3, 'Send over the relay'), 'one that did not go: exactly 8 MiB offers Send over the relay; 8 MiB + 1 byte offers Retry');
      await bt(F2, 'Send over the relay').click(); await settle();
      await bt(F3, 'Retry').click(); await settle();
      ok(sandbox.relayed?.id === 'a2'.repeat(16) && sandbox.retried?.id === 'a3'.repeat(16), 'Send over the relay → POST /api/transfers/relay; Retry → POST /api/transfers/retry');
      ok(fb_(F4)?.className === 'msg in file' && fb_(F4).textContent.includes('notes.pdf') && fb_(F4).textContent.includes('via relay · saved'), `theirs over the relay: its bubble says so (${fb_(F4)?.textContent})`);
      // The direct lane through the relay's TURN (the record's relayed, from the selected candidate pair, as the call screen):
      // "via relay", in the bubble and in the transfers list; a direct pair: "direct".
      const F6 = 'e6'.repeat(32), F7 = 'e7'.repeat(32);
      MSGS[bo.did] = [...MSGS[bo.did], fm(16, 'out', F6, 'turned.bin', 2000), fm(17, 'out', F7, 'straight.bin', 2000)];
      TL.out.push({ id: 'a6'.repeat(16), to: bo.did, contact: 'bo', name: 'turned.bin', size: 2000, sha256: F6, state: 'done', path_used: 'direct', relayed: true, sent: 2000 },
        { id: 'a7'.repeat(16), to: bo.did, contact: 'bo', name: 'straight.bin', size: 2000, sha256: F7, state: 'done', path_used: 'direct', relayed: false, sent: 2000 });
      sandbox.seq += 1; await poll(); await poll();
      ok(fb_(F6)?.textContent.includes('via relay · delivered') && fb_(F7)?.textContent.includes('direct · delivered'), `a relayed pair: "via relay"; a direct one: "direct" (${fb_(F6)?.textContent} | ${fb_(F7)?.textContent})`);
      await sandbox.ui.go('files'); await settle(); await poll();
      const card = (n) => root.all().find((e) => e.className === 'card' && e.textContent.includes(n))?.textContent ?? '';
      ok(/done · via relay/.test(card('turned.bin')) && /done · direct/.test(card('straight.bin')) && !/direct/.test(card('turned.bin')), `the transfers list: via relay for the relayed pair, direct for the other (${card('turned.bin')} | ${card('straight.bin')})`);
      await sandbox.ui.go('chat', bo.did); await settle(); await poll();
      await aria('Open sigelo.apk', 'BUTTON')?.click(); await settle();
      ok(sandbox.opened?.id === 'a1'.repeat(16), 'a tap on my own file → POST /api/transfers/open, its transfer');
      // Save to Downloads: a file that came over the relay sits in the app; the Android app saves it into
      // Downloads (sigeloLocal.saveFile, the shell's MediaStore), a tab downloads it; one already in Downloads says so.
      const L0 = sandbox.sigeloLocal, saved = [];
      L0.saves = 'Downloads'; L0.saveFile = async (name, bytes) => { saved.push([name, Buffer.from(bytes).toString()]); return { name, where: 'Downloads' }; };
      routes['GET /api/files/data'] = (_, path) => { sandbox.dataPath = path; return { name: 'notes.pdf', size: 5, data: Buffer.from('hello').toString('base64') }; };
      const F5 = 'f5'.repeat(32);
      MSGS[bo.did] = [...MSGS[bo.did], { ...fm(15, 'in', F5, 'IMG_9.jpg', 2_000_000, 'direct'), text: 'file IMG_9.jpg (2000000 bytes), saved at content://media/external/downloads/9' }];
      sandbox.seq += 1; await poll(); await poll();
      ok(bt(F4, 'Save to Downloads') && !fb_(F4).textContent.includes('Saved on this machine') && fb_(F5)?.textContent.includes('In Downloads') && !bt(F5, 'Save to Downloads'),
        `a file over the relay: Save to Downloads (no app-private path shown); one that landed in Downloads: "In Downloads" (${fb_(F4)?.textContent} | ${fb_(F5)?.textContent})`);
      await bt(F4, 'Save to Downloads').click(); await settle(); await settle();
      ok(sandbox.dataPath === '/api/files/data?n=14' && saved.length === 1 && saved[0][0] === 'notes.pdf' && saved[0][1] === 'hello' && said.includes('Saved in Downloads/notes.pdf'),
        `Save to Downloads → GET /api/files/data?n=14, its bytes to sigeloLocal.saveFile, a line naming Downloads/notes.pdf (${sandbox.dataPath} ${JSON.stringify(saved)})`);
      delete L0.saves; delete L0.saveFile;
      sandbox.seq += 1; await poll(); await poll();
      await bt(F4, 'Download')?.click(); await settle(); await settle();
      ok(said.includes('Downloaded notes.pdf') && saved.length === 1, 'outside the Android app: Download, the bytes as a browser download');
      // Save to gallery (the operator's question: a photo sent stays in the app, private to it; it reaches the gallery only by
      // this tap): a photo I sent, its copy kept by the chat (kept), from the photo's viewer; the Android app's gallery
      // (sigeloLocal.saveGallery), a browser's download. One not kept here (an older send): no button.
      {
        const SG = 'a7'.repeat(32), SN = 'a8'.repeat(32), jp = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64'), gal = [];
        const ph = (sha) => ({ type: 'image/jpeg', data: jp, w: 640, h: 480, sha256: sha, size: 3000, name: 'IMG_5.jpg' });
        MSGS[bo.did] = [...MSGS[bo.did], { n: 16, dir: 'out', at: now(), iat: now(), text: 'Photo', label: 'sigelo-photo/0', status: 'sent', code: null, detail: null, link: null, photo: ph(SG), kept: true },
          { n: 17, dir: 'out', at: now(), iat: now(), text: 'Photo', label: 'sigelo-photo/0', status: 'sent', code: null, detail: null, link: null, photo: ph(SN) }];
        routes['GET /api/files/data'] = (_, path) => { sandbox.dataPath = path; return { name: 'IMG_5.jpg', size: 3, data: Buffer.from('jpg').toString('base64') }; };
        L0.saveGallery = async (name, bytes) => { gal.push([name, Buffer.from(bytes).toString()]); return { name, where: 'gallery' }; };
        sandbox.seq += 1; await poll(); await poll();
        const tap = async (sha) => { await root.all().find((e) => e.attrs['data-photo'] === sha)?.all().find((e) => e.tagName === 'BUTTON' && e.className === 'ph')?.click(); await settle(); };
        await tap(SN);
        const none = Boolean(sheet()) && !btn('Save to gallery');
        await aria('Close', 'BUTTON')?.click(); await settle();
        await tap(SG);
        const offered = Boolean(sheet() && btn('Save to gallery'));
        await btn('Save to gallery')?.click(); await settle(); await settle(); await settle();
        ok(none && offered && sandbox.dataPath === '/api/files/data?n=16&any=1' && JSON.stringify(gal) === JSON.stringify([['IMG_5.jpg', 'jpg']]) && said.some((x) => x.startsWith('Saved to your gallery')),
          `a photo I sent, kept by the chat: its viewer offers Save to gallery → GET /api/files/data?n=16&any=1, the bytes to sigeloLocal.saveGallery; one not kept here: none (${JSON.stringify([none, offered, sandbox.dataPath, gal])})`);
        delete L0.saveGallery;
        await tap(SG); await btn('Save to gallery')?.click(); await settle(); await settle(); await settle();
        ok(gal.length === 1 && said.includes('Downloaded IMG_5.jpg'), 'outside the Android app: Save to gallery downloads the photo');
      }
      // Files of a deleted chat ("Also delete its files" unticked): Files lists them under "From a deleted chat", each with
      // Open, Save to gallery or Downloads and Delete (nothing else reaches them once the chat is gone); Delete all, asked.
      {
        const O1 = 'b1'.repeat(8), O2 = 'b2'.repeat(8), gal = [], dl = [];
        sandbox.orphans = [{ id: O1, name: 'IMG_7.jpg', size: 3000, chat: 'cy', dir: 'in', at: now(), open: false }, { id: O2, name: 'plan.pdf', size: 2_500_000, chat: 'cy', dir: 'out', at: now() - 5, open: true }];
        routes['GET /api/files/data'] = (_, path) => { sandbox.dataPath = path; return { name: 'IMG_7.jpg', size: 3, data: Buffer.from('jpg').toString('base64') }; };
        routes['POST /api/files/orphans/open'] = (b) => { sandbox.orphanOpened = b.id; return { opened: b.id }; };
        L0.saveGallery = async (name, bytes) => { gal.push([name, Buffer.from(bytes).toString()]); return { name, where: 'gallery' }; };
        L0.saves = 'Downloads'; L0.saveFile = async (name) => { dl.push(name); return { name, where: 'Downloads' }; };
        await sandbox.ui.go('files'); await settle(); await poll();
        const oc = (id) => root.all().find((e) => e.attrs['data-orphan'] === id), ob = (id, t) => oc(id)?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === t);
        ok(h1() === 'Files' && has('From a deleted chat') && oc(O1)?.textContent.includes('From cy: IMG_7.jpg') && oc(O2)?.textContent.includes('To cy: plan.pdf · 2.5 MB') && oc(O1).textContent.includes('From a deleted chat. Kept in the app, private to it.')
          && ob(O1, 'Open') && ob(O1, 'Save to gallery') && ob(O1, 'Delete') && ob(O2, 'Open') && ob(O2, 'Save to Downloads') && ob(O2, 'Delete') && btn('Delete all from deleted chats'),
          `Files: "From a deleted chat", each file with Open, Save to gallery (a photo) or Save to Downloads, Delete; Delete all from deleted chats (${oc(O1)?.textContent} | ${oc(O2)?.textContent})`);
        await ob(O1, 'Save to gallery').click(); await settle(); await settle(); await settle();
        await ob(O2, 'Save to Downloads').click(); await settle(); await settle(); await settle();
        await ob(O2, 'Open').click(); await settle(); await settle();
        ok(JSON.stringify(gal) === JSON.stringify([['IMG_7.jpg', 'jpg']]) && dl.length === 1 && sandbox.dataPath === `/api/files/data?orphan=${O2}` && sandbox.orphanOpened === O2,
          `a deleted chat's file: Save to gallery and Save to Downloads read GET /api/files/data?orphan=; Open (the shell keeps it) → POST /api/files/orphans/open (${JSON.stringify([gal, dl, sandbox.dataPath, sandbox.orphanOpened])})`);
        void ob(O1, 'Delete').click(); await settle();
        ok(sh1() === 'Delete IMG_7.jpg?' && has('It is deleted from this phone.'), 'its Delete asks');
        await sheet().all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Delete').at(-1).click(); await settle(); await poll();
        ok(calls.some(([, p, b]) => p === '/api/files/orphans/delete' && b.id === O1) && !oc(O1) && oc(O2) && !btn('Delete all from deleted chats'), 'Delete → POST /api/files/orphans/delete {id}: gone from Files; one left, no Delete all');
        sandbox.orphans.push({ id: O1, name: 'IMG_7.jpg', size: 3000, chat: 'cy', dir: 'in', at: now(), open: false });
        await poll();
        void btn('Delete all from deleted chats').click(); await settle();
        ok(sh1() === 'Delete all files from deleted chats?' && has('2 files, 2.4 MB, deleted from this phone.'), `Delete all asks, with their count and size (${sheet()?.textContent})`);
        await btn('Delete all').click(); await settle(); await poll();
        ok(calls.some(([, p, b]) => p === '/api/files/orphans/delete' && b.all === true) && !has('From a deleted chat'), 'Delete all → POST /api/files/orphans/delete {all: true}: the section gone');
        delete L0.saveGallery; delete L0.saves; delete L0.saveFile; delete routes['POST /api/files/orphans/open'];
        await sandbox.ui.go('chat', bo.did); await settle(); await poll();
      }
      // A phone controlling a computer's page: the file is the computer's (GET /api/files/data is never remote): no button.
      const modeWas = L0.mode; L0.mode = () => ({ kind: 'remote' });
      sandbox.seq += 1; await poll(); await poll();
      ok(fb_(F4) && !bt(F4, 'Download') && !bt(F4, 'Save to Downloads'), `a remote profile: no Download / Save to Downloads (the route is never remote) (${fb_(F4)?.textContent})`);
      L0.mode = modeWas; sandbox.seq += 1; await poll(); await poll();
      // Forward and Share… (UI-API.md "Forwards"): a message held. A received file whose bytes are here: Forward picks chats
      // (a search box, several at once), its bytes read again and written as a recording's (voice-part), then sent to each
      // (POST /api/transfers/send {to | group, rec, name, fwd: true}); a text to a contact by POST /api/send {fwd: true}; the mark.
      {
        const vps = [], sents = [], texts = [], sendWas = routes['POST /api/transfers/send'], textWas = routes['POST /api/send'], sbtn = (t) => sheet()?.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(t));
        routes['POST /api/transfers/voice-part'] = (b) => { vps.push(b); return { rec: b.rec, size: b.offset + Buffer.from(b.data, 'base64').length }; };
        routes['POST /api/transfers/send'] = (b) => { sents.push(b); return { id: 'fa'.repeat(16), state: 'offered' }; };
        routes['POST /api/send'] = (b) => { texts.push(b); return { n: 99, at: now(), kind: 'out', did: b.to, id: 'x', text: b.text, status: 'sent', label: b.fwd ? 'forwarded' : '' }; };
        routes['GET /api/files/data'] = (_, path) => { sandbox.dataPath = path; return { name: 'notes.pdf', size: 5, data: Buffer.from('hello').toString('base64') }; };
        const crewG = GR.groups.find((g) => !g.v && g.status === 'member'), fwdRow = (id) => root.all().find((e) => e.attrs['data-fwd'] === id);
        fire(fb_(F4), 'contextmenu'); await settle();
        ok(sh1() === 'bo' && sbtn('Forward') && sbtn('Share…') && !sbtn('Copy') && !sbtn('Select text') && !sbtn('Reply'), `a received file held: Forward, Share… (no Copy, no Select text, no Reply) (${sheet()?.textContent})`);
        void sbtn('Forward').click(); await settle(); await settle(); await poll();
        ok(h1() === 'Forward to…' && root.all().some((e) => e.attrs['data-fwd-preview'] === 'file' && e.textContent.includes('notes.pdf')) && fwdRow(bo.did) && crewG && fwdRow(crewG.gid) && btn('Send')?.disabled,
          'Forward: "Forward to…", the file named, the chats as Share to… lists them (contacts, groups); Send dark until one is picked');
        const qbox = aria('Search chats', 'INPUT');
        qbox.value = crewG.name; fire(qbox, 'input'); await settle();
        ok(fwdRow(crewG.gid) && !fwdRow(bo.did), `the search box filters the chats by name (${crewG.name})`);
        await fwdRow(crewG.gid).click(); await settle();
        qbox.value = ''; fire(qbox, 'input'); await settle();
        await fwdRow(bo.did).click(); await settle();
        ok(fwdRow(bo.did).attrs['aria-pressed'] === 'true' && fwdRow(crewG.gid).attrs['aria-pressed'] === 'true' && btn('Send to 2') && !btn('Send to 2').disabled, 'several chats picked (kept across the search): "Send to 2"');
        await btn('Send to 2').click(); for (let i = 0; i < 8; i++) await settle(); await poll();
        const recs_ = vps.map((v) => v.rec);
        ok(vps.length === 2 && vps.every((v) => v.offset === 0 && Buffer.from(v.data, 'base64').toString() === 'hello') && sents.length === 2
          && sents.some((s) => s.to === bo.did && s.group === undefined && s.name === 'notes.pdf' && s.fwd === true && recs_.includes(s.rec))
          && sents.some((s) => s.group === crewG.gid && s.to === undefined && s.name === 'notes.pdf' && s.fwd === true && recs_.includes(s.rec)) && sandbox.dataPath === '/api/files/data?n=14'
          && said.includes('Forwarded to 2 chats') && h1() !== 'Forward to…',
          `Send: the file's bytes (read again: GET /api/files/data?n=14) written to each (voice-part), then POST /api/transfers/send {to | group, rec, name, fwd: true}; "Forwarded to 2 chats", back (${JSON.stringify(sents)})`);
        // A text of theirs, held: Reply, Copy, Select text, Forward, Share…; forwarded to a contact with fwd: true. The mark on a forward.
        MSGS[bo.did] = [...MSGS[bo.did], { n: 20, dir: 'in', at: now(), iat: now(), text: 'Meet at noon', label: '', status: null, code: null, detail: null, link: null },
          { n: 21, dir: 'out', at: now(), iat: null, text: 'from elsewhere', label: 'forwarded', fwd: true, status: 'sent', code: null, detail: null, link: null },
          { ...fm(22, 'out', 'e9'.repeat(32), 'passed.bin', 100), fwd: true }];
        sandbox.seq += 1; await poll(); await poll();
        const tb_ = (n) => root.all().find((e) => e.attrs['data-n'] === String(n) && /(^| )msg( |$)/.test(e.className));
        ok(tb_(21)?.all().some((e) => e.className === 'fwd' && e.textContent === 'Forwarded') && !tb_(21).all().some((e) => e.className === 'who') && fb_('e9'.repeat(32))?.all().some((e) => e.className === 'fwd')
          && !tb_(20)?.all().some((e) => e.className === 'fwd'), 'a forward (fwd, the label `forwarded`): "Forwarded" over it, not the label as a tag; a file forwarded too; others unmarked');
        fire(tb_(20), 'contextmenu'); await settle();
        const order = () => sheet()?.all().filter((e) => e.tagName === 'BUTTON').map((e) => e.textContent).filter((t) => ['Reply', 'Copy', 'Select text', 'Forward', 'Share…'].includes(t)).join();
        ok(sh1() === 'bo' && order() === 'Reply,Copy,Select text,Forward,Share…', `a text held: Reply, Copy, Select text, Forward, Share… in that order (${order()})`);
        void sbtn('Forward').click(); await settle(); await settle(); await poll();
        ok(root.all().some((e) => e.attrs['data-fwd-preview'] === 'text' && e.textContent === 'Meet at noon'), 'Forward of a text: the text shown');
        await fwdRow(bo.did).click(); await settle();
        await btn('Send').click(); for (let i = 0; i < 4; i++) await settle(); await poll();
        ok(JSON.stringify(texts.at(-1)) === JSON.stringify({ to: bo.did, text: 'Meet at noon', fwd: true }) && said.includes('Forwarded to bo'), `a text to a contact → POST /api/send {to, text, fwd: true}; "Forwarded to bo" (${JSON.stringify(texts)})`);
        // Share… of a text: the Android app's share sheet (sigeloLocal.shareOut {text}); of a file: its bytes.
        const outs = [];
        L0.shareOut = async (x) => { outs.push(x); };
        fire(tb_(20), 'contextmenu'); await settle();
        void sbtn('Share…').click(); await settle(); await settle();
        fire(fb_(F4), 'contextmenu'); await settle();
        void sbtn('Share…').click(); await settle(); await settle(); await settle();
        ok(outs.length === 2 && JSON.stringify(outs[0]) === JSON.stringify({ text: 'Meet at noon' }) && outs[1].name === 'notes.pdf' && Buffer.from(outs[1].bytes).toString() === 'hello' && outs[1].type === 'application/pdf',
          `Share… on the Android app: sigeloLocal.shareOut {text}, or {name, bytes, type} of the file (${JSON.stringify(outs.map((o) => o.text ?? o.name))})`);
        delete L0.shareOut;
        // Copy and Select text (Telegram's): Copy puts the message as it shows on the clipboard, in the tap (a code block its
        // code, no fence); the WebView refusing navigator.clipboard, the shell's (sigeloLocal.copy); nothing takes it: the
        // Select text screen. Select text: the text alone, selectable, Copy all; its Close and the system's Back close it.
        {
          const CODE = 'Run this:\n```sh\nls -l | grep x\ncd /tmp\n```\ndone', PLAIN = 'Run this:\nls -l | grep x\ncd /tmp\ndone', wt = sandbox.navigator.clipboard.writeText, bridged = [];
          MSGS[bo.did] = [...MSGS[bo.did], { n: 23, dir: 'in', at: now(), iat: now(), text: CODE, label: '', status: null, code: null, detail: null, link: null }];
          sandbox.seq += 1; await poll(); await poll();
          const view = () => sandbox.ui.stack().at(-1)?.view, sel = () => root.all().find((e) => e.className === 'seltext');
          const hold = async () => { fire(tb_(23), 'contextmenu'); await settle(); };
          await hold(); sandbox.copied = null; const n0 = said.length;
          await sbtn('Copy').click(); await settle(); await settle();
          ok(sandbox.copied === PLAIN && said.slice(n0).includes('Copied') && !sheet() && view() === 'chat', `Copy: the message as it shows on the clipboard (the code block's code, no fence), "Copied", the sheet closed (${JSON.stringify(sandbox.copied)})`);
          sandbox.navigator.clipboard.writeText = async () => { throw Object.assign(new Error('Write permission denied.'), { name: 'NotAllowedError' }); };
          L0.copy = async (t) => { bridged.push(t); };
          await hold(); const n1 = said.length;
          await sbtn('Copy').click(); await settle(); await settle();
          ok(bridged.length === 1 && bridged[0] === PLAIN && said.slice(n1).includes('Copied') && view() === 'chat', `the WebView refusing navigator.clipboard: the shell's copy (sigeloLocal.copy) gets the same text (${JSON.stringify(bridged)})`);
          delete L0.copy;
          await hold();
          await sbtn('Copy').click(); await settle(); await settle(); await poll();
          ok(view() === 'select-text' && sel()?.textContent === PLAIN, `no clipboard takes it: the Select text screen with the text, nothing lost (${view()})`);
          await aria('Close', 'BUTTON').click(); await settle(); await poll();
          sandbox.navigator.clipboard.writeText = wt;
          await hold();
          await sbtn('Select text').click(); await settle(); await settle(); await poll();
          ok(view() === 'select-text' && h1() === 'Select text' && sel()?.textContent === PLAIN && btn('Copy all')?.className === 'btn pri' && aria('Close', 'BUTTON'),
            `Select text: a screen of its own, the message's text (selectable: .seltext), Copy all at the foot (${h1()} ${JSON.stringify(sel()?.textContent)})`);
          sandbox.copied = null; await btn('Copy all').click(); await settle();
          ok(sandbox.copied === PLAIN, 'Select text → Copy all: the whole text on the clipboard');
          await aria('Close', 'BUTTON').click(); await settle(); await poll();
          ok(view() === 'chat' && !sel(), 'its Close: back in the chat');
          // The system's Back: the screen's history entry taken back (popstate), the chat again.
          const Hs = sandbox.history, base = { sigelo: 1, d: sandbox.ui.stack().length - 1, view: 'chat', arg: bo.did }, ents = [base];
          let at = 0;
          const pop = () => { for (const f of sandbox.lis?.popstate ?? []) f({ state: Hs.state }); };
          Object.assign(Hs, { state: base, pushState(st) { ents.splice(at + 1); ents.push(st); at += 1; this.state = st; }, replaceState(st) { ents[at] = st; this.state = st; },
            back() { if (at > 0) { at -= 1; this.state = ents[at]; setTimeout(pop, 0); } }, go(n) { at = Math.max(0, at + n); this.state = ents[at]; setTimeout(pop, 0); } });
          try {
            await hold();
            await sbtn('Select text').click(); for (let i = 0; i < 4; i++) await settle(); await poll();
            const opened = view() === 'select-text' && ents.at(-1)?.view === 'select-text' && at === ents.length - 1 && !JSON.stringify(ents).includes('grep x');
            Hs.back(); await settle(); await settle(); await poll();
            ok(opened && view() === 'chat' && !sel() && Hs.state.view === 'chat', `the system's Back closes Select text (its own history entry, the text never in it) (${JSON.stringify([opened, view(), ents.map((e) => e.view)])})`);
          } finally {
            for (const k of ['state', 'pushState', 'back', 'go']) delete Hs[k];
            Hs.replaceState = () => {};
          }
          const css = readFileSync(join(HERE, 'vendor', 'ui.css'), 'utf8');
          ok(/\.seltext \{[^}]*white-space: pre-wrap;[^}]*user-select: text;/.test(css) && /\.msg \.codeblock pre \{[^}]*overflow-x: auto;[^}]*white-space: pre;/.test(css),
            'ui.css: Select text selectable, its line breaks kept; a code block scrolls sideways, never wraps');
        }
        delete routes['POST /api/transfers/voice-part']; routes['POST /api/send'] = textWas; routes['POST /api/transfers/send'] = sendWas;
        MSGS[bo.did] = MSGS[bo.did].filter((m) => m.n < 20); sandbox.seq += 1; await poll(); await poll();
      }
      // (2026-11-27) Preview and Open: a picture received over the relay shows as a thumbnail (its bytes read once, an object
      // URL); Open on every received file whose bytes are here; svg and a PDF get no thumbnail. The Android app hands the
      // bytes to the shell's viewer (sigeloLocal.openFile), a browser opens the object URL in a tab; the URL revoked when
      // the bubble leaves the thread and when the chat is left.
      const F8 = 'f8'.repeat(32), F9 = 'f9'.repeat(32), PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), reads = [];
      routes['GET /api/files/data'] = (_, path) => { reads.push(path); const n = Number(/n=(\d+)/.exec(path)?.[1]); return n === 18 ? { name: 'diagram.png', size: PNG.length, data: PNG.toString('base64') } : n === 19 ? { name: 'logo.svg', size: 5, data: Buffer.from('<svg>').toString('base64') } : { name: 'notes.pdf', size: 5, data: Buffer.from('hello').toString('base64') }; };
      MSGS[bo.did] = [...MSGS[bo.did], fm(18, 'in', F8, 'diagram.png', 330_000, 'relay'), fm(19, 'in', F9, 'logo.svg', 5, 'relay')];
      const revoked = [], revoke0 = URL.revokeObjectURL, made = new Map(), create0 = URL.createObjectURL;
      URL.revokeObjectURL = (u) => { revoked.push(u); return revoke0.call(URL, u); };
      URL.createObjectURL = (b) => { const u = create0.call(URL, b); made.set(u, b.type); return u; };
      try {
        sandbox.seq += 1; await poll(); await poll(); await settle();
        const thumb = (sha) => fb_(sha)?.all().find((e) => e.tagName === 'BUTTON' && e.className === 'ph');
        const timg = thumb(F8)?.all().find((e) => e.tagName === 'IMG'), turl = timg?.attrs.src;
        const tb = turl ? Buffer.from(await (await fetch(turl)).arrayBuffer()) : null;
        ok(thumb(F8)?.hidden === false && thumb(F8).attrs['aria-label'] === 'Open diagram.png' && turl?.startsWith('blob:') && tb?.equals(PNG) && timg.attrs.alt === 'diagram.png',
          `a picture over the relay: a thumbnail in its bubble, a blob: URL of its bytes (${turl} ${fb_(F8)?.textContent})`);
        ok(!thumb(F9) && !thumb(F4) && bt(F9, 'Open') && bt(F4, 'Open') && bt(F8, 'Open') && reads.filter((x) => x === '/api/files/data?n=18').length === 1 && !reads.includes('/api/files/data?n=19'),
          `svg and a PDF: no thumbnail, but Open; only the picture read ahead, once (${JSON.stringify(reads)})`);
        sandbox.seq += 1; await poll(); await poll(); await settle();
        ok(reads.filter((x) => x === '/api/files/data?n=18').length === 1 && thumb(F8)?.all().find((e) => e.tagName === 'IMG')?.attrs.src === turl && !revoked.includes(turl),
          'the thread drawn again: the same object URL, the bytes not read again (decoded once)');
        // The Android app: the bytes to the shell's viewer, from the thumbnail and from Open.
        const opened = [];
        L0.openFile = async (name, bytes) => { opened.push([name, Buffer.from(bytes)]); return { opened: name }; };
        await thumb(F8).click(); await settle(); await settle();
        await bt(F4, 'Open').click(); await settle(); await settle();
        ok(opened.length === 2 && opened[0][0] === 'diagram.png' && opened[0][1].equals(PNG) && opened[1][0] === 'notes.pdf' && opened[1][1].toString() === 'hello'
          && reads.filter((x) => x === '/api/files/data?n=18').length === 1 && reads.includes('/api/files/data?n=14'),
          `the Android app: a tap on the thumbnail or Open → sigeloLocal.openFile with the bytes (the picture's not read again) (${JSON.stringify(opened.map((x) => x[0]))})`);
        delete L0.openFile;
        // A browser: the object URL in a new tab (noopener); the picture's own, a PDF's typed and let go after.
        const tabs = [];
        sandbox.window.open = (u, t, f) => { tabs.push([u, t, f]); return null; };
        await bt(F8, 'Open').click(); await settle(); await settle();
        await bt(F4, 'Open').click(); await settle(); await settle();
        const pdfType = tabs[1] ? made.get(tabs[1][0]) : null;
        ok(tabs.length === 2 && tabs[0][0] === turl && tabs[0][1] === '_blank' && tabs[0][2] === 'noopener' && tabs[1][0].startsWith('blob:') && tabs[1][0] !== turl && pdfType === 'application/pdf' && revoked.includes(tabs[1][0]) && !revoked.includes(turl),
          `a browser: Open → the object URL in a new tab, noopener; a PDF's typed for the tab's viewer, let go after (${JSON.stringify(tabs)} ${pdfType})`);
        delete sandbox.window.open;
        // A remote profile: neither Open nor a thumbnail (the bytes are the computer's).
        L0.mode = () => ({ kind: 'remote' });
        sandbox.seq += 1; await poll(); await poll(); await settle();
        ok(fb_(F8) && !thumb(F8) && !bt(F8, 'Open') && !bt(F4, 'Open') && revoked.includes(turl), `a remote profile: no thumbnail, no Open; the thumbnail's URL revoked with its bubble (${fb_(F8)?.textContent})`);
        L0.mode = modeWas; sandbox.seq += 1; await poll(); await poll(); await settle();
        const turl2 = thumb(F8)?.all().find((e) => e.tagName === 'IMG')?.attrs.src;
        await sandbox.ui.go('chats'); await settle(); await poll();
        ok(turl2?.startsWith('blob:') && turl2 !== turl && revoked.includes(turl2), `the chat left: the thumbnail's object URL revoked (${turl2})`);
        await sandbox.ui.go('chat', bo.did); await settle(); await poll();
      } finally { URL.revokeObjectURL = revoke0; URL.createObjectURL = create0; }
    // The reader (the operator: "a native md reader (maybe HTML also)"): a Markdown, HTML or text file whose bytes are here
    // opens full screen in the app, not in the system's chooser; Back closes it; More: Open with… (the system's way, as
    // before), Save to Downloads, Copy text; Markdown has Raw. HTML is rebuilt from an allowlist: no script, handler, form,
    // frame, style or remote resource; nothing is fetched. Past 2 MB the first 2 MB show, said so.
    {
      const R1 = 'c1'.repeat(32), R2 = 'c2'.repeat(32), R3 = 'c3'.repeat(32), R4 = 'c4'.repeat(32), R5 = 'c5'.repeat(32), R6 = 'c6'.repeat(32);
      const MD = '# Title\n\nSome *text* and a [site](https://example.org/x).\n\n## Part\n\n```sh\necho hi\n```\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n> quoted\n\n- one\n- two\n\n![logo](https://tracker.example/p.png)\n';
      const HTML = '<!doctype html><html><head><title>T</title><style>body{color:red}</style><link rel="stylesheet" href="https://evil.example/s.css"></head>'
        + '<body onload="go()"><h1>Hello</h1><p style="color:red" onclick="steal()">Kept <b>bold</b> text<img src="https://evil.example/pixel.gif" alt="px"></p>'
        + '<script>fetch("https://evil.example/x")</script><iframe src="https://evil.example/f"></iframe><object data="https://evil.example/o"></object>'
        + '<form action="https://evil.example/post"><input name="a" value="secret"><button>Go</button></form><svg><image href="https://evil.example/i.png"/></svg>'
        + '<a href="javascript:alert(1)">bad</a> <a href="https://example.org/ok" onmouseover="x()">good</a> &amp; &lt;b&gt;</body></html>';
      const BIG = 'é'.repeat(1024 * 1024 + 7);   // 2 MiB + 14 bytes of two-byte characters
      const F = { 30: ['notes.md', '﻿' + MD], 31: ['page.html', HTML], 32: ['huge.md', BIG], 33: ['log.txt', 'line 1\r\nline 2'], 34: ['gone.md', null], 35: ['empty.txt', ''] };
      const rreads = [], fetched = [], fetchWas = sandbox.fetch, openWas = L0.openFile, saveWas = [L0.saves, L0.saveFile], rsaved = [], ropened = [];
      routes['GET /api/files/data'] = (_, path) => {
        rreads.push(path);
        const [name, t] = F[Number(/n=(\d+)/.exec(path)?.[1])] ?? ['x', ''];
        if (t === null) return { __error: { check: 'file_gone', message: `${name} is not on this device any more` } };
        const b = Buffer.from(t); return { name, size: b.length, data: b.toString('base64') };
      };
      sandbox.fetch = async (u) => { fetched.push(String(u)); return { ok: false, json: async () => null }; };
      L0.openFile = async (name, bytes) => { ropened.push([name, Buffer.from(bytes).toString()]); return { opened: name }; };
      L0.saves = 'Downloads'; L0.saveFile = async (name, bytes) => { rsaved.push([name, Buffer.from(bytes).toString()]); return { name, where: 'Downloads' }; };
      MSGS[bo.did] = [...MSGS[bo.did], fm(30, 'in', R1, 'notes.md', 200, 'relay'), fm(31, 'in', R2, 'page.html', HTML.length, 'relay'), fm(32, 'in', R3, 'huge.md', BIG.length * 2, 'relay'),
        fm(33, 'in', R4, 'log.txt', 14, 'relay'), fm(34, 'in', R5, 'gone.md', 10, 'relay'), fm(35, 'in', R6, 'empty.txt', 0, 'relay')];
      const view = () => sandbox.ui.stack().at(-1)?.view, rd = () => root.all().find((e) => e.className === 'reader');
      const tagsIn = (el, t) => el?.all().filter((e) => e.tagName === t) ?? [];
      const sbtn_ = (t) => sheet()?.all().find((e) => (e.tagName === 'BUTTON' || e.tagName === 'A') && e.textContent === t);
      const open_ = async (sha) => { await bt(sha, 'Open').click(); for (let i = 0; i < 4; i++) await settle(); };
      try {
        sandbox.seq += 1; await poll(); await poll(); await settle();
        await open_(R1);
        const r1 = rd(), hs = [...tagsIn(r1, 'H2'), ...tagsIn(r1, 'H3')].map((e) => e.textContent), th = tagsIn(r1, 'TH').map((e) => e.textContent), td = tagsIn(r1, 'TD');
        const cb = r1?.all().find((e) => e.className === 'codeblock'), a1 = tagsIn(r1, 'A')[0];
        ok(view() === 'reader' && h1() === 'notes.md' && hs.join('|') === 'Title|Part' && cb?.all().some((e) => e.className === 'copycode') && tagsIn(cb, 'PRE')[0]?.textContent === 'echo hi'
          && th.join() === 'a,b' && td.map((e) => e.textContent).join() === '1,2' && td[1]?.style.textAlign === 'right' && tagsIn(r1, 'BLOCKQUOTE')[0]?.textContent === 'quoted'
          && tagsIn(r1, 'LI').map((e) => e.textContent).join() === 'one,two' && a1?.textContent === 'site' && a1.attrs.href === 'https://example.org/x'
          && !tagsIn(r1, 'IMG').length && r1.textContent.includes('[picture: logo]') && !r1.textContent.includes('﻿') && rreads.filter((x) => x === '/api/files/data?n=30').length === 1,
          `reader: a tap on a .md opens it in the app (its name on top): headings, code with its Copy, a table (aligned), a quote, a list, a link by its label; a remote picture never loaded, its words only; the BOM gone (${view()} ${h1()} ${hs} ${th} ${r1?.textContent.slice(0, 80)})`);
        const raw = root.all().find((e) => e.attrs['data-reader-raw'] !== undefined);
        await raw.click(); await settle();
        const pre = rd()?.all().find((e) => e.className === 'rawtext');
        ok(raw.hidden === false && raw.attrs['aria-pressed'] === 'true' && pre?.textContent === MD && !tagsIn(rd(), 'H2').length, `reader: Raw shows the Markdown as written (the BOM gone), pressed (${JSON.stringify(pre?.textContent?.slice(0, 20))})`);
        await raw.click(); await settle();
        ok(raw.attrs['aria-pressed'] === 'false' && tagsIn(rd(), 'H2')[0]?.textContent === 'Title', 'reader: Raw again: rendered');
        await aria('More', 'BUTTON').click(); await settle();
        const menu = sheet()?.all().filter((e) => e.tagName === 'BUTTON' && e.className.startsWith('row')).map((e) => e.textContent);
        sandbox.copied = null;
        await sbtn_('Copy text').click(); await settle(); await settle();
        ok(menu?.join('|') === 'Open with…|Save to Downloads|Copy text' && sandbox.copied === MD && !sheet(), `reader: More → Open with…, Save to Downloads, Copy text; Copy text puts the file's text on the clipboard (${menu})`);
        await aria('More', 'BUTTON').click(); await settle();
        await sbtn_('Save to Downloads').click(); await settle(); await settle();
        await aria('More', 'BUTTON').click(); await settle();
        await sbtn_('Open with…').click(); await settle(); await settle();
        ok(rsaved.length === 1 && rsaved[0][0] === 'notes.md' && rsaved[0][1] === '﻿' + MD && ropened.length === 1 && ropened[0][0] === 'notes.md' && ropened[0][1] === '﻿' + MD,
          `reader: Save to Downloads → sigeloLocal.saveFile with the file's bytes; Open with… → the system's way as before (sigeloLocal.openFile, the bytes) (${JSON.stringify([rsaved.map((x) => x[0]), ropened.map((x) => x[0])])})`);
        await tagsIn(rd(), 'A')[0].click(); await settle();
        const ask_ = sheet(), go_ = sbtn_('Open link');
        ok(sh1() === 'Open this link?' && ask_?.all().find((e) => e.attrs['data-link-ask'] !== undefined)?.textContent === 'https://example.org/x' && go_?.tagName === 'A' && go_.attrs.href === 'https://example.org/x' && go_.attrs.target === '_blank' && /noopener/.test(go_.attrs.rel ?? ''),
          `reader: a link asks first, the whole address shown; Open link is a real link to the system's browser (${sh1()})`);
        ok(backOf(sandbox) === 'page', 'reader: the system Back closes the link sheet first'); await settle(); await poll();
        ok(!sheet() && view() === 'reader', 'reader: the sheet closed, the reader still up');
        ok(backOf(sandbox) === 'page', 'reader: the system Back on the reader is the page\'s'); await settle(); await poll();
        ok(view() === 'chat', `reader: the system Back closes it: the chat again (${view()})`);
        // HTML: rebuilt from the allowlist; nothing that runs, submits, frames or fetches.
        await open_(R2);
        const r2 = rd(), all2 = r2?.all() ?? [], note = all2.find((e) => e.attrs['data-reader-safe'] !== undefined);
        const banned = all2.filter((e) => e.attrs.class !== 'ic' && ['SCRIPT', 'STYLE', 'LINK', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'IMG', 'SVG', 'IMAGE', 'TITLE', 'META', 'BASE'].includes(e.tagName)).map((e) => e.tagName);
        const attrs = all2.flatMap((e) => Object.keys(e.attrs).filter((k) => /^on|^style$|^src$|^srcset$|^action$|^data$/.test(k) || (k === 'href' && !/^https:\/\/example\.org\/ok$/.test(e.attrs[k]))).map((k) => `${e.tagName}.${k}`));
        const links = tagsIn(r2, 'A').map((e) => e.attrs.href);
        ok(view() === 'reader' && h1() === 'page.html' && note?.textContent === 'Shown without scripts or remote content' && note.all().some((e) => e.attrs.class === 'ic')
          && root.all().find((e) => e.attrs['data-reader-raw'] !== undefined)?.hidden === true,
          `reader, HTML: "Shown without scripts or remote content" at the top, a quiet note; no Raw (${note?.textContent})`);
        ok(!banned.length && !attrs.length && links.join() === 'https://example.org/ok', `reader, HTML: script, style, link, iframe, object, form and its controls, svg and img gone; no handler, style, src or action left; only the https link (${banned} | ${attrs} | ${links})`);
        const txt = r2?.textContent ?? '';
        ok(tagsIn(r2, 'H2')[0]?.textContent === 'Hello' && txt.includes('Kept bold text') && tagsIn(r2, 'B')[0]?.textContent === 'bold' && txt.includes('[picture: px]') && txt.includes('bad') && txt.includes('& <b>')
          && !/steal|go\(\)|evil|secret|color:red|fetch\(|\bT\b/.test(txt),
          `reader, HTML: its text kept (a heading one level down, bold, a picture's alt, entities as text), none of what was stripped (${JSON.stringify(txt)})`);
        ok(fetched.length === 0, `reader: nothing fetched for a Markdown or HTML file (${fetched})`);
        await aria('More', 'BUTTON').click(); await settle();
        sandbox.copied = null; await sbtn_('Copy text').click(); await settle(); await settle();
        ok(typeof sandbox.copied === 'string' && sandbox.copied.includes('Hello\nKept bold text') && sandbox.copied.endsWith('& <b>') && !/<(p|h1|script|a) |<\/|steal/.test(sandbox.copied) && !sandbox.copied.includes('Shown without'), `reader, HTML: Copy text gives the text as shown, no markup (${JSON.stringify(sandbox.copied)})`);
        await aria('Back', 'BUTTON').click(); await settle(); await poll();
        ok(view() === 'chat' && !rd(), 'reader: its Back closes it');
        // Past 2 MB: the first 2 MB (cut on a character), said so; a text file as written; a file gone; an empty one.
        await open_(R3);
        const r3 = rd(), cut = r3?.all().find((e) => e.attrs['data-reader-cut'] !== undefined), shownLen = tagsIn(r3, 'P').filter((e) => !e.className).map((e) => e.textContent).join('').length;
        ok(/^Showing the first 2 MB of 2\.0 MB\./.test(cut?.textContent ?? '') && shownLen === 1024 * 1024 && !(r3?.textContent ?? '').includes('�'), `reader: a file over 2 MB: its first 2 MB (whole characters), a line saying so (${cut?.textContent} ${shownLen})`);
        await aria('Back', 'BUTTON').click(); await settle(); await poll();
        await open_(R4);
        ok(rd()?.all().find((e) => e.className === 'rawtext')?.textContent === 'line 1\nline 2' && h1() === 'log.txt', 'reader: a .txt as written, line breaks kept');
        await aria('Back', 'BUTTON').click(); await settle(); await poll();
        await open_(R5);
        const er = rd()?.all().find((e) => e.attrs['data-reader-error'] !== undefined);
        ok(er && er.textContent.includes('Can\'t show this file') && er.textContent.includes('That file is not here any more. Try again, or open it with another app.') && er.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Try again') && er.all().some((e) => e.textContent === 'Open with…' && e.tagName === 'BUTTON'),
          `reader: a file that cannot be read: what happened, Try again, Open with… (${er?.textContent})`);
        await aria('Back', 'BUTTON').click(); await settle(); await poll();
        await open_(R6);
        ok(rd()?.textContent.includes('This file is empty'), `reader: an empty file says so (${rd()?.textContent})`);
        await aria('Back', 'BUTTON').click(); await settle(); await poll();
        ok(fetched.length === 0 && view() === 'chat', `reader: still nothing fetched (${fetched})`);
        // A file the reader does not take (a PDF) still goes the system's way at once.
        const n0 = ropened.length;
        await bt(F4, 'Open').click(); await settle(); await settle();
        ok(ropened.length === n0 + 1 && view() === 'chat', 'reader: a PDF is not taken: Open → the system\'s viewer as before');
      } finally {
        sandbox.fetch = fetchWas; L0.openFile = openWas; [L0.saves, L0.saveFile] = saveWas;
        if (L0.openFile === undefined) delete L0.openFile;
        MSGS[bo.did] = MSGS[bo.did].filter((m) => m.n < 30 || m.n > 35); sandbox.seq += 1; await poll(); await poll();
      }
    }
    }
    // Drafts kept (0.1.17): the unsent text stays per chat across screens, on this device (localStorage, restarts too); sent, it goes.
    let box = aria('Message', 'TEXTAREA');
    box.value = 'half a thought'; fire(box, 'input'); await settle();
    await sandbox.ui.go('chats'); await settle(); await poll();
    await sandbox.ui.go('chat', bo.did); await settle(); await poll();
    box = aria('Message', 'TEXTAREA');
    const draftKeys = () => [...sandbox.localStorage.m.keys()].filter((k) => k.startsWith('sigelo-ui:draft:') && k.includes(':c:'));
    const kept = box.value === 'half a thought' && draftKeys().length === 1 && draftKeys()[0].endsWith(`:c:${bo.did}`);
    await aria('Send', 'BUTTON').click(); await settle();
    ok(kept && box.value === '' && draftKeys().length === 0, `a chat's unsent text is kept across screens (per profile and chat), and gone once sent (${JSON.stringify(draftKeys())})`);
    await sandbox.ui.go('settings'); await settle(); await poll();
    const kl = aria('Keep location in photos', 'INPUT');
    ok(kl && kl.checked === false, 'Settings: Keep location in photos, off by default');
    kl.checked = true; fire(kl, 'change'); await settle();
    ok(calls.some(([, p, b]) => p === '/api/transfers/settings' && b?.keep_location === true), 'Keep location in photos on → POST /api/transfers/settings {keep_location: true}');
    await sandbox.ui.go('files'); await settle(); await poll();
    ok(has('Accept without asking up to') && btn('Choose a file and send') && !has('File on this computer'), 'Files on the phone: the accept rule\'s size, the picker (no path)');
    // UX review 10: the Files screen shows no Tor address and no raw endpoint (they are under Copy details), no Tor or
    // direct switches; it names how files go and leads to Settings → Privacy.
    {
      const ONION = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvw.onion';
      TL.out.push({ id: 'd1'.repeat(16), to: bo.did, contact: 'bo', name: 'tor.bin', size: 2000, sha256: 'd1'.repeat(32), state: 'failed', reason: 'tor', detail: `tor: connect to ${ONION}:443 refused` },
        { id: 'd2'.repeat(16), to: bo.did, contact: 'bo', name: 'ip.bin', size: 2000, sha256: 'd2'.repeat(32), state: 'failed', reason: 'send', detail: 'no answer from 203.0.113.7:3478 nor [2001:db8::1]:3478 nor turn://relay.sigelo.ai:3478' });
      TL.direct = { [bo.did]: true };
      await poll(); await poll();
      const t = root.textContent;
      ok(!/\.onion|203\.0\.113\.7|2001:db8|:3478|:443|turn:\/\//.test(t) && !has('Tor when there is no direct path') && !has('Direct on') && !aria('Tor only', 'INPUT') && !has('install sigelo-transfer'),
        `Files: no onion address, no IP or host:port, no Tor checkbox, no direct switches (${t.match(/.{0,40}(onion|203\.0|2001:|:3478|:443).{0,20}/)?.[0] ?? 'none'})`);
      const fcard = (n) => root.all().find((e) => e.className === 'card' && e.textContent.includes(n));
      const cd = fcard('tor.bin')?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Copy details');
      ok(cd && fcard('ip.bin')?.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Copy details'), 'Files: a card whose words had an address taken out offers Copy details');
      await cd?.click(); await settle();
      ok(String(sandbox.copied ?? '').includes(`${ONION}:443`), `Copy details carries the raw text (the address) for support (${sandbox.copied})`);
      const hl = root.all().find((e) => e.attrs['data-route-link'] === '');
      ok(hl?.textContent.includes('How files go') && hl.textContent.includes('Through the relay'), `Files: "How files go" names the route (the default: Through the relay) (${hl?.textContent})`);
      TL.out = TL.out.filter((x) => !['tor.bin', 'ip.bin'].includes(x.name)); TL.direct = {};
      await hl.click(); await settle(); await poll(); await settle();
      ok(h1() === 'Privacy', `"How files go" opens Settings → Privacy (${h1()})`);
    }
    // Settings → Privacy: the route for everyone, a round trip (POST /api/transfers/settings {route}); Tor offered only
    // where a tor daemon answers.
    {
      const rr = (l) => root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.attrs.name === 'How files go' && e.attrs['aria-label'] === l);
      ok(rr('Through the relay')?.checked === true && rr('Direct')?.checked === false && !rr('Tor') && has('Your own agents: always direct'),
        'Privacy: How files go, Through the relay by default, Direct; no Tor without a tor daemon');
      rr('Direct').checked = true; fire(rr('Direct'), 'change'); await settle(); await settle(); await poll(); await settle();
      ok(calls.some(([, p, b]) => p === '/api/transfers/settings' && b?.route === 'direct') && TS.route === 'direct' && rr('Direct')?.checked === true && rr('Through the relay')?.checked === false,
        `Privacy: Direct → POST /api/transfers/settings {route: direct}, read back checked (${TS.route})`);
      TS.tor_daemon = { serve: true, connect: true }; await sandbox.ui.go('settings'); await settle(); await sandbox.ui.go('set-privacy'); await settle(); await poll(); await settle();
      ok(rr('Tor') && aria('Tor when there is no direct path', 'INPUT'), 'Privacy: with a tor daemon, Tor among the choices and the Tor fallback switch');
      rr('Through the relay').checked = true; fire(rr('Through the relay'), 'change'); await settle(); await settle();
      TS.tor_daemon = { serve: false, connect: false };
      ok(TS.route === 'relay', 'Privacy: back to Through the relay');
    }
    // A send never asks (no "Direct with …?" sheet): a host with no route yet (409 direct_ask) gets the default (relay) and the
    // same send goes again, once.
    {
      const sendWas = routes['POST /api/transfers/send'], sends = [];
      delete TS.route;
      routes['POST /api/transfers/send'] = (b) => { sends.push(b); return TS.route ? { id: 'ef'.repeat(16), state: 'offered' } : { __error: { check: 'direct_ask', message: 'direct shows bo this device\'s public and local addresses; say once whether it may' } }; };
      await sandbox.ui.go('chat', bo.did); await settle(); await poll();
      await aria('Attach', 'BUTTON').click(); await settle();
      await root.all().find((e) => e.className === 'pick' && e.textContent === 'Camera').click(); await settle(); await settle(); await poll();
      await btn('Send')?.click(); await settle(); await settle(); await poll();
      ok(!sheet() && !has('Direct with') && !has('Allow direct') && TS.route === 'relay' && sends.length === 2 && sends.every((b) => b.direct === undefined && b.to === bo.did),
        `a photo sent where no route was set: no question, the default (relay) kept, the send again with nothing added (${sends.length} sends, route ${TS.route}, sheet ${sheet() ? sh1() : 'none'})`);
      routes['POST /api/transfers/send'] = sendWas;
    }
    await sandbox.ui.go('chat-info', bo.did); await settle(); await poll(); await settle();
    const ta = aria('Their files without asking', 'SELECT');
    ok(ta?.value === '' && ta.kids.map((x) => x.textContent).join('|') === 'Default (up to 25 MB)|Always ask|Up to 10 MB|Up to 25 MB|Up to 100 MB|Up to 500 MB|Up to 2000 MB',
      `Chat settings: their files without asking, the default (25 MB) first (${ta?.kids.map((x) => x.textContent).join('|')})`);
    ta.value = '0'; fire(ta, 'change'); await settle(); await settle();
    ok(sandbox.auto?.contact === bo.did && sandbox.auto.mb === 0 && TL.auto[bo.did] === 0, `Always ask → POST /api/transfers/auto {contact, mb: 0} (${JSON.stringify(sandbox.auto)})`);
    await poll(); const ta2 = aria('Their files without asking', 'SELECT');
    ta2.value = ''; fire(ta2, 'change'); await settle();
    ok(sandbox.auto?.mb === null && !(bo.did in TL.auto), 'Default → POST /api/transfers/auto {contact, mb: null}');
    // UX review 10: how files go with this person, their own route over the default (Settings → Privacy), in a sheet.
    {
      const rrow = () => root.all().find((e) => e.attrs['data-route-row'] === bo.did);
      const rr = (l) => root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.attrs.name === 'How files go with them' && e.attrs['aria-label'] === l);
      ok(rrow()?.textContent.includes('How files go') && rrow().textContent.includes('Default (through the relay)'), `Chat settings: How files go, the default named (${rrow()?.textContent})`);
      await rrow().click(); await settle();
      ok(sheet() && sh1() === 'How files go with bo' && rr('Default (through the relay)')?.checked === true && rr('Direct') && !rr('Tor'), 'its sheet: Default checked, Direct and Through the relay, no Tor without a daemon');
      rr('Direct').checked = true; fire(rr('Direct'), 'change'); await settle(); await settle(); await poll(); await settle();
      ok(sandbox.route?.contact === bo.did && sandbox.route.route === 'direct' && TL.route[bo.did] === 'direct' && !sheet() && rrow()?.textContent.includes('Direct') && !rrow().textContent.includes('Default'),
        `Direct for bo → POST /api/transfers/direct {contact, route: direct}; the row says Direct (${rrow()?.textContent})`);
      await sandbox.ui.go('set-privacy'); await settle(); await poll(); await settle();
      const own = root.all().find((e) => e.attrs['data-route'] === bo.did);
      ok(own?.textContent.includes('bo') && own.textContent.includes('Direct'), `Privacy lists bo's own choice (${own?.textContent})`);
      await own.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Default').click(); await settle(); await settle();
      ok(sandbox.route?.route === null && !(bo.did in TL.route), 'Privacy: Default → POST /api/transfers/direct {contact, route: null}');
      await sandbox.ui.go('chat-info', bo.did); await settle(); await poll(); await settle();
      ok(rrow()?.textContent.includes('Default (through the relay)'), `round trip: the person's page reads the default again (${rrow()?.textContent})`);
    }
    // Voice messages: "Voice" in the "+" once this page can record (getUserMedia and
    // MediaRecorder); the recorder (voice-web.mjs) over a fake MediaRecorder; the recording in pieces, then sent.
    {
      const VW = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'voice-web.mjs')).href);
      const VSHA = 'cd'.repeat(32), HSHA = 'ce'.repeat(32), REC = { tracks: 0, audios: [], bytes: Uint8Array.from({ length: 200_000 }, (_, i) => i % 256) };
      REC.bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
      class Rec {
        static isTypeSupported(t) { return t === 'audio/webm;codecs=opus'; }
        constructor(_s, o) { this.mimeType = o.mimeType; this.state = 'inactive'; REC.made = o; }
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable?.({ data: new Blob([REC.bytes]) }); this.onstop?.(); }, 5); }
      }
      class FakeAudio {
        constructor(src) { Object.assign(this, { src, paused: true, currentTime: 0, duration: 42, lis: {} }); REC.audios.push(this); }
        addEventListener(t, f) { (this.lis[t] ??= []).push(f); }
        fire(t) { for (const f of this.lis[t] ?? []) f(); }
        async play() { this.paused = false; }
        pause() { this.paused = true; this.fire('pause'); }
      }
      // Before: no microphone API here, no Voice (the row as above).
      Object.assign(TS, { voice: true, mic: true });
      await sandbox.ui.go('settings'); await settle(); await poll();
      const kl2 = aria('Keep location in photos', 'INPUT'); kl2.checked = false; fire(kl2, 'change'); await settle();
      await sandbox.ui.go('chat', bo.did); await settle(); await poll();
      const row = () => trayEl()?.all().filter((e) => e.className === 'pick').map((e) => e.textContent).join();
      ok(row() === 'Photo,Camera,File,Signed message', `no microphone API in this page: no Voice (${row()})`);
      sandbox.navigator.mediaDevices = { getUserMedia: async (c) => { REC.asked = c; if (REC.deny) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); return { getTracks: () => [{ stop() { REC.tracks++; } }] }; } };
      Object.assign(sandbox, { MediaRecorder: Rec, Blob, atob, btoa, Audio: FakeAudio, crypto: globalThis.crypto, sigeloVoice: VW });
      const parts = [];
      Object.assign(routes, {
        'POST /api/transfers/mic': () => (REC.micBlocked ? { __error: { check: 'mic_blocked', message: 'Android no longer asks' } } : REC.micNo ? { __error: { check: 'mic_permission', message: 'the microphone is off for Sigelo' } } : { granted: true }),
        'POST /api/transfers/voice-part': (b) => { parts.push(b); return { rec: b.rec, size: b.offset + Buffer.from(b.data, 'base64').length }; },
        'POST /api/transfers/send': (b) => { sandbox.sent = b; return { id: 'ef'.repeat(16), state: 'offered', ...(b.voice && { sha256: VSHA, name: b.voice.name, size: 200_000 }) }; },
        'POST /api/transfers/mic-settings': () => { REC.settings = (REC.settings ?? 0) + 1; return { opened: true }; },
        'GET /api/transfers/audio': (_b, path) => ({ id: /id=([0-9a-f]+)/.exec(path)[1], type: 'audio/webm', data: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 9]).toString('base64') }),
      });
      sandbox.seq = (sandbox.seq ?? 1) + 1; await poll();
      ok(row() === 'Photo,Camera,File,Voice,Signed message', `a page that records: the "+" row Photo, Camera, File, Voice, Signed message (${row()})`);
      const sends0 = calls.filter(([, p]) => p === '/api/transfers/send').length;
      await choose('Voice');
      const recSheet = sheet();
      ok(calls.some(([, p]) => p === '/api/transfers/mic') && REC.asked?.audio === true && REC.made?.mimeType === 'audio/webm;codecs=opus' && recSheet && has('Recording') && has('/ 5:00') && has('sigelo asks for the microphone to record a voice message.') === false,
        'Voice: the microphone asked of the shell at this first tap, then getUserMedia({audio}) and MediaRecorder (webm/opus) at once; the sheet shows the time out of 5:00');
      await sleep(450);
      await btn('Send').click(); await settle(); await settle(); await poll();
      const whole = Buffer.concat(parts.map((p) => Buffer.from(p.data, 'base64')));
      ok(parts.length === 2 && parts[0].offset === 0 && parts[1].offset === 128 * 1024 && parts.every((p) => p.rec === parts[0].rec && /^[0-9a-f]{32}$/.test(p.rec)) && Buffer.compare(whole, Buffer.from(REC.bytes)) === 0,
        `Send: the recording to the shell in pieces of 128 KiB (POST /api/transfers/voice-part) (${parts.map((p) => p.offset)})`);
      const sv = sandbox.sent;
      ok(sv?.to === bo.did && sv.rec === parts[0].rec && /^voice-\d{8}-\d{6}\.webm$/.test(sv.voice?.name) && sv.voice.type === 'audio/webm' && sv.voice.duration_s === 1 && sv.voice.waveform === undefined && !('data' in sv.voice),
        `then POST /api/transfers/send {to, rec, voice: {name, type, duration_s}} (no Web Audio here: no waveform) (${JSON.stringify(sv)})`);
      ok(REC.tracks === 1 && !sheet(), `the microphone let go, the sheet closed (${REC.tracks} ${Boolean(sheet())})`);
      // The shell refuses the microphone: said, nothing recorded.
      REC.micNo = true; const asked0 = REC.asked; REC.asked = null;
      await choose('Voice');
      ok(sheet() && has('The microphone is off for Sigelo. Tap Voice again to allow it.') && btn('Close') && !btn('Open settings') && REC.asked === null && !has('Recording') && !REC.settings,
        'RECORD_AUDIO refused (mic_permission): one line in the Voice sheet, tap Voice again; nothing recorded, no settings page yet');
      await btn('Close').click(); await settle();
      // A refusal is never final: the next tap asks again, and a yes records.
      REC.micNo = false;
      const mics0 = calls.filter(([, p]) => p === '/api/transfers/mic').length;
      await choose('Voice');
      ok(calls.filter(([, p]) => p === '/api/transfers/mic').length === mics0 + 1 && REC.asked?.audio === true && has('Recording'), 'Voice again after a refusal: asked again; allowed, it records');
      await btn('Cancel').click(); await settle(); await settle();
      // Android asks no more (refused twice, "don't ask again"): the same tap opens the app's settings page, one line what to switch on.
      REC.micBlocked = true; REC.asked = null;
      await choose('Voice'); await settle();
      ok(REC.settings === 1 && sheet() && has('Permissions → Microphone → Allow') && btn('Open settings') && REC.asked === null, 'mic_blocked: the tap opens the app\'s settings page at once (POST /api/transfers/mic-settings), one line naming what to switch on');
      await btn('Open settings').click(); await settle();
      ok(REC.settings === 2, 'and Open settings there again');
      await btn('Close').click(); await settle();
      REC.micBlocked = false; REC.asked = asked0;
      // The page's own ask refused (a browser tab, or the WebView's): the same line, Close.
      REC.deny = true;
      await choose('Voice'); await settle();
      ok(sheet() && has('The microphone is off for Sigelo. Tap Voice again to allow it.') && btn('Close'), 'getUserMedia refused (NotAllowedError): the same line in the sheet');
      await btn('Close').click(); await settle();
      REC.deny = false;
      // Cancel: nothing sent, the microphone let go.
      await choose('Voice'); await sleep(250);
      await btn('Cancel').click(); await settle(); await settle();
      ok(calls.filter(([, p]) => p === '/api/transfers/send').length === sends0 + 1 && REC.tracks === 3 && !sheet(), `Cancel: nothing sent, the microphone let go (${REC.tracks})`);
      // The bubbles: mine plays what was recorded here; theirs "receiving…" until it lands, then plays the file.
      const wave = Buffer.from([10, 200, 90]).toString('base64');
      MSGS[bo.did] = [...(MSGS[bo.did] ?? []),
        { n: 20, dir: 'out', at: now(), iat: now(), text: 'Voice message', label: 'sigelo-voice/0', status: 'sent', code: null, detail: null, link: null, voice: { name: sv.voice.name, size: 200_000, type: 'audio/webm', sha256: VSHA, duration_s: 1 } },
        { n: 21, dir: 'in', at: now(), iat: now(), text: 'Voice message', label: 'sigelo-voice/0', status: null, code: null, detail: null, link: null, voice: { name: 'voice-20261117-150000.webm', size: 5, type: 'audio/webm', sha256: HSHA, duration_s: 42, waveform: wave } }];
      TL.in.push({ id: '34'.repeat(16), from: bo.did, contact: 'bo', name: 'voice-20261117-150000.webm', size: 5, sha256: HSHA, state: 'active', live: true, got: 2 });
      sandbox.seq = (sandbox.seq ?? 1) + 1; await poll(); await poll();
      const vb = () => root.all().find((e) => e.attrs['data-voice'] === HSHA), playOf = (el) => el?.all().find((e) => e.tagName === 'BUTTON' && e.className.includes('vplay'));
      ok(vb()?.textContent.includes('0:42 · receiving… 40 %') && !playOf(vb()) && vb().all().filter((e) => e.parentNode?.className === 'vwave').length === 3,
        `theirs, coming: its length, "receiving…" and how far, the waveform; no play yet (${vb()?.textContent})`);
      const mineB = root.all().find((e) => e.attrs['data-voice'] === VSHA);
      ok(playOf(mineB) && mineB.textContent.includes('0:01'), `mine: plays what was recorded here (${mineB?.textContent})`);
      TL.in.at(-1).state = 'done'; TL.in.at(-1).saved = 'content://media/external/downloads/7'; TL.in.at(-1).live = undefined; TL.in.at(-1).got = 5;
      sandbox.seq = (sandbox.seq ?? 1) + 1; await poll(); await poll();
      const pb = playOf(vb());
      ok(pb?.attrs['aria-label'] === 'Play voice message' && vb().textContent.includes('0:42 · voice message'), `landed: Play (${vb()?.textContent})`);
      await pb.click(); await settle();
      const a1 = REC.audios.at(-1);
      ok(calls.some(([m, p]) => m === 'GET' && p === `/api/transfers/audio?id=${'34'.repeat(16)}`) && a1?.src.startsWith('blob:') && a1.paused === false && playOf(vb()).attrs['aria-label'] === 'Pause',
        'Play → GET /api/transfers/audio?id=…, an <audio> from a blob: URL, playing; the button says Pause');
      a1.currentTime = 21; a1.fire('timeupdate');
      const prog = vb().all().find((e) => e.className === 'meter vprog')?.kids[0];
      ok(prog?.style.width === '50%', `the progress bar follows the playback (${prog?.style.width})`);
      await playOf(vb()).click(); await settle();
      ok(a1.paused === true && playOf(vb()).attrs['aria-label'] === 'Play voice message', 'Pause: paused, the button says Play again');
      const gets = calls.filter(([m, p]) => m === 'GET' && p.startsWith('/api/transfers/audio')).length;
      await playOf(root.all().find((e) => e.attrs['data-voice'] === VSHA)).click(); await settle();
      ok(REC.audios.at(-1).paused === false && REC.audios.at(-1) !== a1 && a1.paused && calls.filter(([m, p]) => m === 'GET' && p.startsWith('/api/transfers/audio')).length === gets,
        'mine: plays from the bytes recorded here (no fetch), the other one stopped');
      for (const k of ['MediaRecorder', 'Audio', 'sigeloVoice']) delete sandbox[k];
      delete sandbox.navigator.mediaDevices;
    }
    sandbox.transfers = undefined; sandbox.seq = (sandbox.seq ?? 1) + 1;
    await sandbox.ui.go('chats'); await settle(); await poll();
  }

  // ---- a chat's browser (UI-API.md "Browse"): the tabs under a contact's page (Media, Files, Voice, Links, Groups) and a
  // group's (Pinned for a home group, no Groups), from a seeded history: the fake route classes it with page.mjs's own
  // linksIn and fileTab. The counts, the empty sentences, a tab loaded when it opens first, Load older, the viewer, the
  // player, the file's open, a link as the chat's (the browser outside the app, nothing fetched), groups in common.
  {
    const PG = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'page.mjs')).href);
    const bo = G_.contacts[0], cy = G_.contacts[1], sha = (c) => c.repeat(64), jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64'), t0 = now() - 3600;
    const ph = { type: 'image/jpeg', data: jpeg, w: 4, h: 3, sha256: sha('a'), size: 2000, name: 'beach.jpg' }, vo = { name: 'v.webm', type: 'audio/webm', size: 900, sha256: sha('c'), duration_s: 7 };
    const GA = 'e'.repeat(32), GB = 'f'.repeat(32), GH = '9'.repeat(32);
    const BRW = { asked: [], page: 3, hist: {
      [bo.did]: [{ n: 1, dir: 'in', at: t0, text: 'see https://example.org/a, and http://x.test/b?c=1.' }, { n: 2, dir: 'in', at: t0 + 1, text: 'Photo', photo: ph },
        { n: 3, dir: 'in', at: t0 + 2, text: 'file report.pdf (1200 bytes), saved at /data/report.pdf', file: { name: 'report.pdf', size: 1200, sha256: sha('b'), via: 'relay', transfer: null } },
        { n: 4, dir: 'in', at: t0 + 3, text: 'Voice message', voice: vo }, { n: 5, dir: 'out', at: t0 + 4, text: 'ftp://no.example and https://example.org/a' },
        { n: 6, dir: 'in', at: t0 + 5, text: 'join us https://sigelo.io/join#GRP-7Q4K-M2XD' }],
      [GH]: [{ mid: '1'.repeat(16), dir: 'in', name: 'zed', at: t0, text: 'docs https://docs.example/x' }] },
    pins: { [GH]: [{ mid: '1'.repeat(16), dir: 'in', name: 'zed', at: t0, text: 'docs https://docs.example/x' }] } };
    const TL2 = { out: [], in: [{ id: '77'.repeat(16), from: bo.did, contact: 'bo', name: 'v.webm', size: 900, sha256: sha('c'), state: 'done' }, { id: '78'.repeat(16), from: bo.did, contact: 'bo', name: 'film.mkv', size: 3e9, sha256: sha('d'), state: 'active', got: 1e9, live: 'direct' }], direct: {}, auto: {}, settings: {} };
    const was = { browse: routes['GET /api/browse'], tl: routes['GET /api/transfers'], ts: routes['GET /api/transfers/settings'], audio: routes['GET /api/transfers/audio'], files: routes['GET /api/files/data'] };
    Object.assign(routes, {
      'GET /api/browse': (_b, path) => {
        const u = new URLSearchParams(path.split('?')[1]), chat = u.get('contact') ?? u.get('group'), tab = u.get('tab'), before = u.get('before');
        BRW.asked.push(`${chat === bo.did ? 'bo' : chat === cy.did ? 'cy' : chat.slice(0, 2)}:${tab}${before !== null ? `<${before}` : ''}`);
        const L = { media: [], files: [], voice: [], links: [], ...(BRW.pins[chat] && { pinned: BRW.pins[chat] }) };
        for (const r of BRW.hist[chat] ?? []) { if (r.photo) L.media.push(r); else if (r.voice) L.voice.push(r); else if (r.file) L[PG.fileTab(r.file.name)].push(r); else for (const l of PG.linksIn(r.text)) L.links.push({ ...r, text: undefined, ...l }); }
        const all = L[tab] ?? [], end = before === null ? all.length : Number(before), start = Math.max(0, end - BRW.page);
        return { chat, kind: u.get('group') ? 'group' : 'contact', tab, counts: Object.fromEntries(Object.entries(L).map(([k, v]) => [k, v.length])), items: all.slice(start, end).reverse(), older: start > 0 ? start : null, ...(tab === 'files' && { skip: [sha('a'), sha('c')] }) };
      },
      'GET /api/transfers': () => TL2, 'GET /api/transfers/settings': () => ({ tor: false, prefer: 'fast', auto_mb: 25, keep_location: false, tor_daemon: { serve: false, connect: false }, direct_available: true, pick: false, open: false }),
      'GET /api/transfers/audio': (_b, path) => ({ id: /id=([0-9a-f]+)/.exec(path)[1], type: 'audio/webm', data: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 9]).toString('base64') }),
      'GET /api/files/data': (_b, path) => ({ name: 'report.pdf', data: Buffer.from('%PDF-1').toString('base64'), n: /n=(\d+)/.exec(path)?.[1] }),
    });
    const member = (c) => ({ did: c.did, name: c.name, role: 'human', me: false, contact: true });
    const g1 = (gid, name, ms) => ({ gid, name, status: 'member', ver: 1, brake: 20, creator: ME, creator_name: null, mine: true, foreign: false, run: 0, unread: 0, quiet: false, last: null, notifications: 'on', notify: true,
      members: [{ did: ME, name: 'creator', role: 'human', me: true, contact: false }, ...ms.map(member)] });
    const groupsWas = GR.groups; GR.groups = [];
    GR.groups.push(g1(GA, 'Trip', [bo, cy]), g1(GB, 'Work', [cy]), { ...g1(GH, 'Porto', [bo]), v: 2, home: 'relay.sigelo.ai', home_own: true, ended: null, banned: false, role: 'member', owner: ME, owner_words: 'amber otter violin harbor', owner_name: null,
      settings: { name: 'Porto', about: '', avatar: null, channel: false, join: 'request', history: 'request', agents: true, brake: 20 }, pins: ['1'.repeat(16)], requests: 0, links: [], barred: [], joining: null,
      members: [{ did: ME, name: 'me', kind: 'human', role: 'member', me: true, contact: false }, { did: bo.did, name: 'bo', kind: 'human', role: 'owner', me: false, contact: true }] });
    bump(); sandbox.seq = (sandbox.seq ?? 1) + 1; sandbox.transfers = { asked: 0, active: 1 };
    await poll();
    const bt = () => root.all().filter((e) => e.attrs.role === 'tab'), tabOf = (k) => bt().find((e) => e.attrs['data-btab'] === k), panelEl = () => root.all().find((e) => e.attrs.role === 'tabpanel');
    const scrNow = () => root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
    await sandbox.ui.go('chat-info', bo.did); await settle(); await poll(); await settle();
    const tl = root.all().find((e) => e.attrs.role === 'tablist');
    ok(tl && bt().map((e) => e.attrs['data-btab']).join() === 'media,files,voice,links,groups' && bt().every((e) => e.tagName === 'BUTTON') && tabOf('media').attrs['aria-selected'] === 'true'
      && bt().filter((e) => e.attrs['aria-selected'] === 'true').length === 1 && panelEl()?.attrs['aria-labelledby'] === tabOf('media').attrs.id,
      `a contact's page: the tab bar (buttons, role tab, aria-selected) Media, Files, Voice, Links, Groups; Media open (${bt().map((e) => e.textContent)})`);
    ok(bt().map((e) => e.textContent).join() === 'Media 1,Files 1,Voice 1,Links 4,Groups 2', `each tab's count in its label once known (${bt().map((e) => e.textContent)})`);
    ok(BRW.asked.join() === 'bo:media', `lazy: the open tab asked for only (${BRW.asked})`);
    await poll(); await poll();
    ok(BRW.asked.join() === 'bo:media', `lazy: not asked again while the chat has not moved (${BRW.asked})`);
    // Media: the photo's tile, a tap shows the existing viewer (the preview large, in a sheet).
    const tile = root.all().find((e) => e.attrs['data-bmedia'] === sha('a'));
    ok(tile && root.all().some((e) => e.className === 'bgrid') && tile.all().some((e) => e.tagName === 'IMG'), 'Media: the photo in the grid, its preview as the thumbnail');
    await tile.all().find((e) => e.tagName === 'BUTTON').click(); await settle();
    ok(sh1() === 'beach.jpg' && sheet().all().some((e) => e.tagName === 'IMG' && /photo/.test(e.className)), `Media: a tap opens the viewer (${sh1()})`);
    await aria('Close', 'BUTTON').click(); await settle();
    // Files: the file with "size · date", a transfer on its way with its state; the photo's and voice's transfers left out.
    await tabOf('files').click(); await settle();
    const fr = root.all().find((e) => e.attrs['data-bfile'] === sha('b')), mv = root.all().find((e) => e.attrs['data-btransfer']);
    ok(BRW.asked.join() === 'bo:media,bo:files' && tabOf('files').attrs['aria-selected'] === 'true' && tabOf('media').attrs['aria-selected'] === 'false', `Files: asked when it opens (${BRW.asked})`);
    ok(fr?.textContent.startsWith('report.pdf1 KB · ') && mv?.textContent.includes('film.mkv') && mv.textContent.includes('moving') && !root.all().some((e) => e.attrs['data-btransfer'] === '77'.repeat(16)),
      `Files: icon, name, "size · date"; a big file on its way with its state; a voice message's transfer is not a file (${fr?.textContent} | ${mv?.textContent})`);
    const nc = calls.length;
    await fr.click(); await settle();
    ok(calls.slice(nc).some(([m, p]) => m === 'GET' && p === '/api/files/data?n=3'), `Files: a tap opens it as the chat does (its bytes, n=3) (${calls.slice(nc).map((c) => c[1])})`);
    // Voice: the row plays inline with the chat's player.
    await tabOf('voice').click(); await settle();
    const vr = root.all().find((e) => e.attrs['data-bvoice'] === sha('c')), play = vr?.all().find((e) => e.attrs['aria-label'] === 'Play voice message');
    ok(vr?.textContent.includes('0:07') && vr.textContent.includes('bo · '), `Voice: duration, who and date (${vr?.textContent})`);
    const AU = [];
    sandbox.Audio = class { constructor(src) { Object.assign(this, { src, paused: true, currentTime: 0, duration: 7 }); AU.push(this); } addEventListener() {} async play() { this.paused = false; } pause() { this.paused = true; } };
    await play?.click(); await settle();
    ok(AU.length === 1 && AU[0].paused === false && calls.some(([, p]) => p === `/api/transfers/audio?id=${'77'.repeat(16)}`) && play.attrs['aria-label'] === 'Pause', 'Voice: a tap plays it inline (the landed file, the same player)');
    delete sandbox.Audio;
    // Links: the host bold, the URL below, the date; newest first; ftp left out; a page, then Load older.
    await tabOf('links').click(); await settle();
    const ls = () => root.all().filter((e) => e.attrs['data-blink']);
    ok(ls().map((e) => e.attrs.href).join(' ') === 'https://sigelo.io/join#GRP-7Q4K-M2XD https://example.org/a http://x.test/b?c=1' && ls()[1].all().find((e) => e.tagName === 'B')?.textContent === 'example.org'
      && ls().every((e) => e.tagName === 'A' && e.attrs.target === '_blank' && e.attrs.rel === 'noopener noreferrer') && btn('Load older'),
      `Links: newest first, host in bold, ftp left out, an <a> that opens outside the app; Load older past the page (${ls().map((e) => e.attrs.href)})`);
    await btn('Load older').click(); await settle();
    ok(BRW.asked.at(-1) === 'bo:links<1' && ls().length === 4 && ls()[3].attrs.href === 'https://example.org/a' && !btn('Load older'), `Load older: the next page (before) after the first (${BRW.asked.at(-1)})`);
    const nf = (sandbox.fetched ?? []).length;
    let prevented = false;
    for (const f of ls()[1].on.click ?? []) f({ preventDefault() { prevented = true; }, stopPropagation() {} });
    ok(!prevented && (sandbox.fetched ?? []).length === nf, 'Links: a tap is the link\'s own (the browser outside the app); nothing fetched for a preview');
    for (const f of ls()[0].on.click ?? []) f({ preventDefault() { prevented = true; }, stopPropagation() {} });
    await settle();
    ok(prevented && scrNow() === 'group-join', `Links: a group's link opens the join screen here, as in the chat (${scrNow()})`);
    await back();
    // Groups in common: the groups whose roster has them; a tap opens the group.
    await sandbox.ui.go('chat-info', bo.did); await settle(); await poll();
    await tabOf('groups').click(); await settle();
    const gr = root.all().filter((e) => e.attrs['data-bgroup']);
    ok(gr.map((e) => e.attrs['data-bgroup']).join() === `${GA},${GH}` && gr[0].textContent.includes('Trip') && gr[0].textContent.includes('3 members') && !root.all().some((e) => e.attrs['data-bgroup'] === GB),
      `Groups: the ones in common (Trip, Porto), not Work (${gr.map((e) => e.textContent)})`);
    await gr[0].click(); await settle(); await poll();
    ok(scrNow() === 'group', `Groups: a tap opens the group (${scrNow()})`);
    // The history moved: the open tab asked again (its counts too).
    await sandbox.ui.go('chat-info', bo.did); await settle(); await poll();
    BRW.hist[bo.did].push({ n: 7, dir: 'in', at: now(), text: 'new https://new.example' }); BRW.asked.length = 0;
    await tabOf('links').click(); await settle();
    ok(tabOf('links').textContent === 'Links 5' && ls()[0]?.attrs.href === 'https://new.example', `a tab opened again on a new look of the page reads the new history (${tabOf('links').textContent})`);
    sandbox.seq += 1; BRW.hist[bo.did].push({ n: 8, dir: 'in', at: now(), text: 'and https://later.example' }); await poll(); await settle();
    ok(tabOf('links').textContent === 'Links 6' && ls()[0]?.attrs.href === 'https://later.example', `the chat moved: the open tab read again (${BRW.asked})`);
    // Empty tabs: one short sentence each.
    await sandbox.ui.go('chat-info', cy.did); await settle(); await poll(); await settle();
    const said = [];
    for (const k of ['media', 'files', 'voice', 'links']) { await tabOf(k).click(); await settle(); said.push(panelEl()?.all().find((e) => e.attrs['data-bempty'] === k)?.textContent); }
    ok(said.join('|') === 'No photos or videos yet.|No files yet.|No voice messages yet.|No links yet.' && bt().map((e) => e.textContent).join() === 'Media 0,Files 0,Voice 0,Links 0,Groups 2',
      `empty tabs: one sentence each; counts 0 (${said.join('|')} ${bt().map((e) => e.textContent)})`);
    // The keyboard: Right and Left move between the tabs (and open them).
    for (const f of root.all().find((e) => e.attrs.role === 'tablist').on.keydown ?? []) f({ key: 'ArrowRight', preventDefault() {} });
    await settle();
    ok(tabOf('groups').attrs['aria-selected'] === 'true' && tabOf('groups').attrs.tabindex === '0' && tabOf('links').attrs.tabindex === '-1', 'the keyboard: Right moves to the next tab (roving tabindex)');
    // A group's page: a group of contacts (no Pinned, no Groups); a home group (Pinned, a tap goes to the message).
    BRW.asked.length = 0;
    await sandbox.ui.go('group-info', GA); await settle(); await poll(); await settle();
    ok(bt().map((e) => e.attrs['data-btab']).join() === 'media,files,voice,links' && BRW.asked.join() === `${GA.slice(0, 2)}:media`, `a group's page: Media, Files, Voice, Links (no Groups, no Pinned) (${bt().map((e) => e.attrs['data-btab'])})`);
    await sandbox.ui.go('group-info', GH); await settle(); await poll(); await settle();
    ok(bt().map((e) => e.attrs['data-btab']).join() === 'media,files,voice,links,pinned' && tabOf('pinned').textContent === 'Pinned 1' && tabOf('links').textContent === 'Links 1', `a home group's page: Pinned too (${bt().map((e) => e.textContent)})`);
    await tabOf('pinned').click(); await settle();
    const pr = root.all().find((e) => e.attrs['data-bpin'] === '1'.repeat(16));
    ok(pr?.textContent.includes('zed') && pr.textContent.includes('docs https://docs.example/x'), `Pinned: who and the line (${pr?.textContent})`);
    await pr.click(); await settle(); await poll();
    ok(scrNow() === 'group', `Pinned: a tap goes to the message in the chat (${scrNow()})`);
    // Put back as it was.
    for (const [k, v] of Object.entries({ 'GET /api/browse': was.browse, 'GET /api/transfers': was.tl, 'GET /api/transfers/settings': was.ts, 'GET /api/transfers/audio': was.audio, 'GET /api/files/data': was.files })) { if (v) routes[k] = v; else delete routes[k]; }
    GR.groups = groupsWas; bump();
    sandbox.transfers = undefined; sandbox.seq += 1;
    await sandbox.ui.go('chats'); await settle(); await poll();
  }

  // ---- The player (the operator: "play videos in the app like Telegram"; ui.js "THE PLAYER", UI-API.md "Player"): a video
  // whose bytes are here opens full screen in the page's <video>: the file read (GET /api/files/data) while "Loading the
  // video…" shows, play and pause, the seek bar with the time, mute, speed, More (Open with…, Save to gallery), the controls
  // fading while it plays; Back, Escape and a swipe down close it and end playback (its object URL revoked). The Android
  // app's picture in picture through sigeloLocal.pip: allowed while a video is ready and no call is live or ringing, the
  // page alone on the video in the small window ({ev:"pip"}), its buttons ({ev:"pip-action"}); a browser's own on a button
  // where document.pictureInPictureEnabled. Every way a video opens, walked by taps from Chats: the reachability table.
  {
    const bo = G_.contacts[0], t0 = now() - 600, sha = (c) => c.repeat(64);
    const V = { film: sha('7'), mine: sha('8'), mkv: sha('b'), gone: sha('c'), media: sha('e') };
    const fmv = (n, dir, s, name, size) => ({ n, dir, at: t0 + n, iat: t0 + n, text: dir === 'out' ? `File: ${name}` : `file ${name} (${size} bytes), saved at /files/bo/${name}`, label: 'sigelo-file/0', status: dir === 'out' ? 'sent' : null,
      code: null, detail: null, link: null, ...(dir === 'out' && { kept: true }), file: { name, size, sha256: s, via: 'relay', transfer: null } });
    const FILES = { 51: 'film.mp4', 52: 'mine.webm', 53: 'odd.mkv', 54: 'gone.mp4', 55: 'beach.mov' }, reads = [];
    const msgsWas = MSGS[bo.did] ?? [], was = { files: routes['GET /api/files/data'], tl: routes['GET /api/transfers'], browse: routes['GET /api/browse'], orph: routes['GET /api/files/orphans'] };
    MSGS[bo.did] = [...msgsWas, fmv(51, 'in', V.film, 'film.mp4', 3000), fmv(52, 'out', V.mine, 'mine.webm', 2000), fmv(53, 'in', V.mkv, 'odd.mkv', 900), fmv(54, 'in', V.gone, 'gone.mp4', 900)];
    const TLV = { out: [], in: [{ id: 'f1'.repeat(16), from: bo.did, contact: 'bo', name: 'trip.mp4', size: 4000, sha256: sha('f'), state: 'done', saved: '/files/bo/trip.mp4', path_used: 'relay' }], direct: {}, auto: {}, settings: {} };
    Object.assign(routes, {
      'GET /api/files/data': (_, path) => {
        reads.push(path.split('?')[1]);
        const n = Number(/n=(\d+)/.exec(path)?.[1]), name = /id=f1/.test(path) ? 'trip.mp4' : /orphan=/.test(path) ? 'old.mp4' : FILES[n] ?? 'x.mp4';
        if (name === 'gone.mp4') return { __error: { check: 'file_gone', message: 'gone.mp4 is not on this device any more' } };
        return { name, size: 6, data: Buffer.from([0, 0, 0, 24, 0x66, 0x74]).toString('base64') };
      },
      'GET /api/transfers': () => TLV,
      'GET /api/files/orphans': () => ({ files: [{ id: 'o1', name: 'old.mp4', size: 6, dir: 'in', chat: 'zed', open: false }], count: 1, bytes: 6 }),
      'GET /api/browse': (_b, path) => {
        const u = new URLSearchParams(path.split('?')[1]), tab = u.get('tab'), items = tab === 'media' ? [fmv(55, 'in', V.media, 'beach.mov', 5000)] : [];
        return { chat: u.get('contact'), kind: 'contact', tab, counts: { media: 1, files: 0, voice: 0, links: 0 }, items, older: null };
      },
    });
    // The fake DOM's <video>: play and pause as a page's, their events; the box it is laid out in.
    const media0 = { play: El.prototype.play, pause: El.prototype.pause, load: El.prototype.load, rect: El.prototype.getBoundingClientRect, pip: El.prototype.requestPictureInPicture };
    El.prototype.play = async function play() { this.paused = false; fire(this, 'play'); };
    El.prototype.pause = function pause() { if (this.paused === false) { this.paused = true; fire(this, 'pause'); } };
    El.prototype.load = function load() {};
    El.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 800 });
    const L0 = sandbox.sigeloLocal, keep = { pip: L0.pip, openFile: L0.openFile, saveGallery: L0.saveGallery }, pipLog = [], rects = [], opened = [], gallery = [];
    let pipFn = null;
    L0.pip = { set: async (o) => { pipLog.push(o); return { supported: true }; }, rect: async (r) => { rects.push(r); }, onEvent(fn) { pipFn = fn; } };
    L0.openFile = async (name, bytes) => { opened.push([name, bytes.length]); };
    L0.saveGallery = async (name, bytes) => { gallery.push([name, bytes.length]); return { name, where: 'gallery' }; };
    const revoke0 = URL.revokeObjectURL, revoked = [];
    URL.revokeObjectURL = (u) => { revoked.push(u); return revoke0(u); };
    const view = () => sandbox.ui.stack().at(-1)?.view, scr = () => root.all().find((e) => e.attrs['data-player'] !== undefined);
    const vid = () => scr()?.all().find((e) => e.tagName === 'VIDEO'), stage = () => scr()?.all().find((e) => e.className === 'pstage');
    const ctl = (label) => scr()?.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === label);
    const ready = (v, w = 1280, hh = 720, d = 90) => { Object.assign(v, { duration: d, videoWidth: w, videoHeight: hh, currentTime: 0 }); fire(v, 'loadedmetadata'); };
    const ev = (el, type, o) => { for (const f of el.on[type] ?? []) f({ target: el, button: 0, preventDefault() {}, stopPropagation() {}, ...o }); };
    const REACH = [];
    let taps = 0;
    const tap = async (el, what) => { if (!el) throw new Error(`no ${what} to tap (at ${h1()})`); taps++; await el.click(); await settle(); await poll(); await settle(); };
    const fromStart = async () => { taps = 0; sandbox.ui.home('chats'); await settle(); await poll(); };
    const opens = (name) => view() === 'player' && h1() === name && vid()?.src?.startsWith?.('blob:');
    const reached = (feature, path, okv) => { REACH.push([feature, taps, path, okv]); ok(okv, `reachability: ${feature} in ${taps} taps from Chats (${path}) (${h1()})`); };
    const closeIt = async () => { ok(backOf(sandbox) === 'page', 'player: the system Back is the page\'s'); await settle(); await poll(); };
    try {
      sandbox.seq += 1; await poll(); await poll();
      // A chat's bubble: Chats → the chat → Open.
      await fromStart();
      await tap(root.all().find((e) => e.attrs['data-chat'] === bo.did), 'bo\'s chat');
      const fb = (s) => root.all().find((e) => e.attrs['data-file'] === s), ob = (s) => fb(s)?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Open');
      await tap(ob(V.film), 'Open on film.mp4');
      const loading = scr()?.attrs['data-player'] === 'loading' && has('Loading the video…');
      reached('Video player: a video in a chat', 'the chat, Open', opens('film.mp4') && reads.includes('n=51'));
      ok(loading && scr().attrs['data-player'] === 'loading' && scr().all().find((e) => e.className === 'pbar')?.hidden === true && vid().attrs.playsinline === '',
        `player: opens at once in its loading state ("Loading the video…", no controls yet) while the file is read; the picture plays inline (${scr()?.attrs['data-player']})`);
      const v = vid();
      ready(v); await settle();
      ok(scr().attrs['data-player'] === 'ready' && ctl('Pause') && ctl('Mute') && ctl('Play in a small window') && ctl('More') && ctl('Back') && scr().all().some((e) => e.tagName === 'INPUT' && e.attrs.type === 'range' && e.attrs['aria-label'] === 'Position')
        && [ctl('Pause'), ctl('Mute'), ctl('More'), ctl('Back')].every((b) => b.className.split(' ').includes('ib') && b.attrs.title === b.attrs['aria-label']),
        'player: ready and playing (autoplay): Pause, the seek bar (Position), Mute, speed, Play in a small window, More, Back; every icon button a 44 px .ib with its label and title');
      ok(JSON.stringify(pipLog.at(-1)) === JSON.stringify({ on: true, playing: true, w: 1280, h: 720 }) && JSON.stringify(rects.at(-1)) === JSON.stringify({ x: 0, y: 288, w: 400, h: 225 }),
        `pip: the shell told a video may go small (playing, 1280×720) and where its picture sits (letterboxed: ${JSON.stringify(rects.at(-1))})`);
      await ctl('Pause').click(); await settle();
      ok(v.paused === true && ctl('Play') && !ctl('Pause') && scr().all().find((e) => e.className === 'pbig')?.hidden === false && pipLog.at(-1).playing === false,
        'player: Pause pauses (the label becomes Play, the big play mark shows); the shell told it is paused (no auto-enter)');
      const seek = scr().all().find((e) => e.attrs.type === 'range');
      seek.value = '500'; fire(seek, 'input'); fire(seek, 'change');
      const times = scr().all().filter((e) => e.className === 'ptime').map((e) => e.textContent);
      ok(v.currentTime === 45 && times.join() === '0:45,1:30' && seek.attrs['aria-valuetext'] === '0:45 of 1:30', `player: the seek bar moves the video, the time follows (${times}, ${seek.attrs['aria-valuetext']})`);
      await ctl('Mute').click(); await settle();
      const sp = () => scr().all().find((e) => e.className === 'pspeed');
      const speeds = [];
      for (let i = 0; i < 3; i++) { await sp().click(); await settle(); speeds.push(`${sp().textContent}:${v.playbackRate}:${sp().attrs['aria-label']}`); }
      ok(v.muted === true && ctl('Mute').attrs['aria-pressed'] === 'true' && speeds.join('|') === '1.5×:1.5:Playback speed: 1.5×|2×:2:Playback speed: 2×|1×:1:Playback speed: 1×',
        `player: Mute pressed (aria-pressed); speed 1× → 1.5× → 2× → 1× (${speeds.join('|')})`);
      await ctl('Play').click(); await sleep(40); await settle();
      const faded = scr().attrs['data-faded'] === '';
      await stage().click();
      const shown = scr().attrs['data-faded'] === undefined;
      await settle();
      ok(faded && shown, 'player: the controls fade a moment after Play (3 s; the tests\' clock is short), a tap on the picture brings them back');
      // The small window (the Android app): the page shows the video alone; its buttons play and pause; out of it, the player again.
      pipFn({ ev: 'pip', on: true }); await settle();
      const alone = body.attrs['data-pip'] === '' && scr().attrs['data-faded'] === '';
      pipFn({ ev: 'pip-action', action: 'pause' }); await settle();
      const p1 = v.paused;
      pipFn({ ev: 'pip-action', action: 'play' }); await settle();
      pipFn({ ev: 'pip', on: false });
      const full = body.attrs['data-pip'] === undefined && scr().attrs['data-faded'] === undefined;
      await settle();
      ok(alone && p1 === true && v.paused === false && full && view() === 'player',
        'pip: {ev:"pip", on} → the video alone (body[data-pip], no controls); the window\'s Pause and Play act on it; out of it → the full player, controls shown');
      // A call: never small. Live or ringing (the call bar's mark here), the video pauses, the shell is told off, the button goes.
      const n0 = pipLog.length;
      body.setAttribute('data-call', ''); await poll(); await settle();
      const during = { paused: v.paused, off: pipLog.slice(n0).some((o) => o.on === false), button: ctl('Play in a small window')?.hidden };
      await ctl('Play').click(); await settle(); await poll();
      ok(during.paused === true && during.off && during.button === true && pipLog.at(-1).on === false && !pipLog.slice(n0).some((o) => o.on === true),
        `pip: never during a call: it pauses once, the shell told off (no auto-enter), the button hidden; played again during it, still never small (${JSON.stringify(pipLog.slice(n0))})`);
      body.removeAttribute('data-call'); await poll(); await settle();
      ok(pipLog.at(-1).on === true && ctl('Play in a small window')?.hidden === false, 'pip: the call over, allowed again');
      // The small window's own button (the player's): enter now.
      await ctl('Play in a small window').click(); await settle();
      ok(pipLog.at(-1).enter === true && pipLog.at(-1).w === 1280, 'pip: Play in a small window → the shell asked to go small now (enter)');
      // More: Open with… (the system's way, as before) and Save to gallery.
      await ctl('More').click(); await settle();
      const rowsM = sheet()?.all().filter((e) => e.tagName === 'BUTTON' && e.className.startsWith('row')).map((e) => e.textContent);
      await sheet().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Save to gallery').click(); await settle(); await settle();
      await ctl('More').click(); await settle();
      await sheet().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Open with…').click(); await settle(); await settle();
      ok(rowsM?.join('|') === 'Open with…|Save to gallery' && JSON.stringify(gallery) === JSON.stringify([['film.mp4', 6]]) && JSON.stringify(opened.at(-1)) === JSON.stringify(['film.mp4', 6]) && v.paused === true,
        `player: More → Open with… (the system's viewer, the video paused) and Save to gallery (its bytes) (${rowsM})`);
      // Swipe down closes it: playback ends, its object URL let go, the shell told it may not go small.
      const src = v.src;
      await ctl('Play').click(); await settle();
      ev(stage(), 'pointerdown', { clientX: 200, clientY: 100 }); ev(stage(), 'pointermove', { clientX: 205, clientY: 260 });
      const dragged = stage().style.transform === 'translateY(160px)';
      ev(stage(), 'pointermove', { clientX: 205, clientY: 300 }); ev(stage(), 'pointerup', { clientX: 205, clientY: 300 }); await settle(); await poll();
      ok(dragged && view() === 'chat' && v.paused === true && revoked.includes(src) && pipLog.at(-1).on === false,
        `player: a swipe down follows the finger and closes it: the chat again, playback ended, its object URL revoked, never small after (${view()})`);
      // A short drag, sideways or up: nothing closes.
      await ob(V.film).click(); await settle(); await settle(); ready(vid()); await settle();
      ev(stage(), 'pointerdown', { clientX: 200, clientY: 100 }); ev(stage(), 'pointermove', { clientX: 320, clientY: 120 }); ev(stage(), 'pointerup', { clientX: 320, clientY: 120 }); await settle();
      ev(stage(), 'pointerdown', { clientX: 200, clientY: 300 }); ev(stage(), 'pointermove', { clientX: 200, clientY: 340 }); ev(stage(), 'pointerup', { clientX: 200, clientY: 340 }); await settle();
      ok(view() === 'player', 'player: a sideways drag or a short one does not close it');
      // Escape closes it too; and the system Back.
      ev(scr(), 'keydown', { key: ' ', target: scr() }); await settle();
      const spaced = vid().paused === true;
      ev(scr(), 'keydown', { key: 'Escape', target: scr() }); await settle(); await poll();
      ok(spaced && view() === 'chat', 'player: Space plays and pauses, Escape closes it');
      await ob(V.film).click(); await settle(); await settle();
      await closeIt();
      ok(view() === 'chat' && !scr(), 'player: the system Back closes it: the chat again');
      // The sent one (the chat's copy kept): the same player.
      await fromStart();
      await tap(root.all().find((e) => e.attrs['data-chat'] === bo.did), 'bo\'s chat');
      await tap(ob(V.mine), 'Open on mine');
      reached('Video player: a video I sent', 'the chat, Open (mine)', opens('mine.webm') && reads.includes('n=52'));
      await closeIt();
      // A format this phone's player does not take: the error state in words, Open with…; a file not here: Try again.
      await ob(V.mkv).click(); await settle(); await settle();
      vid().error = { code: 4 }; fire(vid(), 'error'); await settle();
      const er = scr().all().find((e) => e.attrs['data-player-error'] !== undefined);
      ok(er?.attrs['data-player-error'] === 'format' && er.textContent.includes('Can\'t play this video') && er.textContent.includes('This video cannot be played here: the format is not supported by this phone\'s player.')
        && er.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Open with…') && er.hidden === false && vid().hidden === true && er.all().find((e) => e.attrs.role === 'alert'),
        `player: a format the phone cannot play: "Can't play this video", why in plain words (an alert), Open with… (${er?.textContent})`);
      await er.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Open with…').click(); await settle(); await settle();
      ok(opened.at(-1)?.[0] === 'odd.mkv', 'player: its Open with… hands the file to the system\'s viewer');
      await closeIt();
      await ob(V.gone).click(); await settle(); await settle();
      const er2 = scr().all().find((e) => e.attrs['data-player-error'] !== undefined);
      ok(er2?.attrs['data-player-error'] === 'read' && er2.textContent.includes('That file is not here any more.') && er2.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Try again'),
        `player: a file that cannot be read: what happened, Try again, Open with… (${er2?.textContent})`);
      await closeIt();
      // The chat's page → Media: a video's tile (a play mark, its name).
      await fromStart();
      await tap(root.all().find((e) => e.attrs['data-chat'] === bo.did), 'bo\'s chat');
      await tap(root.all().find((e) => e.tagName === 'BUTTON' && e.className === 'who'), 'the chat\'s header');
      await sleep(20); await settle(); await poll();
      const tileV = root.all().find((e) => e.attrs['data-bmedia'] === V.media);
      ok(tileV?.tagName === 'BUTTON' && tileV.attrs['aria-label'] === 'Open beach.mov' && tileV.all().some((e) => e.tagName === 'svg' || e.attrs?.class === 'ic'), 'Media: a video\'s tile, a play mark, Open <name>');
      await tap(tileV, 'the video\'s tile');
      reached('Video player: the chat\'s Media tab', 'the chat, its header, a video in Media', opens('beach.mov') && reads.includes('n=55'));
      await closeIt();
      // Files (Me → Settings → Chats and history → Files): a video received, and one of a deleted chat.
      sandbox.transfers = { asked: 0, active: 0 }; sandbox.seq += 1; await poll();
      await fromStart();
      await tap(tabBtn('me'), 'Me'); await tap(aria('Settings', 'BUTTON'), 'Settings');
      await tap(root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Chats and history')), 'Chats and history');
      await tap(root.all().find((e) => e.attrs['data-files-link'] !== undefined), 'Files');
      const cardOf = (name) => root.all().find((e) => e.className === 'card' && e.textContent.includes(name));
      await tap(cardOf('trip.mp4')?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Open'), 'Open on trip.mp4');
      reached('Video player: Files (a video received)', 'Me, Settings, Chats and history, Files, Open', opens('trip.mp4') && reads.includes(`id=${'f1'.repeat(16)}`));
      await closeIt();
      taps -= 1;
      await tap(cardOf('old.mp4')?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Open'), 'Open on old.mp4');
      reached('Video player: Files (a deleted chat\'s video)', 'Me, Settings, Chats and history, Files, Open', opens('old.mp4') && reads.includes('orphan=o1'));
      await closeIt();
      sandbox.transfers = undefined; sandbox.seq += 1; await poll();
      // A browser tab (no shell): no picture in picture of the app's; the browser's own on the button where it has one.
      delete L0.pip;
      await fromStart();
      await tap(root.all().find((e) => e.attrs['data-chat'] === bo.did), 'bo\'s chat');
      await ob(V.film).click(); await settle(); await settle(); ready(vid()); await settle();
      const none = !ctl('Play in a small window');
      await closeIt();
      sandbox.document.pictureInPictureEnabled = true;
      El.prototype.requestPictureInPicture = async function rpip() { sandbox.pipAsked = this; };
      await ob(V.film).click(); await settle(); await settle(); ready(vid()); await settle();
      await ctl('Play in a small window').click(); await settle();
      ok(none && sandbox.pipAsked === vid(), 'pip, a browser: no button without the browser\'s picture in picture; with it, the button asks the browser\'s own (requestPictureInPicture)');
      await closeIt();
      delete sandbox.document.pictureInPictureEnabled;
      if (process.env.SIGELO_REACH) console.log(REACH.map(([f, n, p, okv]) => `| ${f} | ${n} | ${p} | ${okv ? 'ok' : 'FAIL'} |`).join('\n'));
      ok(REACH.length === 5 && REACH.every(([, n, , okv]) => okv && n <= 5), `reachability: every way a video opens in a chat or Files within 5 taps of Chats (${REACH.map(([f, n]) => `${f} ${n}`).join('; ')})`);
    } finally {
      Object.assign(El.prototype, { play: media0.play, pause: media0.pause, load: media0.load, getBoundingClientRect: media0.rect, requestPictureInPicture: media0.pip });
      for (const k of ['play', 'pause', 'load', 'getBoundingClientRect', 'requestPictureInPicture']) if (El.prototype[k] === undefined) delete El.prototype[k];
      URL.revokeObjectURL = revoke0;
      for (const [k, x] of Object.entries(keep)) { if (x === undefined) delete L0[k]; else L0[k] = x; }
      for (const [k, x] of Object.entries({ 'GET /api/files/data': was.files, 'GET /api/transfers': was.tl, 'GET /api/browse': was.browse, 'GET /api/files/orphans': was.orph })) { if (x) routes[k] = x; else delete routes[k]; }
      MSGS[bo.did] = msgsWas; body.removeAttribute('data-call'); body.removeAttribute('data-pip'); delete sandbox.pipAsked;
      sandbox.transfers = undefined; sandbox.seq += 1;
      await sandbox.ui.go('chats'); await settle(); await poll();
    }
  }

  const MARKET_DATA = [];   // the fake market's answers, learned as data by the fixture-language pass below
  // ---- Market (design/market.md §5, UI-API.md "Market"; slice M1c): Settings → Market (the switch, like Wallet), the tab, the
  // seller setup (one question a screen), the editor (blur validation, the route's 400, draft kept and restored, cover,
  // gallery, a sticker, the formatting bar), the notice before the first Publish, publish, Search (results, zero, busy
  // sellers), an entry (its assets fetched), Request contact, requests received (Accept, Decline, Block) and sent; the
  // entry points (Settings, New, a contact's page) walked by taps from the first screen: the reachability table.
  {
    const ASK = `k/${'a'.repeat(32)}`, ASK2 = `k/${'b'.repeat(32)}`, MYASK = `k/${'c'.repeat(32)}`;
    const SELLER = person('sella', { words: 'cobalt maple river nine' }), BUYER = 'did:sigelo:zBuyer0000000000000000000000000000000000000000';
    G_.contacts.push(SELLER);
    const JPEG = (n) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(n).fill(7), 0xff, 0xd9]);
    const hex64 = (i) => i.toString(16).padStart(64, '0');
    const MKT = { setup: null, cat: null, notice: false, published: false, n: 0, a: 0, assets: {}, reqs: [], sent: [], mode: 'results', refusePrice: false, answers: [] };
    const view = () => ({ catalog: MKT.cat, setup: MKT.setup, vat_std: VAT.vatOf(MKT.setup?.country), ask: MYASK, published: MKT.published, held: MKT.published, rows: MKT.published ? (MKT.cat?.entries ?? []).map((e) => ({ code: e.cat, kind: e.kind, exp: now() + 86400, at: now() })) : [], refused: [], blocked: 0, notice: MKT.notice });
    const cents = (p) => { const m = /^\s*(\d{1,10})(?:[.,](\d{1,2}))?\s*$/.exec(String(p ?? '')); return m ? String(Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'))) : null; };
    const entryIn = (b, id) => { const { price, price_max: pm, ...e } = b; if (price !== undefined) e.gross = cents(price); if (pm !== undefined) e.gross_max = cents(pm); return { id, ...Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null)) }; };
    const SELL = { v: 'sigelo-catalog/0', did: SELLER.did, rev: 3, iat: now(), lang: 'de', ask: ASK, kem: 'x', seller: { name: 'Rösterei Sella', country: 'DE', currency: 'EUR' }, hours: null,
      entries: [{ id: 'cof1', kind: 'offer', cat: 'unspsc:50201706', title: 'Kaffee, geröstet, 1 kg', gross: '1890', vat_rate: 7, unit: 'kg', qty: 40, settle: ['prepay', 'on_delivery'], badge: { was: '2490' },
        text: '**Arabica**, frisch geröstet\n- 1 kg', cover: { type: 'image/jpeg', data: btoa(String.fromCharCode(...JPEG(20))), w: 10, h: 10, sha256: hex64(9), size: 24, name: 'c.jpg' },
        gallery: [{ sha256: hex64(11), size: 2000, type: 'image/jpeg' }], stickers: [{ sha256: hex64(12), size: 900, type: 'image/png' }], media: { sha256: hex64(13), size: 5000, type: 'video/mp4' },
        digital: { sha256: hex64(14), size: 3_355_443, type: 'application/pdf', name: 'roesten.pdf', preview_sha256: hex64(11) } }] };
    MARKET_DATA.push(SELL, MKT);
    const result = () => ({ ask: ASK, did: SELLER.did, words: 'cobalt maple river nine', seller: SELL.seller, lang: 'de', langs: ['de'], rev: 3, since: now() - 60, online: true, match: 'text', entry: SELL.entries[0] });
    Object.assign(routes, {
      'GET /api/market/catalog': () => view(),
      'PUT /api/market/catalog': (b) => { MKT.setup = { ...(MKT.setup ?? {}), ...b, stripe_key: b.stripe_key ? true : MKT.setup?.stripe_key ?? false }; if (MKT.cat) Object.assign(MKT.cat, { hours: MKT.setup.hours ?? null, lang: MKT.setup.lang ?? 'en' }); return view(); },
      'POST /api/market/entries': (b) => {
        if (!MKT.setup) return { __error: { check: 'market_setup', message: 'set up the market first' } };
        if (MKT.refusePrice) { MKT.refusePrice = false; return { __status: 400, __error: { check: 'market_price', message: 'Enter a price like 18.90' } }; }
        if (b.price !== undefined && cents(b.price) === null) return { __status: 400, __error: { check: 'market_price', message: 'Enter a price like 18.90' } };
        const e = entryIn(b, `e${++MKT.n}`);
        MKT.cat ??= { v: 'sigelo-catalog/0', did: ME, rev: 0, iat: now(), lang: MKT.setup.lang ?? 'en', ask: MYASK, kem: 'x', seller: { name: MKT.setup.name, country: MKT.setup.country, currency: MKT.setup.currency }, hours: MKT.setup.hours ?? null, entries: [] };
        MKT.cat.entries.push(e); MKT.cat.rev++;
        routes[`PUT /api/market/entries/${e.id}`] = (p) => { const i = MKT.cat.entries.findIndex((x) => x.id === e.id), x = { ...MKT.cat.entries[i], ...entryIn(p, e.id) }; for (const [k, v] of Object.entries(p)) if (v === null) delete x[k]; MKT.cat.entries[i] = x; return { entry: x, rev: ++MKT.cat.rev }; };
        routes[`DELETE /api/market/entries/${e.id}`] = () => { MKT.cat.entries = MKT.cat.entries.filter((x) => x.id !== e.id); return { removed: e.id, rev: ++MKT.cat.rev }; };
        return { entry: e, rev: MKT.cat.rev };
      },
      'POST /api/market/assets': (b) => { if (b.cover === true) return { cover: { type: 'image/jpeg', data: b.data, w: 10, h: 10, sha256: hex64(100 + ++MKT.a), size: atob(b.data).length, name: b.name ?? 'cover' } }; const sha = hex64(200 + ++MKT.a); MKT.assets[sha] = b.data; return { sha256: sha, size: atob(b.data).length, type: b.type }; },
      'GET /api/market/assets': (b, path) => { const sha = /sha256=([0-9a-f]{64})/.exec(path)?.[1]; return MKT.assets[sha] ? { sha256: sha, size: 1, data: MKT.assets[sha] } : { __status: 404, __error: { check: 'market_asset', message: 'no such asset here' } }; },
      'POST /api/market/fetch': (b) => {
        if (MKT.offline) return { __error: { check: 'market_no_answer', message: 'no answer in time' } };
        if (b.want) { for (const h of b.want) MKT.assets[h] = btoa(String.fromCharCode(...JPEG(8))); return { assets: b.want.map((h) => ({ sha256: h, type: 'image/jpeg', size: 12 })), missing: [] }; }
        return { catalog: SELL, statement: 'st', words: 'cobalt maple river nine' };
      },
      'POST /api/market/publish': () => { if (!MKT.notice) return { __error: { check: 'market_notice', message: 'read the notice first' } }; MKT.published = true; return { published: true, ask: MYASK, rows: view().rows, refused: [] }; },
      'POST /api/market/unpublish': () => { MKT.published = false; return { published: false, removed: 1 }; },
      'GET /api/market/search': (b, path) => MKT.mode === 'zero' ? { codes: ['unspsc:50201706'], asked: 0, results: [], failed: [] }
        : MKT.mode === 'later' ? { codes: ['unspsc:50201706'], asked: 10, results: [], failed: [{ ask: ASK2, check: 'market_later', detail: 'more than 10 sellers' }] }
          : /q=xyzzy/.test(path) ? { __status: 400, __error: { check: 'market_cat', message: 'no category for "xyzzy"' } } : { codes: ['unspsc:50201706'], asked: 1, results: [result()], failed: [] },
      'POST /api/market/request': (b) => { const r = { id: `s${MKT.sent.length + 1}`, listing: b.listing, seller: SELLER.did, name: SELL.seller.name, words: 'cobalt maple river nine', entry: b.entry, title: SELL.entries[0].title, gross: b.gross ?? '1890', currency: 'EUR', ...(b.settle && { settle: b.settle }), at: now(), exp: now() + 7 * 86400, state: 'sent' }; MKT.sent.unshift(r); return r; },
      'GET /api/market/requests': (b, path) => (/sent=1/.test(path) ? { sent: MKT.sent } : { requests: MKT.reqs }),
      'POST /api/market/requests/answer': (b) => { MKT.answers.push(b); const r = MKT.reqs.find((x) => x.id === b.id); if (b.answer === 'accept') { r.state = 'accepted'; return { id: b.id, state: 'accepted', pairing: 'sent', did: r.did }; } MKT.reqs = MKT.reqs.filter((x) => (b.answer === 'block' ? x.did !== r.did : x.id !== b.id)); return b.answer === 'block' ? { id: b.id, state: 'blocked', did: r.did } : { id: b.id, state: 'declined', told: true }; },
      'GET /api/market/notice': () => ({ text: 'You publish this listing yourself, from your own device. Nobody else stores it or checks it. You answer for it under the law where you are and where you sell. What is legal in one country may be a crime in another. Sigelo moderates nothing it does not host.', acked: MKT.notice, at: MKT.notice ? now() : null }),
      'POST /api/market/notice/ack': () => { MKT.notice = true; return { acked: true, at: now() }; },
      'GET /api/market/taxonomy': (b, path) => ({ codes: /q=coffee/.test(path) ? [{ code: 'unspsc:50201706', label: 'Coffee', level: 'commodity' }, { code: 'unspsc:50201700', label: 'Coffee and tea', level: 'class' }] : [], note: 'Codes from UNSPSC; labels ours.' }),
    });
    const said = [], tl = body.all().find((e) => e.className === 'toasts'), tlAppend = tl.append.bind(tl);
    tl.append = (x) => { said.push(x.textContent); return tlAppend(x); };
    const marketCalls = (p, m) => calls.filter(([mm, pp]) => pp.split('?')[0] === p && (!m || mm === m));
    const fileIn = (label) => root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'file' && e.attrs['aria-label'] === label);
    const pick = async (label, files) => { const el = fileIn(label); el.files = files; fire(el, 'change'); await sleep(60); await settle(); };
    const field = (l) => kit(root).field(l);
    const type = (el, v) => { el.value = v; fire(el, 'input'); };
    const blur = (el) => fire(el, 'blur');
    const rowBtn = (start) => root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(start));
    const errText = () => root.all().filter((e) => e.className === 'err' && !e.hidden).map((e) => e.textContent);
    // Taps counted from the first screen (Chats): the reachability table.
    const REACH = [];
    let taps = 0;
    const tap = async (el, what) => { if (!el) throw new Error(`no ${what} to tap (at ${h1()})`); taps++; await el.click(); await settle(); await poll(); };
    const fromStart = async () => { taps = 0; sandbox.ui.home('chats'); await settle(); await poll(); };
    const reached = (feature, path, okv) => { REACH.push([feature, taps, path, okv]); ok(okv, `reachability: ${feature} in ${taps} taps from Chats (${path}) (${h1()})`); };

    // Off: no tab, no market call; Settings → Market says Off.
    await fromStart();
    ok(!tabBtn('market') && marketCalls('/api/market/catalog').length === 0, 'Market off: no Market tab, no market call');
    await tap(tabBtn('me'), 'Me'); await tap(aria('Settings', 'BUTTON'), 'Settings');
    const mRow = root.all().find((e) => e.attrs['data-set-market'] !== undefined);
    ok(mRow?.textContent.includes('Market') && mRow.textContent.includes('Off'), `Settings: a Market row, Off (${mRow?.textContent})`);
    await tap(mRow, 'Settings → Market');
    const msw = aria('Market for Sigelo', 'INPUT');
    ok(h1() === 'Market' && msw && msw.checked === false && has('On: a Market tab to sell and buy from this device.'), 'Settings → Market: the switch (off) and what on and off do');
    taps++; msw.checked = true; fire(msw, 'change'); await settle(); await poll();
    reached('Turn on Market', 'Me, Settings, Market, the switch', SET.market === true && calls.some(([m, p, b]) => m === 'POST' && p === '/api/settings' && b?.market === true) && sandbox.localStorage.getItem('sigelo-ui:market:did:sigelo:zMe') === null && has('My listings') && has('Your shop'));
    await back(); await back();
    ok(root.all().filter((e) => e.attrs['data-tab']).map((e) => e.kids.at(-1).textContent).join() === 'Chats,Agents,Market,Me', `Market on: the Market tab, before Me (${root.all().filter((e) => e.attrs['data-tab']).map((e) => e.kids.at(-1).textContent)})`);

    // The tab: nothing yet; New listing → the setup first (no name yet).
    await fromStart();
    await tap(tabBtn('market'), 'Market tab');
    reached('Market tab', 'Market', h1() === 'Market' && has('Nothing here yet') && btn('Add a listing')?.className === 'btn pri' && btn('New listing')?.className === 'fab' && rowBtn('Requests') && rowBtn('Search'));
    ok(marketCalls('/api/market/catalog', 'GET').length >= 1 && marketCalls('/api/market/requests', 'GET').length >= 1, 'the tab reads the catalog and the requests');
    await tap(btn('New listing'), 'New listing');
    reached('Seller setup (first New listing)', 'Market, New listing', h1() === 'What is your shop called?' && has('1 of 10') && btn('Next')?.disabled !== true && !btn('Back'));
    await btn('Next').click(); await settle();
    ok(h1() === 'What is your shop called?' && errText().includes('Enter a name, like Corner Roastery'), `setup: Next with no name stays, says what to enter (no disabled button) (${errText()})`);
    type(field('Name'), 'Corner Roastery'); ok(!errText().length, 'setup: typing clears the error');
    await btn('Next').click(); await settle();
    ok(h1() === 'Where do you sell from?' && has('2 of 10') && field('Country')?.value === 'DE' && btn('Back'), `setup: 2 of 10, the country preselected (${field('Country')?.value})`);
    await btn('Back').click(); await settle();
    ok(h1() === 'What is your shop called?' && field('Name')?.value === 'Corner Roastery', 'setup: Back keeps what was typed');
    await btn('Next').click(); await settle(); await btn('Next').click(); await settle();
    ok(h1() === 'Your VAT number' && has('3 of 10'), 'setup: 3 of 10, the VAT number');
    type(field('VAT number (optional)'), 'X1'); await btn('Next').click(); await settle();
    ok(h1() === 'Your VAT number' && errText().includes('Enter it with its country first, like DE123456789'), 'setup: a VAT number without its country refused in words');
    type(field('VAT number (optional)'), 'de123456789'); await btn('Next').click(); await settle();
    ok(h1() === 'Which currency do you sell in?' && field('Currency')?.value === 'EUR', 'setup: the currency, the region\'s preselected');
    await btn('Next').click(); await settle();
    const kpHere = routes['GET /api/keeper']?.()?.state === 'here';
    ok(h1() === 'Take Monero?' && (kpHere ? has('Found: your keeper is on this device') && aria('Take Monero', 'INPUT')?.checked === true : has('Not found: no keeper on this device.') && aria('Take Monero', 'INPUT')?.checked === false),
      `setup: Monero, found or not said (the keeper ${kpHere ? 'here: on' : 'not here: off'})`);
    await btn('Next').click(); await settle();
    ok(h1() === 'Take cards through Stripe?', 'setup: the Stripe link');
    await btn('Next').click(); await settle();
    ok(h1() === 'Your Stripe key' && has('Stays on this device.') && field('Stripe key (optional)')?.attrs.type === 'password', 'setup: the Stripe key, "Stays on this device", hidden as typed');
    type(field('Stripe key (optional)'), 'nope'); await btn('Next').click(); await settle();
    ok(errText().includes('Enter a key that starts with rk_ or sk_'), 'setup: a key of another form refused in words');
    type(field('Stripe key (optional)'), ''); await btn('Next').click(); await settle(); await btn('Next').click(); await settle(); await btn('Next').click(); await settle();
    ok(h1() === 'When can buyers find you?' && has('10 of 10') && btn('Finish') && field('From')?.value === '8' && field('To')?.value === '20', 'setup: 10 of 10, the hours (8 to 20 here), Finish');
    await btn('Finish').click(); await settle(); await poll();
    const put0 = marketCalls('/api/market/catalog', 'PUT').at(-1)?.[2];
    ok(put0?.name === 'Corner Roastery' && put0.country === 'DE' && put0.vat_id === 'DE123456789' && put0.currency === 'EUR' && put0.monero === (kpHere ? 'keeper' : null) && put0.stripe_link === null && put0.stripe_key === null && put0.coin === null && put0.bank === null
      && Array.isArray(put0.hours) && put0.hours.length === 1 && put0.lang === 'en' && h1() === 'New listing' && said.includes('Your shop is set up'),
      `setup: Finish → PUT /api/market/catalog with the route's fields, then the editor (${JSON.stringify(put0)})`);

    // The editor: Publish with nothing → every missing field said, the first scrolled to; blur validation; draft; media.
    scroll.into = [];
    reached('Listing editor', 'Market, New listing (after the setup once)', h1() === 'New listing' && aria('I sell', 'INPUT')?.checked === true && field('Title') && field('Category') && field('Price') && field('VAT rate (%)')?.value === '19'
      && field('Unit') && field('Quantity (optional)') && field('Description') && btn('Add photo') && btn('Add pictures') && btn('Add a sticker') && btn('Add a clip') && btn('Add a file') && has('Reachable hours') && field('Language') && rowBtn('Add a translation') && has('Buyers see this price, tax in.'));
    await btn('Publish').click(); await settle();
    ok(btn('Publish').disabled !== true && errText().includes('Enter a title, like Coffee, roasted, 1 kg') && errText().includes('Pick a category: type a word like coffee, then tap one') && errText().includes('Enter a price like 18.90')
      && scroll.into.some(([e]) => e === field('Title')) && !marketCalls('/api/market/entries', 'POST').length, `editor: Publish with nothing: no disabled button, each missing field said, the first (Title) scrolled to, nothing sent (${errText()})`);
    type(field('Title'), 'Coffee, roasted, 1 kg'); type(field('Price'), '18,9x'); blur(field('Price'));
    ok(errText().includes('Enter a price like 18.90') && field('Price').attrs['aria-invalid'] === 'true', 'editor: blur on a price that is no price: "Enter a price like 18.90"');
    type(field('Price'), '18.90');
    ok(!errText().includes('Enter a price like 18.90') && field('Price').attrs['aria-invalid'] === 'false', 'editor: the error goes at the first corrective keystroke');
    type(field('Category'), 'coffee'); await sleep(300); await settle();
    const catRow = root.all().find((e) => e.attrs['data-mk-cat'] === '50201706');
    ok(catRow?.textContent.includes('Coffee') && catRow.textContent.includes('item · 50201706') && root.all().find((e) => e.attrs['data-mk-cat'] === '50201700')?.textContent.includes('class · 50201700') && has('Codes from UNSPSC; labels ours.'),
      'editor: Category by word (GET /api/market/taxonomy?q=coffee): each with its level and code; "Codes from UNSPSC; labels ours" once');
    await catRow.click(); await settle();
    ok(has('Code 50201706') && btn('Change'), 'editor: the category picked, its code shown, Change');
    const ta = field('Description');
    type(ta, 'Arabica'); ta.selectionStart = 0; ta.selectionEnd = 7;
    await aria('Bold', 'BUTTON').click(); await settle();
    ta.selectionStart = ta.selectionEnd = ta.value.length;
    await aria('Emoji', 'BUTTON').click(); await settle(); await aria('Add ☕', 'BUTTON').click(); await settle();
    ok(ta.value.startsWith('**Arabica**') && ta.value.includes('☕') && root.all().find((e) => e.className === 'help mk-count')?.textContent === `${[...ta.value].length} of 2,000`, `editor: the formatting bar (Bold, Emoji) and the counter "n of 2,000" (${ta.value} | ${root.all().find((e) => e.className === 'help mk-count')?.textContent})`);
    await pick('A cover picture', [new File([JPEG(3000)], 'cover.jpg', { type: 'image/jpeg' })]);
    const cov = marketCalls('/api/market/assets', 'POST').at(-1)?.[2];
    ok(cov?.cover === true && cov.name === 'cover.jpg' && aria('Remove the cover', 'BUTTON') && root.all().some((e) => e.tagName === 'IMG' && e.attrs.alt === 'Cover'), 'editor: Add photo → POST /api/market/assets {cover: true} (a small JPEG as it is), the cover shown, Remove');
    await pick('A cover picture', [new File([JPEG(30000)], 'big.jpg', { type: 'image/jpeg' })]);
    ok(has('This picture is too large, and this page can\'t make it smaller: pick a smaller one.'), 'editor: a cover too large where the page cannot shrink it: said, the old cover kept');
    await pick('Pictures', [new File([JPEG(4000)], 'g1.jpg', { type: 'image/jpeg' }), new File([JPEG(4000)], 'g2.jpg', { type: 'image/jpeg' })]);
    ok(marketCalls('/api/market/assets', 'POST').filter(([, , b]) => b.type === 'image/jpeg' && !b.cover).length === 2 && has('2 of 8 pictures') && aria('Remove picture 2', 'BUTTON'), 'editor: Add pictures → each kept (POST /api/market/assets {type, data}), "2 of 8 pictures"');
    // A sticker of the app's set: drawn on a canvas (faked here), kept as a PNG.
    const gcWas = El.prototype.getContext;
    El.prototype.getContext = () => ({ beginPath() {}, arc() {}, fill() {}, fillText() {}, drawImage() {} });
    El.prototype.toBlob = (cb, type) => cb(new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], { type }));
    await btn('Add a sticker').click(); await settle();
    ok(sh1() === 'Add a sticker' && sheet().all().filter((e) => e.attrs['data-sticker'] !== undefined).length === 12 && btn('Upload your own') && has('A picture of at most 32 KB.'), 'editor: Add a sticker → the sheet: 12 badges, Upload your own (≤ 32 KB)');
    await sheet().all().find((e) => e.attrs['data-sticker'] === '🌱').click(); await settle(); await sleep(30);
    El.prototype.getContext = gcWas; delete El.prototype.toBlob;
    ok(!sheet() && marketCalls('/api/market/assets', 'POST').at(-1)?.[2]?.type === 'image/png' && aria('Remove sticker 1', 'BUTTON'), 'editor: a badge tapped → kept as a PNG sticker, shown');
    await pick('A clip', [new File([new Uint8Array(3 * 1024 * 1024)], 'long.mp4', { type: 'video/mp4' })]);
    ok(has('A clip is at most 2 MB: pick a shorter one.'), 'editor: a clip over 2 MB refused in words, nothing sent');
    // The draft: left and opened again, restored; Discard offered.
    await back();
    ok(h1() === 'Market' && JSON.parse(sandbox.localStorage.getItem('sigelo-ui:market-draft:did:sigelo:zMe:new') ?? '{}').title === 'Coffee, roasted, 1 kg', 'editor: the draft kept on this device as it is typed');
    await btn('New listing').click(); await settle(); await poll();
    ok(h1() === 'New listing' && has('Draft restored') && btn('Discard the draft') && field('Title')?.value === 'Coffee, roasted, 1 kg' && field('Price')?.value === '18.90' && has('Code 50201706') && aria('Remove the cover', 'BUTTON') && has('2 of 8 pictures'),
      'editor: opened again, the draft restored (title, price, category, cover, pictures), Discard offered');
    // The notice gate: Not now publishes nothing; I understand acks, then the entry and the publish.
    const pub1 = btn('Publish').click(); await settle();
    ok(sh1() === 'Before you publish' && sheet().all().find((e) => e.className === 'mk-notice')?.textContent === 'You publish this listing yourself, from your own device. Nobody else stores it or checks it. You answer for it under the law where you are and where you sell. What is legal in one country may be a crime in another. Sigelo moderates nothing it does not host.'
      && btn('I understand') && btn('Not now'), 'Publish the first time: the notice, verbatim from GET /api/market/notice; I understand, Not now');
    await btn('Not now').click(); await pub1; await settle(); await poll();
    ok(!sheet() && !marketCalls('/api/market/entries', 'POST').length && !marketCalls('/api/market/publish').length && !marketCalls('/api/market/notice/ack').length && said.includes('Not published: your draft is kept') && h1() === 'New listing',
      'the notice: Not now → nothing sent, nothing published, the draft kept');
    MKT.refusePrice = true;
    const pub2 = btn('Publish').click(); await settle(); await btn('I understand').click(); await pub2; await settle(); await poll();
    ok(MKT.notice && marketCalls('/api/market/entries', 'POST').length === 1 && errText().includes('Enter a price like 18.90') && !marketCalls('/api/market/publish').length && h1() === 'New listing',
      'I understand → POST /api/market/notice/ack; the route\'s 400 market_price is said on the price field ("Enter a price like 18.90"), nothing published');
    await btn('Publish').click(); await settle(); await poll();
    const ent = marketCalls('/api/market/entries', 'POST').at(-1)?.[2];
    ok(ent?.kind === 'offer' && ent.cat === 'unspsc:50201706' && ent.title === 'Coffee, roasted, 1 kg' && ent.price === '18.90' && ent.vat_rate === 19 && ent.unit === 'piece' && ent.cover?.name === 'cover.jpg' && ent.gallery?.length === 2 && ent.stickers?.length === 1
      && JSON.stringify(ent.settle) === '["prepay"]' && ent.text.startsWith('**Arabica**') && ent.gross === undefined && ent.gross_max === undefined && marketCalls('/api/market/publish').length === 1,
      `Publish → POST /api/market/entries {kind, cat, title, price as typed, vat_rate, unit, cover, gallery, stickers, settle, text}, then POST /api/market/publish (${JSON.stringify({ ...ent, cover: '…', text: ent?.text?.slice(0, 12) })})`);
    ok(said.includes('Published · found while you are online') && h1() === 'Market' && sandbox.localStorage.getItem('sigelo-ui:market-draft:did:sigelo:zMe:new') === null, 'published: "Published · found while you are online", back on the tab, the draft gone');
    const myRow = root.all().find((e) => e.attrs['data-mk-entry'] === 'e1');
    ok(myRow?.textContent.includes('Coffee, roasted, 1 kg') && myRow.textContent.includes('I sell') && myRow.textContent.includes('Found while you are online') && root.all().find((e) => e.attrs['data-mk-published'] === 'held') && btn('Unpublish'),
      `My listings: the entry, I sell, its price, "Found while you are online"; Unpublish (${myRow?.textContent})`);
    // Edit: the entry's fields, PUT by its id.
    await myRow.click(); await settle(); await poll();
    ok(h1() === 'Edit listing' && field('Title')?.value === 'Coffee, roasted, 1 kg' && field('Price')?.value === '18.90' && btn('Delete this listing'), 'a listing tapped → Edit listing, its fields');
    type(field('Was (optional)'), '10'); blur(field('Was (optional)'));
    ok(errText().includes('Enter the earlier price, above today\'s, like 24.90'), 'editor: Was below the price refused on blur');
    type(field('Was (optional)'), '24.90');
    await btn('Publish').click(); await settle(); await poll();
    const pu = marketCalls('/api/market/entries/e1', 'PUT').at(-1)?.[2];
    ok(pu?.badge?.was === '2490' && pu.gross_max === null && pu.price === '18.90' && MKT.cat.entries[0].badge?.was === '2490', `Edit → PUT /api/market/entries/e1 (badge {was} in cents; removed fields null) (${JSON.stringify(pu?.badge)})`);
    await btn('Unpublish').click(); await settle(); await poll();
    ok(!MKT.published && root.all().find((e) => e.attrs['data-mk-published'] === 'no') && btn('Publish') && root.all().find((e) => e.attrs['data-mk-entry'] === 'e1')?.textContent.includes('Not published'), 'Unpublish → POST /api/market/unpublish: "Not published", Publish');
    await btn('Publish').click(); await settle(); await poll();
    ok(MKT.published && marketCalls('/api/market/publish').length === 3 && !sheet(), 'Publish again: no notice the second time (acked)');

    // Search: results, a card's words; zero; busy sellers; a word with no category.
    await fromStart();
    await tap(tabBtn('market'), 'Market'); await tap(rowBtn('Search'), 'Search');
    reached('Search', 'Market, Search', h1() === 'Search the market' && field('What are you looking for?')?.attrs.placeholder === 'coffee, nails, translation' && aria('I need', 'INPUT')?.checked && aria('I sell', 'INPUT'));
    type(field('What are you looking for?'), 'coffee'); await btn('Search').click(); await settle(); await poll();
    const card = root.all().find((e) => e.attrs['data-mk-result'] === 'cof1');
    ok(card && card.textContent.includes('Kaffee, geröstet, 1 kg') && card.textContent.includes('€18.90 a kg') && card.textContent.includes('−24 %') && card.textContent.includes('Rösterei Sella') && card.textContent.includes('cobalt · maple · river · nine')
      && card.textContent.includes('Trust: new') && card.textContent.includes('online now') && card.textContent.includes('in German') && card.all().some((e) => e.tagName === 'IMG') && card.all().some((e) => /mk-wait/.test(e.className ?? '') && e.attrs['data-asset'] === hex64(12))
      && marketCalls('/api/market/search').at(-1)[1] === '/api/market/search?q=coffee&kind=offer', `Search → GET /api/market/search?q=&kind=offer: a card (cover, title, gross and unit, −24 %, a sticker's frame, seller and four words, Trust: new, online now, in German) (${card?.textContent})`);
    MKT.mode = 'zero'; await btn('Search').click(); await settle(); await poll();
    ok(has('Nobody online sells this now.') && btn('Search again') && btn('Clear filters'), 'Search, no seller: "Nobody online sells this now.", Search again, Clear filters');
    await btn('Clear filters').click(); await settle();
    ok(field('What are you looking for?').value === '' && !has('Nobody online sells this now.'), 'Clear filters: the field emptied, the zero state gone');
    MKT.mode = 'later'; type(field('What are you looking for?'), 'coffee'); await btn('Search').click(); await settle(); await poll();
    ok(has('Some sellers are busy, try again in a few minutes'), '`failed` market_later: "Some sellers are busy, try again in a few minutes"');
    MKT.mode = 'results'; type(field('What are you looking for?'), 'xyzzy'); await btn('Search').click(); await settle(); await poll();
    ok(errText().includes('No category for this word. Try another, like coffee or nails.'), 'a word naming no category (400 market_cat): said on the field');
    type(field('What are you looking for?'), 'coffee'); await btn('Search').click(); await settle(); await poll();
    // The entry: assets fetched (POST /api/market/fetch want), the description in the markdown subset, Request contact.
    await tap(root.all().find((e) => e.attrs['data-mk-result'] === 'cof1'), 'a result'); await sleep(30); await settle(); await poll();
    const want = marketCalls('/api/market/fetch').find(([, , b]) => b.want)?.[2];
    reached('Entry view', 'Market, Search, a result', h1() === 'Kaffee, geröstet, 1 kg' && JSON.stringify(want?.want) === JSON.stringify([hex64(11), hex64(13), hex64(12)]) && want.listing === ASK
      && root.all().some((e) => e.tagName === 'B' && e.textContent === 'Arabica' || e.tagName === 'STRONG' && e.textContent === 'Arabica') && has('Includes 7 % VAT') && has('Available: 40') && has('Paid before delivery') && has('Paid on delivery')
      && root.all().some((e) => e.tagName === 'VIDEO') && btn('Request contact') && has('Digital file · 3.2 MB · delivered in the chat after payment') && !JSON.stringify(want?.want).includes(hex64(14)));
    // Its clip (a video): its first frame on a button; a tap plays it full screen in the app's player; Back, the entry again.
    const vt = root.all().find((e) => e.attrs['data-vtile'] !== undefined);
    ok(vt?.tagName === 'BUTTON' && vt.attrs['aria-label'] === 'Play the preview clip' && vt.all().some((e) => e.tagName === 'VIDEO' && e.attrs['aria-hidden'] === 'true' && e.attrs.tabindex === '-1')
      && !root.all().some((e) => e.tagName === 'VIDEO' && e.attrs.controls !== undefined), 'Entry view: the clip a button (Play the preview clip) over its first frame (a silent, unfocusable <video>), no inline player');
    await tap(vt, 'the clip'); await sleep(20); await settle();
    const mv = root.all().find((e) => e.attrs['data-player'] !== undefined)?.all().find((e) => e.tagName === 'VIDEO');
    reached('Video player: a listing\'s clip', 'Market, Search, a result, the clip', sandbox.ui.stack().at(-1)?.view === 'player' && h1() === 'Preview clip' && /^blob:/.test(mv?.src ?? ''));
    await back(); await sleep(30); await settle(); await poll();
    ok(h1() === 'Kaffee, geröstet, 1 kg' && btn('Request contact'), 'the player\'s Back: the entry again');
    taps -= 1;   // the walk to Request contact goes on from the entry view, not through the clip
    await tap(btn('Request contact'), 'Request contact');
    ok(sh1() === 'Request contact' && !field('Your offer, tax in') && aria('Paid on delivery', 'INPUT'), 'Request contact: the sheet (a fixed price: no price field; how to pay: two choices)');
    const pod = aria('Paid on delivery', 'INPUT'); pod.checked = true; fire(pod, 'change');
    await tap(btn('Send'), 'Send');
    const rq = marketCalls('/api/market/request').at(-1)?.[2];
    reached('Request contact', 'Market, Search, a result, Request contact, Send', JSON.stringify(rq) === JSON.stringify({ listing: ASK, entry: 'cof1', settle: 'on_delivery' }) && said.includes('Request sent · 7 days') && has('Request sent · 7 days') && btn('See your requests'));
    // Their listings: the seller's page and the contact's page (a catalog fetched for that DID).
    await tap(root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes('Rösterei Sella')), 'the seller');
    ok(h1() === 'Rösterei Sella' && root.all().some((e) => e.tagName === 'BUTTON' && e.textContent.includes('Kaffee, geröstet, 1 kg')), 'the seller tapped → their listings (POST /api/market/fetch {listing})');

    // Requests: received (the count on the tab), Decline, Block (confirmed), Accept → Pairing… → the chat; sent with their state.
    MKT.reqs = [{ id: 'r1', did: BUYER, words: 'amber otter violin harbor', entry: 'e1', title: 'Coffee, roasted, 1 kg', kind: 'offer', gross: '1890', currency: 'EUR', at: now() - 5, exp: now() + 7 * 86400, state: 'pending' },
      { id: 'r2', did: 'did:sigelo:zBlock000000000000000000000000000000000000000', words: 'iron bell quiet moss', entry: 'e1', title: 'Coffee, roasted, 1 kg', kind: 'offer', gross: '1700', currency: 'EUR', at: now() - 900, exp: now() + 6 * 86400, state: 'pending' },
      { id: 'r3', did: 'did:sigelo:zNewbuyer0000000000000000000000000000000000000', words: 'solar pine echo ruby', entry: 'e1', title: 'Coffee, roasted, 1 kg', kind: 'offer', gross: '1890', currency: 'EUR', at: now() - 1200, exp: now() + 6 * 86400, state: 'pending' }];
    await fromStart();
    await tap(tabBtn('market'), 'Market');
    ok(tabBtn('market')?.all().find((e) => e.className === 'count tabcount')?.textContent === '3' && tabBtn('market').attrs['aria-label'] === 'Market, 3 requests' && root.all().find((e) => e.attrs['data-mk-count'] !== undefined)?.textContent === '3',
      'requests received: the count on the Market tab ("Market, 3 requests") and on the Requests row');
    await tap(rowBtn('Requests'), 'Requests');
    const r1 = root.all().find((e) => e.attrs['data-mk-req'] === 'r1');
    reached('Requests (received and sent)', 'Market, Requests', h1() === 'Requests' && r1?.textContent.includes('amber otter violin harbor wants your Coffee, roasted, 1 kg at €18.90') && has('Waiting for your answer') && has('Sent')
      && root.all().find((e) => e.attrs['data-mk-sent-row'] === 'sent')?.textContent.includes('Waiting for their answer'));
    await tap(r1, 'a request');
    reached('Request received sheet', 'Market, Requests, a request', sh1() === 'amber otter violin harbor wants your Coffee, roasted, 1 kg at €18.90' && btn('Accept')?.className === 'btn pri' && btn('Decline') && btn('Block')?.className === 'btn danger' && has('Declined now, they are told.'));
    await btn('Decline').click(); await settle(); await poll();
    ok(MKT.answers.at(-1)?.answer === 'decline' && MKT.answers.at(-1).id === 'r1' && said.includes('Declined: they were told') && !sheet() && !root.all().find((e) => e.attrs['data-mk-req'] === 'r1'), 'Decline → POST /api/market/requests/answer {id, answer: decline}: "Declined: they were told", gone from the list');
    await root.all().find((e) => e.attrs['data-mk-req'] === 'r2').click(); await settle();
    const blk = btn('Block').click(); await settle();
    ok(sh1() === 'Block iron bell quiet moss?' && has('Their requests never reach you again.'), 'Block: confirmed first, "Block … ? Their requests never reach you again."');
    await sheet().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Block').click(); await blk; await settle(); await poll();
    ok(MKT.answers.at(-1)?.answer === 'block' && said.includes('Blocked: their requests never reach you again'), 'Block → POST answer block');
    await root.all().find((e) => e.attrs['data-mk-req'] === 'r3').click(); await settle();
    await btn('Accept').click(); await settle(); await poll();
    ok(MKT.answers.at(-1)?.answer === 'accept' && h1() === 'Pairing…' && has('Pairing with solar pine echo ruby…'), 'Accept → POST answer accept, then "Pairing…" until the contact is here');
    G_.contacts.push(person('Newbuyer', { did: 'did:sigelo:zNewbuyer0000000000000000000000000000000000000' })); await poll(); await settle(); await poll();
    ok(root.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'] === 'chat', 'Pairing… → the new chat once the contact exists');

    // Entry points: New → Sell or buy; Settings → Market → Requests; a contact's page → Their listings.
    await fromStart();
    await tap(btn('New'), 'New');
    await tap(root.all().find((e) => e.attrs['data-new-market'] !== undefined), 'Sell or buy');
    reached('New menu → Sell or buy', 'New, Sell or buy', h1() === 'Market' && !sheet());
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(aria('Settings', 'BUTTON'), 'Settings'); await tap(root.all().find((e) => e.attrs['data-set-market'] !== undefined), 'Market');
    await tap(rowBtn('Requests'), 'Requests');
    reached('Settings → Market → Requests', 'Me, Settings, Market, Requests', h1() === 'Requests');
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(aria('Settings', 'BUTTON'), 'Settings'); await tap(root.all().find((e) => e.attrs['data-set-market'] !== undefined), 'Market');
    await tap(rowBtn('Your shop'), 'Your shop');
    reached('Seller details (edit)', 'Me, Settings, Market, Your shop', h1() === 'What is your shop called?' && field('Name')?.value === 'Corner Roastery');
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(rowBtn('People and teams'), 'People and teams');
    await tap(root.all().find((e) => e.attrs['data-person'] === SELLER.did), 'sella');
    await tap(root.all().find((e) => e.attrs['data-their-listings'] !== undefined), 'Their listings');
    reached('Their listings (a contact\'s page)', 'Me, People and teams, the person, Their listings', h1() === 'Rösterei Sella' && has('Kaffee, geröstet, 1 kg'));
    // The table, printed with the run (the report carries it).
    if (process.env.SIGELO_REACH) console.log(REACH.map(([f, n, p, v]) => `| ${f} | ${n} | ${p} | ${v ? 'ok' : 'FAIL'} |`).join('\n'));
    ok(REACH.length === 14 && REACH.every(([, n, , v]) => v && n <= 5), `reachability: every Market feature within 5 taps of the first screen (${REACH.map(([f, n]) => `${f} ${n}`).join('; ')})`);
    await fromStart();
    G_.contacts.splice(G_.contacts.indexOf(SELLER), 1);
    G_.contacts.splice(G_.contacts.findIndex((c) => c.name === 'Newbuyer'), 1);
    SET.market = false; await poll();
  }

  // ---- Profile (design/profile.md §5, UI-API.md "Profile"; slice P1): My profile (the form: picture, cover, name, about, links,
  // who sees each part with its cost said, blur validation, the draft kept, the notice, Publish), the story composer (the
  // counter, photos, a failure said with the text kept, Post), a profile (loading in its shape, a contact's with Story, Haves
  // and Wants, a Haves card to the entry, offline with the copy's date, a stranger who shares nothing, one gone, Keep), Kept
  // (the new dot, Forget, empty), Settings → Notifications → Stories (off), the ring in Chats; walked by taps from the first
  // screen: the reachability table.
  {
    const KAY = person('kay', { words: 'lemon tiger orbit seven', story_new: true, last: { dir: 'in', text: 'see my story', at: now() - 100 } });
    const OLGA = person('olga', { words: 'north apple cedar five' });
    G_.contacts.push(KAY, OLGA);
    const MIRA = 'did:sigelo:zMira0000000000000000000000000000000000000000', GONE = 'did:sigelo:zGone0000000000000000000000000000000000000000';
    const SELLA = person('sella').did;
    const JPEG = (n) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(n).fill(7), 0xff, 0xd9]);
    const jb64 = (n) => btoa(String.fromCharCode(...JPEG(n)));
    const hex64 = (i) => i.toString(16).padStart(64, '0');
    const pic = (i) => ({ type: 'image/jpeg', data: jb64(20), w: 10, h: 10, sha256: hex64(i), size: 24, name: 'p.jpg' });
    const PRF = { me: { v: 'sigelo-profile/0', did: ME, rev: 0, iat: 0, name: '', about: '', avatar: null, cover: null, links: [], visibility: { profile: 'contacts', story: 'contacts', haves: 'contacts', wants: 'contacts' }, story: { count: 0, latest: null } },
      stories: [], published: false, kept: [], failPost: 0, n: 0, a: 0 };
    const live = () => PRF.published && Object.values(PRF.me.visibility).some((v) => v !== 'private');
    const mine = () => ({ profile: PRF.me, stories: PRF.stories, published: PRF.published, live: live(), held: PRF.published, row: null, error: null, story_rev: PRF.stories.length, readers: 0, notice: true });
    const KAYP = { v: 'sigelo-profile/0', did: KAY.did, rev: 4, iat: now() - 3600, name: 'Kay Roastwell', about: 'Roaster in Leipzig. **Arabica** only.', avatar: pic(31), cover: { sha256: hex64(32), size: 3000, type: 'image/jpeg' },
      links: [{ label: 'Shop', url: 'https://shop.example/kay' }], story: { count: 2, latest: now() - 600 } };
    const post = (id, text, at, extra = {}) => ({ entry: { v: 'sigelo-story/0', did: KAY.did, id, rev: 1, iat: at, text, photos: [], clip: null, vis: 'contacts', ...extra } });
    const KAYS = [post('s2', 'New beans in: **Ethiopia** Guji.', now() - 600, { photos: [{ preview: pic(33), sha256: hex64(33), size: 24 }], clip: { sha256: hex64(34), size: 3000, secs: 12 } }), post('s1', 'Roasting day.', now() - 2 * 86400)];
    const BEANS = { id: 'kh1', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee beans, Guji, 250 g', gross: '990', vat_rate: 7, unit: 'piece', settle: ['prepay'] };
    const KASK = `k/${'d'.repeat(32)}`, KSELL = { name: 'Kay Roastwell', country: 'DE', currency: 'EUR' };
    const VIEWS = {
      [KAY.did]: { words: KAY.words, profile: { profile: KAYP, created: '2026-10-01T00:00:00Z' }, story: { entries: KAYS, total: 2 },
        haves: { body: { v: 'sigelo-profile-part/0', did: KAY.did, part: 'haves', iat: now(), ask: KASK, lang: 'en', seller: KSELL, entries: [BEANS] } }, wants: { body: null } },
      [OLGA.did]: { words: OLGA.words, off: true, profile: { profile: { ...KAYP, did: OLGA.did, name: 'Olga Nightingale', about: 'Bakes on Sundays.', avatar: null, cover: null, links: [], story: { count: 0, latest: null } }, created: null }, story: { entries: [], total: 0 }, haves: { body: null }, wants: { body: null } },
      [MIRA]: { words: 'quiet river amber nine', profile: { profile: { ...KAYP, did: MIRA, name: 'Mira', about: 'Illustrator.', avatar: null, cover: null, links: [], story: { count: 0, latest: null } }, created: '2026-11-01T00:00:00Z' }, story: { entries: [], total: 0 }, haves: { body: null }, wants: { body: null } },
      [SELLA]: { words: 'cobalt maple river nine', profile: { profile: null }, story: { entries: [], total: 0 }, haves: { body: null }, wants: { body: null } },
      [GONE]: { words: 'stone violet comet two', gone: true },
    };
    const PROFILE_DATA = [PRF, KAYP, KAYS, BEANS, KSELL, Object.values(VIEWS)];
    MARKET_DATA.push(PROFILE_DATA);
    Object.assign(routes, {
      'GET /api/profile': () => mine(),
      'PUT /api/profile': (b) => {
        if (b.name !== undefined && [...b.name].length > 40) return { __status: 400, __error: { check: 'profile_name', message: 'Keep the name under 40 characters' } };
        PRF.me = { ...PRF.me, ...b, visibility: { ...PRF.me.visibility, ...(b.visibility ?? {}) }, rev: PRF.me.rev + 1, iat: now() };
        PRF.published = true; return { ...mine(), marked: 0, error: null };
      },
      'POST /api/profile/assets': (b) => {
        const sha = hex64(400 + ++PRF.a), size = atob(b.data).length;
        if (b.kind === 'avatar') return { avatar: { type: 'image/jpeg', data: b.data, w: 10, h: 10, sha256: sha, size, name: 'avatar' } };
        if (b.kind === 'cover') return { cover: { sha256: sha, size, type: b.type } };
        if (b.kind === 'photo') return { photo: { preview: { type: 'image/jpeg', data: b.preview, w: 10, h: 10, sha256: sha, size, name: 'photo' }, sha256: sha, size } };
        return { clip: { sha256: sha, size, secs: b.secs } };
      },
      'GET /api/profile/assets': (b, path) => ({ sha256: /sha256=(\w+)/.exec(path)?.[1], size: 24, data: jb64(20) }),
      'POST /api/profile/story': (b) => {
        if (PRF.failPost > 0) { PRF.failPost--; return { __status: 503, __error: { check: 'connect', message: 'the relay did not answer' } }; }
        const e = { v: 'sigelo-story/0', did: ME, id: b.id ?? `p${++PRF.n}aa`, rev: 1, iat: now(), text: b.text, photos: b.photos ?? [], clip: b.clip ?? null, vis: b.vis };
        PRF.stories = [{ entry: e, at: now() }, ...PRF.stories.filter((x) => x.entry.id !== e.id)];
        return { entry: e, story_rev: PRF.stories.length, new: !b.id, marked: 1 };
      },
      'DELETE /api/profile/story': (b, path) => { const id = /id=(\w+)/.exec(path)?.[1]; PRF.stories = PRF.stories.filter((x) => x.entry.id !== id); return { removed: id }; },
      'GET /api/profile/view': (b, path) => {
        const q = new URLSearchParams(path.split('?')[1]), did = q.get('did'), part = q.get('part') ?? 'profile', c = [...G_.mine, ...G_.contacts].find((x) => x.did === did);
        const kept = PRF.kept.some((k) => k.did === did), base = { did, part, contact: Boolean(c), kept, mine: did === ME };
        if (did === ME) {
          const { visibility: _v, ...p } = PRF.me;
          return { ...base, words: 'amber otter violin harbor', online: true, offline: false, at: now(), copy: false, ...(part === 'profile' ? { profile: PRF.me.rev ? p : null, created: '2026-10-01T00:00:00Z' } : part === 'story' ? { entries: PRF.stories.map((x) => ({ entry: x.entry })), total: PRF.stories.length } : { body: null }) };
        }
        const v = VIEWS[did];
        if (!v || v.gone) return { ...base, words: v?.words ?? '', online: false, offline: true, at: null, copy: false, why: 'profile_offline', ...(part === 'profile' ? { profile: null } : part === 'story' ? { entries: [], total: 0 } : { body: null }) };
        if (part === 'profile' && c) c.story_new = false;   // opened: the ring goes (profile.mjs opened)
        return { ...base, words: v.words, online: !v.off, offline: Boolean(v.off), at: v.off ? now() - 4 * 86400 : now(), copy: Boolean(v.off), ...v[part] };
      },
      'POST /api/profile/fetch': (b) => ({ assets: b.want.map((h) => ({ sha256: h, type: h === hex64(34) ? 'video/mp4' : 'image/jpeg', size: 24 })), missing: [] }),
      'GET /api/profile/kept': () => ({ kept: PRF.kept }),
      'POST /api/profile/keep': (b) => { PRF.kept.unshift({ did: b.did, words: VIEWS[b.did]?.words ?? '', name: VIEWS[b.did]?.profile?.profile?.name ?? null, avatar: null, at: now() - 60, since: now(), new: true }); return { kept: b.did }; },
      'POST /api/profile/forget': (b) => { PRF.kept = PRF.kept.filter((k) => k.did !== b.did); return { forgot: b.did }; },
    });
    const said = [], tl = body.all().find((e) => e.className === 'toasts'), tlAppend = tl.append.bind(tl);
    tl.append = (x) => { said.push(x.textContent); return tlAppend(x); };
    const pcalls = (p, m) => calls.filter(([mm, pp]) => pp.split('?')[0] === p && (!m || mm === m));
    const fileIn = (label) => root.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'file' && e.attrs['aria-label'] === label);
    const pick = async (label, files) => { const el = fileIn(label); el.files = files; fire(el, 'change'); await sleep(60); await settle(); };
    const field = (l) => kit(root).field(l);
    const type = (el, v) => { el.value = v; fire(el, 'input'); };
    const choose = (el, v) => { el.value = v; fire(el, 'change'); };
    const rowBtn = (start) => root.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith(start));
    const errText = () => root.all().filter((e) => e.className === 'err' && !e.hidden).map((e) => e.textContent);
    const selects = () => root.all().filter((e) => e.tagName === 'SELECT' && e.attrs['aria-label'] === 'Who sees this');
    const REACH = [];
    let taps = 0;
    const tap = async (el, what) => { if (!el) throw new Error(`no ${what} to tap (at ${h1()})`); taps++; await el.click(); await settle(); await poll(); };
    const fromStart = async () => { taps = 0; sandbox.ui.home('chats'); await settle(); await poll(); };
    const reached = (feature, path, okv) => { REACH.push([feature, taps, path, okv]); ok(okv, `reachability: ${feature} in ${taps} taps from Chats (${path}) (${h1()})`); };

    // My profile: Me → My profile; first use said; every input labelled; who sees each part, its cost under it.
    await fromStart();
    await tap(tabBtn('me'), 'Me');
    await tap(root.all().find((e) => e.attrs['data-my-profile'] !== undefined), 'My profile');
    reached('My profile', 'Me, My profile', h1() === 'My profile' && has('Your profile is empty. Add a name and a photo; contacts see them in their chat list.') && field('Display name') && field('About') && btn('Publish')?.className === 'btn pri'
      && has('Shown in chats and on your profile') && selects().length === 4 && selects().every((s) => s.value === 'contacts') && has('Your paired contacts, while this phone is online.'));
    ok(root.all().find((e) => e.className === 'help mk-count')?.textContent === '0 of 500' && aria('Bold', 'BUTTON'), 'My profile: About with the formatting bar and "0 of 500"');
    // Validation on blur, cleared at the first keystroke; Publish with a bad link scrolls to it, sends nothing.
    const nm = field('Display name');
    type(nm, 'x'.repeat(41)); ok(!errText().length, 'the name: no error while typing');
    fire(nm, 'blur'); ok(errText().includes('Keep the name under 40 characters') && nm.attrs['aria-invalid'] === 'true', 'the name, left too long: "Keep the name under 40 characters"');
    type(nm, 'Corner'); ok(!errText().includes('Keep the name under 40 characters'), 'the error goes at the first keystroke');
    await btn('Add link').click(); await settle();
    type(field('Label'), 'Shop'); type(field('Link'), 'http://shop.example');
    scroll.into = [];
    await btn('Publish').click(); await settle();
    ok(errText().includes('Enter a link like https://example.com') && scroll.into.some(([e]) => e === field('Link')) && !pcalls('/api/profile', 'PUT').length, `Publish with a bad link: said on it, scrolled to, nothing sent, no disabled button (${errText()})`);
    type(field('Link'), 'https://shop.example/corner');
    type(field('About'), 'Roaster. **Arabica**.');
    ok(root.all().find((e) => e.className === 'help mk-count')?.textContent === `${[...'Roaster. **Arabica**.'].length} of 500`, 'the counter follows');
    choose(selects()[0], 'public');
    ok(has('Everyone also learns when this phone is online.') && selects()[0].all().filter((o) => o.tagName === 'OPTION').map((o) => o.textContent).join('|') === 'Everyone with my code or link|My contacts|Only me', 'Who sees this: Everyone with my code or link, My contacts, Only me; Everyone says the online-hours cost');
    await pick('A profile picture', [new File([JPEG(2000)], 'me.jpg', { type: 'image/jpeg' })]);
    ok(pcalls('/api/profile/assets', 'POST').at(-1)?.[2]?.kind === 'avatar' && btn('Change photo'), 'Add photo → POST /api/profile/assets {kind: avatar}');
    await pick('A cover picture', [new File([JPEG(3000)], 'cover.jpg', { type: 'image/jpeg' })]);
    ok(pcalls('/api/profile/assets', 'POST').at(-1)?.[2]?.kind === 'cover' && btn('Change cover'), 'Add cover → POST /api/profile/assets {kind: cover}');
    ok(JSON.parse(sandbox.localStorage.getItem('sigelo-ui:profile-draft:did:sigelo:zMe') ?? '{}').name === 'Corner', 'the draft kept on this device as it is typed');
    await back();
    await tap(root.all().find((e) => e.attrs['data-my-profile'] !== undefined), 'My profile');
    ok(has('Draft restored') && field('Display name')?.value === 'Corner' && selects()[0].value === 'public', 'back again: "Draft restored", the fields as left');
    const picsWas = calls.filter(([m, p]) => m === 'POST' && p === '/api/picture').length;
    await btn('Publish').click(); await settle(); await poll();
    const put0 = pcalls('/api/profile', 'PUT').at(-1)?.[2];
    ok(put0?.name === 'Corner' && put0.about === 'Roaster. **Arabica**.' && put0.links[0].url === 'https://shop.example/corner' && put0.visibility.profile === 'public' && put0.avatar?.type === 'image/jpeg' && put0.cover?.type === 'image/jpeg'
      && calls.filter(([m, p]) => m === 'POST' && p === '/api/picture').length === picsWas + 1, `Publish → PUT /api/profile {name, about, links, visibility, avatar, cover}; the picture is the chat picture too (${JSON.stringify(put0)?.slice(0, 200)})`);
    ok(said.includes('Published · shown while this phone is online') && h1() === 'Me' && sandbox.localStorage.getItem('sigelo-ui:profile-draft:did:sigelo:zMe') === null, 'published: "Published · shown while this phone is online", back on Me, the draft gone');

    // The story composer: Me → My profile → Write a post; the counter, a photo, a failure said with the text kept, Post.
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(root.all().find((e) => e.attrs['data-my-profile'] !== undefined), 'My profile');
    await tap(rowBtn('Write a post'), 'Write a post');
    reached('Story composer', 'Me, My profile, Write a post', sh1() === 'New post' && field('Text') && sheet().all().find((e) => e.className === 'help mk-count')?.textContent === '0 of 2,000' && btn('Add photo') && btn('Add clip') && btn('Post')?.className === 'btn pri'
      && has('0 of 4 photos') && sheet().all().some((e) => e.tagName === 'SELECT' && e.attrs['aria-label'] === 'Who sees this'));
    await btn('Post').click(); await settle();
    ok(errText().includes('Write something, or add a photo or a clip') && !pcalls('/api/profile/story', 'POST').length, 'Post with nothing: said, nothing sent');
    type(field('Text'), 'First roast of the week.');
    await pick('Photos', [new File([JPEG(4000)], 'r.jpg', { type: 'image/jpeg' })]);
    const ph = pcalls('/api/profile/assets', 'POST').at(-1)?.[2];
    ok(ph?.kind === 'photo' && ph.preview && ph.data && has('1 of 4 photos') && aria('Remove photo 1', 'BUTTON'), 'Add photo → POST /api/profile/assets {kind: photo, data, preview}: "1 of 4 photos"');
    PRF.failPost = 1;
    await btn('Post').click(); await settle(); await poll();
    ok(has('Not posted. Check the connection and try again.') && field('Text')?.value === 'First roast of the week.' && sheet(), 'a failure: "Not posted. Check the connection and try again.", the text kept');
    await btn('Post').click(); await settle(); await poll();
    const sp = pcalls('/api/profile/story', 'POST').at(-1)?.[2];
    ok(sp?.text === 'First roast of the week.' && sp.photos.length === 1 && sp.clip === null && sp.vis === 'contacts' && said.includes('Posted') && !sheet(), `Post → POST /api/profile/story {text, photos, clip, vis}: "Posted" (${JSON.stringify(sp)?.slice(0, 160)})`);
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(root.all().find((e) => e.attrs['data-my-profile'] !== undefined), 'My profile');
    await tap(rowBtn('Your posts'), 'Your posts');
    reached('Own profile and posts', 'Me, My profile, Your posts', h1() === 'Corner' && has('First roast of the week.') && btn('Edit profile')?.className === 'btn pri' && btn('Write a post') && btn('Edit'));

    // A contact's profile: the ring in Chats (its own button, "New story"), loading in its shape, Story, Haves (a card to the entry), Wants.
    await fromStart();
    const ringRow = root.all().find((e) => e.attrs['data-story-ring'] === KAY.did);
    ok(ringRow && ringRow.all().find((e) => e.attrs['data-chat'] === KAY.did)?.textContent.includes('New story') && ringRow.all().find((e) => e.className === 'pf-ring')?.attrs['aria-label'] === 'New story from kay: open the profile', 'Chats: a ring on kay\'s picture (its own button) and "New story"');
    const callWas = sandbox.sigeloLocal.call;
    sandbox.sigeloLocal.call = async (m, p, b) => { if (p.startsWith('/api/profile/view')) await sleep(150); return callWas(m, p, b); };
    taps++; void ringRow.all().find((e) => e.className === 'pf-ring').click(); await settle();
    ok(has('Asking kay\'s phone…') && root.all().some((e) => e.attrs['aria-busy'] === 'true' && /pf-head/.test(e.className ?? '')), 'loading: grey frames in the profile\'s shape, "Asking kay\'s phone…"');
    await sleep(400); await settle(); await poll();
    sandbox.sigeloLocal.call = callWas;
    reached('Profile viewer (the ring in Chats)', 'the ring', h1() === 'Kay Roastwell' && has('Roaster in Leipzig.') && root.all().some((e) => e.attrs['data-pf-badge'] === 'age') && root.all().some((e) => e.attrs['data-pf-url'] === 'https://shop.example/kay' && e.attrs.target === '_blank')
      && root.all().filter((e) => e.attrs['data-pf-tab']).map((e) => e.attrs['data-pf-tab']).join() === 'story,haves,wants' && has('New beans in:') && has('Roasting day.') && btn('Message')?.className === 'btn pri' && btn('Play clip'));
    await root.all().find((e) => e.attrs['data-pf-badge'] === 'age').click(); await settle();
    ok(/^On sigelo since/.test(sh1() ?? '') && has('Checked here from its signed chain, offline.'), 'the age badge: tap → the facts, checked offline, never asserted');
    await aria('Close', 'BUTTON').click(); await settle();
    await tap(btn('Play clip'), 'Play clip'); await sleep(30); await settle();
    // The clip full screen in the app's player (a video; a sound would play in place), from the URL the profile keeps.
    const pfv = root.all().find((e) => e.attrs['data-player'] !== undefined)?.all().find((e) => e.tagName === 'VIDEO');
    ok(pcalls('/api/profile/fetch').some(([, , b]) => b.want?.[0] === hex64(34)), 'Play clip → POST /api/profile/fetch {did, want: [the clip]}');
    reached('Video player: a profile post\'s clip', 'the ring, Play clip', sandbox.ui.stack().at(-1)?.view === 'player' && h1() === 'Clip' && /^blob:/.test(pfv?.src ?? '') && aria('Back', 'BUTTON'));
    await back(); await sleep(20); await settle(); await poll();
    ok(h1() === 'Kay Roastwell' && btn('Play clip'), 'the player\'s Back: the profile again');
    await tap(root.all().find((e) => e.attrs['data-pf-tab'] === 'haves'), 'Haves');
    const card = root.all().find((e) => e.attrs['data-mk-result'] === 'kh1');
    ok(card && card.textContent.includes('Coffee beans, Guji, 250 g') && !root.all().some((e) => e.attrs['data-mk-seller'] !== undefined), 'Haves: the Market\'s entry card (no seller link inside their own profile)');
    await tap(card, 'a Haves card');
    reached('Haves → the entry view', 'the ring, Haves, a card', h1() === 'Coffee beans, Guji, 250 g' && btn('Request contact'));
    await back();
    await tap(root.all().find((e) => e.attrs['data-pf-tab'] === 'wants'), 'Wants');
    ok(has('Nothing listed') && has('Kay Roastwell needs nothing you can see.'), 'Wants, none visible: "Nothing listed", said without telling private from empty');
    await fromStart();
    ok(!root.all().some((e) => e.attrs['data-story-ring'] === KAY.did), 'opened: the ring is gone from Chats');

    // The entry points: a contact's page → Profile; chat settings (the chat's header) → Profile.
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(rowBtn('People and teams'), 'People and teams');
    await tap(root.all().find((e) => e.attrs['data-person'] === OLGA.did), 'olga');
    await tap(root.all().find((e) => e.attrs['data-profile-of'] === OLGA.did), 'Profile');
    reached('Profile viewer (a contact\'s page)', 'Me, People and teams, the person, Profile', h1() === 'Olga Nightingale' && has(`Olga Nightingale's phone is offline. Showing the copy from `) && root.all().some((e) => e.attrs['data-pf-offline'] !== undefined));
    await fromStart();
    await tap(root.all().find((e) => e.attrs['data-chat'] === KAY.did), 'kay\'s chat');
    await tap(root.all().find((e) => e.className === 'who'), 'the chat\'s header');
    await tap(root.all().find((e) => e.attrs['data-profile-of'] === KAY.did), 'Profile');
    reached('Profile viewer (chat settings)', 'the chat, its header, Profile', h1() === 'Kay Roastwell');

    // A seller in Market search → their profile: one who shares nothing publicly.
    SET.market = true;   // the synced switch (market-fixes), not the device-local one
    const searchWas = routes['GET /api/market/search'];
    routes['GET /api/market/search'] = () => ({ codes: ['unspsc:50201706'], asked: 1, failed: [], results: [{ ask: `k/${'a'.repeat(32)}`, did: SELLA, words: 'cobalt maple river nine', seller: { name: 'Rösterei Sella', country: 'DE', currency: 'EUR' }, lang: 'en', langs: ['en'], rev: 3, since: now(), online: true, match: 'text',
      entry: { id: 'cof1', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, unit: 'kg' } }] });
    await fromStart();
    await tap(tabBtn('market'), 'Market'); await tap(rowBtn('Search'), 'Search');
    type(field('What are you looking for?'), 'coffee'); await tap(btn('Search'), 'Search');
    await tap(root.all().find((e) => e.attrs['data-mk-seller'] === SELLA), 'the seller\'s name');
    reached('Profile viewer (a seller in Market search)', 'Market, Search, Search, the seller\'s name', h1() === 'Rösterei Sella' && has('Rösterei Sella shares nothing publicly.') && has('Only what they make public shows here.') && btn('Try again'));
    // A stranger with a public profile: Keep, said once; Kept lists it with its dot; Forget.
    await sandbox.ui.go('profile', { did: MIRA }); await settle(); await sleep(30); await poll();
    ok(h1() === 'Mira' && has('Illustrator.') && btn('Keep'), 'a stranger\'s public profile: Keep');
    const kp = btn('Keep').click(); await settle();
    ok(sh1() === 'Keep Mira?' && has('Mira sees your identity ask, each day.'), 'Keep: said once, before (the publisher sees this identity ask daily)');
    await sheet().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Keep').click(); await kp; await settle(); await poll();
    ok(pcalls('/api/profile/keep', 'POST').at(-1)?.[2]?.did === MIRA && said.includes('Kept · under Me, Kept profiles') && btn('Forget'), 'Keep → POST /api/profile/keep {did}: "Kept · under Me, Kept profiles", Forget');
    await sandbox.ui.go('profile', { did: GONE, name: 'Gus' }); await settle(); await sleep(30); await poll();
    ok(has('Shown only while Gus\'s phone is online. Try later.') && btn('Try again')?.className === 'btn pri', 'nothing kept and offline: "Shown only while Gus\'s phone is online. Try later.", Try again');
    sandbox.localStorage.removeItem('sigelo-ui:market:did:sigelo:zMe');
    routes['GET /api/market/search'] = searchWas;
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(root.all().find((e) => e.attrs['data-kept-profiles'] !== undefined), 'Kept profiles');
    const kr = root.all().find((e) => e.attrs['data-pf-kept'] === MIRA);
    reached('Kept profiles', 'Me, Kept profiles', h1() === 'Kept profiles' && kr?.textContent.includes('Mira') && kr.all().some((e) => e.className === 'pf-dot' && e.attrs['aria-label'] === 'New posts') && kr.textContent.includes('Last asked'));
    await kr.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Forget').click(); await settle(); await poll();
    ok(pcalls('/api/profile/forget', 'POST').at(-1)?.[2]?.did === MIRA && has('Nothing kept') && has('Keep a profile to see its posts here.'), 'Forget → POST /api/profile/forget; empty: "Nothing kept. Keep a profile to see its posts here."');

    // Settings → Notifications → Stories (off by default).
    await fromStart();
    await tap(tabBtn('me'), 'Me'); await tap(aria('Settings', 'BUTTON'), 'Settings'); await tap(rowBtn('Notifications'), 'Notifications');
    const sw = aria('Stories', 'INPUT');
    reached('Settings → Notifications → Stories', 'Me, Settings, Notifications', h1() === 'Notifications' && sw && sw.checked === false && has('Tell me when a contact posts. Off: only a ring on their picture in Chats.'));
    sw.checked = true; fire(sw, 'change'); await settle();
    ok(sandbox.localStorage.getItem('sigelo-ui:stories-notify:did:sigelo:zMe') === 'on', 'Stories on: kept on this device');
    sw.checked = false; fire(sw, 'change'); await settle();

    if (process.env.SIGELO_REACH) console.log(REACH.map(([f, n, p, v]) => `| ${f} | ${n} | ${p} | ${v ? 'ok' : 'FAIL'} |`).join('\n'));
    ok(REACH.length === 11 && REACH.every(([, n, , v]) => v && n <= 5), `reachability: every profile screen within 5 taps of the first screen (${REACH.map(([f, n]) => `${f} ${n}`).join('; ')})`);
    await fromStart();
    G_.contacts.splice(G_.contacts.indexOf(KAY), 1); G_.contacts.splice(G_.contacts.indexOf(OLGA), 1);
    await poll();
  }

  // ---- every screen drawn once, by name, with no error (the test hook)
  {
    const args = { signed: { did: G_.contacts[0].did, n: 1 }, chat: G_.contacts[1].did, person: G_.contacts[0].did, team: 'a'.repeat(32), statement: { text: 'x\nsigelo-statement/0 eyJhIjoxfQ' }, 'signed-mine': { statement: 'x' }, 'chat-info': G_.contacts[1].did, compare: G_.contacts[1].did, agent: 0, group: 'a'.repeat(32), 'group-info': 'a'.repeat(32), introduce: G_.mine[0].did,
      pay: G_.contacts[0].did, tx: 'a1'.repeat(32), 'send-review': { id: 'r9', exp: now() + 600, to: '5' + 'C'.repeat(94), amount: '1', fee: '1', note: '' }, 'send-done': { amount: '1' }, 'agent-allowance': 0,
      'market-entry': { ask: `k/${'a'.repeat(32)}`, id: 'cof1' }, 'market-seller': { ask: `k/${'a'.repeat(32)}` }, 'market-pairing': 'did:sigelo:zBuyer0000000000000000000000000000000000000000', 'market-edit': { id: 'e1' }, 'market-setup': {}, profile: { did: 'did:sigelo:zMira0000000000000000000000000000000000000000' } };
    const drawn = [];
    for (const s of sandbox.ui.screens) {
      let e = null;
      try { await sandbox.ui.go(s, args[s]); await settle(); await poll(); } catch (x) { e = x; }
      if (!e && root.all().some((x) => x.className === 'screen' || x.className === 'screen tabbed') && h1()) drawn.push(s);
    }
    ok(drawn.length === sandbox.ui.screens.length && sandbox.ui.screens.length >= 35, `every screen drawn once with a heading, no exception (${drawn.length} of ${sandbox.ui.screens.length}: ${sandbox.ui.screens.filter((s) => !drawn.includes(s))})`);

    // ---- The fixture language (design/localization.md L1; apps/agent/i18n/test.json, check.mjs --write): every string in «»,
    // right to left. Every screen and sheet drawn again in it: no text a person reads outside «» but names, codes and numbers
    // (a word of the fake API's answers, a term that stays English); <html dir="rtl">; English again after, nothing kept.
    {
      const FIX = readFileSync(join(REPO, 'apps', 'agent', 'i18n', 'test.json'), 'utf8');
      const fetchWas = sandbox.fetch;
      sandbox.fetch = async (url) => (String(url) === 'https://app.invalid/i18n/test.json' ? { ok: true, json: async () => JSON.parse(FIX) } : fetchWas(url));
      sandbox.document.documentElement = new El('html');
      const callWas = sandbox.sigeloLocal.call, DATA = new Set(['Sigelo', 'sigelo', 'XMR', 'Monero', 'DID', 'Pro', 'MB', 'KB', 'GB', 'AM', 'PM']);
      // Intl's words (a date's month and weekday): the locale's, not the app's strings
      for (let m = 0; m < 12; m++) for (const o of [{ month: 'short' }, { month: 'long' }, { weekday: 'short' }, { weekday: 'long' }]) for (const w of new Date(2026, m, m + 1).toLocaleDateString(undefined, o).match(/[A-Za-z]{2,}/g) ?? []) DATA.add(w);
      const learn = (x) => { for (const w of JSON.stringify(x ?? null).match(/[A-Za-zÀ-ɏ]{2,}/g) ?? []) DATA.add(w.toLowerCase()); };
      sandbox.sigeloLocal.call = async (...a) => { const r = await callWas(...a); learn(r?.body); return r; };
      learn([snap(), GR, MSGS, W_, G_, RELAY, SET, settingsNow(), MARKET_DATA]);
      SET.market = true;   // the Market screens and sheets too
      sandbox.ui.i18n.add('test', '«Test»', 'rtl');
      await sandbox.sigeloI18n.choose('test'); await settle();
      ok(sandbox.document.documentElement.attrs.dir === 'rtl' && sandbox.sigeloI18n.tag === 'test' && sandbox.localStorage.getItem('sigelo-ui:lang') === 'test',
        `language: the fixture chosen sets <html dir="rtl"> and is kept on this device (${JSON.stringify(sandbox.document.documentElement.attrs)})`);
      const SKIP = new Set(['CODE', 'PRE', 'BDI', 'SCRIPT', 'STYLE', 'svg', 'path', 'rect', 'circle', 'SVG', 'PATH', 'RECT', 'CIRCLE', 'OPTION_DATA']);
      const bare = (s) => { let x = String(s); for (let i = 0; i < 6; i++) x = x.replace(/«[^«»]*»/g, ' '); x = x.replace(/[\w.-]+\.(txt|md|html?|json|csv|log|png|jpe?g|pdf|zip|ogg|webm|mp4)\b/g, ' '); return (x.match(/[A-Za-zÀ-ɏ]{2,}/g) ?? []).filter((w) => !DATA.has(w) && !DATA.has(w.toLowerCase())); };
      const found = new Map();
      const scan = (where, el = root) => {
        const walk = (n, skip) => {
          if (n instanceof Text_) { if (!skip && bare(n.data).length) found.set(n.data.trim().slice(0, 90), where); return; }
          const sk = skip || SKIP.has(n.tagName) || /\b(mono|code|did|seltext)\b/.test(n.className ?? '') || n.attrs?.translate === 'no';
          for (const a of ['aria-label', 'title', 'placeholder', 'alt']) if (n.attrs?.[a] && !sk && bare(n.attrs[a]).length) found.set(`[${a}] ${n.attrs[a].slice(0, 80)}`, where);
          for (const k of n.kids ?? []) walk(k, sk);
        };
        walk(el, false);
      };
      for (const s of sandbox.ui.screens) {
        try { await sandbox.ui.go(s, args[s]); await settle(); await poll(); } catch { continue; }
        learn([snap(), GR, MSGS, W_, G_, calls]);
        scan(s);
      }
      for (const [name, open] of Object.entries(sandbox.ui.sheets)) {
        try { await sandbox.ui.go('chats'); await settle(); void open(name === 'confirm' ? { title: 'x', text: 'y', yes: 'z' } : undefined); await settle(); scan(`sheet ${name}`); await aria('«Close»', 'BUTTON')?.click(); await settle(); } catch {}
      }
      if (process.env.SIGELO_I18N_DUMP) writeFileSync(process.env.SIGELO_I18N_DUMP, [...found].map(([t, w]) => `${w}\t${t}`).join('\n') + '\n');
      ok(found.size === 0, `language: every screen and sheet in the fixture language, no English outside «» (${found.size}: ${[...found].slice(0, 12).map(([t, w]) => `${w}: ${JSON.stringify(t)}`).join('; ')})`);
      await sandbox.sigeloI18n.choose(''); await settle();
      SET.market = false;
      sandbox.sigeloLocal.call = callWas; sandbox.fetch = fetchWas;
      ok(sandbox.sigeloI18n.tag === 'en' && sandbox.document.documentElement.attrs.dir === 'ltr' && sandbox.localStorage.getItem('sigelo-ui:lang') === null, 'language: the device\'s again (English here), dir ltr, nothing kept');
      await sandbox.ui.go('chats'); await settle(); await poll();
    }

    // ---- Settings → Language (L1): the row only with more than one language; its list the device's first, then each in its
    // own name; one tap applies (no Save, no reload: the screen drawn again in it), kept on this device; back to the device's.
    {
      const FIX = readFileSync(join(REPO, 'apps', 'agent', 'i18n', 'test.json'), 'utf8'), fetchWas = sandbox.fetch, reloadsWas = sandbox.reloads ?? 0;
      sandbox.fetch = async (url) => (String(url) === 'https://app.invalid/i18n/test.json' ? { ok: true, json: async () => JSON.parse(FIX) } : fetchWas(url));
      await sandbox.ui.go('settings'); await settle(); await poll();
      const langRow = () => root.all().find((e) => e.attrs['data-lang-row'] !== undefined);
      ok(langRow() && langRow().textContent.includes('Language') && langRow().textContent.includes('Device language (English)'), `Settings: a Language row with the device's language (${langRow()?.textContent})`);
      await langRow().click(); await settle(); await poll();
      const opts = () => root.all().filter((e) => e.tagName === 'LABEL' && e.attrs['data-lang'] !== undefined);
      ok(h1() === 'Language' && opts().map((e) => e.textContent).join('|') === 'Device language (English)|English|«Test»' && opts()[0].all().find((e) => e.tagName === 'INPUT').checked === true
        && has('Dates, numbers and prices follow this language.'), `Settings → Language: the device's first, each in its own name, the device's ticked, the helper line (${opts().map((e) => e.textContent)})`);
      const pick = async (tag) => { const r = root.all().find((e) => e.tagName === 'INPUT' && e.attrs.name === 'language' && e.value === tag); r.checked = true; fire(r, 'change'); await settle(); await sleep(30); await settle(); };
      await pick('test');
      ok(h1() === '«Language»' && sandbox.localStorage.getItem('sigelo-ui:lang') === 'test' && sandbox.document.documentElement.attrs.dir === 'rtl' && (sandbox.reloads ?? 0) === reloadsWas
        && root.all().find((e) => e.tagName === 'INPUT' && e.attrs.name === 'language' && e.value === 'test')?.checked === true,
        `Settings → Language: one tap applies at once, no reload, kept on this device, right to left (${h1()}, ${sandbox.localStorage.getItem('sigelo-ui:lang')})`);
      await sandbox.ui.back(); await settle(); await poll();
      ok(h1() === '«Settings»' && langRow()?.textContent.includes('«Test»'), `Settings in the language chosen, its row naming it (${h1()} | ${langRow()?.textContent})`);
      await langRow().click(); await settle(); await poll();
      await pick('');
      ok(h1() === 'Language' && sandbox.localStorage.getItem('sigelo-ui:lang') === null && sandbox.document.documentElement.attrs.dir === 'ltr', `Settings → Language: Device language puts the device's back (English here), nothing kept (${h1()})`);
      sandbox.fetch = fetchWas;
      await sandbox.ui.go('chats'); await settle(); await poll();
    }

    // ---- Plurals, numbers and money by the language's locale (L1): t.n's form by Intl.PluralRules, {n} in the locale's
    // digits, t.num and t.money through Intl with the chosen tag; English unchanged. de and pl here: files for the test only.
    {
      const I = sandbox.sigeloI18n, fetchWas = sandbox.fetch;
      const files = {
        de: { lang: 'de', name: 'Deutsch', dir: 'ltr', strings: { '{n} files': { one: '{n} Datei', other: '{n} Dateien' }, Settings: 'Einstellungen' } },
        pl: { lang: 'pl', name: 'Polski', dir: 'ltr', strings: { '{n} files': { one: '{n} plik', few: '{n} pliki', many: '{n} plików', other: '{n} pliku' } } },
      };
      sandbox.fetch = async (url) => { const m = /\/i18n\/([a-z-]+)\.json$/.exec(String(url)); return m && files[m[1]] ? { ok: true, json: async () => JSON.parse(JSON.stringify(files[m[1]])) } : fetchWas(url); };
      ok(I.n(1, '1 file', '{n} files') === '1 file' && I.n(1234, '1 file', '{n} files') === '1234 files' && I.t('Pay {amount} from allowance', { amount: '0.5' }) === 'Pay 0.5 from allowance'
        && I.t('{a} and {b}', { a: 1 }) === '1 and {b}', 'English: t() returns its key with {names} filled (an unknown one left as written), t.n the English one or other');
      const enNum = I.num(1234.5), enMoney = I.money(14.99, 'EUR');
      sandbox.ui.i18n.add('de', 'Deutsch', 'ltr'); sandbox.ui.i18n.add('pl', 'Polski', 'ltr');
      await I.choose('de'); await settle();
      ok(I.tag === 'de' && I.n(1, '1 file', '{n} files') === '1 Datei' && I.n(2, '1 file', '{n} files') === '2 Dateien' && I.n(1234, '1 file', '{n} files') === '1.234 Dateien'
        && I.num(1234.5) === '1.234,5' && /^14,99\s€$/.test(I.money(14.99, 'EUR')) && I.t('Settings') === 'Einstellungen' && I.t('Not translated yet') === 'Not translated yet',
        `de: plural one/other, 1.234 and 14,99 €, a missing key in English (${I.n(1234, '1 file', '{n} files')}, ${I.num(1234.5)}, ${I.money(14.99, 'EUR')})`);
      await I.choose('pl'); await settle();
      ok([1, 2, 5, 22, 25, 1.5].map((x) => I.n(x, '1 file', '{n} files')).join('|') === '1 plik|2 pliki|5 plików|22 pliki|25 plików|1,5 pliku', `pl: one, few, many and other by Intl.PluralRules (${[1, 2, 5, 22, 25, 1.5].map((x) => I.n(x, '1 file', '{n} files'))})`);
      await I.choose('en'); await settle();
      ok(I.tag === 'en' && I.num(1234.5) === '1,234.5' && I.money(14.99, 'EUR') === '€14.99' && I.n(2, '1 file', '{n} files') === '2 files', `en chosen: 1,234.5 and €14.99 (${I.num(1234.5)}, ${I.money(14.99, 'EUR')}; by the device: ${enNum}, ${enMoney})`);
      await I.choose(''); await settle();
      sandbox.fetch = fetchWas;
      ok(I.tag === 'en' && I.choice === '' && sandbox.localStorage.getItem('sigelo-ui:lang') === null, 'back to the device\'s language, nothing kept');
    }

    // ---- The first run's Language row (welcome.mjs over this page's sigeloI18n): shown with more than one language, the
    // same list as Settings → Language (the device's first), one tap applies (the screen drawn again in it, right to left),
    // Continue back to the welcome in the language chosen; the device's again after.
    {
      const FIX = readFileSync(join(REPO, 'apps', 'agent', 'i18n', 'test.json'), 'utf8'), fetchWas = sandbox.fetch;
      sandbox.fetch = async (url) => (String(url) === 'https://app.invalid/i18n/test.json' ? { ok: true, json: async () => JSON.parse(FIX) } : fetchWas(url));
      const WM = await import(pathToFileURL(join(HERE, 'welcome.mjs')).href);
      const keep = Object.fromEntries(['document', 'history', 'addEventListener', 'removeEventListener', 'sigeloI18n'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
      const lis = new Map(), wbox = new El('section');
      Object.assign(globalThis, { document: { createElement: (tg) => new El(tg), createElementNS: (_n, tg) => new El(tg) }, history: { pushState() {}, back: () => lis.get('popstate')?.() },
        addEventListener: (tp, f) => lis.set(tp, f), removeEventListener: (tp) => lis.delete(tp), sigeloI18n: sandbox.sigeloI18n });
      try {
        const fr = WM.firstRun(wbox, { advanced: [] });
        const wb = (x) => wbox.all().find((e) => e.tagName === 'BUTTON' && e.textContent === x), wh1 = () => wbox.all().find((e) => e.tagName === 'H1')?.textContent;
        const row = wbox.all().find((e) => e.className === 'bar lang')?.all().find((e) => e.tagName === 'BUTTON');
        ok(row?.textContent === 'Language: Device language (English)' && row.className === 'ghost', `first run: a Language row under the ways in, the language in use (${row?.textContent})`);
        await row.onclick(); await settle();
        const wopts = () => wbox.all().filter((e) => e.tagName === 'LABEL' && e.attrs['data-lang'] !== undefined);
        ok(wh1() === 'Language' && wopts().map((e) => e.textContent).join('|') === sandbox.sigeloI18n.choices().map(([, n]) => n).join('|') && wopts()[0].textContent === 'Device language (English)'
          && wopts()[0].all().find((e) => e.tagName === 'INPUT').checked === true && wb('Continue') && wbox.textContent.includes('Dates, numbers and prices follow this language.'),
          `first run → Language: the list Settings shows, the device's first and ticked, Continue (${wopts().map((e) => e.textContent)})`);
        const r = wopts().find((e) => e.attrs['data-lang'] === 'test').all().find((e) => e.tagName === 'INPUT');
        r.checked = true; fire(r, 'change'); await settle(); await sleep(30);
        ok(wh1() === '«Language»' && sandbox.document.documentElement.attrs.dir === 'rtl' && sandbox.localStorage.getItem('sigelo-ui:lang') === 'test' && wb('«Continue»'),
          `first run → Language: one tap applies, the screen drawn again in it, right to left, kept (${wh1()})`);
        await wb('«Continue»').onclick(); await settle();
        ok(wb('«Create my identity»') && wbox.textContent.includes('«One identity for you and your agents.»') && wbox.all().find((e) => e.className === 'bar lang')?.textContent === '«Language: {name}»'.replace('{name}', '«Test»'),
          `first run: the welcome in the language chosen, its row naming it (${wbox.all().find((e) => e.className === 'bar lang')?.textContent})`);
        await sandbox.sigeloI18n.choose(''); await settle();
        ok(wb('Create my identity') && wbox.all().find((e) => e.className === 'bar lang')?.textContent === 'Language: Device language (English)', 'first run: a change of language from elsewhere draws the welcome again');
        fr.stop();
      } finally {
        for (const [k, d] of Object.entries(keep)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
        sandbox.fetch = fetchWas;
      }
    }

    // ---- Right to left in ui.css (L1): sides by logical properties (start, end), not left and right (the call screen's rules
    // aside: the call path is not touched); the switch's knob and the arrows turn round under dir="rtl".
    {
      const css = readFileSync(join(HERE, 'vendor', 'ui.css'), 'utf8');
      const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => !/(^|[\s,])\.call/.test(sel) && !sel.includes('@keyframes'));
      const physical = rules.filter(([, , body]) => /(^|;)\s*(margin|padding|border)-(left|right)\b|(^|;)\s*(left|right)\s*:|text-align:\s*(left|right)/.test(body)).map(([, sel]) => sel.trim());
      ok(physical.length === 0 && /\.row \{[^}]*text-align: start;/.test(css) && /\.fab \{[^}]*inset-inline-end: /.test(css) && /\.msg\.mentioned \{ border-inline-start: 3px/.test(css)
        && /\.pchip \{[^}]*padding-inline: var\(--s2\) var\(--s3\)/.test(css) && css.includes('[dir="rtl"] .switch input:checked + span::after { transform: translateX(-20px); }') && /\.mono, code, pre[^{]*\{ unicode-bidi: isolate; direction: ltr; \}/.test(css),
        `ui.css: logical sides (text-align: start, inset-inline-end, border-inline-start, padding-inline), the knob flipped under dir="rtl", codes left to right (physical left: ${physical.join('; ')})`);
    }
  }


  // ---- Pass 6: Back everywhere (the return/go back button works everywhere). A page over a history as
  // a WebView keeps it (pushState, replaceState, back, go, popstate); the system Back as the Android app does it (MainActivity
  // onBackPressed: the page's history back while it can go back, else the app leaves). Every screen: opened from another
  // (Settings), the system Back, then its own top-bar Back or Close; every sheet over a screen: the system Back, then its Close.
  // Nothing leaves the app but Back on the first screen.
  {
    const rootB = new El('main'), ivB = [], lis = new Map();
    const H = { e: [{ state: null }], i: 0, left: 0,
      get state() { return this.e[this.i].state; }, get length() { return this.e.length; },
      pushState(st) { this.e.splice(this.i + 1); this.e.push({ state: JSON.parse(JSON.stringify(st)) }); this.i++; },
      replaceState(st) { this.e[this.i] = { state: JSON.parse(JSON.stringify(st)) }; },
      go(n) { const j = Math.max(0, Math.min(this.e.length - 1, this.i + n)); if (j === this.i) return; this.i = j; setTimeout(() => (lis.get('popstate') ?? []).forEach((f) => f({ state: this.state })), 0); },
      back() { this.go(-1); } };
    // MainActivity's Back (its callback; onBackPressed before Android 13): the page asked first (sigeloBack: 'page' done, 'exit' leaves); no answer: its history.
    const sysBack = async () => { const r = backOf(sbB); if (r === 'exit') H.left++; else if (r !== 'page') { if (H.i > 0) H.back(); else H.left++; } await settle(); await sleep(20); };
    const sbB = { ...sandbox, document: docOf(rootB), history: H, setInterval: (f, ms) => { ivB.push([f, ms]); return ivB.length; },
      addEventListener: (t, f) => { (lis.get(t) ?? lis.set(t, []).get(t)).push(f); }, sigeloUiTest: (t) => { sbB.ui = t; },
      localStorage: { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, String(v)); }, removeItem(k) { this.m.delete(k); } } };
    sbB.globalThis = sbB;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sbB);
    const KB = kit(rootB), pollB = async () => { await ivB.find(([, ms]) => ms === 2000)[0](); await settle(); };
    const view = () => rootB.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
    const topBtn = () => rootB.all().find((e) => e.tagName === 'HEADER' && e.className === 'top')?.kids.find((k) => k.tagName === 'BUTTON' && ['Back', 'Close'].includes(k.attrs['aria-label']));
    await settle(); await pollB();
    const args = { signed: { did: G_.contacts[0].did, n: 1 }, chat: G_.contacts[1].did, person: G_.contacts[0].did, team: 'a'.repeat(32), statement: { text: 'x\nsigelo-statement/0 eyJhIjoxfQ' }, 'signed-mine': { statement: 'x' },
      'chat-info': G_.contacts[1].did, compare: G_.contacts[1].did, agent: 0, group: 'a'.repeat(32), 'group-info': 'a'.repeat(32), introduce: G_.mine[0].did, paired: G_.contacts[1].did, enrolled: { worker: 0, name: 'phone' },
      pay: G_.contacts[0].did, tx: 'a1'.repeat(32), 'send-review': { id: 'r9', exp: now() + 600, to: '5' + 'C'.repeat(94), amount: '1', fee: '1', note: '' }, 'send-done': { amount: '1' }, 'agent-allowance': 0 };
    // A Close with a fixed way out (the mock's): paired → Chats, enrolled → Agents, sent → Wallet. Every other: the screen before.
    const closesTo = { paired: 'chats', enrolled: 'agents', 'send-done': 'wallet' };
    const bad = [], roots = new Set(['chats', 'agents', 'wallet', 'market', 'me']);
    let visited = 0;
    for (const s of sbB.ui.screens) {
      for (const how of ['system', 'button']) {
        sbB.ui.home('chats'); await settle(); await sleep(20); await pollB();
        if (view() !== 'chats' || H.i !== 0) { bad.push(`${s}: not back at Chats first (${view()}, ${H.i})`); continue; }
        const from = s === 'settings' ? 'me' : 'settings';   // a screen never sits on itself (go: no second entry)
        await sbB.ui.go(from); await settle(); await pollB();
        await sbB.ui.go(s, args[s]); await settle(); await pollB();
        const at = view(), depth = H.i;
        // Chats from a screen on it: the screen just below, so Back to it (one entry each), not a second Chats on top.
        if (s === 'chats') { if (at !== 'chats' || depth !== 0) bad.push(`chats: opened as ${at} at ${depth}, not Back to the first entry`); visited++; continue; }
        if (at !== s && !(s === 'compare' && at === 'paired')) { bad.push(`${s}: opened as ${at}`); continue; }
        if (how === 'button' && roots.has(s)) { visited++; continue; }   // a tab root has the tabs, not a Back
        if (how === 'system') await sysBack();
        else { const b = topBtn(); if (!b) { bad.push(`${s}: no Back or Close in its top bar`); continue; } await b.click(); await settle(); await sleep(20); }
        await pollB();
        const want = closesTo[at] ?? from;   // the system Back is the screen's own Back or Close (one model)
        if (view() !== want || H.left) bad.push(`${s} (${how} Back from depth ${depth}): ${view()}, not ${want}${H.left ? ', left the app' : ''}`);
        visited++;
      }
    }
    // The sheets, over Settings: the system Back closes them (one entry), as their Close does; the screen stays.
    const sheetsOf = { 'new-chat': [], profiles: [], 'profile-add': [], picture: ['me', 'You'], rename: ['Rename bo', 'bo', async () => {}], confirm: [{ title: 'Sure?', yes: 'Yes' }] };
    for (const [name, a] of Object.entries(sheetsOf)) {
      for (const how of ['system', 'close']) {
        sbB.ui.home('chats'); await settle(); await sleep(20);
        await sbB.ui.go('settings'); await settle(); await pollB();
        const depth = H.i;
        void sbB.ui.sheets[name](...a); await settle(); await sleep(20);
        const open = KB.sheet();
        if (!open) { bad.push(`sheet ${name}: did not open`); continue; }
        if (how === 'system') await sysBack();
        else { const c = open.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Close' && e.className !== 'scrim'); if (!c) { bad.push(`sheet ${name}: no Close`); continue; } await c.click(); await settle(); await sleep(20); }
        if (KB.sheet() || view() !== 'settings' || H.i !== depth || H.left) bad.push(`sheet ${name} (${how}): ${KB.sheet() ? 'still open' : view()} at ${H.i}, not settings at ${depth}`);
        visited++;
      }
    }
    // The tab roots sit on Chats: Back from Agents, Wallet or Me is Chats; from Chats, the first screen, Back leaves the app.
    sbB.ui.home('chats'); await settle(); await sleep(20);
    await sbB.ui.go('me'); await settle(); await pollB();
    await sysBack(); await pollB();
    const fromTab = view();
    await sysBack();
    ok(bad.length === 0 && visited >= 2 * sbB.ui.screens.length + 12 && fromTab === 'chats' && H.left === 1 && view() === 'chats',
      `Back everywhere: ${sbB.ui.screens.length} screens (the system Back and their own Back or Close) and ${Object.keys(sheetsOf).length} sheets, each back to the screen before it (the mock's Close: paired → Chats, enrolled → Agents, sent → Wallet; the system Back the same); a tab root back to Chats; only Chats, the first screen, leaves the app (${bad.slice(0, 6).join('; ')})`);
    void roots;

    // The audit of Back (2026-12-05): each path that went wrong on the phone.
    const reset = async () => { sbB.ui.home('chats'); await settle(); await sleep(20); await pollB(); H.left = 0; };
    // 1. A double tap: the same screen opened twice is one entry; one Back.
    await reset();
    await sbB.ui.go('settings'); await settle(); await sbB.ui.go('settings'); await settle(); await pollB();
    const twice = H.i;
    await sysBack(); await pollB();
    ok(twice === 1 && view() === 'chats' && H.i === 0 && !H.left, `Back: a screen opened twice (a double tap) is one entry, one Back to Chats (${twice}, ${view()}, ${H.i})`);
    // 1b. The screen just below opened again (Message on an agent's page opened from its chat): Back to it, no loop.
    await reset();
    await sbB.ui.go('settings'); await settle(); await sbB.ui.go('about'); await settle(); await pollB();
    await sbB.ui.go('settings'); await settle(); await sleep(20); await pollB();
    const looped = view() === 'settings' && H.i === 1 && sbB.ui.stack().length === 2;
    await sysBack(); await pollB();
    ok(looped && view() === 'chats' && H.i === 0 && !H.left, `Back: the screen just below opened again is Back to it, not a loop Back walks twice (${looped}, ${view()}, ${H.i})`);
    // 2. A screen swapped while a sheet was up (a sheet's step done): its entry left behind is gone past at once.
    await reset();
    await sbB.ui.go('settings'); await settle(); await pollB();
    void sbB.ui.sheets.profiles(); await settle(); await sleep(20);
    await sbB.ui.swap('about'); await settle(); await pollB();
    const swapped = view() === 'about' && !KB.sheet();
    await sysBack(); await pollB();
    ok(swapped && view() === 'chats' && H.i === 0 && !H.left, `Back: a screen that replaced one under a sheet goes back past it, not to the screen it replaced (${swapped}, ${view()}, ${H.i})`);
    // 3. home() (Done, a notification's tap) while a sheet is up: Chats, the first entry (it stopped one entry short).
    await reset();
    await sbB.ui.go('settings'); await settle(); await sbB.ui.go('about'); await settle(); await pollB();
    void sbB.ui.sheets.profiles(); await settle(); await sleep(20);
    sbB.ui.home(); await settle(); await sleep(20); await pollB();
    const homed = view() === 'chats' && H.i === 0 && !KB.sheet();
    await sysBack();
    ok(homed && H.left === 1, `home() over a sheet: Chats at the first entry, the sheet closed; Back then leaves (${view()}, ${H.i}, ${H.left})`);
    // 3b. home('agents') over a sheet on Chats itself (no screen to go back through): Agents, the sheet closed.
    await reset();
    void sbB.ui.sheets.profiles(); await settle(); await sleep(20);
    sbB.ui.home('agents'); await settle(); await sleep(20); await pollB();
    ok(view() === 'agents' && H.i === 1 && !KB.sheet(), `home('agents') over a sheet on Chats: Agents on Chats, the sheet closed (${view()}, ${H.i}, ${!!KB.sheet()})`);
    // 4. A tab root other than Chats on the first entry (a stack left as [Agents]): Back goes to Chats, never out.
    await reset();
    await sbB.ui.swap('agents'); await settle(); await pollB();
    await sysBack(); await pollB();
    const toChats = view() === 'chats' && !H.left;
    await sysBack();
    ok(toChats && H.left === 1, `Back on a tab root: Agents → Chats; only Chats leaves the app (${toChats}, ${H.left})`);
    // 5. Wallet's settings, Open Wallet: Wallet on Chats (it replaced the deep entry: Back went to Settings).
    await reset();
    await sbB.ui.go('settings'); await settle(); await sbB.ui.go('set-wallet'); await settle(); await pollB();
    const walWas = [SET.wallet, WAL.v];
    SET.wallet = true; WAL.v = { on: true, where: 'local' };
    await pollB(); await sbB.ui.go('set-wallet'); await settle(); await pollB(); await pollB();
    const open = KB.btn('Open Wallet');
    if (open) { await open.click(); await settle(); await sleep(20); await pollB(); }
    const atWallet = view() === 'wallet' && H.i === 1;
    await sysBack(); await pollB();
    [SET.wallet, WAL.v] = walWas;
    ok(!!open && atWallet && view() === 'chats' && H.i === 0, `Settings → Wallet → Open Wallet: Wallet over Chats; Back is Chats, not Settings (${!!open}, ${atWallet}, ${view()}, ${H.i})`);
    await reset();
  }

  // Back after a reload (Reload the app, Take the seat, a profile switch): the old page's entries are behind the new one.
  // The system Back asks the page: on Chats it leaves; never back into those entries (each loaded the whole app again).
  {
    const rootR = new El('main'), ivR = [], lis = new Map();
    const old = [{ sigelo: 1, d: 0, view: 'chats' }, { sigelo: 1, d: 1, view: 'me' }, { sigelo: 1, d: 2, view: 'devices' }];
    const H = { e: old.map((state) => ({ state })), i: 2, left: 0, gone: 0,
      get state() { return this.e[this.i].state; }, get length() { return this.e.length; },
      pushState(st) { this.e.splice(this.i + 1); this.e.push({ state: JSON.parse(JSON.stringify(st)) }); this.i++; },
      replaceState(st) { this.e[this.i] = { state: JSON.parse(JSON.stringify(st)) }; },
      go(n) { const j = Math.max(0, Math.min(this.e.length - 1, this.i + n)); if (j === this.i) return; if (j < 2) this.gone++; this.i = j; setTimeout(() => (lis.get('popstate') ?? []).forEach((f) => f({ state: this.state })), 0); },
      back() { this.go(-1); } };
    const sbR = { ...sandbox, document: docOf(rootR), history: H, setInterval: (f, ms) => { ivR.push([f, ms]); return ivR.length; },
      addEventListener: (t, f) => { (lis.get(t) ?? lis.set(t, []).get(t)).push(f); }, sigeloUiTest: (t) => { sbR.ui = t; },
      localStorage: { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, String(v)); }, removeItem(k) { this.m.delete(k); } } };
    sbR.globalThis = sbR;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sbR);
    await settle(); await ivR.find(([, ms]) => ms === 2000)[0](); await settle();
    const viewR = () => rootR.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
    await sbR.ui.go('settings'); await settle();
    const a = backOf(sbR); await settle(); await sleep(20);
    const b = viewR() === 'chats' && H.i === 2;
    const c = backOf(sbR);
    ok(a === 'page' && b && c === 'exit' && H.gone === 0 && H.i === 2, `Back after a reload: Settings → Chats in the page; on Chats the app leaves, never into the old page's entries (${a}, ${b}, ${c}, ${H.gone}, ${H.i})`);
  }

  // ---- Pass 6: the lock (Settings → Lock) and the pay limit, the notifications (the sender's name only), over fake shells.
  {
    const mk = (local, o = {}) => {
      const r = new El('main'), iv = [], sb = { ...sandbox, document: docOf(r), setInterval: (f, ms) => { iv.push([f, ms]); return iv.length; }, history: { replaceState() {} }, sigeloUiTest: (t) => { sb.ui = t; },
        localStorage: { m: new Map(o.prefs ?? []), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, String(v)); }, removeItem(k) { this.m.delete(k); } },
        sigeloLocal: { ...sandbox.sigeloLocal, ...local }, ...(o.extra ?? {}) };
      sb.globalThis = sb;
      vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb);
      return { r, sb, K: kit(r), poll: async () => { await iv.find(([, ms]) => ms === 2000)[0](); await settle(); } };
    };
    const SENDS = [];
    routes['POST /api/wallet/send'] = (b) => { SENDS.push(b); return { txid: 'f'.repeat(64), amount: '200000000000', fee: '1' }; };
    const review = (amount) => ({ id: `r${amount}`, exp: now() + 600, to: '5' + 'C'.repeat(94), amount, fee: '30000000', note: '' });
    // The Android app: the phone screen lock (sigeloLocal.lock), asked again (force) above the limit.
    const LK = { st: { on: true, after: 1, secure: true }, sets: [], unlocks: [], refuse: false };
    const A6 = mk({ lock: { kind: 'screen', get: async () => ({ ...LK.st }), set: async (o) => { LK.sets.push(o); Object.assign(LK.st, o); return { ...LK.st }; } },
      async unlock(o) { LK.unlocks.push(o ?? null); if (LK.refuse) throw Object.assign(new Error('the screen lock was not confirmed'), { check: 'cancelled' }); } });
    await settle(); await A6.poll();
    await A6.sb.ui.go('settings'); await settle(); await A6.poll();
    ok(A6.K.has('Fingerprint or PIN · after 1 minute'), 'Settings: Lock says Fingerprint or PIN · after 1 minute (the shell\'s setting)');
    await A6.sb.ui.go('set-lock'); await settle(); await A6.poll();
    const sw = A6.K.aria('Use fingerprint or PIN', 'INPUT'), after = A6.K.aria('Lock after', 'SELECT'), payIn = A6.K.aria('Ask again to pay above', 'SELECT');
    ok(A6.K.h1() === 'Lock' && sw?.checked === true && after?.value === '1' && payIn?.value === '100000000000' && payIn.kids.map((x) => x.textContent).join('|') === 'Every payment|0.01 XMR|0.05 XMR|0.10 XMR|0.25 XMR|0.50 XMR|1.00 XMR'
      && A6.K.has('Asked only when you open the app, switch profile, pay above this limit, or show your 25 words (which also asks your words password).'),
      'Settings → Lock (the mock\'s): Use fingerprint or PIN (on), Lock after (1 minute), Ask again to pay above (0.10 XMR by default), the lock rule');
    after.value = '5'; fire(after, 'change'); await settle();
    payIn.value = '50000000000'; fire(payIn, 'change'); await settle();
    sw.checked = false; fire(sw, 'change'); await settle(); await A6.poll();
    ok(JSON.stringify(LK.sets) === '[{"after":5},{"on":false}]' && A6.sb.localStorage.getItem('sigelo-ui:pay-lock') === '50000000000' && !A6.K.aria('Lock after', 'SELECT'),
      `Lock after → lock.set({after: 5}); the switch off → lock.set({on: false}) (Lock after hidden); the pay limit kept on this device (${JSON.stringify(LK.sets)})`);
    await A6.sb.ui.go('send-review', review('20000000000')); await settle(); await A6.poll();
    const u0 = LK.unlocks.length;
    ok(A6.K.has('Under your 0.05 XMR limit, so no lock.'), 'Check and send under the limit: "Under your 0.05 XMR limit, so no lock."');
    await A6.K.btn('Send 0.02 XMR').click(); await settle();
    ok(LK.unlocks.length === u0 && SENDS.length === 1, 'Send under the limit: no lock asked, sent');
    await A6.sb.ui.go('send-review', review('200000000000')); await settle(); await A6.poll();
    ok(A6.K.has('Above your 0.05 XMR limit: Send asks your lock.'), 'Check and send above the limit: said before Send');
    LK.refuse = true;
    await A6.K.btn('Send 0.20 XMR').click(); await settle();
    ok(LK.unlocks.length === u0 + 1 && LK.unlocks.at(-1)?.force === true && SENDS.length === 1 && A6.K.has('The screen lock was not confirmed.'), 'Send above the limit: the screen lock asked again (force); not confirmed → nothing sent, said');
    LK.refuse = false;
    await A6.K.btn('Send 0.20 XMR').click(); await settle();
    ok(LK.unlocks.length === u0 + 2 && SENDS.length === 2 && SENDS[1].id === 'r200000000000', 'Send above the limit, the lock confirmed → sent');

    // Settings → Notifications (sigeloLocal.push and .stay, the Android shell's for the phone): the push mode, Built
    // in by default with its help line and state; Off ends it; Built in again asks for notifications, then once for the battery
    // exemption, each after one line why; a refusal leaves a row whose tap asks again. Push app: no push app said with what to
    // install; several picked from; the push app's answer and the relay's said; Off turns push off.
    {
      const ST = { st: { on: false, exempt: false, asked: false, notify: false, notifyAsked: false, notifyBlocked: false, notifyQuiet: false }, calls: [] };
      const say = (k, v) => { ST.calls.push(`${k}:${v}`); return { ...ST.st }; };
      const PS = { st: { mode: 'builtin', on: true, state: 'ok', reason: null, distributors: [], distributor: null, endpoint: 'https://push.sigelo.ai/upAbcdef012345?up=1', p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
        relay: { state: 'registered', relay: 'relay.sigelo.ai' }, calls: [], next: () => ({}), change: null };
      const push = { get: async () => ({ ...PS.st, relay: PS.relay }), onChange: (fn) => { PS.change = fn; },
        set: async (o) => { PS.calls.push(JSON.stringify(o)); PS.st = o.mode === 'off' ? { ...PS.st, mode: 'off', on: false, state: 'off' } : { ...PS.st, mode: o.mode ?? 'app', on: true, ...PS.next(o) }; return { ...PS.st, relay: PS.relay }; } };
      const stay = { get: async () => ({ ...ST.st }), set: async ({ on }) => { ST.st.on = on; return say('on', on); },
        battery: async (y) => { ST.st.asked = true; return say('battery', y); }, notifications: async (y) => { if (y && !ST.st.notifyBlocked) ST.st.notify = true; return say('notifications', y); },
        makerPage: async () => say('maker', true), makerDone: async () => { ST.st.makerDone = true; return say('makerDone', true); } };
      const S6 = mk({ stay, push });
      await settle(); await S6.poll(); await settle(); await sleep(30);
      // First run with Built in the mode: the battery exemption asked once, with its line why; "Not now" leaves the row only.
      const firstRun = S6.K.sheet() && S6.K.sh1() === 'Let it run in the background?' && S6.K.has('Without this, Android may pause the connection to save battery.');
      await S6.K.sheet().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Not now').click(); await settle(); await sleep(30);
      await S6.poll(); await settle(); await sleep(30); await S6.poll();
      ok(firstRun && ST.calls.join() === 'battery:false' && ST.st.asked === true && !S6.K.sheet(), `first run, Built in: the battery exemption asked once with its line why; refused, not asked again at the next polls (${ST.calls})`);
      ST.calls.length = 0;
      await S6.sb.ui.go('settings'); await settle(); await S6.poll();
      const notifyRow = () => S6.r.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Notifications'));
      ok(notifyRow()?.textContent.includes('Built in') && !S6.K.aria('Built in', 'INPUT'), 'Settings: one row, Notifications, naming the push mode (Built in); the choice is on its screen');
      await notifyRow().click(); await settle(); await S6.poll();
      const r6 = (t) => S6.K.aria(t, 'INPUT');
      const pick = async (t) => { const x = r6(t); x.checked = true; fire(x, 'change'); await settle(); await sleep(30); await S6.poll(); };
      ok(S6.K.h1() === 'Notifications' && r6('Built in')?.checked === true && r6('Push app') && r6('Off') && !r6('Stay connected')
        && S6.K.has('Wakes sigelo when a message waits, even after you swipe it away. Shows a small notification.') && S6.K.has('Ready: sigelo wakes when a message waits.') && S6.K.has('Relay: registered.')
        && S6.K.has('Notifications are off') && S6.K.has('Battery saving may pause it') && !S6.K.has('push.sigelo.ai/up') && ST.calls.length === 0 && PS.calls.length === 0 && !S6.K.sheet(),
        'Notifications: three choices, Built in (the default) checked with its help line, its state and the relay\'s; notifications off and battery saving each a row; the endpoint never shown; nothing asked at the screen\'s start');
      await pick('Off');
      const offOk = PS.calls.join() === '{"mode":"off"}' && !S6.K.sheet() && !S6.K.has('Battery saving may pause it') && r6('Off').checked === true;
      PS.next = () => ({ state: 'registering' });
      const b7 = r6('Built in');
      b7.checked = true; fire(b7, 'change'); await settle();
      const first = S6.K.sheet() && S6.K.sh1() === 'Allow notifications?';
      await S6.K.sheet().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Allow').click(); await settle(); await sleep(30); await S6.poll();
      ok(offOk && first && !S6.K.sheet() && PS.calls.join() === '{"mode":"off"},{"mode":"builtin"}' && ST.calls.join() === 'notifications:true' && S6.K.has('Connecting…') && S6.K.has('Battery saving may pause it'),
        `Built in: Off → set({mode:"off"}), its rows gone; Built in → set({mode:"builtin"}), then notifications after its line why; the battery exemption, asked at the first run, not again; "Connecting…" (${PS.calls} / ${ST.calls})`);
      await pick('Off'); await pick('Built in');
      ok(!S6.K.sheet() && ST.calls.join() === 'notifications:true', `the battery exemption asked once only: Built in again asks nothing (${ST.calls})`);
      ST.st.notify = false; ST.st.notifyBlocked = true; await S6.sb.ui.go('set-notify'); await settle(); await S6.poll();
      const rowTap = S6.K.has('Tap, then switch on Notifications.'), n7 = ST.calls.length;
      await S6.r.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Notifications are off')).click(); await settle();
      const nTap = ST.calls.length === n7 + 1 && ST.calls.at(-1) === 'notifications:true';
      await S6.r.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Battery saving may pause it')).click(); await settle();
      ok(rowTap && nTap && ST.calls.at(-1) === 'battery:true', `a refusal never final: the row names what to switch on and its tap opens the system's page; the battery row's tap asks again (${ST.calls.slice(-2)})`);
      PS.st = { ...PS.st, state: 'unavailable' }; PS.change(); await settle(); await sleep(30); await S6.poll();
      ok(S6.K.has('Not connected now; it retries by itself.') && !S6.K.has('Relay: registered.'), 'Built in reconnecting: said, it retries by itself');
      // The messages channel set to silent in Android (notifyQuiet): a row says so; its tap asks the shell, which opens that channel's page.
      ST.st.notify = true; ST.st.notifyBlocked = false; ST.st.notifyQuiet = true; ST.calls.length = 0;
      await S6.sb.ui.go('set-notify'); await settle(); await S6.poll();
      const quietRow = S6.r.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Notifications are silent'));
      await quietRow?.click(); await settle();
      ok(quietRow && quietRow.textContent.includes('Android shows them without sound or banner.') && !S6.K.has('Notifications are off') && ST.calls.join() === 'notifications:true',
        `the messages channel silent in Android: "Notifications are silent" (not "off"), its tap asks the shell to open that channel's settings (${ST.calls})`);
      ST.st.notifyQuiet = false;
      // A maker that stops apps beyond Android's rules (maker, StayConnected.maker): one card naming its own setting, shown only
      // for a listed maker; Open settings asks the shell for its page; Later hides it until the app starts again; Done for good.
      const makerCard = () => S6.r.all().find((e) => e.getAttribute?.('data-maker'));
      const mbtn = (t) => makerCard()?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === t);
      const noCard = !makerCard();
      ST.st.maker = 'unknownco'; await S6.sb.ui.go('set-notify'); await settle(); await S6.poll();
      const noUnknown = !makerCard();
      ST.st.maker = 'samsung'; ST.calls.length = 0; await S6.sb.ui.go('set-notify'); await settle(); await S6.poll();
      const shown = makerCard()?.getAttribute('data-maker') === 'samsung' && S6.K.has('Samsung may stop sigelo in the background') && S6.K.has('In Battery, Background usage limits, add sigelo to Never sleeping apps.')
        && mbtn('Open settings') && mbtn('Done') && mbtn('Later') && S6.r.all().filter((e) => e.getAttribute?.('data-maker')).length === 1;
      await mbtn('Open settings').click(); await settle();
      const opened = ST.calls.join() === 'maker:true' && makerCard();
      await mbtn('Later').click(); await settle(); await S6.poll();
      const later = !makerCard() && ST.calls.join() === 'maker:true';
      await S6.sb.ui.go('settings'); await settle(); await S6.sb.ui.go('set-notify'); await settle(); await S6.poll();
      ok(noCard && noUnknown && shown && opened && later && !makerCard(),
        `a listed maker (samsung): one card naming Never sleeping apps with Open settings, Done, Later; none without a maker or for an unlisted one; Open settings asks the shell for the maker's page; Later hides it, not asked again on return (${ST.calls})`);
      // Done (another start: Later forgotten): kept by the shell, gone for good.
      ST.st.maker = 'xiaomi'; ST.calls.length = 0;
      const S6b = mk({ stay, push: { ...push, onChange: () => {} } });   // its own onChange: S6's kept for the tests below
      await settle(); await S6b.poll(); await settle(); await S6b.sb.ui.go('set-notify'); await settle(); await S6b.poll();
      const cardB = () => S6b.r.all().find((e) => e.getAttribute?.('data-maker'));
      const xi = cardB()?.getAttribute('data-maker') === 'xiaomi' && S6b.K.has('Turn on Autostart for sigelo, and set its Battery saver to No restrictions.');
      await cardB()?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Done').click(); await settle(); await S6b.poll();
      const gone = !cardB() && ST.calls.join() === 'makerDone:true' && ST.st.makerDone === true;
      await S6b.sb.ui.go('settings'); await settle(); await S6b.sb.ui.go('set-notify'); await settle(); await S6b.poll();
      ok(xi && gone && !cardB(), `Done: the shell keeps it (makerDone), the card gone for good; xiaomi names Autostart and No restrictions (${ST.calls})`);
      // OnePlus (OxygenOS): its own card, naming Advanced optimization and Don't optimize.
      ST.st.maker = 'oneplus'; ST.st.makerDone = false;
      await S6b.sb.ui.go('settings'); await settle(); await S6b.sb.ui.go('set-notify'); await settle(); await S6b.poll();
      const op = cardB()?.getAttribute('data-maker') === 'oneplus' && S6b.K.has('OnePlus may stop sigelo in the background')
        && S6b.K.has('In Battery, turn off Advanced optimization, and set sigelo\'s Battery optimization to Don\'t optimize.');
      ok(op, 'oneplus: its own card, naming Advanced optimization and Don\'t optimize');
      delete ST.st.maker; delete ST.st.makerDone;

      // Push app, none installed: said, with what to install, Built in offered.
      ST.st.notify = true; ST.st.notifyBlocked = false; ST.calls.length = 0;
      await S6.sb.ui.go('set-notify'); await settle(); await S6.poll();
      PS.next = () => ({ state: 'none' });
      await pick('Push app');
      ok(PS.calls.at(-1) === '{"mode":"app"}' && S6.K.has('No push app on this phone.') && S6.K.has('Install ntfy (F-Droid), and in its settings set the server to push.sigelo.ai, or your own. Or use Built in.') && !S6.K.sheet()
        && !S6.K.has('Battery saving may pause it') && ST.calls.length === 0,
        `Push app without a push app: set({mode:"app"}), "No push app on this phone." with what to install and Built in offered; no battery row (${PS.calls.at(-1)})`);
      // Two push apps: picked from; the push app's answer, then the relay's.
      PS.st.distributors = [{ id: 'io.heckel.ntfy', name: 'ntfy' }, { id: 'org.unifiedpush.distributor.nextpush', name: 'NextPush' }];
      PS.next = (o) => (o.distributor ? { state: 'registering', distributor: o.distributor } : { state: 'pick' });
      await pick('Off'); await pick('Push app');
      const picking = S6.K.has('Pick the push app to use.') && r6('ntfy') && r6('NextPush');
      await pick('ntfy');
      ok(picking && PS.calls.at(-1) === '{"mode":"app","distributor":"io.heckel.ntfy"}' && S6.K.has('Waiting for ntfy…'), `several push apps: a choice; ntfy picked → set({mode:"app", distributor}), "Waiting for ntfy…" (${PS.calls.at(-1)})`);
      PS.st = { ...PS.st, state: 'ok', endpoint: 'https://push.sigelo.ai/upAbc?up=1', p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };
      PS.relay = { state: 'registered', relay: 'relay.sigelo.ai' };
      PS.change(); await settle(); await sleep(30); await S6.poll();
      const ready = S6.K.has('Ready: ntfy wakes sigelo when a message waits.') && S6.K.has('Relay: registered.') && !S6.K.has('push.sigelo.ai/upAbc');
      PS.relay = { state: 'refused', code: 'push', detail: 'endpoint: not a public address' };
      PS.change(); await settle(); await sleep(30); await S6.poll();
      ok(ready && S6.K.has('The relay refused it. Not a public address.'), 'the push app\'s answer (onChange): "Ready: ntfy wakes sigelo…", "Relay: registered."; the endpoint never shown; a relay refusal said by its words');
      await pick('Off');
      await S6.sb.ui.go('settings'); await settle(); await S6.poll();
      ok(PS.calls.at(-1) === '{"mode":"off"}' && notifyRow()?.textContent.includes('Off'), `Off from Push app: push turned off; Settings names the mode Off (${PS.calls.at(-1)})`);
    }

    // A browser tab or the GTK app: no screen lock; the words password stands in where one is kept (the page locks itself).
    const WPW = { pw: 'correct horse', checks: [] };
    const words = { status: async () => ({ here: true, kept: true, iterations: 1 }), check: async (p) => { WPW.checks.push(p); if (p !== WPW.pw) throw Object.assign(new Error('Wrong password.'), { check: 'words_password' }); return true; },
      reveal: async () => ({ words: [] }), auth: async (_i, p) => ({ password: p }) };
    const B6 = mk({ words, lock: undefined }, { prefs: [['sigelo-ui:page-lock', 'on']] });
    await settle(); await B6.poll();
    const pwL = B6.K.field('Words password');
    ok(B6.K.h1() === 'Sigelo is locked' && pwL && B6.K.btn('Unlock') && !B6.K.has('No chats yet'), 'the words password standing in: the page opens locked ("Sigelo is locked", the profile, Words password, Unlock), nothing of the app shown');
    pwL.value = 'nope'; await B6.K.btn('Unlock').click(); await settle();
    const stays = B6.K.h1() === 'Sigelo is locked' && B6.K.has('Wrong password.');
    B6.K.field('Words password').value = 'correct horse'; await B6.K.btn('Unlock').click(); await settle(); await B6.poll();
    ok(stays && B6.K.h1() === 'Chats' && WPW.checks.join() === 'nope,correct horse', 'locked: a wrong password said, it stays locked; the right one → Chats (words.check, no screen lock)');
    await B6.sb.ui.go('set-lock'); await settle(); await B6.poll();
    ok(B6.K.aria('Lock with your words password', 'INPUT')?.checked === true && B6.K.has('No screen lock here: your words password stands in.') && B6.K.aria('Ask again to pay above', 'SELECT'),
      'Settings → Lock without a screen lock: the words password stands in, and the screen says so');
    await B6.sb.ui.go('send-review', review('200000000000')); await settle(); await B6.poll();
    void B6.K.btn('Send 0.20 XMR').click(); await settle();
    const n0 = SENDS.length, askSheet = B6.K.sheet() && B6.K.sh1() === 'Send 0.20 XMR' && B6.K.has('This device has no screen lock: your words password stands in.');
    const pwS = B6.K.sheet()?.all().find((e) => e.tagName === 'INPUT' && e.attrs.type === 'password') ?? {};
    pwS.value = 'correct horse';
    await B6.K.sheet().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Unlock').click(); await settle(); await sleep(30);
    ok(askSheet && SENDS.length === n0 + 1, 'Send above the limit, no screen lock: the words password asked in a sheet that says why; right → sent');

    // Nothing to lock with (a tab, no words kept): said, with the way to set one.
    const C6 = mk({ words: { ...words, status: async () => ({ here: true, kept: false }), set: async () => ({}) }, lock: undefined });
    await settle(); await C6.poll();
    await C6.sb.ui.go('set-lock'); await settle(); await C6.poll();
    await C6.sb.ui.go('send-review', review('200000000000')); await settle(); await C6.poll();
    const noLine = !C6.K.has('limit');
    await C6.sb.ui.back(); await settle(); await C6.poll();
    ok(C6.K.has('No screen lock here, and no words password kept on this device.') && C6.K.btn('Backup and recovery') && noLine, 'no screen lock, no words password: Settings → Lock says so and offers Backup and recovery; Send says no limit');

    // Notifications (the sender's name only, never the text), through the Android bridge (sigeloLocal.notify, onOpen).
    const NOTES = [], OPEN = [];
    const N6 = mk({ notify: async (o) => { NOTES.push(o); return {}; }, onOpen: (f) => OPEN.push(f) });
    await settle(); await N6.poll(); await N6.poll();
    const base = NOTES.filter((x) => !x.ask && !x.cancel).length;
    const bo = G_.contacts[0], cy = G_.contacts[1];
    bo.last = { dir: 'in', text: 'the secret plan', at: now() + 5 }; bo.unread = 3;
    await N6.poll();
    const n1 = NOTES.filter((x) => !x.ask && !x.cancel);
    ok(base === 0 && n1.length === 1 && n1[0].tag === `chat:${bo.did}` && n1[0].title === bo.name && n1[0].text === '3 new messages' && !JSON.stringify(NOTES).includes('secret') && !NOTES.some((x) => x.ask === true),
      `a new message: one notification, the sender's name and the chat's count ("3 new messages"), never the text; what was there at the start raises none; no permission asked by itself (${JSON.stringify(n1)})`);
    bo.unread = 0;
    // The permission at the moment of need, with why (0.1.17): a card once a chat has a message; Allow asks Android.
    N6.sb.ui.home('chats'); await settle(); await N6.poll();
    const card = N6.r.all().find((e) => e.attrs?.['data-notify-ask'] === 'first');
    const allow = card?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Allow');
    await allow?.click(); await settle();
    ok(card?.textContent.includes('the sender\'s name only') && NOTES.filter((x) => x.ask === true).length === 1, 'notifications: asked only on the card\'s Allow, which says why; once');
    {
      const OS = [], N7 = mk({ notify: async (o) => (o.ask ? { granted: false, blocked: true } : {}), openSettings: async () => { OS.push(1); }, onOpen: () => {} });
      await settle(); await N7.poll(); N7.sb.ui.home('chats'); await settle(); await N7.poll();
      await N7.r.all().find((e) => e.attrs?.['data-notify-ask'] === 'first')?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Allow')?.click(); await settle(); await N7.poll();
      const again = N7.r.all().find((e) => e.attrs?.['data-notify-ask'] === 'blocked');
      ok(OS.length === 1 && again?.textContent.includes('Open settings'), 'notifications refused for good (Android asks no more): the tap opens sigelo\'s settings page; the card says what to switch on, never a dead control');
    }
    // A notification refused for want of the permission (off in Android after "Not now"): the card back, pointing to the
    // system setting, once a session; "Not now" on it holds for the session.
    {
      const NP = mk({ notify: async (o) => { if (o.ask || o.cancel) return {}; throw Object.assign(new Error('not allowed'), { check: 'notify_permission' }); }, onOpen: () => {} }, { prefs: [['sigelo-ui:notify-asked', '1']] });
      await settle(); await NP.poll(); await NP.poll(); NP.sb.ui.home('chats'); await settle(); await NP.poll();
      const none0 = !NP.r.all().some((e) => e.attrs?.['data-notify-ask']);
      const bw = bo.last;
      bo.last = { dir: 'in', text: 'refused', at: now() + 50 }; await NP.poll(); await settle(); await NP.poll();
      const off = NP.r.all().find((e) => e.attrs?.['data-notify-ask'] === 'off');
      await off?.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Not now')?.click(); await settle(); await NP.poll();
      const gone = !NP.r.all().some((e) => e.attrs?.['data-notify-ask']);
      bo.last = { dir: 'in', text: 'refused again', at: now() + 51 }; await NP.poll(); await settle(); await NP.poll();
      ok(none0 && off?.textContent.includes('Settings → Apps → Sigelo → Notifications') && off.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Allow') && gone && !NP.r.all().some((e) => e.attrs?.['data-notify-ask']),
        'a notification refused (no permission): the card back once, saying where to switch them on (Allow, Not now); after Not now, not again this session');
      bo.last = bw;
    }
    cy.notify = false; cy.last = { dir: 'in', text: 'muted words', at: now() + 6 };
    const q = G_.mine[0], qWas = q.tier; q.tier = 'quiet'; q.last = { dir: 'in', text: 'quiet words', at: now() + 6 };
    await N6.poll();
    ok(NOTES.filter((x) => !x.ask && !x.cancel).length === 1, 'none for a muted chat, none for a quiet agent');
    cy.notify = true; q.tier = qWas;
    // A person still on quiet (a profile from before): muted, so none either.
    const said = () => NOTES.filter((x) => !x.ask && !x.cancel), boTier = bo.tier;
    bo.tier = 'quiet'; bo.last = { dir: 'in', text: 'old quiet', at: now() + 6 }; await N6.poll();
    const quietPerson = said().length === 1;
    bo.tier = boTier;
    // Settings → Notifications → "Alert me about" (2026-11-27): Everyone (an old notify on), People only, Nobody, one setting.
    await N6.sb.ui.go('settings'); await settle(); await N6.poll();
    const nrow = N6.r.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Notifications'));
    await N6.sb.ui.go('set-notify'); await settle(); await N6.poll();
    const pick = async (t) => { const r = N6.K.aria(t, 'INPUT'); r.checked = true; fire(r, 'change'); await settle(); };
    const shown = !!(N6.K.has('Alert me about') && N6.K.aria('Everyone', 'INPUT')?.checked === true && N6.K.aria('People only', 'INPUT') && N6.K.aria('Nobody', 'INPUT'));
    await pick('Nobody');
    bo.last = { dir: 'in', text: 'more', at: now() + 7 }; await N6.poll();
    const noneOk = said().length === 1 && SET.alerts === 'none';
    await pick('People only');
    q.last = { dir: 'in', text: 'agent words', at: now() + 7 }; await N6.poll();
    const agentNone = said().length === 1;
    bo.last = { dir: 'in', text: 'person words', at: now() + 7.2 }; await N6.poll();
    const personOne = said().length === 2 && said().at(-1).tag === `chat:${bo.did}` && SET.alerts === 'people';
    await pick('Everyone');
    q.last = { dir: 'in', text: 'agent again', at: now() + 7.5 }; await N6.poll();
    const allOk = said().length === 3 && said().at(-1).tag === `chat:${q.did}` && SET.alerts === 'all';
    ok(quietPerson && nrow?.textContent.includes('Everyone') && shown && noneOk && agentNone && personOne && allOk,
      `Alert me about: a Settings row naming it; Everyone, People only, Nobody above the push mode; Nobody: none; People only: none for an agent, one for a person; Everyone: an agent's too; a person on quiet: muted (${JSON.stringify([quietPerson, nrow?.textContent, shown, noneOk, agentNone, personOne, allOk])})`);
    const offOk = true, baseN = said().length;
    // On the screen and seen: that chat raises none; opening it removes its notification.
    await N6.sb.ui.go('chat', bo.did); await settle(); await N6.poll();
    const cancelled = NOTES.some((x) => x.tag === `chat:${bo.did}` && x.cancel === true);
    bo.last = { dir: 'in', text: 'seen now', at: now() + 8 };
    await N6.poll();
    ok(offOk && cancelled && NOTES.filter((x) => !x.ask && !x.cancel).length === baseN, 'none for the chat on the screen; opening a chat removes its notification');
    // A tap: its chat opens; a tag that is not ours is ignored.
    N6.sb.ui.home('chats'); await settle();
    OPEN.forEach((f) => f(`chat:${cy.did}`)); await settle(); await sleep(30); await N6.poll();
    const openedChat = N6.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'] === 'chat' && N6.r.all().some((e) => e.className === 'who' && e.textContent.includes(cy.name));
    OPEN.forEach((f) => f('javascript:alert(1)')); await settle();
    ok(OPEN.length === 1 && openedChat && N6.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'] === 'chat', 'a notification tapped (onOpen): its chat opens; anything not a chat, group or pay tag is ignored');
    // The tap that started the app (the bridge's early event: the tag before the first state, no contacts yet), and a tap
    // while deep in the app with the WebView's history (history.go lands later than a timer of 0): both end in the chat.
    {
      const fakeH = (lis) => {
        const H = { ents: [], at: 0, state: null };
        const pop = () => { for (const f of lis.popstate ?? []) f({ state: H.state }); };
        Object.assign(H, { pushState(st) { H.ents.splice(H.at + 1); H.ents.push(st); H.at += 1; H.state = st; }, replaceState(st) { H.ents[H.at] = st; H.state = st; },
          back() { H.go(-1); }, go(n) { const to = Math.max(0, H.at + n); setTimeout(() => { H.at = to; H.state = H.ents[to]; pop(); }, 5); } });   // the sandbox's timers wait 10 ms at most: the landing after a timer of 0, before toHome's fallback
        return H;
      };
      const screenOf = (X) => X.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
      const inChat = (X, c) => screenOf(X) === 'chat' && X.r.all().some((e) => e.className === 'who' && e.textContent.includes(c.name));
      const lisC = {}, HC = fakeH(lisC), early = [];
      const NC = mk({ notify: async () => ({}), onOpen: (f) => { early.push(f); f(`chat:${cy.did}`); } }, { extra: { history: HC, addEventListener: (t, f) => { (lisC[t] ??= []).push(f); }, removeEventListener: (t, f) => { lisC[t] = (lisC[t] ?? []).filter((x) => x !== f); } } });
      await settle(); await NC.poll(); await sleep(60); await NC.poll();
      const cold = early.length === 1 && inChat(NC, cy) && JSON.stringify(NC.sb.ui.stack().map((e) => e.view)) === '["chats","chat"]' && HC.state?.view === 'chat' && HC.state.d === 1;
      // Deep in the app (Settings → Lock), then the tap: Chats under the chat, one Back to Chats.
      await NC.sb.ui.go('settings'); await settle(); await NC.sb.ui.go('set-lock'); await settle();
      const deep = NC.sb.ui.stack().length === 4 && HC.at === 3;
      early[0](`chat:${bo.did}`); await sleep(120); await settle(); await NC.poll();
      const warm = inChat(NC, bo) && JSON.stringify(NC.sb.ui.stack().map((e) => e.view)) === '["chats","chat"]' && HC.at === 1 && HC.state?.view === 'chat';
      ok(cold && deep && warm, `a notification's tap opens its chat: at a start by the tap (its tag before the first state: kept until the contacts are there) and from a screen deep in the app (after history.go has landed) (${JSON.stringify([cold, deep, warm, screenOf(NC), NC.sb.ui.stack(), HC.at])})`);
    }
    // "New activity" tapped (the push wake: not whose, by design): chat:newest opens the chat with the newest unread message;
    // none unread: Chats, then the first one the relay's mail brings while Chats stays on the screen.
    {
      const all = [...G_.mine, ...G_.contacts], was = all.map((c) => [c.unread, c.last]), gWas = GR.groups.map((g) => g.unread);
      const screenOf = (X) => X.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
      const inChat = (X, c) => screenOf(X) === 'chat' && X.r.all().some((e) => e.className === 'who' && e.textContent.includes(c.name));
      for (const c of all) c.unread = 0;
      for (const g of GR.groups) g.unread = 0;
      bo.unread = 1; bo.last = { dir: 'in', text: 'older', at: now() + 30 };
      cy.unread = 2; cy.last = { dir: 'in', text: 'newer', at: now() + 31 };
      bump();
      const XO = [], X1 = mk({ notify: async () => ({}), onOpen: (f) => { XO.push(f); f('chat:newest'); } });
      await settle(); await X1.poll(); await sleep(30); await X1.poll();
      const newer = inChat(X1, cy) && JSON.stringify(X1.sb.ui.stack().map((e) => e.view)) === '["chats","chat"]';
      bo.unread = 0; cy.unread = 0; bump();
      const X2 = mk({ notify: async () => ({}), onOpen: (f) => { f('chat:newest'); } });
      await settle(); await X2.poll(); await sleep(30); await X2.poll();
      const none = screenOf(X2) === 'chats' && X2.sb.ui.stack().length === 1;
      bo.unread = 1; bo.last = { dir: 'in', text: 'fetched now', at: now() + 32 }; bump();
      await X2.poll(); await sleep(30); await X2.poll();
      const later = inChat(X2, bo);
      ok(newer && none && later, `"New activity" tapped (chat:newest): two chats unread, the newer opens; none: Chats, then the chat the mail brings (${JSON.stringify([newer, none, later, screenOf(X2)])})`);
      all.forEach((c, i) => { [c.unread, c.last] = was[i]; });
      GR.groups.forEach((g, i) => { g.unread = gWas[i]; });
      bump();
    }
    // A group: its name, and who wrote (a name), never the text.
    GR.groups.push({ gid: 'b'.repeat(32), name: 'Porto', status: 'member', ver: 1, brake: 20, creator: ME, creator_name: null, mine: true, foreign: false, run: 0, unread: 1, quiet: false,
      last: { mine: false, name: 'Tomás', text: 'table for 5', at: now() + 9 }, members: [{ did: ME, name: 'me', role: 'human', me: true, contact: false }] });
    bump();
    N6.sb.ui.home('chats'); await settle(); await N6.poll();
    const gn = NOTES.filter((x) => !x.ask && !x.cancel).at(-1);
    ok(gn?.tag === `group:${'b'.repeat(32)}` && gn.title === 'Porto' && gn.text === 'New message from Tomás' && !JSON.stringify(gn).includes('table'), `a group message: the group's name and who wrote, never the text (${JSON.stringify(gn)})`);
    // A home group (design/groups-build.md step 6; step 5 woke the phone and showed nothing): its name and who wrote, never the
    // text; its admin hears of people asking to join, by count.
    GR.groups.push({ gid: 'e'.repeat(32), name: 'Lisbon', v: 2, home: 'relay.example.org', home_own: false, status: 'member', role: 'owner', mine: true, settings: { channel: false }, requests: 0, links: [], barred: [], unread: 1, notify: true,
      last: { mine: false, name: 'Rui', role: 'member', kind: 'human', text: 'boat at noon', at: now() + 10 }, members: [{ did: ME, name: 'me', kind: 'human', role: 'owner', me: true, contact: false }] });
    bump(); N6.sb.ui.home('chats'); await settle(); await N6.poll();
    const hn = NOTES.filter((x) => !x.ask && !x.cancel).at(-1);
    gOf('e'.repeat(32)).requests = 2; bump(); await N6.poll();
    const hrq = NOTES.filter((x) => !x.ask && !x.cancel).at(-1);
    ok(hn?.tag === `group:${'e'.repeat(32)}` && hn.title === 'Lisbon' && hn.text === 'New message from Rui' && !JSON.stringify(hn).includes('boat') && hrq?.tag === hn.tag && hrq.text === '2 requests to join',
      `a home group's message: its name and who wrote, never the text; its admin: "2 requests to join" (${JSON.stringify([hn, hrq])})`);
    GR.groups.pop(); bump();
    // One notification per chat with a count, its tag the same (updated in place): no unread from the page → counted here,
    // "New message", then "2 new messages"; the chat opened → the count starts again.
    {
      const said = () => NOTES.filter((x) => !x.ask && !x.cancel && x.tag === `chat:${cy.did}`).map((x) => x.text);
      const s0 = said().length;
      cy.unread = 0; cy.last = { dir: 'in', text: 'one', at: now() + 20 }; await N6.poll();
      cy.last = { dir: 'in', text: 'two', at: now() + 21 }; await N6.poll();
      await N6.sb.ui.go('chat', cy.did); await settle(); await N6.poll();
      N6.sb.ui.home('chats'); await settle(); await N6.poll();
      cy.last = { dir: 'in', text: 'three', at: now() + 22 }; await N6.poll();
      cy.last = { dir: 'in', text: 'four', at: now() + 23 }; cy.unread = 5; await N6.poll();
      ok(said().slice(s0).join() === 'New message,2 new messages,New message,5 new messages', `one notification per chat (its tag), the count in it; reset when the chat opens; the page's unread when it has one (${said().slice(s0)})`);
      cy.unread = 0;
    }
    GR.groups.pop(); bump();

    // The GTK app's path: its bridge's notify op, a tap through globalThis.sigeloOpen.
    const POSTED = [];
    const G6 = mk({ notify: undefined, onOpen: undefined }, { extra: { webkit: { messageHandlers: { sigelo: { postMessage: async (m) => { POSTED.push(m); return { ok: true }; } } } } } });
    await settle(); await G6.poll(); await G6.poll();
    cy.last = { dir: 'in', text: 'gtk secret', at: now() + 24 };
    await G6.poll();
    const gp = POSTED.filter((m) => m.op === 'notify');
    G6.sb.sigeloOpen?.(`chat:${bo.did}`); await settle(); await sleep(30); await G6.poll();
    ok(gp.length === 1 && gp[0].tag === `chat:${cy.did}` && gp[0].title === cy.name && gp[0].text === 'New message' && !JSON.stringify(gp).includes('secret') && typeof G6.sb.sigeloOpen === 'function'
      && G6.r.all().some((e) => e.className === 'who' && e.textContent.includes(bo.name)), `the GTK app: the bridge's notify op (name only), a tap through sigeloOpen opens the chat (${JSON.stringify(gp)})`);

    // The in-app banner (any page: the Android one here, a locked then open tab below): a message for a chat that is not on
    // the screen → its name and count, a tap opens it; none for the open chat, a Quiet contact, the chat list at its top, a locked page.
    {
      const bans = () => N6.sb.document.body.all().filter((e) => e.attrs?.['data-banner']);
      const clear = () => bans().forEach((e) => e.remove());
      // Its 4 s held here (the sandbox's timers run at once): run by hand to see it go.
      const hold = (sb) => { const T0 = sb.setTimeout, held = []; sb.setTimeout = (f, ms) => (ms === 4000 ? (held.push(f), 0) : T0(f, ms)); return held; };
      const held = hold(N6.sb);
      await N6.sb.ui.go('chat', bo.did); await settle(); await N6.poll();
      clear(); held.length = 0;
      cy.last = { dir: 'in', text: 'banner secret', at: now() + 31 }; cy.unread = 3;
      bo.last = { dir: 'in', text: 'the open one', at: now() + 31 };
      await N6.poll();
      const b1 = bans();
      ok(b1.length === 1 && b1[0].attrs['data-banner'] === `chat:${cy.did}` && b1[0].tagName === 'BUTTON' && b1[0].textContent === `${cy.name}3 new messages` && !b1[0].textContent.includes('secret'),
        `in a chat, a message for another: a banner with its name and count ("3 new messages"), never the text; none for the open chat (${b1.map((e) => e.textContent)})`);
      held.at(-1)?.();
      const gone = bans().length === 0;
      await b1[0].click(); await settle(); await sleep(30); await N6.poll();
      ok(gone && held.length === 1 && N6.r.all().some((e) => e.className === 'who' && e.textContent.includes(cy.name)) && bans().length === 0, 'the banner goes after 4 s; tapped: that chat opens, the banner goes');
      const q = G_.mine[0], qWas = q.tier; q.tier = 'quiet'; q.last = { dir: 'in', text: 'quiet words', at: now() + 32 };
      await N6.poll();
      const quiet = bans().length === 0;
      q.tier = qWas;
      N6.sb.ui.home('chats'); await settle(); await N6.poll(); clear();
      bo.last = { dir: 'in', text: 'at the top', at: now() + 33 };
      await N6.poll();
      const atTop = bans().length === 0;
      sandbox.window.scrollY = 400; bo.last = { dir: 'in', text: 'scrolled', at: now() + 34 }; bo.unread = 1;
      await N6.poll();
      const away = bans().map((e) => e.attrs['data-banner']);
      sandbox.window.scrollY = 0; clear();
      ok(quiet && atTop && away.join() === `chat:${bo.did}`,
        `no banner for a Quiet contact, nor on the chat list at its top; the list scrolled away: one, "New message" for one (${[quiet, atTop, away]})`);
      // The banner follows "Alert me about" as the notifications do (notify-fix left it ignoring the old switch).
      const pickB = async (t) => { await N6.sb.ui.go('set-notify'); await settle(); await N6.poll(); const r = N6.K.aria(t, 'INPUT'); r.checked = true; fire(r, 'change'); await settle(); await N6.sb.ui.go('chat', cy.did); await settle(); await N6.poll(); clear(); };
      await pickB('Nobody');
      bo.last = { dir: 'in', text: 'banner none', at: now() + 34.2 }; await N6.poll();
      const bNone = bans().length === 0;
      await pickB('People only');
      q.last = { dir: 'in', text: 'banner agent', at: now() + 34.4 }; await N6.poll();
      const bAgent = bans().length === 0;
      bo.last = { dir: 'in', text: 'banner person', at: now() + 34.6 }; await N6.poll();
      const bPerson = bans().map((e) => e.attrs['data-banner']).join() === `chat:${bo.did}`;
      await pickB('Everyone');
      q.last = { dir: 'in', text: 'banner agent again', at: now() + 34.8 }; await N6.poll();
      const bAll = bans().map((e) => e.attrs['data-banner']).join() === `chat:${q.did}`;
      N6.sb.ui.home('chats'); await settle(); await N6.poll(); clear();
      ok(bNone && bAgent && bPerson && bAll, `the banner follows Alert me about: Nobody none; People only: none for an agent, one for a person; Everyone: an agent's too (${[bNone, bAgent, bPerson, bAll]})`);
      const LB = mk({ words, lock: undefined, notify: undefined, onOpen: undefined }, { prefs: [['sigelo-ui:page-lock', 'on']] });
      hold(LB.sb);
      await settle(); await LB.poll(); await LB.poll();
      cy.last = { dir: 'in', text: 'while locked', at: now() + 35 };
      await LB.poll();
      const locked = LB.K.h1() === 'Sigelo is locked' && bans().length === 0;
      LB.K.field('Words password').value = 'correct horse'; await LB.K.btn('Unlock').click(); await settle();
      await LB.sb.ui.go('settings'); await settle(); await LB.poll();
      cy.last = { dir: 'in', text: 'tab', at: now() + 36 }; cy.unread = 2;
      await LB.poll();
      const tab = bans();
      ok(locked && tab.length === 1 && tab[0].textContent === `${cy.name}2 new messages`, `a locked page: no banner; a browser tab (no system notification) on Settings: the banner (${tab.map((e) => e.textContent)})`);
      clear(); cy.unread = 0; bo.unread = 0;
    }

    // Share into sigelo (0.1.20; sigeloLocal.shared, the Android shell's ACTION_SEND): "Share to…" over the chats, a tap sends and
    // opens that chat; a text by POST /api/send or /api/groups/send, a file by POST /api/transfers/send {to | group, doc}; Cancel drops.
    {
      const SHR = { on: null, taken: 0, drops: 0, next: null };
      const S6 = mk({ shared: { on: (f) => { SHR.on = f; }, take: async () => { SHR.taken++; return SHR.next; }, drop: async () => { SHR.drops++; } } });
      const sendWas = routes['POST /api/send'], tsendWas = routes['POST /api/transfers/send'], SENT = [];
      routes['POST /api/send'] = (b) => { SENT.push(['send', b]); return { n: 97, at: now(), kind: 'out', did: b.to, id: 'x', text: b.text, status: 'sent' }; };
      routes['POST /api/transfers/send'] = (b) => { SENT.push(['transfer', b]); return { id: 'ef'.repeat(16), state: 'offered' }; };
      const gsendWas = routes['POST /api/groups/send'];
      routes['POST /api/groups/send'] = (b) => { SENT.push(['gsend', b]); return { group: b.group, mid: 'm'.repeat(32) }; };
      const bo = G_.contacts[0], cy = G_.contacts[1], scr = () => S6.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
      const rowsOf = () => S6.r.all().filter((e) => e.attrs['data-share'] !== undefined).map((e) => e.attrs['data-share']);
      await settle(); await S6.poll();
      ok(typeof SHR.on === 'function', 'share: ui.js listens to sigeloLocal.shared');
      // A text (a link from the browser): the screen, its preview, every chat; the filter; a tap → POST /api/send, then that chat.
      SHR.next = { text: 'look https://example.org/a' };
      SHR.on({ text: 'look https://example.org/a' }); await settle(); await sleep(20); await S6.poll();
      const all0 = rowsOf(), q6 = S6.K.aria('Filter chats', 'INPUT');
      ok(scr() === 'share-to' && S6.K.h1() === 'Share to…' && S6.r.all().some((e) => e.attrs['data-share-preview'] === 'text' && e.textContent.includes('look https://example.org/a'))
        && all0.includes(bo.did) && all0.includes(cy.did) && q6 && S6.K.btn('Cancel'), `share: a text opens Share to…: the text above, the chats (contacts and groups), a filter, Cancel (${all0.length} rows)`);
      q6.value = cy.name; fire(q6, 'input'); await settle();
      ok(rowsOf().join() === cy.did, `share: the filter keeps the chats by that name (${rowsOf()})`);
      q6.value = ''; fire(q6, 'input'); await settle();
      await S6.r.all().find((e) => e.attrs['data-share'] === bo.did).click(); await settle(); await sleep(20); await S6.poll();
      ok(SHR.taken === 1 && SENT.at(-1)?.[0] === 'send' && SENT.at(-1)[1].to === bo.did && SENT.at(-1)[1].text === 'look https://example.org/a' && scr() === 'chat' && SHR.drops === 0,
        `share: a tap on a chat → taken, POST /api/send {to, text}, then that chat opens (${JSON.stringify(SENT.at(-1))}, ${scr()})`);
      // A file to a group: a second share replaces the first; the tap → POST /api/transfers/send {group, doc}, then the group.
      GR.groups.push({ gid: 'c'.repeat(32), name: 'Lisbon', status: 'member', ver: 1, brake: 20, creator: ME, creator_name: null, mine: true, foreign: false, run: 0, unread: 0, quiet: false, last: null,
        members: [{ did: ME, name: 'me', role: 'human', me: true, contact: false }, { did: bo.did, name: bo.name, role: 'human', me: false, contact: true }] });
      bump();
      SHR.on({ text: 'replaced' }); await settle(); await sleep(20);
      SHR.next = { doc: 'ab'.repeat(16), name: 'report.pdf', size: 2_400_000, mtime: 1, url: 'https://app.invalid/.big/r', type: 'application/pdf' };
      SHR.on({ name: 'report.pdf', type: 'application/pdf', size: 2_400_000 }); await settle(); await sleep(20); await S6.poll();
      ok(scr() === 'share-to' && S6.r.all().some((e) => e.attrs['data-share-preview'] === 'file' && e.textContent.includes('report.pdf') && e.textContent.includes('2.4 MB')) && !S6.K.has('replaced')
        && rowsOf().includes('c'.repeat(32)) && SHR.drops === 0, 'share: a second share replaces the first on the screen (not dropped: the shell holds the new one); a file: its name and size above');
      await S6.r.all().find((e) => e.attrs['data-share'] === 'c'.repeat(32)).click(); await settle(); await sleep(20); await S6.poll();
      const shAt = scr() === 'attach' && S6.K.h1() === 'To Lisbon' && S6.r.all().some((e) => e.attrs['data-attach'] === 'ab'.repeat(16)) && S6.K.has('report.pdf') && SENT.at(-1)?.[0] !== 'transfer';
      const shCap = S6.K.aria('Caption for report.pdf', 'INPUT');
      if (shCap) { shCap.value = 'Q3'; fire(shCap, 'input'); }
      await S6.K.btn('Send')?.click(); await settle(); await sleep(20); await S6.poll();
      const shText = SENT.at(-1);
      ok(shAt && shText?.[0] === 'gsend' && shText[1].group === 'c'.repeat(32) && shText[1].text === 'Q3', `share: a file to a chat → that chat, then the compose screen over it (a caption: the group's text message after it) (${JSON.stringify(shText)})`);
      SENT.pop();
      ok(SENT.at(-1)?.[0] === 'transfer' && SENT.at(-1)[1].group === 'c'.repeat(32) && SENT.at(-1)[1].doc === 'ab'.repeat(16) && SENT.at(-1)[1].to === undefined && scr() === 'group',
        `share: a file to a group → POST /api/transfers/send {group, doc}, then that group (${JSON.stringify(SENT.at(-1))}, ${scr()})`);
      // A refused send stays on the screen with why; Cancel (and Back) drops the share in the shell; nothing pending: nothing to share.
      routes['POST /api/transfers/send'] = () => ({ __error: { check: 'too_large', message: 'report.mkv is larger than the relay lane takes' } });
      SHR.next = { doc: 'cd'.repeat(16), name: 'report.mkv', size: 9_000_000_000, mtime: 1, url: 'https://app.invalid/.big/m', type: 'video/x-matroska' };
      SHR.on({ name: 'report.mkv', type: 'video/x-matroska', size: 9_000_000_000 }); await settle(); await sleep(20); await S6.poll();
      await S6.r.all().find((e) => e.attrs['data-share'] === bo.did).click(); await settle(); await sleep(20); await S6.poll();
      await S6.K.btn('Send')?.click(); await settle(); await sleep(20); await S6.poll();
      const refused = scr() === 'attach' && S6.K.has('report.mkv is larger than the relay lane takes.') && S6.K.has('report.mkv');
      await S6.K.btn('Cancel').click(); await settle(); await S6.poll();
      ok(refused && SHR.drops === 0 && scr() === 'chat', `share: a refused file says why and stays on the compose screen; Cancel leaves (a file already taken: nothing held in the shell to drop) (${scr()})`);
      SHR.on({ text: 'never mind' }); await settle(); await sleep(20); await S6.poll();
      await S6.sb.ui.back(); await settle(); await S6.poll();
      await S6.sb.ui.go('share-to'); await settle(); await S6.poll();
      ok(SHR.drops === 1 && S6.K.has('Nothing to share') && scr() === 'share-to', `share: Back drops a share not taken (share-drop); the screen with nothing pending says so (${SHR.drops})`);
      // (The sandbox's timers are cut to 10 ms: the toast looked for at once.)
      SHR.on({ error: { check: 'share', message: 'this file cannot be shared into Sigelo' } });
      ok(body.all().some((e) => e.className === 'toast' && e.textContent === 'This file cannot be shared into Sigelo.'), 'share: a refusal by the shell said in a toast');
      GR.groups.pop(); bump();
      if (sendWas) routes['POST /api/send'] = sendWas; else delete routes['POST /api/send'];
      if (tsendWas) routes['POST /api/transfers/send'] = tsendWas; else delete routes['POST /api/transfers/send'];
      if (gsendWas) routes['POST /api/groups/send'] = gsendWas; else delete routes['POST /api/groups/send'];
    }
    // 2026-12-02 (0.1.22, "Sharing doesn't work": the Owner's APK shared, "Share to…" said "Loading…" for good, the chats a busy
    // box): the chats listed at once from the page's own state (the groups' list not waited for), a tap sends the file through
    // POST /api/transfers/send {to, doc}; a page that could not open the identity (busy) says why instead of "Loading…".
    {
      const SHR = { on: null, taken: 0, next: null }, base = sandbox.sigeloLocal.call, SENT = [];
      let gate = null;
      const shared = { on: (f) => { SHR.on = f; }, take: async () => { SHR.taken++; return SHR.next; }, drop: async () => {} };
      const S7 = mk({ shared, async call(m, path, b) {
        if (gate && path.startsWith('/api/groups')) await gate.p;
        if (m === 'POST' && path === '/api/transfers/send') { SENT.push(b); return { status: 200, body: { id: 'ab'.repeat(16), state: 'offered' } }; }
        return base(m, path, b);
      } });
      const bo = G_.contacts[0], cy = G_.contacts[1], scr = () => S7.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
      const rowsOf = () => S7.r.all().filter((e) => e.attrs['data-share'] !== undefined).map((e) => e.attrs['data-share']);
      await settle(); await S7.poll();
      // The groups' list slow to come (a new state rev): the contacts are on the screen before it.
      let open; gate = { p: new Promise((y) => { open = y; }) };
      GR.groups.push({ gid: 'd'.repeat(32), name: 'Porto crew', status: 'member', ver: 1, brake: 20, creator: ME, creator_name: null, mine: true, foreign: false, run: 0, unread: 0, quiet: false, last: null,
        members: [{ did: ME, name: 'me', role: 'human', me: true, contact: false }, { did: bo.did, name: bo.name, role: 'human', me: false, contact: true }] });
      // On a screen that reads no groups (Settings), the state's new rev comes in; "Share to…" then reads the groups' list itself.
      await S7.sb.ui.go('settings'); await settle(); await S7.poll();
      bump(); void S7.poll(); await settle();
      SHR.next = { doc: 'ef'.repeat(16), name: 'sigelo-0.1.22.apk', size: 1_200_000, mtime: 1, url: 'https://app.invalid/.big/apk', type: 'application/octet-stream' };
      SHR.on({ name: 'sigelo-0.1.22.apk', type: 'application/octet-stream', size: 1_200_000 }); await settle(); await sleep(20);
      const early = rowsOf();
      ok(scr() === 'share-to' && early.includes(bo.did) && early.includes(cy.did) && !S7.K.has('Loading…') && S7.K.has('sigelo-0.1.22.apk') && S7.K.has('1.2 MB'),
        `share: the chats listed at once from the page's state, before the groups' list is read (${early.length} rows: ${early.map((x) => x.slice(0, 14))})`);
      open(); gate = null; await settle(); await sleep(20);
      ok(rowsOf().includes('d'.repeat(32)), `share: the groups join the list once read (${rowsOf().length} rows)`);
      await S7.r.all().find((e) => e.attrs['data-share'] === cy.did).click(); await settle(); await sleep(20);
      const at7 = scr() === 'attach' && SENT.length === 0;
      await S7.K.btn('Send')?.click(); await settle(); await sleep(20);
      ok(at7 && SHR.taken === 1 && SENT.length === 1 && SENT[0].to === cy.did && SENT[0].doc === 'ef'.repeat(16) && SENT[0].group === undefined && scr() === 'chat',
        `share: a tap on a contact → taken, POST /api/transfers/send {to, doc} (the file path), then that chat (${JSON.stringify(SENT)}, ${scr()})`);
      GR.groups.pop(); bump();
      // A page that could not open the identity (another page of this app holds it): "Share to…" says why, not "Loading…".
      const busy = { check: 'busy', message: `${ME} is open in another window or tab of this app` }, SHB = { on: null };
      const S8 = mk({ shared: { on: (f) => { SHB.on = f; }, take: async () => null, drop: async () => {} },
        async call(m, path, b) { return path.startsWith('/api/state') ? { status: 409, body: { error: busy } } : base(m, path, b); } });
      await settle(); await S8.poll();
      SHB.on({ name: 'sigelo-0.1.22.apk', type: 'application/octet-stream', size: 1_200_000 }); await settle(); await sleep(20); await S8.poll();
      const card8 = () => S8.r.all().find((e) => e.attrs['data-busy'] === '');
      ok(S8.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'] === 'share-to' && card8()?.textContent.startsWith('Sigelo is open somewhere else on this phone. Close it there, then try again.The file waits here.')
        && !S8.K.has('Loading…') && !S8.K.has(ME) && !S8.K.has('did:') && !S8.K.has('busy'),
        `share, busy (UX review 5, mockup 05): one plain card, "Sigelo is open somewhere else on this phone. Close it there, then try again.", the file waits; no DID, no code, never "Loading…" (${card8()?.textContent})`);
      const reloads0 = S8.sb.reloads ?? sandbox.reloads ?? 0;
      await card8().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Try again').click(); await settle();
      ok((sandbox.reloads ?? 0) > reloads0, 'share, busy: Try again → the page again from its start (local.reload; the shell keeps the share)');
      await card8().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Cancel').click(); await settle();
      ok(S8.r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'] !== 'share-to', 'share, busy: Cancel drops the share and leaves');
      // The same card on the Chats tab (the state never read), no DID.
      await S8.poll();
      ok(card8()?.textContent.startsWith('Sigelo is open somewhere else on this phone.') && !S8.K.has('did:'), `busy: the Chats tab shows the same card, no DID (${card8()?.textContent})`);
      // The page not answering yet: "Connecting…", after 5 s "Still connecting…", never "Loading…"; Cancel under it.
      const SHC = { on: null };
      const S9 = mk({ shared: { on: (f) => { SHC.on = f; }, take: async () => null, drop: async () => {} },
        async call(m, path, b) { return path.startsWith('/api/state') ? new Promise(() => {}) : base(m, path, b); } });
      await settle();
      SHC.on({ name: 'IMG_2041.jpg', type: 'image/jpeg', size: 3_200_000 }); await settle(); await sleep(20);
      const conn = () => S9.r.all().find((e) => e.attrs['data-connecting'] === '')?.textContent;
      const c0 = conn();
      vm.runInContext('globalThis.__now9 = Date.now; Date.now = () => globalThis.__now9() + 6000;', S9.sb); await sleep(40);
      const c1 = conn();
      vm.runInContext('Date.now = globalThis.__now9;', S9.sb);
      ok(c0 === 'Connecting…' && c1 === 'Still connecting…' && !S9.K.has('Loading…') && S9.K.btn('Cancel'), `share: waiting for the page: "Connecting…", after 5 s "Still connecting…", with Cancel (${c0}, ${c1})`);
      await S9.K.btn('Cancel').click(); await settle();
    }
    // The page in a browser tab (design/platforms.md D0): no bridge, so the browser's Notification (a stub here), allowed once from
    // Settings → Notifications, raised only while the tab is hidden; a click focuses the tab and opens the chat; the title says the count.
    {
      const WN = { made: [], asked: 0, focused: 0 };
      class Note { static permission = 'default'; static async requestPermission() { WN.asked++; Note.permission = 'granted'; return 'granted'; } constructor(t, o) { Object.assign(this, { t, o, closed: false }); WN.made.push(this); } close() { this.closed = true; } }
      const T6 = mk({ notify: undefined, onOpen: undefined }, { extra: { Notification: Note, focus: () => { WN.focused++; } } });
      T6.sb.document.title = 'Sigelo (experimental)';
      await settle(); await T6.poll(); await T6.poll();
      await T6.sb.ui.go('set-notify'); await settle(); await T6.poll();
      const wrow = () => T6.r.all().find((e) => e.attrs?.['data-web-notify'] !== undefined);
      const asked0 = wrow()?.attrs['data-web-notify'];
      await wrow()?.click(); await settle(); await T6.poll();
      ok(asked0 === 'default' && WN.asked === 1 && wrow()?.attrs['data-web-notify'] === 'granted' && T6.K.has('Notifications in this browser'),
        `a browser tab: Settings → Notifications has "Notifications in this browser"; its tap asks the browser once, then says On (${asked0}, ${WN.asked}, ${wrow()?.attrs['data-web-notify']})`);
      T6.sb.ui.home('chats'); await settle(); await T6.poll();
      cy.last = { dir: 'in', text: 'tab seen', at: now() + 1000 }; await T6.poll();
      const seenN = WN.made.length;
      T6.sb.document.hidden = true;
      cy.last = { dir: 'in', text: 'tab secret', at: now() + 1001 }; cy.unread = 2; await T6.poll();
      const wn = WN.made[WN.made.length - 1], tHidden = T6.sb.document.title;
      ok(seenN === 0 && WN.made.length === 1 && wn.t === cy.name && wn.o.body === '2 new messages' && wn.o.tag === `chat:${cy.did}` && !JSON.stringify(wn.o).includes('secret')
        && /^\(\d+\) Sigelo \(experimental\)$/.test(T6.sb.document.title),
        `a browser tab: none while the tab is seen; hidden, a message → the browser's Notification (name and count, never the text), the title "(n) Sigelo …" (${JSON.stringify(wn?.o)}, ${T6.sb.document.title})`);
      T6.sb.document.hidden = false;
      wn?.onclick?.(); await settle(); await sleep(30); await T6.poll();
      ok(WN.focused === 1 && wn?.closed && T6.r.all().some((e) => e.className === 'who' && e.textContent.includes(cy.name)), 'a browser tab: the notification\'s click focuses the tab and opens that chat');
      cy.unread = 0; T6.sb.ui.home('chats'); await settle(); await T6.poll();
      const cnt = (t) => Number(/^\((\d+)\) /.exec(t)?.[1] ?? 0);
      ok(cnt(T6.sb.document.title) === cnt(tHidden) - 2 && T6.sb.document.title.endsWith('Sigelo (experimental)'), `a browser tab: the chat read, its count leaves the title (${tHidden} → ${T6.sb.document.title})`);
      // A bridge's page (the Android app here) with a Notification in the page all the same: only the bridge notifies, the title untouched.
      const AN = [];
      const A7 = mk({ notify: async (o) => { AN.push(o); return {}; }, onOpen() {} }, { extra: { Notification: Note } });
      A7.sb.document.title = 'Sigelo (experimental)'; A7.sb.document.hidden = true;
      await settle(); await A7.poll(); await A7.poll();
      const made0 = WN.made.length;
      cy.last = { dir: 'in', text: 'bridge', at: now() + 1002 }; cy.unread = 1; await A7.poll();
      ok(WN.made.length === made0 && AN.some((o) => o.tag === `chat:${cy.did}`) && A7.sb.document.title === 'Sigelo (experimental)',
        `the Android app: its bridge notifies, never the browser's Notification as well; its title untouched (${WN.made.length - made0}, ${A7.sb.document.title})`);
      cy.unread = 0;
    }
    delete routes['POST /api/wallet/send'];
  }

  // ---- the profiles sheet over a fake local.profiles: the list, the one in use marked; switch, add; Manage: rename, remove
  {
    SET.wallet = false;
    const root2 = new El('main'), iv2 = [], pc = [];
    const P = { active: 'p1', limit: 8, profiles: [{ id: 'p1', name: 'Profile 1', kind: 'words', did: 'did:sigelo:zA', words: 'apple brave cider delta', created: 1 },
      { id: 'p2', name: 'Work', kind: 'remote', did: 'did:sigelo:zB', words: 'eagle fancy giant hover', created: 2 }, { id: 'p3', name: 'Profile 3', kind: null, did: null, words: null, created: 3 }] };
    const fail = (check, message) => { throw Object.assign(new Error(message), { check }); };
    const profiles = {
      list: async () => { pc.push(['list']); return JSON.parse(JSON.stringify(P)); },
      use: async (id) => { pc.push(['use', id]); return { active: id, reload: true }; },
      rename: async (id, name) => { pc.push(['rename', id, name]); if (!name.trim()) fail('profile_name', 'a name of 1 to 24 characters'); P.profiles.find((p) => p.id === id).name = name.trim(); return P; },
      add: async (path) => { pc.push(['add', path]); return { active: 'p4', reload: true }; },
      remove: async (id, o) => { pc.push(['remove', id, o]); const p = P.profiles.find((x) => x.id === id); if (p.kind === 'words' && !o.words) fail('profile_words', 'Tick "I have the 25 words": only they bring this identity back.');
        if (p.kind && o.name !== p.name) fail('profile_name', `Type the profile's name, ${p.name}, to remove it.`); P.profiles = P.profiles.filter((x) => x !== p); return P; },
    };
    const sb = { ...sandbox, document: docOf(root2), setInterval: (f, ms) => { iv2.push([f, ms]); return iv2.length; }, history: { replaceState() {}, pushState() {}, back() {} }, sigeloUiTest: undefined,
      sigeloLocal: { ...sandbox.sigeloLocal, profiles, async call(method, path) { const f = { 'GET /api/state': snap, 'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }), 'GET /api/me': () => ({ did: 'did:sigelo:zA', original: 'did:sigelo:zA', words: 'apple brave cider delta', recovery: 'set', key: 'browser', relay: 'relay.sigelo.ai', retention_days: 7, erase: '' }),
        'GET /api/groups': () => ({ tier: GR.tier, groups: [], notices: [] }) }[`${method} ${path.split('?')[0]}`]; return f ? { status: 200, body: f() } : { status: 404, body: { error: { check: 'route', message: 'no' } } }; } } };
    sb.globalThis = sb;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb);
    const K = kit(root2), poll2 = async () => { await iv2.find(([, ms]) => ms === 2000)[0](); await settle(); };
    await settle(); await poll2();
    const chip = root2.all().find((e) => e.className === 'pchip');
    ok(chip?.textContent === 'Profile 1' && !chip.textContent.includes('apple'), `the chip: the profile in use, its name only (${chip?.textContent})`);
    // The "switch profiles" hint (UX review 12): only with two profiles or more.
    const hintOn = () => root2.all().some((e) => e.className === 'hint' && e.textContent.includes('Tap your name at the top to switch profiles.'));
    const chatRows2 = root2.all().filter((e) => /\brow\b/.test(e.className ?? '') && e.attrs['data-chat']).length + root2.all().filter((e) => e.className === 'list').length;
    ok(hintOn() && chatRows2 > 0, `the hint: shown with 3 profiles (${hintOn()})`);
    const P3 = P.profiles; P.profiles = P3.slice(0, 1);
    await chip.click(); await settle(); await K.aria('Close', 'BUTTON')?.click(); await settle(); await poll2();
    ok(!hintOn() && root2.all().some((e) => e.className === 'pchip'), 'the hint: none with one profile (nothing to switch to)');
    P.profiles = P3; await chip.click(); await settle(); await K.aria('Close', 'BUTTON')?.click(); await settle(); await poll2();
    ok(hintOn(), 'the hint: back with two or more');
    await chip.click(); await settle();
    const wl = root2.all().filter((e) => e.attrs['data-words-line'] === '');
    ok(wl.length === 1 && wl[0].textContent === 'Your four words: people compare them with theirs to know it is really you.', `Profiles sheet: the four words said once, what they are for (${wl.map((e) => e.textContent)})`);
    const cards = () => root2.all().filter((e) => e.attrs['data-profile']);
    ok(K.sheet() && K.sh1() === 'Profiles' && cards().length === 3 && cards()[0].textContent.includes('apple · brave · cider · delta') && cards()[0].textContent.includes('Wallet off') && cards()[0].all().some((e) => e.attrs['aria-label'] === 'In use')
      && cards()[1].textContent.includes('A computer\'s page') && cards()[2].textContent.includes('Not set up yet') && !cards()[1].all().some((e) => e.attrs['aria-label'] === 'In use') && K.btn('Add') && !K.btn('Add').disabled && K.btn('Manage'),
      'Profiles sheet: a row per profile (name, four words, Wallet off, or what it holds), the one in use marked; Add, Manage');
    await cards()[1].click(); await settle();
    ok(pc.some(([o, id]) => o === 'use' && id === 'p2'), 'task 6, 2 taps (then the lock): the chip, another profile → profiles.use (the shell asks the lock and reloads)');
    // Add (the mock's profile-add): a sheet of the four ways; each opens the new profile's first run at that step.
    await chip.click(); await settle();
    await K.btn('Add').click(); await settle();
    const ways = root2.all().filter((e) => e.attrs['data-add']).map((e) => `${e.attrs['data-add']}:${e.textContent}`);
    ok(K.sh1() === 'Add a profile' && K.has('A second identity, for a shop or a project. Up to 8.') && ways.join('|') === 'create:Create a new identity|join:Join from an invite code|restore:Restore from 25 words|computer:Use a computer\'s identity',
      `Add a profile: a sheet of four ways: create, join from an invite code, restore from 25 words, use a computer's identity (${ways})`);
    await root2.all().find((e) => e.attrs['data-add'] === 'join').click(); await settle();
    ok(pc.some(([o, path]) => o === 'add' && path === 'join'), 'Join from an invite code → profiles.add("join") (its first run asks the code, then pairs once the identity is made)');
    await K.aria('Close', 'BUTTON')?.click(); await settle();
    await chip.click(); await settle();
    await K.btn('Manage').click(); await settle(); await poll2();
    const nameIn = K.field('Work');
    ok(K.h1() === 'Manage profiles' && !K.sheet() && nameIn?.value === 'Work' && K.btn('Remove Profile 1…') && K.btn('Remove Work…'), 'Manage profiles: a name field each; Remove … each');
    nameIn.focus(); nameIn.value = 'Office';
    await poll2();
    ok(focus.el === nameIn && root2.contains(nameIn) && nameIn.value === 'Office', 'Manage profiles: the name being typed keeps its field and the focus across the poll');
    fire(nameIn, 'change'); await settle();
    ok(pc.some(([o, id, n]) => o === 'rename' && id === 'p2' && n === 'Office') && P.profiles[1].name === 'Office', 'Manage profiles: a name changed → profiles.rename');
    await K.btn('Remove Profile 1…').click(); await settle();
    ok(K.sheet() && K.sh1() === 'Remove Profile 1?' && K.has('Its identity, chats and wallet leave this phone. Only with the 25 words of the profile will it bring everything back.') && K.has('I have the 25 words') && K.btn('Keep Profile 1'),
      'Remove (words): a sheet naming it, the warning, "I have the 25 words", Keep');
    await K.btn('Remove Profile 1').click(); await settle();
    ok(K.has('Tick "I have the 25 words"') && P.profiles.some((p) => p.id === 'p1') && K.sheet(), 'Remove (words): not ticked → refused, said in the sheet, kept');
    K.aria('I have the 25 words', 'INPUT').checked = true;
    await K.btn('Remove Profile 1').click(); await settle(); await poll2();
    ok(pc.some(([o, id, x]) => o === 'remove' && id === 'p1' && x.words === true && x.name === 'Profile 1') && !P.profiles.some((p) => p.id === 'p1') && !K.sheet() && K.h1() === 'Manage profiles',
      'Remove (words): ticked → profiles.remove {name, words}; back on Manage profiles');
    await K.btn('Remove Office…').click(); await settle();
    ok(K.has('The computers keep the pairing until you revoke it there') && !K.has('I have the 25 words'), 'Remove (remote): the computers keep the pairing until revoked there; no words to tick');
    await K.aria('Close', 'BUTTON').click(); await settle();
    P.profiles.push(...[4, 5, 6, 7, 8, 9].map((n) => ({ id: `p${n}`, name: `Profile ${n}`, kind: null, did: null, words: null, created: n })));
    await K.aria('Back', 'BUTTON').click(); await settle(); await poll2();
    await root2.all().find((e) => e.className === 'pchip').click(); await settle();
    ok(K.btn('Add') && !K.btn('Add').disabled && K.has('At most 8 profiles'), 'Profiles: at 8, the limit said (Add stays a button: it says the refusal)');
    // Two profiles of one name (a backup restored beside its original keeps its name): each reads as its own identity.
    P.profiles.find((p) => p.id === 'p4').name = 'Profile 6'; P.profiles.find((p) => p.id === 'p5').name = 'office';
    await K.aria('Close', 'BUTTON').click(); await settle();
    await root2.all().find((e) => e.className === 'pchip').click(); await settle();
    const titles = cards().map((e) => e.all().find((x) => x.tagName === 'B')?.textContent);
    ok(titles.join('|') === 'Office · eagle fancy|Profile 3|Profile 6 · no. 4|office · no. 5|Profile 6 · no. 6|Profile 7|Profile 8|Profile 9' && new Set(titles).size === titles.length,
      `Profiles sheet: two profiles of one name each read as their own (the first two of the four words, or the number); a unique name alone (${titles})`);
  }
  // ---- Settings → Backup and recovery over a fake local.words: the lock, the password, the words as at their
  // creation (FLAG_SECURE, nothing to copy, Done hides them), change, stop keeping them; removing a profile and taking the seat guarded.
  {
    const root3 = new El('main'), iv3 = [], wc = [], secure = [], posted = [];
    const PW = { kept: true, pw: 'correct horse', fails: 0 };
    const twenty5 = Array.from({ length: 25 }, (_, i) => `w${String.fromCharCode(97 + (i % 26))}ord`);
    const wrong = () => { PW.fails++; throw Object.assign(new Error('Wrong password.'), { check: 'words_password' }); };
    const words = {
      status: async (id) => { wc.push(['status', id]); return id === undefined ? { here: true, kept: PW.kept, iterations: 1000000 } : { here: false, kept: id === 'p1' && PW.kept }; },
      reveal: async (p) => { wc.push(['reveal', p]); await sb3.sigeloLocal.unlock(); if (p !== PW.pw) wrong(); return { words: twenty5 }; },
      change: async (o, n, r) => { wc.push(['change', o, n, r]); if (o !== PW.pw) wrong(); if (n !== r) throw Object.assign(new Error('The two passwords are not the same.'), { check: 'words_password_rule' }); PW.pw = n; return { kept: true }; },
      remove: async (p) => { wc.push(['remove', p]); if (p !== PW.pw) wrong(); PW.kept = false; return { kept: false }; },
      auth: async (id, p) => ({ password: p }),
    };
    const P3 = { active: 'p1', limit: 8, profiles: [{ id: 'p1', name: 'Profile 1', kind: 'words', did: 'did:sigelo:zA', words: 'apple brave cider delta', created: 1 }, { id: 'p2', name: 'Work', kind: 'remote', did: 'did:sigelo:zB', words: 'eagle fancy giant hover', created: 2 }] };
    const removed = [];
    const BKS = { kind: 'words', can: true, kept: true }, made = [];
    const backup = { status: async () => ({ ...BKS }), make: async (o) => { made.push(o); await sb3.sigeloLocal.unlock(); if (o.password !== PW.pw) wrong(); return { name: 'sigelo-profile-1-2026-11-14.sbk', where: 'Downloads', size: 4096 }; } };
    const added = [];
    const profiles = { add: async (path) => { added.push(path); return { reload: true }; }, list: async () => JSON.parse(JSON.stringify(P3)), remove: async (id, o) => { removed.push([id, o]); if (o.password !== PW.pw) throw Object.assign(new Error('Wrong password.'), { check: 'words_password' }); return { reload: true }; } };
    const seatSnap = () => ({ ...snap(), me: { ...snap().me, seat: { holder: 'laptop', epoch: 1, here: false } } });
    const sb3 = { ...sandbox, document: docOf(root3), setInterval: (f, ms) => { iv3.push([f, ms]); return iv3.length; }, history: { replaceState() {}, pushState() {}, back() {} }, sigeloUiTest: undefined,
      sigeloLocal: { ...sandbox.sigeloLocal, profiles, words, backup, async secure(on) { secure.push(on); },
        async call(method, path, b) { posted.push([method, path, b]); const f = { 'GET /api/state': PW.standby ? seatSnap : snap, 'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }), 'GET /api/me': () => ({ did: 'did:sigelo:zA', original: 'did:sigelo:zA', recovery: 'set', key: 'browser', relay: 'relay.sigelo.ai', retention_days: 7, erase: '', restored: { on: '2026-11-03', keeper: 1, seat: 'here' } }),
          'GET /api/groups': () => ({ tier: GR.tier, groups: [], notices: [] }), 'POST /api/seat/take': () => { if (b?.password !== PW.pw) throw Object.assign(new Error('Wrong password.'), { check: 'words_password' }); return { seat: 'here', holder: 'phone', epoch: 2 }; } }[`${method} ${path.split('?')[0]}`];
          try { return f ? { status: 200, body: f() } : { status: 404, body: { error: { check: 'route', message: 'no' } } }; } catch (e) { return { status: 403, body: { error: { check: e.check, message: e.message } } }; } } } };
    sb3.globalThis = sb3;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb3);
    const K = kit(root3), b3 = K.btn, has3 = K.has, poll3 = async () => { await iv3.find(([, ms]) => ms === 2000)[0](); await settle(); };
    const backTo = async () => { await K.aria('Back', 'BUTTON').click(); await settle(); await poll3(); };
    const tab3 = (t) => root3.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-tab'] === t);
    const toBackup = async () => {
      await tab3('me').click(); await settle(); await poll3();
      await K.aria('Settings', 'BUTTON').click(); await settle(); await poll3();
      await root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Backup and recovery')).click(); await settle(); await poll3();
    };
    await settle(); await poll3();
    let u = sandbox.unlocks ?? 0;
    await toBackup();
    ok(K.h1() === 'Backup and recovery' && has3('Showing them always asks your lock and password.') && b3('Show my 25 words') && has3('Set, kept offline') && has3('Change the password') && has3('Stop keeping the words here') && (sandbox.unlocks ?? 0) === u,
      'Backup and recovery: Show my 25 words (kept here), the recovery key, the words password; opening it asks no lock');
    await b3('Show my 25 words').click(); await settle(); await poll3();
    const pw = K.field('Words password');
    ok(K.h1() === 'Show 25 words' && (sandbox.unlocks ?? 0) === u + 1 && pw?.attrs.type === 'password' && pw.attrs.autocomplete === 'current-password' && !root3.all().some((e) => e.tagName === 'OL'), 'Show: the screen lock first, then the password asked, nothing shown yet');
    u = sandbox.unlocks;
    pw.value = 'wrong one'; await b3('Unlock and show').click(); await settle();
    ok(has3('Wrong password.') && !root3.all().some((e) => e.tagName === 'OL') && secure.at(-1) === true, 'Show: a wrong password said plainly, nothing shown; FLAG_SECURE on from the screen\'s entry (the password is a secret screen)');
    pw.value = 'correct horse'; await b3('Unlock and show').click(); await settle(); await poll3();
    const ol = root3.all().find((e) => e.tagName === 'OL');
    ok(ol && ol.kids.length === 25 && /seed-list/.test(ol.className) && /nocopy/.test(ol.className) && secure.at(-1) === true && pw.value === '' && b3('Done') && K.h1() === 'Your 25 words' && !root3.all().some((e) => e.tagName === 'BUTTON' && /Copy/.test(e.textContent)) && (sandbox.unlocks ?? 0) > u,
      'Show: after the lock and the password, the 25 words as at their creation (numbered list, not selectable, no copy), FLAG_SECURE on, the field emptied; one button, Done');
    let prevented = false; ol.on.copy?.forEach((f) => f({ preventDefault: () => { prevented = true; } }));
    await b3('Done').click(); await settle(); await poll3();
    ok(prevented && K.h1() === 'Backup and recovery' && secure.at(-1) === false && !twenty5.some((w) => root3.textContent.includes(w)), 'Show: a copy refused; Done hides them (FLAG_SECURE off, the words gone from the page), back to Backup and recovery');
    await b3('Show my 25 words').click(); await settle();
    K.field('Words password').value = 'correct horse'; await b3('Unlock and show').click(); await settle();
    const shown = root3.all().some((e) => e.tagName === 'OL') && secure.at(-1) === true && K.aria('Close', 'BUTTON') && !K.aria('Back', 'BUTTON');
    await K.aria('Close', 'BUTTON').click(); await settle(); await poll3();
    ok(shown && secure.at(-1) === false && !twenty5.some((w) => root3.textContent.includes(w)), 'Show: shown, the top bar\'s Back becomes Close (the mock\'s); leaving by it hides them too (FLAG_SECURE off)');
    await root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Change the password')).click(); await settle(); await poll3();
    K.field('Current password').value = 'nope'; K.field('New password').value = 'battery staple'; K.field('Repeat it').value = 'battery staple';
    await b3('Save').click(); await settle();
    ok(has3('Wrong password.') && PW.pw === 'correct horse', 'Change: the old password asked, a wrong one refused');
    K.field('Current password').value = 'correct horse';
    await b3('Save').click(); await settle(); await poll3();
    ok(PW.pw === 'battery staple' && K.h1() === 'Backup and recovery' && wc.some(([o, a, b, c]) => o === 'change' && a === 'correct horse' && b === 'battery staple' && c === 'battery staple'), 'Change: old, new and its repeat → local.words.change, back to Backup and recovery');
    // The backup file (apps/web/backup.mjs): Back up this profile, the lock, the words password; the file named, where it went, keep it off this phone.
    ok(has3('Backup file') && has3('Never sent to a Sigelo server') && b3('Back up this profile'), 'Backup and recovery: the Backup file card, Back up this profile');
    u = sandbox.unlocks ?? 0;
    await b3('Back up this profile').click(); await settle(); await poll3();
    ok(K.h1() === 'Back up this profile' && (sandbox.unlocks ?? 0) === u + 1 && K.field('Your words password')?.attrs.type === 'password' && !K.field('Repeat it'), 'Back up: the screen lock first, then the words password (kept here: no repeat)');
    K.field('Your words password').value = 'nope'; await b3('Make the backup file').click(); await settle();
    ok(has3('Wrong password.') && !has3('Saved in Downloads'), 'Back up: a wrong password said, no file');
    K.field('Your words password').value = 'battery staple'; await b3('Make the backup file').click(); await settle(); await poll3();
    ok(has3('Saved in Downloads') && has3('sigelo-profile-1-2026-11-14.sbk') && has3('Keep it off this phone: another device, a USB stick, a cloud you trust.') && made.at(-1).password === 'battery staple' && b3('Done'),
      'Back up: local.backup.make → "Saved in Downloads", the file name, keep it off this phone');
    await b3('Done').click(); await settle(); await poll3();
    BKS.kind = 'remote'; BKS.can = false;
    await backTo(); await root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Backup and recovery')).click(); await settle(); await poll3(); await poll3();
    ok(has3('Nothing to back up here: your computer holds this profile.') && !b3('Back up this profile'), 'Backup file of a remote profile: nothing to back up, the computer holds it');
    BKS.kind = 'words'; BKS.can = true;
    await backTo(); await backTo(); await tab3('chats').click(); await settle(); await poll3();
    await root3.all().find((e) => e.className === 'pchip').click(); await settle();
    await b3('Add').click(); await settle();
    const way = root3.all().find((e) => e.attrs?.['data-add'] === 'backup');
    ok(way?.textContent.includes('Restore from a backup'), 'Profiles → Add: Restore from a backup');
    await way.click(); await settle();
    ok(added.at(-1) === 'backup', 'Profiles → Add → Restore from a backup: local.profiles.add("backup") (its first run opens at that screen)');
    await K.aria('Close', 'BUTTON')?.click(); await settle(); await poll3();
    await tab3('me').click(); await settle(); await poll3();
    await K.aria('Settings', 'BUTTON').click(); await settle(); await poll3();
    // Removing the profile: its words password too; taking the seat: the same.
    await root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Profiles')).click(); await settle(); await poll3();
    await b3('Remove Profile 1…').click(); await settle();
    const ppw = K.field('Its words password');
    ok(K.sh1() === 'Remove Profile 1?' && ppw?.attrs.type === 'password', 'Remove a profile with kept words: its words password asked beside the tick');
    K.aria('I have the 25 words', 'INPUT').checked = true; ppw.value = 'correct horse';
    await b3('Remove Profile 1').click(); await settle();
    ok(has3('Wrong password.') && removed.at(-1)?.[1].password === 'correct horse', 'Remove a profile: the password goes with the call; a wrong one refused, said');
    ppw.value = 'battery staple';
    await b3('Remove Profile 1').click(); await settle();
    ok(removed.at(-1)?.[1].password === 'battery staple' && removed.at(-1)[1].words === true && removed.at(-1)[1].name === 'Profile 1', 'Remove a profile: ticked, named and the password → profiles.remove');
    PW.standby = true; await backTo(); await backTo(); await tab3('chats').click(); await settle(); await poll3();
    void b3('Take the seat').click(); await settle(); await settle();
    ok(K.sh1() === 'Take the seat?', 'Seat card (a spare): Take the seat asks first');
    await root3.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Take the seat').at(-1).click(); await settle(); await poll3();
    ok(K.h1() === 'Take the seat' && K.field('Your words password') && has3('stopped or lost'), 'Seat card with kept words (a spare): Take the seat, confirmed, opens its screen (the warning, the password)');
    K.field('Your words password').value = 'battery staple';
    await root3.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Take the seat').at(-1).click(); await settle();
    ok(posted.some(([m, p, b]) => m === 'POST' && p === '/api/seat/take' && b.confirm === true && b.password === 'battery staple'), 'Take the seat: POST /api/seat/take {confirm, password}');
    PW.standby = false;
    await toBackup();
    await root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Stop keeping the words here')).click(); await settle(); await poll3();
    ok(has3('The words kept on this phone are deleted. Your paper is then the only copy.'), 'Stop keeping the words here: the warning');
    K.field('Your words password').value = 'battery staple';
    await b3('Stop keeping them here').click(); await settle(); await poll3();
    ok(!PW.kept && K.h1() === 'Backup and recovery' && has3('they are on your paper only') && !b3('Show my 25 words'), 'Stop keeping them: local.words.remove, then Backup says the words are on paper only, nothing to show');
  }

  // ---- The secret screens (UI-API.md "Secret screens"): local.secure(true) on entering each, false on leaving by Back, a
  // tab or a sheet's Close; nothing on the shareable ones; the shell told only of a change.
  {
    const root4 = new El('main'), iv4 = [], sec4 = [];
    const sb4 = { ...sandbox, document: docOf(root4), setInterval: (f, ms) => { iv4.push([f, ms]); return iv4.length; }, history: { replaceState() {}, pushState() {}, back() {}, go() {} }, sigeloUiTest: (t) => { sb4.ui = t; },
      sigeloLocal: { ...sandbox.sigeloLocal, async secure(on) { sec4.push(on); },
        async call(method, path) { const f = { 'GET /api/state': snap, 'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }), 'GET /api/groups': () => ({ tier: GR.tier, groups: [], notices: [] }) }[`${method} ${path.split('?')[0]}`];
          return f ? { status: 200, body: f() } : { status: 404, body: { error: { check: 'route', message: 'no' } } }; } } };
    sb4.globalThis = sb4;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb4);
    await settle();
    const U = sb4.ui, quiet4 = async (p) => { try { await p; } catch {} await settle(); };
    ok(sec4.join() === 'false', 'secret screens: the first draw (Chats) clears a flag a reload may have left, once');
    const SECRET = ['requests', 'my-code', 'enter-code', 'scan', 'enrol', 'receive', 'backup-make', 'words-show', 'words-change', 'words-set', 'words-remove', 'seat-take'];
    const bad = [];
    for (const v of SECRET) {
      const n = sec4.length;
      await quiet4(U.go(v, v === 'agent' ? 0 : undefined));
      const on = sec4.length === n + 1 && sec4.at(-1) === true;
      await quiet4(U.back());
      if (!on || sec4.length !== n + 2 || sec4.at(-1) !== false) bad.push(v);
    }
    ok(bad.length === 0 && SECRET.every((v) => U.screens.includes(v)), `secret screens: each of the ${SECRET.length} sets FLAG_SECURE on entering and clears it on Back${bad.length ? ` (wrong: ${bad.join(', ')})` : ''}`);
    const SHAREABLE = ['chats', 'people', 'settings', 'me', 'wallet', 'agents', 'invite', 'set-backup', 'devices', 'about', 'agent', 'host-settings'], n0 = sec4.length;
    for (const v of SHAREABLE) { await quiet4(U.go(v, v === 'agent' ? 0 : v === 'host-settings' ? 'did:sigelo:zNobody' : undefined)); await quiet4(U.back()); }
    ok(sec4.length === n0, 'secret screens: chats, people, settings, Me, Wallet, Agents, the public code, Backup and recovery, Devices (a phone), About and the agent page (UX review C) never set it');
    await quiet4(U.go('my-code')); await quiet4(U.go('enter-code'));
    const n1 = sec4.length;
    await quiet4(U.back());
    ok(n1 === n0 + 1 && sec4.length === n1 && sec4.at(-1) === true, 'secret screens: from one secret screen to another and back, the shell told once (no flicker off)');
    const asked = U.sheets.confirm({ title: 'Cancel this code?', yes: 'Cancel it' }); await settle();
    await kit(root4).btn('Cancel')?.click(); await asked; await settle();
    ok(sec4.length === n1, 'secret screens: a confirm dialog opened and closed over a secret screen keeps the flag');
    U.home('chats'); await settle();
    ok(sec4.at(-1) === false && sec4.length === n1 + 1, 'secret screens: a tab (home) from a secret screen clears it');
    U.sheets['new-chat'](); await settle();
    const sheetOn = sec4.at(-1) === true;
    await kit(root4).aria('Close', 'BUTTON')?.click(); await settle();
    ok(sheetOn && sec4.at(-1) === false, 'secret screens: the New sheet (your code) sets it while open, its Close clears it');
    await quiet4(U.go('enrol')); U.home('agents'); await settle();
    ok(sec4.at(-1) === false, 'secret screens: Enrol left by the Agents tab clears it');
  }

  // ---- Me → Devices and computers over a fake local.computers: the list (the one in use marked),
  // use, connect, forget with the reminder to revoke on the computer; a profile holding an identity shows no computers.
  for (const remote of [true, false]) {
    const root3 = new El('main'), iv3 = [], cc = [];
    const t0 = Math.floor(Date.now() / 1000);
    const C = { active: 'c1', limit: 8, profile: { id: 'p1', name: 'Profile 1', did: 'did:sigelo:zA', words: 'apple brave cider delta' }, computers: [
      { id: 'c1', name: 'Computer 1', via: 'lan', did: 'did:sigelo:zA', words: 'apple brave cider delta', where: '192.168.1.20:8765', paired: t0 - 86400, last_used: t0 - 120 },
      { id: 'c2', name: 'Computer 2', via: 'relay', did: 'did:sigelo:zA', words: 'apple brave cider delta', where: 'relay.sigelo.ai', paired: t0 - 3600, last_used: t0 - 7200 }] };
    const fail = (check, message) => { throw Object.assign(new Error(message), { check }); };
    const computers = {
      list: async () => { cc.push(['list']); if (!remote) fail('not_remote', 'This profile holds an identity here, not computers.'); return JSON.parse(JSON.stringify(C)); },
      use: async (id) => { cc.push(['use', id]); return { active: id, reload: true }; },
      add: async () => { cc.push(['add']); return { reload: true }; },
      forget: async (id) => { cc.push(['forget', id]); C.computers = C.computers.filter((c) => c.id !== id); return { ...JSON.parse(JSON.stringify(C)), revoke: 'sigelo-agent ui --revoke-control <name>' }; },
    };
    const sb = { ...sandbox, document: docOf(root3), setInterval: (f, ms) => { iv3.push([f, ms]); return iv3.length; }, history: { replaceState() {}, pushState() {}, back() {} }, sigeloUiTest: undefined,
      sigeloLocal: { ...sandbox.sigeloLocal, computers, async call(method, path) { const f = { 'GET /api/state': snap, 'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }), 'GET /api/me': () => ({ did: 'did:sigelo:zA', original: 'did:sigelo:zA', recovery: 'set', key: 'file', relay: 'relay.sigelo.ai', retention_days: 7, erase: '' }),
        'GET /api/groups': () => ({ tier: GR.tier, groups: [], notices: [] }) }[`${method} ${path.split('?')[0]}`]; return f ? { status: 200, body: f() } : { status: 404, body: { error: { check: 'route', message: 'no' } } }; } } };
    sb.globalThis = sb;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb);
    const K = kit(root3), poll3 = async () => { await iv3.find(([, ms]) => ms === 2000)[0](); await settle(); };
    const open = async () => {
      await root3.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-tab'] === 'me').click(); await settle(); await poll3();
      await root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Devices and computers')).click(); await settle(); await poll3(); await settle(); await poll3();
    };
    await settle(); await poll3();
    await open();
    if (!remote) { ok(K.h1() === 'Devices and computers' && !K.has('Computers this phone can control') && cc.some(([o]) => o === 'list'), 'Devices and computers: a profile holding an identity (not_remote): no computers'); continue; }
    const rowsC = () => root3.all().filter((e) => e.attrs['data-computer']);
    ok(K.has('Computers this phone can control') && rowsC().length === 2 && rowsC()[0].textContent.includes('In use') && rowsC()[0].textContent.includes('apple · brave · cider · delta · on the LAN 192.168.1.20:8765 · used 2 min ago')
      && rowsC()[1].textContent.includes('over the relay relay.sigelo.ai · used 2 h ago') && rowsC()[1].all().some((e) => e.textContent === 'Use') && !rowsC()[0].all().some((e) => e.textContent === 'Use') && K.btn('Connect a computer') && !K.btn('Connect a computer').disabled,
      `Devices and computers: a row per computer (name, four words, LAN or relay, last used), the one in use marked and without Use; Connect a computer (${rowsC().map((c) => c.textContent).join(' / ')})`);
    await rowsC()[1].all().find((e) => e.textContent === 'Use').click(); await settle();
    ok(cc.some(([o, id]) => o === 'use' && id === 'c2'), 'Computers: Use → computers.use (the shell asks the lock and opens that computer\'s page)');
    await K.btn('Connect a computer').click(); await settle();
    ok(cc.some(([o]) => o === 'add'), 'Computers: Connect a computer → computers.add (the pairing screens: code or scan)');
    void rowsC()[1].all().find((e) => e.textContent === 'Forget').click(); await settle();
    ok(K.sheet() && K.sh1() === 'Forget Computer 2?' && K.has('revoke it there: sigelo-agent ui --revoke-control <name>'), 'Computers: Forget asks first, in a sheet (the computer keeps the control until revoked there)');
    await K.btn('Forget Computer 2').click(); await settle(); await poll3();
    ok(cc.some(([o, id]) => o === 'forget' && id === 'c2') && rowsC().length === 1 && K.has('Computer 2 forgotten on this phone. Revoke it on the computer too: sigelo-agent ui --revoke-control <name>'),
      'Computers: then computers.forget, the list again and the reminder to revoke it on the computer');
    C.computers.push(...[3, 4, 5, 6, 7, 8, 9].map((n) => ({ id: `c${n}`, name: `Computer ${n}`, via: 'lan', did: 'did:sigelo:zA', words: null, where: null, paired: null, last_used: null })));
    await K.aria('Back', 'BUTTON').click(); await settle(); await open();
    ok(K.btn('Connect a computer')?.disabled === true && K.has('At most 8 computers'), 'Computers: at 8, Connect a computer off, the limit said');
  }

  // ---- Multi-device M3: the seat's states on Me → Devices and computers (GET /api/seat): "Seat: this phone", "Standby,
  // reading through laptop", free, taking; Take the seat with a second confirm when the other device was seen in the last
  // hour (decision G); a standby's group chat (read here, written on the seat).
  {
    const root3 = new El('main'), iv3 = [], posted = [], t0 = Math.floor(Date.now() / 1000);
    const SV = { v: { state: 'here', holder: 'phone', epoch: 1, reads: false, seen: null, recent: false, take: null } }, STB = { on: false }, GID = 'c'.repeat(32);
    const sgroup = { gid: GID, name: 'Family', v: 1, status: 'member', standby: true, mine: false, ver: 0, run: 0, brake: 'off', members: [{ did: 'did:sigelo:zKa', name: 'ka', role: 'member', kind: null }],
      unread: 1, quiet: false, notify: false, notifications: 'off', picture: null, last: { name: 'ka', role: null, text: 'hello family', at: t0, mine: false } };
    const st = () => ({ ...snap(), standby: STB.on ? { seat: 'laptop', waiting: 0, seen: t0 - 600 } : null, chats: { unread: STB.on ? 1 : 0, invited: 0, notices: 0, rev: STB.on ? 's1' : '0' } });
    const sb = { ...sandbox, document: docOf(root3), setInterval: (f, ms) => { iv3.push([f, ms]); return iv3.length; }, history: { replaceState() {}, pushState() {}, back() {} }, sigeloUiTest: (t) => { sb.ui = t; },
      sigeloLocal: { ...sandbox.sigeloLocal, mode: () => ({ kind: 'full' }), async call(method, path, b) {
        posted.push([method, path, b]);
        const f = { 'GET /api/state': st, 'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }), 'GET /api/me': () => ({ did: 'did:sigelo:zA', original: 'did:sigelo:zA', recovery: 'set', key: 'browser', relay: 'relay.sigelo.ai', retention_days: 7, erase: '' }),
          'GET /api/seat': () => SV.v, 'POST /api/seat/take': () => ({ seat: 'here', holder: 'tab', epoch: 2 }),
          'GET /api/groups': () => ({ tier: null, groups: STB.on ? [sgroup] : [], notices: [] }),
          'GET /api/groups/history': () => ({ group: { ...sgroup, unread: 0 }, unread_from: null, messages: [{ mid: 'm1', re: null, from: 'did:sigelo:zKa', name: 'ka', role: null, tier: null, mine: false, operator: false, note: null, text: 'hello family', mentions: [], mentioned: false, via: null, photo: null, at: t0 }] }) }[`${method} ${path.split('?')[0]}`];
        return f ? { status: 200, body: JSON.parse(JSON.stringify(f())) } : { status: 404, body: { error: { check: 'route', message: 'no' } } };
      } } };
    sb.globalThis = sb;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb);
    const K = kit(root3), poll3 = async () => { await iv3.find(([, ms]) => ms === 2000)[0](); await settle(); };
    const seatRow = () => root3.all().find((e) => e.attrs?.['data-seat']);
    const open = async () => {
      await root3.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-tab'] === 'me').click(); await settle(); await poll3();
      await root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.startsWith('Devices and computers')).click(); await settle(); await poll3(); await settle(); await poll3();
    };
    const again = async () => { await K.aria('Back', 'BUTTON').click(); await settle(); await open(); };
    await settle(); await poll3();
    await open();
    ok(seatRow()?.attrs['data-seat'] === 'here' && seatRow().textContent.includes('Seat: this phone') && seatRow().textContent.includes('This phone sends and receives as you.') && !K.btn('Take the seat'),
      `M3 Devices: the seat here: "Seat: this phone", no Take the seat (${seatRow()?.textContent})`);
    SV.v = { state: 'standby', holder: 'laptop', epoch: 1, reads: true, seen: t0 - 7200, recent: false, take: 'here' };
    await again();
    ok(seatRow()?.attrs['data-seat'] === 'standby' && seatRow().textContent.includes('Standby, reading through laptop') && seatRow().textContent.includes('Your messages wait at the relay for it.') && K.btn('Take the seat'),
      `M3 Devices: a standby: "Standby, reading through laptop", last seen, Take the seat (${seatRow()?.textContent})`);
    // Seen two hours ago: one confirm, then the take.
    void K.btn('Take the seat').click(); await settle();
    ok(K.sh1() === 'Take the seat?' && K.has('nothing is lost'), 'M3 take: a confirm first ("Take the seat?": the other one reads through this phone when it comes back, nothing lost)');
    await root3.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Take the seat').at(-1).click(); await settle(); await settle();
    const tk1 = posted.filter(([m, p]) => m === 'POST' && p === '/api/seat/take');
    ok(tk1.length === 1 && tk1[0][2].confirm === true && tk1[0][2].again === undefined && !K.sheet(), `M3 take, the seat not seen in the last hour: one confirm, POST /api/seat/take {confirm} (${JSON.stringify(tk1.map((x) => x[2]))})`);
    // Seen 10 minutes ago (decision G): a second confirm, then {confirm, again}; "Leave it with laptop" sends nothing.
    SV.v = { ...SV.v, seen: t0 - 600, recent: true };
    await again();
    void K.btn('Take the seat').click(); await settle();
    await root3.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Take the seat').at(-1).click(); await settle(); await settle();
    ok(K.sh1() === 'laptop was seen 10 min ago' && K.has('only if laptop is stopped or lost') && K.btn('Take it anyway'), `M3 take, seen 10 minutes ago: a second confirm (${K.sh1()})`);
    await K.btn('Leave it with laptop').click(); await settle();
    ok(posted.filter(([m, p]) => m === 'POST' && p === '/api/seat/take').length === 1, 'M3 take: "Leave it with laptop" at the second confirm sends nothing');
    void K.btn('Take the seat').click(); await settle();
    await root3.all().filter((e) => e.tagName === 'BUTTON' && e.textContent === 'Take the seat').at(-1).click(); await settle(); await settle();
    await K.btn('Take it anyway').click(); await settle(); await settle();
    const tk2 = posted.filter(([m, p]) => m === 'POST' && p === '/api/seat/take').at(-1)?.[2];
    ok(tk2?.confirm === true && tk2.again === true, `M3 take after the second confirm: POST /api/seat/take {confirm, again} (${JSON.stringify(tk2)})`);
    SV.v = { state: 'free', holder: null, epoch: 2, reads: false, seen: null, recent: false, take: 'here' };
    await again();
    ok(seatRow()?.attrs['data-seat'] === 'free' && seatRow().textContent.includes('Seat: free') && K.btn('Take the seat'), `M3 Devices: the seat free, Take the seat (${seatRow()?.textContent})`);
    SV.v = { state: 'taking', holder: null, epoch: 2, reads: false, seen: null, recent: false, take: 'here' };
    await again();
    ok(seatRow()?.attrs['data-seat'] === 'taking' && seatRow().textContent.includes('Taking the seat') && !K.btn('Take the seat'), 'M3 Devices: taking, no second Take');
    SV.v = { state: 'standby', holder: 'laptop', epoch: 1, reads: true, seen: null, recent: false, take: null };
    await again();
    ok(seatRow()?.textContent.includes('Standby, reading through laptop') && !K.btn('Take the seat'), 'M3 Devices: a SAFE standby (take null): no Take the seat');
    SV.v = { state: 'standby', holder: 'laptop', epoch: 1, reads: true, seen: null, recent: false, take: 'terminal' };
    await again();
    ok(!K.btn('Take the seat') && K.has('To take it here: sigelo-agent device seat take'), 'M3 Devices: a computer\'s standby: the terminal command, no button');
    // Settings → Notifications on a standby (2026-12-05): one plain line; none on the seat, none on a spare.
    const standbyLine = () => root3.all().find((e) => e.tagName === 'P' && e.attrs?.['data-standby'] === '');
    const notifyAgain = async () => { await sb.ui.go('set-notify'); await settle(); await poll3(); await settle(); await poll3(); };
    await notifyAgain();
    ok(standbyLine()?.textContent === 'This phone is a standby: messages arrive through laptop and only while it is online.' && K.has('Alert me about'), `standby: Settings → Notifications says it in one line (${standbyLine()?.textContent})`);
    SV.v = { state: 'here', holder: 'phone', epoch: 1, reads: false, seen: null, recent: false, take: null };
    await sb.ui.back(); await settle(); await notifyAgain();
    ok(!standbyLine() && K.has('Alert me about'), 'standby line: none on the seat (GET /api/seat here)');
    SV.v = { state: 'standby', holder: 'laptop', epoch: 1, reads: false, seen: null, recent: false, take: 'here' };
    await sb.ui.back(); await settle(); await notifyAgain();
    ok(!standbyLine() && K.has('Alert me about'), 'standby line: none on a spare not reading through the seat');
    await sb.ui.back(); await settle();
    // A standby's group chat: listed, read, no composer, written on the seat.
    STB.on = true;
    await K.aria('Back', 'BUTTON').click(); await settle();
    await root3.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-tab'] === 'chats').click(); await settle(); await poll3(); await settle(); await poll3();
    const grow = root3.all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes('Family'));
    ok(Boolean(grow) && K.has('Standby, reading through laptop.'), `M3 standby: its group chat is listed with the chats (${grow?.textContent ?? 'none'})`);
    await grow?.click(); await settle(); await poll3(); await settle();
    const composer = root3.all().find((e) => e.tagName === 'TEXTAREA');
    ok(K.has('hello family') && K.has('Write in this group on laptop.') && root3.all().some((e) => e.attrs?.['data-state'] === 'standby') && (!composer || root3.all().some((e) => e.hidden === true && e.all?.().includes(composer))),
      'M3 standby group chat: the mirrored message shown; written on the seat ("Write in this group on laptop."), no composer');
  }

  // ---- Multi-device M4 on a computer's page (the http backend): Devices → the sealed copy's switch, off by default, its one
  // sentence under it; the restore age (how far back a new device gets your messages: 1 day, 1 week, 1 month, everything);
  // after a restore from the copy, a device not seen since says so and offers Revoke.
  {
    const root4 = new El('main'), iv4 = [], posted4 = [], t0 = Math.floor(Date.now() / 1000);
    const V4 = { on: false, seq: null, at: null, size: null, parts: null, error: null, label: 'Keep a sealed copy of my devices and contacts at the relay', says: 'The relay learns only its size and when it was refreshed; without it, restoring from your words needs another of your devices online.' };
    const SET4 = { relay: 'relay.sigelo.ai', default: 'relay.sigelo.ai', fixed: null, restore_age: 'week' };
    const dev4 = (name, worker, seen, via = 'online') => ({ name, rank: 'safe', role: null, worker, did: `did:sigelo:z${name}`, original: `did:sigelo:z${name}`, via, added: t0 - 9e5, seen, paired: true, ours: true, tier: 'own', attested_until: t0 + 9e5, revoked: null });
    const L4 = { devices: [dev4('here', 0, t0, 'here'), dev4('gone', 1, t0 - 9e5), dev4('back', 2, t0 - 10)], list: { seq: 5, iat: t0 }, restored: t0 - 100, adding: [], joining: null };
    const R4 = {
      'GET /api/state': () => snap(), 'GET /api/me': () => ({ did: 'did:sigelo:zA', original: 'did:sigelo:zA', recovery: 'set', key: 'file', relay: 'relay.sigelo.ai', retention_days: 7, erase: '' }),
      'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }), 'GET /api/seat': () => ({ state: 'here', holder: 'here', epoch: 2, reads: false, seen: null, recent: false, take: null }),
      'GET /api/devices': () => L4, 'GET /api/devices/vault': () => V4, 'POST /api/devices/vault': (b) => { if (b.refresh) { V4.seq++; return V4; } V4.on = b.on; V4.seq = b.on ? 1 : null; V4.at = b.on ? t0 : null; return V4; },
      'GET /api/settings': () => SET4, 'POST /api/settings': (b) => { Object.assign(SET4, b); return SET4; }, 'POST /api/devices/revoke': (b) => ({ device: b.name, rank: 'safe', worker: 1, revoked: t0, lost: true, wiped: false, forgot: true, list: 6, synced: 1, steps: { now: [], words: [] } }),
    };
    const sb4 = { ...sandbox, document: docOf(root4), location: { hash: `#t=${'ab'.repeat(16)}`, pathname: '/', protocol: 'http:', href: 'http://127.0.0.1/' }, sigeloLocal: undefined,
      sessionStorage: { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, v); } },
      setInterval: (f, ms) => { iv4.push([f, ms]); return iv4.length; }, history: { replaceState() {}, pushState() {}, back() {} }, sigeloUiTest: (t) => { sb4.ui = t; },
      fetch: async (url, init = {}) => {
        const m = init.method ?? 'GET', u = new URL(String(url), 'http://127.0.0.1/'), b = init.body ? JSON.parse(init.body) : undefined, f = R4[`${m} ${u.pathname}`];
        if (m === 'POST') posted4.push([u.pathname, b]);
        return f ? { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(f(b ?? {}))) } : { ok: false, status: 404, json: async () => ({ error: { check: 'route', message: 'no' } }) };
      } };
    sb4.globalThis = sb4;
    vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb4);
    const K = kit(root4), poll4 = async () => { await iv4.find(([, ms]) => ms === 2000)?.[0](); await settle(); };
    await settle(); await poll4();
    await sb4.ui.go('devices'); await settle(); await poll4(); await settle(); await poll4();
    const sw = () => root4.all().find((e) => e.tagName === 'INPUT' && e.attrs?.role === 'switch' && e.attrs?.['aria-label'] === V4.label);
    ok(K.has('Sealed copy') && sw() && sw().checked === false && K.has(V4.label) && K.has(V4.says), `M4 Devices: the switch "${V4.label}", off by default, its one sentence under it`);
    sw().checked = true; fire(sw(), 'change'); await settle(); await settle();
    ok(posted4.some(([p, b]) => p === '/api/devices/vault' && b.on === true), `M4: the switch on → POST /api/devices/vault {on: true} (${JSON.stringify(posted4)})`);
    await sb4.ui.go('devices'); await settle(); await poll4(); await settle();
    const refreshBtn = () => root4.all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Refresh now');
    ok(K.has('Refreshed') && refreshBtn() !== undefined, 'the sealed copy on: "Refreshed …" and Refresh now');
    await refreshBtn()?.click(); await settle(); await settle();
    ok(posted4.some(([p, b]) => p === '/api/devices/vault' && b.refresh === true), `Refresh now → POST /api/devices/vault {refresh: true} (${JSON.stringify(posted4.at(-1))})`);
    const ages = root4.all().filter((e) => e.tagName === 'INPUT' && e.attrs.type === 'radio' && e.attrs.name === 'How far back a new device gets your messages');
    ok(ages.map((e) => e.attrs['aria-label']).join('|') === '1 day|1 week|1 month|Everything' && ages.find((e) => e.value === 'week')?.checked === true && ages.filter((e) => e.checked).length === 1,
      `M4: the restore age, four plain choices, a week by default (${ages.map((e) => e.value).join(',')})`);
    // Pro only: the free tier's switch greyed with its sentence, a row to the relay page; a lapsed licence: paused.
    Object.assign(V4, { on: false, seq: null, at: null, pro: false, needs: 'Needs a Pro licence on the relay', paused: null });
    await sb4.ui.go('devices'); await settle(); await poll4(); await settle();
    ok(sw()?.disabled === true && K.has('Needs a Pro licence on the relay') && !root4.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Refresh now'),
      'M4 free tier: the switch shown but greyed, "Needs a Pro licence on the relay", no Refresh now');
    Object.assign(V4, { on: true, at: t0, seq: 3, paused: t0 + 90 * 86400 });
    await sb4.ui.go('devices'); await settle(); await poll4(); await settle();
    ok(sw()?.disabled !== true && sw()?.checked === true && K.has('Paused: the relay keeps the last copy until') && !root4.all().some((e) => e.tagName === 'BUTTON' && e.textContent === 'Refresh now'),
      'M4 licence lapsed: "Paused: the relay keeps the last copy until <date>", the switch still turns it off');
    const month = ages.find((e) => e.value === 'month') ?? new El('input');
    month.checked = true; fire(month, 'change'); await settle(); await settle();
    ok(posted4.some(([p, b]) => p === '/api/settings' && b.restore_age === 'month'), 'M4: a choice → POST /api/settings {restore_age}');
    const rowOf = (n) => root4.all().find((e) => e.attrs?.['data-device'] === n);
    const btnsOf = (n) => rowOf(n)?.all().filter((e) => e.tagName === 'BUTTON').map((e) => e.textContent) ?? [];
    ok(rowOf('gone')?.attrs['data-unseen'] === '' && rowOf('gone').textContent.includes('not seen since you restored') && btnsOf('gone').join() === 'Revoke'
      && rowOf('back')?.attrs['data-unseen'] === undefined && btnsOf('back').join() === 'Revoke,Lost' && btnsOf('here').length === 0,
      `M4: after a restore, a device not seen since says so and offers Revoke; one seen since keeps Revoke and Lost (${btnsOf('gone')} / ${btnsOf('back')})`);
  }

  // ---- Calls (apps/contact/call.mjs), two pages: alice's and bob's ui.js, each over its own host (a Line,
  // the /api/calls routes, its chat lines), the two Lines wired as the relay carries sigelo-call/0, a fake
  // RTCPeerConnection between them (apps/contact/test-fake-rtc.mjs: they meet only on each other's ICE credentials and
  // DTLS fingerprint). The Call button (a person online only), the call screen both sides, Accept, Mute, Hang up, the
  // chat lines; Decline; glare (both press Call at once); no direct path ("Could not connect…"); the contact's
  // "Can call me" switch and the Settings default.
  {
    const CM = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'call.mjs')).href);
    const { fakeNet, withVideo } = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'test-fake-rtc.mjs')).href);
    const PO = { gatherMs: 30, lateMs: 150, iceMs: 1500, disconnectedMs: 300, retryMs: 600, lostMs: 3000, statsMs: 80, pollMs: 40 };
    const net = withVideo(fakeNet()), world = {};
    const CALLMOD = { ...CM, Phone: class extends CM.Phone { constructor(x) { super({ ...x, o: PO }); } } };
    const pageOf = (name, peerName, { route = false, hist = false, ringback = false, standby = false, did = null } = {}) => {
      const P = { name, routeAsked: [], backs: [], rbSound: true, acs: [], R: { current: 'bluetooth', available: ['earpiece', 'speaker', 'bluetooth'], held: false }, did: did ?? `did:sigelo:z${name}00000000000000000000000000000000000000000`, lines: [], seq: 1, settings: { calls: true }, allow: {}, sent: [] };
      const peerDid = `did:sigelo:z${peerName}00000000000000000000000000000000000000000`;
      P.peer = { did: peerDid, name: peerName, current_did: null, relay: 'relay.sigelo.ai', re_pair: null, words: 'amber otter violin harbor', pair: 'p', words_checked: true, tags: [], local: null, mine: null, unread: 0, last: null,
        waiting: null, not_collected: 0, queued: 0, status: 'ok', ours: false, tier: 'friend', link: null, online: standby ? null : true, online_since: standby ? null : now() - 60, last_seen: null, presence: 'allow', kind: 'person', kind_set: false };
      // As page.mjs: a person rings only once switched on by hand (2026-11-27); both sides here have.
      P.allow[peerDid] = true;
      const canCall = (c) => P.allow[c.did] === true;
      P.line = new CM.Line({
        send: async (to, content) => { P.sent.push(content); const x = JSON.parse(JSON.stringify(content)); setTimeout(() => world[to]?.line.receive({ from: P.did, content: x }), 2); return { status: 'sent' }; },
        contact: (d) => (d === peerDid ? P.peer : null), allowed: canCall, shares: (c) => c.presence === 'allow', me: () => P.did,
        line: (l) => { P.lines.push({ n: ++P.seq, dir: l.dir, at: now(), iat: null, text: l.text, label: CM.CALL_LABEL, status: null, code: null, detail: null, link: null, call: l.call }); },
        // The phone app's ringback (CallService through the shell), for alice only: its answer as P.rbSound says.
        ...(ringback && { ringback: (x) => { P.backs.push(x); return x.on ? Promise.resolve({ sound: P.rbSound }) : undefined; } }),
        changed: () => { P.seq++; }, rings: () => P.settings.ring_calls !== false, o: { ringS: 3, expS: 4, pageMs: 1500, keepMs: 1200 },
      });
      const cr = CM.callRoutes({ line: P.line, contactOf: (d) => (d === peerDid ? P.peer : (() => { throw Object.assign(new Error('not a contact'), { check: 'not_contact', status: 404 }); })()),
        // As page.mjs: a standby knows no presence (its ring goes through the seat).
        callable: (c) => (c.online === true || standby ? true : { check: 'call_offline', message: 'not online' }), stun: () => ['relay.sigelo.ai:3478'], policy: () => (P.settings.relay_media ? 'relay' : 'all'),
        // The phone app's audio route (CallService through the shell), for alice only.
        ...(route && { can: { route: true, ringback }, hooks: { route: async (to) => { P.routeAsked.push(to); if (to) P.R.current = to; return { ...P.R }; } } }),
        allow: (c, on) => { if (on === null) delete P.allow[c.did]; else P.allow[c.did] = on; P.seq++; }, allowOf: (c) => canCall(c) });
      const peerNow = () => ({ ...P.peer, can_call: canCall(P.peer), can_call_set: typeof P.allow[peerDid] === 'boolean' });
      const R = {
        'GET /api/state': () => { const v = P.line.view(); return { seq: P.seq, now: now(), enrol_words: [], me: { did: P.did, relay: 'relay.sigelo.ai', online: true, clock_offset: 0, clock_checked: now(), retention_days: 7, error: null, pow: null, pow_done_ms: null, seat: null, pow_capped: null, pow_confirm: null, wallet: { on: false, prices: false, currency: null } },
          groups: { mine: [], contacts: [peerNow()] }, chats: { unread: 0, invited: 0, notices: 0, rev: '0' }, pending: { invites: [], paired: [], answers: [], failed: [], public: null }, introductions: [], events: [],
          call: v ? { id: v.id, did: v.did, name: v.name, dir: v.dir, state: v.state } : null, ...(standby && { standby: { seat: 'laptop', waiting: 0, seen: now() } }) }; },
        'GET /api/me': () => ({ did: P.did, original: P.did, words: 'amber otter violin harbor', recovery: 'set', key: 'browser', relay: 'relay.sigelo.ai', retention_days: 7, erase: 'x' }),
        'GET /api/agents/workers': () => ({ keeper: true, seat: 'here', workers: [] }),
        'GET /api/settings': () => ({ relay: 'relay.sigelo.ai', default: 'relay.sigelo.ai', fixed: null, in_use: 'relay.sigelo.ai', added: [], seen_receipts: true, alerts: 'all', notify: true, new_tier: 'friend', new_presence: false, relay_media: P.settings.relay_media === true,
          ring_calls: P.settings.ring_calls !== false, ring_alone: P.alone === true }),
        'POST /api/settings': (b) => { Object.assign(P.settings, b); P.seq++; return R['GET /api/settings'](); },
        'GET /api/messages': () => ({ seq: P.seq, messages: P.lines }),
        'GET /api/groups': () => ({ tier: { tier: 'free', groups: 3, members: 8, told: true }, groups: [], notices: [] }),
        ...cr,
      };
      P.calls = [];
      const r = new El('main'), b = new El('body'), iv = [], d = docOf(r);
      d.body = b;
      // A WebView's history (alice: pushState, back, popstate; the system Back as MainActivity does it), else none.
      const lis = new Map();
      const HS = hist ? { e: [{ state: null }], i: 0, get state() { return this.e[this.i].state; },
        pushState(st) { this.e.splice(this.i + 1); this.e.push({ state: JSON.parse(JSON.stringify(st)) }); this.i++; },
        replaceState(st) { this.e[this.i] = { state: JSON.parse(JSON.stringify(st)) }; },
        go(n) { const j = Math.max(0, Math.min(this.e.length - 1, this.i + n)); if (j === this.i) return; this.i = j; setTimeout(() => (lis.get('popstate') ?? []).forEach((f) => f({ state: this.state })), 0); },
        back() { this.go(-1); } } : { replaceState() {}, pushState() {}, back() {} };
      P.H = HS; P.sysBack = async () => { const a = backOf(sb); if (a !== 'page' && a !== 'exit' && HS.i > 0) HS.back(); await settle(); await sleep(20); await settle(); };
      // Web Audio as a tab has it: the oscillators made, the context closed (the page's ring and ringback).
      class AC { constructor() { P.acs.push(this); this.state = 'running'; this.oscs = []; this.closed = false; this.currentTime = 0; this.destination = {}; }
        createGain() { return { gain: { value: 0 }, connect: (x) => x }; }
        createOscillator() { const o = { frequency: { value: 0 }, connect: (x) => x, start() {}, stop() {} }; this.oscs.push(o); return o; }
        close() { this.closed = true; return Promise.resolve(); } }
      const sb = { ...sandbox, document: d, setInterval: (f, ms) => { iv.push([f, ms]); return iv.length; }, history: HS, addEventListener: (t, f) => { (lis.get(t) ?? lis.set(t, []).get(t)).push(f); }, AudioContext: AC, sigeloUiTest: (t) => { sb.ui = t; },
        RTCPeerConnection: net.RTC, navigator: { clipboard: { writeText: async () => {} }, mediaDevices: { getUserMedia: async (c) => {
          // A call's camera (video only): refused as a browser refuses (P.camDeny), else the fake's; the microphone as before.
          if (c?.video) { P.vasked = c; if (P.camDeny) throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }); return net.camera(c.video.facingMode); }
          P.asked = c; return net.media(); },
        // The phone app (alice) has a front and a back camera; bob's tab one.
        enumerateDevices: async () => (route ? [{ kind: 'videoinput' }, { kind: 'videoinput' }, { kind: 'audioinput' }] : [{ kind: 'videoinput' }]) } },
        // A standby's page asks its Phone for ICE_MS + PROXY_MS (kept here, the fast timers otherwise).
        sigeloCall: standby ? { ...CM, Phone: class extends CM.Phone { constructor(x) { P.phoneO = x.o; super({ ...x, o: { ...PO, ...(x.o && { iceMs: PO.iceMs + x.o.iceMs - CM.ICE_MS }) } }); } } } : CALLMOD,
        localStorage: { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, String(v)); }, removeItem(k) { this.m.delete(k); } },
        sigeloLocal: { ...sandbox.sigeloLocal, onChange() {}, mode: () => ({ kind: 'full' }), onRoute(fn) { P.onRoute = fn; },
          async call(method, path, body) {
            P.calls.push([method, path]);
            const f = R[`${method} ${path.split('?')[0]}`];
            if (!f) return { status: 404, body: { error: { check: 'route', message: `no ${method} ${path}` } } };
            try { return { status: 200, body: JSON.parse(JSON.stringify(await f(JSON.parse(JSON.stringify(body ?? {})), new URL(path, 'http://x').searchParams) ?? null)) }; } catch (e) { return { status: e.status ?? 409, body: { error: { check: e.check ?? 'internal', message: e.message } } }; }
          } } };
      sb.globalThis = sb;
      vm.runInNewContext(readFileSync(join(HERE, 'vendor', 'ui.js'), 'utf8'), sb);
      P.sb = sb; P.root = r; P.body = b; P.K = kit(r); P.KB = kit(b);
      P.poll = async () => { await iv.find(([, ms]) => ms === 2000)[0](); await settle(); };
      P.screen = () => b.all().find((e) => e.className === 'callscreen');
      P.shows = (t) => { const s = P.screen(); return Boolean(s && !s.hidden && s.textContent.includes(t)); };
      P.cbtn = (t) => P.screen()?.all().find((e) => e.tagName === 'BUTTON' && (e.textContent === t || e.attrs['aria-label'] === t));
      P.callBtn = () => r.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Call');
      P.bar = () => b.all().find((e) => e.className === 'callbar');
      P.barOn = () => Boolean(P.bar() && !P.bar().hidden);
      P.bbtn = (t) => P.bar()?.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === t);
      P.view = () => r.all().find((e) => e.attrs['data-screen'])?.attrs['data-screen'];
      P.tones = (f) => P.acs.flatMap((a) => a.oscs).filter((o) => o.frequency.value === f).length;
      world[P.did] = P;
      return P;
    };
    const A = pageOf('alice', 'bob', { route: true, hist: true, ringback: true }), B = pageOf('bob', 'alice');
    const pollBoth = async () => { await A.poll(); await B.poll(); };
    const waitFor = async (f, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { await pollBoth(); if (await f()) return true; await sleep(40); } return false; };
    await settle(); await pollBoth();
    ok(A.calls.some(([m, p]) => m === 'GET' && p === '/api/calls?rtc=1'), 'calls: a page that can call polls GET /api/calls?rtc=1 with its state (the heartbeat a ring waits for)');
    await A.sb.ui.go('chat', B.did); await settle(); await A.poll();
    ok(A.callBtn() !== undefined, 'calls: a Call button in a person\'s chat, online');
    // A WebView without WebRTC (WebKitGTK 2.48 on some distributions, apps/gtk/README.md): no Call button, no heartbeat.
    const rtcWas = A.sb.RTCPeerConnection;
    delete A.sb.RTCPeerConnection; A.calls.length = 0; await A.poll(); await A.poll();
    ok(A.callBtn() === undefined && !A.calls.some(([, p]) => p.startsWith('/api/calls')), 'calls: no RTCPeerConnection here (WebKitGTK without WebRTC): no Call button, no GET /api/calls');
    A.sb.RTCPeerConnection = rtcWas; await A.poll(); await A.poll();
    A.peer.online = false; await A.poll(); await A.poll();
    ok(A.callBtn() === undefined, 'calls: none while they are offline (presence-gated)');
    A.peer.online = true; await A.poll(); await A.poll();
    // Kinds (UI-API.md "Kinds"): bob a support desk (said at pairing, or set): the label under his name, no Call button.
    A.peer.kind = 'desk'; await A.poll(); await A.poll();
    const whoA = () => A.root.all().find((e) => e.className === 'who')?.textContent ?? '';
    ok(A.callBtn() === undefined && whoA().includes('support desk'), `kinds: a support desk's chat: "support desk" under its name, no Call button (${whoA()})`);
    A.peer.kind = 'agent'; await A.poll(); await A.poll();
    ok(A.callBtn() === undefined && whoA().includes('agent') && !whoA().includes('support desk'), `kinds: an agent's chat: "agent", no Call button (${whoA()})`);
    A.peer.kind = 'person'; await A.poll(); await A.poll();
    ok(A.callBtn() !== undefined && !/agent|desk/.test(whoA()), 'kinds: a person again: the Call button back, no label');
    // "Always relay my media": Settings → Privacy (UX review 10: no longer under Chats), its cost said; on, with no TURN from
    // this relay, a call fails at once.
    await A.sb.ui.go('set-chats'); await settle(); await A.poll();
    ok(!A.root.all().some((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'Always relay my media'), 'relay media: no longer under Settings → Chats and history');
    await A.sb.ui.go('set-privacy'); await settle(); await A.poll(); await settle();
    const relaySw = () => A.root.all().find((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'Always relay my media');
    const relayHelp = () => relaySw()?.parentNode?.parentNode?.textContent ?? '';
    ok(relaySw() && relaySw().checked === false && A.root.textContent.includes('Privacy'), 'relay media: a switch in Settings → Privacy, off by default');
    relaySw().checked = true; fire(relaySw(), 'change'); await settle(); await A.poll(); await A.poll();
    ok(A.settings.relay_media === true && relaySw()?.checked === true && /through the relay host/.test(A.root.textContent) && /how much, not what/.test(A.root.textContent) && /slower/.test(A.root.textContent),
      `relay media on: POST /api/settings {relay_media: true}; its help says the cost (${relayHelp().slice(0, 200)})`);
    await A.sb.ui.go('chat', B.did); await settle(); await A.poll();
    const made = net.made;
    await A.callBtn().click(); await settle();
    ok(await waitFor(() => A.shows(CM.RELAY_ONLY)) && net.made === made && !A.sent.some((x) => x.typ === 'ring'), `relay media on, this relay offers no TURN: the call fails at once, "${CM.RELAY_ONLY}", nothing rung`, A.screen()?.textContent);
    await A.cbtn('Close')?.click(); await settle();
    A.settings.relay_media = false; await A.poll(); await A.poll();
    // 1. A call: Calling…, Ringing…, the ring at bob's, Accept, active both sides, Mute, Hang up, the lines.
    await A.callBtn().click(); await settle();
    ok(await waitFor(() => A.shows('Ringing…') && A.shows('bob')), 'calls: the caller\'s screen, "Ringing…" once bob\'s side rings', A.screen()?.textContent);
    ok(A.backs.length === 1 && A.backs[0].on === true && A.tones(440) === 0, 'ringback: the phone app\'s host plays it at "Ringing…" (can.ringback), the page none', JSON.stringify(A.backs));
    ok(A.asked?.audio?.echoCancellation === true && A.asked.audio.noiseSuppression === true && A.asked.audio.autoGainControl === true, 'calls: the microphone asked with echo cancellation, noise suppression and gain');
    ok(await waitFor(() => B.shows('Incoming call') && B.shows('alice') && B.cbtn('Accept') && B.cbtn('Decline')), 'calls: the callee\'s screen: the name, Incoming call, Accept, Decline', B.screen()?.textContent);
    ok(B.shows('Your words with them') && B.screen().all().some((e) => e.className === 'words4'), 'calls: the pairing\'s four words on the call screen (compared once, every call)');
    await B.cbtn('Accept').click(); await settle();
    ok(await waitFor(() => A.shows('· Direct') && B.shows('· Direct') && A.cbtn('Hang up') && B.cbtn('Hang up')), 'calls: active on both sides: the timer, "Direct", Hang up', `${A.screen()?.textContent} / ${B.screen()?.textContent}`);
    ok(B.cbtn('Mute') && !B.cbtn('Speaker'), 'calls: Mute; no Speaker where the shell has none (a tab)');
    ok(A.backs.length === 2 && A.backs[1].on === false, 'ringback: off once answered', JSON.stringify(A.backs));
    // The audio output (alice: the phone app's routes): one control, the output in use; three outputs: a tap opens the choices.
    const isOut = (e) => e.tagName === 'BUTTON' && String(e.attrs['aria-label'] ?? '').startsWith('Audio output');
    const outBtn = (P) => P.screen()?.all().find(isOut);
    const choices = () => A.screen()?.all().find((e) => e.className === 'calloutputs');
    const choice = (t) => choices()?.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === t);
    ok(await waitFor(() => outBtn(A)?.attrs['aria-label'] === 'Audio output: Bluetooth') && A.routeAsked[0] === undefined && !outBtn(B) && !choices(),
      'calls: the audio output on the phone app\'s call screen, the headset the call started on (asked once); none in a tab', A.screen()?.textContent);
    await outBtn(A).click(); await settle();
    ok(outBtn(A)?.attrs['aria-expanded'] === 'true' && choice('Phone') && choice('Speaker') && choice('Bluetooth')?.attrs['aria-pressed'] === 'true', 'calls: three outputs: the control opens Phone, Speaker, Bluetooth (the one in use pressed)');
    await choice('Speaker').click(); await settle();
    ok(await waitFor(() => outBtn(A)?.attrs['aria-label'] === 'Audio output: Speaker') && A.routeAsked.at(-1) === 'speaker' && !choices(), 'calls: Speaker chosen → POST /api/calls/route {to: "speaker"}; the choices close');
    A.R.available = ['earpiece', 'speaker']; A.onRoute({ ...A.R }); await settle();
    await outBtn(A).click(); await settle();
    ok(await waitFor(() => outBtn(A)?.attrs['aria-label'] === 'Audio output: Phone') && A.routeAsked.at(-1) === 'earpiece' && !choices(), 'calls: two outputs (the headset gone, said by the shell): a tap takes the other one');
    A.onRoute({ ...A.R, held: true }); await settle();
    ok(A.shows('On hold: another call') && A.sb.ui && A.screen().all().some((e) => e.tagName === 'AUDIO' && e.muted === true), 'calls: another call holds the device\'s audio: "On hold: another call", the far end\'s sound muted', A.screen()?.textContent);
    A.onRoute({ ...A.R, held: false }); await settle();
    ok(!A.shows('On hold') && A.cbtn('Mute'), 'calls: the audio back: the call as it was');
    await A.cbtn('Mute').click(); await settle();
    ok(A.cbtn('Unmute')?.attrs['aria-pressed'] === 'true', 'calls: Mute pressed, the button says Unmute');
    const bars = (P) => P.screen()?.all().find((e) => String(e.className).startsWith('callbars'));
    ok(await waitFor(() => bars(A)?.attrs['aria-label'] === 'Good connection' && bars(A).all().filter((e) => e.className === 'on').length === 3), 'calls: the signal, three bars (Good connection), from the far end\'s reports');
    net.loss = 0.2;
    ok(await waitFor(() => bars(A)?.attrs['aria-label'] === 'Poor connection' && bars(A).all().filter((e) => e.className === 'on').length === 1), 'calls: a lossy link (20 %): one bar (Poor connection)');
    net.loss = 0;
    // Wi-Fi to mobile data: the path fails; "Reconnecting…" on both screens, the call screen kept; then Direct again.
    const sawR = { a: false, b: false };
    net.fail();
    ok(await waitFor(() => { sawR.a ||= A.shows('Reconnecting…'); sawR.b ||= B.shows('Reconnecting…'); return sawR.a && sawR.b; }, 3000) || (sawR.a || sawR.b), 'calls: roaming: "Reconnecting…" on the call screen', `${A.screen()?.textContent} / ${B.screen()?.textContent}`);
    ok(await waitFor(() => A.shows('· Direct') && B.shows('· Direct')), 'calls: roaming: the restart connects, the call goes on');
    await sleep(1100); await pollBoth();
    // Away from the call screen (0.1.23: no way to reach the rest of the app during a call): its Back goes to the chat,
    // the call runs on, the call bar on every screen (the time, Mute, Hang up), its tap back to the call; the system Back too.
    ok(A.cbtn('Back to the chat') && A.H.state?.call === true && !A.barOn(), 'call screen: a Back control; its own history entry while it is up; no bar', JSON.stringify(A.H.state));
    await A.cbtn('Back to the chat')?.click(); await settle(); await sleep(30); await settle();
    ok(A.screen().hidden === true && A.barOn() && A.view() === 'chat' && !A.H.state?.call && A.body.attrs['data-call'] === '', 'call screen\'s Back: the screen hidden, its chat shown, the call bar on top', `${A.view()} ${JSON.stringify(A.H.state)}`);
    const barText = () => A.bar()?.textContent ?? '';
    ok(/^In a call with bob · \d+:\d\d · tap to return$/.test(barText()) && A.bbtn('Unmute')?.attrs['aria-pressed'] === 'true' && A.bbtn('Hang up'), `call bar: "In a call with bob · m:ss · tap to return", Mute (pressed on the screen before: Unmute), Hang up (${barText()})`);
    const t1 = barText();
    ok(await waitFor(() => barText() !== t1 && A.line.view()?.state === 'active' && B.shows('· Direct')), `call bar: the call runs on while away, the time counting (${t1} → ${barText()})`);
    await A.bbtn('Unmute')?.click(); await settle();
    ok(A.bbtn('Mute')?.attrs['aria-pressed'] === 'false' && A.line.view()?.state === 'active', 'call bar: Unmute there (the microphone on again), the bar says Mute');
    await A.bbtn('Mute')?.click(); await settle();
    ok(A.bbtn('Unmute')?.attrs['aria-pressed'] === 'true' && A.line.view()?.state === 'active', 'call bar: Mute there, the bar says Unmute');
    await A.sb.ui.go('set-privacy'); await settle(); await A.poll();
    ok(A.barOn() && A.view() === 'set-privacy' && A.screen().hidden === true, 'call bar: on another screen too (Settings → Privacy)');
    await A.bar()?.all().find((e) => e.className === 'callbar-go')?.click(); await settle();
    ok(A.screen().hidden === false && !A.barOn() && A.shows('· Direct') && A.H.state?.call === true && A.body.attrs['data-call'] === undefined, 'call bar\'s tap: the call screen again, the bar gone', JSON.stringify(A.H.state));
    await A.sysBack(); await A.poll();
    ok(A.screen().hidden === true && A.barOn() && A.view() === 'chat' && A.line.view()?.state === 'active', 'the system Back on the call screen: the same, the call runs on, its chat, the bar', `${A.view()} ${A.screen().hidden}`);
    await A.bar()?.all().find((e) => e.className === 'callbar-go')?.click(); await settle();
    ok(A.screen().hidden === false && !A.barOn(), 'the bar\'s tap: back on the call screen');
    await A.cbtn('Back to the chat')?.click(); await settle(); await sleep(30); await settle();
    // Hang up from the bar: the call ends, the bar goes (no call screen shown for its end while away).
    await A.bbtn('Hang up')?.click(); await settle();
    ok(await waitFor(() => !A.barOn() && A.screen().hidden === true && A.line.view()?.state === 'ended') && A.body.attrs['data-call'] === undefined, 'call bar: Hang up there ends the call; the bar gone, no call screen');
    ok(await waitFor(() => A.lines.at(-1)?.text?.startsWith('Call · 0:0') && B.lines.at(-1)?.text?.startsWith('Call · 0:0')), 'calls: Hang up: "Call · 0:0x" in both chats', JSON.stringify([A.lines.at(-1), B.lines.at(-1)]));
    ok(await waitFor(() => B.shows('Call ended')), 'calls: the far side says "Call ended"', B.screen()?.textContent);
    ok(await waitFor(() => A.screen()?.hidden === true && B.screen()?.hidden === true), 'calls: then the call screen goes');
    A.sb.ui.go('chat', B.did); await settle(); await A.poll(); await A.poll();
    ok(A.root.all().some((e) => e.className === 'callline out' && e.textContent.includes('Call · 0:0')), 'calls: the line in the chat, as a call line (never a bubble)');
    await sleep(1300);
    // ---- Video (design/calls.md "Video"): Camera beside Mute (the camera asked at the tap only), the far end full screen,
    // this side in a tile (dragged to a corner, or a tap to the next one), Switch camera with two cameras, "alice turned the
    // camera on", Back to the bar (this side's camera stopped, nothing sent, still receiving), a weak link's pause, the camera
    // off, a refused camera (the call stays audio), the end. Video off on both sides: the screen as an audio call's.
    {
      await A.sb.ui.go('chat', B.did); await settle(); await A.poll();
      await A.callBtn()?.click(); await settle();
      ok(await waitFor(() => B.cbtn('Accept')), 'video: a call rings');
      await B.cbtn('Accept').click(); await settle();
      ok(await waitFor(() => A.shows('· Direct') && B.shows('· Direct')), 'video: the call active');
      const cam = (P) => P.screen()?.all().find((e) => e.tagName === 'BUTTON' && e.attrs['aria-label'] === 'Camera');
      const tileOf = (P) => P.screen()?.all().find((e) => String(e.className).startsWith('calltile'));
      const stageOf = (P) => P.screen()?.all().find((e) => e.className === 'callvid');
      const labels = (P) => P.screen()?.all().find((e) => e.className === 'btns')?.all().filter((e) => e.tagName === 'BUTTON').map((e) => e.attrs['aria-label'] ?? e.textContent) ?? [];
      ok(cam(A)?.attrs['aria-pressed'] === 'false' && cam(A).textContent === 'Camera' && !tileOf(A) && !stageOf(A) && A.screen().attrs['data-video'] === undefined && A.vasked === undefined
        && labels(A).slice(0, 2).join() === 'Mute,Camera' && labels(A).at(-1) === 'Hang up' && !A.cbtn('Switch camera') && A.shows('· Direct') && A.screen().all().some((e) => e.className === 'av lg' || String(e.className).includes('lg')),
        'video: off both sides: the screen as an audio call\'s (the picture, the timer, Mute, the output, Hang up) with Camera beside Mute; nothing asked', labels(A).join());
      await cam(A).click(); await settle();
      ok(A.vasked?.video?.facingMode === 'user' && A.vasked.audio === false && A.vasked.video.frameRate?.max === 15 && A.vasked.video.width?.ideal === 320, 'video: Camera asks the camera at the tap: the front one, 320 wide, 15 fps, no microphone', JSON.stringify(A.vasked));
      ok(await waitFor(() => tileOf(A) && cam(A)?.attrs['aria-pressed'] === 'true' && tileOf(A).className.includes('mirror')), 'video: this side in a tile (mirrored: the front camera), Camera pressed');
      ok(await waitFor(() => stageOf(B) && B.screen().attrs['data-video'] === '' && B.shows('alice turned the camera on')), 'video: the callee: alice full screen, "alice turned the camera on"', B.screen()?.textContent);
      ok(A.screen().attrs['data-video'] === undefined && !stageOf(A), 'video: the caller: bob\'s camera off, no full-screen video there (the picture as before)');
      const c0 = tileOf(A).className;
      await tileOf(A).click(); await settle();
      ok(c0.includes('c0') && tileOf(A).className.includes('c1') && tileOf(A).attrs['aria-label'] === 'Your camera. Tap to move it to another corner.', 'video: the tile, a button: a tap moves it to the next corner (no drag needed)', tileOf(A).className);
      A.sb.innerWidth = 400; A.sb.innerHeight = 800;
      const ev = (t, x, y) => { for (const f of tileOf(A).on[t] ?? []) f({ clientX: x, clientY: y, pointerId: 1 }); };
      ev('pointerdown', 60, 120); ev('pointermove', 200, 400); ev('pointermove', 370, 700);
      ok(String(tileOf(A).style.transform).startsWith('translate('), 'video: the tile follows a drag');
      ev('pointerup', 370, 700); await settle();
      await tileOf(A).click(); await settle();
      ok(tileOf(A).className.includes('c3') && tileOf(A).style.transform === '', 'video: let go near the bottom right: it settles in that corner (the click after a drag moves nothing)', tileOf(A).className);
      ok(await waitFor(() => A.cbtn('Switch camera')) && !B.cbtn('Switch camera'), 'video: Switch camera where the device has two cameras; not in a tab with one (and not before the camera is on)');
      await A.cbtn('Switch camera').click(); await settle();
      ok(await waitFor(() => A.vasked.video.facingMode === 'environment' && tileOf(A) && !tileOf(A).className.includes('mirror')), 'video: Switch camera: the back one, not mirrored');
      await cam(B).click(); await settle();
      ok(await waitFor(() => stageOf(A) && A.screen().attrs['data-video'] === '' && tileOf(B) && A.shows('bob turned the camera on')), 'video: both on: each sees the other full screen and itself in the tile', A.screen()?.textContent);
      // Back: the bar (as for an audio call), this side's camera stopped and nothing sent; the far end's video still received.
      await A.cbtn('Back to the chat')?.click(); await settle(); await sleep(30); await settle();
      ok(A.screen().hidden === true && A.barOn() && /^In a call with bob · \d+:\d\d · tap to return$/.test(A.bar()?.textContent ?? ''), 'video: Back: the screen hidden, the call bar as for an audio call', A.bar()?.textContent);
      ok(await waitFor(() => B.shows('alice\'s video is paused')) && net.cameras.filter((t) => t.facing === 'environment').every((t) => t.stopped) && stageOf(A)?.srcObject,
        'video: away, this side\'s camera stopped and nothing sent (bob sees "alice\'s video is paused"); bob\'s video still received', B.screen()?.textContent);
      await A.bar()?.all().find((e) => e.className === 'callbar-go')?.click(); await settle();
      ok(await waitFor(() => !B.shows('video is paused') && tileOf(A) && net.cameras.at(-1).facing === 'environment' && !net.cameras.at(-1).stopped), 'video: back on the screen: the camera again, sending, the tile back');
      // A weak link: video paused before audio suffers; then back.
      net.loss = 0.2;
      ok(await waitFor(() => A.shows('Video paused: weak connection') && B.shows('Video paused: weak connection')), 'video: a weak link: "Video paused: weak connection" on both screens', A.screen()?.textContent);
      ok(A.shows('Hang up') && A.line.view()?.state === 'active', 'video: the call goes on');
      net.loss = 0;
      ok(await waitFor(() => !A.shows('Video paused') && !B.shows('Video paused'), 6000), 'video: clean again: sending again');
      // The camera off: the tile here goes, alice's video there goes; bob's still shown here.
      await cam(A).click(); await settle();
      ok(await waitFor(() => !tileOf(A) && cam(A)?.attrs['aria-pressed'] === 'false' && !stageOf(B) && B.screen().attrs['data-video'] === undefined && stageOf(A)), 'video: Camera off: the tile gone, alice\'s video gone on bob\'s screen, bob\'s still on alice\'s');
      // A refused camera (bob's browser): said, the call stays audio.
      await cam(B).click(); await settle();
      ok(await waitFor(() => !tileOf(B) && !stageOf(A)), 'video: bob\'s camera off too: both screens as an audio call\'s');
      B.camDeny = true;
      await cam(B).click(); await settle();
      ok(await waitFor(() => B.shows('The camera is off for this page: allow it in the browser\'s site settings, then tap Camera.')) && !tileOf(B) && cam(B)?.attrs['aria-pressed'] === 'false' && B.line.view()?.state === 'active',
        'video: the camera refused: said on the screen, Camera not pressed, the call goes on as audio', B.screen()?.textContent);
      await A.cbtn('Hang up').click(); await settle();
      ok(await waitFor(() => B.shows('Call ended')) && net.cameras.every((t) => t.stopped) && ![...net.pcs].length, 'video: Hang up: the call and its video end, every camera stopped, every connection closed');
      ok(await waitFor(() => A.screen()?.hidden === true && B.screen()?.hidden === true), 'video: then the call screen goes');
      B.camDeny = false;
      await sleep(1300);
    }
    // Ringback where it cannot sound (the phone app's shell says sound: false): said on the screen, the headset named.
    A.rbSound = false; A.R.available = ['earpiece', 'speaker', 'bluetooth']; A.R.current = 'bluetooth';
    await A.sb.ui.go('chat', B.did); await settle(); await A.poll();
    await A.callBtn().click(); await settle();
    ok(await waitFor(() => A.shows('Ringing, no sound on this headset')), 'ringback: none can sound on the headset: "Ringing, no sound on this headset"', A.screen()?.textContent);
    ok(await waitFor(() => B.cbtn('Decline')), 'calls: ringing (no ringback sound there)');
    // Back while it rings (2026-12-05: minimise it to a call bar, answer or hang up later): the ring minimised to the bar,
    // the screen under it kept; the bar says who calls, Answer, Decline; its tap the ringing screen again.
    const ringAt = B.view(), ctxRing = B.acs.at(-1), ringBack = backOf(B.sb); await settle(); await sleep(20); await settle();
    const barB = () => B.bar()?.textContent ?? '';
    ok(ringBack === 'page' && B.screen().hidden === true && B.barOn() && B.view() === ringAt && barB() === 'alice is calling · tap to return' && B.bbtn('Answer') && B.bbtn('Decline') && !B.bbtn('Mute') && !B.bbtn('Hang up'),
      `the system Back while a call rings (incoming): the screen under it stays, the bar "alice is calling · tap to return", Answer, Decline (${ringBack}, ${B.view()}, ${barB()})`);
    ok(ctxRing && ctxRing.closed === false && B.line.view()?.state === 'incoming' && A.backs.at(-1)?.on === true, 'ringing minimised: the ring sounds on (the page\'s ring not stopped), the call still rings at the caller');
    await B.bar()?.all().find((e) => e.className === 'callbar-go')?.click(); await settle();
    ok(B.screen().hidden === false && !B.barOn() && B.cbtn('Accept') && B.cbtn('Decline') && B.cbtn('Back'), 'the ringing bar\'s tap: the ringing screen again (Accept, Decline, its Back), the bar gone');
    await B.cbtn('Back')?.click(); await settle();
    ok(B.screen().hidden === true && B.barOn() && B.view() === ringAt, 'the ringing screen\'s own Back: minimised the same way');
    const declB = B.calls.length;
    await B.bbtn('Decline')?.click(); await settle();
    ok(B.calls.slice(declB).some(([m, p]) => m === 'POST' && p === '/api/calls/decline'), 'the ringing bar\'s Decline: POST /api/calls/decline, as the screen\'s Decline');
    ok(await waitFor(() => A.shows('bob declined')) && A.backs.at(-1)?.on === false, 'ringback: off at Decline', JSON.stringify(A.backs.slice(-2)));
    ok(await waitFor(() => !B.barOn() && B.screen().hidden === true) && B.body.attrs['data-call'] === undefined, 'the ringing bar declined: the bar gone, no call screen');
    const endBack = backOf(A.sb); await settle();
    ok(endBack === 'page' && A.screen().hidden === true, `the system Back on a call's end screen: its Close (${endBack}, ${A.screen().hidden})`);
    A.rbSound = true;
    await sleep(1300); await pollBoth();
    // Outgoing, minimised while it rings: Back to the chat, the bar "Calling bob… · tap to return", Hang up (no Mute); the
    // ringback sounds on. Bob minimises his ring too, Answers from the bar: connected, both bars the in-call bar.
    await A.sb.ui.go('chat', B.did); await settle(); await A.poll(); await A.poll();
    await A.callBtn().click(); await settle();
    ok(await waitFor(() => A.shows('Ringing…') && B.cbtn('Accept')), 'calls: ringing for the minimised try', A.screen()?.textContent);
    ok(A.cbtn('Back to the chat') && A.H.state?.call === true, 'the outgoing ringing screen: its Back, its own history entry', JSON.stringify(A.H.state));
    await A.sysBack(); await A.poll();
    const barA = () => A.bar()?.textContent ?? '';
    ok(A.screen().hidden === true && A.barOn() && A.view() === 'chat' && !A.H.state?.call && barA() === 'Calling bob… · tap to return' && A.bbtn('Hang up') && !A.bbtn('Mute') && !A.bbtn('Answer'),
      `the system Back while it rings (outgoing): its chat, the bar "Calling bob… · tap to return", Hang up (${A.view()}, ${barA()})`);
    ok(A.backs.at(-1)?.on === true && A.line.view()?.state === 'ringing', 'outgoing ringing minimised: the ringback on as before, still ringing');
    await A.bar()?.all().find((e) => e.className === 'callbar-go')?.click(); await settle();
    ok(A.screen().hidden === false && !A.barOn() && A.shows('Ringing…') && A.H.state?.call === true, 'the outgoing bar\'s tap: the ringing screen again, its history entry back', JSON.stringify(A.H.state));
    await A.sysBack(); await A.poll();
    ok(A.barOn() && A.view() === 'chat', 'minimised again');
    const bAt = B.view(); await backOf(B.sb); await settle(); await sleep(20); await settle();
    ok(B.barOn() && B.view() === bAt && B.bbtn('Answer'), 'bob minimises his ring');
    const accB = B.calls.length;
    await B.bbtn('Answer')?.click(); await settle();
    ok(await until(() => B.calls.slice(accB).some(([m, p]) => m === 'POST' && p === '/api/calls/accept'), 5000), 'the ringing bar\'s Answer: POST /api/calls/accept, as the screen\'s Accept');
    ok(await waitFor(() => /^In a call with bob · \d+:\d\d · tap to return$/.test(barA()) && /^In a call with alice · \d+:\d\d · tap to return$/.test(barB()) && A.bbtn('Mute') && B.bbtn('Mute')) && A.screen().hidden === true && B.screen().hidden === true,
      `connected while minimised: both bars the in-call bar (time, Mute, Hang up), no call screen (${barA()} / ${barB()})`);
    ok(A.backs.at(-1)?.on === false, 'ringback off once answered (minimised too)');
    const endA = A.calls.length;
    await A.bbtn('Hang up')?.click(); await settle();
    ok(A.calls.slice(endA).some(([m, p]) => m === 'POST' && p === '/api/calls/end'), 'the bar\'s Hang up: POST /api/calls/end, as the screen\'s');
    ok(await waitFor(() => !A.barOn() && !B.barOn() && A.line.view()?.state === 'ended'), 'ended while minimised: both bars gone');
    await sleep(1300); await pollBoth();
    // Outgoing minimised, Hang up from the bar while it rings: the ring at bob's stops, the bar gone.
    await A.callBtn().click(); await settle();
    ok(await waitFor(() => A.shows('Ringing…') && B.cbtn('Accept')), 'calls: ringing for the cancelled try');
    await A.sysBack(); await A.poll();
    const endA2 = A.calls.length;
    await A.bbtn('Hang up')?.click(); await settle();
    ok(A.calls.slice(endA2).some(([m, p]) => m === 'POST' && p === '/api/calls/end') && await waitFor(() => !A.barOn() && !B.cbtn('Accept') && A.backs.at(-1)?.on === false), 'outgoing bar\'s Hang up while it rings: the call cancelled, its ring gone at bob\'s, the bar gone');
    await sleep(1300); await pollBoth();
    // A tab (bob): the page's own ringback, generated (440 and 480 Hz), stopped at the end; no Web Audio: said.
    await B.sb.ui.go('chat', A.did); await settle(); await B.poll();
    const acs0 = B.acs.length;
    await B.callBtn().click(); await settle();
    ok(await waitFor(() => B.shows('Ringing…') && B.tones(440) > 0 && B.tones(480) > 0), 'ringback in a tab: the page\'s own tone (440 and 480 Hz) while it rings there', `${B.screen()?.textContent} ${B.acs.length}`);
    const ctxB = B.acs[B.acs.length - 1];
    ok(await waitFor(() => A.cbtn('Decline')), 'calls: ringing at alice');
    await A.cbtn('Decline').click(); await settle();
    ok(await waitFor(() => B.shows('alice declined')) && ctxB.closed === true && B.acs.length === acs0 + 1, 'ringback in a tab: stopped (its context closed) at Decline');
    await sleep(1300); await pollBoth();
    const acWas = B.sb.AudioContext; delete B.sb.AudioContext;
    await B.callBtn().click(); await settle();
    ok(await waitFor(() => B.shows('Ringing, no sound here')), 'ringback in a tab without Web Audio: "Ringing, no sound here"', B.screen()?.textContent);
    ok(await waitFor(() => A.cbtn('Decline')), 'calls: ringing at alice again');
    await A.cbtn('Decline').click(); await settle();
    ok(await waitFor(() => B.shows('alice declined')), 'calls: declined');
    B.sb.AudioContext = acWas;
    await sleep(1300); await pollBoth();
    // 2. Decline.
    await A.sb.ui.go('chat', B.did); await settle(); await A.poll();
    await A.callBtn().click(); await settle();
    ok(await waitFor(() => B.cbtn('Decline')), 'calls: ringing again');
    await B.cbtn('Decline').click(); await settle();
    ok(await waitFor(() => A.shows('bob declined') && A.lines.at(-1)?.text === 'Declined' && B.lines.at(-1)?.text === 'Declined'), 'calls: Decline: "bob declined" on the caller\'s screen, "Declined" in both chats', A.screen()?.textContent);
    await sleep(1300); await pollBoth();
    // 3. Glare: both press Call at once (the rings cross at the relay); one call, connected; the dropped one leaves no line.
    const hold = [];
    for (const P of [A, B]) { const s = P.line.send; P.line.send = (to, c) => (c.typ === 'ring' ? (hold.push(() => s(to, c)), Promise.resolve({ status: 'sent' })) : s(to, c)); P.unhold = () => { P.line.send = s; }; }
    await B.sb.ui.go('chat', A.did); await settle(); await B.poll();
    const nA = A.lines.length, nB = B.lines.length;
    await Promise.all([A.callBtn().click(), B.callBtn().click()]); await settle();
    await until(() => hold.length === 2, 3000);
    A.unhold(); B.unhold();
    for (const f of hold.splice(0)) await f();
    ok(await waitFor(() => A.shows('· Direct') && B.shows('· Direct')), 'calls: glare: both pressed Call, one call stands, connected on both sides', `${A.screen()?.textContent} / ${B.screen()?.textContent}`);
    ok(A.line.view().id === B.line.view().id && A.line.view().id === (A.did < B.did ? A.sent.find((x) => x.typ === 'ring' && x.id === A.line.view().id)?.id : B.sent.find((x) => x.typ === 'ring' && x.id === A.line.view().id)?.id), 'calls: glare: the smaller DID\'s call');
    await B.cbtn('Hang up').click(); await settle();
    ok(await waitFor(() => A.lines.length === nA + 1 && B.lines.length === nB + 1 && A.lines.at(-1).text.startsWith('Call · ')), 'calls: glare: one line each when it ends', JSON.stringify([A.lines.slice(nA), B.lines.slice(nB)]));
    await sleep(1300); await pollBoth();
    // 4. No direct path: accepted, ICE never answers: "Could not connect directly from these two networks."
    net.direct = false;
    await A.callBtn().click(); await settle();
    ok(await waitFor(() => B.cbtn('Accept')), 'calls: ringing for the no-path try');
    await B.cbtn('Accept').click(); await settle();
    ok(await waitFor(() => A.shows(CM.NO_PATH) || B.shows(CM.NO_PATH), 8000), `calls: no direct path: "${CM.NO_PATH}" (no TURN in the free tier)`, `${A.screen()?.textContent} / ${B.screen()?.textContent}`);
    ok(await waitFor(() => A.lines.at(-1)?.text === 'Could not connect' && B.lines.at(-1)?.text === 'Could not connect'), 'calls: no direct path: "Could not connect" in both chats');
    net.direct = true;
    await sleep(1300); await pollBoth();
    // 4b. Bob's phone in another app's call (his shell's ring says busy): nothing rings there; "bob is on another call" here.
    const alertWas = B.line.alert;
    B.line.alert = (x) => (x.on ? Promise.resolve({ busy: true }) : undefined);
    await A.callBtn().click(); await settle();
    let bSaw = false;
    ok(await waitFor(() => { bSaw ||= Boolean(B.screen() && !B.screen().hidden && /Incoming|another call|Missed/.test(B.screen().textContent)); return A.shows('bob is on another call'); })
      && B.lines.at(-1)?.text === 'Missed call' && A.lines.at(-1)?.text === 'Busy' && !bSaw && B.line.view() === null,
      'calls: busy elsewhere: the caller sees "bob is on another call", bob a "Missed call" line, no call screen at all there', `${A.screen()?.textContent} / ${B.screen()?.textContent}`);
    B.line.alert = alertWas;
    // 4c. "Ring this device for calls" (Settings → Notifications, this device's own): on by default, one sentence under it
    // (the other when this is the only device); off: nothing rings or shows here, the caller hears "Ringing…" then "No answer".
    await sleep(1300); await pollBoth();
    await A.cbtn('Close')?.click(); await settle();
    const ringSw = () => B.root.all().find((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'Ring this device for calls');
    const notifyAgain = async () => { await B.sb.ui.go('settings'); await settle(); await B.sb.ui.go('set-notify'); await settle(); await B.poll(); await settle(); };
    await notifyAgain();
    ok(ringSw()?.checked === true && B.root.textContent.includes('Calls to you still ring your other devices.') && !B.root.textContent.includes('no other device'),
      'ring this device: a switch in Settings → Notifications, on by default; "Calls to you still ring your other devices."');
    B.alone = true; await notifyAgain();
    ok(ringSw()?.checked === true && B.root.textContent.includes('You have no other device: calls to you will not ring anywhere.') && !B.root.textContent.includes('still ring your other'),
      'ring this device, the only device (ring_alone): "You have no other device: calls to you will not ring anywhere."');
    B.alone = false;
    const rs0 = B.calls.length;
    ringSw().checked = false; fire(ringSw(), 'change'); await settle(); await B.poll();
    ok(B.settings.ring_calls === false && ringSw()?.checked === false && B.calls.slice(rs0).some(([m, p]) => m === 'POST' && p === '/api/settings'), 'ring this device off: POST /api/settings {ring_calls: false}, the switch off');
    await notifyAgain();
    ok(ringSw()?.checked === false, 'ring this device off: still off when the screen is opened again (read back from GET /api/settings)');
    await A.sb.ui.go('chat', B.did); await settle(); await A.poll();
    const ra = B.alerts?.length ?? 0, rl = A.lines.length;
    await A.callBtn().click(); await settle();
    let bSeen = false;
    const bLooks = () => { bSeen ||= Boolean((B.screen() && !B.screen().hidden && /Incoming|alice/.test(B.screen().textContent)) || B.barOn()); };
    ok(await waitFor(() => { bLooks(); return A.shows('Ringing…'); }), 'ring this device off: the caller hears "Ringing…" as before', A.screen()?.textContent);
    ok(await waitFor(() => { bLooks(); return A.lines.length > rl && A.lines.at(-1)?.text === 'No answer'; }) && B.lines.at(-1)?.text === 'Missed call' && !bSeen && B.line.view() === null && (B.alerts?.length ?? 0) === ra,
      'ring this device off: no incoming call screen nor bar here; the caller\'s "No answer", a "Missed call" line here', `${A.lines.at(-1)?.text} / ${B.lines.at(-1)?.text} / ${bSeen}`);
    await sleep(1300); await pollBoth();
    await A.cbtn('Close')?.click(); await settle();
    delete B.settings.ring_calls; await B.poll();
    // 5. "Can call me": the contact's switch, the only control (2026-11-27): off until switched on, no default for all.
    await B.sb.ui.go('chat-info', A.did); await settle(); await B.poll();
    const canSw = () => B.root.all().find((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'Can call me');
    ok(canSw()?.checked === true && B.root.textContent.includes('Their calls ring here'), 'calls: Chat info: "Can call me", on (switched on for alice)');
    canSw().checked = false; fire(canSw(), 'change'); await settle(); await B.poll();
    ok(B.allow[A.did] === false && canSw()?.checked === false && B.root.textContent.includes('Off until you switch it on'), 'calls: switched off: kept for that contact (POST /api/calls/allow); "Off until you switch it on"');
    await B.sb.ui.go('set-chats'); await settle(); await B.poll(); await settle();
    ok(!B.root.all().some((e) => e.tagName === 'INPUT' && e.attrs['aria-label'] === 'Contacts can call me') && !B.root.textContent.includes('can call'), 'calls: no default for all in Settings → Chats and history');
    // A standby of bob's (multi-device): its page in a call through the seat. The seat passes the sigelo-call/0 messages on as
    // they are (apps/contact/test-call.mjs), so here alice's Line reaches the standby's directly, under bob's DID.
    {
      const SB = pageOf('bobstandby', 'alice', { standby: true, did: B.did });
      await settle(); await SB.poll(); await SB.poll();
      ok(SB.phoneO?.iceMs === CM.ICE_MS + CM.PROXY_MS && A.phoneO === undefined, `a standby's page: its Phone waits ICE_MS + PROXY_MS (${CM.ICE_MS} + ${CM.PROXY_MS} ms) for its signalling's hop through the seat; a seat's page as before`, JSON.stringify(SB.phoneO));
      ok((await SB.sb.ui.go('chat', A.did), await settle(), await SB.poll(), SB.callBtn() !== undefined), 'a standby\'s page: a Call button in a person\'s chat with no presence known here (the seat has it)');
      SB.peer.online = false; await SB.poll(); await SB.poll();
      ok(SB.callBtn() === undefined, 'a standby\'s page: none for a contact known offline');
      SB.peer.online = null; await SB.poll(); await SB.poll();
      await sleep(1300); await A.poll();
      await A.sb.ui.go('chat', B.did); await settle(); await A.poll();
      await A.callBtn().click(); await settle();
      const sbWait = async (f, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { await A.poll(); await SB.poll(); if (await f()) return true; await sleep(40); } return false; };
      ok(await sbWait(() => SB.cbtn('Accept') && SB.shows('alice')), 'a standby rings: its call screen (Accept, Decline), the caller named', SB.screen()?.textContent);
      const at = SB.view(); await backOf(SB.sb); await settle(); await sleep(20); await settle();
      const barS = () => SB.bar()?.textContent ?? '';
      ok(SB.barOn() && SB.view() === at && barS() === 'alice is calling · tap to return' && SB.bbtn('Answer') && SB.bbtn('Decline'), `a standby's ringing bar: "alice is calling · tap to return", Answer, Decline (${barS()})`);
      const acc = SB.calls.length;
      await SB.bbtn('Answer')?.click(); await settle();
      ok(await sbWait(() => SB.calls.slice(acc).some(([m, p]) => m === 'POST' && p === '/api/calls/accept') && /^In a call with alice · \d+:\d\d · tap to return$/.test(barS()) && SB.bbtn('Mute')), `a standby answers from its ringing bar: connected, the in-call bar (${barS()})`);
      await SB.bbtn('Hang up')?.click(); await settle();
      ok(await sbWait(() => !SB.barOn() && A.line.view()?.state === 'ended' && SB.lines.at(-1)?.text.startsWith('Call · ')), 'a standby hangs up from its bar: ended on both sides, its own chat line');
      await sleep(1300); await A.poll(); await SB.poll();
      // Its own Call: rings alice; the screen "Calling…" there as anywhere.
      await SB.sb.ui.go('chat', A.did); await settle(); await SB.poll();
      await SB.callBtn().click(); await settle();
      ok(await sbWait(() => A.cbtn('Decline') && (SB.shows('Ringing…') || SB.shows('Calling'))), 'a standby\'s Call: the contact rings, its screen says it', SB.screen()?.textContent);
      await A.cbtn('Decline')?.click(); await settle();
      ok(await sbWait(() => SB.shows('alice declined') && SB.lines.at(-1)?.text === 'Declined'), 'declined: said on the standby\'s screen and in its chat');
      world[B.did] = B; SB.line.close();
    }
    for (const P of [A, B]) P.line.close();
  }
}

// ================================================================ 3. router.mjs against the relay
const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(REPO, 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs'))) report(': parts 1 and 2; SKIP the router, no relay checkout (set SIGELO_RELAY_DIR)');
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { accountOf } = await import(pathToFileURL(join(RELAY_DIR, 'db.mjs')).href);
const { keygen } = await import('sigelo');
const nodeLib = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'carrier.mjs')).href);
const { makeRouter, IDENTITY } = await import(pathToFileURL(join(HERE, 'router.mjs')).href), RT = await import(pathToFileURL(join(HERE, 'router.mjs')).href);

const HOST = 'relay.test', CREATED = '2026-10-01T00:00:00Z';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-web-'));
// The vendor whose licences this relay takes (the sealed copy is Pro only: the phone seat's operator gets one below).
const VENDOR = (() => { const sd = (l) => new Uint8Array(createHash('sha256').update(`sigelo-web-test/0 ${l}`).digest()); const k = keygen({ seed: sd('vendor'), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: sd('vendor nonce').slice(0, 16) }); return { did: k.did, secret: k.secret, genesis: k.genesis }; })();
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1,
  park: { lookups: { n: 100000, window: 600 }, parks: { n: 100000, window: 3600 } },   // the suite looks up more short codes than a network may in 10 minutes
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { vendor: VENDOR.did, pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const relayOpts = { relay: HOST, endpoints, shortRelay: HOST, registry: false, retentionDays: 7, backoff: [100, 400] };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-web-test/0 ${l}`).digest());
const hexOf = (b) => Buffer.from(b).toString('hex');
function agent(label) {
  const recovery = keygen({ seed: seed(`${label} recovery`), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} rn`).slice(0, 16) }).key;
  const k = keygen({ seed: seed(label), recovery, created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, store: { v: 'sigelo/0', secret: hexOf(k.secret), genesis: k.genesis, rotations: [], attestations: [], issuers: [] } };
}
// The flush rule, watched: a flush completed between any two PUBLISH or PUBACK (each waits for one),
// and while a flush is held (gate) nothing is published and nothing acknowledged.
const watch = { publishes: 0, acks: 0, unflushed: [], tick: 0 };
async function webApp(a, idb = new FakeIDB(), name = 'app', big = null, calls = null, ropts = {}) {
  const p = await W.webPlatform({ name, indexedDB: idb, mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()), env: { relay: HOST } });
  let flushedAt = 0, sentAt = 0;
  const app = { idb, gate: null, flushing: 0, publishes: 0, acks: 0, delivered: 0 };
  const sending = (what) => { if (flushedAt <= sentAt) watch.unflushed.push(what); sentAt = ++watch.tick; };
  const platform = {
    ...p,
    flush: async () => { app.flushing++; try { if (app.gate) await app.gate.promise; await p.flush(); flushedAt = ++watch.tick; } finally { app.flushing--; } },
    mqtt: (url, opts) => {
      const client = p.mqtt(url, opts), pub = client.publish.bind(client);
      client.publish = (...x) => { watch.publishes++; app.publishes++; sending('PUBLISH'); return pub(...x); };
      let h;
      Object.defineProperty(client, 'handleMessage', { configurable: true, get: () => h, set: (f) => {
        h = (packet, done) => { app.delivered++; f(packet, (e) => { if (!e && packet.qos > 0) { watch.acks++; app.acks++; sending('PUBACK'); } done(e); }); };   // QoS 0 (presence, the market's lane): no PUBACK is sent
      } });
      return client;
    },
    ...(big && { big }),
    ...(calls && { calls }),
  };
  app.platform = platform;
  app.router = makeRouter({ platform, identity: () => a.store, options: relayOpts, ...ropts });
  return app;
}
const gated = (x) => { let open; x.gate = { promise: new Promise((r) => { open = r; }) }; return () => { x.gate = null; open(); }; };
const nodeAgent = (a) => new nodeLib.Carrier({ identity: () => ({ secret: a.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: a.store.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
  ...nodeLib.pathsFor(join(dir, `${a.label}.local.json`)), ...relayOpts, keep: true });

const ADA = agent('ada'), BO = agent('bo'), CY = agent('cy');
let A, B;
// Ada's shell for calls (platform-android.mjs callAudio's shape): the ring answers busy while FC.busy (another app's call),
// the audio route, a missed call's notification (FC.notes).
const FC = { busy: false, notes: [], rings: [], ring: async (x) => { FC.rings.push(x); return { busy: x.on === true && FC.busy }; }, audio: async () => {}, speaker: async () => {},
  route: async () => ({ current: 'earpiece', available: ['earpiece', 'speaker'], held: false }), missed: async (x) => { FC.notes.push(x); } };
try {
  A = await webApp(ADA, undefined, undefined, null, FC); B = await webApp(BO);
  const call = (x, m, p, b) => x.router.call(m, p, b);
  let changes = 0;
  A.router.onChange(() => { changes++; });
  await A.router.start(); await B.router.start();
  ok(A.router.carrier.transport === 'wss' && A.router.carrier.platform === A.platform, 'router: the carrier runs on the web platform, MQTT over WebSocket');
  const st0 = await call(A, 'GET', '/api/state?since=0');
  ok(st0.status === 200 && Object.keys(st0.body).sort().join() === 'call,chats,enrol_words,events,groups,introductions,me,now,pending,seq,standby,transfers' && st0.body.standby === null && st0.body.transfers === null && st0.body.call === null && st0.body.me.did === ADA.did
    && Object.keys(st0.body.me).sort().join() === 'clock_checked,clock_offset,did,error,market,online,picture,pow,pow_capped,pow_confirm,pow_done_ms,relay,retention_days,seat,tier,wallet' && st0.body.me.seat === null && st0.body.me.picture === null && st0.body.me.pow_capped === null
    && JSON.stringify(st0.body.me.wallet) === JSON.stringify({ on: false, prices: false, currency: null }) && JSON.stringify(st0.body.me.market) === '{"on":false}',
  `GET /api/state: UI-API.md's keys, me.did (${JSON.stringify(st0.body).slice(0, 200)})`);
  const me = await call(A, 'GET', '/api/me');
  ok(me.status === 200 && me.body.did === ADA.did && me.body.original === ADA.did && me.body.chain.join() === ADA.did && me.body.key === 'browser' && me.body.identity_file === IDENTITY && me.body.recovery === 'set' && me.body.relay === HOST,
    `GET /api/me: the identity, key "browser" (${JSON.stringify(me.body).slice(0, 160)})`);
  ok(JSON.stringify((await call(A, 'GET', '/api/agents')).body) === '[]' && (await call(A, 'POST', '/api/agents/enrol', { agent: 'x' })).body.error.check === 'agent', 'agents: none in the app; enrol names none (404 agent)');
  const dv = await call(A, 'GET', '/api/devices'), add = await call(A, 'POST', '/api/devices/add', { name: 'x' });
  ok(dv.status === 200 && JSON.stringify(dv.body) === '{"devices":[],"list":null,"adding":[],"joining":null}' && add.status === 409 && add.body.error.check === 'not_here', 'devices: the list empty; adding one here refused (409 not_here)');
  // Multi-device M4: the sealed copy, set at the seat on a computer: here off, its switch and sentence; the restore age a synced setting.
  const vg = await call(A, 'GET', '/api/devices/vault'), vp = await call(A, 'POST', '/api/devices/vault', { on: true });
  const ag0 = await call(A, 'GET', '/api/settings'), agBad = await call(A, 'POST', '/api/settings', { restore_age: 'year' }), ag1 = await call(A, 'POST', '/api/settings', { restore_age: 'day' });
  ok(vg.status === 200 && vg.body.on === false && vg.body.here === false && vg.body.label === 'Keep a sealed copy of my devices and contacts at the relay' && /only its size and when it was refreshed/.test(vg.body.says)
    && vp.status === 409 && vp.body.error.check === 'not_here', `the sealed copy in the app: off, set at the seat on a computer (GET answers, POST 409 not_here) (${JSON.stringify(vg.body)})`);
  ok(ag0.body.restore_age === 'week' && agBad.status === 400 && ag1.status === 200 && ag1.body.restore_age === 'day' && (await call(A, 'POST', '/api/settings', { restore_age: 'week' })).body.restore_age === 'week',
    'the restore age: a week by default; day, week, month or all; anything else 400');
  // The Market switch (Settings → Market): a synced setting, read in state me.market.
  const ms0 = await call(A, 'GET', '/api/settings'), mkBad = await call(A, 'POST', '/api/settings', { market: 'on' }), ms1 = await call(A, 'POST', '/api/settings', { market: true }), mkSt = (await call(A, 'GET', '/api/state')).body.me.market;
  const ms2 = await call(A, 'POST', '/api/settings', { market: false });
  ok(ms0.body.market === false && mkBad.status === 400 && ms1.status === 200 && ms1.body.market === true && JSON.stringify(mkSt) === '{"on":true}' && ms2.body.market === false && (await call(A, 'GET', '/api/state')).body.me.market.on === false,
    `settings: market off by default, true or false (else 400), state me.market {on} (${JSON.stringify([ms0.body.market, mkSt])})`);
  const nr = await call(A, 'GET', '/api/nothing'), nb = await call(A, 'POST', '/api/send', [1]), nc = await call(A, 'POST', '/api/send', { to: 'did:sigelo:zNo', text: 'x' });
  ok(nr.status === 404 && nr.body.error.check === 'route' && nb.status === 400 && nb.body.error.check === 'body' && nc.status === 404 && nc.body.error.check === 'not_contact', 'errors as over HTTP: 404 route, 400 body, 404 not_contact');

  // The market's routes (UI-API.md "Market", market-routes.mjs): no UI yet. Ada sells, Bo searches and asks.
  {
    const jpg = (n, f = 5) => { const x = new Uint8Array(n).fill(f); x.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40]); return Buffer.from(x).toString('base64'); };
    const nt = await call(A, 'GET', '/api/market/notice'), c0 = await call(A, 'GET', '/api/market/catalog');
    ok(nt.status === 200 && nt.body.acked === false && /^You publish this listing yourself, from your own device\./.test(nt.body.text) && c0.body.catalog === null && c0.body.setup === null && c0.body.published === false,
      `market: the notice unread, no catalog, no setup (${JSON.stringify(c0.body)})`);
    const e0 = await call(A, 'POST', '/api/market/entries', { kind: 'offer', cat: '50201706', title: 'Coffee', price: '18.90', vat_rate: 7, unit: 'piece' });
    ok(e0.status === 409 && e0.body.error.check === 'market_setup', 'market: an entry before setup: 409 market_setup');
    const bad = await call(A, 'PUT', '/api/market/catalog', { name: 'Ada', colour: 'red' }), su = await call(A, 'PUT', '/api/market/catalog', { name: 'Ada Roasts', country: 'DE', currency: 'EUR', lang: 'de', hours: null, stripe_key: 'sk_test_12345678' });
    ok(bad.status === 400 && su.status === 200 && su.body.setup.name === 'Ada Roasts' && su.body.setup.stripe_key === true && !JSON.stringify(su.body).includes('sk_test'), 'PUT /api/market/catalog: the setup (a key kept, never shown); an unknown field 400');
    ok(su.body.vat_std === 19 && c0.body.vat_std === null, 'GET/PUT /api/market/catalog: vat_std, the setup country\'s standard VAT rate (DE 19; none before the setup)');
    const cv = await call(A, 'POST', '/api/market/assets', { cover: true, data: jpg(2000), name: 'c.jpg' }), big = await call(A, 'POST', '/api/market/assets', { cover: true, data: jpg(30000) });
    const ga = await call(A, 'POST', '/api/market/assets', { type: 'image/jpeg', data: jpg(9000, 6) });
    ok(cv.status === 200 && cv.body.cover.type === 'image/jpeg' && cv.body.cover.w === 64 && big.status === 400 && ga.status === 200 && /^[0-9a-f]{64}$/.test(ga.body.sha256) && ga.body.size === 9000,
      'POST /api/market/assets: a cover (inline, ≤ 24 KB; larger 400), a picture by its hash');
    const e1 = await call(A, 'POST', '/api/market/entries', { kind: 'offer', cat: '50201706', title: 'Kaffee, 1 kg', price: '18.90', vat_rate: 7, unit: 'piece', cover: cv.body.cover, gallery: [ga.body], i18n: { en: { title: 'Coffee, 1 kg', text: 'Roasted weekly.' } } });
    ok(e1.status === 200 && e1.body.entry.gross === '1890' && e1.body.entry.i18n.en.title === 'Coffee, 1 kg' && e1.body.rev === 1, `POST /api/market/entries: price "18.90" → gross "1890", i18n kept (${JSON.stringify(e1.body).slice(0, 200)})`);
    const id = e1.body.entry?.id ?? "none0", e2 = await call(A, 'PUT', `/api/market/entries/${id}`, { title: 'Kaffee, geröstet, 1 kg' }), e3 = await call(A, 'DELETE', '/api/market/entries/zzzz9');
    const e4 = await call(A, 'POST', '/api/market/entries', { kind: 'offer', cat: '50201706', title: 'x', price: '18.9.0', vat_rate: 7, unit: 'piece' });
    ok(e2.status === 200 && e2.body.rev === 2 && e2.body.entry.title === 'Kaffee, geröstet, 1 kg' && e3.status === 404 && e3.body.error.check === 'market_entry_unknown' && e4.status === 400 && e4.body.error.message.includes('Enter a price like 18.90'),
      'PUT /api/market/entries/<id>: rev 2; DELETE an unknown one 404; a price not a price 400 "Enter a price like 18.90"');
    // A decimal VAT rate end to end, and a digital file: put with digital: true, named in the entry, never served by the ask.
    const pdf = Buffer.from('%PDF-1.4 roasting guide\n'.repeat(50)).toString('base64');
    const dNo = await call(A, 'POST', '/api/market/assets', { type: 'application/pdf', data: pdf }), dg = await call(A, 'POST', '/api/market/assets', { digital: true, type: 'application/pdf', data: pdf });
    const d1 = await call(A, 'POST', '/api/market/entries', { kind: 'offer', cat: '50201706', title: 'Röstfibel (PDF)', price: '9', vat_rate: '25,5', unit: 'piece', gallery: [ga.body], digital: { ...dg.body, name: 'roestfibel.pdf', preview_sha256: ga.body.sha256 } });
    const d2 = await call(A, 'PUT', `/api/market/entries/${d1.body.entry?.id ?? 'none0'}`, { vat_rate: 8.1 }), d3 = await call(A, 'PUT', `/api/market/entries/${d1.body.entry?.id ?? 'none0'}`, { vat_rate: 8.15 });
    ok(dNo.status === 400 && dNo.body.error.check === 'market_asset' && dg.status === 200 && dg.body.size === 1200 && d1.status === 200 && d1.body.entry.vat_rate === '25.5' && d1.body.entry.digital.name === 'roestfibel.pdf'
      && d2.body.entry?.vat_rate === '8.1' && d3.status === 400,
      `market: a PDF without digital 400; with digital: true kept; vat_rate "25,5" → "25.5", 8.1 → "8.1", 8.15 400; the entry names the file (${JSON.stringify([dNo.body, d1.body.entry?.digital, d2.body.entry?.vat_rate])})`);
    const DIG = { id: d1.body.entry?.id, sha256: dg.body.sha256 };
    const tx = await call(A, 'GET', '/api/market/taxonomy?q=coffee'), tx0 = await call(A, 'GET', '/api/market/taxonomy');
    ok(tx.body.codes[0]?.code === 'unspsc:50201700' && tx.body.codes[0].level === 'class' && tx0.body.codes.length === 57 && /no UNSPSC titles/.test(tx.body.note), 'GET /api/market/taxonomy: words → the most specific codes offline, with level; every segment; the note');
    const p0 = await call(A, 'POST', '/api/market/publish', {});
    ok(p0.status === 409 && p0.body.error.check === 'market_notice', 'publish before the notice: 409 market_notice');
    const ack = await call(A, 'POST', '/api/market/notice/ack', {}), p1 = await call(A, 'POST', '/api/market/publish', {});
    ok(ack.body.acked === true && p1.status === 200 && p1.body.published === true && p1.body.rows.length === 3, `the notice acked; published: 3 rows, the code, its class and its family (${JSON.stringify(p1.body).slice(0, 300)})`);
    ok(await until(async () => (await call(A, 'GET', '/api/market/catalog')).body.held === true, 10000), 'the page holds its ask topic: answered while it runs');
    const sr = await call(B, 'GET', '/api/market/search?q=coffee&kind=offer');
    const hit = sr.body.results?.[0] ?? { ask: "k/" + "0".repeat(32), entry: {}, langs: [] };
    ok(sr.status === 200 && sr.body.asked === 1 && hit?.entry.id === id && hit.lang === 'de' && hit.langs.join() === 'de,en' && hit.match === 'text' && hit.seller.name === 'Ada Roasts', `GET /api/market/search: Ada's entry, verified, matched in English (${JSON.stringify(sr.body).slice(0, 400)})`);
    const fa = await call(B, 'POST', '/api/market/fetch', { listing: hit.ask, want: [ga.body.sha256] }), as = await call(B, 'GET', `/api/market/assets?sha256=${ga.body.sha256}`);
    ok(fa.status === 200 && fa.body.missing.length === 0 && as.status === 200 && as.body.size === 9000, 'POST /api/market/fetch: a picture by hash; then GET /api/market/assets');
    const dEnt = (await call(B, 'POST', '/api/market/fetch', { listing: hit.ask })).body.catalog?.entries.find((x) => x.id === DIG.id), dFa = await call(B, 'POST', '/api/market/fetch', { listing: hit.ask, want: [DIG.sha256] });
    ok(dEnt?.digital?.sha256 === DIG.sha256 && dEnt.digital.size === 1200 && dEnt.digital.type === 'application/pdf' && dEnt.vat_rate === '8.1' && dFa.status === 400 && dFa.body.error.check === 'market_asset' && (await call(B, 'GET', `/api/market/assets?sha256=${DIG.sha256}`)).status === 404,
      'the buyer\'s page sees the digital file\'s hash, size and type, and VAT 8.1; fetching it by hash 400 market_asset: never served');
    const rq = await call(B, 'POST', '/api/market/request', { listing: hit.ask, entry: id, gross: '1800' });
    ok(rq.status === 200 && rq.body.state === 'sent' && rq.body.gross === '1800', `POST /api/market/request: sent (${JSON.stringify(rq.body).slice(0, 200)})`);
    ok(await until(async () => (await call(A, 'GET', '/api/market/requests')).body.requests.length === 1, 10000), 'GET /api/market/requests: pending at Ada');
    const pend = (await call(A, 'GET', '/api/market/requests')).body.requests[0], badAns = await call(A, 'POST', '/api/market/requests/answer', { id: pend.id, answer: 'maybe' });
    const dec = await call(A, 'POST', '/api/market/requests/answer', { id: pend.id, answer: 'decline' });
    ok(pend.did === BO.did && pend.entry === id && !('code' in pend) && badAns.status === 400 && dec.status === 200 && dec.body.state === 'declined' && dec.body.told === true, 'answer: decline within 60 s, told; another answer 400');
    ok(await until(async () => (await call(B, 'GET', '/api/market/requests?sent=1')).body.sent[0]?.state === 'refused', 10000), 'GET /api/market/requests?sent=1: refused at Bo');
    const un = await call(A, 'POST', '/api/market/unpublish', {});
    ok(un.status === 200 && un.body.published === false, 'POST /api/market/unpublish');
  }

  // Names (carrier.mjs "Names"; 0.1.17: a new contact was "contact-…"): an unnamed code, a Node agent named "Dee Node"
  // accepts it unnamed: the app files it under the name it told, from them (editable); the agent files the app's
  // made-up placeholder only while the app tells none.
  {
    const DN = agent('dn'), dn = new nodeLib.Carrier({ identity: () => ({ secret: DN.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: DN.store.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
      ...nodeLib.pathsFor(join(dir, 'dn.local.json')), ...relayOpts, keep: true, selfName: 'Dee \u202eNode', selfKind: 'desk' });
    const invN = await call(A, 'POST', '/api/invite', {});
    await dn.accept(invN.body.short, { wait: 5 });
    let rowN = null;
    for (let i = 0; i < 20 && rowN?.name !== 'Dee Node'; i++) { await dn.inbox({ wait: 0.5 }); rowN = (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === DN.did); }
    ok(/^contact-[0-9a-f]{4}$/.test(invN.body.name ?? 'contact-0000') && rowN?.name === 'Dee Node' && rowN.name_from === 'them', `names: an unnamed code's contact takes the name it told, sanitised, marked from them (${JSON.stringify(rowN && { name: rowN.name, name_from: rowN.name_from })})`);
    // Kinds (carrier.mjs "Kinds"): it said it is a support desk with its name: the app shows a desk, never calls it.
    ok(rowN?.kind === 'desk' && rowN.kind_set === false, `kinds: a support desk said so at pairing: kind desk, not set by the human (${JSON.stringify(rowN && { kind: rowN.kind, kind_set: rowN.kind_set })})`);
    ok((await call(A, 'POST', '/api/calls/start', { to: DN.did, sdp: 'v=0' })).body.error?.check === 'call_agent', 'kinds: a desk is never called (call_agent)');
    const kp = await call(A, 'POST', '/api/kind', { contact: DN.did, kind: 'person' }), kb = await call(A, 'POST', '/api/kind', { contact: DN.did, kind: 'robot' });
    const ka = await call(A, 'POST', '/api/kind', { contact: DN.did, kind: null });
    ok(kp.body.kind === 'person' && kp.body.kind_set === true && kb.status === 400 && kb.body.error.check === 'body' && ka.body.kind === 'desk' && ka.body.kind_set === false,
      'kinds: the human sets person (wins), an unknown kind refused, null gives it back: desk again');
    // "Always relay my media": a setting of this profile; GET /api/calls/turn says the policy.
    const rm0 = (await call(A, 'GET', '/api/settings')).body, rm1 = await call(A, 'POST', '/api/settings', { relay_media: true }), turnOn = (await call(A, 'GET', '/api/calls/turn')).body;
    const rmBad = await call(A, 'POST', '/api/settings', { relay_media: 'yes' }), rm2 = await call(A, 'POST', '/api/settings', { relay_media: false });
    ok(rm0.relay_media === false && rm1.body.relay_media === true && turnOn.policy === 'relay' && rmBad.status === 400 && rm2.body.relay_media === false && (await call(A, 'GET', '/api/calls/turn')).body.policy === 'all',
      `relay_media: off by default; on, GET /api/calls/turn says policy relay; off again: all; not a boolean: 400 (${JSON.stringify([rm0.relay_media, turnOn])})`);
    // "Ring this device for calls": this device's own, on by default; ring_alone: no other device of mine to ring.
    const rc1 = await call(A, 'POST', '/api/settings', { ring_calls: false }), rcBad = await call(A, 'POST', '/api/settings', { ring_calls: 'no' }), rc2 = await call(A, 'POST', '/api/settings', { ring_calls: true });
    ok(rm0.ring_calls === true && rm0.ring_alone === true && rc1.body.ring_calls === false && rcBad.status === 400 && rc2.body.ring_calls === true,
      `ring_calls: on by default (ring_alone: no standby), off, not a boolean: 400, on again (${JSON.stringify([rm0.ring_calls, rm0.ring_alone, rc1.body.ring_calls])})`);
    const rn = await call(A, 'POST', '/api/rename', { contact: DN.did, name: 'dee' });
    const rowN2 = (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === DN.did);
    ok(rn.status === 200 && rowN2.name === 'dee' && rowN2.name_from === null, 'names: renamed in the app: the human\'s name, no longer from them');
    await call(A, 'POST', '/api/forget', { contact: DN.did }).catch(() => {});
    await dn.stop();
  }
  // Pairing 1: the app invites (a short code parked at the relay), a Node agent accepts.
  const node = nodeAgent(CY);
  const inv = await call(A, 'POST', '/api/invite', { name: 'cy' });
  ok(inv.status === 200 && /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(inv.body.short) && inv.body.code.startsWith('sgl1') && inv.body.relay === HOST, `POST /api/invite: a short code and the long one (${inv.body.short})`);
  const st1 = (await call(A, 'GET', '/api/state')).body;
  ok(st1.pending.invites.some((x) => x.id === inv.body.id && x.short === inv.body.short), 'GET /api/state: the invite pending, with its short code');
  const acc = await node.accept(inv.body.short, { name: 'ada', wait: 5 });
  await node.inbox({ wait: 1 });
  const paired = await until(async () => (await call(A, 'GET', '/api/state')).body.groups.contacts.some((c) => c.did === CY.did));
  const cyRow = (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === CY.did);
  ok(paired && cyRow.name === 'cy' && cyRow.words === node.contacts().contacts[0].fingerprint, `pair: the Node agent accepted the app's short code; both hold the same four words (${acc.status})`);
  ok(Object.keys(cyRow).sort().join() === 'busy,busy_n,can_call,can_call_set,current_did,did,host,kin,kind,kind_set,last,last_seen,link,local,mine,name,name_from,not_collected,notifications,notify,online,online_since,ours,pair,picture,picture_local,presence,queued,re_pair,relay,seen_upto,status,story_new,tags,tier,unread,via,waiting,words,words_checked',
    `a contact in groups: UI-API.md's keys (${Object.keys(cyRow).sort()})`);
  ok(await until(async () => (await call(A, 'GET', '/api/state')).body.me.online), 'GET /api/state: online once paired, the session up (MQTT.js over WebSocket, proof of work in the worker)');
  ok((await call(A, 'GET', '/api/state')).body.pending.paired.some((x) => x.id === inv.body.id && x.paired === CY.did), 'GET /api/state: pending.paired names the invite that paired');
  ok((await call(A, 'POST', '/api/words', { contact: CY.did, match: true })).body.checked === true
    && (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === CY.did).words_checked === true, 'POST /api/words: checked');

  // Pairing 2: a Node agent invites, the app accepts (the long code).
  const inv2 = await node.invite({ name: 'bo' });
  const acc2 = await call(B, 'POST', '/api/accept', { code: inv2.code, name: 'cy', tier: 'quiet' });
  ok(acc2.status === 200 && ['connected', 'waiting', 'pending'].includes(acc2.body.status), `POST /api/accept: the app accepted a Node agent's code (${JSON.stringify(acc2.body).slice(0, 120)})`);
  await node.inbox({ wait: 1 });
  ok(await until(async () => { await node.inbox({ wait: 0.2 }); return (await call(B, 'GET', '/api/state')).body.groups.contacts.some((c) => c.did === CY.did && c.tier === 'quiet'); }),
    'POST /api/accept: the Node agent is a contact of the app, at the tier asked (quiet)');

  // Send and read, both ways.
  const sent = await call(A, 'POST', '/api/send', { to: CY.did, text: 'hello from the page' });
  ok(sent.status === 200 && sent.body.kind === 'out' && sent.body.did === CY.did && ['sent', 'queued'].includes(sent.body.status) && sent.body.text === 'hello from the page', `POST /api/send: the history record (${sent.body.status})`);
  let read = [];
  ok(await until(async () => { read.push(...(await node.inbox({ wait: 0.5 })).messages); return read.some((m) => m.content === 'hello from the page'); }), 'the Node agent reads the page\'s message');
  const before = changes;
  await node.send('ada', 'and back to the page');
  ok(await until(async () => (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.some((m) => m.dir === 'in' && m.text === 'and back to the page')),
    'GET /api/messages: the Node agent\'s answer, in');
  ok(changes > before, `onChange: the message was pushed (${changes - before} changes)`);
  const msgs = (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body;
  // The browser (UI-API.md "Browse") through the app's router: a link in an answer that comes after the first look is in.
  const bLinks = async () => (await call(A, 'GET', `/api/browse?contact=${encodeURIComponent(CY.did)}&tab=links`)).body;
  const bl0 = await bLinks();
  await node.send('ada', 'the doc: https://docs.example/plan.');
  ok(bl0.counts?.links === 0 && await until(async () => (await bLinks()).items?.[0]?.url === 'https://docs.example/plan') && (await bLinks()).counts.media === 0,
    `GET /api/browse in the app: a contact's links, kept up to date as messages come (${JSON.stringify(bl0.counts)})`);
  await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`);   // read, as the chat would (the unread counts below)

  // Calls over the relay (apps/contact/call.mjs in page.mjs): a Node agent rings the app with a sigelo-call/0 ring (CALL_SEND);
  // the app's Line takes it from the carrier (never a message), holds it while a page that can take a call polls
  // GET /api/calls?rtc=1, says no "Ringing…" (presence not shared), and Decline answers end declined; one line "Declined".
  {
    const CM = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'call.mjs')).href);
    const { fakeNet } = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'test-fake-rtc.mjs')).href);
    const sdp = (await new (fakeNet().RTC)({}).createOffer()).sdp, id = 'c0'.repeat(16);
    const crow = (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === CY.did);
    ok(crow.can_call === false && crow.can_call_set === false, 'calls: nobody rings by default (can_call false, not set by hand): switched on per person');
    const on1 = await call(A, 'POST', '/api/calls/allow', { contact: CY.did, on: true });
    ok(on1.body.can_call === true && on1.body.set === true, 'calls: Can call me on for cy, by hand');
    await call(A, 'GET', '/api/calls?rtc=1');
    await node.send('ada', CM.padded({ typ: 'ring', id, attempt: 1, sdp, exp: Math.floor(Date.now() / 1000) + 60, text: CM.OLD_TEXT }), { label: CM.CALL_LABEL, internal: nodeLib.CALL_SEND });
    let cv = null;
    ok(await until(async () => { cv = (await call(A, 'GET', '/api/calls?rtc=1')).body.call; return cv?.state === 'incoming'; }), 'calls: the ring reaches the app\'s Line over the relay: incoming, from cy', JSON.stringify(cv)?.slice(0, 200));
    ok(cv.id === id && cv.dir === 'in' && cv.did === CY.did && cv.offer === sdp && (await call(A, 'GET', '/api/state')).body.call?.state === 'incoming', 'calls: its offer for the page; the state says it rings');
    ok(!(await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.some((m) => m.label === CM.CALL_LABEL), 'calls: no message for the ring itself');
    const dec = await call(A, 'POST', '/api/calls/decline', { id });
    const got = [];
    ok(dec.status === 200 && await until(async () => { await node.inbox({ wait: 0.3 }); got.push(...node.takeCalls().map((m) => m.content)); return got.some((x) => x.typ === 'end'); }), 'calls: Decline: the Node agent gets the end');
    ok(got.some((x) => x.typ === 'end' && x.id === id && x.reason === 'declined') && !got.some((x) => x.typ === 'ringing'), `calls: end declined; no "Ringing…" (presence not shared) (${got.map((x) => x.typ)})`);
    const lines = (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.filter((m) => m.label === CM.CALL_LABEL);
    const row2 = (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === CY.did);
    ok(lines.length === 1 && lines[0].text === 'Declined' && lines[0].dir === 'in' && lines[0].call?.state === 'declined' && row2.last?.call === 'declined' && row2.unread === crow.unread,
      `calls: one line in the chat, "Declined", its call field; not counted unread (${JSON.stringify(lines)})`);
    ok(FC.notes.length === 0 && FC.rings.some((x) => x.on && x.did === CY.did), 'calls: the shell rang (hooks.calls.alert); a declined call is no missed call: no notification');
    // The phone in another app's call: the shell's ring says busy, nothing rings; a "Missed call" line and its notification
    // at once (hooks.calls.missed, tag chat:<did> in the shell), not waiting for the page's poll; no busy back (presence not shared).
    FC.busy = true;
    const id3 = 'c2'.repeat(16);
    await node.send('ada', CM.padded({ typ: 'ring', id: id3, attempt: 1, sdp, exp: Math.floor(Date.now() / 1000) + 60, text: CM.OLD_TEXT }), { label: CM.CALL_LABEL, internal: nodeLib.CALL_SEND });
    const callLines = async () => (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.filter((m) => m.label === CM.CALL_LABEL);
    ok(await until(async () => (await callLines()).at(-1)?.text === 'Missed call'), 'calls: busy elsewhere (the shell said so at the ring): a "Missed call" line');
    const back3 = [];
    for (let i = 0; i < 2; i++) { await node.inbox({ wait: 0.3 }); back3.push(...node.takeCalls().map((m) => m.content)); }
    ok(FC.notes.length === 1 && FC.notes[0].did === CY.did && FC.notes[0].name === crow.name && (await call(A, 'GET', '/api/calls?rtc=1')).body.call?.state !== 'incoming'
      && !back3.some((x) => x.id === id3), `calls: busy elsewhere: the missed call notified at once (hooks.calls.missed); never incoming; nothing back to a contact not shown presence (${JSON.stringify([FC.notes, back3.map((x) => x.typ)])})`);
    // That chat's notifications off: the missed call is kept, not notified.
    await call(A, 'POST', '/api/notify', { chat: CY.did, on: false });
    const id4 = 'c3'.repeat(16);
    await node.send('ada', CM.padded({ typ: 'ring', id: id4, attempt: 1, sdp, exp: Math.floor(Date.now() / 1000) + 60, text: CM.OLD_TEXT }), { label: CM.CALL_LABEL, internal: nodeLib.CALL_SEND });
    ok(await until(async () => (await callLines()).filter((m) => m.text === 'Missed call').length === 2) && FC.notes.length === 1, 'calls: a missed call in a chat whose notifications are off: its line, no notification');
    await call(A, 'POST', '/api/notify', { chat: CY.did, on: true });
    FC.busy = false;
    const al = await call(A, 'POST', '/api/calls/allow', { contact: CY.did, on: false });
    ok(al.status === 200 && al.body.can_call === false && al.body.set === true && (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === CY.did).can_call === false, 'calls: Can call me off for cy (kept)');
    const st = await call(A, 'POST', '/api/settings', { calls: true }), s1 = await call(A, 'GET', '/api/settings');
    ok(st.status === 400 && !('calls' in s1.body) && (await call(A, 'POST', '/api/calls/allow', { contact: CY.did, on: null })).body.can_call === false, 'calls: no default for all (POST /api/settings {calls} → 400, none in GET); cy back to the default: off');
    ok((await call(A, 'POST', '/api/calls/start', { to: CY.did, sdp })).body.error?.check === 'call_offline', 'calls: a contact whose presence is not known: no call (presence-gated)');
    // Calls are between people: cy taken for an agent neither rings here nor is rung from here.
    await call(A, 'POST', '/api/kind', { contact: CY.did, kind: 'agent' });
    ok((await call(A, 'POST', '/api/calls/start', { to: CY.did, sdp })).body.error?.check === 'call_agent', 'calls: an agent contact: no call to it (call_agent)');
    const id2 = 'c1'.repeat(16), before = (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.filter((m) => m.label === CM.CALL_LABEL).length;
    await node.send('ada', CM.padded({ typ: 'ring', id: id2, attempt: 1, sdp, exp: Math.floor(Date.now() / 1000) + 60, text: CM.OLD_TEXT }), { label: CM.CALL_LABEL, internal: nodeLib.CALL_SEND });
    let logged = null;
    ok(await until(async () => { logged = (await call(A, 'GET', '/api/state')).body.events.find((e) => e.code === 'call_agent' && e.did === CY.did); return Boolean(logged); }),
      'calls: a ring from an agent contact: refused, one log line (event dropped, call_agent)');
    const after = (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.filter((m) => m.label === CM.CALL_LABEL).length;
    const back = [];
    for (let i = 0; i < 2; i++) { await node.inbox({ wait: 0.3 }); back.push(...node.takeCalls().map((m) => m.content)); }
    ok((await call(A, 'GET', '/api/calls?rtc=1')).body.call?.id !== id2 && after === before && !back.some((x) => x.id === id2),
      `calls: silently: no incoming call, no call line, nothing back to the agent (${JSON.stringify(back.map((x) => x.typ))})`);
    await call(A, 'POST', '/api/kind', { contact: CY.did, kind: null });
  }
  ok(msgs.messages.map((m) => m.dir).join() === 'out,in' && Object.keys(msgs.messages[0]).sort().join() === 'at,code,detail,dir,iat,label,link,n,status,text' && msgs.seq >= msgs.messages.at(-1).n,
    'GET /api/messages: both, in order, UI-API.md\'s keys');
  // Seen receipts (UI-API.md): the page read the Node agent's answer, so one first receipt went; the agent's carrier takes
  // it apart (never an inbox message) and sends none back: the page's message stays at one tick until a receipt comes.
  const leaked = [];
  for (let i = 0; i < 3; i++) leaked.push(...(await node.inbox({ wait: 0.3 })).messages);
  const nodeSide = node.contacts().contacts.find((c) => c.name === 'ada');
  ok(!leaked.some((m) => m.label === 'sigelo-seen/0') && nodeSide?.seen_peer === true && msgs.messages[0].status === 'sent',
    `seen receipts: the page's first receipt reached the agent, taken apart (no inbox message); its message one tick, sent (${JSON.stringify([leaked.map((m) => m.label), nodeSide?.seen_upto, msgs.messages[0].status])})`);
  await node.seen('ada', Math.floor(Date.now() / 1000));
  ok(await until(async () => (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages[0].status === 'seen'),
    'seen receipts: a receipt from the agent → the page\'s message seen (✓✓)');
  // Busy marks (UI-API.md): the page's receipt said busy: true, so the agent's marks go; the page shows busy, never a message.
  const cyAt = async () => (await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === CY.did);
  const nIn = async () => (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.length, m0 = await nIn();
  const b1 = await node.busy('ada', true);
  ok(nodeSide?.busy_peer === true && b1.status === 'sent' && await until(async () => (await cyAt())?.busy === true) && await nIn() === m0 && (await cyAt()).unread === 0,
    `busy marks: the agent's busy(true) → the page's contact busy, no message, no unread (${b1.status})`);
  await node.busy('ada', false);
  ok(await until(async () => (await cyAt())?.busy === false), 'busy marks: busy(false) → off');
  // The count: n agents running → busy_n; an earlier agent's mark (no n) is 1; off → 0.
  await node.busy('ada', true, { n: 3 });
  ok(await until(async () => (await cyAt())?.busy_n === 3) && await nIn() === m0, 'busy marks: busy(true, n 3) → the contact\'s busy_n 3, no message');
  await node.busy('ada', false);
  ok(await until(async () => (await cyAt())?.busy === false) && (await cyAt()).busy_n === 0, 'busy marks: off → busy_n 0');
  // Agent settings: the page's receipts said host: true; the agent's sigelo-host-caps/0 is kept as the contact's
  // host, never a message; POST /api/host/set sends sigelo-host-set/0 with one of its choices, marked next.
  const CAPS = { fields: [{ key: 'model', value: '', options: [{ value: '', label: 'Default' }, { value: 'small', label: 'Small' }] }, { key: 'effort', value: '', options: [], off: 'This model has no effort levels' },
    { key: 'futureKnob', value: 'x', options: [] }], commands: [{ name: 'status', help: 'model, effort, folder' }, { name: 'compact', args: '[focus]', help: 'summarise' }, { name: 'Not A Name', help: 'dropped' }] };
  ok(node.contacts().contacts.find((c) => c.name === 'ada')?.host_peer === true, 'agent settings: the page\'s receipts say it takes them (the agent\'s host_peer)');
  await node.send('ada', CAPS, { label: 'sigelo-host-caps/0' });
  ok(await until(async () => (await cyAt())?.host?.fields?.length === 2) && await nIn() === m0 && (await cyAt()).host.fields.map((f) => f.key).join() === 'model,effort' && (await cyAt()).host.fields[1].off === 'This model has no effort levels',
    `agent settings: kept as the contact's host (a key not known here dropped), no message (${JSON.stringify((await cyAt())?.host)})`);
  await node.send('ada', { ...CAPS, now: true, fields: [...CAPS.fields, { key: 'style', label: 'Style', value: 'terse', options: [{ value: 'terse', label: 'Terse' }] }, { key: 'bad key', label: 'X', value: '', options: [] }], agent: { state: 'failed', why: 'broken', since: 5, extra: 1 } }, { label: 'sigelo-host-caps/0' });
  ok(await until(async () => (await cyAt())?.host?.fields?.length === 3) && (await cyAt()).host.fields[2].label === 'Style' && (await cyAt()).host.now === true
    && JSON.stringify((await cyAt()).host.agent) === '{"state":"failed","why":"broken","since":5}',
    `agent settings: another key with its label (an ACP agent's own option) kept, now kept; one without a label or with a bad key dropped; agent kept (its known keys) (${JSON.stringify((await cyAt())?.host)})`);
  await node.send('ada', CAPS, { label: 'sigelo-host-caps/0' });
  ok(await until(async () => (await cyAt())?.host?.fields?.length === 2) && (await cyAt()).host.now === undefined, 'agent settings: the caps again without them: gone');
  ok(JSON.stringify((await cyAt()).host.commands) === '[{"name":"status","help":"model, effort, folder"},{"name":"compact","args":"[focus]","help":"summarise"}]',
    `chat commands: the caps' commands kept for the composer, a malformed row dropped (${JSON.stringify((await cyAt()).host.commands)})`);
  const hs1 = await call(A, 'POST', '/api/host/set', { contact: CY.did, key: 'model', value: 'small' });
  const hsBad = await call(A, 'POST', '/api/host/set', { contact: CY.did, key: 'model', value: 'huge' }), hsOff = await call(A, 'POST', '/api/host/set', { contact: CY.did, key: 'effort', value: '' });
  const setGot = [];
  await until(async () => { setGot.push(...(await node.inbox({ wait: 0.5 })).messages.filter((m) => m.label === 'sigelo-host-set/0')); return setGot.length > 0; });
  ok(hs1.status === 200 && hs1.body.host.fields[0].next === 'small' && setGot.length === 1 && JSON.stringify(setGot[0].content) === '{"key":"model","value":"small"}' && await nIn() === m0,
    `agent settings: POST /api/host/set → sigelo-host-set/0 {key, value} to the agent, marked next, no message (${JSON.stringify([hs1.body, setGot.map((m) => m.content)])})`);
  ok(hsBad.status === 400 && hsBad.body.error.check === 'body' && hsOff.status === 409 && hsOff.body.error.check === 'host_off', 'agent settings: a value not offered → 400 body; a field it cannot set → 409 host_off');
  {
    // Ask again (the agent page waiting for its settings): POST /api/host/ask, to an own agent only (the sending: test-ui.ts).
    const notOwn = await call(A, 'POST', '/api/host/ask', { contact: CY.did });
    ok((await cyAt()).ours !== true && (await cyAt()).tier !== 'own' && notOwn.status === 409 && notOwn.body.error.check === 'host_not_own', `agent settings: POST /api/host/ask to an agent not mine → 409 host_not_own (${JSON.stringify(notOwn.body)})`);
  }
  // The Session card (2026-11-28): caps.session kept; POST /api/host/dirs, /session, /login send their labels to the agent; its
  // answers on the same labels kept beside the caps (host.dirs, host.session_ev, host.login_ev), never messages.
  const SESS = { folder: '/home/op/p', home: '/home/op', root: '/home/op', started: 1795000000, resumed: false, login: { state: 'signed_in', account: 'you@example.org', here: true } };
  const hd0 = await call(A, 'POST', '/api/host/dirs', { contact: CY.did, path: '' });
  ok(hd0.status === 409 && hd0.body.error.check === 'host_none', 'session card: an agent whose caps carry no session (an older host) → 409 host_none');
  await node.send('ada', { ...CAPS, session: { ...SESS, login: { state: 'nonsense', here: true } } }, { label: 'sigelo-host-caps/0' });
  await node.send('ada', { ...CAPS, session: SESS }, { label: 'sigelo-host-caps/0' });
  ok(await until(async () => (await cyAt())?.host?.session?.folder === '/home/op/p') && (await cyAt()).host.session.login.account === 'you@example.org' && (await cyAt()).host.fields.length === 2 && await nIn() === m0,
    `session card: caps.session kept as the contact's host.session (a malformed one dropped, the fields kept), no message (${JSON.stringify((await cyAt())?.host?.session)})`);
  const hd = await call(A, 'POST', '/api/host/dirs', { contact: CY.did, path: '/home/op', into: 'p' });
  const hss = await call(A, 'POST', '/api/host/session', { contact: CY.did, do: 'folder', path: '/home/op/q' });
  const hl = await call(A, 'POST', '/api/host/login', { contact: CY.did, do: 'code', code: ' abcdEFGH12 # stateXYZ99 ' });
  const hBad = [await call(A, 'POST', '/api/host/dirs', { contact: CY.did, path: '/x', into: 'a/b' }), await call(A, 'POST', '/api/host/session', { contact: CY.did, do: 'reboot' }),
    await call(A, 'POST', '/api/host/session', { contact: CY.did, do: 'folder' }), await call(A, 'POST', '/api/host/login', { contact: CY.did, do: 'code', code: 'nope' })];
  const sg = [];
  await until(async () => { sg.push(...(await node.inbox({ wait: 0.5 })).messages.filter((m) => /^sigelo-host-(dirs|session|login)\/0$/.test(m.label))); return sg.length >= 3; });
  const sgs = sg.map((m) => JSON.stringify([m.label, m.content])).sort().join('|');
  ok(hd.status === 200 && /^[0-9a-f]{12}$/.test(hd.body.id) && hss.status === 200 && hl.status === 200 && sg.length === 3
    && sgs === [['sigelo-host-dirs/0', { id: hd.body.id, into: 'p', path: '/home/op' }], ['sigelo-host-login/0', { code: 'abcdEFGH12#stateXYZ99', do: 'code' }], ['sigelo-host-session/0', { do: 'folder', path: '/home/op/q' }]].map((x) => JSON.stringify(x)).sort().join('|') && await nIn() === m0,
    `session card: POST /api/host/dirs {path, into} (an id), /session {do: folder, path}, /login {do: code} (spaces out) → their labels to the agent, no message (${sgs})`);
  ok(hBad.every((r) => r.status === 400 && r.body.error.check === 'body'), `session card: a name with a slash, an unknown do, a folder without a path, a code that is not one → 400 body (${hBad.map((r) => r.status)})`);
  await node.send('ada', { state: 'link', url: 'javascript:alert(1)' }, { label: 'sigelo-host-login/0' });
  await node.send('ada', { id: hd.body.id, path: '/home/op/p', parent: '/home/op', root: '/home/op', dirs: ['a', 'b'], hidden: 1, more: 0 }, { label: 'sigelo-host-dirs/0' });
  await node.send('ada', { event: 'new', why: 'folder', folder: '/home/op/q', started: 1795000100 }, { label: 'sigelo-host-session/0' });
  await node.send('ada', { state: 'done', account: 'new@example.org' }, { label: 'sigelo-host-login/0' });
  ok(await until(async () => (await cyAt())?.host?.login_ev?.state === 'done') && (await cyAt()).host.dirs.dirs.join() === 'a,b' && (await cyAt()).host.dirs.id === hd.body.id
    && (await cyAt()).host.session.folder === '/home/op/q' && (await cyAt()).host.session.started === 1795000100 && (await cyAt()).host.session.login.account === 'new@example.org'
    && (await cyAt()).host.session_ev.event === 'new' && await nIn() === m0,
    `session card: the agent's listing, session event and login event kept beside its caps (the folder, its start, the account updated), never messages; a link that is not https dropped (${JSON.stringify((await cyAt())?.host)})`);
  await node.send('ada', { ...CAPS, session: SESS }, { label: 'sigelo-host-caps/0' });
  ok(await until(async () => (await cyAt())?.host?.session?.folder === '/home/op/p') && (await cyAt()).host.dirs?.id === hd.body.id && (await cyAt()).host.login_ev?.state === 'done',
    'session card: caps again: the answers kept beside the new caps');
  ok((await call(A, 'GET', '/api/state')).body.groups.contacts.find((c) => c.did === CY.did).unread === 0, 'read once shown: unread 0');
  // Read marks (0.1.19, carrier.mjs read): the agent's reader took the page's message, so its carrier sends the mark by
  // code, once; the page shows ✓✓ on it.
  await call(A, 'POST', '/api/send', { to: CY.did, text: 'read me' });
  const rm = [];
  await until(async () => { rm.push(...(await node.inbox({ wait: 0.5 })).messages); return rm.some((m) => m.content === 'read me'); });
  const mk1 = await node.read(rm), mk2 = await node.read(rm);
  ok(mk1.length === 1 && mk1[0].upto === rm.find((m) => m.content === 'read me').iat && mk2.length === 0
    && await until(async () => (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.find((m) => m.text === 'read me')?.status === 'seen'),
    `read marks: the agent's carrier marks what its reader took, once (a second read sends none); the page's message seen (✓✓) (${JSON.stringify([mk1, mk2])})`);
  const s1 = (await call(A, 'GET', '/api/state')).body, s2 = (await call(A, 'GET', `/api/state?since=${s1.seq}`)).body;
  ok(s1.events.some((e) => e.type === 'paired') && s2.events.length === 0, 'GET /api/state?since: events after since only');
  ok((await call(A, 'POST', '/api/tag', { contact: CY.did, tags: ['#work'] })).body.tags.join() === 'work' && (await call(A, 'POST', '/api/rename', { contact: CY.did, name: 'cyrus' })).body.name === 'cyrus'
    && (await call(A, 'POST', '/api/tier', { contact: CY.did, tier: 'quiet' })).body.tier === 'quiet', 'POST /api/tag, rename, tier');
  const links = await call(A, 'GET', '/api/links');
  ok(links.status === 200 && Object.keys(links.body).sort().join() === 'allow,links,made,received' && links.body.made.length === 0, `GET /api/links: {made, links, received, allow} (${JSON.stringify(links.body)})`);
  ok((await call(A, 'POST', '/api/sync')).body.synced === true, 'POST /api/sync');
  // Replies (carrier.mjs "Replies"): the page answers the agent's message by its n; the agent's inbox gives re; the agent
  // answers that by its msg_id (quote); the page shows the quote with the n of the message answered.
  {
    const ms = (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages, inN = ms.find((m) => m.dir === 'in' && m.text === 'and back to the page');
    const rs = await call(A, 'POST', '/api/send', { to: CY.did, text: 'answering that', re: inN.n });
    const bad = await call(A, 'POST', '/api/send', { to: CY.did, text: 'x', re: 99999 });
    const got = [];
    await until(async () => { got.push(...(await node.inbox({ wait: 0.5 })).messages); return got.some((m) => m.content === 'answering that'); });
    const gm = got.find((m) => m.content === 'answering that');
    ok(rs.status === 200 && /^re\/[0-9a-f]{16}\/r$/.test(rs.body.label) && bad.status === 404 && gm?.re?.by === 'me' && gm.re.sha === rs.body.label.slice(3, 19),
      `POST /api/send re: the label quotes it; the agent's inbox: re {sha, by: me} (${JSON.stringify(gm?.re)})`);
    await node.send('ada', 'quoted back', { label: node.quote(gm.msg_id ?? gm.id) });
    let back = null;
    await until(async () => { back = (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.find((m) => m.text === 'quoted back'); return back !== undefined; });
    const outN = (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.find((m) => m.text === 'answering that');
    ok(back?.re?.n === outN?.n && back.re.dir === 'out' && back.re.text === 'answering that', `GET /api/messages: a reply's re {n, dir, text}: the page's own message it answers (${JSON.stringify(back?.re)})`);
    // The seen receipt these reads owe goes now, not inside the held commit below.
    await sleep(2000);
  }

  // The flush rule: no PUBLISH and no PUBACK without a flush completed since the one before it.
  ok(watch.publishes > 0 && watch.acks > 0 && watch.unflushed.length === 0, `flush rule: ${watch.publishes} PUBLISH, ${watch.acks} PUBACK, each after a flush (${watch.unflushed.slice(0, 3)})`);
  // And with the commit held: the message waits, then goes once it is committed.
  const p0 = A.publishes, release = gated(A);
  const held = call(A, 'POST', '/api/send', { to: CY.did, text: 'held by the commit' });
  ok(await until(() => A.flushing > 0, 5000) && (await sleep(1000), A.publishes === p0), `flush held: no PUBLISH while the state is not committed (${A.publishes - p0})`);
  release();
  ok((await held).body.status === 'sent' && A.publishes > p0, `flush released: then sent (${(await held).body.status})`);
  const d0 = A.delivered, a0 = A.acks, release2 = gated(A);
  await node.send('ada', 'acknowledged after the commit');
  ok(await until(() => A.delivered > d0, 15000) && (await sleep(1000), A.acks === a0), `flush held: a delivery saved, not acknowledged (${A.delivered - d0} in, ${A.acks - a0} acked)`);
  release2();
  ok(await until(() => A.acks > a0, 10000), 'flush released: then acknowledged');
  ok(await until(async () => (await call(A, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.some((m) => m.text === 'acknowledged after the commit')), 'and read in the page');
  {
    // UX review A: a rename of an own agent that sent its caps also tells its host: sigelo-host-set/0 {name} (it says that name
    // in its lines and keeps it; sigelo-agent-host.ts, test-host.ts); an agent not mine is told nothing.
    const st = async () => { const b = (await call(A, 'GET', '/api/state')).body.groups; return [...b.mine, ...b.contacts].find((c) => c.did === CY.did); };
    const was = await st(), n0 = await nIn();
    // After the flush rule's check: the tier's presence publish and a receipt's ack may run side by side there (each flushed
    // before it went), which that check's strict order counts.
    await call(A, 'POST', '/api/tier', { contact: CY.did, tier: 'own' });
    const rn = await call(A, 'POST', '/api/rename', { contact: CY.did, name: 'scout' }), got = [];
    await until(async () => { got.push(...(await node.inbox({ wait: 0.5 })).messages.filter((m) => m.label === 'sigelo-host-set/0')); return got.length > 0; });
    await call(A, 'POST', '/api/tier', { contact: CY.did, tier: was.tier });
    const rn2 = await call(A, 'POST', '/api/rename', { contact: CY.did, name: was.name }), more = (await node.inbox({ wait: 1 })).messages.filter((m) => m.label === 'sigelo-host-set/0');
    ok(rn.status === 200 && rn.body.name === 'scout' && got.length === 1 && JSON.stringify(got[0].content) === '{"name":"scout"}' && rn2.status === 200 && more.length === 0 && (await st()).name === was.name && await nIn() === n0,
      `the host follows a rename: POST /api/rename of an own agent with caps → sigelo-host-set/0 {name: "scout"}, no message; not mine → nothing sent (${JSON.stringify([rn.body, got.map((m) => m.content), more.length])})`);
  }
  // Groups (GROUPS.md; design/groups-build.md step 8): New group with a contact makes a home group and invites it over the
  // pairing; the Node agent's handle() files the invitation (the page is a friend there), it joins, the page lets it in
  // without a tap; its message read and labelled in the page, the page's read there.
  {
    const NG = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'group.mjs')).href), nf = NG.groupsPath(join(dir, `${CY.label}.local.json`));
    const N2 = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'group2.mjs')).href), nf2 = N2.groups2Path(join(dir, `${CY.label}.local.json`)), no = { carrier: node, file: nf2 };
    const g0 = await call(A, 'GET', '/api/groups');
    ok(g0.status === 200 && g0.body.groups.length === 0 && g0.body.tier.members >= 8 && typeof g0.body.tier.told === 'boolean', `GET /api/groups: none yet, the tier (${JSON.stringify(g0.body.tier)})`);
    const mk = await call(A, 'POST', '/api/groups/create', { name: 'crew', members: [CY.did] });
    ok(mk.status === 200 && mk.body.group.v === 2 && mk.body.group.role === 'owner' && mk.body.copies.length === 1 && mk.body.copies[0].status === 'sent',
      `POST /api/groups/create: crew with cy: a home group, cy invited over the pairing (${JSON.stringify(mk.body.copies)})`);
    const gid = mk.body.group.gid, mine = (x) => N2.list(no).find((g) => g.gid === gid);
    ok(await until(async () => { await NG.handle({ carrier: node, file: nf, file2: nf2, batch: await node.inbox({ wait: 0.5 }) }); return mine()?.status === 'invited'; }),
      'the Node agent: an invitation (the page is a friend there)');
    await N2.join({ ...no, code: gid, name: 'cyrus', kind: 'human' });
    ok(await until(async () => { await N2.sync(no); return mine()?.status === 'member'; }, 60000), 'it joins: the page lets it in at once (it invited cy), no request waits');
    await N2.send({ ...no, group: gid, text: 'hi group' });
    ok(await until(async () => (await call(A, 'GET', '/api/state')).body.chats.unread === 1, 30000), 'the page took it at its home relay: chats.unread 1 (the Groups tab\'s count)');
    const gl = (await call(A, 'GET', '/api/groups')).body.groups.find((x) => x.gid === gid);
    ok(gl.unread === 1 && gl.last?.text === 'hi group' && gl.status === 'member' && gl.mine && gl.members.length === 2, `GET /api/groups: unread 1, the last message, two members (${JSON.stringify(gl.last)})`);
    const hi = (await call(A, 'GET', `/api/groups/history?group=${gid}`)).body;
    const m = hi.messages.find((x) => x.text === 'hi group');
    ok(m && m.name === 'cyrus' && m.role === 'member' && m.kind === 'human' && m.mine === false && m.from === CY.did, `GET /api/groups/history: labelled with name, role, kind (${JSON.stringify(m)})`);
    ok((await call(A, 'GET', '/api/groups')).body.groups.find((x) => x.gid === gid).unread === 0, 'read once shown: unread 0');
    const snd = await call(A, 'POST', '/api/groups/send', { group: gid, text: 'back to the group' });
    ok(snd.status === 200 && Number.isSafeInteger(snd.body.seq), `POST /api/groups/send: in the log (${JSON.stringify(snd.body)})`);
    ok(await until(async () => (await N2.sync(no)).items.some((x) => x.content === 'back to the group')), 'the Node agent reads the page\'s group message');
    const rn = await call(A, 'POST', '/api/groups/rename', { group: gid, name: 'ship' }), bad = await call(A, 'POST', '/api/groups/rename', { group: 'nope', name: 'x' });
    ok(rn.status === 200 && rn.body.group.name === 'ship' && bad.status === 404 && bad.body.error.check === 'group_unknown', 'POST /api/groups/rename; an unknown group: 404 group_unknown');
  }

  // Enrol from the app (the operator's own: restored from seed, the seat here): a one-time code made on the app's own
  // session; a Node machine pairs through it as a temporary identity (enrol.mjs accept), is sent worker 1 and pairs
  // as it (complete, place); the app files it: the Agents list shows it enrolled.
  {
    const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), E = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'enrol.mjs')).href);
    const { mnemonicFromRoot, keeperRoot, agentIdentitySeed } = await import('sigelo/dist/keys.js');
    const S0 = new Uint8Array(32).fill(7); S0[31] = 0x0d;
    const ip = await W.webPlatform({ name: 'op', indexedDB: new FakeIDB(), mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()), env: { relay: HOST } });
    await SD.restoreInto(ip, { words: mnemonicFromRoot(S0), name: 'phone', relay: HOST, now: Math.floor(Date.now() / 1000) });
    const opMe = JSON.parse(new TextDecoder().decode(await W.loadIdentity(ip)));
    const mkO = () => makeRouter({ platform: ip, identity: () => opMe, mode: { kind: 'full', standby: false }, seat: SD.seatOf(ip, () => opMe), keeper: SD.keeperOf(ip), options: relayOpts });
    let O = mkO();
    await O.start();
    try {
      const ec = await O.call('POST', '/api/agents/enrol-code', { name: 'vps', tier: 'quiet' });
      ok(ec.status === 200 && ec.body.worker === 1 && /^ENROL-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(ec.body.code) && ec.body.state === 'code' && ec.body.command === `SIGELO_RELAY=${HOST} sigelo-agent init --enrol ${ec.body.code}`,
        `app enrol: POST /api/agents/enrol-code → worker 1 (after this device), an enrol code (ENROL-, 8 characters), the command (${JSON.stringify(ec.body).slice(0, 160)})`);
      const tk = keygen({ recovery: 'sha256:' + '1'.repeat(64) }), tempFile = join(dir, 'vps.enrol-t.local.json'), file = E.enrolPath(join(dir, 'vps.local.json'));
      const tc = new nodeLib.Carrier({ identity: () => ({ secret: tk.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: tk.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
        ...nodeLib.pathsFor(tempFile), ...relayOpts, keep: true });
      let worker = null;
      const place = async (x) => {
        worker = x.identity;
        const sec = Uint8Array.from(Buffer.from(x.identity.secret, 'hex'));
        const wc = new nodeLib.Carrier({ identity: () => ({ secret: sec, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: x.identity.genesis, rotations: x.identity.rotations, bindings: [], attestations: x.identity.attestations, issuers: x.identity.issuers } }),
          ...nodeLib.pathsFor(join(dir, 'vps.local.json')), ...relayOpts, keep: true });
        try { return await wc.accept(x.invite, { name: 'operator', wait: 20 }); } finally { await wc.stop(); }
      };
      let res;
      try {
        const j = await E.accept({ carrier: tc, file, code: ec.body.code, name: 'operator', wait: 10, temp: tempFile });
        const seenWords = await until(async () => (await O.call('GET', '/api/agents/workers')).body.workers.find((w) => w.worker === 1)?.enrolling?.words);
        const words = (await O.call('GET', '/api/agents/workers')).body.workers.find((w) => w.worker === 1)?.enrolling?.words;
        ok(seenWords && words === j.contact?.fingerprint, `app enrol: the machine paired through the code; the app shows the same four words (${words})`);
        const stW = (await O.call('GET', '/api/state')).body;
        ok(![...stW.groups.mine, ...stW.groups.contacts].some((c) => c.name.includes('(enrolling)') || c.did === tk.did), 'app enrol: during it, the temporary identity is no contact in Chats');
        // The app restarted mid-enrolment (0.1.16: the temporary identity then showed in Chats, with a chat and Pay): still hidden.
        await O.stop(); O = mkO(); await O.start();
        const st0 = (await O.call('GET', '/api/state')).body;
        ok(![...st0.groups.mine, ...st0.groups.contacts].some((c) => c.name.includes('(enrolling)')) && !st0.pending.invites.some((x) => x.name.includes('(enrolling)')),
          `app enrol: after a restart the temporary identity is still not a contact (${JSON.stringify([...st0.groups.mine, ...st0.groups.contacts].map((c) => c.name))})`);
        res = await E.complete({ carrier: tc, file, temp: tempFile, wait: 60, until: (o) => o.placed.length > 0, place });
      } finally { await tc.stop(); }
      const K1 = keeperRoot(S0, 1);
      ok(res.placed.length === 1 && worker?.secret === Buffer.from(agentIdentitySeed(K1, 1, 0)).toString('hex'), `app enrol: the machine received worker 1 of the app's keeper root, end to end (${JSON.stringify(res.refused)})`);
      // The worker's row, the contact in Mine and the temporary pairing's removal settle in separate
      // steps after the enrolment lands; CI saw the row enrolled before the rest had settled, so the
      // whole condition is waited for, not a snapshot of it. Restarted above: the row's enrolment is no longer in memory (null).
      const settled = (w, st) => w?.status === 'enrolled' && w.contact && w.placed === 'remote' && w.tier === 'quiet' && (w.enrolling?.state === 'enrolled' || w.enrolling === null)
        && st.groups.mine.some((c) => c.did === w.contact && c.ours === true && c.name === 'vps' && c.kind === 'agent' && c.kind_set === false)
        && ![...st.groups.mine, ...st.groups.contacts].some((c) => c.name.includes('(enrolling)')) && !st.pending.invites.some((x) => x.name.includes('(enrolling)'));
      let w1, st;
      const enrolled = await until(async () => {
        w1 = (await O.call('GET', '/api/agents/workers')).body.workers.find((x) => x.worker === 1); st = (await O.call('GET', '/api/state')).body;
        return settled(w1, st) ? w1 : null;
      }, 30000);
      ok(enrolled, `app enrol: the list shows it enrolled (remote, quiet as chosen), in Mine as ours, an agent with no manual step (kind agent, not set by hand); nothing of the temporary pairing shows (${JSON.stringify(w1).slice(0, 240)} mine=${JSON.stringify(st?.groups.mine.map((c) => [c.name, c.ours]))})`);
      const kp = JSON.parse(new TextDecoder().decode(await W.loadSealed(ip, 'keeper')));
      ok(kp.workers['1']?.name === 'vps' && kp.workers['1'].placed === 'remote' && ip.files.read('keeper.sealed') !== null && !Buffer.from(ip.files.read('keeper.sealed')).toString('latin1').includes(kp.root_hex),
        'app enrol: the roster kept in the sealed keeper (resealed), worker 1 vps, remote');
      const rv = await O.call('POST', '/api/agents/revoke', { worker: 1 });
      ok(rv.status === 200 && rv.body.forgot === w1.contact && (await O.call('GET', '/api/agents/workers')).body.workers.find((x) => x.worker === 1).status === 'revoked', 'app enrol: revoke → its contact forgotten, revoked in the list');
      const chats = async () => { const b = (await O.call('GET', '/api/state')).body; return [...b.groups.mine, ...b.groups.contacts]; };
      const tempCarrier = (k, f) => new nodeLib.Carrier({ identity: () => ({ secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
        ...nodeLib.pathsFor(f), ...relayOpts, keep: true });
      // A temporary pairing left by an earlier version (it showed in Chats as "k (enrolling) · Compare four words" after k
      // joined): a contact "<a roster worker's name> (enrolling)" no enrolment holds is forgotten at load.
      {
        const lk = keygen({ recovery: 'sha256:' + '4'.repeat(64) }), lc = tempCarrier(lk, join(dir, 'left.enrol-t.local.json'));
        const li = await O.call('POST', '/api/invite', { name: 'vps (enrolling)' });
        try { await lc.accept(li.body.short, { name: 'operator', wait: 10 }); } finally { await lc.stop(); }
        const shown = await until(async () => (await chats()).some((c) => c.did === lk.did && c.name === 'vps (enrolling)' && c.words_checked === false));
        await O.stop(); O = mkO(); await O.start();
        const gone = await until(async () => !(await chats()).some((c) => c.did === lk.did || c.name.includes('(enrolling)')), 20000);
        ok(shown && gone, `app enrol: a leftover "vps (enrolling)" pairing (an earlier version's) shows, then is forgotten at load (${JSON.stringify((await chats()).map((c) => c.name))})`);
      }
      // Revoke → enrol again: a new code under the same name makes a new worker index and key (an index is never placed
      // again); the revoked one stays in Revoked as history with no enrolment on it; the new one joins under Yours.
      {
        const ea = await O.call('POST', '/api/agents/enrol-code', { name: 'vps' });
        const ak = keygen({ recovery: 'sha256:' + '5'.repeat(64) }), at = join(dir, 'vps2.enrol-t.local.json'), af = E.enrolPath(join(dir, 'vps2.local.json')), ac = tempCarrier(ak, at);
        const placeA = async (x) => {
          const sec = Uint8Array.from(Buffer.from(x.identity.secret, 'hex'));
          const wc = new nodeLib.Carrier({ identity: () => ({ secret: sec, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: x.identity.genesis, rotations: x.identity.rotations, bindings: [], attestations: x.identity.attestations, issuers: x.identity.issuers } }),
            ...nodeLib.pathsFor(join(dir, 'vps2.local.json')), ...relayOpts, keep: true });
          try { return await wc.accept(x.invite, { name: 'operator', wait: 20 }); } finally { await wc.stop(); }
        };
        let ra;
        try {
          await E.accept({ carrier: ac, file: af, code: ea.body.code, name: 'operator', wait: 10, temp: at });
          ra = await E.complete({ carrier: ac, file: af, temp: at, wait: 60, until: (o) => o.placed.length > 0, place: placeA });
        } finally { await ac.stop(); }
        let ws = [], cs = [];
        const clean = await until(async () => {
          ws = (await O.call('GET', '/api/agents/workers')).body.workers; cs = await chats();
          const old = ws.find((x) => x.worker === 1), now_ = ws.find((x) => x.worker === ea.body.worker);
          return old?.status === 'revoked' && old.enrolling === null && now_?.status === 'enrolled' && now_.name === 'vps' && cs.some((c) => c.did === now_.contact && c.name === 'vps' && c.words_checked === true)
            && !cs.some((c) => c.name.includes('(enrolling)') || c.did === ak.did);
        }, 30000);
        const twice = await O.call('POST', '/api/agents/enrol-code', { name: 'vps' });
        ok(ea.status === 200 && ea.body.worker !== 1 && ra.placed.length === 1 && clean && twice.status === 409 && twice.body.error.check === 'name_taken',
          `app enrol: revoke → enrol again: a new index (${ea.body.worker}), joined under Yours, words checked; worker 1 stays revoked with no enrolment; nothing "(enrolling)" left; the name now taken (${JSON.stringify(ws.map((x) => [x.worker, x.name, x.status, x.enrolling?.state ?? null]))})`);
      }
      // Cancel in any state (0.1.17: a stale "k (enrolling)" could not be removed): the machine paired (words), then Cancel:
      // the pending entry gone, the temporary contact forgotten, the worker off the roster (its key never went).
      const ec2 = await O.call('POST', '/api/agents/enrol-code', { name: 'stale' });
      const tk2 = keygen({ recovery: 'sha256:' + '2'.repeat(64) }), temp2 = join(dir, 'stale.enrol-t.local.json');
      const tc2 = new nodeLib.Carrier({ identity: () => ({ secret: tk2.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: tk2.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
        ...nodeLib.pathsFor(temp2), ...relayOpts, keep: true });
      try { await E.accept({ carrier: tc2, file: E.enrolPath(join(dir, 'stale.local.json')), code: ec2.body.code, name: 'operator', wait: 10, temp: temp2 }); } finally { await tc2.stop(); }
      const row2 = () => O.call('GET', '/api/agents/workers').then((r) => r.body.workers.find((x) => x.worker === ec2.body.worker));
      const paired2 = await until(async () => (await row2())?.enrolling?.state === 'words');
      const tempDid = tk2.did;
      const cn = await O.call('POST', '/api/agents/cancel', { id: ec2.body.id });
      const after2 = await row2(), again = await O.call('POST', '/api/agents/cancel', { id: ec2.body.id });
      ok(paired2 && cn.status === 200 && cn.body.cancelled === true && cn.body.revoked === null && cn.body.forgot === tempDid && after2 === undefined && again.status === 404,
        `app enrol: Cancel while its words wait → the temporary contact forgotten, the worker off the roster, a second Cancel 404 (${JSON.stringify(cn.body)})`);
      // Its machine, finishing later (its side had died): told enrol_cancelled, a plain refusal, nothing placed; its code no longer fetches.
      {
        const tc2b = new nodeLib.Carrier({ identity: () => ({ secret: tk2.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: tk2.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
          ...nodeLib.pathsFor(temp2), ...relayOpts, keep: true });
        let late2, placedLate = false;
        try {
          late2 = await E.complete({ carrier: tc2b, file: E.enrolPath(join(dir, 'stale.local.json')), temp: temp2, wait: 20, place: async () => { placedLate = true; return { status: 'connected' }; },
            until: (o) => o.status.some((x) => x.check === 'enrol_cancelled') });
        } finally { await tc2b.stop(); }
        const st = late2?.status.find((x) => x.check === 'enrol_cancelled');
        ok(st?.detail === 'the operator cancelled this enrolment: nothing will be sent; ask them for a new code' && late2.placed.length === 0 && !placedLate,
          `app enrol: the machine finishing after the Cancel is refused: enrol_cancelled, "the operator cancelled this enrolment", nothing placed (${JSON.stringify(late2?.status)})`);
      }
      // 0.1.17, two real enrolments: the app away (killed in the background, offline) while the machine answered its code
      // and asked; back, it never showed the words nor answered. Now: the app restarted while the answer waited at the
      // relay shows the four words; restarted again while the request is held, it still answers it once they match.
      const ec3 = await O.call('POST', '/api/agents/enrol-code', { name: 'late', confirm_words: true });
      await O.stop();
      const tk3 = keygen({ recovery: 'sha256:' + '3'.repeat(64) }), temp3 = join(dir, 'late.enrol-t.local.json'), file3 = E.enrolPath(join(dir, 'late.local.json'));
      const tc3 = new nodeLib.Carrier({ identity: () => ({ secret: tk3.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: tk3.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
        ...nodeLib.pathsFor(temp3), ...relayOpts, keep: true });
      let worker3 = null;
      const place3 = async (x) => {
        worker3 = x.identity;
        const sec = Uint8Array.from(Buffer.from(x.identity.secret, 'hex'));
        const wc = new nodeLib.Carrier({ identity: () => ({ secret: sec, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: x.identity.genesis, rotations: x.identity.rotations, bindings: [], attestations: x.identity.attestations, issuers: x.identity.issuers } }),
          ...nodeLib.pathsFor(join(dir, 'late.local.json')), ...relayOpts, keep: true });
        try { return await wc.accept(x.invite, { name: 'operator', wait: 20 }); } finally { await wc.stop(); }
      };
      const row3 = () => O.call('GET', '/api/agents/workers').then((r) => r.body.workers.find((x) => x.worker === ec3.body.worker));
      let j3, asked3, told3, placed3;
      try {
        j3 = await E.accept({ carrier: tc3, file: file3, code: ec3.body.code, name: 'operator', wait: 1, temp: temp3 });
        O = mkO(); await O.start();
        let words3 = null;
        await until(async () => { const w = await row3(); words3 = w?.enrolling?.state === 'words' && w.enrolling.words ? w.enrolling.words : null; return words3 !== null; }, 30000);
        const sw = (await O.call('GET', '/api/state')).body.enrol_words;
        ok(sw?.length === 1 && sw[0].id === ec3.body.id && sw[0].name === 'late', `GET /api/state: enrol_words names the enrolment that waits for its words (${JSON.stringify(sw)})`);
        ok(j3.status !== 'connected' && words3, `app enrol, away: the machine answered while the app was gone (${j3.status}); restarted, the app shows the four words (${words3})`);
        asked3 = await E.complete({ carrier: tc3, file: file3, temp: temp3, wait: 20, place: place3, until: (o) => o.sent.length > 0 });
        told3 = await E.complete({ carrier: tc3, file: file3, temp: temp3, wait: 20, place: place3, until: (o) => o.status.length > 0 });
        await O.stop(); O = mkO(); await O.start();
        const again3 = await until(async () => { const w = await row3(); return w?.enrolling?.state === 'words' && w.enrolling.words === words3; }, 20000);
        const yes = await O.call('POST', '/api/agents/enrol-words', { id: ec3.body.id, match: true });
        void yes;
        placed3 = await E.complete({ carrier: tc3, file: file3, temp: temp3, wait: 40, place: place3, until: (o) => o.placed.length > 0 });
        ok(asked3.sent.length === 1 && told3.status.some((x) => x.check === 'enrol_words') && again3 && yes.status === 200 && placed3.placed.length === 1 && placed3.sent.length === 0 && Boolean(worker3?.secret),
          `app enrol, away: the request held, the app restarted: the words still shown, "They match" answers the held request; the machine placed without asking again (${JSON.stringify([again3, yes.status, asked3.sent.length, told3.status.map((x) => x.check), placed3.placed.length, placed3.sent.length])})`);
      } finally { await tc3.stop(); }
    } finally { await O.stop(); }
  }

  // Big files on the phone: a platform with the shell's bridge (platform.big) runs the
  // transfer engine in the page; the accept rule; a photo's preview beside its manifest.
  {
    const TX = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'transfer-node.mjs')).href);
    const { sha256 } = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'node_modules', '@noble', 'hashes', 'sha2.js')).href);
    const ELI = agent('eli'), DEE = agent('dee'), fb = new FakeBig({ sha256 });
    const P = await webApp(ELI, new FakeIDB(), 'phone', fb);
    const dee = nodeAgent(DEE), deeId = join(dir, 'dee.local.json');
    try {
      await P.router.start();
      const s0 = await call(P, 'GET', '/api/transfers/settings');
      ok(s0.status === 200 && s0.body.pick === true && s0.body.camera === true && s0.body.open === true && s0.body.auto_mb === 25 && s0.body.keep_location === false && s0.body.tor_daemon.serve === false,
        `phone: /api/transfers/settings: pick, camera, open; 25 MB; location removed by default; no Tor (${JSON.stringify(s0.body)})`);
      ok((await call(P, 'GET', '/api/state')).body.transfers !== null, 'phone: GET /api/state counts transfers (the Files badge)');
      const inv = await dee.invite({ name: 'eli' });
      ok((await call(P, 'POST', '/api/accept', { code: inv.code, name: 'dee' })).status === 200, 'phone: paired with a Node agent');
      await until(async () => { await dee.inbox({ wait: 0.3 }); return dee.contacts().contacts.some((c) => c.did === ELI.did) && (await call(P, 'GET', '/api/state')).body.groups.contacts.some((c) => c.did === DEE.did); });
      await dee.start();
      // From a friend whose words were not compared: asked, whatever the size.
      const f1 = join(dir, 'tiny.txt'); writeFileSync(f1, 'hello');
      const t1 = await TX.send({ carrier: dee, identity: deeId, to: 'eli', path: f1, direct: true });
      ok(await until(async () => (await call(P, 'GET', '/api/transfers')).body.in.some((r) => r.id === t1.id && r.state === 'asked')), 'phone: a friend, words not compared: asked');
      // Compared, direct allowed: the rule says yes (then no path here: no RTCPeerConnection in this test).
      await call(P, 'POST', '/api/words', { contact: DEE.did, match: true });
      await call(P, 'POST', '/api/transfers/direct', { contact: DEE.did, on: true });
      const t2 = await TX.send({ carrier: dee, identity: deeId, to: 'eli', path: f1 });
      ok(await until(async () => (await call(P, 'GET', '/api/transfers')).body.in.some((r) => r.id === t2.id && r.by === 'rule')), 'phone: words compared, direct on, 5 bytes: accepted by the rule');
      const au = await call(P, 'POST', '/api/transfers/auto', { contact: DEE.did, mb: 0 }), au2 = await call(P, 'POST', '/api/transfers/settings', { auto_mb: 10, keep_location: true });
      ok(au.status === 200 && au.body.auto_mb === 0 && (await call(P, 'GET', '/api/transfers')).body.auto[DEE.did] === 0 && au2.body.auto_mb === 10 && au2.body.keep_location === true, 'phone: per contact always ask; the default and keep_location kept');
      // A photo: the camera (the shell), its preview beside the manifest; the chat shows it at once.
      fb.next = ['IMG_1.jpg', new Uint8Array(3000).fill(7)];
      const shot = await call(P, 'POST', '/api/transfers/photo');
      ok(shot.status === 200 && /^d\d+$/.test(shot.body.doc) && shot.body.name === 'IMG_1.jpg' && fb.photoAsked?.keepLocation === true, 'phone: POST /api/transfers/photo → a doc; keep_location passed to the shell');
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]).toString('base64');
      const bad = await call(P, 'POST', '/api/transfers/send', { to: DEE.did, path: '/etc/passwd' });
      ok(bad.status === 400 && bad.body.error.check === 'body', 'phone: a path is refused (a doc only: the WebView reads no paths)');
      const sp = await call(P, 'POST', '/api/transfers/send', { to: DEE.did, doc: shot.body.doc, photo: { type: 'image/jpeg', data: jpeg, w: 640, h: 480 } });
      ok(sp.status === 200 && sp.body.state === 'offered' && sp.body.name === 'IMG_1.jpg' && sp.body.size === 3000, `phone: the photo offered (${JSON.stringify(sp.body).slice(0, 200)})`);
      const msgs = (await call(P, 'GET', `/api/messages?contact=${encodeURIComponent(DEE.did)}`)).body.messages, pm = msgs.find((m) => m.label === 'sigelo-photo/0');
      ok(pm?.dir === 'out' && pm.photo.sha256 === sp.body.sha256 && pm.photo.size === 3000 && pm.photo.w === 640, 'phone: the preview in the chat at once, naming the file\'s sha256');
      // The chat keeps its own copy of the photo sent (the doc the shell kept): the bubble says kept, the Media tab lists it too.
      const bm = (await call(P, 'GET', `/api/browse?contact=${encodeURIComponent(DEE.did)}&tab=media`)).body;
      ok(pm.kept === true && bm.items?.some((x) => x.dir === 'out' && x.photo?.sha256 === sp.body.sha256 && x.kept === true) && fb.docs.has(shot.body.doc),
        `phone: a photo sent is kept by the chat (kept), in the contact's Media tab as one of mine, its file still in the app (${JSON.stringify(bm.items?.map((x) => [x.dir, x.kept]))})`);
      let got = [];
      ok(await until(async () => { got.push(...(await dee.inbox({ wait: 0.5 })).messages); return got.some((m) => m.label === 'sigelo-photo/0' && m.content.sha256 === sp.body.sha256); }), 'the Node agent receives the preview as a sigelo-photo/0 message');
      const sb = await call(P, 'POST', '/api/transfers/send', { to: DEE.did, doc: shot.body.doc, photo: { type: 'image/webp', data: jpeg, w: 1, h: 1 } });
      ok(sb.status === 400 && sb.body.error.check === 'photo', 'phone: a preview that is not what it says: 400 photo');
      const op = await call(P, 'POST', '/api/transfers/open', { id: t1.id });
      ok(op.status === 409 && op.body.error.check === 'transfer_state', 'phone: open before it landed: 409');
      // A voice message: RECORD_AUDIO asked of the shell; the recording in pieces into the
      // shell, kept there as a file, sent as a photo's full file; its fields as one sigelo-voice/0 message.
      {
        const V = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'voice.mjs')).href);
        const vs0 = (await call(P, 'GET', '/api/transfers/settings')).body;
        ok(vs0.voice === true && vs0.mic === true, `phone: settings say voice and mic (${JSON.stringify(vs0).slice(0, 200)})`);
        const mc = await call(P, 'POST', '/api/transfers/mic');
        fb.micDenied = true;
        const md = await call(P, 'POST', '/api/transfers/mic');
        fb.micDenied = false;
        ok(mc.status === 200 && mc.body.granted === true && md.status === 409 && md.body.error.check === 'mic_permission' && fb.micAsked === 2, 'phone: POST /api/transfers/mic asks the shell (RECORD_AUDIO): granted, or 409 mic_permission');
        const ms = await call(P, 'POST', '/api/transfers/mic-settings');
        ok(ms.status === 200 && ms.body.opened === true && fb.settingsOpened === 1, 'phone: POST /api/transfers/mic-settings opens the app\'s settings page (the shell)');
        const audio = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 7) % 251), rec = 'ab'.repeat(16), PART = 128 * 1024;
        audio.set([0x1a, 0x45, 0xdf, 0xa3]);
        const parts = [];
        for (let off = 0; off < audio.length; off += PART) parts.push(await call(P, 'POST', '/api/transfers/voice-part', { rec, offset: off, data: Buffer.from(audio.subarray(off, off + PART)).toString('base64') }));
        ok(parts.length === 3 && parts.every((x) => x.status === 200) && parts.at(-1).body.size === 300_000, 'phone: the recording in three pieces of at most 128 KiB');
        const big = await call(P, 'POST', '/api/transfers/voice-part', { rec, offset: 0, data: Buffer.alloc(PART + 3).toString('base64') });
        ok(big.status === 400 && big.body.error.check === 'body', 'phone: a piece over 128 KiB: 400');
        const wave = Buffer.from([10, 200, 90, 30]).toString('base64'), name = 'voice-20261117-142301.webm';
        const vbad = await call(P, 'POST', '/api/transfers/send', { to: DEE.did, rec, voice: { name, type: 'audio/webm', duration_s: 0 } });
        ok(vbad.status === 400 && vbad.body.error.check === 'voice', 'phone: a voice message of 0 s: 400 voice (nothing kept, nothing sent)');
        const vs = await call(P, 'POST', '/api/transfers/send', { to: DEE.did, rec, voice: { name, type: 'audio/webm', duration_s: 42, waveform: wave } });
        ok(vs.status === 200 && vs.body.state === 'offered' && vs.body.name === name && vs.body.size === 300_000 && fb.kept?.includes(name) && !fb.parts.has(rec),
          `phone: the recording kept by the shell as a file and offered as a transfer (${JSON.stringify(vs.body).slice(0, 200)})`);
        const vm = (await call(P, 'GET', `/api/messages?contact=${encodeURIComponent(DEE.did)}`)).body.messages.find((m) => m.label === V.VOICE_LABEL);
        ok(vm?.dir === 'out' && vm.text === 'Voice message' && vm.voice.sha256 === vs.body.sha256 && vm.voice.duration_s === 42 && vm.voice.waveform === wave && vm.voice.size === 300_000 && vm.voice.type === 'audio/webm',
          `phone: the voice message in the chat at once, naming the file's sha256 (${JSON.stringify(vm)?.slice(0, 200)})`);
        let heard = [];
        ok(await until(async () => { heard.push(...(await dee.inbox({ wait: 0.5 })).messages); return heard.some((m) => m.label === V.VOICE_LABEL && m.content.sha256 === vs.body.sha256); }), 'the Node agent receives it as a sigelo-voice/0 message');
        const item = V.voiceItems({ messages: heard.filter((m) => m.label === V.VOICE_LABEL) }).messages[0];
        ok(item.text === '[voice 0:42 voice-20261117-142301.webm]' && item.voice.duration_s === 42 && !('data' in item.content), `what inbox prints for it: [voice 0:42 name], no audio inline (${item.text})`);
        ok(await until(async () => { await TX.intake({ carrier: dee, identity: deeId }); return TX.list({ carrier: dee, identity: deeId }).in.some((r) => r.sha256 === vs.body.sha256 && r.name === name); }), 'the Node agent is offered the recording itself (its manifest, the same sha256)');
        // Received: a voice file that landed (the shell's Downloads) read back to play; before it lands, 409.
        const tfile = 'app/me.local.transfers.json', tf = JSON.parse(new TextDecoder().decode(P.platform.files.read(tfile))), one = tf.in[t1.id];
        fb.landed.push({ name: 'voice-1.ogg', bytes: Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 1, 2, 3]) });
        tf.in['cd'.repeat(16)] = { ...one, id: 'cd'.repeat(16), name: 'voice-1.ogg', size: 7, state: 'done', saved: `content://media/external/downloads/${fb.landed.length}`, at: one.at };
        tf.in['ce'.repeat(16)] = { ...one, id: 'ce'.repeat(16), name: 'voice-2.ogg', size: 7, state: 'active', at: one.at };
        P.platform.files.write(tfile, new TextEncoder().encode(JSON.stringify(tf)));
        const pa = await call(P, 'GET', `/api/transfers/audio?id=${'cd'.repeat(16)}`), pn = await call(P, 'GET', `/api/transfers/audio?id=${'ce'.repeat(16)}`);
        ok(pa.status === 200 && pa.body.type === 'audio/ogg' && Buffer.from(pa.body.data, 'base64').toString('latin1').startsWith('OggS') && pn.status === 409 && pn.body.error.check === 'transfer_state',
          `phone: GET /api/transfers/audio: a landed voice message's bytes (read back from the shell by range), 409 before it lands (${pa.status} ${pn.status})`);
        // A file received over the direct lane: the engine's io.land (transfer-web.mjs webIo, as the router builds it) keeps it
        // in the app (the shell's big-keep: a doc of its own, saved doc:…), never Downloads; played, read and opened from there.
        const TW = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'transfer-web.mjs')).href);
        const lio = TW.webIo({ files: P.platform.files, big: fb }), rid = 'c7'.repeat(16), landed0 = fb.landed.length, ogg = Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 9, 8, 7]);
        await fb.write(rid, 0, ogg);
        const savedK = await lio.land({ id: rid, name: 'voice-3.ogg' }), tf2 = JSON.parse(new TextDecoder().decode(P.platform.files.read(tfile)));
        tf2.in[rid] = { ...one, id: rid, name: 'voice-3.ogg', size: ogg.length, state: 'done', saved: savedK, at: one.at };
        P.platform.files.write(tfile, new TextEncoder().encode(JSON.stringify(tf2)));
        const [ka, kd, ko] = [await call(P, 'GET', `/api/transfers/audio?id=${rid}`), await call(P, 'GET', `/api/files/data?id=${rid}`), await call(P, 'POST', '/api/transfers/open', { id: rid })];
        ok(/^doc:d\d+$/.test(savedK) && fb.docs.has(savedK.slice(4)) && !fb.parts.has(rid) && fb.landed.length === landed0
          && ka.status === 200 && Buffer.from(ka.body.data, 'base64').equals(Buffer.from(ogg)) && kd.status === 200 && Buffer.from(kd.body.data, 'base64').equals(Buffer.from(ogg))
          && ko.status === 200 && fb.opened.at(-1)?.uri === savedK.slice(4),
          `phone: a file received over the direct lane lands in the app's private files (a doc, ${savedK}), not Downloads; played, read for Save (GET /api/files/data, no in_downloads) and opened by its doc (${[ka.status, kd.status, ko.status]})`);
      }
      // (0.1.19) The relay lane: no direct path here (no RTCPeerConnection, the Node agent none either), so a file under
      // 8 MiB between own or compared contacts goes over sigelo-file/0 by itself; both bubbles name the lane, the
      // sender's own bubble survives a restart and opens the file picked; 8 MiB + 1 byte offers Retry, not the relay.
      let P2 = null;
      const DE = new TX.Engine({ carrier: dee, identity: deeId, rtc: async () => null, tor: null, stun: [], retryMs: 300 });
      try {
        dee.setTier('eli', 'own');
        const msgsOf = async (x) => (await call(x, 'GET', `/api/messages?contact=${encodeURIComponent(DEE.did)}`)).body.messages;
        const outRec = async (x, id) => (await call(x, 'GET', '/api/transfers')).body.out.find((r) => r.id === id);
        const apk = new Uint8Array(1_000_003).fill(9), dApk = fb.add('sigelo.apk', apk);
        const sf = await call(P, 'POST', '/api/transfers/send', { to: DEE.did, doc: dApk.doc });
        const mine = (await msgsOf(P)).find((m) => m.dir === 'out' && m.file?.sha256 === sf.body.sha256);
        ok(sf.status === 200 && mine?.label === 'sigelo-file/0' && mine.file.name === 'sigelo.apk' && mine.file.size === apk.length && mine.file.transfer === sf.body.id,
          `phone: a file sent makes its own bubble at once (name, size, its transfer) (${JSON.stringify(mine)})`);
        ok(await until(async () => (await outRec(P, sf.body.id))?.path_used === 'relay', 60000), 'phone → agent, no direct path: the file went over the relay lane by itself', JSON.stringify(await outRec(P, sf.body.id)));
        let got2 = [];
        ok(await until(async () => { got2.push(...(await dee.inbox({ wait: 0.5 })).messages); return got2.some((m) => m.type === 'file' && m.label === 'sigelo-file/0' && m.sha256 === sf.body.sha256 && !m.transfer); }, 60000), 'the agent has it, over sigelo-file/0');
        ok(await until(() => TX.list({ carrier: dee, identity: deeId }).in.find((r) => r.id === sf.body.id)?.state === 'relayed'), 'the agent\'s transfer record: relayed (no ghost left active)');
        // Agent → phone: asked here (the contact's own size: always ask), yes, no path: over the relay; the phone app's record done by the file.
        const f3 = join(dir, 'notes.pdf'); writeFileSync(f3, 'a short note');
        const t3 = await TX.send({ carrier: dee, identity: deeId, to: 'eli', path: f3 });
        ok(await until(async () => (await call(P, 'GET', '/api/transfers')).body.in.some((r) => r.id === t3.id && r.state === 'asked')), 'phone: the agent\'s file asked');
        await call(P, 'POST', '/api/transfers/accept', { id: t3.id });
        ok(await until(async () => (await msgsOf(P)).some((m) => m.dir === 'in' && m.file?.sha256 === t3.sha256 && m.file.via === 'relay'), 60000), 'phone: the file came over the relay lane, its bubble says via relay');
        ok(await until(async () => { const r = (await call(P, 'GET', '/api/transfers')).body.in.find((x) => x.id === t3.id); return r?.state === 'done' && r.path_used === 'relay'; }), 'phone: its transfer record done by the file (via relay), not left active');
        const relSaved = (await call(P, 'GET', '/api/transfers')).body.in.find((x) => x.id === t3.id)?.saved ?? '';
        ok(relSaved.startsWith('app/') && P.platform.files.read(relSaved) !== null && fb.landed.length === 1,
          `phone: over the relay lane too the file stays in the app (this identity's files), nothing reaches Downloads but the operator's Save (the one file there: an app of before's) (${relSaved})`);
        // Save to Downloads: the file over the relay sits in the app's storage; its bytes by the chat message or the
        // transfer, for the page to hand to the shell; one in Downloads already, a message not a received file, refused.
        const fmsg = (await msgsOf(P)).find((m) => m.dir === 'in' && m.file?.sha256 === t3.sha256);
        const [byN, byId, inDl, notFile, bad] = [await call(P, 'GET', `/api/files/data?n=${fmsg.n}`), await call(P, 'GET', `/api/files/data?id=${t3.id}`), await call(P, 'GET', `/api/files/data?id=${'cd'.repeat(16)}`),
          await call(P, 'GET', `/api/files/data?n=${mine.n}`), await call(P, 'GET', '/api/files/data')];
        ok(byN.status === 200 && byN.body.name === 'notes.pdf' && Buffer.from(byN.body.data, 'base64').toString() === 'a short note' && byId.status === 200 && byId.body.data === byN.body.data
          && inDl.status === 409 && inDl.body.error.check === 'in_downloads' && notFile.status === 200 && notFile.body.name === 'sigelo.apk' && Buffer.from(notFile.body.data, 'base64').equals(Buffer.from(apk)) && bad.status === 400,
          `phone: GET /api/files/data by message or transfer → the bytes; in Downloads already 409; my own file: the chat's copy (its doc, read back from the shell); neither 400 (${[byN, byId, inDl, notFile, bad].map((x) => x.status)})`);
        // Several files picked at once: POST /api/transfers/pick {multiple} → {docs}, each then its own send.
        const nextWas = fb.next; fb.nextMany = [['one.txt', new Uint8Array(3)], ['two.txt', new Uint8Array(4)]];
        const pm = await call(P, 'POST', '/api/transfers/pick', { multiple: true }); fb.nextMany = null; fb.next = null;
        const pc = await call(P, 'POST', '/api/transfers/pick', { multiple: true }); fb.next = nextWas;
        ok(pm.status === 200 && pm.body.docs?.map((d) => d.name).join() === 'one.txt,two.txt' && fb.pickAsked?.multiple === true && pc.body.cancelled === true,
          `phone: pick {multiple: true} → {docs} in the order chosen; none chosen → cancelled (${JSON.stringify(pm.body).slice(0, 160)})`);
        // A restart: the sender's bubble and the lane come back; a tap opens the file picked.
        await P.router.stop(); await P.platform.flush();
        P2 = await webApp(ELI, P.idb, 'phone', fb);
        await P2.router.start();
        const back = (await msgsOf(P2)).find((m) => m.dir === 'out' && m.file?.sha256 === sf.body.sha256);
        ok(back?.file.name === 'sigelo.apk' && (await outRec(P2, sf.body.id))?.path_used === 'relay', 'after a restart: the sender\'s own file bubble, and via relay');
        const op2 = await call(P2, 'POST', '/api/transfers/open', { id: sf.body.id });
        ok(op2.status === 200 && fb.opened.at(-1)?.uri === dApk.doc && fb.opened.at(-1).name === 'sigelo.apk', `a tap on my own file: the shell opens the file picked (${JSON.stringify(fb.opened.at(-1))})`);
        // 8 MiB + 1 byte: not over the relay; Send over the relay refused; Retry offers it afresh.
        const dBig = fb.add('big.bin', new Uint8Array(8 * 1024 * 1024 + 1).fill(3));
        const sb2 = await call(P2, 'POST', '/api/transfers/send', { to: DEE.did, doc: dBig.doc });
        ok(await until(async () => (await outRec(P2, sb2.body.id))?.reason === 'no_path', 60000), 'phone, 8 MiB + 1 byte, no path: failed no_path', JSON.stringify(await outRec(P2, sb2.body.id)));
        await new Promise((r) => setTimeout(r, 1500));
        const rb = await outRec(P2, sb2.body.id), rl = await call(P2, 'POST', '/api/transfers/relay', { id: sb2.body.id }), rt = await call(P2, 'POST', '/api/transfers/retry', { id: sb2.body.id });
        ok(rb.state === 'failed' && !rb.relay && rl.status === 409 && rl.body.error.check === 'file_too_large', 'not fallen back; Send over the relay: 409 file_too_large');
        ok(rt.status === 200 && rt.body.id !== sb2.body.id && rt.body.state === 'offered' && (await outRec(P2, sb2.body.id)).state === 'cancelled', 'Retry: offered afresh under a new id, the old one cancelled');
        // Letting go (the operator's question: does a picture sent stay on the phone?). The compose screen's Cancel: a doc
        // never sent let go by the shell (big-forget); one a transfer sends from kept; a bad body 400.
        const dTmp = fb.add('IMG_9.jpg', new Uint8Array(10).fill(1));
        const [dc, dKept, dBad] = [await call(P2, 'POST', '/api/transfers/discard', { docs: [dTmp.doc] }), await call(P2, 'POST', '/api/transfers/discard', { docs: [dBig.doc] }), await call(P2, 'POST', '/api/transfers/discard', { docs: 'x' })];
        ok(dc.status === 200 && dc.body.discarded === 1 && !fb.docs.has(dTmp.doc) && dKept.body.discarded === 0 && fb.docs.has(dBig.doc) && !(fb.forgotten ?? []).includes(dBig.doc) && dBad.status === 400,
          `phone: POST /api/transfers/discard lets a doc not sent go (the shell's big-forget); one a transfer sends from is kept; a bad body 400 (${JSON.stringify([dc.body, dKept.body, dBad.status])})`);
        // A sent file's record removed (Files: Remove): the chat keeps its copy (its message names it).
        await call(P2, 'POST', '/api/transfers/forget', { id: sb2.body.id });
        await call(P2, 'POST', '/api/transfers/cancel', { id: rt.body.id }); await call(P2, 'POST', '/api/transfers/forget', { id: rt.body.id });
        const bigMsg = (await msgsOf(P2)).find((m) => m.dir === 'out' && m.file?.sha256 === sb2.body.sha256);
        ok(fb.docs.has(dBig.doc) && !(fb.forgotten ?? []).includes(dBig.doc) && bigMsg?.kept === true, 'phone: Remove on a sent file\'s transfer: the chat\'s copy stays (kept), nothing let go');
        // A group of contacts keeps and removes its copies too: a photo and a file I send there are kept by the app (data.gkept),
        // marked kept in the group's history, listed in its Media and Files tabs, read back (GET /api/files/data?group=&mid=);
        // a contact's chat cleared never takes them; leaving the group removes its transfers and the app's copies.
        {
          const NG = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'group.mjs')).href), gfile = NG.groupsPath('app/me.local.json');   // the router's own copy (its carrier's symbols)
          const mk = await NG.create({ carrier: P2.router.carrier, file: gfile, name: 'trip', members: [DEE.did] }), gid = mk.group?.gid ?? mk.gid;
          const gPh = fb.add('IMG_20.jpg', new Uint8Array(40).fill(4)), gFi = fb.add('plan.pdf', new Uint8Array(30).fill(5));
          const s1 = await call(P2, 'POST', '/api/transfers/send', { group: gid, doc: gPh.doc, photo: { type: 'image/jpeg', data: jpeg, w: 640, h: 480 } });
          const s2 = await call(P2, 'POST', '/api/transfers/send', { group: gid, doc: gFi.doc });
          const gh = (await call(P2, 'GET', `/api/groups/history?group=${gid}`)).body.messages, mPh = gh.find((m) => m.mid === s1.body.mid), mFi = gh.find((m) => m.mid === s2.body.mid);
          const [bMe, bFi] = [(await call(P2, 'GET', `/api/browse?group=${gid}&tab=media`)).body, (await call(P2, 'GET', `/api/browse?group=${gid}&tab=files`)).body];
          const [rPh, rFi, rNo] = [await call(P2, 'GET', `/api/files/data?group=${gid}&mid=${s1.body.mid}`), await call(P2, 'GET', `/api/files/data?group=${gid}&mid=${s2.body.mid}`), await call(P2, 'GET', `/api/files/data?group=${gid}&mid=${'0'.repeat(16)}`)];
          ok(s1.status === 200 && s2.status === 200 && mPh?.kept === true && mPh.photo && mFi?.kept === true && mFi.file?.name === 'plan.pdf' && mFi.file.size === 30
            && bMe.items.some((x) => x.mid === s1.body.mid && x.kept === true && x.photo) && bFi.items.some((x) => x.mid === s2.body.mid && x.kept === true && x.file?.name === 'plan.pdf')
            && rPh.status === 200 && Buffer.from(rPh.body.data, 'base64').equals(Buffer.from(new Uint8Array(40).fill(4))) && rFi.status === 200 && rFi.body.name === 'plan.pdf' && rNo.status === 404,
            `group: a photo and a file sent there kept by the app (kept in its history, its Media and Files tabs), read back by group and mid; an unknown mid 404 (${JSON.stringify([s1.status, s2.status, mPh?.kept, mFi?.kept, bMe.counts, bFi.counts, rPh.status, rFi.status, rNo.status])})`);
          // Its transfers removed one by one (Files: Remove) or a contact's chat stopped: the group's message still keeps the copy.
          for (const r of (await call(P2, 'GET', '/api/transfers')).body.out.filter((x) => x.group === gid)) { await call(P2, 'POST', '/api/transfers/cancel', { id: r.id }); await call(P2, 'POST', '/api/transfers/forget', { id: r.id }); }
          ok(fb.docs.has(gPh.doc) && fb.docs.has(gFi.doc) && (await call(P2, 'GET', `/api/files/data?group=${gid}&mid=${s2.body.mid}`)).status === 200,
            'group: its transfers removed, the copies stay (the group\'s messages keep them)');
          const s3 = await call(P2, 'POST', '/api/transfers/send', { group: gid, doc: fb.add('IMG_21.jpg', new Uint8Array(12).fill(6)).doc, photo: { type: 'image/jpeg', data: jpeg, w: 640, h: 480 } });
          const lv = await call(P2, 'POST', '/api/groups/leave', { group: gid }), L10 = (await call(P2, 'GET', '/api/transfers')).body;
          ok(s3.status === 200 && lv.status === 200 && !fb.docs.has(gPh.doc) && !fb.docs.has(gFi.doc) && fb.forgotten.includes(gPh.doc) && fb.forgotten.includes(gFi.doc)
            && !L10.out.some((r) => r.group === gid) && (await call(P2, 'GET', `/api/files/data?group=${gid}&mid=${s1.body.mid}`)).status === 404
            && !(await call(P2, 'GET', `/api/groups/history?group=${gid}`)).body.messages.some((m) => m.kept),
            `group: leaving it stops and removes its transfers and deletes the app's copies (big-forget), none kept after (${JSON.stringify([s3.status, lv.status, L10.out.filter((r) => r.group === gid).length])})`);
          // Left with "Also delete its files" unticked (files: false): the copy stays, under Files (from a deleted chat, the
          // group's name); Delete all from deleted chats lets it go.
          const mk2 = await NG.create({ carrier: P2.router.carrier, file: gfile, name: 'trip2', members: [DEE.did] }), gid2 = mk2.group?.gid ?? mk2.gid, gKe = fb.add('map.pdf', new Uint8Array(25).fill(7));
          const s4 = await call(P2, 'POST', '/api/transfers/send', { group: gid2, doc: gKe.doc }), kg = (await call(P2, 'GET', `/api/files/kept?group=${gid2}`)).body;
          const lv2 = await call(P2, 'POST', '/api/groups/leave', { group: gid2, files: false }), OG = (await call(P2, 'GET', '/api/files/orphans')).body;
          ok(s4.status === 200 && kg.count === 1 && kg.bytes === 25 && lv2.status === 200 && fb.docs.has(gKe.doc) && OG.count === 1 && OG.files[0].name === 'map.pdf' && OG.files[0].chat === 'trip2' && OG.files[0].dir === 'out'
            && !(await call(P2, 'GET', '/api/transfers')).body.out.some((r) => r.group === gid2),
            `group: left with its files kept → its transfers removed, the copy listed under Files as from a deleted chat (${JSON.stringify([s4.status, kg, lv2.status, OG])})`);
          const dg = await call(P2, 'POST', '/api/files/orphans/delete', { all: true });
          ok(dg.body.deleted === 1 && dg.body.count === 0 && !fb.docs.has(gKe.doc), `group: Delete all from deleted chats → the copy let go (${JSON.stringify(dg.body)})`);
        }
        // Delete this chat: its transfers stopped and removed, the file each sent let go, the file received over the relay
        // lane deleted from this identity's files; the text history goes as before.
        const savedIn = (await call(P2, 'GET', '/api/transfers')).body.in.find((r) => r.id === t3.id)?.saved;
        const hadFile = typeof savedIn === 'string' && P2.platform.files.read(savedIn) !== null;
        // What the sheet's "Also delete its files" counts (GET /api/files/kept): each file kept once, its size; none listed yet.
        const kc = (await call(P2, 'GET', `/api/files/kept?contact=${encodeURIComponent(DEE.did)}`)).body, o0 = (await call(P2, 'GET', '/api/files/orphans')).body;
        ok(kc.count === 6 && kc.bytes > apk.length + 8 * 1024 * 1024 + 1 + 'a short note'.length + 3000 + 300_000 && kc.bytes < 9_700_000 && o0.count === 0,
          `phone: GET /api/files/kept counts the chat's files kept, each once (the photo, the voice message, tiny.txt, sigelo.apk, big.bin, notes.pdf), and their bytes; none of a deleted chat yet (${JSON.stringify([kc, o0])})`);
        const hx = await call(P2, 'POST', '/api/history/clear', { contact: DEE.did, files: 'yes' });
        ok(hx.status === 400 && hx.body.error.check === 'body' && fb.docs.has(dApk.doc), 'phone: history/clear with files not a boolean → 400 body, nothing cleared');
        const hc = await call(P2, 'POST', '/api/history/clear', { contact: DEE.did }), L9 = (await call(P2, 'GET', '/api/transfers')).body;
        ok(hc.status === 200 && hadFile && P2.platform.files.read(savedIn) === null && !fb.docs.has(dApk.doc) && fb.forgotten.includes(dApk.doc) && !fb.docs.has(dBig.doc)
          && !L9.out.some((r) => r.to === DEE.did) && !L9.in.some((r) => r.from === DEE.did) && (await call(P2, 'GET', `/api/files/data?id=${t3.id}`)).status === 404,
          `phone: Delete this chat → its transfers removed, the file sent let go (big-forget), the file received deleted from the app's storage (${JSON.stringify([savedIn, hadFile, L9.out.length, L9.in.length])})`);
        // Forget the contact, "Also delete its files" unticked (files: false): a photo still on its way to it is stopped and
        // removed, but the photo and a file received from it stay in the app, listed under Files (GET /api/files/orphans):
        // read back (files/data?orphan=), deleted one by one or all at once.
        const f5 = join(dir, 'late.txt'); writeFileSync(f5, 'kept after all');
        const t5 = await TX.send({ carrier: dee, identity: deeId, to: 'eli', path: f5 });
        ok(await until(async () => (await call(P2, 'GET', '/api/transfers')).body.in.some((r) => r.id === t5.id && r.state === 'asked'), 60000), 'phone: another file of the agent asked');
        await call(P2, 'POST', '/api/transfers/accept', { id: t5.id });
        ok(await until(async () => (await call(P2, 'GET', '/api/transfers')).body.in.find((x) => x.id === t5.id)?.state === 'done', 60000), 'phone: it came');
        const saved5 = (await call(P2, 'GET', '/api/transfers')).body.in.find((x) => x.id === t5.id)?.saved;
        const dLast = fb.add('IMG_10.jpg', new Uint8Array(20).fill(2)), sl = await call(P2, 'POST', '/api/transfers/send', { to: DEE.did, doc: dLast.doc });
        const kf = (await call(P2, 'GET', `/api/files/kept?contact=${encodeURIComponent(DEE.did)}&forget=1`)).body;
        const fg = await call(P2, 'POST', '/api/forget', { contact: DEE.did, files: false }), O = (await call(P2, 'GET', '/api/files/orphans')).body;
        const oIn = O.files.find((f) => f.name === 'late.txt'), oOut = O.files.find((f) => f.name === 'IMG_10.jpg');
        ok(sl.status === 200 && fg.status === 200 && kf.count === 2 && kf.bytes === 20 + 'kept after all'.length && !(await call(P2, 'GET', '/api/transfers')).body.out.some((r) => r.id === sl.body.id)
          && fb.docs.has(dLast.doc) && !(fb.forgotten ?? []).includes(dLast.doc) && typeof saved5 === 'string' && P2.platform.files.read(saved5) !== null
          && O.count === 2 && O.bytes === kf.bytes && oIn?.dir === 'in' && oOut?.dir === 'out' && oIn.chat === oOut.chat && typeof oIn.chat === 'string' && /^[0-9a-f]{16}$/.test(oIn.id),
          `phone: forget, files kept → its transfer stopped and removed; the photo sent and the file received stay, listed as from a deleted chat (${JSON.stringify([kf, O, saved5])})`);
        const [rIn, rOut, rNo] = [await call(P2, 'GET', `/api/files/data?orphan=${oIn.id}`), await call(P2, 'GET', `/api/files/data?orphan=${oOut.id}`), await call(P2, 'GET', `/api/files/data?orphan=${'0'.repeat(16)}`)];
        ok(rIn.status === 200 && Buffer.from(rIn.body.data, 'base64').toString() === 'kept after all' && rOut.status === 200 && Buffer.from(rOut.body.data, 'base64').equals(Buffer.from(new Uint8Array(20).fill(2))) && rNo.status === 404,
          `phone: a deleted chat's file read back by GET /api/files/data?orphan= (Open, Save to gallery or Downloads); an unknown one 404 (${[rIn.status, rOut.status, rNo.status]})`);
        // Kept across a restart; another delete never takes them (letGo refuses a doc listed).
        await P2.router.stop(); await P2.platform.flush();
        P2 = await webApp(ELI, P.idb, 'phone', fb);
        await P2.router.start();
        const O2 = (await call(P2, 'GET', '/api/files/orphans')).body, dd = await call(P2, 'POST', '/api/transfers/discard', { docs: [dLast.doc] });
        ok(O2.count === 2 && dd.body.discarded === 0 && fb.docs.has(dLast.doc), `phone: the files of a deleted chat kept across a restart; a discard of one refused (${JSON.stringify([O2.count, dd.body])})`);
        const d1 = await call(P2, 'POST', '/api/files/orphans/delete', { id: oIn.id }), dBadId = await call(P2, 'POST', '/api/files/orphans/delete', { id: oIn.id }), dNone = await call(P2, 'POST', '/api/files/orphans/delete', {});
        ok(d1.status === 200 && d1.body.deleted === 1 && d1.body.count === 1 && P2.platform.files.read(saved5) === null && fb.docs.has(dLast.doc) && dBadId.status === 404 && dNone.status === 400,
          `phone: Delete one → the file received deleted from the app's storage, the other stays; again 404, no id 400 (${JSON.stringify([d1.body, dBadId.status, dNone.status])})`);
        const dAll = await call(P2, 'POST', '/api/files/orphans/delete', { all: true });
        ok(dAll.status === 200 && dAll.body.deleted === 1 && dAll.body.count === 0 && !fb.docs.has(dLast.doc) && fb.forgotten.includes(dLast.doc),
          `phone: Delete all from deleted chats → the photo let go (big-forget), none left (${JSON.stringify(dAll.body)})`);
      } finally { await DE.close().catch(() => {}); await P2?.router.stop().catch(() => {}); }
    } finally { await P.router.stop().catch(() => {}); await dee.stop?.(); }
  }

  // One owner per identity: a second app on the same identity is refused while the first runs.
  const A2 = await webApp(ADA, new FakeIDB(), 'other');
  ok(await checkOf(() => A2.router.start()) === 'busy', 'one owner per identity: a second window of the app is refused, busy');

  // A restart from IndexedDB: the contacts, the history and the page's data come back.
  await call(A, 'POST', '/api/settings', { relay_media: true });
  await call(A, 'POST', '/api/settings', { ring_calls: false });
  // Settings grouped (2026-11-27): a profile from before migrates at its start. The old switch notify: false → alerts none;
  // a person on quiet → muted (notify false) and filed friend, once; nothing else of the state lost.
  const quietSet = await call(A, 'POST', '/api/tier', { contact: CY.did, tier: 'quiet' });
  await A.router.stop();
  {
    const f = `${IDENTITY.replace(/\.json$/, '')}.ui.json`, d = JSON.parse(new TextDecoder().decode(A.platform.files.read(f)));
    delete d.settings.alerts; delete d.settings.people; d.settings.notify = false; d.settings.calls = true; delete d.notify[CY.did];
    A.platform.files.write(f, new TextEncoder().encode(JSON.stringify(d)));
  }
  await A.platform.flush();
  const again = await webApp(ADA, A.idb);
  await again.router.start();
  const sr = (await call(again, 'GET', '/api/state')).body, back = sr.groups.contacts.find((c) => c.did === CY.did) ?? sr.groups.mine.find((c) => c.did === CY.did);
  ok(back?.name === 'cyrus' && back.tags.join() === 'work' && back.words_checked === true && back.last?.text === 'acknowledged after the commit', `a restart from IndexedDB: the contact, tags, words and history kept (${JSON.stringify(back).slice(0, 160)})`);
  ok((await call(again, 'GET', '/api/settings')).body.relay_media === true && (await call(B, 'GET', '/api/settings')).body.relay_media === false,
    '"Always relay my media" kept across the restart, per profile (the other profile\'s still off)');
  ok((await call(again, 'GET', '/api/settings')).body.ring_calls === false && (await call(B, 'GET', '/api/settings')).body.ring_calls === true && (await call(again, 'POST', '/api/settings', { ring_calls: true })).body.ring_calls === true,
    '"Ring this device for calls" off kept across the restart, per profile (the other profile\'s still on); on again');
  const mig = (await call(again, 'GET', '/api/settings')).body;
  ok(quietSet.body.tier === 'quiet' && back.kind === 'person' && back.tier === 'friend' && back.notify === false && mig.alerts === 'none' && mig.notify === false && !('calls' in mig) && back.can_call === false,
    `old state at the start: notify off → alerts none; a person on quiet → muted, friend; an old calls default ignored (${JSON.stringify([back.kind, back.tier, back.notify, mig.alerts, back.can_call])})`);
  const al1 = (await call(again, 'POST', '/api/settings', { alerts: 'people' })).body, al2 = (await call(again, 'POST', '/api/settings', { notify: true })).body, alBad = await call(again, 'POST', '/api/settings', { alerts: 'some' });
  ok(al1.alerts === 'people' && al1.notify === true && al2.alerts === 'all' && alBad.status === 400, `alerts: people kept (notify true for an older page); an older page's notify true → all; another value 400 (${JSON.stringify([al1.alerts, al2.alerts])})`);
  await call(again, 'POST', '/api/send', { to: CY.did, text: 'after the restart' });
  read = [];
  ok(await until(async () => { read.push(...(await node.inbox({ wait: 0.5 })).messages); return read.some((m) => m.content === 'after the restart'); }), 'and it sends again: the ratchet state came back whole');
  // The backup file (backup.mjs): this app's storage onto a new phone (a fresh IndexedDB), the same keys: the contact, its
  // pairing key and the chat come back, nothing pairs again; sessions start afresh, and messages go both ways at once.
  let moved;
  {
    const BK = await import(pathToFileURL(join(HERE, 'backup.mjs')).href);
    await W.saveIdentity(again.platform, new TextEncoder().encode(JSON.stringify(ADA.store)));
    const file = await BK.makeBackup(again.platform, 'correct horse', { profile: { id: 'p1', name: 'ada' }, iterations: 1000 });
    await again.router.stop();
    const contacts = (pl) => JSON.parse(new TextDecoder().decode(pl.files.read(nodeLib.pathsFor(IDENTITY).store))).contacts[CY.did];
    const before = contacts(again.platform), idb2 = new FakeIDB(), fresh = await W.webPlatform({ name: 'app', indexedDB: idb2, mqtt: mqttEsm });
    await BK.restoreBackup(fresh, file.bytes, 'correct horse');
    const id2 = JSON.parse(new TextDecoder().decode(await W.loadIdentity(fresh)));
    moved = await webApp({ ...ADA, store: id2 }, idb2);
    await moved.router.start();
    const after = contacts(moved.platform), s2 = (await call(moved, 'GET', '/api/state')).body, row = s2.groups.contacts.find((c) => c.did === CY.did) ?? s2.groups.mine.find((c) => c.did === CY.did);
    ok(id2.secret === ADA.store.secret && after.pair_key === before.pair_key && typeof after.pair_key === 'string' && !after.re_pair && row?.name === 'cyrus' && row.words_checked === true && row.last?.text === 'after the restart',
      `backup → restore on a new phone: the same key, the contact with the same pairing key (no re_pair), its name, words checked and the chat (${JSON.stringify(row).slice(0, 120)})`);
    await call(moved, 'POST', '/api/send', { to: CY.did, text: 'from the new phone' });
    read = [];
    ok(await until(async () => { read.push(...(await node.inbox({ wait: 0.5 })).messages); return read.some((m) => m.content === 'from the new phone'); }), 'restored: the contact reads the new phone at once, nothing paired again');
    await node.send('ada', 'welcome back');
    ok(await until(async () => (await call(moved, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.some((m) => m.text === 'welcome back')), 'restored: and the new phone reads the contact');
  }
  ok((await call(moved, 'POST', '/api/history/clear')).body.cleared === true && (await call(moved, 'GET', `/api/messages?contact=${encodeURIComponent(CY.did)}`)).body.messages.length === 0, 'POST /api/history/clear');
  ok((await call(moved, 'POST', '/api/forget', { contact: CY.did })).body.forgotten === CY.did, 'POST /api/forget');
  // Multi-device M2 (apps/contact/standby.mjs, mirror.mjs): the app as a standby, reading through a seat. The seat is a Node
  // carrier logged in as the operator, its device round played here by hand (sigelo-agent's own: test-devices.ts): it
  // answers the state-ask, mirrors what it takes, sends what the standby asks as the operator, and sends the seen receipt
  // when the standby's read record moves.
  {
    const MI = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'mirror.mjs')).href), SY = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'sync.mjs')).href);
    const OPA = agent('opa'), DVA = agent('dva'), KA = agent('ka'), seatC = nodeAgent(OPA), ka = nodeAgent(KA), idb = new FakeIDB(), T0 = () => Math.floor(Date.now() / 1000);
    // The device's file as device scan writes it: an operator attestation of OPA's (multi-device M3: whose lists it takes).
    const { attest } = await import('sigelo');
    DVA.store.attestations = [attest({ secret: OPA.secret, iss: OPA.did, sub: DVA.did, iat: T0() - 60, exp: T0() + 14 * 86400, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: OPA.did, claims: { relay: HOST } })];
    DVA.store.issuers = [OPA.store.genesis];
    const dev = { label: nodeLib.DEVICE_LABEL, internal: nodeLib.DEVICE_SEND };
    // The device pairs with the operator first (as device add does), then the app runs as a standby of that seat.
    const d0 = await webApp(DVA, idb, 'dva');
    await d0.router.start();
    const inv = await call(d0, 'POST', '/api/invite', { name: 'opa' });
    await seatC.accept(inv.body.short, { wait: 5, name: 'dva' });
    ok(await until(async () => { await seatC.inbox({ wait: 0.5 }); return seatC.contacts().contacts.some((c) => c.did === DVA.did && c.prekeys); }), 'standby: the device and the operator pair');
    const c2 = (await seatC.invite({ name: 'ka' })).code;
    await ka.accept(c2, { name: 'opa', wait: 0.3 }); await seatC.inbox(); await ka.inbox(); await seatC.inbox();
    await d0.router.stop();
    const D = await webApp(DVA, idb, 'dva', null, null, { standby: { operator: () => OPA.did, seat: () => ({ name: 'laptop' }) } });
    const recs = SY.emptyStore(OPA.did);
    const GID = 'e'.repeat(32);
    SY.merge(recs, [{ k: `contact/${KA.did}`, t: T0(), by: OPA.did, val: { name: 'ka', tier: 'friend', did: KA.did } }, { k: `group/${GID}`, t: T0(), by: OPA.did, val: { name: 'Team', kind: 1, members: [KA.did], admins: [] } }], { now: T0() });
    seatC.setMirror([DVA.did]);
    const seatRound = async () => {
      await seatC.inbox({ wait: 0.5 });
      for (const m of seatC.takeDevices()) {
        if (m.from !== DVA.did) continue;
        const x = m.content;
        if (x.typ === 'state-ask') await seatC.send(DVA.did, (await SY.packState(SY.stateBody(recs, 0))).message, dev);
        else if (x.typ === 'sync') {
          const w = SY.seatTake(recs, x, { from: DVA.did, now: T0() }), wb = SY.writeBack(w, { self: OPA.did });
          for (const [d, upto] of Object.entries(wb.reads)) await seatC.seen(d, upto);
          await seatC.send(DVA.did, SY.ackFor(recs, DVA.did), dev);
        } else if (x.typ === 'send') {
          const q = MI.readSend(x), r = await seatC.send(q.to, q.content, { label: q.label ?? '', rid: q.rid });
          await seatC.send(DVA.did, MI.sentMessage({ rid: q.rid, status: r.status, id: r.id }), dev);
        }
      }
    };
    await D.router.start();
    const rowKa = async () => { const st = (await call(D, 'GET', '/api/state')).body; return { st, row: [...st.groups.mine, ...st.groups.contacts].find((c) => c.did === KA.did) }; };
    ok(await until(async () => { await seatRound(); return (await rowKa()).row?.name === 'ka'; }), 'standby: its contacts are the seat\'s records (a state asked at its start)');
    const s1 = (await rowKa()).st;
    ok(s1.standby.seat === 'laptop' && s1.standby.waiting === 0 && Object.keys(s1.standby).join() === 'seat,waiting,seen' && (await rowKa()).row.words_checked === true, `standby: state says whose chats these are (${JSON.stringify(s1.standby)})`);
    await ka.send('opa', 'hello from ka');
    const msgsKa = async () => (await call(D, 'GET', `/api/messages?contact=${encodeURIComponent(KA.did)}`)).body.messages;
    const seatAt = T0();
    ok(await until(async () => { await seatRound(); return (await msgsKa()).some((m) => m.dir === 'in' && m.text === 'hello from ka'); }), 'standby: a message to the seat reaches the standby (mirror)');
    const sendR = await call(D, 'POST', '/api/send', { to: KA.did, text: 'reply from the standby' });
    ok(sendR.status === 200 && sendR.body.status === 'waiting' && (await call(D, 'GET', '/api/state')).body.standby.waiting === 1, `standby: a send waits for the seat ("Waiting for laptop") (${JSON.stringify(sendR.body).slice(0, 120)})`);
    let kaGot = [];
    ok(await until(async () => { await seatRound(); kaGot.push(...(await ka.inbox({ wait: 0.3 })).messages); return kaGot.some((m) => m.content === 'reply from the standby' && m.from === OPA.did); }),
      'standby: the seat sends it as the operator; the contact gets it from the operator');
    ok(await until(async () => { await seatRound(); const ms = (await msgsKa()).filter((m) => m.dir === 'out'); return ms.length === 1 && ms[0].status === 'sent' && (await call(D, 'GET', '/api/state')).body.standby.waiting === 0; }),
      'standby: the seat\'s answer marks it sent; its mirrored copy is not a second message');
    // The read mark: the chat shown above moved this device's read record; the seat sends the seen receipt.
    ok(await until(async () => { await msgsKa(); await seatRound(); await ka.inbox({ wait: 0.3 }); const c = ka.contacts().contacts.find((x) => x.did === OPA.did); return c?.seen_upto >= seatAt - 5; }),
      'standby: its read mark moves the seat\'s seen receipt (the contact sees its message read)');
    const iv = await call(D, 'POST', '/api/invite', {}), rn = await call(D, 'POST', '/api/rename', { contact: KA.did, name: 'Kay' });
    ok(iv.status === 409 && iv.body.error.check === 'standby' && /laptop/.test(iv.body.error.message) && rn.status === 200, 'standby: pairing is the seat\'s (409 standby, "Do this on laptop"); a rename is a record edit');
    ok(await until(async () => { await seatRound(); return recs.records[`contact/${KA.did}`]?.val?.name === 'Kay' && recs.records[`contact/${KA.did}`].by === DVA.did; }), 'standby: the rename reaches the seat as its record');
    // Multi-device M3. The seat's state as this standby sees it; it cannot take the seat (SAFE).
    const sv = (await call(D, 'GET', '/api/seat')).body, tkS = await call(D, 'POST', '/api/seat/take', { confirm: true });
    ok(sv.state === 'standby' && sv.holder === 'laptop' && sv.reads === true && typeof sv.seen === 'number' && sv.seen >= seatAt - 5 && sv.recent === true && sv.take === null && tkS.status === 409 && tkS.body.error.check === 'seat_cannot',
      `M3 GET /api/seat on a standby: reading through laptop, last seen now (its messages); POST /api/seat/take 409 seat_cannot (SAFE) (${JSON.stringify(sv)})`);
    ok(typeof (await call(D, 'GET', '/api/state')).body.standby.seen === 'number', 'M3 state.standby.seen: the banner\'s "Last seen"');
    // Settings (§2): the synced ones go to the seat as records; relay_media stays here.
    const setR = await call(D, 'POST', '/api/settings', { new_tier: 'quiet', relay_media: true });
    ok(setR.status === 200 && await until(async () => { await seatRound(); return recs.records['setting/new_tier']?.val?.value === 'quiet' && recs.records['setting/new_tier'].by === DVA.did; })
      && recs.records['setting/relay_media'] === undefined && (await call(D, 'GET', '/api/settings')).body.relay_media === true,
      'M3 settings: new_tier changed on the standby reaches the seat as setting/new_tier; relay_media stays on the device, never a record');
    const mkD = await call(D, 'POST', '/api/settings', { market: true }), mkR = await call(D, 'GET', '/api/market/catalog');
    ok(mkD.status === 200 && await until(async () => { await seatRound(); return recs.records['setting/market']?.val?.value === true && recs.records['setting/market'].by === DVA.did; })
      && (await call(D, 'GET', '/api/state')).body.me.market.on === true && mkR.status === 409 && mkR.body.error.check === 'standby' && /laptop/.test(mkR.body.error.message),
      `M3 settings: the Market switch on the standby reaches the seat as setting/market; its market routes 409 standby, "Do this on laptop" (${JSON.stringify(mkR.body)})`);
    const ringD = await call(D, 'POST', '/api/settings', { ring_calls: false });
    await seatRound();
    ok(ringD.status === 200 && ringD.body.ring_calls === false && ringD.body.ring_alone === false && recs.records['setting/ring_calls'] === undefined && (await call(D, 'GET', '/api/settings')).body.ring_calls === false
      && (await call(D, 'POST', '/api/settings', { ring_calls: true })).body.ring_calls === true, 'M3 settings: "Ring this device for calls" stays on the standby, never a record; a standby is not alone');
    // The seat's setting comes back to the standby (not the relay).
    SY.merge(recs, [{ k: 'setting/alerts', t: T0() + 1, by: OPA.did, val: { value: 'people' } }, { k: 'setting/relay', t: T0() + 1, by: OPA.did, val: { value: 'elsewhere.example.org' } }, { k: 'setting/market', t: T0() + 2, by: OPA.did, val: { value: false } }], { now: T0() + 2 });
    for (const part of SY.forward(recs, [recs.records['setting/alerts'], recs.records['setting/relay'], recs.records['setting/market']]).messages) await seatC.send(DVA.did, SY.forwardFor(recs, part, DVA.did), dev);
    ok(await until(async () => { await call(D, 'GET', '/api/state'); const st = (await call(D, 'GET', '/api/settings')).body; return st.alerts === 'people' && st.market === false; }) && (await call(D, 'GET', '/api/settings')).body.relay !== 'elsewhere.example.org'
      && (await call(D, 'GET', '/api/state')).body.me.market.on === false,
      'M3 settings: the seat\'s alerts and Market switch (off) reach the standby; the relay record leaves its own connection alone');
    // A group chat through the seat: its message mirrored; listed and read here, written on the seat.
    seatC.mirrorItems([{ id: 'f'.repeat(32), dir: 'in', contact: KA.did, group: GID, label: '', iat: T0(), at: T0(), content: 'hello team' }]);
    const gl = async () => (await call(D, 'GET', '/api/groups')).body.groups.find((g) => g.gid === GID);
    ok(await until(async () => { await seatRound(); return (await gl())?.last?.text === 'hello team'; }) && (await gl()).name === 'Team' && (await gl()).standby === true && (await gl()).unread === 1,
      'M3 standby groups: a group message mirrored; the group listed by its record\'s name, unread 1, standby');
    const gh = (await call(D, 'GET', `/api/groups/history?group=${GID}`)).body, gs = await call(D, 'POST', '/api/groups/send', { group: GID, text: 'x' });
    ok(gh.messages.length === 1 && gh.messages[0].text === 'hello team' && gh.messages[0].name === 'Kay' && gh.messages[0].mine === false && (await gl()).unread === 0 && gs.status === 409 && gs.body.error.check === 'standby',
      `M3 standby groups: the chat reads (who, the text; read now); writing is the seat's (409 standby) (${JSON.stringify(gh.messages[0] ?? null).slice(0, 160)})`);
    // The list the seat pushes (M3 boot wiring): checked under the operator's key, kept; then standbyOf makes the app a standby.
    const DV = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'device.mjs')).href), { sign: signW } = await import('sigelo');
    const LAP = agent('lap').did, devs = [{ name: 'laptop', worker: 0, did: LAP, rank: 'full', added: T0(), by: OPA.did }, { name: 'dva', worker: 1, did: DVA.did, rank: 'safe', added: T0(), by: OPA.did }];
    const forged = DV.signList({ operator: OPA.did, seq: 1, iat: T0(), devices: devs, seat: { holder: LAP, epoch: 1, iat: T0() } }, (b) => signW(KA.secret, b));
    await seatC.send(DVA.did, { v: 'sigelo-device/1', typ: 'list', devices: forged }, dev);
    await until(async () => { await seatC.inbox({ wait: 0.3 }); await call(D, 'GET', '/api/state'); return false; }, 1500);
    ok(D.platform.files.read(RT.LIST) === null && RT.standbyOf(D.platform, () => DVA.store) === null, 'M3 lists: one not signed by the operator\'s key is not kept');
    const good = DV.signList({ operator: OPA.did, seq: 1, iat: T0(), devices: devs, seat: { holder: LAP, epoch: 1, iat: T0() } }, (b) => signW(OPA.secret, b));
    await seatC.send(DVA.did, { v: 'sigelo-device/1', typ: 'list', devices: good }, dev);
    ok(await until(async () => { await seatC.inbox({ wait: 0.3 }); await call(D, 'GET', '/api/state'); return D.platform.files.read(RT.LIST) !== null; }) && RT.standbyOf(D.platform, () => DVA.store)?.seat()?.name === 'laptop'
      && RT.standbyOf(D.platform, () => OPA.store) === null && RT.standbyOf(D.platform, () => KA.store) === null,
      'M3 lists: the operator\'s list kept; standbyOf: this identity a live device of it, the seat laptop (boot.mjs starts it as a standby); not for the operator, not for another identity');
    await D.router.stop(); await seatC.stop(); await ka.stop();
  }
  // The phone app as the seat (multi-device, apps/web/seat.mjs): restored from seed, the seat here, two standbys (the app as
  // a standby, apps/contact/standby.mjs) and a contact. At each drain the phone does the seat's duties as `sigelo-agent ui`
  // does them on a computer: the mirror, a standby's send as the operator, records both ways, a ring fanned out (the first
  // answer wins), the sealed copy's switch and Refresh.
  {
    const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), DV = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'device.mjs')).href);
    const RS = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'restore.mjs')).href), VA = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'vault.mjs')).href);
    const CM = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'call.mjs')).href);
    const { mnemonicFromRoot } = await import('sigelo/dist/keys.js'), { attest, sign: signW, did: didOf } = await import('sigelo');
    const T0 = () => Math.floor(Date.now() / 1000), dec = (b) => new TextDecoder().decode(b);
    const S0 = new Uint8Array(32).fill(9); S0[31] = 0x0c;
    const words = mnemonicFromRoot(S0);
    const pp = await W.webPlatform({ name: 'pseat', indexedDB: new FakeIDB(), mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()), env: { relay: HOST } });
    await SD.restoreInto(pp, { words, name: 'phone', relay: HOST, now: T0() });
    const opMe = JSON.parse(dec(await W.loadIdentity(pp))), OPD = didOf(opMe.genesis), opSecret = Uint8Array.from(Buffer.from(opMe.secret, 'hex'));
    const P = { router: makeRouter({ platform: pp, identity: () => opMe, mode: { kind: 'full', standby: false }, seat: SD.seatOf(pp, () => opMe), keeper: SD.keeperOf(pp), options: relayOpts }) };
    await P.router.start();
    const drainP = async () => { await P.router.page.drain(); };
    // Two devices (SAFE, as device scan writes them: the operator's attestation), paired with the phone first.
    const DS = ['ps1', 'ps2'].map((l) => agent(l)), idbs = DS.map(() => new FakeIDB());
    for (const [i, D] of DS.entries()) {
      D.store.attestations = [attest({ secret: opSecret, iss: OPD, sub: D.did, iat: T0() - 60, exp: T0() + 14 * 86400, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: OPD, claims: { relay: HOST } })];
      D.store.issuers = [opMe.genesis];
      const d0 = await webApp(D, idbs[i], D.label);
      await d0.router.start();
      const inv = await call(d0, 'POST', '/api/invite', { name: 'phone' });
      await P.router.carrier.accept(inv.body.short, { wait: 5, name: D.label });
      ok(await until(async () => { await drainP(); await call(d0, 'GET', '/api/state'); return P.router.carrier.contacts().contacts.some((c) => c.did === D.did && c.prekeys); }), `phone seat: ${D.label} pairs with the phone`);
      await d0.router.stop();
    }
    // The signed list names them (device add on a computer, then a take here, gives the same list).
    const l0 = JSON.parse(dec(pp.files.read(RT.LIST))), ent = (D, i) => ({ name: D.label, worker: 5 + i, did: D.did, rank: 'safe', added: T0(), by: OPD });
    pp.files.write(RT.LIST, new TextEncoder().encode(JSON.stringify(DV.signList({ operator: OPD, seq: l0.seq + 1, iat: T0(), devices: [...l0.devices, ...DS.map(ent)], seat: l0.seat }, (b) => signW(opSecret, b)))));
    // A contact of the operator's, a person who may call.
    const KB = agent('kb'), kb = nodeAgent(KB), ivk = await call(P, 'POST', '/api/invite', { name: 'kb' });
    await kb.accept(ivk.body.short, { name: 'opa', wait: 5 });
    ok(await until(async () => { await drainP(); await kb.inbox({ wait: 0.3 }); return P.router.carrier.contacts().contacts.some((c) => c.did === KB.did && c.prekeys); }), 'phone seat: a contact pairs with the phone');
    await call(P, 'POST', '/api/kind', { contact: KB.did, kind: 'person' }); await call(P, 'POST', '/api/calls/allow', { contact: KB.did, on: true });
    await drainP();
    ok(JSON.stringify(P.router.carrier.mirrorTo()) === JSON.stringify(DS.map((D) => D.did).sort()), `phone seat: its round mirrors to the two live paired standbys (${JSON.stringify(P.router.carrier.mirrorTo())})`);
    // The standbys start (the app reading through the phone): their state asked, answered by the phone.
    const SBs = [];
    for (const [i, D] of DS.entries()) { const x = await webApp(D, idbs[i], D.label, null, null, { standby: { operator: () => OPD, seat: () => ({ name: 'phone' }) } }); await x.router.start(); SBs.push(x); }
    const rowOf = async (x, d) => { const st = (await call(x, 'GET', '/api/state')).body; return [...st.groups.mine, ...st.groups.contacts].find((c) => c.did === d); };
    ok(await until(async () => { await drainP(); return (await rowOf(SBs[0], KB.did))?.name === 'kb' && (await rowOf(SBs[1], KB.did))?.name === 'kb'; }),
      'phone seat: both standbys list the contact (the phone answered their state-ask with its records)');
    // An incoming message: mirrored to both, in the inbox lock (carrier.mjs), sent at the next round.
    await kb.send('opa', 'hello phone seat');
    const msgsOf = async (x, d = KB.did) => (await call(x, 'GET', `/api/messages?contact=${encodeURIComponent(d)}`)).body.messages;
    ok(await until(async () => { await drainP(); return (await msgsOf(SBs[0])).some((m) => m.text === 'hello phone seat') && (await msgsOf(SBs[1])).some((m) => m.text === 'hello phone seat'); }),
      'phone seat: an incoming message is mirrored to both standbys');
    // A standby's send goes out as the operator; its status comes back; the seat's chat shows it once.
    const s2 = await call(SBs[1], 'POST', '/api/send', { to: KB.did, text: 'reply from standby two' });
    const kbGot = [];
    ok(s2.body.status === 'waiting' && await until(async () => { await drainP(); kbGot.push(...(await kb.inbox({ wait: 0.3 })).messages); return kbGot.some((m) => m.content === 'reply from standby two' && m.from === OPD); }),
      'phone seat: a standby\'s send goes out as the operator; the contact gets it from the operator');
    ok(await until(async () => { await drainP(); const o = (await msgsOf(SBs[1])).filter((m) => m.dir === 'out'); return o.length === 1 && o[0].status === 'sent'; })
      && (await msgsOf(P)).filter((m) => m.dir === 'out' && m.text === 'reply from standby two').length === 1,
      'phone seat: the standby\'s message marked sent; the seat\'s chat shows it once');
    // Records the other way: a rename on standby one reaches the phone.
    await call(SBs[0], 'POST', '/api/rename', { contact: KB.did, name: 'Kaybee' });
    ok(await until(async () => { await drainP(); return P.router.carrier.contacts().contacts.find((c) => c.did === KB.did)?.name === 'Kaybee'; }), 'phone seat: a rename on a standby is written back at the phone');
    // A ring fans out to both standbys whose page is live; the first answer wins, the other ends elsewhere.
    for (const x of SBs) await call(x, 'GET', '/api/calls?rtc=1');
    ok(await until(async () => { await drainP(); return DS.every((D) => P.router.page.line.pages.has(D.did)); }), 'phone seat: both standby pages said they are live (call {page})');
    const FP = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(':');
    const SDP = `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=fingerprint:sha-256 ${FP}\r\na=rtpmap:111 opus/48000/2\r\n`;
    const cid = CM.newCallId(), callSend = { label: nodeLib.CALL_LABEL, internal: nodeLib.CALL_SEND };
    await kb.send(OPD, CM.padded({ typ: 'ring', id: cid, attempt: 1, sdp: SDP, exp: T0() + 60, text: CM.OLD_TEXT }), callSend);
    const viewOf = async (x) => (await call(x, 'GET', '/api/calls?rtc=1')).body.call;
    ok(await until(async () => { await drainP(); return (await viewOf(SBs[0]))?.state === 'incoming' && (await viewOf(SBs[1]))?.state === 'incoming'; }), 'phone seat: a contact\'s ring rings on both standbys');
    const acc = await call(SBs[0], 'POST', '/api/calls/accept', { id: cid, sdp: SDP });
    const kbCalls = [];
    ok(acc.status === 200 && await until(async () => { await drainP(); await kb.inbox({ wait: 0.3 }); kbCalls.push(...kb.takeCalls()); return kbCalls.some((m) => m.from === OPD && m.content?.typ === 'answer' && m.content.id === cid); }),
      `phone seat: standby one answers first: its answer reaches the caller under the operator (${acc.status})`);
    ok(await until(async () => { await drainP(); return (await msgsOf(SBs[1])).some((m) => m.text === 'Answered on another device'); }), 'phone seat: standby two stops ringing: "Answered on another device"');
    await kb.send(OPD, { typ: 'end', id: cid, reason: 'hangup' }, callSend);
    await until(async () => { await drainP(); return (await viewOf(SBs[0]))?.state !== 'connecting'; }, 3000);
    // The sealed copy from the phone: off by default, its switch here; Pro only (free: greyed, on refused); on writes it
    // now; Refresh writes the next.
    const vg = (await call(P, 'GET', '/api/devices/vault')).body;
    ok(vg.here === true && vg.on === false && vg.seq === null && vg.pro === false && vg.needs === 'Needs a Pro licence on the relay',
      `phone seat: the sealed copy's switch is the seat's (here, off by default); free tier: it needs Pro (${JSON.stringify(vg)})`);
    const vfree = await call(P, 'POST', '/api/devices/vault', { on: true });
    ok(vfree.status === 409 && vfree.body.error?.check === 'vault_pro' && (await call(P, 'GET', '/api/devices/vault')).body.on === false, `phone seat, free tier: on → 409 vault_pro, still off (${JSON.stringify(vfree.body)})`);
    // A licence for the operator (as the vendor issues one), and its next login is told Pro.
    const lic = { attestation: attest({ secret: VENDOR.secret, iss: VENDOR.did, sub: OPD, iat: T0() - 60, exp: T0() + 365 * 86400, ctx: 'sigelo-relay', admission: 'payment',
      claims: { tier: 'pro', storage_mb: 1024, msgs_day: 50000, retention_days: 90, groups: 3 } }), issuer: VENDOR.genesis, rotations: [] };
    const upl = await (await fetch(`${endpoints[HOST].http}/licence`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lic) })).json();
    for (const c of Object.values(relay.broker.clients)) if (relay.auth.sessionOf(c)?.account === accountOf(OPD)) c.close();
    // Pro is told at the login, before the page has taken the carrier's 'connected' (on writes only online): wait for both.
    ok(upl.ok === true && await until(async () => { await drainP(); return P.router.page.carrier.groupTier?.tier === 'pro' && P.router.page.live.online.has(P.router.page.carrier.relay); }) && (await call(P, 'GET', '/api/devices/vault')).body.pro === true,
      `phone seat: a Pro licence for its operator, told at the next login (${JSON.stringify(upl)})`);
    const von = await call(P, 'POST', '/api/devices/vault', { on: true });
    ok(von.status === 200 && von.body.on === true && von.body.seq === 1 && von.body.parts >= 1 && von.body.error === null, `phone seat: on → the copy written at once (copy 1) (${JSON.stringify(von.body)})`);
    const vr = await call(P, 'POST', '/api/devices/vault', { refresh: true });
    ok(vr.status === 200 && vr.body.seq === 2 && vr.body.dropped >= 1, `phone seat: Refresh → copy 2, the older one taken off the relay (${JSON.stringify(vr.body)})`);
    const acc2 = RS.vaultAccess(words), rd = new nodeLib.Carrier({ identity: () => ({ secret: Uint8Array.from(Buffer.from(acc2.reader.secret, 'hex')), bundle: { v: 'sigelo/0', typ: 'bundle', genesis: acc2.reader.genesis, rotations: acc2.reader.rotations, bindings: [], attestations: [], issuers: [] } }),
      ...nodeLib.pathsFor(join(dir, 'vreader.local.json')), ...relayOpts, keep: true });
    let got = null;
    try { got = acc2.open(await VA.readVault(rd, { relay: HOST, topic: acc2.topic, quietMs: 800, waitMs: 5000 }), T0()); } finally { await rd.stop(); acc2.drop(); }
    ok(got?.body.seq === 2 && got.list.devices.length === 3 && got.body.records.some((r) => r.k === `contact/${KB.did}` && r.val?.name === 'Kaybee') && typeof got.body.snapshot === 'string',
      `phone seat: the copy at the relay opens with the words: the list with both standbys, the contact's record, the snapshot (${JSON.stringify(got && { seq: got.body.seq, n: got.list.devices.length })})`);
    // A backup-only device (role keep, design §5) at the phone seat: paired, in the list, but no standby: no mirror, no
    // records; its send answered refused and its page beacon refused (device_backup_only); never rung.
    const PK = agent('pk');
    PK.store.attestations = [attest({ secret: opSecret, iss: OPD, sub: PK.did, iat: T0() - 60, exp: T0() + 14 * 86400, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: OPD, claims: { relay: HOST } })];
    const pk = nodeAgent(PK), ivpk = await P.router.carrier.invite({ name: 'drawer', short: false });
    await pk.accept(ivpk.code, { name: 'opa', wait: 5 });
    ok(await until(async () => { await drainP(); await pk.inbox({ wait: 0.3 }); return P.router.carrier.contacts().contacts.some((c) => c.did === PK.did && c.prekeys); }), 'phone seat: a keep device pairs with the phone');
    const lk = JSON.parse(dec(pp.files.read(RT.LIST)));
    pp.files.write(RT.LIST, new TextEncoder().encode(JSON.stringify(DV.signList({ operator: OPD, seq: lk.seq + 1, iat: T0(), devices: [...lk.devices, { name: 'drawer', worker: 9, did: PK.did, rank: 'safe', added: T0(), by: OPD, role: 'keep', mirror: false }], seat: lk.seat }, (b) => signW(opSecret, b)))));
    await drainP();
    ok(JSON.stringify(P.router.carrier.mirrorTo()) === JSON.stringify(DS.map((D) => D.did).sort()), `phone seat: the keep device is never mirrored to (${JSON.stringify(P.router.carrier.mirrorTo())})`);
    const pkGot = [];
    await kb.send('opa', 'not for the drawer');
    ok(await until(async () => { await drainP(); return (await msgsOf(SBs[0])).some((m) => m.text === 'not for the drawer'); }), 'phone seat: the standbys still get the mirror');
    await pk.inbox({ wait: 1 }); pkGot.push(...pk.takeDevices());
    ok(!pkGot.some((m) => ['mirror', 'sync', 'state'].includes(m.content?.typ)), `phone seat: the keep device gets no mirror and no records (${pkGot.map((m) => m.content?.typ).join()})`);
    const pdev = { label: nodeLib.DEVICE_LABEL, internal: nodeLib.DEVICE_SEND }, prid = 'keeprid0001';
    await pk.send(OPD, { v: 'sigelo-device/1', typ: 'send', rid: prid, to: KB.did, content: 'from the drawer' }, pdev);
    await pk.send(OPD, { v: 'sigelo-device/1', typ: 'state-ask', since: 0 }, pdev);
    await pk.send(OPD, CM.pageBeacon(true), pdev);
    const kbNot = [];
    ok(await until(async () => { await drainP(); await pk.inbox({ wait: 0.3 }); pkGot.push(...pk.takeDevices()); return pkGot.some((m) => m.content?.typ === 'sent' && m.content.rid === prid); })
      && pkGot.find((m) => m.content?.typ === 'sent').content.status === 'refused' && pkGot.find((m) => m.content?.typ === 'sent').content.check === 'device_backup_only' && !pkGot.some((m) => m.content?.typ === 'state'),
      `phone seat: a keep device's send answered refused (device_backup_only); its state-ask unanswered (${JSON.stringify(pkGot.map((m) => m.content?.typ))})`);
    kbNot.push(...(await kb.inbox({ wait: 0.5 })).messages);
    ok(!kbNot.some((m) => m.content === 'from the drawer') && !P.router.page.line.pages.has(PK.did) && P.router.seat.notes.some((n) => n.includes('device_backup_only') || n.includes('a backup-only device')),
      `phone seat: nothing goes out for it; its page beacon refused, so it is never rung (${P.router.seat.notes.slice(-3).join(' | ')})`);
    await pk.stop();
    for (const x of SBs) await x.router.stop();
    await P.router.stop(); await kb.stop();
  }
  // The phone seat moving away (design §1, as the computer's): a FULL standby (lap, a node carrier of worker 7) asks: the
  // phone gives it (the snapshot, the list at epoch + 1) and stops logging in as you; it takes the seat back (every session
  // afresh); lap takes it by force: its own device identity (paired with you after prime) reads the newer list in
  // the carrier round, sends handover with its sessions to the new seat and becomes a standby.
  {
    const SD = await import(pathToFileURL(join(HERE, 'seed.mjs')).href), DV = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'device.mjs')).href);
    const EN = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'enrol.mjs')).href), MI = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'mirror.mjs')).href);
    const { mnemonicFromRoot } = await import('sigelo/dist/keys.js'), { sign: signW, did: didOf } = await import('sigelo');
    const T0 = () => Math.floor(Date.now() / 1000), dec = (b) => new TextDecoder().decode(b), enc = (o) => new TextEncoder().encode(JSON.stringify(o));
    const S1 = new Uint8Array(32).fill(5); S1[31] = 0x0b;
    const words = mnemonicFromRoot(S1);
    const pp = await W.webPlatform({ name: 'pgive', indexedDB: new FakeIDB(), mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()), env: { relay: HOST, seatCheckS: 0 } });
    await SD.restoreInto(pp, { words, name: 'phone', relay: HOST, now: T0() });
    const opMe = JSON.parse(dec(await W.loadIdentity(pp))), OPD = didOf(opMe.genesis), opSecret = Uint8Array.from(Buffer.from(opMe.secret, 'hex'));
    const kj = JSON.parse(dec(await SD.keeperOf(pp).load())), K = Uint8Array.from(Buffer.from(kj.root_hex, 'hex'));
    const P = { router: makeRouter({ platform: pp, identity: () => opMe, mode: { kind: 'full', standby: false }, seat: SD.seatOf(pp, () => opMe), keeper: SD.keeperOf(pp), options: relayOpts }) };
    await P.router.start();
    const drainP = async () => { if (P.router.page.live.seatGone === null) await P.router.page.drain(); };
    const here = JSON.parse(dec(pp.files.read('app/me.local.seat.json'))).here;
    // lap: worker 7 of K, FULL, attested by you; paired with the phone (as device add does).
    const lapId = EN.workerIdentity({ K, i: 7, n: 0, recovery: kj.recovery }), LAP = didOf(lapId.genesis);
    const lapAtt = EN.operatorAttestation({ secret: opSecret, iss: OPD, sub: LAP, relay: HOST, now: T0(), days: 14 });
    const lap = new nodeLib.Carrier({ identity: () => ({ secret: Uint8Array.from(Buffer.from(lapId.secret, 'hex')), bundle: { v: 'sigelo/0', typ: 'bundle', genesis: lapId.genesis, rotations: [], bindings: [], attestations: [lapAtt], issuers: [opMe.genesis] } }),
      ...nodeLib.pathsFor(join(dir, 'lap.local.json')), ...relayOpts, keep: true });
    const ivl = await P.router.carrier.invite({ name: 'lap', short: false });
    await lap.accept(ivl.code, { name: 'opa', wait: 5 });
    ok(await until(async () => { await drainP(); await lap.inbox({ wait: 0.3 }); return P.router.carrier.contacts().contacts.some((c) => c.did === LAP && c.prekeys); }), 'phone seat moves: lap (FULL) pairs with the phone');
    const l0 = JSON.parse(dec(pp.files.read(RT.LIST)));
    pp.files.write(RT.LIST, enc(DV.signList({ operator: OPD, seq: l0.seq + 1, iat: T0(), devices: [...l0.devices, { name: 'lap', worker: 7, did: LAP, rank: 'full', added: T0(), by: OPD }], seat: l0.seat }, (b) => signW(opSecret, b))));
    // The keys while the keeper is open (the router's start or take does this); then this device's own identity pairs with you.
    await P.router.seat.primeNow();
    let paired = null;
    const pr = P.router.seat.pairDevice().then((x) => { paired = x; }, (e) => { paired = e; });
    ok(await until(async () => { await drainP(); return paired !== null; }, 40000) && paired === true && P.router.carrier.contacts().contacts.some((c) => c.did === here.did),
      `phone seat moves: its own device identity (${here.name}, worker ${here.worker}) pairs with you (${paired})`);
    await pr;
    const st0 = (await call(P, 'GET', '/api/state')).body;
    ok(![...st0.groups.mine, ...st0.groups.contacts].some((c) => c.did === here.did), 'phone seat moves: its own device identity is no contact on the page');
    // 1. lap asks (seat-ask): the phone gives the seat as `device seat give` does.
    const dev = { label: nodeLib.DEVICE_LABEL, internal: nodeLib.DEVICE_SEND }, lapGot = [], lapFiles = [];
    await lap.send(OPD, { v: 'sigelo-device/1', typ: 'seat-ask', epoch_seen: 1 }, dev);
    ok(await until(async () => { await drainP(); lapFiles.push(...(await lap.inbox({ wait: 0.3 })).messages); lapGot.push(...lap.takeDevices()); return P.router.page.live.seatGone !== null && lapGot.some((m) => m.content?.typ === 'seat'); }),
      `phone seat moves: lap's seat-ask is answered: the phone stops logging in as you (${P.router.page.live.seatGone})`);
    const given = lapGot.find((m) => m.content?.typ === 'seat')?.content.devices, snap = lapGot.findLast((m) => m.content?.typ === 'snapshot')?.content;
    const snapBytes = typeof snap?.data === 'string' ? Buffer.from(snap.data, 'base64') : ((f) => (f ? readFileSync(f.path) : Buffer.alloc(0)))(lapFiles.find((m) => m.type === 'file' && m.sha256 === snap?.sha256));
    ok(given?.seat?.holder === LAP && given.seat.epoch === 2 && DV.checkList(given, { keys: [opMe.genesis.key], operator: OPD }) === given && snap?.epoch === 2
      && DV.openSnapshot(new Uint8Array(snapBytes), K).files.contacts.includes(LAP),
      'phone seat moves: lap got the snapshot of epoch 2 (sealed under K: your contacts) and the list naming it, signed by you');
    const sv1 = (await call(P, 'GET', '/api/seat')).body;
    ok(sv1.state === 'standby' && sv1.holder === 'lap' && (await call(P, 'POST', '/api/send', { to: LAP, text: 'x' })).status === 409, `phone seat moves: the phone is a standby now, reading through lap; it sends nothing as you (${JSON.stringify(sv1)})`);
    // 2. Taken back on the phone (lap stopped or lost): the list kept, the seat at epoch 3 here, every session afresh.
    const tb = await call(P, 'POST', '/api/seat/take', { confirm: true });
    const l3 = JSON.parse(dec(pp.files.read(RT.LIST)));
    ok(tb.status === 200 && tb.body.epoch === 3 && l3.seat.holder === here.did && l3.devices.some((d) => d.did === LAP) && pp.files.read('app/backup-restored.json') === null && P.router.page.live.seatGone === null,
      `phone seat moves: Take the seat on the phone takes it back (epoch 3), lap still listed, the sessions afresh (${tb.status} ${JSON.stringify(tb.body)})`);
    // 3. lap takes it by force: the list at epoch 4 naming lap reaches its own device identity, from you (here sent
    // by that carrier: the same sessions a new seat imports with the snapshot). A phone's round reads it.
    await lap.inbox({ wait: 0.5 }); lap.takeDevices();
    const l4 = DV.signList({ operator: OPD, seq: l3.seq + 1, iat: T0(), devices: l3.devices, seat: DV.nextSeat(l3.seat, LAP, T0()) }, (b) => signW(opSecret, b));
    await drainP();
    const VC = await import(pathToFileURL(join(HERE, 'vendor', 'contact', 'carrier.mjs')).href);
    await P.router.carrier.send(here.did, { v: 'sigelo-device/1', typ: 'seat', devices: l4 }, { label: VC.DEVICE_LABEL, internal: VC.DEVICE_SEND });
    ok(await until(async () => { await drainP(); return P.router.page.live.seatGone !== null; }, 30000) && P.router.page.live.seatGone === 'lap' && JSON.parse(dec(pp.files.read(RT.LIST))).seat.epoch === 4,
      `phone seat moves: taken by force elsewhere, the phone reads the newer list in its round and stops logging in as you (${P.router.seat.notes.slice(-3).join(' | ')})`);
    ok(P.router.seat.notes.some((n) => /handed over to the new seat, with its sessions/.test(n)), 'phone seat moves: the phone sent handover with its sessions');
    // The new seat (here: your files as the phone left them, as an imported snapshot holds them) reads the handover.
    const nsp = nodeLib.pathsFor(join(dir, 'newseat.local.json')), pph = nodeLib.pathsFor(IDENTITY);
    for (const k of ['state', 'store']) { const b = pp.files.read(pph[k]); if (b !== null) writeFileSync(nsp[k], b); }
    const ns = new nodeLib.Carrier({ identity: () => ({ secret: opSecret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: opMe.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }), ...nsp, ...relayOpts, keep: true });
    const nsGot = [];
    ok(await until(async () => { await ns.inbox({ wait: 0.5 }); nsGot.push(...ns.takeDevices()); return nsGot.some((m) => m.content?.typ === 'handover'); }, 20000), `phone seat moves: the new seat gets the handover from its device (${nsGot.map((m) => m.content?.typ).join()})`);
    const ho = MI.readHandover(nsGot.find((m) => m.content?.typ === 'handover').content), sess = DV.openSnapshot(Uint8Array.from(Buffer.from(ho.snapshot ?? '', 'base64')), K);
    ok(nsGot.find((m) => m.content?.typ === 'handover').from === here.did && Array.isArray(ho.items) && Object.keys(JSON.parse(sess.files.carrier).peers).includes(LAP),
      'phone seat moves: the handover comes from its own device, its sessions sealed under K (lap\'s among them)');
    await ns.stop(); await lap.stop(); await P.router.stop(); K.fill(0); opSecret.fill(0);
  }
  ok(!existsSync(join(dir, 'app')) && !existsSync(join(process.cwd(), 'app')), 'nothing of the app reached the disk');
  await moved.router.stop(); A = null;
  await node.stop?.();
} finally {
  try { await A?.router.stop(); } catch {}
  try { await B?.router.stop(); } catch {}
  await relay.close?.();
  rmSync(dir, { recursive: true, force: true });
}
report();
