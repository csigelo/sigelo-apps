// SPDX-License-Identifier: AGPL-3.0-only
// The market's invoices (design/market.md §2 "Invoice", §6; apps/agent/MARKET.md "Orders and invoices"): pure code, no I/O.
// Prices are gross (tax in), strings of cents; the VAT inside them is split out per rate here and nowhere else, so a page
// never computes a net price. The Peppol BIS Billing 3.0 export (ublOf) is a UBL 2.1 Invoice with the EN 16931 terms the
// design names: BT-9 the due date, BT-20 the payment terms, each payment method a UNCL4461 code.
//
//   { v: "sigelo-invoice/0", id: "INV-000001", order, nonce (32 hex: Stripe's client_reference_id, the UBL PaymentID),
//     iat, currency, invoice: <SPEC §6.3 {body, sig}> | null (the Monero leg), agreement: <sha256 hex> | null,
//     lines: [{ entry, title, cat, unit, qty, gross (a unit, cents), vat_rate, total (cents) }], total_gross,
//     vat: [{ rate, base, amount }], seller: { name, country, vat_id?, currency, address?, contact? },
//     buyer: { name, address?, vat_id?, country?, peppol? }   address: { street?, city?, zip?, country? } or one line (older orders),
//     pay: [{ method: "monero", addr, amount (atomic) } | { method: "stripe", url } | { method: "coin", chain, addr }
//           | { method: "cod" } | { method: "escrow", provider, tx, url } | { method: "transfer", iban, bic? }],
//     due (unix seconds) | null, terms, note?, rate? }
//   rate (a Monero leg's quote, design/video-sale.md §3): { cents (the price of 1 XMR in the invoice's currency, cents), source
//     ("seller": typed by the seller; "kraken": read from Kraken's public price), at (when it was read or typed), exp (the
//     quote's end: iat + 15 minutes, the §6.3 invoice's exp) }; after exp the buyer asks a new price (settle.mjs requote).
//
// The VAT of one rate: base = round(gross / (1 + rate)), amount = round(base × rate), both in cents; where base + amount is a
// cent off the gross, UBL carries it as PayableRoundingAmount (BT-114), the JSON leaves it to the reader (total_gross wins).
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import { fail } from './kdf.mjs';

export const INVOICE_V = 'sigelo-invoice/0';
export const METHODS = ['monero', 'stripe', 'coin', 'cod', 'escrow', 'transfer'];
export const QTY_MAX = 10000, LINES_MAX = 50;
// The IBAN countries inside SEPA (the transfer's UNCL4461 code: 58 inside, 30 outside).
const SEPA = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'IS', 'LI', 'NO', 'CH', 'GB', 'MC', 'SM', 'AD', 'VA', 'GI']);
// UN/ECE Recommendation 20 unit codes for the catalog's units.
export const UNIT_CODE = { piece: 'H87', kg: 'KGM', hour: 'HUR', task: 'E48', month: 'MON' };
const CENTS = /^(0|[1-9][0-9]{0,13})$/;
/** A Peppol participant ID as an EndpointID (BT-34, BT-49): "<EAS scheme>:<id>", e.g. 0088:4000001000005. */
export const PEPPOL = /^([0-9]{4}|[A-Z]{2}):([^\s<>&]{1,100})$/;
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x, max) => typeof x === 'string' && x !== '' && x.length <= max && !/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(x);

/** A catalog vat_rate (0, 19, "25.5") → tenths of a percent (0, 190, 255); anything else throws market_invoice. */
export function tenths(rate) {
  const t = typeof rate === 'number' ? String(rate) : rate;
  if (typeof t !== 'string' || !/^(0|[1-9][0-9]?)(\.[0-9])?$/.test(t)) fail('market_invoice', `vat_rate: a percent with one decimal at most, not ${JSON.stringify(rate)}`);
  const [w, f = '0'] = t.split('.');
  return Number(w) * 10 + Number(f);
}
const rateOut = (r10) => (r10 % 10 === 0 ? r10 / 10 : `${Math.floor(r10 / 10)}.${r10 % 10}`);
/** a / b rounded half up, for non-negative BigInts. */
const div = (a, b) => (2n * a + b) / (2n * b);
/** Cents "1890" → "18.90" (UBL amounts: a point, two decimals). */
export const amountOf = (c) => { const s = String(c).padStart(3, '0'); return `${s.slice(0, -2)}.${s.slice(-2)}`; };

