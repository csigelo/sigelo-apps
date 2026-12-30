// SPDX-License-Identifier: AGPL-3.0-only
// The handover (handover.mjs, contract sigelo-handover/1; design/did-reuse.md): the snapshot's checks, the sealing at
// rest; then, on a loopback relay (the relay checkout beside apps/contact/, SIGELO_RELAY_DIR), Retire and Reuse end to
// end: worker 0 enrolled and paired with bob; the operator asks; the worker hands over and refuses everything after;
// the operator keeps the snapshot sealed; bob writes while no copy runs; the same DID placed again on another machine
// with the snapshot: bob's message waits for it there, and its answer reaches bob. Refused: a snapshot nobody asked for,
// one from another sender, the same again, one in a grant for another index (the identity taken, key only).
// What it carries beside the carrier's files (spooled messages, the host's files and its conversation) round-trips; a
// large snapshot goes in sealed parts over sigelo-file/0 (a 5 MiB one, end to end: kept as parts, placed again); a part
// changed or missing is refused; past the cap the log goes first, then it is refused with its line.
//   node apps/contact/test-handover.mjs   → ALL PASS (n)
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { did as didOf, keygen, rotate, sign } from 'sigelo';
import { keeperRoot, recoveryCommitment } from 'sigelo/dist/keys.js';
import { checkIdentity, complete, enrolPath, identityMessage, issue, accept as joinEnrol, operatorAttestation, revokeRotation, workerChain, workerIdentity } from './enrol.mjs';
import * as H from './handover.mjs';
import { makeInvite } from './invite.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-handover-test/0 ${l}`).digest());
const ident = (label) => keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) });
const hex = (b) => Buffer.from(b).toString('hex');
const S = seed('root S'), K = keeperRoot(S, 1), RECOVERY = recoveryCommitment(S), keeper = { K, recovery: RECOVERY };
const chainOf = (i, n) => { const w = workerChain(K, i, n, RECOVERY); return [w.genesis, ...w.rotations.map((r) => r.next_genesis)]; };
const NOW = () => Math.floor(Date.now() / 1000);

// ================================================================ the snapshot, unit
const w0 = workerChain(K, 0, 0, RECOVERY), w1 = workerChain(K, 0, 1, RECOVERY), other = workerChain(K, 1, 0, RECOVERY);
const files = (self = w0.original) => ({ store: JSON.stringify({ v: 'sigelo-contact/0', self, invites: {}, accepts: {}, contacts: { 'did:sigelo:zBob': { did: 'did:sigelo:zBob', chain: ['did:sigelo:zBob'] } } }),
  state: JSON.stringify({ v: 'sigelo-carrier/0', self, peers: {} }), log: '{"id":"x"}\n' });
