// SPDX-License-Identifier: AGPL-3.0-only
// The market's client core (market.mjs, catalog.mjs, unspsc.mjs; design/market.md M1): the checks first (codes, entries,
// languages, caps, frames, statement tampering); then, with the relay checkout beside apps/contact/ (SIGELO_RELAY_DIR,
// else ../../relay), on a loopback relay with one clock: a seller publishes (rows per code, class and family), is found while its
// carrier holds the ask topic, not after it stops nor outside its hours; renews; hits the row cap; a buyer searches by
// words (any language) and by code, gets the catalog sealed to its key and verified, fetches a picture by hash; a blocked
// DID gets no answer; a contact request carries the buyer's own long code: accepted, the two pair at tier friend and the
// entry line arrives; another declined within 60 s (seen as refused); another lapses after 7 days. Visibility: a public
// entry pointed and served to anyone, a contacts one never pointed and served to a contact only (Unpublish keeps it), a
// private one never; the profile's Haves the same. The daily match: a want meets an offer inside its bound and not outside,
// an offer a want; contacts-only entries through a known topic; Dismiss kept for good; the asks spread under the brake.
//   node apps/contact/test-market.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalize, keygen } from 'sigelo';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import * as U from './unspsc.mjs';
import * as C from './catalog.mjs';
import * as M from './market.mjs';
import * as PR from './profile.mjs';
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

