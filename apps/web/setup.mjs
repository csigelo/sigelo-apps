// SPDX-License-Identifier: AGPL-3.0-only
// The first run's work in this page (welcome.mjs's api): the Android app (a bridge) or a browser tab.
// The form (the shell's mode) is set only when a path commits: self just before a new or restored
// identity is sealed, remote once a computer answered. Until then the welcome's three choices stay open
// and Back can go anywhere among them.
//   create   apps/contact/create.mjs newSeed (S drawn here, the network held from the draw to the end; the words in the
//            app's language where Monero has its list, design/words-l10n.md W2), the three words checked here, then
//            createInto (create.mjs): sealed under the FULL key
//   restore  the sealed copy at the relay read with the words first (seed.mjs readCopy; multi-device M4): the seat seen within
//            a day: "Add this phone from <A>" (restoreInto as a spare) first, "Take the seat here" second (restoreTaken; within
//            the hour a second confirm); no copy: add from another device, or start here (restoreInto); the same seal
//   or       Keep it safe → Set a password (keepWords: words.mjs, sealed as a third kind): the words kept, never shown
//   then     the Lock step (the Android app: bridge.unlock, the screen lock once), then You're set (the four words)
//   backup   restoreBackup (backup.mjs): a backup file and its password, the same identity as on the old phone (same
//            keys, same pairings); one another profile here holds refused before anything is written
//   connect  pairComputer (shell.mjs): SIGELO:CTL: over the relay (the four words), SIGELO:UI: on the LAN; the profile's first computer
//   import   Advanced: the file a computer wrote for this device (SAFE); the operator's is refused
import { parseBytes } from 'sigelo';
import { DEFAULT_RELAY } from './vendor/contact/carrier.mjs';
import { checkWords, parseRestore } from './vendor/contact/restore.mjs';
import { newSeed } from './vendor/contact/create.mjs';
import { holdNetwork, saveIdentity } from './platform-web.mjs';
import { presetRelay } from './router.mjs';
import { createInto } from './create.mjs';
import { readCopy, restoreInto, restoreTaken } from './seed.mjs';
import { keepWords } from './words.mjs';
import { restoreBackup } from './backup.mjs';
import { pairComputer } from './shell.mjs';
import { scanner } from './welcome.mjs';
import { didWords } from './vendor/contact/short.mjs';

export const SETTINGS = 'app/settings.json';
let jsQR = null;   // the QR decoder, when this build has it (the import map's /qr-decode.mjs)
if (globalThis.document) import('/qr-decode.mjs').then((m) => { jsQR = m.jsQR; }, () => {});
const gone = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { gone: true });
const wordsOf = (did) => { try { return didWords(did); } catch { return null; } };

/**
 * welcome.mjs's api over this page's platform. o: { bridge (Android) | null, mqtt, storage, reload, seal,
 * profile: { name (its database), kind(k) (the registry's kind once a path commits: 'words' | 'remote'), leave?, others?, rename? } }
 * (profiles.mjs; leave: the welcome's way back to the other profiles, for one added and not set up yet; others(): the
 * original DIDs of the other profiles; rename(name): this one named as in a restored backup)
 */
