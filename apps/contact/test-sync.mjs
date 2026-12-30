// SPDX-License-Identifier: AGPL-3.0-only
// Own-device records (sync.mjs, multi-device M1): the merge (last writer wins, the ties, deletions and their
// 90 days), a device's edits to the seat and back (seq, ack, pending, re-sends), gaps (a state-ask since the
// last seq taken), state since 0 and since n, the caps refused (a record over 4 KiB, a sync over 64 KiB, a
// clock ahead), the seat's own files folded into records, and keys: no record carries one, so a SAFE device
// never receives a key, whatever the seat's files hold. Byte-for-byte vectors: test-device.mjs (sync-v1.json).
// Multi-device M2: agent/* and group/* refused from a device (sync_seat_only), the write-back a seat makes of a
// device's edits, mirror.mjs's shapes (Items, mirror, send, sent, fetch, handover) and standby.mjs over a fake carrier.
// M3: a standby's settings back to the seat; the never-synced ones refused; group items filed as kind group.
//   node apps/contact/test-sync.mjs   → ALL PASS (n)
import { createHash, randomBytes } from 'node:crypto';
import { canonicalize } from 'sigelo';
import * as D from './device.mjs';
import * as MI from './mirror.mjs';
import * as SB from './standby.mjs';
import * as SY from './sync.mjs';
import * as VA from './vault.mjs';
import { PICTURE_LABEL, makePage } from './page.mjs';

