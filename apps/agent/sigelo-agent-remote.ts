// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `sigelo-agent ui --remote`: page control from another device on the LAN, sealed (UI-API.md "Remote").
 * A control is a name, an 8-byte id, a 32-byte key and a scope, kept in `<identity>.ui.json`
 * `controls{}` (0600) by the page, the file's one owner; it travels once, as the text
 * `SIGELO:UI:<ip>:<port>:<base45 of id ‖ key>`.
 *
 * sigelo-remote/0. Request `POST /r` `{id: hex, ctr, nonce: b64url(24), box: b64url}`:
 * box = XChaCha20-Poly1305(key, nonce, aad = "sigelo-remote/0 req" ‖ id ‖ u64be(ctr),
 * JCS({method, path, body?})). `ctr` strictly increasing per control, kept here before the call runs:
 * a replayed or reordered request is refused. Answer `{nonce, box}` under aad "sigelo-remote/0 res" ‖
 * id ‖ u64be(ctr), the JSON `{status, body}` the local listener would have answered. Anything that is not
 * an opened request (other paths, bad shape, unknown id, old ctr, wrong key) gets a status and no body.
 */
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { contactDependency } from './sigelo-agent-contact.ts';

export const REMOTE = 'sigelo-remote/0', R_BODY_MAX = 1024 * 1024, CONTROL_NAME = /^[a-z0-9][a-z0-9_-]{0,19}$/;
export type Scope = 'read' | 'chat' | 'all';
export interface Control { id: string; key: string; scope: Scope; ctr: number; created: number; last_used: number | null }

// The scope table (design: read ⊂ chat ⊂ all). A route in none of them is never remote. Links: the list
// is read; answering an introduction pairs as accept does (chat); making or ending a link and an allow
// rule set who the agents talk to and at what trust, as tier and forget do (all). The relay setting
// and the registry's list: all (where new codes point is the operator's choice). The agents list (the
// keeper's workers) is read; enrolling (its optional words answer too), revoking or renaming a worker is all.
// "Try now" (a proof-of-work search the human starts) is chat, as sync is.
// Transfers: the list is read; answering, stopping, the direct switch and the settings are all; sending a
// file of this computer by its path is never remote (whoever holds a control would read any file).
// Groups (GROUPS.md): the list and a chat are read; writing in one, making one, adding to it, renaming it,
// joining an invitation, Share and a notice put away are chat; who leaves, a member removed, a role or the
// brake set (who the agents talk to and how long they run) are all.
// The keeper (sigelo-spend on this computer): its settings, approvers, Approve and Refuse are all, as a contact's kind is.
// The wallet (sigelo-agent-wallet.ts): its state, history and the price are read (the balance is the computer's, shown to
// whoever reads the chats); a sync, a receive address and its note are chat; Send (money leaves), the wallet service and
// the node are all.
const READ = ['GET /api/state', 'GET /api/me', 'GET /api/messages', 'POST /api/read', 'GET /api/search', 'GET /api/browse', 'GET /api/links', 'GET /api/agents/workers', 'GET /api/groups', 'GET /api/groups/history', 'GET /api/groups/requests', 'POST /api/groups/events', 'GET /api/transfers',
  'GET /api/wallet', 'GET /api/wallet/history', 'GET /api/wallet/tx', 'GET /api/price', 'GET /api/picture', 'GET /api/attestations', 'POST /api/statement/check', 'GET /api/signed',
  // Files of a deleted chat: what a delete would take, and those kept (a computer keeps none: the sheets show no box).
  'GET /api/files/kept', 'GET /api/files/orphans',
  // The market (MARKET.md): the own catalog, the requests, the notice, the categories, a picture kept here.
  'GET /api/market/catalog', 'GET /api/market/requests', 'GET /api/market/notice', 'GET /api/market/taxonomy', 'GET /api/market/assets', 'GET /api/market/matches', 'GET /api/market/hidden',
  // The profile (PROFILE.md): the own one, the kept list, a file kept here.
  'GET /api/profile', 'GET /api/profile/kept', 'GET /api/profile/assets',
  // GIFs (design/gifs.md): the lists kept here, a tile's still, a kept loop.
  'GET /api/gifs', 'GET /api/gifs/still', 'GET /api/gifs/file', 'GET /api/gifs/status',
  // The GIFs of this app's chats whose bytes are here (names only: the bytes are files/data, never remote); the stickers kept here.
  'GET /api/gifs/local', 'GET /api/stickers', 'GET /api/stickers/file',
  // A VAT number checked (the one asked about, parsed here: nothing of the operator's, nothing leaves the device).
  'GET /api/market/vat-id',
  // Paid video sessions and live streams (UI-API.md "Market"): the lists and the live one, no keys or addresses.
  'GET /api/sessions', 'GET /api/sessions/live', 'GET /api/streams',
  // Storage (design/storage.md): what the computer holds, by chat and kind (the bytes of a group's file: all, below).
  'GET /api/storage', 'GET /api/storage/chat', 'GET /api/storage/group'];
