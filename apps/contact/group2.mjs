// SPDX-License-Identifier: AGPL-3.0-only
// Home groups, the member's side: contract sigelo-group/2 (GROUPS.md, design/groups-build.md §2, §4).
// The wire is home-wire.mjs (pure); the home relay's side is relay/home.mjs; the session at a home
// relay is carrier.mjs home(). Here: the group state machine (the roster in seq order, roles,
// renewals, the history policy, links and doors, the join and its answer) and the verbs.
//
//   create({ carrier, file, name, home, kind, selfName, brake, members }) → { group, invited? }   a group at home (default: this
//                                              agent's relay); members: contacts invited at once (add)
//   link({ …, group, ttl, cap, approve })   → { code: GRP-…, link, invite, words, exp, id }   a door, a link body, a parked GRP code
//   unlink({ …, group, id })
//   join({ carrier, file, code, with, home, name, kind }) → { group, status: 'waiting' }   a GRP code, its link, a long invite, or a
//                                              supergroup's name@relay (private: with = a code or link an admin gave)
//   name({ …, group, name, public, listed }) → { address, link, exp, members }   the owner binds its slot's name (a signed card)
//   card({ carrier, address }) → the checked card; listed({ carrier, relay, after }) → [{ name, about, address }]   supergroups
//   sync({ carrier, file, group? })          → { items, groups }   every live group at its home: the answer, the log, door
//                                              requests (approve auto at once), renewal duty; items: new messages, taken
//   requests / approve / refuse({ …, group, id })   door requests and history asks waiting for an admin
//   send / react / edit / remove (delete) / pin / poll / vote / pollEnd / kick / unbar / role / set / leave / renew /
//   historyAsk / end   → { group, mid, seq }
//   contactable({ …, group, member }) → { gid, group, member }; askContact({ …, group, member, invite }); takeContacts({ carrier, file })
//                                              → [{ gid, group, from, current, name, kind, invite, … }]   contact requests (GROUPS.md)
//   list({ carrier, file }), show({ carrier, file, group }), unread({ file, pick }), homes({ carrier, file }) → [relay]
//   signedRow({ carrier, file, group, mid }) → { body, sig, chain, mine } | null   a message's signature as kept (signed.mjs)
//   events({ carrier, file, group, since, limit }) → { events }   the event history (owner, admins: all; moderators: kicks,
//                                              deletes, pins; else group_role): eventsOf(G, me) over the file, no relay
//   moderate({ carrier, file, group, on, rules, kicks, deletes })   the operator's rules for its model (local), the owner's caps (settings.mod)
//   add({ carrier, file, group, members, moved_from?, local }) → { gid, code, copies }   invites contacts over their pairings (§1.6):
//                                              the group's direct link (30 days, an admin approves), its invite as the last line of a
//                                              text an older app shows; the inviter's app lets those it invited in at once (expect)
//   invited({ carrier, file, invite, from, text }) → filed as status invited (group.mjs handle, on an invite over a pairing);
//                                              join({ code: its gid }) joins by it, drop() declines it
//   model: true, a model asks (MCP, every call): kick / remove never an admin's or a moderator's; role / set / link / unlink /
//   handover / end / name / avatar / moderate refused (group_person: people administer). A moderator's or agent admin's kicks
//   and deletes are capped and counted per UTC day on every path, model or not (modGate, settings.mod)
//
// The file (sigelo-groups/2, 0600, beside the identity: x.json → x.groups2.json, under its lock):
//   { v, groups: { gid: G }, unread: [items] }, G = { gid, name, home, topic, owner, status (invited | joining | member |
//   left | removed | closed), invite and invited (an invite over a pairing, not used yet), moved_from (the sigelo-group/1 gid it
//   replaces), direct (the link of invites over pairings) and expect ({ original: { link, until } }: invited, let in at once), seq (the last log row handled), epoch (the one this member writes under),
//   epochs: { e: { E?, W, HK } }, V? (admins), L, gkey (its X-Wing seed), mine: { n, ck }, chains: { e: { hint:
//   { n, ck, skipped } } }, keys: { seq: mk } (a welcome's), roster: { original: { current, name, kind, role,
//   gkey, chain, since, L? } }, settings, barred, links, requests, asks, history, pins, seen, sent, run,
//   roster_keys (the message keys of roster rows, for the next welcome), dropped: { check: n }, blocked_dropped (a blocked contact's posts, apply), acts (kicks,
//   deletes and pins, by whom), events (the event history: each roster body, renewal, edit, delete and pin applied, a
//   refusal of this admin's, newest EVENTS_MAX; no text), moderate (the operator's: { on, rules }), mod_day (this member's count here a UTC day), contact_in (contact requests opened, not taken yet) }; mod (its count across groups)
// Keys are base64url. Message keys are deleted once used (§2.2), except roster rows' (a welcome hands them on).
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, did as didOf, verify, verifySig } from 'sigelo';
import * as W from './home-wire.mjs';
import { MsgError, checkNow, fail, signAs, step } from './kdf.mjs';
import { didWords, makeShort, relayTag } from './short.mjs';
import { GROUP_SEND } from './carrier.mjs';
import { platform as nodePlatform } from './platform-node.mjs';
import { linkFor } from './domains.mjs';

export const FILE_V = 'sigelo-groups/2', LABEL = W.GROUP2_V, NOT_OPERATOR = 'not your operator';
export const groups2Path = (identityFile) => identityFile.replace(/\.json$/, '') + '.groups2.json';
const HISTORY_MAX = 500, UNREAD_MAX = 1000, SEEN_MAX = 4096, ROSTER_KEYS_MAX = 2000, JUMP_MAX = 4096, ACTS_MAX = 100, EVENTS_MAX = 500;
// Door requests kept for an admin: a flood through a link (its cap a day, 16 links) never grows the file past this; the oldest go.
export const REQUESTS_MAX = 200;
// Contact requests opened and not taken yet (takeContacts): the newest kept.
const CONTACT_IN_MAX = 50;
// Bodies that change the roster, settings or links: their message keys go to a joiner (welcome keys).
const ROSTER_TYPS = new Set(['create', 'add', 'leave', 'kick', 'unbar', 'role', 'kind', 'profile', 'handover', 'settings', 'link', 'unlink', 'moved', 'end']);
// Bodies on one message: refused on a deleted one (an unpin goes).
const ON_ITEM = new Set(['edit', 'react', 'vote', 'pin']);
// Bodies sent under the admin credential when this member holds the vault.
// What a blocked contact posts that this member drops (apply): content, never the group's state.
const BLOCKABLE = new Set(['msg', 'poll', 'edit', 'react', 'vote', 'poll_end', 'blob', 'contact', 'task']);
const ADMIN_TYPS = new Set(['create', 'add', 'welcome', 'epoch', 'link', 'unlink', 'vault', 'history', 'settings', 'role', 'kick', 'unbar', 'kind', 'handover', 'moved', 'end']);
// After a moderator's kick, until an admin renews the key: what this moderator may not post (the kicked member would read it).
const WAIT_TYPS = new Set(['msg', 'poll', 'blob', 'edit', 'react', 'vote', 'poll_end']);
export const KEY_WAIT = 'Waiting for an admin to renew the group key.';
const OPERATOR_CTX = 'sigelo-relay/operator';
// How long a catch-up waits with nothing arriving, and for its own entry to come back (ms).
const QUIET_MS = 1500, ECHO_MS = 15000;

