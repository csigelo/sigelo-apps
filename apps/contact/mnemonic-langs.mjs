// SPDX-License-Identifier: AGPL-3.0-only
// The 25 words' languages as the installed protocol package has them: Monero's twelve where sigelo's
// dist/mnemonic.js exists (sigelo 0.1.25 or later), else English only (dist/monero-words.js, every sigelo),
// so the apps run against either. The specifier is a variable: copy.mjs vendors mnemonic.js only where the
// package has it (OPTIONAL there).
//   TWELVE                 true with the twelve lists
//   listsOf(word)          the codes of the lists that hold the word, whole or as exactly its prefix
//   mnemonicLanguage(code) { code, name, … }; English only: any other code is refused, saying so
//   MNEMONIC_CODES         the --lang values
import { MONERO_WORDS } from 'sigelo/dist/monero-words.js';

const SPEC = 'sigelo/dist/mnemonic.js';
const M = await import(SPEC).catch(() => null);
export const TWELVE = typeof M?.mnemonicLanguage === 'function' && typeof M?.listsOf === 'function';
export const ENGLISH_ONLY = 'this protocol package has English only (sigelo 0.1.25 or later has all twelve Monero languages)';
const EN = Object.freeze({ code: 'en', name: 'English', english: 'English', prefix: 3, latin: true, words: MONERO_WORDS });
// English as sigelo 0.1.24's decoder reads it: lower-cased, the first three letters, the whole word or exactly them.
const BY_PREFIX = new Map(MONERO_WORDS.map((w) => [w.slice(0, 3), w]));
const inEnglish = (w) => { const s = String(w).toLowerCase(), x = BY_PREFIX.get(s.slice(0, 3)); return x !== undefined && (s === x || s === x.slice(0, 3)); };

export const listsOf = TWELVE ? M.listsOf : (w) => (inEnglish(w) ? ['en'] : []);
export const mnemonicLanguage = TWELVE ? M.mnemonicLanguage : (code) => {
  if (code === 'en') return EN;
  throw new Error(`mnemonic: ${ENGLISH_ONLY}, not ${JSON.stringify(code)}`);
};
export const MNEMONIC_CODES = TWELVE ? M.MNEMONIC_CODES : Object.freeze(['en']);
