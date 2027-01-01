// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Monero half of the sidecar (MONERO.md §2–§3, SPEC §6 and §6.3). Its own file so the
 * identity-only core stays inside the 100-line adoption budget — see INTEGRATION.md, which
 * counts the two separately.
 *
 * What this process holds, and nothing else Monero-related: the treasury's VIEW-ONLY keys
 * `{ a, B, address, net }`. `wallet-set` refuses any blob carrying a spend key, because a
 * spend key one pipe away from an LLM is the treasury (MONERO.md §2's table). So:
 *
 *  - the identity key signs four things — challenge, binding `sig_id`, rotation, invoice;
 *  - the view key signs exactly one — a binding's `sig_addr`, view mode, at index (0,0);
 *  - nothing here can move a coin.
 *
 * The `sig_addr` is produced LOCALLY, with no wallet and no daemon: it is byte-for-byte what
 * `monero-wallet-rpc` `sign { signature_type: "view", account_index: 0, address_index: 0 }`
 * returns for the same message (SPEC §6.2; `monero-wallet-cli` refuses on a watch-only
 * wallet, the RPC does not). It proves "I can SEE this wallet", which is exactly what a payer
 * needs of a receiver — not "I can spend it", which would need `b`.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, linkSync, openSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { hostname, uptime } from 'node:os';
import type { Binding, Bundle, Genesis, Proof } from 'sigelo';
import { did, SigeloError, structure, verify, verifySig, VERSION } from 'sigelo';
import type { Net } from 'sigelo/dist/monero.js';
import { decodeAddress, sigeloMoneroSigAddr, subaddress, verifySigeloMoneroSigAddr } from 'sigelo/dist/monero.js';
import { head, type Store } from './sigelo-agent.ts';
import type { Signer } from './sigelo-agent-keys.ts';

const one = (f: string, link = false): string => { try { return (link ? readlinkSync(f) : readFileSync(f, 'utf8')).replace(/\s+/g, '') || '-'; } catch { return '-'; } };
/** A pid's start time (clock ticks since boot, /proc/<pid>/stat field 22), or '-' where it cannot be read. As platform-node.mjs pidStart. */
export const pidStart = (pid: number): string => { try { const t = readFileSync(`/proc/${pid}/stat`, 'utf8'); return t.slice(t.lastIndexOf(')') + 2).split(' ')[19] || '-'; } catch { return '-'; } };
/** When this machine started (ms since the epoch): Linux /proc/stat btime, elsewhere now minus the uptime. */
export const bootTime = (): number => { try { const b = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]; if (b) return Number(b) * 1000; } catch {} return Date.now() - uptime() * 1000; };
let here: string | null = null;
/** Where this process's pids mean something, and when it started, the second line of every lock it writes:
 *  "<host> <boot id> <pid namespace> <start>" (Linux: /proc/sys/kernel/random/boot_id, /proc/self/ns/pid, pidStart; elsewhere "-").
 *  As apps/contact/platform-node.mjs machine. */
export const machine = (): string => (here ??= `${hostname().replace(/\s+/g, '') || '-'} ${one('/proc/sys/kernel/random/boot_id')} ${one('/proc/self/ns/pid', true)} ${pidStart(process.pid)}`);
/** A lock's text → its first line, and the holder's host when that is another host or boot (a pid this process cannot see:
 *  never stale; a CLI in a container once took a live watcher's lock), else null. The same host after a reboot: null (gone).
 *  start: the holder's start time, or null. No second line (an older client's): judged by its pid, as before. */