const b64 = W.b64u, unb = (s) => W.unb64u(s) ?? fail('group_file', 'a key in the groups file is not base64url');
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
const hashOf = (bytes) => W.hex(sha256(bytes)).slice(0, 32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAdmin = (role) => role === 'owner' || role === 'admin';
const DAY = 86400;

// ---------------------------------------------------------------- the file
const textOf = (b) => new TextDecoder().decode(b);
const platformOf = (carrier) => carrier?.platform ?? nodePlatform;
function readFile(file, platform) {
  return platform.transact(file, () => {
    const raw = platform.files.read(file);
    if (raw === null) return { v: FILE_V, groups: {}, unread: [] };
    let s;
    try { s = JSON.parse(textOf(raw)); } catch (e) { fail('group_file', `${file} does not parse (${e.message})`); }
    if (s?.v !== FILE_V || typeof s.groups !== 'object' || !Array.isArray(s.unread)) fail('group_file', `${file} is not a ${FILE_V} file`);
    return s;
  }, 'sigelo');
}
function writeFile(file, s, platform) {
  platform.transact(file, () => platform.files.write(file, new TextEncoder().encode(JSON.stringify(s, null, 1))), 'sigelo');
}
/** The groups file's state, and save() to write it (after every step that matters: a crash loses little). */
function open(o) {
  const platform = platformOf(o.carrier), s = readFile(o.file, platform);
  return { s, save: () => writeFile(o.file, s, platform) };
}
function pick(s, group, live = true) {
  if (typeof group !== 'string' || group === '') fail('group_unknown', 'name a home group, by name or gid');
  if (s.groups[group]) return s.groups[group];
  const named = Object.values(s.groups).filter((g) => g.name === group.trim() && (!live || ['member', 'joining', 'invited'].includes(g.status)));
  if (named.length > 1) fail('group_name', `${named.length} home groups are called ${JSON.stringify(group)}: use the gid`);
  return named[0] ?? fail('group_unknown', `no home group ${JSON.stringify(group)} here (sigelo-agent group list)`);
}
/** Is `group` one of this file's home groups? (the CLI routes a verb to sigelo-group/1 otherwise) */
export function has({ carrier, file, group }) {
  try { pick(readFile(file, platformOf(carrier)), group, false); return true; } catch { return false; }
}

// ---------------------------------------------------------------- this agent
function meOf(carrier, now) {
  const id = carrier.identity(), { bundle } = id;
  const r = verify({ ...bundle, bindings: [] }, now), operators = new Set();
  for (const [iss, bodies] of Object.entries(r.attestations ?? {})) if (!r.chain.includes(iss) && bodies.some((b) => b.ctx === OPERATOR_CTX)) operators.add(iss);
  const genesis = [bundle.genesis, ...bundle.rotations.map((x) => x.next_genesis)].at(-1);
  // blocked(...dids): whether any of them is a DID of a contact this identity blocked (store.mjs blocked); read once, when asked.
  let barred = null;
  const blocked = (...dids) => { barred ??= blockedDids(carrier); return dids.some((d) => barred.has(d)); };
  return { original: r.chain[0], current: r.did, operators, own: { genesis: bundle.genesis, rotations: bundle.rotations }, genesis, sign: (body) => signAs(id, body), blocked };
}
/** Every DID of the chains of the contacts this identity blocked (carrier contacts(), blocked: true). */
export function blockedDids(carrier) {
  const l = carrier?.contacts?.().contacts ?? [];
  return new Set(l.filter((c) => c.blocked === true).flatMap((c) => [c.did, c.current_did, ...(c.chain ?? [])]).filter((d) => typeof d === 'string'));
}
const nowOf = (carrier) => checkNow(carrier.clock());

// ---------------------------------------------------------------- keys of a group
const writeKey = (seed) => ({ seed, pub: ed25519.getPublicKey(seed) });
function installEpoch(G, e, E) {
  const k = W.epochKeys(E, G.gid);
  G.epochs[e] = { E: b64(E), W: b64(k.W.seed), HK: b64(k.HK) };
}
const hintOf = (G, e, did) => W.hex(W.senderHint(unb(G.epochs[e].HK), did));
/** A sender's chain record in epoch e by its hint: kept, else from E (every member of the roster and the owner). */
function chainRec(G, e, hint) {
  const c = (G.chains[e] ??= {});
  if (c[hint]) return c[hint];
  const ek = G.epochs[e];
  if (!ek?.E) return null;
  for (const did of new Set([...Object.keys(G.roster), G.owner])) {
    if (did && hintOf(G, e, did) === hint) return (c[hint] = { n: 0, ck: b64(W.chainStart(unb(ek.E), G.gid, did)), skipped: {} });
  }
  return null;
}
/** The message key at counter n of a chain record (64 skipped keys kept, kdf.mjs step), or null: before this member's start. */
function takeKey(rec, n) {
  if (n < rec.n) { const k = rec.skipped[n]; if (k === undefined) return null; delete rec.skipped[n]; return unb(k); }
  if (n - rec.n > JUMP_MAX) fail('group_order', `a counter ${n - rec.n} ahead of the last one read`);
  let ck = unb(rec.ck);
  for (let i = rec.n; i < n; i++) { const r = step(ck); rec.skipped[i] = b64(r.mk); ck = r.next; }
  const ks = Object.keys(rec.skipped);
  if (ks.length > W.WINDOW) for (const k of ks.map(Number).sort((a, b) => a - b).slice(0, ks.length - W.WINDOW)) delete rec.skipped[k];
  const r = step(ck);
  rec.ck = b64(r.next); rec.n = n + 1;
  return r.mk;
}
function nextMine(G) {
  const ck = unb(G.mine.ck), n = G.mine.n, r = step(ck);
  G.mine = { n: n + 1, ck: b64(r.next) };
  return { n, mk: r.mk };
}
const gkeyPair = (G) => W.boxKey(unb(G.gkey));
const roleOf = (G, did) => G.roster[did]?.role ?? null;
function byCurrent(G, did) {
  for (const [o, m] of Object.entries(G.roster)) if (m.current === did || o === did) return o;
  return did === G.owner ? did : null;
}
function count(G, check) { G.dropped[check] = (G.dropped[check] ?? 0) + 1; }
// What only a relay hiding or renumbering rows explains (step 11, design/groups-build.md §8): at, a row whose sender says it had
// read this seq or a later one (an honest sender's at is below the seq the relay gives its row); own, this member's entry the
// relay took (PUBACK) and never sent back though a later open read the log to its end. Counted, shown (summary suspect).
function suspect(G, what) { (G.suspect ??= {})[what] = (G.suspect[what] ?? 0) + 1; }
function fresh(fields) {
  return { status: 'joining', seq: 0, epoch: 0, epochs: {}, chains: {}, keys: {}, roster: {}, settings: { ...W.DEFAULTS }, barred: [], links: {}, requests: {}, asks: {},
    history: [], pins: [], seen: {}, sent: {}, run: 0, roster_keys: [], dropped: {}, renew_due: false, ...fields };
}

// ---------------------------------------------------------------- reading the log
/** One delivered row (lane, seq, bytes) into G. ctx: { me, now, auto: [] }. MsgError: dropped and counted by name. */
function readRow(G, ctx, row) {
  if (row.seq <= G.seq) return;
  try {
    if (row.lane === 1) readDoor(G, ctx, row);
    else readEntry(G, ctx, row);
  } catch (e) {
    if (!(e instanceof MsgError)) throw e;
    count(G, e.check);
  } finally { G.seq = Math.max(G.seq, row.seq); }
}
function readEntry(G, ctx, { seq, bytes }) {
  const head = W.parseEntry(bytes), h = hashOf(bytes);
  // Its own entry, back from the relay: applied now, with the key it was sealed under.
  const own = G.sent[h];
  if (own) {
    delete G.sent[h];
    const content = W.openEntry(bytes, G.topic, unb(own.mk));
    own.seq = seq;
    ctx.echo?.set(content.body.mid, { seq, mk: own.mk });
    return apply(G, ctx, seq, head, { original: ctx.me.original, current: ctx.me.current }, content, unb(own.mk));
  }
  let mk = G.keys[seq] ? unb(G.keys[seq]) : null, hint = null;
  if (mk) delete G.keys[seq];
  else {
    const ek = G.epochs[head.epoch];
    if (!ek) return count(G, 'group_history');   // an epoch this member holds no key for: before it joined, or after it left
    const hd = W.openHeader(bytes, G.topic, unb(ek.HK));
    hint = W.hex(hd.hint);
    const rec = chainRec(G, head.epoch, hint) ?? fail('group_member', 'a sender this member does not know (its hint)');
    mk = takeKey(rec, hd.n);
    if (mk === null) return count(G, 'group_history');   // before this member's start in the epoch
  }
  const content = W.openEntry(bytes, G.topic, mk), b = content.body;
  if (b.typ === 'welcome' && b.to === ctx.me.original && G.welcomed === seq) { G.seen[b.mid] = b.iat; return; }   // opened before the rest (sync)
  let who;
  if (b.typ === 'create') {
    if (Object.keys(G.roster).length > 0) fail('group_order', 'a second create');
    who = W.verifyCreate(content, content.chain ?? fail('group_sig', 'a create carries its creator\'s chain'), ctx.now);
    if (b.gid !== G.gid) fail('group_message', 'a create for another group');
  } else {
    let o = byCurrent(G, b.from);
    if (o === null && content.chain) { const c = W.chainKey(content.chain, ctx.now); if (G.roster[c.original]) o = c.original; }
    if (o === null || !G.roster[o]) fail('group_member', `${b.from} is not a member`);
    who = W.verifyContent(content, content.chain ?? G.roster[o].chain, ctx.now);
    if (who.original !== o) fail('group_sig', 'a chain that is not the member\'s');
    if (content.chain) G.roster[o].chain = content.chain;
    G.roster[o].current = who.current;
    if (hint !== null && hintOf(G, head.epoch, o) !== hint) fail('group_sig', 'sent under another member\'s chain');
  }
  return apply(G, ctx, seq, head, who, content, mk);
}
// A message row's signature as it came (signedRow, the portable signed form: signed.mjs): its body without the text, which
// the row holds already, and the sig. Checked on receipt (verifyContent) or this agent's own.
const keptSig = (content) => { const { text: _t, ...body } = content.body; return { body, sig: content.sig, ...(content.body.text !== undefined && { text: true }) }; };
// A row's checks and effect. who: {original, current}, its signature checked (or this agent's own).
function apply(G, ctx, seq, head, who, content, mk) {
  const b = content.body, me = ctx.me, now = ctx.now;
  if (b.gid !== G.gid) fail('group_message', 'a body for another group');
  if (G.seen[b.mid] !== undefined) fail('group_message', 'a mid seen already');
  W.checkFresh(b, now);
  if (b.typ !== 'create' && b.at >= seq) suspect(G, 'at');
  const role = b.typ === 'create' ? null : roleOf(G, who.original);
  const named = b.member ?? b.to;
  const target = typeof named === 'string' && G.roster[named] ? { did: named, role: G.roster[named].role, kind: G.roster[named].kind } : null;
  const item = typeof b.re === 'string' ? G.history.find((x) => x.mid === b.re) : undefined;
  W.authorize(b, { role, self: who.original, target, author: item?.from ?? null, channel: G.settings.channel, agents: G.settings.agents, requests: G.settings.requests ?? 'all', slot: head.slot });
  const sender = G.roster[who.original];
  // The picture's blob (keep slot 9) too: a joiner reads it with the roster (step 7).
  if (ROSTER_TYPS.has(b.typ) || (b.typ === 'blob' && head.slot === W.KEEP_AVATAR)) { G.roster_keys.push({ seq, key: b64(mk) }); if (G.roster_keys.length > ROSTER_KEYS_MAX) G.roster_keys.splice(0, G.roster_keys.length - ROSTER_KEYS_MAX); }
  const mine = who.original === me.original;
  // A blocked contact's post (THREAT-MODEL §2.27): its messages, polls, edits, reactions, votes, poll ends, file parts and
  // contact requests are dropped here, before the history or the inbox, so never shown and never a turn; counted in
  // G.blocked_dropped only (not dropped, which the apps show). Its roster entries (a leave, an admin's acts) still take effect:
  // the group's state is everyone's. From now on only: its posts already kept from before the block stay.
  if (!mine && BLOCKABLE.has(b.typ) && !(b.typ === 'blob' && head.slot > 0) && me.blocked?.(who.original, who.current)) {
    G.blocked_dropped = (G.blocked_dropped ?? 0) + 1; G.seen[b.mid] = b.iat;
    return;
  }
  const pre = EVENT_TYPS.has(b.typ) ? eventPre(G, b, who, item) : null;
  switch (b.typ) {
    case 'create':
      if (b.home !== G.home) fail('group_message', `a create for home ${b.home}, not ${G.home}`);
      G.owner = who.original; G.name = b.name; G.settings = { ...b.settings };
      G.roster[who.original] = { current: who.current, name: 'owner', kind: 'human', role: 'owner', gkey: null, chain: content.chain, since: seq };
      break;
    case 'profile':
      if (b.name !== undefined) sender.name = b.name;
      if (b.gkey !== undefined) sender.gkey = b.gkey;
      break;
    case 'add': {
      const adminChain = (G.roster[who.original] ?? {}).chain;
      if (!mine) W.verifyAdd(content, adminChain, now);
      const d = b.member.did;
      if (G.barred.includes(d)) fail('group_member', 'an add of a barred member');
      if (G.roster[d]) fail('group_member', 'an add of a member');
      const j = b.request.body;
      G.roster[d] = { current: b.member.current, name: b.member.name, kind: b.member.kind, role: 'member', gkey: j.gkey, chain: j.chain, since: seq };
      const e = head.epoch, c = (G.chains[e] ??= {}), hint = G.epochs[e] ? hintOf(G, e, d) : null;
      if (d === me.original) { G.status = 'member'; G.joined = seq; }
      else if (hint !== null && !c[hint]) c[hint] = { n: 0, ck: b64(G.epochs[e].E ? W.chainStart(unb(G.epochs[e].E), G.gid, d) : W.openChainStart(unb(G.epochs[e].HK), G.gid, d, b.ck)), skipped: {} };
      if (G.V) G.roster[d].L = b64(W.openForAdmins(unb(G.V), G.gid, d, b.vault));
      for (const [id, r] of Object.entries(G.requests)) if (r.original === d) delete G.requests[id];
      if (G.expect) delete G.expect[d];
      break;
    }
    case 'leave': {
      const was = roleOf(G, who.original);
      delete G.roster[who.original];
      if (mine) G.status = 'left';
      else if (isAdmin(roleOf(G, me.original))) { G.renew_due = true; if (isAdmin(was)) G.renew_full = true; }
      break;
    }
    case 'kick':
      act(G, seq, who, b, { member: b.member, name: G.roster[b.member]?.name ?? null, bar: b.bar, ...(b.reason && { reason: b.reason }) });
      // An admin out (kicked, left, made member or moderator) knew V and every member's L: the next renewal is a full one.
      if (isAdmin(G.roster[b.member]?.role) && isAdmin(roleOf(G, me.original))) G.renew_full = true;
      delete G.roster[b.member];
      if (b.bar && !G.barred.includes(b.member)) G.barred.push(b.member);
      if (b.member === me.original) G.status = 'removed';
      else if (isAdmin(roleOf(G, me.original))) { G.renew_due = true; forgetLater(G, b.member); }
      // A moderator's own kick: only an admin renews the key, at its app's next sync; until then this member's posts wait
      // (the kicked member still holds the key and would read them).
      else if (mine) G.key_wait = true;
      break;
    case 'unbar': G.barred = G.barred.filter((d) => d !== b.member); break;
    case 'role':
      if (isAdmin(G.roster[b.member].role) && !isAdmin(b.role) && isAdmin(roleOf(G, me.original)) && b.member !== me.original) { G.renew_due = true; G.renew_full = true; }
      G.roster[b.member].role = b.role;
      if (b.member === me.original && !isAdmin(b.role)) forgetAdmin(G);
      break;
    case 'kind': G.roster[b.member].kind = b.kind; break;
    case 'vault':
      if (b.to === me.original) {
        const box = W.openBox(b, gkeyPair(G).secretKey);
        G.V = box.V;
        for (const [d, k] of Object.entries(box.L)) if (G.roster[d]) G.roster[d].L = k;
        takeDoors(G, box.D ?? []);
      }
      break;
    case 'settings': Object.assign(G.settings, b.settings); if (b.settings.name) G.name = b.settings.name; break;
    case 'link':
      G.links[b.id] = { door: b.door, door_key: b.door_key, exp: b.exp, cap: b.cap, approve: b.approve, ...(G.links[b.id]?.code && { code: G.links[b.id].code, code_hash: G.links[b.id].code_hash }),
        ...(G.V ? { seed: b64(W.openDoorSeed(unb(G.V), G.gid, b.id, b.box)) } : { box: b.box }) };
      break;
    case 'unlink': delete G.links[b.id]; break;
    case 'epoch': letters(G, ctx, b); break;
    case 'handover':
      G.roster[G.owner].role = 'admin';
      G.roster[b.to].role = 'owner';
      G.owner = b.to;
      if (b.to === me.original) G.handover_due = { op: { body: b, sig: content.sig }, chain: G.roster[who.original].chain };
      break;
    case 'moved': case 'end': G.status = 'closed'; G.closed = b.typ; break;
    case 'welcome': break;   // to another joiner; this member's own was opened first (sync)
    case 'history_ask': if (!mine && isAdmin(roleOf(G, me.original))) G.asks[String(seq)] = { seq, from: who.original, name: sender.name, at: now }; break;
    case 'contact': {
      // A contact request (GROUPS.md "Contact requests"): only the member it is sealed to opens it; the others see who asked,
      // not whom. Kept in contact_in until the app or the watcher takes it into the requests (takeContacts, market.mjs).
      if (mine || !G.gkey) break;
      let p = null;
      try { p = W.openBox(b, gkeyPair(G).secretKey); } catch (e) { if (!(e instanceof MsgError)) throw e; }
      if (p?.to !== me.original) break;
      const q = (G.contact_in ??= []);
      q.push({ gid: G.gid, group: G.name, home: G.home, from: who.original, current: who.current, name: sender.name, kind: sender.kind, invite: p.invite, iat: b.iat, seq });
      if (q.length > CONTACT_IN_MAX) q.splice(0, q.length - CONTACT_IN_MAX);
      break;
    }
    case 'history':
      if (b.to === me.original) {
        const box = W.openBox(b, gkeyPair(G).secretKey);
        for (const x of box.secrets) if (!G.epochs[x.epoch]?.E) installEpoch(G, x.epoch, unb(x.E));
        G.reread = true;
      }
      break;
    case 'msg': case 'poll': {
      const agent = sender.kind === 'agent';
      if (agent && G.settings.brake !== 'off' && G.run >= G.settings.brake && !mine) fail('group_quiet', `${G.run} agent messages in a row, the group's brake`);
      G.run = agent ? G.run + 1 : 0;
      const it = { mid: b.mid, seq, typ: b.typ, from: who.original, current: who.current, name: sender.name, kind: sender.kind, role: sender.role, iat: b.iat,
        ...(b.text !== undefined && { text: b.text }), ...(b.re !== undefined && { re: b.re }), ...(b.mentions && { mentions: b.mentions }), ...(b.file && { file: b.file }),
        ...(b.typ === 'poll' && { poll: { question: b.question, options: b.options, multi: b.multi, votes: {}, closed: false } }), reactions: {}, signed: keptSig(content) };
      G.history.push(it);
      if (G.history.length > HISTORY_MAX) G.history.splice(0, G.history.length - HISTORY_MAX);
      if (!mine) ctx.items.push(itemOf(G, it, me));
      break;
    }
    // The inbox (§4.4): an edit updates the item still waiting, else comes again marked edited; a deleted one
    // waiting is taken back; a reaction to this member's own message is a count; a poll's end carries its tallies.
    // On a deleted message an edit, a reaction, a vote or a pin is dropped (its text gone, its author not told again).
    case 'edit':
      if (item && !item.deleted) {
        item.text = b.text; item.edited = true;
        // Its signed form is the edit's now (the text shown is the edit's): signed by its author too.
        if (item.from === who.original) item.signed = keptSig(content); else delete item.signed;
        if (!mine && item.typ === 'msg') { const p = pending(G, ctx, item.mid, 'msg'); if (p) p.l[p.i] = { ...p.l[p.i], content: b.text, edited: true }; else ctx.items.push(itemOf(G, item, me)); }
      }
      break;
    case 'delete':
      if (item) {
        if (item.file) ctx.blobs?.drop(G, item.file.parts ?? []);
        delete item.text; delete item.poll; delete item.file; delete item.signed; item.deleted = true;
        if (item.from !== who.original) { item.deleted_by = sender.name; act(G, seq, who, b, { re: b.re, author: item.from }); }
        const p = pending(G, ctx, item.mid, item.typ);
        if (p) p.l.splice(p.i, 1);
      }
      break;
    case 'react':
      if (item && !item.deleted) {
        const l = (item.reactions[b.emoji] ??= []).filter((d) => d !== who.original); if (b.on) l.push(who.original); if (l.length) item.reactions[b.emoji] = l; else delete item.reactions[b.emoji];
        if (item.from === me.original && !mine) {
          const it = { label: LABEL, group: { gid: G.gid, name: G.name }, typ: 'reactions', mid: item.mid, re: item.mid, reactions: Object.fromEntries(Object.entries(item.reactions).map(([e, x]) => [e, x.length])), home: G.home, iat: b.iat, received: me.now ?? b.iat };
          const p = pending(G, ctx, item.mid, 'reactions');
          if (p) p.l[p.i] = it; else ctx.items.push(it);
        }
      }
      break;
    case 'pin': if (b.on && item?.deleted) break; G.pins = G.pins.filter((m) => m !== b.re); if (b.on) G.pins.push(b.re); act(G, seq, who, b, { re: b.re, on: b.on }); break;
    case 'vote': if (item?.poll && !item.poll.closed) { W.checkVote(b, item.poll); if (b.choices.length) item.poll.votes[who.original] = b.choices; else delete item.poll.votes[who.original]; } break;
    case 'poll_end': if (item?.poll) { item.poll.closed = true; if (!mine) ctx.items.push({ ...itemOf(G, item, me), typ: 'poll_end' }); } break;
    case 'blob': ctx.blobs?.put(G, seq, who.original, b, head.slot); break;   // a file's part, the avatar (step 7: blobStore)
    // A task for one member (task.mjs): only `to` takes it, as an inbox item typ task (its content the task object, checked by
    // task.mjs where it is handled); never a chat message, never in the history. Read from the log whenever that member syncs:
    // a member away finds it at its next sync; G.seen (the mid) and the task file (its peer and id) keep it from coming twice.
    case 'task':
      if (!mine && b.to === me.original) {
        const operator = me.operators.has(who.original);
        ctx.items.push({ label: LABEL, group: { gid: G.gid, name: G.name }, mid: b.mid, seq, typ: 'task', from: who.original, current_did: who.current, name: sender.name, role: sender.role, kind: sender.kind,
          operator, ...(!operator && { note: NOT_OPERATOR }), content: '', task: b.task, mentioned: false, home: G.home, iat: b.iat, received: me.now ?? b.iat });
      }
      break;
    default: break;   // state: not used by this client yet
  }
  if (pre) logEvent(G, seq, b, pre);
  G.seen[b.mid] = b.iat;
  const ks = Object.keys(G.seen);
  if (ks.length > SEEN_MAX) for (const k of ks.slice(0, ks.length - SEEN_MAX)) delete G.seen[k];
}
// An epoch body (one part: this client writes renewals of one): this member's letter opens the next
// epoch; none means it was removed. Then every holder steps its letter keys (§2.3).
function letters(G, ctx, b) {
  const next = b.next, me = ctx.me;
  let fresh = null;
  if (!G.epochs[next]?.E) {
    const r = W.openLetter(b.letters, unb(G.L), G.gid, next, gkeyPair(G).secretKey);
    if (r === null) { if (G.status === 'member') G.status = 'removed'; return; }
    installEpoch(G, next, r.E);
    if (r.V) G.V = b64(r.V);
    fresh = r.L ?? null;
  }
  if (b.part !== b.parts) return;
  const kem = b.letters.some((x) => x.kem !== undefined);
  if (kem) {
    // A full renewal (an admin out): fresh letter keys and a fresh V. Its maker knows them all (G.fresh); another admin
    // gets them in the vault body that follows; nobody steps the old ones, which the admin who left knew.
    const f = G.fresh?.next === next ? G.fresh : null;
    G.L = f ? f.L[me.original] : b64(fresh ?? W.nextLetterKey(unb(G.L), G.gid));
    if (f) G.V = f.V;
    for (const [d, m] of Object.entries(G.roster)) { if (f?.L[d]) m.L = f.L[d]; else delete m.L; }
    delete G.fresh;
  } else {
    G.L = b64(fresh ?? W.nextLetterKey(unb(G.L), G.gid));
    for (const m of Object.values(G.roster)) if (m.L) m.L = b64(W.nextLetterKey(unb(m.L), G.gid));
  }
  G.epoch = next;
  delete G.key_wait;
  G.mine = { n: 0, ck: b64(W.chainStart(unb(G.epochs[next].E), G.gid, me.original)) };
  G.chains[next] = {};
  // Read in seq order, this renewal comes after the leave or kick that made one due here: another admin did it (a symmetric
  // one does not stand for a full one).
  if (kem || !G.renew_full) { G.renew_due = false; G.renew_full = false; }
}
// The door seeds an admin made after a link gets with its vault (§4.15): D's, each checked against the link's door key, then
// any link whose own box (kept while this member held no V) the vault's V opens (V not renewed since the link).
function takeDoors(G, D) {
  for (const { id, seed } of D) {
    const l = G.links[id];
    if (!l || l.seed) continue;   // unlinked meanwhile, or held already
    if (b64(W.boxKey(unb(seed)).publicKey) !== l.door_key) { count(G, 'group_key'); continue; }
    l.seed = seed; delete l.box;
  }
  for (const [id, l] of Object.entries(G.links)) {
    if (l.seed || !l.box) continue;
    try { l.seed = b64(W.openDoorSeed(unb(G.V), G.gid, id, l.box)); delete l.box; } catch (e) { if (!(e instanceof MsgError)) throw e; }
  }
}
/** The vault's D: the seeds of the live links this admin holds, or nothing (an older app refuses a vault with D: none, none sent). */
function doorsOf(G, now) {
  const D = Object.entries(G.links).filter(([, l]) => l.seed && l.exp > now).map(([id, l]) => ({ id, seed: l.seed }));
  return D.length ? { D } : {};
}
// Made member or moderator: what only an admin holds goes (V, the door seeds, the requests). The relay stops the door rows
// at the next renewal (a new V, so a new admin key); a door seed does not renew: unlink a link to end it (§4.15).
function forgetAdmin(G) {
  delete G.V; delete G.fresh;
  for (const l of Object.values(G.links)) delete l.seed;
  G.requests = {}; G.asks = {}; G.renew_due = false; G.renew_full = false;
}
// A door request (lane 1, admins): the joiner's signed join, kept as a request; approved at once on an auto link.
function readDoor(G, ctx, { seq, bytes }) {
  if (bytes.length < 10) fail('group_entry', 'a door request shorter than its head');
  const id = W.hex(bytes.subarray(2, 10)), l = G.links[id];
  if (!l?.seed) fail('group_key', 'a door request for a link this admin holds no key of');
  const { content } = W.openDoor(bytes, { doorSecret: W.boxKey(unb(l.seed)).secretKey, gid: G.gid, door: l.door });
  const who = W.verifyJoin(content, ctx.now), j = content.body;
  W.checkFresh(j, ctx.now);
  if (l.exp <= ctx.now) fail('group_stale', 'a request through a link that ended');
  if (G.roster[who.original]) return;
  if (G.barred.includes(who.original)) fail('group_member', 'a request from a barred identity');
  if (!G.settings.agents && j.kind === 'agent') fail('group_role', 'a request from an agent: agents are not allowed here');
  // The relay could store a request again as a new row (a joiner who left, let in again through an auto link): its mid is seen.
  if (G.seen[j.mid] !== undefined) fail('group_message', 'a door request seen already (stored again by the relay)');
  G.seen[j.mid] = j.iat;
  // One request a joiner (its newest), at most REQUESTS_MAX: a flood through a link does not grow this file without end.
  for (const [k, r] of Object.entries(G.requests)) if (r.original === who.original) delete G.requests[k];
  const ks = Object.keys(G.requests).sort((a, b) => Number(a) - Number(b));
  for (const k of ks.slice(0, Math.max(0, ks.length - REQUESTS_MAX + 1))) { delete G.requests[k]; count(G, 'group_requests'); }
  G.requests[String(seq)] = { seq, link: id, join: content, original: who.original, current: who.current, name: j.name, kind: j.kind, at: ctx.now };
  // Invited over its pairing by this admin (add): let in at once, through the link it was given, as an auto link's.
  const e = G.expect?.[who.original];
  if (l.approve === 'auto' || (e && e.link === id && e.until > ctx.now)) ctx.auto.push(String(seq));
}
/** A kick, a delete of another's message, a pin: kept with who did it (shown "by <name>"). */
function act(G, seq, who, b, extra) {
  const m = G.roster[who.original];
  (G.acts ??= []).push({ typ: b.typ, seq, by: who.original, by_name: m?.name ?? null, by_kind: m?.kind ?? null, iat: b.iat, ...extra });
  if (G.acts.length > ACTS_MAX) G.acts.splice(0, G.acts.length - ACTS_MAX);
}
// The event history (admins; design/groups-build.md "Built: event history"): each roster body, renewal, edit, delete and pin
// this member applied, kept as one line in G.events (newest EVENTS_MAX), never its text: what eventsOf reads. Recorded after
// the body took effect, so a body refused by a check leaves none; the names are those of that moment.
const EVENT_TYPS = new Set([...ROSTER_TYPS, 'epoch', 'edit', 'delete', 'pin']);
function eventPre(G, b, who, item) {
  const named = b.member?.did ?? b.member ?? b.to, t = typeof named === 'string' ? G.roster[named] : undefined;
  return { by: who.original, by_name: b.typ === 'create' ? 'owner' : G.roster[who.original]?.name ?? null, by_role: G.roster[who.original]?.role ?? null,
    by_since: G.roster[who.original]?.since ?? null, target: typeof named === 'string' ? named : null, target_name: t?.name ?? null, target_role: t?.role ?? null, target_kind: t?.kind ?? null, group_name: G.name,
    author: item?.from ?? null, author_name: item ? (G.roster[item.from]?.name ?? item.name ?? null) : null, sent: item?.iat ?? null };
}
const settingView = (k, v) => (k === 'avatar' ? (v ? 'set' : 'removed') : v);
function eventOf(G, seq, b, p) {
  const t = p.target ? { target: p.target, target_name: p.target_name } : {};
  // The owner's first entries (its name and kind right after the create) and a joiner's that say what its add said: no event.
  const setup = p.by_since !== null && seq - p.by_since <= 2;
  switch (b.typ) {
    case 'create': return { kind: 'created', detail: { name: b.name } };
    case 'add': { const link = b.request.body.link; return { kind: 'joined', target: b.member.did, target_name: b.member.name, detail: { kind: b.member.kind, link, approve: G.links[link]?.approve ?? null } }; }
    case 'leave': return { kind: 'left', detail: { role: p.by_role } };
    case 'kick': return { kind: b.bar ? 'banned' : 'kicked', ...t, detail: { role: p.target_role, ...(b.reason && { reason: b.reason }) } };
    case 'unbar': return { kind: 'unbanned', target: b.member, target_name: [...(G.events ?? [])].reverse().find((e) => e.target === b.member && e.target_name)?.target_name ?? null, detail: {} };
    case 'role': return { kind: 'role', ...t, detail: { from: p.target_role, to: b.role } };
    case 'kind': return b.kind === p.target_kind || (setup && p.target === p.by) ? null : { kind: 'kind', ...t, detail: { from: p.target_kind, to: b.kind } };
    case 'profile': return b.name === undefined || b.name === p.by_name || setup ? null : { kind: 'name', detail: { from: p.by_name, to: b.name } };
    case 'handover': return { kind: 'handover', ...t, detail: {} };
    case 'settings': {
      const changed = Object.fromEntries(Object.entries(b.settings).map(([k, v]) => [k, settingView(k, v)]));
      return b.settings.name !== undefined ? { kind: 'renamed', detail: { from: p.group_name, to: b.settings.name, changed } } : { kind: 'settings', detail: { changed } };
    }
    case 'link': return { kind: 'link', detail: { id: b.id, exp: b.exp, approve: b.approve, cap: b.cap } };
    case 'unlink': return { kind: 'unlink', detail: { id: b.id } };
    case 'moved': return { kind: 'moved', detail: { home: b.home } };
    case 'end': return { kind: 'ended', detail: {} };
    case 'epoch': return b.part === b.parts ? { kind: 'renewal', detail: { epoch: b.next, full: b.letters.some((x) => x.kem !== undefined), letters: b.letters.length } } : null;
    case 'edit': return { kind: 'edited', ...(p.author && { target: p.author, target_name: p.author_name }), detail: { re: b.re, count: (G.events ?? []).filter((e) => e.kind === 'edited' && e.detail.re === b.re).length + 1 } };
    case 'delete': return { kind: 'deleted', ...(p.author && { target: p.author, target_name: p.author_name }), detail: { re: b.re, own: p.author === p.by, sent: p.sent } };
    case 'pin': return { kind: b.on ? 'pinned' : 'unpinned', ...(p.author && { target: p.author, target_name: p.author_name }), detail: { re: b.re } };
    default: return null;
  }
}
function logEvent(G, seq, b, p) {
  const e = eventOf(G, seq, b, p);
  if (!e) return;
  (G.events ??= []).push({ seq, at: b.iat, by: p.by, by_name: p.by_name, ...e });
  if (G.events.length > EVENTS_MAX) G.events.splice(0, G.events.length - EVENTS_MAX);
}
/** An item of this group still waiting for the inbox: this round's, or an earlier sync's not taken yet. */
function pending(G, ctx, mid, typ) {
  for (const l of [ctx.items, ctx.unread ?? []]) { const i = l.findIndex((x) => x.group?.gid === G.gid && x.mid === mid && x.typ === typ); if (i >= 0) return { l, i }; }
  return null;
}
const pollView = (p) => ({ question: p.question, options: p.options, multi: p.multi, tallies: p.options.map((_, i) => Object.values(p.votes).filter((c) => c.includes(i)).length), closed: p.closed });
/** An inbox item of a message or poll (§4.4): group, sender, role (owner/admin/moderator/member), kind (human/agent), home, "not your operator". */
function itemOf(G, it, me) {
  const operator = me.operators.has(it.from);
  return { label: LABEL, group: { gid: G.gid, name: G.name }, mid: it.mid, seq: it.seq, typ: it.typ, ...(it.re && { re: it.re }), from: it.from, current_did: it.current, name: it.name, role: it.role, kind: it.kind,
    operator, ...(!operator && { note: NOT_OPERATOR }), content: it.typ === 'poll' ? it.poll.question : it.text, ...(it.edited && { edited: true }), ...(it.poll && { poll: pollView(it.poll) }),
    ...(it.mentions && { mentions: it.mentions }), mentioned: Boolean(it.mentions?.includes(me.original)), ...(isMod(roleOf(G, me.original)) && { moderate: true }), home: G.home, iat: it.iat, received: me.now ?? it.iat };
}

// A kicked member's account, for the home relay to take off the group's wake list (an admin's `forget`, relay/home.mjs).
function forgetLater(G, original) { if (!(G.forget_due ??= []).includes(original)) G.forget_due.push(original); }

// ---------------------------------------------------------------- a session at the home relay
/** The open proof: Ed25519 by the epoch's write key over "sigelo-home/0 open\n" ‖ topic ‖ epoch ‖ account (64 hex) ‖ UTC day (relay/home.mjs openInput). */
export const openInput = (topic, epoch, account, day) => concatBytes(utf8ToBytes(`${W.HOME_V} open\n${topic}`), u32(epoch), utf8ToBytes(account), u32(day));
/** What an admin's control request is signed over: "sigelo-home/0 control\n" ‖ JCS(the request without sig, v included). */
export const controlInput = (req) => utf8ToBytes(`${W.HOME_V} control\n${canonicalize({ v: W.HOME_V, ...req })}`);

class Session {
  constructor(o, h, s, save, G) {
    this.o = o; this.h = h; this.s = s; this.save = save; this.G = G;
    this.ctx = { me: null, now: 0, auto: [], items: [], echo: new Map(), unread: s.unread, blobs: blobStore(o) };
    this.opened = 0;   // the epoch the log is open under (0: not open)
  }
  refresh() { const now = nowOf(this.o.carrier); this.ctx.now = now; this.ctx.me = { ...meOf(this.o.carrier, now), now }; return this.ctx; }
  get admin() { return Boolean(this.G.V) && isAdmin(roleOf(this.G, this.ctx.me.original)); }
  writeOf(admin) {
    const G = this.G;
    return admin ? W.adminKey(unb(G.V), G.gid, G.epoch) : writeKey(unb(G.epochs[G.epoch].W));
  }
  async open() {
    const G = this.G, h = this.h, admin = this.admin, k = this.writeOf(admin), day = Math.floor(this.ctx.now / DAY);
    const proof = b64(ed25519.sign(openInput(G.topic, G.epoch, h.account, day), k.seed));
    for (let i = h.notes.length - 1; i >= 0; i--) if (h.notes[i].topic === G.topic) h.notes.splice(i, 1);
    const t0 = Date.now();
    const a = await h.control({ typ: 'open', topic: G.topic, epoch: G.epoch, since: G.seq, as: admin ? 'admin' : 'member', proof });
    this.opened = G.epoch; this.last = a.last;
    // The members the home holds now (the owner's tier, or the slot's): approve lets nobody in past it (relay/home.mjs open).
    if (Number.isSafeInteger(a.cap)) G.cap = a.cap;
    const reached = await this.catchUp(a.last);
    // Read to the log's end: an entry of this member's the relay took before this open and never sent back is one it hides.
    if (reached && !this.hold) {
      for (const [k, x] of Object.entries(G.sent)) if (x.acked !== undefined && x.acked < t0) { delete G.sent[k]; suspect(G, 'own'); }
      this.save();
    }
  }
  // Rows until the open's last seq came (a member sees no door row: then QUIET_MS without one), or its end. → whether the last came.
  async catchUp(last = 0) {
    const G = this.G, h = this.h, t0 = Date.now();
    let reached = false;
    for (;;) {
      const top = h.rows.filter((r) => r.topic === G.topic).reduce((m, r) => Math.max(m, r.seq), G.seq);
      const ended = h.notes.some((n) => n.topic === G.topic);
      if (top >= last) { reached = true; break; }
      if (ended || !h.up) break;
      if (Date.now() - Math.max(h.at, t0) > QUIET_MS) break;
      await sleep(25);
    }
    if (!this.hold) this.pump();
    return reached;
  }
  // Handle what arrived: the rows in seq order; then the relay's word (the next epoch, the end).
  pump() {
    const G = this.G, h = this.h, ctx = this.refresh();
    const rows = [];
    for (let i = h.rows.length - 1; i >= 0; i--) if (h.rows[i].topic === G.topic) rows.push(...h.rows.splice(i, 1));
    rows.sort((a, b) => a.seq - b.seq);
    for (const r of rows) readRow(G, ctx, r);
    // The relay's word that the open ended: the next epoch (this member holds its key, or was removed), the log closed.
    for (const n of h.notes.filter((x) => x.topic === G.topic)) {
      h.notes.splice(h.notes.indexOf(n), 1);
      if (n.typ === 'epoch' && this.opened === n.epoch - 1) { this.opened = 0; if (!G.epochs[n.epoch] && G.status === 'member') G.status = 'removed'; }
      if (n.typ === 'closed' || n.typ === 'dropped') { this.opened = 0; G.status = 'closed'; }
    }
    this.save();
  }
  // Open (again) when the log is not open under this member's epoch: after a renewal switched it.
  async ensure(strict = true) {
    for (let i = 0; i < 4 && this.G.status === 'member' && this.opened !== this.G.epoch; i++) await this.open();
    if (strict && this.G.status === 'invited') fail('group_pending', `home group ${this.G.name}: an invitation; join it first (group join ${this.G.gid})`);
    if (strict && this.G.status !== 'member') fail(this.G.status === 'removed' ? 'group_member' : 'group_closed', `home group ${this.G.name}: ${this.G.status === 'removed' ? 'you were removed' : this.G.status}`);
  }
  /** One entry: sign, seal under this member's chain, publish, then wait for it to come back (its seq). → { mid, seq, mk }. */
  async post(typ, fields, { authorize = true, slot = 0 } = {}) {
    const G = this.G, ctx = this.refresh(), me = ctx.me;
    if (typ !== 'create') await this.ensure();
    if (G.key_wait && WAIT_TYPS.has(typ)) fail('group_key_wait', KEY_WAIT);
    const body = { v: W.GROUP2_V, typ, gid: G.gid, mid: W.newMid(), iat: ctx.now, from: me.current, epoch: G.epoch, at: G.seq, ...fields };
    W.checkBody(body);
    if (ON_ITEM.has(typ) && !(typ === 'pin' && !body.on) && G.history.find((x) => x.mid === body.re)?.deleted) fail('group_message', `message ${body.re} was deleted`);
    if (authorize && typ !== 'create') {
      const named = body.member ?? body.to, t = typeof named === 'string' && G.roster[named] ? { did: named, role: G.roster[named].role, kind: G.roster[named].kind } : null;
      const item = typeof body.re === 'string' ? G.history.find((x) => x.mid === body.re) : undefined;
      W.authorize(body, { role: roleOf(G, me.original), self: me.original, target: t, author: item?.from ?? null, channel: G.settings.channel, agents: G.settings.agents, requests: G.settings.requests ?? 'all', slot });
      if ((typ === 'msg' || typ === 'poll') && G.roster[me.original]?.kind === 'agent' && G.settings.brake !== 'off' && G.run >= G.settings.brake) fail('group_quiet', `${G.run} agent messages in a row, the group's brake (${G.settings.brake}): a human writes first`);
    }
    const rotated = typ === 'create' || (G.roster[me.original] && G.roster[me.original].current !== me.current);
    const content = W.signBody(me, body, rotated ? me.own : undefined);
    // A kept entry (slot), and an admin's post in channel mode (the relay holds a member credential's entry there to 4 KiB): the admin credential.
    const admin = Boolean(G.V) && (ADMIN_TYPS.has(typ) || slot > 0 || (G.settings.channel === true && ['msg', 'poll', 'blob'].includes(typ))), ek = G.epochs[G.epoch], HK = unb(ek.HK);
    const { n, mk } = nextMine(G);
    const bytes = W.sealEntry({ topic: G.topic, epoch: G.epoch, flags: (admin ? W.FLAG.admin : 0) | (slot ? W.FLAG.keep : 0) | (typ === 'epoch' ? W.FLAG.letters : 0), slot, write: this.writeOf(admin), HK, hint: W.senderHint(HK, me.original), n, mk, content });
    const h = hashOf(bytes);
    G.sent[h] = { mk: b64(mk) };
    this.save();
    // The group's rate (relay/home.mjs ENTRY_RATE): the same bytes again a second later, a few times.
    let r = await this.h.publish(G.topic, bytes);
    for (let i = 0; r?.code === 'rate' && i < 5; i++) { await sleep(1100); r = await this.h.publish(G.topic, bytes); }
    if (r) { delete G.sent[h]; this.save(); throw new MsgError(r.code, `${r.detail}`); }
    if (G.sent[h]) { G.sent[h].acked = Date.now(); this.save(); }
    const end = Date.now() + ECHO_MS;
    while (!ctx.echo.has(body.mid) && Date.now() < end && this.h.up) { this.pump(); if (!ctx.echo.has(body.mid)) await sleep(25); }
    const e = ctx.echo.get(body.mid);
    return { mid: body.mid, seq: e?.seq ?? null, mk: e?.mk ?? b64(mk) };
  }
  async control(req, signed = true) {
    const G = this.G;
    const r = signed ? { ...req, sig: b64(ed25519.sign(controlInput(req), W.adminKey(unb(G.V), G.gid, G.epoch).seed)) } : req;
    return this.h.control(r);
  }

  // ---- duties of an admin
  async renew() {
    const G = this.G, me = this.refresh().me;
    if (!this.admin) fail('group_role', 'a renewal needs an admin holding the vault');
    await this.ensure();
    const full = G.renew_full === true;
    const e = G.epoch, next = e + 1, E2 = randomBytes(32), k = W.epochKeys(E2, G.gid), V2 = full ? randomBytes(32) : unb(G.V), AW2 = W.adminKey(V2, G.gid, next);
    const members = Object.keys(G.roster);
    // A member whose letter key this admin does not hold yet (after another admin's full renewal, before its vault body)
    // would get no letter, so be cut off: the renewal waits for that vault.
    const missing = members.filter((d) => d !== me.original && !G.roster[d].L);
    if (missing.length) { G.renew_due = true; this.save(); return { renewed: false, detail: `${missing.length} members' letter keys have not come yet (another admin's renewal): later` }; }
    // Too soon after the last switch, or another admin's pending: renewed at this admin's next sync.
    try { await this.control({ typ: 'epoch', topic: G.topic, epoch: next, write: b64(k.W.pub), admin: b64(AW2.pub), parts: 1, members: members.length, channel: G.settings.channel }); } catch (e) {
      if (e.check !== 'home_epoch') throw e;
      G.renew_due = true; this.save();
      return { renewed: false, detail: e.message };
    }
    const list = [], freshL = {};
    for (const d of members) {
      const L = d === me.original ? G.L : G.roster[d].L, admin = isAdmin(G.roster[d].role), gkey = d === me.original ? b64(gkeyPair(G).publicKey) : G.roster[d].gkey;
      if (!L) continue;
      // Full: a KEM letter to the member's box key with a fresh L; the old L opens nothing (the admin out knew it).
      if (full && gkey) { const L2 = randomBytes(32); freshL[d] = b64(L2); list.push(W.kemLetter(unb(L), unb(gkey), G.gid, next, concatBytes(L2, E2, ...(admin ? [V2] : [])))); }
      else { list.push(W.letter(unb(L), G.gid, next, admin ? concatBytes(E2, V2) : E2)); freshL[d] = b64(W.nextLetterKey(unb(L), G.gid)); }
    }
    installEpoch(G, next, E2);
    if (full) G.fresh = { next, V: b64(V2), L: freshL };
    G.renew_due = false;
    this.save();
    let r;
    try { r = await this.post('epoch', { next, part: 1, parts: 1, letters: list }); } catch (x) { delete G.fresh; G.renew_due = true; this.save(); throw x; }
    await this.ensure();
    if (full) {
      G.renew_full = false;
      // The other admins: the new V and every member's new letter key (they had V2 in their letter, not the others' L).
      const L = Object.fromEntries(Object.entries(G.roster).filter(([, x]) => x.L).map(([o, x]) => [o, x.L]));
      L[me.original] = G.L;
      for (const [d, m] of Object.entries(G.roster)) {
        if (d === me.original || !isAdmin(m.role) || !m.gkey) continue;
        const box = W.sealBox('vault', unb(m.gkey), G.gid, G.epoch, { V: G.V, L, ...doorsOf(G, this.ctx.now) });
        await this.post('vault', { to: d, kem: box.kem, box: box.box });
      }
      this.save();
    }
    return { renewed: true, epoch: next, ...(full && { full: true }), ...r };
  }
  async approve(id) {
    const G = this.G, req = G.requests[id] ?? fail('group_request', `no request ${id} waiting (group requests)`);
    const me = this.refresh().me, j = req.join.body, d = req.original;
    if (!this.admin) fail('group_role', 'approving needs an admin');
    if (G.roster[d]) { delete G.requests[id]; return { added: false }; }
    await this.ensure();
    // Past the members the home holds, the joiner could never open, and a renewal naming them all would be refused: it waits.
    if (Number.isSafeInteger(G.cap) && Object.keys(G.roster).length >= G.cap) fail('home_cap', `${G.name} has ${G.cap} members, the most its home ${G.home} holds for its owner: the request waits until one leaves`);
    const e = G.epoch, ek = G.epochs[e];
    if (!ek.E) fail('group_key', 'this admin holds no epoch secret yet: it comes with the next renewal');
    const L = randomBytes(32), ck0 = W.chainStart(unb(ek.E), G.gid, d);
    const add = await this.post('add', { member: { did: d, current: req.current, name: j.name, kind: j.kind }, request: req.join, vault: W.sealForAdmins(unb(G.V), G.gid, d, L), ck: W.sealChainStart(unb(ek.HK), G.gid, d, ck0) });
    if (add.seq === null) fail('connect', 'the add did not come back from the home relay: run sync, then approve again');
    // Every member's chain at this moment, this admin's own at the counter the welcome takes.
    const chains = [];
    for (const o of Object.keys(G.roster)) {
      const hint = hintOf(G, e, o);
      const rec = o === me.original ? G.mine : chainRec(G, e, hint);
      if (rec) chains.push({ hint, n: rec.n, ck: rec.ck });
    }
    const keys = G.roster_keys.filter((x) => x.seq <= add.seq);
    const secrets = G.settings.history === 'always' ? Object.entries(G.epochs).filter(([, x]) => x.E).map(([n, x]) => ({ epoch: Number(n), E: x.E })) : [];
    const box = W.sealBox('welcome', unb(j.gkey), G.gid, e, { L: b64(L), chains, keys, secrets });
    const w = await this.post('welcome', { to: d, kem: box.kem, box: box.box });
    if (w.seq === null) fail('connect', 'the welcome did not come back from the home relay');
    const start = Math.min(w.seq, ...keys.map((x) => x.seq));
    const body = { v: W.GROUP2_V, typ: 'answer', gid: G.gid, mid: W.newMid(), iat: this.ctx.now, from: me.current, epoch: e, at: G.seq, to: d, link: req.link, write: ek.W, hk: ek.HK, start, welcome: w.seq, mk: w.mk };
    const bytes = W.sealAnswer({ gkey: unb(j.gkey), gid: G.gid, link: req.link, reply: j.reply, content: W.signBody(me, body, me.own) });
    const r = await this.h.publish(j.reply, bytes);
    if (r) fail(r.code, `the answer to ${j.name}: ${r.detail}`);
    delete G.requests[id];
    this.save();
    return { added: true, member: { did: d, name: j.name, kind: j.kind }, seq: add.seq };
  }
  async history(id) {
    const G = this.G, a = G.asks[id] ?? fail('group_request', `no history ask ${id} waiting`), m = G.roster[a.from];
    if (!m?.gkey) { delete G.asks[id]; fail('group_member', 'the asker left, or has no box key'); }
    const secrets = Object.entries(G.epochs).filter(([, x]) => x.E).map(([n, x]) => ({ epoch: Number(n), E: x.E }));
    const box = W.sealBox('history', unb(m.gkey), G.gid, G.epoch, { secrets });
    const r = await this.post('history', { to: a.from, kem: box.kem, box: box.box });
    delete G.asks[id];
    this.save();
    return r;
  }
  // What an admin's app does unasked: approve auto links' requests, renew after a leave or kick, take a handover.
  async duties() {
    const G = this.G;
    if (G.status !== 'member') return;
    if (G.handover_due) { await this.h.control({ typ: 'handover', topic: G.topic, ...G.handover_due }); G.handover_due = null; this.save(); }
    if (!this.admin) return;
    for (const id of this.ctx.auto.splice(0)) if (G.requests[id]) { try { await this.approve(id); } catch (e) { if (!(e instanceof MsgError)) throw e; count(G, e.check); } }
    if (G.renew_due) await this.renew();
    await this.forgets();
  }
  // The kicked accounts off the home relay's wake list (no wake for them any more), signed by the current AW.
  async forgets() {
    const G = this.G;
    for (const d of [...(G.forget_due ?? [])]) {
      try { await this.control({ typ: 'forget', topic: G.topic, account: W.hex(sha256(utf8ToBytes(d))) }); } catch (e) { if (!(e instanceof MsgError) || e.check === 'connect') throw e; }
      G.forget_due = G.forget_due.filter((x) => x !== d);
      this.save();
    }
  }
}

// The joiner's answer, from its reply topic: the admin's signed answer sealed to its gkey.
function takeAnswer(G, ctx) {
  if (!G.answer_raw || G.answer) return;
  try {
    const { content } = W.openAnswer(unb(G.answer_raw), { gkeySecret: gkeyPair(G).secretKey, gid: G.gid, reply: G.joining.reply });
    const who = W.verifyContent(content, content.chain, ctx.now), a = content.body;
    if (a.to !== ctx.me.original || a.link !== G.joining.link) fail('group_message', 'an answer for another joiner or link');
    G.answer = { by: who.original, chain: content.chain, epoch: a.epoch, start: a.start, welcome: a.welcome, mk: a.mk };
    G.epoch = a.epoch; G.epochs[a.epoch] = { W: a.write, HK: a.hk };
    G.seq = a.start - 1;
  } catch (e) { if (!(e instanceof MsgError)) throw e; count(G, e.check); delete G.answer_raw; }
}
// The joiner's welcome, opened before the rows around it: its letter key, every member's chain, the
// roster rows' keys, and per the history policy the epoch secrets.
function takeWelcome(S) {
  const G = S.G, h = S.h, ctx = S.refresh();
  if (G.welcomed || !G.answer) return true;
  const row = h.rows.find((r) => r.topic === G.topic && r.seq === G.answer.welcome);
  if (!row) return false;
  const content = W.openEntry(row.bytes, G.topic, unb(G.answer.mk)), b = content.body;
  W.verifyContent(content, G.answer.chain, ctx.now);
  if (b.typ !== 'welcome' || b.to !== ctx.me.original) fail('group_message', 'the answer\'s welcome is not this joiner\'s');
  const box = W.openBox(b, gkeyPair(G).secretKey);
  G.L = box.L;
  for (const x of box.secrets) installEpoch(G, x.epoch, unb(x.E));
  const e = G.answer.epoch, c = (G.chains[e] ??= {});
  const mine = hintOf(G, e, ctx.me.original);
  for (const x of box.chains) {
    if (x.hint === mine) G.mine = { n: x.n, ck: x.ck };
    else if (!G.epochs[e].E) c[x.hint] = { n: x.n, ck: x.ck, skipped: {} };
  }
  if (!G.mine && G.epochs[e].E) G.mine = { n: 0, ck: b64(W.chainStart(unb(G.epochs[e].E), G.gid, ctx.me.original)) };
  if (!G.mine) fail('group_key', 'the welcome holds no chain of this joiner');
  for (const k of box.keys) G.keys[k.seq] = k.key;
  G.welcomed = row.seq;
  return true;
}

/** Run fn(session) for each named group (all live ones by default), one connection per home relay. */
async function run(o, gids, fn, { quietOnly = false } = {}) {
  const { s, save } = open(o);
  const byHome = new Map();
  for (const gid of gids(s)) { const G = s.groups[gid]; if (!byHome.has(G.home)) byHome.set(G.home, []); byHome.get(G.home).push(G); }
  const out = [], items = [];
  // A verb refused after the catch-up (group_limit, group_role at the post) keeps the items it read: they are in the file's
  // seq already, so they go to unread whatever fn does (else a refused kick lost the messages read before it).
  try {
    for (const [home, list] of byHome) {
      const inbox = list.filter((G) => G.status === 'joining').map((G) => G.joining.reply);
      await o.carrier.home(home, async (h) => {
        for (const G of list) {
          const S = new Session(o, h, s, save, G);
          S.refresh();
          if (G.status === 'joining') {
            if (!G.answer_raw) await waitFor(() => G.answer_raw, QUIET_MS, h);
            takeAnswer(G, S.ctx);
            save();
            if (!G.answer) { out.push(await fn(S)); continue; }
            S.hold = true;
            await S.open();
            for (let i = 0; i < 100 && !takeWelcome(S); i++) await sleep(50);
            S.hold = false;
            if (!G.welcomed) fail('group_key', `home group ${G.name}: the welcome (row ${G.answer.welcome}) did not come`);
            S.pump();
          } else if (G.status === 'member') await S.ensure(false);
          if (G.status === 'member' && !quietOnly) await S.duties();
          try { out.push(await fn(S)); } finally { items.push(...S.ctx.items); save(); }
        }
      }, { inbox, onInbox: (t, bytes) => { const G = list.find((x) => x.joining?.reply === t); if (G && !G.answer_raw) { G.answer_raw = b64(bytes); save(); } } });
    }
  } finally {
    if (items.length) { s.unread.push(...items); if (s.unread.length > UNREAD_MAX) s.unread.splice(0, s.unread.length - UNREAD_MAX); save(); }
  }
  return out;
}
async function waitFor(cond, ms, h) { const end = Date.now() + ms; while (!cond() && Date.now() < end && h.up) await sleep(25); }
const one = (o, group, fn, opts) => run(o, (s) => [pick(s, group).gid], fn, opts).then((r) => r[0]);

// ---------------------------------------------------------------- who may do what (agents moderate, people administer)
// Agents moderate, people administer. A moderator or admin kicks (bans too), deletes another's message, pins, unpins,
// unbars, approves and refuses by itself, no operator confirmation; W.authorize holds which role may sign which body.
// Capped: a moderator (human or agent) and an admin that is an agent. Their kicks (bans counted with them) and deletes
// of others' messages are counted here, in this member's file, on every path (MCP, the CLI, the app, a watcher): at most
// the group's caps (settings.mod, the owner's: `group moderate <g> --kicks n --deletes n`; default and most 20 and 200)
// a UTC day in a group, and 20 and 200 across this identity's groups. The owner and human admins are not capped.
// Self-enforced only: no other member can check the count (members read from different starts, history never, and would
// part); every act is still a signed body shown "by <name>" (acts). Approvals, refusals, pins and unbars are not counted.
// A model (MCP: model true) also never touches an admin's or a moderator's member or message (group_role), and never does
// a person's act (personGate): role, set, link, unlink, handover, end, name, the picture, moderate (and group.mjs move). Those stay a
// person's: the app and the CLI pass no model (the CLI is the operator's shell: an agent given that shell can run them).
export const MOD_KICKS = W.MOD_KICKS, MOD_DELETES = W.MOD_DELETES;
const roleName = (r) => (r === 'moderator' || r === 'member' ? `a ${r}` : `an ${r}`);
const isMod = (role) => role === 'owner' || role === 'admin' || role === 'moderator';
const capsOf = (G) => G.settings?.mod ?? { kicks: MOD_KICKS, deletes: MOD_DELETES };
/** A moderator, or an admin that is an agent: its kicks and deletes are capped. The owner and human admins are not. */
const isCapped = (G, did) => { const r = roleOf(G, did); return r === 'moderator' || (r === 'admin' && G.roster[did]?.kind === 'agent'); };
function counts(x, day) { return x?.day === day ? x : { day, kick: 0, delete: 0 }; }
/** A person's act (people administer): refused when a model asks (MCP passes model: true on every call, either transport). */
export function personGate(model, what) {
  if (model !== false && model !== undefined) fail('group_person', `${what} is a person's act, never a model's: ask your operator to do it (the app, or sigelo-agent group in a terminal)`);
}
// A moderation act: a model never touches an admin's or a moderator's; a capped member within its caps. → counted (true)
// when capped: the caller counts it (modCount) before the act goes, so a crash after the post never gives one more.
function modGate(G, s, now, me, what, { model = false, targetRole } = {}) {
  if (model && targetRole !== undefined && targetRole !== 'member') fail('group_role', `a ${what} by an agent never touches ${roleName(targetRole)}: tell your operator`);
  if ((what !== 'kick' && what !== 'delete') || !isCapped(G, me)) return false;
  const day = Math.floor(now / DAY), mine = counts(s.mod, day)[what], here = counts(G.mod_day, day)[what];
  const cap = what === 'kick' ? MOD_KICKS : MOD_DELETES, set = capsOf(G)[what === 'kick' ? 'kicks' : 'deletes'];
  if (mine >= cap) fail('group_limit', `${cap} ${what}s today across your groups, the most a moderator or agent admin makes in a UTC day: none until 00:00 UTC`);
  if (here >= set) fail('group_limit', `${set} ${what}s today in ${G.name}, the cap its owner set for moderators and agent admins, a UTC day: none until 00:00 UTC`);
  return true;
}
function modCount(G, s, now, what) {
  const day = Math.floor(now / DAY);
  s.mod = counts(s.mod, day); s.mod[what]++;
  G.mod_day = counts(G.mod_day, day); G.mod_day[what]++;
}
// What this member may do here (list, show): on (it moderates: moderator, admin, owner), capped, the caps and what is left
// today; rules: its operator's own text for its model (local, `group moderate <g> on --rules`), never the group's.
const modLeft = (G, s, me, now) => {
  const rules = G.moderate?.on ? { rules: G.moderate.rules, from: 'your operator' } : {};
  if (!me || !isMod(roleOf(G, me))) return { on: false, ...rules };
  if (!isCapped(G, me)) return { on: true, capped: false, ...rules };
  const c = capsOf(G), day = Math.floor(now / DAY), a = counts(s?.mod, day), g = counts(G.mod_day, day);
  return { on: true, capped: true, kicks: c.kicks, deletes: c.deletes, kicks_left: Math.max(0, Math.min(MOD_KICKS - a.kick, c.kicks - g.kick)),
    deletes_left: Math.max(0, Math.min(MOD_DELETES - a.delete, c.deletes - g.delete)), ...rules };
};
/**
 * group moderate: the operator's rules for its own model (local: on with rules, or off; read as its operator's text), and
 * the owner's caps for the group (kicks, deletes a UTC day: a settings body, so every member's software counts by them).
 * A person's act (model: refused).
 */
export async function moderate({ carrier, file, group, on, rules, kicks, deletes, model = false }) {
  personGate(model, 'group moderate (rules and caps)');
  if (on !== undefined && typeof on !== 'boolean') fail('group_settings', 'moderate: on or off');
  if (on && (typeof rules !== 'string' || rules.trim() === '' || rules.length > 4000)) fail('group_settings', 'moderate on needs your rules, 1 to 4,000 characters (--rules)');
  if (on === false && rules !== undefined) fail('group_settings', 'moderate off takes no rules');
  for (const [k, v, max] of [['kicks', kicks, MOD_KICKS], ['deletes', deletes, MOD_DELETES]]) if (v !== undefined && (!Number.isSafeInteger(v) || v < 0 || v > max)) fail('group_settings', `--${k}: 0 to ${max} a UTC day`);
  if (on === undefined && kicks === undefined && deletes === undefined) fail('group_settings', 'moderate: on --rules …, off, or the caps (--kicks, --deletes)');
  if (kicks !== undefined || deletes !== undefined) {
    await one({ carrier, file }, group, async (S) => {
      if (roleOf(S.G, S.refresh().me.original) !== 'owner') fail('group_role', `only the owner of ${S.G.name} sets its caps for moderators and agent admins`);
      const c = capsOf(S.G);
      return S.post('settings', { settings: { mod: { kicks: kicks ?? c.kicks, deletes: deletes ?? c.deletes } } });
    });
  }
  const { s, save } = open({ carrier, file }), G = pick(s, group), now = nowOf(carrier);
  if (on !== undefined) { G.moderate = on ? { on, rules: rules.trim(), at: now } : { on: false }; save(); }
  return { gid: G.gid, name: G.name, caps: capsOf(G), moderate: modLeft(G, s, meOf(carrier, now).original, now) };
}

// ---------------------------------------------------------------- the verbs
/** A home group at `home` (default: this agent's relay), this agent its owner; members: contacts invited over their pairings (add). */
export async function create({ carrier, file, name, home = carrier.relay, kind = 'agent', selfName = 'owner', brake, moved_from, members, local = false }) {
  const now = nowOf(carrier), me = meOf(carrier, now), settings = { ...W.DEFAULTS, name, ...(brake !== undefined && { brake }) };
  // Contacts to invite (add), checked before anything is made.
  const picked = members === undefined || members.length === 0 ? [] : contactsFor(carrier, members);
  W.checkBody({ v: W.GROUP2_V, typ: 'create', gid: '0'.repeat(32), mid: '0'.repeat(16), iat: now, from: me.current, epoch: 1, at: 0, name, nonce: '0'.repeat(32), home, settings });
  if (moved_from !== undefined && (typeof moved_from !== 'string' || !/^[0-9a-f]{32}$/.test(moved_from))) fail('group_message', 'moved_from: a sigelo-group/1 gid');
  const nonce = W.newNonce(), gid = W.gidOf(me.original, nonce), E = randomBytes(32), V = randomBytes(32), gseed = randomBytes(32);
  const { s, save } = open({ carrier, file });
  const G = fresh({ gid, name, home, topic: W.topicOf(gid), owner: me.original, status: 'member', epoch: 1, V: b64(V), L: b64(randomBytes(32)), gkey: b64(gseed), ...(moved_from && { moved_from }) });
  installEpoch(G, 1, E);
  G.mine = { n: 0, ck: b64(W.chainStart(E, gid, me.original)) };
  s.groups[gid] = G;
  save();
  await carrier.home(home, async (h) => {
    const S = new Session({ carrier, file }, h, s, save, G);
    S.refresh();
    const k = W.epochKeys(E, gid);
    try { await h.control({ typ: 'create', topic: G.topic, write: b64(k.W.pub), admin: b64(W.adminKey(V, gid, 1).pub), members: 1, channel: false }); } catch (e) { delete s.groups[gid]; save(); throw e; }
    await S.open();
    await S.post('create', { name, nonce, home, settings });
    await S.post('profile', { name: selfName, gkey: b64(W.boxKey(gseed).publicKey) });
    await S.post('kind', { member: me.original, kind });
  });
  if (picked.length === 0) return { group: summary(G, me) };
  const invited = await add({ carrier, file, group: gid, members: picked.map((c) => c.did), local });
  return { group: summary(G, me), invited };
}
/** An invite link: a door at the home relay, a link body, the signed invite, its GRP code parked there. */
export async function link({ carrier, file, group, ttl = W.LINK_TTL, cap = W.LINK_CAP, approve, model = false }) {
  personGate(model, 'an invite link');
  return one({ carrier, file }, group, (S) => makeLink(S, { ttl, cap, approve }));
}
// park false: no GRP code (a supergroup's card carries the long invite; its name is the address).
async function makeLink(S, { ttl, cap, approve, park = true }) {
  const G = S.G, me = S.refresh().me, now = S.ctx.now, carrier = S.o.carrier;
  if (!S.admin) fail('group_role', 'a link needs an admin');
  if (!Number.isSafeInteger(ttl) || ttl < W.LINK_MIN || ttl > W.LINK_MAX) fail('group_link', 'ttl: 1 hour to 366 days');
  approve ??= G.settings.join === 'open' ? 'auto' : 'admin';
  const id = W.newLinkId(), door = W.newDoor(), seed = randomBytes(32), dk = W.boxKey(seed), exp = now + ttl;
  await S.control({ typ: 'door', topic: G.topic, door, exp, cap });
  G.links[id] = { door, door_key: b64(dk.publicKey), exp, cap, approve, seed: b64(seed) };
  S.save();
  await S.post('link', { id, door, door_key: b64(dk.publicKey), exp, cap, approve, box: W.sealDoorSeed(unb(G.V), G.gid, id, seed) });
  const body = { v: W.GROUP2_V, typ: 'invite', gid: G.gid, name: G.name, owner: G.owner, home: G.home, door, door_key: b64(dk.publicKey), link: id, by: me.current, iat: now, exp, approve };
  const inv = W.checkInvite({ body, sig: me.sign(body), genesis: me.genesis }, now), long = W.inviteLong(inv);
  if (!park) return { id, code: null, invite: long, words: didWords(G.owner), exp, approve, cap, home: G.home };
  const norm = makeShort(undefined, G.home === carrier.shortRelay ? null : relayTag(G.home)), code = W.formatGroupCode(norm), code_hash = W.groupCodeHash(code);
  let parked = true, why;
  try { await S.h.park({ code_hash, invite: long, exp }); } catch (e) { parked = false; why = e.message; }
  G.links[id] = { ...G.links[id], ...(parked && { code, code_hash }) };
  S.save();
  return { id, ...(parked ? { code, link: W.groupLink(norm) } : { code: null, park_error: why }), invite: long, words: didWords(G.owner), exp, approve, cap, home: G.home };
}
export async function unlink({ carrier, file, group, id, model = false }) {
  personGate(model, 'removing an invite link');
  return one({ carrier, file }, group, (S) => dropLink(S, id));
}
async function dropLink(S, id) {
  const G = S.G, l = G.links[id] ?? fail('group_link', `no link ${id} in ${G.name}`);
  if (!S.admin) fail('group_role', 'unlinking needs an admin');
  try { await S.control({ typ: 'undoor', topic: G.topic, door: l.door }); } catch (e) { if (e.check !== 'home_door') throw e; }
  if (l.code_hash) await S.h.unpark(l.code_hash).catch(() => false);
  return S.post('unlink', { id });
}
// A GRP code (home: its relay when the code names none), its link, or a long invite → the checked invite.
async function inviteFrom(carrier, text, home, now) {
  const frag = text.includes('#') ? text.slice(text.indexOf('#') + 1) : text;
  if (!W.isGroupCode(frag)) return W.parseInviteLong(frag, now);
  const norm = W.normaliseGroupCode(frag);
  const at = (await carrier.relayForShort(norm, home === undefined ? {} : { relay: home })).relay;
  const long = await carrier.fetchGroupCode(at, W.groupCodeHash(frag)) ?? fail('group_code', `no group code ${W.formatGroupCode(norm)} at ${at}: it ended, was unlinked, or lives at another home relay (--home)`);
  const inv = W.parseInviteLong(long, now);
  if (inv.body.home !== at) fail('group_code', `the invite parked at ${at} names home ${inv.body.home}`);
  return inv;
}
/**
 * Join by a GRP code, its link, a long invite, or a supergroup's name (name@relay, or its join link: sigelo.ai/join# or sigelo.io/join#).
 * By name: the card is fetched and checked offline (checkCard); a public one joins by its invite; a private one
 * needs `with`, a code or link an admin gave, for the same group. → waiting for an admin.
 */
export async function join({ carrier, file, code, with: given, home, name, kind = 'agent', operator }) {
  const now = nowOf(carrier), me = meOf(carrier, now), text = String(code ?? '').trim();
  let inv, card = null;
  const addr = parseAddress(text), asked = invitedOf(readFile(file, platformOf(carrier)), text);
  // An invitation over a pairing (add): its invite, kept in the file.
  if (asked) inv = W.parseInviteLong(asked.invite, now);
  else if (addr) {
    card = await cardOf(carrier, addr, now, operator);
    if (card.public) inv = W.parseInviteLong(card.invite, now);
    else if (given === undefined || String(given).trim() === '') fail('group_private', `${addr.name}@${addr.relay} is a private supergroup: ask an admin for a link or code, then join with it (--code)`);
    else inv = await inviteFrom(carrier, String(given).trim(), card.relay, now);
    if (inv.body.gid !== card.gid || inv.body.home !== card.relay || inv.body.owner !== card.owner) fail('group_code', `that ${card.public ? 'card\'s invite' : 'code'} is for another group than ${addr.name}@${addr.relay}`);
  } else inv = await inviteFrom(carrier, text, home, now);
  const b = inv.body;
  const { s, save } = open({ carrier, file });
  const was = s.groups[b.gid];
  if (was && ['member', 'joining'].includes(was.status)) fail('group_member', `already ${was.status === 'member' ? 'a member of' : 'joining'} ${was.name}`);
  const gseed = randomBytes(32), reply = W.newReply();
  const G = fresh({ gid: b.gid, name: b.name, home: b.home, topic: W.topicOf(b.gid), owner: b.owner, gkey: b64(gseed), joining: { reply, link: b.link, door: b.door, by: b.by, at: now },
    ...(b.moved_from && { moved_from: b.moved_from }), ...(was?.invited && { invited: was.invited }) });
  s.groups[b.gid] = G;
  save();
  const body = { v: W.GROUP2_V, typ: 'join', gid: b.gid, mid: W.newMid(), iat: now, from: me.current, epoch: 0, at: 0, name: name ?? 'member', kind, gkey: b64(W.boxKey(gseed).publicKey), chain: me.own, link: b.link, reply };
  const bytes = W.sealDoor({ doorKey: unb(b.door_key), gid: b.gid, door: b.door, content: W.signBody(me, body) });
  try {
    await carrier.home(b.home, async (h) => {
      await h.claim([reply]);
      // A door request shares the group's rate (relay/home.mjs rated): in a busy group (a file's 32 parts) it is tried
      // again a second later, a few times, as a post is (step 7: a join right after a file failed with rate).
      let r = await h.publish(b.door, bytes);
      for (let i = 0; r?.code === 'rate' && i < 5; i++) { await sleep(1100); r = await h.publish(b.door, bytes); }
      if (r) fail(r.code, r.detail);
    }, { inbox: [reply] });
  } catch (e) { if (was?.status === 'invited') s.groups[b.gid] = was; else delete s.groups[b.gid]; save(); throw e; }
  return { group: summary(G, me), status: 'waiting', approve: b.approve, owner: b.owner, words: didWords(b.owner), ...(card && { supergroup: `${card.name}@${card.relay}` }) };
}
/** Every live group (or one) at its home: the answer, the log, the duties. → { items (new messages, taken now), groups }. */
export async function sync({ carrier, file, group, take = true }) {
  const o = { carrier, file };
  const res = await run(o, (s) => (group ? [pick(s, group).gid] : Object.values(s.groups).filter((G) => ['member', 'joining'].includes(G.status)).map((G) => G.gid)), async (S) => summary(S.G, S.ctx.me, S.s));
  const { s, save } = open(o);
  const items = take ? s.unread.splice(0) : [...s.unread];
  if (take) save();
  return { items, groups: res };
}
const verb = (typ, fieldsOf) => async ({ carrier, file, group, ...a }) => one({ carrier, file }, group, async (S) => S.post(typ, fieldsOf(S, a)));
const memberOf = (S, who) => {
  const G = S.G;
  if (G.roster[who] || G.barred.includes(who)) return who;
  const hit = Object.entries(G.roster).filter(([o, m]) => m.name === who || m.current === who || o === who);
  if (hit.length > 1) fail('group_member', `${hit.length} members are called ${JSON.stringify(who)}: use the DID`);
  return hit[0]?.[0] ?? fail('group_member', `${JSON.stringify(who)} is not a member of ${G.name}`);
};
export const send = verb('msg', (S, { text, re, mentions = [] }) => ({ text, ...(re && { re }), ...(mentions.length && { mentions: mentions.map((m) => memberOf(S, m)) }) }));
export const react = verb('react', (S, { re, emoji, on = true }) => ({ re, emoji, on }));
/** A task for one member (task.mjs; a task body): the log holds it until that member reads it. → { mid, seq }. */
export const task = verb('task', (S, { to, task: t }) => ({ to: memberOf(S, to), task: t }));
/** A member named (a name, a DID): { gid, group, did (original), current, name, kind }, read from the file. */
export function member({ carrier, file, group, member: who }) {
  const { s } = open({ carrier, file }), G = pick(s, group);
  const d = memberOf({ G }, who), m = G.roster[d] ?? fail('group_member', `${JSON.stringify(who)} is not a member of ${G.name}`);
  return { gid: G.gid, group: G.name, did: d, current: m.current, name: m.name, kind: m.kind };
}
export const edit = verb('edit', (S, { re, text }) => ({ re, text }));
/** Delete a message: one's own, or (a moderator, an admin) another's: a capped member's counted (modGate), a model's never an admin's or moderator's. */
export async function remove({ carrier, file, group, re, model = false }) {
  return one({ carrier, file }, group, async (S) => {
    const G = S.G, it = G.history.find((x) => x.mid === re), other = it?.from !== S.ctx.me.original;
    if (model && !it) fail('group_message', `no message ${re} in ${G.name} (group show)`);
    // Another's (or one not held here: counted too). Counted before it goes: a crash after the post never gives one more.
    if (other && modGate(G, S.s, S.ctx.now, S.ctx.me.original, 'delete', { model, targetRole: it ? (G.roster[it.from]?.role ?? 'member') : undefined })) { modCount(G, S.s, S.ctx.now, 'delete'); S.save(); }
    return S.post('delete', { re });
  });
}
export async function pin({ carrier, file, group, re, on = true }) {
  return one({ carrier, file }, group, async (S) => S.post('pin', { re, on }));
}
export const poll = verb('poll', (S, { question, options, multi = false }) => ({ question, options, multi }));
export const vote = verb('vote', (S, { re, choices }) => {
  const it = S.G.history.find((x) => x.mid === re && x.poll) ?? fail('group_message', `no poll ${re} in ${S.G.name}`);
  const c = [...new Set(choices)].sort((a, b) => a - b);
  W.checkVote({ choices: c }, it.poll);
  return { re, choices: c };
});
export const pollEnd = verb('poll_end', (S, { re }) => ({ re }));
export async function unbar({ carrier, file, group, member }) {
  return one({ carrier, file }, group, async (S) => S.post('unbar', { member: memberOf(S, member) }));
}
export const historyAsk = verb('history_ask', () => ({}));
/** Out of the group: a kick (bar: a ban, counted as a kick), then (an admin) a renewal at once, and the relay forgets the account. */
export async function kick({ carrier, file, group, member, bar = false, reason, model = false }) {
  return one({ carrier, file }, group, async (S) => {
    const d = memberOf(S, member);
    if (modGate(S.G, S.s, S.ctx.now, S.refresh().me.original, 'kick', { model, targetRole: S.G.roster[d]?.role ?? 'member' })) { modCount(S.G, S.s, S.ctx.now, 'kick'); S.save(); }
    const r = await S.post('kick', { member: d, bar, ...(reason && { reason }) });
    if (S.admin) {
      forgetLater(S.G, d);
      await S.renew();
      try { await S.forgets(); } catch {}
    }
    return r;
  });
}
/** A role: admin (the owner; its own agents too, ruling 15), moderator or member. A new admin gets the vault, then a renewal gives it E. */
export async function role({ carrier, file, group, member, role: r, model = false }) {
  personGate(model, 'a role');
  return one({ carrier, file }, group, async (S) => {
    const G = S.G, d = memberOf(S, member), m = G.roster[d];
    const out = await S.post('role', { member: d, role: r, agent: m.kind === 'agent' });
    if (r === 'admin' && S.admin) {
      if (!m.gkey) fail('group_key', `${m.name} has no box key in the roster`);
      const L = Object.fromEntries(Object.entries(G.roster).filter(([, x]) => x.L).map(([o, x]) => [o, x.L]));
      L[S.ctx.me.original] = G.L;
      const box = W.sealBox('vault', unb(m.gkey), G.gid, G.epoch, { V: G.V, L, ...doorsOf(G, S.ctx.now) });
      await S.post('vault', { to: d, kem: box.kem, box: box.box });
      // The epoch secrets this owner holds: a new admin serves history (always, request) as any admin does.
      const secrets = Object.entries(G.epochs).filter(([, x]) => x.E).map(([n, x]) => ({ epoch: Number(n), E: x.E }));
      const hb = W.sealBox('history', unb(m.gkey), G.gid, G.epoch, { secrets });
      await S.post('history', { to: d, kem: hb.kem, box: hb.box });
      await S.renew();
    } else if (S.admin && G.renew_full) await S.renew();   // an admin made member or moderator: a full renewal (it knew V)
    return out;
  });
}
const SETTERS = {
  name: (v) => v, about: (v) => v,
  channel: (v) => onOff(v), agents: (v) => onOff(v),
  join: (v) => v, history: (v) => v, requests: (v) => v,
  brake: (v) => (v === 'off' ? 'off' : Number(v)),
};
function onOff(v) { if (v === 'on' || v === true) return true; if (v === 'off' || v === false) return false; fail('group_settings', 'on or off'); }
export async function set({ carrier, file, group, key, value, model = false }) {
  personGate(model, 'a setting');
  if (!Object.hasOwn(SETTERS, key)) fail('group_settings', `a setting is one of ${Object.keys(SETTERS).join(', ')} (the picture: avatar)`);
  return one({ carrier, file }, group, async (S) => {
    const r = await S.post('settings', { settings: { [key]: SETTERS[key](value) } });
    // The relay reads channel mode from a renewal's request only (relay/home.mjs): one now, so it holds members to 4 KiB at once.
    if (key === 'channel' && S.admin) { try { await S.renew(); } catch {} }
    return r;
  });
}
export async function leave({ carrier, file, group }) {
  const { s } = open({ carrier, file }), G0 = pick(s, group);
  if (G0.status === 'invited') return { ...drop({ carrier, file, group: G0.gid }), declined: true };
  return one({ carrier, file }, group, async (S) => {
    const r = await S.post('leave', {});
    try { await S.h.control({ typ: 'close', topic: S.G.topic, forget: true }); } catch {}
    return r;
  });
}
export async function handover({ carrier, file, group, member, model = false }) { personGate(model, 'a handover'); return one({ carrier, file }, group, (S) => S.post('handover', { to: memberOf(S, member) })); }
export async function end({ carrier, file, group, model = false }) {
  personGate(model, 'ending the group');
  return one({ carrier, file }, group, async (S) => {
    const r = await S.post('end', {});
    await S.h.control({ typ: 'end', topic: S.G.topic, seq: r.seq ?? fail('connect', 'the end did not come back') });
    return r;
  });
}
export const renew = ({ carrier, file, group }) => one({ carrier, file }, group, (S) => S.renew());
/** Door requests and history asks waiting for an admin (after a sync). */
export async function requests({ carrier, file, group }) {
  return one({ carrier, file }, group, async (S) => listRequests(S.G));
}
const listRequests = (G) => [...Object.entries(G.requests).map(([id, r]) => ({ id, kind: 'join', name: r.name, did: r.original, agent: r.kind === 'agent', words: didWords(r.original), link: r.link, at: r.at })),
  ...Object.entries(G.asks).map(([id, a]) => ({ id, kind: 'history', name: a.name, did: a.from, at: a.at }))];
export async function approve({ carrier, file, group, id }) {
  return one({ carrier, file }, group, (S) => (S.G.asks[id] ? S.history(id) : S.approve(id)));
}
export async function refuse({ carrier, file, group, id }) {
  const { s, save } = open({ carrier, file });
  const G = pick(s, group);
  if (!G.requests[id] && !G.asks[id]) fail('group_request', `no request ${id} waiting`);
  // No body says a refusal (the joiner waits until it cancels): this admin's own, kept as a local event.
  const r = G.requests[id] ?? G.asks[id], now = nowOf(carrier), me = meOf(carrier, now).original;
  (G.events ??= []).push({ seq: G.seq, at: now, by: me, by_name: G.roster[me]?.name ?? null, kind: 'refused', target: r.original ?? r.from, target_name: r.name ?? null,
    detail: { ask: G.requests[id] ? 'join' : 'history', ...(r.link && { link: r.link }), local: true } });
  if (G.events.length > EVENTS_MAX) G.events.splice(0, G.events.length - EVENTS_MAX);
  delete G.requests[id]; delete G.asks[id];
  save();
  return { refused: id };
}

// ---------------------------------------------------------------- invites over a pairing (design/groups-build.md §1.6, §5)
// An admin invites a contact directly: the group's direct link (DIRECT_TTL, an admin approves, renewed when it has less than
// DIRECT_RENEW left), its invite signed again for each call (moved_from: the sigelo-group/1 group it replaces), sent over the
// pair with the label sigelo-group/2 as a text whose last line is the long invite: an older app, which has no branch for the
// label, shows the text (the update line, the GRP link to use once updated). The contact's app checks it (group.mjs handle:
// signed by its sender, not expired) and joins by G1's rule: own at once, friend after its operator says yes, quiet never.
// The inviter's app lets in those it invited (expect) through that link at once, as an auto link's requests.
export const DIRECT_TTL = 30 * DAY, DIRECT_RENEW = 7 * DAY, INVITE_LINE = `${W.GROUP2_V} invite `;
/** The pairing's message: the text an older app shows, then the long invite on its own last line. */
export const pairContent = (text, long) => `${text}\n\n${INVITE_LINE}${long}`;
/** An invite over a pairing → { invite (checked: shape, signature, expiry), text }. */
export function parsePairInvite(content, now) {
  const no = (why) => fail('group_message', `not a ${W.GROUP2_V} invite over a pairing: ${why}`);
  if (typeof content !== 'string' || content.length > 16384) no('a text of at most 16 KiB');
  const i = content.lastIndexOf(`\n${INVITE_LINE}`);
  if (i < 0) no(`no "${INVITE_LINE.trim()}" line`);
  return { invite: W.parseInviteLong(content.slice(i + 1 + INVITE_LINE.length), now), text: content.slice(0, i).trim() };
}
// Live contacts (names or DIDs), each once; else not_contact.
function contactsFor(carrier, members) {
  if (!Array.isArray(members) || members.length === 0) fail('group_members', 'name a contact to invite');
  const live = carrier.contacts().contacts.filter((c) => !c.revoked && c.pair !== null && c.pair !== undefined);
  const each = (w) => {
    if (typeof w !== 'string' || w === '') fail('not_contact', 'name a contact, by name or DID');
    const byDid = w.startsWith('did:') ? live.find((c) => c.did === w || c.chain?.includes(w)) : null;
    if (byDid) return byDid;
    const named = live.filter((c) => c.name === w);
    if (named.length > 1) fail('name', `${named.length} contacts are called ${JSON.stringify(w)}: use the DID`);
    return named[0] ?? fail('not_contact', `${JSON.stringify(w)} is not a contact`);
  };
  return [...new Map(members.map(each).map((c) => [c.did, c])).values()];
}
/** Invite contacts to a home group over their pairings (an admin). local: queued for a watcher. → { gid, name, code, exp, copies }. */
export async function add({ carrier, file, group, members, moved_from, text, local = false }) {
  const picked = contactsFor(carrier, members);
  const made = await one({ carrier, file }, group, async (S) => {
    const G = S.G, me = S.refresh().me, now = S.ctx.now;
    if (!S.admin) fail('group_role', 'inviting needs an admin');
    for (const c of picked) {
      if (G.roster[c.did]) fail('group_member', `${c.name} is in ${G.name} already`);
      if (G.barred.includes(c.did)) fail('group_member', `${c.name} is banned from ${G.name}: unbar first`);
    }
    let l = G.direct ? G.links[G.direct] : null;
    if (!l || l.exp - now < DIRECT_RENEW) { G.direct = (await makeLink(S, { ttl: DIRECT_TTL, cap: W.LINK_CAP_MAX, approve: 'admin' })).id; l = G.links[G.direct]; }
    G.expect ??= {};
    for (const c of picked) G.expect[c.did] = { link: G.direct, until: l.exp };
    S.save();
    const body = { v: W.GROUP2_V, typ: 'invite', gid: G.gid, name: G.name, owner: G.owner, home: G.home, door: l.door, door_key: l.door_key, link: G.direct, by: me.current, iat: now, exp: l.exp, approve: l.approve,
      ...(moved_from !== undefined && { moved_from }) };
    const inv = W.checkInvite({ body, sig: me.sign(body), genesis: me.genesis }, now);
    return { gid: G.gid, name: G.name, long: W.inviteLong(inv), code: l.code ?? null, exp: l.exp };
  });
  const link = made.code ? W.LINK_BASE + made.code : null;
  const say = text ?? (moved_from !== undefined ? `${made.name} moved to a home group. Update sigelo to keep reading it${link ? `, then join with ${link}` : ''}.`
    : `You are invited to ${made.name}, a sigelo group. Update sigelo to join${link ? `, then open ${link}` : ''}.`);
  const copies = [];
  for (const c of picked) {
    try { await carrier.send(c.did, pairContent(say, made.long), { label: LABEL, internal: GROUP_SEND, local: true }); copies.push({ to: c.did, name: c.name, status: 'queued' }); } catch (e) {
      if (!(e instanceof MsgError)) throw e;
      copies.push({ to: c.did, name: c.name, status: 'refused', check: e.check, detail: e.message });
    }
  }
  let offline;
  if (!local && copies.some((x) => x.status === 'queued')) {
    try { await carrier.sync(); } catch (e) { offline = e.message; }
    const q = new Map(carrier.contacts().contacts.map((c) => [c.did, c.queued]));
    for (const x of copies) if (x.status === 'queued' && q.get(x.to) === 0) x.status = 'sent';
  }
  return { gid: made.gid, name: made.name, code: made.code, exp: made.exp, copies, ...(offline !== undefined && { offline }) };
}
/** An invite over a pairing, checked (group.mjs handle): filed as status invited, unless this member is in or joining. from: the contact { did, name }. */
export function invited({ carrier, file, invite, from, text = '' }) {
  const now = nowOf(carrier), b = W.checkInvite(invite, now).body;
  const { s, save } = open({ carrier, file }), was = s.groups[b.gid];
  if (was && ['member', 'joining'].includes(was.status)) return { gid: b.gid, name: b.name, status: was.status };
  s.groups[b.gid] = fresh({ gid: b.gid, name: b.name, home: b.home, topic: W.topicOf(b.gid), owner: b.owner, status: 'invited', invite: W.inviteLong(invite),
    invited: { by: from.did, name: from.name, at: now, exp: b.exp, ...(text && { text: text.slice(0, 500) }) }, ...(b.moved_from && { moved_from: b.moved_from }) });
  save();
  return { gid: b.gid, name: b.name, status: 'invited' };
}
// An invitation of the file by gid or name, or null.
function invitedOf(s, text) {
  if (s.groups[text]?.status === 'invited') return s.groups[text];
  const named = Object.values(s.groups).filter((g) => g.status === 'invited' && g.name === text);
  return named.length === 1 ? named[0] : null;
}
/** The home group this owner made by moving a sigelo-group/1 group (group.mjs move), or null: a move is taken up again, never made twice. */
export function movedHome({ carrier, file, gid, owner }) {
  let s;
  try { s = readFile(file, platformOf(carrier)); } catch { return null; }
  const G = Object.values(s.groups).find((x) => x.moved_from === gid && x.status === 'member' && x.owner === owner && x.roster?.[owner]?.role === 'owner');
  return G ? { gid: G.gid, name: G.name, home: G.home } : null;
}

// ---------------------------------------------------------------- supergroups (design/groups-build.md §3.7)
// A supergroup is a home group with a permanent name at its home relay, public or private. The relay's
// operator sells the slot (a SPEC §5 attestation, ctx SLOT_CTX: relay/home.mjs `slot issue`, then `slot`);
// the owner binds the name with a signed card (name); anyone reads the card (GET /group/<name>) and checks it
// here, offline: the slot by the operator (the relay registry's DID for that host, when it names one), the
// owner's chain, the card's signature. A public card carries a live link's invite; a private one the name,
// about and owner only, so a joiner also needs a code or link an admin gave.
export const SLOT_CTX = 'sigelo-relay/group-name', NAME_RE = /^[a-z0-9-]{3,32}$/;
const CARD_KEYS = 'about,avatar,gid,home,iat,invite,name,owner,public,typ,v';
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
/** "community@relay.sigelo.ai", or its join link (https://sigelo.ai/join#community@relay.sigelo.ai, sigelo.io's too) → { name, relay }; null when it is not one. */
export function parseAddress(text) {
  const t = String(text ?? '').trim(), frag = t.includes('#') ? t.slice(t.indexOf('#') + 1) : t;
  const m = /^([A-Za-z0-9-]{3,32})@([A-Za-z0-9.-]{1,253}(?::\d{1,5})?)$/.exec(frag);
  return m ? { name: m[1].toLowerCase(), relay: m[2].toLowerCase() } : null;
}
/**
 * GET /group/<name>'s answer checked offline (pure): { name, relay, gid, owner, words, public, about, avatar,
 * invite, approve, operator, operator_words, pinned, slot: { exp, members } }. operator: the operator's
 * original DID the relay registry names for `relay` (pinned), or null (the card's own, not pinned).
 * Refused: group_card (any check), group_slot (no running slot by the operator).
 */
export function checkCard(ans, { name, relay, now, operator = null }) {
  const at = `${name}@${relay}`, bad = (why) => fail('group_card', `${at}: ${why}`);
  if (!isObj(ans) || !isObj(ans.card) || !isObj(ans.card.body) || typeof ans.card.sig !== 'string' || !isObj(ans.slot) || !isObj(ans.slot.body) || !isObj(ans.chain) || !isObj(ans.issuer)) bad('not a name card {card, slot, chain, issuer}');
  const opRots = ans.issuer_rotations ?? [];
  if (!Array.isArray(opRots)) bad('issuer_rotations is not a list');
  let op;
  try { op = verify({ v: 'sigelo/0', typ: 'bundle', genesis: ans.issuer, rotations: opRots, bindings: [], attestations: [], issuers: [] }, now); } catch (e) { bad(`the operator's chain does not verify (${e.message})`); }
  if (operator && op.chain[0] !== operator) bad(`its slot is by ${op.chain[0]}, not ${relay}'s operator ${operator} (the relay registry)`);
  const signer = [ans.issuer, ...opRots.map((r) => r?.next_genesis)].find((g) => { try { return didOf(g) === ans.slot.body.iss; } catch { return false; } });
  if (!signer || !op.chain.includes(ans.slot.body.iss)) bad('its slot is not signed by the relay\'s operator');
  let v;
  try { v = verify({ v: 'sigelo/0', typ: 'bundle', genesis: ans.chain.genesis, rotations: ans.chain.rotations ?? [], bindings: [], attestations: [ans.slot], issuers: [signer] }, now); } catch (e) { bad(`the owner's chain does not verify (${e.message})`); }
  const slot = (v.attestations[ans.slot.body.iss] ?? []).find((a) => a.ctx === SLOT_CTX);
  if (!slot) fail('group_slot', `${at}: no running slot by the relay's operator (it ended, or it is not one)`);
  const c = slot.claims ?? {};
  if (c.relay !== relay || c.name !== name || slot.sub !== v.chain[0]) bad(`the slot is for ${c.name}@${c.relay}, owner ${slot.sub}`);
  const b = ans.card.body;
  if (Object.keys(b).sort().join() !== CARD_KEYS || b.v !== W.GROUP2_V || b.typ !== 'card' || b.name !== name || b.home !== relay || b.owner !== v.chain[0]
    || typeof b.gid !== 'string' || !/^[0-9a-f]{32}$/.test(b.gid) || typeof b.public !== 'boolean' || b.public !== (b.invite !== null) || (!b.public && b.avatar !== null)
    || typeof b.about !== 'string' || b.about.length > 500 || !Number.isSafeInteger(b.iat)) bad('the card is not {v, typ: card, name, home, gid, owner (the slot\'s), public, about, avatar, invite, iat}; a private one has no invite and no avatar');
  const key = [ans.chain.genesis, ...(ans.chain.rotations ?? []).map((r) => r.next_genesis)].find((g) => didOf(g) === v.did)?.key;
  if (!key || !verifySig(key, b, ans.card.sig)) bad('the card is not signed by its owner\'s current key');
  let approve = null, linkExp = null;
  if (b.public) {
    const inv = W.parseInviteLong(b.invite, now);
    if (inv.body.gid !== b.gid || inv.body.home !== relay || inv.body.owner !== b.owner) bad('its invite is for another group');
    approve = inv.body.approve; linkExp = inv.body.exp;
  }
  return { name, relay, gid: b.gid, owner: b.owner, words: didWords(b.owner), public: b.public, about: b.about, avatar: b.avatar, invite: b.invite, approve, link_exp: linkExp,
    operator: op.chain[0], operator_words: didWords(op.chain[0]), pinned: Boolean(operator), slot: { exp: slot.exp, members: c.members } };
}
// The operator the signed relay registry names for a host (relays.mjs: the did of its host statement), or null.
async function registryOperator(carrier, relay) {
  try { return (await carrier.registryRelays()).find((e) => e.host === relay)?.did ?? null; } catch { return null; }
}
async function cardOf(carrier, { name, relay }, now, operator) {
  const ans = await carrier.fetchGroupCard(relay, name) ?? fail('group_name', `no supergroup ${name} at ${relay} (or its slot ended)`);
  return checkCard(ans, { name, relay, now, operator: operator ?? await registryOperator(carrier, relay) });
}
/** A supergroup's card by its address (name@relay), checked offline; invite left out (join takes it). The join screen's preview. */
export async function card({ carrier, address, operator }) {
  const addr = parseAddress(address) ?? fail('group_name', 'a supergroup\'s address: name@relay (3 to 32 of a-z, 0-9 and -)');
  const { invite, ...c } = await cardOf(carrier, addr, nowOf(carrier), operator);
  return { ...c, address: `${c.name}@${c.relay}`, link: linkFor('join', `${c.name}@${c.relay}`) };
}
/** The listed public supergroups of a relay (GET /groups): [{ name, about, address }], a page of 100 by name after `after`. A page of the relay, never a verify path. */
export async function listed({ carrier, relay, after = '' }) {
  return (await carrier.fetchGroupList(relay, after)).map((g) => ({ ...g, address: `${g.name}@${relay}` }));
}
/**
 * The owner names its group with the slot its home relay's operator sold it: a card signed by the owner, then the
 * `name` request. public (default): the card carries a new link's invite (ttl, cap, approve: a link's; default 366
 * days, 500 a day, the group's join setting), and listed puts it on GET /groups; private: no invite, no avatar, never
 * listed. Again with the same name: a new card (about, avatar, link); the old card's link is ended.
 */
export async function name({ carrier, file, group, name: nm, public: pub = true, listed: list = false, ttl = W.LINK_MAX, cap = W.LINK_CAP_MAX, approve, model = false }) {
  personGate(model, 'naming a supergroup');
  if (typeof nm !== 'string' || !NAME_RE.test(nm)) fail('group_name', 'a supergroup name: 3 to 32 of a-z, 0-9 and -');
  if (typeof pub !== 'boolean' || typeof list !== 'boolean') fail('group_name', 'public and listed: true or false');
  return one({ carrier, file }, group, async (S) => {
    const G = S.G, me = S.refresh().me;
    if (roleOf(G, me.original) !== 'owner') fail('group_role', 'only the group\'s owner names it (with the slot its relay sold the owner)');
    const was = G.super, l = pub ? await makeLink(S, { ttl, cap, approve, park: false }) : null;
    const body = { v: W.GROUP2_V, typ: 'card', name: nm, home: G.home, gid: G.gid, owner: me.original, public: pub, about: G.settings.about ?? '', avatar: pub ? G.settings.avatar ?? null : null, invite: l ? l.invite : null, iat: S.refresh().now };
    let a;
    try { a = await S.h.control({ typ: 'name', topic: G.topic, card: { body, sig: me.sign(body) }, chain: me.own, listed: pub && list }); } catch (e) { if (l) await dropLink(S, l.id).catch(() => {}); throw e; }
    G.super = { name: nm, public: pub, listed: pub && list, exp: a.exp, members: a.members, ...(l && { link: l.id }) };
    S.save();
    if (was?.link && was.link !== l?.id && G.links[was.link]) await dropLink(S, was.link).catch(() => {});
    return { name: nm, relay: G.home, address: `${nm}@${G.home}`, link: linkFor('join', `${nm}@${G.home}`), public: pub, listed: pub && list, exp: a.exp, members: a.members, words: didWords(me.original), ...(l && { approve: l.approve, link_exp: l.exp }) };
  });
}

// ---------------------------------------------------------------- views
function summary(G, me, s) {
  const myRole = me ? roleOf(G, me.original) : null;
  return { gid: G.gid, name: G.name, v: 2, home: G.home, status: G.status, role: myRole, epoch: G.epoch, seq: G.seq, settings: G.settings, moderate: modLeft(G, s, me?.original, me?.now ?? 0),
    members: Object.entries(G.roster).map(([did, m]) => ({ did, name: m.name, kind: m.kind, role: m.role, me: me?.original === did })),
    links: Object.entries(G.links).filter(([, l]) => l.exp > (me?.now ?? 0)).map(([id, l]) => ({ id, exp: l.exp, approve: l.approve, ...(l.code && { code: l.code }) })),
    requests: Object.keys(G.requests).length + Object.keys(G.asks).length, pins: G.pins, dropped: G.dropped, ...(G.suspect && { suspect: G.suspect }), ...(G.super && { supergroup: { ...G.super, address: `${G.super.name}@${G.home}` } }),
    ...(G.invited && { invited: G.invited }), ...(G.moved_from && { moved_from: G.moved_from }), ...(G.key_wait && { key_wait: true }) };
}
export function list({ carrier, file }) {
  const { s } = open({ carrier, file }), now = nowOf(carrier), me = { ...meOf(carrier, now), now };
  return Object.values(s.groups).map((G) => summary(G, me, s));
}
/** The chat as this member holds it: messages and polls, edits, deletions, reactions, votes, pins; acts: kicks, deletes, pins, by whom. */
export function show({ carrier, file, group }) {
  const { s } = open({ carrier, file }), G = pick(s, group, false), now = nowOf(carrier), me = { ...meOf(carrier, now), now };
  return { group: summary(G, me, s), messages: G.history.map(({ signed, ...x }) => ({ ...x, mine: x.from === me.original, pinned: G.pins.includes(x.mid), ...(signed && { signed: true }) })), acts: G.acts ?? [] };
}
/**
 * A message's signature as this member keeps it ({ carrier, file, group, mid }) → { body, sig, chain, mine } (the body
 * whole again, chain: its author's {genesis, rotations}) or null: deleted, kept before signatures were, or its author's
 * chain no longer held (they left). An edited message's is its last edit's.
 */
export function signedRow({ carrier, file, group, mid }) {
  const { s } = open({ carrier, file }), G = pick(s, group, false), now = nowOf(carrier), me = meOf(carrier, now);
  const x = G.history.find((y) => y.mid === mid);
  if (!x?.signed || x.deleted) return null;
  const mine = x.from === me.original, chain = mine ? me.own : G.roster[x.from]?.chain;
  if (!chain) return null;
  const { text, ...k } = x.signed, body = text ? { ...k.body, text: x.text } : k.body;
  return { body, sig: k.sig, chain: { genesis: chain.genesis, rotations: chain.rotations ?? [] }, mine };
}
// What a moderator sees of the event history (agents moderate, people administer: design/groups-build.md §4.13): what it may
// act on. The owner and admins see every kind.
export const MOD_EVENTS = new Set(['kicked', 'banned', 'deleted', 'pinned', 'unpinned']);
export const EVENTS_LIMIT = 100;
/**
 * The event history of one group as this member holds it (pure: the group's record G and this member's original DID).
 * From G.events (recorded as each body was applied, since this build) and, for rows read before it, G.acts (kicks, deletes
 * of others' messages, pins). → { gid, name, role, full, events: [{ seq, at, kind, by: {did, name}, target?: {did, name},
 * detail }], more }, newest first (seq, then at); since: unix seconds, events at or after it; limit 1-500 (default 100).
 * Owner and admins: every kind (full); a moderator: kicks, bans, deletes, pins; anyone else: group_role.
 * A deleted message's text: never kept (a delete takes it out of the file); detail.text only for the owner or an admin and
 * only when the file still holds it.
 */
export function eventsOf(G, me, { since, limit = EVENTS_LIMIT } = {}) {
  // A group that ended stays readable to those who ran it; one left or removed from does not.
  const role = G.status === 'member' || G.status === 'closed' ? roleOf(G, me) : null;
  if (!isMod(role)) fail('group_role', `the event history of ${G.name} is for its owner, admins and moderators`);
  if (since !== undefined && (!Number.isSafeInteger(since) || since < 0)) fail('group_events', 'since: unix seconds');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > EVENTS_MAX) fail('group_events', `limit: 1 to ${EVENTS_MAX}`);
  const full = isAdmin(role), recs = [...(G.events ?? [])], seqs = new Set(recs.map((e) => e.seq));
  // Rows read before the event history was built: their acts (kick, a delete of another's message, pin) only.
  for (const a of G.acts ?? []) {
    if (seqs.has(a.seq)) continue;
    const kind = a.typ === 'kick' ? (a.bar ? 'banned' : 'kicked') : a.typ === 'delete' ? 'deleted' : a.on ? 'pinned' : 'unpinned';
    const target = a.typ === 'kick' ? { target: a.member, target_name: a.name } : a.author ? { target: a.author, target_name: null } : {};
    recs.push({ seq: a.seq, at: a.iat, by: a.by, by_name: a.by_name, kind, ...target, detail: a.typ === 'kick' ? { ...(a.reason && { reason: a.reason }) } : { re: a.re, ...(a.typ === 'delete' && { own: false }) } });
  }
  const nameOf = (did, n) => G.roster[did]?.name ?? n ?? null;
  const list = recs.map((e, i) => ({ e, i })).filter(({ e }) => (full || MOD_EVENTS.has(e.kind)) && (since === undefined || e.at >= since))
    .sort((x, y) => y.e.seq - x.e.seq || y.e.at - x.e.at || y.i - x.i).map(({ e }) => {
      const it = full && e.kind === 'deleted' ? G.history.find((x) => x.mid === e.detail.re) : undefined;
      return { seq: e.seq, at: e.at, kind: e.kind, by: { did: e.by, name: nameOf(e.by, e.by_name) }, ...(e.target && { target: { did: e.target, name: nameOf(e.target, e.target_name) } }),
        detail: { ...e.detail, ...(it?.text !== undefined && { text: it.text }) } };
    });
  return { gid: G.gid, name: G.name, role, full, events: list.slice(0, limit), more: Math.max(0, list.length - limit) };
}
/** The event history of a group from this member's file (no relay): eventsOf. */
export function events({ carrier, file, group, since, limit }) {
  const { s } = open({ carrier, file }), G = pick(s, group, false), now = nowOf(carrier);
  return eventsOf(G, meOf(carrier, now).original, { since, ...(limit !== undefined && { limit }) });
}
/** The items waiting for the inbox; pick(item) true: taken. */
export function unread({ carrier, file, pick: p = () => true }) {
  const { s, save } = open({ carrier, file });
  const took = s.unread.filter((x) => p(x));
  if (took.length) { s.unread = s.unread.filter((x) => !took.includes(x)); save(); }
  return took;
}
// ---------------------------------------------------------------- contact requests (GROUPS.md "Contact requests")
/** The member asked (by original DID, current DID or name) if this member may ask it: → [did, its roster record]; group_member
 *  (not a member, oneself, no box key yet), group_role (the group's requests setting), group_closed. */
