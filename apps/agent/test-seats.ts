// SPDX-License-Identifier: AGPL-3.0-only
// Agent seats end to end (CLUSTER.md "One DID on several nodes", design/agent-seats.md): HOMEs as machines, one loopback relay in
// this process. A worker enrolled --cluster (--here on node-a, where the operator runs it) and a plain one; the plain one's device verbs
// refuse cluster_off; --keep and vault refuse on a cluster. seat init makes node-a the seat; node-b is added FULL online (the words
// and "type FULL" on a pty), node-c SAFE; node-b holds the worker's key and the cluster keeper, never the operator's. A contact (carl)
// pairs with the worker at the seat. A standby's `send` goes through the seat (it sends as the worker; carl gets it from the worker);
// with hooks on node-b, a message from the operator's side fires node-b's hook once and never the seat's; node-b takes the seat
// (asked, answered at node-a's device sync). A FULL code scanned on a machine whose worker file holds another identity: device_exists.
// The terminal is a pty (python3); without python3 the FULL steps SKIP.
//   node test-seats.ts   → ALL PASS test-seats.ts (n ok)
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newRoot } from 'sigelo/dist/keys.js';
import { CLI, done, hasRelay, NO_RELAY, ok, startTestRelay } from './test-helpers.ts';

if (!hasRelay()) {
  console.log(`SKIP agent seats: ${NO_RELAY}`);
  done(import.meta.filename);
}
const python = spawnSync('python3', ['-c', 'import pty'], { encoding: 'utf8' }).status === 0;
const D = mkdtempSync(join(tmpdir(), 'sigelo-seats-'));
const relay = await startTestRelay(D, 'relay.test');
const env = (home: string): Record<string, string> => ({ PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: home, SIGELO_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: JSON.stringify(relay.endpoints) });
type Run = { status: number | null; stdout: string; stderr: string };
const cli = (home: string, args: string[], o: { input?: string; env?: Record<string, string> } = {}) => new Promise<Run>((resolve) => {
  const c = spawn('node', [CLI, ...args], { env: { ...env(home), ...o.env }, cwd: home, detached: true });
  let stdout = '', stderr = '';
  c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
  c.on('close', (status) => resolve({ status, stdout, stderr }));
  c.stdin.end(o.input ?? '');
});
const DRIVER = join(D, 'pty-driver.py');
writeFileSync(DRIVER, `import json, os, pty, re, sys, select, time
steps = json.loads(sys.argv[1]); argv = sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
buf = b''; seen = 0; end = time.time() + 240
while time.time() < end:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try: d = os.read(fd, 65536)
        except OSError: break
        if not d: break
        buf += d
    if steps and re.search(steps[0][0].encode(), buf[seen:]):
        m = re.search(steps[0][0].encode(), buf[seen:]); seen += m.end()
        time.sleep(0.3); os.write(fd, steps[0][1].encode()); steps.pop(0)
_, st = os.waitpid(pid, 0)
sys.stdout.write(buf.decode('utf8', 'replace'))
sys.exit(os.WEXITSTATUS(st) if os.WIFEXITED(st) else 99)
`);
const inPty = (home: string, args: string[], steps: [string, string][]) => new Promise<Run>((resolve) => {
  const c = spawn('python3', ['-I', DRIVER, JSON.stringify(steps), 'node', CLI, ...args], { env: env(home), cwd: home });
  let stdout = '';
  c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stdout += d; });
  c.on('close', (status) => resolve({ status, stdout: stdout.replace(/\r/g, ''), stderr: '' }));
});
const verbose = (what: string, r: Run): void => { if (process.env['SIGELO_TEST_VERBOSE'] === '1') console.log(`  ${what} exit ${r.status}\n${r.stdout}${r.stderr}`.replace(/^/gm, '  | ')); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await sleep(250); } return f(); };
const json = (s: string): Record<string, unknown> => { try { return JSON.parse(s.slice(s.indexOf('{'))) as Record<string, unknown>; } catch { return {}; } };
const readJ = (f: string): Record<string, unknown> => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
const home = (n: string): string => mkdtempSync(join(tmpdir(), `sigelo-seats-${n}-`));
const OP = home('op'), NB = home('nb'), NC = home('nc'), ND = home('nd'), CARL = home('carl');
const pool = (h: string, n: string): string => join(h, '.config', 'moadim', `sigelo.${n}.local.json`);
const W = pool(OP, 'wk'), P = pool(OP, 'plain');
type L = { seq: number; cluster?: boolean; seat?: { holder: string; epoch: number }; devices: { name: string; did: string; rank: string; hooks?: boolean; revoked?: number }[] };
const list = (f: string): L => readJ(f.replace(/\.json$/, '.devices.json')) as unknown as L;
const holder = (f: string): string | undefined => { try { const l = list(f); return l.devices.find((d) => d.did === l.seat?.holder)?.name; } catch { return undefined; } };
const kids: ChildProcess[] = [];

