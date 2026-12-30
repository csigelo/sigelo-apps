// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-group/2, the wire (home-wire.mjs, GROUPS.md): fixtures/group-v2.json against the code, gen-group2.mjs
// --check, every entry opened from the seeds and its signature checked offline, the door and the answer,
// the letters (symmetric and KEM), the boxes, the invite and its GRP code, every refusal by check and
// exact message, every role rule.
//   node apps/contact/test-group2.mjs   → ALL PASS (n)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize } from 'sigelo';
import * as W from './home-wire.mjs';
import { cast, seed } from './gen-group2.mjs';
import { signAs } from './kdf.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const err = (f) => { try { f(); return null; } catch (e) { return { check: e.check ?? `exception ${e.constructor.name}`, message: e.message }; } };
const checkOf = (f) => err(f)?.check ?? 'accepted';
const H = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const same = (a, b) => canonicalize(a) === canonicalize(b);

// ================================================================ the fixture reproduces
{
  const gen = spawnSync(process.execPath, [join(HERE, 'gen-group2.mjs'), '--check'], { encoding: 'utf8' });
  ok(gen.status === 0, `gen-group2.mjs --check: ${(gen.stderr || gen.stdout).trim()}`);
}
const F = JSON.parse(readFileSync(join(HERE, 'fixtures', 'group-v2.json'), 'utf8'));
const { A, B0, C, chains, gkeys } = cast();
const { gid, topic } = F.group;
const E1 = seed('E1'), E2 = seed('E2'), V = seed('V');
const K = { 1: W.epochKeys(E1, gid), 2: W.epochKeys(E2, gid) }, AW = { 1: W.adminKey(V, gid, 1), 2: W.adminKey(V, gid, 2) };
const ORIG = { A: A.did, B: B0.did, C: C.did };

// ================================================================ identifiers and keys from the seeds
{
  ok(W.gidOf(A.did, F.group.nonce) === gid && W.topicOf(gid) === topic && /^g\/[0-9a-f]{32}$/.test(topic), 'gid from the creator\'s original DID and nonce; topic from gid');
  ok(W.gidOf(B0.did, F.group.nonce) !== gid, 'another creator, another gid');
  for (const e of [1, 2]) {
    const k = F.keys[`epoch${e}`];
    ok(Buffer.from(K[e].W.pub).toString('hex') === k.W && Buffer.from(K[e].HK).toString('hex') === k.HK && Buffer.from(AW[e].pub).toString('hex') === k.AW, `epoch ${e}: W, HK, AW from E and V`);
  }
  ok(Buffer.from(AW[1].pub).toString('hex') !== Buffer.from(AW[2].pub).toString('hex'), 'AW differs per epoch');
  for (const k of ['A', 'B', 'C']) {
    ok(Buffer.from(W.chainStart(E1, gid, ORIG[k])).toString('hex') === F.keys.chain_starts[k], `chain start of ${k}`);
    ok(Buffer.from(W.senderHint(K[1].HK, ORIG[k])).toString('hex') === F.keys.hints[k], `sender hint of ${k}`);
  }
  ok(Buffer.from(W.vaultKey(V, gid)).toString('hex') === F.keys.vault && Buffer.from(W.addKey(K[1].HK, gid)).toString('hex') === F.keys.add && Buffer.from(W.callKey(E1, gid, '0'.repeat(32))).toString('hex') === F.keys.call, 'vault, add and call keys');
  ok(W.letterHint(seed('L A'), 2) === F.keys.letter_hints.A && Buffer.from(W.nextLetterKey(seed('L A'), gid)).toString('hex') === F.keys.next_letter.A, 'letter hint and the letter key\'s step');
  const ck = W.chainStart(E1, gid, A.did), mk3 = W.messageKey(ck, 3), at2 = W.chainAt(ck, 2);
  ok(Buffer.from(W.messageKey(at2, 1)).equals(Buffer.from(mk3)) && Buffer.from(ck).toString('hex') === F.keys.chain_starts.A, 'messageKey(ck0, 3) = messageKey(chainAt(ck0, 2), 1); ck0 kept');
}

