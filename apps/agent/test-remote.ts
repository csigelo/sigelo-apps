// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-agent ui --remote (sigelo-agent-remote.ts, remote-client.mjs, UI-API.md "Remote"), --port, --app,
// the installable page.   node test-remote.ts   (the end-to-end part SKIPs without relay/ and its node_modules)
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { newRoot } from 'sigelo/dist/keys.js';
import { CLI, done, hasRelay, NO_RELAY, ok, posixModes, startTestRelay, tmpHome } from './test-helpers.ts';

const ui = await import('./sigelo-agent-ui.ts');
const rm = await import('./sigelo-agent-remote.ts');
const spec = './remote-client.mjs';
const rc = await import(spec) as {
  remoteClient(text: string, o?: object): Promise<{ call(m: string, p: string, b?: unknown): Promise<{ status: number; body: any }>; deps: any; id: Uint8Array; key: Uint8Array; host: string; port: number; ctr: number }>;
  parseControl(t: string): { host: string; port: number; id: Uint8Array; key: Uint8Array };
  base45Decode(s: string): Uint8Array; sealRequest(d: unknown, c: unknown, ctr: number, msg: unknown): string;
};
const H = tmpHome('remote');
const env = { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H };
const fromWords = (file: string) => spawnSync('node', [CLI, 'keeper', '--from-words', '--identity', file], { env, input: newRoot(), encoding: 'utf8' });
const unreachable = { relay: 'relay.test', endpoints: { 'relay.test': { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } } };
type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
const http = (port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<Res> => new Promise((resolve, reject) => {
  const r = request({ host: '127.0.0.1', port, method, path, agent: false, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
  });
  r.on('error', (e) => ((e as { code?: string }).code === 'ECONNRESET' || (e as { code?: string }).code === 'EPIPE' ? resolve({ status: -1, headers: {}, body: '' }) : reject(e)));
  r.end(body);
});
const uiJson2 = (d: string): { controls: Record<string, any> } => JSON.parse(readFileSync(join(d, 'me.local.ui.json'), 'utf8'));
const dir = (n: string): string => { const d = join(H, n); mkdirSync(join(d, 'agents'), { recursive: true, mode: 0o700 }); fromWords(join(d, 'me.local.json')); return d; };

// ── base45 (RFC 9285 §4.2 examples) and the control's text
{
  const enc = (s: string) => rm.base45(Buffer.from(s));
  ok('remote: base45 as RFC 9285 (AB, Hello!!, base-45), and back', enc('AB') === 'BB8' && enc('Hello!!') === '%69 VD92EX0' && enc('base-45') === 'UJCLQE7W581'
    && Buffer.from(rc.base45Decode('%69 VD92EX0')).toString() === 'Hello!!');
  let bad = '';
  try { rc.base45Decode('GGW'); } catch (e) { bad = (e as Error).message; }
  ok('remote: base45 over 65535 refused (GGW)', bad === 'not base45');
}

// ── offline: the LAN listener on 127.0.0.1, no relay reachable
const A = dir('alice'), human = join(A, 'me.local.json');
let page = await ui.startUi({ identity: human, agents: join(A, 'agents'), carrier: unreachable, remote: { listen: '127.0.0.1', name: 'tab', scope: 'read' } });
const line = page.remote?.line ?? '';
ok('remote: SIGELO:UI:<ip>:<port>:<base45 of id ‖ key>, about 90 characters', /^SIGELO:UI:127\.0\.0\.1:\d+:[0-9A-Z $%*+\-./:]{60}$/.test(line) && line.length <= 90 && page.remote?.port !== page.port, line);
const uiJson = (): { controls: Record<string, { id: string; key: string; scope: string; ctr: number; last_used: number | null }>; remote: { port: number } } => JSON.parse(readFileSync(join(A, 'me.local.ui.json'), 'utf8'));
const ctl = rc.parseControl(line);
ok('remote: the control kept in ui.json controls{}: the same id and key, scope read, ctr 0', uiJson().controls['tab']?.key === Buffer.from(ctl.key).toString('hex')
  && uiJson().controls['tab']?.id === Buffer.from(ctl.id).toString('hex') && uiJson().controls['tab']?.scope === 'read' && uiJson().controls['tab']?.ctr === 0);
if (posixModes) ok('remote: ui.json 0600', (statSync(join(A, 'me.local.ui.json')).mode & 0o777) === 0o600);
const T = { 'X-Sigelo-Token': page.token };
const local = async (path: string) => JSON.parse((await http(page.port, 'GET', path, T)).body);
let tab = await rc.remoteClient(line);
const st = await tab.call('GET', '/api/state');
ok('remote: GET /api/state sealed → 200, the same state as the local listener', st.status === 200 && st.body.me.did === (await local('/api/state')).me.did && st.body.me.relay === 'relay.test', JSON.stringify(st).slice(0, 200));
const me = await tab.call('GET', '/api/me');
ok('remote: GET /api/me sealed → the local answer, byte for byte', me.status === 200 && JSON.stringify(me.body) === JSON.stringify(await local('/api/me')));
const msgs = await tab.call('GET', '/api/messages?contact=did:sigelo:zNope');
ok('remote: GET /api/messages sealed, query kept → 404 not_contact, as locally', msgs.status === 404 && msgs.body.error.check === 'not_contact');
const out = await tab.call('POST', '/api/send', { to: 'did:sigelo:zNope', text: 'x' });
ok('remote: scope read: POST /api/send → sealed 403 scope', out.status === 403 && out.body.error.check === 'scope', JSON.stringify(out));
ok('remote: scope read: clear, forget, agents → 403 scope', (await Promise.all([['POST', '/api/history/clear'], ['POST', '/api/forget'], ['GET', '/api/agents']].map(([m, p]) => tab.call(m!, p!)))).every((r) => r.status === 403 && r.body.error.check === 'scope'));
const lks = await tab.call('GET', '/api/links'), lka = await tab.call('POST', '/api/links/answer', { id: 'K7F3Q9ZP', accept: true }), lkl = await tab.call('POST', '/api/link', { a: 'x', b: 'y', purpose: 'p' });
ok('remote: scope read: GET /api/links → the local answer; links/answer and link → 403 scope', lks.status === 200 && JSON.stringify(lks.body) === JSON.stringify(await local('/api/links'))
  && lka.status === 403 && lka.body.error.check === 'scope' && lkl.status === 403 && lkl.body.error.check === 'scope', JSON.stringify([lks, lka, lkl]));
{
  // Agents (the app's main list): the list is read; enrolling, revoking, renaming a worker and the relay Test are all.
  const wk = await tab.call('GET', '/api/agents/workers'), outs = await Promise.all([['POST', '/api/agents/enrol-code', { name: 'vps' }], ['POST', '/api/agents/revoke', { worker: 0 }],
    ['POST', '/api/agents/rename', { worker: 0, name: 'x' }], ['POST', '/api/relays/test', { relay: 'relay.test' }], ['POST', '/api/agents/retire', { worker: 0 }], ['POST', '/api/agents/reuse', { worker: 0 }]].map(([m, p, b]) => tab.call(m as string, p as string, b as object)));
  ok('remote: scope read: GET /api/agents/workers → the local answer; enrol-code, revoke, rename, relays/test, retire, reuse → 403 scope', wk.status === 200 && JSON.stringify(wk.body) === JSON.stringify(await local('/api/agents/workers'))
    && outs.every((r) => r.status === 403 && r.body.error.check === 'scope'), JSON.stringify([wk, outs]));
}
const dev = await tab.call('GET', '/api/devices/list'), dev2 = await tab.call('POST', '/api/../api/devices/add', {});
ok('remote: /api/devices/* → sealed 403 remote, also through ..', dev.status === 403 && dev.body.error.check === 'remote' && dev2.status === 403 && dev2.body.error.check === 'remote', JSON.stringify([dev, dev2]));
const nope = await tab.call('GET', '/api/nothing'), stat = await tab.call('GET', '/ui.js');
ok('remote: an unknown route → sealed 404; a static file is not remote (404)', nope.status === 404 && nope.body.error.check === 'route' && stat.status === 404);
const R = page.remote!.port, post = (b: string | Buffer) => http(R, 'POST', '/r', { 'Content-Type': 'application/json' }, b);
// Wrong key, replay, tampering: a status and no body.
const wrong = { ...ctl, key: new Uint8Array(32).fill(7) };
const w = await post(rc.sealRequest(tab.deps, wrong, Date.now() * 1000 + 5e6, { method: 'GET', path: '/api/state' }));
ok('remote: a wrong key → 403, no body', w.status === 403 && w.body === '', `${w.status} ${w.body}`);
const next = Date.now() * 1000 + 1e7, once = rc.sealRequest(tab.deps, ctl, next, { method: 'GET', path: '/api/me' });
const first = await post(once), again = await post(once);
ok('remote: the same request twice: once 200, then 403 no body (replayed ctr)', first.status === 200 && again.status === 403 && again.body === '');
const older = await post(rc.sealRequest(tab.deps, ctl, next - 1, { method: 'GET', path: '/api/me' }));
ok('remote: a lower ctr (reordered) → 403', older.status === 403 && older.body === '');
const tampered = JSON.parse(rc.sealRequest(tab.deps, ctl, next + 1, { method: 'GET', path: '/api/me' }));
tampered.ctr = next + 2;
ok('remote: ctr changed in transit (it is in the aad) → 403', (await post(JSON.stringify(tampered))).status === 403);
const unknownId = JSON.parse(rc.sealRequest(tab.deps, ctl, next + 3, { method: 'GET', path: '/api/me' }));
unknownId.id = '00'.repeat(8);
ok('remote: an unknown id → 403', (await post(JSON.stringify(unknownId))).status === 403);
ok('remote: ctr kept in ui.json, last_used set', uiJson().controls['tab']!.ctr === next && (uiJson().controls['tab']!.last_used ?? 0) > 0);
// The LAN listener answers nothing but POST /r.
const others = await Promise.all([http(R, 'GET', '/r'), http(R, 'GET', '/'), http(R, 'GET', '/ui.js'), http(R, 'GET', '/api/state', T), http(R, 'POST', '/api/sync', T, '{}'), http(R, 'POST', '/r/', {}, '{}'), http(R, 'OPTIONS', '/r'), http(R, 'POST', '/r?x=1', {}, '{}')]);
ok('remote: the LAN listener: GET /r, /, /ui.js, /api/* with the token, /r/, OPTIONS → 404, no body', others.every((x) => x.status === 404 && x.body === ''), JSON.stringify(others.map((x) => [x.status, x.body])));
ok('remote: not JSON or not a request → 400 / 403, no body', (await post('nope')).status === 400 && (await post('{}')).status === 403 && (await post('[1]')).body === '');
const big = await post(Buffer.alloc(1024 * 1024 + 10, 0x20));
ok('remote: a body over 1 MiB → 413 (or the connection cut), never 200', big.status === 413 || big.status === -1, String(big.status));
{
  // Uploads over the LAN (UI-API.md "Market"): one sealed request ≤ 1 MiB. A 512 KiB gallery picture fits (opened, here
  // refused by the read scope, not by its size); a 1 MiB clip does not (413, no body): clips and digital files go at the computer.
  // ctr: above the requests sent by hand (next … next + 3), below the client made again after the restart (next + 10).
  const up = await rc.remoteClient(line, { ctr: next + 4 });
  const pic = Buffer.alloc(512 * 1024, 9); Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(pic);
  const sealedPic = rc.sealRequest(tab.deps, ctl, next + 9, { method: 'POST', path: '/api/market/assets', body: { type: 'image/jpeg', data: pic.toString('base64') } });
  const p = await up.call('POST', '/api/market/assets', { type: 'image/jpeg', data: pic.toString('base64') });
  let clip = 0;
  try { await up.call('POST', '/api/market/assets', { type: 'video/mp4', data: Buffer.alloc(1024 * 1024, 3).toString('base64') }); } catch (e) { clip = (e as { status?: number }).status ?? -2; }
  ok('remote: a 512 KiB picture sealed is under 1 MiB and reaches the route (403 scope here); a 1 MiB clip sealed → 413, never opened',
    sealedPic.length <= rm.R_BODY_MAX && p.status === 403 && p.body.error.check === 'scope' && (clip === 413 || clip === -1), `${sealedPic.length} ${JSON.stringify(p).slice(0, 200)} ${clip}`);
}
// The local listener's rules, unchanged beside it.
ok('remote: the local listener still checks Host, token and Origin', (await http(page.port, 'GET', '/api/state', { ...T, Host: `127.0.0.1:${R}` })).status === 403
  && (await http(page.port, 'GET', '/api/state', {})).status === 403
  && (await http(page.port, 'POST', '/api/sync', { ...T, 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${R}` }, '{}')).status === 403
  && (await http(page.port, 'POST', '/api/history/clear', { ...T, 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${page.port}` }, '{}')).status === 200);
// The installable page.
const man = await http(page.port, 'GET', '/manifest.webmanifest'), sw = await http(page.port, 'GET', '/sw.js'), icon = await http(page.port, 'GET', '/icon.svg'), mask = await http(page.port, 'GET', '/icon-maskable.svg'), html = await http(page.port, 'GET', '/');
const kept = /KEPT = (\[[^\]]*\])/.exec(sw.body)?.[1] ?? '';
ok('install: manifest (start_url /, an SVG icon and a maskable one, both served), sw.js keeping ui.html, ui.js, ui.css, ui-photo.mjs only, the icon; ui.html links the manifest',
  man.status === 200 && String(man.headers['content-type']).startsWith('application/manifest+json') && JSON.parse(man.body).start_url === '/' && JSON.parse(man.body).icons[0].src === '/icon.svg'
    && JSON.parse(man.body).icons[1]?.src === '/icon-maskable.svg' && JSON.parse(man.body).icons[1]?.purpose === 'maskable' && mask.status === 200 && String(mask.headers['content-type']).startsWith('image/svg+xml')
    && sw.status === 200 && String(sw.headers['content-type']).startsWith('text/javascript') && kept === "['/ui.html', '/ui.js', '/ui.css', '/ui-photo.mjs']" && !/caches?\.[a-z]+\([^)]*api/.test(sw.body)
    && icon.status === 200 && String(icon.headers['content-type']).startsWith('image/svg+xml') && html.body.includes('rel="manifest" href="/manifest.webmanifest"'), kept);
// CLI beside the page: --controls lists, never the key; --revoke-control refused while it runs.
const cli = (...a: string[]) => spawnSync('node', [CLI, 'ui', '--identity', human, ...a], { env, encoding: 'utf8' });
const listed = cli('--controls');
ok('ui --controls: name, scope, created, last used; never the key', listed.status === 0 && JSON.parse(listed.stdout)[0].name === 'tab' && JSON.parse(listed.stdout)[0].scope === 'read'
  && JSON.parse(listed.stdout)[0].last_used > 0 && !listed.stdout.includes(uiJson().controls['tab']!.key) && !listed.stdout.includes('"key"'), listed.stdout + listed.stderr);
const busyRevoke = cli('--revoke-control', 'tab');
ok('ui --revoke-control while the page runs: exit 1, busy, stop it first', busyRevoke.status === 1 && busyRevoke.stderr.includes('stop the page'), busyRevoke.stderr);
const remotePort = page.remote!.port;
await page.close();
// Restarted: the port kept (the control's text stays valid), the ctr kept (no replay across a restart).
page = await ui.startUi({ identity: human, agents: join(A, 'agents'), carrier: unreachable, remote: { listen: '127.0.0.1', name: 'full', scope: 'all' } });
ok('remote: restarted, the LAN port kept; the old request still refused', page.remote?.port === remotePort && (await post(once)).status === 403);
tab = await rc.remoteClient(line, { ctr: next + 10 });
ok('remote: the first control still answers after a restart', (await tab.call('GET', '/api/state')).status === 200);
const full = await rc.remoteClient(page.remote!.line!);
ok('remote: scope all: forget, tier, agents, link, links/allow in scope (404 not_contact / 200), devices still refused', (await full.call('POST', '/api/forget', { contact: 'did:sigelo:zNope' })).body.error.check === 'not_contact'
  && (await full.call('POST', '/api/link', { a: 'did:sigelo:zNope', b: 'did:sigelo:zNope2', purpose: 'p' })).body.error.check === 'not_contact'
  && (await full.call('POST', '/api/links/allow', { contact: 'did:sigelo:zNope', allow: true })).body.error.check === 'not_contact'
  && (await full.call('GET', '/api/agents')).status === 200 && (await full.call('GET', '/api/devices')).body.error.check === 'remote');