const CREATED = '2026-10-01T00:00:00Z', DAY = 86400, BRAKE_GAP = 700;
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
  // Video offers (design/video-sale.md slice 1): a session (minutes, window, refund terms) and a video file (hash, size, preview).
  const SE = { ...e, id: 'call30', title: 'Video session, 30 min', gross: '6000', vat_rate: 19, unit: 'task', format: 'session', session: { minutes: 30, window_days: 7, refund: 'pro_rata' } };
  const se = C.checkEntry(SE);
  ok(se.format === 'session' && JSON.stringify(se.session) === '{"minutes":30,"window_days":7,"refund":"pro_rata"}' && C.checkEntry({ ...SE, settle: ['prepay', 'escrow'] }).settle.length === 2,
    'session entry: format session with minutes, window and refund terms; paid before (prepay, escrow)', JSON.stringify(se));
  const badS = [[{ ...SE, session: undefined }, 'no session terms'], [{ ...SE, session: { ...SE.session, minutes: 4 } }, '4 minutes'], [{ ...SE, session: { ...SE.session, minutes: 481 } }, '481 minutes'],
    [{ ...SE, session: { ...SE.session, window_days: 0 } }, 'a window of 0 days'], [{ ...SE, session: { ...SE.session, refund: 'none' } }, 'another refund rule'], [{ ...SE, session: { ...SE.session, extra: 1 } }, 'a field more'],
    [{ ...SE, unit: 'hour' }, 'unit hour'], [{ ...SE, settle: ['on_delivery'] }, 'paid on delivery'], [{ ...SE, settle: ['invoice_net'] }, 'on invoice'], [{ ...SE, digital: DG }, 'with a file'],
    [{ ...SE, format: 'live' }, 'an unknown format'], [{ ...e, session: SE.session }, 'session terms without format'], [{ ...SE, kind: 'want', gross: undefined, gross_max: '6000' }, 'on a want']];
  for (const [x, what] of badS) ok(checkOf(() => C.checkEntry(x)) === 'market_catalog', `session entry, ${what}: market_catalog`, checkOf(() => C.checkEntry(x)));
  const CL = { sha256: 'c'.repeat(64), size: 1_500_000, type: 'video/mp4' }, VF = { ...e, id: 'film1', title: 'Course, 2 h', gross: '2900', media: CL, format: 'video', digital: { sha256: 'd'.repeat(64), size: 60_000_000, type: 'video/mp4', name: 'course.mp4', preview_sha256: CL.sha256 } };
  const vf = C.checkEntry(VF);
  ok(vf.format === 'video' && vf.digital.sha256 === 'd'.repeat(64) && vf.digital.size === 60_000_000 && vf.digital.preview_sha256 === CL.sha256 && C.assetsOf(vf).every((a) => a.sha256 !== vf.digital.sha256),
    'file entry: format video, the file by hash and size, its 20 s clip the preview; the file never served', JSON.stringify(vf.digital));
  const badV = [[{ ...VF, digital: { ...VF.digital, type: 'application/pdf' } }, 'not a video'], [{ ...VF, digital: undefined }, 'no file'], [{ ...VF, session: SE.session }, 'session terms on a file'],
    [{ ...VF, settle: ['on_delivery'] }, 'paid on delivery']];
  for (const [x, what] of badV) ok(checkOf(() => C.checkEntry(x)) === 'market_catalog', `file entry, ${what}: market_catalog`, checkOf(() => C.checkEntry(x)));
  ok(checkOf(() => C.checkEntry({ ...e, digital: { ...DG, type: 'video/webm' } })) === 'accepted', 'file entry: a video without format video stays a plain digital file');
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

  // Visibility, offline: the catalog's default, each entry's own, the views served.
  const pub = C.checkEntry({ ...e, id: 'pub1', vis: 'public' }), con = C.checkEntry({ ...e, id: 'con1', vis: 'contacts' }), prv = C.checkEntry({ ...e, id: 'prv1', vis: 'private' }), def = C.checkEntry({ ...e, id: 'def1' });
  ok(checkOf(() => C.checkEntry({ ...e, vis: 'friends' })) === 'market_catalog' && C.visOf(def, {}) === 'public' && C.visOf(def, { visibility: 'contacts' }) === 'contacts' && C.visOf(prv, { visibility: 'public' }) === 'private',
    'vis: public, contacts or private; absent → the catalog\'s visibility, else public');
  const vc = { ...cat, entries: [pub, con, prv, def] };
  ok(checkOf(() => C.checkCatalog({ ...vc, visibility: 'contacts' })) === 'accepted' && checkOf(() => C.checkCatalog({ ...vc, visibility: 'all' })) === 'market_catalog', 'a catalog\'s visibility: one of the three');
  const ids = (v) => (v?.entries ?? []).map((x) => x.id).join();
  ok(ids(C.viewFor(vc, 'public')) === 'pub1,def1' && ids(C.viewFor(vc, 'contacts')) === 'pub1,con1,def1', 'viewFor: anyone sees the public entries, a contact the contacts ones too, nobody the private one');
  ok(C.viewFor(vc, 'contacts').entries.find((x) => x.id === 'con1').vis === 'contacts' && !('vis' in C.viewFor(vc, 'contacts').entries[0]) && checkOf(() => C.checkCatalog(C.viewFor({ ...vc, visibility: 'contacts' }, 'contacts'))) === 'accepted'
    && !('visibility' in C.viewFor({ ...vc, visibility: 'contacts' }, 'contacts')), 'a served view: vis only as "contacts", no visibility, still a valid catalog');
  ok(ids(C.viewFor({ ...vc, visibility: 'contacts' }, 'public')) === 'pub1' && ids(C.viewFor(vc, 'contacts', { published: false })) === 'con1' && C.viewFor(vc, 'public', { published: false }) === null,
    'the catalog default contacts: an entry without vis is a contacts one; unpublished, a contact still gets the contacts entries, anyone else nothing');
  // The match's rules: the bound, the related classes, the entry's version.
  const offer = { kind: 'offer', gross: '1890' }, want = (max) => ({ kind: 'want', ...(max && { gross_max: max }) });
  ok(M.inBound(want('2000'), 'EUR', offer, 'EUR') && M.inBound(want('1890'), 'EUR', offer, 'EUR') && !M.inBound(want('1889'), 'EUR', offer, 'EUR') && !M.inBound(want('2000'), 'EUR', offer, 'USD') && M.inBound(want(), 'EUR', offer, 'USD'),
    'inBound: gross_max ≥ gross in one currency; no gross_max: any price');
  ok(M.related('unspsc:50201706', 'unspsc:50201799') && M.related('unspsc:50201706', 'unspsc:50200000') && M.related('unspsc:50200000', 'unspsc:50201706') && !M.related('unspsc:50201706', 'unspsc:50211500'),
    'related: one class, or a family over it; another class: no');
  ok(/^[0-9a-f]{12}$/.test(M.entryRev(pub)) && M.entryRev(pub) === M.entryRev({ ...pub }) && M.entryRev(pub) !== M.entryRev({ ...pub, gross: '1990' }), 'entryRev: 12 hex of the entry, another when it changes');
}
// ================================================================ exclude words; the market between the operator's devices (no relay)
{
  const x = (title, text, i18n) => ({ title, ...(text && { text }), ...(i18n && { i18n }) }), ex = (ws, e) => M.excluded({ exclude: ws }, e);
  ok(!ex(['tea'], x('Steam cleaner')) && !ex(['tea'], x('Instead of coffee')) && ex(['tea'], x('Green TEAS, loose')) && ex(['teas'], x('Black tea')), 'exclude: whole words, a trailing s optional either way: "tea" leaves out teas, never steam or instead');
  ok(ex(['cafe'], x('Bohnen', 'Für den Café')) && ex(['CAFÉ'], x('cafe beans')) && ex(['glass'], x('Reading glasses')) && ex(['boxes'], x('One box')) && !ex(['box'], x('Boxer shorts')), 'exclude: accents and case aside; es optional (glasses, boxes); boxer is another word');
  ok(ex(['green tea'], x('Fresh Green Tea')) && !ex(['green tea'], x('green and black tea')) && ex(['té'], x('Coffee', null, { es: { title: 'Te verde' } })) && !ex([], x('tea')), 'exclude: several words match in a row; any language\'s title or text; none: nothing left out');

  const SY = await import('./sync.mjs'), S_ = await import('./settle.mjs'), { Carrier, pathsFor } = await import('./carrier.mjs');
  const OP = agent('operator'), PHONE = agent('device-phone').did, LAPTOP = agent('device-laptop').did, order = [PHONE, LAPTOP], other = agent('a-seller'), third = agent('b-seller');
  const ddir = mkdtempSync(join(tmpdir(), 'sigelo-market-devices-'));
  const device = (name) => {
    const id = join(ddir, name, 'me.local.json'), paths = pathsFor(id);
    mkdirSync(join(ddir, name));
    const c = new Carrier({ identity: () => ({ secret: OP.secret, bundle: OP.bundle }), ...paths, relay: 'relay.test', endpoints: { 'relay.test': { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } }, clock: () => now, keep: true, selfName: name });
    const base = id.replace(/\.json$/, ''), m = M.makeMarket({ carrier: c, base }), D = S_.makeDeals({ carrier: c, market: m, base });
    // One seat round of the market's section (sigelo-agent-device.ts foldMarket): its files folded in, the records taken into them.
    const round = (st, by) => { const pay = D.settings(), o = m.syncOut({ pay }), r = SY.foldSection(st, o.proj, o.mark, { prefix: 'market/', by, now, order }); m.syncIn(r.apply, r.mark, { pay, setPay: (p) => D.setSettings(p) }); return r; };
    return { c, base, m, D, round };
  };
  try {
    const A = device('phone'), B = device('laptop');
    A.m.setup({ name: 'Roastery', country: 'DE', vat_id: 'DE123456789', currency: 'EUR', lang: 'en', hours: null, stripe_key: 'sk_test_abcdefgh12', monero: 'keeper', bank: { iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' } });
    const pic = A.m.putAsset(jpeg(30 * 1024), 'image/jpeg');
    A.m.addEntry({ id: 'beans', kind: 'offer', cat: '50201706', title: 'Coffee beans', gross: '1890', vat_rate: 7, unit: 'piece', gallery: [pic] });
    A.m.addEntry({ id: 'wtea', kind: 'want', cat: '50201700', title: 'Tea', unit: 'piece', exclude: ['steam', 'bag'] });
    A.D.setSettings({ address: { street: 'Main St 1', zip: '10115', city: 'Berlin', country: 'DE' }, contact: { name: 'Sales', phone: '+49 30 1234567', email: 'sales@shop.example' }, stripe_whsec: 'whsec_test12345678', peppol: '0088:4000001000005' });
    A.m.hide({ did: other.did, entry: 'guide' }); A.m.hide({ did: third.did });
    const dkey = `${other.did} cups ${'a'.repeat(12)}`;
    A.m.dismiss(dkey);
    const stA = SY.emptyStore(OP.did), stB = SY.emptyStore(OP.did);
    const r1 = A.round(stA, PHONE);
    ok(r1.apply.length === 0 && r1.won.map((r) => r.k).sort().join() === ['market/seller', 'market/entry/beans', 'market/entry/wtea', `market/hide/${other.did}/guide`, `market/hide/${third.did}`, `market/dismiss/${other.did}/cups/${'a'.repeat(12)}`].sort().join(),
      'devices: the seat\'s market as records: the seller, each entry, each hide, each dismiss; nothing to take back', JSON.stringify(r1.won.map((r) => r.k)));
    ok(A.round(stA, PHONE).won.length === 0, 'devices: a second round with nothing changed: no record');
    const fwd = SY.forward(stA, r1.won);
    for (const p of fwd.messages) SY.takeSync(stB, SY.forwardFor(stA, p, LAPTOP), { order, now });
    const deals = readFileSync(`${A.base}.deals.json`, 'utf8'), mk = JSON.parse(readFileSync(A.m.paths.market, 'utf8')), wire = JSON.stringify(stB);
    ok(Object.keys(stB.records).length === 6 && !wire.includes('sk_test') && !wire.includes('whsec_') && !wire.includes(mk.kem_seed) && !wire.includes(mk.ask) && !wire.includes('stripe_key') && !wire.includes('0088:4000001000005') && deals.includes('whsec_test12345678'),
      'devices: the other device\'s records: no Stripe key, no webhook secret, no X-Wing seed, no ask topic, nothing else of the deals file', wire.slice(0, 300));
    const sel = stB.records['market/seller'].val;
    ok(sel.address?.city === 'Berlin' && sel.address.country === 'DE' && sel.contact?.email === 'sales@shop.example' && sel.bank?.iban === 'DE89370400440532013000' && sel.monero === 'keeper' && stB.records['market/entry/beans'].val.gallery[0].sha256 === `sha256:${pic.sha256}`,
      'devices: the seller record carries the setup\'s payment ways, the address and the contact; an asset hash as sha256:<hex>', JSON.stringify(sel));
    ok(!existsSync(B.m.paths.market) && B.m.syncOut().proj.size === 0 && !existsSync(B.m.paths.market), 'devices: a device that never used the market gives nothing and makes no file');
    // The laptop takes the seat: its empty market takes every record; the deals file never came, its address and contact did.
    const r2 = B.round(stB, LAPTOP);
    ok(r2.won.length === 0 && r2.apply.length === 6, 'devices: the new seat\'s empty market: no deletion of what it lacks, every record taken', JSON.stringify(r2.won.map((r) => r.k)));
    const bc = B.m.catalog().catalog, ac = A.m.catalog().catalog;
    ok(canonicalize(bc.entries) === canonicalize(ac.entries) && bc.entries.find((e) => e.id === 'wtea').exclude.join() === 'steam,bag' && bc.seller.vat_id === 'DE123456789', 'devices: the catalog\'s entries the same on the new seat, the want\'s exclude words with them');
    ok(B.m.hidden().entries[0]?.entry === 'guide' && B.m.hidden().sellers[0]?.did === third.did && B.m.market().dismissed.includes(dkey), 'devices: a hide and a dismiss on one device are there on the other');
    const bm = JSON.parse(readFileSync(B.m.paths.market, 'utf8')), bs = B.D.settings();
    ok(B.m.settings().stripe_key === false && bm.kem_seed !== mk.kem_seed && bm.ask !== mk.ask && bs.address?.zip === '10115' && bs.contact?.phone === '+49 30 1234567' && bs.stripe_whsec === false && bs.peppol === undefined,
      'devices: the new seat: no Stripe key, its own X-Wing seed and ask topic; the address and contact in its payment settings, no webhook secret', JSON.stringify(bs));
    ok(B.round(stB, LAPTOP).apply.length === 0, 'devices: taken once: the next round takes nothing');
    // Undone on the laptop; the phone, back as the seat with its old files, follows (its stale hide does not come back).
    now += 60;
    B.m.unhide({ did: other.did, entry: 'guide' });
    B.m.updateEntry('wtea', { exclude: ['steam'] });
    const r3 = B.round(stB, LAPTOP);
    ok(r3.won.length === 2 && r3.won.some((r) => r.del === true && r.k === `market/hide/${other.did}/guide`), 'devices: an undo is a deletion record, an edited want a new value', JSON.stringify(r3.won));
    for (const p of SY.forward(stB, r3.won).messages) SY.takeSync(stA, SY.forwardFor(stB, p, PHONE), { order, now });
    const r4 = A.round(stA, PHONE);
    ok(r4.won.length === 0 && A.m.hidden().entries.length === 0 && A.m.hidden().sellers.length === 1 && A.m.catalog().catalog.entries.find((e) => e.id === 'wtea').exclude.join() === 'steam' && A.m.settings().stripe_key === true,
      'devices: the old seat takes the undo and the edit; its own Stripe key stays', JSON.stringify({ won: r4.won, h: A.m.hidden() }));
    // An edit here after the last round wins over the older one there (last writer by the clock).
    now += 60;
    A.m.hide({ did: other.did, entry: 'guide' });
    const r5 = A.round(stA, PHONE);
    ok(r5.won.length === 1 && stA.records[`market/hide/${other.did}/guide`].t === now && A.m.hidden().entries.length === 1, 'devices: a newer hide here wins: its record by this device at its time');
  } finally { rmSync(ddir, { recursive: true, force: true }); }
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flow, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(0);
}

// ================================================================ the agent's limits on orders (design/video-sale.md §5, slice 8; no relay)
{
  const S_ = await import('./settle.mjs'), { makeWorld } = await import('./fixtures/deals-world.mjs');
  const wdir = mkdtempSync(join(tmpdir(), 'sigelo-market-agent-')), W = makeWorld({ dir: wdir, clock: () => now });
  const sa = agent('agent-seller'), ba = agent('agent-buyer');
  const SW = W.add(sa, { entries: [{ id: 'call30', kind: 'offer', cat: 'unspsc:86130000', title: 'Video session, 30 min', gross: '6000', vat_rate: 19, unit: 'task', settle: ['prepay'], format: 'session', session: { minutes: 30, window_days: 7, refund: 'pro_rata' } }] }), BW = W.add(ba);
  const o = await BW.D.order({ to: sa.did, lines: [{ entry: 'call30', qty: 1 }], settle: 'prepay', draft: false }); await W.pump(); await BW.D.sign(o.id); await W.pump();
  // Mark paid is not the agent's (it signs a receipt and opens the gate): refused here, through the watcher's verb too;
  // the operator marks it; a session then shows in the agent's orders' sessions.
  const inv = SW.D.view(o.id).invoice_doc, mk0 = { runDeal: (op, x) => S_.runDeal(SW.D, op, x) };
  ok(await failure(() => S_.runDeal(SW.D, 'agent:paid', { invoice: inv.id, method: 'transfer', ref: 'SEPA a1' })) === 'market_agent' && await failure(() => M.runOp(mk0, 'deal.agent:paid', { invoice: inv.id, method: 'transfer', ref: 'SEPA a1' })) === 'market_agent'
    && SW.D.view(o.id).state !== 'paid' && SW.D.read().invoices[inv.nonce].status === 'issued', 'agent cannot Mark paid (directly and through deal.agent:paid): the invoice stays issued', SW.D.view(o.id).state);
  ok(await failure(() => S_.runDeal(BW.D, 'agent:claim', { invoice: inv.nonce, method: 'transfer', ref: 'SEPA a1' })) === 'market_agent' && !BW.D.view(o.id).claim, 'agent cannot claim a payment (how an invoice was paid)');
  const o2 = await BW.D.order({ to: sa.did, lines: [{ entry: 'call30', qty: 1 }], settle: 'prepay', draft: false }); await W.pump();
  ok(await failure(() => S_.runDeal(BW.D, 'agent:sign', { order: o2.id })) === 'market_agent' && BW.D.view(o2.id).state === 'draft', 'agent cannot sign an agreement (a promise to pay)');
  await W.pump();
  await S_.runDeal(SW.D, 'paid', { invoice: inv.id, method: 'transfer', ref: 'SEPA a1' }); await W.pump();
  const ses = await S_.runDeal(SW.D, 'agent:sessions');
  const s1 = ses.sessions.find((x) => x.id === o.id);
  ok(ses.sessions.length === 2 && s1.gate.open === true && s1.gate.minutes === 30 && SW.D.view(o.id).state === 'paid', 'the operator marks it paid; the agent\'s sessions list the paid session, gate open', JSON.stringify(ses));
  const IBAN = { pay: [{ method: 'transfer', iban: 'DE02120300000000202051' }] };
  ok(await failure(() => S_.runDeal(BW.D, 'agent:refund', { order: o.id, ...IBAN })) === 'market_agent' && !BW.D.view(o.id).refund, 'agent cannot refund: a buyer\'s agent asks no refund');
  await S_.runDeal(BW.D, 'refund', { order: o.id, ...IBAN }); await W.pump();
  ok(SW.D.view(o.id).refund?.status === 'asked', 'the operator asks it (the same verb, not as an agent)');
  ok(await failure(() => S_.runDeal(SW.D, 'agent:refunded', { order: o.id, method: 'transfer', ref: 'x' })) === 'market_agent' && SW.D.view(o.id).refund.status === 'asked', 'agent cannot refund: a seller\'s agent cannot mark it refunded');
  ok(await failure(() => S_.runDeal(SW.D, 'agent:set', { xmr_rate: '1' })) === 'market_agent' && !SW.D.settings().xmr_rate, 'agent cannot change the Monero rate (a price)');
  const mk = { runDeal: (op, x) => S_.runDeal(SW.D, op, x) };
  ok(await failure(() => M.runOp(mk, 'deal.agent:refunded', { order: o.id, method: 'transfer', ref: 'x' })) === 'market_agent', 'agent cannot refund: through the watcher\'s market verb (deal.agent:…) too');
  await S_.runDeal(SW.D, 'refunded', { order: o.id, method: 'transfer', ref: 'SEPA back' }); await W.pump();
  ok(BW.D.view(o.id).refund.status === 'refunded', 'the operator marks it refunded');
  ok([...S_.AGENT_MAY_NOT.keys()].join() === 'refund,refunded,set,paid,sign,claim,decline,withdraw', 'the may-not list: refund, refunded, set, paid, sign, claim, decline, withdraw');
  rmSync(wdir, { recursive: true, force: true });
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
  a.base = id.replace(/\.json$/, '');
  a.m = M.makeMarket({ carrier: a.c, base: a.base, onEvent: (e) => a.events.push(e), matcher: () => a.matcher === true });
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
  {
    // GET /api/market/assets says digital for a file for sale (a remote control of the read or chat scope is refused it there).
    const { marketRoutes } = await import('./market-routes.mjs');
    const MR = marketRoutes({ M: S.m, serial: (f) => f(), refuse: (st, check, why) => { throw Object.assign(new Error(why), { status: st, check }); }, changed: () => {} });
    const ga = (h) => MR['GET /api/market/assets']({}, new URLSearchParams({ sha256: h }));
    const [gd, gp] = [await ga(dg.sha256), await ga(as.sha256)];
    ok(gd.digital === true && gd.size === pdf.length && gp.digital === undefined && gp.size > 0, 'GET /api/market/assets: a digital file answers digital: true, a picture not', JSON.stringify([gd.digital, gp.digital]));
  }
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
  for (const i of [0, 1, 2]) await S.m.removeEntry(`x${i}abc`);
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

  // ---- visibility: public pointed and served, contacts not pointed and served to a contact only, private never
  S.m.addEntry({ id: 'beans', kind: 'offer', cat: '50201706', title: 'Green beans, 5 kg', gross: '4500', vat_rate: 7, unit: 'piece', vis: 'contacts' });
  S.m.addEntry({ id: 'pets', kind: 'offer', cat: '10101501', title: 'Cat, young', gross: '5000', vat_rate: 7, unit: 'piece', vis: 'contacts' });
  S.m.addEntry({ id: 'draft', kind: 'offer', cat: '50201706', title: 'Coffee, a draft', gross: '100', vat_rate: 7, unit: 'piece', vis: 'private' });
  p = await S.m.publish();
  ok(!p.rows.some((x) => x.code.startsWith('unspsc:1010')) && (await listed(B, 'unspsc:10101501')).length === 0 && p.rows.length === 5, 'publish: no row for a contacts-only or private entry (pets has none)', JSON.stringify(p.rows));
  ok(S.c.contacts().contacts.some((c) => c.did === B.did) && !S.c.contacts().contacts.some((c) => c.did === F.did), 'B is a paired contact of the seller, F not');
  const eid = (r) => r.catalog.entries.map((x) => x.id).sort().join();
  const fb = await B.m.fetch(hit.ask), ff = await F.m.fetch(hit.ask);
  ok(eid(fb) === 'beans,coffee,guide,nails,pets' && fb.catalog.entries.find((x) => x.id === 'beans').vis === 'contacts' && !('vis' in fb.catalog.entries.find((x) => x.id === 'coffee')), 'a contact asks: public and contacts entries, contacts ones marked; never the private one', eid(fb));
  ok(eid(ff) === 'coffee,guide,nails' && !('visibility' in ff.catalog), 'a stranger asks: the public entries only', eid(ff));
  s = await B.m.search({ q: 'coffee' });
  ok(s.results.some((x) => x.entry.id === 'beans' && x.contact === true) && s.results.some((x) => x.entry.id === 'coffee' && x.contact === false) && !s.results.some((x) => x.entry.id === 'draft'), 'search by a contact: the contacts-only entry marked contact (from a contact)');
  s = await F.m.search({ q: 'coffee' });
  ok(!s.results.some((x) => ['beans', 'draft'].includes(x.entry.id)), 'search by a stranger: neither the contacts nor the private entry');
  ok(await failure(() => F.m.request({ listing: hit.ask, entry: 'beans' })) === 'market_entry_unknown', 'a stranger cannot request a contacts-only entry: not in what it was served');
  // Blocked in the chat (store.mjs blocked, THREAT-MODEL §2.27; the contact kept): no longer a contact to the market.
  S.c.setBlocked(B.did, true);
  const bdrops = S.events.filter((e) => e.type === 'market_dropped' && e.check === 'market_blocked').length;
  ok(await failure(() => B.m.fetch(hit.ask, { ms: 2500 })) === 'market_no_answer', 'B blocked in the chat: its ask dropped, no contacts-only entries (nor the public ones)');
  await B.m.request({ listing: hit.ask, entry: 'beans' }).catch(() => {});
  await sleep(1000);
  ok(!S.m.requests().some((r) => r.did === B.did && r.entry === 'beans') && S.events.filter((e) => e.type === 'market_dropped' && e.check === 'market_blocked').length >= bdrops + 2,
    '…its request (from the catalog it holds) dropped as market_blocked, never pending', JSON.stringify(S.m.requests()));
  S.c.setBlocked(B.did, false);
  ok(eid(await B.m.fetch(hit.ask)) === 'beans,coffee,guide,nails,pets', 'unblocked: a contact again, the contacts entries served');
  // The profile's Haves: the catalog as the same relation sees it (the part public, so the entries decide).
  for (const x of [S, B, F]) { x.p = PR.makeProfile({ carrier: x.c, market: x.m, base: x.base }); x.m.extend(x.p.lane); }
  S.p.save({ name: 'Roastery', visibility: { profile: 'public', story: 'contacts', haves: 'public', wants: 'public' } });
  await S.p.publish();
  const hb = await B.p.view(S.did, { part: 'haves', fresh: true }), hf = await F.p.view(S.did, { part: 'haves', fresh: true });
  const pid = (v) => (v.body?.entries ?? []).map((x) => x.id).sort().join();
  ok(pid(hb) === 'beans,coffee,guide,pets' && pid(hf) === 'coffee,guide', 'profile Haves: a contact sees the contacts entries too, a stranger the public ones; the private one nobody', `${pid(hb)} | ${pid(hf)}`);
  ok(pid(hb) === eid(fb).split(',').filter((x) => x !== 'nails').join() && pid(hf) === eid(ff).split(',').filter((x) => x !== 'nails').join(), 'profile Haves and the catalog ask agree, for both relations');
  // Unpublish: the rows go, the contacts entries stay served to contacts.
  await S.m.unpublish();
  ok(S.m.status().published === false && S.m.status().contacts_served === true && (await until(() => S.m.status().held)), 'unpublished with contacts entries: the ask topic still held');
  ok(eid(await B.m.fetch(hit.ask)) === 'beans,pets', 'unpublished: a contact still gets the contacts entries, not the public ones');
  ok(await failure(() => F.m.fetch(hit.ask, { ms: 2500 })) === 'market_no_answer', 'unpublished: a stranger gets no answer');
  p = await S.m.publish();

  // ---- the daily match: W wants coffee up to 20.00 and offers nails at 24.00 (S wants nails up to 25.00)
  const W = make(agent('wanda'));
  await W.c.sync(); await W.c.start();
  W.m.setup({ name: 'Wanda', country: 'DE', currency: 'EUR', lang: 'en', hours: null });
  W.m.addEntry({ id: 'wcof', kind: 'want', cat: '50201700', title: 'Coffee for the office', gross_max: '2000', unit: 'piece' });
  W.m.addEntry({ id: 'wnail', kind: 'offer', cat: '31162000', title: 'Nails, 50 mm, 20 kg', gross: '2400', vat_rate: 19, unit: 'kg' });
  W.m.addEntry({ id: 'wdraft', kind: 'want', cat: '43211500', title: 'Laptop', unit: 'piece', vis: 'private' });
  await W.m.matchTick();
  ok(W.m.market().match === null, 'matcher off: no scan');
  W.matcher = true;
  await W.m.matchTick();
  let mt = W.m.matches(), keys = () => W.m.matches().matches.map((x) => x.entry.id).sort().join();
  ok(mt.on && mt.scan.day === Math.floor(now / DAY) && mt.scan.total === 1 && mt.scan.asked === 1 && mt.scan.left === 0, 'matcher on: the day\'s scan at the first round, the one live seller asked', JSON.stringify(mt.scan));
  ok(keys() === 'coffee,guide,nails', 'matches inside the bound: coffee 18.90 and guide 9.00 ≤ 20.00; S\'s nails want (≤ 25.00) for the 24.00 offer', keys());
  const card = mt.matches.find((x) => x.entry.id === 'coffee');
  ok(card.key === `${S.did} coffee ${M.entryRev(card.entry)}` && card.did === S.did && card.ask === hit.ask && card.mine.id === 'wcof' && card.seller.name === 'Roastery' && card.contact === false && card.request === null, 'a card: (did, entry, rev), the seller, the own entry it meets', JSON.stringify(card).slice(0, 300));
  ok(!mt.matches.some((x) => ['beans', 'pets', 'draft'].includes(x.entry.id)), 'no match on what W may not see');
  const started = W.m.market().match.started;
  now += 60; await W.m.matchTick();
  ok(W.m.market().match.started === started, 'the same day: no second scan');
  W.m.updateEntry('wcof', { gross_max: '1000' });
  W.m.updateEntry('wnail', { gross: '3000' });
  mt = await W.m.scanNow();
  ok(keys() === 'guide', 'outside the bound: coffee 18.90 > 10.00 gone, the 30.00 nails over S\'s 25.00 gone; guide 9.00 stays', keys());
  // Dismiss: that (did, entry, rev) for good, across a scan and a new market object
  const gk = W.m.matches().matches[0].key;
  ok(await failure(() => W.m.dismiss('nonsense')) === 'market_match', 'dismiss: a key not a card\'s → market_match');
  ok(W.m.dismiss(gk).dismissed === gk && W.m.matches().matches.length === 0, 'Dismiss: the card gone');
  await W.m.scanNow();
  const W2 = M.makeMarket({ carrier: W.c, base: W.base, matcher: () => true });
  ok(W.m.matches().matches.length === 0 && W2.matches().matches.length === 0 && W2.market().dismissed.includes(gk), 'dismissed: not back after a new scan, kept in market.json');
  S.m.updateEntry('guide', { gross: '950' });
  now += 3601;   // a catalog is kept an hour: asked again after it
  await W.m.scanNow();
  ok(keys() === 'guide' && W.m.matches().matches[0].key !== gk, 'the entry changed (a new rev): a new card');
  // A request from a card: its state on the card
  const gcard = W.m.matches().matches[0];
  await W.m.request({ listing: gcard.ask, entry: gcard.entry.id });
  ok(W.m.matches().matches[0].request?.state === 'sent' && W.m.matches().matches[0].request.exp > now, 'Talk → the request; the card says sent, with its end', JSON.stringify(W.m.matches().matches[0].request));
  // Hidden: a listing by (did, entry) whatever its rev; a seller by its DID, out of the cards and Search; undone by hand
  ok(await failure(() => W.m.hide({ did: 'nonsense' })) === 'market_hidden' && await failure(() => W.m.hide({ did: S.did, entry: 'NO!' })) === 'market_hidden', 'hide: a DID and an entry id, else market_hidden');
  ok(W.m.hide({ did: S.did, entry: 'guide' }).hidden.entry === 'guide' && W.m.matches().matches.length === 0, 'Never show this listing again: the card gone');
  const hl = W.m.hidden();
  ok(hl.entries.length === 1 && hl.entries[0].title === 'Roasting guide (PDF)' && hl.entries[0].name === 'Roastery' && typeof hl.entries[0].words === 'string' && hl.sellers.length === 0, 'the Hidden list names it: title, seller, four words', JSON.stringify(hl));
  S.m.updateEntry('guide', { gross: '980' });
  now += 3601;
  await W.m.scanNow();
  ok(W.m.matches().matches.length === 0 && Object.values(W.m.market().matches).some((x) => x.entry.id === 'guide' && x.entry.gross === '980'), 'hidden survives a rev change: the new card kept, never shown');
  ok(M.makeMarket({ carrier: W.c, base: W.base }).hidden().entries[0]?.entry === 'guide', 'hidden: kept in market.json (a new market object reads it)');
  let ws = await W.m.search({ q: 'coffee' });
  const gr = ws.results.find((x) => x.entry.id === 'guide');
  ok(gr?.hidden === true && ws.results.at(-1) === gr && ws.results.find((x) => x.entry.id === 'coffee')?.hidden === undefined && ws.hidden === 0, 'Search: a hidden listing a row marked hidden, last; the seller\'s others as before', JSON.stringify(ws.results.map((x) => [x.entry.id, x.hidden ?? false])));
  ok(W.m.unhide({ did: S.did, entry: 'guide' }).shown === true && W.m.matches().matches.map((x) => x.entry.id).join() === 'guide' && W.m.hidden().entries.length === 0, 'undo: the card back at once');
  ok(W.m.unhide({ did: S.did, entry: 'guide' }).shown === false, 'undo twice: nothing to show');
  // A seller hidden: no card, no result; Block is another thing (W still reaches S, S's requests from W still go)
  W.m.hide({ did: S.did });
  ws = await W.m.search({ q: 'coffee' });
  ok(W.m.matches().matches.length === 0 && ws.results.length === 0 && ws.hidden >= 2 && W.m.hidden().sellers[0]?.name === 'Roastery', 'Hide this seller: no cards, no search results (counted in hidden)', JSON.stringify({ n: ws.results.length, hidden: ws.hidden }));
  ok(!W.m.market().blocked.includes(S.did), 'hiding a seller is not Block: the blocked list untouched');
  W.m.unhide({ did: S.did });
  ws = await W.m.search({ q: 'coffee' });
  ok(W.m.matches().matches.length === 1 && ws.results.some((x) => x.did === S.did) && ws.hidden === 0, 'the seller shown again: cards and results back');
  // Not my criteria: the want tightened through updateEntry (PUT /api/market/entries/:id), the next scan follows
  ok(await failure(() => W.m.updateEntry('wnail', { exclude: ['steel'] })) === 'market_catalog', 'exclude: a want\'s only');
  ok(await failure(() => W.m.updateEntry('wcof', { exclude: ['a', 'A'] })) === 'market_catalog' && await failure(() => W.m.updateEntry('wcof', { exclude: [' pdf'] })) === 'market_catalog', 'exclude: each word once, trimmed');
  W.m.updateEntry('wcof', { exclude: ['GUIDE'] });
  now += 3601;
  await W.m.scanNow();
  ok(W.m.matches().matches.length === 0, 'an exclude word in the title (any case): no card at the next scan', keys());
  ok(W.m.catalog().catalog.entries.find((x) => x.id === 'wcof').exclude?.[0] === 'GUIDE' && !JSON.stringify(W.m.view('public', { published: true })).includes('exclude') && !JSON.stringify(W.m.view('contacts', { published: true })).includes('exclude'), 'exclude kept in the own file, never in a served view (public, contacts)');
  W.m.updateEntry('wcof', { exclude: null, cat: '50202300' });
  now += 3601;
  await W.m.scanNow();
  ok(W.m.matches().matches.length === 0 && W.m.catalog().catalog.entries.find((x) => x.id === 'wcof').cat === 'unspsc:50202300', 'the want narrowed to another class: the coffee class no longer matches');
  W.m.updateEntry('wcof', { cat: '50201700', gross_max: '900' });
  now += 3601;
  await W.m.scanNow();
  ok(W.m.matches().matches.length === 0, 'a price cap under the offer: no card');
  W.m.updateEntry('wcof', { gross_max: '1000' });
  // A contact's contacts-only entry, with no pointer: asked through its known topic (B fetched S before)
  B.m.setup({ name: 'Buyer', country: 'DE', currency: 'EUR', lang: 'en', hours: null });
  B.m.addEntry({ id: 'bcat', kind: 'want', cat: '10101500', title: 'A cat', unit: 'piece' });
  ok(B.m.market().known[S.did] === hit.ask, 'the seller\'s topic known to its contact');
  await B.m.scanNow();
  const bc = B.m.matches().matches.find((x) => x.entry.id === 'pets');
  ok(bc?.contact === true && bc.did === S.did, 'a contact\'s contacts-only entry (no pointer) matched through the known topic, marked from a contact', JSON.stringify(B.m.matches().matches.map((x) => x.entry.id)));
  // The brake: 5 asks a batch, a batch per 10 minutes, fewer when the window is spent already
  const fake = Array.from({ length: 12 }, (_, i) => `k/${String(i).padStart(2, '0')}${'e'.repeat(30)}`);
  const setMatch = (fn) => { const j = JSON.parse(readFileSync(W.m.paths.market, 'utf8')); fn(j); writeFileSync(W.m.paths.market, JSON.stringify(j)); };
  now += BRAKE_GAP;
  setMatch((j) => { j.asks = []; j.cache = {}; j.match = { day: Math.floor(now / DAY), started: now, queue: [...fake], total: 12, asked: 0, answered: 0, next: now, done: null, failed: 0, skipped: 0 }; });
  await W.m.scanStep({ ms: 1500 });
  let sc = W.m.matches().scan;
  ok(sc.asked === M.MATCH_ASKS && sc.left === 12 - M.MATCH_ASKS && sc.next === now + 600, `a batch: ${M.MATCH_ASKS} asks, the next in 10 minutes`, JSON.stringify(sc));
  ok((await W.m.scanStep({ ms: 1500 })) === 0 && W.m.matches().scan.asked === M.MATCH_ASKS, 'not due yet: nothing asked');
  now += 600;
  setMatch((j) => { j.asks = Array(8).fill(now - 10); });
  await W.m.scanStep({ ms: 1500 });
  sc = W.m.matches().scan;
  ok(sc.asked === M.MATCH_ASKS + 2 && sc.left === 12 - M.MATCH_ASKS - 2, '8 asks spent in the window already: 2 asked, never past 10 in 10 minutes', JSON.stringify(sc));
  now += 600;
  setMatch((j) => { j.asks = Array(10).fill(now - 10); });
  ok((await W.m.scanStep({ ms: 1500 })) === 0 && W.m.matches().scan.next === now - 10 + 600, 'the window full: nothing asked, the next batch when it frees');
  await W.c.stop();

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