// ================================================================ every entry: credential, header, body, signature
{
  const chainOf = (x) => (x.signer === 'B1' ? chains.B1 : x.sender === 'B' ? chains.B0 : chains[x.sender]);
  for (const x of F.entries) {
    const bytes = H(x.entry), e = x.epoch, p = W.parseEntry(bytes);
    ok(p.epoch === e && p.flags === x.flags && p.slot === x.slot, `${x.label}: the relay reads epoch ${e}, flags ${x.flags}, slot ${x.slot}`);
    ok(W.credentialOk(bytes, topic, { write: K[e].W.pub, admin: AW[e].pub }), `${x.label}: the credential verifies`);
    ok(!W.credentialOk(bytes, topic, { write: AW[e].pub, admin: K[e].W.pub }), `${x.label}: not under the other credential`);
    ok(!W.credentialOk(bytes, W.topicOf('0'.repeat(32)), { write: K[e].W.pub, admin: AW[e].pub }), `${x.label}: not on another topic`);
    const h = W.openHeader(bytes, topic, K[e].HK);
    ok(Buffer.from(h.hint).equals(Buffer.from(W.senderHint(K[e].HK, ORIG[x.sender]))) && h.n === x.n, `${x.label}: header → ${x.sender}'s hint, n ${x.n}`);
    const mk = W.messageKey(W.chainStart(e === 1 ? E1 : E2, gid, ORIG[x.sender]), h.n);
    ok(Buffer.from(mk).toString('hex') === x.mk, `${x.label}: the message key from the chain start`);
    const content = W.openEntry(bytes, topic, mk);
    ok(same(content, x.content), `${x.label}: the body opens to the fixture's content`);
    const who = W.verifyContent(content, chainOf(x), x.content.body.iat);
    ok(who.original === ORIG[x.sender], `${x.label}: signed by ${x.sender} (original ${who.original.slice(0, 20)}…), offline`);
    ok(checkOf(() => W.checkFresh(content.body, content.body.iat + 3600)) === 'accepted', `${x.label}: fresh an hour later`);
    ok(bytes.length % 256 === (W.BODY + W.TAG) % 256 && bytes.length >= W.BODY + 256 + W.TAG, `${x.label}: ${bytes.length} bytes = 164 + padded body`);
  }
  const create = F.entries.find((x) => x.label === 'create');
  ok(W.verifyCreate(create.content, chains.A, F.t0).original === A.did, 'the create: gid is the creator\'s');
  const addC = F.entries.find((x) => x.label === 'add C');
  const r = W.verifyAdd(addC.content, chains.A, F.t0);
  ok(r.joiner.original === C.did && r.admin.original === A.did, 'an add: the admin\'s signature and the joiner\'s request inside, offline');
  ok(Buffer.from(W.openForAdmins(V, gid, C.did, addC.content.body.vault)).equals(Buffer.from(seed('L C'))), 'add.vault: C\'s letter key for admins');
  ok(Buffer.from(W.openChainStart(K[1].HK, gid, C.did, addC.content.body.ck)).equals(Buffer.from(W.chainStart(E1, gid, C.did))), 'add.ck: C\'s chain start for members without E');
  ok(checkOf(() => W.openForAdmins(V, gid, A.did, addC.content.body.vault)) === 'group_key', 'add.vault bound to its member (another DID: group_key)');
  const link = F.entries.find((x) => x.label === 'link');
  ok(Buffer.from(W.openDoorSeed(V, gid, link.content.body.id, link.content.body.box)).equals(Buffer.from(seed('door seed'))), 'link.box: the door seed for admins');
  // The rotated sender: its entry carries its chain; the new key signs.
  const rot = F.entries.find((x) => x.label === 'msg after rotation');
  ok(same(rot.content.chain, chains.B1) && W.verifyContent(rot.content, rot.content.chain, F.t0 + 2000).original === B0.did, 'after a rotation the entry carries the chain; the original DID stays');
}

