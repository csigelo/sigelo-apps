// SPDX-License-Identifier: AGPL-3.0-only
// The market verbs (MARKET.md, sigelo-agent-market.ts over apps/contact/market.mjs), through the CLI, on a loopback
// relay in this process: usage refusals; the seller sets up, adds an offer with a cover, two gallery pictures and a text
// file, and a want; lists; publish refuses before the notice, then lists at the relay; a watcher on the seller answers;
// the buyer searches by words, then sends a contact request; the seller's verbs go through its watcher: requests,
// accept; the buyer pairs at tier friend and reads the entry line; remove, unpublish, taxonomy; the default Monero provider
// (a wallet set, no wallet connection): a buyer's "I paid" is not checked and nothing is marked paid by itself.
//   node test-market.ts   → ALL PASS test-market.ts (n ok)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { keygen, verify } from 'sigelo';
import { deriveRoot } from 'sigelo/dist/keys.js';
import { join } from 'node:path';
import { CLI, cliIn, done, hasRelay, NO_RELAY, ok, startTestRelay, tmpHome } from './test-helpers.ts';

if (!hasRelay()) {
  console.log(`SKIP market verbs: ${NO_RELAY}`);
  done(import.meta.filename);
}
const H = tmpHome('market');
const R = await startTestRelay(H, 'relay.test');
const envOf = (n: string): Record<string, string> => ({ PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: join(H, `${n}.local.json`), SIGELO_RELAY: 'relay.test',
  SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify(R.endpoints) });
const S = cliIn(envOf('seller'), H), B = cliIn(envOf('buyer'), H);
const json = <T>(s: string): T => { try { return JSON.parse(s) as T; } catch { return {} as T; } };
const until = async (f: () => Promise<boolean> | boolean, ms: number): Promise<boolean> => { for (const e = Date.now() + ms; Date.now() < e;) { if (await f()) return true; await new Promise((r) => setTimeout(r, 500)); } return f(); };
const jpg = (n: number, fill: number): Buffer => { const b = Buffer.alloc(n, fill); Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40]).copy(b); return b; };
const watchers: { c: ReturnType<typeof spawn>; err: string; exit: Promise<number | null> }[] = [];

