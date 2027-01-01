// SPDX-License-Identifier: AGPL-3.0-only
// The Node platform of sigelo-contact (README.md "Platforms"): every call the carrier, the contact
// store and the enrolment file make to the file system, the network, the lock and the CPU, as one
// object. new Carrier({ ..., platform }) takes another (a browser's, a test's in-memory one); without
// one it is this, and the behaviour is the one these calls had inside carrier.mjs.
//
//   platform = {
//     files: { read(name) → Uint8Array | null, write(name, bytes, { how }), remove(name), list(folder) → names,
//              folder(name, private = []), add(names, bytes) → name | null },   // sync
//     path:  { join, dirname, resolve },   // names are paths here: the separator is the system's
//     flush: async () => {},               // every write is synced before it returns (replaceSynced): nothing to wait for
//     transact: (name, fn, who) → fn(),    // fn under the lock file `<name>.lock`
//     owner: async (identity, kind) → { release },   // `<identity>.ui.pid` (sigelo-agent ui / watch)
//     fetch: async (url, { method, body, signal }) → { status, type, headers.get, body },   // fetch, or a tunnel
//     mqtt:  (url, opts) → an MQTT.js client (mqtts:// or wss://; HTTPS_PROXY for wss)
//     transports: ['mqtts', 'wss'],
//     pow:   async ({ prefix, salt, m, t, p }, bits, { deadline, signal, onProgress }) → the counter
//            as a string, or null past deadline (the relay's Argon2id search: carrier.mjs solvePow)
//     env:   optionsFromEnv(process.env) and proxy (HTTPS_PROXY), read when asked
//     openPath(path, own) → { bytes, name }: a file named by path, for sendFile (its checks)
//   }
//
// files.write: how "replace" (the default) writes a fresh 0600 temporary name exclusively, syncs it, then
// renames it over name and syncs the folder, so a reader (and a crash) sees the old file or the new one; "new" creates name, 0600 (synced),
// and throws (code EEXIST) if it exists; "plain" writes name in place, 0600. files.folder: name
// and its parents created 0700, and each of `private` set 0700. files.add: bytes saved under the
// first of names not taken (a hard link of one temporary copy, else an exclusive write), never
// over a file; → the name, or null when all are taken. files.remove: a file or a folder, absent or not.
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import { chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { homedir, hostname, uptime } from 'node:os';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { connect } from 'mqtt';
import { MsgError, fail } from './kdf.mjs';
import { MAX_FILE } from './file.mjs';
import { optionsFromEnv } from './carrier.mjs';

// Milliseconds an HTTP CONNECT through the proxy may take (carrier.mjs HTTP_MS).
const HTTP_MS = 15000;

// ---------------------------------------------------------------- files

const tmpName = (path) => join(dirname(path), `.${basename(path)}.${randomBytes(8).toString('hex')}.tmp`);
// Durable (M-4): what is written reaches the disk before the rename makes it the file, and the rename itself before the
// call returns (the folder synced), so a crash leaves the old file or the new one, never an empty one or a state older than
// an acknowledgement. A file system that cannot sync a folder (some network ones) is let be.
const syncFolder = (dir) => { let fd = null; try { fd = openSync(dir, 'r'); fsyncSync(fd); } catch { /* not supported here */ } finally { if (fd !== null) try { closeSync(fd); } catch {} } };
/** bytes written to a fresh 0600 file at `at` (exclusively: flag wx, or w), synced to the disk. */
export function writeSynced(at, bytes, flag = 'wx') {
  const fd = openSync(at, flag, 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}
/** name replaced whole and durably: a temporary beside it written and synced, renamed over it, its folder synced. Every state
 *  write of the platform (files.write) and of the transfers file goes through it. */
export function replaceSynced(name, bytes) {
  const tmp = tmpName(name);
  try { writeSynced(tmp, bytes); renameSync(tmp, name); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  syncFolder(dirname(name));
}

export const files = {
  read(name) {
    try { return readFileSync(name); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  },
  write(name, bytes, { how = 'replace' } = {}) {
    if (how === 'new') { writeSynced(name, bytes, 'wx'); syncFolder(dirname(name)); return; }
    // A file's parts as they come (files.add assembles them, synced): written in place, unsynced.
    if (how === 'plain') return writeFileSync(name, bytes, { mode: 0o600 });
    replaceSynced(name, bytes);
  },
  remove(name) { rmSync(name, { recursive: true, force: true }); },
  list(folder) { try { return readdirSync(folder); } catch { return []; } },
  folder(name, priv = []) {
    mkdirSync(name, { recursive: true, mode: 0o700 });
    for (const p of priv) chmodSync(p, 0o700);
  },
  add(names, bytes) {
    const tmp = join(dirname(names[0]), `.${randomBytes(8).toString('hex')}.tmp`);
    writeSynced(tmp, bytes);
    try {
      for (const at of names) {
        try { linkSync(tmp, at); syncFolder(dirname(at)); return at; } catch (e) {
          if (e.code === 'EEXIST') continue;
          // No hard links here (FAT, some network file systems): written again, exclusively.
          if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes(e.code)) throw e;
          try { writeSynced(at, bytes); syncFolder(dirname(at)); return at; } catch (e2) { if (e2.code !== 'EEXIST') throw e2; }
        }
      }
      return null;
    } finally { rmSync(tmp, { force: true }); }
  },
};

export const path = { join, dirname, resolve };

// One lock file per name: every change is load, change, save inside it, so a CLI verb and a
// long-running carrier on the same identity cannot undo each other. As
// apps/agent/sigelo-agent-monero.ts withLock. who: the processes named in the refusal.
// The lock holds its process's pid: a lock whose process is gone (a CLI killed holding it:
// every verb then waited and failed until a human deleted the file) is removed, with one line.
// Taken over under `<lock>.takeover` (takeStale), so a fresh lock another process took meanwhile is never moved; an empty one (being
// written, or an older client's) waits as before, unless it was written before this machine started.
// Its second line says where that pid lives (machine()): a lock from another host or container
// names a pid this process cannot see, so it is never stale here (a CLI in a container once took a
// live watcher's lock and its relay session); the same host after a reboot: its process is gone.
// Its fourth word: the pid's start time (Linux, /proc/<pid>/stat field 22): the same pid started
// later is another process (a pid reused within one boot), so that lock is stale too.
const LOCK_TRIES = 200, LOCK_MS = 25, LOCK_YOUNG = 5;
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const one = (f, link = false) => { try { return (link ? readlinkSync(f) : readFileSync(f, 'utf8')).replace(/\s+/g, '') || '-'; } catch { return '-'; } };
/** A pid's start time (clock ticks since boot, /proc/<pid>/stat field 22), or '-' where it cannot be read (not Linux, gone). */
export const pidStart = (pid) => { try { const t = readFileSync(`/proc/${pid}/stat`, 'utf8'); return t.slice(t.lastIndexOf(')') + 2).split(' ')[19] || '-'; } catch { return '-'; } };
/** When this machine started (ms since the epoch): Linux /proc/stat btime, elsewhere now minus the uptime. */
export const bootTime = () => { try { const b = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]; if (b) return Number(b) * 1000; } catch {} return Date.now() - uptime() * 1000; };
let here = null;
/** Where this process's pids mean something, and when it started: "<host> <boot id> <pid namespace> <start>" (Linux:
 *  /proc/sys/kernel/random/boot_id, /proc/self/ns/pid, pidStart; elsewhere "-"). As apps/agent/sigelo-agent-monero.ts machine. */
export const machine = () => (here ??= `${hostname().replace(/\s+/g, '') || '-'} ${one('/proc/sys/kernel/random/boot_id')} ${one('/proc/self/ns/pid', true)} ${pidStart(process.pid)}`);
/** A lock's text → { first: its first line, host: the holder's host when it is on another host or in another pid namespace
 *  (never stale), else null; gone: true when it was written on this host in an earlier boot (stale whatever its pid: that
 *  pid now names some other process); start: the holder's start time, or null }. No second line (an older client's): judged by its pid, as before. */
export function lockText(text, me = machine()) {
  const [first = '', where] = String(text).trim().split('\n'), [h, b, n, st] = (where ?? '').trim().split(' '), [mh, mb, mn] = me.split(' ');
  const foreign = where !== undefined && (h !== mh || (b === mb && n !== mn));
  const gone = where !== undefined && !foreign && b !== mb && !!b && b !== '-' && mb !== '-';
  return { first: first.trim(), host: foreign ? h || '?' : null, gone, start: st && st !== '-' ? st : null };
}
/** The refusal for a lock held from elsewhere. */
export const elsewhereText = (file, host, pid) => `${file} is held by a process on another host or boot (${host}, pid ${pid}): stop it there, or use another identity file`;
/**
 * Why the lock text `raw` (its file's mtime: mtimeMs) is stale, or null while its holder may live: its pid gone; written in an
 * earlier boot of this host (its boot id, or for a lock without one, its file older than this boot); its pid now a process
 * started later than the one that wrote it. Another host's or container's: never. No pid inside (an older client's, or a
 * lock emptied by a power cut): stale only when older than this boot.
 */
export function staleWhy(raw, mtimeMs = Date.now()) {
  const { first: t, host, gone, start } = lockText(raw ?? '');
  if (host !== null) return null;
  const before = mtimeMs < bootTime() - 2000;
  if (!/^\d+/.test(t)) return before ? 'written before this machine restarted' : null;
  const pid = Number(/^\d+/.exec(t)[0]);
  if (pid === process.pid) return null;
  // No boot id to compare (an older client's lock, or not Linux): its file older than this boot says the same.
  const b = (String(raw).trim().split('\n')[1] ?? '').trim().split(' ')[1], known = !!b && b !== '-' && machine().split(' ')[1] !== '-';
  if (gone || (!known && before)) return 'written before this machine restarted';
  if (!pidAlive(pid)) return 'its process is gone';
  if (start !== null) { const now = pidStart(pid); if (now !== '-' && now !== start) return 'its pid is another process now'; }
  return null;
}
/**
 * A lock whose text is `raw` taken away: renamed to a name of its own first, then read: still `raw`, removed (true);
 * another's lock taken over between the read and the rename (fresh), put back when its place is free (false). Only under the
 * take-over guard (takeStale), or for the guard itself: the put-back leaves a moment in which a third process can take the name.
 */
export function takeAway(lock, raw) {
  const aside = `${lock}.${randomBytes(6).toString('hex')}.stale`;
  try { renameSync(lock, aside); } catch { return false; }
  let got = null;
  try { got = readFileSync(aside, 'utf8').trim(); } catch {}
  if (got === raw) { rmSync(aside, { force: true }); return true; }
  try { linkSync(aside, lock); } catch {}
  rmSync(aside, { force: true });
  return false;
}
// Two processes that both read the same stale lock must never both act on it: the slower one would move aside the fresh lock
// the faster one made meanwhile (a rename acts on whatever is at the name now), and while it put it back a third could take the
// empty name: two holders. So the take-over runs under `<lock>.takeover` (created exclusively, held for a few system calls):
// inside it the lock is read, judged stale by its text, moved aside, read again and removed. A lock judged stale has no live
// holder to release it and no one else removes it while the guard is held, so what moves is what was judged. A guard whose
// process is gone (killed inside those calls) is itself taken away (takeAway). As apps/agent/sigelo-agent-monero.ts takeStale.
const GUARD_YOUNG_MS = 10000;
function clearGuard(g) {
  let raw, mt;
  try { raw = readFileSync(g, 'utf8').trim(); mt = statSync(g).mtimeMs; } catch { return; }
  if (raw === '' ? Date.now() - mt < GUARD_YOUNG_MS : staleWhy(raw, mt) === null) return;
  takeAway(g, raw);
}
/**
 * The lock file `lock` taken away when stale(text, mtimeMs) judges the text read stale (→ a reason, or null while held), under
 * the take-over guard. at(point): a test's hook, called at 'examined' (judged, not yet moved) and 'moved' (moved aside, not yet
 * removed). → { raw, why } of the lock removed; 'busy' while another process takes it over (look again in a moment); null:
 * nothing stale to take.
 */
export function takeStale(lock, stale, at = () => {}) {
  const g = `${lock}.takeover`;
  try { placeLock(g, `${process.pid}\n${machine()}\n`); } catch (e) {
    if (e.code === 'ENOENT') return null;
    if (e.code !== 'EEXIST') throw e;
    clearGuard(g);
    return 'busy';
  }
  try {
    let raw, mt;
    try { raw = readFileSync(lock, 'utf8'); mt = statSync(lock).mtimeMs; } catch { return null; }
    const why = stale(raw, mt);
    if (why === null) return null;
    at('examined');
    const aside = `${lock}.${randomBytes(6).toString('hex')}.stale`;
    try { renameSync(lock, aside); } catch { return null; }
    at('moved');
    let got = null;
    try { got = readFileSync(aside, 'utf8'); } catch {}
    // Never so under the guard (a lock judged stale has no one to replace it); if it were, it goes back where it was.
    if (got !== raw) { try { linkSync(aside, lock); } catch {} rmSync(aside, { force: true }); return null; }
    rmSync(aside, { force: true });
    return { raw, why };
  } finally { rmSync(g, { force: true }); }
}
/** A lock file written whole or not at all (a temporary file linked into place): never seen empty. EEXIST when held. */
export function placeLock(lock, text) {
  const tmp = `${lock}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  try { linkSync(tmp, lock); } catch (e) {
    // No hard links here (some shared or FAT file systems): created, then written, as before.
    if (e.code !== 'EPERM' && e.code !== 'ENOTSUP' && e.code !== 'EOPNOTSUPP' && e.code !== 'EXDEV' && e.code !== 'ENOSYS') throw e;
    const fd = openSync(lock, 'wx', 0o600);
    try { writeSync(fd, text); } finally { closeSync(fd); }
  } finally { rmSync(tmp, { force: true }); }
}
/** A stale lock (staleWhy) removed under the take-over guard, with one line: → whether it was. Held, or being taken: false. */
export function staleLock(lock, say = (l) => console.error(l), at) {
  const t = takeStale(lock, (raw, mt) => staleWhy(raw.trim(), mt), at);
  if (t === null || t === 'busy') return false;
  const pid = /^\d+/.exec(t.raw.trim())?.[0];
  say(`sigelo: removed the stale lock ${lock} (${pid ? `pid ${pid}: ` : 'no pid in it: '}${t.why})`);
  return true;
}
/** The holder of a lock still held, for the refusal: "pid N, running since …" or what is known of it. */
export function holderText(raw) {
  const { first, start } = lockText(raw ?? ''), pid = /^\d+/.exec(first)?.[0];
  if (!pid) return null;
  let since = '';
  if (start !== null) { const hz = 100, t = bootTime() + (Number(start) / hz) * 1000; if (Number.isFinite(t)) since = `, running since ${new Date(t).toISOString().slice(0, 19).replace('T', ' ')} UTC`; }
  return `pid ${pid}${since}`;
}
export function takeLockFile(lock) {
  const text = `${process.pid}\n${machine()}\n`;
  placeLock(lock, text);
  return text;
}
export function transact(name, fn, who = 'sigelo-contact') {
  const lock = `${name}.lock`, idle = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; ; i++) {
    try {
      const text = takeLockFile(lock);
      // Read back: the lock at the name is this one (never otherwise; if it were, it is not ours: looked at again).
      let back = null;
      try { back = readFileSync(lock, 'utf8'); } catch {}
      if (back === text) break;
      continue;
    } catch (e) {
      // Its directory not there yet (a fresh container's default config folder): made (0700), then the lock taken.
      if (e.code === 'ENOENT' && i === 0) { mkdirSync(dirname(lock), { recursive: true, mode: 0o700 }); continue; }
      if (e.code !== 'EEXIST') throw e;
      if (staleLock(lock)) continue;
      if (i === LOCK_TRIES) {
        let l = { first: '', host: null };
        let raw = '';
        try { raw = readFileSync(lock, 'utf8'); l = lockText(raw); } catch {}
        if (l.host !== null) fail('lock', elsewhereText(lock, l.host, l.first));
        const h = holderText(raw);
        // A live holder (its pid runs): named, never "delete the file"; no pid in it (an older client's): as before.
        fail('lock', h !== null ? `${lock} is still held after ${(LOCK_TRIES * LOCK_MS) / 1000} s by ${h}, a running ${who} process on this identity: wait for it, or stop it (kill ${/\d+/.exec(h)[0]})`
          : `${lock} is still held after ${(LOCK_TRIES * LOCK_MS) / 1000} s and names no process (an older release's): if no other ${who} process runs on this identity, delete the file`);
      }
      Atomics.wait(idle, 0, 0, LOCK_MS);
    }
  }
  try { return fn(); } finally { rmSync(lock, { force: true }); }
}