// ================================================================ welcome, answer, door
{
  const welC = F.entries.find((x) => x.label === 'welcome C'), boxC = W.openBox(welC.content.body, gkeys.C.secretKey);
  ok(Buffer.from(W.unb64u(boxC.L)).equals(Buffer.from(seed('L C'))) && boxC.secrets.length === 0, 'welcome C: its letter key; history "request": no old secrets');
  ok(['A', 'B', 'C'].every((k) => boxC.chains.some((c) => c.hint === F.keys.hints[k])), 'welcome C: chains of A, B and its own');
  const cB = boxC.chains.find((c) => c.hint === F.keys.hints.B), msg = F.entries.find((x) => x.label === 'msg');
  ok(same(W.openEntry(H(msg.entry), topic, W.messageKey(W.unb64u(cB.ck), msg.n - cB.n)), msg.content), 'C reads B\'s message with the chain the welcome gave, holding no E');
  ok(checkOf(() => W.openBox(welC.content.body, gkeys.B.secretKey)) === 'group_key', 'welcome C does not open with B\'s gkey');
  // The vault's optional D (§4.15): the door seeds of the open links, for an admin made after them.
  const vb = (pt) => { const x = W.sealBox('vault', gkeys.C.publicKey, gid, 1, pt); return { v: W.GROUP2_V, typ: 'vault', gid, epoch: 1, ...x }; };
  const k32 = W.b64u(seed('V')), dseed = W.b64u(seed('door seed'));
  ok(same(W.openBox(vb({ V: k32, L: { [C.did]: k32 }, D: [{ id: '0'.repeat(16), seed: dseed }] }), gkeys.C.secretKey).D, [{ id: '0'.repeat(16), seed: dseed }]) && W.openBox(vb({ V: k32, L: {} }), gkeys.C.secretKey).D === undefined, 'a vault box with D (door seeds) and one without both open');
  ok(checkOf(() => vb({ V: k32, L: {}, D: [] })) === 'group_message' && checkOf(() => vb({ V: k32, L: {}, D: [{ id: '0'.repeat(16), seed: dseed }, { id: '0'.repeat(16), seed: dseed }] })) === 'group_message' && checkOf(() => vb({ V: k32, L: {}, X: 1 })) === 'group_message', 'a vault box: D empty, an id twice, an unknown key: group_message');
  const a = W.openAnswer(H(F.answer.bytes), { gkeySecret: gkeys.C.secretKey, gid, reply: F.group.reply });
  ok(a.link === F.group.link && same(a.content, F.answer.content) && W.verifyContent(a.content, a.content.chain, F.t0).original === A.did, 'the answer opens with C\'s gkey, signed by A');
  const b = a.content.body;
  ok(b.welcome === welC.seq && same(W.openEntry(H(welC.entry), topic, W.unb64u(b.mk)), welC.content), 'the answer\'s message key opens the welcome');
  ok(Buffer.from(W.unb64u(b.hk)).equals(Buffer.from(K[1].HK)) && Buffer.from(W.unb64u(b.write)).equals(Buffer.from(K[1].W.seed)), 'the answer carries the epoch\'s header key and write seed');
  const d = W.openDoor(H(F.door.bytes), { doorSecret: W.boxKey(seed('door seed')).secretKey, gid, door: F.group.door });
  ok(same(d.content, F.door.content) && W.verifyJoin(d.content, F.t0).original === C.did && d.content.body.kind === 'agent', 'the door request opens with the door key; the join verifies under the chain it carries');
  ok(checkOf(() => W.openDoor(H(F.door.bytes), { doorSecret: W.boxKey(seed('door seed')).secretKey, gid, door: 'd/' + '0'.repeat(32) })) === 'group_key', 'a door request moved to another door does not open');
  ok(H(F.door.bytes).length <= W.MAX_DOOR && H(F.door.bytes).length === 2 + 8 + 1120 + 24 + 16 + Math.ceil((canonicalize(F.door.content).length + 1) / 256) * 256, 'door request: 0x02 0x04, link id, X-Wing ciphertext, nonce, padded body, tag');
}

