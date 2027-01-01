// SPDX-License-Identifier: AGPL-3.0-only
// The platform seam (platform-node.mjs, README.md "Platforms"): two carriers whose files live in a
// Map, whose lock is in-process and whose owner is a Set, pair by code, write, send a file given as
// bytes and a name, read it, and read their history, against a loopback relay (relay/server.mjs in
// this process) reached through Node's fetch, MQTT and proof of work. Their names point into a
// folder that does not exist: one call past the platform to the disk would fail. Also: the Node
// platform's own files (write, new, add, list, remove) in a temporary folder.
//   node apps/contact/test-platform.mjs   → ALL PASS (n)
// The relay is its own AGPL package: SIGELO_RELAY_DIR, else ../../relay; without it, SKIP the carrier part.
import { createHash } from 'node:crypto';
import fsModule, { existsSync, fstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keygen } from 'sigelo';
import { Carrier, pathsFor } from './carrier.mjs';
import { bootTime, holderText, lockText, machine, openPath, owner, pidStart, placeLock, platform as node, sendable, sendScope, staleLock, staleWhy, takeAway, takeStale, transact } from './platform-node.mjs';
import { spawn } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const report = (skip = '') => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
  console.log(`ALL PASS (${count})${skip}`);
  process.exit(0);
};
setTimeout(() => { console.log(`FAIL the run did not finish in 120 s (${count} checks so far)`); process.exit(1); }, 120000).unref();
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.code ?? e.check ?? e.message; } };

