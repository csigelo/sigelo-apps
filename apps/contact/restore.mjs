// SPDX-License-Identifier: AGPL-3.0-only
// Restore from seed in an app: the operator's files from the 25 words,
// exactly as `sigelo-agent keeper --from-words` writes them, and this device as the first FULL device
// of a new device list holding the seat (`device seat init`), or as a standby when the human says the
// seat is on another device. No network, no storage and no clock here: the page (apps/web/seed.mjs)
// seals what this returns, the tests compare it with the CLI's files.
//
//   checkWords(text, lang?)     → { count, ok, error, bad, candidates?, names? }   live, for the form: the first word in
//                                 none of Monero's lists (by position, never echoed), then the checksum; words two
//                                 languages decode: candidates (their codes) and names, to ask which (then lang: that
//                                 list alone, as Monero's explicit language)
//   wordsInLanguage(text, to, from?) → the same 25 words in Monero list `to` (design/words-l10n.md W2: shown in the app's
//                                 language; kept in English); read in any of the twelve, or `from` only
//   parseRestore(text, now)     → {} | { restore_height } | { restore_date }   the height-or-date field
//   restoreFromWords(text, o)   → { identity, keeper, device, list, notes, did, worker }   o.lang: the words' list (a tie)
//       identity  me.local.json: operatorIdentity(S, 0) (apps/contact/enrol.mjs), `derived` marked
//       keeper    me.local.keeper.json: sigelo-keeper-hot/0, keeper j (1), root_hex = K_j, the seed's
//                 recovery commitment, `created` (the UTC day), the wallet metadata `net` and
//                 `restore_height` | `restore_date`, workers {0: this device}, me {n, did, original}
//       device    worker 0 of K_j, rotation 0, attested by the operator for DEVICE_DAYS (the file
//                 `device seat init` writes into the agents' directory)
//       list      seat "here": the signed sigelo-devices/1 list, seq 1, this device FULL, seat epoch 1;
//                 seat "elsewhere": null (the seat's list is on the other device)
//       notes     me.local.seat.json: { v, here: {name, did, worker}, imported: 1 } or, elsewhere,
//                 { v, here, elsewhere: true, entry } (the list entry `takeSeat` signs later)
//   restoreFromRoot(S, o)       the same from the 32-byte root (a new identity, apps/contact/create.mjs); S stays the caller's
//   takeSeat(notes, identity, now, list?) → { list, notes }   standby → seat: the list naming this device; with the
//                                 list this device has from the seat, at its seq + 1 and seat epoch + 1 (the other devices
//                                 take it); without one, epoch 1 (`seat take --force` semantics; the caller warns first)
//   takeSeatBack(notes, list, identity, now) → { list, notes, fresh: true }   a device that held the seat and lost it (the
//                                 list here names another holder) takes it back: the list at seq + 1, its devices kept,
//                                 the seat epoch + 1 naming it; fresh: every session afresh at the start (`seat take --force`
//                                 with no snapshot imported); the old seat hands over when it comes back
//
// From the vault (multi-device M4, design §4: the parked copy at the relay, device.mjs SGV1, vault.mjs):
//   vaultAccess(text, o)        → { reader, topic, operator, j, open(parts, now), take(body, o), drop() }: V_j's identity (to log
//                                 in and read the topic), and the words' S kept in this closure until drop() (or take)
//       open(parts, now)        → { body, list, offer } the newest whole copy among the parts read, opened with R_j, its list
//                                 verified under the operator's chain (rotations 0 to OP_ROTATIONS of the words); offer:
//                                 restoreOffer of that list; null when no whole copy is among them
//       take(body, o)           → restoreFromWords' files with the seat taken here: the operator at the rotation that signed
//                                 the list, the roster from the snapshot's, this device worker max + 1 (FULL), the list at
//                                 seat epoch + 1, the notes imported at that epoch; snapshot: the sealed SGS1 bytes, files:
//                                 its opened texts (an app writes them), records: the copy's. o: { name, relay, net, restore, now }
//   vaultAccessRoot(S, o)       the same from the root S (a copy kept; S stays the caller's)
//   restoreOffer(list, now, recentS)  → { holder, seen, recent, hour, offers }: the seat seen within recentS (a day): both,
//                                 "add" first ("Add this phone from <A>"), then "take"; else "take" only; hour: within the
//                                 hour, take needs a second confirm (decision G)
// S, K_j and the operator key are zeroed before return; the words are never kept. What stays in the
// files is what the CLI writes (the identity's secret and K_j as hex).
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { did as didOf, sign as signWith } from 'sigelo';
import { keeperRoot, mnemonicFromRoot, recoveryCommitment, rootFromMnemonic } from 'sigelo/dist/keys.js';
import { listsOf, mnemonicLanguage } from './mnemonic-langs.mjs';
import { scReduce32 } from 'sigelo/dist/monero.js';
import { DEVICE_DAYS, KEEPER_V, VAULT_I, checkList, checkName, nextSeat, openNewestVault, openSnapshot, signList, vaultTopic } from './device.mjs';
import { operatorAttestation, operatorChain, operatorIdentity, workerChain, workerIdentity } from './enrol.mjs';
import { checkRelay } from './invite.mjs';
import { checkNow, fail } from './kdf.mjs';

