// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Devices (DEVICES.md): this account on a phone or a second computer, by QR.
 * SAFE: worker i of the operator's keeper root, its own DID, tier own, its operator attestation 14
 * days. FULL (--full, "type FULL"): the same, plus the operator identity and the keeper root K_j,
 * sent once end to end after the words (online) or sealed in the frames (offline); written on the
 * device keychain-sealed where a store answers. The operator keeps a signed device list
 * (<identity>.devices.json) and sends it to every device at each change; `device revoke` wipes a
 * reachable device (9.1) or, --lost, does the steps of 9.2 that need no words and prints the rest.
 * The seat (D3, devices.md §4.3): the one FULL device that logs in as the operator, named in the signed
 * list (seat: {holder, epoch, iat}). Every operator login first reads this machine's device inbox
 * (seatGate), so a newer seat record is seen; elsewhere, it refuses seat_elsewhere. `device seat give`
 * and `take` move it with a sealed snapshot of the operator's state (apps/contact/device.mjs sealSnapshot);
 * `take --force` imports the newest snapshot held and starts every session afresh. A standby keeps
 * the operator's state only sealed (<identity>.snapshot.sgs). Device messages are handled wherever
 * the inbox is read: inbox, watch, the page, MCP (deviceRound).
 * Records (multi-device M1, apps/contact/sync.mjs): what a person sees and edits, the same on every device of the
 * list, SAFE included, never a key. The seat folds its own files into records (<operator>.records.json) and
 * forwards what changed as `sync`; a device sends its edits as `sync` (kept in <device>.records.json until the
 * seat acks them) and asks `state-ask` when fresh or after a gap; the seat answers `state`. Last writer wins.
 * Mirroring (multi-device M2, apps/contact/mirror.mjs): the seat's carrier keeps every message it takes or sends as an
 * Item for its standbys (setMirror, at every seat round) and sends one `mirror` per device a round; a device files them
 * in its page history (never inbox.log). A standby replies through the seat (`device send`, its page): the seat sends
 * as you and answers `sent`; `fetch` asks for a mirrored file's bytes; an old seat hands over what it never passed on
 * (`handover`). A standby's record edits (`device edit`, its page) are written back into the seat's files (names and
 * tiers, tags, read marks with the seen receipt, chat settings); agents and groups change at the seat only.
 * The protocol side is apps/contact/device.mjs (frames, the sealed container, the material, the list),
 * apps/contact/enrol.mjs (the online flow) and apps/contact/qr*.mjs; this file is argv, the terminal and files.
 *
 *   online   device add → enrolment's short code as a QR (SIGELO:DEV:…); device scan on the device =
 *            init --enrol; the operator's side asks the four words on /dev/tty before the key goes.
 *   offline  device add --offline → the material sealed under k words, shown as QR frames, then
 *            (after Enter) the words; device scan reads the frames (any order), asks the words on
 *            /dev/tty, rebuilds and writes the identity, and accepts the 7-day operator invite.
 * Images: zbarimg when it is on PATH (execFile, never a shell, 10 s), else PNG built in.
 */
import { execFile } from 'node:child_process';
import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ReadStream, WriteStream } from 'node:tty';
import { did, keygen, verify, verifySig, VERSION, type Attestation, type Genesis } from 'sigelo';
import { addAttestation, addIssuer, bundleOf, chainOf, identityPath, head, load, save, type Store } from './sigelo-agent.ts';
import { isSealed, passphrase, sealRoot, sealSeed, seedOf, signer } from './sigelo-agent-keys.ts';
import * as keychain from './sigelo-agent-keychain.ts';
import { withLock } from './sigelo-agent-monero.ts';
import { agentsDirFor, askWatcher, contactModule, debug, heldPath, holderFor, kickPath, lease, LEASE_EXIT, lockHolder, putBack, safeJson, safeText, type Batch } from './sigelo-agent-contact.ts';
import { carrierFor, checkOperator, dropTemp, flags, initEnrol, keeperPath, libs, operatorPath, readKeeper, report, rootOf, runMachine, writeKeeper, type Keeper, type Out } from './sigelo-agent-enrol.ts';

export const USAGE = `Devices (DEVICES.md): this account on a phone or a second computer, by QR (SAFE: an own agent; FULL: you)
  device add --name <n> [--full]           --full: your identity and keeper root go too (asks "type FULL"; a terminal)
       [--wait <s>]                        online: a one-time QR (10 minutes); asks the device's four words
       [--tier friend|quiet] [--days <d>]  on this terminal before its key goes; --yes-words-checked: not
       [--png <dir>] [--yes-words-checked] asked, only printed (compare them after; revoke it if they differ)
                                           --days: its attestation, 1 to 90 (default 14)
  device add --name <n> --offline          no network: the identity sealed in QR frames, then (Enter) the
       [--words 5..8] [--png <dir>] [--paged]  six words to type on the device; never both on one screen
  device scan [<code>|--text <t|->|--image <file>…] [--name <n>] [--into <file>] [--wait <s>]
                                           on the device: a QR's text, a code, or images (any order);
                                           words read on the terminal; into sigelo.<name>.local.json
  device scan --finish [--into <file>]     a scan cut off taken up again (online: the pairing, then the list and, FULL,
                                           the identity); offline: the operator invite, once online
  device status [--identity <device file>]  this device: its list, rank, the seat; what a cut scan still waits for
  device show-qr [--png <dir>]             the pending online QR again (10 minutes)
  device list [--json]                     the devices of your roster: name, rank, worker, DID, paired, revoked
  device revoke <name> [--lost] [--wait <s>]  wipe a device you hold (it deletes its keys, answers); --lost: revoke
                                           and forget it now, and print the steps that need your 25 words
  device sync [--wait <s>] [--renew] [--full]  the seat: the signed list, a snapshot, your records (contacts, groups,
                                           agents, chat settings, read marks, tags, the market) to every device, renewals due
                                           (--renew: all now; --full: every record again); their answers read
  device sync --identity <device file> [--full]  on a device: send its record edits; take the list, seat, snapshot,
                                           records, renewal or wipe that came (--full: ask for every record again)
  device send --identity <device file> --to <contact> --text <t> [--wait <s>]
                                           on a standby: a message through the seat, which sends it as you
  device edit --identity <device file> --contact <c> --name <n> | --tier <t> | --tag <a,b> | --read <unix s>
                                           on a device: rename, tier, tags, read mark; sent to the seat (agents
                                           and groups change at the seat only: sync_seat_only)
  device seat [status]                     who holds the seat (logs in as you), its epoch, the snapshot held here
  device seat init --name <n>              once, on the machine that logs in as you: it becomes device <n>, the seat
  device seat give <name> [--with-history] the seat: the snapshot to <name>, the seat to it; this machine stops
  device seat take [--wait <s>]            a FULL standby: ask the seat for it (it sends the snapshot)
  device seat take --force [--again]       the seat is lost or off: the newest snapshot here, every session afresh;
                                           the seat seen within the hour: a second confirm (--again)
  device add --name <n> --keep [--offline] a backup-only device: SAFE, no chats, never the seat; it keeps the sealed copy
                                           and writes it back to the relay when the seat has been silent a day
  device vault [status | on | off | refresh]  the seat: a sealed copy of your devices and contacts at the relay (off by
                                           default; the relay learns its size and when it was refreshed); off: deleted
  device … --identity <worker file>       a cluster worker (enrol --cluster; CLUSTER.md "One DID on several nodes"): the same
                                           verbs for its nodes; one node, the seat, logs in as the worker; no --keep, no vault
  device cluster [status] --identity <worker file>  its nodes, the seat, which node's hooks act
  device cluster hooks here|seat|<node> --identity <worker file>  at the seat: the one node whose hooks act (default the seat)
  device cluster failover <minutes>|off --identity <worker file>  at the seat: opt-in automatic failover (off by default): the seat
                                           silent that long (the relay says its session is gone), the FULL standby with the lowest
                                           index takes it by force; the old seat, back, becomes a standby (also seat init --failover)
  keeper --from-words --restore [--name <n>] [--take [--again]]  a new machine: the copy read with your words alone;
                                           the seat seen within a day: add it from there (or --take; within the hour --again)`;

// apps/contact/ is plain JavaScript: its modules are typed loosely here, as contactLib's are.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mod = Record<string, any>;
type Dev = Mod;
type Qr = Mod;
type QrDecode = Mod;
interface Qrm { size: number; version: number; modules: boolean[][] }

const note = (s: string): void => console.error(`sigelo-agent: ${safeText(s)}`);
const out = (x: unknown): void => console.log(safeJson(JSON.stringify(x, null, 2)));
const nowS = (): number => Math.floor(Date.now() / 1000);
const until = (t: number): string => new Date(t * 1000).toISOString().replace('.000', '');
const usageError = (why: string): Error => Object.assign(new Error(why), { usage: true });
const refuse = (check: string, why: string): never => { throw Object.assign(new Error(`${check}: ${why}`), { check }); };
const WAIT_MAX = 900, WAIT_ADD = 600, WAIT_SCAN = 120, SCAN_MS = 10000;
const failed = (e: unknown): number => {
  note(e instanceof Error ? e.message : String(e));
  debug(e, { identity: identityPath() });
  if ((e as { usage?: boolean }).usage) { console.error(USAGE); return 2; }
  return (e as { check?: string }).check === 'identity_in_use' ? LEASE_EXIT : 1;
};
function seconds(v: string | undefined, dflt: number): number {
  if (v === undefined) return dflt;
  if (!/^\d+$/.test(v) || Number(v) > WAIT_MAX) throw usageError(`--wait: whole seconds, 0 to ${WAIT_MAX}, not ${JSON.stringify(v)}`);
  return Number(v);
}
const int = (flag: string, v: string | undefined, lo: number, hi: number, dflt: number): number => {
  if (v === undefined) return dflt;
  if (!/^\d+$/.test(v) || Number(v) < lo || Number(v) > hi) throw usageError(`${flag}: ${lo} to ${hi}, not ${JSON.stringify(v)}`);
  return Number(v);
};

// ---------------------------------------------------------------- the terminal

/** Whether this process has a controlling terminal (/dev/tty opens). */
export function hasTty(): boolean { try { closeSync(openSync('/dev/tty', 'r+')); return true; } catch { return false; } }
/** Write to the terminal (not stdout, not stderr: a pipe or a log never gets it). */
export async function ttyWrite(text: string): Promise<void> { const f = await openFile('/dev/tty', 'w'); try { await f.write(text); } finally { await f.close(); } }
/** One line from /dev/tty after `prompt`; hidden: not echoed (raw mode). */
export async function ttyLine(prompt: string, hidden = false): Promise<string> {
  const fd = openSync('/dev/tty', 'r+'), rs = new ReadStream(fd), ws = new WriteStream(fd);
  ws.write(prompt);
  return new Promise((done) => {
    let s = '';
    if (hidden) rs.setRawMode(true);
    rs.setEncoding('utf8');
    const finish = (v: string): void => { rs.off('data', on); if (hidden) { rs.setRawMode(false); ws.write('\n'); } rs.pause(); rs.destroy(); done(v); };
    const on = (d: string): void => {
      for (const ch of d) {
        if (ch === '\u0003') { if (hidden) rs.setRawMode(false); ws.write('\n'); process.exit(130); }
        if (ch === '\r' || ch === '\n') { finish(s); return; }
        s = ch === '\u007f' || ch === '\b' ? s.slice(0, -1) : s + ch;
      }
    };
    rs.on('data', on);
  });
}
const CLEAR = '\x1b[2J\x1b[3J\x1b[H';

function drawQr(q: Qr, text: string, maxVersion = 40): { m: Qrm; lines: string[] } {
  const m = q.encode(text, { ecc: 'M', maxVersion }) as Qrm;
  return { m, lines: q.toTerminal(m, { quiet: 2 }) };
}
/** A text as QR lines for the terminal (apps/contact/qr.mjs), quiet zone 2. */
export async function terminalQr(text: string): Promise<string[]> { return drawQr(await contactModule<Qr>('qr'), text).lines; }
/** The terminal's width in columns, else 80. */
const columns = (): number => process.stderr.columns || process.stdout.columns || 80;
/** The largest QR version a terminal of `cols` columns shows with a quiet zone of 2: 17 + 4v + 4 ≤ cols, at most 20. */
export const versionFor = (cols: number): number => Math.max(1, Math.min(20, Math.floor((cols - 21) / 4)));
function writePng(q: Qr, dir: string, file: string, m: Qrm): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = join(resolve(dir), file);
  writeFileSync(f, q.toPng(m, { scale: 8, quiet: 4 }), { mode: 0o600 });
  return f;
}

// ---------------------------------------------------------------- images

/** The QR texts in an image file: zbarimg when on PATH (execFile, 10 s), else PNG built in, else scan_format. */
export async function scanImage(path: string, dec: QrDecode, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  if (!existsSync(path)) refuse('scan_format', `${path}: no such file`);
  const z = await new Promise<{ ok: boolean; text?: string; missing?: boolean }>((done) => {
    execFile('zbarimg', ['--raw', '-q', '--', path], { timeout: SCAN_MS, encoding: 'utf8', env, maxBuffer: 1 << 20 }, (e, stdout) => {
      if (e && (e as { code?: unknown }).code === 'ENOENT') done({ ok: false, missing: true });
      else if (e) done({ ok: false });
      else done({ ok: true, text: stdout });
    });
  });
  if (z.ok && z.text) return z.text.split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean);
  const bytes = readFileSync(path);
  const png = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!png) refuse('scan_format', `${path} is not a PNG${z.missing ? ', and zbarimg is not installed: install zbar (zbarimg) or save the image as PNG' : ' and zbarimg read no code in it'}`);
  return [dec.scanPng(new Uint8Array(bytes))];
}

// ---------------------------------------------------------------- add

const qrPath = (op: string): string => op.replace(/\.json$/, '') + '.device-qr.json';
/**
 * The next node index: past every one the roster and the list hold. A forced take from a snapshot older than the last `device
 * add` leaves that node out of the new seat's roster, never out of its list: from the roster alone its index (and so its DID,
 * worker i of the keeper) went to the next node.
 */
export const nextIndex = (k: Keeper, l: { devices: { worker: number }[] } | null): number => {
  const used = [...Object.keys(k.workers).map(Number), ...(l?.devices.map((d) => d.worker) ?? [])];
  return used.length ? Math.max(...used) + 1 : 0;
};
/** The list's entries with `e` at its index: an entry of another DID there (live or revoked) is refused, never dropped. */
export function withEntry<E extends { worker: number; did: string; name: string }>(ds: E[], e: E): E[] {
  const x = ds.find((d) => d.worker === e.worker && d.did !== e.did);
  if (x) refuse('device_index', `index ${e.worker} is ${x.name}'s in the list already: nothing written; add the device again (it gets the next free index)`);
  return [...ds.filter((d) => d.worker !== e.worker), e];
}
function checkFree(k: Keeper, name: string, l: List | null): void {
  const taken = Object.entries(k.workers).find(([, w]) => w.name === name);
  if (taken) refuse('device_name_taken', `${name} is worker ${taken[0]} already (${taken[1].did}): another name`);
  // A node the roster here misses (added after the snapshot this seat was taken from) still holds its name in the list.
  const listed = l?.devices.find((d) => d.name === name);
  if (listed) refuse('device_name_taken', `${name} is node ${listed.worker} of the list already (${listed.did}): another name`);
}

/** The operator: a device online (the words gate) or offline (frames, then words). */
async function add(f: Map<string, string>): Promise<number> {
  const op = principalOf(f.get('--identity'), 'device add'), cluster = clusterOf(op);
  const dev = await contactModule<Dev>('device'), q = await contactModule<Qr>('qr');
  if (cluster && f.has('--keep')) refuse('cluster_keep', 'device add --keep: a cluster worker keeps no backup-only node (no sealed copy at the relay for a worker): a FULL node is its backup');
  if (cluster) note(SINGLE_SEAT);
  const name = f.get('--name');
  if (name === undefined) throw usageError('device add: --name <name> is required (lowercase letters, digits, _ and -, at most 20)');
  try { dev.checkName(name); } catch (e) { throw usageError(`device add --name: ${(e as Error).message.replace(/^device_name: /, '')}`); }
  const tier = f.get('--tier');
  if (tier !== undefined && tier !== 'friend' && tier !== 'quiet') throw usageError(`device add --tier: friend or quiet, not ${JSON.stringify(tier)} (own is the default)`);
  const days = int('--days', f.get('--days'), 1, 90, dev.DEVICE_DAYS);
  const k = readKeeper(op);
  checkFree(k, name, readList(op));
  await seatGate(op, 'device add');
  const full = f.has('--full');
  if (full && f.has('--keep')) throw usageError('device add --keep: a backup-only device is SAFE: never with --full');
  if (full) {
    if (f.has('--yes-words-checked')) throw usageError('device add --full: no --yes-words-checked: the words and FULL are confirmed on this terminal');
    if (!hasTty()) refuse('device_tty', 'a FULL device is confirmed on this terminal (/dev/tty): run it in a terminal');
    if (keychainOf(load(op)) === 'agent') refuse('key_provider_agent', 'your key is in sigelo-key-agent: it cannot go to a FULL device from here');
    const a = await ttyLine(cluster ? `${name} gets this worker's key (only this worker's: never your keeper root): it can sign as the worker and take its seat. Lost, the worker is rotated by its operator (CLUSTER.md). Type FULL to go on: `
      : `${name} gets your identity and your keeper root: it can sign as you and derive every worker. Lost, it costs your 25 words (DEVICES.md). Type FULL to go on: `);
    if (a.trim() !== 'FULL') refuse('device_full', 'FULL was not typed: nothing done');
  }
  return f.has('--offline') ? addOffline(op, k, name, days, tier, f, dev, q, full) : addOnline(op, k, name, days, tier, f, dev, q, full);
}
const keychainOf = (s: Store): string => (typeof s.secret === 'string' ? 'file' : (s.secret as { provider?: string }).provider ?? 'file');

async function addOnline(op: string, k: Keeper, name: string, days: number, tier: string | undefined, f: Map<string, string>, dev: Dev, q: Qr, full: boolean): Promise<number> {
  let confirmedAt: number | undefined;
  const checked = f.has('--yes-words-checked'), wait = seconds(f.get('--wait'), WAIT_ADD);
  if (!checked && !hasTty()) refuse('device_words', 'the device\'s four words are confirmed on this terminal before its key goes, and there is none (/dev/tty): run it in a terminal, or pass --yes-words-checked to go on unasked (the words are printed: compare them after, revoke it if they differ)');
  holderFor(op, 'device add');
  const { lib, enrol } = await libs(), { K, recovery } = rootOf(k), i = nextIndex(k, readList(op)), w = enrol.workerChain(K, i, 0, recovery);
  const c = carrierFor(lib, op), file = enrol.enrolPath(op);
  try {
    const r = await enrol.issue({ carrier: c, file, i, n: 0, name, keeper: { K, recovery }, days });
    // SAFE in the roster until the material went (FULL then, as in the list).
    writeKeeper(op, (x) => { x.workers[i] = { name, n: 0, did: w.did, original: w.original, placed: 'device', rank: 'safe', via: 'online', at: nowS() }; });
    c.presetTier(w.original, tier ?? 'own');
    const text = dev.onlineText(r.short, c.relay === lib.DEFAULT_RELAY ? undefined : c.relay);
    save(qrPath(op), { v: 'sigelo-device-qr/1', qr: text, exp: r.short_exp, name, worker: i } as never);
    console.log(text);
    show(q, text, f.get('--png'), name);
    note(`device ${name}: scan this QR on it within 10 minutes (until ${until(r.short_exp)}), once: sigelo-agent device scan, or type ${r.short}. `
      + `It becomes worker ${i} (${w.did}), yours, attested ${days} days${full ? ', FULL' : ''}. Its four words are asked here before its key goes; waiting up to ${wait} s`);
    const confirm = async (x: { words: string; temp: string }): Promise<boolean> => {
      // Not a confirmation: nobody compared anything (the words exist only now). Said so, and in the JSON.
      if (checked) { note(`the device paired; its four words: ${x.words}. NOT compared (--yes-words-checked): compare them with the device now; if they differ, sigelo-agent device revoke ${name}`); return true; }
      const a = await ttyLine(`\nThe device paired. Do its words read: ${x.words} ? [y/N] `);
      const yes = /^y(es)?$/i.test(a.trim());
      if (yes) confirmedAt = nowS();
      return yes;
    };
    const res: Out = await enrol.complete({ carrier: c, file, keeper: { K, recovery }, wait, confirm, until: (o: Out) => o.placed.some((p) => p.id === r.id) || o.refused.some((x) => x.check === 'device_words') });
    report(op, res);
    rmSync(qrPath(op), { force: true });
    if (res.refused.some((x) => x.check === 'device_words')) {
      writeKeeper(op, (x) => { delete x.workers[i]; });
      note('device add: the words were not confirmed: nothing was sent. If they differed, someone else answered the code: make a new one');
      return 1;
    }
    if (res.offline !== undefined) { debug(res.lastError, { identity: op, relay: c.relay }); return 1; }
    const done = res.placed.find((p) => p.id === r.id);
    if (!done) {
      note(`device add: not done within ${wait} s; kept 24 hours: sigelo-agent enrol --finish once the device has run${full ? '. Your identity and keeper root did not go: they go only within 10 minutes of the words; add it again for FULL' : ''}`);
      return 3;
    }
    // FULL is signed only when the material goes now (within 10 minutes of the words): a device whose window ran out is
    // listed SAFE, so it can neither ask for the seat nor hand items over as a FULL device (the list names what it holds).
    const goes = full && dev.gateOpen(confirmedAt, nowS());
    const entry = (r: 'safe' | 'full') => (ds: Entry[]) => withEntry(ds, entryFor(op, name, i, w.original, r, f.has('--keep')));
    let list = bumpList(op, dev, entry(goes ? 'full' : 'safe'));
    let sent = false;
    if (full && !goes) note('device add: more than 10 minutes since the words were confirmed: your identity and keeper root were not sent. The device is SAFE now (so in the list too): revoke it and add it again with --full');
    if (goes) {
      try {
        await sendDevice(c, w.original, dev.materialMessage({ operator: operatorPayload(op), keeper: keeperPayload(op), devices: list, now: nowS() }));
        sent = true;
        note(`sent ${name} your identity and keeper root, end to end, once`);
      } catch (e) {
        list = bumpList(op, dev, entry('safe'));
        note(`device add: your identity and keeper root were not sent (${(e as Error).message}). The device is SAFE now: revoke it and add it again with --full`);
      }
    }
    if (sent) writeKeeper(op, (x) => { if (x.workers[i]) x.workers[i]!.rank = 'full'; });
    const pushed = await pushList(c, list, op);
    out({ device: name, rank: sent ? 'full' : 'safe', worker: i, words_checked: !checked, did: done.did, original: done.original, via: 'online', ours: done.ours, tier: done.tier, exp: done.exp, list: list.seq, synced: pushed, ...(f.has('--keep') && { keep: true }) });
    return full && !sent ? 1 : 0;
  } finally { await c.stop(); }
}

function show(q: Qr, text: string, png: string | undefined, label: string): void {
  const { m, lines } = drawQr(q, text);
  if (lines[0]!.length > columns()) note(`this terminal is ${columns()} columns, the QR ${lines[0]!.length}: widen it, or use --png <dir>`);
  console.error(lines.join('\n'));
  if (png !== undefined) note(`QR image: ${writePng(q, png, `${label}-qr.png`, m)} (0600): delete it once scanned`);
}

async function addOffline(op: string, k: Keeper, name: string, days: number, tier: string | undefined, f: Map<string, string>, dev: Dev, q: Qr, full: boolean): Promise<number> {
  const rank = full ? 'full' : 'safe';
  if (!hasTty()) refuse('device_tty', 'the words of an offline device are shown on this terminal only (/dev/tty), after its frames: run it in a terminal');
  for (const x of ['--wait', '--yes-words-checked']) if (f.has(x)) throw usageError(`device add --offline: no ${x}`);
  const words = dev.makeWords(int('--words', f.get('--words'), dev.WORDS_MIN, dev.WORDS_MAX, dev.WORDS_DEFAULT));
  const { lib, enrol } = await libs(), { K, recovery } = rootOf(k), i = nextIndex(k, readList(op)), w = enrol.workerChain(K, i, 0, recovery);
  const me = load(op), iss = did(head(me)), now = nowS(), c = carrierFor(lib, op);
  let frames: string[], seq = 0;
  try {
    const attestation = enrol.operatorAttestation({ sign: signer(op, me).sign, iss, sub: w.original, relay: c.relay, now, days }) as { body: { exp: number; iat: number }; sig: string };
    const identity = enrol.workerIdentity({ K, i, n: 0, recovery, attestation, issuer: head(me) });
    const invite = (await (c as unknown as { invite(o: object): Promise<{ code: string }> }).invite({ name, ttl: 7 * 86400, local: true })).code;
    c.presetTier(w.original, tier ?? 'own');
    writeKeeper(op, (x) => { x.workers[i] = { name, n: 0, did: w.did, original: w.original, placed: 'device', rank, via: 'offline', at: now, attestation }; });
    const list = bumpList(op, dev, (ds) => withEntry(ds, entryFor(op, name, i, w.original, rank, f.has('--keep'))));
    seq = list.seq;
    const safe = { name, identity, i, n: 0, invite, exp: now + dev.OFFLINE_EXP };
    const material = full ? dev.compactFull({ ...safe, operator: operatorPayload(op), keeper: keeperPayload(op), devices: list }) : dev.compactSafe(safe);
    const png = f.get('--png'), maxVersion = png !== undefined ? dev.FRAME_VERSION : versionFor(columns());
    frames = dev.toFrames(dev.seal(material, words), { maxVersion });
  } finally { await c.stop(); }
  for (const t of frames) console.log(t);
  const pngDir = f.get('--png');
  if (pngDir !== undefined) for (const [n, t] of frames.entries()) note(`frame ${n + 1} of ${frames.length}: ${writePng(q, pngDir, `${name}-frame-${String(n + 1).padStart(2, '0')}.png`, drawQr(q, t).m)} (0600)`);
  note(`device ${name}: worker ${i} (${w.did}), ${frames.length} frame(s). On the device: sigelo-agent device scan (the frames in any order), then type the words shown here next`);
  await showFrames(q, frames, f.has('--paged') || pngDir !== undefined);
  await ttyWrite(CLEAR);
  await ttyLine(`The words for ${name} (type them on the device; never photograph them with the frames):\n\n    ${words}\n\nThe device shows worker ${i}, ${w.did}.\nPress Enter once typed: the screen is cleared. `);
  await ttyWrite(CLEAR);
  note(`device ${name} added offline${full ? ', FULL' : ''}. Its invite lives 7 days: run sigelo-agent inbox (or the page) once online before the device connects, so its answer is read; then sigelo-agent device sync sends the device list to every device`);
  out({ device: name, rank, worker: i, did: w.did, original: w.original, via: 'offline', frames: frames.length, exp: now + 7 * 86400, list: seq, ...(f.has('--keep') && { keep: true }) });
  return 0;
}

// The frames on the terminal: cycled every second until Enter, or one per Enter (paged, or images written).
async function showFrames(q: Qr, frames: string[], paged: boolean): Promise<void> {
  const draw = (n: number): string => `${CLEAR}${drawQr(q, frames[n]!).lines.join('\n')}\n frame ${n + 1} of ${frames.length}\n`;
  if (paged || frames.length === 1) {
    for (let n = 0; n < frames.length; n++) {
      await ttyWrite(draw(n));
      await ttyLine(n + 1 < frames.length ? 'Enter: the next frame ' : 'Scanned? Enter: the words (the frames go first) ');
    }
    return;
  }
  let n = 0, stop = false;
  const tick = async (): Promise<void> => { while (!stop) { await ttyWrite(`${draw(n)}Enter once all are scanned: the words (the frames go first)\n`); n = (n + 1) % frames.length; await new Promise((r) => setTimeout(r, 1000)); } };
  const t = tick();
  await ttyLine('');
  stop = true;
  await t;
}

// ---------------------------------------------------------------- scan

const pendingPath = (into: string): string => into.replace(/\.json$/, '') + '.device.json';
// online: an online scan placed this device (its file is here) and has not taken the list yet (and, FULL, the identity): when.
interface Pending { v: string; frames?: string[]; invite?: string; operator?: string; online?: number }
const readPending = (into: string): Pending => { try { return JSON.parse(readFileSync(pendingPath(into), 'utf8')) as Pending; } catch { return { v: 'sigelo-device-pending/1' }; } };

/** The device: a QR (online or frames), words on the terminal, the identity written. */
async function scan(rest: string[]): Promise<number> {
  const texts: string[] = [], images: string[] = [];
  const opts: string[] = [];
  for (let n = 0; n < rest.length; n++) {
    const a = rest[n]!;
    if (a === '--image') { while (rest[n + 1] !== undefined && !rest[n + 1]!.startsWith('--')) images.push(rest[++n]!); if (images.length === 0) throw usageError('--image needs a file'); }
    else if (a === '--text') { const v = rest[++n]; if (v === undefined) throw usageError('--text needs the text, or - for stdin'); texts.push(...(v === '-' ? readFileSync(0, 'utf8') : v).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)); }
    else if (!a.startsWith('--') && texts.length === 0 && images.length === 0 && opts.length === 0) texts.push(a);
    else opts.push(a, ...(['--name', '--into', '--wait', '--identity'].includes(a) && rest[n + 1] !== undefined ? [rest[++n]!] : []));
  }
  const f = flags(opts, ['--name', '--into', '--wait', '--identity'], ['--finish']);
  const dev = await contactModule<Dev>('device'), dec = await contactModule<QrDecode>('qr-decode');
  const name = f.get('--name') ?? 'device';
  try { dev.checkName(name); } catch (e) { throw usageError(`device scan --name: ${(e as Error).message.replace(/^device_name: /, '')}`); }
  const into = resolve(f.get('--into') ?? f.get('--identity') ?? join(dirname(identityPath()), `sigelo.${name}.local.json`));
  const wait = seconds(f.get('--wait'), WAIT_SCAN);
  if (f.has('--finish')) return readPending(into).online !== undefined ? resumeScan(into, wait) : finishInvite(into, wait);
  for (const img of images) texts.push(...await scanImage(img, dec));
  if (texts.length === 0) throw usageError('device scan: give the QR\'s text, a code, --text <frames|-> or --image <file>…');
  const read = texts.map((t) => dev.readScan(t));
  const online = read.find((r) => r.kind !== 'frame') as { kind: string; code: string; relay?: string | null } | undefined;
  if (online) {
    if (read.length > 1) refuse('scan_text', 'one online code at a time (an online QR is a single code, not frames)');
    // A scan cut before it took the list (and, FULL, the identity): the device file is here, its pairing made or pending: taken
    // up again from there (the first proof of work is not done twice), never refused enrol_exists.
    if (readPending(into).online !== undefined) { note(`${into} is this scan's device, placed before: taken up again from there`); return resumeScan(into, wait); }
    if (existsSync(into)) refuse('enrol_exists', `${into} holds an identity: --into <another file>, or move it away`);
    const code = online.code.slice(0, 4) + '-' + online.code.slice(4);
    note(`online code ${code}: pairing with the operator; compare the four words with the giving screen, which asks for them`);
    // Cut from here on (a signal, a closed terminal): the line that takes it up again.
    const cut = (sig: NodeJS.Signals): void => { if (existsSync(into)) note(resumeLine(into)); process.exit(sig === 'SIGINT' ? 130 : 143); };
    process.once('SIGINT', cut); process.once('SIGTERM', cut); process.once('SIGHUP', cut);
    try {
      // Marked before the enrolment starts: a cut anywhere after it is taken up (device scan --finish, or this scan again).
      mkdirSync(dirname(into), { recursive: true, mode: 0o700 });
      mergePending(into, { online: nowS() });
      const t0 = Date.now(), r = await initEnrol(into, code, ['--wait', String(wait), ...(online.relay ? ['--relay', online.relay] : [])], { words: true });
      if (r !== 0) {
        if (existsSync(into) || joiningHere(into)) note(resumeLine(into)); else mergePending(into, { online: undefined });
        return r;
      }
      note(`this device's identity: ${into} (SIGELO_IDENTITY=${into}). ${images.length ? `Delete the image now: ${images.join(', ')}` : ''}`);
      note(`next: the device list from the operator (FULL: your identity and keeper root too). ${resumeLine(into)}`);
      return await takeList(into, Math.max(10, wait - Math.floor((Date.now() - t0) / 1000)));
    } finally { process.off('SIGINT', cut); process.off('SIGTERM', cut); process.off('SIGHUP', cut); }
  }
  if (existsSync(into)) refuse('enrol_exists', `${into} holds an identity: --into <another file>, or move it away`);
  const pend = readPending(into), all = [...(pend.frames ?? []), ...texts];
  const j = dev.joinFrames(all);
  if (!j.done) {
    mkdirSync(dirname(into), { recursive: true, mode: 0o700 });
    save(pendingPath(into), { v: 'sigelo-device-pending/1', frames: [...new Set(all)] } as never);
    note(`${j.have} of ${j.count} frames; still missing ${j.missing.join(', ')}: scan them (device scan --image … or --text …), any order`);
    return 3;
  }
  if (!hasTty()) refuse('device_tty', 'the words are typed on this terminal (/dev/tty), never on the command line: run it in a terminal');
  let material: unknown;
  for (let t = 1; ; t++) {
    const words = await ttyLine(`All ${j.count} frame(s) read. Type the words the giving screen shows (not shown here): `, true);
    try { material = dev.open(j.container, words); break; } catch (e) {
      const ch = (e as { check?: string }).check;
      if ((ch !== 'device_words') || t === 3) throw e;
      note(`${(e as Error).message} (try ${t} of 3)`);
    }
  }
  const x = dev.rebuild(material as never, { now: nowS() }) as { identity: Store; did: string; original: string; worker: number; operator: string; invite: string; name: string; exp: number; rank: string; full?: { operator: Store; keeper: Keeper; devices: List } };
  if (x.full) {
    const op = operatorPath(undefined);
    checkOperator(op, true, 'device scan');
    if (existsSync(op) && did(load(op).genesis) !== did(x.full.operator.genesis)) refuse('device_exists', `${op} holds another identity: set it aside first; nothing written`);
  }
  const wrap = provider(), id = sealed(x.identity, wrap);
  mkdirSync(dirname(into), { recursive: true, mode: 0o700 });
  withLock(into, () => { if (existsSync(into)) refuse('enrol_exists', `${into} appeared meanwhile: nothing written`); save(into, id); });
  rmSync(pendingPath(into), { force: true });
  note(`this device is worker ${x.worker} (${x.did}) of operator ${x.operator}, written to ${into} (0600${wrap ? ', the key sealed in the OS keychain' : ''}): check the DID against the giving screen. SIGELO_IDENTITY=${into}`);
  if (x.full) say({ refused: [], material: { ...writeFull(x.full, into), operator: x.operator }, list: x.full.devices.seq });
  if (images.length) note(`delete the image(s) now: ${images.join(', ')}`);
  save(pendingPath(into), { v: 'sigelo-device-pending/1', invite: x.invite, operator: x.operator } as never);
  const code = await finishInvite(into, wait);
  out({ did: x.did, original: x.original, worker: x.worker, operator: x.operator, rank: x.rank, file: into, provider: wrap ? 'keychain' : 'file', paired: code === 0, ...(x.full && { operator_file: operatorPath(undefined) }) });
  return code;
}