/**
 * The lines of an order priced from the seller's own catalog: each { entry, qty } names an offer with a price; qty a whole
 * number 1 to QTY_MAX. → [{ entry, title, cat, unit, qty, gross, vat_rate, total }] (cents as strings).
 */
export function priceLines(catalog, lines) {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > LINES_MAX) fail('market_order', `lines: 1 to ${LINES_MAX} lines`);
  const seen = new Set();
  return lines.map((l) => {
    if (!isObj(l) || typeof l.entry !== 'string' || !Number.isSafeInteger(l.qty) || l.qty < 1 || l.qty > QTY_MAX) fail('market_order', `a line: { entry, qty 1 to ${QTY_MAX} }`);
    if (seen.has(l.entry)) fail('market_order', `entry ${l.entry} twice: one line each`);
    seen.add(l.entry);
    const e = catalog?.entries?.find((x) => x.id === l.entry);
    if (!e || e.kind !== 'offer' || typeof e.gross !== 'string') fail('market_entry_unknown', `no offer ${l.entry} in this catalog`);
    tenths(e.vat_rate ?? 0);
    return { entry: e.id, title: e.title, cat: e.cat, unit: e.unit, qty: l.qty, gross: e.gross, vat_rate: e.vat_rate ?? 0, total: String(BigInt(e.gross) * BigInt(l.qty)) };
  });
}

/**
 * The VAT inside gross lines, per rate: → { vat: [{ rate, base, amount }], nets: [line net cents, in order], total, rounding }.
 * Each line's net is round(total / (1 + rate)); the last line of a rate takes what is left of the rate's base, so the
 * lines' nets add up to it exactly (EN 16931 BR-CO-10, BR-S-08).
 */
export function vatSplit(lines) {
  const groups = new Map();
  lines.forEach((l, i) => { const r = tenths(l.vat_rate), g = groups.get(r) ?? { gross: 0n, idx: [] }; g.gross += BigInt(l.total); g.idx.push(i); groups.set(r, g); });
  const nets = lines.map(() => 0n), vat = [];
  let total = 0n, rounding = 0n;
  for (const [r, g] of [...groups].sort((a, b) => b[0] - a[0])) {
    const base = div(g.gross * 1000n, 1000n + BigInt(r)), amount = div(base * BigInt(r), 1000n);
    let left = base;
    g.idx.forEach((i, k) => {
      if (k === g.idx.length - 1) { nets[i] = left; return; }
      nets[i] = div(BigInt(lines[i].total) * 1000n, 1000n + BigInt(r));
      left -= nets[i];
    });
    total += g.gross;
    rounding += g.gross - base - amount;
    vat.push({ rate: rateOut(r), base: String(base), amount: String(amount) });
  }
  return { vat, nets: nets.map(String), total: String(total), rounding: String(rounding) };
}

const methodOk = (p) => {
  if (!isObj(p) || !METHODS.includes(p.method)) return false;
  const keys = Object.keys(p).sort().join();
  switch (p.method) {
    case 'monero': return keys === 'addr,amount,method' && /^[1-9A-HJ-NP-Za-km-z]{95,106}$/.test(p.addr) && /^[1-9][0-9]{0,19}$/.test(p.amount);
    case 'stripe': return keys === 'method,url' && /^https:\/\/buy\.stripe\.com\/[^\s?]{1,200}(\?\S{1,200}&|\?)client_reference_id=[0-9a-f]{32}$/.test(p.url);
    case 'coin': return keys === 'addr,chain,method' && /^[a-z0-9-]{2,20}$/.test(p.chain) && /^[A-Za-z0-9:]{20,120}$/.test(p.addr);
    case 'cod': return keys === 'method';
    case 'escrow': return keys === 'method,provider,tx,url' && str(p.provider, 40) && str(p.tx, 120) && /^https:\/\/\S{1,300}$/.test(p.url);
    case 'transfer': return (keys === 'iban,method' || keys === 'bic,iban,method') && /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(p.iban) && (p.bic === undefined || /^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(p.bic));
  }
  return false;
};
const KEYS = ['v', 'id', 'order', 'nonce', 'iat', 'currency', 'invoice', 'agreement', 'lines', 'total_gross', 'vat', 'seller', 'buyer', 'pay', 'due', 'terms'];
export const RATE_SOURCES = ['seller', 'kraken'];
const rateOk = (r, iat) => isObj(r) && Object.keys(r).sort().join() === 'at,cents,exp,source' && /^[1-9][0-9]{0,12}$/.test(r.cents) && RATE_SOURCES.includes(r.source) && Number.isSafeInteger(r.at) && Number.isSafeInteger(r.exp) && r.exp > iat;