export const WORD_COUNT = 25, KEEPER_J = 1, NETS = Object.freeze(['mainnet', 'stagenet']), SEATS = Object.freeze(['here', 'elsewhere']);
export const SEAT_LOCAL_V = 'sigelo-seat-local/1';
// Monero's first block (2014-04-18): no wallet is older. A height above this is not a Monero height.
const FIRST_DAY = Date.UTC(2014, 3, 18), HEIGHT_MAX = 2 ** 31 - 1;
// A word is in one of Monero's twelve lists (English only with sigelo 0.1.24), whole or as exactly its prefix (mnemonic-langs.mjs).
const inList = (w) => listsOf(w).length > 0;
const split = (text) => String(text ?? '').trim().split(/[\s\u0085]+/u).filter(Boolean);
const day = (now) => new Date(now * 1000).toISOString().slice(0, 10);

/** The words as typed so far: their count, the first one not in the list (`lang`'s, when given), and, at 25, the checksum. */
export function checkWords(text, lang) {
  if (lang !== undefined && lang !== null) mnemonicLanguage(lang);
  const one = lang !== undefined && lang !== null, words = split(text), at = words.findIndex((w) => (one ? !listsOf(w).includes(lang) : !inList(w)));
  if (at >= 0) return { count: words.length, ok: false, bad: at + 1, error: one ? `word ${at + 1} is not in the Monero ${mnemonicLanguage(lang).english} word list` : `word ${at + 1} is not in the Monero word list` };
  if (words.length < WORD_COUNT) return { count: words.length, ok: false, bad: null, error: null };
  if (words.length > WORD_COUNT) return { count: words.length, ok: false, bad: null, error: `${words.length} words: a Monero seed has ${WORD_COUNT}` };
  try { rootFromMnemonic(words.join(' '), one ? lang : undefined).fill(0); } catch (e) {
    // Two languages both decode them (keys.ts MnemonicAmbiguous): named, never guessed; the form asks which (lang).
    if (e?.candidates) return { count: WORD_COUNT, ok: false, bad: null, error: `these words are valid in more than one language (${e.candidates.map((c) => mnemonicLanguage(c).name).join(', ')}): say which`, candidates: [...e.candidates], names: e.candidates.map((c) => mnemonicLanguage(c).name) };
    return { count: WORD_COUNT, ok: false, bad: null, error: /mixes alphabets/.test(e.message) ? 'a word mixes alphabets' : /checksum/.test(e.message) ? 'the checksum (the 25th word) does not match: a word is mistyped or out of order'
      : 'these words are not a seed this app can restore (not a canonical Monero seed)' };
  }
  return { count: WORD_COUNT, ok: true, bad: null, error: null };
}