const CHAT = [...READ, 'POST /api/send', 'POST /api/accept', 'POST /api/invite', 'POST /api/invite/cancel', 'POST /api/public/approve', 'POST /api/public/refuse', 'POST /api/public/set', 'POST /api/words', 'POST /api/rename', 'POST /api/tag', 'POST /api/sync',
  'POST /api/links/answer', 'POST /api/pow/try', 'POST /api/wallet/sync', 'POST /api/wallet/receive', 'POST /api/wallet/label', 'POST /api/groups/send', 'POST /api/groups/create', 'POST /api/groups/add', 'POST /api/groups/rename', 'POST /api/groups/join', 'POST /api/groups/share', 'POST /api/groups/dismiss', 'POST /api/picture',
  'POST /api/groups/preview', 'POST /api/groups/sync', 'POST /api/groups/history',
  // Home groups in the chat (design/groups-build.md step 7): what a member writes; a delete and a pin (moderation) and the picture are all.
  'POST /api/groups/react', 'POST /api/groups/edit', 'POST /api/groups/poll', 'POST /api/groups/vote', 'POST /api/groups/poll_end', 'POST /api/groups/file',
  // The market: a search asks sellers in this identity's name (browsing is named), a request and its answer pair as accept does.
  'GET /api/market/search', 'POST /api/market/fetch', 'POST /api/market/request', 'POST /api/market/requests/answer', 'POST /api/market/matches/scan', 'POST /api/market/matches/dismiss',
  // Hidden listings and sellers (what this identity's cards and searches leave out) are chat, as Dismiss is.
  'POST /api/market/hidden', 'DELETE /api/market/hidden',
  // A contact request to a member of a home group (GROUPS.md "Contact requests"): pairs as a market request does.
  'POST /api/groups/:gid/request',
  // The profile: another's asked in this identity's name (its publisher sees who asks), kept or forgotten.
  'GET /api/profile/view', 'POST /api/profile/fetch', 'POST /api/profile/keep', 'POST /api/profile/forget',
  // GIFs: a search through the relay (when this device turned it on), a GIF sent, Favourites and Recent changed.
  'GET /api/gifs/search', 'POST /api/gifs/send', 'POST /api/gifs/favourite', 'POST /api/gifs/remove',
  // Stickers: one saved, removed or sent, as a GIF is. A listing's card sent into a chat, as a message is.
  'POST /api/stickers/save', 'POST /api/stickers/remove', 'POST /api/stickers/send', 'POST /api/market/listings/:id/send',
  // The buyer's and viewer's side of a paid session or stream, as a call is joined: its count, Let them call, the relay
  // addresses (TURN credentials: not read), a viewer's Watch (join), answer, candidates, connection and Leave; the count and
  // the connection below scope all are the buyer's own (remoteCall: as).
  'POST /api/sessions/used', 'POST /api/sessions/let', 'GET /api/streams/ice', 'POST /api/streams/join', 'POST /api/streams/answer', 'POST /api/streams/ice', 'POST /api/streams/connected', 'POST /api/streams/leave',
  // An inline query (`@agent query`) to an own agent of this computer: it answers rows, as a chat message would be answered.
  'POST /api/inline',
  // Topics (UI-API.md "Topics"): making, renaming, closing and reopening one, a proposal answered and the Archive are chat, as
  // a group's rename is; deleting one (its messages go) is all, as a chat cleared is.
  'POST /api/topics', 'POST /api/topics/rename', 'POST /api/topics/close', 'POST /api/topics/reopen', 'POST /api/topics/answer', 'POST /api/archive'];