const enrolPathOf = (into: string): string => into.replace(/\.json$/, '') + '.enrol.json';
/** Whether the enrolment of a scan is still joining here (a live entry in <into>.enrol.json: the operator's grant not taken). */
function joiningHere(into: string): boolean {
  try { const j = (JSON.parse(readFileSync(enrolPathOf(into), 'utf8')) as { joining?: Record<string, { exp?: number }> }).joining ?? {}; return Object.values(j).some((e) => Number(e.exp) > nowS()); } catch { return false; }
}
/** The line a cut scan leaves: how its device takes it up again. */
const resumeLine = (into: string): string => `if this is cut off, the device file stays: sigelo-agent device scan --finish --into ${into} takes it up from there (or device sync --identity ${into})`;
function mergePending(into: string, x: Partial<Pending>): void {
  const p = { ...readPending(into), ...x };
  for (const k of Object.keys(p) as (keyof Pending)[]) if (p[k] === undefined) delete p[k];
  if (Object.keys(p).filter((k) => k !== 'v').length === 0) rmSync(pendingPath(into), { force: true }); else save(pendingPath(into), p as never);
}
/** An online scan's last step: the operator's list (and, FULL, its identity and keeper root first), taken. → exit code. */
async function takeList(into: string, wait: number): Promise<number> {
  const h = await receive(into, wait, true);
  say(h);
  if (h.list === undefined && !existsSync(listPath(into))) { note(`the device list has not come yet: sigelo-agent device scan --finish --into ${into} (or device sync --identity ${into}) takes it (and, FULL, your identity) later`); return 3; }
  mergePending(into, { online: undefined });
  return h.refused.length && !h.material && h.refused.some((x) => x.startsWith('device_material') || x.startsWith('device_expired')) ? 1 : 0;
}
/** A scan taken up again (device scan --finish, or the same scan run again): the enrolment's pairing finished where it was left, then the list. */
async function resumeScan(into: string, wait: number): Promise<number> {
  if (!existsSync(into) && !joiningHere(into)) { mergePending(into, { online: undefined }); note('device scan --finish: nothing pending here'); return 0; }
  const t0 = Date.now();
  if (joiningHere(into)) {
    const r = await (await import('./sigelo-agent-enrol.ts')).finishHere(into, wait);
    if (r !== 0 || !existsSync(into)) { note(resumeLine(into)); return r || 3; }
  }
  // The list came before the cut (and, FULL, the identity with it, which goes first): nothing to wait for.
  if (existsSync(listPath(into))) { mergePending(into, { online: undefined }); note(`${into}: the device list is here already`); return readPending(into).invite ? finishInvite(into, wait) : 0; }
  mergePending(into, { online: readPending(into).online ?? nowS() });
  const code = await takeList(into, Math.max(10, wait - Math.floor((Date.now() - t0) / 1000)));
  if (code === 0 && readPending(into).invite) return finishInvite(into, wait);
  return code;
}
/** device status [--identity <device file>]: this device, its list, the seat; a scan cut before the list says how it goes on. */
async function deviceStatus(f: Map<string, string>): Promise<number> {
  const file = resolve(f.get('--identity') ?? identityPath());
  if (!existsSync(file)) {
    if (joiningHere(file)) { note(`no device file at ${file} yet: its scan is pending: sigelo-agent device scan --finish --into ${file}`); out({ file, device: null, pending: 'enrol' }); return 3; }
    throw usageError(`device status: no identity at ${file} (--identity <device file>)`);
  }
  const s = load(file), self = did(s.genesis), l = readList(file), p = readPending(file), me = l?.devices.find((d) => d.did === self) ?? null;
  const worker = l ? fullHere(l.operator, file) : null;
  const pending = p.frames ? 'frames' : joiningHere(file) ? 'enrol' : p.online !== undefined || !l ? 'list' : p.invite ? 'invite' : null;
  out({ file, did: self, operator: l?.operator ?? null, list: l ? l.seq : null, name: me?.name ?? null, rank: me?.rank ?? null, cluster: l?.cluster === true, seat: l?.seat ? { holder: nameOf(l, l.seat.holder), epoch: l.seat.epoch, here: l.seat.holder === self } : null,
    ...(me?.rank === 'full' && { identity_here: worker !== null || (!l!.cluster && existsSync(operatorPath(undefined))) }), pending });
  if (pending === 'list' || pending === 'enrol') note(`the device list has not come yet${me?.rank === 'full' || !l ? ' (a FULL device: nor its identity)' : ''}: sigelo-agent device scan --finish --into ${file} takes it up (or device sync --identity ${file})`);
  else if (pending === 'invite') note(`the operator invite of an offline scan waits: sigelo-agent device scan --finish --into ${file}`);
  else if (me?.rank === 'full' && l?.cluster && worker === null) note(`a FULL node without the worker's file beside it: sigelo-agent device sync --identity ${file} takes it`);
  else note(`${me?.name ?? 'this device'}: ${me?.rank ?? '?'} in list ${l?.seq ?? '?'}${l?.seat ? `; the seat is with ${nameOf(l, l.seat.holder)} (epoch ${l.seat.epoch})` : ''}`);
  return 0;
}
/** The operator's invite of an offline device, accepted (kept for --finish while offline or waiting). */
async function finishInvite(into: string, wait: number): Promise<number> {
  const p = readPending(into);
  if (!p.invite) { note('device scan --finish: nothing pending here'); return 0; }
  holderFor(into, 'device scan');
  const { lib } = await libs(), c = carrierFor(lib, into);
  try {
    const r = await c.accept(p.invite, { name: 'operator', wait: Math.min(wait, 60) });
    if (r.status === 'connected') {
      rmSync(pendingPath(into), { force: true });
      note(`paired with the operator ${p.operator ?? ''}${r.contact?.fingerprint ? `: ${r.contact.fingerprint}` : ''}`);
      return 0;
    }
    rmSync(pendingPath(into), { force: true });
    note('the invite is answered; the pairing completes once the operator is online (its inbox or page), then at this device\'s next connection (sigelo-agent inbox)');
    return 3;
  } catch (e) {
    note(`the operator invite waits (${(e as Error).message}): when online, sigelo-agent device scan --finish --into ${into}`);
    return 3;
  } finally { await c.stop(); }
}


// ---------------------------------------------------------------- the list, the material (D2)

interface Entry { name: string; worker: number; did: string; rank: string; added: number; by: string; revoked?: number; role?: string; mirror?: boolean; seen?: number; hooks?: boolean }
interface Seat { holder: string; epoch: number; iat: number }
interface List { v: string; operator: string; seq: number; iat: number; devices: Entry[]; seat?: Seat; sig: string; cluster?: boolean; failover?: number }
export interface DevMsg { from: string; name: string; current_did: string; content: { typ: string; devices?: List; name?: string; worker?: number } & Record<string, unknown> }
// The carrier as these verbs use it beyond enrol's: device messages, sent and taken apart.
interface DevCarrier { send(to: string, content: unknown, o: { label?: string; internal?: symbol; rid?: string }): Promise<{ status: string; id?: string; code?: string }>; takeDevices(): DevMsg[];
  inbox(o: object): Promise<Batch>; forget(did: string): Promise<{ released?: boolean }>; contacts(): { contacts: { did: string; current_did: string; chain: string[]; revoked: boolean; name: string; tier?: string; fingerprint?: string | null }[] };
  sendFile(to: string, file: string | { bytes: Uint8Array; name: string }): Promise<{ status: string }>; freshEpochs(o: { only?: string[]; retire?: boolean }): string[];
  rename(who: string, name: string): unknown; setTier(who: string, tier: string): unknown; seen(to: string, upto: number): Promise<unknown>;
  history(o?: object): { messages: Record<string, unknown>[] }; setMirror(dids: string[]): string[]; mirrorTo(): string[]; mirrorItems(items: unknown[]): number; retryHeld(): { opened: number; held: number };
  mergeHeld(state: unknown): { opened: number; held: number }; heldCount(): { held: number; alt: number };
  invite(o: object): Promise<{ code: string }>; accept(code: string, o: object): Promise<{ status: string; contact?: { did: string } }>; start(): Promise<void>;
  stop(): Promise<void>; storePath: string;
  home(relay: string, fn: (h: { claim(topics: string[]): Promise<void>; publish(topic: string, bytes: Uint8Array): Promise<{ code: string; detail?: string } | null> }) => Promise<unknown>, o: { inbox?: string[]; onInbox?: (t: string, bytes: Uint8Array) => unknown }): Promise<unknown> }
const dc = (c: unknown): DevCarrier => c as DevCarrier;

/** The signed device list beside an identity file: x.json → x.devices.json (0600). */
export const listPath = (file: string): string => file.replace(/\.json$/, '') + '.devices.json';
const readList = (file: string): List | null => { try { return JSON.parse(readFileSync(listPath(file), 'utf8')) as List; } catch { return null; } };
const opDids = (op: string): { original: string; current: string; key: string } => { const s = load(op); return { original: did(s.genesis), current: did(head(s)), key: head(s).key }; };
// keep (multi-device M4, design §5): a backup-only device, SAFE, no chats (mirror false), never the seat; it keeps the sealed copy.
// It gets the list, its renewals and the copy's parts only (device.mjs standbysOf, keepRefuses): never a mirror or a record.
const entryFor = (op: string, name: string, worker: number, original: string, rank: string, keep = false): Entry => ({ name, worker, did: original, rank, added: nowS(), by: opDids(op).current, ...(keep && { role: 'keep', mirror: false }) });

/**
 * The operator's list changed by fn, signed with seq + 1 and saved, under the keeper's lock. The first
 * list is the roster's devices (those D1 placed), revoked ones marked.
 */
// failover: a cluster list's automatic failover, minutes (null: off); undefined: as the list had it.
function bumpList(op: string, dev: Dev, fn: (ds: Entry[]) => Entry[], seatFn?: (cur: Seat | undefined) => Seat, failover?: number | null): List {
  return withLock(listPath(op), () => {
    const cur = readList(op), me = opDids(op), s = load(op);
    if (cur) dev.checkList(cur, { keys: [me.key], operator: me.original });
    const base = cur?.devices ?? Object.entries(readKeeper(op).workers).filter(([, w]) => w.placed === 'device')
      .map(([i, w]) => ({ name: w.name, worker: Number(i), did: w.original, rank: w.rank ?? 'safe', added: w.at, by: me.current, ...(w.revoked !== undefined && { revoked: w.revoked }) }));
    const next = dev.signList({ operator: me.original, seq: (cur?.seq ?? 0) + 1, iat: nowS(), devices: fn(base), ...((seatFn || cur?.seat) && { seat: seatFn ? seatFn(cur?.seat) : cur!.seat }), ...(clusterOf(op) && { cluster: true }),
      ...(clusterOf(op) && (failover === undefined ? cur?.failover : failover ?? undefined) !== undefined && { failover: failover === undefined ? cur!.failover : failover! }) }, signer(op, s).sign) as List;
    save(listPath(op), next as never);
    return next;
  });
}

/** The operator identity file as a FULL device takes it: the secret as plain hex (unsealed from the keychain here). */
function operatorPayload(op: string): Store {
  const s = load(op), p = keychainOf(s);
  if (p === 'agent') refuse('key_provider_agent', 'your key is in sigelo-key-agent: it cannot go to a FULL device');
  const seed = seedOf(s);   // plain, sealed (the passphrase from the environment) or keychain
  try {
    const { provider: _p, ...rest } = s as Store & { provider?: string };
    return { ...rest, secret: Buffer.from(seed).toString('hex') } as Store;
  } finally { seed.fill(0); }
}
/** The keeper file as a FULL device takes it: K as root_hex (unsealed here when sealed). */
function keeperPayload(op: string): Keeper {
  const k = readKeeper(op), { K } = rootOf(k);
  try {
    const { root: _r, provider: _p, ...rest } = k;
    return { ...rest, root_hex: Buffer.from(K).toString('hex') };
  } finally { K.fill(0); }
}

async function sendDevice(c: unknown, to: string, content: object): Promise<void> {
  const { lib } = await libs(), l = lib as unknown as { DEVICE_LABEL: string; DEVICE_SEND: symbol };
  await dc(c).send(to, content, { label: l.DEVICE_LABEL, internal: l.DEVICE_SEND });
}
/** The list to every live device of it; one not reachable is named (device sync sends it again). → how many it went to. */
async function pushList(c: unknown, list: List, op: string, typ = 'list', skip: string[] = []): Promise<number> {
  let n = 0;
  const paired = new Set(dc(c).contacts().contacts.filter((x) => !x.revoked).map((x) => x.did));
  for (const d of list.devices) {
    if (d.revoked !== undefined || skip.includes(d.did)) continue;
    if (!paired.has(d.did)) { note(`device list ${list.seq}: ${d.name} has not paired yet; sigelo-agent device sync sends it later`); continue; }
    try { await sendDevice(c, d.did, { v: 'sigelo-device/1', typ, devices: list }); n++; } catch (e) { note(`device list ${list.seq}: not sent to ${d.name} (${(e as Error).message}); sigelo-agent device sync sends it later`); }
  }
  void op;
  return n;
}

// ---------------------------------------------------------------- the device side of the channel

const provider = (): boolean => {
  const p = process.env['SIGELO_KEY_PROVIDER'];
  if (p !== undefined && p !== 'file' && p !== 'keychain') refuse('key_provider_unknown', `SIGELO_KEY_PROVIDER ${JSON.stringify(p)}: file or keychain here`);
  return p === 'keychain' || (p === undefined && keychain.answers(keychain.systemKeychain()));
};
/** An identity file's key sealed in the OS keychain (wrap), under the environment's passphrase (no keychain: a headless node's
 *  SIGELO_IDENTITY_PASSPHRASE_FILE), or left plain hex: → the file to save. */
function sealed(id: Store, wrap: boolean): Store {
  const x = { ...id } as Store, pass = wrap ? null : passphrase();
  if (!wrap && pass) { const seed = Uint8Array.from(Buffer.from(id.secret as string, 'hex')); try { x.secret = sealSeed(seed, x, pass) as never; x.provider = 'file'; } finally { seed.fill(0); } return x; }
  if (!wrap) { x.provider = 'file'; return x; }
  const seed = Uint8Array.from(Buffer.from(id.secret as string, 'hex'));
  try { x.secret = keychain.wrap(seed, x, keychain.systemKeychain()) as never; x.provider = 'keychain'; } finally { seed.fill(0); }
  return x;
}

/**
 * A FULL device: the operator identity, the keeper file and the list written beside the operator
 * path of this machine ($SIGELO_HUMAN, else ~/.config/sigelo/me.local.json), the key and K sealed in
 * the OS keychain where one answers. Refused when another operator identity is there.
 */
function writeFull(full: { operator: Store; keeper: Keeper; devices: List }, deviceFile: string): { file: string; wrapped: boolean } {
  // A cluster worker's FULL node: the worker's file beside the node's own (clusterTarget), never the operator's path.
  const cluster = (full.keeper as Keeper & { cluster?: boolean }).cluster === true, op = cluster ? clusterTarget(deviceFile) : operatorPath(undefined);
  if (!cluster) checkOperator(op, true, 'device scan');
  const original = did(full.operator.genesis);
  if (existsSync(op) && did(load(op).genesis) !== original) refuse('device_exists', `${op} holds another identity (${did(load(op).genesis)}): set it aside first; ${cluster ? 'the worker\'s identity was' : 'your identity and keeper root were'} not written`);
  const wrap = provider();
  // No keychain, a passphrase in the environment (a headless node: SIGELO_IDENTITY_PASSPHRASE_FILE): both sealed under it.
  const pass = wrap ? null : passphrase();
  const id = sealed(full.operator, wrap);
  let keeper: Keeper = full.keeper;
  if (wrap || pass) {
    const K = Uint8Array.from(Buffer.from(full.keeper.root_hex!, 'hex'));
    try {
      const { root_hex: _h, ...rest } = full.keeper;
      keeper = wrap ? { ...rest, provider: 'keychain', root: keychain.wrapRoot(K, original, full.keeper.keeper, full.keeper.recovery) }
        : { ...rest, provider: 'file', root: sealRoot(K, full.keeper.keeper, full.keeper.recovery, pass!, (id.secret as unknown as { salt: string }).salt) };
    } finally { K.fill(0); }
  }
  mkdirSync(dirname(op), { recursive: true, mode: 0o700 });
  lease(op, 'device sync');
  withLock(op, () => save(op, id));
  withLock(keeperPath(op), () => save(keeperPath(op), keeper as never));
  save(listPath(op), full.devices as never);
  save(listPath(deviceFile), full.devices as never);
  const self = did(load(deviceFile).genesis), me = full.devices.devices.find((d) => d.did === self);
  if (me) writeSeatLocal(op, (x) => { x.here = { name: me.name, file: resolve(deviceFile), did: self }; });
  return { file: op, wrapped: wrap, ...(pass && { sealed: true }) };
}

/**
 * The operators of an identity file: the issuers of the unexpired sigelo-relay/operator attestations
 * on its chain that verify (apps/contact/link.mjs me(), carrier.mjs #mine), issuer DID → latest exp. Never
 * issuers[0] or any bare issuer: a world the agent took an ordinary attestation from is no operator
 * (review 2026-10-28, HIGH 1).
 */
export function operatorsOf(file: string, now = nowS()): Map<string, number> {
  const ops = new Map<string, number>();
  try {
    const r = verify({ ...bundleOf(load(file)), bindings: [] }, now);
    for (const [iss, bodies] of Object.entries(r.attestations)) {
      if (r.chain.includes(iss)) continue;
      for (const b of bodies) if (b.ctx === OPERATOR_CTX && r.chain.includes(b.sub)) ops.set(iss, Math.max(ops.get(iss) ?? 0, b.exp));
    }
  } catch {}
  return ops;
}
/**
 * The operators whose sigelo-relay/operator attestation of this identity has ended (no unexpired one left): as operatorsOf
 * saw them the second before the last one ended. Only their `renew` is taken (onDevice): a lapsed agent renewed by its seat.
 */
export function lapsedOperatorsOf(file: string, now = nowS()): Map<string, number> {
  if (operatorsOf(file, now).size > 0) return new Map();
  let last = 0;
  try { for (const a of (load(file).attestations ?? []) as Attestation[]) if (a?.body?.ctx === OPERATOR_CTX && a.body.exp <= now) last = Math.max(last, a.body.exp); } catch {}
  return last > 0 ? operatorsOf(file, last - 1) : new Map();
}
// This device's operator as a live contact (did, current_did, current_key), or null: then no device message is taken.
// A FULL device also knows its operator by the operator identity it holds (with its keeper), the one its
// signed list names: past the device's own attestation it still reads a newer seat record, so a lapsed
// seat never logs in beside a newer one.
function operatorOf(c: unknown, file: string, lapsed = false): { did: string; current_did: string; current_key: string; name: string; fingerprint?: string | null } | null {
  const ops = lapsed ? lapsedOperatorsOf(file) : operatorsOf(file), held = readList(file)?.operator;
  if (typeof held === 'string' && fullHere(held, file)) ops.set(held, Number.MAX_SAFE_INTEGER);
  if (ops.size === 0) return null;
  const exp = (x: { chain: string[] }): number => Math.max(0, ...x.chain.map((d) => ops.get(d) ?? 0));
  const ct = dc(c).contacts().contacts.filter((x) => !x.revoked && exp(x) > 0).sort((a, b) => exp(b) - exp(a))[0];
  if (!ct) return null;
  const rec = (JSON.parse(readFileSync(dc(c).storePath, 'utf8')) as { contacts: Record<string, { current_key: string }> }).contacts[ct.did];
  return { did: ct.did, current_did: ct.current_did, current_key: rec!.current_key, name: ct.name, fingerprint: ct.fingerprint };
}

interface Handled { material?: { file: string; wrapped: boolean; operator: string }; list?: number; wipe?: boolean; refused: string[]; seat?: { epoch: number; holder: string; mine: boolean; imported?: number | null }; snapshot?: number; renewed?: number; used?: unknown[];
  records?: number; state?: number; asked?: number; mirrored?: number; answered?: number; handover?: number; kept?: number }
type FileItem = { type?: string; from?: string; sha256?: string; path?: string; name?: string };
/** The device: its device messages (from its operator only): material, list, wipe, seat, snapshot, renew, sync, state. A wipe answers `wiped`; the caller deletes after stopping the carrier. items: the batch's messages, where a snapshot's file is (taken: `used`). */
async function onDevice(c: unknown, file: string, dev: Dev, msgs: DevMsg[], items: unknown[] = []): Promise<Handled> {
  const out: Handled = { refused: [] }, self = did(load(file).genesis), op = operatorOf(c, file), t = nowS();
  // Its vouching ended: only a renewal from the operator that vouched for it is taken (renewWorkers), nothing else.
  const lapsed = op === null ? operatorOf(c, file, true) : null;
  if (op && msgs.some((m) => m.from === op.did)) heardSeat(file);
  for (const m of msgs) {
    try {
      if (lapsed !== null && m.from === lapsed.did) {
        const x = dev.readMessage(m.content) as DevMsg['content'];
        if (x.typ !== 'renew') refuse('device_from', `a device message (${x.typ}) from ${m.name}, whose vouching of this identity has ended: only a renewal is taken`);
        out.renewed = renewHere(file, lapsed, x['attestation'] as Attestation, x['issuer'] as Genesis, t);
        continue;
      }
      if (!op || m.from !== op.did) refuse('device_from', `a device message from ${m.name} (${m.from}), not your operator: ignored`);
      const x = dev.readMessage(m.content) as DevMsg['content'];
      if (x.typ === 'material') {
        if (fullHere(op!.did, file)) refuse('device_material_done', 'your identity is here already: a second material is not taken');
        const full = dev.checkMaterial(x, { from: op, self, now: t }) as { operator: Store; keeper: Keeper; devices: List };
        out.material = { ...writeFull(full, file), operator: op!.current_did };
        out.list = full.devices.seq;
      } else if (x.typ === 'snapshot') {
        const opFile = fullHere(op!.did, file);
        if (!opFile) refuse('device_snapshot', 'a snapshot, but your identity is not on this device (SAFE): ignored');
        let bytes: Buffer;
        if (typeof x['data'] === 'string') bytes = Buffer.from(x['data'] as string, 'base64');
        else {
          const sha = x['sha256'] as string, it = (items as FileItem[]).find((m) => m?.type === 'file' && m.sha256 === sha && m.from === op!.did);
          const path = it?.path ?? findReceived(file, sha);
          if (!path) refuse('device_snapshot', 'its file has not come (yet): device sync --identity again later');
          bytes = readFileSync(path!);
          rmSync(path!, { force: true });
          if (it) (out.used ??= []).push(it);
        }
        if (createHash('sha256').update(bytes).digest('hex') !== x['sha256']) refuse('device_snapshot', 'the snapshot does not match its sha256: not kept');
        const got = keepSnapshot(opFile!, dev, new Uint8Array(bytes));
        if (got !== null) out.snapshot = got;
      } else if (x.typ === 'vault') {
        // A keep device's part of the parked copy (multi-device M4): kept sealed, the newest copy only; it has no key to it.
        let bytes: Buffer;
        if (typeof x['data'] === 'string') bytes = Buffer.from(x['data'] as string, 'base64');
        else {
          const sha = x['sha256'] as string, it = (items as FileItem[]).find((m) => m?.type === 'file' && m.sha256 === sha && m.from === op!.did);
          const path = it?.path ?? findReceived(file, sha);
          if (!path) refuse('device_vault', 'its file has not come (yet): device sync --identity again later');
          bytes = readFileSync(path!);
          rmSync(path!, { force: true });
          if (it) (out.used ??= []).push(it);
        }
        if (createHash('sha256').update(bytes).digest('hex') !== x['sha256']) refuse('device_vault', 'the part does not match its sha256: not kept');
        keepPart(file, dev, x, new Uint8Array(bytes));
        out.kept = (out.kept ?? 0) + 1;
      } else if (x.typ === 'renew') {
        out.renewed = renewHere(file, op!, x['attestation'] as Attestation, x['issuer'] as Genesis, t);
      } else if (x.typ === 'sync' || x.typ === 'state') {
        await takeRecords(c, file, op!.did, x, items as FileItem[], out, t);
      } else if (x.typ === 'mirror' || x.typ === 'sent') {
        await takeMirror(file, op!.did, x, out);
      } else if (x.typ === 'list' || x.typ === 'wipe' || x.typ === 'seat') {
        const cur = readList(file), next = x.devices!;
        try { dev.acceptList(cur, next, { keys: [op!.current_key] }); } catch (e) {
          if ((e as { check?: string }).check === 'device_list_stale' && cur && next.seq === cur.seq && next.sig === cur.sig && x.typ !== 'wipe') continue;
          throw e;
        }
        if (x.typ === 'wipe' && !next.devices.some((d) => d.did === self && d.revoked !== undefined)) refuse('device_wipe', 'a wipe whose list does not revoke this device: ignored');
        save(listPath(file), next as never);
        const opFile = fullHere(op!.did, file);
        if (opFile) save(listPath(opFile), next as never);
        out.list = next.seq;
        // A new epoch, or a cluster's tie of two holders at one epoch decided for the other (the lower node index): the seat moved.
        if (next.seat && (next.seat.epoch !== cur?.seat?.epoch || next.seat.holder !== cur?.seat?.holder)) {
          const mine = next.seat.holder === self, full = fullHere(op!.did, file);
          out.seat = { epoch: next.seat.epoch, holder: next.seat.holder, mine };
          if (full && mine) out.seat.imported = await takeUp(full, dev, next);
          else if (full) await handOverWhenFree(c, op!.did, full, dev, next, out);
        }
        if (x.typ === 'wipe') {
          const meE = next.devices.find((d) => d.did === self)!;
          await sendDevice(c, op!.did, { v: 'sigelo-device/1', typ: 'wiped', name: meE.name, worker: meE.worker });
          out.wipe = true;
          return out;
        }
      } else if (x.typ === 'call') {
        // A call's signalling (multi-device, call.mjs): a page's; with none running here nothing rings.
      } else refuse('device_message', `${x.typ} is the operator's to read`);
    } catch (e) {
      const ch = (e as { check?: string }).check ?? 'error';
      out.refused.push(`${ch}: ${(e as Error).message.replace(new RegExp(`^${ch}: `), '')}`);
    }
  }
  return out;
}

/**
 * The handover, once nothing here runs on the old seat's file: read while its watcher's carrier is still logged in, what it took
 * after the read was never handed over (final audit #21). Locked: marked (seat-local `handover`), done by handOverLeft when that
 * watcher stops, or at this node's next start (clusterRole, seatGate).
 */
async function handOverWhenFree(c: unknown, opDid: string, full: string, dev: Dev, next: List, out: Handled): Promise<void> {
  if (lockHolder(full) === null) { await handOver(c, opDid, full, dev, next, out); writeSeatLocal(full, (x) => { delete x.handover; }); return; }
  writeSeatLocal(full, (x) => { x.handover = next.seat!.epoch; });
}
/** An old seat's handover that waited for its watcher (handOverWhenFree), done now on its node's session. → how many items went, or null (nothing waited, or not yet). */
export async function handOverLeft(op: string, said: (s: string) => void = note): Promise<number | null> {
  const loc = readSeatLocal(op);
  if (loc.handover === undefined) return null;
  const l = readList(op), here = hereOf(op);
  if (!l?.seat || !here || l.seat.holder === here.did) { writeSeatLocal(op, (x) => { delete x.handover; }); return null; }
  if (lockHolder(op) !== null || lockHolder(here.file) !== null) return null;
  const dev = await contactModule<Dev>('device'), { lib } = await libs(), c = carrierFor(lib, here.file), out: Handled = { refused: [] };
  try { await handOver(c, l.operator, op, dev, l, out); } finally { await c.stop(); }
  for (const r of out.refused) said(r);
  if (out.refused.some((r) => r.startsWith('handover: not sent'))) return null;
  writeSeatLocal(op, (x) => { delete x.handover; });
  if (out.handover) said(`${out.handover} message(s) this node took as the seat handed over to ${nameOf(l, l.seat.holder)}`);
  return out.handover ?? 0;
}
/** An old seat (a FULL machine whose seat moved away): what it took and never passed on, with its sessions, to the new seat; then parked. */
async function handOver(c: unknown, opDid: string, full: string, dev: Dev, next: List, out: Handled): Promise<void> {
  // The seat moved away (§1): what this machine took as the seat and never passed on goes to the new seat, with its
  // sessions sealed under K (multi-device M3: the new seat opens what it holds for want of them), before the park.
  const items = await pendingOf(full), sessions = await sessionsSnapshot(full, dev, next).catch((e: Error) => { out.refused.push(`handover: its sessions not sealed (${e.message})`); return null; });
  await park(full, dev, next);
  if (items.length || sessions) {
    const mi = await contactModule<Mod>('mirror');
    try {
      // Together when they fit one device message; else the Items, then the sessions as a file and a message naming it.
      const inline = sessions && sessions.length <= HANDOVER_MAX ? sessions.toString('base64') : null;
      if (inline !== null && JSON.stringify(items).length + inline.length <= HANDOVER_MAX) await sendDevice(c, opDid, mi.handoverMessage(items, inline));
      else {
        if (items.length) await sendDevice(c, opDid, mi.handoverMessage(items));
        if (inline !== null) await sendDevice(c, opDid, mi.handoverMessage([], inline));
        else if (sessions) {
          const dir = mkdtempSync(join(tmpdir(), 'sigelo-handover-')), f = join(dir, `sigelo-handover-${next.seat!.epoch}.sgs`);
          try {
            writeFileSync(f, sessions, { mode: 0o600 });
            const r = await dc(c).sendFile(opDid, { bytes: new Uint8Array(readFileSync(f)), name: basename(f) });
            if (r.status === 'refused') refuse('device_handover', `the sessions file was refused: ${JSON.stringify(r)}`);
          } finally { rmSync(dir, { recursive: true, force: true }); }
          await sendDevice(c, opDid, mi.handoverMessage([], undefined, createHash('sha256').update(sessions).digest('hex')));
        }
      }
      out.handover = items.length;
    } catch (e) { out.refused.push(`handover: not sent (${(e as Error).message})`); }
  }
}

// After a wipe: this device's identity and its files, and the operator's here when it is the wiping one.
function wipeHere(file: string, operator: string): string[] {
  const gone: string[] = [];
  const drop = (f: string): void => {
    const base = basename(f).replace(/\.json$/, '');
    if (!existsSync(dirname(f))) return;
    for (const x of readdirSync(dirname(f))) if (x === basename(f) || x.startsWith(`${base}.`)) { rmSync(join(dirname(f), x), { recursive: true, force: true }); gone.push(join(dirname(f), x)); }
  };
  const op = fullHere(operator, file);
  if (op) drop(op);
  drop(file);
  return gone;
}

