// SPDX-License-Identifier: AGPL-3.0-only
// `sigelo-agent kin <did|name|bundle-file>`: is that agent another of my operator's (ENROL.md "Your
// agents recognise each other")? The check is apps/contact/kin.mjs: my operator's attestation on its
// chain AND my recovery commitment. A bundle file is checked here, offline. A DID or contact name is
// answered from what the contact's own operator proof showed when it came (carrier.mjs, the contact's
// `kin`), or, on the operator, from the roster: worker i derived from the words. The CLI and the MCP
// tool sigelo_kin print the same object.
import { existsSync, readFileSync } from 'node:fs';
import { did, parseBytes } from 'sigelo';
import type { Store } from './sigelo-agent.ts';
import { contactModule } from './sigelo-agent-contact.ts';

export type Kin = { kin: true; operator: string; did: string; exp?: number; worker?: number; via: 'bundle' | 'proof' | 'roster' }
  | { kin: false; reason: string; detail: string };
type KinLib = { kin: (o: { me: unknown; peer: unknown; now: number; operator?: string; roster?: Roster }) => Kin };
type Roster = Record<string, { did: string; original?: string }>;
type Contact = { name: string; did: string; chain?: string[]; current_did?: string; revoked?: boolean; kin?: { operator: string; exp: number } };

const json = <T>(f: string): T | null => { try { return JSON.parse(readFileSync(f, 'utf8')) as T; } catch { return null; } };
const base = (path: string): string => path.replace(/\.json$/, '');

/** target: a bundle file, a DID, a contact's name, or (the MCP tool) a bundle object. */
export async function check(path: string, s: Store, target: string | object, now: number): Promise<Kin> {
  const roster = json<{ workers?: Roster }>(`${base(path)}.keeper.json`)?.workers ?? {};
  const workerOf = (chain: string[]): number | undefined => { const e = Object.entries(roster).find(([, w]) => chain.includes(w.did) || (w.original !== undefined && chain.includes(w.original))); return e ? Number(e[0]) : undefined; };
  const me = { genesis: s.genesis, rotations: s.rotations, attestations: s.attestations, issuers: s.issuers };
  if (typeof target === 'object' || (!target.startsWith('did:') && existsSync(target))) {
    let peer: unknown = target;
    if (typeof target === 'string') try { peer = parseBytes(readFileSync(target)); } catch (e) { return { kin: false, reason: 'peer_bundle', detail: `${target} is not strict JSON (${(e as Error).message})` }; }
    const { kin } = await contactModule<KinLib>('kin');
    const pin = (s as Store & { enrolled?: { operator?: string } }).enrolled?.operator;
    const r = kin({ me, peer, now, ...(pin !== undefined && { operator: pin }), roster });
    return r.kin ? { ...r, via: 'bundle' } : r;
  }
  const cs = Object.values(json<{ contacts?: Record<string, Contact> }>(`${base(path)}.contacts.json`)?.contacts ?? {}).filter((c) => !c.revoked);
  const c = target.startsWith('did:') ? cs.find((x) => x.did === target || (x.chain ?? []).includes(target)) : cs.find((x) => x.name === target);
  const chain = c?.chain ?? (target.startsWith('did:') ? [target] : []), i = workerOf(chain);
  // On the operator: a roster DID is worker i, derived here from the words: the strongest proof.
  if (i !== undefined) return { kin: true, operator: did(s.rotations.at(-1)?.next_genesis ?? s.genesis), did: c?.current_did ?? chain.at(-1)!, worker: i, via: 'roster' };
  if (!c) return { kin: false, reason: 'not_contact', detail: `${target} is no contact here: give its bundle file (sigelo-agent bundle on it)` };
  if (c.kin && c.kin.exp > now) return { kin: true, operator: c.kin.operator, did: c.current_did ?? c.did, exp: c.kin.exp, via: 'proof' };
  return { kin: false, reason: 'no_proof', detail: `${c.name} has shown no proof of your operator yet: one of your agents sends it by itself once both are online; or give its bundle file` };
}

/** One plain line. */
export const line = (r: Kin, target: string): string => r.kin
  ? `your agent${r.worker !== undefined ? ` ${r.worker}` : ''}: ${r.did} (operator ${r.operator}${r.exp !== undefined ? `, until ${new Date(r.exp * 1000).toISOString().slice(0, 10)}` : ''}; checked by ${r.via === 'roster' ? 'derivation from your words' : 'its operator attestation and your recovery commitment'})`
  : `not your agent: ${target}: ${r.reason}: ${r.detail}`;
