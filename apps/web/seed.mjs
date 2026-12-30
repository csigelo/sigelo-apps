// SPDX-License-Identifier: AGPL-3.0-only
// Restore from seed (pass A9; Monerujo's restore as the model): the first run's
// second choice (its screens: welcome.mjs). The 25 words make this app's operator identity and keeper root K_1, the files
// `sigelo-agent keeper --from-words` writes (apps/contact/restore.mjs), sealed at once: in the Android app
// under the FULL keystore key (the phone screen lock or biometric), in a browser under a WebCrypto key
// it cannot export. The words are never written anywhere and never shown again (no "show seed").
//
//   restoreInto(platform, fields)   derive, seal, write; the network held from the first word to the
//                                   last commit (platform-web.mjs holdNetwork) → { did, worker, seat };
//                                   no height and no date → restore_height 0 (the birth is unknown)
//   seatOf(platform, identity)      the router's seat: { info, take, here, restored } from the files below
//
// Files (as the CLI keeps them beside me.local.json): identity.{sealed|keystore}, keeper.{sealed|keystore},
// app/me.local.devices.json (the signed list; seat here only), app/me.local.seat.json (the seat notes),
// app/settings.json ({ mode: { kind: 'full', standby }, restored: { on, keeper, net, created? } }); created: a new identity
// made here (create.mjs), whose words the human wrote down at its review screen.
//   writeOperator(platform, r, o)   seal and write the files above (restoreInto's, and create.mjs's)
//   keeperOf(platform)              the router's keeper: { load, save } of the sealed keeper, or null when this app holds none
// From the sealed copy at the relay (multi-device M4, design §4; apps/contact/vault.mjs, restore.mjs vaultAccess):
//   readCopy(platform, words, o)    V_j logs in with the words alone and reads the topic (before the network is held: nothing of
//                                   the operator is derived yet) → { acc, got }: got { body, list, offer } or null (no copy).
//                                   The read takes the copy off the relay: the seat that stays (add) or this one (take) writes it again
//   restoreTaken(platform, acc, body, fields)  the seat taken here: restoreInto's files with the copy's list (epoch + 1), roster
//                                   and records, the snapshot's files (contacts, sessions, groups, the page's data) into this
//                                   app's, every session afresh at the first start (backup.mjs FRESH), and the copy marked to
//                                   be written again (VAULT, pending) once the page runs: seatOf's copy(carrier)
import { did as didOf } from 'sigelo';
import { Carrier, DEFAULT_RELAY, pathsFor } from './vendor/contact/carrier.mjs';
import { checkList, sealSnapshot, sealVault, snapshotBody, vaultBody, vaultTopic } from './vendor/contact/device.mjs';
import { enrolPath } from './vendor/contact/enrol.mjs';
import { groupsPath } from './vendor/contact/group.mjs';
import { groups2Path } from './vendor/contact/group2.mjs';
import { restoreFromWords, takeSeat, takeSeatBack, vaultAccess } from './vendor/contact/restore.mjs';
import { emptyStore, merge, readStore, wire } from './vendor/contact/sync.mjs';
import { publishVault, readVault } from './vendor/contact/vault.mjs';
import { FRESH } from './backup.mjs';
import { holdNetwork, loadSealed, saveSealed } from './platform-web.mjs';
import { IDENTITY, presetRelay } from './router.mjs';

export const SETTINGS = 'app/settings.json', LIST = 'app/me.local.devices.json', NOTES = 'app/me.local.seat.json', VAULT = 'app/me.local.vault.json';
const BASE = 'app/me.local', READER = 'app/vault-reader.json';
// The snapshot's files (device.mjs SNAP_FILES) where this app keeps them (the CLI's names beside its identity file).
const WHERE = () => { const p = pathsFor(IDENTITY); return { carrier: p.state, contacts: p.store, ui: `${BASE}.ui.json`, enrol: enrolPath(IDENTITY), records: `${BASE}.records.json`, groups: groupsPath(IDENTITY), groups2: groups2Path(IDENTITY), history: `${BASE}.history.jsonl` }; };
const hexBytes = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const b64 = (b) => { let t = ''; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(t); };
const envOf = (platform) => Object.fromEntries(Object.entries(platform.env ?? {}).filter(([k, v]) => v !== undefined && v !== null && ['endpoints', 'retentionDays'].includes(k)));
const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
const readJson = (files, name) => { const b = files.read(name); if (b === null) return null; try { return JSON.parse(new TextDecoder().decode(b)); } catch { return null; } };

/**
 * The restore: fields { words, name, relay, net, restore ({} | {restore_height} | {restore_date}), seat
 * ("here" | "elsewhere"), now, lang (the words' Monero list, when two decode them) }. Nothing reaches the network until both sealed files are committed.
 */
