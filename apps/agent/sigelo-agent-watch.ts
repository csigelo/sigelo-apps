// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `sigelo-agent watch` (WATCH.md): one carrier for an identity file, started and kept connected (the
 * carrier reconnects with backoff), until SIGINT or SIGTERM. Whatever arrives is handed on by the
 * sender's tier (apps/contact/store.mjs "Tiers"):
 *   own     → --on-message CMD, the message (as inbox gives it) as JSON on stdin; taken once CMD
 *             exits 0, else left for the next inbox
 *   friend  → --on-notice CMD, {from, name, tier, count} on stdin: no content; the message stays for
 *             the next inbox (count: how many of that contact's wait there)
 *   quiet   → nothing; it stays for the next inbox
 * and pairings (paired, here the inviter's side completing by itself; kin, another agent of my operator proven; pairing_failed) → --on-pairing
 * CMD with the event as JSON. Env for each: SIGELO_TYPE, SIGELO_FROM (the contact's DID), SIGELO_NAME,
 * SIGELO_TIER, SIGELO_PATH (a file's), SIGELO_IDENTITY, and for a message SIGELO_MSG_ID (its id, also
 * `id` in the JSON: apps/contact/carrier.mjs messageId; a group message's "<gid>.<mid>"), SIGELO_HOSTED=1 (and `hosted: true`
 * in the JSON) for a message from a contact that runs `sigelo-agent host` (its read marks or busy marks said so: an agent's
 * answer; a reply hook skips it, examples/reply-hook.sh). A host's own read marks say hosted: true. Commands run one at
 * a time through the shell, at most --hook-timeout seconds each (SIGELO_HOOK_TIMEOUT; default HOOK_MS;
 * 0: no limit). Without a hook, one line per event on stdout (--quiet: none).
 * The killed-hook rule: a hook that fails or is stopped leaves the message unread; it is offered again
 * at the next round (SYNC_MS) and the next start: a hook dedupes on SIGELO_MSG_ID.
 * Accept now, reply later: --spool DIR instead of --on-message writes each own message to
 * DIR/<id>.json (0600, whole or not at all) and takes it, no process run; the agent answers when it
 * is done with `sigelo-agent reply --to <id>` (sigelo-agent-contact.ts).
 *
 * The lock is `ui`'s (`<identity>.ui.pid`, "<pid> watch"): a page and a watcher never run on one file.
 * The watcher alone logs in with the identity (sigelo-agent-contact.ts lockPath): beside it the CLI
 * and MCP inbox read the state without a session (what the watcher received), send and send-file
 * queue in the state and touch `<identity>.ui.kick`, which makes it sync at once (polled every
 * KICK_MS); every other session verb refuses. Every SYNC_MS a round picks up the rest.
 * Links (LINKS.md, apps/contact/link.mjs): link messages never reach a hook or a line; the watcher handles
 * them by code (handle) at each `link` or `paired` event, each round and each kick (links accept),
 * and says what it did. An introduction from a contact that is not quiet here → --on-notice CMD with
 * {type: "link", id, from, name, peer, peer_name, purpose, note} (purpose and note are data).
 * Groups (GROUPS.md): group messages are checked by code at start, at each `group` event and each round
 * (the creator carries copies on, rosters are filed, notices said), then handed on by the sender's tier
 * as messages are: own → --on-message (the item as inbox gives it, SIGELO_TYPE group, SIGELO_GROUP its
 * gid; taken once CMD exits 0), friend → --on-notice {type: "group", group, gid, group_name, from, name, tier, count, text, posts}
 * (each post's text as data, cut at NOTICE_TEXT_MAX; --notice-brief: no text, no posts), the posts left for inbox.
 * Transfers (TRANSFER.md, apps/contact/transfer-node.mjs): the watcher holds the session, so its engine makes
 * and answers the offers and moves the bytes, at each `transfer` event, each round and each kick (a CLI
 * transfer verb beside it). A file offered → a line, or --on-notice CMD with {type: "transfer", id, from,
 * name, file, size}; nothing is written before the operator's `transfer accept`.
 * Calls (apps/contact/call.mjs): no page here takes a call, so a ring is answered `end unavailable`
 * at once (the caller sees "No answer"; only a contact not quiet and shown this side's presence is answered) and said
 * as a line, or --on-notice CMD with {type: "call", what: "missed", id, from, name}. Only `sigelo-agent ui` with a page open (or the phone app) rings.
 * Devices (DEVICES.md): device messages are handled by code at each `device` event and each round; on
 * the operator's file the watcher starts only at the seat, and stops once it gave the seat away.
 * Home groups (GROUPS-REFERENCE.md "Home groups", apps/contact/group2.mjs): the carrier stays at their home relays (setHomes);
 * a sync (the log, door requests approved through auto links, renewals after a kick or a leave) runs at each `home`
 * event, each round, every HOME_JOIN_MS while a join waits, and after each verb asked of it (askWatcher 'home': the
 * CLI `group` verbs, MCP sigelo_group and sigelo_send beside it, run on this session). New items are handed on by the
 * sender: the operator or an own contact → as own messages (spool or --on-message, SIGELO_TYPE group, SIGELO_GROUP);
 * anyone else (a friend, a member who is no contact) → --on-notice {type: "group", group, gid, group_name, from, name, tier,
 * count, home, text, posts} (noticePost) and left for inbox; quiet → nothing. Under a host (o.inbound) group messages of both kinds go to it instead, every
 * sender's but a quiet contact's: what it takes leaves the files' unread (sigelo-agent-host.ts groupIn).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { did as didOf, verify } from 'sigelo';
import * as id from './sigelo-agent.ts';
import { signer, warmSeal } from './sigelo-agent-keys.ts';
import { actingFile, contactLib, kinNote, sessionEnv, promptLine, contactModule, debug, duration, HOME_ASKS, introText, kickPath, linkNotes, noIdentity, safeJson, safeText, selfKindOf, selfNameOf, serveAsks, unreadable, type Ask } from './sigelo-agent-contact.ts';
import type { GroupItem, GroupLib, HomeItem } from './sigelo-agent-group.ts';
import { takeLock } from './sigelo-agent-ui.ts';
import { clean } from './sigelo-agent-guard.ts';
import * as DV from './sigelo-agent-device.ts';
import { answerHandover, HANDED_OVER_EXIT, handedOverLine, handedOverOf, park, type HandoverAnswer } from './sigelo-agent-handover.ts';
import { deviceRound, seatGate } from './sigelo-agent-device.ts';
import { groupTaskIn, taskIn, taskLib, taskView, TASK_LABEL, type TaskEvent, type TaskLib, type TaskRec } from './sigelo-agent-task.ts';

export const HOOK_MS = 120_000;
const SYNC_MS = 60_000, DEAL_TICK_MS = 30_000, KICK_MS = 1000, NOTICE_MS = 300, TEXT_MAX = 200, RELOAD_MS = 2000;
// A home-group join waiting for an admin: read this often for its first HOME_JOIN_FOR ms (its answer raises no event).
const HOME_JOIN_MS = 5000, HOME_JOIN_FOR = 600_000;
// A lost connection (the network, a relay restart, another copy of the identity logging in elsewhere):
// back in 7.5 to 15 s.
export const WATCH_BACKOFF: [number, number] = [15_000, 120_000];
const note = (s: string): void => console.error(`sigelo-agent: ${safeText(s)}`);

type Item = { type?: string; id?: string; from: string; name?: string; contact?: string; content?: unknown; label?: string; iat?: number; received?: number; path?: string; size?: number; tier?: string; caption?: string };
type Ev = Record<string, unknown> & { type?: string };
interface Car {
  relay: string;
  start(): Promise<void>; stop(): Promise<void>; sync(o?: { wait?: number }): Promise<void>;
  peek(): Item[]; take(pick: (m: Item, tier: string) => boolean): Item[];
  contacts(): { contacts: WatchContact[] };
  send(to: string, content: string | Record<string, unknown>, o?: { label?: string; local?: boolean }): Promise<{ status: string; detail?: string }>;
  read(items: unknown[], o?: { local?: boolean; hosted?: boolean }): Promise<{ to: string; error?: string }[]>;
  busy(to: string, on: boolean, o?: { local?: boolean; n?: number }): Promise<{ status: string }>;
  takeCalls(): { from: string; name: string; content: unknown }[];
  freshEpochs(o: { only?: string[]; retire?: boolean }): string[];
  setHomes(fn: (() => string[]) | null): void;
}
/** A contact as the carrier lists it (the fields a host reads). */
/** link: the operator's introduction this contact came with (store.mjs; kind and note since the host's link notice). */
export interface WatchContact { name: string; did: string; current_did?: string; chain: string[]; revoked?: boolean; tier?: string; presence?: string; host_peer?: boolean; ours?: boolean;
  /** Blocked here (store.mjs blocked): what it sends is dropped, its home-group posts too. */
  blocked?: boolean;
  /** It runs a host (its receipts said hosted: true, or it sent busy marks): what it sends is an agent's output; its kind as it said it. */
  hosted_peer?: boolean; kind_peer?: string | null;
  /** Its app folds a hosted agent's progress lines (its receipts said fold: true): progress goes live. */
  fold_peer?: boolean;
  /** Its app reads progress step records (its receipts said steps: 1; carrier.mjs steps_peer): outcomes, agents, plans. */
  steps_peer?: boolean;
  /** Its app knows topics (its receipts said topics: 1; carrier.mjs topic_peer): a hosted agent's topics reach it. */
  topic_peer?: boolean;
  kin?: { operator: string; exp: number } | null; link?: { id: string; purpose: string; linked_by: string; expires: number | null; kind?: string; note?: string } | null }
/** An own message offered to a router (sigelo-agent-host.ts): its id, sender, sender's name, text or file. */
export type Routed = Item & { id: string; sender: string };
/** A group message for the host (WatchOptions.inbound): key `<gid>.<mid>` (a home group's: homeKey's), v 1 a group of contacts
 *  (group.mjs), 2 a home group (group2.mjs); tier: the sender's (own, friend, member: a home member who is no contact); name: the
 *  contact store's, else the one it gave itself; foreign: a group of contacts made by no one of the operator's (group.mjs). */
/** A home group made by no one of the operator's (as group.mjs foreignOf for a group of contacts): its owner (the groups file's
 *  member with role owner; unknown: foreign) is not this agent, not its operator, not a contact filed own or one of its own. */
export function homeForeign(owner: { did: string; me?: boolean } | undefined, operators: Iterable<string>, contacts: WatchContact[]): boolean {
  if (owner === undefined) return true;
  if (owner.me === true) return false;
  const ops = new Set(operators);
  return !ops.has(owner.did) && !contacts.some((c) => !c.revoked && (c.did === owner.did || c.current_did === owner.did || c.chain.includes(owner.did))
    && (c.ours === true || c.tier === 'own' || c.chain.some((d) => ops.has(d))));
}
export interface GroupInbound { key: string; v: 1 | 2; tier: string; name: string; contact: boolean; foreign: boolean; item: GroupItem | HomeItem }
export interface WatchOptions {
  identity: string; onMessage?: string; onNotice?: string; onPairing?: string; quiet?: boolean;
  /** Seconds a hook may run before it is stopped (default HOOK_MS / 1000); 0: no limit. */
  hookTimeout?: number;
  /** Own messages written to this directory as <id>.json and taken, instead of --on-message. */
  spool?: string;
  /** --notice-brief: a group post's --on-notice says who, where and how many, never the text. */
  noticeBrief?: boolean;
  /** Carrier options over the environment's (tests: relay, endpoints, backoff). */
  carrier?: Record<string, unknown>;
  /** Where lines go (stdout). */
  print?: (line: string) => void;
  /** The prefix of its log lines (connected, disconnected, …): default "watch"; host: "host" (the host holds the watcher). */
  who?: string;
  syncMs?: number;
  /** An own direct message, before --spool or --on-message: true takes it (handled there), false leaves it to them. */
  route?: (m: Routed) => boolean | Promise<boolean>;
  /** The host's group inbox (sigelo-agent-host.ts groupIn): each poll, the group messages waiting in the groups files (a group of
   *  contacts and home groups; every sender but a quiet contact; oldest first, the ones a host down left there too). It returns the
   *  keys it took (given to the session, or not wanted by the group's setting): those leave the files' unread, never offered again;
   *  the rest are offered at the next poll. Given: group messages are never spooled, hooked or told (the turn is the agent's). */
  inbound?: (items: GroupInbound[]) => Set<string>;
  /** A friend's direct message (tier friend), before its notice: true takes it (the host gave it to its session as data). */
  friend?: (m: Routed) => boolean | Promise<boolean>;
  /** Told when a message waits for someone else to read: spooled (own, not routed), or a friend's in the inbox. */
  told?: (t: { name: string; where: 'spool' | 'inbox'; count?: number; id?: string }) => void;
  /** After each link round (links filed, ended, or none): the host's link notices (sigelo-agent-host.ts linkNotices). */
  links?: () => void;
  /** A task handled by code (sigelo-agent-task.ts: filed, accepted or refused, its answer sent): the host takes it on (a turn, a card)
   *  instead of the hook or the line. */
  task?: (e: TaskEvent & { rec: TaskRec }) => void;
  /** A contact request from a home group, filed in the requests (market.mjs takeGroup), or one still pending at the start: the host
   *  asks its operator (a card); answer runs market.mjs answer on this session (accept: paired at tier friend; decline: dropped, quiet). */
  asked?: (r: AskedRequest) => void;
  /** The host's reads setting for a home group's message (gid, the group foreign, the message mentions the agent): false → its
   *  file is not saved (the host drops the message unread); unset: every message's file is saved. */
  admits?: (gid: string, foreign: boolean, mentioned: boolean) => boolean;
}
/** A host's saved group files (homeSaved): at most GROUP_FILES_MAX bytes per group (the oldest removed first), none older than
 *  GROUP_FILES_DAYS days (swept at the start and after each save). */
export const GROUP_FILES_MAX = 64 * 1024 * 1024, GROUP_FILES_DAYS = 30;
/** A group's saved files (dir: <base>.files/group-<gid>): those older than days removed, then the oldest until at most max bytes;
 *  keep: the file just saved, never removed. Returns how many were removed. */
export function trimGroupFiles(dir: string, o: { max?: number; days?: number; keep?: string; now?: number } = {}): number {
  const max = o.max ?? GROUP_FILES_MAX, old = (o.now ?? Date.now()) - (o.days ?? GROUP_FILES_DAYS) * 86_400_000;
  let fs: { f: string; t: number; n: number }[] = [];
  try { fs = readdirSync(dir).map((n) => join(dir, n)).flatMap((f) => { try { const st = statSync(f); return st.isFile() ? [{ f, t: st.mtimeMs, n: st.size }] : []; } catch { return []; } }); } catch { return 0; }
  fs.sort((a, b) => a.t - b.t);
  let total = fs.reduce((a, x) => a + x.n, 0), gone = 0;
  for (const x of fs) {
    if (x.f === o.keep) continue;
    if (x.t >= old && total <= max) continue;
    try { rmSync(x.f, { force: true }); total -= x.n; gone++; } catch {}
  }
  return gone;
}
/** At most this many contact requests from one home group wait (pending) at once; past it a request is not filed. */
export const GROUP_ASKS_MAX = 3;
/** The group (gid) has GROUP_ASKS_MAX contact requests pending already (requests: the market's) → true: a new one is not filed. */
export const groupAsksFull = (requests: readonly { kind?: unknown; group?: unknown; state?: unknown }[], gid: string, max = GROUP_ASKS_MAX): boolean =>
  requests.filter((r) => r.kind === 'group' && r.group === gid && r.state === 'pending').length >= max;
/** The pending requests (ids, in order) to ask again at a start: those not asked again before (file: the ids asked again, pruned
 *  to the pending ones and written back, 0600) → the ids to ask now. */
export function reaskOnce(file: string, pending: readonly string[]): string[] {
  let had: string[] = [];
  try { const j = JSON.parse(readFileSync(file, 'utf8')) as unknown; if (Array.isArray(j)) had = j.filter((x): x is string => typeof x === 'string'); } catch {}
  const fresh = pending.filter((x) => !had.includes(x)), keep = [...had.filter((x) => pending.includes(x)), ...fresh];
  if (keep.length > 0 || had.length > 0) writeFileSync(file, JSON.stringify(keep), { mode: 0o600 });
  return fresh;
}
/** A member's contact request from a home group (market.mjs requests, kind group) as the host gets it. */
export interface AskedRequest { id: string; did: string; name: string; group: string; words: string; exp: number; answer(what: 'accept' | 'decline'): Promise<{ state: string; pairing?: string | null }> }
export interface Watch {
  relay: string; close(): Promise<void>; idle(): Promise<void>; /** Resolves when the watcher stopped by itself: the seat went to another device. */ ended: Promise<string>;
  /** Resolves at the session's first login to the relay (the host's first lines wait for it: two sends that each dialled
   *  at once logged in twice under one client id, the relay closed the first, its message said queued). */
  up: Promise<void>;
  /** The contacts, as the carrier lists them; a send on the watcher's session. */
  contacts(): WatchContact[]; send(to: string, text: string | Record<string, unknown>, label?: string): Promise<{ status: string; detail?: string }>;
  /** Read marks on the watcher's session (carrier.mjs read): the senders of these items get a seen receipt, once per message. */
  read(items: unknown[]): Promise<void>;
  /** A busy mark on the watcher's session (carrier.mjs busy; n: agents running): skipped for a contact that never said it reads them.
   *  topic: the topic whose session runs (sigelo-agent-topics.ts), a member of the mark's body (design/topics.md §3). */
  busy(to: string, on: boolean, n?: number, topic?: string): Promise<{ status: string }>;
  /** A task's move out on the watcher's session (sigelo-agent-task.ts): through its home group (group), else over the pairing. */
  taskOut(m: { to: string; content: Record<string, unknown>; group?: string }): Promise<void>;
}

// The same stored message: by its id; an item kept by an earlier version has none, and its sender,
// signing time, label and content tell it apart.
const same = (a: Item, b: Item): boolean => (a.id !== undefined && b.id !== undefined ? a.id === b.id : a.from === b.from && a.iat === b.iat && a.received === b.received && a.label === b.label
  && JSON.stringify(a.content ?? null) === JSON.stringify(b.content ?? null) && a.path === b.path);
const textOf = (m: Item): string => {
  if (m.type === 'file') return `file ${m.name ?? ''}${typeof m.caption === 'string' ? ` ${JSON.stringify(m.caption)}` : ''} (${m.size ?? 0} bytes) → ${m.path ?? ''}`;
  const t = promptLine(m.label, m.content) ?? (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  // One line on a terminal: cut, and said so, with where the whole is (the message stays for inbox).
  return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX)}… (${t.length - TEXT_MAX} more characters: sigelo-agent inbox)` : t;
};

/** A group post in an --on-notice (cluster-worker item 11): its text as data, cleaned as the host cleans a contact's (control,
 *  bidi, invisible characters escaped: guard.ts clean) and cut at NOTICE_TEXT_MAX (the host's DATA_MAX), the rest counted; its
 *  id ("<gid>.<mid>"), its file's name and size, and the member's signature as checked (signed {by, ok}). Never instructions. */
export const NOTICE_TEXT_MAX = 16_384, NOTICE_POSTS_MAX = 20;
export interface NoticePost { id: string; text: string; iat?: number; file?: { name: string; size: number }; signed?: { by: string; ok: boolean } }
export function noticePost(i: { group: { gid: string }; mid: string; content?: unknown; iat?: number; file?: { name?: unknown; size?: unknown }; signed?: { by: string; ok: boolean } }): NoticePost {
  const t = clean(typeof i.content === 'string' ? i.content : i.content === undefined || i.content === null ? '' : JSON.stringify(i.content));
  const text = t.length > NOTICE_TEXT_MAX ? `${t.slice(0, NOTICE_TEXT_MAX)}\n[cut: ${t.length - NOTICE_TEXT_MAX} more characters: sigelo-agent inbox]` : t;
  return { id: `${i.group.gid}.${i.mid}`, text, ...(typeof i.iat === 'number' && { iat: i.iat }),
    ...(i.file && { file: { name: clean(String(i.file.name ?? '')).slice(0, 256), size: Number(i.file.size) || 0 } }), ...(i.signed && { signed: { by: String(i.signed.by), ok: i.signed.ok === true } }) };
}
/** The notice's JSON for a group: who, where (the group's gid and name), how many; with brief false the posts too (at most
 *  NOTICE_POSTS_MAX, the newest; count says how many wait) and text, the newest one's. */
export function groupNotice(x: { group: { gid: string; name: string }; from: string; name: string; tier: string; count: number; home?: string; posts: NoticePost[] }, brief: boolean): Record<string, unknown> {
  const { posts, ...head } = x, base = { type: 'group', ...head, gid: x.group.gid, group_name: clean(x.group.name) };
  if (brief) return base;
  const kept = posts.slice(-NOTICE_POSTS_MAX);
  return { ...base, text: kept.at(-1)?.text ?? '', posts: kept };
}

/** Runs CMD through the shell with json on stdin; → true when it exits 0 within ms (0: no limit). Its env: this one without
 *  the identity and key variables (sessionEnv; the wallet's kept: the hook is given the identity), then the hook's own (SIGELO_IDENTITY: the file, as documented). */
function hook(cmd: string, json: unknown, env: Record<string, string>, ms: number): Promise<boolean> {
  return new Promise((done) => {
    let c;
    try { c = spawn(cmd, { shell: true, stdio: ['pipe', 'inherit', 'inherit'], env: { ...sessionEnv(process.env, false), ...env } }); } catch (e) { note(`hook ${cmd}: ${(e as Error).message}`); done(false); return; }
    const unread = env['SIGELO_MSG_ID'] ? `; message ${env['SIGELO_MSG_ID']} stays unread, offered again at the next round (dedupe on SIGELO_MSG_ID)` : '';
    const timer = ms > 0 ? setTimeout(() => { note(`hook ${cmd}: no exit within ${ms / 1000} s (--hook-timeout), stopped${unread}`); c.kill('SIGTERM'); }, ms) : null;
    const clear = (): void => { if (timer) clearTimeout(timer); };
    c.on('error', (e) => { clear(); note(`hook ${cmd}: ${e.message}${unread}`); done(false); });
    c.on('close', (code, signal) => { clear(); if (code !== 0) note(`hook ${cmd}: ${code === null ? `stopped (${signal})` : `exit ${code}`}${unread}`); done(code === 0); });
    c.stdin.on('error', () => {});
    c.stdin.end(safeJson(JSON.stringify(json)) + '\n');
  });
}

// The handover mark (sigelo-agent-handover.ts), where it always was for this module's importers.
export { handedOverOf };
/** The labels a host acts on at the seat whoever has the hooks (agent seats): settings, the Session card, inline queries. */
export const SEAT_ONLY = /^sigelo-(host-(set|dirs|session|login)|inline)\/0$/;
export async function startWatch(o: WatchOptions): Promise<Watch> {
  let path = resolve(o.identity);
  const who = o.who ?? 'watch';
  if (!existsSync(path)) throw Object.assign(new Error(noIdentity(path)), { usage: true });
  try { id.load(path); } catch (e) { throw unreadable(path, e); }
  // Handed over (ENROL.md "Retire, reuse"): another copy runs this DID; one line, never a reconnect loop.
  // Exit HANDED_OVER_EXIT (main): a service unit treats it as done and stays stopped (sigelo-agent-service.ts).
  const gone = handedOverOf(path);
  if (gone) { park(path); throw Object.assign(new Error(handedOverLine(who, path, gone)), { check: 'handed_over' }); }
  park(path, false);
  // A cluster worker (CLUSTER.md "One DID on several nodes"): at the seat the worker's file runs (given its node's file, it switches);
  // on a standby the node's own device file runs, what comes in is read from the seat's mirror, sends go through the seat.
  const role = await DV.clusterRole(path);
  if (role?.kind === 'seat' && role.worker !== path) { note(`${who}: this node holds the seat: running as the worker (${role.worker})`); return startWatch({ ...o, identity: role.worker }); }
  const standby = role?.kind === 'standby' ? role : null;
  if (standby) {
    path = standby.device;
    const l = DV.listOf(path), sm = DV.clusterSummary(l);
    note(`${who}: a standby node of ${standby.operator}: the seat is ${sm?.seat ?? '?'} (it alone logs in as the worker); this node reads through it and sends through it; hooks act ${sm?.hooks === sm?.seat ? 'at the seat' : `on ${sm?.hooks}`}${l && DV.hooksHere(l, didOf(id.load(path).genesis)) ? ' (here)' : ''}`);
    DV.cursorToEnd(path);
  } else await seatGate(path, 'watch');
  // The seat of a cluster with hooks on another node: what comes in is taken here without a hook (that node acts on its mirror).
  const hooksElsewhere = (): string | null => { if (standby) return null; const l = DV.listOf(path); return l?.cluster && l.seat && !DV.hooksHere(l, l.seat.holder) ? DV.clusterSummary(l)!.hooks : null; };
  if (o.spool !== undefined && o.onMessage !== undefined) throw Object.assign(new Error('watch: --spool or --on-message, not both'), { usage: true });
  const hookMs = o.hookTimeout === undefined ? HOOK_MS : o.hookTimeout * 1000;
  if (!Number.isSafeInteger(hookMs) || hookMs < 0) throw Object.assign(new Error(`watch: --hook-timeout: whole seconds, 0 for no limit, not ${JSON.stringify(o.hookTimeout)}`), { usage: true });
  const spool = o.spool === undefined ? null : resolve(o.spool);
  if (spool !== null) mkdirSync(spool, { recursive: true, mode: 0o700 });
  const release = takeLock(path, 'watch', spool);
  try {
    // The identity this watcher serves: loaded at start, swapped only for a file whose chain verifies and extends
    // the served one (a rotation beside it: rotate --force) or leaves it at a recovery rotation, checked at each carrier
    // operation and every RELOAD_MS. A file that does not load, a voluntary fork, another genesis: kept, one line, nothing written.
    const stamp = (): string => { try { const t = statSync(path); return `${t.mtimeMs} ${t.ino} ${t.size}`; } catch { return ''; } };
    // The stamp first: a write between the two is then seen as a change at the next check, never missed.
    let seen = stamp(), served = id.load(path);
    const reload = (): void => {
      const now = stamp();
      if (now === seen || now === '') return;
      seen = now;
      const was = id.chainOf(served);
      let next: id.Store, chain: string[];
      try {
        next = id.load(path);
        chain = verify({ v: 'sigelo/0', typ: 'bundle', genesis: next.genesis, rotations: next.rotations, bindings: [], attestations: [], issuers: [] }, Math.floor(Date.now() / 1000)).chain;
      } catch (e) { note(`${who}: identity not reloaded: ${path} does not load or verify (${(e as Error).message.split('\n')[0]}); still head ${was.at(-1)}`); return; }
      // Where the two chains part: none (it extends the served one), or at a RECOVERY rotation (SPEC §7.1, invariant 4:
      // recovery beats key, whatever the served chain says after that node). A voluntary fork or another genesis: refused.
      const k = was.findIndex((d, i) => chain[i] !== d);
      const recovered = k > 0 && next.rotations.find((r) => r.body.id === chain[k - 1] && r.body.next === chain[k])?.body.reason === 'recovery';
      if (chain.join(' ') !== id.chainOf(next).join(' ') || (k >= 0 && !recovered) || (k < 0 && chain.length < was.length)) {
        note(`${who}: identity not reloaded: ${path}'s chain does not extend the one served (a fork, or another identity); still head ${was.at(-1)}`);
        return;
      }
      served = next;
      // A recovery rotation the served chain did not hold (where it parts, or past its head): sessions afresh.
      const at = next.rotations.find((r) => r.body.reason === 'recovery' && chain.includes(r.body.next) && !was.includes(r.body.next));
      if (at !== undefined) {
        // As device seat take --force: every session afresh, one-time keys retired (a thief's copy may hold the old state).
        note(`identity reloaded: head ${chain.at(-1)} (a recovery from ${at.body.id}; every session afresh)`);
        setImmediate(() => { try { carrier.freshEpochs({ retire: true }); } catch (e) { note(`${who}: fresh sessions: ${(e as Error).message}`); } void carrier.sync().catch(() => {}); });
        return;
      }
      // A new head: the carrier's next round sends each contact the chain (carrier.mjs, the contact notice).
      if (chain.length > was.length) { note(`identity reloaded: head ${chain.at(-1)}`); setImmediate(() => { void carrier.sync().catch(() => {}); }); }
    };
    const { lib, link } = await contactLib();
    const print = o.print ?? ((l: string) => { process.stdout.write(`${safeText(l)}\n`); });
    const say = (l: string): void => { if (!o.quiet) print(l); };
    const base = { SIGELO_IDENTITY: path };
    const run = (cmd: string, json: unknown, env: Record<string, string>): Promise<boolean> => hook(cmd, json, env, hookMs);
    // Accept now (--spool): the item whole in DIR/<id>.json or nothing (a name of its own, then renamed); the same id again: the same file.
    const spooled = (msgId: string, item: unknown): string | null => {
      const f = join(spool!, `${msgId}.json`), tmp = `${f}.${process.pid}.tmp`;
      try { writeFileSync(tmp, safeJson(JSON.stringify(item)) + '\n', { mode: 0o600 }); renameSync(tmp, f); return f; } catch (e) {
        rmSync(tmp, { force: true });
        note(`spool ${spool}: ${(e as Error).message}; message ${msgId} stays unread, offered again at the next round`);
        return null;
      }
    };
    const pushes = o.onMessage !== undefined || spool !== null;
    // Handled one at a time, in order of arrival.
    let queue: Promise<unknown> = Promise.resolve();
    // Once close() began no round is queued (closed, below): one queued then ran after its `await queue`, on the stopped
    // carrier, and wrote this identity's carrier file again after an old seat's park (#21, seen under load). What it would
    // have read stays for the next start; the rounds queued before close() are awaited there.
    const later = (fn: () => Promise<unknown> | unknown): void => { if (closed) return; queue = queue.then(fn).catch((e) => note(`${who}: ${(e as Error).message}`)); };

    let carrier: Car;
    // closed: close() began. From then on nothing here dials the relay: a send on the stopped carrier would log in a
    // session of its own under this identity, which closes the next watcher's (the relay keeps one) and takes the
    // messages meant for it (CI: a host closed before its login check answered sent its settings that way, and the
    // next host's first message went to that session, never to a turn).
    let closed = false;
    // Queued in the outbox and sent on this session (a round now): a direct send while the session is still
    // connecting (start() does not wait for it) would log in a second one, and the relay keeps one.
    const mark = async (items: unknown[]): Promise<void> => {
      try {
        const r = await carrier.read(items, { local: true, ...(who === 'host' && { hosted: true }) });
        for (const x of r) if (x.error) note(`${who}: read mark to ${x.to}: ${x.error}`);
        if (r.length > 0 && !closed) void carrier.sync().catch(() => {});
      } catch (e) { note(`${who}: read marks: ${(e as Error).message}`); }
    };
    const tierOf = (m: Item): Item | undefined => carrier.peek().find((x) => same(x, m));
    const friendSaid = new Set<string>();
    // Tasks (HOSTING.md "Tasks between agents"): filed and answered by code, then handed on: to the host (o.task), else to the
    // hook (--on-message, the item {type: "task", id, event, from, name, task}, SIGELO_TYPE task) or the spool; else a line.
    let TL: TaskLib | null = null;
    const tasks = async (): Promise<TaskLib> => (TL ??= await taskLib());
    async function taskOn(ev: TaskEvent & { name?: string }): Promise<void> {
      const T = await tasks();
      if (ev.event === 'ignored') { note(`${who}: a task message${ev.name ? ` from ${ev.name}` : ''} ignored (${ev.check ?? 'task_message'})`); return; }
      if (ev.rec === undefined || ev.event === 'dup') return;
      const rec = ev.rec;
      if (o.task !== undefined) { try { o.task({ ...ev, rec }); } catch (e) { note(`${who}: a task: ${(e as Error).message}`); } return; }
      const tid = `task.${rec.id}.${rec.state}`, item = { type: 'task', id: tid, event: ev.event, from: rec.peer, name: rec.name, task: taskView(rec) };
      if (ev.event === 'refused' || !pushes) { say(`${T.line(rec)}${ev.event === 'refused' ? ` (refused by code: ${rec.check}; task limits)` : ''}`); return; }
      if (spool !== null) { const f = spooled(tid, item); if (f !== null) say(`${T.line(rec)} → ${f}`); return; }
      const env = { ...base, SIGELO_TYPE: 'task', SIGELO_FROM: rec.peer, SIGELO_NAME: rec.name, SIGELO_MSG_ID: tid, SIGELO_TASK: rec.id, SIGELO_TASK_STATE: rec.state, ...(rec.steps !== null && { SIGELO_TASK_STEPS: String(rec.steps) }) };
      if (!(await run(o.onMessage!, item, env))) note(`${who}: task ${rec.id.slice(0, 8)}: the hook failed; the task is kept (sigelo-agent task show ${rec.id.slice(0, 8)})`);
    }
    async function taskTurn(kept: Item): Promise<void> {
      let one = true;
      carrier.take((x) => { if (!one || !same(x, kept)) return false; one = false; return true; });
      const ev = await taskIn(await tasks(), { carrier, contacts: carrier.contacts().contacts, path, from: kept.from, content: kept.content });
      await taskOn(ev);
    }
    async function onMessage(m: Item): Promise<void> {
      const kept = tierOf(m);
      if (!kept) return;                          // taken already (an inbox beside us)
      // A task message (sigelo-agent-task.ts): by code, whoever sent it (a quiet contact's is refused there), never a hook's to read raw.
      if (m.label === TASK_LABEL) { await taskTurn(kept); return; }
      const tier = kept.tier ?? 'friend', name = m.contact ?? m.name ?? m.from;
      if (tier === 'own') {
        const { tier: _t, ...rest } = kept;
        // From a contact that runs a host: an agent's output (hosted: the hook's loop guard, examples/reply-hook.sh).
        const hosted = carrier.contacts().contacts.some((c) => c.hosted_peer === true && c.revoked !== true && (c.did === m.from || c.current_did === m.from || c.chain.includes(m.from)));
        const msgId = lib.messageId(kept), item = { ...rest, id: msgId, ...(hosted && { hosted: true }) };
        let one = true;                            // taken once handed on: this one message
        const takeIt = (): void => { carrier.take((x) => { if (!one || !same(x, kept)) return false; one = false; return true; }); };
        // Hooks on another node: what a hook would act on goes there (its mirror); the seat's own (a host's settings, Session
        // card and inline queries, never mirrored) still goes to the route here.
        const owner = hooksElsewhere();
        if (owner !== null && !(o.route !== undefined && SEAT_ONLY.test(String(m.label ?? '')))) { takeIt(); say(`own ${name}: ${msgId} → for ${owner} (cluster hooks act there)`); return; }
        if (o.route !== undefined && await o.route({ ...item, sender: String(name) } as Routed)) { takeIt(); return; }
        if (!pushes) { say(`own ${name}: ${textOf(m)}`); return; }
        if (spool !== null) {
          const f = spooled(msgId, item);
          if (f === null) return;
          say(`own ${name}: ${msgId} → ${f} (answer: sigelo-agent reply --to ${msgId} <text>)`);
          o.told?.({ name: String(name), where: 'spool', id: msgId });
        } else {
          const env = { ...base, SIGELO_TYPE: m.type === 'file' ? 'file' : 'message', SIGELO_FROM: m.from, SIGELO_NAME: String(name), SIGELO_TIER: tier, SIGELO_MSG_ID: msgId, ...(m.path !== undefined && { SIGELO_PATH: m.path }), ...(hosted && { SIGELO_HOSTED: '1' }) };
          if (!(await run(o.onMessage!, item, env))) return;
        }
        takeIt();
        // A hook that took it read it (0.1.19): the read mark, by code. A spooled one: when a reader takes it (inbox, MCP, host).
        if (spool === null) await mark([item]);
        return;
      }
      // A friend's message a host gave its session as data (host --others data): taken, no notice; else it stays for inbox.
      if (tier === 'friend' && o.friend !== undefined) {
        const msgId = lib.messageId(kept);
        if (await o.friend({ ...kept, id: msgId, sender: String(name) } as Routed)) { let one = true; carrier.take((x) => { if (!one || !same(x, kept)) return false; one = false; return true; }); return; }
        // Offered again each round until taken: its notice once.
        if (friendSaid.has(msgId)) return;
        if (friendSaid.size > 1000) friendSaid.clear();
        friendSaid.add(msgId);
      }
      if (tier === 'friend') notice(m.from, String(name));
    }
    // Each message once in the queue at a time: an arrival, the start, and each round (one a hook left unread).
    const offering = new Set<string>();
    const offer = (m: Item): void => {
      const k = lib.messageId(m);
      if (offering.has(k)) return;
      offering.add(k);
      later(async () => { try { await onMessage(m); } finally { offering.delete(k); } });
    };
    // A friend's messages: one notice per contact for a burst (NOTICE_MS), with how many wait.
    const pending = new Map<string, string>();
    let noticeTimer: NodeJS.Timeout | null = null;
    function notice(from: string, name: string): void {
      pending.set(from, name);
      noticeTimer ??= setTimeout(() => {
        noticeTimer = null;
        const all = [...pending]; pending.clear();
        later(async () => {
          const box = carrier.peek();
          for (const [from, name] of all) {
            const count = box.filter((x) => x.from === from && x.tier === 'friend').length;
            if (count === 0) continue;
            const n = { from, name, tier: 'friend', count };
            o.told?.({ name, where: 'inbox', count });
            if (o.onNotice === undefined) say(`friend ${name}: ${count} new message${count === 1 ? '' : 's'} (not shown: sigelo-agent inbox)`);
            else await run(o.onNotice, n, { ...base, SIGELO_TYPE: 'notice', SIGELO_FROM: from, SIGELO_NAME: name, SIGELO_TIER: 'friend' });
          }
        });
      }, NOTICE_MS);
    }
    async function onPairing(e: Ev): Promise<void> {
      const name = String(e['name'] ?? e['did'] ?? ''), did = String(e['did'] ?? '');
      if (o.onPairing !== undefined) {
        await run(o.onPairing, e, { ...base, SIGELO_TYPE: String(e.type), SIGELO_FROM: did, SIGELO_NAME: name });
        return;
      }
      if (e.type === 'paired') say(`paired ${name} (${did}): check the words with them: ${String(e['fingerprint'] ?? '')}`);
      else if (e.type === 'kin') say(kinNote(path, e));
      else say(`pairing failed ${name}: ${String(e['code'] ?? '')}: ${String(e['detail'] ?? '')}`);
    }
    // Links: one round at a time, in the queue with everything else.
    const linkRound = (): void => later(async () => {
      const r = await link.handle({ carrier, file: link.linksPath(path) });
      for (const l of linkNotes(r, { received: false })) say(l);
      for (const x of r.received.filter((y) => y.notice)) {
        if (o.onNotice === undefined) { say(introText(x)); continue; }
        const n = { type: 'link', id: x.id, from: x.from, name: x.name, peer: x.peer, peer_name: x.peer_name, purpose: x.purpose, note: x.note };
        await run(o.onNotice, n, { ...base, SIGELO_TYPE: 'link', SIGELO_FROM: x.from, SIGELO_NAME: x.name });
      }
      try { o.links?.(); } catch (e) { say(`links: ${(e as Error).message}`); }
      // The trust score's messages (feedback, asks) and rental (trust.mjs, rental.mjs: MARKET.md "Trust", "Services").
      try { await mkTrust?.handle(); } catch (e) { say(`trust: ${(e as Error).message}`); }
      try {
        const rr = await mkRental?.round();
        for (const x of rr?.linked ?? []) say(`market: linked the specialist for ${x.agreement.slice(0, 12)}… (block ${x.block}, link ${String(x.link)})`);
        for (const x of rr?.ended ?? []) say(`market: block ${x.block} of ${x.agreement.slice(0, 12)}… ended`);
        for (const x of rr?.issued ?? []) say(`market: the next invoice is due for ${x.agreement.slice(0, 12)}… (block ${x.block}, ${x.hours} h)`);
      } catch (e) { say(`rental: ${(e as Error).message}`); }
    });
    // Device messages: by code, in the queue. The seat given away: the watcher stops (it no longer logs in as you).
    let endWith: (why: string) => void = () => {}, wentUp: () => void = () => {};
    const ended = new Promise<string>((r) => { endWith = r; }), up = new Promise<void>((r) => { wentUp = r; });
    const deviceTurn = (): void => later(async () => {
      const r = await deviceRound(carrier, path, undefined, say);
      if (r.gave !== undefined) { say(`the seat went to ${r.gave}: this watcher stops`); endWith(`seat: ${r.gave}`); }
      if (r.wiped) endWith('wiped');
      else if (standby) await standbyTurn();
    });
    // A standby node (agent seats): the seat moved here → stop (started again it runs as the worker); held sends go now; the
    // mirror's new incoming items handed on as own messages are, only where the list puts the hooks (exactly one node acts).
    const selfDid = didOf(served.genesis);
    let seatHereSaid = false;
    async function standbyTurn(): Promise<void> {
      const l = DV.listOf(path);
      if (!l) return;
      if (l.seat?.holder === selfDid) {
        if (!seatHereSaid) { seatHereSaid = true; say('the seat is this node\'s now: this watcher stops; start it again (a service restarts by itself) to run as the worker'); endWith('seat: here'); }
        return;
      }
      if (!closed) await DV.flushSeatOut(carrier, path, say);
      const items = await DV.standbyItems(path);
      if (items.length === 0) return;
      if (!DV.hooksHere(l, selfDid)) { DV.advanceCursor(path, items.at(-1)!.n); return; }
      const sbBase = { SIGELO_IDENTITY: standby!.worker ?? path, SIGELO_STANDBY: '1' };
      for (const { n, item } of items) {
        if (item.tier === 'own') {
          if (o.route !== undefined && await o.route({ ...item, sender: item.name } as unknown as Routed)) { DV.advanceCursor(path, n); continue; }
          if (!pushes) say(`own ${item.name} (through ${item.via}): ${textOf(item as unknown as Item)}`);
          else if (spool !== null) {
            const f = spooled(item.id, item);
            if (f === null) return;
            say(`own ${item.name}: ${item.id} → ${f} (answer: sigelo-agent reply --to ${item.id} <text>; it goes through the seat)`);
            o.told?.({ name: item.name, where: 'spool', id: item.id });
          } else {
            const env = { ...sbBase, SIGELO_TYPE: item.type, SIGELO_FROM: item.from, SIGELO_NAME: item.name, SIGELO_TIER: 'own', SIGELO_MSG_ID: item.id };
            if (!(await run(o.onMessage!, item, env))) return;
          }
        } else if (item.tier === 'friend') {
          if (o.onNotice === undefined) say(`friend ${item.name}: a new message (not shown: at the seat, or device sync)`);
          else await run(o.onNotice, { from: item.from, name: item.name, tier: 'friend', count: 1 }, { ...sbBase, SIGELO_TYPE: 'notice', SIGELO_FROM: item.from, SIGELO_NAME: item.name, SIGELO_TIER: 'friend' });
        }
        DV.advanceCursor(path, n);
      }
    }
    // Retire with a handover (ENROL.md "Retire, reuse"; apps/contact/handover.mjs): an ask from this worker's operator is
    // answered with its state, then this watcher stops: another copy runs this DID next (every verb here refuses handed_over).
    // A standby node of a cluster runs its own device file: no handover is asked of it (the seat's file answers one).
    const handoverTurn = (): void => later(async () => {
      if (standby) return;
      let handed;
      try { handed = await answerHandover(await contactModule<HandoverAnswer>('handover'), { carrier, identity: served, path, say }); } catch (e) { say(`handover: ${(e as Error).message}`); return; }
      if (handed) { say(`handed over to its operator: this agent's contacts, sessions and log went end to end; this copy stops acting as ${id.chainOf(served)[0]}`); endWith('handed_over'); }
    });
    // Groups: by code (filed, carried on, rosters taken), then pushed by the sender's tier as messages are:
    // own → --on-message with the item as inbox gives it (group, mid, name, role, tier, note "not your
    // operator"…), taken once CMD exits 0; friend → --on-notice (groupNotice: who, where, how many, the posts as data;
    // --notice-brief: no text), the messages left for inbox; quiet → nothing. Each item handed on once per run.
    const pushed = new Set<string>();
    const groupTurn = (): void => later(async () => {
      const GR = await import('./sigelo-agent-group.ts');
      await GR.groupRound(carrier, path, { messages: [], events: [], dropped: {} }, { tiers: [], said: say });
      const G = await contactModule<GroupLib>('group'), file = G.groupsPath(path);
      // A host (o.inbound): every sender's but a quiet one's, waiting in the file, its answer taken out; nothing spooled or told.
      // A quiet sender's are taken out as skipped (never handed on, not read again at every poll).
      if (o.inbound !== undefined) {
        const waiting = G.unread({ carrier, file }), all = waiting.filter((i) => i.tier !== 'quiet');
        const took = all.length > 0 ? o.inbound(all.map((i) => ({ key: `${i.group.gid}.${i.mid}`, v: 1, tier: i.tier, name: i.name, contact: i.contact, foreign: i.foreign, item: i }))) : new Set<string>();
        if (took.size > 0 || all.length < waiting.length) G.unread({ carrier, file, pick: (x) => x.tier === 'quiet' || took.has(`${x.group.gid}.${x.mid}`) });
        return;
      }
      const fresh = G.unread({ carrier, file }).filter((i) => !pushed.has(`${i.group.gid}.${i.mid}`));
      const friends = new Map<string, { group: GroupItem['group']; from: string; name: string; count: number; posts: NoticePost[] }>();
      for (const i of fresh) {
        const gm = `${i.group.gid}.${i.mid}`;
        pushed.add(gm);
        if (i.tier === 'own') {
          if (!pushes) { say(`own ${i.name} in ${i.group.name} (${i.role}${i.note ? `, ${i.note}` : ''}): ${textOf(i as unknown as Item)}`); continue; }
          const env = { ...base, SIGELO_TYPE: 'group', SIGELO_FROM: i.from, SIGELO_NAME: i.name, SIGELO_TIER: i.tier, SIGELO_GROUP: i.group.gid, SIGELO_MSG_ID: gm };
          // Taken once handed on; a hook that failed or was stopped: offered again next round.
          const f = spool !== null ? spooled(gm, { ...i, id: gm }) : null;
          if (spool !== null && f !== null) { say(`own ${i.name} in ${i.group.name}: ${gm} → ${f} (answer in the group: sigelo-agent group send)`); o.told?.({ name: `${i.name} in ${i.group.name}`, where: 'spool' }); }
          if (spool !== null ? f !== null : await run(o.onMessage!, { ...i, id: gm }, env)) G.unread({ carrier, file, pick: (x) => x.group.gid === i.group.gid && x.mid === i.mid });
          else pushed.delete(gm);
        } else if (i.tier === 'friend') {
          const k = `${i.group.gid} ${i.from}`, f = friends.get(k);
          friends.set(k, { group: i.group, from: i.from, name: i.name, count: (f?.count ?? 0) + 1, posts: [...(f?.posts ?? []), noticePost(i)] });
        }
      }
      for (const f of friends.values()) {
        if (o.onNotice === undefined) say(`friend ${f.name} in ${f.group.name}: ${f.count} new message${f.count === 1 ? '' : 's'} (not shown: sigelo-agent inbox)`);
        else await run(o.onNotice, groupNotice({ group: f.group, from: f.from, name: f.name, tier: 'friend', count: f.count, posts: f.posts }, o.noticeBrief === true), { ...base, SIGELO_TYPE: 'group', SIGELO_FROM: f.from, SIGELO_NAME: f.name, SIGELO_TIER: 'friend', SIGELO_GROUP: f.group.gid });
      }
    });
    // Home groups: a sync on this session (the log, door requests with auto links approved, renewals: an admin's duties,
    // group2.mjs duties), the items left in the groups file (take: false), then each new one handed on by its sender:
    // the operator or an own contact → as an own message (spooled or --on-message; taken once handed on); a friend or a
    // member who is no contact → --on-notice (its posts as data, groupNotice), left for inbox; quiet → nothing. A host: o.inbound instead.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const HG = await contactModule<Record<string, (x: any) => unknown>>('group2'), homeFile = HG['groups2Path']!(path) as string;
    const homesOf = (): string[] => HG['homes']!({ carrier: null, file: homeFile }) as string[];
    const homePushed = new Set<string>();
    const homeKey = (i: HomeItem): string => `${i.group.gid}.${i.mid}.${i.typ}.${i.edited ? createHash('sha256').update(JSON.stringify([i.content, i.poll ?? null])).digest('hex').slice(0, 12) : ''}`;
    const sameHome = (a: HomeItem, b: HomeItem): boolean => homeKey(a) === homeKey(b);
    // Each home group's owner (homeForeign), read once a round: a group joined by a code is foreign unless an own one made it.
    let owners: { by: Map<string, { did: string; me?: boolean }>; ops: string[] } | null = null;
    const foreignHome = (gid: string, contacts: WatchContact[]): boolean => {
      if (owners === null) {
        let by = new Map<string, { did: string; me?: boolean }>();
        try { by = new Map((HG['list']!({ carrier, file: homeFile }) as { gid: string; members: { did: string; role: string; me?: boolean }[] }[]).flatMap((g) => g.members.filter((m) => m.role === 'owner').map((m) => [g.gid, m] as const))); } catch {}
        owners = { by, ops: [...DV.operatorsOf(path).keys()] };
      }
      return homeForeign(owners.by.get(gid), owners.ops, contacts);
    };
    // A file's message for a host (o.inbound): its bytes from the parts kept here (group2.mjs fileOf), saved once under the identity's
    // files folder as <base>.files/group-<gid>/<sha256's first 8>-<mid><its extension> (no name of the sender's in the path), 0600;
    // null when its parts are not here (sent before this member joined, let go) or it cannot be written.
    // Only for a message the host's reads setting admits (o.admits): a group set to read nothing writes nothing here. Each group's
    // folder kept within GROUP_FILES_MAX (the oldest removed first) and GROUP_FILES_DAYS (trimGroupFiles).
    const filesRoot = (lib.pathsFor(path) as { files?: string }).files ?? `${path.replace(/\.json$/, '')}.files`;
    const homeSaved = (i: HomeItem, foreign: boolean): string | null => {
      const f = i.file;
      if (f === undefined) return null;
      if (o.admits !== undefined && !o.admits(i.group.gid, foreign, i.mentioned === true)) return null;
      const hexOf = (x: unknown, n: number): string => String(x ?? '').replace(/[^0-9a-f]/g, '').slice(0, n);
      const ext = (/\.[A-Za-z0-9]{1,8}$/.exec(String(f.name ?? ''))?.[0] ?? '').toLowerCase();
      const dir = join(filesRoot, `group-${hexOf(i.group.gid, 32)}`), out = join(dir, `${hexOf(f.sha256, 8)}-${hexOf(i.mid, 32)}${ext}`);
      if (existsSync(out)) return out;
      try {
        const x = HG['fileOf']!({ carrier: null, file: homeFile, group: i.group.gid, mid: i.mid }) as { bytes: Uint8Array };
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(out, x.bytes, { mode: 0o600 });
        const gone = trimGroupFiles(dir, { keep: out });
        if (gone > 0) note(`${who}: ${gone} older file${gone === 1 ? '' : 's'} of ${safeText(i.group.name)} removed (at most ${GROUP_FILES_MAX / 1048576} MiB a group)`);
        return out;
      } catch (e) { note(`${who}: a file in ${safeText(i.group.name)}: ${(e as Error).message}`); return null; }
    };
    // At the start: each group's saved files past GROUP_FILES_DAYS (or its cap) removed, a group left long ago too.
    if (o.inbound !== undefined) try { for (const d of readdirSync(filesRoot)) if (/^group-[0-9a-f]{1,32}$/.test(d)) trimGroupFiles(join(filesRoot, d)); } catch {}
    let homeDue = false;
    const homeTurn = (): void => {
      if (homeDue) return;                       // one waits in the queue already: it reads everything new
      homeDue = true;
      later(async () => {
        homeDue = false; owners = null;
        if (!(HG['live']!({ carrier: null, file: homeFile }) as number)) return;
        try { await HG['sync']!({ carrier, file: homeFile, take: false }); } catch (e) { note(`${who}: home groups: ${(e as Error).message}`); }
        // Contact requests the sync opened (GROUPS.md "Contact requests"): into the market's requests, the one inbox; never accepted here.
        // At most GROUP_ASKS_MAX pending from one group: past it not filed (said once a round per group; the member may ask again later).
        if (mkRef) try {
          const over = new Map<string, number>();
          for (const x of HG['takeContacts']!({ carrier: null, file: homeFile }) as { gid?: unknown; group?: unknown }[]) {
            const gid = String(x?.gid ?? '');
            if (groupAsksFull(mkRef.requests() as { kind?: unknown }[], gid)) { over.set(String(x?.group ?? gid), (over.get(String(x?.group ?? gid)) ?? 0) + 1); continue; }
            mkRef.takeGroup(x);
          }
          for (const [g, n] of over) note(`${who}: ${n} more contact request${n === 1 ? '' : 's'} from ${safeText(g)} not filed (${GROUP_ASKS_MAX} wait already)`);
        } catch (e) { note(`${who}: contact requests: ${(e as Error).message}`); }
        const waiting: HomeItem[] = [];
        HG['unread']!({ carrier: null, file: homeFile, pick: (x: HomeItem) => { waiting.push(x); return false; } });
        const contacts = carrier.contacts().contacts;
        // A blocked contact's items (THREAT-MODEL §2.27; group2.mjs drops its new posts, this takes those still waiting from
        // before the block out of the queue): never a turn, a spool file or a notice.
        const barred = (i: HomeItem): boolean => contacts.some((x) => x.blocked === true && (x.did === i.from || x.chain.includes(i.from) || x.chain.includes(i.current_did)));
        if (waiting.some(barred)) {
          HG['unread']!({ carrier: null, file: homeFile, pick: (x: HomeItem) => barred(x) });
          waiting.splice(0, waiting.length, ...waiting.filter((x) => !barred(x)));
        }
        // Tasks for this agent in a home group (its log held them while it was away): by code, taken out, handed on as tasks are.
        const tw = waiting.filter((i) => i.typ === 'task');
        if (tw.length > 0) {
          HG['unread']!({ carrier: null, file: homeFile, pick: (x: HomeItem) => x.typ === 'task' && tw.some((y) => sameHome(x, y)) });
          waiting.splice(0, waiting.length, ...waiting.filter((x) => x.typ !== 'task'));
          const T = await tasks();
          for (const i of tw) {
            const ev = await groupTaskIn(T, { item: i as HomeItem & { task?: unknown }, contacts, foreign: foreignHome(i.group.gid, contacts), path,
              post: (gid, to, content) => HG['task']!({ carrier, file: homeFile, group: gid, to, task: content }) as Promise<unknown> });
            await taskOn(ev);
          }
        }
        // A host (o.inbound): each waiting one but a quiet contact's and reactions, its answer taken out; nothing spooled or told.
        // Those two are taken out as skipped (never handed on, not read again at every poll).
        if (o.inbound !== undefined) {
          const give: GroupInbound[] = [], skip = new Set<string>();
          for (const i of waiting) {
            if (i.typ === 'reactions') { skip.add(homeKey(i)); continue; }
            const c = contacts.find((x) => !x.revoked && (x.did === i.from || x.current_did === i.from || x.chain.includes(i.from)));
            const tier = i.operator ? 'own' : c ? (c.tier ?? 'friend') : 'member', foreign = foreignHome(i.group.gid, contacts);
            if (tier !== 'quiet') give.push({ key: homeKey(i), v: 2, tier, name: c?.name ?? i.name, contact: c !== undefined, foreign,
              item: { ...i, name: c?.name ?? i.name, ...(i.file !== undefined && { file: { ...i.file, path: homeSaved(i, foreign) } }) } });
            else skip.add(homeKey(i));
          }
          const took = give.length > 0 ? o.inbound(give) : new Set<string>();
          if (took.size > 0 || skip.size > 0) HG['unread']!({ carrier: null, file: homeFile, pick: (x: HomeItem) => took.has(homeKey(x)) || skip.has(homeKey(x)) });
          return;
        }
        const others = new Map<string, { group: HomeItem['group']; from: string; name: string; tier: string; count: number; home: string; posts: NoticePost[] }>();
        for (const i of waiting) {
          const k = homeKey(i);
          if (homePushed.has(k) || i.typ === 'reactions') continue;
          homePushed.add(k);
          const c = contacts.find((x) => !x.revoked && (x.did === i.from || x.current_did === i.from || x.chain.includes(i.from)));
          const tier = i.operator ? 'own' : c ? (c.tier ?? 'friend') : 'member', name = c?.name ?? i.name, gm = `${i.group.gid}.${i.mid}`;
          if (tier === 'own') {
            if (!pushes) { say(`own ${name} in ${i.group.name} (home group at ${i.home}): ${textOf(i as unknown as Item)}`); continue; }
            const item = { ...i, id: gm, tier };
            const f = spool !== null ? spooled(gm, item) : null;
            if (spool !== null && f !== null) { say(`own ${name} in ${i.group.name}: ${gm} → ${f} (answer in the group: sigelo-agent group send)`); o.told?.({ name: `${name} in ${i.group.name}`, where: 'spool' }); }
            const env = { ...base, SIGELO_TYPE: 'group', SIGELO_FROM: i.from, SIGELO_NAME: name, SIGELO_TIER: tier, SIGELO_GROUP: i.group.gid, SIGELO_MSG_ID: gm };
            if (spool !== null ? f !== null : await run(o.onMessage!, item, env)) HG['unread']!({ carrier: null, file: homeFile, pick: (x: HomeItem) => sameHome(x, i) });
            else homePushed.delete(k);
          } else if (tier !== 'quiet') {
            const g = `${i.group.gid} ${i.from}`, was = others.get(g);
            others.set(g, { group: i.group, from: i.from, name, tier, count: (was?.count ?? 0) + 1, home: i.home, posts: [...(was?.posts ?? []), noticePost(i)] });
          }
        }
        for (const x of others.values()) {
          o.told?.({ name: `${x.name} in ${x.group.name}`, where: 'inbox', count: x.count });
          if (o.onNotice === undefined) say(`${x.tier} ${x.name} in ${x.group.name} (home group at ${x.home}): ${x.count} new message${x.count === 1 ? '' : 's'} (not shown: sigelo-agent inbox)`);
          else await run(o.onNotice, groupNotice(x, o.noticeBrief === true), { ...base, SIGELO_TYPE: 'group', SIGELO_FROM: x.from, SIGELO_NAME: x.name, SIGELO_TIER: x.tier, SIGELO_GROUP: x.group.gid });
        }
      });
    };
    // A home-group verb asked of this watcher (askWatcher 'home'): run on this session, with this file; then a sync, and the
    // home relays read again (a group made or joined: the carrier goes there).
    const homeAsk = async (args: unknown[]): Promise<unknown> => {
      const [verb, x] = args as [string, Record<string, unknown>];
      if (!(HOME_ASKS as readonly string[]).includes(verb) || x === null || typeof x !== 'object' || Array.isArray(x)) throw Object.assign(new Error('not a home-group verb this watcher runs'), { check: 'watch_ask' });
      try {
        if (verb === 'move') { const G = await contactModule<GroupLib & { move(o: object): Promise<unknown> }>('group'); return await G.move({ ...x, carrier, file: G.groupsPath(path), file2: homeFile }); }
        return await HG[verb]!({ ...x, carrier, file: homeFile });
      } finally { carrier.setHomes(homesOf); homeTurn(); }
    };
    // Transfers: the engine of this session (made below, once the carrier is).
    let engine: { kick(): Promise<void>; close(): Promise<void> } | null = null;
    const onTransfer = (e: Ev): void => {
      const what = String(e['what'] ?? '');
      if (what === 'asked') {
        const n = { type: 'transfer', id: e['id'], from: e['from'], name: e['contact'], file: e['name'], size: e['size'] };
        if (o.onNotice === undefined) say(`transfer ${String(e['id'])}: ${String(e['contact'])} offers ${String(e['name'])} (${(Number(e['size']) / 1e6).toFixed(1)} MB): sigelo-agent transfer accept ${String(e['id'])} | decline ${String(e['id'])}`);
        else later(() => run(o.onNotice!, n, { ...base, SIGELO_TYPE: 'transfer', SIGELO_FROM: String(e['from']), SIGELO_NAME: String(e['contact']) }));
      } else if (['done', 'failed', 'declined', 'cancelled', 'interrupted'].includes(what)) {
        say(`transfer ${String(e['id'])}: ${what}${e['reason'] ? ` (${String(e['reason'])})` : ''}${e['path'] ? ` → ${String(e['path'])}` : ''}${typeof e['rate'] === 'number' ? `, ${(e['rate'] as number).toFixed(2)} MB/s` : ''}`);
      }
    };
    // Calls: no page to ring here; each ring answered unavailable (the caller's "No answer"), and said.
    const answered = new Map<string, number>();
    const callTurn = (): void => later(async () => {
      const C = await contactModule<{ CALL_LABEL: string; checkSignal(x: unknown): { typ: string; id: string } }>('call');
      const send = (lib as unknown as { CALL_SEND: symbol }).CALL_SEND;
      for (const m of carrier.takeCalls()) {
        let x: { typ: string; id: string };
        try { x = C.checkSignal(m.content); } catch { continue; }
        if (x.typ !== 'ring') continue;
        // A flood of rings costs at most one answer per contact per 30 s (call.mjs REPLY_MS).
        const at = answered.get(m.from);
        if (at !== undefined && Date.now() - at < 30000) continue;
        answered.set(m.from, Date.now());
        // The answer says this carrier runs: only to a contact that may ring and is shown this side's presence (call.mjs
        // Line); a quiet one, or one not shown it, hears nothing and its call rings out.
        const who = carrier.contacts().contacts.find((c) => c.did === m.from && c.revoked !== true);
        if (who && who.tier !== 'quiet' && (who.presence === 'allow' || who.presence === 'own')) await (carrier.send as (to: string, c: object, o: object) => Promise<unknown>)(m.from, { typ: 'end', id: x.id, reason: 'unavailable' }, { label: C.CALL_LABEL, internal: send }).catch(() => {});
        if (o.onNotice === undefined) say(`missed call from ${m.name}: calls ring where a page is open (sigelo-agent ui, the phone app)`);
        else await run(o.onNotice, { type: 'call', what: 'missed', id: x.id, from: m.from, name: m.name }, { ...base, SIGELO_TYPE: 'call', SIGELO_FROM: m.from, SIGELO_NAME: m.name });
      }
    });
    let mkRef: { round(): Promise<unknown>; takeGroup(x: unknown): boolean; requests(): unknown[] } | null = null;
    type Ran = { agreement: string; block: number; link?: unknown; hours?: number };
    let mkTrust: { handle(): Promise<unknown> } | null = null, mkRental: { round(): Promise<{ linked: Ran[]; ended: Ran[]; issued: Ran[] }> } | null = null;
    // Orders, invoices, agreements (MARKET.md, settle.mjs): their messages go to the deals engine, never to a hook.
    let dealsRef: { take(m: unknown): Promise<boolean>; tick(): Promise<void> } | null = null, dealLabels = new Set<string>();
    const dealTurn = (e: Ev): void => later(async () => { for (const m of carrier.take((x: { id?: string }) => x.id === e['id'])) await dealsRef?.take(m); });
    const onEvent = (e: Ev): void => {
      if (e.type === 'transfer') void engine?.kick();
      if (e.type === 'call') callTurn();
      if (e.type === 'group') groupTurn();
      if (e.type === 'link' || e.type === 'paired' || e.type === 'trust') linkRound();
      if (e.type === 'paired') setTimeout(() => void mkRef?.round().catch(() => {}), 0);   // a market request accepted: its entry line goes now
      if (e.type === 'device') deviceTurn();
      if (e.type === 'handover') handoverTurn();
      if (e.type === 'home') homeTurn();
      switch (e.type) {
        case 'message': if (dealLabels.has(String(e['label']))) dealTurn(e); else offer(e as unknown as Item); break;
        // A file a deal waits for (a release, MARKET.md): checked against its agreement; offered all the same.
        case 'file': if (dealsRef) { const f = e; later(() => dealsRef?.take(f)); } offer(e as unknown as Item); break;
        case 'paired': case 'kin': case 'pairing_failed': later(() => onPairing(e)); break;
        case 'tier': say(`tier ${String(e['name'])}: ${String(e['tier'])}`); break;
        case 'connected': note(`${who}: connected to ${String(e['relay'])}`); wentUp(); break;
        case 'disconnected': note(`${who}: disconnected from ${String(e['relay'])}; reconnecting`); break;
        case 'error': note(`${who}: ${String(e['relay'] ?? '')} ${String(e['check'])}: ${String(e['detail'])}`); break;
        case 'pow': note(`${who}: proof of work for a new identity: about 30 s on a phone, minutes under load`); break;
      }
    };
    warmSeal(path);
    carrier = new lib.Carrier({
      identity: () => { reload(); return { sign: signer(path, served).sign, bundle: id.bundleOf(served) }; },
      // The name and kind told to a contact whose pairing completes here (carrier.mjs "Names", "Kinds"), as the CLI's.
      ...lib.pathsFor(path), ...lib.optionsFromEnv(), backoff: WATCH_BACKOFF, selfName: () => selfNameOf(path), selfKind: () => selfKindOf(path), ...o.carrier, keep: true, onEvent,
    }) as unknown as Car;
    carrier.setHomes(homesOf);
    // The market (MARKET.md, market.mjs): a published catalog is answered while the watcher runs, its listings renewed.
    const MKL = await (await import('./sigelo-agent-contact.ts')).contactModule<{ makeMarket(o: object): { attach(): void; round(): Promise<unknown>; takeGroup(x: unknown): boolean }; runOp(m: unknown, op: string, o: unknown): Promise<unknown> }>('market');
    type MkReq = { id: string; kind: string; did: string; name?: string; group_name?: string; words?: string; exp?: number; state: string };
    const mk = mkRef = MKL.makeMarket({ carrier, base: path.replace(/\.json$/, ''), onEvent: (e: { type?: string; id?: string; did?: string; group?: string; name?: string }) => {
      if (e.type !== 'market_request') return;
      if (e.group === undefined) { say(`market: a contact request from ${String(e.did)}: sigelo-agent market requests`); return; }
      say(`${safeText(String(e.name))}, from the group ${safeText(e.group)}, wants to be a contact (${String(e.did)}): sigelo-agent market requests`);
      const r = (mk.requests() as MkReq[]).find((x) => x.id === e.id);
      if (r !== undefined) askedOf(r);
    } }) as unknown as { attach(): void; round(): Promise<unknown>; takeGroup(x: unknown): boolean; requests(): unknown[]; answer(id: string, what: string): Promise<{ state: string; pairing?: string | null }> };
    // A group's request for the host (o.asked), run on this session: its answer through the market (accept pairs at tier friend).
    const askedOf = (r: MkReq): void => {
      o.asked?.({ id: r.id, did: r.did, name: String(r.name ?? ''), group: String(r.group_name ?? ''), words: String(r.words ?? ''), exp: Number(r.exp) || 0,
        answer: (what) => new Promise((res, rej) => { later(async () => { try { res(await mk.answer(r.id, what)); } catch (err) { rej(err); } }); }) });
    };
    const DLL = await contactModule<{ makeDeals(o: object): { take(m: unknown): Promise<boolean>; tick(): Promise<void>; factsSource: unknown }; runDeal(d: unknown, op: string, o: unknown): Promise<unknown>; DEAL_LABELS: Set<string> }>('settle');
    const { dealProviders } = await import('./sigelo-agent-market.ts');
    const deals = dealsRef = DLL.makeDeals({ carrier, market: mk, base: path.replace(/\.json$/, ''), providers: await dealProviders(path),
      onLine: (l: { name?: string | null; did: string; text: string }) => say(`market: ${l.name ?? l.did}: ${l.text}`) });
    // Beside it the trust score and rental, on this session (their rounds with the links'): the orders as the deals engine
    // keeps them (its factsSource), an hour block's next invoice issued by it.
    const TRL = await contactModule<{ makeTrust(o: object): { handle(): Promise<unknown>; serve(): unknown; took(d: string, e: unknown): void } }>('trust');
    const RNL = await contactModule<{ makeRental(o: object): NonNullable<typeof mkRental> }>('rental');
    const FXL = await contactModule<{ makeFacts(o: object): unknown }>('market-facts');
    const facts = FXL.makeFacts({ carrier, base: path.replace(/\.json$/, ''), source: deals.factsSource });
    mkTrust = TRL.makeTrust({ carrier, facts });
    (mk as unknown as { trustWith(t: unknown): void }).trustWith(mkTrust);
    mkRental = RNL.makeRental({ carrier, file: link.linksPath(path), link, market: mk, facts });
    dealLabels = DLL.DEAL_LABELS;
    Object.assign(mk, { deals, runDeal: (op: string, x: unknown) => DLL.runDeal(deals, op, x) });
    const X = await (await import('./sigelo-agent-contact.ts')).contactModule<{ Engine: new (o: object) => { kick(): Promise<void>; close(): Promise<void> } }>('transfer-node');
    engine = new X.Engine({ carrier, identity: path, onEvent: onTransfer });
    // What waited before this start: deals' messages to their engine; own pushed, one notice per friend.
    for (const m of carrier.peek()) if (dealLabels.has(String((m as { label?: string }).label))) dealTurn(m as unknown as Ev); else if (m.tier === 'own' || m.tier === 'friend' || m.label === TASK_LABEL) offer(m);
    // A CLI or MCP accept or invite beside us (sigelo-agent-contact.ts askWatcher): run on this session, answered.
    const askRound = (): void => later(async () => {
      const n = await serveAsks(path, (op: Ask, args: unknown[]) => (op === 'home' ? homeAsk(args) : op === 'market' ? MKL.runOp(mk, String(args[0]), args[1]) : op === 'device' ? DV.deviceAsk(carrier, path, String(args[0]), (args[1] ?? {}) as Record<string, unknown>) : (carrier as unknown as Record<Ask, (...a: unknown[]) => Promise<unknown>>)[op](...args)));
      if (n > 0) linkRound();
    });
    await carrier.start();
    mk.attach();
    // A member's contact request filed before this start and not answered yet: asked again (the host's card), once per request
    // (<base>.reasked.json keeps the ids asked again; a later start leaves it pending, in the requests, without a card).
    if (o.asked !== undefined) {
      const pend = (mk.requests() as MkReq[]).filter((x) => x.kind === 'group' && x.state === 'pending').reverse();
      let ids = pend.map((r) => r.id);
      try { ids = reaskOnce(`${path.replace(/\.json$/, '')}.reasked.json`, ids); } catch (e) { note(`${who}: ${(e as Error).message}`); }
      const fresh = pend.filter((r) => ids.includes(r.id));
      if (pend.length > fresh.length) note(`${who}: ${pend.length - fresh.length} contact request${pend.length - fresh.length === 1 ? '' : 's'} from groups asked once again already: left in the requests (sigelo-agent market requests)`);
      for (const r of fresh) askedOf(r);
    }
    void mk.round().catch(() => {});
    askRound();
    linkRound();
    deviceTurn();
    handoverTurn();
    callTurn();
    groupTurn();
    homeTurn();
    // Each round: an own message a hook left unread (it failed, or was stopped) is offered again.
    // A host's friend hook (o.friend): a friend's message it did not take (its session down, its queue full) is offered again too.
    const again = (): void => { for (const m of carrier.peek()) if (m.label === TASK_LABEL || (pushes && (m.tier === 'own' || (m.tier === 'friend' && o.friend !== undefined)) && !dealLabels.has(String((m as { label?: string }).label)))) offer(m); };
    const timer = setInterval(() => { carrier.sync().then(() => { if (closed) return; again(); askRound(); linkRound(); deviceTurn(); groupTurn(); homeTurn(); void engine?.kick(); }, () => {}); }, o.syncMs ?? SYNC_MS);
    // Deals: the Stripe poll (30 s), escrow (60 s), deadlines (settle.mjs tick).
    const dealTimer = setInterval(() => later(() => deals.tick()), DEAL_TICK_MS);
    dealTimer.unref();
    timer.unref();
    // A join waiting for an admin (its answer comes on a reply topic, no event): read often for a while.
    const joinTimer = setInterval(() => {
      let gs: { status?: string; joining?: { at?: number } }[] = [];
      try { gs = Object.values((JSON.parse(readFileSync(homeFile, 'utf8')) as { groups?: Record<string, typeof gs[number]> }).groups ?? {}); } catch { return; }
      const now = Math.floor(Date.now() / 1000);
      if (gs.some((g) => g.status === 'joining' && now - Number(g.joining?.at) < HOME_JOIN_FOR / 1000)) homeTurn();
    }, HOME_JOIN_MS);
    joinTimer.unref();
    // A CLI or MCP send beside us queued something: send it now.
    const kicks = kickPath(path), onKick = (): void => { void engine?.kick(); askRound(); carrier.sync().then(() => { if (closed) return; linkRound(); groupTurn(); if (standby) deviceTurn(); }, () => {}); };
    watchFile(kicks, { interval: KICK_MS, persistent: false }, onKick);
    watchFile(path, { interval: RELOAD_MS, persistent: false }, reload);
    // A standby node's contacts: the seat's, as records (no keys); its sends: through the seat.
    const SBM = standby ? await contactModule<{ contactOfRecord(did: string, v: unknown): WatchContact }>('standby') : null;
    const standbyContacts = (): WatchContact[] => {
      try {
        const st = JSON.parse(readFileSync(path.replace(/\.json$/, '') + '.records.json', 'utf8')) as { records: Record<string, { del?: boolean; val: unknown }> };
        return Object.entries(st.records).filter(([k, r]) => k.startsWith('contact/') && r.del !== true && r.val).map(([k, r]) => SBM!.contactOfRecord(k.slice(8), r.val));
      } catch { return []; }
    };
    // A topic's busy mark (carrier.mjs busy() names none): the same body with `topic`, sent as busy() sends it (BUSY_SEND, expires).
    const busyIn = async (to: string, on: boolean, n: number, topic: string): Promise<{ status: string }> => {
      const L = lib as unknown as { BUSY_LABEL: string; BUSY_SEND: symbol; BUSY_TTL_S: number }, c = carrier.contacts().contacts.find((x) => x.did === to || x.chain.includes(to)) as { busy_peer?: boolean } | undefined;
      if (c?.busy_peer !== true || !/^[a-z2-7]{6}$/.test(topic)) return { status: 'skipped' };
      const car = carrier as unknown as { send(to: string, c: unknown, o: object): Promise<{ status: string }>; clock(): number };
      return car.send(to, { busy: on, ...(on && Number.isSafeInteger(n) && n > 1 && { n: Math.min(n, 99) }), topic }, { label: L.BUSY_LABEL, internal: L.BUSY_SEND, expires: car.clock() + L.BUSY_TTL_S });
    };
    const standbySend = async (to: string, text: string | Record<string, unknown>, label: string): Promise<{ status: string; detail?: string }> => {
      if (typeof text !== 'string' || !/^(|reply|re\/[0-9a-f]{16}\/[sr])(#[a-z2-7]{6})?$/.test(label)) return { status: 'refused', detail: 'a standby node sends text through the seat; settings and events are the seat\'s' };
      const c = standbyContacts().find((x) => x.did === to || x.chain.includes(to));
      try {
        const r = await DV.seatSend(carrier, path, { to: c?.did ?? to, name: c?.name ?? to, content: text, label });
        return r.online === false ? { status: 'queued', detail: `the seat (${r.seat ?? '?'}) is offline: it waits at the relay` } : { status: 'sent' };
      } catch (e) { return { status: 'refused', detail: (e as Error).message }; }
    };
    return {
      relay: carrier.relay, ended, up,
      contacts: () => (standby ? standbyContacts() : carrier.contacts().contacts),
      // Once closed: kept in the outbox for the next session of this identity (local), never sent on one of its own.
      // A standby node: a text through the seat (it sends as the worker); anything else is the seat's alone.
      // The host's own (HOST_SEND, carrier.mjs hostOwned): its cards, settings and progress go only this way, never by hand.
      send: (to, text, label = '') => (standby ? standbySend(to, text, label) : carrier.send(to, text, { label, local: closed, internal: (lib as unknown as { HOST_SEND?: symbol }).HOST_SEND } as { label: string; local: boolean })),
      read: standby ? async () => {} : mark,
      // A busy mark once closed: moot (no turn runs here any more), never sent.
      busy: async (to, on, n, topic) => (closed || standby ? { status: 'skipped' } : topic === undefined ? carrier.busy(to, on, { n }) : busyIn(to, on, n ?? 1, topic)),
      idle: async () => { await new Promise((r) => setTimeout(r, NOTICE_MS + 50)); await queue; },
      // A task's move, in the queue with everything else (once closed: the pairing's outbox for the next session; a group's post waits for none).
      taskOut: (m) => new Promise<void>((ok, no) => {
        const go = async (): Promise<void> => {
          if (m.group !== undefined) { await HG['task']!({ carrier, file: homeFile, group: m.group, to: m.to, task: m.content }); return; }
          const r = await (await tasks()).send(carrier, m.to, m.content, closed);
          if (r.status === 'refused') throw new Error(`not sent: ${r.detail ?? 'refused'}`);
        };
        if (closed) { if (m.group === undefined) void go().then(ok, no); else no(new Error('the host stopped: the move waits for its next start')); return; }
        queue = queue.then(go).then(ok, (e: Error) => { no(e); });
      }),
      async close() {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        clearInterval(dealTimer);
        clearInterval(joinTimer);
        unwatchFile(kicks, onKick);
        unwatchFile(path, reload);
        rmSync(kicks, { force: true });
        if (noticeTimer) clearTimeout(noticeTimer);
        try { await engine?.close(); await carrier.stop(); await queue; } finally { release(); }
        // An old seat (agent seats): what it took up to the carrier's stop goes to the new seat now, never read while it ran.
        if (!standby) { try { await DV.handOverLeft(path, note); } catch (e) { note(`${who}: handover: ${(e as Error).message}; again at the next start`); } }
      },
    };
  } catch (e) { release(); throw e; }
}

export const USAGE = `watch [--identity <file> | --operator] [--on-message <cmd> | --spool <dir>] [--on-notice <cmd>] [--on-pairing <cmd>]
      [--hook-timeout <s|10m|1h>] [--notice-brief] [--quiet]
  stays connected; own contacts' messages → --on-message (JSON on stdin, SIGELO_MSG_ID), friends' → --on-notice
  ({from, name, tier, count}; a group post's with its text as data, --notice-brief: without), quiet → nothing;
  pairings → --on-pairing. No hook: a line on stdout.
  --spool: each own message to <dir>/<id>.json and taken, no hook (answer later: reply --to <id>).
  --hook-timeout: a hook is stopped after it (default 120 s, $SIGELO_HOOK_TIMEOUT; 0: no limit). A hook
  that fails or is stopped leaves the message unread: offered again at the next round; dedupe on SIGELO_MSG_ID.`;

/** `sigelo-agent watch …`: runs until SIGINT/SIGTERM → 0; 2 usage or no identity; 1 refused (busy); HANDED_OVER_EXIT (20) handed over. */
export async function main(rest: string[]): Promise<number> {
  const o: Partial<WatchOptions> = {};
  let operator = false;
  const takes: Record<string, keyof WatchOptions> = { '--identity': 'identity', '--on-message': 'onMessage', '--on-notice': 'onNotice', '--on-pairing': 'onPairing', '--spool': 'spool', '--hook-timeout': 'hookTimeout' };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!, k = takes[a];
    if (a === '--quiet') { o.quiet = true; continue; }
    if (a === '--notice-brief') { o.noticeBrief = true; continue; }
    if (a === '--operator') { operator = true; continue; }
    if (k === undefined || rest[i + 1] === undefined || o[k] !== undefined) { note(`watch: ${k === undefined ? `unexpected ${JSON.stringify(a)}` : o[k] !== undefined ? `${a} given twice` : `${a} needs a value`}\n${USAGE}`); return 2; }
    (o as Record<string, unknown>)[k] = rest[++i];
  }
  if (o.onMessage !== undefined && o.spool !== undefined) { note(`watch: --on-message or --spool, not both\n${USAGE}`); return 2; }
  // --hook-timeout over SIGELO_HOOK_TIMEOUT: seconds, or 10m, 1h; 0 is no limit.
  try {
    const t = (o.hookTimeout as unknown as string | undefined) ?? process.env['SIGELO_HOOK_TIMEOUT'];
    o.hookTimeout = t === undefined || t === '' ? undefined : duration(t, o.hookTimeout !== undefined ? '--hook-timeout' : 'SIGELO_HOOK_TIMEOUT');
  } catch (e) { note(`watch: ${(e as Error).message}`); return 2; }
  let path: string;
  try { path = actingFile('watch', o.identity, operator); } catch (e) { note((e as Error).message); return 2; }
  let w: Watch;
  try { w = await startWatch({ ...o, identity: path } as WatchOptions); } catch (e) {
    note((e as Error).message);
    debug(e, { identity: path });
    return (e as { usage?: boolean }).usage ? 2 : (e as { check?: string }).check === 'handed_over' ? HANDED_OVER_EXIT : 1;
  }
  const limit = o.hookTimeout === undefined ? '' : o.hookTimeout === 0 ? '; hooks without a time limit' : `; hooks stopped after ${o.hookTimeout} s`;
  note(`watching ${resolve(path)} at ${w.relay}${o.onMessage || o.onNotice || o.onPairing ? '' : o.spool ? `: own messages to ${resolve(o.spool)}` : ': a line per event'}${limit}. Ctrl-C stops it.`);
  // Its timers do not hold the process (startWatch runs inside others too): with no relay connection yet (no contact, no
  // home group) nothing else would, and the watcher would end at once, its lock left behind.
  const hold = setInterval(() => {}, 1 << 30);
  const why = await Promise.race([new Promise<string>((ok) => { process.once('SIGINT', () => ok('signal')); process.once('SIGTERM', () => ok('signal')); }), w.ended]);
  clearInterval(hold);
  await w.close();
  return why === 'handed_over' ? HANDED_OVER_EXIT : 0;
}