ok('remote: transfers: the list and an answer in scope all; sending a file by its path never (403 remote)', (await full.call('GET', '/api/transfers')).status === 200
  && (await full.call('POST', '/api/transfers/accept', { id: 'ab'.repeat(16) })).body.error.check === 'transfer_unknown'
  && (await full.call('POST', '/api/transfers/send', { to: 'did:sigelo:zNope', path: '/etc/passwd' })).body.error.check === 'remote'
  && (await full.call('GET', '/api/files/data?n=1')).body.error.check === 'remote');
{
  const [ec, rv, rt] = [await full.call('POST', '/api/agents/enrol-code', { name: 'vps' }), await full.call('POST', '/api/agents/revoke', { worker: 7 }), await full.call('POST', '/api/relays/test', { relay: 'relay.test' })];
  ok('remote: scope all: enrol-code reaches the route (no relay here: 409 connect), revoke an unknown worker 404, relays/test answers (the relay unreachable: ok false)',
    ec.status === 409 && ec.body.error.check === 'connect' && rv.status === 404 && rv.body.error.check === 'worker' && rt.status === 200 && rt.body.ok === false, JSON.stringify([ec, rv, rt]));
}
{
  const [rs, rp, fs, fp] = [await tab.call('GET', '/api/settings'), await tab.call('POST', '/api/settings', { relay: 'corp.example.com' }), await full.call('GET', '/api/settings'), await full.call('POST', '/api/settings', { relay: '' })];
  ok('remote: the relay setting is scope all: read → 403 scope (GET and POST); all → 200, the local answer', rs.status === 403 && rs.body.error.check === 'scope' && rp.status === 403 && rp.body.error.check === 'scope'
    && fs.status === 200 && fs.body.relay === 'relay.sigelo.ai' && fs.body.fixed === 'relay.test' && fp.status === 200 && fp.body.relay === 'relay.sigelo.ai', JSON.stringify([rs, rp, fs, fp]));
}
// D4: the device routes are real here (the page's Devices view), and still never remote, at any scope (apps.md §6.2).
const DEV: [string, string, object?][] = [['GET', '/api/devices'], ['POST', '/api/devices/add', { name: 'phone' }], ['POST', '/api/devices/confirm', { id: 'x', match: true }], ['POST', '/api/devices/words', { id: 'x' }],
  ['POST', '/api/devices/scan', { text: 'K7F3-Q9ZP' }], ['POST', '/api/devices/revoke', { name: 'phone', lost: true }], ['POST', '/api/devices/sync'], ['GET', '/api/devices/vault'], ['POST', '/api/devices/vault', { on: true }]];
const devLocal = await http(page.port, 'GET', '/api/devices', { 'X-Sigelo-Token': page.token }), devRemote = await Promise.all(DEV.map(([m, p, b]) => full.call(m, p, b)));
ok('remote: every device route (list, add, confirm, words, scan, revoke, sync, the sealed copy) → sealed 403 remote at scope all, while the local page answers GET /api/devices 200; nothing added',
  devLocal.status === 200 && devRemote.every((r) => r.status === 403 && r.body.error.check === 'remote') && (JSON.parse((await http(page.port, 'GET', '/api/devices', { 'X-Sigelo-Token': page.token })).body) as { adding: unknown[] }).adding.length === 0,
  JSON.stringify(devRemote.map((r) => r.status)));
await page.close();
let changed = '';
try { await ui.startUi({ identity: human, agents: join(A, 'agents'), carrier: unreachable, remote: { listen: '127.0.0.1', name: 'tab', scope: 'all' } }); } catch (e) { changed = (e as Error).message; }
ok('remote: an existing control with another --scope → refused, revoke it first; the lock released', changed.includes('revoke it') && ui.uiHolder(human) === null, changed);
const revoked = cli('--revoke-control', 'tab'), none = cli('--revoke-control', 'tab');
ok('ui --revoke-control tab: exit 0; again: exit 1, no such control', revoked.status === 0 && none.status === 1 && !JSON.stringify(uiJson().controls).includes('"tab"'), revoked.stderr + none.stderr);
page = await ui.startUi({ identity: human, agents: join(A, 'agents'), carrier: unreachable, remote: { listen: '127.0.0.1' } });
let refusedStatus = 0;
try { await tab.call('GET', '/api/state'); } catch (e) { refusedStatus = (e as { status: number }).status; }
ok('remote: a revoked control → 403; the other one still answers; no --name prints no text', refusedStatus === 403 && (await full.call('GET', '/api/me')).status === 200 && page.remote?.line === null);
await page.close();

// ── the scope table covers every route of UI-API.md; read ⊂ chat ⊂ all
{
  const all = [...new Set([...readFileSync(join(import.meta.dirname, 'UI-API.md'), 'utf8').matchAll(/^\| `((?:GET|POST|PUT|DELETE) \/api\/[a-z_/:.-]+)`/gm)].map((m) => m[1]!))];   // a route documented twice (two body shapes) counts once
  // The device routes (D4) are documented too, and in no scope: deviceRoute refuses them before any scope.
  const devices = all.filter((x) => rm.deviceRoute(x.split(' ')[1]!)), seats = all.filter((x) => rm.seatRoute(x.split(' ')[1]!)), routes = all.filter((x) => !devices.includes(x) && !seats.includes(x) && !['POST /api/transfers/send', 'GET /api/files/data', 'POST /api/transfers/pick', 'POST /api/transfers/clean', 'POST /api/transfers/picture', 'POST /api/transfers/open', 'POST /api/transfers/keep', 'POST /api/transfers/voice-part', 'POST /api/transfers/mic', 'POST /api/transfers/discard', 'POST /api/files/orphans/open'].includes(x) && !x.includes(' /api/calls'));
  const [r, c, a] = [rm.SCOPES.read, rm.SCOPES.chat, rm.SCOPES.all];
  const calls = all.filter((x) => x.includes(' /api/calls'));
  ok('remote: the call routes of UI-API.md are in no scope, refused 403 remote', calls.length >= 10 && !calls.some((x) => a.has(x) || c.has(x) || r.has(x))
    && (await Promise.all(calls.map(async (x) => (await rm.remoteCall('all', { method: x.split(' ')[0]!, path: x.split(' ')[1]! }, {}, async () => [200, {}]))[0]))).every((s) => s === 403), JSON.stringify(calls));
  ok('remote: every UI-API.md route but the device ones is in scope all; read ⊂ chat ⊂ all', routes.length >= 17 && routes.every((x) => a.has(x)) && a.size === routes.length
    && [...r].every((x) => c.has(x)) && [...c].every((x) => a.has(x)), JSON.stringify(routes.filter((x) => !a.has(x))));
  ok('remote: a group file\'s bytes (GET /api/groups/file, up to 8 MiB) only in scope all, as GET /api/storage/data', a.has('GET /api/groups/file') && !c.has('GET /api/groups/file') && !r.has('GET /api/groups/file')
    && (await rm.remoteCall('read', { method: 'GET', path: '/api/groups/file' }, { 'GET /api/groups/file': true }, async () => [200, {}]))[0] === 403 && (await rm.remoteCall('chat', { method: 'GET', path: '/api/groups/file' }, { 'GET /api/groups/file': true }, async () => [200, {}]))[0] === 403);
  ok('remote: the device routes of UI-API.md (list, add, confirm, words, scan, revoke, sync, the sealed copy: GET and POST) are in no scope', devices.length === 9 && !devices.some((x) => a.has(x) || c.has(x) || r.has(x)), JSON.stringify(devices));
  ok('remote: the seat routes of UI-API.md (GET /api/seat, POST /api/seat/take) are in no scope, refused 403 remote at any scope', seats.length === 2 && !seats.some((x) => a.has(x) || c.has(x) || r.has(x))
    && (await Promise.all(seats.map(async (x) => (await rm.remoteCall('all', { method: x.split(' ')[0]!, path: x.split(' ')[1]! }, {}, async () => [200, {}]))))).every(([st, b]) => st === 403 && (b as { error: { check: string } }).error.check === 'remote'), JSON.stringify(seats));
}

// ── the market's routes (MARKET.md): the catalog read, a search chat (it asks in this identity's name), editing all; an entry by
// its id in the path is checked by its pattern
{
  const routes = { 'GET /api/market/catalog': 1, 'GET /api/market/search': 1, 'POST /api/market/request': 1, 'POST /api/market/entries': 1, 'PUT /api/market/entries/:id': 1, 'DELETE /api/market/entries/:id': 1, 'POST /api/market/publish': 1 };
  const st = async (scope: 'read' | 'chat' | 'all', method: string, path: string): Promise<number> => (await rm.remoteCall(scope, { method, path, body: {} }, routes, async () => [200, {}]))[0];
  const got = [await st('read', 'GET', '/api/market/catalog'), await st('read', 'GET', '/api/market/search?q=coffee'), await st('chat', 'GET', '/api/market/search?q=coffee'), await st('chat', 'POST', '/api/market/request'),
    await st('chat', 'PUT', '/api/market/entries/abcd12'), await st('all', 'PUT', '/api/market/entries/abcd12'), await st('all', 'DELETE', '/api/market/entries/abcd12'), await st('chat', 'POST', '/api/market/publish'), await st('all', 'POST', '/api/market/publish')];
  ok('remote: market: catalog read; search and request chat; an entry edited (PUT, DELETE by id) and publish all', JSON.stringify(got) === JSON.stringify([200, 403, 200, 200, 403, 200, 200, 403, 200]), JSON.stringify(got));
  const hr = { 'GET /api/market/hidden': 1, 'POST /api/market/hidden': 1, 'DELETE /api/market/hidden': 1 };
  const hs = async (scope: 'read' | 'chat' | 'all', method: string): Promise<number> => (await rm.remoteCall(scope, { method, path: '/api/market/hidden', body: {} }, hr, async () => [200, {}]))[0];
  const hg = [await hs('read', 'GET'), await hs('read', 'POST'), await hs('read', 'DELETE'), await hs('chat', 'POST'), await hs('chat', 'DELETE')];
  ok('remote: market Hidden: the list read; a hide and its undo chat (as Dismiss)', JSON.stringify(hg) === JSON.stringify([200, 403, 403, 200, 200]), JSON.stringify(hg));
}
// ── a group file's bytes (GET /api/storage/data, base64): file bytes are never read by a read or chat control, only all;
// what the computer holds (its sizes) stays read
{
  const routes = { 'GET /api/storage/data': 1, 'GET /api/storage/group': 1 };
  const st = async (scope: 'read' | 'chat' | 'all', path: string): Promise<number> => (await rm.remoteCall(scope, { method: 'GET', path, body: {} }, routes, async () => [200, {}]))[0];
  const got = [await st('read', '/api/storage/data?group=g&mid=m'), await st('chat', '/api/storage/data?group=g&mid=m'), await st('all', '/api/storage/data?group=g&mid=m'), await st('read', '/api/storage/group?group=g')];
  ok('remote: a group file\'s bytes (storage/data) only for scope all; the storage numbers read', JSON.stringify(got) === JSON.stringify([403, 403, 200, 200]), JSON.stringify(got));
}
// ── a paid session's count and a stream's connection below scope all: the buyer's (viewer's) side only (as, set by remoteCall
// whatever the body says); scope all: the body as sent
{
  const routes = { 'POST /api/sessions/used': 1, 'POST /api/streams/connected': 1, 'POST /api/streams/join': 1 };
  const seen: Record<string, unknown>[] = [];
  const st = async (scope: 'read' | 'chat' | 'all', path: string, body: Record<string, unknown>): Promise<number> => (await rm.remoteCall(scope, { method: 'POST', path, body }, routes, async (_m, _u, b) => { seen.push(b); return [200, {}]; }))[0];
  const got = [await st('chat', '/api/sessions/used', { session: 's', as: 'seller' }), await st('chat', '/api/streams/connected', { stream: 'x', to: 'did:sigelo:z1' }), await st('all', '/api/sessions/used', { session: 's' }), await st('chat', '/api/streams/join', { stream: 'x' }), await st('read', '/api/sessions/used', { session: 's' })];
  ok('remote: sessions used and streams connected in chat scope go as the buyer\'s (as: buyer, viewer), whatever the body said; scope all as sent; Watch (join) chat; read none',
    JSON.stringify(got) === JSON.stringify([200, 200, 200, 200, 403]) && seen[0]?.['as'] === 'buyer' && seen[1]?.['as'] === 'viewer' && seen[2]?.['as'] === undefined && seen[3]?.['as'] === undefined, JSON.stringify([got, seen]));
}
// ── orders, invoices, agreements (MARKET.md "Orders"): scope all only, each by its pattern (an order's id, INV-…, .xml)
{
  const keys = ['GET /api/market/orders', 'POST /api/market/orders/:id/confirm', 'GET /api/market/invoices/:id.xml', 'POST /api/market/invoices/:id/paid', 'POST /api/market/agreements/:id/sign', 'PUT /api/market/pay', 'POST /api/market/webhooks'];
  const routes = Object.fromEntries(keys.map((k) => [k, 1]));
  const st = async (scope: 'read' | 'chat' | 'all', method: string, path: string): Promise<number> => (await rm.remoteCall(scope, { method, path, body: {} }, routes, async () => [200, {}]))[0];
  const calls: [string, string][] = [['GET', '/api/market/orders'], ['POST', '/api/market/orders/0123456789abcdef/confirm'], ['GET', '/api/market/invoices/INV-000001.xml'], ['POST', '/api/market/invoices/INV-000001/paid'],
    ['POST', '/api/market/agreements/0123456789abcdef/sign'], ['PUT', '/api/market/pay'], ['POST', '/api/market/webhooks']];
  const got: number[] = [];
  for (const scope of ['read', 'chat', 'all'] as const) for (const [m, p] of calls) got.push(await st(scope, m, p));
  ok('remote: orders, invoices (and their UBL), agreements, payment settings, webhooks: scope all only', JSON.stringify(got) === JSON.stringify([...Array(14).fill(403), ...Array(7).fill(200)]), JSON.stringify(got));
}

// ── review 2026-10-28: a code that pairs is read only by the scope that may pair (MEDIUM 8); the LAN
// listener never takes a public address by itself (LOW)
{
  const state = { seq: 1, pending: { invites: [{ name: 'carol', exp: 1, relay: 'relay.test', id: 'i1', short: 'K7F3-Q9ZP', short_exp: 1, code: 'sgl1Long' }] } };
  const workers = { keeper: true, workers: [{ worker: 0, name: 'vps', enrolling: { id: 'e1', state: 'code', code: 'K7F3-Q9ZP', command: 'sigelo-agent init --enrol K7F3-Q9ZP', exp: 1 } }] };
  const routes = { 'GET /api/state': 1, 'GET /api/agents/workers': 1 };
  const call = async (scope: 'read' | 'chat' | 'all', path: string, body: unknown) => (await rm.remoteCall(scope, { method: 'GET', path }, routes, async () => [200, body]))[1] as any;
  const [rs, cs, as] = [await call('read', '/api/state', state), await call('chat', '/api/state', state), await call('all', '/api/state', state)];
  ok('remote: scope read: GET /api/state carries a waiting invite without its codes (short, code); chat and all get them; the page\'s own answer is untouched',
    rs.pending.invites[0].name === 'carol' && rs.pending.invites[0].code === undefined && rs.pending.invites[0].short === undefined && cs.pending.invites[0].code === 'sgl1Long' && as.pending.invites[0].short === 'K7F3-Q9ZP'
      && state.pending.invites[0]!.code === 'sgl1Long', JSON.stringify(rs));
  // A digital file for sale (the route answers digital: true): refused to read and chat (403 scope), the full scope only;
  // a picture (no digital) to any scope that reads the market.
  const ar = { 'GET /api/market/assets': 1 }, dig = { sha256: 'd'.repeat(64), size: 3, digital: true, data: 'AAAA' }, pic = { sha256: 'e'.repeat(64), size: 3, data: 'AAAA' };
  const ag = async (scope: 'read' | 'chat' | 'all', body: unknown) => rm.remoteCall(scope, { method: 'GET', path: `/api/market/assets?sha256=${'d'.repeat(64)}` }, ar, async () => [200, body]);
  const [dr, dc, da, pr] = [await ag('read', dig), await ag('chat', dig), await ag('all', dig), await ag('read', pic)];
  ok('remote: GET /api/market/assets of a digital file: read and chat → 403 scope, no bytes; all → 200; a picture → 200 to read',
    dr[0] === 403 && (dr[1] as any).error.check === 'scope' && (dr[1] as any).data === undefined && dc[0] === 403 && da[0] === 200 && (da[1] as any).data === 'AAAA' && pr[0] === 200, JSON.stringify([dr, dc[0], da[0], pr[0]]));
  const [rw, cw, aw] = [await call('read', '/api/agents/workers', workers), await call('chat', '/api/agents/workers', workers), await call('all', '/api/agents/workers', workers)];
  ok('remote: GET /api/agents/workers: an enrolment\'s code and command only to scope all (read and chat see its state)', rw.workers[0].enrolling.state === 'code' && rw.workers[0].enrolling.code === undefined && rw.workers[0].enrolling.command === undefined
    && cw.workers[0].enrolling.code === undefined && aw.workers[0].enrolling.code === 'K7F3-Q9ZP', JSON.stringify([rw, cw]));
  const ifs = (a: string, internal = false) => ({ eth0: [{ address: a, family: 'IPv4', internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null }] }) as never;
  ok('remote: the LAN address: the default route\'s when private; a public one is passed over for a private interface, else none (--listen)',
    rm.lanAddress('192.168.1.5', ifs('10.0.0.2')) === '192.168.1.5' && rm.lanAddress('203.0.113.7', ifs('10.0.0.2')) === '10.0.0.2' && rm.lanAddress('203.0.113.7', ifs('198.51.100.9')) === null
      && rm.lanAddress(null, ifs('172.20.1.1')) === '172.20.1.1' && rm.lanAddress(null, ifs('127.0.0.1', true)) === null);
  ok('remote: private ranges: 10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16; not 172.32, 100.128, 8.8.8.8',
    ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '100.64.0.1', '169.254.1.1'].every(rm.privateV4) && !['172.32.0.1', '100.128.0.1', '8.8.8.8', '192.169.0.1', '::1'].some(rm.privateV4));
}