try {
  ok('keeper --from-words: the operator', (await cli(OP, ['keeper', '--from-words'], { input: newRoot() })).status === 0);
  const ec = await cli(OP, ['enrol', '--name', 'wk', '--here', '--cluster']), ep = await cli(OP, ['enrol', '--name', 'plain', '--here']);
  const roster = (readJ(join(OP, '.config', 'sigelo', 'me.local.keeper.json')) as { workers: Record<string, { name: string; cluster?: boolean }> }).workers;
  ok('enrol --here --cluster: the roster and the worker\'s file carry cluster: true; a plain enrol does not', ec.status === 0 && ep.status === 0 && Object.values(roster).some((w) => w.name === 'wk' && w.cluster === true)
    && Object.values(roster).some((w) => w.name === 'plain' && w.cluster === undefined) && readJ(W)['cluster'] === true && readJ(P)['cluster'] === undefined, ec.stderr + ep.stderr);

  // ---- refusals before the cluster runs
  const off = await cli(OP, ['device', 'add', '--name', 'x', '--identity', P, '--yes-words-checked']);
  ok('device add on a worker enrolled without --cluster: cluster_off, exit 1, the hint to enrol it again; no keeper made', off.status === 1 && off.stderr.includes('cluster_off') && off.stderr.includes('--cluster')
    && !existsSync(P.replace(/\.json$/, '.keeper.json')), off.stderr);
  const keep = await cli(OP, ['device', 'add', '--name', 'x', '--keep', '--identity', W, '--yes-words-checked']);
  ok('device add --keep on a cluster worker: cluster_keep, exit 1', keep.status === 1 && keep.stderr.includes('cluster_keep'), keep.stderr);
  const vault = await cli(OP, ['device', 'vault', 'on', '--identity', W]);
  ok('device vault on a cluster worker: cluster_vault, exit 1', vault.status === 1 && vault.stderr.includes('cluster_vault'), vault.stderr);
  const kc = readJ(W.replace(/\.json$/, '.keeper.json')), k1 = readJ(join(OP, '.config', 'sigelo', 'me.local.keeper.json'));
  ok('its cluster keeper: beside the worker, cluster: true, K_c not the operator\'s K', kc['cluster'] === true && typeof kc['root_hex'] === 'string' && kc['root_hex'] !== k1['root_hex']);

  // ---- the seat
  const init = await cli(OP, ['device', 'seat', 'init', '--name', 'node-a', '--identity', W]);
  verbose('seat init', init);
  const A = pool(OP, 'node-a');
  ok('device seat init --name node-a --identity <worker>: node-a beside the worker, FULL, holds the seat (epoch 1); the list is a cluster list', init.status === 0 && existsSync(A) && holder(W) === 'node-a' && list(W).cluster === true, init.stdout + init.stderr);

  // ---- carl, a contact of the worker, paired at the seat
  ok('carl: an agent of its own', (await cli(CARL, ['init', '--no-recovery'])).status === 0);
  const inv = await cli(OP, ['invite', '--identity', W, '--name', 'carl']), code = inv.stdout.trim().split('\n')[0]!;
  const acc = await cli(CARL, ['accept', code, '--name', 'wk', '--wait', '5']);
  for (let k = 0; k < 4; k++) { await cli(OP, ['inbox', '--identity', W]); await cli(CARL, ['inbox']); }
  const wDid = (json(spawnSync('node', [CLI, 'whoami', '--identity', W], { env: env(OP), encoding: 'utf8' }).stdout) as { did?: string }).did;
  ok('carl paired with the worker at the seat', inv.status === 0 && acc.status === 0 && typeof wDid === 'string', inv.stderr + acc.stderr);

  // ---- node-c SAFE, online (words not compared: printed)
  let qrC = '';
  const qrFile = W.replace(/\.json$/, '.device-qr.json');
  const addC = cli(OP, ['device', 'add', '--name', 'node-c', '--identity', W, '--yes-words-checked', '--wait', '90']);
  await until(() => { try { qrC = (readJ(qrFile) as { qr: string }).qr; } catch {} return qrC !== ''; }, 60000);
  const scC = await cli(NC, ['device', 'scan', qrC, '--name', 'node-c', '--wait', '90']);
  const rC = await addC;
  verbose('add node-c', rC); verbose('scan node-c', scC);
  const C = pool(NC, 'node-c');
  ok('device add --identity <worker> (SAFE): the single-seat line said; node-c scans it, a node of the worker (its own DID, the worker its operator); no worker key there',
    rC.status === 0 && rC.stderr.includes('one node at a time, the seat') && scC.status === 0 && existsSync(C) && !existsSync(join(NC, '.config', 'moadim', 'sigelo.local.json')) && !existsSync(join(NC, '.config', 'sigelo', 'me.local.json')),
    rC.stdout + rC.stderr + scC.stdout + scC.stderr);

  let B = '', BW = '';
  if (python) {
    // ---- node-b FULL, online: "type FULL" and the words on a pty
    let qrB = '';
    rmSync(qrFile, { force: true });
    const addB = inPty(OP, ['device', 'add', '--name', 'node-b', '--full', '--identity', W, '--wait', '90'], [['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']]);
    await until(() => { try { qrB = (readJ(qrFile) as { qr: string }).qr; } catch {} return qrB !== ''; }, 60000);
    const scB = await cli(NB, ['device', 'scan', qrB, '--name', 'node-b', '--wait', '90']);
    const rB = await addB;
    verbose('add node-b', rB); verbose('scan node-b', scB);
    B = pool(NB, 'node-b'); BW = join(NB, '.config', 'moadim', 'sigelo.local.json');
    const bw = existsSync(BW) ? readJ(BW) : {}, w = readJ(W), bk = existsSync(BW.replace(/\.json$/, '.keeper.json')) ? readJ(BW.replace(/\.json$/, '.keeper.json')) : {};
    ok('device add --full on a worker: "this worker\'s key (only this worker\'s: never your keeper root)", the words; exit 0', rB.status === 0 && rB.stdout.includes('only this worker') && rB.stdout.includes('Do its words read:'), rB.stdout);
    ok('…node-b holds the worker\'s file (the same key, cluster: true) beside its own, the cluster keeper (K_c), the list; never the operator\'s identity or K',
      scB.status === 0 && bw['secret'] === w['secret'] && bw['cluster'] === true && bk['cluster'] === true && bk['root_hex'] === kc['root_hex'] && bk['root_hex'] !== k1['root_hex']
      && !existsSync(join(NB, '.config', 'sigelo', 'me.local.json')) && holder(B) === 'node-a', scB.stdout + scB.stderr);
    const st = await cli(NB, ['device', 'seat', 'status', '--identity', BW]);
    ok('device seat status on node-b: the seat is node-a, this machine node-b, not holding it', st.status === 0 && json(st.stdout)['holder'] === 'node-a' && json(st.stdout)['here'] === 'node-b' && json(st.stdout)['holds'] === false, st.stdout + st.stderr);
    const inB = await cli(NB, ['inbox', '--identity', BW]);
    ok('a standby never logs in as the worker: inbox refuses seat_elsewhere', inB.status === 1 && inB.stderr.includes('seat_elsewhere'), inB.stderr);
  } else console.log('SKIP the FULL node steps: no python3 pty');

  // ---- the seat's round: lists, records, snapshots to the nodes
  const sy = await cli(OP, ['device', 'sync', '--identity', W, '--wait', '3']);
  verbose('sync', sy);
  for (const f of [C, ...(B ? [B] : [])]) await cli(f.startsWith(NC) ? NC : NB, ['device', 'sync', '--identity', f, '--wait', '5']);
  await cli(OP, ['device', 'sync', '--identity', W, '--wait', '3']);
  const cs = await cli(OP, ['device', 'cluster', '--identity', W]);
  ok('device cluster status: 3 nodes, seat node-a, hooks at the seat', cs.status === 0 && (json(cs.stdout)['nodes'] as unknown[])?.length === 3 && json(cs.stdout)['holder'] === 'node-a' && json(cs.stdout)['hooks'] === 'node-a', cs.stdout + cs.stderr);

  // ---- a standby sends through the seat
  for (let k = 0; k < 3; k++) await cli(NC, ['device', 'sync', '--identity', C, '--wait', '3']);
  const sn = await cli(NC, ['send', 'carl', 'from node-c', '--identity', C]);
  ok('send on a SAFE standby: through the seat (via seat, never a login as the worker)', sn.status === 0 && json(sn.stdout)['via'] === 'seat' && json(sn.stdout)['seat'] === 'node-a', sn.stdout + sn.stderr);
  await cli(OP, ['device', 'sync', '--identity', W, '--wait', '5']);
  let got = false;
  for (let k = 0; k < 6 && !got; k++) { const r = await cli(CARL, ['inbox', '--wait', '3']); got = r.stdout.includes('from node-c') && (wDid === undefined || r.stdout.includes(wDid)); }
  ok('…the seat sent it as the worker: carl gets it from the worker\'s DID', got);

  if (B) {
    // ---- hooks on node-b only
    const hk = await cli(OP, ['device', 'cluster', 'hooks', 'node-b', '--identity', W]);
    ok('device cluster hooks node-b at the seat: the list carries hooks on node-b', hk.status === 0 && list(W).devices.some((d) => d.name === 'node-b' && d.hooks === true), hk.stdout + hk.stderr);
    const hkB = await cli(NB, ['device', 'cluster', 'hooks', 'here', '--identity', BW]);
    ok('device cluster hooks on a standby: seat_elsewhere (the list changes at the seat), exit 1', hkB.status === 1 && hkB.stderr.includes('seat_elsewhere'), hkB.stderr);
    await cli(NB, ['device', 'sync', '--identity', B, '--wait', '5']);
    // carl is own at the seat for the test (own messages go to hooks)
    await cli(OP, ['tier', 'carl', 'own', '--identity', W]);
    await cli(OP, ['device', 'sync', '--identity', W, '--wait', '3']);
    await cli(NB, ['device', 'sync', '--identity', B, '--wait', '5']);
    const hookA = join(D, 'hook-a'), hookB = join(D, 'hook-b');
    const hook = (f: string): string => `cat >> ${f}; echo "@$SIGELO_IDENTITY" >> ${f}`;
    const wa = spawn('node', [CLI, 'watch', '--identity', W, '--on-message', hook(hookA)], { env: env(OP), cwd: OP, detached: true }); kids.push(wa);
    const wb = spawn('node', [CLI, 'watch', '--identity', BW, '--on-message', hook(hookB)], { env: env(NB), cwd: NB, detached: true }); kids.push(wb);
    let wbErr = '', waErr = '';
    wb.stderr.on('data', (d) => { wbErr += d; }); wa.stderr.on('data', (d) => { waErr += d; });
    await until(() => /standby node/.test(wbErr) && /watching/.test(waErr) && /watching/.test(wbErr), 60000);
    ok('watch on node-b (the worker\'s file): a standby, reading through node-a, hooks here', /a standby node of/.test(wbErr) && /\(here\)/.test(wbErr), wbErr);
    await sleep(2000);
    await cli(CARL, ['send', 'wk', 'hello cluster']);
    const fired = await until(() => existsSync(hookB) && readFileSync(hookB, 'utf8').includes('hello cluster'), 150000);
    await sleep(3000);
    const a = existsSync(hookA) ? readFileSync(hookA, 'utf8') : '', b = existsSync(hookB) ? readFileSync(hookB, 'utf8') : '';
    ok('carl\'s message: node-b\'s hook fires once (SIGELO_IDENTITY the worker\'s file), the seat\'s never', fired && b.split('hello cluster').length === 2 && b.includes(`@${BW}`) && !a.includes('hello cluster'), `a=${a}\nb=${b}\n${waErr}\n${wbErr}`);
    // node-b's hook-side reply goes through the seat (its watcher holds node-b's file: held for it, sent now)
    const id = /"id":"([0-9a-f]{32})"/.exec(b)?.[1];
    const rp = await cli(NB, ['reply', '--to', id ?? 'x', 'answer from node-b', '--identity', BW]);
    ok('reply on node-b beside its watcher: held for the watcher, through the seat', rp.status === 0 && json(rp.stdout)['via'] === 'seat', rp.stdout + rp.stderr);
    let back = false;
    for (let k = 0; k < 20 && !back; k++) { await sleep(3000); const r = await cli(CARL, ['inbox']); back = r.stdout.includes('answer from node-b'); }
    ok('…carl gets the answer from the worker', back);
    for (const k of kids.splice(0)) { try { process.kill(-k.pid!, 'SIGTERM'); } catch {} }
    await sleep(1500);

    // ---- hooks on node-b, a host at the seat: its own labels (settings, Session card, inline) still reach its route there
    Object.assign(process.env, env(OP));
    delete process.env['SIGELO_IDENTITY'];
    const { startWatch } = await import('./sigelo-agent-watch.ts');
    const labels: string[] = [];
    const sw = await startWatch({ identity: W, who: 'host', quiet: true, spool: join(D, 'seat-spool'), print: () => {}, route: (m) => { labels.push(String(m.label ?? '')); return true; } });
    await sleep(1500);
    await cli(CARL, ['send', 'wk', '{"model":"x"}', '--label', 'sigelo-host-set/0']);
    await cli(CARL, ['send', 'wk', 'plain at the seat']);
    const routedSet = await until(() => labels.includes('sigelo-host-set/0'), 90000);
    await sleep(3000);
    await sw.close();
    ok('hooks on node-b: a host-control label at the seat goes to its route; plain text is left for node-b\'s hooks', routedSet && !labels.includes(''), JSON.stringify(labels));
    const DV = await import('./sigelo-agent-device.ts');
    ok('host on a cluster node\'s own file: its operators from the worker\'s file beside it (FULL); none on a SAFE node; a worker file is its own',
      DV.operatorsFileOf(B) === BW && DV.operatorsFileOf(C) === null && DV.operatorsFileOf(W) === W && DV.operatorsFileOf(P) === P, JSON.stringify([DV.operatorsFileOf(B), DV.operatorsFileOf(C)]));
    const hc = await cli(NC, ['host', 'acp', '--identity', C, '--', 'true']);
    ok('host on a SAFE node: refused in one line (no worker file: it cannot tell its operator), before anything runs', hc.status !== 0 && hc.stderr.includes('no worker file beside it'), hc.stderr);

    // ---- seat take: node-b asks, node-a answers at its device sync
    const take = cli(NB, ['device', 'seat', 'take', '--identity', BW, '--wait', '90']);
    await sleep(4000);
    for (let k = 0; k < 4; k++) { await cli(OP, ['device', 'sync', '--identity', W, '--wait', '5']); if (holder(W) === 'node-b') break; }
    const tk = await take;
    verbose('take', tk);
    ok('device seat take on node-b: asked, node-a answered with its snapshot; node-b holds the seat (epoch 2)', tk.status === 0 && holder(BW) === 'node-b' && list(BW).seat?.epoch === 2 && holder(W) === 'node-b', tk.stdout + tk.stderr);
    const inA = await cli(OP, ['inbox', '--identity', W]);
    ok('node-a, now a standby, refuses to log in as the worker: seat_elsewhere', inA.status === 1 && inA.stderr.includes('seat_elsewhere'), inA.stderr);

    // ---- a FULL code for a machine whose worker file is another identity: refused, nothing written
    ok('node-d: an identity of its own at the worker\'s place', (await cli(ND, ['init', '--no-recovery'])).status === 0);
    let qrD = '';
    const qrFileB = BW.replace(/\.json$/, '.device-qr.json');
    const addD = inPty(NB, ['device', 'add', '--name', 'node-d', '--full', '--identity', BW, '--wait', '60'], [['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']]);
    await until(() => { try { qrD = (readJ(qrFileB) as { qr: string }).qr; } catch {} return qrD !== ''; }, 60000);
    const mine = readFileSync(join(ND, '.config', 'moadim', 'sigelo.local.json'), 'utf8');
    const scD = await cli(ND, ['device', 'scan', qrD, '--name', 'node-d', '--wait', '60']);
    await addD;
    ok('a worker\'s FULL code on a machine whose worker file holds another identity: device_exists, its identity untouched', scD.stderr.includes('device_exists') && readFileSync(join(ND, '.config', 'moadim', 'sigelo.local.json'), 'utf8') === mine, scD.stdout + scD.stderr);
  }
} finally {
  for (const k of kids) { try { process.kill(-k.pid!, 'SIGTERM'); } catch {} }
  await relay.close?.();
}
done(import.meta.filename);