export function lockText(text: string, me: string = machine()): { first: string; host: string | null; gone: boolean; start: string | null } {
  const [first = '', where] = text.trim().split('\n'), [h, b, n, st] = (where ?? '').trim().split(' '), [mh, mb, mn] = me.split(' ');
  const foreign = where !== undefined && (h !== mh || (b === mb && n !== mn));
  // This host, an earlier boot: stale whatever the pid (that pid now names some other process).
  const gone = where !== undefined && !foreign && b !== mb && !!b && b !== '-' && mb !== '-';
  return { first: first.trim(), host: foreign ? h || '?' : null, gone, start: st && st !== '-' ? st : null };
}
/** The refusal for a lock held from elsewhere (file: the identity file, or the lock). */
export const elsewhereText = (file: string, host: string, pid: number | string): string =>
  `${file} is held by a process on another host or boot (${host}, pid ${pid}): stop it there, or use another identity file`;
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code === 'EPERM'; } };
/** Why a lock's text (its file's mtime) is stale, or null while its holder may live. As apps/contact/platform-node.mjs staleWhy:
 *  pid gone; an earlier boot (its boot id, or without one its file older than this boot); its pid started later than its writer. */
export function staleWhy(raw: string, mtimeMs: number = Date.now()): string | null {
  const { first: t, host, gone, start } = lockText(raw);
  if (host !== null) return null;
  const before = mtimeMs < bootTime() - 2000;
  if (!/^\d+/.test(t)) return before ? 'written before this machine restarted' : null;
  const pid = Number(/^\d+/.exec(t)![0]);
  if (pid === process.pid) return null;
  const b = (raw.trim().split('\n')[1] ?? '').trim().split(' ')[1], known = !!b && b !== '-' && machine().split(' ')[1] !== '-';
  if (gone || (!known && before)) return 'written before this machine restarted';
  if (!pidAlive(pid)) return 'its process is gone';
  if (start !== null) { const now = pidStart(pid); if (now !== '-' && now !== start) return 'its pid is another process now'; }
  return null;
}
/** The holder of a lock still held: "pid N" (and since when, where known), or null (no pid in it). */
export function holderText(raw: string): string | null {
  const { first, start } = lockText(raw), pid = /^\d+/.exec(first)?.[0];
  if (!pid) return null;
  const t = start !== null ? bootTime() + (Number(start) / 100) * 1000 : NaN;
  return `pid ${pid}${Number.isFinite(t) ? `, running since ${new Date(t).toISOString().slice(0, 19).replace('T', ' ')} UTC` : ''}`;
}

// Taking a stale lock away. Two processes that both read the same stale lock must never both act on it: the slower one would
// move aside the fresh lock the faster one made meanwhile (a rename acts on whatever is at the name now), and while it put it
// back a third could take the empty name: two holders. So the take-over runs under `<lock>.takeover` (created exclusively, held
// for a few system calls): inside it the lock is read, judged stale by its text, moved aside, read again and removed. A lock
// judged stale has no live holder to release it, and no one else removes it while the guard is held, so what moves is what was
// judged. A guard whose process is gone (killed inside those calls) is itself taken away, as before (moved aside, read again).
const LOCK_GUARD_YOUNG_MS = 10_000;
/** The test hook (SIGELO_TEST_LOCK_PAUSE="<point>=<file>", point examined | moved): at that point of takeStale this process writes
 *  <file>.at and waits until <file> exists (at most 20 s), so a test can interleave another process there. */
function pauseAt(point: 'examined' | 'moved'): void {
  const v = process.env['SIGELO_TEST_LOCK_PAUSE'];
  if (!v || !v.startsWith(`${point}=`)) return;
  const f = v.slice(point.length + 1), idle = new Int32Array(new SharedArrayBuffer(4)), end = Date.now() + 20_000;
  try { writeFileSync(`${f}.at`, String(process.pid)); } catch {}
  while (Date.now() < end) { try { statSync(f); return; } catch {} Atomics.wait(idle, 0, 0, 10); }
}
/** The guard of a lock's take-over left by a process that is gone: moved aside, read again, removed (only that one). */
function clearGuard(g: string): void {
  let raw: string, mt: number;
  try { raw = readFileSync(g, 'utf8').trim(); mt = statSync(g).mtimeMs; } catch { return; }
  if (raw === '' ? Date.now() - mt < LOCK_GUARD_YOUNG_MS : staleWhy(raw, mt) === null) return;
  const aside = `${g}.${randomBytes(6).toString('hex')}.stale`;
  try { renameSync(g, aside); } catch { return; }
  let got: string | null = null;
  try { got = readFileSync(aside, 'utf8').trim(); } catch {}
  if (got !== raw) { try { linkSync(aside, g); } catch {} }
  rmSync(aside, { force: true });
}
/**
 * The lock file `lock` taken away when `stale(text, mtimeMs)` judges its text stale (→ a reason, or null while held), under the
 * take-over guard. → { raw, why } of the lock removed; 'busy' when another process is taking it over right now (wait a moment
 * and look again); null when there was nothing stale to take.
 */
