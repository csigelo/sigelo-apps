// SPDX-License-Identifier: AGPL-3.0-only
// A standby's side of multi-device M2 (design/multi-device §3), for a page or a CLI: a device of the signed list that
// logs in only as its own device DID and reads through the seat. Portable (no node:): the phone app's page and
// `sigelo-agent ui` both run it over the device identity's carrier.
//
//   const sb = makeStandby({ carrier, self, operator, records: { read() → text | null, write(text) }, seat })
//   sb.take(msgs)          device messages from the operator (carrier.takeDevices()): mirror → items, sent → answers, sync and
//                          an inline state → the records, topic-done → topics; the rest (list, snapshot, …) for the host's
//                          device round. → { items: [Item], sent: [{ rid, status, id?, check?, topic? }], topics: [{ rid,
//                          status, topic?, check?, say? }], records: n, rest: [msg] }
//   await sb.send({ to, label?, content, topic? })  a message through the seat (topic: in that topic) → { rid, status:
//                          'waiting' } (status 'queued': this device is offline; either way the request waits, at the relay
//                          or here, for the seat)
//   await sb.askTopic({ do, contact, topic?, name?, icon?, on? })  a topic step through the seat (mirror.mjs topic-ask) → { rid }
// This device knows topics (design/topics.md §2): its syncs and state-asks say topics: 1, and it asks every record once
// (a state since 0) when it has not said so before, so the seat's topics' records reach a device that upgraded. It knows
// blocks the same way (blocks: 1, blocks_said): the seat's block/<DID> records say which contacts show "Blocked" here; and
// pins (pins: 1, pins_said): pin/… and pins/…, the chats and messages this person pinned, edited on any device; and pictures
// (pictures: 1, pictures_said): pic/me and pic/<DID>, mine and my contacts' (the seat sends them after a state, by syncs).
//   await sb.edit(k, val, { after? })  an edit of mine (sync.mjs deviceEdit: agent/* and group/* refused sync_seat_only), sent
//                          at once; after: the changed record's t, so this edit's t is later even within its second
//   await sb.fetch(id)     a mirrored file's bytes asked of the seat
//   await sb.push()        my edits not acked yet; a state-ask when this device has no records yet
//   sb.contacts()          the contacts as records give them, in the shape carrier.contacts() lists them
//   sb.seat()              { name, order? } of the device holding the seat (seat(): the host's, from its list; order: the
//                          list's device DIDs, for the merge's ties); sb.operator(): the operator's original DID; sb.self():
//                          this device's DID
// History records (itemRecord): a mirrored Item as the page's history keeps a message ({ kind: in | out, did, text, …,
// mid: the Item's id }); a file's metadata with `fetch` (its id), never its bytes; a group's message { kind: group, gid, dir }.
import { DEVICE_LABEL, DEVICE_SEND } from './carrier.mjs';
import { PHOTO_LABEL, checkPhoto } from './photo.mjs';
import { VOICE_LABEL, checkVoice } from './voice.mjs';
import * as SY from './sync.mjs';
import { fetchMessage, readMirror, readSent, readTopicDone, rid as newRid, sendMessage, topicAsk } from './mirror.mjs';

const nowS = () => Math.floor(Date.now() / 1000);

/** A mirrored Item as a page history record (no n; at: when the seat took or sent it). name: the contact's name here. */
export function itemRecord(it, name = null) {
  // A group's message: kept apart from the 1:1 chats (kind group, its gid), for the standby's group chats.
  if (it.group !== undefined) {
    // A home group's entry (agent seats): content { text, name (its author's, in the group), seq?, file?: { name, size } }.
    const c = it.content, f = c?.file, who = name ?? (typeof c?.name === 'string' ? c.name : null);
    const text = it.cut ? 'A long message: open it on the main device.' : typeof c === 'string' ? c : f && typeof f.name === 'string' ? `file ${f.name} (${Number(f.size) || 0} bytes)${typeof c.text === 'string' && c.text ? `: ${c.text}` : ''}` : typeof c?.text === 'string' ? c.text : JSON.stringify(c ?? null);
    return { kind: 'group', dir: it.dir, gid: it.group, did: it.contact, name: who, mid: it.id, label: it.label, iat: it.iat, at: it.at, text };
  }
  const base = { did: it.contact, name, mid: it.id, label: it.label, iat: it.iat, at: it.at, ...(typeof it.topic === 'string' && { topic: it.topic }) };
  const kind = it.dir === 'out' ? 'out' : 'in', out = kind === 'out' ? { id: it.id, status: 'sent' } : {};
  if (it.file) return { kind, ...base, ...out, text: `file ${it.file.name} (${it.file.size} bytes)`, file: { name: it.file.name, size: it.file.size, sha256: it.file.sha256, via: 'mirror', transfer: null, ...(typeof it.file.caption === 'string' && { caption: it.file.caption }) }, fetch: it.file.id };
  if (it.cut) return { kind, ...base, ...out, text: 'A long message: open it on the main device.' };
  if (it.label === PHOTO_LABEL) { try { return { kind, ...base, ...out, text: 'Photo', photo: checkPhoto(it.content) }; } catch {} }
  if (it.label === VOICE_LABEL) { try { return { kind, ...base, ...out, text: 'Voice message', voice: checkVoice(it.content) }; } catch {} }
  const c = it.content;
  return { kind, ...base, ...out, text: typeof c === 'string' ? c : typeof c?.text === 'string' ? c.text : JSON.stringify(c ?? null) };
}