let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };
const checkOfAsync = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.constructor.name}: ${e.message}`; } };

// DIDs as the list has them (the shape only matters here).
const b58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const fakeDid = (n) => 'did:sigelo:z' + [...createHash('sha256').update(`did ${n}`).digest()].map((x) => b58[x % 58]).join('').slice(0, 44);
const OP = fakeDid(1), SEAT = fakeDid(2), PHONE = fakeDid(3), PAD = fakeDid(4), OUTSIDER = fakeDid(5), P = fakeDid(6), Q = fakeDid(7), R = fakeDid(8);
const order = [SEAT, PHONE, PAD];
const T = 1792000000;
const name = (n) => ({ k: `contact/${P}`, val: { name: n } });

// ================================================================ merge and ties
{
  const s = SY.emptyStore(OP);
  const won = SY.merge(s, [{ ...name('Pat'), t: T, by: PHONE }], { order, now: T });
  ok(won.length === 1 && s.records[`contact/${P}`].val.name === 'Pat', 'merge: a first record stands');
  ok(SY.merge(s, [{ ...name('Old'), t: T - 1, by: SEAT }], { order, now: T }).length === 0 && s.records[`contact/${P}`].val.name === 'Pat', 'merge: an older edit loses, even from the seat');
  ok(SY.merge(s, [{ ...name('Newer'), t: T + 1, by: PAD }], { order, now: T }).length === 1 && s.records[`contact/${P}`].val.name === 'Newer', 'merge: a newer edit wins, from the last device of the list');
  ok(SY.merge(s, [{ ...name('Tie-seat'), t: T + 1, by: SEAT }], { order, now: T }).length === 1 && s.records[`contact/${P}`].by === SEAT, 'tie: the same t, the device earlier in the list wins (the seat over the pad)');
  ok(SY.merge(s, [{ ...name('Tie-pad'), t: T + 1, by: PAD }], { order, now: T }).length === 0 && s.records[`contact/${P}`].val.name === 'Tie-seat', 'tie: the same t, a device later in the list loses');
  ok(SY.merge(s, [{ ...name('Outsider'), t: T + 1, by: OUTSIDER }], { order, now: T }).length === 0, 'tie: a DID not in the list loses to every listed one at the same t');
  const a = { ...name('Zed'), t: T + 1, by: SEAT }, b = { ...name('Abe'), t: T + 1, by: SEAT };
  ok(SY.wins(a, b, order) && !SY.wins(b, a, order), 'tie: the same t and device, the higher JCS wins, from either side');
  const x = SY.emptyStore(OP), y = SY.emptyStore(OP), recs = [{ ...name('A'), t: T, by: PAD }, { ...name('B'), t: T, by: PHONE }, { ...name('C'), t: T - 5, by: SEAT }, { ...name('D'), t: T, by: PHONE }];
  SY.merge(x, recs, { order, now: T }); SY.merge(y, [...recs].reverse(), { order, now: T });
  ok(canonicalize(x.records) === canonicalize(y.records), 'merge: the same answer in any order of arrival');
  ok(SY.merge(x, recs, { order, now: T }).length === 0, 'merge: taking the same records again changes nothing');
  // deletions
  const del = { k: `contact/${P}`, t: T + 10, by: PHONE, del: true, val: null };
  ok(SY.merge(x, [del], { order, now: T + 10 }).length === 1 && x.records[`contact/${P}`].del === true, 'deletion: del true wins by t like an edit');
  ok(SY.merge(x, [{ ...name('Back'), t: T + 9, by: SEAT }], { order, now: T + 10 }).length === 0, 'deletion: an older edit does not bring it back');
  ok(SY.prune(x, T + 10 + SY.TOMBSTONE_S - 1) === 0 && x.records[`contact/${P}`] && SY.prune(x, T + 11 + SY.TOMBSTONE_S) === 1 && !x.records[`contact/${P}`], 'deletion: kept 90 days, then dropped');
  ok(checkOf(() => SY.checkRecord({ ...del, val: { name: 'x' } })) === 'sync_record' && checkOf(() => SY.checkRecord({ ...del, del: false })) === 'sync_record', 'deletion: val null, del true or absent');
}

// ================================================================ the records' shapes, the clock, the caps
{
  const now = T;
  const bad = (r) => checkOf(() => SY.checkRecord(r, { now }));
  ok(bad({ k: 'contact/nobody', t: T, by: PHONE, val: {} }) === 'sync_record' && bad({ k: 'setting/relay_media', t: T, by: PHONE, val: { value: true } }) === 'sync_record'
    && bad({ k: 'setting/wallet', t: T, by: PHONE, val: { value: true } }) === 'sync_record' && bad({ k: 'thing/x', t: T, by: PHONE, val: {} }) === 'sync_record' && bad({ k: 'agent/01', t: T, by: PHONE, val: {} }) === 'sync_record',
    'keys of records: a DID where one goes; the settings that stay on a device (relay_media, wallet) are no records; no other kinds');
  ok(SY.LOCAL_SETTINGS.every((n) => bad({ k: `setting/${n}`, t: T, by: PHONE, val: { value: 1 } }) === 'sync_record') && SY.SETTINGS.every((n) => bad({ k: `setting/${n}`, t: T, by: PHONE, val: { value: 1 } }) === 'accepted'),
    'settings: relay, relays, seen, new_tier, new_presence, alerts, people go; the look, the lock, Stay connected, the wallet do not');
  ok(bad({ k: `contact/${P}`, t: T, by: PHONE, val: { name: 'x', colour: 'red' } }) === 'sync_record' && bad({ k: `contact/${P}`, t: T, by: PHONE, val: { name: 'x' }, extra: 1 }) === 'sync_record',
    'records: an unknown field in the value or the record is refused');
  ok(bad({ k: `contact/${P}`, t: T + SY.SKEW + 1, by: PHONE, val: { name: 'x' } }) === 'sync_time' && bad({ k: `contact/${P}`, t: T + SY.SKEW, by: PHONE, val: { name: 'x' } }) === 'accepted',
    'clock: a t more than 300 s ahead of the receiver is refused (sync_time): a wrong clock may not win every later edit');
  ok(bad({ k: `contact/${P}`, t: T, by: 'phone', val: { name: 'x' } }) === 'sync_record' && bad({ k: `contact/${P}`, t: 0, by: PHONE, val: { name: 'x' } }) === 'sync_record', 'records: by a DID, t unix seconds');
  const big = { k: `tag/${P}`, t: T, by: PHONE, val: { tags: Array.from({ length: 64 }, () => 'x'.repeat(64)) } };
  ok(bad(big) === 'sync_record_size' && bad({ ...big, val: { tags: Array.from({ length: 60 }, () => 'x'.repeat(60)) } }) === 'accepted', `cap: a record over ${SY.RECORD_MAX} bytes is refused (sync_record_size)`);
  const s = SY.emptyStore(OP);
  ok(checkOf(() => SY.merge(s, [{ ...name('ok'), t: T, by: PHONE }, big], { order, now })) === 'sync_record_size' && Object.keys(s.records).length === 0, 'cap: one bad record refuses the lot');
  const many = Array.from({ length: 400 }, (_, i) => ({ k: `read/${fakeDid(100 + i)}`, t: T, by: PHONE, val: { upto: i } }));
  const msg = { v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: many.map((r) => ({ ...r, val: { upto: r.val.upto }, k: r.k })) };
  const huge = { ...msg, records: Array.from({ length: 30 }, (_, i) => ({ k: `tag/${fakeDid(900 + i)}`, t: T, by: PHONE, val: { tags: Array.from({ length: 40 }, () => 'y'.repeat(60)) } })) };
  ok(checkOf(() => SY.readSync(huge)) === 'sync_size' && checkOf(() => SY.seatTake(SY.emptyStore(OP), huge, { from: PHONE, order, now })) === 'sync_size', `cap: a sync over ${SY.SYNC_MAX} bytes is refused (sync_size)`);
  const parts = SY.chunk(huge.records);
  ok(parts.length > 1 && parts.every((p) => new TextEncoder().encode(canonicalize({ ...msg, seq: 2 ** 40, ack: 2 ** 40, records: p })).length <= SY.SYNC_MAX) && parts.flat().length === huge.records.length,
    `cap: chunk cuts the same records into ${parts.length} syncs of at most 64 KiB each`);
  ok(checkOf(() => SY.readSync({ ...msg, records: msg.records.slice(0, 3) })) === 'accepted', 'a sync within the cap reads');
}

// ================================================================ keys: never in a record, so never on a SAFE device
{
  const secret = randomBytes(32).toString('hex'), pairKey = randomBytes(32).toString('hex'), mbKey = 'z' + Array.from({ length: 46 }, (_, i) => b58[(i * 5) % 58]).join('');
  // A contact as contacts() gives it, and as the store file has it: keys beside the fields.
  const contacts = [
    { name: 'Pat', did: P, current_did: P, revoked: false, relay: 'relay.sigelo.ai', fingerprint: 'apple brave cloud dune', pair: 'abc', ours: false, kin: null, tier: 'friend', presence: 'deny',
      pair_key: pairKey, current_key: mbKey, secret, session: { root: secret }, chain: [P] },
    { name: 'Phone', did: PHONE, current_did: PHONE, revoked: false, tier: 'own', pair: 'x', pair_key: pairKey },
    { name: 'Gone', did: R, current_did: R, revoked: true },
  ];
  const data = { settings: { new_tier: 'quiet', alerts: 'people', relay_media: true, wallet: true, currency: 'EUR', seen: false }, read: { [P]: 99 }, read_at: { [P]: 12, [R]: 3 }, tags: { [P]: ['work'] }, kind: { [P]: 'person' } };
  const roster = { 3: { name: 'scribe', did: Q, original: Q, n: 0, placed: 'remote', root: secret, attestation: { sig: secret } }, 4: { name: 'old', did: R, original: R, n: 0, placed: 'remote', revoked: T } };
  const groups = [{ gid: 'g1', name: 'Family', v: 2, home: 'relay.sigelo.ai', members: [{ did: P, role: 'owner' }, { did: Q, role: 'member' }], key: secret, epoch_key: pairKey }];
  const proj = SY.project({ contacts, data, roster, j: 1, groups, skip: [PHONE] });
  const text = canonicalize([...proj]);
  ok(!text.includes(secret) && !text.includes(pairKey) && !text.includes(mbKey) && !/"(pair_key|current_key|secret|session|root|key|epoch_key|attestation)"/.test(text),
    'project: the seat\'s contacts, roster and groups give records without any key (pair key, current key, secrets, session, group keys)');
  ok(proj.get(`contact/${P}`)?.name === 'Pat' && proj.get(`contact/${P}`).words === 'apple brave cloud dune' && proj.get(`contact/${P}`).kind === 'person' && proj.get(`contact/${P}`).paired === true
    && !proj.has(`contact/${PHONE}`) && !proj.has(`contact/${R}`), 'project: a live contact with its fields; own devices and forgotten contacts left out');
  ok(proj.get('setting/new_tier')?.value === 'quiet' && proj.get('setting/seen')?.value === false && !proj.has('setting/relay_media') && !proj.has('setting/wallet') && !proj.has('setting/currency'),
    'project: the shared settings; relay_media, the wallet and its currency stay on the device');
  ok(proj.get(`read/${P}`)?.upto === 12 && !proj.has(`read/${R}`) && proj.get(`tag/${P}`)?.tags[0] === 'work' && proj.get('agent/3')?.name === 'scribe' && proj.get('agent/3').j === 1 && !proj.has('agent/4')
    && proj.get('group/g1')?.kind === 2 && proj.get('group/g1').admins.join() === P, 'project: read marks, tags, own agents (a revoked one left out), groups (kind 2, admins)');
  // The seat's store, folded from those files, then the state a SAFE device gets.
  const seat = SY.emptyStore(OP);
  SY.fold(seat, proj, { by: SEAT, now: T, order });
  SY.forward(seat, Object.values(seat.records));
  const st = await SY.packState(SY.stateBody(seat, 0)), stText = canonicalize(await SY.openState(st.message, SY.inlineBytes(st.message)));
  ok(!stText.includes(secret) && !stText.includes(pairKey) && !stText.includes(mbKey) && !canonicalize(st.message).includes(secret), 'SAFE: the state the seat sends a device holds no key');
  // A record that smuggles one is refused wherever it is checked: built, taken by the seat, taken by a device.
  const smuggle = [
    { k: `contact/${P}`, t: T, by: PHONE, val: { name: secret } },
    { k: `contact/${P}`, t: T, by: PHONE, val: { name: 'Pat', pair_key: pairKey } },
    { k: `contact/${P}`, t: T, by: PHONE, val: { name: 'Pat', kin: { operator: P, key: mbKey } } },
    { k: 'setting/relays', t: T, by: PHONE, val: { value: [mbKey] } },
    { k: 'group/g1', t: T, by: PHONE, val: { name: 'x', home: '-----BEGIN PRIVATE KEY-----' } },
  ];
  ok(smuggle.every((r) => checkOf(() => SY.checkRecord(r)) === 'sync_key'), 'keys: a key as a value (hex, multibase, PEM) or a field named like one (pair_key, key) is refused (sync_key)');
  const dev = SY.emptyStore(OP);
  ok(smuggle.every((r) => checkOf(() => SY.takeSync(dev, { v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [r] }, { order, now: T })) === 'sync_key') && Object.keys(dev.records).length === 0,
    'SAFE: a sync carrying a key is refused at the device too; nothing kept');
  ok(smuggle.every((r) => checkOf(() => SY.seatTake(SY.emptyStore(OP), { v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [r] }, { from: PHONE, order, now: T })) === 'sync_key'),
    'keys: the seat refuses them from a device as well, so it never forwards one');
  const bad = await SY.packState({ seq: 1, since: 0, records: [smuggle[0]] });
  ok(await checkOfAsync(() => SY.openState(bad.message, SY.inlineBytes(bad.message))) === 'sync_key', 'SAFE: a state carrying a key does not open');
  ok(SY.looksLikeKey(secret) && SY.looksLikeKey(mbKey) && !SY.looksLikeKey(P) && !SY.looksLikeKey('relay.sigelo.ai') && !SY.looksLikeKey('apple brave cloud dune'), 'looksLikeKey: hex and multibase keys yes; DIDs, hosts and words no');
}

// ================================================================ a device and the seat: edits, acks, forwards, gaps, state
{
  const seat = SY.emptyStore(OP), phone = SY.emptyStore(OP), pad = SY.emptyStore(OP);
  SY.fold(seat, new Map([[`contact/${P}`, { name: 'Pat' }], ['setting/alerts', { value: 'all' }]]), { by: SEAT, now: T, order });
  let f = SY.forward(seat, Object.values(seat.records));
  ok(f.seq === 1 && f.messages.length === 1 && f.messages[0].records.length === 2, 'seat: its own records forwarded with seq 1');
  // Fresh devices ask for everything.
  const body = SY.stateBody(seat, 0), st = await SY.packState(body);
  for (const d of [phone, pad]) SY.takeState(d, await SY.openState(st.message, SY.inlineBytes(st.message)), { order, now: T, by: PHONE });
  ok(phone.peer === 1 && phone.records[`contact/${P}`].val.name === 'Pat' && pad.records['setting/alerts'].val.value === 'all', 'state since 0: a fresh device holds every record, the seat\'s seq noted');
  // The phone renames; the seat takes it and forwards to both.
  const e = SY.edit(phone, `contact/${P}`, { name: 'Patricia' }, { by: PHONE, now: T + 5, order });
  const out = SY.outgoing(phone, { by: PHONE });
  ok(e && out.length === 1 && out[0].seq === 1 && out[0].ack === 1 && phone.pending[`contact/${P}`] === 1, 'device: an edit pending, sent in a sync with its own seq 1 and ack 1 (the seat\'s seq it holds)');
  ok(D.readMessage(out[0]) === out[0] && checkOf(() => SY.seatTake(seat, out[0], { from: PAD, order, now: T + 5 })) === 'sync_by', 'seat: a record by another device than the sender is refused (sync_by)');
  const won = SY.seatTake(seat, out[0], { from: PHONE, order, now: T + 5 });
  f = SY.forward(seat, won);
  ok(won.length === 1 && seat.peers[PHONE] === 1 && f.seq === 2 && seat.records[`contact/${P}`].s === 2, 'seat: the edit merged, its seq noted, forwarded as seq 2');
  const toPhone = SY.forwardFor(seat, f.messages[0], PHONE), toPad = SY.forwardFor(seat, f.messages[0], PAD);
  ok(toPhone.ack === 1 && toPad.ack === 0 && toPhone.seq === 2, 'seat: each device gets its own ack');
  let r = SY.takeSync(phone, toPhone, { order, now: T + 6 });
  ok(r.gap === null && phone.peer === 2 && phone.ack === 1 && Object.keys(phone.pending).length === 0, 'device: the ack clears what it sent; no gap');
  r = SY.takeSync(pad, toPad, { order, now: T + 6 });
  ok(r.gap === null && pad.records[`contact/${P}`].val.name === 'Patricia', 'another device: the rename arrives');
  ok(SY.outgoing(phone, { by: PHONE }).length === 0, 'device: nothing pending, nothing sent');
  // Not acked: sent again with a new seq.
  SY.edit(pad, 'setting/alerts', { value: 'people' }, { by: PAD, now: T + 7, order });
  const s1 = SY.outgoing(pad, { by: PAD }), s2 = SY.outgoing(pad, { by: PAD });
  ok(s1[0].seq === 1 && s2[0].seq === 2 && s2[0].records[0].val.value === 'people', 'device: an edit not acked goes again in the next sync');
  SY.seatTake(seat, s2[0], { from: PAD, order, now: T + 8 });
  SY.seatTake(seat, s1[0], { from: PAD, order, now: T + 8 });
  ok(seat.peers[PAD] === 2 && seat.records['setting/alerts'].val.value === 'people', 'seat: syncs out of order or twice change nothing more');
  const ack = SY.ackFor(seat, PAD);
  ok(ack.seq === seat.seq && ack.records.length === 0, 'seat: an ack alone keeps its seq');
  r = SY.takeSync(pad, ack, { order, now: T + 9 });
  ok(r.gap === null && Object.keys(pad.pending).length === 0, 'device: an ack alone is no gap and clears what was sent');
  // A lost forward: the phone sees seq 4 after 2: a gap; it asks since 2 and gets what it missed.
  f = SY.forward(seat, [seat.records['setting/alerts']]);
  SY.fold(seat, new Map([[`contact/${P}`, { name: 'Pat' }], ['setting/alerts', { value: 'all' }], [`tag/${P}`, { tags: ['home'] }]]), { by: SEAT, now: T + 10, order });
  const f2 = SY.forward(seat, [seat.records[`tag/${P}`]]);
  ok(f.seq === 3 && f2.seq === 4 && seat.records[`contact/${P}`].val.name === 'Patricia', 'seat: its files unchanged for a value a device edited: the device\'s edit stands (fold sees no change)');
  r = SY.takeSync(phone, SY.forwardFor(seat, f2.messages[0], PHONE), { order, now: T + 10 });
  ok(r.gap === 2 && phone.peer === 4 && phone.records[`tag/${P}`] && !phone.records['setting/alerts']?.val?.value?.startsWith('p'), 'gap: seq 4 after 2: the device asks a state since 2');
  const since = SY.stateBody(seat, r.gap);
  ok(since.records.map((x) => x.k).sort().join() === ['setting/alerts', `tag/${P}`].sort().join(), 'state since 2: the records changed after seq 2 only');
  SY.takeState(phone, since, { order, now: T + 11, by: PHONE });
  ok(phone.records['setting/alerts'].val.value === 'people', 'gap: closed by the state');
  // since 0 keeps an own edit still pending that wins.
  SY.edit(phone, `tag/${P}`, { tags: ['mine'] }, { by: PHONE, now: T + 20, order });
  SY.takeState(phone, SY.stateBody(seat, 0), { order, now: T + 20, by: PHONE });
  ok(phone.records[`tag/${P}`].val.tags[0] === 'mine' && phone.pending[`tag/${P}`] === 0, 'state since 0: an own edit not yet acked and newer stays, still pending');
  // A deletion by the seat (a contact forgotten) reaches the devices.
  const d0 = SY.fold(seat, new Map([['setting/alerts', { value: 'all' }], [`tag/${P}`, { tags: ['home'] }]]), { by: SEAT, now: T + 30, order });
  ok(d0.length === 1 && d0[0].del === true && d0[0].k === `contact/${P}`, 'fold: a contact gone from the seat\'s files is a deletion');
  const f3 = SY.forward(seat, d0);
  SY.takeSync(pad, SY.forwardFor(seat, f3.messages[0], PAD), { order, now: T + 31 });
  ok(pad.records[`contact/${P}`].del === true, 'the deletion reaches a device');
  // The store survives JSON.
  const back = SY.readStore(JSON.stringify(seat), { operator: OP });
  ok(canonicalize(back) === canonicalize(seat) && checkOf(() => SY.readStore(JSON.stringify(seat), { operator: P })) === 'sync_store' && checkOf(() => SY.readStore('{"v":"x"}')) === 'sync_store', 'store: read back as written; another operator\'s or another format refused');
}

// ================================================================ state: inline or a file
{
  const seat = SY.emptyStore(OP);
  const recs = Array.from({ length: 300 }, (_, i) => ({ k: `contact/${fakeDid(2000 + i)}`, t: T, by: SEAT, val: { name: randomBytes(20).toString('base64'), words: randomBytes(24).toString('base64') } }));
  SY.merge(seat, recs, { order, now: T });
  const small = await SY.packState(SY.stateBody(seat, 0)), forced = await SY.packState(SY.stateBody(seat, 0), { max: 1000, file: 'sigelo-state-0.sgr' });
  ok(small.route === 'inline' && forced.route === 'file' && forced.message.file === 'sigelo-state-0.sgr' && forced.message.data === undefined && D.readMessage(forced.message) === forced.message,
    `state: inline up to the cap (${small.size} deflated bytes), else a sigelo-file/0 file the message names`);
  const opened = await SY.openState(forced.message, SY.checkBytes(forced.message, forced.bytes));
  ok(opened.records.length === 300, 'state: a file\'s bytes, checked against the message, open to every record');
  ok(checkOf(() => SY.checkBytes(forced.message, forced.bytes.subarray(1))) === 'sync_state', 'state: bytes that are not the message\'s refused');
  ok(await checkOfAsync(() => SY.openState({ ...small.message, seq: 99 }, SY.inlineBytes(small.message))) === 'sync_state', 'state: a body whose seq is not the message\'s refused');
}

// ================================================================ M2: the seat's alone, write-back
{
  const seat = SY.emptyStore(OP), dev = SY.emptyStore(OP);
  ok(checkOf(() => SY.deviceEdit(dev, 'agent/3', { name: 'x' }, { by: PHONE, now: T, order })) === 'sync_seat_only' && checkOf(() => SY.deviceEdit(dev, 'group/g1', { name: 'x' }, { by: PHONE, now: T, order })) === 'sync_seat_only',
    'deviceEdit: agent/* and group/* refused sync_seat_only on the device');
  SY.edit(dev, 'agent/3', { name: 'sneaky' }, { by: PHONE, now: T, order });
  SY.deviceEdit(dev, `tag/${P}`, { tags: ['x'] }, { by: PHONE, now: T, order });
  const out = SY.outgoing(dev, { by: PHONE });
  ok(out.length === 1 && out[0].records.map((r) => r.k).join() === `tag/${P}` && dev.pending['agent/3'] === undefined, 'outgoing: an agent record never goes from a device');
  const forged = { v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [{ k: 'agent/3', t: T, by: PHONE, val: { name: 'sneaky' } }, { k: `contact/${P}`, t: T, by: PHONE, val: { name: 'Pat P', tier: 'quiet' } }, { k: `read/${P}`, t: T, by: PHONE, val: { upto: 1700 } },
    { k: `tag/${P}`, t: T, by: PHONE, val: { tags: ['work'] } }, { k: 'setting/alerts', t: T, by: PHONE, val: { value: 'none' } }, { k: 'group/g1', t: T, by: PHONE, val: { name: 'x' } }] };
  SY.fold(seat, new Map([[`contact/${P}`, { name: 'Pat', tier: 'friend', did: P, words: 'apple brave cloud dune', kind: 'person', ours: false, presence: 'allow', relay: 'relay.sigelo.ai', paired: true }]]), { by: SEAT, now: T - 10, order });
  const won = SY.seatTake(seat, forged, { from: PHONE, order, now: T });
  ok(won.length === 4 && won.refused.map((r) => `${r.k}:${r.check}`).join() === 'agent/3:sync_seat_only,group/g1:sync_seat_only' && seat.records['agent/3'] === undefined && seat.peers[PHONE] === 1,
    'seatTake: agent/* and group/* refused one by one (sync_seat_only), the rest taken, the seq acked');
  // A hostile contact record (any device of the list): only its name and tier are taken; did, words, kind, ours, presence
  // and relay stay the seat's copy, in the seat's store and in what it forwards. One the seat has no copy of, or a deletion: refused.
  const evil = { name: 'Pat E', tier: 'friend', kind: 'agent', did: 'did:sigelo:zATTACKER1111', words: 'zebra yak xray whale', ours: true, presence: 'own', relay: 'evil.example', paired: true };
  const hw = SY.seatTake(seat, { v: D.DEVICE_V, typ: 'sync', seq: 2, ack: 0, records: [{ k: `contact/${P}`, t: T + 1, by: PHONE, val: evil }, { k: `contact/${Q}`, t: T + 1, by: PHONE, val: evil }, { k: `contact/${R}`, t: T + 1, by: PHONE, del: true, val: null }] }, { from: PHONE, order, now: T + 1 });
  const sv = seat.records[`contact/${P}`].val, fw = SY.forward(seat, hw).messages[0]?.records[0]?.val;
  ok(hw.length === 1 && sv.name === 'Pat E' && sv.tier === 'friend' && sv.did === P && sv.words === 'apple brave cloud dune' && sv.kind === 'person' && sv.ours === false && sv.presence === 'allow' && sv.relay === 'relay.sigelo.ai'
    && fw?.words === 'apple brave cloud dune' && fw.kind === 'person' && seat.records[`contact/${Q}`] === undefined && hw.refused.map((r) => `${r.k}:${r.check}`).join() === `contact/${Q}:sync_seat_only,contact/${R}:sync_seat_only`,
    `seatTake: a device's contact record gives its name and tier only, the rest is the seat's; an unknown contact or a deletion refused (${JSON.stringify(sv)})`);
  const wb = SY.writeBack([...won, { k: `tag/${Q}`, t: T, by: SEAT, val: { tags: ['seat'] } }, { k: `tag/${R}`, t: T, by: PHONE, del: true, val: null }], { self: SEAT });
  ok(JSON.stringify(wb.contacts) === JSON.stringify([{ did: P, name: 'Pat P', tier: 'quiet' }]) && wb.reads[P] === 1700 && wb.tags[P].join() === 'work' && wb.tags[R] === null && wb.tags[Q] === undefined && wb.settings.alerts === 'none',
    'writeBack: a device\'s contact name and tier, read mark, tags (a deletion: null) and settings; the seat\'s own edits left out');
}

// ================================================================ M2: mirror.mjs shapes
{
  const it = MI.itemOf({ id: 'abc123', from: P, label: '', content: 'hello', iat: T, received: T + 1 });
  ok(JSON.stringify(it) === JSON.stringify({ id: 'abc123', dir: 'in', contact: P, label: '', iat: T, at: T + 1, content: 'hello' }), 'itemOf: an inbox message as an Item');
  const fi = MI.itemOf({ type: 'file', id: 'f1', from: P, label: 'sigelo-file/0', name: 'a.txt', size: 3, sha256: 'a'.repeat(64), path: '/secret/path', iat: T, received: T });
  ok(fi.file.name === 'a.txt' && fi.content === undefined && !JSON.stringify(fi).includes('/secret/path'), 'itemOf: a file as its metadata, never its path or bytes');
  // A plain file's caption rides its Item both ways (in, out), to the standby's record; a bad one left out; an older
  // standby (its checkItem rebuilds file from id, name, size, sha256) drops it and takes the file.
  {
    const fc = MI.itemOf({ type: 'file', id: 'f2', from: P, label: 'sigelo-file/0', name: 'b.pdf', size: 9, sha256: 'b'.repeat(64), caption: 'the signed copy', iat: T, received: T });
    const oc = MI.itemOf({ out: true, id: 'o2', to: P, label: 'sigelo-file/0', at: T, file: { id: 'o2', name: 'c.pdf', size: 4, sha256: 'c'.repeat(64), caption: 'for you' } });
    const wire = JSON.parse(JSON.stringify(MI.mirrorMessages([fc, oc], 0)[0])), back = wire.items.map((x) => MI.checkItem(x));
    const recs = back.map((x) => SB.itemRecord(x, 'Pat'));
    const badCap = MI.itemOf({ type: 'file', id: 'f3', from: P, label: 'sigelo-file/0', name: 'd.txt', size: 1, sha256: 'd'.repeat(64), caption: 'x\u202ey', iat: T, received: T });
    const older = { ...back[0], file: { id: back[0].file.id, name: back[0].file.name, size: back[0].file.size, sha256: back[0].file.sha256 } };
    ok(fc.file.caption === 'the signed copy' && oc.file.caption === 'for you' && recs[0].file.caption === 'the signed copy' && recs[1].file.caption === 'for you' && recs[1].kind === 'out'
      && badCap && badCap.file.caption === undefined && SB.itemRecord(older, 'Pat').file.caption === undefined,
      `mirror: a plain file's caption carried in and out to the standby's record; a bad caption left out; an older standby's file without it (${JSON.stringify(recs.map((r) => r.file))})`);
  }
  const out = MI.itemOf({ out: true, id: 'o1', to: P, label: '', at: T, content: 'reply', rid: 'abcdefgh12' });
  ok(out.dir === 'out' && out.rid === 'abcdefgh12' && MI.itemOf({ out: true, id: 'o1', to: 'nobody', at: T, content: 'x' }) === null, 'itemOf: an out Item with the standby\'s rid; a malformed one null');
  const big = MI.checkItem({ id: 'b1', dir: 'in', contact: P, label: '', iat: T, at: T, content: 'x'.repeat(MI.ITEM_MAX) });
  ok(big.cut === true && big.content === undefined, 'checkItem: content over ITEM_MAX is cut (the seat keeps it whole)');
  ok(checkOf(() => MI.checkItem({ ...it, extra: 1 })) === 'mirror_item' && checkOf(() => MI.checkItem({ ...it, rid: 'abcdefgh12' })) === 'mirror_item', 'checkItem: an unknown field, or a rid on an in item, refused');
  const many = Array.from({ length: 30 }, (_, i) => MI.checkItem({ id: `m${i}`, dir: 'in', contact: P, label: '', iat: T, at: T, content: 'y'.repeat(20000) }));
  const msgs = MI.mirrorMessages(many, 4);
  ok(msgs.length >= 3 && msgs.every((m, i) => m.seq === 5 + i && new TextEncoder().encode(canonicalize(m)).length <= MI.MIRROR_MAX) && msgs.flatMap((m) => m.items).length === 30 && msgs.every((m) => MI.readMirror(m) && D.readMessage(m) === m),
    `mirrorMessages: cut at MIRROR_MAX, seqs following (${msgs.length} messages)`);
  const send = MI.sendMessage({ rid: 'abcdefgh12', to: P, content: 'hi' });
  ok(D.readMessage(send) === send && MI.sendMessage({ rid: 'abcdefgh12', to: P, label: 're/0123456789abcdef/s', content: 'hi' }).label === 're/0123456789abcdef/s', 'send: a text, or a reply\'s label');
  ok(checkOf(() => MI.sendMessage({ rid: 'abcdefgh12', to: P, label: 'sigelo-device/1', content: 'x' })) === 'send_label' && checkOf(() => MI.sendMessage({ rid: 'abcdefgh12', to: P, label: 'sigelo-picture/0', content: 'x' })) === 'send_label'
    && checkOf(() => MI.sendMessage({ rid: 'x', to: P, content: 'x' })) === 'send_message' && checkOf(() => MI.sendMessage({ rid: 'abcdefgh12', to: P, content: ' ' })) === 'send_message', 'send: another label (a device message, a picture), a bad rid or an empty text refused');
  const sent = MI.sentMessage({ rid: 'abcdefgh12', status: 'refused', check: 'not_contact' });
  ok(D.readMessage(sent) === sent && checkOf(() => MI.sentMessage({ rid: 'abcdefgh12', status: 'maybe' })) === 'send_message', 'sent: sent, queued or refused (check)');
  const f = MI.fetchMessage('f1'), h = MI.handoverMessage([it], 'QUJD');
  ok(D.readMessage(f) === f && D.readMessage(h) === h && MI.readHandover(h).items[0].content === 'hello' && checkOf(() => MI.handoverMessage([it], 'not base64!')) === 'mirror_message', 'fetch, handover (its snapshot base64) read');
  ok(MI.seatOnly('agent/1') && MI.seatOnly('group/x') && !MI.seatOnly(`contact/${P}`) && MI.rid().length === 16, 'seatOnly; rid: 16 characters');
}

