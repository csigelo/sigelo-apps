// SPDX-License-Identifier: AGPL-3.0-only
// Regenerates fixtures/group-v2.json, byte for byte, from the documented seeds below (home-wire.mjs,
// contract sigelo-group/2; apps/contact/GROUPS.md).
//   node apps/contact/gen-group2.mjs           write the file
//   node apps/contact/gen-group2.mjs --check   exit 1 if the committed file differs
// Seeds: seed(label) = SHA-256(UTF-8 "sigelo-group/2 " + label); genesis nonces are the first 16 bytes
// of SHA-256("sigelo-group/2 nonce " + label); `created` and every time are fixed. Ed25519 is
// deterministic; every random input (nonces, mids, X-Wing encapsulation) comes from rng(label): the
// stream SHA-256(seed("rng " + label) ‖ u32be(0)) ‖ SHA-256(… ‖ u32be(1)) ‖ …, read in order.
// Output: JSON.stringify(out, null, 2) + "\n", keys in insertion order.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { keygen, rotate, sign } from 'sigelo';
import * as W from './home-wire.mjs';
import { makeShort } from './short.mjs';

export const T0 = 1791256800, CREATED = '2026-10-01T00:00:00Z', DAY = 86400, HOME = 'relay.sigelo.ai', HOME2 = 'home.example:8883';
export const OUT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'group-v2.json');
const L0 = 'sigelo-group/2 ';
export const seed = (l) => sha256(utf8ToBytes(L0 + l));
const nonce = (l) => sha256(utf8ToBytes(L0 + 'nonce ' + l)).slice(0, 16);
export function rng(label) {
  const s = seed('rng ' + label);
  let buf = new Uint8Array(0), i = 0;
  return (n) => {
    while (buf.length < n) { const c = new Uint8Array(4); new DataView(c.buffer).setUint32(0, i++); buf = concatBytes(buf, sha256(concatBytes(s, c))); }
    const out = buf.slice(0, n); buf = buf.slice(n);
    return out;
  };
}
const hex = bytesToHex, b64u = W.b64u;
const ZERO = 'sha256:' + '0'.repeat(64);
const id = (l, recovery) => keygen({ seed: seed(l), recovery, created: CREATED, nonce: nonce(l) });

/** The cast: A the owner (human), B a member (human, rotates once), C an agent that joins by the link. */
export function cast() {
  const rec = (l) => id(l + '-recovery', ZERO).key;
  const A = id('A', rec('A')), B0 = id('B0', rec('B')), B1 = id('B1', rec('B')), C = id('C', rec('C'));
  const rB1 = rotate({ genesis: B0.genesis, next_genesis: B1.genesis, iat: T0 + 1500, reason: 'voluntary', secret: B0.secret, next_secret: B1.secret });
  const chains = { A: { genesis: A.genesis, rotations: [] }, B0: { genesis: B0.genesis, rotations: [] }, B1: { genesis: B0.genesis, rotations: [rB1] }, C: { genesis: C.genesis, rotations: [] } };
  const gkeys = Object.fromEntries(['A', 'B', 'C', 'C2'].map((k) => [k, W.boxKey(seed('gkey ' + k))]));
  return { A, B0, B1, C, rB1, chains, gkeys };
}