export async function restoreInto(platform, { words, name, relay, net = 'mainnet', restore = {}, seat = 'here', now = Math.floor(Date.now() / 1000), lang }) {
  const release = holdNetwork();
  try {
    const host = String(relay ?? '').trim().toLowerCase() || DEFAULT_RELAY;
    // No height and no date: the wallet's birth is unknown, so its scan starts at block 0. Never `created`
    // (the day of this restore), which a wallet restore would read as the birth and miss older payments.
    const from = Object.keys(restore ?? {}).length ? restore : { restore_height: 0 };
    const r = restoreFromWords(words, { name, relay: host, net, restore: from, seat, now, ...(lang && { lang }) });
    await writeOperator(platform, r, { host, net, seat });
    return { did: r.did, worker: r.worker, seat };
  } finally { release(); }
}

/**
 * The operator's files (apps/contact/restore.mjs's, from the words or a new root) into the app: the identity
 * and the keeper sealed under the FULL key, the list and the seat notes plain, the settings ({ created:
 * true } for a new identity made here, create.mjs), then one flush. The caller holds the network.
 */
export async function writeOperator(platform, r, { host, net, seat = 'here', created = false }) {
  presetRelay(platform.files, host);
  const id = enc(r.identity), keeper = enc(r.keeper);
  try {
    await saveSealed(platform, 'identity', id, undefined, { full: true });
    await saveSealed(platform, 'keeper', keeper, undefined, { full: true });
  } finally { id.fill(0); keeper.fill(0); }
  if (r.list) platform.files.write(LIST, enc(r.list));
  platform.files.write(NOTES, enc(r.notes));
  platform.files.write(SETTINGS, enc({ mode: { kind: 'full', standby: seat !== 'here' }, restored: { on: r.keeper.created, keeper: r.keeper.keeper, net, ...(created && { created: true }) } }));
  await platform.flush();
}

/** The sealed keeper (a restore's or a create's) for the router's Agents: opened per use, resealed under the FULL key on a change. */
export function keeperOf(platform) {
  if (platform.files.read('keeper.sealed') === null && platform.files.read('keeper.keystore') === null) return null;
  return { load: () => loadSealed(platform, 'keeper'), save: (bytes) => saveSealed(platform, 'keeper', bytes, undefined, { full: true }) };
}

/** The seat of a restored app, for the router (router.mjs `seat`); null when it was not restored from seed. */
export function seatOf(platform, identity) {
  const { files } = platform;
  if (readJson(files, NOTES) === null) return null;
  const info = () => {
    const n = readJson(files, NOTES);
    if (!n) return null;
    if (n.elsewhere) return { holder: 'another device', epoch: null, here: false };
    const s = identity(), l = readJson(files, LIST);
    try { checkList(l, { keys: [s.genesis.key, ...(s.rotations ?? []).map((x) => x.next_genesis.key)], operator: didOf(s.genesis) }); } catch { return null; }
    if (!l.seat) return null;
    return { holder: l.devices.find((d) => d.did === l.seat.holder)?.name ?? l.seat.holder, epoch: l.seat.epoch, here: l.seat.holder === n.here?.did };
  };
  return {
    info,
    async take(now) {
      // A spare restored as a standby (takeSeat: from the list the seat sent here, when one came, so the seat moves rather
      // than a second one starting); a device that held the seat and lost it: back, every session afresh.
      const n = readJson(files, NOTES), r = n?.elsewhere ? takeSeat(n, identity(), now, readJson(files, LIST)) : takeSeatBack(n, readJson(files, LIST), identity(), now), set = readJson(files, SETTINGS) ?? {};
      files.write(LIST, enc(r.list));
      files.write(NOTES, enc(r.notes));
      if (r.fresh) files.write(FRESH, enc({ restored: now, taken: true }));
      files.write(SETTINGS, enc({ ...set, mode: { ...(set.mode ?? { kind: 'full' }), standby: false } }));
      await platform.flush();
      return { seat: r.list.seat, holder: r.notes.here.name };
    },
    /** This device as the keeper's roster has it: { name, did, worker } (the Agents list marks it "this device"). */
    here() { return readJson(files, NOTES)?.here ?? null; },
    /** After a take from the sealed copy: the copy written again over this carrier (copyAgain). */
    copy: (carrier) => copyAgain(platform, carrier, identity),
    /** The sealed copy as this app knows it (GET /api/devices/vault): { on, seq, at, size, parts } or null. */
    vault() { const v = readJson(files, VAULT); return v ? { on: v.on === true, seq: v.seq ?? null, at: v.at ?? null, size: v.size ?? null, parts: v.parts ?? null } : null; },
    restored() {
      const s = readJson(files, SETTINGS)?.restored;
      return s ? { on: s.on, keeper: s.keeper, seat: info()?.here ? 'here' : 'elsewhere', ...(s.created && { created: true }) } : null;
    },
  };
}

// ---------------------------------------------------------------- the sealed copy (multi-device M4)