export function takeStale(lock: string, stale: (raw: string, mtimeMs: number) => string | null): { raw: string; why: string } | 'busy' | null {
  const g = `${lock}.takeover`, mine = `${process.pid}\n${machine()}\n`;
  try { placeLock(g, mine); } catch (e) {
    const c = (e as { code?: string }).code;
    if (c === 'ENOENT') return null;
    if (c !== 'EEXIST') throw e;
    clearGuard(g);
    return 'busy';
  }
  try {
    let raw: string, mt: number;
    try { raw = readFileSync(lock, 'utf8'); mt = statSync(lock).mtimeMs; } catch { return null; }
    const why = stale(raw, mt);
    if (why === null) return null;
    pauseAt('examined');
    const aside = `${lock}.${randomBytes(6).toString('hex')}.stale`;
    try { renameSync(lock, aside); } catch { return null; }
    pauseAt('moved');
    let got: string | null = null;
    try { got = readFileSync(aside, 'utf8'); } catch {}
    // Never so under the guard (the lock judged stale has no one to replace it); if it were, the lock goes back where it was.
    if (got !== raw) { try { linkSync(aside, lock); } catch {} rmSync(aside, { force: true }); return null; }
    rmSync(aside, { force: true });
    return { raw, why };
  } finally { rmSync(g, { force: true }); }
}

/** A stale lock (staleWhy): removed under the take-over guard, one line. Held elsewhere: never. → whether it was removed. */
function staleLock(lock: string): boolean {
  const t = takeStale(lock, (raw, mt) => staleWhy(raw.trim(), mt));
  if (t === null || t === 'busy') return false;
  const pid = /^\d+/.exec(t.raw.trim())?.[0];
  console.error(`sigelo-agent: removed the stale lock ${lock} (${pid ? `pid ${pid}: ` : 'no pid in it: '}${t.why})`);
  return true;
}

/** The view-only treasury, as it sits in the identity file. `next_minor` is per account. */
export interface MoneroWallet { net: Net; a: string; B: string; address: string; next_minor: Record<string, number> }
/** SPEC §6.3. `amount` is a STRING of atomic units: a float in a signed object is forbidden. */
export interface InvoiceBody {
  v: string; typ: 'invoice'; did: string; method: string; addr: string;
  iat: number; exp: number; nonce: string; amount?: string; memo?: string;
}
export interface Invoice { body: InvoiceBody; sig: string }

const NETS: Net[] = ['mainnet', 'stagenet', 'testnet'];
const BINDING_TTL = 30 * 86400; // §6.1: keep bindings short-lived; `bind` again to extend.
const LOOKAHEAD = 200;          // wallet2.cpp:131 — past this a restored wallet is blind.
const [LOCK_TRIES, LOCK_MS] = [100, 25]; // 2.5s: long enough for a sidecar run, short enough to notice
/** Every spelling of a spend key that `sigelo-offline` or a wallet dump could carry. */
const SPEND_KEYS = ['b', 'spend_key', 'private_spend_key', 'secret_spend_key', 'spendKey'];
const FIELDS = ['net', 'view_key', 'public_spend_key', 'address'];

const hex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, 'hex'));
/** Multibase base58btc (SPEC §2): the library's encoder is internal to it, and a nonce only
 *  ever needs to be minted, never read back. Leading zero bytes keep their `1`, as in §2. */