/** The 25 words in Monero list `to`, from the words in any list (or `from` only): checked first, S zeroed. */
export function wordsInLanguage(text, to, from) {
  mnemonicLanguage(to);
  const c = checkWords(text, from);
  if (!c.ok) fail('restore_words', c.error ?? `${c.count} of ${WORD_COUNT} words`);
  const S = rootFromMnemonic(split(text).join(' '), from ?? undefined);
  try { return mnemonicFromRoot(S, to); } finally { S.fill(0); }
}

/** The "restore height or date" field: digits = a block height, YYYY-MM-DD = a UTC day; empty = neither. */
export function parseRestore(text, now) {
  const t = String(text ?? '').trim();
  if (t === '') return {};
  if (/^\d{1,10}$/.test(t)) {
    const h = Number(t);
    if (h > HEIGHT_MAX) fail('restore_height', `${t} is not a block height`);
    return { restore_height: h };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t), at = m && Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!m || new Date(at).toISOString().slice(0, 10) !== t) fail('restore_date', 'a block height (digits) or a date as YYYY-MM-DD');
  if (at < FIRST_DAY) fail('restore_date', `${t} is before Monero's first block (2014-04-18)`);
  if (now !== undefined && at > checkNow(now) * 1000) fail('restore_date', `${t} is in the future`);
  return { restore_date: t };
}

function checkMeta(restore) {
  const keys = Object.keys(restore ?? {});
  if (keys.length > 1 || keys.some((k) => !['restore_height', 'restore_date'].includes(k))) fail('restore', 'restore: {} or one of restore_height, restore_date');
  if (keys[0] === 'restore_height' && !(Number.isSafeInteger(restore.restore_height) && restore.restore_height >= 0 && restore.restore_height <= HEIGHT_MAX)) fail('restore_height', 'a block height');
  if (keys[0] === 'restore_date') parseRestore(restore.restore_date);
  return restore ?? {};
}

/**
 * The operator's files from the 25 words (see the header). o: { name (this device, devices.md names),
 * relay (the host its attestation names), net, restore ({} | {restore_height} | {restore_date}),
 * seat ("here" | "elsewhere"), now (unix seconds), j (the keeper index, 1; never 0) }.
 */
export function restoreFromWords(text, o = {}) {
  checkOptions(o);
  const c = checkWords(text, o.lang);
  if (!c.ok) fail('restore_words', c.error ?? `${c.count} of ${WORD_COUNT} words`);
  let S = null;
  try {
    S = rootFromMnemonic(split(text).join(' '), o.lang ?? undefined);
    return derive(S, o);
  } catch (e) {
    // Never a message that could carry a word: the words were checked above, anything else is ours.
    if (e?.check) throw e;
    return fail('restore', `the restore failed (${e?.constructor?.name ?? 'error'})`);
  } finally { S?.fill(0); }
}

/**
 * The same files from the root S itself (32 bytes, canonical), for a new identity made on the device
 * (apps/contact/create.mjs): S is the caller's to zero. o as restoreFromWords.
 */
export function restoreFromRoot(S, o = {}) {
  checkOptions(o);
  if (!(S instanceof Uint8Array) || S.length !== 32 || !canonical(S)) fail('restore', 'a canonical root of 32 bytes (0 < S < l)');
  try { return derive(S, o); } catch (e) {
    if (e?.check) throw e;
    return fail('restore', `the derivation failed (${e?.constructor?.name ?? 'error'})`);
  }
}

// 0 < S < l, as keys.ts: only then is a wallet's spend key S itself, so the words a wallet shows are S's.
const canonical = (S) => { const r = scReduce32(S); try { return r.every((x, i) => x === S[i]) && S.some((x) => x !== 0); } finally { r.fill(0); } };

