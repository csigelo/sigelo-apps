// SPDX-License-Identifier: AGPL-3.0-only
// Agent seats end to end (CLUSTER.md "One DID on several nodes", design/agent-seats.md): HOMEs as machines, one loopback relay in
// this process. A worker enrolled --cluster (--here on node-a, where the operator runs it) and a plain one; the plain one's device verbs
// refuse cluster_off; --keep and vault refuse on a cluster. seat init makes node-a the seat; node-b is added FULL online (the words
// and "type FULL" on a pty), node-c SAFE; node-b holds the worker's key and the cluster keeper, never the operator's. A contact (carl)
// pairs with the worker at the seat. A standby's `send` goes through the seat (it sends as the worker; carl gets it from the worker);
// with hooks on node-b, a message from the operator's side fires node-b's hook once and never the seat's; node-b takes the seat
// (asked, answered at node-a's device sync). A FULL code scanned on a machine whose worker file holds another identity: device_exists.
// Then (cluster-2): a SAFE node added offline (PNG frames, scan --image, scan --finish); a keychain-sealed worker adding a FULL node;
// host claude on node-b (a standby) with a fake SDK; failover off by default, on (node-a takes after the seat's silence, the
// operator told with the list), the return race (both back at once; a running old seat demoting on a newer epoch); the app's
// failover switch and Take the seat (online: the seat gives; forced: the node's order box).
// The terminal is a pty (python3); without python3 the FULL steps SKIP.
//   node test-seats.ts   → ALL PASS test-seats.ts (n ok)
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newRoot } from 'sigelo/dist/keys.js';
import { appSend, CLI, done, hasRelay, NO_RELAY, ok, startTestRelay } from './test-helpers.ts';