/** A received invoice checked whole (shape, sums): → it, or throws market_invoice. */
export function checkInvoice(x) {
  if (!isObj(x) || x.v !== INVOICE_V) fail('market_invoice', `not a ${INVOICE_V}`);
  const ks = Object.keys(x);
  if (!KEYS.every((k) => ks.includes(k)) || !ks.every((k) => KEYS.includes(k) || k === 'note' || k === 'rate')) fail('market_invoice', `want {${KEYS.join(', ')}, note?, rate?}`);
  if (!/^INV-[0-9]{6,9}$/.test(x.id) || !/^[0-9a-f]{16}$/.test(x.order) || !/^[0-9a-f]{32}$/.test(x.nonce) || !Number.isSafeInteger(x.iat) || !/^[A-Z]{3}$/.test(x.currency)) fail('market_invoice', 'id, order, nonce, iat or currency malformed');
  if (x.agreement !== null && !/^[0-9a-f]{64}$/.test(x.agreement)) fail('market_invoice', 'agreement: a SHA-256 or null');
  if (x.invoice !== null && !(isObj(x.invoice) && isObj(x.invoice.body) && typeof x.invoice.sig === 'string')) fail('market_invoice', 'invoice: a signed SPEC §6.3 invoice or null');
  if (!Array.isArray(x.lines) || x.lines.length === 0 || x.lines.length > LINES_MAX) fail('market_invoice', 'lines');
  for (const l of x.lines) {
    if (!isObj(l) || !str(l.entry, 40) || !str(l.title, 200) || !Number.isSafeInteger(l.qty) || l.qty < 1 || l.qty > QTY_MAX || !CENTS.test(l.gross) || !CENTS.test(l.total) || BigInt(l.gross) * BigInt(l.qty) !== BigInt(l.total)) fail('market_invoice', 'a line malformed');
    tenths(l.vat_rate);
  }
  const s = vatSplit(x.lines);
  const flat = (v) => (Array.isArray(v) ? JSON.stringify(v.map((r) => [String(r?.rate), r?.base, r?.amount])) : null);
  if (x.total_gross !== s.total || flat(x.vat) !== flat(s.vat) || !x.vat.every((r) => Object.keys(r).length === 3)) fail('market_invoice', 'the totals or the VAT do not add up');
  if (!isObj(x.seller) || !str(x.seller.name, 120) || !/^[A-Z]{2}$/.test(x.seller.country ?? '') || !isObj(x.buyer) || !str(x.buyer.name, 120) || (x.buyer.peppol !== undefined && !PEPPOL.test(x.buyer.peppol)) || (x.buyer.country !== undefined && !/^[A-Z]{2}$/.test(x.buyer.country))) fail('market_invoice', 'seller or buyer');
  const addrOk = (a) => a === undefined || str(a, 300) || (isObj(a) && Object.keys(a).every((k) => (k === 'country' ? /^[A-Z]{2}$/.test(a[k]) : ['street', 'city', 'zip'].includes(k) && str(a[k], 120))));
  if (!addrOk(x.seller.address) || !addrOk(x.buyer.address) || (x.seller.contact !== undefined && !(isObj(x.seller.contact) && Object.keys(x.seller.contact).every((k) => ['name', 'phone', 'email'].includes(k) && str(x.seller.contact[k], 120))))) fail('market_invoice', 'an address: a line or { street, city, zip }; contact: { name, phone, email }');
  if (!Array.isArray(x.pay) || x.pay.length === 0 || x.pay.length > METHODS.length || !x.pay.every(methodOk) || new Set(x.pay.map((p) => p.method)).size !== x.pay.length) fail('market_invoice', 'pay: one entry per method, each well formed');
  if (x.due !== null && !Number.isSafeInteger(x.due)) fail('market_invoice', 'due: unix seconds or null');
  if (!str(x.terms, 200) || (x.note !== undefined && !str(x.note, 500))) fail('market_invoice', 'terms or note');
  if (x.rate !== undefined && (!rateOk(x.rate, x.iat) || !x.pay.some((p) => p.method === 'monero'))) fail('market_invoice', 'rate: { cents, source, at, exp } beside a Monero leg');
  // The signed SPEC §6.3 invoice names what is paid: its address and amount are the Monero leg's, or the invoice is refused
  // (a leg that differs from what the seller's key signed is not the seller's).
  if (x.invoice !== null) {
    const b = x.invoice.body, mo = x.pay.find((p) => p.method === 'monero');
    if (!mo || b.method !== 'monero' || b.addr !== mo.addr || b.amount !== mo.amount) fail('market_invoice', 'invoice: the signed Monero invoice names another address or amount than the Monero leg');
  }
  return x;
}