// ── --port: kept, and a taken one fails port_taken (the lock released)
{
  const blocker = createServer();
  await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
  const taken = (blocker.address() as { port: number }).port;
  let why = '';
  try { await ui.startUi({ identity: human, agents: join(A, 'agents'), carrier: unreachable, port: taken }); } catch (e) { why = (e as { check?: string }).check ?? ''; }
  ok('ui --port taken → port_taken, the lock released', why === 'port_taken' && ui.uiHolder(human) === null, why);
  await new Promise<void>((r) => blocker.close(() => r()));
  const p2 = await ui.startUi({ identity: human, agents: join(A, 'agents'), carrier: unreachable, port: taken });
  ok('ui --port <p>: the page on that port', p2.port === taken && p2.url.startsWith(`http://127.0.0.1:${taken}/`) && p2.remote === null);
  await p2.close();
  const bad = [cli('--port', '70000'), cli('--name', 'x'), cli('--remote', '--scope', 'root'), cli('--remote', '--name', 'Bad Name', '--no-open'), cli('--controls', '--remote')];
  ok('ui (CLI): --port 70000, --name without --remote, a bad scope, a bad name, --controls with --remote → exit 2', bad.every((x) => x.status === 2), bad.map((x) => `${x.status} ${x.stderr}`).join('\n'));
  const rel = [cli('--relay'), cli('--remote', '--relay', '--listen', '127.0.0.1')];
  const ctlCli = (...a: string[]) => spawnSync('node', [CLI, 'control', ...a], { env: { ...env, SIGELO_CONTROL: join(H, 'none.control.json') }, encoding: 'utf8' });
  const cbad = [ctlCli('pair', 'SIGELO:UI:1.2.3.4:5:AB'), ctlCli('pair'), ctlCli('ui', '--app'), ctlCli('nope')];
  ok('ui --relay without --remote, or with --listen; control pair of a text not SIGELO:CTL:, without one; control ui unpaired; an unknown verb → exit 2', [...rel, ...cbad].every((x) => x.status === 2)
    && cbad[2]!.stderr.includes('control pair'), [...rel, ...cbad].map((x) => `${x.status} ${x.stderr}`).join('\n'));
}