// Block (who reaches this identity, as forget) is all.
const ALL = [...CHAT,
  // A group file's bytes (as it is shown, or as it came back by Get again): file bytes, read remotely only by a control that may
  // do everything, as a chat's files are never read remotely at all.
  'GET /api/groups/file', 'GET /api/storage/data', 'POST /api/block', 'POST /api/forget', 'POST /api/tier', 'POST /api/presence', 'POST /api/presence/note', 'POST /api/notify', 'POST /api/history/clear', 'POST /api/topics/delete', 'POST /api/pin', 'POST /api/pin-chat', 'GET /api/agents', 'POST /api/agents/enrol', 'POST /api/agents/pair',
  'POST /api/groups/remove', 'POST /api/groups/leave', 'POST /api/groups/role', 'POST /api/groups/brake',
  // Home groups (design/groups-build.md step 6): running one (links, requests, roles, removals, settings, its end) is all.
  'POST /api/groups/link', 'POST /api/groups/unlink', 'POST /api/groups/approve', 'POST /api/groups/refuse', 'POST /api/groups/kick', 'POST /api/groups/unbar',
  'POST /api/groups/set', 'POST /api/groups/handover', 'POST /api/groups/end', 'POST /api/groups/drop', 'POST /api/groups/delete', 'POST /api/groups/pin', 'POST /api/groups/avatar',
  // Step 8: a group of contacts moved to a home group (its members invited over the pairings).
  'POST /api/groups/move',
  'POST /api/link', 'POST /api/unlink', 'POST /api/links/allow', 'GET /api/settings', 'POST /api/settings', 'GET /api/relays', 'POST /api/relays/test',
  'POST /api/agents/enrol-code', 'POST /api/agents/enrol-words', 'POST /api/agents/cancel', 'POST /api/agents/revoke', 'POST /api/agents/rename', 'POST /api/agents/retire', 'POST /api/agents/reuse', 'POST /api/agents/renew',
  // A cluster agent's seat and failover (CLUSTER.md "From the app"): orders signed in this identity's name.
  'POST /api/agents/seat', 'POST /api/agents/failover',
  'POST /api/transfers/accept', 'POST /api/transfers/decline', 'POST /api/transfers/cancel', 'POST /api/transfers/resume', 'POST /api/transfers/relay', 'POST /api/transfers/retry', 'POST /api/transfers/forget', 'POST /api/transfers/direct', 'POST /api/transfers/auto',
  'GET /api/transfers/settings', 'POST /api/transfers/settings', 'POST /api/kind',
  'GET /api/keeper', 'POST /api/keeper/agent', 'POST /api/keeper/policy', 'POST /api/keeper/approvers', 'POST /api/keeper/approve', 'POST /api/keeper/refuse', 'POST /api/keeper/restart',
  'POST /api/wallet/review', 'POST /api/wallet/send', 'GET /api/wallet/services', 'POST /api/wallet/service', 'GET /api/wallet/nodes', 'POST /api/wallet/node',
  'POST /api/statement/sign',
  // A standby's "Get the file" (multi-device M2): the seat sends a file's bytes to this device.
  'POST /api/files/fetch', 'POST /api/files/orphans/delete',
  // The market: what is sold and in whose name (setup, entries, pictures, publishing, the notice) is the operator's.
  'PUT /api/market/catalog', 'POST /api/market/entries', 'PUT /api/market/entries/:id', 'DELETE /api/market/entries/:id', 'POST /api/market/assets', 'POST /api/market/publish', 'POST /api/market/unpublish', 'POST /api/market/notice/ack',
  // Orders, invoices, agreements, payment settings and webhooks (MARKET.md): money and signatures in this identity's name.
  'GET /api/market/orders', 'POST /api/market/orders', 'POST /api/market/orders/:id/confirm', 'POST /api/market/orders/:id/invoice', 'POST /api/market/orders/:id/shipped', 'POST /api/market/orders/:id/received',
  'POST /api/market/orders/:id/requote', 'POST /api/market/orders/:id/again', 'POST /api/market/orders/:id/refund', 'POST /api/market/orders/:id/refunded', 'POST /api/market/orders/:id/decline', 'POST /api/market/orders/:id/withdraw',
  // The listings' public codes (anyone holding one pairs: the operator's, as making one is). The seller's side of a paid
  // session or stream (start, 15 minutes more, close or refund; Go live, the offers, End): orders in this identity's name.
  'GET /api/market/codes', 'POST /api/sessions/start', 'POST /api/sessions/add', 'POST /api/sessions/close', 'POST /api/streams/live', 'POST /api/streams/offer', 'POST /api/streams/end',
  'GET /api/market/invoices', 'GET /api/market/invoices/:id.xml', 'POST /api/market/invoices/:id/paid', 'POST /api/market/invoices/:id/claim',
  'GET /api/market/agreements', 'POST /api/market/agreements/:id/sign', 'POST /api/market/agreements/:id/accept', 'POST /api/market/agreements/:id/deliver',
  'GET /api/market/pay', 'PUT /api/market/pay', 'GET /api/market/webhooks', 'POST /api/market/webhooks', 'DELETE /api/market/webhooks/:id',
  // The profile: what is shown in this identity's name (the profile, a post, a file, publishing) is the operator's.
  'PUT /api/profile', 'POST /api/profile/assets', 'POST /api/profile/story', 'DELETE /api/profile/story', 'POST /api/profile/publish',
  // Storage: freeing, deleting (here, on all the operator's devices, for both), the rules, Delete for both and Get again
  // delete or ask in this identity's name, as forget and history/clear do.
  'POST /api/storage/free', 'POST /api/storage/delete', 'POST /api/storage/rules', 'POST /api/storage/keep', 'POST /api/storage/sweep', 'POST /api/storage/both', 'POST /api/storage/again', 'POST /api/storage/again/answer'];