// ================================================================ M2: standby.mjs over a fake carrier
{
  const sent = [], devs = [];
  const car = { send: async (to, content, o) => { sent.push({ to, content, o }); return { status: 'sent' }; }, takeDevices: () => devs.splice(0) };
  let text = null, now = T;
  const sb = SB.makeStandby({ carrier: car, self: () => PHONE, operator: () => OP, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'laptop', order }), clock: () => now });
  ok((await sb.push()).asked === true && sent.at(-1).content.typ === 'state-ask' && sent.at(-1).to === OP && sent.at(-1).o.label === 'sigelo-device/1', 'standby: fresh, it asks the seat for every record');
  const seat = SY.emptyStore(OP);
  SY.merge(seat, [{ k: `contact/${P}`, t: T, by: SEAT, val: { name: 'Pat', tier: 'friend', did: P, words: 'a b c d' } }], { order, now: T });
  const fw = SY.forward(seat, Object.values(seat.records));
  const st = await SY.packState(SY.stateBody(seat, 0));
  devs.push({ from: OP, content: st.message }, { from: OP, content: MI.mirrorMessages([MI.itemOf({ id: 'i1', from: P, label: '', content: 'hello', iat: T, received: T })], 0)[0] },
    { from: OP, content: MI.sentMessage({ rid: 'abcdefgh12', status: 'sent', id: 'o9' }) }, { from: OP, content: { v: D.DEVICE_V, typ: 'list', devices: {} } }, { from: OUTSIDER, content: MI.sentMessage({ rid: 'abcdefgh12', status: 'sent' }) });
  const r = sb.take(car.takeDevices());
  ok(r.items.length === 1 && r.items[0].content === 'hello' && r.sent.length === 1 && r.sent[0].id === 'o9' && r.rest.length === 2 && r.stateTaken !== undefined, 'take: a mirror, a sent, an inline state; the list and anything not from the operator left for the host');
  await sb.takeState(r.stateTaken);
  const cs = sb.contacts();
  ok(cs.length === 1 && cs[0].did === P && cs[0].name === 'Pat' && cs[0].fingerprint === 'a b c d' && cs[0].pair === null && cs[0].mirrored === true && fw.seq === 1, 'contacts: the records as carrier.contacts() lists them, no pairing here');
  const s1 = await sb.send({ to: P, content: 'through the seat' });
  ok(s1.status === 'waiting' && sent.at(-1).content.typ === 'send' && sent.at(-1).content.rid === s1.rid && sent.at(-1).content.to === P, 'send: a send message to the seat, waiting for its answer');
  now = T + 5;
  await sb.edit(`contact/${P}`, { ...seat.records[`contact/${P}`].val, name: 'Pat Q' });
  ok(sent.at(-1).content.typ === 'sync' && sent.at(-1).content.records[0].val.name === 'Pat Q' && sent.at(-1).content.records[0].by === PHONE && sb.contacts()[0].name === 'Pat Q', 'edit: the record changed here and sent to the seat at once');
  ok(await checkOfAsync(() => sb.edit('agent/1', { name: 'x' })) === 'sync_seat_only', 'edit: an agent record refused');
  const rec = SB.itemRecord(r.items[0], 'Pat'), fr = SB.itemRecord(MI.itemOf({ type: 'file', id: 'f1', from: P, label: 'sigelo-file/0', name: 'a.txt', size: 3, sha256: 'a'.repeat(64), iat: T, received: T }), 'Pat');
  ok(rec.kind === 'in' && rec.text === 'hello' && rec.mid === 'i1' && rec.did === P && fr.fetch === 'f1' && fr.file.name === 'a.txt' && fr.text === 'file a.txt (3 bytes)' && !('saved' in fr), 'itemRecord: a message, a file (fetch: its id; not here yet)');
}

// ================================================================ multi-device M3: settings a standby changes go back to the seat
{
  const seat = SY.emptyStore(OP), phone = SY.emptyStore(OP), o = { by: PHONE, now: T, order };
  SY.deviceEdit(phone, 'setting/alerts', { value: 'people' }, o);
  SY.deviceEdit(phone, 'setting/seen', { value: false }, o);
  SY.deviceEdit(phone, 'setting/new_tier', { value: 'quiet' }, o);
  const won = SY.outgoing(phone, { by: PHONE }).flatMap((m) => SY.seatTake(seat, m, { from: PHONE, order, now: T }));
  const wb = SY.writeBack(won, { self: SEAT });
  ok(wb.settings.alerts === 'people' && wb.settings.seen === false && wb.settings.new_tier === 'quiet' && Object.keys(wb.settings).length === 3,
    'M3 settings: a standby\'s chat settings reach the seat, which writes them back into its page data');
  SY.deviceEdit(phone, 'setting/alerts', null, { ...o, now: T + 1 });
  const won2 = SY.outgoing(phone, { by: PHONE }).flatMap((m) => SY.seatTake(seat, m, { from: PHONE, order, now: T + 1 }));
  ok(SY.writeBack(won2, { self: SEAT }).settings.alerts === null && seat.records['setting/alerts'].del === true, 'M3 settings: a setting reset on a standby is reset at the seat (a deletion)');
  ok(['relay_media', 'look', 'lock', 'stay', 'wallet'].every((n) => checkOf(() => SY.deviceEdit(phone, `setting/${n}`, { value: true }, o)) === 'sync_record'),
    'M3 settings: never synced (relay_media, look, lock, Stay connected, wallet): a standby\'s edit refused sync_record');
  const forged = { v: 'sigelo-device/1', typ: 'sync', seq: 9, ack: 0, records: [{ k: 'setting/wallet', t: T, by: PHONE, val: { value: true } }, { k: 'setting/alerts', t: T + 2, by: PHONE, val: { value: 'all' } }] };
  ok(checkOf(() => SY.seatTake(seat, forged, { from: PHONE, order, now: T + 2 })) === 'sync_record' && seat.records['setting/wallet'] === undefined && seat.records['setting/alerts'].del === true,
    'M3 settings: a sync carrying a never-synced setting is refused whole at the seat; nothing of it taken');
  ok(!SY.project({ data: { settings: { relay_media: true, wallet: true, look: 'dark', lock: true, stay: true, alerts: 'people' } } }).has('setting/wallet')
    && [...SY.project({ data: { settings: { relay_media: true, wallet: true, look: 'dark', lock: true, stay: true, alerts: 'people' } } }).keys()].join() === 'setting/alerts',
    'M3 settings: the seat\'s own never-synced settings never become records');
  // A standby's group chats (M3): a mirrored group message is a history record of its own kind, with its gid.
  const gi = SB.itemRecord(MI.checkItem({ id: 'g1', dir: 'in', contact: P, group: 'a'.repeat(32), label: '', iat: T, at: T, content: 'to the group' }), 'Pat');
  ok(gi.kind === 'group' && gi.gid === 'a'.repeat(32) && gi.text === 'to the group' && gi.name === 'Pat' && gi.dir === 'in', 'M3 groups: a mirrored group message is filed as kind group (its gid, who, the text)');
}