function nonce16(): string {
  const b = randomBytes(16);
  let n = BigInt('0x' + b.toString('hex')), s = '';
  for (; n > 0n; n /= 58n) s = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(n % 58n)]! + s;
  for (const byte of b) { if (byte !== 0) break; s = '1' + s; }
  return 'z' + s;
}
/** The configured treasury, or the reason there isn't one. */
export function wallet(s: Store): MoneroWallet {
  if (!s.monero) throw new SigeloError('monero: no wallet configured — run `sigelo-agent wallet-set` with the `agent.treasury` object from `sigelo-offline derive`');
  return s.monero;
}

/**
 * Install the view-only treasury. Input is exactly `sigelo-offline derive`'s
 * `agent.treasury` — `{ view_key, public_spend_key, address }` — plus its `net`.
 *
 * The last check is the load-bearing one: `subaddress(a, B, 0, 0)` IS the standard address
 * `varint(prefix) ‖ B ‖ aG ‖ checksum`, so one string comparison proves the network, the
 * kind, that the spend key is `B` and that the view key really is the secret behind `A`.
 * Without it a typo installs a wallet the agent can neither see nor prove.
 */
export function walletSet(s: Store, input: unknown): Store {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new SigeloError('wallet-set: input is not a JSON object');
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (SPEND_KEYS.includes(k)) throw new SigeloError(`wallet-set: refusing input carrying ${JSON.stringify(k)} — that is a SPEND key. This process reads untrusted text all day; MONERO.md §2 gives it the treasury's VIEW only. Pass the \`agent.treasury\` object from \`sigelo-offline derive\`, never \`operator\` or \`air_gapped\`.`);
    if (!FIELDS.includes(k)) throw new SigeloError(`wallet-set: unknown field ${JSON.stringify(k)} — expected exactly { ${FIELDS.join(', ')} }${k === 'restore_height' ? '. This process scans no chain (view keys only, no wallet-rpc): a restore height belongs to the wallet that scans, set where it is made: sigelo-spend wallet-restore --restore-height <n> | --restore-date YYYY-MM-DD (MONERO.md §6)' : ''}`);
  }
  for (const f of FIELDS) if (typeof o[f] !== 'string') throw new SigeloError(`wallet-set: missing or non-string ${f}`);
  const net = o['net'] as Net;
  if (!NETS.includes(net)) throw new SigeloError(`wallet-set: net is ${JSON.stringify(net)}, not one of ${NETS.join(', ')}`);
  const [a, B, address] = [o['view_key'] as string, o['public_spend_key'] as string, o['address'] as string];
  for (const [n, v] of [['view_key', a], ['public_spend_key', B]]) if (!/^[0-9a-fA-F]{64}$/.test(v!)) throw new SigeloError(`wallet-set: ${n} is not 32 bytes of hex`);
  const d = decodeAddress(address); // throws MoneroError on a bad checksum or prefix
  if (d.net !== net) throw new SigeloError(`wallet-set: address is a ${d.net} address but net says ${net}`);
  if (d.kind !== 'standard') throw new SigeloError(`wallet-set: address is ${d.kind} — this view-only agent binds the BASE address only: SPEC §6.2 accepts a subaddress too, but signing for one needs the spend key, in either mode, and this process never holds it`);
  if (subaddress({ a: hex(a), B: hex(B), major: 0, minor: 0, net }) !== address) throw new SigeloError('wallet-set: address does not match the keys — its spend key is not public_spend_key, or its view key is not view_key·G');
  // A new wallet retires any binding naming the old one: that address is no longer watched.
  s.bindings = (s.bindings ?? []).filter((x) => x.body.method !== 'monero' || x.body.addr === address);
  s.monero = { net, a: a.toLowerCase(), B: B.toLowerCase(), address, next_minor: s.monero?.address === address ? s.monero.next_minor : {} };
  return s;
}

/**
 * SPEC §6 binding for the CURRENT DID, cross-signed: `sig_id` by the identity key, `sig_addr`
 * by the view key over the identical §3 signing input. The body is built here as sigelo's
 * `bind()` builds it, because `sig_id` comes from `me`, the identity's signer
 * (sigelo-agent-keys.ts), whatever holds the key; the wallet signature goes over that same body.
 */