// vaultRead (tests): how V_j reads the topic, as seed.mjs netRead ({ platform, reader, relay, topic } → parts).
export function setupApi(platform, { bridge = null, mqtt, storage = globalThis.localStorage, reload = () => { location.hash = ''; location.reload(); }, seal = './vendor/icon.svg', profile = {}, words = {}, vaultRead } = {}) {
  let session = null, release = null, copy = null;
  const dropCopy = () => { copy?.acc?.drop(); copy = null; };
  const drop = () => { session?.discard(); session = null; release?.(); release = null; dropCopy(); };
  const mode = async (m) => { if (bridge) await bridge.request('mode', { mode: m }); await profile.kind?.(m === 'remote' ? 'remote' : 'words'); };
  return {
    seal,
    /** → { words, vault, lang, name }: in Monero list `lang` (welcome.mjs moneroCode of the app's language); English without it. */
    async newWords(net, lang) {
      drop();
      release = holdNetwork();
      try { session = newSeed(net, { lang: lang || 'en' }); } catch (e) { if (e?.check !== 'create_lang') throw e; session = newSeed(net); }
      return { words: session.words(), vault: session.vault, lang: session.lang, name: session.name };
    },
    async quiz() { if (!session) throw new Error('No words drawn: start again.'); return session.quiz(); },
    async confirm(answers, { name, relay }) {
      if (!session) throw gone(new Error('No words drawn: start again.'));
      const r = session.check(answers);
      if (!r.ok) return { wrong: r.wrong };
      let made;
      try {
        await mode('self');
        made = await createInto(platform, session, { name, relay });
      } catch (e) { throw gone(e); } finally { session = null; release?.(); release = null; }
      return { ok: true, words: wordsOf(made?.did) };
    },
    discard: drop,
    // Keep it safe → Set a password (welcome.mjs): the words kept behind the password (words.mjs).
    keepWords: (list, password, lang) => keepWords(platform, list, password, { ...words, ...(lang && { lang }) }),
    // lang: the language the person chose for words two of Monero's lists decode (welcome.mjs asks).
    checkWords: (text, lang) => checkWords(text, lang ?? undefined),
    // The copy read first (choice absent), kept between the screens (the read took it off the relay); then add or take.
    copy: true,
    async restore({ words, name, height, net, elsewhere, relay, choice, again, lang }) {
      const now = Math.floor(Date.now() / 1000), restore = parseRestore(height, now);
      if (choice === undefined && elsewhere === undefined) {
        dropCopy();
        try { copy = await readCopy(platform, words, { relay, now, ...(lang && { lang }), ...(vaultRead && { read: vaultRead }) }); } catch (e) { copy = { acc: null, got: null, offline: true, why: e?.message }; }
        const g = copy.got;
        if (!g) { dropCopy(); return { choose: { copy: false, holder: null, ...(copy?.offline && { offline: true }) } }; }
        if (g.offer.recent) return { choose: { copy: true, holder: g.offer.holder, seen: g.offer.seen, hour: g.offer.hour } };
        choice = 'take';
      }
      if (choice !== undefined && choice !== 'add' && choice !== 'take') throw new Error('choice: add or take');
      const g = choice === 'take' ? copy?.got ?? null : null;
      if (g?.offer.hour && again !== true) return { confirm: { holder: g.offer.holder, seen: g.offer.seen } };
      await mode('self');
      let r;
      if (g) { r = await restoreTaken(platform, copy.acc, g.body, { name, relay, net, restore, now }); copy = null; } else {
        dropCopy();
        r = await restoreInto(platform, { words, name, relay, net, restore, seat: choice === 'add' || elsewhere ? 'elsewhere' : 'here', ...(lang && { lang }) });
      }
      return { ok: true, words: wordsOf(r?.did), ...(g && { devices: r.devices }) };
    },
    /** A backup file (bytes) and its password → { ok, words }; refused: words_password (after the gate's delay), backup_*. */
    async restoreBackup(bytes, password) {
      const r = await restoreBackup(platform, bytes, password, { dids: profile.others?.() ?? [], commit: () => mode('self'), ...(words.gate && { gate: words.gate }) });
      if (r.name) await profile.rename?.(r.name);
      return { ok: true, words: r.words };
    },
    async connect(text) {
      if (!bridge) throw new Error('Connecting to a computer needs the app: a browser tab cannot reach the relay or the LAN.');
      // The profile's first computer (computers.mjs c1): over the relay the four words to compare, on the LAN opened.
      const r = await pairComputer(bridge, text, { mqtt, storage, ...(profile.name && { name: profile.name }) });
      await mode('remote');
      if (r.opened) reload();
      return r;
    },
    async open() { reload(); },
    async done() { reload(); },
    secure: (on, door) => bridge?.secure(on, { door }),
    // The first run's Lock step (the Android app: the phone screen lock, asked once); a browser tab has none.
    ...(bridge && { lock: () => bridge.unlock() }),
    clipCopy: (text, clear) => (bridge ? bridge.clipCopy(text, { clear }) : navigator.clipboard.writeText(text)),
    clipClear: () => (bridge ? bridge.clipClear() : navigator.clipboard?.writeText?.('')),
    scan: bridge ? (onText) => scanner(onText, jsQR) : undefined,
    advanced: [{ label: 'Import a device file', run: (ui) => importScreen(ui, platform, { mode, reload }) }],
    ...(profile.leave && { leave: profile.leave }),
  };
}

/** Advanced: the identity file `sigelo-agent device scan` wrote for this device on a computer (SAFE). */
function importScreen({ screen, button, el }, platform, { mode, reload }) {
  const file = el('input', { type: 'file', accept: '.json,application/json', attrs: { 'aria-label': 'The identity file' } });
  const relay = el('input', { value: DEFAULT_RELAY, attrs: { autocomplete: 'off', spellcheck: 'false', autocapitalize: 'none', 'aria-label': 'Relay' } });
  const go = button('Import', null, true);
  const s = screen({ title: 'Import a device file', lead: `The file a computer made for this phone (sigelo-agent device scan). It is sealed under ${platform.sealer ? 'a key of this phone\'s keystore' : 'a key this app cannot export'}. Your own identity (FULL) comes from your 25 words instead.`,
    body: [file, el('label', { textContent: 'Relay' }), relay], primary: go });
  go.onclick = async () => {
    const f = file.files?.[0];
    if (!f) { s.say('Choose the file first.'); return; }
    go.disabled = true;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer()), id = parseBytes(bytes);
      if (typeof id?.secret !== 'string' || !/^[0-9a-f]{64}$/.test(id.secret) || typeof id.genesis !== 'object') throw new Error('not a sigelo identity file with its key in it');
      await mode('self');
      presetRelay(platform.files, relay.value);
      await saveIdentity(platform, bytes, undefined, { full: false });
      platform.files.write(SETTINGS, new TextEncoder().encode(JSON.stringify({ mode: { kind: 'safe' } })));
      await platform.flush();
      reload();
    } catch (e) { s.say(`Not imported: ${e.message}`); go.disabled = false; }
  };
}