/** The device: read its inbox (up to wait s, until a list or a wipe came, when untilList), act on its device messages; the rest goes back for `inbox`. */
async function receive(file: string, wait: number, untilList: boolean | ((h: Handled) => boolean), before?: (c: unknown) => Promise<void>): Promise<Handled & { offline?: string }> {
  const dev = await contactModule<Dev>('device'), { lib } = await libs(), c = carrierFor(lib, file);
  const all: Handled = { refused: [] };
  let opDid = '', offline: string | undefined;
  try {
    opDid = operatorOf(c, file)?.did ?? '';
    if (before) await before(c);
    const end = Date.now() + wait * 1000;
    for (;;) {
      const b = await dc(c).inbox({ wait: Math.max(0, Math.ceil((end - Date.now()) / 1000)) });
      if (b.offline !== undefined) { putBack(heldPath(file), { messages: b.messages, events: b.events, dropped: b.dropped }); offline = b.offline; break; }
      const h = await onDevice(c, file, dev, dc(c).takeDevices(), b.messages);
      putBack(heldPath(file), { messages: b.messages.filter((m) => !h.used?.includes(m)), events: b.events, dropped: b.dropped });
      Object.assign(all, { ...h, refused: [...all.refused, ...h.refused], material: h.material ?? all.material, list: h.list ?? all.list, seat: h.seat ?? all.seat, snapshot: h.snapshot ?? all.snapshot, renewed: h.renewed ?? all.renewed,
        records: h.records !== undefined || all.records !== undefined ? (all.records ?? 0) + (h.records ?? 0) : undefined, state: h.state ?? all.state, asked: h.asked ?? all.asked });
      if (all.wipe || !untilList || (untilList === true ? all.list !== undefined : untilList(all)) || Date.now() >= end) break;
    }
  } finally { await c.stop(); }
  if (all.wipe) for (const g of wipeHere(file, opDid)) note(`wiped ${g}`);
  return { ...all, ...(offline !== undefined && { offline }) };
}
const say = (h: Handled): void => {
  for (const r of h.refused) note(`device: ${r}`);
  if (h.material) note(`your identity is here now: ${h.material.file} (0600${h.material.wrapped ? ', the key and keeper root sealed in the OS keychain' : ''}), ${h.material.operator}. This device is FULL: it signs as you; it logs in as you once it holds the seat (sigelo-agent device seat take)`);
  if (h.list !== undefined) note(`device list ${h.list} taken`);
  if (h.snapshot !== undefined) note(`a sealed snapshot of your state (seat epoch ${h.snapshot}) is kept here`);
  if (h.renewed !== undefined) note(`this device's attestation is renewed until ${until(h.renewed)}`);
  if (h.records !== undefined) note(`records: ${h.records} changed here${h.state !== undefined ? ` (the seat's state ${h.state} taken)` : ''}`);
  if (h.asked !== undefined) note(`records: a gap; every record changed after ${h.asked} asked of the seat`);
  if (h.mirrored) note(`${h.mirrored} message(s) from the seat into this device's history`);
  if (h.answered) note(`the seat answered ${h.answered} of this device's message(s)`);
  if (h.handover) note(`${h.handover} message(s) this machine took as the seat handed over to the new seat`);
  if (h.kept) note(`${h.kept} part(s) of the sealed copy kept here (this device cannot open them)`);
  if (h.seat) note(h.seat.mine ? `the seat is this device's now (epoch ${h.seat.epoch})${h.seat.imported ? `: your state imported (snapshot epoch ${h.seat.imported})` : h.seat.imported === null ? ': no snapshot here yet' : ''}` : `the seat moved (epoch ${h.seat.epoch}): another device logs in as you`);
  if (h.wipe) note('the operator revoked this device: its keys and files here are deleted');
};

// ---------------------------------------------------------------- the seat (D3, devices.md §4.3–§4.5)

const OPERATOR_CTX = 'sigelo-relay/operator', HOUR = 3600, RENEW_BEFORE = 7 * 86400;
/** This machine's seat notes beside the operator file (0600): its device, the snapshot held, what was sent. Never in a snapshot. */
interface SeatLocal { v: string; here?: { name: string; file: string; did: string }; imported?: number; held?: { epoch: number; seq: number; iat: number }; sent?: { sha256: string; at: number };
  /** A forced take restarted every session at `fresh`; `tell`: a line for the operator, sent at the seat's next round. */ fresh?: number; tell?: { text: string; epoch: number };
  /** A cluster seat: the epoch whose list went to every node and order box (a forced take's own round may have been offline). */ posted?: number;
  /** The seat moved away while a watcher or page here still ran on this file: its handover waits until it stops (handOverLeft). */ handover?: number;
  /** A cluster seat: the nodes that said they take a list carrying failover (failover: 1 in their sync), by DID. */ failover_ok?: Record<string, number>;
  /** A cluster node: the seat epoch it said so to (once per seat). */ caps?: number;
  /** A cluster seat: the iat of the last failover order taken (an older one is ignored). */ failover_iat?: number;
  /** The seat: each home group's newest seq passed on to the standbys (mirrorHomeGroups). */ hmirror?: Record<string, number> }
const seatLocalPath = (op: string): string => op.replace(/\.json$/, '') + '.seat.json';
/** The newest sealed snapshot this machine holds (a standby's, or the last one it gave): never plaintext. */
export const snapPath = (op: string): string => op.replace(/\.json$/, '') + '.snapshot.sgs';
const readSeatLocal = (op: string): SeatLocal => { try { return JSON.parse(readFileSync(seatLocalPath(op), 'utf8')) as SeatLocal; } catch { return { v: 'sigelo-seat-local/1' }; } };
function writeSeatLocal(op: string, fn: (x: SeatLocal) => void): SeatLocal {
  return withLock(seatLocalPath(op), () => { const x = readSeatLocal(op); fn(x); save(seatLocalPath(op), x as never); return x; });
}
/** A file's text (or bytes) written whole, 0600 (temp sibling + rename). */
function writePrivate(file: string, text: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(file), `.${basename(file)}.${randomBytes(8).toString('hex')}.tmp`);
  writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
}
const live = (l: List): Entry[] => l.devices.filter((d) => d.revoked === undefined);
const nameOf = (l: List, d: string): string => l.devices.find((x) => x.did === d)?.name ?? d;
/** Whether `file` is the operator of the list beside it (its keeper there): the operator's role, not a device's. */
export function operatorRole(file: string): boolean {
  try { return existsSync(keeperPath(file)) && readList(file)?.operator === did(load(file).genesis); } catch { return false; }
}
/** The operator file of this machine when it is `opDid`'s, with its keeper (a FULL holder), else null. */
function fullHere(opDid: string, near?: string): string | null {
  // A cluster worker's file sits beside its node's (clusterTarget); the operator's at its own path. A worker placed by name
  // beside its node (enrol --here --name <n>: sigelo.<n>.local.json, the node that ran seat init) is found there too.
  const named = (): string[] => { try { return readdirSync(dirname(resolve(near!))).filter((f) => /^sigelo\.[a-z0-9][a-z0-9_-]{0,63}\.local\.json$/.test(f)).map((f) => join(dirname(resolve(near!)), f)).filter((f) => f !== resolve(near!) && existsSync(keeperPath(f))); } catch { return []; } };
  for (const op of [operatorPath(undefined), ...(near ? [clusterTarget(near), identityPath(), ...named()] : [])]) {
    try { if (existsSync(op) && existsSync(keeperPath(op)) && did(load(op).genesis) === opDid) return op; } catch {}
  }
  return null;
}
/** This machine's own device of the list (its identity file), from the seat notes, else found in the agents' directory. */
export function hereOf(op: string): { name: string; file: string; did: string } | null {
  const l = readList(op), x = readSeatLocal(op).here;
  if (x && existsSync(x.file) && l?.devices.some((d) => d.did === x.did && d.revoked === undefined)) return x;
  if (!l) return null;
  let files: string[] = [];
  try { files = readdirSync(devDir(op)).filter((f) => /^sigelo\.[a-z0-9][a-z0-9_-]{0,63}\.local\.json$/.test(f)); } catch {}
  for (const f of files) {
    const file = join(devDir(op), f);
    let o: string;
    try { o = did(load(file).genesis); } catch { continue; }
    const d = l.devices.find((y) => y.did === o && y.revoked === undefined && y.rank === 'full');
    if (d) { const h = { name: d.name, file, did: o }; writeSeatLocal(op, (s) => { s.here = h; }); return h; }
  }
  return null;
}
const seatHere = (op: string): boolean => { const l = readList(op); return !!l?.seat && hereOf(op)?.did === l.seat.holder; };
/** The seat as the page shows it (GET /api/state me.seat): null without one; here: this machine holds it. */
export function seatInfo(op: string): { holder: string; epoch: number; here: boolean } | null {
  try { const l = readList(op); return l?.seat ? { holder: nameOf(l, l.seat.holder), epoch: l.seat.epoch, here: hereOf(op)?.did === l.seat.holder } : null; } catch { return null; }
}

/** A received file of `sha` among an identity's received files (it came in an earlier batch), or undefined. */
function findReceived(file: string, sha: string): string | undefined {
  const root = file.replace(/\.json$/, '') + '.files';
  const walk = (d: string): string | undefined => {
    let es;
    try { es = readdirSync(d, { withFileTypes: true }); } catch { return undefined; }
    for (const e of es) {
      const p = join(d, e.name);
      if (e.isDirectory()) { const r = walk(p); if (r) return r; } else if (createHash('sha256').update(readFileSync(p)).digest('hex') === sha) return p;
    }
    return undefined;
  };
  return walk(root);
}

/** A sealed snapshot kept beside the operator file when K opens it, it is this operator's, and it is newer than the one held. → its epoch, or null (not newer). */
function keepSnapshot(op: string, dev: Dev, bytes: Uint8Array): number | null {
  const { K } = rootOf(readKeeper(op));
  let b: { epoch: number; seq: number; iat: number };
  try { b = dev.openSnapshot(bytes, K, { operator: did(load(op).genesis) }) as typeof b; } finally { K.fill(0); }
  const loc = readSeatLocal(op);
  if (!dev.newerSnapshot(b, existsSync(snapPath(op)) ? loc.held : undefined)) return null;
  // A sibling first, then renamed over: a crash mid-write leaves the snapshot held before, never half of the new one.
  const tmp = `${snapPath(op)}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o600, flag: 'w' });
  renameSync(tmp, snapPath(op));
  writeSeatLocal(op, (x) => { x.held = { epoch: b.epoch, seq: b.seq, iat: b.iat }; });
  return b.epoch;
}

// The operator's files a snapshot carries (devices.md §4.4), by name; history and log only with --with-history.
async function snapFiles(op: string): Promise<Record<string, string>> {
  const { lib, enrol } = await libs(), p = lib.pathsFor(op) as { store: string; state: string; log?: string }, base = op.replace(/\.json$/, '');
  return { carrier: p.state, contacts: p.store, ui: `${base}.ui.json`, enrol: enrol.enrolPath(op), held: heldPath(op), records: recordsPath(op), groups: `${base}.groups.json`, groups2: `${base}.groups2.json`,
    history: `${base}.history.jsonl`, log: p.log ?? `${base}.inbox.log` };
}
/** The operator's state as a snapshot for `list` (its seat epoch and seq), sealed under K_j. */
async function buildSnapshot(op: string, dev: Dev, list: List, history: boolean): Promise<{ bytes: Uint8Array; body: { epoch: number; seq: number; iat: number; files: Record<string, string> } }> {
  const where = await snapFiles(op), files: Record<string, string> = {};
  for (const [k, f] of Object.entries(where)) if (existsSync(f)) files[k] = readFileSync(f, 'utf8');
  files['carrier'] ??= '{}';
  files['contacts'] ??= '{}';
  files['devices'] = JSON.stringify(list);
  files['roster'] = JSON.stringify(readKeeper(op).workers);
  const body = dev.snapshotBody({ operator: list.operator, epoch: list.seat?.epoch ?? 1, seq: list.seq, iat: nowS(), files, history });
  const { K } = rootOf(readKeeper(op));
  try { return { bytes: dev.sealSnapshot(body, K) as Uint8Array, body }; } finally { K.fill(0); }
}
/**
 * A snapshot imported into the operator's files here: carrier state, contacts, page data, enrolments,
 * held messages (history and log when it carries them); the roster's workers merged into the keeper.
 * Then the sessions with `only` (default all) start afresh (retire: every one-time key replaced). → its epoch, the contacts restarted.
 */
async function importSnapshot(op: string, dev: Dev, bytes: Uint8Array, o: { only?: string[]; retire: boolean }): Promise<{ epoch: number; restarted: number }> {
  if (lockHolder(op) !== null) refuse('busy', `${op} is open in a page or a watcher: stop it to take the seat's state`);
  const { K } = rootOf(readKeeper(op));
  let b: { epoch: number; files: Record<string, string> };
  try { b = dev.openSnapshot(bytes, K, { operator: did(load(op).genesis) }) as typeof b; } finally { K.fill(0); }
  const where = await snapFiles(op);
  // Envelopes this state held (carrier.mjs retryHeld: an epoch or a prekey only the snapshot's state has) stay held.
  let held: unknown = undefined;
  try { held = (JSON.parse(readFileSync(where['carrier']!, 'utf8')) as { held_env?: unknown }).held_env; } catch {}
  for (const [k, f] of Object.entries(where)) {
    const text = b.files[k];
    if (typeof text !== 'string') continue;
    // '{}' is buildSnapshot's stand-in for a carrier state or contact store the seat did not have yet
    // (a fresh operator, e.g. restored from seed): absent there, absent here, never an empty store.
    if (text === '{}' && (k === 'carrier' || k === 'contacts')) { withLock(f, () => rmSync(f, { force: true })); continue; }
    withLock(f, () => writePrivate(f, text));
  }
  if (typeof b.files['roster'] === 'string') {
    const r = JSON.parse(b.files['roster']) as Keeper['workers'];
    writeKeeper(op, (x) => { for (const [i, w] of Object.entries(r)) x.workers[i] = { ...x.workers[i], ...w }; });
  }
  if (Array.isArray(held) && held.length && existsSync(where['carrier']!)) {
    withLock(where['carrier']!, () => { const st = JSON.parse(readFileSync(where['carrier']!, 'utf8')) as { held_env?: unknown[] }; st.held_env = [...(st.held_env ?? []), ...held as unknown[]]; writePrivate(where['carrier']!, JSON.stringify(st)); });
  }
  const { lib } = await libs(), c = carrierFor(lib, op);
  let restarted: string[];
  try {
    const r = dc(c).retryHeld();
    if (r.opened) note(`${r.opened} message(s) held here open with the seat's state`);
    restarted = dc(c).freshEpochs({ ...(o.only && { only: o.only }), retire: o.retire });
  } finally { await c.stop(); }
  return { epoch: b.epoch, restarted: restarted.length };
}
// A handover's sealed sessions inline (base64) beside its Items in one device message up to this many bytes (the relay's cap:
// 256 KiB); larger, as a sigelo-file/0 file first.
const HANDOVER_MAX = 192 * 1024;
/**
 * The old seat's sessions for a handover (multi-device M3): its carrier state's peers only (no inbox, no log), sealed under
 * K_j as a snapshot; FULL devices only open it. → the sealed bytes, or null when there is no state here.
 */
async function sessionsSnapshot(op: string, dev: Dev, list: List): Promise<Buffer | null> {
  const where = await snapFiles(op);
  let peers: Record<string, unknown>;
  try { peers = (JSON.parse(readFileSync(where['carrier']!, 'utf8')) as { peers?: Record<string, { session?: unknown }> }).peers ?? {}; } catch { return null; }
  const only = Object.fromEntries(Object.entries(peers).filter(([, e]) => (e as { session?: unknown })?.session).map(([d, e]) => [d, { session: (e as { session: unknown }).session }]));
  if (Object.keys(only).length === 0) return null;
  const body = dev.snapshotBody({ operator: list.operator, epoch: Math.max(1, (list.seat?.epoch ?? 2) - 1), seq: list.seq, iat: nowS(), files: { carrier: JSON.stringify({ peers: only }), contacts: '{}', devices: JSON.stringify(list) } });
  const { K } = rootOf(readKeeper(op));
  try { return Buffer.from(dev.sealSnapshot(body, K) as Uint8Array); } finally { K.fill(0); }
}
/** Sessions handed over as a file not here yet (sha256 → when asked): tried again at each seat round, 7 days. */
const handoverWaitPath = (op: string): string => op.replace(/\.json$/, '') + '.handover.json';
/** An old seat's sealed sessions opened with K and merged (carrier.mjs mergeHeld). → retryHeld's { opened, held }. */
function mergeSessions(c: unknown, op: string, dev: Dev, bytes: Uint8Array): { opened: number; held: number } {
  const { K } = rootOf(readKeeper(op));
  let b: { files: Record<string, string> };
  try { b = dev.openSnapshot(bytes, K, { operator: did(load(op).genesis) }) as typeof b; } finally { K.fill(0); }
  return dc(c).mergeHeld(JSON.parse(b.files['carrier']!));
}
/** The sessions files waited for (handover snapshot_sha256) that came: merged, their files deleted. → how many opened. */
async function handoverFiles(c: unknown, op: string, dev: Dev, add?: string): Promise<{ took: number; opened: number }> {
  const f = handoverWaitPath(op), t = nowS();
  let wait: Record<string, number> = {};
  try { wait = JSON.parse(readFileSync(f, 'utf8')) as Record<string, number>; } catch {}
  if (add) wait[add] = t;
  let took = 0, opened = 0;
  for (const [sha, at] of Object.entries(wait)) {
    if (at < t - 7 * 86400) { delete wait[sha]; continue; }
    const p = findReceived(op, sha);
    if (!p) continue;
    try { opened += mergeSessions(c, op, dev, new Uint8Array(readFileSync(p))).opened; took++; } finally { rmSync(p, { force: true }); delete wait[sha]; }
  }
  if (Object.keys(wait).length) writePrivate(f, JSON.stringify(wait)); else rmSync(f, { force: true });
  return { took, opened };
}
/** The seat came here by a give: the snapshot held imported once (it must be of this epoch). → its epoch, or null when none of this epoch is here. */
async function takeUp(op: string, dev: Dev, list: List): Promise<number | null> {
  const loc = readSeatLocal(op), e = list.seat!.epoch;
  if (loc.imported === e) return e;
  if (!existsSync(snapPath(op)) || loc.held?.epoch !== e) return null;
  const r = await importSnapshot(op, dev, new Uint8Array(readFileSync(snapPath(op))), { only: live(list).map((d) => d.did), retire: false });
  writeSeatLocal(op, (x) => { x.imported = e; });
  return r.epoch;
}
/** Where a standby's own state is parked, sealed, per seat epoch: never overwritten by a newer snapshot (a second park of one epoch: -2, -3, …). */
export const parkedPath = (op: string, epoch: number): string => {
  const base = op.replace(/\.json$/, '');
  for (let n = 1; ; n++) { const f = `${base}.parked.${epoch}${n > 1 ? `-${n}` : ''}.sgs`; if (!existsSync(f)) return f; }
};
/**
 * The seat is elsewhere: the operator's plaintext state here (an earlier tenure's) sealed under its own
 * epoch's name (counted at the epoch before the current one) and, when newer, as the snapshot held;
 * the plaintext is deleted only once its sealed copy was written and opens again, so a standby keeps
 * it only sealed and never loses what it took after the last snapshot (review 2026-10-28, MEDIUM 6).
 * Not beside a page or a watcher on the file. → the parked file, or null (nothing to park).
 */
async function park(op: string, dev: Dev, list: List): Promise<string | null> {
  if (lockHolder(op) !== null) return null;
  const where = await snapFiles(op), plain = ['carrier', 'contacts', 'ui', 'enrol', 'held', 'records', 'groups', 'groups2'].map((k) => where[k]!).filter((f) => existsSync(f));
  if (!existsSync(where['carrier']!)) return null;
  const was = { ...list, seq: Math.max(1, list.seq), seat: list.seat ? { ...list.seat, epoch: Math.max(1, list.seat.epoch - 1) } : undefined } as List;
  const { bytes } = await buildSnapshot(op, dev, was, false), file = parkedPath(op, was.seat?.epoch ?? 1);
  writePrivate(file, '');
  writeFileSync(file, bytes, { mode: 0o600 });
  const { K } = rootOf(readKeeper(op));
  try { dev.openSnapshot(new Uint8Array(readFileSync(file)), K, { operator: did(load(op).genesis) }); } finally { K.fill(0); }
  keepSnapshot(op, dev, bytes);
  for (const f of plain) rmSync(f, { force: true });
  writeSeatLocal(op, (x) => { delete x.imported; });
  return file;
}

/**
 * Before any login as the operator (devices.md §4.3): with a seat in the list, this machine's device
 * identity reads its inbox first, so a newer seat record is seen; then only the holder goes on.
 * Elsewhere: seat_elsewhere (and the plaintext state here is sealed away). No seat yet: as before.
 */
export async function seatGate(op: string, what: string): Promise<void> {
  const l0 = readList(op);
  if (!l0?.seat) return;
  try { if (l0.operator !== did(load(op).genesis)) return; } catch { return; }
  const here = hereOf(op);
  // A cluster's FULL node reads its order box too (a forced take's list waits there when the restarted sessions lag), and acts as
  // the seat only when both were read: a failed read is "unknown", never "the seat is here" on a list that may be stale.
  let unknown: string | null = null;
  if (here && nodeOf(op, here, l0)) unknown = await nodeCheck(op, here, l0);
  else if (here && lockHolder(here.file) === null) {
    const h = await receive(here.file, 0, false);
    if (h.seat || h.snapshot !== undefined || h.refused.length) say(h);
  }
  const l = readList(op)!, dev = await contactModule<Dev>('device');
  if (unknown !== null && here && l.seat!.holder === here.did) refuse('seat_unknown', unknownLine(what, l, unknown));
  if (!here || l.seat!.holder !== here.did) {
    try { await handOverLeft(op); } catch (e) { note(`handover: ${(e as Error).message}; again at the next start`); }
    try { const p = await park(op, dev, l); if (p) note(`your state here is sealed away (${p}): the seat is elsewhere`); } catch (e) { note(`your state here stays as it is (${(e as Error).message})`); }
    refuse('seat_elsewhere', `${what}: the seat is with ${nameOf(l, l.seat!.holder)} (epoch ${l.seat!.epoch}): only it logs in as you. Here: sigelo-agent device seat take (it asks the seat), or --force if it is lost`);
  }
  const loc = readSeatLocal(op);
  if (loc.imported !== l.seat!.epoch && (await takeUp(op, dev, l)) === null) {
    refuse('seat_snapshot', `${what}: the seat is this machine's (epoch ${l.seat!.epoch}), but its snapshot has not come: sigelo-agent device sync --identity ${here!.file} again, or device seat take --force (the newest snapshot here)`);
  }
}

/** Whether `here` is a FULL node of cluster worker `op` (its own file, not the worker's): the one that reads an order box. */
const nodeOf = (op: string, here: { file: string; did: string }, l: List): boolean => clusterOf(op) && here.file !== op && live(l).some((d) => d.did === here.did && d.rank === 'full');
const unknownLine = (what: string, l: List, why: string): string => `${what}: this node's device inbox or order box was not read (${why}), and its list (epoch ${l.seat!.epoch}) names it the seat: a newer seat may wait there, so it does not act as the worker on it. Again once they are read (a service retries by itself)`;
/**
 * A cluster node before it acts as the seat (clusterRole, seatGate): its device inbox and, a FULL node, its order box read, where a
 * newer seat's list waits. → null when both were read, else why not: offline, a box error or the node file open elsewhere is
 * "unknown" (final audit #26), never "this node holds the seat"; the caller says it only where it matters (a list naming it the seat).
 */
async function nodeCheck(op: string, here: { file: string; did: string }, l0: List): Promise<string | null> {
  if (lockHolder(here.file) !== null) return `${here.file} is open in a watcher or a page`;
  const box = nodeOf(op, here, l0), dev = await contactModule<Dev>('device');
  let boxErr: string | null = null, h: Handled & { offline?: string };
  try {
    h = await receive(here.file, 0, false, box ? async (c) => { try { await readBox(c, here.file, op, here.did, dev, note); } catch (e) { boxErr = `the order box: ${(e as Error).message}`; } } : undefined);
  } catch (e) { return `the device inbox: ${(e as Error).message}`; }
  if (h.seat || h.snapshot !== undefined || h.refused.length) say(h);
  return h.offline !== undefined ? `offline: ${h.offline}` : boxErr;
}
/** The renewal of a device's attestation, taken: from its operator, for this device, newer. → its exp. */
function renewHere(file: string, op: { current_did: string; current_key: string }, a: Attestation, issuer: Genesis, now: number): number {
  const self = did(load(file).genesis);
  if (a.body.sub !== self || a.body.iss !== op.current_did || a.body.ctx !== OPERATOR_CTX || !(a.body.exp > now)) refuse('device_renew', 'not your operator\'s attestation of this device: ignored');
  if (!verifySig(op.current_key, a.body, a.sig) || did(issuer) !== op.current_did) refuse('device_renew', 'the renewal does not verify under your operator\'s key: ignored');
  lease(file, 'device sync');
  withLock(file, () => { const s = load(file); addIssuer(s, issuer); addAttestation(s, a); save(file, s); });
  return a.body.exp;
}
/** The seat: each listed device whose attestation ends within RENEW_BEFORE (all: force) gets a fresh one (14 days). → their names. */
async function renewDue(c: unknown, op: string, dev: Dev, force: boolean): Promise<string[]> {
  const l = readList(op);
  if (!l) return [];
  const { enrol } = await libs(), me = load(op), t = nowS(), k = readKeeper(op), done: string[] = [];
  const paired = new Set(dc(c).contacts().contacts.filter((x) => !x.revoked).map((x) => x.did));
  for (const d of live(l)) {
    const w = k.workers[d.worker], exp = w?.until ?? w?.attestation?.body.exp ?? d.added + dev.DEVICE_DAYS * 86400;
    if (!(force || exp - t < RENEW_BEFORE) || !paired.has(d.did)) continue;
    const attestation = enrol.operatorAttestation({ sign: signer(op, me).sign, iss: did(head(me)), sub: d.did, relay: (c as { relay: string }).relay, now: t, days: dev.DEVICE_DAYS }) as Attestation;
    try { await sendDevice(c, d.did, { v: 'sigelo-device/1', typ: 'renew', attestation, issuer: head(me) }); } catch (e) { note(`renewal of ${d.name}: not sent (${(e as Error).message})`); continue; }
    writeKeeper(op, (x) => { if (x.workers[d.worker]) x.workers[d.worker]!.until = attestation.body.exp; });
    done.push(d.name);
  }
  return done;
}

/**
 * Agents enrolled on another computer (roster placed 'remote'): their operator attestation (90 days) renewed by the seat the
 * way a device's is (ENROL.md "Renewal"), once it ends within WORKER_RENEW_BEFORE, sent over the pairing (a `renew` device
 * message) and adopted by the worker's watch or host (onDevice). Automatic unless its switch is off (roster `renew: false`,
 * the app's "Renew automatically"); only: that worker now, its switch on or off (the app's Renew now); force: every one due
 * or not whose switch is on (device sync --renew). A worker with no live pairing here is skipped. → the names renewed.
 */
export const WORKER_RENEW_BEFORE = 30 * 86400;
export async function renewWorkers(c: unknown, op: string, force = false, only?: number): Promise<string[]> {
  if (!existsSync(keeperPath(op))) return [];
  const { enrol } = await libs(), me = load(op), t = nowS(), k = readKeeper(op), done: string[] = [];
  const cs = dc(c).contacts().contacts.filter((x) => !x.revoked);
  for (const [i, w] of Object.entries(k.workers)) {
    if (w.placed !== 'remote' || w.revoked !== undefined || w.retired !== undefined) continue;
    if (only !== undefined ? Number(i) !== only : w.renew === false) continue;
    const exp = w.until ?? w.attestation?.body.exp ?? w.at + 90 * 86400;
    if (only === undefined && !force && exp - t >= WORKER_RENEW_BEFORE) continue;
    const ct = cs.find((x) => x.did === w.original || x.chain.includes(w.original));
    if (!ct) { if (only !== undefined) refuse('renew_unpaired', `${w.name} is not paired here: it renews once it is`); continue; }
    const relay = (w.attestation?.body as { claims?: { relay?: string } } | undefined)?.claims?.relay ?? (c as { relay: string }).relay;
    const attestation = enrol.operatorAttestation({ sign: signer(op, me).sign, iss: did(head(me)), sub: w.original, relay, now: t }) as Attestation;
    try { await sendDevice(c, ct.did, { v: 'sigelo-device/1', typ: 'renew', attestation, issuer: head(me) }); } catch (e) {
      if (only !== undefined) throw e;
      note(`renewal of ${w.name}: not sent (${(e as Error).message})`); continue;
    }
    writeKeeper(op, (x) => { const y = x.workers[i]; if (y) { y.until = attestation.body.exp; y.renewed = t; } });
    done.push(w.name);
  }
  return done;
}

const inlineMax = (dev: Dev): number => { const v = Number(process.env['SIGELO_SNAPSHOT_INLINE_MAX']); return Number.isSafeInteger(v) && v > 0 ? v : dev.INLINE_MAX; };
/** One sealed snapshot to one device DID: inline, or as a sigelo-file/0 file first, then the message naming it. → 'inline' | 'file'. */
async function sendSnapshot(c: unknown, dev: Dev, to: string, bytes: Uint8Array, body: { epoch: number; seq: number }): Promise<string> {
  const sha256 = createHash('sha256').update(bytes).digest('hex'), meta = { v: 'sigelo-device/1', typ: 'snapshot', epoch: body.epoch, seq: body.seq, sha256, size: bytes.length };
  if (dev.snapshotRoute(bytes.length, inlineMax(dev)) === 'inline') { await sendDevice(c, to, { ...meta, data: Buffer.from(bytes).toString('base64') }); return 'inline'; }
  const dir = mkdtempSync(join(tmpdir(), 'sigelo-snap-')), f = join(dir, `sigelo-snapshot-${body.epoch}-${body.seq}.sgs`);
  try {
    writeFileSync(f, bytes, { mode: 0o600 });
    const r = await dc(c).sendFile(to, { bytes: new Uint8Array(readFileSync(f)), name: basename(f) });
    if (r.status === 'refused') refuse('device_snapshot', `the snapshot file was refused: ${JSON.stringify(r)}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  await sendDevice(c, to, { ...meta, file: basename(f) });
  return 'file';
}
/** The seat: its snapshot to every FULL standby, when it changed and an hour has passed (force: now). → how many it went to. */
async function pushSnapshots(c: unknown, op: string, dev: Dev, force: boolean): Promise<number> {
  const l = readList(op), here = hereOf(op);
  if (!l?.seat || !here || l.seat.holder !== here.did) return 0;
  const loc = readSeatLocal(op), t = nowS();
  if (!force && loc.sent && t - loc.sent.at < HOUR) return 0;
  const paired = new Set(dc(c).contacts().contacts.filter((x) => !x.revoked).map((x) => x.did));
  const to = live(l).filter((d) => d.rank === 'full' && d.did !== here.did && paired.has(d.did));
  if (to.length === 0) return 0;
  const { bytes, body } = await buildSnapshot(op, dev, l, false);
  const sum = createHash('sha256').update(JSON.stringify([body.epoch, body.seq, body.files])).digest('hex');
  if (!force && loc.sent?.sha256 === sum) return 0;
  let n = 0;
  for (const d of to) { try { await sendSnapshot(c, dev, d.did, bytes, body); n++; } catch (e) { note(`snapshot to ${d.name}: not sent (${(e as Error).message})`); } }
  writeSeatLocal(op, (x) => { x.sent = { sha256: sum, at: t }; });
  return n;
}
/**
 * The seat gives itself to `to` (a live FULL device): the list signed with the next epoch naming it,
 * the snapshot (of that list) to its device DID, then the list to every device. The snapshot is kept
 * here, sealed; this machine's plaintext state is sealed away at its next operator login (seatGate).
 */
async function giveSeat(c: unknown, op: string, dev: Dev, to: Entry, history: boolean): Promise<{ epoch: number; route: string }> {
  const me = load(op), t = nowS();
  // Signed from the list read under its lock, saved under it only if nobody bumped it meanwhile (final audit #27): a seq taken
  // twice would make one of the two lists a replay on every node.
  const { cur, next } = withLock(listPath(op), () => {
    const cur = readList(op)!;
    return { cur, next: dev.signList({ operator: cur.operator, seq: cur.seq + 1, iat: t, devices: cur.devices, seat: dev.nextSeat(cur.seat, to.did, t), cluster: cur.cluster, failover: cur.failover }, signer(op, me).sign) as List };
  });
  const { bytes, body } = await buildSnapshot(op, dev, next, history);
  // Checked before the snapshot goes too: a list bumped meanwhile (a forced take, a device added) and the snapshot sent anyway
  // handed the node a seat at an epoch this machine then refused to save.
  const busy = (): void => {
    const now = readList(op);
    if (now?.seq !== cur.seq || now?.seat?.epoch !== cur.seat?.epoch) refuse('device_list_busy', `the list changed while the seat was being given (list ${now?.seq ?? '?'}, not ${cur.seq}): nothing saved; give it again`);
  };
  withLock(listPath(op), busy);
  const route = await sendSnapshot(c, dev, to.did, bytes, body);
  withLock(listPath(op), () => { busy(); save(listPath(op), next as never); });
  const here = hereOf(op);
  if (here) save(listPath(here.file), next as never);
  await pushList(c, next, op, 'seat');
  keepSnapshot(op, dev, bytes);
  return { epoch: next.seat!.epoch, route };
}

/**
 * Device messages wherever an inbox is read (inbox, watch, the page, MCP; devices.md §7.2): the
 * operator's (wiped, seat-ask; then, at the seat, snapshots hourly and renewals due), or a device's
 * (material, list, seat, snapshot, renew, wipe). → the batch without the snapshot files taken, to whom
 * the seat went, and what a wipe deleted. said: where notes go.
 */
// taken: the device messages already taken from the carrier (the page keeps its relay controls' apart).
// effects: where the seat's history lines and write-backs go (a running page's hooks); none: into the files (fileEffects).
export async function deviceRound(c: unknown, file: string, batch?: Batch, said: (s: string) => void = note, taken?: DevMsg[], effects?: SeatEffects): Promise<{ batch?: Batch; gave?: string; wiped?: string[] }> {
  const dev = await contactModule<Dev>('device');
  // A cluster's seat reads its node's device inbox and order box FIRST, before it takes or acts on anything as the seat (its
  // standbys' sends and fetches, a snapshot, its operator): a newer epoch (a failover or a forced take while it was cut off)
  // makes it a standby at once (CLUSTER.md "Failover"). Forced: every round, not once a minute (SIGELO_SEAT_FORCE_S apart at
  // least); before 0.1.27 it acted first and checked a minute later, and what it took meanwhile went the old seat's way.
  const pageTook = taken !== undefined;
  if (!pageTook && operatorRole(file) && seatHere(file) && clusterOf(file)) {
    const moved = await seatStillHere(file, said, true);
    if (moved !== null) {
      // What came for the seat is not acted on here, and not left in this state either (it would stay behind, parked): a
      // standby's send is answered refused seat_elsewhere (it sends again through the new seat), records wait unacknowledged
      // at their device for the new seat.
      const left = dc(c).takeDevices(), mi = await contactModule<Mod>('mirror');
      for (const m of left) {
        try {
          const x = dev.readMessage(m.content) as Mod, rid = x['rid'];
          if ((x['typ'] === 'send' || x['typ'] === 'group-send') && typeof rid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(rid)) await sendDevice(c, m.from, mi.sentMessage({ rid, status: 'refused', check: 'seat_elsewhere' }) as object);
        } catch { /* not ours to answer */ }
      }
      if (left.length) said(`${left.length} device message(s) for the seat not acted on here: the seat is ${moved}'s now`);
      return { ...(batch && { batch }), gave: moved };
    }
  }
  // A cluster worker's list, from one of the operator's workers (agent seats): kept for the operator's app, never a device message.
  let all = taken ?? dc(c).takeDevices();
  if (existsSync(keeperPath(file)) && !clusterOf(file)) all = all.filter((m) => !takeCluster(c, file, m, dev));
  taken = all;
  if (operatorRole(file)) {
    const fx = effects ?? fileEffects(file, c);
    const gone = await onOperator(c, file, dev, said, taken, fx);
    // A page's round hands its device messages in already taken (they would be lost unread): there the check runs after them,
    // once a minute, as before.
    if (pageTook && gone.gave === undefined && seatHere(file) && clusterOf(file)) { const moved = await seatStillHere(file, said); if (moved !== null) return { ...(batch && { batch }), gave: moved }; }
    if (gone.gave === undefined && seatHere(file)) {
      // Envelopes held while an old seat's sessions are here (mergeHeld): tried again, as more may have come since.
      if (existsSync(handoverWaitPath(file))) { try { const w = await handoverFiles(c, file, dev); if (w.took) said(`sessions handed over taken: ${w.opened} held message(s) opened`); } catch (e) { said(`handover: ${(e as Error).message}`); } }
      const hc = dc(c).heldCount?.();
      if (hc?.held && hc.alt) { const o = dc(c).retryHeld(); if (o.opened) said(`${o.opened} held message(s) opened`); }
      const n = await pushSnapshots(c, file, dev, false), r = await renewDue(c, file, dev, false);
      if (n) said(`snapshot sent to ${n} standby device(s)`);
      if (r.length) said(`renewed: ${r.join(', ')}`);
      try { await seatRecords(c, file, [], { said, fx }); } catch (e) { said(`records: ${(e as Error).message}`); }
      // The home groups' new entries to the standbys (agent seats: a standby reads its groups from this mirror).
      try { await mirrorHomeGroups(c, file); } catch (e) { said(`home groups to the standbys: ${(e as Error).message}`); }
      // The seat's `seen` in the signed list (its own, each device's last word), every 6 hours: what a restore reads.
      try { await stampList(c, file, dev, SEEN_EVERY); } catch (e) { said(`device list: ${(e as Error).message}`); }
      // A cluster worker's seat: its list to its operator when it changed (the operator's app shows the nodes and the seat).
      await tellOperator(c, file, readList(file));
      if (clusterOf(file)) { await postOnce(c, file, said); await tellLater(c, file, said); }
      // What this node held as a standby and never sent (its watcher stopped first): sent now, as the worker.
      if (clusterOf(file)) { const h = hereOf(file); if (h) { const n = await flushHeldAsSeat(c, h.file); if (n) said(`${n} message(s) held on this node as a standby sent as the worker`); } }
    }
    if (gone.gave === undefined && (seatHere(file) || !readList(file)?.seat)) {
      // The agents enrolled on other computers: their vouching renewed before it ends (renewWorkers).
      try { const r = await renewWorkers(c, file); if (r.length) said(`vouching renewed: ${r.join(', ')}`); } catch (e) { said(`renewals: ${(e as Error).message}`); }
      try { const v = await vaultRound(c, file); if (v) said(`the sealed copy at the relay refreshed (copy ${v.seq}, ${v.size} bytes)`); } catch (e) { said(`the sealed copy: ${(e as Error).message}`); }
    }
    return { ...(batch && { batch }), ...(gone.gave !== undefined && { gave: gone.gave }) };
  }
  // An operator with no device list (one machine, no seat): the agents it enrolled on other computers renewed all the same.
  if (existsSync(keeperPath(file)) && !readList(file)) { try { const r = await renewWorkers(c, file); if (r.length) said(`vouching renewed: ${r.join(', ')}`); } catch (e) { said(`renewals: ${(e as Error).message}`); } }
  const msgs = taken ?? dc(c).takeDevices();
  // A cluster node that has not yet said to this seat that it takes a list carrying failover: said now (devicePush), once.
  try { const lc = readList(file), self = did(load(file).genesis); if (lc?.cluster && lc.seat && lc.seat.holder !== self && readSeatLocal(file).caps !== lc.seat.epoch) await devicePush(c, file, false); } catch (e) { said(`device: ${(e as Error).message}`); }
  // A keep device (multi-device M4): the seat silent a day, its copy goes back to the relay.
  try { if (await keepRepost(c, file)) said('the seat has been silent a day: the kept copy is written to the relay again'); } catch (e) { said(`the kept copy: ${(e as Error).message}`); }
  // A cluster's FULL node (agent seats): the operator's forced orders from its order box, and the opt-in failover.
  const turn = async (): Promise<void> => { try { await nodeTurn(c, file, msgs, said); } catch (e) { said(`cluster: ${(e as Error).message}`); } };
  if (msgs.length === 0) { await turn(); return { ...(batch && { batch }) }; }
  const opDid = operatorOf(c, file)?.did ?? '', h = await onDevice(c, file, dev, msgs, batch?.messages ?? []);
  for (const r of h.refused) said(`device: ${r}`);
  if (h.list !== undefined) said(`device list ${h.list} taken`);
  if (h.seat) said(h.seat.mine ? `the seat is this device's now (epoch ${h.seat.epoch})` : `the seat moved (epoch ${h.seat.epoch})`);
  if (h.snapshot !== undefined) said(`a sealed snapshot (epoch ${h.snapshot}) is kept`);
  if (h.renewed !== undefined) said(`attestation renewed until ${until(h.renewed)}`);
  if (h.records) said(`records: ${h.records} changed`);
  if (h.mirrored) said(`${h.mirrored} message(s) from the seat`);
  if (h.handover) said(`${h.handover} message(s) handed over to the new seat`);
  const rest = batch && { ...batch, messages: batch.messages.filter((m) => !h.used?.includes(m)) };
  if (!h.wipe) { await turn(); return { ...(rest && { batch: rest }) }; }
  await dc(c).stop();
  const gone = wipeHere(file, opDid);
  said('the operator revoked this device: its keys and files here are deleted');
  return { ...(rest && { batch: rest }), wiped: gone };
}

// ---------------------------------------------------------------- records (multi-device M1, apps/contact/sync.mjs)

type Sync = Mod;
/** An identity's records beside it (x.json → x.records.json, 0600): the seat's beside the operator file, a device's beside its own. */
export const recordsPath = (file: string): string => file.replace(/\.json$/, '') + '.records.json';
function readRecords(sy: Sync, file: string, operator: string): Mod {
  let text: string;
  try { text = readFileSync(recordsPath(file), 'utf8'); } catch { return sy.emptyStore(operator) as Mod; }
  return sy.readStore(text, { operator }) as Mod;
}
/** The store changed under its lock and written whole. → what fn returned. */
function withRecords<T>(sy: Sync, file: string, operator: string, fn: (st: Mod) => T): T {
  return withLock(recordsPath(file), () => {
    const st = readRecords(sy, file, operator), was = existsSync(recordsPath(file)) ? JSON.stringify(st) : null, r = fn(st), now = JSON.stringify(st);
    if (now !== was) writePrivate(recordsPath(file), now);
    return r;
  });
}
const stateInlineMax = (sy: Sync): number => { const v = Number(process.env['SIGELO_STATE_INLINE_MAX']); return Number.isSafeInteger(v) && v > 0 ? v : sy.STATE_INLINE_MAX as number; };

/** What the seat's own files give as records (sync.mjs project): its contacts (not its devices), the page's data, the roster, the groups. Never a key. */
async function projectionOf(c: unknown, op: string, l: List | null, sy: Sync): Promise<Map<string, unknown>> {
  const contacts = (c as { contacts(): { contacts: unknown[] } }).contacts().contacts;
  let data: unknown = {};
  try { data = JSON.parse(readFileSync(op.replace(/\.json$/, '') + '.ui.json', 'utf8')); } catch {}
  const k = readKeeper(op), groups: unknown[] = [];
  for (const [name, path] of [['group', 'groupsPath'], ['group2', 'groups2Path']] as const) {
    try {
      const G = await contactModule<Mod>(name), file = G[path](op) as string;
      if (existsSync(file)) groups.push(...(G['list']({ carrier: c, file }) as { v?: number }[]).map((g) => ({ ...g, v: name === 'group2' ? 2 : 1 })));
    } catch {}
  }
  // Pictures (UI-API.md "Pictures"): the page's, one file each in .pictures/ beside .ui.json (sync.mjs pictureFile names them).
  const picDir = op.replace(/\.json$/, '') + '.pictures';
  const pictures = sy.picturesOf((data as { pics?: unknown }).pics, (key: string) => { try { return readFileSync(join(picDir, sy.pictureFile(key) as string)).toString('base64'); } catch { return null; } });
  return sy.project({ contacts, data, roster: k.workers, j: k.keeper, groups, skip: l?.devices.map((d) => d.did) ?? [], self: did(load(op).genesis), pictures }) as Map<string, unknown>;
}

/**
 * The seat's market as a section of its records (sync.mjs foldSection, market/…; market.mjs syncOut, syncIn): what its files
 * give, the mark kept with them, and how records come back into them (the payment settings' address and contact included).
 * Never the deals file, the Stripe key or the X-Wing seed. null: no market module here.
 */
interface MarketSide { proj: Map<string, unknown>; mark: Record<string, string>; take(apply: unknown[], mark: Record<string, string>): void }
async function marketSide(c: unknown, op: string): Promise<MarketSide | null> {
  try {
    const M = await contactModule<Mod>('market'), S = await contactModule<Mod>('settle'), base = op.replace(/\.json$/, '');
    const m = M['makeMarket']({ carrier: c, base }), d = S['makeDeals']({ carrier: c, market: m, base }), pay = d.settings() as Mod;
    const { proj, mark } = m.syncOut({ pay }) as { proj: Map<string, unknown>; mark: Record<string, string> };
    return { proj, mark, take: (apply, next) => { m.syncIn(apply, next, { pay, setPay: (p: Mod) => d.setSettings(p) }); } };
  } catch { return null; }
}
/** The market's section folded into the store (in its lock). → { won, after(): its records taken into the market's files }. */
function foldMarket(sy: Sync, st: Mod, mk: MarketSide | null, o: { by: string; now: number; order: string[]; said?: (s: string) => void }): { won: Mod[]; after(): void } {
  if (!mk) return { won: [], after: () => {} };
  const r = sy.foldSection(st, mk.proj, mk.mark, { prefix: 'market/', by: o.by, now: o.now, order: o.order }) as { won: Mod[]; apply: unknown[]; mark: Record<string, string> };
  const same = JSON.stringify(r.mark) === JSON.stringify(mk.mark);
  return { won: r.won, after: () => { if (r.apply.length || !same) { try { mk.take(r.apply, r.mark); } catch (e) { (o.said ?? note)(`records: the market's not taken here (${(e as Error).message})`); } } } };
}

/** One state to one device: inline, or its bytes as a sigelo-file/0 file first, then the message naming it. */
async function sendState(c: unknown, sy: Sync, to: string, body: { seq: number; since: number }): Promise<string> {
  const p = await sy.packState(body, { max: stateInlineMax(sy) }) as { bytes: Uint8Array; route: string; message: Record<string, unknown> };
  if (p.route === 'inline') { await sendDevice(c, to, p.message); return 'inline'; }
  const dir = mkdtempSync(join(tmpdir(), 'sigelo-state-')), f = join(dir, p.message['file'] as string);
  try {
    writeFileSync(f, p.bytes, { mode: 0o600 });
    const r = await dc(c).sendFile(to, { bytes: new Uint8Array(readFileSync(f)), name: basename(f) });
    if (r.status === 'refused') refuse('sync_state', `the state file was refused: ${JSON.stringify(r)}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  await sendDevice(c, to, p.message);
  return 'file';
}

/**
 * The seat's records round: the syncs and state-asks of live devices (msgs) taken, its own files folded in
 * (an edit there is a record by this device), what changed forwarded to every live paired device with its
 * ack (an ack alone to a device whose sync changed nothing), a state to each that asked (full: to all).
 * Only where the seat is (a list without a seat: the operator's own computer). → { took, sent, states }.
 */
/**
 * The seat's history a new device gets at its join (multi-device M4, "restore age"): the page's lines (in and out, plain
 * messages) within the restore age (the setting restore_age, a week by default), as Items, oldest first.
 */
function joinItems(c: unknown, op: string, sy: Sync, mi: Mod): Mod[] {
  let age: number | null = null, lines: Mod[] = [];
  try { age = sy.restoreAgeOf((JSON.parse(readFileSync(op.replace(/\.json$/, '') + '.ui.json', 'utf8')) as Mod)['settings']?.['restore_age']) as number | null; } catch { age = sy.restoreAgeOf(undefined) as number | null; }
  try { lines = readFileSync(historyPath(op), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Mod; } catch { return null; } }).filter((x): x is Mod => x !== null); } catch {}
  const items = lines.filter((l) => (l['kind'] === 'in' || l['kind'] === 'out') && typeof l['did'] === 'string' && typeof l['text'] === 'string' && !l['photo'] && !l['voice'] && !l['file'])
    .map((l) => mi.itemOf(l['kind'] === 'out' ? { out: true, id: String(l['id'] ?? `o${l['n']}`), to: l['did'], label: l['label'] ?? '', content: l['text'], at: l['at'], topic: l['topic'] }
      : { id: String(l['mid'] ?? `i${l['n']}`), from: l['did'], label: l['label'] ?? '', content: l['text'], iat: l['iat'] ?? l['at'], received: l['at'], topic: l['topic'] }) as Mod | null)
    .filter((x): x is Mod => x !== null);
  // What the carrier took (its inbox log), for a seat that runs no page: each once.
  const t = nowS(), have = new Set(items.map((x) => `${x['dir']}:${x['id']}`));
  try {
    for (const m of dc(c).history({ since: age === null ? 0 : t - age }).messages) {
      const it = mi.itemOf(m) as Mod | null;
      if (it && !have.has(`${it['dir']}:${it['id']}`)) { items.push(it); have.add(`${it['dir']}:${it['id']}`); }
    }
  } catch {}
  return sy.joinItems(items, { age, now: t }) as Mod[];
}
async function seatRecords(c: unknown, op: string, msgs: DevMsg[], o: { full?: boolean; said?: (s: string) => void; fx?: SeatEffects } = {}): Promise<{ took: number; sent: number; states: number; refused: number }> {
  const said = o.said ?? note, l = readList(op), here = hereOf(op), none = { took: 0, sent: 0, states: 0, refused: 0 };
  if (l?.seat && here?.did !== l.seat.holder) return none;
  const paired = new Set(dc(c).contacts().contacts.filter((x) => !x.revoked).map((x) => x.did));
  const dv = await contactModule<Dev>('device'), targets = (l ? dv.standbysOf(l, { here: here?.did, paired }) : []) as Entry[];
  // Mirroring (multi-device M2): every live paired standby but those marked mirror: false (keep devices are no standbys).
  syncMirror(c, targets.filter((d) => (d as Entry & { mirror?: boolean }).mirror !== false).map((d) => d.did));
  const mk = l ? await marketSide(c, op) : null;
  if (!targets.length) {
    // No standby to tell: the market's section still folded (the copy and a later seat read it) and taken here (a restored seat).
    if (mk) { const sy = await contactModule<Sync>('sync'), me = did(load(op).genesis), f = withRecords(sy, op, me, (st) => foldMarket(sy, st, mk, { by: here?.did ?? me, now: nowS(), order: l!.devices.map((d) => d.did), said })); f.after(); }
    return none;
  }
  const sy = await contactModule<Sync>('sync'), me = did(load(op).genesis), by = here?.did ?? me, order = l!.devices.map((d) => d.did), t = nowS();
  const proj = await projectionOf(c, op, l, sy);
  let market: { won: Mod[]; after(): void } = { won: [], after: () => {} };
  let took = 0, refused = 0;
  const fromDevices: Mod[] = [];
  const plan = withRecords(sy, op, me, (st) => {
    sy.prune(st, t);
    const changed: Mod[] = [], acks = new Set<string>(), asks = new Map<string, number>();
    for (const m of msgs) {
      try {
        if (m.content.typ === 'sync') {
          const w = sy.seatTake(st, m.content, { from: m.from, order, now: t }) as Mod[] & { refused: { k: string; check: string }[] };
          changed.push(...w); fromDevices.push(...w); took += w.length; acks.add(m.from);
          for (const r of w.refused) { refused++; said(`device: records from ${nameOf(l!, m.from)}: ${r.k} refused (${r.check}): ${r.check === 'sync_stale' ? 'older than a deletion no longer kept' : 'agents, groups and the relay change at the seat only'}`); }
        }
        else asks.set(m.from, Math.min(asks.get(m.from) ?? Infinity, sy.seatAsk(st, m.content, { from: m.from }) as number));
      } catch (e) { said(`device: records from ${nameOf(l!, m.from)}: ${(e as Error).message}`); }
    }
    changed.push(...(sy.fold(st, proj, { by, now: t, order }) as Mod[]));
    market = foldMarket(sy, st, mk, { by, now: t, order, said });
    changed.push(...market.won);
    const fwd = changed.length ? sy.forward(st, changed) as { messages: Mod[] } : null;
    return targets.map((d) => ({
      d,
      msgs: fwd ? fwd.messages.map((p) => sy.forwardFor(st, p, d.did) as object) : acks.has(d.did) ? [sy.ackFor(st, d.did) as object] : [],
      // The topics' records only to a device that said it knows topics (sync.mjs topicsOnly).
      state: o.full ? sy.stateBody(st, 0, d.did) as { seq: number; since: number } : asks.has(d.did) ? sy.stateBody(st, asks.get(d.did), d.did) as { seq: number; since: number } : null,
    })).map((x) => ({ ...x, pics: x.state ? sy.pictureSyncs(st, x.state.since, x.d.did) as object[] : [] }));
  });
  market.after();
  let sent = 0, states = 0;
  const mi = await contactModule<Mod>('mirror'), joined = plan.some((p) => p.state?.since === 0 && !o.full) ? joinItems(c, op, sy, mi) : [];
  for (const p of plan) {
    try {
      for (const m of p.msgs) { await sendDevice(c, p.d.did, m); sent++; }
      if (p.state) { await sendState(c, sy, p.d.did, p.state); states++; }
      // The pictures since (never in a state): to a device that said pictures: 1, after it (sync.mjs pictureSyncs).
      for (const m of p.pics) { await sendDevice(c, p.d.did, m); sent++; }
      // A device that asked for everything (a new one): the history of the restore age, as mirrors (its own seq, from 1).
      if (p.state?.since === 0 && !o.full && joined.length && (p.d as Entry & { mirror?: boolean }).mirror !== false) for (const m of mi.mirrorMessages(joined, 0) as object[]) await sendDevice(c, p.d.did, m);
    } catch (e) { said(`records to ${p.d.name}: not sent (${(e as Error).message}); it asks again after the gap`); }
  }
  // A standby's edits written back into this seat's own files (an edit on a standby lands in the seat's page too).
  if (fromDevices.length) {
    const wb = sy.writeBack(fromDevices, { self: by }) as WriteBack;
    if (wb.contacts.length || Object.keys(wb.tags).length || Object.keys(wb.reads).length || Object.keys(wb.settings).length || Object.keys(wb.pinned ?? {}).length || Object.keys(wb.pins ?? {}).length || Object.keys(wb.pictures ?? {}).length) {
      try { await (o.fx ?? fileEffects(op, c)).back(wb); } catch (e) { said(`records: not written back (${(e as Error).message})`); }
    }
  }
  return { took, sent, states, refused };
}

/** The device takes a sync or a state from its operator (the seat) into its records; a gap: a state-ask since the last seq taken. */
async function takeRecords(c: unknown, file: string, opDid: string, x: Record<string, unknown>, items: FileItem[], out: Handled, t: number): Promise<void> {
  const sy = await contactModule<Sync>('sync'), self = did(load(file).genesis), order = readList(file)?.devices.map((d) => d.did) ?? [];
  if (x['typ'] === 'sync') {
    const r = withRecords(sy, file, opDid, (st) => sy.takeSync(st, x, { order, now: t }) as { won: unknown[]; gap: number | null });
    out.records = (out.records ?? 0) + r.won.length;
    if (r.gap !== null) { await sendDevice(c, opDid, sy.stateAsk(r.gap)); out.asked = r.gap; }
    return;
  }
  sy.readState(x);
  let bytes: Uint8Array;
  if (typeof x['data'] === 'string') bytes = sy.inlineBytes(x) as Uint8Array;
  else {
    const sha = x['sha256'] as string, it = items.find((m) => m?.type === 'file' && m.sha256 === sha && m.from === opDid);
    const path = it?.path ?? findReceived(file, sha);
    if (!path) refuse('sync_state', 'its file has not come (yet): device sync --identity again later');
    bytes = sy.checkBytes(x, new Uint8Array(readFileSync(path!))) as Uint8Array;
    rmSync(path!, { force: true });
    if (it) (out.used ??= []).push(it);
  }
  const body = await sy.openState(x, bytes);
  const n = withRecords(sy, file, opDid, (st) => sy.takeState(st, body, { order, now: t, by: self }) as number);
  out.records = (out.records ?? 0) + n;
  out.state = x['seq'] as number;
}

/** The device sends its record edits not yet acked (syncs) and, fresh or full, asks for every record. → { sent, asked }. */
// explicit: `device sync` on a node, which says it again whatever it said before (its list may be stale: a seat it never heard of).
async function devicePush(c: unknown, file: string, full: boolean, explicit = false): Promise<{ sent: number; asked: boolean }> {
  const o = operatorOf(c, file);
  if (!o) return { sent: 0, asked: false };
  const sy = await contactModule<Sync>('sync'), self = did(load(file).genesis);
  // A cluster node says once to each seat that it takes a list carrying failover (failover: 1 in a sync; an empty one if it has
  // no edit): the seat turns failover on only once every live node said so (an older node refused such a list and stayed on a
  // stale seat for good).
  // Every sync of a cluster node says it (as topics: 1 does); an empty one goes once per seat epoch it knows, and at each `device sync`.
  const l = readList(file), node = !!l?.cluster && !!l.seat && l.seat.holder !== self, tell = node && (explicit || readSeatLocal(file).caps !== l!.seat!.epoch);
  const { msgs, ask } = withRecords(sy, file, o.did, (st) => {
    let ms = sy.outgoing(st, { by: self }) as Mod[];
    if (node) ms = ms.map((m) => ({ ...m, failover: 1 }));
    if (tell && !ms.length) ms = [{ v: 'sigelo-device/1', typ: 'sync', seq: st.seq ?? 0, ack: st.peer ?? 0, records: [], failover: 1 }];
    return { msgs: ms as object[], ask: full || (st.peer === 0 && Object.keys(st.records).length === 0) };
  });
  let sent = 0;
  for (const m of msgs) { await sendDevice(c, o.did, m); sent += (m as { records: unknown[] }).records.length; }
  if (tell && msgs.length) writeSeatLocal(file, (x) => { x.caps = l!.seat!.epoch; });
  if (ask) await sendDevice(c, o.did, sy.stateAsk(0));
  return { sent, asked: ask };
}

// ---------------------------------------------------------------- mirroring and replies (multi-device M2, apps/contact/mirror.mjs, standby.mjs)

interface WriteBack { contacts: { did: string; name?: string; tier?: string }[]; tags: Record<string, string[] | null>; reads: Record<string, number>; settings: Record<string, unknown>; pinned?: Record<string, number | null>; pins?: Record<string, unknown[] | null>; pictures?: { me?: { type: string; data: string } | null } }
/** Where a seat's device round puts what it changed beyond records: a running page (its applyBack, fileLines), else the files. */
export interface SeatEffects {
  back(wb: WriteBack): Promise<void> | void; lines(l: Record<string, unknown>[]): Promise<void> | void;
  // A standby's Saved message, kept by the page that runs here (page.mjs savedFrom); without one, lines and the mirror do it.
  saved?(x: { rid: string; content: string; label: string; via: string }): Promise<{ status: string; id?: string; check?: string }> | { status: string; id?: string; check?: string };
}
type Line = Record<string, unknown>;
/** An identity's page history beside it (x.json → x.history.jsonl, 0600, a JSON line each). */
const historyPath = (file: string): string => file.replace(/\.json$/, '') + '.history.jsonl';
/**
 * Lines appended to an identity's page history, numbered after its last (no page runs on it: a page holds its own):
 * lines, or a function of what is there ({ mids, ids }: the mirrored Items and my out messages) → lines; a mirrored
 * one there already is skipped. → how many went in.
 */
function appendHistory(file: string, lines: Line[] | ((seen: { mids: Set<string>; ids: Set<string> }) => Line[])): number {
  const f = historyPath(file);
  return withLock(f, () => {
    let text = '';
    try { text = readFileSync(f, 'utf8'); } catch {}
    let n = 0;
    const mids = new Set<string>(), ids = new Set<string>();
    for (const l of text.split('\n')) {
      if (!l) continue;
      try { const r = JSON.parse(l) as Line; n = Math.max(n, Number(r['n']) || 0); if (typeof r['mid'] === 'string') mids.add(r['mid']); if ((r['kind'] === 'out' || (r['kind'] === 'group' && r['dir'] === 'out')) && typeof r['id'] === 'string') ids.add(r['id']); } catch {}
    }
    let out = '', added = 0;
    for (const l of typeof lines === 'function' ? lines({ mids, ids }) : lines) {
      if (l['kind'] !== 'status' && typeof l['mid'] === 'string' && mids.has(l['mid'])) continue;
      if (typeof l['mid'] === 'string') mids.add(l['mid']);
      out += JSON.stringify({ n: ++n, at: nowS(), ...l }) + '\n';
      added++;
    }
    if (out) appendFileSync(f, out, { mode: 0o600 });
    return added;
  });
}
/** A seat's effects with no page running: names and tiers into the contact store, tags, read marks (the seen receipt sent) and settings into the page's data file, lines into its history. */
function fileEffects(op: string, c: unknown): SeatEffects {
  return {
    back: async (wb) => {
      for (const x of wb.contacts) {
        try {
          const ct = dc(c).contacts().contacts.find((y) => y.did === x.did && !y.revoked);
          if (!ct) continue;
          if (x.name && x.name !== ct.name) dc(c).rename(ct.did, x.name);
          if (x.tier && x.tier !== ct.tier) dc(c).setTier(ct.did, x.tier);
        } catch (e) { note(`records: ${x.did}: ${(e as Error).message}`); }
      }
      const uiFile = op.replace(/\.json$/, '') + '.ui.json', receipts: [string, number][] = [];
      const sy = wb.pictures?.me !== undefined ? await contactModule<Sync>('sync') : null;
      withLock(uiFile, () => {
        let d: Mod = {};
        try { d = JSON.parse(readFileSync(uiFile, 'utf8')) as Mod; } catch {}
        for (const k of ['tags', 'read_at', 'settings', 'pinned', 'pins']) d[k] ??= {};
        // Pins edited on a standby (sync.mjs writeBack): the chat's mark, its pinned messages; null: gone.
        for (const [x, at] of Object.entries(wb.pinned ?? {})) { if (at === null) delete d['pinned'][x]; else d['pinned'][x] = at; }
        for (const [x, l] of Object.entries(wb.pins ?? {})) { if (!l?.length) delete d['pins'][x]; else d['pins'][x] = l; }
        for (const [x, tags] of Object.entries(wb.tags)) { if (tags?.length) d['tags'][x] = tags; else delete d['tags'][x]; }
        for (const [k, v] of Object.entries(wb.settings)) { if (v === null) delete d['settings'][k]; else d['settings'][k] = v; }
        for (const [x, upto] of Object.entries(wb.reads)) if (upto > (d['read_at'][x] ?? 0)) { d['read_at'][x] = upto; if (d['settings']['seen'] !== false) receipts.push([x, upto]); }
        // My picture set on a standby (sync.mjs writeBack pictures.me; null: removed): its file and its entry, as page.mjs keeps
        // them; the page sends it to my contacts when it next runs here (its start: picturesDue).
        const pm = wb.pictures?.me;
        if (pm !== undefined) {
          const dir = op.replace(/\.json$/, '') + '.pictures', f = join(dir, 'me');
          d['pics'] ??= {};
          if (pm === null) { rmSync(f, { force: true }); delete d['pics']['me']; }
          else if ((pm.type === 'image/jpeg' || pm.type === 'image/webp') && typeof pm.data === 'string') {
            const bytes = Buffer.from(pm.data, 'base64');
            if (bytes.length >= 1 && bytes.length <= 64 * 1024) {
              writePrivate(f, new Uint8Array(bytes));
              d['pics']['me'] = { type: pm.type, rev: sy!.pictureRev(pm.data, bytes.length), at: nowS() };
            }
          }
        }
        writePrivate(uiFile, JSON.stringify(d));
      });
      // A topic's read mark (did#id, design/topics.md §2): its receipt names the topic, only to an app that knows topics.
      for (const [x, upto] of receipts) {
        const [to, topic] = x.split('#');
        try {
          if (!topic) await dc(c).seen(to!, upto);
          else if ((dc(c).contacts().contacts.find((y) => y.did === to) as { topic_peer?: boolean } | undefined)?.topic_peer === true) await (dc(c).seen as (d: string, n: number, o: object) => Promise<unknown>)(to!, upto, { fold: true, topics: true, topic });
        } catch {}
      }
    },
    lines: (ls) => { appendHistory(op, ls); },
  };
}
/** The carrier mirrors to exactly these devices (set only when it changed: a state write). */
function syncMirror(c: unknown, dids: string[]): void {
  const car = dc(c);
  if (typeof car.mirrorTo !== 'function') return;
  if (car.mirrorTo().join() !== [...new Set(dids)].sort().join()) car.setMirror(dids);
}
/** What the operator's carrier state here took as the seat and has not passed on (carrier.mjs mirrorPendingOf). */
async function pendingOf(op: string): Promise<unknown[]> {
  try {
    const { lib } = await libs(), l = lib as unknown as { pathsFor(f: string): { state: string }; mirrorPendingOf(st: unknown): unknown[] };
    return l.mirrorPendingOf(JSON.parse(readFileSync(l.pathsFor(op).state, 'utf8')));
  } catch { return []; }
}
/** The seat: a standby's send (it goes as you, the answer `sent`, the out message mirrored), fetch (a file's bytes) or handover (an old seat's Items). */
async function seatAct(c: unknown, op: string, d: Entry, x: Mod, fx: SeatEffects, said: (s: string) => void): Promise<void> {
  const mi = await contactModule<Mod>('mirror'), l = readList(op), here = hereOf(op);
  if (l?.seat && here?.did !== l.seat.holder) refuse('seat_elsewhere', `${x['typ']} from ${d.name}, but this machine does not hold the seat`);
  if (x['typ'] === 'send') {
    const answer = (rid: string, status: string, o: { id?: string; check?: string; topic?: string } = {}): Promise<void> => sendDevice(c, d.did, mi.sentMessage({ rid, status, ...o }));
    let m: Mod;
    try { m = mi.readSend(x); } catch (e) {
      if (typeof x['rid'] === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(x['rid'])) await answer(x['rid'], 'refused', { check: (e as { check?: string }).check ?? 'send_message' });
      throw e;
    }
    // Saved messages (the chat with yourself, page.mjs savedFrom): kept as mine and mirrored to every standby, never sent.
    if (m['to'] === did(load(op).genesis)) {
      const text = m['content'], good = m['topic'] === undefined && typeof text === 'string' && text.trim() !== '';
      const id = `s${randomBytes(8).toString('hex')}`, at = nowS(), label = (m['label'] ?? '') as string;
      if (good && fx.saved) { const r = await fx.saved({ rid: m['rid'] as string, content: text, label, via: d.name }); await answer(m['rid'], r.status, { ...(r.id !== undefined && { id: r.id }), ...(r.check !== undefined && { check: r.check }) }); }
      else if (good) {
        await fx.lines([{ kind: 'out', did: m['to'], id, text, label, status: 'sent', via: d.name }]);
        try { dc(c).mirrorItems([{ id, dir: 'out', contact: m['to'], label, iat: at, at, content: text, rid: m['rid'] }]); } catch {}
        await answer(m['rid'], 'sent', { id });
      } else await answer(m['rid'], 'refused', { check: m['topic'] === undefined ? 'send_message' : 'topic' });
      said(`a Saved message kept for ${d.name}`);
      return;
    }
    const devices = new Set(l?.devices.map((e) => e.did) ?? []), ct = dc(c).contacts().contacts.find((y) => !y.revoked && y.did === m['to'] && !devices.has(y.did));
    if (!ct) { await answer(m['rid'], 'refused', { check: 'not_contact' }); refuse('not_contact', `${d.name} sends to ${m['to']}, not a contact of yours`); }
    // In a topic (design/topics.md §2): one open in the page's data here, the label's suffix to an app that knows topics.
    const tp = typeof m['topic'] === 'string' ? { topic: m['topic'] as string } : null;
    let label = (m['label'] ?? '') as string;
    if (tp) {
      let t: Mod | undefined;
      try { t = (JSON.parse(readFileSync(op.replace(/\.json$/, '') + '.ui.json', 'utf8')) as Mod)['topics']?.[ct!.did]?.[tp.topic]; } catch {}
      if (t?.['state'] !== 'open') { const check = t?.['state'] === 'closed' ? 'topic_closed' : 'topic'; await answer(m['rid'], 'refused', { check, ...tp }); refuse(check, `${d.name} sends in topic ${tp.topic}, not open here`); }
      if ((ct as { topic_peer?: boolean }).topic_peer === true) label = `${label}#${tp.topic}`;
    }
    let r: { status: string; id?: string; code?: string };
    try { r = await dc(c).send(ct!.did, m['content'], { label, rid: m['rid'] }); } catch (e) {
      r = /queued/.test((e as Error).message) ? { status: 'queued' } : { status: 'refused', code: (e as { check?: string }).check ?? 'send' };
    }
    const status = r.status === 'sent' || r.status === 'queued' ? r.status : 'refused';
    await answer(m['rid'], status, { ...(r.id !== undefined && { id: r.id }), ...(r.code !== undefined && { check: r.code }), ...tp });
    await fx.lines([{ kind: 'out', did: ct!.did, id: r.id ?? null, text: m['content'], label: m['label'] ?? '', status, ...(r.code !== undefined && { code: r.code }), via: d.name, ...tp }]);
    said(`a message to ${ct!.name} sent as you for ${d.name} (${status})`);
    return;
  }
  if (x['typ'] === 'fetch') {
    const m = mi.readFetch(x), it = dc(c).history().messages.find((y) => y['type'] === 'file' && y['id'] === m['file'] && typeof y['path'] === 'string');
    if (!it || !existsSync(it['path'] as string)) refuse('file_unknown', `${d.name} asks for a file that is not here (${m['file']})`);
    await dc(c).sendFile(d.did, { bytes: new Uint8Array(readFileSync(it!['path'] as string)), name: String(it!['name'] ?? 'file') });
    said(`${String(it!['name'])} sent to ${d.name} (it asked)`);
    return;
  }
  if (d.rank !== 'full') refuse('device_seat', `a handover from ${d.name}, not a FULL device: ignored`);
  const m = mi.readHandover(x), SB = await contactModule<Mod>('standby'), names = new Map(dc(c).contacts().contacts.map((y) => [y.did, y.name]));
  if ((m['items'] as unknown[]).length) {
    await fx.lines((m['items'] as Mod[]).map((it) => SB.itemRecord(it, names.get(it['contact']) ?? null) as Line));
    dc(c).mirrorItems(m['items']);
    said(`${d.name} handed over ${(m['items'] as unknown[]).length} message(s) it took as the seat`);
  }
  // Its sessions (multi-device M3, the lossless take): opened with K, kept apart; what waits here for them opens now.
  if (typeof m['snapshot'] === 'string') {
    const r = mergeSessions(c, op, await contactModule<Dev>('device'), new Uint8Array(Buffer.from(m['snapshot'] as string, 'base64')));
    said(`${d.name} handed over its sessions: ${r.opened} message(s) held here opened${r.held ? `, ${r.held} still held` : ''}`);
  } else if (typeof m['snapshot_sha256'] === 'string') {
    // As a file sent before the message: here now, or at a later round.
    const r = await handoverFiles(c, op, await contactModule<Dev>('device'), m['snapshot_sha256'] as string);
    said(r.took ? `${d.name} handed over its sessions: ${r.opened} message(s) held here opened` : `${d.name} handed over its sessions as a file, not here yet: taken at a later round`);
  }
}
/** The device: a mirror into its history (once each; a send of mine the seat made marks my message sent), a sent answer as my message's status. */
async function takeMirror(file: string, opDid: string, x: Mod, out: Handled): Promise<void> {
  const mi = await contactModule<Mod>('mirror'), SB = await contactModule<Mod>('standby'), sy = await contactModule<Sync>('sync');
  if (x['typ'] === 'sent') {
    const s = mi.readSent(x);
    appendHistory(file, [{ kind: 'status', id: s['rid'], status: s['status'], code: s['check'] ?? null, ...(typeof s['id'] === 'string' && { mid: s['id'] }) }]);
    out.answered = (out.answered ?? 0) + 1;
    return;
  }
  const m = mi.readMirror(x), st = readRecords(sy, file, opDid) as { records: Record<string, { del?: boolean; val: Mod | null }> };
  const names = new Map(Object.entries(st.records).filter(([k, r]) => k.startsWith('contact/') && r.del !== true && r.val).map(([k, r]) => [k.slice(8), r.val!['name']]));
  out.mirrored = (out.mirrored ?? 0) + appendHistory(file, ({ ids }) => (m['items'] as Mod[]).map((it) => (it['rid'] !== undefined && ids.has(it['rid'])
    ? { kind: 'status', id: it['rid'], status: 'sent', mid: it['id'] } : SB.itemRecord(it, names.get(it['contact']) ?? null) as Line)));
}
// ---------------------------------------------------------------- home groups through the seat (agent seats, GROUPS.md "On a standby node")

/** A home group's history entry as a mirrored Item: its text, the author's name (and a file's name and size) in the content. */
function groupItem(gid: string, m: Mod, rid?: string): Mod {
  const text = m['typ'] === 'poll' ? String((m['poll'] as Mod | undefined)?.['question'] ?? '') : typeof m['text'] === 'string' ? m['text'] : '';
  const f = m['file'] as Mod | undefined;
  return { id: m['mid'], dir: m['mine'] === true ? 'out' : 'in', contact: m['from'], group: gid, label: '', iat: Number(m['iat']) || nowS(), at: nowS(),
    content: { text, name: typeof m['name'] === 'string' ? m['name'] : null, ...(typeof m['seq'] === 'number' && { seq: m['seq'] }), ...(f && { file: { name: String(f['name'] ?? 'file'), size: Number(f['size']) || 0 } }) },
    ...(rid !== undefined && m['mine'] === true && { rid }) };
}
/** Where the parts of a standby's file post wait at the seat until all came: <op>.group-parts/<rid>/<part>. */
const groupPartsDir = (op: string): string => op.replace(/\.json$/, '') + '.group-parts';
const GROUP_PARTS_OPEN = 8, GROUP_PARTS_DAYS = 1;
/** A file post's part kept; → the whole file once every part is here (its sha256 checked), else null. */
function groupPart(op: string, m: Mod): Uint8Array | null {
  const root = groupPartsDir(op), dir = join(root, m['rid'] as string), t = Date.now();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // Parts of posts that never completed: gone after a day; at most GROUP_PARTS_OPEN posts in parts at once.
  for (const x of readdirSync(root)) { try { if (t - statSync(join(root, x)).mtimeMs > GROUP_PARTS_DAYS * 86_400_000) rmSync(join(root, x), { recursive: true, force: true }); } catch {} }
  if (!existsSync(dir) && readdirSync(root).length >= GROUP_PARTS_OPEN) refuse('group_parts', `${GROUP_PARTS_OPEN} file posts are coming in parts already: this one later`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const meta = JSON.stringify(m['file']);
  if (existsSync(join(dir, 'file.json')) && readFileSync(join(dir, 'file.json'), 'utf8') !== meta) refuse('group_parts', 'a part of another file under the same request id');
  writePrivate(join(dir, 'file.json'), meta);
  writePrivate(join(dir, String(m['part'])), Buffer.from(m['data'] as string, 'base64url'));
  const n = m['parts'] as number, have = Array.from({ length: n }, (_, i) => existsSync(join(dir, String(i))));
  if (have.includes(false)) return null;
  const bytes = new Uint8Array(Buffer.concat(have.map((_, i) => readFileSync(join(dir, String(i))))));
  rmSync(dir, { recursive: true, force: true });
  const f = m['file'] as Mod;
  if (bytes.length !== f['size'] || createHash('sha256').update(bytes).digest('hex') !== f['sha256']) refuse('group_file', `the parts of ${String(f['name'])} do not make the file their sha256 names`);
  return bytes;
}
/** The seat: a standby's post in a home group (group-send), posted as you; answered `sent` (id: its mid) or refused, mirrored back. */
async function seatGroup(c: unknown, op: string, d: Entry, x: Mod, said: (s: string) => void): Promise<void> {
  const mi = await contactModule<Mod>('mirror'), H = await contactModule<Mod>('group2'), file = H['groups2Path'](op) as string;
  let m: Mod;
  try { m = mi.readGroupSend(x); } catch (e) {
    if (typeof x['rid'] === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(x['rid'])) await sendDevice(c, d.did, mi.sentMessage({ rid: x['rid'], status: 'refused', check: (e as { check?: string }).check ?? 'group_send' }));
    throw e;
  }
  const rid = m['rid'] as string, answer = (status: string, o: { id?: string; check?: string } = {}): Promise<void> => sendDevice(c, d.did, mi.sentMessage({ rid, status, ...o }));
  let r: Mod;
  try {
    if (!existsSync(file) || !H['has']({ carrier: null, file, group: m['group'] })) refuse('group_unknown', `${d.name} posts in a group that is not a home group of yours here (${String(m['group'])})`);
    if (m['file'] !== undefined) {
      const bytes = groupPart(op, m);
      if (bytes === null) return;
      const f = m['file'] as Mod;
      r = await H['sendFile']({ carrier: c, file, group: m['group'], name: f['name'], type: f['type'], bytes, ...(m['text'] !== undefined && m['text'].trim() !== '' && { text: m['text'] }), ...(m['re'] !== undefined && { re: m['re'] }) }) as Mod;
    } else r = await H['send']({ carrier: c, file, group: m['group'], text: m['text'], ...(m['re'] !== undefined && { re: m['re'] }), mentions: m['mentions'] ?? [] }) as Mod;
  } catch (e) {
    const check = (e as { check?: string; code?: string }).check ?? (e as { code?: string }).code ?? 'group_send';
    await answer('refused', { check: String(check).slice(0, 64) });
    said(`a post in a home group for ${d.name}: refused (${(e as Error).message})`);
    return;
  }
  await answer('sent', { ...(typeof r['mid'] === 'string' && { id: r['mid'] }) });
  // Mirrored at once, its rid with it (the standby files it as its own post); the round's mirror finds it again and skips it there.
  try {
    const sh = H['show']({ carrier: c, file, group: m['group'] }) as { group: { gid: string; name: string }; messages: Mod[] }, it = sh.messages.find((y) => y['mid'] === r['mid']);
    if (it) dc(c).mirrorItems([mi.checkItem(groupItem(sh.group.gid, it, rid))]);
    said(`a post in home group ${sh.group.name} sent as you for ${d.name}`);
  } catch { said(`a post in a home group sent as you for ${d.name}`); }
}
/** The seat: every home group's entries since the last round to the standbys (the first look only marks where they start). → how many. */
async function mirrorHomeGroups(c: unknown, op: string): Promise<number> {
  const car = dc(c);
  if (typeof car.mirrorTo !== 'function' || car.mirrorTo().length === 0) return 0;
  const H = await contactModule<Mod>('group2'), mi = await contactModule<Mod>('mirror'), file = H['groups2Path'](op) as string;
  if (!existsSync(file)) return 0;
  const was = readSeatLocal(op).hmirror ?? {}, next: Record<string, number> = {}, items: Mod[] = [];
  for (const g of H['list']({ carrier: c, file }) as { gid: string; status: string }[]) {
    if (g.status !== 'member') { if (was[g.gid] !== undefined) next[g.gid] = was[g.gid]!; continue; }
    let msgs: Mod[] = [];
    try { msgs = (H['show']({ carrier: c, file, group: g.gid }) as { messages: Mod[] }).messages; } catch { continue; }
    const top = msgs.reduce((n, y) => Math.max(n, Number(y['seq']) || 0), 0);
    next[g.gid] = Math.max(top, was[g.gid] ?? 0);
    if (was[g.gid] === undefined) continue;
    for (const y of msgs) if ((Number(y['seq']) || 0) > was[g.gid]! && y['deleted'] !== true && ['msg', 'poll'].includes(String(y['typ'] ?? 'msg'))) { try { items.push(mi.checkItem(groupItem(g.gid, y))); } catch {} }
  }
  if (items.length) car.mirrorItems(items);
  if (JSON.stringify(next) !== JSON.stringify(was)) writeSeatLocal(op, (x) => { x.hmirror = next; });
  return items.length;
}
/** A device's contact among its records, by name or original DID. */
function recordContact(st: { records: Record<string, { del?: boolean; val: Mod | null }> }, who: string): { did: string; name: string; val: Mod } {
  for (const [k, r] of Object.entries(st.records)) {
    if (!k.startsWith('contact/') || r.del === true || !r.val) continue;
    if (k.slice(8) === who || r.val['name'] === who) return { did: k.slice(8), name: String(r.val['name'] ?? k.slice(8)), val: r.val };
  }
  return refuse('not_contact', `${JSON.stringify(who)} is not among this device's contacts (its records): device sync --identity first`);
}
const deviceFile = (f: Map<string, string>, verb: string): string => {
  const id = f.get('--identity');
  if (id === undefined) throw usageError(`device ${verb}: --identity <device file> (this verb runs on a device)`);
  const file = resolve(id);
  if (!existsSync(file)) throw usageError(`device ${verb}: no identity at ${file}`);
  if (existsSync(keeperPath(file))) throw usageError(`device ${verb}: ${file} is your identity, not a device's: on the seat, use send`);
  return file;
};
/** The seat as this device's list names it: its device name and the list's DIDs (for the merge's ties). */
export function seatOfList(file: string): { name: string; order: string[]; operator: string } | null {
  const l = readList(file);
  return l?.seat ? { name: nameOf(l, l.seat.holder), order: l.devices.map((d) => d.did), operator: l.operator } : null;
}
/** device send --identity <file> --to <contact> --text <t>: a message through the seat (it sends it as you). */
async function deviceSend(f: Map<string, string>): Promise<number> {
  const file = deviceFile(f, 'send'), to = f.get('--to'), text = f.get('--text'), wait = seconds(f.get('--wait'), 0);
  if (!to || text === undefined || text.trim() === '') throw usageError('device send: --to <contact> --text <message>');
  holderFor(file, 'device send');
  const mi = await contactModule<Mod>('mirror'), sy = await contactModule<Sync>('sync'), seatL = seatOfList(file);
  let res: Mod = {};
  const h = await receive(file, wait, (x) => (x.answered ?? 0) > 0, async (c) => {
    const o = operatorOf(c, file) ?? refuse('device_from', 'this device has no operator paired: device sync --identity first');
    const ct = recordContact(readRecords(sy, file, o.did) as never, to), rid = mi.rid() as string;
    let status = 'waiting';
    try { await sendDevice(c, o.did, mi.sendMessage({ rid, to: ct.did, content: text })); } catch (e) { if (!/queued/.test((e as Error).message)) throw e; status = 'queued'; }
    appendHistory(file, [{ kind: 'out', did: ct.did, name: ct.name, id: rid, text, label: '', status: 'waiting' }]);
    res = { rid, to: ct.did, name: ct.name, status };
  });
  say(h);
  if (res['rid'] === undefined) return 1;
  const answered = h.answered ? 'answered' : 'waiting';
  if (!h.answered) note(`waiting for ${seatL?.name ?? 'the seat'}: it sends it as you when it reads its inbox`);
  out({ ...res, seat: seatL?.name ?? null, state: answered });
  return 0;
}
/** device edit --identity <file> --contact <c> (--name <n> | --tier <t> | --tag <a,b> | --read <unix s>) | --agent <i> …: an edit of this device's records, sent to the seat. */
async function deviceEditVerb(f: Map<string, string>): Promise<number> {
  const file = deviceFile(f, 'edit'), sy = await contactModule<Sync>('sync'), l = readList(file);
  if (!l) refuse('device_list', 'this device has no list yet: device sync --identity first');
  const self = did(load(file).genesis), order = l!.devices.map((d) => d.did), t = nowS();
  let k: string, val: Mod | null;
  if (f.has('--agent')) { k = `agent/${f.get('--agent')}`; val = { name: f.get('--name') ?? null }; }
  else {
    const who = f.get('--contact') ?? (() => { throw usageError('device edit: --contact <name or DID> and one of --name, --tier, --tag, --read'); })();
    const ct = recordContact(readRecords(sy, file, l!.operator) as never, who);
    if (f.has('--name')) { k = `contact/${ct.did}`; val = { ...ct.val, name: f.get('--name') }; }
    else if (f.has('--tier')) { k = `contact/${ct.did}`; val = { ...ct.val, tier: f.get('--tier') }; }
    else if (f.has('--tag')) { const tags = f.get('--tag')!.split(',').map((x) => x.trim()).filter(Boolean); k = `tag/${ct.did}`; val = tags.length ? { tags } : null; }
    else if (f.has('--read')) { const n = Number(f.get('--read')); if (!Number.isSafeInteger(n) || n < 0) throw usageError('device edit --read: unix seconds'); k = `read/${ct.did}`; val = { upto: n }; }
    else throw usageError('device edit: one of --name, --tier, --tag, --read');
  }
  holderFor(file, 'device edit');
  const rec = withRecords(sy, file, l!.operator, (st) => sy.deviceEdit(st, k, val, { by: self, now: t, order }));
  let pushed = { sent: 0, asked: false };
  const h = await receive(file, 0, false, async (c) => { pushed = await devicePush(c, file, false); });
  say(h);
  if (h.offline !== undefined) note(`offline: ${h.offline}: the edit is kept and goes at the next device sync`);
  out({ k, edited: rec !== null, sent: pushed.sent });
  return 0;
}

// ---------------------------------------------------------------- device seat …

async function seat(args: string[]): Promise<number> {
  const sub = args[0] === undefined || args[0].startsWith('--') ? 'status' : args[0], rest = sub === args[0] ? args.slice(1) : args;
  const dev = await contactModule<Dev>('device');
  if (sub === 'status') {
    const f = flags(rest, ['--identity'], ['--json', '--operator']), op = principalOf(f.get('--identity'), 'device seat');
    const l = readList(op), here = hereOf(op), loc = readSeatLocal(op);
    const r = { seat: l?.seat ? { holder: nameOf(l, l.seat.holder), did: l.seat.holder, epoch: l.seat.epoch, since: l.seat.iat } : null, here: here?.name ?? null, holds: !!l?.seat && here?.did === l.seat.holder, snapshot: existsSync(snapPath(op)) ? loc.held ?? null : null };
    // The three keys every seat verb prints (DEVICES.md "Seat verbs, for scripts"): holder, epoch, holds.
    Object.assign(r, { holder: r.seat?.holder ?? null, epoch: r.seat?.epoch ?? null });
    out(r);
    if (!r.seat) note('no seat yet: on the machine that logs in as you, sigelo-agent device seat init --name <its name>');
    else note(r.holds ? `this machine (${r.here}) holds the seat, epoch ${r.seat.epoch}` : `the seat is with ${r.seat.holder} (epoch ${r.seat.epoch}); this machine is ${r.here ?? 'no device of your list'}`);
    return 0;
  }
  if (sub === 'init') return await seatInit(flags(rest, ['--name', '--identity', '--failover'], ['--operator']), dev);
  if (sub === 'give') {
    const name = rest[0] !== undefined && !rest[0].startsWith('--') ? rest[0] : undefined;
    if (name === undefined) throw usageError('device seat give <name>: which device (device list names them)');
    return await seatGive(name, flags(rest.slice(1), ['--identity'], ['--with-history', '--operator']), dev);
  }
  if (sub === 'take') {
    const f = flags(rest, ['--identity', '--wait'], ['--force', '--again', '--operator']);
    if (f.has('--again') && !f.has('--force')) throw usageError('device seat take --again: the second confirm of --force (the seat seen within the hour)');
    return await seatTake(f, dev);
  }
  throw usageError(`device seat: ${JSON.stringify(sub)} is not a verb (status, init, give, take)`);
}

async function seatInit(f: Map<string, string>, dev: Dev): Promise<number> {
  const op = principalOf(f.get('--identity'), 'device seat init'), name = f.get('--name');
  if (name === undefined) throw usageError('device seat init --name <name>: this machine\'s name among your devices');
  try { dev.checkName(name); } catch (e) { throw usageError(`device seat init --name: ${(e as Error).message.replace(/^device_name: /, '')}`); }
  // --failover <minutes> (a cluster worker only): the opt-in automatic failover, in the first list (device cluster failover later).
  const fo = f.get('--failover'), failover = fo === undefined ? undefined : Number(fo);
  if (failover !== undefined && (!clusterOf(op) || !Number.isSafeInteger(failover) || failover < dev.FAILOVER_MIN || failover > dev.FAILOVER_MAX)) throw usageError(`device seat init --failover: whole minutes, ${dev.FAILOVER_MIN as number} to ${dev.FAILOVER_MAX as number}, on a cluster worker (--identity <worker file>) only`);
  holderFor(op, 'device seat init');
  const cur = readList(op);
  if (cur?.seat) refuse('seat_exists', `the seat exists already: ${nameOf(cur, cur.seat.holder)}, epoch ${cur.seat.epoch} (device seat status)`);
  const k = readKeeper(op), file = join(devDir(op), `sigelo.${name}.local.json`);
  // A run that stopped before the list (offline: the relay did not answer) placed this device already:
  // the same name, FULL, here, its file this worker's. It goes on from there instead of refusing the name.
  const prior = Object.entries(k.workers).find(([, w]) => w.name === name), again = prior !== undefined && prior[1].placed === 'device' && prior[1].via === 'here'
    && prior[1].rank === 'full' && existsSync(file) && ((): boolean => { try { return did(load(file).genesis) === prior[1].original; } catch { return false; } })();
  if (!again) checkFree(k, name, readList(op));
  const { lib, enrol } = await libs(), { K, recovery } = rootOf(k), i = again ? Number(prior![0]) : nextIndex(k, readList(op)), w = enrol.workerChain(K, i, 0, recovery);
  if (!again && existsSync(file)) { K.fill(0); refuse('enrol_exists', `${file} exists: another --name, or move it away`); }
  const me = load(op), t = nowS(), c = carrierFor(lib, op);
  let paired = false;
  try {
    if (!again) {
      const attestation = enrol.operatorAttestation({ sign: signer(op, me).sign, iss: did(head(me)), sub: w.original, relay: c.relay, now: t, days: dev.DEVICE_DAYS }) as { body: { exp: number; iat: number }; sig: string };
      const id = enrol.workerIdentity({ K, i, n: 0, recovery, attestation, issuer: head(me) });
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      withLock(file, () => { if (existsSync(file)) refuse('enrol_exists', `${file} appeared meanwhile`); save(file, sealed(id, provider())); });
      writeKeeper(op, (x) => { x.workers[i] = { name, n: 0, did: w.did, original: w.original, placed: 'device', rank: 'full', via: 'here', at: t, attestation, until: attestation.body.exp }; });
    }
    c.presetTier(w.original, 'own');
    // Both sides here: the operator's code, the device answers it, the started operator replies.
    await dc(c).start();
    const inv = await dc(c).invite({ name, short: false }), d = carrierFor(lib, file);
    try { paired = (await dc(d).accept(inv.code, { name: 'operator', wait: 30 })).status === 'connected'; } finally { await d.stop(); }
  } finally { K.fill(0); await c.stop(); }
  const list = bumpList(op, dev, (ds) => [...ds.filter((d) => d.worker !== i), entryFor(op, name, i, w.original, 'full')], (s) => dev.nextSeat(s, w.original, nowS()), failover);
  save(listPath(file), list as never);
  writeSeatLocal(op, (x) => { x.here = { name, file, did: w.original }; x.imported = list.seat!.epoch; });
  const c2 = carrierFor(lib, op);
  let synced = 0;
  try { synced = await pushList(c2, list, op, 'seat'); } finally { await c2.stop(); }
  note(`this machine is device ${name} (worker ${i}, ${w.did}) and holds the seat (epoch ${list.seat!.epoch}): it alone logs in as you; FULL devices take it with device seat take${paired ? '' : '. Its pairing with you completes at your next inbox'}`);
  out({ holder: name, epoch: list.seat!.epoch, holds: true, device: name, worker: i, did: w.did, original: w.original, file, seat: list.seat, list: list.seq, paired, synced });
  return 0;
}

async function seatGive(name: string, f: Map<string, string>, dev: Dev): Promise<number> {
  const op = principalOf(f.get('--identity'), 'device seat give');
  holderFor(op, 'device seat give');
  const cur0 = readList(op);
  if (!cur0?.seat) refuse('seat_none', 'no seat yet: sigelo-agent device seat init --name <this machine> first');
  await seatGate(op, 'device seat give');
  const cur = readList(op)!, d = cur.devices.find((x) => x.name === name);
  if (!d) refuse('device_unknown', `no device ${JSON.stringify(name)}: sigelo-agent device list`);
  if (d!.revoked !== undefined || d!.rank !== 'full') refuse('device_seat', `${name} is not a live FULL device: the seat goes to one only`);
  if (d!.did === cur.seat!.holder) refuse('device_seat', `${name} holds the seat already`);
  const { lib } = await libs(), c = carrierFor(lib, op);
  let r: { epoch: number; route: string };
  try {
    // Everything waiting for you is taken first, so it rides in the snapshot (held).
    const b = await dc(c).inbox({ wait: 0 });
    report(op, { delivered: [], placed: [], refused: [], sent: [], rest: { messages: b.messages, events: b.events, dropped: b.dropped } });
    if (b.offline !== undefined) refuse('offline', `${b.offline}: the seat stays here`);
    const gone = await onOperator(c, op, dev);
    if (gone.gave !== undefined) { out({ holder: gone.gave, epoch: readList(op)?.seat?.epoch ?? null, holds: false, seat_to: gone.gave }); return 0; }
    r = await giveSeat(c, op, dev, d!, f.has('--with-history'));
  } finally { await c.stop(); }
  { const p = await park(op, dev, readList(op)!); if (p) note(`your state here is sealed away (${p})`); }
  note(`the seat went to ${name} (epoch ${r.epoch}; the snapshot ${r.route}, sealed): this machine no longer logs in as you. It takes your state at its next device sync or operator login`);
  out({ holder: name, epoch: r.epoch, holds: false, seat_to: name, snapshot: r.route, history: f.has('--with-history') });
  return 0;
}

async function seatTake(f: Map<string, string>, dev: Dev): Promise<number> {
  const op = principalOf(f.get('--identity'), 'device seat take'), wait = seconds(f.get('--wait'), 60), force = f.has('--force');
  const cur = readList(op), here = hereOf(op);
  if (!cur?.seat) refuse('seat_none', 'no seat yet: the machine that logs in as you runs device seat init --name <its name>');
  if (!here) refuse('device_seat', 'this machine holds no FULL device of your list: add it with device add --full first');
  holderFor(here!.file, 'device seat take');
  holderFor(op, 'device seat take');
  const h0 = await receive(here!.file, 0, false);
  say(h0);
  if (h0.offline !== undefined && !force) refuse('offline', `${h0.offline}: the seat is asked over the relay (lost? --force)`);
  let l = readList(op)!;
  if (l.seat!.holder === here!.did) {
    const imported = readSeatLocal(op).imported === l.seat!.epoch ? l.seat!.epoch : await takeUp(op, dev, l);
    if (imported === null) refuse('seat_snapshot', 'the seat is this device\'s, but its snapshot has not come: device sync --identity again, or --force');
    out({ holder: here!.name, epoch: l.seat!.epoch, holds: true, seat: l.seat!.epoch, imported });
    note(`this machine (${here!.name}) holds the seat, epoch ${l.seat!.epoch}`);
    return 0;
  }
  if (force) {
    // Decision G, as the app's Take the seat: the seat heard of within the hour, a second confirm (--again).
    const seen = await seatSeen(l, here!.file), t = nowS();
    if (seen !== null && t - seen < HOUR && !f.has('--again')) {
      refuse('seat_recent', `${nameOf(l, l.seat!.holder)} was seen ${Math.max(1, Math.round((t - seen) / 60))} minutes ago. Take the seat only if it is stopped or lost: again with --force --again`);
    }
    return await forceTake(op, dev, l, here!);
  }
  const { lib } = await libs(), c = carrierFor(lib, here!.file);
  try {
    const o = operatorOf(c, here!.file);
    if (!o) refuse('device_seat', 'this device is not paired with you: device sync --identity first');
    await sendDevice(c, o!.did, { v: 'sigelo-device/1', typ: 'seat-ask', epoch_seen: l.seat!.epoch });
  } finally { await c.stop(); }
  note(`asked ${nameOf(l, l.seat!.holder)} (the seat, epoch ${l.seat!.epoch}) for the seat; waiting up to ${wait} s. It answers at its next inbox, watch round, page or device sync`);
  const h = await receive(here!.file, wait, (x) => x.seat?.mine === true);
  say(h);
  l = readList(op)!;
  if (l.seat!.holder !== here!.did) {
    out({ holder: nameOf(l, l.seat!.holder), epoch: l.seat!.epoch, holds: false, seat: l.seat!.epoch, imported: null });
    note(`device seat take: no answer within ${wait} s: run it again once the seat has read its inbox; lost or off for good: device seat take --force`); return 3;
  }
  out({ holder: here!.name, epoch: l.seat!.epoch, holds: true, seat: l.seat!.epoch, imported: h.seat?.imported ?? null });
  return h.seat?.imported ? 0 : 1;
}

/** When the seat was last heard of from this device: the list's seen of its holder, or the operator's presence here. → unix seconds | null. */
async function seatSeen(l: List, deviceFile: string): Promise<number | null> {
  const holder = l.devices.find((d) => d.did === l.seat?.holder), t = nowS();
  let seen = Number.isSafeInteger(holder?.seen) ? holder!.seen! : 0;
  try {
    const { lib } = await libs(), c = carrierFor(lib, deviceFile);
    try {
      const ct = (dc(c).contacts().contacts as { did: string; online?: boolean | null; last_seen?: number | null }[]).find((x) => x.did === l.operator);
      if (ct?.online === true) seen = t; else if (Number.isSafeInteger(ct?.last_seen)) seen = Math.max(seen, ct!.last_seen!);
    } finally { await dc(c).stop(); }
  } catch {}
  return seen > 0 ? seen : null;
}
/** take --force: the newest snapshot here imported, the seat written to this device at epoch + 1, every session afresh. */
async function forceTake(op: string, dev: Dev, cur: List, here: { name: string; file: string; did: string }): Promise<number> {
  const r = await forceSeat(op, dev, cur, here);
  out({ holder: here.name, epoch: r.epoch, holds: true, seat: r.epoch, forced: true, imported: r.imported, restarted: r.restarted, synced: r.synced });
  return 0;
}
/**
 * The forced take itself (take --force, a phone's forced order, a failover): the list signed at epoch + 1 naming this device,
 * the newest snapshot here imported, every session afresh, one round as the principal (the fresh keys go), the list to every
 * device. tell: said to the principal's operator in that round (a cluster's failover or order). said: where notes go.
 */
async function forceSeat(op: string, dev: Dev, cur: List, here: { name: string; file: string; did: string }, o: { said?: (s: string) => void; tell?: string } = {}): Promise<{ epoch: number; imported: number | null; restarted: number; synced: number }> {
  const said = o.said ?? note, t = nowS(), me = load(op);
  let imported: number | null = null, restarted = 0;
  if (existsSync(snapPath(op))) {
    const r = await importSnapshot(op, dev, new Uint8Array(readFileSync(snapPath(op))), { retire: true });
    imported = r.epoch; restarted = r.restarted;
  } else said('no snapshot here: you start with what this machine holds (none: no contacts); your contacts pair again where needed');
  // Signed from the list read under its lock, and saved in the same hold (final audit #27): never seq + 1 of a list read before.
  const next = withLock(listPath(op), () => {
    const base = readList(op) ?? cur;
    const l = dev.signList({ operator: base.operator, seq: base.seq + 1, iat: t, devices: base.devices, seat: dev.nextSeat(base.seat, here.did, t), cluster: base.cluster, failover: base.failover }, signer(op, me).sign) as List;
    save(listPath(op), l as never);
    return l;
  });
  save(listPath(here.file), next as never);
  // Every session restarts: what the operator is told, and the cluster list for its app, go at the seat's next round (tellLater).
  writeSeatLocal(op, (x) => { x.imported = next.seat!.epoch; x.fresh = t; delete (x as SeatLocal & { told?: string }).told; if (o.tell) x.tell = { text: o.tell, epoch: next.seat!.epoch }; else delete x.tell; });
  const { lib } = await libs(), c = carrierFor(lib, op);
  let synced = 0;
  try {
    if (imported === null) restarted = dc(c).freshEpochs({ retire: true }).length;
    // A cluster: the list into the other FULL nodes' order boxes first, read with no session (an old seat demotes on it). While
    // the old seat still runs, both log in as the worker and the relay keeps the newer login of one DID: each closes the other
    // at its reconnect, a second or so apart. The boxes went last (after a round of fresh keys to every contact, slower with a
    // sealed key), so the old seat was often never told and the take lost every connection it made; first, the old seat stops.
    if (clusterOf(op)) await postBoxes(c, op, next, here.did, dev, said);
    // One round as you: the fresh prekeys go to every contact; then the seat to every device.
    const b = await dc(c).inbox({ wait: 0 });
    report(op, { delivered: [], placed: [], refused: [], sent: [], rest: { messages: b.messages, events: b.events, dropped: b.dropped } });
    if (b.offline !== undefined) said(`offline (${b.offline}): the fresh keys and the seat go at your next login`);
    else synced = await pushList(c, next, op, 'seat');
  } finally { await c.stop(); }
  said(`the seat is this machine's (${here.name}, epoch ${next.seat!.epoch}), taken by force${imported !== null ? ` from the snapshot of epoch ${imported}` : ''}; every session starts afresh; the list went to ${synced} node(s). Messages the old seat took after that snapshot stay there`);
  return { epoch: next.seat!.epoch, imported, restarted, synced };
}

// ---------------------------------------------------------------- agent seats: one worker DID on several nodes (CLUSTER.md, design/agent-seats.md)
//
// Opt-in only: a worker enrolled with `enrol --cluster` carries `cluster: true` in its file (and its operator's roster). Its device
// machinery is the operator's, applied to the worker: the worker is the principal (`op` below), its nodes its devices. A node's own DID
// is worker i of the cluster keeper K_c = HKDF-SHA256(the worker's seed, salt "sigelo-device/1", info "cluster keeper"), beside the worker
// file (<worker>.keeper.json, cluster: true): nothing of the operator's keeper root. The list carries cluster: true; one entry may carry
// hooks: true (the node whose hooks act; none: the seat's). No keep device, no sealed copy. Failover is manual (device seat take),
// or, opt-in, automatic: failover: <minutes> in the signed list (device cluster failover; the app's switch), below.

/** One line said wherever a node is added: the single-seat rule. */
const SINGLE_SEAT = 'a cluster worker: one node at a time, the seat, logs in as the worker; the others read and send through it. No automatic failover unless you turn it on (device cluster failover <minutes>): if the seat is lost, take it by hand (device seat take --force) once it is surely off';
/** The operator DID of a worker file: an operator attestation on its chain by someone outside it (expired or not), else null. */
export function workerOperatorOf(file: string): string | null {
  try {
    const s = load(file), chain = chainOf(s);
    return s.attestations.find((a) => a.body.ctx === OPERATOR_CTX && chain.includes(a.body.sub) && !chain.includes(a.body.iss))?.body.iss ?? null;
  } catch { return null; }
}
/** Whether `file` is a device of someone's list (its list beside it names another operator). */
const isDeviceFile = (file: string): boolean => { try { const l = readList(file); return !!l && l.operator !== did(load(file).genesis); } catch { return false; } };
/** Whether `file` is a worker enrolled with --cluster (its file says so). */
export const clusterMarked = (file: string): boolean => { try { return (load(file) as Store & { cluster?: unknown }).cluster === true; } catch { return false; } };
/** Whether `op` is a cluster worker's principal file: its cluster keeper beside it. */
export const clusterOf = (op: string): boolean => { try { return (JSON.parse(readFileSync(keeperPath(op), 'utf8')) as { cluster?: unknown }).cluster === true; } catch { return false; } };
/** Where a FULL node keeps the worker's file: beside its own device file. */
export const clusterTarget = (deviceFile: string): string => join(dirname(resolve(deviceFile)), 'sigelo.local.json');
/** Where a principal's own device files sit: a cluster worker's beside it, the operator's in the agents' directory. */
const devDir = (op: string): string => (clusterOf(op) ? dirname(resolve(op)) : agentsDirFor(op));
const clusterRoot = (seed: Uint8Array): Uint8Array => new Uint8Array(hkdfSync('sha256', seed, 'sigelo-device/1', 'cluster keeper', 32));

/** The cluster keeper beside a cluster worker, made once (K_c from its seed; sealed in the keychain when its key is). */
function ensureClusterKeeper(op: string): void {
  if (existsSync(keeperPath(op))) {
    if (!clusterOf(op)) refuse('cluster_keeper', `${keeperPath(op)} is a keeper root, not a cluster keeper: this is an operator's file, not a worker's`);
    return;
  }
  const s = load(op), p = keychainOf(s);
  if (p === 'agent') refuse('key_provider_agent', 'the worker\'s key is in sigelo-key-agent: its cluster keeper is derived from the key, here: move the key to a file or the keychain first (KEYS.md)');
  const seed = seedOf(s), K = clusterRoot(seed);
  seed.fill(0);
  const recovery = s.genesis.recovery as string, original = did(s.genesis);
  try {
    // head: the worker's DID it was derived at (a rotation since makes it stale: principalOf refuses cluster_stale).
    const base = { v: 'sigelo-keeper-hot/0', keeper: 1, recovery, workers: {}, cluster: true, head: did(head(s)), created: new Date().toISOString() };
    // A key sealed under a passphrase: the cluster keeper under the same one (the environment's), never plain beside it.
    const k = p === 'keychain' ? { ...base, provider: 'keychain', root: keychain.wrapRoot(K, original, 1, recovery) }
      : isSealed(s) ? { ...base, provider: 'file', root: sealRoot(K, 1, recovery, passphrase() ?? refuse('passphrase_required', 'the worker\'s key is sealed: its cluster keeper is sealed under the same passphrase: set SIGELO_IDENTITY_PASSPHRASE_FILE'), (s.secret as unknown as { salt: string }).salt) }
      : { ...base, root_hex: Buffer.from(K).toString('hex') };
    withLock(keeperPath(op), () => { if (!existsSync(keeperPath(op))) writePrivate(keeperPath(op), JSON.stringify(k, null, 2) + '\n'); });
  } finally { K.fill(0); }
}

/**
 * The principal file a device verb acts on: a cluster worker's (--identity <worker file>, enrolled with --cluster; its cluster keeper
 * made once here), else the operator's (--identity, else $SIGELO_HUMAN, else ~/.config/sigelo/me.local.json).
 */
/** --operator on the command line (main): SIGELO_IDENTITY is not taken for the principal. */
let asOperator = false;
function principalOf(flag0: string | undefined, what: string): string {
  // No --identity: SIGELO_IDENTITY as every verb takes it, when it names a worker (a headless node's environment); else the operator's.
  const env = asOperator ? undefined : process.env['SIGELO_IDENTITY'], flag = flag0 ?? (env && existsSync(env) && workerOperatorOf(resolve(env)) !== null ? env : undefined);
  if (flag !== undefined) {
    const p = resolve(flag);
    if (existsSync(p) && !existsSync(keeperPath(p)) && workerOperatorOf(p) !== null && !isDeviceFile(p)) {
      if (!clusterMarked(p)) refuse('cluster_off', `${what}: ${p} is a worker enrolled without --cluster. One DID per node is the default (CLUSTER.md: each node its own worker, named a service). For one DID on several nodes, its operator enrols it again with --cluster`);
      ensureClusterKeeper(p);
      return p;
    }
    if (existsSync(p) && clusterOf(p)) {
      const k = JSON.parse(readFileSync(keeperPath(p), 'utf8')) as { head?: string };
      // A FULL node's copy came with the material: its head is the worker's; a stale one is from before a rotation (a stolen node).
      if (typeof k.head === 'string' && k.head !== did(head(load(p)))) refuse('cluster_stale', `${what}: ${keeperPath(p)} was made for ${k.head}, before the worker rotated: the old cluster key is not safe (CLUSTER.md "A stolen node"): delete it and ${listPath(p)}, then device seat init again`);
      return p;
    }
  }
  const op = operatorPath(flag);
  checkOperator(op, false, what);
  return op;
}

/** A cluster's summary, as `device cluster status` and the operator's page show it: nodes, the seat, the hooks' node. */
// epoch, failover (minutes, null: off) and each node's did and index: for the operator's Take the seat and failover switch.
export function clusterSummary(l: List | null): { nodes: number; seat: string | null; hooks: string; epoch: number | null; failover: number | null;
  names: { name: string; rank: string; seat: boolean; hooks: boolean; seen: number | null; did: string; worker: number }[] } | null {
  if (!l?.cluster) return null;
  const ds = live(l), h = ds.find((d) => d.hooks === true);
  return { nodes: ds.length, seat: l.seat ? nameOf(l, l.seat.holder) : null, hooks: h?.name ?? (l.seat ? nameOf(l, l.seat.holder) : 'seat'), epoch: l.seat?.epoch ?? null, failover: l.failover ?? null,
    names: ds.map((d) => ({ name: d.name, rank: d.rank, seat: l.seat?.holder === d.did, hooks: h ? h.did === d.did : l.seat?.holder === d.did, seen: d.seen ?? null, did: d.did, worker: d.worker })) };
}
/** Whether the hooks of this node act on what comes in (CLUSTER.md "Hooks"): its entry is the hooks' one, or none is and it holds the seat. */
export function hooksHere(l: List | null, self: string): boolean {
  if (!l?.cluster) return true;
  const h = live(l).find((d) => d.hooks === true);
  return h ? h.did === self : l.seat?.holder === self;
}

/** device cluster [status] | hooks here|seat|<node>, on a cluster worker (--identity <worker file>). */
async function clusterVerb(args: string[]): Promise<number> {
  const sub = args[0] === undefined || args[0].startsWith('--') ? 'status' : args[0], rest = sub === args[0] ? args.slice(1) : args;
  if (sub === 'status') {
    const f = flags(rest, ['--identity'], ['--json']), op = principalOf(f.get('--identity'), 'device cluster');
    if (!clusterOf(op)) refuse('cluster_off', 'device cluster: --identity <worker file> of a worker enrolled with --cluster');
    const l = readList(op), here = hereOf(op), sm = clusterSummary(l);
    out({ cluster: true, worker: did(load(op).genesis), here: here?.name ?? null, holder: sm?.seat ?? null, epoch: l?.seat?.epoch ?? null, holds: !!l?.seat && here?.did === l.seat.holder, hooks: sm?.hooks ?? 'seat', failover: l?.failover ?? null, nodes: sm?.names ?? [] });
    if (!l?.seat) note('no seat yet: on the node that runs this worker now, sigelo-agent device seat init --name <its name> --identity <worker file>');
    return 0;
  }
  if (sub === 'failover') return await failoverVerb(rest);
  if (sub !== 'hooks') throw usageError(`device cluster: ${JSON.stringify(sub)} is not a verb (status, hooks, failover)`);
  const to = rest[0] !== undefined && !rest[0].startsWith('--') ? rest[0] : undefined;
  if (to === undefined) throw usageError('device cluster hooks here|seat|<node>: the one node whose hooks act on what comes in');
  const f = flags(rest.slice(1), ['--identity'], []), op = principalOf(f.get('--identity'), 'device cluster hooks');
  if (!clusterOf(op)) refuse('cluster_off', 'device cluster hooks: --identity <worker file> of a worker enrolled with --cluster');
  const dev = await contactModule<Dev>('device');
  const w = await viaWatcher(op, 'device cluster hooks', 'hooks', { to });
  if (w !== null) { out(w); return 0; }
  if (!readList(op)?.seat) refuse('seat_none', 'no seat yet: sigelo-agent device seat init --name <this node> first');
  try { await seatGate(op, 'device cluster hooks'); } catch (e) {
    if ((e as { check?: string }).check === 'seat_elsewhere') refuse('seat_elsewhere', `device cluster hooks: the list changes at the seat only: run it there (device cluster hooks ${to === 'here' ? hereOf(op)?.name ?? '<this node>' : to} --identity <worker file>)`);
    throw e;
  }
  const { lib } = await libs(), c = carrierFor(lib, op);
  let r: { hooks: string; list: number; synced: number };
  try { r = await setHooks(c, op, dev, to, note); } finally { await c.stop(); }
  out(r);
  return 0;
}

/** The seat: the one node whose hooks act (here, seat: the default, or a node's name), in the signed list, to every node and the operator. */
async function setHooks(c: unknown, op: string, dev: Dev, to: string, said: (s: string) => void): Promise<{ hooks: string; list: number; synced: number }> {
  const cur = readList(op)!, name = to === 'here' ? hereOf(op)?.name : to === 'seat' ? null : to;
  if (name === undefined) refuse('device_unknown', 'this machine is no node of the worker');
  const d = name === null ? null : cur.devices.find((x) => x.name === name);
  if (name !== null && (!d || d.revoked !== undefined)) refuse('device_unknown', `no live node ${JSON.stringify(name)}: sigelo-agent device list --identity ${op}`);
  const list = bumpList(op, dev, (ds) => ds.map((x) => { const { hooks: _h, ...r } = x; return name !== null && x.name === name ? { ...r, hooks: true } : r; }));
  const synced = await pushList(c, list, op, cur.seat ? 'seat' : 'list');
  await tellOperator(c, op, list);
  said(name === null ? 'hooks act at the seat (the default): whichever node holds it' : `hooks act on ${name} only: the seat and the other nodes take what comes in without running them`);
  return { hooks: name ?? 'seat', list: list.seq, synced };
}

// A list-changing verb at the seat while its watcher holds the worker's session (it would take that session): handed to the
// watcher (a request file, askWatcher 'device'), which runs it on its own session at its next turn; its lines are said here.
const DEVICE_ASK_MS = 120000;
async function viaWatcher(op: string, what: string, verb: string, x: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const h = holderFor(op, what, true);
  if (h === null) return null;
  const r = await askWatcher(op, 'device', [verb, x], DEVICE_ASK_MS) as { said?: string[] } & Record<string, unknown>;
  const { said, ...rest } = r;
  for (const l of said ?? []) note(l);
  note(`${what}: done by the watcher on this file (pid ${h.pid}), on its session`);
  return { ...rest, via: 'watcher' };
}
/** The watcher's side of viaWatcher: verb (failover, hooks, revoke) on its carrier c, at the seat only. → the verb's output and its lines. */
export async function deviceAsk(c: unknown, op: string, verb: string, x: Record<string, unknown>): Promise<Record<string, unknown>> {
  const dev = await contactModule<Dev>('device'), said: string[] = [], say = (l: string): void => { said.push(l); }, what = `device ${verb === 'revoke' ? 'revoke' : `cluster ${verb}`}`;
  const l = readList(op), here = hereOf(op);
  if (!l?.seat) refuse('seat_none', 'no seat yet: sigelo-agent device seat init --name <this node> first');
  if (!here || l!.seat!.holder !== here.did) refuse('seat_elsewhere', `${what}: the list changes at the seat only, and the seat is with ${nameOf(l!, l!.seat!.holder)} (epoch ${l!.seat!.epoch}): run it there`);
  if (verb === 'failover') {
    const minutes = x['minutes'] === null ? null : Number(x['minutes']);
    if (minutes !== null && (!Number.isSafeInteger(minutes) || minutes < dev.FAILOVER_MIN || minutes > dev.FAILOVER_MAX)) refuse('usage', `${what}: whole minutes, or off`);
    const r = await setFailover(c, op, dev, minutes, say);
    return { failover: minutes, list: r.list.seq, synced: r.synced, said };
  }
  if (verb === 'hooks') return { ...(await setHooks(c, op, dev, String(x['to']), say)), said };
  if (verb === 'revoke') {
    const name = String(x['name']), lost = x['lost'] === true;
    const r = await revokeStart(op, c, name, lost, dev), steps = lost ? stepsOf(op, dev, r.d, r.k) : null;
    // Not lost: its wiped answer is the watcher's to read at its next device round (it forgets the device then).
    if (!lost) say(`${name} is asked to wipe itself: the watcher forgets it when it answers`);
    return { device: name, rank: r.d.rank, worker: r.d.worker, revoked: r.list.devices.find((d) => d.name === name)!.revoked, lost, wiped: false, forgot: r.forgot, list: r.list.seq, synced: r.synced, ...(steps && { steps }), said };
  }
  return refuse('watch_ask', `${what}: not a device verb this watcher runs`);
}

/** The seat of a cluster: its signed list to the worker's operator (typ cluster) when it changed, so the operator's app shows the nodes. */
async function tellOperator(c: unknown, op: string, l: List | null): Promise<void> {
  if (!l?.cluster) return;
  const loc = readSeatLocal(op) as SeatLocal & { told?: string };
  const tag = `${l.seq} ${l.seat?.epoch ?? 0}`;
  if (loc.told === tag) return;
  const ct = operatorContactOf(c, op);
  if (!ct) return;
  // A failover's word rides with the list (note: {text, epoch}): the app shows it on the agent's Nodes (tellLater also sends it as text).
  const said_ = loc.tell && loc.tell.epoch === l.seat?.epoch ? loc.tell : null;
  try { await sendDevice(c, ct.did, { v: 'sigelo-device/1', typ: 'cluster', devices: l, ...(said_ && { note: said_ }) }); writeSeatLocal(op, (x) => { (x as SeatLocal & { told?: string }).told = tag; }); } catch {}
}
/** Where an operator keeps its cluster workers' last failover words (worker original DID → {text, epoch, at}). */
const clusterNotesPath = (op: string): string => op.replace(/\.json$/, '') + '.cluster-notes.json';
/** Where an operator keeps its cluster workers' lists (worker original DID → the list), beside its file. */
export const clustersPath = (op: string): string => op.replace(/\.json$/, '') + '.clusters.json';
/** The operator's view of a cluster: whether `next` replaces the list kept (`cur`): (epoch, seq) in that order (device.mjs listStands). */
export const viewTakes = (dev: Dev, cur: List | null, next: List): boolean => { try { dev.listStands(cur, next); return true; } catch { return false; } };
/** The operator: a cluster worker's list, from that worker (a live contact of the roster, enrolled --cluster), verified under its key. */
function takeCluster(c: unknown, op: string, m: DevMsg, dev: Dev): boolean {
  const x = m.content as { typ?: string; devices?: List };
  if (x?.typ !== 'cluster') return false;
  try {
    dev.readMessage(x);
    const roster = (JSON.parse(readFileSync(keeperPath(op), 'utf8')) as Keeper).workers, w = Object.values(roster).find((y) => y.original === m.from);
    if (!w || w.revoked !== undefined) refuse('device_from', `a cluster list from ${m.name}, not a worker of yours: ignored`);
    const rec = (JSON.parse(readFileSync(dc(c).storePath, 'utf8')) as { contacts: Record<string, { current_key: string }> }).contacts[m.from];
    const l = dev.checkList(x.devices, { keys: [rec!.current_key], operator: m.from }) as List;
    withLock(clustersPath(op), () => {
      let all: Record<string, List> = {};
      try { all = JSON.parse(readFileSync(clustersPath(op), 'utf8')) as Record<string, List>; } catch {}
      // (epoch, seq) in that order, as every node orders lists (listStands): a cut-off old seat's stamp (a higher seq at its
      // older epoch) never overtakes the new seat's list here.
      if (viewTakes(dev, all[m.from] ?? null, l)) { all[m.from] = l; writePrivate(clustersPath(op), JSON.stringify(all)); }
    });
    const n = (m.content as { note?: { text?: unknown; epoch?: unknown } }).note;
    if (n && typeof n.text === 'string' && n.text.length <= 400 && n.epoch === l.seat?.epoch) {
      withLock(clusterNotesPath(op), () => {
        let all: Record<string, { text: string; epoch: number; at: number }> = {};
        try { all = JSON.parse(readFileSync(clusterNotesPath(op), 'utf8')) as typeof all; } catch {}
        if ((all[m.from]?.epoch ?? 0) < (n.epoch as number)) { all[m.from] = { text: safeText(n.text as string), epoch: n.epoch as number, at: nowS() }; writePrivate(clusterNotesPath(op), JSON.stringify(all)); note(`${m.name}: ${safeText(n.text as string)}`); }
      });
    }
  } catch (e) { note(`device: ${(e as Error).message}`); }
  return true;
}
/** The operator's view of one worker's cluster (its last list), or null. */
// note: the last failover's word from its seat, when it is of the list's epoch ({text, epoch, at}).
export function clusterOfWorker(op: string, original: string): (NonNullable<ReturnType<typeof clusterSummary>> & { note?: { text: string; epoch: number; at: number } }) | null {
  let x: ReturnType<typeof clusterSummary>;
  try { x = clusterSummary((JSON.parse(readFileSync(clustersPath(op), 'utf8')) as Record<string, List>)[original] ?? null); } catch { return null; }
  if (!x) return null;
  try { const n = (JSON.parse(readFileSync(clusterNotesPath(op), 'utf8')) as Record<string, { text: string; epoch: number; at: number }>)[original]; if (n && n.epoch === x.epoch) return { ...x, note: n }; } catch {}
  return x;
}

// ---------------------------------------------------------------- agent seats: failover and the operator's orders (CLUSTER.md "Failover")
//
// The failover rule, exactly (design/agent-seats.md §4):
//  1. Off unless the signed list carries failover: <minutes> (device cluster failover, seat init --failover, the app's switch).
//  2. Only a FULL standby's running watcher may take, and only the live FULL node with the lowest index (its worker number under
//     K_c) other than the seat: one candidate, so no two nodes sign the same epoch.
//  3. It takes only after it has itself seen the seat silent for the whole time, on its own clock: the relay says the worker's
//     session is gone (the presence marker the seat writes to it reads offline) and no device message came from the seat. Any
//     word from the seat or the marker online starts the count again; so does a restart; a marker not read (null) is no silence.
//  4. It takes by force from the newest snapshot it holds (none: it does not take): epoch + 1, the list to every node, the
//     operator told once, in one message from the worker.
//  5. A seat reads its node's device inbox at every start and at least every SEAT_CHECK_S while it runs: a list naming another
//     holder at a higher epoch makes it a standby at once (it hands over what it never passed on). A returning seat never signs
//     a new epoch: the higher epoch decides, the old seat demotes.
const SEAT_CHECK_S = 60, SEAT_FORCE_S = 5, ORDER_POLL_S = 60, CLAIM_EVERY = 86400;
/** The one node that may take by force while failover is on (rule 2): the live FULL node with the lowest index other than the seat. */
export const firstCandidate = (l: List): Entry | undefined => live(l).filter((d) => d.rank === 'full' && d.did !== l.seat?.holder).sort((a, b) => a.worker - b.worker)[0];
const envS = (k: string, dflt: number): number => { const x = process.env[k], v = Number(x); return x !== undefined && x !== '' && Number.isSafeInteger(v) && v >= 0 ? v : dflt; };
/** Seconds a failover minute lasts (tests shorten it: SIGELO_FAILOVER_MINUTE_S). */
const minuteS = (): number => envS('SIGELO_FAILOVER_MINUTE_S', 60);
// This process's watch on each node's seat and each seat's last check: in memory only, so a restart starts the count again.
type SeatWatch = { since: number | null; polled: number; said: Set<string>; at?: number; gaps?: number[] };
const watchOf = new Map<string, SeatWatch>();
/** The least gap between two rounds past which the silence count starts again (tests: SIGELO_FAILOVER_GAP_S). */
const FAILOVER_GAP_S = 150;
/**
 * Rule 3's count at `t` (w changed in place): seconds the seat has been silent on this node's own clock, `silent` this round. A gap
 * since the last round over 2.5 rounds (2.5 × the median of the last five gaps, at least FAILOVER_GAP_S; before any, 4 × it: a suspend, a stalled
 * carrier, the presence read now may be from before it) is no observation: the count starts again, so a laptop that slept two
 * hours never takes at its first round. Measured, not fixed: a watcher syncing every 2 minutes (syncMs) saw every gap past a
 * fixed 150 s and never counted to its failover.
 */
export function silentFor(w: SeatWatch, t: number, silent: boolean): number {
  if (w.at !== undefined) {
    // No gap seen yet: four times the least (a cadence up to 10 minutes counts from its first round; a 2 h suspend does not).
    const gap = t - w.at, seen = [...(w.gaps ?? [])].sort((a, b) => a - b), least = envS('SIGELO_FAILOVER_GAP_S', FAILOVER_GAP_S);
    if (gap > (seen.length ? Math.max(least, 2.5 * seen[Math.floor(seen.length / 2)]!) : 4 * least)) w.since = null;
    w.gaps = [...(w.gaps ?? []), gap].slice(-5);
  }
  w.at = t;
  if (!silent) { w.since = null; return 0; }
  w.since ??= t;
  return t - w.since;
}
const checkedAt = new Map<string, number>(), boxClaimed = new WeakSet<object>(), lockSaid = new Set<string>();
/** An order's nonce used once beside `file` (<file>.orders.json, kept until it runs out). → false when seen before. */
function firstUse(file: string, nonce: string, exp: number): boolean {
  const f = file.replace(/\.json$/, '') + '.orders.json';
  return withLock(f, () => {
    let x: { used?: Record<string, number>; claimed?: number } = {};
    try { x = JSON.parse(readFileSync(f, 'utf8')) as typeof x; } catch {}
    const t = nowS(), used = Object.fromEntries(Object.entries(x.used ?? {}).filter(([, e]) => e > t));
    if (used[nonce] !== undefined) return false;
    used[nonce] = exp;
    writePrivate(f, JSON.stringify({ ...x, used }));
    return true;
  });
}
/** A failover order made before the last one the seat took (iat order, not arrival order): ignored. */
export const failoverOrderStale = (last: number | undefined, iat: number): boolean => iat < (last ?? 0);
/** Whether an order's nonce was used beside `file` already (read only: firstUse consumes it, once the order is acted on). */
function usedBefore(file: string, nonce: string): boolean {
  try { const x = JSON.parse(readFileSync(file.replace(/\.json$/, '') + '.orders.json', 'utf8')) as { used?: Record<string, number> }; return (x.used?.[nonce] ?? 0) > nowS(); } catch { return false; }
}
const ordersClaimed = (file: string): number => { try { return Number((JSON.parse(readFileSync(file.replace(/\.json$/, '') + '.orders.json', 'utf8')) as { claimed?: number }).claimed) || 0; } catch { return 0; } };
function claimedNow(file: string): void {
  const f = file.replace(/\.json$/, '') + '.orders.json';
  withLock(f, () => { let x: Record<string, unknown> = {}; try { x = JSON.parse(readFileSync(f, 'utf8')) as typeof x; } catch {} writePrivate(f, JSON.stringify({ ...x, claimed: nowS() })); });
}
type Presence = { did: string; online?: boolean | null; last_seen?: number | null };
const presenceOf = (c: unknown, who: string): Presence | undefined => (dc(c).contacts().contacts as unknown as Presence[]).find((x) => x.did === who);
/** The operator's contact on a cluster worker's carrier (its operator attestation's issuer), or undefined. */
const operatorContactOf = (c: unknown, worker: string): { did: string } | undefined => { const opDid = workerOperatorOf(worker); return dc(c).contacts().contacts.find((x) => !x.revoked && (x.did === opDid || x.chain.includes(opDid ?? ''))); };
/** A cluster seat: its list to every node and order box once per epoch (a forced take's own round may have been offline). */
async function postOnce(c: unknown, op: string, said: (s: string) => void): Promise<void> {
  const l = readList(op), here = hereOf(op);
  if (!l?.seat || !here || readSeatLocal(op).posted === l.seat.epoch) return;
  try {
    const dev = await contactModule<Dev>('device'), n = await pushList(c, l, op, 'seat'), b = await postList(c, op, l, here.did, dev);
    writeSeatLocal(op, (x) => { x.posted = l.seat!.epoch; });
    if (n || b) said(`the seat's list (epoch ${l.seat.epoch}) to ${n} node(s), into ${b} order box(es)`);
  } catch (e) { said(`the seat's list: ${(e as Error).message}; again at the next round`); }
}
/** The seat: the line a failover left for the operator, sent once at its first round as the seat (never in the forced take's own
 *  round, whose fresh sessions had not reached the operator yet: such a message went unread). */
async function tellLater(c: unknown, op: string, said: (s: string) => void): Promise<void> {
  const loc = readSeatLocal(op), ct = loc.tell ? operatorContactOf(c, op) : undefined;
  if (!loc.tell || !ct) return;
  try { await dc(c).send(ct.did, loc.tell.text, { label: '' }); } catch (e) { if (!/queued/.test((e as Error).message)) { said(`the operator not told yet (${(e as Error).message}): at the next round`); return; } }
  writeSeatLocal(op, (x) => { delete x.tell; });
  said('the operator told of the failover');
}

/** The seat: a list in its node's inbox naming another holder at a higher epoch (a failover or a forced take). → that node's name, or null. */
// force: at every device round (deviceRound, before anything else), SEAT_FORCE_S apart at least; else SEAT_CHECK_S apart.
async function seatStillHere(op: string, said: (s: string) => void, force = false): Promise<string | null> {
  const t = nowS();
  if (t - (checkedAt.get(op) ?? 0) < (force ? envS('SIGELO_SEAT_FORCE_S', SEAT_FORCE_S) : envS('SIGELO_SEAT_CHECK_S', SEAT_CHECK_S))) return null;
  const here = hereOf(op);
  if (!here) return null;
  if (lockHolder(here.file) !== null) {
    if (!lockSaid.has(here.file)) { lockSaid.add(here.file); said(`${here.file} is open in a watcher or a page: this seat cannot read its node's inbox or order box until it closes (checked again every round)`); }
    return null;
  }
  lockSaid.delete(here.file);
  const dev = await contactModule<Dev>('device');
  let boxOk = true;
  const h = await receive(here.file, 0, false, async (c) => { try { await readBox(c, here.file, op, here.did, dev, said); } catch (e) { boxOk = false; said(`the order box: ${(e as Error).message}`); } });
  for (const r of h.refused) said(`device: ${r}`);
  // Counted as a check only when both were read: offline (a cut-off seat), the next round tries again, so the round after
  // it reconnects checks before anything else.
  if (h.offline === undefined && boxOk) checkedAt.set(op, t);
  const l = readList(op);
  if (!l?.seat || l.seat.holder === here.did) return null;
  const to = nameOf(l, l.seat.holder);
  said(`the seat moved to ${to} (epoch ${l.seat.epoch}) while this node held it: this node is a standby now and no longer logs in as the worker${h.handover ? ` (${h.handover} message(s) it took handed over)` : readSeatLocal(op).handover !== undefined ? ' (what it took goes to the new seat once this watcher stops)' : ''}`);
  return to;
}

/** The seat: the list's failover set (minutes) or cleared (null), signed, to every node and the operator. */
async function setFailover(c: unknown, op: string, dev: Dev, minutes: number | null, said: (s: string) => void): Promise<{ list: List; synced: number }> {
  // On only once every live node said it takes a list carrying failover (devicePush): an older node refuses such a list and
  // would stay on a stale seat for good. Off always goes.
  if (minutes !== null) {
    const cur = readList(op), ok = readSeatLocal(op).failover_ok ?? {};
    const missing = cur ? live(cur).filter((d) => d.did !== cur.seat?.holder && ok[d.did] !== 1).map((d) => d.name) : [];
    if (missing.length) refuse('failover_unready', `automatic failover stays off: ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} not said ${missing.length === 1 ? 'it takes' : 'they take'} a list carrying failover (an older version refuses one and stays on a stale seat). Update ${missing.length === 1 ? 'it' : 'them'}, run sigelo-agent device sync there, then here, and turn it on again`);
  }
  const list = bumpList(op, dev, (ds) => ds, undefined, minutes);
  const here = hereOf(op);
  if (here) save(listPath(here.file), list as never);
  const synced = await pushList(c, list, op, list.seat ? 'seat' : 'list');
  await tellOperator(c, op, list);
  const first = firstCandidate(list);
  said(minutes === null ? 'automatic failover off: if the seat is lost, a node takes it by hand (device seat take --force)'
    : `automatic failover after ${minutes} minute(s) of the seat's silence: ${first ? first.name : 'the FULL standby with the lowest index'} takes it by force. One seat at a time still: a seat that was only cut off becomes a standby when it is back, and what it took meanwhile reaches the new seat then`);
  return { list, synced };
}

/** The seat: an order from the worker's operator (the app). → the node to give the seat to, or null (done here, or nothing to do). */
async function takeOrder(c: unknown, op: string, dev: Dev, m: DevMsg, x: Mod, said: (s: string) => void): Promise<Entry | null> {
  if (!clusterOf(op)) refuse('device_from', `an order from ${m.name}: only a cluster worker takes one: ignored`);
  const opDid = workerOperatorOf(op);
  if (!opDid) refuse('cluster_order', 'this worker names no operator: an order is ignored');
  const order = x['order'] as Mod, b = dev.checkOrder(order, { worker: did(load(op).genesis), operator: opDid, now: nowS() }) as Mod;
  if (did(order['bundle']['genesis']) !== m.from) refuse('cluster_order_sig', `an order carried by ${m.name}, signed by another identity: ignored`);
  // The nonce is consumed only when the order is acted on: a check that fails (a stale epoch, failover_unready) leaves it.
  if (usedBefore(op, b['nonce'])) { said('an order seen before: ignored'); return null; }
  const cur = readList(op), here = hereOf(op);
  if (!cur?.seat || !here || cur.seat.holder !== here.did) refuse('seat_elsewhere', 'an order from the operator, but this node does not hold the seat');
  if (b['act'] === 'failover') {
    // Failover orders in the order they were made: an older one arriving late ("on" after the "off" that followed it) is ignored.
    const last = readSeatLocal(op).failover_iat ?? 0;
    if (failoverOrderStale(last, b['iat'])) refuse('cluster_order', `a failover order made at ${b['iat']}, older than the last one taken (${last}): ignored`);
    await setFailover(c, op, dev, b['minutes'] === 0 ? null : b['minutes'], said);
    firstUse(op, b['nonce'], b['exp']);
    writeSeatLocal(op, (y) => { y.failover_iat = b['iat']; });
    return null;
  }
  const d = cur!.devices.find((y) => y.did === b['node']);
  if (!d || d.revoked !== undefined || d.rank !== 'full') refuse('device_seat', `the operator gives the seat to ${String(b['name'] ?? b['node'])}, not a live FULL node: ignored`);
  if (d!.did === here!.did) { said(`the operator's order: ${d!.name} holds the seat already`); return null; }
  if (b['epoch_seen'] !== cur!.seat!.epoch) refuse('seat_stale', `an order made at seat epoch ${b['epoch_seen']}, but it is ${cur!.seat!.epoch} now: ignored`);
  if (!firstUse(op, b['nonce'], b['exp'])) { said('an order seen before: ignored'); return null; }
  return d!;
}

/**
 * A FULL node of a cluster, at each device round (its watcher's, or device sync): the operator's forced orders in its order box,
 * then the failover rule above. A SAFE node, the seat, or a list without a seat: nothing.
 */
async function nodeTurn(c: unknown, file: string, msgs: DevMsg[], said: (s: string) => void): Promise<void> {
  const l = readList(file);
  if (!l?.cluster || !l.seat) return;
  let self: string;
  try { self = did(load(file).genesis); } catch { return; }
  if (l.operator === self || l.seat.holder === self) return;
  const worker = fullHere(l.operator, file), me = live(l).find((d) => d.did === self);
  if (!worker || !me || me.rank !== 'full') return;
  const w: SeatWatch = watchOf.get(file) ?? { since: null, polled: 0, said: new Set<string>() }, t = nowS();
  watchOf.set(file, w);
  const once = (k: string, text: string): void => { if (!w.said.has(k)) { w.said.add(k); said(text); } };
  const dev = await contactModule<Dev>('device');
  if (t - w.polled >= envS('SIGELO_ORDER_POLL_S', ORDER_POLL_S)) {
    w.polled = t;
    try { if (await orderRound(c, file, worker, l, me, dev, said)) { w.since = null; return; } } catch (e) { said(`the operator's orders: ${(e as Error).message}`); }
  }
  const p = presenceOf(c, l.operator);
  const quiet = silentFor(w, t, l.failover !== undefined && p?.online === false && !msgs.some((m) => m.from === l.operator));
  if (l.failover === undefined || quiet === 0) return;
  const need = l.failover * minuteS(), gone = nameOf(l, l.seat.holder);
  if (quiet < need) return;
  const first = firstCandidate(l);
  if (first?.did !== self) { once(`not-first ${l.seat.epoch}`, `the seat (${gone}) has been silent ${l.failover} minute(s): ${first?.name ?? 'another node'} takes it (the FULL standby with the lowest index), not this node`); return; }
  if (!existsSync(snapPath(worker))) { once(`no-snap ${l.seat.epoch}`, `the seat (${gone}) has been silent ${l.failover} minute(s), but no snapshot is here yet: no failover (take it by hand: device seat take --force)`); return; }
  if (lockHolder(worker) !== null) return;
  const cur = readList(worker) ?? l;
  said(`the seat (${gone}) has been silent ${l.failover} minute(s) (the relay says its session is gone): this node takes it (automatic failover)`);
  await forceSeat(worker, dev, cur, { name: me.name, file, did: self }, { said,
    tell: `${me.name} took the seat from ${gone} after ${l.failover} minute(s) without word from it (automatic failover). If ${gone} comes back, it becomes a standby.` });
  w.since = null;
}

/** K_c of a FULL node's worker file and the order box of `node` under it. */
function boxOf(worker: string, node: string, dev: Dev): { Kc: Uint8Array; topic: string } {
  const { K } = rootOf(readKeeper(worker));
  try { const Kc = Uint8Array.from(K); return { Kc, topic: dev.orderTopic(Kc, node) as string }; } finally { K.fill(0); }
}
/**
 * A FULL node's order box: claimed (daily), read. A new seat's signed list in it is taken at once (a forced take restarts every
 * session, so the device channel may lag: the box does not); the operator's orders are returned, opened, for orderRound.
 */
async function readBox(c: unknown, file: string, worker: string, self: string, dev: Dev, said: (s: string) => void, wantOrders = false): Promise<Mod[]> {
  // Claimed once by each carrier (a session may not keep the subscription) and daily. Orders are taken only by orderRound
  // (wantOrders): elsewhere they stay at the relay, unacknowledged, for the node's next round.
  const { Kc, topic } = boxOf(worker, self, dev), claim = !boxClaimed.has(c as object) || nowS() - ordersClaimed(file) >= CLAIM_EVERY, relay = (c as { relay: string }).relay;
  const orders: Mod[] = [], lists: List[] = [];
  try {
    await dc(c).home(relay, async (h) => { if (claim) await h.claim([topic]); await new Promise((r) => setTimeout(r, claim ? 1500 : 300)); }, { inbox: [topic], onInbox: (x, bytes) => {
      if (x !== topic) return true;
      let o: Mod;
      try { o = dev.openOrder(Uint8Array.from(bytes), Kc) as Mod; } catch (e) { said(`the order box: ${(e as Error).message}`); return true; }
      if (o['list'] && typeof o['list'] === 'object') { lists.push(o['list'] as List); return true; }
      if (!wantOrders) return false;
      orders.push(o);
      return true;
    } });
    if (claim) { claimedNow(file); boxClaimed.add(c as object); }
  } finally { Kc.fill(0); }
  for (const l of lists) { try { await takeBoxList(c, file, worker, self, l, dev, said); } catch (e) { said(`the order box: ${(e as Error).message}`); } }
  return orders;
}
/** A new seat's list from the order box: taken when it verifies under the worker's key and is newer; an old seat here hands over. */
async function takeBoxList(c: unknown, file: string, worker: string, self: string, next: List, dev: Dev, said: (s: string) => void): Promise<void> {
  const cur = readList(file);
  try { dev.acceptList(cur, next, { keys: [head(load(worker)).key] }); } catch { return; }
  withLock(listPath(file), () => save(listPath(file), next as never));
  save(listPath(worker), next as never);
  if (!next.seat || (next.seat.epoch === cur?.seat?.epoch && next.seat.holder === cur?.seat?.holder)) return;
  said(`the seat is ${nameOf(next, next.seat.holder)}'s now (epoch ${next.seat.epoch}), as this node's order box says`);
  if (cur?.seat?.holder === self || readSeatLocal(worker).imported !== undefined) {
    const out: Handled = { refused: [] };
    await handOverWhenFree(c, next.operator, worker, dev, next, out);
    for (const r of out.refused) said(r);
    if (out.handover) said(`${out.handover} message(s) this node took as the seat handed over to the new seat`);
  }
}
/** The new seat after a forced take: its signed list into every other FULL node's order box (sessions restarted or not). → how many took it. */
async function postList(c: unknown, op: string, list: List, self: string, dev: Dev): Promise<number> {
  const to = live(list).filter((d) => d.rank === 'full' && d.did !== self), relay = (c as { relay: string }).relay;
  let n = 0;
  await dc(c).home(relay, async (h) => {
    for (const d of to) {
      const { Kc, topic } = boxOf(op, d.did, dev);
      try { if (!(await h.publish(topic, dev.sealOrder({ list }, Kc)))) n++; } finally { Kc.fill(0); }
    }
  }, {});
  return n;
}

/** A forced take's list into the order boxes, tried again (BOX_TRIES, a second apart) when its connection closed under it (the old
 *  seat's login of the same DID): done, `posted` is this epoch (else the seat's next round posts it, postOnce). */
const BOX_TRIES = 4;
async function postBoxes(c: unknown, op: string, list: List, self: string, dev: Dev, said: (s: string) => void): Promise<void> {
  for (let k = 1; ; k++) {
    try {
      const n = await postList(c, op, list, self, dev);
      if (n) said(`the list into ${n} node(s)' order box`);
      writeSeatLocal(op, (x) => { x.posted = list.seat!.epoch; });
      return;
    } catch (e) {
      if (k >= BOX_TRIES || (e as { check?: string }).check !== 'connect') { said(`the order boxes: ${(e as Error).message}`); return; }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
  }
}
/** A FULL node's order box read; a forced seat order for this node acted on. → whether it took the seat. */
async function orderRound(c: unknown, file: string, worker: string, l: List, me: Entry, dev: Dev, said: (s: string) => void): Promise<boolean> {
  for (const o of await readBox(c, file, worker, me.did, dev, said, true)) {
    try {
      const b = dev.checkOrder(o, { worker: l.operator, operator: workerOperatorOf(worker), now: nowS() }) as Mod;
      if (b['act'] !== 'seat' || b['node'] !== me.did) refuse('cluster_order', 'an order in this node\'s box that is not for it: ignored');
      if (usedBefore(file, b['nonce'])) continue;
      const cur = readList(file)!;
      if (cur.seat?.holder === me.did) { said('the operator\'s order: this node holds the seat already'); continue; }
      if (b['epoch_seen'] !== cur.seat?.epoch) refuse('seat_stale', `an order made at seat epoch ${b['epoch_seen']}, but it is ${cur.seat?.epoch} now: ignored`);
      // The seat online as this node sees it: asked, so it gives the seat with its snapshot (nothing lost); else forced, as confirmed.
      if (presenceOf(c, cur.operator)?.online === true) {
        await sendDevice(c, cur.operator, { v: 'sigelo-device/1', typ: 'seat-ask', epoch_seen: cur.seat!.epoch });
        said(`the operator's order: ${nameOf(cur, cur.seat!.holder)} (the seat) is online, so it is asked for the seat`);
        continue;
      }
      // Failover on: only its one candidate takes by force, or a forced order here and the failover there sign one epoch twice.
      const first = cur.failover !== undefined ? firstCandidate(cur) : undefined;
      if (first && first.did !== me.did) refuse('cluster_order', `a forced order for this node, but automatic failover is on and only ${first.name} (the FULL standby with the lowest index) takes by force: ignored. Turn failover off first, or move the seat while it is online`);
      // Consumed only now, as it is acted on (a seat online was asked above, and the same order may force it later).
      if (!firstUse(file, b['nonce'], b['exp'])) continue;
      said(`the operator's order: the seat (${nameOf(cur, cur.seat!.holder)}) is offline: this node takes it by force`);
      await forceSeat(worker, dev, readList(worker) ?? cur, { name: me.name, file, did: me.did }, { said });
      return true;
    } catch (e) { said(`the operator's order: ${(e as Error).message}`); }
  }
  return false;
}

/** device cluster failover <minutes>|off --identity <worker file>: at the seat, the opt-in automatic failover in the signed list. */
async function failoverVerb(rest: string[]): Promise<number> {
  const dev = await contactModule<Dev>('device'), v = rest[0] !== undefined && !rest[0].startsWith('--') ? rest[0] : undefined;
  const range = `${dev.FAILOVER_MIN as number} to ${dev.FAILOVER_MAX as number}`;
  if (v === undefined) throw usageError(`device cluster failover <minutes>|off: the seat's silence after which a FULL standby takes it (${range} minutes; off by default)`);
  const minutes = v === 'off' ? null : Number(v);
  if (minutes !== null && (!Number.isSafeInteger(minutes) || minutes < dev.FAILOVER_MIN || minutes > dev.FAILOVER_MAX)) throw usageError(`device cluster failover: ${JSON.stringify(v)}: whole minutes, ${range}, or off`);
  const f = flags(rest.slice(1), ['--identity'], []), op = principalOf(f.get('--identity'), 'device cluster failover');
  if (!clusterOf(op)) refuse('cluster_off', 'device cluster failover: --identity <worker file> of a worker enrolled with --cluster');
  const w = await viaWatcher(op, 'device cluster failover', 'failover', { minutes });
  if (w !== null) { out(w); return 0; }
  if (!readList(op)?.seat) refuse('seat_none', 'no seat yet: sigelo-agent device seat init --name <this node> first');
  try { await seatGate(op, 'device cluster failover'); } catch (e) {
    if ((e as { check?: string }).check === 'seat_elsewhere') refuse('seat_elsewhere', `device cluster failover: the list changes at the seat only: run it there (device cluster failover ${v} --identity <worker file>)`);
    throw e;
  }
  const { lib } = await libs(), c = carrierFor(lib, op);
  let r: { list: List; synced: number };
  try { r = await setFailover(c, op, dev, minutes, note); } finally { await c.stop(); }
  out({ failover: minutes, list: r.list.seq, synced: r.synced });
  return 0;
}

/**
 * This node's part in a cluster, for `watch` and `host`: the seat (the worker's file logs in), a standby (its device file runs; what comes
 * in is read from the seat's mirror; hooks only where the list says), or null (no cluster, or no seat yet: as before).
 */
export async function clusterRole(path: string): Promise<null | { kind: 'seat'; worker: string } | { kind: 'standby'; device: string; worker: string | null; operator: string }> {
  const p = resolve(path);
  if (clusterOf(p)) {
    const l0 = readList(p);
    if (!l0?.seat) return null;
    const here = hereOf(p);
    if (!here) return null;
    const unknown = await nodeCheck(p, here, l0);
    const l = readList(p)!;
    if (l.seat!.holder === here.did) {
      if (unknown !== null && nodeOf(p, here, l)) refuse('seat_unknown', unknownLine('watch', l, unknown));
      return { kind: 'seat', worker: p };
    }
    try { await handOverLeft(p); } catch (e) { note(`handover: ${(e as Error).message}; again at the next start`); }
    return { kind: 'standby', device: here.file, worker: p, operator: l.operator };
  }
  const l = readList(p);
  if (!l?.cluster || !l.seat) return null;
  let self: string;
  try { self = did(load(p).genesis); } catch { return null; }
  if (l.operator === self) return null;
  const worker = fullHere(l.operator, p);
  if (l.seat.holder === self) return worker ? { kind: 'seat', worker } : null;
  if (worker) { try { await handOverLeft(worker); } catch (e) { note(`handover: ${(e as Error).message}; again at the next start`); } }
  return { kind: 'standby', device: p, worker, operator: l.operator };
}

/**
 * Whose operators a node's own file serves under (host: the operator's contact): a cluster node's file (its list names the
 * worker, not itself) → the worker's file beside it (FULL), else null (a SAFE node: none here); anything else → the file
 * itself. No side effect (clusterRole may take device messages).
 */
export function operatorsFileOf(path: string): string | null {
  const p = resolve(path);
  if (clusterOf(p)) return p;
  const l = readList(p);
  if (!l?.cluster) return p;
  try { if (l.operator === did(load(p).genesis)) return p; } catch { return p; }
  return fullHere(l.operator, p);
}

/** Outgoing messages of a standby node, held until the seat takes them (<device>.seat-out/<rid>.json): its CLI's, sent by its watcher. */
const seatOutDir = (device: string): string => device.replace(/\.json$/, '') + '.seat-out';
type SeatOut = { rid: string; to: string; name: string; content: string; label: string; at: number };
/** A held post in a home group (group-send messages: one, or a file's parts), its line for this node's history. */
type SeatOutGroup = { rid: string; group: string; name: string; text: string; msgs: Mod[]; at: number };
/**
 * A standby's message through the seat (CLUSTER.md "Standbys"): `send` to the worker DID, which the seat (whichever node holds it) reads
 * and sends as the worker. It waits at the relay while the seat is off, and goes when a seat comes back, this node's too after a take.
 * → its rid, and whether the seat is online as this device sees it.
 */
export async function seatSend(c: unknown, device: string, x: { to: string; name: string; content: string; label?: string; rid?: string }): Promise<{ rid: string; status: string; seat: string | null; online: boolean | null; last_seen: number | null }> {
  const mi = await contactModule<Mod>('mirror'), l = readList(device), rid = x.rid ?? (mi.rid() as string);
  if (!l) refuse('device_list', 'this node has no list yet: device sync --identity first');
  let status = 'sent';
  try { await sendDevice(c, l!.operator, mi.sendMessage({ rid, to: x.to, label: x.label ?? '', content: x.content })); } catch (e) { if (!/queued/.test((e as Error).message)) throw e; status = 'queued'; }
  appendHistory(device, [{ kind: 'out', did: x.to, name: x.name, id: rid, text: x.content, label: x.label ?? '', status: 'waiting' }]);
  const ct = (dc(c).contacts().contacts as { did: string; online?: boolean | null; last_seen?: number | null }[]).find((y) => y.did === l!.operator);
  return { rid, status, seat: l!.seat ? nameOf(l!, l!.seat.holder) : null, online: ct?.online ?? null, last_seen: ct?.last_seen ?? l!.devices.find((d) => d.did === l!.seat?.holder)?.seen ?? null };
}
/** The held outgoing messages of a standby, sent now through carrier c (its watcher's). → how many went. */
export async function flushSeatOut(c: unknown, device: string, said: (s: string) => void = note): Promise<number> {
  const dir = seatOutDir(device);
  let fs: string[] = [];
  try { fs = readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return 0; }
  let n = 0;
  for (const f of fs) {
    try {
      const x = JSON.parse(readFileSync(join(dir, f), 'utf8')) as SeatOut | SeatOutGroup;
      const r = 'msgs' in x ? await seatGroupSend(c, device, x) : await seatSend(c, device, x);
      rmSync(join(dir, f), { force: true });
      n++;
      if (r.online === false) said(`the seat (${r.seat ?? '?'}) is offline: ${'msgs' in x ? `a post in ${x.name}` : `a message to ${x.name}`} waits at the relay for it (it goes when the seat is back, or once this node takes the seat)`);
    } catch (e) { said(`a held message (${f}): ${(e as Error).message}; tried again at the next round`); break; }
  }
  return n;
}
/** The seat: what its own node held as a standby (seat-out), sent as the worker. → how many. */
async function flushHeldAsSeat(c: unknown, device: string): Promise<number> {
  const dir = seatOutDir(device);
  let fs: string[] = [];
  try { fs = readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return 0; }
  let n = 0;
  for (const f of fs) {
    try {
      const x = JSON.parse(readFileSync(join(dir, f), 'utf8')) as SeatOut | SeatOutGroup;
      if ('msgs' in x) {
        const H = await contactModule<Mod>('group2'), mi = await contactModule<Mod>('mirror'), gf = H['groups2Path'](operatorsFileOf(device) ?? device) as string, m0 = mi.readGroupSend(x.msgs[0]);
        if (m0['file'] !== undefined) {
          const f0 = m0['file'] as Mod, bytes = new Uint8Array(Buffer.concat(x.msgs.map((y) => Buffer.from(String(y['data']), 'base64url'))));
          await H['sendFile']({ carrier: c, file: gf, group: x.group, name: f0['name'], type: f0['type'], bytes, ...(m0['text'] && { text: m0['text'] }), ...(m0['re'] && { re: m0['re'] }) });
        } else await H['send']({ carrier: c, file: gf, group: x.group, text: m0['text'], ...(m0['re'] && { re: m0['re'] }), mentions: m0['mentions'] ?? [] });
        rmSync(join(dir, f), { force: true });
        n++;
        continue;
      }
      await dc(c).send(x.to, x.content, { label: x.label, rid: x.rid });
      rmSync(join(dir, f), { force: true });
      n++;
    } catch (e) { if (/queued/.test((e as Error).message)) { rmSync(join(dir, f), { force: true }); n++; } else break; }
  }
  return n;
}
/** A standby's post in a home group through the seat: its group-send message(s) to the worker DID; its line here, waiting. */
export async function seatGroupSend(c: unknown, device: string, x: SeatOutGroup): Promise<{ rid: string; status: string; seat: string | null; online: boolean | null; last_seen: number | null }> {
  const l = readList(device);
  if (!l) refuse('device_list', 'this node has no list yet: device sync --identity first');
  let status = 'sent';
  for (const m of x.msgs) { try { await sendDevice(c, l!.operator, m); } catch (e) { if (!/queued/.test((e as Error).message)) throw e; status = 'queued'; } }
  appendHistory(device, ({ ids }) => (ids.has(x.rid) ? [] : [{ kind: 'group', dir: 'out', gid: x.group, did: l!.operator, name: null, id: x.rid, text: x.text, label: '', status: 'waiting' }]));
  const ct = (dc(c).contacts().contacts as { did: string; online?: boolean | null; last_seen?: number | null }[]).find((y) => y.did === l!.operator);
  return { rid: x.rid, status, seat: l!.seat ? nameOf(l!, l!.seat.holder) : null, online: ct?.online ?? null, last_seen: ct?.last_seen ?? l!.devices.find((d) => d.did === l!.seat?.holder)?.seen ?? null };
}
/**
 * A standby node of a cluster worker, read here without a login (its list, as last taken): the device file, the worker's
 * file beside it (FULL) and the seat's name and epoch; null when this is no standby (no cluster, no seat, or the seat here).
 */
export function standbyHere(path: string): { device: string; worker: string | null; operator: string; seat: string; epoch: number } | null {
  const p = resolve(path);
  if (clusterOf(p)) {
    const l = readList(p), here = hereOf(p);
    if (!l?.seat || !here || l.seat.holder === here.did) return null;
    return { device: here.file, worker: p, operator: l.operator, seat: nameOf(l, l.seat.holder), epoch: l.seat.epoch };
  }
  const l = readList(p);
  if (!l?.cluster || !l.seat) return null;
  let self: string;
  try { self = did(load(p).genesis); } catch { return null; }
  if (l.operator === self || l.seat.holder === self) return null;
  return { device: p, worker: fullHere(l.operator, p), operator: l.operator, seat: nameOf(l, l.seat.holder), epoch: l.seat.epoch };
}
type NodeGroup = { gid: string; name: string; kind: number; home: string | null; members: string[]; admins: string[] };
/** The groups of a standby node as the seat's records name them (group/<gid>). */
async function nodeGroups(device: string, operator: string): Promise<NodeGroup[]> {
  const sy = await contactModule<Sync>('sync'), st = readRecords(sy, device, operator) as { records: Record<string, { del?: boolean; val: Mod | null }> };
  return Object.entries(st.records).filter(([k, r]) => k.startsWith('group/') && r.del !== true && r.val).map(([k, r]) => ({ gid: k.slice(6), name: String(r.val!['name'] ?? 'a group'), kind: Number(r.val!['kind']) || 1,
    home: typeof r.val!['home'] === 'string' ? r.val!['home'] : null, members: Array.isArray(r.val!['members']) ? r.val!['members'] as string[] : [], admins: Array.isArray(r.val!['admins']) ? r.val!['admins'] as string[] : [] }));
}
/** A group of this node by gid, a gid's first 8 or more characters, or its name (one only). */
function pickGroup(gs: NodeGroup[], g: string, device: string): NodeGroup {
  const hit = gs.filter((x) => x.gid === g || (g.length >= 8 && x.gid.startsWith(g)) || x.name === g);
  if (hit.length > 1) refuse('group_unknown', `${hit.length} groups here are called ${JSON.stringify(g)}: use the gid (group list)`);
  return hit[0] ?? refuse('group_unknown', `no group ${JSON.stringify(g)} among this node's groups (the seat's records): device sync --identity ${device} takes them`);
}
/** This node's history (the seat's mirror), its status lines applied to the lines they name. */
function nodeHistory(device: string): Mod[] {
  let lines: Mod[] = [];
  try { lines = readFileSync(historyPath(device), 'utf8').split('\n').filter(Boolean).map((y) => JSON.parse(y) as Mod); } catch {}
  const byId = new Map<string, Mod>(), outv: Mod[] = [];
  for (const y of lines) {
    if (y['kind'] === 'status') { const m = byId.get(String(y['id'])); if (m) { m['status'] = y['status']; if (typeof y['mid'] === 'string') m['mid'] = y['mid']; if (y['code']) m['code'] = y['code']; } continue; }
    if (typeof y['id'] === 'string') byId.set(y['id'], y);
    outv.push(y);
  }
  return outv;
}
/**
 * `group list` and `group show` on a standby node (sigelo-agent-group.ts): read from this node's records and history, as the seat
 * mirrored them; nothing logs in. → null when this is no standby.
 */
export async function standbyGroupsRead(path: string, g?: string): Promise<null | { seat: string; device: string; watcher: boolean; groups?: (NodeGroup & { messages: number })[]; group?: NodeGroup; messages?: Mod[] }> {
  const sb = standbyHere(path);
  if (!sb) return null;
  const gs = await nodeGroups(sb.device, sb.operator), hist = nodeHistory(sb.device).filter((y) => y['kind'] === 'group');
  const sy = await contactModule<Sync>('sync'), st = readRecords(sy, sb.device, sb.operator) as { records: Record<string, { del?: boolean; val: Mod | null }> };
  const nameOfDid = (d: string): string | null => { const v = st.records[`contact/${d}`]?.val; return typeof v?.['name'] === 'string' ? v['name'] : null; };
  const base = { seat: sb.seat, device: sb.device, watcher: lockHolder(sb.device) !== null };
  if (g === undefined) return { ...base, groups: gs.map((x) => ({ ...x, messages: hist.filter((y) => y['gid'] === x.gid).length })) };
  const gr = pickGroup(gs, g, sb.device);
  return { ...base, group: gr, messages: hist.filter((y) => y['gid'] === gr.gid).map((y) => ({ mid: y['mid'] ?? null, ...(y['dir'] === 'out' && y['status'] !== undefined && { status: y['status'] }), from: y['did'], name: y['dir'] === 'out' ? 'you' : y['name'] ?? nameOfDid(String(y['did'])) ?? String(y['did']).slice(-8),
    mine: y['dir'] === 'out', text: y['text'], iat: y['iat'] ?? null, at: y['at'] ?? null })) };
}
/**
 * `group send` on a standby node (sigelo-agent-group.ts): the post goes to the seat as a device message (group-send), never a
 * login as the worker; the seat posts it as the worker and mirrors it back. A file in parts (mirror.mjs GROUP_PART). Beside this
 * node's watcher it is held for it (<device>.seat-out) and the watcher sends it now. → exit code, or null when this is no standby.
 */
export async function standbyGroupOut(path: string, x: { group: string; text?: string; re?: string; mentions?: string[]; file?: { name: string; type: string; bytes: Uint8Array } }): Promise<number | null> {
  if (!standbyHere(path)) return null;
  const role = await clusterRole(path);
  if (role?.kind !== 'standby') return null;
  const device = role.device, l = readList(device)!, mi = await contactModule<Mod>('mirror');
  const gr = pickGroup(await nodeGroups(device, l.operator), x.group, device);
  if (gr.kind !== 2) refuse('group_standby', `${gr.name} is a group of contacts: post in it at the seat (${nameOf(l, l.seat!.holder)})`);
  const rid = mi.rid() as string, msgs: Mod[] = [];
  if (x.file) {
    const b = x.file.bytes, size = b.length, part = mi.GROUP_PART as number, sha256 = createHash('sha256').update(b).digest('hex');
    if (size > (mi.GROUP_FILE_MAX as number)) refuse('file_too_large', `${x.file.name} is ${size} bytes: a file in a group is at most 8 MiB`);
    const parts = Math.ceil(size / part);
    for (let i = 0; i < parts; i++) msgs.push(mi.groupSendMessage({ rid, group: gr.gid, file: { name: x.file.name, type: x.file.type, size, sha256 }, part: i, parts, data: Buffer.from(b.subarray(i * part, (i + 1) * part)).toString('base64url'),
      ...(x.text !== undefined && x.text.trim() !== '' && { text: x.text }), ...(x.re !== undefined && { re: x.re }) }));
  } else msgs.push(mi.groupSendMessage({ rid, group: gr.gid, text: x.text, ...(x.re !== undefined && { re: x.re }), ...(x.mentions?.length && { mentions: x.mentions }) }));
  const text = x.file ? `file ${x.file.name} (${x.file.bytes.length} bytes)${x.text ? `: ${x.text}` : ''}` : x.text!;
  const held: SeatOutGroup = { rid, group: gr.gid, name: gr.name, text, msgs, at: nowS() }, seatName = nameOf(l, l.seat!.holder);
  if (lockHolder(device) !== null) {
    const dir = seatOutDir(device);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writePrivate(join(dir, `${Date.now()}-${rid}.json`), JSON.stringify(held));
    writeFileSync(kickPath(device), String(Date.now()), { mode: 0o600 });
    note(`a standby node: the post in ${gr.name} is held for this node's watcher, which sends it through ${seatName}; ${seatName} posts it as the worker, and it comes back here with the group's mirror`);
    out({ rid, group: gr.gid, name: gr.name, via: 'seat', seat: seatName, status: 'held' });
    return 0;
  }
  holderFor(device, 'group send through the seat');
  let r: Awaited<ReturnType<typeof seatGroupSend>> | undefined;
  const h = await receive(device, 0, false, async (c) => { r = await seatGroupSend(c, device, held); });
  for (const e of h.refused) note(`device: ${e}`);
  if (!r) { note(`offline${h.offline ? `: ${h.offline}` : ''}: nothing sent; try again`); return 1; }
  if (r.online === false) note(`the seat (${seatName}) is offline${r.last_seen ? ` since ${until(r.last_seen)}` : ''}: your post waits at the relay; it goes when ${seatName} is back, or once this node takes the seat`);
  else note(`a standby node: posted through ${seatName}, which posts it in ${gr.name} as the worker; device sync --identity ${device} shows it here once the seat mirrored it`);
  out({ rid: r.rid, group: gr.gid, name: gr.name, via: 'seat', seat: seatName, status: r.online === false ? 'held' : r.status });
  return 0;
}
/** A contact of a standby node: by name or DID among its records (from the seat). */
function nodeContact(device: string, operator: string, who: string): Promise<{ did: string; name: string }> {
  return contactModule<Sync>('sync').then((sy) => recordContact(readRecords(sy, device, operator) as never, who));
}
/**
 * `send` or `reply` on a standby node of a cluster (sigelo-agent-contact.ts, at seat_elsewhere): through the seat, never a login as the
 * worker. reply: the message's sender, from this node's history (the seat's mirror). Beside the node's watcher it is held for it
 * (<device>.seat-out) and the watcher sends it now; else sent here on the device's own session. → exit code (0 sent or held).
 */
export async function standbyOut(path: string, x: { to?: string; re?: string; text: string; label?: string }): Promise<number | null> {
  const role = await clusterRole(path);
  if (role?.kind !== 'standby') return null;
  const device = role.device, l = readList(device)!;
  let to: { did: string; name: string };
  if (x.re !== undefined) {
    let line: Mod | undefined;
    try { line = readFileSync(historyPath(device), 'utf8').split('\n').filter(Boolean).map((y) => JSON.parse(y) as Mod).find((y) => y['kind'] === 'in' && y['mid'] === x.re); } catch {}
    if (!line) refuse('reply_unknown', `no message ${x.re} in this node's history (the seat's mirror): device sync --identity ${device} first`);
    to = { did: String(line!['did']), name: String(line!['name'] ?? line!['did']) };
  } else to = await nodeContact(device, l.operator, x.to!);
  const label = x.label ?? (x.re !== undefined ? 'reply' : '');
  const seatName = l.seat ? nameOf(l, l.seat.holder) : 'the seat';
  if (lockHolder(device) !== null) {
    const mi = await contactModule<Mod>('mirror'), rid = mi.rid() as string, dir = seatOutDir(device);
    mi.sendMessage({ rid, to: to.did, label, content: x.text });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writePrivate(join(dir, `${Date.now()}-${rid}.json`), JSON.stringify({ rid, to: to.did, name: to.name, content: x.text, label, at: nowS() } satisfies SeatOut));
    writeFileSync(kickPath(device), String(Date.now()), { mode: 0o600 });
    note(`a standby node: held for this node's watcher, which sends it through ${seatName}; ${seatName} sends it as the worker`);
    out({ rid, to: to.did, name: to.name, via: 'seat', seat: seatName, status: 'held' });
    return 0;
  }
  holderFor(device, 'send through the seat');
  let r: Awaited<ReturnType<typeof seatSend>> | undefined;
  const h = await receive(device, 0, false, async (c) => { r = await seatSend(c, device, { to: to.did, name: to.name, content: x.text, label }); });
  for (const e of h.refused) note(`device: ${e}`);
  if (!r) { note(`offline${h.offline ? `: ${h.offline}` : ''}: nothing sent; try again`); return 1; }
  if (r.online === false) note(`the seat (${seatName}) is offline${r.last_seen ? ` since ${until(r.last_seen)}` : ''}: your message waits at the relay; it goes when ${seatName} is back, or once this node takes the seat (device seat take --force, by hand)`);
  else note(`a standby node: sent through ${seatName}, which sends it as the worker`);
  out({ rid: r.rid, to: to.did, name: to.name, via: 'seat', seat: seatName, status: r.online === false ? 'held' : r.status });
  return 0;
}

/** A standby's new incoming items from its history (the seat's mirror) past the cursor, as `inbox` gives a message, with their tier. */
export async function standbyItems(device: string): Promise<{ n: number; item: { type: string; id: string; from: string; name: string; contact: string; label: string; content: string; iat: number; received: number; tier: string; via: string } }[]> {
  const l = readList(device);
  if (!l) return [];
  const sy = await contactModule<Sync>('sync'), st = readRecords(sy, device, l.operator) as { records: Record<string, { del?: boolean; val: Mod | null }> };
  const cur = readCursor(device), outv: Awaited<ReturnType<typeof standbyItems>> = [];
  let lines: Mod[] = [];
  try { lines = readFileSync(historyPath(device), 'utf8').split('\n').filter(Boolean).map((y) => JSON.parse(y) as Mod); } catch {}
  for (const y of lines) {
    if (!(Number(y['n']) > cur) || y['kind'] !== 'in' || typeof y['mid'] !== 'string') continue;
    const v = st.records[`contact/${String(y['did'])}`]?.val;
    outv.push({ n: Number(y['n']), item: { type: y['file'] ? 'file' : 'message', id: y['mid'] as string, from: String(y['did']), name: String(y['name'] ?? v?.['name'] ?? y['did']), contact: String(y['name'] ?? v?.['name'] ?? y['did']),
      label: String(y['label'] ?? ''), content: String(y['text'] ?? ''), iat: Number(y['iat']) || 0, received: Number(y['at']) || 0, tier: String(v?.['tier'] ?? 'friend'), via: l.seat ? nameOf(l, l.seat.holder) : 'seat' } });
  }
  return outv;
}
const cursorPath = (device: string): string => device.replace(/\.json$/, '') + '.cluster-hooks.json';
const readCursor = (device: string): number => { try { return Number((JSON.parse(readFileSync(cursorPath(device), 'utf8')) as { n?: number }).n) || 0; } catch { return 0; } };
/** The standby's hooks cursor moved past history line n (handled, or not this node's to act on). */
export const advanceCursor = (device: string, n: number): void => { if (n > readCursor(device)) writePrivate(cursorPath(device), JSON.stringify({ n })); };
/** A history line count, for a node that starts acting: what came before is not handed on again. */
export function cursorToEnd(device: string): void {
  let n = 0;
  try { for (const y of readFileSync(historyPath(device), 'utf8').split('\n')) if (y) { try { n = Math.max(n, Number((JSON.parse(y) as Mod)['n']) || 0); } catch {} } } catch {}
  if (!existsSync(cursorPath(device))) writePrivate(cursorPath(device), JSON.stringify({ n }));
}
/** The list beside a file (the seat's or a node's), for hooks' ownership. */
export const listOf = (file: string): List | null => readList(file);

// ---------------------------------------------------------------- show-qr, list

async function showQr(f: Map<string, string>): Promise<number> {
  const op = principalOf(f.get('--identity'), 'device show-qr'), q = await contactModule<Qr>('qr');
  const p = ((): { qr: string; exp: number; name: string } | null => { try { return JSON.parse(readFileSync(qrPath(op), 'utf8')) as { qr: string; exp: number; name: string }; } catch { return null; } })();
  if (!p || !(p.exp > nowS())) { rmSync(qrPath(op), { force: true }); return refuse('device_qr', 'no online device code pending (it lives 10 minutes, while device add waits): sigelo-agent device add --name <n>'); }
  console.log(p.qr);
  show(q, p.qr, f.get('--png'), p.name);
  note(`device ${p.name}: good until ${until(p.exp)}`);
  return 0;
}

interface Row { name: string; rank: string; worker: number; did: string; original: string; via: string | null; added: number; paired: boolean; ours: boolean | null; tier: string | null;
  attested_until: number | null; revoked: number | null }
/** The devices of the roster as `device list` and the page show them, through carrier c (the operator's). */
async function rowsOf(op: string, c: unknown): Promise<{ rows: Row[]; signed: List | null }> {
  const k = readKeeper(op), { enrol } = await libs(), { K, recovery } = rootOf(k);
  const devices = Object.entries(k.workers).filter(([, w]) => w.placed === 'device');
  const me = load(op), dev = await contactModule<Dev>('device');
  let signed = readList(op);
  try { if (signed) dev.checkList(signed, { keys: [head(me).key], operator: did(me.genesis) }); } catch (e) { note(`device list: ${(e as Error).message}: not used`); signed = null; }
  const rows: Row[] = [], cc = c as { contacts(): { contacts: { did: string; revoked: boolean; ours: boolean; tier: string }[] }; observe(b: object): unknown };
  try {
    const cs = cc.contacts().contacts;
    for (const [i, w] of devices) {
      let ct = cs.find((x) => x.did === w.original && !x.revoked);
      // An offline device pairs through a plain invite: its attestation, which the operator issued, is
      // filed here once it has paired (ours).
      if (ct && !ct.ours && w.attestation) {
        const id = enrol.workerIdentity({ K, i: Number(i), n: w.n, recovery, attestation: w.attestation, issuer: head(me) });
        try { cc.observe({ v: 'sigelo/0', typ: 'bundle', genesis: id.genesis, rotations: id.rotations, bindings: [], attestations: id.attestations, issuers: id.issuers }); } catch {}
        ct = cc.contacts().contacts.find((x) => x.did === w.original && !x.revoked);
      }
      const e = signed?.devices.find((x) => x.worker === Number(i));
      rows.push({ name: w.name, rank: e?.rank ?? w.rank ?? 'safe', worker: Number(i), did: w.did, original: w.original, via: w.via ?? null, added: w.at, paired: !!ct, ours: ct?.ours ?? null, tier: ct?.tier ?? null,
        attested_until: w.attestation?.body.exp ?? null, revoked: e?.revoked ?? w.revoked ?? null });
    }
  } finally { K.fill(0); }
  return { rows, signed };
}

async function list(f: Map<string, string>): Promise<number> {
  const op = principalOf(f.get('--identity'), 'device list');
  readKeeper(op);
  const { lib } = await libs(), c = carrierFor(lib, op);
  let r: Awaited<ReturnType<typeof rowsOf>>;
  try { r = await rowsOf(op, c); } finally { await c.stop(); }
  const { rows, signed } = r;
  if (f.has('--json')) out({ devices: rows, list: signed ? { seq: signed.seq, iat: signed.iat } : null });
  else if (rows.length === 0) note('no devices yet: sigelo-agent device add --name <n>');
  else for (const r of rows) console.log(`${r.name.padEnd(20)} ${r.rank}  worker ${r.worker}  ${r.did}  ${r.revoked ? `revoked ${until(r.revoked)}` : r.paired ? `paired, ${r.tier}` : 'not paired yet'}  (${r.via}, ${until(r.added)})`);
  return 0;
}

// ---------------------------------------------------------------- revoke, sync (the operator)

/** The operator: device messages taken (wiped answers: the device is forgotten; seat-ask: the seat goes to the asker; sync and state-ask: seatRecords). → the names forgotten, and to whom the seat went. */
type Gone = string[] & { gave?: string; records?: { took: number; sent: number; states: number; refused: number } };
async function onOperator(c: unknown, op: string, dev: Dev, said: (s: string) => void = note, taken?: DevMsg[], fx: SeatEffects = fileEffects(op, c)): Promise<Gone> {
  const list = readList(op), gone: Gone = [], recs: DevMsg[] = [];
  for (const m of taken ?? dc(c).takeDevices()) {
    const d = list?.devices.find((x) => x.did === m.from);
    try {
      const x = dev.readMessage(m.content) as DevMsg['content'];
      // A cluster worker's operator orders (the app's Take the seat, its failover switch): acted on at the seat (CLUSTER.md).
      if (x.typ === 'order') {
        if (gone.gave !== undefined) refuse('seat_elsewhere', `an order from ${m.name}, but the seat went to ${gone.gave} already`);
        const to = await takeOrder(c, op, dev, m, x as Mod, said);
        if (to) {
          const r = await giveSeat(c, op, dev, to, false);
          gone.gave = to.name;
          said(`the seat went to ${to.name} (the operator's order; epoch ${r.epoch}, the snapshot ${r.route}): this node no longer logs in as the worker`);
        }
        continue;
      }
      if (!d) refuse('device_from', `a device message from ${m.name} (${m.from}), not a device of your list: ignored`);
      if (dev.keepRefuses(d, x.typ)) {
        const rid = (x as Mod)['rid'];
        if ((x.typ === 'send' || x.typ === 'group-send') && typeof rid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(rid)) await sendDevice(c, d!.did, (await contactModule<Mod>('mirror')).sentMessage({ rid, status: 'refused', check: dev.KEEP_ONLY }) as object);
        refuse(dev.KEEP_ONLY as string, `${x.typ}${x.typ === 'call' && (x as Mod)['page'] !== undefined ? ' {page}' : ''} from ${d!.name}, a backup-only device: refused`);
      }
      if (x.typ === 'seat-ask') {
        if (gone.gave !== undefined) refuse('seat_elsewhere', `${d!.name} asks for the seat, but it went to ${gone.gave} already`);
        if (d!.revoked !== undefined || d!.rank !== 'full') refuse('device_seat', `${d!.name} asks for the seat, but it is not a live FULL device: ignored`);
        const cur = readList(op), here = hereOf(op);
        if (!cur?.seat || !here || cur.seat.holder !== here.did) refuse('seat_elsewhere', `${d!.name} asks for the seat, but this machine does not hold it`);
        const r = await giveSeat(c, op, dev, d!, false);
        gone.gave = d!.name;
        said(`the seat went to ${d!.name} (it asked; epoch ${r.epoch}, the snapshot ${r.route}): this machine no longer logs in as you`);
        continue;
      }
      if (x.typ === 'sync' || x.typ === 'state-ask') {
        // Records only from a live device of the list (multi-device §6).
        if (d!.revoked !== undefined) refuse('device_revoked', `${x.typ} from ${d!.name}, revoked: ignored`);
        if ((x as Mod)['failover'] === 1 && readSeatLocal(op).failover_ok?.[m.from] !== 1) writeSeatLocal(op, (y) => { (y.failover_ok ??= {})[m.from] = 1; });
        recs.push(m);
        continue;
      }
      // A standby's call signalling (multi-device, call.mjs): the seat's page takes it first; with no page here nothing rings.
      if (x.typ === 'call') continue;
      // Get again among my devices (design/storage.md §6): the seat's page's too; with no page here there is no ask to answer.
      if (x.typ === 'file-ask' || x.typ === 'file-have') continue;
      // A standby's topic step (design/topics.md §2): the seat's page's; with no page here it waits for one.
      if (x.typ === 'topic-ask') continue;
      // Multi-device M2: a standby's send, fetch, or an old seat's handover (live devices only, SAFE too: decision E).
      if (x.typ === 'send' || x.typ === 'fetch' || x.typ === 'handover') {
        if (d!.revoked !== undefined) refuse('device_revoked', `${x.typ} from ${d!.name}, revoked: ignored`);
        if (gone.gave !== undefined) refuse('seat_elsewhere', `${x.typ} from ${d!.name}, but the seat went to ${gone.gave}`);
        await seatAct(c, op, d!, x as Mod, fx, said);
        continue;
      }
      // A standby's post in a home group (agent seats): posted here as you, its answer `sent`, the post mirrored.
      if (x.typ === 'group-send') {
        const rid = (x as Mod)['rid'], mi = await contactModule<Mod>('mirror');
        const no = async (check: string, why: string): Promise<never> => { if (typeof rid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(rid)) await sendDevice(c, d!.did, mi.sentMessage({ rid, status: 'refused', check }) as object); return refuse(check, why); };
        if (d!.revoked !== undefined) await no('device_revoked', `group-send from ${d!.name}, revoked: ignored`);
        if (gone.gave !== undefined) await no('seat_elsewhere', `group-send from ${d!.name}, but the seat went to ${gone.gave}`);
        await seatGroup(c, op, d!, x as Mod, said);
        continue;
      }
      if (x.typ !== 'wiped') refuse('device_message', `${x.typ} from ${d!.name}: only wiped, seat-ask, sync, state-ask, send, group-send, fetch and handover go this way`);
      if (d!.revoked === undefined) refuse('device_wipe', `${d!.name} says it wiped itself, but it is not revoked: ignored`);
      await dc(c).forget(m.from);
      writeKeeper(op, (k) => { if (k.workers[d!.worker]) k.workers[d!.worker]!.revoked ??= d!.revoked; });
      gone.push(d!.name);
      said(`${d!.name} wiped its keys and is forgotten`);
    } catch (e) { said(`device: ${(e as Error).message}`); }
  }
  if (recs.length && gone.gave === undefined) {
    try { gone.records = await seatRecords(c, op, recs, { said, fx }); } catch (e) { said(`records: ${(e as Error).message}`); }
  }
  return gone;
}

/** The operator's revocation up to the wait: the list and roster marked; --lost: forgotten and the list
 *  pushed; else the wipe sent and the list pushed to the others. Through carrier c (the CLI's or the page's). */
async function revokeStart(op: string, c: unknown, name: string, lost: boolean, dev: Dev): Promise<{ d: Entry; list: List; k: Keeper; forgot: boolean; synced: number }> {
  const cur = readList(op) ?? bumpList(op, dev, (ds) => ds);
  const d = cur.devices.find((x) => x.name === name) ?? refuse('device_unknown', `no device ${JSON.stringify(name)}: sigelo-agent device list`);
  if (d.revoked !== undefined && !lost) refuse('device_revoked', `${name} was revoked already; lost? sigelo-agent device revoke ${name} --lost`);
  const t = nowS(), list = d.revoked !== undefined ? cur : bumpList(op, dev, (ds) => dev.revokeIn(ds, name, t) as Entry[]);
  const k = writeKeeper(op, (x) => { if (x.workers[d.worker]) x.workers[d.worker]!.revoked ??= t; });
  // No more mirror to it from now (not only from the next seat round): what comes in meanwhile does not queue for it.
  const car = dc(c);
  if (typeof car.mirrorTo === 'function') syncMirror(c, car.mirrorTo().filter((x) => x !== d.did));
  let forgot = false, synced: number;
  if (lost) {
    try { await dc(c).forget(d.did); forgot = true; } catch (e) { if ((e as { check?: string }).check !== 'not_contact') throw e; }
    synced = await pushList(c, list, op);
  } else {
    try { await sendDevice(c, d.did, { v: 'sigelo-device/1', typ: 'wipe', devices: list }); } catch (e) { note(`${name} is not reachable (${(e as Error).message}): doubtful? sigelo-agent device revoke ${name} --lost`); }
    synced = await pushList(c, list, op, 'list', [d.did]);
  }
  return { d, list, k, forgot, synced };
}
/** --lost: the steps of 9.2, those done and those needing the words. */
function stepsOf(op: string, dev: Dev, d: Entry, k: Keeper): { now: string[]; words: string[] } {
  if (clusterOf(op)) {
    // A cluster node (agent seats): no words here; a FULL node held the worker's key, so its operator rotates the worker.
    const i = (load(op) as Store & { enrolled?: { worker?: number | null } }).enrolled?.worker;
    return { now: [`${d.name} marked revoked in the worker's list, its DID forgotten: it gets nothing more from the seat`],
      words: d.rank === 'full' ? [`the worker's key may be alive on ${d.name}: its operator, on their own computer: sigelo-agent enrol --restore ${i ?? '<i>'} --rotate (CLUSTER.md "A stolen node"), then the nodes are added again`] : [] };
  }
  const w = k.workers[d.worker];
  const until = new Date(((w?.attestation?.body.exp ?? (d.added + dev.DEVICE_DAYS * 86400))) * 1000).toISOString().slice(0, 10);
  return dev.lostSteps({ d, n: w?.n ?? 0, j: k.keeper, opN: k.me?.n ?? load(op).rotations.length, until }) as { now: string[]; words: string[] };
}

/** device revoke <name> [--lost]: 9.1 (wipe a reachable device) or 9.2's steps without words. */
async function revoke(name: string | undefined, f: Map<string, string>): Promise<number> {
  const op = principalOf(f.get('--identity'), 'device revoke'), lost = f.has('--lost'), wait = seconds(f.get('--wait'), 30);
  if (name === undefined) throw usageError('device revoke <name>: which device (device list names them)');
  const dev = await contactModule<Dev>('device');
  const w = await viaWatcher(op, 'device revoke', 'revoke', { name, lost });
  if (w !== null) {
    const steps = w['steps'] as { now: string[]; words: string[] } | undefined;
    if (steps) { for (const x of steps.now) note(`done: ${x}`); steps.words.forEach((x, n) => note(`  ${n + 1}. ${x}`)); }
    out(w); return 0;
  }
  await seatGate(op, 'device revoke');
  const cur = readList(op) ?? bumpList(op, dev, (ds) => ds);
  if (!cur.devices.some((x) => x.name === name)) refuse('device_unknown', `no device ${JSON.stringify(name)}: sigelo-agent device list`);
  const { lib } = await libs(), c = carrierFor(lib, op);
  let wiped = false, r: Awaited<ReturnType<typeof revokeStart>>;
  try {
    r = await revokeStart(op, c, name, lost, dev);
    if (!lost) {
      const end = Date.now() + wait * 1000;
      while (!wiped && Date.now() < end) {
        const b = await dc(c).inbox({ wait: Math.max(1, Math.ceil((end - Date.now()) / 1000)) });
        report(op, { delivered: [], placed: [], refused: [], sent: [], rest: { messages: b.messages, events: b.events, dropped: b.dropped } });
        wiped = (await onOperator(c, op, dev)).includes(name);
        if (b.offline !== undefined) { note(`offline: ${b.offline}`); break; }
      }
      r.forgot = wiped;
      if (!wiped) note(`${name} has not answered within ${wait} s: it wipes itself at its next sigelo-agent device sync, and is forgotten here when it answers (device sync). Doubtful: device revoke ${name} --lost`);
    }
  } finally { await c.stop(); }
  const { d, list, k, forgot, synced } = r;
  const steps = lost ? stepsOf(op, dev, d, k) : null;
  if (steps) {
    for (const x of steps.now) note(`done: ${x}`);
    if (steps.words.length) note(clusterOf(op) ? 'for the worker\'s operator:' : d.rank === 'full' ? 'with your 25 words, in this order:' : 'with your 25 words, if you want:');
    steps.words.forEach((x, n) => note(`  ${n + 1}. ${x}`));
  }
  out({ device: name, rank: d.rank, worker: d.worker, revoked: list.devices.find((x) => x.name === name)!.revoked, lost, wiped, forgot, list: list.seq, synced, ...(steps && { steps }) });
  return 0;
}

/** device sync: the operator sends its list, snapshot and records to every live device and reads their answers; on a device (--identity), it sends its record edits and takes what came. */
async function sync(f: Map<string, string>): Promise<number> {
  const wait = seconds(f.get('--wait'), 0), id = f.get('--identity'), full = f.has('--full');
  if (id !== undefined && !existsSync(keeperPath(resolve(id)))) {
    const file = resolve(id);
    if (!existsSync(file)) throw usageError(`device sync: no identity at ${file}`);
    holderFor(file, 'device sync');
    let pushed = { sent: 0, asked: false }, reposted = false;
    const h = await receive(file, wait, full ? (x) => x.state !== undefined : false, async (c) => {
      pushed = await devicePush(c, file, full, true);
      try { reposted = await keepRepost(c, file); } catch (e) { note(`the kept copy: ${(e as Error).message}`); }
    });
    if (reposted) note('the seat has been silent a day: the kept copy is written to the relay again');
    say(h);
    if (h.offline !== undefined) { note(`offline: ${h.offline}`); return 1; }
    if (pushed.sent) note(`records: ${pushed.sent} edit(s) sent to the seat`);
    out({ list: h.list ?? readList(file)?.seq ?? null, full: !!h.material, wiped: !!h.wipe, refused: h.refused.length,
      records: { sent: pushed.sent, asked: pushed.asked, changed: h.records ?? 0, state: h.state ?? null }, kept: readKept(file).seq ?? null, reposted });
    return h.refused.length ? 1 : 0;
  }
  const op = principalOf(id, 'device sync'), dev = await contactModule<Dev>('device');
  holderFor(op, 'device sync');
  await seatGate(op, 'device sync');
  const list = readList(op) ?? bumpList(op, dev, (ds) => ds), { lib } = await libs(), c = carrierFor(lib, op);
  let synced = 0, gone: Gone = [], snaps = 0, renewed: string[] = [], records = { took: 0, sent: 0, states: 0, refused: 0 }, vault: number | null = null;
  try {
    const b = await dc(c).inbox({ wait });
    report(op, { delivered: [], placed: [], refused: [], sent: [], rest: { messages: b.messages, events: b.events, dropped: b.dropped } });
    if (b.offline !== undefined) { note(`offline: ${b.offline}`); return 1; }
    gone = await onOperator(c, op, dev);
    if (gone.gave === undefined) {
      const now = readList(op) ?? list;
      synced = await pushList(c, now, op, now.seat ? 'seat' : 'list');
      renewed = [...await renewDue(c, op, dev, f.has('--renew')), ...await renewWorkers(c, op, f.has('--renew'))];
      snaps = await pushSnapshots(c, op, dev, true);
      const r0 = gone.records, r1 = await seatRecords(c, op, [], { full });
      records = { took: (r0?.took ?? 0) + r1.took, sent: (r0?.sent ?? 0) + r1.sent, states: (r0?.states ?? 0) + r1.states, refused: (r0?.refused ?? 0) + r1.refused };
      try { await mirrorHomeGroups(c, op); } catch (e) { note(`home groups to the standbys: ${(e as Error).message}`); }
      try { vault = (await vaultRound(c, op))?.seq ?? null; } catch (e) { note(`the sealed copy: ${(e as Error).message}`); }
    }
  } finally { await c.stop(); }
  out({ list: (readList(op) ?? list).seq, synced, forgot: gone, ...(gone.gave !== undefined && { seat_to: gone.gave }), snapshots: snaps, renewed, records, vault });
  return 0;
}

// ---------------------------------------------------------------- the vault (multi-device M4, apps/contact/vault.mjs, design §4, §5)
//
// The parked copy at the relay, off by default (device vault on; the page's switch): the seat refreshes it on a change at
// most hourly and at least daily (vaultRound, at every seat round); V_j (worker VAULT_I of K_j, <operator>.vault-reader.json,
// attested anew at each refresh) takes the older copies only after the relay accepted every new part; each keep device (role keep) gets
// them as `vault` messages and keeps the newest (<device>.vault.json), and reposts them when the seat has been silent a day.
// A restore (keeper --from-words --restore) reads it as V_j with the words alone.

interface VaultLocal { v: string; on?: boolean; seq?: number; at?: number; hash?: string; size?: number; parts?: number; error?: string; tried?: number; restored?: number; epoch?: number }
const vaultLocalPath = (op: string): string => op.replace(/\.json$/, '') + '.vault.json';
export const readVaultLocal = (op: string): VaultLocal => { try { return JSON.parse(readFileSync(vaultLocalPath(op), 'utf8')) as VaultLocal; } catch { return { v: 'sigelo-vault-local/1' }; } };
function writeVaultLocal(op: string, fn: (x: VaultLocal) => void): VaultLocal {
  return withLock(vaultLocalPath(op), () => { const x = readVaultLocal(op); fn(x); save(vaultLocalPath(op), x as never); return x; });
}
const readerPath = (op: string): string => op.replace(/\.json$/, '') + '.vault-reader.json';
const VAULT_RETRY = 600, SEEN_EVERY = 6 * HOUR;
const vaultRelay = (c: unknown): string => (c as { relay: string }).relay;

/** V_j's identity beside the operator's (0600), attested by the operator for VAULT_DAYS, and a carrier on it. */
async function readerCarrier(op: string, relay: string): Promise<unknown> {
  const { lib, enrol } = await libs(), dev = await contactModule<Dev>('device'), va = await contactModule<Mod>('vault');
  const k = readKeeper(op), { K, recovery } = rootOf(k), me = load(op), t = nowS();
  try {
    const v = enrol.workerChain(K, dev.VAULT_I, 0, recovery) as { original: string; secret?: Uint8Array };
    v.secret?.fill(0);
    const attestation = enrol.operatorAttestation({ sign: signer(op, me).sign, iss: did(head(me)), sub: v.original, relay, now: t, days: dev.VAULT_DAYS });
    const id = va.readerIdentity({ K, recovery, attestation, issuer: head(me) }) as Store;
    withLock(readerPath(op), () => save(readerPath(op), { ...id, provider: 'file' } as never));
  } finally { K.fill(0); }
  return carrierFor(lib, readerPath(op), true);
}
/** What the copy holds that a refresh follows (seen stamps and iat aside): the list's devices and seat, the records. */
function vaultHash(l: List, records: unknown[]): string {
  const ds = l.devices.map(({ seen: _s, ...d }) => d as Entry);
  return createHash('sha256').update(JSON.stringify([ds, l.seat ?? null, records])).digest('hex');
}
/** The seat's records in their wire form (sync.mjs), for the copy: its files folded in first (as seatRecords folds them). */
async function wireRecords(c: unknown, op: string, l: List | null): Promise<unknown[]> {
  const sy = await contactModule<Sync>('sync'), me = did(load(op).genesis), here = hereOf(op), proj = await projectionOf(c, op, l, sy), t = nowS(), mk = await marketSide(c, op);
  const order = l?.devices.map((d) => d.did) ?? [], by = here?.did ?? me;
  const r = withRecords(sy, op, me, (st) => {
    sy.prune(st, t);
    sy.fold(st, proj, { by, now: t, order });
    const f = foldMarket(sy, st, mk, { by, now: t, order });
    // No picture in the copy: it stays small (a restore from it shows initials until the pictures come again).
    return { f, records: Object.values((st as { records: Record<string, Mod> }).records).filter((x) => !sy.picsOnly(x['k'])).map((x) => sy.wire(x)) };
  });
  r.f.after();
  return r.records;
}
/** V_j's files beside the operator's (its identity, its carrier's state), gone once a read or a refresh is done. */
function dropReader(op: string): void {
  const f = readerPath(op), base = basename(f).replace(/\.json$/, '');
  try { for (const x of readdirSync(dirname(f))) if (x === basename(f) || x.startsWith(`${base}.`)) rmSync(join(dirname(f), x), { recursive: true, force: true }); } catch {}
}
/**
 * The seat's list with `seen` stamped (the holder now, each device its last word here: the carrier's presence), signed anew
 * and pushed to every device when the holder's stamp is older than `every`. → the list as it stands.
 */
async function stampList(c: unknown, op: string, dev: Dev, every: number): Promise<List | null> {
  const l = readList(op), here = hereOf(op), t = nowS();
  if (!l?.seat || !here || l.seat.holder !== here.did) return l;
  const mine = l.devices.find((d) => d.did === here.did) as Entry & { seen?: number } | undefined;
  if (mine?.seen !== undefined && t - mine.seen < every) return l;
  const seen: Record<string, number> = {};
  for (const x of dc(c).contacts().contacts as unknown as { did: string; online?: boolean; last_seen?: number | null }[]) {
    if (x.online) seen[x.did] = t; else if (Number.isSafeInteger(x.last_seen)) seen[x.did] = x.last_seen!;
  }
  const next = bumpList(op, dev, (ds) => dev.stampSeen(ds, { holder: here.did, seen, now: t }) as Entry[]);
  save(listPath(here.file), next as never);
  await pushList(c, next, op, 'list');
  return next;
}
/** One part to a keep device: inline (base64) or as a sigelo-file/0 file first. */
async function sendPart(c: unknown, dev: Dev, to: string, part: Uint8Array, h: { j: number; seq: number; part: number; parts: number }, topic: string): Promise<void> {
  const sha256 = createHash('sha256').update(part).digest('hex'), meta = { v: 'sigelo-device/1', typ: 'vault', j: h.j, seq: h.seq, topic, part: h.part, parts: h.parts, sha256, size: part.length };
  if (part.length <= inlineMax(dev)) { await sendDevice(c, to, { ...meta, data: Buffer.from(part).toString('base64') }); return; }
  const dir = mkdtempSync(join(tmpdir(), 'sigelo-vault-')), f = join(dir, `sigelo-vault-${h.seq}-${h.part}.sgv`);
  try {
    writeFileSync(f, part, { mode: 0o600 });
    const r = await dc(c).sendFile(to, { bytes: new Uint8Array(readFileSync(f)), name: basename(f) });
    if (r.status === 'refused') refuse('device_vault', `the part was refused: ${JSON.stringify(r)}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  await sendDevice(c, to, { ...meta, file: basename(f) });
}
/**
 * The seat's refresh of the copy, when on and due (force: now): the list stamped, the body (list, records, the sealed
 * snapshot) sealed into parts, the seat writes, V_j takes the older copies, each keep device gets the parts. → what was written, or null.
 * A vault_pro refusal (a licence lapsed since the login) leaves the old copy; the tier notice with it pauses the switch.
 */
export async function vaultRound(c: unknown, op: string, force = false): Promise<{ seq: number; size: number; parts: number; dropped: number; keep: number } | null> {
  const t = nowS();
  if (clusterOf(op)) return null;
  const l0 = readList(op), here = hereOf(op);
  if (l0?.seat && here?.did !== l0.seat.holder) return null;
  // The seat moved here (an epoch after the first, not yet seen by the copy here): the switch and the counter follow it.
  if (l0?.seat && l0.seat.epoch > 1 && readVaultLocal(op).epoch !== l0.seat.epoch) await vaultProbe(c, op, l0.seat.epoch);
  const st = readVaultLocal(op);
  if (!st.on) return null;
  // Not on a Pro licence (the relay's word at the last login): no refresh, so the copy written before stays until it expires.
  if ((await contactModule<Mod>('vault')).vaultPro(c) === false) return null;
  if (!force && Number.isSafeInteger(st.at) && t - st.at! < 3600) return null;
  if (!force && Number.isSafeInteger(st.tried) && t - st.tried! < VAULT_RETRY) return null;
  const dev = await contactModule<Dev>('device'), va = await contactModule<Mod>('vault');
  const l1 = l0 ?? bumpList(op, dev, (ds) => ds), records = await wireRecords(c, op, l1), hash = vaultHash(l1, records);
  if (!force && !va.refreshDue(st, { now: t, hash })) return null;
  writeVaultLocal(op, (x) => { x.tried = t; });
  try {
    const l = (await stampList(c, op, dev, HOUR)) ?? l1, k = readKeeper(op);
    const { bytes } = await buildSnapshot(op, dev, l, false), seq = (st.seq ?? 0) + 1;
    const body = dev.vaultBody({ operator: l.operator, j: k.keeper, seq, iat: t, devices: l, records, snapshot: Buffer.from(bytes).toString('base64') });
    const { K } = rootOf(k);
    let parts: Uint8Array[], topic: string;
    try { parts = dev.sealVault(body, K) as Uint8Array[]; topic = dev.vaultTopic(K) as string; } finally { K.fill(0); }
    const reader = await readerCarrier(op, vaultRelay(c));
    let dropped = 0;
    try { ({ dropped } = await va.refreshVault({ seat: c, reader, relay: vaultRelay(c), topic, parts }) as { dropped: number }); } finally { await (reader as { stop(): Promise<void> }).stop(); dropReader(op); }
    const paired = new Set(dc(c).contacts().contacts.filter((x) => !x.revoked).map((x) => x.did));
    let keep = 0;
    for (const d of live(l).filter((x) => (x as Entry & { role?: string }).role === 'keep' && paired.has(x.did))) {
      try { for (const p of parts) await sendPart(c, dev, d.did, p, dev.readVaultHeader(p), topic); keep++; } catch (e) { note(`the copy to ${d.name}: not sent (${(e as Error).message})`); }
    }
    const size = parts.reduce((a, p) => a + p.length, 0);
    writeVaultLocal(op, (x) => { Object.assign(x, { seq, at: t, hash, size, parts: parts.length }, l.seat && { epoch: l.seat.epoch }); delete x.error; delete x.tried; });
    return { seq, size, parts: parts.length, dropped, keep };
  } catch (e) {
    writeVaultLocal(op, (x) => { x.error = (e as Error).message.slice(0, 200); });
    throw e;
  }
}
/**
 * A seat new to epoch `epoch`: V_j reads the copies at the relay without taking them; one sealed under R_j there (an earlier
 * seat kept the copy on) turns the switch on here (unless turned off here) and sets the counter past it. Once per epoch; a failed read tries again
 * at the next round.
 */
async function vaultProbe(c: unknown, op: string, epoch: number): Promise<void> {
  const va = await contactModule<Mod>('vault'), dev = await contactModule<Dev>('device'), { K } = rootOf(readKeeper(op));
  let topic: string, R: Uint8Array;
  try { topic = dev.vaultTopic(K) as string; R = dev.vaultKey(K) as Uint8Array; } finally { K.fill(0); }
  let top: number;
  try {
    const reader = await readerCarrier(op, vaultRelay(c));
    try { top = await va.probeVault(reader, { relay: vaultRelay(c), topic, R }) as number; } finally { await (reader as { stop(): Promise<void> }).stop(); dropReader(op); }
  } catch (e) { debug(e, { identity: op, relay: vaultRelay(c) }); return; } finally { R.fill(0); }
  writeVaultLocal(op, (x) => {
    x.epoch = epoch;
    // Turned off here before (device vault off): it stays off; the counter moves past the relay's either way.
    if (top > 0) { x.on ??= true; x.seq = Math.max(x.seq ?? 0, top); delete x.at; delete x.hash; }
  });
  if (top > 0 && readVaultLocal(op).on) note(`the sealed copy at the relay (copy ${top}, kept by the seat before): kept on here`);
}
/** The copy taken off the relay: V_j reads (and so deletes) every part there. → how many parts went. */
async function vaultDrop(c: unknown, op: string): Promise<number> {
  const va = await contactModule<Mod>('vault'), dev = await contactModule<Dev>('device'), { K } = rootOf(readKeeper(op));
  let topic: string;
  try { topic = dev.vaultTopic(K) as string; } finally { K.fill(0); }
  const reader = await readerCarrier(op, vaultRelay(c));
  try { return (await va.readVault(reader, { relay: vaultRelay(c), topic, quietMs: 800, waitMs: 5000 }) as unknown[]).length; } finally { await (reader as { stop(): Promise<void> }).stop(); dropReader(op); }
}

// A keep device's copy (<device>.vault.json): the newest parts, when the seat last spoke, when it last reposted.
interface Kept { v: string; topic?: string; j?: number; seq?: number; parts?: string[]; heard?: number; posted?: number }
const keptPath = (file: string): string => file.replace(/\.json$/, '') + '.vault.json';
const readKept = (file: string): Kept => { try { return JSON.parse(readFileSync(keptPath(file), 'utf8')) as Kept; } catch { return { v: 'sigelo-vault-kept/1' }; } };
/** A part from the seat kept when it is of the newest copy (a newer seq starts a new one). */
function keepPart(file: string, dev: Dev, x: Mod, bytes: Uint8Array): void {
  const h = dev.readVaultHeader(bytes) as { j: number; seq: number; part: number; parts: number };
  if (h.seq !== x['seq'] || h.part !== x['part'] || h.parts !== x['parts'] || h.j !== x['j']) refuse('device_vault', 'the part is not the one its message names');
  withLock(keptPath(file), () => {
    const k = readKept(file);
    if ((k.seq ?? 0) > h.seq) return;
    if (k.seq !== h.seq) Object.assign(k, { topic: x['topic'], j: h.j, seq: h.seq, parts: Array.from({ length: h.parts }, () => '') });
    k.parts![h.part] = Buffer.from(bytes).toString('base64');
    k.heard = nowS();
    save(keptPath(file), k as never);
  });
}
/** A keep device: its copy written back to the topic when the seat has been silent a day (at most weekly). → whether it went. */
async function keepRepost(c: unknown, file: string): Promise<boolean> {
  if (!existsSync(keptPath(file))) return false;
  const k = readKept(file), va = await contactModule<Mod>('vault'), t = nowS();
  const parts = (k.parts ?? []).filter((p) => p !== ''), whole = parts.length === (k.parts?.length ?? -1);
  const silence = Number(process.env['SIGELO_KEEP_SILENCE_S'] ?? NaN), o = Number.isSafeInteger(silence) && silence >= 0 ? { silence, every: silence } : {};
  if (!whole || !va.repostDue({ ...k, parts }, t, o) || typeof k.topic !== 'string') return false;
  const r = await va.publishVault(c, { relay: vaultRelay(c), topic: k.topic, parts: parts.map((p) => new Uint8Array(Buffer.from(p, 'base64'))) }) as { code: string }[];
  if (r.length) { note(`the kept copy: not reposted (${r.map((x) => x.code).join(', ')})`); return false; }
  withLock(keptPath(file), () => { const x = readKept(file); x.posted = t; save(keptPath(file), x as never); });
  return true;
}
/** When this device last heard its seat (any device message from it): a keep device's silence clock. */
function heardSeat(file: string): void {
  if (!existsSync(keptPath(file))) return;
  withLock(keptPath(file), () => { const x = readKept(file); x.heard = nowS(); save(keptPath(file), x as never); });
}

/** sigelo-agent device vault [status | on | off | refresh]: the parked copy at the relay, on the seat. */
async function vaultVerb(args: string[]): Promise<number> {
  const sub = args[0] === undefined || args[0].startsWith('--') ? 'status' : args[0], rest = sub === args[0] ? args.slice(1) : args;
  if (!['status', 'on', 'off', 'refresh'].includes(sub)) throw usageError(`device vault: ${JSON.stringify(sub)} is not a verb (status, on, off, refresh)`);
  const f = flags(rest, ['--identity'], ['--operator']), op = principalOf(f.get('--identity'), 'device vault'), va = await contactModule<Mod>('vault');
  if (clusterOf(op)) refuse('cluster_vault', 'device vault: a cluster worker has no sealed copy at the relay (it is a FULL node\'s job to keep its state): off for workers');
  readKeeper(op);
  const { lib } = await libs(), c = carrierFor(lib, op), told = (): boolean | null => va.vaultPro(c) as boolean | null;
  // pro: the relay's word at the last login (false: not on a Pro licence; on, the last copy stays until `paused`).
  const show = (x: VaultLocal, more: object = {}): void => {
    const pro = told(), paused = pro === false && x.on === true ? va.pausedUntil(x) as number | null : null;
    out({ on: x.on === true, seq: x.seq ?? null, at: x.at ?? null, size: x.size ?? null, parts: x.parts ?? null, error: x.error ?? null, says: va.VAULT_SAYS, pro, paused, ...more });
  };
  try {
    if (sub === 'status') { show(readVaultLocal(op)); return 0; }
    holderFor(op, 'device vault');
    await seatGate(op, 'device vault');
    if (sub !== 'off' && told() === false) { note(va.VAULT_NEEDS_PRO as string); return 1; }
    if (sub === 'off') {
      writeVaultLocal(op, (x) => { x.on = false; delete x.at; delete x.hash; delete x.size; delete x.parts; delete x.error; delete x.tried; });
      const dropped = await vaultDrop(c, op);
      note(`the copy at the relay is off${dropped ? ` and gone (${dropped} part(s))` : ''}: restoring from your words needs another of your devices online`);
      show(readVaultLocal(op), { dropped });
      return 0;
    }
    writeVaultLocal(op, (x) => { x.on = true; });
    const r = await vaultRound(c, op, true);
    note(r ? `a sealed copy of your devices and contacts is at the relay (copy ${r.seq}, ${r.size} bytes${r.keep ? `; ${r.keep} keep device(s) hold it too` : ''}); refreshed on a change at most hourly, at least daily` : 'not refreshed: this machine does not hold the seat');
    show(readVaultLocal(op), r ? { dropped: r.dropped, keep: r.keep } : {});
    return r ? 0 : 1;
  } finally { await c.stop(); }
}

/**
 * keeper --from-words --restore (design §4 "Restore from the 25 words"): S from the words, V_j reads the copy. No copy:
 * nothing written, the online path named (exit 3). A copy whose seat was seen within a day, and no --take: both ways
 * offered, nothing written (exit 3). Else (or --take; seen within the hour: --take --again) the seat is taken here: the
 * identity, the keeper with the roster, this machine device <name> (worker max + 1, FULL), the list at epoch + 1, the
 * snapshot imported, every session afresh; then a login, the list to every device and a fresh copy.
 */
export async function restoreMain(op: string, f: Map<string, string>, S: Uint8Array, j: number): Promise<number> {
  const RS = await contactModule<Mod>('restore'), va = await contactModule<Mod>('vault'), dev = await contactModule<Dev>('device'), { lib } = await libs();
  const name = f.get('--name') ?? 'computer', take = f.has('--take'), again = f.has('--again');
  try { dev.checkName(name); } catch (e) { throw usageError(`keeper --restore --name: ${(e as Error).message.replace(/^device_name: /, '')}`); }
  if (existsSync(listPath(op))) refuse('restore_exists', `${listPath(op)} exists: this machine is a device of your list already (device seat status)`);
  type Got = { body: Mod; list: List; offer: { holder: string | null; seen: number | null; recent: boolean; hour: boolean; offers: string[] } } | null;
  const recent = process.env['SIGELO_RESTORE_RECENT_S'] ? { recentS: Number(process.env['SIGELO_RESTORE_RECENT_S']) } : {}, t = nowS();
  let acc = RS.vaultAccessRoot(S, { j, ...recent }), relay = '';
  // V_j's read of its topic (its files beside the operator's, gone after). → the newest whole copy there, or null.
  const readOne = async (a: Mod): Promise<Got> => {
    const rp = readerPath(op);
    mkdirSync(dirname(rp), { recursive: true, mode: 0o700 });
    save(rp, { ...a['reader'], provider: 'file' } as never);
    const reader = carrierFor(lib, rp, true);
    relay = vaultRelay(reader);
    let parts: Uint8Array[];
    try { parts = await va.readVault(reader, { relay, topic: a['topic'], consume: false }) as Uint8Array[]; } finally { await (reader as { stop(): Promise<void> }).stop(); dropReader(op); }
    return a['open'](parts, t) as Got;
  };
  try {
    if (existsSync(op) && did(load(op).genesis) !== acc.operator) refuse('keeper_me', `${op} holds another identity: restore into another --identity`);
    let got = await readOne(acc);
    // A copy marked retired (its keeper root given up after a recovery): the next keeper's copy, read the same way (§4 step 2).
    for (let hop = 0; got?.body['retired'] !== undefined && hop < 4; hop++) {
      const next = RS.vaultAccessRoot(S, { j: got.body['retired'] as number, ...recent }), g2 = await readOne(next);
      if (!g2) { next.drop(); break; }
      acc.drop(); acc = next; got = g2;
    }
    if (!got) {
      note(`no sealed copy of your devices at the relay (it is off, or ran out). Add this machine from a device of yours that is online: there, sigelo-agent device add --name ${name} --full; here, sigelo-agent device scan. No device left: sigelo-agent keeper --from-words, then device seat init (your contacts pair again)`);
      out({ vault: null, offers: ['add'], holder: null, seen: null });
      return 3;
    }
    const o = got.offer;
    if (o.recent && !take) {
      note(`${o.holder} was seen ${Math.max(1, Math.round((t - o.seen!) / 60))} minutes ago. Add this machine from ${o.holder} (no loss): there, sigelo-agent device add --name ${name} --full; here, sigelo-agent device scan. Or take the seat here: keeper --from-words --restore --take`);
      out({ vault: { seq: got.body['seq'], iat: got.body['iat'] }, offers: o.offers, holder: o.holder, seen: o.seen });
      return 3;
    }
    if (o.hour && !again) refuse('seat_recent', `${o.holder} was seen ${Math.max(1, Math.round((t - o.seen!) / 60))} minutes ago. Take the seat only if it is stopped or lost: again with --again`);
    const r = acc.take(got.body, { name, relay, now: t }) as { identity: Store; keeper: Keeper; device: Store; list: List; notes: { here: { name: string; did: string; worker: number }; imported: number }; snapshot: Uint8Array | null; records: unknown[] };
    // The files as keeper --from-words and device seat init write them, the seat this machine's.
    const file = join(agentsDirFor(op), `sigelo.${name}.local.json`);
    if (existsSync(file)) refuse('enrol_exists', `${file} exists: another --name`);
    mkdirSync(dirname(op), { recursive: true, mode: 0o700 });
    if (!existsSync(op)) withLock(op, () => save(op, r.identity));
    withLock(keeperPath(op), () => save(keeperPath(op), r.keeper as never));
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    withLock(file, () => save(file, sealed(r.device, provider())));
    withLock(listPath(op), () => save(listPath(op), r.list as never));
    save(listPath(file), r.list as never);
    writeSeatLocal(op, (x) => { x.here = { name, file, did: r.notes.here.did }; x.imported = r.notes.imported; });
    writeVaultLocal(op, (x) => { x.on = true; x.seq = got.body['seq'] as number; x.restored = t; x.epoch = r.list.seat!.epoch; });
    let restarted = 0;
    if (r.snapshot) restarted = (await importSnapshot(op, dev, r.snapshot, { retire: true })).restarted;
    // The copy's records, where its snapshot carried none (merged: the newer edit of each wins).
    if (r.records.length) {
      const sy = await contactModule<Sync>('sync');
      withRecords(sy, op, acc.operator, (st) => sy.merge(st, r.records, { now: t, order: r.list.devices.map((d) => d.did) }));
    }
    // This device paired with you (device seat init's way), a login as you, the list to every device, a fresh copy.
    const c = carrierFor(lib, op);
    let synced = 0, copy: Awaited<ReturnType<typeof vaultRound>> = null;
    try {
      if (!r.snapshot) restarted = dc(c).freshEpochs({ retire: true }).length;
      c.presetTier(r.notes.here.did, 'own');
      await dc(c).start();
      const inv = await dc(c).invite({ name, short: false }), d = carrierFor(lib, file);
      try { await dc(d).accept(inv.code, { name: 'operator', wait: 30 }); } finally { await d.stop(); }
      const b = await dc(c).inbox({ wait: 0 });
      report(op, { delivered: [], placed: [], refused: [], sent: [], rest: { messages: b.messages, events: b.events, dropped: b.dropped } });
      synced = await pushList(c, r.list, op, 'seat');
      try { copy = await vaultRound(c, op, true); } catch (e) { note(`the fresh copy: not written (${(e as Error).message}); the next round tries again`); }
    } finally { await c.stop(); }
    note(`restored from your words and the sealed copy ${got.body['seq']}: this machine is device ${name} and holds the seat (epoch ${r.list.seat!.epoch}); every session starts afresh. Devices not seen since: revoke them (sigelo-agent device revoke <name>)`);
    out({ holder: name, epoch: r.list.seat!.epoch, holds: true, restored: true, vault: got.body['seq'], devices: r.list.devices.length, restarted, synced, copy: copy?.seq ?? null });
    return 0;
  } finally { acc.drop(); }
}

// ---------------------------------------------------------------- the page (D4, UI-API.md "Devices")
//
// The same verbs through the page's own carrier (sigelo-agent-ui.ts holds the operator's session, so the
// CLI's carriers would refuse busy). SAFE only: FULL moves the identity and keeper root after "type FULL"
// on a terminal (DEVICES.md), so it stays the CLI's. Online add: the page shows the QR; the enrolment
// request the page's inbox keeps apart (hold) waits until the human answers the four words (confirm),
// then a round (enrol.complete over the held messages) sends the worker and files it. Offline add: the
// frames, then the six words once (words), never in the same answer. Scan (this machine as the device):
// an online code runs as a background job (the giving side asks the words), offline frames are read
// here and the words come typed in the body; the identity goes to the agents' directory. Devices are
// never remote (sigelo-agent-remote.ts deviceRoute).

/** One online add, as GET /api/devices shows it (never a key). */
interface Adding { id: string; name: string; worker: number; did: string; original: string; via: 'online'; qr: string; short: string; exp: number; at: number;
  state: 'code' | 'words' | 'sending' | 'done' | 'refused' | 'expired'; temp?: string; words?: string | null; decision?: boolean; check?: string; detail?: string }
/** This machine joining as a device by an online code (scan). */
interface Joining { state: 'joining' | 'words' | 'done' | 'failed'; file: string; name: string; words: string | null; operator: string | null; did?: string; worker?: number | null; check?: string; message?: string; long?: string; list?: number | null }
export interface DevicePage {
  /** An enrolment message the page's inbox took: kept here (true), never in the history. */
  hold(m: Record<string, unknown>): boolean;
  /** Whether a round has work: an add under way, held messages, a wipe unanswered. */
  busy(): boolean;
  round(): Promise<void>;
  routes: Record<string, (b: Record<string, unknown>) => unknown>;
}
type Fail = Error & { check?: string; status?: number; usage?: boolean };
const no = (status: number, check: string, message: string): never => { throw Object.assign(new Error(message), { check, status }); };
const WORDS_TTL = 600, JOIN_WAIT = 120;

/** The device routes of the page of operator `op`, over its carrier. `seen(did)`: the last time the page heard from that DID; `online()`: its session is up. */
export async function devicePage(o: { op: string; agentsDir: string; carrier: unknown; seen: (did: string) => number | null; online: () => boolean }): Promise<DevicePage> {
  const { op, agentsDir } = o, c = o.carrier as Record<string, any>;
  const dev = await contactModule<Dev>('device'), { lib, enrol } = await libs();
  const adds = new Map<string, Adding>(), words = new Map<string, { words: string; exp: number }>(), wipes = new Set<string>();
  let held: Record<string, unknown>[] = [], joining: Joining | null = null;
  const enrolFile = enrol.enrolPath(op);
  const pub = (a: Adding): object => ({ id: a.id, name: a.name, worker: a.worker, did: a.did, via: a.via, qr: a.qr, short: a.short, exp: a.exp, state: a.state, words: a.words ?? null,
    ...(a.check !== undefined && { check: a.check, detail: a.detail ?? null }) });
  const nameOf = (v: unknown): string => {
    try { return dev.checkName(v) as string; } catch (e) { return no(400, 'body', `name: ${(e as Error).message.replace(/^device_name: /, '')}`); }
  };
  // Refusals as the page answers them: usage → 400, unknown → 404, the rest by their check → 409.
  const call = <T>(fn: () => Promise<T> | T) => async (): Promise<T> => {
    try { return await fn(); } catch (e) {
      const f = e as Fail;
      if (f.status === undefined) {
        if (f.usage) Object.assign(f, { status: 400, check: f.check ?? 'keeper' });
        else if (f.check !== undefined) f.status = ['device_unknown'].includes(f.check) ? 404 : 409;
      }
      if (f.check !== undefined && f.message.startsWith(`${f.check}: `)) f.message = f.message.slice(f.check.length + 2);
      throw f;
    }
  };

  async function list(): Promise<unknown> {
    const { rows, signed } = await rowsOf(op, c);
    look();
    const t = nowS();
    for (const [k, v] of words) if (v.exp <= t) words.delete(k);
    // seen: the page's last word from it, else the list's stamp; restored: when this machine took the seat from the sealed
    // copy (multi-device M4): a device not seen since gets "Revoke" first.
    const entry = (r: Row): (Entry & { role?: string; seen?: number }) | undefined => signed?.devices.find((x) => x.worker === r.worker);
    return { devices: rows.map((r) => ({ ...r, role: entry(r)?.role ?? null, seen: Math.max(o.seen(r.original) ?? 0, entry(r)?.seen ?? 0) || null })), list: signed ? { seq: signed.seq, iat: signed.iat } : null,
      restored: readVaultLocal(op).restored ?? null, adding: [...adds.values()].filter((a) => a.state !== 'done' || t - a.at < 3600).map(pub), joining };
  }

  async function add(b: Record<string, unknown>): Promise<unknown> {
    const name = nameOf(b['name']);
    if (b['full'] === true || b['rank'] === 'full') no(409, 'device_full', 'FULL moves your identity and keeper root: only in a terminal, where you type FULL: sigelo-agent device add --name <n> --full');
    if (b['rank'] !== undefined && b['rank'] !== 'safe' && b['rank'] !== 'full') no(400, 'body', 'rank: safe (FULL: in a terminal)');
    const tier = b['tier'], days = b['days'] ?? dev.DEVICE_DAYS, n = b['words'] ?? dev.WORDS_DEFAULT;
    if (tier !== undefined && tier !== 'friend' && tier !== 'quiet') no(400, 'body', 'tier: friend or quiet (own is the default)');
    if (!Number.isSafeInteger(days) || (days as number) < 1 || (days as number) > 90) no(400, 'body', 'days: 1 to 90');
    if (!Number.isSafeInteger(n) || (n as number) < dev.WORDS_MIN || (n as number) > dev.WORDS_MAX) no(400, 'body', `words: ${dev.WORDS_MIN} to ${dev.WORDS_MAX}`);
    if (b['offline'] !== undefined && typeof b['offline'] !== 'boolean') no(400, 'body', 'offline: true or false');
    const k = readKeeper(op);
    checkFree(k, name, readList(op));
    const { K, recovery } = rootOf(k), i = nextIndex(k, readList(op)), w = enrol.workerChain(K, i, 0, recovery), now = nowS();
    try {
      if (b['offline'] !== true) {
        const r = await enrol.issue({ carrier: c, file: enrolFile, i, n: 0, name, keeper: { K, recovery }, days });
        writeKeeper(op, (x) => { x.workers[i] = { name, n: 0, did: w.did, original: w.original, placed: 'device', rank: 'safe', via: 'online', at: nowS() }; });
        c['presetTier'](w.original, tier ?? 'own');
        const text = dev.onlineText(r.short, c['relay'] === lib.DEFAULT_RELAY ? undefined : c['relay']) as string;
        const a: Adding = { id: r.id, name, worker: i, did: w.did, original: w.original, via: 'online', qr: text, short: r.short, exp: r.short_exp, at: now, state: 'code' };
        adds.set(a.id, a);
        return pub(a);
      }
      // Offline: the material sealed under fresh words; the frames now, the words once by POST /api/devices/words.
      const me = load(op), iss = did(head(me)), ws = dev.makeWords(n) as string;
      const attestation = enrol.operatorAttestation({ sign: signer(op, me).sign, iss, sub: w.original, relay: c['relay'], now, days }) as { body: { exp: number; iat: number }; sig: string };
      const identity = enrol.workerIdentity({ K, i, n: 0, recovery, attestation, issuer: head(me) });
      // Online, its answer topic is claimed now; offline, at the page's next login (local).
      const invite = (await c['invite']({ name, ttl: 7 * 86400, local: !o.online() }) as { code: string }).code;
      c['presetTier'](w.original, tier ?? 'own');
      writeKeeper(op, (x) => { x.workers[i] = { name, n: 0, did: w.did, original: w.original, placed: 'device', rank: 'safe', via: 'offline', at: now, attestation }; });
      const l = bumpList(op, dev, (ds) => withEntry(ds, entryFor(op, name, i, w.original, 'safe')));
      const frames = dev.toFrames(dev.seal(dev.compactSafe({ name, identity, i, n: 0, invite, exp: now + dev.OFFLINE_EXP }), ws), { maxVersion: dev.FRAME_VERSION }) as string[];
      const id = randomBytes(6).toString('hex');
      words.set(id, { words: ws, exp: now + WORDS_TTL });
      return { id, name, worker: i, did: w.did, via: 'offline', frames, list: l.seq, exp: now + 7 * 86400, words_until: now + WORDS_TTL };
    } finally { K.fill(0); }
  }

  /** The words gate (devices.md §5.1, "page: two buttons"). Declined: the enrolment dropped, the code's pairing forgotten. */
  async function confirm(b: Record<string, unknown>): Promise<unknown> {
    if (typeof b['id'] !== 'string' || typeof b['match'] !== 'boolean') no(400, 'body', 'id: an add; match: true or false');
    const a = adds.get(b['id'] as string) ?? no(404, 'device_unknown', 'no such add pending');
    if (a.state !== 'words') no(409, 'device_state', a.state === 'code' ? 'the device has not answered the code yet: no words to compare' : `this add is ${a.state}`);
    a.decision = b['match'] as boolean;
    if (!a.decision) {
      a.state = 'refused'; a.check = 'device_words'; a.detail = 'the words were not confirmed: nothing was sent. If they differed, someone else answered the code: add it again';
      enrol.pending(enrolFile, nowS(), (s) => { delete s.issued[a.id]; });
      writeKeeper(op, (x) => { delete x.workers[a.worker]; });
      held = held.filter((m) => m['from'] !== a.temp);
      try { if (a.temp) await c['forget'](a.temp); } catch {}
    } else await round();
    return pub(a);
  }

  // Who answered each code (its words to compare), and codes dead unanswered.
  function look(): Adding[] {
    const t = nowS(), live = [...adds.values()].filter((a) => a.state === 'code' || a.state === 'words' || a.state === 'sending');
    for (const a of live) {
      if (a.state === 'code') {
        const by = c['answeredBy'](a.id) as string | null;
        if (by) {
          a.temp = by; a.state = 'words';
          a.words = (c['contacts']().contacts as { did: string; fingerprint?: string | null }[]).find((x) => x.did === by)?.fingerprint ?? null;
        } else if (t > a.exp + 30) {
          // The code is dead (10 minutes, once) and nobody answered it: the worker index is free again.
          a.state = 'expired';
          enrol.pending(enrolFile, t, (s) => { delete s.issued[a.id]; });
          writeKeeper(op, (x) => { if (x.workers[a.worker]?.name === a.name) delete x.workers[a.worker]; });
        }
      }
    }
    return live.filter((a) => a.state !== 'expired');
  }

  async function round(): Promise<void> {
    if (wipes.size) for (const n of await onOperator(c, op, dev)) wipes.delete(n);
    const live = look();
    // A request from a code's DID waits for the human's answer; any other goes to enrolment (which refuses it).
    const waiting = (m: Record<string, unknown>): boolean => live.some((a) => a.temp === m['from'] && a.decision === undefined && a.state === 'words');
    const pass = held.filter((m) => !waiting(m));
    held = held.filter(waiting);
    if (!pass.length && !live.some((a) => a.state === 'sending')) return;
    const k = readKeeper(op), { K, recovery } = rootOf(k);
    // The carrier as enrolment sees it: its inbox is what the page kept apart.
    const proxy = new Proxy(c, { get: (x, p) => (p === 'inbox' ? async () => ({ messages: pass.splice(0), events: [], dropped: {} }) : typeof x[p as string] === 'function' ? x[p as string].bind(x) : x[p as string]) });
    let res: Out;
    try {
      res = await enrol.complete({ carrier: proxy, file: enrolFile, keeper: { K, recovery }, wait: 0, confirm: async (x: { id: string }) => adds.get(x.id)?.decision === true });
    } finally { K.fill(0); }
    for (const d of res.delivered) { const a = adds.get(d.id); if (a) a.state = 'sending'; }
    for (const x of res.refused) {
      const a = [...adds.values()].find((y) => y.temp !== undefined && y.temp === x.from);
      if (a && a.state !== 'done') { a.check = x.check; a.detail = x.detail; if (x.check === 'device_words') a.state = 'refused'; }
      else note(`device: ${x.check}: ${x.detail}`);
    }
    for (const p of res.placed) { const a = adds.get(p.id); if (a) await placed(a, p.original); }
    // Filed by another round over the same pending file (the page's agents, apps/contact/page.mjs): done there.
    const t = nowS();
    for (const a of [...adds.values()].filter((x) => x.state === 'sending')) if (enrol.pending(enrolFile, t, (s) => s.issued[a.id]?.done)) await placed(a, a.original);
  }
  async function placed(a: Adding, original: string): Promise<void> {
    a.state = 'done'; a.at = nowS();
    const l = bumpList(op, dev, (ds) => withEntry(ds, entryFor(op, a.name, a.worker, original, 'safe')));
    rmSync(qrPath(op), { force: true });
    await pushList(c, l, op);
  }

  function wordsOnce(b: Record<string, unknown>): unknown {
    const w = typeof b['id'] === 'string' ? words.get(b['id']) : undefined;
    if (!w || w.exp <= nowS()) no(404, 'device_unknown', 'no words wait under this id: they are shown once, within 10 minutes of the frames');
    words.delete(b['id'] as string);
    return { words: w!.words };
  }

  // ---- this machine as the device
  async function scan(b: Record<string, unknown>): Promise<unknown> {
    const raw = b['texts'] ?? (typeof b['text'] === 'string' ? (b['text'] as string).split(/\r?\n/) : undefined);
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > dev.FRAMES_MAX || raw.some((x) => typeof x !== 'string' || x.length > 4096)) no(400, 'body', 'text: the QR\'s text or a code; or texts: the frames read, in any order');
    const texts = (raw as string[]).map((x) => x.trim()).filter(Boolean);
    if (!texts.length) no(400, 'body', 'text: the QR\'s text or a code');
    const name = nameOf(b['name'] ?? 'device'), into = join(agentsDir, `sigelo.${name}.local.json`);
    let read: { kind: string; code?: string; relay?: string | null }[];
    try { read = texts.map((x) => dev.readScan(x)); } catch (e) { return no(400, (e as Fail).check ?? 'scan_text', (e as Error).message.replace(/^scan_text: /, '')); }
    if (existsSync(into)) no(409, 'enrol_exists', `${into} holds an identity: another name`);
    const online = read.find((r) => r.kind !== 'frame');
    if (online) {
      if (read.length > 1) no(400, 'scan_text', 'one online code at a time (an online QR is a single code, not frames)');
      if (joining && (joining.state === 'joining' || joining.state === 'words')) no(409, 'busy', `joining as ${joining.name} already: wait for it`);
      const code = online.code!.slice(0, 4) + '-' + online.code!.slice(4);
      const j: Joining = { state: 'joining', file: into, name, words: null, operator: null };
      joining = j;
      void join_(j, code, online.relay ?? undefined);
      return { kind: 'online', state: j.state, file: into };
    }
    const f = dev.joinFrames(texts);
    if (!f.done) return { kind: 'offline', state: 'frames', have: f.have, count: f.count, missing: f.missing };
    if (b['words'] === undefined) return { kind: 'offline', state: 'words', count: f.count };
    if (typeof b['words'] !== 'string') no(400, 'body', 'words: the words the giving screen shows');
    const material = dev.open(f.container, b['words']);
    const x = dev.rebuild(material as never, { now: nowS() }) as { identity: Store; did: string; original: string; worker: number; operator: string; invite: string; rank: string; full?: unknown };
    if (x.full) no(409, 'device_full', 'these frames hold a FULL device (the operator identity too): read them in a terminal, sigelo-agent device scan --text - (or --image)');
    const wrap = provider(), id = sealed(x.identity, wrap);
    mkdirSync(dirname(into), { recursive: true, mode: 0o700 });
    withLock(into, () => { if (existsSync(into)) refuse('enrol_exists', `${into} appeared meanwhile: nothing written`); save(into, id); });
    save(pendingPath(into), { v: 'sigelo-device-pending/1', invite: x.invite, operator: x.operator } as never);
    const paired = (await finishInvite(into, 20)) === 0;
    return { kind: 'offline', state: 'done', did: x.did, original: x.original, worker: x.worker, operator: x.operator, file: into, provider: wrap ? 'keychain' : 'file', paired };
  }
  // The device side of an online code, as init --enrol: a temporary identity pairs, the four words show
  // here (the giving side asks them), the worker arrives, then the device list.
  async function join_(j: Joining, code: string, relay: string | undefined): Promise<void> {
    const temp = j.file.replace(/\.json$/, '') + `.enrol-${randomBytes(4).toString('hex')}.json`;
    let long: string | undefined;
    try {
      mkdirSync(dirname(j.file), { recursive: true, mode: 0o700 });
      long = await carrierFor(lib, temp, true).unpark(code, ...(relay ? [{ relay }] : []));
      lib.readCode(long, nowS());
      const t = keygen({ recovery: 'sha256:' + randomBytes(32).toString('hex') });
      save(temp, { v: VERSION, secret: Buffer.from(t.secret).toString('hex'), genesis: t.genesis, rotations: [], attestations: [], issuers: [] } as never);
      const tc = carrierFor(lib, temp, true);
      let r;
      try { r = await enrol.accept({ carrier: tc, file: enrol.enrolPath(j.file), code: long, name: 'operator', wait: 30, temp }); } finally { await tc.stop(); }
      j.operator = r.did; j.words = r.contact?.fingerprint ?? null; j.state = 'words';
      const res = await runMachine(await libs(), j.file, temp, JOIN_WAIT);
      const p = res.placed[0];
      if (!p) {
        const x = res.refused[0];
        Object.assign(j, { state: 'failed', check: x?.check ?? (res.offline !== undefined ? 'offline' : 'enrol_pending'), message: x?.detail ?? res.offline ?? 'not done within 2 minutes: the giving side has not confirmed the words; add the device again' });
        return;
      }
      dropTemp(temp);
      Object.assign(j, { did: p.did, worker: p.worker ?? null, operator: p.operator ?? j.operator });
      const h = await receive(j.file, 20, true);
      j.list = h.list ?? null;
      j.state = 'done';
    } catch (e) {
      const k = long !== undefined && long !== code ? lib.keepLong(e, long) as Fail : e as Fail;
      Object.assign(j, { state: 'failed', check: k.check ?? 'error', message: k.message, ...(long !== undefined && long !== code && { long }) });
    }
  }

  async function revokeR(b: Record<string, unknown>): Promise<unknown> {
    if (typeof b['name'] !== 'string' || (b['lost'] !== undefined && typeof b['lost'] !== 'boolean')) no(400, 'body', 'name: a device; lost: true or false');
    const lost = b['lost'] === true, name = b['name'] as string;
    const { d, list: l, k, forgot, synced } = await revokeStart(op, c, name, lost, dev);
    if (!lost) wipes.add(name);
    return { device: name, rank: d.rank, worker: d.worker, revoked: l.devices.find((x) => x.name === name)!.revoked, lost, wiped: false, forgot, list: l.seq, synced, ...(lost && { steps: stepsOf(op, dev, d, k) }) };
  }
  // The switch (Settings → Devices): the sealed copy at the relay, off by default. on: refreshed now; off: deleted there.
  async function vaultView(): Promise<unknown> {
    const va = await contactModule<Mod>('vault'), x = readVaultLocal(op);
    return { on: x.on === true, seq: x.seq ?? null, at: x.at ?? null, size: x.size ?? null, parts: x.parts ?? null, error: x.error ?? null, label: va.VAULT_SWITCH, says: va.VAULT_SAYS };
  }
  async function vaultR(b: Record<string, unknown>): Promise<unknown> {
    if ((b['on'] !== undefined && typeof b['on'] !== 'boolean') || (b['refresh'] !== undefined && b['refresh'] !== true) || (b['on'] === undefined && b['refresh'] === undefined)) no(400, 'body', 'on: true or false; or refresh: true');
    const l = readList(op);
    if (l?.seat && !seatHere(op)) no(409, 'seat_elsewhere', `the seat is with ${l.devices.find((x) => x.did === l.seat!.holder)?.name ?? "another device"}: turn the copy on or off there`);
    if (b['on'] === false) {
      writeVaultLocal(op, (x) => { x.on = false; delete x.at; delete x.hash; delete x.size; delete x.parts; delete x.error; delete x.tried; });
      const dropped = o.online() ? await vaultDrop(c, op) : 0;
      return { ...(await vaultView() as object), dropped };
    }
    if (b['on'] === true) writeVaultLocal(op, (x) => { x.on = true; });
    if (!readVaultLocal(op).on) no(409, 'vault_off', 'the copy is off: turn it on first');
    if (!o.online()) no(409, 'offline', 'not connected to the relay: the copy is written at the next round');
    const r = await vaultRound(c, op, true);
    return { ...(await vaultView() as object), ...(r && { dropped: r.dropped, keep: r.keep }) };
  }
  async function syncR(b: Record<string, unknown>): Promise<unknown> {
    if (b['full'] !== undefined && typeof b['full'] !== 'boolean') no(400, 'body', 'full: true or false');
    const l = readList(op) ?? bumpList(op, dev, (ds) => ds), gone = await onOperator(c, op, dev);
    for (const n of gone) wipes.delete(n);
    const synced = await pushList(c, l, op), r0 = gone.records, r1 = gone.gave === undefined ? await seatRecords(c, op, [], { full: b['full'] === true }) : { took: 0, sent: 0, states: 0 };
    const records = { took: (r0?.took ?? 0) + r1.took, sent: (r0?.sent ?? 0) + r1.sent, states: (r0?.states ?? 0) + r1.states };
    return { list: l.seq, synced, forgot: gone, records };
  }

  const { LABEL_ENROL } = enrol as unknown as { LABEL_ENROL: string };
  return {
    hold: (m) => { if (m['label'] !== LABEL_ENROL) return false; held.push(m); return true; },
    busy: () => held.length > 0 || wipes.size > 0 || [...adds.values()].some((a) => a.state === 'code' || a.state === 'words' || a.state === 'sending'),
    round: call(round),
    routes: {
      'GET /api/devices': call(list),
      'POST /api/devices/add': (b) => call(() => add(b))(),
      'POST /api/devices/confirm': (b) => call(() => confirm(b))(),
      'POST /api/devices/words': (b) => call(() => wordsOnce(b))(),
      'POST /api/devices/scan': (b) => call(() => scan(b))(),
      'POST /api/devices/revoke': (b) => call(() => revokeR(b))(),
      'POST /api/devices/sync': (b) => call(() => syncR(b ?? {}))(),
      'GET /api/devices/vault': call(vaultView),
      'POST /api/devices/vault': (b) => call(() => vaultR(b ?? {}))(),
    },
  };
}

/** sigelo-agent device …; → the exit code (0 done, 1 refused, 2 usage, 3 pending). */
export async function main(rest: string[]): Promise<number> {
  const [verb, ...args] = rest;
  asOperator = args.includes('--operator');
  try {
    if (verb === 'add') return await add(flags(args, ['--name', '--wait', '--tier', '--days', '--png', '--words', '--identity'], ['--offline', '--paged', '--yes-words-checked', '--operator', '--full', '--keep']));
    if (verb === 'scan') return await scan(args);
    if (verb === 'show-qr') return await showQr(flags(args, ['--png', '--identity'], ['--operator']));
    if (verb === 'list') return await list(flags(args, ['--identity'], ['--json', '--operator']));
    if (verb === 'revoke') { const named = args[0] !== undefined && !args[0].startsWith('--'); return await revoke(named ? args[0] : undefined, flags(named ? args.slice(1) : args, ['--wait', '--identity'], ['--lost', '--operator'])); }
    if (verb === 'sync') return await sync(flags(args, ['--wait', '--identity'], ['--operator', '--renew', '--full']));
    if (verb === 'seat') return await seat(args);
    if (verb === 'status') return await deviceStatus(flags(args, ['--identity'], []));
    if (verb === 'send') return await deviceSend(flags(args, ['--identity', '--to', '--text', '--wait'], []));
    if (verb === 'edit') return await deviceEditVerb(flags(args, ['--identity', '--contact', '--name', '--tier', '--tag', '--read', '--agent'], []));
    if (verb === 'vault') return await vaultVerb(args);
    if (verb === 'cluster') return await clusterVerb(args);
    throw usageError(`device: ${JSON.stringify(verb ?? '')} is not a verb (add, scan, show-qr, list, revoke, sync, status, seat, send, edit, vault, cluster)`);
  } catch (e) { return failed(e); }
}