try {
  await S('init', '--no-recovery'); await B('init', '--no-recovery');
  const u1 = await S('market'), u2 = await S('market', 'offer', 'add', '--title', 'x'), u3 = await S('market', 'list', '--colour', 'red');
  ok('usage: no verb, a missing --cat, an unknown flag: exit 2', [u1, u2, u3].every((r) => r.status === 2), [u1, u2, u3].map((r) => r.stderr).join('|'));
  const pre = await S('market', 'offer', 'add', '--cat', '50201706', '--title', 'Coffee', '--price', '18.90');
  ok('an offer before setup: exit 1, market_setup', pre.status === 1 && /market setup/.test(pre.stderr), pre.stderr);
  const su = await S('market', 'setup', '--name', 'Roastery', '--country', 'de', '--currency', 'eur', '--vat', 'DE123456789', '--hours', 'always', '--lang', 'en', '--stripe-link', 'https://buy.stripe.com/test_abc');
  ok('setup: exit 0; the Stripe link kept for later', su.status === 0 && /Roastery, DE, prices in EUR gross/.test(su.stderr) && /not used yet/.test(su.stderr), su.stderr);
  writeFileSync(join(H, 'cover.jpg'), jpg(3000, 1)); writeFileSync(join(H, 'a.jpg'), jpg(20000, 2)); writeFileSync(join(H, 'b.jpg'), jpg(30000, 3)); writeFileSync(join(H, 'text.md'), '**Arabica**, roasted weekly.\nFresh.');
  const add = await S('market', 'offer', 'add', '--cat', '50201706', '--title', 'Coffee, roasted, 1 kg', '--price', '18.90', '--vat-rate', '7', '--id', 'coffee', '--settle', 'prepay,on_delivery',
    '--cover', join(H, 'cover.jpg'), '--gallery', join(H, 'a.jpg'), join(H, 'b.jpg'), '--text-file', join(H, 'text.md'), '--json');
  const e = json<{ entry?: { gross: string; gallery: unknown[]; cover: { w: number }; text: string } }>(add.stdout).entry;
  ok('offer add: gross 1890 from 18.90, a cover, two pictures, the text file', add.status === 0 && e?.gross === '1890' && e.gallery.length === 2 && e.cover.w === 64 && e.text.startsWith('**Arabica**'), add.stdout + add.stderr);
  const big = await S('market', 'offer', 'add', '--cat', '50201706', '--title', 'x', '--price', '1', '--cover', join(H, 'b.jpg'));
  ok('a cover over 24 KB: exit 1', big.status === 1 && /24 KB/.test(big.stderr), big.stderr);
  const wa = await S('market', 'want', 'add', '--cat', '31162000', '--title', 'Nails, 50 mm', '--max', '25', '--unit', 'kg', '--qty', '20', '--id', 'nails');
  ok('want add: exit 0', wa.status === 0, wa.stderr);
  const ls = json<{ catalog?: { rev: number; entries: { id: string }[] } }>((await S('market', 'list', '--json')).stdout);
  ok('list --json: two entries, rev 2', ls.catalog?.entries.map((x) => x.id).join() === 'coffee,nails' && ls.catalog.rev === 2, JSON.stringify(ls).slice(0, 300));
  const p0 = await S('market', 'publish');
  ok('publish before the notice: exit 1, the notice printed', p0.status === 1 && /You publish this listing yourself, from your own device\./.test(p0.stderr) && /--yes/.test(p0.stderr), p0.stderr);
  const p1 = await S('market', 'publish', '--yes', '--json');
  ok('publish --yes: 5 listings (coffee: code, class, family; nails, a class: code, family)', p1.status === 0 && json<{ rows?: unknown[] }>(p1.stdout).rows?.length === 5, p1.stdout + p1.stderr);

  // A watcher on the seller answers asks while it runs.
  const c = spawn('node', [CLI, 'watch', '--quiet'], { env: envOf('seller'), cwd: H });
  const w = { c, err: '', exit: new Promise<number | null>((r) => c.on('close', r)) };
  c.stderr.on('data', (d) => { w.err += d; });
  watchers.push(w);
  type Search = { results?: { ask: string; entry: { id: string; gross: string }; seller: { name: string } }[]; asked?: number };
  let sr: Search = {};
  ok('the buyer finds the coffee while the watcher runs', await until(async () => { sr = json<Search>((await B('market', 'search', 'coffee', '--json')).stdout); return sr.results?.length === 1; }, 30000), JSON.stringify(sr) + w.err);
  const hit = sr.results![0]!;
  ok('the result: the entry, gross, the seller', hit.entry.id === 'coffee' && hit.entry.gross === '1890' && hit.seller.name === 'Roastery' && /^k\/[0-9a-f]{32}$/.test(hit.ask));
  const human = await B('market', 'search', 'nails', '--want');
  ok('search --want, for people: one line, the seller and the listing', human.status === 0 && /Nails, 50 mm · up to 25\.00 EUR/.test(human.stdout) && human.stdout.includes(hit.ask), human.stdout + human.stderr);

  const rq = await B('market', 'request', hit.ask, 'coffee', '--json');
  ok('request: sent', rq.status === 0 && json<{ state?: string }>(rq.stdout).state === 'sent', rq.stdout + rq.stderr);
  type Req = { id: string; entry: string; gross: string };
  let reqs: Req[] = [];
  ok('the seller sees it (requests)', await until(async () => { reqs = json<{ requests?: Req[] }>((await S('market', 'requests', '--json')).stdout).requests ?? []; return reqs.length === 1; }, 15000));
  const acc = await S('market', 'requests', 'accept', reqs[0]!.id, '--json');
  ok('requests accept: through the watcher', acc.status === 0 && json<{ state?: string }>(acc.stdout).state === 'accepted', acc.stdout + acc.stderr);
  type Msg = { content?: unknown; from?: string; name?: string };
  let got: Msg[] = [];
  ok('the buyer pairs and reads the entry line first', await until(async () => { got = [...got, ...(json<{ messages?: Msg[] }>((await B('inbox', '--wait', '2')).stdout).messages ?? [])]; return got.some((m) => /^Contact request: Coffee, roasted, 1 kg · 18\.90 EUR/.test(String(m.content))); }, 45000), JSON.stringify(got) + w.err);
  const bc = json<{ contacts?: { name: string; tier: string }[] }>((await B('contacts')).stdout).contacts ?? [];
  ok('the buyer holds the seller at tier friend', bc.some((x) => x.tier === 'friend'), JSON.stringify(bc));
  const sent = json<{ sent?: { state: string }[] }>((await B('market', 'requests', '--sent', '--json')).stdout).sent ?? [];
  ok('requests --sent: one, sent or paired', sent.length === 1 && ['sent', 'paired'].includes(sent[0]!.state), JSON.stringify(sent));


  const rm = await S('market', 'remove', 'nails');
  ok('remove: published, its listings follow (3 left)', rm.status === 0 && /listings now 3/.test(rm.stderr), rm.stderr);
  const un = await S('market', 'unpublish');
  ok('unpublish: exit 0', un.status === 0 && /unpublished: 3 listings removed/.test(un.stderr), un.stderr);
  // ---- orders and invoices (MARKET.md "Orders"): the buyer orders by the verb; the seller's watcher answers the invoice; the
  // seller's verbs run through it: orders, paid, ship, the UBL; a file's agreement signed by the buyer's verb.
  type Ord = { id: string; state: string; role: string; invoice_doc?: { id: string; total_gross: string; status: string; pay: { method: string }[] } | null };
  const ordersOf = async (cli: typeof S): Promise<Ord[]> => json<{ orders?: Ord[] }>((await cli('market', 'orders', '--json')).stdout).orders ?? [];
  await S('market', 'setup', '--iban', 'DE89370400440532013000', '--bic', 'COBADEFFXXX');
  const sellerDid = (json<{ contacts?: { did: string }[] }>((await B('contacts')).stdout).contacts ?? [])[0]?.did ?? '';
  const bad = await B('market', 'order', 'nobody', 'coffee');
  ok('order to someone not paired: exit 1', bad.status === 1 && /pair with the seller first/.test(bad.stderr), bad.stderr);
  const od = await B('market', 'order', sellerDid, 'coffee', '--qty', '2', '--json');
  ok('order: sent (2 × coffee, prepay)', od.status === 0 && json<{ state?: string }>(od.stdout).state === 'ordered', od.stdout + od.stderr);
  let so: Ord[] = [];
  ok('the seller\'s watcher answered the invoice from its catalog: INV-000001, 37.80, a bank transfer', await until(async () => { so = await ordersOf(S); return so[0]?.state === 'invoiced'; }, 30000)
    && so[0]!.invoice_doc?.id === 'INV-000001' && so[0]!.invoice_doc.total_gross === '3780' && so[0]!.invoice_doc.pay.some((p) => p.method === 'transfer'), JSON.stringify(so) + w.err);
  let bo: Ord[] = [];
  ok('the buyer\'s orders: invoiced (collected without a watcher)', await until(async () => { bo = await ordersOf(B); return bo[0]?.state === 'invoiced'; }, 20000), JSON.stringify(bo));
  const xml = await S('market', 'invoice', 'INV-000001', '--xml');
  ok('invoice --xml: Peppol BIS 3.0 UBL, its total and the SEPA code 58', xml.status === 0 && xml.stdout.startsWith('<?xml') && /<cbc:PayableAmount currencyID="EUR">37\.80</.test(xml.stdout) && /name="SEPA credit transfer">58</.test(xml.stdout), xml.stdout.slice(0, 300) + xml.stderr);
  const pu = await S('market', 'paid', 'INV-000001', '--method', 'transfer');
  ok('paid without --ref: exit 2', pu.status === 2, pu.stderr);
  const pd = await S('market', 'paid', 'INV-000001', '--method', 'transfer', '--ref', 'SEPA E2E 1', '--json');
  ok('paid: through the watcher; the invoice paid', pd.status === 0 && json<{ status?: string }>(pd.stdout).status === 'paid', pd.stdout + pd.stderr);
  const sh = await S('market', 'ship', so[0]!.id, '--carrier', 'DHL', '--tracking', '0034');
  ok('ship: shipped', sh.status === 0 && json<{ state?: string }>(sh.stdout).state === 'shipped', sh.stdout + sh.stderr);
  ok('the buyer sees it paid, then shipped', await until(async () => { bo = await ordersOf(B); return bo[0]?.state === 'shipped'; }, 20000), JSON.stringify(bo));
  const dr = await S('market', 'invoice', so[0]!.id, '--dry-run');
  ok('invoice --dry-run of an invoiced order: the invoice it would send, nothing sent', dr.status === 0 && json<{ dry_run?: boolean }>(dr.stdout).dry_run === true, dr.stdout + dr.stderr);
  // A file: the seller's agreement first, signed by the buyer's verb; Mark paid releases the file; the buyer's orders see it done.
  writeFileSync(join(H, 'beans.pdf'), '%PDF-1.4 the bean guide\n'.repeat(400));
  const gd = await S('market', 'offer', 'add', '--id', 'beans', '--cat', '55111500', '--title', 'Bean guide', '--price', '4.99', '--vat-rate', '19', '--digital', join(H, 'beans.pdf'), '--json');
  ok('a digital offer for the agreement', gd.status === 0, gd.stderr);
  const og = await B('market', 'order', sellerDid, 'beans', '--json');
  const gid = json<{ id?: string }>(og.stdout).id ?? '';
  ok('the buyer gets the seller\'s agreement to sign', await until(async () => (await ordersOf(B)).find((x) => x.id === gid)?.state === 'draft', 30000), JSON.stringify(await ordersOf(B)) + w.err);
  const sg = await B('market', 'agreement', 'sign', gid);
  ok('agreement sign: signed by both', sg.status === 0 && /signed by both/.test(sg.stderr), sg.stdout + sg.stderr);
  ok('the seller\'s watcher invoiced it once signed', await until(async () => (await ordersOf(S)).find((x) => x.id === gid)?.state === 'invoiced', 30000), JSON.stringify(await ordersOf(S)));
  const gi = (await ordersOf(S)).find((x) => x.id === gid)!.invoice_doc!.id;
  const gp = await S('market', 'paid', gi, '--method', 'transfer', '--ref', 'SEPA E2E 2');
  ok('paid: the file released through the watcher', gp.status === 0, gp.stderr);
  ok('the buyer\'s orders: the file came and matches: done', await until(async () => (await ordersOf(B)).find((x) => x.id === gid)?.state === 'done', 40000), JSON.stringify((await ordersOf(B)).find((x) => x.id === gid)));
  const dv = await S('market', 'deliver', gid, join(H, 'beans.pdf'));
  ok('deliver on a done order: refused (exit 1)', dv.status === 1 && /market_state/.test(dv.stderr), dv.stderr);
  // VAT: the country's standard rate when --vat-rate is not given (apps/contact/vat.mjs), decimals kept as "25.5"; a digital file.
  type Ent = { entry?: { vat_rate: number | string; digital?: { name: string; type: string; size: number; sha256: string } } };
  await S('market', 'setup', '--country', 'fi');
  writeFileSync(join(H, 'guide.pdf'), '%PDF-1.4 the roasting guide\n'.repeat(100));
  const fi = await S('market', 'offer', 'add', '--cat', '50201706', '--title', 'Roasting guide', '--price', '9', '--digital', join(H, 'guide.pdf'), '--json');
  const fe = json<Ent>(fi.stdout).entry;
  ok('offer add in FI without --vat-rate: 25.5 % (as "25.5"); --digital: the file named (name, type, size), never served', fi.status === 0 && fe?.vat_rate === '25.5' && fe.digital?.name === 'guide.pdf' && fe.digital.type === 'application/pdf'
    && fe.digital.size === 2800 && /never served/.test(fi.stderr) && /VAT 25\.5 % incl\./.test(fi.stderr), fi.stdout + fi.stderr);
  const ch = await S('market', 'offer', 'add', '--cat', '50201706', '--title', 'Mug', '--price', '12', '--vat-rate', '8.1', '--json');
  const two = await S('market', 'offer', 'add', '--cat', '50201706', '--title', 'Mug', '--price', '12', '--vat-rate', '8.15');
  ok('--vat-rate 8.1 kept as "8.1"; 8.15 (two decimals): exit 2', json<Ent>(ch.stdout).entry?.vat_rate === '8.1' && two.status === 2 && /one decimal/.test(two.stderr), ch.stdout + two.stderr);
  await S('market', 'setup', '--country', 'us');
  const us = await S('market', 'offer', 'add', '--cat', '50201706', '--title', 'Mug', '--price', '12', '--json');
  ok('a country with no standard rate (US): 0 %, said', json<Ent>(us.stdout).entry?.vat_rate === 0 && /no standard VAT rate known for US/.test(us.stderr), us.stdout + us.stderr);
  const tx = await S('market', 'taxonomy', 'coffee');
  ok('taxonomy coffee: class 50201700 first, our label, no UNSPSC title', tx.status === 0 && /^50201700 {2}Coffee beans and tea leaves \(class\)\n/.test(tx.stdout) && /no UNSPSC titles/.test(tx.stderr), tx.stdout + tx.stderr);
  const mode = (await import('node:fs')).statSync(join(H, 'seller.local.market.json')).mode & 0o777;
  ok('market.json: 0600', mode === 0o600, mode.toString(8));
  ok('the market file never names a net price', !/"net/.test(readFileSync(join(H, 'seller.local.catalog.json'), 'utf8')));
  {
    // The default Monero provider (MARKET.md "Checking I paid"): a wallet set, no SIGELO_MARKET_WALLET_RPC. Nothing checks a
    // buyer's "I paid": the seller's card says so (none), and nothing is marked paid by itself.
    const H2 = tmpHome('market-default'), env = { PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: H2, SIGELO_IDENTITY: join(H2, 'keep.local.json'), SIGELO_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off' };
    const K = cliIn(env, H2);
    await K('init', '--no-recovery');
    const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex'), d = deriveRoot(new Uint8Array(32).fill(0x11), 'stagenet');
    const ws = await K('wallet-set', JSON.stringify({ net: 'stagenet', view_key: hex(d.treasury.a), public_spend_key: hex(d.treasury.B), address: d.treasury.address }));
    const was = { k: process.env['SIGELO_KEY_PROVIDER'], h: process.env['HOME'], r: process.env['SIGELO_MARKET_WALLET_RPC'] };
    process.env['SIGELO_KEY_PROVIDER'] = 'file'; process.env['HOME'] = H2; delete process.env['SIGELO_MARKET_WALLET_RPC'];
    try {
      const { dealProviders } = await import('./sigelo-agent-market.ts');
      const P = await dealProviders(join(H2, 'keep.local.json'), { PATH: env.PATH }) as { monero?: Record<string, unknown> };
      ok('the default Monero provider (wallet-set, no SIGELO_MARKET_WALLET_RPC): it mints invoices, nothing more (no seen, no check)', ws.status === 0 && Object.keys(P.monero ?? {}).join() === 'invoice', JSON.stringify(Object.keys(P.monero ?? {})) + ws.stderr);
      const { makeWorld } = await import(['..', 'contact', 'fixtures', 'deals-world.mjs'].join('/')) as { makeWorld: (o: object) => { add: (a: object, o?: object) => { D: Record<string, (...a: unknown[]) => unknown> }; pump: () => Promise<void> } };
      const ag = (l: string): object => { const k = keygen({ recovery: new Uint8Array(32) }); return { label: l, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }; };
      let t = Math.floor(Date.now() / 1000);
      // The seller is the keeper's own identity, as on a watcher: the buyer checks the signed Monero invoice against its chain.
      const st = await import('./sigelo-agent.ts'), ks = await import('./sigelo-agent-keys.ts'), kp = join(H2, 'keep.local.json'), ksd = st.load(kp), kb = st.bundleOf(ksd);
      const W = makeWorld({ dir: mkdtempSync(join(H2, 'w-')), clock: () => t }), sa = { label: 'shop', did: verify(kb, t).did, sign: ks.signer(kp, ksd).sign, bundle: kb }, ba = ag('max') as { did: string };
      const SW = W.add(sa, { entries: [{ id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee', gross: '6000', vat_rate: 7, unit: 'piece', settle: ['prepay'] }], setup: { name: 'Shop', country: 'DE', currency: 'EUR', monero: 'keeper' }, providers: P, settings: { xmr_rate: '15000' } });
      const BW = W.add(ba);
      const o = await BW.D['order']!({ to: sa.did, lines: [{ entry: 'beans', qty: 1 }], settle: 'prepay', draft: false }) as { id: string }; await W.pump();
      type V = { state: string; claim: { check?: { state: string } } | null; invoice_doc: { nonce: string; pay: { method: string; addr?: string }[]; invoice: { body: { addr: string } } | null } | null };
      const bi = (BW.D['view']!(o.id) as V).invoice_doc!;
      ok('the default provider\'s invoice: a Monero leg to a fresh subaddress, its signed invoice the same address', bi.pay.some((p) => p.method === 'monero' && p.addr === bi.invoice?.body.addr));
      await BW.D['claim']!(bi.nonce, { method: 'monero', ref: 'cd'.repeat(32), proof: 'OutProofV2' + 'x'.repeat(40) }); await W.pump();
      for (let k = 0; k < 3; k++) { t += 60; await SW.D['tick']!(); await W.pump(); }
      const sv = SW.D['view']!(o.id) as V;
      ok('"I paid" with the default provider: the claim not checked (none: no wallet connection here), nothing marked paid by itself', sv.claim?.check?.state === 'none' && sv.state === 'invoiced' && (BW.D['view']!(o.id) as V).state === 'invoiced', JSON.stringify(sv.claim));
    } finally {
      for (const [k, v] of [['SIGELO_KEY_PROVIDER', was.k], ['HOME', was.h], ['SIGELO_MARKET_WALLET_RPC', was.r]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }
} finally {
  for (const w of watchers) { w.c.kill('SIGTERM'); await w.exit; }
  await R.close?.();
}
done(import.meta.filename);