/** A fresh nonce: 32 hex (Stripe's client_reference_id takes up to 200 letters, digits, - and _). */
export const newNonce = () => bytesToHex(randomBytes(16));

/**
 * An invoice built by the seller's side: lines priced (priceLines), pay methods given. due: unix seconds or null; terms,
 * note: words for people (the note carries the reason when no VAT is charged).
 */
export function buildInvoice({ id, order, nonce = newNonce(), iat, currency, lines, seller, buyer, pay, due = null, terms, note, agreement = null, invoice = null, rate }) {
  const s = vatSplit(lines);
  const inv = { v: INVOICE_V, id, order, nonce, iat, currency, invoice, agreement, lines, total_gross: s.total, vat: s.vat, seller, buyer, pay, due, terms, ...(note !== undefined && { note }), ...(rate !== undefined && { rate }) };
  return checkInvoice(inv);
}

export const CREDIT_V = 'sigelo-credit-note/0';
/**
 * The seller's credit note for a refund paid (EN 16931 type 381, the credit note): its own number (CN-000001, the seller's
 * sequence), the original invoice's reference (BT-25: its number and nonce), negative lines, one per VAT rate of the
 * original, the refund shared out by each rate's part of the original's gross (the last rate takes what is left), the VAT
 * inside each split out as on the original (a reverse-charge or 0 % original: 0, its note kept). cents: the gross refunded.
 *   { v: "sigelo-credit-note/0", id, order, of: { id, nonce }, iat, currency, lines: [{ entry, title, qty: 1, gross, vat_rate,
 *     total }] (negative cents), total_gross (negative), vat: [{ rate, base, amount }] (negative), seller, buyer, note, refund }
 */
export function buildCreditNote({ id, of, cents, iat, refund = null }) {
  if (!/^CN-[0-9]{6,9}$/.test(id) || !/^[1-9][0-9]{0,13}$/.test(String(cents)) || BigInt(cents) > BigInt(of.total_gross)) fail('market_invoice', 'a credit note: CN-…, at most the original\'s gross');
  const groups = new Map();
  for (const l of of.lines) groups.set(tenths(l.vat_rate), (groups.get(tenths(l.vat_rate)) ?? 0n) + BigInt(l.total));
  const total = BigInt(of.total_gross), want = BigInt(cents), rates = [...groups].sort((a, b) => b[0] - a[0]);
  let left = want;
  const parts = rates.map(([r, g], k) => { const c = k === rates.length - 1 ? left : div(want * g, total); left -= c; return [r, c]; }).filter(([, c]) => c > 0n);
  const title = of.lines.length === 1 ? of.lines[0].title : `order ${of.order}`;
  const lines = parts.map(([r, c]) => ({ entry: of.lines.find((l) => tenths(l.vat_rate) === r)?.entry ?? of.lines[0].entry, title: `Refund: ${title}`.slice(0, 200), qty: 1, gross: String(c), vat_rate: rateOut(r), total: String(c) }));
  const s = vatSplit(lines), neg = (x) => (x === '0' ? '0' : `-${x}`);
  return { v: CREDIT_V, id, order: of.order, of: { id: of.id, nonce: of.nonce }, iat, currency: of.currency,
    lines: lines.map((l) => ({ ...l, gross: neg(l.gross), total: neg(l.total) })), total_gross: neg(s.total), vat: s.vat.map((v) => ({ rate: v.rate, base: neg(v.base), amount: neg(v.amount) })),
    seller: of.seller, buyer: of.buyer, note: `Credit note for ${of.id}${of.note && /^Reverse charge/.test(of.note) ? `. ${of.note}` : ''}`.slice(0, 500), ...(refund && { refund }) };
}