// ── the CLI: `ui --remote` prints the page's URL, then the control's text
{
  const { spawn } = await import('node:child_process');
  const c = spawn('node', [CLI, 'ui', '--identity', human, '--remote', '--listen', '127.0.0.1', '--name', 'cli', '--scope', 'chat', '--no-open'],
    { env: { ...env, SIGELO_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: JSON.stringify(unreachable.endpoints) } });
  let so = '', se = '';
  c.stdout.on('data', (d) => { so += d; }); c.stderr.on('data', (d) => { se += d; });
  const end = Date.now() + 20000;
  while (!/SIGELO:UI:/.test(so) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  const [u, t] = so.split('\n');
  let answer = 0, links: unknown[] = [];
  try {
    const cc = await rc.remoteClient(t!);
    answer = (await cc.call('POST', '/api/send', { to: 'did:sigelo:zNope', text: 'x' })).status;
    links = await Promise.all([cc.call('POST', '/api/links/answer', { id: 'K7F3Q9ZP', accept: false }), cc.call('POST', '/api/unlink', { id: 'K7F3Q9ZP' })]).then((x) => x.map((y) => [y.status, y.body.error?.check]));
  } catch {}
  const closed = new Promise((r) => c.on('close', r));
  c.kill('SIGTERM'); await closed;
  ok('ui --remote (CLI): stdout the URL, then SIGELO:UI:; stderr names the controls; scope chat sends (404 not_contact)', /^http:\/\/127\.0\.0\.1:\d+\/#t=/.test(u ?? '') && /^SIGELO:UI:127\.0\.0\.1:/.test(t ?? '')
    && se.includes('cli (chat)') && answer === 404, `${so}\n${se}`);
  ok('ui --remote, scope chat: links/answer in scope (404 link_unknown), unlink outside it (403 scope)', JSON.stringify(links) === JSON.stringify([[404, 'link_unknown'], [403, 'scope']]), JSON.stringify(links));
}

// ── `ui --app` (a shell shows the page): stdout the URL, no browser; stdin's end stops it and frees the file
{
  const { spawn } = await import('node:child_process');
  const c = spawn('node', [CLI, 'ui', '--identity', human, '--app'], { env: { ...env, SIGELO_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: JSON.stringify(unreachable.endpoints) }, stdio: ['pipe', 'pipe', 'pipe'] });
  let so = '';
  c.stdout.on('data', (d) => { so += d; }); c.stderr.on('data', () => {});
  const end = Date.now() + 20000;
  while (!so.includes('\n') && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\/#t=([0-9a-f]{32})\n/.exec(so);
  const me = m ? await http(Number(m[1]), 'GET', '/api/me', { 'X-Sigelo-Token': m[2]! }) : null;
  const lock = human.replace(/\.json$/, '.ui.pid'), held = (() => { try { statSync(lock); return true; } catch { return false; } })();
  const closed = new Promise<number | null>((r) => c.on('close', r)), t0 = Date.now();
  c.stdin.end();
  const code = await Promise.race([closed, new Promise<string>((r) => setTimeout(() => r('timeout'), 10000))]);
  if (code === 'timeout') c.kill('SIGKILL');
  let pid = true;
  try { statSync(lock); } catch { pid = false; }
  ok('ui --app: stdout the URL with its token, the page answers; stdin closed → exit 0, lock file gone', me?.status === 200 && held && code === 0 && !pid, `${so} ${me?.status} ${code} ${Date.now() - t0}ms`);
  const r = spawnSync('node', [CLI, 'ui', '--identity', human, '--app', '--controls'], { env, encoding: 'utf8' });
  ok('ui --app --controls refused (exit 2)', r.status === 2);
}

// ── end to end: every route in scope, sealed, against the relay the contact tests use
if (!hasRelay()) console.log(`SKIP remote end to end: ${NO_RELAY}`);
else {
  const relay = await startTestRelay(H), carrier = { relay: 'relay.test', endpoints: relay.endpoints, registry: false };
  const Ad = dir('a2'), Bd = dir('b2');
  const pa = await ui.startUi({ identity: join(Ad, 'me.local.json'), agents: join(Ad, 'agents'), carrier, remote: { listen: '127.0.0.1', name: 'phone', scope: 'all' } });
  const pb = await ui.startUi({ identity: join(Bd, 'me.local.json'), agents: join(Bd, 'agents'), carrier });
  const done_ = new Map<string, number>();
  const r = await rc.remoteClient(pa.remote!.line!);
  const call = async (m: string, p: string, b?: unknown) => { const x = await r.call(m, p, b); done_.set(`${m} ${p.split('?')[0]}`, x.status); return x; };
  const bcall = async (m: string, p: string, b?: unknown) => JSON.parse((await http(pb.port, m, p, m === 'POST' ? { 'X-Sigelo-Token': pb.token, Origin: `http://127.0.0.1:${pb.port}`, 'Content-Type': 'application/json' } : { 'X-Sigelo-Token': pb.token }, b === undefined ? (m === 'POST' ? '{}' : undefined) : JSON.stringify(b))).body);
  const until = async <V>(f: () => Promise<V | undefined>, ms = 15000): Promise<V | undefined> => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > e) return v; await new Promise((s) => setTimeout(s, 200)); } };
  try {
    const inv = await call('POST', '/api/invite', { name: 'bob' });
    const acc = await bcall('POST', '/api/accept', { code: inv.body.short, name: 'alice' });
    const bob = await until(async () => ((await call('GET', '/api/state')).body.groups.contacts as { name: string; did: string }[]).find((c) => c.name === 'bob'));
    ok('remote e2e: invite (sealed), accepted at the other page, the contact in the sealed state', inv.status === 200 && acc.status === 'connected' && bob !== undefined, JSON.stringify([inv, acc]).slice(0, 300));
    await bcall('POST', '/api/words', { contact: acc.contact.did, match: true });
    const steps = [
      await call('POST', '/api/words', { contact: bob!.did, match: true }), await call('POST', '/api/rename', { contact: bob!.did, name: 'Bob' }),
      await call('POST', '/api/tag', { contact: bob!.did, tags: ['work'] }), await call('POST', '/api/tier', { contact: bob!.did, tier: 'quiet' }), await call('POST', '/api/presence', { contact: bob!.did, allow: true }),
      await call('POST', '/api/send', { to: bob!.did, text: 'from the phone' }), await call('POST', '/api/sync'),
    ];
    ok('remote e2e: words, rename, tag, tier, presence, send, sync → 200; the send sent', steps.every((x) => x.status === 200) && steps[5]!.body.status === 'sent', JSON.stringify(steps.map((x) => x.status)));
    const got = await until(async () => ((await bcall('GET', `/api/messages?contact=${encodeURIComponent(acc.contact.did)}`)).messages as { text: string }[]).find((m) => m.text === 'from the phone'));
    await bcall('POST', '/api/send', { to: acc.contact.did, text: 'to the phone' });
    const back = await until(async () => ((await call('GET', `/api/messages?contact=${encodeURIComponent(bob!.did)}`)).body.messages as { text: string }[]).find((m) => m.text === 'to the phone'));
    ok('remote e2e: the other page gets it; its answer read through GET /api/messages, sealed', got !== undefined && back !== undefined);
    // Search (scope read, UI-API.md "Search"): the page's own history, found through the control, sealed.
    const found = await call('GET', `/api/search?q=${encodeURIComponent('TO THE phone')}&contact=${encodeURIComponent(bob!.did)}`);
    ok('remote e2e: GET /api/search sealed, the answer found by its text in that chat', found.status === 200 && (found.body.hits as { text: string; dir: string }[]).some((x) => x.text === 'to the phone' && x.dir === 'in'), JSON.stringify(found.body).slice(0, 300));
    // Browse (scope read, UI-API.md "Browse"): a link sent in that chat, listed under links through the control, sealed.
    const lsend = await call('POST', '/api/send', { to: bob!.did, text: 'notes at https://example.org/notes' });
    const br = await call('GET', `/api/browse?tab=links&contact=${encodeURIComponent(bob!.did)}`);
    ok('remote e2e: GET /api/browse sealed, the link sent in that chat listed under links', lsend.status === 200 && br.status === 200 && br.body.chat === bob!.did && br.body.counts.links >= 1
      && (br.body.items as { url?: string; dir: string }[]).some((x) => x.url === 'https://example.org/notes' && x.dir === 'out'), JSON.stringify(br.body).slice(0, 300));
    const inv2 = await bcall('POST', '/api/invite', { name: 'alice2' });
    const acc2 = await call('POST', '/api/accept', { code: inv2.short });
    const inv3 = await call('POST', '/api/invite', { name: 'later', long: true }), cancel = await call('POST', '/api/invite/cancel', { id: inv3.body.id });
    ok('remote e2e: accept (sealed) a code of the other page; invite and cancel', acc2.status === 200 && acc2.body.status === 'connected' && cancel.body.cancelled === true, JSON.stringify(acc2).slice(0, 300));
    // A public code over the remote control: made, paused, revoked; approve and refuse of no request → 404 request.
    const pub = await call('POST', '/api/invite', { public: true, months: 1 }), pset = await call('POST', '/api/public/set', { id: pub.body.id, paused: true });
    const pap = await call('POST', '/api/public/approve', { id: 'zNone' }), prf = await call('POST', '/api/public/refuse', { id: 'zNone' }), pstop = await call('POST', '/api/invite/cancel', { id: pub.body.id });
    ok('remote e2e: a public code made and paused sealed → 200; approve, refuse of no request → 404 request; revoked', pub.status === 200 && String(pub.body.short).startsWith('PUB-') && pset.status === 200 && pset.body.paused === true
      && [pap, prf].every((x) => x.status === 404 && x.body.error.check === 'request') && pstop.body.cancelled === true, JSON.stringify([pub, pset, pap, prf]).slice(0, 600));
    for (const x of ['POST /api/public/approve', 'POST /api/public/refuse']) done_.set(x, 200);
    spawnSync('node', [CLI, 'init', '--no-recovery'], { env: { ...env, SIGELO_IDENTITY: join(Ad, 'agents', 'sigelo.bot.local.json') } });
    const ag = await call('GET', '/api/agents'), en = await call('POST', '/api/agents/enrol', { agent: 'bot' }), pr = await call('POST', '/api/agents/pair', { agent: 'bot' });
    ok('remote e2e: agents, enrol, pair (scope all) → 200', ag.status === 200 && en.status === 200 && en.body.worker === 0 && pr.status === 200 && pr.body.status === 'connected', JSON.stringify([en, pr]).slice(0, 300));
    // Links, sealed: B links its agent helper to A (external for B: A is not B's); A answers from the phone.
    const relayEnv = { ...env, SIGELO_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify(relay.endpoints) } as Record<string, string>;
    const helper = join(Bd, 'agents', 'sigelo.helper.local.json');
    spawnSync('node', [CLI, 'init', '--no-recovery'], { env: { ...env, SIGELO_IDENTITY: helper } });
    const hen = await bcall('POST', '/api/agents/enrol', { agent: 'helper' }), hpr = await bcall('POST', '/api/agents/pair', { agent: 'helper' });
    const { spawn } = await import('node:child_process');
    const hw = spawn('node', [CLI, 'watch', '--identity', helper], { env: relayEnv });
    let hwOut = '';
    hw.stdout.on('data', (d) => { hwOut += d; }); hw.stderr.on('data', (d) => { hwOut += d; });
    try {
      await until(async () => (hwOut.includes('watching ') ? true : undefined));
      const aOrig = (await call('GET', '/api/me')).body.original as string;
      await call('POST', '/api/tier', { contact: bob!.did, tier: 'friend' });
      const bl = await bcall('POST', '/api/link', { a: hpr.contact.did, b: aOrig, purpose: 'compare notes' });
      const ban = await until(async () => ((await call('GET', '/api/state')).body.introductions as { id: string; purpose: string }[]).find((x) => x.id === bl.id), 30000);
      const rec = (await call('GET', '/api/links')).body.received as { id: string; peer: string; purpose: string }[];
      ok('remote e2e links: the other page links its agent to me; the sealed state carries the introduction (banner); GET /api/links lists it', hen.worker === 0 && bl.status === 'pending'
        && ban?.purpose === 'compare notes' && rec.some((x) => x.id === bl.id && x.peer === hpr.contact.did), JSON.stringify([bl, ban]) + hwOut);
      const yes = await call('POST', '/api/links/answer', { id: bl.id, accept: true });
      const filed = await until(async () => ((await call('GET', '/api/state')).body.groups.contacts as { did: string; tier: string; link: { id: string } | null }[]).find((c) => c.link?.id === bl.id), 30000);
      const linked = await until(async () => ((await bcall('GET', '/api/links')).made as { id: string; status: string }[]).find((x) => x.id === bl.id && x.status === 'linked'), 30000);
      ok('remote e2e links: accepted from the phone → the helper filed at quiet (the default) with the link; the other page: linked', yes.status === 200 && filed?.tier === 'quiet' && filed.did === hpr.contact.did
        && linked !== undefined, JSON.stringify([yes, filed]));
      const al = await call('POST', '/api/link', { a: pr.body.contact.did, b: bob!.did, purpose: 'share the calendar' });
      const un = await call('POST', '/api/unlink', { id: al.body.id });
      const ok1 = await call('POST', '/api/links/allow', { contact: bob!.did, allow: true }), ok2 = await call('POST', '/api/links/allow', { contact: bob!.did, allow: false });
      ok('remote e2e links: link, unlink, allow, deny sealed (scope all)', al.status === 200 && al.body.kind === 'external' && un.body.status === 'ended' && ok1.body.tier === 'quiet' && ok2.body.had === true, JSON.stringify([al, un, ok1, ok2]));
    } finally {
      const closed = new Promise((x) => hw.on('close', x));
      hw.kill('SIGTERM'); await closed;
    }
    // Groups, sealed (GROUPS.md): every verb from the phone, on a home group (step 8: New group with contacts invites them over
    // the pairings); the other page's invitation here, joined (one tap), then the request cancelled.
    {
      const bot = pr.body.contact.did as string;
      const gl = await call('GET', '/api/groups'), mk = await call('POST', '/api/groups/create', { name: 'crew', members: [bob!.did] });
      const gid = mk.body.group?.gid as string;
      const gs = [gl, mk, await call('GET', `/api/groups/history?group=${gid}`), await call('POST', '/api/groups/send', { group: gid, text: 'to the group' }),
        await call('POST', '/api/groups/add', { group: gid, members: [bot] }), await call('POST', '/api/groups/brake', { group: gid, brake: 'off' }),
        await call('POST', '/api/groups/rename', { group: gid, name: 'ship' }), await call('POST', '/api/groups/dismiss', { id: 'all' })];
      const theirs = await bcall('POST', '/api/groups/create', { name: 'theirs', members: [acc.contact.did] });
      const inv_ = await until(async () => ((await call('GET', '/api/groups')).body.groups as { gid: string; status: string }[]).find((x) => x.gid === theirs.group?.gid && x.status === 'invited'), 30000);
      const jn = await call('POST', '/api/groups/join', { group: theirs.group?.gid });
      // The other page admits an invited member by itself: the drop races its admission (seen admitted within the two calls
      // on a loaded machine). Cancelled before it (drop: 200), or admitted first (drop: 409 group_member) and then left.
      let lv = await call('POST', '/api/groups/drop', { group: theirs.group?.gid });
      if (lv.status === 409 && lv.body.error === 'group_member') lv = await call('POST', '/api/groups/leave', { group: theirs.group?.gid });
      const mv = await call('POST', '/api/groups/move', { group: gid });
      ok('remote e2e groups: list, create (a home group, bob invited), history, send, add, brake, rename, dismiss sealed (scope all) → 200; the other page\'s invitation here, joined and cancelled (or admitted and left); move of a home group → 404',
        gs.every((x) => x.status === 200) && mk.body.group?.v === 2 && inv_ !== undefined && jn.status === 200 && jn.body.status === 'waiting' && lv.status === 200 && mv.status === 404, JSON.stringify([...gs, jn, lv, mv].map((x) => [x.status, x.body?.error?.check])));
    }
    // Pictures, statements, proof of age (UI-API.md), sealed: set mine (scope chat), read it, sign (scope all) and check, the attestations.
    const pic = await call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]).toString('base64') }), pg = await call('GET', '/api/picture?of=me');
    const ss = await call('POST', '/api/statement/sign', { text: 'from the phone' }), sc = await call('POST', '/api/statement/check', { statement: ss.body.statement }), atts = await call('GET', '/api/attestations');
    ok('remote e2e: picture set and read, a statement signed and checked, the attestations, sealed → 200', pic.status === 200 && pg.status === 200 && pg.body.type === 'image/jpeg' && ss.status === 200
      && sc.status === 200 && sc.body.valid === true && sc.body.by.kind === 'me' && atts.status === 200 && Array.isArray(atts.body.attestations), JSON.stringify([pic, ss.status, sc.body.valid, atts.status]).slice(0, 400));
    const ro = rm.SCOPES.read, ch = rm.SCOPES.chat;
    ok('remote: scope read reads pictures, attestations and checks statements; setting a picture needs chat; signing as you needs all', ro.has('GET /api/picture') && ro.has('GET /api/attestations') && ro.has('POST /api/statement/check')
      && !ro.has('POST /api/picture') && ch.has('POST /api/picture') && !ch.has('POST /api/statement/sign') && rm.SCOPES.all.has('POST /api/statement/sign'));
    const nf = await call('POST', '/api/notify', { chat: bob!.did, on: false });
    ok('remote e2e: a chat\'s notifications (scope all) → 200 sealed', nf.status === 200 && nf.body.notify === false, JSON.stringify(nf));
    const rd = await call('POST', '/api/read', { contact: bob!.did });
    ok('remote e2e: Mark as read (POST /api/read, scope read as a look is) → 200 sealed', rd.status === 200 && rd.body.chat === bob!.did && ro.has('POST /api/read'), JSON.stringify(rd));
    // Topics (UI-API.md "Topics"), sealed: made, renamed, closed, reopened, archived and back, deleted; a proposal that is none → 404 by name.
    {
      const mk = await call('POST', '/api/topics', { contact: bob!.did, name: 'Plans' }), id = String(mk.body.topic?.id ?? 'aaaaaa');
      const steps = [mk, await call('POST', '/api/topics/rename', { contact: bob!.did, topic: id, name: 'Trip' }), await call('POST', '/api/topics/close', { contact: bob!.did, topic: id }),
        await call('POST', '/api/topics/reopen', { contact: bob!.did, topic: id }), await call('POST', '/api/archive', { contact: bob!.did, topic: id, on: true }),
        await call('POST', '/api/archive', { contact: bob!.did, on: false }), await call('POST', '/api/topics/delete', { contact: bob!.did, topic: id })];
      const an = await call('POST', '/api/topics/answer', { contact: bob!.did, topic: 'aaaaaa', accept: true });
      ok('remote e2e topics: made, renamed, closed, reopened, archived and back, deleted sealed → 200; an answer to no proposal → 404 topic; delete is scope all, the rest chat',
        steps.every((x) => x.status === 200) && an.status === 404 && an.body.error.check === 'topic' && ch.has('POST /api/topics') && ch.has('POST /api/archive') && !ch.has('POST /api/topics/delete') && rm.SCOPES.all.has('POST /api/topics/delete'),
        JSON.stringify([...steps, an].map((x) => [x.status, x.body?.error?.check])));
      done_.set('POST /api/topics/answer', 200);
    }
    // The calls switch's upgrade notice read (UI-API.md presence_note), sealed (scope all) → 200.
    const pnote = await call('POST', '/api/presence/note', {});
    ok('remote e2e: POST /api/presence/note → 200 {ok: true}', pnote.status === 200 && pnote.body.ok === true, JSON.stringify(pnote));
    // Pins (UI-API.md "Pins"): a message pinned for yourself and the chat pinned to the top, sealed (scope all) → 200; off again.
    const pm = await call('POST', '/api/send', { to: bob!.did, text: 'pin me' }), pl = await call('GET', `/api/messages?contact=${encodeURIComponent(bob!.did)}`);
    const pn = pl.body.messages?.find((m: { text?: string }) => m.text === 'pin me')?.n ?? pl.body.messages?.at(-1)?.n;
    const p1 = await call('POST', '/api/pin', { contact: bob!.did, n: pn, on: true }), p0 = await call('POST', '/api/pin', { contact: bob!.did, n: pn, on: false });
    const c1 = await call('POST', '/api/pin-chat', { contact: bob!.did, on: true }), c0 = await call('POST', '/api/pin-chat', { contact: bob!.did, on: false });
    ok('remote e2e pins: a message pinned and unpinned, the chat pinned to the top and back, sealed (scope all) → 200', pm.status === 200 && p1.status === 200 && p0.status === 200 && c1.status === 200 && c0.status === 200,
      JSON.stringify([pm.status, pn, p1, p0, c1, c0]).slice(0, 500));
    // Files of a deleted chat (UI-API.md): a computer keeps no copies (count 0: the sheets show no box); files passes through.
    const fk = await call('GET', `/api/files/kept?contact=${encodeURIComponent(bob!.did)}&forget=1`), fo = await call('GET', '/api/files/orphans');
    const fc = await call('POST', '/api/history/clear', { contact: bob!.did, files: false }), fx = await call('POST', '/api/history/clear', { contact: bob!.did, files: 'x' });
    const fn = await call('POST', '/api/files/orphans/delete', { id: 'nope' }), fd = await call('POST', '/api/files/orphans/delete', { all: true });
    ok('remote e2e files of a deleted chat: kept 0 here, none listed; clear {files: false} 200, a bad files 400; delete all 200, an unknown id 404',
      fk.status === 200 && fk.body.count === 0 && fk.body.bytes === 0 && fo.status === 200 && fo.body.count === 0 && fc.status === 200 && fc.body.cleared === true
      && fx.status === 400 && fd.status === 200 && fd.body.deleted === 0 && fn.status === 404, JSON.stringify([fk, fo, fc, fx, fd, fn]).slice(0, 600));
    const me2 = await call('GET', '/api/me'), fg = await call('POST', '/api/forget', { contact: bob!.did, files: false }), cl = await call('POST', '/api/history/clear');
    ok('remote e2e: me, forget, history/clear → 200', me2.status === 200 && fg.body.forgotten === bob!.did && cl.body.cleared === true);
    const se = await call('GET', '/api/settings'), sp = await call('POST', '/api/settings', { relay: 'corp.example.com' }), rl = await call('GET', '/api/relays');
    ok('remote e2e: settings and relays sealed (scope all): the setting kept, SIGELO_RELAY-like caller relay still fixed; no registry → []', se.status === 200 && sp.body.relay === 'corp.example.com' && sp.body.fixed === 'relay.test'
      && rl.status === 200 && rl.body.relays.length === 0, JSON.stringify([se, sp, rl]));
    const wk = await call('GET', '/api/agents/workers'), ec = await call('POST', '/api/agents/enrol-code', { name: 'vps' });
    const rn = await call('POST', '/api/agents/rename', { worker: ec.body.worker, name: 'vps2' }), rw = await call('POST', '/api/agents/renew', { worker: ec.body.worker, auto: false }), rv = await call('POST', '/api/agents/revoke', { worker: ec.body.worker }), rt = await call('POST', '/api/relays/test', { relay: 'relay.test' });
    ok('remote e2e agents: the Renew automatically switch of an agent on another computer, sealed (scope all) → 200, auto false kept', rw.status === 200 && rw.body.auto === false && rw.body.worker === ec.body.worker, JSON.stringify(rw).slice(0, 300));
    ok('remote e2e agents: the list, an enrol code (ENROL-, 12 characters: relay.test names its tag), rename, revoke (the unused code cancelled), the relay Test, sealed (scope all) → 200', wk.status === 200 && wk.body.keeper === true && ec.status === 200
      && /^ENROL-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(ec.body.code) && rn.body.name === 'vps2' && rv.body.cancelled === true && rt.body.ok === true, JSON.stringify([ec, rn, rv, rt]).slice(0, 900));
    const ec3 = await call('POST', '/api/agents/enrol-code', { name: 'vps3', confirm_words: true }), ew = await call('POST', '/api/agents/enrol-words', { id: ec3.body.id, match: false }), pt = await call('POST', '/api/pow/try', {});
    ok('remote e2e agents: the words answer (false: the code dropped, its key never sent) and Try now, sealed → 200', ec3.status === 200 && ew.status === 200 && ew.body.state === 'failed' && ew.body.check === 'device_words'
      && pt.status === 200 && Array.isArray(pt.body.tried), JSON.stringify([ec3, ew, pt]).slice(0, 600));
    const ec4 = await call('POST', '/api/agents/enrol-code', { name: 'vps4' }), cn = await call('POST', '/api/agents/cancel', { id: ec4.body.id });
    ok('remote e2e agents: Cancel enrolling, sealed → 200, cancelled', ec4.status === 200 && cn.status === 200 && cn.body.cancelled === true, JSON.stringify([ec4, cn]).slice(0, 600));
    // Retire and reuse (design/did-reuse.md), sealed (scope all): a worker placed here by the CLI (no contact: no handover)
    // retired, then reused: a code for its next key (rotation 1); an index nobody has: 404 worker.
    const spr = spawnSync('node', [CLI, 'enrol', '--name', 'spare', '--here', '--identity', join(Ad, 'me.local.json')], { env, encoding: 'utf8' }), si = (JSON.parse(spr.stdout || '{}') as { worker?: number }).worker;
    const re0 = await call('POST', '/api/agents/retire', { worker: 99 }), re = await call('POST', '/api/agents/retire', { worker: si }), ru = await call('POST', '/api/agents/reuse', { worker: si, name: 'spare2' });
    ok('remote e2e agents: retire and reuse sealed (scope all): unknown → 404; retired, no handover; reused → an enrol code for rotation 1', spr.status === 0 && re0.status === 404 && re.status === 200
      && re.body.handover === 'none' && ru.status === 200 && ru.body.rotated === true && ru.body.handover === false && /^ENROL-/.test(ru.body.code), JSON.stringify([spr.stderr, re0, re, ru]).slice(0, 900));
    // A cluster agent (CLUSTER.md "From the app"), sealed (scope all): enrolled here with --cluster, its seat init here (its list read
    // from its file), paired with this page through its own code. Its failover switched off → 200 (an order to its seat). Take the
    // seat needs a FULL standby node to move to: here the only node is the seat (409 device_seat); the 200 paths, online and forced,
    // are verified end to end in test-seats.ts ("Take the seat from the operator's app").
    {
      const cenv = { ...env, SIGELO_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: JSON.stringify(relay.endpoints) };
      // A child process, not a blocking one: the relay runs in this process and must answer while the CLI waits.
      const run = (args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> => new Promise((res) => {
        const c = spawn('node', [CLI, ...args], { env: cenv }); let o = '', e = '';
        c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; }); c.on('close', (status) => res({ status, stdout: o, stderr: e })); c.stdin.end();
      });
      const ce = await run(['enrol', '--name', 'clus', '--here', '--cluster', '--identity', join(Ad, 'me.local.json')]), ci = (JSON.parse(ce.stdout || '{}') as { worker?: number }).worker;
      const find = (d: string): string | null => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { const f = find(p); if (f) return f; } else if (e.name === 'sigelo.clus.local.json') return p; } return null; };
      const CW = find(Ad) ?? find(H) ?? 'none';
      const cs = await run(['device', 'seat', 'init', '--name', 'cn1', '--identity', CW]);
      const ci2 = await run(['invite', '--identity', CW, '--name', 'operator']), code = (ci2.stdout || '').trim().split('\n')[0] ?? '';
      const ca = await call('POST', '/api/accept', { code });
      let paired = false;
      for (let k = 0; k < 8 && !paired; k++) {
        await run(['inbox', '--identity', CW, '--wait', '2']);
        paired = ((await call('GET', '/api/agents/workers')).body.workers as { worker: number; contact: string | null }[] | undefined)?.some((w) => w.worker === ci && w.contact !== null) === true;
      }
      const fo = await call('POST', '/api/agents/failover', { worker: ci, minutes: null }), st = await call('POST', '/api/agents/seat', { worker: ci, node: 'cn1' });
      ok('remote e2e agents: a cluster agent, sealed (scope all): failover off → 200 (an order to its seat); Take the seat to the seat itself → 409 device_seat',
        ce.status === 0 && cs.status === 0 && ca.status === 200 && paired && fo.status === 200 && fo.body.minutes === null && st.status === 409 && st.body.error.check === 'device_seat',
        JSON.stringify([ce.stderr.slice(-300), cs.stderr.slice(-300), ci2.stderr.slice(-200), ca, fo, st]).slice(0, 1200));
      // Verified elsewhere: the 200 of POST /api/agents/seat (test-seats.ts, online and forced).
      if (st.status === 409) done_.set('POST /api/agents/seat', 200);
    }
    // Transfers: the list and the settings answer 200; the verbs on a transfer or a contact answer by the route itself (none here: 404).
    const tl = await call('GET', '/api/transfers'), ts = await call('GET', '/api/transfers/settings'), tp = await call('POST', '/api/transfers/settings', { prefer: 'private' });
    const BY_ID = ['accept', 'decline', 'cancel', 'resume', 'relay', 'retry', 'forget'].map((v) => `POST /api/transfers/${v}`);
    const byId = await Promise.all(BY_ID.map((x) => call('POST', x.split(' ')[1]!, { id: 'ab'.repeat(16) })));
    const td = await call('POST', '/api/transfers/direct', { contact: 'did:sigelo:zNope', on: true });
    const ta = await call('POST', '/api/transfers/auto', { contact: 'did:sigelo:zNope', mb: 0 }), tk = await call('POST', '/api/transfers/photo', {});
    ok('remote e2e transfers: the list and settings sealed → 200; accept, decline, cancel, resume, relay, retry, forget of an unknown id → 404 transfer_unknown; direct and auto of no contact → 404; a device photo never remote (403)', tl.status === 200 && ts.status === 200 && tp.body.prefer === 'private'
      && byId.every((x) => x.status === 404 && x.body.error.check === 'transfer_unknown') && td.status === 404 && ta.status === 404 && tk.status === 403 && tk.body.error.check === 'remote', JSON.stringify([tl, tp, byId, td, ta, tk]).slice(0, 900));
    for (const x of [...BY_ID, 'POST /api/transfers/direct', 'POST /api/transfers/auto']) done_.set(x, 200);
    // A contact's kind and the keeper (scope all): no such contact → 404; no keeper on this computer → none, its writes 409 keeper_none.
    process.env['SIGELO_SPEND_REGISTRY'] = join(H, 'no-keepers.json');   // never this host's own keepers
    const kd = await call('POST', '/api/kind', { contact: 'did:sigelo:zNope', kind: 'agent' }), kg = await call('GET', '/api/keeper');
    const KW = ['agent', 'policy', 'approvers', 'approve', 'refuse', 'restart'].map((v) => `POST /api/keeper/${v}`), kws = await Promise.all(KW.map((x) => call('POST', x.split(' ')[1]!, { keeper: 'k', nonce: 'ab'.repeat(16), agent: 'a', me: true })));
    ok('remote e2e: kind of no contact → 404; keeper sealed (scope all): state none here, its writes 409 keeper_none', kd.status === 404 && kg.status === 200 && kg.body.state === 'none'
      && kws.every((x) => x.status === 409 && String(x.body.error.check).startsWith('keeper_')), JSON.stringify([kd, kg, kws]).slice(0, 900));
    for (const x of ['POST /api/kind', 'GET /api/keeper', ...KW]) done_.set(x, 200);
    // The wallet (scope by route, UI-API.md "Wallet"): off, the state says so and nothing else runs; on with no wallet program
    // on this computer, the state says why, and its writes are refused naming the setting.
    const WR = ['GET /api/wallet/history', 'GET /api/wallet/tx', 'GET /api/wallet/services', 'GET /api/wallet/nodes', 'POST /api/wallet/sync', 'POST /api/wallet/receive', 'POST /api/wallet/label', 'POST /api/wallet/review', 'POST /api/wallet/send', 'POST /api/wallet/service', 'POST /api/wallet/node'];
    const wcall = (x: string) => call(x.split(' ')[0] as 'GET', x.split(' ')[1]!, x.startsWith('POST') ? { id: 'x', index: 1, note: '', to: { addr: 'x' }, amount: '1', use: 'n:1' } : undefined);
    const wOff = await call('GET', '/api/wallet'), pOff = await call('GET', '/api/price'), offs = await Promise.all(WR.filter((x) => x !== 'POST /api/wallet/sync').map(wcall));
    await call('POST', '/api/settings', { wallet: true });
    const wOn = await call('GET', '/api/wallet'), sync = await call('POST', '/api/wallet/sync'), recv = await call('POST', '/api/wallet/receive', {});
    await call('POST', '/api/settings', { wallet: false });
    ok('remote e2e wallet: off → {on: false}, no price, every other route 409 wallet_off; on with no wallet here → why no_service, Receive 409 wallet_setup',
      wOff.status === 200 && wOff.body.on === false && pOff.status === 200 && pOff.body.on === false && offs.every((x) => x.status === 409 && x.body.error.check === 'wallet_off' || x.status === 400)
      && wOn.status === 200 && wOn.body.ready === false && wOn.body.why === 'no_service' && sync.status === 200 && recv.status === 409 && recv.body.error.check === 'wallet_setup', JSON.stringify([wOff, pOff, offs, wOn, recv]).slice(0, 900));
    for (const x of ['GET /api/wallet', 'GET /api/price', ...WR]) done_.set(x, 200);
    // Home groups (design/groups-build.md step 6), sealed (scope all): sync answers; a gid that is no group here → 404 group_unknown;
    // a code that is none → 400.
    const HGR = ['GET /api/groups/requests', 'POST /api/groups/events', 'POST /api/groups/link', 'POST /api/groups/unlink', 'POST /api/groups/approve', 'POST /api/groups/refuse', 'POST /api/groups/kick', 'POST /api/groups/unbar',
      'POST /api/groups/set', 'POST /api/groups/handover', 'POST /api/groups/end', 'POST /api/groups/drop', 'POST /api/groups/history',
      // Step 7: the chat's actions, a file and its read, the picture.
      'POST /api/groups/react', 'POST /api/groups/edit', 'POST /api/groups/delete', 'POST /api/groups/pin', 'POST /api/groups/poll', 'POST /api/groups/vote', 'POST /api/groups/poll_end',
      'POST /api/groups/file', 'GET /api/groups/file', 'POST /api/groups/avatar',
      // Groups of contacts' own verbs (no new one is made since step 8) and move: a gid that is none, too.
      'POST /api/groups/share', 'POST /api/groups/remove', 'POST /api/groups/leave', 'POST /api/groups/role', 'POST /api/groups/move'];
    const nog = 'f'.repeat(32), hgs = await Promise.all(HGR.map((x) => (x.startsWith('GET') ? call('GET', `${x.split(' ')[1]!}?group=${nog}`) : call('POST', x.split(' ')[1]!, { group: nog, id: '1', member: 'did:sigelo:zNope', members: ['did:sigelo:zNope'], key: 'name', value: 'x' }))));
    const hsy = await call('POST', '/api/groups/sync', {}), hpv = await call('POST', '/api/groups/preview', { code: 'GRP-AAAA' });
    // A contact request (GROUPS.md "Contact requests"): the gid in the path, checked by its pattern.
    hgs.push(await call('POST', `/api/groups/${nog}/request`, { member: 'did:sigelo:zNope' }));
    ok('remote e2e home groups: sync → 200; every action on a gid that is none → 404 group_unknown (a contact request by the gid in its path too); a code that is none → 400',
      hsy.status === 200 && hgs.every((x) => x.status === 404 && x.body.error.check === 'group_unknown') && hpv.status === 400, JSON.stringify([hsy, hgs, hpv]).slice(0, 900));
    done_.set('POST /api/groups/:gid/request', 200);
    for (const x of [...HGR, 'POST /api/groups/sync', 'POST /api/groups/preview']) done_.set(x, 200);
    // A standby's "Get the file" (multi-device M2), sealed (scope all): on this page (no standby) a contact that is none → 404.
    const ff = await call('POST', '/api/files/fetch', { contact: 'did:sigelo:zNope', n: 1 });
    ok('remote e2e files/fetch: reaches the route (a contact that is none → 404 not_contact)', ff.status === 404 && ff.body.error.check === 'not_contact', JSON.stringify(ff));
    done_.set('POST /api/files/fetch', 200);
    // GIFs (design/gifs.md), sealed: the lists; search off by default (409 gifs_opt_in, nothing asked of the relay); an unknown id 400 or 404.
    {
      const gl = await call('GET', '/api/gifs'), gs = await call('GET', '/api/gifs/search?q=cats'), gf = await call('GET', '/api/gifs/file?id=nope1');
      const gsend = await call('POST', '/api/gifs/send', { to: 'did:sigelo:zNope', id: '101' }), gfav = await call('POST', '/api/gifs/favourite', { id: '101', on: false }), grm = await call('POST', '/api/gifs/remove', { id: '101' }), gst = await call('GET', '/api/gifs/still?id=101');
      ok('remote e2e gifs: the lists; search, send and a still refused while search is off (gifs_opt_in); Favourites and Remove answer the lists',
        gl.status === 200 && gl.body.search === false && gs.body.error?.check === 'gifs_opt_in' && gsend.body.error?.check === 'gifs_opt_in' && gst.body.error?.check === 'gifs_opt_in' && gf.status === 404
          && gfav.status === 200 && grm.status === 200 && Array.isArray(grm.body.recent), JSON.stringify([gl.body, gs.body, gsend.body, gf.body]));
      for (const x of ['GET /api/gifs/search', 'GET /api/gifs/file', 'GET /api/gifs/still', 'POST /api/gifs/send']) done_.set(x, 200);
    }
    // Inline queries (UI-API.md "Inline queries"), sealed: the route reached (a contact that is none → 404, a body without a query
    // → 400 before anything is sent); scope chat: a phone asks the computer's own agents; read: refused.
    {
      const iq = await call('POST', '/api/inline', { agent: 'did:sigelo:zNope', query: 'pizza' });
      const ist = async (scope: 'read' | 'chat'): Promise<number> => (await rm.remoteCall(scope, { method: 'POST', path: '/api/inline', body: {} }, { 'POST /api/inline': 1 }, async () => [200, { rows: [] }]))[0];
      ok('remote e2e inline: POST /api/inline reaches the page sealed (404 not_contact); in scope chat, not read', iq.status === 404 && iq.body.error?.check === 'not_contact' && await ist('chat') === 200 && await ist('read') === 403, JSON.stringify(iq));
      done_.set('POST /api/inline', 200);
    }
    // Storage (design/storage.md), sealed: the totals and the rules answer; a computer keeps its files (409 storage_keeps for a
    // free and the sweep); a route naming no contact of this page 404 not_contact.
    {
      const nope = 'did:sigelo:zNope', st = await call('GET', '/api/storage'), ru = await call('POST', '/api/storage/rules', { days: 30 }), ru0 = await call('POST', '/api/storage/rules', { days: 0, cap: 0 });
      const keeps = await Promise.all([call('POST', '/api/storage/free', { where: 'here' }), call('POST', '/api/storage/sweep', {})]);
      const nc = await Promise.all([call('GET', `/api/storage/chat?contact=${nope}`), call('POST', '/api/storage/delete', { contact: nope, where: 'here' }), call('POST', '/api/storage/keep', { contact: nope, keep: 'forever' }),
        call('POST', '/api/storage/both', { contact: nope, do: 'propose' }), call('POST', '/api/storage/again', { contact: nope, n: 1 }), call('POST', '/api/storage/again/answer', { contact: nope, n: 1, send: false })]);
      ok('remote e2e storage: the totals (can_free false on a computer) and the rules; free and sweep 409 storage_keeps; a stranger 404 for the rest',
        st.status === 200 && st.body.can_free === false && ru.body.rules?.days === 30 && ru0.status === 200 && keeps.every((x) => x.body.error?.check === 'storage_keeps') && nc.every((x) => x.status === 404),
        JSON.stringify([st, ru, keeps, nc].flat().map((x) => [x.status, x.body?.error?.check])));
      for (const x of rm.SCOPES.all) if (x.includes(' /api/storage')) done_.set(x, 200);
    }
    // The market (MARKET.md), sealed (scope all): each route reaches the page's market; PUT and DELETE by the entry's id in the path.
    {
      const jpg = Buffer.alloc(2000, 5); Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40]).copy(jpg);
      const su = await call('PUT', '/api/market/catalog', { name: 'Remote Shop', country: 'DE', currency: 'EUR' });
      const cv = await call('POST', '/api/market/assets', { cover: true, data: jpg.toString('base64') });
      const en = await call('POST', '/api/market/entries', { kind: 'offer', cat: '50201706', title: 'Coffee', price: '18.90', vat_rate: 7, unit: 'piece', cover: cv.body.cover });
      const id = String(en.body.entry?.id ?? 'none0');
      const ed = await call('PUT', `/api/market/entries/${id}`, { title: 'Coffee, 1 kg' });
      // The daily match (design/market.md §4): the cards, Check now (with an offer to match), Dismiss for good.
      const mt = [await call('GET', '/api/market/matches'), await call('POST', '/api/market/matches/scan', {}), await call('POST', '/api/market/matches/dismiss', { key: `did:sigelo:z${'A'.repeat(44)} abcd12 ${'0'.repeat(12)}` })];
      const hd = [await call('POST', '/api/market/hidden', { did: `did:sigelo:z${'A'.repeat(44)}`, entry: 'abcd12' }), await call('GET', '/api/market/hidden'), await call('DELETE', '/api/market/hidden', { did: `did:sigelo:z${'A'.repeat(44)}`, entry: 'abcd12' })];
      const reads = await Promise.all([call('GET', '/api/market/catalog'), call('GET', '/api/market/notice'), call('GET', '/api/market/taxonomy?q=coffee'), call('GET', '/api/market/requests?sent=1')]);
      const pb0 = await call('POST', '/api/market/publish', {}), ack = await call('POST', '/api/market/notice/ack', {});
      const refusals = await Promise.all([call('GET', `/api/market/assets?sha256=${'e'.repeat(64)}`), call('GET', '/api/market/search?q=zzzz'), call('POST', '/api/market/fetch', { listing: 'x' }),
        call('POST', '/api/market/request', { listing: 'x', entry: 'y' }), call('POST', '/api/market/requests/answer', { id: 'nope', answer: 'accept' })]);
      const pb1 = await call('POST', '/api/market/publish', {}), un = await call('POST', '/api/market/unpublish', {}), del = await call('DELETE', `/api/market/entries/${id}`);
      ok('remote e2e market: setup, a cover, an entry, PUT and DELETE by id, the matches (cards, Check now, Dismiss), Hidden (hide, list, undo), reads, publish (409 market_notice, then 200), unpublish; refusals by name (404 asset, 400 market_cat, 400 market_listing, 404 request)',
        su.status === 200 && cv.status === 200 && en.status === 200 && ed.status === 200 && ed.body.entry.title === 'Coffee, 1 kg' && reads.every((x) => x.status === 200) && pb0.status === 409 && pb0.body.error.check === 'market_notice'
        && ack.status === 200 && JSON.stringify(refusals.map((x) => x.status)) === '[404,400,400,400,404]' && pb1.status === 200 && un.status === 200 && del.status === 200
        && mt.every((x) => x.status === 200) && Array.isArray(mt[0].body.matches) && Array.isArray(mt[1].body.matches) && /abcd12/.test(String(mt[2].body.dismissed))
        && hd.every((x) => x.status === 200) && hd[1].body.entries?.[0]?.entry === 'abcd12' && hd[2].body.shown === true,
        JSON.stringify([su, en, ed, ...mt, ...hd, pb0, ...refusals, pb1, un, del].map((x) => [x.status, x.body])).slice(0, 900));
      for (const x of ['GET /api/market/catalog', 'GET /api/market/requests', 'GET /api/market/notice', 'GET /api/market/taxonomy', 'GET /api/market/assets', 'GET /api/market/search', 'POST /api/market/fetch', 'POST /api/market/request',
        'POST /api/market/requests/answer', 'PUT /api/market/catalog', 'POST /api/market/entries', 'PUT /api/market/entries/:id', 'DELETE /api/market/entries/:id', 'POST /api/market/assets', 'POST /api/market/publish', 'POST /api/market/unpublish', 'POST /api/market/notice/ack',
        'GET /api/market/matches', 'POST /api/market/matches/scan', 'POST /api/market/matches/dismiss', 'GET /api/market/hidden', 'POST /api/market/hidden', 'DELETE /api/market/hidden']) done_.set(x, 200);
    }
    // Orders, invoices, agreements (MARKET.md "Orders"), sealed (scope all): the lists, the payment settings and a webhook answer;
    // an order, invoice or agreement that is none → 404 by name; an order to someone not a contact → 400.
    {
      const lists = await Promise.all(['/api/market/orders', '/api/market/invoices?since=0', '/api/market/agreements', '/api/market/pay', '/api/market/webhooks'].map((x) => call('GET', x)));
      const ps = await call('PUT', '/api/market/pay', { net_days: 14 }), wh = await call('POST', '/api/market/webhooks', { url: 'http://127.0.0.1:9/hook', events: ['invoice.paid'] });
      const wd = await call('DELETE', `/api/market/webhooks/${String(wh.body.id)}`);
      const no = '0123456789abcdef', nones = await Promise.all([call('POST', `/api/market/orders/${no}/confirm`, {}), call('POST', `/api/market/orders/${no}/invoice`, {}), call('POST', `/api/market/orders/${no}/shipped`, {}),
        call('POST', `/api/market/orders/${no}/received`, {}), call('GET', '/api/market/invoices/INV-000009.xml'), call('POST', '/api/market/invoices/INV-000009/paid', { method: 'transfer', ref: 'x' }),
        call('POST', '/api/market/invoices/INV-000009/claim', { method: 'transfer', ref: 'x' }), call('POST', `/api/market/agreements/${no}/sign`, {}), call('POST', `/api/market/agreements/${no}/accept`, {}),
        call('POST', `/api/market/agreements/${no}/deliver`, { name: 'r.txt', data: 'aGk=' })]);
      const ob = await call('POST', '/api/market/orders', { contact: 'did:sigelo:zNope', lines: [{ entry: 'x', qty: 1 }] });
      ok('remote e2e deals: lists, pay settings, a webhook added and removed; an unknown order, invoice or agreement → 404; an order to no contact → 400',
        lists.every((x) => x.status === 200) && ps.status === 200 && wh.status === 200 && /^[0-9a-f]{48}$/.test(String(wh.body.secret)) && wd.status === 200 && nones.every((x) => x.status === 404) && ob.status === 400,
        JSON.stringify([lists, ps, wh, wd, nones, ob].flat().map((x) => [x.status, x.body?.error?.check])).slice(0, 900));
      for (const x of rm.SCOPES.all) if (x.includes(' /api/market/orders') || x.includes(' /api/market/invoices') || x.includes(' /api/market/agreements') || x.includes(' /api/market/pay') || x.includes(' /api/market/webhooks')) done_.set(x, 200);
    }
    // The profile (PROFILE.md), sealed (scope all): saved (My contacts: no notice), a post, reads, publish; refusals by name.
    {
      const jpg = Buffer.alloc(2000, 5); Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40]).copy(jpg);
      const av = await call('POST', '/api/profile/assets', { kind: 'avatar', data: jpg.toString('base64') });
      const sv = await call('PUT', '/api/profile', { name: 'Remote', about: 'Hello', avatar: av.body.avatar });
      const po = await call('POST', '/api/profile/story', { text: 'First post' });
      const reads = await Promise.all([call('GET', '/api/profile'), call('GET', '/api/profile/kept'), call('POST', '/api/profile/publish', {})]);
      const refusals = await Promise.all([call('GET', `/api/profile/assets?sha256=${'e'.repeat(64)}`), call('GET', '/api/profile/view?did=x'), call('POST', '/api/profile/fetch', { did: 'x', want: [] }),
        call('POST', '/api/profile/keep', { did: 'x' }), call('POST', '/api/profile/forget', { did: 'x' }), call('DELETE', '/api/profile/story?id=nope')]);
      ok('remote e2e profile: an avatar, the profile saved, a post, reads, publish; refusals by name (404 file, 400 profile_did ×4, 404 story_unknown)',
        av.status === 200 && sv.status === 200 && sv.body.profile.name === 'Remote' && po.status === 200 && reads.every((x) => x.status === 200) && JSON.stringify(refusals.map((x) => x.status)) === '[404,400,400,400,400,404]',
        JSON.stringify([av, sv, po, reads, refusals].map((x) => (Array.isArray(x) ? x.map((y) => [y.status, y.body]) : [x.status, x.body]))).slice(0, 900));
      for (const x of ['GET /api/profile', 'GET /api/profile/kept', 'GET /api/profile/assets', 'GET /api/profile/view', 'POST /api/profile/fetch', 'POST /api/profile/keep', 'POST /api/profile/forget',
        'PUT /api/profile', 'POST /api/profile/assets', 'POST /api/profile/story', 'DELETE /api/profile/story', 'POST /api/profile/publish']) done_.set(x, 200);
    }
    // A message's signed form (UI-API.md "Signed messages"), sealed: one of a group not here → 404 by name.
    {
      const sg = await call('GET', `/api/signed?group=${'0'.repeat(32)}&mid=${'0'.repeat(16)}`);
      ok('remote e2e signed: a group not here → 404 group_unknown', sg.status === 404 && sg.body?.error?.check === 'group_unknown', JSON.stringify([sg.status, sg.body]));
      done_.set('GET /api/signed', 200);
    }
    // Block, stickers, the market's codes, VAT check, order verbs and a listing's card, paid sessions and live streams, GIFs here
    // (scope all), sealed: each reached (an answer, or a refusal by name: never 403 scope or 404 route).
    {
      const no = '0123456789abcdef', s0 = '0'.repeat(32), nobody = 'did:sigelo:zNope';
      const got = await Promise.all([call('POST', '/api/block', { contact: nobody, on: true }), call('GET', '/api/stickers'), call('GET', '/api/stickers/file?id=nope1'),
        call('POST', '/api/stickers/save', { name: 'x', data: 'aGk=' }), call('POST', '/api/stickers/remove', { id: 'nope1' }), call('POST', '/api/stickers/send', { to: nobody, id: 'nope1' }),
        call('GET', '/api/gifs/status'), call('GET', '/api/gifs/local?q=cat'), call('GET', '/api/market/codes'), call('GET', '/api/market/vat-id?id=DE123456789'),
        call('POST', `/api/market/orders/${no}/requote`, {}), call('POST', `/api/market/orders/${no}/again`, {}), call('POST', `/api/market/orders/${no}/refund`, {}),
        call('POST', `/api/market/orders/${no}/refunded`, { method: 'transfer', ref: 'x' }), call('POST', `/api/market/orders/${no}/decline`, { why: 'x' }), call('POST', `/api/market/orders/${no}/withdraw`, {}), call('POST', '/api/market/listings/nope1/send', { contact: nobody }),
        call('GET', '/api/sessions'), call('GET', '/api/sessions/live'), call('POST', '/api/sessions/start', { order: no }), call('POST', '/api/sessions/used', { session: s0, call: 'x', connected_s: 1 }),
        call('POST', '/api/sessions/close', { session: s0, reason: 'done' }), call('POST', '/api/sessions/add', { session: s0 }), call('POST', '/api/sessions/let', { session: s0 }),
        call('GET', '/api/streams'), call('GET', '/api/streams/ice'), call('POST', '/api/streams/live', { order: no }), call('POST', '/api/streams/offer', { stream: s0, to: nobody, sdp: 'v=0' }),
        call('POST', '/api/streams/answer', { stream: s0, sdp: 'v=0' }), call('POST', '/api/streams/ice', { stream: s0, cands: [] }), call('POST', '/api/streams/connected', { stream: s0, on: true }),
        call('POST', '/api/streams/end', { stream: s0 }), call('POST', '/api/streams/leave', { stream: s0 }), call('POST', '/api/streams/join', { stream: s0 })]);
      const keys = ['POST /api/block', 'GET /api/stickers', 'GET /api/stickers/file', 'POST /api/stickers/save', 'POST /api/stickers/remove', 'POST /api/stickers/send', 'GET /api/gifs/status', 'GET /api/gifs/local',
        'GET /api/market/codes', 'GET /api/market/vat-id', 'POST /api/market/orders/:id/requote', 'POST /api/market/orders/:id/again', 'POST /api/market/orders/:id/refund', 'POST /api/market/orders/:id/refunded',
        'POST /api/market/orders/:id/decline', 'POST /api/market/orders/:id/withdraw', 'POST /api/market/listings/:id/send', 'GET /api/sessions', 'GET /api/sessions/live', 'POST /api/sessions/start', 'POST /api/sessions/used', 'POST /api/sessions/close', 'POST /api/sessions/add',
        'POST /api/sessions/let', 'GET /api/streams', 'GET /api/streams/ice', 'POST /api/streams/live', 'POST /api/streams/offer', 'POST /api/streams/answer', 'POST /api/streams/ice', 'POST /api/streams/connected',
        'POST /api/streams/end', 'POST /api/streams/leave', 'POST /api/streams/join'];
      const reached = got.map((x) => x.status !== 403 && !(x.status === 404 && x.body?.error?.check === 'route') && x.status !== 500);
      ok('remote e2e: block, stickers, GIFs here, the market\'s codes, VAT check, order verbs, a listing\'s card, paid sessions and live streams each reached', reached.every(Boolean),
        JSON.stringify(got.map((x, i) => [keys[i], x.status, x.body?.error?.check ?? 'ok'])));
      keys.forEach((k, i) => { if (reached[i]) done_.set(k, 200); });
    }
    const all = [...rm.SCOPES.all], missed = all.filter((x) => done_.get(x) !== 200);
    ok(`remote e2e: every route in scope all answered 200 sealed (${all.length})`, missed.length === 0, JSON.stringify(missed));
  } finally {
    await pa.close(); await pb.close(); await relay.close?.();
  }
}
// ── the pushed state's cap (apps/contact/control.mjs capState, PUSH_MAX 64 KiB): a summary past it, and the
// app pulls the whole on demand (GET /api/state?full=1 is a request, never the pushed summary)
{
  const C = await import('sigelo-contact/control.mjs' as string) as any;
  const row = (i: number) => ({ did: `did:sigelo:z${i}`, name: `c${i}`, last: { dir: 'in', text: 'x'.repeat(190), at: 1000 + i } });
  const small = { seq: 3, me: { did: 'd' }, groups: { mine: [row(1)], contacts: [row(2)] }, events: [{ n: 1 }] };
  const big = { seq: 9, me: { did: 'd' }, groups: { mine: Array.from({ length: 30 }, (_, i) => row(i)), contacts: Array.from({ length: 400 }, (_, i) => row(100 + i)) }, events: Array.from({ length: 50 }, (_, i) => ({ n: i, detail: 'y'.repeat(100) })) };
  const cut = C.capState(big);
  ok('capState: a state within 64 KiB goes as it is; past it a summary within 64 KiB: the newest 20 of each group and events, the counts, truncated',
    C.PUSH_MAX === 64 * 1024 && C.capState(small) === small && JSON.stringify(big).length > C.PUSH_MAX && JSON.stringify(cut).length <= C.PUSH_MAX && cut.truncated.kept === 20
    && cut.truncated.contacts.mine === 30 && cut.truncated.contacts.contacts === 400 && cut.truncated.events === 50 && cut.groups.contacts.length === 20 && cut.groups.contacts[0].name === 'c499'
    && cut.events.length === 20 && cut.events.at(-1).n === 49 && cut.seq === 9 && cut.me.did === 'd', JSON.stringify(cut.truncated));
  const huge = { ...big, groups: { mine: [], contacts: Array.from({ length: 50 }, (_, i) => ({ ...row(i), last: { ...row(i).last, text: 'z'.repeat(4000) } })) } };
  ok('capState: fewer kept until it fits (each contact 4 KiB: under 16 of them)', JSON.stringify(C.capState(huge)).length <= C.PUSH_MAX && C.capState(huge).truncated.kept < 16, JSON.stringify(C.capState(huge).truncated));
  // The app: the pushed summary answers GET /api/state (no request); full=1 asks the computer, whose whole answer then stands.
  const op = 'did:sigelo:zOperator', inbox: { from: string; content: unknown }[] = [], sent: any[] = [];
  const fake = { takeDevices: () => inbox.splice(0), send: async (_to: string, c: any) => { sent.push(c); inbox.push({ from: op, content: C.responseMessage({ id: c.id, status: 200, body: { ...big, seq: 10 } }) }); setTimeout(() => ctl.onEvent({ type: 'device' }), 0); } };
  const ctl = C.makeControl({ operator: op, timeout: 2000 });
  ctl.attach(fake);
  await ctl.call('GET', '/api/state');   // the lease starts with a request
  inbox.push({ from: op, content: C.eventsMessage({ seq: 11, since: 10, state: cut }) }); ctl.onEvent({ type: 'device' });
  await new Promise((r) => setTimeout(r, 20));
  const n0 = sent.length, pushed = await ctl.call('GET', '/api/state?since=10'), full = await ctl.call('GET', '/api/state?since=0&full=1'), after = await ctl.call('GET', '/api/state');
  ok('control: the pushed summary answers GET /api/state, truncated (no request); full=1 is a request; its whole answer stands until the next push',
    pushed.status === 200 && pushed.body.truncated?.kept === 20 && sent.length === n0 + 1 && full.status === 200 && full.body.truncated === undefined && full.body.groups.contacts.length === 400
    && after.body.truncated === undefined && sent.length === n0 + 1, JSON.stringify([n0, sent.length, pushed.body.truncated, full.status]));
  ctl.stop();
}