/** A contact record's value in the shape carrier.contacts() lists a contact (no keys, no pairing: the seat holds those). */
export function contactOfRecord(did, v) {
  return { did, name: typeof v.name === 'string' ? v.name : did.slice(-8), current_did: typeof v.did === 'string' ? v.did : did, chain: [...new Set([did, typeof v.did === 'string' ? v.did : did])],
    revoked: false, relay: v.relay ?? null, queued: 0, re_pair: null, fingerprint: v.words ?? null, pair: null, ours: v.ours === true, kin: v.kin ?? null, tier: v.tier ?? 'friend', tier_by: null,
    presence: v.presence ?? null, kind_peer: v.kind ?? null, prekeys: true, waiting: null, seen_upto: null, seen_peer: false, mirrored: true };
}

export function makeStandby({ carrier, self, operator, records, seat = () => null, clock = nowS }) {
  const fresh = () => { const t = records.read(); return t ? SY.readStore(t) : SY.emptyStore(operator()); };
  // The records read for a look (records(), contacts()): parsed once per text, as the pictures make it larger (not to change).
  let memo = { text: undefined, st: null };
  const read = () => { const t = records.read(); if (t !== memo.text || !memo.st) memo = { text: t, st: t ? SY.readStore(t) : SY.emptyStore(operator()) }; return memo.st; };
  const withStore = (fn) => { const st = fresh(), was = JSON.stringify(st), r = fn(st), now = JSON.stringify(st); if (now !== was) records.write(now); return r; };
  const toSeat = (content) => carrier.send(operator(), content, { label: DEVICE_LABEL, internal: DEVICE_SEND });
  const order = () => seat()?.order ?? [];
  const sb = {
    seat: () => seat(),
    operator: () => operator(),
    self: () => self(),
    records: () => read(),
    contacts() {
      const st = read();
      const blocked = (d) => { const b = st.records[`block/${d}`]; return Boolean(b && b.del !== true && b.val); };
      return Object.entries(st.records).filter(([k, r]) => k.startsWith('contact/') && r.del !== true && r.val).map(([k, r]) => ({ ...contactOfRecord(k.slice(8), r.val), blocked: blocked(k.slice(8)) }));
    },
    take(msgs) {
      const out = { items: [], sent: [], topics: [], records: 0, rest: [] }, op = operator();
      for (const m of msgs ?? []) {
        const x = m?.content, typ = x?.typ;
        if (m?.from !== op || !['mirror', 'sent', 'sync', 'state', 'topic-done'].includes(typ) || (typ === 'state' && typeof x.data !== 'string')) { out.rest.push(m); continue; }
        try {
          if (typ === 'mirror') out.items.push(...readMirror(x).items);
          else if (typ === 'sent') out.sent.push(readSent(x));
          else if (typ === 'topic-done') out.topics.push(readTopicDone(x));
          else if (typ === 'sync') {
            const r = withStore((st) => SY.takeSync(st, x, { order: order(), now: clock() }));
            out.records += r.won.length;
            if (r.gap !== null) void toSeat(SY.stateAsk(r.gap, { topics: true, blocks: true, pins: true, pictures: true })).catch(() => {});
          } else {
            // A state inline (a state as a file needs the CLI's device sync: the host's round).
            out.stateTaken = x;
          }
        } catch { /* a malformed one: dropped */ }
      }
      return out;
    },
    /** An inline state (from take's stateTaken) opened and taken. → how many records changed. */
    async takeState(x) {
      const body = await SY.openState(x, SY.inlineBytes(x));
      return withStore((st) => SY.takeState(st, body, { order: order(), now: clock(), by: self() }));
    },
    async send({ to, label = '', content, topic = null }) {
      const r = newRid(), msg = sendMessage({ rid: r, to, label, content, topic });
      try { const s = await toSeat(msg); return { rid: r, status: s?.status === 'queued' ? 'queued' : 'waiting' }; } catch (e) {
        if (/queued/.test(e.message)) return { rid: r, status: 'queued' };
        throw e;
      }
    },
    async edit(k, val, { after = 0 } = {}) {
      // after: the t of the record this edit changes (an acknowledgement in the same second still wins: t after + 1).
      const rec = withStore((st) => SY.deviceEdit(st, k, val, { by: self(), now: Math.max(clock(), after + 1), order: order() }));
      await sb.push();
      return rec;
    },
    async fetch(id) { await toSeat(fetchMessage(id)); return { asked: true }; },
    async askTopic(x) { const r = newRid(); await toSeat(topicAsk({ rid: r, ...x })); return { rid: r }; },
    async push() {
      // Every record asked for when none is here, or once when this device has not said it knows topics (topics_said) or
      // blocks (blocks_said) or pins (pins_said) or pictures (pictures_said) yet.
      const { msgs, ask } = withStore((st) => ({ msgs: SY.outgoing(st, { by: self(), topics: true, blocks: true, pins: true, pictures: true }), ask: (st.peer === 0 && Object.keys(st.records).length === 0) || st.topics_said !== 1 || st.blocks_said !== 1 || st.pins_said !== 1 || st.pictures_said !== 1 }));
      for (const m of msgs) await toSeat(m);
      if (ask) { await toSeat(SY.stateAsk(0, { topics: true, blocks: true, pins: true, pictures: true })); withStore((st) => { st.topics_said = 1; st.blocks_said = 1; st.pins_said = 1; st.pictures_said = 1; }); }
      return { sent: msgs.reduce((n, m) => n + m.records.length, 0), asked: ask };
    },
  };
  return sb;
}