// ================================================================ multi-device M4: restore age, the vault's refresh rule, a keep device's repost
{
  const T = 1792000000, D1 = 'did:sigelo:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH';
  ok(SY.SETTINGS.includes('restore_age') && checkOf(() => SY.checkRecord({ k: 'setting/restore_age', t: T, by: D1, val: { value: 'month' } }, { now: T })) === 'accepted',
    'restore age: a synced setting (setting/restore_age), so every device shows the same choice');
  ok(SY.restoreAgeOf('day') === 86400 && SY.restoreAgeOf('week') === 7 * 86400 && SY.restoreAgeOf('month') === 30 * 86400 && SY.restoreAgeOf('all') === null && SY.restoreAgeOf(undefined) === 7 * 86400 && SY.restoreAgeOf('year') === 7 * 86400,
    'restore age: a day, a week, a month or everything; unset or unknown: a week');
  const it = (id, at) => ({ id, dir: 'in', contact: D1, label: '', iat: at, at, content: id });
  const items = [it('c', T - 3 * 86400), it('a', T - 40 * 86400), it('d', T - 60), it('b', T - 8 * 86400)];
  const ids = (age) => SY.joinItems(items, { age, now: T }).map((x) => x.id).join('');
  ok(ids(SY.restoreAgeOf('day')) === 'd' && ids(SY.restoreAgeOf('week')) === 'cd' && ids(SY.restoreAgeOf('month')) === 'bcd' && ids(SY.restoreAgeOf('all')) === 'abcd',
    'restore age: what a new device gets at its join, oldest first: a day 1, a week 2, a month 3, everything 4 of the seat\'s messages');
  const st = { on: true };
  ok(VA.refreshDue({ on: false }, { now: T, hash: 'x' }) === false && VA.refreshDue(st, { now: T, hash: 'x' }) === true, 'vault refresh: never when off; at once when on and never written');
  const w = { on: true, at: T, hash: 'x' };
  ok(!VA.refreshDue(w, { now: T + 600, hash: 'y' }) && VA.refreshDue(w, { now: T + 3600, hash: 'y' }) && !VA.refreshDue(w, { now: T + 7200, hash: 'x' }) && VA.refreshDue(w, { now: T + 86400, hash: 'x' }),
    'vault refresh: a change within the hour waits; a change after an hour goes; no change waits a day, then goes');
  const kept = { parts: ['AA=='], heard: T, posted: 0 };
  ok(!VA.repostDue(kept, T + 3600) && VA.repostDue(kept, T + 86400) && !VA.repostDue({ ...kept, posted: T + 86400 }, T + 2 * 86400) && VA.repostDue({ ...kept, posted: T + 86400 }, T + 8 * 86400 + 1) && !VA.repostDue({ heard: T }, T + 9e5),
    'keep device: reposts once the seat is silent a day, then at most weekly (two copies at most); nothing kept, nothing posted');
  ok(VA.VAULT_SWITCH === 'Keep a sealed copy of my devices and contacts at the relay' && /size and when it was refreshed/.test(VA.VAULT_SAYS) && /another of your devices online/.test(VA.VAULT_SAYS),
    'the switch and its one sentence, in the design\'s wording');
  // The read and the write over a carrier's home(): what V_j takes, what any identity writes (a fake carrier: the relay's own is test-devices.ts).
  const queue = [], fake = { home: async (relay, fn, o = {}) => { for (const b of queue.splice(0)) setTimeout(() => o.onInbox?.(o.inbox[0], b), 20); return fn({ claim: async () => {}, publish: async (t, b) => { queue.push(b); return null; } }); } };
  const topic = `m/${'ab'.repeat(16)}`;
  await VA.publishVault(fake, { relay: 'relay.test', topic, parts: [Uint8Array.of(1), Uint8Array.of(2)] });
  const read = await VA.readVault(fake, { relay: 'relay.test', topic, quietMs: 200, waitMs: 2000 });
  ok(read.length === 2 && read[0][0] === 1 && queue.length === 0 && await checkOfAsync(() => VA.readVault(fake, { relay: 'relay.test', topic: 'i/x' })) === 'device_vault',
    'vault: written by one carrier, read (and so taken) by V_j\'s; a topic that is no mailbox refused');
  // The refresh order over a fake relay queue: the new parts first; V_j takes only the older copies, after every part went.
  const K = new Uint8Array(32).fill(7), list = { v: 'sigelo-device-list/1', operator: D1, seq: 1, iat: T, devices: [], sig: 'x' };
  const copy = (seq) => D.sealVault(D.vaultBody({ operator: D1, j: 1, seq, iat: T, devices: list }), K);
  const relayQ = { held: false, q: [], refuse: null };
  const rel = { home: async (relay, fn, o = {}) => {
    const kept = [];
    if (relayQ.held && o.inbox?.includes(topic)) for (const b of relayQ.q.splice(0)) { if (kept.length || o.onInbox?.(topic, b) === false) kept.push(b); }   // false: unacknowledged, and nothing after it handled
    relayQ.q.unshift(...kept);
    return fn({ claim: async () => { relayQ.held = true; }, publish: async (t, b) => (relayQ.refuse ? { code: relayQ.refuse, detail: 'x' } : !relayQ.held ? { code: 'no_reader', detail: 'x' } : (relayQ.q.push(b), null)) });
  } };
  const seqs = () => relayQ.q.map((b) => D.readVaultHeader(b).seq).join();
  const r1 = await VA.refreshVault({ seat: rel, reader: rel, relay: 'relay.test', topic, parts: copy(1), quietMs: 50, waitMs: 300 });
  ok(r1.dropped === 0 && relayQ.held && seqs() === '1', 'vault refresh, the first: no_reader, so V_j claims, the seat writes again: copy 1 is the one there');
  const r2 = await VA.refreshVault({ seat: rel, reader: rel, relay: 'relay.test', topic, parts: copy(2), quietMs: 50, waitMs: 300 });
  ok(r2.dropped === 1 && seqs() === '2', 'vault refresh: copy 2 written first, then V_j takes copy 1 and leaves copy 2 unacknowledged');
  relayQ.refuse = 'vault_pro';
  ok(await checkOfAsync(() => VA.refreshVault({ seat: rel, reader: rel, relay: 'relay.test', topic, parts: copy(3), quietMs: 50, waitMs: 300 })) === 'vault_pro' && seqs() === '2',
    'vault refresh refused (a licence lapsed since the login): vault_pro, and copy 2 stays whole: V_j never logged in');
  relayQ.refuse = null;
  // Pro only: the relay's word at the last login (carrier.groupTier); a refusal vault_pro says the switch's sentence.
  ok(VA.vaultPro({ groupTier: { tier: 'pro' } }) === true && VA.vaultPro({ groupTier: { tier: 'free' } }) === false && VA.vaultPro({ groupTier: null }) === null
    && VA.pausedUntil({ at: T }) === T + 90 * 86400 && VA.pausedUntil({}) === null && VA.VAULT_NEEDS_PRO === 'Needs a Pro licence on the relay',
    'vault: Pro from the relay\'s tier notice (untold: null); paused, the last copy kept 90 days from its refresh');
}

// A backup-only device (role keep, design §5): never among the seat's standbys (mirror, records, rings); what a standby
// asks of the seat is refused from it (device_backup_only); the list, renewals and the copy's parts are not asks.
{
  const l = { devices: [{ name: 'seat', did: SEAT, rank: 'full' }, { name: 'phone', did: PHONE, rank: 'safe' }, { name: 'pad', did: PAD, rank: 'safe', role: 'keep', mirror: false },
    { name: 'gone', did: P, rank: 'safe', revoked: T }, { name: 'later', did: Q, rank: 'full' }] };
  ok(D.standbysOf(l, { here: SEAT, paired: new Set([SEAT, PHONE, PAD, P]) }).map((d) => d.name).join() === 'phone',
    'standbysOf: live, paired, not here, never a keep device (pad), never a revoked one or one not paired yet');
  ok(D.KEEP_REFUSED.every((t) => D.keepRefuses(l.devices[2], t)) && ['wiped', 'list', 'renew', 'vault'].every((t) => !D.keepRefuses(l.devices[2], t)) && !D.keepRefuses(l.devices[1], 'send') && D.KEEP_ONLY === 'device_backup_only',
    'keepRefuses: a keep device\'s send, fetch, call, sync, state-ask (device_backup_only); its wiped answer, and a standby\'s asks, are not');
}

// The market's section (market/…): the seat's alone, its key forms and fields, no key in it, its own fold (foldSection) over
// files that do not move with the seat: a new seat's empty market takes everything, an old seat's stale one what changed.
{
  const C = await import('./catalog.mjs');
  const now = T, H = (k, val, t = T, by = SEAT) => ({ k, t, by, val }), rec = (r) => checkOf(() => SY.checkRecord(r, { now }));
  ok(SY.MARKET_ENTRY.join() === C.ENTRY_KEYS.join(), 'market: an entry record\'s fields are catalog.mjs\'s');
  ok([H('market/seller', { name: 'Shop', country: 'DE', currency: 'EUR', address: { street: 'Main St 1', zip: '10115', city: 'Berlin', country: 'DE' }, contact: { name: 'Sales', phone: '+49 30 1', email: 'a@b.example' } }),
    H(`market/hide/${P}`, { name: 'Pat', words: 'a b c d', at: T }), H(`market/hide/${P}/guide`, { title: 'Guide', name: 'Pat', words: 'a b c d', at: T }), H(`market/dismiss/${P}/guide/${'0'.repeat(12)}`, {}),
    H('market/entry/beans', { id: 'beans', kind: 'offer', title: 'Beans', text: 'x'.repeat(2000), gallery: [{ sha256: `sha256:${'a'.repeat(64)}`, size: 9, type: 'image/jpeg' }] })].every((r) => rec(r) === 'accepted'),
  'market: the seller (address, contact), a hidden seller and listing, a dismissed card, an entry (a 2,000-character text, a hash as sha256:<hex>)');
  ok(['market/deals', 'market/cache', 'market/hide/x', 'market/entry/BAD', `market/dismiss/${P}/guide`, 'market/kem'].every((k) => rec(H(k, {})) === 'sync_record'), 'market: the deals file, the cache, the kem and malformed keys are no record');
  ok(rec(H('market/seller', { name: 'Shop', stripe_key: 'sk_live_abcdefgh12' })) === 'sync_key' && rec(H('market/seller', { name: 'Shop', kem_seed: 'ab' })) === 'sync_key' && rec(H('market/seller', { name: 'Shop', stripe_whsec: 'whsec_x' })) === 'sync_record'
    && rec(H('market/entry/beans', { id: 'beans', gallery: [{ sha256: 'a'.repeat(64) }] })) === 'sync_key' && rec(H('market/entry/beans', { id: 'other' })) === 'sync_record',
  'market: the Stripe key and the X-Wing seed refused as keys, a webhook secret as no field; a bare 64-hex hash reads as a key; an entry under another id refused');
  ok(rec(H('market/entry/beans', { id: 'beans', cover: { data: 'Q'.repeat(32 * 1024) } })) === 'accepted' && rec(H('market/entry/beans', { id: 'beans', cover: { data: 'Q'.repeat(SY.MARKET_ENTRY_MAX - 20) } })) === 'sync_record_size'
    && rec(H('market/hide/' + P, { name: 'x'.repeat(2000) })) === 'sync_record', `market: an entry with its cover inline up to ${SY.MARKET_ENTRY_MAX} bytes; other market records the usual caps`);
  const dev = SY.emptyStore(OP);
  ok(checkOf(() => SY.deviceEdit(dev, `market/hide/${P}`, { name: 'x', words: 'w', at: T }, { by: PHONE, now, order })) === 'sync_seat_only'
    && SY.seatTake(SY.emptyStore(OP), { v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [H(`market/hide/${P}`, { name: 'x', words: 'w', at: T }, T, PHONE)] }, { from: PHONE, order, now }).refused[0]?.check === 'sync_seat_only' && MI.seatOnly('market/seller'),
  'market: the seat\'s alone: a standby\'s edit refused (sync_seat_only), at the device and at the seat');
  // foldSection
  const o = { prefix: 'market/', by: SEAT, now, order }, k1 = `market/hide/${P}`, k2 = `market/dismiss/${P}/guide/${'0'.repeat(12)}`, v1 = { name: 'Pat', words: 'w', at: T };
  const seat = SY.emptyStore(OP);
  const f1 = SY.foldSection(seat, new Map([[k1, v1], [k2, {}], ['setting/alerts', { value: 'all' }]]), {}, o);
  ok(f1.won.length === 2 && f1.apply.length === 0 && Object.keys(f1.mark).join() === [k2, k1].sort().join() && !seat.records['setting/alerts'], 'foldSection: the files\' values are edits by the seat; only keys under the prefix; nothing to take');
  ok(SY.foldSection(seat, new Map([[k1, v1], [k2, {}]]), f1.mark, o).won.length === 0, 'foldSection: unchanged files, the same mark: no edit');
  const fresh = SY.foldSection(seat, new Map(), {}, { ...o, by: PHONE, now: T + 5 });
  ok(fresh.won.length === 0 && fresh.apply.length === 2 && !Object.values(seat.records).some((r) => r.del), 'foldSection: a new seat\'s empty files (no mark): no deletion, every record to take');
  const gone = SY.foldSection(seat, new Map([[k2, {}]]), f1.mark, { ...o, now: T + 6 });
  ok(gone.won.length === 1 && seat.records[k1].del === true && gone.apply.length === 0 && gone.mark[k1] === 'del', 'foldSection: a key gone from the files (an undo here): a deletion');
  const stale = SY.foldSection(seat, new Map([[k1, v1], [k2, {}]]), f1.mark, { ...o, by: PHONE, now: T + 7 });
  ok(stale.won.length === 0 && stale.apply.length === 1 && stale.apply[0].k === k1 && stale.apply[0].del === true, 'foldSection: an old seat\'s stale files (its mark from before): the deletion taken, its stale value not sent again');
  const later = SY.foldSection(seat, new Map([[k1, { ...v1, at: T + 8 }], [k2, {}]]), f1.mark, { ...o, by: PHONE, now: T + 8 });
  ok(later.won.length === 1 && seat.records[k1].by === PHONE && !seat.records[k1].del && later.apply.length === 0, 'foldSection: a value changed in the files since their mark: an edit, the later one wins');
  const odd = SY.foldSection(SY.emptyStore(OP), new Map([['market/seller', { name: 'Shop', coin: { chain: 'zcash', addr: 'z' + 'k'.repeat(60) } }]]), {}, o);
  ok(odd.won.length === 0 && odd.apply.length === 0, 'foldSection: a value the records refuse (looks like a key) stays off them, and stays as it is in the files');
}

