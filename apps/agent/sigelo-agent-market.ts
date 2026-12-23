// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The market verbs of the sidecar (MARKET.md, apps/contact/market.mjs): `sigelo-agent market setup | offer add |
 * want add | list | remove | publish | unpublish | search | requests | request | taxonomy`. The catalog is a file beside
 * the identity, served by this machine's watcher or page while it runs; nobody else stores it. Editing verbs touch the
 * files only. publish and unpublish speak to the relay over HTTPS. search, request and the answers to requests need the
 * relay session: beside a watcher they run on its session; beside a page they refuse (busy: use the page).
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve as resolvePath } from 'node:path';
import { bundleOf, load } from './sigelo-agent.ts';
import { signer } from './sigelo-agent-keys.ts';
import { actingFile, askWatcher, contactLib, contactModule, debug, holderFor, kick, noIdentity, safeJson, safeText, unreadable } from './sigelo-agent-contact.ts';

export const USAGE = `sigelo-agent market — sell and buy from your own device (MARKET.md)

  market setup --name <n> --country <CC> --currency <CUR>     who sells: shown on every listing
       [--vat <id>] [--hours 8-20,… | always] [--lang <tag>] [--monero keeper|off]
       [--stripe-link <url>] [--stripe-key <key>] [--coin <chain>:<addr>] [--iban <iban> [--bic <bic>]]   kept for invoices (later)
  market offer add --cat <8 digits> --title <t> --price <18.90> [--vat-rate <19 | 25.5>] [--unit piece|kg|hour|task|month]
       [--qty <n>] [--settle prepay,on_delivery,escrow,invoice_net] [--was <price> | --from] [--text <t> | --text-file <f>]
       [--cover <jpg|webp ≤ 24 KB>] [--gallery <file>…] [--media <file>] [--digital <file>] [--i18n-file <json>] [--id <id>]
       [--vis public|contacts|private]     who sees it (default public: pointed and served to anyone)
  market want add --cat <8 digits> --title <t> [--max <price>] [--unit …] [--qty <n>] [--text <t>] [--vis …]
  market list [--json]                     your catalog and its listings
  market remove <id>                       one entry out (published: its listings follow)
  market publish [--yes] | unpublish       listings at your relay; found while a watcher or page runs
  market search "<words>" [--cat <code>] [--want] [--json]     sellers online now, their catalogs checked
  market request <did|k/…> <entry> [--gross <price>] [--settle <how>]   ask a seller to talk (your one-time code, sealed)
  market requests [--sent] [--json] | requests accept|decline|block <id>
  market taxonomy "<words>"                category codes for words (no UNSPSC titles are bundled)
  market pay [--xmr-rate <150.00>] [--stripe-whsec <whsec_…>] [--public-url <https://…>] [--escrow <provider>[:<key>]]
       [--net-days <n>] [--deadline-days <n>] [--ahead on|off] [--peppol <EAS>:<id>]   how invoices are paid (MARKET.md)
  market order <seller> <entry> [--qty <n>] [--settle <how>]   order from a seller you are paired with (sent at once)
  market orders [--json]                   orders both ways, their state; invoices and agreements with --json
  market invoice <order> [--dry-run] | invoice <INV-…> --xml      issue the invoice (the sidecar does at once); its UBL
  market paid <INV-…> --method <transfer|cod|cash|…> --ref <reference>   Mark paid: the buyer gets your signed receipt
  market ship <order> [--carrier <c>] [--tracking <t>]   goods sent (on_delivery, prepay, invoice_net)
  market agreement sign <order>            sign a seller's agreement (as the buyer)
  market deliver <order> <file>            a service's result, or a file by hand (≤ 8 MiB)

Prices are gross, tax included; --vat-rate defaults to your country's standard rate. Each verb: --identity <file>, or --operator.`;

const out = (x: unknown): void => console.log(safeJson(JSON.stringify(x, null, 2)));

// ---- the deals engine's providers on this computer (apps/contact/settle.mjs; MARKET.md "Payment")
type Fn = (...a: never[]) => unknown;
const DEAL_VERBS = ['pay', 'order', 'orders', 'invoice', 'paid', 'ship', 'agreement', 'deliver'];
interface SettleLib { moneroRpc(o: object): object; stubStripe(f: object): object; liveStripe(o: object): object; stubEscrow(f: object): object; makeDeals(o: object): Record<string, Fn>; runDeal(d: unknown, op: string, o: unknown): Promise<unknown>; DEAL_LABELS: Set<string> }
/**
 * Monero: this identity's own wallet (wallet-set) mints a fresh subaddress and signs a SPEC §6.3 invoice for it (the same
 * `receive` and `invoice` as the CLI's); with SIGELO_MARKET_WALLET_RPC (the keeper's monero-wallet-rpc, loopback; its login
 * in SIGELO_MARKET_WALLET_LOGIN user:pass) a buyer's tx proof is checked (check_tx_proof) and the subaddress watched
 * (get_transfers). No wallet set: no Monero leg. Stripe: its sessions listed with the setup's key (the poll, when no
 * webhook is set up). Escrow: no live client is built; SIGELO_MARKET_DRY_RUN=1 runs every provider from a stub, nothing
 * sent to any service.
 */
export async function dealProviders(path: string, env: NodeJS.ProcessEnv = process.env): Promise<Record<string, unknown>> {
  const S = await contactModule<SettleLib>('settle');
  const dry = env['SIGELO_MARKET_DRY_RUN'] === '1';
  const xmr = await import('./sigelo-agent-monero.ts'), store = await import('./sigelo-agent.ts');
  const out: Record<string, unknown> = { stripe: dry ? S.stubStripe({ sessions: [] }) : S.liveStripe({}) };
  if (dry) out['escrow'] = S.stubEscrow({ provider: 'escrow.com' });
  try { xmr.wallet(store.load(path)); } catch { return out; }
  const invoice = async ({ amount, memo, ttl }: { amount: string; memo: string; ttl: number }): Promise<{ addr: string; invoice: unknown }> => {
    const r = xmr.withLock(path, () => { const s = store.load(path), x = xmr.receive(s, 0); store.save(path, s); return x; });
    const s = store.load(path);
    return { addr: r.address, invoice: xmr.invoice(s, { addr: r.address, amount, memo: memo.slice(0, 100), ttl }, Math.floor(Date.now() / 1000), signer(path, s)) };
  };
  const rpc = env['SIGELO_MARKET_WALLET_RPC'];
  out['monero'] = rpc && !dry ? S.moneroRpc({ url: rpc, login: env['SIGELO_MARKET_WALLET_LOGIN'] ?? null, invoice }) : { invoice };
  return out;
}
const note = (s: string): void => console.error(`sigelo-agent: ${safeText(s)}`);
type Rec = Record<string, unknown>;
interface Market {
  paths: { catalog: string; market: string };
  setup(f: Rec): Rec; settings(): Rec | null; catalog(): { catalog: Rec & { entries: Rec[]; seller: Rec; rev: number } } | null;
  addEntry(e: Rec): { entry: Rec; rev: number }; removeEntry(id: string): Promise<Rec>; putAsset(b: Uint8Array, type: string, o?: { digital?: boolean }): Rec & { sha256: string; size: number; type: string };
  publish(o?: { notice?: boolean }): Promise<{ rows: Rec[]; refused: Rec[]; ask: string }>; unpublish(): Promise<Rec>; status(): Rec & { rows: Rec[]; published: boolean; held: boolean };
  search(o: Rec): Promise<{ codes: string[]; asked: number; results: (Rec & { entry: Rec; seller: Rec; words: string })[]; failed: Rec[] }>;
  request(o: Rec): Promise<Rec>; requests(): Rec[]; sent(): Rec[]; answer(id: string, what: string): Promise<Rec>; notice(): { text: string; acked: boolean };
  attach(): void;
}
interface MarketLib { makeMarket(o: object): Market; runOp(m: Market, op: string, o: Rec): Promise<unknown>; coverOf(b: Uint8Array, name: string): Rec; NOTICE_TEXT: string }
interface Catalog { centsOf(t: string): string; money(c: string, cur: string): string; parseHours(t: string): unknown; vatRateOf(x: unknown): number | null }
interface Vat { vatOf(country: unknown): number | null }
interface Unspsc { search(q: string): { code: string; label: string; level: string }[]; NOTE: string }

// Flags: those that take a value; --gallery takes several (each file until the next flag).
const VALUED = new Set(['--name', '--country', '--currency', '--vat', '--hours', '--lang', '--monero', '--stripe-link', '--stripe-key', '--coin', '--iban', '--bic', '--cat', '--title', '--price', '--vat-rate',
  '--unit', '--qty', '--settle', '--was', '--text', '--text-file', '--cover', '--media', '--digital', '--i18n-file', '--id', '--max', '--gross', '--identity', '--vis',
  '--xmr-rate', '--stripe-whsec', '--public-url', '--escrow', '--net-days', '--deadline-days', '--ahead', '--peppol', '--method', '--ref', '--carrier', '--tracking']);
const BARE = new Set(['--from', '--json', '--yes', '--want', '--sent', '--operator', '--dry-run', '--xml']);
/** The flags as parse reads them: 1 takes the next word, 0 stands alone, 2 every word up to the next flag (--gallery); the host's
 *  queue (sigelo-agent-hostqueue.ts) classes a queued market command with it. FILE_FLAGS: those whose words are files read here. */
export const flagKinds = (): Map<string, 0 | 1 | 2> => new Map<string, 0 | 1 | 2>([...[...VALUED].map((f) => [f, 1] as const), ...[...BARE].map((f) => [f, 0] as const), ['--gallery', 2]]);
export const FILE_FLAGS: ReadonlySet<string> = new Set(['--text-file', '--cover', '--media', '--digital', '--i18n-file', '--gallery']);
function parse(rest: string[]): { args: string[]; flags: Map<string, string>; gallery: string[] } {
  const args: string[] = [], flags = new Map<string, string>(), gallery: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--gallery') { while (rest[i + 1] !== undefined && !rest[i + 1]!.startsWith('--')) gallery.push(rest[++i]!); continue; }
    if (!a.startsWith('--')) { args.push(a); continue; }
    if (BARE.has(a)) { flags.set(a, ''); continue; }
    if (!VALUED.has(a)) throw Object.assign(new Error(`unknown flag ${a}`), { usage: true });
    const v = rest[++i];
    if (v === undefined) throw Object.assign(new Error(`${a} needs a value`), { usage: true });
    if (flags.has(a)) throw Object.assign(new Error(`${a} given twice`), { usage: true });
    flags.set(a, v);
  }
  return { args, flags, gallery };
}
const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', png: 'image/png', mp4: 'video/mp4', webm: 'video/webm', ogg: 'audio/ogg', mp3: 'audio/mpeg', pdf: 'application/pdf', epub: 'application/epub+zip', zip: 'application/zip' };
const typeOf = (f: string): string => TYPES[(/\.([a-z0-9]+)$/i.exec(f)?.[1] ?? '').toLowerCase()] ?? 'application/octet-stream';