// ---------------------------------------------------------------- one owner per identity

// The pid lock beside an identity file, as apps/agent/sigelo-agent-ui.ts takeLock writes it:
// "<pid>" for a page (kind ui), "<pid> watch" for a watcher, then machine() on a second line.
// A lock whose process is gone is taken over; one held on another host or boot never is.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function holder(text) {
  try {
    const l = lockText(text), m = /^(\d+)( watch)?/.exec(l.first), pid = Number(m?.[1]);
    if (!m || !Number.isSafeInteger(pid) || pid <= 0) return null;
    if (l.host !== null) return { pid, kind: m[2] ? 'watch' : 'ui', host: l.host };
    if (l.gone) return null;
    // Alive, but started later than the process that wrote the lock: its pid reused, stale.
    if (l.start !== null) { const now = pidStart(pid); if (now !== '-' && now !== l.start) return null; }
    return alive(pid) ? { pid, kind: m[2] ? 'watch' : 'ui' } : null;
  } catch { return null; }
}
export async function owner(identity, kind = 'ui') {
  const f = resolve(identity).replace(/\.json$/, '') + '.ui.pid', mine = `${kind === 'ui' ? String(process.pid) : `${process.pid} watch`}\n${machine()}`;
  for (let i = 0; i < 50; i++) {
    try {
      placeLock(f, mine);
      return { release: () => { try { if (readFileSync(f, 'utf8').trim() === mine) rmSync(f, { force: true }); } catch {} } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let raw = null;
      try { raw = readFileSync(f, 'utf8').trim(); } catch {}
      // An empty one younger than LOCK_YOUNG s: another process between creating and writing it (an older writer): held.
      if (raw === '') { let young = false; try { young = Date.now() - statSync(f).mtimeMs < LOCK_YOUNG * 1000; } catch {} if (young) throw Object.assign(new MsgError('busy', `${identity} is being taken by another process: try again`), { holder: null }); }
      if (raw === null) continue;
      const h = holder(raw);
      if (h?.host) throw Object.assign(new MsgError('busy', elsewhereText(identity, h.host, h.pid)), { holder: h });
      if (h !== null) throw Object.assign(new MsgError('busy', `${identity} is held by sigelo-agent ${h.kind} (pid ${h.pid})`), { holder: h });
      // Left by a process that is gone: taken away under the take-over guard, judged by the text read there.
      const t = takeStale(f, (text, mt) => holder(text) !== null || (text.trim() === '' && Date.now() - mt < LOCK_YOUNG * 1000) ? null : 'stale');
      if (t === 'busy') await new Promise((r) => setTimeout(r, 10));
    }
  }
  throw new Error(`cannot take ${f}`);
}

// ---------------------------------------------------------------- the network

/**
 * The HTTP CONNECT proxy for url (https: or wss:), from HTTPS_PROXY or https_proxy, unless NO_PROXY
 * (or no_proxy) names its host: "*", a name (its subdomains too; a leading "." or "*." the same), an
 * address, each with an optional :port. → a URL, or null. Only an http:// proxy; TLS to the relay
 * runs inside the tunnel, verified as without one (NODE_EXTRA_CA_CERTS included).
 */
export function proxyFor(url, env = process.env) {
  const u = new URL(url);
  const raw = env.HTTPS_PROXY || env.https_proxy;
  if ((u.protocol !== 'https:' && u.protocol !== 'wss:') || !raw) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase(), port = u.port || '443';
  for (const e of String(env.NO_PROXY || env.no_proxy || '').toLowerCase().split(/[\s,]+/).filter(Boolean)) {
    if (e === '*') return null;
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(e) ?? (e.split(':').length === 2 ? /^([^:]+):(\d+)$/.exec(e) : null);
    const name = (m ? m[1] : e).replace(/^\*?\./, '.'), p = m?.[2];
    if (p && p !== port) continue;
    if (name.startsWith('.') ? host.endsWith(name) || host === name.slice(1) : host === name || host.endsWith(`.${name}`)) return null;
  }
  let p;
  try { p = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { fail('connect', 'HTTPS_PROXY is not a URL: want http://host:port'); }
  if (p.protocol !== 'http:') fail('connect', `HTTPS_PROXY: ${p.protocol}// proxies are not supported; want http://host:port (HTTP CONNECT)`);
  return p;
}

// An https.Agent whose every connection is a tunnel through proxy (HTTP CONNECT host:port), with
// TLS to the relay inside it: for the HTTP calls (fetch) and for MQTT over WebSocket (ws's agent).
class Tunnel extends HttpsAgent {
  constructor(proxy) { super({ keepAlive: false }); this.proxy = proxy; }
  createConnection(options, cb) {
    const p = this.proxy, host = options.host.includes(':') ? `[${options.host}]` : options.host, target = `${host}:${options.port || 443}`;
    const auth = p.username ? { 'proxy-authorization': `Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}` } : {};
    const req = httpRequest({ host: p.hostname.replace(/^\[|\]$/g, ''), port: p.port || 80, method: 'CONNECT', path: target, agent: false, headers: { host: target, ...auth } });
    req.setTimeout(HTTP_MS, () => req.destroy(new Error(`no answer within ${HTTP_MS / 1000} s`)));
    req.once('connect', (res, sock) => {
      req.setTimeout(0);
      if (res.statusCode !== 200) { sock.destroy(); return cb(new Error(`the proxy ${p.host} answered ${res.statusCode} to CONNECT ${target}`)); }
      cb(null, tlsConnect({ ...options, socket: sock, servername: options.servername || options.host }));
    });
    req.once('error', (e) => cb(new Error(`the proxy ${p.host}: ${e.code ?? e.message}`)));
    req.end();
  }
}
const tunnelFor = (url) => { const p = proxyFor(url); return p ? new Tunnel(p) : null; };

// An HTTPS request through a tunnel, answered in the shape of fetch's Response as the carrier reads it.
function viaTunnel(url, init, agent) {
  return new Promise((resolve, reject) => {
    const body = init.body === undefined ? undefined : Buffer.from(init.body);
    const req = httpsRequest(url, { method: init.method ?? 'GET', agent, signal: init.signal, headers: body ? { 'content-type': 'text/plain;charset=UTF-8', 'content-length': body.length } : {} }, (res) => {
      resolve({ status: res.statusCode, type: 'basic', body: res, headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v === undefined ? null : String(v); } } });
    });
    req.once('error', (e) => reject(Object.assign(new Error(e.message), { cause: e })));
    req.end(body);
  });
}