// Storage (storage/…, design/storage.md): any device edits it (no seat-only), its forms and fields checked, the seat's data
// projected (rules, a chat's exception and consent, the frees), a standby's free written back, its copy of the consent never.
{
  const now = T, H = (k, val, t = T, by = PHONE) => ({ k, t, by, val }), rec = (r) => checkOf(() => SY.checkRecord(r, { now }));
  const d1 = { h: '0123456789abcdef', by: 's', at: T - 5 };
  ok(SY.KINDS.includes('storage') && [H('storage/rules', { days: 30, cap: 5 }), H('storage/rules', { days: 0, cap: 0 }), H(`storage/chat/${P}`, { keep: 'forever' }), H(`storage/chat/${P}`, { days: 7, both: 'on' }),
    H('storage/free/0123456789ab', { chat: 'all', upto: T, msgs: false, at: T }), H('storage/free/0123456789ab', { chat: P, upto: T, msgs: true, only: [d1], at: T })].every((r) => rec(r) === 'accepted'),
  'storage: the rules, a chat kept forever or its own days with its consent, a free of every chat, a free of chosen messages');
  ok([H('storage/rules', { days: 3 }), H('storage/rules', { cap: 1.5 }), H(`storage/chat/${P}`, { keep: 'always' }), H(`storage/chat/${P}`, { keep: 'forever', days: 7 }), H(`storage/chat/${P}`, { both: 'yes' }),
    H('storage/free/0123456789ab', { chat: 'some', upto: T, msgs: false, at: T }), H('storage/free/0123456789ab', { chat: P, upto: T, msgs: false, only: [d1], at: T }),
    H('storage/free/0123456789ab', { chat: 'all', upto: T, msgs: true, only: [d1], at: T }), H('storage/free/0123456789ab', { chat: P, upto: T, msgs: true, only: [{ ...d1, by: 'x' }], at: T }),
    H('storage/free/0123456789ab', { chat: P, upto: T, msgs: true, only: Array.from({ length: SY.STORAGE_ONLY_MAX + 1 }, () => d1), at: T }), H('storage/rules', { days: 7, extra: 1 })].every((r) => rec(r) === 'sync_record')
    && ['storage/x', 'storage/free/XYZ', `storage/chat/${P}x!`, 'storage/rules/1'].every((k) => rec(H(k, {})) === 'sync_record') && rec(H('storage/rules', { days: 7, seed: 'a' })) === 'sync_key',
  'storage: a wrong day count or cap, keep not forever or with days, an unknown consent, a free of no chat, only without msgs or of all chats or malformed or too many, an unknown field or key form refused; a key-named field sync_key');
  const dev = SY.emptyStore(OP);
  ok(!MI.seatOnly('storage/rules') && SY.deviceEdit(dev, 'storage/rules', { days: 30, cap: 0 }, { by: PHONE, now, order })?.k === 'storage/rules', 'storage: a standby edits it (not the seat\'s alone)');
  const st = SY.emptyStore(OP), won = SY.seatTake(st, { v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [H('storage/rules', { days: 90, cap: 2 }), H(`storage/chat/${P}`, { keep: 'forever', both: 'on' }), H('storage/free/0123456789ab', { chat: P, upto: T, msgs: false, at: T })] }, { from: PHONE, order, now });
  const wb = SY.writeBack(won, { self: SEAT });
  ok(won.length === 3 && won.refused.length === 0 && wb.storage['storage/rules'].days === 90 && wb.storage[`storage/chat/${P}`].keep === 'forever' && wb.storage[`storage/chat/${P}`].both === undefined && wb.storage['storage/free/0123456789ab'].chat === P,
    `storage: a standby's records taken at the seat and written back, its copy of the consent dropped (the seat says it) (${JSON.stringify(wb.storage)})`);
  const pr = SY.project({ contacts: [{ did: P, name: 'Pat' }, { did: Q, name: 'Quin' }], data: { storage: { rules: { days: 30, cap: 0 }, chats: { [P]: { keep: 'forever' }, [R]: { days: 7 } }, frees: { '0123456789ab': { chat: 'all', upto: T, msgs: false, at: T } } }, both: { [Q]: { state: 'mine' }, [P]: { state: 'off' } } } });
  ok(JSON.stringify(pr.get('storage/rules')) === '{"days":30,"cap":0}' && JSON.stringify(pr.get(`storage/chat/${P}`)) === '{"keep":"forever"}' && JSON.stringify(pr.get(`storage/chat/${Q}`)) === '{"both":"mine"}' && !pr.has(`storage/chat/${R}`) && pr.get('storage/free/0123456789ab')?.chat === 'all',
    `storage: the seat's data projected: the rules, a chat's exception, a consent proposed, the frees; no record for a chat not a contact (${JSON.stringify([...pr].filter(([k]) => k.startsWith('storage/')))})`);
  ok(!SY.project({ data: { storage: { rules: { days: 0, cap: 0 } } } }).has('storage/rules'), 'storage: rules all off project no record');
  // Get again among my devices (design/storage.md §6): a free's done (the standbys that applied it), and the two messages.
  const fr = (done) => rec(H('storage/free/0123456789ab', { chat: 'all', upto: T, msgs: false, at: T, done }));
  const tags = (n) => Array.from({ length: n }, (_, i) => SY.doneTag(`did:sigelo:z${'1'.repeat(8)}${i}`));
  ok(SY.STORAGE_DONE_MAX === 64 && /^[0-9a-f]{8}$/.test(SY.doneTag(PHONE)) && fr([SY.doneTag(PHONE)]) === 'accepted' && fr([]) === 'accepted' && fr(['x']) === 'sync_record' && fr([PHONE]) === 'sync_record'
    && fr([SY.doneTag(PHONE), SY.doneTag(PHONE)]) === 'sync_record' && fr(tags(64)) === 'accepted' && fr(tags(SY.STORAGE_DONE_MAX + 1)) === 'sync_record',
    'storage: a free\'s done, one 8-hex tag per device (doneTag), each once, as many as a device list holds (64); a DID, not a tag, twice or too many refused');
  // The largest free record: the longest chat DID, 40 messages, 64 done tags, written by the longest device DID: under RECORD_MAX.
  const longD = `did:sigelo:z${'2'.repeat(128)}`, big = { k: 'storage/free/0123456789ab', t: T, by: longD,
    val: { chat: longD, upto: T, msgs: true, only: Array.from({ length: SY.STORAGE_ONLY_MAX }, (_, i) => ({ h: 'f'.repeat(15) + (i % 10), by: 'r', at: T + 1e9 })), at: T, done: tags(SY.STORAGE_DONE_MAX) } };
  const bigN = Buffer.byteLength(canonicalize(big));
  ok(rec(big) === 'accepted' && bigN < SY.RECORD_MAX, `storage: the largest free record (64 devices acknowledged) is ${bigN} bytes, under RECORD_MAX (${SY.RECORD_MAX})`);
  const sha = 'a'.repeat(64), ask = MI.fileAsk(sha, 'a\u0000b.pdf'), have = MI.fileHave(sha, false, { asked: 2, silent: 1 });
  ok(JSON.stringify(ask) === `{"v":"sigelo-device/1","typ":"file-ask","sha256":"${sha}","name":"ab.pdf"}` && have.asked === 2 && have.silent === 1 && MI.fileHave(sha, true).asked === undefined
    && D.readMessage(ask) === ask && D.readMessage(have) === have && MI.FILE_TYPS.join() === 'file-ask,file-have'
    && [() => MI.readFileAsk({ ...ask, sha256: 'zz' }), () => MI.readFileAsk({ ...ask, chat: P }), () => MI.readFileHave({ ...have, have: 'yes' }), () => MI.readFileHave({ ...have, silent: 65 }), () => D.readMessage({ v: D.DEVICE_V, typ: 'file-have', sha256: sha })].every((f) => checkOf(f) !== 'accepted')
    && ['file-ask', 'file-have'].every((t) => D.KEEP_REFUSED.includes(t)),
  'file-ask {sha256, name?} (a control character dropped) and file-have {sha256, have, asked?, silent?}: checked whole; a bad sha256, an extra field, a non-boolean have, a count over 64 refused; a keep device\'s refused');
}

// ================================================================ topics (design/topics.md §2): their records, only to devices that know topics
{
  const id = 'k7f3q2', tv = { name: 'Plans', icon: '', by: 'me', at: T, state: 'open' };
  const rk = (k, val, by = SEAT) => checkOf(() => SY.checkRecord({ k, t: T, by, val }, { now: T }));
  ok(SY.KINDS.includes('topic') && SY.KINDS.includes('archive') && rk(`topic/${P}/${id}`, tv) === 'accepted' && rk(`topic/${P}/${id}`, { ...tv, keep: true }) === 'accepted' && rk(`read/${P}/${id}`, { upto: 5 }) === 'accepted'
    && rk(`archive/${P}`, { at: T }) === 'accepted' && rk(`archive/${P}/${id}`, { at: T }) === 'accepted',
    'records: topic/<DID>/<id> { name, icon, by, at, state, keep? }, read/<DID>/<id> { upto }, archive/<DID>[/<id>] { at }');
  ok([rk(`topic/${P}`, tv), rk(`topic/${P}/K7F3Q2`, tv), rk(`topic/${P}/${id}`, { ...tv, state: 'proposed' }), rk(`topic/${P}/${id}`, { ...tv, name: '' }), rk(`topic/${P}/${id}`, { ...tv, by: 'bo' }),
    rk(`topic/${P}/${id}`, { ...tv, folder: '/srv' }), rk(`topic/${P}/${id}`, { ...tv, keep: false }), rk(`read/${P}/${id}/x`, { upto: 1 }), rk(`archive/${P}`, {}), rk(`tag/${P}/${id}`, { tags: [] })].every((c) => c === 'sync_record'),
    'refused: a topic key without its id or with a bad one, a state other than open, closed, deleted, an empty name, by other than me or them, an unknown field, keep false; a read key past its topic, an archive without at, a tag per topic');
  ok(SY.topicsOnly(`topic/${P}/${id}`) && SY.topicsOnly(`archive/${P}`) && SY.topicsOnly(`read/${P}/${id}`) && !SY.topicsOnly(`read/${P}`) && !SY.topicsOnly(`contact/${P}`) && MI.seatOnly(`topic/${P}/${id}`) && MI.seatOnly(`archive/${P}`) && !MI.seatOnly(`read/${P}/${id}`),
    'topicsOnly: the topic, archive and topic read keys (General\'s read is not); topic and archive the seat\'s alone, a topic read mark any device\'s');
  // The seat's data projected: topics (live and deleted; a proposal not), a topic's read mark, the Archive's marks.
  const data = { topics: { [P]: { [id]: { name: 'Plans', icon: '', by: 'them', at: T, state: 'closed', told: true }, abcdef: { name: 'Gone', icon: '', by: 'me', at: T, state: 'deleted' }, zzzzzz: { name: 'Ask', icon: '', by: 'them', at: T, state: 'proposed' } }, [R]: { [id]: { name: 'x', icon: '', by: 'me', at: T, state: 'open' } } },
    read_at: { [P]: 10, [`${P}#${id}`]: 12 }, archived: { [`${P}#${id}`]: T, [P]: T + 1 } };
  const pr = SY.project({ contacts: [{ did: P, name: 'Pat' }], data });
  ok(JSON.stringify(pr.get(`topic/${P}/${id}`)) === JSON.stringify({ name: 'Plans', icon: '', by: 'them', at: T, state: 'closed' }) && pr.get(`topic/${P}/abcdef`)?.state === 'deleted' && !pr.has(`topic/${P}/zzzzzz`) && !pr.has(`topic/${R}/${id}`)
    && pr.get(`read/${P}/${id}`)?.upto === 12 && pr.get(`read/${P}`)?.upto === 10 && pr.get(`archive/${P}/${id}`)?.at === T && pr.get(`archive/${P}`)?.at === T + 1,
    `project: a contact's topics (closed, deleted; a proposal and a stranger's none), a topic's read mark, the Archive (${JSON.stringify([...pr].filter(([k]) => SY.topicsOnly(k)))})`);
  // Only to a device that knows topics: its sync or state-ask says topics: 1; forwards and states leave them out for the others.
  const seat = SY.emptyStore(OP);
  SY.fold(seat, pr, { by: SEAT, now: T, order });
  const ph = SY.emptyStore(OP); SY.edit(ph, `read/${P}/${id}`, { upto: 13 }, { by: PHONE, now: T + 1, order });
  const out = SY.outgoing(ph, { by: PHONE, topics: true });
  const won = SY.seatTake(seat, out[0], { from: PHONE, order, now: T + 1 }), sinceP = SY.seatAsk(seat, SY.stateAsk(0, { topics: true }), { from: PHONE }), sinceQ = SY.seatAsk(seat, SY.stateAsk(0), { from: PAD });
  ok(out[0].topics === 1 && won.length === 1 && SY.knowsTopics(seat, PHONE) && !SY.knowsTopics(seat, PAD) && sinceP === 0 && sinceQ === 0 && SY.stateAsk(0).topics === undefined && SY.outgoing(ph, { by: PHONE }).every((m) => m.topics === undefined),
    'a device that knows topics says topics: 1 in its sync and state-ask; the seat keeps it (knowsTopics); an older one says nothing');
  const sp = SY.stateBody(seat, 0, PHONE), sq = SY.stateBody(seat, 0, PAD), all = SY.stateBody(seat, 0);
  ok(sp.records.some((r) => r.k === `topic/${P}/${id}`) && sq.records.every((r) => !SY.topicsOnly(r.k)) && sq.records.some((r) => r.k === `read/${P}`) && all.records.length === sp.records.length,
    'stateBody: the topics\' records to the device that knows topics, none to the older one (General\'s read mark still)');
  const f = SY.forward(seat, won).messages[0], toP = SY.forwardFor(seat, f, PHONE), toQ = SY.forwardFor(seat, f, PAD);
  ok(toP.records.length === 1 && toQ.records.length === 0 && toQ.seq === toP.seq && SY.takeSync(SY.emptyStore(OP), toQ, { order, now: T + 2 }).gap === null,
    'forwardFor: a topic read mark to the phone; the older pad the same seq with no records (no gap)');
  const wb = SY.writeBack(won, { self: SEAT });
  ok(wb.reads[`${P}#${id}`] === 13 && Object.keys(wb.reads).length === 1, 'writeBack: a standby\'s topic read mark under its chat key (did#id)');
  ok(checkOf(() => SY.seatTake(seat, { v: 'sigelo-device/1', typ: 'sync', seq: 9, ack: 0, records: [{ k: `topic/${P}/${id}`, t: T + 3, by: PHONE, val: tv }] }, { from: PHONE, order, now: T + 3 })) === 'accepted'
    && seat.records[`topic/${P}/${id}`].val.state === 'closed', 'a standby\'s topic record: refused (sync_seat_only), the seat\'s stands');
}

