// SPDX-License-Identifier: AGPL-3.0-only
// Storage (storage.mjs, page.mjs's /api/storage*, design/storage.md): the pure parts (media kinds, the matcher, the label
// shapes, the consent's steps, the sweep's order), then two pages (ana, bo) over stand-in carriers that hand each other's
// messages over: the totals, Free here (the bytes go, stubs stay, nothing told to the contact), the three delete scopes, the
// Delete for both handshake (propose, accept, decline, off; a delete refused without consent, applied with it, to any message
// of that chat only), Get again (asked, sent back into its own message, or declined: "none"), the rules and the sweep; then
// Get again among my devices: a seat and two standbys (one holds → restored; none → devices_none, then the contact step;
// one offline → counted silent; a standby's ask relayed by the seat; freed on all and acknowledged → the contact step at once).
//   node apps/contact/test-storage.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import * as S from './storage.mjs';
import { makePage } from './page.mjs';
import { makeStandby } from './standby.mjs';
import * as SY from './sync.mjs';
import * as G2 from './group2.mjs';
import { gifRoutes, loopType } from './gifs.mjs';

let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const DAY = 86400, now = () => Math.floor(Date.now() / 1000);

// ================================================================ the pure parts
{
  ok(S.mediaKind({ voice: {} }) === 'voice' && S.mediaKind({ photo: { name: 'x.jpg' } }) === 'photos' && S.mediaKind({ photo: { name: 'IMG_20261209_101010.jpg' } }) === 'camera'
    && S.mediaKind({ file: { name: 'cat-ab1.gif.mp4' } }) === 'gifs' && S.mediaKind({ file: { name: 'a.mp4' } }) === 'videos' && S.mediaKind({ file: { name: 'song.flac' } }) === 'music'
    && S.mediaKind({ file: { name: 'a.png' } }) === 'photos' && S.mediaKind({ file: { name: 'plan.pdf' } }) === 'files' && S.mediaKind({ text: 'hi' }) === null,
  'mediaKind: voice, photos, camera shots by their name, GIFs (.gif.mp4), videos, music, pictures sent as files, files; a text none');
  const recs = [{ n: 1, kind: 'in', did: 'A', text: 'ok', iat: 1000, at: 1003 }, { n: 2, kind: 'in', did: 'A', text: 'ok', iat: 5000, at: 5001 }, { n: 3, kind: 'out', did: 'A', text: 'ok', at: 5000 }, { n: 4, kind: 'in', did: 'B', text: 'ok', iat: 5000 }];
  const d = S.descOf(recs[2]);
  ok(d.by === 's' && d.at === 5000 && /^[0-9a-f]{16}$/.test(d.h) && S.findMsg(recs, 'A', d)?.n === 3 && S.findMsg(recs, 'A', d, { flip: true })?.n === 2 && S.findMsg(recs, 'A', { ...d, at: 1200 }, { flip: true })?.n === 1
    && S.findMsg(recs, 'B', d, { flip: true })?.n === 4 && S.findMsg(recs, 'A', { ...d, h: '0'.repeat(16) }) === null && S.findMsg(recs, 'A', { ...d, at: 5000 + 31 * DAY }) === null && S.findMsg(recs, 'A', { ...d, x: 1 }) === null,
  'findMsg: by the hash and the author (flipped for the contact), the nearest in time; another chat apart; another hash, past 30 days, or an odd field: none');
  ok(S.bothOf({ do: 'propose' })?.do === 'propose' && S.bothOf({ do: 'propose', x: 1 }) === null && S.bothOf({ do: 'delete', msgs: [d] })?.msgs.length === 1 && S.bothOf({ do: 'delete', msgs: [] }) === null
    && S.bothOf({ do: 'delete', msgs: Array(S.DEL_MAX + 1).fill(d) }) === null && S.bothOf({ do: 'delete', msgs: [{ ...d, by: 'x' }] }) === null && S.bothOf({ do: 'clear', upto: 5 })?.upto === 5
    && S.bothOf({ do: 'clear', upto: -1 }) === null && S.bothOf({ do: 'nuke' }) === null && S.bothOf('propose') === null && S.bothOf(null) === null,
  'bothOf: the four steps, a delete of 1 to DEL_MAX messages, a clear up to a time; an extra field, none or too many, a bad author, an unknown step or a non-object refused');
  const last = { h: d.h, by: 'r', at: 5000 };
  ok(S.bothOf({ do: 'clear', upto: 5, last })?.last.by === 'r' && S.bothOf({ do: 'clear', upto: 5, last: { ...last, by: 's' } }) === null && S.bothOf({ do: 'clear', upto: 5, last: 'x' }) === null,
    'bothOf: a clear may name the newest of the receiver\'s messages the sender had (last, by r); by s or a bad one refused');
  // A clear from the contact (A's side, flipped): theirs up to upto by their clock; mine up to the one they had, none after.
  const cr = [{ n: 1, kind: 'out', did: 'A', text: 'seen', at: 100 }, { n: 2, kind: 'in', did: 'A', text: 'theirs', iat: 150, at: 9000 }, { n: 3, kind: 'out', did: 'A', text: 'unseen', at: 90 },
    { n: 4, kind: 'in', did: 'A', text: 'late', iat: 400, at: 9001 }, { n: 5, kind: 'out', did: 'B', text: 'seen', at: 100 }];
  const ns = (v) => cr.filter(S.clearPick(cr, 'A', v)).map((r) => r.n).join();
  const seen = { ...S.descOf(cr[0]), by: 'r' };
  ok(ns({ do: 'clear', upto: 200, last: seen }) === '1,2' && ns({ do: 'clear', upto: 200 }) === '2' && ns({ do: 'clear', upto: 200, last: { ...seen, h: '0'.repeat(16), at: 110 } }) === '1,2,3'
    && S.lastIn([...cr, { n: 6, kind: 'in', did: 'A', text: 'Asks to allow Delete for both', both: { do: 'propose' }, at: 9002 }], 'A')?.at === 400,
    'clearPick: theirs by their time (a later one stays), mine up to the one they had (by n: a message of mine written after stays even when its clock says earlier), none without it, by time when it is gone; lastIn skips the Delete for both lines');
  // A `last` that matches nothing here, made up far ahead (Fable M-9): by time, never past the tap, never one still queued.
  const cq = [...cr, { n: 7, kind: 'out', did: 'A', text: 'after the tap', at: 5000 }, { n: 8, kind: 'out', did: 'A', text: 'queued', at: 120, status: 'queued' }];
  ok(cq.filter(S.clearPick(cq, 'A', { do: 'clear', upto: 200, last: { h: '0'.repeat(16), by: 'r', at: 9e15 } })).map((r) => r.n).join() === '1,2,3',
    'clearPick: an unmatched last far ahead takes mine only up to the time they tapped, none still queued');
  // The clear passed on to my devices (clearFrees): by the seat's times up to the first message kept, the later ones named.
  const dr = [{ n: 1, kind: 'in', did: 'A', text: 'after tap', iat: 200, at: 1000 }, { n: 2, kind: 'in', did: 'A', text: 'before tap', iat: 100, at: 1010 }, { n: 3, kind: 'in', did: 'A', text: 'old', iat: 50, at: 900 }];
  const dg = dr.filter(S.clearPick(dr, 'A', { do: 'clear', upto: 150 })), fv = S.clearFrees(dr, 'A', dg, 2000);
  const took = dr.filter((r) => fv.some((f) => (f.only ? f.only.some((d) => S.findMsg(dr, 'A', d) === r) : (r.at ?? 0) <= f.upto)));
  ok(dg.map((r) => r.n).join() === '2,3' && took.map((r) => r.n).sort().join() === '2,3' && fv[0].upto === 900 && fv[1].only.length === 1 && S.clearFrees(dr, 'A', [], 1).length === 0,
    `clearFrees: a device takes what the clear took, not the one written after the tap that came first (${JSON.stringify(fv)})`);
  const sha = 'a'.repeat(64);
  ok(S.againOf({ do: 'ask', sha256: sha, name: 'x.jpg' })?.name === 'x.jpg' && S.againOf({ do: 'ask', sha256: sha, name: 'a\u0000b' })?.name === 'ab' && S.againOf({ do: 'none', sha256: sha })?.do === 'none'
    && S.againOf({ do: 'none', sha256: sha, name: 'x' }) === null && S.againOf({ do: 'ask', sha256: 'zz' }) === null && S.againOf({ do: 'ask', sha256: sha, name: 'x'.repeat(201) }) === null,
  'againOf: ask (a control character dropped from the name) and none; a bad sha256, a long name or an extra field refused');
  const st = (s, x, w) => S.bothStep(s, x, w)?.state ?? null;
  ok(st('off', 'propose', 'me') === 'mine' && st('mine', 'accept', 'them') === 'on' && st('off', 'accept', 'them') === null && st('off', 'propose', 'them') === 'theirs' && st('theirs', 'accept', 'me') === 'on'
    && st('theirs', 'propose', 'me') === 'on' && st('mine', 'propose', 'them') === 'on' && st('mine', 'decline', 'them') === 'off' && st('theirs', 'decline', 'me') === 'off' && st('on', 'off', 'them') === 'off'
    && st('on', 'off', 'me') === 'off' && st('off', 'off', 'me') === null && st('on', 'decline', 'them') === null && st('on', 'propose', 'them') === null,
  'bothStep: propose → accept (or crossing proposals) turns it on; decline answers a proposal; off from any state; an accept or decline nobody asked for changes nothing');
  const T = 100 * DAY, E = (did, at, size, key) => ({ did, at, size, key });
  const es = [E('A', T - 40 * DAY, 10, 'a1'), E('A', T - 2 * DAY, 30, 'a2'), E('B', T - 40 * DAY, 20, 'b1'), E('C', T - 50 * DAY, 99, 'c1'), E('B', T - 1 * DAY, 3e9, 'b2')];
  const keys = (p) => p.map((e) => e.key).join();
  ok(keys(S.sweepPlan(es, { rules: { days: 30 }, chats: { C: { keep: 'forever' } }, now: T })) === 'b1,a1' && keys(S.sweepPlan(es, { rules: { days: 0 }, chats: { A: { days: 7 } }, now: T })) === 'a1'
    && keys(S.sweepPlan(es, { rules: { cap: 2 }, chats: {}, now: T })) === 'c1,b1,a1,a2,b2' && keys(S.sweepPlan(es, { rules: { cap: 2 }, chats: { B: { keep: 'forever' } }, now: T })) === 'c1,a1,a2'
    && keys(S.sweepPlan(es, { rules: {}, chats: {}, now: T })) === '',
  'sweepPlan: past the days (a chat\'s own days over the rule\'s; kept forever never), then the size limit oldest first; no rules nothing');
}

