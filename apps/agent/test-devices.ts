// SPDX-License-Identifier: AGPL-3.0-only
// Devices end to end (DEVICES.md, apps/contact/device.mjs): HOMEs as machines, one loopback relay in this
// process. Online: `device add` refuses without a terminal for the words, prints SIGELO:DEV:…, the
// device scans it (text, and as a PNG through show-qr) and becomes worker i, attested 14 days, own;
// a "n" at the words gate sends nothing. Offline: `device add --offline` shows frames, then the
// words; the device reads the frames in any order (some first: pending), types wrong words then
// right ones, writes the identity 0600 and pairs through the 7-day invite. `device list` shows both.
// Neither label (sigelo-identity/0, sigelo-device/1) nor a key reaches any inbox.log. The terminal
// is a pty (python3's pty module); without python3 those checks SKIP.
// FULL (D2): a second computer online ("type FULL", the words, then the operator identity and K end
// to end), another offline with an OS keychain (a fake secret-tool on its PATH: the key and K sealed);
// the signed list synced to every device; revoke: a wipe answered (a SAFE and a FULL device), --lost
// for a FULL one (the steps printed), refusals.
// The seat (D3): an operator (device main after seat init) and two FULL devices, a contact paired as
// the operator; the standby refuses seat_elsewhere (invite, enrol, inbox, device add; ui starts as a standby) after reading
// its device inbox, yet signs as you; snapshots sent (as a file) and kept sealed; give, take (asked,
// answered at the seat's inbox), take --force (fresh epochs: messages both ways); device identities
// keep their own sessions throughout. Records (multi-device M1): the seat's contacts reach the standbys as
// records without a key; an edit on one reaches the seat and the other. M2: the seat writes a standby's edits back
// into its own files; the mirror reaches both standbys' history; a reply through the seat; a read mark's receipt. M3: after
// take --force the old seat comes back a standby (ui starts as one), hands over what it never passed on and its sessions.
//   node test-devices.ts   → ALL PASS test-devices.ts (n ok)
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { attest, canonicalize, decodeKey, keygen, verify } from 'sigelo';
import { agentIdentitySeed, keeperRoot, newRoot, recoveryCommitment, rootFromMnemonic } from 'sigelo/dist/keys.js';
import { CLI, done, hasRelay, NO_RELAY, ok, startTestRelay } from './test-helpers.ts';

if (!hasRelay()) {
  console.log(`SKIP devices end to end: ${NO_RELAY}`);
  done(import.meta.filename);
}
const python = spawnSync('python3', ['-c', 'import pty'], { encoding: 'utf8' }).status === 0;

const words = newRoot(), S = rootFromMnemonic(words), K = keeperRoot(S, 1), RC = recoveryCommitment(S);
const derived = (i: number) => {
  const seed = agentIdentitySeed(K, i, 0), key = keygen({ seed, recovery: RC, created: '1970-01-01T00:00:00Z', nonce: new Uint8Array(16) }).key;
  return { seed, ...keygen({ seed, recovery: RC, created: '1970-01-01T00:00:00Z', nonce: new Uint8Array(createHash('sha256').update(decodeKey(key)).digest().subarray(0, 16)) }) };
};

const D = mkdtempSync(join(tmpdir(), 'sigelo-devices-'));
// The vendor whose licences the relay takes: the sealed copy at the relay is Pro only (M4 below).
const VENDOR = keygen({ seed: new Uint8Array(32).fill(7), recovery: 'sha256:' + '0'.repeat(64), created: '1970-01-01T00:00:00Z', nonce: new Uint8Array(16) });
const relay = await startTestRelay(D, 'relay.test', VENDOR.did);
// A home may run with more (or other) variables: the keychain one gets a fake secret-tool on its PATH.
const extra: Record<string, Record<string, string>> = {};
const env = (home: string): Record<string, string> => {
  const e: Record<string, string> = { PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: home, SIGELO_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: JSON.stringify(relay.endpoints), ...extra[home] };
  for (const [k, v] of Object.entries(e)) if (v === '') delete e[k];
  return e;
};
type Run = { status: number | null; stdout: string; stderr: string };
// detached: a session of its own, so no controlling terminal (/dev/tty does not open).
const cli = (home: string, args: string[], o: { input?: string; onLine?: (l: string) => void; env?: Record<string, string> } = {}) => new Promise<Run>((resolve) => {
  const c = spawn('node', [CLI, ...args], { env: { ...env(home), ...o.env }, cwd: home, detached: true });
  let stdout = '', stderr = '', onLine = o.onLine;
  c.stdout.on('data', (d) => { stdout += d; if (onLine && stdout.includes('\n')) { onLine(stdout.split('\n')[0]!); onLine = undefined; } });
  c.stderr.on('data', (d) => { stderr += d; });
  c.on('close', (status) => resolve({ status, stdout, stderr }));
  c.stdin.end(o.input ?? '');
});
// In a pty: each [regex, reply] answers the first output matching it, in order. → all output, the exit code.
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
const inPty = (home: string, args: string[], steps: [string, string][], more: Record<string, string> = {}) => new Promise<Run>((resolve) => {
  const c = spawn('python3', ['-I', DRIVER, JSON.stringify(steps), 'node', CLI, ...args], { env: { ...env(home), ...more }, cwd: home });
  let stdout = '';
  c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stdout += d; });
  c.on('close', (status) => resolve({ status, stdout: stdout.replace(/\r/g, ''), stderr: '' }));
});
const verbose = (what: string, r: Run): void => { if (process.env['SIGELO_TEST_VERBOSE'] === '1') console.log(`  ${what} exit ${r.status}\n${r.stdout}${r.stderr}`.replace(/^/gm, '  | ')); };
const waitFor = (get: () => string) => new Promise<void>((r) => { const t = setInterval(() => { if (get()) { clearInterval(t); r(); } }, 50); });

const OP = mkdtempSync(join(tmpdir(), 'sigelo-dev-op-')), PHONE = mkdtempSync(join(tmpdir(), 'sigelo-dev-phone-')), TAB = mkdtempSync(join(tmpdir(), 'sigelo-dev-tab-')), X = mkdtempSync(join(tmpdir(), 'sigelo-dev-x-'));
const LAP = mkdtempSync(join(tmpdir(), 'sigelo-dev-lap-')), DESK = mkdtempSync(join(tmpdir(), 'sigelo-dev-desk-'));
// The seat (D3): a third operator, two FULL devices, a contact.
const OP3 = mkdtempSync(join(tmpdir(), 'sigelo-dev-op3-')), ALPHA = mkdtempSync(join(tmpdir(), 'sigelo-dev-alpha-')), BETA = mkdtempSync(join(tmpdir(), 'sigelo-dev-beta-')), CARL = mkdtempSync(join(tmpdir(), 'sigelo-dev-carl-'));
const CONTACT = join(dirname(fileURLToPath(import.meta.url)), '..', 'contact');
const meOf = (h: string): string => join(h, '.config', 'sigelo', 'me.local.json');
const readJ = (f: string): Record<string, unknown> => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
// secret-tool as a Secret Service answers it, items in $HOME/.fake-keyring (lookup, store, clear).
const FAKE = join(DESK, 'bin');
mkdirSync(FAKE, { recursive: true });
writeFileSync(join(FAKE, 'secret-tool'), `#!/bin/sh
d="$HOME/.fake-keyring"; mkdir -p "$d"
case "$1" in
  lookup) [ -f "$d/$5" ] && cat "$d/$5" && exit 0; exit 1;;
  store) cat > "$d/$6"; exit 0;;
  clear) rm -f "$d/$5"; exit 0;;
esac
exit 2
`, { mode: 0o755 });
extra[DESK] = { PATH: `${FAKE}:${process.env['PATH'] ?? ''}`, SIGELO_KEY_PROVIDER: '' };
const human = join(OP, '.config', 'sigelo', 'me.local.json'), kfile = human.replace(/\.json$/, '.keeper.json');
const pool = (h: string, n: string): string => join(h, '.config', 'moadim', `sigelo.${n}.local.json`);
const contactsOf = (f: string) => (JSON.parse(readFileSync(f.replace(/\.json$/, '.contacts.json'), 'utf8')) as { contacts: Record<string, { did: string; revoked: boolean; tier: string; name: string }> }).contacts;
const json = (s: string): Record<string, unknown> => { try { return JSON.parse(s.slice(s.indexOf('{'))) as Record<string, unknown>; } catch { return {}; } };
const now = (): number => Math.floor(Date.now() / 1000);