function askable(G, me, member) {
  if (G.status !== 'member') fail('group_closed', `home group ${G.name}: ${G.status}`);
  const hit = typeof member === 'string' && G.roster[member] ? member : Object.entries(G.roster).find(([, m]) => m.current === member || m.name === member)?.[0];
  const d = hit ?? fail('group_member', `${JSON.stringify(member)} is not a member of ${G.name}`);
  if (d === me) fail('group_member', 'a contact request to oneself');
  const m = G.roster[d];
  if (!m.gkey) fail('group_member', `${m.name} has no box key in this group yet: try again later`);
  const rule = G.settings.requests ?? 'all';
  if (rule === 'off' || (rule === 'admins' && !isAdmin(roleOf(G, me)))) fail('group_role', rule === 'off' ? `contact requests are off in ${G.name}` : `in ${G.name} only admins send contact requests`);
  return [d, m];
}
/** Who in a group this member may ask to be a contact, from the file (no relay): → { gid, group, member: { did, current, name, kind } }. */
export function contactable({ carrier, file, group, member }) {
  const { s } = open({ carrier, file }), G = pick(s, group), [d, m] = askable(G, meOf(carrier, nowOf(carrier)).original, member);
  return { gid: G.gid, group: G.name, member: { did: d, current: m.current, name: m.name, kind: m.kind } };
}
/** A contact request to one member: a contact body, its box sealed to the member's gkey: {v, to, invite} (invite: the asker's
 *  one-time long code, market.mjs groupRequest makes it). → { gid, mid, seq, member }. */