// ================================================================ letters: symmetric, KEM, none for the kicked
{
  const ep = F.entries.find((x) => x.label === 'letters').content.body;
  const a = W.openLetter(ep.letters, seed('L A'), gid, 2);
  ok(a && Buffer.from(a.E).equals(Buffer.from(E2)) && Buffer.from(a.V).equals(Buffer.from(V)), 'A (an admin): E2 and V from its symmetric letter');
  const c = W.openLetter(ep.letters, seed('L C'), gid, 2, gkeys.C.secretKey);
  ok(c && Buffer.from(c.E).equals(Buffer.from(E2)) && Buffer.from(c.L).equals(Buffer.from(seed('L C fresh'))) && c.V === null, 'C: a fresh L and E2 from its KEM letter, no V');
  ok(W.openLetter(ep.letters, seed('L B'), gid, 2) === null, 'B (kicked): no letter');
  ok(checkOf(() => W.openLetter(ep.letters, seed('L C'), gid, 2, gkeys.A.secretKey)) === 'group_key', 'a KEM letter does not open with another gkey');
  const m2 = F.entries.find((x) => x.label === 'msg epoch 2');
  ok(checkOf(() => W.openHeader(H(m2.entry), topic, K[1].HK)) === 'group_key' && W.openHeader(H(m2.entry), topic, W.epochKeys(c.E, gid).HK).n === 0, 'an epoch 2 entry: closed to epoch 1\'s key, open with the letter\'s E2');
}

// ================================================================ the invite and its code
{
  const i = F.invite;
  ok(W.checkInvite(i.invite, F.t0) === i.invite && same(W.parseInviteLong(i.long, F.t0), i.invite), 'the invite verifies offline under the admin\'s genesis; the long form round-trips');
  ok(/^GRP-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(i.code) && W.normaliseGroupCode(i.code) === i.code.slice(4).replace('-', ''), `the code ${i.code}`);
  ok(W.groupCodeHash(i.code) === i.code_hash && W.groupCodeHash(i.code.toLowerCase().replace(/-/g, ' ')) === i.code_hash && i.link === 'https://sigelo.io/join#' + i.code, 'code hash: shown, lower case or spaced alike; the link carries it in the fragment');
  ok(W.isGroupCode(i.code) && !W.isGroupCode(i.code.slice(4)) && W.normaliseGroupCode('GRP-7Q4K-M2XD-4WXN') === '7Q4KM2XD4WXN', 'GRP prefix required; a relay tag kept');
  ok(W.checkCard(F.card.body) && checkOf(() => W.checkCard({ ...F.card.body, colour: 1 })) === 'group_message', 'the card: a closed table');
  const ib = { ...i.invite.body, moved_from: '0'.repeat(32) };
  ok(checkOf(() => W.checkInvite({ ...i.invite, body: ib }, F.t0)) === 'group_sig', 'moved_from is a field of the invite (signed: an added one breaks the signature)');
}