/** The terms (BT-20) for a settlement kind, in words. */
export function termsOf(kind, days) {
  if (kind === 'on_delivery') return 'Payable on delivery';
  if (kind === 'invoice_net') return `Net within ${days} days`;
  if (kind === 'escrow') return 'Paid into escrow before delivery';
  return 'Payable before delivery';
}

// ---- Peppol BIS Billing 3.0 (UBL 2.1 Invoice)

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const dateOf = (s) => new Date(s * 1000).toISOString().slice(0, 10);
/** A payment method's UNCL4461 code (design/market.md §6) and, for ZZZ, its name. */
export function meansOf(p, currency) {
  switch (p.method) {
    case 'stripe': return { code: '48', name: 'Card (Stripe)' };
    case 'cod': return { code: '10', name: 'Cash on delivery' };
    case 'transfer': return SEPA.has(p.iban.slice(0, 2)) && currency === 'EUR' ? { code: '58', name: 'SEPA credit transfer' } : { code: '30', name: 'Credit transfer' };
    case 'monero': return { code: 'ZZZ', name: 'Monero' };
    case 'coin': return { code: 'ZZZ', name: `Coin (${p.chain})` };
    case 'escrow': return { code: 'ZZZ', name: `Escrow (${p.provider})` };
  }
  return { code: 'ZZZ', name: p.method };
}
// An EndpointID "<EAS scheme>:<id>" (Peppol BT-34, BT-49), as the seller sets it; none: left out (see ublOf).
const endpointOf = (e) => { const m = PEPPOL.exec(e ?? ''); return m ? `<cbc:EndpointID schemeID="${esc(m[1])}">${esc(m[2])}</cbc:EndpointID>` : ''; };
/** An address: a line (StreetName), or { street?, city?, zip?, country? } (BT-35/50, BT-37/52, BT-38/53; its country: countryOf). */
const addrOf = (a) => (typeof a === 'string' ? `<cbc:StreetName>${esc(a)}</cbc:StreetName>` : isObj(a) ? `${a.street ? `<cbc:StreetName>${esc(a.street)}</cbc:StreetName>` : ''}${a.city ? `<cbc:CityName>${esc(a.city)}</cbc:CityName>` : ''}${a.zip ? `<cbc:PostalZone>${esc(a.zip)}</cbc:PostalZone>` : ''}` : '');
// A party's country (BT-40, BT-55): its address's, else its own, else its VAT number's prefix (EL is Greece, XI Northern Ireland), else ZZ.
const countryOf = (p) => (isObj(p.address) ? p.address.country : undefined) ?? p.country ?? ({ EL: 'GR', XI: 'GB' }[p.vat_id?.slice(0, 2)] ?? (/^[A-Z]{2}/.exec(p.vat_id ?? '')?.[0])) ?? 'ZZ';
function party(p, endpoint) {
  const addr = addrOf(p.address);
  // The seller's contact (BG-6): a name, a phone, an e-mail, as the seller set them.
  const c = isObj(p.contact) ? `<cac:Contact>${p.contact.name ? `<cbc:Name>${esc(p.contact.name)}</cbc:Name>` : ''}${p.contact.phone ? `<cbc:Telephone>${esc(p.contact.phone)}</cbc:Telephone>` : ''}${p.contact.email ? `<cbc:ElectronicMail>${esc(p.contact.email)}</cbc:ElectronicMail>` : ''}</cac:Contact>` : '';
  const tax = p.vat_id ? `<cac:PartyTaxScheme><cbc:CompanyID>${esc(p.vat_id)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '';
  return `<cac:Party>${endpointOf(endpoint)}<cac:PartyName><cbc:Name>${esc(p.name)}</cbc:Name></cac:PartyName>`
    + `<cac:PostalAddress>${addr}<cac:Country><cbc:IdentificationCode>${esc(countryOf(p))}</cbc:IdentificationCode></cac:Country></cac:PostalAddress>`
    + `${tax}<cac:PartyLegalEntity><cbc:RegistrationName>${esc(p.name)}</cbc:RegistrationName></cac:PartyLegalEntity>${c}</cac:Party>`;
}
/**
 * The VAT category of a rate (UNCL5305): S above 0; at 0, AE (reverse charge, vatex-eu-ae) where both parties have a VAT
 * number, else E (exempt) with the note as its reason (BR-E-10 asks for one).
 */
export function categoryOf(rate, inv) {
  if (tenths(rate) > 0) return { id: 'S' };
  if (inv.seller.vat_id && inv.buyer.vat_id) return { id: 'AE', code: 'vatex-eu-ae', reason: inv.note ?? 'Reverse charge' };
  return { id: 'E', reason: inv.note ?? 'Exempt from VAT' };
}
// The exemption's reason on the VAT breakdown only; a line's category carries none (UBL-CR-600, UBL-CR-601).
const cat = (c, rate, line = false) => `<cbc:ID>${c.id}</cbc:ID><cbc:Percent>${rate}</cbc:Percent>${!line && c.code ? `<cbc:TaxExemptionReasonCode>${c.code}</cbc:TaxExemptionReasonCode>` : ''}${!line && c.reason ? `<cbc:TaxExemptionReason>${esc(c.reason)}</cbc:TaxExemptionReason>` : ''}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>`;
// A card network's name as NetworkID (BT-87's group BG-18) from Stripe's brand or network word; others upper case.
const NETWORK = { visa: 'VISA', mastercard: 'MC', amex: 'AMEX', american_express: 'AMEX', discover: 'DISCOVER', diners: 'DINERS', jcb: 'JCB', unionpay: 'UNIONPAY', cartes_bancaires: 'CB', interac: 'INTERAC', eftpos_au: 'EFTPOS' };
/** Payment card information (BG-18: BT-87 the last 4 digits, the network) where the card is known; else nothing. */
const cardAccountOf = (c) => (isObj(c) && /^[0-9]{4}$/.test(c.last4 ?? '') && /^[a-z_]{2,30}$/.test(c.network ?? c.brand ?? '')
  ? `<cac:CardAccount><cbc:PrimaryAccountNumberID>${c.last4}</cbc:PrimaryAccountNumberID><cbc:NetworkID>${esc(NETWORK[c.network ?? c.brand] ?? (c.network ?? c.brand).toUpperCase())}</cbc:NetworkID></cac:CardAccount>` : '');
// A unit price of a line's net with 6 decimals (EN 16931 allows more than 2 for BT-146): qty × price rounds to the net.
const priceOf = (net, qty) => { const p = div(BigInt(net) * 10000n, BigInt(qty)), s = String(p).padStart(7, '0'); return `${s.slice(0, -6)}.${s.slice(-6)}`; };

/**
 * The invoice as Peppol BIS Billing 3.0 UBL (a string of XML). endpoints: { seller, buyer } "<EAS>:<id>" (Peppol requires
 * both, BT-34 and BT-49; the buyer's defaults to the one its order gave, buyer.peppol; none set: left out, and the
 * document is EN 16931 but not deliverable on the Peppol network). paid: how it was paid (its method); card: the card Stripe
 * reported ({ brand, last4, network? }, settle.mjs cardOf) for BG-18 when paid by card (unknown: the group left out).
 */
export function ublOf(inv, { endpoints: ep = {}, paid = null, card = null } = {}) {
  checkInvoice(inv);
  const endpoints = { seller: ep.seller, buyer: ep.buyer ?? inv.buyer.peppol };
  const cur = esc(inv.currency), A = (c) => `currencyID="${cur}">${amountOf(c)}`;
  const s = vatSplit(inv.lines);
  const base = s.vat.reduce((a, v) => a + BigInt(v.base), 0n), tax = s.vat.reduce((a, v) => a + BigInt(v.amount), 0n);
  // One payment means (EN 16931 UBL-SR-46/47: several must share one code): how it was paid once paid, else the
  // invoice's first way of the bank kind (a transfer), else its first. The others stay in the JSON invoice.
  const one = (paid && inv.pay.find((p) => p.method === paid)) ?? inv.pay.find((p) => p.method === 'transfer') ?? inv.pay[0];
  const means = [one].map((p) => {
    const m = meansOf(p, inv.currency);
    const acct = p.method === 'transfer' ? `<cac:PayeeFinancialAccount><cbc:ID>${esc(p.iban)}</cbc:ID>${p.bic ? `<cac:FinancialInstitutionBranch><cbc:ID>${esc(p.bic)}</cbc:ID></cac:FinancialInstitutionBranch>` : ''}</cac:PayeeFinancialAccount>`
      : p.method === 'monero' || p.method === 'coin' ? `<cac:PayeeFinancialAccount><cbc:ID>${esc(p.addr)}</cbc:ID></cac:PayeeFinancialAccount>` : '';
    return `<cac:PaymentMeans><cbc:PaymentMeansCode name="${esc(m.name)}">${m.code}</cbc:PaymentMeansCode><cbc:PaymentID>${esc(inv.nonce)}</cbc:PaymentID>${p.method === 'stripe' && paid === 'stripe' ? cardAccountOf(card) : ''}${acct}</cac:PaymentMeans>`;
  }).join('');
  const subtotals = s.vat.map((v) => `<cac:TaxSubtotal><cbc:TaxableAmount ${A(v.base)}</cbc:TaxableAmount><cbc:TaxAmount ${A(v.amount)}</cbc:TaxAmount><cac:TaxCategory>${cat(categoryOf(v.rate, inv), v.rate)}</cac:TaxCategory></cac:TaxSubtotal>`).join('');
  const lines = inv.lines.map((l, i) => `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID><cbc:InvoicedQuantity unitCode="${UNIT_CODE[l.unit] ?? 'H87'}">${l.qty}</cbc:InvoicedQuantity>`
    + `<cbc:LineExtensionAmount ${A(s.nets[i])}</cbc:LineExtensionAmount><cac:Item><cbc:Name>${esc(l.title)}</cbc:Name><cac:SellersItemIdentification><cbc:ID>${esc(l.entry)}</cbc:ID></cac:SellersItemIdentification>`
    + `${/^unspsc:[0-9]{8}$/.test(l.cat ?? '') ? `<cac:CommodityClassification><cbc:ItemClassificationCode listID="TST">${l.cat.slice(7)}</cbc:ItemClassificationCode></cac:CommodityClassification>` : ''}`
    + `<cac:ClassifiedTaxCategory>${cat(categoryOf(l.vat_rate, inv), rateOut(tenths(l.vat_rate)), true)}</cac:ClassifiedTaxCategory></cac:Item>`
    + `<cac:Price><cbc:PriceAmount currencyID="${cur}">${priceOf(s.nets[i], l.qty)}</cbc:PriceAmount></cac:Price></cac:InvoiceLine>`).join('');
  const rounding = BigInt(s.rounding);
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">'
    + '<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID><cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>'
    + `<cbc:ID>${esc(inv.id)}</cbc:ID><cbc:IssueDate>${dateOf(inv.iat)}</cbc:IssueDate>${inv.due !== null ? `<cbc:DueDate>${dateOf(inv.due)}</cbc:DueDate>` : ''}<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>`
    + `${inv.note ? `<cbc:Note>${esc(inv.note)}</cbc:Note>` : ''}<cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode><cbc:BuyerReference>${esc(inv.order)}</cbc:BuyerReference>`
    + `<cac:OrderReference><cbc:ID>${esc(inv.order)}</cbc:ID></cac:OrderReference>${inv.agreement ? `<cac:ContractDocumentReference><cbc:ID>${inv.agreement}</cbc:ID></cac:ContractDocumentReference>` : ''}`
    + `<cac:AccountingSupplierParty>${party(inv.seller, endpoints.seller)}</cac:AccountingSupplierParty><cac:AccountingCustomerParty>${party(inv.buyer, endpoints.buyer)}</cac:AccountingCustomerParty>`
    + `${means}<cac:PaymentTerms><cbc:Note>${esc(inv.terms)}</cbc:Note></cac:PaymentTerms>`
    + `<cac:TaxTotal><cbc:TaxAmount ${A(tax)}</cbc:TaxAmount>${subtotals}</cac:TaxTotal>`
    + `<cac:LegalMonetaryTotal><cbc:LineExtensionAmount ${A(base)}</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount ${A(base)}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount ${A(base + tax)}</cbc:TaxInclusiveAmount>`
    + `${rounding !== 0n ? `<cbc:PayableRoundingAmount currencyID="${cur}">${rounding < 0n ? '-' : ''}${amountOf(rounding < 0n ? -rounding : rounding)}</cbc:PayableRoundingAmount>` : ''}<cbc:PayableAmount ${A(inv.total_gross)}</cbc:PayableAmount></cac:LegalMonetaryTotal>`
    + `${lines}</Invoice>\n`;
}