const att = (sub, ctx = 'sigelo-relay/review') => { const k = ident('reviewer'), body = { v: 'sigelo/0', typ: 'attestation', iss: k.did, sub, iat: 1, exp: 2, ctx, claims: {} }; return { body, sig: sign(k.secret, body) }; };
const snapOf = (o = {}) => H.makeSnapshot({ id: 'a'.repeat(32), worker: 0, original: w0.original, signer: w0.did, now: NOW(), files: files(), identity: { attestations: [att(w0.original), att('did:sigelo:zOther'), att(w0.original, 'sigelo-relay/operator')], issuers: [], bindings: [] },
  sign: (b) => sign(w0.secret, b), ...o });
{
  const s = snapOf(), now = NOW(), g = chainOf(0, 0);
  ok(s.body.v === H.HANDOVER_V && s.body.typ === 'snapshot' && s.body.signer === w0.did && typeof s.sig === 'string', 'makeSnapshot: { body, sig }, signed by the worker\'s current DID');
  const b = H.checkSnapshot(s, { worker: 0, original: w0.original, geneses: g, now });
  ok(b.id === s.body.id, 'checkSnapshot: worker 0\'s, signed by a key of its chain: taken');
  ok(H.checkSnapshot(s, { worker: 0, original: w0.original, geneses: chainOf(0, 1), now }).id === s.body.id, 'the old key of the same index: taken under rotation 1\'s chain too');
  ok(checkOf(() => H.checkSnapshot(s, { worker: 1, original: w0.original, geneses: g, now })) === 'handover_index', 'a snapshot for another index: handover_index');
  ok(checkOf(() => H.checkSnapshot(s, { worker: 0, original: other.original, geneses: g, now })) === 'handover_did', 'for another DID: handover_did');
  ok(checkOf(() => H.checkSnapshot(s, { worker: 0, original: w0.original, geneses: chainOf(1, 0), now })) === 'handover_signer', 'signed by a key outside the chain: handover_signer');
  const forged = snapOf({ sign: (x) => sign(other.secret, x) });
  ok(checkOf(() => H.checkSnapshot(forged, { worker: 0, original: w0.original, geneses: g, now })) === 'handover_sig', 'another key\'s signature under the worker\'s DID: handover_sig');
  ok(checkOf(() => H.checkSnapshot(s, { worker: 0, original: w0.original, geneses: g, now, id: 'b'.repeat(32) })) === 'handover_id', 'an answer to another ask: handover_id');
  ok(checkOf(() => H.checkSnapshot(s, { worker: 0, original: w0.original, geneses: g, now: now - 600 })) === 'handover_time', 'dated in the future: handover_time');
  ok(checkOf(() => H.checkSnapshot(s, { worker: 0, original: w0.original, geneses: g, now: now + H.KEEP_S + 1 })) === 'handover_stale', 'older than 90 days: handover_stale');
  ok(checkOf(() => H.checkSnapshot({ ...s, extra: 1 }, { worker: 0, original: w0.original, geneses: g, now })) === 'handover_snapshot', 'another shape: handover_snapshot');
  const f = H.filesOf(b, { original: w0.original });
  ok(f.attestations.length === 1 && f.attestations[0].body.sub === w0.original && f.attestations[0].body.ctx !== 'sigelo-relay/operator' && f.log === '{"id":"x"}\n',
    'filesOf: the attestations about the same DID, without the operator\'s; the inbox log');
  const smuggled = snapOf({ files: files(other.original) });
  ok(checkOf(() => H.filesOf(smuggled.body, { original: w0.original })) === 'handover_smuggle', 'a snapshot carrying another identity\'s contacts: handover_smuggle');
  const log = hex(seed('x')).repeat(40000) + Array.from({ length: 20000 }, (_, i) => String(i * 7919 % 100003)).join(''), big = snapOf({ files: { ...files(), log } });
  ok(H.filesOf(big.body, { original: w0.original, part: () => null }).log === log || (H.hasParts(big.body) && big.parts.length > 0), 'a larger log: kept (inline when it packs small, else in parts)');
  // Sealed at rest under K for worker i.
  const sealed = H.seal(s, K, 0), back = H.open(sealed, K, 0);
  ok(back.sig === s.sig && back.body.data === s.body.data && !sealed.includes(s.body.data.slice(0, 40)), 'seal / open: the same snapshot, nothing of it in clear');
  ok(checkOf(() => H.open(sealed, K, 1)) === 'handover_sealed' && checkOf(() => H.open(sealed, keeperRoot(S, 2), 0)) === 'handover_sealed', 'opened for another worker, or with another keeper root: handover_sealed');
  ok(H.readMessage(H.askMessage({ id: 'c'.repeat(32), worker: 0, original: w0.original }))?.typ === 'ask' && H.readMessage({ v: H.HANDOVER_V, typ: 'ask', id: 'x' }) === null
    && H.readMessage(H.refusedMessage({ id: 'c'.repeat(32), worker: 0, check: 'handover_too_large', detail: 'big' }))?.check === 'handover_too_large', 'readMessage: ask, refused; any other shape null');
  // In the grant: taken with the identity; one for another index refused alone (the identity still taken).
  const op = ident('operator'), w = workerChain(K, 0, 1, RECOVERY), a = operatorAttestation({ secret: op.secret, iss: op.did, sub: w.original, relay: 'relay.test', now });
  const id = workerIdentity({ K, i: 0, n: 1, recovery: RECOVERY, attestation: a, issuer: op.genesis }), invite = makeInvite({ did: op.did, relay: 'relay.test', now }).text;
  const opC = { did: op.did, current_did: op.did, current_key: op.genesis.key, chain: [op.did] };
  const got = checkIdentity(identityMessage(id, invite, 0, null, null, s), { operator: opC, relay: 'relay.test', now });
  ok(got.handover?.files.attestations.length === 1 && got.handover_refused === null && got.did === w.did, 'a grant with the snapshot of rotation 0 for rotation 1: the snapshot taken with the identity');
  const wrong = checkIdentity(identityMessage(id, invite, 1, null, null, s), { operator: opC, relay: 'relay.test', now });
  ok(wrong.handover === null && wrong.handover_refused?.check === 'handover_index' && wrong.did === w.did, 'a grant whose snapshot is another index\'s: the snapshot refused, the identity taken (key only)');
  const sm = checkIdentity(identityMessage(id, invite, 0, null, null, smuggled), { operator: opC, relay: 'relay.test', now });
  ok(sm.handover === null && sm.handover_refused?.check === 'handover_smuggle', 'a grant whose snapshot holds another DID\'s contacts: refused (handover_smuggle)');
  // answer(): who the operator is comes from attestations that verify (store.mjs operatorsOfBundle). A planted one (a junk
  // signature; one signed by the asker whose genesis the worker does not carry) makes the asker nobody; the genuine one,
  // unexpired or the last one ended (a lapsed worker), is its operator.
  {
    const me = ident('answer me'), mal = ident('answer mallory'), t = NOW();
    const opAtt = (k, exp, iat = t - 60) => { const body = { v: 'sigelo/0', typ: 'attestation', iss: k.did, sub: me.did, iat, exp, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: k.did, claims: { relay: 'r.test' } }; return { body, sig: sign(k.secret, body) }; };
    const fake = (asker, identity) => {
      const seen = { handed: 0, sent: 0 };
      const carrier = { takeHandovers: () => [{ from: asker.did, name: 'owner', content: H.askMessage({ id: 'ab'.repeat(16), worker: 0, original: me.did }) }],
        identity: () => ({ secret: me.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: me.genesis, rotations: [], bindings: [], attestations: identity.attestations, issuers: identity.issuers } }),
        contacts: () => ({ contacts: [{ did: asker.did, chain: [asker.did], name: 'owner' }] }),
        send: async () => { seen.sent++; }, handOver: async () => { seen.handed++; return { to: asker.did }; } };
      return { seen, run: () => H.answer({ carrier, identity, worker: 0 }) };
    };
    const cases = [
      ['a junk signature', { attestations: [{ body: opAtt(mal, 2, 1).body, sig: 'AAAA' }], issuers: [mal.genesis] }],
      ['signed by the asker, its genesis not carried', { attestations: [opAtt(mal, t + 86400)], issuers: [] }],
    ];
    for (const [what, identity] of cases) {
      const f = fake(mal, identity), r = await f.run();
      ok(r.handed === null && r.refused[0]?.check === 'handover_from' && f.seen.handed === 0 && f.seen.sent === 0, `answer: a planted operator attestation (${what}): the asker is not the operator, nothing handed over (${JSON.stringify(r.refused)})`);
    }
    const g = fake(mal, { attestations: [opAtt(mal, t + 86400)], issuers: [mal.genesis] }), gr = await g.run();
    ok(gr.handed?.to === mal.did && g.seen.handed === 1, 'answer: a genuine operator attestation, unexpired: its issuer is the operator, handed over');
    const l = fake(mal, { attestations: [opAtt(mal, t - 10, t - 1000), { body: opAtt(ident('answer other'), t - 5, t - 900).body, sig: 'AAAA' }], issuers: [mal.genesis] }), lr = await l.run();
    ok(lr.handed?.to === mal.did, 'answer: the last genuine one ended (a lapsed worker): still its operator; a later planted one does not hide it');
  }
  // Kept: the file, 0600; an ask runs out after 7 days.
  const d = mkdtempSync(join(tmpdir(), 'sigelo-handover-unit-')), kf = H.keptPath(join(d, 'me.local.json'));
  try {
    ok(kf === join(d, 'me.local.handover.json'), 'keptPath: x.json → x.handover.json');
    H.kept(kf, now, (x) => { x.workers['0'] = { id: 'a'.repeat(32), original: w0.original, n: 0, asked: now, exp: now + H.ASK_S }; });
    ok((statSync(kf).mode & 0o777) === 0o600 || process.platform === 'win32', 'the kept file is 0600');
    ok(H.stateOf(kf, 0, now).state === 'asked' && H.stateOf(kf, 0, now + H.ASK_S).state === 'none', 'an ask unanswered for 7 days is let go');
    // importFiles: the old copy's nodes (a cluster's: mirrored to, device messages, its list's) stay behind with the operator.
    const ct = (x) => ({ did: x, chain: [x] }), N1 = 'did:sigelo:zNode1', N2 = 'did:sigelo:zNode2', N3 = 'did:sigelo:zNode3', OP = 'did:sigelo:zOp', BOB = 'did:sigelo:zBob';
    const nf = { contacts: JSON.stringify({ v: 'sigelo-contact/0', self: w0.original, invites: {}, accepts: {}, contacts: { [BOB]: ct(BOB), [N1]: ct(N1), [N2]: ct(N2), [OP]: ct(OP) } }),
      carrier: JSON.stringify({ v: 'sigelo-carrier/0', self: w0.original, peers: { [BOB]: { outbox: [] }, [N1]: { outbox: [] }, [N2]: {}, [OP]: {} }, pending: [{ peer: N1 }, { peer: BOB }],
        mirror: { to: [N1], items: [{ x: 1 }], seq: {} }, devices: [{ from: N2, current_did: N2 }] }), log: null, attestations: [] };
    const paths = { store: join(d, 'n.contacts.json'), state: join(d, 'n.carrier.json') };
    const got = H.importFiles({ files: nf, paths, operator: OP }), st = JSON.parse(readFileSync(paths.state, 'utf8')), cs = JSON.parse(readFileSync(paths.store, 'utf8')).contacts;
    ok(got.contacts === 1 && Object.keys(cs).join() === BOB && Object.keys(st.peers).join() === BOB && st.pending.length === 1 && st.mirror === undefined && st.devices === undefined,
      `importFiles: only bob comes; the operator, the nodes, the mirror and device messages stay behind (${Object.keys(cs).join()})`);
    const s3 = { contacts: { [BOB]: ct(BOB), [N3]: ct(N3) } }, t3 = { peers: { [N3]: {} } };
    ok(H.withoutNodes(s3, t3, [N3]) === 1 && Object.keys(s3.contacts).join() === BOB && !t3.peers[N3], 'withoutNodes: the device list\'s nodes too (the worker leaves them out of its snapshot)');
  } finally { rmSync(d, { recursive: true, force: true }); }
}

