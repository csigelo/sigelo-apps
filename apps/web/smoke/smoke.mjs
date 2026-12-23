// SPDX-License-Identifier: AGPL-3.0-only
// The start of the BUILT page in a real browser engine: what test-web.mjs (a fake DOM, fake module loading) cannot
// see, such as a script order that leaves ui.js without globalThis.sigeloLocal (0.1.25: "Can't open this page").
// The files are the APK's (apps/android/assets.mjs files(): index.html and its import graph, as copy.mjs vendored
// them), served as MainActivity serves them: the same paths from the origin's root, the same types, the same
// headers, nothing else reachable. Chromium headless is driven over the DevTools protocol on a pipe (no package,
// no port). The page says how its start went (app.mjs, ui.js): <html data-sigelo-ready="<version>"> and the console
// line "sigelo: ready <version>" once the first screen is drawn, data-sigelo-fatal="<reason>" at "Can't open this page".
//
//   1 fresh start: ready within 30 s at apps/agent/package.json's version, no fatal, no uncaught error or unhandled
//     rejection, the first run's welcome shown with its main button (Create my identity)
//   2 a restored identity: one made through the first run's own screens (Create, a password), the page reloads, and
//     the chat list is drawn with the state (ready again, no fatal, no uncaught error)
//   3 the receiver's page (index.html?receiver=1, receiver.mjs) with a stub shell (SigeloShell and its port, as
//     Receiver.java's bridge answers): its module graph loads under the CSP, never ui.js; it says hello, and with no
//     profile named answers {up: false, why: "profile"}; no uncaught error
// In each: no Content Security Policy violation (the page is built to have none; connect-src is left out above).
//
//   node apps/web/copy.mjs && node apps/web/smoke/smoke.mjs [--chrome <path>] [--no-sandbox] [--allow-skip]
//
// The browser: --chrome, else $CHROME_PATH, $CHROME_BIN, else google-chrome, chromium or chromium-browser on the PATH.
// None found: exit 1, unless --allow-skip (a machine with no Chromium: "SKIP no chromium", exit 0; CI never passes it).
// → "ALL PASS smoke (n)" or FAIL lines, exit 1.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..', '..');
const args = process.argv.slice(2), flag = (f) => args.includes(f), opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const VERSION = JSON.parse(readFileSync(join(REPO, 'apps', 'agent', 'package.json'), 'utf8')).version;
const READY_MS = 30_000, CREATE_MS = 180_000;