// ================================================================ blocks (carrier.mjs "Blocked contacts"): the seat's word, only to devices that know blocks
{
  const rk = (k, val) => checkOf(() => SY.checkRecord({ k, t: T, by: SEAT, val }, { now: T }));
  ok(SY.KINDS.includes('block') && rk(`block/${P}`, { at: T }) === 'accepted' && [rk(`block/${P}`, {}), rk(`block/${P}`, { at: T, why: 'x' }), rk(`block/${P}/abcdef`, { at: T }), rk('block/someone', { at: T })].every((c) => c === 'sync_record'),
    'records: block/<DID> { at }; refused: no at, another field, a key past the DID or not a DID');
  ok(SY.blocksOnly(`block/${P}`) && !SY.blocksOnly(`contact/${P}`) && MI.seatOnly(`block/${P}`), 'blocksOnly: block/…; the seat\'s alone (a standby is refused, as for "Can call me")');
  // The seat's contacts as carrier.contacts() lists them: blocked and blocked_at.
  const pr = SY.project({ contacts: [{ did: P, name: 'Pat', blocked: true, blocked_at: T - 9 }, { did: Q, name: 'Quinn', blocked: false, blocked_at: null }] });
  ok(pr.get(`block/${P}`)?.at === T - 9 && !pr.has(`block/${Q}`), 'project: block/<DID> for a blocked contact (since when), none for the others');
  const seat = SY.emptyStore(OP);
  SY.fold(seat, pr, { by: SEAT, now: T, order });
  const sinceP = SY.seatAsk(seat, SY.stateAsk(0, { topics: true, blocks: true }), { from: PHONE }), sinceQ = SY.seatAsk(seat, SY.stateAsk(0, { topics: true }), { from: PAD });
  ok(sinceP === 0 && sinceQ === 0 && SY.knowsBlocks(seat, PHONE) && !SY.knowsBlocks(seat, PAD) && SY.stateAsk(0, { blocks: true }).blocks === 1 && SY.stateAsk(0).blocks === undefined
    && SY.outgoing(SY.emptyStore(OP), { by: PHONE, blocks: true }).every((m) => m.blocks === 1),
    'a device that knows blocks says blocks: 1 in its sync and state-ask; the seat keeps it (knowsBlocks); an older one says nothing');
  ok(SY.stateBody(seat, 0, PHONE).records.some((r) => r.k === `block/${P}`) && !SY.stateBody(seat, 0, PAD).records.some((r) => SY.blocksOnly(r.k)) && SY.stateBody(seat, 0, PAD).records.some((r) => r.k === `contact/${P}`),
    'stateBody: the block records to the device that knows blocks, none to the older one (its contacts still)');
  // Unblocked at the seat: the record goes, forwarded only to the device that knows blocks; an older one gets the seq, no records.
  const pr2 = SY.project({ contacts: [{ did: P, name: 'Pat', blocked: false, blocked_at: null }, { did: Q, name: 'Quinn' }] });
  const won = SY.fold(seat, pr2, { by: SEAT, now: T + 1, order }), f = SY.forward(seat, won).messages[0];
  const toP = SY.forwardFor(seat, f, PHONE), toQ = SY.forwardFor(seat, f, PAD);
  ok(won.length === 1 && won[0].k === `block/${P}` && won[0].del === true && toP.records.length === 1 && toQ.records.length === 0 && toQ.seq === toP.seq, 'unblock: a deletion, to the phone only; the pad the same seq');
  ok(checkOf(() => SY.deviceEdit(SY.emptyStore(OP), `block/${P}`, { at: T }, { by: PHONE, now: T, order })) === 'sync_seat_only', 'a standby\'s own block record: refused (sync_seat_only)');
  const st = SY.emptyStore(OP);
  ok(SY.seatTake(st, { v: 'sigelo-device/1', typ: 'sync', seq: 1, ack: 0, records: [{ k: `block/${P}`, t: T, by: PHONE, val: { at: T } }] }, { from: PHONE, order, now: T }).refused[0]?.check === 'sync_seat_only' && !st.records[`block/${P}`],
    '…and at the seat: a device\'s block record refused, nothing taken');
}

// The standby's side: it says blocks: 1, asks every record once, and its contacts say blocked from the seat's records.
{
  const sent = [], devs = [];
  let text = null;
  const car = { send: async (to, content, o) => { sent.push({ to, content, o }); return { status: 'sent' }; }, takeDevices: () => devs.splice(0) };
  const sb = SB.makeStandby({ carrier: car, self: () => PHONE, operator: () => OP, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'laptop', order }), clock: () => T });
  await sb.push();
  ok(sent.at(-1).content.typ === 'state-ask' && sent.at(-1).content.blocks === 1 && sent.at(-1).content.topics === 1 && JSON.parse(text).blocks_said === 1, 'standby: its state-ask says blocks: 1 (and topics: 1), once noted');
  // A standby that said topics before but not blocks (an upgrade): every record asked again once.
  text = JSON.stringify({ ...JSON.parse(text), blocks_said: undefined, peer: 3 });
  sent.length = 0;
  await sb.push();
  ok(sent.some((m) => m.content.typ === 'state-ask' && m.content.since === 0 && m.content.blocks === 1), 'an upgraded standby (topics said, blocks not): a state since 0 asked once');
  const seat = SY.emptyStore(OP);
  SY.fold(seat, SY.project({ contacts: [{ did: P, name: 'Pat', blocked: true, blocked_at: T }, { did: Q, name: 'Quinn' }] }), { by: SEAT, now: T, order });
  SY.seatAsk(seat, SY.stateAsk(0, { blocks: true }), { from: PHONE });
  const stt = await SY.packState(SY.stateBody(seat, 0, PHONE));
  devs.push({ from: OP, content: stt.message });
  const r = sb.take(car.takeDevices());
  await sb.takeState(r.stateTaken);
  const cs = sb.contacts();
  ok(cs.find((c) => c.did === P)?.blocked === true && cs.find((c) => c.did === Q)?.blocked === false, 'standby contacts: blocked from the seat\'s block record, false without one');
  const won = SY.fold(seat, SY.project({ contacts: [{ did: P, name: 'Pat' }, { did: Q, name: 'Quinn' }] }), { by: SEAT, now: T + 1, order });
  devs.push({ from: OP, content: SY.forwardFor(seat, SY.forward(seat, won).messages[0], PHONE) });
  sb.take(car.takeDevices());
  ok(sb.contacts().find((c) => c.did === P)?.blocked === false, 'unblocked at the seat: the standby\'s contact is not blocked any more');
}

// ================================================================ pins (UI-API.md "Pins"): any device edits them, only devices that know pins get them
{
  const rk = (k, val) => checkOf(() => SY.checkRecord({ k, t: T, by: PHONE, val }, { now: T }));
  const D = { h: '0123456789abcdef', by: 's', at: T };
  ok(SY.KINDS.includes('pin') && SY.KINDS.includes('pins') && rk(`pin/${P}`, { at: T }) === 'accepted' && rk(`pin/${P}/abcdef`, { at: T }) === 'accepted' && rk(`pin/group/${'a'.repeat(32)}`, { at: T }) === 'accepted'
    && rk(`pins/${P}`, { msgs: [D] }) === 'accepted' && rk(`pins/group/g1`, { mids: ['m1', 'm2'] }) === 'accepted',
    'records: pin/<DID>[/<topic>] and pin/group/<gid> { at }; pins/… { msgs: [{ h, by, at }] } for a contact\'s chat, { mids } for a group\'s');
  ok([rk(`pin/${P}`, {}), rk(`pin/${P}`, { at: T, x: 1 }), rk('pin/someone', { at: T }), rk(`pins/${P}`, { msgs: [] }), rk(`pins/${P}`, { mids: ['m1'] }), rk(`pins/group/g1`, { msgs: [D] }),
    rk(`pins/${P}`, { msgs: [D, D] }), rk(`pins/${P}`, { msgs: [{ ...D, h: 'xyz' }] }), rk(`pins/${P}`, { msgs: Array.from({ length: SY.PINS_MAX + 1 }, (_, i) => ({ ...D, at: i })) })].every((c) => c === 'sync_record'),
    'refused: no at, another field, not a DID; no pins, the other list, one twice, a bad descriptor, past PINS_MAX');
  ok(SY.pinsOnly(`pin/${P}`) && SY.pinsOnly(`pins/${P}`) && !SY.pinsOnly(`contact/${P}`) && !MI.seatOnly(`pin/${P}`) && SY.pinSubject(`${P}#abcdef`) === `${P}/abcdef` && SY.pinSubject('g1') === 'group/g1' && SY.pinChat(`${P}/abcdef`) === `${P}#abcdef` && SY.pinChat('group/g1') === 'g1',
    'pinsOnly; any device edits pins (not the seat\'s alone); a chat id ↔ its record subject');
  const pr = SY.project({ contacts: [{ did: P, name: 'Pat' }], data: { pinned: { [P]: T - 5, [`${P}#abcdef`]: T - 4, g1: T - 3, [OP]: 1, [Q]: T }, pins: { [P]: [D], g1: ['m1'] } }, self: OP });
  ok(pr.get(`pin/${P}`)?.at === T - 5 && pr.get(`pin/${P}/abcdef`)?.at === T - 4 && pr.get('pin/group/g1')?.at === T - 3 && pr.get(`pin/${OP}`)?.at === 1 && !pr.has(`pin/${Q}`) && pr.get(`pins/${P}`)?.msgs[0].h === D.h && pr.get('pins/group/g1')?.mids[0] === 'm1',
    'project: the pinned chats (a contact\'s, a topic, a group, Saved messages under my own DID; not a stranger\'s) and the pinned messages');
  const seat = SY.emptyStore(OP);
  SY.fold(seat, pr, { by: SEAT, now: T, order });
  SY.seatAsk(seat, SY.stateAsk(0, { topics: true, blocks: true, pins: true }), { from: PHONE }); SY.seatAsk(seat, SY.stateAsk(0, { topics: true, blocks: true }), { from: PAD });
  ok(SY.knowsPins(seat, PHONE) && !SY.knowsPins(seat, PAD) && SY.stateBody(seat, 0, PHONE).records.some((r) => r.k === `pins/${P}`) && !SY.stateBody(seat, 0, PAD).records.some((r) => SY.pinsOnly(r.k))
    && SY.outgoing(SY.emptyStore(OP), { by: PHONE, pins: true }).every((m) => m.pins === 1) && SY.stateAsk(0, { pins: true }).pins === 1,
    'a device that knows pins says pins: 1; the seat keeps it (knowsPins) and sends pin records to it only');
  // A standby's edits: taken by the seat, written back (writeBack pinned, pins; null: gone).
  const st = SY.emptyStore(OP), recs = [{ k: `pin/${P}/abcdef`, t: T, by: PHONE, val: { at: T } }, { k: `pins/${P}`, t: T, by: PHONE, del: true, val: null }, { k: 'pins/group/g1', t: T, by: PHONE, val: { mids: ['m9'] } }];
  const w = SY.seatTake(st, { v: 'sigelo-device/1', typ: 'sync', seq: 1, ack: 0, records: recs, pins: 1 }, { from: PHONE, order, now: T });
  const wb = SY.writeBack(w, { self: SEAT });
  ok(w.refused.length === 0 && st.pins?.[PHONE] === 1 && wb.pinned[`${P}#abcdef`] === T && wb.pins[P] === null && wb.pins.g1[0] === 'm9', `writeBack: a standby's pins under their chat ids (${JSON.stringify([wb.pinned, wb.pins])})`);
}
// The standby's side: it says pins: 1, and an upgraded one (blocks said, pins not) asks every record once.
{
  const sent = [];
  let text = JSON.stringify({ ...SY.emptyStore(OP), peer: 3, topics_said: 1, blocks_said: 1, seat_pins: 1 });
  const car = { send: async (to, content) => { sent.push({ to, content }); return { status: 'sent' }; }, takeDevices: () => [] };
  const sb = SB.makeStandby({ carrier: car, self: () => PHONE, operator: () => OP, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'laptop', order }), clock: () => T });
  await sb.push();
  ok(sent.some((m) => m.content.typ === 'state-ask' && m.content.since === 0 && m.content.pins === 1) && JSON.parse(text).pins_said === 1, 'an upgraded standby (pins not said): a state since 0 asked once, pins: 1');
  await sb.edit(`pin/${P}`, { at: T });
  ok(sent.at(-1).content.typ === 'sync' && sent.at(-1).content.pins === 1 && sent.at(-1).content.records[0].k === `pin/${P}`, 'its pin edit goes as a sync saying pins: 1');
}
// A seat of an older app (before pins: its readKey refuses pin/ and pins/, and with one such key the whole sync) never said
// pins: 1: a standby's pin edits wait for it, its read mark and its rename go; once the seat's sync says pins: 1, they go.
{
  const oldSeatTake = (store, m, o) => { for (const r of m.records) if (SY.pinsOnly(r.k)) { const e = new Error(`k ${r.k}`); e.check = 'sync_record'; throw e; } return SY.seatTake(store, m, o); };
  const dev = SY.emptyStore(OP), seat = SY.emptyStore(OP);
  seat.records[`contact/${P}`] = { k: `contact/${P}`, t: T - 9, by: SEAT, val: { name: 'pia', tier: 'friend', did: P } };
  SY.deviceEdit(dev, `read/${P}`, { upto: 5 }, { by: PHONE, now: T, order });
  SY.deviceEdit(dev, `pin/${P}`, { at: T }, { by: PHONE, now: T, order });
  SY.deviceEdit(dev, `contact/${P}`, { name: 'Pia R', tier: 'friend' }, { by: PHONE, now: T, order });
  const m1 = SY.outgoing(dev, { by: PHONE, topics: true, blocks: true, pins: true });
  let took = null, err = null;
  try { for (const m of m1) took = oldSeatTake(seat, m, { from: PHONE, order, now: T }); } catch (e) { err = e.check; }
  ok(err === null && m1.flatMap((m) => m.records.map((r) => r.k)).join() === `contact/${P},read/${P}` && Boolean(seat.records[`read/${P}`]) && seat.records[`contact/${P}`].val.name === 'Pia R' && dev.pending[`pin/${P}`] === 0,
    `an older seat (no pins: 1 said): the read mark and the rename go, taken; the pin waits, pending (${JSON.stringify([err, m1.flatMap((m) => m.records.map((r) => r.k)), took?.length])})`);
  // The seat upgraded: its ack says pins: 1; the pin goes with the next sync.
  SY.takeSync(dev, SY.ackFor(SY.readStore(JSON.stringify(seat)), PHONE), { order, now: T + 1 });
  const m2 = SY.outgoing(dev, { by: PHONE, topics: true, blocks: true, pins: true });
  ok(dev.seat_pins === 1 && m2.flatMap((m) => m.records.map((r) => r.k)).includes(`pin/${P}`) && SY.forwardFor(seat, { seq: 1, records: [] }, PHONE).pins === 1,
    'the seat says pins: 1 in its ack and its forwards: the pin goes with the next sync');
}

