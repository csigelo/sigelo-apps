// SPDX-License-Identifier: AGPL-3.0-only
// "One of mine": is a peer agent a sibling, another worker of my operator (apps/agent/ENROL.md
// "Your agents recognise each other", THREAT-MODEL §2.11b)? Two checks, both required:
//   1. an operator attestation on the peer's chain (ctx sigelo-relay/operator, SPEC §5): sub a DID
//      of its chain, unexpired, its signature verified (SPEC §9 step 5) against the genesis whose
//      hash is the issuer's DID, and that issuer is MY operator: the one my own identity carries an
//      unexpired operator attestation from (pinned at enrolment: `enrolled.operator`, when given);
//   2. the peer's governing recovery commitment is mine (every worker's genesis commits to the
//      operator's seed). The commitment is public (SPEC §7, a genesis may copy it): never enough alone.
// The DID-to-genesis binding is a hash, so the operator genesis the peer presents IS my operator's
// genesis whenever its DID is: an agent missing it takes it from the peer, checked so, once.
// App layer, not ts/: the core verifier reports and never judges (CLAUDE.md invariant 8); this is
// a judgement over two §9 results.
//   kin({ me, peer, now, operator?, roster? }) → { kin: true, operator, did, exp, worker? }
//                                              | { kin: false, reason, detail }
// me, peer: bundles (SPEC §8; an identity file is one, with its secret ignored). operator: the
// pinned operator DID. roster: { [i]: { did, original } } (me.local.keeper.json workers), for `worker`.
// On the operator itself (no operator attestation, the peer attested by a DID of its chain) the
// answer is the same, operator = me. Reasons: peer_bundle, my_bundle, self, no_operator, operator,
// expired, other_operator, no_attestation, commitment.
import { verify, did as didOf } from 'sigelo';

export const OPERATOR_CTX = 'sigelo-relay/operator';
const no = (reason, detail) => ({ kin: false, reason, detail });
const bundleOf = (x) => ({ v: 'sigelo/0', typ: 'bundle', genesis: x.genesis, rotations: x.rotations ?? [], bindings: [], attestations: x.attestations ?? [], issuers: x.issuers ?? [] });
const raw = (b) => (b.attestations ?? []).map((a) => a?.body).filter((x) => x?.ctx === OPERATOR_CTX && typeof x.iss === 'string');

export function kin({ me, peer, now, operator, roster } = {}) {
  if (!Number.isSafeInteger(now)) throw new TypeError('kin: now must be Unix seconds');
  let p;
  try { p = verify(bundleOf(peer ?? {}), now); } catch (e) { return no('peer_bundle', `the peer's bundle does not verify: ${e.message}`); }
  const mine = bundleOf(me ?? {});
  // My operator's genesis, if my file lacks it: from the peer, only under the DID I already name.
  const want = new Set([operator, ...raw(mine).map((b) => b.iss)].filter(Boolean)), have = new Set(mine.issuers.map((g) => { try { return didOf(g); } catch { return null; } }));
  for (const g of p && peer?.issuers ? peer.issuers : []) {
    let d; try { d = didOf(g); } catch { continue; }
    if (want.has(d) && !have.has(d)) { mine.issuers = [...mine.issuers, g]; have.add(d); }
  }
  let m;
  try { m = verify(mine, now); } catch (e) { return no('my_bundle', `this identity does not verify: ${e.message}`); }
  if (p.chain.some((d) => m.chain.includes(d))) return no('self', `${p.did} is this identity`);
  // My operators: issuers of an unexpired operator attestation about me (§9 checked it), the pin
  // alone when there is one; and myself, for the operator's own check.
  const attesting = Object.entries(m.attestations).filter(([iss, bs]) => !m.chain.includes(iss) && bs.some((b) => b.ctx === OPERATOR_CTX)).map(([iss]) => iss);
  const ops = operator ? attesting.filter((d) => d === operator) : attesting;
  if (operator && ops.length === 0) return no('no_operator', `this identity holds no unexpired attestation from its operator ${operator}: renew it (enrol --here on the operator's side)`);
  const by = [...ops, ...m.chain];
  if (p.chain.some((d) => ops.includes(d))) return no('operator', `${p.did} is your operator, not a sibling`);
  const found = Object.entries(p.attestations).flatMap(([iss, bs]) => bs.filter((b) => b.ctx === OPERATOR_CTX && by.includes(iss)));
  if (found.length === 0) {
    const theirs = raw(bundleOf(peer));
    if (theirs.some((b) => by.includes(b.iss) && b.exp <= now)) return no('expired', `its attestation from ${ops[0] ?? m.did} has expired: the operator renews it`);
    if (ops.length === 0 && Object.values(p.attestations).flat().every((b) => b.ctx !== OPERATOR_CTX)) return no('no_operator', 'this identity has no operator and did not attest the peer');
    const other = Object.entries(p.attestations).find(([, bs]) => bs.some((b) => b.ctx === OPERATOR_CTX))?.[0];
    if (other) return no('other_operator', `its operator is ${other}, not ${ops[0] ?? m.did}`);
    return no('no_attestation', `no valid operator attestation from ${ops[0] ?? m.did} on ${p.did}'s chain (a copied one names another DID and is discarded)`);
  }
  if (m.recovery === null || p.recovery !== m.recovery) return no('commitment', `its recovery commitment ${p.recovery ?? 'none'} is not yours: not derived from your operator's seed`);
  const a = found.reduce((x, y) => (y.exp > x.exp ? y : x));
  const i = Object.entries(roster ?? {}).find(([, w]) => w && (p.chain.includes(w.did) || p.chain.includes(w.original)))?.[0];
  return { kin: true, operator: a.iss, did: p.did, exp: a.exp, ...(i !== undefined && { worker: Number(i) }) };
}