/** V_j's read of the topic over this platform's network: a carrier of its own (files apart, removed after). → the parts. */
async function netRead({ platform, reader, relay, topic }) {
  const p = pathsFor(READER), secret = hexBytes(reader.secret);
  const c = new Carrier({ identity: () => ({ secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: reader.genesis, rotations: reader.rotations, bindings: [], attestations: [], issuers: [] } }),
    ...p, ...envOf(platform), relay, platform, keep: true });
  try { return await readVault(c, { relay, topic, consume: false }); } finally {
    await c.stop().catch(() => {});
    secret.fill(0);
    for (const f of [p.store, p.state, `${p.state}.lock`]) platform.files.remove(f);
  }
}

/** The copy read with the words (see the header). o: { relay, now, read (tests: a function as netRead), lang (a tie) }. → { acc, got }. */
export async function readCopy(platform, words, { relay, now = Math.floor(Date.now() / 1000), read = netRead, lang } = {}) {
  const acc = vaultAccess(words, lang ? { lang } : {}), host = String(relay ?? '').trim().toLowerCase() || platform.env?.relay || DEFAULT_RELAY;
  try {
    const parts = await read({ platform, reader: acc.reader, relay: host, topic: acc.topic });
    return { acc, got: acc.open(parts, now) };
  } catch (e) { acc.drop(); throw e; }
}

/** The seat taken here from the copy (see the header): fields { name, relay, net, restore, now }. → { did, worker, seat, devices }. */
export async function restoreTaken(platform, acc, body, { name, relay, net = 'mainnet', restore = {}, now = Math.floor(Date.now() / 1000) }) {
  const release = holdNetwork();
  try {
    const host = String(relay ?? '').trim().toLowerCase() || DEFAULT_RELAY, from = Object.keys(restore ?? {}).length ? restore : { restore_height: 0 };
    const r = acc.take(body, { name, relay: host, net, restore: from, now });
    await writeOperator(platform, r, { host, net, seat: 'here' });
    const where = WHERE(), te = new TextEncoder();
    for (const [k, f] of Object.entries(where)) {
      const t = r.files?.[k];
      // '{}': the CLI's stand-in for a carrier state or contact store the seat did not have yet: absent here too.
      if (typeof t === 'string' && !(t === '{}' && (k === 'carrier' || k === 'contacts'))) platform.files.write(f, te.encode(t));
    }
    if (typeof r.files?.records !== 'string' && r.records.length) {
      const st = emptyStore(r.did);
      merge(st, r.records, { now, order: r.list.devices.map((d) => d.did) });
      platform.files.write(where.records, te.encode(JSON.stringify(st)));
    }
    platform.files.write(FRESH, te.encode(JSON.stringify({ restored: now, from: 'copy' })));
    platform.files.write(VAULT, te.encode(JSON.stringify({ v: 'sigelo-vault-local/1', on: true, seq: body.seq, restored: now, pending: true, ...(r.list.seat && { epoch: r.list.seat.epoch }) })));
    await platform.flush();
    return { did: r.did, worker: r.worker, seat: 'here', devices: r.list.devices.length };
  } finally { release(); }
}

/**
 * The copy written again by this app once it holds the seat after a take (VAULT pending): the list, the records and a
 * snapshot of this app's files sealed under K_j, published as you. → its seq, or null (nothing pending). A failure stays
 * pending for the next start.
 */
async function copyAgain(platform, carrier, identity) {
  const { files } = platform, st = readJson(files, VAULT);
  if (!st?.pending) return null;
  const kb = await loadSealed(platform, 'keeper');
  let K, j;
  try { const k = JSON.parse(new TextDecoder().decode(kb)); K = hexBytes(k.root_hex); j = k.keeper; } finally { kb?.fill(0); }
  try {
    const l = readJson(files, LIST), me = identity(), operator = didOf(me.genesis), now = Math.floor(Date.now() / 1000), td = new TextDecoder(), texts = {};
    for (const [k, f] of Object.entries(WHERE())) { const b = files.read(f); if (b !== null && k !== 'history') texts[k] = td.decode(b); }
    texts.carrier ??= '{}'; texts.contacts ??= '{}'; texts.devices = JSON.stringify(l);
    const snap = sealSnapshot(snapshotBody({ operator, epoch: l.seat?.epoch ?? 1, seq: l.seq, iat: now, files: texts }), K);
    let records = [];
    try { records = Object.values(readStore(texts.records ?? '', { operator }).records).map(wire); } catch {}
    const seq = (st.seq ?? 0) + 1, parts = sealVault(vaultBody({ operator, j, seq, iat: now, devices: l, records, snapshot: b64(snap) }), K);
    const refused = await publishVault(carrier, { relay: carrier.relay, topic: vaultTopic(K), parts });
    if (refused.length) throw new Error(refused.map((x) => x.code).join(', '));
    files.write(VAULT, new TextEncoder().encode(JSON.stringify({ ...st, seq, at: now, size: parts.reduce((a, p) => a + p.length, 0), parts: parts.length, pending: false })));
    await platform.flush();
    return seq;
  } finally { K?.fill(0); }
}