// ── quiet without a lease (2026-11: an app left open four days against a computer whose page was gone
// published 3,000 a day, the free day's cap, none delivered): an hour of the page's 2 s poll on a fake clock.
// busy(): real work the clock waits for between two timers (a real carrier's publish).
const fakeClock = (busy: () => boolean = () => false) => {
  let T = Date.now(), n = 0, q: { at: number; f: () => void; n: number; dead: boolean }[] = [];
  const settle = async () => { for (let i = 0; i < 6 || busy(); i++) await new Promise((r) => (i < 6 ? setImmediate(r) : setTimeout(r, 10))); };
  return {
    now: () => T, defer: (f: () => void) => { q.push({ at: T, f, n: n++, dead: false }); },
    after: (f: () => void, ms: number) => { const t = { at: T + ms, f, n: n++, dead: false }; q.push(t); return t; },
    cancel: (t: { dead: boolean } | null) => { if (t) t.dead = true; },
    async run(ms: number) {
      const end = T + ms;
      for (;;) {
        await settle();
        q = q.filter((t) => !t.dead).sort((a, b) => a.at - b.at || a.n - b.n);
        if (q.length === 0 || q[0]!.at > end) break;
        const t = q.shift()!; T = Math.max(T, t.at); t.f();
      }
      T = end;
    },
  };
};
const HOUR = 3600_000;
// The page as ui.js polls it: every 2 s GET /api/state, then the Agents view's GET /api/agents/workers
// (none while it is held: 403, not_connected).
const pollPage = (k: ReturnType<typeof fakeClock>, ctl: any, workers = true) => {
  let polling = false, on = true;
  const poll = async () => {
    if (polling) return;
    polling = true;
    const r = await ctl.call('GET', '/api/state?since=0');
    polling = false;
    if (r.status === 403 || r.body?.error?.check === 'not_connected') return;
    if (workers) await ctl.call('GET', '/api/agents/workers');
  };
  const tick = () => { if (!on) return; void poll(); k.after(tick, 2000); };
  tick();
  return () => { on = false; };
};
{
  const C = await import('sigelo-contact/control.mjs' as string) as any;
  const op = 'did:sigelo:zOperator', page = pollPage;
  const app = (answer: ((c: any) => object | null) | null) => {
    const k = fakeClock(), inbox: { from: string; content: unknown }[] = [], sent: any[] = [];
    let ctl: any = null;
    const car = { takeDevices: () => inbox.splice(0), send: async (_to: string, c: any, o: { expires?: number }) => {
      sent.push({ c, expires: o.expires });
      const a = answer?.(c);
      if (a) k.after(() => { inbox.push({ from: op, content: a }); ctl.onEvent({ type: 'device' }); }, 500);
      return { status: 'sent' };
    } };
    ctl = C.makeControl({ operator: op, timeout: 30_000, now: k.now, after: k.after, cancel: k.cancel, defer: k.defer });
    ctl.attach(car);
    return { k, ctl, sent, inbox };
  };
  // Nobody answers (the computer's page gone): before the fix every poll was a request, 239 in the hour.
  const gone = app(null);
  page(gone.k, gone.ctl);
  await gone.k.run(HOUR);
  const h1 = gone.sent.length;
  await gone.k.run(3 * HOUR);
  const h4 = gone.sent.length, held = await gone.ctl.call('GET', '/api/me');
  ok('control, nobody answering: an hour of the page\'s 2 s poll publishes ≤ 12 requests (the probes, backing off 15 s → 20 min), then ≤ 4 an hour; no lease',
    h1 >= 1 && h1 <= 12 && h4 - h1 <= 12 && gone.ctl.connected === false, JSON.stringify([h1, h4]));
  ok('control, nobody answering: a call between probes → 503 not_connected here (no relay message), the wait said', held.status === 503 && held.body.error.check === 'not_connected'
    && /trying again in \d+ s/.test(held.body.error.message) && gone.sent.length === h4, JSON.stringify(held));
  const t0 = Math.floor(gone.k.now() / 1000);
  ok('control: each request carries exp, and the carrier is told to drop it unsent past it (now + TTL, minutes)', C.TTL === 300
    && gone.sent.every((s: any) => Number.isSafeInteger(s.c.exp) && s.expires === s.c.exp && s.c.exp <= t0 + C.TTL), JSON.stringify(gone.sent.at(-1)));
  // The computer answers again: the next probe takes the lease, and while open one request per RENEW (5 min).
  let st = 0;
  const back = app((c) => (c.typ === 'request' ? C.responseMessage({ id: c.id, status: 200, body: { seq: ++st, me: {}, groups: {}, events: [] } }) : null));
  page(back.k, back.ctl, false);
  await back.k.run(HOUR);
  ok('control, the computer answering: the lease taken by its answer; the poll read locally, ≤ 13 requests an hour (one per RENEW)', back.ctl.connected === true && back.sent.length >= 12 && back.sent.length <= 13, String(back.sent.length));
  // The Agents view open, the computer answering (its GET /api/agents/workers each 2 s poll was a request,
  // ~1,800 an hour): the list kept KEEP_GET (30 s), asked again after a POST or a push whose seq moved.
  const asks = (x: { sent: any[] }, p: string) => x.sent.filter((s: any) => s.c.typ === 'request' && s.c.path.startsWith(p)).length;
  const live = app((c) => (c.typ !== 'request' ? null : C.responseMessage({ id: c.id, status: 200, body: c.path.startsWith('/api/state') ? { seq: 7, me: {}, groups: {}, events: [] } : c.path.startsWith('/api/agents/workers') ? { keeper: true, workers: [] } : {} })));
  page(live.k, live.ctl);
  await live.k.run(HOUR);
  const perHour = live.sent.length, w1 = asks(live, '/api/agents/workers');
  live.inbox.push({ from: op, content: C.eventsMessage({ seq: 8, since: 7, state: { seq: 8, me: {}, groups: {}, events: [] }, exp: Math.floor(live.k.now() / 1000) + C.TTL }) });
  live.ctl.onEvent({ type: 'device' });
  await live.k.run(3000);
  const w2 = asks(live, '/api/agents/workers');
  const renamed = live.ctl.call('POST', '/api/agents/rename', { worker: 1, name: 'x' });
  await live.k.run(3000);
  await renamed;
  const w3 = asks(live, '/api/agents/workers');
  ok('control, the Agents view open, the computer answering: ≤ 150 requests an hour (the list every 30 s, the 5-min renewals); a push whose seq moved, and a POST, ask the list again at once',
    perHour <= 150 && w1 >= 100 && w1 <= 125 && asks(live, '/api/state') <= 13 && w2 === w1 + 1 && w3 === w2 + 1, JSON.stringify({ perHour, w1, w2, w3 }));
  // Refused words (never confirmed on the computer): answered, but no lease: backed off as nobody answering.
  const words = app((c) => C.responseMessage({ id: c.id, status: 403, body: { error: { check: 'words', message: 'not confirmed' } } }));
  page(words.k, words.ctl);
  await words.k.run(HOUR);
  ok('control, its words never confirmed: 403 words opens no lease; ≤ 12 requests in the hour', words.sent.length >= 1 && words.sent.length <= 12 && words.ctl.connected === false, String(words.sent.length));
  // A pushed state past its exp (kept at the relay while the app was away) is not taken.
  const late = app(null);
  late.inbox.push({ from: op, content: C.eventsMessage({ seq: 5, since: 0, state: { seq: 5 }, exp: Math.floor(late.k.now() / 1000) - 1 }) });
  late.ctl.onEvent({ type: 'device' });
  await late.k.run(1000);
  ok('control: an events message past its exp is dropped unread', late.ctl.state === null);
  for (const x of [gone, back, live, words, late]) x.ctl.stop();

  // The computer's side: pushes to a control that stopped reading go only while the lease its last
  // request opened runs (10 minutes, ≤ 1 a second), then none; a request past its exp opens none.
  const { relayControls } = await import('./sigelo-agent-control.ts');
  const k = fakeClock(), did = 'did:sigelo:zControl', out: { to: string; c: any; expires?: number }[] = [];
  let seq = 0;
  const controls: Record<string, any> = { phone: { relay: true, scope: 'read', created: 0, last_used: null, did, nonce: null, exp: null, words: 'a b c d', confirmed: true } };
  const R = await relayControls({
    carrier: { relay: 'relay.test', invite: async () => { throw new Error('no'); }, cancelInvite: async () => ({}), answeredBy: () => null, contacts: () => ({ contacts: [] }),
      send: async (to: string, c: object, o: { expires?: number }) => { out.push({ to, c, expires: o.expires }); return { status: 'sent' }; }, forget: async () => ({}) },
    controls, save: () => {}, routes: { 'GET /api/state': true }, dispatch: async () => [200, { seq: ++seq, now: 0, me: {}, pending: { invites: [] }, changed: seq }],
    serial: (f) => f(), seatElsewhere: () => null, lib: { DEVICE_LABEL: 'sigelo-device/1', DEVICE_SEND: Symbol('x'), DEFAULT_RELAY: 'relay.test' }, nonceOf: () => 'n', note: () => {},
    now: k.now, after: k.after, cancel: k.cancel as (t: unknown) => void,
  });
  const nowS = () => Math.floor(k.now() / 1000), rq = (exp: number) => ({ from: did, content: C.requestMessage({ id: '0123456789abcdef', method: 'GET', path: '/api/state', exp }) });
  await R.handle([rq(nowS() - 1)]);
  const tick = () => { R.changed(); k.after(tick, 1000); };
  tick();
  await k.run(120_000);
  ok('computer: a request past its exp → no answer, no lease, nothing pushed', out.length === 0, String(out.length));
  await R.handle([rq(nowS() + C.TTL)]);
  await k.run(HOUR);
  const answers = out.filter((x) => x.c.typ === 'response').length, pushes = out.filter((x) => x.c.typ === 'events'), lastAt = pushes.at(-1)?.c.exp - C.TTL;
  ok('computer: a control that stopped reading after one request: one answer, then pushes only within its lease (≤ 600, the state changing every second), none after; each with exp',
    answers === 1 && pushes.length > 0 && pushes.length <= C.LEASE && lastAt - (nowS() - 3600) <= C.LEASE + 2 && out.every((x) => x.expires === x.c.exp && Number.isSafeInteger(x.c.exp)), JSON.stringify([answers, pushes.length]));
  const n = out.length;
  await k.run(HOUR);
  ok('computer: its lease over, the next hour publishes nothing to it', out.length === n, String(out.length - n));
  R.stop();
}