// ── the lock's stale rule (staleLock, transact, owner): a lock from another host or boot is never stale here.
{
  const ld = mkdtempSync(join(tmpdir(), 'sigelo-lock-')), lk = join(ld, 'x.lock'), said = [];
  const [mh, mb, mn] = machine().split(' '), dead = 2 ** 22 + 12345;   // above every pid_max: no such process
  try {
    transact(join(ld, 'x'), () => { const t = readFileSync(lk, 'utf8'); ok(t === `${process.pid}\n${machine()}\n`, `transact: the lock names this pid and where it lives (${JSON.stringify(t)})`); });
    ok(machine().split(' ').length === 4 && !/\s/.test(mh) && (process.platform !== 'linux' || (/^[0-9a-f-]{36}$/.test(mb) && /^pid:\[\d+\]$/.test(mn) && /^\d+$/.test(machine().split(' ')[3]))), `machine: host, boot id, pid namespace, this process's start time (${machine()})`);
    writeFileSync(lk, `${dead}\n`);
    ok(staleLock(lk, (l) => said.push(l)) === true && !existsSync(lk) && said[0] === `sigelo: removed the stale lock ${lk} (pid ${dead}: its process is gone)`, 'staleLock: an older client\'s lock (no second line), pid gone: stale, removed, said');
    writeFileSync(lk, `${dead}\n${machine()}\n`);
    ok(staleLock(lk, () => {}) === true && !existsSync(lk), 'staleLock: this host and boot, pid gone: stale, removed');
    writeFileSync(lk, `${dead}\n${mh} 00000000-0000-0000-0000-000000000000 ${mn}\n`);
    ok(staleLock(lk, () => {}) === true && !existsSync(lk), 'staleLock: this host, an earlier boot: stale (its process went with that boot)');
    if (mb !== '-') {   // a boot id known here (Linux)
    writeFileSync(lk, `1\n${mh} 00000000-0000-0000-0000-000000000000 ${mn}\n`);
    ok(staleLock(lk, (l) => said.push(l)) === true && !existsSync(lk) && /written before this machine restarted/.test(said.at(-1)), 'staleLock: this host, an earlier boot, its pid alive now (another process): stale all the same, said');
    writeFileSync(lk, `1\n${mh} ${mb} pid:[1]\n`);
    ok(staleLock(lk, () => {}) === false && existsSync(lk), 'staleLock: this host and boot, another pid namespace: never stale');
    writeFileSync(lk, `1\n${mh} 00000000-0000-0000-0000-000000000000 pid:[1]\n`);
    ok(staleLock(lk, () => {}) === true && !existsSync(lk), 'staleLock: this host, an earlier boot, another pid namespace: stale (every namespace went with that boot)');
    }
    // Boot and pid reuse (a VM rebooted or its power cut mid-write; the next boot's units waited 5 s and crash-looped).
    if (process.platform === 'linux') {
      const ms = pidStart(process.pid), ps = pidStart(process.ppid);
      ok(/^\d+$/.test(ms) && machine().endsWith(` ${ms}`), `pidStart: /proc/<pid>/stat field 22, this process's in machine() (${ms})`);
      writeFileSync(lk, `${process.ppid}\n${mh} ${mb} ${mn} ${Number(ps) + 1}\n`);
      ok(staleWhy(readFileSync(lk, 'utf8')) === 'its pid is another process now' && staleLock(lk, (l) => said.push(l)) === true && !existsSync(lk) && /pid \d+: its pid is another process now/.test(said.at(-1)),
        'staleLock: this boot, its pid alive but started later than the lock\'s writer (a reused pid): stale, said');
      writeFileSync(lk, `${process.ppid}\n${mh} ${mb} ${mn} ${ps}\n`);
      ok(staleWhy(readFileSync(lk, 'utf8')) === null && staleLock(lk, () => {}) === false && existsSync(lk), 'staleLock: this boot, its pid alive with the start time it wrote: held');
      rmSync(lk);
    }
    const old = new Date(bootTime() - 3600_000);
    writeFileSync(lk, ''); utimesSync(lk, old, old);
    ok(staleLock(lk, (l) => said.push(l)) === true && !existsSync(lk) && said.at(-1) === `sigelo: removed the stale lock ${lk} (no pid in it: written before this machine restarted)`,
      'staleLock: an empty lock older than this boot (emptied by a power cut, or an older release\'s): stale, said');
    writeFileSync(lk, '');
    ok(staleLock(lk, () => {}) === false && existsSync(lk), 'staleLock: an empty lock of this boot: waited for, as before');
    writeFileSync(lk, `${process.ppid}\n`); utimesSync(lk, old, old);
    ok(staleLock(lk, () => {}) === true && !existsSync(lk), 'staleLock: an older release\'s pid-only lock older than this boot, its pid alive now (reused): stale');
    writeFileSync(lk, `${process.ppid}\n`);
    ok(staleLock(lk, () => {}) === false && existsSync(lk), 'staleLock: an older release\'s pid-only lock of this boot, its pid alive: held, as before');
    rmSync(lk);
    // A live holder: 5 s, then refused naming its pid, never "delete the file".
    writeFileSync(lk, `${process.ppid}\n${machine().replace(/ \S+$/, ` ${pidStart(process.ppid)}`)}\n`);
    const t0 = Date.now(), lr = (() => { try { transact(join(ld, 'x'), () => 'ran'); return 'ran'; } catch (e) { return `${e.check} | ${e.message}`; } })();
    ok(lr.startsWith(`lock | lock: ${lk} is still held after 5 s by pid ${process.ppid}`) && lr.includes(`(kill ${process.ppid})`) && !/delete the file/.test(lr) && Date.now() - t0 >= 4500 && existsSync(lk),
      `transact: a live holder blocks 5 s, then refused naming its pid, the lock left (${lr})`);
    ok(holderText(`9\n${mh} ${mb} ${mn} -`) === 'pid 9' && (process.platform !== 'linux' || / running since \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/.test(holderText(readFileSync(lk, 'utf8')))), 'holderText: the pid, and since when where known');
    writeFileSync(lk, '');
    const er = (() => { try { transact(join(ld, 'x'), () => 'ran'); return 'ran'; } catch (e) { return e.message; } })();
    ok(/names no process \(an older release's\): if no other sigelo-contact process runs on this identity, delete the file$/.test(er), `transact: a pidless lock of this boot: the old refusal (${er})`);
    rmSync(lk);
    // Two processes breaking one stale lock at once: each runs its change alone, never both at once (no double start).
    writeFileSync(lk, `${dead}\n${machine()}\n`);
    const kid = `import { transact } from ${JSON.stringify(new URL('./platform-node.mjs', import.meta.url).href)}; import { writeFileSync, rmSync } from 'node:fs';
      const m = ${JSON.stringify(join(ld, 'inside'))}; let n = 0; for (let i = 0; i < 20; i++) transact(${JSON.stringify(join(ld, 'x'))}, () => { writeFileSync(m, '1', { flag: 'wx' }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); rmSync(m); n++; }); console.log(n);`;
    const outs = await Promise.all([0, 1, 2].map(() => new Promise((r) => { const c = spawn(process.execPath, ['--input-type=module', '-e', kid], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; }); c.on('close', (code) => r(`${code}:${o.trim()}`)); })));
    ok(outs.every((o) => /^0:(sigelo: removed the stale lock .*\n)?20$/.test(o)) && outs.filter((o) => o.includes('removed the stale lock')).length === 1 && !existsSync(lk),
      `transact: three processes on one stale lock: one breaks it (one line), each runs its 20 changes alone (${JSON.stringify(outs)})`);
    ok(lockText(`7\n${mh} - ${mn}`, `${mh} ${mb} ${mn}`).gone === false && lockText(`7\n${mh} ${mb} ${mn}`, `${mh} - ${mn}`).gone === false, 'lockText: an unknown boot id on either side is never "an earlier boot"');
    for (const [what, where] of [['another host', `box2 ${mb} ${mn}`], ['another pid namespace (a container on this host and boot)', `${mh} ${mb} pid:[1]`]]) {
      writeFileSync(lk, `${dead}\n${where}\n`);
      const n = said.length;
      ok(staleLock(lk, (l) => said.push(l)) === false && existsSync(lk) && said.length === n, `staleLock: ${what}, its pid not alive here: never stale, the lock left`);
    }
    ok(lockText(`7 watch /s\nbox2 b n`).host === 'box2' && lockText('7 watch /s').host === null && lockText('7 watch /s').first === '7 watch /s', 'lockText: the first line, and the foreign host');
    writeFileSync(lk, `${dead}\nbox2 ${mb} ${mn}\n`);
    const r = (() => { try { transact(join(ld, 'x'), () => 'ran'); return 'ran'; } catch (e) { return `${e.check} | ${e.message}`; } })();
    ok(r === `lock | lock: ${lk} is held by a process on another host or boot (box2, pid ${dead}): stop it there, or use another identity file`, `transact: held on another host: waits, then refused with where it is held (${r})`);
    const idf = join(ld, 'me.local.json'), pf = join(ld, 'me.local.ui.pid');
    writeFileSync(pf, `${dead} watch\nbox2 ${mb} ${mn}`);
    const o = await owner(idf).then(() => 'taken', (e) => `${e.check} | ${e.message}`);
    ok(o === `busy | busy: ${idf} is held by a process on another host or boot (box2, pid ${dead}): stop it there, or use another identity file` && existsSync(pf), `owner: a watcher's lock from another host: refused, busy, the lock left (${o})`);
    if (mb !== '-') {
      writeFileSync(pf, `1 watch\n${mh} 00000000-0000-0000-0000-000000000000 ${mn}`);
      const o1 = await owner(idf);
      ok(readFileSync(pf, 'utf8') === `${process.pid}\n${machine()}`, 'owner: a watcher\'s lock from an earlier boot of this host, its pid alive now: taken over');
      o1.release();
    }
    writeFileSync(pf, `${dead} watch\n${machine()}`);
    const o2 = await owner(idf);
    ok(readFileSync(pf, 'utf8') === `${process.pid}\n${machine()}`, 'owner: this host and boot, pid gone: taken over, written with where it lives');
    o2.release();
    ok(!existsSync(pf), 'owner: released');
    // Taking over a stale lock (Opus L1, Fable C-1): a fresh lock another process made between the read and the removal stays.
    writeFileSync(lk, `${process.pid + 1}\n${machine()}\n`);
    ok(takeAway(lk, `${dead}\n${machine()}`) === false && readFileSync(lk, 'utf8') === `${process.pid + 1}\n${machine()}\n` && readdirSync(ld).every((x) => !x.endsWith('.stale')),
      'takeAway: the lock read as stale was replaced by a fresh one meanwhile: the fresh one put back, nothing left aside');
    ok(takeAway(lk, `${process.pid + 1}\n${machine()}`) === true && !existsSync(lk), 'takeAway: the lock still the one read: removed');
    placeLock(lk, 'x\n');
    const pe = (() => { try { placeLock(lk, 'y\n'); return 'placed'; } catch (e) { return e.code; } })();
    ok(readFileSync(lk, 'utf8') === 'x\n' && pe === 'EEXIST' && readdirSync(ld).every((x) => !x.endsWith('.tmp')), 'placeLock: written whole, linked into place; a second refused EEXIST, no temporary left');
    rmSync(lk);
    writeFileSync(pf, '');
    const oe = await owner(idf).then(() => 'taken', (e) => e.check);
    ok(oe === 'busy' && existsSync(pf), 'owner: an empty lock just made (another process between creating and writing it): held, busy');
    utimesSync(pf, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    const o3 = await owner(idf);
    ok(readFileSync(pf, 'utf8') === `${process.pid}\n${machine()}`, 'owner: an empty lock a minute old (a writer that died): taken over');
    o3.release();
    // The take-over interleaved by hand (takeStale's at hook): another process acting while this one is inside it. Once two
    // processes that had both read one stale lock ended up both holding the lock (the slower moved the faster's fresh lock aside).
    {
      const stale = `${dead}\n${machine()}\n`, other = `${process.pid + 1}\n${machine()}\n`, beside = () => readdirSync(ld).filter((x) => /\.(stale|takeover|tmp)$/.test(x));
      writeFileSync(lk, stale);
      let mid = null;
      const r1 = staleLock(lk, () => {}, (at) => {
        if (at !== 'examined') return;
        // Another process that read the same stale lock: refused the take-over (busy), it cannot place its lock; nothing moved.
        mid = { again: takeStale(lk, () => 'stale'), viaStale: staleLock(lk, () => {}), place: (() => { try { placeLock(lk, other); return 'placed'; } catch (e) { return e.code; } })(), still: readFileSync(lk, 'utf8') };
      });
      ok(r1 === true && mid?.again === 'busy' && mid.viaStale === false && mid.place === 'EEXIST' && mid.still === stale && !existsSync(lk) && beside().length === 0,
        `takeStale: held after judging (examined): another's take-over is busy, its lock cannot be placed, the stale lock stays until this one removes it (${JSON.stringify([r1, mid])})`);
      writeFileSync(lk, stale);
      const r2 = staleLock(lk, () => {}, (at) => { if (at === 'moved') placeLock(lk, other); });
      ok(r2 === true && readFileSync(lk, 'utf8') === other && beside().length === 0, 'takeStale: another takes the lock once the stale one is moved aside (moved): its lock stays, only the stale one removed');
      rmSync(lk);
      // A guard left by a process killed inside its take-over: taken away (busy once), then the stale lock is; one from another host stays.
      writeFileSync(lk, stale); writeFileSync(`${lk}.takeover`, stale);
      const g1 = takeStale(lk, () => 'stale'), g2 = staleLock(lk, () => {});
      ok(g1 === 'busy' && g2 === true && !existsSync(lk) && beside().length === 0, `takeStale: a guard whose process is gone: removed, then the stale lock (${JSON.stringify([g1, g2])})`);
      writeFileSync(lk, stale); writeFileSync(`${lk}.takeover`, `${dead}\nbox2 ${mb} ${mn}\n`);
      const g3 = staleLock(lk, () => {});
      ok(g3 === false && readFileSync(lk, 'utf8') === stale && existsSync(`${lk}.takeover`), 'takeStale: a guard from another host: never removed here, the lock left');
      writeFileSync(`${lk}.takeover`, '');
      ok(staleLock(lk, () => {}) === false && existsSync(`${lk}.takeover`), 'takeStale: an empty guard just made: held');
      utimesSync(`${lk}.takeover`, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
      ok(staleLock(lk, () => {}) === false && staleLock(lk, () => {}) === true && beside().length === 0, 'takeStale: an empty guard a minute old: removed, then the stale lock');
      writeFileSync(lk, stale); writeFileSync(`${lk}.takeover`, stale);
      ok(transact(join(ld, 'x'), () => readFileSync(lk, 'utf8')) === `${process.pid}\n${machine()}\n` && !existsSync(lk) && beside().length === 0, 'transact: a stale lock and a stale guard: both cleared, the lock taken and released');
    }
  } finally { rmSync(ld, { recursive: true, force: true }); }
}

// ================================================================ the Node platform's files
{
  const dir = mkdtempSync(join(tmpdir(), 'sigelo-platform-')), { files } = node, f = join(dir, 'a.json');
  try {
    ok(files.read(f) === null, 'read: an absent file is null');
    files.write(f, new TextEncoder().encode('{"a":1}'));
    ok(new TextDecoder().decode(files.read(f)) === '{"a":1}' && ((statSync(f).mode & 0o777) === 0o600 || process.platform === 'win32'), 'write: whole, 0600');
    ok(files.list(dir).join() === 'a.json', `write: by rename, no temporary left (${files.list(dir)})`);
    ok(checkOf(() => files.write(f, new Uint8Array(1), { how: 'new' })) === 'EEXIST', 'write new: never over a file');
    const sub = join(dir, 'in', 'x');
    files.folder(sub, [join(dir, 'in')]);
    const at = [join(sub, 'f'), join(sub, 'f-2')];
    ok(files.add(at, new Uint8Array([1])) === at[0] && files.add(at, new Uint8Array([2])) === at[1] && files.add(at, new Uint8Array([3])) === null,
      'add: the first name not taken, then the next, then none');
    ok(files.list(sub).sort().join() === 'f,f-2' && files.read(at[0])[0] === 1, `add: no temporary left, nothing overwritten (${files.list(sub)})`);
    files.remove(join(dir, 'in'));
    ok(!existsSync(join(dir, 'in')) && files.list(join(dir, 'in')).length === 0, 'remove: a folder and what it holds; list of none: []');
    // M-4: a state write is synced before its rename and the folder after it (fsync on the temporary, then on the folder).
    const realSync = fsModule.fsyncSync, realRename = fsModule.renameSync, order = [];
    fsModule.fsyncSync = (fd) => { order.push(`fsync:${fstatSync(fd).isDirectory() ? 'dir' : 'file'}`); return realSync(fd); };
    fsModule.renameSync = (a, b) => { order.push('rename'); return realRename(a, b); };
    syncBuiltinESMExports();
    try { files.write(f, new TextEncoder().encode('{"a":2}')); } finally { fsModule.fsyncSync = realSync; fsModule.renameSync = realRename; syncBuiltinESMExports(); }
    ok(order.join() === 'fsync:file,rename,fsync:dir' && new TextDecoder().decode(files.read(f)) === '{"a":2}', `write: the temporary synced, renamed, the folder synced (${order.join()})`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ================================================================ what a CLI or an MCP server may send (sendable, P-1)
// Every identity and keeper file, key-agent store, wallet token, credentials folder and spool is refused by kind wherever it
// is (not only this identity's), by the file opened (a link to one is refused too); the rest only under the work folder.
{
  const home = mkdtempSync(join(tmpdir(), 'sigelo-send-')), work = join(home, 'work'), saved = {};
  for (const k of ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'SIGELO_SEND_ROOT']) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.HOME = home;
  const cwd = process.cwd();
  const put = (rel, text = 'x') => { const f = join(home, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
  const own = { base: join(home, 'work', 'agent.local'), files: join(home, 'work', 'agent.local.files'), log: join(home, 'work', 'agent.local.inbox.log') };
  const why = (f, o) => { try { sendable(f, own, 1 << 20, o); return 'sent'; } catch (e) { return e.message; } };
  try {
    mkdirSync(work, { recursive: true });
    process.chdir(work);
    const ID = JSON.stringify({ v: 'sigelo/0', secret: 'ab'.repeat(32), genesis: { key: 'k' }, rotations: [] }, null, 2);
    const secrets = {
      'an identity file': [put('.config/sigelo/me.local.json', ID), put('work/other.local.json', ID), put('elsewhere/plain.json', ID), put('work/copied-id.json', ID)],
      'a keeper file': [put('.config/sigelo/me.local.keeper.json', '{"v":"k","keeper":0,"root_hex":"00"}'), put('work/keeper/policy.json', '{}')],
      'a keeper root': [put('work/keeper/spend.key', '00'), put('work/package.json.bak', '{"j":1,"keeper_root_hex":"00"}')],
      'a key-agent store': [put('.local/share/sigelo-key-agent/did.json', '{"v":"sigelo-key-agent/0","secret":"00"}')],
      'a token file': [put('.config/sigelo-wallet/spend-agent.token', 't'), put('work/api.token', 't')],
      "an identity's state file": [put('work/b.local.carrier.json', '{}'), put('work/b.local.files/x/1-a.txt', 'a'), put('work/x.carrier.json', '{}')],
      'a host spool or queue file': [put('work/h.spool/session.json', '{}'), put('work/h.queue/0123456789abcdef.json', '{}')],
      'an identity file (moadim)': [put('.config/moadim/notes.txt')],
      'a cloud credentials file': [put('.aws/credentials'), put('.azure/x'), put('.config/gcloud/creds.db')],
      'a credentials file': [put('.docker/config.json'), put('.netrc'), put('.npmrc'), put('.pypirc'), put('.git-credentials')],
      'a cluster credentials file': [put('.kube/config')],
      'a Claude Code credentials or settings file': [put('.claude/.credentials.json')],
      'a GitHub CLI credentials file': [put('.config/gh/hosts.yml')],
      'an ssh file': [put('.ssh/known_hosts')],
      'a GnuPG file': [put('.gnupg/pubring.kbx')],
      'a private key': [put('work/id_ed25519'), put('work/deploy.txt', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n')],
      'a key or certificate file': [put('work/tls.pem'), put('work/tls.key'), put('work/me.p12')],
      'an environment file (.env)': [put('work/.env'), put('work/.env.local')],
      'a password file': [put('work/mail.password')],
      'a gate file': [put('.config/sigelo-gate/gate.json', '{}')],
      'a sigelo file (identities, keys, state)': [put('.local/share/sigelo-other/x.json', '{}')],
    };
    const wrong = [];
    for (const [kind, list] of Object.entries(secrets)) for (const f of list) { const w = why(f); if (!w.includes(` is ${kind}: not sent`)) wrong.push([f.slice(home.length), w]); }
    ok(wrong.length === 0, `every identity, keeper, key-agent, token, credentials and spool file refused by its kind, wherever it is: ${JSON.stringify(wrong)}`);
    ok(!why(secrets['an identity file'][2]).includes('ab'.repeat(8)), 'the refusal names the kind, never the content');
    // A link in the work folder to a secret: refused as what it points to; a link swapped in at the last step: never followed.
    symlinkSync(secrets['a cloud credentials file'][0], join(work, 'innocent.txt'));
    ok(why(join(work, 'innocent.txt')).includes('is a cloud credentials file: not sent'), 'a symbolic link to ~/.aws/credentials: refused as a cloud credentials file');
    // Plain files: under the work folder they go; outside it refused with the one line that allows a folder.
    const plain = put('work/sub/report.txt', 'hello'), outside = put('Documents/report.txt', 'hello');
    ok(why(plain) === 'sent', 'a plain file under the work folder: sent');
    ok(why(outside) === `file: ${outside} is outside the work folder (${realpathSync(work)}): not sent; to allow a folder: SIGELO_SEND_ROOT=<dir>`, `outside the work folder: refused with the way to allow (${why(outside)})`);
    process.env.SIGELO_SEND_ROOT = join(home, 'Documents');
    ok(why(outside) === 'sent' && why(plain).includes('is not under SIGELO_SEND_ROOT'), 'SIGELO_SEND_ROOT=<dir>: that folder instead');
    ok(why(put('Documents/.env')).includes('an environment file (.env)'), 'SIGELO_SEND_ROOT never lets a secret go');
    delete process.env.SIGELO_SEND_ROOT;
    // The hosted queue's copy of a work-folder file (<x>.queue-files/q-XXXXXX/f-XXXXXX/<name>): sent as before; a secret copied there is not.
    const copy = put('.config/moadim/sigelo.local.queue-files/q-AbC123/f-xYz789/report.txt', 'hello');
    ok(why(copy) === 'sent', `the hosted queue's copy: sent (${why(copy)})`);
    ok(why(put('.config/moadim/sigelo.local.queue-files/q-AbC123/f-xYz789/creds.json', ID)).includes('is an identity file'), 'an identity file copied by the queue: refused by its content');
    // A retry (again) and the operator's app (scope 'any') take a plain file from anywhere; never a secret.
    ok(why(outside, { again: true }) === 'sent', 'a retry of a file sent before: the work-folder rule not asked again');
    const was = sendScope('any');
    ok(why(outside) === 'sent' && why(secrets['a token file'][0]).includes('a token file'), "the app's scope: a plain file anywhere, never a secret");
    ok(why(put('.config/sigelo/me.local.voice/voice-1.webm', 'webm')) === 'sent', "the app's recordings beside the operator identity (<identity>.voice/): sent");
    sendScope(was);
    // The read is the descriptor checked: openPath returns its bytes.
    ok(Buffer.from(openPath(plain, own).bytes).toString() === 'hello', 'openPath: the bytes of the file checked');
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(home, { recursive: true, force: true });
  }
}

// ================================================================ an in-memory platform
// What a browser's platform-web.mjs keeps in IndexedDB, here a Map; the network and the CPU are Node's.
const posix = { join: (...p) => p.join('/').replace(/\/+/g, '/'), dirname: (p) => p.slice(0, p.lastIndexOf('/')) || '/', resolve: (p) => p };
function memory() {
  const m = new Map(), calls = { transact: 0, fetch: 0, mqtt: 0, pow: 0, flush: 0 };
  let depth = 0;
  const exists = Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
  const files = {
    read: (n) => (m.has(n) ? m.get(n).slice() : null),
    write: (n, b, { how = 'replace' } = {}) => { if (how === 'new' && m.has(n)) throw exists; m.set(n, Uint8Array.from(b)); },
    remove: (n) => { for (const k of [...m.keys()]) if (k === n || k.startsWith(`${n}/`)) m.delete(k); },
    list: (dir) => [...new Set([...m.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1).split('/')[0]))],
    folder: () => {},
    add: (names, b) => { const n = names.find((x) => !m.has(x)) ?? null; if (n !== null) m.set(n, Uint8Array.from(b)); return n; },
  };
  const owners = new Set();
  return {
    m, calls,
    platform: {
      files, path: posix,
      flush: async () => { calls.flush++; },
      transact: (name, fn) => { calls.transact++; if (depth > 0) throw new Error('transact re-entered'); depth++; try { return fn(); } finally { depth--; } },
      owner: async (id) => { if (owners.has(id)) throw Object.assign(new Error('busy'), { check: 'busy' }); owners.add(id); return { release: () => owners.delete(id) }; },
      fetch: (url, init) => { calls.fetch++; return node.fetch(url, init); },
      mqtt: (url, opts) => { calls.mqtt++; return node.mqtt(url, opts); },
      transports: ['mqtts', 'wss'],
      pow: (prefix, bits, o) => { calls.pow++; return node.pow(prefix, bits, o); },
      env: {},
    },
  };
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs'))) report(': the part without a relay; SKIP the rest, no relay checkout beside apps/contact/ (set SIGELO_RELAY_DIR)');
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);

const HOST = 'relay.test', CREATED = '2026-10-01T00:00:00Z';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-platform-relay-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1,
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-platform-test/0 ${l}`).digest());
function agent(label) {
  const recovery = keygen({ seed: seed(`${label} recovery`), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} rn`).slice(0, 16) }).key;
  const k = keygen({ seed: seed(label), recovery, created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
// Names under a folder that is not there: the disk would refuse every one.
const NOWHERE = join(dir, 'not-there');
const make = (a, mem) => new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(`${NOWHERE}/${a.label}.local.json`), relay: HOST, endpoints,
  keep: true, backoff: [100, 400], retentionDays: 7, platform: mem.platform });

try {
  const A = agent('ada'), B = agent('bo'), ma = memory(), mb = memory(), a = make(A, ma), b = make(B, mb);
  ok(checkOf(() => new Carrier({ identity: () => ({}), store: 's', state: 't', platform: {} })).startsWith('platform:'), 'a platform without files or a lock is refused');
  const inv = await a.invite({ name: 'bo' });
  const acc = await b.accept(inv.code, { name: 'ada', wait: 0.3 });
  await a.inbox(); await b.inbox(); await a.inbox();
  const paired = a.contacts().contacts.map((c) => c.did).join() === B.did && b.contacts().contacts.map((c) => c.did).join() === A.did;
  ok(paired, `invite and accept pair the two (${acc.status})`);
  ok(a.contacts().contacts[0].fingerprint === b.contacts().contacts[0].fingerprint, 'both hold the same four words');
  const s1 = await a.send('bo', { text: 'hello through a Map' }), s2 = await b.send('ada', 'and back');
  const rb = await b.inbox(), ra = await a.inbox();
  ok(s1.status === 'sent' && s2.status === 'sent', `send: sent both ways (${s1.status}, ${s2.status})`);
  ok(rb.messages.map((x) => x.content?.text).join() === 'hello through a Map' && ra.messages.map((x) => x.content).join() === 'and back', 'inbox: each reads the other');
  // A file as a page has it: bytes and a name, no path.
  const bytes = new Uint8Array(300 * 1024).map((_, i) => (i * 7) & 255);
  const f = await a.sendFile('bo', { bytes, name: 'notes.bin' });
  const got = (await b.inbox()).messages.find((x) => x.type === 'file');
  ok(f.status === 'sent' && f.file.chunks === 2, `sendFile { bytes, name }: manifest and chunks sent (${f.status}, ${f.file?.chunks})`);
  ok(got?.name === 'notes.bin' && got.size === bytes.length && mb.m.has(got.path) && mb.m.get(got.path).every((x, i) => x === bytes[i]),
    `the file arrives whole, saved in the reader's files under ${got?.path}`);
  ok(![...mb.m.keys()].some((k) => k.includes('/.partial/')) && ![...ma.m.keys()].some((k) => k.includes('/.out/')), 'its parts and its spool are gone once sent and saved');
  ok(await a.sendFile('bo', '/etc/hostname').then(() => 'sent', (e) => e.check) === 'file', 'a path, on a platform that reads none: refused, file');
  ok(b.history().messages.map((x) => x.content?.text ?? x.name).join() === 'hello through a Map,notes.bin', 'history: the log, from the Map');
  const st = JSON.parse(new TextDecoder().decode(ma.m.get(pathsFor(`${NOWHERE}/ada.local.json`).state)));
  ok(st.v === 'sigelo-carrier/0' && st.self === A.did && Object.keys(st.peers).join() === B.did, 'the state is the same JSON, under its name in the Map');
  ok(ma.calls.transact > 0 && ma.calls.fetch > 0 && ma.calls.mqtt > 0 && ma.calls.pow > 0 && mb.calls.pow > 0, `every call went through the platform (${JSON.stringify(ma.calls)})`);
  ok(!existsSync(NOWHERE), 'nothing reached the disk');
  await a.forget(B.did);
  ok(a.contacts().contacts[0]?.revoked === true, 'forget: revoked, in the Map');
  const o = await ma.platform.owner('ada');
  ok(await ma.platform.owner('ada').then(() => 'taken', (e) => e.check) === 'busy', 'owner: one per identity');
  o.release();
} finally {
  await relay.close?.();
  rmSync(dir, { recursive: true, force: true });
}
report();
