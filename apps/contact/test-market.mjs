// SPDX-License-Identifier: AGPL-3.0-only
// The market's client core (market.mjs, catalog.mjs, unspsc.mjs; design/market.md M1): the checks first (codes, entries,
// languages, caps, frames, statement tampering); then, with the relay checkout beside apps/contact/ (SIGELO_RELAY_DIR,
// else ../../relay), on a loopback relay with one clock: a seller publishes (rows per code, class and family), is found while its
// carrier holds the ask topic, not after it stops nor outside its hours; renews; hits the row cap; a buyer searches by
// words (any language) and by code, gets the catalog sealed to its key and verified, fetches a picture by hash; a blocked
// DID gets no answer; a contact request carries the buyer's own long code: accepted, the two pair at tier friend and the
// entry line arrives; another declined within 60 s (seen as refused); another lapses after 7 days.
//   node apps/contact/test-market.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalize, keygen } from 'sigelo';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import * as U from './unspsc.mjs';
import * as C from './catalog.mjs';
import * as M from './market.mjs';
import { signStatement } from './statement.mjs';
import { VAT_STD, vatOf } from './vat.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await sleep(50); } return Boolean(await cond()); };

const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let now = Date.parse('2026-11-13T10:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-market-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
const jpeg = (n, fill = 7) => { const b = new Uint8Array(n).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40]); return b; };