function checkOptions({ name, relay, net = 'mainnet', restore = {}, seat = 'here', now, j = KEEPER_J } = {}) {
  checkNow(now); checkName(name); checkRelay(relay);
  if (!NETS.includes(net)) fail('restore_net', `net: ${NETS.join(' or ')}`);
  if (!SEATS.includes(seat)) fail('restore_seat', `seat: ${SEATS.join(' or ')}`);
  if (!Number.isSafeInteger(j) || j < 1) fail('restore', 'keeper: 1 or more (K_0 is the ceremony\'s agents\' keeper)');
  checkMeta(restore);
}

function derive(S, { name, relay, net = 'mainnet', restore = {}, seat = 'here', now, j = KEEPER_J }) {
  const meta = restore ?? {};
  let K = null, secret = null;
  try {
    const identity = operatorIdentity(S, 0), original = didOf(identity.genesis), recovery = recoveryCommitment(S);
    K = keeperRoot(S, j);
    secret = hexToBytes(identity.secret);
    const w = workerChain(K, 0, 0, recovery);
    w.secret.fill(0);
    const attestation = operatorAttestation({ secret, iss: original, sub: w.original, relay, now, days: DEVICE_DAYS });
    const device = workerIdentity({ K, i: 0, n: 0, recovery, attestation, issuer: identity.genesis });
    const keeper = { v: KEEPER_V, keeper: j, root_hex: bytesToHex(K), recovery, created: day(now), net, ...meta,
      workers: { 0: { name, n: 0, did: w.did, original: w.original, placed: 'device', rank: 'full', via: 'here', at: now, attestation, until: attestation.body.exp } },
      me: { n: 0, did: original, original } };
    const entry = { name, worker: 0, did: w.original, rank: 'full', added: now, by: original }, here = { name, did: w.original, worker: 0 };
    const list = seat === 'here' ? signList({ operator: original, seq: 1, iat: now, devices: [entry], seat: nextSeat(undefined, w.original, now) }, (b) => signWith(secret, b)) : null;
    const notes = list ? { v: SEAT_LOCAL_V, here, imported: 1 } : { v: SEAT_LOCAL_V, here, elsewhere: true, entry };
    return { identity, keeper, device, list, notes, did: original, worker: w.original };
  } finally { K?.fill(0); secret?.fill(0); }
}

/**
 * A standby restored device takes the seat, signed by the operator key in `identity`. With the list this device has from
 * the seat (verified under your chain): the list at seq + 1, its devices kept, this device FULL in it, the seat epoch + 1, a
 * list the other devices take (the old seat stands by once it reads it). Without one: a list of its own, epoch 1.
 */
export function takeSeat(notes, identity, now, list = null) {
  checkNow(now);
  if (notes?.v !== SEAT_LOCAL_V || !notes.elsewhere || !notes.entry) fail('seat_here', 'this device holds the seat already, or was not restored as a standby');
  const original = didOf(identity.genesis);
  if (notes.entry.by !== original) fail('seat_here', 'the seat notes are another operator\'s');
  if (list) checkList(list, { keys: [identity.genesis.key, ...(identity.rotations ?? []).map((r) => r.next_genesis.key)], operator: original });
  const secret = hexToBytes(identity.secret);
  try {
    const entry = { ...notes.entry, added: now };
    let devices = [entry];
    if (list) {
      const mine = list.devices.find((d) => d.did === entry.did), other = list.devices.find((d) => d.worker === entry.worker && d.did !== entry.did);
      if (mine?.revoked !== undefined) fail('device_seat', 'this device is revoked in your device list: restore it again');
      if (!mine && other) fail('device_index', `index ${entry.worker} is ${other.name}'s in your device list: add this device from the seat instead`);
      devices = mine ? list.devices.map((d) => (d === mine ? { ...d, rank: 'full' } : d)) : [...list.devices, entry];
    }
    const next = signList({ operator: original, seq: (list?.seq ?? 0) + 1, iat: now, devices, seat: nextSeat(list?.seat, entry.did, now) }, (b) => signWith(secret, b));
    return { list: next, notes: { v: SEAT_LOCAL_V, here: notes.here, imported: next.seat.epoch } };
  } finally { secret.fill(0); }
}