// ================================================================ refusals: check and exact message
{
  const E = (label) => F.entries.find((x) => x.label === label);
  for (const r of F.refusals) {
    let got;
    if (r.body && r.now !== undefined) got = err(() => W.checkFresh(r.body, r.now));
    else if (r.body) got = err(() => W.checkBody(r.body));
    else if (r.content && r.chain) got = err(() => (r.content.body.typ === 'create' ? W.verifyCreate : W.verifyContent)(r.content, r.chain, r.content.body.iat));
    else if (r.content) got = err(() => W.checkContent(r.content));
    else if (r.entry) {
      const x = E(r.entry), b = H(x.entry);
      if (r.xor) b[r.xor[0] < 0 ? b.length + r.xor[0] : r.xor[0]] ^= r.xor[1];
      const tp = r.topic ?? topic;
      got = err(() => (r.step === 'header' ? W.openHeader(b, tp, r.key ? K[1].HK : K[x.epoch].HK) : W.openEntry(b, tp, H(x.mk))));
    } else if (r.door) got = err(() => W.openDoor(H(F.door.bytes), { doorSecret: gkeys.C.secretKey, gid, door: F.group.door }));
    else if (r.invite === true) got = err(() => W.checkInvite(F.invite.invite, r.now));
    else if (r.invite) got = err(() => W.checkInvite(r.invite, r.now));
    else if (r.code) got = err(() => W.normaliseGroupCode(r.code));
    else if (r.card) got = err(() => W.checkCard(r.card));
    ok(got && got.check === r.check && got.message === r.message, `refusal "${r.case}": ${got ? `${got.message}` : 'accepted'}; expected ${r.message}`);
  }
  // A few by their literal text, so a change to the messages shows here as well as in the fixture.
  const lit = Object.fromEntries(F.refusals.map((r) => [r.case, r.message]));
  ok(lit['an unknown key'].endsWith('; not allowed colour') && lit['the reserved typ call'] === 'group_message: not a sigelo-group/2 body: typ call is reserved', 'closed tables: an unknown key and a reserved typ refused by name');
  ok(lit['a role grant without the agent flag'] === 'group_message: not a sigelo-group/2 body: a role is {v, typ, gid, mid, iat, from, epoch, at, member, role, agent}; missing agent', 'a role grant carries the agent flag');
  ok(lit['iat 10 minutes ahead'] === 'group_stale: iat is 600 s ahead of now, at most 300', 'the time window');
  ok(F.refusals.length >= 50, `${F.refusals.length} refusals in the fixture`);
}

// ================================================================ who may sign what
{
  for (const r of F.rules) {
    const got = err(() => W.authorize(r.body, r.ctx));
    ok(r.ok ? got === null : got && got.check === r.check && got.message === r.message, `rule "${r.case}": ${got ? got.message : 'allowed'}`);
  }
  const ruled = (k) => F.rules.find((r) => r.case.startsWith(k));
  ok(ruled('the owner makes an agent moderator').ok && ruled('an admin makes an agent moderator').ok, 'an agent may be moderator, granted by the owner or an admin');
  ok(ruled('the owner makes its own agent admin').ok && ruled('the owner unmakes an agent admin').ok, 'the owner\'s own agents may be admin, granted (and unmade) by the owner');
  ok(ruled('an admin makes an agent admin').check === 'group_role' && ruled('an admin makes an agent admin').message === 'group_role: a role body making or unmaking an admin needs the owner', 'an admin cannot make an agent admin');
  ok(ruled('an admin unmakes an agent admin').check === 'group_role', 'an admin cannot unmake an agent admin');
  ok(W.AGENT_ROLES.admin === 'owner' && W.AGENT_ROLES.moderator === 'admin' && Object.isFrozen(W.AGENT_ROLES), 'AGENT_ROLES: admin by the owner, moderator by an admin');
  // The agent-flagged admin grant on its own: the owner passes, an admin does not, a false flag never.
  const grant = { typ: 'role', member: C.did, role: 'admin', agent: true }, tgtC = { did: C.did, role: 'member', kind: 'agent' };
  ok(checkOf(() => W.authorize(grant, { role: 'owner', self: A.did, target: tgtC })) === 'accepted' && checkOf(() => W.authorize(grant, { role: 'admin', self: B0.did, target: tgtC })) === 'group_role'
    && checkOf(() => W.authorize({ ...grant, agent: false }, { role: 'owner', self: A.did, target: tgtC })) === 'group_role', 'agent-flagged admin grant: valid only signed by the owner, and only flagged truly');
}

