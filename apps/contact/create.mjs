// SPDX-License-Identifier: AGPL-3.0-only
// A new identity made on the device (Monerujo's create and seed
// review as the model). The root S is drawn here, as `newRoot()` draws it (keys.ts: 253 random bits from
// crypto.getRandomValues, redrawn until 0 < S < l), and held as bytes. Its 25 words exist only while the
// review screen shows them; the identity's files are made only after the human has typed three of them
// back, then S is zeroed. No network, no storage and no clock here: the page (apps/web/create.mjs) seals
// what `commit` returns, as a restore's.
//
//   newSeed(net, o)       → a session (o.lang: the words' Monero list, design/words-l10n.md W2; default English):
//     .net, .vault        the network, and the primary address of S's own Monero wallet (the vault,
//                         MONERO.md §2): a Monero wallet app restored from the words shows the same
//     .lang, .name        the list's code and its own name ("Deutsch"): said beside the words
//     .words()            the 25 words, ['w1', …, 'w25'] in that list: for the review screen only; refused once spent
//     .quiz()             QUIZ (3) positions, 1 to 25, drawn afresh each time, ascending
//     .check(answers)     the words typed for the last quiz's positions (in that order) → { ok, wrong: [positions] };
//                         a wrong answer ends the quiz: back to the words, then a new quiz
//     .commit(o)          after a check that passed: restoreFromRoot(S, o) with created today and the wallet's
//                         birth as today's date (restore_date: a new wallet has nothing older), the keeper
//                         marked made: "here" (as keeper --from-words --made-here), then S zeroed
//                         → { identity, keeper, device, list, notes, did, worker, vault }
//     .discard()          S zeroed; every call after it refused (create_spent)
//   QUIZ                  how many words the human types back
//
// Words are compared as the wallet's own decoder reads them (sigelo's mnemonic.ts): case, accents and blanks
// ignored, the whole word or exactly its prefix (3 letters in English, 4 in German): the word typed is put in its place
// among the 25 and the words decoded in that list alone must give S back.
import { decodeMoneroWords, encodeMoneroWords, newRootBytes, vaultFromRoot } from 'sigelo/dist/keys.js';
import { mnemonicLanguage } from './mnemonic-langs.mjs';
import { fail } from './kdf.mjs';
import { NETS, WORD_COUNT, restoreFromRoot } from './restore.mjs';

export const QUIZ = 3;
const day = (now) => new Date(now * 1000).toISOString().slice(0, 10);
/** An unbiased index in [0, n) from crypto.getRandomValues. */
function draw(n) {
  const lim = Math.floor(0x100000000 / n) * n, b = new Uint32Array(1);
  for (;;) { globalThis.crypto.getRandomValues(b); if (b[0] < lim) return b[0] % n; }
}

/** A fresh root for a new identity on `net` (mainnet | stagenet): see the header. */
export function newSeed(net, { lang = 'en' } = {}) {
  if (!NETS.includes(net)) fail('create_net', `net: ${NETS.join(' or ')}`);
  let L;
  try { L = mnemonicLanguage(lang); } catch (e) { fail('create_lang', e.message); }
  let S = newRootBytes(), asked = null, passed = false;
  const live = () => { if (S === null) fail('create_spent', 'these words are gone: start again'); return S; };
  const v = vaultFromRoot(S, net), vault = v.address;
  v.b.fill(0); v.a.fill(0);
  // The typed word in its place: the 25 decoded in this list alone give S back (any other word, or a word of another list, does not).
  const same = (typed, at, w) => {
    const x = String(typed ?? '').trim();
    if (x === '' || /\s/.test(x)) return false;
    let b = null;
    try { b = decodeMoneroWords(w.map((y, i) => (i === at ? x : y)).join(' '), L.code); return b.length === S.length && b.every((v, i) => v === S[i]); } catch { return false; } finally { b?.fill(0); }
  };
  return Object.freeze({
    net, vault, lang: L.code, name: L.name,
    words: () => encodeMoneroWords(live(), L.code).split(' '),
    quiz() {
      live();
      const at = new Set();
      while (at.size < QUIZ) at.add(draw(WORD_COUNT) + 1);
      asked = [...at].sort((a, b) => a - b);
      passed = false;
      return [...asked];
    },
    check(answers) {
      const w = encodeMoneroWords(live(), L.code).split(' ');
      if (asked === null) fail('create_quiz', 'no words asked yet');
      if (!Array.isArray(answers) || answers.length !== asked.length) fail('create_quiz', `${asked.length} words, in the order asked`);
      const wrong = asked.filter((pos, i) => !same(answers[i], pos - 1, w));
      passed = wrong.length === 0;
      if (!passed) asked = null;
      return { ok: passed, wrong };
    },
    commit({ name, relay, now, j } = {}) {
      live();
      if (!passed) fail('create_unchecked', 'type the three words from your paper first');
      const r = restoreFromRoot(S, { name, relay, net, restore: { restore_date: day(now) }, seat: 'here', now, ...(j !== undefined && { j }) });
      S.fill(0); S = null;
      r.keeper.made = 'here';   // as keeper --from-words --made-here: Me says "Created on"
      return { ...r, vault };
    },
    discard() { S?.fill(0); S = null; },
  });
}