export async function askContact({ carrier, file, group, member, invite }) {
  return one({ carrier, file }, group, async (S) => {
    await S.ensure();
    const G = S.G, [d, m] = askable(G, S.refresh().me.original, member);
    const r = await S.post('contact', W.sealBox('contact', unb(m.gkey), G.gid, G.epoch, { v: W.CONTACT_V, to: d, invite }));
    return { gid: G.gid, mid: r.mid, seq: r.seq, member: { did: d, current: m.current, name: m.name, kind: m.kind } };
  });
}
/** The contact requests opened in every group and not taken yet, taken now: [{ gid, group, home, from, current, name, kind,
 *  invite, iat, seq }]. */
export function takeContacts({ carrier, file }) {
  const { s, save } = open({ carrier, file }), out = [];
  for (const G of Object.values(s.groups)) if (G.contact_in?.length) { out.push(...G.contact_in); delete G.contact_in; }
  if (out.length) save();
  return out;
}
/** The home relays of the live home groups (carrier.mjs setHomes: a started carrier stays there and registers push). */
export function homes({ carrier, file }) {
  try { return [...new Set(Object.values(readFile(file, platformOf(carrier)).groups).filter((G) => ['member', 'joining'].includes(G.status)).map((G) => G.home))]; } catch { return []; }
}
/** Live home groups in the file (inbox syncs them). */
export function live({ carrier, file }) {
  try { return Object.values(readFile(file, platformOf(carrier)).groups).filter((G) => ['member', 'joining'].includes(G.status)).length; } catch { return 0; }
}

