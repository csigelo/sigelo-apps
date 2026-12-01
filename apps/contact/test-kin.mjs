// SPDX-License-Identifier: AGPL-3.0-only
// kin.mjs: a sibling (another worker of my operator) proven by the operator attestation AND the
// recovery commitment; a forged bundle copying the commitment, an expired attestation, another
// operator's agent, my operator, myself, an attested agent of another seed, the operator's own view.
//   node apps/contact/test-kin.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { attest, did as didOf, keygen } from 'sigelo';
import { keeperRoot, recoveryCommitment } from 'sigelo/dist/keys.js';
import { operatorAttestation, operatorIdentity, workerIdentity } from './enrol.mjs';
import { OPERATOR_CTX, kin } from './kin.mjs';

let count = 0;
const fails = [];
const ok = (cond, what, x) => { count++; if (!cond) fails.push(`${what}${x === undefined ? '' : ` (${JSON.stringify(x)})`}`); };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-kin-test/0 ${l}`).digest());
const now = Date.parse('2026-11-27T12:00:00Z') / 1000, DAY = 86400;
const pub = ({ secret, ...rest }) => rest;   // a bundle as a peer shows it (the file's secret aside)

// An operator from its seed S: its root identity, K_1, and worker i attested (enrol.mjs, as ENROL.md places it).
function operatorOf(label) {
  const S = seed(label), op = operatorIdentity(S, 0), K = keeperRoot(S, 1), recovery = recoveryCommitment(S);
  const opDid = didOf(op.genesis);
  const worker = (i, { iat = now - 60, days = 90 } = {}) => {
    const w = workerIdentity({ K, i, n: 0, recovery });
    const sub = didOf(w.genesis);
    const a = operatorAttestation({ secret: Buffer.from(op.secret, 'hex'), iss: opDid, sub, relay: 'relay.test', now: iat, days });
    return { ...w, v: 'sigelo/0', typ: 'bundle', bindings: [], attestations: [a], issuers: [op.genesis], did: sub };
  };
  return { S, op: { ...op, typ: 'bundle', bindings: [], did: opDid }, opDid, recovery, worker };
}

const A = operatorOf('alice'), B = operatorOf('bob');
const w0 = A.worker(0), w1 = A.worker(1), w2 = A.worker(2, { iat: now - 91 * DAY });
ok(w0.did !== w1.did && w0.genesis.recovery === A.recovery && w1.genesis.recovery === A.recovery, 'two workers of one seed: two DIDs, one recovery commitment');

// A sibling: both checks hold.
let r = kin({ me: w0, peer: pub(w1), now });
ok(r.kin === true && r.operator === A.opDid && r.did === w1.did && r.exp === w1.attestations[0].body.exp && r.worker === undefined, 'a sibling: kin, my operator, its DID, until the attestation expires', r);
r = kin({ me: w0, peer: pub(w1), now, operator: A.opDid, roster: { 0: { did: w0.did }, 1: { did: w1.did, original: w1.did } } });
ok(r.kin === true && r.worker === 1, 'with the operator pinned and a roster: worker 1', r);

// Self: my own bundle, or one that shares my chain.
ok(kin({ me: w0, peer: pub(w0), now }).reason === 'self', 'my own bundle: self');

// A forged bundle: a fresh key, my operator's commitment copied, my sibling's attestation and the operator genesis copied.
const f = keygen({ seed: seed('forger'), recovery: A.recovery, created: '2026-11-01T00:00:00Z', nonce: seed('forger nonce').slice(0, 16) });
const forged = { v: 'sigelo/0', typ: 'bundle', genesis: f.genesis, rotations: [], bindings: [], attestations: [w1.attestations[0]], issuers: [A.op.genesis] };
r = kin({ me: w0, peer: forged, now });
ok(r.kin === false && r.reason === 'no_attestation' && f.genesis.recovery === A.recovery, 'a forged bundle with the copied commitment and a copied attestation (sub not its chain): no_attestation', r);
// The forger signs an "operator attestation" itself: its issuer is not my operator.
const self = attest({ secret: f.secret, iss: f.did, sub: f.did, iat: now - 60, exp: now + DAY, ctx: OPERATOR_CTX, admission: 'invite', admission_by: f.did, claims: { relay: 'relay.test' } });
const g = keygen({ seed: seed('forger 2'), recovery: A.recovery, created: '2026-11-01T00:00:00Z', nonce: seed('forger 2 nonce').slice(0, 16) });
const selfAtt = attest({ secret: f.secret, iss: f.did, sub: g.did, iat: now - 60, exp: now + DAY, ctx: OPERATOR_CTX, admission: 'invite', admission_by: f.did, claims: { relay: 'relay.test' } });
r = kin({ me: w0, peer: { v: 'sigelo/0', typ: 'bundle', genesis: g.genesis, rotations: [], bindings: [], attestations: [selfAtt], issuers: [f.genesis] }, now });
ok(r.kin === false && r.reason === 'other_operator', 'the commitment copied, attested by the forger\'s own key: other_operator', r);
ok(self.body.sub === f.did, 'fixture');
// An attestation that claims my operator as iss but is signed by another key: discarded by §9, not kin.
const lie = { body: { ...w1.attestations[0].body, sub: g.did }, sig: selfAtt.sig };
r = kin({ me: w0, peer: { v: 'sigelo/0', typ: 'bundle', genesis: g.genesis, rotations: [], bindings: [], attestations: [lie], issuers: [A.op.genesis] }, now });
ok(r.kin === false && r.reason === 'no_attestation', 'iss my operator, signature not its key: discarded, no_attestation', r);

// Expired.
r = kin({ me: w0, peer: pub(w2), now });
ok(r.kin === false && r.reason === 'expired', 'a sibling whose attestation expired (90 days): expired', r);

// Another operator's agent; and one that copies my commitment besides.
r = kin({ me: w0, peer: pub(B.worker(0)), now });
ok(r.kin === false && r.reason === 'other_operator', 'another operator\'s worker: other_operator', r);

// Attested by my operator, another commitment (an agent "made mine" before enrolment: own, not kin).
const legacy = keygen({ seed: seed('legacy'), recovery: 'sha256:' + '1'.repeat(64), created: '2026-11-01T00:00:00Z', nonce: seed('legacy nonce').slice(0, 16) });
const la = operatorAttestation({ secret: Buffer.from(A.op.secret, 'hex'), iss: A.opDid, sub: legacy.did, relay: 'relay.test', now: now - 60 });
r = kin({ me: w0, peer: { v: 'sigelo/0', typ: 'bundle', genesis: legacy.genesis, rotations: [], bindings: [], attestations: [la], issuers: [A.op.genesis] }, now });
ok(r.kin === false && r.reason === 'commitment', 'my operator\'s attestation, a commitment not of its seed: commitment (both checks required)', r);

// My operator is not a sibling.
r = kin({ me: w0, peer: pub(A.op), now });
ok(r.kin === false && r.reason === 'operator', 'my operator: operator, not a sibling', r);

// The operator's own view: its worker is kin, operator = itself, the roster names i.
r = kin({ me: A.op, peer: pub(w1), now, roster: { 1: { did: w1.did } } });
ok(r.kin === true && r.operator === A.opDid && r.worker === 1, 'on the operator: its worker is kin, worker 1', r);
ok(kin({ me: B.op, peer: pub(w1), now }).reason === 'other_operator', 'another operator looking at my worker: other_operator');

// My operator's genesis missing from my file: taken from the peer, only because its hash is the DID I name.
r = kin({ me: { ...w0, issuers: [] }, peer: pub(w1), now });
ok(r.kin === true && r.operator === A.opDid, 'my file lacks the operator genesis: the peer\'s copy, hash = my attestation\'s iss, is taken', r);
r = kin({ me: { ...w0, issuers: [] }, peer: pub(B.worker(0)), now });
ok(r.kin === false, 'and another operator\'s genesis is never taken as mine', r);

// Pinned to an operator I hold no attestation from (my own lapsed): no_operator.
ok(kin({ me: w2, peer: pub(w1), now, operator: A.opDid }).reason === 'no_operator', 'my own attestation lapsed, operator pinned: no_operator');
ok(kin({ me: w0, peer: pub(w1), now, operator: B.opDid }).reason === 'no_operator', 'pinned to another operator than the one attesting me: no_operator');

// No operator at all (a plain identity) and a peer with none.
const plain = keygen({ seed: seed('plain'), recovery: A.recovery, created: '2026-11-01T00:00:00Z', nonce: seed('plain nonce').slice(0, 16) });
const pb = { v: 'sigelo/0', typ: 'bundle', genesis: plain.genesis, rotations: [], bindings: [], attestations: [], issuers: [] };
ok(kin({ me: pb, peer: pub(w1), now }).reason === 'other_operator', 'a plain identity (no operator), the peer someone else\'s: other_operator');
ok(kin({ me: w0, peer: pb, now }).reason === 'no_attestation', 'a peer with my commitment and no attestation: no_attestation');

// Broken inputs.
ok(kin({ me: w0, peer: { ...pub(w1), genesis: { ...w1.genesis, key: 'x' } }, now }).reason === 'peer_bundle', 'a malformed peer bundle: peer_bundle');
let threw = false; try { kin({ me: w0, peer: pub(w1), now: 1.5 }); } catch { threw = true; }
ok(threw, 'now not an integer: thrown');

for (const x of fails) console.log('FAIL ' + x);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