// ================================================================ checks, no relay
{
  ok(U.SEGMENTS.length === 57 && U.checkCode('50201706') === 'unspsc:50201706' && U.checkCode('unspsc:50 20 17 06') === 'unspsc:50201706', 'checkCode: 8 digits, prefix and spaces taken');
  ok(checkOf(() => U.checkCode('5020170')) === 'market_cat' && checkOf(() => U.checkCode('99201706')) === 'market_cat', 'checkCode: 7 digits, an unknown segment: market_cat');
  ok(U.catOf('unspsc:50201706') === createHash('sha256').update('sigelo-listing/0unspsc:50201706').digest('hex'), 'catOf: SHA-256("sigelo-listing/0" ‖ "unspsc:<code>"), hex');
  const s = U.search('fresh coffee beans').map((x) => x.code);
  ok(s[0] === 'unspsc:50201700' && U.search('50201706 nails').map((x) => x.code).slice(0, 2).join() === 'unspsc:50201706,unspsc:31162000', 'search: words → the most specific codes offline; a typed code first', JSON.stringify(s));
  // A dozen words people type, each to the code a seller of it would pick (class, else family, else segment), first.
  const first = { nails: '31162000', screws: '31161500', coffee: '50201700', 'coffee beans': '50201700', plumber: '72151100', 'web design': '81112100',
    'olive oil': '50151500', laptop: '43211500', 'ai agent': '81111500', 'tyres': '25172500', 'dog food': '10121800', 'wedding photographer': '82131600',
    translator: '82111800', 'house cleaning': '76111500', cheese: '50131800', furniture: '56100000', food: '50000000', tutoring: '86130000' };
  for (const [q, code] of Object.entries(first)) {
    const r = U.search(q);
    ok(r[0]?.code === `unspsc:${code}` && r[0].level === U.levelOf(code) && r[0].label === U.labelOf(code) && r.length <= 8, `search "${q}" → ${code} first`, JSON.stringify(r.slice(0, 3)));
  }
  const cf = U.search('coffee').map((x) => x.code);
  ok(!cf.includes('unspsc:50200000') && !cf.includes('unspsc:50000000'), 'search: a family or segment drops out where a class under it matched the same words as well', JSON.stringify(cf));
  ok(U.search('nuts').map((x) => x.code).slice(0, 2).sort().join() === 'unspsc:31161700,unspsc:50100000', 'search: an ambiguous word gives both senses (hardware nuts, edible nuts)', JSON.stringify(U.search('nuts')));
  ok(U.search('vegetable')[0]?.code === 'unspsc:50400000' && U.search('berry').some((x) => x.code === 'unspsc:50300000') && U.search('coff').some((x) => x.code === 'unspsc:50201700'), 'search: singular and plural are one; a beginning of 4 letters matches');
  ok(U.search('food drink coffee tea wine beer bread cheese meat fish fruit milk').length === 8 && U.search('zzzz').length === 0, 'search: at most 8 codes; nothing for an unknown word');
  // Row counts per entry: its code, its class and its family, never the segment: ≤ 3.
  ok(U.rowCodes('50201706').join() === 'unspsc:50201706,unspsc:50201700,unspsc:50200000' && U.rowCodes('31162000').join() === 'unspsc:31162000,unspsc:31160000'
    && U.rowCodes('50200000').join() === 'unspsc:50200000' && U.rowCodes('50000000').join() === 'unspsc:50000000', 'rowCodes: commodity 3 rows, class 2, family 1, segment 1');
  ok(U.chainOf('50201706').length === 4 && U.labelOf('50201706') === U.labelOf('50201700') && U.labelOf('50209999') === U.labelOf('50200000') && U.labelOf('50999900') === U.labelOf('50000000'), 'labelOf: the code\'s own label, else the nearest level above that has one');
  ok(U.lookupCodes(['unspsc:50000000']).includes('unspsc:50200000') && U.lookupCodes(['unspsc:50000000'])[0] === 'unspsc:50000000' && U.lookupCodes(U.search('food drink coffee tea wine beer bread cheese meat fish fruit milk').map((x) => x.code)).length <= 24, 'lookupCodes: a segment asks for itself and its labelled families, ≤ 24');
  ok(checkOf(() => U.checkCode('50200006')) === 'market_cat' && checkOf(() => U.checkCode('50200000')) === 'accepted', 'checkCode: a class 00 under a code that is not a family: market_cat');
  // The bundled table: our labels (≤ 40), our words (≤ 12, lower case), unique codes, and the file small.
  const lv = U.CODES.reduce((a, x) => ({ ...a, [x.level]: (a[x.level] ?? 0) + 1 }), {});
  ok(lv.segment === 57 && lv.family >= 150 && lv.class >= 250 && new Set(U.CODES.map((x) => x.code)).size === U.CODES.length, 'CODES: 57 segments, families and classes, each code once', JSON.stringify(lv));
  ok(U.CODES.every((x) => x.label.length <= 40 && x.words.length <= 12 && x.words.every((w) => w === w.toLowerCase() && w.trim() === w && w !== '') && x.code === U.checkCode(x.code) && U.levelOf(x.code) === x.level), 'CODES: labels ≤ 40 characters, ≤ 12 lower-case words, valid codes at their level',
    JSON.stringify(U.CODES.filter((x) => x.label.length > 40 || x.words.length > 12).slice(0, 3)));
  const size = readFileSync(join(HERE, 'unspsc.mjs')).length;
  ok(size <= 120 * 1024, `unspsc.mjs ≤ 120 KB (${size} bytes)`);
  // UNSPSC titles quoted on Wikipedia's UNSPSC page (its examples and the segment tree): none is one of our labels.
  const official = ['Live Plant and Animal Material and Accessories and Supplies', 'Live animals', 'Livestock', 'Cats', 'Office Equipment and Accessories and Supplies',
    'Office Equipment, Accessories and Supplies', 'Office supplies', 'Ink and lead refills', 'Lead refills', 'Mineral and Textile and Inedible Plant and Animal Materials',
    'Chemicals including Bio Chemicals and Gas Materials', 'Paper Materials and Products', 'Fuels and Fuel Additives and Lubricants and Anti corrosive Materials',
    'Tools and General Machinery', 'Electronic Components and Supplies', 'Food Beverage and Tobacco Products', 'Drugs and Pharmaceutical Products', 'Published Products',
    'Cleaning Equipment and Supplies', 'Sports and Recreational Equipment and Supplies and Accessories', 'Apparel and Luggage and Personal Care Products',
    'Domestic Appliances and Supplies and Consumer Electronic Products', 'Information Technology Broadcasting and Telecommunications', 'Medical Equipment and Accessories and Supplies'];
  const norm = (t) => U.wordsOf(t).join(' ');
  const clash = U.CODES.filter((x) => official.some((o) => norm(o) === norm(x.label)));
  ok(clash.length === 0, 'no label of ours is a UNSPSC title quoted on Wikipedia', JSON.stringify(clash));
  ok(U.segmentOf('unspsc:50201706') === 'unspsc:50000000' && U.levelOf('50201700') === 'class' && U.levelOf('50000000') === 'segment', 'segmentOf, levelOf');
  ok(!/UNSPSC[^.]*title/i.test(JSON.stringify(U.CODES.map((x) => [x.label, x.words]))) && /no UNSPSC titles/.test(U.NOTE) && /labels and search words ours/.test(U.NOTE), 'no UNDP titles bundled: our own labels, the note says so');

  const e = { id: 'coffee', kind: 'offer', cat: '50201706', title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece' };
  ok(checkOf(() => C.checkEntry(e)) === 'accepted' && C.checkEntry(e).cat === 'unspsc:50201706', 'an offer: accepted, its cat as unspsc:<8>');
  const bad = [
    [{ ...e, gross: '18.90' }, 'gross with a point'], [{ ...e, gross: 1890 }, 'gross a number'], [{ ...e, net: '1500' }, 'a net field'], [{ ...e, unit: 'litre' }, 'unit litre'],
    [{ ...e, text: 'x'.repeat(2001) }, 'text of 2,001'], [{ ...e, title: 'a‮b' }, 'a bidi override in the title'], [{ ...e, vat_rate: 7.55 }, 'a vat_rate of two decimals'], [{ ...e, vat_rate: 100 }, 'a vat_rate of 100'], [{ ...e, vat_rate: '7.5.0' }, 'a vat_rate "7.5.0"'], [{ ...e, vat_rate: -1 }, 'a negative vat_rate'],
    [{ ...e, i18n: { de: { text: 'x'.repeat(2001) } } }, 'an i18n text of 2,001'], [{ ...e, i18n: Object.fromEntries(['de', 'fr', 'it', 'es', 'nl', 'pl'].map((l) => [l, { title: 't' }])) }, 'six languages'],
    [{ ...e, i18n: { German: { title: 't' } } }, 'a language not BCP 47'], [{ ...e, gallery: Array.from({ length: 9 }, () => ({ sha256: 'a'.repeat(64), size: 10, type: 'image/jpeg' })) }, 'nine gallery pictures'],
    [{ ...e, gallery: [{ sha256: 'a'.repeat(64), size: 512 * 1024 + 1, type: 'image/jpeg' }] }, 'a picture over 512 KB'], [{ ...e, media: { sha256: 'a'.repeat(64), size: 2 * 1024 * 1024 + 1, type: 'video/mp4' } }, 'a clip over 2 MB'],
    [{ ...e, stickers: Array.from({ length: 5 }, () => ({ sha256: 'b'.repeat(64), size: 10, type: 'image/webp' })) }, 'five stickers'], [{ ...e, badge: { was: '1000' } }, 'a badge below the price'],
    [{ ...e, access: 'sales' }, 'access on a piece'], [{ ...e, kind: 'want', gross: undefined, gross_max: '2500', vat_rate: undefined, settle: ['cash'] }, 'settle cash'],
  ];
  for (const [x, what] of bad) ok(checkOf(() => C.checkEntry(x)) === 'market_catalog', `checkEntry, ${what}: market_catalog`, checkOf(() => C.checkEntry(x)));
  // VAT: percent with at most one decimal (FI 25.5, CH 8.1), a number or a decimal string, kept as a number.
  ok(C.checkEntry({ ...e, vat_rate: 25.5 }).vat_rate === '25.5' && C.checkEntry({ ...e, vat_rate: '8.1' }).vat_rate === '8.1' && C.checkEntry({ ...e, vat_rate: '25,5' }).vat_rate === '25.5' && C.checkEntry({ ...e, vat_rate: 0 }).vat_rate === 0
    && C.checkEntry({ ...e, vat_rate: '19' }).vat_rate === 19 && C.checkEntry({ ...e, vat_rate: '19.0' }).vat_rate === 19,
    'vat_rate: 25.5, "8.1", "25,5" kept as "25.5", "8.1"; 0, "19", "19.0" as whole numbers');
  ok(canonicalize(C.checkEntry({ ...e, vat_rate: 25.5 })).includes('"vat_rate":"25.5"'), 'vat_rate 25.5 in the catalog\'s JCS as "25.5" (JCS takes no fractions)');
  const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
  ok(EU.every((c) => typeof vatOf(c) === 'number') && vatOf('FI') === 25.5 && vatOf('CH') === 8.1 && vatOf('LI') === 8.1 && vatOf('DE') === 19 && vatOf('US') === null && vatOf('CA') === null && vatOf('XX') === null && vatOf(undefined) === null,
    'vat.mjs: the 27 EU countries, FI 25.5, CH and LI 8.1, DE 19; US, CA none (null)');
  ok(Object.values(VAT_STD).every((v) => C.vatRateOf(v) === v), 'vat.mjs: every rate a valid vat_rate (0 to 99.9, one decimal at most)');
  // A digital file (design §7): named in an offer, never served; its preview one of the entry's pictures or its clip.
  const G1 = { sha256: 'a'.repeat(64), size: 10, type: 'image/jpeg' }, DG = { sha256: 'f'.repeat(64), size: 3_355_443, type: 'application/pdf', name: 'guide.pdf' };
  const de = C.checkEntry({ ...e, gallery: [G1], digital: { ...DG, preview_sha256: G1.sha256 } });
  ok(de.digital.name === 'guide.pdf' && de.digital.preview_sha256 === G1.sha256 && C.assetsOf(de).length === 1 && C.keptOf(de).length === 2 && C.keptOf(de)[1].digital === true,
    'digital: accepted with a gallery preview; assetsOf (served) leaves it out, keptOf (kept) has it');
  const badD = [
    [{ ...e, digital: { ...DG, name: undefined } }, 'no name'], [{ ...e, digital: { ...DG, type: 'PDF' } }, 'a type not a media type'], [{ ...e, digital: { ...DG, name: '../x.pdf' } }, 'a name with a slash'],
    [{ ...e, digital: { ...DG, size: 64 * 1024 * 1024 + 1 } }, 'over 64 MB'], [{ ...e, gallery: [G1], digital: { ...DG, sha256: G1.sha256 } }, 'the file also a gallery picture'],
    [{ ...e, digital: { ...DG, preview_sha256: 'b'.repeat(64) } }, 'a preview not of the entry'], [{ ...e, digital: { ...DG, data: 'x' } }, 'an extra field'],
    [{ ...e, kind: 'want', gross: undefined, gross_max: '2500', vat_rate: undefined, digital: DG }, 'on a want'],
  ];
  for (const [x, what] of badD) ok(checkOf(() => C.checkEntry(x)) === 'market_catalog', `checkEntry digital, ${what}: market_catalog`, checkOf(() => C.checkEntry(x)));
  ok(checkOf(() => C.checkEntry({ ...e, digital: { ...DG, type: 'application/x-anything+zip' } })) === 'accepted', 'digital: any media type');
  ok(checkOf(() => C.checkEntry({ ...e, i18n: Object.fromEntries(['de', 'fr', 'it', 'es', 'nl'].map((l) => [l, { title: 't', text: 'ü'.repeat(2000) }])) })) === 'accepted', 'five languages, 2,000 characters each: accepted');
  ok(checkOf(() => M.coverOf(jpeg(24 * 1024 + 1))) === 'market_cover' && M.coverOf(jpeg(2000)).w === 64 && M.coverOf(jpeg(2000)).h === 32, 'cover: over 24 KB refused; its size read from the JPEG');
  ok(C.centsOf('18.9') === '1890' && C.centsOf('18,90') === '1890' && checkOf(() => C.centsOf('1.234')) === 'market_price' && C.money('1890', 'EUR') === '18.90 EUR', 'centsOf and money: no float');
  ok(C.parseHours('8-20,22-2').join('|') === '8,20|22,2' && C.parseHours('always') === null && checkOf(() => C.parseHours('8-8')) === 'market_hours', 'hours: UTC ranges');
  ok(M.NOTICE_TEXT.startsWith('You publish this listing yourself') && M.NOTICE_TEXT.endsWith('Sigelo moderates nothing it does not host.'), 'the notice, design/market.md §5 verbatim');
  // Frames: sealed to one key, opened by it alone, in parts, any order.
  const k = xwing.keygen(seed('frames')), other = xwing.keygen(seed('other'));
  const big = { v: M.ANSWER_V, assets: [{ sha256: 'c'.repeat(64), type: 'image/jpeg', data: 'A'.repeat(500 * 1024) }] };
  const fr = M.sealAnswer(big, k.publicKey, 'k/' + '1'.repeat(32));
  ok(fr.length === 3 && fr.every((f) => f.length <= M.FRAME_BYTES), `an answer of 500 KB: ${fr.length} frames, each ≤ 256 KB`);
  ok(canonicalize(M.openFrames([fr[2], fr[0], fr[1]], 'k/' + '1'.repeat(32), { secretKey: k.secretKey })[0]) === canonicalize(big), 'opened whole, in any order');
  ok(M.openFrames(fr, 'k/' + '1'.repeat(32), { secretKey: other.secretKey }).length === 0 && M.openFrames(fr, 'k/' + '2'.repeat(32), { secretKey: k.secretKey }).length === 0, 'another key, another topic: nothing');
  const tam = fr.map((f) => f.slice()); tam[0][tam[0].length - 1] ^= 1;
  ok(M.openFrames(tam, 'k/' + '1'.repeat(32), { secretKey: k.secretKey }).length === 0, 'a frame altered: nothing');

  // Statement tampering, offline: a seller's catalog and its statement, then changed.
  const a = agent('tamper'), b = agent('other');
  const cat = { v: C.CATALOG_V, did: a.did, rev: 1, iat: now, lang: 'en', ask: 'k/' + 'a'.repeat(32), kem: M.b64u(k.publicKey), seller: { name: 'Roastery', country: 'DE', currency: 'EUR' }, hours: null, entries: [C.checkEntry(e)] };
  const st = signStatement({ secret: a.secret, bundle: a.bundle }, C.statementText(cat), now);
  ok(checkOf(() => M.checkAnswer({ v: M.ANSWER_V, catalog: cat, statement: st }, cat.ask, now)) === 'accepted', 'a catalog and its statement: verified');
  ok(checkOf(() => M.checkAnswer({ v: M.ANSWER_V, catalog: { ...cat, entries: [{ ...cat.entries[0], gross: '990' }] }, statement: st }, cat.ask, now)) === 'market_catalog', 'a price changed after signing: refused');
  const stB = signStatement({ secret: b.secret, bundle: b.bundle }, C.statementText(cat), now);
  ok(checkOf(() => M.checkAnswer({ v: M.ANSWER_V, catalog: cat, statement: stB }, cat.ask, now)) === 'market_catalog', 'signed by another identity than the catalog names: refused');
  ok(checkOf(() => M.checkAnswer({ v: M.ANSWER_V, catalog: cat, statement: st }, 'k/' + 'b'.repeat(32), now)) === 'market_catalog', 'served on another ask topic: refused');
  ok(checkOf(() => M.checkAnswer({ v: M.ANSWER_V, catalog: cat, statement: st.replace(/.$/, (x) => (x === 'A' ? 'B' : 'A')) }, cat.ask, now)) === 'market_catalog', 'the signature line changed: refused');
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flow, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(0);
}

// ================================================================ on a loopback relay
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');
setTimeout(() => { console.log(`FAIL the run did not finish in 600 s (${count} checks so far)`); process.exit(1); }, 600000).unref();

const HOST = 'relay.test', FREE_ROWS = 6;
const dir = mkdtempSync(join(tmpdir(), 'sigelo-market-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1,
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }), market: { freeRows: FREE_ROWS } });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const make = (a) => {
  const id = join(dir, `${a.label}.local.json`);
  a.paths = pathsFor(id);
  a.events = [];
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...a.paths, relay: HOST, endpoints, clock: () => now, keep: true, backoff: [100, 400], retentionDays: 7, selfName: a.label });
  a.m = M.makeMarket({ carrier: a.c, base: id.replace(/\.json$/, ''), onEvent: (e) => a.events.push(e) });
  return a;
};
const listed = async (who, code) => (await who.c.relayHttp('GET', `/listings/${U.catOf(code)}`)).body?.listings ?? [];