export const SCOPES: Record<Scope, ReadonlySet<string>> = { read: new Set(READ), chat: new Set(CHAT), all: new Set(ALL) };
export const isScope = (s: unknown): s is Scope => s === 'read' || s === 'chat' || s === 'all';
/** Moving keys needs a human at the computer: never remote, whatever the scope. */
export const deviceRoute = (pathname: string): boolean => pathname === '/api/devices' || pathname.startsWith('/api/devices/');
/** Who sends and receives as you (multi-device M3, the seat): a human at the device, never remote, whatever the scope. */
export const seatRoute = (pathname: string): boolean => pathname === '/api/seat' || pathname.startsWith('/api/seat/');

// ---- base45 (RFC 9285)
const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
export function base45(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 2) {
    let n = i + 1 < b.length ? b[i]! * 256 + b[i + 1]! : b[i]!;
    const k = i + 1 < b.length ? 3 : 2;
    for (let j = 0; j < k; j++) { s += B45[n % 45]; n = Math.floor(n / 45); }
  }
  return s;
}

/** A relay control (sigelo-agent-control.ts): no key here, a paired control identity. */
// code: the long code while nobody answered it (withdrawn when the code is made again), never shown.
export interface RelayControl { relay: true; scope: Scope; created: number; last_used: number | null; did: string | null; nonce: string | null; code?: string; exp: number | null; words: string | null; confirmed: boolean }
export type AnyControl = Control | RelayControl;
export const isRelay = (c: AnyControl | undefined): c is RelayControl => (c as RelayControl | undefined)?.relay === true;
/** The LAN controls among them (the same objects: openRequest's ctr goes into ui.json). */
export const lanControls = (all: Record<string, AnyControl>): Record<string, Control> => Object.fromEntries(Object.entries(all).filter(([, c]) => !isRelay(c))) as Record<string, Control>;

type Dispatch = (method: string, url: URL, b: Record<string, unknown>) => Promise<[number, unknown]>;
/**
 * One opened call within a scope, as the local listener answers it: [status, JSON]. The LAN path
 * (sealed) and the relay path (sigelo-device/1 request) both come here: not a route, a device route
 * (never remote), outside the scope, a body that is not an object, else the route itself.
 */