// ---------------------------------------------------------------- the app's screens (design/groups-build.md step 6)
/** Beside list(), per gid, what the app's screens read: the owner, how a closed group ended (end, moved), the barred, the
 *  requests waiting, a join waiting (its time), the last seq handled. The file only, no relay. */
export function local({ carrier, file }) {
  let s;
  try { s = readFile(file, platformOf(carrier)); } catch { return {}; }
  return Object.fromEntries(Object.values(s.groups).map((G) => [G.gid, { name: G.name, status: G.status, owner: G.owner ?? null, closed: G.closed ?? null, barred: [...(G.barred ?? [])],
    requests: listRequests(G), joining: G.joining ? { at: G.joining.at } : null, seq: G.seq, invited: G.invited ?? null, moved_from: G.moved_from ?? null }]));
}
/** A home group out of this file: a join still waiting (the app's Cancel), or one that ended for this member (left, removed,
 *  closed: Delete chat). A member leaves first. */
export function drop({ carrier, file, group }) {
  const { s, save } = open({ carrier, file }), G = pick(s, group, false);
  if (G.status === 'member') fail('group_member', `still a member of ${G.name}: leave it first`);
  blobStore({ carrier, file }).drop(G, Object.keys(G.blobs ?? {}));   // its files and picture (step 7)
  delete s.groups[G.gid];
  save();
  return { dropped: G.gid, was: G.status };
}
/** A GRP code, its link or a long invite read but not used (the app's join screen): the group's name, home, owner, approve, exp. */
export async function peek({ carrier, code, home }) {
  const now = nowOf(carrier), text = String(code ?? '').trim(), frag = text.includes('#') ? text.slice(text.indexOf('#') + 1) : text;
  let inv;
  if (W.isGroupCode(frag)) {
    const norm = W.normaliseGroupCode(frag), at = (await carrier.relayForShort(norm, home === undefined ? {} : { relay: home })).relay;
    const long = await carrier.fetchGroupCode(at, W.groupCodeHash(frag)) ?? fail('group_code', `no group code ${W.formatGroupCode(norm)} at ${at}: it ended or was unlinked`);
    inv = W.parseInviteLong(long, now);
    if (inv.body.home !== at) fail('group_code', `the invite parked at ${at} names home ${inv.body.home}`);
  } else inv = W.parseInviteLong(frag, now);
  const b = inv.body;
  return { gid: b.gid, name: b.name, home: b.home, owner: b.owner, words: didWords(b.owner), approve: b.approve, exp: b.exp };
}

