// SPDX-License-Identifier: AGPL-3.0-only
/**
 * sigelo-spend — who signs for the keeper's owners (policychange.ts) and approvers (approval.ts), against
 * the newest chain this keeper has seen for each. Pure but for the record it is handed.
 */
import { canonicalize, did as didOf, verify, type Bundle, type Genesis, type Rotation } from 'sigelo';

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The newest chain this keeper has verified for each signer (an owner or an approver), by its original
 * DID: the rotations on its path (service.ts keeps them in signer-chains.json beside policy.json).
 * A bundle cut short to a key its signer rotated away from verifies by itself; against this record it
 * resolves past that key, and the request is refused (as licence.ts does for the vendor).
 */
export interface SignerChains {
  seen: (original: string) => Rotation[] | undefined;
  /** A verified chain through a listed DID, longer than the one seen: kept. */
  remember: (original: string, rotations: Rotation[]) => void;
}
export type Signer = { ok: true; current: string; chain: string[]; genesis: Genesis; nodes: Genesis[] } | { ok: false; reason: string };

/**
 * The signer's bundle verified OFFLINE (SPEC §9 step 3), then against the newest chain seen for its
 * original DID: the union of both must end at the bundle's own current DID (only a recovery rotation
 * supersedes a seen chain, SPEC §7.1). `listed(chain)`: whether the chain runs through a DID the
 * policy lists; only then is the chain remembered. → its current DID, its chain, the current genesis.
 */
export function signerChain(raw: unknown, now: number, chains: SignerChains | undefined, listed: (chain: string[]) => boolean): Signer {
  let current: string, chain: string[];
  try { ({ did: current, chain } = verify(raw as Bundle, now)); } catch (e) { return { ok: false, reason: `the bundle does not verify (${why(e)})` }; }
  const bundle = raw as Bundle, original = chain[0]!;
  let rotations = bundle.rotations;
  const seen = chains?.seen(original);
  if (seen !== undefined && seen.length > 0) {
    const have = new Set(seen.map((x) => canonicalize(x)));
    rotations = [...seen, ...bundle.rotations.filter((x) => !have.has(canonicalize(x)))];
    let all: string[], head: string;
    try { ({ did: head, chain: all } = verify({ ...bundle, rotations }, now)); } catch (e) {
      return { ok: false, reason: `${current}'s chain forks from the one this keeper has seen (${why(e)}) — refused; only a recovery rotation supersedes it` };
    }
    if (head !== current) {
      return { ok: false, reason: chain.every((d, i) => all[i] === d)
        ? `${current} is a key its identity rotated away from (this keeper has seen its chain go on to ${head}) — sign with the current key and send the whole chain`
        : `${current}'s chain forks from the one this keeper has seen (which ends at ${head}) — refused; only a recovery rotation supersedes it` };
    }
    chain = all;
  }
  const nodes = [bundle.genesis, ...rotations.map((r) => r.next_genesis)];
  const genesis = nodes.find((g: Genesis) => didOf(g) === current);
  if (genesis === undefined) return { ok: false, reason: `no genesis for ${current} in the bundle` };
  if (chains !== undefined && chain.length > 1 && listed(chain)) {
    const path = chain.slice(1).map((d, i) => rotations.find((x) => x.body.id === chain[i] && x.body.next === d && didOf(x.next_genesis) === d)!);
    if (path.length > (seen?.length ?? 0) || (seen !== undefined && path.some((x, i) => canonicalize(x) !== canonicalize(seen[i])))) chains.remember(original, path);
  }
  return { ok: true, current, chain, genesis, nodes };
}
