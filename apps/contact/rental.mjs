// SPDX-License-Identifier: AGPL-3.0-only
// Agent services and rental (design/market.md §9, slice M6; apps/agent/MARKET.md "Services"). An entry with unit "hour" or
// "task" and access "specialist" names, on the seller's device only (never in the catalog), which of the seller's own agents
// serves it. Once its agreement is paid (market-facts.mjs over the deals engine, settle.mjs), the seller's side links that specialist to
// the buyer: link.mjs link(), as `sigelo-agent link <specialist> <buyer> --purpose "<entry> <agreement>" --days <link_days>`
// (apps/agent/LINKS.md, external: the buyer is the seller's contact), so the buyer talks to the specialist until the link
// ends; the specialist's host holds what comes after (sigelo-agent-host.ts, "the link ended").
//
// Per task: one link, link_days long (default DAYS_TASK), from payment.
// Per hour (the block rule): a block is one paid invoice of the agreement; its hours are the invoice's quantity of the
// entry. A block starts at its payment, or when the block before it ends if paid early; its link lasts exactly its hours
// (link.mjs `until`). At a block's end the link ends and the seller's sidecar issues the next invoice, for the same
// hours at the agreement's price, on the same order (market-facts.mjs issue: the deals engine's, settle.mjs), unless the
// agreement's deadline has passed; paying it opens the next block. Unpaid opens nothing; a refused issue waits a round. Block n: the invoice's `block` when it carries one, else its place in payment order (0, 1, …).
// The link is the delivery (design/market.md §7): at a block's end the seller's side tells its deals engine the block ran
// (F.block, ran), which walks the order's chain to done; the buyer's side tells its engine each round whether the link for
// the agreement (a contact whose link purpose is "<entry> <agreement>") is up (F.block, up): its engine marks that block
// delivered and done at the block's end, never missed; a block whose link it never saw within a day of payment, missed.
// The buyer's side: an agreement of a specialist entry it paid lets that seller's introductions in for its time
// (link.mjs allow, tier friend), so the specialist's code is taken without a question.
//
//   const R = makeRental({ carrier, file, link, market, facts?, base?, clock?, onEvent? })   file: the identity's links file
//   R.specialists() → { entry id: the agent's DID };  R.setSpecialist(entry, agent | null)   (agent: a contact of yours by key)
//   await R.round() → { linked, ended, issued, allowed, waiting, up }   run by the page and the watcher with the link rounds
//   R.runs() → [{ key, agreement, entry, block, buyer, specialist, link, from, until, state, check? }]
// File: <base>.rental.json (0600): { v, specialists, runs: { "<agreement> <block>": run }, allowed: { agreement: until } }
import { parseBytes, verify } from 'sigelo';
import { chainOnly } from './statement.mjs';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { MsgError } from './kdf.mjs';
import { PAID, makeFacts, paidOf } from './market-facts.mjs';
import { blocksOf, scheduleOf } from './agreement.mjs';

export { blocksOf, scheduleOf };
export const FILE_V = 'sigelo-rental/0', DAY = 86400, HOUR = 3600, DAYS_TASK = 30;
const fail = (check, why) => { throw new MsgError(check, why); };
const ENTRY = /^[a-z0-9]{4,12}$/;

