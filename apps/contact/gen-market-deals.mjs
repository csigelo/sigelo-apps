// SPDX-License-Identifier: AGPL-3.0-only
// Writes fixtures/market-deals-v0.json: a seller's real <base>.deals.json (settle.mjs) after three orders walked by two
// deals engines over an in-memory pairing (fixtures/deals-world.mjs): a service accepted by the buyer's signature, an
// escrow service funded and missed (the buyer's signed fact), coffee (goods, no agreement) shipped and received. The
// trust test reads it through settle.mjs factsOf and market-facts.mjs (test-trust.mjs). Order ids, nonces and times of
// the run change at each generation; the shapes do not.
//   node apps/contact/gen-market-deals.mjs
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keygen } from 'sigelo';
import { stubEscrow } from './settle.mjs';
import { makeWorld } from './fixtures/deals-world.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'market-deals-v0.json'), DAY = 86400;
let now = 1764000000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-trust-fixture/0 ${l}`).digest());
const agent = (label) => { const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: '2026-10-01T00:00:00Z', nonce: seed(`${label} nonce`).slice(0, 16) }); return { label, did: k.did, secret: k.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }; };
const S = agent('seller'), B = agent('buyer'), dir = mkdtempSync(join(tmpdir(), 'sigelo-gen-deals-'));
try {
  const esc = stubEscrow({ tx_prefix: 'esc-', url: 'https://www.escrow.com/transaction/' }), W = makeWorld({ dir, clock: () => now });
  W.add(S, { providers: { escrow: esc }, settings: { escrow: { provider: 'escrow.com' }, deadline_days: 14 }, entries: [
    { id: 'e7k2', kind: 'offer', cat: 'unspsc:81111500', title: 'Code review', gross: '1890', vat_rate: 7, unit: 'task', settle: ['prepay', 'escrow'] },
    { id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece', settle: ['prepay'] }] });
  W.add(B);
  await W.service(S, B, 'e7k2');
  now += DAY;
  const g = await W.of(B).D.order({ to: S.did, lines: [{ entry: 'beans', qty: 2 }], settle: 'prepay', draft: false }); await W.pump();
  await W.of(S).D.paid(W.of(S).D.view(g.id).invoice_doc.id, { method: 'transfer', ref: 'SEPA 2' }); await W.pump();
  await W.of(S).D.ship(g.id, { carrier: 'DHL' }); await W.pump(); await W.of(B).D.received(g.id); await W.pump();
  W.of(S).D.setSettings({ deadline_days: 1 });
  const o = await W.of(B).D.order({ to: S.did, lines: [{ entry: 'e7k2', qty: 1 }], settle: 'escrow', draft: false }); await W.pump();
  await W.of(B).D.sign(o.id); await W.pump();
  const iv = W.of(B).D.view(o.id).invoice_doc;
  await W.of(B).D.claim(iv.nonce, { method: 'escrow', ref: iv.pay[0].tx }); await W.pump();
  esc.set(iv.pay[0].tx, 'payment_received'); now += 61; await W.of(S).D.tick(); await W.pump();
  now += 2 * DAY; await W.of(B).D.tick(); await W.pump();
  const file = JSON.parse(readFileSync(`${W.of(S).base}.deals.json`, 'utf8'));
  const states = Object.values(file.deals).map((d) => d.state).sort().join();
  if (states !== 'done,done,missed') throw new Error(`the run ended at ${states}`);
  // The settings (a webhook secret among them) stay out: the orders are the fixture.
  file.settings = {}; file.hooks = []; file.owed = [];
  writeFileSync(OUT, `${JSON.stringify({ _note: 'A seller\'s <base>.deals.json as settle.mjs writes it (gen-market-deals.mjs); did: the seller\'s original DID.', did: S.did, file }, null, 2)}\n`);
  console.log(`wrote ${OUT}`);
} finally { rmSync(dir, { recursive: true, force: true }); }