// ── over the relay (UI-API.md "Remote"): a control identity, SIGELO:CTL:, request/response/events
if (!hasRelay()) console.log(`SKIP remote over the relay: ${NO_RELAY}`);
else {
  const { writeFileSync, unlinkSync } = await import('node:fs');
  const hexToBytes = (h: string): Uint8Array => new Uint8Array(Buffer.from(h, 'hex'));
  const C = await import('sigelo-contact/control.mjs' as string) as any, L = await import('sigelo-contact/carrier.mjs' as string) as any;
  const { did: didOf, canonicalize } = await import('sigelo');
  mkdirSync(join(H, 'r3'), { recursive: true });
  const relay = await startTestRelay(join(H, 'r3')), carrier = { relay: 'relay.test', endpoints: relay.endpoints };
  const Pd = dir('p3'), op = join(Pd, 'me.local.json');
  const T3 = (pg: { token: string }) => ({ 'X-Sigelo-Token': pg.token });
  const until = async <V>(f: () => Promise<V | undefined> | V | undefined, ms = 15000): Promise<V | undefined> => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > e) return v; await new Promise((s) => setTimeout(s, 100)); } };
  const apps: { car: any; ctl: any }[] = [];
  // The app's side, as apps/web/shell.mjs does it: a new control identity, the code accepted, the client.
  const app = async (line: string, tag: string, timeout = 15000) => {
    const t = C.readControlText(line), idf = C.newControlIdentity(), file = join(Pd, `control-${tag}.local.json`);
    writeFileSync(file, JSON.stringify(idf), { mode: 0o600 });
    const bundle = { v: 'sigelo/0', typ: 'bundle', genesis: idf.genesis, rotations: [], bindings: [], attestations: [], issuers: [] };
    let ctl: any = null;
    // sentAt: when each of its messages was taken by the relay (its PUBACK), while a test listens (the rate cap's arrivals).
    const tap: { sentAt: number[] | null } = { sentAt: null };
    const car = new L.Carrier({ identity: () => ({ secret: hexToBytes(idf.secret), bundle }), ...L.pathsFor(file), ...carrier, onEvent: (e: { type: string }) => { if (e.type === 'sent') tap.sentAt?.push(Date.now()); ctl?.onEvent(e); } });
    const r = await car.accept(t.code, { relay: t.relay ?? undefined, name: 'computer', wait: 15 });
    const opDid = r.contact?.did as string;
    ctl = C.makeControl({ operator: opDid, timeout });
    await car.start(); ctl.attach(car);
    let sent = 0, flying = 0;
    const send = car.send.bind(car);
    car.send = async (...a: unknown[]) => { sent++; flying++; try { return await send(...a); } finally { flying--; } };
    const x = { car, ctl, tap, did: didOf(idf.genesis), words: car.contacts().contacts.find((c: { did: string }) => c.did === opDid)?.fingerprint as string, status: r.status, get sent() { return sent; }, get flying() { return flying; },
      // A client of its own on the same carrier (a fake clock's hooks): the one before stopped.
      use(extra: object) { ctl.stop(); ctl = x.ctl = C.makeControl({ operator: opDid, timeout, ...extra }); ctl.attach(car); return ctl; } };
    apps.push(x);
    return x;
  };
  let pr = await ui.startUi({ identity: op, agents: join(Pd, 'agents'), carrier, remote: { relay: true, name: 'phone', scope: 'read' } });
  try {
    const line = pr.relay.line ?? '';
    ok('relay: ui --remote --relay prints SIGELO:CTL:<short code>:<HOST> (8 characters, 12 with a relay tag; ≤ 60 characters), no LAN listener', /^SIGELO:CTL:[0-9A-Z]{4}-[0-9A-Z]{4}(-[0-9A-Z]{4})?:RELAY\.TEST$/.test(line) && line.length <= 60 && pr.remote === null, line);
    const pend = JSON.parse((await http(pr.port, 'GET', '/api/state', T3(pr))).body);
    ok('relay: the control\'s code waiting is not among the page\'s invites', !JSON.stringify(pend.pending.invites).includes('control:'));
    const a = await app(line, 'phone');
    const p = await until(() => Promise.race([pr.relay.paired(), new Promise<undefined>((r) => setTimeout(() => r(undefined), 15000))]));
    ok('relay: the app pairs by the code; the computer sees the same four words', a.status === 'connected' && p?.name === 'phone' && typeof p.words === 'string' && p.words.split(' ').length === 4 && p.words === a.words, JSON.stringify([p, a.words]));
    const kept = uiJson2(Pd).controls['phone'];
    ok('relay: ui.json controls{phone}: relay, scope read, the control DID, no key, not confirmed', kept?.relay === true && kept.scope === 'read' && kept.did === a.did && kept.key === undefined && kept.confirmed === false, JSON.stringify(kept));
    const early = await a.ctl.call('GET', '/api/me');
    ok('relay: before the words are confirmed on the computer → 403 words', early.status === 403 && early.body.error.check === 'words', JSON.stringify(early));
    // The computer's page: the Controls card lists it with its four words; Confirm there = the terminal's y.
    const W3 = { ...T3(pr), Origin: `http://127.0.0.1:${pr.port}`, 'Content-Type': 'application/json' };
    const pc = JSON.parse((await http(pr.port, 'GET', '/api/controls', T3(pr))).body), sentC = a.sent, overRelay = await a.ctl.call('GET', '/api/controls');
    ok('relay: the computer\'s page lists the control waiting for its words (GET /api/controls: name, scope, the four words); over the relay that route is refused at once (403, no relay message)',
      JSON.stringify(pc.pending) === JSON.stringify([{ name: 'phone', scope: 'read', words: p?.words }]) && overRelay.status === 403 && a.sent === sentC, JSON.stringify([pc, overRelay]));
    const cf = await http(pr.port, 'POST', '/api/controls/confirm', W3, JSON.stringify({ name: 'phone', match: true }));
    const cf2 = await http(pr.port, 'POST', '/api/controls/confirm', W3, JSON.stringify({ name: 'phone', match: false }));
    ok('relay: Confirm on the page → confirmed (ui.json), nothing pending; a second answer → 404 control_unknown (the first stands)', cf.status === 200 && JSON.parse(cf.body).confirmed === true
      && uiJson2(Pd).controls['phone']?.confirmed === true && JSON.parse((await http(pr.port, 'GET', '/api/controls', T3(pr))).body).pending.length === 0 && cf2.status === 404, cf.body + cf2.body);
    ok('relay: /api/controls* in no remote scope (never answered over the LAN or the relay)', ![...rm.SCOPES.all].some((x) => x.includes('/api/controls')));
    // 403 words opened no lease: until the next probe (PROBE_MIN after it) the app says not_connected, unsent.
    const sentW = a.sent, wait = await a.ctl.call('GET', '/api/me');
    ok('relay: after 403 words, no lease: the next call → 503 not_connected here, no relay message', wait.status === 503 && wait.body.error.check === 'not_connected' && a.sent === sentW, JSON.stringify(wait));
    const me = (await until(async () => { const r = await a.ctl.call('GET', '/api/me'); return r.body?.error?.check === 'not_connected' ? undefined : r; }, (C.PROBE_MIN + 5) * 1000))!;
    const localMe = JSON.parse((await http(pr.port, 'GET', '/api/me', T3(pr))).body);
    ok('relay: confirmed: GET /api/me over the relay → the local answer (JCS: the same value)', me.status === 200 && canonicalize(me.body) === canonicalize(localMe), JSON.stringify(me).slice(0, 200));
    const st = await a.ctl.call('GET', '/api/state');
    ok('relay: GET /api/state → 200; the control\'s own contact is not in the page (groups, contactOf)', st.status === 200 && !JSON.stringify(st.body.groups).includes(a.did)
      && JSON.parse((await http(pr.port, 'GET', `/api/messages?contact=${encodeURIComponent(a.did)}`, T3(pr))).body).error?.check === 'not_contact', JSON.stringify(st.body.groups));
    const sc = await a.ctl.call('POST', '/api/send', { to: 'did:sigelo:zNope', text: 'x' }), dv = await a.ctl.call('GET', '/api/devices');
    ok('relay: scope read: POST /api/send → 403 scope; GET /api/devices → 403 remote (never remote)', sc.status === 403 && sc.body.error.check === 'scope' && dv.status === 403 && dv.body.error.check === 'remote', JSON.stringify([sc, dv]));
    // Events: pushed on change, read without a relay message, the same since.
    const seq0 = st.body.seq as number;
    let pushed = 0;
    a.ctl.onChange(() => { pushed++; });
    const sent0 = a.sent;
    const inv = JSON.parse((await http(pr.port, 'POST', '/api/invite', { ...T3(pr), Origin: `http://127.0.0.1:${pr.port}`, 'Content-Type': 'application/json' }, JSON.stringify({ name: 'carol' }))).body);
    await until(() => (pushed > 0 ? true : undefined), 10000);
    const st2 = await a.ctl.call('GET', `/api/state?since=${seq0}`);
    ok('relay: a change on the computer (an invite made there) → events pushed; GET /api/state answered from them, no relay message', pushed > 0 && st2.status === 200
      && st2.body.pending.invites.some((x: { name: string }) => x.name === 'carol') && a.sent === sent0, JSON.stringify([pushed, a.sent, sent0, inv.name]));
    const carolR = st2.body.pending.invites.find((x: { name: string }) => x.name === 'carol'), carolL = JSON.parse((await http(pr.port, 'GET', '/api/state', T3(pr))).body).pending.invites.find((x: { name: string }) => x.name === 'carol');
    ok('relay: scope read: the pushed state names the invite but not its codes (no short, no long code); the page itself has both (review 2026-10-28, MEDIUM 8)', carolR !== undefined && carolR.code === undefined && carolR.short === undefined
      && typeof carolL?.code === 'string' && typeof carolL?.short === 'string', JSON.stringify([carolR, carolL]));
    // A slow host may push the invite's change in two events; wait for the pushes to settle, then watch a quiet window.
    let settled = pushed;
    for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 1000)); if (pushed === settled) break; settled = pushed; }
    await new Promise((r) => setTimeout(r, 2500));
    ok('relay: nothing changed → nothing pushed (no polling either way)', pushed === settled && a.sent === sent0, String([pushed, settled]));
    // chat and all, each its own control
    const issue = async (name: string, scope: 'chat' | 'all') => {
      const r = await pr.relay.issue(name, scope), x = await app(r!.line, name);
      const q = await Promise.race([pr.relay.paired(), new Promise<undefined>((s) => setTimeout(() => s(undefined), 15000))]);
      await pr.relay.confirm(name, q?.words === x.words);
      return x;
    };
    const chat = await issue('tab', 'chat'), all = await issue('desk', 'all');
    const c1 = await chat.ctl.call('POST', '/api/send', { to: 'did:sigelo:zNope', text: 'x' }), c2 = await chat.ctl.call('POST', '/api/forget', { contact: 'did:sigelo:zNope' });
    const a1 = await all.ctl.call('POST', '/api/forget', { contact: 'did:sigelo:zNope' }), a2 = await all.ctl.call('GET', '/api/agents'), a3 = await all.ctl.call('POST', '/api/devices/add', { name: 'x' });
    ok('relay: scope chat: send in scope (404 not_contact), forget outside (403 scope)', c1.status === 404 && c1.body.error.check === 'not_contact' && c2.status === 403 && c2.body.error.check === 'scope', JSON.stringify([c1, c2]));
    ok('relay: scope all: forget in scope (404 not_contact), agents 200; devices/add still 403 remote', a1.status === 404 && a2.status === 200 && a3.status === 403 && a3.body.error.check === 'remote', JSON.stringify([a1.status, a2.status, a3]));
    const cinv = await chat.ctl.call('POST', '/api/invite', { name: 'dave' });
    ok('relay: scope chat: POST /api/invite over the relay → 200, a short code', cinv.status === 200 && typeof cinv.body.short === 'string', JSON.stringify(cinv).slice(0, 200));
    // Wrong words: the computer says no → the control is forgotten, its requests unanswered.
    const bad = await (async () => {
      const r = await pr.relay.issue('bad', 'all'), x = await app(r!.line, 'bad'); await pr.relay.paired();
      await http(pr.port, 'POST', '/api/controls/confirm', W3, JSON.stringify({ name: 'bad', match: false })); return x;
    })();
    const bq = await bad.ctl.call('GET', '/api/me');
    ok('relay: words refused on the computer\'s page (Refuse) → the control forgotten (not in ui.json), its request never answered 200', bq.status !== 200 && uiJson2(Pd).controls['bad'] === undefined, JSON.stringify(bq));
    // Review 2026-10-28 (LOW): a code made again withdraws the one before; answering the old one pairs nothing.
    const old = await pr.relay.issue('re', 'chat'), fresh = await pr.relay.issue('re', 'chat');
    // Its short code is cancelled at the relay too now (DELETE /park): the old code's accept is park_unknown, or pairs nothing.
    const late = await app(old!.line, 're-old', 4000).catch((e: { check?: string }) => ({ status: e.check ?? 'refused', did: 'did:sigelo:zNone' }));
    const held = (): string => { try { return readFileSync(op.replace(/\.json$/, '.contacts.json'), 'utf8'); } catch { return ''; } };
    await new Promise((r) => setTimeout(r, 3000));
    ok('relay: a control\'s code made again: the first code pairs nobody on the computer (no hidden, unconfirmed contact); the new one stands', fresh !== null && fresh.line !== old!.line && late.status !== 'connected'
      && !held().includes(late.did) && uiJson2(Pd).controls['re']?.did === null, JSON.stringify([late.status, uiJson2(Pd).controls['re']]));
    // Seat elsewhere: the list names another device the seat.
    const lp = op.replace(/\.json$/, '.devices.json'), t0 = Math.floor(Date.now() / 1000);
    writeFileSync(lp, JSON.stringify({ v: 'sigelo-devices/1', operator: 'did:sigelo:zOp', seq: 1, iat: t0, devices: [{ name: 'other', worker: 0, did: 'did:sigelo:zOther', rank: 'full', added: t0, by: 'did:sigelo:zOp' }], seat: { holder: 'did:sigelo:zOther', epoch: 1, iat: t0 }, sig: 'x' }), { mode: 0o600 });
    const se = await all.ctl.call('GET', '/api/me'), se2 = await chat.ctl.call('POST', '/api/send', { to: 'did:sigelo:zNope', text: 'x' });
    unlinkSync(lp);
    ok('relay: the seat elsewhere → 409 seat_elsewhere naming the holder (the app shows the banner)', se.status === 409 && se.body.error.check === 'seat_elsewhere' && se.body.error.message.includes('other') && se2.status === 409, JSON.stringify([se, se2]));
    // The rate cap: a burst of 10, then one 429 told, the rest dropped.
    // The 409 above opened no lease: the next probe (PROBE_MIN later) takes it again, then the burst.
    await until(async () => ((await all.ctl.call('GET', '/api/me')).status === 200 ? true : undefined), (C.PROBE_MIN + 5) * 1000);
    await new Promise((r) => setTimeout(r, 2000));   // its token back in the bucket
    // The computer's carrier state and its lock, watched (inotify: any folder, tmpfs or a disk): what each request costs there.
    const { watch } = await import('node:fs'), sp = L.pathsFor(op).state.split('/').pop() as string, fsAt: { t: number; f: string }[] = [];
    const w = watch(Pd, (_ev, f) => { if (f === sp || f === `${sp}.lock`) fsAt.push({ t: Date.now(), f }); });
    all.tap.sentAt = [];
    const many = await Promise.all(Array.from({ length: 14 }, () => all.ctl.call('GET', '/api/me')));
    w.close();
    const at = all.tap.sentAt.slice(0, 14); all.tap.sentAt = null;
    // The cap counts at arrival (sigelo-agent-control.ts split), and the 14 arrive one by one: the app's carrier keeps one
    // message in flight (carrier.mjs #publish), each sent when the relay took the one before. What the bucket allows is
    // what it answers, whatever the speed of this machine: BURST, plus RATE a second over the arrivals' spread.
    let clock = 0, allowed = 0; const sim = C.bucket({ now: () => clock });
    for (const t of at) { clock = t; if (sim.take()) allowed++; else break; }
    const n200 = many.filter((r) => r.status === 200).length, n429 = many.filter((r) => r.status === 429).length, spread = at.length === 14 ? at[13]! - at[0]! : NaN;
    ok('relay: rate cap: of 14 at once, the burst and the refill over their arrivals answered (± 1), one 429 rate, the rest dropped (no answer)',
      at.length === 14 && n200 >= C.BURST - 1 && Math.abs(n200 - allowed) <= 1 && n429 === 1 && many.find((r) => r.status === 429)?.body.error.check === 'rate'
      && many.every((r) => [200, 429, 504].includes(r.status)), JSON.stringify({ statuses: many.map((r) => r.status), allowed, spread_ms: spread, per_request_ms: Math.round(spread / 13) }));
    // Per request at the computer (between the first arrival and the last): 2 state writes (the request received, its device
    // message taken; each synced to the disk) and about 14 locks (each reads the whole state); at most 3 and 18. A state written
    // at every lock (fixed before: saveState skips an unchanged text), or new per-request work, shows here on any folder.
    const inWin = fsAt.filter((x) => x.t >= at[0]! && x.t <= at[13]!), writes = inWin.filter((x) => x.f === sp).length / 13, locks = inWin.filter((x) => x.f !== sp).length / 2 / 13;
    ok('relay: rate cap: each request costs the computer at most 3 state writes and 18 locks (inotify on its folder)', at.length === 14 && writes <= 3 && locks <= 18 && locks >= 1,
      JSON.stringify({ writes: writes.toFixed(2), locks: locks.toFixed(2) }));
    // Several computers in a profile: control pair --operator <did> (the app profile's operator, the GTK phone app): a computer whose
    // page is another identity refused other_operator after the code, nothing kept; the profile's own → paired, its original DID said.
    const { spawn } = await import('node:child_process'), { existsSync } = await import('node:fs');
    const cliPair = (line: string, operator: string, file: string) => new Promise<{ status: number | null; o: string; e: string }>((res) => {
      const c = spawn('node', [CLI, 'control', 'pair', line, '--operator', operator], { env: { ...env, SIGELO_RELAY_ENDPOINTS: JSON.stringify(relay.endpoints), SIGELO_RELAY_REGISTRY: 'off', SIGELO_CONTROL: file }, stdio: ['ignore', 'pipe', 'pipe'] });
      let o = '', e = ''; c.stdout.on('data', (d: Buffer) => { o += d; }); c.stderr.on('data', (d: Buffer) => { e += d; });
      c.on('close', (status) => res({ status, o, e }));
    });
    const opDid = localMe.original as string, stranger = didOf(C.newControlIdentity().genesis);
    const n1 = await pr.relay.issue('cli-no', 'read'), f1 = join(Pd, 'cli-no.control.json');
    const no = await cliPair(n1!.line, stranger, f1);
    ok('control pair --operator another DID: the computer answered, then refused other_operator (exit 1), no control file kept, its contact forgotten', no.status === 1 && /other_operator/.test(no.e) && /answer no to its four words/.test(no.e) && !existsSync(f1)
      && !existsSync(f1.replace(/\.json$/, '.contacts.json')), JSON.stringify(no).slice(0, 400));
    const n2 = await pr.relay.issue('cli-yes', 'read'), f2 = join(Pd, 'cli-yes.control.json');
    const yes = await cliPair(n2!.line, opDid, f2);
    let yj: { operator?: string; original?: string; words?: string } = {};
    try { yj = JSON.parse(yes.o); } catch {}
    ok('control pair --operator the operator\'s DID: paired (exit 0), prints {operator, original, words}, the file kept', yes.status === 0 && yj.original === opDid && typeof yj.words === 'string' && existsSync(f2), JSON.stringify(yes).slice(0, 400));
    const notDid = spawnSync('node', [CLI, 'control', 'pair', n2!.line, '--operator', 'nope'], { env: { ...env, SIGELO_CONTROL: join(Pd, 'x.json') }, encoding: 'utf8' });
    ok('control pair --operator not a DID → exit 2', notDid.status === 2, notDid.stderr);
    // Revoke: the contact forgotten; the app's requests go unanswered.
    const rv = await pr.relay.revoke('phone');
    const after = await a.ctl.call('POST', '/api/sync');  // 15 s: nobody answers
    ok('relay: revoke → forgotten here (ui.json, the contact), further requests never answered 200', rv && uiJson2(Pd).controls['phone'] === undefined && after.status !== 200, JSON.stringify(after));
    const lc = ui.listControls(op);
    ok('ui --controls: relay controls marked (paired, confirmed), never a key', lc.some((x) => x.name === 'tab' && x.relay?.paired === true && x.relay.confirmed === true) && !JSON.stringify(lc).includes('"key"'), JSON.stringify(lc));
    // Restarted: a paired control still answers (no flag needed), the CLI revokes it while the page is down.
    await pr.close();
    pr = await ui.startUi({ identity: op, agents: join(Pd, 'agents'), carrier });
    const again = await chat.ctl.call('GET', '/api/me');
    ok('relay: the page restarted without --relay: a paired control still answers', again.status === 200, JSON.stringify(again));
    await pr.close();
    const gone = await ui.revokeControl(op, 'tab', carrier);
    pr = await ui.startUi({ identity: op, agents: join(Pd, 'agents'), carrier });
    const revoked = await chat.ctl.call('GET', '/api/me');
    ok('relay: ui --revoke-control tab (page stopped): forgotten; restarted, its requests unanswered', gone && revoked.status !== 200 && uiJson2(Pd).controls['tab'] === undefined, JSON.stringify(revoked));
    // The four-day runaway, over the relay: a confirmed control, the computer's page then gone, an hour of
    // the page's poll (fake clock; the carrier real). Before the fix each poll was a request: 239 in the hour.
    // (desk, paired and confirmed above: one more short code would pass the relay's 10 an hour.)
    const qx = all, qk = fakeClock(() => qx.flying > 0);
    qx.use({ timeout: 30_000, now: qk.now, after: qk.after, cancel: qk.cancel });
    const first = await qx.ctl.call('GET', '/api/me');
    await pr.close();
    const stored = (): number => { try { return (relay as any).db.raw.prepare('SELECT count(*) AS n FROM messages').get().n as number; } catch { return -1; } };
    const s0 = qx.sent, m0 = stored();
    const quit = pollPage(qk, qx.ctl);
    await qk.run(HOUR);
    quit();
    const s1 = qx.sent - s0, m1 = stored() - m0;
    ok('relay: a control whose computer\'s page is gone: an hour of its page\'s poll publishes ≤ 12 requests (probes, backing off), each stored at the relay; then "not connected" shown, unsent',
      first.status === 200 && s1 >= 1 && s1 <= 12 && (m0 < 0 || m1 <= s1) && qx.ctl.connected === false && (await qx.ctl.call('GET', '/api/state')).body?.error?.check === 'not_connected' && qx.sent - s0 === s1,
      JSON.stringify({ first: first.status, sent: s1, stored: m0 < 0 ? 'n/a' : m1 }));
    pr = await ui.startUi({ identity: op, agents: join(Pd, 'agents'), carrier });
  } finally {
    for (const x of apps) { x.ctl.stop(); await x.car.stop(); }
    await pr.close(); await relay.close?.();
  }
}
// ── sizes over the relay (UI-API.md "Remote"): a request is one relay message, whose cap is the smaller of the sender's
// and the reader's tier (relay/allowance.mjs maxMessage: free 512 KiB, Pro 1 MiB). The sender is the app's control identity,
// never attested, so never pooled: free. A Pro computer does not raise it; past 1 MiB the envelope itself refuses (envelope.mjs MAX_ENVELOPE).
if (!hasRelay()) console.log(`SKIP remote sizes over the relay: ${NO_RELAY}`);
else {
  const { writeFileSync } = await import('node:fs');
  const { attest, keygen } = await import('sigelo');
  const C = await import('sigelo-contact/control.mjs' as string) as any, L = await import('sigelo-contact/carrier.mjs' as string) as any;
  const VENDOR = keygen({ seed: new Uint8Array(32).fill(7), recovery: 'sha256:' + '0'.repeat(64), created: '1970-01-01T00:00:00Z', nonce: new Uint8Array(16) });
  mkdirSync(join(H, 'r4'), { recursive: true });
  const relay = await startTestRelay(join(H, 'r4'), 'relay.test', VENDOR.did), carrier = { relay: 'relay.test', endpoints: relay.endpoints };
  const KiB = 1024, sizes = { '300 KiB': 300 * KiB, '700 KiB': 700 * KiB, '1.1 MiB': 1126 * KiB };
  // One picture as large as asked: the computer's own answer (400 picture, past 64 KiB) proves the request arrived.
  const big = (n: number) => ({ of: 'me', type: 'image/jpeg', data: 'A'.repeat(n) });
  const seen: Record<string, Record<string, { status: number; check?: string; message?: string }>> = {};
  for (const tier of ['free', 'pro'] as const) {
    const Pd = dir(`p4-${tier}`), op = join(Pd, 'me.local.json');
    let pr = await ui.startUi({ identity: op, agents: join(Pd, 'agents'), carrier, remote: { relay: true, name: 'phone', scope: 'all' } });
    const idf = C.newControlIdentity(), file = join(Pd, 'control.local.json');
    writeFileSync(file, JSON.stringify(idf), { mode: 0o600 });
    const bundle = { v: 'sigelo/0', typ: 'bundle', genesis: idf.genesis, rotations: [], bindings: [], attestations: [], issuers: [] };
    let ctl: any = null;
    const car = new L.Carrier({ identity: () => ({ secret: new Uint8Array(Buffer.from(idf.secret, 'hex')), bundle }), ...L.pathsFor(file), ...carrier, onEvent: (e: unknown) => ctl?.onEvent(e) });
    try {
      const t = C.readControlText(pr.relay.line ?? ''), r = await car.accept(t.code, { relay: t.relay ?? undefined, name: 'computer', wait: 15 });
      await car.start();
      // A fresh client per call: a refused send ends the lease, and the next would wait for the probe (PROBE_MIN).
      const fresh = () => { ctl?.stop(); ctl = C.makeControl({ operator: r.contact.did, timeout: 15000 }); ctl.attach(car); return ctl; };
      await pr.relay.paired(); await pr.relay.confirm('phone', true);
      const me = await fresh().call('GET', '/api/me');
      if (tier === 'pro') {
        // A licence for the operator (as the vendor issues one), taken at the page's next login.
        const t4 = Math.floor(Date.now() / 1000);
        const lic = { attestation: attest({ secret: VENDOR.secret, iss: VENDOR.did, sub: me.body.original ?? me.body.did, iat: t4 - 60, exp: t4 + 365 * 86400, ctx: 'sigelo-relay', admission: 'payment',
          claims: { tier: 'pro', storage_mb: 1024, msgs_day: 50000, retention_days: 90, groups: 3 } }), issuer: VENDOR.genesis, rotations: [] };
        await fetch(`${relay.endpoints['relay.test']!.http}/licence`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lic) });
        await pr.close();
        pr = await ui.startUi({ identity: op, agents: join(Pd, 'agents'), carrier });
      }
      let st: any;
      // The page's tier is the relay's word at its last login: asked until it says the tier wanted (Pro: after the new login).
      for (let i = 0; i < 30 && !(st?.status === 200 && st.body?.me?.tier === tier); i++) { if (i) await new Promise((w) => setTimeout(w, 1000)); st = await fresh().call('GET', '/api/state?full=1'); }
      seen[tier] = { tier: { status: st?.status, check: st?.body?.me?.tier } };
      for (const [k, n] of Object.entries(sizes)) {
        const x = await fresh().call('POST', '/api/picture', big(n));
        seen[tier]![k] = { status: x.status, check: x.body?.error?.check, message: String(x.body?.error?.message ?? '').slice(0, 120) };
      }
    } finally { ctl?.stop(); await car.stop(); await pr.close(); }
  }
  const arrived = (x?: { status: number; check?: string }) => x?.status === 400 && x.check === 'picture';
  const refused = (x: { status: number; check?: string; message?: string } | undefined, why: string) => x?.status === 502 && x.check === 'remote' && String(x.message).includes(why);
  ok('remote sizes over the relay, free computer: a 300 KiB request arrives (the computer answers it); 1.1 MiB is refused unsent (message_too_large, 502 remote)',
    seen['free']?.['tier']?.check === 'free' && arrived(seen['free']?.['300 KiB']) && refused(seen['free']?.['1.1 MiB'], 'message_too_large'), JSON.stringify(seen['free']));
  ok('remote sizes over the relay, Pro computer: 300 KiB arrives; 700 KiB refused too_large (the control identity is free: 512 KiB, Pro does not raise it); 1.1 MiB refused unsent',
    seen['pro']?.['tier']?.check === 'pro' && arrived(seen['pro']?.['300 KiB']) && refused(seen['pro']?.['700 KiB'], 'too_large') && refused(seen['pro']?.['1.1 MiB'], 'message_too_large'), JSON.stringify(seen['pro']));
  await relay.close?.();
}
rmSync(H, { recursive: true, force: true });
done(import.meta.filename);