// ================================================================ units
{
  ok(W.unb64u('AA') !== null && W.unb64u('AB') === null && W.unb64u('AA==') === null && W.unb64u('A+') === null, 'base64url: unpadded and canonical only');
  ok(checkOf(() => W.decodeJcs(new TextEncoder().encode('{"a":1,"a":2}'), 'x')) === 'group_message' && checkOf(() => W.decodeJcs(new TextEncoder().encode('{"b":1, "a":2}'), 'x')) === 'group_message', 'a sealed body: duplicate keys and non-canonical JSON refused');
  ok(checkOf(() => W.sealEntry({ topic, epoch: 1, flags: W.FLAG.letters, write: K[1].W, HK: K[1].HK, hint: new Uint8Array(8), n: 0, mk: new Uint8Array(32), content: F.entries[0].content })) === 'group_entry', 'the letters flag needs the admin credential');
  const msg = F.entries.find((x) => x.label === 'msg');
  ok(checkOf(() => W.sealEntry({ topic, epoch: 2, write: K[2].W, HK: K[2].HK, hint: new Uint8Array(8), n: 0, mk: new Uint8Array(32), content: msg.content })) === 'group_epoch', 'a body of epoch 1 is not sealed under epoch 2');
  ok(checkOf(() => W.sealEntry({ topic, epoch: 1, write: K[1].W, HK: K[1].HK, hint: new Uint8Array(8), n: 0, mk: new Uint8Array(32), content: F.door.content })) === 'group_entry', 'a join never goes into the log');
  const state = F.entries.find((x) => x.label === 'state');
  ok(checkOf(() => W.sealEntry({ topic, epoch: 1, flags: W.FLAG.admin, write: AW[1], HK: K[1].HK, hint: new Uint8Array(8), n: 0, mk: new Uint8Array(32), content: state.content })) === 'group_entry', 'a state part is always kept');
  ok(checkOf(() => W.checkVote({ choices: [2] }, { options: ['a', 'b'], multi: false })) === 'group_message' && checkOf(() => W.checkVote({ choices: [0, 1] }, { options: ['a', 'b'], multi: false })) === 'group_message' && checkOf(() => W.checkVote({ choices: [0, 1] }, { options: ['a', 'b'], multi: true })) === 'accepted', 'a vote against its poll');
  ok(W.TYPS.length === 33 && W.TYPS.includes('task') && W.TYPS.includes('answer') && !W.TYPS.includes('call') && W.RESERVED.includes('call'), '33 body types (task the newest), call reserved');
}