// ================================================================ spool, host files, parts (unit)
const SESSION = JSON.stringify({ v: 1, id: 'abc-123', cwd: '/work/here', model: 'opus', effort: 'high', permissionMode: 'default', since: 1 });
const M1 = `${'1'.repeat(32)}.json`, M2 = `${'2'.repeat(16)}.${'3'.repeat(16)}.json`;
const extraOf = (more = {}) => ({ spool: { [M1]: '{"id":"m1","content":"held"}', [M2]: '{"id":"g1"}', 'bad name.json': 'x', ...more }, host: { session: SESSION, settings: '{"v":1,"name":"vps"}', transcript: '{"turn":1}\n', other: 'x' } });
const RANDOM = randomBytes(5 * 1024 * 1024).toString('base64');   // ~6.7 MiB of text that packs to ~5 MiB
{
  const now = NOW(), g = chainOf(0, 0);
  const s = snapOf({ extra: extraOf() }), f = H.filesOf(H.checkSnapshot(s, { worker: 0, original: w0.original, geneses: g, now }), { original: w0.original });
  ok(!H.hasParts(s.body) && Object.keys(f.spool).sort().join() === [M1, M2].sort().join() && f.host.session === SESSION && f.host.transcript === '{"turn":1}\n' && f.host.other === undefined,
    `spool and host files go with it (a bad name, an unknown file left out): ${Object.keys(f.spool).join()}, ${Object.keys(f.host).join()}`);
  ok(s.sizes.spool === 2 && s.sizes.host > 0 && s.sizes.transcript === 11 && s.sizes.parts === 0 && /2 spooled messages/.test(H.sizesLine(s.sizes)), `the size accounting: ${H.sizesLine(s.sizes)}`);
  const d = mkdtempSync(join(tmpdir(), 'sigelo-handover-files-'));
  try {
    const nf = { ...f, contacts: f.contacts, carrier: f.carrier };
    const paths = { store: join(d, 'n.contacts.json'), state: join(d, 'n.carrier.json'), log: join(d, 'n.inbox.log'), spool: join(d, 'n.spool'), transcript: (cwd) => join(d, 'claude', cwd.replace(/[^A-Za-z0-9]/g, '-')) };
    writeFileSync(join(d, 'keep.json'), 'x');
    const got = H.importFiles({ files: nf, paths });
    const tr = join(d, 'claude', '-work-here', 'abc-123.jsonl');
    ok(got.spool === 2 && readFileSync(join(d, 'n.spool', M1), 'utf8') === '{"id":"m1","content":"held"}' && readFileSync(join(d, 'n.session.json'), 'utf8') === SESSION
      && readFileSync(join(d, 'n.settings.json'), 'utf8') === '{"v":1,"name":"vps"}' && readFileSync(tr, 'utf8') === '{"turn":1}\n' && got.transcript && got.host.join() === 'session,settings',
      `importFiles: the spooled messages into its spool, the host's files beside it, the conversation where the SDK looks (${JSON.stringify(got)})`);
    writeFileSync(tr, 'mine');
    const again = H.importFiles({ files: nf, paths });
    ok(again.spool === 0 && !again.transcript && readFileSync(tr, 'utf8') === 'mine', 'never written over: a spooled message or a conversation already there stays');
  } finally { rmSync(d, { recursive: true, force: true }); }

  // Large: sealed under a key of its own, cut in parts (2 MiB here), each part's hash in the signed body.
  const L = snapOf({ extra: extraOf({ [`${'4'.repeat(32)}.json`]: RANDOM }), partMax: 2 * 1024 * 1024 }), parts = new Map(L.parts.map((p) => [createHash('sha256').update(p).digest('hex'), p]));
  ok(H.hasParts(L.body) && L.parts.length === 3 && L.body.parts.length === 3 && L.body.size >= 5 * 1024 * 1024 && L.body.data === undefined && JSON.stringify(L).length < 4096 && L.sizes.parts === 3,
    `a 5 MiB snapshot: in ${L.parts.length} parts, the message names them (${L.body.size} bytes; ${H.sizesLine(L.sizes)})`);
  ok(!Buffer.from(L.parts[0]).toString('latin1').includes('"contacts"') && !Buffer.concat(L.parts).toString('latin1').includes(RANDOM.slice(0, 64)), 'its parts are ciphertext');
  const Lb = H.checkSnapshot(L, { worker: 0, original: w0.original, geneses: g, now }), Lf = H.filesOf(Lb, { original: w0.original, part: (h) => parts.get(h) ?? null });
  ok(Lf.spool[`${'4'.repeat(32)}.json`] === RANDOM && Lf.host.session === SESSION, 'its parts read back, checked, opened: the same files');
  const bad = (h) => { const p = parts.get(h); if (!p || h !== Lb.parts[1].sha256) return p ?? null; const q = Uint8Array.from(p); q[1000] ^= 1; return q; };
  ok(checkOf(() => H.filesOf(Lb, { original: w0.original, part: bad })) === 'handover_part', 'a part changed in one byte: refused (handover_part)');
  ok(checkOf(() => H.filesOf(Lb, { original: w0.original, part: (h) => (h === Lb.parts[2].sha256 ? null : parts.get(h)) })) === 'handover_parts'
    && checkOf(() => H.filesOf(Lb, { original: w0.original })) === 'handover_parts', 'a part missing, or no parts here: refused (handover_parts)');
  // A body naming the right parts but another whole: its signature covers both, so only a key of the chain makes one;
  // even so it does not read.
  const W = { ...L.body, sha256: 'f'.repeat(64) }, Ws = { body: W, sig: sign(w0.secret, W) };
  ok(checkOf(() => H.filesOf(H.checkSnapshot(Ws, { worker: 0, original: w0.original, geneses: g, now }), { original: w0.original, part: (h) => parts.get(h) ?? null })) === 'handover_part', 'parts that are not the whole signed: refused');
  const tampered = { body: { ...L.body, parts: [L.body.parts[1], L.body.parts[0], L.body.parts[2]] }, sig: L.sig };
  ok(checkOf(() => H.checkSnapshot(tampered, { worker: 0, original: w0.original, geneses: g, now })) === 'handover_sig', 'the parts reordered in the body: its signature fails');
  const back = H.open(H.seal(L, K, 0), K, 0);
  ok(back.body.key === L.body.key && !H.seal(L, K, 0).includes(L.body.key), 'a large snapshot sealed at rest: its key never in clear');
  // Past the cap (4 MiB here, 64 MiB in use): the log goes first; still past it, refused with its line.
  const T = snapOf({ files: { ...files(), log: randomBytes(3 * 1024 * 1024).toString('base64') }, extra: extraOf(), totalMax: 2 * 1024 * 1024, partMax: 1024 * 1024 });
  ok(!H.filesOf(H.checkSnapshot(T, { worker: 0, original: w0.original, geneses: g, now }), { original: w0.original, part: () => null }).log && T.sizes.left.join() === 'transcript,log',
    `past the cap with its log: the conversation, then the log left out (${H.sizesLine(T.sizes)})`);
  let line = '';
  try { snapOf({ extra: extraOf({ [`${'4'.repeat(32)}.json`]: RANDOM }), totalMax: 4 * 1024 * 1024 }); } catch (e) { line = `${e.check}: ${e.message}`; }
  ok(/^handover_too_large: .*this agent's state is 5\.\d MiB packed, more than a handover carries \(4\.0 MiB\): it retires key only, its contacts must pair again$/.test(line), `past the cap without it: refused with its line (${line})`);
  ok(checkOf(() => H.checkSnapshot({ body: { ...L.body, size: H.TOTAL_MAX + 1, parts: [{ sha256: 'a'.repeat(64), size: H.TOTAL_MAX + 1 }] }, sig: L.sig }, { worker: 0, original: w0.original, geneses: g, now })) === 'handover_snapshot',
    'a body naming a part past PART_MAX: refused by its shape');
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flow, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(0);
}

// ================================================================ Retire, Reuse: the flow, on a loopback relay
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, HANDOVER_SEND, pathsFor } = await import('./carrier.mjs');
setTimeout(() => { console.log(`FAIL the run did not finish in 420 s (${count} checks so far)`); process.exit(1); }, 420000).unref();
const HOST = 'relay.test';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-handover-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: NOW, diskUsed: () => 0.1,
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 } },
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } },
    rate: { subscribe: { perSecond: 200, burst: 2560 }, network: { subscribe: { perSecond: 2000, burst: 20000 } } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
function agent(label, store, eps = endpoints) {
  const k = store ? null : ident(label);
  const a = { label, s: store ?? { v: 'sigelo/0', secret: hex(k.secret), genesis: k.genesis, rotations: [], attestations: [], issuers: [] } };
  a.did = didOf(a.s.genesis);
  a.carrier = new Carrier({ identity: () => ({ secret: Buffer.from(a.s.secret, 'hex'), bundle: { v: 'sigelo/0', typ: 'bundle', genesis: a.s.genesis, rotations: a.s.rotations, bindings: [], attestations: a.s.attestations, issuers: a.s.issuers } }),
    ...pathsFor(join(dir, `${a.label}.local.json`)), relay: HOST, shortRelay: HOST, registry: false, endpoints: eps, keep: true, backoff: [100, 400], retentionDays: 7 });
  return a;
}
const fileOf = (a) => enrolPath(join(dir, `${a.label}.local.json`));
const storeOf = (a) => JSON.parse(readFileSync(pathsFor(join(dir, `${a.label}.local.json`)).store, 'utf8'));
const failure = async (f) => { try { const r = await f(); return { check: 'accepted', message: 'accepted', offline: r?.offline }; } catch (e) { return e; } };
const workers = {};
// The machine's place(), as sigelo-agent's: the snapshot's files written first (the operator left out), the attestations
// it held added, every session afresh, then the pairing with the operator by the grant's invite.
const placer = (label) => async (x, { operator }) => {
  let took = null;
  if (x.handover) took = H.importFiles({ files: x.handover.files, paths: { ...pathsFor(join(dir, `${label}.local.json`)), spool: join(dir, `${label}.local.spool`), transcript: (cwd) => join(dir, 'claude', label, cwd.replace(/[^A-Za-z0-9]/g, '-')) }, operator: operator.did });
  const w = workers[label] = agent(label, x.handover ? { ...x.identity, attestations: [...x.identity.attestations, ...x.handover.files.attestations] } : x.identity);
  w.refused = x.handover_refused;
  if (took) w.carrier.freshEpochs({ retire: true });
  return { ...(await w.carrier.accept(x.invite, { name: operator.name, wait: 20 })), handover: took };
};
// Worker i placed on machine `temp` with issue({ … extra }): → { op, mc } (both sides' complete()).
async function place(owner, temp, i, n, name, extra = {}) {
  const inv = await issue({ carrier: owner.carrier, file: fileOf(owner), i, n, name, keeper, ...extra });
  const opDone = complete({ carrier: owner.carrier, file: fileOf(owner), keeper, wait: 90, until: (o) => o.placed.some((x) => x.id === inv.id) });
  const m = agent(temp);
  await joinEnrol({ carrier: m.carrier, file: fileOf(m), code: inv.short, name: 'owner', wait: 20, temp });
  const mc = await complete({ carrier: m.carrier, file: fileOf(m), temp, wait: 90, place: placer(name), until: (o) => o.placed.length > 0 });
  const op = await opDone;
  await m.carrier.stop();
  return { op, mc, inv };
}
// The text of the messages `a` has from `from`, read now.
const textsFrom = async (a, from, wait = 3) => (await a.carrier.inbox({ wait })).messages.filter((m) => m.from === from).map((m) => m.content);
try {
  const owner = agent('owner'), bob = agent('bob'), mallory = agent('mallory'), co = owner.carrier, kf = H.keptPath(join(dir, 'owner.local.json'));
  const first = await place(owner, 'vps-temp', 0, 0, 'vps');
  const vps = workers.vps;
  ok(first.mc.placed[0]?.did === w0.did && first.op.placed.length === 1, 'worker 0 placed on its first machine');
  // bob pairs with the worker; one message each way.
  const bi = await vps.carrier.invite({ name: 'bob' });
  await vps.carrier.start();
  const bp = await bob.carrier.accept(bi.code, { name: 'vps', wait: 20 });
  await vps.carrier.stop();
  ok(bp.status === 'connected', `bob paired with worker 0 (${bp.status})`);
  await bob.carrier.send(w0.original, 'hello vps');
  ok((await textsFrom(vps, bob.did)).includes('hello vps'), 'the worker got bob\'s first message');
  await vps.carrier.send(bob.did, 'hello bob');
  ok((await textsFrom(bob, w0.original)).includes('hello bob'), 'bob got the worker\'s answer');

  // The relay unreachable when the worker answers: its outboxes stay as they were, no snapshot waits to go behind its
  // back, nothing marked; the operator is told (handover_unsent) once it connects, and lets go of anything it kept.
  const a0 = await H.ask({ carrier: co, file: kf, i: 0, n: 0, original: w0.original, to: w0.original });
  await vps.carrier.inbox({ wait: 3 });
  await vps.carrier.stop();
  const dead = { [HOST]: { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } }, down = agent('vps', vps.s, dead);
  const q = await failure(() => down.carrier.send(bob.did, 'written while the relay was down'));
  ok(q.check !== 'accepted', `the relay down: a message to bob stays queued (${q.check})`);
  const ans0 = await H.answer({ carrier: down.carrier, identity: vps.s, worker: 0 });
  await down.carrier.stop();
  const st0 = JSON.parse(readFileSync(pathsFor(join(dir, 'vps.local.json')).state, 'utf8')), snap = (x) => x?.label === H.HANDOVER_LABEL && x.content?.typ === 'snapshot';
  ok(ans0.handed === null && ans0.refused[0]?.check === 'handover_unsent' && down.carrier.handedOver() === null && !st0.handed_over, `the relay down: not handed over, not marked (${JSON.stringify(ans0.refused)})`);
  ok(st0.peers[bob.did]?.outbox.some((x) => x.content === 'written while the relay was down'), 'the relay down: the message to bob still in its outbox');
  ok(!Object.values(st0.peers).some((e) => e.outbox.some(snap)) && !st0.pending.some((p) => snap(p.item)), 'the relay down: no snapshot left to go later');
  ok(st0.peers[owner.did]?.outbox.some((x) => x.label === H.HANDOVER_LABEL && x.content?.typ === 'refused' && x.content.id === a0.id), 'the operator is told handover_unsent at the next connection');
  // A snapshot the relay took after all, unacknowledged: the refusal after it lets it go at the operator.
  H.kept(kf, NOW(), (x) => { Object.assign(x.workers['0'], { sealed: 'x', at: NOW(), exp: NOW() + H.KEEP_S }); });
  ok(H.stateOf(kf, 0, NOW()).state === 'ready', 'a snapshot kept for the unsent ask (as if the relay had it)');
  await vps.carrier.inbox({ wait: 3 });
  ok((await textsFrom(bob, w0.original, 5)).includes('written while the relay was down'), 'the relay back: bob gets the message queued while it was down');
  // A stranger paired with the operator floods it with handover messages: none kept, so none pushes a real one out.
  const mi = await co.invite({ name: 'mallory' });
  await co.start();
  const mp = await mallory.carrier.accept(mi.code, { name: 'owner', wait: 20 });
  await co.stop();
  ok(mp.status === 'connected', `mallory paired with the operator (${mp.status})`);
  for (let k = 0; k < 10; k++) await mallory.carrier.send(owner.did, H.refusedMessage({ id: a0.id, worker: 0, check: 'handover_unsent', detail: 'flood' }), { label: H.HANDOVER_LABEL, internal: HANDOVER_SEND });
  const ibO = await co.inbox({ wait: 5 });
  const stO = JSON.parse(readFileSync(pathsFor(join(dir, 'owner.local.json')).state, 'utf8'));
  ok(!(stO.handovers ?? []).some((x) => x.from === mallory.did) && ibO.dropped?.handover_from === 10, `a stranger's handover messages: dropped, counted (${JSON.stringify(ibO.dropped)})`);
  const t0 = H.take({ carrier: co, file: kf, K, geneses: chainOf });
  ok(t0.refused[0]?.check === 'handover_unsent' && H.stateOf(kf, 0, NOW()).state === 'none', `handover_unsent: the operator lets the kept snapshot go (${JSON.stringify(t0)})`);

  // A key holder that does not sign the snapshot (a key agent's policy): the worker answers refused key_agent, never
  // leaves the ask waiting; nothing marked.
  const ak = await H.ask({ carrier: co, file: kf, i: 0, n: 0, original: w0.original, to: w0.original });
  await vps.carrier.inbox({ wait: 3 });
  const vc = vps.carrier, keyErr = Object.assign(new Error('policy_typ: "sigelo-handover/1" "snapshot" is not a body this agent signs'), { check: 'policy_typ' });
  const held = { takeHandovers: () => vc.takeHandovers(), contacts: () => vc.contacts(), send: (...x) => vc.send(...x), handOver: (x) => vc.handOver(x),
    identity: () => ({ ...vc.identity(), secret: undefined, sign: () => { throw keyErr; } }) };
  const ka = await H.answer({ carrier: held, identity: vps.s, worker: 0 });
  await vc.inbox({ wait: 3 });
  await co.inbox({ wait: 3 });
  const tk = H.take({ carrier: co, file: kf, K, geneses: chainOf });
  ok(ka.handed === null && ka.refused[0]?.check === 'key_agent' && vc.handedOver() === null && tk.refused.some((x) => x.check === 'key_agent') && H.stateOf(kf, 0, NOW()).entry?.id === ak.id && H.stateOf(kf, 0, NOW()).state === 'none',
    `the key holder refuses the snapshot: refused key_agent, told to the operator, nothing marked (${JSON.stringify([ka.refused, tk.refused])})`);

  // The worker's carrier (#handoverPeer): a contact named operator only by a planted attestation (a junk signature) in
  // the worker's bundle: its handover messages are dropped, counted, never taken.
  {
    const vi = await vps.carrier.invite({ name: 'mallory' });
    await vps.carrier.start();
    const vm = await mallory.carrier.accept(vi.code, { name: 'vps', wait: 20 });
    await vps.carrier.stop();
    const pb = { v: 'sigelo/0', typ: 'attestation', iss: mallory.did, sub: w0.original, iat: 1, exp: NOW() + 86400, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: mallory.did, claims: { relay: HOST } };
    vps.s.attestations.push({ body: pb, sig: 'AAAA' });
    for (let k = 0; k < 3; k++) await mallory.carrier.send(w0.original, H.askMessage({ id: String(k + 3).repeat(32), worker: 0, original: w0.original }), { label: H.HANDOVER_LABEL, internal: HANDOVER_SEND });
    const ibV = await vps.carrier.inbox({ wait: 5 }), tv = vps.carrier.takeHandovers();
    vps.s.attestations.pop();
    ok(vm.status === 'connected' && !tv.some((x) => x.from === mallory.did) && ibV.dropped?.handover_from === 3, `a planted operator attestation in the worker's bundle: the contact it names is no operator, its asks dropped (${JSON.stringify(ibV.dropped)})`);
  }

  // Retire, live: the operator asks; the worker hands over and stops.
  const a = await H.ask({ carrier: co, file: kf, i: 0, n: 0, original: w0.original, to: w0.original });
  ok(a.status === 'sent' && H.stateOf(kf, 0, NOW()).state === 'asked', `the operator asked worker 0 for its handover (${a.status})`);
  await vps.carrier.inbox({ wait: 3 });
  const ans = await H.answer({ carrier: vps.carrier, identity: vps.s, worker: 0 });
  ok(ans.handed?.to === owner.did && ans.handed.id === a.id && ans.refused.length === 0, `the worker handed over to its operator (${JSON.stringify(ans)})`);
  ok(vps.carrier.handedOver()?.to === owner.did, 'the worker\'s state says handed over, to whom');
  const s1 = await failure(() => vps.carrier.send(bob.did, 'still here?')), i1 = await failure(() => vps.carrier.inbox({ wait: 1 }));
  ok(s1.check === 'handed_over' && i1.check === 'handed_over', `after the handover it neither sends nor reads (${s1.check}, ${i1.check})`);
  await vps.carrier.stop();
  // Started again on the old machine: the same refusal, from the state file.
  const again = agent('vps', vps.s);
  ok((await failure(() => again.carrier.inbox({ wait: 1 }))).check === 'handed_over' && again.carrier.handedOver()?.id === a.id, 'started again, the old copy refuses: handed_over');
  // The operator keeps it sealed; a second copy of the same message, and one from mallory, are not taken.
  await co.inbox({ wait: 3 });
  const msgs = co.takeHandovers();
  const t1 = H.take({ carrier: co, file: kf, K, geneses: chainOf, msgs });
  ok(t1.ready.join() === '0' && H.stateOf(kf, 0, NOW()).state === 'ready', `the operator keeps worker 0's snapshot (${JSON.stringify(t1)})`);
  const kept = JSON.parse(readFileSync(kf, 'utf8')).workers['0'];
  ok(typeof kept.sealed === 'string' && !readFileSync(kf, 'utf8').includes('hello') && kept.exp - kept.at === H.KEEP_S, 'kept sealed under K, nothing in clear, for 90 days');
  const t2 = H.take({ carrier: co, file: kf, K, geneses: chainOf, msgs });
  ok(t2.ready.length === 0 && t2.dropped[0]?.check === 'handover_id', 'the same snapshot again: not taken (handover_id)');
  const t3 = H.take({ carrier: co, file: kf, K, geneses: chainOf, msgs: msgs.map((m) => ({ ...m, from: mallory.did })) });
  ok(t3.ready.length === 0 && t3.dropped.length === msgs.length, 'a snapshot from another sender: not taken');
  // The contact stays (a forget is for good: no pairing with that DID again): the new copy pairs again over it.

  // bob writes while no copy runs: the relay keeps it for the next copy.
  const bs = await bob.carrier.send(w0.original, 'are you there?');
  ok(bs.status === 'sent' || bs.status === 'queued', `bob wrote while no copy ran (${bs.status})`);

  // Reuse: the same DID placed on another machine with the snapshot (no rotation: it handed over cleanly).
  const sealed = JSON.parse(readFileSync(kf, 'utf8')).workers['0'].sealed;
  const second = await place(owner, 'new-temp', 0, 0, 'vps2', { handover: sealed });
  const v2 = workers.vps2, pl = second.mc.placed[0];
  ok(pl?.did === w0.did && pl.handover?.attestations === 0 && !v2.refused, `placed again: the same DID, with the snapshot (${JSON.stringify(pl)})`);
  const cs = storeOf(v2).contacts;
  ok(cs[bob.did] && !cs[bob.did].revoked && cs[owner.did] && !cs[owner.did].revoked, 'the new copy has bob (from the snapshot) and the operator (paired again)');
  ok(second.op.placed[0]?.did === w0.did, 'the operator filed it as before');
  const got = await textsFrom(v2, bob.did, 5);
  ok(got.includes('are you there?'), `bob's message from while no copy ran reached the new copy (${JSON.stringify(got)})`);
  await v2.carrier.send(bob.did, 'here again');
  ok((await textsFrom(bob, w0.original, 5)).includes('here again'), 'the new copy\'s answer reached bob: the same DID, no new pairing');

  // At most two handover messages kept per sender: the newest.
  for (let k = 0; k < 3; k++) await v2.carrier.send(owner.did, H.refusedMessage({ id: String(k).repeat(32), worker: 0, check: 'handover_too_large', detail: `n${k}` }), { label: H.HANDOVER_LABEL, internal: HANDOVER_SEND });
  await co.inbox({ wait: 3 });
  const per = co.takeHandovers().filter((m) => m.from === w0.original).map((m) => m.content.detail);
  ok(per.join() === 'n1,n2', `two kept per sender, the newest (${per.join()})`);

  // A grant whose snapshot is another index's: refused alone, the identity placed key-only.
  const forged = H.seal(snapOf({ worker: 1 }), K, 0);
  const third = await place(owner, 'third-temp', 0, 1, 'vps3', { handover: forged });
  ok(third.mc.placed[0]?.did === w1.did && workers.vps3.refused?.check === 'handover_index' && !storeOf(workers.vps3).contacts[bob.did], 'a grant with another index\'s snapshot: placed key-only, the snapshot refused');

  // A large handover, end to end: worker 2 with a 5 MiB spool, its host's files and conversation; in parts (2 MiB) over
  // sigelo-file/0 before the message; the operator keeps the parts as they came (ciphertext), the received files gone;
  // the reuse sends them to the new machine before the grant; the new copy has its spool, host files and conversation.
  const w2 = workerChain(K, 2, 0, RECOVERY);
  await place(owner, 'big-temp', 2, 0, 'big');
  const big = workers.big;
  const a2 = await H.ask({ carrier: co, file: kf, i: 2, n: 0, original: w2.original, to: w2.original });
  await big.carrier.inbox({ wait: 3 });
  const ans2 = await H.answer({ carrier: big.carrier, identity: big.s, worker: 2, extra: () => extraOf({ [`${'4'.repeat(32)}.json`]: RANDOM }), partMax: 2 * 1024 * 1024 });
  ok(ans2.handed?.id === a2.id && ans2.sizes?.parts === 3, `the worker handed over in 3 parts (${JSON.stringify(ans2.refused)}; ${ans2.sizes && H.sizesLine(ans2.sizes)})`);
  await big.carrier.stop();
  let t5 = { ready: [] };
  for (let k = 0; k < 6 && !t5.ready.includes(2); k++) { await co.inbox({ wait: 5 }); t5 = H.take({ carrier: co, file: kf, K, geneses: chainOf }); }
  const e2 = JSON.parse(readFileSync(kf, 'utf8')).workers['2'], pd = H.partsDir(kf);
  ok(t5.ready.includes(2) && e2.parts?.length === 3 && readdirSync(pd).filter((n) => e2.parts.includes(n)).length === 3, `the operator keeps it: sealed, its 3 parts beside (${JSON.stringify(t5)})`);
  ok(e2.parts.every((h) => H.receivedPath(co, h) === null), 'the parts as received are gone from its files folder (moved beside the kept handover)');
  const s2 = await place(owner, 'big-new-temp', 2, 0, 'big2', { handover: e2.sealed });
  const p2 = s2.mc.placed[0], sp2 = join(dir, 'big2.local.spool');
  ok(p2?.did === w2.did && p2.handover && !workers.big2.refused, `placed again with the large handover (${JSON.stringify(p2?.handover ?? workers.big2.refused)})`);
  ok(readFileSync(join(sp2, `${'4'.repeat(32)}.json`), 'utf8') === RANDOM && existsSync(join(sp2, M1)) && readFileSync(join(dir, 'big2.local.session.json'), 'utf8') === SESSION
    && readFileSync(join(dir, 'claude', 'big2', '-work-here', 'abc-123.jsonl'), 'utf8') === '{"turn":1}\n', 'the new copy has the spooled messages, the host\'s files and the conversation');
  // Let go: an ask, a revoke or a placement drops the entry; a part no entry names (or holds) goes with it.
  H.drop(kf, 2, NOW(), undefined, true);
  ok(readdirSync(pd).length === 3, 'dropped with hold (a reuse): its parts kept a day for the enrolment that sends them');
  H.kept(kf, NOW() + H.HOLD_S + 1);
  ok(readdirSync(pd).length === 0, 'the hold over: the parts deleted');

  // Revoke rotates (enrol.mjs revokeRotation): worker 2's next key published at its relay; its live copy, still on key 0,
  // is refused there from then on. A worker whose key a thief rotated first: not published (rotated_first), said why.
  await workers.big2.carrier.inbox({ wait: 1 });
  const rv = await revokeRotation({ carrier: co, keeper, i: 2, n: 0, relay: HOST, base: join(dir, 'owner.revoke-2') });
  ok(rv.published === true && rv.n === 1 && rv.did === workerChain(K, 2, 1, RECOVERY).did && !existsSync(join(dir, 'owner.revoke-2.carrier.json')), `revokeRotation: rotation 1 published at the relay, its files gone (${JSON.stringify({ ...rv, rotation: undefined, bundle: undefined })})`);
  await workers.big2.carrier.stop();
  const old2 = agent('big2', workers.big2.s), lo = await failure(() => old2.carrier.inbox({ wait: 2 }));
  ok(lo.check === 'bundle' || /bundle/.test(String(lo.offline ?? '')), `the old key logs in there no more (${lo.check ?? ''} ${String(lo.offline ?? lo.message).slice(0, 200)})`);
  await old2.carrier.stop();
  await place(owner, 'six-temp', 6, 0, 'six');
  const w6 = workerChain(K, 6, 0, RECOVERY), T = keygen({ seed: seed('thief next'), recovery: RECOVERY, created: '2026-10-01T00:00:00Z', nonce: seed('thief nonce').slice(0, 16) });
  const stolen = rotate({ genesis: w6.genesis, next_genesis: T.genesis, iat: NOW(), reason: 'voluntary', secret: w6.secret, next_secret: T.secret });
  const thief = agent('thief', { v: 'sigelo/0', secret: hex(T.secret), genesis: w6.genesis, rotations: [stolen], attestations: [], issuers: [] });
  await thief.carrier.inbox({ wait: 1 });
  await thief.carrier.stop();
  const rv6 = await revokeRotation({ carrier: co, keeper, i: 6, n: 0, relay: HOST, base: join(dir, 'owner.revoke-6') });
  ok(rv6.published === false && rv6.check === 'rotated_first' && /recover it offline/i.test(rv6.detail), `a thief that rotated first: not published, the offline recovery named (${rv6.check}: ${rv6.detail})`);

  for (const x of [owner, bob, mallory, again, ...Object.values(workers)]) await x.carrier.stop();
} finally {
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
}
report();
console.log(`ALL PASS (${count})`);