try {
  const S = make(agent('roastery')), B = make(agent('buyer')), E = make(agent('eve')), F = make(agent('fred')), G = make(agent('greta'));
  for (const x of [S, B, E, F, G]) await x.c.sync();   // each proves its work once (relay/listings.mjs: a new identity lists after that)

  // ---- the seller sets up and fills its catalog
  ok(await failure(() => S.m.addEntry({ kind: 'offer', cat: '50201706', title: 'Coffee', gross: '1890', vat_rate: 7, unit: 'piece' })) === 'market_setup', 'an entry before setup: market_setup');
  S.m.setup({ name: 'Roastery', country: 'DE', vat_id: 'DE123456789', currency: 'EUR', lang: 'en', hours: null, stripe_key: 'sk_test_abcdefgh12', monero: 'keeper' });
  ok(S.m.settings().stripe_key === true && !JSON.stringify(S.m.settings()).includes('sk_test') && (readFileSync(S.m.paths.market).toString().includes('sk_test')), 'setup: the Stripe key kept in market.json, never shown');
  const pic = jpeg(40 * 1024), big = jpeg(512 * 1024 + 1);
  ok(await failure(() => S.m.putAsset(big, 'image/jpeg')) === 'market_asset', 'a picture over 512 KB: market_asset');
  const as = S.m.putAsset(pic, 'image/jpeg');
  ok(as.size === pic.length && /^[0-9a-f]{64}$/.test(as.sha256) && readFileSync(join(S.m.paths.assets, as.sha256)).equals(Buffer.from(pic)), 'an asset kept by its SHA-256 beside the catalog');
  const r1 = S.m.addEntry({ id: 'coffee', kind: 'offer', cat: '50201706', title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece', settle: ['prepay', 'on_delivery'], badge: { was: '2490' },
    text: '**Arabica**, roasted weekly.', cover: M.coverOf(jpeg(3000), 'cover.jpg'), gallery: [as], i18n: { de: { title: 'Kaffee, geröstet, 1 kg', text: 'Frisch geröstet.' } } });
  ok(r1.rev === 1 && r1.entry.id === 'coffee', 'addEntry: rev 1');
  S.m.addEntry({ id: 'nails', kind: 'want', cat: '31162000', title: 'Nails, 50 mm', gross_max: '2500', unit: 'kg', qty: 20 });
  ok(S.m.catalog().catalog.rev === 2 && S.m.updateEntry('coffee', { badge: null }).rev === 3 && !('badge' in S.m.catalog().catalog.entries[0]), 'rev one more at every change; null removes a field');
  ok(await failure(() => S.m.addEntry({ kind: 'offer', cat: '50201706', title: 'x', gross: '1', vat_rate: 7, unit: 'piece', gallery: [{ sha256: 'd'.repeat(64), size: 9, type: 'image/jpeg' }] })) === 'market_asset', 'an entry naming an asset not here: market_asset');
  const mode = (await import('node:fs')).statSync(S.m.paths.market).mode & 0o777;
  ok(mode === 0o600, `market.json is 0600 (${mode.toString(8)})`);

  // ---- publish: the notice first, then rows per code, class and family
  ok(await failure(() => S.m.publish()) === 'market_notice', 'publish before the notice: market_notice');
  ok(S.m.notice().acked === false && S.m.ackNotice().acked === true && S.m.notice().acked === true, 'the notice, once');
  let p = await S.m.publish();
  ok(p.published && p.rows.length === 5 && p.refused.length === 0 && p.rows.every((x) => x.exp > now + 29 * DAY), 'publish: 5 rows (coffee: code, class, family; nails, a class: code, family), 30 days', JSON.stringify(p));
  ok(!p.rows.some((x) => /000000$/.test(x.code)), 'publish: no segment row', JSON.stringify(p.rows));
  ok((await listed(B, 'unspsc:50201706')).length === 0, 'not listed while no carrier of the seller holds its ask topic');
  await S.c.start(); S.m.attach();
  ok(await until(() => S.m.status().held), 'the started carrier subscribes to its ask topic');
  ok(await until(async () => (await listed(B, 'unspsc:50201706')).length === 1), 'listed while subscribed');
  const L = await listed(B, 'unspsc:50201700');
  ok(L.length === 1 && L[0].kind === 'offer' && L[0].ask === S.m.status().ask && Object.keys(L[0]).sort().join() === 'ask,kind,since', 'its class row too: [{ask, kind, since}]', JSON.stringify(L));

  // ---- search: words (any language), a code, a want
  let s = await B.m.search({ q: 'coffee' });
  const hit = s.results[0];
  ok(s.asked === 1 && s.results.length === 1 && hit.match === 'text' && hit.entry.id === 'coffee' && hit.entry.gross === '1890' && hit.did === S.did && hit.seller.name === 'Roastery', 'search "coffee": the verified catalog\'s entry', JSON.stringify(s).slice(0, 400));
  ok(hit.lang === 'en' && hit.langs.join() === 'en,de' && hit.entry.i18n.de.title.startsWith('Kaffee') && hit.entry.cover?.type === 'image/jpeg' && !('net' in hit.entry), 'results carry lang, langs and i18n; gross only');
  s = await B.m.search({ q: 'kaffee geröstet', cat: '50201706' });
  ok(s.results.length === 1 && s.results[0].match === 'text', 'search in German, by code: the i18n text matches');
  s = await B.m.search({ q: 'nails', kind: 'want' });
  ok(s.results.length === 1 && s.results[0].entry.id === 'nails' && s.results[0].entry.gross_max === '2500', 'search --want: the want');
  ok(await failure(() => B.m.search({ q: 'zzzz' })) === 'market_cat', 'words naming no category: market_cat');
  ok(B.m.market().cache[hit.ask]?.catalog.rev === 3, 'the catalog kept an hour (no second ask)');

  // ---- a picture by hash, checked
  const got = await B.m.fetch(hit.ask, { want: [as.sha256] });
  ok(got.assets.length === 1 && got.missing.length === 0 && Buffer.from(B.m.asset(as.sha256)).equals(Buffer.from(pic)), 'an asset fetched by hash: the same bytes', JSON.stringify(got));
  ok(await failure(() => B.m.fetch(hit.ask, { want: ['e'.repeat(64)] })) === 'market_asset', 'a hash the catalog does not name: market_asset');

  // ---- a digital file: kept apart (≤ 64 MB a catalog), named in the entry, never served; the day's sweep keeps it while named
  const pdf = new TextEncoder().encode('%PDF-1.4 a small guide\n'.repeat(200));
  ok(await failure(() => S.m.putAsset(pdf, 'application/pdf')) === 'market_asset', 'a PDF without digital: market_asset (pictures and clips only)');
  ok(await failure(() => S.m.putAsset(new Uint8Array(64 * 1024 * 1024 + 1), 'application/pdf', { digital: true })) === 'market_asset', 'a digital file over 64 MB: market_asset');
  const dg = S.m.putAsset(pdf, 'application/pdf', { digital: true });
  ok(dg.size === pdf.length && S.m.market().assets[dg.sha256]?.digital === true, 'a digital file kept by its hash, marked digital');
  ok(await failure(() => S.m.addEntry({ id: 'guide', kind: 'offer', cat: '50201706', title: 'Roasting guide (PDF)', gross: '900', vat_rate: '25,5', unit: 'piece', digital: { sha256: 'e'.repeat(64), size: 9, type: 'application/pdf', name: 'x.pdf' } })) === 'market_asset', 'an entry naming a digital file not here: market_asset');
  const ge = S.m.addEntry({ id: 'guide', kind: 'offer', cat: '50201706', title: 'Roasting guide (PDF)', gross: '900', vat_rate: '25,5', unit: 'piece', gallery: [as], digital: { ...dg, name: 'roasting-guide.pdf', preview_sha256: as.sha256 } });
  ok(ge.entry.digital.sha256 === dg.sha256 && ge.entry.vat_rate === '25.5', 'an offer with its digital file and a decimal VAT rate');
  const stray = S.m.putAsset(new Uint8Array(40 * 1024 * 1024).fill(7), 'application/zip', { digital: true });
  ok(await failure(() => S.m.putAsset(new Uint8Array(30 * 1024 * 1024).fill(8), 'application/zip', { digital: true })) === 'market_asset', 'digital files past 64 MB together: market_asset');
  ok(checkOf(() => S.m.putAsset(jpeg(100 * 1024), 'image/jpeg')) === 'accepted', 'the 16 MB of pictures and clips apart from the digital files');
  const gfresh = await B.m.fetch(hit.ask);
  const gent = gfresh.catalog.entries.find((x) => x.id === 'guide');
  ok(gent?.digital?.sha256 === dg.sha256 && gent.digital.size === pdf.length && gent.digital.type === 'application/pdf' && gent.digital.name === 'roasting-guide.pdf' && gent.vat_rate === '25.5', 'the buyer sees the digital file\'s hash, size, type and name; VAT 25.5', JSON.stringify(gent?.digital));
  ok(await failure(() => B.m.fetch(hit.ask, { want: [dg.sha256] })) === 'market_asset' && B.m.asset(dg.sha256) === null, 'the digital file by hash: not an asset of the catalog, never served');
  const gpv = await B.m.fetch(hit.ask, { want: [as.sha256] });
  ok(gpv.missing.length === 0, 'its preview (a gallery picture) is served');

  // ---- blocked: no answer
  S.m.block(E.did);
  const se = await E.m.search({ q: 'coffee', ms: 2500 });
  ok(se.results.length === 0 && se.failed.some((x) => x.check === 'market_no_answer'), 'a blocked DID: its ask dropped, no catalog', JSON.stringify(se));
  ok(S.events.some((e) => e.type === 'market_dropped' && e.check === 'market_blocked'), 'the seller dropped it as blocked');

  // ---- the contact request: accept → paired at tier friend, the entry line first
  await B.c.start();
  const req = await B.m.request({ listing: hit.ask, entry: 'coffee' });
  ok(req.state === 'sent' && req.gross === '1890' && req.title.startsWith('Coffee') && B.m.sent().length === 1, 'request: sent', JSON.stringify(req));
  ok(await until(() => S.m.requests().length === 1), 'the seller has it pending');
  const pend = S.m.requests()[0];
  ok(pend.did === B.did && pend.entry === 'coffee' && pend.gross === '1890' && pend.state === 'pending' && !('code' in pend), 'pending: who, entry, gross; the code never shown', JSON.stringify(pend));
  const acc = await S.m.answer(pend.id, 'accept');
  ok(acc.state === 'accepted', 'accept', JSON.stringify(acc));
  ok(await until(() => S.c.contacts().contacts.some((c) => c.did === B.did && c.tier === 'friend'), 15000), 'the seller has the buyer at tier friend', JSON.stringify(S.c.contacts().contacts.map((c) => [c.name, c.tier])));
  ok(await until(async () => { await S.m.round(); return S.m.requests()[0]?.line_due === false; }, 15000), 'the entry line went');
  ok(await until(() => B.c.peek().some((m) => m.from === S.did && /Contact request: Coffee, roasted, 1 kg · 18\.90 EUR/.test(String(m.content))), 15000), 'the buyer reads the entry line first', JSON.stringify(B.c.peek()));
  ok(B.c.contacts().contacts.some((c) => c.did === S.did && c.tier === 'friend'), 'the buyer has the seller at tier friend');
  await B.m.round();
  ok(B.m.sent()[0].state === 'paired', 'sent: paired');

  // ---- declined within 60 s: the requester sees refused
  await F.c.start();
  await F.m.request({ listing: hit.ask, entry: 'coffee', gross: '1800' });
  ok(await until(() => S.m.requests().some((r) => r.did === F.did)), 'a second request pending');
  const fr = S.m.requests().find((r) => r.did === F.did);
  const dec = await S.m.answer(fr.id, 'decline');
  ok(dec.state === 'declined' && dec.told === true, 'declined within 60 s: told', JSON.stringify(dec));
  ok(await until(() => F.m.sent()[0]?.state === 'refused'), 'the requester sees refused', JSON.stringify(F.m.sent()));

  // ---- block from a request
  await E.c.start();
  S.m.market();   // E is blocked already: its request never shows
  await E.m.request({ listing: hit.ask, entry: 'coffee' }).catch(() => {});
  await sleep(500);
  ok(!S.m.requests().some((r) => r.did === E.did), 'a blocked DID\'s request: dropped');

  // ---- the row cap (6 here) and its refusal
  for (const [i, c] of ['10101501', '11101501', '12101501'].entries()) S.m.addEntry({ id: `x${i}abc`, kind: 'offer', cat: c, title: `Thing ${i}`, gross: '100', vat_rate: 19, unit: 'piece' });
  p = await S.m.publish();
  ok(p.refused.some((x) => x.check === 'listing_cap'), `past ${FREE_ROWS} rows: listing_cap reported`, JSON.stringify(p.refused));
  for (const i of [0, 1, 2]) S.m.removeEntry(`x${i}abc`);
  p = await S.m.publish();
  ok(p.refused.length === 0 && p.rows.length === 5, 'entries removed, published again: their rows deleted', JSON.stringify(p));

  // ---- renew: a day on, the round posts again
  const at0 = S.m.status().rows[0].at;
  now += DAY + 60;
  const rr = await S.m.round();
  ok(rr.renewed === true && S.m.status().rows.every((x) => x.at > at0), 'a day on: renewed', JSON.stringify(rr));

  // ---- outside its hours: not listed
  const h = new Date(now * 1000).getUTCHours();
  S.m.setCatalog({ hours: [[(h + 2) % 24, (h + 4) % 24]] });
  await S.m.publish();
  ok((await listed(B, 'unspsc:50201706')).length === 0, 'outside its hours: not listed');
  ok(S.m.market().assets[stray.sha256] === undefined && !existsSync(join(S.m.paths.assets, stray.sha256)) && S.m.market().assets[dg.sha256]?.digital === true && existsSync(join(S.m.paths.assets, dg.sha256)),
    'a day on, at a catalog change: the digital file no entry names swept, the named one kept');
  S.m.setCatalog({ hours: null });
  await S.m.publish();
  ok(await until(async () => (await listed(B, 'unspsc:50201706')).length === 1), 'always again: listed');

  // ---- the 7-day lapse
  await G.c.start();
  await G.m.request({ listing: hit.ask, entry: 'coffee' });
  ok(await until(() => S.m.requests().some((r) => r.did === G.did)), 'a third request pending');
  now += 8 * DAY;
  await S.m.round(); await G.m.round();
  ok(!S.m.requests().some((r) => r.did === G.did), 'after 7 days: gone at the seller');
  ok(G.m.sent()[0].state === 'no_answer', 'and "no answer" at the requester', JSON.stringify(G.m.sent()));

  // ---- the session ends: not listed
  await S.c.stop();
  ok(await until(async () => (await listed(B, 'unspsc:50201706')).length === 0), 'the seller\'s carrier stopped: not listed');
  ok((await S.m.unpublish()).published === false && S.m.status().rows.length === 0, 'unpublish: rows gone');
  for (const x of [B, E, F, G]) await x.c.stop();
} finally {
  await relay.close?.();
  rmSync(dir, { recursive: true, force: true });
}
report();
console.log(`ALL PASS (${count})`);
process.exit(0);