export function build() {
  const { A, B0, B1, C, chains, gkeys } = cast();
  const nonceHex = hex(seed('group nonce').slice(0, 16)), gid = W.gidOf(A.did, nonceHex), topic = W.topicOf(gid);
  const E1 = seed('E1'), E2 = seed('E2'), V = seed('V'), doorSeed = seed('door seed'), door = W.boxKey(doorSeed);
  const K1 = W.epochKeys(E1, gid), K2 = W.epochKeys(E2, gid), AW1 = W.adminKey(V, gid, 1), AW2 = W.adminKey(V, gid, 2);
  const L = { A: seed('L A'), B: seed('L B'), C: seed('L C'), C2: seed('L C fresh') };
  const ORIG = { A: A.did, B: B0.did, C: C.did };
  const ME = { A: { secret: A.secret }, B0: { secret: B0.secret }, B1: { secret: B1.secret }, C: { secret: C.secret } };
  const R = rng('story');
  const ctr = {}, chainKeys = {};
  const ck0 = (who, e) => W.chainStart(e === 1 ? E1 : E2, gid, ORIG[who]);
  let seq = 0, iat = T0;
  const entries = [];
  const body = (who, typ, e, fields) => ({ v: W.GROUP2_V, typ, gid, mid: W.newMid(R), iat: (iat += 60), from: (who === 'B1' ? B1 : who === 'B0' ? B0 : { A, C }[who]).did, epoch: e, at: seq, ...fields });
  const settings = { name: 'crew', about: '', avatar: null, channel: false, join: 'request', history: 'request', agents: true, brake: 20 };
  function post(label, who, typ, fields, { e = 1, admin = false, flags = 0, slot = 0, chain } = {}) {
    const orig = who.replace(/[01]$/, ''), key = `${orig}/${e}`;
    const n = ctr[key] ?? 0; ctr[key] = n + 1;
    const b = body(who, typ, e, fields), content = W.signBody(ME[who], b, chain);
    const K = e === 1 ? K1 : K2, AW = e === 1 ? AW1 : AW2, mk = W.messageKey(ck0(orig, e), n);
    const f = flags | (admin ? W.FLAG.admin : 0);
    const bytes = W.sealEntry({ topic, epoch: e, flags: f, slot, write: admin ? AW : K.W, HK: K.HK, hint: W.senderHint(K.HK, ORIG[orig]), n, mk, content }, R);
    seq++;
    entries.push({ label, seq, sender: orig, signer: who, epoch: e, n, flags: f, slot, mk: hex(mk), content, entry: hex(bytes) });
    chainKeys[seq] = mk;
    return { seq, mid: b.mid, content };
  }
  const joinOf = (who, name, kind, gkey, link, reply, chain) => W.signBody(ME[who], { v: W.GROUP2_V, typ: 'join', gid, mid: W.newMid(R), iat: (iat += 60), from: ME[who] === ME.C ? C.did : (who === 'B1' ? B1 : B0).did, epoch: 0, at: 0, name, kind, gkey: b64u(gkey.publicKey), chain, link, reply });

  // 1-2: create, a link (7 days, approve auto).
  const create = post('create', 'A', 'create', { name: 'crew', nonce: nonceHex, home: HOME, settings }, { admin: true });
  const linkId = W.newLinkId(R), doorTopic = W.newDoor(R);
  post('link', 'A', 'link', { id: linkId, door: doorTopic, door_key: b64u(door.publicKey), exp: iat + 60 + 7 * DAY, cap: 50, approve: 'auto', box: W.sealDoorSeed(V, gid, linkId, doorSeed, R) }, { admin: true });
  // 3-4: B joins (its join given over the pair), the add and the welcome.
  const joinB = joinOf('B0', 'Bea', 'human', gkeys.B, linkId, W.newReply(R), chains.B0);
  const addB = post('add B', 'A', 'add', { member: { did: B0.did, current: B0.did, name: 'Bea', kind: 'human' }, request: joinB, vault: W.sealForAdmins(V, gid, B0.did, L.B, R), ck: W.sealChainStart(K1.HK, gid, B0.did, ck0('B', 1), R) }, { admin: true });
  // The welcome's chains: every member's, the joiner's own included, at its next counter (A's after this welcome).
  const welcomeOf = (members, Lk, gk) => {
    const next = (k) => (ctr[`${k}/1`] ?? 0) + (k === 'A' ? 1 : 0);
    const chainsNow = members.map((k) => ({ hint: hex(W.senderHint(K1.HK, ORIG[k])), n: next(k), ck: b64u(W.chainAt(ck0(k, 1), next(k))) }));
    const keys = Object.entries(chainKeys).map(([s, k]) => ({ seq: Number(s), key: b64u(k) }));
    return W.sealBox('welcome', gk.publicKey, gid, 1, { L: b64u(Lk), chains: chainsNow, keys, secrets: [] }, R);
  };
  post('welcome B', 'A', 'welcome', { to: B0.did, ...welcomeOf(['A', 'B'], L.B, gkeys.B) }, { admin: true });
  // C, an agent, joins by the link: a door request; the add, the welcome and the answer on its reply topic.
  const replyC = W.newReply(R), joinC = joinOf('C', 'Cee', 'agent', gkeys.C, linkId, replyC, chains.C);
  const doorBytes = W.sealDoor({ doorKey: door.publicKey, gid, door: doorTopic, content: joinC }, R);
  const addC = post('add C', 'A', 'add', { member: { did: C.did, current: C.did, name: 'Cee', kind: 'agent' }, request: joinC, vault: W.sealForAdmins(V, gid, C.did, L.C, R), ck: W.sealChainStart(K1.HK, gid, C.did, ck0('C', 1), R) }, { admin: true });
  const welC = post('welcome C', 'A', 'welcome', { to: C.did, ...welcomeOf(['A', 'B', 'C'], L.C, gkeys.C) }, { admin: true });
  const answerContent = W.signBody(ME.A, { v: W.GROUP2_V, typ: 'answer', gid, mid: W.newMid(R), iat: (iat += 60), from: A.did, epoch: 1, at: seq, to: C.did, link: linkId,
    write: b64u(K1.W.seed), hk: b64u(K1.HK), start: addC.seq, welcome: welC.seq, mk: b64u(chainKeys[welC.seq]) }, chains.A);
  const answerBytes = W.sealAnswer({ gkey: gkeys.C.publicKey, gid, link: linkId, reply: replyC, content: answerContent }, R);
  // Content: a message, the agent made moderator (agent flag), a reaction, an edit, a poll and a vote, a pin, a delete.
  const hello = post('msg', 'B0', 'msg', { text: 'Hello, crew', mentions: [C.did] });
  post('role C moderator', 'A', 'role', { member: C.did, role: 'moderator', agent: true }, { admin: true });
  post('react', 'C', 'react', { re: hello.mid, emoji: '👍', on: true });
  post('edit', 'B0', 'edit', { re: hello.mid, text: 'Hello, crew!' });
  const poll = post('poll', 'A', 'poll', { question: 'Lunch?', options: ['pizza', 'soup'], multi: false, closes: T0 + DAY });
  post('vote', 'B0', 'vote', { re: poll.mid, choices: [1] });
  post('pin', 'C', 'pin', { re: hello.mid, on: true });
  // B rotates its key: its next entry carries its chain.
  post('msg after rotation', 'B1', 'msg', { text: 'new key', re: hello.mid }, { chain: chains.B1 });
  post('delete', 'C', 'delete', { re: hello.mid });
  post('poll_end', 'A', 'poll_end', { re: poll.mid });
  // Description, avatar (its bytes in keep slot 9), channel mode; a state part in keep slot 1.
  const avatarBytes = sha256(utf8ToBytes('a tiny avatar')), avatar = { sha256: hex(sha256(avatarBytes)), type: 'image/webp', w: 64, h: 64 };
  post('settings', 'A', 'settings', { settings: { about: 'The crew\'s room', avatar, channel: true } }, { admin: true });
  post('avatar blob', 'A', 'blob', { sha256: avatar.sha256, type: 'image/webp', part: 1, parts: 1, data: b64u(avatarBytes) }, { admin: true, flags: W.FLAG.keep, slot: W.KEEP_AVATAR });
  const rec = (who, g, name, kind, role, since) => ({ did: ORIG[who], current: g.did, name, kind, role, gkey: b64u(gkeys[who].publicKey), chain: chains[who === 'B' ? 'B1' : who], since });
  post('state', 'A', 'state', { part: 1, parts: 1, upto: seq, members: [rec('A', A, 'Ann', 'human', 'owner', 1), rec('B', B1, 'Bea', 'human', 'member', addB.seq), rec('C', C, 'Cee', 'agent', 'moderator', addC.seq)],
    settings: { ...settings, about: 'The crew\'s room', avatar, channel: true }, pins: [hello.mid], barred: [], links: [{ id: linkId, exp: T0 + 7 * DAY, approve: 'auto' }], grants: [create.content], cap: 8 }, { admin: true, flags: W.FLAG.keep, slot: 1 });
  // B is kicked; the renewal: a symmetric letter to A (an admin: E2 ‖ V) and a KEM letter to C (a fresh L, E2).
  post('kick B', 'A', 'kick', { member: B0.did, bar: false, reason: 'test' }, { admin: true });
  const letters = [W.letter(L.A, gid, 2, concatBytes(E2, V), R), W.kemLetter(L.C, gkeys.C.publicKey, gid, 2, concatBytes(L.C2, E2), R)];
  post('letters', 'A', 'epoch', { next: 2, part: 1, parts: 1, letters }, { admin: true, flags: W.FLAG.letters });
  // Epoch 2: the agent writes; the group's owner names where it moved.
  post('msg epoch 2', 'C', 'msg', { text: 'still here' }, { e: 2 });
  post('moved', 'A', 'moved', { home: HOME2, topic }, { e: 2, admin: true });

  // The invite, its long form, its code; the card.
  const invBody = { v: W.GROUP2_V, typ: 'invite', gid, name: 'crew', owner: A.did, home: HOME, door: doorTopic, door_key: b64u(door.publicKey), link: linkId, by: A.did, iat: T0, exp: T0 + 7 * DAY, approve: 'auto' };
  const invite = { body: invBody, sig: sign(A.secret, invBody), genesis: A.genesis };
  const code = makeShort(rng('code'));
  const cardBody = { v: W.GROUP2_V, typ: 'card', name: 'crew', home: HOME, gid, owner: A.did, public: true, about: 'The crew\'s room', avatar, invite: W.inviteLong(invite), iat: T0 };

  // Refusals: each input, the check and the exact message the code gives.
  const refusals = [];
  const refuse = (kase, input, f) => { try { f(); throw new Error(`gen: ${kase} was accepted`); } catch (e) { if (!e.check) throw e; refusals.push({ case: kase, ...input, check: e.check, message: e.message }); } };
  const hello0 = entries.find((x) => x.label === 'msg'), bodyOf = (x) => structuredClone(x.content.body);
  const withB = (kase, change) => { const b = bodyOf(hello0); change(b); refuse(kase, { body: b }, () => W.checkBody(b)); };
  withB('an unknown key', (b) => { b.colour = 'red'; });
  withB('a missing key', (b) => { delete b.at; });
  withB('v of G1', (b) => { b.v = 'sigelo-group/1'; });
  withB('an unknown typ', (b) => { b.typ = 'sticker'; });
  withB('the reserved typ call', (b) => { b.typ = 'call'; });
  withB('a mid of 7 bytes', (b) => { b.mid = b.mid.slice(2); });
  withB('epoch 0 outside a join', (b) => { b.epoch = 0; });
  withB('a float iat', (b) => { b.iat += 0.5; });
  withB('a msg with nothing in it', (b) => { delete b.text; delete b.mentions; });
  withB('text past 8,000 characters', (b) => { b.text = 'x'.repeat(8001); });
  withB('text with a control character', (b) => { b.text = 'a\u0007b'; });
  withB('a mention twice', (b) => { b.mentions = [C.did, C.did]; });
  const other = (kase, typ, fields, e = 1) => { const b = { v: W.GROUP2_V, typ, gid, mid: '00112233aabbccdd', iat: T0, from: A.did, epoch: e, at: 3, ...fields }; refuse(kase, { body: b }, () => W.checkBody(b)); };
  other('a react with two emoji', 'react', { re: hello.mid, emoji: '👍👍', on: true });
  other('a react with a word', 'react', { re: hello.mid, emoji: 'yes', on: true });
  other('a poll with one option', 'poll', { question: 'Q?', options: ['a'], multi: false });
  other('a poll with an option twice', 'poll', { question: 'Q?', options: ['a', 'a'], multi: false });
  other('a vote out of order', 'vote', { re: poll.mid, choices: [2, 1] });
  other('a role of owner', 'role', { member: C.did, role: 'owner', agent: true });
  other('a role grant without the agent flag', 'role', { member: C.did, role: 'moderator' });
  other('a settings body with nothing', 'settings', { settings: {} });
  other('a settings body with an unknown setting', 'settings', { settings: { colour: 'red' } });
  other('history: sometimes', 'settings', { settings: { history: 'sometimes' } });
  other('brake 0', 'settings', { settings: { brake: 0 } });
  other('an avatar of 2,000 pixels', 'settings', { settings: { avatar: { ...avatar, w: 2000 } } });
  other('a name with a bidi control', 'settings', { settings: { name: 'crew\u202e' } });
  other('about past 500 characters', 'settings', { settings: { about: 'x'.repeat(501) } });
  other('moderators\' caps past 20 kicks', 'settings', { settings: { mod: { kicks: 21, deletes: 200 } } });
  other('moderators\' caps without deletes', 'settings', { settings: { mod: { kicks: 5 } } });
  other('a link of 10 minutes', 'link', { id: linkId, door: doorTopic, door_key: b64u(door.publicKey), exp: T0 + 600, cap: 50, approve: 'auto', box: W.sealDoorSeed(V, gid, linkId, doorSeed, rng('refusal')) });
  other('a link of 501 requests a day', 'link', { id: linkId, door: doorTopic, door_key: b64u(door.publicKey), exp: T0 + DAY, cap: 501, approve: 'auto', box: W.sealDoorSeed(V, gid, linkId, doorSeed, rng('refusal')) });
  other('an epoch body whose next is not epoch + 1', 'epoch', { next: 3, part: 1, parts: 1, letters });
  other('a moved body naming another topic', 'moved', { home: HOME2, topic: 'g/' + '0'.repeat(32) });
  other('a blob part short of 256 KiB before the last', 'blob', { sha256: avatar.sha256, type: 'image/webp', part: 1, parts: 2, data: b64u(avatarBytes) });
  other('a file whose parts do not fit its size', 'msg', { file: { name: 'a.txt', size: 300000, sha256: avatar.sha256, type: 'text/plain', parts: [hello.mid] } });
  other('a home with upper case', 'moved', { home: 'Relay.Example', topic });
  other('a gkey of 1,215 bytes', 'profile', { gkey: b64u(gkeys.A.publicKey.slice(1)) });
  { const b = structuredClone(entries.find((x) => x.label === 'add C').content.body); b.member.name = 'Mallory'; refuse('an add whose member is not the request\'s', { body: b }, () => W.checkBody(b)); }
  { const b = structuredClone(joinC.body); b.epoch = 1; refuse('a join under an epoch', { body: b }, () => W.checkBody(b)); }
  // Content and signatures.
  refuse('content with a fourth key', { content: { ...hello0.content, fwd: [] } }, () => W.checkContent({ ...hello0.content, fwd: [] }));
  { const c = structuredClone(hello0.content); c.body.text = 'Hello, crew?'; refuse('a body changed after signing', { content: c, chain: chains.B0 }, () => W.verifyContent(c, chains.B0, T0)); }
  refuse('a body under someone else\'s chain', { content: hello0.content, chain: chains.C }, () => W.verifyContent(hello0.content, chains.C, T0));
  { const c = entries.find((x) => x.label === 'msg after rotation').content; refuse('a rotated sender read under its old chain', { content: c, chain: chains.B0 }, () => W.verifyContent(c, chains.B0, T0 + 2000)); }
  { const c = structuredClone(create.content); c.body.nonce = 'ff' + c.body.nonce.slice(2); c.sig = sign(A.secret, c.body); refuse('a create whose gid is not its creator\'s', { content: c, chain: chains.A }, () => W.verifyCreate(c, chains.A, T0)); }
  refuse('iat 10 minutes ahead', { body: hello0.content.body, now: hello0.content.body.iat - 600 }, () => W.checkFresh(hello0.content.body, hello0.content.body.iat - 600));
  refuse('iat 92 days old', { body: hello0.content.body, now: hello0.content.body.iat + 92 * DAY }, () => W.checkFresh(hello0.content.body, hello0.content.body.iat + 92 * DAY));
  // Entries: bytes changed, read with the right keys.
  const E = (label) => entries.find((x) => x.label === label);
  const flip = (kase, label, off, mask, step) => {
    const x = E(label), b = Uint8Array.from(Buffer.from(x.entry, 'hex')); b[off < 0 ? b.length + off : off] ^= mask;
    refuse(kase, { entry: label, xor: [off, mask], step }, () => (step === 'header' ? W.openHeader(b, topic, (x.epoch === 1 ? K1 : K2).HK) : W.openEntry(b, topic, Buffer.from(x.mk, 'hex'))));
  };
  flip('version byte 3', 'msg', 0, 0x01, 'body');
  flip('kind 2 in the log', 'msg', 1, 0x01, 'body');
  flip('an unknown flag bit', 'msg', 2, 0x08, 'body');
  flip('the keep flag without a slot', 'msg', 2, 0x02, 'body');
  flip('the epoch byte changed', 'msg', 7, 0x02, 'header');
  flip('the sealed header changed', 'msg', 100, 0x01, 'header');
  flip('the body changed', 'msg', -1, 0x01, 'body');
  flip('the admin flag turned off', 'role C moderator', 2, 0x01, 'body');
  flip('the letters flag on a message', 'msg', 2, 0x05, 'body');
  { const x = E('msg epoch 2'), b = Buffer.from(x.entry, 'hex'); refuse('an epoch 2 entry read with epoch 1\'s header key', { entry: 'msg epoch 2', key: 'HK of epoch 1', step: 'header' }, () => W.openHeader(b, topic, K1.HK)); }
  { const x = E('msg'), b = Buffer.from(x.entry, 'hex'); refuse('an entry read on another topic', { entry: 'msg', topic: W.topicOf('0'.repeat(32)), step: 'header' }, () => W.openHeader(b, W.topicOf('0'.repeat(32)), K1.HK)); }
  { const b = Buffer.from(doorBytes); refuse('a door request opened with another key', { door: true, key: 'gkey C' }, () => W.openDoor(b, { doorSecret: gkeys.C.secretKey, gid, door: doorTopic })); }
  // The invite and codes.
  refuse('an invite past exp', { invite: true, now: T0 + 7 * DAY }, () => W.checkInvite(invite, T0 + 7 * DAY));
  { const i = structuredClone(invite); i.body.approve = 'admin'; refuse('an invite changed after signing', { invite: i, now: T0 }, () => W.checkInvite(i, T0)); }
  { const i = structuredClone(invite); i.genesis = C.genesis; refuse('an invite with another genesis', { invite: i, now: T0 }, () => W.checkInvite(i, T0)); }
  refuse('a code without GRP', { code: '7Q4K-M2XD' }, () => W.normaliseGroupCode('7Q4K-M2XD'));
  refuse('a GRP code with a U', { code: 'GRP-7Q4K-M2XU' }, () => W.normaliseGroupCode('GRP-7Q4K-M2XU'));
  { const c = { ...cardBody, invite: null }; refuse('a public card without an invite', { card: c }, () => W.checkCard(c)); }

  // Who may sign what: the rule cases (authorize), every member running the same.
  const rules = [];
  const tgt = (did, role, kind) => ({ did, role, kind });
  const rule = (kase, typ, fields, ctx) => {
    const b = { typ, ...fields };
    let r = { ok: true };
    try { W.authorize(b, ctx); } catch (e) { if (!e.check) throw e; r = { check: e.check, message: e.message }; }
    rules.push({ case: kase, body: b, ctx, ...r });
  };
  const own = { role: 'owner', self: A.did }, adm = { role: 'admin', self: B0.did }, mod = { role: 'moderator', self: C.did }, mem = { role: 'member', self: B0.did };
  rule('the owner makes an agent moderator', 'role', { member: C.did, role: 'moderator', agent: true }, { ...own, target: tgt(C.did, 'member', 'agent') });
  rule('an admin makes an agent moderator', 'role', { member: C.did, role: 'moderator', agent: true }, { ...adm, target: tgt(C.did, 'member', 'agent') });
  rule('the owner makes its own agent admin', 'role', { member: C.did, role: 'admin', agent: true }, { ...own, target: tgt(C.did, 'moderator', 'agent') });
  rule('an admin makes an agent admin', 'role', { member: C.did, role: 'admin', agent: true }, { ...adm, self: A.did, role: 'admin', target: tgt(C.did, 'moderator', 'agent') });
  rule('the owner unmakes an agent admin', 'role', { member: C.did, role: 'member', agent: true }, { ...own, target: tgt(C.did, 'admin', 'agent') });
  rule('an admin unmakes an agent admin', 'role', { member: C.did, role: 'moderator', agent: true }, { ...adm, target: tgt(C.did, 'admin', 'agent') });
  rule('the owner makes a human admin', 'role', { member: B0.did, role: 'admin', agent: false }, { ...own, target: tgt(B0.did, 'member', 'human') });
  rule('an admin makes a human admin', 'role', { member: B0.did, role: 'admin', agent: false }, { ...adm, self: A.did, target: tgt(B0.did, 'member', 'human') });
  rule('a grant whose agent flag is wrong', 'role', { member: C.did, role: 'moderator', agent: false }, { ...own, target: tgt(C.did, 'member', 'agent') });
  rule('a moderator makes a moderator', 'role', { member: B0.did, role: 'moderator', agent: false }, { ...mod, target: tgt(B0.did, 'member', 'human') });
  rule('a moderator kicks a member', 'kick', { member: B0.did, bar: true }, { ...mod, target: tgt(B0.did, 'member', 'human') });
  rule('a moderator kicks a moderator', 'kick', { member: B0.did, bar: false }, { ...mod, target: tgt(B0.did, 'moderator', 'human') });
  rule('an admin kicks an admin', 'kick', { member: A.did, bar: false }, { ...adm, target: tgt(C.did, 'admin', 'human') });
  rule('a member kicks a member', 'kick', { member: C.did, bar: false }, { ...mem, target: tgt(C.did, 'member', 'agent') });
  rule('anyone kicks the owner', 'kick', { member: A.did, bar: false }, { ...adm, target: tgt(A.did, 'owner', 'human') });
  rule('a member posts in channel mode', 'msg', { text: 'hi' }, { ...mem, channel: true });
  rule('a member reacts in channel mode', 'react', { re: hello.mid, emoji: '👍', on: true }, { ...mem, channel: true });
  rule('an admin posts in channel mode', 'msg', { text: 'hi' }, { ...adm, channel: true });
  rule('a member edits someone else\'s message', 'edit', { re: hello.mid, text: 'x' }, { ...mem, author: C.did });
  rule('a moderator deletes someone else\'s message', 'delete', { re: hello.mid }, { ...mod, author: B0.did });
  rule('a member pins', 'pin', { re: hello.mid, on: true }, mem);
  rule('an admin sets history', 'settings', { settings: { history: 'always' } }, adm);
  rule('the owner turns agents off', 'settings', { settings: { agents: false } }, own);
  rule('an admin sets the moderators\' caps', 'settings', { settings: { mod: { kicks: 5, deletes: 50 } } }, adm);
  rule('the owner sets the moderators\' caps', 'settings', { settings: { mod: { kicks: 5, deletes: 50 } } }, own);
  rule('an admin adds an agent where agents are off', 'add', { member: { did: C.did, current: C.did, name: 'Cee', kind: 'agent' } }, { ...adm, agents: false });
  rule('the owner hands over to a member', 'handover', { to: B0.did }, { ...own, target: tgt(B0.did, 'member', 'human') });
  rule('the owner hands over to an admin', 'handover', { to: B0.did }, { ...own, target: tgt(B0.did, 'admin', 'human') });
  rule('an admin ends the group', 'end', {}, adm);
  rule('the owner leaves', 'leave', {}, own);
  rule('someone not in the group posts', 'msg', { text: 'hi' }, { role: null, self: C.did });
  rule('a member posts in the avatar slot', 'blob', { part: 1, parts: 1 }, { ...mem, slot: W.KEEP_AVATAR });

  const out = {
    contract: W.GROUP2_V,
    about: 'sigelo-group/2 (apps/contact/GROUPS.md, home-wire.mjs). Rebuild from the seeds: identities by keygen({seed, recovery, created, nonce}), '
      + 'E1, E2, V, the letter keys and gkeys from their seeds (gkey = X-Wing keygen(seed)). For each entry: the credential verifies under W (or AW with flag bit 0) of its epoch; '
      + 'the header opens under HK to the sender hint and n; the body opens under messageKey(chainStart(E, sender original DID), n) to `content`, which verifies under the sender\'s chain. '
      + '`door` opens with the door key, `answer` with C\'s gkey; A\'s letter opens under L A, C\'s KEM letter with C\'s gkey; B (kicked) has none. '
      + 'Every refusal gives its check and message; every rule case its result.',
    created: CREATED, t0: T0, home: HOME,
    seeds: Object.fromEntries(['A', 'B0', 'B1', 'C', 'group nonce', 'E1', 'E2', 'V', 'door seed', 'L A', 'L B', 'L C', 'L C fresh', 'gkey A', 'gkey B', 'gkey C'].map((l) => [l, hex(seed(l))])),
    identities: { A: { did: A.did, genesis: A.genesis }, B0: { did: B0.did, genesis: B0.genesis }, B1: { did: B1.did, genesis: B1.genesis }, C: { did: C.did, genesis: C.genesis } },
    chains,
    group: { gid, nonce: nonceHex, topic, door: doorTopic, link: linkId, reply: replyC },
    keys: {
      epoch1: { W: hex(K1.W.pub), HK: hex(K1.HK), AW: hex(AW1.pub) }, epoch2: { W: hex(K2.W.pub), HK: hex(K2.HK), AW: hex(AW2.pub) },
      vault: hex(W.vaultKey(V, gid)), add: hex(W.addKey(K1.HK, gid)), call: hex(W.callKey(E1, gid, '0'.repeat(32))),
      chain_starts: Object.fromEntries(['A', 'B', 'C'].map((k) => [k, hex(ck0(k, 1))])),
      hints: Object.fromEntries(['A', 'B', 'C'].map((k) => [k, hex(W.senderHint(K1.HK, ORIG[k]))])),
      letter_hints: { A: W.letterHint(L.A, 2), B: W.letterHint(L.B, 2), C: W.letterHint(L.C, 2) },
      next_letter: { A: hex(W.nextLetterKey(L.A, gid)) },
      door_key: hex(sha256(door.publicKey)),
    },
    entries,
    door: { content: joinC, bytes: hex(doorBytes) },
    answer: { content: answerContent, bytes: hex(answerBytes) },
    invite: { invite, long: W.inviteLong(invite), code: W.formatGroupCode(code), code_hash: W.groupCodeHash(W.formatGroupCode(code)), link: W.groupLink(code) },
    card: { body: cardBody, sig: sign(A.secret, cardBody) },
    refusals, rules,
  };
  return JSON.stringify(out, null, 2) + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = build();
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== text) { console.error('group-v2.json differs from the seeds: run node apps/contact/gen-group2.mjs'); process.exit(1); }
    console.log('group-v2.json reproduces byte for byte');
  } else { writeFileSync(OUT, text); console.log(`wrote ${OUT.split('/').slice(-2).join('/')} (${text.length} bytes)`); }
}