export function bindMonero(s: Store, now: number, me: Signer): Binding {
  const w = wallet(s);
  const body: Binding['body'] = { v: VERSION, typ: 'binding', id: did(head(s)), method: 'monero', addr: w.address, iat: now, exp: now + BINDING_TTL, nonce: nonce16() };
  structure(body, 'binding');
  const b = { body, sig_id: me.sign(body) };
  const sig_addr = sigeloMoneroSigAddr(b.body, { mode: 'view', secret: hex(w.a), spendPub: hex(w.B), viewPub: decodeAddress(w.address).view });
  if (!verifySigeloMoneroSigAddr(b.body, w.address, sig_addr).good) throw new SigeloError('bind: the sig_addr we just made does not verify against addr — the stored view key does not belong to this address');
  const binding: Binding = { ...b, sig_addr };
  // One binding per method: a stale one for a retired address is a payment address nobody watches.
  s.bindings = (s.bindings ?? []).filter((x) => x.body.method !== 'monero').concat(binding);
  return binding;
}

/**
 * The next unused receive subaddress of `account` (MONERO.md §3). Never reused across
 * counterparties: two payers to one subaddress can link each other. Account 0 starts at minor
 * 1 because (0, 0) is the base address itself; every other account starts at 0.
 */
export function receive(s: Store, major: number): { account: number; index: number; address: string } {
  const w = wallet(s);
  if (!Number.isSafeInteger(major) || major < 0) throw new SigeloError(`receive: --account must be a non-negative integer, got ${JSON.stringify(major)}`);
  const minor = w.next_minor[String(major)] ?? (major === 0 ? 1 : 0);
  w.next_minor[String(major)] = minor + 1;
  // Past the wallet's lookahead a RESTORED wallet does not scan for this index, so money sent
  // here would be invisible until the gap is closed by hand. Warn; do not silently refuse.
  if (minor > LOOKAHEAD) console.error(`sigelo-agent: minor index ${minor} is past the default wallet lookahead of ${LOOKAHEAD} (wallet2.cpp:131) — a restored treasury will not see payments to it until its lookahead is raised`);
  return { account: major, index: minor, address: subaddress({ a: hex(w.a), B: hex(w.B), major, minor, net: w.net }) };
}

/**
 * `load -> receive -> save` is a read-modify-write of one counter. Two sidecar invocations
 * racing through it hand the SAME subaddress to two counterparties, and two payers to one
 * subaddress can link each other (MONERO.md §3) — the one thing `receive` exists to prevent.
 * EVERY load→save command takes it (cli.ts `update`): a `bind` that loaded before a `receive`
 * saved would write the old counter back just as surely as a second `receive` would.
 * `wx` is an atomic create, so exactly one process holds the lock at a time; `Atomics.wait` is
 * the only sleep available on a synchronous path. A lock whose holder is gone (its pid, its boot, its
 * start time: staleWhy) is broken with one line; a live holder's is waited for, then named, never broken.
 */