// ================================================================ the state machine on forged rows (group2.mjs readRow)
{
  const { readRow, fresh, installEpoch } = (await import('./group2.mjs')).internals;
  const { B1 } = cast(), T0 = (await import('./gen-group2.mjs')).T0, now = T0 + 5000, E = seed('E1'), Kx = W.epochKeys(E, gid);
  const member = (G, d, role, chain, current = d) => { G.roster[d] = { current, name: role, kind: 'human', role, gkey: null, chain, since: 1 }; };
  const groupOf = () => { const G = fresh({ gid, topic, home: 'relay.sigelo.ai', owner: A.did, status: 'member', gkey: W.b64u(seed('gk')) }); installEpoch(G, 1, E); G.epoch = 1; member(G, A.did, 'owner', chains.A); return G; };
  const ctxOf = () => ({ me: { original: A.did, current: A.did, operators: new Set(), blocked: () => false }, now, items: [], auto: [] });
  let i = 0, seq = 10;
  const post = (n, signer, from, { chain, text = 'hi', mk } = {}) => {
    const body = { v: W.GROUP2_V, typ: 'msg', gid, mid: (++i).toString(16).padStart(16, '0'), iat: now, from, epoch: 1, at: seq, text };
    const content = { body, sig: signAs({ secret: signer.secret }, body), ...(chain && { chain }) };
    return W.sealEntry({ topic, epoch: 1, write: Kx.W, HK: Kx.HK, hint: W.senderHint(Kx.HK, B0.did), n, mk: mk ?? W.messageKey(W.chainStart(E, gid, B0.did), n), content });
  };
  // Burn: C, a member (it holds E, so W and HK), seals one row under B's hint at counter 4096 with a body under a junk key.
  {
    const G = groupOf(), ctx = ctxOf();
    member(G, B0.did, 'member', chains.B0); member(G, C.did, 'member', chains.C);
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(0, B0, B0.did) });
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(4096, C, C.did, { mk: new Uint8Array(32) }) });
    const rec = Object.values(G.chains[1])[0];
    for (let n = 1; n <= 5; n++) readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(n, B0, B0.did, { text: `hi ${n}` }) });
    ok(rec.n === 1 && ctx.items.length === 6 && (G.dropped.group_key ?? 0) === 1 && !G.dropped.group_history, `a forged row far ahead under another's hint moves no chain: B's next rows all read (chain at ${Object.values(G.chains[1])[0].n}, ${ctx.items.length} items, ${JSON.stringify(G.dropped)})`);
    // The same with C's own signature on a body that opens: refused (another member's chain), nothing moved either.
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(4096, C, C.did) });
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(6, B0, B0.did, { text: 'hi 6' }) });
    ok(Object.values(G.chains[1])[0].n === 7 && ctx.items.length === 7 && G.dropped.group_sig === 1, `a row that opens, signed by another member under B's hint: group_sig, B's chain unmoved (${JSON.stringify(G.dropped)})`);
  }
  // Rollback: B rotated B0 → B1 (the roster holds the chain with the rotation); a holder of the retired key B0 posts with the
  // chain before the rotation: refused, the roster keeps B1; B's real key posts on, with no chain.
  {
    const G = groupOf(), ctx = ctxOf();
    member(G, B0.did, 'member', chains.B1, B1.did);
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(0, B0, B0.did, { chain: chains.B0, text: 'by the retired key' }) });
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(1, B1, B1.did, { text: 'by B1' }) });
    ok(G.roster[B0.did].current === B1.did && G.roster[B0.did].chain.rotations.length === 1 && ctx.items.map((x) => x.content).join() === 'by B1' && G.dropped.group_sig === 1,
      `a chain without the rotation held: the retired key's post refused, the roster keeps the current key, its own posts read (${JSON.stringify([ctx.items.map((x) => x.content), G.dropped])})`);
    // A member's rotation carried in its post is taken (a chain that extends the one held).
    const H = groupOf(), hx = ctxOf();
    member(H, B0.did, 'member', chains.B0);
    readRow(H, hx, { lane: 0, seq: ++seq, bytes: post(0, B1, B1.did, { chain: chains.B1, text: 'rotated' }) });
    ok(H.roster[B0.did].current === B1.did && hx.items.length === 1, 'a chain that extends the one held: taken, its rotation kept');
  }
  // A mid used again once seen let it go (SEEN_MAX is shared by every body): a message whose mid the history holds is refused.
  {
    const G = groupOf(), ctx = ctxOf();
    member(G, B0.did, 'member', chains.B0);
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(0, B0, B0.did, { text: 'first' }) });
    const mid = G.history[0].mid;
    delete G.seen[mid];
    i--;
    readRow(G, ctx, { lane: 0, seq: ++seq, bytes: post(1, B0, B0.did, { text: 'again' }) });
    ok(G.history.length === 1 && G.history[0].mid === mid && G.history[0].text === 'first' && G.dropped.group_message === 1, 'a message reusing a mid the history holds: dropped, the first kept (G-9)');
  }
}
// ================================================================ who deletes whose message: the kick's ranks
{
  const del = { typ: 'delete', re: '0'.repeat(16) };
  const as = (role, authorRole) => checkOf(() => W.authorize(del, { role, self: 'did:me', author: 'did:other', authorRole }));
  ok(as('moderator', 'member') === 'accepted' && as('moderator', 'moderator') === 'group_role' && as('moderator', 'admin') === 'group_role' && as('admin', 'moderator') === 'accepted'
    && as('admin', 'admin') === 'group_role' && as('admin', 'owner') === 'group_role' && as('owner', 'admin') === 'accepted' && as('member', 'member') === 'group_role' && as('moderator', null) === 'accepted',
    'delete of another\'s message: a moderator a member\'s, an admin a moderator\'s, the owner an admin\'s; nobody the owner\'s');
}