/** An HTTP request, redirects not followed: → { status, type, headers: { get }, body: chunks as they come }. */
async function nodeFetch(url, init = {}) {
  const agent = tunnelFor(url);
  return agent ? viaTunnel(url, init, agent) : fetch(url, { ...init, redirect: 'manual' });
}

/** An MQTT.js client for url (mqtts://, or wss:// through the HTTPS proxy when one applies). opts:
 *  MQTT.js's, the password a string; payloads published are Uint8Array. */
function mqtt(url, opts) {
  const agent = /^wss?:/.test(url) ? tunnelFor(url) : null;
  const client = connect(url, { ...opts, password: Buffer.from(opts.password, 'utf8'), wsOptions: { ...opts.wsOptions, ...(agent && { agent }) } });
  const publish = client.publish.bind(client);
  client.publish = (topic, message, o, cb) => publish(topic, typeof message === 'string' ? message : Buffer.from(message), o, cb);
  return client;
}

// ---------------------------------------------------------------- the CPU

const zeroBits = (d) => { let n = 0; for (const x of d) { if (x !== 0) return n + Math.clz32(x) - 24; n += 8; } return n; };

// The search's threads: hash-wasm's Argon2id (WebAssembly, as the app's Worker runs it). Each takes
// one search at a time, { job, bits } → a message { tried } after each evaluation and { found }
// once, or { stopped } after a { stop } (read between evaluations); an idle one is kept IDLE_MS for
// the next search (starting one costs ~0.1 s on a phone), then ends.
const HASH_WASM = createRequire(import.meta.url).resolve('hash-wasm');
const POW_THREAD = `const { parentPort, workerData } = require('node:worker_threads');
const { argon2id } = require(workerData);
const zero = ${zeroBits.toString()};
let stop = false;
const tick = () => new Promise((r) => setImmediate(r));
parentPort.on('message', async (msg) => {
  if (msg.stop) { stop = true; return; }
  stop = false;
  const { prefix, salt, m, t, p, bits } = msg;
  try {
    for (let i = 0; ; i++) {
      const out = await argon2id({ password: prefix + i, salt, parallelism: p, iterations: t, memorySize: m, hashLength: 32, outputType: 'binary' });
      if (zero(out) >= bits) return parentPort.postMessage({ found: String(i) });
      await tick();
      if (stop) return parentPort.postMessage({ stopped: true });
      parentPort.postMessage({ tried: i + 1 });
    }
  } catch (e) { parentPort.postMessage({ error: String(e && e.message || e) }); }
});`;
const POW_IDLE_MS = 30000, idleThreads = [];
function powThread() {
  const w = idleThreads.pop();
  if (w) { clearTimeout(w.idle); w.ref(); return w; }
  return new Worker(POW_THREAD, { eval: true, workerData: HASH_WASM });
}
function powIdle(w) {
  w.removeAllListeners('message');
  w.unref();
  w.idle = setTimeout(() => { const i = idleThreads.indexOf(w); if (i >= 0) idleThreads.splice(i, 1); void w.terminate(); }, POW_IDLE_MS);
  w.idle.unref();
  idleThreads.push(w);
}