try {
  const kp = await cli(OP, ['keeper', '--from-words'], { input: words });
  ok('keeper --from-words: the operator identity and K_1', kp.status === 0 && existsSync(kfile), kp.stderr);

  // ---- online
  const noTty = await cli(OP, ['device', 'add', '--name', 'phone']);
  ok('device add without a terminal: refused device_words, exit 1, says --yes-words-checked; nothing issued', noTty.status === 1 && noTty.stderr.includes('device_words') && noTty.stderr.includes('--yes-words-checked')
    && Object.keys((JSON.parse(readFileSync(kfile, 'utf8')) as { workers: object }).workers).length === 0, noTty.stderr);
  ok('device add --name Bad!: usage, exit 2', (await cli(OP, ['device', 'add', '--name', 'Bad!'])).status === 2);
  ok('device show-qr with nothing pending: exit 1', ((r) => r.status === 1 && r.stderr.includes('device_qr'))(await cli(OP, ['device', 'show-qr'])));
  let qr = '';
  const add = cli(OP, ['device', 'add', '--name', 'phone', '--yes-words-checked', '--wait', '90'], { onLine: (l) => { qr = l.trim(); } });
  await Promise.race([waitFor(() => qr), add]);
  ok(`device add prints the online QR text first (${qr}: a relay-tagged code off the default relay), at most 60 characters`, /^SIGELO:DEV:[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}:RELAY\.TEST$/.test(qr) && qr.length <= 60, qr);
  const pngDir = join(PHONE, 'shots'), sq = await cli(OP, ['device', 'show-qr', '--png', pngDir]);
  const png = existsSync(pngDir) ? readdirSync(pngDir).map((f) => join(pngDir, f))[0] : undefined;
  ok('device show-qr: the same text, and a PNG of it (0600)', sq.status === 0 && sq.stdout.trim() === qr && png !== undefined && (statSync(png).mode & 0o777) === 0o600, sq.stderr);
  const scan = await cli(PHONE, ['device', 'scan', '--image', png!, '--name', 'phone', '--wait', '90']);
  const op1 = await add;
  verbose('device add (online)', op1); verbose('device scan (online)', scan);
  const w0 = derived(0), file0 = pool(PHONE, 'phone');
  ok('device scan --image (the PNG, read built in): exit 0, the device is worker 0, derived from the root', scan.status === 0 && json(scan.stdout)['did'] === w0.did && json(scan.stdout)['worker'] === 0, scan.stderr + scan.stdout);
  ok('device add: exit 0, rank safe, worker 0, ours, own', op1.status === 0 && op1.stdout.includes('"rank": "safe"') && json(op1.stdout.split('\n').slice(1).join('\n'))['did'] === w0.did
    && json(op1.stdout.split('\n').slice(1).join('\n'))['tier'] === 'own', op1.stdout + op1.stderr);
  ok('both sides show the same four words', ((a, b) => a !== undefined && a === b)(/its four words: (\w+ \w+ \w+ \w+)/.exec(op1.stderr)?.[1], /Check with them: (\w+ \w+ \w+ \w+)/.exec(scan.stderr)?.[1]), op1.stderr + scan.stderr);
  // Review 2026-10-28 (LOW): the flag is no comparison; nothing claims one happened.
  ok('device add --yes-words-checked: says the words were NOT compared and how to revoke on a mismatch; words_checked false in the JSON', op1.stderr.includes('NOT compared') && op1.stderr.includes('device revoke phone')
    && json(op1.stdout.split('\n').slice(1).join('\n'))['words_checked'] === false, op1.stderr);
  const st0 = JSON.parse(readFileSync(file0, 'utf8')) as { secret: string; attestations: { body: { iat: number; exp: number } }[] };
  ok('the device file: 0600, worker 0\'s key, an operator attestation of 14 days', (statSync(file0).mode & 0o777) === 0o600 && st0.secret === Buffer.from(w0.seed).toString('hex')
    && st0.attestations[0]!.body.exp - st0.attestations[0]!.body.iat === 14 * 86400);
  const bun = spawnSync('node', [CLI, 'bundle'], { env: { ...env(PHONE), SIGELO_IDENTITY: file0 }, encoding: 'utf8' });
  const v = verify(JSON.parse(bun.stdout) as never, now());
  ok('offline: the device\'s bundle verifies its attestation by the operator', v.did === w0.did && Object.values(v.attestations)[0]?.[0]?.ctx === 'sigelo-relay/operator');
  ok('the roster: worker 0 placed "device", rank safe, online', ((w) => w?.placed === 'device' && w.rank === 'safe' && w.via === 'online')((JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, { placed: string; rank: string; via: string }> }).workers['0']));
  const sq2 = await cli(OP, ['device', 'show-qr']);
  ok('show-qr after the device was added: nothing pending', sq2.status === 1);
  const again = await cli(X, ['device', 'scan', qr, '--wait', '2']);
  ok('the same QR a second time: refused (park_unknown), no identity left', again.status === 1 && again.stderr.includes('park_unknown') && !existsSync(pool(X, 'device')), again.stderr);
  ok('device scan of a frame-less nonsense text: refused scan_text', ((r) => r.status === 1 && r.stderr.includes('scan_text'))(await cli(X, ['device', 'scan', 'not a code at all'])));
  ok('device scan of a JPEG without zbarimg: scan_format', await (async () => {
    const f = join(X, 'x.jpg'); writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0]));
    const r = await cli(X, ['device', 'scan', '--image', f]);
    return r.status === 1 && r.stderr.includes('scan_format');
  })());

  // ---- the words gate on a terminal
  if (python) {
    let qrN = '';
    const no = inPty(OP, ['device', 'add', '--name', 'nope', '--wait', '60'], [['\\[y/N\\] ', 'n\r']]);
    // The pty's output comes at the end: read the code from the pending show-qr file instead.
    await waitFor(() => { try { qrN = (JSON.parse(readFileSync(human.replace(/\.json$/, '.device-qr.json'), 'utf8')) as { qr: string }).qr; } catch {} return qrN; });
    const sN = await cli(X, ['device', 'scan', qrN, '--name', 'nope', '--wait', '20']);
    const rN = await no;
    verbose('add (n)', rN); verbose('scan (n)', sN);
    ok('the words gate: "n" on the terminal → exit 1, nothing sent, the roster entry dropped', rN.status === 1 && rN.stdout.includes('Do its words read:') && rN.stdout.includes('nothing was sent')
      && !(JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, { name: string }> }).workers['1'], rN.stdout);
    ok('…and the device got no identity (exit 3, pending)', sN.status === 3 && !existsSync(pool(X, 'nope')), sN.stderr);
    let qrY = '';
    const yes = inPty(OP, ['device', 'add', '--name', 'pad', '--wait', '60'], [['\\[y/N\\] ', 'y\r']]);
    await waitFor(() => { try { qrY = (JSON.parse(readFileSync(human.replace(/\.json$/, '.device-qr.json'), 'utf8')) as { qr: string }).qr; } catch {} return qrY !== qrN ? qrY : ''; });
    const sY = await cli(X, ['device', 'scan', qrY, '--name', 'pad', '--wait', '60']);
    const rY = await yes;
    verbose('add (y)', rY); verbose('scan (y)', sY);
    ok('the words gate: "y" on the terminal → the device is worker 1', rY.status === 0 && sY.status === 0 && json(sY.stdout)['did'] === derived(1).did && rY.stdout.includes(/Check with them: (\w+ \w+ \w+ \w+)/.exec(sY.stderr)?.[1] ?? '#'), rY.stdout + sY.stderr);
  } else console.log('  SKIP the words gate on a terminal: no python3 (pty)');

  // ---- offline
  if (python) {
    const off = await inPty(OP, ['device', 'add', '--name', 'tab', '--offline', '--paged'], [['Enter: the next frame ', '\r'], ['Enter: the words', '\r'], ['Press Enter once typed', '\r']]);
    verbose('add --offline', off);
    const frames = off.stdout.split('\n').filter((l) => /^SGD1\d{4}/.test(l));
    const sixWords = /The words for tab[^\n]*\n\n\s+([a-z]+(?: [a-z]+){5})\n/.exec(off.stdout)?.[1];
    ok(`device add --offline: exit 0, ${frames.length} frames (an 80-column terminal), then six words`, off.status === 0 && frames.length >= 2 && sixWords !== undefined && off.stdout.indexOf(sixWords) > off.stdout.lastIndexOf('frame '), off.stdout.slice(-1500));
    const w1 = derived(2), tabFile = pool(TAB, 'tab');
    ok('no frame and the words in one screen: the screen is cleared between them', /frame \d+ of \d+[\s\S]*\x1b\[2J[\s\S]*The words for tab/.test(off.stdout));
    const part = await cli(TAB, ['device', 'scan', '--text', frames.at(-1)!, '--name', 'tab']);
    ok(`one frame first: exit 3, "1 of ${frames.length}", kept`, part.status === 3 && part.stderr.includes(`1 of ${frames.length} frames`), part.stderr);
    // The operator connects once, so the invite's topic is claimed before the device answers it.
    await cli(OP, ['inbox', '--operator']);
    const rest = frames.slice(0, -1).reverse().join('\n');
    const sc = await inPty(TAB, ['device', 'scan', '--text', rest, '--name', 'tab', '--wait', '20'], [['not shown here\\): ', 'abandon ability able about above absent\r'], ['not shown here\\): ', `${sixWords?.toUpperCase()}\r`]]);
    verbose('scan --offline', sc);
    ok('the rest of the frames, reversed: wrong words refused (device_words, try 1 of 3), the right ones (upper case) open it', sc.stdout.includes('device_words') && sc.stdout.includes('try 1 of 3') && (sc.status === 0 || sc.status === 3), sc.stdout);
    ok('the words are not echoed', !sc.stdout.includes(sixWords ?? '#') && !sc.stdout.includes('abandon ability'));
    const tab = existsSync(tabFile) ? JSON.parse(readFileSync(tabFile, 'utf8')) as { secret: string; provider: string } : null;
    ok('device scan offline: worker 2, derived from the root, written 0600 (provider file here)', tab?.secret === Buffer.from(w1.seed).toString('hex') && tab.provider === 'file' && (statSync(tabFile).mode & 0o777) === 0o600
      && sc.stdout.includes(`worker 2 (${w1.did})`), sc.stdout);
    const fin = await cli(TAB, ['device', 'scan', '--finish', '--into', tabFile]);
    ok('device scan --finish with the invite answered already: nothing pending', fin.status === 0 && fin.stderr.includes('nothing pending'), fin.stderr);
    const tabEnv = { ...env(TAB), SIGELO_IDENTITY: tabFile };
    const opDid = (JSON.parse(spawnSync('node', [CLI, 'whoami', '--operator'], { env: env(OP), encoding: 'utf8' }).stdout) as { did: string }).did;
    const paired = (): boolean => existsSync(tabFile.replace(/\.json$/, '.contacts.json')) && Object.values(contactsOf(tabFile)).some((c) => c.did === opDid && !c.revoked);
    // Each side reads in turn until the pairing is complete on the device (a loaded machine takes more rounds).
    for (let k = 0; k < 8 && !paired(); k++) { await cli(OP, ['inbox', '--operator']); await cli(TAB, ['inbox', '--identity', tabFile]); }
    const tc = spawnSync('node', [CLI, 'contacts'], { env: tabEnv, encoding: 'utf8' });
    ok('the device paired with the operator through the 7-day invite', (JSON.parse(tc.stdout || '{}') as { contacts?: { did: string }[] }).contacts?.some((c) => c.did === opDid) === true, tc.stdout + tc.stderr);
    const ls = await cli(OP, ['device', 'list', '--json']);
    const devs = (json(ls.stdout)['devices'] ?? []) as { name: string; worker: number; rank: string; paired: boolean; ours: boolean; tier: string; via: string }[];
    ok('device list --json: phone, pad (online) and tab (offline), all safe, paired, ours, own', ls.status === 0 && devs.map((d) => `${d.name}:${d.worker}:${d.rank}:${d.via}:${d.paired}:${d.ours}:${d.tier}`).join() === 'phone:0:safe:online:true:true:own,pad:1:safe:online:true:true:own,tab:2:safe:offline:true:true:own', ls.stdout + ls.stderr);
    const lt = await cli(OP, ['device', 'list']);
    ok('device list: one line a device', lt.status === 0 && lt.stdout.trim().split('\n').length === 3 && lt.stdout.includes('tab') && lt.stdout.includes('paired'), lt.stdout);
    ok('device add --offline without a terminal: refused device_tty', ((r) => r.status === 1 && r.stderr.includes('device_tty'))(await cli(OP, ['device', 'add', '--name', 'z', '--offline'])));
    ok('device add --name tab again: device_name_taken', ((r) => r.status === 1 && r.stderr.includes('device_name_taken'))(await cli(OP, ['device', 'add', '--name', 'tab', '--yes-words-checked'])));
  } else console.log('  SKIP offline add and scan: no python3 (pty)');


  // ---- FULL (D2): a second computer online, another offline with a keychain; the list; revoke
  if (python) {
    const opMe = readJ(human) as { secret: string; genesis: object }, opDid = (JSON.parse(spawnSync('node', [CLI, 'whoami', '--operator'], { env: env(OP), encoding: 'utf8' }).stdout) as { did: string }).did;
    const K1 = (readJ(kfile) as { root_hex: string }).root_hex;
    ok('device add --full --yes-words-checked: usage (FULL is confirmed on the terminal), exit 2', (await cli(OP, ['device', 'add', '--name', 'lap', '--full', '--yes-words-checked'])).status === 2);
    ok('device add --full without a terminal: device_tty', ((r) => r.status === 1 && r.stderr.includes('device_tty'))(await cli(OP, ['device', 'add', '--name', 'lap', '--full'])));
    const nf = await inPty(OP, ['device', 'add', '--name', 'lap', '--full'], [['Type FULL to go on: ', 'full\r']]);
    ok('device add --full, "full" typed (not FULL): device_full, exit 1, nothing issued', nf.status === 1 && nf.stdout.includes('device_full') && !existsSync(human.replace(/\.json$/, '.device-qr.json'))
      && !Object.values((readJ(kfile) as { workers: Record<string, { name: string }> }).workers).some((w) => w.name === 'lap'), nf.stdout);

    let qrF = '';
    const addF = inPty(OP, ['device', 'add', '--name', 'lap', '--full', '--wait', '90'], [['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']]);
    await waitFor(() => { try { qrF = (readJ(human.replace(/\.json$/, '.device-qr.json')) as { qr: string }).qr; } catch {} return qrF; });
    const scF = await cli(LAP, ['device', 'scan', qrF, '--name', 'lap', '--wait', '90']);
    const rF = await addF;
    verbose('add --full', rF); verbose('scan (full)', scF);
    const lapMe = meOf(LAP);
    ok('device add --full online: "type FULL", the words, exit 0, rank full, the list sent', rF.status === 0 && rF.stdout.includes('Type FULL') && rF.stdout.includes('Do its words read:') && /"rank": "full"/.test(rF.stdout) && rF.stdout.includes('sent lap your identity and keeper root'), rF.stdout);
    ok('device scan on the second computer: exit 0, worker 3, and your identity is there', scF.status === 0 && json(scF.stdout)['worker'] === 3 && scF.stderr.includes('your identity is here now') && existsSync(lapMe), scF.stderr + scF.stdout);
    const lm = existsSync(lapMe) ? readJ(lapMe) as { secret: string; genesis: object; provider: string } : null, lk = existsSync(lapMe.replace(/\.json$/, '.keeper.json')) ? readJ(lapMe.replace(/\.json$/, '.keeper.json')) as { root_hex: string; workers: Record<string, { name: string }> } : null;
    ok('…the operator file: the same key and genesis, 0600 (provider file here)', lm?.secret === opMe.secret && canonicalize(lm.genesis) === canonicalize(opMe.genesis) && lm.provider === 'file' && (statSync(lapMe).mode & 0o777) === 0o600);
    ok('…the keeper file: K_1, the roster with lap', lk?.root_hex === K1 && Object.values(lk.workers).some((w) => w.name === 'lap') && (statSync(lapMe.replace(/\.json$/, '.keeper.json')).mode & 0o777) === 0o600);
    const lapW = spawnSync('node', [CLI, 'whoami', '--operator'], { env: env(LAP), encoding: 'utf8' });
    ok('…and it is you there: whoami --operator on the second computer is your DID', (JSON.parse(lapW.stdout || '{}') as { did?: string }).did === opDid, lapW.stderr);
    const lapList = readJ(lapMe.replace(/\.json$/, '.devices.json')) as { seq: number; devices: { name: string; rank: string }[] };
    ok('…the signed list beside it (and beside its device file), lap rank full', lapList.devices.some((d) => d.name === 'lap' && d.rank === 'full') && existsSync(pool(LAP, 'lap').replace(/\.json$/, '.devices.json')));

    // A FULL scan cut off once its device is placed and paired (before the list and the identity: its next login, the second proof
    // of work): the hint at the cut; device status says what is missing; device scan --finish goes on from there (nothing started over).
    {
      const CUT = mkdtempSync(join(tmpdir(), 'sigelo-dev-cut-')), into = pool(CUT, 'cutlap');
      let qrC = '';
      rmSync(human.replace(/\.json$/, '.device-qr.json'), { force: true });
      const addC = inPty(OP, ['device', 'add', '--name', 'cutlap', '--full', '--wait', '150'], [['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']]);
      await waitFor(() => { try { qrC = (readJ(human.replace(/\.json$/, '.device-qr.json')) as { qr: string }).qr; } catch {} return qrC; });
      const sc = spawn('node', [CLI, 'device', 'scan', qrC, '--name', 'cutlap', '--wait', '90'], { env: env(CUT), cwd: CUT, detached: true });
      let cutErr = '';
      sc.stderr.on('data', (d) => { cutErr += d; }); sc.stdout.on('data', () => {});
      const closed = new Promise<number | null>((r) => sc.on('close', (st) => r(st)));
      await waitFor(() => (cutErr.includes('this device\'s identity:') ? 'y' : ''));
      process.kill(-sc.pid!, 'SIGTERM');
      const cutCode = await closed;
      ok('device scan cut (SIGTERM) once the device is placed: exit 143, the hint names scan --finish --into <file>', cutCode === 143 && cutErr.includes(`sigelo-agent device scan --finish --into ${into}`), `${cutCode} ${cutErr.slice(-600)}`);
      const st = await cli(CUT, ['device', 'status', '--identity', into]);
      const sj = json(st.stdout) as { pending?: string | null; list?: number | null };
      ok('device status on the cut device: its list not here yet (pending list or enrol), and the line to go on (scan --finish)', (existsSync(meOf(CUT)) || (st.status === 0 && sj.pending === 'list' && sj.list === null && st.stderr.includes(`device scan --finish --into ${into}`))), st.stdout + st.stderr);
      const fin = await cli(CUT, ['device', 'scan', '--finish', '--into', into, '--wait', '90']);
      const rC = await addC;
      verbose('add (cut)', rC); verbose('scan --finish (cut)', fin);
      const cm = existsSync(meOf(CUT)) ? readJ(meOf(CUT)) as { secret: string } : null;
      ok('device scan --finish: taken up from the device file (not refused enrol_exists, not a new device), the list and your identity here', fin.status === 0 && !fin.stderr.includes('enrol_exists') && cm?.secret === opMe.secret
        && existsSync(into.replace(/\.json$/, '.devices.json')) && rC.status === 0 && Object.values((readJ(kfile) as { workers: Record<string, { name: string }> }).workers).filter((w) => w.name === 'cutlap').length === 1, fin.stdout + fin.stderr + rC.stdout.slice(-600));
      const st2 = await cli(CUT, ['device', 'status', '--identity', into]);
      ok('…device status after: nothing pending, rank full, the identity here', st2.status === 0 && json(st2.stdout)['pending'] === null && json(st2.stdout)['rank'] === 'full' && json(st2.stdout)['identity_here'] === true, st2.stdout + st2.stderr);
    }

    // Offline FULL into a home whose OS keychain answers (the fake secret-tool): key and K sealed.
    const steps: [string, string][] = [['Type FULL to go on: ', 'FULL\r'], ...Array.from({ length: 8 }, (): [string, string] => ['Enter: the (next frame|words)|Press Enter once typed', '\r'])];
    const offF = await inPty(OP, ['device', 'add', '--name', 'desk', '--full', '--offline', '--paged'], steps);
    verbose('add --full --offline', offF);
    const fr = offF.stdout.split('\n').filter((l) => /^SGD1\d{4}/.test(l)), w6 = /The words for desk[^\n]*\n\n\s+([a-z]+(?: [a-z]+){5})\n/.exec(offF.stdout)?.[1];
    ok(`device add --full --offline: exit 0, ${fr.length} frames, then the words`, offF.status === 0 && fr.length >= 2 && w6 !== undefined && /"rank": "full"/.test(offF.stdout), offF.stdout.slice(-1500));
    ok('…neither your key nor K_1 in the frames', !fr.join('').includes(K1.toUpperCase()) && !offF.stdout.includes(K1) && !offF.stdout.includes(opMe.secret));
    await cli(OP, ['inbox', '--operator']);
    const scD = await inPty(DESK, ['device', 'scan', '--text', fr.join('\n'), '--name', 'desk', '--wait', '20'], [['not shown here\\): ', `${w6}\r`]]);
    verbose('scan --full offline', scD);
    const deskMe = meOf(DESK), dm = existsSync(deskMe) ? readJ(deskMe) as { provider: string; secret: { provider?: string } | string } : null;
    const dk = existsSync(deskMe.replace(/\.json$/, '.keeper.json')) ? readJ(deskMe.replace(/\.json$/, '.keeper.json')) as { root_hex?: string; root?: { provider: string }; provider?: string } : null;
    ok('device scan --full offline: exit 0 or 3, the device file and your identity written', (scD.status === 0 || scD.status === 3) && existsSync(pool(DESK, 'desk')) && dm !== null && scD.stdout.includes('your identity is here now'), scD.stdout);
    ok('…a keychain answers: your key sealed (provider keychain), K sealed (root, no root_hex)', dm?.provider === 'keychain' && typeof dm.secret === 'object' && dk?.provider === 'keychain' && dk.root?.provider === 'keychain' && dk.root_hex === undefined
      && !readFileSync(deskMe.replace(/\.json$/, '.keeper.json'), 'utf8').includes(K1) && !readFileSync(deskMe, 'utf8').includes(opMe.secret));
    ok('…one keychain item for your DID, one for the device\'s', existsSync(join(DESK, '.fake-keyring', opDid)) && readdirSync(join(DESK, '.fake-keyring')).length === 2);
    const kd = spawnSync('node', [CLI, 'keeper'], { env: env(DESK), encoding: 'utf8' }), dw = spawnSync('node', [CLI, 'whoami', '--operator'], { env: env(DESK), encoding: 'utf8' });
    ok('…unsealed where used: keeper on that machine reads K_1 (its roster has desk), whoami --operator is you', kd.status === 0 && (JSON.parse(kd.stdout || '{}') as { workers?: { name: string }[] }).workers?.some((w) => w.name === 'desk') === true && (JSON.parse(dw.stdout || '{}') as { did?: string }).did === opDid, kd.stderr + dw.stderr);
    // The device pairs through its invite: each side reads until it has.
    const deskFile = pool(DESK, 'desk'), dpaired = (): boolean => existsSync(deskFile.replace(/\.json$/, '.contacts.json')) && Object.values(contactsOf(deskFile)).some((c) => c.did === opDid && !c.revoked);
    for (let k = 0; k < 8 && !dpaired(); k++) { await cli(OP, ['inbox', '--operator']); await cli(DESK, ['inbox', '--identity', deskFile]); }
    ok('…and the offline FULL device paired with you', dpaired());

    // The list: signed by you, sent to every device, taken; again: nothing new.
    const sy = await cli(OP, ['device', 'sync']);
    const opList = readJ(human.replace(/\.json$/, '.devices.json')) as { seq: number; devices: { name: string; rank: string }[]; sig: string };
    ok(`device sync: the list (seq ${opList.seq}: phone, pad, tab, lap, cutlap, desk) to each paired device`, sy.status === 0 && json(sy.stdout)['synced'] === 6 && opList.devices.map((d) => `${d.name}:${d.rank}`).join() === 'phone:safe,pad:safe,tab:safe,lap:full,cutlap:full,desk:full', sy.stdout + sy.stderr);
    const phoneFile = pool(PHONE, 'phone'), ps = await cli(PHONE, ['device', 'sync', '--identity', phoneFile, '--wait', '15']);
    ok('a SAFE device takes it: device sync --identity, the list beside its file, the same signature', ps.status === 0 && (readJ(phoneFile.replace(/\.json$/, '.devices.json')) as { sig: string }).sig === opList.sig, ps.stderr + ps.stdout);
    const ps2 = await cli(PHONE, ['device', 'sync', '--identity', phoneFile, '--wait', '0']);
    ok('…a second sync with nothing new: exit 0', ps2.status === 0, ps2.stderr);
    const ls2 = await cli(LAP, ['device', 'sync', '--identity', pool(LAP, 'lap'), '--wait', '15']);
    ok('a FULL device takes it too, and keeps it beside your identity there', ls2.status === 0 && (readJ(lapMe.replace(/\.json$/, '.devices.json')) as { sig: string }).sig === opList.sig, ls2.stderr);

    // Revoke a reachable device (9.1): wipe, wiped, forgotten.
    const padFile = pool(X, 'pad');
    const rv = cli(OP, ['device', 'revoke', 'pad', '--wait', '40']);
    await new Promise((r) => setTimeout(r, 2000));
    const ws = await cli(X, ['device', 'sync', '--identity', padFile, '--wait', '20']);
    const rvr = await rv;
    verbose('revoke pad', rvr); verbose('sync pad', ws);
    ok('device revoke pad: the device wiped itself and answered; forgotten here', rvr.status === 0 && json(rvr.stdout)['wiped'] === true && json(rvr.stdout)['forgot'] === true && ws.stderr.includes('revoked this device') && !existsSync(padFile), rvr.stdout + rvr.stderr + ws.stderr);
    ok('…its contact gone here, the list marks it revoked', !Object.values(contactsOf(human)).some((c) => c.did === derived(1).did && !c.revoked) && (readJ(human.replace(/\.json$/, '.devices.json')) as { devices: { name: string; revoked?: number }[] }).devices.find((d) => d.name === 'pad')?.revoked !== undefined);
    ok('device revoke pad again: device_revoked, exit 1', ((r) => r.status === 1 && r.stderr.includes('device_revoked'))(await cli(OP, ['device', 'revoke', 'pad'])));
    ok('device revoke nobody: device_unknown', ((r) => r.status === 1 && r.stderr.includes('device_unknown'))(await cli(OP, ['device', 'revoke', 'nobody'])));

    // A FULL device wiped: its identity, your identity and K there, all gone.
    const rd = cli(OP, ['device', 'revoke', 'desk', '--wait', '40']);
    await new Promise((r) => setTimeout(r, 2000));
    const wd = await cli(DESK, ['device', 'sync', '--identity', deskFile, '--wait', '20']);
    const rdr = await rd;
    verbose('revoke desk', rdr); verbose('sync desk', wd);
    ok('device revoke desk (FULL): wiped; your identity, keeper and list gone from it', rdr.status === 0 && json(rdr.stdout)['wiped'] === true && !existsSync(deskFile) && !existsSync(meOf(DESK)) && !existsSync(meOf(DESK).replace(/\.json$/, '.keeper.json')) && !existsSync(meOf(DESK).replace(/\.json$/, '.devices.json')), rdr.stdout + rdr.stderr + wd.stderr);

    // Lost (9.2): revoked and forgotten at once; the steps with the words printed.
    const lo = await cli(OP, ['device', 'revoke', 'lap', '--lost']);
    const lj = json(lo.stdout) as { forgot?: boolean; steps?: { now: string[]; words: string[] } };
    ok('device revoke lap --lost (FULL): exit 0, forgotten now, five steps with the words (operator recovery n+1, K_2, …)', lo.status === 0 && lj.forgot === true && lj.steps?.words.length === 5 && lo.stderr.includes('--identity-n 1') && lo.stderr.includes('--keeper 2'), lo.stdout + lo.stderr);
    ok('…not one of them run: your identity here unchanged', (readJ(human) as { secret: string }).secret === opMe.secret);
    const lt2 = await cli(OP, ['device', 'revoke', 'tab', '--lost']);
    ok('device revoke tab --lost (SAFE): one optional step (recover worker 2 at rotation 1)', lt2.status === 0 && (json(lt2.stdout) as { steps?: { words: string[] } }).steps?.words.length === 1 && lt2.stderr.includes('--agent 2 --keeper 1 --n 1'), lt2.stderr);
    const ps3 = await cli(PHONE, ['device', 'sync', '--identity', phoneFile, '--wait', '15']);
    const pl = readJ(phoneFile.replace(/\.json$/, '.devices.json')) as { seq: number; devices: { name: string; revoked?: number }[] };
    ok('the phone takes the newest list: pad, desk, lap, tab revoked; itself not', ps3.status === 0 && pl.seq === (readJ(human.replace(/\.json$/, '.devices.json')) as { seq: number }).seq
      && pl.devices.filter((d) => d.revoked !== undefined).map((d) => d.name).sort().join() === 'desk,lap,pad,tab', ps3.stderr + JSON.stringify(pl));
    const lsj = await cli(OP, ['device', 'list', '--json']);
    ok('device list --json: lap full revoked, phone live', ((d) => d.find((x) => x.name === 'lap')?.rank === 'full' && !!d.find((x) => x.name === 'lap')?.revoked && d.find((x) => x.name === 'phone')?.revoked === null)((json(lsj.stdout)['devices'] ?? []) as { name: string; rank: string; revoked: number | null }[]), lsj.stdout);
    // The 10-minute window ran out after the words (add's clock read 11 minutes on right after the "y"): nothing went, and the
    // signed list and the roster say SAFE, so the device can neither ask for the seat nor hand items over as FULL.
    const SKEWJS = join(D, 'skew-after-words.mjs');
    writeFileSync(SKEWJS, `import tty from 'node:tty';
let skew = 0, armed = false; const real = Date.now;
// Only add's own clock reads (nowS called from addOnline itself): the enrolment and the relay keep the real time.
Date.now = () => { if (!skew) return real(); const f = (new Error().stack ?? '').split('\\n'); return real() + (/\\bnowS\\b/.test(f[2] ?? '') && /\\baddOnline\\b/.test(f[3] ?? '') ? skew : 0); };
const w = tty.WriteStream.prototype.write;
tty.WriteStream.prototype.write = function (c, ...a) { if (String(c).includes('Do its words read:')) armed = true; return w.call(this, c, ...a); };
const e = tty.ReadStream.prototype.emit;
tty.ReadStream.prototype.emit = function (ev, d, ...a) { if (armed && ev === 'data' && /[\\r\\n]/.test(String(d))) { armed = false; setImmediate(() => { skew = 660000; }); } return e.call(this, ev, d, ...a); };
`);
    const LATE = mkdtempSync(join(tmpdir(), 'sigelo-dev-late-'));
    let qrL = '';
    rmSync(human.replace(/\.json$/, '.device-qr.json'), { force: true });
    const addL = inPty(OP, ['device', 'add', '--name', 'late', '--full', '--wait', '90'], [['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']], { NODE_OPTIONS: `--import ${pathToFileURL(SKEWJS).href}` });
    await waitFor(() => { try { qrL = (readJ(human.replace(/\.json$/, '.device-qr.json')) as { qr: string }).qr; } catch {} return qrL; });
    const scL = await cli(LATE, ['device', 'scan', qrL, '--name', 'late', '--wait', '60']);
    const rL = await addL;
    verbose('add --full, window run out', rL); verbose('scan (late)', scL);
    const lateIn = (readJ(human.replace(/\.json$/, '.devices.json')) as { devices: { name: string; rank: string }[] }).devices.find((d) => d.name === 'late');
    const lateK = Object.values((readJ(kfile) as { workers: Record<string, { name: string; rank?: string }> }).workers).find((w) => w.name === 'late');
    ok('device add --full whose 10 minutes ran out: exit 1, nothing sent, rank safe in the output, the signed list and the roster', rL.status === 1 && rL.stdout.includes('were not sent') && /"rank": "safe"/.test(rL.stdout)
      && lateIn?.rank === 'safe' && lateK?.rank === 'safe' && !existsSync(meOf(LATE)), rL.stdout + JSON.stringify(lateIn) + JSON.stringify(lateK));
    ok('…and lap, sent its material earlier, stays full in the roster', Object.values((readJ(kfile) as { workers: Record<string, { name: string; rank?: string }> }).workers).find((w) => w.name === 'lap')?.rank === 'full');
  } else console.log('  SKIP FULL, list and revoke: no python3 (pty)');

  // ---- the seat (D3): an operator and two FULL devices; give, take, take --force; standby refusals; snapshots
  if (python) {
    const words3 = newRoot(), S3 = rootFromMnemonic(words3), K3 = keeperRoot(S3, 1);
    const me3 = meOf(OP3), list3 = (h: string) => readJ(meOf(h).replace(/\.json$/, '.devices.json')) as { seq: number; seat?: { holder: string; epoch: number }; devices: { name: string; did: string }[] };
    const holder = (h: string): string | undefined => ((l) => l.devices.find((d) => d.did === l.seat?.holder)?.name)(list3(h));
    ok('seat: keeper --from-words on a third operator', (await cli(OP3, ['keeper', '--from-words'], { input: words3 })).status === 0);
    const st0 = await cli(OP3, ['device', 'seat']);
    ok('device seat status before any: no seat, exit 0', st0.status === 0 && json(st0.stdout)['seat'] === null, st0.stdout + st0.stderr);
    const init = await cli(OP3, ['device', 'seat', 'init', '--name', 'main']);
    verbose('seat init', init);
    const mainFile = pool(OP3, 'main');
    ok('device seat init --name main: this machine is device main (worker 0), FULL, paired with you, and holds the seat (epoch 1)', init.status === 0 && json(init.stdout)['paired'] === true && existsSync(mainFile)
      && holder(OP3) === 'main' && list3(OP3).seat?.epoch === 1, init.stdout + init.stderr);
    ok('device seat init again: seat_exists, exit 1', ((r) => r.status === 1 && r.stderr.includes('seat_exists'))(await cli(OP3, ['device', 'seat', 'init', '--name', 'other'])));
    // Two FULL devices online (the words gate on a terminal).
    const addFull = async (name: string, home: string): Promise<Run[]> => {
      let q = '';
      const qrFile = me3.replace(/\.json$/, '.device-qr.json');
      rmSync(qrFile, { force: true });
      const a = inPty(OP3, ['device', 'add', '--name', name, '--full', '--wait', '90'], [['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']]);
      await waitFor(() => { try { q = (readJ(qrFile) as { qr: string }).qr; } catch {} return q; });
      const s = await cli(home, ['device', 'scan', q, '--name', name, '--wait', '90']);
      return [await a, s];
    };
    const [aa, as] = await addFull('alpha', ALPHA);
    verbose('add alpha', aa); verbose('scan alpha', as);
    const [ba, bs] = await addFull('beta', BETA);
    verbose('add beta', ba); verbose('scan beta', bs);
    const alphaFile = pool(ALPHA, 'alpha'), betaFile = pool(BETA, 'beta');
    ok('two FULL devices added at the seat (alpha, beta): your identity on each, the list naming main the seat', aa.status === 0 && as.status === 0 && ba.status === 0 && bs.status === 0
      && existsSync(meOf(ALPHA)) && existsSync(meOf(BETA)) && holder(ALPHA) === 'main' && holder(BETA) === 'main', aa.stdout + as.stderr + ba.stdout + bs.stderr);

    // A contact of yours, paired as the operator at the seat.
    ok('carl: an agent of its own', (await cli(CARL, ['init', '--no-recovery'])).status === 0);
    const inv = await cli(OP3, ['invite', '--operator', '--name', 'carl']), code = inv.stdout.trim().split('\n')[0]!;
    const acc = await cli(CARL, ['accept', code, '--name', 'op', '--wait', '5']);
    const carlDid = (JSON.parse(spawnSync('node', [CLI, 'whoami'], { env: env(CARL), encoding: 'utf8' }).stdout) as { did: string }).did;
    const opHas = (h: string): boolean => { try { return Object.values(contactsOf(meOf(h))).some((c) => c.did === carlDid && !c.revoked); } catch { return false; } };
    for (let k = 0; k < 6; k++) { await cli(OP3, ['inbox', '--operator']); await cli(CARL, ['inbox']); }
    ok('carl paired with you at the seat (invite --operator, accept)', inv.status === 0 && acc.status === 0 && opHas(OP3), inv.stderr + acc.stderr);

    // Standby: every relay verb as you refuses, after reading its device inbox; signing as you works.
    const invA = await cli(ALPHA, ['invite', '--operator', '--name', 'x']), enA = await cli(ALPHA, ['enrol', '--name', 'x']);
    const inA = await cli(ALPHA, ['inbox', '--operator']), addA = await cli(ALPHA, ['device', 'add', '--name', 'x', '--yes-words-checked']);
    ok('the standby refuses seat_elsewhere, exit 1: invite, enrol, inbox, device add', [invA, enA, inA, addA].every((r) => r.status === 1 && r.stderr.includes('seat_elsewhere') && r.stderr.includes('main')),
      [invA, enA, inA, addA].map((r) => `${r.status} ${r.stderr}`).join('\n'));
    // Multi-device M3: ui there starts as a standby on its own (no --standby), reading through main.
    const ui = await cli(ALPHA, ['ui', '--app']);
    ok('M3: ui on the standby starts as one, reading through main (ui --app: until stdin ends)', ui.status === 0 && ui.stderr.includes('the seat is with main'), ui.stdout + ui.stderr);
    ok('…and allocates no worker index there', !Object.values((readJ(meOf(ALPHA).replace(/\.json$/, '.keeper.json')) as { workers: Record<string, { name: string }> }).workers).some((w) => w.name === 'x'));
    const sigA = spawnSync('node', [CLI, 'bundle', '--operator'], { env: env(ALPHA), encoding: 'utf8' });
    const opDid3 = (JSON.parse(spawnSync('node', [CLI, 'whoami', '--operator'], { env: env(OP3), encoding: 'utf8' }).stdout) as { did: string }).did;
    ok('…but signs as you anywhere: bundle --operator on the standby verifies as your DID', sigA.status === 0 && verify(JSON.parse(sigA.stdout) as never, now()).did === opDid3, sigA.stderr);
    const dsend = await cli(ALPHA, ['send', 'operator', 'from alpha itself', '--identity', alphaFile]);
    ok('a device identity\'s own session, on the standby: it sends as itself', dsend.status === 0, dsend.stderr);

    // Snapshots: the seat sends one to each FULL standby (forced as a file here); they keep it sealed.
    await cli(CARL, ['send', 'op', 'before give']);
    const sy = await cli(OP3, ['device', 'sync'], { env: { SIGELO_SNAPSHOT_INLINE_MAX: '1000' } });
    ok('device sync at the seat: the list, and the snapshot to both standbys (as sigelo-file/0: larger than the inline limit)', sy.status === 0 && json(sy.stdout)['snapshots'] === 2, sy.stdout + sy.stderr);
    const ia = await cli(ALPHA, ['inbox', '--identity', alphaFile]);
    const snapA = meOf(ALPHA).replace(/\.json$/, '.snapshot.sgs');
    ok('inbox on the device takes it by code (never shown): the sealed snapshot kept beside your identity there', ia.status === 0 && existsSync(snapA) && !ia.stdout.includes('sigelo-snapshot'), ia.stdout + ia.stderr);
    const dv = await import(pathToFileURL(join(CONTACT, 'device.mjs')).href) as { openSnapshot(b: Uint8Array, K: Uint8Array): { epoch: number; files: Record<string, string> } };
    const opened = dv.openSnapshot(new Uint8Array(readFileSync(snapA)), K3);
    ok('…it opens under K_1 (epoch 1): your contact store in it names carl; at rest only sealed', opened.epoch === 1 && opened.files['contacts']!.includes(carlDid) && !readFileSync(snapA).includes(Buffer.from(carlDid))
      && (statSync(snapA).mode & 0o777) === 0o600);
    // Files naming carl in plaintext; the inbox log and the page history stay where they were written (§4.4: never in a snapshot without --with-history).
    // A device's records (multi-device §2: what a person sees, on every device, no keys) are plaintext by design: not the operator's state.
    const plainIn = (h: string): string[] => { const hit: string[] = []; const w = (d: string): void => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) w(p); else if (!/\.(inbox\.log|history\.jsonl)$/.test(f.name) && !/^sigelo\.[a-z0-9_-]+\.local\.records\.json$/.test(f.name) && readFileSync(p).includes(Buffer.from(carlDid))) hit.push(p); } }; w(h); return hit; };
    const plainOn = (h: string): boolean => plainIn(h).length > 0;
    ok('…and no file on the standby names carl in plaintext', !plainOn(ALPHA));

    // Records (multi-device M1, apps/contact/sync.mjs): the seat's contacts reach every device as records, never a key;
    // an edit on a device reaches the seat and, from there, the other devices.
    type Recs = { seq: number; pending: Record<string, number>; records: Record<string, { by: string; t: number; val: Record<string, unknown> | null }> };
    const recOf = (f: string): Recs | null => { try { return readJ(f.replace(/\.json$/, '.records.json')) as unknown as Recs; } catch { return null; } };
    const carlRec = `contact/${carlDid}`, ra = recOf(alphaFile), opStore = readJ(me3.replace(/\.json$/, '.contacts.json'))['contacts'] as Record<string, Record<string, unknown>>;
    const carlKeys = Object.values(opStore).filter((x) => x['did'] === carlDid).flatMap((x) => ['pair_key', 'current_key'].map((k) => x[k]).filter((v): v is string => typeof v === 'string'));
    ok('records: the seat forwards its records as they change (its inbox rounds, device sync); alpha holds carl as a record (its name, its DID)', json(sy.stdout)['records'] !== undefined && ra?.records[carlRec]?.val?.['did'] === carlDid && typeof ra.records[carlRec]!.val!['name'] === 'string', sy.stdout + JSON.stringify(ra));
    const alphaText = readFileSync(alphaFile.replace(/\.json$/, '.records.json'), 'utf8');
    ok('records: no key of carl\'s (pair key, current key) in the device\'s records', carlKeys.length >= 1 && carlKeys.every((k) => !alphaText.includes(k)) && !/"(pair_key|current_key|secret|root_hex)"/.test(alphaText), String(carlKeys.length));
    const SYm = await import(pathToFileURL(join(CONTACT, 'sync.mjs')).href) as { readStore(t: string): Recs; edit(st: Recs, k: string, val: object, o: { by: string; now: number; order: string[] }): unknown };
    const alphaDid = list3(OP3).devices.find((d) => d.name === 'alpha')!.did, stA = SYm.readStore(alphaText);
    SYm.edit(stA, carlRec, { ...stA.records[carlRec]!.val, name: 'Carl M' }, { by: alphaDid, now: now(), order: list3(OP3).devices.map((d) => d.did) });
    writeFileSync(alphaFile.replace(/\.json$/, '.records.json'), JSON.stringify(stA), { mode: 0o600 });
    const pa = await cli(ALPHA, ['device', 'sync', '--identity', alphaFile]);
    ok('records: an edit on alpha (carl renamed) goes to the seat at its device sync', pa.status === 0 && (json(pa.stdout)['records'] as { sent: number }).sent === 1, pa.stdout + pa.stderr);
    const sy2 = await cli(OP3, ['device', 'sync', '--wait', '5']);
    const ro = recOf(me3);
    ok('records: the seat takes it (last writer wins): its records name carl Carl M, by alpha', sy2.status === 0 && (json(sy2.stdout)['records'] as { took: number }).took === 1 && ro?.records[carlRec]?.val?.['name'] === 'Carl M' && ro.records[carlRec]!.by === alphaDid, sy2.stdout + sy2.stderr);
    await cli(BETA, ['inbox', '--identity', betaFile]);
    await cli(ALPHA, ['inbox', '--identity', alphaFile]);
    ok('records: beta has the rename from the seat; alpha\'s edit acked (nothing pending)', recOf(betaFile)?.records[carlRec]?.val?.['name'] === 'Carl M' && Object.keys(recOf(alphaFile)?.pending ?? { x: 1 }).length === 0, JSON.stringify([recOf(betaFile)?.records[carlRec], recOf(alphaFile)?.pending]));

    // Multi-device M2 (apps/contact/mirror.mjs): alpha's rename written back into the seat's own contact store; device edit
    // (a tag; an agent record refused); the mirror: carl writes to you, both standbys file it in their own history (never
    // an inbox log); alpha replies through the seat (device send): waiting, then the seat sends it as you, carl gets it from
    // you, alpha's message is marked sent and beta gets it as yours; alpha's read mark: the seat sends carl the receipt.
    type HLine = { n: number; kind: string; did?: string; id?: string | null; text?: string; status?: string; mid?: string; via?: string };
    const histOf = (f: string): HLine[] => {
      let t = '';
      try { t = readFileSync(f.replace(/\.json$/, '.history.jsonl'), 'utf8'); } catch {}
      const ls = t.split('\n').filter(Boolean).map((l) => JSON.parse(l) as HLine), byId = new Map(ls.filter((l) => l.kind === 'out' && l.id).map((l) => [l.id!, l]));
      for (const l of ls) if (l.kind === 'status' && l.id && byId.has(l.id)) byId.get(l.id)!.status = l.status;
      return ls.filter((l) => l.kind !== 'status');
    };
    const opStore2 = () => Object.values(readJ(me3.replace(/\.json$/, '.contacts.json'))['contacts'] as Record<string, Record<string, unknown>>);
    ok('M2 write-back: the seat\'s own contact store names carl Carl M (a standby\'s edit lands in the seat\'s page)', opStore2().some((x) => x['did'] === carlDid && x['name'] === 'Carl M'), JSON.stringify(opStore2().map((x) => x['name'])));
    const agE = await cli(ALPHA, ['device', 'edit', '--identity', alphaFile, '--agent', '0', '--name', 'x']);
    ok('M2: device edit of an agent record on a device → sync_seat_only, exit 1 (agents change at the seat only)', agE.status === 1 && agE.stderr.includes('sync_seat_only'), agE.stderr);
    const tgE = await cli(ALPHA, ['device', 'edit', '--identity', alphaFile, '--contact', 'Carl M', '--tag', 'work,friends']);
    ok('M2: device edit --tag on alpha: sent to the seat', tgE.status === 0 && json(tgE.stdout)['sent'] === 1, tgE.stdout + tgE.stderr);
    const syT = await cli(OP3, ['device', 'sync', '--wait', '5']), uiT = (() => { try { return readJ(me3.replace(/\.json$/, '.ui.json')) as { tags?: Record<string, string[]> }; } catch { return {}; } })();
    ok('M2 write-back: the seat takes alpha\'s tags into its page data', syT.status === 0 && uiT.tags?.[carlDid]?.join() === 'work,friends', syT.stdout + syT.stderr + JSON.stringify(uiT));
    // The Market switch (Settings → Market) is a synced setting (sync.mjs SETTINGS): the seat's reaches every device as
    // setting/market; a device's edit is written back into the seat's page data.
    const uiP = me3.replace(/\.json$/, '.ui.json'), uiM = readJ(uiP) as { settings?: Record<string, unknown> };
    writeFileSync(uiP, JSON.stringify({ ...uiM, settings: { ...(uiM.settings ?? {}), market: true } }), { mode: 0o600 });
    const syM = await cli(OP3, ['device', 'sync', '--wait', '5']);
    await cli(BETA, ['inbox', '--identity', betaFile]); await cli(ALPHA, ['inbox', '--identity', alphaFile]);
    ok('Market switch: on at the seat → a setting/market record (true) on alpha and beta', recOf(betaFile)?.records['setting/market']?.val?.['value'] === true && recOf(alphaFile)?.records['setting/market']?.val?.['value'] === true,
      syM.stdout + syM.stderr + JSON.stringify([recOf(betaFile)?.records['setting/market'], recOf(alphaFile)?.records['setting/market']]));
    const stM = SYm.readStore(readFileSync(alphaFile.replace(/\.json$/, '.records.json'), 'utf8'));
    SYm.edit(stM, 'setting/market', { value: false }, { by: alphaDid, now: now() + 2, order: list3(OP3).devices.map((d) => d.did) });
    writeFileSync(alphaFile.replace(/\.json$/, '.records.json'), JSON.stringify(stM), { mode: 0o600 });
    const paM = await cli(ALPHA, ['device', 'sync', '--identity', alphaFile]), syM2 = await cli(OP3, ['device', 'sync', '--wait', '5']);
    await cli(BETA, ['inbox', '--identity', betaFile]);
    ok('Market switch: off on alpha → the seat\'s page data (settings.market false) and beta\'s record', paM.status === 0 && (readJ(uiP) as { settings?: Record<string, unknown> }).settings?.['market'] === false
      && recOf(betaFile)?.records['setting/market']?.val?.['value'] === false, paM.stdout + paM.stderr + syM2.stdout + syM2.stderr + JSON.stringify(readJ(uiP)));
    // Pictures (UI-API.md "Pictures"): my picture in the seat's page files becomes its pic/me record. alpha's page ran (ui, its
    // standby said pictures: 1): it gets it; beta only ever ran the CLI's device sync, which never says pictures: 1 (as an older
    // app): no picture record, and no error.
    const picB = Buffer.alloc(1500, 7); picB.set([0xff, 0xd8, 0xff, 0xe0]);
    const SYp = SYm as unknown as { pictureRev(d: string, n: number): string };
    mkdirSync(me3.replace(/\.json$/, '.pictures'), { recursive: true, mode: 0o700 });
    writeFileSync(join(me3.replace(/\.json$/, '.pictures'), 'me'), picB, { mode: 0o600 });
    writeFileSync(uiP, JSON.stringify({ ...(readJ(uiP) as object), pics: { me: { type: 'image/jpeg', rev: SYp.pictureRev(picB.toString('base64'), picB.length), at: now() } } }), { mode: 0o600 });
    const syP = await cli(OP3, ['device', 'sync', '--wait', '5']);
    const inPA = await cli(ALPHA, ['inbox', '--identity', alphaFile]), inPB = await cli(BETA, ['inbox', '--identity', betaFile]);
    const seatPic = recOf(me3)?.records['pic/me']?.val as { rev?: string; data?: string } | undefined;
    ok('pictures: my picture at the seat is its pic/me record (the bytes, the rev); alpha (its page said pictures: 1) gets it; beta (never said it) none, and no error',
      syP.status === 0 && inPA.status === 0 && inPB.status === 0 && seatPic?.data === picB.toString('base64') && seatPic.rev === SYp.pictureRev(picB.toString('base64'), picB.length)
      && (recOf(alphaFile)?.records['pic/me']?.val as { data?: string } | undefined)?.data === picB.toString('base64') && !Object.keys(recOf(betaFile)?.records ?? {}).some((k) => k.startsWith('pic/')),
      syP.stderr + JSON.stringify([syP.status, inPA.status, inPB.status, seatPic?.rev, seatPic?.data?.length, Object.keys(recOf(alphaFile)?.records ?? {}), Object.keys(recOf(betaFile)?.records ?? {})]) + inPA.stderr + inPB.stderr);
    const cs1 = await cli(CARL, ['send', 'op', 'hello you']);
    const si1 = await cli(OP3, ['inbox', '--operator']);
    ok('M2: carl writes to you; the seat reads it', cs1.status === 0 && si1.stdout.includes('hello you'), cs1.stderr + si1.stdout + si1.stderr);
    await cli(ALPHA, ['device', 'sync', '--identity', alphaFile]); await cli(BETA, ['inbox', '--identity', betaFile]);
    const hiA = histOf(alphaFile).find((l) => l.kind === 'in' && l.text === 'hello you'), inB = histOf(betaFile).find((l) => l.kind === 'in' && l.text === 'hello you');
    const devLogs = [alphaFile, betaFile].map((f) => { try { return readFileSync(f.replace(/\.json$/, '.inbox.log'), 'utf8'); } catch { return ''; } }).join('');
    ok('M2 mirror: alpha and beta file carl\'s message in their own history (from carl, its mirror id); never in an inbox log', hiA?.did === carlDid && typeof hiA.mid === 'string' && inB?.did === carlDid && !devLogs.includes('hello you'),
      JSON.stringify([hiA, inB]));
    const ds1 = await cli(ALPHA, ['device', 'send', '--identity', alphaFile, '--to', 'Carl M', '--text', 'hi from alpha']);
    const mine0 = histOf(alphaFile).find((l) => l.kind === 'out' && l.text === 'hi from alpha');
    ok('M2 reply: device send on alpha → waiting for main (the seat), its message filed here as waiting', ds1.status === 0 && json(ds1.stdout)['state'] === 'waiting' && json(ds1.stdout)['seat'] === 'main'
      && ds1.stderr.includes('waiting for main') && mine0?.status === 'waiting', ds1.stdout + ds1.stderr);
    const si2 = await cli(OP3, ['inbox', '--operator']), ci2 = await cli(CARL, ['inbox']);
    ok('M2 reply: the seat sends it as you; carl gets it from you', si2.status === 0 && ci2.stdout.includes('hi from alpha'), si2.stderr + ci2.stdout + ci2.stderr);
    await cli(ALPHA, ['device', 'sync', '--identity', alphaFile]); await cli(BETA, ['inbox', '--identity', betaFile]);
    const outsA = histOf(alphaFile).filter((l) => l.kind === 'out' && l.text === 'hi from alpha'), outB = histOf(betaFile).find((l) => l.kind === 'out' && l.text === 'hi from alpha');
    const seatOut = histOf(me3).find((l) => l.kind === 'out' && l.text === 'hi from alpha');
    ok('M2 reply: alpha\'s message marked sent (once, its mirror is no second copy); beta has it as yours; the seat\'s history has it, via alpha', outsA.length === 1 && outsA[0]!.status === 'sent' && outB?.did === carlDid
      && seatOut?.via === 'alpha', JSON.stringify([outsA, outB, seatOut]));
    // Read state (§3): alpha's read mark moves; the seat sends carl the seen receipt.
    const iatOf = (JSON.parse(spawnSync('node', [CLI, 'contacts'], { env: env(CARL), encoding: 'utf8' }).stdout) as { contacts: { name: string; seen_upto: number | null }[] }).contacts;
    const rdE = await cli(ALPHA, ['device', 'edit', '--identity', alphaFile, '--contact', 'Carl M', '--read', String(now())]);
    await cli(OP3, ['device', 'sync', '--wait', '5']); await cli(CARL, ['inbox']);
    const seenNow = (JSON.parse(spawnSync('node', [CLI, 'contacts'], { env: env(CARL), encoding: 'utf8' }).stdout) as { contacts: { name: string; seen_upto: number | null }[] }).contacts.find((x) => x.name === 'op')?.seen_upto;
    ok('M2 read state: alpha\'s read mark (device edit --read) reaches the seat, which sends carl its seen receipt', rdE.status === 0 && typeof seenNow === 'number' && seenNow >= now() - 120
      && (iatOf.find((x) => x.name === 'op')?.seen_upto ?? 0) < seenNow, JSON.stringify([iatOf, seenNow]) + rdE.stderr);
    // carl's name back by an edit on alpha (the steps below send to carl by name); the two messages the give's snapshot
    // must carry, sent again (the inbox reads above took the first ones).
    const backE = await cli(ALPHA, ['device', 'edit', '--identity', alphaFile, '--contact', 'Carl M', '--name', 'carl']);
    await cli(OP3, ['device', 'sync', '--wait', '5']);
    ok('M2: device edit --name on alpha renames carl back; the seat writes it into its contact store', backE.status === 0 && opStore2().some((x) => x['did'] === carlDid && x['name'] === 'carl'), backE.stdout + backE.stderr);
    await cli(ALPHA, ['send', 'operator', 'from alpha itself', '--identity', alphaFile]);
    await cli(CARL, ['send', 'op', 'before give']);
    // The standby's page (ui --standby): it starts over alpha's own identity, reading through main; --app ends with stdin.
    const uiS = await cli(ALPHA, ['ui', '--standby', '--app']);
    ok('M2: ui --standby on alpha starts its page as a standby (ui --app: until stdin ends)', uiS.status === 0 && /http:\/\/127\.0\.0\.1:\d+/.test(uiS.stdout), uiS.stdout + uiS.stderr);

    // give: the seat to alpha; the snapshot goes; main stops logging in as you.
    const gv = await cli(OP3, ['device', 'seat', 'give', 'alpha']);
    verbose('give', gv);
    ok('device seat give alpha: exit 0, epoch 2', gv.status === 0 && json(gv.stdout)['epoch'] === 2, gv.stdout + gv.stderr);
    const core = (r: Run): string => JSON.stringify(((j) => [j['holder'], j['epoch'], j['holds']])(json(r.stdout)));
    ok('device seat give: the keys every seat verb prints, holder (the receiver), epoch, holds false here', core(gv) === JSON.stringify(['alpha', 2, false]), gv.stdout);
    const st3 = await cli(OP3, ['device', 'seat', 'status']);
    ok('device seat status on the old seat: holder alpha, epoch 2, holds false (the same three keys)', st3.status === 0 && core(st3) === JSON.stringify(['alpha', 2, false]), st3.stdout + st3.stderr);
    const mainIn = await cli(OP3, ['inbox', '--operator']);
    ok('main, now a standby: inbox --operator refuses seat_elsewhere (alpha), and its state is sealed away', mainIn.status === 1 && mainIn.stderr.includes('seat_elsewhere') && mainIn.stderr.includes('alpha')
      && !existsSync(me3.replace(/\.json$/, '.carrier.json')) && !existsSync(me3.replace(/\.json$/, '.contacts.json')) && existsSync(me3.replace(/\.json$/, '.snapshot.sgs')) && !plainOn(join(OP3, '.config', 'sigelo')), mainIn.stderr + plainIn(join(OP3, '.config', 'sigelo')).join());
    const ts = await cli(ALPHA, ['device', 'sync', '--identity', alphaFile, '--wait', '10']);
    verbose('alpha takes', ts);
    ok('alpha takes the seat at its next device sync: the snapshot imported; carl (paired as you) is a contact there', ts.status === 0 && holder(ALPHA) === 'alpha' && opHas(ALPHA), ts.stderr + ts.stdout);
    const ain = await cli(ALPHA, ['inbox', '--operator']);
    ok('alpha logs in as you: what came before the give is there (held in the snapshot)', ain.status === 0 && ain.stdout.includes('before give') && ain.stdout.includes('from alpha itself'), ain.stdout + ain.stderr);
    await cli(CARL, ['send', 'op', 'after give']);
    const ain2 = await cli(ALPHA, ['inbox', '--operator', '--wait', '5']);
    ok('carl writes on: alpha reads it as you', ain2.status === 0 && ain2.stdout.includes('after give'), ain2.stdout + ain2.stderr);

    // take: beta asks; the seat (alpha) answers at its next inbox.
    const tk = cli(BETA, ['device', 'seat', 'take', '--wait', '60']);
    await new Promise((r) => setTimeout(r, 4000));
    let alphaGave: Run | undefined;
    for (let k = 0; k < 6; k++) { alphaGave = await cli(ALPHA, ['inbox', '--operator', '--wait', '3']); if (alphaGave.stderr.includes('the seat went to beta') || alphaGave.status === 1) break; }
    const tkr = await tk;
    verbose('beta take', tkr); verbose('alpha gives', alphaGave!);
    ok('device seat take on beta: alpha answered at its inbox (the seat went to beta), beta holds it (epoch 3), its state imported', tkr.status === 0 && json(tkr.stdout)['seat'] === 3 && alphaGave!.stderr.includes('the seat went to beta') && holder(BETA) === 'beta' && opHas(BETA),
      tkr.stdout + tkr.stderr + alphaGave!.stderr);
    ok('device seat take: holder beta, epoch 3, holds true', core(tkr) === JSON.stringify(['beta', 3, true]), tkr.stdout);
    ok('alpha now refuses (seat_elsewhere, beta)', ((r) => r.status === 1 && r.stderr.includes('seat_elsewhere') && r.stderr.includes('beta'))(await cli(ALPHA, ['invite', '--operator', '--name', 'y'])));
    await cli(CARL, ['send', 'op', 'to beta']);
    ok('beta reads carl as you', ((r) => r.status === 0 && r.stdout.includes('to beta'))(await cli(BETA, ['inbox', '--operator', '--wait', '5'])));

    // take --force: beta is "lost"; alpha imports the newest snapshot it holds, every session afresh. Beta was seen within the
    // hour (its seen in the list, its presence): --force alone refuses seat_recent (decision G, as the app); --again goes on.
    const f1 = await cli(ALPHA, ['device', 'seat', 'take', '--force']);
    ok('device seat take --force, the seat seen within the hour: refused seat_recent (exit 1), the seat still beta\'s; --again named', f1.status === 1 && f1.stderr.includes('seat_recent') && f1.stderr.includes('--again') && holder(ALPHA) === 'beta', f1.stdout + f1.stderr);
    ok('device seat take --again without --force: usage, exit 2', (await cli(ALPHA, ['device', 'seat', 'take', '--again'])).status === 2);
    const tf = now(), fc = await cli(ALPHA, ['device', 'seat', 'take', '--force', '--again']);
    verbose('force', fc);
    ok('device seat take --force on alpha: epoch 4, its newest snapshot imported, every session restarted (carl among them)', fc.status === 0 && json(fc.stdout)['seat'] === 4 && json(fc.stdout)['imported'] === 3 && (json(fc.stdout)['restarted'] as number) >= 1 && holder(ALPHA) === 'alpha', fc.stdout + fc.stderr);
    ok('device seat take --force: holder alpha, epoch 4, holds true', core(fc) === JSON.stringify(['alpha', 4, true]), fc.stdout);
    const cs = readJ(meOf(ALPHA).replace(/\.json$/, '.carrier.json')) as { peers: Record<string, { session: { out: { epoch: unknown } } | null; renew?: boolean; prekeys_iat?: number }> };
    ok('…fresh epochs: no outgoing epoch toward carl, a fresh bundle of ours (every one-time key replaced) sent at the take', cs.peers[carlDid]?.session?.out.epoch === null && (cs.peers[carlDid]?.prekeys_iat ?? 0) >= tf && cs.peers[carlDid]?.renew !== true, JSON.stringify(cs.peers[carlDid]?.session?.out.epoch ?? null));
    for (let k = 0; k < 3; k++) { await cli(CARL, ['inbox']); await cli(ALPHA, ['inbox', '--operator']); }
    const sendC = await cli(CARL, ['send', 'op', 'after force']);
    const af = await cli(ALPHA, ['inbox', '--operator', '--wait', '5']);
    ok('after the force: carl\'s messages reach alpha', sendC.status === 0 && af.stdout.includes('after force'), sendC.stderr + af.stdout + af.stderr);
    const back = await cli(ALPHA, ['send', 'carl', 'from the new seat', '--operator']);
    const cb = await cli(CARL, ['inbox', '--wait', '5']);
    ok('…and alpha\'s reach carl', back.status === 0 && cb.stdout.includes('from the new seat'), back.stderr + cb.stdout + cb.stderr);
    // Review 2026-10-28, MEDIUM 6: the new seat syncs first, so beta's batch holds the epoch-4 list and snapshot together.
    const fsy = await cli(ALPHA, ['device', 'sync']);
    ok('alpha (the seat by force) runs device sync: the list and its snapshot go to the standbys', fsy.status === 0 && (json(fsy.stdout)['snapshots'] as number) >= 1, fsy.stdout + fsy.stderr);
    // Multi-device M3, the lossless take: beta took carl's message as the seat and lost the network before passing it on
    // (an Item kept, no mirror sent). Back, it hands that over with its sessions; alpha files it and keeps beta's sessions.
    const betaCar = meOf(BETA).replace(/\.json$/, '.carrier.json'), lostId = 'ab'.repeat(16), tl = now();
    writeFileSync(betaCar, JSON.stringify({ ...readJ(betaCar), mirror: { to: [alphaDid], seq: {}, items: [{ id: lostId, dir: 'in', contact: carlDid, label: '', iat: tl, at: tl, content: 'taken by beta, never passed on' }] } }));
    const bIn = await cli(BETA, ['inbox', '--operator']), bUi = await cli(BETA, ['ui', '--app']);
    ok('beta, back: it reads its device inbox first, sees epoch 4 and refuses inbox --operator (seat_elsewhere); its state sealed away', bIn.status === 1 && bIn.stderr.includes('seat_elsewhere')
      && !existsSync(meOf(BETA).replace(/\.json$/, '.contacts.json')) && !plainOn(BETA), bIn.stderr + plainIn(BETA).join());
    ok('M3: beta, back, hands over what it took as the seat (1 message) with its sessions', bIn.stderr.includes('1 message(s) this machine took as the seat'), bIn.stderr);
    ok('M3: ui on beta (no --standby) starts as a standby, reading through alpha', bUi.status === 0 && /http:\/\/127\.0\.0\.1:\d+/.test(bUi.stdout) && bUi.stderr.includes('the seat is with alpha'), bUi.stdout + bUi.stderr);
    let alErr = '';
    for (let k = 0; k < 4; k++) { alErr += (await cli(ALPHA, ['inbox', '--operator', '--wait', '3'])).stderr; if (alErr.includes('handed over its sessions')) break; }
    const alHist = readFileSync(meOf(ALPHA).replace(/\.json$/, '.history.jsonl'), 'utf8');
    ok('M3: alpha (the seat) files the handed over message in its history and takes beta\'s sessions (sealed under K, opened there)', alHist.includes('taken by beta, never passed on') && alErr.includes('beta handed over 1 message(s)') && alErr.includes('handed over its sessions'),
      `beta: ${bIn.stderr}\nalpha: ${alErr}`);
    const alSt = readJ(meOf(ALPHA).replace(/\.json$/, '.carrier.json')) as { held_alt?: Record<string, unknown> };
    ok('M3: beta\'s sessions kept apart at alpha (held_alt: carl), alpha\'s own untouched', Object.keys(alSt.held_alt ?? {}).includes(carlDid), JSON.stringify(Object.keys(alSt.held_alt ?? {})));
    const parkedB = readdirSync(dirname(meOf(BETA))).filter((f) => /^me\.local\.parked\.3(-\d+)?\.sgs$/.test(f));
    const pb = parkedB[0] ? dv.openSnapshot(new Uint8Array(readFileSync(join(dirname(meOf(BETA)), parkedB[0]))), K3) : undefined;
    const heldB = dv.openSnapshot(new Uint8Array(readFileSync(meOf(BETA).replace(/\.json$/, '.snapshot.sgs'))), K3);
    ok('…what beta took as the seat after the last snapshot stays with it, sealed under its own epoch (me.local.parked.3.sgs: carl in it), not overwritten by the newer snapshot held (epoch 4)',
      pb?.epoch === 3 && pb.files['contacts']!.includes(carlDid) && heldB.epoch === 4, parkedB.join() + bIn.stderr);
    const sb = await cli(BETA, ['device', 'seat']);
    ok('device seat on beta: alpha holds it, epoch 4; a snapshot held here', sb.status === 0 && (json(sb.stdout)['seat'] as { holder: string; epoch: number }).holder === 'alpha' && (json(sb.stdout)['seat'] as { epoch: number }).epoch === 4 && json(sb.stdout)['snapshot'] !== null, sb.stdout);
    const bsend = await cli(BETA, ['send', 'operator', 'beta as itself', '--identity', betaFile]);
    ok('beta\'s device identity is its own, standby or not: it sends', bsend.status === 0, bsend.stderr);
    // No answer in time (alpha, the seat, reads no inbox now): exit 3, and the same three keys, the seat still alpha's.
    const t3 = await cli(BETA, ['device', 'seat', 'take', '--wait', '2']);
    ok('device seat take with no answer in time: exit 3, holder alpha, epoch 4, holds false, imported null', t3.status === 3 && core(t3) === JSON.stringify(['alpha', 4, false]) && json(t3.stdout)['imported'] === null, t3.stdout + t3.stderr);
    // A plain revoke at the seat: no mirror to the revoked device from that moment (not only from the next seat round).
    const mirrorOf = (): string[] => (readJ(meOf(ALPHA).replace(/\.json$/, '.carrier.json')) as { mirror?: { to?: string[] } }).mirror?.to ?? [];
    const betaDid = (readJ(meOf(ALPHA).replace(/\.json$/, '.devices.json')) as { devices: { name: string; did: string }[] }).devices.find((d) => d.name === 'beta')!.did;
    const wasTo = mirrorOf().includes(betaDid), rvB = await cli(ALPHA, ['device', 'revoke', 'beta', '--wait', '2']);
    ok('device revoke beta (plain) at the seat: beta out of the mirror at once', wasTo && rvB.status === 0 && !mirrorOf().includes(betaDid), JSON.stringify([wasTo, mirrorOf()]) + rvB.stdout + rvB.stderr);
  } else console.log('  SKIP the seat: no python3 (pty)');


  // ---- a FULL device restored from seed in an app (apps/web/seed.mjs, sigelo-contact/restore.mjs)
  {
    const CDIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'contact');
    const RS = await import(pathToFileURL(join(CDIR, 'restore.mjs')).href) as { restoreFromWords(w: string, o: object): { identity: { secret: string; genesis: { key: string } }; keeper: Record<string, unknown>; device: object; notes: object; list: { seat: { holder: string; epoch: number }; devices: { name: string; worker: number; did: string; rank: string; added: number; by: string }[] }; did: string; worker: string };
      takeSeatBack(notes: object, list: object, identity: object, now: number): { list: object; notes: object; fresh: boolean } };
    const DV = await import(pathToFileURL(join(CDIR, 'device.mjs')).href) as { signList(l: object, sign: (b: object) => string): object; nextSeat(c: unknown, h: string, t: number): object };
    const { sign: signWith } = await import('sigelo');
    const W2 = newRoot(), t0 = now(), REST = mkdtempSync(join(tmpdir(), 'sigelo-dev-rest-')), REF = mkdtempSync(join(tmpdir(), 'sigelo-dev-ref-'));
    try {
      const r = RS.restoreFromWords(W2, { name: 'rphone', relay: 'relay.test', net: 'stagenet', restore: { restore_height: 3100000 }, seat: 'here', now: t0 });
      // The app's files, placed where sigelo-agent keeps them (the device's own file in the agents' directory).
      const me = meOf(REST), dev = pool(REST, 'rphone'), put = (f: string, o: unknown): void => { mkdirSync(dirname(f), { recursive: true, mode: 0o700 }); writeFileSync(f, JSON.stringify(o, null, 2), { mode: 0o600 }); };
      put(me, r.identity); put(me.replace(/\.json$/, '.keeper.json'), r.keeper); put(me.replace(/\.json$/, '.seat.json'), r.notes); put(me.replace(/\.json$/, '.devices.json'), r.list); put(dev, r.device); put(dev.replace(/\.json$/, '.devices.json'), r.list);
      const ref = await cli(REF, ['keeper', '--from-words'], { input: W2 });
      ok('seed-restored: the app\'s operator file and K_1 are what keeper --from-words writes for the same words', ref.status === 0 && JSON.stringify(readJ(meOf(REF))) === JSON.stringify(r.identity)
        && (readJ(meOf(REF).replace(/\.json$/, '.keeper.json')) as { root_hex: string }).root_hex === r.keeper['root_hex'], ref.stderr);
      const st = await cli(REST, ['device', 'seat']);
      ok('seed-restored FULL device: device seat says it holds the seat, epoch 1 (seat init semantics)', st.status === 0 && json(st.stdout)['holds'] === true && (json(st.stdout)['seat'] as { holder: string; epoch: number }).holder === 'rphone'
        && (json(st.stdout)['seat'] as { epoch: number }).epoch === 1 && json(st.stdout)['here'] === 'rphone', st.stdout + st.stderr);
      const ls = await cli(REST, ['device', 'list', '--json']);
      ok('seed-restored: device list shows it, FULL, worker 0', ls.status === 0 && /"rphone"/.test(ls.stdout) && /"full"/.test(ls.stdout), ls.stdout + ls.stderr);
      const kp = await cli(REST, ['keeper']);
      ok('seed-restored: the keeper file reads as the CLI\'s (keeper 1; net and restore_height kept)', kp.status === 0 && json(kp.stdout)['keeper'] === 1 && (readJ(me.replace(/\.json$/, '.keeper.json')) as { net?: string; restore_height?: number }).restore_height === 3100000, kp.stdout + kp.stderr);
      const in1 = await cli(REST, ['inbox', '--operator']);
      ok('seed-restored: the seat is here, so it logs in as you (inbox --operator, exit 0)', in1.status === 0, in1.stderr);
      // The seat moved away (a newer list, signed by you, naming another FULL device): the restored device refuses.
      const secret = Uint8Array.from(Buffer.from(r.identity.secret, 'hex')), tab = { name: 'rtab', worker: 1, did: 'did:sigelo:zTabTabTabTabTabTabTabTabTabTabTabTab', rank: 'full', added: t0, by: r.did };
      const moved = DV.signList({ operator: r.did, seq: 2, iat: t0 + 1, devices: [...r.list.devices, tab], seat: DV.nextSeat(r.list.seat, tab.did, t0 + 1) }, (b) => signWith(secret, b));
      put(me.replace(/\.json$/, '.devices.json'), moved); put(dev.replace(/\.json$/, '.devices.json'), moved);
      const in2 = await cli(REST, ['inbox', '--operator']), ui2 = await cli(REST, ['ui', '--app']);
      ok('seed-restored, the seat elsewhere: inbox --operator refuses seat_elsewhere (rtab), exit 1; ui starts as a standby reading through rtab (M3)', in2.status === 1 && in2.stderr.includes('seat_elsewhere') && in2.stderr.includes('rtab') && ui2.status === 0 && ui2.stderr.includes('the seat is with rtab'), in2.stderr + ui2.stderr);
      const tk = await cli(REST, ['device', 'seat', 'take', '--force']);
      const in3 = await cli(REST, ['inbox', '--operator']);
      ok('seed-restored: device seat take --force takes it back (epoch 3), then it logs in as you again', tk.status === 0 && json(tk.stdout)['seat'] === 3 && json(tk.stdout)['holder'] === 'rphone' && in3.status === 0, tk.stdout + tk.stderr + in3.stderr);
      // The app's own take back (restore.mjs takeSeatBack, after a take by force elsewhere): a list the CLI reads as its own.
      const l3 = readJ(me.replace(/\.json$/, '.devices.json')) as { seq: number; seat: { holder: string; epoch: number }; devices: object[] };
      const moved2 = DV.signList({ operator: r.did, seq: l3.seq + 1, iat: t0 + 2, devices: l3.devices, seat: DV.nextSeat(l3.seat, tab.did, t0 + 2) }, (b) => signWith(secret, b));
      const back = RS.takeSeatBack(r.notes, moved2, r.identity, t0 + 3);
      put(me.replace(/\.json$/, '.devices.json'), back.list); put(dev.replace(/\.json$/, '.devices.json'), back.list); put(me.replace(/\.json$/, '.seat.json'), back.notes);
      const st5 = await cli(REST, ['device', 'seat']), in5 = await cli(REST, ['inbox', '--operator']);
      ok('seed-restored: the app\'s take back (takeSeatBack: epoch 5, the devices kept) reads as held here by the CLI; it logs in as you', back.fresh === true && st5.status === 0 && json(st5.stdout)['holds'] === true
        && (json(st5.stdout)['seat'] as { epoch: number }).epoch === 5 && in5.status === 0, st5.stdout + st5.stderr + in5.stderr);
      secret.fill(0);
      // The GTK app restores, then takes the seat with seat init: offline first (stopped before the list), then again online.
      const off = await cli(REF, ['device', 'seat', 'init', '--name', 'gphone'], { env: { SIGELO_RELAY_ENDPOINTS: JSON.stringify({ 'relay.test': { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } }) } });
      const on = await cli(REF, ['device', 'seat', 'init', '--name', 'gphone']), sr = await cli(REF, ['device', 'seat']);
      ok('device seat init offline stops (exit 1); run again online it goes on with the same device (not device_name_taken) and holds the seat', off.status === 1 && on.status === 0 && json(on.stdout)['worker'] === 0 && json(sr.stdout)['holds'] === true, off.stderr + on.stderr + on.stdout);
      // The GTK app's restore: keeper --from-words --keychain (a Secret Service: the fake secret-tool), the wallet's birth and net kept.
      const KC = mkdtempSync(join(tmpdir(), 'sigelo-dev-kc-')), NOKC = mkdtempSync(join(tmpdir(), 'sigelo-dev-nokc-'));
      extra[KC] = { PATH: `${FAKE}:${process.env['PATH'] ?? ''}`, SIGELO_KEY_PROVIDER: '' };
      try {
        const kc = await cli(KC, ['keeper', '--from-words', '--keychain', '--net', 'stagenet', '--restore-date', '2024-02-29'], { input: W2 });
        const kme = readJ(meOf(KC)) as { provider?: string; secret: unknown }, kk = readJ(meOf(KC).replace(/\.json$/, '.keeper.json')) as Record<string, unknown>;
        ok('keeper --from-words --keychain: the key and K_1 sealed in the keychain (no hex on disk), net and restore_date kept, the same DID', kc.status === 0 && kme.provider === 'keychain' && typeof kme.secret === 'object'
          && kk['root_hex'] === undefined && (kk['root'] as { provider?: string })?.provider === 'keychain' && kk['net'] === 'stagenet' && kk['restore_date'] === '2024-02-29' && typeof kk['created'] === 'string'
          && (json(kc.stdout)['me'] as { did?: string })?.did === r.did && !readFileSync(meOf(KC), 'utf8').includes(r.identity.secret), kc.stderr);
        const ks = await cli(KC, ['keys', 'status', '--operator']);
        ok('…and the sealed key signs for you (keys status)', ks.status === 0 && json(ks.stdout)['signs'] === true, ks.stdout + ks.stderr);
        // A Secret Service that does not answer (secret-tool says why, as without a D-Bus session).
        const NOBIN = join(NOKC, 'bin'); mkdirSync(NOBIN);
        writeFileSync(join(NOBIN, 'secret-tool'), '#!/bin/sh\necho "Cannot autolaunch D-Bus without X11 $DISPLAY" >&2\nexit 1\n', { mode: 0o755 });
        const nk = await cli(NOKC, ['keeper', '--from-words', '--keychain'], { input: W2, env: { PATH: `${NOBIN}:${process.env['PATH'] ?? ''}` } });
        ok('keeper --from-words --keychain without a keychain: keychain_unavailable, nothing written', nk.status === 1 && nk.stderr.includes('keychain_unavailable') && !existsSync(meOf(NOKC)), nk.stderr);
        const both = await cli(NOKC, ['keeper', '--from-words', '--restore-height', '1', '--restore-date', '2024-02-29'], { input: W2 }), net = await cli(NOKC, ['keeper', '--from-words', '--net', 'testnet'], { input: W2 });
        ok('keeper: --restore-height with --restore-date, or --net testnet: usage, exit 2, nothing written', both.status === 2 && net.status === 2 && !existsSync(meOf(NOKC)), both.stderr + net.stderr);
      } finally { for (const d of [KC, NOKC]) rmSync(d, { recursive: true, force: true }); }
    } finally { for (const d of [REST, REF]) rmSync(d, { recursive: true, force: true }); }
  }

  // ---- a new identity created in an app (apps/web/create.mjs, sigelo-contact/create.mjs; pass A10a): the first FULL device, holding the seat
  {
    const CDIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'contact');
    type Files = { identity: object; keeper: Record<string, unknown>; device: object; notes: object; list: object; did: string; vault: string };
    const CR = await import(pathToFileURL(join(CDIR, 'create.mjs')).href) as { newSeed(net: string): { vault: string; words(): string[]; quiz(): number[]; check(a: string[]): { ok: boolean }; commit(o: object): Files } };
    const { vaultFromRoot } = await import('sigelo/dist/keys.js');
    const NEW = mkdtempSync(join(tmpdir(), 'sigelo-dev-new-')), REF = mkdtempSync(join(tmpdir(), 'sigelo-dev-newref-')), t0 = now();
    try {
      const s = CR.newSeed('stagenet'), w = s.words(), q = s.quiz();
      ok('created: three words checked', s.check(q.map((i) => w[i - 1]!)).ok === true);
      const r = s.commit({ name: 'cphone', relay: 'relay.test', now: t0 });
      const me = meOf(NEW), dev = pool(NEW, 'cphone'), put = (f: string, o: unknown): void => { mkdirSync(dirname(f), { recursive: true, mode: 0o700 }); writeFileSync(f, JSON.stringify(o, null, 2), { mode: 0o600 }); };
      put(me, r.identity); put(me.replace(/\.json$/, '.keeper.json'), r.keeper); put(me.replace(/\.json$/, '.seat.json'), r.notes); put(me.replace(/\.json$/, '.devices.json'), r.list); put(dev, r.device); put(dev.replace(/\.json$/, '.devices.json'), r.list);
      const ref = await cli(REF, ['keeper', '--from-words', '--made-here', '--net', 'stagenet', '--restore-date', new Date(t0 * 1000).toISOString().slice(0, 10)], { input: w.join(' ') });
      const rk = readJ(meOf(REF).replace(/\.json$/, '.keeper.json'));
      ok('created: the app\'s operator file and K_1 are what keeper --from-words --made-here writes for the words it showed', ref.status === 0 && JSON.stringify(readJ(meOf(REF))) === JSON.stringify(r.identity)
        && rk['root_hex'] === r.keeper['root_hex'] && rk['made'] === 'here' && r.keeper['made'] === 'here' && rk['restore_date'] === r.keeper['restore_date'], ref.stderr);
      const st = await cli(NEW, ['device', 'seat']), ls = await cli(NEW, ['device', 'list', '--json']), kp = await cli(NEW, ['keeper']);
      ok('created: the first FULL device (worker 0), holding the seat at epoch 1; the keeper reads as the CLI\'s', st.status === 0 && json(st.stdout)['holds'] === true && (json(st.stdout)['seat'] as { holder: string; epoch: number }).holder === 'cphone'
        && (json(st.stdout)['seat'] as { epoch: number }).epoch === 1 && ls.status === 0 && /"cphone"/.test(ls.stdout) && /"full"/.test(ls.stdout) && kp.status === 0 && json(kp.stdout)['keeper'] === 1, st.stdout + st.stderr + ls.stderr + kp.stderr);
      const in1 = await cli(NEW, ['inbox', '--operator']);
      ok('created: the seat is here, so it logs in as you (inbox --operator, exit 0)', in1.status === 0, in1.stderr);
      // keeper --new-words: what the GTK app runs; piped JSON, a valid seed and its own wallet's address, nothing written.
      const before = readdirSync(join(REF, '.config', 'sigelo')).sort().join();
      const nw = await cli(REF, ['keeper', '--new-words', '--net', 'stagenet']), j = json(nw.stdout) as { words?: string; vault?: string; net?: string };
      let same = false;
      try { const S = rootFromMnemonic(j.words ?? ''); same = vaultFromRoot(S, 'stagenet').address === j.vault; S.fill(0); } catch {}
      ok('keeper --new-words (piped): 25 words of a canonical root and the stagenet address of their own wallet; nothing written', nw.status === 0 && j.net === 'stagenet' && same && (j.words ?? '').split(' ').length === 25
        && readdirSync(join(REF, '.config', 'sigelo')).sort().join() === before && !nw.stderr.includes(j.words ?? '~'), nw.stderr);
      const bn = await cli(REF, ['keeper', '--new-words', '--net', 'testnet']), mh = await cli(REF, ['keeper', '--made-here']);
      ok('keeper --new-words --net testnet, or --made-here without --from-words: usage, exit 2', bn.status === 2 && mh.status === 2, bn.stderr + mh.stderr);
    } finally { for (const d of [NEW, REF]) rmSync(d, { recursive: true, force: true }); }
  }


  // Multi-device M4 (design §4, §5): the sealed copy at the relay, off by default; a restore from the words alone.
  if (python) {
    const W4 = newRoot(), OP4 = mkdtempSync(join(tmpdir(), 'sigelo-dev-op4-')), NA = mkdtempSync(join(tmpdir(), 'sigelo-dev-na-')), NB = mkdtempSync(join(tmpdir(), 'sigelo-dev-nb-'));
    const NC = mkdtempSync(join(tmpdir(), 'sigelo-dev-nc-')), KEEP = mkdtempSync(join(tmpdir(), 'sigelo-dev-keep-')), DAN = mkdtempSync(join(tmpdir(), 'sigelo-dev-dan-'));
    try {
      const me4 = meOf(OP4), l4 = (h: string) => readJ(meOf(h).replace(/\.json$/, '.devices.json')) as { seq: number; seat?: { holder: string; epoch: number }; devices: { name: string; did: string; role?: string; seen?: number }[] };
      const holder4 = (h: string): string | undefined => ((l) => l.devices.find((d) => d.did === l.seat?.holder)?.name)(l4(h));
      ok('M4: an operator with the seat (keeper --from-words, device seat init)', (await cli(OP4, ['keeper', '--from-words'], { input: W4 })).status === 0 && (await cli(OP4, ['device', 'seat', 'init', '--name', 'main'])).status === 0);
      ok('M4: dan, an agent of its own', (await cli(DAN, ['init', '--no-recovery'])).status === 0);
      const inv = await cli(OP4, ['invite', '--operator', '--name', 'dan']), acc = await cli(DAN, ['accept', inv.stdout.trim().split('\n')[0]!, '--name', 'op', '--wait', '5']);
      const danDid = (JSON.parse(spawnSync('node', [CLI, 'whoami'], { env: env(DAN), encoding: 'utf8' }).stdout) as { did: string }).did;
      for (let k = 0; k < 5; k++) { await cli(OP4, ['inbox', '--operator']); await cli(DAN, ['inbox']); }
      ok('M4: dan paired with you', inv.status === 0 && acc.status === 0 && Object.values(contactsOf(me4)).some((c) => c.did === danDid), inv.stderr + acc.stderr);
      const gc = await cli(OP4, ['group', 'create', 'fam', 'dan', '--operator']);
      ok('M4: a group of yours with dan (group create)', gc.status === 0, gc.stdout + gc.stderr);
      const vs = await cli(OP4, ['device', 'vault']);
      ok('device vault (status): off by default, with its sentence (what the relay learns; without it a restore needs a device online)', vs.status === 0 && json(vs.stdout)['on'] === false
        && json(vs.stdout)['says'] === 'The relay learns only its size and when it was refreshed; without it, restoring from your words needs another of your devices online.', vs.stdout + vs.stderr);

      ok('M4: dan writes before any device joins', (await cli(DAN, ['send', 'op', 'before newa joined'])).status === 0 && (await cli(OP4, ['inbox', '--operator'])).stdout.includes('before newa joined'));
      // Vault off: the words alone find nothing; the online path (add it from a device of yours) is the way, and it works.
      const ra = await cli(NA, ['keeper', '--from-words', '--restore', '--name', 'newa'], { input: W4 });
      ok('restore with the copy off: exit 3, no copy, "add" the only way; nothing written', ra.status === 3 && json(ra.stdout)['vault'] === null && JSON.stringify(json(ra.stdout)['offers']) === '["add"]' && !existsSync(meOf(NA))
        && ra.stderr.includes('device add --name newa --full'), ra.stdout + ra.stderr);
      let q = '';
      const qrFile = me4.replace(/\.json$/, '.device-qr.json');
      const addA = inPty(OP4, ['device', 'add', '--name', 'newa', '--full', '--wait', '90'], [['Type FULL to go on: ', 'FULL\r'], ['\\[y/N\\] ', 'y\r']]);
      await waitFor(() => { try { q = (readJ(qrFile) as { qr: string }).qr; } catch {} return q; });
      const scA = await cli(NA, ['device', 'scan', q, '--name', 'newa', '--wait', '90']), adA = await addA;
      ok('…"Add from main" (the online QR, FULL): the new machine holds your identity, a standby reading through main', adA.status === 0 && scA.status === 0 && existsSync(meOf(NA)) && holder4(NA) === 'main', adA.stdout + scA.stderr);

      // Restore age (a week by default): the new device asks for everything, the seat sends its history of the week with it.
      const naFile = pool(NA, 'newa');
      await cli(NA, ['device', 'sync', '--identity', naFile]);
      await cli(OP4, ['device', 'sync', '--wait', '3']);
      await cli(NA, ['device', 'sync', '--identity', naFile, '--wait', '3']);
      const naHist = ((): string => { try { return readFileSync(naFile.replace(/\.json$/, '.history.jsonl'), 'utf8'); } catch { return ''; } })();
      ok('restore age: the new device gets the seat\'s history from before its join (within a week)', naHist.includes('before newa joined'), naHist);

      // A backup-only device (--keep): SAFE, no chats, never the seat.
      let kq = '';
      const addK = cli(OP4, ['device', 'add', '--name', 'drawer', '--keep', '--yes-words-checked', '--wait', '90'], { onLine: (l) => { kq = l.trim(); } });
      await Promise.race([waitFor(() => kq), addK]);
      const scK = await cli(KEEP, ['device', 'scan', kq, '--name', 'drawer', '--wait', '90']), adK = await addK;
      const drawer = l4(OP4).devices.find((d) => d.name === 'drawer') as { rank?: string; role?: string; mirror?: boolean } | undefined;
      ok('device add --keep: a SAFE device with role keep and mirror false in the signed list', adK.status === 0 && scK.status === 0 && json(adK.stdout)['keep'] === true && drawer?.role === 'keep' && drawer.mirror === false && drawer.rank === 'safe', adK.stdout + adK.stderr + scK.stderr);
      ok('device add --keep --full: usage, exit 2', (await cli(OP4, ['device', 'add', '--name', 'x', '--keep', '--full'])).status === 2);
      await cli(KEEP, ['device', 'sync', '--identity', pool(KEEP, 'drawer')]);

      // Pro only: on the free tier, on is refused with the switch's sentence (exit 1), nothing turned on.
      const vfree = await cli(OP4, ['device', 'vault', 'on']);
      ok('device vault on, free tier: "Needs a Pro licence on the relay", exit 1, still off', vfree.status === 1 && vfree.stderr.includes('Needs a Pro licence on the relay')
        && json((await cli(OP4, ['device', 'vault'])).stdout)['on'] === false, vfree.stdout + vfree.stderr);
      // A licence for the operator (as the vendor issues one); its next login is told Pro.
      const op4Did = (JSON.parse(spawnSync('node', [CLI, 'whoami', '--operator'], { env: env(OP4), encoding: 'utf8' }).stdout) as { did: string }).did, t4 = now();
      const lic = { attestation: attest({ secret: VENDOR.secret, iss: VENDOR.did, sub: op4Did, iat: t4 - 60, exp: t4 + 365 * 86400, ctx: 'sigelo-relay', admission: 'payment',
        claims: { tier: 'pro', storage_mb: 1024, msgs_day: 50000, retention_days: 90, groups: 3 } }), issuer: VENDOR.genesis, rotations: [] };
      const upl = await (await fetch(`${relay.endpoints['relay.test']!.http}/licence`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lic) })).json() as { ok?: boolean };
      await cli(OP4, ['inbox', '--operator']);
      ok('a Pro licence for the operator: device vault (status) says pro', upl.ok === true && json((await cli(OP4, ['device', 'vault'])).stdout)['pro'] === true, JSON.stringify(upl));

      // On: the copy written, the list stamped with seen; the keep device holds the same parts.
      const on = await cli(OP4, ['device', 'vault', 'on']);
      ok('device vault on: the copy at the relay (copy 1), the keep device sent it', on.status === 0 && json(on.stdout)['on'] === true && json(on.stdout)['seq'] === 1 && json(on.stdout)['keep'] === 1 && Number(json(on.stdout)['size']) > 0, on.stdout + on.stderr);
      const mainSeen = l4(OP4).devices.find((d) => d.name === 'main')?.seen ?? 0;
      ok('…the signed list names when the seat was seen (its own entry, now)', now() - mainSeen < 120, JSON.stringify(l4(OP4).devices));
      const ks = await cli(KEEP, ['device', 'sync', '--identity', pool(KEEP, 'drawer')]);
      ok('the keep device keeps the parts (copy 1), sealed: it cannot open them', ks.status === 0 && json(ks.stdout)['kept'] === 1 && !readFileSync(pool(KEEP, 'drawer').replace(/\.json$/, '.vault.json'), 'utf8').includes(danDid), ks.stdout + ks.stderr);
      const rf = await cli(OP4, ['device', 'vault', 'refresh']);
      ok('device vault refresh: copy 2; V_1 drained the older one first (one copy at the relay)', rf.status === 0 && json(rf.stdout)['seq'] === 2 && json(rf.stdout)['dropped'] === 1, rf.stdout + rf.stderr);

      // The keep device is no standby (design §5): no chat and no record reaches it, even at device sync --full; what a
      // standby asks of the seat (its state-ask here) is refused it, device_backup_only.
      await cli(DAN, ['send', 'op', 'not for the drawer']);
      const kIn = await cli(OP4, ['inbox', '--operator']), kAsk = await cli(KEEP, ['device', 'sync', '--identity', pool(KEEP, 'drawer'), '--full']);
      let kSeat = '';
      for (let k = 0; k < 3 && !kSeat.includes('device_backup_only'); k++) kSeat += (await cli(OP4, ['device', 'sync', '--full', '--wait', '2'])).stderr;
      const kAfter = await cli(KEEP, ['device', 'sync', '--identity', pool(KEEP, 'drawer'), '--wait', '3']);
      const kText = (f: string): string => { try { return readFileSync(pool(KEEP, 'drawer').replace(/\.json$/, f), 'utf8'); } catch { return ''; } };
      ok('keep device: dan\'s message reaches the seat, never the keep device (no mirror); no record of dan there (no sync, no state)', kIn.stdout.includes('not for the drawer') && kAsk.status === 0 && kAfter.status === 0
        && !kText('.history.jsonl').includes('not for the drawer') && !kText('.records.json').includes(danDid) && (json(kAfter.stdout)['records'] as { state: unknown }).state === null, kIn.stdout + kAsk.stdout + kAfter.stdout + kAfter.stderr);
      ok('keep device: its state-ask refused at the seat (device_backup_only)', kSeat.includes('device_backup_only') && kSeat.includes('drawer'), kSeat);

      // The copy moves with the seat (switch and numbering): main gives the seat to newa, whose first seat round finds copy 2
      // at the relay, keeps the copy on and writes copy 3; given back, main writes copy 4 (never a lower number than the relay's).
      const vOf = (h: string, id?: string): Record<string, unknown> => json(spawnSync('node', [CLI, 'device', 'vault', ...(id ? ['--identity', id] : [])], { env: env(h), encoding: 'utf8' }).stdout);
      const gvN = await cli(OP4, ['device', 'seat', 'give', 'newa']);
      await cli(NA, ['device', 'sync', '--identity', naFile, '--wait', '10']);
      const nsy = await cli(NA, ['device', 'sync']), nv = vOf(NA);
      ok('seat give newa: its first seat round keeps the sealed copy on and writes copy 3 (the switch and the number came with the seat)', gvN.status === 0 && holder4(NA) === 'newa' && nv['on'] === true && nv['seq'] === 3 && json(nsy.stdout)['vault'] === 3,
        gvN.stdout + nsy.stdout + nsy.stderr + JSON.stringify(nv));
      const gvM = await cli(NA, ['device', 'seat', 'give', 'main']);
      await cli(OP4, ['device', 'sync', '--identity', pool(OP4, 'main'), '--wait', '10']);
      const msy = await cli(OP4, ['device', 'sync']), mv = vOf(OP4);
      ok('…given back to main: copy 4 (main\'s own counter was at 2)', gvM.status === 0 && holder4(OP4) === 'main' && mv['on'] === true && mv['seq'] === 4, gvM.stdout + msy.stdout + msy.stderr + JSON.stringify(mv));
      // The seat seen within a day: both offered, add first; nothing written.
      const rb = await cli(NB, ['keeper', '--from-words', '--restore', '--name', 'newb'], { input: W4 });
      ok('restore, the seat seen minutes ago: exit 3, "add" (from main) first, then "take"; nothing written', rb.status === 3 && JSON.stringify(json(rb.stdout)['offers']) === '["add","take"]' && json(rb.stdout)['holder'] === 'main'
        && rb.stderr.includes('Add this machine from main') && !existsSync(meOf(NB)), rb.stdout + rb.stderr);
      // No refresh between the attempts: a restore that stops short leaves the copy whole for the next run.
      const rt = await cli(NB, ['keeper', '--from-words', '--restore', '--name', 'newb', '--take'], { input: W4 });
      ok('…take, the seat seen within the hour: a second confirm (seat_recent; --again), the copy still there after the first run', rt.status === 1 && rt.stderr.includes('seat_recent') && !existsSync(meOf(NB)), rt.stdout + rt.stderr);
      const rg = await cli(NB, ['keeper', '--from-words', '--restore', '--name', 'newb', '--take', '--again'], { input: W4 });
      const kb = readJ(meOf(NB).replace(/\.json$/, '.keeper.json')) as { workers: Record<string, { name: string }> };
      ok('…take --again: the seat here (epoch 4: two gives before), every device of the copy\'s list plus this one, the roster back, dan in the contact store, a fresh copy written',
        rg.status === 0 && json(rg.stdout)['holds'] === true && json(rg.stdout)['epoch'] === 4 && holder4(NB) === 'newb' && l4(NB).devices.length === 4
          && ['main', 'newa', 'drawer', 'newb'].every((n) => Object.values(kb.workers).some((w) => w.name === n)) && Object.values(contactsOf(meOf(NB))).some((c) => c.did === danDid) && json(rg.stdout)['copy'] !== null, rg.stdout + rg.stderr);
      const back = await cli(OP4, ['inbox', '--operator']);
      ok('the old seat, back: it reads the new list first and stands by (seat_elsewhere, newb)', back.status === 1 && back.stderr.includes('seat_elsewhere') && holder4(OP4) === 'newb', back.stderr);

      // No device online (the seat silent past the day): the words and the copy alone bring everything back; dan writes, it arrives.
      await cli(NB, ['device', 'vault', 'refresh']);
      const rc = await cli(NC, ['keeper', '--from-words', '--restore', '--name', 'newc'], { input: W4, env: { SIGELO_RESTORE_RECENT_S: '1' } });
      const recC = ((): { records: Record<string, { val: { did?: string } | null }> } => { try { return readJ(meOf(NC).replace(/\.json$/, '.records.json')) as never; } catch { return { records: {} }; } })();
      ok('restore with no device online (the copy on): taken at once; records, roster and your contacts back', rc.status === 0 && json(rc.stdout)['restored'] === true && holder4(NC) === 'newc'
        && recC.records[`contact/${danDid}`]?.val?.did === danDid && Object.values(contactsOf(meOf(NC))).some((c) => c.did === danDid), rc.stdout + rc.stderr);
      const gl = await cli(NC, ['group', 'list', '--operator']);
      ok('…and the group, its keys with it (group list there names fam)', gl.status === 0 && gl.stdout.includes('fam') && Object.keys(recC.records).some((k) => k.startsWith('group/')), gl.stdout + gl.stderr);
      await cli(DAN, ['inbox']);
      const ds = await cli(DAN, ['send', 'op', 'after the restore']);
      let got = '';
      for (let k = 0; k < 6 && !got.includes('after the restore'); k++) { await cli(DAN, ['inbox']); got += (await cli(NC, ['inbox', '--operator'])).stdout; }
      ok('…a new message from dan arrives at the restored seat', ds.status === 0 && got.includes('after the restore'), got);

      // Retention: the relay copy gone (off), the keep device writes its own back once the seat has been silent a day.
      await cli(KEEP, ['device', 'sync', '--identity', pool(KEEP, 'drawer')]);
      const off = await cli(NC, ['device', 'vault', 'off']);
      ok('device vault off: off, and the copy at the relay deleted', off.status === 0 && json(off.stdout)['on'] === false && Number(json(off.stdout)['dropped']) >= 1, off.stdout + off.stderr);
      const kr = await cli(KEEP, ['device', 'sync', '--identity', pool(KEEP, 'drawer')], { env: { SIGELO_KEEP_SILENCE_S: '0' } });
      ok('the keep device, the seat silent: its kept copy written back to the relay', kr.status === 0 && json(kr.stdout)['reposted'] === true, kr.stdout + kr.stderr);
      const NDx = mkdtempSync(join(tmpdir(), 'sigelo-dev-nd-'));
      try {
        const rd = await cli(NDx, ['keeper', '--from-words', '--restore', '--name', 'newd'], { input: W4, env: { SIGELO_RESTORE_RECENT_S: '1' } });
        ok('…and a restore finds it', rd.status === 0 && json(rd.stdout)['restored'] === true, rd.stdout + rd.stderr);
      } finally { rmSync(NDx, { recursive: true, force: true }); }
    } finally { for (const d of [OP4, NA, NB, NC, KEEP, DAN]) rmSync(d, { recursive: true, force: true }); }
  }


  // ---- Multi-device M5 (design §3 "Calls"): ring all. Two phones' pages as standbys of a seat's page, a contact's page,
  // each over its own carrier on the in-process relay (call.mjs over the real sigelo-device/1 and sigelo-call/0 messages):
  // a call to the identity rings both phones, one answers (its answer goes out from the seat), the other stops.
  {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type Any = any;
    const imp = async (f: string): Promise<Any> => import(pathToFileURL(join(CONTACT, f)).href);
    const [CA, PG, SBm, SY, FR] = await Promise.all(['carrier.mjs', 'page.mjs', 'standby.mjs', 'sync.mjs', 'test-fake-rtc.mjs'].map(imp));
    const R5 = mkdtempSync(join(tmpdir(), 'sigelo-dev-ring-'));
    const idOf = (label: string) => {
      const sd = (l: string) => new Uint8Array(createHash('sha256').update(`sigelo-devices-ring/0 ${l}`).digest());
      const k = keygen({ seed: sd(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: sd(`${label} nonce`).slice(0, 16) });
      return { did: k.did as string, label, identity: () => ({ secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }) };
    };
    const carrierOf = (x: { label: string; identity: () => unknown }, onEvent: (e: unknown) => void = () => {}): Any => new CA.Carrier({ identity: x.identity, ...CA.pathsFor(join(R5, `${x.label}.local.json`)),
      relay: 'relay.test', endpoints: relay.endpoints, keep: true, backoff: [100, 400], retentionDays: 7, onEvent });
    const OPr = idOf('op'), P1 = idOf('phone1'), P2 = idOf('phone2'), CR = idOf('carl');
    // Pairing as device add and an ordinary contact do it: the operator with each phone and with carl.
    for (const x of [P1, P2, CR]) {
      const o = carrierOf(OPr), d = carrierOf(x);
      const inv = await o.invite({ name: x.label });
      await d.accept(inv.code, { name: 'op', wait: 0.3 }); await o.inbox(); await d.inbox(); await o.inbox();
      await o.stop(); await d.stop();
    }
    const T0 = now();
    const pageFor = (x: { label: string; identity: () => unknown; did: string }, standby: boolean): Any => {
      let hist = '', data: string | null = null, recs: string | null = null;
      if (standby) {
        const st = SY.emptyStore(OPr.did);
        SY.merge(st, [{ k: `contact/${CR.did}`, t: T0, by: OPr.did, val: { name: 'carl', tier: 'friend', did: CR.did, kind: 'person' } }], { now: T0 });
        recs = JSON.stringify(st);
      }
      return PG.makePage({ makeCarrier: (onEvent: (e: unknown) => void) => carrierOf(x, onEvent), link: {}, linksFile: join(R5, `${x.label}.links.json`), codeKind: () => 'invite', unlogged: /^$/,
        store: { readHistory: () => hist, append: (l: string) => { hist += l; }, clearHistory: () => { hist = ''; }, readData: () => data, writeData: (t: string) => { data = t; } },
        hooks: { me: () => ({ did: x.did, original: x.did, chain: [x.did] }), defer: (f: () => void) => { setImmediate(f); }, every: (f: () => void, ms: number) => { const t = setInterval(f, ms); t.unref(); return t; },
          ...(standby && { standby: (car: unknown) => SBm.makeStandby({ carrier: car, self: () => x.did, operator: () => OPr.did, seat: () => ({ name: 'laptop', order: [OPr.did, P1.did, P2.did] }),
            records: { read: () => recs, write: (t: string) => { recs = t; } } }) }) } });
    };
    const seat = pageFor(OPr, false), ph1 = pageFor(P1, true), ph2 = pageFor(P2, true), carl = pageFor(CR, false);
    const api = async (p: Any, m: string, path: string, b?: unknown): Promise<Any> => { const [status, body] = await p.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
    const waitT = async (f: () => Promise<boolean> | boolean, ms = 20000): Promise<boolean> => { const t = Date.now() + ms; while (Date.now() < t) { if (await f()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
    try {
      for (const p of [seat, ph1, ph2, carl]) await p.start();
      seat.carrier.setMirror([P1.did, P2.did]);
      await api(seat, 'POST', '/api/calls/allow', { contact: CR.did, on: true });
      // The phones' pages poll as ui.js does (GET /api/calls?rtc=1): each tells the seat its page is live.
      const polls = setInterval(() => { for (const p of [ph1, ph2, seat]) void api(p, 'GET', '/api/calls?rtc=1').catch(() => {}); }, 300);
      try {
        ok('M5: the phones\' pages say they are live: the seat counts both', await waitT(() => seat.line.pages.size === 2), String(seat.line.pages.size));
        const net = FR.fakeNet(), SDP = (await new net.RTC({}).createOffer()).sdp as string;
        const toSeat = carl.carrier.contacts().contacts.find((c: Any) => c.did === OPr.did);
        const out = await carl.line.start(toSeat, SDP);
        const ringing = async (p: Any) => (await api(p, 'GET', '/api/calls?rtc=1')).body.call?.state === 'incoming';
        ok('M5: carl calls you: both phones ring (and the seat)', await waitT(async () => (await ringing(ph1)) && (await ringing(ph2)) && (await ringing(seat))));
        const c1 = (await api(ph1, 'GET', '/api/calls?rtc=1')).body.call;
        ok('M5: on a phone the ring is carl\'s, the same call id, its offer', c1.did === CR.did && c1.id === out.id && typeof c1.offer === 'string', JSON.stringify(c1).slice(0, 200));
        const acc = await api(ph1, 'POST', '/api/calls/accept', { id: c1.id, sdp: SDP });
        ok('M5: phone 1 answers (POST /api/calls/accept on a standby)', acc.status === 200 && acc.body.call.state === 'connecting', JSON.stringify(acc.body).slice(0, 200));
        ok('M5: carl gets the answer, from you (through the seat)', await waitT(() => carl.line.view()?.signals?.some((x: Any) => x.typ === 'answer') === true && carl.line.view().state === 'connecting'));
        const v2 = async () => (await api(ph2, 'GET', '/api/calls?rtc=1')).body.call;
        ok('M5: phone 2 stops ringing: "Answered on another device"', await waitT(async () => (await v2())?.state === 'ended') && (await api(ph2, 'GET', `/api/messages?contact=${encodeURIComponent(CR.did)}`)).body.messages.some((m: Any) => m.text === 'Answered on another device'));
        ok('M5: the seat: no call on its page, the call phone 1\'s', (await api(seat, 'GET', '/api/calls?rtc=1')).body.call === null && seat.line.current()?.on === P1.did);
        await api(ph1, 'POST', '/api/calls/cands', { id: c1.id, attempt: 1, cands: ['candidate:1 1 udp 2122260223 192.0.2.10 50000 typ host'] });
        ok('M5: phone 1\'s candidates reach carl through the seat', await waitT(() => carl.line.view()?.signals?.some((x: Any) => x.typ === 'cands') === true));
        await carl.line.end(out.id);
        ok('M5: carl hangs up: phone 1\'s call ends, the seat free', await waitT(async () => (await api(ph1, 'GET', '/api/calls?rtc=1')).body.call?.state === 'ended' && seat.line.current() === null));
        ok('M5: no call signalling in any inbox log', !readdirSync(R5).filter((f) => f.endsWith('.inbox.log')).some((f) => /sigelo-call\/0|a=fingerprint/.test(readFileSync(join(R5, f), 'utf8'))));
      } finally { clearInterval(polls); }
    } finally {
      for (const p of [seat, ph1, ph2, carl]) { try { await p.halt(); await p.carrier.stop(); } catch {} }
      rmSync(R5, { recursive: true, force: true });
    }
  }

  // A plain message from the phone: the operator's inbox log has it, and nothing key-carrying.
  const sent = await cli(PHONE, ['send', 'operator', 'hello from the phone', '--identity', pool(PHONE, 'phone')]);
  const got = await cli(OP, ['inbox', '--operator']);
  ok('a message from the device reaches the operator (own: pushed in full)', sent.status === 0 && got.stdout.includes('hello from the phone'), sent.stderr + got.stdout + got.stderr);

  // ---- nothing key-carrying in any inbox.log
  const logs: string[] = [];
  const walk = (d: string): void => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.inbox.log')) logs.push(readFileSync(p, 'utf8')); } };
  for (const h of [OP, PHONE, TAB, X, LAP, DESK, OP3, ALPHA, BETA, CARL]) walk(h);
  const all = logs.join('\n'), seeds = [derived(0).seed, derived(1).seed, derived(2).seed, derived(3).seed].map((s) => Buffer.from(s).toString('hex'));
  seeds.push((readJ(human) as { secret: string }).secret, (readJ(kfile) as { root_hex: string }).root_hex);
  ok(`UNLOGGED: ${logs.length} inbox log(s) (the message in one), none with sigelo-identity/0, sigelo-enrol/1 or sigelo-device/1, nor a device key, your key or K`, logs.length > 0 && all.includes('hello from the phone') && !/sigelo-(identity|enrol|device)\//.test(all) && seeds.every((s) => !all.includes(s)));
} finally {
  await relay.close?.();
  for (const d of [D, OP, PHONE, TAB, X, LAP, DESK, OP3, ALPHA, BETA, CARL]) rmSync(d, { recursive: true, force: true });
}
done(import.meta.filename);