// ================================================================ a file post from a CLI or an MCP server (sigelo-agent group send --file)
{
  const G2 = await import('./group2.mjs');
  ok(G2.fileType('a.PDF') === 'application/pdf' && G2.fileType('p.jpeg') === 'image/jpeg' && G2.fileType('notes') === 'application/octet-stream' && G2.fileType('x.tar.zst') === 'application/octet-stream',
    'fileType: the media type by the name\'s extension, any case; else application/octet-stream');
  const bad = async (data) => { try { await G2.sendFileData({ carrier: null, file: '/nonexistent/x.groups2.json', group: 'g', name: 'a.txt', data }); return 'accepted'; } catch (e) { return e.check; } };
  ok((await bad('aGk=')) === 'group_file' && (await bad('a+b/')) === 'group_file' && (await bad(42)) === 'group_file', 'sendFileData: data not unpadded base64url: group_file, before the groups file is read');
  ok(W.unb64u(Buffer.from('the minutes\n').toString('base64url'))?.length === 12, 'sendFileData\'s data: Node\'s base64url is what home-wire reads');
  const dir = async (size) => { try { await G2.sendDirect({ carrier: null, file: '/nonexistent/x.groups2.json', group: 'g', name: 'a.bin', size, sha256: '0'.repeat(64), id: '1'.repeat(32), list: '2'.repeat(64) }); return 'accepted'; } catch (e) { return e.check; } };
  ok((await dir(8 * 2 ** 20)) === 'group_file' && (await dir(12)) === 'group_file', 'sendDirect: a file of 8 MiB or less is refused (it goes into the log), before the groups file is read');
  const big = { name: 'a.bin', size: 8 * 2 ** 20 + 1, sha256: '0'.repeat(64), type: 'application/octet-stream', id: '1'.repeat(32), chunk: W.CHUNK, chunks: 9, list: '2'.repeat(64) };
  const body = (f) => { try { W.checkBody({ v: W.GROUP2_V, typ: 'msg', gid: '3'.repeat(32), mid: '4'.repeat(16), iat: 1, from: A.did, epoch: 1, at: 0, file: f }); return 'ok'; } catch (e) { return e.check; } };
  ok(body(big) === 'ok' && body({ ...big, chunks: 8 }) !== 'ok' && body({ ...big, size: 100 }) !== 'ok', 'a direct file (sendDirect\'s manifest) passes the wire past 8 MiB only, its chunks the size\'s');
}

// ================================================================ a reply to a photo, a voice message, a file or a GIF (the operator: "reply to files or
// pictures still doesn't work … in the group"): re names the message by its mid whatever it holds; a file may answer one too.
{
  const now = 1798000000, base = { v: W.GROUP2_V, typ: 'msg', gid, iat: now, from: A.did, epoch: 1, at: 3 };
  const fileOf = (name, type, size) => ({ name, size, sha256: 'ab'.repeat(32), type, parts: Array.from({ length: Math.ceil(size / W.BLOB_PART) }, (_, k) => (k + 1).toString(16).padStart(16, '0')) });
  const files = [fileOf('IMG_5.jpg', 'image/jpeg', 300000), fileOf('voice-20261227-101501.webm', 'audio/webm', 9000), fileOf('agenda.pdf', 'application/pdf', 12), fileOf('wave-3-3.gif.mp4', 'video/mp4', 40000)];
  const checks = files.map((f, k) => [checkOf(() => W.checkBody({ ...base, mid: `a${k}`.padEnd(16, '0'), file: f })), checkOf(() => W.checkBody({ ...base, mid: `b${k}`.padEnd(16, '0'), text: 'nice', re: `a${k}`.padEnd(16, '0') }))]);
  const fileReply = checkOf(() => W.checkBody({ ...base, mid: 'c'.repeat(16), file: files[2], text: 'the agenda', re: 'a0'.padEnd(16, '0') }));
  const badRe = checkOf(() => W.checkBody({ ...base, mid: 'd'.repeat(16), text: 'nice', re: 'A0' }));
  ok(checks.every(([a, b]) => a === 'accepted' && b === 'accepted') && fileReply === 'accepted' && badRe !== 'accepted',
    `a reply by mid to a photo, a voice message, a file and a GIF in the log; a file (with its caption) answering one; re not a mid refused (${JSON.stringify([checks, fileReply, badRe])})`);
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
