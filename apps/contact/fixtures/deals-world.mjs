// SPDX-License-Identifier: AGPL-3.0-only
// The tests' deals without a relay: one settle.mjs engine per identity over an in-memory pairing (every member a contact
// of every other), messages carried by pump(). What the engines write is the real <base>.deals.json. Test code only.
//
//   const W = makeWorld({ dir, clock })
//   const x = W.add(agent, { entries?, setup?, settings?, providers?, assets? })   agent: { label, did, secret | sign, bundle };
//     assets: Map sha256 → bytes (the seller's digital files: market.asset); fetch: a mock of the network (default none)
//     x.D (makeDeals), x.base, x.carrier, x.engines (label → an engine with take: set by a test);  await W.pump()   until no message is left
//   await W.service(seller, buyer, entry, { settle?, qty?, accept?, pay? })  an order of a service walked to paid, delivered,
//     accepted (each step optional) → the buyer's order id
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shaOf } from '../delivery.mjs';
import { makeDeals } from '../settle.mjs';
import { platform } from '../platform-node.mjs';

export const SETUP = { name: 'Shop', country: 'DE', currency: 'EUR', bank: { iban: 'DE89370400440532013000' } };

export function makeWorld({ dir, clock }) {
  const members = new Map(), queue = [];
  function add(a, { entries = [], setup = SETUP, settings = null, providers = {}, assets = new Map(), fetch = null } = {}) {
    const base = join(dir, a.label), x = { a, base, entries };
    x.carrier = {
      statePath: `${base}.carrier.json`, clock, platform, filesDir: join(dir, `${a.label}-files`), logPath: `${base}.log`,
      identity: () => (a.sign ? { sign: a.sign, bundle: a.bundle } : { secret: a.secret, bundle: a.bundle }),
      chainOf: (did) => { const m = members.get(did); return m ? { genesis: m.a.bundle.genesis, rotations: m.a.bundle.rotations ?? [] } : null; },
      contacts: () => ({ contacts: [...members.values()].filter((m) => m.a.did !== a.did).map((m) => ({ did: m.a.did, name: m.a.label, chain: [m.a.did], revoked: false, tier: 'friend' })) }),
      send: async (to, content, { label }) => { queue.push({ to, m: { from: a.did, name: a.label, label, content: JSON.parse(JSON.stringify(content)) } }); return { status: 'sent' }; },
      // A file goes as the carrier delivers one: kept on disk, its message (type file, sha256, path) to the peer.
      sendFile: async (to, { bytes, name }) => { const p = join(dir, `${a.label}-to-${to.slice(-6)}-${name}`); writeFileSync(p, bytes); queue.push({ to, m: { type: 'file', from: a.did, sha256: shaOf(bytes), path: p, name } }); return { status: 'sent' }; },
    };
    const market = { catalog: () => ({ catalog: { did: a.did, ask: `k/${'1'.repeat(32)}`, seller: { currency: setup.currency }, entries: x.entries } }), market: () => ({ setup }), asset: (h) => assets.get(h) ?? null };
    // A file past the file lane: a transfer, here carried like a file all the same.
    // fetch: the tests' network (null: none; a test never reaches the real one).
    x.D = makeDeals({ carrier: x.carrier, market, base, clock, providers, fetch, sendBig: (to, f) => x.carrier.sendFile(to, f) });
    x.assets = assets;
    if (settings) x.D.setSettings(settings);
    members.set(a.did, x);
    return x;
  }
  async function pump() {
    // A member with other engines (x.engines: label → { take }, the session and stream engines): their messages to them.
    for (let i = 0; queue.length && i < 1000; i++) { const { to, m } = queue.shift(), x = members.get(to), e = x?.engines?.[m.label]; if (e) await e.take(m); else await x?.D.take(m); }
  }
  const of = (a) => members.get(a.did);
  async function service(seller, buyer, entry, { settle = 'prepay', qty = 1, pay = true, deliver = true, accept = true } = {}) {
    const S = of(seller), B = of(buyer);
    const o = await B.D.order({ to: seller.did, lines: [{ entry, qty }], settle, draft: false });
    await pump();
    await B.D.sign(o.id); await pump();
    if (!pay) return o.id;
    const inv = S.D.view(o.id).invoice_doc;
    if (inv) await S.D.paid(inv.id, { method: 'transfer', ref: `SEPA ${o.id}` });
    await pump();
    if (!deliver) return o.id;
    await S.D.deliver(o.id, { bytes: new TextEncoder().encode(`result ${o.id}`), name: 'result.txt' }); await pump();
    if (accept && B.D.view(o.id).state === 'delivered') { await B.D.accept(o.id); await pump(); }
    return o.id;
  }
  return { add, pump, of, service, queue };
}
