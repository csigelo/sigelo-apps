// SPDX-License-Identifier: AGPL-3.0-only
// The standard VAT (GST, consumption tax) rate a new market listing starts with, by the seller's country (ISO 3166
// alpha-2): a default the seller may change, never a tax decision. Percent, at most one decimal (FI 25.5, CH 8.1): the
// catalog's vat_rate (catalog.mjs). A country with no single national rate (US sales tax; CA GST plus provincial
// HST/PST; IN and BR, several rates and levies) or none here: null, the seller types it. Read in the page's market
// route (GET /api/market/catalog `vat_std`) and the CLI's `market offer add` without --vat-rate.
//
// Each rate read 2026-12-07 from:
//   EU 27         the Commission's Your Europe table at europa.eu, path …/business/taxation/vat/vat-rules-rates/
//                 index_en.htm ("Last checked: 13/07/2026"; taxation-customs.ec.europa.eu points to TEDB)
//   GB 20         gov.uk/vat-rates
//   CH 8.1        estv.admin.ch/en/vat-rates-switzerland (ESTV, updated 27 Nov 2026)
//   LI 8.1        llv.li/en/national-administration/fiscal-authority/value-added-tax/vat-tax-rates (Steuerverwaltung;
//                 the page refused our fetch, read through its search snippet; the Swiss rate by the VAT treaty)
//   NO 25         skatteetaten.no/en/rates/value-added-tax/      IS 24   skatturinn.is/english/companies/value-added-tax/
//   AU 10         ato.gov.au (GST overview, 3 Nov 2025)          NZ 15   ird.govt.nz/gst
//   JP 10         nta.go.jp/english/taxes/consumption_tax/01.htm (7.8 national + 2.2 local)
//   SG 9          iras.gov.sg …/basics-of-gst/current-gst-rates  ZA 15   sars.gov.za/types-of-tax/value-added-tax/ (15.5 reversed)
//   AE 5          tax.gov.ae/en/taxes/vat.aspx
//   KR 10, TR 20, UA 20, MX 16, AR 21, IL 18: taxsummaries.pwc.com/<country>/corporate/other-taxes (PwC, reviewed
//                 June to September 2026); the national authorities' pages refused our fetch or gave no rate.
export const VAT_STD = Object.freeze({
  AT: 20, BE: 21, BG: 20, HR: 25, CY: 19, CZ: 21, DK: 25, EE: 24, FI: 25.5, FR: 20, DE: 19, GR: 24, HU: 27, IE: 23, IT: 22,
  LV: 21, LT: 21, LU: 17, MT: 18, NL: 21, PL: 23, PT: 23, RO: 21, SK: 23, SI: 22, ES: 21, SE: 25,
  GB: 20, CH: 8.1, LI: 8.1, NO: 25, IS: 24, AU: 10, NZ: 15, JP: 10, SG: 9, ZA: 15, AE: 5, KR: 10, TR: 20, UA: 20, MX: 16, AR: 21, IL: 18,
});
// Greece is EL in the Commission's tables, GR in ISO 3166 (the seller's country here).
/** The standard rate for a country code, or null (none here: the seller types it). */
export const vatOf = (country) => (typeof country === 'string' && Object.hasOwn(VAT_STD, country) ? VAT_STD[country] : null);