/** One line per entry, for people. */
function entryLine(e: Rec, cur: string, C: Catalog): string {
  const price = e['gross'] ? C.money(String(e['gross']), cur) : e['gross_max'] ? `up to ${C.money(String(e['gross_max']), cur)}` : 'no price';
  return `${String(e['id'])}  ${e['kind'] === 'want' ? 'want ' : 'offer'}  ${String(e['cat']).replace('unspsc:', '')}  ${String(e['title'])} · ${price}${e['kind'] === 'offer' ? ` (VAT ${String(e['vat_rate'])} % incl.)` : ''}${e['vis'] && e['vis'] !== 'public' ? ` [${String(e['vis'])}]` : ''}`;
}

/** `sigelo-agent market <verb> …` → 0 done, 1 refused or failed, 2 usage or no identity. */
export async function main(rest: string[]): Promise<number> {
  const usage = (why: string): number => { note(`market: ${why}`); console.error(USAGE); return 2; };
  let p;
  try { p = parse(rest); } catch (e) { return usage((e as Error).message); }
  const { args, flags, gallery } = p, verb = args[0] ?? '', sub = args[1];
  const json = flags.has('--json');
  let path: string;
  try { path = actingFile('market', flags.get('--identity'), flags.has('--operator')); } catch (e) { note((e as Error).message); return 2; }
  if (!['setup', 'offer', 'want', 'list', 'remove', 'publish', 'unpublish', 'search', 'request', 'requests', 'taxonomy', ...DEAL_VERBS].includes(verb)) return usage(verb ? `no verb ${JSON.stringify(verb)}` : 'which verb?');
  let lib, M: MarketLib, C: Catalog, U: Unspsc, V: Vat;
  try {
    ({ lib } = await contactLib());
    [M, C, U, V] = await Promise.all([contactModule<MarketLib>('market'), contactModule<Catalog>('catalog'), contactModule<Unspsc>('unspsc'), contactModule<Vat>('vat')]);
  } catch (e) { note((e as Error).message.split('\n')[0]!); debug(e); return 1; }
  if (verb === 'taxonomy') {
    const r = U.search(args.slice(1).join(' '));
    if (json) out({ codes: r, note: U.NOTE }); else { for (const x of r) console.log(`${x.code.replace('unspsc:', '')}  ${x.label} (${x.level})`); note(U.NOTE); }
    return r.length ? 0 : 1;
  }
  if (!existsSync(path)) { note(noIdentity(path, flags.has('--operator'))); return 2; }
  const SESSION = verb === 'search' || verb === 'request' || (verb === 'requests' && sub !== undefined) || ['order', 'orders', 'paid', 'ship', 'agreement', 'deliver'].includes(verb)
    || (verb === 'invoice' && !flags.has('--xml') && !flags.has('--dry-run'));
  let w: { pid: number; kind: 'ui' | 'watch' } | null = null;
  if (SESSION) {
    try { w = holderFor(path, `market ${verb}`, true); } catch (e) { note((e as Error).message); return 1; }
  }
  const c = new lib.Carrier({
    identity: () => { let s; try { s = load(path); } catch (e) { throw unreadable(path, e); } return { sign: signer(path, s).sign, bundle: bundleOf(s) }; },
    ...lib.pathsFor(path), ...lib.optionsFromEnv(), keep: true,
    onEvent: (e: { type?: string }) => { if (e.type === 'pow') note('proof of work for a new identity: about 30 s on a phone, minutes under load'); },
  }) as unknown as { stop(): Promise<void> };
  const m = M.makeMarket({ carrier: c, base: path.replace(/\.json$/, '') });
  // Beside a watcher: the verb runs on its session (askWatcher 'market', the watcher's market).
  // Orders and invoices (settle.mjs): this process's engine over the same files; a watcher's runs them on its session.
  if (DEAL_VERBS.includes(verb)) {
    const S = await contactModule<SettleLib>('settle');
    const D = S.makeDeals({ carrier: c, market: m, base: path.replace(/\.json$/, ''), providers: await dealProviders(path) });
    Object.assign(m, { runDeal: (op: string, o: unknown) => S.runDeal(D, op, o) });
    // No watcher: what came for the deals (an invoice, an agreement, a status) is collected now and taken; the rest stays.
    if (!w && verb !== 'pay') {
      const cc = c as unknown as { sync(): Promise<void>; take(f: (x: { label?: string; type?: string }) => boolean): unknown[] };
      await cc.sync().catch(() => {});
      for (const x of cc.take((x) => S.DEAL_LABELS.has(String(x.label)))) await D['take']!(x as never);
      // Files stay for inbox; a deal waiting for one (a release) checks it all the same.
      for (const x of (cc as unknown as { peek(): { type?: string }[] }).peek()) if (x.type === 'file') await D['take']!(x as never);
    }
  }
  const run = async (op: string, o: Rec, ms = 60_000): Promise<unknown> => (w ? askWatcher(path, 'market', [op, o], ms) : M.runOp(m, op, o));
  const price = (k: string): string | undefined => (flags.has(k) ? C.centsOf(flags.get(k)!) : undefined);
  const num = (k: string): number | undefined => {
    if (!flags.has(k)) return undefined;
    const n = Number(flags.get(k));
    if (!Number.isSafeInteger(n)) throw Object.assign(new Error(`${k}: a whole number`), { usage: true });
    return n;
  };
  try {
    switch (verb) {
      case 'setup': {
        const coin = flags.get('--coin'), keeper = Boolean(process.env['SIGELO_WALLET_URL'] && process.env['SIGELO_WALLET_TOKEN']);
        const monero = flags.get('--monero') ?? (keeper ? 'keeper' : 'off');
        if (monero !== 'keeper' && monero !== 'off') return usage('--monero: keeper or off');
        const kept = (JSON.parse(existsSync(m.paths.market) ? readFileSync(m.paths.market, 'utf8') : '{}') as { setup?: Rec }).setup ?? {};
        const s = m.setup({
          ...kept,
          ...(flags.has('--name') && { name: flags.get('--name') }), ...(flags.has('--country') && { country: flags.get('--country')!.toUpperCase() }),
          ...(flags.has('--currency') && { currency: flags.get('--currency')!.toUpperCase() }), ...(flags.has('--vat') && { vat_id: flags.get('--vat') }),
          ...(flags.has('--hours') && { hours: C.parseHours(flags.get('--hours')!) }), ...(flags.has('--lang') && { lang: flags.get('--lang') }),
          monero: monero === 'keeper' ? 'keeper' : null,
          ...(flags.has('--stripe-link') && { stripe_link: flags.get('--stripe-link') }), ...(flags.has('--stripe-key') && { stripe_key: flags.get('--stripe-key') }),
          ...(coin !== undefined && { coin: { chain: coin.split(':')[0], addr: coin.split(':').slice(1).join(':') } }),
          ...(flags.has('--iban') && { bank: { iban: flags.get('--iban')!.replace(/\s/g, ''), ...(flags.has('--bic') && { bic: flags.get('--bic') }) } }),
        });
        if (json) out(s);
        note(`market setup: ${String(s!['name'])}, ${String(s!['country'])}, prices in ${String(s!['currency'])} gross${s!['monero'] === 'keeper' ? '; Monero through your keeper' : ''}${s!['stripe_link'] || s!['stripe_key'] || s!['coin'] || s!['bank'] ? '; card, coin and bank details kept for invoices (not used yet)' : ''}`);
        // Checking "I paid" needs the wallet connection (MARKET.md "Checking I paid"): said at setup, where it is missing.
        if (s!['monero'] === 'keeper' && !process.env['SIGELO_MARKET_WALLET_RPC']) note('market setup: a buyer\'s "I paid" in Monero is not checked here: set SIGELO_MARKET_WALLET_RPC (your keeper\'s monero-wallet-rpc, SIGELO_MARKET_WALLET_LOGIN user:pass) for the watcher to check payments and mark them paid; without it, look in your wallet and Mark paid');
        return 0;
      }
      case 'offer': case 'want': {
        if (sub !== 'add') return usage(`${verb} add`);
        if (!flags.has('--cat') || !flags.has('--title')) return usage(`${verb} add: --cat and --title`);
        if (verb === 'offer' && !flags.has('--price')) return usage('offer add: --price (gross, tax included)');
        const text = flags.has('--text-file') ? readFileSync(flags.get('--text-file')!, 'utf8') : flags.get('--text');
        const assets = (fs: string[], kind: string): Rec[] => fs.map((f) => { const b = new Uint8Array(readFileSync(f)); note(`${kind} ${basename(f)}: kept`); return m.putAsset(b, typeOf(f)); });
        const settle = flags.get('--settle');
        // A digital file (design/market.md §7): kept apart, named in the entry, never served by the catalog ask.
        const digital = (f: string): Rec => { const b = new Uint8Array(readFileSync(f)); const a = m.putAsset(b, typeOf(f), { digital: true }); note(`digital file ${basename(f)}: kept, never served by the listing`); return { sha256: a.sha256, size: a.size, type: a.type }; };
        // --vat-rate, else the seller's country's standard rate (vat.mjs), else 0 and said.
        const vatRate = (): number => {
          if (flags.has('--vat-rate')) { const v = C.vatRateOf(flags.get('--vat-rate')!); if (v === null) throw Object.assign(new Error('--vat-rate: percent, at most one decimal, like 19 or 25.5'), { usage: true }); return v; }
          const country = m.settings()?.['country'], std = V.vatOf(country);
          if (std === null) note(`no standard VAT rate known for ${String(country ?? 'your country')}: 0 % set; give --vat-rate`);
          return std ?? 0;
        };
        const e: Rec = {
          kind: verb, cat: flags.get('--cat'), title: flags.get('--title'), unit: flags.get('--unit') ?? 'piece',
          ...(flags.has('--id') && { id: flags.get('--id') }),
          ...(verb === 'offer' ? { gross: price('--price'), vat_rate: vatRate() } : { ...(flags.has('--max') && { gross_max: price('--max') }) }),
          ...(flags.has('--qty') && { qty: num('--qty') }), ...(settle !== undefined && { settle: settle.split(',') }),
          ...(flags.has('--was') && { badge: { was: price('--was') } }), ...(flags.has('--from') && { badge: { from: true } }),
          ...(text !== undefined && { text }),
          ...(flags.has('--cover') && { cover: M.coverOf(new Uint8Array(readFileSync(flags.get('--cover')!)), basename(flags.get('--cover')!)) }),
          ...(gallery.length > 0 && { gallery: assets(gallery, 'picture') }),
          ...(flags.has('--media') && { media: assets([flags.get('--media')!], 'clip')[0] }),
          ...(flags.has('--digital') && { digital: { ...digital(flags.get('--digital')!), name: basename(flags.get('--digital')!).slice(0, 120) } }),
          ...(flags.has('--i18n-file') && { i18n: JSON.parse(readFileSync(flags.get('--i18n-file')!, 'utf8')) }),
          ...(flags.has('--vis') && { vis: flags.get('--vis') }),
        };
        const r = m.addEntry(e), cur = String(m.catalog()!.catalog.seller['currency']);
        if (json) out(r);
        note(`added: ${entryLine(r.entry, cur, C)} (rev ${r.rev})${m.status().published ? '; market publish to list its category' : ''}`);
        return 0;
      }
      case 'list': {
        const cat = m.catalog(), st = m.status();
        if (json) { out({ catalog: cat?.catalog ?? null, setup: m.settings(), ...st }); return 0; }
        if (!cat) { note('market list: no catalog yet (market setup, then market offer add)'); return 0; }
        const cur = String(cat.catalog.seller['currency']);
        for (const e of cat.catalog.entries) console.log(entryLine(e, cur, C));
        note(`rev ${cat.catalog.rev}; ${st.published ? `published: ${st.rows.length} listings${st.held ? ', answering now' : ', found while sigelo-agent watch or the page runs'}` : 'not published (market publish)'}`);
        return 0;
      }
      case 'remove': {
        if (!sub) return usage('remove <id>');
        const r = await m.removeEntry(sub);
        if (json) out(r);
        if (r['code_stopped']) note(`its public code stopped`);
        if (m.status().published) { const p2 = await m.publish({ notice: true }); note(`removed ${sub}; listings now ${p2.rows.length}`); kick(path); } else note(`removed ${sub}`);
        return 0;
      }
      case 'publish': {
        const n = m.notice();
        if (!n.acked && !flags.has('--yes')) { note(`${n.text}\nmarket publish --yes: you have read this.`); return 1; }
        const r = await m.publish({ notice: true });
        kick(path);
        if (json) out(r);
        for (const x of r.refused) note(`not listed: ${String(x['code'])} (${String(x['kind'])}): ${String(x['check'])} ${String(x['detail'] ?? '')}`);
        note(`published: ${r.rows.length} listings at your relay; found while sigelo-agent watch or the page runs on this identity, renewed each day there`);
        return r.refused.length ? 1 : 0;
      }
      case 'unpublish': { const r = await m.unpublish(); kick(path); if (json) out(r); note(`unpublished: ${String(r['removed'])} listings removed`); return 0; }
      case 'search': {
        const q = args.slice(1).join(' ');
        if (!q && !flags.has('--cat')) return usage('search "<words>" or --cat <code>');
        const r = await run('search', { q, ...(flags.has('--cat') && { cat: flags.get('--cat') }), kind: flags.has('--want') ? 'want' : 'offer' }) as Awaited<ReturnType<Market['search']>>;
        if (json) { out(r); return 0; }
        for (const x of r.results) {
          const e = x.entry, cur = String(x.seller['currency']);
          console.log(`${entryLine(e, cur, C)}  — ${String(x.seller['name'])}, ${String(x.seller['country'])} (${x.words}) · ${String(x['ask'])}${x['match'] === 'category' ? ' · same category' : ''}${x['lang'] !== 'en' ? ` · in ${String(x['lang'])}` : ''}`);
        }
        for (const f of r.failed) note(`not read: ${String(f['ask'] ?? f['code'])}: ${String(f['check'])}`);
        note(r.results.length ? `${r.results.length} found among ${r.asked} sellers online · market request <k/…> <entry>` : 'Nobody online sells this now.');
        return 0;
      }
      case 'request': {
        if (args.length < 3) return usage('request <did|k/…> <entry> [--gross <price>]');
        const r = await run('request', { listing: args[1], entry: args[2], ...(flags.has('--gross') && { gross: price('--gross') }), ...(flags.has('--settle') && { settle: flags.get('--settle') }) }, 120_000) as Rec;
        if (json) out(r);
        note(`request ${String(r['id'])} sent to ${String(r['name'])} for ${String(r['title'])}: if they accept, you pair and their first message names it; no answer after 7 days ends it`);
        return 0;
      }
      case 'pay': {
        const p: Rec = {};
        if (flags.has('--xmr-rate')) p['xmr_rate'] = price('--xmr-rate');
        for (const [f, k] of [['--stripe-whsec', 'stripe_whsec'], ['--public-url', 'public_url'], ['--peppol', 'peppol']] as const) if (flags.has(f)) p[k] = flags.get(f) === 'off' ? null : flags.get(f);
        if (flags.has('--escrow')) { const [prov, ...key] = flags.get('--escrow')!.split(':'); p['escrow'] = prov === 'off' ? null : { provider: prov, ...(key.length && { key: key.join(':') }) }; }
        if (flags.has('--net-days')) p['net_days'] = num('--net-days');
        if (flags.has('--deadline-days')) p['deadline_days'] = num('--deadline-days');
        if (flags.has('--ahead')) p['ahead'] = flags.get('--ahead') === 'on';
        const r = await run(Object.keys(p).length ? 'deal.set' : 'deal.settings', p) as Rec;
        out(r);
        const u = r['hook_urls'] as Rec | null;
        if (u) note(`webhooks: give Stripe ${String(u['stripe'])} (checkout.session.completed, checkout.session.async_payment_succeeded); an escrow service ${String(u['escrow'])}`);
        return 0;
      }
      case 'order': {
        if (!sub || !args[2]) return usage('order <seller> <entry> [--qty <n>] [--settle <how>]');
        const who = (c as unknown as { contacts(): { contacts: { did: string; name: string; revoked?: boolean }[] } }).contacts().contacts.find((x) => !x.revoked && (x.did === sub || x.name === sub));
        if (!who) { note(`order: no contact ${sub}: pair with the seller first (market request)`); return 1; }
        const r = await run('deal.order', { to: who.did, lines: [{ entry: args[2], qty: num('--qty') ?? 1 }], settle: flags.get('--settle') ?? 'prepay', draft: false }, 120_000) as Rec;
        if (json) out(r);
        note(`order ${String(r['id'])} sent to ${who.name}: its invoice (or an agreement to sign first) comes back; market orders`);
        return 0;
      }
      case 'orders': {
        const r = await run('deal.orders', {}) as { orders: Rec[] };
        if (json) { out({ ...r, ...(await run('deal.invoices', {}) as Rec), ...(await run('deal.agreements', {}) as Rec) }); return 0; }
        for (const o of r.orders) {
          const iv = o['invoice_doc'] as Rec | null;
          console.log(`${String(o['id'])}  ${o['role'] === 'seller' ? 'sold to' : 'bought from'} ${String(o['name'] ?? o['peer'])}  ${String(o['settle'])}  ${String(o['state'])}${o['total_gross'] ? ` · ${C.money(String(o['total_gross']), String(o['currency'] ?? ''))}` : ''}${iv ? ` · ${String(iv['id'])} ${String(iv['status'])}` : ''}`);
        }
        if (!r.orders.length) note('no orders yet');
        return 0;
      }
      case 'invoice': {
        if (!sub) return usage('invoice <order> [--dry-run] | invoice <INV-…> --xml');
        if (flags.has('--xml')) { process.stdout.write(String((await run('deal.ubl', { invoice: sub }) as Rec)['xml'])); return 0; }
        const r = await run('deal.invoice', { order: sub, dry_run: flags.has('--dry-run') }, 120_000) as Rec;
        out(r);
        if (!flags.has('--dry-run')) note(`invoice ${String((r['invoice'] as Rec)['id'])} sent`);
        return 0;
      }
      case 'paid': {
        if (!sub || !flags.has('--method') || !flags.has('--ref')) return usage('paid <INV-…> --method <how> --ref <reference>');
        const r = await run('deal.paid', { invoice: sub, method: flags.get('--method'), ref: flags.get('--ref') }, 120_000) as Rec;
        if (json) out(r);
        note(`${String((r['invoice'] as Rec)['id'])} paid: the buyer has your signed receipt; a file it bought goes now`);
        return 0;
      }
      case 'ship': {
        if (!sub) return usage('ship <order> [--carrier <c>] [--tracking <t>]');
        out(await run('deal.ship', { order: sub, ...(flags.has('--carrier') && { carrier: flags.get('--carrier') }), ...(flags.has('--tracking') && { tracking: flags.get('--tracking') }) }, 120_000));
        return 0;
      }
      case 'agreement': {
        if (sub !== 'sign' || !args[2]) return usage('agreement sign <order>');
        const r = await run('deal.sign', { order: args[2] }, 120_000) as Rec;
        if (json) out(r);
        note('signed by both');
        return 0;
      }
      case 'deliver': {
        if (!sub || !args[2]) return usage('deliver <order> <file>');
        if (!existsSync(args[2])) { note(`deliver: no file ${args[2]}`); return 2; }
        const r = await run('deal.deliver', { order: sub, file: resolvePath(args[2]) }, 300_000) as Rec;
        if (json) out(r);
        note(`delivered: ${String(r['state'])}`);
        return 0;
      }
      case 'requests': {
        if (sub === undefined) {
          const l = flags.has('--sent') ? m.sent() : m.requests();
          if (json) { out(flags.has('--sent') ? { sent: l } : { requests: l }); return 0; }
          // A home group's (kind group, GROUPS.md "Contact requests"): the group named, no entry nor price.
          for (const r of l) console.log(r['kind'] === 'group' ? (flags.has('--sent') ? `${String(r['id'])}  ${String(r['state'])}  ${String(r['name'])}: from the group ${String(r['group_name'])}`
            : `${String(r['id'])}  ${String(r['name'])} (${String(r['words'])}), from the group ${String(r['group_name'])}, wants to be a contact · market requests accept|decline|block ${String(r['id'])}`)
            : flags.has('--sent') ? `${String(r['id'])}  ${String(r['state'])}  ${String(r['name'])}: ${String(r['title'])} · ${C.money(String(r['gross']), String(r['currency']))}`
            : `${String(r['id'])}  ${String(r['words'])} asks about ${String(r['title'])} · ${C.money(String(r['gross']), String(r['currency']))} · market requests accept|decline|block ${String(r['id'])}`);
          if (!l.length) note(flags.has('--sent') ? 'no requests sent' : 'no requests waiting');
          return 0;
        }
        if (!['accept', 'decline', 'block'].includes(sub) || !args[2]) return usage('requests accept|decline|block <id>');
        const r = await run('answer', { id: args[2], what: sub }, 120_000) as Rec;
        if (json) out(r);
        note(sub === 'accept' ? `accepted: pairing at tier friend (${String(r['pairing'])}); the entry line goes first once paired` : sub === 'decline' ? `declined${r['told'] ? ': told' : ' (nothing is sent after the first minute)'}` : `blocked: ${String(r['did'])}`);
        return 0;
      }
    }
    return usage('which verb?');
  } catch (e) {
    if ((e as { usage?: boolean }).usage) return usage((e as Error).message);
    note(`market ${verb}: ${(e as Error).message}`); debug(e, { identity: path }); return 1;
  } finally {
    if (!w) await c.stop().catch(() => {});
  }
}