// Deletion markers pruned after TOMBSTONE_S: what they leave behind (Y1, D-10), and the seat's relay a device cannot set (D-8).
{
  const seat = SY.emptyStore(OP), k = `tag/${P}`, sync = (seq, records) => ({ v: D.DEVICE_V, typ: 'sync', seq, ack: 0, records });
  SY.seatTake(seat, sync(1, [{ k, t: T, by: PHONE, val: { tags: ['work'] } }]), { from: PHONE, order, now: T });
  SY.seatTake(seat, sync(2, [{ k, t: T + 100, by: PHONE, del: true, val: null }]), { from: PHONE, order, now: T + 100 });
  seat.records[k].s = 7; seat.seq = 9;
  const later = T + 100 + SY.TOMBSTONE_S + 10;
  ok(SY.prune(seat, later) === 1 && seat.low === T + 100 && seat.low_s === 7, 'prune: the deletion dropped, its t and seat seq kept as low-water marks');
  // A pad away for the 90 days, its edit from before the deletion delivered now: refused, the tag stays deleted.
  const late = SY.seatTake(seat, sync(1, [{ k, t: T + 50, by: PAD, val: { tags: ['old'] } }, { k: `tag/${Q}`, t: later - 5, by: PAD, val: { tags: ['new'] } }]), { from: PAD, order, now: later });
  ok(late.length === 1 && late.refused.map((r) => `${r.k}:${r.check}`).join() === `${k}:sync_stale` && seat.records[k] === undefined && seat.records[`tag/${Q}`]?.val.tags[0] === 'new',
    'seatTake: an edit older than a pruned deletion of its key is refused (sync_stale); a newer one is taken');
  ok(SY.readStore(JSON.stringify(seat)).low === T + 100, 'the low-water marks survive the store read back');
  // A device asking since before the pruned deletion gets everything (it drops what the deletion removed); a later since as asked.
  ok(SY.stateBody(seat, 3).since === 0 && SY.stateBody(seat, 8).since === 8 && SY.stateBody(seat, 0).since === 0, 'stateBody: since before low_s answered with everything (since 0)');
  const dev = SY.emptyStore(OP);
  dev.records[k] = { k, t: T, by: PHONE, val: { tags: ['work'] } };
  SY.takeState(dev, SY.stateBody(seat, 3), { order, now: later, by: PAD });
  ok(dev.records[k] === undefined && dev.records[`tag/${Q}`] !== undefined, 'a device away past the prune: its copy of the deleted tag gone after the state');
  const rel = SY.seatTake(seat, sync(2, [{ k: 'setting/relay', t: later, by: PAD, val: { value: 'evil.example' } }, { k: 'setting/relays', t: later, by: PAD, val: { value: ['evil.example'] } }, { k: 'setting/alerts', t: later, by: PAD, val: { value: 'none' } }]), { from: PAD, order, now: later });
  ok(rel.length === 1 && rel.refused.map((r) => r.k).join() === 'setting/relay,setting/relays' && rel.refused.every((r) => r.check === 'sync_seat_only') && seat.records['setting/relay'] === undefined,
    'seatTake: a device\'s setting/relay and setting/relays refused (sync_seat_only); its other settings taken');
}

// ================================================================ pictures across my devices (UI-API.md "Pictures"): pic/me, pic/<DID>
{
  const b64 = (u) => Buffer.from(u).toString('base64');
  const jpeg = (n, x = 1) => { const u = new Uint8Array(n).fill(x); u.set([0xff, 0xd8, 0xff, 0xe0]); return u; };
  const webp = (n, x = 2) => { const u = new Uint8Array(n).fill(x); u.set([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]); return u; };
  const val = (u, type = 'image/jpeg', more = {}) => ({ type, data: b64(u), rev: SY.pictureRev(b64(u), u.length), ...more });
  const rk = (k, v) => checkOf(() => SY.checkRecord({ k, t: T, by: PHONE, val: v }, { now: T }));
  const big = jpeg(SY.PICTURE_MAX);
  ok(SY.KINDS.includes('pic') && rk('pic/me', val(jpeg(900))) === 'accepted' && rk(`pic/${P}`, val(webp(700), 'image/webp', { local: true })) === 'accepted' && rk('pic/me', val(big)) === 'accepted',
    'records: pic/me and pic/<DID> { type, data, rev, local? }; a picture of 64 KB fits its record');
  ok([rk('pic/me', val(jpeg(SY.PICTURE_MAX + 1))), rk('pic/me', { ...val(jpeg(90)), rev: 'x1' }), rk('pic/me', val(jpeg(90), 'image/png')), rk('pic/me', val(jpeg(90), 'image/webp')), rk('pic/me', val(jpeg(90), 'image/jpeg', { local: true })),
    rk('pic/someone', val(jpeg(90))), rk('pic/me', { ...val(jpeg(90)), data: 'not base64!' }), rk('pic/me', { ...val(jpeg(90)), x: 1 })].every((c) => c === 'sync_record'),
    'refused: past 64 KB, another rev, a type it is not, a JPEG called WebP, local on mine, not a DID, not base64, another field');
  ok(SY.picsOnly('pic/me') && SY.picSeatOnly(`pic/${P}`) && !SY.picSeatOnly('pic/me') && !MI.seatOnly('pic/me') && checkOf(() => SY.deviceEdit(SY.emptyStore(OP), `pic/${P}`, val(jpeg(90)), { by: PHONE, now: T, order })) === 'sync_seat_only'
    && checkOf(() => SY.deviceEdit(SY.emptyStore(OP), 'pic/me', val(jpeg(90)), { by: PHONE, now: T, order })) === 'accepted',
    'a device sets my picture (pic/me); a contact\'s (pic/<DID>) is the seat\'s: sync_seat_only');
  // The seat's files: mine, a contact's own and one set here for another (local wins), a stranger's left out.
  const pics = { me: { type: 'image/jpeg' }, [`t:${P}`]: { type: 'image/webp' }, [`t:${Q}`]: { type: 'image/jpeg' }, [`l:${Q}`]: { type: 'image/jpeg' }, [`t:${R}`]: { type: 'image/jpeg' }, 'l:g1': { type: 'image/jpeg' } };
  const bytes = { me: big, [`t:${P}`]: webp(SY.PICTURE_MAX), [`t:${Q}`]: jpeg(300, 3), [`l:${Q}`]: jpeg(SY.PICTURE_MAX, 4), [`t:${R}`]: jpeg(500) };
  const of = SY.picturesOf(pics, (k) => (bytes[k] ? b64(bytes[k]) : null));
  ok(Object.keys(of).sort().join() === [P, Q, R, 'me'].sort().join() && of[Q].local === true && of[Q].data === b64(bytes[`l:${Q}`]) && !of[P].local && of.me.type === 'image/jpeg',
    'picturesOf: mine and each contact\'s as shown (one set here wins over theirs), no group\'s');
  const proj = SY.project({ contacts: [{ did: P, name: 'Pat' }, { did: Q, name: 'Quinn' }], pictures: of });
  ok(proj.get('pic/me')?.rev === SY.pictureRev(b64(big), big.length) && proj.get(`pic/${P}`)?.type === 'image/webp' && proj.get(`pic/${Q}`)?.local === true && !proj.has(`pic/${R}`),
    'project: pic/me and each live contact\'s picture (a stranger\'s left out)');
  const seat = SY.emptyStore(OP);
  SY.seatAsk(seat, SY.stateAsk(0, { topics: true, blocks: true, pins: true, pictures: true }), { from: PHONE });
  SY.seatAsk(seat, SY.stateAsk(0, { topics: true, blocks: true, pins: true }), { from: PAD });
  const won = SY.fold(seat, proj, { by: SEAT, now: T, order }), fw = SY.forward(seat, won);
  const sizes = fw.messages.map((m) => [m.records.some((r) => SY.picsOnly(r.k)), m.records.every((r) => SY.picsOnly(r.k)), Buffer.byteLength(canonicalize(SY.forwardFor(seat, m, PHONE)))]);
  ok(fw.messages.length >= 3 && sizes.filter(([pic]) => pic).length >= 2 && sizes.every(([pic, only, n]) => (pic ? only && n <= SY.PICS_SYNC_MAX : n <= SY.SYNC_MAX)) && fw.messages.every((m) => checkOf(() => SY.readSync(SY.forwardFor(seat, m, PHONE))) === 'accepted'),
    `forward: the pictures in syncs of their own, each within PICS_SYNC_MAX; the rest within SYNC_MAX (${JSON.stringify(sizes)})`);
  ok(checkOf(() => SY.readSync({ v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [{ k: 'pic/me', t: T, by: SEAT, val: val(big) }, { k: `pic/${P}`, t: T, by: SEAT, val: val(jpeg(SY.PICTURE_MAX, 7)) }, { k: `pic/${Q}`, t: T, by: SEAT, val: val(jpeg(SY.PICTURE_MAX, 8)) }] })) === 'sync_size',
    'readSync: a sync of three 64 KB pictures is past PICS_SYNC_MAX (sync_size)');
  // A sync mixing a picture with other records keeps SYNC_MAX (I1): only a pictures-only sync gets PICS_SYNC_MAX.
  const filler = Array.from({ length: 24 }, (_, i) => ({ k: `pin/${P}/${i}`, t: T, by: SEAT, val: { s: 'x'.repeat(3000) } }));
  const small = { k: 'pic/me', t: T, by: SEAT, val: val(jpeg(1000, 9)) };
  ok(checkOf(() => SY.readSync({ v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [small, ...filler] })) === 'sync_size'
    && checkOf(() => SY.readSync({ v: D.DEVICE_V, typ: 'sync', seq: 1, ack: 0, records: [small, { k: `pic/${P}`, t: T, by: SEAT, val: val(jpeg(SY.PICTURE_MAX, 10)) }] })) === 'accepted',
    'readSync: one picture among 72 KB of other records is past SYNC_MAX (sync_size); pictures alone past 64 KB are taken');
  // A device that said pictures: 1 gets them; an older one (PAD) none, its parts still in sequence; never in a state.
  const toPad = fw.messages.map((m) => SY.forwardFor(seat, m, PAD)), toPhone = fw.messages.map((m) => SY.forwardFor(seat, m, PHONE));
  ok(toPad.every((m) => !m.records.some((r) => SY.picsOnly(r.k))) && toPad.length === toPhone.length && toPhone.flatMap((m) => m.records).filter((r) => SY.picsOnly(r.k)).length === 3
    && !SY.stateBody(seat, 0, PHONE).records.some((r) => SY.picsOnly(r.k)) && SY.pictureSyncs(seat, 0, PAD).length === 0,
    'the pictures to a device that said pictures: 1 only; an older one\'s parts go without them; no picture in a state');
  // An older device's own code (its readKey refuses pic/…): every part it gets takes, its seq moving on.
  const oldDev = SY.emptyStore(OP), oldTake = (m) => { for (const r of m.records) if (SY.picsOnly(r.k)) { const e = new Error(r.k); e.check = 'sync_record'; throw e; } return SY.takeSync(oldDev, m, { order, now: T }); };
  const oldChecks = toPad.map((m) => checkOf(() => oldTake(m)));
  ok(oldChecks.every((c) => c === 'accepted') && oldDev.peer === fw.seq && !Object.keys(oldDev.records).some(SY.picsOnly), `an older device: every forward taken, no picture record, no error (${oldChecks})`);
  // The state since 0 and then the pictures: syncs at the seat's seq (no gap), the pictures kept through a later state.
  const dev = SY.emptyStore(OP), ps = SY.pictureSyncs(seat, 0, PHONE);
  SY.takeState(dev, SY.stateBody(seat, 0, PHONE), { order, now: T, by: PHONE });
  const gaps = ps.map((m) => SY.takeSync(dev, m, { order, now: T }).gap);
  SY.takeState(dev, SY.stateBody(seat, 0, PHONE), { order, now: T, by: PHONE });
  ok(ps.length >= 2 && ps.every((m) => m.seq === seat.seq && m.pictures === 1) && gaps.every((g) => g === null) && dev.records['pic/me']?.val.rev === proj.get('pic/me').rev && Object.keys(dev.records).filter(SY.picsOnly).length === 3,
    'pictureSyncs: every picture after a state since 0, at its seq (no gap); a later state since 0 leaves them');
  // My picture set on a device: waits for a seat that said pictures: 1, then goes; the seat writes it back.
  const d2 = SY.emptyStore(OP), mine = val(webp(1200, 9), 'image/webp');
  SY.deviceEdit(d2, 'pic/me', mine, { by: PHONE, now: T + 5, order });
  const before = SY.outgoing(d2, { by: PHONE, pictures: true });
  SY.takeSync(d2, SY.ackFor(seat, PHONE), { order, now: T + 5 });
  const after = SY.outgoing(d2, { by: PHONE, pictures: true });
  const w = SY.seatTake(seat, after[0], { from: PHONE, order, now: T + 5 }), wb = SY.writeBack(w, { self: SEAT });
  const refusedP = SY.seatTake(seat, { v: D.DEVICE_V, typ: 'sync', seq: 9, ack: 0, records: [{ k: `pic/${P}`, t: T + 6, by: PHONE, val: val(jpeg(90)) }] }, { from: PHONE, order, now: T + 6 });
  ok(before.length === 0 && d2.seat_pictures === 1 && after[0]?.pictures === 1 && after[0].records[0].k === 'pic/me' && w.length === 1 && wb.pictures.me?.data === mine.data
    && refusedP.refused[0]?.check === 'sync_seat_only' && seat.records[`pic/${P}`].by === SEAT,
    'pic/me from a device: pending until the seat says pictures: 1, then taken and written back; a device\'s pic/<DID> refused');
  // The seat's files then give the same picture: no edit of its own (the device's stands).
  const proj2 = new Map(proj); proj2.set('pic/me', mine);
  ok(SY.fold(seat, proj2, { by: SEAT, now: T + 7, order }).length === 0 && seat.records['pic/me'].by === PHONE, 'fold: the seat\'s files giving the device\'s picture: no new edit');
  // The standby says pictures: 1; an upgraded one asks every record once.
  const sent = [];
  let text = JSON.stringify({ ...SY.emptyStore(OP), peer: 3, topics_said: 1, blocks_said: 1, pins_said: 1 });
  const car = { send: async (to, content) => { sent.push({ to, content }); return { status: 'sent' }; }, takeDevices: () => [] };
  const sb = SB.makeStandby({ carrier: car, self: () => PHONE, operator: () => OP, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'laptop', order }), clock: () => T });
  await sb.push();
  ok(sent.some((m) => m.content.typ === 'state-ask' && m.content.since === 0 && m.content.pictures === 1) && JSON.parse(text).pictures_said === 1, 'an upgraded standby (pictures not said): a state since 0 asked once, pictures: 1');
}