export async function remoteCall(scope: Scope, msg: { method: string; path: string; body?: unknown }, routes: Record<string, unknown>, dispatch: Dispatch): Promise<[number, unknown]> {
  let url: URL | null = null;
  try { url = new URL(msg.path, 'http://remote'); } catch {}
  const b = msg.body === undefined ? {} : msg.body;
  if (url === null || !url.pathname.startsWith('/api/') || url.origin !== 'http://remote') return [404, { error: { check: 'route', message: 'not a route' } }];
  if (deviceRoute(url.pathname)) return [403, { error: { check: 'remote', message: 'device routes are never remote: moving keys needs a human at the computer' } }];
  if (seatRoute(url.pathname)) return [403, { error: { check: 'remote', message: 'the seat is never remote: taking it needs a human at that device' } }];
  // The device's own (its picker, its camera, opening a file there): a human holding that phone, never a control.
  if (['/api/transfers/pick', '/api/transfers/photo', '/api/transfers/picture', '/api/transfers/keep', '/api/transfers/open', '/api/transfers/mic', '/api/transfers/voice-part', '/api/transfers/discard', '/api/transfers/metadata', '/api/transfers/clean'].includes(url.pathname)) return [403, { error: { check: 'remote', message: 'the picker, camera, microphone and files of a device are never remote' } }];
  // A call holds the microphone of the device whose page took it: a human there, never a control.
  if (url.pathname === '/api/calls' || url.pathname.startsWith('/api/calls/')) return [403, { error: { check: 'remote', message: 'calls are never remote: a call is taken on the device that rings' } }];
  if (url.pathname === '/api/transfers/send') return [403, { error: { check: 'remote', message: 'sending a file of the computer by its path is never remote: a human at the computer picks it' } }];
  if (url.pathname === '/api/files/data') return [403, { error: { check: 'remote', message: 'the files received on the computer are never read remotely: save them there' } }];
  // A route with an id in its path is checked by its pattern (page.mjs routeKey).
  const deal = /^\/api\/market\/(orders|invoices|agreements|webhooks)\/[A-Za-z0-9-]{4,64}(\.xml|\/[a-z]{2,12})?$/.exec(url.pathname);
  const key = /^\/api\/market\/entries\/[a-z0-9]{4,12}$/.test(url.pathname) ? `${msg.method} /api/market/entries/:id` : /^\/api\/market\/listings\/[a-z0-9]{4,12}\/send$/.test(url.pathname) ? `${msg.method} /api/market/listings/:id/send` : /^\/api\/groups\/[0-9a-f]{32}\/request$/.test(url.pathname) ? `${msg.method} /api/groups/:gid/request` : deal ? `${msg.method} /api/market/${deal[1]}/:id${deal[2] ?? ''}` : `${msg.method} ${url.pathname}`;
  if (!SCOPES[scope].has(key)) {
    return routes[key] ? [403, { error: { check: 'scope', message: `${msg.method} ${url.pathname} is outside this control's scope (${scope})` } }]
      : [404, { error: { check: 'route', message: `no ${msg.method} ${url.pathname}` } }];
  }
  if (typeof b !== 'object' || b === null || Array.isArray(b)) return [400, { error: { check: 'body', message: 'a JSON object' } }];
  // A paid session's count and a stream's connection below scope all: the buyer's (viewer's) side only, whatever the body
  // says (session.mjs and stream.mjs refuse the seller's own count from it).
  const side = scope === 'all' ? null : key === 'POST /api/sessions/used' ? 'buyer' : key === 'POST /api/streams/connected' ? 'viewer' : null;
  const [status, body] = await dispatch(msg.method, url, (side ? { ...(b as Record<string, unknown>), as: side } : b) as Record<string, unknown>);
  // A digital file for sale (GET /api/market/assets answers digital: true) is what a buyer pays for: the full scope only.
  if (key === 'GET /api/market/assets' && scope !== 'all' && (body as { digital?: unknown } | null)?.digital === true) return [403, { error: { check: 'scope', message: `a digital file for sale is outside this control's scope (${scope}): the full scope only` } }];
  return [status, scrub(scope, msg.method, url.pathname, body)];
}

/**
 * An answer as a scope may read it (review 2026-10-28, MEDIUM 8): a code that pairs is the act it
 * enables, so a waiting invite's codes (`pending.invites[].code`, `short`) go only to chat and all,
 * an enrolment's (`workers[].enrolling.code`, `command`) only to all. A copy; the page's own is untouched.
 */
export function scrub(scope: Scope, method: string, pathname: string, body: unknown): unknown {
  if (method !== 'GET' || typeof body !== 'object' || body === null) return body;
  const invites = pathname === '/api/state' && scope === 'read', enrol = (pathname === '/api/agents/workers' || pathname === '/api/agents') && scope !== 'all';
  if (!invites && !enrol) return body;
  const x = JSON.parse(JSON.stringify(body)) as { pending?: { invites?: Record<string, unknown>[] }; workers?: { enrolling?: Record<string, unknown> | null }[] };
  if (invites) for (const i of x.pending?.invites ?? []) { delete i['code']; delete i['short']; for (const u of (i['used'] as Record<string, unknown>[] | undefined) ?? []) delete u['short']; }
  if (enrol && Array.isArray(x.workers)) for (const w of x.workers) if (w.enrolling) { delete w.enrolling['code']; delete w.enrolling['command']; }
  return x;
}