// ---- the seat rules without a relay (final audit 2026-12-13)
{
  const DV0 = await import('./sigelo-agent-device.ts');
  const ent = (name: string, worker: number, rank = 'full', revoked?: number) => ({ name, worker, did: `did:sigelo:z${name}`, rank, added: 1, by: 'did:sigelo:zw', ...(revoked !== undefined && { revoked }) });
  const l = { v: 'sigelo-devices/1', operator: 'did:sigelo:zw', seq: 3, iat: 1, sig: '', cluster: true, failover: 5, devices: [ent('seat', 0), ent('safe', 1, 'safe'), ent('gone', 2, 'full', 9), ent('b', 4), ent('a', 3)], seat: { holder: 'did:sigelo:zseat', epoch: 2, iat: 1 } };
  ok('failover\'s one candidate: the live FULL node with the lowest index other than the seat (a, not the SAFE or the revoked one); a forced order for any other node is refused while failover is on (#5)',
    DV0.firstCandidate(l as never)?.name === 'a', JSON.stringify(DV0.firstCandidate(l as never)));
  const dev0 = await (await import('./sigelo-agent-contact.ts')).contactModule('device'), newer = { ...l, seq: 6, seat: { holder: 'did:sigelo:za', epoch: 3, iat: 2 } }, stamp = { ...l, seq: 9 };
  ok('the operator\'s view orders (epoch, seq): a cut-off old seat\'s stamp (epoch 2, seq 9) never replaces epoch 3 at seq 6; the newer epoch replaces it; a higher seq at one seat does (#6)',
    !DV0.viewTakes(dev0, newer as never, stamp as never) && DV0.viewTakes(dev0, stamp as never, newer as never) && DV0.viewTakes(dev0, newer as never, { ...newer, seq: 7 } as never) && DV0.viewTakes(dev0, null, l as never));
  {
    // A node that slept 2 hours (#7): the presence it reads at its first round is from before; the count starts again there.
    const w = { since: null as number | null, polled: 0, said: new Set<string>() }, T = 1_000_000;
    const counts = [DV0.silentFor(w, T, true), DV0.silentFor(w, T + 60, true), DV0.silentFor(w, T + 120, true), DV0.silentFor(w, T + 120 + 7200, true), DV0.silentFor(w, T + 7380, true), DV0.silentFor(w, T + 7440, false), DV0.silentFor(w, T + 7500, true)];
    ok('failover\'s silence count: 0, 60, 120 s over steady rounds; a 2 h gap between rounds (a suspend) starts it again at 0 (then 60); a word from the seat: 0 (#7)',
      JSON.stringify(counts) === JSON.stringify([0, 60, 120, 0, 60, 0, 0]), JSON.stringify(counts));
    ok('failover orders by the time they were made: an "on" made before the "off" the seat took, arriving after it, is stale; a newer one is not (#8)',
      DV0.failoverOrderStale(T + 10, T) && !DV0.failoverOrderStale(T, T + 10) && !DV0.failoverOrderStale(undefined, T));
    // A watcher syncing every 4 minutes (syncMs 240 s): the gap is measured (2.5 rounds), so its count goes on; a 2 h suspend still restarts it (#21).
    const w4 = { since: null as number | null, polled: 0, said: new Set<string>() }, s4 = [0, 240, 480, 720, 720 + 7200, 720 + 7440].map((d) => DV0.silentFor(w4, T + d, true));
    ok('failover\'s silence count with 4-minute rounds: 0, 240, 480, 720 (not restarted at each round past a fixed 150 s); a 2 h gap: 0, then 240 (#21)',
      JSON.stringify(s4) === JSON.stringify([0, 240, 480, 720, 0, 240]), JSON.stringify(s4));
  }
  {
    // A take from a snapshot older than the last `device add` (#20): the roster here knows 0..3, the list 0..4 (node-d at 4).
    const roster = { workers: { 0: { name: 'seat-b' }, 1: { name: 'node-a' }, 2: { name: 'node-c' }, 3: { name: 'node-x' } } } as never;
    const ls = { devices: [0, 1, 2, 3, 4].map((w) => ent(['seat-b', 'node-a', 'node-c', 'node-x', 'node-d'][w]!, w)) };
    const i = DV0.nextIndex(roster, ls), clash = (() => { try { DV0.withEntry(ls.devices, ent('node-e', 4)); return 'accepted'; } catch (e) { return (e as { check?: string }).check; } })();
    ok('the next node index: past the roster and the list (5, not node-d\'s 4); an entry at a live node\'s index is refused device_index, never dropped; the same DID again replaces itself (#20)',
      i === 5 && DV0.nextIndex(roster, null) === 4 && clash === 'device_index' && DV0.withEntry(ls.devices, ent('node-d', 4)).length === 5, `${i} ${clash}`);
  }
}
if (!hasRelay()) {
  console.log(`SKIP agent seats: ${NO_RELAY}`);
  done(import.meta.filename);
}
const python = spawnSync('python3', ['-c', 'import pty'], { encoding: 'utf8' }).status === 0;
const D = mkdtempSync(join(tmpdir(), 'sigelo-seats-'));
const relay = await startTestRelay(D, 'relay.test');
// A machine sealed under a passphrase file (a headless node, KEYCHAIN.md): its commands from then on carry the file.
const passFor: Record<string, string> = {};
const env = (home: string): Record<string, string> => ({ PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: home, SIGELO_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: JSON.stringify(relay.endpoints), ...(passFor[home] && { SIGELO_IDENTITY_PASSPHRASE_FILE: passFor[home] }) });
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
type L = { seq: number; operator: string; failover?: number; cluster?: boolean; seat?: { holder: string; epoch: number }; devices: { name: string; did: string; rank: string; hooks?: boolean; revoked?: number }[] };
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
  // The operator pairs with its worker at the seat (its app's chat with the agent): orders, the host's answers, the failover's word.
  const invO = await cli(OP, ['invite', '--identity', W, '--name', 'operator']), accO = await cli(OP, ['accept', invO.stdout.trim().split('\n')[0]!, '--name', 'wk', '--operator', '--wait', '5']);
  for (let k = 0; k < 4; k++) { await cli(OP, ['inbox', '--identity', W]); await cli(OP, ['inbox', '--operator']); }
  const opDid = (json(spawnSync('node', [CLI, 'whoami', '--operator'], { env: env(OP), encoding: 'utf8' }).stdout) as { did?: string }).did;
  ok('the operator paired with the worker at the seat', invO.status === 0 && accO.status === 0 && typeof opDid === 'string', invO.stderr + accO.stderr);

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

  // ---- node-e SAFE, offline: the frames as PNG images (device add --offline --png), scanned with --image on a pty, the words typed;
  // scan --finish; the 7-day invite answered by the seat (a cluster worker's offline path)
  if (python) {
    const NE = home('ne'), pngDir = join(D, 'ne-png'), E = pool(NE, 'node-e');
    const step = '(Enter: the next frame |Enter: the words|Press Enter once typed)';
    const offE = await inPty(OP, ['device', 'add', '--name', 'node-e', '--offline', '--png', pngDir, '--identity', W], Array.from({ length: 8 }, () => [step, '\r'] as [string, string]));
    verbose('add node-e --offline', offE);
    const words = /The words for node-e[^\n]*\n\n\s+([a-z]+(?: [a-z]+){5})\n/.exec(offE.stdout)?.[1];
    const pngs = existsSync(pngDir) ? readdirSync(pngDir).filter((f) => f.startsWith('node-e-frame-')).sort().map((f) => join(pngDir, f)) : [];
    ok(`device add --offline --png on a cluster worker: exit 0, ${pngs.length} frame image(s), then six words; the single-seat line said`, offE.status === 0 && pngs.length >= 1 && words !== undefined && offE.stdout.includes('one node at a time, the seat'), offE.stdout.slice(-1500));
    await cli(OP, ['inbox', '--identity', W]);
    const scE = await inPty(NE, ['device', 'scan', '--image', ...pngs.reverse(), '--name', 'node-e', '--wait', '20'], [['not shown here\\): ', `${words ?? 'x'}\r`]]);
    verbose('scan node-e --image', scE);
    const e = existsSync(E) ? readJ(E) : {};
    ok('device scan --image (the frames in reverse) on node-e: the words open it; a node of the worker, its own DID; no worker key there', (scE.status === 0 || scE.status === 3) && typeof e['secret'] === 'string'
      && !existsSync(join(NE, '.config', 'moadim', 'sigelo.local.json')) && (e['attestations'] as { body: { iss: string } }[] | undefined)?.some((a) => a.body.iss === wDid) === true, scE.stdout);
    const paired = (): boolean => { try { return Object.values((JSON.parse(readFileSync(E.replace(/\.json$/, '.contacts.json'), 'utf8')) as { contacts: Record<string, { did: string; revoked: boolean }> }).contacts).some((c) => c.did === wDid && !c.revoked); } catch { return false; } };
    for (let k = 0; k < 8 && !paired(); k++) { await cli(OP, ['inbox', '--identity', W]); await cli(NE, ['inbox', '--identity', E, '--wait', '3']); }
    const fin = await cli(NE, ['device', 'scan', '--finish', '--into', E]);
    ok('device scan --finish: the 7-day invite answered by the seat; node-e paired with the worker (nothing pending after)', paired() && fin.status === 0 && fin.stderr.includes('nothing pending'), fin.stdout + fin.stderr);
    await cli(OP, ['device', 'sync', '--identity', W, '--wait', '3']);
    const se = await cli(NE, ['device', 'sync', '--identity', E, '--wait', '5']);
    ok('…node-e takes the list from the seat: a cluster list, a standby of node-a, SAFE', se.status === 0 && holder(E) === 'node-a' && existsSync(E.replace(/\.json$/, '.devices.json')) && list(E).cluster === true
      && list(E).devices.some((d) => d.name === 'node-e' && d.rank === 'safe'), se.stdout + se.stderr);
  } else console.log('SKIP the offline node: no python3 pty');

  // ---- a worker whose key is in the OS keychain (a fake secret-tool on PATH): its cluster keeper sealed too; a FULL node added
  // reads the key through the keychain at the seat and seals both in its own keychain
  if (python) {
    const KC = home('kc'), KN = home('kn'), FAKE = join(D, 'fake-bin');
    mkdirSync(FAKE, { recursive: true });
    writeFileSync(join(FAKE, 'secret-tool'), `#!/bin/sh\nd="$HOME/.fake-keyring"; mkdir -p "$d"\ncase "$1" in\n  lookup) [ -f "$d/$5" ] && cat "$d/$5" && exit 0; exit 1;;\n  store) cat > "$d/$6"; exit 0;;\n  clear) rm -f "$d/$5"; exit 0;;\nesac\nexit 2\n`, { mode: 0o755 });
    const kenv = { PATH: `${FAKE}:${process.env['PATH'] ?? ''}`, SIGELO_KEY_PROVIDER: 'keychain' };
    const kcli = (h: string, args: string[], input?: string) => cli(h, args, { env: kenv, ...(input !== undefined && { input }) });
    ok('keychain machine: an operator of its own', (await kcli(KC, ['keeper', '--from-words', '--keychain'], newRoot())).status === 0);
    const en = await kcli(KC, ['enrol', '--name', 'kw', '--here', '--cluster']), KW = pool(KC, 'kw');
    const wr = await kcli(KC, ['keys', 'wrap', '--identity', KW]);
    const kw = existsSync(KW) ? readJ(KW) : {};
    ok('enrol --here --cluster, then keys wrap: the worker\'s key sealed in the keychain (provider keychain, no hex)', en.status === 0 && wr.status === 0 && kw['provider'] === 'keychain' && typeof kw['secret'] === 'object', en.stderr + wr.stdout + wr.stderr + JSON.stringify(kw['provider']));
    const ki = await kcli(KC, ['device', 'seat', 'init', '--name', 'k-a', '--identity', KW]);
    const kk = existsSync(KW.replace(/\.json$/, '.keeper.json')) ? readJ(KW.replace(/\.json$/, '.keeper.json')) : {};
    ok('seat init on it: its cluster keeper sealed in the keychain (root, no root_hex), the seat k-a', ki.status === 0 && kk['cluster'] === true && kk['root_hex'] === undefined && (kk['root'] as { provider?: string })?.provider === 'keychain' && holder(KW) === 'k-a', ki.stderr + ki.stdout);
    let qr = '';
    const qf = KW.replace(/\.json$/, '.device-qr.json');
    const add = (async () => { const c = spawn('python3', ['-I', DRIVER, JSON.stringify([['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']]), 'node', CLI, 'device', 'add', '--name', 'k-b', '--full', '--identity', KW, '--wait', '90'], { env: { ...env(KC), ...kenv }, cwd: KC });
      let o = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; });
      return await new Promise<Run>((r) => c.on('close', (status) => r({ status, stdout: o.replace(/\r/g, ''), stderr: '' }))); })();
    await until(() => { try { qr = (readJ(qf) as { qr: string }).qr; } catch {} return qr !== ''; }, 60000);
    const sk = await kcli(KN, ['device', 'scan', qr, '--name', 'k-b', '--wait', '90']);
    const ra = await add;
    verbose('add k-b', ra); verbose('scan k-b', sk);
    const NW = join(KN, '.config', 'moadim', 'sigelo.local.json'), nw = existsSync(NW) ? readJ(NW) : {}, nk = existsSync(NW.replace(/\.json$/, '.keeper.json')) ? readJ(NW.replace(/\.json$/, '.keeper.json')) : {};
    ok('device add --full from a keychain-sealed worker: its key read through the keychain and sent; the node seals the worker\'s key and K_c in its own keychain',
      ra.status === 0 && sk.status === 0 && nw['provider'] === 'keychain' && typeof nw['secret'] === 'object' && nk['cluster'] === true && nk['root_hex'] === undefined && (nk['root'] as { provider?: string })?.provider === 'keychain'
      && readdirSync(join(KN, '.fake-keyring')).length >= 1, ra.stdout.slice(-800) + sk.stdout + sk.stderr + JSON.stringify([ra.status, sk.status, nw['provider'], nk['root_hex'] === undefined, (nk['root'] as { provider?: string })?.provider, existsSync(join(KN, '.fake-keyring')) ? readdirSync(join(KN, '.fake-keyring')) : null]));
    const st = await kcli(KN, ['device', 'seat', 'status', '--identity', NW]);
    ok('…the sealed worker file works on the node: seat status reads the seat k-a, here k-b', st.status === 0 && json(st.stdout)['holder'] === 'k-a' && json(st.stdout)['here'] === 'k-b', st.stdout + st.stderr);
  }

  if (B) {
    // ---- home groups from a standby (GROUPS.md "On a standby node"): node-b (FULL) reads the worker's home group from the seat's
    // mirror, posts a text and a file through the seat (it posts them as the worker and mirrors them back); an admin verb is refused
    // naming the seat and the command to run there
    {
      const gc = await cli(OP, ['group', 'create', 'crew', '--identity', W]);
      ok('the worker\'s home group crew, made at the seat (node-a)', gc.status === 0, gc.stdout + gc.stderr);
      await cli(OP, ['device', 'sync', '--identity', W, '--wait', '3']);
      await cli(NB, ['device', 'sync', '--identity', B, '--wait', '5']);
      const gl = await cli(NB, ['group', 'list', '--identity', BW]);
      const gls = (json(gl.stdout)['groups'] ?? []) as { name: string; kind: number }[];
      ok('group list on node-b (a standby): crew, a home group, from the seat\'s records; nothing logs in as the worker', gl.status === 0 && json(gl.stdout)['standby'] === true && json(gl.stdout)['seat'] === 'node-a'
        && gls.some((g) => g.name === 'crew' && g.kind === 2) && !gl.stderr.includes('seat_elsewhere'), gl.stdout + gl.stderr);
      const gs = await cli(NB, ['group', 'send', 'crew', 'hello from node-b', '--identity', BW]);
      ok('group send on node-b: through the seat (via seat, node-a), never seat_elsewhere', gs.status === 0 && json(gs.stdout)['via'] === 'seat' && json(gs.stdout)['seat'] === 'node-a' && !gs.stderr.includes('seat_elsewhere'), gs.stdout + gs.stderr);
      // A file of 150 KB: two parts (mirror.mjs GROUP_PART), put together at the seat.
      const notes = 'node-b notes\n'.repeat(12000);
      writeFileSync(join(NB, 'notes.txt'), notes);
      const gf = await cli(NB, ['group', 'send', 'crew', '--file', 'notes.txt', '--caption', 'the notes', '--identity', BW]);
      ok('group send --file on node-b: through the seat too', gf.status === 0 && json(gf.stdout)['via'] === 'seat', gf.stdout + gf.stderr);
      type Shown = { messages: { text?: string; mine?: boolean; file?: { name: string; size: number }; status?: string; name?: string }[] };
      let seatShow: Shown = { messages: [] };
      for (let k = 0; k < 4; k++) {
        await cli(OP, ['device', 'sync', '--identity', W, '--wait', '3']);
        seatShow = json((await cli(OP, ['group', 'show', 'crew', '--identity', W])).stdout) as unknown as Shown;
        if (seatShow.messages?.some((m) => m.file?.name === 'notes.txt')) break;
      }
      ok('…the seat posted both in crew as the worker: the text, and notes.txt (its size, its caption)', seatShow.messages?.some((m) => m.text === 'hello from node-b' && m.mine === true)
        && seatShow.messages?.some((m) => m.file?.name === 'notes.txt' && m.file.size === notes.length && m.text === 'the notes' && m.mine === true), JSON.stringify(seatShow).slice(0, 800));
      const fromSeat = await cli(OP, ['group', 'send', 'crew', 'from the seat', '--identity', W]);
      let bShow: Shown = { messages: [] };
      for (let k = 0; k < 4; k++) {
        await cli(OP, ['device', 'sync', '--identity', W, '--wait', '3']);
        await cli(NB, ['device', 'sync', '--identity', B, '--wait', '5']);
        bShow = json((await cli(NB, ['group', 'show', 'crew', '--identity', BW])).stdout) as unknown as Shown;
        if (bShow.messages?.some((m) => m.text === 'from the seat')) break;
      }
      const mine = bShow.messages?.filter((m) => m.mine === true) ?? [];
      ok('…mirrored back: group show on node-b has its post (sent), the file\'s line, and the seat\'s own post, once each', fromSeat.status === 0
        && mine.filter((m) => m.text === 'hello from node-b').length === 1 && mine.find((m) => m.text === 'hello from node-b')?.status === 'sent'
        && mine.filter((m) => /^file notes\.txt \(\d+ bytes\): the notes$/.test(m.text ?? '')).length === 1 && bShow.messages.filter((m) => m.text === 'from the seat').length === 1, JSON.stringify(bShow).slice(0, 1200));
      const kk = await cli(NB, ['group', 'kick', 'crew', 'carl', '--identity', BW]);
      ok('group kick on node-b: refused seat_elsewhere in one line, naming the seat (node-a) and the command to run there', kk.status === 1 && kk.stderr.includes('seat_elsewhere') && kk.stderr.includes('node-a')
        && kk.stderr.includes('sigelo-agent group kick crew carl --identity') && !kk.stderr.includes('device seat take'), kk.stderr);
    }

    // ---- node-b sealed under a passphrase file (headless): the worker's key and the cluster keeper both; every node-b step after
    // this (its watchers, hooks, host, the takes, the failover and its return race) runs sealed; a wrong passphrase refuses
    {
      const pf = join(D, 'nb-pass.txt'), bad = join(D, 'nb-bad.txt'), kfB = BW.replace(/\.json$/, '.keeper.json');
      writeFileSync(pf, 'node-b passphrase\n', { mode: 0o600 }); writeFileSync(bad, 'not node-b\'s passphrase\n', { mode: 0o600 });
      const wh = await cli(NB, ['whoami', '--identity', BW]);
      ok('node-b\'s worker file, plain: the warning names its cluster keeper too', wh.status === 0 && wh.stderr.includes(`keeper root in plain hex at ${kfB}`) && wh.stderr.includes('identity key in plain hex'), wh.stderr);
      const se = await cli(NB, ['seal', '--passphrase-file', pf, '--identity', BW]), kb = readJ(kfB), bwS = readJ(BW);
      ok('seal --passphrase-file on node-b: the worker\'s key and the cluster keeper sealed (no root_hex: root sigelo-seal/1), still a cluster keeper', se.status === 0 && kb['root_hex'] === undefined
        && (kb['root'] as { v?: string })?.v === 'sigelo-seal/1' && kb['cluster'] === true && typeof bwS['secret'] === 'object' && !readFileSync(kfB, 'utf8').includes(String(kc['root_hex'])), se.stdout + se.stderr);
      passFor[NB] = pf;
      const ks = await cli(NB, ['keys', 'status', '--identity', BW]), kw = await cli(NB, ['keys', 'status', '--identity', BW], { env: { SIGELO_IDENTITY_PASSPHRASE_FILE: bad } });
      const j = json(ks.stdout) as { signs?: boolean; keeper?: { form: string; opens: boolean } }, jw = json(kw.stdout) as { signs?: boolean; code?: string; keeper?: { opens: boolean; code?: string } };
      ok('keys status with the passphrase file: signs, the keeper root passphrase-sealed and opening; a wrong one: passphrase_wrong for both, no warning', j.signs === true && j.keeper?.form === 'passphrase' && j.keeper.opens === true
        && jw.signs === false && jw.code === 'passphrase_wrong' && jw.keeper?.opens === false && jw.keeper.code === 'passphrase_wrong' && !ks.stderr.includes('plain hex'), ks.stdout + kw.stdout + ks.stderr);
      const listOk = await cli(NB, ['device', 'list', '--json', '--identity', BW]), wrongRun = await cli(NB, ['device', 'list', '--json', '--identity', BW], { env: { SIGELO_IDENTITY_PASSPHRASE_FILE: bad } });
      ok('…the cluster keeper opens with it (device list reads the nodes through it); a wrong passphrase refuses: passphrase_wrong, exit 1', listOk.status === 0 && Array.isArray(json(listOk.stdout)['devices'])
        && wrongRun.status === 1 && wrongRun.stderr.includes('passphrase_wrong'), listOk.stderr + wrongRun.stderr);
    }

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
    // As the app sends its settings (HOST_SEND): the CLI's send --label refuses the host's labels.
    { const was = { ...process.env }; Object.assign(process.env, env(CARL)); try { await appSend(join(CARL, '.config', 'moadim', 'sigelo.local.json'), 'wk', '{"model":"x"}', 'sigelo-host-set/0'); } finally { for (const k of Object.keys(process.env)) if (!(k in was)) delete process.env[k]; Object.assign(process.env, was); } }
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

    // ---- host claude on node-b (a standby with the hooks), the SDK a fake: the operator's text comes through the seat's mirror,
    // the answer goes back through the seat as the worker; settings and events stay the seat's (its Watch refuses them, one line)
    {
      const H = await import('./sigelo-agent-host.ts');
      const prompts: string[] = [];
      H.setSdk({ query({ prompt }) {
        const it = prompt[Symbol.asyncIterator]();
        async function* run(): AsyncGenerator<never> {
          for (;;) { const r = await it.next(); if (r.done) return; const text = String(r.value.message.content); prompts.push(text);
            yield { type: 'result', subtype: 'success', is_error: false, result: text.includes('hello host') ? 'hi operator, from node-b' : 'ok', session_id: 's1' } as never; }
        }
        return Object.assign(run(), { close() { void it.return?.(undefined); } }) as never;
      } });
      const seatW = spawn('node', [CLI, 'watch', '--identity', W], { env: env(OP), cwd: OP, detached: true }); kids.push(seatW);
      let seatErr = ''; seatW.stderr.on('data', (d) => { seatErr += d; });
      await until(() => /watching/.test(seatErr), 60000);
      Object.assign(process.env, env(NB)); delete process.env['SIGELO_IDENTITY'];
      const hostErr: string[] = [], was = console.error;
      console.error = (...a: unknown[]) => { hostErr.push(a.join(' ')); };
      let host: Awaited<ReturnType<typeof H.startHost>> | null = null;
      try {
        host = await H.startHost({ identity: BW, spool: join(D, 'nb-host-spool'), folders: NB, cwd: NB, noResume: true, quiet: true, backoff: [50, 100], syncMs: 1000 });
        await sleep(2000);
        await cli(OP, ['send', 'wk', 'hello host', '--operator']);
        const asked = await until(() => prompts.some((x) => x.includes('hello host')), 120000);
        let back = false;
        for (let k = 0; k < 30 && !back; k++) { await sleep(2000); back = (await cli(OP, ['inbox', '--operator'])).stdout.includes('hi operator, from node-b'); }
        ok('host claude on node-b, a standby: the operator\'s text read through the seat\'s mirror reaches the session; its answer goes through the seat, the operator gets it from the worker', asked && back, `${JSON.stringify(prompts)}\n${hostErr.join('\n')}\n${seatErr}`);
      } finally { await host?.close(); console.error = was; }
      const { startWatch } = await import('./sigelo-agent-watch.ts');
      const sw = await startWatch({ identity: BW, who: 'host', quiet: true, print: () => {}, syncMs: 60000 });
      try {
        const opC = sw.contacts().find((x) => x.did === opDid || x.chain.includes(opDid ?? '#'));
        const st = opC ? await sw.send(opC.did, { model: 'x' }, 'sigelo-host-caps/0') : { status: 'none' };
        const tx = opC ? await sw.send(opC.did, 'text through the seat', '') : { status: 'none' };
        ok('…a standby host\'s settings to the operator: refused in one line ("settings and events are the seat\'s"); its text goes', st.status === 'refused' && /settings and events are the seat's/.test((st as { detail?: string }).detail ?? '') && tx.status !== 'refused', JSON.stringify([opC?.name, st, tx]));
      } finally { await sw.close(); }
      Object.assign(process.env, env(OP)); delete process.env['SIGELO_IDENTITY']; delete process.env['SIGELO_IDENTITY_PASSPHRASE_FILE'];
      try { process.kill(-seatW.pid!, 'SIGTERM'); } catch {}
      await sleep(1500);
    }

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

    // ---- automatic failover (opt-in; CLUSTER.md "Failover"). A failover minute lasts 2 s here; the seat checks its node's inbox
    // and the nodes their order boxes every 2 s. node-b holds the seat (epoch 2) and runs nothing: the relay says its session is gone.
    const fast = { SIGELO_FAILOVER_MINUTE_S: '2', SIGELO_SEAT_CHECK_S: '2', SIGELO_ORDER_POLL_S: '2' };
    Object.assign(process.env, env(OP), fast); delete process.env['SIGELO_IDENTITY']; delete process.env['SIGELO_IDENTITY_PASSPHRASE_FILE'];
    const { startWatch: watchAt } = await import('./sigelo-agent-watch.ts');
    const aSaid: string[] = [];
    ok('failover is off by default: the lists carry none', list(BW).failover === undefined && list(W).failover === undefined && list(BW).seat?.epoch === 2);
    // Failover goes on only once every live node said it takes a list carrying it (an older node refuses one, #7).
    const early = await cli(NB, ['device', 'cluster', 'failover', '1', '--identity', BW]);
    ok('device cluster failover 1 before the nodes said they take it: refused failover_unready, naming them; the list unchanged', early.status !== 0 && early.stderr.includes('failover_unready') && /node-[a-e]/.test(early.stderr) && list(BW).failover === undefined, early.stderr);
    await cli(NC, ['device', 'sync', '--identity', C, '--wait', '5']);
    // node-d (its scan refused) and node-e (offline here) will never say so: revoked as lost at the seat, as an operator would.
    for (const n of ['node-d', 'node-e']) await cli(NB, ['device', 'revoke', n, '--lost', '--identity', BW]);
    let wf = await watchAt({ identity: W, quiet: false, print: (l) => aSaid.push(l), syncMs: 1000 });
    await sleep(14000);
    await cli(NB, ['device', 'sync', '--identity', BW, '--wait', '5']);
    ok('…node-a (a FULL standby, the lowest index) watches the silent seat for 7 "minutes": no take, the seat stays node-b\'s', holder(W) === 'node-b' && list(W).seat?.epoch === 2, aSaid.join('\n'));
    const fo = await cli(NB, ['device', 'cluster', 'failover', '1', '--identity', BW]);
    ok('device cluster failover 1 at the seat (node-b): the signed list carries failover 1; the line names who takes (node-a)', fo.status === 0 && list(BW).failover === 1 && json(fo.stdout)['failover'] === 1 && /node-a takes it by force/.test(fo.stderr), fo.stdout + fo.stderr);
    const e1 = await Promise.race([wf.ended, sleep(120000).then(() => 'timeout')]);
    await wf.close();
    const tookSaid = aSaid.join('\n');
    writeFileSync(join(tmpdir(), 'sigelo-c2-failover-said.txt'), tookSaid);
    ok('failover after silence: node-a takes the list (failover 1), sees the seat silent a "minute" (the relay: its session gone; no word from it), takes it by force: epoch 3, failover kept',
      e1 === 'seat: here' && holder(W) === 'node-a' && list(W).seat?.epoch === 3 && list(W).failover === 1, `${e1}\n${aSaid.join('\n')}`);
    // ---- the return race: node-b (the old seat, epoch 2) and node-a (the new one, epoch 3) come back at once
    const bErr: string[] = [];
    const wbB = spawn('node', [CLI, 'watch', '--identity', BW], { env: { ...env(NB), ...fast }, cwd: NB, detached: true }); kids.push(wbB);
    wbB.stderr.on('data', (d) => { bErr.push(String(d)); }); wbB.stdout.on('data', (d) => { bErr.push(String(d)); });
    aSaid.length = 0;
    wf = await watchAt({ identity: W, quiet: false, print: (l) => aSaid.push(l), syncMs: 1000 });
    await until(() => /watching/.test(bErr.join('')), 60000);
    // node-b reads its node's inbox at its start (clusterRole) or, if the list was not there yet, at its seat check (a minute).
    // A forced take restarts every session, so the new list reaches node-b's node after one round trip of keys (its checks).
    const demoted = await until(() => /a standby node of/.test(bErr.join('')) || /the seat moved to node-a/.test(bErr.join('')), 330000);
    await sleep(2000);
    ok('the return race: both back at once, the higher epoch decides: node-b (epoch 2) reads epoch 3 and comes back a standby (at its start, or at its first seat check); node-a stays the seat',
      demoted && holder(BW) === 'node-a' && list(BW).seat?.epoch === 3 && holder(W) === 'node-a', bErr.join('') + aSaid.join('\n'));
    let told = '';
    let toldErr = '';
    for (let k = 0; k < 30 && !existsSync(join(OP, '.config', 'sigelo', 'me.local.cluster-notes.json')); k++) { const r = await cli(OP, ['inbox', '--operator', '--wait', '3']); told += r.stdout; toldErr += r.stderr; }
    writeFileSync(join(tmpdir(), 'sigelo-c2-told-err.txt'), toldErr);
    const notes = ((): Record<string, { text: string; epoch: number }> => { try { return readJ(join(OP, '.config', 'sigelo', 'me.local.cluster-notes.json')) as Record<string, { text: string; epoch: number }>; } catch { return {}; } })();
    ok('…the operator is told once, with the new seat\'s list: "node-a took the seat from node-b after 1 minute(s) … (automatic failover)", kept for its app (epoch 3)',
      notes[wDid ?? '']?.epoch === 3 && notes[wDid ?? '']!.text.startsWith('node-a took the seat from node-b after 1 minute(s)') && notes[wDid ?? '']!.text.includes('automatic failover'), `${JSON.stringify(notes)}\n${told.slice(-800)}\n${tookSaid}`);

    try { process.kill(-wbB.pid!, 'SIGTERM'); } catch {}
    await sleep(2000);
    // The seat's own check put far off (600 s): only the check at the head of every device round, before it acts on anything as
    // the seat, can find epoch 4 in time (before 0.1.27 it acted first and checked once a minute).
    process.env['SIGELO_SEAT_CHECK_S'] = '600';
    const ft = await cli(NB, ['device', 'seat', 'take', '--force', '--again', '--identity', BW]);
    ok('a forced take on node-b (sealed) while node-a runs as the seat (a cut-off seat\'s case): epoch 4, node-b; the list into node-a\'s order box though both log in as the worker', ft.status === 0 && holder(BW) === 'node-b' && list(BW).seat?.epoch === 4 && !ft.stderr.includes('the order boxes:'), ft.stdout + ft.stderr);
    // The bound is the return race's (330 s), not one minute: the release export's load once took longer.
    const e2 = await Promise.race([wf.ended, sleep(330000).then(() => 'timeout')]);
    process.env['SIGELO_SEAT_CHECK_S'] = fast.SIGELO_SEAT_CHECK_S;
    await wf.close();
    ok('…the running old seat finds epoch 4 in its node\'s inbox at the head of its next device round (its minute check 600 s away) and stops logging in as the worker: it demotes itself, the loser of the race', e2 === 'seat: node-b' && holder(W) === 'node-b', `${e2}\n${aSaid.join('\n')}\n${ft.stderr.slice(-1500)}`);
    const parked = readdirSync(join(OP, '.config', 'moadim')).filter((f) => /^sigelo\.wk\.local\.parked\.3(-\d+)?\.sgs$/.test(f)), seatLoc = readJ(W.replace(/\.json$/, '.seat.json'));
    ok('…its handover waited for the watcher to stop (nothing it took after the read is left behind): done at its close, its state parked (epoch 3), no handover left waiting (#21)',
      parked.length > 0 && seatLoc['handover'] === undefined && !existsSync(W.replace(/\.json$/, '.carrier.json')),
      `carrier file ${((f) => (existsSync(f) ? `left, written ${statSync(f).mtimeMs - (parked[0] ? statSync(join(OP, '.config', 'moadim', parked[0])).mtimeMs : 0)} ms after the park` : 'gone'))(W.replace(/\.json$/, '.carrier.json'))}; ${JSON.stringify(parked)} ${JSON.stringify(seatLoc)}\n${aSaid.join('\n')}`);
    await cli(CARL, ['send', 'wk', 'after the forced take']);
    let reached = '';
    for (let k = 0; k < 10 && !reached.includes('after the forced take'); k++) reached += (await cli(NB, ['inbox', '--identity', BW, '--wait', '3'])).stdout;
    ok('…carl\'s message after the take reaches the new seat (node-b)', reached.includes('after the forced take'), reached.slice(-600));

    // ---- Take the seat from the operator's app (POST /api/agents/seat): online (the seat gives), then forced (the node's order box)
    const UI = await import('./sigelo-agent-ui.ts'), { request } = await import('node:http');
    const page = await UI.startUi({ identity: join(OP, '.config', 'sigelo', 'me.local.json'), agents: join(OP, '.config', 'moadim'), carrier: { relay: 'relay.test', endpoints: relay.endpoints } });
    const call = (method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> => new Promise((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port: page.port, method, path, headers: { Host: `127.0.0.1:${page.port}`, 'X-Sigelo-Token': page.token, Origin: `http://127.0.0.1:${page.port}`, 'Content-Type': 'application/json' } }, (res) => {
        let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { let j = {}; try { j = JSON.parse(b) as Record<string, unknown>; } catch {} resolve({ status: res.statusCode ?? 0, body: j }); });
      });
      r.on('error', reject); r.end(body === undefined ? undefined : JSON.stringify(body));
    });
    const roster2 = (readJ(join(OP, '.config', 'sigelo', 'me.local.keeper.json')) as { workers: Record<string, { name: string }> }).workers, wi = Number(Object.entries(roster2).find(([, w]) => w.name === 'wk')![0]);
    try {
      const sErr: string[] = [];
      const ws = spawn('node', [CLI, 'watch', '--identity', BW], { env: { ...env(NB), ...fast }, cwd: NB, detached: true }); kids.push(ws);
      ws.stderr.on('data', (d) => { sErr.push(String(d)); }); ws.stdout.on('data', (d) => { sErr.push(String(d)); });
      let view: Record<string, unknown> = {};
      await until(() => { void call('GET', `/api/agents/cluster?worker=${wi}`).then((r) => { view = r.body; }); return view['seat'] === 'node-b' && view['epoch'] === 4; }, 90000);
      ok('GET /api/agents/cluster: the seat node-b (epoch 4), failover 1, the nodes as the seat told', view['seat'] === 'node-b' && view['epoch'] === 4 && view['failover'] === 1 && (view['nodes'] as { name: string }[])?.some((n) => n.name === 'node-a'), JSON.stringify(view));
      // The failover switch off from the app (POST /api/agents/failover): the seat signs it out of its list at its round.
      const off = await call('POST', '/api/agents/failover', { worker: wi, minutes: null });
      await until(() => { void call('GET', `/api/agents/cluster?worker=${wi}`).then((r) => { view = r.body; }); return view['failover'] === null; }, 120000);
      ok('POST /api/agents/failover {minutes: null}: an order to the seat; node-b signs failover out of its list, the app\'s view follows', off.status === 200 && list(BW).failover === undefined && view['failover'] === null, JSON.stringify([off, view]));
      const safe = await call('POST', '/api/agents/seat', { worker: wi, node: 'node-c' });
      ok('POST /api/agents/seat to a SAFE node: 409 device_seat', safe.status === 409 && (safe.body['error'] as { check?: string })?.check === 'device_seat', JSON.stringify(safe));
      const on = await call('POST', '/api/agents/seat', { worker: wi, node: 'node-a' });
      ok('POST /api/agents/seat {node-a}: the order goes to the seat', on.status === 200 && JSON.stringify(on.body['to']) === '["seat"]', JSON.stringify(on));
      // The seat acts at its round (a slow runner: minutes); node-a takes the seat up at its own sync, asked again if the first came early.
      await until(() => holder(BW) === 'node-a' && /operator's order/.test(sErr.join('')), 180000);
      await cli(OP, ['device', 'sync', '--identity', pool(OP, 'node-a'), '--wait', '5']);
      if (holder(W) !== 'node-a') { await until(() => holder(BW) === 'node-a', 30000); await cli(OP, ['device', 'sync', '--identity', pool(OP, 'node-a'), '--wait', '5']); }
      ok('phone-driven take, online: node-b\'s watcher (the seat) acts on the order at its round and gives the seat to node-a with its snapshot (epoch 5); node-a takes it up',
        holder(BW) === 'node-a' && list(BW).seat?.epoch === 5 && holder(W) === 'node-a' && /operator's order/.test(sErr.join('')), sErr.join(''));
      try { process.kill(-ws.pid!, 'SIGTERM'); } catch {}
      // node-a, the seat now, tells the operator at its round (its app's view follows).
      for (let k = 0; k < 10 && !(view['seat'] === 'node-a' && view['epoch'] === 5); k++) { await cli(OP, ['inbox', '--identity', W]); await sleep(2000); view = (await call('GET', `/api/agents/cluster?worker=${wi}`)).body; }
      ok('…the app\'s view follows once the new seat tells it: node-a, epoch 5', view['seat'] === 'node-a' && view['epoch'] === 5, JSON.stringify(view));
      // A returning seat whose node inbox cannot be read (#26): "unknown", never "the seat is here" on a list that may be stale.
      {
        const { takeLock } = await import('./sigelo-agent-ui.ts'), DVr = await import('./sigelo-agent-device.ts');
        const rel = takeLock(pool(OP, 'node-a'), 'watch');
        let got = '';
        try { await DVr.clusterRole(W); got = 'seat'; } catch (e) { got = (e as { check?: string }).check === 'seat_unknown' ? (e as Error).message : `other: ${(e as Error).message}`; } finally { rel(); }
        const after = await DVr.clusterRole(W);
        ok('a seat whose node inbox and order box are not read (its node file open elsewhere): seat_unknown, one line saying why; read, it is the seat again (#26)',
          got.startsWith('seat_unknown: watch: this node\'s device inbox or order box was not read') && got.includes('open in a watcher') && after?.kind === 'seat', `${got} ${JSON.stringify(after)}`);
      }
      // Forced: node-a holds the seat and runs nothing; node-b's watcher (a standby) opens its order box.
      const bOut: string[] = [];
      const wb = spawn('node', [CLI, 'watch', '--identity', BW], { env: { ...env(NB), ...fast }, cwd: NB, detached: true }); kids.push(wb);
      wb.stderr.on('data', (d) => { bOut.push(String(d)); }); wb.stdout.on('data', (d) => { bOut.push(String(d)); });
      const kick = (): void => { try { writeFileSync(B.replace(/\.json$/, '') + '.ui.kick', String(Date.now())); } catch {} };
      await until(() => { kick(); return existsSync(B.replace(/\.json$/, '.orders.json')); }, 90000);
      const f1 = await call('POST', '/api/agents/seat', { worker: wi, node: 'node-b', force: true });
      const recent = f1.status === 409 && (f1.body['error'] as { check?: string })?.check === 'seat_recent';
      ok('forced, the seat seen within the hour: 409 seat_recent, the CLI\'s sentence ("… was seen n minutes ago. Take the seat only if it is stopped or lost.")',
        recent && /^node-a was seen \d+ minutes ago\. Take the seat only if it is stopped or lost\.$/.test(String((f1.body['error'] as { message?: string }).message)), JSON.stringify(f1));
      const f2 = await call('POST', '/api/agents/seat', { worker: wi, node: 'node-b', force: true, again: true });
      ok('…again: true: the order to the seat and, sealed, to node-b\'s order box', f2.status === 200 && JSON.stringify(f2.body['to']) === '["seat","node"]', JSON.stringify(f2));
      const took = await until(() => { kick(); return holder(BW) === 'node-b'; }, 120000);
      ok('phone-driven take, forced: node-b\'s watcher reads the order box at its next round, the seat offline: it takes it by force (epoch 6)', took && list(BW).seat?.epoch === 6 && /operator's order/.test(bOut.join('')), bOut.join(''));
      const back = await cli(OP, ['inbox', '--identity', W]);
      ok('…node-a, back, refuses to log in as the worker: seat_elsewhere', back.status === 1 && back.stderr.includes('seat_elsewhere'), back.stderr);
      try { process.kill(-wb.pid!, 'SIGTERM'); } catch {}
      await sleep(1500);
      {
        const sOut: string[] = [];
        const ws2 = spawn('node', [CLI, 'watch', '--identity', BW], { env: { ...env(NB), ...fast }, cwd: NB, detached: true }); kids.push(ws2);
        ws2.stderr.on('data', (d) => { sOut.push(String(d)); }); ws2.stdout.on('data', (d) => { sOut.push(String(d)); });
        const up = await until(() => /watching/.test(sOut.join('')), 120000);
        await sleep(3000);
        const said = sOut.join('');
        ok('…its watcher started again, sealed: it runs as the seat (node-b, epoch 6), no passphrase or key error, nothing in plain hex', up && holder(BW) === 'node-b' && !/passphrase_|seat_unknown|key_mismatch|plain hex/.test(said) && !/a standby node of/.test(said), said);
        // A list-changing verb beside the running seat watcher: handed to it, run on its session (never busy, nothing stopped by
        // hand); without --identity, SIGELO_IDENTITY names the worker file (no help text)
        const fw = await cli(NB, ['device', 'cluster', 'failover', '3', '--identity', BW]);
        ok('device cluster failover 3 on node-b while its sealed watcher holds the session: handed to the watcher (via watcher), the list carries failover 3',
          fw.status === 0 && json(fw.stdout)['via'] === 'watcher' && json(fw.stdout)['failover'] === 3 && list(BW).failover === 3 && !fw.stderr.includes('busy'), fw.stdout + fw.stderr);
        const fe = await cli(NB, ['device', 'cluster', 'failover', 'off'], { env: { SIGELO_IDENTITY: BW } });
        const cs = await cli(NB, ['device', 'cluster', 'status'], { env: { SIGELO_IDENTITY: BW } });
        ok('…off, and cluster status, with SIGELO_IDENTITY and no --identity: the worker file taken (no help text); off through the watcher too',
          fe.status === 0 && json(fe.stdout)['via'] === 'watcher' && list(BW).failover === undefined && cs.status === 0 && json(cs.stdout)['worker'] === wDid && json(cs.stdout)['holder'] === 'node-b'
          && !(fe.stderr + cs.stderr).includes('device seat take --force [--again]'), fe.stdout + fe.stderr + cs.stdout + cs.stderr);
        try { process.kill(-ws2.pid!, 'SIGTERM'); } catch {}
      }
    } finally { await page.close(); }
  }
} finally {
  for (const k of kids) { try { process.kill(-k.pid!, 'SIGTERM'); } catch {} }
  await relay.close?.();
}
done(import.meta.filename);