// ================================================================ two pages over stand-in carriers
{
  const A = 'did:sigelo:zAna111111', B = 'did:sigelo:zBo2222222';
  const box = { [A]: [], [B]: [] }, files = new Map(), discarded = [], failSend = { on: false };
  function world(me, other, name, otherName) {
    const hist = { t: '' }, data = { t: null }, tl = { in: [], out: [] }, sent = [];
    const person = { did: other, name: otherName, chain: [other], revoked: false, pair: 'p' };
    const X = {
      list: () => ({ in: tl.in.slice(), out: tl.out.slice() }), forget: ({ id }) => { const r = tl.in.find((x) => x.id === id); tl.in = tl.in.filter((x) => x.id !== id); return r ? { saved: r.saved } : {}; },
      accept: ({ id }) => { const r = tl.in.find((x) => x.id === id); if (r) r.state = 'accepted'; return r; },
      prepare: async (src) => ({ src, name: 'x', size: 1 }), sendTo: async ({ to, f }) => { sent.push({ to, src: f.src }); return { id: 'tx', name: 'x', size: 1, sha256: '' }; },
      settings: () => ({}), torCaps: async () => ({}), torConfig: () => ({}), loadRtc: async () => null,
    };
    const engine = { st: (f) => f({ out: {} }), kick: async () => {}, superseded() {} };
    const real = {
      relay: 'relay.test', filesDir: `${name}/files`,
      contacts: () => ({ contacts: [person], invites: [], answers: [], failed: [], renewing: [], publics: [] }),
      platform: { files: { read: (f) => files.get(f) ?? null, remove: (f) => { files.delete(f); }, write: (f, b) => files.set(f, b) } },
      inbox: async () => ({ messages: box[me].splice(0), events: [], dropped: {} }),
      send: async (to, content, { label = '' } = {}) => { if (failSend.on) throw new Error('the relay refused it'); box[to].push({ from: me, name, label, content, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; },
      sendAll: async (to, texts, { label = '' } = {}) => texts.map((t) => { box[to].push({ from: me, name, label, content: t, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; }),
    };
    const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
    const page = makePage({ makeCarrier: () => carrier, link: {}, linksFile: `${name}.links.json`, codeKind: () => 'invite', unlogged: /^$/,
      store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
      hooks: { me: () => ({ did: me, original: me, chain: [me] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true,
        transfers: { lib: X, identity: `${name}.json`, make: () => engine, discard: async (doc) => { discarded.push(doc); return true; }, pick: async () => null } } });
    const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
    return { page, call, tl, sent, hist, data, engine };
  }
  const ana = world(A, B, 'ana', 'bo'), bo = world(B, A, 'bo', 'ana');
  const msgs = async (w, did) => (await w.call('GET', `/api/messages?contact=${encodeURIComponent(did)}`)).body.messages;
  const drain = async () => { await ana.page.drain(); await bo.page.drain(); await new Promise((r) => setTimeout(r, 5)); await ana.page.serial(async () => {}); await bo.page.serial(async () => {}); };
  const T0 = now();
  // ana's chat with bo: two texts, a received file (saved in her files), a photo received (its transfer done), a file she sent (kept doc).
  files.set('ana/files/plan.pdf', new Uint8Array(1000)); files.set('ana/files/IMG_1.jpg', new Uint8Array(4000));
  const phSha = 'b'.repeat(64), fiSha = 'c'.repeat(64), myShaA = 'd'.repeat(64);
  ana.tl.in.push({ id: 't1', from: B, sha256: phSha, state: 'done', saved: 'ana/files/IMG_1.jpg', size: 4000, name: 'IMG_1.jpg' });
  ana.page.record({ kind: 'in', did: B, name: 'bo', text: 'hello', iat: T0 - 50 });
  ana.page.record({ kind: 'out', did: B, text: 'hi bo', status: 'sent', at: T0 - 40 });
  ana.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file plan.pdf (1000 bytes), saved at ana/files/plan.pdf', file: { name: 'plan.pdf', size: 1000, sha256: fiSha, via: 'relay', transfer: null }, saved: 'ana/files/plan.pdf', iat: T0 - 30 });
  ana.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-photo/0', text: 'Photo', photo: { type: 'image/jpeg', data: '/9j/', w: 4, h: 3, sha256: phSha, size: 4000, name: 'IMG_1.jpg' }, iat: T0 - 20 });
  ana.page.record({ kind: 'out', did: B, label: 'sigelo-file/0', text: 'File: song.mp3', file: { name: 'song.mp3', size: 7000, sha256: myShaA, via: null, transfer: null }, status: 'sent', at: T0 - 10, doc: 'doc-song' });
  // bo's side of it: the same texts, the file he sent and the photo (his kept docs).
  bo.page.record({ kind: 'out', did: A, text: 'hello', status: 'sent', at: T0 - 50 });
  bo.page.record({ kind: 'in', did: A, name: 'ana', text: 'hi bo', iat: T0 - 40 });
  bo.page.record({ kind: 'out', did: A, label: 'sigelo-file/0', text: 'File: plan.pdf', file: { name: 'plan.pdf', size: 1000, sha256: fiSha, via: null, transfer: null }, status: 'sent', at: T0 - 30, doc: 'doc-plan' });

  const s0 = (await ana.call('GET', '/api/storage')).body, c0 = s0.chats.find((c) => c.did === B);
  ok(s0.can_free === true && c0?.files === 3 && c0.media.files === 1000 && c0.media.photos === 4000 && c0.media.music === 7000 && c0.messages > 0 && c0.total === c0.messages + 12000 && s0.here.messages >= c0.messages && c0.keep === 'rules' && c0.both === 'off',
    `GET /api/storage: per chat its lines' bytes and its media by kind (a file, a photo, music), the totals, keep and consent (${JSON.stringify(c0)})`);
  const one = (await ana.call('GET', `/api/storage/chat?contact=${encodeURIComponent(B)}`)).body;
  ok(one.total === c0.total && one.name === 'bo', 'GET /api/storage/chat: the one chat, the same numbers');

  // Free on this device: the bytes go (the file deleted, the photo's transfer removed, the doc let go), the messages stay as stubs.
  const boHad = bo.hist.t;
  const fr = await ana.call('POST', '/api/storage/free', { contact: B, where: 'here' });
  const am = await msgs(ana, B);
  ok(fr.status === 200 && fr.body.files === 3 && fr.body.freed === 12000 && !files.has('ana/files/plan.pdf') && !files.has('ana/files/IMG_1.jpg') && discarded.includes('doc-song') && ana.tl.in.length === 0
    && am.length === 5 && am.filter((m) => m.freed).length === 3 && am.find((m) => m.file?.name === 'song.mp3')?.kept !== true,
    `Free on this device: 3 files, 12,000 bytes gone; the five messages stay, three as stubs (freed) (${JSON.stringify(fr.body)})`);
  const fd = await ana.call('GET', `/api/files/data?n=${am.find((m) => m.file?.name === 'plan.pdf').n}`);
  await drain();
  ok(fd.status === 404 && box[B].length === 0 && bo.hist.t === boHad, 'a freed file is not readable here; the contact is told nothing (no message, its chat unchanged)');
  ok((await ana.call('POST', '/api/storage/free', { contact: B, where: 'nowhere' })).status === 400 && (await ana.call('POST', '/api/storage/free', { contact: 'did:sigelo:zNobody', where: 'here' })).status === 404,
    'Free: a bad where 400, a stranger 404');

  // Get again: asked of bo with a labelled request; he holds plan.pdf (his kept doc) and sends it; it comes back into her message.
  const pl = am.find((m) => m.file?.name === 'plan.pdf');
  // No other device of hers: the stub offers the contact step at once; "my devices" answers none, and bo is told nothing.
  const lone = await ana.call('POST', '/api/storage/again', { contact: B, n: pl.n });
  await drain();
  ok(pl.get_again === null && pl.get_again_where === 'contact' && lone.body.state === 'devices_none' && lone.body.asked === 0 && box[B].length === 0 && !(await msgs(bo, A)).some((m) => m.again),
    `Get again with no other device: get_again_where contact; asking my devices is none at once, the contact never asked (${JSON.stringify(lone.body)})`);
  ok((await ana.call('POST', '/api/storage/again', { contact: B, n: pl.n, where: 'anywhere' })).status === 400, 'Get again: a bad where 400');
  const ga = await ana.call('POST', '/api/storage/again', { contact: B, n: pl.n, where: 'contact' });
  await drain();
  const bm = await msgs(bo, A), ask = bm.find((m) => m.again);
  ok(ga.status === 200 && ga.body.state === 'asked' && ask?.again.sha256 === fiSha && ask.again.name === 'plan.pdf' && ask.again.have === true && ask.again.state === 'asked' && (await msgs(ana, B)).find((m) => m.n === pl.n).get_again === 'asked',
    `Get again: asked (get_again asked); bo sees "asks for plan.pdf again", which he holds (${JSON.stringify(ask?.again)})`);
  const sa = await bo.call('POST', '/api/storage/again/answer', { contact: A, n: ask.n, send: true }), twice = await bo.call('POST', '/api/storage/again/answer', { contact: A, n: ask.n, send: false });
  ok(sa.status === 200 && sa.body.state === 'sent' && bo.sent.at(-1)?.src?.doc === 'doc-plan' && twice.status === 409, `bo sends it: his kept doc offered again; answered once (${JSON.stringify(bo.sent.at(-1))}, ${twice.status})`);
  // The file's message: into the freed one, no new bubble.
  files.set('ana/files/plan (1).pdf', new Uint8Array(1000));
  box[A].push({ from: B, contact: 'bo', type: 'file', label: 'sigelo-file/0', name: 'plan.pdf', size: 1000, sha256: fiSha, path: 'ana/files/plan (1).pdf', transfer: 't2', via: 'direct', iat: now() });
  await drain();
  const am2 = await msgs(ana, B), back = am2.find((m) => m.n === pl.n);
  ok(am2.length === 5 && back && !back.freed && (await ana.call('GET', `/api/files/data?n=${pl.n}`)).status === 200,
    `the file came back into its own message (no new one), readable again (${JSON.stringify(back)})`);
  // Declined: "none" told, the stub says no copy came.
  const ph = am2.find((m) => m.photo);
  await ana.call('POST', '/api/storage/again', { contact: B, n: ph.n, where: 'contact' });
  await drain();
  const ask2 = (await msgs(bo, A)).filter((m) => m.again).at(-1);
  ok(ask2.again.have === false, 'bo has no copy of the photo: have false (the page offers only "Say no copy")');
  const sx = await bo.call('POST', '/api/storage/again/answer', { contact: A, n: ask2.n, send: true }), sn = await bo.call('POST', '/api/storage/again/answer', { contact: A, n: ask2.n, send: false });
  await drain();
  ok(sx.status === 409 && sx.body.error.check === 'file_gone' && sn.body.state === 'declined' && (await msgs(ana, B)).find((m) => m.n === ph.n).get_again === 'none',
    'no copy: Send refused file_gone; Decline tells "none"; her stub says get_again none');
  ok((await ana.call('POST', '/api/storage/again', { contact: B, n: am2.find((m) => m.text === 'hello').n, where: 'contact' })).status === 409, 'Get again on a message with no freed media: 409');

  // Delete for both: refused before consent; bo's forged delete ignored; propose → accept; then either deletes any message.
  const noC = await ana.call('POST', '/api/storage/delete', { contact: B, n: [am2[0].n], where: 'everywhere' });
  box[A].push({ from: B, name: 'bo', label: S.BOTH_LABEL, content: { do: 'delete', msgs: [S.descOf({ kind: 'out', text: 'hi bo', at: T0 - 40 })] }, iat: now() });
  box[A].push({ from: B, name: 'bo', label: S.BOTH_LABEL, content: { do: 'accept' }, iat: now() });
  await drain();
  ok(noC.status === 409 && noC.body.error.check === 'both_off' && (await msgs(ana, B)).some((m) => m.text === 'hi bo') && (await ana.call('GET', '/api/state')).body.groups?.contacts?.concat((await ana.call('GET', '/api/state')).body.groups?.mine ?? []).find((c) => c.did === B)?.both === 'off',
    'without consent: Delete everywhere 409 both_off; a delete from bo ignored (her message stays); an accept nobody asked for changes nothing');
  const pr = await ana.call('POST', '/api/storage/both', { contact: B, do: 'propose' });
  await drain();
  const bl = (await msgs(bo, A)).at(-1);
  ok(pr.body.both === 'mine' && bl.both?.do === 'propose' && bl.dir === 'in' && (await bo.call('GET', '/api/storage')).body.both.some((x) => x.did === A && x.state === 'theirs'),
    'propose: ana\'s state mine; bo told by a line (Asks to allow), his state theirs, listed under Delete for both');
  const ac = await bo.call('POST', '/api/storage/both', { contact: A, do: 'accept' });
  await drain();
  ok(ac.body.both === 'on' && (await ana.call('GET', '/api/storage/chat?contact=' + encodeURIComponent(B))).body.both === 'on' && (await msgs(ana, B)).at(-1).both?.do === 'accept', 'accept: on on both sides, ana told');
  // bo deletes ana's own message "hi bo" everywhere (any message of the chat, by design).
  const bHi = (await msgs(bo, A)).find((m) => m.text === 'hi bo');
  const de = await bo.call('POST', '/api/storage/delete', { contact: A, n: [bHi.n], where: 'everywhere' });
  await drain();
  const am3 = await msgs(ana, B);
  ok(de.status === 200 && de.body.deleted === 1 && !(await msgs(bo, A)).some((m) => m.text === 'hi bo') && !am3.some((m) => m.text === 'hi bo') && am3.some((m) => m.text === 'hello') && am3.at(-1).both?.do === 'delete',
    `Delete everywhere: gone on both sides (her own message, deleted by bo), the rest stays, a line says it (${JSON.stringify(de.body)})`);
  const frees = JSON.parse(ana.data.t).storage.frees;
  ok(Object.values(frees).some((v) => v.chat === B && v.msgs === true && v.only?.length === 1), 'the seat passes the delete to its other devices: a free record with that message');
  // A delete of a message of another chat: only this chat's are ever matched.
  box[A].push({ from: B, name: 'bo', label: S.BOTH_LABEL, content: { do: 'delete', msgs: [{ h: '0'.repeat(16), by: 'r', at: now() }] }, iat: now() });
  box[A].push({ from: B, name: 'bo', label: S.BOTH_LABEL, content: { do: 'delete', msgs: 'all' }, iat: now() });
  await drain();
  const am4 = await msgs(ana, B);
  ok(am4.filter((m) => !m.both).length === am3.filter((m) => !m.both).length && am4.length === am3.length && (await ana.call('GET', '/api/state')).body.events !== undefined,
    'a delete matching nothing deletes nothing and writes no line (never "deleted 0 messages"); a malformed one dropped');
  // Off: either side, the other told; a delete after it ignored.
  const of = await ana.call('POST', '/api/storage/both', { contact: B, do: 'off' });
  await drain();
  ok(of.body.both === 'off' && (await bo.call('GET', '/api/storage/chat?contact=' + encodeURIComponent(A))).body.both === 'off' && (await msgs(bo, A)).at(-1).both?.do === 'off', 'off: off on both sides, bo told');
  const de2 = await bo.call('POST', '/api/storage/delete', { contact: A, where: 'everywhere' });
  ok(de2.status === 409 && (await ana.call('POST', '/api/storage/both', { contact: B, do: 'accept' })).status === 409, 'after off: Clear everywhere 409; an accept with nothing asked 409 both_state');
  // Decline.
  await bo.call('POST', '/api/storage/both', { contact: A, do: 'propose' }); await drain();
  const dc = await ana.call('POST', '/api/storage/both', { contact: B, do: 'decline' }); await drain();
  ok(dc.body.both === 'off' && (await bo.call('GET', '/api/storage/chat?contact=' + encodeURIComponent(A))).body.both === 'off', 'decline: off on both sides');
  // Clear for both with consent: every message of the chat up to then, both sides.
  await ana.call('POST', '/api/storage/both', { contact: B, do: 'propose' }); await drain();
  await bo.call('POST', '/api/storage/both', { contact: A, do: 'accept' }); await drain();
  const cl = await ana.call('POST', '/api/storage/delete', { contact: B, where: 'everywhere' }); await drain();
  ok(cl.status === 200 && (await msgs(ana, B)).every((m) => m.both) && (await msgs(bo, A)).every((m) => m.both), `Clear everywhere: only the lines saying so are left on both sides (${JSON.stringify(cl.body)})`);
  // A clear takes on bo's side only what ana had: his message she never got stays, even with his clock behind hers.
  bo.page.record({ kind: 'out', did: A, text: 'she saw this', status: 'sent', at: now() - 20 }); ana.page.record({ kind: 'in', did: B, name: 'bo', text: 'she saw this', iat: now() - 20 });
  bo.page.record({ kind: 'out', did: A, text: 'not yet with her', status: 'sent', at: now() - 10 });
  ana.page.record({ kind: 'out', did: B, text: 'ana before', status: 'sent', at: now() - 5 }); bo.page.record({ kind: 'in', did: A, name: 'ana', text: 'ana before', iat: now() - 5 });
  const cl2 = await ana.call('POST', '/api/storage/delete', { contact: B, where: 'everywhere' }); await drain();
  const bt = (await msgs(bo, A)).filter((m) => !m.both).map((m) => m.text).join();
  ok(cl2.status === 200 && bt === 'not yet with her' && (await msgs(ana, B)).every((m) => m.both), `Clear everywhere: bo keeps the message ana never had, the rest gone on both sides (${bt})`);
  // Delete everywhere is done here first: a send that fails after answers its error, the message gone here all the same.
  ana.page.record({ kind: 'out', did: B, text: 'send fails', status: 'sent', at: now() });
  failSend.on = true;
  const fe = await ana.call('POST', '/api/storage/delete', { contact: B, n: [(await msgs(ana, B)).find((m) => m.text === 'send fails').n], where: 'everywhere' });
  failSend.on = false;
  ok(fe.status >= 400 && !(await msgs(ana, B)).some((m) => m.text === 'send fails' || m.both?.do === 'delete' && m.dir === 'out' && m.at >= now() - 1), `Delete everywhere, its send failing: deleted here first (it stays deleted), the error answered, no "You deleted" line (${fe.status})`);
  // Clear on all my devices takes what is here now, as Clear on this device does: a message whose sender's clock runs ahead too.
  ana.page.record({ kind: 'in', did: B, name: 'bo', text: 'from the future', iat: now() + 3600 });
  const ca = await ana.call('POST', '/api/storage/delete', { contact: B, where: 'all' });
  ok(ca.body.deleted >= 1 && !(await msgs(ana, B)).some((m) => m.text === 'from the future'), `Clear on all my devices: a message dated ahead by its sender goes too (${JSON.stringify(ca.body)})`);

  // This device and all my devices: a message deleted here; on all my devices (a free record with it).
  ana.page.record({ kind: 'in', did: B, name: 'bo', text: 'one', iat: now() }); ana.page.record({ kind: 'in', did: B, name: 'bo', text: 'two', iat: now() });
  const m2 = await msgs(ana, B), n1 = m2.find((m) => m.text === 'one').n, n2 = m2.find((m) => m.text === 'two').n;
  const onlyFrees = () => Object.values(JSON.parse(ana.data.t).storage.frees).filter((v) => v.only?.length === 1).length, of0 = onlyFrees();
  const dh = await ana.call('POST', '/api/storage/delete', { contact: B, n: [n1], where: 'here' }), da = await ana.call('POST', '/api/storage/delete', { contact: B, n: [n2], where: 'all' });
  const fr2 = Object.values(JSON.parse(ana.data.t).storage.frees);
  ok(dh.body.deleted === 1 && da.body.deleted === 1 && !(await msgs(ana, B)).some((m) => m.text === 'one' || m.text === 'two') && onlyFrees() - of0 === 1 && fr2.length > 0 && box[B].length === 0,
    'Delete on this device and on all my devices: gone here, the second as a free record for my devices; nothing sent to the contact');
  ok((await ana.call('POST', '/api/storage/delete', { contact: B, n: [999999], where: 'here' })).status === 404 && (await ana.call('POST', '/api/storage/delete', { contact: B, n: [], where: 'here' })).status === 400,
    'Delete: an unknown n 404, an empty list 400');

  // A repeated ask while one card waits adds no second card.
  const xs = 'f'.repeat(64);
  for (let i = 0; i < 3; i++) box[B].push({ from: A, name: 'ana', label: S.AGAIN_LABEL, content: { do: 'ask', sha256: xs, name: 'x.bin' }, iat: now() });
  await drain();
  ok((await msgs(bo, A)).filter((m) => m.again?.sha256 === xs).length === 1, 'Get again: three asks for one file while its card waits: one card');
  // Rules and exceptions; the sweep: past 30 days goes, a chat kept forever stays.
  const rr = await ana.call('POST', '/api/storage/rules', { days: 30, cap: 0 }), rb = await ana.call('POST', '/api/storage/rules', { days: 3 });
  const kp = await ana.call('POST', '/api/storage/keep', { contact: B, keep: 'forever' }), kb = await ana.call('POST', '/api/storage/keep', { contact: B, keep: 'always' });
  ok(rr.body.rules.days === 30 && rb.status === 400 && kp.body.keep === 'forever' && kb.status === 400, 'rules: 30 days set, 3 refused; keep forever set, a bad keep refused');
  files.set('ana/files/old.pdf', new Uint8Array(500));
  ana.page.recs.push({ n: 9001, at: now() - 40 * DAY, kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file old.pdf', file: { name: 'old.pdf', size: 500, sha256: 'e'.repeat(64) }, saved: 'ana/files/old.pdf', iat: now() - 40 * DAY });
  const sw1 = await ana.call('POST', '/api/storage/sweep', {});
  await ana.call('POST', '/api/storage/keep', { contact: B, keep: 'rules' });
  const sw2 = await ana.call('POST', '/api/storage/sweep', {});
  const last = (await ana.call('GET', '/api/storage')).body.last;
  ok(sw1.body.files === 0 && sw2.status === 200 && !files.has('ana/files/old.pdf') && last?.files === 1 && last.freed === 500 && ana.page.recs.find((r) => r.n === 9001)?.freed > 0,
    `sweep: a chat kept forever untouched; back to the rules (it sweeps at once), a file past 30 days freed, the last sweep said (${JSON.stringify([sw1.body, sw2.body, last])})`);
  // A free record older than 30 days goes at the hourly sweep, with no new free: the sync then deletes it on every device.
  const FR = ana.page.data.storage.frees;
  FR['0123456789ab'] = { chat: B, upto: now() - 32 * DAY, msgs: false, at: now() - 31 * DAY }; FR['ba9876543210'] = { chat: B, upto: now() - DAY, msgs: false, at: now() - DAY };
  const kept0 = SY.project({ contacts: [{ did: B, name: 'bo' }], data: ana.page.data });
  await ana.call('POST', '/api/storage/sweep', {});
  const kept1 = SY.project({ contacts: [{ did: B, name: 'bo' }], data: JSON.parse(ana.data.t) });
  ok(kept0.has('storage/free/0123456789ab') && !kept1.has('storage/free/0123456789ab') && kept1.has('storage/free/ba9876543210'),
    'the sweep drops free records past 30 days (no longer projected), a newer one stays');
  // A topic's storage (UI-API.md "Topics"): its numbers apart, freed on this device without General's, deleted on this device.
  const tp = (await ana.call('POST', '/api/topics', { contact: B, name: 'Pics' })).body.topic.id;
  files.set('ana/files/t.pdf', new Uint8Array(700)); files.set('ana/files/g.pdf', new Uint8Array(300));
  const fileIn = (name, size, sha, topic) => ana.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: `file ${name}`, file: { name, size, sha256: sha, via: 'relay', transfer: null }, saved: `ana/files/${name}`, iat: now(), ...(topic && { topic }) });
  fileIn('t.pdf', 700, '1'.repeat(64), tp); fileIn('g.pdf', 300, '2'.repeat(64), null);
  const tc = (await ana.call('GET', `/api/storage/chat?contact=${encodeURIComponent(B)}&topic=${tp}`)).body, cc = (await ana.call('GET', `/api/storage/chat?contact=${encodeURIComponent(B)}`)).body;
  ok(tc.topic === tp && tc.media.files === 700 && cc.media.files >= 1000 && cc.topics?.find((t) => t.id === tp)?.media.files === 700, `a topic's numbers apart, listed under its chat (${JSON.stringify(cc.topics)})`);
  const ft = await ana.call('POST', '/api/storage/free', { contact: B, topic: tp, where: 'here' }), fta = await ana.call('POST', '/api/storage/free', { contact: B, topic: tp, where: 'all' });
  ok(ft.body.files === 1 && ft.body.freed === 700 && !files.has('ana/files/t.pdf') && files.has('ana/files/g.pdf') && fta.status === 409 && fta.body.error.check === 'topic_here',
    'Free a topic on this device: its file goes, General\'s stays; on all my devices: 409 topic_here');
  const dt = await ana.call('POST', '/api/storage/delete', { contact: B, topic: tp, where: 'here' });
  ok(dt.body.deleted === 2 && dt.body.topic === tp && (await msgs(ana, B)).some((m) => m.text === 'file g.pdf'), 'Delete a topic\'s messages on this device (its line and file): General\'s stay');
  // A file of mine a transfer still sends from, its message deleted here: kept, and listed with the files of deleted chats.
  {
    const st0 = ana.engine.st;
    ana.engine.st = (f) => f({ out: { tx9: { file: 'doc-busy' } } });
    ana.page.record({ kind: 'out', did: B, label: 'sigelo-file/0', text: 'File: big.iso', file: { name: 'big.iso', size: 9000, sha256: '7'.repeat(64), via: null, transfer: null }, status: 'sent', at: now(), doc: 'doc-busy' });
    const n9 = (await msgs(ana, B)).find((m) => m.text === 'File: big.iso').n;
    const d9 = await ana.call('POST', '/api/storage/delete', { contact: B, n: [n9], where: 'here' });
    const orf = (await ana.call('GET', '/api/files/orphans')).body;
    ana.engine.st = st0;
    ok(d9.status === 200 && !(await msgs(ana, B)).some((m) => m.text === 'File: big.iso') && !discarded.includes('doc-busy') && orf.files.some((f) => f.name === 'big.iso' && f.size === 9000 && f.dir === 'out'),
      `a sending file's message deleted: its bytes kept, listed under the files of deleted chats (${JSON.stringify(orf.files.map((f) => f.name))})`);
  }
  // The same photo in General and in a topic: one saved file (one transfer), or two (each transfer naming its topic). Deleting
  // the topic leaves General's bytes and its transfer; freeing the topic's media spares a file General still holds.
  {
    const photo = (sha, topic) => ana.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-photo/0', text: 'Photo', photo: { type: 'image/jpeg', data: '/9j/', w: 4, h: 3, sha256: sha, size: 500, name: 'p.jpg' }, iat: now(), ...(topic && { topic }) });
    const genPhoto = async (sha) => (await msgs(ana, B)).find((m) => m.photo?.sha256 === sha);
    const s1 = '5'.repeat(64), s2 = '6'.repeat(64);
    files.set('ana/files/one.jpg', new Uint8Array(500)); files.set('ana/files/gen.jpg', new Uint8Array(500)); files.set('ana/files/top.jpg', new Uint8Array(500));
    ana.tl.in.push({ id: 'one', from: B, sha256: s1, state: 'done', saved: 'ana/files/one.jpg', size: 500, name: 'p.jpg' });
    ana.tl.in.push({ id: 'g2', from: B, sha256: s2, state: 'done', saved: 'ana/files/gen.jpg', size: 500, name: 'p.jpg' });
    const t2 = (await ana.call('POST', '/api/topics', { contact: B, name: 'Same' })).body.topic.id;
    ana.tl.in.push({ id: 't2', from: B, sha256: s2, state: 'done', saved: 'ana/files/top.jpg', size: 500, name: 'p.jpg', topic: t2 });
    photo(s1, null); photo(s1, t2); photo(s2, null); photo(s2, t2);
    const fr2 = await ana.call('POST', '/api/storage/free', { contact: B, topic: t2, where: 'here' });
    const spared = files.has('ana/files/one.jpg') && !files.has('ana/files/top.jpg') && files.has('ana/files/gen.jpg');
    await ana.call('POST', '/api/topics/delete', { contact: B, topic: t2 });
    const g1 = await genPhoto(s1), g2 = await genPhoto(s2), cG = (await ana.call('GET', `/api/storage/chat?contact=${encodeURIComponent(B)}`)).body;
    ok(fr2.body.files === 1 && spared && files.has('ana/files/one.jpg') && files.has('ana/files/gen.jpg') && ana.tl.in.some((x) => x.id === 'one') && ana.tl.in.some((x) => x.id === 'g2') && !ana.tl.in.some((x) => x.id === 't2')
      && g1 && !g1.freed && g2 && !g2.freed && cG.media.photos >= 1000,
      `the same photo in General and a topic: the topic's free spares the file General holds, takes its own; deleting the topic leaves General's bytes and transfers (${JSON.stringify(fr2.body)} ${cG.media.photos})`);
  }
}

// ================================================================ Get again among my devices (design/storage.md §6)
{
  const OP = 'did:sigelo:zSeatPhone11', D1 = 'did:sigelo:zDeviceAaa11', D2 = 'did:sigelo:zDeviceBbb22', B = 'did:sigelo:zBo2222222';
  const msg = { [OP]: [], [D1]: [], [D2]: [], [B]: [] }, dev = { [OP]: [], [D1]: [], [D2]: [] }, files = new Map(), evs = {};
  const offline = new Set(), held0 = [], mseq = {};   // a device offline: what is sent to it waits (at the relay)
  const hex = (b) => createHash('sha256').update(b).digest('hex');
  let fileN = 0;
  function node(me, name, { seat = false, askMs } = {}) {
    const hist = { t: '' }, data = { t: null };
    const X = { list: () => ({ in: [], out: [] }), forget: () => ({}), accept: () => null, prepare: async () => ({}), sendTo: async () => ({}), settings: () => ({}), torCaps: async () => ({}), torConfig: () => ({}), loadRtc: async () => null };
    const engine = { st: (f) => f({ out: {} }), kick: async () => {}, superseded() {} };
    const person = { did: B, name: 'bo', chain: [B], revoked: false, pair: 'p' };
    const put = (to, x) => { if (offline.has(to)) { held0.push([to, x]); return; } if (x.label === 'sigelo-device/1') { dev[to].push(x); evs[to]?.({ type: 'device' }); } else msg[to].push(x); };
    const real = {
      relay: 'relay.test', filesDir: `${name}/files`,
      contacts: () => ({ contacts: seat ? [person] : [], invites: [], answers: [], failed: [], renewing: [], publics: [] }),
      platform: { files: { read: (f) => files.get(f) ?? null, remove: (f) => { files.delete(f); }, write: (f, b) => files.set(f, b) } },
      inbox: async () => ({ messages: msg[me].splice(0), events: [], dropped: {} }),
      takeDevices: (pick) => { const l = dev[me]; if (typeof pick !== 'function') return l.splice(0); const took = l.filter((m) => pick(m)); dev[me] = l.filter((m) => !took.includes(m)); return took; },
      mirrorTo: () => (seat ? live.slice() : []), takeCalls: () => [],
      // The seat's Items filed by the page (carrier.mjs mirrorItems): one mirror message to each standby.
      ...(seat && { mirrorItems: (items) => { for (const d of live) put(d, { from: me, label: 'sigelo-device/1', content: { v: 'sigelo-device/1', typ: 'mirror', seq: (mseq[d] = (mseq[d] ?? 0) + 1), items } }); return items.length; } }),
      send: async (to, content, { label = '' } = {}) => { put(to, { from: me, name, label, content, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; },
      sendAll: async (to, texts, { label = '' } = {}) => texts.map((t) => { put(to, { from: me, name, label, content: t, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; }),
      sendFile: async (to, { bytes, name: n }) => {
        const tn = to === OP ? 'seat' : to === D1 ? 'd1' : 'd2', path = `${tn}/files/${++fileN}-${n}`;
        files.set(path, bytes);
        msg[to].push({ from: me, contact: name, type: 'file', label: 'sigelo-file/0', name: n, size: bytes.length, sha256: hex(bytes), path, iat: now() });
        return { status: 'sent' };
      },
    };
    const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
    let text = null;
    if (!seat) {
      const st = SY.emptyStore(OP);
      SY.merge(st, [{ k: `contact/${B}`, t: now(), by: OP, val: { name: 'bo', tier: 'friend', did: B } }], { now: now() });
      text = JSON.stringify(st);
    }
    const page = makePage({ makeCarrier: (onEvent) => { evs[me] = onEvent; return carrier; }, link: {}, linksFile: `${name}.links.json`, codeKind: () => 'invite', unlogged: /^$/,
      store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
      hooks: { me: () => ({ did: me, original: me, chain: [me] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true, ...(askMs && { againAskMs: askMs }),
        transfers: { lib: X, identity: `${name}.json`, make: () => engine, discard: async () => true, pick: async () => null },
        ...(!seat && { standby: (raw) => makeStandby({ carrier: raw, self: () => me, operator: () => OP, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'phone A' }) }) }) } });
    const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
    return { page, call, data, records: () => (text ? JSON.parse(text) : null) };
  }
  const live = [D1, D2];
  const Se = node(OP, 'seat', { seat: true, askMs: 400 }), N1 = node(D1, 'd1'), N2 = node(D2, 'd2');
  const settle = async (w) => { await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); await w.page.serial(async () => {}); await w.page.serial(async () => {}); };
  const round = async (...ws) => { for (const w of ws) await settle(w); };
  const msgs = async (w) => (await w.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages;
  const stub = async (w, sha) => (await msgs(w)).find((m) => m.file?.sha256 === sha);
  const T0 = now();
  // A freed file here; held (saved in its files) there.
  const freed = (w, sha, nm, at) => w.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: `file ${nm}`, file: { name: nm, size: 5, sha256: sha, via: 'relay', transfer: null }, freed: T0, iat: at });
  const held = (w, sha, nm, at, path) => w.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: `file ${nm}`, file: { name: nm, size: 5, sha256: sha, via: 'relay', transfer: null }, saved: path, iat: at });
  await round(Se, N1, N2);
  for (const k of Object.keys(dev)) dev[k].length = 0;

  // 1. The seat asks its two standbys; the first holds it → restored; the contact never asked.
  const deck = new Uint8Array([1, 2, 3, 4, 5]), dSha = hex(deck);
  files.set('d1/files/deck.pdf', deck);
  freed(Se, dSha, 'deck.pdf', T0 - 100); held(N1, dSha, 'deck.pdf', T0 - 100, 'd1/files/deck.pdf'); freed(N2, dSha, 'deck.pdf', T0 - 100);
  const s1 = await stub(Se, dSha);
  ok(s1.freed && s1.get_again === null && s1.get_again_where === undefined, 'with standbys: a stub offers my devices first (no contact step yet)');
  const g1 = await Se.call('POST', '/api/storage/again', { contact: B, n: s1.n });
  const asks = [...dev[D1], ...dev[D2]].filter((m) => m.content?.typ === 'file-ask');
  ok(g1.body.state === 'devices_asked' && (await stub(Se, dSha)).get_again === 'devices_asked' && asks.length === 2 && asks.every((m) => Object.keys(m.content).sort().join() === 'name,sha256,typ,v' && m.content.sha256 === dSha),
    `Get again: devices_asked; each standby gets file-ask with the sha256 and name only (${JSON.stringify(asks.map((m) => m.content))})`);
  await round(N1, N2, Se, Se);
  const r1 = await stub(Se, dSha);
  ok(r1 && !r1.freed && (await Se.call('GET', `/api/files/data?n=${r1.n}`)).body.data === Buffer.from(deck).toString('base64') && msg[B].length === 0,
    `one holds: the bytes come back into the stub (readable again); the contact told nothing (${JSON.stringify(r1)})`);
  // A late second copy (another holder) is dropped, never a chat line.
  const before = (await msgs(Se)).length;
  dev[OP].push({ from: D2, label: 'sigelo-device/1', content: { v: 'sigelo-device/1', typ: 'file-have', sha256: dSha, have: true } }); evs[OP]({ type: 'device' });
  msg[OP].push({ from: D2, contact: 'd2', type: 'file', label: 'sigelo-file/0', name: 'deck.pdf', size: 5, sha256: dSha, path: 'seat/files/late-deck.pdf', iat: now() }); files.set('seat/files/late-deck.pdf', deck);
  await round(Se);
  ok((await msgs(Se)).length === before && !files.has('seat/files/late-deck.pdf'), 'a later copy from another device: dropped (no new line, the file removed)');

  // 2. None hold it: both answer no → devices_none at once; then the contact step, only on the tap.
  const nSha = 'a1'.repeat(32);
  freed(Se, nSha, 'trip.mp4', T0 - 90); freed(N1, nSha, 'trip.mp4', T0 - 90);
  const s2 = await stub(Se, nSha);
  await Se.call('POST', '/api/storage/again', { contact: B, n: s2.n });
  await round(N1, N2, Se);
  const r2 = await stub(Se, nSha);
  ok(r2.get_again === 'devices_none' && r2.get_again_silent === undefined && msg[B].length === 0, `none hold it: devices_none, nobody silent; the contact still not asked (${JSON.stringify(r2)})`);
  const c2 = await Se.call('POST', '/api/storage/again', { contact: B, n: s2.n, where: 'contact' });
  ok(c2.body.state === 'asked' && msg[B].some((m) => m.label === S.AGAIN_LABEL && m.content.sha256 === nSha) && (await stub(Se, nSha)).get_again === 'asked', 'the contact step (where contact): bo asked, get_again asked');

  // 3. A device offline: no answer in time → none, counted ("1 of your devices did not answer").
  const oSha = 'b2'.repeat(32);
  freed(Se, oSha, 'song.mp3', T0 - 80);
  const s3 = await stub(Se, oSha);
  offline.add(D2);
  await Se.call('POST', '/api/storage/again', { contact: B, n: s3.n });
  await round(N1, Se);   // D2 is offline: its ask waits
  ok((await stub(Se, oSha)).get_again === 'devices_asked', 'one answered no, one silent: still asking until the time is up');
  await new Promise((r) => setTimeout(r, 500));
  const r3 = await stub(Se, oSha);
  ok(r3.get_again === 'devices_none' && r3.get_again_silent === 1 && msg[B].filter((m) => m.content?.sha256 === oSha).length === 0, `after the wait: devices_none, 1 device did not answer; the contact not asked (${JSON.stringify(r3)})`);
  offline.delete(D2);
  for (const [to, x] of held0.splice(0)) (x.label === 'sigelo-device/1' ? dev : msg)[to].push(x);
  await round(N2, Se);   // its late "no" changes nothing
  ok((await stub(Se, oSha)).get_again_silent === 1, 'a late answer after the verdict: dropped');

  // 4. A standby asks: the seat does not hold it, the other standby does → relayed, restored on the standby.
  const pic = new Uint8Array([9, 8, 7, 6, 5]), pSha = hex(pic);
  files.set('d2/files/pic.png', pic);
  freed(N1, pSha, 'pic.png', T0 - 70); freed(Se, pSha, 'pic.png', T0 - 70); held(N2, pSha, 'pic.png', T0 - 70, 'd2/files/pic.png');
  const s4 = await stub(N1, pSha);
  const g4 = await N1.call('POST', '/api/storage/again', { contact: B, n: s4.n });
  ok(g4.body.state === 'devices_asked' && dev[OP].some((m) => m.from === D1 && m.content?.typ === 'file-ask'), 'a standby: devices_asked, its file-ask to the seat');
  await round(Se, N2, Se, N1);
  const r4 = await stub(N1, pSha);
  ok(r4 && !r4.freed && (await N1.call('GET', `/api/files/data?n=${r4.n}`)).body.data === Buffer.from(pic).toString('base64') && ![...files.keys()].some((k) => k.startsWith('seat/files/') && k.endsWith('pic.png')) && (await stub(Se, pSha)).freed,
    `relayed: the other standby's bytes on to the asking one, restored there; the seat keeps no copy of it (${JSON.stringify(r4)})`);
  const sbAsk = await N1.call('POST', '/api/storage/again', { contact: B, n: (await stub(N1, nSha)).n, where: 'contact' });
  ok(sbAsk.status === 200 && sbAsk.body.state === 'asked' && sbAsk.body.via === 'phone A' && dev[OP].some((m) => m.from === D1 && m.content?.typ === 'file-ask' && m.content.ask === B), `a standby's contact step: asked, through the seat (file-ask with ask) (${JSON.stringify(sbAsk.body)})`);
  // A standby whose seat finds nothing: the seat's verdict, devices_none.
  const qSha = 'c3'.repeat(32);
  freed(N1, qSha, 'q.bin', T0 - 60);
  await N1.call('POST', '/api/storage/again', { contact: B, n: (await stub(N1, qSha)).n });
  await round(Se, N2, Se, N1);
  ok((await stub(N1, qSha)).get_again === 'devices_none', 'a standby: none on the seat or the other standby → devices_none');

  // 5. Freed on all my devices and every one acknowledged it: the contact step at once, nobody asked.
  const fSha = 'd4'.repeat(32);
  files.set('seat/files/old.pdf', new Uint8Array(5));
  held(Se, fSha, 'old.pdf', T0 - 50, 'seat/files/old.pdf');
  const fa = await Se.call('POST', '/api/storage/free', { contact: B, where: 'all' });
  const id = Object.keys(JSON.parse(Se.data.t).storage.frees).at(-1), v = JSON.parse(Se.data.t).storage.frees[id];
  ok(fa.body.files >= 1 && (await stub(Se, fSha)).get_again_where === undefined, 'freed on all my devices, not acknowledged yet: my devices asked first');
  const back = (done) => Se.page.applyBack({ contacts: [], tags: {}, reads: {}, settings: {}, storage: { [`storage/free/${id}`]: { ...v, done } } });
  back([SY.doneTag(D1)]); back([SY.doneTag(D2)]);
  await Se.page.serial(async () => {});
  const u = JSON.parse(Se.data.t).storage.frees[id].done;
  ok(u?.length === 2 && u.includes(SY.doneTag(D1)) && u.includes(SY.doneTag(D2)), `two standbys acknowledged one at a time: the seat keeps both (${JSON.stringify(u)})`);
  const s5 = await stub(Se, fSha);
  dev[D1].length = 0; dev[D2].length = 0;
  const g5 = await Se.call('POST', '/api/storage/again', { contact: B, n: s5.n });
  ok(s5.get_again_where === 'contact' && g5.body.state === 'devices_none' && g5.body.asked === 0 && dev[D1].length + dev[D2].length === 0,
    'freed on all, all acknowledged: get_again_where contact; my devices are not asked (none at once)');
  // A standby acknowledges a free it applied: its record edited with its DID in done.
  files.set('d1/files/n1.pdf', new Uint8Array(5));
  held(N1, 'e5'.repeat(32), 'n1.pdf', T0 - 40, 'd1/files/n1.pdf');
  dev[OP].length = 0;
  await N1.call('POST', '/api/storage/free', { contact: B, where: 'all' });
  const recFree = Object.entries(N1.records().records).find(([k]) => k.startsWith('storage/free/'))?.[1];
  ok(recFree?.val.done?.length === 1 && recFree.val.done[0] === SY.doneTag(D1) && dev[OP].some((m) => m.content?.typ === 'sync' && m.content.records.some((r) => r.val?.done?.includes(SY.doneTag(D1)))), 'a standby: its free acknowledged (done: its DID) and sent to the seat');
  // Malformed asks and answers: dropped.
  dev[OP].push({ from: D1, label: 'sigelo-device/1', content: { v: 'sigelo-device/1', typ: 'file-ask', sha256: 'zz' } }, { from: D2, label: 'sigelo-device/1', content: { v: 'sigelo-device/1', typ: 'file-have', sha256: dSha, have: 'yes' } });
  evs[OP]({ type: 'device' });
  await round(Se);
  ok(dev[D1].length + dev[D2].length === 0, 'a malformed file-ask or file-have: dropped, nothing sent');

  // 6. Delete for both and Get again on a standby (design/storage.md §3, §6): the seat's lines mirrored, only those it wrote;
  // the messages a delete took go on the standby too (the seat's free record); answers only on the seat.
  const seatStore = SY.emptyStore(OP), sseq = {};
  let tick = 0;   // each fold a later t (two in one second: the later edit wins, as the seat's clock says)
  const syncOut = () => {
    const won = SY.fold(seatStore, SY.project({ contacts: [{ did: B, name: 'bo', tier: 'friend' }], data: JSON.parse(Se.data.t) }), { by: OP, now: now() + ++tick });
    if (won.length) for (const d of live) put0(d, { from: OP, label: 'sigelo-device/1', content: { v: 'sigelo-device/1', typ: 'sync', seq: (sseq[d] = (sseq[d] ?? 0) + 1), ack: 0, records: won } });
  };
  const put0 = (to, x) => { dev[to].push(x); evs[to]?.({ type: 'device' }); };
  const fromBo = (content, label = S.BOTH_LABEL) => msg[OP].push({ id: `bo${Math.random().toString(16).slice(2, 10)}`, from: B, name: 'bo', label, content, iat: now() });
  const lines = async (w) => (await msgs(w)).filter((m) => m.both || m.again).map((m) => `${m.dir}:${m.both ? `${m.both.do}${m.both.n !== undefined ? m.both.n : ''}` : `again:${m.again.name}`}`).join();
  const sync = async () => { await round(Se); syncOut(); await round(N1, N2); };
  for (const k of Object.keys(dev)) dev[k].length = 0;
  msg[B].length = 0;
  fromBo({ do: 'propose' }); await sync();
  fromBo({ do: 'accept' }); await sync();   // their state is theirs: an accept answers nothing, no line anywhere
  ok(await lines(Se) === 'in:propose' && await lines(N1) === 'in:propose' && await lines(N2) === 'in:propose' && (await msgs(N1)).find((m) => m.both)?.text === 'Asks to allow Delete for both',
    `bo's proposal: the seat's line on both standbys; his accept that answered nothing: no line on any (${await lines(Se)} / ${await lines(N1)})`);
  const sbA = await N1.call('POST', '/api/storage/both', { contact: B, do: 'accept' });
  ok(sbA.status === 409 && sbA.body.error.check === 'standby' && msg[B].length === 0, 'a standby\'s Allow: 409 standby (the consent is the seat\'s), nothing sent');
  // Paid sessions and live streams are the seat's: a standby says where to go (409 standby), never 404.
  const sbS = [await N1.call('GET', '/api/sessions'), await N1.call('POST', '/api/sessions/start', { order: '0123456789abcdef' }), await N1.call('POST', '/api/streams/live', { order: '0123456789abcdef' })];
  ok(sbS.every((r) => r.status === 409 && r.body.error.check === 'standby' && /^Do this on phone A/.test(r.body.error.message)), 'a standby\'s sessions and streams: 409 standby "Do this on phone A"', JSON.stringify(sbS.map((r) => [r.status, r.body?.error?.check])));
  await Se.call('POST', '/api/storage/both', { contact: B, do: 'accept' }); await sync();
  ok(await lines(N1) === 'in:propose,out:accept' && (await N1.call('GET', '/api/storage')).body.both.some((x) => x.did === B && x.state === 'on'), `the seat's accept: its line on the standby, the consent on there (by the records) (${await lines(N1)})`);
  // A delete matching nothing: no line on the seat, none on the standby.
  fromBo({ do: 'delete', msgs: [{ h: '0'.repeat(16), by: 's', at: now() }] }); await sync();
  ok(await lines(Se) === 'in:propose,out:accept' && await lines(N1) === 'in:propose,out:accept', 'a delete matching nothing: no line on the seat or a standby');
  // bo deletes his message: gone on the seat and (the free record) on the standbys; "deleted 1" on all three.
  const T6 = now() - 5;
  for (const w of [Se, N1, N2]) w.page.record({ kind: 'in', did: B, name: 'bo', text: 'delete me', iat: T6 });
  fromBo({ do: 'delete', msgs: [{ h: createHash('sha256').update('delete me').digest('hex').slice(0, 16), by: 's', at: T6 }] }); await sync(); await round(N1, N2);
  const gone = async (w) => !(await msgs(w)).some((m) => m.text === 'delete me');
  ok(await gone(Se) && await gone(N1) && await gone(N2) && await lines(Se) === 'in:propose,out:accept,in:delete1' && await lines(N1) === 'in:propose,out:accept,in:delete1',
    `bo's delete for both: gone on the seat and both standbys, the line ("bo deleted 1 message") on all (${await lines(N1)})`);
  // The seat's own delete everywhere: its line mirrored, with its count.
  for (const w of [Se, N1]) w.page.record({ kind: 'out', did: B, text: 'mine to go', status: 'sent', at: T6 });
  const sd = await Se.call('POST', '/api/storage/delete', { contact: B, n: [(await msgs(Se)).find((m) => m.text === 'mine to go').n], where: 'everywhere' }); await sync(); await round(N1);
  ok(sd.status === 200 && await gone(Se) && !(await msgs(N1)).some((m) => m.text === 'mine to go') && (await lines(N1)).endsWith('out:delete1'), `the seat deletes everywhere: gone on the standby too, "You deleted 1 message" there (${await lines(N1)})`);
  // Get again: bo's ask is a card on the seat and its standbys (one card for repeated asks); answered on the seat only.
  fromBo({ do: 'ask', sha256: '9'.repeat(64), name: 'x.bin' }, S.AGAIN_LABEL); fromBo({ do: 'ask', sha256: '9'.repeat(64), name: 'x.bin' }, S.AGAIN_LABEL); await sync();
  const card = (await msgs(N1)).find((m) => m.again);
  msg[B].length = 0;
  ok((await lines(Se)).endsWith('in:again:x.bin') && (await lines(N1)).endsWith('in:again:x.bin') && (await msgs(N1)).filter((m) => m.again).length === 1 && card.text === 'Asks for x.bin again' && card.again.state === 'asked',
    `bo's Get again: the card on the standby as on the seat, one for two asks (${JSON.stringify(card)})`);
  const sbAns = await N1.call('POST', '/api/storage/again/answer', { contact: B, n: card.n, send: false });
  ok(sbAns.status === 409 && sbAns.body.error.check === 'standby' && msg[B].length === 0, 'a standby answers a Get again card: 409 standby, nothing sent');
  // bo clears the chat for both: the seat drops his and the ones of mine he had; the standbys the same (the free record's own).
  const X = now();
  for (const w of [Se, N1]) {
    w.page.record({ kind: 'in', did: B, name: 'bo', text: 'his', iat: X - 1, at: X - 1 });
    w.page.record({ kind: 'out', did: B, text: 'mine he had', status: 'sent', at: X });
    w.page.record({ kind: 'out', did: B, text: 'mine in flight', status: 'sent', at: X + 1 });
  }
  fromBo({ do: 'clear', upto: now(), last: { h: createHash('sha256').update('mine he had').digest('hex').slice(0, 16), by: 'r', at: X } }); await sync(); await round(N1);
  const texts = async (w) => (await msgs(w)).filter((m) => !m.both && !m.again).map((m) => m.text).join();
  const fr6 = Object.values(JSON.parse(Se.data.t).storage.frees).find((v) => v.own !== undefined);
  ok(await texts(Se) === 'mine in flight' && await texts(N1) === 'mine in flight' && (await lines(N1)).endsWith('in:clear') && fr6?.own === X,
    `bo clears for both: on the seat and the standby only my message he never had stays; "bo cleared this chat for both" on both (${await texts(Se)} / ${await texts(N1)} / ${JSON.stringify(fr6)})`);
  // Out of order: one he wrote after his tap came first, one written before it came later. The seat keeps the first (his clock);
  // the standby keeps it too (the free stops before it, the later one named), never one the seat kept.
  const Y = now() + 5;
  for (const w of [Se, N1]) {
    w.page.record({ kind: 'in', did: B, name: 'bo', text: 'written after his tap', iat: Y + 50, at: Y + 2 });
    w.page.record({ kind: 'in', did: B, name: 'bo', text: 'written before his tap', iat: Y - 5, at: Y + 3 });
  }
  fromBo({ do: 'clear', upto: Y }); await sync(); await round(N1);
  ok(await texts(Se) === 'mine in flight,written after his tap' && await texts(N1) === await texts(Se),
    `a clear crossing out-of-order messages: the standby keeps what the seat kept (${await texts(Se)} / ${await texts(N1)})`);
}

// ================================================================ Group chats (design/storage.md §2, §5, §6), copies past 8 MiB, a
// standby's contact step through the seat. ana's phone (the seat) and her laptop (a standby); bo and cy, her contacts. The group
// "Trip" (a group of contacts, three members: ana, bo, cy) and the home group "Hikers" (its file in the log). Per group: its row
// and breakdown, Free here and on all my devices (bytes only, stubs in the chat, nothing told), its own Keep rule (a record);
// Get again in a group from my devices and from the message's sender (bo's page answers from his group copy); a 12 MiB copy in
// pieces both ways; a standby asking bo through the seat (sent, none).
{
  const OP = 'did:sigelo:zSeatPhone33', D1 = 'did:sigelo:zDeviceCcc33', B = 'did:sigelo:zBo3333333', C = 'did:sigelo:zCy4444444';
  const GID = 'ab'.repeat(16), HG = 'cd'.repeat(16), MIB = 2 ** 20;
  const msg = { [OP]: [], [D1]: [], [B]: [], [C]: [] }, dev = { [OP]: [], [D1]: [], [B]: [] }, files = new Map(), evs = {};
  const hex = (b) => createHash('sha256').update(b).digest('hex');
  const platform = { transact: (_f, fn) => fn(), files: { read: (f) => files.get(f) ?? null, remove: (f) => { files.delete(f); }, write: (f, b) => files.set(f, b), folder() {} } };
  const dir = (to) => (to === OP ? 'seat' : to === D1 ? 'd1' : to === B ? 'bo' : 'cy');
  let fileN = 0;
  const shipped = [], devlog = [];   // every sigelo-file/0 file and device message sent, as the relay saw them
  const T0 = now(), mid = (i) => String(i).padStart(16, '0');
  // The group of contacts (group.mjs's list and history, as the page reads them) and the home group (group2.mjs: its file's
  // storage parts real, the list and the chat as the page reads them).
  const G1 = (gs, self) => ({
    list: () => gs.map((g) => ({ gid: g.gid, name: g.name, v: 1, status: 'member', mine: true, ver: 1, run: 0, brake: 20, members: g.members.map(([did, n]) => ({ did, name: n, role: 'human', me: did === self })) })),
    history: ({ group }) => { const g = gs.find((x) => x.gid === group); if (!g) throw Object.assign(new Error('no such group'), { check: 'group_unknown' }); return g.items.map((i) => ({ ...i, mine: i.from === self })); },
    handle: async () => ({ notices: [], refused: [], filed: 0, joined: [], removed: [] }), limitsFor: () => ({ lim: { groups: 3, members: 8 }, tier: 'free' }) });
  const homeFile = 'seat.groups2.json', hread = () => JSON.parse(new TextDecoder().decode(files.get(homeFile)));
  const G2s = { ...G2,
    list: () => [{ gid: HG, name: 'Hikers', v: 2, home: 'relay.test', status: 'member', role: 'member', epoch: 1, seq: 9, settings: {}, links: [], requests: 0, pins: [],
      members: [{ did: OP, name: 'ana', role: 'member', me: true }, { did: B, name: 'bo', role: 'owner' }, { did: C, name: 'cy', role: 'member' }] }],
    local: () => ({ [HG]: { seq: 9 } }),
    show: ({ group }) => ({ messages: hread().groups[group].history.map((x) => ({ ...x, mine: x.from === OP, pinned: false })) }) };
  function node(me, name, { seat = true, devs = [], contacts = [], groups = null, home = false, tl = { in: [], out: [] }, data0 = null } = {}) {
    const hist = { t: '' }, data = { t: data0 }, sent = [];
    const X = { list: () => ({ in: tl.in.slice(), out: tl.out.slice() }), forget: ({ id }) => { const r = tl.in.find((x) => x.id === id); tl.in = tl.in.filter((x) => x.id !== id); return r ? { saved: r.saved } : {}; },
      accept: ({ id }) => { const r = tl.in.find((x) => x.id === id); if (r) r.state = 'accepted'; return r; }, prepare: async (src) => ({ src }), sendTo: async ({ to, f }) => { sent.push({ to, src: f.src }); return {}; },
      settings: () => ({}), torCaps: async () => ({}), torConfig: () => ({}), loadRtc: async () => null };
    const engine = { st: (f) => f({ out: {} }), kick: async () => {}, superseded() {} };
    const put = (to, x) => { if (x.label === 'sigelo-device/1') { devlog.push({ to, ...x }); dev[to].push(x); evs[to]?.({ type: 'device' }); } else msg[to].push(x); };
    const people = contacts.map(([did, n]) => ({ did, name: n, chain: [did], revoked: false, pair: 'p' }));
    const real = {
      relay: 'relay.test', filesDir: `${name}/files`, platform,
      contacts: () => ({ contacts: seat ? people : [], invites: [], answers: [], failed: [], renewing: [], publics: [] }),
      inbox: async () => ({ messages: msg[me].splice(0), events: [], dropped: {} }),
      takeDevices: (pick) => { const l = dev[me]; if (typeof pick !== 'function') return l.splice(0); const took = l.filter((m) => pick(m)); dev[me] = l.filter((m) => !took.includes(m)); return took; },
      mirrorTo: () => devs.slice(), takeCalls: () => [],
      ...(devs.length && { mirrorItems: (items) => items.length }),
      send: async (to, content, { label = '' } = {}) => { put(to, { from: me, name, label, content, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; },
      sendAll: async (to, texts, { label = '' } = {}) => texts.map((t) => { put(to, { from: me, name, label, content: t, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; }),
      // The relay lane's cap, as carrier.mjs sendFile: a larger copy must come in pieces.
      sendFile: async (to, { bytes, name: n }) => {
        if (bytes.length > 8 * MIB) throw Object.assign(new Error(`${n} is ${bytes.length} bytes, at most 8 MiB a file`), { check: 'file_too_large' });
        const path = `${dir(to)}/files/${++fileN}-${n}`;
        files.set(path, bytes);
        shipped.push({ from: me, to, name: n, size: bytes.length });
        msg[to].push({ from: me, contact: name, type: 'file', label: 'sigelo-file/0', name: n, size: bytes.length, sha256: hex(bytes), path, iat: now() });
        return { status: 'sent' };
      },
    };
    const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
    let text = null;
    if (!seat) {
      const st = SY.emptyStore(OP);
      SY.merge(st, [{ k: `contact/${B}`, t: now(), by: OP, val: { name: 'bo', tier: 'friend', did: B } }, { k: `group/${GID}`, t: now(), by: OP, val: { name: 'Trip', kind: 1, members: [OP, B, C], admins: [OP] } }], { now: now() });
      text = JSON.stringify(st);
    }
    const gfile = `${name}.groups.json`;
    if (groups) files.set(gfile, new Uint8Array([123, 125]));
    const page = makePage({ makeCarrier: (onEvent) => { evs[me] = onEvent; return carrier; }, link: {}, linksFile: `${name}.links.json`, codeKind: () => 'invite', unlogged: /^$/,
      ...(groups && { groups: G1(groups, me), groupsFile: gfile }), ...(home && { groups2: G2s, groups2File: homeFile }),
      store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
      hooks: { me: () => ({ did: me, original: me, chain: [me] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true, againAskMs: 300,
        transfers: { lib: X, identity: `${name}.json`, make: () => engine, discard: async () => true, pick: async () => null, bytes: async () => null },
        ...(!seat && { standby: (raw) => makeStandby({ carrier: raw, self: () => me, operator: () => OP, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'phone A' }) }) }) } });
    const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
    return { page, call, data, tl, sent, records: () => (text ? JSON.parse(text) : null) };
  }
  // The pure parts: a group's records (sync.mjs), a piece's name (mirror.mjs).
  const rec = (r) => { try { SY.checkRecord(r, { now: now() }); return 'accepted'; } catch (e) { return e.check; } }, R = (k, val) => ({ k, t: now(), by: OP, val });
  ok([R(`storage/group/${GID}`, { keep: 'forever' }), R(`storage/group/${GID}`, { days: 30 }), R('storage/free/0123456789ab', { group: GID, upto: T0, msgs: false, at: T0 }), R('storage/free/0123456789ab', { group: GID, upto: T0, msgs: false, at: T0, done: ['0a1b2c3d'] })].every((r) => rec(r) === 'accepted')
    && [R(`storage/group/${GID}`, { days: 3 }), R(`storage/group/${GID}`, { keep: 'forever', days: 7 }), R(`storage/group/${GID}`, { both: 'on' }), R('storage/group/xyz', {}), R('storage/free/0123456789ab', { group: GID, upto: T0, msgs: true, at: T0 }),
      R('storage/free/0123456789ab', { group: GID, chat: B, upto: T0, msgs: false, at: T0 }), R('storage/free/0123456789ab', { group: 'nope', upto: T0, msgs: false, at: T0 })].every((r) => rec(r) === 'sync_record'),
  'records: a group\'s own rule (forever or days) and a group\'s free (bytes only, msgs false); a wrong rule, a consent, a bad gid, messages, or a chat beside it refused');
  const MI = await import('./mirror.mjs');
  ok(MI.pieceOf(MI.pieceName('a'.repeat(64), 2, 3))?.i === 2 && MI.pieceOf('again.' + 'a'.repeat(64) + '.4of3') === null && MI.pieceOf('again.' + 'a'.repeat(64) + '.1of1') === null && MI.pieceOf('plan.pdf') === null
    && MI.piecesOf(new Uint8Array(12 * MIB)).map((p) => p.length).join() === `${8 * MIB},${4 * MIB}` && MI.piecesOf(new Uint8Array(5)).length === 1
    && MI.readFileHave(MI.fileHave('a'.repeat(64), false, { contact: 'none' })).contact === 'none' && MI.readFileAsk(MI.fileAsk('a'.repeat(64), 'x', { ask: B })).ask === B,
  'pieces: again.<sha256>.<i>of<n>, 2 to 128 of 8 MiB; a 12 MiB copy is two; file-ask carries ask (a contact), file-have contact (asked, none)');
  let threw = null;
  try { MI.readFileAsk({ v: 'sigelo-device/1', typ: 'file-ask', sha256: 'a'.repeat(64), ask: 'bo' }); } catch (e) { threw = e.check; }
  ok(threw === 'file_ask', 'file-ask: an ask that is not a DID refused');

  // The home group's file: map.pdf from bo, 300 KiB in two parts kept beside the groups file.
  const map = new Uint8Array(300 * 1024).map((_, i) => i % 251), mapSha = hex(map), H1 = 'e1'.repeat(8), pm = ['f1'.repeat(8), 'f2'.repeat(8)];
  files.set(homeFile, new TextEncoder().encode(JSON.stringify({ v: 'sigelo-groups/2', unread: [], groups: { [HG]: { gid: HG, name: 'Hikers', status: 'member', settings: {}, pins: [],
    history: [{ mid: H1, seq: 9, from: B, iat: T0 - 5, text: 'the map', file: { name: 'map.pdf', size: map.length, sha256: mapSha, type: 'application/pdf', parts: pm } }],
    blobs: Object.fromEntries(pm.map((m, i) => [m, { sha256: mapSha, type: 'application/pdf', part: i + 1, parts: 2, from: B, seq: 7 + i, n: i ? map.length - 256 * 1024 : 256 * 1024 }])) } } })));
  files.set(`seat.groups2.blobs/${HG}.${pm[0]}`, map.subarray(0, 256 * 1024)); files.set(`seat.groups2.blobs/${HG}.${pm[1]}`, map.subarray(256 * 1024));
  ok(G2.filesHeld({ carrier: { platform }, file: homeFile, group: HG }).map((f) => `${f.mid}:${f.n}`).join() === `${H1}:${map.length}`, 'group2 filesHeld: a message whose parts are all here, its bytes');

  // The group of contacts: bo's photo (received, its transfer done), mine (the copy the app keeps), cy's voice message.
  const beach = new Uint8Array(6000).fill(1), mineP = new Uint8Array(3000).fill(2), voice = new Uint8Array(2000).fill(3), dog = new Uint8Array(4000).fill(4);
  const P1 = hex(beach), P2 = hex(mineP), V3 = hex(voice), P4 = hex(dog);
  const ph = (sha, size, n) => ({ type: 'image/jpeg', data: '/9j/', w: 4, h: 3, sha256: sha, size, name: n });
  const trip = { gid: GID, name: 'Trip', members: [[OP, 'ana'], [B, 'bo'], [C, 'cy']], items: [
    { mid: mid(1), from: B, name: 'bo', role: 'human', content: { text: 'Photo' }, photo: ph(P1, 6000, 'beach.jpg'), received: T0 - 40, iat: T0 - 40 },
    { mid: mid(2), from: OP, name: 'ana', role: 'human', content: { text: 'Photo' }, photo: ph(P2, 3000, 'me.jpg'), received: T0 - 30, iat: T0 - 30 },
    { mid: mid(3), from: C, name: 'cy', role: 'human', content: { text: 'Voice message' }, voice: { sha256: V3, size: 2000, name: 'v.ogg', secs: 2, wave: 'AA' }, received: T0 - 20, iat: T0 - 20 },
    { mid: mid(4), from: B, name: 'bo', role: 'human', content: { text: 'Photo' }, photo: ph(P4, 4000, 'dog.jpg'), received: T0 - 10, iat: T0 - 10 }] };
  files.set('seat/files/beach.jpg', beach); files.set('seat/files/v.ogg', voice); files.set('seat/files/dog.jpg', dog);
  const seatTl = { in: [{ id: 't1', from: B, group: GID, sha256: P1, state: 'done', saved: 'seat/files/beach.jpg', size: 6000, name: 'beach.jpg' },
    { id: 't3', from: C, group: GID, sha256: V3, state: 'done', saved: 'seat/files/v.ogg', size: 2000, name: 'v.ogg' }, { id: 't4', from: B, group: GID, sha256: P4, state: 'done', saved: 'seat/files/dog.jpg', size: 4000, name: 'dog.jpg' }], out: [] };
  const Se = node(OP, 'seat', { devs: [D1], contacts: [[B, 'bo'], [C, 'cy']], groups: [trip], home: true, tl: seatTl, data0: JSON.stringify({ gkept: { [GID]: { [mid(2)]: { doc: 'doc-me', name: 'me.jpg', size: 3000, sha256: P2, kind: 'photo' } } } }) });
  const N1 = node(D1, 'd1', { seat: false });
  // bo's own page: the group, his photo of the dog kept (the copy his app keeps of what he sent there).
  const Bo = node(B, 'bo', { contacts: [[OP, 'ana'], [C, 'cy']], groups: [{ ...trip, items: trip.items.map((i) => ({ ...i })) }], data0: JSON.stringify({ gkept: { [GID]: { [mid(4)]: { doc: 'doc-dog', name: 'dog.jpg', size: 4000, sha256: P4, kind: 'photo' } } } }) });
  const settle = async (w) => { await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); await w.page.serial(async () => {}); await w.page.serial(async () => {}); };
  const round = async (...ws) => { for (const w of ws) await settle(w); };
  const hist = async (g) => (await Se.call('GET', `/api/groups/history?group=${g}&peek=1`)).body.messages;
  const told = () => msg[B].length + msg[C].length;
  await round(Se, N1, Bo);
  for (const k of Object.keys(dev)) dev[k].length = 0;
  msg[B].length = 0; msg[C].length = 0;

  // Rows: each group with its breakdown, the home group's file in the log too; the device total counts them.
  const s0 = (await Se.call('GET', '/api/storage')).body, tr = s0.groups.find((g) => g.gid === GID), hk = s0.groups.find((g) => g.gid === HG);
  ok(tr && tr.name === 'Trip' && !tr.home && tr.files === 4 && tr.media.photos === 13000 && tr.media.voice === 2000 && tr.messages > 0 && tr.total === tr.messages + 15000 && tr.keep === 'rules' && tr.freed === 0
    && hk && hk.home === true && hk.files === 1 && hk.media.files === map.length && s0.here.groups === 15000 + map.length && s0.here.total >= s0.here.groups,
    `GET /api/storage: groups, each its lines and media by kind (Trip: two photos received, mine kept, a voice message; Hikers: its file in the log) (${JSON.stringify(s0.groups)})`);
  const one = (await Se.call('GET', `/api/storage/group?group=${GID}`)).body;
  ok(one.total === tr.total && one.files === 4 && (await Se.call('GET', '/api/storage/group?group=' + 'ee'.repeat(16))).status === 404, 'GET /api/storage/group: one group as in the list; an unknown one 404');
  // Its own rule: a storage/group record, as a chat's.
  const kp = await Se.call('POST', '/api/storage/keep', { group: GID, keep: 30 });
  const pr = SY.project({ contacts: [], data: JSON.parse(Se.data.t) });
  ok(kp.body.keep === 30 && (await Se.call('GET', `/api/storage/group?group=${GID}`)).body.keep === 30 && JSON.stringify(pr.get(`storage/group/${GID}`)) === '{"days":30}',
    `Keep this group's media: 30 days, projected as storage/group/<gid> (${JSON.stringify(pr.get(`storage/group/${GID}`))})`);
  await Se.call('POST', '/api/storage/keep', { group: GID, keep: 'rules' });
  ok(!SY.project({ contacts: [], data: JSON.parse(Se.data.t) }).has(`storage/group/${GID}`), 'back to the rules: no record');

  // Free here: the bytes go (received files deleted, their transfers removed, my kept copy let go), the messages stay as stubs.
  const fr = await Se.call('POST', '/api/storage/free', { group: GID, where: 'here' });
  const h1 = await hist(GID);
  ok(fr.status === 200 && fr.body.group === GID && fr.body.files === 4 && fr.body.freed === 15000 && !files.has('seat/files/beach.jpg') && !files.has('seat/files/v.ogg') && seatTl.in.length === 0
    && !JSON.parse(Se.data.t).gkept[GID]?.[mid(2)] && h1.length === 4 && h1.every((m) => m.freed && m.freed_file?.sha256) && h1[0].again_from?.name === 'bo' && h1[1].again_from === null && h1[1].kept !== true
    && h1[0].get_again === null && h1[0].get_again_where === undefined && told() === 0,
    `Free in a group here: 4 files, 15,000 bytes; the 4 messages stay as stubs (who sent each: bo asked, never me); nobody told (${JSON.stringify(h1[0])})`);
  const s1 = (await Se.call('GET', `/api/storage/group?group=${GID}`)).body;
  ok(s1.files === 0 && s1.freed === 4 && s1.messages === tr.messages, 'the group\'s row: no media left, 4 removed, its lines the same');
  ok((await Se.call('POST', '/api/storage/free', { group: GID, contact: B, where: 'here' })).status === 400 && (await Se.call('POST', '/api/storage/free', { group: GID, where: 'everywhere' })).status === 400
    && (await Se.call('POST', '/api/storage/delete', { group: GID, where: 'everywhere' })).status !== 200,
    'a group: never "everywhere" (its messages are not deleted for the others); a group with a contact 400');

  // Get again in a group, my devices first: the laptop holds beach.jpg (bo sent it to her directly too) → back, nobody told.
  files.set('d1/files/beach.jpg', beach);
  N1.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file beach.jpg', file: { name: 'beach.jpg', size: 6000, sha256: P1, via: 'relay', transfer: null }, saved: 'd1/files/beach.jpg', iat: T0 - 40 });
  const g1 = await Se.call('POST', '/api/storage/again', { group: GID, mid: mid(1) });
  ok(g1.body.state === 'devices_asked' && (await hist(GID))[0].get_again === 'devices_asked' && dev[D1].some((m) => m.content?.typ === 'file-ask' && m.content.sha256 === P1), 'Get again in a group: devices_asked, the laptop asked (sha256 and name only)');
  await round(N1, Se, Se);
  const h2 = await hist(GID), back = await Se.call('GET', `/api/storage/data?group=${GID}&mid=${mid(1)}`);
  ok(!h2[0].freed && h2[0].back === true && back.body.data === Buffer.from(beach).toString('base64') && told() === 0 && (await Se.call('GET', `/api/storage/group?group=${GID}`)).body.files === 1,
    `from my devices: back in its group message (back, its bytes read by GET /api/storage/data), counted again; nobody told (${JSON.stringify(h2[0])})`);

  // None of my devices holds cy's voice message: devices_none, then the contact step asks its sender (cy), who sends it.
  await Se.call('POST', '/api/storage/again', { group: GID, mid: mid(3) });
  await round(N1, Se);
  ok((await hist(GID))[2].get_again === 'devices_none' && told() === 0, 'none of my devices: devices_none; still nobody asked');
  const mineAsk = await Se.call('POST', '/api/storage/again', { group: GID, mid: mid(2), where: 'contact' });
  ok(mineAsk.status === 409 && mineAsk.body.error.check === 'again_mine', 'my own message in a group: no contact step (409 again_mine)');
  const c3 = await Se.call('POST', '/api/storage/again', { group: GID, mid: mid(3), where: 'contact' });
  const ask3 = msg[C].find((m) => m.label === S.AGAIN_LABEL);
  ok(c3.body.state === 'asked' && c3.body.from === 'cy' && ask3?.content.sha256 === V3 && ask3.content.name === 'v.ogg' && msg[B].length === 0 && (await hist(GID))[2].get_again === 'asked',
    'the contact step asks the message\'s sender (cy), no other member; the stub says asked');
  files.set('seat/files/v-again.ogg', voice);
  msg[OP].push({ from: C, contact: 'cy', type: 'file', label: 'sigelo-file/0', name: 'v.ogg', size: 2000, sha256: V3, path: 'seat/files/v-again.ogg', iat: now() });
  await round(Se);
  ok((await hist(GID))[2].back === true && !(await hist(GID))[2].freed && !(await Se.call('GET', '/api/messages?contact=' + encodeURIComponent(C))).body.messages.some((m) => m.file?.sha256 === V3),
    'cy sends it: back into the group\'s message, no new line in her chat with cy');

  // bo's side: ana asks for the dog photo; his page holds his group copy and offers Send it; it goes by a transfer.
  await Se.call('POST', '/api/storage/again', { group: GID, mid: mid(4) });
  await round(N1, Se);
  await Se.call('POST', '/api/storage/again', { group: GID, mid: mid(4), where: 'contact' });
  await round(Bo);
  const card = (await Bo.call('GET', `/api/messages?contact=${encodeURIComponent(OP)}`)).body.messages.find((m) => m.again);
  ok(card?.again.sha256 === P4 && card.again.have === true, `bo's page: the request a card in his chat with ana, his group copy found (have) (${JSON.stringify(card?.again)})`);
  const ans = await Bo.call('POST', '/api/storage/again/answer', { contact: OP, n: card.n, send: true });
  ok(ans.body.state === 'sent' && Bo.sent.some((x) => x.to === OP && x.src.doc === 'doc-dog'), 'bo sends it: a transfer from his kept copy of the group message');
  files.set('seat/files/dog-again.jpg', dog);
  msg[OP].push({ from: B, contact: 'bo', type: 'file', label: 'sigelo-file/0', name: 'dog.jpg', size: 4000, sha256: P4, path: 'seat/files/dog-again.jpg', transfer: 'tx9', iat: now() });
  await round(Se);
  ok((await hist(GID))[3].back === true, 'it comes back into the group message');

  // The home group: freed here (its parts let go), back from bo by the relay lane into the log's parts.
  const fh = await Se.call('POST', '/api/storage/free', { group: HG, where: 'here' });
  const hh = (await hist(HG))[0];
  ok(fh.body.files === 1 && fh.body.freed === map.length && !files.has(`seat.groups2.blobs/${HG}.${pm[0]}`) && hh.freed && hh.file?.name === 'map.pdf' && hh.again_from?.name === 'bo'
    && G2.filesHeld({ carrier: { platform }, file: homeFile, group: HG }).length === 0, `a home group: its file's parts let go, the message a stub (${JSON.stringify(hh)})`);
  await Se.call('POST', '/api/storage/again', { group: HG, mid: H1 });
  await round(N1, Se);
  await Se.call('POST', '/api/storage/again', { group: HG, mid: H1, where: 'contact' });
  files.set('seat/files/map-again.pdf', map);
  msg[OP].push({ from: B, contact: 'bo', type: 'file', label: 'sigelo-file/0', name: 'map.pdf', size: map.length, sha256: mapSha, path: 'seat/files/map-again.pdf', iat: now() });
  await round(Se);
  const hb = (await hist(HG))[0], got = G2.fileOf({ carrier: { platform }, file: homeFile, group: HG, mid: H1 });
  ok(!hb.freed && hex(got.bytes) === mapSha && !files.has('seat/files/map-again.pdf'), 'back: its parts written again (the chat opens it as before), the received copy let go');

  // On all my devices, from the laptop: a storage/free {group} record to the seat, which frees its group's media.
  dev[OP].length = 0;
  const fa = await N1.call('POST', '/api/storage/free', { group: GID, where: 'all' });
  const rr = Object.entries(N1.records().records).find(([k, r]) => k.startsWith('storage/free/') && r.val.group === GID);
  ok(fa.status === 200 && fa.body.files === 0 && rr && rr[1].val.msgs === false && dev[OP].some((m) => m.content?.typ === 'sync' && m.content.records.some((r) => r.val?.group === GID)),
    `the laptop (no group media here): Free on all my devices sends a storage/free {group} record (${JSON.stringify(rr?.[1].val)})`);
  Se.page.applyBack({ contacts: [], tags: {}, reads: {}, settings: {}, storage: { [rr[0]]: rr[1].val } });
  await Se.page.serial(async () => {}); await Se.page.serial(async () => {});
  ok((await hist(GID)).every((m) => m.freed) && (await Se.call('GET', `/api/storage/group?group=${GID}`)).body.files === 0 && !(await Se.call('GET', `/api/storage/data?group=${GID}&mid=${mid(1)}`)).body.data,
    'the seat applies it: every copy in the group freed again (the ones back too), stubs again');
  ok(JSON.parse(Se.data.t).storage.frees[rr[0].slice(13)]?.group === GID, 'the seat projects that free to its other devices');
  // The sweep covers groups: a group kept 7 days loses media older than that, by its own rule.
  const old = new Uint8Array(100), oSha = hex(old);
  files.set('seat/files/old.jpg', old);
  trip.items.push({ mid: mid(5), from: B, name: 'bo', role: 'human', content: { text: 'Photo' }, photo: ph(oSha, 100, 'old.jpg'), received: T0 - 9 * DAY, iat: T0 - 9 * DAY });
  seatTl.in.push({ id: 't5', from: B, group: GID, sha256: oSha, state: 'done', saved: 'seat/files/old.jpg', size: 100, name: 'old.jpg' });
  await Se.call('POST', '/api/storage/keep', { group: GID, keep: 7 });
  await Se.page.serial(async () => {}); await Se.page.serial(async () => {});
  ok(!files.has('seat/files/old.jpg') && (await hist(GID))[4].freed, 'the sweep: a group\'s media past its own days freed (a stub stays)');

  // A copy past 8 MiB, between my devices, in pieces: the laptop's to the seat, and the seat's to the laptop.
  msg[B].length = 0; msg[C].length = 0;
  const big = new Uint8Array(12 * MIB).map((_, i) => (i * 7) % 256), bSha = hex(big);
  files.set('d1/files/big.mov', big);
  N1.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file big.mov', file: { name: 'big.mov', size: big.length, sha256: bSha, via: 'relay', transfer: null }, saved: 'd1/files/big.mov', iat: T0 - 3 });
  Se.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file big.mov', file: { name: 'big.mov', size: big.length, sha256: bSha, via: 'relay', transfer: null }, freed: T0, iat: T0 - 3 });
  const bstub = (await Se.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.file?.sha256 === bSha);
  await Se.call('POST', '/api/storage/again', { contact: B, n: bstub.n });
  await round(N1);
  const pieces = shipped.filter((m) => m.to === OP && MI.pieceOf(m.name)?.sha256 === bSha);
  ok(pieces.length === 2 && pieces.every((m) => m.size <= 8 * MIB), `12 MiB: two sigelo-file/0 pieces of at most 8 MiB (${pieces.map((m) => `${m.name.slice(-4)}:${m.size}`).join(', ')})`);
  await round(Se);
  const bback = (await Se.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.file?.sha256 === bSha);
  const bdata = await Se.call('GET', `/api/files/data?n=${bback.n}`);
  ok(!bback.freed && hex(Buffer.from(bdata.body.data ?? '', 'base64')) === bSha && ![...files.keys()].some((k) => MI.pieceOf(k.split('-').slice(1).join('-')) !== null) && told() === 0,
    'put together on the seat: the whole sha256 checked, back in its message, the pieces let go, nobody told');
  N1.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file big2.mov', file: { name: 'big2.mov', size: big.length, sha256: bSha, via: 'relay', transfer: null }, freed: T0, iat: T0 - 2 });
  const nstub = (await N1.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.file?.name === 'big2.mov');
  await N1.call('POST', '/api/storage/again', { contact: B, n: nstub.n });
  await round(Se, N1);
  const nback = (await N1.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.file?.name === 'big2.mov');
  ok(nback && !nback.freed && hex(Buffer.from((await N1.call('GET', `/api/files/data?n=${nback.n}`)).body.data ?? '', 'base64')) === bSha, 'and the seat\'s copy to the laptop: in pieces, put together there');
  // A piece from a device for nothing asked, or another's: dropped, never a chat line.
  const lines0 = (await Se.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.length;
  files.set('seat/files/stray', new Uint8Array(3));
  msg[OP].push({ from: D1, contact: 'd1', type: 'file', label: 'sigelo-file/0', name: MI.pieceName('9'.repeat(64), 1, 2), size: 3, sha256: hex(new Uint8Array(3)), path: 'seat/files/stray', iat: now() });
  await round(Se);
  ok(!files.has('seat/files/stray') && (await Se.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.length === lines0, 'a piece nobody asked for: dropped, no line');

  // A standby's contact step through the seat: it asks the seat, which sends bo the request; his copy comes back to it.
  const q = new Uint8Array([5, 4, 3, 2, 1]), qSha = hex(q);
  N1.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file q.pdf', file: { name: 'q.pdf', size: 5, sha256: qSha, via: 'relay', transfer: null }, freed: T0, iat: T0 - 1 });
  const qs = (await N1.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.file?.sha256 === qSha);
  msg[B].length = 0; devlog.length = 0;
  const qa = await N1.call('POST', '/api/storage/again', { contact: B, n: qs.n, where: 'contact' });
  const fask = devlog.find((m) => m.to === OP && m.content?.typ === 'file-ask');
  ok(qa.status === 200 && qa.body.state === 'asked' && qa.body.from === 'bo' && fask?.content.ask === B && fask.content.sha256 === qSha && msg[B].length === 0,
    `the laptop's "Ask bo": to the seat (file-ask {sha256, name, ask}), nothing to bo from the laptop (${JSON.stringify(fask?.content)})`);
  await round(Se);
  const toBo = msg[B].filter((m) => m.label === S.AGAIN_LABEL), verdict = devlog.find((m) => m.to === D1 && m.content?.typ === 'file-have');
  ok(toBo.length === 1 && toBo[0].from === OP && toBo[0].content.sha256 === qSha && verdict?.content.contact === 'asked', 'the seat sends bo the request as ana; the laptop told it went (contact: asked)');
  await round(N1);
  ok((await N1.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.n === qs.n).get_again === 'asked', 'the laptop\'s stub: asked');
  files.set('seat/files/q-again.pdf', q);
  msg[OP].push({ from: B, contact: 'bo', type: 'file', label: 'sigelo-file/0', name: 'q.pdf', size: 5, sha256: qSha, path: 'seat/files/q-again.pdf', transfer: 'tx7', iat: now() });
  await round(Se, N1);
  const qb = (await N1.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.n === qs.n);
  ok(qb && !qb.freed && (await N1.call('GET', `/api/files/data?n=${qb.n}`)).body.data === Buffer.from(q).toString('base64') && !files.has('seat/files/q-again.pdf')
    && !(await Se.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.some((m) => m.file?.sha256 === qSha),
    'bo sends it: on to the laptop, back in its message there; the seat keeps no copy and files no line');
  // bo has none: his answer goes back to the laptop as none.
  const r0 = new Uint8Array([7]), rSha = hex(r0);
  N1.page.record({ kind: 'in', did: B, name: 'bo', label: 'sigelo-file/0', text: 'file r.pdf', file: { name: 'r.pdf', size: 1, sha256: rSha, via: 'relay', transfer: null }, freed: T0, iat: T0 });
  const rs = (await N1.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.file?.sha256 === rSha);
  await N1.call('POST', '/api/storage/again', { contact: B, n: rs.n, where: 'contact' });
  await round(Se);
  msg[OP].push({ from: B, name: 'bo', label: S.AGAIN_LABEL, content: { do: 'none', sha256: rSha }, iat: now() });
  await round(Se, N1);
  ok((await N1.call('GET', `/api/messages?contact=${encodeURIComponent(B)}`)).body.messages.find((m) => m.n === rs.n).get_again === 'none', 'bo has no copy: "none" relayed to the laptop\'s stub');
  // A standby naming someone who is no contact of the seat: none at once.
  devlog.length = 0;
  dev[OP].push({ from: D1, label: 'sigelo-device/1', content: MI.fileAsk('8'.repeat(64), 'x', { ask: 'did:sigelo:zNobodyXyz11' }) }); evs[OP]({ type: 'device' });
  await round(Se);
  ok(devlog.some((m) => m.to === D1 && m.content?.typ === 'file-have' && m.content.contact === 'none') && !msg[B].some((m) => m.content?.sha256 === '8'.repeat(64)), 'a relayed ask for someone not a contact: none, nothing sent');
}

{
  // GIF search's ticket (gifs.mjs, relay/gifs.mjs): a login first (POST /gifs/session), its ticket on every call (?t=);
  // a 401 gifs_login (a relay restarted) logs in once more; a refused login says so, nothing fetched.
  const calls = [], tickets = ['A'.repeat(22), 'B'.repeat(22)];
  const MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]);
  let refuseLogin = false;
  const carrier = {
    relayHttp: async (method, path) => {
      calls.push(`${method} ${path}`);
      if (path === '/gifs/session') return refuseLogin ? { status: 401, body: { ok: false, check: 'gifs_login', detail: 'the login was refused (pow)' } } : { status: 200, body: { ok: true, ticket: tickets.shift(), ttl: 1800 } };
      if (path.endsWith(`t=${'A'.repeat(22)}`)) return { status: 401, body: { ok: false, check: 'gifs_login' } };
      return { status: 200, body: { ok: true, results: [{ id: '101', title: 'cat', w: 1, h: 1, preview: '/gifs/101/still' }], next: null } };
    },
    relayBytes: async (path) => { calls.push(`GET ${path}`); return { status: 200, type: 'video/mp4', bytes: MP4 }; },
  };
  const refuse = (status, check, m) => { throw Object.assign(new Error(m), { status, check }); };
  const R = gifRoutes({ carrier, data: { settings: { gif_search: true } }, saveData: () => {}, store: null, refuse, serial: (f) => f(), rec: { write: async () => {} }, routes: { 'POST /api/transfers/send': async () => ({}) } });
  const r = await R['GET /api/gifs/search'](null, new URLSearchParams({ q: 'cats' }));
  await R['POST /api/gifs/send']({ to: 'did:sigelo:zX', id: '101' });
  ok(r.results.length === 1 && JSON.stringify(calls.map((c) => c.replace(/\?.*t=/, ' t='))) === JSON.stringify(['POST /gifs/session', 'GET /gifs t=' + 'A'.repeat(22), 'POST /gifs/session', 'GET /gifs t=' + 'B'.repeat(22), 'GET /gifs/101 t=' + 'B'.repeat(22)]),
    `GIF search: a login first, its ticket on each call; a 401 gifs_login logs in once more (${calls.join(' | ')})`);
  const R2 = gifRoutes({ carrier, data: { settings: { gif_search: true } }, saveData: () => {}, store: null, refuse, serial: (f) => f(), routes: {} });
  refuseLogin = true; calls.length = 0;
  let e2 = null;
  try { await R2['GET /api/gifs/search'](null, new URLSearchParams({ q: 'cats' })); } catch (e) { e2 = e; }
  ok(e2?.check === 'gifs_login' && e2.status === 502 && calls.length === 1, `a login the relay refuses: 502 gifs_login, no search sent (${e2?.message})`);
}
{
  // A GIF's bytes from the relay are what they are (gifs.mjs loopType, pictureType), never what the relay's header says:
  // an MP4 (ftyp), a WebM (EBML) or a GIF is taken and named by its kind; anything else refused, nothing sent.
  const B = (...x) => new Uint8Array([...x, ...new Array(16).fill(0)]);
  const MP4 = B(0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70), WEBM = B(0x1a, 0x45, 0xdf, 0xa3), GIF = B(0x47, 0x49, 0x46, 0x38, 0x39, 0x61), GIF7 = B(0x47, 0x49, 0x46, 0x38, 0x37, 0x61);
  const HTML = new TextEncoder().encode('<html><script>alert(1)</script></html>'), PNG = B(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), JPEG = B(0xff, 0xd8, 0xff, 0xe0);
  ok(loopType(MP4) === 'video/mp4' && loopType(WEBM) === 'video/webm' && loopType(GIF) === 'image/gif' && loopType(GIF7) === 'image/gif' && loopType(HTML) === null && loopType(PNG) === null && loopType(new Uint8Array([1, 2, 3])) === null,
    'loopType: MP4 by its ftyp box, WebM by its EBML header, GIF87a/GIF89a; HTML, PNG, a few bytes: none');
  let loop = HTML, still = HTML;
  const sent = [], refuse = (status, check, m) => { throw Object.assign(new Error(m), { status, check }); };
  const carrier = {
    relayHttp: async () => ({ status: 200, body: { ok: true, ticket: 'C'.repeat(22), ttl: 1800 } }),
    relayBytes: async (path) => ({ status: 200, type: path.includes('/still') ? 'image/png' : 'video/mp4', bytes: path.includes('/still') ? still : loop }),
  };
  const R = gifRoutes({ carrier, data: { settings: { gif_search: true } }, saveData: () => {}, store: null, refuse, serial: (f) => f(), rec: { write: async () => {} }, routes: { 'POST /api/transfers/send': async (b) => { sent.push(b.name); return {}; } } });
  const tryy = async (f) => { try { return await f(); } catch (e) { return e; } };
  const h = await tryy(() => R['POST /api/gifs/send']({ to: 'did:sigelo:zX', id: '201', title: 'cat' }));
  ok(h.status === 502 && h.check === 'gifs_upstream' && sent.length === 0, `HTML labelled video/mp4: refused 502 gifs_upstream, nothing sent (${h.message})`);
  loop = WEBM;
  const w = await R['POST /api/gifs/send']({ to: 'did:sigelo:zX', id: '202', title: 'cat' });
  loop = GIF;
  const g = await R['POST /api/gifs/send']({ to: 'did:sigelo:zX', id: '203', title: 'cat' });
  ok(w.name === 'cat-202.gif.webm' && w.gif.type === 'video/webm' && g.name === 'cat-203.gif' && g.gif.type === 'image/gif' && sent.join() === 'cat-202.gif.webm,cat-203.gif',
    `labelled video/mp4, named by what the bytes are: a WebM .gif.webm, a GIF .gif (${sent.join(', ')})`);
  const s1 = await tryy(() => R['GET /api/gifs/still'](null, new URLSearchParams({ id: '201' })));
  still = JPEG;
  const s2 = await R['GET /api/gifs/still'](null, new URLSearchParams({ id: '201' }));
  ok(s1.status === 502 && s1.check === 'gifs_upstream' && s2.type === 'image/jpeg', 'a still: HTML labelled image/png refused; a JPEG labelled image/png said to be image/jpeg');
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
