// SPDX-License-Identifier: AGPL-3.0-only
// The adapter between the trust score and rental (trust.mjs, rental.mjs) and the orders (settle.mjs, slices M3 and M4;
// design/market.md §2, §7). The page and the watcher hand it their deals engine's reader (makeFacts({ source:
// D.factsSource })); a reader without an engine (the MCP tools) reads the same <base>.deals.json through settle.mjs factsOf.
//
// Shapes (settle.mjs factsOf): agreements by hash { body, sigs, bundles, status, order, at, paid_at?, accepted? },
// invoices by hash { agreement | null, status, state, order, iat, title, lines: [{ entry, qty }], seller, buyer, paid_at?,
// block? }; an hour rental's agreement also blocks: [{ block, up?, done?, missed? }] (unix seconds), facts by hash { body: { v: "sigelo-fact/0", kind: "missed", did, agreement, proof, iat }, sig, bundle }.
// hash: hex SHA-256 of JCS(the agreement's body, the invoice, the fact's body).
// Status words (§7, settle.mjs, agreement.mjs): an order's states STATES; an invoice's "invoiced", "paid", "expired".
// Done (trust D): the state done, or delivered and paid, or the buyer's signed sigelo-accepted/0 on `accepted`.
// Goods (no agreement) are orders all the same: their invoices name both parties and the order's state.
//
//   const F = makeFacts({ carrier, base?, source? })   source: () => that object, with source.issue (the deals engine's)
//   F.agreements() → [{ hash, … }]; F.invoices() → [{ hash, … }]; F.facts() → [{ hash, body, sig, bundle }]
//   await F.issue({ agreement, entry, qty, block }) → the next invoice of an hour block (rental.mjs), issued by the engine;
//     null without one (nothing is issued from a file).
//   await F.block({ agreement, block?, ran?, up? }) → an hour block's link (rental.mjs): the seller's "it ran", the buyer's
//     "it is up now"; the engine's answer, null without one.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, parseBytes, verify } from 'sigelo';
import { CHAINS, GOODS } from './agreement.mjs';
import { factsOf } from './settle.mjs';
import { chainOnly } from './statement.mjs';

export const AGREEMENT_V = 'sigelo-agreement/0', FACT_V = 'sigelo-fact/0', INVOICE_V = 'sigelo-invoice/0', ACCEPTED_V = 'sigelo-accepted/0';
// §7's words, as settle.mjs keeps them: before an agreement (draft_order, ordered, refused), along a chain, and the side ones.
export const STATES = ['draft_order', 'ordered', 'refused', 'draft', 'signed', 'invoiced', 'paid', 'funded', 'released', 'shipped', 'delivered', 'done', 'expired', 'missed', 'disputed'];
// An invoice's: paid; and the states at or past payment in every chain (on_delivery and invoice_net pay after delivery:
// paidOf reads the chain).
export const PAID = new Set(['paid', 'funded', 'done']);
// An agreement signed by both: every state from signed on, the side ones included.
export const SIGNED = new Set(['signed', 'invoiced', 'funded', 'paid', 'released', 'shipped', 'delivered', 'done', 'expired', 'missed', 'disputed']);
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
export const hashOf = (body) => bytesToHex(sha256(utf8ToBytes(canonicalize(body))));
const HEX = /^[0-9a-f]{64}$/;

/** Whether an order (an agreement's row, or an invoice's by its order's state) was paid: paid_at, else its chain. */
export function paidOf(row, kind = row?.body?.settle?.kind) {
  if (!isObj(row)) return false;
  if (Number.isSafeInteger(row.paid_at) || row.status === 'paid') return true;
  const state = row.state ?? row.status;
  if (state === 'missed' || state === 'disputed') return true;   // missed: after payment (§7); disputed: after funded
  const c = row.agreement === null ? GOODS[kind] : CHAINS[kind];
  if (!c) return PAID.has(state);
  const i = c.indexOf(state), p = c.indexOf(kind === 'escrow' ? 'funded' : 'paid');
  return i >= 0 && p >= 0 && i >= p;
}
/** Whether an agreement is done (trust D): done; delivered and paid; or accepted by its buyer's signature. */
export const doneOf = (a) => a.status === 'done' || (a.status === 'delivered' && paidOf(a)) || (isObj(a.accepted) && a.accepted.body?.v === ACCEPTED_V && a.accepted.body.agreement === a.hash);

export function makeFacts({ carrier, base = carrier?.statePath?.replace(/(\.carrier)?\.json$/, ''), source = null, clock = carrier?.clock } = {}) {
  const F = carrier?.platform?.files, file = base ? `${base}.deals.json` : null;
  // No engine here: the deals file, read as the engine reads it.
  const fromFile = () => {
    const b = file && F ? F.read(file) : null;
    if (b === null) return {};
    try {
      const now = clock ? clock() : Math.floor(Date.now() / 1000);
      return factsOf(parseBytes(b), verify(chainOnly(carrier.identity().bundle), now).chain[0]);
    } catch { return {}; }
  };
  const all = () => { const x = (source ? source() : fromFile()) ?? {}; return isObj(x) ? x : {}; };
  const rows = (k, keep) => Object.entries(isObj(all()[k]) ? all()[k] : {}).filter(([h, r]) => HEX.test(h) && isObj(r) && keep(r)).map(([hash, r]) => ({ hash, ...r }));
  return {
    agreements: () => rows('agreements', (r) => isObj(r.body) && r.body.v === AGREEMENT_V && isObj(r.sigs) && typeof r.status === 'string'),
    invoices: () => rows('invoices', (r) => typeof r.status === 'string'),
    facts: () => rows('facts', (r) => isObj(r.body) && r.body.v === FACT_V && typeof r.sig === 'string'),
    issue: async (o) => (source?.issue ? source.issue(o) : null),
    block: async (o) => (source?.block ? source.block(o) : null),
  };
}