// ================================================================ pictures between two pages: the seat (OP) and a standby (D1)
{
  const OPp = 'did:sigelo:zSeatPic1111', D1 = 'did:sigelo:zDevPic11111', D2 = 'did:sigelo:zDevOldP2222', B = 'did:sigelo:zBoPic222222';
  const nowS = () => Math.floor(Date.now() / 1000), DL = 'sigelo-device/1';
  const dev = { [OPp]: [], [D1]: [] }, box = { [OPp]: [], [D1]: [], [B]: [] }, evs = {};
  const bo = { did: B, name: 'bo', chain: [B], revoked: false, pair: 'p', seen_upto: null, seen_peer: false };
  const b64 = (u) => Buffer.from(u).toString('base64');
  const jpeg = (n, x) => { const u = new Uint8Array(n).fill(x); u.set([0xff, 0xd8, 0xff, 0xe0]); return b64(u); };
  function node(me, name, seat) {
    const hist = { t: '' }, data = { t: null }, pics = new Map();
    let text = null;
    const real = {
      relay: 'relay.test', filesDir: `${name}/files`, platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
      contacts: () => ({ contacts: seat ? [bo] : [], invites: [], answers: [], failed: [], renewing: [], publics: [] }),
      inbox: async () => ({ messages: box[me].splice(0), events: [], dropped: {} }),
      takeDevices: (pick) => { const l = dev[me]; if (typeof pick !== 'function') return l.splice(0); const took = l.filter((m) => pick(m)); dev[me] = l.filter((m) => !took.includes(m)); return took; },
      mirrorTo: () => (seat ? [D1] : []), takeCalls: () => [],
      send: async (to, content, { label = '' } = {}) => {
        if (label === DL) { dev[to].push({ from: me, label, content }); evs[to]?.({ type: 'device' }); } else box[to].push({ from: me, name, label, content, iat: nowS() });
        return { status: 'sent', id: `m${Math.random().toString(36).slice(2, 10)}` };
      },
      sendAll: async (to, texts, o = {}) => { const out = []; for (const t of texts) out.push(await real.send(to, t, o)); return out; },
    };
    const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
    if (!seat) { const st = SY.emptyStore(OPp); SY.merge(st, [{ k: `contact/${B}`, t: nowS(), by: OPp, val: { name: 'bo', tier: 'friend', did: B } }], { now: nowS() }); text = JSON.stringify(st); }
    const page = makePage({ makeCarrier: (onEvent) => { evs[me] = onEvent; return carrier; }, link: {}, linksFile: `${name}.links.json`, codeKind: () => 'invite', unlogged: /^sigelo-device\//,
      store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; },
        readPicture: (f) => pics.get(f) ?? null, writePicture: (f, b) => { if (b === null) pics.delete(f); else pics.set(f, b); } },
      hooks: { me: () => ({ did: me, original: me, chain: [me] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true,
        ...(!seat && { standby: (raw) => SB.makeStandby({ carrier: raw, self: () => me, operator: () => OPp, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'phone A', order: [OPp, D1] }) }) }) } });
    const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
    return { page, call, pics, records: () => (text ? JSON.parse(text) : null) };
  }
  const Se = node(OPp, 'seat', true), N1 = node(D1, 'd1', false);
  // The seat's device round as apps/web/seat.mjs records() does it; an older standby (D2: it never says pictures: 1) beside,
  // its store taking every sync the seat sends it with an older app's readKey (pic/… refused).
  const seatSt = SY.emptyStore(OPp), order = [OPp, D1, D2], clock = { t: nowS() }, old = SY.emptyStore(OPp), oldErr = [];
  SY.seatAsk(seatSt, SY.stateAsk(0, { topics: true, blocks: true, pins: true }), { from: D2 });
  const oldTake = (m) => { try { for (const r of m.records) if (SY.picsOnly(r.k)) throw Object.assign(new Error(r.k), { check: 'sync_record' }); SY.takeSync(old, m, { order, now: clock.t }); } catch (e) { oldErr.push(e.check ?? e.message); } };
  async function seatRound() {
    const msgs = dev[OPp].splice(0).filter((m) => m.from === D1), t = (clock.t = Math.max(nowS(), clock.t + 1)), from = [], changed = [], asks = new Map();
    for (const m of msgs) {
      if (m.content?.typ === 'sync') { const w = SY.seatTake(seatSt, m.content, { from: m.from, order, now: t }); changed.push(...w); from.push(...w); }
      else if (m.content?.typ === 'state-ask') asks.set(m.from, SY.seatAsk(seatSt, m.content, { from: m.from }));
    }
    changed.push(...SY.fold(seatSt, SY.project({ contacts: [bo], data: Se.page.data, self: OPp, pictures: Se.page.pictures() }), { by: OPp, now: t, order }));
    if (changed.length) for (const p of SY.forward(seatSt, changed).messages) { dev[D1].push({ from: OPp, label: DL, content: SY.forwardFor(seatSt, p, D1) }); oldTake(SY.forwardFor(seatSt, p, D2)); }
    for (const [d, since] of asks) {
      dev[d].push({ from: OPp, label: DL, content: (await SY.packState(SY.stateBody(seatSt, since, d))).message });
      for (const m of SY.pictureSyncs(seatSt, since, d)) dev[d].push({ from: OPp, label: DL, content: m });
    }
    for (const m of SY.pictureSyncs(seatSt, 0, D2)) oldTake(m);
    if (from.length) Se.page.applyBack(SY.writeBack(from, { self: OPp }));
  }
  const settle = async (w) => { await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); await w.page.serial(async () => {}); };
  const round = async () => { await settle(Se); await seatRound(); await settle(N1); await settle(N1); await settle(Se); };
  const me = async (w) => (await w.call('GET', '/api/state')).body.me?.picture ?? null;
  const boOf = async (w) => { const s = (await w.call('GET', '/api/state')).body; return [...s.groups.contacts, ...s.groups.mine].find((c) => c.did === B)?.picture ?? null; };
  const pic = async (w, of) => (await w.call('GET', `/api/picture?of=${encodeURIComponent(of)}`)).body;

  await N1.page.start?.().catch(() => {});
  const early = await N1.call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: jpeg(500, 1) });
  ok(early.status === 409 && early.body.error.check === 'standby', `a standby before the seat says it takes pictures: 409 standby, as before (${early.status} ${early.body.error?.message})`);
  await N1.sb?.push?.();
  // 1. My picture set at the seat appears on the standby.
  const set = await Se.call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: jpeg(3000, 5) });
  await round(); await round();
  ok(set.status === 200 && (await me(N1)) === set.body.picture && (await pic(N1, 'me')).data === jpeg(3000, 5),
    `a picture set at the seat appears on the standby: the same rev, the same bytes (${set.body.picture} ${await me(N1)})`);
  // 2. A contact's picture received at the seat appears on the standby.
  box[OPp].push({ from: B, name: 'bo', label: PICTURE_LABEL, content: { type: 'image/jpeg', data: jpeg(2000, 6) }, iat: nowS() });
  await round(); await round();
  const boSeat = await boOf(Se);
  ok(boSeat !== null && (await boOf(N1)) === boSeat && (await pic(N1, B)).data === jpeg(2000, 6) && (await pic(N1, B)).local === false,
    `a contact's picture received at the seat appears on the standby (${boSeat} ${await boOf(N1)})`);
  // 3. The standby sets my picture: it goes to the seat, which keeps it, sends it to bo, and it stays on the standby.
  const box0 = box[B].length, mine = await N1.call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: jpeg(4000, 7) });
  const shownAt = await me(N1);
  await round(); await round();
  const toBo = box[B].slice(box0).filter((m) => m.label === PICTURE_LABEL).at(-1);
  ok(mine.status === 200 && shownAt === mine.body.picture && (await me(Se)) === mine.body.picture && (await pic(Se, 'me')).data === jpeg(4000, 7) && toBo?.content.data === jpeg(4000, 7) && (await me(N1)) === mine.body.picture,
    `a standby sets my picture: shown there at once, kept by the seat, sent to bo, still the same on the standby (${JSON.stringify([mine.status, mine.body, await me(Se), Boolean(toBo)])})`);
  // Removed on the standby: gone at the seat (bo told) and here.
  const rm = await N1.call('POST', '/api/picture', { of: 'me', remove: true });
  await round(); await round();
  ok(rm.status === 200 && (await me(Se)) === null && (await me(N1)) === null && box[B].filter((m) => m.label === PICTURE_LABEL).at(-1)?.content.remove === true, 'removed on the standby: gone at the seat (bo told) and on the standby');
  const other = await N1.call('POST', '/api/picture', { of: B, type: 'image/jpeg', data: jpeg(500, 1) });
  ok(other.status === 409 && other.body.error.check === 'standby', 'a contact\'s picture on a standby: the seat\'s (409 standby)');
  // 4. An older standby: no picture record, no error, its records still moving.
  ok(oldErr.length === 0 && !Object.keys(old.records).some(SY.picsOnly) && old.records[`contact/${B}`] !== undefined && old.peer > 0,
    `an older standby (no pictures: 1): no picture record and no error; its contacts still come (${JSON.stringify([oldErr, Object.keys(old.records)])})`);
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