// ---------------------------------------------------------------- files and the picture in the log (design/groups-build.md step 7)
// A file up to 8 MiB goes as blob entries (256 KiB each), then the msg naming their mids (§1.4); the group's picture is one
// blob in keep slot 9 under the admin credential, then a settings body naming it. Each part read is kept beside the groups
// file (x.groups2.blobs/<gid>.<mid>, its bytes; G.blobs: {mid: {sha256, type, part, parts, from, seq, n, avatar?}}): its
// message key is gone once used (§2.2), so the log cannot be read again. At most FILE_KEEP a group: the oldest parts go
// first, never the picture in use; a deleted message's parts go at once; a dropped group's all.
export const FILE_KEEP = 64 * 2 ** 20;
const blobDir = (file) => file.replace(/\.json$/, '') + '.blobs';
function blobStore(o) {
  const platform = platformOf(o.carrier), dir = blobDir(o.file), at = (gid, mid) => `${dir}/${gid}.${mid}`;
  const S = {
    put(G, seq, from, b, slot) {
      const bytes = W.unb64u(b.data);
      if (!bytes) return;
      platform.files.folder?.(dir);
      platform.files.write(at(G.gid, b.mid), bytes);
      const avatar = slot === W.KEEP_AVATAR;
      // A new picture: the parts of pictures neither in use nor this one go.
      if (avatar) S.drop(G, Object.entries(G.blobs ?? {}).filter(([, x]) => x.avatar && x.sha256 !== b.sha256 && x.sha256 !== G.settings.avatar?.sha256).map(([m]) => m));
      (G.blobs ??= {})[b.mid] = { sha256: b.sha256, type: b.type, part: b.part, parts: b.parts, from, seq, n: bytes.length, ...(avatar && { avatar: true }) };
      S.trim(G);
    },
    drop(G, mids) { for (const m of mids) if (G.blobs?.[m]) { platform.files.remove(at(G.gid, m)); delete G.blobs[m]; } },
    trim(G) {
      const pic = G.settings.avatar?.sha256, oldest = G.history.length >= HISTORY_MAX ? G.history[0].seq : 0;
      const live = ([, x]) => x.avatar && x.sha256 === pic;
      S.drop(G, Object.entries(G.blobs).filter((e) => !live(e) && e[1].seq < oldest).map(([m]) => m));   // past the history kept
      let total = Object.values(G.blobs).reduce((a, x) => a + x.n, 0);
      for (const e of Object.entries(G.blobs).sort((a, b) => a[1].seq - b[1].seq)) { if (total <= FILE_KEEP) break; if (live(e)) continue; total -= e[1].n; S.drop(G, [e[0]]); }
    },
    read: (G, mid) => platform.files.read(at(G.gid, mid)),
  };
  return S;
}
/** A file into the log (≤ 8 MiB: FILE_IN_LOG): its parts as blob entries, then the msg with its manifest {name, size, sha256, type, parts}. */
export async function sendFile({ carrier, file, group, name, type = 'application/octet-stream', bytes, text, re }) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) fail('group_file', 'a file of at least one byte');
  if (bytes.length > W.FILE_IN_LOG) fail('group_file_size', `${name} is ${bytes.length} bytes: a file in a group is at most 8 MiB (${W.FILE_IN_LOG} bytes)`);
  const sha = W.hex(sha256(bytes)), parts = Math.ceil(bytes.length / W.BLOB_PART);
  return one({ carrier, file }, group, async (S) => {
    const G = S.G, me = S.refresh().me;
    // The msg it will be, checked before any part goes (its name, type, text, the role in channel mode).
    const draft = { name, size: bytes.length, sha256: sha, type, parts: Array.from({ length: parts }, () => W.newMid()) };
    const body = { v: W.GROUP2_V, typ: 'msg', gid: G.gid, mid: W.newMid(), iat: S.ctx.now, from: me.current, epoch: G.epoch || 1, at: G.seq, file: draft, ...(text && { text }), ...(re && { re }) };
    W.checkBody(body);
    W.authorize(body, { role: roleOf(G, me.original), self: me.original, channel: G.settings.channel, agents: G.settings.agents });
    const mids = [];
    for (let i = 0; i < parts; i++) mids.push((await S.post('blob', { sha256: sha, type, part: i + 1, parts, data: b64(bytes.subarray(i * W.BLOB_PART, (i + 1) * W.BLOB_PART)) })).mid);
    return S.post('msg', { file: { ...draft, parts: mids }, ...(text && { text }), ...(re && { re }) });
  });
}
/** A file of a message, from the parts this member kept: → { name, type, size, sha256, bytes }; group_file_gone when a part is not here. */
export function fileOf({ carrier, file, group, mid }) {
  const { s } = open({ carrier, file }), G = pick(s, group, false), st = blobStore({ carrier, file });
  const it = G.history.find((x) => x.mid === mid) ?? fail('group_message', `no message ${mid} in ${G.name}`);
  const f = it.file ?? fail('group_message', `message ${mid} carries no file`);
  if (!Array.isArray(f.parts)) fail('group_file_gone', `${f.name} was sent direct (not in the log)`);
  const out = new Uint8Array(f.size);
  let off = 0;
  for (const [i, m] of f.parts.entries()) {
    const x = G.blobs?.[m], b = x && x.from === it.from && x.sha256 === f.sha256 && x.part === i + 1 && x.parts === f.parts.length ? st.read(G, m) : null;
    if (!b || off + b.length > f.size) fail('group_file_gone', `${f.name} is not on this device (sent before you joined, or let go to keep space)`);
    out.set(b, off); off += b.length;
  }
  if (off !== f.size || W.hex(sha256(out)) !== f.sha256) fail('group_file_gone', `${f.name}: the parts kept here do not make the file`);
  return { name: f.name, type: f.type, size: f.size, sha256: f.sha256, bytes: out };
}
// Storage (design/storage.md): a member's own copy of a message's file, freed (its parts let go here; the message stays and
// the others keep theirs) and put back by Get again (the bytes checked against the manifest, its parts written again).
const partsOf = (G, it) => {
  const f = it.file, xs = Array.isArray(f?.parts) && !it.deleted ? f.parts.map((m) => G.blobs?.[m]) : [];
  return xs.length && xs.every((x, i) => x && x.from === it.from && x.sha256 === f.sha256 && x.part === i + 1 && x.parts === xs.length) ? xs : null;
};
/** The files of a group whose parts are all here → [{ mid, name, type, size, sha256, from, iat, n }] (n: the bytes kept). */
export function filesHeld({ carrier, file, group }) {
  const { s } = open({ carrier, file }), G = pick(s, group, false), out = [];
  for (const it of G.history) { const xs = partsOf(G, it); if (xs) out.push({ mid: it.mid, name: it.file.name, type: it.file.type, size: it.file.size, sha256: it.file.sha256, from: it.from, iat: it.iat, n: xs.reduce((a, x) => a + x.n, 0) }); }
  return out;
}
/** A message's file let go here (its parts) → the bytes freed (0: none held). */
export function freeFile({ carrier, file, group, mid }) {
  const { s, save } = open({ carrier, file }), G = pick(s, group, false), it = G.history.find((x) => x.mid === mid);
  const xs = it ? partsOf(G, it) : null;
  if (!xs) return 0;
  blobStore({ carrier, file }).drop(G, it.file.parts);
  save();
  return xs.reduce((a, x) => a + x.n, 0);
}
/** A message's file back (Get again): bytes that make its manifest's sha256 and size, written as its parts again. → whether it went. */
export function keepFile({ carrier, file, group, mid, bytes }) {
  const { s, save } = open({ carrier, file }), G = pick(s, group, false), it = G.history.find((x) => x.mid === mid), f = it?.file;
  if (!f || !Array.isArray(f.parts) || it.deleted || !(bytes instanceof Uint8Array) || bytes.length !== f.size || W.hex(sha256(bytes)) !== f.sha256) return false;
  const platform = platformOf(carrier), dir = blobDir(file), n = f.parts.length;
  platform.files.folder?.(dir);
  f.parts.forEach((m, i) => {
    const b = bytes.subarray(i * W.BLOB_PART, (i + 1) * W.BLOB_PART);
    platform.files.write(`${dir}/${G.gid}.${m}`, b);
    (G.blobs ??= {})[m] = { sha256: f.sha256, type: f.type, part: i + 1, parts: n, from: it.from, seq: it.seq ?? 0, n: b.length };
  });
  save();
  return true;
}
/** The group's picture for everyone (an admin): one blob in keep slot 9, then settings {avatar: {sha256, type, w, h}}; bytes null removes it. */
export async function avatar({ carrier, file, group, type, bytes, w, h, model = false }) {
  personGate(model, 'the group\'s picture');
  return one({ carrier, file }, group, async (S) => {
    if (!S.admin) fail('group_role', 'the group\'s picture needs an admin');
    if (bytes === null) return S.post('settings', { settings: { avatar: null } });
    if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > W.BLOB_PART) fail('group_file_size', `a group picture is 1 byte to ${W.BLOB_PART / 1024} KiB`);
    const a = { sha256: W.hex(sha256(bytes)), type, w, h };
    W.checkBody({ v: W.GROUP2_V, typ: 'settings', gid: S.G.gid, mid: W.newMid(), iat: S.refresh().now, from: S.ctx.me.current, epoch: S.G.epoch, at: S.G.seq, settings: { avatar: a } });
    await S.post('blob', { sha256: a.sha256, type, part: 1, parts: 1, data: b64(bytes) }, { slot: W.KEEP_AVATAR });
    return S.post('settings', { settings: { avatar: a } });
  });
}
/** The group's picture as kept here: → { type, sha256, bytes } or null (none set, or its blob not here). */
export function avatarOf({ carrier, file, group }) {
  let s;
  try { s = readFile(file, platformOf(carrier)); } catch { return null; }
  const G = s.groups[group], a = G?.settings?.avatar;
  if (!a) return null;
  const m = Object.entries(G.blobs ?? {}).find(([, x]) => x.avatar && x.sha256 === a.sha256)?.[0];
  const bytes = m ? blobStore({ carrier, file }).read(G, m) : null;
  // A picture is shown as one: an admin's type that is not a common image is not handed on (a page never renders it as a document).
  return bytes && W.hex(sha256(bytes)) === a.sha256 ? { type: /^image\/(png|jpeg|gif|webp)$/.test(a.type) ? a.type : 'application/octet-stream', sha256: a.sha256, bytes } : null;
}