/** The seat taken back by a device that held it (see the header); seat_here when it holds it, device_seat when not FULL there. */
export function takeSeatBack(notes, list, identity, now) {
  checkNow(now);
  const original = didOf(identity.genesis), here = notes?.here;
  if (notes?.v !== SEAT_LOCAL_V || notes.elsewhere || typeof here?.did !== 'string') fail('seat_here', 'this device was not the seat: takeSeat');
  checkList(list, { keys: [identity.genesis.key, ...(identity.rotations ?? []).map((r) => r.next_genesis.key)], operator: original });
  if (!list.seat || list.seat.holder === here.did) fail('seat_here', 'this device holds the seat already');
  const e = list.devices.find((d) => d.did === here.did && d.revoked === undefined);
  if (!e || e.rank !== 'full') fail('device_seat', 'this device is not a live FULL device of the list: the seat goes to one only');
  const secret = hexToBytes(identity.secret);
  try {
    const next = signList({ operator: original, seq: list.seq + 1, iat: now, devices: list.devices, seat: nextSeat(list.seat, here.did, now) }, (b) => signWith(secret, b));
    return { list: next, notes: { v: SEAT_LOCAL_V, here, imported: next.seat.epoch }, fresh: true };
  } finally { secret.fill(0); }
}

// ---------------------------------------------------------------- from the vault (multi-device M4)

// The rotations of the words' operator a copy's list may be signed at (derived ones: keeper --from-words --rotate-me).
export const OP_ROTATIONS = 8;
export const RECENT_S = 86400, HOUR_S = 3600;
const fromB64 = (s) => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };

/** What a restore offers for the list of a copy (its seat's `seen`, else the list's iat): see the header. */
export function restoreOffer(list, now, recentS = RECENT_S) {
  const holder = list?.seat ? list.devices.find((d) => d.did === list.seat.holder) : null;
  if (!holder) return { holder: null, seen: null, recent: false, hour: false, offers: ['take'] };
  const seen = Number.isSafeInteger(holder.seen) ? holder.seen : list.iat, ago = now - seen;
  return { holder: holder.name, seen, recent: ago < recentS, hour: ago < Math.min(HOUR_S, recentS), offers: ago < recentS ? ['add', 'take'] : ['take'] };
}

/** The vault of the words (see the header): o { j (the keeper, 1), now, recentS, lang (the words' list: a tie) }. The caller calls drop() (take does). */
export function vaultAccess(text, o = {}) {
  const c = checkWords(text, o.lang);
  if (!c.ok) fail('restore_words', c.error ?? `${c.count} of ${WORD_COUNT} words`);
  return access(rootFromMnemonic(split(text).join(' '), o.lang ?? undefined), o);
}
/** The same from the root S (32 bytes, canonical; a copy is kept, S stays the caller's to zero). */
export function vaultAccessRoot(S, o = {}) {
  if (!(S instanceof Uint8Array) || S.length !== 32 || !canonical(S)) fail('restore', 'a canonical root of 32 bytes (0 < S < l)');
  return access(Uint8Array.from(S), o);
}
function access(S0, { j = KEEPER_J, recentS = RECENT_S } = {}) {
  if (!Number.isSafeInteger(j) || j < 1) fail('restore', 'keeper: 1 or more');
  let S = S0, K = keeperRoot(S, j);
  const recovery = recoveryCommitment(S), original = didOf(operatorIdentity(S, 0).genesis);
  const v = workerChain(K, VAULT_I, 0, recovery), reader = { v: 'sigelo/0', secret: bytesToHex(v.secret), genesis: v.genesis, rotations: v.rotations, attestations: [], issuers: [] };
  v.secret.fill(0);
  const topic = vaultTopic(K), alive = () => S ?? fail('restore', 'the words were dropped: type them again');
  let signedAt = 0;
  const api = {
    reader, topic, operator: original, j,
    open(parts, now) {
      alive();
      const keys = Array.from({ length: OP_ROTATIONS + 1 }, (_, n) => { const x = operatorChain(S, n); x.secret.fill(0); return { n, key: (x.rotations.at(-1)?.next_genesis ?? x.genesis).key }; });
      let hit;
      // The newest copy that opens and whose list your identity signed: a part that does not open (written by anyone who
      // knows the topic) is passed over, so it cannot hide the genuine copy (device.mjs openNewestVault).
      const w = openNewestVault(parts, K, { operator: original, accept: (b) => {
        hit = keys.find((k) => { try { checkList(b.devices, { keys: [k.key], operator: original }); return true; } catch { return false; } });
        if (!hit) fail('device_vault_list', 'the copy\'s device list is not signed by your identity: not taken');
      } });
      if (!w) return null;
      const body = w.body;
      signedAt = hit.n;
      return { body, list: body.devices, offer: restoreOffer(body.devices, now, recentS) };
    },
    take(body, o) {
      alive();
      try { return takeHere(S, K, body, { ...o, j, n: signedAt }); } finally { api.drop(); }
    },
    drop() { S?.fill(0); K?.fill(0); S = null; K = null; },
  };
  return api;
}