/** A lock written whole or not at all (a temporary file linked into place; as platform-node.mjs placeLock). EEXIST: held. */
function placeLock(lock: string, text: string): void {
  const tmp = `${lock}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  try { linkSync(tmp, lock); } catch (e) {
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes((e as { code?: string }).code ?? '')) throw e;
    const fd = openSync(lock, 'wx', 0o600);
    try { writeSync(fd, text); } finally { closeSync(fd); }
  } finally { rmSync(tmp, { force: true }); }
}
export function withLock<T>(path: string, fn: () => T): T {
  const lock = `${path}.lock`;
  const idle = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; ; i++) {
    try { placeLock(lock, `${process.pid}\n${machine()}\n`); break; } catch (e) {
      // EEXIST: held. On Windows an open during the holder's delete can come back EPERM/EBUSY/EACCES
      // (the file is marked for deletion but still there): held too, retry.
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes((e as { code?: string }).code ?? '')) throw e;
      // Its process gone (a killed CLI): removed with one line (apps/contact/platform-node.mjs staleLock).
      if (staleLock(lock)) continue;
      if (i === LOCK_TRIES) {
        let raw = '', l: { first: string; host: string | null } = { first: '', host: null };
        try { raw = readFileSync(lock, 'utf8'); l = lockText(raw); } catch {}
        if (l.host !== null) throw new SigeloError(`lock: ${elsewhereText(lock, l.host, l.first)}`);
        // A live holder: named, never "delete the file"; no pid in it (an older release's): as before.
        const h = holderText(raw);
        throw new SigeloError(h !== null ? `lock: ${lock} is still held after ${(LOCK_TRIES * LOCK_MS) / 1000}s by ${h}, a running sigelo-agent on this identity: wait for it, or stop it (kill ${/\d+/.exec(h)![0]})`
          : `lock: ${lock} is still held after ${(LOCK_TRIES * LOCK_MS) / 1000}s and names no process (an older release's): if no other sigelo-agent runs on this identity, delete the file`);
      }
      Atomics.wait(idle, 0, 0, LOCK_MS);
    }
  }
  try { return fn(); } finally { rmSync(lock, { force: true }); }
}

/**
 * Is `addr` a subaddress THIS wallet handed out? We hold `(a, B)`, so every index `receive`
 * has issued can be re-derived and compared — the same one-string-comparison proof
 * `wallet-set` uses on the base address. A subaddress cannot be tested against a wallet any
 * other way: `D = B + H_s("SubAddr\0" ‖ a ‖ major ‖ minor)·G` has no inverse, so this walks
 * the issued range and stops at the hit.
 */
function issued(w: MoneroWallet, addr: string): boolean {
  for (const [major, next] of Object.entries(w.next_minor)) {
    for (let minor = major === '0' ? 1 : 0; minor < next; minor++) {
      if (subaddress({ a: hex(w.a), B: hex(w.B), major: Number(major), minor, net: w.net }) === addr) return true;
    }
  }
  return false;
}

/**
 * SPEC §6.3. Names where to pay THIS time; signed by the identity key, exchanged bilaterally,
 * never in a bundle (`typ` keeps it out of every bundle slot). sigelo cannot prove the
 * subaddress belongs to the bound wallet — that would need the view key — so the signature is
 * the claim and the binding is its anchor.
 */
export function invoice(s: Store, o: { addr: string; amount?: string; memo?: string; ttl: number }, now: number, me: Signer): Invoice {
  const w = wallet(s);
  const d = decodeAddress(o.addr);
  if (d.kind !== 'subaddress') throw new SigeloError(`invoice: addr is a ${d.kind} address — invoice a fresh subaddress from \`receive\`, never the base address (MONERO.md §3)`);
  if (d.net !== w.net) throw new SigeloError(`invoice: addr is a ${d.net} address, this wallet is ${w.net}`);
  if (o.amount !== undefined && !/^(0|[1-9][0-9]*)$/.test(o.amount)) throw new SigeloError(`invoice: amount must be a decimal string of atomic units (SPEC §3 forbids floats in signed objects), got ${JSON.stringify(o.amount)}`);
  if (!Number.isSafeInteger(o.ttl) || o.ttl <= 0) throw new SigeloError(`invoice: --ttl must be a positive integer number of seconds, got ${JSON.stringify(o.ttl)}`);
  // THREAT-MODEL §4: `addr` is a string this process was handed, and this process reads
  // attacker-controlled text all day. An invoice is what a payer pays, so signing someone
  // else's subaddress with the identity key hands them the money — and unlike a stolen
  // identity key, a spent coin is not recoverable. Only an address `receive` minted counts.
  if (!issued(w, o.addr)) throw new SigeloError(`invoice: ${o.addr} is not a subaddress this wallet has handed out — invoice one from \`receive\`, because a payer pays what this signature names`);
  const body: InvoiceBody = {
    v: VERSION, typ: 'invoice', did: did(head(s)), method: 'monero', addr: o.addr,
    iat: now, exp: now + o.ttl, nonce: nonce16(),
    ...(o.amount !== undefined && { amount: o.amount }), ...(o.memo !== undefined && { memo: o.memo }),
  };
  structure(body, 'invoice'); // §3.1, and the canonicalizer's float check with it
  return { body, sig: me.sign(body) }; // the hot key's fourth and last job
}