// ---- the browser
function findChrome() {
  for (const c of [opt('--chrome'), process.env.CHROME_PATH, process.env.CHROME_BIN]) if (c) return existsSync(c) ? c : null;
  for (const n of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try { const p = execFileSync('sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).trim(); if (p) return p; } catch {}
  }
  return null;
}
const chrome = findChrome();
if (!chrome) {
  if (flag('--allow-skip')) { console.log('SKIP no chromium (--chrome <path>, $CHROME_PATH)'); process.exit(0); }
  console.log('FAIL no chromium: --chrome <path> or $CHROME_PATH (--allow-skip only where there is none)'); process.exit(1);
}

// ---- the files, served as MainActivity serves them (serve(): SAFE_PATH, TYPES, HEADERS)
const AS = await import(pathToFileURL(join(REPO, 'apps', 'android', 'assets.mjs')).href);
const FILES = new Map((await AS.files()).map(([p, src]) => [`/${p}`, src]));
const missing = [...FILES].filter(([, src]) => !existsSync(src)).map(([p]) => p);
if (missing.length) { console.log(`FAIL the built page is incomplete (node apps/web/copy.mjs first): ${missing.slice(0, 5).join(', ')}`); process.exit(1); }
const java = readFileSync(join(REPO, 'apps', 'android', 'app', 'src', 'main', 'java', 'io', 'sigelo', 'app', 'MainActivity.java'), 'utf8');
const TYPES = Object.fromEntries([...java.matchAll(/TYPES\.put\("(\w+)", "([^"]+)"\)/g)].map((m) => [m[1], m[2]]));
const HEADERS = Object.fromEntries([...java.matchAll(/h\.put\("([\w-]+)", "([^"]+)"\)/g)].map((m) => [m[1], m[2]]));
// But connect-src 'self': the app's network goes through its bridge there, a tab's (platform-web.mjs) is WebSocket under
// index.html's own CSP. The browser reaches no host but this one (--host-resolver-rules): a relay is offline, as on a train.
const CSP = HEADERS['Content-Security-Policy'];
if (CSP) HEADERS['Content-Security-Policy'] = CSP.split(';').map((d) => d.trim()).filter((d) => d && !d.startsWith('connect-src')).join('; ');
const SAFE = /^\/[A-Za-z0-9._@/-]{1,200}$/;
const server = createServer((req, res) => {
  let path = new URL(req.url, 'http://x').pathname;
  if (path === '/') path = '/index.html';
  const type = TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
  const src = SAFE.test(path) && !path.includes('..') && !path.includes('//') && type ? FILES.get(path) : undefined;
  if (req.method !== 'GET' || !src) { res.writeHead(req.method !== 'GET' ? 405 : 404, { ...HEADERS, 'Content-Type': 'text/plain' }); res.end(); return; }
  res.writeHead(200, { ...HEADERS, 'Content-Type': type.startsWith('text/') || type.endsWith('json') ? `${type}; charset=utf-8` : type });
  res.end(readFileSync(src));
});
await new Promise((y) => server.listen(0, '127.0.0.1', y));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
if (!(Object.keys(TYPES).length >= 6 && /frame-ancestors 'none'/.test(HEADERS['Content-Security-Policy'] ?? '') && HEADERS['X-Content-Type-Options'] === 'nosniff')) { console.log('FAIL MainActivity.java: its TYPES and HEADERS not found'); process.exit(1); }

// ---- the DevTools protocol over --remote-debugging-pipe (fd 3 in, fd 4 out; NUL-terminated JSON)
const profileDir = mkdtempSync(join(tmpdir(), 'sigelo-smoke-'));
const proc = spawn(chrome, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-component-update', '--lang=en-US',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ...(flag('--no-sandbox') ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let stderr = '';
proc.stderr.on('data', (b) => { stderr = (stderr + b).slice(-4000); });
const toChrome = proc.stdio[3], fromChrome = proc.stdio[4];
let nextId = 0, buf = Buffer.alloc(0);
const pending = new Map(), listeners = new Set();
fromChrome.on('data', (b) => {
  buf = Buffer.concat([buf, b]);
  for (let i; (i = buf.indexOf(0)) >= 0;) {
    const m = JSON.parse(buf.subarray(0, i).toString('utf8'));
    buf = buf.subarray(i + 1);
    if (m.id !== undefined && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.n(new Error(`${p.method}: ${m.error.message}`)); else p.y(m.result); }
    else for (const l of listeners) l(m);
  }
});
const exited = new Promise((y) => proc.on('exit', (code) => y(code)));
const send = (method, params = {}, sessionId) => new Promise((y, n) => {
  const id = ++nextId;
  pending.set(id, { y, n, method });
  toChrome.write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + '\0');
});
const timeout = (p, ms, what) => Promise.race([p, new Promise((_, n) => setTimeout(() => n(new Error(`timed out: ${what}`)), ms))]);

let count = 0;
const fails = [];
const ok = (c, m) => { count++; if (!c) fails.push(m); };
const sleep = (ms) => new Promise((y) => setTimeout(y, ms));

/** A tab on the page: its console lines and uncaught errors kept; ev(expr) evaluates in it (awaited, by value). */
async function open() {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const tab = { sessionId, console: [], errors: [], csp: [] };
  listeners.add((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.consoleAPICalled') tab.console.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    if (m.method === 'Runtime.exceptionThrown') { const d = m.params.exceptionDetails; tab.errors.push(`${d.text} ${d.exception?.description ?? ''}`.trim().slice(0, 500)); }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/Content Security Policy|ERR_|net::/.test(m.params.entry.text)) tab.console.push(`log: ${m.params.entry.text}`);
    if (m.method === 'Log.entryAdded' && /Content Security Policy/.test(m.params.entry.text)) tab.csp.push(m.params.entry.text.slice(0, 300));
  });
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  tab.ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  tab.go = (url) => send('Page.navigate', { url }, sessionId);
  tab.reload = () => send('Page.reload', { ignoreCache: true }, sessionId);
  return tab;
}
/** The start's signal: { ready, fatal } once either is set, or after ms. */
async function signal(tab, ms) {
  const end = Date.now() + ms;
  for (;;) {
    let s = null;
    try { s = await tab.ev('({ ready: document.documentElement.dataset.sigeloReady ?? null, fatal: document.documentElement.dataset.sigeloFatal ?? null })'); } catch {}
    if (s && (s.ready || s.fatal)) return s;
    if (Date.now() > end) return s ?? { ready: null, fatal: null };
    await sleep(250);
  }
}
const said = (tab) => `console: ${tab.console.slice(-8).join(' | ').slice(0, 900) || 'nothing'}; errors: ${tab.errors.join(' | ').slice(0, 900) || 'none'}`;
/** Click the button whose text is `label` (in the first run's box), waiting for it up to ms. */
const click = (tab, label, ms = 30_000) => tab.ev(`(async () => { const end = Date.now() + ${ms};
  for (;;) { const b = [...document.querySelectorAll('#setup button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled);
    if (b) { b.click(); return true; } if (Date.now() > end) throw new Error('no button ' + ${JSON.stringify(label)} + ' on: ' + (document.querySelector('#setup h1')?.textContent ?? '?'));
    await new Promise((y) => setTimeout(y, 200)); } })()`);

try {
  await timeout(send('Browser.getVersion'), 30_000, 'the browser to start').then((v) => console.log(`browser: ${v.product}; page: ${ORIGIN}/index.html (${FILES.size} files)`));
  const tab = await open();

  // ---- 1 fresh start: the welcome
  await tab.go(`${ORIGIN}/index.html`);
  const s1 = await signal(tab, READY_MS);
  ok(!s1.fatal, `fresh start: no fatal (data-sigelo-fatal=${s1.fatal}; ${said(tab)})`);
  ok(s1.ready === VERSION, `fresh start: ready within ${READY_MS / 1000} s at ${VERSION} (data-sigelo-ready=${s1.ready}; ${said(tab)})`);
  ok(tab.console.some((l) => l === `log: sigelo: ready ${VERSION}`), `fresh start: the console line "sigelo: ready ${VERSION}" (${said(tab)})`);
  const w = await tab.ev(`({ setup: document.getElementById('setup')?.hidden === false, main: document.getElementById('app')?.hidden === true,
    button: [...document.querySelectorAll('#setup button.primary')].map((b) => b.textContent.trim()) })`);
  ok(w.setup && w.main && w.button.includes('Create my identity'), `fresh start: the welcome shown, its main button Create my identity (${JSON.stringify(w)})`);
  await sleep(1000);
  ok(tab.errors.length === 0, `fresh start: no uncaught error or unhandled rejection (${tab.errors.join(' | ').slice(0, 900)})`);
  ok(tab.csp.length === 0, `fresh start: no Content Security Policy violation (${tab.csp.join(' | ').slice(0, 900)})`);

  // ---- 2 a restored identity: made through the first run (Create, Next, Set a password), then the reload
  if (!fails.length) {
    await click(tab, 'Create my identity');
    await click(tab, 'Next');
    await tab.ev(`(async () => { const end = Date.now() + 30000; for (;;) { const c = [...document.querySelectorAll('#setup button')].find((b) => b.querySelector('b')?.textContent === 'Set a password'); if (c) { c.click(); return; } if (Date.now() > end) throw new Error('no Set a password'); await new Promise((y) => setTimeout(y, 200)); } })()`);
    await tab.ev(`(async () => { const end = Date.now() + 30000; for (;;) { const hide = [...document.querySelectorAll('#setup button')].find((b) => b.textContent === 'Hide password'); if (hide) hide.click(); const p = [...document.querySelectorAll('#setup input[type=password]')]; if (p.length === 2) { for (const i of p) { i.value = 'smoke-test-password'; i.dispatchEvent(new Event('input', { bubbles: true })); } return; } if (Date.now() > end) throw new Error('no password fields'); await new Promise((y) => setTimeout(y, 200)); } })()`);
    await click(tab, 'Set password');
    // Making the identity (key generation, the seal): then You're set, its Open Sigelo reloads the page.
    const loaded = new Promise((y) => { const f = (m) => { if (m.sessionId === tab.sessionId && m.method === 'Page.loadEventFired') { listeners.delete(f); y(); } }; listeners.add(f); });
    await timeout(click(tab, 'Open Sigelo', CREATE_MS), CREATE_MS + 5000, 'the identity to be made');
    ok(tab.errors.length === 0, `first run: no uncaught error or unhandled rejection while the identity was made (${tab.errors.join(' | ').slice(0, 900)})`);
    tab.console.length = 0; tab.errors.length = 0;   // from here: the reload's
    await timeout(loaded, 30_000, 'the reload after Open Sigelo');
    const s2 = await signal(tab, READY_MS);
    ok(!s2.fatal, `restored identity: no fatal (data-sigelo-fatal=${s2.fatal}; ${said(tab)})`);
    ok(s2.ready === VERSION, `restored identity: ready within ${READY_MS / 1000} s at ${VERSION} (data-sigelo-ready=${s2.ready}; ${said(tab)})`);
    ok(tab.console.some((l) => l === `log: sigelo: ready ${VERSION}`), `restored identity: the console line "sigelo: ready ${VERSION}" (${said(tab)})`);
    const c = await tab.ev(`(async () => ({ chats: !!document.querySelector('#app:not([hidden]) [data-screen="chats"]'), setup: document.getElementById('setup')?.hidden !== false,
      fatal: /Can't open this page/.test(document.getElementById('app')?.textContent ?? ''), me: (await globalThis.sigeloLocal?.call('GET', '/api/me'))?.status ?? null }))()`);
    ok(c.chats && c.setup && !c.fatal && c.me === 200, `restored identity: the chat list shown, the first run gone, GET /api/me 200 (${JSON.stringify(c)})`);
    await sleep(1000);
    ok(tab.errors.length === 0, `restored identity: no uncaught error or unhandled rejection (${tab.errors.join(' | ').slice(0, 900)})`);
    ok(tab.csp.length === 0, `restored identity: no Content Security Policy violation (${tab.csp.join(' | ').slice(0, 900)})`);
  } else console.log('note: scenario 2 (a restored identity) not run: the fresh start failed');

  // ---- 3 the receiver's page over a stub shell: hello, then {up: false, why: "profile"} (no profile named here)
  {
    const rt = await open();
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const log = globalThis.__shellLog = [], ch = new MessageChannel();
      globalThis.SigeloShell = { info: () => JSON.stringify({ v: 'sigelo-shell/0' }), connect: () => {
        ch.port1.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } log.push(m);
          ch.port1.postMessage(JSON.stringify(m.op === 'receiver' && m.hello ? { id: m.id, profile: null, identity: null, since: 0 } : { id: m.id })); };
        globalThis.postMessage('sigelo-bridge/0', '*', [ch.port2]); } };
    })()` }, rt.sessionId);
    await rt.go(`${ORIGIN}/index.html?receiver=1`);
    const end = Date.now() + READY_MS;
    let r = null, evErr = '';
    for (;;) {
      try { r = await rt.ev(`({ log: globalThis.__shellLog ?? [], ui: performance.getEntriesByType('resource').some((e) => e.name.endsWith('/ui.js')) })`); } catch (e) { evErr = e.message; }
      if (r?.log?.some((m) => m.up === false) || Date.now() > end) break;
      await sleep(250);
    }
    const asks = (r?.log ?? []).filter((m) => m.op === 'receiver').map((m) => ({ ...m, id: undefined }));
    ok(asks.some((m) => m.hello === true) && asks.some((m) => m.up === false && m.why === 'profile') && r.ui === false,
      `receiver page: loads under the CSP without ui.js, says hello, then up false (why profile) (${JSON.stringify(asks)}; ${said(rt)}${r === null && evErr ? `; ${evErr}` : ''})`);
    await sleep(500);
    ok(rt.errors.length === 0 && rt.csp.length === 0, `receiver page: no uncaught error, no Content Security Policy violation (${[...rt.errors, ...rt.csp].join(' | ').slice(0, 900)})`);
  }
} catch (e) {
  fails.push(`${e.message} (browser stderr: ${stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 600)})`);
} finally {
  try { await timeout(send('Browser.close'), 5000, 'close'); } catch { proc.kill('SIGKILL'); }
  await Promise.race([exited, sleep(5000)]);
  server.close();
  rmSync(profileDir, { recursive: true, force: true });
}
for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS smoke (${count})`);
process.exit(0);
