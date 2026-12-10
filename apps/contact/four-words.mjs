// SPDX-License-Identifier: AGPL-3.0-only
// The four words of a pairing in the viewer's language (design/words-l10n.md W3). BIP-39 publishes lists with the
// same 2048 places in several languages; this holds the ones the app's planned languages need (Spanish, French,
// Italian, Portuguese: bip39-<language>.mjs, each pinned by its SHA-256), English is short.mjs's. Every other
// language shows the English words. The numbers (short.mjs numbersOf: each word's place, 1 to 2048, four digits)
// are what two people compare when their languages differ. Rendering only: the fingerprint is unchanged.
// ui.js loads this lazily (`/four-words.mjs`) once the app's language has a list here.
//
//   FOUR_WORDS_LANGS             the languages with a list here, besides English
//   wordsIn(numbers, lang)       "0421 1876 0033 1502" → { words: [4], lang } in `lang` (its base language: pt-br → pt),
//                                composed (NFC); lang null when the language has no list here (the caller shows English)
import { WORDS as ES } from './bip39-spanish.mjs';
import { WORDS as FR } from './bip39-french.mjs';
import { WORDS as IT } from './bip39-italian.mjs';
import { WORDS as PT } from './bip39-portuguese.mjs';

const LISTS = Object.freeze({ es: ES, fr: FR, it: IT, pt: PT });
export const FOUR_WORDS_LANGS = Object.freeze(Object.keys(LISTS));
const NUMBERS = /^(\d{4}) (\d{4}) (\d{4}) (\d{4})$/;

/** The language a tag's words are shown in here: its base language when it has a list, else null. */
export const fourWordsLang = (tag) => { const b = String(tag ?? '').toLowerCase().split('-')[0]; return Object.hasOwn(LISTS, b) ? b : null; };

/** Four numbers → the words in `lang` (see the header); null for numbers that are not four places 0001 to 2048. */
export function wordsIn(numbers, lang) {
  const m = NUMBERS.exec(String(numbers ?? '').trim()), at = m ? m.slice(1).map(Number) : null;
  if (!at || at.some((n) => n < 1 || n > 2048)) return null;
  const code = fourWordsLang(lang);
  return code ? { words: at.map((n) => LISTS[code][n - 1].normalize('NFC')), lang: code } : { words: null, lang: null };
}