/** The first c (0, 1, 2, …) with Argon2id(password = prefix ‖ c, salt, m KiB, t passes, p lanes,
 *  32 bytes) starting with `bits` zero bits (carrier.mjs solvePow), or null once Date.now() passes
 *  deadline (or signal aborts). In a worker thread: one evaluation at 64 MiB is ~0.5 s of a core
 *  on a low-end ARM64 CPU, which this thread never waits through, so the process's connections,
 *  keepalives and other identities carry on. onProgress(tried) after each evaluation. */
export function pow(job, bits, { deadline = Infinity, signal, onProgress } = {}) {
  const { prefix, salt, m, t, p } = job ?? {};
  if (typeof prefix !== 'string' || !(salt instanceof Uint8Array) || ![m, t, p].every(Number.isInteger) || !Number.isInteger(bits) || bits < 0 || bits > 64) {
    return Promise.reject(new TypeError('pow: want ({ prefix, salt, m, t, p }, bits 0 to 64)'));
  }
  return new Promise((resolve, reject) => {
    if (Date.now() > deadline || signal?.aborted) return resolve(null);
    const w = powThread();
    let timer = null, done = false;
    // ok: the thread is free again (found, or stopped), else it is ended.
    const end = (f, v, free) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener?.('abort', aborted);
      w.off('error', failed); w.off('exit', exited);
      if (free) powIdle(w); else { w.removeAllListeners('message'); void w.terminate(); }
      f(v);
    };
    // Past the deadline or aborted: answered null now; the thread stops after its evaluation.
    const aborted = () => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener?.('abort', aborted);
      w.removeAllListeners('message');
      w.on('message', (d) => { if (d?.stopped || typeof d?.found === 'string' || d?.error) { w.off('error', failed); w.off('exit', exited); if (d?.error) void w.terminate(); else powIdle(w); } });
      w.postMessage({ stop: true });
      resolve(null);
    };
    const failed = (e) => { if (!done) end(reject, new Error(`proof of work: ${e.message}`), false); };
    const exited = () => { const i = idleThreads.indexOf(w); if (i >= 0) idleThreads.splice(i, 1); if (!done) end(reject, new Error('proof of work: the worker stopped'), false); };
    signal?.addEventListener?.('abort', aborted, { once: true });
    if (deadline !== Infinity) timer = setTimeout(aborted, Math.max(0, deadline - Date.now()));
    w.on('message', (d) => {
      if (typeof d?.found === 'string') end(resolve, d.found, true);
      else if (typeof d?.tried === 'number') onProgress?.(d.tried);
      else end(reject, new Error(`proof of work: ${d?.error ?? 'the worker failed'}`), false);
    });
    w.on('error', failed);
    w.on('exit', exited);
    w.postMessage({ prefix, salt, m, t, p, bits });
  });
}

