// SPDX-License-Identifier: AGPL-3.0-only
// EU VAT numbers, checked on the device (design/video-sale.md §3 "VAT number"): the format of each member state and its
// check digit, no network (VIES is never asked from here). A well-formed number proves nothing about who holds it, so a
// reverse-charge invoice is held for the seller to check the number in VIES and accept (settle.mjs issue). Pure code.
//
//   vatIdOf(text) → { id, country, valid, format_only?, why? }   id: the number as kept (prefix, digits and letters, no spaces
//                   or dots); country: ISO 3166 alpha-2 (EL → GR); valid: format and check digit hold; format_only: true where
//                   the kind of number has no check digit here (BG and CZ 10 digits, CZ 9, LV a person's): "format only, not
//                   checked"; why: what failed, in words
//   reverseCharge({ seller, sellerVat, buyerVat }) → whether an invoice may go without VAT, marked "Reverse charge": the
//                   seller in the EU with a VAT number, the buyer's number valid and of another EU country (the seller then
//                   accepts it). Otherwise the gross price.
//   VIES_URL       the Commission's VIES page, where the seller checks a number by hand (opened by the seller; the app sends
//                   nothing there)
//
// The check digits as each tax administration publishes them; the same algorithms python-stdnum implements (stdnum/<cc>/vat.py).
// Where a country has several kinds of number and a kind's check is a person's (BG 10 digits, CZ 9 and 10, LV a person's),
// the format alone is checked for that kind. Northern Ireland's XI numbers are not taken: reverse charge on services is the
// EU's, and XI is EU for goods only.
export const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/#/vat-validation';
export const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const D = (s) => [...s].map(Number);
// A rule's answer where only the format can be checked (no check digit for that kind of number).
const FORMAT = 'format';
const dsum = (n) => (n > 9 ? n - 9 : n);
/** Luhn over a string of digits (its last the check digit): → whether it holds. */
const luhn = (s) => D(s).reverse().reduce((a, d, i) => a + (i % 2 ? dsum(2 * d) : d), 0) % 10 === 0;
const weighted = (s, w) => D(s).reduce((a, d, i) => a + d * w[i], 0);
/** ISO 7064 MOD 11,10 (DE, HR): → whether the last digit checks the rest. */
function mod1110(s) {
  let p = 10;
  for (const d of D(s.slice(0, -1))) { let x = (d + p) % 10; if (x === 0) x = 10; p = (2 * x) % 11; }
  return (11 - p) % 10 === Number(s.at(-1));
}
// Per country (its code as the number's prefix): [format, check | null].
const RULES = {
  AT: [/^U\d{8}$/, (n) => (10 - ((D(n.slice(1, 8)).reduce((a, d, i) => a + (i % 2 ? dsum(2 * d) : d), 0) + 4) % 10)) % 10 === Number(n[8])],
  BE: [/^[01]\d{9}$/, (n) => 97 - (Number(n.slice(0, 8)) % 97) === Number(n.slice(8))],
  BG: [/^\d{9,10}$/, (n) => {
    if (n.length === 10) return FORMAT;   // a person's or a foreigner's number: the format only
    let c = weighted(n.slice(0, 8), [1, 2, 3, 4, 5, 6, 7, 8]) % 11;
    if (c === 10) c = weighted(n.slice(0, 8), [3, 4, 5, 6, 7, 8, 9, 10]) % 11 % 10;
    return c === Number(n[8]);
  }],
  CY: [/^[013459]\d{7}[A-Z]$/, (n) => {
    const t = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21], s = D(n.slice(0, 8)).reduce((a, d, i) => a + (i % 2 ? d : t[d]), 0);
    return !n.startsWith('12') && 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[s % 26] === n[8];
  }],
  CZ: [/^\d{8,10}$/, (n) => (n.length !== 8 ? FORMAT : n[0] !== '9' && ((11 - (weighted(n.slice(0, 7), [8, 7, 6, 5, 4, 3, 2]) % 11)) % 11 || 1) % 10 === Number(n[7]))],
  DE: [/^[1-9]\d{8}$/, mod1110],
  DK: [/^[1-9]\d{7}$/, (n) => weighted(n, [2, 7, 6, 5, 4, 3, 2, 1]) % 11 === 0],
  EE: [/^10\d{7}$/, (n) => weighted(n, [3, 7, 1, 3, 7, 1, 3, 7, 1]) % 10 === 0],
  GR: [/^\d{9}$/, (n) => D(n.slice(0, 8)).reduce((a, d, i) => a + d * 2 ** (8 - i), 0) % 11 % 10 === Number(n[8])],
  ES: [/^([A-Z]\d{7}[A-Z0-9]|\d{8}[A-Z]|[XYZ]\d{7}[A-Z])$/, (n) => {
    const L = 'TRWAGMYFPDXBNJZSQVHLCKE';
    if (/^\d{8}[A-Z]$/.test(n)) return L[Number(n.slice(0, 8)) % 23] === n[8];                                   // NIF (DNI)
    if (/^[XYZ]/.test(n) && /^[XYZ]\d{7}[A-Z]$/.test(n)) return L[Number('XYZ'.indexOf(n[0]) + n.slice(1, 8)) % 23] === n[8];   // NIE
    if (/^[KLM]/.test(n)) return L[Number(n.slice(1, 8)) % 23] === n[8];
    if (!/^[ABCDEFGHJNPQRSUVW]\d{7}[A-J0-9]$/.test(n)) return false;                                           // CIF
    const d = D(n.slice(1, 8)), a = d[1] + d[3] + d[5], b = [0, 2, 4, 6].reduce((x, i) => x + dsum(2 * d[i]), 0), c = (10 - ((a + b) % 10)) % 10;
    return n[8] === String(c) || n[8] === 'JABCDEFGHI'[c];
  }],
  FI: [/^\d{8}$/, (n) => { const c = (11 - (weighted(n.slice(0, 7), [7, 9, 10, 5, 8, 4, 2]) % 11)) % 11; return c !== 10 && c === Number(n[7]); }],
  FR: [/^[0-9A-HJ-NP-Z]{2}\d{9}$/, (n) => {
    const siren = n.slice(2);
    if (!luhn(siren) && siren !== '356000000') return false;   // La Poste's SIREN fails Luhn
    return /^\d{2}/.test(n) ? Number(n.slice(0, 2)) === (12 + 3 * (Number(siren) % 97)) % 97 : true;   // a letter key: the format only
  }],
  HR: [/^\d{11}$/, mod1110],
  HU: [/^\d{8}$/, (n) => (10 - (weighted(n.slice(0, 7), [9, 7, 3, 1, 9, 7, 3]) % 10)) % 10 === Number(n[7])],
  IE: [/^(\d{7}[A-W][A-IW]?|\d[A-Z+*]\d{5}[A-W])$/, (n) => {
    const x = /^\d[A-Z+*]/.test(n) ? `0${n.slice(2, 7)}${n[0]}${n[7]}` : n;   // the old form, rearranged
    const s = weighted(x.slice(0, 7), [8, 7, 6, 5, 4, 3, 2]) + (x.length === 9 ? 9 * 'WABCDEFGHI'.indexOf(x[8]) : 0);
    return 'WABCDEFGHIJKLMNOPQRSTUV'[s % 23] === x[7];
  }],
  IT: [/^\d{11}$/, (n) => !/^0{7}/.test(n) && luhn(n)],
  LT: [/^(\d{9}|\d{12})$/, (n) => {
    const k = n.length - 1;
    if (n[k - 1] !== '1') return false;
    let c = D(n.slice(0, k)).reduce((a, d, i) => a + d * (1 + (i % 9)), 0) % 11;
    if (c === 10) c = D(n.slice(0, k)).reduce((a, d, i) => a + d * (1 + ((i + 2) % 9)), 0) % 11 % 10;
    return c === Number(n[k]);
  }],
  LU: [/^\d{8}$/, (n) => Number(n.slice(0, 6)) % 89 === Number(n.slice(6))],
  LV: [/^\d{11}$/, (n) => (Number(n[0]) <= 3 ? FORMAT : weighted(n, [9, 1, 4, 8, 3, 10, 2, 5, 7, 6, 1]) % 11 === 3)],   // a person's: format only
  MT: [/^[1-9]\d{7}$/, (n) => weighted(n, [3, 4, 6, 7, 8, 9, 10, 1]) % 37 === 0],
  NL: [/^\d{9}B\d{2}$/, (n) => {
    const s = D(n.slice(0, 8)).reduce((a, d, i) => a + d * (9 - i), 0) - Number(n[8]);
    if (s % 11 === 0) return true;
    // Since 2020 a sole trader's number checks MOD 97 over "NL" (23 21) and the number.
    const all = `2321${n.slice(0, 9)}11${n.slice(10)}`;
    return BigInt(all) % 97n === 1n;
  }],
  PL: [/^\d{10}$/, (n) => weighted(n.slice(0, 9), [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11 === Number(n[9])],
  PT: [/^[1-9]\d{8}$/, (n) => (11 - (weighted(n.slice(0, 8), [9, 8, 7, 6, 5, 4, 3, 2]) % 11)) % 11 % 10 === Number(n[8])],
  RO: [/^[1-9]\d{1,9}$/, (n) => { const w = [7, 5, 3, 2, 1, 7, 5, 3, 2].slice(10 - n.length), b = n.slice(0, -1); return (10 * weighted(b, w)) % 11 % 10 === Number(n.at(-1)); }],
  SE: [/^\d{10}01$/, (n) => luhn(n.slice(0, 10))],
  SI: [/^[1-9]\d{7}$/, (n) => { let c = 11 - (weighted(n.slice(0, 7), [8, 7, 6, 5, 4, 3, 2]) % 11); if (c === 10) c = 0; return c !== 11 && c === Number(n[7]); }],
  SK: [/^[1-9]\d[2-47-9]\d{7}$/, (n) => BigInt(n) % 11n === 0n],
};
const PREFIX = { EL: 'GR' };

/** A VAT number as typed ("de 136 695 976", "EL-094259216") → { id, country, valid, why? }. */
export function vatIdOf(text) {
  const t = String(text ?? '').toUpperCase().replace(/[\s.\-/]/g, '');
  const m = /^([A-Z]{2})([0-9A-Z+*]{2,13})$/.exec(t);
  if (!m) return { id: t, country: null, valid: false, why: 'format' };
  const country = PREFIX[m[1]] ?? m[1], rule = RULES[country];
  if (m[1] === 'GR') return { id: t, country: 'GR', valid: false, why: 'Greece writes EL' };
  if (!rule) return { id: t, country, valid: false, why: 'not an EU VAT number' };
  if (!rule[0].test(m[2])) return { id: t, country, valid: false, why: 'format' };
  const r = rule[1](m[2]);
  return r === FORMAT ? { id: t, country, valid: true, format_only: true } : r ? { id: t, country, valid: true } : { id: t, country, valid: false, why: 'check digit' };
}
/** Reverse charge: the seller in the EU with its own VAT number, the buyer's valid and of another EU country. */
export function reverseCharge({ seller, sellerVat, buyerVat }) {
  if (!EU.includes(seller) || typeof sellerVat !== 'string' || sellerVat === '' || typeof buyerVat !== 'string') return false;
  const b = vatIdOf(buyerVat);
  return b.valid && EU.includes(b.country) && b.country !== seller;
}
