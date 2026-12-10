// SPDX-License-Identifier: AGPL-3.0-only
// The start page's live check of the 25 words (design/apps-seed.md rule 3), without sigelo's protocol modules:
// the count over runs of whitespace, the first word in none of Monero's word lists (by position, never echoed),
// then the checksum and the language: mnemonic.js (sigelo's dist/, data and the word rules only, as
// ts/src/keys.ts uses them) decodes the 25 in Monero's twelve languages, and words two languages both decode are
// said, not guessed. A sigelo without mnemonic.js (0.1.24): English only, the checksum here (crc32 of the first 3
// letters of each of the 24, % 24, as Monero's electrum-words.cpp). sigelo-agent keeper --from-words checks the
// words again, with the canonical-root rule; test-gtk.mjs compares this with apps/contact/restore.mjs checkWords.
// mnemonic.js, monero-words.js and monero-wordlists.js: sigelo's dist/, copied beside it by install.sh (those it has).
import { MONERO_WORDS } from './monero-words.js';

const SPEC = './mnemonic.js';
const M = await import(SPEC).catch(() => null);
const BY_PREFIX = new Map(MONERO_WORDS.map((w) => [w.slice(0, 3), w]));
const english = (w) => { const s = w.toLowerCase(), x = BY_PREFIX.get(s.slice(0, 3)); return x !== undefined && (s === x || s === x.slice(0, 3)); };
function crc32(s) {
  let c = 0xffffffff;
  for (let i = 0; i < s.length; i++) { c ^= s.charCodeAt(i); for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return (c ^ 0xffffffff) >>> 0;
}
const listsOf = typeof M?.listsOf === 'function' ? M.listsOf : (w) => (english(w) ? ['en'] : []);
// English only: the checksum (the root itself is the CLI's to make, keeper --from-words).
const decodeWords = typeof M?.decodeWords === 'function' ? M.decodeWords : (text) => {
  const pre = text.toLowerCase().split(' ').map((w) => BY_PREFIX.get(w.slice(0, 3)).slice(0, 3));
  if (pre[crc32(pre.slice(0, 24).join('')) % 24] !== pre[24]) throw new Error('mnemonic: checksum');
  return { seed: new Uint8Array(32), lang: 'en' };
};
const mnemonicLanguage = typeof M?.mnemonicLanguage === 'function' ? M.mnemonicLanguage : (code) => ({ code, name: code });

export const WORD_COUNT = 25;
/**
 * → { count, ok, error, candidates?, names? }: ok only for 25 listed words whose checksum holds in exactly one language;
 * lang (the page's answer to a tie): that list alone, as keeper --from-words --lang reads them.
 */
export function checkWords(text, lang) {
  const one = typeof lang === 'string', words = String(text ?? '').trim().split(/[\s\u0085]+/u).filter(Boolean);
  const at = words.findIndex((w) => (one ? !listsOf(w).includes(lang) : listsOf(w).length === 0));
  if (at >= 0) return { count: words.length, ok: false, error: one ? `word ${at + 1} is not in the Monero ${mnemonicLanguage(lang).english ?? lang} word list` : `word ${at + 1} is not in the Monero word list` };
  if (words.length < WORD_COUNT) return { count: words.length, ok: false, error: null };
  if (words.length > WORD_COUNT) return { count: words.length, ok: false, error: `${words.length} words: a Monero seed has ${WORD_COUNT}` };
  try { decodeWords(words.join(' '), one ? lang : undefined).seed.fill(0); } catch (e) {
    if (e?.candidates) return { count: WORD_COUNT, ok: false, error: `these words are valid in more than one language (${e.candidates.map((c) => mnemonicLanguage(c).name).join(', ')}): say which`, candidates: [...e.candidates], names: e.candidates.map((c) => mnemonicLanguage(c).name) };
    return { count: WORD_COUNT, ok: false, error: /mixes alphabets/.test(e?.message) ? 'a word mixes alphabets' : /checksum/.test(e?.message) ? 'the checksum (the 25th word) does not match: a word is mistyped or out of order' : 'these words are not a Monero seed' };
  }
  return { count: WORD_COUNT, ok: true, error: null };
}