// ---------------------------------------------------------------- sendFile's path

/**
 * The file at path, read whole for sendFile: a regular file of at most MAX_FILE that sendable lets go (its rules), read
 * through the descriptor that was checked. → { bytes, name }.
 */
export function openPath(file, own) {
  const f = sendable(file, own, MAX_FILE, { keep: true });
  let bytes;
  try { bytes = readFileSync(f.fd); } catch (e) { fail('file', `cannot read ${file}: ${e.code ?? e.message}`, { cause: e }); } finally { closeSync(f.fd); }
  return { bytes, name: f.name };
}

// Where a file may be sent from. "work": the current folder, or SIGELO_SEND_ROOT's (one or more, path.delimiter
// apart): a CLI's, an MCP server's (a misled agent cannot reach the rest of the disk). "any": the operator's own app
// (sigelo-agent ui: a file picked on this computer); SIGELO_SEND_ROOT still limits it when set.
let scope = 'work';
/** The process's send scope: 'work' (the default) or 'any' (the operator's app). → the one before. */
export function sendScope(s) { const was = scope; if (s === 'work' || s === 'any') scope = s; return was; }
const realOr = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const under = (real, dir) => real === dir || real.startsWith(dir.endsWith(sep) ? dir : dir + sep);
// The hosted queue's copies (apps/agent/sigelo-agent-hostqueue.ts): <spool less .spool>.queue-files/q-XXXXXX/f-XXXXXX/<name>,
// made from a file of the session's work folder, checked there; sent by the CLI the host runs.
const QUEUE_COPY = /\.queue-files\/q-[A-Za-z0-9]{6}\/f-[A-Za-z0-9]{6}\/[^/]+$/;
const queueCopy = (real) => sep === '/' && QUEUE_COPY.test(real);
// A recording or a forwarded file the app keeps for sending (<identity>.voice/<name>): beside an identity, not one of its files.
const voiceFile = (real) => /\.voice$/.test(dirname(real));
/** The work folders: SIGELO_SEND_ROOT's when set (each resolved; one that cannot be read refused), else the current folder
 *  (none when it is the root of the file system). */