/**
 * The payer's side (SPEC §6.3, §9.1-style verdict). Refusals name the failing check. Order:
 * structure, the bundle, the invoice's DID inside that bundle's chain, the signature, the
 * clock, a `proven` binding for the same method, and the two addresses agreeing on network.
 */
export function verifyInvoice(inv: unknown, bundle: Bundle, now: number): {
  did: string; current: boolean; method: string; addr: string; amount: string | null; memo: string | null;
  expires_in: number; binding: { addr: string; proof: Proof }; net: Net; attested_by: string[];
} {
  const env = inv as { body?: InvoiceBody; sig?: unknown };
  structure(env?.body, 'invoice');
  const body = env.body!;
  if (typeof env.sig !== 'string') throw new SigeloError('verify-invoice: envelope has no sig');
  if (body.method !== 'monero') throw new SigeloError(`verify-invoice: method ${JSON.stringify(body.method)} — this helper checks Monero invoices`);
  const result = verify(bundle, now); // structural failure, fork or cycle throws here
  const genesis = [bundle.genesis, ...bundle.rotations.map((r) => r.next_genesis)].find((g: Genesis) => did(g) === body.did);
  if (!genesis || !result.chain.includes(body.did)) throw new SigeloError(`verify-invoice: ${body.did} is not a node of the bundle's chain — the invoice names an identity this bundle does not describe`);
  // The CURRENT key and no other. A rotation retires the key before it (SPEC §7), and the
  // reason to rotate is that the old one may be in someone else's hands (THREAT-MODEL §2.4,
  // §3.6) — so "a retired key names where to pay" is precisely the case this must refuse, not
  // report. sigelo-spend applies the same rule to the invoices it honours (MONERO.md §4).
  if (body.did !== result.did) throw new SigeloError(`verify-invoice: the invoice is signed for ${body.did}, which this chain has ROTATED AWAY from — the current DID is ${result.did}. A retired key must not name a payment address; ask for a fresh invoice.`);
  if (!verifySig(genesis.key, body, env.sig)) throw new SigeloError('verify-invoice: signature does not verify under the current identity key of did');
  if (!(body.iat <= now && now < body.exp)) throw new SigeloError(`verify-invoice: expired or not yet valid — iat ${body.iat} <= ${now} < exp ${body.exp} is false`);
  const binding = result.bindings.find((b) => b.body.method === body.method && b.proof === 'proven');
  if (!binding) throw new SigeloError(`verify-invoice: the bundle has no PROVEN ${body.method} binding — §6.1 forbids sending funds to an address whose proof is not \`proven\``);
  const [to, bound] = [decodeAddress(body.addr), decodeAddress(binding.body.addr)];
  if (to.net !== bound.net) throw new SigeloError(`verify-invoice: invoice addr is ${to.net}, the bound wallet is ${bound.net} (§6.2: the signature hash does not cover the network prefix, so this must be checked here)`);
  // MONERO.md §3/§4: an invoice names a fresh SUBaddress. Any other kind is not one `receive`
  // minted — a standard address could be any wallet at all. sigelo-spend refuses the same.
  if (to.kind !== 'subaddress') throw new SigeloError(`verify-invoice: invoice addr is a ${to.kind} address — an invoice names a subaddress (MONERO.md §3, §4)`);
  return {
    did: body.did, current: body.did === result.did, method: body.method, addr: body.addr,
    amount: body.amount ?? null, memo: body.memo ?? null, expires_in: body.exp - now,
    binding: { addr: binding.body.addr, proof: binding.proof }, net: to.net,
    attested_by: Object.keys(result.attestations),
  };
}