// The seat taken here from a copy: the files restoreFromWords writes, with the copy's roster, list and snapshot.
function takeHere(S, K, body, { name, relay, net = 'mainnet', restore = {}, now, j, n }) {
  checkOptions({ name, relay, net, restore, now, j });
  const recovery = recoveryCommitment(S), identity = operatorIdentity(S, n), original = didOf(identity.genesis), meta = restore ?? {};
  const list0 = body.devices;
  let files = null, roster = {};
  const snapshot = typeof body.snapshot === 'string' ? fromB64(body.snapshot) : null;
  if (snapshot) {
    files = openSnapshot(snapshot, K, { operator: original }).files;
    try { roster = JSON.parse(files.roster ?? '{}') ?? {}; } catch { roster = {}; }
  }
  if (list0.devices.some((d) => d.name === name && d.revoked === undefined)) fail('device_name', `${name} is a device of your list already: another name for this one`);
  const used = [...Object.keys(roster).map(Number), ...list0.devices.map((d) => d.worker)].filter((i) => Number.isSafeInteger(i) && i !== VAULT_I);
  const i = used.length ? Math.max(...used) + 1 : 0;
  const secret = hexToBytes(identity.secret);
  try {
    const cur = didOf(identity.rotations.at(-1)?.next_genesis ?? identity.genesis), w = workerChain(K, i, 0, recovery);
    w.secret.fill(0);
    const attestation = operatorAttestation({ secret, iss: cur, sub: w.original, relay, now, days: DEVICE_DAYS });
    const device = workerIdentity({ K, i, n: 0, recovery, attestation, issuer: identity.rotations.at(-1)?.next_genesis ?? identity.genesis });
    const workers = {};
    for (const [k, x] of Object.entries(roster)) if (x && typeof x === 'object') workers[k] = x;
    workers[i] = { name, n: 0, did: w.did, original: w.original, placed: 'device', rank: 'full', via: 'here', at: now, attestation, until: attestation.body.exp };
    const keeper = { v: KEEPER_V, keeper: j, root_hex: bytesToHex(K), recovery, created: day(now), net, ...meta, workers, me: { n, did: cur, original } };
    const entry = { name, worker: i, did: w.original, rank: 'full', added: now, by: cur, seen: now };
    const list = signList({ operator: original, seq: list0.seq + 1, iat: now, devices: [...list0.devices, entry], seat: nextSeat(list0.seat, w.original, now) }, (b) => signWith(secret, b));
    const notes = { v: SEAT_LOCAL_V, here: { name, did: w.original, worker: i }, imported: list.seat.epoch, restored: now };
    return { identity, keeper, device, list, notes, did: original, worker: w.original, snapshot, files, records: body.records };
  } finally { secret.fill(0); }
}