export function sendRoots(env = process.env) {
  const given = (env.SIGELO_SEND_ROOT ?? '').split(delimiter).filter((x) => x !== '');
  if (given.length > 0) return { set: true, dirs: given.map((d) => { try { return realpathSync(d); } catch { return fail('file', `SIGELO_SEND_ROOT ${d} cannot be read: nothing is sent`); } }) };
  const cwd = realOr(process.cwd());
  return { set: false, dirs: cwd === parse(cwd).root ? [] : [cwd] };
}

/**
 * The checks of openPath without the read (a transfer's file is read in place, chunk by chunk): the file opened once,
 * not through a symbolic link at its last step (O_NOFOLLOW), and every rule applied to where the descriptor points:
 * a regular file of at most max bytes; none of this identity's own (own: { base: the identity file less .json, files:
 * its folder of files received, log: its inbox log }); no secret by name, place or content (secretOf, contentKind),
 * whatever the folder; under a work folder (sendRoots) unless the scope is 'any' or o.again (a file sent before: a retry).
 * A refusal names the kind of file, never what is in it. → { real, name, size, mtimeMs, ino, dev } (and fd with o.keep: the
 * caller closes it).
 */
export function sendable(file, own, max, o = {}) {
  let fd = null, real, s;
  try {
    try {
      const at = realpathSync(file);
      fd = openSync(at, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      s = fstatSync(fd);
      // Where the descriptor really points (Linux: /proc/self/fd), so a folder swapped between the resolve and the open is seen.
      real = at;
      try { real = readlinkSync(`/proc/self/fd/${fd}`); } catch { /* not Linux */ }
      if (!s.isFile()) fail('file', `${file} is not a regular file`);
      if (s.size > max) fail('file_too_large', `${file} is ${s.size} bytes, at most ${max}${max === MAX_FILE ? ' (8 MiB)' : ''} a file`);
    } catch (e) {
      if (e instanceof MsgError) throw e;
      fail('file', `cannot read ${file}: ${e.code === 'ENOENT' ? 'no such file' : e.code === 'ELOOP' ? 'a symbolic link that changed' : e.code ?? e.message}`, { cause: e });
    }
    // This identity's own: x.* beside it, its files received, its log.
    const base = resolve(own.base), received = realOr(own.files ?? `${base}.files`), ownDir = realOr(dirname(base));
    if (under(real, received) || (own.log && real === realOr(own.log)) || (dirname(real) === ownDir && basename(real).startsWith(`${basename(base)}.`) && !voiceFile(real))) {
      fail('file', `${file} is one of this agent's identity files (key, contacts, state, files received, inbox log): not sent`);
    }
    const kind = secretOf(real) ?? contentKind(fd, s.size);
    if (kind) fail('file', `${file} is ${kind}: not sent`);
    const roots = sendRoots();
    if ((roots.set || (scope !== 'any' && o.again !== true)) && !queueCopy(real) && !roots.dirs.some((d) => under(real, d))) {
      fail('file', roots.set ? `${file} is not under SIGELO_SEND_ROOT (${roots.dirs.join(delimiter)}): not sent`
        : `${file} is outside the work folder${roots.dirs.length ? ` (${roots.dirs[0]})` : ''}: not sent; to allow a folder: SIGELO_SEND_ROOT=<dir>`);
    }
    const r = { real, name: basename(real), size: s.size, mtimeMs: s.mtimeMs, ino: s.ino, dev: s.dev };
    if (o.keep) { r.fd = fd; fd = null; }
    return r;
  } finally { if (fd !== null) closeSync(fd); }
}

// Secrets by place: [folder under home (or a function of home, config, data), the kind].
const SECRET_DIRS = (home, config, data, state) => [
  [join(home, '.ssh'), 'an ssh file'], [join(home, '.gnupg'), 'a GnuPG file'],
  [join(home, '.aws'), 'a cloud credentials file'], [join(home, '.azure'), 'a cloud credentials file'], [join(config, 'gcloud'), 'a cloud credentials file'],
  [join(home, '.config', 'gcloud'), 'a cloud credentials file'], [join(home, '.kube'), 'a cluster credentials file'],
  [join(home, '.docker', 'config.json'), 'a credentials file'], [join(home, '.netrc'), 'a credentials file'], [join(home, '.npmrc'), 'a credentials file'],
  [join(home, '.pypirc'), 'a credentials file'], [join(home, '.git-credentials'), 'a credentials file'],
  [join(home, '.claude'), 'a Claude Code credentials or settings file'], [join(home, '.claude.json'), 'a Claude Code credentials or settings file'],
  [join(config, 'gh'), 'a GitHub CLI credentials file'], [join(home, '.config', 'gh'), 'a GitHub CLI credentials file'],
  [join(config, 'moadim'), 'an identity file (moadim)'], [join(home, '.config', 'moadim'), 'an identity file (moadim)'],
  [join(home, 'Library', 'Application Support', 'sigelo-key-agent'), 'a key-agent store'],
];
// sigelo's own folders, by the name's start: [the folder holding them, prefix].
const SIGELO_NAMED = (home, config, data, state) => [config, data, state, join(home, '.config'), join(home, '.local', 'share'), join(home, '.local', 'state')];
const sigeloKind = (name) => /^sigelo-key-agent/.test(name) ? 'a key-agent store' : /^sigelo-wallet/.test(name) ? 'a wallet token or login'
  : /^sigelo-spend/.test(name) ? 'a keeper file (sigelo-spend)' : /^sigelo-bridge/.test(name) ? 'a bridge file (its config and passwords)'
    : /^sigelo-gate/.test(name) ? 'a gate file' : 'a sigelo file (identities, keys, state)';

/** Why `real` (a resolved path) is a secret no tool sends, or null: by its name, a folder secrets live in, or its place among an
 *  identity's files (any profile's, not only the one sending). */
export function secretOf(real) {
  const leaf = basename(real), home = realOr(homedir());
  if (leaf === 'sigelo-mcp-http.token') return 'the sigelo-mcp --http bearer token';
  if (leaf === 'spend.key') return 'a keeper root';
  if (/\.password$/.test(leaf)) return 'a password file';
  if (/\.token$/.test(leaf)) return 'a token file';
  if (/\.(pem|key|p12|pfx)$/i.test(leaf)) return 'a key or certificate file';
  if (/^id_[A-Za-z0-9_-]+$/.test(leaf)) return 'a private key';
  if (leaf === '.env' || leaf.startsWith('.env.')) return 'an environment file (.env)';
  if (/\.keeper\.json$/.test(leaf)) return 'a keeper file';
  if (/\.local\.json$/.test(leaf)) return 'an identity file';
  if (/\.(carrier|contacts|transfers)\.json$|\.inbox\.log$|\.history\.jsonl$/.test(leaf)) return "an identity's state file";
  if (queueCopy(real)) return null;
  // An identity's state, beside it or in its folders (X.local.<anything>: contacts, carrier state, files received, spool,
  // queue, history, inbox log), any profile's; its .voice/ (recordings the app sends) excepted.
  const parts = real.split(sep);
  for (let i = 1; i < parts.length; i++) {
    if (!/\.local\./.test(parts[i])) continue;
    if (i === parts.length - 2 && /\.voice$/.test(parts[i])) break;
    return "an identity's state file";
  }
  // The hosted agent's spool and queue (any identity's name), a keeper's folder (its spend.key beside).
  if (parts.some((p) => /\.(spool|queue|queue-files)$/.test(p))) return 'a host spool or queue file';
  if (existsSync(join(dirname(real), 'spend.key'))) return 'a keeper file';
  const env = process.env;
  const config = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? realOr(env.XDG_CONFIG_HOME) : join(home, '.config');
  const data = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? realOr(env.XDG_DATA_HOME) : join(home, '.local', 'share');
  const state = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? realOr(env.XDG_STATE_HOME) : join(home, '.local', 'state');
  for (const [d, what] of SECRET_DIRS(home, config, data, state)) if (under(real, realOr(d))) return what;
  if (!voiceFile(real)) {
    for (const d of SIGELO_NAMED(home, config, data, state)) {
      const r = realOr(d);
      if (!real.startsWith(r + sep)) continue;
      const first = real.slice(r.length + 1).split(sep)[0];
      if (/^sigelo/.test(first)) return sigeloKind(first);
    }
  }
  return null;
}

// How much of a file contentKind reads: an identity, a keeper or a key agent's store names its secret near the top.
const SNIFF = 64 * 1024;
/** What the start of the open file says it is, when it is a secret: a sigelo identity or key-agent store, a keeper root,
 *  a PEM private key; else null. Never its content in the answer. */
export function contentKind(fd, size) {
  const n = Math.min(size, SNIFF);
  if (n <= 0) return null;
  const b = Buffer.alloc(n);
  let got = 0;
  try { got = readSync(fd, b, 0, n, 0); } catch { return null; }
  const t = b.subarray(0, got).toString('latin1');
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(t) || /-----BEGIN OPENSSH PRIVATE KEY-----/.test(t)) return 'a private key';
  if (!/^\s*(﻿|\xEF\xBB\xBF)?\s*\{/.test(t)) return null;
  if (/"(keeper_root_hex|root_hex)"\s*:/.test(t)) return 'a keeper root';
  if (/"v"\s*:\s*"sigelo-key-agent\//.test(t)) return 'a key-agent store';
  if (/"secret"\s*:/.test(t) && /"genesis"\s*:/.test(t)) return 'an identity file';
  if (/"keeper"\s*:/.test(t) && /"workers"\s*:/.test(t) && /"recovery"\s*:/.test(t)) return 'a keeper file';
  return null;
}

// ---------------------------------------------------------------- the platform

/** The Node platform (README.md "Platforms"), the carrier's default. */
export const platform = Object.freeze({
  files, path, flush: async () => {}, transact, owner, fetch: nodeFetch, mqtt, transports: Object.freeze(['mqtts', 'wss']), pow, openPath,
  get env() {
    return { ...optionsFromEnv(process.env), proxy: process.env.HTTPS_PROXY || process.env.https_proxy || null };
  },
});