export function makeRental({ carrier, file, link: L, market = null, facts = null, base = carrier.statePath.replace(/(\.carrier)?\.json$/, ''), clock = carrier.clock, onEvent = () => {} }) {
  const Fs = carrier.platform.files, path = `${base}.rental.json`, F = facts ?? makeFacts({ carrier, base });
  const now = () => clock();
  const emit = (e) => { try { onEvent(e); } catch {} };
  const fresh = () => ({ v: FILE_V, specialists: {}, runs: {}, allowed: {} });
  const read = () => { const b = Fs.read(path); if (b === null) return fresh(); try { return { ...fresh(), ...parseBytes(b) }; } catch { return fresh(); } };
  const locked = (fn) => carrier.platform.transact(path, () => { const s = read(); const r = fn(s); Fs.write(path, utf8ToBytes(JSON.stringify(s))); return r; }, 'sigelo rental');
  const contacts = () => carrier.contacts().contacts.filter((c) => !c.revoked);
  const contactOf = (did) => contacts().find((c) => c.did === did || c.chain?.includes(did)) ?? null;
  // This identity's DIDs (its chain, original first): which side of an agreement it is.
  const chainOf = () => verify(chainOnly(carrier.identity().bundle), now()).chain;
  const entries = () => new Map((market?.catalog()?.catalog?.entries ?? []).map((e) => [e.id, e]));

  function setSpecialist(entry, agent) {
    if (typeof entry !== 'string' || !ENTRY.test(entry)) fail('rental_entry', 'entry: an entry id of your catalog');
    if (agent === null) return locked((s) => { delete s.specialists[entry]; return { entry, specialist: null }; });
    const c = contacts().find((x) => x.did === agent || x.name === agent) ?? fail('rental_specialist', `${JSON.stringify(String(agent))} is not one of your contacts`);
    if (!c.ours) fail('rental_specialist', `${c.name} is not your agent (by key): a specialist is one of your own agents`);
    return locked((s) => { s.specialists[entry] = c.did; return { entry, specialist: c.did, name: c.name }; });
  }

  // One link for a run; a refusal is kept on the run (waiting: tried again next round).
  async function open(run, entry, days, until) {
    try {
      const r = await L.link({ carrier, file, a: run.specialist, b: run.buyer, purpose: `${entry.id} ${run.agreement}`, ...(until ? { until } : { days }) });
      return { link: r.id, state: 'linked', check: null };
    } catch (e) {
      if (!(e instanceof MsgError)) throw e;
      return { link: null, state: 'waiting', check: e.check };
    }
  }

  async function round() {
    const out = { linked: [], ended: [], issued: [], allowed: [], waiting: [], up: [] }, t = now(), s0 = read(), es = entries(), own = chainOf();
    const invoices = F.invoices();
    for (const a of F.agreements()) {
      const b = a.body, e = es.get(b.entry);
      // The seller's side: an agreement of ours (our catalog's DID, or one we hold a run for), a specialist entry.
      if (own.includes(b.seller) && e && e.access === 'specialist' && ['hour', 'task'].includes(e.unit)) {
        const specialist = s0.specialists[e.id];
        const buyer = contactOf(b.buyer)?.did ?? null;
        if (!specialist || !buyer) { if (paidOf(a)) out.waiting.push({ agreement: a.hash, check: specialist ? 'rental_buyer' : 'rental_specialist' }); continue; }
        if (e.unit === 'task') {
          const key = `${a.hash} 0`, run = s0.runs[key];
          if (paidOf(a) && (!run || run.state === 'waiting')) {
            const r0 = { key, agreement: a.hash, entry: e.id, block: 0, buyer, specialist, from: t, until: t + (e.link_days ?? DAYS_TASK) * DAY };
            const r = await open(r0, e, e.link_days ?? DAYS_TASK, null);
            locked((s) => { s.runs[key] = { ...r0, ...r, at: t }; });
            (r.state === 'linked' ? out.linked : out.waiting).push({ agreement: a.hash, block: 0, ...r });
            if (r.state === 'linked') emit({ type: 'rental_linked', agreement: a.hash, entry: e.id, link: r.link });
          }
          continue;
        }
        // Per hour: each paid block, linked while it runs; ended at its end; the next invoice asked for then.
        const mine = invoices.filter((i) => i.agreement === a.hash), plan = scheduleOf(blocksOf(mine, e.id));
        for (const p of plan) {
          const key = `${a.hash} ${p.block}`, run = read().runs[key];
          if (t >= p.until) {
            if (run?.state === 'linked') {
              try { await L.unlink({ carrier, file, id: run.link }); } catch (x) { if (!(x instanceof MsgError)) throw x; }
              locked((s) => { s.runs[key].state = 'ended'; });
              out.ended.push({ agreement: a.hash, block: p.block, link: run.link });
              emit({ type: 'rental_ended', agreement: a.hash, block: p.block });
            }
            // The link ran its hours: the block delivered and done (the engine's, once; nothing without one).
            if (run && (run.state === 'linked' || run.state === 'ended')) await F.block({ agreement: a.hash, block: p.block, ran: true });
            const next = p.block + 1;
            const due = !plan.some((x) => x.block === next) && !mine.some((i) => i.block === next || (!PAID.has(i.status) && i.status !== 'expired'))
              && !(Number.isSafeInteger(b.deadline) && b.deadline <= t) && !read().runs[key]?.issued;
            if (due && run) {
              let r = null, check = 'rental_issue';
              try { r = await F.issue({ agreement: a.hash, entry: e.id, qty: p.hours, block: next }); } catch (x) { if (!(x instanceof MsgError)) throw x; check = x.check; }
              if (r) {
                locked((s) => { s.runs[key].issued = true; });
                out.issued.push({ agreement: a.hash, block: next, hours: p.hours, invoice: r.invoice?.id ?? null });
                emit({ type: 'rental_issued', agreement: a.hash, block: next, invoice: r.invoice?.id ?? null });
              } else out.waiting.push({ agreement: a.hash, block: next, check });
            }
            continue;
          }
          if (t < p.from || (run && run.state !== 'waiting')) continue;
          const r0 = { key, agreement: a.hash, entry: e.id, block: p.block, buyer, specialist, from: p.from, until: p.until, invoice: p.invoice };
          const r = await open(r0, e, null, p.until);
          locked((s) => { s.runs[key] = { ...r0, ...r, at: t }; });
          (r.state === 'linked' ? out.linked : out.waiting).push({ agreement: a.hash, block: p.block, ...r });
          if (r.state === 'linked') emit({ type: 'rental_linked', agreement: a.hash, entry: e.id, link: r.link, block: p.block });
        }
        continue;
      }
      // The buyer's side: a paid agreement for a specialist entry of a seller we hold the catalog of: its introductions in.
      const sel = contactOf(b.seller), cached = sel && Object.values(market?.market().cache ?? {}).find((x) => x.catalog?.did === sel.did);
      const ce = cached?.catalog.entries.find((x) => x.id === b.entry);
      if (!sel || !ce || ce.access !== 'specialist' || !paidOf(a)) continue;
      // Per hour: is the specialist linked to us for this agreement now? Told to the engine (a rental; the running block up).
      if (ce.unit === 'hour') {
        const up = contacts().some((c) => c.link?.purpose === `${b.entry} ${a.hash}`), r = await F.block({ agreement: a.hash, up });
        if (r?.up) out.up.push({ agreement: a.hash, block: r.block });
      }
      if (s0.allowed[a.hash] > t) continue;
      const days = ce.unit === 'task' ? (ce.link_days ?? DAYS_TASK) : Math.min(365, Math.max(1, Math.ceil(((Number.isSafeInteger(b.deadline) ? b.deadline : t + DAY) - t) / DAY) + 1));
      try {
        L.allow({ carrier, file, contact: sel.did, tier: 'friend', days });
        locked((s) => { s.allowed[a.hash] = t + days * DAY; });
        out.allowed.push({ agreement: a.hash, seller: sel.did, days });
      } catch (x) { if (!(x instanceof MsgError)) throw x; out.waiting.push({ agreement: a.hash, check: x.check }); }
    }
    return out;
  }
  return {
    specialists: () => read().specialists,
    setSpecialist,
    runs: () => Object.values(read().runs),
    round,
  };
}

