// SPDX-License-Identifier: AGPL-3.0-only
// Orders, invoices, agreements, payment and release (settle.mjs, invoice.mjs, agreement.mjs, delivery.mjs; design/market.md
// M3 and M4). First the pure parts: VAT split and rounding, priced lines, invoices checked and tampered, the Peppol BIS 3.0
// UBL export (its elements, their order, the EN 16931 terms), the state tables, signatures, sealing, Stripe's signature.
// Then two carriers on a loopback relay with one clock (SIGELO_RELAY_DIR, else ../../relay), a seller and a buyer paired:
// goods prepay paid by the Stripe webhook, goods paid by the 30 s Stripe poll, a 1 MB file released on a Monero tx proof, a
// file sent ahead sealed and its key released on Mark paid, a missed fact after the deadline, invoice_net (due, overdue),
// escrow (funded, released, disbursed; the webhook and the poll), on_delivery, a service accepted and one done by
// silence, an unpaid invoice expired, an hour block's next invoice issued for rental.mjs and paid; the accounting webhooks
// received and their signatures checked. Two engines in memory (fixtures/deals-world.mjs): an hour rental delivered by its
// link (done at a block's end, a later block missed when its link never came up), a German buyer's order as the app sends it
// (structured address, country) and its UBL with the card Stripe reported (BG-18), or without one.
//   node apps/contact/test-market-pay.mjs   → ALL PASS (n)
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalize, keygen } from 'sigelo';
import * as A from './agreement.mjs';
import * as I from './invoice.mjs';
import * as V from './delivery.mjs';
import * as M from './market.mjs';
import * as S_ from './settle.mjs';
import { signAs } from './kdf.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 900)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};
const fixture = (n) => JSON.parse(readFileSync(join(HERE, 'fixtures', 'market-pay', `${n}.json`), 'utf8'));
const fill = (o, k, v) => JSON.parse(JSON.stringify(o).replaceAll(`{${k}}`, v));
const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let now = Date.parse('2026-11-20T10:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-market-pay-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
const tag = (xml, name) => [...xml.matchAll(new RegExp(`<cbc:${name}(?: [^>]*)?>([^<]*)</cbc:${name}>`, 'g'))].map((m) => m[1]);

// ================================================================ pure parts
const CAT = { entries: [
  { id: 'coffee', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece' },
  { id: 'fi', kind: 'offer', cat: 'unspsc:55101500', title: 'Book', gross: '2999', vat_rate: '25.5', unit: 'piece' },
  { id: 'zero', kind: 'offer', cat: 'unspsc:81111500', title: 'Consulting', gross: '10000', vat_rate: 0, unit: 'hour' },
  { id: 'nails', kind: 'want', cat: 'unspsc:31162000', title: 'Nails', gross_max: '2500', unit: 'kg' }] };
const SELLER = { name: 'Roastery', country: 'DE', vat_id: 'DE123456789', currency: 'EUR' };
{
  const l = I.priceLines(CAT, [{ entry: 'coffee', qty: 2 }]), s = I.vatSplit(l);
  ok(l[0].total === '3780' && s.total === '3780' && JSON.stringify(s.vat) === '[{"rate":7,"base":"3533","amount":"247"}]' && s.rounding === '0', 'two coffees at 18.90, 7 %: gross 37.80, base 35.33, VAT 2.47', JSON.stringify(s));
  const f = I.vatSplit(I.priceLines(CAT, [{ entry: 'fi', qty: 3 }, { entry: 'coffee', qty: 1 }]));
  ok(f.vat[0].rate === '25.5' && f.vat.length === 2 && BigInt(f.vat[0].base) + BigInt(f.vat[0].amount) + BigInt(f.vat[1].base) + BigInt(f.vat[1].amount) + BigInt(f.rounding) === 10887n, 'two rates (25.5 and 7): per rate, base + VAT + rounding = the gross', JSON.stringify(f));
  // Every gross from 1 cent to 50.00 at 19 %, 7 % and 25.5 %: base + VAT is the gross, or a cent off (the UBL rounding).
  let worst = 0n;
  for (const r of [19, 7, '25.5', 0]) for (let g = 1; g <= 5000; g++) { const x = I.vatSplit([{ total: String(g), vat_rate: r }]); const d = BigInt(x.rounding); if ((d < 0n ? -d : d) > worst) worst = d < 0n ? -d : d; }
  ok(worst <= 1n, `the rounding of one rate is at most a cent over 20,000 grosses (${worst})`);
  const nets = I.vatSplit(I.priceLines(CAT, [{ entry: 'coffee', qty: 3 }, { entry: 'fi', qty: 1 }])).nets;
  ok(nets.length === 2 && nets.every((n) => /^[0-9]+$/.test(n)), 'line nets in order of the lines');
  ok(checkOf(() => I.priceLines(CAT, [{ entry: 'nails', qty: 1 }])) === 'market_entry_unknown' && checkOf(() => I.priceLines(CAT, [{ entry: 'coffee', qty: 0 }])) === 'market_order'
    && checkOf(() => I.priceLines(CAT, [{ entry: 'coffee', qty: 1 }, { entry: 'coffee', qty: 2 }])) === 'market_order' && checkOf(() => I.priceLines(CAT, [{ entry: 'coffee', qty: 1.5 }])) === 'market_order',
  'priceLines: a want, qty 0, an entry twice, a fraction: refused');
  const inv = I.buildInvoice({ id: 'INV-000001', order: '0123456789abcdef', nonce: 'a'.repeat(32), iat: now, currency: 'EUR', lines: l, seller: SELLER, buyer: { name: 'Bob', address: 'Main St 1, Berlin', vat_id: 'DE999999999' },
    pay: [{ method: 'monero', addr: fixture('monero').subaddress, amount: '252000000000' }, { method: 'stripe', url: `https://buy.stripe.com/test_abc?client_reference_id=${'a'.repeat(32)}` }, { method: 'coin', chain: 'bitcoin', addr: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' },
      { method: 'transfer', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' }, { method: 'cod' }, { method: 'escrow', provider: 'escrow.com', tx: '33171', url: 'https://www.escrow.com/transaction/33171' }],
    due: now + 14 * DAY, terms: I.termsOf('invoice_net', 14) });
  ok(inv.terms === 'Net within 14 days' && I.termsOf('on_delivery') === 'Payable on delivery', 'terms: "Net within 14 days", "Payable on delivery"');
  const tamper = [[{ ...inv, total_gross: '3781' }, 'a total off by a cent'], [{ ...inv, vat: [{ rate: 7, base: '3500', amount: '280' }] }, 'a VAT split not its lines\''], [{ ...inv, lines: [{ ...l[0], qty: 3 }] }, 'a qty not matching its total'],
    [{ ...inv, pay: [{ method: 'stripe', url: 'https://evil.example/x' }] }, 'a Stripe URL not buy.stripe.com'], [{ ...inv, pay: [{ method: 'cod' }, { method: 'cod' }] }, 'a method twice'], [{ ...inv, extra: 1 }, 'a field more'], [{ ...inv, net: '3533' }, 'a net field']];
  for (const [x, what] of tamper) ok(checkOf(() => I.checkInvoice(x)) === 'market_invoice', `checkInvoice: ${what}: market_invoice`, checkOf(() => I.checkInvoice(x)));
  // ---- UBL: Peppol BIS Billing 3.0 (no validator runs offline here: the element list and its order, checked by hand)
  const xml = I.ublOf(inv, { endpoints: { seller: '0088:4000001000005', buyer: '9930:DE999999999' } });
  const order = ['CustomizationID', 'ProfileID', 'ID', 'IssueDate', 'DueDate', 'InvoiceTypeCode', 'DocumentCurrencyCode', 'BuyerReference', 'OrderReference', 'AccountingSupplierParty', 'AccountingCustomerParty', 'PaymentMeans', 'PaymentTerms', 'TaxTotal', 'LegalMonetaryTotal', 'InvoiceLine'];
  const at = order.map((n) => xml.search(new RegExp(`<(cbc|cac):${n}[ >]`)));
  ok(at.every((x) => x > 0) && at.every((x, i) => i === 0 || x > at[i - 1]), 'UBL: the Invoice\'s elements present and in the UBL 2.1 sequence', JSON.stringify(order.map((n, i) => [n, at[i]])));
  ok(tag(xml, 'CustomizationID')[0] === 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0' && tag(xml, 'ProfileID')[0] === 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0' && tag(xml, 'InvoiceTypeCode')[0] === '380',
    'UBL: Peppol BIS 3.0 customization and profile, type 380');
  ok(tag(xml, 'DueDate')[0] === new Date((now + 14 * DAY) * 1000).toISOString().slice(0, 10) && /<cac:PaymentTerms><cbc:Note>Net within 14 days<\/cbc:Note><\/cac:PaymentTerms>/.test(xml), 'UBL: BT-9 DueDate, BT-20 PaymentTerms/Note');
  const codes = [...xml.matchAll(/<cbc:PaymentMeansCode name="([^"]*)">([^<]*)</g)].map((m) => `${m[2]} ${m[1]}`);
  // One PaymentMeans (EN 16931 UBL-SR-46/47, found by the offline Peppol run): the transfer while unpaid, else how it was paid.
  ok(JSON.stringify(codes) === JSON.stringify(['58 SEPA credit transfer']) && /name="Card \(Stripe\)">48</.test(I.ublOf(inv, { paid: 'stripe' })), 'UBL: one PaymentMeans: the transfer while unpaid, the card (48) once paid by it', JSON.stringify(codes));
  ok(JSON.stringify(inv.pay.map((p) => { const x = I.meansOf(p, 'EUR'); return `${x.code} ${x.name}`; })) === JSON.stringify(['ZZZ Monero', '48 Card (Stripe)', 'ZZZ Coin (bitcoin)', '58 SEPA credit transfer', '10 Cash on delivery', 'ZZZ Escrow (escrow.com)']), 'UNCL4461 per method: Monero, coin, escrow ZZZ with a name; Stripe 48; SEPA 58; cod 10');
  ok(I.meansOf({ method: 'transfer', iban: 'US12345678901234567890' }, 'USD').code === '30' && I.meansOf({ method: 'transfer', iban: 'DE89370400440532013000' }, 'USD').code === '30', 'UNCL4461: a transfer outside SEPA (or not in euro) 30');
  ok(/<cbc:PaymentID>a{32}<\/cbc:PaymentID>/.test(xml) && /<cac:PayeeFinancialAccount><cbc:ID>DE89370400440532013000<\/cbc:ID><cac:FinancialInstitutionBranch><cbc:ID>COBADEFFXXX<\/cbc:ID>/.test(xml), 'UBL: PaymentID the nonce; the IBAN and BIC as PayeeFinancialAccount');
  ok(tag(xml, 'TaxAmount')[0] === '2.47' && tag(xml, 'TaxableAmount')[0] === '35.33' && tag(xml, 'TaxExclusiveAmount')[0] === '35.33' && tag(xml, 'TaxInclusiveAmount')[0] === '37.80' && tag(xml, 'PayableAmount')[0] === '37.80' && tag(xml, 'LineExtensionAmount').slice(0, 2).join() === '35.33,35.33',
    'UBL: BT-110 2.47, BT-116 35.33, BT-109 35.33, BT-112 37.80, BT-115 37.80; the line net 35.33');
  ok(/unitCode="H87">2</.test(xml) && tag(xml, 'PriceAmount')[0] === '17.665000' && /listID="TST">50201706</.test(xml) && /<cbc:EndpointID schemeID="0088">4000001000005</.test(xml) && /<cbc:EndpointID schemeID="9930">DE999999999</.test(xml),
    'UBL: quantity H87, unit price (net) 17.665000, UNSPSC as TST, both endpoints');
  ok(/<cac:PartyTaxScheme><cbc:CompanyID>DE123456789<\/cbc:CompanyID>/.test(xml) && /<cbc:ID>S<\/cbc:ID><cbc:Percent>7<\/cbc:Percent>/.test(xml) && !/[^\x09\x0a\x0d\x20-￿]/.test(xml), 'UBL: the seller\'s VAT number, category S at 7 %');
  // VAT 0: reverse charge between two VAT numbers (AE, vatex-eu-ae, the reason), else exempt with the note (E).
  const z = I.buildInvoice({ id: 'INV-000002', order: '0123456789abcdee', nonce: 'b'.repeat(32), iat: now, currency: 'EUR', lines: I.priceLines(CAT, [{ entry: 'zero', qty: 3 }]), seller: SELLER, buyer: { name: 'Acme', vat_id: 'FR12345678901' },
    pay: [{ method: 'cod' }], due: null, terms: I.termsOf('on_delivery'), note: 'Reverse charge: VAT to be accounted for by the buyer' });
  const zx = I.ublOf(z);
  ok(/<cbc:ID>AE<\/cbc:ID><cbc:Percent>0<\/cbc:Percent><cbc:TaxExemptionReasonCode>vatex-eu-ae<\/cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>Reverse charge: VAT to be accounted for by the buyer</.test(zx) && !/<cbc:DueDate>/.test(zx) && tag(zx, 'Note')[0].startsWith('Reverse charge'),
    'UBL: VAT 0 between VAT numbers: AE with vatex-eu-ae and the note\'s reason; no due date on delivery');
  ok(!/<cac:ClassifiedTaxCategory><cbc:ID>AE<\/cbc:ID><cbc:Percent>0<\/cbc:Percent><cbc:TaxExemption/.test(zx), 'UBL: a line\'s tax category carries no exemption reason (UBL-CR-600, -601)');
  const sx = I.ublOf(I.buildInvoice({ ...z, seller: { ...SELLER, address: { street: 'Main St 1', city: 'Berlin', zip: '10115' }, contact: { name: 'Sales', email: 'sales@shop.example' } }, buyer: { ...z.buyer, address: { city: 'Paris', zip: '75001' } } }));
  ok(/<cbc:StreetName>Main St 1<\/cbc:StreetName><cbc:CityName>Berlin<\/cbc:CityName><cbc:PostalZone>10115<\/cbc:PostalZone>/.test(sx) && /<cac:Contact><cbc:Name>Sales<\/cbc:Name><cbc:ElectronicMail>sales@shop\.example</.test(sx) && /<cbc:CityName>Paris<\/cbc:CityName><cbc:PostalZone>75001</.test(sx),
    'UBL: structured addresses (BT-35, -37, -38; -52, -53) and the seller\'s contact (BG-6)');
  ok(I.categoryOf(0, { ...z, buyer: { name: 'x' } }).id === 'E' && !/<cbc:EndpointID/.test(zx), 'VAT 0 without a buyer VAT number: E (exempt); no endpoint set: left out (not deliverable on Peppol as is)');
  ok(/<cbc:PayableRoundingAmount currencyID="EUR">/.test(I.ublOf(I.buildInvoice({ ...inv, lines: [{ ...l[0], qty: 1, gross: '1', total: '1', vat_rate: 19 }], pay: [{ method: 'cod' }] }))) || I.vatSplit([{ total: '1', vat_rate: 19 }]).rounding === '0', 'UBL: a cent of rounding as PayableRoundingAmount (BT-114)');
  ok(I.ublOf({ ...inv, buyer: { name: 'A & B <x>' } }).includes('A &amp; B &lt;x&gt;'), 'UBL: text escaped');
  // The buyer's Peppol ID (BT-49) comes with its order: on the invoice (buyer.peppol), its EndpointID without endpoints.buyer.
  const pb = I.buildInvoice({ ...inv, buyer: { ...inv.buyer, peppol: '9930:DE999999999' } }), pbx = I.ublOf(pb, { endpoints: { seller: '0088:4000001000005' } });
  ok(/<cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="9930">DE999999999<\/cbc:EndpointID>/.test(pbx) && /<cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0088">4000001000005</.test(pbx)
    && /<cac:AccountingCustomerParty>.*?<cbc:IdentificationCode>DE<\/cbc:IdentificationCode>/.test(pbx), 'UBL: the buyer\'s Peppol ID from its order (BT-49), the seller\'s from its settings (BT-34); a country from the VAT number');
  ok(checkOf(() => I.checkInvoice({ ...pb, buyer: { ...pb.buyer, peppol: 'DE999999999' } })) === 'market_invoice' && checkOf(() => I.checkInvoice({ ...pb, buyer: { ...pb.buyer, peppol: '9930:DE 9' } })) === 'market_invoice', 'a Peppol ID not "<scheme>:<id>": market_invoice');

  // ---- the state tables (§7)
  ok(A.CHAINS.prepay.join() === 'draft,signed,invoiced,paid,released,delivered,done' && A.CHAINS.escrow.join() === 'draft,signed,funded,released,delivered,done' && A.CHAINS.invoice_net.join() === 'draft,signed,released,delivered,invoiced,paid,done' && A.CHAINS.on_delivery.join() === 'draft,signed,invoiced,shipped,delivered,paid,done',
    'chains: prepay, on_delivery, escrow, invoice_net as §7');
  ok(A.canStep('prepay', true, 'paid', 'released') && !A.canStep('prepay', true, 'invoiced', 'released') && A.canStep('prepay', true, 'invoiced', 'expired') && A.canStep('prepay', true, 'paid', 'missed') && !A.canStep('prepay', true, 'invoiced', 'missed')
    && !A.canStep('on_delivery', true, 'shipped', 'missed') && A.canStep('escrow', true, 'released', 'disputed') && !A.canStep('escrow', true, 'signed', 'disputed') && !A.canStep('invoice_net', true, 'invoiced', 'expired') && !A.canStep('prepay', true, 'done', 'expired'),
  'canStep: the next state only; expired before payment, missed after it (none on delivery), disputed after funded, invoice_net never expires, done is done');
  ok(checkOf(() => A.chainOf('escrow', false)) === 'accepted' && A.GOODS.prepay.join() === 'ordered,invoiced,paid,shipped,delivered,done', 'goods: ordered → invoiced → paid → shipped → delivered → done');
  // ---- signatures: an agreement both sign, a receipt, a fact; tampered or by another: refused
  const sa = agent('sig-seller'), sb = agent('sig-buyer'), se = agent('sig-eve');
  const body = A.checkBody({ v: A.AGREEMENT_V, listing: 'k/' + '0'.repeat(32), entry: 'guide', seller: sa.did, buyer: sb.did, gross: '999', vat_rate: 19, currency: 'EUR', deliverable: { sha256: 'c'.repeat(64), size: 1048576 }, deadline: now + 14 * DAY, settle: { kind: 'prepay' }, iat: now });
  const s1 = A.signed(sa, body), s2 = A.signed(sb, body);
  const ag = { body, sigs: { seller: s1.sig, buyer: s2.sig }, bundles: { seller: s1.bundle, buyer: s2.bundle } };
  ok(A.checkAgreement(ag, now).both === true && A.checkAgreement({ ...ag, sigs: { seller: s1.sig }, bundles: { seller: s1.bundle } }, now).both === false && A.hashOf(body).length === 64, 'an agreement: the seller\'s signature, then both');
  ok(checkOf(() => A.checkAgreement({ ...ag, body: { ...body, gross: '1' } }, now)) === 'market_sig' && checkOf(() => A.checkAgreement({ ...ag, bundles: { ...ag.bundles, buyer: A.signed(se, body).bundle }, sigs: { ...ag.sigs, buyer: A.signed(se, body).sig } }, now)) === 'market_sig',
    'an agreement: its price changed after signing, or countersigned by another identity: market_sig');
  ok(checkOf(() => A.checkBody({ ...body, settle: { kind: 'invoice_net', days: 90 } })) === 'market_agreement' && checkOf(() => A.checkBody({ ...body, deliverable: { kind: 'file' } })) === 'market_agreement', 'checkBody: invoice_net days 90, a deliverable of no shape: refused');
  const rc = A.signed(sa, A.receiptBody({ did: sa.did, order: '0'.repeat(16), invoice: 'INV-000001', agreement: A.hashOf(body), method: 'stripe', ref: 'cs_x', total_gross: '999', currency: 'EUR', iat: now }));
  const fact = A.signed(sb, A.missedBody({ did: sb.did, agreement: A.hashOf(body), proof: rc, iat: now }));
  ok(A.checkFact(fact, sb.did, now).kind === 'missed' && A.checkReceipt(fact.body.proof, sa.did, now).ref === 'cs_x' && checkOf(() => A.checkFact(fact, sa.did, now)) === 'market_sig', 'a missed fact: the buyer\'s signature over the seller\'s signed receipt; both check offline; not the seller\'s');
  // ---- sealing (a file sent ahead), matching
  const bytes = new Uint8Array(70000).map((_, i) => (i * 31) & 255), sl = V.seal(bytes);
  ok(V.open(sl.sealed, sl.key).length === 70000 && V.matches({ sha256: V.shaOf(bytes), size: 70000 }, V.open(sl.sealed, sl.key)) && checkOf(() => V.open(sl.sealed, 'f'.repeat(64))) === 'market_delivery' && sl.sealed_sha256 === V.shaOf(sl.sealed), 'seal, open with the key; another key: market_delivery');
  // ---- Stripe's signature
  const raw = '{"id":"evt_1"}', sig = S_.stripeSign(raw, 'whsec_abc12345', now);
  ok(S_.stripeSigOk(raw, sig, 'whsec_abc12345', now) && !S_.stripeSigOk(raw + ' ', sig, 'whsec_abc12345', now) && !S_.stripeSigOk(raw, sig, 'whsec_other123', now) && !S_.stripeSigOk(raw, sig, 'whsec_abc12345', now + 301)
    && sig === `t=${now},v1=${createHmac('sha256', 'whsec_abc12345').update(`${now}.${raw}`).digest('hex')}`, 'Stripe-Signature: HMAC-SHA256 of "t.body", the body or secret changed or 5 minutes old: refused');
}

// ---- the Peppol BIS Billing 3.0 schematron, offline, where it was set up: SIGELO_PEPPOL_DIR holds Saxon-HE-10.9.jar and the
// CEN-EN16931-UBL.xsl and PEPPOL-EN16931-UBL.xsl compiled from OpenPEPPOL's peppol-bis-invoice-3 rules/sch (SchXslt 1.9.5).
// peppolFatal(xml) → [the fatal findings of both rule sets]; null without SIGELO_PEPPOL_DIR.
const peppolFatal = async (xml) => {
  const P = process.env.SIGELO_PEPPOL_DIR;
  if (!P) return null;
  const { execFileSync } = await import('node:child_process'), tmp = mkdtempSync(join(tmpdir(), 'sigelo-ubl-')), out = [];
  try {
    writeFileSync(join(tmp, 'i.xml'), xml);
    for (const r of ['CEN-EN16931-UBL', 'PEPPOL-EN16931-UBL']) {
      const svrl = execFileSync('java', ['-cp', join(P, 'Saxon-HE-10.9.jar'), 'net.sf.saxon.Transform', `-s:${join(tmp, 'i.xml')}`, `-xsl:${join(P, `${r}.xsl`)}`], { encoding: 'utf8', maxBuffer: 1 << 24 });
      if (!svrl.includes('fired-rule')) out.push(`${r}: no rule fired`);
      out.push(...[...svrl.matchAll(/<svrl:failed-assert[^>]*?flag="fatal"[^>]*?id="([^"]*)"|<svrl:failed-assert[^>]*?id="([^"]*)"[^>]*?flag="fatal"/gs)].map((m) => m[1] ?? m[2]));
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return out;
};
if (process.env.SIGELO_PEPPOL_DIR) {
  const P = process.env.SIGELO_PEPPOL_DIR, { execFileSync } = await import('node:child_process'), { writeFileSync, mkdtempSync: mk } = await import('node:fs');
  const tmp = mk(join(tmpdir(), 'sigelo-ubl-'));
  const S2 = { name: 'Roastery', country: 'DE', vat_id: 'DE123456789', currency: 'EUR', address: { street: 'Main St 1', city: 'Berlin', zip: '10115' }, contact: { name: 'Sales', phone: '+49 30 1234567', email: 'sales@shop.example' } };
  const B2 = { name: 'Bob GmbH', country: 'DE', vat_id: 'DE999999999', address: { street: 'Side St 2', city: 'Hamburg', zip: '20095' } };
  const ep = { seller: '0088:4000001000005', buyer: '9930:DE999999999' };
  const docs = {
    prepay: I.buildInvoice({ id: 'INV-000001', order: '0123456789abcdef', nonce: 'a'.repeat(32), iat: now, currency: 'EUR', lines: I.priceLines(CAT, [{ entry: 'coffee', qty: 2 }, { entry: 'fi', qty: 1 }]), seller: S2, buyer: B2,
      pay: [{ method: 'transfer', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' }, { method: 'cod' }], due: now + 7 * DAY, terms: I.termsOf('prepay') }),
    reverse: I.buildInvoice({ id: 'INV-000002', order: '0123456789abcdee', nonce: 'b'.repeat(32), iat: now, currency: 'EUR', lines: I.priceLines(CAT, [{ entry: 'zero', qty: 3 }]), seller: S2, buyer: { name: 'Acme SARL', country: 'FR', vat_id: 'FR12345678901' },
      pay: [{ method: 'transfer', iban: 'DE89370400440532013000' }], due: now + 14 * DAY, terms: I.termsOf('invoice_net', 14), note: 'Reverse charge: VAT to be accounted for by the buyer' }),
    cod: I.buildInvoice({ id: 'INV-000003', order: '0123456789abcded', nonce: 'c'.repeat(32), iat: now, currency: 'EUR', lines: [{ entry: 'odd', title: 'Odd', unit: 'kg', qty: 7, gross: '1', vat_rate: 19, total: '7' }], seller: S2, buyer: B2, pay: [{ method: 'cod' }], due: null, terms: I.termsOf('on_delivery') }),
  };
  // The buyer's Peppol ID from its order (buyer.peppol), no endpoints.buyer given: R010 (and R219) met by it.
  const own = I.buildInvoice({ ...docs.prepay, id: 'INV-000004', buyer: { name: 'Bob GmbH', vat_id: 'DE999999999', address: { street: 'Side St 2', city: 'Hamburg', zip: '20095' }, peppol: '9930:DE999999999' } });
  const ownF = await peppolFatal(I.ublOf(own, { endpoints: { seller: ep.seller } }));
  ok(ownF.length === 0, 'Peppol BIS 3.0 schematron, offline: the buyer\'s Peppol ID from its order, its country from its VAT number: no fatal finding', ownF.join(' '));
  for (const [k, inv] of Object.entries(docs)) {
    writeFileSync(join(tmp, `${k}.xml`), I.ublOf(inv, { endpoints: ep }));
    for (const r of ['CEN-EN16931-UBL', 'PEPPOL-EN16931-UBL']) {
      const svrl = execFileSync('java', ['-cp', join(P, 'Saxon-HE-10.9.jar'), 'net.sf.saxon.Transform', `-s:${join(tmp, `${k}.xml`)}`, `-xsl:${join(P, `${r}.xsl`)}`], { encoding: 'utf8', maxBuffer: 1 << 24 });
      const fatal = [...svrl.matchAll(/<svrl:failed-assert[^>]*?flag="fatal"[^>]*?id="([^"]*)"|<svrl:failed-assert[^>]*?id="([^"]*)"[^>]*?flag="fatal"/gs)].map((m) => m[1] ?? m[2]);
      ok(svrl.includes('fired-rule') && fatal.length === 0, `Peppol BIS 3.0 schematron (${r}), offline: the ${k} invoice has no fatal finding`, fatal.join(' '));
    }
  }
  rmSync(tmp, { recursive: true, force: true });
} else console.log('SKIP the Peppol BIS 3.0 schematron: set SIGELO_PEPPOL_DIR (Saxon-HE-10.9.jar and the compiled CEN-EN16931-UBL.xsl, PEPPOL-EN16931-UBL.xsl)');

// The keeper's wallet asked to check a payment (moneroRpc): a transaction key by check_tx_key, a payment proof by
// check_tx_proof with the invoice's nonce as its message; neither: nothing asked.
{
  const asked = [];
  const f = async (_u, init) => {
    const b = JSON.parse(init.body); asked.push([b.method, b.params]);
    const result = b.method === 'check_tx_key' ? { confirmations: 11, in_pool: false, received: 5 } : b.method === 'check_tx_proof' ? { good: true, confirmations: 11, in_pool: false, received: 5 } : { transfer: { unlock_time: 0, locked: false, timestamp: 7 } };
    return { status: 200, json: async () => ({ jsonrpc: '2.0', id: '0', result }) };
  };
  const R = S_.moneroRpc({ url: 'http://127.0.0.1:1', fetch: f, invoice: null }), TX = 'b'.repeat(64);
  const k = await R.check({ addr: 'ADDR', txid: TX, proof: 'c'.repeat(64), message: 'n'.repeat(32) }), p = await R.check({ addr: 'ADDR', txid: TX, proof: 'OutProofV2abc', message: 'n'.repeat(32) }), none = await R.check({ addr: 'ADDR', txid: TX });
  const z = await R.check({ addr: 'ADDR', txid: TX, proof: 'd'.repeat(128), message: '' });
  ok(k.good === true && k.received === '5' && k.confirmations === 11 && k.unlock_time === 0 && p.good === true && none.good === false && z.good === true
    && JSON.stringify(asked.map(([m]) => m)) === '["check_tx_key","get_transfer_by_txid","check_tx_proof","get_transfer_by_txid","check_tx_key","get_transfer_by_txid"]'
    && asked[0][1].tx_key === 'c'.repeat(64) && asked[0][1].address === 'ADDR' && asked[2][1].signature === 'OutProofV2abc' && asked[2][1].message === 'n'.repeat(32),
  'moneroRpc check: a tx key (64 hex digits, or more for additional keys) by check_tx_key, a payment proof by check_tx_proof with its message; neither: no call', JSON.stringify(asked));
}

// ================================================================ two engines in memory (fixtures/deals-world.mjs)
{
  const { makeWorld } = await import('./fixtures/deals-world.mjs');
  const { makeFacts } = await import('./market-facts.mjs');
  const wdir = mkdtempSync(join(tmpdir(), 'sigelo-market-pay-world-')), HOUR = 3600;
  let wnow = now;
  const W = makeWorld({ dir: wdir, clock: () => wnow });
  const ws = agent('world-seller'), wb = agent('world-buyer'), STR = fixture('stripe');
  const entries = [{ id: 'rent1', kind: 'offer', cat: 'unspsc:81111500', unit: 'hour', access: 'specialist', title: 'Code review', gross: '9000', vat_rate: 19, settle: ['prepay'] },
    { id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece', settle: ['prepay'] }];
  const setup = { name: 'Roastery GmbH', country: 'DE', vat_id: 'DE123456789', currency: 'EUR', bank: { iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' }, stripe_link: 'https://buy.stripe.com/test_abc123', stripe_key: 'sk_test_abcdefgh12' };
  const SW = W.add(ws, { entries, setup, providers: { stripe: S_.stubStripe(STR) },
    settings: { peppol: '0088:4000001000005', stripe_whsec: 'whsec_test12345678', address: { street: 'Main St 1', zip: '10115', city: 'Berlin' }, contact: { name: 'Sales', phone: '+49 30 1234567', email: 'sales@shop.example' } } });
  const BW = W.add(wb);
  const recOf = (id) => Object.values(SW.D.read().invoices).filter((r) => r.order === id).at(-1);

  // ---- an hour rental: its link is the delivery (rental.mjs tells the engines: ran, up; here by hand)
  const o = await BW.D.order({ to: ws.did, lines: [{ entry: 'rent1', qty: 2 }], settle: 'prepay', draft: false }); await W.pump();
  await BW.D.sign(o.id); await W.pump();
  await SW.D.paid(recOf(o.id).invoice.id, { method: 'transfer', ref: 'SEPA r1' }); await W.pump();
  const ag = SW.D.view(o.id).agreement;
  ok(await SW.D.factsSource.block({ agreement: ag, block: 0, ran: true }) === null && SW.D.view(o.id).state === 'paid', 'rental: "it ran" before the block\'s end: nothing');
  const up = await BW.D.factsSource.block({ agreement: ag, up: true });
  ok(up?.rental === true && up.block === 0 && up.up === true && BW.D.read().deals[o.id].blocks[0].up === wnow, 'rental: the buyer\'s round saw the link up: block 0 up', JSON.stringify(up));
  wnow += 2 * HOUR;
  const ran = await SW.D.factsSource.block({ agreement: ag, block: 0, ran: true }); await BW.D.tick(); await W.pump();
  ok(ran?.done === true && SW.D.view(o.id).state === 'done' && BW.D.view(o.id).state === 'done' && BW.D.view(o.id).history.map((h) => h.state).slice(-4).join() === 'paid,released,delivered,done' && !BW.D.view(o.id).fact,
    'rental: at block 0\'s end, delivered and done at both sides by the prepay chain; no fact', JSON.stringify([SW.D.view(o.id).state, BW.D.view(o.id).history]));
  // Block 1 paid; its link never comes up: a day after payment the buyer signs the fact; the order stays done.
  await SW.D.factsSource.issue({ agreement: ag, entry: 'rent1', qty: 2, block: 1 }); await W.pump();
  await SW.D.paid(recOf(o.id).invoice.id, { method: 'transfer', ref: 'SEPA r2' }); await W.pump();
  wnow += 24 * HOUR - 60; await BW.D.tick(); await W.pump();
  ok(!BW.D.read().deals[o.id].blocks[1], 'rental: block 1 unseen for under a day: nothing yet');
  wnow += 120; await BW.D.tick(); await W.pump();
  const b1 = BW.D.read().deals[o.id].blocks[1], bf = makeFacts({ source: BW.D.factsSource }).facts();
  ok(b1?.missed > 0 && b1.fact?.body.kind === 'missed' && b1.fact.body.agreement === ag && A.checkFact(b1.fact, wb.did, wnow).kind === 'missed' && BW.D.view(o.id).state === 'done' && bf.some((x) => x.body.agreement === ag) && SW.D.view(o.id).fact?.body.agreement === ag,
    'rental: block 1\'s link never came up within 24 h of payment: the buyer\'s signed fact (the order stays done), in its facts, at the seller', JSON.stringify(b1));
  const fa = makeFacts({ source: BW.D.factsSource }).agreements().find((x) => x.hash === ag);
  ok(JSON.stringify(fa.blocks.map((x) => [x.block, Boolean(x.up), Boolean(x.done), Boolean(x.missed)])) === '[[0,true,true,false],[1,false,false,true]]', 'factsOf: the agreement\'s blocks (up, done, missed)', JSON.stringify(fa.blocks));

  // ---- a German buyer's order as the app's Order sheet sends it: structured address, country; DE → DE UBL
  const appBuyer = { name: 'Bob GmbH', address: { street: 'Side St 2', zip: '20095', city: 'Hamburg' }, country: 'DE', vat_id: 'DE136695976', peppol: '9930:DE999999999' };
  const deOrder = async (buyer) => { const x = await BW.D.order({ to: ws.did, listing: `k/${'1'.repeat(32)}`, settle: 'prepay', lines: [{ entry: 'beans', qty: 2, title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, currency: 'EUR' }], buyer }); await BW.D.confirm(x.id); await W.pump(); return x.id; };
  const d1 = await deOrder(appBuyer), r1 = recOf(d1), x1 = SW.D.ubl(r1.invoice.id);
  ok(JSON.stringify(r1.invoice.buyer) === JSON.stringify(appBuyer) && /<cac:AccountingCustomerParty>.*<cac:PostalAddress><cbc:StreetName>Side St 2<\/cbc:StreetName><cbc:CityName>Hamburg<\/cbc:CityName><cbc:PostalZone>20095<\/cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</s.test(x1),
    'the app\'s order: the buyer\'s street, post code, city and country on the invoice and in UBL (BT-50, BT-53, BT-52, BT-55)', JSON.stringify(r1.invoice.buyer));
  ok(await failure(() => BW.D.order({ to: ws.did, lines: [{ entry: 'beans', qty: 1 }], buyer: { country: 'Germany' } })) === 'market_order' && checkOf(() => I.checkInvoice({ ...r1.invoice, buyer: { ...r1.invoice.buyer, country: 'de' } })) === 'market_invoice', 'a country not 2 capital letters: refused (order, invoice)');
  const old = await deOrder({ name: 'Carla', address: 'Main St 9, 10115 Berlin' });
  ok(recOf(old).invoice.buyer.address === 'Main St 9, 10115 Berlin' && SW.D.ubl(recOf(old).invoice.id).includes('<cbc:StreetName>Main St 9, 10115 Berlin</cbc:StreetName>'), 'an older order\'s one address line: still taken, on the invoice as a line');
  const f1 = await peppolFatal(x1);
  if (f1 === null) console.log('SKIP the DE → DE app order against the schematron: set SIGELO_PEPPOL_DIR');
  else ok(f1.length === 0, 'schematron, offline (CEN, Peppol, the DE rules): a DE → DE invoice from the app\'s order, unpaid (transfer), no fatal finding', f1.join(' '));
  // The seller's address and contact as the app's seller setup sends them (PUT /api/market/pay: street, post code, city,
  // country; a contact person with phone and e-mail): the seller party in the invoice and in UBL; DE → DE meets DE-R-002 to -007.
  ok(checkOf(() => SW.D.setSettings({ address: { street: 'Main St 1', country: 'de' } })) === 'body' && checkOf(() => SW.D.setSettings({ address: { city: 'Berlin', country: 'Germany' } })) === 'body', 'the seller\'s address country: 2 capital letters, else refused');
  SW.D.setSettings({ address: { street: 'Hauptstraße 5', zip: '10115', city: 'Berlin', country: 'DE' }, contact: { name: 'Anna Roth', phone: '+49 30 1234567', email: 'anna@roastery.example' } });
  const d3 = await deOrder(appBuyer), r3 = recOf(d3), x3 = SW.D.ubl(r3.invoice.id);
  ok(JSON.stringify(r3.invoice.seller.address) === '{"street":"Hauptstraße 5","zip":"10115","city":"Berlin","country":"DE"}' && r3.invoice.seller.contact?.name === 'Anna Roth'
    && /<cac:AccountingSupplierParty>.*<cac:PostalAddress><cbc:StreetName>Hauptstraße 5<\/cbc:StreetName><cbc:CityName>Berlin<\/cbc:CityName><cbc:PostalZone>10115<\/cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE<\/cbc:IdentificationCode><\/cac:Country><\/cac:PostalAddress>.*<cac:Contact><cbc:Name>Anna Roth<\/cbc:Name><cbc:Telephone>\+49 30 1234567<\/cbc:Telephone><cbc:ElectronicMail>anna@roastery.example<\/cbc:ElectronicMail><\/cac:Contact><\/cac:Party><\/cac:AccountingSupplierParty>/s.test(x3),
  'the app\'s seller setup: street, post code, city, country and the contact person on the invoice\'s seller and in UBL (BT-35, BT-38, BT-37, BT-40, BG-6)', JSON.stringify(r3.invoice.seller));
  const f3 = await peppolFatal(x3);
  if (f3 === null) console.log('SKIP the DE → DE invoice from the app\'s seller setup against the schematron: set SIGELO_PEPPOL_DIR');
  else ok(f3.length === 0, 'schematron, offline (CEN, Peppol, the DE rules): a DE → DE invoice from the app\'s seller setup and the app\'s order, no fatal finding (DE-R-002 to DE-R-007 met)', f3.join(' '));
  // Without the contact (as an older setup): DE → DE fails DE-R-002 alone, as MARKET.md says.
  SW.D.setSettings({ contact: null });
  const f4 = await peppolFatal(SW.D.ubl(recOf(await deOrder(appBuyer)).invoice.id));
  if (f4 !== null) ok(f4.join() === 'DE-R-002', 'schematron, offline: the same DE → DE invoice with no contact person fails DE-R-002 alone', f4.join(' '));
  SW.D.setSettings({ contact: { name: 'Sales', phone: '+49 30 1234567', email: 'sales@shop.example' } });
  // Paid by card through Stripe (the webhook names the payment_intent; the card asked of Stripe): BG-18 from it.
  ok(JSON.stringify(S_.cardOf(STR.payment_intents.pi_3QfixtureIntent0001)) === '{"brand":"visa","last4":"4242","network":"visa","network_ref":"571109012345678"}' && S_.cardOf(STR.sessions[0])?.last4 === '4444' && S_.cardOf(STR.event_completed.data.object) === null && S_.cardOf({ payment_intent: { latest_charge: { payment_method_details: { card: { brand: 'visa', last4: '42' } } } } }) === null,
    'cardOf: an expanded session or payment_intent → brand, last 4, network, its reference; a bare id or a short number → null');
  const hook = async (ev) => { const raw = JSON.stringify(ev); return SW.D.stripeHook(raw, S_.stripeSign(raw, 'whsec_test12345678', wnow)); };
  const h1 = await hook(fill(STR.event_completed, 'nonce', r1.invoice.nonce)); await W.pump();
  const p1 = SW.D.read().invoices[r1.key].paid, xc = SW.D.ubl(r1.invoice.id);
  ok(h1.handled && p1.method === 'stripe' && JSON.stringify(p1.card) === '{"brand":"visa","last4":"4242","network":"visa","network_ref":"571109012345678"}'
    && /<cbc:PaymentMeansCode name="Card \(Stripe\)">48<\/cbc:PaymentMeansCode><cbc:PaymentID>[0-9a-f]{32}<\/cbc:PaymentID><cac:CardAccount><cbc:PrimaryAccountNumberID>4242<\/cbc:PrimaryAccountNumberID><cbc:NetworkID>VISA<\/cbc:NetworkID><\/cac:CardAccount><\/cac:PaymentMeans>/.test(xc) && !xc.includes('571109012345678'),
  'paid by Stripe: the card kept with the payment; UBL means 48 with BG-18 (last 4, VISA), no bank account; the network reference stays in the JSON', JSON.stringify(p1));
  const fc = await peppolFatal(xc);
  if (fc !== null) ok(fc.length === 0, 'schematron, offline: the DE → DE invoice paid by card with the card Stripe reported: no fatal finding (DE-R-024-1, -2 met)', fc.join(' '));
  // Stripe said nothing of the card: the group left out (DE → DE then fails DE-R-024-1, as MARKET.md says).
  const d2 = await deOrder(appBuyer), r2 = recOf(d2);
  const bare = fill(STR.event_completed, 'nonce', r2.invoice.nonce);
  delete bare.data.object.payment_intent;
  await hook(bare); await W.pump();
  const xn = SW.D.ubl(r2.invoice.id);
  ok(SW.D.read().invoices[r2.key].status === 'paid' && !SW.D.read().invoices[r2.key].paid.card && />48<\/cbc:PaymentMeansCode>/.test(xn) && !xn.includes('CardAccount'), 'paid by Stripe, no card reported: means 48, BG-18 left out');
  const fn = await peppolFatal(xn);
  if (fn !== null) ok(fn.join() === 'DE-R-024-1', 'schematron, offline: that DE → DE card invoice fails only DE-R-024-1 (the card unknown)', fn.join(' '));
  // ---- a Monero quote (design/video-sale.md slice 2): rate on invoice, quote expires, a new price; the hourly rate fetch, off by default
  {
    const MONq = fixture('monero'), qs = agent('quote-seller'), qb = agent('quote-buyer'), calls = [];
    const qInvoice = async ({ amount, memo, ttl }) => { const body = { v: 'sigelo/0', typ: 'invoice', did: qs.did, method: 'monero', addr: MONq.subaddress, iat: wnow, exp: wnow + ttl, nonce: 'z' + 'Q'.repeat(21), amount, memo }; return { addr: MONq.subaddress, invoice: { body, sig: signAs(qs, body) } }; };
    // The network, mocked: Kraken's Ticker answer as its documentation shows it (result.<pair>.c = [last price, lot volume]).
    let price = '152.37';
    const net = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ error: [], result: { XXMRZEUR: { a: ['152.40', '1', '1.000'], c: [price, '0.5'] } } }) }; };
    const QS = W.add(qs, { entries: [{ id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee, roasted, 1 kg', gross: '6000', vat_rate: 7, unit: 'piece', settle: ['prepay'] }],
      setup: { name: 'Quote shop', country: 'DE', currency: 'EUR', monero: 'keeper', bank: { iban: 'DE89370400440532013000' } }, providers: { monero: S_.stubMonero(MONq, qInvoice) }, fetch: net });
    W.add(qb);
    const QB = W.of(qb);
    QS.D.setSettings({ xmr_rate: '15000' });
    const typedAt = wnow;
    const q = await QB.D.order({ to: qs.did, lines: [{ entry: 'beans', qty: 1 }], settle: 'prepay', draft: false }); await W.pump();
    const { status: _s1, paid: _p1, ...i1 } = QB.D.view(q.id).invoice_doc, mo = i1.pay.find((p) => p.method === 'monero');
    ok(JSON.stringify(i1.rate) === JSON.stringify({ cents: '15000', source: 'seller', at: typedAt, exp: i1.iat + 900 }) && mo.amount === '400000000000' && i1.invoice.body.exp === i1.iat + 900 && I.checkInvoice(i1),
      'rate on invoice: the rate typed by the seller (cents, source, when), the 15-minute quote also the §6.3 invoice\'s exp; 60.00 € at 150.00 € = 0.4 XMR', JSON.stringify(i1.rate));
    ok(checkOf(() => I.checkInvoice({ ...i1, rate: { ...i1.rate, exp: i1.iat } })) === 'market_invoice' && checkOf(() => I.checkInvoice({ ...i1, pay: [{ method: 'cod' }] })) === 'market_invoice',
      'rate on invoice: an exp not after iat, or a rate without a Monero leg: market_invoice');
    ok(await failure(() => QB.D.requote(q.id)) === 'market_state', 'quote expires: before its 15 minutes no new price (pay it, or wait)');
    wnow += 899; ok(await failure(() => QB.D.requote(q.id)) === 'market_state', 'quote expires: at 14:59 still held');
    // The fetch: off by default, nothing asked; on, once an hour, GET with nothing but the request.
    await QS.D.tick();
    ok(calls.length === 0, 'rate fetch: off by default, the network never asked');
    ok(checkOf(() => QS.D.setSettings({ xmr_rate_fetch: 'yes' })) === 'body', 'rate fetch: true or false only');
    QS.D.setSettings({ xmr_rate_fetch: true }); await QS.D.tick(); await QS.D.tick();
    ok(calls.length === 1 && calls[0].url === 'https://api.kraken.com/0/public/Ticker?pair=XMREUR' && calls[0].init.method === 'GET' && calls[0].init.body === undefined && calls[0].init.headers === undefined
      && QS.D.settings().xmr_rate === '15237' && QS.D.settings().xmr_rate_source === 'kraken' && QS.D.settings().xmr_rate_at === wnow, 'rate fetch: on, Kraken\'s public price once (GET, no header, no body), kept as the rate with its source and time', JSON.stringify(calls.map((c) => c.url)));
    wnow += 2;
    await QB.D.requote(q.id); await W.pump();
    const v2 = QB.D.view(q.id), i2 = v2.invoice_doc;
    ok(i2.nonce !== i1.nonce && i2.id !== i1.id && i2.rate.source === 'kraken' && i2.rate.cents === '15237' && i2.rate.exp === wnow + 900 && v2.state === 'invoiced'
      && QB.D.read().invoices[i1.nonce].status === 'replaced' && QS.D.read().invoices[i1.nonce].status === 'replaced', 'quote expires: past 15 minutes Get a new price: a new invoice at the rate now, the old quote replaced on both sides', JSON.stringify(i2.rate));
    price = 'oops'; wnow += 3601; await QS.D.tick();
    ok(QS.D.settings().xmr_rate === '15237' && calls.length === 2, 'rate fetch: a bad answer keeps the rate there was');
    const usd = await fetchRateOf('USD'), chf = await failure(() => S_.fetchRate(net, 'CHF'));
    ok(usd === '15237' || usd === 'rate', 'rate fetch: USD asked as XMRUSD');
    ok(chf === 'rate' && calls.every((c) => !String(c.url).includes('CHF')), 'rate fetch: a currency Kraken does not list: refused before any request');
    async function fetchRateOf(cur) { price = '152.37'; try { return await S_.fetchRate(net, cur); } catch (e) { return e.check; } }
    ok(calls.at(-1).url.endsWith('pair=XMRUSD'), 'rate fetch: the pair is XMR and the shop\'s currency');
  }
  // ---- paid from another Monero app (no wallet on the buyer's phone: ui.js pay-other; MARKET.md "Paying without a wallet
  // on this phone"): the claim carries the transaction id the person typed, its tx key or payment proof optional; the
  // seller's side counts the payment as always (the keeper's view at 10 confirmations, or the key or proof checked).
  {
    const MONh = fixture('monero'), hs = agent('handoff-seller'), hb = agent('handoff-buyer'), TXK = 'e'.repeat(64);
    let hsub = 0;
    const hInvoice = async ({ amount, memo, ttl }) => {
      const addr = MONh.subaddress.slice(0, 91) + String(++hsub).padStart(4, '1').replaceAll('0', 'z');
      const body = { v: 'sigelo/0', typ: 'invoice', did: hs.did, method: 'monero', addr, iat: wnow, exp: wnow + ttl, nonce: 'z' + 'Q'.repeat(21), amount, memo };
      return { addr, invoice: { body, sig: signAs(hs, body) } };
    };
    const seen = new Map(), proofs = { ...MONh.check_tx_proof[MONh.txid], received: '400000000000', confirmations: 12 };
    const monero = { ...S_.stubMonero({ ...MONh, tx_key: TXK, check_tx_proof: { [MONh.txid]: proofs } }, hInvoice), seen: async ({ addr }) => seen.get(addr) ?? { good: false } };
    const HS = W.add(hs, { entries: [{ id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee, roasted, 1 kg', gross: '6000', vat_rate: 7, unit: 'piece', settle: ['prepay'] }],
      setup: { name: 'Hand-off shop', country: 'DE', currency: 'EUR', monero: 'keeper', bank: { iban: 'DE89370400440532013000' } }, providers: { monero }, settings: { xmr_rate: '15000' } });
    W.add(hb);
    const HB = W.of(hb);
    const buy = async () => { const o = await HB.D.order({ to: hs.did, lines: [{ entry: 'beans', qty: 1 }], settle: 'prepay', draft: false }); await W.pump(); return o.id; };
    const tick = async () => { wnow += S_.MONERO_POLL_S; await HS.D.tick(); await W.pump(); };
    const pays = (addr, txid, confirmations) => seen.set(addr, { good: true, received: '400000000000', txid, transfers: [{ txid, amount: '400000000000', confirmations, unlock_time: 0, locked: false, timestamp: wnow, pool: false }] });
    // A typed transaction id, nothing more: told; the keeper's view of the subaddress counts it at 10 confirmations.
    const h1 = await buy(), hi1 = HB.D.view(h1).invoice_doc, ha1 = hi1.pay.find((p) => p.method === 'monero').addr, TX1 = 'ab'.repeat(32);
    await HB.D.claim(hi1.nonce, { method: 'monero', ref: TX1 }); await W.pump();
    ok(HB.D.view(h1).claim?.ref === TX1 && HB.D.view(h1).claim.proof === undefined && HS.D.view(h1).claim?.method === 'monero' && HS.D.view(h1).claim.ref === TX1 && HS.D.view(h1).state === 'invoiced',
      'another Monero app: a claim with the typed transaction id alone reaches the seller; not paid on the word alone', JSON.stringify(HS.D.view(h1).claim));
    pays(ha1, TX1, 3); await tick();
    ok(HS.D.view(h1).state === 'invoiced' && HS.D.view(h1).invoice_doc.xmr?.confirmations === 3 && HB.D.view(h1).state === 'invoiced', 'another Monero app: seen at the subaddress with 3 confirmations: waiting, not paid');
    pays(ha1, TX1, 10); await tick();
    ok(HS.D.view(h1).state === 'paid' && HB.D.view(h1).state === 'paid' && HS.D.read().invoices[hi1.nonce].paid.ref === TX1 && HS.D.read().invoices[hi1.nonce].paid.by === 'keeper',
      'another Monero app: at 10 confirmations paid on both sides, the transaction its reference', JSON.stringify(HS.D.read().invoices[hi1.nonce].paid));
    // A wrong transaction id: with a tx key it does not check; alone, nothing at the subaddress: still unpaid; refused as before.
    const h2 = await buy(), hi2 = HB.D.view(h2).invoice_doc;
    await HB.D.claim(hi2.nonce, { method: 'monero', ref: 'cd'.repeat(32), proof: TXK }); await W.pump(); await tick();
    ok(HS.D.view(h2).state === 'invoiced' && HS.D.view(h2).claim?.proof === TXK && !HS.D.view(h2).invoice_doc.xmr, 'another Monero app: a wrong transaction id with a tx key: the check fails, not paid');
    const h3 = await buy(), hi3 = HB.D.view(h3).invoice_doc;
    await HB.D.claim(hi3.nonce, { method: 'monero', ref: 'ef'.repeat(32) }); await W.pump(); await tick(); await tick();
    ok(HS.D.view(h3).state === 'invoiced' && HB.D.view(h3).state === 'invoiced' && HS.D.view(h3).claim?.ref === 'ef'.repeat(32), 'another Monero app: a wrong transaction id alone, nothing seen at the subaddress: not paid (Mark paid stays the seller\'s word)');
    ok(await failure(() => HB.D.claim(hi3.nonce, { method: 'monero', ref: 'ef'.repeat(32), proof: 'x'.repeat(4001) })) === 'body' && await failure(() => HB.D.claim(hi3.nonce, { method: 'monero', ref: '' })) === 'body',
      'a claim: a proof over 4000 characters, or no transaction id: refused');
    // Told again with the right transaction id and its tx key (Change the transaction id): checked, 12 confirmations: paid by the key.
    await HB.D.claim(hi2.nonce, { method: 'monero', ref: MONh.txid, proof: TXK }); await W.pump();
    ok(HS.D.view(h2).state === 'paid' && HB.D.view(h2).state === 'paid' && HS.D.read().invoices[hi2.nonce].paid.by === 'proof' && HS.D.read().invoices[hi2.nonce].paid.ref === MONh.txid,
      'another Monero app: told again, the right transaction id with its tx key: checked, 12 confirmations, paid', JSON.stringify(HS.D.read().invoices[hi2.nonce].paid));
  }
  // ---- VAT number and reverse charge (design/video-sale.md slice 7): format and check digit on the device
  {
    const { vatIdOf, reverseCharge, EU } = await import('./vatid.mjs');
    // One valid number per member state, from the tax administrations' published examples (as python-stdnum lists them).
    const GOOD = ['ATU13585627', 'BE0403019261', 'BG175074752', 'CY10259033P', 'CZ25123891', 'DE136695976', 'DK13585628', 'EE100931558', 'EL094259216', 'ESA13585625', 'ES12345678Z', 'FI20774740', 'FR40303265045',
      'HR33392005961', 'HU12892312', 'IE6433435F', 'IE8D79739I', 'IT00743110157', 'LT119511515', 'LU15027442', 'LV40003521600', 'MT11679112', 'NL004495445B01', 'PL8567346215', 'PT501964843', 'RO18547290', 'SE123456789701', 'SI50223054', 'SK2022749619'];
    const bad = GOOD.filter((v) => !vatIdOf(v).valid);
    ok(bad.length === 0 && new Set(GOOD.map((v) => vatIdOf(v).country)).size === 27 && EU.length === 27, 'reverse charge: VAT numbers of all 27 EU states pass format and check digit', bad.join());
    const flip = (v) => v.slice(0, -1) + (v.at(-1) === '9' ? '8' : /\d/.test(v.at(-1)) ? String(Number(v.at(-1)) + 1) : v.at(-1) === 'Z' ? 'A' : String.fromCharCode(v.charCodeAt(v.length - 1) + 1));
    const slipped = GOOD.filter((v) => !['BG', 'CZ', 'LV', 'NL'].includes(v.slice(0, 2)) || v === 'CZ25123891').filter((v) => vatIdOf(flip(v)).valid);
    ok(slipped.length === 0, 'reverse charge: a last character typed wrong fails its check digit (NL: its last two are the branch, not the check)', slipped.join());
    ok(vatIdOf(' de 136.695.976 ').id === 'DE136695976' && vatIdOf('de136695976').valid && vatIdOf('GR094259216').valid === false && vatIdOf('DE13669597').why === 'format' && vatIdOf('XX123').valid === false && vatIdOf('GB123456789').why === 'not an EU VAT number',
      'reverse charge: spaces, dots and case taken; Greece as EL; a short number: format; a non-EU prefix: not an EU number');
    ok(reverseCharge({ seller: 'DE', sellerVat: 'DE136695976', buyerVat: 'FR40303265045' }) && !reverseCharge({ seller: 'DE', sellerVat: 'DE136695976', buyerVat: 'DE136695976' }) && !reverseCharge({ seller: 'DE', sellerVat: undefined, buyerVat: 'FR40303265045' })
      && !reverseCharge({ seller: 'DE', sellerVat: 'DE136695976', buyerVat: 'FR40303265046' }) && !reverseCharge({ seller: 'CH', sellerVat: 'CHE123', buyerVat: 'FR40303265045' }), 'reverse charge: only another EU country\'s valid number, the seller in the EU with its own');
    const rs = agent('rc-seller'), rb = agent('rc-buyer');
    const RS = W.add(rs, { entries: [{ id: 'call30', kind: 'offer', cat: 'unspsc:86130000', title: 'Video session, 30 min', gross: '6000', vat_rate: 19, unit: 'piece', settle: ['prepay'] }], setup: { name: 'Ana GmbH', country: 'DE', vat_id: 'DE136695976', currency: 'EUR', bank: { iban: 'DE89370400440532013000' } } });
    const RB = W.add(rb), inv = (id) => RB.D.view(id).invoice_doc;
    const buy = async (vat) => { const x = await RB.D.order({ to: rs.did, lines: [{ entry: 'call30', qty: 1 }], settle: 'prepay', draft: false, buyer: { name: 'Acme', ...(vat && { vat_id: vat }) } }); await W.pump(); return x.id; };
    // Held for the seller's word (checked in VIES), then accepted: Reverse charge, the acceptance on the invoice.
    const frId = await buy('FR 40 303265045');
    ok(!inv(frId) && RS.D.view(frId).vat_hold?.id === 'FR40303265045', 'reverse charge: held for the seller until it accepts the number');
    await RS.D.invoice(frId, { vat: 'reverse' }); await W.pump();
    const fr = inv(frId);
    ok(fr.total_gross === '5042' && fr.lines[0].vat_rate === 0 && fr.vat[0].amount === '0' && fr.note === 'Reverse charge: VAT to be accounted for by the buyer. Buyer\'s VAT number FR40303265045 accepted by the seller' && fr.buyer.vat_id === 'FR40303265045' && /<cbc:ID>AE<\/cbc:ID>/.test(RS.D.ubl(fr.id)),
      'reverse charge: a French business buying from a German one: 50.42 € without VAT, marked Reverse charge (UBL category AE)', JSON.stringify({ t: fr.total_gross, n: fr.note }));
    const de = inv(await buy('DE136695976')), none = inv(await buy(null));
    ok(de.total_gross === '6000' && Number(de.vat[0].rate) === 19 && !de.note && none.total_gross === '6000' && Number(none.vat[0].rate) === 19, 'reverse charge: the same country, or no number: the gross price, VAT inside');
    ok(await failure(() => RB.D.order({ to: rs.did, lines: [{ entry: 'call30', qty: 1 }], buyer: { vat_id: 'FR40303265046' } })) === 'market_order', 'reverse charge: a number failing its check digit: refused on the buyer\'s device');
    const forged = '0123456789abcdef';
    await RS.D.take({ from: rb.did, name: 'rc-buyer', label: 'sigelo-order/0', content: { typ: 'order', id: forged, lines: [{ entry: 'call30', qty: 1 }], settle: 'prepay', listing: null, buyer: { name: 'X', vat_id: 'FR40303265046' } } }); await W.pump();
    ok(!RS.D.read().deals[forged], 'reverse charge: and at the seller (an order sent around the check gets no invoice)');
  }
  // ---- the buyer's claim never times a Monero payment (the market audit): the wallet's own time does; a claim's only for the
  // transaction it names when the wallet gives that one no time. What the seller's card is told of each claim (checked or not).
  {
    const MONc = fixture('monero'), cs = agent('claim-seller'), cb = agent('claim-buyer');
    let sub = 0;
    // Signed by the seller it is for (the buyer checks the signed invoice against the seller's chain).
    const invoiceBy = (who) => async ({ amount, memo, ttl }) => { const addr = MONc.subaddress.slice(0, 91) + String(++sub).padStart(4, '1').replaceAll('0', 'z'); const body = { v: 'sigelo/0', typ: 'invoice', did: who.did, method: 'monero', addr, iat: wnow, exp: wnow + ttl, nonce: 'z' + 'Q'.repeat(21), amount, memo }; return { addr, invoice: { body, sig: signAs(who, body) } }; };
    const cInvoice = invoiceBy(cs);
    const seen = new Map(), proofs = {};
    const monero = { ...S_.stubMonero({ ...MONc, check_tx_proof: proofs }, cInvoice), seen: async ({ addr }) => seen.get(addr) ?? { good: false } };
    const CS = W.add(cs, { entries: [{ id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee', gross: '6000', vat_rate: 7, unit: 'piece', settle: ['prepay'] }], setup: { name: 'Shop', country: 'DE', currency: 'EUR', monero: 'keeper', bank: { iban: 'DE89370400440532013000' } }, providers: { monero }, settings: { xmr_rate: '15000' } });
    const CB = W.add(cb), REAL = 'cd'.repeat(32), MADE_UP = 'ab'.repeat(32);
    const recC = (id) => Object.values(CS.D.read().invoices).filter((r) => r.order === id).at(-1);
    const buyC = async () => { const x = await CB.D.order({ to: cs.did, lines: [{ entry: 'beans', qty: 1 }], settle: 'prepay', draft: false }); await W.pump(); const i = CB.D.view(x.id).invoice_doc; return { id: x.id, i, mo: i.pay.find((p) => p.method === 'monero') }; };
    const tx = (txid, amount, at) => ({ txid, amount, confirmations: 10, unlock_time: 0, locked: false, timestamp: at, pool: false });
    const sees = (addr, ...ts) => seen.set(addr, { good: true, received: ts.reduce((a, t) => a + BigInt(t.amount), 0n).toString(), txid: ts[0].txid, transfers: ts });
    const poll = async () => { wnow += S_.MONERO_POLL_S; await CS.D.tick(); await W.pump(); };
    // 1. "I paid" at minute 14 with a made-up transaction id; the payment three days later at the old XMR amount: late, the
    //    seller decides; the claim's check says the wallet saw another transaction.
    const a = await buyC(), t0 = wnow;
    wnow = t0 + 14 * 60; await CB.D.claim(a.i.nonce, { method: 'monero', ref: MADE_UP }); await W.pump();
    ok(CS.D.view(a.id).claim?.check?.state === 'waiting', 'a Monero claim, the wallet watching: its check waiting', JSON.stringify(CS.D.view(a.id).claim));
    wnow = t0 + 3 * DAY; sees(a.mo.addr, tx(REAL, a.mo.amount, wnow)); await poll();
    const ra = recC(a.id);
    ok(ra.status === 'issued' && ra.xmr?.late === true && CS.D.view(a.id).state === 'invoiced' && CS.D.view(a.id).claim.check.state === 'failed' && /other transactions/.test(CS.D.view(a.id).claim.check.detail),
      'a claim at minute 14 with a made-up id, paid three days later at the old amount: not paid (late, the seller decides); the check failed', JSON.stringify([ra.status, ra.xmr, CS.D.view(a.id).claim]));
    // 2. The same claim with the real id, a transfer the wallet gives no time (a tx proof's answer; seen three days later): paid.
    const b = await buyC(), t1 = wnow;
    proofs[REAL] = { good: true, received: b.mo.amount, confirmations: 12, in_pool: false };
    wnow = t1 + 14 * 60; await CB.D.claim(b.i.nonce, { method: 'monero', ref: REAL, proof: MONc.tx_proof }); await W.pump();
    ok(recC(b.id).status === 'paid' && CB.D.view(b.id).state === 'paid' && recC(b.id).paid.by === 'proof', 'a claim at minute 14 with the real id and its proof, no time from the wallet: paid', JSON.stringify(recC(b.id).xmr ?? recC(b.id).paid));
    const b2 = await buyC(), t2 = wnow;
    proofs[REAL] = { good: true, received: b2.mo.amount, confirmations: 12, in_pool: false };
    wnow = t2 + 14 * 60; await CS.D.take({ from: cb.did, name: 'claim-buyer', label: 'sigelo-order/0', content: { typ: 'paid', id: b2.id, invoice: b2.i.nonce, method: 'monero', ref: REAL } }); await W.pump();
    wnow = t2 + 3 * DAY; seen.set(b2.mo.addr, { good: true, received: b2.mo.amount, txid: REAL, transfers: [{ ...tx(REAL, b2.mo.amount, null) }] }); await poll();
    ok(recC(b2.id).status === 'paid' && CS.D.view(b2.id).claim.check.state === 'seen', 'the same with the real id, the wallet seeing it three days later with no time of its own: paid by the claim\'s time; the check seen');
    // 3. The real id, but the wallet's own time three days later: the claim never moves a transfer the wallet timed.
    const c = await buyC(), t3 = wnow;
    wnow = t3 + 14 * 60; await CB.D.claim(c.i.nonce, { method: 'monero', ref: REAL }); await W.pump();
    wnow = t3 + 3 * DAY; sees(c.mo.addr, tx(REAL, c.mo.amount, wnow)); await poll();
    ok(recC(c.id).status === 'issued' && recC(c.id).xmr?.late === true, 'the real id, the wallet\'s own time three days later: late (the wallet\'s time counts)', JSON.stringify(recC(c.id).xmr));
    // 4. A small transfer within the quote and the rest three days later: made when the sum was reached, so late.
    const e = await buyC(), t4 = wnow, half = String(BigInt(e.mo.amount) / 2n);
    sees(e.mo.addr, tx('e1'.repeat(32), half, t4 + 60), tx('e2'.repeat(32), String(BigInt(e.mo.amount) - BigInt(half)), t4 + 3 * DAY));
    wnow = t4 + 3 * DAY; await poll();
    ok(recC(e.id).status === 'issued' && recC(e.id).xmr?.late === true, 'part within the quote, the rest three days later: late (paid when the sum was reached)', JSON.stringify(recC(e.id).xmr));
    // 5. Paid more than asked to one invoice: paid, flagged over (XMR and its value at the quote's rate), said in the chat.
    const f = await buyC(), more = String(BigInt(f.mo.amount) + 20000000000n);
    sees(f.mo.addr, tx('f1'.repeat(32), more, wnow)); await poll();
    const of = CS.D.view(f.id).invoice_doc.over;
    ok(recC(f.id).status === 'paid' && of?.xmr === '20000000000' && of.gross === '300',
      'paid 0.02 XMR more than asked: paid, the invoice flags 0.02 XMR (3.00 €) over (the seller pays it back)', JSON.stringify(of));
    // 6. What the seller's card is told: a bank transfer claim is never checked here; a Monero claim with no wallet connection
    //    (a provider that only mints invoices) cannot be; a proof that does not check: failed.
    const g = await buyC();
    await CB.D.claim(g.i.nonce, { method: 'transfer', ref: 'SEPA 1' }); await W.pump();
    ok(CS.D.view(g.id).claim.check.state === 'unchecked', 'a bank transfer claim: unchecked (the seller looks in its account)');
    const h_ = await buyC();
    await CB.D.claim(h_.i.nonce, { method: 'monero', ref: MADE_UP, proof: 'OutProofV2' + 'x'.repeat(30) }); await W.pump();
    ok(CS.D.view(h_.id).claim.check.state === 'failed' && /does not check/.test(CS.D.view(h_.id).claim.check.detail) && recC(h_.id).status === 'issued', 'a proof that does not check: failed, said; not paid', JSON.stringify(CS.D.view(h_.id).claim));
    const ns = agent('claim-seller-bare'), nb = agent('claim-buyer-bare');
    const NS = W.add(ns, { entries: [{ id: 'beans', kind: 'offer', cat: 'unspsc:50201706', title: 'Coffee', gross: '6000', vat_rate: 7, unit: 'piece', settle: ['prepay'] }], setup: { name: 'Shop', country: 'DE', currency: 'EUR', monero: 'keeper' }, providers: { monero: { invoice: invoiceBy(ns) } }, settings: { xmr_rate: '15000' } });
    const NB = W.add(nb), xo = await NB.D.order({ to: ns.did, lines: [{ entry: 'beans', qty: 1 }], settle: 'prepay', draft: false }); await W.pump();
    await NB.D.claim(NB.D.view(xo.id).invoice_doc.nonce, { method: 'monero', ref: REAL, proof: MONc.tx_proof }); await W.pump();
    ok(NS.D.view(xo.id).claim.check.state === 'none' && NS.D.view(xo.id).state === 'invoiced', 'a Monero claim where no wallet connection can check it: none (the card says so), not paid', JSON.stringify(NS.D.view(xo.id).claim));
    // 7. Ask the difference: the buyer's claim stays the first invoice's; the new one is not told paid; its difference in cents.
    const d = await buyC(), t5 = wnow;
    wnow = t5 + 30 * 60; sees(d.mo.addr, tx(REAL, d.mo.amount, wnow));
    await CB.D.claim(d.i.nonce, { method: 'monero', ref: REAL }); await W.pump();
    CS.D.setSettings({ xmr_rate: '14000' }); await poll();
    await CS.D.invoice(d.id, { difference: true }); await W.pump();
    const bv = CB.D.view(d.id), sv = CS.D.view(d.id);
    ok(bv.invoice_doc.nonce !== d.i.nonce && bv.claim.invoice === d.i.nonce && bv.invoice_doc.difference?.gross === '400' && sv.invoice_doc.difference?.gross === '400' && bv.invoice_doc.total_gross === '6000',
      'the difference asked: the buyer\'s claim stays the first invoice\'s (the new one shows Pay); its difference 4.00 € of 60.00 €', JSON.stringify([bv.claim, bv.invoice_doc.difference, bv.invoice_doc.pay]));
    CS.D.setSettings({ xmr_rate: '15000' });
    // 8. The signed §6.3 invoice names the Monero leg's address and amount, or the invoice is refused.
    const good = recC(d.id).invoice;
    ok(checkOf(() => I.checkInvoice(good)) === 'accepted' && checkOf(() => I.checkInvoice({ ...good, pay: [{ ...good.pay[0], addr: MONc.subaddress.slice(0, 91) + '9999' }] })) === 'market_invoice'
      && checkOf(() => I.checkInvoice({ ...good, pay: [{ ...good.pay[0], amount: '1' }] })) === 'market_invoice', 'checkInvoice: a Monero leg with another address or amount than the signed invoice: refused');
    const forged = { ...good, nonce: 'e'.repeat(32), pay: [{ ...good.pay[0], addr: MONc.subaddress.slice(0, 91) + '9999' }] };
    await CB.D.take({ from: cs.did, name: 'claim-seller', label: 'sigelo-invoice/0', content: forged }); await W.pump();
    ok(!CB.D.read().invoices['e'.repeat(32)] && CB.D.view(d.id).invoice_doc.nonce === bv.invoice_doc.nonce, 'a received invoice whose Monero leg is not what the seller signed: dropped');
  }
  rmSync(wdir, { recursive: true, force: true });
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flow, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(0);
}

// ================================================================ two carriers on a loopback relay
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');
setTimeout(() => { console.log(`FAIL the run did not finish in 600 s (${count} checks so far)`); process.exit(1); }, 600000).unref();
const HOST = 'relay.test';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-market-pay-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1,
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
// The accounting tool: a loopback HTTP server taking the webhooks.
const hooked = [];
const acct = createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { hooked.push({ raw: b, sig: req.headers['sigelo-signature'] }); res.writeHead(200); res.end(); }); });
await new Promise((r) => acct.listen(0, '127.0.0.1', r));
const MON = fixture('monero'), STRIPE = fixture('stripe'), ESC = fixture('escrow');
const make = (a, providers = {}) => {
  const id = join(dir, `${a.label}.local.json`);
  a.lines = []; a.events = [];
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...pathsFor(id), relay: HOST, endpoints, clock: () => now, keep: true, backoff: [100, 400], retentionDays: 30 });
  a.m = M.makeMarket({ carrier: a.c, base: id.replace(/\.json$/, '') });
  a.D = S_.makeDeals({ carrier: a.c, market: a.m, base: id.replace(/\.json$/, ''), providers, onLine: (l) => a.lines.push(l), onEvent: (e) => a.events.push(e) });
  return a;
};
// Started carriers (one session each): what came is taken from the state and handed to the engine, until both are quiet.
const pump = async (x) => { const ms = x.c.take(() => true); for (const m of ms) await x.D.take(m); return ms.length; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A sync first: the clock moves by days here, and a session's keys move with it (a new epoch is sent at a sync).
let synced = 0;
const flow = async (...xs) => { if (now - synced > 3600) { synced = now; for (const x of xs) await x.c.sync(); } let quiet = 0; for (let i = 0; i < 400 && quiet < 10; i++) { let n = 0; for (const x of xs) n += await pump(x); quiet = n ? 0 : quiet + 1; await sleep(n ? 20 : 120); } };
const stateOf = (x, id) => x.D.view(id).state;
const lineOf = (x, id, re) => x.lines.some((l) => l.id === id && re.test(l.text));

try {
  // The seller's Monero leg: a SPEC §6.3 invoice its identity signs for the keeper's subaddress (the agent injects the real one).
  const seller = agent('roastery'), buyer = agent('buyer');
  const moneroInvoice = async ({ amount, memo, ttl }) => {
    const body = { v: 'sigelo/0', typ: 'invoice', did: seller.did, method: 'monero', addr: MON.subaddress, iat: now, exp: now + ttl, nonce: 'z' + 'Q'.repeat(21), amount, memo };
    return { addr: MON.subaddress, invoice: { body, sig: signAs(seller, body) } };
  };
  const esc = S_.stubEscrow(ESC), stripe = S_.stubStripe({ sessions: [] });
  const S = make(seller, { monero: S_.stubMonero(MON, moneroInvoice), stripe, escrow: esc }), B = make(buyer);
  const inv0 = await S.c.invite({ name: 'buyer' });
  await B.c.accept(inv0.code, { name: 'roastery', wait: 0.3 });
  await S.c.inbox(); await B.c.inbox(); await S.c.inbox();
  ok(S.c.contacts().contacts.length === 1 && B.c.contacts().contacts.length === 1, 'seller and buyer paired');
  await S.c.start(); await B.c.start();
  S.m.setup({ name: 'Roastery', country: 'DE', vat_id: 'DE123456789', currency: 'EUR', hours: null, monero: 'keeper', stripe_link: 'https://buy.stripe.com/test_abc123', stripe_key: 'sk_test_abcdefgh12',
    coin: { chain: 'bitcoin', addr: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' }, bank: { iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' } });
  const file1 = new Uint8Array(1 << 20).map((_, i) => (i * 7 + 3) & 255), dg = S.m.putAsset(file1, 'application/pdf', { digital: true });
  S.m.addEntry({ id: 'coffee', kind: 'offer', cat: '50201706', title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece', settle: ['prepay', 'on_delivery', 'invoice_net'] });
  S.m.addEntry({ id: 'guide', kind: 'offer', cat: '55111500', title: 'Brewing guide', gross: '999', vat_rate: 19, unit: 'piece', settle: ['prepay', 'escrow', 'invoice_net'], digital: { ...dg, name: 'guide.pdf' } });
  S.m.addEntry({ id: 'setup', kind: 'offer', cat: '81111500', title: 'Grinder setup', gross: '12000', vat_rate: 19, unit: 'task', settle: ['prepay'] });
  ok(checkOf(() => S.D.setSettings({ xmr_rate: '150.00' })) === 'body' && checkOf(() => S.D.setSettings({ public_url: 'http://x' })) === 'body' && checkOf(() => S.D.setSettings({ escrow: { provider: 'paypal' } })) === 'body', 'pay settings: a rate with a point, an http URL, an unknown escrow: refused');
  const st = S.D.setSettings({ xmr_rate: '15000', stripe_whsec: 'whsec_test12345678', public_url: 'https://shop.example', escrow: { provider: 'escrow.com', key: 'esc-key' }, net_days: 14, deadline_days: 14,
    peppol: '0088:4000001000005', address: { street: 'Main St 1', city: 'Berlin', zip: '10115' }, contact: { name: 'Sales', phone: '+49 30 1234567', email: 'sales@shop.example' } });
  ok(st.stripe_whsec === true && st.escrow.key === true && /^https:\/\/shop\.example\/hooks\/market\/[0-9a-f]{32}\/stripe$/.test(st.hook_urls?.stripe) && !JSON.stringify(st).includes('whsec_test') && readFileSync(S.D.path, 'utf8').includes('whsec_test'),
    'pay settings: secrets kept in deals.json, shown as true; the webhook URL on the public address', JSON.stringify(st));
  const hk = S.D.addWebhook({ url: `http://127.0.0.1:${acct.address().port}/hook`, events: S_.EVENTS });
  ok(/^[0-9a-f]{48}$/.test(hk.secret) && !JSON.stringify(S.D.webhooks()).includes(hk.secret) && checkOf(() => S.D.addWebhook({ url: 'http://example.com/x', events: ['invoice.paid'] })) === 'body', 'a webhook: its secret once; http only on this computer');
  const mode = (await import('node:fs')).statSync(S.D.path).mode & 0o777;
  ok(mode === 0o600, `deals.json 0600 (${mode.toString(8)})`);

  // ---- 1. goods, prepay, paid by the Stripe webhook
  const o1 = await B.D.order({ to: seller.did, lines: [{ entry: 'coffee', qty: 2, title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7 }], settle: 'prepay', buyer: { name: 'Bob', address: { street: 'Main St 1', city: 'Berlin', zip: '10115' }, vat_id: 'DE136695976', peppol: '9930:DE999999999' } });
  ok(o1.state === 'draft_order' && o1.total_gross === '3780' && lineOf(B, o1.id, /^Order: 2 × Coffee, roasted, 1 kg · 37\.80/), 'the buyer\'s draft: lines, total 37.80, not sent', JSON.stringify(B.lines));
  await B.D.confirm(o1.id);
  ok(await failure(() => B.D.confirm(o1.id)) === 'market_state', 'confirmed once');
  await flow(S, B);
  const sv1 = S.D.view(o1.id), bv1 = B.D.view(o1.id), iv1 = bv1.invoice_doc;
  ok(sv1.state === 'invoiced' && bv1.state === 'invoiced' && iv1?.id === 'INV-000001' && iv1.total_gross === '3780' && iv1.vat.length === 1 && iv1.vat[0].rate === 7 && iv1.vat[0].base === '3533' && iv1.vat[0].amount === '247', 'the sidecar answered the invoice from the catalog: INV-000001, 37.80, VAT 7 % 2.47', JSON.stringify([sv1.state, bv1.state, iv1]));
  ok(JSON.stringify(iv1.pay.map((p) => p.method)) === '["monero","stripe","coin","transfer"]' && iv1.pay[1].url === `https://buy.stripe.com/test_abc123?client_reference_id=${iv1.nonce}` && iv1.pay[0].amount === '252000000000' && iv1.invoice?.body.typ === 'invoice' && iv1.invoice.body.addr === MON.subaddress,
    'its pay: Monero (0.252 XMR at 150.00 € each, a §6.3 invoice for the keeper\'s subaddress), the Stripe link with the nonce, the coin, the bank', JSON.stringify(iv1.pay));
  ok(iv1.terms === 'Payable before delivery' && iv1.due === now + 7 * DAY && iv1.buyer.address.city === 'Berlin', 'terms, due in 7 days, the buyer\'s address from the order');
  // Unpaid (a transfer's means): the real invoice against the schematron, where it was set up.
  const f1 = await peppolFatal(S.D.ubl('INV-000001'));
  if (f1 === null) console.log('SKIP the Peppol schematron on a real invoice: set SIGELO_PEPPOL_DIR');
  else ok(f1.length === 0, 'Peppol BIS 3.0 schematron, offline: the flow\'s real invoice (both Peppol IDs, the buyer\'s from its order) has no fatal finding', f1.join(' '));
  const ev1 = fill(STRIPE.event_completed, 'nonce', iv1.nonce), raw1 = JSON.stringify(ev1);
  ok((await S.D.stripeHook(raw1, S_.stripeSign(raw1, 'whsec_other12345', now))).status === 400 && stateOf(S, o1.id) === 'invoiced', 'a webhook signed with another secret: 400, nothing paid');
  const short = JSON.stringify(fill({ ...ev1, data: { object: { ...ev1.data.object, amount_total: 100 } } }, 'nonce', iv1.nonce));
  ok((await S.D.stripeHook(short, S_.stripeSign(short, 'whsec_test12345678', now))).handled === false, 'a session that paid less than the gross: not this invoice\'s payment');
  // The check is never skipped: another currency (the same number), or no amount at all, does not pay it either.
  const usd = JSON.stringify(fill({ ...ev1, data: { object: { ...ev1.data.object, currency: 'usd' } } }, 'nonce', iv1.nonce)), noAmt = fill({ ...ev1 }, 'nonce', iv1.nonce);
  delete noAmt.data.object.amount_total;
  const noAmtRaw = JSON.stringify(noAmt);
  ok((await S.D.stripeHook(usd, S_.stripeSign(usd, 'whsec_test12345678', now))).handled === false && (await S.D.stripeHook(noAmtRaw, S_.stripeSign(noAmtRaw, 'whsec_test12345678', now))).handled === false && stateOf(S, o1.id) === 'invoiced',
    'a session in another currency, or one without amount_total: not this invoice\'s payment (still invoiced)');
  const h1 = await S.D.stripeHook(raw1, S_.stripeSign(raw1, 'whsec_test12345678', now));
  await flow(S, B);
  ok(h1.handled && stateOf(S, o1.id) === 'paid' && stateOf(B, o1.id) === 'paid' && B.D.view(o1.id).paid.receipt.body.ref === 'cs_test_a1fixtureSession0001', 'the Stripe webhook (checkout.session.completed, its nonce) paid it; the buyer holds the seller\'s signed receipt', JSON.stringify(h1));
  await S.D.ship(o1.id, { carrier: 'DHL', tracking: '00340434161094042557' });
  await flow(S, B);
  ok(stateOf(B, o1.id) === 'shipped' && lineOf(B, o1.id, /^Shipped · DHL 00340434161094042557$/), 'shipped: the carrier and tracking at the buyer');
  await B.D.received(o1.id);
  await flow(S, B);
  ok(stateOf(B, o1.id) === 'done' && stateOf(S, o1.id) === 'done' && JSON.stringify(S.D.view(o1.id).history.map((h) => h.state)) === '["ordered","invoiced","paid","shipped","delivered","done"]', 'received: done at both; the goods chain walked', JSON.stringify(S.D.view(o1.id).history));
  const xml1 = S.D.ubl('INV-000001');
  ok(xml1.includes('<cbc:ID>INV-000001</cbc:ID>') && tag(xml1, 'PayableAmount')[0] === '37.80' && B.D.ubl(iv1.nonce).replace(/<cbc:EndpointID schemeID="0088">[^<]*<\/cbc:EndpointID>/, '') === xml1.replace(/<cbc:EndpointID schemeID="0088">[^<]*<\/cbc:EndpointID>/, ''), 'UBL of a real invoice, by its number (seller) or nonce (buyer)');
  ok(iv1.buyer.peppol === '9930:DE999999999' && /<cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="9930">DE999999999</.test(xml1) && /<cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0088">4000001000005</.test(xml1)
    && /<cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="9930">DE999999999</.test(B.D.ubl(iv1.nonce)), 'the buyer\'s Peppol ID: its order → the invoice → UBL BT-49 (both sides); the seller\'s from its settings, BT-34', xml1.slice(0, 300));
  ok(await failure(() => B.D.order({ to: seller.did, lines: [{ entry: 'coffee', qty: 1 }], buyer: { peppol: 'DE999999999' } })) === 'market_order', 'an order with a Peppol ID not "<scheme>:<id>": market_order');

  // ---- 2. goods paid by the 30 s Stripe poll (no public URL: no webhook)
  S.D.setSettings({ public_url: null });
  const o2 = await B.D.order({ to: seller.did, lines: [{ entry: 'coffee', qty: 1 }], settle: 'prepay' });
  await B.D.confirm(o2.id); await flow(S, B);
  const iv2 = S.D.view(o2.id).invoice_doc;
  const fx = fill(STRIPE, 'nonce', iv2.nonce);
  stripe.sessions = S_.stubStripe({ sessions: fx.sessions.map((x) => ({ ...x, created: now })) }).sessions;
  await S.D.tick();
  ok(stateOf(S, o2.id) === 'paid', 'the poll found the session with its nonce, paid; an unpaid session of another nonce ignored');
  now += 10; await S.D.tick();
  await flow(S, B);
  ok(stateOf(B, o2.id) === 'paid' && S.D.view(o2.id).paid.ref === 'cs_test_a1fixtureSession0003', 'the buyer told; the session id is the reference');

  // ---- 3. a 1 MB file, prepay, paid by Monero with a tx proof, released over the file lane
  const o3 = await B.D.order({ to: seller.did, lines: [{ entry: 'guide', qty: 1, title: 'Brewing guide', gross: '999', vat_rate: 19 }], settle: 'prepay' });
  await B.D.confirm(o3.id); await flow(S, B);
  const b3 = B.D.view(o3.id);
  ok(b3.state === 'draft' && b3.ag?.body.deliverable.sha256 === dg.sha256 && b3.ag.body.deliverable.size === 1 << 20 && !b3.ag.sigs.buyer && stateOf(S, o3.id) === 'draft' && lineOf(B, o3.id, /^Agreement: Brewing guide · 9\.99 EUR$/), 'a file: the seller\'s agreement first (signed by the seller), the buyer\'s to sign', JSON.stringify(b3.ag?.body));
  ok(await failure(() => S.D.sign(o3.id)) === 'market_state', 'the seller does not sign twice');
  await B.D.sign(o3.id); await flow(S, B);
  const iv3 = B.D.view(o3.id).invoice_doc;
  ok(stateOf(S, o3.id) === 'invoiced' && stateOf(B, o3.id) === 'invoiced' && lineOf(S, o3.id, /^Signed by both$/) && iv3.agreement === b3.agreement && iv3.pay[0].amount === '66600000000', 'Signed by both → invoiced; the invoice names the agreement; 0.0666 XMR', JSON.stringify(iv3));
  ok(await failure(() => B.D.claim(iv3.nonce, { method: 'bitcoin', ref: 'x' })) === 'body', 'a claim by an unknown method: refused');
  await B.D.claim(iv3.nonce, { method: 'monero', ref: MON.txid, proof: 'OutProofV2-wrong' });
  await flow(S, B);
  ok(stateOf(S, o3.id) === 'invoiced', 'a tx proof that does not check: not paid');
  await B.D.claim(iv3.nonce, { method: 'monero', ref: MON.txid, proof: MON.tx_proof });
  await flow(S, B); await flow(S, B);
  const f3 = B.D.view(o3.id);
  ok(stateOf(S, o3.id) === 'done' && f3.state === 'done' && f3.delivered?.sha256 === dg.sha256 && readFileSync(f3.delivered.path).equals(Buffer.from(file1)) && lineOf(B, o3.id, /^File received, matches the agreement$/),
    'check_tx_proof good, 0.0666 XMR: paid → released (1 MB over the file lane) → delivered (SHA-256 matches) → done', JSON.stringify({ s: S.D.view(o3.id).history, b: f3.history }));
  ok(JSON.stringify(f3.history.map((h) => h.state)) === '["draft_order","ordered","draft","signed","invoiced","paid","released","delivered","done"]', 'the buyer\'s chain: prepay as §7', JSON.stringify(f3.history.map((h) => h.state)));

  // ---- 4. the file sent ahead, sealed; Mark paid (a transfer) releases its key
  S.D.setSettings({ ahead: true });
  const o4 = await B.D.order({ to: seller.did, lines: [{ entry: 'guide', qty: 1 }], settle: 'prepay' });
  await B.D.confirm(o4.id); await flow(S, B); await B.D.sign(o4.id); await flow(S, B);
  ok(S.D.view(o4.id).release?.mode === 'key' && lineOf(S, o4.id, /^Sent ahead, sealed: guide\.pdf$/) && stateOf(B, o4.id) === 'invoiced', 'at signing: the file went ahead sealed');
  ok(await failure(() => S.D.paid('INV-000004', { method: 'transfer', ref: '' })) === 'body', 'Mark paid without a reference: refused');
  await S.D.paid('INV-000004', { method: 'transfer', ref: 'SEPA E2E 4711' });
  await flow(S, B); await flow(S, B);
  const f4 = B.D.view(o4.id);
  ok(f4.state === 'done' && f4.release.mode === 'key' && f4.release.key === undefined && readFileSync(f4.delivered.path).equals(Buffer.from(file1)) && f4.delivered.path.endsWith('guide.pdf') && existsSync(`${f4.delivered.path}.sealed`) && stateOf(S, o4.id) === 'done',
    'Mark paid → the key released → the sealed file opened, matches → done (the key not shown in the view)', JSON.stringify(f4));
  S.D.setSettings({ ahead: false });

  // ---- 5. missed: paid, nothing released by the deadline (the file is gone at the seller): the buyer's fact
  const o5 = await B.D.order({ to: seller.did, lines: [{ entry: 'guide', qty: 1 }], settle: 'prepay' });
  await B.D.confirm(o5.id); await flow(S, B); await B.D.sign(o5.id); await flow(S, B);
  rmSync(join(S.m.paths.assets, dg.sha256));
  await S.D.paid(B.D.view(o5.id).invoice_doc.id, { method: 'transfer', ref: 'SEPA E2E 4712' });
  await flow(S, B);
  ok(stateOf(S, o5.id) === 'paid' && lineOf(S, o5.id, /^Release failed: the file is not on this device$/) && stateOf(B, o5.id) === 'paid', 'paid, the release failed at the seller');
  await B.D.tick();
  ok(stateOf(B, o5.id) === 'paid', 'before the deadline: nothing');
  now = B.D.view(o5.id).deadline + 60;
  await B.D.tick(); await flow(S, B);
  const b5 = B.D.view(o5.id), s5 = S.D.view(o5.id);
  ok(b5.state === 'missed' && s5.state === 'missed' && lineOf(B, o5.id, /^Not delivered by the deadline · recorded$/) && b5.fact?.body.kind === 'missed' && A.checkFact(b5.fact, buyer.did, now).agreement === b5.agreement
    && A.checkReceipt(b5.fact.body.proof, seller.did, now).ref === 'SEPA E2E 4712' && canonicalize(s5.fact) === canonicalize(b5.fact), 'past the deadline: missed; the buyer\'s signed fact carries the seller\'s own receipt; the seller has it too', JSON.stringify(b5.fact?.body));
  S.m.putAsset(file1, 'application/pdf', { digital: true });

  // ---- 6. invoice_net: released at signing, invoiced once delivered, due in 14 days, Mark paid; then overdue
  const o6 = await B.D.order({ to: seller.did, lines: [{ entry: 'guide', qty: 1 }], settle: 'invoice_net' });
  await B.D.confirm(o6.id); await flow(S, B); await B.D.sign(o6.id); await flow(S, B); await flow(S, B);
  const iv6 = B.D.view(o6.id).invoice_doc;
  ok(stateOf(B, o6.id) === 'invoiced' && stateOf(S, o6.id) === 'invoiced' && iv6?.terms === 'Net within 14 days' && iv6.due === S.D.view(o6.id).invoice_doc.iat + 14 * DAY && JSON.stringify(iv6.pay.map((p) => p.method)) === '["monero","stripe","coin","transfer"]'
    && S.D.view(o6.id).history.map((h) => h.state).join() === 'draft,signed,released,delivered,invoiced', 'invoice_net: signed → released → delivered → invoiced, due 14 days on, Net within 14 days', JSON.stringify([S.D.view(o6.id).history, iv6?.terms]));
  ok(/<cbc:DueDate>/.test(S.D.ubl(iv6.id)) && tag(S.D.ubl(iv6.id), 'DueDate')[0] === new Date(iv6.due * 1000).toISOString().slice(0, 10), 'UBL: its due date');
  await S.D.paid(iv6.id, { method: 'transfer', ref: 'SEPA E2E 4713' }); await flow(S, B);
  ok(stateOf(S, o6.id) === 'done' && stateOf(B, o6.id) === 'done', 'Mark paid: done at both');
  const o6b = await B.D.order({ to: seller.did, lines: [{ entry: 'coffee', qty: 1 }], settle: 'invoice_net' });
  await B.D.confirm(o6b.id); await flow(S, B);
  await S.D.ship(o6b.id, { carrier: 'UPS' }); await flow(S, B); await B.D.received(o6b.id); await flow(S, B);
  const iv6b = S.D.view(o6b.id).invoice_doc;
  ok(stateOf(B, o6b.id) === 'invoiced' && iv6b.due > now, 'goods on terms: shipped → delivered → invoiced');
  now = iv6b.due + 15 * DAY; await S.D.tick();
  const o6c = await B.D.order({ to: seller.did, lines: [{ entry: 'coffee', qty: 1 }], settle: 'invoice_net' });
  await B.D.confirm(o6c.id); await flow(S, B);
  ok(S.D.view(o6b.id).overdue === true && stateOf(B, o6c.id) === 'refused' && lineOf(B, o6c.id, /^Refused: Pay first here: an earlier invoice is overdue\.$/), '14 days past due: that DID pays first now (a local mark)');

  // ---- 7. escrow: the provider's transaction, funded (poll), released, delivered, disbursed (webhook) → done
  const o7 = await B.D.order({ to: seller.did, lines: [{ entry: 'guide', qty: 1 }], settle: 'escrow' });
  await B.D.confirm(o7.id); await flow(S, B); await B.D.sign(o7.id); await flow(S, B);
  const s7 = S.D.view(o7.id), iv7 = B.D.view(o7.id).invoice_doc;
  ok(s7.state === 'signed' && s7.escrow?.tx === '33171' && iv7?.pay.length === 1 && iv7.pay[0].method === 'escrow' && iv7.pay[0].url === 'https://www.escrow.com/transaction/33171' && s7.ag.body.settle.provider === 'escrow.com', 'escrow: the sidecar opened the transaction; the invoice names provider, tx and its page', JSON.stringify(iv7?.pay));
  esc.set('33171', 'payment_received');
  now += 61; await S.D.tick(); await flow(S, B); await flow(S, B);
  ok(['delivered', 'done'].includes(stateOf(B, o7.id)) && stateOf(S, o7.id) === 'delivered' && S.D.view(o7.id).history.map((h) => h.state).join() === 'draft,signed,funded,released,delivered', 'the 60 s poll: funded → released → delivered', JSON.stringify(S.D.view(o7.id).history));
  const evd = JSON.stringify(fill(ESC.events.disbursed, 'tx', '33171'));
  const early = await S.D.escrowHook(evd); await flow(S, B);
  ok(early.handled === false && stateOf(S, o7.id) === 'delivered', 'the webhook says disbursed, the provider not yet: nothing moves (the hook is unsigned, the provider is asked)', JSON.stringify(early));
  esc.set('33171', 'payment_disbursed');
  const hd = await S.D.escrowHook(evd); await flow(S, B);
  ok(hd.handled && stateOf(S, o7.id) === 'done' && stateOf(B, o7.id) === 'done', 'the provider\'s webhook payment_disbursed: done at both');

  // ---- 8. on_delivery: cod, shipped, received, paid when the carrier remits
  const o8 = await B.D.order({ to: seller.did, lines: [{ entry: 'coffee', qty: 3 }], settle: 'on_delivery' });
  await B.D.confirm(o8.id); await flow(S, B);
  const iv8 = B.D.view(o8.id).invoice_doc;
  ok(iv8.pay.length === 1 && iv8.pay[0].method === 'cod' && iv8.terms === 'Payable on delivery' && iv8.due === null && /<cbc:PaymentMeansCode name="Cash on delivery">10</.test(S.D.ubl(iv8.id)), 'on_delivery: cod, "Payable on delivery", UNCL4461 10');
  await S.D.ship(o8.id, { carrier: 'DHL', tracking: 'JJD000390007' }); await flow(S, B); await B.D.received(o8.id); await flow(S, B);
  await S.D.paid(iv8.id, { method: 'cod', ref: 'DHL remittance 2291' }); await flow(S, B);
  ok(stateOf(S, o8.id) === 'done' && stateOf(B, o8.id) === 'done' && S.D.view(o8.id).history.map((h) => h.state).join() === 'ordered,invoiced,shipped,delivered,paid,done', 'shipped → delivered → paid (the remittance) → done');

  // ---- 9. a service: result delivered by hand, accepted (signed); another done by 7 days of silence
  const o9 = await B.D.order({ to: seller.did, lines: [{ entry: 'setup', qty: 1 }], settle: 'prepay' });
  await B.D.confirm(o9.id); await flow(S, B);
  ok(B.D.view(o9.id).ag?.body.deliverable.kind === 'result', 'a task: the deliverable is a result');
  await B.D.sign(o9.id); await flow(S, B);
  await S.D.paid(B.D.view(o9.id).invoice_doc.id, { method: 'stripe', ref: 'cs_manual' }); await flow(S, B);
  ok(stateOf(S, o9.id) === 'paid', 'paid: a service waits for its result');
  const result = new TextEncoder().encode('Grinder set to 14 clicks; burrs cleaned.');
  await S.D.deliver(o9.id, { bytes: result, name: 'report.txt' }); await flow(S, B); await flow(S, B);
  ok(stateOf(B, o9.id) === 'delivered' && stateOf(S, o9.id) === 'delivered' && lineOf(B, o9.id, /^Result received$/), 'the result delivered (its SHA-256 filled at delivery)');
  await B.D.accept(o9.id); await flow(S, B);
  ok(stateOf(B, o9.id) === 'done' && stateOf(S, o9.id) === 'done' && S.D.view(o9.id).accepted?.body.v === 'sigelo-accepted/0', 'accepted by the buyer\'s signature: done');
  const o9b = await B.D.order({ to: seller.did, lines: [{ entry: 'setup', qty: 1 }], settle: 'prepay' });
  await B.D.confirm(o9b.id); await flow(S, B); await B.D.sign(o9b.id); await flow(S, B);
  await S.D.paid(B.D.view(o9b.id).invoice_doc.id, { method: 'stripe', ref: 'cs_manual2' }); await flow(S, B);
  await S.D.deliver(o9b.id, { bytes: result, name: 'report.txt' }); await flow(S, B); await flow(S, B);
  now += 7 * DAY + 60; await S.D.tick(); await B.D.tick();
  ok(stateOf(S, o9b.id) === 'done' && stateOf(B, o9b.id) === 'done' && S.D.view(o9b.id).silent === true, 'no answer 7 days after delivery: done');

  // ---- 10. expired: an invoice unpaid at the deadline
  const o10 = await B.D.order({ to: seller.did, lines: [{ entry: 'coffee', qty: 1 }], settle: 'prepay' });
  await B.D.confirm(o10.id); await flow(S, B);
  now = S.D.view(o10.id).deadline + 60; await S.D.tick(); await B.D.tick();
  ok(stateOf(S, o10.id) === 'expired' && stateOf(B, o10.id) === 'expired' && lineOf(B, o10.id, /^Expired: not paid by the deadline$/), 'unpaid at the deadline: expired at both');

  // ---- 11. an hour block (rental.mjs over this engine, market-facts.mjs its factsSource): 2 hours paid and linked; at
  // their end the engine issues the next invoice on the same order, the buyer pays it, the next block links
  S.m.addEntry({ id: 'pairing', kind: 'offer', cat: '81111500', title: 'Pairing session', gross: '9000', vat_rate: 19, unit: 'hour', settle: ['prepay'], access: 'specialist' });
  const RL = await import('./rental.mjs'), MF = await import('./market-facts.mjs');
  const spec = agent('specialist'), sBase = join(dir, 'roastery.local'), links = [];
  writeFileSync(`${sBase}.rental.json`, JSON.stringify({ v: RL.FILE_V, specialists: { pairing: spec.did }, runs: {}, allowed: {} }));
  const LK = { link: async (o) => { links.push({ a: o.a, b: o.b, purpose: o.purpose, until: o.until }); return { id: `L${links.length}` }; }, unlink: async (o) => { links.push({ unlink: o.id }); return { id: o.id }; }, allow: () => ({}) };
  const RS = RL.makeRental({ carrier: S.c, file: join(dir, 'roastery.links.json'), link: LK, market: S.m, base: sBase, facts: MF.makeFacts({ carrier: S.c, source: S.D.factsSource }) });
  const o11 = await B.D.order({ to: seller.did, lines: [{ entry: 'pairing', qty: 2 }], settle: 'prepay' });
  await B.D.confirm(o11.id); await flow(S, B); await B.D.sign(o11.id); await flow(S, B);
  await S.D.paid(B.D.view(o11.id).invoice_doc.id, { method: 'transfer', ref: 'SEPA E2E 4720' }); await flow(S, B);
  const ag11 = S.D.view(o11.id).agreement, paid0 = S.D.view(o11.id).paid.at;
  let rr = await RS.round();
  ok(rr.linked.length === 1 && links.at(-1).a === spec.did && links.at(-1).b === buyer.did && links.at(-1).purpose === `pairing ${ag11}` && links.at(-1).until === paid0 + 7200, 'an hour entry paid for 2 hours: the specialist linked to the buyer until they end', JSON.stringify([rr, links.at(-1)]));
  now = paid0 + 7200 + 1;
  rr = await RS.round(); await flow(S, B);
  const nx = B.D.view(o11.id).invoice_doc;
  ok(rr.ended.length === 1 && rr.issued.length === 1 && rr.issued[0].block === 1 && nx.id === rr.issued[0].invoice && nx.id !== B.D.invoices().invoices.find((i) => i.order === o11.id)?.id && nx.agreement === ag11 && nx.total_gross === '18000' && nx.lines[0].qty === 2 && nx.status === 'issued',
    'the block ends: unlinked; the engine issued the next invoice (2 hours, 180.00) on the same order; the buyer has it', JSON.stringify([rr, nx?.id, nx?.total_gross]));
  ok((await RS.round()).issued.length === 0 && stateOf(S, o11.id) === 'done', 'unpaid: asked once; the order done by its link (block 0 ran)');
  await S.D.paid(nx.id, { method: 'transfer', ref: 'SEPA E2E 4721' }); await flow(S, B);
  rr = await RS.round();
  ok(rr.linked.length === 1 && links.at(-1).until === now + 7200 && B.D.view(o11.id).invoice_doc.status === 'paid' && B.D.invoices().invoices.filter((i) => i.order === o11.id && i.status === 'paid').length === 2,
    'paid: the next block links from its payment; both invoices paid at the buyer (its receipt names the block\'s invoice)', JSON.stringify([rr, links.at(-1)]));

  // ---- the local API's lists (?since=), and the accounting webhooks
  const all = S.D.invoices(), part = S.D.invoices({ since: all.invoices.at(-2).seq });
  ok(all.invoices.length >= 10 && part.invoices.length === 1 && part.invoices[0].id === all.invoices.at(-1).id && S.D.agreements().agreements.every((a) => a.body && a.hash) && S.D.orders({ since: all.seq }).orders.length === 0, 'GET …?since=n: only what changed after n');
  await S.D.tick();
  const parsed = hooked.map((h) => ({ ...JSON.parse(h.raw), sig: h.sig, raw: h.raw }));
  const types = new Set(parsed.map((p) => p.type));
  ok(S_.EVENTS.filter((e) => e !== 'credit_note.issued').every((e) => types.has(e)), 'the accounting webhook got invoice.issued, invoice.paid, agreement.signed, delivery.done, delivery.missed (credit_note.issued: test-sale.mjs)', JSON.stringify([...types]));
  ok(parsed.every((p) => { const [t, v1] = p.sig.split(',').map((x) => x.split('=')[1]); return v1 === createHmac('sha256', hk.secret).update(`${t}.${p.raw}`).digest('hex'); }), 'each signed: Sigelo-Signature t, v1 = HMAC-SHA256(secret, "t.body")');
  ok(parsed.find((p) => p.type === 'invoice.paid' && p.data.id === 'INV-000001')?.data.paid.method === 'stripe', 'invoice.paid carries the invoice and how it was paid');
  ok(B.D.orders().orders.every((o) => o.peer === seller.did) && !JSON.stringify(B.D.orders()).includes('esc-key'), 'the buyer\'s lists: its own; no seller secret anywhere on its side');
  // The trust score's reader (market-facts.mjs makeFacts({ source })): agreements, invoices, facts keyed by SHA-256 of their JCS.
  const fs_ = S.D.factsSource(), fb = B.D.factsSource();
  ok(Object.entries(fs_.agreements).every(([h, a]) => h === A.hashOf(a.body) && a.sigs.seller && typeof a.status === 'string') && Object.values(fs_.agreements).some((a) => a.status === 'done' && a.bundles.buyer)
    && Object.values(fs_.agreements).some((a) => a.status === 'missed') && Object.keys(fb.facts).length === 1 && Object.values(fb.facts)[0].body.kind === 'missed'
    && Object.values(fs_.invoices).some((i) => i.status === 'paid' && i.seller === seller.did && i.buyer === buyer.did && i.lines[0].qty >= 1), 'factsSource: agreements, invoices and the missed fact keyed by their hash');
  await S.c.stop?.(); await B.c.stop?.();
} finally {
  acct.close();
  await relay.close?.();
  rmSync(dir, { recursive: true, force: true });
}
report();
console.log(`ALL PASS (${count})`);
process.exit(0);