/** The text a control travels as (a QR later). */
export const controlLine = (ip: string, port: number, c: Control): string =>
  `SIGELO:UI:${ip}:${port}:${base45(Buffer.concat([Buffer.from(c.id, 'hex'), Buffer.from(c.key, 'hex')]))}`;
export const newControl = (scope: Scope, now: number): Control => ({ id: randomBytes(8).toString('hex'), key: randomBytes(32).toString('hex'), scope, ctr: 0, created: now, last_used: null });

const aad = (dir: 'req' | 'res', id: Buffer, ctr: number): Uint8Array => {
  const c = Buffer.alloc(8);
  c.writeBigUInt64BE(BigInt(ctr));
  return Buffer.concat([Buffer.from(`${REMOTE} ${dir}`), id, c]);
};
type Aead = (key: Uint8Array, nonce: Uint8Array, aad: Uint8Array) => { encrypt(p: Uint8Array): Uint8Array; decrypt(c: Uint8Array): Uint8Array };
let aead: Aead | undefined;
/** XChaCha20-Poly1305 from @noble/ciphers, sigelo-contact's own dependency. */
export async function loadAead(): Promise<void> { aead ??= ((await contactDependency('@noble/ciphers/chacha.js')) as { xchacha20poly1305: Aead }).xchacha20poly1305; }

const B64 = /^[A-Za-z0-9_-]+$/;
/** A request opened: its control's name, ctr and message; or null (the caller answers with no body). */
export function openRequest(controls: Record<string, Control>, raw: unknown): { name: string; c: Control; ctr: number; msg: { method: string; path: string; body?: unknown } } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { id, ctr, nonce, box } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id) || !Number.isSafeInteger(ctr) || (ctr as number) < 1) return null;
  if (typeof nonce !== 'string' || !B64.test(nonce) || typeof box !== 'string' || !B64.test(box)) return null;
  const hit = Object.entries(controls).find(([, c]) => c.id === id);
  if (!hit || (ctr as number) <= hit[1].ctr) return null;
  const n = Buffer.from(nonce, 'base64url'), b = Buffer.from(box, 'base64url');
  if (n.length !== 24 || b.length < 16) return null;
  let plain: Uint8Array;
  try { plain = aead!(Buffer.from(hit[1].key, 'hex'), n, aad('req', Buffer.from(id, 'hex'), ctr as number)).decrypt(b); } catch { return null; }
  let msg: unknown;
  try { msg = JSON.parse(Buffer.from(plain).toString('utf8')); } catch { return null; }
  const m = msg as { method?: unknown; path?: unknown };
  if (typeof msg !== 'object' || msg === null || !['GET', 'POST', 'PUT', 'DELETE'].includes(m.method as string) || typeof m.path !== 'string') return null;
  return { name: hit[0], c: hit[1], ctr: ctr as number, msg: msg as { method: string; path: string; body?: unknown } };
}
/** The answer to an opened request, sealed under its control's key and ctr. */
export function sealAnswer(c: Control, ctr: number, json: string): string {
  const nonce = randomBytes(24), box = aead!(Buffer.from(c.key, 'hex'), nonce, aad('res', Buffer.from(c.id, 'hex'), ctr)).encrypt(Buffer.from(json));
  return JSON.stringify({ nonce: nonce.toString('base64url'), box: Buffer.from(box).toString('base64url') });
}

/** An RFC 1918 address, or 100.64/10 (shared, CGNAT and tailnets) or 169.254/16 (link-local): never routed on the internet. */
export function privateV4(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
}
/**
 * The LAN address to listen on: the default route's when it is private, else the first private
 * non-internal IPv4, else null (the caller asks for --listen). A host whose default route leaves by
 * a public address (a server) never opens the listener to the internet by default (review 2026-10-28).
 */
export function lanAddress(viaRoute: string | null, ifaces: ReturnType<typeof networkInterfaces>): string | null {
  if (viaRoute && privateV4(viaRoute)) return viaRoute;
  for (const list of Object.values(ifaces)) for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal && privateV4(i.address)) return i.address;
  return null;
}
/** The address of the interface the default route leaves by (no packet is sent), when private; see lanAddress. */
export async function defaultAddress(): Promise<string | null> {
  const viaRoute = await new Promise<string | null>((ok) => {
    const s = createSocket('udp4');
    s.on('error', () => { s.close(); ok(null); });
    s.connect(9, '192.0.2.1', () => { let a: string | null = null; try { a = s.address().address; } catch {} s.close(); ok(a); });
  });
  return lanAddress(viaRoute, networkInterfaces());
}