// ---------------------------------------------------------------- the page's routes (UI-API.md "Market rental")

/** R: makeRental's. → routes; wrapEntries: the editor's `specialist` field kept here, never in the catalog. */
export function rentalRoutes({ R, serial, refuse, changed }) {
  const call = async (fn) => { try { const r = await fn(); changed(); return r; } catch (e) { if (e.check !== undefined && e.status === undefined) e.status = e.check === 'rental_entry' ? 400 : 409; throw e; } };
  return {
    'GET /api/market/rental': () => ({ specialists: R.specialists(), runs: R.runs() }),
    'PUT /api/market/rental': (b) => serial(() => call(() => R.setSpecialist(b?.entry, b?.specialist === null ? null : typeof b?.specialist === 'string' ? b.specialist : refuse(400, 'body', 'specialist: an agent of yours, or null')))),
  };
}
/** The editor sends `specialist` with an entry: taken out before the catalog sees it, kept by R once the entry has its id. */
export function wrapEntries(routes, R) {
  for (const k of ['POST /api/market/entries', 'PUT /api/market/entries/:id']) {
    const f = routes[k];
    if (!f) continue;
    routes[k] = async (b, q) => {
      if (!b || typeof b !== 'object' || !('specialist' in b)) return f(b, q);
      const { specialist, ...rest } = b, r = await f(rest, q), id = r?.entry?.id ?? q?.get?.('id');
      if (id) R.setSpecialist(id, specialist === '' ? null : specialist);
      return r;
    };
  }
  return routes;
}
